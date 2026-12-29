// suite: pass red base run: a red base's repair asked for, followed, replaced, capped or held back, and one another PR made needless closed
// layer: L1
// covers: desk/bin/pass/red-base-run.mjs
import { readAsks } from '../desk/bin/asks.mjs';
import { readRuns } from '../desk/bin/base-format.mjs';
import {
  FOLLOW_FILE,
  redSignature,
  repairFields,
  repairTicket,
  repairTriage,
} from '../desk/bin/base-red.mjs';
import * as E from '../desk/bin/desk-env.mjs';
import {
  checkOwedBase,
  closeNeedlessRepairs,
  mainGit,
  repairRedBase,
} from '../desk/bin/pass/red-base-run.mjs';
import { BASE_FORMAT } from '../desk/bin/pass/settle.mjs';
import { scratch } from './scratch.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-red-base-run-');
let n = 0;
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const RED_SHA = 'a'.repeat(40), HEAD_SHA = 'b'.repeat(40);
const SINCE = ago(2);
const KEY = E.baseRedKey('main', SINCE), SECOND = E.baseRedKey('main', SINCE, 2);
const RUN = 'https://github.com/o/r/actions/runs/901/job/7';
const redOf = (branch = 'main') => ({ branch, at: ago(0), since: SINCE, sha: RED_SHA, repair_key: E.baseRedKey(branch, SINCE), merges: [], checks: [{ name: 'tests', sha: RED_SHA, url: RUN }] });

// The real endOnGitStop exits the process, so its stand-in throws this: nothing after the call runs.
const PASS_ENDED = new Error('the pass ended');

// The context pass.mjs builds, with every process, GitHub read and queue write stubbed and recorded.
// `answer(args)` is what a stubbed gh or git call prints, or null for a failed one.
function redCtx(tickets = [], { answer = () => '', head = 'failure', rows = {}, ...extra } = {}) {
  const state = join(T, `state-${++n}`);
  mkdirSync(join(state, 'tickets'), { recursive: true });
  const q = { tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) };
  const rec = { q: [], calls: [], lines: [], rotated: [], taken: [], ended: [], killed: [], stops: [] };
  const lists = Object.fromEntries(['advanced', 'clears', 'done', 'failed', 'recovered', 'stalled'].map((k) => [k, []]));
  const ctx = {
    state, dry: false, main: '/main', bin: '/release/bin', report: lists,
    queue: () => q, q: (...a) => { rec.q.push(a); return ''; }, qTry: (a) => { rec.q.push(a); return { ok: true, out: '' }; },
    E: { ...E, configValues: (k) => rows[k] ?? null, classPerm: () => 'yes', rotateRound: (k) => rec.rotated.push(k), batchBase: () => 'feature/x', commandPrefix: () => '' },
    shOut: (cmd, args) => { rec.calls.push([cmd, ...args]); const out = answer(args); return out == null ? { ok: false, out: 'HTTP 500' } : { ok: true, out }; },
    readOrThrow: (what, cmd, args) => { rec.calls.push([cmd, ...args]); return answer(args); },
    PASS_AT: ago(0), GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', WORKTREES: '/worktrees',
    BASE_RED: redOf(), BASE_NOW: { state: 'red', sha: RED_SHA, checks: redOf().checks }, BASE_PUSH: { ok: true, key: 'batch-base-push', perm: 'yes' },
    BASE_RERAN_FILE: join(state, 'base-red-reran.json'), baseReran: () => [], baseTimeouts: () => [], ghRun: () => null, jobAnnotations: () => [],
    CAP_ASK_STOP: 'so desk starts no further repair', isCapAsk: (text, b) => text.startsWith(`${b} is still red on `),
    RECONCILE_MODES: {}, LIVE: { repo: 'o/r', tick: null, lists: () => null },
    headRead: () => ({ tip: () => ({ sha: HEAD_SHA }), runs: () => [{ name: 'tests', status: 'completed', conclusion: head, url: RUN }], seen: () => 0, waiting: () => [], work: () => 'ran' }),
    repairScope: () => ({ isRepair: (k) => E.isBaseRedKey(k, 'main'), repairKey: ctx.BASE_RED ? ctx.baseRedRepairKey : null, secondKey: ctx.BASE_RED ? SECOND : null }),
    ownFixTree: () => null, pushRepairFix: () => null, pushRowsDenied: () => [], dirtyTree: () => false, branchHead: () => null,
    takenRerun: (what) => rec.taken.push(what), lastLine: (s) => String(s).split('\n').pop(), slotOpts: () => ({}), endOnGitStop: (r, o) => { rec.ended.push([r, o]); throw PASS_ENDED; },
    ensureBaseWorktree: () => { throw new Error('no base worktree is made here'); }, runBaseFormat: () => { throw new Error('no format run is made here'); },
    PHASE_HANDLERS: { report: (a) => rec.lines.push(`${a.list}: ${a.line}`) },
    CLEARS_HANDLERS: { write: (a) => { rec.q.push(['set', a.key, ...a.fields]); return true; }, 'drop-worktree': () => 'its worktree was removed' },
    facts: { write: (what, a, run) => run() },
    ADVANCE_HANDLERS: { kill: (a) => { rec.killed.push(a.sid); return { read: true, left: [] }; } }, advanceLog: () => null, recordStopRow: (x, log, acts) => rec.stops.push([x.key, log, acts]),
    baseRedRepair: null, baseRedRepairKey: null, baseRedRepairMark: null, baseRedRepairSince: null,
    ...extra,
  };
  return { ctx, rec, state };
}
const ticketFile = (state, key) => join(state, 'tickets', `${key}.md`);
// The calls besides the read of the open PRs a red base makes, to find another desk's repair of it.
const otherCalls = (rec) => rec.calls.filter((c) => !(c[0] === 'gh' && c[1] === 'pr' && c[2] === 'list'));

