// suite: pass liveness: a running worker's exit, its handoff to a fresh session, and its done record
// layer: L1
import {
  HANDOFF_STAGES,
  handoffPath,
  raisedThreshold,
} from '../desk/bin/handoff.mjs';
import {
  exitCodeOf,
  handedOff,
  pageFinding,
  pumpUploads,
  recordDone,
  settleUploadFaults,
  uploadShots,
} from '../desk/bin/pass/liveness.mjs';
import { readUploadFault } from '../desk/bin/upload-queue.mjs';
import { addFindings } from '../desk/bin/findings-log.mjs';
import { RESUME_OR_ZERO } from '../desk/bin/pass/shared.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-pass-liveness-');
let n = 0;
const stateDir = () => { const s = join(T, `state-${++n}`); mkdirSync(join(s, 'handoffs'), { recursive: true }); mkdirSync(join(s, 'workers'), { recursive: true }); return s; };
const brief = (state, extra = {}) => writeFileSync(handoffPath(state, 'K-1'), j({ ticket: 'K-1', stage: '4b', criteria: ['AC1: it works'], ...extra }));

// The context pass.mjs builds, with every process and queue write stubbed and recorded. `git` answers
// each git command the handoff runs in the worktree.
const liveCtx = (state, { git = () => '' } = {}) => {
  const rec = { q: [], git: [], logged: [], waits: [], closes: [], scoped: [] };
  const ctx = {
    state, dry: false, DEFAULT_BRANCH: 'main',
    E: { ticketKind: () => ({ kind: 'tracker' }), deskHome: () => join(state, 'home') },
    report: { advanced: [], parked: [], done: [] },
    q: (...args) => { rec.q.push(args); return ''; },
    queue: () => ({ tickets: {} }),
    sh: (cmd, args) => { rec.git.push(args.slice(2)); return git(args.slice(2)); },
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    logDecisions: (tk, log, pr) => rec.logged.push([tk.key, log, pr]),
    handoffRefusal: () => null,
    handoffPr: () => null,
    prAtHandoff: () => null,
    applyFix: () => { throw new Error('no review try is sent on these handoffs'); },
    closesOnPr: (tk, pr) => rec.closes.push([tk.key, pr]),
    recordScope: (tk) => rec.scoped.push(tk.key),
    isSpine: () => false,
    parkSpine: () => { throw new Error('not a spine'); },
    ownsSpecs: () => false,
    checkOwned: () => { throw new Error('owns no specs'); },
  };
  return { ctx, rec };
};
const LOG = '/logs/K-1.log';
const H = 'tokens in=10 out=20 notional=$1.25';

// AC3: a worker that handed off at the end of Stage 4 is queued for a fresh session from Stage 4b, with
// the queue writes and report line the merge-base made.
{
  const state = stateDir();
  brief(state);
  const { ctx, rec } = liveCtx(state, { git: () => 'abc123' });
  const tk = { key: 'K-1', worktree: '/wt/K-1', branch: 'task/K-1-x', handoff_cost: '0.50', handoffs: 1 };
  handedOff(ctx, tk, '4b', { log: LOG, h: H, imgs: '/imgs/K-1', stopped: '' });
  t('AC3 its decisions are logged', j(rec.logged), j([['K-1', LOG, null]]));
  t('AC3 the handoff\'s queue writes are the merge-base\'s', j(rec.q), j([['set', 'K-1', 'state=triaged', 'handoff=pending', 'handoff_stage=4b', 'handoff_mid=null', 'handoff_repeats=null',
    'handoff_mid_runs=null', 'handoffs=2', 'handoff_head=abc123', 'handoff_stuck=0', 'handoff_cost=1.75', 'images_dir=/imgs/K-1']]));
  t('AC3 the report line is the merge-base\'s', j(ctx.report.advanced), j([`K-1 handed off at the end of Stage ${HANDOFF_STAGES['4b']}: queued for a fresh session from Stage 4b`]));
  t('AC3 only its head was read', j(rec.git), j([['rev-parse', 'HEAD']]));
  t('AC3 nothing parked or waiting', `${ctx.report.parked.length} ${rec.waits.length}`, '0 0');
}

