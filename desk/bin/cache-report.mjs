// Prompt-cache use per caller, from the session transcripts of every Claude login (claude-logins.mjs):
// how many tokens each kind of desk call sent uncached, wrote to the 1-hour and the 5-minute cache, and
// read back, and what that would cost at API list prices (worker-cost.mjs MODEL_PRICES). One window
// gives one row per caller; a before and an after window put each caller's two side by side, per
// request and per session, to show whether a change of cache TTL saved anything.
//
// A request is one assistant line's usage, counted once by requestId however many lines repeat it. A
// transcript is one session, attributed by how it started: its first prompt names the usage probe,
// the decider, a triage pass or another control-plane caller (OPENINGS); an interactive session is
// entrypoint `cli`; any other headless one in a configured repo's worktrees folder is a worker, in a
// /desk-bench workspace a bench run; anything else is `other`. Sidechain requests are `subagent`, whoever called them.
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDay } from './batch-state.mjs';
import { projectsDirs } from './claude-logins.mjs';
import { DECIDER_OPENING } from './decider.mjs';
import { configuredRepos, deskHome, repoDirs } from './desk-env.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { EPIC_DRAFT_OPENING, EPIC_EDIT_OPENING, FOLLOW_OPENING, INVESTIGATOR_OPENING, JUDGE_OPENING, MISSES_OPENING } from './prompt-openings.mjs';
import { PROBE_ARGS } from './usage-probe.mjs';
import { MODEL_PRICES, modelFamily } from './worker-cost.mjs';

export const CALLERS = ['worker', 'triage', 'decider', 'follow-steps', 'investigator', 'epic planning', 'dispute judge', 'review misses', 'usage probe', 'bench', 'subagent', 'interactive', 'other'];
const BENCH_DIR = /\/desk-bench-[^/]+\//;
// The callers told by how their prompt starts, wherever they run: a dispute judge reads a ticket's own
// worktree, where any other headless session is a worker.
const OPENINGS = [[FOLLOW_OPENING, 'follow-steps'], [INVESTIGATOR_OPENING, 'investigator'], [EPIC_DRAFT_OPENING, 'epic planning'],
  [EPIC_EDIT_OPENING, 'epic planning'], [JUDGE_OPENING, 'dispute judge'], [MISSES_OPENING, 'review misses']];
const PROBE_PROMPT = PROBE_ARGS[PROBE_ARGS.indexOf('-p') + 1];
// How triage.sh's first pass and its challenge pass start their prompts, shared with desk-checkout.
const TRIAGE_OPENINGS = JSON.parse(readFileSync(new URL('./triage-openings.json', import.meta.url), 'utf8')).openings;

// The worktrees folder of every configured repo, where spawn-worker.sh runs its sessions: §2
// Worktrees directory, else `<repo root>-worktrees` beside the repo root, as desk-env's worktreesDir.
export function worktreeDirs(root) {
  return configuredRepos(root).flatMap(({ slug }) => repoDirs(slug, root).worktrees ?? []);
}

// The caller of a session from its first prompt, working folder and entrypoint, `worktrees` the folders
// workers run in.
export function callerOf({ prompt = '', cwd = '', entrypoint = null }, worktrees = []) {
  return openingCaller(prompt) ?? placeCaller(cwd, entrypoint, worktrees);
}

// The caller a session's first prompt names, or null where it names none.
export function openingCaller(prompt = '') {
  if (prompt.trim() === PROBE_PROMPT) return 'usage probe';
  if (prompt.startsWith(DECIDER_OPENING)) return 'decider';
  if (TRIAGE_OPENINGS.some((o) => prompt.startsWith(o))) return 'triage';
  return OPENINGS.find(([o]) => prompt.startsWith(o))?.[1] ?? null;
}

// The caller of a session no opening names, from its working folder and entrypoint.
function placeCaller(cwd, entrypoint, worktrees) {
  if (entrypoint === 'cli') return 'interactive';
  if (entrypoint && worktrees.some((d) => `${cwd}/`.startsWith(`${d}/`))) return 'worker';
  // /desk-bench runs its arms in a throwaway `desk-bench-*` folder (bench.mjs runInWorkspace), outside any worktrees one.
  if (entrypoint && BENCH_DIR.test(`${cwd}/`)) return 'bench';
  return 'other';
}

export const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : '');

