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
import { execGit } from './remote-git.mjs';
import { refusalLine } from './push-retry.mjs';
import { globToRegExp } from './gate.mjs';
import { commandPrefix, parseCommandItem, runBin } from './desk-env.mjs';

// Each command's run is bounded, the wait for its lock included.
export const SWEEP_TIMEOUT_MS = 30 * 60 * 1000;

const git = (cwd, args) => {
  try { return { ok: true, out: execGit('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
  catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message }; }
};
const firstLine = (s) => String(s).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
const lines = (s) => String(s).split('\n').map((l) => l.trim()).filter(Boolean);
const tail = (s) => String(s).trim().split('\n').slice(-20).join('\n');

// A command item run in `path` under `lock`, as runItem runs one. -> { code, out, stopped }
export const runCommand = ({ bin = runBin(), prefix = commandPrefix(), timeout = SWEEP_TIMEOUT_MS } = {}) => ({ path, item, lock }) => {
  const { dir, cmd } = parseCommandItem(item);
  return runItem({ bin, root: path, dir, cmd, lock, prefix, timeout });
};

// Rebuilds sweep PR branch <branch>, whose head is <head>, on origin's <base>, in the worktree at <path>.
// `scope` is the sweep's triage scope (files or globs); the files the PR already changes are in it too.
// `run({ path, item, lock })` runs a command item (runCommand).
//   -> { ok: true, pushed: <sha> | null, base_sha, changed: [files the command changed] }   (null: nothing to push)
//    | { ok: false, reason: 'command' | 'check', item, output }   the command or its check failed
//    | { ok: false, reason: 'scope', files }                    the command changed files outside its scope
//    | { ok: false, reason: 'error' | 'push', why }             it could not be tried, or the push was refused
export function rebuildSweep({ path, base, branch, head, command, check, scope = [], run = runCommand() }) {
  const fail = (why) => ({ ok: false, reason: 'error', why });
  const at = git(path, ['rev-parse', 'HEAD']);
  if (!at.ok) return fail(`its worktree ${path} could not be read: ${firstLine(at.out)}`);
  if (at.out !== head) return fail(`its worktree is at ${at.out.slice(0, 9)}, not the PR's head ${String(head).slice(0, 9)}`);
  const on = git(path, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (!on.ok || on.out !== branch) return fail(`its worktree is on ${on.ok ? on.out : 'no branch'}, not ${branch}`);
  const st = git(path, ['status', '--porcelain']);
  if (!st.ok || st.out) return fail(`its worktree has changes of its own${st.ok ? `: ${lines(st.out).slice(0, 5).join(', ')}` : ''}`);
  const f = git(path, ['fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (!f.ok) return fail(`could not fetch ${base} from origin: ${firstLine(f.out)}`);
  const baseSha = git(path, ['rev-parse', `origin/${base}`]).out;
  const mb = git(path, ['merge-base', head, `origin/${base}`]);
  if (!mb.ok) return fail(`${branch} has no merge base with ${base}`);
  const own = new Set(lines(git(path, ['diff', '--name-only', mb.out, head]).out));
  const globs = scope.filter((s) => typeof s === 'string' && s.trim()).map(globToRegExp);
  const inScope = (file) => own.has(file) || globs.some((re) => re.test(file));

  // Whatever went wrong, the worktree goes back to the PR's head, holding nothing origin lacks.
  const back = () => {
    git(path, ['merge', '--abort']);
    git(path, ['reset', '-q', '--hard', head]);
    git(path, ['clean', '-fdq']);
  };
  // Every file both sides changed is taken whole from the base, not hunk by hunk: -X theirs alone keeps
  // the PR's side of a hunk that does not conflict, so a line the base removed could come back. The
  // command, run again, makes the sweep's change to the base's version. A file only the PR changed stays.
  const baseChanged = new Set(lines(git(path, ['diff', '--name-only', mb.out, `origin/${base}`]).out));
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

  const ran = run({ path, item: command, lock: 'nolock' });
  if (ran.code !== 0 || ran.stopped) { back(); return { ok: false, reason: 'command', item: command, output: ran.stopped ? 'it did not finish' : tail(ran.out) || `it exited ${ran.code}` }; }
  git(path, ['add', '-A']);
  const changed = lines(git(path, ['diff', '--cached', '--name-only', 'HEAD']).out);
  const outside = changed.filter((file) => !inScope(file));
  if (outside.length) { back(); return { ok: false, reason: 'scope', files: outside }; }
  if (changed.length) {
    const c = git(path, ['commit', '-q', '-m', `Run the sweep command again on ${base}`]);
    if (!c.ok) { back(); return fail(`committing the sweep's result failed: ${firstLine(c.out)}`); }
  }

  const checked = run({ path, item: check, lock: 'test' });
  // What the check wrote goes: only the commits are pushed, and the worktree is left clean.
  git(path, ['reset', '-q', '--hard', 'HEAD']);
  git(path, ['clean', '-fdq']);
  if (checked.code !== 0 || checked.stopped) { back(); return { ok: false, reason: 'check', item: check, output: checked.stopped ? 'it did not finish' : tail(checked.out) || `it exited ${checked.code}` }; }

  const now = git(path, ['rev-parse', 'HEAD']).out;
  if (now === head) return { ok: true, pushed: null, base_sha: baseSha, changed };
  const p = git(path, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
  if (!p.ok) { back(); return { ok: false, reason: 'push', why: `the push to ${branch} was refused: ${refusalLine(p.out)}` }; }
  return { ok: true, pushed: now, base_sha: baseSha, changed };
}
