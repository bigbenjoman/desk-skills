// suite: pass fix tries effects: what the fix tries step does once pass/fix-tries.mjs has decided, against a fake context
// layer: L1
import { fixClass } from '../desk/bin/failure-class.mjs';
import {
  ROUND_LOG,
  ROUND_WATCH,
  roundMark,
  roundSeenOwed,
  roundWaiting,
} from '../desk/bin/fix-tries.mjs';
import {
  applyFix,
  conflictNowStep,
  fixReads,
  humanSeen,
  importOnlyIn,
  readFeedback,
  recordPosted,
  scopeOutside,
  triageTitle,
  wakeForTries,
} from '../desk/bin/pass/fix-tries-run.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-pass-fix-tries-run-');
const AT = '2026-12-08T12:00:00.000Z';
const HEAD = 'b'.repeat(40);

// The context pass.mjs builds, as far as applyFix reads it: queue writes, requeues, gh calls and wait
// lines go to lists the test reads; the base is green, the disk has room and the failure-class lever is off.
const fakeCtx = ({ dry = false, requeue = { ok: true, out: '' }, update = { ok: true, out: '' }, live = {}, rounds = undefined } = {}) => {
  const log = { q: [], run: [], sh: [], waits: [], wrote: [] };
  const ctx = {
    state: T, dry, GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', PASS_AT: AT, BASE_RED: null, queue: () => ({ tickets: live }),
    out: [], report: { recovered: [] }, baseRedHeld: [], stuckWaits: [], frozen: { prs: [], why: null }, outageHeld: null,
    E: { adoptedTicketless: () => false, configValue: (id) => (id === 'review-round-change' ? rounds : undefined) },
    triageRec(key) { try { return JSON.parse(readFileSync(join(this.state, 'triage', `${key}.json`), 'utf8')); } catch { return null; } },
    q: (...args) => { log.q.push(args); return ''; },
    qRun: (args) => { log.run.push(args); return requeue; },
    shOut: (cmd, args) => { log.sh.push([cmd, ...args]); return update; },
    previewSlot: () => ({}), keepSlot: () => {}, freeSlot: () => {}, UNREADS: prUnreads(() => null), facts: { confirm: () => null, wrote: (n) => log.wrote.push(n) },
    sayWait: (cause, line) => { log.waits.push([cause, line]); },
    lastLine: (s) => String(s ?? '').trim().split('\n').pop(),
    hostFullNow: () => null, leverFor: () => false, addWaiverLabel: () => false,
  };
  return { ctx, log };
};
const ticket = (fields = {}) => ({ key: 'K-2', state: 'done', branch: 'task/K-2', result: { pr: 702 }, ...fields });
const fix = { kind: 'fix', try: 1, of: 3, head: HEAD, what: 'red on tests' };

// DS-1799: the pass gives fixCall the same stale-base read its check-build call already uses.
const behind = () => 'main';
const readsCtx = (over = {}) => ({
  E: { classPerm: () => 'yes', mergeGrant: () => ({ by: 'desk' }), mergeDriverHolder: () => null, configValue: () => null },
  GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', PASS_BY: 'pass', state: T,
  queue: () => ({ supervised: false }),
  baseMoves: () => ({ baseMerge: () => false, behind }),
  gateLists: () => ({ required: ['tests'], advisory: [] }),
  clearsRows: { operator: [], builds: [], premerge: [], steps: () => [], setup: () => [] },
  stateRow: { checks: [] }, buildRow: { checks: [] }, driverReruns: () => ({}),
  waivedAt: () => false, baseReader: { baseAtOf: () => null }, baseReads: () => ({}),
  ...over,
});
const readsOf = (ctx) => fixReads(ctx, ticket(), { pr: 702, head: HEAD, checks: [] }, false, []);
t('DS-1799 fixReads gives fixCall the stale-base read', readsOf(readsCtx()).ctx.behind, behind);

// The other reads a fix try is chosen on, over a gh that answers with `r`: what each gives, and the notes it left.
{
  const over = (r, make) => {
    const ctx = readsCtx({ UNREADS: prUnreads(() => null), conflictHandle: 'me', out: [], shOut: () => r });
    return [make(ctx), [...ctx.UNREADS.notes].map(([key, x]) => [key, x.pr, x.why])];
  };
  const lost = { ok: false, out: 'gh: x\nHTTP 502' }, noted = (why) => [['K-2', 702, why]];
  const seen = (r) => over(r, (ctx) => humanSeen(ctx, { key: 'K-2', pr: 702 }));
  const by = (login) => ({ ok: true, out: j({ reviews: [], comments: [{ author: { login }, body: 'a word' }] }) });
  t('DS-1961 AC5 who has reviewed a PR in conflict, unread, still counts as reviewed and is noted with its reason', j([seen(lost), seen({ ok: true, out: '' })]), j([[true, noted('HTTP 502')], [true, noted('GitHub gave no reviews for it')]]));
  t('DS-1961 AC5 and one that answers notes nothing', j([seen(by('ann')), seen(by('me'))]), j([[true, []], [false, []]]));
  const comments = (r, id = 'PRR_1') => over(r, (ctx) => readsOf(ctx).comments(id));
  t('DS-1961 AC5 a review\'s inline comments that cannot be read are noted with their reason', j(comments(lost)), j([null, noted('HTTP 502')]));
  t('DS-1961 AC5 ones read, or a review with no id to ask for, note nothing', j([comments({ ok: true, out: '[]' }), comments(lost, null)]), j([[[], []], [null, []]]));
  const accepted = over(lost, (ctx) => {
    ctx.readAccepting = (pr, key) => ctx.UNREADS.next({ key, pr, type: 'accepting' }, (unread) => { unread(lost.out); throw new Error(lost.out); });
    return readsOf(ctx).accepted();
  });
  t('DS-1961 AC5 accepted gaps that cannot be read count as none, and are noted with their reason', j(accepted), j([[], noted('HTTP 502')]));
}