// One assistant line's request, or null for a line that is not one. Cache writes go by the split the
// usage reports; without one they go under the TTL the line asked for, the 1-hour one where it names none.
export function requestOf(d) {
  const u = d?.type === 'assistant' ? d.message?.usage : null;
  if (!u || d.message?.model === '<synthetic>') return null;
  const n = (v) => Number(v) || 0;
  const asked = ['5m', '1h'].includes(d.promptCacheRequested) ? d.promptCacheRequested : null;
  const split = u.cache_creation;
  const write = n(u.cache_creation_input_tokens);
  const w5m = split ? n(split.ephemeral_5m_input_tokens) : asked === '5m' ? write : 0;
  const w1h = split ? n(split.ephemeral_1h_input_tokens) : asked === '5m' ? 0 : write;
  const ttls = new Set([asked, w5m ? '5m' : null, w1h ? '1h' : null].filter(Boolean));
  return {
    id: d.requestId ?? d.message?.id ?? null, at: Date.parse(d.timestamp), sidechain: !!d.isSidechain, model: d.message?.model ?? null,
    uncached: n(u.input_tokens), w1h, w5m, read: n(u.cache_read_input_tokens), output: n(u.output_tokens), ttls,
  };
}

// Adds request `r`'s tokens to `into` ({ input, output, cache_read, cache_write }, worker-cost.mjs
// TOKEN_KINDS): its fresh input, its output, its cache reads and both TTLs' cache writes.
export function addRequestTokens(into, r) {
  into.input += r.uncached; into.output += r.output; into.cache_read += r.read; into.cache_write += r.w1h + r.w5m;
  return into;
}

// The first prompt in a transcript's parsed `lines`, a subagent's left out, or '' where they hold none.
export const firstPrompt = (lines) => textOf(lines.find((d) => d && !d.isSidechain && d.type === 'user' && textOf(d.message?.content))?.message?.content);
// The caller of the session a transcript's parsed `lines` hold, callerOf's, read from its main (not
// sidechain) lines: its first prompt, its folder and its entrypoint.
export function transcriptCaller(lines, worktrees = []) {
  const e = emptyEntry();
  for (const d of lines) noteCaller(e, d);
  return entryCaller(e, worktrees);
}

// What one parsed transcript line `d` adds to entry `e`'s caller: the first prompt's opening, the first
// folder and the first entrypoint, a subagent's lines left out.
function noteCaller(e, d) {
  if (!d || d.isSidechain) return;
  if (!e.prompted) {
    const p = firstPrompt([d]);
    if (p) { e.prompted = true; e.said = openingCaller(p); }
  }
  if (e.cwd == null && d.cwd) e.cwd = d.cwd;
  if (e.entrypoint == null && d.entrypoint) e.entrypoint = d.entrypoint;
}
const entryCaller = (e, worktrees) => e.said ?? placeCaller(e.cwd ?? '', e.entrypoint ?? null, worktrees);

// Tokens `r` ({ uncached, w1h, w5m, read, output }) at the prices `p`, in dollars, the cache writes apart.
export function usdAt(p, r) {
  const write = (r.w1h * p.write1h + r.w5m * p.write5m) / 1e6;
  return { write, total: write + (r.uncached * p.input + r.read * p.read + r.output * p.output) / 1e6 };
}

// A request's API-equivalent dollars, the cache writes apart, or null on a model with no price.
export function requestUsd(r) {
  const base = MODEL_PRICES[modelFamily(r.model)];
  if (!base) return null;
  return usdAt(base.over && r.uncached + r.w1h + r.w5m + r.read > base.over.above ? base.over : base, r);
}

// The session a transcript belongs to: the session folder a subagent's file sits in
// (<session>/subagents/agent-<id>.jsonl), else the file's own name.
export const sessionOfFile = (file) => (isSubagentFile(file) ? basename(dirname(dirname(file))) : basename(file, '.jsonl'));
export const isSubagentFile = (file) => basename(dirname(file)) === 'subagents';

export const round6 = (n) => Math.round(n * 1e6) / 1e6;

// Keeps request `r` (requestOf's) in the map `byId` as { r, ...beside }, once by its id. Claude Code logs a
// request once per content block, each line with the same usage but the output so far, so a repeat only
// raises the kept one's output (as worker-cost.mjs stageUsage does).
export function keepRequest(byId, r, beside = {}) {
  const k = r.id ?? `line-${byId.size}`;
  const had = byId.get(k);
  if (had) had.r.output = Math.max(had.r.output, r.output); else byId.set(k, { r, ...beside });
}

// The requests among transcript lines `events`, each once by its id with its largest output, summed:
// tokens by kind and dollars, null dollars where a request's model has no price.
export function sumRequests(events) {
  const byId = new Map();
  for (const d of events) {
    const r = requestOf(d);
    if (r) keepRequest(byId, r);
  }
  const t = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  let usd = 0, priced = true;
  for (const { r } of byId.values()) {
    addRequestTokens(t, r);
    const u = requestUsd(r);
    if (u) usd += u.total; else priced = false;
  }
  return { ...t, usd: priced ? round6(usd) : null };
}

