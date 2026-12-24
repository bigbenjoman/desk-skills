// How each route's attempts at this computer's tickets ended: accepted, reworked and why, what they cost and how
// long they took. It joins what other modules record (usage-ledger.mjs attemptOutcomes and planCosts), only
// reads, and starts no model. GET /api/performance (desk-ui-models.mjs) is its one caller.
//
//   attempt     one try at a ticket: a start and every handoff or resume that carried it on, so a ticket built,
//               reviewed and opened in three sessions is one attempt. A fix try or a restart begins another
//   activity    `review` for a try told to change no code (model-router-evidence.mjs NO_CODE), else `build`
//   route       the harness, provider, model and effort its first session ran on
//   outcome     `accepted` for the attempt that had the ticket when its first verified merge landed: the last of
//               its activity started before it, so one head counts once however many attempts it took.
//               `unverified` where every merge has something held against it, and `open` where the ticket still
//               waits: neither is a result yet, so neither is in a cohort's attempts. Any other is why it was not
//               accepted: what cut it short (stopCause), what the try after it was for, or how it stopped
//   usd         what its tokens cost at API prices, notional on a subscription
//   plan        its share of the plan fees of the month (planCosts), by the 7-day points its runs used: `low`
//               without the part of the plan no reading shows as used or unused, `high` with it
import { statSync } from 'node:fs';
import { runAllowance } from './allowance-runs.mjs';
import { allBatches, repoTickets } from './batches.mjs';
import { monthOf } from './day-keys.mjs';
import { ghRepoOfSlug, machineValue } from './desk-env.mjs';
import { sizeOf } from './desk-q-eta.mjs';
import { PROVIDER_OF, onClaude } from './logins.mjs';
import { SHARED_ACCOUNTS_KEY, sharedAccountsOf } from './machine.mjs';
import { logPath, readLog } from './merge-log.mjs';
import { NO_CODE, attemptEvidence } from './model-router-evidence.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { wilson } from './quantile.mjs';
import { MIN_ATTEMPTS, billingPath, readBilling, readSnapshots, snapshotsPath } from './quota-snapshot.mjs';
import { KIND_CAUSE } from './rework.mjs';
import { attemptOutcomes, planCosts, readLines, readUsageLog, runUsd, spendsOf, usageLogPath } from './usage-ledger.mjs';

export { MIN_ATTEMPTS };
export const ACTIVITIES = ['build', 'review'];
export const HOSTS = ['mac', 'cloud'];
export const HARNESSES = ['claude', 'codex'];
const REWORK = { 'review round': 'review', 'CI red': 'checks', conflict: 'conflict', 'base fix': 'base' };
// A cohort's outcomes that are no result yet.
const UNSETTLED = ['open', 'unverified'];
const KEEP_MS = 60_000;

const timeOf = (iso) => Date.parse(iso ?? '');
const endOf = (l) => l.ended_at ?? l.at ?? null;
const monthOfLine = (l) => (Number.isFinite(timeOf(endOf(l))) ? monthOf(endOf(l)) : null);
const micro = (usd) => Math.round(usd * 1e6);
const sum = (xs) => xs.reduce((n, x) => n + x, 0);
// What is known of `values`, and how many are not: null with none known, never zero.
const total = (values) => { const got = values.filter(Number.isFinite); return { value: got.length ? sum(got) : null, missing: values.length - got.length }; };

// ---- one ticket ----------------------------------------------------------------------------------------
// Whether start `r` carries on the attempt whose starts are `rows`.
const FIRST_STAGES = ['0', 'task'];
const carriesOn = (r, rows) => r.kind === 'resumed' || r.path === 'handoff' || (r.session != null && rows.some((x) => x.session === r.session))
  || (r.kind === 'unknown' && r.start_stage != null && !FIRST_STAGES.includes(r.start_stage));

// Why attempt `a` was not accepted, `next` being the one of its activity after it and `tries` its ticket's fix tries.
function reasonOf(a, next, tries) {
  const { cut = null, class: ended = null } = a.rows.at(-1).result ?? {};
  if (!next) return cut ? 'open' : ended === 'failed' ? 'failed' : ended === 'killed' ? 'stopped' : 'open';
  if (cut) return cut;
  if (ended === 'parked') return 'parked';
  const fix = tries.filter((f) => timeOf(f?.at) > timeOf(a.rows[0].at) && timeOf(f.at) <= timeOf(next.rows[0].at)).at(-1);
  return REWORK[KIND_CAUSE[fix?.kind]] ?? 'again';
}

