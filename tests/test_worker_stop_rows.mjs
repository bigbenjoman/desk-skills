// suite: worker stop rows (every ended worker session leaves a stop row in its exit file: one fixture per ending)
// layer: L2
// covers: desk/bin/stop-row.mjs desk/bin/worker-stop.mjs
// stopRowOf reads how a session ended from its markers, the actions the pass took and the ticket as
// the queue then holds it; writeStopRow and recordExit write the row and the wrapper's exit record
// into one exit file without either dropping the other; recordSessionStop writes one for a stopper.
// Scratch directory only.
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { carryWriter, exitedItself, groupLeft, lastWriterHeld, recordExit, stopsFile, writerHeld, writeStopRow, writtenSince } from '../desk/bin/worker-stop.mjs';
import { STOPPED_SHORT } from '../desk/bin/pass/shared.mjs';
import { baseStopRowOf, logMarkersOf, recordBaseStop, recordSessionStop, stopRowOf } from '../desk/bin/stop-row.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const AT = '2026-11-29T10:00:00Z';
const act = (...types) => types.map((type) => (typeof type === 'string' ? { type, key: 'A' } : { key: 'A', ...type }));
const row = (o) => stopRowOf({ at: AT, ...o });
// The fields every row carries, in a fixed order, so one comparison says the whole row.
const shape = (r) => r && j([r.class, r.end_marker_inferred, r.marker, r.reaped, r.host_action, r.owner, r.clears_when]);

// AC1: one fixture per ending the session's own marker names.
t('AC1 done: class, owner and host action from its DONE',
  shape(row({ actions: act('worker-head', 'done'), markers: { done: 'pr=12 jira=Done' }, after: { state: 'done' } })),
  j(['done', false, 'AUTOPILOT_DONE', false, 'record-done', 'desk', null]));
t('AC1 parked on a condition a script reads: clears_when as the pass recorded it, owned by desk',
  shape(row({ actions: act('worker-head', 'park'), markers: { park: 'waits on #7' }, after: { state: 'parked', park: { clears_when: { kind: 'pr-merged', pr: 7 } } } })),
  j(['parked', false, 'AUTOPILOT_PARK', false, 'park', 'desk', { kind: 'pr-merged', pr: 7 }]));
t('AC1 parked on a question: clears_when none, owned by the person',
  shape(row({ actions: act('worker-head', 'park'), markers: { park: 'which copy?' }, after: { state: 'parked', park: { clears_when: { kind: 'none' } } } })),
  j(['parked', false, 'AUTOPILOT_PARK', false, 'park', 'person', { kind: 'none' }]));
t('AC1 parked on issue links to make: a links-made park is the person\'s, though a pass settles it once made',
  shape(row({ actions: act('worker-head', 'park'), markers: { park: 'link DS-1 blocks DS-2' },
    after: { state: 'parked', park: { question: 'link DS-1 blocks DS-2', clears_when: { kind: 'links-made', links: [{ key: 'DS-1', type: 'blocks', other: 'DS-2' }] } } } })),
  j(['parked', false, 'AUTOPILOT_PARK', false, 'park', 'person', { kind: 'links-made', links: [{ key: 'DS-1', type: 'blocks', other: 'DS-2' }] }]));
t('AC1 parked on a lane C condition: an interactive session\'s, so the person\'s',
  row({ actions: act('park'), markers: { park: 'lane C: plan' }, after: { state: 'parked', lane: 'C', park: { question: 'lane C: plan', clears_when: { kind: 'pr-merged', pr: 7 } } } }).owner, 'person');
t('AC1 failed: no marker and no PR, marked failed, owned by the person',
  shape(row({ actions: act('worker-head', 'fail'), markers: {}, after: { state: 'failed' } })),
  j(['failed', true, null, false, 'mark-failed', 'person', null]));
t('a handoff marker: the next stage starts in a fresh session',
  shape(row({ actions: act('worker-head', 'handoff'), markers: { handoff: '4b' }, after: { state: 'triaged', handoff: 'pending', handoff_stage: '4b' } })),
  j(['handoff', false, 'AUTOPILOT_HANDOFF', false, 'start-stage-4b', 'desk', null]));