// Every .jsonl under a folder, subagent transcripts in session folders included. A folder that cannot be
// listed counts as empty, or with `strict` is thrown.
export function transcripts(dir, { strict = false } = {}) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) { if (strict) throw e; return []; }
  return entries.flatMap((e) => (e.isDirectory() ? transcripts(join(dir, e.name), { strict }) : e.name.endsWith('.jsonl') ? [join(dir, e.name)] : []));
}

const emptyRow = () => ({ sessions: new Set(), requests: 0, uncached: 0, w1h: 0, w5m: 0, read: 0, output: 0, usd: 0, writeUsd: 0, unpriced: 0, ttls: new Set() });

// windows: [{ name, from, to }] in epoch ms, `to` exclusive. -> { windows: [{ name, from, to, rows: { <caller>: row } }],
// skipped, other } where `skipped` counts lines that are not JSON and `other` the sessions no caller claimed.
// With `index` (a file, indexFile's), the transcripts are read through that saved index rather than parsed
// whole, `liveMax` as indexedRequests'.
export function cacheReport({ dirs = projectsDirs(), windows, worktrees = worktreeDirs(), index = null, liveMax }) {
  const earliest = Math.min(...windows.map((w) => w.from));
  const { requests, skipped } = index ? indexedRequests({ dirs, earliest, worktrees, index, liveMax }) : parsedRequests(dirs, earliest, worktrees);
  return tally(requests, windows, skipped);
}

// Every request in the transcripts under `dirs` changed since `earliest`, each once by id with the
// caller and file it was first seen in, each file parsed whole.
function parsedRequests(dirs, earliest, worktrees) {
  const entries = [];
  for (const file of [...new Set(dirs)].flatMap(transcripts)) {
    try { if (statSync(file).mtimeMs < earliest) continue; } catch { continue; }
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    entries.push([file, foldText(emptyEntry(), text)]);
  }
  return collectRequests(entries, worktrees);
}

// The requests of `entries` ([file, entry]), each once by id with the caller and file it was first seen in.
function collectRequests(entries, worktrees) {
  const requests = new Map();
  let skipped = 0;
  for (const [file, e] of entries) {
    skipped += e.skipped;
    const caller = entryCaller(e, worktrees);
    for (const t of e.reqs) {
      const r = unpackRequest(t);
      keepRequest(requests, r, { who: r.sidechain ? 'subagent' : caller, file });
    }
  }
  return { requests, skipped };
}

// The requests (parsedRequests') summed into each window's caller rows.
function tally(requests, windows, skipped) {
  const out = windows.map((w) => ({ ...w, rows: Object.fromEntries(CALLERS.map((c) => [c, emptyRow()])) }));
  const otherSessions = new Set();
  for (const { r, who, file } of requests.values()) {
    const usd = requestUsd(r);
    for (const w of out) {
      if (r.at < w.from || r.at >= w.to) continue;
      const row = w.rows[who];
      row.sessions.add(file);
      row.requests += 1;
      for (const k of ['uncached', 'w1h', 'w5m', 'read', 'output']) row[k] += r[k];
      for (const t of r.ttls) row.ttls.add(t);
      if (usd) { row.usd += usd.total; row.writeUsd += usd.write; } else row.unpriced += 1;
      if (who === 'other') otherSessions.add(file);
    }
  }
  return { windows: out, skipped, other: otherSessions.size };
}

// ---- The saved index ---------------------------------------------------------------------------
// What each transcript holds for the report, kept on disk so a read parses only the bytes written since
// it was saved. Per file: its size and mtime when read, how far its whole lines were parsed (`offset`),
// the bytes just before that (`edge`, to tell an append from a rewrite), what its first prompt, folder
// and entrypoint say of its caller, its lines that are not JSON, and its requests, each once by id. A
// file that shrank, changed at the same size, or whose bytes before `offset` changed is parsed again from
// its start; one no longer listed, or untouched for longer than --json reads back, is dropped. A line still
// being written is parsed for the read it is seen in, not kept.
// A long read saves what it has every SAVE_EVERY_MS, so a read desk-ui stops at its timeout still leaves
// the next one less to parse.
export const INDEX_VERSION = 2;
export const indexFile = (home = deskHome()) => join(home, 'cache', 'callers-index.json');
const EDGE_BYTES = 64;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 31; // the most --json reads back
const KEEP_MS = MAX_DAYS * DAY_MS;
const SAVE_EVERY_MS = 10 * 1000;
// An index saved under other openings attributes sessions by them, so it is rebuilt.
const OPENINGS_KEY = JSON.stringify([PROBE_PROMPT, DECIDER_OPENING, TRIAGE_OPENINGS, OPENINGS]);
// A request as the index keeps it: [id, at, flags, model, uncached, w1h, w5m, read, output], flags 1 a
// sidechain, 2 the 5-minute TTL, 4 the 1-hour one.
const packRequest = (r) => [r.id, r.at, (r.sidechain ? 1 : 0) | (r.ttls.has('5m') ? 2 : 0) | (r.ttls.has('1h') ? 4 : 0), r.model, r.uncached, r.w1h, r.w5m, r.read, r.output];
const unpackRequest = ([id, at, f, model, uncached, w1h, w5m, read, output]) => ({
  id, at, sidechain: !!(f & 1), model, uncached, w1h, w5m, read, output, ttls: new Set([...(f & 2 ? ['5m'] : []), ...(f & 4 ? ['1h'] : [])]),
});

