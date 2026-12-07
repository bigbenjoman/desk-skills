// suite: pass cloud advance: a running cloud ticket's PR read, and the scrub of one that breaks the repo's rules
// layer: L1
import { advanceCloud } from '../desk/bin/pass/cloud-advance.mjs';
import { scratch } from './scratch.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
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
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
