// suite: desk-wait (a worker waits on its own suite or the test lock in one blocking call)
// layer: L2
// covers: desk/bin/desk-wait.mjs desk/bin/log-tool-calls.mjs desk/bin/lock-priority.mjs
// Real with-lock.sh runs against a scratch lock dir with one slot and the slot lease off, their output
// written to a file the way the Bash tool writes a background task's. Scratch directories only.
import { closeSync, existsSync, openSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs, standing, recordLine, treeOf, MAX_DEFAULT, RECHECK_MS, START_GRACE_MS } from '../desk/bin/desk-wait.mjs';
import { waitCalls } from '../desk/bin/log-tool-calls.mjs';
import { callerClass, priorityMode, waitsForever } from '../desk/bin/lock-priority.mjs';
import { psRows } from '../desk/bin/desk-env.mjs';
import { waitingDir } from '../desk/bin/slot-lease.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'desk', 'bin');
const S = scratch('desk-wait-');

// ---- arguments ---------------------------------------------------------------------------------
t('a pid is waited on as a pid', parseArgs(['4242']), { pid: 4242, max: MAX_DEFAULT });
t('anything else is the task output file, with --max', parseArgs(['/tmp/x/b1.output', '--max', '30']), { file: '/tmp/x/b1.output', max: 30 });
t('AC1 --max past the Bash tool\'s 600 s is refused', /from 1 to 570/.test(parseArgs(['x', '--max', '600']).error), true);
t('no target is a usage error', /^usage:/.test(parseArgs([]).error), true);

// ---- where a run stands, from its processes -------------------------------------------------------
const shell = { pid: 10, ppid: 1, etime: '05:00', args: "/bin/zsh -c source ~/.zshrc && eval '~/.claude/desk/bin/with-lock.sh test -- bash tests/run.sh'" };
const wrapper = { pid: 11, ppid: 10, etime: '04:59', args: 'bash /Users/x/.claude/desk/bin/with-lock.sh test -- bash tests/run.sh' };
t('no process left is done', standing([]).state, 'done');
t('the shell, with-lock.sh and its pause are a wait, timed from the wrapper',
  standing([shell, wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'sleep 2' }]), { state: 'waiting', seconds: 299, wrappers: [11], light: false, browser: false });
t('a chained step\'s young wrapper under an old shell is timed from the wrapper, not the shell',
  standing([{ ...shell, etime: '25:00' }, { ...wrapper, etime: '00:05' }]).seconds, 5);
t('a wrapper ps gives an age of -1 s unsigned, as Linux does for one just started, has waited 0 s, not past the threshold',
  standing([{ ...wrapper, etime: '441077234-00:18:40' }]).seconds, 0);
for (const [os, name] of [['macOS', '(node)'], ['Linux', '[node]']]) {
  const unnamed = { pid: 12, ppid: 11, etime: '00:01', args: name };
  t(`a helper ps gives no command line for (${os}) is still a wait, marked so the run is not stopped on it`,
    [standing([shell, wrapper, unnamed])].map((s) => [s.state, s.unnamed]), [['waiting', true]]);
  t(`a named command under a process with no command line (${os}) has started`,
    standing([shell, wrapper, unnamed, { pid: 13, ppid: 12, etime: '00:01', args: 'bash tests/run.sh' }]), { state: 'started', pid: 13 });
}
t('the shell alone, between steps or as the run exits, is not a wait',
  standing([shell]), { state: 'started', pid: 10 });
t('a wrapper on the browser lock is read as waiting on it',
  standing([{ ...wrapper, args: 'bash /x/with-lock.sh browser -- node ./shot.mjs' }]).browser, true);
t('a wrapper re-run under the light lock is read as waiting on it',
  standing([{ ...wrapper, args: 'bash /x/with-lock.sh light --cwd . -- bash tests/run.sh' }]).light, true);
t('a flock and the lease broker are a wait too',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'flock 9' }, { pid: 13, ppid: 11, etime: '00:01', args: 'node /x/slot-lease.mjs take test --pid 11 -- bash tests/run.sh' }]).state, 'waiting');
t('DS-975 the wait\'s log line, with its holder read and load reading, is a wait too',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'node /x/slot-lease.mjs note queued test --pid 11 --waited 0' },
    { pid: 13, ppid: 12, etime: '00:00', args: 'sysctl vm.loadavg kern.memorystatus_level' }, { pid: 14, ppid: 12, etime: '00:00', args: 'ps -axo pid=,ppid=,args=' }]).state, 'waiting');