// The conflicting files step uses what an earlier step of the pass read a branch in conflict on, and
// reads git only for a branch none of them read.
{
  const step = (trees, dry = false) => {
    const sets = [], sh = [], report = { failed: [] };
    const ctx = { dry, main: T, DEFAULT_BRANCH: 'main', CONFLICT_TREES: new Map(trees), shOut: (cmd, args) => { sh.push([cmd, ...args].join(' ')); return { ok: false, out: "fatal: couldn't find remote ref task/K-2\nand more" }; } };
    const own = ticket({ fix_tries: [{ try: 1, head: 'c'.repeat(40), kind: 'conflict' }], pr_status: { pr: 702, state: 'OPEN', head: HEAD, branch: 'task/K-2', mergeable: 'CONFLICTING', mergeState: 'DIRTY' } });
    runSteps(conflictNowStep(ctx, { queue: () => ({ tickets: { 'K-2': own } }), handlers: { set: (a) => sets.push(a.fields) }, report }));
    return [sets, sh.length, report.failed];
  };
  t('DS-2087 a branch already read this pass is not read again', j(step([['task/K-2', { tree: 'x', files: ['src/b.ts'] }]])), j([[[`conflict_now=${j({ pr: 702, head: HEAD, files: ['src/b.ts'] })}`]], 0, []]));
  const GONE = "git could not fetch its branch and main (fatal: couldn't find remote ref task/K-2)";
  t('one no step read is read from git, and a failed read records git\'s reason', j(step([])), j([[[`conflict_now=${j({ pr: 702, head: HEAD, files: [], unread: GONE })}`]], 1, []]));
  t('DS-2087 a dry run records nothing', j(step([['task/K-2', { tree: 'x', files: ['src/b.ts'] }]], true)), j([[], 0, []]));
}

// Every conflict try saves the files it is for as it is sent, or why none are named: its ticket is requeued,
// so the conflicting files step, which reads done tickets, passes it by.
{
  const sent = (more, trees = [], own = {}) => {
    const { ctx, log } = fakeCtx();
    ctx.CONFLICT_TREES = new Map(trees);
    applyFix(ctx, ticket(own), 702, HEAD, { call: 'requeue', fix: { kind: 'conflict', try: 1, of: 2, pr: 702, head: HEAD, what: 'conflicts with main', base: 'main', files: null, ...more } });
    return log.q.flat().filter((x) => /^conflict_now=/.test(x)).map((x) => JSON.parse(x.slice('conflict_now='.length)));
  };
  const now = (files, unread) => [{ pr: 702, head: HEAD, files, ...(unread ? { unread } : {}) }];
  t('a conflict try saves its files', j(sent({ files: ['src/a.ts'] })), j(now(['src/a.ts'])));
  t('one whose files could not be read saves why', j(sent({}, [['task/K-2', { unread: 'git could not fetch it' }]])), j(now([], 'git could not fetch it')));
  t('one sent with no read made says so', j(sent({})), j(now([], 'no read of them was made')));
  t('a merged-tree check\'s try says no file conflicts', j(sent({ check: { command: 'x', output: 'y' } })), j(now([], 'it fails §4 Merged-tree check with no file in conflict')));
  const kept = (head) => ({ conflict_now: { pr: 702, head, files: ['src/a.ts'] } }), GONE = [['task/K-2', { unread: 'git could not fetch it' }]];
  t('one whose files could not be read keeps the list saved at its head, and not an older head\'s', j([sent({}, GONE, kept(HEAD)), sent({}, GONE, kept('c'.repeat(40)))]), j([now(['src/a.ts']), now([], 'git could not fetch it')]));
  t('a merged-tree check\'s try gives its own reason over a saved list', j(sent({ check: { command: 'x', output: 'y' } }, [], kept(HEAD))), j(now([], 'it fails §4 Merged-tree check with no file in conflict')));
  t('a try of another kind saves none', j(sent({ kind: 'checks' })), '[]');
}

// Which of a branch's conflicting files conflict on import lines only, read from its merged tree.
{
  const hunk = (a, b) => `<<<<<<< ours\n${a}\n||||||| base\n=======\n${b}\n>>>>>>> theirs\n`;
  const blobs = { 'tree1:a.mjs': hunk("import { a } from './a.mjs';", "import { b } from './b.mjs';"), 'tree1:b.mjs': hunk('const a = 1;', 'const a = 2;') };
  const ctx = { main: T, CONFLICT_TREES: new Map([['task/K-2', { tree: 'tree1', files: [] }]]), shOut: (cmd, args) => ({ ok: args.at(-1) in blobs, out: blobs[args.at(-1)] ?? '' }) };
  t('only the file whose conflicts are all on imports is named, not one git will not show', j(importOnlyIn(ctx, 'task/K-2', ['a.mjs', 'b.mjs', 'gone.mjs'])), '["a.mjs"]');
  t('a branch no step read names none', j(importOnlyIn(ctx, 'task/K-3', ['a.mjs'])), '[]');
}

