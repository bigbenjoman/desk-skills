// The merge-time conflict record, and the per-file budget it lowers.
//
// pass.mjs records one entry per conflicting file each time it meets a merge-time conflict: a ready
// PR the merge driver finds in conflict with its base, or a batch base whose sync from the default
// branch stops on one. The record is JSONL in the repo's own state folder, shared by every batch,
// since its window outlives any one batch. An entry is
//   { file, ticket, pr, head, source?, at }
// with `pr` null for a base sync, `head` the PR's head (or the base's commit) and `source` the
// default branch's commit a base sync merged, and `overlap: "imports"` on a file whose every conflict
// hunk holds only import lines (importOnly). The same conflict met again at the same commits on a
// later pass is not recorded twice. Git conflicts only where two edits overlap, so two tickets editing
// different hunks of one file merge cleanly and record nothing.
//
// Only ticket-PR conflicts on more than import lines count toward the budget: a base sync's entries
// and an import-only conflict are kept but lower nothing (fromBaseSync, onImportsOnly). A file with CONFLICTS_TO_LOWER conflicts within CONFLICT_WINDOW_MS runs one ticket fewer than its
// configured places (config §3b "Per-file collision budget"), and one more again after each window
// with none, never above its configured places nor below 1.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repoStateOf } from './desk-env.mjs';

export const CONFLICT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const CONFLICTS_TO_LOWER = 3;

export const conflictsPath = (state) => join(repoStateOf(state), 'conflicts.jsonl');

const validEntry = (e) => !!e && typeof e === 'object' && typeof e.file === 'string' && e.file !== ''
  && typeof e.at === 'string' && Number.isFinite(Date.parse(e.at));

// -> { entries, bad }. A missing record is an empty one. `bad` says why the record does not read:
// it could not be read, or a line is not an entry. `entries` still holds the lines that read, so a
// write does not repeat them, but the budget reads none of a record that is `bad`.
export function readConflicts(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? { entries: [], bad: null } : { entries: [], bad: `${file} could not be read (${e.code ?? e.message})` }; }
  const entries = [];
  let bad = null;
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let e = null;
    try { e = JSON.parse(line); } catch { /* not JSON */ }
    if (validEntry(e)) entries.push(e);
    else bad ??= `${file} line ${i + 1} is not a conflict entry`;
  });
  return { entries, bad };
}

// The overlap is part of the key, so a code conflict met at commits already recorded as import-only
// (the base moved, the head did not) is still recorded, and counts.
const entryKey = (e) => [e.ticket ?? '', e.pr ?? '', e.head ?? '', e.source ?? '', e.file, e.overlap ?? ''].join('\u0000');

// Appends one entry per file of `files` not already recorded for this ticket, PR and commits, those
// also in `imports` marked as conflicting on import lines only.
//   -> { recorded: [file], error: string | null }
export function recordConflicts(file, { files, imports = [], ticket, pr = null, head = null, source = null, at }) {
  const seen = new Set(readConflicts(file).entries.map(entryKey));
  const onImports = new Set(imports ?? []);
  const add = [...new Set(files ?? [])].filter(Boolean)
    .map((f) => ({ file: f, ticket, pr, head, ...(source ? { source } : {}), ...(onImports.has(f) ? { overlap: 'imports' } : {}), at }))
    .filter((e) => !seen.has(entryKey(e)));
  if (!add.length) return { recorded: [], error: null };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, add.map((e) => `${JSON.stringify(e)}\n`).join(''));
  } catch (e) { return { recorded: [], error: `${file} could not be written (${e.code ?? e.message})` }; }
  return { recorded: add.map((e) => e.file), error: null };
}

