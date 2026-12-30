// suite: pass undraft step: the undraft step's reads and the queue writes and report lines it makes, against a stand-in context
// layer: L1
import { findingsPath } from '../desk/bin/findings.mjs';
import { reportAction, causedReport } from '../desk/bin/pass/causes.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import * as UNDRAFT_STEP_MOD from '../desk/bin/pass/undraft-step.mjs';
import { readTaken } from '../desk/bin/standing.mjs';
import { QUEUED_MARK } from '../desk/bin/undraft.mjs';
import { scratch } from './scratch.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const {
  OUTAGE_FILE,
  UNDRAFT_HANDLERS,
  baseMoves,
  baseReads,
  clearsRows,
  draftHold,
  faultOf,
  fixRowErrors,
  gatedByReviewer,
  readOutage,
  refundTries,
  releaseBaseRed,
  releasePersonHolds,
  renameMigrations,
  runOf,
  settleDraftGaps,
  takenRerun,
  undraftStep,
} = UNDRAFT_STEP_MOD;
let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const AT = '2026-12-08T12:00:00.000Z';
const HEAD = 'a'.repeat(40);
const ROW = { checks: [], errors: [] };
const LINE = 'Error: The project is blocked by the platform, please retry later';
let dirs = 0;
// The repo and config the config readers find for themselves, so none asks git which repo this is.
process.env.DESK_REPO_OVERRIDE = 'o/r';
process.env.DESK_CONFIG_ROOT = scratch('desk-pass-undraft-step-config-');

// The context pass.mjs builds, as far as the step reads it. Every queue write, command and undraft goes
// to a list the test reads; a command `sh` does not answer is an empty success, and none starts a process.
const fakeCtx = ({ drafts = [], undrafted = [], sh = () => null, views = {}, perms = {}, queue = {}, ...over } = {}) => {
  const state = join(scratch('desk-pass-undraft-step-'), `s${dirs++}`);
  mkdirSync(state, { recursive: true });
  const log = { q: [], sh: [], ready: [], accepted: [] };
  const report = causedReport({ advanced: [], recovered: [], failed: [], waiting: [], waits: [] });
  const out = [], cache = new Map();
  const perm = (key) => perms[key] ?? 'yes';
  const q = (...args) => { log.q.push(args); return ''; };
  const ctx = {
    state, main: '/repo', dry: false, bin: '/desk/bin', GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', REPO_DEFAULT: 'main', PASS_AT: AT, QUEUE_FILE: join(state, 'queue.json'),
    HOST_FULL_FILE: join(state, 'host-full.json'), HOST_FULL: null, BUILD_DIR: join(state, 'builds'), EVIDENCE_DIR: join(state, 'evidence'), DRIVER_DIR: join(state, 'driver'),
    get OUTAGE_FILE() { return OUTAGE_FILE(this); },
    POSTS_MARKED_SINCE: null, PR_TICK: null, UNREADS: prUnreads(() => null), BASE_RED: null, BASE_GREEN_NOW: false, promotionHolds: [], uploadFaults: [],
    drafts, undrafted, out, report, q, queue: () => ({ tickets: {}, ...queue }), qNow: { tickets: {}, spine: null },
    OUT_HANDLERS: { out: (a) => out.push(a.line), set: (a) => q('set', a.key, ...a.fields), report: reportAction(report), wait: (a) => report.say(a.cause, a.line) },
    E: {
      permission: perm, permissionOrUnset: perm, classPerm: perm, classKey: (k) => k, permissionKey: (k) => k, standingAnswer: () => 'yes', configValue: (id) => ({ 'local-review': '/desk-review', 'clean-verdict': 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0' }[id] ?? null), configValues: () => [],
      repoStateOf: () => state, configuredRepos: () => [], adoptedTicketless: () => false, repoSlug: () => 'o__r',
    },
    health: { reviewer: null }, gateLists: () => ({ required: ['tests', 'Deploy preview'], advisory: [] }), gateHandle: () => [], conflictHandle: 'ben', uploadPerm: 'no', acceptAgent: true,
    operatorRow: ROW, preMergeRow: ROW, stateRow: ROW, buildRow: ROW, evidenceRow: null, leverFor: () => false, configOr: () => null, triageRec: () => null,
    cached: (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); },
    shOut: (cmd, args) => { log.sh.push([cmd, ...args]); return sh(cmd, args) ?? { ok: true, out: '' }; },
    jobAnnotations: () => [],
    facts: { draft: (n) => views[n] ?? null, liveReviews: (n) => views[n] ?? null, wrote: () => {}, confirm: () => null },
    baseReader: { forHead: () => ({ atMergeBase: () => null, mergeBase: () => null, latestOnBase: () => null }),baseAtOf: () => null, callers: {} },
    driverReruns: () => ({ reruns: () => 0, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }),
    untriggeredOf: () => ({}), triggersOf: () => ({ behind: null, reopen: {} }), workflowsAt: () => [], waivedAt: () => false, viewRun: () => null, settledOf: () => [], prFiles: () => [],
    readyPr: (a) => { log.ready.push(a.pr); return { ok: true, out: '' }; }, judgeDispute: () => null, recordVerdict: () => {}, enrollShadow: () => {}, prBody: () => ({ body: '' }),
    settleAcceptance: (x) => { log.accepted.push(x.key); return true; }, sayWait: (cause, line) => report.say(cause, line),
    previewSlot: () => ({}), keepSlot: () => {}, freeSlot: () => {}, takenRerun: () => {}, hostFullNow: () => null, stuckWaits: [], baseRedHeld: [], frozen: { prs: [], why: null }, outageHeld: null, outageRerun: [],
    ...over,
  };
  return { ctx, log };
};
const ticket = (key, n, fields = {}) => ({ key, state: 'done', branch: `task/${key}`, result: { pr: n }, ...fields });
const check = (name, conclusion, runId, fields = {}) => ({ name, status: 'completed', conclusion, runId, ...fields });
const status = (n, checks, fields = {}) => ({ pr: n, state: 'OPEN', isDraft: true, head: HEAD, base: 'main', branch: 'task/x', checks, ...fields });
const fieldOf = (log, key, name) => log.q.filter((a) => a[1] === key).flatMap((a) => a.slice(2)).find((f) => f.startsWith(`${name}=`))?.slice(name.length + 1);
const outageDraft = (key, n) => ({ t: ticket(key, n), s: status(n, [check('tests', 'success', '1'), check('Deploy preview', 'failure', String(900 + n), { errors: [LINE] })]) });
const view = (conclusion) => ({
  headRefOid: HEAD, headRefName: 'task/x', baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', body: '', comments: [], reviews: [],
  statusCheckRollup: [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'Deploy preview', status: 'COMPLETED', conclusion, detailsUrl: 'https://github.com/o/r/actions/runs/1601/job/1' }],
});

