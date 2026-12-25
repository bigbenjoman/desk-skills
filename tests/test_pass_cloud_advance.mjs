// suite: pass cloud advance: a running cloud ticket's PR read, and the scrub of one that breaks the repo's rules
// layer: L1
import { advanceCloud } from '../desk/bin/pass/cloud-advance.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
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

const T = scratch('desk-cloud-advance-');
let n = 0;
const stateDir = () => { const s = join(T, `state-${++n}`); mkdirSync(s, { recursive: true }); return s; };
const ADA = { name: 'Ada Lovelace', email: 'ada@example.com' };
const STARTED = '2026-12-01T00:00:00.000Z';
const PR = { number: 12, title: 'feat: K-1 widgets', url: 'https://github.com/acme/widgets/pull/12', headRefName: 'task/K-1-x', createdAt: '2026-12-01T01:00:00Z' };
const cloud = { started: STARTED, session: 'session_01', url: 'https://claude.ai/code/session_01' };
const ticket = () => ({ key: 'K-1', branch: 'task/K-1-x', cloud: { ...cloud } });

// The context pass.mjs builds, with every process and queue write stubbed and recorded: `view` is what
// gh pr view gives for the PR, and `perm` each §3 row.
const cloudCtx = (state, { view, perm = {} }) => {
  const rec = { q: [], calls: [], waits: [] };
  const ctx = {
    state, dry: false, main: '/main', DEFAULT_BRANCH: 'main', GH_REPO: 'acme/widgets', PASS_AT: '2026-12-01T02:00:00.000Z',
    E: {
      configValue: (k) => (k === 'ai-attribution' ? 'forbidden' : null),
      attributionForbidden: (v) => v === 'forbidden',
      gitAuthor: () => ADA,
      permission: (k) => perm[k] ?? 'yes',
      permissionKey: (k) => k,
    },
    report: { parked: [], advanced: [], done: [], quiet: [], stalled: [] },
    q: (...args) => { rec.q.push(args); return ''; },
    sh: (cmd, args) => { rec.calls.push([cmd, ...args]); return cmd === 'gh' && args[1] === 'list' ? j([PR]) : ''; },
    shOut: (cmd, args) => {
      rec.calls.push([cmd, ...args]);
      if (cmd === 'gh' && args[1] === 'view') return { ok: true, out: j(view) };
      return { ok: true, out: '' };
    },
    lastLine: (s) => String(s ?? '').trim().split('\n').pop(),
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    openPrList: () => ({ prs: [] }),
    mergedPrList: () => ({ prs: [] }),
    conflictHandle: 'bigbenjoman',
    CLOUD_IDLE: new Set(),
    UNREADS: prUnreads(() => null),
    cloudLoginHold: () => null,
    ...['cloudEnv', 'cloudOn', 'prVerdict', 'closesOnPr', 'addDisputes', 'deleteOnOrigin', 'previewSlot', 'keepSlot', 'freeSlot']
      .reduce((o, k) => ({ ...o, [k]: () => { throw new Error(`${k} is not reached on a scrub`); } }), {}),
  };
  return { ctx, rec };
};
const commit = (authors) => ({ oid: 'abc1234def5678', messageHeadline: 'feat: widgets', messageBody: '', authors });
const view = (extra) => ({ body: 'Adds the widgets.', commits: [commit([ADA])], comments: [], baseRefName: 'main', headRefName: 'task/K-1-x',
  author: { login: 'bigbenjoman' }, title: PR.title, headRefOid: 'abc1234def5678', statusCheckRollup: [], ...extra });
const pushed = (calls) => calls.filter((c) => c.includes('push')).length;

// AC4: an open cloud PR whose body carries attribution §5 forbids: the pass strips it from the body
// itself, records the scrub as at the merge-base, reads the PR again next pass, and pushes nothing.
{
  const state = stateDir();
  const v = view({ body: 'Adds the widgets.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' });
  const { ctx, rec } = cloudCtx(state, { view: v });
  advanceCloud(ctx, ticket());
  const found = 'a "Generated with Claude Code" footer in the PR body; the robot emoji in the PR body';
  t('AC4 the scrub is recorded on the ticket, as at the merge-base', j(rec.q), j([['set', 'K-1', 'branch=task/K-1-x', `cloud=${j({ ...cloud, scrubbed: 1 })}`]]));
  t('AC4 the report line is the merge-base\'s', j(ctx.report.advanced),
    j([`K-1: cloud PR #12 broke this repo's commit and PR rules (${found}): the pass stripped it from the PR body, and reads it again next pass`]));
  const file = join(state, 'cloud', 'K-1-pr-12-body.md');
  t('AC4 the body it edits in is the PR body without its attribution', existsSync(file) ? readFileSync(file, 'utf8') : null, 'Adds the widgets.\n');
  t('AC4 the body is edited from a copy read again, then put back with gh pr edit', j(rec.calls.filter((c) => c[0] === 'gh').map((c) => c.slice(1, 3))),
    j([['pr', 'list'], ['pr', 'view'], ['pr', 'view'], ['pr', 'edit']]));
  t('AC4 nothing is pushed and no git command runs', `${pushed(rec.calls)} ${rec.calls.filter((c) => c[0] === 'git').length}`, '0 0');
  t('AC4 nothing parked, done or waiting', `${ctx.report.parked.length} ${ctx.report.done.length} ${rec.waits.length}`, '0 0 0');
}

