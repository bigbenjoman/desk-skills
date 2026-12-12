// A sweep PR rebuilt on its base by the sweep command and check its body records (pass/settle.mjs
// sweepRedo and sweepMarker), rather than sent to a conflict fix worker.
//
// The rebuild runs in the ticket's own worktree, which holds its installed dependencies, at the PR's
// head: the base is merged in with every file both sides changed taken whole from the base's side, the command is run again,
// and its check is run on the result. Only a result whose command changed no file outside the sweep's
// scope, and whose check passed, is pushed, and never with force. Anything else leaves the worktree at
// the PR's head, as it was. Both commands run as every command desk starts does, with no key in their
// environment (baseline.mjs runItem, with-lock.sh DESK_NO_KEYS).
import { runItem } from './baseline.mjs';
import { execGit, PUSH_GIT_MS } from './remote-git.mjs';
import { refusalLine } from './push-retry.mjs';
import { outOfScope } from './scope-report.mjs';
import { commandPrefix, parseCommandItem, runBin } from './desk-env.mjs';

// Each command's run is bounded, the wait for its lock included, and never past the pass's deadline.
export const SWEEP_TIMEOUT_MS = 30 * 60 * 1000;
// Under this much time left before the deadline, no command is started: the rebuild waits for a pass
// with time for it.
export const SWEEP_MIN_LEFT_MS = 2 * 60 * 1000;

