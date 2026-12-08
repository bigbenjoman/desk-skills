// The shadow model router's classifier: a ticket's triage record projected to five bounded signals,
// assessed by Jev on OpenCode Go's decision endpoint, and decoded into validated answers. Nothing from
// the ticket's text reaches the request: only the enum values below, in a JSON state string.
//
// It is off unless the settings file, model-router.json in the desk usage dir beside
// bench-providers.json, turns it on and approves the disclosure:
//   {"shadow": "on",
//    "approval": {"provider": "opencode-go", "origin": "https://opencode.ai", "projection_version": 1,
//                 "approved_at": "<ISO time>", "revoked_at": null},
//    "key_file": "~/.config/desk/model-router.key", "deadline_ms": 10000, "request_limit_per_day": 20,
//    "billing": {"limits_verified": true, "overage": false, "shares_quota_with_workers": false},
//    "router": {...}}   (the recommendation policy, model-router.mjs; not read here)
// Every field is required once shadow is on; an unknown field, a wrong type or a missing deadline or
// request limit is a skip, never a default. The approval must name this module's provider, origin and
// projection version, and is read again just before the send and before the response is used.
// shares_quota_with_workers true lets key_file be the workers' OpenCode Go key, with request_limit_per_day
// bounding the router's share; false is refused when it is that key.
//
// Every call returns one typed result, and appends one audit line holding only codes:
//   { status: 'skipped', reason }        nothing was sent (SKIP below)
//   { status: 'unavailable', reason }    a send was made and gave no usable answer (UNAVAILABLE below)
//   { status: 'assessed', model, model_requested, question_version, projection_version, cached,
//     complexity: { value, confidence? }, ambiguity: { value }, verifiability: { value } }
// A send is charged against request_limit_per_day from the moment it is reserved, whatever its outcome.
// The ledger is the provider account's, shared by every repo on this machine, and counts per UTC day:
// a day's cap is the lowest limit any of its reservations was taken under, so raising the limit, a
// renewed approval or a restart never resets a day already counted. A reservation names its
// assessment, and while one is unresolved (sent with no outcome recorded, a crashed send included) that
// assessment takes no other reservation, on that day or any later one.
// Run by hand, `node model-router-classify.mjs <TICKET>` assesses that ticket's triage record and prints
// the result.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageOf, openUnknowns, readQueue, readTriage } from './batch-state.mjs';
import { loadProviders, providersPath, readKey } from './bench-endpoint.mjs';
import { GO } from './bench-quota.mjs';
import { SAFE_ID, expandHome, queueFile, stateDir } from './desk-env.mjs';
import { withDirLock, writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';
import { usageDir } from './usage-pace.mjs';

export const PROVIDER = GO;
export const ORIGIN = 'https://opencode.ai';
export const ENDPOINT = `${ORIGIN}/inference/go/systemone/v1/systemone`;
export const MODEL = 'jev-1.14';
export const PROJECTION_VERSION = 1;
export const QUESTION_VERSION = 1;
export const MAX_RESPONSE_BYTES = 16 * 1024;
const CACHE_MAX = 500;

export const settingsPath = (dir = usageDir()) => join(dir, 'model-router.json');
export const ledgerPath = (dir = usageDir()) => join(dir, 'model-router-requests.jsonl');
export const cachePath = (dir = usageDir()) => join(dir, 'model-router-cache.json');
export const auditPath = (dir = usageDir()) => join(dir, 'model-router-audit.jsonl');

export const SKIP = Object.freeze(['shadow_off', 'settings_invalid', 'approval_absent', 'approval_revoked', 'approval_mismatch',
  'deadline_unset', 'request_limit_unset', 'billing_unverified', 'overage_enabled', 'quota_shared', 'quota_unverified',
  'key_unreadable', 'projection_invalid', 'no_reservation', 'reservation_pending']);
export const UNAVAILABLE = Object.freeze(['timeout', 'transport_error', 'redirect', 'http_refused', 'response_too_large', 'malformed_response',
  'approval_withdrawn']);

// The projection's schema: each field and the only values it may hold.
export const SCHEMA = Object.freeze({
  issue_type: ['story', 'task', 'bug', 'unknown'],
  size_band: ['XS', 'S', 'M', 'unknown'],
  planned_files: ['0', '1', '2', '3+', 'unknown'],
  coverage: ['some', 'none recorded', 'unknown'],
  open_questions: ['0', '1', '2+', 'unknown'],
});

const SIGNALS = 'The state is a JSON object of signals about one software ticket: issue_type, size_band, planned_files '
  + '(how many files its plan expects to change), coverage (whether automated tests are recorded as already exercising it) '
  + 'and open_questions (how many questions still wait on a person). A value of unknown means it was not recorded.';
export const QUESTIONS = Object.freeze({
  complexity: { type: 'choice', instructions: `${SIGNALS} How complex is building this ticket?`,
    criteria: { low: 'A small, contained change', medium: 'A moderate change touching a few parts', high: 'A large or intricate change' } },
  ambiguity: { type: 'noul', instructions: `${SIGNALS} Is what this ticket asks for likely to be ambiguous to the engineer building it?` },
  verifiability: { type: 'noul', instructions: `${SIGNALS} Can the finished change likely be verified by automated tests?` },
});

const band = (n, top) => (n >= top ? `${top}+` : String(n));
const SAFE_PATH = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\0-\x1f]+$/;

