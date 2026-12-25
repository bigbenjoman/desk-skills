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
// A ticket is settled once a head of it merged or its queue says it ended without one. Its attempts after the merge
// are left out, and one whose first attempt came before the window is not in it.
//
// Auto Model Router is described from its published source at one commit and is never run here: its picks need its own
// classifier, model catalogue and benchmark data, which are not this evidence.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readQueue } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { GO } from './bench-quota.mjs';
import { repoCap } from './borrow.mjs';
import { addMonths, monthOf } from './day-keys.mjs';
import { repoSlug } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { MODEL, QUESTION_VERSION } from './model-router-classify.mjs';
import { UNKNOWN, attemptEvidence, ticketOutcomes } from './model-router-evidence.mjs';
import { auditLines } from './model-router-observe.mjs';
import { PICKED, REPLAY_DAYS, REPLAY_VERSION, checkReplay, digestOf } from './model-router-replay.mjs';
import { parseRoute, routeId } from './model-router.mjs';
import { FX, isFable } from './models-common.mjs';
import { decisionsPath } from './next-activity.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { readPerformance } from './route-performance.mjs';
import { usageDir } from './usage-pace.mjs';

const DAY_MS = 86_400_000;
const SEED = 1896;
const ms = (iso) => Date.parse(iso ?? '');
const PROVIDER = Object.freeze({ claude: 'claude', codex: 'codex', go: GO });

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

// The route an attempt ran on, or null where nothing confirmed its model.
function routeOf(a, launch) {
  const provider = a.run.runner ?? 'claude';
  const model = a.run.actual_model ?? launch?.observed_model ?? null;
  if (!model) return null;
  const id = routeId({ provider, model: model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model, harness: provider === 'codex' ? 'codex' : 'claude-code', effort: a.effort ?? 'default' });
  return parseRoute(id) ? id : null;
}
const whole = (xs) => (xs.every(Number.isFinite) ? xs.reduce((a, b) => a + b, 0) : null);

// ---- the passes ----------------------------------------------------------------------------------
// When each usage limit closed a provider: from the pass that recorded it to its reset, or the first later pass that
// started something there. Spans that touch are one.
function closuresOf(passes, at) {
  const spans = [];
  for (const [i, p] of passes.entries()) {
    const provider = PROVIDER[p.usage?.vendor];
    if (!provider || p.usage.limit) continue;
    const ends = [ms(p.usage.resets_at), ms(passes.slice(i + 1).find((x) => (x.candidates ?? []).some((c) => c.verdict === 'started' && c.vendor === p.usage.vendor))?.at)].filter((t) => t > ms(p.at));
    // With neither, it is known closed only until the next pass looked.
    const until = ends.length ? Math.min(...ends) : ms(passes[i + 1]?.at);
    if (!(until > ms(p.at))) continue;
    const last = spans.findLast((s) => s.provider === provider);
    if (last && ms(p.at) <= last.until) last.until = Math.max(last.until, until);
    else spans.push({ provider, from: ms(p.at), until });
  }
  return spans.map((s) => ({ provider: s.provider, from: at(s.from), until: at(s.until), kind: 'limit' }));
}

