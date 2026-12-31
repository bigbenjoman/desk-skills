#!/usr/bin/env node
// The "not now" register: one JSON line per item the person put off, in <state>/not-now.jsonl, with
// the inputs it depends on and a deadline. Putting an item off only hides it until that deadline (7 days
// from when it was put off, moved on by putting it off again); it never releases or changes the work it
// holds. An entry is keyed by its ticket, cause and subject: a park's cause is `park` and its subject the
// question, so two tickets parked on the same words are two entries. One whose inputs are unchanged is
// not asked again before its deadline (the digest lists it under "Put off"); one whose inputs changed,
// or whose deadline has passed, is asked, saying why. "not now 30d" (or 2w) sets a longer deadline.
// The register holds one line per entry: one put off again takes its date (`at`), inputs and deadline
// from the latest, and keeps the earliest date in `first_at` (mergeLines). `at` stays the latest because
// older releases compare it with a legacy line's date. The lines it replaced are kept in
// not-now.history.jsonl.
//
//   not-now.mjs check <TICKET> "<question>" [--inputs '<json>']  exit 0: ask (prints why); 3: put off
//   not-now.mjs add <TICKET> "<question>" [--inputs '<json>'] [--for 30d]  record a "not now" answer
//   not-now.mjs clear <TICKET> "<question>"                      ask it again from now on
//   not-now.mjs clear --key <key>                                 the same, for the entry the register keeps under <key>
//   not-now.mjs list
//   not-now.mjs migrate [--dry-run] [--state <dir>]              move entries keyed by question text alone to the key above,
//                                                                and merge duplicate lines, saying how many
//
// <json> is a flat object naming what the question depends on, e.g. {"ticket": "ABC-1", "pr-head":
// "3f2a…", "config:default-branch": "main", "conflict-files": ["a.ts", "b.ts"]}. A subject is matched by its text, with case, spacing
// and closing punctuation ignored. Each pass re-reads a put-off park's `pr-head` and `config:<id>`
// inputs (refreshInputs), so those bring the question back when they change.
// An unreadable register reads as empty, so the question is asked as it would be without one.
// It also holds sessions' claims on needs-you items (addClaim), which `list` leaves out.
import {
  SAFE_ID,
  configValue,
  stateDir,
} from './desk-env.mjs';
import {
  withDirLock,
  writeTextAtomic,
} from './dir-lock.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { parsedFile } from './parse-cache.mjs';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';

export const notNowPath = (state = stateDir()) => join(state, 'not-now.jsonl');
// Held around every append and rewrite this release makes. Releases from before the lock append without
// it, so what one appends to a file a rewrite has just replaced is taken back in first (takeLate).
const locked = (dir, fn) => withDirLock(`${notNowPath(dir)}.lock`, () => { takeLate(dir); return fn(); });
const linesText =(lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join('');
const append = (dir, line) => locked(dir, () => appendFileSync(notNowPath(dir), linesText([line])));
// Where the register's text is kept as it was before its first migration, and before its first merge of
// duplicate lines.
export const legacyPath = (state = stateDir()) => join(state, 'not-now.legacy.json');
export const unmergedPath = (state = stateDir()) => join(state, 'not-now.unmerged.jsonl');
// The lines later ones replaced, in the order they were replaced: registerLines reads them first.
export const historyPath = (state = stateDir()) => join(state, 'not-now.history.jsonl');
// The file the last rewrite replaced, still the one an older release that had it open appends to, and
// how many of its bytes the register already has.
const replacedPath = (dir) => join(dir, 'not-now.replaced.jsonl');
const takenPath = (dir) => join(dir, 'not-now.replaced.json');
// An answer that puts the question off: "not now", "Not now.", "not now — after the launch".
export const NOT_NOW = /^\s*not now\b/i;
// How long a put-off hides its item.
export const DEFAULT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// How long an answer puts its item off, where it names it: "not now 30d", "not now 2w", or a needs-you
// not-now's text "30d <owner>". -> { days, rest }: DEFAULT_DAYS where it names none, and the text after it.
const FOR = /^\s*(?:not now\b[\s,:;-]*)?(?:for\s+)?(\d{1,3})\s*(d|days?|w|weeks?)(?![A-Za-z0-9])[\s,:;-]*/i;
export function putOffFor(text) {
  const s = String(text ?? '');
  const m = FOR.exec(s);
  // Capped at 999 days, so the "not now <n>d" a needs-you answer forwards reads back the same.
  const n = m ? Math.min(999, Number(m[1]) * (/^w/i.test(m[2]) ? 7 : 1)) : 0;
  return n > 0 ? { days: n, rest: s.slice(m[0].length) } : { days: DEFAULT_DAYS, rest: s };
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
const normal = (q) => String(q).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s?.!:;,]+$/, '');
// A question's text as one id, case, spacing and closing punctuation aside. Not an entry's key.
export const questionKey = (question) => sha(normal(question)).slice(0, 12);
const stable = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
export const inputsHash = (inputs) => sha(stable(inputs ?? {})).slice(0, 16);

