// How each route's attempts at this computer's tickets ended: accepted, reworked and why, what they cost and how
// long they took. It joins what other modules record (usage-ledger.mjs attemptOutcomes and planCosts), only
// reads, and starts no model. GET /api/performance (desk-ui-models.mjs) is its one caller.
//
//   attempt     one try at a ticket: a start and every handoff or resume that carried it on, so a ticket built,
//               reviewed and opened in three sessions is one attempt. A fix try or a restart begins another
//   activity    `review` for a try told to change no code (model-router-evidence.mjs NO_CODE), else `build`
//   route       the harness, provider, model and effort its first session ran on
//   outcome     `accepted` for the attempt that had the ticket when it merged: the last of its activity started
//               before, so one head counts once however many attempts it took. `unverified` where its own last start
//               has anything but its cost held against it (attemptOutcomes), whether or not it merged, so work that
//               could never count as accepted never counts as failed either, and `open` where the ticket still
//               waits: neither is a result yet, so neither is in a cohort's attempts. Any other is why it was not
//               accepted: what cut it short (stopCause), what the try after it was for, or how it stopped
//   before      the unverified attempts that led to an accepted one, whose cost and time are part of its own
//   month       the UTC month it ended in, or, for one that led to an acceptance, the month the accepted one ended in
//   usd         what its tokens cost at API prices, notional on a subscription
//   plan        its share of the plan fees of the months its runs ended in (planCosts), by the 7-day points they
//               used: `low` without the part of the plan no reading shows as used or unused, `high` with it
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

export const ACTIVITIES = ['build', 'review'];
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
// Whether start `r` carries on the attempt whose starts are `rows`. A fix sent to a live cloud session does not,
// though its session is the same.
const FIRST_STAGES = ['0', 'task'], SENT_BACK = ['fix', NO_CODE];
const carriesOn = (r, rows) => r.kind === 'resumed' || r.path === 'handoff' || (r.session != null && !SENT_BACK.includes(r.kind) && rows.some((x) => x.session === r.session))
  || (r.kind === 'unknown' && r.start_stage != null && !FIRST_STAGES.includes(r.start_stage));

// Whether what start `r` ran on and how it ended are recorded. A cost nobody recorded, as a killed session's, is said
// beside the figures it is missing from (`total`).
const evidenced = (r) => r.held.every((h) => h === 'cost_unknown');

// Why attempt `a` was not accepted, `next` being the one of its activity after it and `tries` its ticket's fix tries.
function reasonOf(a, next, tries) {
  const { cut = null, class: ended = null } = a.rows.at(-1).result ?? {};
  if (!next) return cut ? 'open' : ended === 'failed' ? 'failed' : ended === 'killed' ? 'stopped' : 'open';
  if (cut) return cut;
  if (ended === 'parked') return 'parked';
  const fix = tries.filter((f) => timeOf(f?.at) > timeOf(a.rows[0].at) && timeOf(f.at) <= timeOf(next.rows[0].at)).at(-1);
  return REWORK[KIND_CAUSE[fix?.kind]] ?? 'again';
}

// What is known of an attempt with no ledger line: that it has a cost and a time, and not what they are.
const UNREAD = { run: null, runs: [], all_runs: false, usd: null, elapsed_ms: null, active_ms: null };

