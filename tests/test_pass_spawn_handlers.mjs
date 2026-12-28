// suite: pass spawn handlers: what the spawn loop does at each step of a candidate, and the holds and checks those steps read
// layer: L1
// covers: desk/bin/pass/spawn-handlers.mjs
import { readAsks } from '../desk/bin/asks.mjs';
import {
  SPAWN_HANDLERS,
  busyNow,
  busyWorktree,
  endReview,
  fixStarted,
  holdForTalk,
  pushCause,
  recordWorkerHead,
  startsFresh,
} from '../desk/bin/pass/spawn-handlers.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-spawn-handlers-');
// Desk's home and configs are scratch, and the repo is named, so no handler asks git which it is.
Object.assign(process.env, { DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_REPO_OVERRIDE: 'o/r' });
let n = 0;
const AT = '2026-12-01T10:00:00.000Z';
const [HEAD, TIP, OTHER] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const LISTS = ['advanced', 'clears', 'done', 'failed', 'parked', 'recovered', 'stalled'];

// The context pass.mjs builds, with every process, GitHub read and queue write stubbed and recorded.
// `git` answers a git call by its arguments joined with spaces, less `-C <worktree>`: the first entry the
// call starts with, null failing it, and '' for a call it does not name.
function loopCtx({ git = {}, pr = null, perms = {}, tickets = {}, ...extra } = {}) {
  const root = join(T, `c-${++n}`), state = join(root, 'state'), WORKTREES = join(root, 'wt');
  mkdirSync(join(WORKTREES, 'DS-1'), { recursive: true });
  mkdirSync(state, { recursive: true });
  const rec = { q: [], calls: [], waits: [], slots: [], unread: [], stages: [], scans: [] };
  const answer = (args) => {
    const said = args.join(' ').replace(/^-C \S+ /, '');
    const hit = Object.keys(git).find((k) => said.startsWith(k));
    return hit === undefined ? '' : git[hit];
  };
  const ctx = {
    state, dry: false, main: '/main', health: { line: null, push: [] }, report: Object.fromEntries(LISTS.map((k) => [k, []])),
    q: (...a) => { rec.q.push(a); return 'ok'; }, queue: () => ({ tickets }), triageRec: () => null, sayWait: (cause, line) => rec.waits.push([cause, line]),
    E: { permission: (k) => perms[k] ?? 'yes', repoStateOf: (s) => s, currentRepo: () => ({ slug: 'o__r' }), configValues: () => null, isNone: () => false, runBin: () => '/release/bin', configPathOrNull: () => '/config.md' },
    PASS_AT: AT, WORKTREES, GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', BASE: null, QUEUE_FILE: '/queue.json', bootMs: null, conflictHandle: ['me'],
    shOut: (cmd, args) => { rec.calls.push([cmd, ...args].join(' ')); const out = answer(args); return out == null ? { ok: false, out: 'fatal: no' } : typeof out === 'string' ? { ok: true, out } : out; },
    readOrThrow: (what, cmd, args) => { rec.calls.push([cmd, ...args].join(' ')); if (!pr) throw new Error('HTTP 502'); return j(pr); },
    lastLine: (s) => String(s).split('\n').pop(), prVerdict: () => 'PR #7 is green', thenStage: (x, o) => rec.stages.push([x.key, o.stage]),
    previewSlot: () => ({ id: 's' }), keepSlot: () => rec.slots.push('kept'), freeSlot: () => rec.slots.push('freed'),
    writerHold: () => null, conversationHold: () => null, userHold: () => null, scanWorker: (o) => rec.scans.push(o), workerHeadRecord: () => null,
    UNREADS: { note: (at, why) => rec.unread.push([at.pr, why]), got: () => {} },
    PHASE_HANDLERS: { report: () => 'reported' }, CHAIN: null, CHAIN_IN: { pin: null }, PIN_MOVED: null, chainTakesTicket: () => false, clearsRead: { pr: () => ({ state: 'MERGED' }) },
    holdsOnBudget: () => false, kindArgs: (a) => ['--kind', a.kind], lockQueueHeld: [], lockQueueHolds: () => true, loginRefused: [], personStall: (l) => rec.waits.push(['stall', l]),
    refreshReadRepos: () => { rec.calls.push('refresh'); return []; }, shippedElsewhere: () => null, readRepoFailures: null, dbDown: null, attempts: 0, cloudAttempts: 0,
    ...extra,
  };
  return { ctx, rec, wt: join(WORKTREES, 'DS-1') };
}
const fixing = (extra = {}) => ({ key: 'DS-1', fix: { kind: 'checks', pr: 7, try: 1, of: 3, head: HEAD, at: AT }, worker_head: { sha: HEAD }, ...extra });
// A branch one commit ahead of origin, at the head its last worker left.
const ahead = (more = {}) => ({ 'diff --name-only HEAD': '', 'rev-parse --abbrev-ref HEAD': 'fix/DS-1', 'rev-list --count origin/fix/DS-1..HEAD': '1', 'rev-parse HEAD^{tree}': 'tree-1', 'rev-parse HEAD': HEAD, ...more });
const AHEAD = 'its branch fix/DS-1 is 1 commit(s) ahead of origin/fix/DS-1, not pushed';
const REJECTED = { ok: false, out: '! [rejected] fix/DS-1 (non-fast-forward)' };