// How many places below its configured k a file runs, from its conflicts' times (ms) as of `now`.
// Each CONFLICTS_TO_LOWER conflicts within one window lower it by one, the conflicts that did so then
// counting no further; each window since its last conflict or last raise with none raises it by one.
// It is never lowered by more than k - 1, so the file keeps one place. A conflict dated after `now` is not read.
export function loweredBy(times, k, now) {
  const cap = Math.max(0, k - 1);
  let drop = 0, quietFrom = -Infinity, recent = [];
  const settle = (t) => { while (drop > 0 && t - quietFrom >= CONFLICT_WINDOW_MS) { drop -= 1; quietFrom += CONFLICT_WINDOW_MS; } };
  for (const at of times.filter((x) => x <= now).sort((a, b) => a - b)) {
    settle(at);
    recent = recent.filter((x) => at - x < CONFLICT_WINDOW_MS);
    recent.push(at);
    if (recent.length >= CONFLICTS_TO_LOWER) { drop = Math.min(cap, drop + 1); recent = []; }
    quietFrom = at;
  }
  settle(now);
  return drop;
}

// An entry a batch base's sync from the default branch recorded (its ticket `base-<branch>`, no PR).
// A stale base meets the same conflict again on every default-branch commit, so these say the base
// is out of sync, which its own report line says, and nothing about tickets colliding on the file.
const fromBaseSync = (e) => e.pr == null && typeof e.ticket === 'string' && e.ticket.startsWith('base-');

// A conflict on import lines only: either side's names can be kept with no product call, so the two
// tickets could have run together.
const onImportsOnly = (e) => e.overlap === 'imports';

// The record's ticket-PR conflicts by file: Map file -> [ms]. Base syncs and import-only conflicts
// lower no file's places.
export function conflictTimes(entries) {
  const by = new Map();
  for (const e of entries) {
    if (fromBaseSync(e) || onImportsOnly(e)) continue;
    if (!by.has(e.file)) by.set(e.file, []);
    by.get(e.file).push(Date.parse(e.at));
  }
  return by;
}

// The files batch base `key`'s sync (its entries' ticket) conflicted on at REPEAT_HEADS or more base heads
// within REPEAT_WINDOW_MS ending at `now`. A sync stuck on one conflict records it again at each
// default-branch commit, all at the one base head, so only a new base head is a new conflict.
//   -> [{ file, heads, last }], `heads` how many, `last` the latest entry's time, by file name
export const REPEAT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const REPEAT_HEADS = 2;
export function repeatBaseConflicts(entries, key, now) {
  const by = new Map();
  for (const e of entries ?? []) {
    const at = Date.parse(e.at);
    if (!fromBaseSync(e) || e.ticket !== key || !e.head || !(at <= now && now - at < REPEAT_WINDOW_MS)) continue;
    const f = by.get(e.file) ?? { heads: new Set(), last: e.at };
    f.heads.add(e.head);
    if (Date.parse(f.last) < at) f.last = e.at;
    by.set(e.file, f);
  }
  return [...by].filter(([, f]) => f.heads.size >= REPEAT_HEADS).sort(([a], [b]) => a.localeCompare(b))
    .map(([file, f]) => ({ file, heads: f.heads.size, last: f.last }));
}

// The conflicts on a file within the window ending at `now`.
export const recentCount = (times, now) => times.filter((x) => x <= now && now - x < CONFLICT_WINDOW_MS).length;

