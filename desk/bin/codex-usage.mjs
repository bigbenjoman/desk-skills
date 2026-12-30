// Codex usage per login, read from the session logs Codex writes in each login's own folder, at no
// token cost. Every token_count event in <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl (older ones
// kept as .jsonl.zst) carries `rate_limits`: a `primary` and a `secondary` window, each
// { used_percent, window_minutes, resets_at (epoch seconds) } or null, with `plan_type` and
// `rate_limit_reached_type`. Which slot holds which window changes with the plan, so a window is read
// by its length, never by its slot: 300 minutes is the 5-hour window, 10,080 the weekly one. The logs
// name no account, so a reading is the login's whose folder it was read from. Nothing here reads
// auth.json; logins.mjs codexAccount reads only the id_token's payload (email and plan), never the
// access or refresh token.
import {
  repoSlug,
  stateDir,
  subscriptionsPath,
} from './desk-env.mjs';
import {
  isDir,
  readSubscriptions,
  toolLogins,
} from './logins.mjs';
import { logListing } from './log-listings.mjs';
import {
  markedLines,
  tailBytes,
} from './marked-lines.mjs';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  join,
} from 'node:path';
import * as zlib from 'node:zlib';

export const CODEX_WINDOWS = { five_hour: 300, seven_day: 10080 };
const KEYS = Object.keys(CODEX_WINDOWS);
const SLOTS = ['primary', 'secondary'];
const ROLLOUT = /(^|\/)rollout-[^/]*\.jsonl(\.zst)?$/;

// The Codex logins whose folders exist: the default ~/.codex, the subscriptions file's Codex rows,
// then the folders under ~/.codex-logins it does not list that are logins (logins.mjs notALogin) or
// that `keep` names, each once by folder.  -> [login]
export const codexLogins = ({ keep = [] } = {}) => toolLogins('codex', readSubscriptions(subscriptionsPath()), [], { keep }).filter((l) => isDir(l.dir));

// One rate_limits record as a reading: each window by length as { used, resetsAt, limited }, `none`
// the windows it lacks (its plan has no such window), `plan` its plan_type as logged. A window is at
// its limit at 100% used, or when rate_limit_reached_type names it: by slot where the type names one,
// otherwise the fullest window, the latest reset breaking a tie.
function readingOf(rl, at) {
  const r = { five_hour: null, seven_day: null, at, none: [], plan: typeof rl.plan_type === 'string' ? rl.plan_type : null };
  const seen = [];
  for (const slot of SLOTS) {
    const w = rl[slot];
    const k = KEYS.find((key) => CODEX_WINDOWS[key] === w?.window_minutes);
    if (!k || !Number.isFinite(w.used_percent) || !Number.isFinite(w.resets_at) || w.resets_at <= 0) continue;
    r[k] = { used: w.used_percent, resetsAt: w.resets_at, limited: w.used_percent >= 100 };
    seen.push({ k, slot });
  }
  const reached = rl.rate_limit_reached_type;
  if (reached != null && reached !== false && seen.length) {
    const named = seen.find((s) => String(reached).toLowerCase().includes(s.slot));
    const k = named?.k ?? seen.map((s) => s.k).sort((a, b) => (r[b].used - r[a].used) || (r[b].resetsAt - r[a].resetsAt))[0];
    r[k].limited = true;
  }
  r.none = KEYS.filter((k) => !seen.some((s) => s.k === k));
  return seen.length ? r : null;
}

// The last reading in one log's text, or null. `at` is the event's own timestamp, else `fallbackAt`.
function lastReading(text, fallbackAt = null) {
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"rate_limits"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const p = e?.payload;
    if (p?.type !== 'token_count' || !p.rate_limits || typeof p.rate_limits !== 'object') continue;
    const ts = Date.parse(e.timestamp);
    const r = readingOf(p.rate_limits, Number.isFinite(ts) ? ts : fallbackAt);
    if (r) return r;
  }
  return null;
}

