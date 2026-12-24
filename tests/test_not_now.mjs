// suite: not-now register (put-off questions, keyed by ticket, cause and subject, matched on their inputs until a deadline)
// layer: L2
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, appendFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRegister, lookup, putOffEntry, addPutOff, clearPutOff, parseInputs, refreshInputs, notNowPath, legacyPath, unmergedPath, historyPath, registerLines, entriesAsOf, questionKey, entryKey, inputsHash, NOT_NOW, addClaim, claimOf, clearClaim, lapseClaim, lapsedClaimOf, expiredUnsurfaced, markResurfaced, markMigrationReported, migrationCounts, putOffFor, resurfacedLine } from '../desk/bin/not-now.mjs';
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

// DS-1111: how long an answer puts its item off, and what a resurfacing says.
{
  const of = (s) => JSON.stringify(putOffFor(s));
  t('DS-1111 "not now 30d" is thirty days', of('not now 30d'), '{"days":30,"rest":""}');
  t('DS-1111 "Not now, 2w" is fourteen', of('Not now, 2w'), '{"days":14,"rest":""}');
  t('DS-1111 a not-now text opens with it, before its owner', of('30d Priya'), '{"days":30,"rest":"Priya"}');
  t('DS-1111 none named is the default week, the text kept', of('Priya'), '{"days":7,"rest":"Priya"}');
  t('DS-1111 a number that is not a duration is not one', of('not now 3dB louder'), '{"days":7,"rest":"not now 3dB louder"}');
  t('DS-1111 nor is zero', of('0d'), '{"days":7,"rest":"0d"}');
  t('DS-1111 a length past 999 days is capped, so a forwarded "not now <n>d" reads back the same', `${putOffFor('143w').days} ${putOffFor(`not now ${putOffFor('143w').days}d`).days}`, '999 999');
  const at = '2026-01-01T09:00:00.000Z';
  const day = 86400000;
  t('DS-1111 AC2 a resurfacing gives its age and what it holds', resurfacedLine({ at, deadline: '2026-01-08T09:00:00.000Z' }, 3, Date.parse(at) + 8 * day),
    'It was put off on 2026-01-01 until 2026-01-08, which has passed. It is 8 days old and holds 3 tickets.');
  t('DS-1111 AC2 one ticket, one day', resurfacedLine({ at, deadline: at, by: 'Ben' }, 1, Date.parse(at) + day + 1),
    'Ben put it off on 2026-01-01 until 2026-01-01, which has passed. It is 1 day old and holds 1 ticket.');
}

