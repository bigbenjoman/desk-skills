// suite: person in use (the rows and their defaults, input idle time per OS, what processes other than desk's hold, the mode switching on and off, placement at start)
// layer: L1
// covers: desk/bin/person-use.mjs desk/bin/machine.mjs desk/bin/pass/shared.mjs desk/bin/pass/report.mjs
// person-use.mjs on fixture `ps` output and a fixed clock; the machine profile's row checks; the
// placement rule by itself, and the pass's hold it records (desk-q's line and place are in
// test_desk_q_eta.mjs, the pass's in test_pass_spawns_recovery.sh).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { personUseRows, parsePs, othersHold, overThreshold, nextMode, modeHolds, readProcs, modeLine, parseIdle, idleSources, readIdle, sampleBaseline, baselineOf, baselineFormulaLine, useCap, storedCap } from '../desk/bin/person-use.mjs';
import { benchSettingError, benchWhy } from '../desk/bin/machine.mjs';
import { placeAtStart, cloudAble, startsInCloud, fromCloudPr } from '../desk/bin/pass/shared.mjs';
import { heldText, holdOf } from '../desk/bin/pass/report.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const S = scratch('person-use-');

// AC3 the rows: unset, each defaults from the profile's memory and cores; set, each is read; set wrong,
// its default, said.
{
  const get = (rows) => (k) => rows[k] ?? null;
  const d = personUseRows(get({ 'memory-gb': '64', 'cpu-cores': '16', 'person-use': 'on' }));
  t('issue-1587 AC3 unset rows default from the profile (64 GB, 16 cores)', [d.on, d.baselineGb, d.baselineCpu, d.overGb, d.overCpu, d.floor, d.calmMin], [true, 9.6, 0.8, 6.4, 4, 1, 10]);
  t('issue-1587 AC3 with no hardware rows, the fallbacks', (({ baselineGb, baselineCpu, overGb, overCpu }) => [baselineGb, baselineCpu, overGb, overCpu])(personUseRows(get({}))), [2, 0.5, 2, 1]);
  const set = personUseRows(get({ 'memory-gb': '64', 'cpu-cores': '16', 'person-baseline-gb': '12', 'person-use-gb': '3', 'person-use-floor': '2', 'person-use-calm-min': '5' }));
  t('issue-1587 AC3 set rows are read', [set.baselineGb, set.overGb, set.floor, set.calmMin], [12, 3, 2, 5]);
  const bad = personUseRows(get({ 'memory-gb': '64', 'person-use-floor': '1.5', 'person-use': 'on' }));
  t('issue-1587 AC3 a row set wrong reads as its default, and says so', [bad.floor, bad.on, bad.problems], [1, true, ['`person-use-floor` is "1.5": read as 1']]);
  const maybe = personUseRows(get({ 'memory-gb': '64', 'person-use-floor': '1.5', 'person-use': 'maybe' }));
  t('DS-1058 AC4 a person-use row set wrong reads as off, and only that row is said', [maybe.on, maybe.problems], [false, ['`person-use` is "maybe": want on or off; read as off']]);
  t('DS-1058 AC1 no person-use row is off, and says nothing, whatever the other rows hold', (({ on, problems }) => [on, problems])(personUseRows(get({ 'memory-gb': '64', 'person-use-floor': '1.5' }))), [false, []]);
  t('DS-1058 AC4 off turns it off', (({ on, problems }) => [on, problems])(personUseRows(get({ 'person-use': 'off' }))), [false, []]);
  t('DS-1058 AC3 on turns it on', personUseRows(get({ 'person-use': 'on' })).on, true);
  t('issue-1587 AC3 desk-env machine set checks each row', [benchSettingError('person-use-gb', '4'), benchSettingError('person-use-floor', '1'), benchSettingError('person-use', 'on'), benchSettingError('person-use-gb', '0')],
    [null, null, null, '`person-use-gb` is "0": want a number of GB over 0']);
  t('DS-1058 AC5 the person-use row\'s description says it is off when unset', /; off when unset$/.test(benchWhy('person-use')), true);
}

