// A git call that reaches a remote, bounded so a hung remote cannot hold a pass for as long as git
// hangs. Every limit sits inside the read-only repo refresh's, itself well inside the supervisor's
// limit on a pass. Once one call runs out, later remote calls in the same process fail at once, so a
// hung remote costs a pass one limit, not one per call.
import { execFileSync, spawnSync } from 'node:child_process';
import { READ_REPO_REFRESH_MS } from './read-repos.mjs';
import { ownerRepoFromUrl } from './desk-env.mjs';
import { quarantined } from './base-quarantine.mjs';

export const REMOTE_GIT_MS = Math.min(120000, READ_REPO_REFRESH_MS);
// A push runs the repo's pre-push hook first, which can take minutes, so it gets the whole refresh limit.
export const PUSH_GIT_MS = READ_REPO_REFRESH_MS;
const REMOTE = new Set(['fetch', 'push', 'pull', 'ls-remote', 'clone']);
let hung = null;

// The subcommand, when git's arguments reach a remote, else null.
export function remoteSub(cmd, args) {
  if (cmd !== 'git') return null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-C' || args[i] === '-c') { i += 1; continue; }
    if (!args[i].startsWith('-')) return REMOTE.has(args[i]) ? args[i] : null;
  }
  return null;
}

// Why remote calls are no longer tried in this process, or null.
export const remoteHung = () => hung;
export const markRemoteHung = (why) => { hung ??= why; };

// The repository's git stop (base-quarantine.mjs), read at most every STOP_READ_MS, or set at once by
// the process that records it (setGitStop). While it is set every git call here is refused: a hook or
// config key a command left in the repository would run on any of them, with this process's environment.
const STOP_READ_MS = 5000;
let stop = { why: null, at: -Infinity, reading: false };
export function gitStop(now = Date.now()) {
  if (stop.reading || now - stop.at < STOP_READ_MS) return stop.why;
  stop.reading = true;
  // A live pending stop (a format or codegen run still going) is not one here: it holds where an
  // operation starts (base-quarantine.mjs quarantined).
  try { stop = { why: quarantined(null, { live: false }), at: now, reading: false }; } catch { stop = { ...stop, at: now, reading: false }; }
  return stop.why;
}
export const setGitStop = (why) => { stop = { why, at: Date.now(), reading: false }; };

// execFileSync, bounded when it reaches a remote. A call that ran out, or was not tried because one
// already had, throws with `unreached: true`: it got no answer, so it says nothing about the remote's.
// While the repository's git stop is set, a git call throws with `stopped: true` and runs nothing.
// With `alone`, a call to another repository's remote: bounded by its caller's `timeout`, and neither
// refused for a remote that hung earlier nor the reason a later call is.
export function execGit(cmd, args, opts = {}) {
  if (cmd === 'git') {
    const why = gitStop();
    if (why) throw Object.assign(new Error(`git not run: ${why}`), { stdout: '', stderr: `git not run: ${why}`, stopped: true });
  }
  const sub = remoteSub(cmd, args);
  if (!sub || opts.alone) return execFileSync(cmd, args, opts);
  const unreached = (message) => Object.assign(new Error(message), { stdout: '', stderr: '', unreached: true });
  if (hung) throw unreached(`not tried: ${hung}`);
  const ms = sub === 'push' ? PUSH_GIT_MS : REMOTE_GIT_MS;
  try { return execFileSync(cmd, args, { timeout: ms, ...opts }); }
  catch (e) {
    if (e.code !== 'ETIMEDOUT') throw e;
    markRemoteHung(`git ${sub} ran past its ${ms / 1000} seconds earlier in this run`);
    throw unreached(`git ${sub} ran past its ${ms / 1000} seconds`);
  }
}

const SHA = /^[0-9a-f]{40}$/;
// Whether this checkout's origin is `repo`, so its branches are the ones a read of `repo` means. The URL
// is read as desk-env reads it (ownerRepoFromUrl), an ssh host alias included.
const originUrl = () => { const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; };
export const originIs = (repo, url = originUrl()) => url != null && ownerRepoFromUrl(url)?.toLowerCase() === String(repo).toLowerCase();
// The SHA `branch` points at on origin, read with git rather than the REST API, which a driver loop
// would otherwise spend a core call on every time. Null when it cannot be read.
export function lsRemoteTip(branch, run = (args) => execGit('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })) {
  let out;
  try { out = String(run(['ls-remote', 'origin', `refs/heads/${branch}`])); } catch { return null; }
  for (const line of out.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (ref === `refs/heads/${branch}` && SHA.test(sha ?? '')) return { sha };
  }
  return null;
}