// ---- a worktree in use
{
  const talk = 'a Desk conversation works in its worktree';
  const { ctx, rec } = loopCtx({ conversationHold: () => talk, userHold: () => { throw new Error('the process table is not read'); } });
  t('AC3 a worktree a live conversation holds is the person\'s step', j(busyWorktree(ctx, fixing())), j({ why: talk, cause: 'step' }));
  t('AC3 and nothing in it is read or pushed', j([rec.calls, rec.q]), '[[],[]]');
  holdForTalk(ctx, 'DS-1', talk, 'rerun');
  t('AC3 a start held for one waits on the cause given, recorded on the ticket', j([busyNow.get('DS-1'), rec.q, rec.waits]),
    j(['rerun', [['set', 'DS-1', `worktree_busy=${j({ why: talk, at: AT })}`]], [['rerun', `DS-1: WORKTREE IN USE — ${talk}, so no worker was spawned. The next pass looks again`]]]));
  const dry = loopCtx({ dry: true });
  holdForTalk(dry.ctx, 'DS-1', talk);
  t('AC3 a dry run says it and records nothing', j([dry.rec.q.length, dry.rec.waits.length]), '[0,1]');
}
{
  const { ctx } = loopCtx({ writerHold: () => 'its last session may still write to its branch' });
  t('AC3 a last session that may still write holds it first', busyWorktree(ctx, fixing())?.why, 'its last session may still write to its branch');
  t('AC3 a process in it holds it', busyWorktree(loopCtx({ userHold: () => 'node works in it' }).ctx, { key: 'DS-1' })?.why, 'node works in it');
  t('AC3 a ticket with no worktree, or one in the cloud, is free', j([busyWorktree(loopCtx().ctx, { key: 'DS-9' }), busyWorktree(loopCtx({ userHold: () => 'x' }).ctx, { key: 'DS-1', location: 'cloud' })]), '[null,null]');
}
// A fix try's worktree: its last worker's commits are pushed, never anyone else's.
{
  const { ctx, rec } = loopCtx({ git: ahead() });
  t('AC3 its last worker\'s commits do not hold it, unpushed until its spawn', j([busyWorktree(ctx, fixing()), rec.calls.some((c) => c.includes(' push '))]), '[null,false]');
  t('AC3 as it spawns they are pushed, no force, and the preview slot kept', j([busyWorktree(ctx, fixing(), { push: true }), rec.calls.filter((c) => c.includes(' push ')).map((c) => c.replace(/-C \S+ /, '')), rec.slots, ctx.report.recovered]),
    j([null, ['git push origin fix/DS-1'], ['kept'], ['DS-1: pushed fix/DS-1 to aaaaaaaaa, the head its last worker left, before its fix try']]));
  t('AC3 commits no worker of it made hold it', j(busyWorktree(loopCtx({ git: ahead() }).ctx, fixing({ worker_head: { sha: OTHER } }), { push: true })), j({ why: AHEAD, cause: 'step' }));
  t('AC3 §3 git-push not yes holds it as a grant', busyWorktree(loopCtx({ git: ahead(), perms: { 'git-push': 'ask' } }).ctx, fixing(), { push: true })?.cause, 'grant');
  t('AC3 a push waiting on the preview slot waits on it', busyWorktree(loopCtx({ git: ahead(), previewSlot: () => ({ wait: 'waits' }) }).ctx, fixing(), { push: true })?.cause, 'slot');
  t('AC3 a push that got no answer or a 5xx is tried again, any other refusal is the person\'s', j([pushCause({ unreached: true, out: '' }), pushCause({ out: 'fatal: The requested URL returned error: 502' }), pushCause({ out: 'remote: denied' })]), j(['rerun', 'rerun', 'step']));
}
{
  const dirty = { 'diff --name-only HEAD': 'a.mjs\nb.mjs', 'rev-parse --abbrev-ref HEAD': 'fix/DS-1', 'rev-parse HEAD': HEAD };
  const { ctx, rec } = loopCtx({ git: dirty });
  t('AC3 its interrupted worker\'s uncommitted changes go to its fix try', j([busyWorktree(ctx, fixing(), { push: true }), rec.q]), j([null, [['set', 'DS-1', 'fix.left_dirty=["a.mjs","b.mjs"]']]]));
  t('AC3 anyone else\'s hold it', busyWorktree(loopCtx({ git: dirty }).ctx, fixing({ worker_head: null }))?.cause, 'step');
}
// A push refused because its last worker rebased the branch.
{
  const same = loopCtx({ git: ahead({ 'push origin': REJECTED, 'rev-parse origin/fix/DS-1': TIP, [`rev-parse ${TIP}^{tree}`]: 'tree-1' }) });
  const x = fixing();
  t('AC3 origin\'s rewrite of the head with the same tree is adopted, not pushed over', j([busyWorktree(same.ctx, x, { push: true }), x.worker_head, same.rec.slots]), j([null, { sha: TIP, at: AT, adopted: HEAD }, ['freed']]));
  const rebased = (more) => loopCtx({ git: ahead({ 'push origin': REJECTED, 'rev-parse origin/fix/DS-1': TIP, [`rev-parse ${TIP}^{tree}`]: 'tree-2', ...more }) });
  const held = rebased({ 'cherry HEAD': `- ${OTHER}` });
  t('AC3 a head holding all origin has by its patch is pushed with a lease on that tip', j([busyWorktree(held.ctx, fixing(), { push: true }), held.rec.calls.at(-1).replace(/-C \S+ /, '')]), j([null, `git push --force-with-lease=fix/DS-1:${TIP} origin fix/DS-1`]));
  const lost = rebased({ 'cherry HEAD': `+ ${OTHER}` });
  const why = busyWorktree(lost.ctx, fixing(), { push: true });
  t('AC3 one lacking a commit of origin\'s holds, and nothing is forced', j([why.cause, why.why.includes('has 1 commit(s) the head does not hold by their patch'), lost.rec.calls.some((c) => c.includes('--force-with-lease'))]), '["step",true,false]');
  const inIt = rebased({ 'cherry HEAD': `+ ${OTHER}`, 'merge-base HEAD': OTHER });
  t('AC3 unless the head holds their change, read by a patch in reverse', j([busyWorktree(inIt.ctx, fixing(), { push: true }), inIt.ctx.report.recovered[0].includes('applies to it in reverse')]), '[null,true]');
  const undone = rebased({ 'log --format=%H%x1f': `${OTHER}\x1fEve\x1feve@x.y\x1ffix: x\x1e` });
  t('AC3 a push that would undo the pass\'s own attribution rewrite holds', busyWorktree(undone.ctx, fixing({ pass_rewrite: { branch: 'fix/DS-1', author: { name: 'Me', email: 'me@x.y' } } }), { push: true })?.why.includes('commit ccccccc authored as Eve <eve@x.y>, not Me <me@x.y>'), true);
}