const emptyEntry = () => ({ size: 0, mtime: 0, offset: 0, edge: '', prompted: false, said: null, cwd: null, entrypoint: null, skipped: 0, reqs: [] });

// Adds transcript `text`, whole lines, to entry `e`: its caller (noteCaller), its lines that are not
// JSON, and its requests, once each by id (keepRequest). -> e
function foldText(e, text) {
  const byId = new Map();
  for (const t of e.reqs) keepRequest(byId, unpackRequest(t));
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let d;
    try { d = JSON.parse(l); } catch { e.skipped += 1; continue; }
    noteCaller(e, d);
    const r = requestOf(d);
    if (r && Number.isFinite(r.at)) keepRequest(byId, r);
  }
  e.reqs = [...byId.values()].map(({ r }) => packRequest(r));
  return e;
}

// The bytes of `fd` from `from` to `to`.
function readRange(fd, from, to) {
  const buf = Buffer.alloc(Math.max(0, to - from));
  let got = 0;
  while (got < buf.length) {
    const n = readSync(fd, buf, got, buf.length - got, from + got);
    if (!n) break;
    got += n;
  }
  return buf.subarray(0, got);
}

// Brings `had`, file's saved entry (or none), up to the file as stat `st` finds it.
// -> { entry: what to save, view: what this read counts, changed }.
function refreshEntry(file, st, had) {
  const size = st.size, mtime = st.mtimeMs;
  const same = had && had.size === size && had.mtime === mtime;
  if (same && had.offset === size) return { entry: had, view: had, changed: false };
  const fd = openSync(file, 'r');
  try {
    let e = had && (same || size > had.size) ? had : null;
    let edge = e ? Buffer.from(e.edge, 'hex') : Buffer.alloc(0);
    let buf = e ? readRange(fd, e.offset - edge.length, size) : null;
    if (e && !buf.subarray(0, edge.length).equals(edge)) e = null;
    if (!e) { e = emptyEntry(); edge = Buffer.alloc(0); buf = readRange(fd, 0, size); }
    const start = e.offset - edge.length;
    const nl = buf.lastIndexOf(0x0a);
    const whole = nl >= edge.length ? nl + 1 : edge.length;
    if (whole > edge.length) {
      foldText(e, buf.subarray(edge.length, whole).toString('utf8'));
      e.offset = start + whole;
      e.edge = buf.subarray(Math.max(0, whole - EDGE_BYTES), whole).toString('hex');
    }
    const changed = !(same && e === had);
    e.size = size;
    e.mtime = mtime;
    const rest = buf.subarray(whole).toString('utf8');
    if (!rest.trim()) return { entry: e, view: e, changed };
    return { entry: e, view: foldText({ ...e }, rest), changed };
  } finally { closeSync(fd); }
}

// The index is two files: the base at `index`, every entry as of its last rewrite, and beside it the live
// part (liveFile's), the entries changed since, which is all a read that parsed something writes. The
// live part names the base it was written over (`base`, the base's `stamp`), so one left over from an
// older base is ignored. Once the live part passes LIVE_MAX bytes, or a transcript was deleted, the base is
// rewritten with every entry and the live part emptied.
export const liveFile = (index) => index.replace(/\.json$/, '') + '.live.json';
const LIVE_MAX = 2 * 1024 * 1024;

const readIndexFile = (file) => {
  try {
    const x = JSON.parse(readFileSync(file, 'utf8'));
    if (x?.version === INDEX_VERSION && x.openings === OPENINGS_KEY && x.files && typeof x.files === 'object') return x;
  } catch { /* none yet, or unreadable: rebuilt */ }
  return null;
};

// -> null where there is no usable base, else { stamp, base: its files, live: the live part's files }
function loadIndex(index) {
  const base = readIndexFile(index);
  if (!base || typeof base.stamp !== 'string') return null;
  const live = readIndexFile(liveFile(index));
  return { stamp: base.stamp, base: base.files, live: live?.base === base.stamp ? live.files : {} };
}