// DS-1504: the local cap while in use loses only the workers the person's measured use leaves no room
// for, never under person-use-floor, whose default is half the worker cap.
{
  const get = (rows) => (k) => rows[k] ?? null;
  t('DS-1504 AC2 person-use-floor unset is half the worker cap, rounded down', personUseRows(get({ 'autopilot-concurrency': '2 / 7' })).floor, 3);
  t('DS-1504 AC2 and at least 1', personUseRows(get({ 'autopilot-concurrency': '1 / 1' })).floor, 1);
  t('DS-1504 AC2 with no worker cap, 1', personUseRows(get({})).floor, 1);
  // The machine the ticket was seen on: 23 GB, 16 cores, a worker cap of 7, the baseline rows unset.
  const machine = { 'person-use': 'on', 'memory-gb': '23', 'cpu-cores': '16', 'autopilot-concurrency': '2 / 7' };
  const rows = personUseRows(get(machine));
  const at = (held) => useCap(rows, { workerCap: 7, memGb: 23, cores: 16, held });
  // AC4, the recurrence check: a terminal's worth of use over the baseline, memory to spare.
  const light = at({ gb: rows.baselineGb + 0.5, cpu: rows.baselineCpu + 0.5 });
  t('DS-1504 AC1 AC4 light use with memory to spare keeps every worker the ceiling fits (6 of 7 at 3 GB under 19.5 GB), not the floor', [light.fit, light.cap], [6, 6]);
  t('DS-1504 AC1 the line gives the figures', light.why, 'this computer fits 6 of its 7 worker(s) beside your use (0.5 GB of use and 3 GB a worker under the 19.5 GB ceiling, 0.5 of 15.2 cores in use), never under person-use-floor 3');
  t('DS-1504 AC1 heavier memory use removes the workers it displaces', at({ gb: rows.baselineGb + 7, cpu: rows.baselineCpu }).cap, 4);
  t('DS-1504 AC1 so does heavy CPU use', at({ gb: rows.baselineGb, cpu: rows.baselineCpu + 8 }).fit, 3);
  t('DS-1504 AC1 and never below person-use-floor', [at({ gb: 22, cpu: 15 }).fit, at({ gb: 22, cpu: 15 }).cap], [0, 3]);
  t('DS-1504 AC1 with no reading, or no memory-gb and cpu-cores rows, the floor alone holds',
    [useCap(rows, { workerCap: 7, memGb: 23, cores: 16, held: null }), useCap(rows, { workerCap: 7, memGb: NaN, cores: NaN, held: { gb: 1, cpu: 0 } })],
    [{ fit: null, cap: 3, why: null }, { fit: null, cap: 3, why: null }]);
  // AC5: desk-q's cap reads person-use-floor now, beside the fit the pass recorded.
  const rec = { on: true, floor: 1, fit: 2 };
  t('DS-1504 AC5 a stored mode shows the floor set since it was written', [storedCap(rec, get({ 'person-use-floor': '4' })), storedCap(rec, get({ 'person-use-floor': '1' })), storedCap({ on: true, floor: 1 }, get({}))], [4, 2, 1]);
}

// AC3 what processes other than desk's hold: a worker's tree (its dev server and test run under it), the
// pass asking and its parents, and anything naming desk's bin or a worktree are desk's.
const PS = [
  '    1     0   10000  0.0 /sbin/init',
  '  100     1 2097152 40.0 /Applications/IDE.app/ide',
  '  101     1 1048576 60.0 /usr/bin/browser --tab',
  '  200     1   20000  0.0 bash -c "$@"; rc=$? desk-worker claude -p go',
  '  201   200 4194304 90.0 claude -p go --settings /h/.desk-autopilot/workers/K-1.json',
  '  202   201 3145728 80.0 node next dev --port 3100',
  '  203   201 2097152 95.0 node vitest run',
  '  300     1   50000  1.0 node /h/.claude/skills/desk/bin/supervisor.mjs tick',
  '  301   300   40000  2.0 node /h/.claude/skills/desk/bin/pass.mjs',
  '  400     1 1048576 30.0 node /repo-worktrees/K-2/node_modules/.bin/next dev',
].join('\n');
{
  const procs = parsePs(PS);
  t('issue-1587 AC3 ps lines parse', [procs.length, procs[1]], [10, { pid: 100, ppid: 1, kb: 2097152, cpu: 40, cmd: '/Applications/IDE.app/ide' }]);
  t('issue-1587 AC3 only the IDE and browser count: workers, their servers and tests, desk itself and worktrees do not',
    othersHold(procs, { marks: ['/h/.claude/skills/desk/bin', '/repo-worktrees'], self: 301 }), { gb: 3, cpu: 1, procs: 2 });
  t('issue-1587 AC3 without the marks, desk\'s own processes would count', othersHold(procs, {}).procs, 5);
  const file = join(S, 'ps.txt');
  writeFileSync(file, PS);
  t('issue-1587 AC3 AUTOPILOT_PERSON_USE_PS stands in for ps', readProcs({ AUTOPILOT_PERSON_USE_PS: file }).length, 10);
}

