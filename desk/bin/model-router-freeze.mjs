// The evidence a policy replay reads (model-router-replay.mjs), frozen from this computer's own records: the
// tickets first started in the window, every attempt at each (route-performance.mjs), what the shadow router
// recommended for its first start (model-router-observe.mjs), and the passes that say when it was ready and when a
// usage limit closed a provider (pass-decisions.mjs). It is redacted as it is made: a ticket is `c<n>` in start
// order, times are from the window's start, and no key, session, login or path is carried.
//
// `opus` and `kimi` are the fixed routes the person names. A fixed route counts as picked only where the shadow record
// of that start shows it passed every check, and is `not_judged` where the record does not name it. A start the
// observer has no record of has no counterfactual under any policy.
//
// A ticket is settled once a head of it merged or its queue says it ended without one, whatever proof its sessions left:
// a rule that asked a merged one for more would keep only the failures of a route that leaves less. Its attempts after
// the merge are left out, and one whose first attempt came before the window is not in it. A session with no ledger line
// leaves its ticket's cost, time and route unknown, and a ticket with no other session is only counted (`unread`).
//
// A ticket was ready from the first of the unbroken passes that had it to start: one a pass of its batch passed over, as
// while it was parked, was not waiting. A limit closes a provider where it stopped new work there, which starts on the
// one subscription the repo codes on; one that only kept a session waiting for its own login is left out.
//
// Auto Model Router is described from its published source at one commit and is never run here: its picks need its own
// classifier, model catalogue and benchmark data, which are not this evidence.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readQueue } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { repoCap } from './borrow.mjs';
import { addMonths, monthOf } from './day-keys.mjs';
import { repoSlug } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { mergeSpans } from './gate-conditions.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { vendorKind } from './machine.mjs';
import { MODEL, QUESTION_VERSION } from './model-router-classify.mjs';
import { NO_CODE, UNKNOWN, attemptEvidence, launchKeys, ticketOutcomes } from './model-router-evidence.mjs';
import { auditLines } from './model-router-observe.mjs';
import { PICKED, REPLAY_DAYS, REPLAY_VERSION, checkReplay, digestOf } from './model-router-replay.mjs';
import { parseRoute, routeOfRun } from './model-router.mjs';
import { FX, isFable } from './models-common.mjs';
import { decisionsPath, mayBeOn, onUsage } from './next-activity.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { everyTicket } from './queue-store.mjs';
import { readPerformance } from './route-performance.mjs';
import { usageDir } from './usage-pace.mjs';

const DAY_MS = 86_400_000;
const SEED = 1896;
const ms = (iso) => Date.parse(iso ?? '');

const AUTO_ROUTER = Object.freeze({
  policy: 'auto_router', name: 'Auto Model Router', version: '0.5.1 at 80a09591', licence: 'MIT',
  source: 'https://github.com/fstandhartinger/auto-model-router/tree/80a09591e4da97c5ee141c976d10b4afbefe36aa',
  unsupported: ['a pick for a whole ticket: it routes each user turn', 'replay from this evidence: it needs its own classifier, model catalogue and benchmark data',
    'Codex in its cheap mode', 'the cost of delegated workers, which it records as unknown'],
});
const DESK = "Desk's own code";
function comparators({ opus, kimi }, digests) {
  const router = digests.length ? `router policy ${digests.join(', ')}` : null;
  const own = (policy, name, version, unsupported = []) => ({ policy, name, version, licence: DESK, source: null, unsupported });
  return [
    own('current', 'the route Desk ran', null),
    own('opus', 'every ticket on one Opus route', opus, ['another route where this one is refused or closed: the ticket is held']),
    own('kimi', 'every ticket on one Kimi route', kimi, ['another route where this one is refused or closed: the ticket is held']),
    own('deterministic', 'the first route in the configured order that passes', router, ['task difficulty, price and speed']),
    own('jev', "the configured rules on Jev's assessment", router && `${router}, ${MODEL}, question ${QUESTION_VERSION}`, ['price and speed']),
    own('hybrid', "the lowest expected cost, at Jev's difficulty or the fixed rules'", router, ['a score where any figure is missing: it takes the fixed order']),
    { ...AUTO_ROUTER, unsupported: [...AUTO_ROUTER.unsupported] },
  ];
}

