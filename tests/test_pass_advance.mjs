// suite: pass phase: advance running tickets and the usage limit (the decisions, and the generator runner)
// layer: L1
import {
  parkApproval,
  parkFileFault,
} from '../desk/bin/batch-state.mjs';
import { saveAnswer } from '../desk/bin/briefing.mjs';
import {
  parkQuestion,
  withCodexSessions,
} from '../desk/bin/codex-worker.mjs';
import { answers } from '../desk/bin/decider.mjs';
import { workerLive } from '../desk/bin/desk-q-audit.mjs';
import {
  alreadyFixedIn,
  budgetStop,
  startFailure,
} from '../desk/bin/harvest.mjs';
import {
  REBOOT,
  decideAdvance,
  decideUsageLimit,
  logMarkers,
} from '../desk/bin/pass/advance.mjs';
import { listOf } from '../desk/bin/pass/causes.mjs';
import { nextWaits } from '../desk/bin/pass/deadlines.mjs';
import { verdictClean } from '../desk/bin/pass/done-verdict.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import {
  BUDGET_RESUME_USD,
  UPLOAD_STEP,
  registryView,
} from '../desk/bin/pass/shared.mjs';
import {
  endpointLimitLine,
  resetText,
} from '../desk/bin/usage-limit.mjs';
import { waitOnly } from '../desk/bin/worker-cost.mjs';
import { workerProcs } from '../desk/bin/worker-stop.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const HOUR = 3600_000;
// A worker's log: stream-json events, and the harvested output `h` the decision reads its markers from.
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const RESULT = { type: 'result', subtype: 'success' };
const logOf = (key, h, events, { mtimeMs = NOW - HOUR } = {}) => {
  const text = `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;
  const raw = Buffer.from(text);
  return { path: `/state/logs/${key}.log`, h, raw, text, size: raw.length, mtimeMs };
};
// Its progress as the last pass read it, which the stub read below answers unchanged.
const HEAD = 'a'.repeat(40);
const PROGRESS = { head: HEAD, pushed: HEAD };
const ticket = (key, fields = {}) => ({ key, state: 'running', branch: `fix/${key}`, session_id: `sid-${key}`, progress_at: new Date(NOW - HOUR).toISOString(), progress_sha: PROGRESS, ...fields });
// The registry: `sessions` live, or unread.
const snap = (tk, log, { sessions = [], read = true, upload = true } = {}) => ({
  t: tk, log, registry: registryView(read ? { live: sessions } : { why: 'claude agents failed' }), now: NOW, stateDir: '/state',
  resume: { row: 'Resume a killed worker (times)', limit: 2, bad: null }, bootMs: NOW - 24 * HOUR,
  upload: { allowed: upload, perm: upload ? 'yes' : 'ask', key: 'pr-images', command: '/bin/upload-images.mjs' },
  read: { branch: 'main', checkout: '/state/live-read-checkout' },
});

// The runner with stub handlers: each read answers from `answers` (a value, or a function of the
// action), else from what the pass reads when nothing is there.
const READS = {
  'open-pr': '', 'open-pr-naming': '', 'suite-wait': null, 'build-park': null, 'merge-park': null, shots: [], 'same-pairs': [], cells: null, 'open-question': null,
  'settle-links': [], 'live-read': null, 'host-action': null, 'clears-when': { kind: 'none' }, register: { inputs: {}, status: 'new' }, recommends: null, 'ask-gate': null,
  'refuse-lease': false, lifted: false, outage: false, 'exit-code': null, uncommitted: null, approval: { approve: null, missing: null }, 'pr-owner': null,
  'pr-verdict': null, 'park-file': null, 'session-procs': null, progress: PROGRESS, 'pr-conflict': null, 'move-login': null, 'step-label': null,
  'send-back': true, 'clean-at-head': false,
};
const WRITES = ['set', 'report', 'cloud', 'note', 'finding', 'hold', 'kill', 'park', 'upload', 'worker-head', 'done', 'park-links', 'keep-links', 'decisions', 'handoff', 'fail', 'keep-holds', 'usage-hold'];
const parksSeen = []; // every park the cases below make
function drive(decide, s, answers = {}) {
  const handlers = Object.fromEntries([...Object.keys(READS), ...WRITES].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'advance', snapshot: () => s, decide, handlers, report });
  parksSeen.push(...actions.filter((x) => x.type === 'park'));
  return { actions, failed: report.failed };
}
const advance = (s, answers) => drive(decideAdvance, s, answers).actions;
const types = (as) => as.map((a) => a.type);
// A waiting line's list is the one its cause says, as pass.mjs's report handler puts it (pass/causes.mjs).
const listIs = (a) => (a.list === 'waiting' || a.list === 'waits' ? listOf(a.cause) : a.list);
const lines = (as, list) => as.filter((a) => a.type === 'report' && (!list || listIs(a) === list)).map((a) => a.line);
const sets = (as) => as.filter((a) => a.type === 'set').flatMap((a) => a.fields);
// What moves a ticket on: anything but a read, or the liveness count (log_bytes, idle_passes, output_at).
const LIVENESS = /^(log_bytes|idle_passes|suite_wait_since|suite_hold_ended|output_at)=/;
const moves = (as) => as.filter((a) => !Object.hasOwn(READS, a.type) && !(a.type === 'set' && a.fields.every((f) => LIVENESS.test(f))));
// What marks a ticket finished, or starts it again.
const FINISHES = new Set(['done', 'fail', 'park', 'handoff', 'kill', 'worker-head', 'park-links']);
const finishes = (as) => as.filter((a) => FINISHES.has(a.type) || (a.type === 'set' && a.fields.some((f) => /^(state|resume)=/.test(f))));

// AC4: a running ticket with no log yet gets no action. A cloud session has no log here either.
t('AC4 a running ticket with no log yet gets no action', j(advance(snap(ticket('A'), null))), '[]');
t('a cloud session is advanced from its PR, not a log', j(advance(snap(ticket('A', { location: 'cloud', cloud: { started: 'x' } }), null))), j([{ type: 'cloud', key: 'A' }]));
t('a local worker on a cloud ticket\'s PR, as its spawn leaves it (no result), is not read as the cloud session again', j(advance(snap(ticket('A', { location: 'cloud', cloud: { started: 'x', pr_at: 'y' }, result: null, fix: { kind: 'checks', started: 'z' } }), null))), j([]));

// DS-1553: a start that never came up (no pid, no worker log, no registry entry or process for its
// session, the pass lock held, its running write past FRESH_LOG_MS) goes back to triaged as an
// environment start failure. Anything short of every one of those is left as before.
{
  const OLD = new Date(NOW - 10 * 60_000).toISOString();
  const locked = (s) => ({ ...s, locked: true });
  const never = ticket('NS', { running_at: OLD, port: 47701 });
  const as = advance(locked(snap(never, null)), { 'session-procs': 0 });
  t('DS-1553 AC1 a start that never came up goes back to triaged with its slot freed', j(sets(as)), j(['state=triaged', 'session_id=null', 'port=null', 'running_at=null', 'spawn_failed=true']));
  t('DS-1911 a start that never came up names an outage for its stop row', as.find((a) => a.type === 'set')?.cause, 'outage');
  t('DS-1553 AC1 and the report says why',lines(as, 'recovered').join(), `NS: its start never came up (running since ${OLD}, with no pid, no worker output in its log, and no process or registry entry for session sid-NS): recorded as an environment start failure, its worker slot freed, and queued to start again`);
  t('DS-1553 its processes are read only once every other sign is missing', j(types(as)), j(['session-procs', 'set', 'report']));
  const handedOff = advance(locked(snap(ticket('NS', { running_at: OLD, handoff_stage: '4b' }), null)), { 'session-procs': 0 });
  t('DS-1553 a handoff that never came up waits for its stage again', j(sets(handedOff)), j(['state=triaged', 'session_id=null', 'port=null', 'running_at=null', 'spawn_failed=true', 'handoff=pending', 'handoff_used=null', 'handoff_retry=null']));
  // A session started from a checkpoint goes back to the build it took over, held, never to triaged.
  const codex = { name: 'own', codex: { n: 4, name: 'pro' } };
  const taken = (by) => ({ checkpoint_from: { by, session: 'sid-build', login: codex } });
  const point = advance(locked(snap(ticket('NS', { running_at: OLD, ...taken('sid-NS') }), null)), { 'session-procs': 0 });
  t('DS-1870 AC3 a checkpoint\'s session that never came up parks, its interrupted build held again', j([sets(point), point.find((a) => a.type === 'park')?.question.includes('never came up')]),
    j([['session_id=sid-build', `login=${j(codex)}`, 'checkpoint=null', 'handoff=null', 'resume=null', 'port=null', 'running_at=null'], true]));
  t('DS-1870 a takeover an earlier session recorded is not this one\'s', sets(advance(locked(snap(ticket('NS', { running_at: OLD, ...taken('sid-old') }), null)), { 'session-procs': 0 }))[0], 'state=triaged');
  const preflight = logOf('NS', '', [{ type: 'desk_preflight', total_cost_usd: 0.01, num_turns: 1, at: OLD }]);
  t('DS-1553 a log holding only the preflight line is no worker log', sets(advance(locked(snap(never, preflight)), { 'session-procs': 0 }))[0], 'state=triaged');
  t('DS-1553 a running write with no running_at, from before it was recorded, counts as old', sets(advance(locked(snap(ticket('NS'), null)), { 'session-procs': 0 }))[0], 'state=triaged');
  const left = (name, s, answers = { 'session-procs': 0 }) => t(`DS-1553 ${name} is left as before`, j(finishes(advance(s, answers))), '[]');
  left('a running write in the last two minutes', locked(snap(ticket('NS', { running_at: new Date(NOW - 60_000).toISOString() }), null)));
  left('a session the registry lists', locked(snap(never, null, { sessions: [{ sessionId: 'sid-NS', pid: 9 }] })));
  left('an unread registry', locked(snap(never, null, { read: false })));
  left('a process running its session', locked(snap(never, null)), { 'session-procs': 1 });
  left('an unreadable process table', locked(snap(never, null)), { 'session-procs': null });
  left('a recorded pid', locked(snap(ticket('NS', { running_at: OLD, pid: 4242 }), null)));
  left('no session recorded', locked(snap(ticket('NS', { running_at: OLD, session_id: null }), null)));
  left('the pass lock not held', snap(never, null));
  t('DS-1553 a log with a spawn line is a worker log, not read as never started', lines(advance(locked(snap(never, logOf('NS', '', [{ type: 'desk_spawn', session: 'sid-NS', at: OLD }]))), { 'session-procs': 0 }), 'recovered').length, 0);
  // AC3: desk-q's audit counts no worker for it (the slot counts: test_borrow.mjs).
  t('DS-1553 AC3 desk-q counts no worker for a start that never came up', workerLive(never, new Set(['other'])), false);
}

// AC1: with the session registry unread, nothing is marked finished or started again, whatever the logs say.
{
  const DONE = 'AUTOPILOT_DONE: pr=12 jira=Done';
  const tickets = [
    snap(ticket('D'), logOf('D', DONE, [said(DONE), RESULT]), { read: false }),
    snap(ticket('K'), logOf('K', '', [said('working')]), { read: false }),
    snap(ticket('W', { log_bytes: 0, idle_passes: 5 }), logOf('W', '', []), { read: false }),
    snap(ticket('P'), logOf('P', 'AUTOPILOT_PARK: which colour?', [said('AUTOPILOT_PARK: which colour?')]), { read: false }),
  ];
  const all = tickets.flatMap((s) => advance(s, { 'build-park': () => { throw new Error('read with no registry'); } }));
  t('AC1 an unread registry marks no ticket finished and starts none again', j(finishes(all)), '[]');
  t('AC1 and a quiet worker it cannot stop is counted, not parked as wedged', j(sets(advance(tickets[2]))), '["idle_passes=6"]');
}

// DS-695: a pass another worker's exit woke counts no quiet pass, so it never stops a quiet worker sooner.
{
  const quiet = snap(ticket('W', { session_id: 'live-1', log_bytes: 0, idle_passes: 5 }), logOf('W', '', []), { sessions: [{ sessionId: 'live-1', pid: 7 }] });
  const as = advance({ ...quiet, woken: true });
  t('DS-695 a woken pass leaves a quiet worker\'s count and running', j([sets(as), types(as).includes('park'), types(as).includes('kill')]), j([[], false, false]));
  t('DS-695 the interval\'s pass still counts it, and stops it at six', j([sets(advance(quiet)).includes('idle_passes=6'), types(advance(quiet)).includes('park')]), j([true, true]));
}

// AC2: workers the registry lists, whose logs show them still working, get no action that moves them on.
{
  const sessions = [{ sessionId: 'sid-A', pid: 11 }, { sessionId: 'sid-B', pid: 12 }];
  const all = ['A', 'B'].flatMap((k) => advance(snap(ticket(k, { stage: '3/9', log_bytes: 0 }), logOf(k, 'AUTOPILOT_STAGE: 3/9 implement', [said('AUTOPILOT_STAGE: 3/9 implement'), said('editing')]), { sessions })));
  t('AC2 live workers whose logs grew get nothing but their liveness count', j(moves(all)), '[]');
  t('AC2 and each is asked only for its progress and whether it waits on a question', j(types(all)), '["set","progress","open-question","set","progress","open-question"]');
  const asked = advance(snap(ticket('A', { stage: '3/9', log_bytes: 0 }), logOf('A', '', [said('x')]), { sessions }), { 'open-question': 'which colour?' });
  t('a live worker sitting on a question is reported waiting, and nothing else', j(lines(asked)), '["A: which colour?"]');
}

// AC3: an exited worker whose log carries AUTOPILOT_DONE is recorded done on its PR.
{
  const DONE = 'AUTOPILOT_DONE: pr=12 jira=Done';
  const as = advance(snap(ticket('D'), logOf('D', DONE, [said(DONE), RESULT])));
  const done = as.find((a) => a.type === 'done');
  t('AC3 a DONE worker is recorded done on the PR it names', j(done), j({ type: 'done', key: 'D', pr: '12', summary: 'pr=12 jira=Done', line: 'pr=12 jira=Done', sets: [] }));
  t('AC3 after recording its exited head and reading whose its PR is, and then its issue links are settled', j(types(as).slice(types(as).indexOf('worker-head'))), '["worker-head","pr-owner","pr-verdict","done","settle-links","park-links"]');
  t('DS-193 AC1 a finished worker with no screenshot records none', j(sets(as)), j([`log_bytes=${logOf('D', DONE, [said(DONE), RESULT]).size}`, 'idle_passes=0', 'images_uploaded=none']));
  const parkedLinks = advance(snap(ticket('D'), logOf('D', DONE, [said(DONE), RESULT])), { 'settle-links': [{ why: 'no grant', link: null }] });
  t('links a DONE worker asked for that were not made go to park-links', j(parkedLinks.at(-1)), j({ type: 'park-links', key: 'D', needs: [{ why: 'no grant', link: null }], pr: '12' }));
}
// A DONE with no PR that names what already fixed its ticket owes the ticket its tracker close
// (pass/tracker-done.mjs); one with a PR, or naming no fix, owes none.
{
  const setsOf = (marker, answers = { 'open-pr': '' }) => advance(snap(ticket('D'), logOf('D', marker, [said(marker), RESULT])), answers).find((a) => a.type === 'done')?.sets;
  t('DS-1976 AC1 the fixing PR is kept and the tracker step owed', j(setsOf('AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#3010')), j(['already_fixed={"pr":3010}', 'tracker_done=due']));
  t('DS-1976 AC4 a no-PR finish naming no fix owes none', j(setsOf('AUTOPILOT_DONE: pr=none jira=To Do')), '[]');
  t('DS-1976 AC4 nor does one that only mentions it in said=', setsOf('AUTOPILOT_DONE: pr=none jira=To Do said=not already_fixed=#3010').some((f) => /^(already_fixed|tracker_done)=/.test(f)), false);
  t('DS-1976 AC4 a finish on its own PR owes none', j(setsOf('AUTOPILOT_DONE: pr=12 jira=Done already_fixed=#3010')), '[]');
  const parked = 'AUTOPILOT_PARK: is it already_fixed=#3010?';
  t('DS-1976 AC4 a park owes none', sets(advance(snap(ticket('D'), logOf('D', parked, [said(parked), RESULT])))).some((f) => /^(already_fixed|tracker_done)=/.test(f)), false);
  t('DS-1976 the field reads as a PR, a commit, or unread', j(['#3010', 'PR #3010', 'ABF579D6A', 'DS-1921', '3010', ''].map((x) => alreadyFixedIn(`pr=none already_fixed=${x} jira=To Do`))),
    j([{ pr: 3010 }, { pr: 3010 }, { commit: 'abf579d6a' }, { unread: 'DS-1921' }, { unread: '3010' }, { unread: '' }]));
}
// DS-1468 AC2: a DONE that names no PR, or names it pr=#n, is still recorded on its PR.
{
  const bare = 'AUTOPILOT_DONE: jira=Done';
  const onBranch = advance(snap(ticket('D'), logOf('D', bare, [said(bare), RESULT])), { 'open-pr': (a) => (a.branch === 'fix/D' ? '34' : '') });
  t('DS-1468 AC2 a DONE naming no PR is recorded on the PR its branch has open', onBranch.find((a) => a.type === 'done')?.pr, '34');
  const none = advance(snap(ticket('D'), logOf('D', bare, [said(bare), RESULT])), { 'open-pr': '' });
  t('DS-1468 AC2 with no PR open on its branch it is recorded done with none', none.find((a) => a.type === 'done')?.pr, null);
  const naming = (key, prs, owner = { pr: '36', branch: 'claude/other-head', author: 'me' }) => advance({ ...snap(ticket(key), logOf(key, bare, [said(bare), RESULT])), logins: 'me' }, { 'open-pr': '', 'open-pr-naming': (a) => (a.key === key ? prs : []), 'pr-owner': owner });
  const byName = (owner) => naming('D-1', [{ number: 36, title: 'fix(D-1): the thing', headRefName: 'claude/other-head' }], owner);
  t('DS-1468 AC2 the only open PR naming D, titled fix(E-1): follows D, is not recorded as D\'s', naming('D', [{ number: 37, title: 'fix(E-1): follows D', headRefName: 'claude/e-head' }]).find((a) => a.type === 'done')?.pr, null);
  t('DS-1468 AC2 the only open PR naming D-1, titled fix(D-9): follows D-1, is not recorded as D-1\'s', naming('D-1', [{ number: 37, title: 'fix(D-9): follows D-1', headRefName: 'claude/d9-head' }]).find((a) => a.type === 'done')?.pr, null);
  t('DS-1468 AC2 a PR merely mentioning the key does not stop the one naming it first being recorded', naming('D-1', [{ number: 37, title: 'fix(D-9): follows D-1', headRefName: 'claude/d9-head' }, { number: 36, title: 'fix(D-1): the thing', headRefName: 'claude/other-head' }]).find((a) => a.type === 'done')?.pr, '36');
  t('DS-1468 AC2 two PRs naming the key first record neither', naming('D-1', [{ number: 36, title: 'fix(D-1): a', headRefName: 'x' }, { number: 38, title: 'fix(D-1): b', headRefName: 'y' }]).find((a) => a.type === 'done')?.pr, null);
  t('DS-1468 AC2 with none on its branch it is recorded on the one open PR naming its key, on whatever head desk opened it', byName({ pr: '36', branch: 'claude/other-head', author: 'me' }).find((a) => a.type === 'done')?.pr, '36');
  const notMine = byName({ pr: '36', branch: 'claude/other-head', author: 'alice' });
  t('DS-1468 AC2 one naming its key that another account opened is not recorded, nor parked on', j([notMine.find((a) => a.type === 'done')?.pr, types(notMine).includes('park')]), j([null, false]));
  t('DS-1468 AC2 one naming its key whose opener could not be read is not recorded', byName(null).find((a) => a.type === 'done')?.pr, null);
  const theirs = advance({ ...snap(ticket('D'), logOf('D', bare, [said(bare), RESULT])), logins: 'me' }, { 'open-pr': '35', 'pr-owner': { pr: '35', branch: 'fix/D', author: 'alice' } });
  t('DS-1468 AC2 another account\'s PR open on its branch is not recorded, nor parked on', j([theirs.find((a) => a.type === 'done')?.pr, types(theirs).includes('park')]), j([null, false]));
  const hashed = 'AUTOPILOT_DONE: pr=#56 jira=Done';
  t('DS-1468 AC2 a DONE naming pr=#n is recorded on #n', advance(snap(ticket('D'), logOf('D', hashed, [said(hashed), RESULT]))).find((a) => a.type === 'done')?.pr, '56');
}

// issue-1549: a follow_on= that is not the JSON array is repaired where it lists names, and recorded on
// the ticket where it does not, never dropped without a word.
{
  const run = (key, line, fields = {}) => advance(snap(ticket(key, fields), logOf(key, line, [said(line), RESULT])));
  const doneSets = (as) => as.find((a) => a.type === 'done')?.sets ?? [];
  const word = run('F-1', 'AUTOPILOT_DONE: pr=12 jira=none follow_on="studia-web-peak-check" said=one step');
  t('issue-1549 AC1 a bare word is kept as a step', j(doneSets(word).filter((x) => x.startsWith('follow_on='))), j(['follow_on=[{"step":"studia-web-peak-check","row":null}]']));
  t('issue-1549 AC1 and the repair is logged', j(lines(word, 'recovered')),
    j(['F-1: repaired follow_on on its DONE marker (not a JSON array, read as [{"step":"studia-web-peak-check","row":null}]): "studia-web-peak-check"']));
  const list = run('F-2', 'AUTOPILOT_DONE: pr=12 jira=none follow_on="a, b"');
  t('issue-1549 AC1 a comma-separated list is kept as a step a name', j(doneSets(list)), j(['follow_on=[{"step":"a","row":null},{"step":"b","row":null}]']));
  // DS-1124: an upload step kept for an earlier PR of the ticket is dropped once it finishes on another.
  const up = (n) => ({ step: `${UPLOAD_STEP}${n}'s body: run it`, row: 'pr-edit' });
  const fresh = run('F-4', 'AUTOPILOT_DONE: pr=12 jira=none', { follow_on: [up(9), up(12), { step: 'other', row: null }] });
  t('DS-1124 an upload step for an earlier PR is dropped on done, the rest kept', j(doneSets(fresh)), j([`follow_on=${j([up(12), { step: 'other', row: null }])}`]));
  const declared = run('F-5', 'AUTOPILOT_DONE: pr=12 jira=none follow_on=[{"step":"mine","row":null}]', { follow_on: [up(9), up(12)] });
  t('DS-1124 and beside the worker\'s own steps, only its own PR\'s upload step is kept', j(doneSets(declared)), j([`follow_on=${j([up(12), { step: 'mine', row: null }])}`]));
  const silent = advance(snap(ticket('F-6', { follow_on: [up(9), { step: 'other', row: null }] }), logOf('F-6', '', [said('working'), RESULT])), { 'open-pr': '12' });
  t('DS-1124 and so with no marker, done on the PR GitHub shows', j(silent.find((a) => a.type === 'done')?.sets), j([`follow_on=${j([{ step: 'other', row: null }])}`]));
  // DS-1274: a Codex build that said it failed is failed, though its branch has a PR still open (a
  // rebuild requeued with its PR kept): that PR is an earlier worker's, never this build's done.
  const cxFailed = advance(snap(ticket('F-7'), logOf('F-7', '', [{ type: 'system', subtype: 'codex_progress' }, { type: 'result', subtype: 'codex_failed', is_error: true, result: 'codex build failed: codex exited 1' }])), { 'open-pr': '12' });
  t('DS-1274 a failed Codex build is failed, not done on an open PR', j([types(cxFailed).includes('done'), types(cxFailed).includes('open-pr'), cxFailed.find((a) => a.type === 'fail')?.subtype]), j([false, false, 'codex_failed']));
  t('DS-1274 its failure says the Codex build failed', /^its Codex build failed \(/.test(cxFailed.find((a) => a.type === 'fail')?.why ?? ''), true);
  const obj = run('F-3', 'AUTOPILOT_DONE: pr=12 jira=none follow_on={} said=x');
  t('issue-1549 AC2 an object is recorded unreadable on the ticket, its raw text kept', j(doneSets(obj)),
    j([`result.done=${j({ said: 'x' })}`, `follow_on_unreadable=${j({ raw: '{}', error: 'not a JSON array', at: new Date(NOW).toISOString() })}`]));
  t('issue-1549 AC2 and the pass report says it', j(lines(obj, 'recovered')), j(['F-3: follow-on unreadable: {} (not a JSON array), nothing kept; on its row and in the digest']));
  const proper = run('F-4', 'AUTOPILOT_DONE: pr=12 jira=none follow_on=[{"step": "run x", "row": null}]');
  t('issue-1549 AC3 a well-formed array is kept as before, with nothing logged', `${j(doneSets(proper))} ${lines(proper, 'recovered').length}`, `${j(['follow_on=[{"step":"run x","row":null}]'])} 0`);
  t('issue-1549 a later DONE that reads clears an earlier unreadable record',
    j(doneSets(run('F-5', 'AUTOPILOT_DONE: pr=12 jira=none', { follow_on_unreadable: { raw: '{}', error: 'not a JSON array', at: 'x' } }))), j(['follow_on_unreadable=null']));
}

// issue-1477: a finished ticket's done line leads with the review read from its PR, whatever its
// worker's marker says, and keeps the worker's own words after it.
{
  const DONE = 'AUTOPILOT_DONE: pr=12 jira=none review=posted round 3 clean at e0691d3';
  const read = 'review read from the PR: round 2 at abcdef012, p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
  const asked = [];
  const as = advance(snap(ticket('D'), logOf('D', DONE, [said(DONE), RESULT])), { 'pr-verdict': (a) => { asked.push(a.pr); return read; } });
  const done = as.find((a) => a.type === 'done');
  t('issue-1477 AC1/AC3 the line leads with the PR\'s verdict, the worker\'s own review text after it', done.line, `${read}; its worker said: pr=12 jira=none review=posted round 3 clean at e0691d3`);
  t('issue-1477 the verdict is read for the PR the marker names', j(asked), '["12"]');
  t('issue-1477 the recorded summary is still the worker\'s own words', done.summary, 'pr=12 jira=none review=posted round 3 clean at e0691d3');
  const bare = 'AUTOPILOT_DONE: pr=12 jira=none';
  const none = 'review read from the PR: the head abcdef012 has no review verdict';
  t('issue-1477 AC2 a worker that says nothing of its review still gets the PR\'s word on it', advance(snap(ticket('D'), logOf('D', bare, [said(bare), RESULT])), { 'pr-verdict': none }).find((a) => a.type === 'done').line, `${none}; its worker said: pr=12 jira=none`);
  const noPr = 'AUTOPILOT_DONE: pr=none jira=none';
  t('issue-1477 a DONE naming no PR reads no verdict', types(advance(snap(ticket('D'), logOf('D', noPr, [said(noPr), RESULT])), { 'pr-verdict': () => { throw new Error('read with no PR'); } })).includes('pr-verdict'), false);
  const ended = snap(ticket('N-2'), logOf('N-2', '', [said('working'), RESULT]));
  t('issue-1477 a worker that printed no marker has the PR\'s verdict on its line too', advance(ended, { 'open-pr': '31', 'pr-verdict': none }).find((a) => a.type === 'done')?.line, `${none}; PR #31 (no marker printed — PR exists on GitHub; verify its merge state)`);
}

// A DONE marker naming a PR that is not the worker's own: on another branch, or opened by another
// person (their epic roll-up PR, say). It is never taken as the ticket's result: the ticket parks.
{
  const DONE = 'AUTOPILOT_DONE: pr=77 jira=Done';
  const log = () => logOf('D', DONE, [said(DONE), RESULT]);
  const ownerOf = (branch, author) => (a) => (a.pr === '77' ? { pr: a.pr, branch, author } : null);
  const theirs = advance({ ...snap(ticket('D'), log()), logins: 'me' }, { 'pr-owner': ownerOf('epic/E', 'alice') });
  t('a DONE naming a PR on another branch is not recorded done', j(types(theirs).filter((x) => ['done', 'park'].includes(x))), '["park"]');
  t('it parks, naming the PR, its branch and the ticket\'s, and that nothing is done to it', /^its PR #77 is not its own: PR #77 is on branch epic\/E, not D's branch fix\/D\. .*nothing is done to #77: no fix or review try, undraft, reopen or merge/.test(theirs.find((a) => a.type === 'park')?.question ?? ''), true);
  t('the report says so', lines(theirs, 'parked').some((l) => l.startsWith('D: its worker reported PR #77, which is not its own')), true);
  t('nor is one on its own branch that another account opened', types(advance({ ...snap(ticket('D'), log()), logins: 'me' }, { 'pr-owner': ownerOf('fix/D', 'alice') })).includes('done'), false);
  t('its own PR is recorded done as before', types(advance({ ...snap(ticket('D'), log()), logins: 'me,me-bot' }, { 'pr-owner': ownerOf('fix/D', 'Me-Bot') })).includes('done'), true);
  t('a PR whose owner could not be read is recorded done, the fix tries checking it again', types(advance({ ...snap(ticket('D'), log()), logins: 'me' })).includes('done'), true);
}

// Before/after pairs whose two files are the same show no change: nothing to upload, and the ticket
// records none, with no upload and nothing for the person.
{
  const DONE = 'AUTOPILOT_DONE: pr=12 jira=Done';
  const h = `AUTOPILOT_IMAGES: /state/images/D/\n${DONE}`;
  const log = () => logOf('D', h, [said('AUTOPILOT_IMAGES: /state/images/D/'), said(DONE), RESULT]);
  const pairs = ['before-desktop.png', 'after-desktop.png', 'before-mobile.png', 'after-mobile.png'];
  const same = advance(snap(ticket('D'), log()), { shots: pairs, 'same-pairs': pairs });
  t('identical before/after pairs record images_uploaded=none', sets(same).includes('images_uploaded=none'), true);
  t('and nothing is uploaded or put to the person', j([types(same).includes('upload'), lines(same, 'waiting').length]), j([false, 0]));
  const one = advance(snap(ticket('D'), log()), { shots: pairs, 'same-pairs': pairs.slice(0, 2) });
  t('a changed pair beside them is uploaded as before', j([types(one).includes('upload'), sets(one).includes('images_uploaded=none')]), j([true, false]));
}

// The cases tests/test_pass_workers.sh runs end to end, decided here.
{
  const DONE = 'AUTOPILOT_DONE: pr=10 jira=none';
  const as = advance(snap(ticket('T-10', { session_id: 'hung-1' }), logOf('T-10', `AUTOPILOT_STAGE: 9/9 cleanup\n${DONE}`, [said(DONE)]), { sessions: [{ sessionId: 'live-1' }, { sessionId: 'hung-1', pid: 4242 }] }));
  t('a DONE log with a live session records the ticket done, and its hung session is stopped',
    j(as.filter((a) => ['kill', 'done'].includes(a.type)).map((a) => a.line ?? a.pid)), j([4242, 'pr=10 jira=none (session still live after DONE — stopped pid 4242)']));
  const HANDED = 'AUTOPILOT_HANDOFF: 4b';
  const over = advance(snap(ticket('T-13', { session_id: 'hung-2' }), logOf('T-13', HANDED, [said(HANDED)]), { sessions: [{ sessionId: 'hung-2', pid: 4343 }] }));
  t('DS-1870 AC1 a session still live after its handoff is stopped whole, by its session, before the next is queued',
    j(over.filter((a) => ['kill', 'handoff'].includes(a.type)).map((a) => [a.type, a.sid ?? null, a.pid ?? null])), j([['kill', 'hung-2', 4343], ['handoff', null, null]]));
}
{
  const p1 = (stage, extra) => snap(ticket('P-1', { session_id: 'live-1', stage: '5/9', log_bytes: 0 }), logOf('P-1', `AUTOPILOT_STAGE: ${stage}`, [said(stage), ...extra]), { sessions: [{ sessionId: 'live-1' }] });
  t('DS-201 AC2 before Stage 7 the pass does not look for the PR', types(advance(p1('6/9 evidence', []))).includes('open-pr'), false);
  const at7 = advance(p1('7/9 pr', []), { 'open-pr': (a) => (a.branch === 'fix/P-1' ? '77' : '') });
  t('DS-201 AC2 a PR a running worker opened is kept as draft_pr', j([sets(at7).includes('draft_pr=77'), lines(at7, 'advanced')]), j([true, ['P-1 → 7/9', 'P-1 opened PR #77']]));
}
{
  const quiet = (key, h) => { const log = logOf(key, h, [said(h)]); return snap(ticket(key, { session_id: 'live-1', idle_passes: 5, log_bytes: log.size, stage: /STAGE: (\S+)/.exec(h)?.[1] }), log, { sessions: [{ sessionId: 'live-1', pid: 77 }] }); };
  const t11 = advance(quiet('T-11', 'AUTOPILOT_DONE: pr=11 jira=none'));
  t('the stall killer does not park a ticket whose log has DONE', j([t11.find((a) => a.type === 'done')?.pr, lines(t11, 'stalled'), types(t11).includes('park')]), '["11",[],false]');
  const t12 = advance(quiet('T-12', 'AUTOPILOT_STAGE: 3/9 implement'));
  t('the stall killer still parks a quiet ticket with no DONE', j([t12.find((a) => a.type === 'kill')?.pid, /^wedged — no output for 6 passes/.test(t12.find((a) => a.type === 'park')?.question)]), '[77,true]');
  const suite = advance(quiet('T-13', 'AUTOPILOT_STAGE: 4/9 verify'), { 'suite-wait': 'suite' });
  t('a quiet worker running its suite under the test lock is quiet, not wedged',
    j([types(suite).includes('park'), sets(suite), lines(suite, 'quiet')]), j([false, ['idle_passes=6', `suite_wait_since=${NOW}`], ['T-13: quiet for 6 passes, running its suite']]));
}

// DS-902: a running worker's progress time is its last stage change, commit or push, never log growth alone.
{
  const at3 = (fields) => { const log = logOf('G', 'AUTOPILOT_STAGE: 3/9 implement', [said('AUTOPILOT_STAGE: 3/9 implement'), said('still going')]); return snap(ticket('G', { stage: '3/9', log_bytes: 0, ...fields }), log, { sessions: [{ sessionId: 'sid-G', pid: 9 }] }); };
  const progress = (as) => sets(as).filter((f) => /^progress_/.test(f));
  t('AC1 a log that grew with no stage change, commit or push leaves its progress time', j(progress(advance(at3()))), '[]');
  const NEW = 'b'.repeat(40);
  // Written bare, as every time field is, so queue.mjs keeps it a plain string.
  const P = (ms) => `progress_at=${new Date(ms).toISOString()}`;
  t('a new commit on its HEAD is progress', j(progress(advance(at3(), { progress: { head: NEW, pushed: HEAD } }))),
    j([P(NOW), `progress_sha=${j({ head: NEW, pushed: HEAD })}`]));
  t('AC6 a push of its branch is progress, its time the pass that saw the push', j(progress(advance(at3({ progress_sha: { head: HEAD, pushed: null } })))),
    j([P(NOW), `progress_sha=${j(PROGRESS)}`]));
  t('a stage change is progress', j(progress(advance(at3({ stage: '2/9' })))), j([P(NOW)]));
  t('a git read that fails changes nothing', j(progress(advance(at3(), { progress: null }))), '[]');
  t('a worker first seen starts its clock then', j(progress(advance(at3({ progress_at: undefined, progress_sha: undefined }), { progress: null }))), j([P(NOW)]));
  const waited = progress(advance(at3({ suite_wait_since: NOW - 20 * 60000 })));
  t('AC4 a suite wait that ended under its ceiling is not counted: its progress time moves on by the wait', j(waited), j([P(NOW - HOUR + 20 * 60000)]));
  const over = progress(advance(at3({ suite_wait_since: NOW - 50 * 60000 })));
  t('and only up to the ceiling', j(over), j([P(NOW - HOUR + 30 * 60000)]));
  const lifted = sets(advance(at3({ usage_paused: { type: 'five_hour', resets_at: null } })));
  t('a usage hold that lifted starts the clock again, once, as it clears the hold', j(lifted.filter((f) => /^(progress_at|usage_paused)=/.test(f))), j(['usage_paused=null', P(NOW)]));
  const liftedExited = sets(advance(snap(ticket('Y', { stage: '3/9', usage_paused: { type: 'five_hour', resets_at: null } }), logOf('Y', '', [said('x'), RESULT]))));
  t('and so for a worker that exited at the limit, whose progress is not read', liftedExited.includes(P(NOW)), true);
  const exited = advance(snap(ticket('X', { stage: '3/9' }), logOf('X', 'AUTOPILOT_DONE: pr=3 jira=none', [said('AUTOPILOT_DONE: pr=3 jira=none'), RESULT])));
  t('an exited worker\'s progress is not read', types(exited).includes('progress'), false);
  t('nor a wedged one\'s', types(advance(snap(ticket('Q', { stage: '3/9', session_id: 'live-q', idle_passes: 5, log_bytes: 0 }), logOf('Q', '', []), { sessions: [{ sessionId: 'live-q', pid: 5 }] }))).includes('progress'), false);
}

// DS-857: a log that grew only by the harness's tool_progress heartbeat, for one call.
{
  const beat = (secs, id = 'toolu_hung') => ({ type: 'tool_progress', tool_use_id: `${id}-heartbeat-${secs / 30}`, tool_name: 'Bash', parent_tool_use_id: id, elapsed_time_seconds: secs, heartbeat: true });
  // A worker at Stage 4b whose last pass saw its log up to the first event; `after` are the events since.
  const beating = (key, after, fields = {}) => {
    const before = [said('AUTOPILOT_STAGE: 4b/9 self-review')];
    const log = logOf(key, 'AUTOPILOT_STAGE: 4b/9 self-review', [...before, ...after]);
    const seen = Buffer.byteLength(`${before.map((e) => JSON.stringify(e)).join('\n')}\n`);
    return snap(ticket(key, { session_id: `sid-${key}`, stage: '4b/9', log_bytes: seen, idle_passes: 0, ...fields }), log, { sessions: [{ sessionId: `sid-${key}`, pid: 91 }] });
  };
  const past = advance(beating('H-1', [beat(1770), beat(1800), beat(1830)]));
  const park = past.find((a) => a.type === 'park')?.question ?? '';
  t('DS-857 AC1 one call past the ceiling, with only its heartbeat since, is stopped and parked as wedged',
    j([/^wedged — one Bash call \(toolu_hung\) running for 30 minutes, past the 30-minute ceiling/.test(park), lines(past, 'stalled').length, past.filter((a) => a.type === 'kill').length]), '[true,1,1]');
  t('DS-857 AC4 the stop names only that worker\'s session', j(past.filter((a) => a.type === 'kill').map((a) => [a.sid, a.pid])), j([['sid-H-1', 91]]));
  t('DS-857 AC1 its log is counted, so the next pass does not read it again', sets(past).some((f) => f.startsWith('log_bytes=')), true);

  const under = advance(beating('H-2', [beat(600), beat(630)]));
  t('DS-857 AC2 a call still under the ceiling is left running, as alive',
    j([types(under).filter((a) => ['kill', 'park'].includes(a)), sets(under).includes('idle_passes=0')]), j([[], true]));

  const more = advance(beating('H-3', [beat(1830), said('the refutation came back')]));
  t('DS-857 AC3 a log that grew by anything else is alive as today',
    j([types(more).filter((a) => ['kill', 'park'].includes(a)), sets(more).includes('idle_passes=0')]), j([[], true]));

  const unread = advance({ ...beating('H-4', [beat(1830)]), registry: registryView({ why: 'claude agents failed' }) });
  t('DS-857 with the registry unread, a hung call is not stopped', types(unread).filter((a) => ['kill', 'park'].includes(a)).length, 0);

  // A session that exited mid-call is the exit handling's: never parked wedged and then recorded done or failed too.
  const exited = advance({ ...beating('H-5', [beat(1830)]), registry: registryView({ live: [] }) });
  t('DS-857 a hung call whose session has exited is not parked as wedged',
    j([lines(exited, 'stalled').length, exited.filter((a) => a.type === 'park' && /^wedged/.test(a.question)).length]), '[0,0]');
}

// A live worker whose only new output is waiting (heartbeats, desk-wait and with-lock.sh calls)
// while its worktree runs a suite or waits on the test lock is not flagged NOT PROGRESSING.
{
  const beat = (secs) => ({ type: 'tool_progress', tool_use_id: `toolu_w-heartbeat-${secs / 30}`, tool_name: 'Bash', parent_tool_use_id: 'toolu_w', elapsed_time_seconds: secs, heartbeat: true });
  const call = (id, command) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'still running' }] } });
  const WAIT = '~/.claude/desk/bin/desk-wait.mjs /tmp/tasks/b1.output --max 540';
  // A worker at `stage` whose last pass saw its log up to `before`, its progress `mins` minutes old.
  const waiting = (key, after, { stage = '4/9', mins = 46, lockAware = true, before = [said(`AUTOPILOT_STAGE: ${stage}`)], fields = {} } = {}) => {
    const log = logOf(key, `AUTOPILOT_STAGE: ${stage}`, [...before, ...after]);
    const seen = Buffer.byteLength(`${before.map((e) => JSON.stringify(e)).join('\n')}\n`);
    const tk = ticket(key, { stage, log_bytes: seen, idle_passes: 0, progress_at: new Date(NOW - mins * 60000).toISOString(), ...fields });
    return { ...snap(tk, log, { sessions: [{ sessionId: `sid-${key}`, pid: 93 }] }), lockAware };
  };
  // The progress wait the deadlines step keeps after this pass's sets, as the next sweep reads it. A
  // progress wait escalates to the log, so its NOT PROGRESSING line is in `logs`, said on the sweep
  // that escalates it.
  const flagged = (s, as) => {
    const after = Object.fromEntries(sets(as).map((f) => f.split(/=(.*)/s).slice(0, 2)).map(([k, v]) => [k, /^\d+$/.test(v) ? Number(v) : v === 'null' ? null : v]));
    const { lines, logs } = nextWaits({ ...s.t, ...after }, new Date(NOW).toISOString());
    return [...lines, ...logs.map((x) => x.line)].some((l) => /NOT PROGRESSING/.test(l));
  };

  t('DS-1091 waitOnly: heartbeats alone are waiting', waitOnly(Buffer.from(`${j(beat(30))}\n${j(beat(60))}\n`), 0), true);
  t('DS-1091 waitOnly: a desk-wait call and its result are waiting', waitOnly(Buffer.from(`${j(call('w1', WAIT))}\n${j(result('w1'))}\n`), 0), true);
  t('DS-1091 waitOnly: a with-lock.sh call is waiting', waitOnly(Buffer.from(`${j(call('w2', '~/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh'))}\n`), 0), true);
  const early = `${j(call('w3', WAIT))}\n`;
  t('DS-1091 waitOnly: the result of a wait call made before `from` is waiting', waitOnly(Buffer.from(`${early}${j(result('w3'))}\n`), Buffer.byteLength(early)), true);
  t('DS-1091 waitOnly: any other call is not', waitOnly(Buffer.from(`${j(call('x1', 'git status'))}\n`), 0), false);
  t('DS-1091 waitOnly: the result of another call is not', waitOnly(Buffer.from(`${j(result('x2'))}\n`), 0), false);
  t('DS-1091 waitOnly: text is not', waitOnly(Buffer.from(`${j(beat(30))}\n${j(said('waiting on the lock'))}\n`), 0), false);
  t('DS-1091 waitOnly: nothing written is not', waitOnly(Buffer.from(`${j(beat(30))}\n`), Buffer.byteLength(`${j(beat(30))}\n`)), false);
  // The lines a real worker log holds between two desk-wait calls: the harness's task and thinking-token
  // bookkeeping, and a turn of only thinking before the next call.
  const sys = (subtype, extra = {}) => ({ type: 'system', subtype, ...extra });
  const thought = { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: 'x' }] } };
  const boundary = [beat(510), beat(540), sys('task_notification', { tool_use_id: 'w4', status: 'completed' }), result('w4'),
    sys('thinking_tokens'), sys('thinking_tokens'), thought, call('w5', WAIT), sys('task_started', { tool_use_id: 'w5' }), beat(30),
    sys('task_updated', { task_id: 'b1', patch: { status: 'killed' } }), sys('background_tasks_changed', { tasks: [] })];
  const callW4 = `${j(call('w4', WAIT))}\n`;
  t('DS-1091 waitOnly: a boundary between two desk-wait calls, with the harness bookkeeping, is waiting',
    waitOnly(Buffer.from(`${callW4}${boundary.map(j).join('\n')}\n`), Buffer.byteLength(callW4)), true);
  t('DS-1091 waitOnly: a turn of only thinking is waiting', waitOnly(Buffer.from(`${j(thought)}\n`), 0), true);
  t('DS-1091 waitOnly: another system line is not', waitOnly(Buffer.from(`${j(sys('vcs_state_changed', { kind: 'rebase' }))}\n`), 0), false);
  t('DS-1091 waitOnly: a turn of thinking and another call is not', waitOnly(Buffer.from(`${j({ type: 'assistant', message: { content: [thought.message.content[0], call('x3', 'git push origin b').message.content[0]] } })}\n`), 0), false);

  const s1 = waiting('L-1', [beat(30), beat(60), call('w1', WAIT), result('w1'), beat(30)]);
  const on = advance(s1, { 'suite-wait': 'suite' });
  t('DS-1091 AC1 a worker only waiting, with its suite alive, holds a suite wait and keeps its quiet count',
    j(sets(on).filter((f) => LIVENESS.test(f))), j([`log_bytes=${s1.log.size}`, `suite_wait_since=${NOW}`]));
  t('DS-1091 AC1 and is not flagged NOT PROGRESSING past 45 minutes', flagged(s1, on), false);
  t('DS-1091 AC1 a wait on the test lock holds it too', flagged(s1, advance(s1, { 'suite-wait': 'lock' })), false);
  t('DS-1091 AC1 the suite-wait read is asked of its worktree', j(on.find((a) => a.type === 'suite-wait')), j({ type: 'suite-wait', key: 'L-1', worktree: undefined }));
  const held = waiting('L-1b', [beat(30)], { fields: { suite_wait_since: NOW - 5 * 60000 } });
  const heldOn = advance(held, { 'suite-wait': 'suite' });
  t('DS-1091 AC1 a held wait keeps the pass that first found it, so its ceiling counts from then',
    j(sets(heldOn).filter((f) => /^(progress_at|suite_wait_since|idle_passes)=/.test(f))), j([]));
  t('DS-1091 AC1 and is not flagged while under its ceiling', flagged(held, heldOn), false);
  // A wait is held for the stage's deadline: past it the clock runs again with the hold added, so a wait
  // held 46 minutes at Stage 4 is flagged only once its progress is over 45 + 45 minutes old.
  const pastHold = (mins, held = 46, stage = '4/9') => { const p = waiting(`L-1c-${mins}`, [beat(30)], { stage, mins, fields: { suite_wait_since: NOW - held * 60000 } }); return flagged(p, advance(p, { 'suite-wait': 'suite' })); };
  t('DS-1091 a wait held past its hold is flagged once its progress is past the deadline and the hold', j([pastHold(89), pastHold(91)]), j([false, true]));
  t('DS-1091 AC1 a wait that began 40 minutes after its last progress is not flagged 46 minutes into it', pastHold(86), false);
  t('DS-1091 AC4 nor at Stage 5, 91 minutes into a wait that began 30 minutes after its last progress', pastHold(121, 91, '5/9'), false);
  // A held wait whose next pass is quiet ends there: it moves the progress time on by the wait, as an
  // ended one does, with no suite-wait read before six quiet passes.
  const quiet = waiting('L-1e', [], { mins: 60, fields: { suite_wait_since: NOW - 20 * 60000 } });
  const quietOn = advance(quiet, { 'suite-wait': () => { throw new Error('read on one quiet pass'); } });
  t('DS-1091 a held wait ended on a quiet pass moves the progress time on by the wait',
    j(sets(quietOn).filter((f) => /^(progress_at|suite_wait_since)=/.test(f))), j(['suite_wait_since=null', `progress_at=${new Date(NOW - 40 * 60000).toISOString()}`]));
  t('DS-1091 and is not flagged for the time it was held', flagged(quiet, quietOn), false);
  t('DS-1091 with the lever off a quiet pass is as today', j(sets(advance({ ...quiet, lockAware: false }, { 'suite-wait': () => { throw new Error('read'); } })).filter((f) => /^progress_at=/.test(f))), j([]));
  const ended = waiting('L-1d', [beat(30), call('x4', 'git status')], { mins: 60, fields: { suite_wait_since: NOW - 20 * 60000 } });
  t('DS-1091 a held wait that ends moves the progress time on by the wait, as a quiet one does',
    j(sets(advance(ended, { 'suite-wait': () => { throw new Error('read for real output'); } })).filter((f) => /^(progress_at|suite_wait_since)=/.test(f))),
    j(['suite_wait_since=null', `progress_at=${new Date(NOW - 40 * 60000).toISOString()}`]));

  const s2 = waiting('L-2', [beat(30), beat(60)]);
  const none = advance(s2, { 'suite-wait': null });
  t('DS-1091 AC2 with no lock or test child, it is read as output as today', j(sets(none).filter((f) => LIVENESS.test(f))), j([`log_bytes=${s2.log.size}`, 'idle_passes=0']));
  t('DS-1091 AC2 and is flagged NOT PROGRESSING', flagged(s2, none), true);
  t('DS-1091 AC2 ps unread holds nothing', flagged(s2, advance(s2, { 'suite-wait': 'unknown' })), true);

  const s3 = waiting('L-3', [beat(30), call('x1', 'git diff'), said('editing')]);
  const real = advance(s3, { 'suite-wait': () => { throw new Error('read for real output'); } });
  t('DS-1091 AC3 real output reads no suite wait and is as today, its output time kept (DS-1105)', j([sets(real).filter((f) => LIVENESS.test(f)), flagged(s3, real)]),
    j([[`log_bytes=${s3.log.size}`, 'idle_passes=0', `output_at=${new Date(NOW).toISOString()}`], true]));
  // DS-1105: the restart check reads output_at, the last pass a worker wrote anything but waiting.
  const outAt = (as) => sets(as).filter((f) => /^output_at=/.test(f));
  t('DS-1105 AC5 real output moves its output time on', j(outAt(real)), j([`output_at=${new Date(NOW).toISOString()}`]));
  t('DS-1105 AC1 heartbeats alone do not', j(outAt(advance(waiting('L-8', [beat(30), beat(60)]), { 'suite-wait': null }))), '[]');
  t('DS-1105 AC1 nor waiting on its suite, the lever on or off', j([outAt(advance(waiting('L-9', [beat(30)]), { 'suite-wait': 'suite' })),
    outAt(advance(waiting('L-9b', [beat(30)], { lockAware: false }), { 'suite-wait': 'suite' }))]), j([[], []]));
  t('DS-1105 AC1 nor a hung call past its ceiling', j(outAt(advance(waiting('L-10', [beat(1830)]), { 'suite-wait': 'suite' }))), '[]');
  t('DS-1105 AC5 with the registry unread, real output still moves it on', j(outAt(advance({ ...waiting('L-11', [beat(30), call('x5', 'git diff')]), registry: registryView({ why: 'claude agents failed' }) }))),
    j([`output_at=${new Date(NOW).toISOString()}`]));

  const s4 = waiting('L-4', [beat(30), beat(60)], { stage: '5/9', mins: 91 });
  t('DS-1091 AC4 a Stage 5 worker only waiting for 90 minutes, with a test child alive, is not flagged', flagged(s4, advance(s4, { 'suite-wait': 'suite' })), false);
  t('DS-1091 AC4 with none it is flagged as today', flagged(s4, advance(s4, { 'suite-wait': null })), true);

  const s5 = waiting('L-5', [beat(30), beat(60)], { lockAware: false });
  const shadow = advance(s5, { 'suite-wait': 'suite' });
  t('DS-1091 AC5 with the lever off it is flagged as today', j([sets(shadow).filter((f) => LIVENESS.test(f)), flagged(s5, shadow)]), j([[`log_bytes=${s5.log.size}`, 'idle_passes=0'], true]));
  t('DS-1091 AC5 and the pass log records a would-not-flag line', j(lines(shadow, 'waits')),
    j(['L-5: liveness-lock-aware (shadow) would not flag it NOT PROGRESSING: its only output since the last pass is waiting, running its suite']));
  t('DS-1091 AC5 none before its deadline, when nothing would be flagged', lines(advance(waiting('L-6', [beat(30)], { lockAware: false, mins: 20 }), { 'suite-wait': 'suite' }), 'waits').length, 0);
  t('DS-1091 AC5 nor past its deadline and hold, when the lever on would flag it too', lines(advance(waiting('L-6b', [beat(30)], { lockAware: false, mins: 91 }), { 'suite-wait': 'suite' }), 'waits').length, 0);
  t('DS-1091 a hung call past its ceiling is still stopped first', types(advance(waiting('L-7', [beat(1830)]), { 'suite-wait': 'suite' })).includes('kill'), true);

  // The supervisor log says when the lever holds a progress wait, and when that hold ends, once each.
  const holdSaid = (as) => lines(as, 'advanced').filter((l) => /liveness-lock-aware hold/.test(l));
  t('DS-1695 AC1 the pass that first holds a wait says so, naming the ticket and its stage', j(holdSaid(on)),
    j(['L-1: liveness-lock-aware holds its progress wait at Stage 4/9: its only output since the last pass is waiting, running its suite']));
  t('DS-1695 AC1 a wait on the test lock is said as that', holdSaid(advance(s1, { 'suite-wait': 'lock' })).length, 1);
  t('DS-1695 AC3 a pass that keeps a held wait says nothing', j(holdSaid(heldOn)), '[]');
  t('DS-1695 AC2 a hold ended by output says why', j(holdSaid(advance(ended, { 'suite-wait': null }))),
    j(['L-1d: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 20 minutes: it wrote output other than waiting']));
  t('DS-1695 AC2 a hold ended by a quiet pass says why', j(holdSaid(quietOn)),
    j(['L-1e: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 20 minutes: its log went quiet, with no suite or test-lock wait read']));
  // Past its hold the clock runs again: said on the first pass over it, and marked so neither a later pass nor the clear says it again.
  const over = waiting('L-1f', [beat(30)], { mins: 91, fields: { suite_wait_since: NOW - 46 * 60000 } });
  const overOn = advance(over, { 'suite-wait': 'suite' });
  t('DS-1695 AC2 the first pass past its hold says the hold ended and marks it said', j([holdSaid(overOn), sets(overOn).filter((f) => /^suite_/.test(f))]),
    j([['L-1f: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 46 minutes: past its 45-minute hold, so its progress clock runs again'], ['suite_hold_ended=true']]));
  const startedEarlier = { ...over, t: { ...over.t, key: 'L-1n' }, passAt: NOW - 2 * 60000 };
  t('DS-1695 AC2 past its hold is read by the deadline sweep\'s clock, the pass\'s start', holdSaid(advance(startedEarlier,{ 'suite-wait': 'suite' })).length, 0);
  const marked = waiting('L-1g', [beat(30)], { mins: 91, fields: { suite_wait_since: NOW - 50 * 60000, suite_hold_ended: true } });
  t('DS-1695 AC3 a later pass past its hold says nothing', holdSaid(advance(marked, { 'suite-wait': 'suite' })).length, 0);
  const markedEnd = advance(waiting('L-1h', [beat(30), call('x6', 'git status')], { mins: 91, fields: { suite_wait_since: NOW - 50 * 60000, suite_hold_ended: true } }));
  t('DS-1695 AC2 nor does its clear, which drops the mark', j([holdSaid(markedEnd), sets(markedEnd).filter((f) => /^suite_/.test(f))]), j([[], ['suite_wait_since=null', 'suite_hold_ended=null']]));
  // A worker that exits while held: said once, even on a pass that would keep it (one another exit woke), and
  // marked so, its hold left for the exit handling as before.
  const gone = { ...waiting('L-1i', [], { fields: { suite_wait_since: NOW - 10 * 60000 } }), registry: registryView({ live: [] }), woken: true };
  const goneOn = advance(gone);
  t('DS-1695 AC2 a hold ended by its worker exiting says why and marks it said', j([holdSaid(goneOn), sets(goneOn).filter((f) => /^suite_/.test(f))]),
    j([['L-1i: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 10 minutes: its worker exited'], ['suite_hold_ended=true']]));
  const fresh = { ...waiting('L-1k', [], { fields: { idle_passes: 5 } }), registry: registryView({ live: [] }) };
  const freshOn = advance(fresh, { 'suite-wait': 'suite' });
  t('DS-1695 AC1 a hold first read once its worker has exited is never said, and marked so its clear says nothing',
    j([holdSaid(freshOn), sets(freshOn).filter((f) => /^suite_/.test(f))]), j([[], [`suite_wait_since=${NOW}`, 'suite_hold_ended=true']]));
  const wedgedHold = waiting('L-1j', [], { fields: { idle_passes: 5, suite_wait_since: NOW - 35 * 60000 } });
  const wedgedOn = advance(wedgedHold, { 'suite-wait': 'suite' });
  t('DS-1695 AC2 a held worker stopped as wedged past the suite-wait ceiling says why, under its hold',
    j([types(wedgedOn).includes('kill'), holdSaid(wedgedOn), sets(wedgedOn).filter((f) => /^suite_/.test(f))]),
    j([true, ['L-1j: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 35 minutes: its worker was stopped as wedged'], ['suite_hold_ended=true']]));
  // An unread ps or registry still ends the hold, as before, and the line says it was not read.
  const heldFor = (key) => waiting(key, [beat(30)], { fields: { suite_wait_since: NOW - 10 * 60000 } });
  t('DS-1695 AC2 a hold ended with its worktree\'s processes unread says so', j(holdSaid(advance(heldFor('L-1l'), { 'suite-wait': 'unknown' }))),
    j(['L-1l: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 10 minutes: it wrote only waiting, read as progress with its worktree\'s processes unread']));
  const cwdsOff = advance(heldFor('L-1o'), { 'suite-wait': 'cwds-unread' });
  t('DS-1695 AC2 a hold ended with its processes\' working directories unread says so, holding nothing', j([holdSaid(cwdsOff), sets(cwdsOff).filter((f) => /^suite_/.test(f))]),
    j([['L-1o: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 10 minutes: it wrote only waiting, read as progress with its processes\' working directories unread'], ['suite_wait_since=null']]));
  const quietCwds = waiting('L-1p', [], { fields: { idle_passes: 5, suite_wait_since: NOW - 20 * 60000 } });
  const quietCwdsOn = advance(quietCwds, { 'suite-wait': 'cwds-unread' });
  t('DS-1695 AC2 a quiet hold ended with its processes\' working directories unread says so, holding nothing as no wait does',
    j([holdSaid(quietCwdsOn), types(quietCwdsOn).includes('kill')]),
    j([['L-1p: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 20 minutes: its worker was stopped as wedged'], types(advance({ ...quietCwds, t: { ...quietCwds.t, key: 'L-1q' } }, { 'suite-wait': null })).includes('kill')]));
  t('DS-1695 AC2 a hold ended with the session registry unread says so', j(holdSaid(advance({ ...heldFor('L-1m'), registry: registryView({ why: 'claude agents failed' }) }))),
    j(['L-1m: liveness-lock-aware hold on its progress wait ended at Stage 4/9 after 10 minutes: it wrote output, read as progress with the session registry unread']));
  t('DS-1695 with the lever off no hold line is said', j([holdSaid(shadow), holdSaid(advance({ ...ended, lockAware: false }, { 'suite-wait': null }))]), '[[],[]]');
}

