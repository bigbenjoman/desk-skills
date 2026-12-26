#!/usr/bin/env node
// The machine's GitHub budget: what is left of each rate-limit bucket (core, graphql, search, ...) for
// each token identity (gh-calls.mjs identityOf), kept from the rate-limit headers of the answers the
// mirror daemon (mirror/mirror.mjs) and the gh wrapper (gh-calls.mjs wrap, for `gh api -i`) already get,
// so no desk process has to ask GitHub for it.
//
//   <mirror root>/budget.json      { <identity>: { <resource>: { readings: [reading] } } }
//                                  reading: { limit, remaining, used, reset, at, source[, refused,
//                                  request_id] }, source mirror, wrapper or rate_limit
//   <mirror root>/budget.log       refusals, secondary limits, refusal probes (probeRefusal) and missing
//                                  figures, one line each; moved to budget.log.1 once it passes LOG_MAX_BYTES
//   <mirror root>/budget-missing.json   { <identity>: <when a missing figure was last logged> }
//   <mirror root>/budget-probe.json     { <identity>: <when a refusal was last probed> }
//   <mirror root>/budget-refresh.json   { at }: when the gh wrapper last started a background refresh
//   <mirror root>/budget-conflicts.json { <id>: { at, until } }: the spawn hold's disagreeing readings
//                                       already logged (logConflict), each until both resets pass
//
// A bucket keeps one reading per reset time (two within SAME_RESET_S are one, the one seen later kept):
// GitHub has been seen to answer one login on one token from two records with different resets, one
// empty and one not, while /rate_limit read healthy. So the figure is the lowest remaining and the
// latest reset of the readings whose reset has not passed. A refused answer (refusal) reads as 0 left
// until its own reset, and no later reading for that reset replaces it: it only dates the refusal as
// checked then (checked_at). buckets.json (store.mjs) stays the mirror's own gate on its reads; this
// file is the figure everything else reads.
//
// A figure is fresh for FRESH_MS. Past that, the next process needing it (ensure) refreshes it with
// one `gh api rate_limit`, which GitHub does not count, while a mirror daemon is running: one process
// at a time machine-wide. The gh wrapper hands that refresh to a detached `gh-budget.mjs refresh`, so
// the call it checked for never waits on it. With no daemon running, or no reading, there is no
// figure, and that is logged at most once a minute per identity.
//
// An empty bucket holds reads (readHold): the gh wrapper fails a worker's read at once with BUDGET_EXIT
// until the bucket resets, and a background process's until the reset plus its share of HOLD_JITTER_MS,
// so they do not all go the moment it resets. Writes, and a read made to confirm a write, are never
// held (gh-calls.mjs), nor is anything with no figure. With the machine profile's `github-reserve` row
// on, the mirror keeps RESERVE_SHARE of each bucket in reserve (belowReserve; mirror.mjs). With its
// `github-budget-hold` row on, a pass starts no worker while a bucket is below that reserve (or empty,
// with the reserve off) and resets over 10 minutes from now (spawnHold; health.mjs budgetHold).
//
//   node gh-budget.mjs report [--no-refresh]    each identity's core and GraphQL figure, with its age
//                                               and, where a bucket has more than one, every reading
//   node gh-budget.mjs refresh <resource>       ensure, for the identity this environment's token is
//   node gh-budget.mjs hold-left                the seconds until a background read by this environment's
//                                               identity may go (heldUntil: the refusal hold or an empty
//                                               bucket), 0 where nothing holds it; the merge driver waits it
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tryLock, unlock, withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { splitHttp } from './http-answer.mjs';
// Not gh-calls.mjs, which loads this from inside its own top-level await: its caller passes the
// identity, the real gh and an env whose PATH holds no wrapper.
import { mirrorDown, mirrorRoot } from './mirror/store.mjs';

export const FRESH_MS = 60 * 1000;
export const MISSING_EVERY_MS = 60 * 1000;
export const SAME_RESET_S = 2;
export const KEEP = 6;
export const REFUSED_FALLBACK_S = 60;
// The exit code of a gh read the wrapper did not send because its bucket is empty (readHold): neither
// gh's own codes (1 error, 2 cancelled, 4 signed out, 8 checks pending) nor a shell's (126, 127, 128+).
// Callers read it as "not read", never as signed out or no such thing (merge-driver-lib.sh signed_out,
// pr-watch.mjs). gh-shim/gh names it too.
export const BUDGET_EXIT = 75;
// A background process's read of an empty bucket waits out the reset plus up to this long, its own
// share of it (jitterMs), so the processes held on one reset do not all go at once.
export const HOLD_JITTER_MS = 120 * 1000;
// The machine profile's row that keeps a reserve of each bucket for writes and the person's own
// sessions (the mirror reads less below it: mirror.mjs), and the share of the limit kept when it is on.
export const RESERVE_BEHAVIOUR = 'github-reserve';
export const RESERVE_SHARE = 0.15;
// The share this machine keeps in reserve: RESERVE_SHARE while the github-reserve row is on, else 0.
// `rowOf` reads a machine profile row (desk-env.mjs machineBehaviour), passed in as this file loads no
// config; a profile that does not read throws, and each caller reads that as no reserve.
export const reserveShare = (rowOf) => (rowOf(RESERVE_BEHAVIOUR)?.value === 'on' ? RESERVE_SHARE : 0);
// The machine profile's row that holds new worker spawns while a bucket is low (spawnHold; health.mjs
// budgetHold), and how near a low bucket's reset must be for it to hold none: a worker started then
// meets a refilled bucket by the time it first reads.
export const SPAWN_HOLD_BEHAVIOUR = 'github-budget-hold';
export const SPAWN_HOLD_NEAR_MS = 10 * 60 * 1000;
const LOG_MAX_BYTES = 1024 * 1024;
const REFRESH_TIMEOUT_MS = 5 * 1000;
export const SHOWN = ['core', 'graphql'];