// What an entry is keyed by: its ticket, its cause and its subject. Given no cause it is a park, whose
// subject is its question.
export function partsOf({ ticket = null, cause = null, subject = null, question = '' }) {
  return { ticket: String(ticket ?? ''), cause: cause || 'park', subject: String(subject ?? question ?? '').trim() };
}
export const entryKey = (of) => { const p = partsOf(of); return sha(`${p.ticket}\0${p.cause}\0${normal(p.subject)}`).slice(0, 16); };
export const deadlineOf = (at, days = DEFAULT_DAYS) => new Date(Date.parse(at) + days * DAY_MS).toISOString();
// Whether a put-off's deadline has passed. A dismissed entry has none: it waits on its inputs alone.
export const expired = (entry, now = Date.now()) => !entry?.dismissed && !!entry?.deadline && Date.parse(entry.deadline) <= now;

// {ok, inputs} or {ok: false, why}: a flat object of strings, numbers or booleans, or lists of them,
// each kept as text (a list joined with ", ", in its order). Nothing is {}.
const plain = (v) => ['string', 'number', 'boolean'].includes(typeof v);
export function parseInputs(raw) {
  if (raw == null || String(raw).trim() === '') return { ok: true, inputs: {} };
  let o;
  try { o = JSON.parse(String(raw)); } catch { return { ok: false, why: 'inputs are not JSON' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, why: 'inputs must be a JSON object' };
  const bad = Object.entries(o).filter(([, v]) => !plain(v) && !(Array.isArray(v) && v.every(plain))).map(([k]) => k);
  if (bad.length) return { ok: false, why: `inputs must be plain values or lists of them, not ${bad.join(', ')}` };
  return { ok: true, inputs: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.map(String).join(', ') : String(v)])) };
}

// `actions`, where given, are the actions the item offered when it was put off: not part of its
// inputs, so a pass or the digest still reads the question as put off, but one it gains brings it back
// in desk-needs-you.
// The deadline is `days` after `at`: putting the same ticket, cause and subject off again keeps its key
// and moves its deadline.
export function putOffEntry({ question, ticket, cause = null, subject = null, inputs = {}, by = null, at = new Date().toISOString(), days = DEFAULT_DAYS, actions = null }) {
  const parts = partsOf({ ticket, cause, subject, question });
  return { key: entryKey(parts), ...parts, question: String(question).trim(), at, deadline: deadlineOf(at, days), by, inputs, hash: inputsHash(inputs), ...(actions ? { actions } : {}) };
}

// An entry from before entries were keyed by ticket, cause and subject: keyed by its question text
// alone, with no deadline. Claims, cleared lines and migration records are not entries of that kind,
// nor is a line an earlier build of this release rewrote in place, marked `moved_to` its new key.
const isLegacy = (e) => !!e.key && !e.cleared && !e.claim && !e.migrated && !e.deadline && !e.moved_to;
// Which legacy line an entry came from: the old key and the date the line recorded, which a migrated
// entry keeps as its own `at`.
const legacyId = (key, at) => `${key}\0${at ?? ''}`;
// A needs-you item was put off under the question `<ticket> <cause>`; anything else was a park.
const ITEM_QUESTION = /^(\S+) ([a-z][a-z0-9_-]*)$/;
function legacyParts(e) {
  const q = String(e.question ?? '').trim();
  const m = ITEM_QUESTION.exec(q);
  return m && (!e.ticket || m[1] === String(e.ticket)) ? { ticket: m[1], cause: m[2], subject: '' } : partsOf({ ticket: e.ticket, question: q });
}

const when = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : -Infinity; };
// When an entry was first put off; its `at` is when it last was.
const firstPutOff = (e) => e.first_at ?? e.at;

// An older release clears a put-off under its question's old key, which lifts every entry migrated from a
// legacy line before that clear, wherever the migration appended the entry. legacyLines gives each legacy
// line's place, migratedAt the place an entry (itself at `i`) counts from, and liftedByOld whether the
// last clear of its old key (`clears`: key -> place) comes after that.
function legacyLines(lines) {
  const at = new Map();
  lines.forEach((e, i) => { const id = legacyId(e.key, e.at); if (e.key && (isLegacy(e) || e.moved_to) && !at.has(id)) at.set(id, i); });
  return at;
}
const migratedAt = (e, i, legacy) => legacy.get(legacyId(e.migrated_from, e.at)) ?? i;
const isOldClear = (e) => !!e.key && !!e.cleared && !e.by_key;
const liftedByOld = (e, from, clears) => !!e.migrated_from && (clears.get(e.migrated_from) ?? -1) > from;