// DS-857 AC4: ending a session's processes takes its own groups (its hung codex's too) and no other session's.
{
  const rows = [
    { pid: 1, ppid: 0, pgid: 1, args: 'launchd' },
    { pid: 10, ppid: 1, pgid: 10, args: 'bash spawn-worker.sh --session-id sid-A' },
    { pid: 11, ppid: 10, pgid: 10, args: 'claude -p --session-id sid-A' },
    { pid: 12, ppid: 11, pgid: 12, args: 'codex exec --sandbox read-only x' },
    { pid: 20, ppid: 1, pgid: 20, args: 'bash spawn-worker.sh --session-id sid-B' },
    { pid: 21, ppid: 20, pgid: 20, args: 'claude -p --session-id sid-B' },
    { pid: 22, ppid: 21, pgid: 22, args: 'codex exec --sandbox read-only y' },
    { pid: 30, ppid: 1, pgid: 30, args: 'node pass.mjs' },
  ];
  const target = workerProcs('sid-A', rows, 30);
  t('DS-857 AC4 only the wedged worker\'s groups, its codex\'s included, are signalled', j([target.groups.sort((a, b) => a - b), target.pids]), j([[10, 12], []]));
}

// A worker its per-worker budget stopped resumes once in its own session to commit, push and finish.
{
  const BUDGET = { type: 'result', subtype: 'error_max_budget_usd', is_error: true };
  const stopped = (key, extra = {}) => snap(ticket(key, { worktree: `/wt/${key}`, ...extra }), logOf(key, '', [said('all suites green'), BUDGET]));
  t('a budget stop is queued to resume once, naming its session',
    j(sets(advance(stopped('B-1'))).filter((f) => !LIVENESS.test(f))), j(['state=triaged', 'resume=budget', 'resume_why=stopped at the per-worker budget (config §3b "Autopilot per-worker budget (USD)")', 'budget_resumed=sid-B-1']));
  const again = advance(stopped('B-2', { budget_resumed: 'sid-B-2' }), { uncommitted: null });
  t('a second budget stop in that session parks, naming the budget and the worktree',
    again.find((a) => a.type === 'park')?.question, `stopped at the per-worker budget (config §3b "Autopilot per-worker budget (USD)") again after its one resume with $${BUDGET_RESUME_USD} more, and its worktree /wt/B-2 may hold uncommitted work (git status could not be read). Commit and push it by hand, or raise the budget and requeue it with queue.mjs requeue B-2`);
  t('a budget stop in a new session resumes once again', sets(advance(stopped('B-3', { budget_resumed: 'sid-old' }))).includes('resume=budget'), true);
  t('a resume that wrote nothing since its launch is not read as a second budget stop', sets(advance(snap(ticket('B-5', { budget_resumed: 'sid-B-5' }), logOf('B-5', '', [said('x'), BUDGET, { type: 'desk_spawn', at: 'y' }])))).includes('resume=budget') || advance(snap(ticket('B-5', { budget_resumed: 'sid-B-5' }), logOf('B-5', '', [said('x'), BUDGET, { type: 'desk_spawn', at: 'y' }]))).some((a) => a.type === 'park' && /budget/.test(a.question)), false);
  t('a resume that stopped at its allowance is a second budget stop', advance(snap(ticket('B-6', { budget_resumed: 'sid-B-6', worktree: '/wt/B-6' }), logOf('B-6', '', [said('x'), BUDGET, { type: 'desk_spawn', at: 'y' }, said('commit'), BUDGET]))).some((a) => a.type === 'park' && /again after its one resume/.test(a.question)), true);
  t('a session that ended any other way is not a budget stop', sets(advance(snap(ticket('B-4'), logOf('B-4', '', [said('x'), { ...BUDGET, subtype: 'error_max_turns' }])))).includes('resume=budget'), false);
}

