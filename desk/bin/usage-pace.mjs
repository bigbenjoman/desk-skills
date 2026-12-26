// Weekly usage pacing: a pass holds new spawns while the 7-day usage window is ahead of an even pace.
// One weekly allowance runs every repo's workers, so a factory left unpaced runs out mid-week. Pace is
// the share of the 7-day window gone since its last reset; spawns hold while utilisation is above pace
// plus config §3b "Usage pacing headroom (points)" (unset: 5, or `off`). Running workers carry on.
//
// The figures come from the `rate_limit_event` lines Claude Code writes to every worker's stream-json
// log (tests/fixtures/usage-limit-allowed.json): `rate_limit_info.unifiedWindows.seven_day` holds
// `utilization` (0–1) and `resetsAt` (epoch seconds). The window resets at `resetsAt`, read rather
// than assumed. A session writes one at its start and seldom another, so a reading is about as old
// as the newest worker start; the probe call (usage-probe.mjs) fills the gaps.
import {
  archivedStates,
  namedBatches,
} from './batches.mjs';
import { remember } from './build-memo.mjs';
import { logLoginDir } from './claude-logins.mjs';
import { logListing } from './log-listings.mjs';
import * as E from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import {
  markedLines,
  tailBytes,
} from './marked-lines.mjs';
import { usageDir } from './usage-files.mjs';
import { resetText } from './usage-limit.mjs';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import {
  basename,
  dirname,
  join,
  resolve,
} from 'node:path';

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Only a log written to in this long counts: an older event says little about usage now.
export const RECENT_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_HEADROOM = 5;
const ROW = () => E.CONFIG_ROWS['usage-pacing'].row;
export const EVENT = '{"type":"rate_limit_event"';

// The §3b row: a number of percentage points (unset is the default), or `off`. Anything else is
// refused rather than read as off, so a typo never silently removes the guard.
//   -> { off: true } | { headroom } | { bad: <why> }
export function pacingSetting(raw = E.configValue('usage-pacing')) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === '') return { headroom: DEFAULT_HEADROOM };
  if (v === 'off') return { off: true };
  if (/^\d+(\.\d+)?$/.test(v)) return { headroom: Number(v) };
  return { bad: `config §3b "${ROW()}" is "${raw}" — want a number of percentage points, or \`off\`` };
}

// Both windows in one log's text: each top-level rate_limit_event as { five_hour, seven_day, named },
// each window { utilization, resetsAt } or null when the event lacks it or cannot be read, and `named`
// the windows its unifiedWindows lists, which are all the windows its subscription has. The same text
// inside a tool call or its result is not this worker's usage.
export const WINDOWS = ['five_hour', 'seven_day'];
// `monthly` is the long window a subscription with a monthly limit carries in place of `seven_day`.
export const WINDOW_LABELS = { five_hour: '5h', seven_day: '7d', monthly: 'Mth' };
// A window's use at `now`, in percent: one whose reset has passed reads 0 without a new reading.
export function windowUse(w, now) {
  const reset = w.resetsAt * 1000 <= now;
  return { reset, pct: reset ? 0 : Math.round(w.utilization * 100) };
}
// The window a reading has full at `now`, before it resets, the one lifting last where both are; at
// `pct`, a window at that share or more of its limit counts as full:
//   -> { type, resetsAt (epoch seconds), pct: its use in percent } | null. The pass's fallback switch
//   and desk-q's limits share it.
export function fullWindow(reading, now, pct = 100) {
  const full = WINDOWS.filter((k) => !reading?.none?.includes(k) && reading?.[k]?.utilization * 100 >= pct - 1e-9 && reading[k].resetsAt * 1000 > now);
  if (!full.length) return null;
  const k = full.reduce((a, b) => (reading[b].resetsAt > reading[a].resetsAt ? b : a));
  return { type: k, resetsAt: reading[k].resetsAt, pct: Math.round(reading[k].utilization * 100) };
}
// Every other window unifiedWindows lists (a model's own, the overage one, a key never seen before) is
// kept under its own key in `others`, read the same way, and named in `named` too.
const windowOf = (w) => (Number.isFinite(w?.utilization) && Number.isFinite(w?.resetsAt) && w.resetsAt > 0 ? { utilization: w.utilization, resetsAt: w.resetsAt } : null);
export function windowEvents(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.startsWith(EVENT)) continue;
    let u = null;
    try { u = JSON.parse(line)?.rate_limit_info?.unifiedWindows; } catch { continue; }
    const e = Object.fromEntries(WINDOWS.map((k) => [k, windowOf(u?.[k])]));
    const keys = u && typeof u === 'object' && !Array.isArray(u) ? Object.keys(u).filter((k) => u[k] != null) : [];
    e.named = [...WINDOWS.filter((k) => keys.includes(k)), ...keys.filter((k) => !WINDOWS.includes(k))];
    e.others = Object.fromEntries(keys.filter((k) => !WINDOWS.includes(k)).map((k) => [k, windowOf(u[k])]).filter(([, w]) => w));
    if (e.five_hour || e.seven_day || Object.keys(e.others).length) out.push(e);
  }
  return out;
}