const writeIndexFile = (file, body) => {
  try { writeTextAtomic(file, JSON.stringify({ version: INDEX_VERSION, openings: OPENINGS_KEY, ...body })); return true; }
  catch (e) { console.error(`cache-report: could not save the index ${file}: ${e.message}`); return false; }
};

// Writes the live part `live` over the base stamped `stamp`, or, where `stamp` is null or the live part is
// over `liveMax` bytes, the base `all` with a new stamp and an empty live part. -> the base's stamp now
function saveIndex(index, { stamp, all, live, liveMax }) {
  if (stamp) {
    const text = JSON.stringify({ version: INDEX_VERSION, openings: OPENINGS_KEY, base: stamp, files: live });
    if (text.length <= liveMax) {
      try { writeTextAtomic(liveFile(index), text); return stamp; }
      catch (e) { console.error(`cache-report: could not save the index ${liveFile(index)}: ${e.message}`); return stamp; }
    }
  }
  const next = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  // The live part is emptied first, so a base written over it never meets entries older than its own.
  writeIndexFile(liveFile(index), { base: next, files: {} });
  return writeIndexFile(index, { stamp: next, files: all }) ? next : stamp;
}

// The listings of folders last changed before the window, saved beside the index (listingsFile's): such a
// folder holds the entries it held when listed, so while its mtime is the one saved it is not listed
// again. Its transcripts are still stat'd: an append (a resumed session) changes a file's mtime, not
// its folder's. Only a folder changed before the window is saved, so a change since its listing is
// always a later mtime, whatever the filesystem's mtime granularity.
export const listingsFile = (index) => index.replace(/\.json$/, '') + '.dirs.json';
const LISTINGS_VERSION = 1;

// -> { had: { <folder>: [mtimeMs, names] }, now: the same for the folders this read used, changed }
function loadListings(index) {
  let had = {};
  try {
    const x = JSON.parse(readFileSync(listingsFile(index), 'utf8'));
    if (x?.version === LISTINGS_VERSION && x.dirs && typeof x.dirs === 'object') had = x.dirs;
  } catch { /* none yet, or unreadable: each folder is listed */ }
  return { had, now: {}, changed: false };
}

// Saved where this read listed a folder to keep, or no longer reached one it had.
function saveListings(index, lists) {
  if (!lists.changed && Object.keys(lists.now).length === Object.keys(lists.had).length) return;
  try { writeTextAtomic(listingsFile(index), JSON.stringify({ version: LISTINGS_VERSION, dirs: lists.now })); }
  catch (e) { console.error(`cache-report: could not save the index ${listingsFile(index)}: ${e.message}`); }
}

// `dir`'s .jsonl files and folders (a folder's name ending in /), in the order it lists them, from its
// saved listing where its mtime is before `earliest` and the one saved. -> names, or null unlistable
function listing(dir, earliest, lists) {
  let st;
  try { st = statSync(dir); } catch { return null; }
  const quiet = st.mtimeMs < earliest;
  const had = lists.had[dir];
  if (quiet && Array.isArray(had) && had[0] === st.mtimeMs && Array.isArray(had[1])) {
    lists.now[dir] = had;
    return had[1];
  }
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const names = entries.flatMap((e) => (e.isDirectory() ? [`${e.name}/`] : e.name.endsWith('.jsonl') ? [e.name] : []));
  if (quiet) { lists.now[dir] = [st.mtimeMs, names]; lists.changed = true; }
  return names;
}

// The transcripts under `dir` (a projects folder) that may have been written since `earliest`, each with
// its stat, for the index's read. A session's folder (<session>/ beside <session>.jsonl, its subagents)
// whose transcript was last written before `earliest` is not listed, a subagent's lines being written
// while its session runs. A folder changed before `earliest` is read from its saved listing (`lists`,
// loadListings'), but its transcripts are stat'd whatever its own mtime: an append to a transcript (a
// resumed session) does not change its folder's mtime.
// -> { found: [[file, stat]], pruned: Set of the folders not listed }
function freshTranscripts(dir, earliest, lists, out = { found: [], pruned: new Set() }) {
  const names = listing(dir, earliest, lists);
  if (!names) return out;
  // Stat'd first, so a session's folder listed before its transcript can be told by it; then taken in the
  // listing's order, the order a full parse (transcripts) reads them in.
  const stats = new Map();
  for (const name of names) {
    if (name.endsWith('/')) continue;
    try { stats.set(name, statSync(join(dir, name))); } catch { /* gone meanwhile */ }
  }
  for (const name of names) {
    if (!name.endsWith('/')) {
      if (stats.has(name)) out.found.push([join(dir, name), stats.get(name)]);
      continue;
    }
    const path = join(dir, name.slice(0, -1));
    const beside = stats.get(`${name.slice(0, -1)}.jsonl`);
    if (beside && beside.mtimeMs < earliest) out.pruned.add(path); else freshTranscripts(path, earliest, lists, out);
  }
  return out;
}