// A plain log's last TAIL_BYTES from its first whole line, or the whole log when that holds no reading;
// a compressed one whole. '' when it cannot be read (a .zst on a Node without zstd included).
const TAIL_BYTES = 1024 * 1024;
export function logText(path, size, whole = false) {
  let fd;
  try {
    if (path.endsWith('.zst')) return zlib.zstdDecompressSync ? zlib.zstdDecompressSync(readFileSync(path)).toString('utf8') : '';
    if (!whole && size > TAIL_BYTES) {
      fd = openSync(path, 'r');
      const t = tailBytes(fd, size, TAIL_BYTES);
      try { return t.bytes.toString('utf8', t.bytes.indexOf(10) + 1); } finally { t.done(); }
    }
    return readFileSync(path, 'utf8');
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

// A log's reading, kept while its size, modified time and inode hold, for the PARSED_MAX logs read last.
// A plain log whose tail holds none is scanned for it a chunk at a time, never read whole.
const parsed = new Map();
const PARSED_MAX = 512;
function readingIn(path, st) {
  const had = parsed.get(path);
  if (had && had.size === st.size && had.mtimeMs === st.mtimeMs && had.ino === st.ino) return had.reading;
  let reading = lastReading(logText(path, st.size), st.mtimeMs);
  if (!reading && !path.endsWith('.zst') && st.size > TAIL_BYTES) {
    try { reading = lastReading(markedLines(path, '"rate_limits"').join('\n'), st.mtimeMs); } catch { /* unreadable: no reading */ }
  }
  parsed.delete(path);
  if (parsed.size >= PARSED_MAX) parsed.delete(parsed.keys().next().value);
  parsed.set(path, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, reading });
  return reading;
}

// Every session log under a Codex login's folder, plain or compressed, with its stat.
//   -> [{ path, st }], or null when the login has no sessions folder
export function rolloutLogs(codexDir) {
  return logListing(join(codexDir, 'sessions'), { recursive: true })?.filter(({ path }) => ROLLOUT.test(path)) ?? null;
}

const same = (a, b) => { if (a === b) return true; try { return realpathSync(a) === realpathSync(b); } catch { return false; } };

// The rollouts under `codexDir`/sessions, written since `since` (ms), whose session_meta cwd is `wt`, the
// last written first.  -> [{ p, at, started (ms, NaN where its session_meta names no time) }]
function sessionHits(codexDir, wt, since) {
  const hits = [];
  // A run's own log is still plain: Codex compresses only older ones.
  for (const { path: p, st } of rolloutLogs(codexDir) ?? []) {
    if (p.endsWith('.zst') || st.mtimeMs < since - 1000) continue;
    let first;
    try { first = JSON.parse(readFileSync(p, 'utf8').split('\n', 1)[0]); } catch { continue; }
    if (first?.type === 'session_meta' && typeof first.payload?.cwd === 'string' && same(first.payload.cwd, wt)) hits.push({ p, at: st.mtimeMs, started: Date.parse(first.timestamp ?? first.payload.timestamp) });
  }
  return hits.sort((a, b) => b.at - a.at);
}
const sessionLogs = (codexDir, wt, since) => sessionHits(codexDir, wt, since).map((h) => h.p);
export const sessionLog = (codexDir, wt, since) => sessionLogs(codexDir, wt, since)[0] ?? null;
// The log of the run that started codex in `wt` at `since` (ms): the first session begun there from then,
// and before `until`, when a later run of the ticket started. So never its preflight's, nor another run's.
export const runSessionLog = (codexDir, wt, since, until = Infinity) => sessionHits(codexDir, wt, since)
  .filter((h) => h.started >= since && h.started < until).sort((a, b) => a.started - b.started)[0]?.p ?? null;

// A log's events, a torn line as null.
const eventsOf = (text) => String(text).split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } });
// The user messages in a session log's `events`, trimmed: what Codex puts before the prompt, then the prompt.
export const userPrompts = (events) => events.filter((e) => e?.type === 'response_item' && e.payload?.type === 'message' && e.payload.role === 'user')
  .map((e) => (Array.isArray(e.payload.content) ? e.payload.content : []).map((c) => c?.text ?? '').join('\n').trim()).filter(Boolean);

// The model and effort a session's own log says it ran at (its first turn_context).
export function codexRanAt(text) {
  const tc = eventsOf(text).find((e) => e?.type === 'turn_context')?.payload;
  const named = (v) => (typeof v === 'string' && v ? v : null);
  const model = named(tc?.model), effort = named(tc?.effort ?? tc?.reasoning_effort);
  const missing = [!model && 'model', !effort && 'effort'].filter(Boolean);
  return { model, effort, why: !tc ? 'the session\'s log has no turn_context event' : missing.length ? `the session's log names no ${missing.join(' or ')}` : null };
}

// What a session's log event says its thread was set to, where it is one that does, and the model it names, by that or as a turn's.
const settingsOf = (e) => (e?.payload?.type === 'thread_settings_applied' ? e.payload.thread_settings : null);
const modelIn = (e) => (e?.type === 'turn_context' ? e.payload?.model : settingsOf(e)?.model);
// Every model a session's own log says a turn of it ran on or was set to, each once.
export const codexModels = (text) => [...new Set(eventsOf(text).map(modelIn).filter((m) => typeof m === 'string' && m))];