// A deploy platform failing on two drafts at once: each is held by the outage, with no fix try and no undraft.
{
  const { ctx, log } = fakeCtx({ drafts: [outageDraft('A', 701), outageDraft('B', 702)], views: { 701: view('FAILURE'), 702: view('FAILURE') } });
  const errors = undraftStep(ctx);
  t('a draft held by an outage: the check is held on the context for the fix tries step', j([...ctx.outageHeld.keys()]), j(['Deploy preview']));
  t('its hold is kept in the outage file for the next pass', Object.keys(JSON.parse(readFileSync(OUTAGE_FILE(ctx), 'utf8'))).join(), 'Deploy preview');
  t('the batch records one outage', log.q.filter((a) => a[0] === 'set-batch' && a[1].startsWith('platform_outage={')).length, 1);
  t('the outage is said once for both PRs', ctx.report.waits.concat(ctx.report.waiting).filter((l) => l.startsWith('OUTAGE') && l.includes('#701, #702')).length, 1);
  t('each draft is held with no fix try', ctx.out.filter((l) => /^outage: PR #70[12] \([AB]\) is held, with no fix try/.test(l)).length, 2);
  t('no fix try is written and none leaves draft', j([fieldOf(log, 'A', 'fix'), fieldOf(log, 'B', 'fix'), log.ready]), j([null, null, []]));
  t('each keeps its undraft record at its head', j(['A', 'B'].map((k) => { const u = JSON.parse(fieldOf(log, k, 'undraft')); return [u.call, u.sha, u.at]; })), j([['checks', HEAD, AT], ['checks', HEAD, AT]]));
  t('the step met no error, and nothing failed', j([errors, ctx.report.failed]), j([[], []]));
}

// The outage's hold: dropped from disk once no check is held, and not kept on a dry run.
{
  const { ctx, log } = fakeCtx({ queue: { platform_outage: { check: '"Deploy preview"', since: AT } } });
  writeFileSync(OUTAGE_FILE(ctx), j({ 'Deploy preview': { line: LINE.toLowerCase(), text: LINE, prs: [701, 702], since: AT, reruns: [] } }));
  readOutage(ctx);
  t('an outage no open PR is red on is dropped: no file, no record, nothing held', j([existsSync(OUTAGE_FILE(ctx)), log.q, ctx.outageHeld]), j([false, [['set-batch', 'platform_outage=null']], null]));
  const dry = fakeCtx({ dry: true, drafts: [outageDraft('A', 701), outageDraft('B', 702)] });
  readOutage(dry.ctx);
  t('a dry run holds the check and writes nothing', j([[...dry.ctx.outageHeld.keys()], existsSync(OUTAGE_FILE(dry.ctx)), dry.log.q]), j([['Deploy preview'], false, []]));
}

// A red base's spell is kept, and the try that failed in it given back, on the ticket this pass holds too.
{
  const tries = [{ try: 1, of: 2, kind: 'checks', head: HEAD, what: 'red: tests', at: '2026-12-08T10:00:00.000Z', finished: '2026-12-08T10:30:00.000Z', failing: [{ name: 'tests' }] }];
  const tk = ticket('C', 703, { fix_tries: tries });
  const { ctx, log } = fakeCtx({ undrafted: [{ t: tk, s: status(703, [check('tests', 'failure', '7')], { isDraft: false }) }], queue: { base_red: { since: '2026-12-08T09:00:00.000Z', checks: ['tests'] } } });
  refundTries(ctx);
  t('the red base\'s spell is kept from pass to pass', j(JSON.parse(readFileSync(ctx.HOST_FULL_FILE, 'utf8')).base.map((b) => [b.from, b.to, b.checks])), j([['2026-12-08T09:00:00.000Z', null, ['tests']]]));
  t('the try that failed in it is given back in one queue write', j([log.q.length, JSON.parse(fieldOf(log, 'C', 'fix_tries'))[0].refunded_why]), j([1, 'base red']));
  t('and the steps after read it so', tk.fix_tries[0].refunded, AT);
}

// A base red hold with a check that passes on the base now is released.
{
  const tk = ticket('D', 704, { base_red: { head: HEAD, checks: ['tests'], since: AT, held: true } });
  const { ctx, log } = fakeCtx({ drafts: [{ t: tk, s: status(704, []) }] });
  releaseBaseRed(ctx);
  t('a base red hold nothing has passed for is left as it is', j([log.q, tk.base_red.checks]), j([[], ['tests']]));
  ctx.baseReader = { forHead: () => ({ atMergeBase: () => 'fail', mergeBase: () => null, latestOnBase: () => 'pass' }) };
  releaseBaseRed(ctx);
  t('one whose check passes on the base now is released, in the queue and for the steps after', j([log.q.length, JSON.parse(fieldOf(log, 'D', 'base_red')).cleared, tk.base_red.cleared]), j([1, ['tests'], ['tests']]));
}

// A person's own undraft releases their hold.
{
  const { ctx, log } = fakeCtx({ undrafted: [{ t: ticket('E', 705, { undraft: { call: 'held', pr: 705 } }), s: status(705, [], { isDraft: false }) }] });
  releasePersonHolds(ctx);
  t('a held PR a person undrafted is recorded ready', JSON.parse(fieldOf(log, 'E', 'undraft')).call, 'ready');
  t('and said so', ctx.out[0], 'released: PR #705 (E) was undrafted by a person; the merge driver merges it once it is green');
}

// The gaps desk settles itself: the draft's line is taken back off the person's list, and none is settled
// where the pass is not the one that settles them.
{
  const run = (over) => {
    const gaps = ticket('F', 706, { pr_status: { pr: 706, state: 'OPEN', isDraft: true }, undraft: { at: AT, why: 'its review is not clean (p0=0 p1=0 p2=0 deferred=0 gaps=1)' } });
    const { ctx, log } = fakeCtx({ queue: { tickets: { F: gaps } }, ...over });
    ctx.report.say('step', 'F: DRAFT — PR #706 waits on its gaps');
    ctx.report.say('step', 'H: DRAFT — PR #708 waits on its gaps');
    settleDraftGaps(ctx);
    return j([log.accepted, ctx.report.waiting.concat(ctx.report.waits).map((l) => l[0]), ctx.report.causes.map((c) => c.line[0])]);
  };
  t('a draft\'s gaps desk settles are settled, and its line alone leaves the list', run({}), j([['F'], ['H'], ['H']]));
  t('none is settled where §3 accept-review-gaps is set, and both lines stand', run({ acceptAgent: false }), j([[], ['F', 'H'], ['F', 'H']]));
  t('nor on a dry run', run({ dry: true }), j([[], ['F', 'H'], ['F', 'H']]));
  t('one the gaps\' record could not settle keeps its line', run({ settleAcceptance: () => false }), j([[], ['F', 'H'], ['F', 'H']]));
}

// What git says of a head against the base, for a branch fetched once however many ask.
{
  const { ctx, log } = fakeCtx({ sh: (cmd, args) => (args.includes('rev-list') ? { ok: true, out: '2' } : null) });
  const moves = baseMoves(ctx, ticket('I', 709), HEAD);
  t('a head the base is ahead of names the base', j([moves.behind(), moves.behind()]), j(['main', 'main']));
  t('and its branch is fetched once', log.sh.filter((a) => a.includes('fetch')).length, 1);
  t('a branch that cannot be fetched says nothing', baseMoves(fakeCtx({ sh: () => ({ ok: false, out: '' }) }).ctx, ticket('I', 709), HEAD).behind(), null);
}

// A rerun the ci-rerun class took is logged under Taken for you.
{
  const { ctx } = fakeCtx();
  ctx.E.standingAnswer = () => ({ by: 'row', answer: 'yes' });
  takenRerun(ctx, 'reran run 5', { pr: 710, ticket: 'K' });
  t('a rerun desk took is logged with its PR and ticket', j(readTaken(ctx.state).map((x) => [x.class, x.what, x.pr, x.ticket])), j([['ci-rerun', 'reran run 5', 710, 'K']]));
}

// A migration the base renamed sends its ready PR back, and takes it off this pass's list.
{
  const tk = ticket('N', 711), sent = [];
  const { ctx } = fakeCtx({ undrafted: [{ t: tk, s: status(711, [], { isDraft: false }) }] });
  renameMigrations(ctx, { ...UNDRAFT_HANDLERS(ctx, []), 'child-renames': () => [{ from: 'm/2_a.sql', to: 'm/3_a.sql', old: '2_a', new: '3_a' }], 'apply-fix': (a) => { sent.push([a.key, a.fix.fix.kind]); } });
  t('a PR naming a renamed migration goes back, and leaves the list', j([sent, ctx.undrafted.length]), j([[['N', 'renames']], 0]));
}

// A draft waiting for its head's checks to be listed is read live, any other from the pass's own read.
{
  const asked = [];
  const { ctx } = fakeCtx({ facts: { draft: (n, tick, note, how) => { asked.push([n, how.live]); return null; } } });
  const on = UNDRAFT_HANDLERS(ctx, []);
  on['pr-view']({ key: 'O', pr: 712 }); on['pr-view']({ key: 'O', pr: 712, live: true });
  t('DS-2114 only a view asked for live is read live', j(asked), j([[712, false], [712, true]]));
}

// What the undraft step's actions record.
{
  const FROM = 'c'.repeat(40), errors = [], read = [], shadow = [];
  const { ctx, log } = fakeCtx({ recordVerdict: (...a) => read.push(a), enrollShadow: (...a) => shadow.push(a[0]), prBody: () => ({ body: 'the body' }) });
  const on = UNDRAFT_HANDLERS(ctx, errors);
  on.comment({ pr: 712, body: 'a word' });
  t('a comment goes to the PR', j(log.sh.at(-1)), j(['gh', 'pr', 'comment', '712', '--repo', 'o/r', '--body', 'a word']));
  const queued = { why: 'the page changed', files: ['a.png'] };
  on['body-note']({ key: 'O', pr: 712, queued });
  t('the queued note is written into the body', j(log.sh.at(-1)), j(['gh', 'pr', 'edit', '712', '--repo', 'o/r', '--body-file', '-']));
  const noted = fakeCtx({ prBody: () => ({ body: `the body\n${QUEUED_MARK}` }) });
  t('and not twice', j([UNDRAFT_HANDLERS(noted.ctx, [])['body-note']({ key: 'O', pr: 712, queued }).already, noted.log.sh]), j([true, []]));
  const asks = fakeCtx({ perms: { 'pr-edit': 'ask' } });
  t('nor where §3 pr-edit is not yes', j([UNDRAFT_HANDLERS(asks.ctx, [])['body-note']({ key: 'O', pr: 712, queued }).denied, asks.log.sh]), j([true, []]));
  on['verdict-read']({ key: 'O', pr: 712, head: HEAD, location: 'cloud' });
  on['verdict-read']({ key: 'Q', pr: 713, head: HEAD, location: 'local', carried: FROM });
  t('each verdict read is recorded, and a cloud one enrolled for its shadow review', j([read, shadow]), j([[['O', 712, HEAD, 'cloud', false], ['Q', 713, HEAD, 'local', true]], ['O']]));
  const body = `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${FROM} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->`;
  on['record-carry']({ t: { key: 'O' }, head: HEAD, from: FROM, reviews: [{ author: { login: 'ben' }, body, state: 'COMMENTED', submittedAt: AT, commit: { oid: FROM } }] });
  t('a verdict carried to a new head is a findings line', j(readFileSync(findingsPath(ctx.state, 'O'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((l) => [l.head, l.from, l.carried])), j([[HEAD, FROM, true]]));
  on.carried({ pr: 712, head: HEAD });
  t('and is marked for the driver', existsSync(join(ctx.DRIVER_DIR, `carried-712-${HEAD}`)), true);
  on.note({ line: '- one' }); on.note({ line: '- two' });
  t('a note goes under the batch\'s notes', readFileSync(join(ctx.state, 'batch-notes.md'), 'utf8'), '# Batch notes\n\n- one\n- two\n');
  on['undraft-error']({ line: 'gh pr ready failed' });
  t('an undraft error is kept for the pass record', j(errors), j(['gh pr ready failed']));
}

// The reads.
{
  const jobs = { jobs: [{ name: 'tests', databaseId: 5, conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success', number: 1 }, { name: 'Run tests', conclusion: 'failure', number: 2 }] }] };
  const { ctx, log } = fakeCtx({ sh: (cmd, args) => (args[0] === 'run' ? { ok: true, out: j(jobs) } : null) });
  const rows = clearsRows(ctx);
  t('the steps a red run failed at are read from its jobs', j(rows.steps({ runId: 7, name: 'tests' })).includes('Run tests'), true);
  rows.setup({ runId: 7, name: 'tests' }); faultOf(ctx, { runId: 7, name: 'tests' });
  t('and the run is read once however many ask', log.sh.length, 1);
  t('a check with no run has no fault', faultOf(ctx, { name: 'tests' }), null);
  const lost = fakeCtx({ sh: () => ({ ok: false, out: 'HTTP 502' }) });
  t('a run gh cannot read is null', runOf(lost.ctx, 9), null);
  t('a person\'s events that cannot be read say why', j(draftHold(lost.ctx, ticket('G', 707), 707)), j({ unread: 'HTTP 502' }));
  const back = fakeCtx({ sh: () => ({ ok: true, out: '2026-12-08T11:00:00Z\tann' }) });
  t('a draft a person put back is held', draftHold(back.ctx, ticket('G', 707), 707).hold.why, 'it was put back to draft by ann at 2026-12-08T11:00:00Z');
  t('no head reads nothing off the base', j(baseReads(ctx, null)), j({}));
  t('a head reads it, refreshed where §3 allows', j([baseReads(ctx, HEAD).refreshBase, baseReads(ctx, HEAD).formatBase]), j([true, false]));
  t('no reviewer fault holds no PR', !!gatedByReviewer(ctx, status(701, [])), false);
  t('a row that does not parse is named', j(fixRowErrors({ ...ctx, preMergeRow: { checks: [], errors: ['x'] } })), j(['§4 Pre-merge steps does not parse: x (want `<check>: <what fixes it>`)']));
  const unread = { ...ctx, E: { standingAnswer: () => { throw new Error('no config'); } } };
  t('a rerun whose log cannot be written stands', (() => { try { takenRerun(unread, 'reran run 5'); return 'stands'; } catch { return 'threw'; } })(), 'stands');
}

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