// AC4: commits authored as someone else, where config §3 git-force-with-lease does not allow the
// rewrite: parked on the PR's branch as at the merge-base, and nothing is pushed.
{
  const state = stateDir();
  const v = view({ commits: [commit([{ name: 'Bob', email: 'bob@example.com' }])] });
  const { ctx, rec } = cloudCtx(state, { view: v, perm: { 'git-force-with-lease': 'ask' } });
  advanceCloud(ctx, ticket());
  const line = 'cloud PR #12 breaks this repo\'s commit and PR rules: commit abc1234 authored as Bob <bob@example.com>, not Ada Lovelace <ada@example.com>. ' +
    'The pass may not remove it: config §3 git-force-with-lease is "ask". Fix its commits, body and comments, then requeue K-1';
  t('AC4 the park is recorded, as at the merge-base', j(rec.q),
    j([['set', 'K-1', 'branch=task/K-1-x', `cloud=${j({ ...cloud, pr_at: PR.createdAt })}`], ['park', 'K-1', line]]));
  t('AC4 and reported parked', j(ctx.report.parked), j([`K-1: ${line}`]));
  t('AC4 nothing is pushed or edited', `${pushed(rec.calls)} ${rec.calls.filter((c) => c[1] === 'pr' && c[2] === 'edit').length}`, '0 0');
}

// A dry run reads the broken PR but scrubs nothing: it waits for a pass that is not one.
{
  const state = stateDir();
  const v = view({ body: 'Adds the widgets.\n\nCo-Authored-By: Claude <noreply@anthropic.com>' });
  const { ctx, rec } = cloudCtx(state, { view: v });
  ctx.dry = true;
  advanceCloud(ctx, ticket());
  t('a dry run records nothing', `${rec.q.length} ${pushed(rec.calls)}`, '0 0');
  t('and says it waits, as at the merge-base', j(rec.waits), j([['rerun',
    'K-1: cloud PR #12 breaks this repo\'s commit and PR rules (a Co-Authored-By trailer naming Claude or Anthropic in the PR body; noreply@anthropic.com in the PR body), which the pass removes, but this is a dry run; tried again next pass']]));
}

// A PR list read that failed (a held one, exit 75, included) is unread, never "no PR": the session is
// neither nudged nor flagged, and nothing is recorded (main's DS-1246, carried into the moved code).
{
  const state = stateDir();
  const { ctx, rec } = cloudCtx(state, { view: view({}) });
  ctx.sh = (cmd, args) => { rec.calls.push([cmd, ...args]); return cmd === 'gh' && args[1] === 'list' ? 'ERROR: exit 75 held' : ''; };
  advanceCloud(ctx, ticket());
  t('an unread PR list is said quietly', j(ctx.report.quiet),
    j(['K-1: cloud session https://claude.ai/code/session_01: GitHub\'s read of its PRs failed, so it is neither nudged nor flagged this pass']));
  t('and nothing is recorded, nudged or flagged', `${rec.q.length} ${ctx.report.stalled.length} ${ctx.report.advanced.length}`, '0 0 0');
  t('DS-1942 with no PR known, none is noted unread', ctx.UNREADS.notes.size, 0);
}