// ---- one ticket ----------------------------------------------------------------------------------
const none = (reason) => ({ route: null, reason });
const code = (s) => String(s ?? 'unknown').replace(/[^A-Za-z0-9_]/g, '_');
const taken = (r) => (!r?.route ? none(code(r?.reason ?? 'none')) : isFable(r.route) ? none('model_prohibited') : { route: r.route, reason: code(r.reason) });
// Whether one fixed route passed the checks recorded in decision `d`: a refusal by either candidate list stands.
function fixedPick(route, d) {
  const refused = [...(d.rejections ?? []), ...(d.economic?.excluded ?? [])].find((x) => x.route === route);
  if (refused) return none(code(refused.reasons?.[0] ?? 'refused'));
  const passed = [d.control?.route, d.jev?.route, ...(d.economic?.ranked ?? []).map((x) => x.route)].includes(route);
  return passed ? { route, reason: 'fixed' } : none('not_judged');
}
function picksOf(line, { opus, kimi }) {
  const d = line?.status === 'observed' ? line.decision : null;
  const auto_router = none('not_run');
  if (!d) return { ...Object.fromEntries(PICKED.map((p) => [p, none('not_observed')])), auto_router };
  return { opus: fixedPick(opus, d), kimi: fixedPick(kimi, d), deterministic: taken(d.control), jev: taken(d.jev), hybrid: d.economic ? taken(d.economic) : none('not_observed'), auto_router };
}

const whole = (xs) => (xs.every(Number.isFinite) ? xs.reduce((a, b) => a + b, 0) : null);

// ---- the passes ----------------------------------------------------------------------------------
// The first of the unbroken passes, up to `start`, that had `ticket` to start, or null. Only a pass of the batch that had
// it last breaks them, as every batch's passes are in `log`.
function readySince(log, ticket, start) {
  let batch, since = null;
  for (const p of log) {
    if (ms(p.at) > start) break;
    if ((p.candidates ?? []).some((c) => c.key === ticket && c.verdict !== 'skipped')) { since ??= ms(p.at); batch = p.batch; } else if (p.batch === batch) since = null;
  }
  return since;
}

// Whether pass `p`'s limit stopped new work on its provider: a new session was held for it on that login, which is the
// repo's own, or the fallback order, which only a limit on that login starts, was walked past Claude.
const stopsNew = (p) => (p.candidates ?? []).some((c) => c.kind !== 'resume' && c.verdict === 'held' && onUsage(c, p) && mayBeOn(c.pool, p.usage))
  || (p.usage.vendor === 'claude' && !!p.fallback && p.fallback.decision !== 'none');
// The kind of subscription a pass's line calls vendor `v`, or null for none.
const planKind = (v) => (v === 'claude' ? v : vendorKind(v));
const wholePlan = (p) => planKind(p.usage?.vendor) != null && !p.usage.limit;

// When each usage limit closed a provider: from the pass that recorded it to its reset, or the first later pass that
// started new work there. Spans that touch are one.
function closuresOf(passes, at) {
  const spans = {};
  for (const [i, p] of passes.entries()) {
    if (!wholePlan(p) || !stopsNew(p)) continue;
    const reopened = passes.slice(i + 1).find((x) => (x.candidates ?? []).some((c) => c.verdict === 'started' && c.kind !== 'resume' && c.vendor === p.usage.vendor));
    const ends = [ms(p.usage.resets_at), ms(reopened?.at)].filter((t) => t > ms(p.at));
    // With neither, it is known closed only until the next pass looked.
    (spans[planKind(p.usage.vendor)] ??= []).push({ from: ms(p.at), to: ends.length ? Math.min(...ends) : ms(passes[i + 1]?.at) });
  }
  return Object.entries(spans).flatMap(([provider, its]) => mergeSpans(its).map((s) => ({ provider, from: at(s.from), until: at(s.to), kind: 'limit' })));
}