// AC3: the third handoff in a row partway through one stage, with no commit of its own since the last,
// parks the ticket with the merge-base's writes and line.
{
  const state = stateDir();
  brief(state, { left: ['finish the review round'], context: 52, threshold: 45 });
  const git = (args) => (args[0] === 'rev-parse' ? 'def456' : '0');
  const { ctx, rec } = liveCtx(state, { git });
  const tk = { key: 'K-1', worktree: '/wt/K-1', branch: 'task/K-1-x', handoff_mid: '4b', handoff_repeats: 1, handoff_head: 'abc123', handoff_stage: '4b', handoff_pct: 60 };
  handedOff(ctx, tk, 'Stage 4b', { log: LOG, h: H, imgs: null, stopped: '' });
  const next = raisedThreshold(60);
  const why = 'handed off partway through Stage 4b 3 times in a row on context (52% used; handoff-threshold 45), so no session was spawned: its sessions leave Stage 4b no further. ' +
    `${RESUME_OR_ZERO(tk, '4b', next != null && next <= 60 ? { cap: 60 } : { next })}`;
  t('AC3 a repeat clears its run and parks, as at the merge-base', j(rec.q),
    j([['set', 'K-1', 'handoff_mid=null', 'handoff_repeats=null', 'handoff_mid_runs=null', 'handoff_stuck=null'], ['park', 'K-1', why]]));
  t('AC3 and is reported parked', j(ctx.report.parked), j([`K-1: ${why}`]));
  t('AC3 its own commits since the last handoff were counted', j(rec.git[1]?.slice(0, 5)), j(['rev-list', '--count', '--no-merges', '--cherry-pick', '--right-only']));
}

// DS-1646: the same handoff, asked for by the pass as the default login passed its switch share, is a
// login switch: it neither parks nor counts toward the run of context handoffs, nor raises the threshold.
{
  const state = stateDir();
  brief(state, { left: ['finish the review round'], context: 12, threshold: 45 });
  const git = (args) => (args[0] === 'rev-parse' ? 'abc123' : '0');
  const { ctx, rec } = liveCtx(state, { git });
  const tk = { key: 'K-1', worktree: '/wt/K-1', branch: 'task/K-1-x', session_id: 's-9', share_handoff: 's-9', handoff_mid: '4b', handoff_repeats: 1, handoff_mid_runs: 2, handoff_stuck: 1, handoff_head: 'abc123', handoff_stage: '4b', handoffs: 3 };
  handedOff(ctx, tk, 'Stage 4b', { log: LOG, h: H, imgs: null, stopped: '' });
  t('DS-1646 a switch-share handoff keeps the run of context handoffs as it was', j(rec.q), j([['set', 'K-1', 'state=triaged', 'handoff=pending', 'handoff_stage=4b', 'handoff_mid=4b', 'handoff_repeats=1',
    'handoff_mid_runs=2', 'handoffs=4', 'handoff_head=abc123', 'handoff_stuck=1', 'handoff_cost=1.25']]));
  t('DS-1646 and is reported as the switch share, not context', j(ctx.report.advanced), j(['K-1 handed off partway through Stage 4b as its login passed the switch share: queued for a fresh session from Stage 4b']));
  t('DS-1646 nothing parked', ctx.report.parked.length, 0);
  // Another session's share handoff record is not this one's: the stageless repeat parks as before.
  const s2 = stateDir();
  brief(s2, { left: ['finish the review round'], context: 52, threshold: 45 });
  const two = liveCtx(s2, { git: (args) => (args[0] === 'rev-parse' ? 'def456' : '0') });
  handedOff(two.ctx, { ...tk, share_handoff: 's-8', handoff_head: 'abc123', handoff_pct: 60 }, 'Stage 4b', { log: LOG, h: H, imgs: null, stopped: '' });
  t('DS-1646 a share record naming another session counts as context', two.rec.q.at(-1)?.[0], 'park');
}

// AC3: a handoff to a stage no session starts at parks, naming it.
{
  const state = stateDir();
  const { ctx, rec } = liveCtx(state);
  handedOff(ctx, { key: 'K-1' }, 'lunch', { log: LOG, h: H, imgs: null, stopped: '' });
  t('AC3 an unknown stage parks', rec.q[0]?.[0] === 'park' && rec.q[0][2].startsWith('handed off to "lunch", which no session starts at'), true);
}

// A finished ticket is recorded done with its cost so far, its decisions, its closing line and its scope.
{
  const state = stateDir();
  const { ctx, rec } = liveCtx(state);
  recordDone(ctx, { key: 'K-1', handoff_cost: '0.50' }, { log: LOG, h: H, pr: 7, summary: 'opened PR #7', line: 'PR #7 opened', sets: ['tracker_steps=due'] });
  t('done: its writes are the merge-base\'s', j(rec.q), j([['set', 'K-1', 'cost=1.75'],
    ['set', 'K-1', 'state=done', 'handoff_stage=null', 'result.summary=opened PR #7', 'result.pr=7', 'tracker_steps=due']]));
  t('done: reported, its PR checked for a closing line and its scope recorded', `${j(ctx.report.done)} ${j(rec.closes)} ${j(rec.scoped)}`, `${j(['K-1: PR #7 opened'])} ${j([['K-1', 7]])} ${j(['K-1'])}`);
}