// DS-1942 AC3: each read of a running cloud ticket's PR that fails is noted with its reason. The PR status
// step does not read these tickets, so no other step notes them.
{
  const BAD = { ok: false, out: 'gh: x\nHTTP 502' };
  // One pass over ticket `tk`, whose reads naming `fields` fail and whose others give `v`: the PR and
  // reason noted, and whether the PR counts as read.
  const noted = (tk, fields, v = view({})) => {
    const { ctx } = cloudCtx(stateDir(), { view: v });
    const { sh, shOut } = ctx;
    const fails1 = (args) => args.includes(fields);
    ctx.sh = (cmd, args) => (fails1(args) ? 'ERROR: HTTP 502' : sh(cmd, args));
    ctx.shOut = (cmd, args) => (fails1(args) ? BAD : shOut(cmd, args));
    advanceCloud(ctx, tk);
    return j([[...ctx.UNREADS.notes.values()].map((x) => [x.pr, x.why]), ctx.UNREADS.read.has('12')]);
  };
  const LIST = 'number,title,url,headRefName,createdAt', VIEW = 'body,commits,comments,baseRefName,headRefName,author,title,headRefOid';
  const fixOut = { ...ticket(), cloud: { ...cloud, fix: { try: 1, of: 2, kind: 'checks', pr: 12, head: 'old', sent_at: new Date().toISOString() } } };
  const FIX = 'number,state,headRefOid,headRefName,title,url,createdAt,comments,reviews';
  const wip = view({ title: 'WIP: K-1 widgets' });
  t('AC3 the PR its fix try is out on', noted(fixOut, FIX), j([[[12, 'HTTP 502']], false]));
  t('AC3 the same PR answering is read, with nothing noted', noted({ ...fixOut, cloud: { ...fixOut.cloud, fix: { ...fixOut.cloud.fix, head: 'abc1234def5678' } } }, 'none', { ...wip, state: 'OPEN' }), j([[], true]));
  t('AC3 its commits and body, after its fix try\'s read answered', noted(fixOut, VIEW, { ...wip, state: 'OPEN' }), j([[[12, 'HTTP 502']], true]));
  t('AC3 those of a first session\'s PR', noted(ticket(), VIEW), j([[[12, 'HTTP 502']], false]));
  t('AC3 the checks of a PR its session left unfinished', noted(ticket(), 'headRefOid,statusCheckRollup', wip), j([[[12, 'HTTP 502']], true]));
  t('AC3 the body read again before attribution is stripped from it', noted(ticket(), 'body,comments', view({ body: 'x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)' })), j([[[12, 'HTTP 502']], true]));
  t('AC3 a failed PR list, for a PR an earlier pass left unfinished or unread', j([{ cloud: { ...cloud, unfinished: { pr: 12 } } }, { pr_unread: { pr: 12 } }].map((x) => noted({ ...ticket(), ...x }, LIST))),
    j(Array(2).fill(j([[[12, 'ERROR: HTTP 502']], false]))));
}