// A PR's reviews that cannot be read say why, and reviews read say nothing.
{
  const read = (r) => {
    const whys = [];
    const ctx = { GH_REPO: 'o/r', conflictHandle: 'me', E: { cacheDir: () => join(T, 'cache'), configValue: () => null }, shOut: () => r };
    const fb = readFeedback(ctx, 702, false, null, true, (w) => whys.push(w));
    return [fb?.head ?? null, whys];
  };
  const pr = { headRefOid: HEAD, reviewDecision: null, reviews: { nodes: [] }, reviewThreads: { nodes: [] } };
  const answer = (pullRequest) => ({ ok: true, out: JSON.stringify({ data: { repository: { pullRequest } } }) });
  t('DS-1961 AC5 reviews that cannot be read give GitHub\'s reason, and those read give none', j([read({ ok: false, out: 'HTTP 502' }), read({ ok: true, out: '' }), read(answer(null)), read(answer(pr))]),
    j([[null, ['HTTP 502']], [null, ['GitHub gave no reviews for it']], [null, ['GitHub gave no reviews for it']], [HEAD, []]]));
}

// A fix call carried out: the try written first, the ticket requeued, then the try appended to fix_tries
// with its class and the stuck record dropped, as the merge-base's applyFix wrote them.
{
  const { ctx, log } = fakeCtx();
  const r = applyFix(ctx, ticket(), 702, HEAD, { call: 'requeue', fix });
  const fc = fixClass(fix, ticket());
  const f = { ...fix, class: fc.class, class_rule: fc.class_rule };
  t('the try is requeued', r, 'requeued');
  t('the try is written first, with its class', j(log.q[0]), j(['set', 'K-2', `fix=${JSON.stringify({ ...f, at: AT })}`]));
  t('then the ticket is requeued', j(log.run), j([['requeue', 'K-2']]));
  const tries = JSON.parse(log.q[1][2].slice('fix_tries='.length));
  t('then the try joins fix_tries and the stuck record is dropped', j([log.q[1][1], tries.map((x) => [x.try, x.head, x.class, x.at]), log.q[1][3]]), j(['K-2', [[1, HEAD, fc.class, AT]], 'stuck=null']));
  t('and the report says so', ctx.out[0], `${tryLabel(f)}: K-2 requeued for PR #702 — red on tests`);
}

// A try for a review beside a red check only a person clears still goes, and the person is told of that check.
{
  const sent = (c) => { const { ctx, log } = fakeCtx(); const r = applyFix(ctx, ticket(), 702, HEAD, { call: 'requeue', fix, ...c }); return [r, log.run, log.waits.map((w) => w[1])]; };
  const left = { call: 'stuck', act: 'checks', why: 'Flows image missing · build it' };
  t('DS-2076 AC6 a review try beside a person\'s check goes, and says that check is theirs', j(sent({ left })), j(['requeued', [['requeue', 'K-2']], ['K-2: RED — PR #702: red beside its review, on what no worker clears: Flows image missing · build it']]));
  const labelled = [], { ctx } = fakeCtx();
  applyFix({ ...ctx, addWaiverLabel: (t2, n, head, checks) => { labelled.push([n, checks]); return true; } }, ticket(), 702, HEAD, { call: 'requeue', fix, left: { ...left, waiver: ['Review gate'] } });
  t('DS-2076 AC6 one wanting a waiver label gets it as it would with no try', j(labelled), j([[702, ['Review gate']]]));
  t('DS-2076 AC6 and one with no such check says nothing of one', j(sent({})), j(['requeued', [['requeue', 'K-2']], []]));
}

// An escalation try with no base of its own gets the PR's, else the default branch; no other try does.
{
  const baseOf = (f, fields) => {
    const { ctx, log } = fakeCtx();
    applyFix(ctx, ticket(fields), 702, HEAD, { call: 'requeue', fix: { ...fix, ...f } });
    return JSON.parse(log.q[0][2].slice('fix='.length)).base;
  };
  const onEpic = { pr_status: { base: 'epic/x' } };
  t('an escalation try gets the PR\'s base', baseOf({ escalate: 'fable' }, onEpic), 'epic/x');
  t('or the default branch where the PR\'s is not read', baseOf({ escalate: 'fable' }), 'main');
  t('one with its own base keeps it', baseOf({ escalate: 'clean', base: 'epic/y' }, onEpic), 'epic/y');
  t('a try that is no escalation gets none', baseOf({}, onEpic), undefined);
}

// A refused requeue puts the try back and says the PR is stuck; a dry run writes nothing.
{
  const { ctx, log } = fakeCtx({ requeue: { ok: false, out: 'the queue is locked' } });
  const r = applyFix(ctx, ticket(), 702, HEAD, { call: 'requeue', fix });
  t('a refused requeue writes the try back to none', j([r, log.q[1]]), j([undefined, ['set', 'K-2', 'fix=null']]));
  t('and is a STUCK wait line', log.waits[0][1], 'K-2: STUCK — PR #702 red on tests, and its fix try could not be requeued (the queue is locked)');
  const dry = fakeCtx({ dry: true });
  applyFix(dry.ctx, ticket(), 702, HEAD, { call: 'requeue', fix });
  t('a dry run writes and requeues nothing', j([dry.log.q, dry.log.run]), j([[], []]));
}