t('a reboot stop is a handoff to the resumed session',
  shape(row({ actions: act('worker-head', 'set'), markers: { reboot: 'macOS update' }, after: { state: 'triaged', resume: 'reboot' } })),
  j(['handoff', false, 'AUTOPILOT_REBOOT', false, 'resume-reboot', 'desk', null]));
t('a PARK a later DONE supersedes reads as done (logMarkers leaves park unset)',
  row({ actions: act('done'), markers: { done: 'pr=3' }, after: { state: 'done' } }).class, 'done');
{
  // A DONE the pass did not take as the ticket's finish: its row never reads done beside a stage to start.
  const short = act('worker-head', 'decisions', { type: 'park', question: `${STOPPED_SHORT} its worker finished at Stage 4/9` }, 'set', 'send-back');
  const back = row({ actions: short, markers: { done: 'pr=3240' }, after: { state: 'triaged', handoff: 'pending', handoff_stage: 4, early_done: 4 } });
  t('DS-2123 a DONE sent back for stopping short is failed, not done, its stage an explicit retry', j([shape(back), back.retry]), j([j(['failed', false, 'AUTOPILOT_DONE', false, 'start-stage-4', 'desk', null]), 'stopped_short']));
  const fresh = row({ actions: short, markers: { done: 'pr=3240' }, after: { state: 'triaged', early_done: 4 } });
  t('DS-2123 so is one with no handoff to go back to', j([fresh.class, fresh.host_action, fresh.retry]), j(['failed', 'requeue', 'stopped_short']));
  const parked = row({ actions: short.slice(0, -1), markers: { done: 'pr=3240' }, after: { state: 'parked', park: {} } });
  t('DS-2123 one parked for stopping short twice is failed too, with no retry', j([parked.class, parked.host_action, parked.retry ?? null]), j(['failed', 'park', null]));
  const then = row({ actions: act('worker-head', 'then-stage'), markers: { done: 'pr=5' }, after: { state: 'triaged', handoff: 'pending', handoff_stage: '5' } });
  t('DS-2123 a review try whose DONE a further stage follows is a handoff to it', j([then.class, then.marker, then.host_action, then.retry ?? null]), j(['handoff', 'AUTOPILOT_DONE', 'start-stage-5', null]));
}

// AC2: no end marker, so the class is inferred, from the handoff briefing first.
t('AC2 no marker, its handoff briefing written this session: inferred handoff',
  shape(row({ actions: act('worker-head', 'fail'), markers: {}, after: { state: 'failed' }, handoffWritten: true })),
  j(['handoff', true, null, false, 'mark-failed', 'person', null]));
t('AC2 no marker, no handoff, a PR on GitHub: inferred done',
  shape(row({ actions: act('worker-head', 'done'), markers: {}, after: { state: 'done' } })),
  j(['done', true, null, false, 'record-done', 'desk', null]));
t('AC2 no marker, a pass-made park (a lost instruction): failed, never parked',
  row({ actions: act('worker-head', 'park'), markers: {}, after: { state: 'parked', park: { clears_when: null } } }).class, 'failed');
t('AC2 no marker, died while the computer stayed up and queued to resume: killed',
  shape(row({ actions: act('worker-head', 'set'), markers: {}, after: { state: 'triaged', resume: 'pending' } })),
  j(['killed', true, null, false, 'resume-pending', 'desk', null]));
t('AC2 no marker, died and refused a resume: killed, marked failed',
  shape(row({ actions: act('worker-head', { type: 'fail', killed: true }), markers: {}, after: { state: 'failed' } })),
  j(['killed', true, null, false, 'mark-failed', 'person', null]));
t('a usage-limit or budget resume is not a kill',
  row({ actions: act('worker-head', 'set'), markers: {}, after: { state: 'triaged', resume: 'usage' } }).class, 'failed');

// AC3: the reaper's kill.
t('AC3 wedged, killed by the pass and parked: killed, reaped',
  shape(row({ actions: act('set', { type: 'kill', sid: 's' }, 'park', 'report'), markers: {}, after: { state: 'parked', park: { clears_when: null } } })),
  j(['killed', true, null, true, 'park', 'person', null]));