// The attempts of one ticket, oldest first, from its attemptOutcomes answer `outcome`, its ledger lines `lines`
// and its queue entries' fix tries. One with no ledger line names no route and is left out, but stays, as UNREAD, in the
// `before` of an acceptance it led to. One sent to a session whose run is an earlier attempt's has no `runs` of its own,
// so its cost and times are not known. `run` is the line that names its route, `retry` whether the ticket had an attempt
// of its activity before it, and `all_runs` whether `runs` hold every start it had: else they are only part of its cost.
export function ticketAttempts({ outcome, lines, tries = [], size = null }) {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const groups = [];
  for (const r of outcome.attempts) {
    if (r.held.includes('not_started')) continue;
    if (groups.length && carriesOn(r, groups.at(-1).rows)) groups.at(-1).rows.push(r);
    else groups.push({ activity: r.kind === NO_CODE ? 'review' : 'build', rows: [r] });
  }
  const merges = [...outcome.accepted].sort((a, b) => timeOf(a.at) - timeOf(b.at));
  for (const activity of ACTIVITIES) {
    const its = groups.filter((g) => g.activity === activity);
    // Each merge's attempt, and the start of it that had the ticket: the first with its evidence, else the first.
    const had = merges.flatMap((m) => {
      const before = (r) => timeOf(r.at) <= timeOf(m.at), g = its.findLast((x) => before(x.rows[0]));
      return g ? [{ g, start: g.rows.findLast(before) }] : [];
    });
    const { g: credited, start } = had.find((x) => evidenced(x.start)) ?? had[0] ?? {};
    its.forEach((g, i) => {
      const why = g === credited ? 'accepted' : reasonOf(g, its[i + 1] ?? null, tries);
      g.outcome = why === 'open' || evidenced(g === credited ? start : g.rows.at(-1)) ? why : 'unverified';
      g.retry = i > 0;
      g.ledTo = i <= its.indexOf(credited) ? credited : g;
    });
  }
  for (const g of groups) {
    g.runs = g.rows.flatMap((r) => r.lines).map((id) => byId.get(id)).filter(Boolean);
    g.named = g.runs.length ? g.runs : lines.filter((l) => l.session != null && l.session === g.rows[0].session).slice(-1);
  }
  const attempts = groups.map(({ activity, rows, runs, named, outcome: ended, retry, ledTo }) => {
    if (!named.length) return { ...UNREAD, activity, outcome: ended };
    const [first] = named, last = named.at(-1), took = timeOf(endOf(last)) - timeOf(first.started_at);
    const codex = first.runner === 'codex', whole = rows.every((r) => Number.isFinite(r.usd));
    // A cloud run's `ms` is its time from start to end, idle waits and all, so its active time is not known.
    const timed = runs.length > 0 && runs.every((l) => l.location !== 'cloud' && Number.isFinite(l.ms));
    return { repo: outcome.repo, ticket: outcome.ticket, activity, size, outcome: ended, retry, month: monthOfLine(ledTo.named.at(-1) ?? last), ended_at: endOf(last), run: first, runs, all_runs: runs.length > 0 && rows.every((r) => r.in_ledger),
      host: named.some((l) => l.location === 'cloud') ? 'cloud' : 'mac', harness: codex ? 'codex' : 'claude', provider: PROVIDER_OF[first.runner ?? 'claude'] ?? first.runner,
      model: first.actual_model ?? first.model ?? null, effort: first.effort ?? null,
      elapsed_ms: runs.length && took >= 0 ? took : null, active_ms: timed ? sum(runs.map((l) => l.ms)) : null,
      usd: runs.length && whole ? micro(sum(runs.map(runUsd))) : null };
  });
  return attempts.map((a, i) => ({ ...a, before: a.outcome === 'accepted' ? attempts.slice(0, i).filter((b) => b.activity === a.activity && b.outcome === 'unverified') : [] })).filter((a) => a.run);
}

// ---- what a plan charges a run -------------------------------------------------------------------------
// (attempt) -> { low, high } in millionths of a dollar, or { why }: its runs' share of the plan fees of the month each
// ended in, unknown where a start of it has no run, never the share of the rest. `lines` is every run on this computer whoever owns it, since a fee is split once between them all.
export function planShares({ now, lines, pointsOf, snapshots, billing }) {
  const kept = new Map(), months = new Map();
  const points = (l) => { if (!kept.has(l.id)) kept.set(l.id, pointsOf(l)); return kept.get(l.id); };
  const ratesOf = (month) => {
    if (!months.has(month)) {
      const { pools } = planCosts({ month, now, entries: lines, outcomes: [], workloadOf: () => 'all', pointsOf: points, snapshots, billing });
      months.set(month, new Map(pools.map(({ pool, why, split }) => {
        const all = split?.workloads[0];
        return [pool, all?.points > 0 ? { low: (all.used.usd + all.unused.usd) / all.points, high: (all.used.usd + all.unused.usd + all.unread.usd) / all.points } : { why: why.length ? why : ['no_measured_use'] }];
      })));
    }
    return months.get(month);
  };
  return (a) => {
    if (!a.all_runs || !a.runs.every(monthOfLine)) return { why: ['run_use_unread'] };
    const parts = a.runs.flatMap((l) => [...spendsOf(l, points(l))].map(([pool, p]) => ({ rate: ratesOf(monthOfLine(l)).get(pool) ?? { why: ['pool_unknown'] }, points: p.seven_day })));
    const why = [...new Set(parts.flatMap(({ rate, points: p }) => rate.why ?? (Number.isFinite(p) ? [] : ['run_use_unread'])))].sort();
    return why.length ? { why } : { low: Math.round(sum(parts.map((x) => x.rate.low * x.points))), high: Math.round(sum(parts.map((x) => x.rate.high * x.points))) };
  };
}

