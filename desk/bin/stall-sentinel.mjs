// The stall sentinel: a batch with work ready on every pass for §3b "Stall hours" and no spawn or merge
// in that time is stalled. The pass then writes one diagnosis naming each held ticket's hold and the
// config row behind it, relaxes the soft holds once for the highest ranked ticket a soft hold kept, and
// pushes the person once per rule where that does not move it within RELEASE_PASSES passes, or where
// every hold is hard. Every rule here is code: no model decides whether a hold applies.
//
// Soft holds, which a release relaxes: `priority` (§3b "Queue order: priority"), `collision` (§3b
// "Per-file collision budget") and `slots` while fewer workers run than the effective cap (the batch's
// local slot reservation, or a slot count that disagrees with the workers running). Every other hold is
// hard and is never relaxed: full worker slots, memory, the machine's shared cap, the usage limit, the
// test-lock queue (the line's `test_lock`, which held_by counts under slots), a person's archive, its
// worktree in use or its push waiting on the preview-build slots, and `other` (a red base, maintenance,
// a harm signal). An unmerged blocker and a park keep a ticket out of
// the pass's held tickets altogether. A new sweep's wait for its files is recorded as `collision` but has
// its own limit (§3b "Sweep: wait limit (hours)"), so a release picked for it does not start it.
//
//   stall-sentinel  off, shadow or on (§3b "Stall sentinel"): at shadow the pass logs the release it would
//                   make and starts nothing; off reads nothing. Unset is shadow
//   stall-hours     hours (§3b "Stall hours"); unset, or not a positive number, is 3
//
// The step runs as a pass writes its metrics line (pass-metrics.mjs), over the lines before it and that
// one. A release it records at `on` is taken by the next pass's spawn loop, once (takeRelease).
// State, <state>/stall-sentinel.json: { since, diagnosed_at, release: { key, reason, rule, at, mode,
// taken } | null, pushed: [rule] }, reset once a pass finds no stall, and kept while the whole of the
// metrics tail read is that stall. Log, <state>/stall-sentinel.jsonl:
// one line per diagnosis, release (would-release at shadow), release taken, and push.
import { existsSync, readFileSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_ROWS } from './config-schema.mjs';
import { parsedFile } from './parse-cache.mjs';
import { metricsPath } from './pass-metrics.mjs';
import { tailText } from './harvest.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { DEFAULT_MODE, revertFirstMode } from './revert-first.mjs';

// The row's mode: off, shadow or on, read as every off/shadow/on row is; unset is shadow.
export const stallMode = revertFirstMode;
export const DEFAULT_HOURS = 3;
// Passes after the one that made a release, with still no spawn or merge, before the person is pushed.
export const RELEASE_PASSES = 2;
export const FILE = 'stall-sentinel.json';
export const LOG = 'stall-sentinel.jsonl';
export const statePath = (state) => join(state, FILE);
export const logPath = (state) => join(state, LOG);

const first = (raw) => String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim();
export function stallHours(raw) {
  const n = Number(first(raw));
  return first(raw) !== '' && Number.isFinite(n) && n > 0 ? n : DEFAULT_HOURS;
}

// Each held_by reason's config row (an id in CONFIG_ROWS, or null where no row sets it) and whether a
// release may relax it. `slots` is soft only while the slot count disagrees (softHold below).
const REASONS = {
  priority: { id: 'queue-priority', soft: true },
  collision: { id: 'file-budget', soft: true },
  slots: { id: 'concurrency', soft: false },
  memory: { id: 'spawn-gate', soft: false },
  lock: { id: 'concurrency', soft: false },
  usage: { id: 'usage-pacing', soft: false },
  'test-lock': { id: null, soft: false, what: 'the test-lock queue (a suite-bound ticket waits while the box-wide test lock is full)' },
  archive: { id: null, soft: false, what: "the person archiving a cloud PR's session" },
  worktree: { id: null, soft: false, what: 'its worktree in use (uncommitted changes, unpushed commits or another process in it)' },
  'preview-build': { id: null, soft: false, what: "the preview-build slots (the machine's preview-build-slots)" },
  other: { id: null, soft: false, what: 'a hold on every spawn (a red base, maintenance, a harm signal)' },
};
export const rowOf = (reason) => {
  const r = REASONS[reason];
  if (!r) return `an unrecorded hold (${reason})`;
  const row = r.id ? CONFIG_ROWS[r.id] : null;
  return row ? `§${row.section} "${row.row}"` : r.what ?? r.id;
};

