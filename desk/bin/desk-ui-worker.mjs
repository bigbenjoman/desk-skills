// desk-ui's live worker streams (screen-spec §7, desktop-architecture §7): a running worker's log,
// <state>/logs/<KEY>.log, read as stream-json and sent to the windows watching it as WorkerEvents.
//
// A window watches with GET /api/events?watch=<slug>/<KEY>[,<slug>/<KEY>…] (desk-ui.mjs). Each watched
// log has one LogTailer, shared by every window watching it and closed once none is: a log nobody
// watches is never opened, read or polled. On open the tailer reads the log's last BACKFILL_BYTES from
// a line's start, then follows it: a watch on the logs folder and a POLL_MS check, each a stat that
// reads only what was added. The log moving to a new round (rotateRound renames it to .log.round<n>
// and starts a new one, so it is a new file, or one shorter than what was read) is `rotated`.
//
// A window is sent at most PER_SECOND events a second. Past that, events wait in order, and
// consecutive tool calls of one worker that wait are merged into one `tools` event (+N tool calls).
// A tool result's body is never sent: only its `output` event, naming the line's byte offset, which
// GET /api/repos/<slug>/tickets/<KEY>/log?at=<offset>&round=<n> reads on demand (resultBody), from the
// round's kept file once the log has moved on. GET …/<KEY>/rounds/<n> is an earlier round's events (roundEvents).
//
// SSE frames, each with `key` "<slug>/<KEY>":
//   backfill  { key, round, log_at, events: [WorkerEvent] }   first, for each log the window watches
//   worker    { key, ...WorkerEvent }                          then each event as the log grows
// WorkerEvent kinds: preflight {at} · spawn {session, stage, model, effort, at} · init {model, session}
//   · stage {label, at} · text {text, limit?} · thinking {text} · tool {id, name, summary, added?, removed?, parent}
//   · output {id, offset, round, bytes, lines, error} · progress {id, elapsed_s} · rate {type, resets_at, used}
//   · result {ok, duration_ms, cost_usd, turns, text, limit?} · tools {n, names} · rotated {round, at}
//   `limit` is true on the message Claude Code writes at a usage limit and on the result that ends the session there.
//   · waiting {} (no log yet) · error {file, code, reason, path} (the log can't be read)
// Every event read as the log grows carries `at`: the line's own time where it has one, else when it was read.
import { closeSync, openSync, readFileSync, readSync, statSync, watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { clipText, cutText } from './cut-text.mjs';
import { markersIn, saidIn } from './harvest.mjs';
import { frame, openStream } from './desk-ui-events.mjs';
import { resultsIn } from './log-tool-calls.mjs';
import { limitEnded, limitSaid } from './usage-limit.mjs';
import { workerLogs } from './worker-cost.mjs';

const BACKFILL_BYTES = 256 * 1024;
const PER_SECOND = 20;
const POLL_MS = 500;
const RING = 2000;
const MAX_READ = 4 * 1024 * 1024;
const MAX_QUEUE = 2000;
const SUMMARY = 120;
const TEXT_MAX = 4000;
const PING_MS = 15_000;
const BODY_MAX = 64 * 1024;
const LINE_MAX = 8 * 1024 * 1024;
// The most of an earlier round's log, decompressed, that is read to show it.
const ROUND_MAX = 64 * 1024 * 1024;

const cut = (s, n = SUMMARY) => clipText(String(s ?? '').replace(/\s+/g, ' ').trim(), n);
// A path cut from its start, so the file's name stays: "…/desk-pr/scripts/stitch.mjs".
const cutPath = (p, n = SUMMARY) => { const t = String(p ?? ''); return t.length > n ? `…${t.slice(t.length - n + 1)}` : t; };
const lineCount = (s) => (s ? String(s).split('\n').length : 0);

// A tool call's input as one line of about SUMMARY characters: what it ran, read or changed.
// -> { summary, added?, removed? }
export function summarise(name, input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'Bash': return { summary: cut(i.command) };
    case 'Read': case 'Write': case 'NotebookEdit': return { summary: cutPath(i.file_path ?? i.notebook_path) };
    case 'Edit': return { summary: cutPath(i.file_path), added: lineCount(i.new_string), removed: lineCount(i.old_string) };
    case 'MultiEdit': {
      const edits = Array.isArray(i.edits) ? i.edits : [];
      return { summary: cutPath(i.file_path), added: edits.reduce((n, e) => n + lineCount(e?.new_string), 0), removed: edits.reduce((n, e) => n + lineCount(e?.old_string), 0) };
    }
    case 'Grep': return { summary: cut(`"${i.pattern ?? ''}"${i.path ? ` ${i.path}` : ''}`) };
    case 'Glob': return { summary: cut(`${i.pattern ?? ''}${i.path ? ` ${i.path}` : ''}`) };
    case 'Agent': case 'Task': return { summary: cut(`"${i.description ?? ''}"${i.subagent_type ? ` · ${i.subagent_type}` : ''}`) };
    case 'WebFetch': return { summary: cut(i.url) };
    case 'WebSearch': return { summary: cut(i.query) };
    case 'Skill': return { summary: cut(i.skill) };
    default: { let s; try { s = JSON.stringify(i); } catch { s = ''; } return { summary: cut(s === '{}' ? '' : s) }; }
  }
}

