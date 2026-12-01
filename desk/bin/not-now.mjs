#!/usr/bin/env node
// The "not now" register: one JSON line per item the person put off, in <state>/not-now.jsonl, with
// the inputs it depends on and a deadline. Putting an item off only hides it until that deadline (7 days
// from when it was put off, moved on by putting it off again); it never releases or changes the work it
// holds. An entry is keyed by its ticket, cause and subject: a park's cause is `park` and its subject the
// question, so two tickets parked on the same words are two entries. One whose inputs are unchanged is
// not asked again before its deadline (the digest lists it under "Put off"); one whose inputs changed,
// or whose deadline has passed, is asked, saying why.
//
//   not-now.mjs check <TICKET> "<question>" [--inputs '<json>']  exit 0: ask (prints why); 3: put off
//   not-now.mjs add <TICKET> "<question>" [--inputs '<json>']    record a "not now" answer
//   not-now.mjs clear <TICKET> "<question>"                      ask it again from now on
//   not-now.mjs list
//   not-now.mjs migrate [--dry-run] [--state <dir>]              move entries keyed by question text alone to the key above
//
// <json> is a flat object naming what the question depends on, e.g. {"ticket": "ABC-1", "pr-head":
// "3f2a…", "config:default-branch": "main", "conflict-files": ["a.ts", "b.ts"]}. A subject is matched by its text, with case, spacing
// and closing punctuation ignored. Each pass re-reads a put-off park's `pr-head` and `config:<id>`
// inputs (refreshInputs), so those bring the question back when they change.
// An unreadable register reads as empty, so the question is asked as it would be without one.
// It also holds sessions' claims on needs-you items (addClaim), which `list` leaves out.
import { readFileSync, appendFileSync, writeFileSync, renameSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, configValue, SAFE_ID } from './desk-env.mjs';
import { withDirLock } from './dir-lock.mjs';

export const notNowPath = (state = stateDir()) => join(state, 'not-now.jsonl');
// Held around every append and the migration's swap, so a line appended while a migration rewrites the
// register is never lost.
const locked = (dir, fn) => withDirLock(`${notNowPath(dir)}.lock`, fn);
const append = (dir, line) => locked(dir, () => appendFileSync(notNowPath(dir), `${JSON.stringify(line)}\n`));
// Where the register's text is kept as it was before its first migration.
export const legacyPath = (state = stateDir()) => join(state, 'not-now.legacy.json');
// An answer that puts the question off: "not now", "Not now.", "not now — after the launch".
export const NOT_NOW = /^\s*not now\b/i;
// How long a put-off hides its item.
export const DEFAULT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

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
// alone, with no deadline. Claims, cleared lines, migration records and the copies a migration keeps
// under the old key (`moved_to`) are not entries of that kind.
const isLegacy = (e) => !!e.key && !e.cleared && !e.claim && !e.migrated && !e.deadline && !e.moved_to;
// A migration record written before records carried a key, which an older reader refuses.
const keylessRecord = (e) => !!e.migrated && !e.key;
// A needs-you item was put off under the question `<ticket> <cause>`; anything else was a park.
const ITEM_QUESTION = /^(\S+) ([a-z][a-z0-9_-]*)$/;
function legacyParts(e) {
  const q = String(e.question ?? '').trim();
  const m = ITEM_QUESTION.exec(q);
  return m && (!e.ticket || m[1] === String(e.ticket)) ? { ticket: m[1], cause: m[2], subject: '' } : partsOf({ ticket: e.ticket, question: q });
}