// Each held ticket's reason: held_by's, but `test-lock` for one the test-lock queue held.
export const reasonsOf = (line) => {
  const lock = new Set(Array.isArray(line?.test_lock) ? line.test_lock : []);
  return Object.entries(line?.held_by ?? {}).map(([key, reason]) => [key, reason === 'slots' && lock.has(key) ? 'test-lock' : reason]);
};

// The pass held a ticket on `slots` while fewer workers ran than the cap it ran under.
export const slotsDisagree = (line) => reasonsOf(line).some(([, r]) => r === 'slots')
  && Number.isFinite(Number(line?.cap?.effective)) && (Number(line?.running) || 0) < Number(line.cap.effective);
const softHold = (reason, line) => (reason === 'slots' ? slotsDisagree(line) : !!REASONS[reason]?.soft);
// What a release relaxes for a soft hold: for `slots`, only the batch's local slot reservation.
const bypassOf = (reason, row) => (reason === 'slots' ? `the batch's local slot reservation under ${row}` : row);

// A pass with work ready to start (eligible, or kept only by a hold), and no spawn or merge.
export const ready = (l) => (Number(l?.eligible) || 0) > 0 || Object.keys(l?.held_by ?? {}).length > 0;
const stalledLine = (l) => ready(l) && !(Number(l?.spawned) > 0) && !(Number(l?.merged) > 0);

// The run of stalled passes ending at the last line, oldest first: { since, lines }, or null where the
// last pass was not stalled. A line written before passes recorded `merged` reads as no merge.
export function stallRun(lines) {
  const run = [];
  for (let i = lines.length - 1; i >= 0 && stalledLine(lines[i]); i -= 1) run.unshift(lines[i]);
  return run.length ? { since: run[0].at, lines: run } : null;
}

const hoursSince = (since, now) => Math.round(((Date.parse(now) - Date.parse(since)) / 3_600_000) * 10) / 10;

// The diagnosis of the stall in `run`, from its last pass: each held ticket with its hold, the row
// behind it and whether it is soft, in held_by's order (the queue's, pass-metrics.mjs heldBy); whether
// the slot count disagrees; and its text.
export function diagnose(run, { now }) {
  const last = run.lines.at(-1);
  const holds = reasonsOf(last).map(([key, reason]) => ({ key, reason, row: rowOf(reason), soft: softHold(reason, last) }));
  const disagree = slotsDisagree(last);
  const h = hoursSince(run.since, now);
  const named = holds.map((x) => `${x.key} ${x.reason} (${x.row}${x.soft ? ', soft' : ''})`).join('; ');
  const text = `no spawn or merge for ${h} h (since ${run.since}) with work ready on every pass: ${named || `${last.eligible} eligible, no hold recorded`}`
    + (disagree ? `. The slot count disagrees: held on slots while ${last.running} of ${last.cap.effective} workers ran` : '');
  return { since: run.since, hours: h, holds, slots_disagree: disagree, text };
}