// `lines` with one line per entry (or per claim), all or just the one keyed `only`: { kept, superseded,
// merged }. An entry's last line stands where it is, with the earliest date of the put-offs it follows
// as `first_at` where that is not its own. A clear between two put-offs, an older release's included
// (liftedByOld), starts the date again, and so does dropping the item (`dismissed`). A claim has its latest date alone: it lapses by it.
// `superseded` are the lines left out, clears before a later put-off included, and `merged` counts the
// duplicates among them. Legacy lines are no entries, so each stays where an older reader finds it.
function mergeLines(lines, only = null) {
  const isEntry = (e) => !!e.key && !e.cleared && !e.migrated && !e.moved_to && !isLegacy(e);
  const last = new Map();
  lines.forEach((e, i) => { if (isEntry(e) && (only == null || e.key === only)) last.set(e.key, i); });
  const runs = new Map();
  const legacy = legacyLines(lines), oldClears = new Map();
  const kept = [], superseded = [];
  let merged = 0;
  lines.forEach((e, i) => {
    if (isOldClear(e)) oldClears.set(e.key, i);
    const end = last.get(e.key);
    if (end === undefined || i > end || !(e.cleared || isEntry(e))) { kept.push(e); return; }
    if (e.cleared) { runs.delete(e.key); superseded.push(e); return; }
    const was = runs.get(e.key), own = firstPutOff(e);
    const earlier = was && !e.claim && !liftedByOld(was.e, was.from, oldClears) && !was.e.dismissed === !e.dismissed && Number.isFinite(when(was.first)) && when(was.first) < when(own);
    const first = earlier ? was.first : own;
    runs.set(e.key, { e, first, from: migratedAt(e, i, legacy) });
    if (i < end) { superseded.push(e); merged++; } else kept.push(first === own ? e : { ...e, first_at: first });
  });
  return { kept, superseded, merged };
}

// The migration's record line. It has a key no entry has and reads as cleared, as an older reader
// refuses a line with no key and would otherwise hold it as an entry. `merged`, where any were, is how
// many duplicate lines the same run merged.
const migrationRecord = (at, entries, merged) => ({ key: `migration:${at}`, cleared: at, migrated: at, entries, ...(entries ? { legacy: 'not-now.legacy.json' } : {}), ...(merged ? { merged, unmerged: 'not-now.unmerged.jsonl' } : {}) });

// The entries migrating the register's parsed lines adds. Each legacy put-off not cleared
// since (an older release keyed every ticket's park on the same words by one entry, so each line still
// puts its own ticket off) that no line has migrated yet becomes an entry
// re-keyed by its ticket, cause and subject, keeping its `at`, with a deadline the default after it (or
// after `at`, the migration's, where it recorded none) and `migrated_from` its old key.
// Each legacy line stays where an older reader, which knows an entry only by its question's key, finds
// it, and an older release's later put-off is migrated by the next read that sees it.
// A legacy line no newer than what this release already holds under its new key (a put-off, renewal or
// lift, by its `at` or `cleared`) is left: that line has superseded it, wherever in the file it sits, and
// a copy appended after it would otherwise win as the last line for the key.
// A clear this release wrote under an old key for one entry (`by_key`) leaves every other ticket's legacy
// line under that key alone: one an older release appended before it is still migrated.
export function pendingMigration(parsed, at = new Date().toISOString()) {
  const lastClear = new Map();
  const done = new Set();
  const newest = new Map();
  parsed.forEach((e, i) => {
    if (e.cleared && e.key) lastClear.set(e.by_key ? `${e.key}\0${e.by_key}` : e.key, i);
    if (e.migrated_from) done.add(legacyId(e.migrated_from, e.at));
    if (e.key && !e.claim && !e.migrated && !e.by_key && !e.moved_to && !isLegacy(e)) {
      const t = when(e.cleared ?? e.at);
      if (t > (newest.get(e.key) ?? -Infinity)) newest.set(e.key, t);
    }
  });
  const add = [];
  for (const [i, e] of parsed.entries()) {
    if (!isLegacy(e) || (lastClear.get(e.key) ?? -1) > i || done.has(legacyId(e.key, e.at))) continue;
    const parts = legacyParts(e);
    const key = entryKey(parts);
    if ((lastClear.get(`${e.key}\0${key}`) ?? -1) > i) continue;
    if (newest.has(key) && when(e.at) <= newest.get(key)) continue;
    const from = Number.isFinite(Date.parse(e.at)) ? e.at : at;
    add.push({ ...e, key, ...parts, deadline: deadlineOf(from), migrated_from: e.key });
  }
  return add;
}

// The register's lines from its text: {ok, parsed} or {ok: false, why}. A line that does not parse, or
// has no key (bar a migration record from an earlier build of this release), makes it unreadable.
function parseRegister(text, path) {
  const parsed = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let e;
    try { e = JSON.parse(lines[i]); } catch { return { ok: false, why: `${path} line ${i + 1} is not JSON` }; }
    if (!e?.key && !e?.migrated) return { ok: false, why: `${path} line ${i + 1} has no key` };
    parsed.push(e);
  }
  return { ok: true, parsed };
}

// Replaces the register, read as `text`, with `kept`, once `superseded` is in the history. Called with its
// lock held. The file replaced stays linked at replacedPath, so a line an older release, which takes no
// lock, appends to it after that read is still there for takeLate: here, or at a later read or write.
function rewrite(dir, text, kept, superseded) {
  appendFileSync(historyPath(dir), linesText(superseded));
  rmSync(replacedPath(dir), { force: true });
  linkSync(notNowPath(dir), replacedPath(dir));
  writeTextAtomic(takenPath(dir), JSON.stringify({ bytes: Buffer.byteLength(text) }));
  writeTextAtomic(notNowPath(dir), linesText(kept));
  takeLate(dir);
}