// One Codex login's newest reading, by the reading's own time, from the session logs under its own
// folder. Logs are read newest-written first, stopping at one last written before the newest reading so
// far: it cannot hold a newer one. A window whose reset has passed is no reading (null, and not in
// `none`), never its old figure; one at its limit is `limited` until its reset.
//   -> { five_hour, seven_day, at, none: [window], plan }
export function readCodexUsage({ login, now = Date.now() }) {
  const empty = { five_hour: null, seven_day: null, at: null, none: [], plan: null };
  const logs = rolloutLogs(login.dir);
  if (!logs) return empty;
  logs.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  let best = null;
  for (const { path, st } of logs) {
    if (best && st.mtimeMs < best.at) break;
    const r = readingIn(path, st);
    if (r && (!best || r.at > best.at)) best = r;
  }
  if (!best) return empty;
  const out = { ...best, none: [...best.none] };
  for (const k of KEYS) if (out[k] && out[k].resetsAt * 1000 <= now) out[k] = null;
  return out;
}

// Why window `k` of a readCodexUsage result has no number: no reading in the logs, a plan with no such
// window, or a window past its reset.
const WINDOW_WORDS = { five_hour: '5-hour', seven_day: 'weekly' };
export const noCodexWindowWhy = (r, k) => (r.at == null ? 'no Codex session log under it holds a usage reading'
  : r.none.includes(k) ? `its plan has no ${WINDOW_WORDS[k]} window` : `its ${WINDOW_WORDS[k]} window has reset since the last reading`);

// The weekly allowance reading of the Codex folder `dir`, as a review call logs it: the share used, when
// it resets and whether it is at its limit, read after the call so its own usage is in it. `why` says why
// there is none (noCodexWindowWhy).
//   -> { used, resets_at: ISO, limited, at: ISO | null, plan, why: null } | { used: null, ..., why }
export function weeklyAllowance(dir, now = Date.now()) {
  const r = readCodexUsage({ login: { dir }, now });
  const at = r.at == null ? null : new Date(r.at).toISOString();
  const w = r.seven_day;
  if (w) return { used: w.used, resets_at: new Date(w.resetsAt * 1000).toISOString(), limited: w.limited, at, plan: r.plan, why: null };
  return { used: null, resets_at: null, limited: false, at, plan: r.plan, why: noCodexWindowWhy(r, 'seven_day') };
}
// That reading in words, for a call's stderr.
export const allowanceWords = (a) => (a.used == null ? `no weekly reading (${a.why})`
  : `weekly ${a.used}% used${a.limited ? ', at its limit' : ''}, resets ${a.resets_at}`);

// The Codex folder a call in environment `env` runs on, as codex itself picks it.
export const codexHome = (env = process.env) => env.CODEX_HOME || join(homedir(), '.codex');

// What one review call on the Codex folder `dir` ran at, and that folder's weekly allowance after it:
// the model and effort named by the session log of the call's checkout `wt` written since `since` (ms)
// (codexRanAt), with `why` where no log names them, and that log's name. Calls on one checkout may run at
// once, so the call's own log is the one that holds its `prompt`. Where no single log does, the last
// written stands for the model and `log` is undefined; it is null where there is no log at all.
// `session` is that one log's session id, `path` its file and `use` its tokens by kind (codexTokens), null without it.
//   -> { ran: { model, effort, why }, log: rolloutName | null | undefined, session, path, use, allowance }
export function reviewCallEvidence({ dir, wt, since, prompt, wantModel = null, now = Date.now() }) {
  let drift = null;
  let ran = { model: null, effort: null, why: 'no Codex session log names the call\'s checkout' };
  let log = null, tokens = null, session = null, path = null, use = null;
  try {
    const logs = sessionLogs(dir, wt, since).map((path) => ({ path, text: readFileSync(path, 'utf8') }));
    const own = logs.filter(({ text }) => userPrompts(eventsOf(text)).includes(String(prompt).trim()));
    if (logs.length) {
      log = own.length === 1 ? rolloutName(own[0].path) : undefined;
      ran = codexRanAt((own[0] ?? logs[0]).text);
      // Only attribute a route change to a uniquely matched session.
      const selected = own.length === 1 ? own[0] : logs.length === 1 ? logs[0] : null;
      if (wantModel && selected) {
        for (const e of eventsOf(selected.text)) {
          const model = modelIn(e);
          const provider = e?.type === 'session_meta' ? e.payload?.model_provider : settingsOf(e)?.model_provider_id;
          if (model && model !== wantModel) { drift = { field: 'model', actual: model }; break; }
          if (provider && provider !== 'openai') { drift = { field: 'provider', actual: provider }; break; }
        }
      }
      const t = own.length === 1 ? codexTokens(own[0].text) : null;
      if (own.length === 1) { use = t; path = own[0].path; session = eventsOf(own[0].text).find((e) => e?.type === 'session_meta')?.payload?.id ?? log; }
      if (t) tokens = { input: t.uncached + t.cacheRead, output: t.output };
    }
  } catch { /* no session evidence */ }
  return { ran, log, session, path, use, tokens, drift, allowance: weeklyAllowance(dir, now) };
}