// Whether `file` sits in one of the folders freshTranscripts did not list: a session's subagent is three
// folders below its project's.
function inPruned(file, pruned) {
  for (let d = dirname(file), i = 0; i < 3; d = dirname(d), i += 1) if (pruned.has(d)) return true;
  return false;
}

// parsedRequests' answer read through the index saved at `index`, which is brought up to date and saved
// wherever this read parsed anything: the changed entries to the live part, the base rewritten only as
// saveIndex says (`liveMax` its limit). Transcripts aging out of it are dropped at the base's next
// rewrite. A transcript in a session's folder freshTranscripts did not list is not stat'd: it keeps its
// saved entry, or is read where that entry was written since `earliest`.
export function indexedRequests({ dirs = projectsDirs(), earliest, worktrees = worktreeDirs(), index = indexFile(), now = Date.now(), liveMax = LIVE_MAX }) {
  const saved = loadIndex(index);
  let stamp = saved?.stamp ?? null;
  const files = saved ? { ...saved.base, ...saved.live } : {};
  // The entries the live part must hold: those it held, and those this read changed.
  const live = new Set(saved ? Object.keys(saved.live) : []);
  const kept = {};
  let dirty = false, gone = false;
  let savedAt = Date.now();
  // A null `over` rewrites the base.
  const save = (all, over = stamp) => {
    const next = saveIndex(index, { stamp: over, all, live: Object.fromEntries([...live].filter((f) => Object.hasOwn(all, f)).map((f) => [f, all[f]])), liveMax });
    if (next !== over) live.clear();
    stamp = next;
    savedAt = Date.now();
  };
  const views = [];
  const seen = new Set();
  const take = (file, st, had) => {
    if (st.mtimeMs < earliest) {
      if (had && st.mtimeMs >= now - KEEP_MS) kept[file] = had;
      return;
    }
    let got;
    try { got = refreshEntry(file, st, had); } catch { if (had) kept[file] = had; return; }
    kept[file] = got.entry;
    views.push([file, got.view]);
    if (!got.changed) return;
    dirty = true;
    live.add(file);
    if (Date.now() - savedAt >= SAVE_EVERY_MS) save({ ...files, ...kept });
  };
  const pruned = new Set();
  const lists = loadListings(index);
  for (const root of new Set(dirs)) {
    const walk = freshTranscripts(root, earliest, lists);
    for (const p of walk.pruned) pruned.add(p);
    for (const [file, st] of walk.found) {
      if (seen.has(file)) continue;
      seen.add(file);
      take(file, st, Object.hasOwn(files, file) ? files[file] : null);
    }
  }
  saveListings(index, lists);
  for (const [file, had] of Object.entries(files)) {
    if (seen.has(file)) continue;
    if (!inPruned(file, pruned)) { gone = true; continue; }
    if (!(had.mtime >= earliest)) {
      if (had.mtime >= now - KEEP_MS) kept[file] = had;
      continue;
    }
    let st;
    try { st = statSync(file); } catch { gone = true; continue; }
    take(file, st, had);
  }
  if (!saved || gone) save(kept, null);
  else if (dirty) save(kept);
  return collectRequests(views, worktrees);
}

// ---- Usage & costs' caller split ---------------------------------------------------------------
// The callers as the desk app names and orders them; `other` is shown only where it has tokens.
export const SHOWN_CALLERS = [['worker', 'worker'], ['triage', 'triage'], ['decider', 'decider'], ['usage probe', 'probe'],
  ['interactive', 'interactive'], ['subagent', 'subagent'], ['other', 'other']];
// A row's tokens in the token log's four kinds.
const kindsOf = (r) => ({ cache_read: r.read, cache_write: r.w1h + r.w5m, input: r.uncached, output: r.output });
const sumOf = (t) => t.cache_read + t.cache_write + t.input + t.output;
const hitOf = (t) => { const i = t.cache_read + t.cache_write + t.input; return i ? t.cache_read / i : null; };

// Whole percentages of `parts` that add up to 100 (largest remainder), or nulls with nothing to share.
export function shares(parts) {
  const all = parts.reduce((n, p) => n + p, 0);
  if (!all) return parts.map(() => null);
  const exact = parts.map((p) => (100 * p) / all);
  const out = exact.map(Math.floor);
  const left = 100 - out.reduce((n, p) => n + p, 0);
  exact.map((e, i) => [e - out[i], i]).sort((a, b) => b[0] - a[0]).slice(0, left).forEach(([, i]) => { out[i] += 1; });
  return out;
}

