// suite: not-now register (put-off questions, keyed by ticket, cause and subject, matched on their inputs until a deadline)
// layer: L2
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRegister, lookup, putOffEntry, addPutOff, clearPutOff, parseInputs, refreshInputs, notNowPath, legacyPath, questionKey, entryKey, inputsHash, NOT_NOW, addClaim, claimOf, clearClaim, expiredUnsurfaced, markResurfaced, markMigrationReported, migrationCounts } from '../desk/bin/not-now.mjs';
import { scratch } from './scratch.mjs';
import { readRegisterBeforeDs1110 } from './fixtures/not-now-read-register-before-ds-1110.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const dir = scratch('desk-not-now-');
const Q = 'Rotate the production database password?';
const inputs = { ticket: 'V-7', 'pr-head': 'a1b2' };
// Entries below that are not about deadlines are put off for ten years, so the run's date never reaches one.
const LONG = 3650;
const V7 = { ticket: 'V-7', question: Q };

t('a missing register is an empty one', readRegister(dir).entries.size, 0);
t('nothing put off is asked', lookup(readRegister(dir), { ...V7, inputs }).status, 'ask');
t('"not now" reads as putting it off', NOT_NOW.test('Not now — after the launch'), true);
t('"now" does not', NOT_NOW.test('now, please'), false);

// AC5: the register holds the question, the date and the inputs.
addPutOff(putOffEntry({ question: Q, ticket: 'V-7', inputs, by: 'Ben', at: '2026-10-21T09:00:00.000Z', days: LONG }), dir);
const e = JSON.parse(readFileSync(notNowPath(dir), 'utf8').trim());
t('AC5 the entry holds the question, date, inputs and their hash', `${e.question} | ${e.at} | ${JSON.stringify(e.inputs)} | ${typeof e.hash}`, `${Q} | 2026-10-21T09:00:00.000Z | {"ticket":"V-7","pr-head":"a1b2"} | string`);
t('DS-1110 the entry holds its ticket, cause and subject', `${e.ticket} | ${e.cause} | ${e.subject}`, `V-7 | park | ${Q}`);

// AC6: unchanged inputs, in any order, and the same question however it is spaced or punctuated.
const reg = readRegister(dir);
t('AC6 unchanged inputs are put off', lookup(reg, { ...V7, inputs: { 'pr-head': 'a1b2', ticket: 'V-7' } }).status, 'put_off');
t('AC6 matched on the text, not its case or closing punctuation', lookup(reg, { ticket: 'V-7', question: '  rotate the PRODUCTION database password ', inputs }).status, 'put_off');
t('a different question is asked', lookup(reg, { ticket: 'V-7', question: 'Rotate the staging password?', inputs }).status, 'ask');
t('DS-1110 AC1 the same question on another ticket is not put off by this one', lookup(reg, { ticket: 'V-8', question: Q, inputs }).status, 'ask');

// AC7: changed inputs are asked, with a line saying what changed.
const ch = lookup(reg, { ...V7, inputs: { ticket: 'V-7', 'pr-head': 'c3d4', config: 'x' } });
t('AC7 changed inputs are asked', ch.status, 'changed');
t('AC7 with what changed since it was put off', ch.line, 'Changed since Ben put it off on 2026-10-21: config (new) → x; pr-head a1b2 → c3d4.');
t('an input gone is a change too', lookup(reg, { ...V7, inputs: { ticket: 'V-7' } }).line.includes('pr-head a1b2 → (gone)'), true);