// A worker that parked or stopped when the computer could not run commands (no space or inodes left)
// is the host's fault: an environment park, never its own words read as a lane.
{
  const FULL = { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'mkdir: cannot create directory: No space left on device' }] } };
  const lane = advance(snap(ticket('H-1'), logOf('H-1', 'AUTOPILOT_PARK: lane C: needs a person\'s judgement', [FULL, said('AUTOPILOT_PARK: lane C: needs a person\'s judgement'), RESULT])));
  const q = lane.find((a) => a.type === 'park')?.question ?? '';
  t('a park after a host fault is an environment park, naming the error', q.startsWith('environment: ') && q.includes('No space left on device') && q.includes('queue.mjs requeue H-1'), true);
  t('and never reads as the worker\'s lane', /lane C/.test(q), false);
  const stopped = advance(snap(ticket('H-2'), logOf('H-2', '', [FULL, said('cannot go on'), RESULT])), { 'open-pr': '' });
  t('a stop with no marker after a host fault parks as environment, not failed', `${types(stopped).includes('fail')} ${stopped.find((a) => a.type === 'park')?.question.startsWith('environment: ')}`, 'false true');
  t('DS-1911 each names the machine as what cut the session short, for its stop row', [lane, stopped].map((as) => as.find((a) => a.type === 'park')?.cause).join(' '), 'machine machine');
  t('a fault park is never read as a build-only park', types(advance(snap(ticket('H-4'), logOf('H-4', 'AUTOPILOT_PARK: waits only on the build check', [FULL, said('AUTOPILOT_PARK: waits only on the build check'), RESULT])), { 'build-park': { pr: 9, head: 'abcdef1234567', checks: ['build'], command: 'make' } })).filter((x) => ['build-park', 'done', 'park'].includes(x)).join(' '), 'park');
  const READ = { type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: "const HOST_FAULT = /ENOSPC|No space left on device/;" }] }] } };
  t('a call that only prints the words, not one that failed on them, is no host fault: the park keeps its question', advance(snap(ticket('H-5'), logOf('H-5', 'AUTOPILOT_PARK: which colour?', [READ, said('No space left on device is what ENOSPC means'), said('AUTOPILOT_PARK: which colour?'), RESULT])), { 'clears-when': null }).find((a) => a.type === 'park')?.question, 'which colour?');
  t('a park with no host fault in its log is the worker\'s own, as before', advance(snap(ticket('H-3'), logOf('H-3', 'AUTOPILOT_PARK: which colour?', [said('AUTOPILOT_PARK: which colour?'), RESULT])), { 'clears-when': null }).find((a) => a.type === 'park')?.question, 'which colour?');
}