// AC3 the mode: on at once while over the threshold, off only after calm-min minutes under it.
{
  const rows = personUseRows((k) => ({ 'person-use': 'on', 'memory-gb': '64', 'cpu-cores': '16', 'person-baseline-gb': '8', 'person-baseline-cpu': '1', 'person-use-gb': '4', 'person-use-cpu': '2', 'person-use-calm-min': '10' })[k] ?? null);
  const quiet = { gb: 9, cpu: 1.5 }, busy = { gb: 14, cpu: 1.5 }, hot = { gb: 9, cpu: 4 };
  t('issue-1587 AC3 under the threshold is not use', overThreshold(quiet, rows).over, false);
  t('issue-1587 AC3 memory over baseline + person-use-gb is use, and says by how much', overThreshold(busy, rows), { over: true, why: 'other processes hold 14 GB, 6 over the 8 GB baseline (person-use-gb 4)' });
  t('issue-1587 AC3 so is CPU over baseline + person-use-cpu', overThreshold(hot, rows).over, true);
  const at = (m) => new Date(Date.UTC(2026, 10, 27, 9, m)).toISOString();
  const on = nextMode(null, busy, rows, at(0));
  t('issue-1587 AC3 the mode switches on at the first reading over it', [on.on, on.since], [true, at(0)]);
  const calm1 = nextMode(on, quiet, rows, at(1));
  t('issue-1587 AC3 under it again, the mode stays on, counting from then', [calm1.on, calm1.since, calm1.calm_since], [true, at(0), at(1)]);
  const busyAgain = nextMode(calm1, busy, rows, at(5));
  t('issue-1587 AC3 back over it, the calm count starts again', [busyAgain.on, busyAgain.calm_since], [true, null]);
  const calm2 = nextMode(nextMode(busyAgain, quiet, rows, at(6)), quiet, rows, at(15));
  t('issue-1587 AC3 nine minutes under it is not enough', calm2.on, true);
  const off = nextMode(calm2, quiet, rows, at(16));
  t('issue-1587 AC3 the cap comes back once it has stayed under for person-use-calm-min', [off.on, off.why], [false, 'no input idle time on this computer, so memory and CPU decide: under the threshold for 10 min']);
  t('issue-1587 AC3 no reading keeps the mode as it was', nextMode(on, null, rows, at(2)).on, true);
  t('issue-1587 AC3 with person-use off, the mode is off', nextMode(on, busy, { ...rows, on: false }, at(2)).on, false);

  // Input idle time, where it can be read, decides alone.
  const away = nextMode(on, busy, rows, at(3), 6 * 60);
  t('DS-1059 AC1 no input for longer than person-idle-min: off at once, whatever memory and CPU read',
    [away.on, away.since, away.why], [false, null, 'no keyboard or mouse input for 6 min, past person-idle-min 5']);
  t('DS-1059 AC1 off with the calm count of an earlier fallback reading cleared too', nextMode(calm1, hot, rows, at(3), 3600).calm_since, null);
  const here = nextMode(null, quiet, rows, at(4), 40);
  t('DS-1059 AC2 input within person-idle-min: on, naming input as the reason, however little memory and CPU hold',
    [here.on, here.since, here.why], [true, at(4), 'keyboard or mouse input 40 s ago, within person-idle-min 5']);
  t('DS-1059 AC2 staying on keeps the time it went on', nextMode(here, quiet, rows, at(6), 130).since, at(4));
  t('DS-1059 AC2 minutes once past one', nextMode(null, null, rows, at(4), 4 * 60 + 59).why, 'keyboard or mouse input 4 min ago, within person-idle-min 5');
  const fb = nextMode(null, busy, rows, at(5), null);
  t('DS-1059 AC3 no idle time: memory and CPU decide, and the reason says it is the fallback',
    [fb.on, fb.why], [true, 'no input idle time on this computer, so memory and CPU decide: other processes hold 14 GB, 6 over the 8 GB baseline (person-use-gb 4)']);
  t('DS-1059 AC3 nor a process reading: the mode stays as it was, said as the fallback',
    [nextMode(on, null, rows, at(5), null).on, nextMode(on, null, rows, at(5), null).why], [true, 'no input idle time on this computer, so memory and CPU decide, and this computer\'s processes could not be read']);
}