// A later "not now" with the new inputs replaces the entry; clearing it asks again.
addPutOff(putOffEntry({ question: Q, ticket: 'V-7', inputs: { ticket: 'V-7', 'pr-head': 'c3d4' }, at: '2026-10-22T09:00:00.000Z', days: LONG }), dir);
t('the latest entry for a question wins', lookup(readRegister(dir), { ...V7, inputs: { ticket: 'V-7', 'pr-head': 'c3d4' } }).status, 'put_off');
t('a cleared question is asked again', `${clearPutOff(V7, dir).ok} ${lookup(readRegister(dir), { ...V7, inputs: { ticket: 'V-7', 'pr-head': 'c3d4' } }).status}`, 'true ask');
t('clearing what is not there is refused', clearPutOff({ ticket: 'V-7', question: 'Never asked?' }, dir).ok, false);

// DS-1110 AC1: two tickets put off with the same question text are two entries.
{
  const d = scratch('desk-not-now-ac1-');
  for (const ticket of ['PN-1', 'PN-2']) addPutOff(putOffEntry({ question: 'Which copy?', ticket, inputs: {} }), d);
  const r = readRegister(d);
  t('DS-1110 AC1 two tickets on the same words are two entries, one per ticket', [...r.entries.values()].map((x) => x.ticket).join(' '), 'PN-1 PN-2');
  t('DS-1110 AC1 and each is put off on its own', `${lookup(r, { ticket: 'PN-1', question: 'which copy', inputs: {} }).status} ${lookup(r, { ticket: 'PN-3', question: 'Which copy?', inputs: {} }).status}`, 'put_off ask');
  t('DS-1110 AC1 a cause other than park keys apart from a park on the same ticket', entryKey({ ticket: 'PN-1', cause: 'pr', subject: '' }) === entryKey({ ticket: 'PN-1', question: 'Which copy?' }), false);
  // AC2: put off again, the one entry keeps its key and its deadline moves.
  const before = r.entries.get(entryKey({ ticket: 'PN-1', question: 'Which copy?' }));
  addPutOff(putOffEntry({ question: 'which copy', ticket: 'PN-1', inputs: {}, at: new Date(Date.parse(before.at) + 86400000).toISOString() }), d);
  const r2 = readRegister(d);
  const after = r2.entries.get(before.key);
  t('DS-1110 AC2 put off again, the one entry keeps its key', `${r2.entries.size} ${after?.key === before.key}`, '2 true');
  t('DS-1110 AC2 and its deadline moves a day on', Date.parse(after.deadline) - Date.parse(before.deadline), 86400000);
  t('DS-1110 the deadline is 7 days after it was put off', Date.parse(after.deadline) - Date.parse(after.at), 7 * 86400000);
  rmSync(d, { recursive: true, force: true });
}

// DS-1110 AC3: a put-off only hides its item. Lookup reads the register and nothing else, and the register
// holds no hold or queue state, so a held ticket stays held whatever its entry says.
{
  const d = scratch('desk-not-now-ac3-');
  const q = { key: 'H-1', state: 'parked', held_by: 'H-0', park: { question: 'Start anyway?' } };
  const was = JSON.stringify(q);
  addPutOff(putOffEntry({ question: q.park.question, ticket: q.key, inputs: {} }), d);
  t('DS-1110 AC3 the entry holds no hold, state or release', ['held_by', 'state', 'release', 'park'].some((k) => k in readRegister(d).entries.get(entryKey({ ticket: 'H-1', question: 'Start anyway?' }))), false);
  t('DS-1110 AC3 and reading it leaves the ticket held', `${lookup(readRegister(d), { ticket: q.key, question: q.park.question, inputs: {} }).status} ${JSON.stringify(q) === was}`, 'put_off true');
  rmSync(d, { recursive: true, force: true });
}