// The exit code the spawn recorded counts only for the session it names.
{
  const state = stateDir();
  writeFileSync(join(state, 'workers', 'K-1.exit.json'), j({ session: 'sid-1', code: 3 }));
  const { ctx } = liveCtx(state);
  t('exit code: its own session\'s', exitCodeOf(ctx, 'K-1', 'sid-1'), 3);
  t('exit code: none for another session', exitCodeOf(ctx, 'K-1', 'sid-2'), null);
  t('exit code: none where nothing was recorded', exitCodeOf(ctx, 'K-2', 'sid-1'), null);
}

// DS-1491 AC4: the upload queue paused on GitHub's page is logged as a serious desk finding naming the
// change, once for each page record, so a fix is queued.
{
  const state = stateDir();
  const deskFindings = [];
  const ctx = { state, deskFindings };
  const page = { at: '2026-12-09T17:45:00.000Z', why: "GitHub's PR page changed: the comment composer could not be focused by a click or directly", repo: 'acme/widgets', pr: 7, install: '/r/1' };
  pageFinding(ctx, page);
  pageFinding(ctx, page);
  const f = deskFindings[0];
  t('DS-1491 AC4: one finding, serious, naming the page change', j([deskFindings.length, f?.label, f?.what.includes(page.why), f?.evidence.includes('desk/bin/pr-composer.mjs')]), j([1, 'serious', true, true]));
  addFindings(deskFindings, state);
  const next = { state, deskFindings: [] };
  pageFinding(next, page);
  t('DS-1491 AC4: not logged again by a later pass', next.deskFindings.length, 0);
  pageFinding(next, { ...page, install: '/r/2', at: '2026-12-10T09:00:00.000Z' });
  t('DS-1491 AC4: a page change a later release finds is its own finding', next.deskFindings.length, 1);
}

// An upload step that fails at the upload queue is said with its cause and recorded for
// needs-you as the pass ends, and the next pass with none removes the record. The queue file here is a
// directory, so it can be neither read nor written.
{
  const state = stateDir();
  const home = join(state, 'home');
  mkdirSync(join(home, 'upload-queue.json'), { recursive: true });
  const was = process.env.DESK_HOME;
  process.env.DESK_HOME = home;
  const ctxOf = () => {
    const { ctx } = liveCtx(state);
    return Object.assign(ctx, { main: state, bin: '/bin', GH_REPO: 'acme/widgets', QUEUE_FILE: join(state, 'queue.json'), uploadPerm: 'yes', selfTested: true,
      uploadedThisPass: new Set(), pumpedThisPass: new Set(), uploadStop: null, uploadFaults: [], deskFindings: [],
      E: { ...ctx.E, browserProfile: () => join(state, 'profile') }, prBody: () => ({ body: '_drag a.png_' }), report: { advanced: [], parked: [], done: [], failed: [] } });
  };
  const ctx = ctxOf();
  pumpUploads(ctx);
  uploadShots(ctx, { key: 'K-1' }, '7', join(state, 'images', 'K-1'));
  t('DS-1603 AC2: each failed step is said in the report with its cause', j([/^the machine's upload queue did not run: EISDIR/, /^the upload queue's results were not read: EISDIR/, /^K-1: image upload to PR #7 did not join the machine's upload queue: EISDIR.*; a later pass tries again$/].map((re) => ctx.report.failed.some((l) => re.test(l)))), j([true, true, true]));
  t('DS-1603 AC2: nothing is recorded before the pass settles it', readUploadFault(state), null);
  settleUploadFaults(ctx);
  const rec = readUploadFault(state);
  t('DS-1603 AC2: the record names the ticket and PR whose upload did not join', j(rec?.faults.filter((f) => f.pr).map((f) => [f.key, f.pr])), j([['K-1', 7]]));
  const again = ctxOf();
  pumpUploads(again);
  settleUploadFaults(again);
  t('DS-1603 AC2: a fault that lasts keeps when it began', readUploadFault(state)?.since, rec?.since);
  rmSync(join(home, 'upload-queue.json'), { recursive: true });
  const clear = ctxOf();
  pumpUploads(clear);
  settleUploadFaults(clear);
  t('DS-1603 AC2: the next pass with none removes it', `${readUploadFault(state)} ${clear.report.failed.length}`, 'null 0');
  if (was === undefined) delete process.env.DESK_HOME; else process.env.DESK_HOME = was;
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