// ---- the evidence --------------------------------------------------------------------------------
// The evidence of the REPLAY_DAYS days up to `now`, from records already read.
//   attempts: readPerformance's, launches: Map attempt id -> { kind, observed_model }, starts: Map ticket -> [{ attempt,
//   session, at }], every session started to change its code, lines: the observer's audit lines, passes: every pass on
//   record, ended: Map ticket -> when it merged, or null where it ended without, fixed: { opus, kimi }
export function freezeEvidence({ attempts, launches, starts, lines, passes, ended, slots, fixed, now }) {
  for (const p of ['opus', 'kimi']) {
    if (!parseRoute(fixed?.[p])) throw new Error(`the ${p} baseline needs a route id, <provider>/<model>@<harness>:<effort>`);
    if (isFable(fixed[p])) throw new Error(`the ${p} baseline names a Fable route, which no policy may use`);
  }
  const from = now - REPLAY_DAYS * DAY_MS;
  const at = (t) => Math.round(t - from);
  const log = passes.filter((p) => Number.isFinite(ms(p.at)) && ms(p.at) <= now).sort((a, b) => ms(a.at) - ms(b.at));
  const inside = log.filter((p) => ms(p.at) >= from);
  const audit = new Map(lines.filter((l) => !l.dry_run).map((l) => [l.attempt, l]));
  const inWindow = (t) => t >= from && t <= now;
  const routeOf = (l) => routeOfRun({ provider: l.runner ?? 'claude', model: l.actual_model ?? launches.get(l.attempt)?.observed_model, effort: l.effort });
  const digests = new Set();
  const cases = [];
  const every = Map.groupBy(attempts, (a) => a.ticket);
  const builds = Map.groupBy(attempts.filter((a) => a.activity === 'build'), (a) => a.ticket);
  for (const [ticket, its] of builds) {
    const all = [...its].sort((a, b) => ms(a.run.started_at) - ms(b.run.started_at));
    const read = new Set(every.get(ticket).flatMap((a) => [a.run, ...a.runs]).map((l) => l.session));
    const unread = (starts.get(ticket) ?? []).filter((s) => !read.has(s.session)).sort((a, b) => ms(a.at) - ms(b.at));
    const earlier = ms(unread[0]?.at) < ms(all[0].run.started_at) ? unread[0] : null;
    const { attempt, at: began } = earlier ?? { attempt: all[0].run.attempt, at: all[0].run.started_at };
    const start = ms(began);
    // A retry with no start on record before it had its first attempt before these records.
    if (!inWindow(start) || (all[0].retry && !earlier)) continue;
    const merged = ended.get(ticket) ?? null;
    const credited = all.findIndex((a) => a.outcome === 'accepted');
    const won = credited >= 0 || merged === null ? credited : all.findLastIndex((a) => ms(a.run.started_at) <= merged);
    const mine = won < 0 ? all : all.slice(0, won + 1); // cut-ok: a list of attempts
    const end = won < 0 ? Infinity : Math.max(merged ?? 0, ms(all[won].run.started_at));
    const missing = unread.some((s) => ms(s.at) <= end), known = !missing && mine.every((a) => a.all_runs);
    const settled = won >= 0 || (ended.has(ticket) && merged === null);
    const routes = new Set(known ? mine.flatMap((a) => a.runs.map(routeOf)) : [null]);
    const line = audit.get(attempt), ready = readySince(log, ticket, start);
    if (line?.decision?.policy_digest) digests.add(line.decision.policy_digest);
    cases.push({ kind: launches.get(attempt)?.kind ?? UNKNOWN, size: all[0].size ?? UNKNOWN, ready: ready === null ? null : at(ready), start: at(start),
      ran: routes.size === 1 ? [...routes][0] : null, settled, accepted: settled ? won >= 0 : null, first_time: settled ? won === 0 && !missing : null,
      elapsed_ms: known ? whole(mine.map((a) => a.elapsed_ms ?? NaN)) : null, usd: known ? whole(mine.map((a) => (a.usd === null ? NaN : a.usd / 1e6))) : null,
      picks: picksOf(line, fixed) });
  }
  cases.sort((a, b) => a.start - b.start);
  const unread = [...starts].filter(([ticket, its]) => !builds.has(ticket) && its.length && inWindow(Math.min(...its.map((s) => ms(s.at))))).length;
  const covered = log.length ? (now - Math.max(from, ms(log[0].at))) / DAY_MS : 0;
  const body = {
    v: REPLAY_VERSION, seed: SEED, slots, fx: { gbp: FX.USD.gbp, as_of: FX.USD.as_of },
    notes: ['outages_unrecorded', 'slots_now', ...(inside.some((p) => p.usage?.limit) ? ['model_limits_left_out'] : []), ...(inside.some((p) => wholePlan(p) && !stopsNew(p)) ? ['login_limits_left_out'] : []), ...(digests.size > 1 ? ['policy_changed'] : []), ...(inside.length ? [] : ['passes_missing'])],
    window: { from: new Date(from).toISOString(), until: new Date(now).toISOString(), days: REPLAY_DAYS, covered_days: Math.floor(covered * 10) / 10 }, unread,
    comparators: comparators(fixed, [...digests].sort()), closures: closuresOf(inside, at), wakes: inside.map((p) => at(ms(p.at))),
    cases: cases.map((c, i) => ({ id: `c${i + 1}`, ...c })),
  };
  const evidence = { ...body, digest: digestOf(body) };
  const bad = checkReplay(evidence);
  if (bad) throw new Error(`the evidence would be invalid: ${bad}`);
  return evidence;
}