// A green base asks for nothing.
{
  const { ctx, rec } = redCtx([], { BASE_RED: null });
  repairRedBase(ctx);
  t('a base that is not red admits nothing', j([rec.q, rec.calls, ctx.baseRedRepair, ctx.baseRedRepairKey]), '[[],[],null,null]');
}

// A red base admits its repair.
{
  const { ctx, rec, state } = redCtx();
  repairRedBase(ctx);
  t('AC3 a red base admits its repair: the queue writes', j(rec.q), j([['admit', KEY, '--by', 'base-red'], ['set', KEY, ...repairFields(ctx.BASE_RED)]]));
  t('AC3 its key, mark and since are set for later phases', j([ctx.baseRedRepairKey, ctx.baseRedRepairMark, ctx.baseRedRepairSince]), j([KEY, KEY, SINCE]));
  t('AC3 its state for the batch line', j(ctx.baseRedRepair), j({ key: KEY, state: 'admitted to start as a slot frees' }));
  t('AC3 its ticket file and triage record are written, and an earlier round moved aside',
    j([readFileSync(ticketFile(state, KEY), 'utf8') === repairTicket(ctx.BASE_RED), j(JSON.parse(readFileSync(join(state, 'triage', `${KEY}.json`), 'utf8'))) === j(repairTriage(ctx.BASE_RED)), rec.rotated]), j([true, true, [KEY]]));
  t('AC3 its one call reads the open PRs', j([rec.calls.length, otherCalls(rec)]), '[1,[]]');
}
{
  const { ctx, state } = redCtx([], { qTry: () => ({ ok: false, out: 'busy\nqueue locked' }) });
  repairRedBase(ctx);
  t('an admission the queue refuses is the person\'s', j(ctx.baseRedRepair), j({ off: `its repair ticket ${KEY} could not be admitted (queue locked)`, needs: true }));
  t('and the ticket file it wrote first stands', existsSync(ticketFile(state, KEY)), true);
}
{
  const { ctx, rec, state } = redCtx([], { dry: true });
  repairRedBase(ctx);
  t('a dry run says so and writes nothing', j([ctx.baseRedRepair, rec.q, existsSync(ticketFile(state, KEY))]), j([{ key: KEY, state: 'to be admitted (dry run)' }, [], false]));
}
{
  const { ctx, rec } = redCtx([], { BASE_PUSH: { ok: false, key: 'batch-base-push', perm: 'ask' } });
  repairRedBase(ctx);
  t('with no push grant none is admitted, and the line names the row', j([ctx.baseRedRepair, rec.q]), j([{ off: 'config §3 batch-base-push is "ask", so no worker is started to repair it' }, []]));
}
{
  const { ctx, rec } = redCtx([], { head: 'success' });
  repairRedBase(ctx);
  t('a base whose head has passed holds the repair back, its mark saying it waits', j([ctx.baseRedRepair, ctx.baseRedRepairMark, rec.q]),
    j([{ key: KEY, first: `main's head ${HEAD_SHA.slice(0, 12)} passed "tests", so the older failure needs no repair`, dead: true }, `${KEY} waiting`, []]));
}