// DS-1110: a deadline passed is asked again, saying so; a pass says it once and records it.
{
  const d = scratch('desk-not-now-deadline-');
  const at = '2026-01-01T09:00:00.000Z';
  addPutOff(putOffEntry({ question: 'Which tier?', ticket: 'D-1', inputs: {}, by: 'Ben', at }), d);
  const r = readRegister(d);
  const now = Date.parse('2026-01-08T09:00:00.000Z');
  t('a put-off before its deadline is put off', lookup(r, { ticket: 'D-1', question: 'Which tier?', inputs: {} }, now - 1).status, 'put_off');
  const l = lookup(r, { ticket: 'D-1', question: 'Which tier?', inputs: {} }, now);
  t('at its deadline it is asked again, saying why', `${l.status} ${l.expired} ${l.line}`, 'changed true Ben put it off on 2026-01-01 until 2026-01-08, which has passed.');
  t('a pass finds it once to say', expiredUnsurfaced(r, now).map((x) => x.ticket).join(), 'D-1');
  markResurfaced(expiredUnsurfaced(r, now)[0], d, new Date(now).toISOString());
  const r2 = readRegister(d);
  t('once recorded it is not said again, and is still asked', `${expiredUnsurfaced(r2, now + 3600000).length} ${lookup(r2, { ticket: 'D-1', question: 'Which tier?', inputs: {} }, now + 3600000).status}`, '0 changed');
  addPutOff(putOffEntry({ question: 'Which tier?', ticket: 'D-1', inputs: {}, at: new Date(now).toISOString() }), d);
  t('put off again, it is hidden until the new deadline', lookup(readRegister(d), { ticket: 'D-1', question: 'Which tier?', inputs: {} }, now + 3600000).status, 'put_off');
  rmSync(d, { recursive: true, force: true });
}