// Every batch's autopilot state directory: this batch's own (an override can move it) and each repo's
// under ~/.desk-autopilot with its named batches beside it, since one allowance runs them all. With
// `archived`, the folders of batches since archived too.
export function stateDirs({ self = E.stateDir(), root = join(E.HOME, '.desk-autopilot'), archived = false } = {}) {
  const dirs = [self];
  for (const d of existsSync(root) ? readdirSync(root) : []) {
    dirs.push(join(root, d), ...namedBatches(join(root, d)).map((b) => join(root, d, E.BATCHES_DIR, b)), ...(archived ? archivedStates(join(root, d)) : []));
  }
  return [...new Set(dirs.map((d) => resolve(d)))];
}

// Where desk-q's usage probe (usage-probe.mjs) keeps its output (usage-files.mjs). It is read here as
// well, because the probe runs only while no worker does, which is when it alone holds the subscription in use.
export { usageDir };
export const probeLog = (dir = usageDir()) => join(dir, 'probe.log');

// The default login's newest 7-day reading across its worker logs written in the last RECENT_MS and
// the probe's output, or null.
export const newestUsage = ({ dirs = stateDirs(), files = [probeLog()], now = Date.now() } = {}) => newestReading({ dirs, files, now }).seven_day;

// One login's newest reading of each window, across its worker logs written in the last `recent` ms,
// plus any `files` named (that login's usage probe output). No login named is the default login, and
// a worker log is its worker's login's (claude-logins.mjs), so one login's reading never stands for
// another's. Events carry no time of their own, so the newest is the
// last event holding that window in the most recently written file. Never the latest `resetsAt`:
// after a switch of subscription, the one left behind can reset later. `at` is when the newest file
// holding a chosen event was last written, or null with no reading. A window the newest event's
// unifiedWindows leaves out is in `none`, its subscription having no such window, and is null rather
// than an older event's reading; one it lists but cannot be read comes from the newest event that has it.
// Every other window is chosen the same way and kept under its own key in `others`, present only when
// some window is there, so a reading of the two windows alone is what it always was.
// A window read from an older file than `at` has its own time in `older`, present only where one is.
//   -> { five_hour, seven_day, at, none: [window], others?: { [window]: { utilization, resetsAt } }, older?: { [window]: ms } }
export function newestReading({ dirs = stateDirs(), files = [], login = null, now = Date.now(), recent = RECENT_MS } = {}) {
  const best = { five_hour: null, seven_day: null }, from = {}, others = {}, othersFrom = {};
  // An event of other windows alone never decides the 5-hour and 7-day ones: `newest` is the newest
  // with either, as before; `latest` the newest of any, for the others.
  let newest = null, newestAt = -Infinity, latest = null, latestAt = -Infinity;
  const mine = login?.configDir ?? null;
  const paths = files.flatMap((path) => { try { return [{ path, st: statSync(path) }]; } catch { return []; } });
  for (const dir of dirs) paths.push(...logsIn(dir, now, recent));
  for (const { path, dir, name, st } of paths) {
    if (!st.isFile() || now - st.mtimeMs > recent) continue;
    if (dir && logLoginDir(dir, name) !== mine) continue;
    for (const e of eventsOf(path, st)) {
      if ((e.five_hour || e.seven_day) && st.mtimeMs >= newestAt) { newest = e; newestAt = st.mtimeMs; }
      if (st.mtimeMs >= latestAt) { latest = e; latestAt = st.mtimeMs; }
      for (const k of WINDOWS) {
        const w = e[k];
        if (w && (from[k] === undefined || st.mtimeMs >= from[k])) {
          best[k] = w;
          from[k] = st.mtimeMs;
        }
      }
      for (const [k, w] of Object.entries(e.others ?? {})) {
        if (othersFrom[k] === undefined || st.mtimeMs >= othersFrom[k]) { others[k] = w; othersFrom[k] = st.mtimeMs; }
      }
    }
  }
  keptFor = Math.max(keptFor, recent);
  for (const [p, r] of parsed) if (now - r.mtimeMs > keptFor) parsed.delete(p);
  saveDiskCache(now);
  const none = newest ? WINDOWS.filter((k) => !newest.named.includes(k)) : [];
  for (const k of none) { best[k] = null; delete from[k]; }
  for (const k of Object.keys(others)) if (!latest.named.includes(k)) { delete others[k]; delete othersFrom[k]; }
  const times = Object.entries({ ...from, ...othersFrom });
  const at = times.length ? Math.max(...times.map(([, ms]) => ms)) : null;
  const older = times.filter(([, ms]) => ms < at);
  return { ...best, at, none, ...(Object.keys(others).length ? { others } : {}), ...(older.length ? { older: Object.fromEntries(older) } : {}) };
}
// Each login shares the build's recent logs, without walking the old records again.
export const logsIn = (dir, now, recent = RECENT_MS) => remember(['usage logs', dir, recent], () =>
  (logListing(join(dir, 'logs'), { now, recent }) ?? []).filter(({ st }) => now - st.mtimeMs <= recent)
    .map((log) => ({ ...log, dir, name: basename(log.path) })));