t('anything the lease client runs, however it is named, is a wait too',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: '/opt/node/bin/node /x/slot-lease.mjs holders' },
    { pid: 13, ppid: 12, etime: '00:00', args: '/usr/bin/xcrun git rev-parse --show-toplevel' }, { pid: 15, ppid: 13, etime: '00:00', args: '/Library/Developer/CommandLineTools/usr/bin/git-x' }]).state, 'waiting');
t('what the wrapper\'s config reads run (a git shim under desk-env get or machine get) is a wait too',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'node /x/desk-env-cli.mjs get suite-weight' },
    { pid: 13, ppid: 12, etime: '00:00', args: '/usr/bin/xcrun git rev-parse --show-toplevel' },
    { pid: 16, ppid: 11, etime: '00:01', args: 'node /x/desk-env-cli.mjs machine get test-lock-slots' },
    { pid: 17, ppid: 16, etime: '00:00', args: '/usr/bin/xcrun git remote get-url origin' }]).state, 'waiting');
t('headroom admission\'s watcher and the judge it runs are a wait too',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'node /x/admission.mjs watch test --pid 11 --marker /l/desk-test.waiting/11' },
    { pid: 13, ppid: 12, etime: '00:00', args: '/opt/node/bin/node /x/admission.mjs judge test --pid 11' },
    { pid: 14, ppid: 13, etime: '00:00', args: '/usr/bin/xcrun git rev-parse --show-toplevel' }]).state, 'waiting');
t('the Jest and turbo bound read with-lock.sh takes before the lock (locked-run.mjs bound) is a wait, not the command',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: '/opt/node/bin/node /x/locked-run.mjs bound test -- node -e setTimeout(() => {}, 60000)' }]).state, 'waiting');
t('the measured command, locked-run.mjs run exec\'d into the wrapper\'s pid, has started',
  standing([shell, { ...wrapper, args: 'node /x/locked-run.mjs run test -- bash tests/run.sh' }]), { state: 'started', pid: 11 });
t('a suite whose file name only ends in admission.mjs, run under the mkdir path\'s wrapper, has started',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'node tests/test_admission.mjs' },
    { pid: 13, ppid: 12, etime: '00:00', args: '/opt/node/bin/node /x/admission.mjs judge test --pid 99' }]), { state: 'started', pid: 12 });
t('a suite desk-env workspace-test runs under the mkdir path\'s wrapper has started',
  standing([wrapper, { pid: 12, ppid: 11, etime: '00:01', args: 'node /x/desk-env-cli.mjs workspace-test apps/web' },
    { pid: 13, ppid: 12, etime: '00:01', args: 'pnpm vitest run' }]), { state: 'started', pid: 13 });
t('the command, exec\'d into the wrapper\'s pid, has started', standing([shell, { ...wrapper, args: 'bash tests/run.sh' }, { pid: 14, ppid: 11, etime: '00:01', args: 'node tests/test_x.mjs' }]), { state: 'started', pid: 11 });
t('a run that takes no lock has started from its shell', standing([{ pid: 20, ppid: 1, etime: '00:03', args: '/bin/zsh -c bash tests/run.sh' }]), { state: 'started', pid: 20 });
t('AC2 the record line is the one the contract records',
  recordLine('~/wt/DS-1: bash tests/run.sh, held 3m'), "not run locally: test lock busy (~/wt/DS-1: bash tests/run.sh, held 3m); CI's required tests cover it");

// ---- AC4: desk-wait calls are told apart from ps, tail and TaskStop in a worker log ------------------
const ev = (o) => JSON.stringify(o);
const use = (id, name, input) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id) => ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const log = [
  ev({ type: 'system', subtype: 'init', session_id: 's1' }),
  use('a', 'Bash', { command: 'ps -ww -axo pid,ppid,etime,args' }), res('a'),
  use('b', 'Bash', { command: 'tail -n 30 /tmp/x/b1.output' }), res('b'),
  use('c', 'TaskStop', { task_id: 'b1' }), res('c'),
  use('d', 'Bash', { command: '~/.claude/desk/bin/desk-wait.mjs /tmp/x/b1.output --max 540' }), res('d'),
  use('e', 'Bash', { command: 'git status --porcelain' }), res('e'),
  use('f', 'Bash', { command: 'node /Users/x/.claude/desk/bin/desk-wait.mjs 4242' }), res('f'),
  use('g', 'Bash', { command: 'git log | tail -3' }), res('g'),
].join('\n');
t('AC4 each wait call is classed by kind, in order, with its session', waitCalls(log).map((c) => `${c.session}:${c.kind}`),
  ['s1:ps', 's1:tail', 's1:TaskStop', 's1:desk-wait', 's1:desk-wait']);