// ---- a finished worker or review
{
  const { ctx, rec, wt } = loopCtx({ workerHeadRecord: (dir, was, at) => ({ sha: TIP, at }) });
  recordWorkerHead(ctx, { key: 'DS-1', session_id: 'sid' });
  t('AC3 an exited worker\'s transcript is scanned and its head recorded', j([rec.scans.map((s) => [s.key, s.session, s.repo]), rec.q]), j([[['DS-1', 'sid', '/main']], [['set', 'DS-1', `worker_head=${j({ sha: TIP, at: AT })}`]]]));
  rec.scans[0].ask('a key was printed');
  rec.scans[0].say('unreadable log');
  t('AC3 a key found is a security ask, and a scan that failed the person\'s step', j([readAsks(ctx.state).map((a) => a.kind), rec.waits]), j([['security'], [['step', 'unreadable log']]]));
  endReview(ctx, { key: 'R-1', session: 'rs', worktree: wt, state_dir: '/other' });
  t('AC3 an ended review is scanned in its own state, then its worktree removed', j([rec.scans[1].stateDir, rec.calls]), j(['/other', [`git -C /main worktree remove --force ${wt}`]]));
  const dry = loopCtx({ dry: true });
  recordWorkerHead(dry.ctx, { key: 'DS-1' });
  t('AC3 a dry run records no head and scans nothing', j([dry.rec.q, dry.rec.scans]), '[[],[]]');
}