// An answer recorded after the worker exited on its park, before this pass recorded the park, is the
// park's answer: the park is dated by the log's last write, as its round is, not by the pass, and an
// answer answer.mjs kept for it (early_answer) is replayed once the park and its inputs are written.
{
  const exitedAt = NOW - HOUR;
  const as = advance(snap(ticket('AB-1'), logOf('AB-1', 'AUTOPILOT_PARK: which colour?', [said('AUTOPILOT_PARK: which colour?'), RESULT], { mtimeMs: exitedAt })));
  const since = sets(as).find((f) => f.startsWith('park.since='))?.slice('park.since='.length);
  t('issue-1668 the park is dated by the log\'s last write, as its round is', j([since, JSON.parse(sets(as).find((f) => f.startsWith('last_round=')).slice('last_round='.length)).at]), j([new Date(exitedAt).toISOString(), new Date(exitedAt).toISOString()]));
  t('issue-1668 the park\'s date is set after the park is recorded, so the park does not overwrite it', as.findIndex((a) => a.type === 'park') < as.findIndex((a) => a.type === 'set' && a.fields.some((f) => f.startsWith('park.since='))), true);
  const state = scratch('ab1668-');
  saveAnswer(state, 'AB-1', 'Blue.', new Date(NOW - HOUR / 2).toISOString());
  t('issue-1668 an answer given between the worker\'s exit and the pass is applied to the park (answered since it parked)', j(answers(state, { ticket: 'AB-1', at: since }).map((a) => a.text)), '["Blue."]');
  t('issue-1668 an answer from before the worker parked is not taken as its answer', (() => { const s2 = scratch('ab1668-'); saveAnswer(s2, 'AB-1', 'Old.', new Date(NOW - 2 * HOUR).toISOString()); return answers(s2, { ticket: 'AB-1', at: since }).length; })(), 0);
  const kept = advance(snap(ticket('AB-2', { early_answer: { text: 'Blue.', approve: false, by: 'person', session: null, at: new Date(NOW - HOUR / 2).toISOString() } }), logOf('AB-2', 'AUTOPILOT_PARK: which colour?', [said('AUTOPILOT_PARK: which colour?'), RESULT], { mtimeMs: exitedAt })));
  const at = (pred) => kept.findIndex(pred);
  t('issue-1668 an answer kept for the park is replayed after the park, its date and its inputs are written',
    j([at((a) => a.type === 'early-answer') > at((a) => a.type === 'set' && a.fields.some((f) => f.startsWith('park.inputs='))), at((a) => a.type === 'early-answer') > at((a) => a.type === 'set' && a.fields.some((f) => f.startsWith('park.since=')))]), '[true,true]');
  t('issue-1668 the replay is asked for even where the pass\'s snapshot holds no answer: one given since reaches the queue file only', as.some((a) => a.type === 'early-answer'), true);
}