// This repo's records, read and frozen. It writes nothing.
export function readEvidence({ fixed, now = Date.now(), slug = repoSlug(), dir = usageDir() }) {
  const batches = allBatches(slug);
  const attempts = [];
  const last = monthOf(new Date(now).toISOString());
  for (let m = monthOf(new Date(now - REPLAY_DAYS * DAY_MS).toISOString()); m <= last; m = addMonths(m, 1)) attempts.push(...readPerformance({ repos: [slug], month: m, now }).attempts);
  const launches = new Map(), starts = new Map(), ended = new Map(), passes = [];
  for (const { state, queue } of batches) {
    const spawns = spawnRecords(state);
    // No worker log is read here: the ledger line already has the model an init event named.
    for (const t of new Set([...launchKeys(state), ...spawns.map((r) => r.ticket)])) for (const a of attemptEvidence(state, t, spawns, new Map())) {
      if (a.attempt) launches.set(a.attempt, { kind: a.pilot?.projection?.issue_type ?? UNKNOWN, observed_model: a.observed_model });
      if (!a.started || a.kind === NO_CODE) continue;
      if (!starts.has(t)) starts.set(t, []);
      starts.get(t).push({ attempt: a.attempt, session: a.session, at: a.at });
    }
    passes.push(...jsonlRows(decisionsPath(state)));
    try {
      const q = readQueue(queue), tickets = everyTicket(q);
      for (const [t, word] of ticketOutcomes(q)) {
        const at = word === 'merged' ? ms(tickets[t].merged_at) : null;
        if (!ended.get(t) && !Number.isNaN(at)) ended.set(t, at);
      }
    } catch { /* an unreadable queue leaves its tickets unsettled */ }
  }
  return freezeEvidence({ attempts, launches, starts, lines: auditLines(slug, dir), passes, ended, slots: repoCap(slug), fixed, now });
}

export const replayPath = (out) => join(out, 'replay.json');
// Writes `evidence` to `out` once: evidence already frozen there is never replaced.  -> its path
export function writeEvidence(out, evidence) {
  const path = replayPath(out);
  if (existsSync(path)) throw new Error(`refusing to freeze: ${path} already holds frozen evidence; use another --out`);
  mkdirSync(out, { recursive: true });
  writeJsonAtomic(path, evidence, { mode: 0o600 });
  return path;
}
