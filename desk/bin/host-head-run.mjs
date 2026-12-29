#!/usr/bin/env node
// What desk's compare-pass, replay and cpu-profile host actions run (host-actions.mjs REGISTRY): a
// worker's PR head, exported from the repo's git objects into the handler's fresh run folder and run
// there under the box-wide test lock, never in the worker's worktree or the person's checkout.
//
//   host-head-run.mjs compare-pass --repo <checkout> --head <sha> --base <ref> --out <dir>
//   host-head-run.mjs replay       ... --suite test_pass_<name>.sh
//   host-head-run.mjs cpu-profile  ... --suite test_<name>.mjs
//       [--lock-wait <seconds>] [--limit-ms <ms>]
//
// compare-pass and replay run the head tree's tests/compare_pass.sh with the merge base of <head> and
// <base> as its base (replay for one pass suite); cpu-profile runs one node test suite of the head tree
// with every node process it starts profiled (--cpu-prof), and summarises where the time went. The run
// holds no key: with-lock.sh clears every one under DESK_NO_KEYS, which the handler sets.
//
// Prints one JSON object: { handler, head, base, suite?, code, verdict, output (its last lines), profile? }.
// Exits 0 once the run gave a result (a comparison that differs is a result), BUSY_EXIT when the lock stayed
// busy for --lock-wait, and 2 when it could not run: the head or base did not export, the suite is not in
// the tree or the run took longer than --limit-ms, counted from when it got the lock.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_FOR_STOPPED, stoppedLine } from './baseline.mjs';
import { BUSY_EXIT, HEAD_LOCK_WAIT_S, HEAD_RUN_LIMIT_MS } from './host-actions.mjs';
import { isMain } from './is-main.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// The file in the run folder that says the run got the lock.
export const GOT_LOCK = 'got-lock';
// How long past its limit a run has to stop before it is killed from outside the lock.
const STOP_GRACE_MS = 2 * 60 * 1000;
const OUTPUT_TAIL = 200 * 1024;
const TOP = 30;
export const SUITE = {
  replay: /^test_pass[A-Za-z0-9_-]*\.sh$/,
  'cpu-profile': /^test_[A-Za-z0-9_-]+\.mjs$/,
};

// The most suite replays a comparison runs at once (compare_pass.sh PASS_CMP_JOBS): the number `set` where
// it is one, else a third of the computer's CPUs and at least 2, as workers are running beside it.
export const compareJobs = (set, cpus = availableParallelism()) => (/^0*[1-9]\d*$/.test(set ?? '') ? set : String(Math.max(2, Math.floor(cpus / 3))));

function fail(why, code = 2) {
  console.error(`host-head-run: ${why}`);
  process.exit(code);
}

function args(argv) {
  const [mode, ...rest] = argv;
  const o = { mode };
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i];
    if (!/^--[a-z-]+$/.test(k) || rest[i + 1] == null) fail(`unknown or empty argument ${k}`);
    o[k.slice(2)] = rest[i + 1];
  }
  return o;
}

const git = (repo, ...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1024 * 1024 });