const git = (cwd, args) => {
  try { return { ok: true, out: execGit('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
  catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message }; }
};
const firstLine = (s) => String(s).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
const lines = (s) => String(s).split('\n').map((l) => l.trim()).filter(Boolean);
const tail = (s) => String(s).trim().split('\n').slice(-20).join('\n');

// A command item run in `path` under `lock`, as runItem runs one, within `timeout` ms where given.
//   -> { code, out, stopped }
export const runCommand = ({ bin = runBin(), prefix = commandPrefix(), timeout = SWEEP_TIMEOUT_MS } = {}) => ({ path, item, lock, timeout: within = timeout }) => {
  const { dir, cmd } = parseCommandItem(item);
  return runItem({ bin, root: path, dir, cmd, lock, prefix, timeout: within });
};

// Rebuilds sweep PR branch <branch>, whose head is <head>, on origin's <base>, in the worktree at <path>.
// `scope` is the sweep's triage scope (files, or directories ending in `/`; test files are always in
// it, as scope-report.mjs reads one); the files the PR already changes are in it too.
// `run({ path, item, lock, timeout })` runs a command item (runCommand). `deadline` (epoch ms, or null)
// is when the pass is stopped: no command runs past `reserve` ms before it, which the push keeps (its
// pre-push hook included), and `now()` reads the clock.
//   -> { ok: true, pushed: <sha> | null, changed: [files the command changed] }   (null: nothing to push)
//    | { ok: false, reason: 'command' | 'check', item, output }   the command or its check failed
//    | { ok: false, reason: 'scope', files }                    the command changed files outside its scope
//    | { ok: false, reason: 'later', why, cut }                 too little of the pass is left to run it;
//                                                               `cut` { reason: 'command' | 'check', item }
//                                                               where a run was started and stopped, else null
//    | { ok: false, reason: 'error' | 'push', why }             it could not be tried, or the push was refused
export function rebuildSweep({ path, base, branch, head, command, check, scope = [], run = runCommand(), deadline = null, now = Date.now, reserve = PUSH_GIT_MS }) {
  const fail = (why) => ({ ok: false, reason: 'error', why });
  // The time a run may take: its own bound, cut to what is left of the pass (capped), or null where too
  // little is left to start one. Whole milliseconds: spawnSync refuses any other timeout.
  const slot = () => {
    if (deadline == null) return { timeout: SWEEP_TIMEOUT_MS, capped: false };
    const left = Math.floor(deadline - reserve - now());
    if (!(left >= SWEEP_MIN_LEFT_MS)) return null;
    return left < SWEEP_TIMEOUT_MS ? { timeout: left, capped: true } : { timeout: SWEEP_TIMEOUT_MS, capped: false };
  };
  const later = (what, cut = null) => ({ ok: false, reason: 'later', why: `too little of this pass is left to ${what}`, cut });
  if (!slot()) return later('rebuild it');
  const at = git(path, ['rev-parse', 'HEAD']);
  if (!at.ok) return fail(`its worktree ${path} could not be read: ${firstLine(at.out)}`);
  if (at.out !== head) return fail(`its worktree is at ${at.out.slice(0, 9)}, not the PR's head ${String(head).slice(0, 9)}`);
  const on = git(path, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (!on.ok || on.out !== branch) return fail(`its worktree is on ${on.ok ? on.out : 'no branch'}, not ${branch}`);
  const st = git(path, ['status', '--porcelain']);
  if (!st.ok || st.out) return fail(`its worktree has changes of its own${st.ok ? `: ${lines(st.out).slice(0, 5).join(', ')}` : ''}`);
  const f = git(path, ['fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (!f.ok) return fail(`could not fetch ${base} from origin: ${firstLine(f.out)}`);
  const mb = git(path, ['merge-base', head, `origin/${base}`]);
  if (!mb.ok) return fail(`${branch} has no merge base with ${base}`);
  const own = new Set(lines(git(path, ['diff', '--name-only', '--no-renames', mb.out, head]).out));
  const entries = scope.filter((s) => typeof s === 'string' && s.trim());

  // Whatever went wrong, the worktree goes back to the PR's head, holding nothing origin lacks.
  const back = () => {
    git(path, ['merge', '--abort']);
    git(path, ['reset', '-q', '--hard', head]);
    git(path, ['clean', '-fdq']);
  };
  // Every file both sides changed is taken whole from the base, not hunk by hunk: -X theirs alone keeps
  // the PR's side of a hunk that does not conflict, so a line the base removed could come back. The
  // command, run again, makes the sweep's change to the base's version. A file only the PR changed stays.
  const baseChanged = new Set(lines(git(path, ['diff', '--name-only', '--no-renames', mb.out, `origin/${base}`]).out));
  const m = git(path, ['merge', '-q', '--no-ff', '--no-commit', '-X', 'theirs', `origin/${base}`]);
  const merging = git(path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;
  if (!m.ok && !merging) { back(); return fail(`merging ${base} into ${branch} failed: ${firstLine(m.out)}`); }
  if (merging) {
    const unmerged = lines(git(path, ['diff', '--name-only', '--diff-filter=U']).out);
    const take = [...new Set([...unmerged, ...[...own].filter((file) => baseChanged.has(file))])].sort();
    for (const file of take) {
      const onBase = git(path, ['cat-file', '-e', `origin/${base}:${file}`]).ok;
      const r = onBase ? git(path, ['checkout', `origin/${base}`, '--', file]) : git(path, ['rm', '-q', '-f', '--ignore-unmatch', '--', file]);
      if (!r.ok) { back(); return fail(`taking ${base}'s side of ${file} failed: ${firstLine(r.out)}`); }
    }
    const c = git(path, ['commit', '-q', '-m', `Merge ${base} into ${branch}, taking ${base}'s side, to run the sweep again`]);
    if (!c.ok) { back(); return fail(`committing the merge of ${base} failed: ${firstLine(c.out)}`); }
  }

  // What the command changes is read against the merge, so a command that commits is read too.
  const merged = git(path, ['rev-parse', 'HEAD']);
  if (!merged.ok) { back(); return fail(`its worktree could not be read after the merge: ${firstLine(merged.out)}`); }

  // A run stopped short of its own bound by the deadline waits for a later pass, rather than failing
  // (pass/fix-tries.mjs sweepRedoTry fails it on a second cut at the same head). A runner that throws
  // could not run it: the worktree still goes back.
  const runIn = (reason, item, lock, what) => {
    const at = slot();
    if (!at) return { later: later(what) };
    let r;
    try { r = run({ path, item, lock, timeout: at.timeout }); }
    catch (e) { return { error: fail(`\`${item}\` could not be run: ${firstLine(e?.message ?? e)}`) }; }
    return r.stopped && at.capped ? { later: later(what, { reason, item }) } : { r };
  };

  const c1 = runIn('command', command, 'nolock', 'run the sweep command');
  if (c1.later || c1.error) { back(); return c1.later ?? c1.error; }
  const ran = c1.r;
  if (ran.code !== 0 || ran.stopped) { back(); return { ok: false, reason: 'command', item: command, output: ran.stopped ? 'it did not finish' : tail(ran.out) || `it exited ${ran.code}` }; }
  git(path, ['add', '-A']);
  const changed = lines(git(path, ['diff', '--cached', '--name-only', '--no-renames', merged.out]).out);
  const outside = outOfScope(changed.filter((file) => !own.has(file)), entries, []);
  if (outside.length) { back(); return { ok: false, reason: 'scope', files: outside }; }
  if (!git(path, ['diff', '--cached', '--quiet', 'HEAD']).ok) {
    const c = git(path, ['commit', '-q', '-m', `Run the sweep command again on ${base}`]);
    if (!c.ok) { back(); return fail(`committing the sweep's result failed: ${firstLine(c.out)}`); }
  }

  const c2 = runIn('check', check, 'test', 'run its check');
  // What the check wrote goes: only the commits are pushed, and the worktree is left clean.
  git(path, ['reset', '-q', '--hard', 'HEAD']);
  git(path, ['clean', '-fdq']);
  if (c2.later || c2.error) { back(); return c2.later ?? c2.error; }
  const checked = c2.r;
  if (checked.code !== 0 || checked.stopped) { back(); return { ok: false, reason: 'check', item: check, output: checked.stopped ? 'it did not finish' : tail(checked.out) || `it exited ${checked.code}` }; }

  const top = git(path, ['rev-parse', 'HEAD']).out;
  if (top === head) return { ok: true, pushed: null, changed };
  const p = git(path, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  if (!p.ok) { back(); return { ok: false, reason: 'push', why: `the push to ${branch} was refused: ${refusalLine(p.out)}` }; }
  return { ok: true, pushed: top, changed };
}