export const budgetFile = (root = mirrorRoot()) => join(root, 'budget.json');
export const budgetLog = (root = mirrorRoot()) => join(root, 'budget.log');
const missingFile = (root) => join(root, 'budget-missing.json');
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const readBudget = (root = mirrorRoot()) => readJson(budgetFile(root)) ?? {};

const logSize = (file) => { try { return statSync(file).size; } catch { return 0; } };
// Adds a line to budget.log, first moving the file to budget.log.1 once it passes LOG_MAX_BYTES (a rename,
// so a line another process appends meanwhile lands in one file or the other). The move is made by one
// process at a time, which reads the size again once it holds the lock: two processes that both saw a
// full log would otherwise move it twice, the second over the first's budget.log.1. One that finds the
// lock held leaves the move to its holder. Never throws.
export function logLine(line, { root = mirrorRoot(), now = Date.now() } = {}) {
  try {
    mkdirSync(root, { recursive: true });
    const file = budgetLog(root);
    if (logSize(file) > LOG_MAX_BYTES) {
      const dir = lockDir(root, 'log');
      if (tryLock(dir, { maxAgeMs: 10 * 1000 }) === true) {
        try { if (logSize(file) > LOG_MAX_BYTES) renameSync(file, `${file}.1`); } catch { /* left for the next line */ } finally { unlock(dir); }
      }
    }
    appendFileSync(file, `${new Date(now).toISOString()} ${line}\n`);
    return true;
  } catch { return false; }
}

// An answer's head (the status line and headers `gh api -i` prints, as http-answer.mjs splitHttp cuts it) as
// { resource, limit, remaining, used, reset, request_id, retry_after, headers }, `headers` every
// x-ratelimit-* header as GitHub sent it. Numbers are null where the header is missing.
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export function headersOf(head) {
  const h = String(head ?? '');
  const get = (name) => new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, 'im').exec(h)?.[1] ?? null;
  const headers = {};
  for (const m of h.matchAll(/^(x-ratelimit-[\w-]+):[ \t]*(.+?)[ \t]*$/gim)) headers[m[1].toLowerCase()] = m[2];
  return {
    resource: get('x-ratelimit-resource'), limit: num(get('x-ratelimit-limit')), remaining: num(get('x-ratelimit-remaining')),
    used: num(get('x-ratelimit-used')), reset: num(get('x-ratelimit-reset')),
    request_id: get('x-github-request-id'), retry_after: num(get('retry-after')), headers,
  };
}

// Whether an answer was refused for its rate limit: 'primary' when the bucket is spent (a 403 or 429
// with 0 remaining, a "rate limit exceeded" message, or a GraphQL RATE_LIMITED error, which comes back
// as HTTP 200), 'secondary' for a 403 or 429 GitHub says to retry after with the bucket not spent (an
// abuse limit, which says nothing about the bucket), else null. `body` is the answer's text or JSON.
export function refusal({ status, remaining = null, retry_after = null }, body = '') {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  if (/"type"\s*:\s*"RATE_LIMITED"/.test(text)) return 'primary';
  if (status !== 403 && status !== 429) return null;
  if (remaining === 0) return 'primary';
  if (/secondary rate limit/i.test(text)) return 'secondary';
  if (/API rate limit (already )?exceeded/i.test(text)) return 'primary';
  return retry_after != null ? 'secondary' : null;
}

// One answer as a reading for its bucket, or null where it carried no rate-limit headers and was not
// refused. `head`, `status` and `body` are the answer as splitHttp reads it, and `resource` the bucket to
// file it under where the answer does not name one. A refused one reads 0 left, until its reset, else
// after its retry-after, else REFUSED_FALLBACK_S; `reset_from` says which of the last two.
export function readingOf(head, { status = null, body = '', resource = null, source, now = Date.now() } = {}) {
  const h = { ...headersOf(head), status };
  const refused = refusal(h, body);
  if (h.remaining == null && refused !== 'primary') return null;
  const r = { resource: h.resource || resource || 'core', limit: h.limit, remaining: h.remaining, used: h.used, reset: h.reset,
    at: new Date(now).toISOString(), source };
  if (h.request_id) r.request_id = h.request_id;
  if (refused === 'primary') {
    r.refused = true;
    r.remaining = 0;
    if (r.reset == null) {
      r.reset = Math.ceil(now / 1000) + (h.retry_after ?? REFUSED_FALLBACK_S);
      r.reset_from = h.retry_after != null ? 'retry-after' : `${REFUSED_FALLBACK_S}s, no reset header`;
    }
  }
  return { reading: r, refused, headers: h };
}

// /rate_limit's answer as one reading per resource it lists.
export function readingsFromRateLimit(json, now = Date.now()) {
  const at = new Date(now).toISOString();
  return Object.entries(json?.resources ?? {}).filter(([, v]) => Number.isFinite(v?.remaining))
    .map(([resource, v]) => ({ resource, limit: v.limit ?? null, remaining: v.remaining, used: v.used ?? null, reset: v.reset ?? null, at, source: 'rate_limit' }));
}