// A stuck call is recorded at its head and said; a refresh call updates the branch from the base and
// records it at the head.
{
  const { ctx, log } = fakeCtx();
  applyFix(ctx, ticket(), 702, HEAD, { call: 'stuck', why: 'two fix tries spent' });
  const stuck = JSON.parse(log.q[0][2].slice('stuck='.length));
  t('a stuck call is recorded at its head', j([stuck.why, stuck.pr, stuck.head, stuck.at]), j(['two fix tries spent', 702, HEAD, AT]));
  t('and said as a STUCK wait', log.waits[0][1], 'K-2: STUCK — PR #702: two fix tries spent');
  // DS-1861: on a ticket its triage record gives someone else, the line waits on them, not on the person.
  const causeFor = (assignee, call = { call: 'stuck', why: 'two fix tries spent' }, lever = false) => {
    const world = fakeCtx({ dry: lever });
    world.ctx.leverFor = () => lever;
    world.ctx.state = scratch('desk-stuck-owner-');
    mkdirSync(join(world.ctx.state, 'triage'), { recursive: true });
    writeFileSync(join(world.ctx.state, 'triage', 'K-2.json'), JSON.stringify({ assignee }));
    process.env.DESK_CONFIG_ROOT = join(world.ctx.state, 'config');
    mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'o__r'), { recursive: true });
    writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'o__r', 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | `Avery Dev` |\n');
    world.ctx.E.repoSlug = () => 'o__r';
    applyFix(world.ctx, ticket(), 702, HEAD, call);
    return world.log.waits[0]?.[0];
  };
  const ruling = { call: 'requeue', fix: { ...fix, kind: 'feedback', gaps: ['This needs a product decision: which plan name?'] } };
  t('DS-1861 AC2 a wait on a missing decision is an answer the person owes on their ticket, and another\'s step on theirs', j([causeFor('Avery Dev', ruling, true), causeFor('Chris Anthony', ruling, true)]), j(['answer', { cause: 'others-step', who: 'Chris Anthony' }]));
  t('DS-1861 AC2 a STUCK line is the person\'s step on their ticket, and another\'s on theirs', j([log.waits[0][0], causeFor('Avery Dev'), causeFor('Chris Anthony')]), j(['step', 'step', { cause: 'others-step', who: 'Chris Anthony' }]));
  t('and kept as ever stuck, not on its budget', j(log.q[1]), j(['set', 'K-2', `was_stuck=${j({ at: AT, budget: false })}`]));
  const before = { at: '2026-12-01T00:00:00.000Z', budget: false };
  const again = fakeCtx();
  applyFix(again.ctx, ticket({ was_stuck: before }), 702, HEAD, { call: 'stuck', why: 'two fix tries spent' });
  t('a ticket already marked is not marked again', again.log.q.length, 1);
  const spent = fakeCtx();
  applyFix(spent.ctx, ticket({ was_stuck: before }), 702, HEAD, { call: 'stuck', why: 'progress budget: spent' });
  t('a budget stop is added to the mark, which keeps its time', j(spent.log.q[1]), j(['set', 'K-2', `was_stuck=${j({ at: before.at, budget: true })}`]));
  const rf = fakeCtx();
  const tk = ticket();
  applyFix(rf.ctx, tk, 702, HEAD, { call: 'refresh', why: 'main is green since', checks: ['tests'] });
  t('a refresh is gh pr update-branch', j(rf.log.sh), j([['gh', 'pr', 'update-branch', '702', '--repo', 'o/r']]));
  t('recorded at the head', j(tk.base_refresh), j({ head: HEAD, at: AT, ok: true, checks: ['tests'] }));
}

// DS-1781 AC1: a fix try queued on the ticket since the pass read it (the person's `fix`, made while the
// pass ran) is left to that try: no stuck record, no try of the pass's over it, and the spawn starts it.
{
  const person = { kind: 'feedback', person: true, try: 3, of: 3, head: HEAD, what: 'review feedback: sent back by the person for one more try', at: '2026-12-08T11:59:00.000Z' };
  const read = ticket({ fix: { kind: 'feedback', try: 2, at: '2026-12-08T10:00:00.000Z', finished: '2026-12-08T11:00:00.000Z' } });
  const stuck = { call: 'stuck', feedback: true, why: 'review feedback still open after 2 fix tries: 1 unresolved thread' };
  const sentSince = fakeCtx({ live: { 'K-2': { ...read, state: 'triaged', fix: person } } });
  const r = applyFix(sentSince.ctx, read, 702, HEAD, stuck);
  t('DS-1781 AC1 a stuck call read before the person\'s try was queued writes nothing and is no STUCK line', j([r, sentSince.log.q, sentSince.log.waits]), j([undefined, [], []]));
  t('DS-1781 AC1 and the report says the try queued for it is left to start', sentSince.ctx.out[0], `fix tries: PR #702 (K-2) is left to the fix try queued for it (${person.what}), which the spawn starts`);
  const over = fakeCtx({ live: { 'K-2': { ...read, state: 'triaged', fix: person } } });
  applyFix(over.ctx, read, 702, HEAD, { call: 'requeue', fix });
  t('DS-1781 AC1 nor is a try of the pass\'s written over it', j([over.log.q, over.log.run]), j([[], []]));
  // Read between the write of the person's try and its requeue: the read holds the try, unstarted.
  const between = { ...read, fix: person };
  const mid = fakeCtx({ live: { 'K-2': between } });
  applyFix(mid.ctx, between, 702, HEAD, stuck);
  t('DS-1781 AC1 a read holding the person\'s unstarted try is left to it too', j([mid.log.q, mid.log.waits]), j([[], []]));
  const own = fakeCtx({ live: { 'K-2': read } });
  applyFix(own.ctx, read, 702, HEAD, stuck);
  t('DS-1781 a ticket the queue holds as the pass read it is stuck as before', own.log.waits[0]?.[1], 'K-2: STUCK — PR #702: review feedback still open after 2 fix tries: 1 unresolved thread');
  // Left on a done ticket past the send window, its requeue never came: nothing starts it, so it is no hold.
  const orphan = { ...read, fix: { ...person, at: '2026-12-08T11:00:00.000Z' } };
  const left = fakeCtx({ live: { 'K-2': orphan } });
  applyFix(left.ctx, orphan, 702, HEAD, stuck);
  t('DS-1781 a person\'s try left unrequeued on a done ticket holds nothing', left.log.waits[0]?.[1], 'K-2: STUCK — PR #702: review feedback still open after 2 fix tries: 1 unresolved thread');
}

