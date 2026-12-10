// suite: base sync: a base worktree whose extra commits a merged promotion PR already carries is set aside, not the person's (DS-1538)
// layer: L2
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

// The person's desk and git settings never reach the suite: a scratch HOME and global git config, and
// desk modules loaded only after.
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const home = scratch('promoted-home-');
Object.assign(process.env, { HOME: home, GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', DESK_HOME: join(home, 'desk'), DESK_CONFIG_ROOT: join(home, 'config') });
delete process.env.CLAUDE_CONFIG_DIR;
writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n');
const { syncBase } = await import('../desk/bin/base-sync.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };
// A commit at a set time, author and committer alike.
const commitAt = (cwd, msg, iso) => execFileSync('git', ['-C', cwd, 'commit', '-q', '--allow-empty', '-m', msg],
  { env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso }, stdio: 'ignore' });

const MERGED_AT = '2026-12-08T10:00:00Z';
// A promoted feature: feat/x built on origin (two commits before the merge), squash-merged into main by
// PR 4067, and origin's feat/x then reset to main. The base worktree still holds feat/x's old history,
// plus a commit at `extra` when given, never pushed. -> { path, origin, head, pr }, `pr` the lookup's answer
function promotedFeature({ extra = null } = {}) {
  const d = scratch('promoted-');
  const origin = join(d, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  const dev = join(d, 'dev');
  execFileSync('git', ['clone', '-q', origin, dev], { stdio: 'ignore' });
  commitAt(dev, 'init', '2026-11-30T09:00:00Z');
  git(dev, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:feat/x');
  const path = join(d, 'base-feat-x');
  execFileSync('git', ['clone', '-q', origin, path], { stdio: 'ignore' });
  git(path, 'checkout', '-q', '--detach', 'origin/feat/x');
  commitAt(path, 'feature one', '2026-12-01T09:00:00Z');
  commitAt(path, 'feature two', '2026-12-02T09:00:00Z');
  git(path, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/x');
  const pr = { pr: 4067, mergedAt: MERGED_AT, head: git(path, 'rev-parse', 'HEAD') };
  // The squash merge onto main, then origin's feat/x put back at main.
  commitAt(dev, 'Feature x (#4067)', MERGED_AT);
  git(dev, 'push', '-q', 'origin', 'HEAD:main');
  git(dev, 'push', '-q', '-f', 'origin', 'HEAD:refs/heads/feat/x');
  if (extra) commitAt(path, 'after the merge', extra);
  return { path, origin, head: git(path, 'rev-parse', 'HEAD'), pr };
}
const sync = (f, more = {}) => syncBase({ path: f.path, base: 'feat/x', branch: 'main', push: true, ...more });
const backupRef = (f) => `refs/desk/base-backup/base-feat-x/${f.head.slice(0, 12)}`;

// AC1: every commit the worktree holds is older than the promotion's merge: saved, moved, synced.
{
  const f = promotedFeature();
  const r = sync(f, { promoted: () => f.pr });
  t('AC1 a squash-merged feature whose branch was reset to main syncs on its own', r.ok, true);
  t('AC1 it says what it set aside', JSON.stringify(r.promoted), JSON.stringify({ ref: backupRef(f), sha: f.head, count: 2, pr: 4067, merged_at: MERGED_AT }));
  t('AC1 the commits are saved on the backup ref', tryGit(f.path, 'rev-parse', backupRef(f)), f.head);
  t('AC1 the worktree is at origin\'s base', git(f.path, 'rev-parse', 'HEAD'), git(f.path, 'rev-parse', 'origin/feat/x'));
  t('AC1 nothing was pushed to the base', git(f.path, 'rev-parse', 'origin/feat/x'), git(f.path, 'rev-parse', 'origin/main'));
  t('AC1 a later sync has nothing to set aside', JSON.stringify(sync(f, { promoted: () => { throw new Error('not asked'); } })), JSON.stringify({ ok: true, merged: 0, pushed: false, retried: false }));
}

// AC2: a commit newer than that merge is work no PR carries: the person's, named.
{
  const f = promotedFeature({ extra: '2026-12-09T09:00:00Z' });
  const r = sync(f, { promoted: () => f.pr });
  t('AC2 a commit after the merge still stops the sync', `${r.ok} ${r.reason}`, 'false error');
  t('AC2 it names the newer commit, and only it', new RegExp(`holds 3 commit\\(s\\) origin's feat/x does not: push or drop them there; PR #4067 merged feat/x into main at ${MERGED_AT}, and 1 of them are newer than that merge: ${f.head.slice(0, 12)} after the merge$`).test(r.why), true);
  t('AC2 the worktree is left as it was', git(f.path, 'rev-parse', 'HEAD'), f.head);
  t('AC2 no backup ref is written', tryGit(f.path, 'rev-parse', '--verify', '-q', backupRef(f)), null);
}
// Older than the merge but never pushed: not in the PR's head, so no PR carries it.
{
  const f = promotedFeature({ extra: '2026-12-03T09:00:00Z' });
  const r = sync(f, { promoted: () => f.pr });
  t('an unpushed commit older than the merge still stops the sync, named alone', new RegExp(`push or drop them there; PR #4067 merged feat/x into main at ${MERGED_AT}, and 1 of them are not in its head ${f.pr.head.slice(0, 12)}: ${f.head.slice(0, 12)} after the merge$`).test(r.why), true);
  t('and moves nothing', [git(f.path, 'rev-parse', 'HEAD') === f.head, tryGit(f.path, 'rev-parse', '--verify', '-q', backupRef(f))].join(), 'true,');
  const gone = sync(f, { promoted: () => ({ ...f.pr, head: 'f'.repeat(40) }) });
  t('a PR head the worktree does not hold proves nothing', [/but its head ffffffffffff is not in the worktree, so whether it carries them cannot be told: /.test(gone.why), git(f.path, 'rev-parse', 'HEAD') === f.head].join(), 'true,true');
  t('nor does a lookup that gave no head', /but its head \(unread\) is not in the worktree/.test(sync(f, { promoted: () => ({ pr: 4067, mergedAt: MERGED_AT }) }).why), true);
}
{
  const f = promotedFeature();
  const none = sync(f, { promoted: () => null });
  t('AC2 with no merged PR it stops, naming the commits', /push or drop them there; no merged PR from feat\/x into main carries them: [0-9a-f]{12} feature two; [0-9a-f]{12} feature one$/.test(none.why), true);
  t('AC2 and moves nothing', git(f.path, 'rev-parse', 'HEAD'), f.head);
  const unread = sync(f, { promoted: () => ({ error: 'HTTP 502' }) });
  t('a merged PR that could not be read is said so, and moves nothing', [/carries them could not be read \(HTTP 502\)$/.test(unread.why), git(f.path, 'rev-parse', 'HEAD') === f.head].join(), 'true,true');
  const thrown = sync(f, { promoted: () => { throw new Error('gh missing'); } });
  t('a lookup that throws reads as unread', /could not be read \(gh missing\)$/.test(thrown.why), true);
  t('without the lookup the line is as before', sync(f).why, `the base worktree ${f.path} holds 2 commit(s) origin's feat/x does not: push or drop them there`);
  const dry = sync(f, { promoted: () => f.pr, dry: true });
  t('a dry run says what it would set aside', [dry.ok, dry.dry, dry.promoted?.dry, dry.promoted?.count].join(), 'true,true,true,2');
  t('a dry run moves nothing and writes no ref', [git(f.path, 'rev-parse', 'HEAD') === f.head, tryGit(f.path, 'rev-parse', '--verify', '-q', backupRef(f))].join(), 'true,');
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