const live = (r, now) => Number.isFinite(r?.reset) && r.reset * 1000 > now;
// An empty reading is kept HOLD_JITTER_MS past its reset, for a background read's hold (readHold); no
// figure reads it once its reset has passed.
const keptAt = (r, now) => live(r, now) || (r?.remaining === 0 && Number.isFinite(r?.reset) && r.reset * 1000 + HOLD_JITTER_MS > now);
// When a reading was last seen to hold: its own time, or a later one that found its refusal standing.
const seen = (r) => Math.max(Date.parse(r.at), Date.parse(r.checked_at ?? r.at));
// Of two readings for one reset, the one to keep: a refusal over one that was not, which only dates it
// as checked then; else the one seen later.
function kept(was, r) {
  if (was.refused && !r.refused) return seen(r) > seen(was) ? { ...was, checked_at: r.at } : was;
  if (r.refused && !was.refused) return r;
  return seen(r) >= seen(was) ? r : was;
}
// A bucket's readings with `r` added: one per reset (within SAME_RESET_S, kept); none whose reset has
// passed, but for an empty one in its HOLD_JITTER_MS after; at most KEEP, the latest seen first, never
// dropping a refused one.
export function addReading(readings, r, now = Date.now()) {
  let list = (readings ?? []).filter((x) => keptAt(x, now));
  if (live(r, now)) {
    const same = list.find((x) => Math.abs(x.reset - r.reset) <= SAME_RESET_S);
    list = same ? list.map((x) => (x === same ? kept(same, r) : x)) : [...list, r];
  }
  list.sort((a, b) => seen(b) - seen(a));
  const refused = list.filter((x) => x.refused);
  const rest = list.filter((x) => !x.refused).slice(0, Math.max(0, KEEP - refused.length)); // cut-ok: a list
  return list.filter((x) => x.refused || rest.includes(x));
}

// The budget with `readings` ([{ resource, ...reading }]) added under `identity`, every reading whose
// reset has passed dropped, and every bucket and identity left empty removed. Pure.
export function merged(budget, identity, readings, now = Date.now()) {
  const out = {};
  for (const [id, buckets] of Object.entries(budget ?? {})) {
    for (const [res, b] of Object.entries(buckets ?? {})) {
      const kept = addReading(b?.readings, null, now);
      if (kept.length) (out[id] ??= {})[res] = { readings: kept };
    }
  }
  for (const { resource, ...r } of readings) {
    const b = ((out[identity] ??= {})[resource] ??= { readings: [] });
    b.readings = addReading(b.readings, r, now);
    if (!b.readings.length) delete out[identity][resource];
  }
  if (out[identity] && !Object.keys(out[identity]).length) delete out[identity];
  return out;
}

// A bucket's figure: { remaining, limit, reset, at, age_s, readings } from its readings whose reset has
// not passed, the lowest remaining and the latest reset of them, `at` when the latest was seen, or null
// when none has.
export function figure(bucket, now = Date.now()) {
  const rs = (bucket?.readings ?? []).filter((r) => live(r, now));
  if (!rs.length) return null;
  const newest = rs.reduce((a, b) => (seen(b) > seen(a) ? b : a));
  const at = new Date(seen(newest)).toISOString();
  return {
    remaining: Math.min(...rs.map((r) => r.remaining)), limit: newest.limit, reset: Math.max(...rs.map((r) => r.reset)),
    at, age_s: Math.max(0, Math.round((now - Date.parse(at)) / 1000)), readings: rs,
  };
}

// A bucket's figure as below the reserve: its remaining under `share` of its limit. -> { remaining,
// limit, reset, kept } (`kept` the reserve, in calls), or null where it is not, or there is no figure
// (`f` null) or no limit to take a share of.
export function belowReserve(f, share = RESERVE_SHARE) {
  if (!f || !(share > 0) || !Number.isFinite(f.limit) || f.limit <= 0) return null;
  const kept = Math.ceil(f.limit * share);
  return f.remaining < kept ? { remaining: f.remaining, limit: f.limit, reset: f.reset, kept } : null;
}

// A reading as a hold records it: { remaining, limit, reset (s), at, source }.
const readingOfHold = (r) => ({ remaining: r.remaining, limit: r.limit ?? null, reset: r.reset, at: new Date(seen(r)).toISOString(), source: r.source ?? null });
// Of a figure's readings, the one that set its remaining (the lowest, the latest seen of equals), and a
// reading of another record (another reset) seen after it with at least `kept` left (at least one, with
// no reserve), the latest of those: the two disagree on what is left. -> { reading, conflict } or {}
// where the figure carries no readings.
export function holdReadings(f, kept = 0) {
  const rs = (f?.readings ?? []).filter((r) => Number.isFinite(r?.remaining));
  if (!rs.length) return {};
  const low = rs.reduce((a, b) => (b.remaining < a.remaining || (b.remaining === a.remaining && seen(b) > seen(a)) ? b : a));
  const later = rs.filter((r) => seen(r) > seen(low) && Math.abs(r.reset - low.reset) > SAME_RESET_S && r.remaining >= Math.max(1, kept));
  const conflict = later.length ? later.reduce((a, b) => (seen(b) > seen(a) ? b : a)) : null;
  return { reading: readingOfHold(low), ...(conflict ? { conflict: readingOfHold(conflict) } : {}) };
}
// A recorded reading in words: "731 of 5000 left for the reset at <ISO>, seen at <ISO> (mirror)".
export const readingText = (r) => `${r.remaining} of ${r.limit ?? '?'} left for the reset at ${new Date(r.reset * 1000).toISOString()}, seen at ${r.at}${r.source ? ` (${r.source})` : ''}`;

// Whether the budget holds new worker spawns: `figs` each bucket's figure ({ core, graphql }, a null
// one not read), low while below the reserve (`share`, the machine's reserve share: belowReserve) or,
// with no reserve, empty, and its reset more than SPAWN_HOLD_NEAR_MS away. Of several low buckets, the
// one resetting last holds. -> { resource, remaining, limit, kept, reset (s)[, reading, conflict] }
// (holdReadings: where the figure carries its readings, the one that set it and a later one that
// disagrees), or null: nothing low, or no figure read, holds nothing.
export function spawnHold(figs, { share = 0, now = Date.now() } = {}) {
  const low = Object.entries(figs ?? {}).flatMap(([resource, f]) => {
    if (!f || !(f.reset * 1000 - now > SPAWN_HOLD_NEAR_MS)) return [];
    const below = share > 0 ? belowReserve(f, share) : f.remaining === 0 ? { remaining: 0, limit: f.limit, reset: f.reset, kept: 0 } : null;
    return below ? [{ resource, ...below, ...holdReadings(f, below.kept) }] : [];
  });
  return low.length ? low.reduce((a, b) => (b.reset > a.reset ? b : a)) : null;
}