// ---- the caller's class ----------------------------------------------------------------
t('DS-1090 a base sync and a red-main repair are repairs, a ticket and no key are standing',
  ['base-main', 'base-red-main-20261128010101', 'DS-1', undefined].map((k) => callerClass({ DESK_EXIT_KEY: k })), ['repair', 'repair', 'standing', 'standing']);
t('DS-1090 the lever reads off, log or on, and a wrong value as off', ['on', 'log', 'off', 'maybe', null].map((v) => priorityMode(() => v)), ['on', 'log', 'off', 'off', 'off']);
t('DS-1090 only a repair with the lever on waits forever', [['base-main', 'on'], ['base-main', 'log'], ['DS-1', 'on']].map(([k, v]) => waitsForever(() => v, { DESK_EXIT_KEY: k })), [true, false, false]);

// ---- real runs ----------------------------------------------------------------------------------
let n = 0;
const fresh = (p) => { const d = join(S, `${p}${n++}`); spawnSync('mkdir', ['-p', d]); return d; };
const profile = join(S, 'machine.md');
writeFileSync(profile, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `slot=off` | test |\n| `test-lock-slots` | `1` | test |\n| `lock-priority-repair` | `on` | test |\n');
const locks = fresh('k');
const env = { ...process.env, HOME: S, DESK_LOCK_DIR: locks, DESK_LEASE_DIR: fresh('l'), DESK_MACHINE: profile, DESK_CONFIG: join(S, 'no-config.md'), DESK_WAIT_POLL_MS: '200' };
delete env.DESK_TEST_LOCK_SLOTS;
delete env.DESK_LOCK_HELD;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How long a queued run desk-wait stopped may take to exit: a ceiling, not a delay.
const STOP_MS = 30_000;
// A background run whose output goes to its own file, as the Bash tool's does: the file is held open
// by the run alone.
const tasks = join(S, 'tasks');
spawnSync('mkdir', ['-p', tasks]);
const background = (argv) => {
  const out = join(tasks, `b${n++}.output`);
  const fd = openSync(out, 'w');
  const c = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  return { c, out, done: new Promise((r) => c.on('exit', (code) => r(code))) };
};
const wait = (target, extra = [], more = {}) => {
  const at = Date.now();
  const r = spawnSync(process.execPath, [join(bin, 'desk-wait.mjs'), String(target), ...extra], { env: { ...env, ...more }, encoding: 'utf8' });
  return { rc: r.status, out: r.stdout, err: r.stderr, seconds: (Date.now() - at) / 1000 };
};
const nodeSleep = (ms) => [process.execPath, '-e', `setTimeout(() => {}, ${ms})`];
const lockRun = (cmd) => ['bash', join(bin, 'with-lock.sh'), 'test', '--', ...cmd];
// A background run's processes now, and as lines for a failure's report.
const runProcs = (b) => { const rows = psRows('pid=,ppid=,args='); const tree = treeOf([b.c.pid], rows); return rows.filter((p) => tree.has(p.pid)); };
const row = (p) => `${p.pid}<${p.ppid} ${p.args.slice(0, 120)}`;
const runRows = (b) => runProcs(b).map(row);

const held = [];
try {
  // AC1: a run that ends inside the wait returns done, with its output's tail.
  {
    const r = background(['sh', '-c', 'i=0; while [ $i -lt 40 ]; do echo "line $i"; i=$((i+1)); done; sleep 1']);
    const w = wait(r.out, ['--max', '20']);
    const lines = w.out.trim().split('\n');
    t('AC1 a run that ends returns done in one call, well inside --max', [w.rc, lines[0], w.seconds < 15], [0, 'done ?', true]);
    t('AC1 then the output\'s last 30 lines', [lines.length, lines[1], lines.at(-1)], [31, 'line 10', 'line 39']);
  }
  // AC1: a run still going when --max is up returns started, with the command's pid.
  {
    // It holds the lock until the checks below are done and stop it: were it to end first on a loaded
    // machine, the queued runs would take the lock and run.
    const cmd = nodeSleep(600_000);
    const r = background(lockRun(cmd)); held.push(r);
    // with-lock.sh runs its command once it holds the lock, as locked-run.mjs's child (DS-1173: it
    // keeps the run's record): locked-run.mjs is exec'd into with-lock.sh's pid where it has flock, and
    // a child of with-lock.sh in the mkdir fallback (macOS). Wait for that, not a fixed time. Its steps
    // before the lock name the command too (locked-run.mjs bound, slot-lease.mjs take), so only a
    // process whose whole command line is the command's is the command.
    const lockedRun = (rows, pid) => rows.some((q) => q.pid === pid && q.ppid === r.c.pid && /locked-run\.mjs run /.test(q.args));
    const isCmd = (p, rows) => p.args === cmd.join(' ') && ([p.pid, p.ppid].includes(r.c.pid) || lockedRun(rows, p.ppid));
    const at = Date.now();
    let rows = runProcs(r);
    const seen = () => rows.some((p) => isCmd(p, rows));
    for (let i = 0; i < 150 && !seen(); i++) { await sleep(100); rows = runProcs(r); }
    const ready = { started: seen(), since: new Date(at).toISOString(), ms: Date.now() - at, rows: rows.map(row) };
    // A poll that ran out is a failure of its own, not a silent fall-through into the wait.
    if (!t('AC1 the command is running before the wait', ready.started, true)) console.log(JSON.stringify({ commandSeen: ready }, null, 1));
    const w = wait(r.out, ['--max', '1']);
    const ok = t('AC1 a run under the lock that has started returns started at --max', [w.rc, /^started \d+$/.test(w.out.trim()), w.seconds < 10], [0, true, true]);
    // The run's processes when the wait began and when it ended, and what desk-wait said, so a failure
    // shows whether the command had started or desk-wait misread it.
    if (!ok) console.log(JSON.stringify({ commandSeen: ready, waitSaid: { out: w.out, err: w.err, seconds: w.seconds }, after: runRows(r) }, null, 1));
    t('AC3 a wait leaves the run running', alive(r.c.pid), true);
    // AC1: a run queued behind it returns waiting, with the holder and the minutes waited.
    const q = background(lockRun(['sh', '-c', `: > '${join(S, 'queued-ran')}'`])); held.push(q);
    // It waits once its marker is in the lock's waiting directory: wait for that, not a fixed time.
    const marker = join(waitingDir('test', locks), String(q.c.pid));
    const at2 = Date.now();
    for (let i = 0; i < 150 && !existsSync(marker); i++) await sleep(100);
    const queued = { marker: existsSync(marker), since: new Date(at2).toISOString(), ms: Date.now() - at2, rows: runRows(q) };
    const w2 = wait(q.out, ['--max', '1']);
    if (!t('AC1 a run the lock has not started returns waiting, naming the holder', [w2.rc, /^waiting \(.+\) 0$/.test(w2.out.trim()), w2.out.includes('held'), w2.seconds < 10], [0, true, true, true]))
      console.log(JSON.stringify({ queued, holder: runRows(r), waitSaid: { out: w2.out, err: w2.err, seconds: w2.seconds }, after: runRows(q) }, null, 1));
    // AC2: past the threshold it stops the queued run, prints the holder and the record line, and
    // leaves the holder running.
    const w3 = wait(q.out, ['--max', '20'], { DESK_WAIT_SKIP_AFTER: '1' });
    const [first, second, third] = w3.out.trim().split('\n');
    const holder = /^waiting \((.+)\) \d+$/.exec(first ?? '')?.[1];
    t('AC2 at the threshold it prints the holder, then the record line naming it', [!!holder, second === recordLine(holder)], [true, true]);
    t('AC2 and says it stopped the queued run', /^stopped the queued run \(pid \d+/.test(third ?? ''), true);
    // The stopped wrapper runs its leave-the-queue steps (left_wait: node calls) before it exits, which
    // under a loaded CI shard can take several seconds: allow it STOP_MS, returned as soon as it exits.
    const code = await Promise.race([q.done, sleep(STOP_MS).then(() => 'still running')]);
    // What the stopped run said and what of it is left, so a failure shows where it stuck.
    if (!t('AC2 the queued run has ended, and its command never ran', [code !== 'still running', existsSync(join(S, 'queued-ran'))], [true, false]))
      console.log(JSON.stringify({ waitSaid: { out: w3.out, err: w3.err, seconds: w3.seconds }, runSaid: readFileSync(q.out, 'utf8'), left: runRows(q) }, null, 1));
    t('AC2 the run holding the lock is left alone', alive(r.c.pid), true);
    // A base sync's or red-main repair's run (its ticket key, which the worker's
    // commands inherit) keeps waiting past the threshold with the lever on; a standing run is stopped, as above.
    for (const [key, stopped] of [['base-main', false], ['base-red-main-20261128010101', false], ['DS-1', true]]) {
      const q2 = background(lockRun(['sh', '-c', `: > '${join(S, 'queued-ran')}'`])); held.push(q2);
      const marker2 = join(waitingDir('test', locks), String(q2.c.pid));
      for (let i = 0; i < 150 && !existsSync(marker2); i++) await sleep(100);
      // A stop returns as soon as it is made, and waits out any process with no command line yet.
      const w4 = wait(q2.out, ['--max', stopped ? '20' : '4'], { DESK_WAIT_SKIP_AFTER: '1', DESK_EXIT_KEY: key });
      t(`DS-1090 ${key}: past the threshold the queued run is ${stopped ? 'stopped' : 'left waiting, with no skipped-tests line'}`,
        [/^waiting \(/.test(w4.out), w4.out.includes('not run locally'), w4.out.includes('stopped the queued run')], [true, stopped, stopped]);
      // The stop is a signal: give the run time to exit, as the check above does, before reading it.
      const code2 = await Promise.race([q2.done, sleep(stopped ? STOP_MS : 300).then(() => 'still running')]);
      t(`DS-1090 ${key}: and the queued run is ${stopped ? 'ended' : 'still queued'}`, code2 === 'still running', !stopped);
      q2.c.kill('SIGTERM'); await q2.done;
    }
    // A stopped run that does not leave on SIGTERM (here a wrapper and its pause that ignore it) is
    // killed once the follow has passed, so it never lingers in the queue.
    {
      const fake = join(fresh('fake'), 'with-lock.sh');
      writeFileSync(fake, "trap '' TERM\nsleep 60\n");
      const q3 = background(['bash', fake, 'test', '--', 'true']); held.push(q3);
      // Its pause's pid is taken now: once the wrapper is gone, a pause it left is no longer in its tree.
      let pause = [];
      for (let i = 0; i < 150 && !pause.length; i++) { await sleep(100); pause = runProcs(q3).filter((p) => /^sleep 60/.test(p.args)).map((p) => p.pid); }
      const w5 = wait(q3.out, ['--max', '10'], { DESK_WAIT_SKIP_AFTER: '1', DESK_WAIT_STOP_FOLLOW_MS: '1000' });
      const code3 = await Promise.race([q3.done, sleep(STOP_MS).then(() => 'still running')]);
      // A killed pause is reaped by whoever adopted it, so give that a moment before reading it.
      for (let i = 0; i < 50 && pause.some(alive); i++) await sleep(100);
      const left = pause.filter(alive);
      t('a stopped run still there after the follow is killed, its pause too, and desk-wait says so',
        [/^stopped the queued run \(pid \d+/m.test(w5.out), /it was killed \(pid \d+/.test(w5.err), code3 !== 'still running', pause.length, left], [true, true, true, 1, []])
        || console.log(JSON.stringify({ waitSaid: { out: w5.out, err: w5.err, seconds: w5.seconds }, left: runRows(q3), pauseLeft: left }, null, 1));
      for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
    r.c.kill('SIGTERM'); await r.done;
  }
  // DS-1413: lsof, stubbed on PATH, records each call and names the holder from a file (once it has
  // been called `LSOF_AFTER` times), so its calls can be counted.
  {
    const stubs = fresh('stub');
    writeFileSync(join(stubs, 'lsof'), '#!/bin/sh\necho call >> "$LSOF_CALLS"\nn=$(grep -c . "$LSOF_CALLS")\n[ "$n" -ge "${LSOF_AFTER:-1}" ] && [ -s "$LSOF_PIDS" ] && cat "$LSOF_PIDS" && exit 0\nexit 1\n', { mode: 0o755 });
    const stubbed = (pid, more = {}) => {
      const d = fresh('lsof');
      const calls = join(d, 'calls'), pids = join(d, 'pids');
      writeFileSync(calls, ''); writeFileSync(pids, pid == null ? '' : `${pid}\n`);
      return { calls, count: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).length,
        env: { PATH: `${stubs}:${process.env.PATH}`, LSOF_CALLS: calls, LSOF_PIDS: pids, ...more } };
    };
    t('DS-1413 lsof re-reads the holders every 30 s at most by default', RECHECK_MS, 30_000);
    // AC1, at a tenth of the scale: 60 polls of 200 ms with a 3 s re-check, as 60 polls of 2 s with 30 s.
    {
      const r = background(nodeSleep(30_000)); held.push(r);
      const s = stubbed(r.c.pid);
      const w = wait(r.out, ['--max', '12'], { ...s.env, DESK_WAIT_RECHECK_MS: '3000' });
      t('DS-1413 AC1 a run held through the wait is still followed as started', [w.rc, /^started \d+$/.test(w.out.trim())], [0, true]);
      const calls = s.count();
      t('DS-1413 AC1 lsof ran at most once per re-check interval, not once per poll', [calls >= 1, calls <= 5], [true, true]) || console.log({ calls, out: w.out, err: w.err });
      r.c.kill('SIGTERM'); await r.done;
    }
    // AC2: the holder exits; the next poll reads done, without waiting out the re-check interval.
    {
      const r = background(nodeSleep(1500));
      const s = stubbed(r.c.pid);
      const w = wait(r.out, ['--max', '20'], { ...s.env, DESK_WAIT_RECHECK_MS: '60000' });
      t('DS-1413 AC2 a holder that exits reads done at once, not at the re-check', [w.rc, w.out.trim().split('\n')[0], w.seconds < 8], [0, 'done ?', true]) || console.log(w);
    }
    // AC4: nothing holds the file for the first polls; a holder found on a later one is followed as the run.
    {
      const r = background(nodeSleep(3000));
      const s = stubbed(r.c.pid, { LSOF_AFTER: '4' });
      const w = wait(r.out, ['--max', '20'], s.env);
      t('DS-1413 AC4 a holder found a few polls in is followed until it ends', [w.rc, w.out.trim().split('\n')[0], w.seconds >= 2, w.seconds < 10, s.count() >= 4], [0, 'done ?', true, true, true]) || console.log(w);
    }
    // A file nobody ever holds is a run that has ended, once the start window has passed.
    {
      const out = join(tasks, `b${n++}.output`); writeFileSync(out, 'finished\n');
      const s = stubbed(null);
      const w = wait(out, ['--max', '20'], s.env);
      t('DS-1413 a file nobody holds reads done after the start window', [w.rc, w.out.trim(), w.seconds >= START_GRACE_MS / 1000 - 1, w.seconds < 10], [0, 'done ?\nfinished', true, true]) || console.log(w);
    }
    // AC3: with no lsof on PATH, the holders come from /proc where it can be read.
    if (existsSync('/proc/self/fd')) {
      const bare = fresh('bare');
      for (const tool of ['ps', 'git', 'sh', 'bash', 'env', 'uname']) {
        const at = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
        if (at.startsWith('/')) symlinkSync(at, join(bare, tool));
      }
      const r = background(nodeSleep(30_000)); held.push(r);
      const w = wait(r.out, ['--max', '1'], { PATH: bare });
      t('DS-1413 AC3 with no lsof, /proc names the holder', [w.rc, /^started \d+$/.test(w.out.trim())], [0, true]) || console.log(w);
      r.c.kill('SIGTERM'); await r.done;
    } else console.log('skip DS-1413 AC3: no /proc here');
  }
  // A pid is waited on until it exits.
  {
    const r = background(nodeSleep(1000));
    const w = wait(r.c.pid, ['--max', '20']);
    t('a pid that exits returns done', [w.rc, w.out.trim(), w.seconds < 15], [0, 'done ?', true]);
  }
  t('a missing output file is an error, not done', wait(join(tasks, 'nope.output')).rc, 2);
  const other = join(S, 'secret.txt'); writeFileSync(other, 'not yours\n');
  const wo = wait(other);
  t('a file that is not a task\'s output is refused, and not printed', [wo.rc, wo.out.includes('not yours')], [2, false]);
  t('a pid outside this session is refused', wait(1).rc, 2);
} finally {
  for (const h of held) { try { h.c.kill('SIGKILL'); } catch { /* gone */ } }
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