// The record's signals, each mapped to its schema's values, unknown where missing or incompatible.
// `ticket` is the record's queue entry, whose answered_questions are no longer open.
export function project(record, ticket) {
  const r = record && typeof record === 'object' && !Array.isArray(record) ? record : {};
  const type = typeof r.type === 'string' ? r.type.trim().toLowerCase() : '';
  const sizeRaw = [r.size, r.sized].find((s) => typeof s === 'string' && s.trim());
  const size = sizeRaw ? sizeRaw.trim().toUpperCase() : '';
  let planned = 'unknown';
  if (Array.isArray(r.files_in_scope)) {
    const files = new Set(r.files_in_scope.filter((f) => typeof f === 'string')
      .map((f) => f.trim().replace(/^(\.\/)+/, '').replace(/\/+$/, '')).filter((f) => f && SAFE_PATH.test(f)));
    planned = band(files.size, 3);
  }
  let coverage = 'unknown';
  if (Array.isArray(r.existing_coverage)) {
    const valid = (c) => c && typeof c === 'object' && typeof c.path === 'string' && c.path.trim() && typeof c.target === 'string' && c.target.trim()
      && Number.isInteger(c.covered) && Number.isInteger(c.total) && c.covered >= 0 && c.covered <= c.total;
    if (coverageOf(r).length) coverage = 'some';
    else if (r.existing_coverage.every(valid)) coverage = 'none recorded';
  }
  const open = Array.isArray(r.unknowns) ? band(openUnknowns(r.unknowns, ticket).length, 2) : 'unknown';
  return {
    issue_type: SCHEMA.issue_type.includes(type) ? type : 'unknown',
    size_band: SCHEMA.size_band.includes(size) ? size : 'unknown',
    planned_files: planned,
    coverage,
    open_questions: open,
  };
}

// Whether a projection holds exactly the schema's fields, each with one of its values.
export function validProjection(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const keys = Object.keys(state);
  return keys.length === Object.keys(SCHEMA).length && keys.every((k) => Object.hasOwn(SCHEMA, k) && SCHEMA[k].includes(state[k]));
}

// The exact request body for a valid projection, its fields in the schema's order.
export function requestBody(state) {
  const ordered = Object.fromEntries(Object.keys(SCHEMA).map((k) => [k, state[k]]));
  return JSON.stringify({ model: MODEL, state: JSON.stringify(ordered), questions: QUESTIONS });
}

export const unit = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const MODEL_ID = /^jev-[0-9][A-Za-z0-9.-]{0,40}$/;