// How an exited worker with no marker ended.
{
  const dead = (key, extra = {}, mtimeMs = NOW - HOUR) => snap(ticket(key, extra), logOf(key, '', [said('working')], { mtimeMs }));
  t('a worker killed while the computer stayed up is queued to resume',
    j(sets(advance(dead('K-1'))).filter((f) => !LIVENESS.test(f))), j(['state=triaged', 'resume=pending', 'resume_why=its process died while the computer stayed up']));
  t('one whose last log write came before the restart was killed by it',
    sets(advance(dead('K-2', {}, NOW - 48 * HOUR))).includes(`resume_why=${REBOOT}`), true);
  t('one whose log was written in the last 2 minutes is left running, not resumed',
    j(lines(advance(dead('K-3', {}, NOW - 30_000)), 'quiet')), j(['K-3: not in the session registry, but its log was written in the last 2 minutes — left running, checked again next pass']));
  // DS-1315: a Codex build (its start login names a Codex subscription) is never resumed.
  const CODEX = { login: { name: 'a', config_dir: null, email: null, codex: { n: 4, name: 'pro', folder: '/codex/pro', label: '#4 Codex Pro' } }, worktree: '/wt/CX-1' };
  const gone = advance(dead('CX-1', CODEX));
  const parked = gone.find((a) => a.type === 'park');
  t('DS-1315 AC4 a Codex build gone with no exit record parks as interrupted, its worktree kept, never queued to resume',
    j([!!parked?.killed, /Codex build on #4 Codex Pro was interrupted/.test(parked?.question), /worktree \/wt\/CX-1 is kept as it was for inspection/.test(parked?.question),
      sets(gone).some((f) => /^(resume|state)=/.test(f)), gone.some((a) => a.type === 'fail')]), j([true, true, true, false, false]));
  const exited = advance(dead('CX-2', CODEX), { 'exit-code': 1 });
  t('DS-1315 AC4 one that left an exit code fails as any worker with no marker, never resumed',
    j([exited.some((a) => a.type === 'fail'), sets(exited).some((f) => /^resume=/.test(f))]), j([true, false]));
  const live = withCodexSessions({ live: [] }, () => [{ pid: 8, args: 'node /d/codex-worker.mjs run --ticket CX-3 --session-id sid-CX-3' }]);
  const running = advance(snap(ticket('CX-3', CODEX), logOf('CX-3', '', [said('working')]), { sessions: live.live }));
  t('DS-1315 AC3 after a supervisor restart, a running Codex build is read live from the process table and left running',
    j(finishes(running).map((a) => a.type)), j([]));
  const spent = advance(dead('K-4', { resumes: 2 }));
  t('one resumed as often as §3b allows parks, naming the row', /^killed again .* the most config §3b "Resume a killed worker \(times\)" allows \(2\)/.test(spent.find((a) => a.type === 'park')?.question), true);
  const ended = (key) => snap(ticket(key), logOf(key, '', [said('working'), RESULT]));
  t('a worker that ended normally with an open PR and no marker is done on that PR',
    j(advance(ended('N-1'), { 'open-pr': '31' }).find((a) => a.type === 'done')?.pr), '"31"');
  const failed = advance(ended('N-2'), { 'exit-code': 1 }).find((a) => a.type === 'fail');
  t('with no PR either it is failed, naming its exit', j([failed?.why.startsWith('exited with no marker and no open PR on fix/N-2'), failed?.why.includes('exit code 1'), failed?.tail]), j([true, true, ' — check /state/logs/N-2.log']));
  const held = advance(snap(ticket('N-3', { fix: { kind: 'instruction' } }), logOf('N-3', '', [said('x'), RESULT])), { 'open-pr': '40' });
  t('a fix holding the merge on an instruction is parked, not done, with no marker', /^its worker ended with no marker, so your instruction on PR #40/.test(held.find((a) => a.type === 'park')?.question), true);
}

// A session that ended on the per-worker budget is resumed once, then parked; any other error fails.
{
  const stopped = (subtype) => ({ type: 'result', subtype, is_error: true, total_cost_usd: 25.01 });
  const ended = (key, subtype, fields = {}, budget = { usd: 25 }) => ({
    ...snap(ticket(key, { worktree: `/wt/${key}`, ...fields }), logOf(key, '', [said('tests green'), stopped(subtype)])), budget,
  });
  t('budgetStop reads the max-budget subtype as a budget stop', budgetStop(ended('B', 'error_max_budget_usd').log.text, { usd: 25 }), true);
  t('budgetStop reads another error subtype as not one', budgetStop(ended('B', 'error_during_execution').log.text, { usd: 25 }), false);
  t('budgetStop reads a session that went on after the stop as not one',
    budgetStop(`${ended('B', 'error_max_budget_usd').log.text}${JSON.stringify(said('resumed'))}\n`, { usd: 25 }), false);
  t('budgetStop reads the subtype with the budget off as not one', budgetStop(ended('B', 'error_max_budget_usd').log.text, { off: true }), false);
  const first = advance(ended('B-1', 'error_max_budget_usd'));
  t('DS-849 AC1 a worker stopped at the per-worker budget is queued to resume once, not failed',
    j([sets(first).filter((f) => !LIVENESS.test(f)), types(first).includes('fail')]),
    j([['state=triaged', 'resume=budget', 'resume_why=stopped at the per-worker budget ($25, config §3b "Autopilot per-worker budget (USD)")', 'budget_resumed=sid-B-1'], false]));
  t('DS-849 AC1 and the report says it resumes with more to commit and push',
    lines(first, 'advanced').at(-1), `B-1 stopped at the per-worker budget ($25, config §3b "Autopilot per-worker budget (USD)"): queued to resume once in its own session with $${BUDGET_RESUME_USD} more, to commit, push and finish its stage`);
  const again = advance(ended('B-2', 'error_max_budget_usd', { budget_resumed: 'sid-B-2' }), { uncommitted: 3 });
  const parked = again.find((a) => a.type === 'park')?.question ?? '';
  t('DS-849 AC2 a second budget stop parks naming the budget and the uncommitted work',
    j([/^stopped at the per-worker budget \(\$25, config §3b "Autopilot per-worker budget \(USD\)"\) again after its one resume/.test(parked),
      parked.includes('its worktree /wt/B-2 holds uncommitted work (3 changed file(s))'), sets(again).some((f) => f.startsWith('resume=')), types(again).includes('fail')]),
    '[true,true,false,false]');
  // DS-2104: an approved lane C ticket's stop names its own cap, never the config row that does not set it.
  const lineC = { approved_lane_c: { by: 'ben', at: 'x', line: 'y' } };
  t('DS-2104 AC3 an approved lane C worker stopped at its cap is queued to resume once, naming that cap',
    sets(advance(ended('C-1', 'error_max_budget_usd', lineC, { usd: 40 }))).includes('resume_why=stopped at its approved debugging budget ($40)'), true);
  const spent = advance(ended('C-2', 'error_max_budget_usd', { ...lineC, budget_resumed: 'sid-C-2' }, { usd: 40 }), { uncommitted: 0 }).find((a) => a.type === 'park');
  t('DS-2104 AC3 a second stop parks to be requeued, and suggests no row to raise',
    j([spent?.act, spent?.question.startsWith('stopped at its approved debugging budget ($40) again after its one resume'), spent?.question.includes('raise the budget')]), j(['requeue', true, false]));
  const other = advance(ended('B-3', 'error_during_execution'), { 'exit-code': 1 });
  t('DS-849 AC3 another error is failed as before',
    j([other.find((a) => a.type === 'fail')?.why.startsWith('exited with no marker and no open PR on fix/B-3'), sets(other).some((f) => f.startsWith('resume='))]), '[true,false]');
  const off = advance(ended('B-4', 'error_max_budget_usd', {}, { off: true }), { 'exit-code': 1 });
  t('DS-849 AC4 with the per-worker budget none, a budget-stop subtype is failed as any error',
    j([types(off).includes('fail'), sets(off).some((f) => f.startsWith('resume='))]), '[true,false]');
  t('DS-898 AC2 the fail carries the subtype its session ended in',
    j([off.find((a) => a.type === 'fail')?.subtype, other.find((a) => a.type === 'fail')?.subtype]), j(['error_max_budget_usd', 'error_during_execution']));
  t('DS-898 a session that ended with no error fails with no subtype',
    advance(snap(ticket('N-9'), logOf('N-9', '', [said('working'), RESULT])), { 'exit-code': 0 }).find((a) => a.type === 'fail')?.subtype, null);
}

// The text a park's write waits on, from the worker's park file: only for the question it parked on.
{
  const dir = scratch('park-approve-');
  mkdirSync(join(dir, 'parks'));
  const write = (o) => writeFileSync(join(dir, 'parks', 'P-1.json'), JSON.stringify(o));
  write({ question: 'post the comment?', approve: { kind: 'jira-comment', target: 'P-1', body: 'exact\ntext' } });
  t('#775 a park file naming the question parked on gives its text', j(parkApproval(dir, 'P-1', 'post the comment?').approve), j({ kind: 'jira-comment', target: 'P-1', body: 'exact\ntext' }));
  t('#775 an earlier round\'s file, on another question, gives nothing', j(parkApproval(dir, 'P-1', 'which colour?')), j({ approve: null, missing: null }));
  t('#775 nor does it stand in for a park awaiting approval on another question, which names the mismatch', parkApproval(dir, 'P-1', 'post this comment, awaiting approval?').missing,
    'its park file is on another question ("post the comment?") than the one parked on, so its approve is an earlier round\'s');
  write({ question: 'post the review?', approve: { kind: 'pr-review', target: 42, body: 'LGTM' } });
  t('#775 a PR number given as a number is its target', j(parkApproval(dir, 'P-1', 'post the review?').approve), j({ kind: 'pr-review', target: '42', body: 'LGTM' }));
  write({ question: 'post the comment?' });
  t('#775 a file with no approve gives nothing', parkApproval(dir, 'P-1', 'post the comment?').approve, null);
  t('#775 no file gives nothing', parkApproval(dir, 'P-2', 'x').approve, null);
}

// The markers: whichever was written last says how the worker ended.
t('a DONE after a PARK has finished', j(logMarkers('AUTOPILOT_PARK: q\nAUTOPILOT_DONE: pr=1', {})), j({ done: 'pr=1', reboots: 0 }));
t('a PARK after a DONE is a park', j(logMarkers('AUTOPILOT_DONE: pr=1\nAUTOPILOT_PARK: q', {})), j({ park: 'q', reboots: 0 }));
t('a handoff last is a handoff', j(logMarkers('AUTOPILOT_PARK: q\nAUTOPILOT_HANDOFF: 7', {})), j({ handoff: '7', reboots: 0 }));
t('a handoff after a DONE naming its PR has finished', j(logMarkers('AUTOPILOT_DONE: pr=1568 jira=none\nAUTOPILOT_HANDOFF: 7', {})), j({ done: 'pr=1568 jira=none', reboots: 0 }));
t('a handoff after a DONE with no PR is a handoff', j(logMarkers('AUTOPILOT_DONE: jira=none\nAUTOPILOT_HANDOFF: 7', {})), j({ handoff: '7', reboots: 0 }));
t('a reboot stop already acted on is spent', j(logMarkers('AUTOPILOT_REBOOT: patch', { reboot_stops: 1 })), j({ reboots: 1 }));
t('a new reboot stop is one', j(logMarkers('AUTOPILOT_REBOOT: patch', {})), j({ reboot: 'patch', reboots: 1 }));

// A park: its links, its clears-when and the register, read in the order the pass makes them.
{
  const Q = 'AUTOPILOT_PARK: which colour?';
  const s = snap(ticket('Q-1'), logOf('Q-1', Q, [said(Q), RESULT]));
  const as = advance(s, { 'settle-links': [{ why: 'no grant', link: null }] });
  t('a park\'s question carries the links not made', as.find((a) => a.type === 'park')?.question, 'which colour?. Issue links not made: no grant');
  t('its reads and writes run in the pass\'s order', j(types(as).slice(types(as).indexOf('worker-head'))),
    '["worker-head","settle-links","step-label","park","set","live-read","host-action","clears-when","register","recommends","ask-gate","approval","park-file","set","early-answer","keep-links","decisions","report"]');
  t('#775 the text a park awaits approval of is read for the question the worker parked on', j(as.find((a) => a.type === 'approval')), j({ type: 'approval', key: 'Q-1', question: 'which colour?' }));
  t('and it is reported parked', j(lines(as, 'parked')), j(['Q-1: which colour?. Issue links not made: no grant']));
  const off = advance(s, { register: { inputs: {}, status: 'put_off', entry: { at: '2026-11-01T00:00:00Z' } } });
  t('a park the person put off is reported put off', j(lines(off, 'putOff')), j(['Q-1: which colour? (put off on 2026-11-01)']));
  const built = advance(s, { 'build-park': { pr: 9, head: 'abcdef1234567', checks: ['build'], command: 'make' } });
  t('a park waiting only on a §4 Check builds check is recorded done, and the merge question is not read',
    j([built.find((a) => a.type === 'done')?.pr, types(built).includes('merge-park')]), '["9",false]');
  const asksMerge = advance(s, { 'merge-park': { call: 'ask', act: 'undraft', question: 'PR #5 is green: undraft it' } });
  t('one only the person may merge parks with the act code its merge question gave', asksMerge.find((a) => a.type === 'park')?.act, 'undraft');
  const merged = advance(s, { 'merge-park': { call: 'done', pr: 5, head: 'abcdef1234567', grant: 'config §3 pr-merge is "yes"' } });
  t('a park asking only who merges a green PR desk may merge is recorded done', j(merged.find((a) => a.type === 'done')?.sets.slice(1)), '["follow_on_comment=due"]');
}

// DS-839: a park on a write config §3 does not grant carries the exact text in its park file.
{
  const BODY = 'Fixed in PR #12.\n\n(DS-9/desk-ticket)';
  const APPROVE = { kind: 'jira-comment', target: 'DS-9', body: BODY };
  const dir = scratch('ds839-');
  mkdirSync(join(dir, 'parks'));
  const Q = 'JIRA COMMENT on DS-9 awaiting approval. Not reached: the Jira comment';
  writeFileSync(join(dir, 'parks', 'A-1.json'), JSON.stringify({ question: Q, approve: APPROVE }));
  t('DS-839 AC1 the park file\'s approve is read whole, its body verbatim', j(parkApproval(dir, 'A-1', Q)), j({ approve: APPROVE, missing: null }));
  writeFileSync(join(dir, 'parks', 'A-2.json'), JSON.stringify({ question: Q }));
  t('DS-839 AC4 a question awaiting approval with no approve names what is missing',
    parkApproval(dir, 'A-2', Q).missing, 'its park file carries no approve object ({"kind", "target", "body"}) holding the exact text to approve');
  writeFileSync(join(dir, 'parks', 'A-3.json'), JSON.stringify({ question: Q, approve: { kind: 'jira-comment', target: 'DS-9' } }));
  t('DS-839 AC4 an approve with no body names the field', parkApproval(dir, 'A-3', Q).missing, 'its park file\'s approve object has no body');
  t('DS-839 a park asking no approval, with no file, lacks nothing', j(parkApproval(dir, 'A-4', 'which colour?')), j({ approve: null, missing: null }));
  t('DS-839 AC4 nor does a park file that is not there for one that asks', parkApproval(dir, 'A-5', Q).missing !== null, true);

  const P = `AUTOPILOT_PARK: ${Q}`;
  const s = snap(ticket('A-1'), logOf('A-1', P, [said(P), RESULT]));
  const as = advance(s, { approval: { approve: APPROVE, missing: null } });
  t('DS-839 AC1 the pass keeps the approve on the ticket\'s park', sets(as).includes(`park.approve=${JSON.stringify(APPROVE)}`), true);
  t('DS-839 AC3 and reports the park naming its kind and target, with its text whole', j(lines(as, 'parked')), j([`A-1: ${Q} — awaiting approval, its exact text (jira-comment on DS-9, as JSON): ${JSON.stringify(BODY)}`]));
  const bare = advance(s, { approval: { approve: null, missing: 'its park file carries no approve object' } });
  t('DS-839 AC4 a park missing its payload is reported incomplete, naming it',
    j(lines(bare, 'parked')), j([`A-1: ${Q} — incomplete: its park file carries no approve object`]));
  t('DS-839 AC4 and keeps no approve', sets(bare).some((f) => f.startsWith('park.approve=')), false);
  t('DS-839 a park with nothing to approve is reported as before', j(lines(advance(s, { approval: { approve: null, missing: null } }), 'parked')), j([`A-1: ${Q}`]));

  // DS-1278 AC5: a review waiting on its reviews subscription is reported as that, naming the PR, the
  // subscription and its reset, not as a generic question.
  const RW = 'review waits for subscription #4 Codex Pro: the Codex default, codex-2, is at its limit until 2026-12-03T16:10:00.000Z';
  const W = `AUTOPILOT_PARK: ${RW}`;
  const ws = snap({ ...ticket('A-1'), fix: { kind: 'rereview', pr: 2167, try: 1, of: 2 } }, logOf('A-1', W, [said(W), RESULT]));
  t('DS-1278 AC5 the pass report names the review wait, its PR, subscription and reset',
    j(lines(advance(ws, { approval: { approve: null, missing: null } }), 'parked')),
    j(['A-1: PR #2167\'s review waits for subscription #4 Codex Pro, at its limit until 2026-12-03T16:10:00.000Z; desk reviews it on no other subscription, and a pass requeues it at the reset']));
}

// DS-882: a park file field the park file does not declare is logged once, and the park is taken in as before.
{
  const dir = scratch('ds882-');
  mkdirSync(join(dir, 'parks'));
  const Q = 'which colour?';
  const P = `AUTOPILOT_PARK: ${Q}`;
  const take = (key, file) => {
    writeFileSync(join(dir, 'parks', `${key}.json`), JSON.stringify(file));
    return advance(snap(ticket(key), logOf(key, P, [said(P), RESULT])), {
      'park-file': (a) => parkFileFault(dir, a.key, a.question),
      approval: (a) => parkApproval(dir, a.key, a.question),
    });
  };
  const extra = take('U-1', { question: Q, colour: 'red' });
  t('DS-882 AC3 a park file with an undeclared field parks on its question as today',
    j([extra.filter((a) => a.type === 'park').map((a) => a.question), lines(extra, 'parked')]), j([[Q], [`U-1: ${Q}`]]));
  t('DS-882 AC3 and the pass log names the undeclared field once',
    j(lines(extra).filter((l) => l.includes('does not declare'))), j(['U-1: its park file holds a field the park file does not declare: colour, taken in as it is']));
  const A = 'JIRA COMMENT on U-2 awaiting approval. Not reached: the Jira comment';
  const PA = `AUTOPILOT_PARK: ${A}`;
  writeFileSync(join(dir, 'parks', 'U-2.json'), JSON.stringify({ question: A, approve: { kind: 'jira-comment', target: 'U-2', body: 'Fixed.' } }));
  const awaiting = advance(snap(ticket('U-2'), logOf('U-2', PA, [said(PA), RESULT])), {
    'park-file': (a) => parkFileFault(dir, a.key, a.question),
    approval: (a) => parkApproval(dir, a.key, a.question),
  });
  t('DS-882 AC4 a park file holding its question and its awaiting text logs no undeclared field',
    j([lines(awaiting, 'inputs'), lines(awaiting, 'parked').length]), j([[], 1]));
  t('DS-882 an undeclared field inside approve is named by its path',
    lines(take('U-3', { question: Q, approve: { kind: 'pr-body', target: '7', body: 'x', note: 'y' } }), 'inputs')[0], 'U-3: its park file holds a field the park file does not declare: approve.note, taken in as it is');
  t('DS-882 an earlier round\'s file, on another question, logs nothing', parkFileFault(dir, 'U-1', 'another question?'), null);
}

// The usage limit, in the advance step and after it.
{
  const reset = Math.floor((NOW + HOUR) / 1000);
  const limited = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset } });
  const log = { ...logOf('U-1', '', [said('working')]) };
  log.text += `${limited}\n`;
  log.raw = Buffer.from(log.text);
  const as = advance(snap(ticket('U-1', { log_bytes: log.raw.length, idle_passes: 4 }), log, { sessions: [{ sessionId: 'sid-U-1', pid: 3 }] }));
  t('a worker at the limit is held, and its quiet passes are not a stall', j([as.find((a) => a.type === 'hold')?.limit, sets(as)]), j([{ kind: 'limit', type: 'five_hour', resetsAt: reset, resumed: false }, ['idle_passes=0']]));
  const switched = advance(snap(ticket('U-1', { log_bytes: log.raw.length, idle_passes: 4, resume_limits: 1 }), log, { sessions: [{ sessionId: 'sid-U-1', pid: 3 }] }));
  t('DS-1856 a resumed worker with only the old cap in its log keeps its stall clock', switched.some((a) => a.type === 'hold') || sets(switched).includes('idle_passes=0'), false);
  const exited = advance(snap(ticket('U-2', { log_bytes: log.raw.length }), { ...log, path: '/state/logs/U-2.log' }), { lifted: true });
  t('one that exited at the limit, once it lifts, is queued to resume in its own session', sets(exited).includes('resume=usage'), true);
  t('and until it lifts nothing moves it', j(finishes(advance(snap(ticket('U-3', { log_bytes: log.raw.length }), log))).map((a) => a.type)), '["worker-head"]');
  const claude = advance(snap(ticket('U-6', { log_bytes: log.raw.length }), log));
  t('DS-1956 AC6 one that exited at a Claude limit is held, not queued to resume, until it lifts', j([claude.some((a) => a.type === 'hold'), claude.some((a) => a.type === 'lifted'), sets(claude).some((f) => /^(state|resume|usage_paused)=/.test(f))]), j([true, true, false]));
  const asks = `AUTOPILOT_PARK: ${parkQuestion('U-7', { kind: 'limit', why: '#4 Codex Pro is at its usage limit' }, { wt: '/wt', final: '/f' })}`;
  const codex = advance(snap(ticket('U-7'), logOf('U-7', asks, [said(asks), RESULT])));
  t('DS-1956 AC6 one a Codex limit ended still parks on that limit', j([codex.find((a) => a.type === 'park')?.question.includes('is at its usage limit'), sets(codex).some((f) => /^(state|resume|usage_paused)=/.test(f))]), j([true, false]));
  // An endpoint subscription's used-up credit, in place of a login's own limit.
  const spent = { ...logOf('U-4', '', [said('working')]) };
  spent.text += `${endpointLimitLine('vercel-token-pass', reset)}\n`;
  spent.raw = Buffer.from(spent.text);
  const paused = { type: 'credit:vercel-token-pass', resets_at: reset };
  const gone = advance(snap(ticket('U-4', { log_bytes: spent.raw.length }), spent));
  t('DS-1956 AC2 one that exited at its used-up credit is queued to resume before the reset, off its slot', j(sets(gone).filter((f) => !f.startsWith('resume_why='))),
    j(['state=triaged', 'resume=usage', 'resume_limits=1', `usage_paused=${j(paused)}`]));
  const live = advance(snap(ticket('U-5', { log_bytes: spent.raw.length }), spent, { sessions: [{ sessionId: 'sid-U-5', pid: 3 }] }));
  t('DS-1956 AC3 one whose session still runs is held in its slot', j([live.some((a) => a.type === 'hold'), sets(live).some((f) => /^(state|resume)=/.test(f))]), j([true, false]));
}
{
  const repo = { dir: '/home/.claude', name: 'own' };
  const other = { dir: '/home/.claude-work', name: 'work' };
  const limit = { kind: 'limit', type: 'five_hour', resetsAt: null, resumed: false };
  const us = (s, answers) => drive(decideUsageLimit, { tickets: {}, holds: [], stored: null, preLogin: null, repoLogin: repo, now: NOW, ...s }, answers).actions;
  const tickets = { A: { key: 'A', state: 'running' }, B: { key: 'B', state: 'done', usage_paused: { type: 'five_hour' } } };
  const holds = [{ key: 'A', limit, was: null, login: repo }, { key: 'B', limit, was: null, login: repo }];
  const fable = { type: 'seven_day_fable', resetsAt: NOW / 1000 + 86400 };
  const modelHeld = us({ tickets: { A: { ...tickets.A, model: 'default' } }, holds: [{ ...holds[0], limit: fable }] }, { 'resume-model': true });
  t('DS-1856 AC3 a Fable cap holds no Opus start or resume', types(modelHeld).includes('usage-hold'), false);
  t('DS-1856 AC4 the paused worker resumes on Opus on its own login', j(modelHeld.find((a) => a.type === 'resume-model')), j({ type: 'resume-model', key: 'A', model: 'opus', limit: fable, login: repo }));
  const modelOther = us({ tickets, holds: [{ ...holds[0], login: other, limit: fable }] }, { 'resume-model': true });
  t('DS-1856 AC6 a model cap never moves a worker to another Claude login', types(modelOther).includes('move-login'), false);
  const modelWaiting = us({ tickets: { A: { key: 'A', state: 'triaged', resume: 'usage', session_id: 's', usage_paused: { type: fable.type, resets_at: fable.resetsAt } } }, holds: [{ ...holds[0], login: other, limit: fable }], waiting: [{ key: 'A', login: other }] });
  t('DS-1856 AC6 a model-cap resume waiting for a slot keeps its login on later passes too', types(modelWaiting).includes('move-login'), false);
  t('DS-1856 AC6 a queued model-cap resume keeps its model label', modelWaiting.some((a) => a.type === 'set' && a.fields.includes('usage_paused=null')), false);
  const modelPre = us({ stored: { preflight: 'P', type: 'seven_day_fable', model: 'fable', resets_at: fable.resetsAt }, preLogin: repo });
  t('DS-1856 AC3 a stored Fable hold blocks no workers', types(modelPre).includes('usage-hold'), false);
  const modelFull = us({ tickets, holds: [{ ...holds[0], limit: { ...fable, type: 'seven_day_opus' } }] });
  t('DS-1907 an Opus cap holds starts', types(modelFull).includes('usage-hold'), true);
  t('DS-1907 and its worker waits, never moved to a smaller model', types(modelFull).includes('resume-model'), false);
  const held = us({ tickets, holds });
  t('a held worker no longer running drops its hold and its paused mark', j(held.filter((a) => ['set', 'keep-holds'].includes(a.type)).slice(0, 2)), j([{ type: 'set', key: 'B', fields: ['usage_paused=null'] }, { type: 'keep-holds', keys: ['A'] }]));
  t('one still running is reported paused, and holds the batch while its limit stands',
    j([lines(held, 'paused'), held.at(-1)]), j([['A on the 5-hour usage limit, then it resumes, or sooner once a probe call succeeds'], { type: 'usage-hold', hold: { type: 'five_hour', resetsAt: null, preflight: null, login: repo } }]));
  t('once it lifts it holds nothing', types(us({ tickets, holds }, { lifted: true })).includes('usage-hold'), false);
  t('a hold on another login holds that worker alone, and the probe is not run for it', types(us({ tickets, holds: [{ ...holds[0], login: other }] })).filter((x) => ['lifted', 'usage-hold'].includes(x)).length, 0);
  const stored = { preflight: 'P-1', type: 'seven_day', resets_at: null };
  t('a preflight the limit refused holds the batch, naming it', j(us({ stored, preLogin: repo }).at(-1)?.hold?.preflight), '"P-1"');
  t('and once a probe succeeds, spawns go ahead', j(lines(us({ stored, preLogin: repo }, { lifted: true }))), j(['the weekly usage limit lifted (a probe call succeeded): spawns and resumes go ahead']));
  t('one on another login no longer holds the batch', j(lines(us({ stored, preLogin: other }))), j(['the weekly usage limit on login work no longer holds the batch, as this repo\'s subscription is another: spawns go ahead']));
  const moved = us({ tickets: { M: { key: 'M', state: 'triaged', session_id: 's', login_move: { from: 'work' } }, N: { key: 'N', state: 'parked', login_move: {} } } });
  // A started worker at a limit on a login that is not the repo's subscription is never moved
  // to another Claude login: it waits for its own login's reset, without holding the batch. One on the
  // default stays paused at the default's limit, holding the batch.
  const asked = [];
  const onOther = us({ tickets, holds: [{ ...holds[0], login: other }] }, { 'move-login': (a) => { asked.push([a.key, a.from.name]); return 'placed at the front'; } });
  t('DS-1838 AC1 a paused worker on a non-default login is not moved to another Claude login', j(asked), '[]');
  t('DS-1838 AC1 it is reported paused on its own login, kept held, and holds nothing else', j([lines(onOther, 'paused').length, onOther.find((a) => a.type === 'keep-holds')?.keys, types(onOther).includes('usage-hold')]), j([1, ['A'], false]));
  const onDefault = us({ tickets, holds }, { 'move-login': () => 'moved' });
  t('a paused worker already on the default stays paused at the default\'s limit, holding the batch', j([types(onDefault).includes('move-login'), lines(onDefault, 'paused').length, onDefault.at(-1)?.type]), j([false, 1, 'usage-hold']));
  const waitTickets = { W: { key: 'W', state: 'triaged', resume: 'usage', session_id: 's' }, V: { key: 'V', state: 'triaged', resume: 'usage', session_id: 's' } };
  const waited = [];
  us({ tickets: waitTickets, waiting: [{ key: 'W', login: other }, { key: 'V', login: repo }] }, { 'move-login': (a) => { waited.push(a.key); return 'x'; } });
  t('DS-1838 AC1 one waiting to resume on a non-default login resumes its own session there, as does one on the default', j(waited), '[]');
  const bothFull = us({ tickets: { ...tickets, C: { key: 'C', state: 'running' } }, holds: [holds[0], { ...holds[0], key: 'C', login: other }], waiting: [] }, { 'move-login': () => 'moved' });
  t('with both logins at a limit each worker waits on its own, and the default\'s holds the batch', j([types(bothFull).includes('move-login'), lines(bothFull, 'paused').length, bothFull.at(-1)?.type]), j([false, 2, 'usage-hold']));
  // A snapshot that still carries the removed paused-login-move (moves) moves nothing either.
  t('DS-1838 AC3 a stale moves flag in the snapshot moves nothing', types(us({ tickets, holds: [{ ...holds[0], login: other }], moves: true }, { 'move-login': () => 'placed' })).includes('move-login'), false);
  t('with no login known for new sessions nothing moves', types(us({ tickets, holds: [{ ...holds[0], login: other }], repoLogin: null })).includes('move-login'), false);
  // The default is login-6 now, and workers are paused on login-5 at its limit, with a stored
  // hold left on login-5. None holds the batch and none moves, each staying paused on login-5.
  {
    const login5 = { dir: '/home/.claude-logins/login-5', name: 'login-5' };
    const login6 = { dir: '/home/.claude-logins/login-6', name: 'login-6' };
    const at = { ...limit, resetsAt: NOW / 1000 + 3600 };
    const paused = { tickets: { A: { key: 'A', state: 'running' }, C: { key: 'C', state: 'running' }, W: { key: 'W', state: 'triaged', resume: 'usage', session_id: 's' } },
      holds: [{ key: 'A', limit: at, was: null, login: login5 }, { key: 'C', limit: at, was: null, login: login5 }], waiting: [{ key: 'W', login: login5 }],
      stored: { type: 'five_hour', resets_at: at.resetsAt, preflight: null, login_dir: login5.dir }, repoLogin: login6 };
    const stay = us(paused, { 'move-login': () => 'placed' });
    t('DS-1848 AC4 workers paused on login-5 stay paused there: no move to login-6, and no hold on the batch',
      j([types(stay).filter((x) => ['move-login', 'usage-hold', 'lifted'].includes(x)), stay.find((a) => a.type === 'keep-holds')?.keys, lines(stay, 'paused')]),
      j([[], ['A', 'C'], [`A on the 5-hour usage limit until ${resetText(at.resetsAt)}, then it resumes`, `C on the 5-hour usage limit until ${resetText(at.resetsAt)}, then it resumes`]]));
  }
  // A worker paused on a Claude login an older desk used as the fallback waits there too,
  // whether the login is retired by its stored `fallback` row or by the ticket's row (login.fallback).
  const spare = { dir: '/home/.claude-logins/spare', name: 'spare' };
  const toDefault = [];
  const retiredRow = us({ tickets, holds: [{ ...holds[0], login: spare }], retired: [spare] }, { 'move-login': (a) => { toDefault.push([a.key, a.from.name]); return 'placed at the front'; } });
  t('DS-1838 AC2 a worker paused on a retired fallback login is not moved to the default', j(toDefault), '[]');
  t('DS-1838 AC2 it waits paused on its own login, and nothing holds the batch', j([lines(retiredRow, 'paused').length, types(retiredRow).includes('usage-hold')]), j([1, false]));
  const byRow = us({ tickets: { A: { key: 'A', state: 'running', login: { name: 'spare', config_dir: spare.dir, fallback: true } } }, holds: [{ ...holds[0], login: spare }] }, { 'move-login': () => 'placed' });
  t('DS-1838 AC2 a ticket whose row says it started on the fallback is not moved either', types(byRow).includes('move-login'), false);
  const retiredWait = [];
  us({ tickets: { W: { key: 'W', state: 'triaged', resume: 'usage', session_id: 's' } }, waiting: [{ key: 'W', login: spare }], retired: [spare] }, { 'move-login': (a) => { retiredWait.push(a.key); return 'x'; } });
  t('DS-1838 AC2 one waiting to resume on a retired fallback login resumes its own session there', j(retiredWait), '[]');
  t('DS-1724 no fall-back is ever asked for', types(retiredRow).includes('fall-back'), false);
  // An unfinished fix try, a red-main repair's included, on another login waits on it as any worker does.
  const fixTry = us({ tickets: { A: { key: 'A', state: 'running', fix: { try: 1, of: 2 } }, 'base-red-main-1': { key: 'base-red-main-1', state: 'running', fix: { kind: 'checks', try: 1, of: 2 } } }, holds: [{ ...holds[0], login: other }, { ...holds[0], key: 'base-red-main-1', login: other }] }, { 'move-login': () => 'placed' });
  t('DS-1838 AC1 an unfinished fix try, a repair\'s too, waits on its own login', j([types(fixTry).includes('move-login'), lines(fixTry, 'paused').length]), j([false, 2]));
  t('a ticket left waiting to move logins resumes its own session there, and the field goes from every ticket',
    j(moved.filter((a) => a.type === 'set')), j([{ type: 'set', key: 'M', fields: ['login_move=null', 'resume=usage', 'resume_why=was waiting to move off login work, which desk no longer does'] }, { type: 'set', key: 'N', fields: ['login_move=null'] }]));
}