// The bytes of the replaced file the register does not have: { from, size }, or null for none. Until the
// rewrite's rename both names are one file, which holds nothing the register lacks.
function lateBytes(dir) {
  try {
    const old = statSync(replacedPath(dir));
    if (old.ino === statSync(notNowPath(dir), { throwIfNoEntry: false })?.ino) return null;
    const from = JSON.parse(readFileSync(takenPath(dir), 'utf8')).bytes;
    return old.size > from ? { from, size: old.size } : null;
  } catch { return null; }
}
// Appends to the register the whole lines the replaced file has gained. Called with the lock held. The
// register has them before they are recorded as taken, so a crash between the two repeats a line rather
// than losing one.
function takeLate(dir) {
  const late = lateBytes(dir);
  if (!late) return;
  const tail = readFileSync(replacedPath(dir)).subarray(late.from);
  const whole = tail.subarray(0, tail.lastIndexOf('\n') + 1);
  if (!whole.length) return;
  if (whole.toString('utf8').trim()) appendFileSync(notNowPath(dir), whole);
  writeTextAtomic(takenPath(dir), JSON.stringify({ bytes: late.from + whole.length }));
}

// Writes `entry` as its key's one line, called with the register's lock held. -> the line written. A
// register that does not parse is only appended to, so nothing in it is lost.
function putLine(dir, entry) {
  const path = notNowPath(dir);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const p = parseRegister(text, path);
  const m = p.ok ? mergeLines([...p.parsed, entry], entry.key) : null;
  if (m?.superseded.length) rewrite(dir, text, m.kept, m.superseded);
  else appendFileSync(path, linesText([entry]));
  return m?.kept.at(-1) ?? entry;
}

// Writes the migration of what the register holds now, its duplicate lines merged, under its lock, so
// two readers of this release never both migrate the same line. The register's text before its first
// migration is kept in not-now.legacy.json, and before its first merge in not-now.unmerged.jsonl.
// -> how many entries it migrated and duplicate lines it merged: { migrated, merged }.
function writeMigration(dir, at) {
  const path = notNowPath(dir);
  return locked(dir, () => {
    const text = readFileSync(path, 'utf8');
    const p = parseRegister(text, path);
    if (!p.ok) return { migrated: 0, merged: 0 };
    const add = pendingMigration(p.parsed, at);
    const { kept, superseded, merged } = mergeLines([...p.parsed, ...add]);
    if (!add.length && !merged) return { migrated: 0, merged: 0 };
    const record = migrationRecord(at, add.length, merged);
    if (add.length && !existsSync(legacyPath(dir))) writeFileSync(legacyPath(dir), text);
    if (merged) {
      if (!existsSync(unmergedPath(dir))) writeFileSync(unmergedPath(dir), text);
      rewrite(dir, text, [...kept, record], superseded);
    } else appendFileSync(path, linesText([...add, record]));
    return { migrated: add.length, merged };
  });
}

// {ok: true, entries: Map(key -> entry), migrated, merged, written, unreported} or {ok: false, why}. The last line for a key wins,
// and a cleared line removes it. A missing file is an empty register; a line that does not parse makes
// the whole file unreadable, since a lost entry would be guessed at rather than asked. A register still
// holding legacy put-offs or duplicate lines is migrated on this read (pendingMigration, mergeLines), in the file where `write`
// and the state folder allow; a reader that cannot write reads the migrated entries all the same.
export function readRegister(dir = stateDir(), { write = true, now = Date.now() } = {}) {
  const path = notNowPath(dir);
  if (!existsSync(path)) return { ok: true, entries: new Map(), migrated: 0, merged: 0, written: false, unreported: [] };
  // The file's lines are parsed once while it is unchanged (parse-cache.mjs), shared with every reader in
  // the process: each read takes its own shallow copies, so no caller can change another's lines.
  const read = () => {
    let p;
    try { p = parsedFile('not-now register', path, () => parseRegister(readFileSync(path, 'utf8'), path)); } catch (e) { return { ok: false, why: `${path} could not be read (${e.code ?? e.message})` }; }
    return p.ok ? { ok: true, parsed: p.parsed.map((l) => ({ ...l })) } : p;
  };
  // What an older release appended to the file a rewrite replaced is taken in before the read.
  if (write && lateBytes(dir)) try { locked(dir, () => {}); } catch { /* read-only here, or the lock is held: a later read takes it */ }
  const first = read();
  if (!first.ok) return first;
  let parsed = first.parsed;
  const at = new Date(now).toISOString();
  let pending = pendingMigration(parsed, at);
  let { merged } = mergeLines([...parsed, ...pending]);
  let migrated = 0, written = false;
  if ((pending.length || merged) && write) {
    try {
      const wrote = writeMigration(dir, at);
      written = wrote.migrated + wrote.merged > 0;
      if (written) ({ migrated, merged } = wrote);
      const again = read();
      if (again.ok) { parsed = again.parsed; pending = pendingMigration(parsed, at); }
    } catch { /* read-only here, or the lock is held: migrated in memory below */ }
  }
  // Migrations written to the file that no pass has reported yet (markMigrationReported), whoever wrote them.
  const reported = new Set(parsed.filter((l) => l.migrated && l.reported).map((l) => l.migrated));
  const unreported = parsed.filter((l) => l.migrated && !l.reported && !reported.has(l.migrated));
  if (pending.length) {
    if (!written) migrated = pending.length;
    parsed = [...parsed, ...pending];
  }
  return { ok: true, entries: entriesOf(parsed), migrated, merged, written, unreported };
}