// The register's entries in the current form, given its parsed lines in order: each legacy entry
// re-keyed by its ticket, cause and subject, its deadline the default after its recorded date (or after
// `at`, the migration's, where it recorded none). Ends with one line recording the migration.
// -> { lines, migrated }
// Older releases keep reading and writing the register while a new one rolls out, and know an entry only
// by its question's key. So each legacy line stays too, marked with the key it moved to: an older reader
// still finds the put-off, and this reader skips it. The record line has a key no entry has and reads as
// cleared, as an older reader refuses a line with no key; one written without a key gets one here.
export const migrationRecord = (at, entries) => ({ key: `migration:${at}`, cleared: at, migrated: at, entries, legacy: 'not-now.legacy.json' });
export function migrateLines(parsed, at = new Date().toISOString()) {
  const lines = [];
  let migrated = 0;
  for (const e of parsed) {
    if (isLegacy(e)) {
      const parts = legacyParts(e);
      const key = entryKey(parts);
      const from = Number.isFinite(Date.parse(e.at)) ? e.at : at;
      lines.push({ ...e, moved_to: key });
      lines.push({ ...e, key, ...parts, deadline: deadlineOf(from), migrated_from: e.key });
      migrated++;
    } else if (keylessRecord(e)) lines.push({ ...e, key: `migration:${e.migrated}`, cleared: e.migrated });
    else lines.push(e);
  }
  if (migrated) lines.push(migrationRecord(at, migrated));
  return { lines, migrated };
}

// Replaces the register with its migrated lines, keeping its old text in not-now.legacy.json. Under the
// register's lock, so no append lands between the check and the swap; left as it is when another writer
// added a line since it was read, and the next read migrates again. -> whether it was written.
function writeMigration(dir, text, old, lines) {
  const path = notNowPath(dir);
  const tmp = `${path}.migrate-${process.pid}`;
  return locked(dir, () => {
    if (readFileSync(path, 'utf8') !== text) return false;
    const legacy = legacyPath(dir);
    const was = old.filter(isLegacy);
    if (was.length && !existsSync(legacy)) writeFileSync(legacy, text);
    else if (was.length) appendFileSync(legacy, was.map((l) => `${JSON.stringify(l)}\n`).join(''));
    writeFileSync(tmp, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    renameSync(tmp, path);
    return true;
  });
}

// {ok: true, entries: Map(key -> entry), migrated, written, unreported} or {ok: false, why}. The last line for a key wins,
// and a cleared line removes it. A missing file is an empty register; a line that does not parse makes
// the whole file unreadable, since a lost entry would be guessed at rather than asked. A register still
// holding legacy entries is migrated on this read (migrateLines), and written back where `write` and the
// state folder allow; a reader that cannot write reads the migrated entries all the same.
export function readRegister(dir = stateDir(), { write = true, now = Date.now() } = {}) {
  const path = notNowPath(dir);
  if (!existsSync(path)) return { ok: true, entries: new Map(), migrated: 0, written: false, unreported: [] };
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { return { ok: false, why: `${path} could not be read (${e.code ?? e.message})` }; }
  let parsed = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let e;
    try { e = JSON.parse(lines[i]); } catch { return { ok: false, why: `${path} line ${i + 1} is not JSON` }; }
    if (!e?.key && !e?.migrated) return { ok: false, why: `${path} line ${i + 1} has no key` };
    parsed.push(e);
  }
  let migrated = 0, written = false, onDisk = parsed;
  if (parsed.some((e) => isLegacy(e) || keylessRecord(e))) {
    const m = migrateLines(parsed, new Date(now).toISOString());
    if (write) { try { written = writeMigration(dir, text, parsed, m.lines); } catch { /* read-only here: migrated in memory */ } }
    ({ migrated } = m);
    parsed = m.lines;
    if (written) onDisk = parsed;
  }
  // Migrations written to the file that no pass has reported yet (markMigrationReported), whoever wrote them.
  const reported = new Set(onDisk.filter((l) => l.migrated && l.reported).map((l) => l.migrated));
  const unreported = onDisk.filter((l) => l.migrated && !l.reported && !reported.has(l.migrated));
  // A cleared line under a question's old key, as an older release writes it, clears every entry that
  // key moved to as well.
  const entries = new Map();
  const movedTo = new Map();
  for (const e of parsed) {
    if (!e.key || e.moved_to) continue;
    if (e.cleared) {
      entries.delete(e.key);
      for (const k of movedTo.get(e.key) ?? []) entries.delete(k);
    } else entries.set(e.key, e);
    if (e.migrated_from && !e.cleared) movedTo.set(e.migrated_from, (movedTo.get(e.migrated_from) ?? new Set()).add(e.key));
  }
  return { ok: true, entries, migrated, written, unreported };
}
// Records that a pass reported the migration `rec` (a line readRegister's `unreported` gave).
export const markMigrationReported = (rec, dir = stateDir(), at = new Date().toISOString()) => append(dir, { ...rec, reported: at });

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