t('AC3 hung after its DONE and killed: still done, and reaped',
  shape(row({ actions: act({ type: 'kill', pid: 9 }, 'worker-head', 'done'), markers: { done: 'pr=4' }, after: { state: 'done' } })),
  j(['done', false, 'AUTOPILOT_DONE', true, 'record-done', 'desk', null]));

t('a maintenance stop of a session already gone, with no pid to end: killed, not reaped',
  shape(row({ actions: act({ type: 'stop', killed: true }), markers: {}, after: { state: 'triaged', resume: 'maintenance' } })),
  j(['killed', true, null, false, 'resume-maintenance', 'desk', null]));

t('a session the pass ended, or saw end, is not left running',
  row({ actions: act({ type: 'kill', pid: 9 }, 'park'), markers: {}, after: { state: 'parked' }, live: true }).left_running, false);
t('a live session the pass parked with no pid to end is marked left running',
  row({ actions: act('set', 'park'), markers: {}, after: { state: 'parked' }, live: true }).left_running, true);
t('a dead session is not left running', row({ actions: act('fail'), markers: {}, after: { state: 'failed' } }).left_running, false);
t('a session still running gets no row', row({ actions: act('set'), markers: {}, after: { state: 'running' } }), null);
t('a ticket missing from the queue gets no row', row({ actions: [], markers: {}, after: undefined }), null);
t('every class a row can take is a stop class', [
  row({ actions: [], markers: { done: 'x' }, after: { state: 'done' } }),
  row({ actions: [], markers: { park: 'x' }, after: { state: 'parked' } }),
  row({ actions: [], markers: {}, after: { state: 'failed' } }),
  row({ actions: [], markers: { handoff: '7' }, after: { state: 'triaged', handoff: 'pending' } }),
  row({ actions: act('kill'), markers: {}, after: { state: 'parked' } }),
].map((r) => r.class).join(' '), 'done parked failed handoff killed');
t('the row is dated', row({ actions: [], markers: {}, after: { state: 'failed' } }).at, AT);

// ---- the exit file -----------------------------------------------------------
const dir = scratch('worker-stop-rows-');
const file = join(dir, 'A.exit.json');
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const KILLED = { class: 'killed', reaped: true };