// The merges of duplicate lines the register records, whoever made them: [{ at, merged }]. None where it
// cannot be read.
export function registerMerges(dir = stateDir()) {
  const path = notNowPath(dir);
  let p = { ok: false };
  try { p = parseRegister(readFileSync(path, 'utf8'), path); } catch { /* none kept */ }
  // Reporting a merge repeats its line (markMigrationReported).
  return p.ok ? [...new Map(p.parsed.filter((l) => l.migrated && l.merged).map((l) => [l.migrated, { at: l.migrated, merged: l.merged }])).values()] : [];
}

// The entries the register's lines leave, in order: the last line for a key wins, dated as mergeLines
// dates it, and a cleared line removes it. Legacy lines are read through the entries migrated from them.
// A cleared line an older release writes under a question's old key clears what liftedByOld says. One this
// release writes beside its own clear (`by_key`) is there for older readers only, so it clears nothing
// more here.
function entriesOf(lines) {
  const parsed = mergeLines(lines).kept;
  const legacy = legacyLines(parsed);
  const oldClears = new Map(parsed.flatMap((e, i) => (isOldClear(e) ? [[e.key, i]] : [])));
  const entries = new Map();
  const from = new Map();
  parsed.forEach((e, i) => {
    if (!e.key || e.moved_to || isLegacy(e)) return;
    if (e.cleared) { entries.delete(e.key); return; }
    entries.set(e.key, e);
    from.set(e.key, migratedAt(e, i, legacy));
  });
  for (const [k, e] of entries) if (liftedByOld(e, from.get(k), oldClears)) entries.delete(k);
  return entries;
}

// Every line written to the register in `dir`, those since replaced (its history) first, so each key's
// lines are in the order they were written: {ok, lines} or {ok: false, why}. Read-only. The register is
// read before its history: a line replaced between the two reads is then in both, never in neither.
export function registerLines(dir = stateDir()) {
  const path = notNowPath(dir);
  if (!existsSync(path)) return { ok: true, lines: [] };
  try { const p = parseRegister(readFileSync(path, 'utf8'), path); return p.ok ? { ok: true, lines: [...jsonlRows(historyPath(dir)), ...p.parsed] } : p; } catch (e) { return { ok: false, why: `${path} could not be read (${e.code ?? e.message})` }; }
}
// When a register line was written: the last time it records.
export const lineAt = (e) => when(e.resurfaced_at ?? e.reported ?? e.cleared ?? e.migrated ?? e.at);
// The entries the register's `lines` left as it stood at `cutoff` (ms): only the lines written by then,
// migrated as a reader then would have, so a closed window reads the same after later passes have
// shown, cleared or renewed what it held.
export function entriesAsOf(lines, cutoff) {
  const then = lines.filter((e) => lineAt(e) <= cutoff);
  return entriesOf([...then, ...pendingMigration(then, new Date(cutoff).toISOString())]);
}
// Records that a pass reported the migration `rec` (a line readRegister's `unreported` gave). A record
// written without a key by an earlier build of this release is given one here, as an older reader
// refuses a line with none.
export const markMigrationReported = (rec, dir = stateDir(), at = new Date().toISOString()) =>
  append(dir, { ...rec, key: rec.key ?? `migration:${rec.migrated}`, cleared: rec.cleared ?? rec.migrated, reported: at });

const day = (iso) => String(iso ?? '').slice(0, 10);

// What changed between the inputs recorded when it was put off and the ones it has now.
export function changes(was = {}, now = {}) {
  const out = [];
  for (const k of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) {
    if (!(k in now)) out.push(`${k} ${was[k]} → (gone)`);
    else if (!(k in was)) out.push(`${k} (new) → ${now[k]}`);
    else if (was[k] !== now[k]) out.push(`${k} ${was[k]} → ${now[k]}`);
  }
  return out;
}

// What the register says of an item, given its ticket, cause and subject (a park's: its ticket and
// question) and its inputs now: {status: 'ask'} for one nobody put off, {status: 'put_off', entry}
// when its inputs are unchanged and its deadline not reached, or {status: 'changed', entry, line}
// naming what changed since, or, with `expired: true`, that its deadline has passed. A dismissed entry
// (a put-off item the person dropped) is {status: 'dismissed', entry} while its inputs are unchanged, so
// the item is not asked again until it changes, and a new occurrence under the same key is.
export function lookup(register, of, now = Date.now()) {
  const entry = register?.ok ? register.entries.get(entryKey(of)) : null;
  if (!entry) return { status: 'ask' };
  if (expired(entry, now)) return { status: 'changed', expired: true, entry, line: expiredLine(entry) };
  if (entry.hash === inputsHash(of.inputs ?? {})) return { status: entry.dismissed ? 'dismissed' : 'put_off', entry };
  return { status: 'changed', entry, line: changedLine(entry, changes(entry.inputs, of.inputs ?? {})) };
}

