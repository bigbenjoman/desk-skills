// suite: pass fix tries effects: what the fix tries step does once pass/fix-tries.mjs has decided, against a fake context
// layer: L1
import { fixClass } from '../desk/bin/failure-class.mjs';
import {
  applyFix,
  fixReads,
  recordPosted,
  scopeOutside,
  triageTitle,
} from '../desk/bin/pass/fix-tries-run.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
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
const fakeCtx = ({ dry = false, requeue = { ok: true, out: '' }, update = { ok: true, out: '' }, live = {} } = {}) => {
  const log = { q: [], run: [], sh: [], waits: [], wrote: [] };
  const ctx = {
    state: T, dry, GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', PASS_AT: AT, BASE_RED: null, queue: () => ({ tickets: live }),
    out: [], report: { recovered: [] }, baseRedHeld: [], stuckWaits: [], frozen: { prs: [], why: null }, outageHeld: null,
    E: { adoptedTicketless: () => false },
    q: (...args) => { log.q.push(args); return ''; },
    qRun: (args) => { log.run.push(args); return requeue; },
    shOut: (cmd, args) => { log.sh.push([cmd, ...args]); return update; },
    previewSlot: () => ({}), keepSlot: () => {}, freeSlot: () => {}, facts: { confirm: () => null, wrote: (n) => log.wrote.push(n) },
    sayWait: (cause, line) => { log.waits.push([cause, line]); },
    lastLine: (s) => String(s ?? '').trim().split('\n').pop(),
    hostFullNow: () => null, leverFor: () => false, addWaiverLabel: () => false,
  };
  return { ctx, log };
};
const ticket = (fields = {}) => ({ key: 'K-2', state: 'done', branch: 'task/K-2', result: { pr: 702 }, ...fields });
const fix = { kind: 'fix', try: 1, of: 3, head: HEAD, what: 'red on tests' };

// DS-1799: the pass gives fixCall the same stale-base read its check-build call already uses.
{
  const behind = () => 'main';
  const ctx = {
    E: { classPerm: () => 'yes', mergeGrant: () => ({ by: 'desk' }), mergeDriverHolder: () => null, configValue: () => null },
    GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', PASS_BY: 'pass', state: T,
    queue: () => ({ supervised: false }),
    baseMoves: () => ({ baseMerge: () => false, behind }),
    gateLists: () => ({ required: ['tests'], advisory: [] }),
    clearsRows: { operator: [], builds: [], premerge: [], steps: () => [], setup: () => [] },
    stateRow: { checks: [] }, buildRow: { checks: [] }, driverReruns: () => ({}),
    waivedAt: () => false, baseReader: { baseAtOf: () => null }, baseReads: () => ({}),
  };
  const got = fixReads(ctx, ticket(), { pr: 702, head: HEAD, checks: [] }, false, []).ctx;
  t('DS-1799 fixReads gives fixCall the stale-base read', got.behind, behind);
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

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
