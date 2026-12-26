#!/usr/bin/env node
// Wait on one background run (a suite, a typecheck, a lint) in a single blocking call, in place of a
// worker polling ps, tail and TaskStop turn after turn. The Bash tool moves any call over its timeout
// to the background; this is the call the worker makes next, with the Bash tool's timeout at 600000.
//
//   desk-wait.mjs <task output file | pid> [--max <seconds>]
//
// The run is named by the output file the Bash tool printed ("Output is being written to: <file>",
// a `tasks/<id>.output`), resolved to the processes holding it open (lsof, else /proc, as
// hooks/desk-worker-stop.py reads it), or by a pid. Either must belong to this session: a descendant of
// the nearest Claude Code session above this script (leases.mjs claudeAncestor), else of its parent. It is the same run while those
// processes are: a pid counts only while its start time is the one it had when the wait began. The
// holders are read once and then followed through the process table each poll; lsof runs again only
// while none is found yet (for up to START_GRACE_MS before a file nobody holds reads as done), every
// RECHECK_MS, or at once when none of them is left, since lsof scans every process's open files and
// many waits at once would make it a real share of the machine's load. It
// blocks up to --max seconds (540, at most 570) and prints one of
//
//   done <rc>                 the run has ended; then the output's last 30 lines. <rc> is `?`: a run
//                             that is not this script's child leaves it no exit status, so read it in
//                             the task's completion notice or the tail
//   started <pid>             the command is running (it holds its lock slot, or takes none); call again
//   waiting (<holder>) <min>  with-lock.sh has not started it for <min> minutes; call again
//
// At 20 minutes waiting on the test or light lock it stops the queued run itself, its with-lock.sh and
// that wrapper's flock, sleep or lease child and nothing else, and prints after the waiting line the
// line the worker records:
//
//   not run locally: test lock busy (<holder>); CI's required tests cover it
//
// The stop is a SIGTERM, on which with-lock.sh leaves the queue (left_wait); what is still there
// STOP_FOLLOW_MS later is killed, as lock-caller-watch.mjs ends a run, so a stopped run never lingers.
// A run queued on the browser lock is never stopped: CI does not cover a screenshot. Nor is a base
// sync's or red-main repair's, with the lock-priority-repair lever on (lock-priority.mjs): it waits.
// It never detaches or re-parents anything: the run stays a child of the worker's session, so the
// session ending kills it as before and no lock slot outlives the worker.
// Exits 0 with one of those, 2 on a usage error or a run it cannot read.
import { existsSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lockDir, machineValue, psRows } from './desk-env.mjs';
import { waitsForever } from './lock-priority.mjs';
import { etimeSeconds, holdersNow, holdersText, wrapperOf } from './suite-wait.mjs';
import { claudeAncestor } from './leases.mjs';

export const MAX_DEFAULT = 540;
export const MAX_CEILING = 570;
export const SKIP_AFTER = 20 * 60;
export const TAIL_LINES = 30;
// How often lsof re-reads the output file's holders while those it found are still running.
export const RECHECK_MS = 30_000;
// How long a file nobody holds yet is looked at again before it reads as a run that has ended.
export const START_GRACE_MS = 5_000;
export const recordLine = (holder) => `not run locally: test lock busy (${holder}); CI's required tests cover it`;

// with-lock.sh itself, on a lock a run may be skipped on, and on the browser lock, which it never is.
const WRAPPER = wrapperOf('test|tsc|light');
const BROWSER = wrapperOf('browser');
const LIGHT = wrapperOf('light');
// What with-lock.sh runs while it waits for a slot, besides itself: the lock, the pause between rounds,
// the lease broker and config reads, the file and git steps it takes on the way, the process reads that
// name the lock's holders, the load and memory reading its wait's log lines carry, headroom
// admission's watcher and the judges it runs, and the caller watch, which starts as the run starts to wait.
const HELPER = /^(?:\S*\/)?(?:flock|sleep|cat|mkdir|find|mv|rm|git|dirname|pwd|lsof|ps|sysctl)(?:\s|$)/;
// Matched by the script's whole file name, so a suite such as tests/test_admission.mjs is not one.
const NODE_HELPER = /^(?:\S*\/)?node\s+(?:\S*\/)?(?:slot-lease|desk-env(?:-cli)?|admission|lock-caller-watch)\.mjs(?:\s|$)/;
// The node calls with-lock.sh makes on the way to its slot: the lease client, its config reads, the
// admission watcher, and the Jest and turbo bound it reads before taking the lock (locked-run.mjs bound,
// whose command line names the command; locked-run.mjs run is the command, measured).
const WAIT_CLIENT = /^(?:\S*\/)?node\s+(?:\S*\/)?(?:slot-lease\.mjs|admission\.mjs|desk-env(?:-cli)?\.mjs\s+(?:get|machine)|locked-run\.mjs\s+bound)(?:\s|$)/;
// What a waiting with-lock.sh blocks on: the lock, the pause between rounds, the lease broker's take.
const BLOCKING = /^(?:\S*\/)?(?:flock|sleep)(?:\s|$)|^(?:\S*\/)?node\s+(?:\S*\/)?slot-lease\.mjs\s+take(?:\s|$)/;
// A process ps can name but give no command line for, as it starts or exits, often on a loaded machine:
// `(node)` on macOS, `[node]` on Linux.
const UNNAMED = /^(?:\([^()]*\)|\[[^[\]]*\])$/;
// How long a stopped queued run is followed until its wrappers have exited, and how often it is read.
export const STOP_FOLLOW_MS = 10_000;
const STOP_POLL_MS = 250;
// A Bash tool background task's output file.
const TASK_OUTPUT = /\/tasks\/[^/]+\.output$/;