// The entry putting needs-you ask `a` (asks.mjs) off at `now`, or null. An ask is put off under `ask:<id>`
// (needs-you.mjs putOffKey) with the words it had then, so one reworded since is asked again.
export function askPutOff(register, a, now = Date.now()) {
  const e = register?.ok ? register.entries.get(entryKey({ ticket: `ask:${a.id}`, cause: 'ask', subject: '' })) : null;
  return e?.deadline && !e.dismissed && !expired(e, now) && String(e.inputs?.need ?? '').includes(a.text) ? e : null;
}

// The line a question asked again carries: who put it off and when, then what changed since.
export const changedLine = (entry, what) => `Changed since ${entry.by ?? 'it was'} put ${entry.by ? 'it ' : ''}off on ${day(entry.at)}: ${what.join('; ') || 'its inputs'}.`;
// The line one asked again at its deadline carries.
export const expiredLine = (entry) => `${entry.by ?? 'It was'} put ${entry.by ? 'it ' : ''}off${entry.at ? ` on ${day(entry.at)}` : ''} until ${day(entry.deadline)}, which has passed.`;
// Whole days from `at` to `now` (ms), NaN where `at` is not a date.
export const daysSince = (at, now = Date.now()) => Math.floor((now - Date.parse(at)) / DAY_MS);
// The line a pass says once when a put-off resurfaces: expiredLine, then its age since it was first put
// off and how many tickets wait behind what it hid (`held`).
export function resurfacedLine(entry, held, now = Date.now()) {
  const days = daysSince(firstPutOff(entry), now);
  const age = Number.isFinite(days) && days >= 0 ? `${days} day${days === 1 ? '' : 's'} old` : 'of unknown age';
  return `${expiredLine(entry)} It is ${age} and holds ${held === 1 ? '1 ticket' : `${held} tickets`}.`;
}

// The put-offs whose deadline has passed that no pass has said so of yet (resurfaced_at), oldest first.
export function expiredUnsurfaced(register, now = Date.now()) {
  if (!register?.ok) return [];
  return [...register.entries.values()].filter((e) => !e.claim && expired(e, now) && !e.resurfaced_at)
    .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
}
// Records that a pass said once that `entry` resurfaced at its deadline. Read again under the register's
// lock, so a put-off made since the pass read `entry` (a new deadline) or another pass's record is never
// overwritten by this copy. -> the line it wrote, or null where the entry has moved on.
export function markResurfaced(entry, dir = stateDir(), at = new Date().toISOString()) {
  mkdirSync(dir, { recursive: true });
  return locked(dir, () => {
    const reg = readRegister(dir, { write: false });
    const cur = reg.ok ? reg.entries.get(entry.key) : null;
    if (!cur || cur.resurfaced_at || cur.at !== entry.at || cur.deadline !== entry.deadline) return null;
    return putLine(dir, { ...cur, resurfaced_at: at });
  });
}

// The inputs a pass can read again for itself: `config:<row id>` through read.config(id), and
// `pr-head` through read.prHead(). A reader that answers null leaves the input as it was; any other
// input is compared only when a session asks the question again.
export function refreshInputs(inputs = {}, read) {
  const out = { ...inputs };
  for (const k of Object.keys(out)) {
    const v = k === 'pr-head' ? read.prHead() : k.startsWith('config:') ? read.config(k.slice(7)) : null;
    if (v != null && v !== '') out[k] = String(v);
  }
  return out;
}

// Puts `entry` off, replacing the line its key has (mergeLines). A legacy put-off is migrated first, so
// its date is kept too. -> the entry as the register now holds it.
export function addPutOff(entry, dir = stateDir()) {
  mkdirSync(dir, { recursive: true });
  readRegister(dir);
  return locked(dir, () => putLine(dir, entry));
}

// `of` is what lookup takes: a ticket, cause and subject, or a park's ticket and question.
// The old question keys an older release may still hold the put-off `key` under: the `migrated_from` of
// any line under the key, and the key of every legacy line that maps to it, so a put-off renewed since its
// migration (a line with no `migrated_from`) still has its old key.
function oldKeysOf(parsed, key) {
  const out = new Set();
  for (const e of parsed) {
    if (e.key === key && e.migrated_from) out.add(e.migrated_from);
    if (e.key && (isLegacy(e) || e.moved_to) && entryKey(legacyParts(e)) === key) out.add(e.key);
  }
  return [...out];
}

