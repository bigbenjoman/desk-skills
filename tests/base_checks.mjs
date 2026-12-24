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
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `step` is the check's name in tests.yml, which .github/desk-ci.yml's no-rerun-steps lists too.
export const BASE_CHECKS = [
  { name: 'prose-baseline', step: 'The prose baseline does not grow', script: 'tests/prose_baseline_guard.mjs',
    fix: 'Fix each reference, or keep it with a prose-ok opt-out and its reason, rather than adding it to the baseline.' },
  { name: 'line-counts', step: 'The script line counts do not rise', script: 'tests/script_line_counts.mjs',
    fix: 'Move the new code into a module under desk/bin/pass/ or beside the script, or take as many lines out of the script; never raise its count in tests/fixtures/script_line_counts.json.' },
  { name: 'dead-baseline', step: 'The dead-code baseline does not grow', script: 'tests/dead_code_guard.mjs',
    fix: 'Delete the module or export, or give it a consumer outside the suites, rather than adding it to the baseline.' },
  { name: 'promises', step: 'Every promise has its flow registry row', script: 'tests/promises_guard.mjs',
    fix: 'Add a row to FLOWS in desk/bin/promises.mjs for each new promise, and remove or repoint the row of each one the docs no longer make.' },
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
async function must(cwd, args, env) {
  const r = await run('git', args, { cwd, env });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || `exit ${r.status}`}`);
  return r.stdout.trim();
}

// The base of the branch's open pull request: { base, pr }, {} with none open, or null where gh could not say.
async function openPr(root, branch) {
  const r = await run('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,baseRefName', '--limit', '1'], { cwd: root, timeout: 30_000 });
  try {
    if (r.status !== 0) return null;
    const [pr] = JSON.parse(r.stdout);
    return pr ? { base: pr.baseRefName, pr: pr.number } : {};
  } catch { return null; }
}

// The base of the live batch whose queue holds a ticket on `branch`, or null.
async function batchBaseOf(branch) {
  if (process.env.DESK_DEFAULT_BRANCH) return process.env.DESK_DEFAULT_BRANCH;
  const { repoQueueFiles } = await import('../desk/bin/desk-env.mjs');
  for (const file of repoQueueFiles({ archived: false })) {
    let q = null;
    try { q = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    if (q?.base && Object.values(q.tickets ?? {}).some((t) => t?.branch === branch)) return String(q.base).trim();
  }
  return null;
}

// -> { base, why, note? }: the branch the checks compare with, how it was picked, and what could not be read.
async function pushBase(root, branch) {
  const pr = branch ? await openPr(root, branch) : {};
  if (pr?.base) return { base: pr.base, why: `the base of PR #${pr.pr}` };
  const note = pr ? null : 'gh could not say whether the branch has an open pull request';
  const batch = branch ? await batchBaseOf(branch) : null;
  if (batch) return { base: batch, why: 'the base desk recorded for its batch', note };
  const head = await ask(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  return { base: head?.replace(/^origin\//, '') ?? 'main', why: "origin's default branch", note };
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

// Runs each check: { said, results: [{ name, problems, fix }] }, `said` naming the base used. With no base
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
    mkdirSync(at);
    const index = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    await must(root, ['read-tree', tree], index);
    await must(root, ['checkout-index', '-a', `--prefix=${at}/`], index);
    const env = { ...process.env, GIT_DIR: await must(root, ['rev-parse', '--absolute-git-dir']), GIT_WORK_TREE: at, GITHUB_ACTIONS: '' };
    const results = await Promise.all(BASE_CHECKS.map(async ({ name, script, fix }) => {
      const r = await run(process.execPath, [join(at, script), '--base', ref], { cwd: at, env });
      // Each guard prints a line when it passes, so one that prints nothing did not run.
      if (r.status === 0) return { name, fix, problems: r.stdout.trim() ? [] : [`${script} printed nothing, so it did not run`] };
      const lines = `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.trim() && !l.startsWith('warning: '));
      return { name, fix, problems: lines.length ? lines : [`${script} exited ${r.status}`] };
    }));
    return { said: `base checks: compared with ${base} (${why})${notes.map((n) => `; ${n}`).join('')}`, results };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