// One log line as the WorkerEvents it holds, [] for none or a line that isn't JSON. `offset` is the
// line's byte offset in the log and `bytes` its length, which an `output` event names.
export function parseLine(line, offset = 0, bytes = Buffer.byteLength(String(line))) {
  let d;
  try { d = JSON.parse(line); } catch { return []; }
  if (!d || typeof d !== 'object') return [];
  const at = typeof d.timestamp === 'string' ? d.timestamp : typeof d.at === 'string' ? d.at : null;
  const stamp = (e) => (at && e.at == null ? { ...e, at } : e);
  switch (d.type) {
    case 'desk_preflight': return [stamp({ kind: 'preflight' })];
    case 'desk_spawn': return [stamp({ kind: 'spawn', session: d.session ?? null, stage: d.stage ?? null, model: d.model ?? null, effort: d.effort ?? null })];
    case 'system': return d.subtype === 'init' ? [stamp({ kind: 'init', model: d.model ?? null, session: d.session_id ?? null })] : [];
    case 'assistant': {
      const out = [];
      const parent = d.parent_tool_use_id ?? null;
      for (const c of d.message?.content ?? []) {
        for (const [k, v] of markersIn([saidIn(c) ?? ''])) if (k === 'AUTOPILOT_STAGE' && v.trim()) out.push(stamp({ kind: 'stage', label: v.trim() }));
        if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.push(stamp({ kind: 'text', text: cutText(c.text, TEXT_MAX), parent, ...(limitSaid(d) ? { limit: true } : {}) }));
        else if (c?.type === 'thinking' && typeof c.thinking === 'string' && c.thinking.trim()) out.push(stamp({ kind: 'thinking', text: cutText(c.thinking, TEXT_MAX), parent }));
        else if (c?.type === 'tool_use') out.push(stamp({ kind: 'tool', id: c.id ?? null, name: String(c.name ?? 'tool'), ...summarise(c.name, c.input), parent }));
      }
      return out;
    }
    case 'user': return resultsIn(d).map(({ id, failed, text }) => stamp({ kind: 'output', id, offset, bytes, lines: lineCount(text), error: failed }));
    case 'tool_progress': return [stamp({ kind: 'progress', id: d.tool_use_id ?? null, elapsed_s: Number(d.elapsed_time_seconds) || 0 })];
    case 'rate_limit_event': {
      const r = d.rate_limit_info ?? {};
      const used = r.unifiedWindows?.[r.rateLimitType]?.utilization;
      return [stamp({ kind: 'rate', type: r.rateLimitType ?? null, resets_at: r.resetsAt ?? null, used: typeof used === 'number' ? used : null })];
    }
    case 'result': return [stamp({ kind: 'result', ok: d.is_error !== true && (d.subtype == null || d.subtype === 'success'), duration_ms: d.duration_ms ?? null,
      cost_usd: d.total_cost_usd ?? null, turns: d.num_turns ?? null, text: typeof d.result === 'string' ? cutText(d.result, 300) : null, ...(limitEnded(d) ? { limit: true } : {}) })];
    default: return [];
  }
}

// The earlier rounds rotateRound kept beside `file` (<state>/logs/<KEY>.log), through worker-cost.mjs's
// workerLogs: { [n]: path }.
function earlierRounds(file) {
  const name = basename(file);
  const out = {};
  for (const f of workerLogs(dirname(dirname(file)), name.replace(/\.log$/, ''))) {
    const m = /\.round(\d+)(?:\.gz)?$/.exec(f);
    if (m && basename(f) !== name) out[m[1]] = f;
  }
  return out;
}
// The round a log is on: one more than the earlier rounds kept beside it.
export const roundOf = (file) => 1 + Object.keys(earlierRounds(file)).length;
// When the current round started: when the round before it was moved aside, or null.
function roundStart(file, round) {
  const before = earlierRounds(file)[round - 1];
  try { return before ? statSync(before).mtime.toISOString() : null; } catch { return null; }
}