// The line a question asked again carries: who put it off and when, then what changed since.
export const changedLine = (entry, what) => `Changed since ${entry.by ?? 'it was'} put ${entry.by ? 'it ' : ''}off on ${day(entry.at)}: ${what.join('; ') || 'its inputs'}.`;
// The line one asked again at its deadline carries.
export const expiredLine = (entry) => `${entry.by ?? 'It was'} put ${entry.by ? 'it ' : ''}off${entry.at ? ` on ${day(entry.at)}` : ''} until ${day(entry.deadline)}, which has passed.`;

// The put-offs whose deadline has passed that no pass has said so of yet (resurfaced_at), oldest first.
export function expiredUnsurfaced(register, now = Date.now()) {
  if (!register?.ok) return [];
  return [...register.entries.values()].filter((e) => !e.claim && expired(e, now) && !e.resurfaced_at)
    .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
}
// Records that a pass said once that `entry` resurfaced at its deadline.
export const markResurfaced = (entry, dir = stateDir(), at = new Date().toISOString()) => addPutOff({ ...entry, resurfaced_at: at }, dir);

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

export function addPutOff(entry, dir = stateDir()) {
  mkdirSync(dir, { recursive: true });
  append(dir, entry);
  return entry;
}

// `of` is what lookup takes: a ticket, cause and subject, or a park's ticket and question.
export function clearPutOff(of, dir = stateDir(), at = new Date().toISOString()) {
  const key = entryKey(of);
  const reg = readRegister(dir);
  if (!reg.ok) return { ok: false, why: reg.why };
  if (!reg.entries.has(key)) return { ok: false, why: 'that question is not in the register' };
  append(dir, { key, cleared: at });
  return { ok: true, key };
}

// A session's claim on a needs-you item (a follow step it runs): an entry of its own key, `<item> claim`,
// which no question is asked under, so it never reads as put off. Done on the item clears it.
const claimQuestion = (item) => `${item} claim`;
export function addClaim({ item, session, ticket = null, at = new Date().toISOString() }, dir = stateDir()) {
  const question = claimQuestion(item);
  return addPutOff({ key: questionKey(question), question, ticket, at, claim: { item, session } }, dir);
}
// The item's claim, { item, session, at }, or null.
export function claimOf(register, item) {
  const e = register?.ok ? register.entries.get(questionKey(claimQuestion(item))) : null;
  return e?.claim ? { ...e.claim, at: e.at } : null;
}
export function clearClaim(item, dir = stateDir(), at = new Date().toISOString()) {
  const reg = readRegister(dir);
  if (!claimOf(reg, item)) return false;
  append(dir, { key: questionKey(claimQuestion(item)), cleared: at });
  return true;
}