// A response body's answers, validated.  -> the assessment's fields | null when anything is malformed
export function decode(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object' || typeof j.model !== 'string' || !MODEL_ID.test(j.model)) return null;
  const a = j.answers;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(QUESTIONS).length || !keys.every((k) => Object.hasOwn(QUESTIONS, k))) return null;
  const c = a.complexity;
  if (!c || c.type !== 'choice' || typeof c.choice !== 'string' || !Object.hasOwn(QUESTIONS.complexity.criteria, c.choice)) return null;
  const noul = (x) => (x && x.type === 'noul' && unit(x.noul) ? { value: x.noul } : null);
  const ambiguity = noul(a.ambiguity);
  const verifiability = noul(a.verifiability);
  if (!ambiguity || !verifiability) return null;
  return {
    model: j.model, model_requested: MODEL, question_version: QUESTION_VERSION, projection_version: PROJECTION_VERSION,
    complexity: { value: c.choice, ...(unit(c.confidence) ? { confidence: c.confidence } : {}) },
    ambiguity, verifiability,
  };
}

export const plain = (o) => o && typeof o === 'object' && !Array.isArray(o);
export const only = (o, keys) => plain(o) && Object.keys(o).every((k) => keys.includes(k));
// `router` is the recommendation policy, which model-router.mjs reads and checks on its own, and
// `observe` the shadow observer's (model-router-observe.mjs).
const TOP = ['shadow', 'approval', 'key_file', 'deadline_ms', 'request_limit_per_day', 'billing', 'router', 'observe'];
const APPROVAL = ['provider', 'origin', 'projection_version', 'approved_at', 'revoked_at'];
const BILLING = ['limits_verified', 'overage', 'shares_quota_with_workers'];
const posInt = (n, max) => Number.isInteger(n) && n > 0 && n <= max;

// The settings file read now, checked against this module's binding and the provider's limits.
//   -> { settings, key } | { skip: <SKIP reason> }
export function authorise(dir = usageDir()) {
  const path = settingsPath(dir);
  if (!existsSync(path)) return { skip: 'shadow_off' };
  let s;
  try { s = JSON.parse(readFileSync(path, 'utf8')); } catch { return { skip: 'settings_invalid' }; }
  if (!only(s, TOP)) return { skip: 'settings_invalid' };
  if (s.shadow === 'off' || s.shadow === undefined) return { skip: 'shadow_off' };
  if (s.shadow !== 'on') return { skip: 'settings_invalid' };
  const ap = s.approval;
  if (ap === undefined || ap === null) return { skip: 'approval_absent' };
  if (!only(ap, APPROVAL) || typeof ap.approved_at !== 'string' || !ap.approved_at.trim()) return { skip: 'settings_invalid' };
  if (ap.revoked_at !== undefined && ap.revoked_at !== null) return { skip: 'approval_revoked' };
  if (ap.provider !== PROVIDER || ap.origin !== ORIGIN || ap.projection_version !== PROJECTION_VERSION) return { skip: 'approval_mismatch' };
  if (s.deadline_ms === undefined) return { skip: 'deadline_unset' };
  if (s.request_limit_per_day === undefined) return { skip: 'request_limit_unset' };
  if (!posInt(s.deadline_ms, 120_000) || !posInt(s.request_limit_per_day, 10_000)) return { skip: 'settings_invalid' };
  const b = s.billing;
  if (b !== undefined && !only(b, BILLING)) return { skip: 'settings_invalid' };
  if (b?.limits_verified !== true) return { skip: 'billing_unverified' };
  if (b.overage !== false) return { skip: 'overage_enabled' };
  if (typeof b.shares_quota_with_workers !== 'boolean') return { skip: 'quota_shared' };
  if (typeof s.key_file !== 'string' || !s.key_file.trim()) return { skip: 'settings_invalid' };
  const keyFile = resolve(dirname(path), expandHome(s.key_file));
  let k;
  try { k = readKey(keyFile); } catch { return { skip: 'key_unreadable' }; }
  if (k.why) return { skip: 'key_unreadable' };
  // A key declared shared with the workers is bounded by request_limit_per_day; one declared not shared must not be.
  const shared = b.shares_quota_with_workers ? null : sharesWorkerKey(keyFile, k.key, dir);
  if (shared) return { skip: shared };
  return { settings: s, key: k.key };
}