// DS-1110 AC4-AC6: a legacy register, keyed by question hash alone, migrates on its first read. The
// fixture lines are the shape of pr-ninja's and voicepa's registers: parks sharing one question and
// empty inputs across tickets, a needs-you item entry, a cleared line, a claim, and one with no date.
{
  const d = scratch('desk-not-now-legacy-');
  const legacyLine = (question, ticket, at, extra = {}) => ({ key: questionKey(question), question, ticket, ...(at ? { at } : {}), by: null, inputs: {}, hash: inputsHash(extra.inputs ?? {}), ...extra });
  const SHARED = 'Approve the force-push to origin?';
  const lines = [
    legacyLine(SHARED, 'PN-10', '2026-11-25T10:00:00.000Z'),
    legacyLine(SHARED, 'PN-11', '2026-11-26T10:00:00.000Z'),
    legacyLine('VPL-9 pr', 'VPL-9', '2026-11-27T10:00:00.000Z', { inputs: { ticket: 'VPL-9', 'pr-head': 'abc' }, actions: ['not-now'] }),
    legacyLine('Gone question?', 'VPL-3', '2026-11-20T10:00:00.000Z'),
    { key: questionKey('Gone question?'), cleared: '2026-11-21T10:00:00.000Z' },
    legacyLine('Undated question?', 'VPL-4', null),
    legacyLine('Long ago?', 'VPL-5', '2026-10-01T10:00:00.000Z'),
    { key: questionKey('follow:VPL-1 claim'), question: 'follow:VPL-1 claim', ticket: 'VPL-1', at: '2026-11-28T10:00:00.000Z', claim: { item: 'follow:VPL-1', session: 's1' } },
  ];
  const text = lines.map((l) => `${JSON.stringify(l)}\n`).join('');
  writeFileSync(notNowPath(d), text);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  const dry = migrationCounts(d, { dry: true, now });
  t('DS-1110 a dry run counts what would move and writes nothing', `${dry.migrated} ${dry.entries} ${dry.expired} ${dry.noTicket} ${readFileSync(notNowPath(d), 'utf8') === text} ${existsSync(legacyPath(d))}`, '6 5 1 0 true false');
  const r = readRegister(d, { now });
  t('DS-1110 AC4 the first read migrates the legacy entries', r.migrated, 6);
  const of = (ticket, question) => r.entries.get(entryKey({ ticket, question }));
  t('DS-1110 AC4 two tickets that shared one question key now have one entry each', `${of('PN-10', SHARED)?.ticket} ${of('PN-11', SHARED)?.ticket}`, 'PN-10 PN-11');
  t('DS-1110 AC4 each deadline is its recorded date plus 7 days', `${of('PN-10', SHARED)?.deadline} ${of('PN-11', SHARED)?.deadline}`, '2026-12-02T10:00:00.000Z 2026-12-03T10:00:00.000Z');
  const item = r.entries.get(entryKey({ ticket: 'VPL-9', cause: 'pr', subject: '' }));
  t('DS-1110 AC4 a needs-you item entry is keyed by its ticket and cause, keeping its inputs and actions', `${item?.cause} ${item?.inputs['pr-head']} ${item?.actions?.join()}`, 'pr abc not-now');
  t('DS-1110 AC4 a legacy cleared line still clears what it cleared', of('VPL-3', 'Gone question?'), undefined);
  t('DS-1110 AC5 an entry with no recorded date has a deadline of the migration date plus 7 days', of('VPL-4', 'Undated question?')?.deadline, '2026-12-07T12:00:00.000Z');
  t('DS-1110 a claim is left as it was', claimOf(r, 'follow:VPL-1')?.session, 's1');
  const written = readFileSync(notNowPath(d), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('DS-1110 AC4 the migration is logged in the register, with the count', JSON.stringify(written.find((l) => l.migrated)), JSON.stringify({ key: 'migration:2026-11-30T12:00:00.000Z', cleared: '2026-11-30T12:00:00.000Z', migrated: '2026-11-30T12:00:00.000Z', entries: 6, legacy: 'not-now.legacy.json' }));
  // Older releases keep reading the register while a new one rolls out: main's reader before DS-1110
  // refused a line with no key, and read the whole register as unreadable.
  const old = readRegisterBeforeDs1110(notNowPath(d));
  t('DS-1110 the reader from before DS-1110 reads a migrated register as ok', `${old.ok} ${old.why ?? ''}`, 'true ');
  t('DS-1110 and holds no entry for the migration line', [...old.entries.keys()].some((k) => k.startsWith('migration:')), false);
  t('DS-1110 an older reader still finds each migrated put-off under its question key', `${old.entries.get(questionKey(SHARED))?.ticket} ${old.entries.get(questionKey('Undated question?'))?.ticket} ${old.entries.has(questionKey('Gone question?'))}`, 'PN-11 VPL-4 false');
  t('DS-1110 the read that wrote it says so, and the migration is still to report', `${r.written} ${r.unreported.map((l) => l.entries).join()}`, 'true 6');
  t('DS-1110 another reader sees the written migration still to report', readRegister(d, { now }).unreported.length, 1);
  markMigrationReported(readRegister(d, { now }).unreported[0], d, new Date(now).toISOString());
  t('DS-1110 once reported, no reader is told of it again', readRegister(d, { now }).unreported.length, 0);
  t('DS-1110 the reader from before DS-1110 still reads it as ok once the report is recorded', readRegisterBeforeDs1110(notNowPath(d)).ok, true);
  t('DS-1110 the legacy file is kept as not-now.legacy.json, as it was', readFileSync(legacyPath(d), 'utf8'), text);
  t('DS-1110 no key after migration is shared or empty', `${written.filter((l) => l.migrated_from).every((l) => l.ticket && l.cause)} ${migrationCounts(d, { now }).noTicket}`, 'true 0');
  t('DS-1110 a second read migrates nothing', readRegister(d, { now }).migrated, 0);
  // AC6: the migrated entry whose deadline has already passed resurfaces once.
  const r2 = readRegister(d, { now });
  const gone = lookup(r2, { ticket: 'VPL-5', question: 'Long ago?', inputs: {} }, now);
  t('DS-1110 AC6 a migrated entry past its deadline is not put off, for its deadline', `${gone.status} ${gone.expired}`, 'changed true');
  t('DS-1110 AC4 one before its deadline with the same inputs stays put off', lookup(r2, { ticket: 'PN-10', question: SHARED, inputs: {} }, now).status, 'put_off');
  t('DS-1110 AC6 and is the one the next pass resurfaces', expiredUnsurfaced(r2, now).map((x) => x.ticket).join(), 'VPL-5');
  markResurfaced(expiredUnsurfaced(r2, now)[0], d, new Date(now).toISOString());
  t('DS-1110 AC6 once', expiredUnsurfaced(readRegister(d, { now }), now + 3600000).length, 0);
  rmSync(d, { recursive: true, force: true });
}
// DS-1110: an older release writing to a migrated register. Its "not now" is keyed by question alone and
// its clear too; both still reach this reader, and its put-off stays visible to it after the next migration.
{
  const d = scratch('desk-not-now-mixed-');
  const legacy = (question, ticket, at) => ({ key: questionKey(question), question, ticket, at, by: null, inputs: {}, hash: inputsHash({}) });
  writeFileSync(notNowPath(d), `${JSON.stringify(legacy('Ship it?', 'M-1', '2026-11-29T10:00:00.000Z'))}\n`);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  readRegister(d, { now });
  appendFileSync(notNowPath(d), `${JSON.stringify(legacy('Later?', 'M-2', '2026-11-30T11:00:00.000Z'))}\n`);
  const r = readRegister(d, { now });
  t('DS-1110 an older release\'s put-off after the migration is migrated on the next read', `${r.migrated} ${lookup(r, { ticket: 'M-2', question: 'Later?', inputs: {} }, now).status}`, '1 put_off');
  t('DS-1110 and the older reader still finds it', readRegisterBeforeDs1110(notNowPath(d)).entries.get(questionKey('Later?'))?.ticket, 'M-2');
  appendFileSync(notNowPath(d), `${JSON.stringify({ key: questionKey('Ship it?'), cleared: '2026-11-30T11:30:00.000Z' })}\n`);
  t('DS-1110 an older release\'s clear under the question key clears the migrated entry', lookup(readRegister(d, { now }), { ticket: 'M-1', question: 'Ship it?', inputs: {} }, now).status, 'ask');
  t('DS-1110 and the older reader reads it cleared', readRegisterBeforeDs1110(notNowPath(d)).entries.has(questionKey('Ship it?')), false);
  rmSync(d, { recursive: true, force: true });
}
// DS-1110: a migration record written without a key, which an older reader refuses, gets one on the next read.
{
  const d = scratch('desk-not-now-keyless-');
  const entry = putOffEntry({ question: 'Q?', ticket: 'K-1', inputs: {}, at: '2026-11-30T10:00:00.000Z', days: LONG });
  writeFileSync(notNowPath(d), `${JSON.stringify({ ...entry, migrated_from: questionKey('Q?') })}\n${JSON.stringify({ migrated: '2026-11-30T10:00:00.000Z', entries: 1, legacy: 'not-now.legacy.json' })}\n`);
  t('DS-1110 an older reader refuses the keyless record', readRegisterBeforeDs1110(notNowPath(d)).ok, false);
  const r = readRegister(d);
  t('DS-1110 the next read gives it a key, moving no entry', `${r.written} ${r.migrated} ${lookup(r, { ticket: 'K-1', question: 'Q?', inputs: {} }).status}`, 'true 0 put_off');
  t('DS-1110 and the older reader then reads the register as ok', readRegisterBeforeDs1110(notNowPath(d)).ok, true);
  t('DS-1110 the repaired record is still one to report, and no legacy file is made', `${r.unreported.length} ${existsSync(legacyPath(d))}`, '1 false');
  rmSync(d, { recursive: true, force: true });
}
{
  // A reader that cannot write the state folder still reads the migrated entries.
  const d = scratch('desk-not-now-ro-');
  writeFileSync(notNowPath(d), `${JSON.stringify({ key: questionKey('Q?'), question: 'Q?', ticket: 'R-1', at: new Date().toISOString(), inputs: {}, hash: inputsHash({}) })}\n`);
  const r = readRegister(d, { write: false });
  t('DS-1110 a read that does not write still reads legacy entries migrated', `${r.migrated} ${lookup(r, { ticket: 'R-1', question: 'Q?', inputs: {} }).status} ${existsSync(legacyPath(d))}`, '1 put_off false');
  t('DS-1110 and has written nothing, so it has no migration to report', `${r.written} ${r.unreported.length}`, 'false 0');
  // The migration's swap waits for the register's lock, which every append takes: a held lock leaves the
  // register unmigrated rather than racing an append.
  mkdirSync(`${notNowPath(d)}.lock`);
  writeFileSync(join(`${notNowPath(d)}.lock`, 'pid'), String(process.pid));
  const locked = readRegister(d);
  rmSync(`${notNowPath(d)}.lock`, { recursive: true, force: true });
  t('DS-1110 a read that cannot take the lock migrates in memory and writes nothing', `${locked.migrated} ${locked.written} ${existsSync(legacyPath(d))}`, '1 false false');
  rmSync(d, { recursive: true, force: true });
}

// A pass re-reads the inputs it can: pr-head and config rows. Others, and a reader with no answer, stay.
const read = { prHead: () => 'f00d', config: (id) => (id === 'default-branch' ? 'develop' : null) };
t('pr-head and a config row are read again, the rest kept', JSON.stringify(refreshInputs({ ticket: 'V-7', 'pr-head': 'a1b2', 'config:default-branch': 'main', 'config:gone': 'x' }, read)),
  '{"ticket":"V-7","pr-head":"f00d","config:default-branch":"develop","config:gone":"x"}');

// Inputs are a flat object of plain values, or lists of them.
t('no inputs are {}', JSON.stringify(parseInputs(null).inputs), '{}');
t('numbers are kept as text', parseInputs('{"pr": 12}').inputs.pr, '12');
t('a nested value is refused', parseInputs('{"a": {"b": 1}}').ok, false);
t('DS-337 AC1 a list of plain values is kept, joined in its order', parseInputs('{"conflict_files": ["b.ts", "a.ts", 3]}').inputs.conflict_files, 'b.ts, a.ts, 3');
t('DS-337 a list holding an object is refused, naming it', parseInputs('{"steps": ["pr", {"x": 1}]}').why, 'inputs must be plain values or lists of them, not steps');
{
  const ld = scratch('desk-not-now-list-');
  const listed = (files) => parseInputs(JSON.stringify({ conflict_files: files })).inputs;
  addPutOff(putOffEntry({ question: 'Resolve the conflict?', ticket: 'L-1', inputs: listed(['a', 'b']) }), ld);
  t('DS-337 AC1 list inputs match the register', lookup(readRegister(ld), { ticket: 'L-1', question: 'Resolve the conflict?', inputs: listed(['a', 'b']) }).status, 'put_off');
  t('DS-337 AC1 and a changed list asks again', lookup(readRegister(ld), { ticket: 'L-1', question: 'Resolve the conflict?', inputs: listed(['a', 'c']) }).status, 'changed');
  rmSync(ld, { recursive: true, force: true });
}
t('not JSON is refused', parseInputs('{a').why, 'inputs are not JSON');

// AC8: a register that cannot be read puts nothing off, so the question is asked as today.
const bad = join(dir, 'bad');
mkdirSync(bad);
writeFileSync(notNowPath(bad), `${JSON.stringify(putOffEntry({ question: Q, ticket: 'V-7', inputs }))}\n{"key": "torn`);
const unreadable = readRegister(bad);
t('AC8 a line that does not parse makes it unreadable, naming the line', `${unreadable.ok} ${/line 2 is not JSON/.test(unreadable.why)}`, 'false true');
t('AC8 and an unreadable register asks', lookup(unreadable, { question: Q, inputs }).status, 'ask');
const asDir = join(dir, 'dir');
mkdirSync(join(asDir, 'not-now.jsonl'), { recursive: true });
t('AC8 a register that is not a file is unreadable', readRegister(asDir).ok, false);

// The CLI, as an interactive session uses it.
const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'not-now.mjs');
const sdir = join(dir, 'session');
const env = { ...process.env, DESK_AUTOPILOT_STATE: sdir, DESK_CONFIG: join(dir, 'none.md') };
for (const k of ['DESK_REPO_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG']) delete env[k];
const run = (args) => { try { return { code: 0, out: execFileSync('node', [cli, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: dir }) }; } catch (x) { return { code: x.status, out: `${x.stdout}${x.stderr}` }; } };
t('check on an empty register says ask', `${run(['check', 'V-7', Q]).code}`, '0');
t('add puts it off until its deadline', /^put off until \d{4}-\d\d-\d\d: /.test(run(['add', 'V-7', Q, '--inputs', '{"ticket":"V-7"}']).out), true);
t('check with the same inputs exits 3', run(['check', 'V-7', Q, '--inputs', '{"ticket":"V-7"}']).code, 3);
t('DS-1110 AC1 check on another ticket with the same words asks', run(['check', 'V-8', Q, '--inputs', '{"ticket":"V-7"}']).code, 0);
const changed = run(['check', 'V-7', Q, '--inputs', '{"ticket":"V-8"}']);
t('check with changed inputs asks, with the line', `${changed.code} ${changed.out.includes('ticket V-7 → V-8')}`, '0 true');
t('bad inputs are refused with exit 11', run(['check', 'V-7', Q, '--inputs', '[1]']).code, 11);
t('a bad ticket id is refused with exit 11', run(['add', '../x', Q]).code, 11);
t('DS-1110 check without a ticket is refused with the usage', run(['check', Q]).code, 11);
t('DS-1110 the key is the ticket\'s, cause\'s and question\'s', JSON.parse(readFileSync(notNowPath(sdir), 'utf8').trim()).key, entryKey({ ticket: 'V-7', question: Q }));
t('DS-1110 migrate --dry-run prints the counts', run(['migrate', '--dry-run']).out.trim(), 'dry run: 0 legacy entries would move to keys by ticket, cause and subject; 1 put off after, 0 past their deadline, 0 with no ticket');

