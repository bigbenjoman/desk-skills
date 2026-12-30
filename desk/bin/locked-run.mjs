// What with-lock.sh does to the command it runs under the test lock: it bounds the command's workers,
// runs it as a child so its run record (test-runs.mjs) is kept as running and then closed with its exit
// status, and on WSL it measures the guest's memory while the command runs.
//
//   node locked-run.mjs bound <lock> -- <command...>   # the command's words, NUL-separated, with
//                                                      # run-bounds.mjs's bound added where it needs one
//   node locked-run.mjs run <lock> [--peak] -- <command...>
//                                                      # runs the command as a child, keeps its run
//                                                      # record, and with --peak logs its guest memory
//                                                      # peak in the lease log
//
// Jest's bound is the test cap (config §3b, else the machine profile's test-cap), turbo's the
// profile's turbo-concurrency, 1 on WSL where that row is unset; each says so on stderr when added.
// A --maxWorkers given to a turbo run is taken out, as turbo refuses it, and passed on to its tasks.
// A test run whose Jest cannot be given the flag runs with JEST_WORKER_CAP set, and says so, and says
// why the variable will not reach Jest where turbo's strict env mode or the Jest config stops it
// (jest-cap-reach.mjs).
//
// The run's peak is the guest's used memory (MemTotal - MemAvailable, the reading `desk-env mem`
// calls avail), sampled every second, logged once the command exits as a `release` line in the lease
// log with the ticket (the worker's DESK_EXIT_KEY) and the step (test, tsc or lint) it ran. A test
// run also logs the most Jest workers its process tree held at one sample, with the test cap.
import { spawn } from 'node:child_process';
import { cutText } from './cut-text.mjs';
import { readdirSync, readFileSync, readlinkSync, unlinkSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { bound } from './run-bounds.mjs';
import { CONFIG_READ, capReach, reachText } from './jest-cap-reach.mjs';

const GIB = 2 ** 30;
const whole = (v) => (/^\d+$/.test(String(v ?? '').trim()) && Number(v) >= 1 ? Number(v) : null);

// Whether this computer runs WSL: config §2 "Running on WSL?" where a config reads, else its kernel.
function onWsl(E) {
  try { return E.isWSL(); } catch { /* no config here */ }
  try { return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8')); } catch { return false; }
}
// -> { jest, turbo }, each a whole number or null.
export async function limits() {
  const E = await import('./desk-env.mjs');
  let cap = null;
  try { cap = whole(E.configValue('test-cap')); } catch { /* no config here */ }
  cap ??= whole(E.machineValue('test-cap'));
  return { jest: cap, turbo: whole(E.machineValue('turbo-concurrency')) ?? (onWsl(E) ? 1 : null) };
}

// The guest's used memory now in GiB, or null where /proc/meminfo does not read.
export function usedGiB(text = null) {
  try {
    const m = Object.fromEntries((text ?? readFileSync('/proc/meminfo', 'utf8')).split('\n').map((l) => /^(\w+):\s+(\d+)/.exec(l)).filter(Boolean).map((x) => [x[1], Number(x[2]) * 1024]));
    return m.MemTotal && m.MemAvailable != null ? (m.MemTotal - m.MemAvailable) / GIB : null;
  } catch { return null; }
}
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

// Every process now as { pid, ppid, cmd }, from /proc; [] where it does not read.
export function readProcs() {
  let names;
  try { names = readdirSync('/proc').filter((n) => /^\d+$/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      out.push({ pid: Number(n), ppid, cmd: readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0/g, ' ') });
    } catch { /* exited while read */ }
  }
  return out;
}

// How many Jest workers (jest-worker's processChild.js) run under `root`, from readProcs' list.
export function jestWorkers(procs, root) {
  const kids = new Map();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  let n = 0;
  const todo = [...(kids.get(root) ?? [])];
  const seen = new Set();
  while (todo.length) {
    const p = todo.pop();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    if (/jest-worker[\\/].*processChild\.js/.test(p.cmd)) n++;
    todo.push(...(kids.get(p.pid) ?? []));
  }
  return n;
}
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

// The run's record (test-runs.mjs), as running and then closed, for wrapper DESK_RUN_RECORD (this
// process where it is unset), in the pool DESK_RUN_POOL names where with-lock.sh ran it outside its
// class's slots: a record that cannot be written never holds the run up.
async function runRecord(lock, ws) {
  const wrapper = Number(process.env.DESK_RUN_RECORD) || process.pid;
  const pool = process.env.DESK_RUN_POOL || null;
  // A run its command starts under the lock again has a record of its own.
  delete process.env.DESK_RUN_RECORD;
  delete process.env.DESK_RUN_POOL;
  try {
    const TR = await import('./test-runs.mjs');
    let cls = lock;
    try { if (lock === 'tsc' && (await import('./slot-lease.mjs')).isLint(ws)) cls = 'lint'; } catch { /* a typecheck, as far as it reads */ }
    if (!TR.RECORDED.includes(cls)) return null;
    const E = await import('./desk-env.mjs');
    let start = null;
    try { start = (await import('./leases.mjs')).ledgerStarts([process.pid], E.psRows).get(process.pid) ?? null; } catch { /* unread */ }
    const ticket = process.env.DESK_EXIT_KEY || null;
    TR.running({ wrapper, pid: process.pid, start, cls, pool, ticket, worktree: process.cwd(), cmd: ws.join(' '), ms: TR.runMs(E.configValue) });
    // What a worker's suite run tests is read beside its command, which does not wait for it.
    const { SUITE_CLASSES, startedRunOf } = await import('./test-skips.mjs');
    const run = ticket && SUITE_CLASSES.includes(cls) ? startedRunOf(ws.join(' ')) : null;
    return async (code, secs) => { try { TR.closed({ wrapper, code, secs, run: await run }); } catch { /* the record is a measurement */ } };
  } catch { return null; }
}

// with-lock.sh's /tmp/desk-<pid> TMPDIR link goes when the run ends; a later run sweeps the folder it names.
function dropShortTmp(wrapper) {
  const link = `/tmp/desk-${wrapper}`;
  const cache = process.env.DESK_CACHE_DIR;
  if (process.env.TMPDIR !== link || !cache) return;
  try { if (readlinkSync(link) === `${cache}/runs/${wrapper}`) unlinkSync(link); } catch { /* gone already */ }
}

// Runs `ws` as a child with this process's stdio and the lock's descriptor (fd 9, where flock holds
// it), so the child keeps the lock if this process is killed, passing signals on, and records it as
// running and then closed (runRecord). With `peak` it also samples the guest's used memory until it
// exits, then logs the peak. -> the exit code to leave with.
async function runMeasured(lock, ws, peak) {
  // with-lock.sh says when it holds fd 9 (DESK_RUN_FD9=1). An fstat here cannot tell: node opens
  // descriptors of its own at start (kqueue and pipes on macOS), so fd 9 can be node's, and passing
  // that on makes spawn fail with EBADF before the command runs.
  const fd9 = process.env.DESK_RUN_FD9 === '1';
  delete process.env.DESK_RUN_FD9;
  const wrapper = Number(process.env.DESK_RUN_RECORD) || process.pid;
  const stdio = ['inherit', 'inherit', 'inherit', ...(fd9 ? [null, null, null, null, null, null, 9] : [])];
  const every = whole(process.env.DESK_PEAK_SAMPLE_MS) ?? 1000;
  const t0 = Date.now();
  const start = peak ? usedGiB() : null;
  let top = start;
  let workers = null;
  let child = null;
  const sample = () => {
    const u = usedGiB();
    if (u != null && (top == null || u > top)) top = u;
    if (lock === 'test' && child?.pid) workers = Math.max(workers ?? 0, jestWorkers(readProcs(), child.pid));
  };
  // Where /proc/meminfo does not read (macOS), the run is left unmeasured and says so.
  if (peak && start == null) console.error('with-lock.sh: this run\'s memory peak is not measured: /proc/meminfo does not read here');
  const timer = start == null ? null : setInterval(sample, every);
  const close = await runRecord(lock, ws);
  child = spawn(ws[0], ws.slice(1), { stdio });
  for (const sig of Object.keys(SIGNALS).filter((s) => s !== 'SIGKILL')) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
  const code = await new Promise((res) => {
    child.on('error', (e) => { console.error(`with-lock.sh: ${ws[0]}: ${e.message}`); res(127); });
    child.on('exit', (c, s) => res(c ?? 128 + (SIGNALS[s] ?? 0)));
  });
  if (timer) clearInterval(timer);
  child = null;
  dropShortTmp(wrapper);
  await close?.(code, Math.round((Date.now() - t0) / 1000));
  if (!peak) return code;
  if (timer) sample();
  const jest = lock === 'test' && workers ? { jest_workers: workers, jest_cap: (await limits().catch(() => ({}))).jest ?? null } : {};
  let step = lock;
  try { if (lock === 'tsc' && (await import('./slot-lease.mjs')).isLint(ws)) step = 'lint'; } catch { /* a typecheck, as far as it reads */ }
  const { logEvent } = await import('./leases.mjs');
  logEvent({ event: 'release', kind: 'slot', key: step, class: lock, step, ticket: process.env.DESK_EXIT_KEY || null,
    worktree: process.cwd(), cmd: cutText(ws.join(' '), 160), secs: Math.round((Date.now() - t0) / 1000), code,
    start_gb: round1(start), peak_rss_gb: round1(top), ...jest });
  return code;
}

// The test runners bound's `added` names, as its note calls them.
const RUNNERS = { jest: 'Jest', vitest: 'Vitest', both: 'Jest and Vitest' };
// The command to run under `lock`, its caps added, one NUL-ended word each. -> exit code
async function printBound(lock, ws) {
  const r = bound(ws, await limits());
  if (r.dropped) {
    const passed = (r.env && lock === 'test') || r.added.some((x) => x.tool !== 'turbo');
    console.error(`with-lock.sh: took out ${r.dropped}, which turbo refuses${passed ? '' : '; no cap could be passed to its tasks, so only its --concurrency and the repo\'s own test config limit them'}`);
  }
  for (const x of r.added) {
    console.error(`with-lock.sh: added ${x.via === 'turbo' ? `-- ${x.flag}` : x.flag} to bound ${x.tool === 'turbo' ? 'turbo run, the machine profile\'s turbo-concurrency' : `${RUNNERS[x.tool]}${x.via === 'turbo' ? ' under turbo run' : ''}, the test cap`}`);
  }
  // Only a test run asks Jest to read its cap from the environment, and never over one already set.
  let out = r.words;
  if (r.env && lock === 'test' && !process.env.JEST_WORKER_CAP) {
    out = ['env', `JEST_WORKER_CAP=${r.env.JEST_WORKER_CAP}`, ...out];
    const drops = capReach(r.words, { cap: r.env.JEST_WORKER_CAP });
    console.error(`with-lock.sh: set JEST_WORKER_CAP=${r.env.JEST_WORKER_CAP}, the test cap, as ${r.why}; ${drops.length
      ? `JEST_WORKER_CAP will not reach Jest: ${reachText(drops)}` : `a Jest config reads it as ${CONFIG_READ} or sets maxWorkers at or under it`}`);
  }
  process.stdout.write(out.map((w) => `${w}\0`).join(''));
  return 0;
}

// What each subcommand runs, given its lock and its command's words. -> exit code
export const SUBCOMMANDS = { bound: printBound, run: runMeasured };

async function cli(argv) {
  const [sub, lock, ...more] = argv;
  const peak = sub === 'run' && more[0] === '--peak';
  const [sep, ...ws] = peak ? more.slice(1) : more;
  if (!Object.hasOwn(SUBCOMMANDS, sub) || !lock || sep !== '--' || !ws.length) {
    console.error('usage: locked-run.mjs bound <lock> -- <command...> | run <lock> [--peak] -- <command...>'); return 2;
  }
  return SUBCOMMANDS[sub](lock, ws, peak);
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = await cli(process.argv.slice(2));