// The runner: an action with no handler is reported, and the decision goes on.
{
  const report = { failed: [] };
  const got = [];
  runSteps({ name: 'x', snapshot: () => ({}), report, handlers: { ask: () => 42, say: (a) => { got.push(a.v); } },
    decide: function* () { const v = yield { type: 'ask' }; yield { type: 'nope', key: 'K' }; yield { type: 'say', v }; } });
  t('a handler\'s answer is what the yield gives back', j(got), '[42]');
  t('an action with no handler is named in the report\'s failed list', j(report.failed), j(['K: the x step has no handler for its "nope" action, so that action was not carried out']));
}

// AC6: the decisions start no process, call no git, gh or Jira, and write nothing, the queue included.
{
  const DONE = 'AUTOPILOT_DONE: pr=12 jira=Done';
  const { out, threw, calls } = withNoIo(() => [
    advance(snap(ticket('D'), logOf('D', DONE, [said(DONE), RESULT]))),
    advance(snap(ticket('Q'), logOf('Q', 'AUTOPILOT_PARK: q', [said('q'), RESULT]))),
    advance(snap(ticket('K'), logOf('K', '', [said('x')]))),
    advance(snap(ticket('W', { idle_passes: 5, log_bytes: 9999 }), logOf('W', '', []), { sessions: [{ sessionId: 'sid-W', pid: 5 }] })),
    drive(decideUsageLimit, { tickets: { A: { key: 'A', state: 'running' } }, holds: [{ key: 'A', limit: { type: 'five_hour', resetsAt: null }, login: { dir: 'd' } }], stored: null, preLogin: null, repoLogin: { dir: 'd' }, now: NOW }).actions,
  ].map(types));
  t('AC6 the decisions return their actions', j(out?.map((x) => x.includes('done') || x.includes('park') || x.includes('set') || x.includes('usage-hold'))), '[true,true,true,true,true]');
  t('AC6 and start no process and write no file on the way', j([threw, calls]), '[null,[]]');
}

