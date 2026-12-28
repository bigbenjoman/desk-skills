// What each ticket a pass considered does next: the one reading of the pass's decision line
// (pass-decisions.mjs) that the pass and Usage share, so both give a ticket the same stage, pool, cause
// and next event. It only reads: it starts nothing, picks no subscription and lifts no hold.
//
// nextActivities(line, { now }) -> { at, next_check, activities: [{
//   key, kind      as the line has them
//   stage          the stage its next session starts at ('0' to '9', '4b'), or 'fix' for a fix try
//   state          running  it started
//                  stage    its pool is at its limit, and its stage may not take the vendor the fallback
//                           order names (`stage_wait`, limit-chain.mjs stageWait)
//                  pool     its pool holds it: a usage limit, or the usage pace
//                  waiting  anything else holds it: a slot, memory, a file, a person, or a limit on
//                           another pool that holds every start
//                  settled  no start was due
//                  unknown  the evidence no longer says; `why` is record-stale (past the time a batch with
//                           that pass reads live), reading-missing, reading-expired, plan-ambiguous (the
//                           hold names no login or no window) or hold-unmatched (a hold with no reason code)
//   reason         the line's reason code
//   pool           { vendor, login[, window, limit, resets_at] } its next session draws on, or null; the
//                  window, limit and reset only where the line's usage hold is on that pool
//   route          { vendor, login } it started on; null for one that has not started, as a vendor the
//                  order names is never a start the pass has granted
//   alternatives   [{ vendor, reason }] each vendor of the fallback order the pass passed over for it: the
//                  order's own skip code (limit-chain.mjs SKIP_REASONS), or, for the vendor it named, what
//                  of the ticket's stage or start kept it off (STAGE_WAITS, else the reason code); [] where
//                  no usage limit held it or the order was not consulted
//   evidence      { from: 'usage-reading' | 'pass', at, age_s }: what the state rests on, and its age now
//   next           { event, at } what lets it be looked at again (`at` ISO, null with no known time), or null
// }] }, or null with no line. A reset reached by the clock alone never makes a ticket ready: it reads
// unknown until a later pass has read the pool again.
import { stoppedAt } from './borrow.mjs';
import { parsedFile } from './parse-cache.mjs';
import { lastJsonLine } from './pass-metrics.mjs';
import { RECENT_MS } from './usage-pace.mjs';
import { join } from 'node:path';

export const decisionsPath = (state) => join(state, 'pass-decisions.jsonl');

// What a reason waits for; one not listed is looked at again at the next pass.
const EVENTS = {
  'capacity-frees': ['memory', 'load', 'lock', 'slots', 'machine-cap', 'repo-cap', 'cloud-slots', 'test-lock'],
  'files-free': ['collision', 'worktree', 'upload'],
  'higher-priority-starts': ['priority'],
  'hold-ends': ['maintenance', 'spawn-hold', 'pool','github-budget', 'login-hold', 'route-hold'],
  'pace-slows': ['pacing'],
  'base-green': ['base'],
  'person-acts': ['budget', 'config', 'archive', 'question', 'no-login', 'setup-failed'],
};
const eventOf = (reason) => Object.keys(EVENTS).find((e) => EVENTS[e].includes(reason)) ?? 'next-pass';

const ms = (iso) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? t : null; };
const isoAt = (t) => (t == null ? null : new Date(t).toISOString());

// Whether the line's usage hold is what holds row `r`. A start with no login is held by it only on the
// pool the hold is on, or may be on where the hold names no login: any other waits for a sign-in.
const samePool = (a, b) => !!a && !!b && a.vendor === b.vendor && a.login === b.login;
export const mayBeOn = (pool, u) => samePool(pool, u) || (!!pool && !!u && !u.login && pool.vendor === u.vendor);
export const onUsage =(r, line) => r.reason === 'usage' || (r.reason === 'no-login' && mayBeOn(r.pool, line.usage));

// Why the line's usage hold no longer says whether its pool has room, or null. With a known reset the
// hold stands until then, whatever its reading's age; with none it stands on that reading alone.
function usageUnknown(u, readAt, now) {
  if (!u) return 'reading-missing';
  if (!u.login || !u.window) return 'plan-ambiguous';
  const reset = ms(u.resets_at);
  if (reset != null) return reset <= now ? 'reading-expired' : null;
  return readAt == null ? 'reading-missing' : now - readAt > RECENT_MS ? 'reading-expired' : null;
}