// A run the runner failed is re-run once before any repair.
{
  const jobs = { jobs: [{ name: 'tests', databaseId: 7, status: 'completed', conclusion: 'failure', steps: [{ name: 'Install dependencies', conclusion: 'failure' }] }] };
  const { ctx, rec } = redCtx([], { ghRun: () => jobs });
  repairRedBase(ctx);
  t('a run whose setup step failed is re-run, kept as re-run, and admits nothing yet',
    j([otherCalls(rec), rec.taken, JSON.parse(readFileSync(ctx.BASE_RERAN_FILE, 'utf8')).runs, rec.q, ctx.baseRedRepair.key, !!ctx.baseRedRepair.first]),
    j([[['gh', 'run', 'rerun', '901', '--repo', 'o/r', '--failed']], ['reran run 901 on the red base'], ['901'], [], KEY, true]));
}

// Past the cap on repairs of one failure, the person is asked once.
{
  const sig = redSignature(redOf());
  const repairs = [[5, 41], [3, 42]].map(([h, pr]) => ({ key: E.baseRedKey('main', ago(h)), state: 'done', merged_at: ago(h), result: { pr }, red_sig: sig }));
  const { ctx, rec, state } = redCtx(repairs);
  repairRedBase(ctx);
  const named = repairs.map((r) => `${r.key} (PR #${r.result.pr})`).join(', ');
  const asks = readAsks(state);
  t('AC3 at the repair cap no repair is admitted: the ask is marked on the newest merged repair', j(rec.q), j([['set', repairs[1].key, `cap_asked=${asks[0]?.id}`, `cap_spell=${SINCE}`]]));
  t('AC3 its line needs the person', j(ctx.baseRedRepair), j({ key: KEY, line: `2 repairs of main merged within 24 hours (${named}) and it is still red on "tests", failing as it did for them, so no further repair starts for that failure: asked on needs-you`, needs: true }));
  t('AC3 its mark says it is capped', ctx.baseRedRepairMark, `${KEY} capped`);
  t('AC3 one ask names the repairs, what is blocked and what to do', j([asks.length, asks[0]?.text]), j([1, `main is still red on "tests" after 2 repairs of that same failure merged within 24 hours (${named}), so desk starts no further repair: `
    + 'blocked: every merge into main, as the merge driver merges nothing into it until it reads green. '
    + `Failing: no test file named in its log (run tests: ${RUN}). `
    + 'Recommended: read why PR #41 and PR #42 did not hold, then fix main by hand with a PR into it, or requeue a repair once you know why it keeps failing. '
    + 'Meanwhile desk holds every PR into main, starts a repair for any different failure, and takes this item off once main reads green.']));
  rec.q.length = 0;
  repairRedBase(ctx);
  t('a second pass finds that ask and raises no other', j([readAsks(state).length, rec.q]), '[1,[]]');
  t('no call is made but the reads of the open PRs', j(otherCalls(rec)), '[]');
}

// An earlier spell's repair still open is told of this red instead.
{
  const early = { key: E.baseRedKey('main', ago(30)), state: 'queued' };
  const { ctx, rec, state } = redCtx([early]);
  repairRedBase(ctx);
  t('an earlier repair still open has this red noted on it, and no second is admitted', j(rec.q), j([['set', early.key, `red_again=${j({ key: KEY, at: SINCE, sha: RED_SHA, checks: [{ name: 'tests', url: RUN }] })}`]]));
  t('its ticket file says so', readFileSync(ticketFile(state, early.key), 'utf8').startsWith(`\nmain went red again since this ticket was made: tests (run ${RUN}) at ${RED_SHA.slice(0, 12)}, since ${SINCE}.`), true);
  t('and the line names it', j(ctx.baseRedRepair), j({ key: early.key, state: 'queued, the repair of an earlier red, so no second repair is admitted: this red (tests) is noted on it' }));
}