// ---- the loop's steps
const step = (ctx, type, ticket, a = {}) => SPAWN_HANDLERS(ctx)[type]({ type, key: ticket.key, ...a }, { t: ticket });
{
  const stale = (pr, x = fixing(), extra = {}) => { const c = loopCtx({ pr, ...extra }); return [step(c.ctx, 'fix-try-stale', x), c]; };
  t('AC3 a try whose PR is open at its head stands', j([stale({ state: 'OPEN', headRefOid: HEAD })[0], stale(null, { key: 'DS-1' })[0]]), '[false,false]');
  const [merged, m] = stale({ state: 'MERGED', headRefOid: HEAD, mergedAt: AT });
  t('AC3 one whose PR merged ends with no worker, and the merge is recorded', j([merged, m.rec.q.map((a) => a.slice(0, 2)), m.rec.q[0].includes('fix.no_worker=true'), m.rec.q[1]]), j([true, [['set', 'DS-1'], ['merged', 'DS-1']], true, ['merged', 'DS-1', AT, '--pr', '7']]));
  t('AC3 and the report says so', m.ctx.report.done[0], `DS-1: its fix try 1 of 3 on PR #7 was not spawned, PR #7 merged at ${AT}: the try is finished and the ticket done on its PR again, recorded merged`);
  const [moved, h] = stale({ state: 'OPEN', headRefOid: TIP });
  t('AC3 one whose head moved ends too', j([moved, h.ctx.report.done[0].includes('head moved: PR #7 is at bbbbbbbbb, past aaaaaaaaa the try was made for')]), '[true,true]');
  t('AC3 a moved head never ends a try whose worker started', stale({ state: 'OPEN', headRefOid: TIP }, fixing({ fix: { ...fixing().fix, started: AT } }))[0], false);
  const [unread, u] = stale(null);
  t('AC3 a PR that cannot be read holds the try for the next pass', j([unread, u.rec.unread, u.rec.waits[0][0], u.rec.q]), j([true, [[7, 'HTTP 502']], 'rerun', []]));
  const [dry, d] = stale({ state: 'CLOSED', headRefOid: HEAD }, fixing(), { dry: true });
  t('AC3 a dry run records nothing', j([dry, d.rec.q, d.ctx.report.done[0].endsWith('(dry run: nothing recorded)')]), '[true,[],true]');
  t('AC3 a try spawning is stamped started once', j([fixStarted({ PASS_AT: AT }, fixing()), fixStarted({ PASS_AT: AT }, { key: 'DS-1' })]), j([[`fix.started=${AT}`], []]));
  t('AC3 only a ticket with no session, fix try or PR behind it starts fresh', j([{ key: 'DS-1' }, fixing(), { key: 'DS-1', resume: 'pending' }, { key: 'DS-1', handoff: 'pending' }, { key: 'DS-1', draft_pr: 4 }].map(startsFresh)), '[true,false,false,false,false]');
}
{
  const placement = { ghRepo: 'o/two', why: 'its files in scope are all in o/two' };
  const E = (h) => ({ ...loopCtx().ctx.E, admitInRepo: () => h });
  const ok = loopCtx({ E: E({ ok: true, line: 'admitted' }) });
  step(ok.ctx, 'hand-away', { key: 'DS-1' }, { placement });
  t('AC3 a ticket another repo owns is admitted there and dropped here', j([ok.rec.q, ok.ctx.report.done.length]), j([[['drop', 'DS-1']], 1]));
  const failed = loopCtx({ E: E({ ok: false, why: 'locked', cmd: 'admit it' }) });
  step(failed.ctx, 'hand-away', { key: 'DS-1' }, { placement });
  t('AC3 one that repo refuses parks', j([failed.rec.q[0].slice(0, 2), failed.ctx.report.parked.length]), j([['park', 'DS-1'], 1]));
  const behind = loopCtx({ tickets: { 'DS-1': { key: 'DS-1' }, 'DS-2': { key: 'DS-2', held_by: 'DS-1' } } });
  step(behind.ctx, 'hand-away', { key: 'DS-1' }, { placement });
  t('AC3 and so does one that tickets here are held behind', behind.ctx.report.parked[0].includes('but DS-2 is held behind it here: release or drop it'), true);
}
{
  const rows = (values) => { const c = loopCtx({ dry: true, triageRec: () => ({ renders: true }) }); c.ctx.E.configValues = (k) => values[k] ?? null; return step(c.ctx, 'rows-needed', { key: 'DS-1' }); };
  t('AC3 a ticket that renders with no test sign-in asks for the row', rows({ 'dev-cmd': ['npm run dev'] })?.startsWith('NEEDS ROW — DS-1 renders'), true);
  t('AC3 one with the row, or no app to run, does not', j([rows({ 'dev-cmd': ['npm run dev'], 'test-signin': ['a@b.c'] }), rows({})]), '[null,null]');
}
{
  const { ctx, rec } = loopCtx();
  const h = SPAWN_HANDLERS(ctx);
  t('AC3 the phases\' shared handlers are the loop\'s too', h.report(), 'reported');
  const gate = step(ctx, 'pilot-gate', { key: 'DS-1', pilot: { activity: 'build' } });
  t('AC3 the model pilot\'s gate is asked and, with no pilot approved, refuses', j([gate.admitted, typeof gate.refusal?.why, rec.calls]), '[false,"string",[]]');
  h['take-slot'](); h['take-slot'](); h['take-cloud-slot']();
  h['lock-queue-held']({ key: 'DS-1' }); h['busy-held']({ key: 'DS-3', cause: 'slot' });
  t('AC3 a slot of each kind is counted on the context, and what held a ticket kept', j([ctx.attempts, ctx.cloudAttempts, ctx.lockQueueHeld, busyNow.get('DS-3')]), j([2, 1, ['DS-1'], 'slot']));
  h['read-repos'](); h['read-repos']();
  t('AC3 the read-only repos are refreshed once a pass', j([rec.calls, ctx.readRepoFailures]), j([['refresh'], []]));
  h.park({ key: 'DS-1', line: 'its setup failed' });
  h['park-ask']({ key: 'DS-2', line: 'which repo?' }, { t: { key: 'DS-2' } });
  t('AC3 a failed start parks as a failure, and a question as a question', j(rec.q), j([['park', 'DS-1', '--kind', 'failure', 'its setup failed'], ['park', 'DS-2', '--kind', 'question', 'which repo?']]));
  h['db-down']({ why: 'connection refused' });
  t('AC3 a database found down fails the pass\'s health check from here on', j([ctx.health.line === ctx.dbDown.line, ctx.health.push.length, rec.waits.at(-1)]), j([true, 1, ['stall', ctx.dbDown.stall]]));
}
{
  const { ctx, rec } = loopCtx();
  step(ctx, 'record-done', { key: 'DS-1' }, { how: 'PR #9 merged', pr: 9, line: 'DS-1: done' });
  t('AC3 a ticket shipped outside its worker is recorded done on that PR', j([rec.q[0].slice(0, 3), rec.q[0].at(-1), ctx.report.done]), j([['set', 'DS-1', 'state=done'], 'shipped_pr=9', ['DS-1: done']]));
  const refused = loopCtx({ q: () => { refused.ctx.report.failed.push('refused'); return ''; } });
  step(refused.ctx, 'record-done', { key: 'DS-1' }, { how: 'x', pr: 9, line: 'DS-1: done' });
  t('AC3 a write that was refused reports none', j(refused.ctx.report.done), '[]');
  const hit = { pr: 9, branch: 'fix/DS-1' };
  const open = loopCtx({ shippedElsewhere: () => hit, clearsRead: { pr: () => ({ state: 'OPEN' }) } });
  t('AC3 one with a PR of its own still open is not taken as shipped', j([step(open.ctx, 'shipped', { key: 'DS-1', draft_pr: 5 }), open.ctx.report.clears.length]), '[null,1]');
  t('AC3 one with none is', j(step(loopCtx({ shippedElsewhere: () => hit }).ctx, 'shipped', { key: 'DS-1' })), j(hit));
}
{
  const cloud = () => ({ key: 'DS-1', fix: { pr: 7 }, cloud: { session: 'c1' } });
  const { ctx, rec } = loopCtx({ git: { 'pr view': j({ headRefOid: TIP }) } });
  const x = cloud();
  t('AC3 a lapsed archive wait records its PR\'s head', j([step(ctx, 'archive-watch', x), x.cloud.abandoned_head, rec.q.length]), j([{ ok: true }, TIP, 1]));
  t('AC3 one that cannot be read says why', j(step(loopCtx({ git: { 'pr view': null } }).ctx, 'archive-watch', cloud())), j({ ok: false, why: 'fatal: no' }));
  const live = loopCtx(), y = cloud();
  t('AC3 a live session waited on is recorded abandoned', j([step(live.ctx, 'cloud-archive-wait', y), !!y.cloud.abandoned_at, live.rec.q.length]), j(['its cloud session c1 is recorded abandoned', true, 1]));
  const dry = loopCtx({ dry: true });
  t('AC3 a dry run abandons none', j([step(dry.ctx, 'cloud-archive-wait', cloud()), dry.rec.q.length]), j(['its session would be recorded abandoned (dry run: nothing recorded)', 0]));
}
// The steps before a start: its budget, where its code is, its worktree, upload, login, route and setup.
{
  const { ctx, rec } = loopCtx({ holdsOnBudget: (x) => x.key === 'DS-1' });
  t('AC3 the file budget, a fresh start and the lock queue are read for the candidate', j(['file-budget', 'fresh', 'lock-queue'].map((s) => step(ctx, s, { key: 'DS-1' }))), '[true,true,true]');
  step(ctx, 'place', { key: 'DS-1' }, { where: 'local', why: 'pinned here' });
  t('AC3 where it starts is recorded on the ticket', j(rec.q), j([['set', 'DS-1', 'location=auto', `start_place=${j({ where: 'local', why: 'pinned here', at: AT })}`]]));
  const dry = loopCtx({ dry: true });
  step(dry.ctx, 'place', { key: 'DS-1' }, { where: 'local', why: 'pinned here' });
  t('AC3 a dry run places nothing', j(dry.rec.q), '[]');
  const busy = loopCtx({ git: ahead() });
  t('AC3 a candidate\'s own unpushed commits are pushed as its worktree is checked', j([step(busy.ctx, 'busy', fixing()), busy.ctx.report.recovered.length]), '[null,1]');
}
{
  mkdirSync(join(T, 'config', 'repos', 'o__two'), { recursive: true });
  writeFileSync(join(T, 'config', 'repos', 'o__two', 'config.md'), '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `o/two` |\n');
  const placed = (files) => step(loopCtx({ triageRec: () => ({ files_in_scope: files }) }).ctx, 'placement', { key: 'DS-1' });
  t('AC3 a ticket whose files are all in another repo is placed there, any other here', j([placed(['two: a.mjs'])?.ghRepo, placed(['two: a.mjs', 'b.mjs'])]), '["o/two",null]');
}
{
  const file = join(T, 'desk', 'upload-queue.json');
  mkdirSync(join(T, 'desk'), { recursive: true });
  writeFileSync(file, j({ jobs: [{ queue: '/queue.json', key: 'DS-1' }, { queue: '/queue.json', key: 'DS-2' }] }));
  const jobs = () => JSON.parse(readFileSync(file, 'utf8')).jobs.map((x) => x.key);
  t('AC3 a dry run leaves its last round\'s upload queued', j([step(loopCtx({ dry: true }).ctx, 'claim-upload', { key: 'DS-1' }), jobs()]), j([{ ok: true, up: null }, ['DS-1', 'DS-2']]));
  t('AC3 a start takes it off, and no other ticket\'s', j([step(loopCtx().ctx, 'claim-upload', { key: 'DS-1' }), jobs()]), j([{ ok: true, up: null }, ['DS-2']]));
}
{
  const own = { name: 'own', dir: '/own' };
  const { ctx } = loopCtx({ inherits: true, ownLogin: own });
  t('AC3 it starts on the pass\'s login where the repo names none', j([step(ctx, 'login', { key: 'DS-1' }).login, ctx.loginRefused]), j([own, []]));
  const off = loopCtx({ inherits: false, ownLogin: own, repoSub: { login: null, email: 'a@b.c', from: 'the row', fix: 'the row' } });
  t('AC3 one with no login to start on is refused there, the person told', j([step(off.ctx, 'login', { key: 'DS-1' }), off.ctx.loginRefused, off.rec.waits.map(([c]) => c)]), j([null, ['DS-1'], ['stall']]));
  const asked = [];
  const route = loopCtx({ inherits: true, ownLogin: own, models: { high: 'opus' }, tierFor: () => 'high', startModel: (x, base) => { asked.push([x.key, base]); return base; } });
  t('AC3 a route no refusal holds is open to it, asked on its pick\'s model', j([step(route.ctx, 'route-held', { key: 'DS-1' }, { pick: { vars: {} } }), asked, route.rec.waits]), j([null, [['DS-1', 'opus']], []]));
}
// Last, as a remote found hung stays so for the rest of the process.
{
  const held = [];
  const { ctx, rec, wt } = loopCtx({ conversationHold: () => 'a conversation works in it', holdForTalk: (...a) => held.push(a) });
  ctx.E.HOME = T;
  t('AC3 a worktree taken since the check is not set up', j([step(ctx, 'setup', { key: 'DS-1' }).held, held, rec.calls]), j(['a conversation works in it', [['DS-1', 'a conversation works in it', 'step']], []]));
  step(ctx, 'remote-hung', { key: 'DS-1' }, { why: 'git fetch hung' });
  t('AC3 after a remote hung, no worktree is set up', j([step(ctx, 'setup', { key: 'DS-1' }), rec.calls]), j([{ wt, kept: true, renamed: '', hung: 'git fetch hung' }, []]));
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