// ---- the evidence --------------------------------------------------------------------------------
// The evidence of `days` days up to `now`, from records already read.
//   attempts: readPerformance's, launches: Map attempt id -> { kind, observed_model }, lines: the observer's audit
//   lines, passes: every pass on record, ended: Map ticket -> ticketOutcomes' word, fixed: { opus, kimi }
export function freezeEvidence({ attempts, launches, lines, passes, ended, slots, fixed, days = REPLAY_DAYS, now }) {
  for (const p of ['opus', 'kimi']) {
    if (!parseRoute(fixed?.[p])) throw new Error(`the ${p} baseline needs a route id, <provider>/<model>@<harness>:<effort>`);
    if (isFable(fixed[p])) throw new Error(`the ${p} baseline names a Fable route, which no policy may use`);
  }
  const from = now - days * DAY_MS;
  const at = (t) => Math.round(t - from);
  const log = passes.filter((p) => Number.isFinite(ms(p.at)) && ms(p.at) <= now).sort((a, b) => ms(a.at) - ms(b.at));
  const inside = log.filter((p) => ms(p.at) >= from);
  const audit = new Map(lines.filter((l) => !l.dry_run).map((l) => [l.attempt, l]));
  const readyAt = (ticket, start) => log.find((p) => ms(p.at) <= start && (p.candidates ?? []).some((c) => c.key === ticket && c.verdict !== 'skipped'))?.at;
  const digests = new Set();
  const cases = [];
  const builds = Map.groupBy(attempts.filter((a) => a.activity === 'build'), (a) => a.ticket);
  for (const [ticket, its] of builds) {
    const all = [...its].sort((a, b) => ms(a.run.started_at) - ms(b.run.started_at));
    const [first] = all, start = ms(first.run.started_at);
    // One that is itself a retry had its first attempt in records before these.
    if (!(start >= from && start <= now) || first.retry) continue;
    const won = all.findIndex((a) => a.outcome === 'accepted');
    const mine = won < 0 ? all : all.slice(0, won + 1); // cut-ok: a list of attempts
    // An attempt with no ledger line is only in the `before` of the acceptance it led to, its cost and time unknown.
    const unread = mine.flatMap((a) => a.before ?? []).filter((b) => !b.run).length;
    const settled = won >= 0 || ended.get(ticket) === 'not_merged';
    const routes = new Set(unread ? [null] : mine.map((a) => routeOf(a, launches.get(a.run.attempt))));
    const line = audit.get(first.run.attempt), launch = launches.get(first.run.attempt), ready = ms(readyAt(ticket, start));
    if (line?.decision?.policy_digest) digests.add(line.decision.policy_digest);
    cases.push({ kind: launch?.kind ?? UNKNOWN, size: first.size ?? UNKNOWN, ready: Number.isFinite(ready) ? at(ready) : null, start: at(start),
      ran: routes.size === 1 ? [...routes][0] : null, settled, accepted: settled ? won >= 0 : null, first_time: settled ? won >= 0 && mine.length + unread === 1 : null,
      attempts: mine.length + unread, elapsed_ms: unread ? null : whole(mine.map((a) => a.elapsed_ms ?? NaN)), usd: unread ? null : whole(mine.map((a) => (a.usd === null ? NaN : a.usd / 1e6))),
      picks: picksOf(line, fixed) });
  }
  cases.sort((a, b) => a.start - b.start);
  const covered = log.length ? (now - Math.max(from, ms(log[0].at))) / DAY_MS : 0;
  const body = {
    v: REPLAY_VERSION, seed: SEED, slots, fx: { gbp: FX.USD.gbp, as_of: FX.USD.as_of },
    notes: ['outages_unrecorded', 'slots_now', ...(inside.some((p) => p.usage?.limit) ? ['model_limits_left_out'] : []), ...(digests.size > 1 ? ['policy_changed'] : []), ...(inside.length ? [] : ['passes_missing'])],
    window: { from: new Date(from).toISOString(), until: new Date(now).toISOString(), days, covered_days: Math.floor(covered * 10) / 10 },
    comparators: comparators(fixed, [...digests].sort()), closures: closuresOf(inside, at), wakes: inside.map((p) => at(ms(p.at))),
    cases: cases.map((c, i) => ({ id: `c${i + 1}`, ...c })),
  };
  const evidence = { ...body, digest: digestOf(body) };
  const bad = checkReplay(evidence);
  if (bad) throw new Error(`the evidence would be invalid: ${bad}`);
  return evidence;
}

// This repo's records, read and frozen. It writes nothing.
export function readEvidence({ fixed, days = REPLAY_DAYS, now = Date.now(), slug = repoSlug(), dir = usageDir() }) {
  const batches = allBatches(slug);
  const attempts = [];
  const last = monthOf(new Date(now).toISOString());
  for (let m = monthOf(new Date(now - days * DAY_MS).toISOString()); m <= last; m = addMonths(m, 1)) attempts.push(...readPerformance({ repos: [slug], month: m, now }).attempts);
  const tickets = new Set(attempts.map((a) => a.ticket));
  const launches = new Map(), ended = new Map(), passes = [];
  for (const { state, queue } of batches) {
    const spawns = spawnRecords(state);
    // No worker log is read here: the ledger line already has the model an init event named.
    for (const t of tickets) for (const a of attemptEvidence(state, t, spawns, new Map())) {
      if (a.attempt) launches.set(a.attempt, { kind: a.pilot?.projection?.issue_type ?? UNKNOWN, observed_model: a.observed_model });
    }
    passes.push(...jsonlRows(decisionsPath(state)));
    try { for (const [t, word] of ticketOutcomes(readQueue(queue))) if (ended.get(t) !== 'merged') ended.set(t, word); } catch { /* an unreadable queue leaves its tickets unsettled */ }
  }
  return freezeEvidence({ attempts, launches, lines: auditLines(slug, dir), passes, ended, slots: repoCap(slug), fixed, days, now });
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
