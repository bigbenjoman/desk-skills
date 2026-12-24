// The four checks CI's plan job makes of a pull request against its base (.github/workflows/tests.yml),
// run before a push: tests/static_checks.mjs runs them outside CI. Each needs a base to compare with, and
// a branch's first push has no pull request yet, so the base is the first of:
//
//   1. the base of the branch's open pull request
//   2. the base desk recorded for the batch working the branch: DESK_DEFAULT_BRANCH, which a worker
//      inherits, else the `base` of the queue holding a ticket on this branch
//   3. origin's default branch
//
// fetched first, and named in what is printed. As CI does, they read the branch merged into that base, not
// the branch alone, so a base that has moved on is neither blamed on the branch nor missed: git merge-tree
// makes that tree, with uncommitted edits to tracked files in it, and it is written out to a temporary
// directory. A branch in conflict with its base has no such tree, and CI does not run on it either, so it is
// compared with the commit it left the base at instead.
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as E from '../desk/bin/desk-env.mjs';
import { exportTree } from '../desk/bin/host-head-run.mjs';
import { recordedBase } from '../desk/bin/local-gate.mjs';

// `step` is the check's name in tests.yml, which .github/desk-ci.yml's no-rerun-steps lists too. Each
// script's own output says how to fix what it finds.
export const BASE_CHECKS = [
  { name: 'prose-baseline', step: 'The prose baseline does not grow', script: 'tests/prose_baseline_guard.mjs' },
  { name: 'line-counts', step: 'The script line counts do not rise', script: 'tests/script_line_counts.mjs' },
  { name: 'dead-baseline', step: 'The dead-code baseline does not grow', script: 'tests/dead_code_guard.mjs' },
  { name: 'promises', step: 'Every promise has its flow registry row', script: 'tests/promises_guard.mjs' },
];

// -> { status, stdout, stderr }; status null where it could not start, or ran past `timeout`.
const run = (cmd, args, { cwd, env = process.env, timeout } = {}) => new Promise((done) => {
  const child = spawn(cmd, args, { cwd, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  for (const k of ['stdout', 'stderr']) child[k].setEncoding('utf8').on('data', (d) => { out[k] += d; });
  child.on('error', (e) => done({ ...out, status: null, stderr: e.message }));
  child.on('close', (status) => done({ ...out, status }));
});
// git's output, or null where it failed or said nothing.
const ask = async (cwd, ...args) => { const r = await run('git', args, { cwd }); return r.status === 0 ? r.stdout.trim() || null : null; };
async function must(cwd, args) {
  const r = await run('git', args, { cwd });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || `exit ${r.status}`}`);
  return r.stdout.trim();
}

// -> { base, why, note? }: the branch the checks compare with, how it was picked, and what could not be read.
async function pushBase(root, branch) {
  const said = branch ? await recordedBase({ E, branch, gh: (a) => run('gh', a, { cwd: root, timeout: 30_000 }) }) : {};
  if (said.base) return said;
  const head = await ask(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  return { base: head?.replace(/^origin\//, '') ?? 'main', why: "origin's default branch", note: said.note };
}

// The tree the checks read, as a commit or tree id, with the commit they compare it with.
async function mergedTree(root, tip) {
  // `git stash create` makes a commit of the tracked files as they stand, and puts it on no stash list. It
  // says nothing where none differs from HEAD.
  const head = await must(root, ['stash', 'create']) || await must(root, ['rev-parse', 'HEAD']);
  const merged = await run('git', ['merge-tree', '--write-tree', '--no-messages', tip, head], { cwd: root });
  if (merged.status === 0) return { tree: merged.stdout.trim(), ref: tip };
  const left = await must(root, ['merge-base', tip, head]);
  return { tree: head, ref: left, note: `it does not merge cleanly into its base, so it is compared with ${left.slice(0, 9)}, where it left it` };
}

// Runs each check: { said, results: [{ name, problems }] }, `said` naming the base used. With no base
// to compare with, no results, and `said` says so.
export async function baseChecks(root) {
  const branch = await ask(root, 'symbolic-ref', '--short', 'HEAD');
  const { base, why, note } = await pushBase(root, branch);
  const notes = note ? [note] : [];
  if (branch === base) return { said: `base checks: not run, since this is ${base} itself`, results: [] };
  const fetched = await run('git', ['fetch', '-q', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], { cwd: root, timeout: 60_000 });
  const tip = await ask(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`);
  if (!tip) return { said: `base checks: NOT RUN, since origin has no ${base} to compare with (${why}); CI runs them`, results: [] };
  if (fetched.status !== 0) notes.push(`origin/${base} could not be fetched, so it is as last fetched`);
  // The real path: a guard compares its own path with the one it was started by, and runs nothing where a
  // symlink (macOS's /tmp) makes the two differ.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'desk-base-checks-')));
  try {
    const { tree, ref, note: how } = await mergedTree(root, tip);
    if (how) notes.push(how);
    const at = join(dir, 'tree');
    const failed = exportTree(root, tree, at, dir);
    if (failed) throw new Error(failed);
    const env = { ...process.env, GIT_DIR: await must(root, ['rev-parse', '--absolute-git-dir']), GIT_WORK_TREE: at, GITHUB_ACTIONS: '' };
    const results = await Promise.all(BASE_CHECKS.map(async ({ name, script }) => {
      const r = await run(process.execPath, [join(at, script), '--base', ref], { cwd: at, env });
      // Each guard prints a line when it passes, so one that prints nothing did not run.
      if (r.status === 0) return { name, problems: r.stdout.trim() ? [] : [`${script} printed nothing, so it did not run`] };
      const lines = `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.trim() && !l.startsWith('warning: '));
      return { name, problems: lines.length ? lines : [`${script} exited ${r.status}`] };
    }));
    return { said: `base checks: compared with ${base} (${why})${notes.map((n) => `; ${n}`).join('')}`, results };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