// Whether a process is part of a wait for the lock rather than the command it runs: with-lock.sh, the
// shell the Bash tool started it from (whose command line names it), or one of its helpers.
export const isWaiter = (args) => /with-lock\.sh/.test(args) || HELPER.test(args) || NODE_HELPER.test(args);

// The pids and every descendant of them, in `procs` ([{pid, ppid}]).
export function treeOf(pids, procs) {
  const out = new Set(pids);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of procs) if (!out.has(p.pid) && out.has(p.ppid)) { out.add(p.pid); grew = true; }
  }
  return out;
}

// Where the run stands, from its processes ([{pid, ppid, etime, args}]): 'done' with none left;
// 'waiting' while a with-lock.sh wrapper and its helpers are all there is, timed from the oldest
// wrapper, with the wrappers to stop and whether it waits on the light or the browser lock; else
// 'started' with the topmost process that is not a waiter (the command), or the topmost of all where
// only the shell is left between steps. Beside a wrapper, an unnamed process does not show the command
// has started; the wait it leaves is marked `unnamed`, since it may be the command starting.
export function standing(run) {
  if (!run.length) return { state: 'done' };
  const top = (ps) => ps.find((p) => !ps.some((q) => q.pid === p.ppid)) ?? ps[0];
  // Whatever those calls run (a git shim, the load reading, a process read) is part of the wait too:
  // the command is never their child. Not any other desk-env-cli.mjs call's: `desk-env workspace-test` runs
  // the suite.
  const helped = treeOf(run.filter((p) => WAIT_CLIENT.test(p.args)).map((p) => p.pid), run);
  const others = run.filter((p) => !isWaiter(p.args) && !helped.has(p.pid));
  const wrappers = run.filter((p) => WRAPPER.test(p.args) || BROWSER.test(p.args));
  const cmd = wrappers.length ? others.filter((p) => !UNNAMED.test(p.args)) : others;
  if (cmd.length) return { state: 'started', pid: top(cmd).pid };
  if (!wrappers.length) return { state: 'started', pid: top(run).pid };
  const seconds = Math.max(0, ...wrappers.map((p) => etimeSeconds(p.etime) ?? 0));
  return { state: 'waiting', seconds, wrappers: wrappers.map((p) => p.pid), light: wrappers.some((p) => LIGHT.test(p.args)), browser: wrappers.some((p) => BROWSER.test(p.args)), ...(others.length ? { unnamed: true } : {}) };
}

