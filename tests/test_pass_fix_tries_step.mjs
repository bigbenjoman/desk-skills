// suite: pass fix tries step: the fix tries, gate reviewer and merge stages steps' reads, replies, queue writes and report lines, against a stand-in context
// layer: L1
import { readRecord } from '../desk/bin/gate-reviewer.mjs';
import { readStages } from '../desk/bin/merge-stages.mjs';
import { reportAction, causedReport } from '../desk/bin/pass/causes.mjs';
import {
  addWaiverLabel,
  answerAddressed,
  confirmedStatus,
  fixCommits,
  fixTriesStep,
  gateReviewerStep,
  importOnlyIn,
  mergeStagesStep,
  settledOf,
} from '../desk/bin/pass/fix-tries-step.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import { readMisses } from '../desk/bin/review-misses.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const AT = '2026-12-08T12:00:00.000Z';
const HEAD = 'b'.repeat(40), BASE = 'c'.repeat(40);
const ROW = { checks: [], errors: [] };
let dirs = 0;
// The repo and config the config readers find for themselves, so none asks git which repo this is.
process.env.DESK_REPO_OVERRIDE = 'o/r';
process.env.DESK_CONFIG_ROOT = scratch('desk-pass-fix-tries-step-config-');

// The context pass.mjs builds, as far as the steps read it. Every queue write and command goes to a list
// the test reads; a command `sh` does not answer is an empty success, and none starts a process.
const fakeCtx = ({ undrafted = [], sh = () => null, perms = {}, queue = {}, deferred = false, E = {}, ...over } = {}) => {
  const state = join(scratch('desk-pass-fix-tries-step-'), `s${dirs++}`);
  mkdirSync(join(state, 'tickets'), { recursive: true });
  const log = { q: [], run: [], sh: [], wrote: [], defer: [] };
  const report = causedReport({ advanced: [], recovered: [], failed: [], waiting: [], waits: [] });
  const out = [];
  const perm = (key) => perms[key] ?? 'yes';
  const q = (...args) => { log.q.push(args); return ''; };
  const ctx = {
    state, main: '/repo', dry: false, bin: '/desk/bin', GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', PASS_AT: AT, PASS_BY: 'session', BASE_RED: null, promotionHolds: [],
    UNREADS: prUnreads(() => null), SOFT: { defer: (what) => { log.defer.push(what); return deferred; } }, archiving: () => ({ archive: true }), LEDGER_ON: false, LEDGER_AT: {}, RECONCILE_MODES: {},
    undrafted, out, report, q, qRun: (args) => { log.run.push(args); return { ok: true, out: '' }; }, queue: () => ({ tickets: {}, ...queue }),
    OUT_HANDLERS: { out: (a) => out.push(a.line), set: (a) => q('set', a.key, ...a.fields), report: reportAction(report), wait: (a) => report.say(a.cause, a.line) },
    E: {
      permission: perm, permissionOrUnset: perm, classPerm: perm, permissionKey: (k) => k, configValue: () => null, configValues: () => [], cacheDir: () => join(state, 'cache'),
      repoStateOf: () => state, batchName: () => null, verdictLogins: () => 'ben', adoptedTicketless: () => false, repoSlug: () => 'o__r',
      mergeGrant: () => ({ by: null }), mergeDriverHolder: () => null, isBaseRedKey: () => false, ticketlessLabelFor: () => null, ...E,
    },
    health: { reviewer: null }, gateLists: () => ({ required: ['tests'], advisory: [] }), gateHandle: () => [], conflictHandle: 'ben', operatorRow: ROW, preMergeRow: ROW, stateRow: ROW, buildRow: ROW,
    leverFor: () => false, triageRec: () => null, checkinTimesNow: () => null, lastLine: (s) => String(s ?? '').trim().split('\n').pop(),
    shOut: (cmd, args) => { log.sh.push([cmd, ...args]); return sh(cmd, args) ?? { ok: true, out: '' }; },
    execFileSync: () => { throw new Error('git was started'); }, rebuildSweep: () => { throw new Error('a rebuild was started'); },
    facts: { wrote: (n) => log.wrote.push(n), confirm: () => null }, CONFLICT_TREES: new Map(), PR_FINGERPRINTS: new Map(),
    baseMoves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false, behind: () => null }), baseReads: () => ({}), baseReader: { baseAtOf: () => null, callers: {} },
    clearsRows: { operator: [], builds: [], premerge: [], steps: () => [], setup: () => [] }, driverReruns: () => ({ reruns: () => 9, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }),
    waivedAt: () => false, settledOf: () => [], readAccepting: () => ({}), recordVerdict: () => {}, enrollShadow: () => {}, judgeDispute: () => null, prBody: () => ({ body: '' }), addWaiverLabel: () => false,
    replyThread: () => ({ ok: true }), resolveThread: () => ({ ok: true }), settleAcceptance: () => false, sayWait: (cause, line) => report.say(cause, line), previewSlot: () => ({}), keepSlot: () => {}, freeSlot: () => {},
    hostFullNow: () => null, stuckWaits: [], baseRedHeld: [], frozen: { prs: [], why: null }, outageHeld: null, outageRerun: [], cleanNow: null,
    ...over,
  };
  return { ctx, log };
};
const ticket = (key, n, fields = {}) => ({ key, state: 'done', branch: `task/${key}`, result: { pr: n }, ...fields });
const status = (n, conclusion, fields = {}) => ({ pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', head: HEAD, base: 'main', branch: `task/${n}`, checks: [{ name: 'tests', status: 'completed', conclusion, runId: '7', errors: ['Error: boom'] }], ...fields });

// A ready PR red on a check a worker fixes is sent back for a fix try, once in the queue and once in the report.
{
  const { ctx, log } = fakeCtx({ undrafted: [{ t: ticket('A', 701), s: status(701, 'failure') }] });
  const got = fixTriesStep(ctx);
  const fix = log.q.flatMap((a) => a.slice(2)).find((f) => f.startsWith('fix='));
  const f = JSON.parse(fix?.slice(4) ?? '{}');
  t('a red ready PR gets a fix try at its head', j([f.kind, f.try, f.pr, f.head, f.at]), j(['checks', 1, 701, HEAD, AT]));
  t('its ticket is requeued once', j(log.run), j([['requeue', 'A']]));
  t('the report says it once', ctx.out.filter((l) => l.startsWith('fix try 1 of ') && l.includes('A requeued for PR #701')).length, 1);
  t('the held tickets and PR status steps are told it was sent back', j([[...got.sentNow], [...got.cleanNow]]), j([[['A', 'fix']], []]));
  t('the clean heads are the ones fixReads adds to', ctx.cleanNow === got.cleanNow, true);
  t('nothing failed', j(ctx.report.failed), j([]));
}

// A green one is left alone, and tries held for a full disk are said in one line.
{
  const { ctx, log } = fakeCtx({ undrafted: [{ t: ticket('B', 702), s: status(702, 'success') }], frozen: { prs: ['#9 (Z)'], why: 'the disk is full' } });
  const got = fixTriesStep(ctx);
  t('a green ready PR is sent nowhere', j([got.sentNow.size, log.run, log.q]), j([0, [], []]));
  t('the tries a full disk held are one line', ctx.out.filter((l) => l.includes('#9 (Z)')).length, 1);
}

// What the steps after read of an outside reviewer, and of a head no try is left for that still owes its review.
{
  const OLD = 'd'.repeat(40);
  const stateRow = { checks: [{ name: 'Review gate', kind: 'external', login: 'cr' }], errors: [] };
  const gate = (n, conclusion) => { const s = status(n, 'success'); return { ...s, checks: [...s.checks, { name: 'Review gate', status: 'completed', conclusion, runId: '8', completed: AT }] }; };
  const passed = fixTriesStep(fakeCtx({ stateRow, undrafted: [{ t: ticket('P', 712), s: gate(712, 'success') }] }).ctx);
  t('a gate the outside reviewer passed is its review of the head', j(passed.externalSeen.map((x) => [x.pr, x.login, x.reviewedAtHead, x.last])), j([[712, 'cr', true, AT]]));
  const payload = { data: { repository: { pullRequest: { headRefOid: HEAD, reviewDecision: 'CHANGES_REQUESTED', reviewThreads: { nodes: [] },
    reviews: { nodes: [{ id: 'R1', author: { login: 'cr' }, body: 'P0: drops the row', state: 'CHANGES_REQUESTED', commit: { oid: OLD } }] } } } } };
  const tried = ticket('W', 713, { fix_tries: [{ try: 1, of: 2, head: OLD, kind: 'feedback', what: 'review feedback: changes requested' }] });
  const waiting = fixTriesStep(fakeCtx({ stateRow, undrafted: [{ t: tried, s: gate(713, 'failure') }], sh: (cmd) => (cmd === 'gh' ? { ok: true, out: j(payload) } : null) }).ctx);
  t('one red on a review of an older head waits on that reviewer', j(waiting.externalWaits.map((x) => [x.pr, x.login, x.head])), j([[713, 'cr', HEAD]]));
  const fix = { try: 2, of: 2, kind: 'review', ready: true, head: OLD, finished: AT };
  const owes = ticket('S', 714, { fix, fix_tries: [{ ...fix, what: 'its review' }] });
  const clearsRows = { operator: [{ name: 'tests', command: 'a person runs it' }], builds: [], premerge: [], steps: () => [], setup: () => [] };
  const stuck = fakeCtx({ clearsRows, undrafted: [{ t: owes, s: status(714, 'failure') }] });
  t('one red on what a person clears, whose head owes its review, is told to the steps after as stuck',j([...fixTriesStep(stuck.ctx).sentNow]), j([['S', 'stuck']]));
  t('and no worker is sent', j(stuck.log.run), j([]));
}

// The gate reviewer step: nothing seen or waited on reads and writes nothing.
{
  const { ctx, log } = fakeCtx();
  gateReviewerStep(ctx, { externalSeen: [], externalWaits: [] });
  t('no PR waiting on an outside reviewer says and reads nothing', j([ctx.out, log.sh]), j([[], []]));
  // One new to the record is read from GitHub, in one GraphQL read of this repo, and its wait kept.
  const wait = { login: 'cr', key: 'A', pr: 701, head: HEAD, line: 'A: PR #701 waits on cr' };
  const seen = fakeCtx({ sh: () => ({ ok: true, out: j({ data: { recent: { nodes: [] }, repository: {} } }) }) });
  gateReviewerStep(seen.ctx, { externalSeen: [], externalWaits: [wait] });
  t('a PR waiting on a reviewer that is not down keeps its line', j(seen.ctx.out), j([wait.line]));
  t('the read names this repo', j([seen.log.sh.length, seen.log.sh[0].slice(0, 7)]), j([1, ['gh', 'api', 'graphql', '-f', 'owner=o', '-f', 'name=r']]));
  t('its wait is kept in the repo\'s record', readRecord(seen.ctx.state).reviewers.cr.waiting[701].head, HEAD);
  const lost = fakeCtx({ sh: () => ({ ok: false, out: 'HTTP 502' }) });
  gateReviewerStep(lost.ctx, { externalSeen: [], externalWaits: [wait] });
  t('a read GitHub refuses is said, and the wait still is', j([lost.ctx.out.length, lost.ctx.out[0].includes('could not be read from GitHub'), lost.ctx.out[1]]), j([2, true, wait.line]));
}

// The merged PRs' reads: past the soft deadline none is made and the pass archives nothing.
{
  const late = fakeCtx({ deferred: true });
  mergeStagesStep(late.ctx);
  t('past the soft deadline the pass archives nothing and reads nothing', j([late.ctx.archiving(), late.log.sh]), j([{ archive: false }, []]));
  const none = fakeCtx();
  mergeStagesStep(none.ctx);
  t('in time, with no merged PR, it archives as before and reads nothing', j([none.ctx.archiving(), none.log.sh, none.ctx.out]), j([{ archive: true }, [], []]));
  const dry = fakeCtx({ dry: true, deferred: true });
  mergeStagesStep(dry.ctx);
  t('a dry run defers nothing', j([dry.log.defer, dry.ctx.archiving()]), j([[], { archive: true }]));
  // A merged PR is read once for its stages and once for what the outside reviewer found, and both recorded.
  const pr = { number: 711, createdAt: '2026-12-08T08:00:00Z', mergedAt: '2026-12-08T10:00:00Z', reviews: { nodes: [] } };
  const merged = { sh: () => ({ ok: true, out: j({ data: { repository: { pullRequest: pr } } }) }), queue: { tickets: { M: ticket('M', 711, { merged_at: pr.mergedAt }) } }, stateRow: { checks: [{ name: 'review', kind: 'external', login: 'cr' }], errors: [] } };
  const read = fakeCtx(merged);
  mergeStagesStep(read.ctx);
  t('a merged PR is read for its stages and its missed findings', j([read.log.sh.length, read.ctx.out]), j([2, []]));
  t('both are recorded', j([readStages(read.ctx.state).map((e) => [e.key, e.pr, e.merged]), readMisses(read.ctx.state).map((e) => [e.key, e.pr, e.misses])]), j([[['M', 711, pr.mergedAt]], [['M', 711, []]]]));
  mergeStagesStep(read.ctx);
  t('and it is not read again', read.log.sh.length, 2);
  const kept = fakeCtx({ ...merged, LEDGER_ON: true });
  kept.ctx.LEDGER_AT = { repoDir: kept.ctx.state, batch: null };
  mergeStagesStep(kept.ctx);
  const events = readFileSync(join(kept.ctx.state, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('with the ledger lever on its stages go in the ledger too', j(events.map((e) => [e.type, e.key, e.data.pr])), j([['merge_stages', 'M', 711]]));
}

// The threads a fix try's commit addressed: replied on, resolved where §3 lets it, and kept on the try.
{
  const threads = [{ id: 'T1', body: 'done', commit: 'c1', text: 'a.mjs:1' }, { id: 'T2', body: 'done', commit: 'c1', text: 'b.mjs:2' }];
  const tk = () => ticket('C', 703, { fix: { try: 1 } });
  const sh = (cmd, args) => ({ ok: true, out: args.some((a) => a.includes('resolveReviewThread(')) ? 'true' : '' });
  const all = fakeCtx({ sh });
  const c = tk();
  const now = answerAddressed(all.ctx, c, 703, HEAD, threads, true);
  t('both threads are replied on and resolved', j([now.map((x) => x.id), all.log.sh.length]), j([['T1', 'T2'], 4]));
  t('the try records them and that it is done', j([all.log.q[0].at(-1), c.fix.answer_done, all.log.wrote]), j(['fix.answer_done=true', true, [703]]));
  const refused = fakeCtx({ sh: () => ({ ok: false, out: 'HTTP 502' }) });
  answerAddressed(refused.ctx, tk(), 703, HEAD, threads, true);
  t('a refused reply is tried again: the try is not marked done', j([refused.log.q[0].length, refused.ctx.out.length]), j([3, 2]));
  const dry = fakeCtx({ dry: true });
  t('a dry run replies on none', j([answerAddressed(dry.ctx, tk(), 703, HEAD, threads, true), dry.log.sh, dry.log.q]), j([null, [], []]));
}

// The ticketless label: added once per head, and a refused edit leaves the PR stuck as before.
{
  const E = { ticketlessLabelFor: () => ({ label: 'no-ticket' }) };
  const { ctx, log } = fakeCtx({ E });
  const tk = ticket('D', 704);
  t('the label is added and recorded at the head', j([addWaiverLabel(ctx, tk, 704, HEAD, ['title']), log.sh[0].slice(-2), tk.waiver_label.head]), j([true, ['--add-label', 'no-ticket'], HEAD]));
  t('at the same head it is not added again', j([addWaiverLabel(ctx, tk, 704, HEAD, ['title']), log.sh.length]), j([false, 1]));
  const no = fakeCtx({ E, sh: () => ({ ok: false, out: 'refused' }) });
  t('a refused edit adds none and records none', j([addWaiverLabel(no.ctx, ticket('D', 704), 704, HEAD, ['title']), no.log.q]), j([false, []]));
}

// The git reads.
{
  const conflicted = { status: 1, stdout: `${'d'.repeat(40)}\nsrc/a.mjs\n` };
  const merge = (e) => ({ execFileSync: () => { if (e) throw Object.assign(new Error('x'), e); return ''; } });
  const s = { ...status(705, 'success'), base_head: BASE };
  t('a MERGEABLE answer merge-tree finds in conflict reads as conflicting', confirmedStatus(fakeCtx(merge(conflicted)).ctx, s, null).mergeable, 'CONFLICTING');
  t('one it merges cleanly stands', confirmedStatus(fakeCtx(merge(null)).ctx, s, null).mergeable, 'MERGEABLE');
  t('no status is no status', confirmedStatus(fakeCtx().ctx, null, null), null);
  const { ctx } = fakeCtx({ sh: (cmd, args) => (args.includes('log') ? { ok: true, out: 'c1\tfix: a\tb' } : args.includes('show') ? { ok: true, out: '' } : null) });
  t('a branch\'s own commits keep their subject whole', j(fixCommits(ctx, 'task/A', 'x', 'y').map((x) => [x.commit, x.subject])), j([['c1', 'fix: a\tb']]));
  t('no branch reads no commits', fixCommits(ctx, null, 'x', 'y'), null);
}

// Which of a branch's conflicting files conflict on import lines only, read from its merged tree.
{
  const hunk = (a, b) => `<<<<<<< ours\n${a}\n||||||| base\n=======\n${b}\n>>>>>>> theirs\n`;
  const blobs = { 'tree1:a.mjs': hunk("import { a } from './a.mjs';", "import { b } from './b.mjs';"), 'tree1:b.mjs': hunk('const a = 1;', 'const a = 2;') };
  const { ctx } = fakeCtx({ CONFLICT_TREES: new Map([['task/A', { tree: 'tree1', files: [] }]]), sh: (cmd, args) => ({ ok: args.at(-1) in blobs, out: blobs[args.at(-1)] ?? '' }) });
  t('only the file whose conflicts are all on imports is named, not one git will not show', j(importOnlyIn(ctx, 'task/A', ['a.mjs', 'b.mjs', 'gone.mjs'])), '["a.mjs"]');
  t('a branch no step read names none', j(importOnlyIn(ctx, 'task/B', ['a.mjs'])), '[]');
}

// The criteria a ticket file's Decisions settle.
{
  const { ctx } = fakeCtx();
  t('no ticket file settles nothing', j(settledOf(ctx, 'E')), j([]));
  writeFileSync(join(ctx.state, 'tickets', 'E.md'), '# E\n\nNo decisions.\n');
  t('nor does one with no Decisions', j(settledOf(ctx, 'E')), j([]));
}

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