// A repair that stalled is followed by an open PR that fixes the red, else replaced by a second.
const parked = { key: KEY, state: 'parked', park: { question: 'which way?' } };
const openPr = { number: 55, headRefOid: HEAD_SHA, statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] };
{
  const { ctx, rec, state } = redCtx([parked, { key: 'DS-9', state: 'done', result: { pr: 55 } }], { answer: (a) => (a[0] === 'pr' ? j([openPr]) : 'ahead') });
  repairRedBase(ctx);
  t('a stalled repair: an open PR that fixes the red is followed in its place', j([ctx.baseRedRepair, rec.q]), j([{ key: KEY,
    state: `parked (which way?), so open PR #55 (DS-9) is followed in its place: it passes tests on a head holding ${RED_SHA.slice(0, 12)}, so no second repair starts, and the merge driver lets it in`, held: true }, []]));
  t('and the merge driver is told of it', readFileSync(join(state, FOLLOW_FILE), 'utf8').trim(), j({ repair_key: KEY, pr: 55, key: 'DS-9' }));
  const compares = () => rec.calls.filter((c) => c[1] === 'api').length;
  repairRedBase(ctx);
  t('a compare is read once a pass', compares(), 1);
}
{
  const { ctx, rec } = redCtx([parked], { answer: () => '[]' });
  repairRedBase(ctx);
  t('with no such PR a second repair of the spell is admitted', j([rec.q[0], ctx.baseRedRepair]), j([['admit', SECOND, '--by', 'base-red'], { key: SECOND, state: `admitted to start as a slot frees, as ${KEY} is parked (which way?) and no open PR fixes the red` }]));
}
{
  const { ctx, rec } = redCtx([parked], { answer: () => { throw new Error('unread'); } });
  repairRedBase(ctx);
  t('with the open PRs unread nothing is admitted until a later pass', j([rec.q, ctx.baseRedRepair.dead, ctx.baseRedRepair.state]), j([[], true, 'parked (which way?), and the open PRs could not be read, so no second repair starts until a later pass reads it']));
}

// Another desk's open repair PR for the same red holds this one back (pass/repair-yield.mjs, DS-2108).
{
  const theirs = { number: 60, headRefOid: HEAD_SHA, headRefName: `fix/${E.baseRedKey('main', ago(3))}`, body: '', url: 'https://github.com/o/r/pull/60', author: { login: 'second-account' }, statusCheckRollup: [] };
  const answer = (a) => (a[0] === 'pr' ? j([theirs]) : 'ahead');
  {
    const { ctx, rec } = redCtx([], { answer });
    const y = repairRedBase(ctx);
    t('another desk\'s open repair PR: none is admitted, and the wait is returned for later phases', j([rec.q, y.pr, y.branch, y.author]), j([[], 60, theirs.headRefName, 'second-account']));
    t('the red\'s line and mark name that PR', j([ctx.baseRedRepair, ctx.baseRedRepairMark]), j([{ key: KEY, line: y.line }, `${KEY} waits on #60`]));
  }
  {
    const { ctx, rec } = redCtx([{ key: KEY, state: 'running', session_id: 's-1', branch: `fix/${KEY}` }], { answer });
    repairRedBase(ctx);
    t('a repair running here is stopped by its session, parked on that PR, and its stop recorded', j([rec.killed, rec.q.map((a) => a.slice(0, 2)), rec.stops]),
      j([['s-1'], [['park', KEY], ['set', KEY]], [[KEY, { h: '' }, [{ type: 'kill', key: KEY }]]]]));
  }
  {
    const waiting = { key: KEY, state: 'parked', session_id: 's-1', branch: `fix/${KEY}`, wait_pr: { pr: 60, url: theirs.url, branch: theirs.headRefName, author: 'second-account', since: ago(1), stopped: true } };
    const { ctx, rec } = redCtx([waiting], { BASE_RED: null, answer: (a) => (a[1] === 'list' ? '[]' : j({ state: 'CLOSED', mergedAt: null, mergeCommit: null })) });
    const y = repairRedBase(ctx);
    t('on a base not red, a repair waiting on a PR that closed unmerged goes on', j([y, rec.q.length, rec.q[0]?.slice(0, 3), ctx.baseRedRepair]), j([null, 1, ['set', KEY, 'state=triaged'], null]));
  }
}