// The pass's step, from the state the last pass left and the metrics lines, this pass's last:
// -> { next, events, push, lines }. `push` is { key, text } for the pass's push, else null; `events` go
// to the log and `lines` to the pass's report.
export function sentinelStep(prev, lines, { now, hours = DEFAULT_HOURS, mode = DEFAULT_MODE, slug = '' } = {}) {
  const out = { next: prev ?? {}, events: [], push: null, lines: [] };
  if (mode === 'off') return out;
  const found = stallRun(lines);
  // A stall older than the tail read starts at its first line read: the stall the state holds goes on.
  const run = found && found.lines.length === lines.length && prev?.since && Date.parse(prev.since) < Date.parse(found.since)
    ? { ...found, since: prev.since } : found;
  if (!run || Date.parse(now) - Date.parse(run.since) < hours * 3_600_000) return { ...out, next: {} };
  const next = prev?.since === run.since ? { pushed: [], ...prev } : { since: run.since, pushed: [] };
  const d = diagnose(run, { now });
  const lead = `stall sentinel (${mode})`;
  if (!next.diagnosed_at) {
    next.diagnosed_at = now;
    out.events.push({ at: now, kind: 'diagnosis', mode, since: d.since, hours: d.hours, holds: d.holds, slots_disagree: d.slots_disagree });
    out.lines.push(`${lead}: ${d.text}`);
  }
  const softHolds = d.holds.filter((x) => x.soft);
  const hardHolds = d.holds.filter((x) => !x.soft);
  // Once per stall: the highest ranked ticket a soft hold kept.
  if (!next.release && softHolds.length) {
    const pick = softHolds[0];
    const rule = bypassOf(pick.reason, pick.row);
    next.release = { key: pick.key, reason: pick.reason, rule, at: now, mode, taken: false };
    out.events.push({ at: now, kind: mode === 'on' ? 'release' : 'would-release', mode, since: d.since, key: pick.key, reason: pick.reason, rule });
    out.lines.push(mode === 'on'
      ? `${lead}: ${pick.key} is released past ${rule} (${pick.reason}) for the next pass, once; its hard holds still apply`
      : `${lead}: would release ${pick.key} past ${rule} (${pick.reason}); nothing started`);
  }
  // The person, once per rule: after a release that has not moved it, or with only hard holds. A rule
  // already pushed in this stall is not pushed again, whatever other rules hold beside it.
  const after = next.release ? run.lines.filter((l) => Date.parse(l.at) > Date.parse(next.release.at)).length : 0;
  const spent = !!next.release && after >= RELEASE_PASSES;
  let rules = [], keys = [];
  if (spent) {
    // The rule relaxed, and any hard rule holding beside it, since the release did not get past those.
    rules = [...new Set([next.release.rule, ...hardHolds.map((x) => x.row).sort()])];
    keys = d.holds.map((x) => x.key);
  } else if (!softHolds.length && hardHolds.length) {
    rules = [...new Set(hardHolds.map((x) => x.row))].sort();
    keys = hardHolds.map((x) => x.key);
  }
  const fresh = rules.filter((r) => !next.pushed.includes(r));
  if (fresh.length) {
    const rule = rules.join(' and ');
    const released = spent ? `; ${next.release.mode === 'on' ? 'releasing' : 'a shadow release of'} ${next.release.key} did not move it in ${after} passes` : '';
    const text = `${slug ? `${slug}: ` : ''}no spawn or merge for ${d.hours} h, held by ${rule}: ${keys.join(', ') || 'no ticket named'}${released}`;
    out.push = { key: `stall:${slug}:${d.since}:${fresh.join(' and ')}`, text };
    next.pushed = [...next.pushed, ...fresh];
    out.events.push({ at: now, kind: 'push', mode, since: d.since, rule, keys, text });
    out.lines.push(`${lead}: pushed: ${text}`);
  }
  return { ...out, next };
}

// The release the last pass recorded for this one, at `on` and not yet taken: -> { key, rule, reason }
// or null. Taking it marks it taken, so the soft holds are relaxed on one pass only.
export function releaseOf(prev, mode) {
  const r = prev?.release;
  return mode === 'on' && r && r.mode === 'on' && !r.taken ? { key: r.key, rule: r.rule, reason: r.reason } : null;
}