// The pids holding a file open: lsof, else /proc. Null when neither can be read.
export function fileHolders(path) {
  const r = spawnSync('lsof', ['-w', '-t', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (!r.error) {
    const pids = (r.stdout ?? '').split(/\s+/).filter((p) => /^\d+$/.test(p)).map(Number);
    // lsof exits 1 both for "no process" and for an error; an error writes to stderr.
    if (pids.length || (r.status === 1 && !`${r.stderr ?? ''}`.trim())) return pids;
  }
  try {
    const target = realpathSync(path);
    return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => {
      try { return readdirSync(`/proc/${d}/fd`).some((fd) => { try { return realpathSync(readlinkSync(`/proc/${d}/fd/${fd}`)) === target; } catch { return false; } }); } catch { return false; }
    }).map(Number);
  } catch { return null; }
}

// This script and its ancestors (the shell the Bash tool started, the session), nearest first.
function ancestors(procs) {
  const out = [];
  for (let pid = process.pid; pid && !out.includes(pid);) {
    out.push(pid);
    pid = procs.find((p) => p.pid === pid)?.ppid;
  }
  return out;
}

// The session's processes: the nearest Claude Code session above this script and all below it, else
// its parent's.
function sessionTree(procs, chain) {
  const root = claudeAncestor(procs, process.pid) ?? chain[1];
  return root ? treeOf([root], procs) : new Set();
}

const startOf = (p, now) => now - (etimeSeconds(p.etime) ?? 0) * 1000;
// Whether ps row p is still the process that started at `start` (ms), not a reused pid: etime is whole
// seconds, so starts within 2 s are the same.
const sameStart = (p, start, now) => Math.abs(startOf(p, now) - start) <= 2000;

// Who holds the lock the run waits on, as with-lock.sh names them.
function holderNow(w) {
  if (w.browser) return 'browser lock';
  try {
    const runs = holdersNow(lockDir(), w.light ? 'light' : 'test');
    return runs.length ? holdersText(runs) : 'holder unknown';
  } catch { return 'holder unknown'; }
}

function tail(file, n = TAIL_LINES) {
  try { return readFileSync(file, 'utf8').replace(/\n$/, '').split('\n').slice(-n).join('\n'); } catch { return ''; }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The live processes, a zombie (state Z) left out: it has exited and only waits to be reaped.
const liveRows = () => psRows('pid=,ppid=,stat=,etime=,args=').filter((p) => !/^Z/.test(p.stat));

// Follows the queued run just stopped until its wrappers ([{pid, start}]) have exited, for up to
// STOP_FOLLOW_MS. with-lock.sh waits on its lock as a child it `wait`s on, and a TERM that reaches it as
// that child starts, before bash's `wait` does, is held until the wait ends: when the lock frees, which
// may be long after. So while a wrapper is still there, what it blocks on (a flock started after the
// stop's read, or spared by it) is stopped too, which ends the wait and lets the wrapper's trap leave
// the queue. The wrappers themselves are signalled once only: a second TERM inside that trap would end
// it before it had left the queue. -> the wrappers still there after `ms`.
function follow(wrappers, ms = STOP_FOLLOW_MS) {
  let left = wrappers;
  for (const until = Date.now() + ms; Date.now() < until;) {
    sleep(STOP_POLL_MS);
    let procs;
    try { procs = liveRows(); } catch { return left; }
    const now = Date.now();
    const same = (w) => procs.find((p) => p.pid === w.pid && sameStart(p, w.start, now));
    // A pid exec'd into the command after all is no longer a wrapper: what runs under it is the command.
    left = wrappers.filter((w) => { const p = same(w); return p && WRAPPER.test(p.args); });
    if (!left.length) return left;
    const pids = left.map((w) => w.pid);
    const tree = treeOf(pids, procs);
    for (const p of procs) if (tree.has(p.pid) && !pids.includes(p.pid) && BLOCKING.test(p.args)) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* gone */ } }
  }
  return left;
}

// Stops a queued run: SIGTERM to `wrappers` and every descendant in `procs`, followed for up to `ms`;
// a wrapper still there then is killed with all below it, as lock-caller-watch.mjs ends a run.
// -> { stopped: the pids signalled first, killed: the pids killed }
export function stopRun(wrappers, procs, ms = STOP_FOLLOW_MS) {
  const stopped = treeOf(wrappers, procs);
  for (const pid of stopped) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  const at = Date.now();
  const left = follow(procs.filter((p) => wrappers.includes(p.pid)).map((p) => ({ pid: p.pid, start: startOf(p, at) })), ms);
  let killed = [];
  if (left.length) {
    try {
      const rows = liveRows(), now = Date.now();
      killed = [...treeOf(left.filter((w) => rows.some((p) => p.pid === w.pid && sameStart(p, w.start, now) && WRAPPER.test(p.args))).map((w) => w.pid), rows)];
    } catch { /* unreadable: nothing is killed blind */ }
  }
  for (const pid of killed) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  return { stopped: [...stopped], killed };
}

export function parseArgs(argv) {
  let target = null, max = MAX_DEFAULT;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--max') {
      max = Number(argv[++i]);
      if (!Number.isInteger(max) || max < 1 || max > MAX_CEILING) return { error: `--max takes whole seconds from 1 to ${MAX_CEILING}, inside the Bash tool's 600 s` };
    } else if (target == null) target = argv[i];
    else return { error: `unexpected argument ${argv[i]}` };
  }
  if (!target) return { error: 'usage: desk-wait.mjs <task output file | pid> [--max <seconds>]' };
  return /^\d+$/.test(target) ? { pid: Number(target), max } : { file: target, max };
}