// An errno as the window says it: "permission denied".
const REASONS = { EACCES: 'permission denied', EPERM: 'permission denied', EISDIR: 'it is a folder', EMFILE: 'too many files are open', EIO: 'a disk error' };
const reasonOf = (e) => REASONS[e?.code] ?? String(e?.code ?? e?.message ?? 'unknown error').toLowerCase();

// One log, followed for whoever watches it. `emit(event)` hears each new event; `tilde(path)` words the
// Terminal path; `counter.reads` counts every read of the file (the tests read it).
function makeTailer(file, { emit, pollMs, tilde, counter }) {
  const now = Date.now;
  const events = [];
  let ino = null, offset = 0, partial = Buffer.alloc(0), round = roundOf(file), error = null, missing = false, closed = false;
  let watcher = null, poll = null, pending = false, opened = false;
  const name = basename(file);

  const keep = (e) => { events.push(e); if (events.length > RING) events.shift(); };
  const push = (e, live) => { keep(e); if (live) emit(e); };

  function lines(buf, start, live) {
    const all = partial.length ? Buffer.concat([partial, buf]) : buf;
    let from = 0;
    const base = start - partial.length;
    for (let nl = all.indexOf(10, from); nl >= 0; nl = all.indexOf(10, from)) {
      const line = all.subarray(from, nl);
      const at = live ? new Date(now()).toISOString() : null;
      if (line.length) {
        for (const e of parseLine(line.toString('utf8'), base + from, line.length)) {
          push({ ...e, ...(at && e.at == null ? { at } : {}), ...(e.kind === 'output' ? { round } : {}) }, live);
        }
      }
      from = nl + 1;
    }
    partial = Buffer.from(all.subarray(from));
    if (partial.length > LINE_MAX) partial = Buffer.alloc(0); // a line that never ends is not held forever
  }

  function fail(e) {
    if (error === e.code) return;
    error = e.code ?? 'EIO';
    push({ kind: 'error', file: name, code: error, reason: reasonOf(e), path: tilde(file) }, true);
  }

  function check() {
    pending = false;
    if (closed) return;
    let st;
    try { st = statSync(file); } catch (e) {
      if (e.code === 'ENOENT') { if (!missing) { missing = true; push({ kind: 'waiting' }, ino != null); } return; }
      return fail(e);
    }
    // `first`: the first read of this file. Only the read as the tailer opens is a backfill: a log that
    // starts (or becomes readable) after that is read from its start, as it grows.
    const first = ino == null;
    const backfilling = !opened;
    if (!first && (st.ino !== ino || st.size < offset)) {
      offset = 0; partial = Buffer.alloc(0); round = roundOf(file);
      push({ kind: 'rotated', round, at: new Date(now()).toISOString() }, true);
    }
    ino = st.ino; missing = false;
    // A log already past its first round opens with that round's divider, so the window can show the earlier ones.
    if (first && backfilling && round > 1) keep({ kind: 'rotated', round, at: roundStart(file, round) });
    if (first) offset = backfilling ? Math.max(0, st.size - BACKFILL_BYTES) : 0;
    if (st.size <= offset) return;
    let fd;
    try { fd = openSync(file, 'r'); } catch (e) { ino = first ? null : ino; return fail(e); }
    try {
      const end = Math.min(st.size, offset + MAX_READ);
      const buf = Buffer.alloc(end - offset);
      counter.reads += 1;
      const n = readSync(fd, buf, 0, buf.length, offset);
      let chunk = buf.subarray(0, n), start = offset;
      // A backfill that starts inside the log starts at its next line.
      if (first && backfilling && offset > 0) { const nl = chunk.indexOf(10); start = offset + (nl < 0 ? n : nl + 1); chunk = nl < 0 ? Buffer.alloc(0) : chunk.subarray(nl + 1); }
      offset += n;
      error = null;
      lines(chunk, start, !backfilling);
      if (offset < st.size) later();
    } catch (e) { fail(e); } finally { closeSync(fd); }
  }
  const later = () => { if (!pending && !closed) { pending = true; setImmediate(check); } };

  check();
  opened = true;
  try {
    watcher = watch(dirname(file), (_t, f) => { if (f == null || String(f).startsWith(name)) later(); });
    watcher.on('error', () => { watcher?.close(); watcher = null; });
  } catch { watcher = null; /* the folder isn't there yet: the poll still looks */ }
  poll = setInterval(later, pollMs);
  poll.unref?.();
  return {
    get round() { return round; },
    // What a window joining now is sent first.
    backfill() { let at = null; try { at = statSync(file).mtime.toISOString(); } catch { at = null; } return { round, log_at: at, events: [...events] }; },
    close() { closed = true; clearInterval(poll); watcher?.close(); events.length = 0; },
  };
}