// `of` is what lookup takes: a ticket, cause and subject, or a park's ticket and question; or { key },
// the entry's own key.
// A put-off an older release may hold under a question's old key (oldKeysOf) is cleared under each such
// key too, in the same write, so an older release, which finds the put-off by that key, asks it again as
// well. Each of those lines names the key it was written for (`by_key`), so this release clears nothing
// else with it: another ticket's put-off migrated from the same question stays put off here, though an
// older release, keying by the words alone, asks both again.
export function clearPutOff(of, dir = stateDir(), at = new Date().toISOString()) {
  const key = of.key ?? entryKey(of);
  const reg = readRegister(dir);
  if (!reg.ok) return { ok: false, why: reg.why };
  if (!reg.entries.get(key)) return { ok: false, why: 'that question is not in the register' };
  locked(dir, () => {
    const p = parseRegister(readFileSync(notNowPath(dir), 'utf8'), notNowPath(dir));
    const old = p.ok ? oldKeysOf(p.parsed, key) : [];
    const lines = [{ key, cleared: at }, ...old.map((k) => ({ key: k, cleared: at, by_key: key }))];
    appendFileSync(notNowPath(dir), linesText(lines));
  });
  return { ok: true, key };
}

// A session's claim on a needs-you item (a follow step it runs): an entry of its own key, `<item> claim`,
// which no question is asked under, so it never reads as put off. Done on the item clears it.
const claimQuestion = (item) => `${item} claim`;
export function addClaim({ item, session = null, person = null, ticket = null, at = new Date().toISOString() }, dir = stateDir()) {
  const question = claimQuestion(item);
  return addPutOff({ key: questionKey(question), question, ticket, at, claim: person ? { item, person } : { item, session } }, dir);
}
const claimEntry = (register, item) => {
  const e = register?.ok ? register.entries.get(questionKey(claimQuestion(item))) : null;
  return e?.claim ? { ...e.claim, at: e.at } : null;
};
// The item's claim, { item, session, at } (or { item, person, at } for a person's), or null: one that
// lapsed (lapseClaim) is none.
export function claimOf(register, item) {
  const c = claimEntry(register, item);
  return c && !c.lapsed ? c : null;
}
// The item's claim that lapsed unrun, as claimOf gives one with `lapsed`, when it did, or null. A new
// claim on the item, or done, ends it.
export function lapsedClaimOf(register, item) {
  const c = claimEntry(register, item);
  return c?.lapsed ? c : null;
}
// Every claim in the register, each as claimOf gives it.
export const claimsIn = (register) => (register?.ok ? [...register.entries.values()].filter((e) => e.claim && !e.claim.lapsed).map((e) => ({ ...e.claim, at: e.at })) : []);
export function clearClaim(item, dir = stateDir(), at = new Date().toISOString()) {
  const reg = readRegister(dir);
  if (!claimEntry(reg, item)) return false;
  append(dir, { key: questionKey(claimQuestion(item)), cleared: at });
  return true;
}
const lapsedAt = (e, at) => ({ ...e, claim: { ...e.claim, lapsed: at } });
// `register` as it would read once claim `c` had lapsed at `at`, for a dry run, which records nothing.
export function withLapse(register, c, at) {
  const key = questionKey(claimQuestion(c.item));
  return { ...register, entries: new Map(register.entries).set(key, lapsedAt(register.entries.get(key), at)) };
}
// Records that claim `c` (as claimsIn gives it) lapsed unrun. Read again under the register's lock, so an
// item claimed again or recorded done since `c` was read is left as it is. -> whether it was recorded.
export function lapseClaim(c, dir = stateDir(), at = new Date().toISOString()) {
  return locked(dir, () => {
    const reg = readRegister(dir, { write: false });
    const cur = reg.ok ? reg.entries.get(questionKey(claimQuestion(c.item))) : null;
    if (!cur?.claim || cur.claim.lapsed || cur.at !== c.at || cur.claim.session !== c.session || cur.claim.person !== c.person) return false;
    putLine(dir, lapsedAt(cur, at));
    return true;
  });
}

// What a migration of `dir`'s register moves and merges, or did, and what it leaves: { ok, migrated,
// merged, entries, expired, noTicket }. Every key holds one ticket, so `noTicket` is the count of keys that tell two
// tickets' put-offs apart by nothing but their words. `dry` reads it without writing anything back.
export function migrationCounts(dir = stateDir(), { dry = false, now = Date.now() } = {}) {
  const reg = readRegister(dir, { write: !dry, now });
  if (!reg.ok) return reg;
  const offs = [...reg.entries.values()].filter((e) => !e.claim);
  return { ok: true, migrated: reg.migrated, merged: reg.merged, entries: offs.length, expired: offs.filter((e) => expired(e, now)).length, noTicket: offs.filter((e) => !e.ticket).length };
}