// The session's tokens by kind from its last token_count event's running total, in the shape the
// Claude runs record: input_tokens includes the cached input, so uncached is the rest.
export function codexTokens(text) {
  let total = null;
  for (const e of eventsOf(text)) if (e?.payload?.type === 'token_count' && e.payload.info?.total_token_usage) total = e.payload.info.total_token_usage;
  if (!total) return null;
  const n = (v) => Number(v) || 0;
  return { uncached: Math.max(0, n(total.input_tokens) - n(total.cached_input_tokens)), cacheWrite: 0, cacheRead: n(total.cached_input_tokens),
    output: n(total.output_tokens), reasoning: n(total.reasoning_output_tokens) };
}
// A session log's name, the same once Codex has compressed it.
export const rolloutName = (path) => basename(path).replace(/\.zst$/, '');

// The review calls' log: one JSON line per Codex review call, in the repo's state directory, with the
// role, the checkout and its head, the login, the folder it ran in (`cwd`), its session log's name
// (`log`, absent where no one log is surely its own), whether a worker's session made it (`worker`), the model configured and the one that ran, and
// the weekly allowance reading after it. It stays on this computer: no allowance figure goes into a PR.
export const reviewCallsPath = (state) => join(state, 'codex-review-calls.jsonl');
export function logReviewCall(state, rec) {
  try { mkdirSync(state, { recursive: true }); appendFileSync(reviewCallsPath(state), `${JSON.stringify(rec)}\n`); return true; } catch { return false; }
}

// One review call of `prompt` on the Codex folder `dir` from checkout `wt`, started at `since` (ms),
// recorded: the model it ran and the folder's weekly allowance, said through `say` and logged with the caller's
// `fields` (role, checkout, login, subscription, want, want_effort). An answered call whose log names a
// model other than `fields.want` is a mismatch.   -> { ran, mismatch }
export function recordReviewCall({ dir, wt, since, prompt, answered, say, fields }) {
  const { ran, log, tokens, drift, allowance } = reviewCallEvidence({ dir, wt, since, prompt, wantModel: fields.want });
  const mismatch = !!drift;
  say(ran.model ? `ran ${ran.model}${ran.effort ? ` at ${ran.effort}` : ''}` : `ran a model codex did not report (${ran.why})`);
  // Read from the worker's log by seat-usage.mjs, which credits it to the review's codex seat.
  if (tokens) say(`tokens input=${tokens.input} output=${tokens.output}`);
  say(`allowance ${allowanceWords(allowance)}`);
  let state = null, slug = null;
  try { state = stateDir(); } catch { /* unlogged: stderr still says it */ }
  try { slug = repoSlug(); } catch { /* no repo: logged without one */ }
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (state) logReviewCall(state, { at: new Date().toISOString(), slug, ...fields, head: git.status === 0 ? git.stdout.trim() : null, dir,
    cwd: wt, log, worker: process.env.DESK_AUTOPILOT_WORKER === '1', ran: ran.model, ran_effort: ran.effort, answered: answered && !mismatch, mismatch, ...(drift ? { drift } : {}), allowance });
  return { ran, mismatch, drift };
}

// Every Codex login with its reading.  -> [{ login, reading }]
export const codexUsageByLogin = ({ now = Date.now() } = {}) =>
  codexLogins().map((login) => ({ login, reading: readCodexUsage({ login, now }) }));

// A Codex or OpenCode Go window in a Claude reading's shape.
export const asClaude = (w) => (w ? { utilization: w.used / 100, resetsAt: w.resetsAt } : null);

// When a reading's limit lifts, in epoch seconds: the latest reset of a window at its limit, or null
// with none at its limit. A window past its reset is already no reading (readCodexUsage).
function benchedUntil(reading) {
  const out = ['five_hour', 'seven_day'].map((k) => reading?.[k]).filter((w) => w?.limited).map((w) => w.resetsAt);
  return out.length ? Math.max(...out) : null;
}

// A Codex login's newest reading and when its limit lifts. `claude` is the reading in a Claude reading's
// shape.   -> { login, reading, claude, until }
// It lives here, beside readCodexUsage, rather than in codex-login.mjs, whose reviewer readers import
// usage-probe.mjs: a module usage-probe.mjs reaches (maintenance.mjs through codex-worker.mjs) that
// imported codex-login.mjs for this would close an import cycle.
export function codexReading(login, now = Date.now()) {
  const reading = readCodexUsage({ login, now });
  return { login, reading, until: benchedUntil(reading),
    claude: { five_hour: asClaude(reading.five_hour), seven_day: asClaude(reading.seven_day), at: reading.at, none: reading.none } };
}