// Row `r`'s `alternatives`.
function passedOver(r, line) {
  const f = line.fallback;
  if (!f || r.verdict === 'started' || !(onUsage(r, line) || r.stage_wait)) return [];
  const named = ['none', 'hold'].includes(f.decision) ? [] : [{ vendor: f.decision, reason: r.stage_wait ?? r.reason }];
  return [...f.skipped, ...named];
}

function activityOf(r, line, now) {
  const at = ms(line.at);
  const u = onUsage(r, line) ? line.usage ?? null : null;
  const readAt = u?.reading_age_s != null && at != null ? at - u.reading_age_s * 1000 : null;
  const seen = readAt ?? at;
  const started = r.verdict === 'started';
  const route = started ? { vendor: r.vendor ?? null, login: r.login ?? null } : null;
  // A resume stays on its own session's subscription, which the limit holding every start may not be on.
  const own = !!u && (!r.pool || samePool(r.pool, u));
  const pool = own ? { vendor: u.vendor, login: u.login, window: u.window, ...(u.limit ? { limit: u.limit } : {}), resets_at: u.resets_at } : route ?? r.pool ?? null;
  const base = { key: r.key, kind: r.kind, stage: r.stage ?? null, reason: r.reason, pool, route, alternatives: passedOver(r, line),
    evidence: { from: readAt == null ? 'pass' : 'usage-reading', at: isoAt(seen), age_s: seen == null ? null : Math.max(0, Math.floor((now - seen) / 1000)) } };
  const due = ms(line.next_pass_at);
  const nextPass = due != null && due > now ? isoAt(due) : null;
  const unknown = at == null || now >= stoppedAt({ at, next: due }) ? 'record-stale' : started ? null
    : r.reason === 'unknown' ? 'hold-unmatched' : onUsage(r, line) ? usageUnknown(u, readAt, now) : null;
  if (unknown) return { ...base, state: 'unknown', why: unknown, route: null, next: { event: 'next-pass', at: nextPass } };
  if (started) return { ...base, state: 'running', next: { event: 'worker-ends', at: null } };
  if (r.verdict === 'skipped' && r.reason !== 'question') return { ...base, state: 'settled', next: null };
  if (u) {
    const byStage = own && !!r.stage_wait;
    return { ...base, state: byStage ? 'stage' : own ? 'pool' : 'waiting', ...(byStage ? { stage_wait: r.stage_wait } : {}),
      next: { event: 'usage-reset', at: isoAt(ms(u.resets_at)) } };
  }
  return { ...base, state: r.reason === 'pacing' ? 'pool' : 'waiting', next: { event: eventOf(r.reason), at: nextPass } };
}

export function nextActivities(line, { now = Date.now() } = {}) {
  if (!line) return null;
  const activities = (line.candidates ?? []).map((r) => activityOf(r, line, now));
  return { at: line.at ?? null, next_check: nextCheck(activities), activities };
}

// The first time any waiting ticket may be looked at again, or null with none waiting. One with no known
// time gives way to one with a time.
function nextCheck(activities) {
  const waits = activities.filter((a) => a.next && a.state !== 'running').map((a) => a.next);
  return waits.reduce((a, b) => (!a || (b.at != null && (a.at == null || b.at < a.at)) ? b : a), null);
}

const lastLine = (b) => (b.stateDir ? parsedFile('pass decisions', decisionsPath(b.stateDir), () => lastJsonLine(decisionsPath(b.stateDir))) : null);

// The last pass of each of `batches` that wrote a line, as that line has it: { batch, at, usage, counts },
// `usage` the limit it held starts on without its reading's age, or null.
export const batchPasses = (batches) => batches.flatMap((b) => {
  const line = lastLine(b);
  if (!line) return [];
  const { reading_age_s: _, ...usage } = line.usage ?? {};
  return [{ batch: b.batch ?? null, at: line.at ?? null, usage: line.usage ? usage : null, counts: line.counts ?? null }];
});

// The projection of the last pass of each of `batches` ({ stateDir, batch, q }), for Usage: each ticket
// with its batch. A ticket the queue has moved on since that pass (started, parked, done) is left out.
export const batchActivities = (batches, now = Date.now()) => batches.flatMap((b) => {
  const line = lastLine(b);
  const started = new Set((line?.candidates ?? []).filter((r) => r.verdict === 'started').map((r) => r.key));
  return (nextActivities(line, { now })?.activities ?? [])
    .filter((a) => b.q?.tickets?.[a.key]?.state === (started.has(a.key) ? 'running' : 'triaged'))
    .map((a) => ({ batch: b.batch ?? null, ...a }));
});

// Both, as a repo's row carries them (desk-q-model.mjs).
export const batchesNext = (batches, now) => ({ next: batchActivities(batches, now), passes: batchPasses(batches) });