// Commit `sha` of `repo` as a plain tree in `to` (no .git), through git archive, its tar in `scratch`
// and removed after. -> null, or why it failed. Each step ends at `timeout` ms where one is given.
export function exportTree(repo, sha, to, scratch, timeout) {
  mkdirSync(to, { recursive: true });
  const tar = join(scratch, `${sha}.tar`);
  try {
    const a = spawnSync('git', ['-C', repo, 'archive', '--format=tar', '-o', tar, sha], { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
    if (a.status !== 0) return `git archive of ${sha} failed: ${(a.stderr || a.error?.message || '').trim()}`;
    const x = spawnSync('tar', ['-xf', tar, '-C', to], { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
    if (x.status !== 0) return `unpacking ${sha} failed: ${(x.stderr || x.error?.message || '').trim()}`;
    return null;
  } finally { rmSync(tar, { force: true }); }
}

// The last OUTPUT_TAIL bytes of what a run printed, cut at a line.
export function tail(text) {
  const s = String(text ?? '');
  if (Buffer.byteLength(s) <= OUTPUT_TAIL) return s;
  const cut = Buffer.from(s).subarray(-OUTPUT_TAIL).toString('utf8');
  return `[cut to its last ${OUTPUT_TAIL} bytes]\n${cut.slice(cut.indexOf('\n') + 1)}`;
}

// Where the time went in the .cpuprofile files under `dir`: each function's self time, summed across
// every profiled process, the top `top` first. URLs under `root` are shown relative to it.
export function profileSummary(dir, root, top = TOP) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.cpuprofile')) : [];
  const self = new Map();
  let totalUs = 0;
  for (const f of files) {
    let p;
    try { p = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    totalUs += Math.max(0, (p.endTime ?? 0) - (p.startTime ?? 0));
    const byId = new Map((p.nodes ?? []).map((n) => [n.id, n.callFrame ?? {}]));
    (p.samples ?? []).forEach((id, i) => {
      const cf = byId.get(id) ?? {};
      const url = String(cf.url ?? '').replace(/^file:\/\//, '').replace(`${root}/`, '');
      const key = `${cf.functionName || '(anonymous)'} ${url || '(native)'}${url ? `:${(cf.lineNumber ?? -1) + 1}` : ''}`;
      self.set(key, (self.get(key) ?? 0) + Math.max(0, p.timeDeltas?.[i] ?? 0));
    });
  }
  const functions = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([fn, us]) => ({ fn, self_ms: Math.round(us / 1000) }));
  return { processes: files.length, total_ms: Math.round(totalUs / 1000), functions };
}

// One run of the head: `check` refuses its --suite, `profiled` runs that suite under the CPU profiler and
// the rest compare the head with its base.
function headRun(o, { check, profiled = false }) {
  if (!/^[0-9a-f]{40}$/.test(String(o.head ?? ''))) fail('--head is not a full commit sha');
  if (!o.repo || !o.base || !o.out) fail('--repo, --base and --out are all needed');
  check(o);
  const lockWait = Number(o['lock-wait'] ?? HEAD_LOCK_WAIT_S);
  const limitMs = Number(o['limit-ms'] ?? HEAD_RUN_LIMIT_MS);

  if (git(o.repo, 'rev-parse', '--verify', '-q', `${o.head}^{commit}`).status !== 0) fail(`${o.repo} holds no commit ${o.head}`);
  const headTree = join(o.out, 'head');
  const scratch = join(o.out, 'scratch');
  mkdirSync(scratch, { recursive: true });
  const exported = exportTree(o.repo, o.head, headTree, scratch);
  if (exported) fail(exported);

  // The node running this script is desk's own, so it goes first on the run's PATH: the fixed system
  // path the handler was given may not hold one.
  const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}`, DESK_NO_KEYS: '1', TMPDIR: scratch };
  // Inside the lock the run is timed, and first leaves GOT_LOCK, which tells an exit 75 of its own from the
  // lock's.
  const gotLock = join(o.out, GOT_LOCK);
  rmSync(gotLock, { force: true });
  const lock = [join(HERE, 'with-lock.sh'), 'test', '--timeout', String(lockWait), '--',
    process.execPath, join(HERE, 'run-for.mjs'), String(limitMs), '--', 'sh', '-c', ': > "$0" && exec "$@"', gotLock];
  let cmd;
  let base = null;
  let prof = null;
  if (profiled) {
    if (!existsSync(join(headTree, 'tests', o.suite))) fail(`the head has no tests/${o.suite}`);
    prof = join(o.out, 'profiles');
    // NODE_OPTIONS splits on spaces, so the folder named in it may hold none.
    if (/\s/.test(prof)) fail(`the profile folder ${prof} holds a space, which NODE_OPTIONS cannot carry`);
    mkdirSync(prof, { recursive: true });
    // Set inside the lock, so only the suite and the node processes it starts are profiled.
    cmd = [...lock, 'env', `NODE_OPTIONS=--cpu-prof --cpu-prof-dir=${prof}`, process.execPath, join('tests', o.suite)];
  } else {
    const mb = git(o.repo, 'merge-base', o.head, o.base);
    base = mb.stdout.trim();
    if (mb.status !== 0 || !/^[0-9a-f]{40}$/.test(base)) fail(`no merge base of ${o.head} and ${o.base} in ${o.repo}`);
    const baseTree = join(o.out, 'base');
    const baseExported = exportTree(o.repo, base, baseTree, scratch);
    if (baseExported) fail(baseExported);
    // compare_pass.sh replays the base's suites, so a suite the base lacks is a run that cannot start.
    if (o.suite && !existsSync(join(baseTree, 'tests', o.suite))) fail(`the base ${base} has no tests/${o.suite}`);
    env.PASS_CMP_JOBS = compareJobs(process.env.PASS_CMP_JOBS);
    cmd = [...lock, 'bash', join(headTree, 'tests', 'compare_pass.sh'), ...(o.suite ? ['--suite', o.suite] : []), baseTree, headTree];
  }
  const r = spawnSync('bash', cmd, { cwd: headTree, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: lockWait * 1000 + limitMs + STOP_GRACE_MS, killSignal: 'SIGTERM', stdio: ['ignore', 'pipe', 'pipe'] });
  const output = tail(`${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}`);
  const late = r.status === RUN_FOR_STOPPED && String(r.stderr ?? '').includes(stoppedLine(limitMs));
  // The reason goes last: a failed handler's last line is what the person is shown.
  if (late || r.error?.code === 'ETIMEDOUT') fail(`its last output:\n${output.slice(-2000)}\nhost-head-run: the run did not finish within ${Math.round(limitMs / 1000)}s of getting the test lock`);
  if (r.error) fail(`the run could not start: ${r.error.message}`);
  if (r.status === BUSY_EXIT && !existsSync(gotLock)) fail(`the test lock stayed busy for up to ${lockWait}s, so nothing ran`, BUSY_EXIT);
  const code = r.status;
  const verdict = profiled
    ? (code === 0 ? 'suite passed' : `suite exited ${code ?? r.signal}`)
    : ({ 0: 'same', 1: 'differs', 2: 'not compared' }[code] ?? `compare_pass exited ${code ?? r.signal}`);
  const out = { handler: o.mode, head: o.head, base, ...(o.suite ? { suite: o.suite } : {}), code, verdict, output,
    ...(prof ? { profile: profileSummary(prof, headTree) } : {}) };
  console.log(JSON.stringify(out, null, 2));
}

const wantsSuite = (what) => (o) => { if (!SUITE[o.mode].test(String(o.suite ?? ''))) fail(`--suite ${JSON.stringify(o.suite ?? '')} is not a ${what} suite name`); };
// What each subcommand runs, given its options.
export const SUBCOMMANDS = {
  'compare-pass': (o) => headRun(o, { check: () => { if (o.suite) fail('compare-pass takes no --suite: it runs every pass suite'); } }),
  replay: (o) => headRun(o, { check: wantsSuite('tests/test_pass*.sh') }),
  'cpu-profile': (o) => headRun(o, { check: wantsSuite('tests/test_*.mjs'), profiled: true }),
};
function main() {
  const o = args(process.argv.slice(2));
  if (!Object.hasOwn(SUBCOMMANDS, o.mode)) fail(`no mode ${o.mode}`);
  SUBCOMMANDS[o.mode](o);
}

if (isMain(import.meta.url, process.argv[1])) main();