// The `days` 24-hour days to `now` cut at local midnights, as tokensView's chart has them.
export function dayWindows(days, now) {
  const out = [];
  for (let from = now - days * DAY_MS; from <= now && out.length < 400;) {
    const midnight = new Date(from);
    midnight.setHours(24, 0, 0, 0);
    const to = Math.min(midnight.getTime(), now + 1);
    out.push({ name: localDay(new Date(from)), from, to });
    from = to;
  }
  return out;
}

// Every caller's tokens by local day and over the window, as the By caller table and the Caller view of
// the tokens chart draw them: -> { days, by_day: [{ day, callers: { <caller>: tokens }, total, hit }],
// callers: [{ caller, tokens, total, hit, share }], total }. The shares add up to 100. `index` as cacheReport's.
export function callerView({ dirs = projectsDirs(), worktrees = worktreeDirs(), days = 14, now = Date.now(), index = null } = {}) {
  const rep = cacheReport({ dirs, worktrees, windows: dayWindows(days, now), index });
  const by_day = rep.windows.map((w) => {
    const t = { cache_read: 0, cache_write: 0, input: 0, output: 0 };
    const callers = {};
    for (const [key, name] of SHOWN_CALLERS) {
      const k = kindsOf(w.rows[key]);
      callers[name] = sumOf(k);
      for (const x of Object.keys(t)) t[x] += k[x];
    }
    return { day: w.name, callers, total: sumOf(t), hit: hitOf(t) };
  });
  const rows = SHOWN_CALLERS.map(([key, name]) => {
    const t = { cache_read: 0, cache_write: 0, input: 0, output: 0 };
    for (const w of rep.windows) { const k = kindsOf(w.rows[key]); for (const x of Object.keys(t)) t[x] += k[x]; }
    return { caller: name, tokens: t, total: sumOf(t), hit: hitOf(t) };
  }).filter((r) => r.caller !== 'other' || r.total > 0);
  const pct = shares(rows.map((r) => r.total));
  return { days, by_day, callers: rows.map((r, i) => ({ ...r, share: pct[i] })), total: rows.reduce((n, r) => n + r.total, 0) };
}

export const tokens = (n) => Math.round(n).toLocaleString('en-US');
export const usd = (n, places = 2) => `$${n.toFixed(places)}`;
const hit = (r) => { const all = r.uncached + r.w1h + r.w5m + r.read; return all ? `${((100 * r.read) / all).toFixed(1)}%` : '-'; };
const mixed = (r) => (r.ttls.has('5m') && r.ttls.has('1h') ? 'mixed TTL' : '');
export const span = (w) => `${localDay(new Date(w.from))}..${localDay(new Date(w.to - 1))}`;

// Columns padded to their widest cell, the first two left-aligned and the rest right-aligned.
export function table(head, rows) {
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (row) => `  ${row.map((c, i) => (i < 2 ? String(c).padEnd(width[i]) : String(c).padStart(width[i]))).join('  ')}`.trimEnd();
  return [line(head), ...rows.map(line)];
}

function notes(rep) {
  const unpriced = rep.windows.reduce((n, w) => n + Object.values(w.rows).reduce((m, r) => m + r.unpriced, 0), 0);
  return [`skipped ${rep.skipped} line(s) that are not JSON; ${rep.other} session(s) not attributed to a caller, counted as other`,
    ...(unpriced ? [`${unpriced} request(s) on a model with no price, left out of the dollars`] : [])];
}

const PRICES = Object.entries(MODEL_PRICES).map(([f, p]) => `${f} ${p.input}/${p.write1h}/${p.write5m}/${p.read}/${p.output}`).join(', ');
const HEAD = `dollars are API-equivalent at list prices per million tokens (input/1h write/5m write/read/output: ${PRICES}); hit ratio is cache reads over all input`;

// One window: a row per caller and a total.
export function windowText(rep) {
  const w = rep.windows[0];
  const total = emptyRow();
  for (const r of Object.values(w.rows)) {
    for (const k of ['requests', 'uncached', 'w1h', 'w5m', 'read', 'output', 'usd', 'writeUsd']) total[k] += r[k];
    for (const s of r.sessions) total.sessions.add(s);
    for (const t of r.ttls) total.ttls.add(t);
  }
  const cells = (name, r) => [name, r.sessions.size, r.requests, tokens(r.uncached), tokens(r.w1h), tokens(r.w5m), tokens(r.read), hit(r), usd(r.writeUsd), usd(r.usd), mixed(r)];
  const rows = [...CALLERS.map((c) => cells(c, w.rows[c])), cells('total', total)];
  return [`CACHE REPORT ${span(w)}: ${HEAD}`,
    ...table(['caller', 'sessions', 'requests', 'uncached', 'write 1h', 'write 5m', 'read', 'hit ratio', 'write $', '$', ''], rows),
    ...notes(rep).map((n) => `  (${n})`)].join('\n');
}