// AC4 person-idle-min: 5 unset, read where set, its default where set wrong.
{
  const rows = (o) => personUseRows((k) => ({ 'person-use': 'on', ...o })[k] ?? null);
  t('DS-1059 AC4 person-idle-min unset reads as 5', rows({}).idleMin, 5);
  t('DS-1059 AC4 set, it is read', rows({ 'person-idle-min': '2.5' }).idleMin, 2.5);
  t('DS-1059 AC4 set wrong, 5 and said', (({ idleMin, problems }) => [idleMin, problems])(rows({ 'person-idle-min': '0' })), [5, ['`person-idle-min` is "0": read as 5']]);
  t('DS-1059 AC4 desk-env machine set checks it', [benchSettingError('person-idle-min', '5'), benchSettingError('person-idle-min', '0')], [null, '`person-idle-min` is "0": want a number of minutes over 0']);
}

// AC5 each OS's idle reading, parsed from its tool's output.
{
  const IOREG = [
    '+-o Root  <class IORegistryEntry, id 0x100000100, retain 31>',
    '  +-o IOResources  <class IOResources, id 0x100000110, registered, matched, active, busy 0 (0 ms), retain 52>',
    '    +-o IOHIDSystem  <class IOHIDSystem, id 0x10000052f, registered, matched, active, busy 0 (0 ms), retain 26>',
    '    | {',
    '    |   "IOClass" = "IOHIDSystem"',
    '    |   "HIDIdleTime" = 372514208',
    '    |   "HIDParameters" = {"HIDClickTime"=500000000,"HIDKeyRepeat"=83333333}',
    '    | }',
  ].join('\n');
  const now = Date.UTC(2026, 10, 28, 9, 0);
  t('DS-1059 AC5 macOS ioreg HIDIdleTime is nanoseconds', parseIdle('ioreg', IOREG), 0.372514208);
  t('DS-1059 AC5 macOS: the least where several IOHIDSystem entries show one', parseIdle('ioreg', `${IOREG}\n    |   "HIDIdleTime" = 125000000000`), 0.372514208);
  t('DS-1059 AC5 macOS: no HIDIdleTime is no reading', parseIdle('ioreg', '+-o Root  <class IORegistryEntry>'), null);
  t('DS-1059 AC5 Windows GetLastInputInfo is milliseconds', parseIdle('windows', '183250\r\n'), 183.25);
  t('DS-1059 AC5 Windows: nothing printed is no reading', parseIdle('windows', '\r\n'), null);
  t('DS-1059 AC5 Linux xprintidle is milliseconds', parseIdle('xprintidle', '7200\n'), 7.2);
  t('DS-1059 AC5 Linux logind IdleHint=no is input now', parseIdle('logind', 'IdleHint=no\nIdleSinceHint=1764319000000000\n', now), 0);
  t('DS-1059 AC5 Linux logind idle since IdleSinceHint (microseconds)', parseIdle('logind', `IdleHint=yes\nIdleSinceHint=${(now - 420_000) * 1000}\n`, now), 420);
  t('DS-1059 AC5 Linux logind idle with no time is no reading', parseIdle('logind', 'IdleHint=yes\nIdleSinceHint=0\n', now), null);

  // Which tool each OS asks, and the first reading taken.
  const kinds = (o) => idleSources(o).map((x) => x[2]);
  t('DS-1059 AC5 the sources per OS: WSL asks Windows, whose keyboard it is',
    [kinds({ platform: 'darwin' }), kinds({ platform: 'win32' }), kinds({ platform: 'linux', wsl: true }), kinds({ platform: 'linux', wsl: false, uid: 501 }), kinds({ platform: 'freebsd' })],
    [['ioreg'], ['windows'], ['windows'], ['xprintidle', 'logind'], []]);
  const outs = { xprintidle: null, loginctl: 'IdleHint=no\n' };
  t('DS-1059 AC3 AC5 Linux without X falls through to logind', readIdle({}, { platform: 'linux', wsl: false, run: (cmd) => outs[cmd] }), { s: 0, kind: 'logind' });
  t('DS-1059 AC3 no source gives a reading: null, so memory and CPU decide', readIdle({}, { platform: 'linux', wsl: false, run: () => { throw new Error('ENOENT'); } }), null);
  const fx = join(S, 'idle.txt');
  writeFileSync(fx, '420\n');
  t('DS-1059 AUTOPILOT_PERSON_IDLE stands in for the reading', readIdle({ AUTOPILOT_PERSON_IDLE: fx }), { s: 420, kind: 'fixture' });
  writeFileSync(fx, 'none\n');
  t('DS-1059 and anything but seconds in it is no reading', readIdle({ AUTOPILOT_PERSON_IDLE: fx }), null);
}