// The widening reads: the PR's files outside its triaged scope, and the ticket's title, from its triage record.
{
  mkdirSync(join(T, 'triage'), { recursive: true });
  writeFileSync(join(T, 'triage', 'K-2.json'), JSON.stringify({ summary: 'the title', files_in_scope: ['desk/bin/a.mjs'] }));
  const { ctx } = fakeCtx();
  ctx.prFiles = () => ['desk/bin/a.mjs', 'desk/bin/b.mjs'];
  ctx.incidental = [];
  t('the title is the triage record\'s summary', triageTitle(ctx, 'K-2'), 'the title');
  t('the files outside the scope are named', j(scopeOutside(ctx, 702, HEAD, 'K-2')), j(['desk/bin/b.mjs']));
  t('a ticket with no triage record has no title', triageTitle(ctx, 'K-9'), null);
}

// A PR held on the base's red, under the red base's own check names or a called job's, is one
// of the PRs the batch's red base line names, as needs-you leaves it off; held on anything else, or red beside it
// on a check a person clears, it is said on its own line.
{
  const held = (checks, more = {}) => {
    const { ctx, log } = fakeCtx();
    Object.assign(ctx, { BASE_RED: { branch: 'main', checks: [{ name: 'tests' }] }, baseReader: { callers: () => new Map([['base tests', ['tests', 'plan']]]) } });
    applyFix(ctx, ticket(), 702, HEAD, { call: 'held', class: 'base red', why: 'base red: it', base_red: { class: 'base red', head: HEAD, checks, cleared: [] }, ...more });
    return j([ctx.baseRedHeld, ctx.stuckWaits.map((x) => x.cause), log.waits.map(([c, l]) => [c, l])]);
  };
  const folded = j([['#702 (K-2)'], ['base red'], []]);
  const own = j([[], [], [['step', 'K-2: BASE RED — PR #702: base red: it']]]);
  t('DS-1567 AC1 AC2 held on the called job of a check the driver holds, it is in the one red base line', held(['base tests / tests']), folded);
  t('held on the check by name too, the same', held(['tests', 'base tests / tests']), folded);
  t('DS-1567 AC2 held on a called job the driver does not hold, it keeps its own line', held(['base tests / plan']), own);
  t('DS-1567 AC2 and on a check of another caller, the same', held(['tests', 'security / tests']), own);
  t('DS-1567 AC6 red beside it on a check a person clears, it keeps its own line', held(['base tests / tests'], { theirs: ['Flows image'] }), own);

  // DS-1861: the red beside the base's is for whoever takes the PR's step: the ticket's assignee, or the owner of
  // the credentials its command needs. It is then said apart, and the base's red is left to be said alone.
  process.env.DESK_CONFIG_ROOT = scratch('desk-fix-tries-owner-');
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__beside'), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__beside', 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | `Avery Dev` |\n\n'
    + '## 4. Repo\n\n| Field | Value |\n|---|---|\n| Environments you cannot reach | `staging` |\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Staging owner | `Sam Ops` | `yes` |\n');
  mkdirSync(join(T, 'triage'), { recursive: true });
  const beside = (assignee, command, checks = ['base tests / tests']) => {
    writeFileSync(join(T, 'triage', 'K-2.json'), JSON.stringify({ key: 'K-2', assignee }));
    const { ctx, log } = fakeCtx();
    ctx.E.repoSlug = () => 'acme__beside';
    Object.assign(ctx, { BASE_RED: { branch: 'main', checks: [{ name: 'tests' }] }, baseReader: { callers: () => new Map([['base tests', ['tests', 'plan']]]) } });
    const red = { name: 'Flows image', command }, why = `Flows image · ${command}`;
    applyFix(ctx, ticket(), 702, HEAD, { call: 'held', class: 'base red', why: `base red: it. Red beside it and yours to clear now: ${why}`, base_red: { class: 'base red', head: HEAD, checks, cleared: [] }, theirs: ['Flows image'], beside: { why, checks: [red], base: 'base red: it' } });
    return j([ctx.baseRedHeld, log.waits]);
  };
  const apart = (who, command) => [{ cause: 'others-step', who }, `K-2: RED — PR #702 is held on the base, and red beside it on what no worker clears: Flows image · ${command}`];
  t('DS-1861 AC2 on someone else\'s ticket the red beside the base\'s is its assignee\'s, and the base\'s is in the one red base line', beside('Chris Anthony', 'rebuild it'), j([['#702 (K-2)'], [apart('Chris Anthony', 'rebuild it')]]));
  t('DS-1861 AC2 and where that line does not name the base\'s check, it stays the person\'s, without the red beside it', beside('Chris Anthony', 'rebuild it', ['base tests / plan']),
    j([[], [apart('Chris Anthony', 'rebuild it'), ['step', 'K-2: BASE RED — PR #702: base red: it']]]));
  t('DS-1861 AC2 on the person\'s own ticket both are one line of theirs', beside('Avery Dev', 'rebuild it'), j([[], [['step', 'K-2: BASE RED — PR #702: base red: it. Red beside it and yours to clear now: Flows image · rebuild it']]]));
  // The red beside it an approval of the person's own PR, which its reviewer has answered: the line says so.
  {
    const file = join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__beside', 'config.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('| Jira display name |', '| GitHub handle | `acme-dev` |\n| Jira display name |').replace('| Staging owner |', '| Code reviewer | `Chris Anthony (@mousedown)` | `yes` |\n| Staging owner |'));
    writeFileSync(join(T, 'triage', 'K-2.json'), JSON.stringify({ key: 'K-2', assignee: 'Avery Dev' }));
    const { ctx, log } = fakeCtx();
    ctx.E.repoSlug = () => 'acme__beside';
    const gate = { name: 'gate', command: 'a person clears it' };
    const answers = [{ by: 'mousedown', state: 'COMMENTED', at: '2026-12-08T11:00:00Z' }];
    applyFix(ctx, ticket({ approval_asked: { pr: 702, head: HEAD, to: ['mousedown'], at: '2026-12-08T10:00:00Z' }, pr_status: { pr: 702, state: 'OPEN', isDraft: false, head: HEAD, author: 'acme-dev', approvals: [], answers, checks: [{ name: 'gate', error: 'Approval required — 1 protected file(s): `db/a.sql`.' }] } }), 702, HEAD,
      { call: 'held', class: 'base red', why: 'base red: it. Red beside it and yours to clear now: gate', base_red: { class: 'base red', head: HEAD, checks: ['tests'], cleared: [] }, theirs: ['gate'], beside: { why: 'gate', checks: [gate], base: 'base red: it' } });
    t('DS-1861 AC1 red beside it on an approval its reviewer answered, the line gives the answer and does not say it is the person\'s to clear', j(log.waits),
      j([[{ cause: 'step', adds: 'Its approval is not yours to give: @mousedown answered with a comment and no approval, so settle what it says, then ask @mousedown to review it again' }, 'K-2: BASE RED — PR #702: base red: it. Red beside it: gate']]));
  }
  // A draft stuck on its review: whose step that is comes from the record this pass made, not on the ticket yet.
  {
    writeFileSync(join(T, 'triage', 'K-2.json'), JSON.stringify({ key: 'K-2', assignee: 'Chris Anthony' }));
    const stuck = (gaps, why) => {
      const { ctx, log } = fakeCtx();
      ctx.E.repoSlug = () => 'acme__beside';
      applyFix(ctx, ticket(), 702, HEAD, { call: 'stuck', why }, { status: { pr: 702, state: 'OPEN', isDraft: true, head: HEAD, author: 'chris-a', approvals: [], checks: [] }, undraft: { call: 'findings', pr: 702, why: `its review verdict at ${HEAD.slice(0, 7)} is not clean (p1=1${gaps})` } });
      return log.waits[0][0];
    };
    const FOUND = 'review not clean after 2 fix tries (2 review): 1 P1 — P1: src/a.ts:4 the total is wrong';
    t('DS-1861 AC2 a draft stuck on findings beside a gap is the person\'s, its findings the assignee\'s; with no gap it is the assignee\'s', j([stuck(' gaps=1', FOUND), stuck('', FOUND)]),
      j([{ cause: 'step', adds: "Fixing the review's findings is Chris Anthony's step, not yours: its ticket is assigned to them in Jira" }, { cause: 'others-step', who: 'Chris Anthony' }]));
  }
  t('DS-1861 AC3 red beside it on a command needing credentials the person lacks, it is that environment\'s owner\'s', beside('Avery Dev', 'run the migrations against staging'), j([['#702 (K-2)'], [apart('Sam Ops', 'run the migrations against staging')]]));
}