// Whether the key is the one live endpoint workers spend (bench-providers.json's Go entry).
//   -> null | 'quota_shared' | 'quota_unverified'
function sharesWorkerKey(keyFile, key, dir) {
  const path = providersPath(dir);
  if (!existsSync(path)) return null;
  let entry;
  try { entry = loadProviders(path)[PROVIDER]; } catch { return 'quota_unverified'; }
  if (entry === undefined) return null;
  if (typeof entry?.key_file !== 'string' || !entry.key_file.trim()) return 'quota_unverified';
  const theirs = resolve(dirname(path), expandHome(entry.key_file));
  if (!existsSync(theirs)) return null;
  try {
    if (realpathSync(theirs) === realpathSync(keyFile)) return 'quota_shared';
    return readFileSync(theirs, 'utf8').trim() === key ? 'quota_shared' : null;
  } catch { return 'quota_unverified'; }
}

// The ledger's text, '' when it does not exist yet, null when it exists and cannot be read.
const ledgerText = (path) => { try { return readFileSync(path, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? '' : null; } };
// A JSONL text's object rows, a torn or foreign line skipped.
export const rowsOf = (text) => text.split('\n').flatMap((l) => { try { const r = l ? JSON.parse(l) : null; return plain(r) ? [r] : []; } catch { return []; } });
const msOf = (at) => (typeof at === 'string' ? Date.parse(at) : NaN);
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayStart = (ms) => Date.parse(`${utcDay(ms)}T00:00:00.000Z`);

// Reservations sent with no outcome recorded, on any day.
const unsettled = (rows) => {
  const settled = new Set(rows.filter((r) => r.released || r.resolved).map((r) => r.id));
  return rows.filter((r) => r.reserved && !settled.has(r.id));
};

// The ledger as it stands for `now`'s UTC day: reservations charged to it, the cap fixed for it (the
// lowest limit among its reservations and `limit`), and whether `assessment` has a send unresolved,
// whichever day it was reserved on.
function dayOf(text, now, limit, assessment) {
  const rows = rowsOf(text);
  const day = utcDay(now);
  const released = new Set(rows.filter((r) => r.released).map((r) => r.id));
  const today = rows.filter((r) => r.reserved && Number.isFinite(msOf(r.at)) && utcDay(msOf(r.at)) === day);
  const cap = Math.min(limit, ...today.map((r) => r.limit).filter((n) => Number.isInteger(n) && n > 0));
  return {
    charged: today.filter((r) => !released.has(r.id)).length,
    cap,
    pending: !!assessment && unsettled(rows).some((r) => r.assessment === assessment),
  };
}
// One row, on a line of its own even after a torn append.
const appendRow = (path, text, row) => appendFileSync(path, `${text && !text.endsWith('\n') ? '\n' : ''}${JSON.stringify(row)}\n`);

// A send's place against the day's cap, taken under the ledger's lock, for `assessment` (its key).
//   -> { id } | { skip: 'no_reservation' } when none is left or the ledger cannot be read
//              | { skip: 'reservation_pending' } when that assessment already has a send unresolved
export function reserve(limit, dir = usageDir(), now = Date.now(), { assessment = null } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = ledgerPath(dir);
  return withDirLock(`${path}.lock`, () => {
    const text = ledgerText(path);
    if (text === null) return { skip: 'no_reservation' };
    const d = dayOf(text, now, limit, assessment);
    if (d.pending) return { skip: 'reservation_pending' };
    if (d.charged >= d.cap) return { skip: 'no_reservation' };
    const id = randomUUID();
    appendRow(path, text, { at: new Date(now).toISOString(), id, reserved: true, limit, ...(assessment ? { assessment } : {}) });
    return { id };
  });
}

// Whether reservation `id` is charged to `now`'s UTC day, and that day's reservations still fit a limit
// read since it was taken. One taken just before midnight counts against no day it is sent on after.
function withinLimit(id, limit, dir, now) {
  const text = ledgerText(ledgerPath(dir));
  if (text === null) return false;
  const mine = rowsOf(text).find((r) => r.reserved && r.id === id);
  if (!mine || !Number.isFinite(msOf(mine.at)) || utcDay(msOf(mine.at)) !== utcDay(now)) return false;
  const d = dayOf(text, now, limit, null);
  return d.charged <= d.cap;
}

// Gives back a reservation whose request was never sent.
export function release(id, dir = usageDir()) {
  const path = ledgerPath(dir);
  withDirLock(`${path}.lock`, () => appendRow(path, ledgerText(path) ?? '', { at: new Date().toISOString(), id, released: true }));
}
// Records that a sent reservation has its outcome; it stays charged.
function settle(id, dir) {
  const path = ledgerPath(dir);
  try { withDirLock(`${path}.lock`, () => appendRow(path, ledgerText(path) ?? '', { at: new Date().toISOString(), id, resolved: true })); } catch { /* stays pending */ }
}

function readCache(dir) {
  try { const c = JSON.parse(readFileSync(cachePath(dir), 'utf8')); return plain(c?.entries) ? c.entries : {}; } catch { return {}; }
}
function writeCache(dir, key, value) {
  withDirLock(`${cachePath(dir)}.lock`, () => {
    const entries = { ...readCache(dir), [key]: value };
    const kept = Object.entries(entries).slice(-CACHE_MAX);
    writeJsonAtomic(cachePath(dir), { entries: Object.fromEntries(kept) });
  });
}

// One audit line: the outcome's codes only, never a key, a request or a response body.
export function audit(result, dir = usageDir(), extra = {}) {
  const line = { at: new Date().toISOString(), status: result.status, ...(result.reason ? { reason: result.reason } : {}),
    ...(Number.isInteger(extra.http) ? { http: extra.http } : {}), ...(result.model ? { model: result.model } : {}),
    ...(result.status === 'assessed' ? { cached: result.cached } : {}),
    projection_version: PROJECTION_VERSION, question_version: QUESTION_VERSION };
  try {
    mkdirSync(dir, { recursive: true });
    withDirLock(`${auditPath(dir)}.lock`, () => appendFileSync(auditPath(dir), `${JSON.stringify(line)}\n`));
  } catch { /* audit is best effort */ }
  return line;
}

// Rewrites a JSONL file under its lock with only the rows `keep` accepts.  -> how many were removed
export function keepLines(path, keep) {
  if (!existsSync(path)) return 0;
  return withDirLock(`${path}.lock`, () => {
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    const kept = lines.filter((l) => { try { return keep(JSON.parse(l)); } catch { return false; } });
    if (kept.length !== lines.length) writeTextAtomic(path, kept.length ? `${kept.join('\n')}\n` : '');
    return lines.length - kept.length;
  });
}

// Removes cache entries cached before `cutoff` (or with no time) and audit lines written before it, and
// ledger rows older than both `cutoff` and the start of `now`'s UTC day, so every reservation that
// counts today stays enforceable, keeping any unresolved reservation whatever its age.  -> { cache, audit, ledger }: how many of each were removed
export function prune(cutoff, dir = usageDir(), now = Date.now()) {
  const out = { cache: 0, audit: 0, ledger: 0 };
  if (existsSync(cachePath(dir))) {
    withDirLock(`${cachePath(dir)}.lock`, () => {
      const entries = Object.entries(readCache(dir));
      const kept = entries.filter(([, v]) => msOf(v?.cached_at) >= cutoff);
      out.cache = entries.length - kept.length;
      if (out.cache) writeJsonAtomic(cachePath(dir), { entries: Object.fromEntries(kept) });
    });
  }
  out.audit = keepLines(auditPath(dir), (l) => msOf(l?.at) >= cutoff);
  const floor = Math.min(cutoff, dayStart(now));
  const text = ledgerText(ledgerPath(dir));
  const pending = new Set(text ? unsettled(rowsOf(text)).filter((r) => r.assessment).map((r) => r.id) : []);
  out.ledger = keepLines(ledgerPath(dir), (r) => msOf(r?.at) >= floor || (r?.reserved && pending.has(r.id)));
  return out;
}

class Unavailable extends Error { constructor(reason, http) { super(reason); this.reason = reason; this.http = http; } }

// The response's body, read up to the byte limit.
async function boundedText(res) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new Unavailable('response_too_large');
  if (!res.body?.getReader) {
    const t = await res.text();
    if (Buffer.byteLength(t) > MAX_RESPONSE_BYTES) throw new Unavailable('response_too_large');
    return t;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) { reader.cancel().catch(() => {}); throw new Unavailable('response_too_large'); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts).toString('utf8');
}