// A hold's two disagreeing readings (spawnHold's `reading` and `conflict`) for `identity`, logged to
// budget.log once machine-wide: budget-conflicts.json keeps each pair of records (by their resets, so a
// record read again is the same pair) logged until both resets pass.
// -> the line logged, or null (no conflict, already logged, or not written).
const conflictsFile = (root) => join(root, 'budget-conflicts.json');
export function logConflict(identity, hold, { root = mirrorRoot(), now = Date.now() } = {}) {
  const a = hold?.reading, b = hold?.conflict;
  if (!a || !b) return null;
  const id = `${identity} ${hold.resource} ${a.reset} ${b.reset}`;
  const line = `conflict ${identity} ${hold.resource}: the spawn hold's reading says ${readingText(a)}; a later reading says ${readingText(b)}`;
  try {
    let fresh = false;
    withDirLock(lockDir(root, 'conflict'), () => {
      const all = Object.fromEntries(Object.entries(readJson(conflictsFile(root)) ?? {}).filter(([, v]) => Number(v?.until) * 1000 > now));
      if (all[id] || !logLine(line, { root, now })) return; // marked only once logged, so a failed append is tried again
      all[id] = { at: new Date(now).toISOString(), until: Math.max(a.reset, b.reset) };
      writeJsonAtomic(conflictsFile(root), all);
      fresh = true;
    }, { waitMs: 2000, maxAgeMs: 30 * 1000 });
    return fresh ? line : null;
  } catch { return null; }
}

// A background process's share of HOLD_JITTER_MS for a reset, the same for every read one process
// makes (`seed`, its pid) and spread over 0 to HOLD_JITTER_MS across processes. -> ms
export function jitterMs(seed, reset) {
  const h = createHash('sha256').update(`${seed}:${reset}`).digest();
  return Math.floor((h.readUInt32BE(0) / 0xffffffff) * HOLD_JITTER_MS);
}

// The delay a ticket parked on GitHub's limit adds to the reset it waits for (clears-when.mjs
// transientTimer's ghJitter): its jitterMs share, where the spawn hold is `on`, else none (null).
export const parkJitter = (key, on) => (on ? (atMs) => jitterMs(key, Math.round(atMs / 1000)) : null);

// Whether a read from `resource` by a process in `role` is held for an empty bucket, from `budget`
// (budget.json as read) under `identity`. A worker's read is held while the bucket's figure reads 0 left,
// until its reset; a background one's until that reset plus its jitterMs share (`seed`), read from the
// empty readings kept past their reset too. Any other role, no figure and no empty reading hold nothing.
// -> { resource, until (ms), reset (s) } or null.
export function readHold({ budget, identity, resource, role, now = Date.now(), seed = process.ppid }) {
  if ((role !== 'worker' && role !== 'background') || !resource) return null;
  const readings = budget?.[identity]?.[resource]?.readings ?? [];
  if (role === 'worker') {
    const f = figure({ readings }, now);
    if (!f || f.remaining !== 0) return null;
    const reset = Math.max(...f.readings.filter((r) => r.remaining === 0).map((r) => r.reset));
    return { resource, until: reset * 1000, reset };
  }
  const empty = readings.filter((r) => keptAt(r, now) && r.remaining === 0);
  if (!empty.length) return null;
  const reset = Math.max(...empty.map((r) => r.reset));
  const until = reset * 1000 + jitterMs(seed, reset);
  return until > now ? { resource, until, reset } : null;
}

// ---- the refusal hold ------------------------------------------------------------------------------
// The counter that refuses a call is not always the one /rate_limit reads: GraphQL has been refused for a
// user while the token's rate_limit read showed thousands of points left, so an empty bucket never showed
// and readHold held nothing. So the first refusal any desk gh call sees (refusedBy) writes a hold of its
// own, from the refusal itself, for every read by the identity that was refused, whichever bucket:
//
//   <mirror root>/budget-hold.json   { <identity>: { at, until (ms), reset (s or null), resource, from, why } }
//
// `until` is the refusal's reset header plus up to REFUSAL_JITTER_MS, else, with no reset header, the next
// :05 past the hour (UTC) plus the same. A worker's or background process's read (refusalHold) is held
// until then, as readHold holds one; writes and confirming reads are never held (gh-calls.mjs heldFor).
export const HOLD_FILE = 'budget-hold.json';
export const REFUSAL_JITTER_MS = 60 * 1000;
export const holdFile = (root = mirrorRoot()) => join(root, HOLD_FILE);
export const readHolds = (root = mirrorRoot()) => readJson(holdFile(root)) ?? {};

// Whether a gh call's answer was a primary rate-limit refusal, from what the gh wrapper saw of it: gh's
// stderr (PRIMARY_REFUSAL: GraphQL's "API rate limit already exceeded for user ID …", REST's "API rate
// limit exceeded for user ID …" or "… for installation ID …") or, for `gh api -i`, the answer's head (a
// 403 or 429 with 0 remaining, or GraphQL's RATE_LIMITED: refusal). A secondary (abuse) limit says
// nothing about the counter, and the search bucket's "exceeded for search" resets within the minute, so
// neither is one.
// -> { reset (s, from the headers) or null, resource or null, request_id } or null.
const PRIMARY_REFUSAL = /already exceeded|API rate limit exceeded for (?:user|installation) ID/i;
export function refusedBy({ stderr = '', head = null, body = '' } = {}) {
  const h = head ? { ...headersOf(head), status: Number(/^HTTP\/[\d.]+ (\d{3})/.exec(String(head))?.[1]) || null } : null;
  const byHead = h && refusal(h, body) === 'primary';
  if (!byHead && !PRIMARY_REFUSAL.test(String(stderr ?? ''))) return null;
  return { reset: h?.reset ?? null, resource: h?.resource ?? null, request_id: h?.request_id ?? null };
}