// AC1 AC2 AC3 placement at start, by itself (the spawn loop's cases are in test_pass_spawn_loop.mjs).
{
  t('issue-1587 AC1 cloud_ok makes a ticket cloud-able, and so does an older location=cloud', [cloudAble({ cloud_ok: true }), cloudAble({ location: 'cloud' }), cloudAble({})], [true, true, false]);
  t('issue-1587 AC1 not once its PR is read: what follows runs here', cloudAble({ cloud_ok: true, location: 'cloud', result: { pr: 4 } }), false);
  t('issue-1587 nor once it has started on this computer: its work is in a local worktree', cloudAble({ cloud_ok: true, start_place: { where: 'local' } }), false);
  t('DS-1633 nor one carrying an effort arm, its medium baseline included: a cloud session takes no effort',
    [cloudAble({ cloud_ok: true, levers: { set: [], values: { effort: 'medium' } } }), cloudAble({ cloud_ok: true, levers: { set: ['effort'], values: { effort: 'low' } } })], [false, false]);
  t('issue-1587 a resume of a cloud-able ticket runs here', startsInCloud({ cloud_ok: true, resume: 'pending' }), false);
  t('issue-1689 AC1 a pin to this computer overrides triage\'s runs: cloud, until location=auto clears it (stored as none)',
    [startsInCloud({ cloud_ok: true, location: 'local' }), startsInCloud({ cloud_ok: true, location: null })], [false, true]);
  t('issue-1689 AC3 a ticket moved local after its cloud session opened a PR goes on from that branch on origin; a plain pin is cut afresh',
    [fromCloudPr({ location: 'local', cloud: { pr_at: 'x' } }), fromCloudPr({ location: 'local' }), fromCloudPr({ location: 'cloud', cloud: { pr_at: 'x' } })], [true, false, true]);
  t('issue-1689 with its pin cleared (location=auto, stored as none), a ticket moved local still goes on from its PR branch and never back to the cloud',
    [fromCloudPr({ location: null, cloud_ok: true, cloud: { pr_at: 'x' } }), cloudAble({ location: null, cloud_ok: true, cloud: { pr_at: 'x' } })], [true, false]);
  const p = (o) => placeAtStart({ able: true, cloudRoom: false, localRoom: true, localSpare: true, free: 1, ...o }).where;
  t('issue-1587 AC2 cloud full: a local slot only with one free all last pass, one free now beyond the local-only reserve, and the person away',
    [p({}), p({ localSpare: false }), p({ reserve: 1 }), p({ personUse: true }), p({ localRoom: false, free: 0 })], ['local', null, null, null, null]);
  t('issue-1587 AC1 cloud room: the cloud, whatever the local slots', placeAtStart({ able: true, cloudRoom: true, localRoom: true, localSpare: true, free: 2 }).where, 'cloud');
  t('issue-1587 AC1 local-only: a local slot or a wait for one', [placeAtStart({ able: false, cloudRoom: true, localRoom: true }).where, placeAtStart({ able: false, cloudRoom: true, localRoom: false }).full], ['local', 'local']);
}

