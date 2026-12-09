// suite: pass holds effects: the merge commit a blind audit reviews, read through a fake context
// layer: L1
import {
  LANDED_FORMAT,
  landedOf,
  mergeMethodOf,
} from '../desk/bin/merge-landed.mjs';
import { auditMergeCommit } from '../desk/bin/pass/holds-run.mjs';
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
  const log = `${SHA}\x1fMerge pull request #5 from o/task\x1f2\n`;
  const { ctx, calls } = fakeCtx({ view: JSON.stringify({ mergeCommit: { oid: SHA }, commits: [{}, {}] }), log });
  const got = auditMergeCommit(ctx, { pr: 5 });
  t('the merge commit and its commit count', j([got.sha, got.commits]), j([SHA, 2]));
  t('the method is merge-landed.mjs\'s reading of the log', got.method, mergeMethodOf({ landed: landedOf(log), commits: [{}, {}] }));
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

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