writeStopRow(file, 's1', KILLED);
t('writeStopRow with no exit file yet writes the session and its row', j(read()), j({ session: 's1', stop: KILLED }));
const history = () => readFileSync(stopsFile(file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('the stop history sits beside the exit file', stopsFile(file), join(dir, 'A.stops.jsonl'));
t('writeStopRow appends the row to the stop history too', j(history()), j([{ session: 's1', ...KILLED }]));
recordExit(file, 's1', 143, AT);
t('the wrapper\'s exit record keeps the stop row the reaper wrote first', j(read()), j({ session: 's1', code: 143, at: AT, stop: KILLED }));
recordExit(file, 's2', 0, AT);
t('a later session\'s exit record drops the earlier session\'s row', j(read()), j({ session: 's2', code: 0, at: AT }));
t('with no row, the record is the one line the wrapper\'s printf writes', readFileSync(file, 'utf8'), `{"session":"s2","code":0,"at":"${AT}"}\n`);
writeStopRow(file, 's2', { class: 'done' });
t('writeStopRow keeps the wrapper\'s code and time for the same session', j(read()), j({ session: 's2', code: 0, at: AT, stop: { class: 'done' } }));
writeStopRow(file, 's3', { class: 'failed' });
t('writeStopRow for another session replaces the earlier record', j(read()), j({ session: 's3', stop: { class: 'failed' } }));
writeFileSync(file, 'not json');
writeStopRow(file, 's4', { class: 'done' });
t('an unreadable exit file is replaced', j(read()), j({ session: 's4', stop: { class: 'done' } }));
t('the history keeps every session\'s row, which the next spawn\'s fresh exit file does not',
  history().map((r) => `${r.session}:${r.class}`).join(' '), 's1:killed s2:done s3:failed s4:done');
{
  // The stop history names the host each attempt started on and the worker policy installed there, from its
  // own start line, so two hosts on different releases stay apart in it.
  const hdir = scratch('worker-stop-hosts-');
  const hfile = join(hdir, 'H.exit.json');
  const start = (session, name, rev) => JSON.stringify({ ticket: 'H', session, desk_commit: null, runner: 'claude', host: { name, policy_revision: rev } });
  writeFileSync(join(hdir, 'H.runs.jsonl'), `${start('h1', 'm5-pro', 'aaaa000011112222')}\n${start('h2', 'm4-pro', null)}\n${JSON.stringify({ ticket: 'H', session: 'h3', desk_commit: null })}\n`);
  for (const s of ['h1', 'h2', 'h3']) writeStopRow(hfile, s, { class: 'done' });
  t('DS-1866 AC1 each stop row names its attempt\'s host and policy revision, and none where its start recorded none',
    readFileSync(stopsFile(hfile), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => `${r.session}:${r.host ?? '-'}:${r.policy_revision ?? '-'}`).join(' '),
    'h1:m5-pro:aaaa000011112222 h2:m4-pro:- h3:-:-');
}

{
  // A session a later start superseded ends late: the exit file is the later session's by then.
  const ldir = scratch('worker-stop-late-');
  const lfile = join(ldir, 'L.exit.json');
  writeFileSync(join(ldir, 'L.runs.jsonl'), ['old', 'new'].map((session) => `${JSON.stringify({ ticket: 'L', session, desk_commit: null })}\n`).join(''));
  recordExit(lfile, 'new', 0, AT);
  recordExit(lfile, 'old', 143, AT);
  writeStopRow(lfile, 'old', KILLED);
  t('DS-1893 AC3 a superseded session\'s late exit and stop row leave its successor\'s record as it was', readFileSync(lfile, 'utf8'), `{"session":"new","code":0,"at":"${AT}"}\n`);
  t('DS-1893 AC3 and its stop row is still in the history', j(readFileSync(stopsFile(lfile), 'utf8').trim().split('\n').map((l) => JSON.parse(l).session)), j(['old']));
}

// The command spawn-worker.sh's wrapper runs.
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'worker-stop.mjs');
writeStopRow(file, 's5', KILLED);
execFileSync('node', [BIN, 'exit', file, 's5', '1', AT]);
t('worker-stop.mjs exit merges the code into the session\'s record', j(read()), j({ session: 's5', code: 1, at: AT, stop: KILLED }));
let rc = 0;
try { execFileSync('node', [BIN, 'exit', file, 's5', 'x'], { stdio: 'ignore' }); } catch (e) { rc = e.status; }
t('worker-stop.mjs exit refuses a code that is not a number', rc, 2);

// writerHeld: why a session's writer is not known to have ended, over a made-up process table.
{
  const pidFile = join(scratch('worker-stop-held-'), 'P.pid');
  writeFileSync(pidFile, '500 s-1\n');
  const p = (pid, ppid, pgid, args) => ({ pid, ppid, pgid, args });
  const held = (rows, o = {}) => writerHeld('s-1', { pidFile, rows: () => rows, ...o });
  t('DS-1870 AC1 a process left in the group a dead wrapper led holds it', held([p(501, 1, 500, 'node x')]), 'pid 501 is left in process group 500, which session s-1 ran in');
  t('DS-1870 AC1 a live wrapper and its child hold it', held([p(500, 1, 500, 'claude --resume s-1'), p(501, 500, 500, 'node x')]), 'pid 500, 501 still runs session s-1');
  t('DS-1870 AC1 a process table that cannot be read holds it', writerHeld('s-1', { pidFile, rows: () => { throw new Error('no ps'); } }), 'the process table could not be read (no ps)');
  t('DS-1870 with every process gone it has ended', held([p(7, 1, 7, 'node y')], { strict: true, users: [] }), null);
  const other = { pidFile: join(dirname(pidFile), 'none.pid') };
  t('DS-1870 a session no pid file names has ended only where that is enough', j([held([], other), held([], { ...other, strict: true, users: [] })]), j([null, 'no record names the process group session s-1 ran in']));
  t('DS-1870 strict, worktree users unread or present hold it', j([held([], { strict: true }), held([], { strict: true, users: [{ pid: 9 }] })]), j(['the processes working in its worktree could not be read', 'pid 9 works in its worktree']));
  t('DS-1870 a wrapper\'s pid given to another process since does not hold it', held([p(500, 1, 500, 'node other'), p(501, 500, 500, 'node x')], { bootMs: 1000 }), null);
  const exit = join(dirname(pidFile), 'P.exit.json');
  const itself = (code) => { recordExit(exit, 's-1', code); return exitedItself(exit, 's-1'); };
  t('DS-1870 only an exit no signal gave, recorded for that session, is its own', j([exitedItself(exit, 's-1'), itself(0), itself(1), itself(137), itself(143), exitedItself(exit, 's-2')]), j([false, true, true, false, false, false]));
  const left = [p(501, 1, 500, 'node other')];
  // lastWriterHeld: the same, for the last session the pid file names, whether or not the queue still does.
  const dir1 = dirname(pidFile);
  const last = (sid, o = {}) => lastWriterHeld(dir1, 'P', sid, { rows: () => left, ...o });
  recordExit(exit, 's-1', 143);
  const why = 'pid 501 is left in process group 500, which session s-1 ran in';
  t('DS-1870 AC1 a killed session\'s leftover holds the branch, named by the queue or not', j([last('s-1'), last(null), last('s-2')]), j([why, why, why]));
  t('DS-1870 AC1 a session the queue names that never wrote a pid file is checked too', last('s-2', { rows: () => [p(9, 1, 9, 'claude --resume s-2')] }), 'pid 9 still runs session s-2');
  t('DS-1870 with nothing left, or no session on record, nothing is held', j([last(null, { rows: () => [] }), lastWriterHeld(dir1, 'none', null, { rows: () => { throw new Error('not read'); } })]), j([null, null]));
  recordExit(exit, 's-1', 0);
  t('DS-1870 one that exited by itself is not held for what it left', last('s-1'), null);
  // carryWriter: a ticket moved to another batch is still held there, and a record from before a restart still reads so.
  recordExit(exit, 's-1', 143);
  const moved = join(scratch('worker-stop-moved-'), 'workers');
  utimesSync(pidFile, 1000, 1000);
  carryWriter(dir1, moved, 'P');
  carryWriter(dir1, moved, 'none');
  t('DS-1870 AC1 a moved ticket\'s leftover process still holds it', lastWriterHeld(moved, 'P', null, { rows: () => left }), why);
  t('DS-1870 its record keeps its time, and one with none carries nothing', j([lastWriterHeld(moved, 'P', null, { rows: () => left, bootMs: 2_000_000 }), readdirSync(moved).sort()]), j([null, ['P.exit.json', 'P.pid']]));
  writeFileSync(pidFile, '500 s-1\n');
  t('DS-1870 a group recorded before a restart is another\'s now', j([held(left, { bootMs: Date.now() + 60_000 }), held(left, { bootMs: 1000 }) != null]), j([null, true]));
}

// groupLeft: what is left of a group whose leader is the run itself, not a wrapper.
{
  const rows = [{ pid: 500, pgid: 500 }, { pid: 501, pgid: 500 }, { pid: 9, pgid: 9 }];
  const left = (o = {}, at = 5000, table = rows) => groupLeft({ id: 500, at }, table, o);
  t('a group whose live leader is the run\'s is all of it, and one whose leader is not is another\'s', j([left({ leads: (r) => r.pid === 500 }), left()]), j([[500, 501], []]));
  t('one whose leader has gone is the run\'s, unless the computer restarted since it was recorded', j([left({ bootMs: 4000 }, 5000, rows.slice(1)), left({ bootMs: 6000 }, 5000, rows.slice(1)), left({ bootMs: 6000 }, null, rows.slice(1))]), j([[501], [], [501]]));
}

// writtenSince: a handoff briefing written since the session's spawn.
const since = join(dir, 'A.settings.json');
const brief = join(dir, 'A.handoff.json');
writeFileSync(since, '{}'); writeFileSync(brief, '{}');
utimesSync(since, 1000, 1000); utimesSync(brief, 2000, 2000);
t('a briefing written after the spawn counts', writtenSince(brief, since), true);
utimesSync(brief, 500, 500);
t('one left by an earlier session does not', writtenSince(brief, since), false);
t('a missing briefing does not', writtenSince(join(dir, 'none.json'), since), false);

// logMarkersOf: a stopper reads a whole log as the pass's logMarkers does, through harvest's markers.
const said = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const logOf = (...texts) => texts.map(said).join('\n');
t('logMarkersOf reads a park the session printed', logMarkersOf(logOf('AUTOPILOT_PARK: which copy?'), {}).park, 'which copy?');
t('logMarkersOf: a DONE after the park supersedes it', j(['park', 'done'].map((k) => logMarkersOf(logOf('AUTOPILOT_PARK: q', 'AUTOPILOT_DONE: pr=3 jira=Done'), {})[k] ?? null)), j([null, 'pr=3 jira=Done']));
t('logMarkersOf: a reboot stop already resumed is spent', logMarkersOf(logOf('AUTOPILOT_REBOOT: update'), { reboot_stops: 1 }).reboot, undefined);
t('logMarkersOf: an unreadable log reads no marker', j(logMarkersOf('', {})), j({ park: undefined, done: undefined, handoff: undefined, reboot: undefined, reboots: 0 }));

// recordSessionStop: the row written into the ticket's exit file in the state folder's workers/.
const state = scratch('worker-stop-state-');
mkdirSync(join(state, 'workers'));
mkdirSync(join(state, 'handoffs'));
const exitOf = () => JSON.parse(readFileSync(join(state, 'workers', 'B.exit.json'), 'utf8'));
const r1 = recordSessionStop(state, 'B', 'sB', { actions: [{ type: 'kill', key: 'B' }], markers: logMarkersOf(logOf('AUTOPILOT_PARK: q'), {}), after: { state: 'parked', park: { clears_when: { kind: 'none' } } } });
t('recordSessionStop writes the row to the ticket\'s exit file and returns it', j(exitOf()), j({ session: 'sB', stop: r1 }));
t('recordSessionStop: a killed parked session', shape(r1), j(['parked', false, 'AUTOPILOT_PARK', true, 'park', 'person', { kind: 'none' }]));
t('recordSessionStop writes nothing while the ticket still runs', recordSessionStop(state, 'B', 'sC', { actions: [], markers: {}, after: { state: 'running' } }), null);
t('and leaves the earlier row', exitOf().session, 'sB');
writeFileSync(join(state, 'workers', 'B.settings.json'), '{}');
utimesSync(join(state, 'workers', 'B.settings.json'), 1000, 1000);
writeFileSync(join(state, 'handoffs', 'B.json'), '{}');
utimesSync(join(state, 'handoffs', 'B.json'), 2000, 2000);
t('recordSessionStop infers a handoff from a briefing written since the spawn',
  recordSessionStop(state, 'B', 'sD', { actions: [], markers: {}, after: { state: 'failed' } }).class, 'handoff');

// baseStopRowOf: a base conflict fix's session, which is no ticket, gets a row from what became of its try.
const base = (o) => baseStopRowOf({ at: AT, ...o });
const said2 = (...ks) => logOf(...ks.map((k) => `${k}: x`));
t('DS-1219 a try that finished: done, record-done, desk',
  shape(base({ outcome: 'finished: pushed', log: said2('AUTOPILOT_DONE') })), j(['done', false, 'AUTOPILOT_DONE', false, 'record-done', 'desk', null]));
t('DS-1219 a try whose push landed with no marker: inferred done, record-done',
  shape(base({ outcome: 'ended with no marker', extra: { landed: true } })), j(['done', true, null, false, 'record-done', 'desk', null]));
t('DS-1219 a try that parked: parked, park, the person\'s',
  shape(base({ outcome: 'parked: which side?', log: said2('AUTOPILOT_PARK') })), j(['parked', false, 'AUTOPILOT_PARK', false, 'park', 'person', null]));
t('DS-1219 a park only on the busy test lock is desk\'s, its next try starting from it',
  base({ outcome: 'parked: lock', extra: { lock_wait: true }, log: said2('AUTOPILOT_PARK') }).owner, 'desk');
t('DS-1219 its last end marker wins, as baseFixOutcome reads it',
  base({ outcome: 'finished: pushed', log: said2('AUTOPILOT_PARK', 'AUTOPILOT_DONE') }).marker, 'AUTOPILOT_DONE');
t('DS-1219 AC3 a try that died with no end marker: inferred failed, mark-failed, the person\'s',
  shape(base({ outcome: 'ended with no marker' })), j(['failed', true, null, false, 'mark-failed', 'person', null]));
t('DS-1219 AC3 a wedged try the pass killed: inferred killed, reaped',
  shape(base({ outcome: 'was stopped as wedged, with no output for 6 passes', reaped: true })), j(['killed', true, null, true, 'mark-failed', 'person', null]));
t('DS-1219 a try that could not be resumed: killed, mark-failed',
  shape(base({ outcome: 'could not be resumed after it was stopped for the maintenance window: x', killed: true })), j(['killed', true, null, false, 'mark-failed', 'person', null]));
t('DS-1219 a try ended because new work moved off its login is desk\'s',
  base({ outcome: 'exited at the weekly usage limit … so it ends', extra: { usage_moved: true } }).owner, 'desk');
t('DS-1219 stopped for the maintenance window: killed, reaped, resume-maintenance',
  shape(base({ resume: 'maintenance', reaped: true })), j(['killed', true, null, true, 'resume-maintenance', 'desk', null]));
t('DS-1219 exited at a usage limit it waits on: resume-usage, not a kill',
  shape(base({ resume: 'usage' })), j(['failed', true, null, false, 'resume-usage', 'desk', null]));
t('DS-1219 every base row is a stop class',
  [['finished: x', ''], ['parked: x', said2('AUTOPILOT_PARK')], ['ended with no marker', '']].map(([outcome, log]) => base({ outcome, log }).class).join(' '), 'done parked failed');
t('DS-1219 a handoff after a DONE naming its PR still reads done, as a ticket\'s log does',
  base({ outcome: 'finished: pushed', log: logOf('AUTOPILOT_DONE: pr=12', 'AUTOPILOT_HANDOFF: 7') }).class, 'done');
t('DS-1219 a park with no PARK marker is never parked, as for a ticket', base({ outcome: 'parked: x' }).class, 'failed');

// recordBaseStop, into the base fix's exit file in a feature batch's state folder (AC1) and the
// standing batch's (AC2), keeping the wrapper's record.
for (const [label, sub, key] of [['AC1 a feature batch', join('batches', 'DS-691'), 'base-feat-DS-691-desk-app'], ['AC2 the standing batch', '', 'base-feat-y']]) {
  const root = scratch('worker-stop-base-');
  const st = join(root, sub);
  const bfile = join(st, 'workers', `${key}.exit.json`);
  mkdirSync(dirname(bfile), { recursive: true });
  recordExit(bfile, 'sid-b', 0, AT);
  const r = recordBaseStop(st, key, 'sid-b', { outcome: 'finished: pushed', log: said2('AUTOPILOT_DONE') });
  const e = JSON.parse(readFileSync(bfile, 'utf8'));
  t(`DS-1219 ${label}: the base fix's exit file gains its stop row beside the wrapper's record`, j([e.session, e.code, e.at, e.stop?.class, e.stop?.host_action]), j(['sid-b', 0, AT, 'done', 'record-done']));
  t(`DS-1219 ${label}: and returns it`, r?.class, 'done');
  const again = recordBaseStop(st, key, 'sid-b', { outcome: 'finished: pushed', log: said2('AUTOPILOT_DONE') });
  t(`DS-1219 ${label}: the same row for the same session is not written twice`, j([again, readFileSync(stopsFile(bfile), 'utf8').trim().split('\n').length]), j([null, 1]));
}
{
  const st = scratch('worker-stop-base-dead-');
  mkdirSync(join(st, 'workers'));
  const bfile = join(st, 'workers', 'base-feat-z.exit.json');
  recordExit(bfile, 'sid-d', 1, AT);
  recordBaseStop(st, 'base-feat-z', 'sid-d', { outcome: 'ended with no marker', log: '' });
  const e = JSON.parse(readFileSync(bfile, 'utf8'));
  t('DS-1219 AC3 a base fix session that died with no end marker: the class inferred, marked so', j([e.code, e.stop.class, e.stop.end_marker_inferred]), j([1, 'failed', true]));
  recordBaseStop(st, 'base-feat-z', 'sid-d', { resume: 'usage' });
  t('DS-1219 a different host action for the same session is written', JSON.parse(readFileSync(bfile, 'utf8')).stop.host_action, 'resume-usage');
  t('DS-1219 no session, no row', recordBaseStop(st, 'base-feat-z', null, { outcome: 'x' }), null);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