export function main(argv = process.argv.slice(2), { out = console.log, err = console.error } = {}) {
  const a = parseArgs(argv);
  if (a.error) { err(`desk-wait: ${a.error}`); return 2; }
  if (a.file) {
    let real = null;
    try { real = realpathSync(a.file); } catch { /* missing */ }
    if (!real || !existsSync(real)) { err(`desk-wait: no such output file: ${a.file}`); return 2; }
    if (!TASK_OUTPUT.test(real)) { err(`desk-wait: not a background task's output file (…/tasks/<id>.output): ${a.file}`); return 2; }
    a.file = real;
  }
  const poll = Number(process.env.DESK_WAIT_POLL_MS) || 2000;
  const skipAfter = waitsForever(machineValue) ? Infinity : Number(process.env.DESK_WAIT_SKIP_AFTER) || SKIP_AFTER;
  const deadline = Date.now() + a.max * 1000;
  const recheck = Number(process.env.DESK_WAIT_RECHECK_MS) || RECHECK_MS;
  const begun = Date.now();
  let started = null; // a pid's start (ms), so a reused pid is not the run
  // The output file's holders as lsof (or /proc) last named them, each with its start, and when.
  let held = [], heldAt = 0;
  // The holders now: those still running as the same processes, followed through `procs`; or a fresh
  // read when none is (none found yet, or all gone) or the last is RECHECK_MS old. Null when unreadable.
  const holders = (procs, now) => {
    const live = held.filter((h) => procs.some((p) => p.pid === h.pid && sameStart(p, h.start, now))).map((h) => h.pid);
    if (live.length && now - heldAt < recheck) return live;
    const pids = fileHolders(a.file);
    if (pids == null) return null;
    heldAt = now;
    held = procs.filter((p) => pids.includes(p.pid)).map((p) => ({ pid: p.pid, start: startOf(p, now) }));
    return held.map((h) => h.pid);
  };
  // The run as it stands now, from a fresh read of the process table; null when ps cannot be read.
  const read = () => {
    let procs;
    // A zombie (state Z) has exited and only waits for its parent to reap it: it is not the run.
    try { procs = liveRows(); } catch (e) { err(`desk-wait: ${e.message}`); return null; }
    const now = Date.now();
    let roots;
    if (a.pid != null) {
      const me = procs.find((p) => p.pid === a.pid);
      if (me && started == null) started = startOf(me, now);
      roots = me && sameStart(me, started, now) ? [a.pid] : [];
    } else {
      roots = holders(procs, now);
      if (roots == null) { err('desk-wait: neither lsof nor /proc can say which processes hold the output file'); return null; }
    }
    const chain = ancestors(procs);
    const session = sessionTree(procs, chain);
    const run = treeOf(roots.filter((p) => session.has(p) && !chain.includes(p)), procs);
    if (a.pid != null && roots.length && !session.has(a.pid)) return { foreign: true };
    return { procs, state: standing(procs.filter((p) => run.has(p.pid) && !chain.includes(p.pid))) };
  };
  let last = null, seen = false;
  for (;;) {
    const now = read();
    if (!now) return 2;
    if (now.foreign) { err(`desk-wait: pid ${a.pid} is not a process of this session`); return 2; }
    last = now.state;
    if (last.state === 'done') {
      // A file nobody has held yet may be a run about to open it: look again for a moment first.
      if (a.file && !seen && Date.now() - begun < START_GRACE_MS && Date.now() + poll <= deadline) { sleep(poll); continue; }
      out('done ?');
      if (a.file) { const t = tail(a.file); if (t) out(t); }
      return 0;
    }
    seen = true;
    // An unnamed process may be the command starting: never stop the run on that read, look again.
    if (last.state === 'waiting' && !last.browser && !last.unnamed && last.seconds >= skipAfter) {
      const holder = holderNow(last);
      // The holder lookup takes a moment, in which the lock may have started the run: read it again,
      // and stop it only while it still waits, on the same wrappers.
      const again = read();
      if (!again) return 2;
      const s = again.state;
      if (s.state === 'waiting' && !s.unnamed && s.wrappers.join() === last.wrappers.join()) {
        const { stopped, killed } = stopRun(s.wrappers, again.procs, Number(process.env.DESK_WAIT_STOP_FOLLOW_MS) || STOP_FOLLOW_MS);
        out(`waiting (${holder}) ${Math.floor(s.seconds / 60)}`);
        out(recordLine(holder));
        out(`stopped the queued run (pid ${stopped.join(', ')}): it never started, so nothing it ran is lost`);
        if (killed.length) err(`desk-wait: the queued run had not left the queue on SIGTERM, so it was killed (pid ${killed.join(', ')})`);
        return 0;
      }
      continue;
    }
    if (Date.now() + poll > deadline) break;
    sleep(poll);
  }
  if (last.state === 'started') out(`started ${last.pid}`);
  else out(`waiting (${holderNow(last)}) ${Math.floor(last.seconds / 60)}`);
  return 0;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) process.exit(main());