// Import lines, JavaScript and Python: a whole statement on one line, or the opening, names and closing
// of one spread over several.
const Q = `['"][^'"]+['"]`;
const JS_END = `\\s*;?\\s*(?:\\/\\/.*)?$`;
const PY_NAMES = String.raw`\w+(?:\s+as\s+\w+)?(?:\s*,\s*\w+(?:\s+as\s+\w+)?)*`;
const IMPORT_LINE = [
  new RegExp(`^\\s*import\\s+(?:type\\s+)?[^'"]*\\bfrom\\s*${Q}${JS_END}`),
  new RegExp(`^\\s*import\\s*${Q}${JS_END}`),
  new RegExp(`^\\s*export\\s+(?:type\\s+)?(?:\\*(?:\\s+as\\s+[\\w$]+)?|\\{[^}]*\\})\\s*from\\s*${Q}${JS_END}`),
  new RegExp(`^\\s*(?:const|let|var)\\s+[^=]+=\\s*require\\(\\s*${Q}\\s*\\)${JS_END}`),
  /^\s*import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*\s*(?:#.*)?$/,
  new RegExp(String.raw`^\s*from\s+[\w.]+\s+import\s+(?:\*|\(\s*${PY_NAMES}\s*,?\s*\)|${PY_NAMES})\s*(?:#.*)?$`),
];
const JS_OPEN = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{[^}]*$/;
const JS_NAME = /^\s*(?:type\s+)?[\w$]+(?:\s+as\s+[\w$]+)?\s*,?\s*(?:\/\/.*)?$/;
const JS_CLOSE = new RegExp(`^\\s*\\}\\s*from\\s*${Q}${JS_END}`);
const PY_OPEN = /^\s*from\s+[\w.]+\s+import\s*\(\s*(?:\w+(?:\s+as\s+\w+)?\s*,\s*)*(?:#.*)?$/;
const PY_NAME = /^\s*\w+(?:\s+as\s+\w+)?\s*,?\s*(?:#.*)?$/;
const PY_CLOSE = /^\s*(?:\w+(?:\s+as\s+\w+)?\s*,?\s*)?\)\s*(?:#.*)?$/;
const BLANK = /^\s*$/;
// One line read in `state` (null, or inside a multi-line 'js' or 'py' import) -> { ok, state }: ok when
// the line is an import line or blank.
function importStep(line, state) {
  if (state === 'js') {
    if (JS_CLOSE.test(line)) return { ok: true, state: null };
    return JS_NAME.test(line) || BLANK.test(line) ? { ok: true, state } : { ok: false, state: null };
  }
  if (state === 'py') {
    if (PY_CLOSE.test(line)) return { ok: true, state: null };
    return PY_NAME.test(line) || BLANK.test(line) ? { ok: true, state } : { ok: false, state: null };
  }
  if (BLANK.test(line) || IMPORT_LINE.some((re) => re.test(line))) return { ok: true, state: null };
  if (JS_OPEN.test(line)) return { ok: true, state: 'js' };
  if (PY_OPEN.test(line)) return { ok: true, state: 'py' };
  return { ok: false, state: null };
}

const OURS_MARK = /^<{7,}(?:\s|$)/;
const BASE_MARK = /^\|{7,}(?:\s|$)/;
const SPLIT_MARK = /^={7,}\s*$/;
const THEIRS_MARK = /^>{7,}(?:\s|$)/;
// Whether a file as git leaves it in conflict (its text with conflict markers, in the merge or diff3
// style) conflicts on import lines only: it has a conflict hunk, and every side of every hunk holds
// only import lines or blanks. A file with no hunk (a modify/delete conflict, a binary) is not. A
// multi-line block a hunk sits in must then close as an import does (`} from '…'`, or `)`), so the
// names of a local `export { … };` are not taken for imports.
export function importOnly(text) {
  let state = null, hunks = 0, hunk = null, inBlock = false;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!hunk) {
      if (OURS_MARK.test(line)) { hunks += 1; hunk = { from: state, side: { state, ok: true }, ours: undefined }; continue; }
      const r = importStep(line, state);
      if (inBlock && state && !r.ok) return false;
      state = r.state;
      if (!state) inBlock = false;
      continue;
    }
    const ends = THEIRS_MARK.test(line);
    if (ends || BASE_MARK.test(line) || SPLIT_MARK.test(line)) {
      if (!hunk.side.ok) return false;
      if (hunk.ours === undefined) hunk.ours = hunk.side.state;
      if (ends) { state = hunk.ours; inBlock = Boolean(state); hunk = null; } else hunk.side = { state: hunk.from, ok: true };
      continue;
    }
    const r = importStep(line, hunk.side.state);
    hunk.side = { state: r.state, ok: hunk.side.ok && r.ok };
  }
  return hunks > 0 && !hunk && !inBlock;
}