// DS-1111 AC3, AC4: put off for 30 days, it is not said at day 7; at day 30 it is said once, and again only
// after it is put off again and that deadline passes.
{
  const d = scratch('desk-not-now-30d-');
  const at = '2026-01-01T09:00:00.000Z';
  const day = 86400000;
  const of = { ticket: 'L-1', question: 'Which plan?', inputs: {} };
  addPutOff(putOffEntry({ ...of, at, days: putOffFor('not now 30d').days }), d);
  const r = readRegister(d);
  t('DS-1111 AC4 at day 7 it is still put off', `${lookup(r, of, Date.parse(at) + 7 * day).status} ${expiredUnsurfaced(r, Date.parse(at) + 7 * day).length}`, 'put_off 0');
  t('DS-1111 AC4 nor at day 29', expiredUnsurfaced(r, Date.parse(at) + 29 * day).length, 0);
  const now = Date.parse(at) + 30 * day;
  t('DS-1111 AC4 at day 30 it resurfaces', expiredUnsurfaced(r, now).map((x) => x.ticket).join(), 'L-1');
  markResurfaced(expiredUnsurfaced(r, now)[0], d, new Date(now).toISOString());
  t('DS-1111 AC3 later passes do not say it again', expiredUnsurfaced(readRegister(d), now + 10 * day).length, 0);
  addPutOff(putOffEntry({ ...of, at: new Date(now + 10 * day).toISOString() }), d);
  t('DS-1111 AC3 put off again, it is said again at the new deadline', `${expiredUnsurfaced(readRegister(d), now + 16 * day).length} ${expiredUnsurfaced(readRegister(d), now + 17 * day).length}`, '0 1');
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
  t('DS-1110 a dry run counts what would move and writes nothing', `${dry.migrated} ${dry.entries} ${dry.expired} ${dry.noTicket} ${readFileSync(notNowPath(d), 'utf8') === text} ${existsSync(legacyPath(d))}`, '5 5 1 0 true false');
  const r = readRegister(d, { now });
  t('DS-1110 AC4 the first read migrates the legacy put-offs, not the one cleared', r.migrated, 5);
  t('DS-1110 the migration only appends: every line an older release wrote is still there, in place', readFileSync(notNowPath(d), 'utf8').startsWith(text), true);
  const of = (ticket, question) => r.entries.get(entryKey({ ticket, question }));
  t('DS-1110 AC4 two tickets that shared one question key now have one entry each', `${of('PN-10', SHARED)?.ticket} ${of('PN-11', SHARED)?.ticket}`, 'PN-10 PN-11');
  t('DS-1110 AC4 each deadline is its recorded date plus 7 days', `${of('PN-10', SHARED)?.deadline} ${of('PN-11', SHARED)?.deadline}`, '2026-12-02T10:00:00.000Z 2026-12-03T10:00:00.000Z');
  const item = r.entries.get(entryKey({ ticket: 'VPL-9', cause: 'pr', subject: '' }));
  t('DS-1110 AC4 a needs-you item entry is keyed by its ticket and cause, keeping its inputs and actions', `${item?.cause} ${item?.inputs['pr-head']} ${item?.actions?.join()}`, 'pr abc not-now');
  t('DS-1110 AC4 a legacy cleared line still clears what it cleared', of('VPL-3', 'Gone question?'), undefined);
  t('DS-1110 AC5 an entry with no recorded date has a deadline of the migration date plus 7 days', of('VPL-4', 'Undated question?')?.deadline, '2026-12-07T12:00:00.000Z');
  t('DS-1110 a claim is left as it was', claimOf(r, 'follow:VPL-1')?.session, 's1');
  const written = readFileSync(notNowPath(d), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('DS-1110 AC4 the migration is logged in the register, with the count', JSON.stringify(written.find((l) => l.migrated)), JSON.stringify({ key: 'migration:2026-11-30T12:00:00.000Z', cleared: '2026-11-30T12:00:00.000Z', migrated: '2026-11-30T12:00:00.000Z', entries: 5, legacy: 'not-now.legacy.json' }));
  // Older releases keep reading the register while a new one rolls out: main's reader before DS-1110
  // refused a line with no key, and read the whole register as unreadable.
  const old = readRegisterBeforeDs1110(notNowPath(d));
  t('DS-1110 the reader from before DS-1110 reads a migrated register as ok', `${old.ok} ${old.why ?? ''}`, 'true ');
  t('DS-1110 and holds no entry for the migration line', [...old.entries.keys()].some((k) => k.startsWith('migration:')), false);
  t('DS-1110 an older reader still finds each migrated put-off under its question key', `${old.entries.get(questionKey(SHARED))?.ticket} ${old.entries.get(questionKey('Undated question?'))?.ticket} ${old.entries.has(questionKey('Gone question?'))}`, 'PN-11 VPL-4 false');
  t('DS-1110 the read that wrote it says so, and the migration is still to report', `${r.written} ${r.unreported.map((l) => l.entries).join()}`, 'true 5');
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
// DS-1110 round 4 F1: an older release appends without the register's lock. With no duplicates to
// merge the migration only appends, so an older release's line written between this reader's read and its append is kept, and
// is migrated by the next read.
{
  const d = scratch('desk-not-now-race-');
  const legacy = (question, ticket, at) => ({ key: questionKey(question), question, ticket, at, by: null, inputs: {}, hash: inputsHash({}) });
  writeFileSync(notNowPath(d), `${JSON.stringify(legacy('First?', 'F-1', '2026-11-29T10:00:00.000Z'))}\n`);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  // The older release's append lands while this reader is taking the lock to write its migration.
  const lockDir = `${notNowPath(d)}.lock`;
  const racer = legacy('Raced?', 'F-2', '2026-11-30T11:59:00.000Z');
  const taken = readRegister(d, { write: false, now });
  appendFileSync(notNowPath(d), `${JSON.stringify(racer)}\n`);
  const r = readRegister(d, { now });
  t('DS-1110 F1 the line an older release appended while a migration ran is kept', readFileSync(notNowPath(d), 'utf8').includes(JSON.stringify(racer)), true);
  t('DS-1110 F1 and both put-offs are migrated, by the one read that wrote', `${taken.migrated} ${r.migrated} ${lookup(r, { ticket: 'F-1', question: 'First?', inputs: {} }, now).status} ${lookup(r, { ticket: 'F-2', question: 'Raced?', inputs: {} }, now).status}`, '1 2 put_off put_off');
  t('DS-1110 F1 the register is never swapped: no temporary file and no lock left', `${existsSync(lockDir)} ${readFileSync(notNowPath(d), 'utf8').split('\n').filter(Boolean).length}`, 'false 5');
  t('DS-1110 F1 a second reader of this release migrates nothing again', `${readRegister(d, { now }).migrated} ${readFileSync(notNowPath(d), 'utf8').split('\n').filter(Boolean).length}`, '0 5');
  rmSync(d, { recursive: true, force: true });
}
// DS-1110 round 4 T1: this release lifts a migrated put-off. An older release, finding it by its question
// key, asks it again too; another ticket's put-off migrated from the same words stays put off here.
{
  const d = scratch('desk-not-now-lift-');
  const legacy = (question, ticket, at) => ({ key: questionKey(question), question, ticket, at, by: null, inputs: {}, hash: inputsHash({}) });
  writeFileSync(notNowPath(d), `${JSON.stringify(legacy('Same words?', 'S-1', '2026-11-29T10:00:00.000Z'))}\n${JSON.stringify(legacy('Same words?', 'S-2', '2026-11-29T11:00:00.000Z'))}\n`);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  readRegister(d, { now });
  t('DS-1110 T1 before the lift an older reader holds the put-off', readRegisterBeforeDs1110(notNowPath(d)).entries.has(questionKey('Same words?')), true);
  t('DS-1110 T1 this release lifts S-1\'s put-off', clearPutOff({ ticket: 'S-1', question: 'Same words?' }, d).ok, true);
  t('DS-1110 T1 and an older reader no longer holds it', readRegisterBeforeDs1110(notNowPath(d)).entries.has(questionKey('Same words?')), false);
  const r = readRegister(d, { now });
  t('DS-1110 T1 S-1 is asked here, and S-2, put off on the same words, is still put off', `${lookup(r, { ticket: 'S-1', question: 'Same words?', inputs: {} }, now).status} ${lookup(r, { ticket: 'S-2', question: 'Same words?', inputs: {} }, now).status}`, 'ask put_off');
  t('DS-1110 T1 the lift migrates nothing again', r.migrated, 0);
  rmSync(d, { recursive: true, force: true });
}
// DS-1110 round 5 C1: this release renews a put-off, then an older release appends a legacy line for the
// same question with an older date (a rewrite of the line it holds). That line is not migrated over the
// renewal; one the older release puts off later than the renewal still is.
{
  const d = scratch('desk-not-now-renew-then-legacy-');
  const legacy = (question, ticket, at) => ({ key: questionKey(question), question, ticket, at, by: null, inputs: {}, hash: inputsHash({}) });
  const L = legacy('Renewed?', 'K-1', '2026-11-20T10:00:00.000Z');
  writeFileSync(notNowPath(d), `${JSON.stringify(L)}\n`);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  readRegister(d, { now });
  addPutOff(putOffEntry({ question: 'Renewed?', ticket: 'K-1', inputs: {}, at: '2026-11-30T11:00:00.000Z' }), d);
  appendFileSync(notNowPath(d), `${JSON.stringify({ ...L, actions: ['not-now'] })}\n`);
  appendFileSync(notNowPath(d), `${JSON.stringify(legacy('Renewed?', 'K-1', '2026-11-19T10:00:00.000Z'))}\n`);
  const r = readRegister(d, { now });
  const k = entryKey({ ticket: 'K-1', question: 'Renewed?' });
  t('DS-1110 C1 a legacy line no newer than the renewal is not migrated over it', `${r.migrated} ${r.entries.get(k)?.deadline}`, '0 2026-12-07T11:00:00.000Z');
  appendFileSync(notNowPath(d), `${JSON.stringify(legacy('Renewed?', 'K-1', '2026-11-30T11:30:00.000Z'))}\n`);
  const r2 = readRegister(d, { now });
  t('DS-1110 C1 one an older release puts off after the renewal is migrated and wins', `${r2.migrated} ${r2.entries.get(k)?.deadline}`, '1 2026-12-07T11:30:00.000Z');
  t('DS-1110 C1 this release lifts it', clearPutOff({ ticket: 'K-1', question: 'Renewed?' }, d).ok, true);
  appendFileSync(notNowPath(d), `${JSON.stringify(legacy('Renewed?', 'K-1', '2026-11-30T11:45:00.000Z'))}\n`);
  t('DS-1110 C1 a legacy line older than the lift does not bring it back', `${readRegister(d, { now }).migrated} ${lookup(readRegister(d, { now }), { ticket: 'K-1', question: 'Renewed?', inputs: {} }, now).status}`, '0 ask');
  rmSync(d, { recursive: true, force: true });
}
// DS-1110 round 5 C2: migrate, renew, then lift. The renewal has no `migrated_from`, yet the lift still
// clears the question's old key, so an older release asks it again too.
{
  const d = scratch('desk-not-now-renew-lift-');
  const legacy = (question, ticket, at) => ({ key: questionKey(question), question, ticket, at, by: null, inputs: {}, hash: inputsHash({}) });
  writeFileSync(notNowPath(d), `${JSON.stringify(legacy('Lift me?', 'R-1', '2026-11-25T10:00:00.000Z'))}\n`);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  readRegister(d, { now });
  addPutOff(putOffEntry({ question: 'Lift me?', ticket: 'R-1', inputs: {}, at: '2026-11-30T11:00:00.000Z' }), d);
  t('DS-1110 C2 before the lift an older reader holds the put-off', readRegisterBeforeDs1110(notNowPath(d)).entries.has(questionKey('Lift me?')), true);
  t('DS-1110 C2 this release lifts the renewed put-off', clearPutOff({ ticket: 'R-1', question: 'Lift me?' }, d).ok, true);
  const old = readRegisterBeforeDs1110(notNowPath(d));
  t('DS-1110 C2 and an older reader no longer holds it', `${old.ok} ${old.entries.has(questionKey('Lift me?'))}`, 'true false');
  t('DS-1110 C2 nor does this release', lookup(readRegister(d, { now }), { ticket: 'R-1', question: 'Lift me?', inputs: {} }, now).status, 'ask');
  // Round 6: an older release puts R-2 off on the same words between the lift's read and its write. The
  // lift's old-key clear is R-1's alone, so R-2's line is still migrated and stays put off.
  const p = scratch('desk-not-now-lift-race-');
  writeFileSync(notNowPath(p), `${JSON.stringify(legacy('Lift me?', 'R-1', '2026-11-25T10:00:00.000Z'))}\n`);
  readRegister(p, { now });
  appendFileSync(notNowPath(p), `${JSON.stringify(legacy('Lift me?', 'R-2', '2026-11-30T11:00:00.000Z'))}\n`);
  const r1 = entryKey({ ticket: 'R-1', question: 'Lift me?' });
  appendFileSync(notNowPath(p), `${JSON.stringify({ key: r1, cleared: '2026-11-30T11:30:00.000Z' })}\n${JSON.stringify({ key: questionKey('Lift me?'), cleared: '2026-11-30T11:30:00.000Z', by_key: r1 })}\n`);
  const pr = readRegister(p, { now });
  t('DS-1110 round 6 a lift\'s old-key clear leaves another ticket\'s legacy line on the same words to migrate', `${pr.migrated} ${lookup(pr, { ticket: 'R-2', question: 'Lift me?', inputs: {} }, now).status} ${lookup(pr, { ticket: 'R-1', question: 'Lift me?', inputs: {} }, now).status}`, '1 put_off ask');
  rmSync(p, { recursive: true, force: true });
  rmSync(d, { recursive: true, force: true });
}
// DS-1110 round 4 C4: a pass records an expiry from the entry it read. A put-off made since (a new
// deadline) is not overwritten by that copy, and the expiry is not said.
{
  const d = scratch('desk-not-now-renewed-');
  addPutOff(putOffEntry({ question: 'Renew?', ticket: 'N-1', inputs: {}, at: '2026-11-01T09:00:00.000Z' }), d);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  const stale = expiredUnsurfaced(readRegister(d), now)[0];
  addPutOff(putOffEntry({ question: 'Renew?', ticket: 'N-1', inputs: {}, at: '2026-11-30T11:00:00.000Z' }), d);
  t('DS-1110 C4 recording an expiry the person has since renewed writes nothing', markResurfaced(stale, d, new Date(now).toISOString()), null);
  t('DS-1110 C4 and the renewal stands', lookup(readRegister(d), { ticket: 'N-1', question: 'Renew?', inputs: {} }, now).status, 'put_off');
  const fresh = expiredUnsurfaced(readRegister(d), now + 8 * 86400000)[0];
  t('DS-1110 C4 an expiry still in force is recorded once', `${!!markResurfaced(fresh, d, new Date(now).toISOString())} ${markResurfaced(fresh, d, new Date(now).toISOString())}`, 'true null');
  rmSync(d, { recursive: true, force: true });
}
// The register holds one line per put-off, whatever writes it.
const linesOf = (d) => readFileSync(notNowPath(d), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
{
  const d = scratch('desk-not-now-once-');
  const of = { question: 'Which plan?', ticket: 'O-1' };
  const [first, second, third] = ['2026-12-01T09:00:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-10T09:00:00.000Z'];
  addPutOff(putOffEntry({ ...of, inputs: { 'pr-head': 'a1' }, by: 'Ann', at: first }), d);
  const back = addPutOff(putOffEntry({ ...of, inputs: { 'pr-head': 'b2' }, by: 'Bea', at: second }), d);
  const [line, ...rest] = linesOf(d);
  t('DS-1802 AC1 put off again, the register keeps one line', rest.length, 0);
  t('DS-1802 AC1 with the latest inputs and owner, and the earliest date', `${line.inputs['pr-head']} ${line.hash === inputsHash({ 'pr-head': 'b2' })} ${line.by} ${line.first_at}`, `b2 true Bea ${first}`);
  t('DS-1802 AC1 its deadline runs from the latest put-off, the date older releases read', `${line.deadline} ${line.at}`, `2026-12-12T09:00:00.000Z ${second}`);
  t('DS-1802 AC1 and the caller is given that entry', JSON.stringify(back), JSON.stringify(line));
  t('DS-1802 what changed is said since the latest put-off, whose inputs it compares', lookup(readRegister(d), { ...of, inputs: { 'pr-head': 'c3' } }, Date.parse(second)).line, 'Changed since Bea put it off on 2026-12-05: pr-head b2 → c3.');
  // A pass saying it resurfaced replaces its line too, and a renewal after that is put off afresh.
  const now = Date.parse('2026-12-12T10:00:00.000Z');
  markResurfaced(expiredUnsurfaced(readRegister(d), now)[0], d, new Date(now).toISOString());
  t('DS-1802 a resurfacing is recorded on the one line', `${linesOf(d).length} ${!!linesOf(d)[0].resurfaced_at} ${linesOf(d)[0].first_at}`, `1 true ${first}`);
  t('DS-1802 and its age said then runs from its first put-off', resurfacedLine(linesOf(d)[0], 0, now), 'Bea put it off on 2026-12-05 until 2026-12-12, which has passed. It is 11 days old and holds 0 tickets.');
  // The history gives the register as it stood: at each cutoff, the entry as it was then.
  const asOf = (iso) => { const e = [...entriesAsOf(registerLines(d).lines, Date.parse(iso)).values()][0]; return e ? `${e.inputs['pr-head']} ${e.deadline.slice(0, 10)} ${!!e.resurfaced_at}` : 'none'; };
  t('DS-1802 the register as it stood before the renewal, after it, and once resurfaced', [first, second, new Date(now).toISOString()].map(asOf).join(' | '), 'a1 2026-12-08 false | b2 2026-12-12 false | b2 2026-12-12 true');
  // Cleared, then put off again: a new put-off, dated from itself.
  clearPutOff(of, d, '2026-12-09T09:00:00.000Z');
  addPutOff(putOffEntry({ ...of, at: third }), d);
  t('DS-1802 put off after a clear, its date starts again, in one line', `${linesOf(d).length} ${linesOf(d)[0].at} ${linesOf(d)[0].first_at}`, `1 ${third} undefined`);
  addPutOff({ ...putOffEntry({ ...of, at: '2026-12-11T09:00:00.000Z' }), dismissed: true }, d);
  t('DS-1802 dropped, it is dated from the drop', `${linesOf(d).length} ${linesOf(d)[0].at} ${linesOf(d)[0].first_at}`, '1 2026-12-11T09:00:00.000Z undefined');
  // A claim made again is the later one: it lapses by its date.
  for (const at of [first, second]) addClaim({ item: 'follow:O-1', session: `s-${at.slice(9, 10)}`, at }, d);
  t('DS-1802 a claim made again is one line with its own date', `${linesOf(d).filter((l) => l.claim).length} ${JSON.stringify(claimOf(readRegister(d), 'follow:O-1'))}`, `1 {"item":"follow:O-1","session":"s-5","at":"${second}"}`);
  // A claim that lapses (DS-1862) replaces its line too, so no later read finds a duplicate to merge.
  const lapsedNow = lapseClaim(claimOf(readRegister(d), 'follow:O-1'), d, third);
  t('DS-1802 a claim that lapses is still one line, with nothing left to merge', `${lapsedNow} ${linesOf(d).filter((l) => l.claim).length} ${readRegister(d).merged} ${claimOf(readRegister(d), 'follow:O-1')} ${lapsedClaimOf(readRegister(d), 'follow:O-1')?.lapsed}`, `true 1 0 null ${third}`);
  rmSync(d, { recursive: true, force: true });
}
// A register with duplicates, as releases before this one appended them, is merged by the
// migration, which says how many.
{
  const d = scratch('desk-not-now-merge-');
  const off = (ticket, at, head, more = {}) => ({ ...putOffEntry({ question: `Ship ${ticket}?`, ticket, inputs: { 'pr-head': head }, at }), ...more });
  const lines = [
    off('G-1', '2026-12-01T09:00:00.000Z', 'a1'),
    off('G-2', '2026-12-02T09:00:00.000Z', 'a2'),
    off('G-1', '2026-12-03T09:00:00.000Z', 'b1'),
    off('G-1', '2026-12-03T09:00:00.000Z', 'b1', { actions: ['answer'] }),
    off('G-3', '2026-12-03T09:00:00.000Z', 'a3'),
    { key: entryKey({ ticket: 'G-3', question: 'Ship G-3?' }), cleared: '2026-12-04T09:00:00.000Z' },
    off('G-2', '2026-12-05T09:00:00.000Z', 'b2'),
  ];
  const text = lines.map((l) => `${JSON.stringify(l)}\n`).join('');
  writeFileSync(notNowPath(d), text);
  const now = Date.parse('2026-12-06T09:00:00.000Z');
  const dry = migrationCounts(d, { dry: true, now });
  t('DS-1802 AC2 a dry run says how many it would merge and writes nothing', `${dry.merged} ${dry.entries} ${readFileSync(notNowPath(d), 'utf8') === text} ${existsSync(unmergedPath(d))} ${existsSync(historyPath(d))}`, '3 2 true false false');
  const ro = readRegister(d, { write: false, now });
  const r = readRegister(d, { now });
  t('DS-1802 AC2 the migration merges them and reports how many', `${r.migrated} ${r.merged} ${r.written} ${r.unreported.map((l) => `${l.entries}/${l.merged}`).join()}`, '0 3 true 0/3');
  t('DS-1802 AC2 leaving one line per item and question', linesOf(d).filter((l) => l.deadline).map((l) => `${l.ticket} ${l.inputs['pr-head']} ${(l.first_at ?? l.at).slice(0, 10)} ${l.deadline.slice(0, 10)}`).join(' | '),
    'G-1 b1 2026-12-01 2026-12-10 | G-3 a3 2026-12-03 2026-12-10 | G-2 b2 2026-12-02 2026-12-12');
  t('DS-1802 AC2 the latest line\'s own fields are kept, and a cleared put-off stays cleared', `${r.entries.get(entryKey({ ticket: 'G-1', question: 'Ship G-1?' }))?.actions} ${r.entries.size}`, 'answer 2');
  t('DS-1802 AC2 a reader that does not write reads the same entries', JSON.stringify([...ro.entries.values()]), JSON.stringify([...r.entries.values()]));
  t('DS-1802 AC2 the file from before the merge is kept beside it', readFileSync(unmergedPath(d), 'utf8') === text, true);
  const again = readRegister(d, { now });
  t('DS-1802 AC2 a second run merges nothing', `${again.merged} ${again.written}`, '0 false');
  markMigrationReported(again.unreported[0], d, new Date(now).toISOString());
  t('DS-1802 AC2 once reported it is not reported again', readRegister(d, { now }).unreported.length, 0);
  rmSync(d, { recursive: true, force: true });
}
// Two legacy lines for one item migrate to one entry, which an older release's clear and later put-off
// still reach. Renewed here, neither legacy line is migrated over it: the renewal's `at` is the newest.
{
  const d = scratch('desk-not-now-merge-legacy-');
  const legacy = (at) => ({ key: questionKey('Merge me?'), question: 'Merge me?', ticket: 'Y-1', at, by: null, inputs: {}, hash: inputsHash({}) });
  const text = ['2026-11-20T10:00:00.000Z', '2026-11-28T10:00:00.000Z'].map((at) => `${JSON.stringify(legacy(at))}\n`).join('');
  writeFileSync(notNowPath(d), text);
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  const e = () => readRegister(d, { now }).entries.get(entryKey({ ticket: 'Y-1', question: 'Merge me?' }));
  const r = readRegister(d, { now });
  t('DS-1802 legacy duplicates migrate to one entry, its first date and last deadline', `${r.migrated} ${r.merged} ${e()?.first_at.slice(0, 10)} ${e()?.deadline.slice(0, 10)}`, '2 1 2026-11-20 2026-12-05');
  t('DS-1802 the legacy lines stay for an older reader, and nothing is migrated twice', `${readFileSync(notNowPath(d), 'utf8').startsWith(text)} ${readRegister(d, { now }).migrated}`, 'true 0');
  appendFileSync(notNowPath(d), `${JSON.stringify({ key: questionKey('Merge me?'), cleared: '2026-11-30T11:00:00.000Z' })}\n`);
  t('DS-1802 an older release\'s clear still clears the merged entry', e(), undefined);
  appendFileSync(notNowPath(d), `${JSON.stringify(legacy('2026-11-30T11:30:00.000Z'))}\n`);
  t('DS-1802 and its later put-off still puts it off', e()?.deadline, '2026-12-07T11:30:00.000Z');
  addPutOff(putOffEntry({ question: 'Merge me?', ticket: 'Y-1', at: '2026-11-30T11:45:00.000Z', days: 30 }), d);
  t('DS-1802 renewed, its date is the renewal\'s and no legacy line is migrated over it', `${readRegister(d, { now }).migrated} ${e()?.at} ${e()?.deadline.slice(0, 10)}`, '0 2026-11-30T11:45:00.000Z 2026-12-30');
  t('DS-1802 and its first date is the put-off after the older release\'s clear, not one before it', e()?.first_at, '2026-11-30T11:30:00.000Z');
  rmSync(d, { recursive: true, force: true });
}
// The same clear, then a put-off this release makes: its first date is its own. Without the clear it is
// the legacy line's.
for (const [cleared, first] of [[true, undefined], [false, '2026-11-20T10:00:00.000Z']]) {
  const d = scratch('desk-not-now-old-clear-');
  const key = questionKey('Again?');
  writeFileSync(notNowPath(d), `${JSON.stringify({ key, question: 'Again?', ticket: 'Y-2', at: '2026-11-20T10:00:00.000Z', by: null, inputs: {}, hash: inputsHash({}) })}\n`);
  readRegister(d, { now: Date.parse('2026-11-21T10:00:00.000Z') });
  if (cleared) appendFileSync(notNowPath(d), `${JSON.stringify({ key, cleared: '2026-11-25T10:00:00.000Z' })}\n`);
  t(`DS-1802 put off here ${cleared ? 'after' : 'without'} an older release's clear, its first date`, addPutOff(putOffEntry({ question: 'Again?', ticket: 'Y-2', at: '2026-11-30T10:00:00.000Z' }), d).first_at, first);
  rmSync(d, { recursive: true, force: true });
}
// An older release appends without the register's lock. One that opened the file before a rewrite replaced
// it writes to the replaced file: each line it writes there still reaches the register, once.
{
  const d = scratch('desk-not-now-rewrite-race-');
  const now = Date.parse('2026-12-06T12:00:00.000Z');
  const off = (at) => putOffEntry({ question: 'Renewed?', ticket: 'Z-1', at });
  const old = (question, ticket) => `${JSON.stringify({ key: questionKey(question), question, ticket, at: '2026-12-06T11:00:00.000Z', by: null, inputs: {}, hash: inputsHash({}) })}\n`;
  const status = (ticket, question, opts) => lookup(readRegister(d, { now, ...opts }), { ticket, question, inputs: {} }, now).status;
  const count = (key) => linesOf(d).filter((l) => l.key === key).length;
  addPutOff(off('2026-12-01T09:00:00.000Z'), d);
  const fd = openSync(notNowPath(d), 'a');
  addPutOff(off('2026-12-05T09:00:00.000Z'), d);
  writeSync(fd, old('Raced a renewal?', 'Z-2'));
  t('DS-1802 a put-off an older release writes to the file a renewal replaced is still read', `${status('Z-2', 'Raced a renewal?')} ${status('Z-1', 'Renewed?')}`, 'put_off put_off');
  // Half a line is left until the rest of it is written.
  const clear = `${JSON.stringify({ key: questionKey('Raced a renewal?'), cleared: '2026-12-06T11:30:00.000Z' })}\n`;
  writeSync(fd, clear.slice(0, 20));
  t('DS-1802 a line only part written there is not taken yet', status('Z-2', 'Raced a renewal?'), 'put_off');
  writeSync(fd, clear.slice(20));
  t('DS-1802 and a clear it writes there clears', status('Z-2', 'Raced a renewal?'), 'ask');
  writeSync(fd, old('Raced again?', 'Z-3'));
  closeSync(fd);
  addPutOff(off('2026-12-06T09:00:00.000Z'), d);
  t('DS-1802 the next rewrite takes in what the file before it gained', status('Z-3', 'Raced again?'), 'put_off');
  readRegister(d, { now });
  t('DS-1802 each such line is taken once', `${count(questionKey('Raced a renewal?'))} ${count(questionKey('Raced again?'))} ${count(entryKey({ ticket: 'Z-1', question: 'Renewed?' }))}`, '2 1 1');
  // The first merge of a register with duplicates replaces the file too.
  writeFileSync(notNowPath(d), [off('2026-12-01T09:00:00.000Z'), off('2026-12-02T09:00:00.000Z')].map((l) => `${JSON.stringify(l)}\n`).join(''));
  const fd2 = openSync(notNowPath(d), 'a');
  const merged = readRegister(d, { now }).merged;
  writeSync(fd2, old('Raced a merge?', 'Z-4'));
  closeSync(fd2);
  t('DS-1802 and one written to the file a merge replaced is still read', `${merged} ${status('Z-4', 'Raced a merge?')}`, '1 put_off');
  rmSync(d, { recursive: true, force: true });
}

// DS-1110: real registers, ticket text scrubbed. tests/fixtures/not-now-legacy-real.jsonl is the head of
// desk-skills' register as it was before any migration (from not-now.legacy.json); not-now-migrated-keyless-real.jsonl
// is lines of the copy an earlier build of this branch migrated on 30 Nov (not-now.jsonl.broken-2026-11-30T2244),
// ending in its keyless record. Questions, need and step text are scrubbed; keys, dates and hashes are as recorded.
{
  const FX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  const d = scratch('desk-not-now-real-legacy-');
  const text = readFileSync(join(FX, 'not-now-legacy-real.jsonl'), 'utf8');
  writeFileSync(notNowPath(d), text);
  const before = readRegisterBeforeDs1110(notNowPath(d));
  const r = readRegister(d, { now });
  t('DS-1110 a real legacy register migrates every put-off not cleared since', `${r.migrated} ${r.entries.size}`, '21 18');
  t('DS-1110 a real legacy register\'s lines are all still there, in place', readFileSync(notNowPath(d), 'utf8').startsWith(text), true);
  const after = readRegisterBeforeDs1110(notNowPath(d));
  t('DS-1110 main\'s reader reads the migrated real register as ok, holding each put-off it held before as it was',
    `${after.ok} ${before.entries.size > 0 && [...before.entries].every(([key, v]) => JSON.stringify(after.entries.get(key)) === JSON.stringify(v))}`, 'true true');
  t('DS-1110 a real put-off cleared and put off again is migrated from its later line', r.entries.get(entryKey({ ticket: 'ask:13', cause: 'ask', subject: '' }))?.at, '2026-11-22T14:50:30.490Z');
  t('DS-1110 a real put-off cleared for good is not migrated', [...r.entries.values()].some((e) => ['DS-546', 'ask:8', 'follow:DS-943:main'].includes(e.ticket)), false);
  t('DS-1110 a real park keeps the actions of its last line', r.entries.get(entryKey({ ticket: 'DS-768', question: 'Scrubbed park question for DS-768?' }))?.actions?.length, 5);
  rmSync(d, { recursive: true, force: true });

  // A register an earlier build migrated, ending in a record with no key. This reader reads it, migrating
  // nothing and keeping the record as it merges the put-offs the file holds twice; main's reader refuses
  // it, as it did on 30 Nov, and reporting the record adds a keyed line.
  const k = scratch('desk-not-now-real-keyless-');
  const ktext = readFileSync(join(FX, 'not-now-migrated-keyless-real.jsonl'), 'utf8');
  writeFileSync(notNowPath(k), ktext);
  const kr = readRegister(k, { now });
  const keyless = (reg) => reg.unreported.filter((l) => l.migrated === '2026-11-30T22:44:57.202Z');
  const recordLine = ktext.trim().split('\n').at(-1);
  t('DS-1110 a register with a keyless record from an earlier build reads, migrating nothing', `${kr.ok} ${kr.migrated} ${kr.entries.size} ${readFileSync(notNowPath(k), 'utf8').includes(`${recordLine}\n`)}`, 'true 0 6 true');
  const putOffs = ktext.trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.deadline).map((l) => l.key);
  t('DS-1802 AC2 the real put-offs it holds twice are merged, and counted', `${kr.merged > 0} ${kr.merged === putOffs.length - new Set(putOffs).size} ${linesOf(k).filter((l) => l.deadline).length === new Set(putOffs).size}`, 'true true true');
  t('DS-1110 its record is still to report', keyless(kr).length, 1);
  markMigrationReported(keyless(kr)[0], k, new Date(now).toISOString());
  const rep = readFileSync(notNowPath(k), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  t('DS-1110 reporting it appends a line with a key, cleared', `${rep.key} ${rep.cleared} ${!!rep.reported}`, 'migration:2026-11-30T22:44:57.202Z 2026-11-30T22:44:57.202Z true');
  t('DS-1110 once reported it is not reported again', keyless(readRegister(k, { now })).length, 0);
  rmSync(k, { recursive: true, force: true });

  // The dry run may read live state but never writes it: the folder is byte for byte as it was, with no
  // lock, legacy copy or temporary file added.
  const live = scratch('desk-not-now-dry-live-');
  writeFileSync(notNowPath(live), text);
  const snap = () => execFileSync('ls', ['-la', live], { encoding: 'utf8' }).split('\n').filter((l) => !/ \.\.?$/.test(l)).join('\n');
  const was = snap();
  const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'not-now.mjs');
  const dryOut = execFileSync('node', [cliPath, 'migrate', '--dry-run', '--state', live], { encoding: 'utf8', env: { ...process.env, HOME: join(live, 'not-this-one'), DESK_AUTOPILOT_STATE: join(live, 'not-this-one') } });
  t('DS-1110 migrate --dry-run on a real register counts what would move', dryOut.startsWith('dry run: 21 legacy entries would move'), true);
  t('DS-1110 and leaves the state folder exactly as it was', `${readFileSync(notNowPath(live), 'utf8') === text} ${snap() === was} ${existsSync(join(live, 'not-this-one'))}`, 'true true false');
  rmSync(live, { recursive: true, force: true });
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
t('DS-1110 migrate --dry-run prints the counts', run(['migrate', '--dry-run']).out.trim(), 'dry run: 0 legacy entries would move to keys by ticket, cause and subject; 0 duplicate lines would be merged; 1 put off after, 0 past their deadline, 0 with no ticket');
{
  run(['add', 'V-9', Q, '--for', '30d']);
  const e = readFileSync(notNowPath(sdir), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.ticket === 'V-9');
  t('DS-1111 AC4 add --for 30d puts it off for thirty days', Math.round((Date.parse(e?.deadline) - Date.parse(e?.at)) / 86400000), 30);
  t('DS-1111 add --for refuses what is not a length', run(['add', 'V-9', Q, '--for', 'soon']).code, 11);
}
// DS-1842: clear --key lifts the entry kept under that key, a needs-you item's (no park) included.
{
  const of = { ticket: 'step:V-10', cause: 'step', subject: '', question: 'step:V-10 step', inputs: { waiting: 'V-11' } };
  const e = addPutOff(putOffEntry({ ...of, at: '2026-12-18T09:00:00.000Z', days: LONG }), sdir);
  t('DS-1842 the question alone is refused with the usage, clearing nothing', `${run(['clear', of.question]).code} ${lookup(readRegister(sdir), of).status}`, '11 put_off');
  const cleared = run(['clear', '--key', e.key]);
  t('DS-1842 clear --key clears that entry, so it is asked again', `${cleared.code} ${/^cleared: /.test(cleared.out)} ${lookup(readRegister(sdir), of).status}`, '0 true ask');
  t('DS-1842 clear --key of a key the register does not hold is refused', run(['clear', '--key', e.key]).code, 11);
  t('DS-1842 clear --key with a question as well is refused with the usage', run(['clear', '--key', e.key, 'V-7', Q]).code, 11);
}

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