// issue-1687: a session's claim on a needs-you item is an entry of its own, read by claimOf, cleared by
// clearClaim, never put off, and left out of `list`.
addClaim({ item: 'follow:V-9', session: 'sess-9', ticket: 'V-9', at: '2026-11-28T09:00:00.000Z' }, sdir);
t('issue-1687 claimOf reads the claim and when it was made', JSON.stringify(claimOf(readRegister(sdir), 'follow:V-9')), JSON.stringify({ item: 'follow:V-9', session: 'sess-9', at: '2026-11-28T09:00:00.000Z' }));
t('issue-1687 another item has no claim', claimOf(readRegister(sdir), 'follow:V-8'), null);
t('issue-1687 the item itself is not put off by its claim', lookup(readRegister(sdir), { question: 'follow:V-9', inputs: {} }).status, 'ask');
const listed = run(['list']);
t('issue-1687 list leaves the claim out and still lists the put-off question', `${listed.code} ${listed.out.includes('sess-9') || listed.out.includes('follow:V-9')} ${listed.out.includes(Q)}`, `0 false true`);
t('issue-1687 clearClaim clears it, and a second clear finds none', `${clearClaim('follow:V-9', sdir)} ${claimOf(readRegister(sdir), 'follow:V-9')} ${clearClaim('follow:V-9', sdir)}`, 'true null false');

rmSync(dir, { recursive: true, force: true });
t('cleaned up', existsSync(dir), false);
if (fails) { console.log(`${fails} failed`); process.exit(1); }
