// suite: idle hours (each repo's hours a week with no worker running while a ticket was stuck, in half-hour slots)
// layer: L1
// covers: desk/bin/idle-hours.mjs desk/bin/pass-metrics.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { idleFrom, idleWeeks } from '../desk/bin/idle-hours.mjs';
import { runningSince } from '../desk/bin/pass-metrics.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
// Wednesday; its week starts on Monday 7 December.
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const at = (time) => Date.parse(`2026-12-${time}:00.000Z`);
const pass = (time, running) => ({ at: at(time), running });
const stuck = (from, to = null) => ({ key: 'V-1', start: new Date(at(from)).toISOString(), end: to && new Date(at(to)).toISOString() });
const OPEN = [stuck('01T00:00')];
const weeks = (batches, intervals = OPEN, o = {}) => idleWeeks({ batches, intervals, now: NOW, tz: 'UTC', ...o });
const last = (...a) => { const w = weeks(...a).at(-1); return [w.idle_hours, w.counted_hours]; };

t('six finished weeks and the one in progress, by their Mondays', weeks([]).map((w) => w.week),
  ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
t('only the week in progress is so far', weeks([]).map((w) => w.so_far === true), [false, false, false, false, false, false, true]);

// The slot rule.
t('AC1 a slot with no worker and a stuck ticket is half an hour', last([[pass('08T10:05', 0)]]), [0.5, 0.5]);
t('AC1 the latest pass in the slot counts, whatever order they are read in', last([[pass('08T10:25', 0), pass('08T10:05', 2)]]), [0.5, 0.5]);
t('AC1 a worker at the slot\'s latest pass is not idle', last([[pass('08T10:05', 0), pass('08T10:25', 1)]]), [0, 0.5]);
t('AC1 workers are summed over every batch of the repo', last([[pass('08T10:25', 0)], [pass('08T10:05', 1)]]), [0, 0.5]);
t('AC1 every batch at 0 is one idle slot, not one per batch', last([[pass('08T10:25', 0)], [pass('08T10:05', 0)]]), [0.5, 0.5]);
t('AC1 no worker and nothing stuck is counted, not idle', last([[pass('08T10:05', 0)]], [stuck('01T00:00', '08T10:00')]), [0, 0.5]);
t('AC1 an interval closed at the pass is not open at it, one opened at it is',
  [last([[pass('08T10:05', 0)]], [stuck('01T00:00', '08T10:05')]), last([[pass('08T10:05', 0)]], [stuck('01T00:00', '02T00:00'), stuck('08T10:05')])], [[0, 0.5], [0.5, 0.5]]);
t('the slot still running is left out until it ends', last([[pass('09T11:45', 0), pass('09T12:00', 0)]]), [0.5, 0.5]);

// A slot with no pass is left out: neither idle nor busy.
t('a slot no pass ran in is left out, not carried from the pass before', last([[pass('08T10:05', 0), pass('08T12:05', 1)]]), [0.5, 1]);
const gap = weeks([[pass('08T10:05', 0)]]);
t('AC3 a week with no pass is no data with why, not 0', gap[5], { week: '2026-11-30', idle_hours: null, counted_hours: 0, reason: 'no pass ran in it' });
t('AC3 a week with passes and nothing idle is 0, not no data', last([[pass('08T10:05', 1)]]), [0, 0.5]);
t('a week before any stuck ticket was recorded is no data', weeks([[pass('02T10:05', 0), pass('08T10:05', 0)]], [stuck('07T00:00')]).slice(5).map((w) => [w.idle_hours, w.reason ?? null]),
  [[null, 'no stuck time was recorded by then'], [0.5, null]]);

// A slot falls in the week of its local day: 23:30 UTC on Sunday is Monday in Paris.
const sunday = [[pass('06T23:35', 0)]];
t('a slot falls in its week in the time zone given', ['UTC', 'Europe/Paris'].map((tz) => weeks(sunday, OPEN, { tz }).slice(5).map((w) => w.idle_hours)), [[0.5, null], [null, 0.5]]);

// The passes are read from the batch's passes.jsonl.
const state = scratch('idle-hours-');
const line = (time, running) => JSON.stringify({ at: new Date(at(time)).toISOString(), repo: 'acme__web', batch: null, running });
writeFileSync(join(state, 'passes.jsonl'), `${[line('01T10:00', 3), line('08T10:00', 0), 'not json', JSON.stringify({ at: '2026-12-08T10:10:00.000Z' }), line('08T10:20', 2)].join('\n')}\n{"at":"2026-12-08T1`);
t('runningSince: each pass since the time given, a torn line or one with no count skipped', runningSince(state, at('08T00:00')), [pass('08T10:00', 0), pass('08T10:20', 2)]);
t('runningSince: none for a batch with no file', runningSince(join(state, 'none'), 0), []);
// A pass's own count leaves out its cloud sessions, which are recorded beside it.
const cloudLine = (time, running, cloud) => JSON.stringify({ ...JSON.parse(line(time, running)), cloud_running: cloud });
const clouded = scratch('idle-hours-cloud-');
writeFileSync(join(clouded, 'passes.jsonl'), `${[line('08T10:00', 0), line('08T11:00', 1), cloudLine('08T12:00', 0, 2), cloudLine('08T13:00', 0, 0)].join('\n')}\n`);
const read = (cloud) => runningSince(clouded, at('08T00:00'), cloud);
t('runningSince adds the cloud sessions where asked, a line without them unknown in a repo that uses them', [undefined, { used: true }, { used: false }].map((c) => read(c).map((p) => p.running)), [[0, 1, 0, 0], [null, null, 2, 0], [0, 1, 2, 0]]);
t('an hour with only cloud workers running is not idle, and one that did not record them is left out', last([read({ used: true })]), [0.5, 1]);
t('a repo with no cloud workers counts every pass, as before', last([read({ used: false })]), [1, 2]);
t('a slot is left out when any batch in it did not record them', last([[pass('08T10:05', null)], [pass('08T10:10', 0)]]), [null, 0]);
t('a week whose passes all lack them says so', weeks([[pass('08T10:05', null)]]).at(-1).reason, 'its passes did not record cloud sessions');
t('idleFrom is before the first week shown in any time zone', idleFrom(NOW) < Date.parse('2026-10-25T10:00:00.000Z'), true);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