// The attempts of one ticket, oldest first, from its attemptOutcomes answer `outcome`, its ledger lines `lines`
// and its queue entries' fix tries. One with no ledger line yet is still running and is left out.
export function ticketAttempts({ outcome, lines, tries = [], size = null }) {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const groups = [];
  for (const r of outcome.attempts) {
    if (r.held.includes('not_started')) continue;
    if (groups.length && carriesOn(r, groups.at(-1).rows)) groups.at(-1).rows.push(r);
    else groups.push({ activity: r.kind === NO_CODE ? 'review' : 'build', rows: [r] });
  }
  const merges = [...outcome.accepted].sort((a, b) => timeOf(a.at) - timeOf(b.at));
  const verified = merges.find((m) => !m.held.length), merge = verified ?? merges[0];
  for (const activity of ACTIVITIES) {
    const its = groups.filter((g) => g.activity === activity);
    const credited = merge && its.findLast((g) => timeOf(g.rows[0].at) <= timeOf(merge.at));
    its.forEach((g, i) => { g.outcome = g === credited ? (verified ? 'accepted' : 'unverified') : reasonOf(g, its[i + 1] ?? null, tries); });
  }
  return groups.flatMap(({ activity, rows, outcome: ended }) => {
    const runs = rows.flatMap((r) => r.lines).map((id) => byId.get(id)).filter(Boolean);
    if (!runs.length) return [];
    const [first] = runs, last = runs.at(-1), took = timeOf(endOf(last)) - timeOf(first.started_at);
    const codex = first.runner === 'codex', whole = rows.every((r) => Number.isFinite(r.usd));
    return [{ repo: outcome.repo, ticket: outcome.ticket, activity, size, outcome: ended, month: monthOfLine(last), ended_at: endOf(last), runs,
      host: runs.some((l) => l.location === 'cloud') ? 'cloud' : 'mac', harness: codex ? 'codex' : 'claude', provider: PROVIDER_OF[first.runner ?? 'claude'] ?? first.runner,
      model: first.actual_model ?? first.model ?? null, effort: first.effort ?? null,
      elapsed_ms: took >= 0 ? took : null, active_ms: runs.every((l) => Number.isFinite(l.ms)) ? sum(runs.map((l) => l.ms)) : null,
      usd: whole ? micro(sum(runs.map(runUsd))) : null }];
  });
}

// ---- what a plan charges a run -------------------------------------------------------------------------
// (attempt) -> { low, high } in millionths of a dollar, or { why }: its runs' share of month `month`'s plan fees.
// `lines` is every run on this computer whoever owns it, since a fee is split once between them all.
export function planShares({ month, now, lines, pointsOf, snapshots, billing }) {
  const kept = new Map();
  const points = (l) => { if (!kept.has(l.id)) kept.set(l.id, pointsOf(l)); return kept.get(l.id); };
  const { pools } = planCosts({ month, now, entries: lines, outcomes: [], workloadOf: () => 'all', pointsOf: points, snapshots, billing });
  const rates = new Map(pools.map(({ pool, why, split }) => {
    const all = split?.workloads[0];
    return [pool, all?.points > 0 ? { low: (all.used.usd + all.unused.usd) / all.points, high: (all.used.usd + all.unused.usd + all.unread.usd) / all.points } : { why: why.length ? why : ['no_measured_use'] }];
  }));
  return (a) => {
    const parts = a.runs.flatMap((l) => (monthOfLine(l) === month ? [...spendsOf(l, points(l))].map(([pool, p]) => ({ rate: rates.get(pool) ?? { why: ['pool_unknown'] }, points: p.seven_day })) : [{ rate: { why: ['other_month'] } }]));
    const why = [...new Set(parts.flatMap(({ rate, points: p }) => rate.why ?? (Number.isFinite(p) ? [] : ['run_use_unread'])))].sort();
    return why.length ? { why } : { low: Math.round(sum(parts.map((x) => x.rate.low * x.points))), high: Math.round(sum(parts.map((x) => x.rate.high * x.points))) };
  };
}

// ---- a cohort ------------------------------------------------------------------------------------------
const spendOf = (its) => ({ api: total(its.map((a) => a.usd)), plan: its.length && its.every((a) => a.plan?.low != null) ? { low: sum(its.map((a) => a.plan.low)), high: sum(its.map((a) => a.plan.high)) } : null });

// What `attempts` came to. Under MIN_ATTEMPTS settled ones it gives their count alone: no figure to rank by.
//   -> { attempts, needed, enough, open, unverified, result }, `result` null where there are not enough:
//      { accepted, tickets, retried, rate, interval: [lo, hi], elapsed_ms, active_ms, spend, plan_why, outcomes }
//      with elapsed_ms, active_ms and spend.api as { value, missing }
export function cohortOf(attempts) {
  const settled = attempts.filter((a) => !UNSETTLED.includes(a.outcome));
  const count = (outcome) => attempts.filter((a) => a.outcome === outcome).length;
  const head = { attempts: settled.length, needed: MIN_ATTEMPTS, enough: settled.length >= MIN_ATTEMPTS, open: count('open'), unverified: count('unverified') };
  if (!head.enough) return { ...head, result: null };
  const taskOf = (a) => `${a.repo}\0${a.ticket}`;
  const tries = Map.groupBy(settled, taskOf), won = settled.filter((a) => a.outcome === 'accepted');
  const outcomes = [...Map.groupBy(settled, (a) => a.outcome)].map(([outcome, its]) => ({ outcome, attempts: its.length, active_ms: total(its.map((a) => a.active_ms)), spend: spendOf(its) }))
    .sort((a, b) => (b.outcome === 'accepted') - (a.outcome === 'accepted') || b.attempts - a.attempts || (a.outcome < b.outcome ? -1 : 1));
  return { ...head, result: {
    accepted: won.length, tickets: tries.size, retried: won.filter((a) => tries.get(taskOf(a)).length > 1).length, rate: won.length / settled.length, interval: wilson(won.length, settled.length),
    elapsed_ms: total(settled.map((a) => a.elapsed_ms)), active_ms: total(settled.map((a) => a.active_ms)),
    spend: spendOf(settled), plan_why: [...new Set(settled.flatMap((a) => a.plan?.why ?? []))].sort(), outcomes } };
}