// A log's events, kept while its size, modified time and inode hold: an open desk-q rereads every two
// seconds, and every pass is a new process that reads every repo's recent logs, gzipped rounds whole.
// So a gzipped round's are kept on disk too (eventsCachePath), and a pass gunzips only a round no
// earlier read has: gunzipping the rounds again is most of a pass's own CPU.
// A log not written within the longest `recent` any read asked for is dropped (newestReading).
const parsed = new Map();
let keptFor = 0;
export const eventsCachePath = (dir = usageDir()) => join(dir, 'log-events.json');
let disk = null, diskPath = null, diskDirty = false;
function diskCache() {
  const p = eventsCachePath();
  if (diskPath !== p) {
    diskPath = p; diskDirty = false; disk = {};
    try { const j = JSON.parse(readFileSync(p, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) disk = j; } catch { /* none yet, or unreadable: start empty */ }
  }
  return disk;
}
const sameFile = (had, st) => had && had.size === st.size && had.mtimeMs === st.mtimeMs && had.ino === st.ino && Array.isArray(had.events);
function eventsOf(path, st) {
  const had = parsed.get(path);
  if (sameFile(had, st)) return had.events;
  // Only a gzipped round goes on disk: it is written once, whole, and never again in place, while a
  // live log or a probe's output can be rewritten at the same size within the same millisecond.
  const onDisk = path.endsWith('.gz');
  const kept = onDisk ? diskCache()[path] : undefined;
  const text = sameFile(kept, st) ? null : tail(path, st.size);
  // A log that could not be read is no reading this time, and is kept nowhere, so the next read tries it again.
  if (text === undefined) return [];
  const events = sameFile(kept, st) ? kept.events : windowEvents(text);
  const rec = { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, events };
  parsed.set(path, rec);
  if (onDisk && !sameFile(kept, st)) { disk[path] = rec; diskDirty = true; }
  return events;
}
// Writes what this read parsed, dropping logs not written to in a week (no read looks that far back)
// and logs gone. Atomic, so two readers at once each leave a whole file; one's entries may be lost,
// which only costs a parse. A cache that cannot be written is left as it was, and none is written where
// the usage directory does not exist: under ~/.desk-autopilot it would read as a repo's (stateDirs).
function saveDiskCache(now) {
  if (!diskDirty) return;
  diskDirty = false;
  const keep = Object.fromEntries(Object.entries(disk).filter(([p, r]) => now - r?.mtimeMs <= WEEK_MS && existsSync(p)));
  disk = keep;
  if (!existsSync(dirname(diskPath))) return;
  try { writeJsonAtomic(diskPath, keep); } catch { /* read again next time */ }
}

// A log's last TAIL_BYTES, from its first whole line, or the whole log when that holds no event: a
// session writes one at its start and seldom after, so the tail holds the newest only when a session
// started late in the log; otherwise the whole log is scanned for its events a chunk at a time, never
// held whole (marked-lines.mjs). A pass reads every repo's recent logs. A round moved aside is gzipped, so
// it has no tail to read and is scanned the same way as it inflates: inflated whole, each round costs
// three times its size in memory an opening desk-q frees and still holds. Undefined when it cannot be read.
const TAIL_BYTES = 1024 * 1024;
function tail(path, size) {
  let fd;
  try {
    if (size > TAIL_BYTES && !path.endsWith('.gz')) {
      fd = openSync(path, 'r');
      const t = tailBytes(fd, size, TAIL_BYTES);
      try {
        // Decoded only where it holds an event: a live log's tail seldom does, and is read every refresh.
        const from = t.bytes.indexOf(10) + 1;
        if (t.bytes.indexOf(EVENT, from) !== -1) return t.bytes.toString('utf8', from);
      } finally { t.done(); }
    }
    return markedLines(path, EVENT).join('\n');
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

// The share of the 7-day window gone at `now`, in percent (0–100).
export function paceAt(resetsAt, now) {
  const gone = WEEK_MS - (resetsAt * 1000 - now);
  return Math.min(100, Math.max(0, (gone / WEEK_MS) * 100));
}

// The pass's decision and its report line.
//   -> { hold: bool, bad: <why> | null, line }
export function usagePace({ setting = pacingSetting(), usage = undefined, now = Date.now() } = {}) {
  if (setting.bad) return { hold: true, bad: setting.bad, line: `usage: ${setting.bad} — holding spawns` };
  const u = usage === undefined ? newestUsage({ now }) : usage;
  // A reading whose window has already reset says nothing about the new window.
  const known = u && u.resetsAt * 1000 > now;
  if (setting.off) {
    const fig = known ? `7-day ${Math.round(u.utilization * 100)}%, pace ${Math.round(paceAt(u.resetsAt, now))}%, ` : '';
    return { hold: false, bad: null, line: `usage: ${fig}pacing off (config §3b "${ROW()}")` };
  }
  if (!u) return { hold: false, bad: null, line: 'usage: no recent data' };
  if (!known) return { hold: false, bad: null, line: `usage: no recent data (the newest reading's 7-day window reset at ${resetText(u.resetsAt)})` };
  // To a tenth of a point: 0.55 * 100 is 55.00000000000001, which would hold at exactly pace + headroom.
  const used = Math.round(u.utilization * 1000) / 10;
  const pace = paceAt(u.resetsAt, now);
  const fig = `7-day ${Math.round(used)}%, pace ${Math.round(pace)}%`;
  if (used > pace + setting.headroom) return { hold: true, bad: null, line: `usage: ${fig} + ${setting.headroom}: holding spawns` };
  return { hold: false, bad: null, line: `usage: ${fig}` };
}