// DS-1668 (review round 4, F1): the verdict a live read finds at a ready PR's head before a review try is
// recorded at that head, so reviewTry sends it no try on the next pass; a cloud session's is enrolled for
// its shadow review as atHead enrols one, and a verdict for another head records nothing.
{
  const OLD = 'c'.repeat(40);
  const verdict = (sha, login, more = {}) => ({ id: `R-${login}`, author: { login }, commit: { oid: sha }, ...more,
    body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->\n**desk-review, round 1: clean at \`${sha.slice(0, 7)}\`**` });
  const payload = (...nodes) => ({ data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes } } } } });
  const record = (tk, p) => {
    const log = { verdicts: [], shadows: [] };
    const ctx = { conflictHandle: 'me', recordVerdict: (...a) => log.verdicts.push(a), enrollShadow: (key, pr, head, reviews, handle) => log.shadows.push([key, pr, head, reviews.length, handle]) };
    return j([recordPosted(ctx, tk, { pr: 702, head: HEAD }, p), log.verdicts, log.shadows]);
  };
  t('DS-1668 F1 a verdict the handle posted at the head is recorded there as a local one', record(ticket(), payload(verdict(HEAD, 'me'))), j([true, [['K-2', 702, HEAD, 'local']], []]));
  const cloud = ticket({ location: 'cloud', cloud: { pr: 702, head: HEAD, opener: 'cloud-bot' } });
  t('DS-1668 F1 a cloud session\'s, under the login that opened its PR, as a cloud one, enrolled for its shadow review',
    record(cloud, payload(verdict(HEAD, 'cloud-bot'))), j([true, [['K-2', 702, HEAD, 'cloud']], [['K-2', 702, HEAD, 1, ['me', 'cloud-bot']]]]));
  t('DS-1668 F1 a verdict for an older head records nothing', record(ticket(), payload(verdict(OLD, 'me'))), j([false, [], []]));
  t('DS-1668 F1 nor does one another login posted', record(ticket(), payload(verdict(HEAD, 'stranger'))), j([false, [], []]));
  t('DS-1668 F1 nor a payload with no reviews', record(ticket(), {}), j([false, [], []]));
}