// ---- a cohort ------------------------------------------------------------------------------------------
const spendOf = (its) => ({ api: total(its.map((a) => a.usd)), plan: its.length && its.every((a) => a.plan?.low != null) ? { low: sum(its.map((a) => a.plan.low)), high: sum(its.map((a) => a.plan.high)) } : null });
const withBefore = (its) => its.flatMap((a) => [a, ...a.before]);

// What `attempts` came to. Under MIN_ATTEMPTS settled ones it gives their count alone: no figure to rank by.
//   -> { attempts, needed, enough, open, unverified, result }, `result` null where there are not enough:
//      { accepted, retried, rate, interval: [lo, hi], elapsed_ms, spend, plan_why, outcomes }, each outcome
//      { outcome, attempts, active_ms, spend }, with elapsed_ms, active_ms and spend.api as { value, missing }.
//      `retried` counts the accepted ones whose ticket had an attempt before, in this cohort or not, and every cost
//      and time of an accepted one takes in those `before` it
export function cohortOf(attempts) {
  const settled = attempts.filter((a) => !UNSETTLED.includes(a.outcome));
  const count = (outcome) => attempts.filter((a) => a.outcome === outcome).length;
  const head = { attempts: settled.length, needed: MIN_ATTEMPTS, enough: settled.length >= MIN_ATTEMPTS, open: count('open'), unverified: count('unverified') };
  if (!head.enough) return { ...head, result: null };
  const won = settled.filter((a) => a.outcome === 'accepted'), all = withBefore(settled);
  const outcomes = [...Map.groupBy(settled, (a) => a.outcome)].map(([outcome, its]) => ({ outcome, attempts: its.length, active_ms: total(withBefore(its).map((a) => a.active_ms)), spend: spendOf(withBefore(its)) }))
    .sort((a, b) => (b.outcome === 'accepted') - (a.outcome === 'accepted') || b.attempts - a.attempts || (a.outcome < b.outcome ? -1 : 1));
  return { ...head, result: {
    accepted: won.length, retried: won.filter((a) => a.retry).length, rate: won.length / settled.length, interval: wilson(won.length, settled.length), elapsed_ms: total(all.map((a) => a.elapsed_ms)),
    spend: spendOf(all), plan_why: [...new Set(all.flatMap((a) => a.plan?.why ?? []))].sort(), outcomes } };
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
  const planOf = planShares({ now, lines, pointsOf, snapshots: readSnapshots(), billing: readBilling() });
  return [...mine].flatMap(([repo, all]) => {
    const ghRepo = ghRepoOfSlug(repo), landed = merges.get(ghRepo.toLowerCase()) ?? [];
    // Every batch's folder, for each ticket: its lines miss a start that left none, and still name the batch a move
    // (move-batch.mjs) has since taken the evidence from.
    const batches = allBatches(repo), states = batches.map((b) => b.state);
    const spawns = new Map(), tries = Map.groupBy(repoTickets(repo, batches), (t) => t.key);
    const spawnsOf = (state) => { if (!spawns.has(state)) spawns.set(state, spawnRecords(state)); return spawns.get(state); };
    const tickets = Map.groupBy(all, (l) => l.ticket);
    return [...tickets].filter(([, ls]) => ls.some((l) => monthOfLine(l) === month)).flatMap(([ticket, ls]) => {
      const inits = new Map(ls.filter((l) => l.session && l.actual_model).map((l) => [l.session, l.actual_model]));
      const outcome = attemptOutcomes({ repo, ghRepo, ticket, entries: ls, merges: landed, attempts: states.flatMap((s) => attemptEvidence(s, ticket, spawnsOf(s), inits)) });
      const size = states.map((s) => sizeOf(s, ticket)).find((s) => s !== 'unknown') ?? null;
      return ticketAttempts({ outcome, lines: ls, size, tries: (tries.get(ticket) ?? []).flatMap((t) => t.fix_tries ?? []).sort((a, b) => timeOf(a?.at) - timeOf(b?.at)) });
    });
  }).filter((a) => a.month === month).map((a) => ({ ...a, plan: planOf(a), before: a.before.map((b) => ({ ...b, plan: planOf(b) })) }));
}

// The attempts at `repos`' tickets that count in UTC month `month`, the newest a run ended in where it is null, with
// every month one did. No other repo's ticket is in them. Read again when a record changes, or after KEEP_MS.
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