// Two windows: each caller's before and after, per request and per session, and the change in
// cache-write dollars per session.
export function compareText(rep) {
  const [before, after] = rep.windows;
  const per = (r, by, f) => (by ? f(by) : '-');
  const perReq = (r) => [r.sessions.size, r.requests, hit(r), ...['uncached', 'w1h', 'w5m', 'read'].map((k) => per(r, r.requests, (n) => tokens(r[k] / n))),
    per(r, r.requests, (n) => usd(r.writeUsd / n, 4)), per(r, r.requests, (n) => usd(r.usd / n, 4)), mixed(r)];
  const perSession = (r) => [...['uncached', 'w1h', 'w5m', 'read'].map((k) => per(r, r.sessions.size, (n) => tokens(r[k] / n))),
    per(r, r.sessions.size, (n) => usd(r.writeUsd / n, 4)), per(r, r.sessions.size, (n) => usd(r.usd / n, 4))];
  const change = (c) => {
    const [b, a] = [before.rows[c], after.rows[c]];
    if (!b.sessions.size || !a.sessions.size) return '-';
    const [x, y] = [b.writeUsd / b.sessions.size, a.writeUsd / a.sessions.size];
    const d = Math.round((y - x) * 1e4) / 1e4;
    return `${d < 0 ? '-' : '+'}${usd(Math.abs(d), 4)}${x ? ` (${d < 0 ? '' : '+'}${((100 * d) / x).toFixed(0)}%)` : ''}`;
  };
  const reqRows = CALLERS.flatMap((c) => [[c, 'before', ...perReq(before.rows[c])], ['', 'after', ...perReq(after.rows[c])]]);
  const sesRows = CALLERS.flatMap((c) => [[c, 'before', ...perSession(before.rows[c]), ''], ['', 'after', ...perSession(after.rows[c]), change(c)]]);
  return [`CACHE REPORT before ${span(before)}, after ${span(after)}: ${HEAD}`,
    'Per request',
    ...table(['caller', 'window', 'sessions', 'requests', 'hit ratio', 'uncached', 'write 1h', 'write 5m', 'read', 'write $', '$', ''], reqRows),
    'Per session',
    ...table(['caller', 'window', 'uncached', 'write 1h', 'write 5m', 'read', 'write $', '$', 'change in write $'], sesRows),
    ...notes(rep).map((n) => `  (${n})`)].join('\n');
}

// A local day, `YYYY-MM-DD`, as the epoch ms it starts at, or NaN; `after` days later for the start
// of a later day, by the calendar, so a clock-change day is its 23 or 25 hours.
const dayStart = (s, after = 0) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return NaN;
  const d = new Date(`${s}T00:00:00`);
  d.setDate(d.getDate() + after);
  return d.getTime();
};
// `<from>..<to>`, both days counted, as a window.
export function rangeWindow(name, s) {
  const [a, b] = String(s ?? '').split('..');
  const from = dayStart(a);
  const to = dayStart(b, 1);
  return Number.isFinite(from) && Number.isFinite(to) && to > from ? { name, from, to } : null;
}

// ---- CLI ---------------------------------------------------------------------------------------
const USAGE = `usage: cache-report.mjs --since <YYYY-MM-DD> [--until <YYYY-MM-DD>]\n       cache-report.mjs --before <from>..<to> --after <from>..<to>\n       cache-report.mjs --json [--days <1-${MAX_DAYS}>]`;
export function windowsFromArgs(argv, now = Date.now()) {
  const opt = (k) => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1] ?? ''; };
  if (opt('--before') !== undefined || opt('--after') !== undefined) {
    const ws = [rangeWindow('before', opt('--before')), rangeWindow('after', opt('--after'))];
    return ws.every(Boolean) ? ws : null;
  }
  if (opt('--since') === undefined) return null;
  const from = dayStart(opt('--since'));
  const to = opt('--until') === undefined ? now + 1 : dayStart(opt('--until'), 1);
  return Number.isFinite(from) && Number.isFinite(to) && to > from ? [{ name: 'window', from, to }] : null;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain && process.argv.includes('--json')) {
  const i = process.argv.indexOf('--days');
  const days = i < 0 ? 14 : Number(process.argv[i + 1]);
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) { console.error(USAGE); process.exit(2); }
  console.log(JSON.stringify(callerView({ days, index: indexFile() })));
} else if (isMain) {
  const windows = windowsFromArgs(process.argv.slice(2));
  if (!windows) { console.error(USAGE); process.exit(2); }
  const rep = cacheReport({ windows });
  console.log(windows.length === 2 ? compareText(rep) : windowText(rep));
}