// The format settle on a batch base.
const fmt = (mode, more = {}) => {
  const red = redOf('feature/x');
  return redCtx([], { BASE_RED: red, BASE_NOW: { state: 'red', sha: RED_SHA, checks: red.checks }, RECONCILE_MODES: { [BASE_FORMAT]: mode }, rows: { 'fix-checks': ['tests: format'], 'format-cmd': ['npm run fmt'] }, ...more });
};
{
  const commit = 'c'.repeat(40);
  const { ctx, rec, state } = fmt('on', { ensureBaseWorktree: () => ({ ok: true, path: '/worktrees/base' }), runBaseFormat: (o) => ({ outcome: 'pushed', commit, asked: o.sha }) });
  repairRedBase(ctx);
  t('a base red only on formatting has the format run and pushed, and no repair admitted', j([rec.q, ctx.report.advanced.length, Object.values(readRuns(state)).map((r) => [r.outcome, r.commit])]), j([[], 1, [['pushed', commit]]]));
  t('its line holds the repair back', ctx.baseRedRepair.line.startsWith(`desk ran format (npm run fmt) on feature/x and pushed ${commit.slice(0, 12)}: no repair ticket is admitted while the runs of that commit are to come.`), true);
}
{
  const { ctx, rec, state } = fmt('on', { ensureBaseWorktree: () => ({ ok: true, path: '/worktrees/base' }), runBaseFormat: () => { throw new Error('killed'); } });
  let ended = null;
  try { repairRedBase(ctx); } catch (e) { ended = e; }
  t('a run that throws ends the pass on the git stop, its record saved first and no repair admitted',
    j([ended === PASS_ENDED, rec.ended.length, rec.ended[0]?.[1].status, Object.values(readRuns(state))[0]?.outcome, rec.q]), j([true, 1, 'error', 'stop', []]));
}
{
  const { ctx, rec } = fmt('shadow');
  repairRedBase(ctx);
  t('in shadow it says what it would run, and the repair is admitted as before', j([ctx.report.clears, rec.q[0]]),
    j([[`settle (shadow) ${BASE_FORMAT}: feature/x: would run format (npm run fmt) on it, red on "tests", and push what it changes as a fast-forward`], ['admit', E.baseRedKey('feature/x', SINCE), '--by', 'base-red']]));
}

// The base read again for a repair that owes its push.
{
  const owed = [{ key: KEY, state: 'done', push_owed: 'yes' }];
  const { ctx, rec, state } = redCtx(owed);
  checkOwedBase(ctx);
  t('a push owed with no current record has the driver\'s own check read the base', j(rec.calls),
    j([['node', '/release/bin/base-red.mjs', 'check', '--branch', 'main', '--repo', 'o/r', '--state', state, '--cache', join(state, 'merge-driver', 'base-runs.json')]]));
  const none = [redCtx([{ key: KEY, state: 'done' }]), redCtx(owed, { dry: true })];
  const current = redCtx(owed);
  writeFileSync(join(current.state, 'base-red.json'), j(redOf()));
  for (const x of [...none, current]) checkOwedBase(x.ctx);
  t('none is made with no push owed, in a dry run, or with the record current', j([...none, current].map((x) => x.rec.calls.length)), '[0,0,0]');
}

// A repair another PR made needless is closed and recorded done by it.
{
  const draft = { key: KEY, state: 'done', added_at: ago(2), branch: `fix/${KEY}`, worktree: null, result: { pr: 3560 }, pr_status: { pr: 3560, state: 'OPEN' } };
  const TIP = 'd'.repeat(40), at = ago(1);
  const git = (a) => (a.includes('--name-only') ? 'a.mjs' : a.includes('--first-parent') ? (a.includes('-1') ? TIP : `${TIP}\t${at}\tMerge pull request #77 from x/y`) : '');
  const { ctx, rec } = redCtx([draft], { BASE_RED: null, answer: git });
  ctx.mainGit = (args) => mainGit(ctx, args);
  closeNeedlessRepairs(ctx);
  const [write] = rec.q;
  t('AC3 a repair another PR made needless is recorded done by it', j([rec.q.length, write.slice(0, 2), ['state=done', 'result.pr=null', `merged_at=${at}`, `done_by=${j({ pr: 77, why: 'it fixed the red main this repair was for' })}`, 'closed_superseded=yes', `closed_tip=${TIP}`].map((f) => write.includes(f))]),
    j([1, ['set', KEY], Array(6).fill(true)]));
  t('AC3 its PR is closed unmerged, and that is its only write to GitHub', j(rec.calls.filter((c) => c[0] === 'gh').map((c) => c.slice(0, 6))), j([['gh', 'pr', 'close', '3560', '--repo', 'o/r']]));
  t('AC3 its report line is as before', j(rec.lines), j([`done: ${KEY}: its changes are all on main already (PR #77 fixed main): PR #3560 closed unmerged, recorded done by #77, no worker spawned; its worktree was removed`]));
  t('its git reads run in the main checkout', rec.calls.filter((c) => c[0] === 'git').every((c) => c[1] === '-C' && c[2] === '/main'), true);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