t('issue-1587 AC4 / DS-1064 AC4 the mode line, with cloud-able tickets waiting', modeLine(1, { cloud: true }), 'you\'re using this computer: local cap 1, cloud first');
t('DS-1064 AC3 with none waiting, it does not say cloud first', modeLine(1), 'you\'re using this computer: local cap 1');
{
  // The pass's hold once the person-use cap leaves the batch no room while it still had ticket slots.
  const s = (person, more = {}) => ({ spawned: 0, eligible: 1, machine: { room: 1 }, repo: { room: 1 }, concurrency: 3, person, ...more });
  const held = holdOf(s({ cap: 1, room: 0, used: 1, busy: 1, since: '2026-11-28T08:00:00.000Z', slots: 2 }));
  t('DS-1064 AC1 the pass records the person using this computer as the hold, since when, and the command that lifts it',
    [held?.cause, held?.scope, held?.numbers, held?.action?.cmd, heldText(held)],
    ['person', 'batch', { cap: 1, used: 1, busy: 1, since: '2026-11-28T08:00:00.000Z' }, 'desk-env machine set person-use=off',
      'you\'re using this computer: its local cap of 1 is held by this batch\'s 1 local worker(s)']);
  t('DS-1504 the hold gives the cap the pass applied and the workers on the computer holding it',
    heldText(holdOf(s({ cap: 4, room: 0, used: 1, busy: 4, slots: 2 }))), 'you\'re using this computer: its local cap of 4 is held by 4 local worker(s) on it, 1 of them this batch\'s');
  t('DS-1064 not with room under the cap, nor with the mode off', [holdOf(s({ cap: 2, room: 1, used: 1, slots: 2 })), holdOf(s(null))], [null, null]);
  // Turning the mode off would start nothing here, so the hold that binds is said instead.
  t('DS-1064 not with no ticket slot left before the floor, and not over a full machine or repo cap',
    [holdOf(s({ cap: 1, room: 0, used: 3, slots: 0 })), holdOf(s({ cap: 1, room: 0, used: 1, slots: 2 }, { machine: { room: 0, line: 'm' } }))?.cause,
      holdOf(s({ cap: 1, room: 0, used: 1, slots: 2 }, { repo: { room: 0, line: 'r' } }))?.cause].map(String), ['null', 'machine', 'repo-cap']);
  // An audit counts toward the floor but not the batch's own count (as does a borrowed slot over it): the
  // slots the pass gave decide, not the worker count.
  t('DS-1064 a worker count of 2 with a ticket and an audit running and a slot left: still the person hold',
    holdOf(s({ cap: 1, room: 0, used: 2, slots: 1 }, { concurrency: 2 }))?.cause, 'person');
}

// DS-1063 person-use-max-h: past it, the mode stays on from its `since` but is lifted, so the cap returns.
{
  const rows = (o = {}) => personUseRows((k) => ({ 'person-use': 'on', ...o })[k] ?? null);
  t('DS-1063 AC3 person-use-max-h unset reads as 2', rows().maxH, 2);
  t('DS-1063 AC3 set, it is read; set wrong, 2 and said', [rows({ 'person-use-max-h': '4' }).maxH, rows({ 'person-use-max-h': '0' }).problems], [4, ['`person-use-max-h` is "0": read as 2']]);
  t('DS-1063 desk-env machine set checks it', [benchSettingError('person-use-max-h', '3'), benchSettingError('person-use-max-h', '0')], [null, '`person-use-max-h` is "0": want a number of hours over 0']);
  const at = (h) => new Date(Date.UTC(2026, 10, 29, 9) + h * 3_600_000).toISOString();
  const on = nextMode(null, null, rows(), at(0), 30);
  t('DS-1063 AC4 on for less than person-use-max-h: not lifted, so the floor applies', [on.on, nextMode(on, null, rows(), at(2), 30).lifted], [true, false]);
  const past = nextMode(on, null, rows(), at(2.1), 30);
  t('DS-1063 AC1 on for longer than person-use-max-h: still on from the same since, and lifted', [past.on, past.since, past.lifted], [true, at(0), true]);
  t('DS-1063 AC1 the fallback reading over the threshold lifts the same way', nextMode({ on: true, since: at(0), calm_since: null }, { gb: 99, cpu: 0 }, rows({ 'person-baseline-gb': '1', 'person-use-gb': '2' }), at(3)).lifted, true);
  t('DS-1063 a lift lasts the episode: raising person-use-max-h after it keeps the cap back', nextMode(past, null, rows({ 'person-use-max-h': '4' }), at(2.2), 30).lifted, true);
  t('DS-1063 a lift lets go of the floor but the person is still in use, so worker-cap-adjust still never raises',
    [modeHolds(on), modeHolds(past), modeHolds(null)], [{ floor: true, inUse: true }, { floor: false, inUse: true }, { floor: false, inUse: false }]);
  const away = nextMode(past, null, rows(), at(2.2), 600);
  t('DS-1063 once the mode goes off, the lift goes with it, and the next on starts the count again', [away.on, away.lifted, nextMode(away, null, rows(), at(2.3), 10).lifted], [false, false, false]);
}