// The next :05 past the hour after `now` (UTC), in ms.
export function nextFivePast(now = Date.now()) {
  const d = new Date(now);
  d.setUTCMinutes(5, 0, 0);
  if (d.getTime() <= now) d.setUTCHours(d.getUTCHours() + 1);
  return d.getTime();
}

// When a refusal's hold ends: its reset (s) plus `jitter` (0 to 1) of REFUSAL_JITTER_MS, else, with no
// reset, the next :05 past the hour plus the same. A reset already past reads as none. -> { until, from }
export function refusalUntil({ reset = null, now = Date.now(), jitter = Math.random() } = {}) {
  const extra = Math.floor(Math.min(1, Math.max(0, Number(jitter) || 0)) * REFUSAL_JITTER_MS);
  if (Number.isFinite(reset) && reset * 1000 > now) return { until: reset * 1000 + extra, from: 'the reset header' };
  return { until: nextFivePast(now) + extra, from: 'the next :05 past the hour, no reset header' };
}

// The hold standing for `identity` at `now`, from `holds` (budget-hold.json as read), or null.
export function refusalHold({ holds, identity, now = Date.now() }) {
  const h = holds?.[identity];
  return h && Number.isFinite(h.until) && h.until > now ? h : null;
}

// Writes the hold a refusal starts for `identity` (refused: refusedBy's), under the write lock, and logs
// it. One already standing that ends later is kept: a second refusal never shortens a hold. Holds past
// their end are dropped. -> { hold, wrote } (wrote false where a later one stood). Throws where the file
// cannot be written.
export function holdFromRefusal(identity, refused, { root = mirrorRoot(), now = Date.now(), jitter = Math.random(), why = 'a call was refused' } = {}) {
  const { until, from } = refusalUntil({ reset: refused?.reset ?? null, now, jitter });
  const hold = { at: new Date(now).toISOString(), until, reset: Number.isFinite(refused?.reset) ? refused.reset : null, resource: refused?.resource ?? null, from, why };
  mkdirSync(root, { recursive: true });
  let wrote = false, kept = hold;
  withDirLock(lockDir(root, 'write'), () => {
    const all = Object.fromEntries(Object.entries(readHolds(root)).filter(([, h]) => Number.isFinite(h?.until) && h.until > now));
    if (all[identity]?.until >= until) { kept = all[identity]; return; }
    all[identity] = hold;
    writeJsonAtomic(holdFile(root), all);
    wrote = true;
  }, { waitMs: 2000, maxAgeMs: 30 * 1000 });
  if (wrote) {
    logLine(`${identity}: ${why}${refused?.request_id ? ` (request id ${refused.request_id})` : ''}, so worker and background reads are held until ${new Date(until).toISOString()} (${from}, plus jitter); writes are still sent.`, { root, now });
  }
  return { hold: kept, wrote };
}

// When a background read by `identity` may next go, in ms, from either hold (the refusal hold, and
// readHold's on any empty bucket, its jitter seeded by `seed`), or null where none holds it.
export function heldUntil({ root = mirrorRoot(), identity, now = Date.now(), seed = process.pid } = {}) {
  const r = refusalHold({ holds: readHolds(root), identity, now });
  const budget = readBudget(root);
  const empty = Object.keys(budget?.[identity] ?? {}).map((resource) => readHold({ budget, identity, resource, role: 'background', now, seed })?.until ?? null);
  const all = [r?.until ?? null, ...empty].filter(Number.isFinite);
  return all.length ? Math.max(...all) : null;
}
// Why a read by `identity` that just failed is held for the budget (heldUntil), in words, or null where
// nothing holds it, or the files cannot be read. Never throws.
export function holdWhy(opts = {}) {
  try {
    const until = heldUntil(opts);
    return until ? `GitHub reads are held for the budget until ${new Date(until).toISOString()} (a refusal, or an empty bucket)` : null;
  } catch { return null; }
}