// ---- this computer's records ---------------------------------------------------------------------------
const stampOf = (path) => { const s = statSync(path, { throwIfNoEntry: false }); return s ? `${s.mtimeMs}:${s.size}` : null; };
let held = { key: null, at: 0, lines: [], months: new Map() };

function attemptsIn(month, { repos, lines, now }) {
  const mine = Map.groupBy(lines.filter((l) => repos.includes(l.repo)), (l) => l.repo);
  const merges = Map.groupBy(readLog().filter((e) => e?.event === 'merged'), (e) => String(e.repo).toLowerCase());
  const { accounts: shared, problem } = sharedAccountsOf(machineValue(SHARED_ACCOUNTS_KEY));
  // A run is weighed against those live beside it alone, and one line names each login's account.
  const spans = lines.map((l) => [timeOf(l.started_at), timeOf(endOf(l)), l]);
  const accounts = [...new Map(lines.filter((l) => l.login && l.account).map((l) => [l.login, l])).values()];
  const pointsOf = (l) => {
    if (problem || !onClaude(l)) return { five_hour: null, seven_day: null };
    const [from, to] = [timeOf(l.started_at), timeOf(endOf(l))];
    const beside = spans.filter(([a, b]) => a < to && b > from).map(([, , x]) => x);
    const got = runAllowance(l, { lines: [...accounts, ...beside], shared });
    return { five_hour: got.five_hour.points ?? null, seven_day: got.seven_day.points ?? null };
  };
  const planOf = planShares({ month, now, lines, pointsOf, snapshots: readSnapshots(), billing: readBilling() });
  return [...mine].flatMap(([repo, all]) => {
    const ghRepo = ghRepoOfSlug(repo), landed = merges.get(ghRepo.toLowerCase()) ?? [];
    const batches = allBatches(repo).map((b) => ({ ...b, run: b.archived ?? b.name ?? null }));
    const spawns = new Map(), tries = Map.groupBy(repoTickets(repo, batches), (t) => t.key);
    const spawnsOf = (state) => { if (!spawns.has(state)) spawns.set(state, spawnRecords(state)); return spawns.get(state); };
    const tickets = Map.groupBy(all, (l) => l.ticket);
    return [...tickets].filter(([, ls]) => ls.some((l) => monthOfLine(l) === month)).flatMap(([ticket, ls]) => {
      const states = batches.filter((b) => ls.some((l) => (l.batch ?? null) === b.run)).map((b) => b.state);
      const inits = new Map(ls.filter((l) => l.session && l.actual_model).map((l) => [l.session, l.actual_model]));
      const outcome = attemptOutcomes({ repo, ghRepo, ticket, entries: ls, merges: landed, attempts: states.flatMap((s) => attemptEvidence(s, ticket, spawnsOf(s), inits)) });
      const size = states.map((s) => sizeOf(s, ticket)).find((s) => s !== 'unknown') ?? null;
      return ticketAttempts({ outcome, lines: ls, size, tries: (tries.get(ticket) ?? []).flatMap((t) => t.fix_tries ?? []).sort((a, b) => timeOf(a?.at) - timeOf(b?.at)) });
    });
  }).filter((a) => a.month === month).map((a) => ({ ...a, plan: planOf(a) }));
}

// The attempts at `repos`' tickets that ended in UTC month `month`, the newest with any where it is null, with every
// month that has some. No other repo's ticket is in them. Read again when a record changes, or after KEEP_MS.
//   -> { month, months, rev, attempts }
export function readPerformance({ repos, month = null, now = Date.now() }) {
  const key = JSON.stringify([repos, ...[usageLogPath(), logPath(), billingPath(), snapshotsPath()].map(stampOf)]);
  if (held.key !== key || Math.abs(now - held.at) > KEEP_MS) held = { key, at: now, lines: readLines(readUsageLog()), months: new Map() };
  const { lines, months: read } = held;
  const months = [...new Set(lines.filter((l) => repos.includes(l.repo)).map(monthOfLine).filter(Boolean))].sort().reverse();
  const of = month ?? months[0] ?? null;
  if (of && !read.has(of)) read.set(of, attemptsIn(of, { repos, lines, now }));
  return { month: of, months, rev: key, attempts: read.get(of) ?? [] };
}