// DS-1062 measuring the baseline: readings on a fake clock, input seen part way, no idle time.
{
  // idleAt(ms since start) -> seconds since input; gbAt the memory other processes hold at that time.
  const run = (idleAt, gbAt = () => 3, o = {}) => {
    let at = 0; const said = [];
    const r = sampleBaseline({ idle: () => idleAt(at), held: () => ({ gb: gbAt(at), cpu: 1 }), sleep: async (ms) => { at += ms; }, now: () => at, say: (l) => said.push(l), ...o });
    return r.then((x) => ({ ...x, said, end: at }));
  };
  const still = await run((ms) => 30 + ms / 1000, (ms) => (ms < 150_000 ? 3 : 5));
  t('DS-1062 AC1 with no input, 5 min of readings every 10 s', [still.ok, still.readings.length, still.restarts, still.end], [true, 31, 0, 300_000]);
  t('DS-1062 AC1 the baseline is the median plus 10%, at least 0.5 GB and 0.25 cores', baselineOf(still.readings),
    { gb: 5.5, cpu: 1.3, medianGb: 5, medianCpu: 1, marginGb: 0.5, marginCpu: 0.25, n: 31 });
  t('DS-1062 AC1 a margin over the minimum is 10% of the median', (({ gb, cpu, marginGb }) => [gb, cpu, marginGb])(baselineOf([{ gb: 20, cpu: 4 }, { gb: 24, cpu: 4 }, { gb: 22, cpu: 6 }])), [24.2, 4.4, 2.2]);
  t('DS-1062 the margin and sampling are flags', [(await run((ms) => ms / 1000, undefined, { minutes: 1, everyS: 20 })).readings.length, baselineOf([{ gb: 10, cpu: 1 }], { marginPct: 50 }).gb], [4, 15]);
  const moved = await run((ms) => (ms < 60_000 ? 30 + ms / 1000 : (ms - 60_000) / 1000), (ms) => (ms < 60_000 ? 12 : 3));
  t('DS-1062 AC2 input seen while sampling: it restarts, says so, and keeps only the readings after it',
    [moved.ok, moved.restarts, moved.end, moved.readings.length, moved.readings.every((x) => x.gb === 3), moved.said[1]],
    [true, 1, 360_000, 31, true, 'keyboard or mouse input seen: sampling restarts, 5 min from now']);
  t('DS-1062 AC2 a reading a second late is not input', (await run((ms) => 30 + ms / 1000 - (ms % 20_000 ? 1 : 0))).restarts, 0);
  const none = await run(() => null);
  t('DS-1062 AC4 no idle time: it says it cannot tell, with no readings', [none.ok, /^cannot tell idle time/.test(none.why), none.readings], [false, true, undefined]);
  t('DS-1062 AC4 idle time lost part way is no result either', (await run((ms) => (ms < 30_000 ? ms / 1000 : null))).ok, false);
}

// DS-1062 AC3 the pass's line while the baseline is still the formula.
{
  const get = (rows) => (k) => rows[k] ?? null;
  t('DS-1062 AC3 person-use on and both baseline rows unset: the line names the command',
    baselineFormulaLine(get({ 'person-use': 'on', 'memory-gb': '64', 'cpu-cores': '16' })),
    'person in use: person-baseline-gb and person-baseline-cpu are unset, so the baseline (9.6 GB, 0.8 cores) is a formula from this computer\'s memory and cores, not measured: desk-env machine calibrate measures it');
  t('DS-1062 AC3 one row unset names that one', /^person in use: person-baseline-cpu is unset/.test(baselineFormulaLine(get({ 'person-use': 'on', 'person-baseline-gb': '4' }))), true);
  t('DS-1062 AC3 nothing once both are set, or with person-use off',
    [baselineFormulaLine(get({ 'person-use': 'on', 'person-baseline-gb': '4', 'person-baseline-cpu': '1' })), baselineFormulaLine(get({}))], [null, null]);
}

// The desk-env machine calibrate command itself starts a process, so it is in test_machine.mjs (L2).

process.exit(fails ? 1 : 0);