// issue-1669: a Stage 7 session's DONE on a PR in conflict with its base is not recorded done: it is
// parked naming the conflict, for the pass to send to a conflict fix try.
{
  const DONE = 'AUTOPILOT_DONE: pr=1655 jira=In Review said=nothing to push, did not bring main in';
  const h = `AUTOPILOT_STAGE: 7/9 PR\n${DONE}`;
  const run = (fields, answers) => advance(snap(ticket('C', { draft_pr: 1655, ...fields }), logOf('C', h, [said(h), RESULT])), answers);
  let asked = 0;
  const conflict = run({ stage: '7/9' }, { 'pr-conflict': (a) => { asked += 1; return a.pr === '1655' ? { base: 'main' } : null; } });
  const park = conflict.find((a) => a.type === 'park');
  t('issue-1669 AC2 a Stage 7 DONE on a CONFLICTING PR is not recorded done', j([types(conflict).includes('done'), asked]), '[false,1]');
  t('issue-1669 AC2 it is parked naming the conflict', j([park?.question.startsWith('CONFLICT at Stage 7 — PR #1655 conflicts with main'), /nothing to push/.test(park?.question)]), '[true,true]');
  t('issue-1669 AC2 with the round it parked at, so a requeue reads it as a Stage 7 resume', j(sets(conflict).some((f) => f.startsWith('last_round=') && JSON.parse(f.slice(11)).stage === '7/9')), 'true');
  const clean = run({ stage: '7/9' });
  t('issue-1669 a Stage 7 DONE on a PR not in conflict is recorded done as before', j(types(clean).includes('done')), 'true');
  const unread = run({ stage: '7/9' }, { 'pr-conflict': () => ({ unread: true }) });
  t('a Stage 7 DONE whose PR the GitHub mirror has not read since the finish is neither recorded done nor parked, until a pass reads it',
    j([types(unread).includes('done'), types(unread).includes('park'), /read next pass, before it is recorded done/.test(JSON.stringify(unread))]), '[false,false,true]');
  const gone = run({ stage: '7/9' }, { 'pr-conflict': () => ({ gone: 'GitHub has no PR 1655 in this repo' }) });
  t('a Stage 7 DONE whose PR the GitHub mirror says GitHub does not have is parked naming that, not left unread',
    j([types(gone).includes('done'), types(gone).includes('park'), /PR #1655, which is not on GitHub in this repo/.test(JSON.stringify(gone))]), '[false,true,true]');
  let early = 0;
  // Its PR merged, so the DONE gets past DS-1641's stop short and reaches the Stage 7 gate on the conflict read.
  const atFour = advance(snap(ticket('C', { stage: '4/9' }), logOf('C', 'AUTOPILOT_STAGE: 4/9\nAUTOPILOT_DONE: pr=1655 jira=Done', [said('x'), RESULT])), { 'pr-conflict': () => { early += 1; return { base: 'main' }; }, 'pr-owner': { pr: '1655', state: 'MERGED' } });
  t('issue-1669 a DONE before Stage 7 does not read the PR\'s conflict', j([types(atFour).includes('done'), early]), '[true,0]');
  let fixAsked = 0;
  const fixDone = run({ stage: '7/9', fix: { kind: 'conflict', started: 'x' } }, { 'pr-conflict': () => { fixAsked += 1; return { base: 'main' }; } });
  t('issue-1669 a fix try\'s own DONE is the fix tries\' to judge', j([types(fixDone).includes('done'), fixAsked]), '[true,0]');
}

// DS-1641: a worker that says DONE before Stage 7 with its PR open stopped short of its PR stage: not
// recorded done, but parked with why and sent back to resume the round at that stage, once per stage.
{
  const SHORT = 'AUTOPILOT_DONE: pr=4489 jira=In Development';
  const OPEN = { pr: '4489', branch: 'fix/S', author: null, state: 'OPEN' };
  const run = (stage, fields = {}, answers = {}, extra = {}) => {
    const h = `${stage ? `AUTOPILOT_STAGE: ${stage} verify\n` : ''}${SHORT}`;
    return advance({ ...snap(ticket('S', { stage: stage ?? '3/9', ...fields }), logOf('S', h, [said(h), RESULT])), ...extra }, { 'pr-owner': OPEN, ...answers });
  };
  const sv = run('4/9');
  const back = sv.find((a) => a.type === 'send-back');
  const round = sets(sv).find((f) => f.startsWith('last_round='));
  t('DS-1641 AC3 SV-5570\'s shape (DONE at 4/9, its PR named and open) is not recorded done', types(sv).includes('done'), false);
  t('DS-1641 AC1 it is parked with the reason, then sent back to resume at the stage it stopped at', j([types(sv).slice(types(sv).indexOf('decisions')), back?.stage]), j([['decisions', 'park', 'set', 'send-back'], '4']));
  t('DS-1641 AC1 the reason names the stage, the open PR and what the worker said', /^STOPPED SHORT — its worker finished at Stage 4\/9 with PR #4489 still open, before Stage 7, .*\(it said: pr=4489 jira=In Development\): not recorded done\. Resume it at Stage 4/.test(sv.find((a) => a.type === 'park')?.question), true);
  t('DS-1641 AC1 the round it stopped in is kept, so the requeue resumes it at Stage 4', JSON.parse(round.slice('last_round='.length)).stage, '4/9');
  t('DS-1641 a send-back said nothing more: the handler reports it', lines(sv, 'parked').length, 0);
  // AC2: whatever its checks, the stage alone decides; the PR's state is acted on only below Stage 7.
  const atSeven = run('7/9');
  t('DS-1641 AC2 a DONE at Stage 7 or later is recorded done as before', j([types(atSeven).includes('done'), types(atSeven).includes('send-back')]), '[true,false]');
  t('DS-1641 a DONE at 4b stopped short too', run('4b/9').find((a) => a.type === 'send-back')?.stage, '4b');
  const again = run('4/9', { early_done: 4 });
  t('DS-1641 AC1 a second stop short at the same stage stays parked, saying so, with no send-back', j([types(again).includes('send-back'), types(again).includes('done'), /not sent back again/.test(again.find((a) => a.type === 'park')?.question)]), '[false,false,true]');
  t('DS-1641 and it is reported parked', lines(again, 'parked').length, 1);
  t('DS-1641 at another stage it is sent back again', run('5/9', { early_done: 4 }).find((a) => a.type === 'send-back')?.stage, '5');
  const two = run('2/9');
  t('DS-1641 a stop before Stage 3, which no session resumes, parks for the person', j([types(two).includes('send-back'), /no session resumes a round before Stage 3/.test(two.find((a) => a.type === 'park')?.question)]), '[false,true]');
  const refused = run('4/9', {}, { 'send-back': false });
  t('DS-1641 a send-back the requeue refused leaves it parked and reported', j([types(refused).includes('done'), lines(refused, 'parked').length]), '[false,1]');
  t('DS-1641 a fix try\'s own DONE before Stage 7 is the fix tries\' to judge', types(run('4b/9', { fix: { kind: 'rereview', started: 'x' } })).includes('done'), true);
  t('DS-1641 a task of the pass\'s own runs no desk-ticket stages: its DONE stands', types(run('4/9', {}, {}, { task: true })).includes('done'), true);
  t('DS-1641 a DONE naming no stage this round stands', types(run(null)).includes('done'), true);
  t('DS-1641 a merged or closed PR is not one to send back to', j(['MERGED', 'CLOSED'].map((state) => types(run('4/9', {}, { 'pr-owner': { ...OPEN, state } })).includes('done'))), '[true,true]');
  const unread = run('4/9', {}, { 'pr-owner': null });
  // Waiting on it instead held the ticket running for good where the read never succeeds (a PR number not in the repo).
  t('DS-1641 a PR that could not be read stops short too: parked saying so, and sent back, not left waiting', j([types(unread).includes('done'), unread.find((a) => a.type === 'send-back')?.stage, /with PR #4489 unread \(GitHub could not say whether it is open\)/.test(unread.find((a) => a.type === 'park')?.question)]), '[false,"4",true]');
  t('DS-1641 and a second unread stop short at that stage parks for the person, so it is bounded', types(run('4/9', { early_done: '4' }, { 'pr-owner': null })).includes('send-back'), false);
  t('DS-1641 a later DONE recorded done clears the stage it was sent back from', (run('7/9', { early_done: '4' }).find((a) => a.type === 'done')?.sets ?? []).includes('early_done=null'), true);
  // The same with no marker: an exited worker whose branch has its PR open.
  const quiet = advance(snap(ticket('S', { stage: '4/9' }), logOf('S', 'AUTOPILOT_STAGE: 4/9 verify', [said('AUTOPILOT_STAGE: 4/9 verify'), RESULT])), { 'open-pr': '4489' });
  t('DS-1641 AC2 a worker that exits with no marker at Stage 4, its PR open, is sent back too', j([types(quiet).includes('done'), quiet.find((a) => a.type === 'send-back')?.stage, /it said: nothing: it printed no marker/.test(quiet.find((a) => a.type === 'park')?.question)]), '[false,"4",true]');
  const quietDone = advance(snap(ticket('S', { stage: '7/9', early_done: '4' }), logOf('S', 'AUTOPILOT_STAGE: 7/9 pr', [said('AUTOPILOT_STAGE: 7/9 pr'), RESULT])), { 'open-pr': '4489' });
  t('DS-1641 a markerless exit at Stage 7 recorded done clears the stage it was sent back from too', (quietDone.find((a) => a.type === 'done')?.sets ?? []).includes('early_done=null'), true);
}

// A DONE below Stage 7 whose PR has a verdict clean at its head is at the PR stages: recorded done with
// no handoff left, not sent back to the stage its session was started at, nor parked.
{
  const DONE = 'AUTOPILOT_DONE: pr=3240 jira=In Progress';
  const OPEN = { pr: '3240', branch: 'fix/V', author: null, state: 'OPEN' };
  const run = (clean, fields = {}, answers = {}) => {
    const h = `AUTOPILOT_STAGE: 4/9 verify\n${DONE}`;
    return advance(snap(ticket('V', { stage: '4/9', handoff_stage: 4, ...fields }), logOf('V', h, [said(h), RESULT])), { 'pr-owner': OPEN, 'clean-at-head': clean, ...answers });
  };
  const asked = [];
  const ok = run((a) => { asked.push(a.pr); return true; });
  const done = ok.find((a) => a.type === 'done');
  t('DS-2118 AC1 a DONE at Stage 4 with its PR clean at its head is recorded done, not parked or sent back', j([done?.pr, asked, types(ok).includes('park'), types(ok).includes('send-back')]), '["3240",["3240"],false,false]');
  t('DS-2118 AC1 the handoff is cleared and the ticket is at the PR stage', j(['stage=7/9', 'handoff=null'].every((f) => done?.sets.includes(f))), 'true');
  t('DS-2118 AC1 its line says why its stage moved', /its log's last stage is 4\/9, but PR #3240's review is clean at its head, so it is recorded at Stage 7/.test(done?.line), true);
  const second = run(true, { early_done: 4 });
  t('DS-2118 AC2 the session after a send-back is recorded done too, clearing the stage it was sent back from', j([types(second).includes('park'), second.find((a) => a.type === 'done')?.sets.includes('early_done=null')]), '[false,true]');
  const none = run(false);
  t('DS-2118 AC3 with no clean verdict at the head it is parked as stopped short and sent back, as before', j([types(none).includes('done'), /^STOPPED SHORT/.test(none.find((a) => a.type === 'park')?.question), none.find((a) => a.type === 'send-back')?.stage]), '[false,true,"4"]');
  const conflict = run(true, {}, { 'pr-conflict': { base: 'main' } });
  t('DS-2118 one in conflict with its base is parked as a Stage 7 conflict, its round at Stage 7', j([types(conflict).includes('done'), /^CONFLICT at Stage 7/.test(conflict.find((a) => a.type === 'park')?.question), JSON.parse(sets(conflict).find((f) => f.startsWith('last_round=')).slice(11)).stage, sets(conflict).includes('stage=7/9')]), '[false,true,"7/9",true]');
  t('DS-2118 and its PR recorded, which the conflict step reads from the ticket', sets(conflict).includes('draft_pr=3240'), true);

  // The read behind clean-at-head: only the verdict logins' own latest verdict, clean, at the head itself,
  // with the ticket's worktree at that head and holding no work.
  const CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
  const review = (sha, counts, login = 'ben', submittedAt = '2026-12-20T10:00:00Z') => ({ author: { login }, submittedAt, body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} ${counts} vendor=codex round=2 -->` });
  const read = (reviews, { logins = 'ben', row = CLEAN, head = HEAD, status = '', ...fields } = {}) => verdictClean({ logins, view: () => ({ headRefOid: HEAD, reviews }), tree: () => ({ head, status }) }, '3240', ticket('V', { worktree: '/wt/V', ...fields }), row);
  t('DS-2118 a clean verdict at the head reads clean', read([review(HEAD, CLEAN)]), true);
  t('DS-2118 AC3 none, one at an older head, one with a finding or a gap, or another login\'s does not',
    j([read([]), read([review('b'.repeat(40), CLEAN)]), read([review(HEAD, CLEAN.replace('p1=0', 'p1=1'))]), read([review(HEAD, CLEAN.replace('gaps=0', 'gaps=1'))]), read([review(HEAD, CLEAN, 'mallory')])]), '[false,false,false,false,false]');
  t('DS-2118 nor does a PR that could not be read, no login to read by, or no §4 Clean review verdict',
    j([verdictClean({ logins: 'ben', view: () => { throw new Error('HTTP 502'); } }, '3240', ticket('V', { worktree: '/wt/V' }), CLEAN), read([review(HEAD, CLEAN)], { logins: null }), read([review(HEAD, CLEAN)], { row: '' })]), '[false,false,false]');
  t('DS-2118 a verdict from before the last restart for new Decisions does not, and one posted since does',
    j(['2026-12-20T11:00:00.000Z', '2026-12-20T09:00:00.000Z'].map((decisions_seen) => read([review(HEAD, CLEAN)], { decisions_seen }))), '[false,true]');
  t('DS-2118 nor does one whose posting time is unread, after such a restart', read([{ ...review(HEAD, CLEAN), submittedAt: undefined }], { decisions_seen: '2026-12-20T09:00:00.000Z' }), false);
  const plain = { ...review(HEAD, CLEAN), body: 'No findings. Nothing deferred or carried.', commit: { oid: HEAD } };
  t('DS-2118 under a plain-text §4 row a review with no marker is dated the same way',
    j(['2026-12-20T11:00:00.000Z', '2026-12-20T09:00:00.000Z'].map((decisions_seen) => read([plain], { row: 'no findings', decisions_seen }))), '[false,true]');
  t('DS-2118 nor does a ticket with no worktree, or one git could not read', j([{ worktree: null }, { head: null }, { status: null }].map((x) => read([review(HEAD, CLEAN)], x))), '[false,false,false]');
  const SCRATCH = '?? desk-review-results-abc1234-x1.json\n?? desk-review.md\n';
  t('DS-2118 a review\'s scratch files left in the worktree are not work', read([review(HEAD, CLEAN)], { status: SCRATCH }), true);
  t('DS-2118 an uncommitted edit or a new file is, so the verdict does not cover it', j([' M src/a.mjs\n', '?? src/new.mjs\n'].map((x) => read([review(HEAD, CLEAN)], { status: `${SCRATCH}${x}` }))), '[false,false]');
  t('DS-2118 nor does it cover a commit the PR does not hold', read([review(HEAD, CLEAN)], { head: 'c'.repeat(40) }), false);
}

// issue-1592 AC1: a DESK_FINDING line in a worker's harvested output is handed to the findings log, and
// the pass raises one of its own for a usage event it does not recognise.
{
  const F = '{"what": "w", "evidence": ["desk/bin/pass.mjs:1"], "fix": "f"}';
  const as = advance(snap(ticket('A', { stage: '3/9', log_bytes: 0 }), logOf('A', `DESK_FINDING: ${F}`, [said(`DESK_FINDING: ${F}`)]), { sessions: [{ sessionId: 'sid-A', pid: 7 }] }));
  t('issue-1592 AC1 a DESK_FINDING line is a finding action with its key and payload', j(as.filter((a) => a.type === 'finding')), j([{ type: 'finding', key: 'A', raw: F }]));
  const odd = { type: 'rate_limit_event', rate_limit_info: { status: 'surprising' } };
  const us = advance(snap(ticket('B', { stage: '3/9', log_bytes: 0 }), logOf('B', '', [said('working'), odd]), { sessions: [{ sessionId: 'sid-B', pid: 7 }] }));
  const pf = us.filter((a) => a.type === 'finding');
  t('issue-1592 AC1 an unrecognised usage event is the pass\'s own finding', j(pf.map((a) => [a.key, a.source])), j([['B', 'pass']]));
  t('issue-1592 AC1 and its payload reads as a finding', JSON.parse(pf[0].raw).evidence.includes('/state/logs/B.log'), true);
  const again = advance(snap(ticket('B', { stage: '3/9', log_bytes: 0, usage_unrecognised: 1 }), logOf('B', '', [said('working'), odd]), { sessions: [{ sessionId: 'sid-B', pid: 7 }] }));
  t('issue-1592 AC1 one already counted is not raised again', again.some((a) => a.type === 'finding'), false);
}

// A park naming a command desk runs (step-label.mjs) parks as its label, its old label kept beside it.
{
  const PARK = 'AUTOPILOT_PARK: run `bash tests/run.sh` on the host, then requeue me';
  const log = () => logOf('SL', PARK, [said(PARK), RESULT]);
  const LABEL = { kind: 'host', was: 'question', cmd: 'bash tests/run.sh', row: 'Unit tests', id: 'd1' };
  const asked = [];
  const host = advance(snap(ticket('SL'), log()), { 'step-label': (a) => { asked.push(a.question); return LABEL; } });
  t('the harvest asks for the park\'s label with the worker\'s own words', j(asked), j(['run `bash tests/run.sh` on the host, then requeue me']));
  t('AC1 a park naming a host command parks as host', host.find((a) => a.type === 'park')?.kind, 'host');
  t('AC1 its old label and the decision an undo names are kept beside it', sets(host).find((f) => f.startsWith('park.relabel=')),
    `park.relabel=${j({ id: 'd1', was: 'question' })}`);
  const plain = advance(snap(ticket('SL'), log()));
  t('AC3 a park naming nothing keeps its own kind and gets no relabel',
    j([plain.find((a) => a.type === 'park')?.kind ?? null, sets(plain).some((f) => f.startsWith('park.relabel='))]), j([null, false]));
}

// A park asking only for a §4 Host actions request waits on the pass, which runs the handler: its
// clears-when is the request, and no condition is read from the worker's words.
{
  const Q = 'host action fixture-echo {"text": "a; b"}. Not reached: the PR';
  const host = { handler: 'fixture-echo', params: { text: 'a; b' }, head: HEAD };
  const as = advance(snap(ticket('HA-1'), logOf('HA-1', `AUTOPILOT_PARK: ${Q}`, [said(`AUTOPILOT_PARK: ${Q}`), RESULT])), { 'host-action': host, 'clears-when': () => { throw new Error('clears-when read for a host action park'); } });
  t('DS-1143 a host action park records the request as what clears it', sets(as).find((f) => f.startsWith('park.clears_when=')), `park.clears_when=${j({ kind: 'host-action', ...host })}`);
  t('DS-1143 and says the pass runs it', lines(as).some((l) => l.includes('parked only on §4 Host actions fixture-echo')), true);
  const live = advance(snap(ticket('HA-2'), logOf('HA-2', 'AUTOPILOT_PARK: need gateway-models', [said('AUTOPILOT_PARK: need gateway-models'), RESULT])), { 'live-read': { reads: ['gateway-models'], head: HEAD }, 'host-action': () => { throw new Error('host action read for a live read park'); } });
  t('DS-1143 a live read park is not also read as a host action', JSON.parse(sets(live).find((f) => f.startsWith('park.clears_when=')).slice('park.clears_when='.length)).kind, 'live-read');
  // One only the person's yes runs comes with its gate, which the ask gate then never reads.
  const IQ = 'host action dependency-install {"packages": ["zod"]}. Not reached: the PR';
  const gate = { mode: 'shadow', asked: true, why: 'adding a package is always asked' };
  const ask = advance(snap(ticket('HA-3'), logOf('HA-3', `AUTOPILOT_PARK: ${IQ}`, [said(`AUTOPILOT_PARK: ${IQ}`), RESULT])), { 'host-action': { handler: 'dependency-install', params: { packages: ['zod'] }, head: HEAD, gate }, 'ask-gate': () => { throw new Error('ask gate read for a park already asked'); } });
  t('DS-2003 AC1 a package request is parked on the person, its gate recorded apart from the request',
    j(['park.gate=', 'park.clears_when='].map((p) => JSON.parse(sets(ask).find((f) => f.startsWith(p)).slice(p.length)))), j([gate, { kind: 'host-action', handler: 'dependency-install', params: { packages: ['zod'] }, head: HEAD }]));
  t('DS-2003 AC1 and is reported as a park, not as one a pass settles', `${lines(ask, 'parked').length > 0} ${lines(ask).some((l) => l.includes('parked only on §4 Host actions'))}`, 'true false');
}

// DS-1427 AC1: a session whose claude refused to start (a preflight skipped on a fingerprint match, then
// the start failing as every start on the computer does) is held as an environment outage where a probe
// start fails the same way: put back where it stood, not resumed and not failed.
{
  const EIO = '/mnt/c/Program Files/ClaudeCode/managed-settings.json: Settings file could not be read: EIO: i/o error';
  const pre = '[preflight] DS-7 cost=0.12\n';
  const refusedLog = (key) => {
    const text = `${pre}${JSON.stringify({ type: 'desk_launch' })}\n${EIO}\n`;
    const raw = Buffer.from(text);
    return { path: `/state/logs/${key}.log`, h: '', raw, text, size: raw.length, mtimeMs: NOW - HOUR };
  };
  t('DS-1427 the refusal is the line claude printed, with no session event', startFailure(`${JSON.stringify({ type: 'desk_launch' })}\n${EIO}\n`), EIO);
  t('DS-1427 a round with a session event is no refusal', startFailure(`${JSON.stringify(said('working'))}\n${EIO}\n`), null);
  t('DS-1427 an empty round is no refusal', startFailure(''), null);
  let asked = null;
  const outage = (a) => { asked = [a.key, a.said, a.stage]; return true; };
  const fresh = advance(snap(ticket('DS-7', { log_bytes: pre.length }), refusedLog('DS-7')), { 'exit-code': 1, outage });
  t('DS-1427 AC1 a fresh start claude refused asks whether it is an outage, naming its line', j(asked), j(['DS-7', EIO, null]));
  t('DS-1427 AC1 held, it goes back to triaged with no session, not resumed or failed', j(finishes(fresh).filter((a) => a.type !== 'worker-head').map((a) => (a.type === 'set' ? a.fields : a.type))), j([['state=triaged', 'port=null', 'session_id=null']]));
  t('DS-1911 and names the outage as what cut the session short, for its stop row', fresh.find((a) => a.type === 'set' && a.fields.includes('state=triaged'))?.cause, 'outage');
  asked = null;
  const handed = advance(snap(ticket('DS-8', { log_bytes: pre.length, handoff_stage: 7, stage: '7' }), refusedLog('DS-8')), { 'exit-code': 1, outage });
  t('DS-1427 AC3 a handoff session held names its stage', j(asked), j(['DS-8', EIO, '7']));
  t('DS-1427 AC3 and goes back to its pending handoff', j(sets(handed).filter((f) => /^(state|handoff|session_id)=/.test(f))), j(['state=triaged', 'session_id=null', 'handoff=pending']));
  t('DS-2123 AC4 no session ran from it, so it is unused again', ['handoff_used=null', 'handoff_retry=null'].every((f) => sets(handed).includes(f)), true);
  const point = advance(snap(ticket('DS-15', { log_bytes: pre.length, checkpoint_from: { by: 'sid-DS-15', session: 'sid-build', login: { name: 'own' } } }), refusedLog('DS-15')), { 'exit-code': 1, outage });
  t('DS-1870 AC3 a checkpoint\'s session claude refused parks, its interrupted build held again with its record kept', j([sets(point).filter((f) => /^(state|session_id|handoff|checkpoint_from)=/.test(f)), types(point).includes('park')]), j([['session_id=sid-build', 'handoff=null'], true]));
  const notOutage = advance(snap(ticket('DS-9', { log_bytes: pre.length }), refusedLog('DS-9')), { 'exit-code': 1, outage: false });
  t('DS-1427 AC1 where the probe start does not fail the same way, it is handled as before (queued to resume)', sets(notOutage).includes('resume=pending'), true);
  // A resume claude refused to start goes back to wait to resume as it was, its session kept and its
  // count as before, whatever it was resumed as (a usage limit's resume counts none).
  asked = null;
  const resumed = advance(snap(ticket('DS-10', { log_bytes: pre.length, resumes: 2, resumed_as: { resume: 'pending', resumes: 1, log_bytes: pre.length } }), refusedLog('DS-10')), { 'exit-code': 1, outage });
  t('DS-1427 AC1 a resumed session claude refused to start asks too, with no handoff stage', j(asked), j(['DS-10', EIO, null]));
  t('DS-1427 AC1 held, it waits to resume its own session as it was, the resume not counted', j(sets(resumed).filter((f) => /^(state|resume|resumes|resumed_as|session_id|port)=/.test(f))),
    j(['state=triaged', 'port=null', 'resume=pending', 'resumes=1', 'resumed_as=null']));
  asked = null;
  const usage = advance(snap(ticket('DS-12', { log_bytes: pre.length, resumes: 0, resumed_as: { resume: 'usage', resumes: null, log_bytes: pre.length } }), refusedLog('DS-12')), { 'exit-code': 1, outage });
  t('DS-1427 AC1 a usage limit\'s resume held keeps its session and goes back to resume=usage', j(sets(usage).filter((f) => /^(resume|resumes|session_id)=/.test(f))), j(['resume=usage', 'resumes=null']));
  asked = null;
  advance(snap(ticket('DS-13', { log_bytes: pre.length + 5, resumes: 2, resumed_as: { resume: 'pending', resumes: 1, log_bytes: pre.length } }), refusedLog('DS-13')), { 'exit-code': 1, outage });
  t('DS-1427 a resume record from another round is not this one\'s', asked, null);
  advance(snap(ticket('DS-14', { log_bytes: pre.length, resumes: 1 }), refusedLog('DS-14')), { 'exit-code': 1, outage });
  t('DS-1427 nor a resumed session with no record of how it was resumed', asked, null);
  asked = null;
  advance(snap(ticket('DS-11', { log_bytes: pre.length }), refusedLog('DS-11')), { 'exit-code': null, outage });
  t('DS-1427 nor one with no exit recorded', asked, null);
}

// A start worker-endpoint.mjs refused for its Go subscription after the pass recorded it running: no
// session was made, so nothing is there to resume. It goes back to where it stood and waits for Go.
{
  const pre = '[preflight] DS-7 cost=0.12\n';
  const at = (key, why, x = {}, code = 1) => {
    const text = `${pre}${JSON.stringify({ type: 'desk_launch' })}\nworker-endpoint: refusing to start ${key} on opencode-go/kimi-k3.1-pro: ${why}\n`;
    const raw = Buffer.from(text);
    let outageAsked = false;
    const out = advance(snap(ticket(key, { log_bytes: pre.length, ...x }), { path: `/state/logs/${key}.log`, h: '', raw, text, size: raw.length, mtimeMs: NOW - HOUR }),
      { 'exit-code': code, outage: () => { outageAsked = true; return false; } });
    return { back: sets(out).filter((f) => /^(state|port|resume|resumes|resumed_as|session_id|handoff)=/.test(f)), outageAsked };
  };
  const FULL = 'usage_limit_reached: #4 Go is at its 7-day limit until 2026-12-25 13:54 UTC';
  t('DS-1855 a fresh start Go refused at its limit goes back with no session, not queued to resume', j(at('DS-21', FULL)), j({ back: ['state=triaged', 'port=null', 'session_id=null'], outageAsked: false }));
  t('DS-1855 so does one whose key Go refused', j(at('DS-22', 'key_unusable: #4 Go: OpenCode answered 401: the key is not valid').back), j(['state=triaged', 'port=null', 'session_id=null']));
  t('DS-1855 a handoff goes back to its pending handoff', j(at('DS-23', FULL, { handoff_stage: 7, stage: '7' }).back), j(['state=triaged', 'port=null', 'session_id=null', 'handoff=pending']));
  t('DS-1855 a resume keeps its session and its count', j(at('DS-24', FULL, { resumes: 2, resumed_as: { resume: 'pending', resumes: 1, log_bytes: pre.length } }).back),
    j(['state=triaged', 'port=null', 'resume=pending', 'resumes=1', 'resumed_as=null']));
  const other = at('DS-25', 'its config folder /x is gone, so its session cannot be resumed there');
  t('DS-1855 any other refusal is handled as before', j([other.outageAsked, other.back.includes('resume=pending')]), j([true, true]));
}

// DS-1724 the fallback order at a real Claude limit: a worker paused on the repo's Claude login moves to
// OpenCode Go (`chainTo`), never to Codex (chainTo null), and only while the limit holds the batch.
{
  const GO_TO = { vendor: 'go', label: '#3 OpenCode Go' };
  const repo = { dir: '/home/.claude', name: 'own' };
  const limit = { kind: 'limit', type: 'five_hour', resetsAt: null, resumed: false };
  const us = (s, answers) => drive(decideUsageLimit, { tickets: {}, holds: [], stored: null, preLogin: null, repoLogin: repo, now: NOW, ...s }, answers).actions;
  const tickets = { A: { key: 'A', state: 'running' }, W: { key: 'W', state: 'triaged', session_id: 's-w' } };
  const holds = [{ key: 'A', limit, was: null, login: repo }];
  const waiting = [{ key: 'W', login: repo }];
  const moved = [];
  const go = us({ tickets, holds, waiting, chainTo: GO_TO }, { 'move-login': (a) => { moved.push([a.key, a.to ?? null]); return 'at Stage 4'; } });
  t('DS-1724 AC5 a worker paused on Claude moves to OpenCode Go, as does one waiting to resume there', j(moved), j([['A', 'go'], ['W', 'go']]));
  t('DS-1724 AC5 its line names Go as the fallback', lines(go, 'advanced').some((l) => /A: paused on .* moved to a fresh session on #3 OpenCode Go, the fallback while Claude is at its limit \(at Stage 4\)/.test(l)), true);
  t('DS-1724 AC5 the batch still holds on Claude for everything else', go.some((a) => a.type === 'usage-hold'), true);
  t('DS-1724 AC5 each move is marked as the order\'s, for Go alone', sets(go).filter((f) => f === 'login_moved.to=go').length, 2);
  const codexMoved = [];
  const codex = us({ tickets, holds, waiting, chainTo: null }, { 'move-login': (a) => { codexMoved.push(a.key); return 'x'; } });
  t('DS-1724 AC5 with the order on Codex (chainTo null) no paused worker moves', j(codexMoved), '[]');
  const tpMoved = [];
  const tp = us({ tickets, holds, waiting, chainTo: { vendor: 'test-provider', label: '#8 Test' } }, { 'move-login': (a) => { tpMoved.push([a.key, a.to ?? null]); return 'at Stage 4'; } });
  t('DS-1765 AC2 with the order on an endpoint provider, a paused worker moves to it', j(tpMoved), j([['A', 'test-provider'], ['W', 'test-provider']]));
  t('DS-1765 AC2 each move is marked with that provider, login_moved.to', sets(tp).filter((f) => f === 'login_moved.to=test-provider').length, 2);
  t('DS-1765 AC2 its line names the provider\'s subscription', lines(tp, 'advanced').some((l) => /A: paused on .* moved to a fresh session on #8 Test, the fallback while Claude is at its limit/.test(l)), true);
  t('DS-1724 AC5 and it waits on Claude, paused', lines(codex, 'paused').some((l) => /^A on /.test(l)), true);
  const lifted = [];
  us({ tickets, holds, waiting, chainTo: GO_TO }, { lifted: true, 'move-login': (a) => { lifted.push(a.key); return 'x'; } });
  t('DS-1724 AC6 once Claude has lifted nothing moves to Go', j(lifted), '[]');
  const fixMoved = [];
  us({ tickets: { F: { key: 'F', state: 'running', fix: { pr: 9 } } }, holds: [{ key: 'F', limit, was: null, login: repo }], chainTo: GO_TO }, { 'move-login': (a) => { fixMoved.push(a.key); return 'x'; } });
  t('DS-1724 an unfinished fix try is not moved to Go: it waits to resume its own session', j(fixMoved), '[]');
  const goMoved = [];
  us({ tickets: { G: { key: 'G', state: 'running', login: { name: 'own', config_dir: repo.dir, go: { name: 'go1' } } } }, holds: [{ key: 'G', limit, was: null, login: repo }], chainTo: GO_TO }, { 'move-login': (a) => { goMoved.push(a.key); return 'x'; } });
  t('DS-1724 a Go worker paused at its own limit keeps its session', j(goMoved), '[]');
  const other = { dir: '/home/.claude-work', name: 'work' };
  const ontoStill = [];
  us({ tickets: { O: { key: 'O', state: 'running' } }, holds: [{ key: 'O', limit, was: null, login: other }], claudeStill: true }, { 'move-login': (a) => { ontoStill.push(a.key); return 'x'; } });
  t('DS-1724 nothing moves onto the repo login while the record says Claude\'s limit stands', j(ontoStill), '[]');

  // A Token Pass worker paused on its credit limit is that subscription's limit, not Claude's.
  const credit = { kind: 'limit', type: 'credit:vercel-token-pass', resetsAt: Math.floor(NOW / 1000) + 86400, resumed: false };
  const onTp = { key: 'P', state: 'running', login: { name: 'own', config_dir: repo.dir, go: { name: 'studia', model: 'vercel-token-pass/zai/glm-5.3' } } };
  const tpHold = [{ key: 'P', limit: credit, was: null, login: repo }];
  const offMoved = [];
  const off = us({ tickets: { P: onTp }, holds: tpHold, chainTo: null }, { lifted: false, 'move-login': (a) => { offMoved.push(a.key); return 'x'; } });
  t('DS-1767 AC4 with the fallback off it stays paused on its credit limit until the reset, holding nothing else', j([offMoved, off.some((a) => a.type === 'usage-hold'), lines(off, 'paused').some((l) => /^P on the Token Pass credit limit/.test(l))]), j([[], false, true]));
  t('DS-1767 AC4 its pause is marked with the reset', sets(off).includes(`usage_paused=${JSON.stringify({ type: credit.type, resets_at: credit.resetsAt })}`), true);
  const waits = us({ tickets: { P: { ...onTp, state: 'triaged', resume: 'usage', usage_paused: { type: credit.type, resets_at: credit.resetsAt } } }, holds: tpHold, chainTo: null });
  t('DS-1956 AC2 one that exited keeps its credit pause on its row while it waits to resume', j(sets(waits)), '[]');
  const next = [];
  us({ tickets: { P: onTp, ...tickets }, holds: [...holds, ...tpHold], chainTo: GO_TO }, { lifted: false, 'move-login': (a) => { next.push(a.key); return 'at Stage 4'; } });
  t('DS-1932 AC10 a worker paused on its credit is never moved in the middle of its ticket', j(next), j(['A']));
  const kept = [];
  const waitP = { ...onTp, key: 'Q', state: 'triaged', session_id: 's-q', usage_paused: { type: credit.type, resets_at: credit.resetsAt } };
  const rest = us({ tickets: { P: onTp, Q: waitP }, holds: tpHold, waiting: [{ key: 'Q', login: repo }], chainTo: null }, { lifted: false, 'move-login': (a) => { kept.push(a.key); return 'x'; } });
  t('DS-1932 AC10 with Claude not at its limit neither it nor one waiting to resume moves, and the batch is not held', j([kept, rest.some((a) => a.type === 'usage-hold')]), j([[], false]));
}

// Each park desk words itself, in any case above, carries the act code of what the person does about it.
for (const [says, act] of [[/^wedged/, 'requeue'], [/^environment: /, 'requeue'], [/ is not its own: /, 'drop'], [/^stopped at the per-worker budget/, 'requeue'], [/^killed again/, 'requeue'],
  [/^STOPPED SHORT — /, 'requeue'], [/^CONFLICT at Stage 7 — /, 'conflict'], [/^its worker ended with no marker/, 'requeue']]) {
  t(`every park reading ${says} carries ${act}`, j([...new Set(parksSeen.filter((p) => says.test(p.question)).map((p) => p.act ?? null))]), j([act]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