const wantsTicket = (rest, { refuse, usage }) => { if (!rest[0] || !rest[1]) refuse(usage); };
// What each subcommand runs, given its arguments and the CLI's own: its flags, `refuse`, `usage`, and the
// readers of its --inputs and its ticket.
export const SUBCOMMANDS = {
  check(rest, cli) {
    wantsTicket(rest, cli);
    const { dir, inputs, ticketOf } = cli;
    const [ticket, ...q] = rest;
    const reg = readRegister(dir);
    if (!reg.ok) console.log(`register unreadable (${reg.why}): ask as usual`);
    const r = lookup(reg, { ticket: ticketOf(ticket), question: q.join(' '), inputs: inputs() });
    if (r.status === 'put_off') { console.log(`put off on ${day(r.entry.at)}${r.entry.by ? ` by ${r.entry.by}` : ''} until ${day(r.entry.deadline)}, inputs unchanged: do not ask`); process.exit(3); }
    if (r.status === 'dismissed') { console.log(`dropped on ${day(r.entry.at)}: do not ask`); process.exit(3); }
    console.log(r.status === 'changed' ? `ask, with this line: ${r.line}` : 'ask');
  },
  async add(rest, cli) {
    wantsTicket(rest, cli);
    const { dir, rawFor, inputs, ticketOf, refuse } = cli;
    const [ticket, ...q] = rest;
    ticketOf(ticket);
    const len = putOffFor(rawFor ?? '');
    if (rawFor != null && len.rest.trim()) refuse(`--for '${rawFor}' is not a length: give days or weeks, as 30d or 2w`);
    let by = null;
    try { by = configValue('name') ?? null; } catch { /* outside a repo */ }
    const e = addPutOff(putOffEntry({ question: q.join(' '), ticket, inputs: inputs(), by, days: len.days }), dir);
    console.log(`put off until ${day(e.deadline)}: ${e.key} in ${notNowPath(dir)}`);
    // With the actions the ticket's needs-you item offers, where this is that item's question.
    try { (await import('./needs-you.mjs')).stampActions({ stateDir: dir ?? stateDir(), ticket, question: e.question }); }
    catch (err) { console.error(`put off, but without its actions, so a new one will not bring it back: ${err.message}`); }
  },
  clear(rest, cli) {
    const { dir, byKey, ticketOf, refuse, usage } = cli;
    if (!byKey) wantsTicket(rest, cli);
    else if (rest.length) refuse(usage);
    const [ticket, ...q] = rest;
    const r = clearPutOff(byKey ? { key: byKey } : { ticket: ticketOf(ticket), question: q.join(' ') }, dir);
    if (!r.ok) refuse(`not cleared: ${r.why}`);
    console.log(`cleared: ${r.key}; the question is asked again from now on`);
  },
  list(rest, { dir, refuse }) {
    const reg = readRegister(dir);
    if (!reg.ok) refuse(`register unreadable: ${reg.why}`);
    for (const e of [...reg.entries.values()].filter((x) => !x.claim)) console.log(`${day(e.at)} ${e.ticket || '-'} ${e.question}  ${JSON.stringify(e.inputs)}${e.dismissed ? '  (dismissed)' : `  until ${day(e.deadline)}`}`);
  },
  migrate(rest, { dir, dry, refuse }) {
    const s = migrationCounts(dir, { dry: !!dry });
    if (!s.ok) refuse(`register unreadable: ${s.why}`);
    console.log(`${dry ? 'dry run: ' : ''}${s.migrated} legacy entr${s.migrated === 1 ? 'y' : 'ies'} ${dry ? 'would move' : 'moved'} to keys by ticket, cause and subject; ${s.merged} duplicate line${s.merged === 1 ? '' : 's'} ${dry ? 'would be merged' : 'merged'}; ${s.entries} put off after, ${s.expired} past their deadline, ${s.noTicket} with no ticket`);
  },
};

// In a function, not at the top level: `add` imports needs-you.mjs, which imports this module, and
// that import waits forever on a module still evaluating a top-level await.
if (isMain(import.meta.url, process.argv[1])) (async () => {
  const { EXIT, crashShowsPerson } = await import('./batch-state.mjs');
  crashShowsPerson();
  const args = process.argv.slice(2);
  const flag = (name, takes = true) => { const i = args.indexOf(name); if (i < 0) return null; const v = takes ? args[i + 1] : true; args.splice(i, takes ? 2 : 1); return v; };
  const rawInputs = flag('--inputs');
  const rawFor = flag('--for');
  const dry = flag('--dry-run', false);
  const dir = flag('--state') ?? undefined;
  const byKey = flag('--key');
  const [cmd, ...rest] = args;
  const refuse = (why) => { console.error(why); process.exit(EXIT.SHOW_PERSON); };
  const usage = 'usage: not-now.mjs check <TICKET> "<question>" [--inputs \'<json>\'] | add <TICKET> "<question>" [--inputs \'<json>\'] [--for 30d] | clear <TICKET> "<question>" | clear --key <key> | list | migrate [--dry-run] [--state <dir>]';
  const inputs = () => { const p = parseInputs(rawInputs); if (!p.ok) refuse(p.why); return p.inputs; };
  const ticketOf = (ticket) => { if (!SAFE_ID.test(ticket) || ticket.includes('..')) refuse(`'${ticket}' is not usable as a ticket id (letters, digits, . _ - only; no ..)`); return ticket; };
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) refuse(usage);
  await SUBCOMMANDS[cmd](rest, { dir, dry, byKey, rawFor, inputs, ticketOf, refuse, usage });
  process.exit(0);
})();