// A second review try at a head, with nothing changed on the PR since the first ended (its head,
// its reviews and its check states as the first read after it found them, fix.seen), is a round with
// nothing to act on: at report it goes out and one would_skip_round line is logged, at on it waits.
{
  const OLD = 'c'.repeat(40);
  const TRY_AT = '2026-12-08T10:30:00.000Z', ENDED = '2026-12-08T11:00:00.000Z';
  const PS = { pr: 702, head: HEAD, checks: [{ workflow: 'ci', name: 'tests', status: 'completed', conclusion: 'SUCCESS' }, { workflow: 'review', name: 'gate', status: 'completed', conclusion: 'NEUTRAL' }], review_mark: '1@2026-12-08T09:00:00Z' };
  const reviewed = (head = HEAD, more = {}) => ticket({
    fix: { kind: 'rereview', try: 1, of: 2, pr: 702, head, what: 'review its head', at: TRY_AT, finished: ENDED, seen: roundMark({ ...PS, head }) },
    fix_tries: [{ try: 1, head, kind: 'rereview', what: 'review its head', at: TRY_AT }], ...more });
  const again = { call: 'requeue', fix: { kind: 'rereview', try: 2, of: 2, pr: 702, head: HEAD, what: 'review its head: no verdict at it' } };
  const logged = () => { try { return readFileSync(join(T, ROUND_LOG), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const round = (rounds, tk = reviewed(), s = PS) => {
    const before = logged().length;
    const { ctx, log } = fakeCtx({ rounds });
    const r = applyFix(ctx, tk, 702, HEAD, again, { status: s });
    return { r, log, ctx, lines: logged().slice(before), tk };
  };

  const rep = round('report');
  t('DS-1834 AC1 at report, an unchanged round still queues the review try', j([rep.r, rep.log.run]), j(['requeued', [['requeue', 'K-2']]]));
  t('DS-1834 AC1 and logs one would_skip_round line for it', j(rep.lines.map((l) => [l.event, l.ticket, l.pr, l.head, l.mode, l.held, l.try_at])), j([['would_skip_round', 'K-2', 702, HEAD, 'report', false, TRY_AT]]));
  t('DS-1834 AC1 the report says what on would do', rep.ctx.out[0].startsWith('review rounds (report): K-2: PR #702 waits for a change'), true);
  t('DS-1834 AC5 unset reads as report', round(undefined).r, 'requeued');
  const again2 = round('report', { ...reviewed(), round_wait: { try_at: TRY_AT, head: HEAD, pr: 702, held: false } });
  t('DS-1834 AC1 the same round is logged once, however many passes read it', j([again2.r, again2.lines.length]), j(['requeued', 0]));

  const on = round('on');
  const relist = fakeCtx({ rounds: 'on' });
  t('DS-2016 AC1 at on, a relist try answers the review already there, so it is not held', applyFix(relist.ctx, reviewed(), 702, HEAD, { call: 'requeue', fix: { ...again.fix, fresh: true, relist: true } }, { status: PS }), 'requeued');
  t('DS-2107 AC2 nor is the second try for a Codex seat', applyFix(fakeCtx({ rounds: 'on' }).ctx, reviewed(), 702, HEAD, { call: 'requeue', fix: { ...again.fix, fresh: true, seat: true } }, { status: PS }), 'requeued');
  const wait = on.log.q.find((x) => String(x[2]).startsWith('round_wait='));
  t('DS-1834 AC2 at on, an unchanged round queues no try', j([on.r, on.log.run, on.log.q.some((x) => String(x[2]).startsWith('fix='))]), j([undefined, [], false]));
  t('DS-1834 AC2 it waits on nobody, naming the three things it watches', j(on.log.waits), j([['rerun', `K-2: PR #702 waits for a change before another review try at ${HEAD.slice(0, 12)}: ${ROUND_WATCH}; its last review try ended ${ENDED} and nothing has changed since`]]));
  t('DS-1834 AC2 the held round is kept on the ticket for desk-q', j(JSON.parse(wait[2].slice('round_wait='.length))), j({ try_at: TRY_AT, head: HEAD, pr: 702, at: AT, held: true }));
  t('DS-1834 AC2 and logged as held', j(on.lines.map((l) => [l.event, l.mode, l.held])), j([['would_skip_round', 'on', true]]));
  t('DS-1834 AC2 desk-q reads the held round at that head', j([roundWaiting(on.tk, PS), roundWaiting(on.tk, { ...PS, head: OLD })]), j([true, false]));
  t('DS-1834 AC2 a review or check that changes with no new try ends the wait', j([roundWaiting(on.tk, { ...PS, review_mark: '2@2026-12-08T11:30:00Z' }), roundWaiting(on.tk, { ...PS, checks: [PS.checks[0], { ...PS.checks[1], conclusion: 'FAILURE' }] })]), j([false, false]));

  const moved = (s, tk) => { const x = round('on', tk, s); return [x.r, x.lines.length, x.log.waits.length]; };
  const queued = j(['requeued', 0, 0]);
  t('DS-1834 AC3 a new commit on the head queues the try at on', j(moved(PS, reviewed(OLD))), queued);
  t('DS-1834 AC3 so does a new review on the PR', j(moved({ ...PS, review_mark: '2@2026-12-08T11:30:00Z' })), queued);
  t('DS-1834 AC3 and the first review posted', j(moved(PS, { ...reviewed(), fix: { ...reviewed().fix, seen: roundMark({ ...PS, review_mark: undefined }) } })), queued);
  t('DS-1834 AC3 so does a check that changed state', j(moved({ ...PS, checks: [PS.checks[0], { ...PS.checks[1], conclusion: 'SUCCESS' }] })), queued);
  t('DS-1834 AC3 or one running again', j(moved({ ...PS, checks: [PS.checks[0], { ...PS.checks[1], status: 'in_progress', conclusion: null }] })), queued);
  t('DS-1834 AC3 a check that ran again to the same state is no change', j(moved({ ...PS, checks: [{ ...PS.checks[0], completed: '2026-12-08T11:40:00Z' }, PS.checks[1]] })), j([undefined, 1, 1]));
  t('DS-1834 AC4 a verdict for an older head than the PR\'s: the last review try was at that head, so one try at the head goes', j(moved(PS, reviewed(OLD))), queued);
  t('DS-1834 AC4 once that one try at the head has ended with the verdict still for the older head and nothing changed, the next waits', j(moved(PS, reviewed(HEAD))), j([undefined, 1, 1]));
  t('DS-1834 a try of another kind since the review try is a change', j(moved(PS, { ...reviewed(), fix_tries: [...reviewed().fix_tries, { try: 2, head: HEAD, kind: 'feedback', person: true, at: '2026-12-08T11:10:00.000Z' }] })), queued);
  t('DS-1834 a review try given back unrun (a full disk) is made again at on, and logs no round', j([true, false].map((refunded) => moved(PS, { ...reviewed(), fix_tries: [{ ...reviewed().fix_tries[0], ...(refunded ? { refunded: 'disk full' } : { withdrawn: true }) }] }))), j([JSON.parse(queued), JSON.parse(queued)]));
  t('DS-1834 a review try not yet marked from a read after it ended holds nothing', j(moved(PS, { ...reviewed(), fix: { ...reviewed().fix, seen: undefined } })), queued);
  t('DS-1834 at off, nothing is read or logged', j((({ r, lines, log }) => [r, lines.length, log.waits.length])(round('off'))), queued);
  t('DS-1834 a try of any other kind is never held', applyFix(fakeCtx({ rounds: 'on' }).ctx, reviewed(), 702, HEAD, { call: 'requeue', fix }, { status: PS }), 'requeued');

  t('DS-1834 the mark is owed once a review try has ended, from the first read after it', j([roundSeenOwed(reviewed(HEAD, { fix: { ...reviewed().fix, seen: undefined } }), PS), roundSeenOwed(reviewed(), PS), roundSeenOwed(ticket({ fix: { ...fix, finished: ENDED } }), PS)]), j([roundMark(PS), null, null]));
}

// As a pass ends, the tries it recorded that still wait for a worker wake their batch, once.
{
  const queued = (key, over = {}) => ({ key, state: 'triaged', fix: { ...fix, at: AT }, ...over });
  const woke = (tickets, { dry = false, row, batch = 'X-1', supervised = true, refuse = false } = {}) => {
    const calls = [];
    const file = wakeForTries({ dry, PASS_AT: AT, queue: () => ({ supervised, tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) }),
      E: { configValue: (id) => (id === 'fix-try-wake' ? row : undefined), repoSlug: () => 'o__r', batchName: () => batch, wakeBatch: (...a) => { calls.push(a); if (refuse) throw new Error('no state folder'); return 'f'; } } });
    return [file, calls];
  };
  const one = ['f', [['o__r', 'K-2', 'fix-try', 'X-1']]], none = [null, []];
  t('DS-2054 AC1 a fix, sync or re-review try waiting for a worker wakes the batch that recorded it', j(['fix', 'sync', 'rereview'].map((kind) => woke([queued('K-2', { fix: { ...fix, kind, at: AT } })]))), j([one, one, one]));
  t('DS-2054 AC4 the standing batch\'s wake names it', j(woke([queued('K-2')], { batch: null })), j(['f', [['o__r', 'K-2', 'fix-try', null]]]));
  t('DS-2054 AC2 several tries in one pass wake it once', j(woke([queued('K-2'), queued('K-3'), queued('K-4')])), j(one));
  t('DS-2054 AC3 a try already started, finished, or held behind a blocker wakes nothing', j([queued('K-2', { state: 'running' }), queued('K-2', { fix: { ...fix, at: AT, finished: AT } }), queued('K-2', { state: 'parked' })].map((x) => woke([x]))), j([none, none, none]));
  t('DS-2054 AC3 nor does one an earlier pass recorded, so a held try is woken for once', j(woke([queued('K-2', { fix: { ...fix, at: '2026-12-08T11:57:00.000Z' } })])), j(none));
  t('DS-2054 AC3 nor a dry run', j(woke([queued('K-2')], { dry: true })), j(none));
  t('DS-2054 AC8 at off nothing is woken, and unset is on', j([woke([queued('K-2')], { row: 'off' }), woke([queued('K-2')], { row: 'on' })]), j([none, one]));
  t('DS-2054 a batch the supervisor does not run is not woken', j(woke([queued('K-2')], { supervised: false })), j(none));
  t('DS-2054 a wake that cannot be written is left to the timer', woke([queued('K-2')], { refuse: true })[0], null);

  // AC3 through applyFix: the queue as its writes leave it, a refused requeue among them.
  const after = (requeue) => {
    const { ctx, log } = fakeCtx({ requeue });
    const tk = ticket();
    applyFix(ctx, tk, 702, HEAD, { call: 'requeue', fix });
    for (const [, , ...pairs] of log.q) for (const p of pairs) { const i = p.indexOf('='); tk[p.slice(0, i)] = JSON.parse(p.slice(i + 1)); }
    return woke([{ ...tk, state: requeue.ok ? 'triaged' : tk.state }]);
  };
  t('DS-2054 AC3 a try applyFix recorded wakes its batch, and one whose requeue failed does not', j([after({ ok: true, out: '' }), after({ ok: false, out: 'the queue is locked' })]), j([one, none]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