// Folds `e` into a window's waiting events: consecutive tool calls of one worker (and their results)
// become one `tools` event, which keeps the ids it stands for. A result whose call was sent on its own
// stays in the queue, so that call's card still gets it.
function enqueue(queue, e) {
  if (e.kind === 'tool') {
    let n = 1, names = [e.name], ids = [e.id], i = queue.length, any = false;
    const kept = [];
    while (i > 0) {
      const x = queue[i - 1];
      if (x.key !== e.key || !['tool', 'tools', 'output'].includes(x.kind)) break;
      if (x.kind === 'tool') { n += 1; names.unshift(x.name); ids.push(x.id); any = true; }
      if (x.kind === 'tools') { n += x.n; names = [...x.names, ...names]; ids.push(...x.ids); any = true; }
      if (x.kind === 'output') kept.unshift(x);
      i -= 1;
    }
    if (any) {
      queue.splice(i);
      queue.push(...kept.filter((x) => !ids.includes(x.id)), { key: e.key, kind: 'tools', n, names: [...new Set(names)], ids, at: e.at ?? null });
      return;
    }
  } else if (e.kind === 'output' && queue.at(-1)?.kind === 'tools' && queue.at(-1).key === e.key && queue.at(-1).ids.includes(e.id)) return;
  queue.push(e);
  if (queue.length > MAX_QUEUE) queue.shift();
}

// The server's worker streams. `pollMs` is the tests' stand-in.
export function makeWorkerStreams({ pollMs = POLL_MS, tilde = (p) => p } = {}) {
  const now = Date.now;
  const tailers = new Map(); // file -> { tailer, keys: Map<client, key> }
  const clients = new Set();
  const counter = { reads: 0 };

  function write(c, text) { if (!c.res.writableEnded) c.res.write(text); }
  const canSend = (c) => { const t = now(); while (c.sent.length && c.sent[0] <= t - 1000) c.sent.shift(); return c.sent.length < PER_SECOND; };
  function drain(c) {
    c.timer = null;
    while (c.queue.length && canSend(c)) { c.sent.push(now()); write(c, frame('worker', c.queue.shift())); }
    if (c.queue.length) c.timer = setTimeout(() => drain(c), Math.max(1, c.sent[0] + 1000 - now() + 1));
  }
  function deliver(c, e) {
    if (!c.queue.length && canSend(c)) { c.sent.push(now()); write(c, frame('worker', e)); return; }
    enqueue(c.queue, e);
    if (!c.timer) drain(c);
  }

  function take(c, file, key) {
    let t = tailers.get(file);
    if (!t) {
      const keys = new Map();
      t = { keys, tailer: null };
      tailers.set(file, t);
      t.tailer = makeTailer(file, { emit: (e) => { for (const [cl, k] of keys) deliver(cl, { key: k, ...e }); }, pollMs, tilde, counter });
    }
    t.keys.set(c, key);
    return t.tailer;
  }
  function release(c) {
    for (const [file, t] of tailers) {
      if (!t.keys.delete(c) || t.keys.size) continue;
      t.tailer.close();
      tailers.delete(file);
    }
  }

  // Opens one window's stream on `watches` ([{ key, file }]).
  function subscribe(res, watches, headers = {}) {
    openStream(res, headers);
    const c = { res, queue: [], sent: [], timer: null, ping: null };
    clients.add(c);
    const end = () => { clearTimeout(c.timer); clearInterval(c.ping); clients.delete(c); release(c); };
    res.on('close', end);
    for (const w of watches) { const tl = take(c, w.file, w.key); write(c, frame('backfill', { key: w.key, ...tl.backfill() })); }
    c.ping = setInterval(() => write(c, `: ping\n\n`), PING_MS);
    c.ping.unref?.();
    return true;
  }
  function stop() { for (const c of [...clients]) { c.res.end(); } for (const t of tailers.values()) t.tailer.close(); tailers.clear(); clients.clear(); }
  return { subscribe, stop, get open() { return tailers.size; }, get reads() { return counter.reads; } };
}

const NO_LINE = { status: 404, message: 'No line starts there.' };