const lockDir = (root, name) => join(root, `budget-${name}.lock`);
// Adds `readings` under `identity` to budget.json, under the write lock, and logs each refused one with
// its rate-limit headers and request id. `answers` ([{ reading, refused, headers }], from readingOf) are
// logged as well as added. -> the lines logged. Throws where the file cannot be written.
export function record(identity, { readings = [], answers = [], root = mirrorRoot(), now = Date.now() } = {}) {
  const all = [...readings, ...answers.map((a) => a.reading)];
  const lines = [];
  for (const a of answers) {
    const r = a.reading;
    const hs = Object.entries(a.headers?.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || 'no x-ratelimit headers';
    const id = `request id ${a.headers?.request_id ?? 'none'}`;
    if (a.refused === 'primary') {
      lines.push(`${identity}: a ${r.resource} call was refused as rate limited (HTTP ${a.headers?.status ?? '?'}, by the ${r.source}): ${hs}; ${id}. The ${r.resource} bucket reads empty until ${new Date(r.reset * 1000).toISOString()}${r.reset_from ? ` (${r.reset_from})` : ''}.`);
    } else if (a.refused === 'secondary') {
      lines.push(`${identity}: a ${r.resource} call met a secondary rate limit (HTTP ${a.headers?.status ?? '?'}, retry after ${a.headers?.retry_after ?? '?'}s, by the ${r.source}): ${hs}; ${id}. The bucket is not marked empty.`);
    }
  }
  if (all.length) {
    mkdirSync(root, { recursive: true });
    withDirLock(lockDir(root, 'write'), () => writeJsonAtomic(budgetFile(root), merged(readBudget(root), identity, all, now)), { waitMs: 2000, maxAgeMs: 30 * 1000 });
  }
  for (const l of lines) logLine(l, { root, now });
  return lines;
}

// Runs `gh <args>` with `env`'s token, by `gh`, the real gh's absolute path (never the wrapper, so the
// read is not itself checked or logged), ended after REFRESH_TIMEOUT_MS. -> { out, err, code } | { error }
function ghOut(gh, args, env) {
  return new Promise((done) => {
    let out = '', err = '', over = false;
    const end = (v) => { if (!over) { over = true; clearTimeout(timer); done(v); } };
    let child;
    try { child = spawn(gh, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { end({ error: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } end({ error: `no answer in ${REFRESH_TIMEOUT_MS / 1000}s` }); }, REFRESH_TIMEOUT_MS);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => end({ error: e.message }));
    child.on('close', (code) => end({ out, err, code }));
  });
}
const firstLine = (s) => String(s ?? '').trim().split('\n')[0];

// Runs `gh api rate_limit` (ghOut). -> { json } | { error }
async function rateLimitRead(env, gh) {
  const r = await ghOut(gh, ['api', 'rate_limit'], env);
  if (r.error) return r;
  if (r.code !== 0) return { error: `gh api rate_limit exited ${r.code}${r.err.trim() ? `: ${firstLine(r.err)}` : ''}` };
  try { return { json: JSON.parse(r.out) }; } catch { return { error: 'gh api rate_limit printed no JSON' }; }
}

// Refreshes `identity`'s figure with one /rate_limit read, unless another process is already doing so
// or `resource`'s figure turned fresh meanwhile. -> { ok } | { busy } | { error }
export async function refresh(identity, resource, { root = mirrorRoot(), now = () => Date.now(), env = process.env, gh = null } = {}) {
  if (!gh) return { error: 'the real gh was not found' };
  mkdirSync(root, { recursive: true });
  const dir = lockDir(root, 'refresh');
  if (tryLock(dir, { maxAgeMs: 2 * REFRESH_TIMEOUT_MS }) !== true) return { busy: true };
  try {
    const f = figure(readBudget(root)[identity]?.[resource], now());
    if (f && f.age_s * 1000 <= FRESH_MS) return { ok: true };
    const r = await rateLimitRead(env, gh);
    if (r.error) return { error: r.error };
    record(identity, { readings: readingsFromRateLimit(r.json, now()), root, now: now() });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  } finally { unlock(dir); }
}

// Whether to start a background refresh: true, noted in budget-refresh.json, unless one was started in
// the last 2 × REFRESH_TIMEOUT_MS, so a burst of calls on a stale figure starts one, not one each.
function claimRefresh(root, now) {
  const file = join(root, 'budget-refresh.json');
  if (now - Date.parse(readJson(file)?.at ?? '') < 2 * REFRESH_TIMEOUT_MS) return false;
  try { mkdirSync(root, { recursive: true }); writeJsonAtomic(file, { at: new Date(now).toISOString() }); return true; } catch { return false; }
}

// Logs that `identity` has no figure, unless it was logged in the last MISSING_EVERY_MS or another
// process is logging one now. -> whether it logged.
export function noteMissing(identity, why, { root = mirrorRoot(), now = Date.now() } = {}) {
  const dir = lockDir(root, 'missing');
  try { mkdirSync(root, { recursive: true }); } catch { /* the lock says */ }
  if (tryLock(dir, { maxAgeMs: 10 * 1000 }) !== true) return false;
  try {
    const last = readJson(missingFile(root)) ?? {};
    if (last[identity] && now - Date.parse(last[identity]) < MISSING_EVERY_MS) return false;
    last[identity] = new Date(now).toISOString();
    try { writeJsonAtomic(missingFile(root), last); } catch { /* logged below all the same */ }
    return logLine(`${identity}: no GitHub budget figure (${why}), so calls go out as before`, { root, now });
  } finally { unlock(dir); }
}

// The figure for the bucket a call spends from, as a process about to make it needs it: a fresh one
// as it stands (no GitHub call), else refreshed while a mirror daemon runs, else none, logged at most
// once a minute. `identity` is whose token `env` carries (gh-calls.mjs identityOf), and `gh` the real
// gh's absolute path, which a refresh runs with `env`. `background`, where given, is handed the refresh
// instead (the gh wrapper's detached `refresh`), and the stale figure returned meanwhile.
// -> { figure, fresh, why }; figure null when there is none.
export async function ensure({ identity, resource = 'core', root = mirrorRoot(), now = () => Date.now(), env = process.env, gh = null, live, background = null } = {}) {
  const read = () => figure(readBudget(root)[identity]?.[resource], now());
  let f = read();
  if (f && f.age_s * 1000 <= FRESH_MS) return { figure: f, fresh: true, why: null };
  let why = mirrorDown({ root, now: now(), live });
  if (!why && background) {
    if (claimRefresh(root, now())) background(resource);
    return { figure: f, fresh: false, why: 'it is being refreshed in the background' };
  }
  if (!why) {
    const r = await refresh(identity, resource, { root, now, env, gh });
    if (r.busy) return { figure: f, fresh: false, why: 'another process is refreshing it' };
    f = read();
    if (r.ok && f) return { figure: f, fresh: true, why: null };
    why = r.error ? `the rate_limit read failed: ${r.error}` : `rate_limit named no ${resource} bucket`;
  }
  const stale = f ? `${why}; the last reading is ${f.age_s}s old` : why;
  noteMissing(identity, stale, { root, now: now() });
  return { figure: null, fresh: false, why: stale };
}

// ---- the refusal probe --------------------------------------------------------------------------------

// A gh call refused for a rate limit (gh-calls.mjs refusedLine) has the gh wrapper read which counter
// refused it: one `gh api graphql -i` of PROBE_QUERY and one `gh api -i rate_limit`, their
// PROBE_HEADERS and the counts their bodies give logged to budget.log as one `refusal probe` line,
// at most once every PROBE_EVERY_MS for an identity, however many calls are refused meanwhile. The token's
// rate_limit counter has been seen reading `used 0` while the counter refusing GraphQL calls was still
// spent, with a different reset, so both are kept side by side (refusalLines).
export const PROBE_EVERY_MS = 60 * 1000;
export const PROBE_QUERY = '{ rateLimit { used remaining resetAt } }';
export const PROBE_HEADERS = ['x-ratelimit-resource', 'x-ratelimit-used', 'x-ratelimit-reset'];
const PROBE_MARK = ': refusal probe ';
const probeFile = (root) => join(root, 'budget-probe.json');

// Whether this process probes `identity`'s refusal now: true, noted in budget-probe.json, unless one was
// made in the last PROBE_EVERY_MS or another process holds the claim.
function claimProbe(root, identity, now) {
  try { mkdirSync(root, { recursive: true }); } catch { /* the lock says */ }
  const dir = lockDir(root, 'probe');
  if (tryLock(dir, { maxAgeMs: 10 * 1000 }) !== true) return false;
  try {
    const last = readJson(probeFile(root)) ?? {};
    if (now - Date.parse(last[identity] ?? '') < PROBE_EVERY_MS) return false;
    last[identity] = new Date(now).toISOString();
    writeJsonAtomic(probeFile(root), last);
    return true;
  } catch { return false; } finally { unlock(dir); }
}

// One probe read as budget.log keeps it: its HTTP status and PROBE_HEADERS as GitHub sent them (null
// where missing), and its body's JSON. A read gh printed nothing for -> { error }.
function probeRead(r) {
  if (r.error) return { error: r.error };
  if (!String(r.out ?? '').trim()) return { error: `gh exited ${r.code}${r.err?.trim() ? `: ${firstLine(r.err)}` : ' and printed nothing'}` };
  const { status, head, body } = splitHttp(r.out);
  const h = headersOf(head).headers;
  let json = null;
  try { json = JSON.parse(body); } catch { /* no counts below */ }
  return { status, headers: Object.fromEntries(PROBE_HEADERS.map((k) => [k, h[k] ?? null])), json };
}

// Probes the counter that refused `identity`'s call (above), `refused` ({ cmd, bucket, caller, stderr })
// naming the call and the bucket it spends from (gh-calls.mjs bucketOf), by `gh`, the real gh's absolute path, with `env`. -> the line's object, or null where
// another probe was made for `identity` this minute or there is no gh. Never throws.
export async function probeRefusal(identity, { refused = {}, gh = null, env = process.env, root = mirrorRoot(), now = () => Date.now() } = {}) {
  try {
    if (!gh || !claimProbe(root, identity, now())) return null;
    const [g, r] = (await Promise.all([ghOut(gh, ['api', 'graphql', '-i', '-f', `query=${PROBE_QUERY}`], env), ghOut(gh, ['api', '-i', 'rate_limit'], env)])).map(probeRead);
    const rl = g.json?.data?.rateLimit;
    const graphql = g.error ? g : { status: g.status, headers: g.headers, ...(rl ? { rateLimit: { used: num(rl.used), remaining: num(rl.remaining), resetAt: rl.resetAt ?? null } } : {}) };
    const counts = (res) => (res ? { used: num(res.used), remaining: num(res.remaining), reset: num(res.reset) } : null);
    const resources = Object.fromEntries(['graphql', 'core', 'search'].map((k) => [k, counts(r.json?.resources?.[k])]).filter(([, v]) => v));
    const rateLimit = r.error ? r : { status: r.status, headers: r.headers, ...(Object.keys(resources).length ? { resources } : {}) };
    const probe = { ...refused, graphql, rate_limit: rateLimit };
    logLine(`${identity}${PROBE_MARK}${JSON.stringify(probe)}`, { root, now: now() });
    return probe;
  } catch { return null; }
}

// The refusal probes budget.log (and budget.log.1, the lines it moved aside) holds from `from` up to
// `to` (Dates), oldest first. -> [{ at (ms), identity, ...the probe }]
export function refusalsIn(root, from, to) {
  const out = [];
  for (const file of [`${budgetLog(root)}.1`, budgetLog(root)]) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      const sp = l.indexOf(' '), mark = l.indexOf(PROBE_MARK);
      if (sp < 0 || mark < sp) continue;
      const at = Date.parse(l.slice(0, sp)); // cut-ok: to a space's position
      if (!(at >= from.getTime() && at < to.getTime())) continue;
      try { out.push({ at, identity: l.slice(sp + 1, mark), ...JSON.parse(l.slice(mark + PROBE_MARK.length)) }); } catch { /* not a line this wrote */ }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---- the report -------------------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const span = (s) => (s < 120 ? `${Math.round(s)}s` : s < 7200 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`);
const n = (v) => (v == null ? '?' : Number(v).toLocaleString('en-GB'));
const readingWords = (r, now) => `${n(r.remaining)} of ${n(r.limit)} left, resets ${clock(r.reset * 1000)}, read ${span((now - Date.parse(r.at)) / 1000)} ago by the ${r.source}${r.refused ? ', refused' : ''}${r.request_id ? `, request id ${r.request_id}` : ''}`;

// The report's lines: per identity, core and GraphQL each as remaining of limit, its reset in local
// time and the figure's age; every reading under it where it has more than one.
export function reportLines(budget, { now = Date.now(), down = null } = {}) {
  const lines = [`GitHub budget on this computer at ${clock(now)} (local time); ${down ? `${down}, so figures older than ${FRESH_MS / 1000}s are not refreshed` : 'the mirror daemon is running'}`];
  const ids = Object.keys(budget ?? {}).sort();
  if (!ids.length) lines.push('', 'No figure: no GitHub answer has been read on this computer since the last reset.');
  for (const id of ids) {
    lines.push('', id);
    for (const res of SHOWN) {
      const f = figure(budget[id]?.[res], now);
      const label = res === 'core' ? 'core   ' : 'GraphQL';
      if (!f) { lines.push(`  ${label}  no figure`); continue; }
      lines.push(`  ${label}  ${n(f.remaining)} of ${n(f.limit)} left, resets ${clock(f.reset * 1000)} (in ${span(Math.max(0, f.reset - now / 1000))}), figure ${span(f.age_s)} old${f.age_s * 1000 > FRESH_MS ? ' (stale)' : ''}`);
      if (f.readings.length > 1) {
        lines.push(`           from ${f.readings.length} readings with different resets: the lowest remaining and the latest reset`);
        for (const r of f.readings) lines.push(`           ${readingWords(r, now)}`);
      } else if (f.readings[0].refused) lines.push(`           ${readingWords(f.readings[0], now)}`);
    }
  }
  return lines;
}

// The refusal probes (refusalsIn) as report lines: per refusal, when, whose token and the call, then the
// counter that refused it beside the token's own counter for that resource as rate_limit reads it, each
// reset in local time. A GraphQL call's (or one logged before `bucket`) is the GraphQL probe's
// x-ratelimit-resource, used and reset; a REST or search call's is its bucket as rate_limit reads it; a
// secondary limit is no counter, so only the token's own is shown. [] for none.
export function refusalLines(probes) {
  if (!probes.length) return [];
  const at = (s) => (num(s) == null ? '?' : clock(num(s) * 1000));
  const lines = ['', `Rate-limit refusals probed (budget.log, at most one probe a minute per token): ${probes.length}`];
  for (const p of probes) {
    lines.push(`  ${clock(p.at)}  ${p.identity}${p.cmd ? `, ${p.cmd}` : ''}${p.caller ? ` by ${p.caller}` : ''}${p.stderr ? `: ${p.stderr}` : ''}`);
    const r = p.rate_limit ?? {};
    const counter = (c) => `used ${n(c.used)}, resets ${at(c.reset)}`;
    const token = (res) => (r.error ? `the rate_limit probe failed: ${r.error}`
      : r.resources?.[res] ? `the token's own ${res} counter (rate_limit): ${counter(r.resources[res])}`
        : `the token's rate_limit counter: ${r.headers?.['x-ratelimit-resource'] ?? '?'}, used ${n(r.headers?.['x-ratelimit-used'])}, resets ${at(r.headers?.['x-ratelimit-reset'])}`);
    const bucket = p.bucket ?? 'graphql';
    if (/secondary rate limit/i.test(p.stderr ?? '')) {
      lines.push(`    a secondary rate limit, which no counter shows; ${token(bucket)}`);
    } else if (bucket !== 'graphql') {
      lines.push(`    ${r.error ? `the rate_limit probe failed: ${r.error}` : r.resources?.[bucket] ? `refused by the ${bucket} counter (rate_limit): ${counter(r.resources[bucket])}` : `refused by the ${bucket} counter, which the rate_limit read does not show`}`);
    } else {
      const g = p.graphql ?? {}, h = g.headers ?? {};
      const res = h['x-ratelimit-resource'] ?? 'graphql';
      const rl = g.rateLimit ? ` (rateLimit: used ${n(g.rateLimit.used)}, ${n(g.rateLimit.remaining)} left, resets ${g.rateLimit.resetAt ? clock(Date.parse(g.rateLimit.resetAt)) : '?'})` : '';
      const refusedBy = g.error ? `the GraphQL probe failed: ${g.error}` : `refused by the ${res} counter: ${counter({ used: h['x-ratelimit-used'], reset: h['x-ratelimit-reset'] })}${rl}`;
      lines.push(`    ${refusedBy}; ${token(res)}`);
    }
  }
  return lines;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = () => { console.error('usage: gh-budget.mjs report [--no-refresh] | refresh <resource> | hold-left'); process.exitCode = 2; };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  async report(rest) {
    if (!rest.every((a) => a === '--no-refresh')) return usage();
    const root = mirrorRoot();
    if (!rest.includes('--no-refresh')) {
      const C = await import('./gh-calls.mjs');
      const env = { ...process.env, PATH: C.shimmedPath(process.env.PATH, false) };
      for (const resource of SHOWN) await ensure({ identity: C.identityOf(), resource, root, env, gh: C.realGh(env) });
    }
    console.log(reportLines(readBudget(root), { now: Date.now(), down: mirrorDown({ root }) }).join('\n'));
  },
  async refresh(rest) {
    if (rest.length !== 1) return usage();
    const C = await import('./gh-calls.mjs');
    const env = { ...process.env, PATH: C.shimmedPath(process.env.PATH, false) };
    await ensure({ identity: C.identityOf(env), resource: rest[0], root: mirrorRoot(env), env, gh: C.realGh(env) });
  },
  async 'hold-left'(rest) {
    if (rest.length) return usage();
    const C = await import('./gh-calls.mjs');
    const now = Date.now();
    const until = heldUntil({ root: mirrorRoot(), identity: C.identityOf(process.env), now, seed: process.ppid });
    console.log(until ? Math.max(1, Math.ceil((until - now) / 1000)) : 0);
  },
};
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);
}