// The metrics line in text `l`, or null for a blank or torn one, or a killed pass's (pass-metrics.mjs
// killedLine), which does not say what was ready or started.
function lineIn(l) {
  try { const e = JSON.parse(l); return e && typeof e === 'object' && e.at && !e.killed ? e : null; } catch { return null; }
}
// The metrics lines that can hold the current stall: the file's tail, a torn line skipped. Parsed again
// only once the file changes (parse-cache.mjs): read the list, never change it.
const TAIL_BYTES = 2 * 1024 * 1024;
export const recentLines = (state) => parsedFile('metrics tail', metricsPath(state), () => {
  let raw;
  try { raw = tailText(metricsPath(state), TAIL_BYTES); } catch { return []; }
  return raw.split('\n').map(lineIn).filter(Boolean);
});

// The run of metrics lines ending at the last one that `goes(line)` holds for, oldest first: recentLines
// read from its end and only as far back as the run goes, as most runs are a line or two of the 2 MB.
const RUN_BYTES = 64 * 1024;
export const lastRun = (state, name, goes) => parsedFile(`last run ${name}`, metricsPath(state), () => {
  for (const bytes of [RUN_BYTES, TAIL_BYTES]) {
    let raw, size;
    try { size = statSync(metricsPath(state)).size; raw = tailText(metricsPath(state), bytes, size); } catch { return []; }
    const run = [], lines = raw.split('\n');
    // A read that starts mid-file starts mid-line.
    if (size > bytes) lines.shift();
    let ended = false;
    for (let i = lines.length - 1; i >= 0 && !ended; i -= 1) {
      const e = lineIn(lines[i]);
      if (!e) continue;
      if (goes(e)) run.push(e); else ended = true;
    }
    if (ended || size <= bytes || bytes === TAIL_BYTES) return run.reverse();
  }
  return [];
});

export function readState(state) {
  try { return existsSync(statePath(state)) ? JSON.parse(readFileSync(statePath(state), 'utf8')) ?? {} : {}; } catch { return {}; }
}

// Writes the state and appends the events: -> null, or why it could not.
function record(state, next, events) {
  try {
    writeTextAtomic(statePath(state), `${JSON.stringify(next)}\n`);
    if (events.length) appendFileSync(logPath(state), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    return null;
  } catch (e) { return String(e?.message ?? e).split('\n')[0]; }
}

// At the start of a pass: the release to take this pass, recorded taken unless `dry`:
// -> { key, lines }, key null with none.
export function takeRelease(state, { now, mode, dry = false }) {
  const prev = readState(state);
  const r = releaseOf(prev, mode);
  if (!r) return { key: null, lines: [] };
  const line = `stall sentinel (on): ${r.key} starts past ${r.rule} (${r.reason}) on this pass if a slot and its hard holds allow`;
  if (dry) return { key: r.key, lines: [line] };
  const why = record(state, { ...prev, release: { ...prev.release, taken: true } }, [{ at: now, kind: 'release-taken', mode, since: prev.since, key: r.key, reason: r.reason, rule: r.rule }]);
  // Not recorded taken, it is not taken: a next pass would take it again.
  return why ? { key: null, lines: [`stall sentinel: ${r.key}'s release not taken, as it could not be recorded (${why})`] } : { key: r.key, lines: [line] };
}

// As the pass writes its metrics line `line`: the step over the lines before it and that one, recorded
// unless `dry`. -> the step's result.
export function runSentinel(state, line, { now, hours, mode, slug, dry = false }) {
  if (mode === 'off') return { push: null, lines: [] };
  const r = sentinelStep(readState(state), [...recentLines(state), line], { now, hours, mode, slug });
  if (dry) return r;
  const why = record(state, r.next, r.events);
  return why ? { ...r, lines: [...r.lines, `stall sentinel: not recorded (${why})`] } : r;
}