// What a migration of `dir`'s register moves, or moved, and what it leaves: { ok, migrated, entries,
// expired, noTicket }. Every key holds one ticket, so `noTicket` is the count of keys that tell two
// tickets' put-offs apart by nothing but their words. `dry` reads it without writing anything back.
export function migrationCounts(dir = stateDir(), { dry = false, now = Date.now() } = {}) {
  const reg = readRegister(dir, { write: !dry, now });
  if (!reg.ok) return reg;
  const offs = [...reg.entries.values()].filter((e) => !e.claim);
  return { ok: true, migrated: reg.migrated, entries: offs.length, expired: offs.filter((e) => expired(e, now)).length, noTicket: offs.filter((e) => !e.ticket).length };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

// In a function, not at the top level: `add` imports needs-you.mjs, which imports this module, and
// that import waits forever on a module still evaluating a top-level await.
if (isMain) (async () => {
  const { EXIT, crashShowsPerson } = await import('./batch-state.mjs');
  crashShowsPerson();
  const args = process.argv.slice(2);
  const flag = (name, takes = true) => { const i = args.indexOf(name); if (i < 0) return null; const v = takes ? args[i + 1] : true; args.splice(i, takes ? 2 : 1); return v; };
  const rawInputs = flag('--inputs');
  const dry = flag('--dry-run', false);
  const dir = flag('--state') ?? undefined;
  const [cmd, ...rest] = args;
  const refuse = (why) => { console.error(why); process.exit(EXIT.SHOW_PERSON); };
  const usage = 'usage: not-now.mjs check <TICKET> "<question>" [--inputs \'<json>\'] | add <TICKET> "<question>" [--inputs \'<json>\'] | clear <TICKET> "<question>" | list | migrate [--dry-run] [--state <dir>]';
  const inputs = () => { const p = parseInputs(rawInputs); if (!p.ok) refuse(p.why); return p.inputs; };
  const ticketOf = (ticket) => { if (!SAFE_ID.test(ticket) || ticket.includes('..')) refuse(`'${ticket}' is not usable as a ticket id (letters, digits, . _ - only; no ..)`); return ticket; };
  if (cmd === 'check' && rest[0] && rest[1]) {
    const [ticket, ...q] = rest;
    const reg = readRegister(dir);
    if (!reg.ok) console.log(`register unreadable (${reg.why}): ask as usual`);
    const r = lookup(reg, { ticket: ticketOf(ticket), question: q.join(' '), inputs: inputs() });
    if (r.status === 'put_off') { console.log(`put off on ${day(r.entry.at)}${r.entry.by ? ` by ${r.entry.by}` : ''} until ${day(r.entry.deadline)}, inputs unchanged: do not ask`); process.exit(3); }
    if (r.status === 'dismissed') { console.log(`dropped on ${day(r.entry.at)}: do not ask`); process.exit(3); }
    console.log(r.status === 'changed' ? `ask, with this line: ${r.line}` : 'ask');
    process.exit(0);
  }
  if (cmd === 'add' && rest[0] && rest[1]) {
    const [ticket, ...q] = rest;
    ticketOf(ticket);
    let by = null;
    try { by = configValue('name') ?? null; } catch { /* outside a repo */ }
    const e = addPutOff(putOffEntry({ question: q.join(' '), ticket, inputs: inputs(), by }), dir);
    console.log(`put off until ${day(e.deadline)}: ${e.key} in ${notNowPath(dir)}`);
    // With the actions the ticket's needs-you item offers, where this is that item's question.
    try { (await import('./needs-you.mjs')).stampActions({ stateDir: dir ?? stateDir(), ticket, question: e.question }); }
    catch (err) { console.error(`put off, but without its actions, so a new one will not bring it back: ${err.message}`); }
    process.exit(0);
  }
  if (cmd === 'clear' && rest[0] && rest[1]) {
    const [ticket, ...q] = rest;
    const r = clearPutOff({ ticket: ticketOf(ticket), question: q.join(' ') }, dir);
    if (!r.ok) refuse(`not cleared: ${r.why}`);
    console.log(`cleared: ${r.key}; the question is asked again from now on`);
    process.exit(0);
  }
  if (cmd === 'list') {
    const reg = readRegister(dir);
    if (!reg.ok) refuse(`register unreadable: ${reg.why}`);
    for (const e of [...reg.entries.values()].filter((x) => !x.claim)) console.log(`${day(e.at)} ${e.ticket || '-'} ${e.question}  ${JSON.stringify(e.inputs)}${e.dismissed ? '  (dismissed)' : `  until ${day(e.deadline)}`}`);
    process.exit(0);
  }
  if (cmd === 'migrate') {
    const s = migrationCounts(dir, { dry: !!dry });
    if (!s.ok) refuse(`register unreadable: ${s.why}`);
    console.log(`${dry ? 'dry run: ' : ''}${s.migrated} legacy entr${s.migrated === 1 ? 'y' : 'ies'} ${dry ? 'would move' : 'moved'} to keys by ticket, cause and subject; ${s.entries} put off after, ${s.expired} past their deadline, ${s.noTicket} with no ticket`);
    process.exit(0);
  }
  refuse(usage);
})();