// One send, with no retry and no redirect followed, ended at the deadline whatever the transport does.
async function send(body, key, deadlineMs, fetchImpl) {
  const ctl = new AbortController();
  let timer;
  const expiry = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Unavailable('timeout')); }, deadlineMs); });
  const attempt = (async () => {
    let res;
    try {
      res = await fetchImpl(ENDPOINT, { method: 'POST', redirect: 'manual', signal: ctl.signal, body,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' } });
    } catch { throw new Unavailable(ctl.signal.aborted ? 'timeout' : 'transport_error'); }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new Unavailable('redirect', res.status || undefined);
    if (!res.ok) throw new Unavailable('http_refused', res.status);
    try { return await boundedText(res); } catch (e) {
      if (e instanceof Unavailable) throw e;
      throw new Unavailable(ctl.signal.aborted ? 'timeout' : 'transport_error');
    }
  })();
  try { return await Promise.race([attempt, expiry]); } finally { clearTimeout(timer); attempt.catch(() => {}); }
}

// One assessment of a triage record.  -> a typed result (above); every path writes one audit line.
//   opts: ticket (the record's queue entry), and assessProjection's
export const assess = (record, { ticket, ...opts } = {}) => assessProjection(project(record, ticket), opts);

// One assessment of a projection already made.  -> a typed result (above); every path writes one audit line.
//   opts: key (the assessment's key, which its cache entry and reservation carry; the request body's hash
//   when absent), dir (the usage dir), fetch (the transport), now
export async function assessProjection(state, { key = null, dir = usageDir(), fetch: fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const done = (result, extra) => { audit(result, dir, extra); return result; };
  const skip = (reason) => done({ status: 'skipped', reason });
  const first = authorise(dir);
  if (first.skip) return skip(first.skip);
  if (!validProjection(state)) return skip('projection_invalid');
  const body = requestBody(state);
  const cacheKey = key ?? createHash('sha256').update(body).digest('hex');
  const hit = readCache(dir)[cacheKey];
  if (hit) { const { cached_at: _at, ...answers } = hit; return done({ status: 'assessed', ...answers, cached: true }); }
  const r = reserve(first.settings.request_limit_per_day, dir, now(), { assessment: cacheKey });
  if (r.skip) return skip(r.skip);
  const before = authorise(dir);
  if (before.skip) { release(r.id, dir); return skip(before.skip); }
  if (!withinLimit(r.id, before.settings.request_limit_per_day, dir, now())) { release(r.id, dir); return skip('no_reservation'); }
  let text;
  try { text = await send(body, before.key, before.settings.deadline_ms, fetchImpl); } catch (e) {
    if (!(e instanceof Unavailable)) throw e;
    settle(r.id, dir);
    return done({ status: 'unavailable', reason: e.reason }, { http: e.http });
  }
  settle(r.id, dir);
  if (authorise(dir).skip) return done({ status: 'unavailable', reason: 'approval_withdrawn' });
  const answers = decode(text);
  if (!answers) return done({ status: 'unavailable', reason: 'malformed_response' });
  writeCache(dir, cacheKey, { ...answers, cached_at: new Date(now()).toISOString() });
  return done({ status: 'assessed', ...answers, cached: false });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const key = process.argv[2];
  if (!key || !SAFE_ID.test(key) || process.argv.length > 3) { console.error('usage: model-router-classify.mjs <TICKET>'); process.exit(2); }
  const record = readTriage(stateDir(), key);
  const queue = existsSync(queueFile()) ? readQueue(queueFile()) : { tickets: {} };
  console.log(JSON.stringify(await assess(record, { ticket: queue.tickets?.[key] })));
}