// AC1:a session with no PR and nothing pushed, named idle, whose login is at its limit. It waits
// for that reset, neither nudged, parked nor called stuck, and then has its full waits from it.
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const idleRun = (record, { hold = null, dry = false } = {}) => {
  const { ctx, rec } = cloudCtx(stateDir(), { view: view({}) });
  Object.assign(ctx, { dry, CLOUD_IDLE: new Set(['session_01']), cloudLoginHold: () => hold });
  ctx.E.CONFIG_ROWS = { 'cloud-idle-nudge': { row: 'Nudge an idle cloud session after (minutes)' } };
  // No PR, and no branch on origin.
  ctx.sh = (cmd, args) => { rec.calls.push([cmd, ...args]); return args[1] === 'list' ? '[]' : 'ERROR: gh: Not Found (HTTP 404)'; };
  // Its ETA is a saved estimate of an hour.
  writeFileSync(join(ctx.state, 'eta.jsonl'), `${j({ key: 'K-1', at: ago(600), starts: ago(600), ships: ago(540), could_run_to: ago(500), model: 2 })}\n`);
  advanceCloud(ctx, { ...ticket(), cloud: { ...cloud, ...record } });
  return { rec, report: ctx.report };
};
const acted = ({ rec, report: r }) => `${rec.q.length} ${r.parked.length} ${r.stalled.length} ${r.advanced.length}`;
{
  const until = new Date(Date.now() + 3600e3).toISOString();
  const hold = { why: 'login b is at the 5-hour limit', until };
  // Nudged and retried long ago, so past every window: without the hold it is parked.
  const past = { started: ago(600), nudged_at: ago(300), retried_at: ago(300) };
  const held = idleRun(past, { hold });
  t('DS-1838 AC1 a nudged idle session at its login\'s limit is not parked or flagged, and only its reset is recorded', j([acted(held), held.rec.q[0]]),
    j(['1 0 0 0', ['set', 'K-1', `cloud=${j({ ...cloud, ...past, held_until: until })}`]]));
  t('DS-1838 AC1 it is said as a usage-reset wait, with no advice to stop or requeue it', j(held.rec.waits),
    j([['usage-reset', 'K-1: cloud session https://claude.ai/code/session_01 has no PR yet, and its login b is at the 5-hour limit, so it waits for that reset: neither nudged nor parked until then']]));
  t('DS-1838 AC1 a reset already kept is not written again', acted(idleRun({ ...past, held_until: until }, { hold })), '0 0 0 0');
  const dry = idleRun(past, { hold, dry: true });
  t('DS-1838 AC1 a dry run says the wait and writes nothing', `${acted(dry)} ${dry.rec.waits.length}`, '0 0 0 0 1');

  const lifted = idleRun({ ...past, held_until: ago(5) });
  t('DS-1838 AC1 the first pass after the reset neither parks nor flags it', acted(lifted), '0 0 0 0');
  t('DS-1838 AC1 and says its waits run from the reset', j(lifted.report.quiet.map((x) => x.endsWith('its waits run from that limit\'s reset)'))), '[true]');
  // The limit lifted before its reset: the first pass to find it gone records when, so the next ones
  // count from then rather than starting the wait over each time.
  const early = idleRun({ ...past, held_until: until });
  const kept = JSON.parse(early.rec.q[0]?.[2].replace(/^cloud=/, '') ?? '{}');
  t('DS-1838 AC1 nor does one that finds the limit gone before its reset: it records only when it lifted', j([acted(early), Date.parse(kept.held_until) <= Date.now(), kept.nudged_at === past.nudged_at]), j(['1 0 0 0', true, true]));
  t('DS-1838 AC1 and the pass after it writes nothing more', acted(idleRun(kept)), '0 0 0 0');

  // A window past the reset, the nudge from before it counts as unsent: a nudge is due, not a park.
  const again = idleRun({ ...past, held_until: ago(25) }, { dry: true });
  t('DS-1838 AC1 a full window after the reset it is due a nudge again, not parked', j([acted(again), again.report.quiet.map((x) => x.endsWith('(dry run: no nudge sent)'))]), j(['0 0 0 0', [true]]));
  const ends = (r) => j(r.report.stalled.map((x) => x.endsWith('(dry run: not parked)')));
  t('DS-1838 AC1 a window after a nudge sent since the reset, it is parked as before', ends(idleRun({ ...past, held_until: ago(60), nudged_at: ago(30) }, { dry: true })), '[true]');
  t('DS-1838 AC1 and so is a session never held', ends(idleRun(past, { dry: true })), '[true]');
}

// AC1:a fix try out to a session quiet past its window at its login's limit is a usage-reset wait.
{
  const { ctx, rec } = cloudCtx(stateDir(), { view: { number: 12, state: 'OPEN', headRefOid: 'x', comments: [], reviews: [] } });
  const until = new Date(Date.now() + 3600e3).toISOString();
  ctx.cloudLoginHold = () => ({ why: 'login b is at the 5-hour limit', until });
  ctx.E.repoStateOf = () => ctx.state;
  advanceCloud(ctx, { ...ticket(), cloud: { ...cloud, fix: { try: 1, of: 2, kind: 'review', pr: 12, head: 'x', sent_at: ago(6000), held_until: until } } });
  t('DS-1838 AC1 a quiet fix try at its login\'s limit is said as a usage-reset wait', j(rec.waits.map(([cause, line]) => [cause, line.endsWith('so it waits for that reset rather than going to a new writer')])), j([['usage-reset', true]]));
  t('DS-1838 AC1 and nothing is recorded or said quietly', `${rec.q.length} ${ctx.report.quiet.length} ${ctx.report.stalled.length}`, '0 0 0');
  // The limit gone before its reset: the try records when it lifted, and its window runs from there.
  ctx.cloudLoginHold = () => null;
  advanceCloud(ctx, { ...ticket(), cloud: { ...cloud, fix: { try: 1, of: 2, kind: 'review', pr: 12, head: 'x', sent_at: ago(6000), held_until: until } } });
  const fix = JSON.parse(rec.q[0]?.[2].replace(/^cloud=/, '') ?? '{}').fix ?? {};
  t('DS-1838 AC1 a limit gone before its reset is recorded on the try as lifted now', j([rec.q.length, Date.parse(fix.held_until) <= Date.now(), fix.try]), j([1, true, 1]));
  t('DS-1838 AC1 and the session is waited on, its window running from there', ctx.report.quiet.at(-1)?.includes('its window runs from there'), true);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
