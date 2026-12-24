// suite: pass holds effects: the merge commit a blind audit reviews, and the launch evidence an audit's start records, read through a fake context
// layer: L1
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { memLeases } from '../desk/bin/mem-lease.mjs';
import { LANDED_FORMAT } from '../desk/bin/merge-landed.mjs';
import { launchLines } from '../desk/bin/model-router-evidence.mjs';
import { auditMergeCommit, spawnAudit } from '../desk/bin/pass/holds-run.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const SHA = 'c'.repeat(40);
// The context pass.mjs builds, as far as auditMergeCommit reads it: gh and git answer from `answers`,
// and every call goes to a list the test reads.
const fakeCtx = ({ view, log = '', present = true }) => {
  const calls = [];
  const ctx = {
    main: '/repo', GH_REPO: 'o/r',
    sh: (cmd, args) => { calls.push([cmd, ...args]); return cmd === 'gh' ? view : log; },
    shOut: (cmd, args) => { calls.push([cmd, ...args]); return { ok: present, out: '' }; },
  };
  return { ctx, calls };
};

// A merged PR: its merge commit, its commit count, and the method its first-parent log reads as.
{
  // LANDED_FORMAT's row: parents, author date and subject, tab-separated.
  const log = `${'a'.repeat(40)} ${'b'.repeat(40)}\t2026-12-01T10:00:00Z\tMerge pull request #5 from o/task\n`;
  const { ctx, calls } = fakeCtx({ view: JSON.stringify({ mergeCommit: { oid: SHA }, commits: [{}, {}] }), log });
  const got = auditMergeCommit(ctx, { pr: 5 });
  t('the merge commit and its commit count', j([got.sha, got.commits]), j([SHA, 2]));
  t('a two-parent merge commit reads as a merge', got.method, 'merge');
  const squash = fakeCtx({ view: JSON.stringify({ mergeCommit: { oid: SHA }, commits: [{ authoredDate: '2026-11-30T09:00:00Z', messageHeadline: 'one change' }] }), log: `${'a'.repeat(40)}\t2026-12-01T10:00:00Z\tthe squashed change (#5)\n` });
  t('a one-parent commit that is not the PR\'s own reads as a squash', auditMergeCommit(squash.ctx, { pr: 5 }).method, 'squash');
  t('the PR is read, then the commit checked, then its first-parent log read', j(calls), j([
    ['gh', 'pr', 'view', '5', '--repo', 'o/r', '--json', 'mergeCommit,commits'],
    ['git', '-C', '/repo', 'cat-file', '-e', `${SHA}^{commit}`],
    ['git', '-C', '/repo', 'log', '--first-parent', '-n2', `--format=${LANDED_FORMAT}`, SHA],
  ]));
}

// A merge commit not here yet is fetched first; a PR with no merge commit, or unread, has none.
{
  const { ctx, calls } = fakeCtx({ view: JSON.stringify({ mergeCommit: { oid: SHA }, commits: [] }), present: false });
  auditMergeCommit(ctx, { pr: 6 });
  t('a commit not here is fetched from origin', j(calls[2]), j(['git', '-C', '/repo', 'fetch', '-q', 'origin']));
  t('no merge commit, no audit', auditMergeCommit(fakeCtx({ view: JSON.stringify({ mergeCommit: null }) }).ctx, { pr: 7 }), null);
  t('an unread PR, no audit', auditMergeCommit(fakeCtx({ view: '' }).ctx, { pr: 8 }), null);
}

// An audit started from the held tickets and releases section records a launch line, as a
// spawn loop start does, with its path named; one its preflight refuses records that outcome.
{
  const T = scratch('desk-holds-run-');
  const auditCtx = (preOut, spawnOut = '') => {
    const state = join(T, `state-${Math.random().toString(36).slice(2)}`);
    const WORKTREES = join(T, 'wt');
    mkdirSync(join(WORKTREES, 'audit.DS-1'), { recursive: true });
    const spawns = [];
    const ctx = {
      E: { uuid: () => 'sid-audit', rotateRound: () => {} }, main: '/repo', state, bin: '/bin', WORKTREES, dry: false, inherits: true,
      ownLogin: { name: 'own', account: null }, models: { finder: null, text: null },
      shOut: (cmd, args, o) => { spawns.push([args[3], o.env.AUTOPILOT_ATTEMPT ?? null]); return { ok: true, out: args[3] === 'preflight' ? preOut : spawnOut }; },
      sh: () => '', logPreflight: () => 0, envOutage: () => false, memHeld: (key) => { memLeases.set(key, 'lease-audit'); return null; }, freePort: async () => 3300,
      spawnRefusal: () => null, leaseToWorker: () => {}, attempts: 0, report: { spawned: [] },
    };
    return { ctx, spawns, state };
  };
  const ok = auditCtx('[preflight] pass\n[preflight] cost=0.01 turns=1\n');
  const r = await spawnAudit(ok.ctx, { key: 'audit.DS-1', item: { pr: 5 }, sha: 'c'.repeat(40), model: 'opus', task: 'review', brief: '# brief\n' });
  const [l] = launchLines(ok.state, 'audit.DS-1');
  t('DS-1831 AC1 the audit starts', r.session, 'sid-audit');
  t('DS-1831 AC1 its start records one launch line, naming the hold-release path', j([launchLines(ok.state, 'audit.DS-1').length, l.path, l.kind, l.outcome, l.session]), j([1, 'hold_release', 'fresh', 'spawned', 'sid-audit']));
  t('DS-1831 AC1 with the main loop\'s routes, and fallback none', j([l.routes, l.fallback]), j([{ configured: 'opus', drawn: 'opus', preflight: 'opus' }, 'none']));
  t('DS-1874 its launch line names the memory lease reserved for it', l.reservation, 'lease-audit');
  t('DS-1831 AC1 the worker is given the attempt', ok.spawns.at(-1)[1], l.attempt);
  const bad = auditCtx('[preflight] W_IN FAIL\n');
  await spawnAudit(bad.ctx, { key: 'audit.DS-1', item: { pr: 5 }, sha: 'c'.repeat(40), model: 'opus', task: 'review', brief: '# brief\n' });
  t('DS-1831 AC1 an audit its preflight refuses records that outcome', j(launchLines(bad.state, 'audit.DS-1').map((x) => [x.path, x.outcome, x.session])), j([['hold_release', 'preflight_failed', null]]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