// The current round's line at byte `offset`, read from the log: its text, or { status, message }.
function lineInLog(file, offset) {
  let fd;
  try { fd = openSync(file, 'r'); } catch (e) { return { status: e.code === 'ENOENT' ? 404 : 500, message: `Can't read ${basename(file)} (${reasonOf(e)}).` }; }
  try {
    const size = statSync(file).size;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) return NO_LINE;
    if (offset > 0) { const b = Buffer.alloc(1); readSync(fd, b, 0, 1, offset - 1); if (b[0] !== 10) return NO_LINE; }
    const parts = [];
    let at = offset, got = 0;
    for (;;) {
      const buf = Buffer.alloc(Math.min(1 << 20, size - at));
      if (!buf.length) break;
      const n = readSync(fd, buf, 0, buf.length, at);
      const nl = buf.subarray(0, n).indexOf(10);
      parts.push(buf.subarray(0, nl < 0 ? n : nl));
      got += nl < 0 ? n : nl;
      at += n;
      if (nl >= 0 || got > LINE_MAX || n === 0) break;
    }
    return Buffer.concat(parts).toString('utf8');
  } catch (e) { return { status: 500, message: `Can't read ${basename(file)} (${reasonOf(e)}).` }; } finally { closeSync(fd); }
}

// Round `n` of a log that has moved on from it, read whole (decompressed) from the file rotateRound
// kept: a Buffer, or { status, message }.
function archived(file, n) {
  const path = earlierRounds(file)[n];
  if (!path) return { status: 404, message: `${basename(file)} has no earlier round ${n}.` };
  try {
    if (statSync(path).size > ROUND_MAX) return { status: 413, message: `Round ${n} of ${basename(file)} is too big to show here.` };
    // A gzipped round is unpacked no further than the cap, so one too big stops there.
    const raw = readFileSync(path);
    const buf = path.endsWith('.gz') ? gunzipSync(raw, { maxOutputLength: ROUND_MAX + 1 }) : raw;
    return buf.length > ROUND_MAX ? { status: 413, message: `Round ${n} of ${basename(file)} is too big to show here.` } : buf;
  } catch (e) {
    if (e.code === 'ERR_BUFFER_TOO_LARGE') return { status: 413, message: `Round ${n} of ${basename(file)} is too big to show here.` };
    return { status: e.code === 'ENOENT' ? 404 : 500, message: `Can't read ${basename(path)} (${reasonOf(e)}).` };
  }
}
function lineInBuffer(buf, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= buf.length || (offset > 0 && buf[offset - 1] !== 10)) return NO_LINE;
  const nl = buf.indexOf(10, offset);
  return buf.subarray(offset, nl < 0 ? buf.length : nl).toString('utf8');
}

// One tool result's body, from the log line at byte `offset` of round `round` (the current one when
// null): { results: [{ id, text, lines, truncated, error }] } for each tool_result the line holds, as
// log-tool-calls.mjs resultsIn reads it, or { status, message } when there is none there.
export function resultBody(file, offset, round = null) {
  let line;
  if (round == null || round === roundOf(file)) line = lineInLog(file, offset);
  else { const buf = archived(file, round); line = Buffer.isBuffer(buf) ? lineInBuffer(buf, offset) : buf; }
  if (typeof line !== 'string') return line;
  let d;
  try { d = JSON.parse(line); } catch { d = null; }
  const results = resultsIn(d);
  if (!results.length) return { status: 404, message: 'That line is not a tool result.' };
  return { status: 200, body: { results: results.map(({ id, failed, text }) => ({ id, text: cutText(text, BODY_MAX), lines: lineCount(text), truncated: text.length > BODY_MAX, error: failed })) } };
}

// Round `n` of a log that has moved on from it, as the window shows it: the events of its last
// BACKFILL_BYTES, from a line's start, each output naming round n. -> { status, body: { round, events } }.
export function roundEvents(file, n) {
  if (n === roundOf(file)) return { status: 404, message: `Round ${n} is the round ${basename(file)} is on: the stream sends it.` };
  const buf = archived(file, n);
  if (!Buffer.isBuffer(buf)) return buf;
  let from = Math.max(0, buf.length - BACKFILL_BYTES);
  if (from > 0) { const nl = buf.indexOf(10, from - 1); from = nl < 0 ? buf.length : nl + 1; }
  const events = [];
  for (let nl = buf.indexOf(10, from); from < buf.length; nl = buf.indexOf(10, from)) {
    const end = nl < 0 ? buf.length : nl;
    if (end > from) for (const e of parseLine(buf.subarray(from, end).toString('utf8'), from, end - from)) events.push(e.kind === 'output' ? { ...e, round: n } : e);
    from = end + 1;
  }
  return { status: 200, body: { round: n, events: events.slice(-RING) } };
}
