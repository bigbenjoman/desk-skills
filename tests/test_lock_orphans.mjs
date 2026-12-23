// suite: lock orphans (a test lock holder whose caller is gone is named, reclaimed past its grace, and ended by with-lock.sh's caller watch)
// layer: L2
// covers: desk/bin/lock-orphans.mjs desk/bin/lock-caller-watch.mjs desk/bin/with-lock.sh
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { callersOf, endTarget, orphanActs, orphanReason, readRows, reclaimOrphans, worktreeKey } from '../desk/bin/lock-orphans.mjs';
import { processCwds } from '../desk/bin/suite-wait.mjs';
import { endProcs } from '../desk/bin/worker-stop.mjs';
import { scratch } from './scratch.mjs';
import { wrapperCases } from './with_lock_cases.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'desk', 'bin', 'with-lock.sh');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = fn(); if (v) return v; } return fn(); };

// ---- the ruling, on a fixture process table -----------------------------------------------------
const WT = '/w/trees';
const row = (pid, ppid, args, pgid = pid) => ({ pid, ppid, pgid, args });
const INIT = row(1, 0, '/sbin/launchd');
const CLAUDE = row(400, 1, 'claude -p go --session-id abc');
const tickets = new Map([['DS-1', 'parked'], ['DS-2', 'running'], ['DS-3', 'done']]);
const claudeAbove = (rows) => (pid) => {
  const by = new Map(rows.map((r) => [r.pid, r]));
  for (let p = by.get(pid)?.ppid; p > 1; p = by.get(p)?.ppid) if (/^claude\b/.test(by.get(p)?.args ?? '')) return true;
  return false;
};
const reason = (rows, cwd, pid = 600) => orphanReason({ pid, cwd }, { rows, tickets, worktrees: WT, claudeAbove: claudeAbove(rows) });

// AC1: its caller exited, the tool shell above it was re-parented to init.
const dead = [INIT, row(500, 1, '/bin/zsh -c -l source x && eval bash tests/run.sh'), row(600, 500, 'bash tests/run.sh', 500)];
t('AC1 a holder whose caller exited is orphaned, and why says so with its ticket', reason(dead, `${WT}/DS-1`), "its caller exited and it was re-parented to init; its worktree's ticket DS-1 is parked, not running");
t('AC1 a holder re-parented straight to init is orphaned', reason([INIT, row(600, 1, 'bash tests/run.sh')], '/elsewhere'), 'its caller exited and it was re-parented to init');
// AC3: a live worker's holder is left, however long.
const live = [INIT, CLAUDE, row(500, 400, '/bin/zsh -c eval x'), row(600, 500, 'bash tests/run.sh', 500)];
t('AC3 a holder under a live worker session is not orphaned', reason(live, `${WT}/DS-1`), null);
t('AC3 a holder in a running ticket\'s worktree is never orphaned, even re-parented', reason(dead, `${WT}/DS-2`), null);
// The ticket ended and nothing that waits for the run is above it.
const timeoutOwner = [INIT, row(450, 1, 'timeout 9000 bash -c x'), row(600, 450, 'bash tests/run.sh')];
t('AC1 a holder in an ended ticket\'s worktree with no worker above it is orphaned', reason(timeoutOwner, `${WT}/DS-3/sub`), "its worktree's ticket DS-3 is done, not running, and no worker session is above it");
t('the same holder outside any ticket worktree is not orphaned', reason(timeoutOwner, '/elsewhere'), null);
// A person's run from a terminal in an ended ticket's worktree: it has a controlling terminal.
const terminal = [INIT, row(440, 1, 'login -pf ben'), row(450, 440, '-zsh'), { ...row(600, 450, 'bash tests/run.sh'), tty: 'ttys003' }];
t('AC3 a run from a live terminal in an ended ticket\'s worktree is not orphaned', reason(terminal, `${WT}/DS-3`), null);
t('readRows reads a controlling terminal, and none for a detached process', (() => { const me = (readRows() ?? []).find((r) => r.pid === process.pid); return me != null && 'tty' in me; })(), true);
// Drivers that start a run on purpose and wait for it.
t('a run the pass started is not orphaned', reason([INIT, row(450, 1, 'node /h/.claude/desk/bin/pass.mjs'), row(600, 450, 'bash tests/run.sh')], `${WT}/DS-3`), null);
t('a run a detached desk script started is not orphaned', reason([INIT, row(450, 1, 'bash /h/.claude/desk/bin/merge-driver.sh --all-batches'), row(600, 450, 'bash tests/run.sh')], `${WT}/DS-3`), null);
t('a holder whose parent is missing from ps is not judged', reason([INIT, row(600, 777, 'bash tests/run.sh')], `${WT}/DS-1`), null);
t('callersOf walks the tool shell to its session', callersOf(600, live), { callers: [500, 400], owner: CLAUDE });
t('worktreeKey reads the key under the worktrees directory', [worktreeKey(`${WT}/DS-9/a/b`, WT), worktreeKey('/w/treesX/DS-9', WT), worktreeKey(WT, WT)], ['DS-9', null, null]);

// What ending a run ends: its group where nothing else is in it, else its tree by pid; never the ender.
const tree = [INIT, row(600, 1, 'bash tests/run.sh', 500), row(601, 600, 'node a', 500), row(602, 601, 'chrome', 602)];
t('endTarget takes the emptied group and a detached child\'s own group', endTarget(600, tree, 999), { groups: [602, 500], pids: [] });
t('endTarget takes the tree by pid where the group holds another process', endTarget(600, [...tree, row(700, 1, 'other', 500)], 999), { groups: [602], pids: [600, 601] });
t('endTarget never takes the pass that ends it, or its group', endTarget(600, [...tree, row(999, 1, 'node pass.mjs', 500)], 999), { groups: [602], pids: [600, 601] });
t('endTarget from the run\'s own watch takes the run\'s group, not the watch', endTarget(600, [...tree, row(999, 600, 'node lock-caller-watch.mjs 600', 500)], 999), { groups: [602, 500], pids: [] });

// AC2: the grace and the grant.
const run = { pid: 600, args: 'bash tests/run.sh', cwd: `${WT}/DS-1` };
const k = `600 bash tests/run.sh`;
const acts = (o) => orphanActs({ orphans: [{ run, reason: 'r', ours: true }], graceMs: 300000, now: 1_000_000, reclaim: 'yes', ...o });
t('AC2 an orphan first seen now waits out the grace', [acts({}).acts[0].act, acts({}).seen], ['grace', { [k]: 1_000_000 }]);
t('AC2 an orphan seen 5 minutes ago is ended', acts({ seen: { [k]: 700_000 } }).acts[0].act, 'end');
t('an orphan where §3 autopilot-reclaim is not yes is only named', acts({ seen: { [k]: 0 }, reclaim: 'no' }).acts[0].act, 'not-granted');
t('another repo\'s orphan is only named', orphanActs({ orphans: [{ run, reason: 'r', ours: false }], graceMs: 1, now: 9, reclaim: 'yes', seen: { [k]: 0 } }).acts[0].act, 'not-ours');
// Ending one fails (ps unreadable after its SIGTERM): it is named, kept at its first sighting, and the
// next orphan is still ended this pass.
{
  const run2 = { pid: 601, args: 'bash tests/run.sh', cwd: `${WT}/DS-1` };
  const k2 = `601 bash tests/run.sh`;
  const rows = [INIT, row(600, 1, 'bash tests/run.sh'), row(601, 1, 'bash tests/run.sh')];
  const ended = [];
  const r = reclaimOrphans({ held: [run, run2], rows, tickets, main: '/w/main', worktrees: WT, reclaim: 'yes', seen: { [k]: 0, [k2]: 0 }, now: 1_000_000, graceMs: 300000,
    claudeAbove: () => false, text: (x) => x.args,
    end: (target) => { if (target.groups.includes(600)) throw new Error('ps could not be read'); ended.push(target); return { left: [] }; } });
  t('a failed end is named and the orphan kept for the next pass, and the rest are still ended',
    [/ending it failed \(ps could not be read\), so the next pass tries again/.test(r.lines[0]), /ended it and its process group/.test(r.lines[1]), r.seen, ended.length],
    [true, true, { [k]: 0 }, 1]);
}

// ---- AC2 and AC3 on real processes: the pass's reclaim ------------------------------------------
const S = scratch('lock-orphans-');
try {
  const wt = join(S, 'trees');
  mkdirSync(join(wt, 'DS-1'), { recursive: true });
  mkdirSync(join(wt, 'DS-2'), { recursive: true });
  // An orphan: a shell that starts a sleep and exits, leaving it re-parented to init.
  const o = spawnSync('sh', ['-c', 'sleep 300 >/dev/null 2>&1 & echo $!'], { cwd: join(wt, 'DS-1'), encoding: 'utf8' });
  const orphan = Number(o.stdout.trim());
  // A live worker's holder: a child of this process, in a running ticket's worktree.
  const kept = spawn('sleep', ['300'], { cwd: join(wt, 'DS-2'), stdio: 'ignore' });
  await until(() => (readRows() ?? []).find((r) => r.pid === orphan && r.ppid !== process.pid && r.ppid !== 0));
  const pass = (seen) => {
    const rows = readRows();
    const held = [{ pid: orphan, cwd: join(wt, 'DS-1'), args: 'sleep 300', seconds: 600 }, { pid: kept.pid, cwd: join(wt, 'DS-2'), args: 'sleep 300', seconds: 600 }];
    return reclaimOrphans({ held, rows, tickets: new Map([['DS-1', 'parked'], ['DS-2', 'running']]), main: join(S, 'main'), worktrees: wt, reclaim: 'yes', seen, graceMs: 300000,
      claudeAbove: () => false, text: (r) => `${r.cwd}: ${r.args}`, end: (target) => endProcs(target, { graceMs: 3000 }) });
  };
  const first = pass({});
  t('AC1 the pass names the orphan, where it runs, and why', first.lines.length === 1 && first.lines[0].includes(`pid ${orphan}`) && first.lines[0].includes('re-parented to init'), true);
  t('AC2 within the grace the orphan is left running', alive(orphan), true);
  const k2 = Object.keys(first.seen)[0];
  const second = pass({ [k2]: Date.now() - 301000 });
  t('AC2 past the grace the pass ends the orphan and logs it', [/ended it and its process group/.test(second.lines[0] ?? ''), await until(() => !alive(orphan), 5000)], [true, true]);
  t('AC2 an orphan it ended is no longer tracked', second.seen, {});
  t('AC3 the live worker\'s holder is left, however long it has run', alive(kept.pid), true);
  kept.kill('SIGKILL');
} finally { rmSync(S, { recursive: true, force: true }); }

// ---- AC4: with-lock.sh ends the run once its caller exits ---------------------------------------
const L = scratch('lock-caller-');
try {
  const env = { ...process.env, DESK_LOCK_DIR: L, DESK_LEASE_DIR: L, DESK_TEST_LOCK_SLOTS: '1', DESK_CALLER_WATCH_MS: '200' };
  delete env.DESK_LOCK_HELD;
  // The caller: a shell that keeps running after with-lock.sh (the trailing `:` stops it exec'ing), in a
  // group of its own, as a tool call's shell is. Its run's watch starts 3 s late, as on a loaded machine,
  // so the caller is killed before the watch has first looked, whatever the timing.
  const caller = spawn('sh', ['-c', `bash '${script}' test -- sh -c 'sleep 300; :'; :`], { env: { ...env, DESK_CALLER_WATCH_DELAY_MS: '3000' }, detached: true, stdio: 'ignore' });
  const group = () => (readRows() ?? []).filter((r) => r.pgid === caller.pid);
  let pids = null;
  try {
    const holderPids = () => {
      for (const f of ['desk-test.lock.pid', join('desk-test.lock.d', 'pid')]) {
        try { const p = readFileSync(join(L, f), 'utf8').split(/\s+/).filter(Boolean).map(Number); if (p.length && p.every(alive)) return p; } catch { /* not yet */ }
      }
      return null;
    };
    pids = await until(holderPids);
    t('AC4 the run holds the lock while its caller lives', !!pids, true);
    t('AC4 the run is still running while its caller lives', !!pids && pids.every(alive), true);
    process.kill(caller.pid, 'SIGKILL');
    const gone = await until(() => group().length === 0);
    t('AC4 once its caller exits before its watch has started, no process is left in the run\'s group', gone ? [] : group().map((r) => r.args), []);
    const again = spawnSync('bash', [script, 'test', '--timeout', '5', '--', 'true'], { env, encoding: 'utf8', timeout: 15000 });
    t('AC4 the lock is free again', again.status, 0);
  } finally {
    // A failed AC4 never leaves its run behind to hold the lock for the rest of this file.
    try { process.kill(-caller.pid, 'SIGKILL'); } catch { /* gone */ }
    for (const r of group()) { try { process.kill(r.pid, 'SIGKILL'); } catch { /* gone */ } }
  }
  // A caller that stays: the run ends on its own and the watch with it.
  const ok = spawnSync('bash', [script, 'test', '--timeout', '10', '--', 'sh', '-c', 'echo ran'], { env, encoding: 'utf8', timeout: 20000 });
  t('a run whose caller stays runs to its end', [ok.status, ok.stdout.trim()], [0, 'ran']);
  // This test's own watches only, by the run pid each watches: other suites' runs have watches too.
  const runs = new Set([...(pids ?? []).slice(0, 1), ok.pid].map(String));
  // The run pid a caller watch's process row watches, or null for any other process.
  const watchedRun = (r) => { const w = r.args.split(/\s+/); const i = w.findIndex((x) => x.endsWith('/lock-caller-watch.mjs')); return i >= 0 ? w[i + 1] : null; };
  const ours = (r) => runs.has(watchedRun(r));
  t('no caller watch of this test\'s runs is left once they end', await until(() => !(readRows() ?? []).some(ours), 5000), true);
  // The watch outlives its run by up to a poll, and works from /, never the run's directory: a process
  // working in a worktree holds it from a spawn (pass.mjs busyWorktree).
  const W = scratch('lock-caller-wt-');
  try {
    const slow = { ...env, DESK_CALLER_WATCH_MS: '10000' };
    const ran = spawnSync('bash', [script, 'test', '--', 'sh', '-c', 'sleep 1'], { cwd: W, env: slow, encoding: 'utf8' });
    const watch = (readRows() ?? []).find((r) => watchedRun(r) === String(ran.pid));
    const cwd = watch ? processCwds()?.find((p) => p.pid === watch.pid)?.cwd ?? null : null;
    t('a run\'s caller watch is still up just after the run ends', [ran.status, !!watch], [0, true]);
    t('and it does not work in the run\'s directory', cwd, '/');
    if (watch) { try { process.kill(watch.pid, 'SIGKILL'); } catch { /* gone */ } }
  } finally { rmSync(W, { recursive: true, force: true }); }
  if (existsSync(L)) rmSync(L, { recursive: true, force: true });
} finally { rmSync(L, { recursive: true, force: true }); }

// ---- a run still queued for its slot leaves the queue once its caller exits ---------------------
// One slot, held by a run whose caller stays; a second run queues behind it under a caller that is then
// killed. With the slot lease on (the lease client waits), and off on the lock files: flock's blocking
// wait, and the mkdir path where there is no flock.
const W = wrapperCases('lock-queued-');
try {
  const profile = (kind) => W.machine({ 'lease-kinds': `slot=${kind}`, 'test-lock-slots': '1' });
  const caseEnv = (machine, extra = {}) => {
    const d = W.fresh('c');
    const env = { ...process.env, HOME: d, DESK_LOCK_DIR: d, DESK_LEASE_DIR: d, DESK_MACHINE: machine, DESK_CONFIG: join(d, 'no-config.md'), DESK_CALLER_WATCH_MS: '200' };
    for (const k of ['DESK_LOCK_HELD', 'DESK_TEST_LOCK_SLOTS', 'TEST_JOB_TOKENS', 'DESK_AUTOPILOT_WORKER']) delete env[k];
    return { d, env: { ...env, ...extra } };
  };
  for (const [path, machine, extra] of [['lease on', profile('on'), {}], ...W.PATHS.map(([p, e]) => [p, profile('off'), e])]) {
    const { d, env } = caseEnv(machine, extra);
    const ran = join(d, 'ran'), err = join(d, 'err'), mark = `sh -c ': > "${ran}"'`;
    const waiting = join(d, 'desk-test.waiting');
    const queued = (not = []) => () => { try { return readdirSync(waiting).filter((f) => /^\d+$/.test(f)).map(Number).find((p) => !not.includes(p) && alive(p)) ?? null; } catch { return null; } };
    let caller = null;
    try {
      const h1 = await W.hold(env, ['test']);
      caller = spawn('sh', ['-c', `bash '${script}' test -- ${mark} 2>'${err}'; :`], { env, detached: true, stdio: 'ignore' });
      const run = await until(queued([h1.c.pid]));
      t(`${path}: the second run queues behind the held slot`, !!run, true);
      process.kill(caller.pid, 'SIGKILL');
      // A ceiling, returned from as soon as the run exits: on a loaded machine the watch's start and the
      // run's own ps and node calls take seconds. It stays under the watch's 10 s SIGKILL, so a run that
      // hangs in its stop still fails here.
      t(`${path}: AC1 once its caller exits, the queued run ends by itself, before its watch would SIGKILL it`, await until(() => !alive(run), 8000), true);
      t(`${path}: AC1 it has left the queue`, readdirSync(waiting).filter((f) => f.startsWith(String(run))), []);
      t(`${path}: AC1 and says its caller has gone`, /the caller of this test run \(pid \d+\) has gone, so it leaves the queue without running/.test(readFileSync(err, 'utf8')), true);
      // A caller further up: the session above the tool shell exits while the shell stays. The run
      // still leaves the queue, exits non-zero to that shell, and names the caller that went.
      if (path === 'lease on') {
        const rc = join(d, 'rc'), err2 = join(d, 'err2');
        const shell = `bash '${script}' test -- ${mark} 2>'${err2}'; echo $? > '${rc}'`;
        const owner = spawn(process.execPath, ['-e', `require('child_process').spawn('sh', ['-c', ${JSON.stringify(shell)}], { stdio: 'ignore' }); setInterval(() => {}, 1000);`], { env, detached: true, stdio: 'ignore' });
        try {
          const run2 = await until(queued([h1.c.pid]));
          t(`${path}: a run under a tool shell queues`, !!run2, true);
          process.kill(owner.pid, 'SIGKILL');
          await until(() => existsSync(rc) && readFileSync(rc, 'utf8').trim() !== '', 5000);
          t(`${path}: AC1 once the session above its shell exits, the run exits non-zero to the shell`, existsSync(rc) ? readFileSync(rc, 'utf8').trim() : null, '143');
          t(`${path}: AC1 and names that caller as gone`, readFileSync(err2, 'utf8').includes(`the caller of this test run (pid ${owner.pid}) has gone`), true);
          t(`${path}: AC1 and has left the queue`, readdirSync(waiting).filter((f) => f.startsWith(String(run2))), []);
        } finally { try { process.kill(-owner.pid, 'SIGKILL'); } catch { /* gone */ } }
      }
      h1.release(); await h1.done;
      await sleep(500);
      t(`${path}: AC1 its command never runs, even once the slot frees`, existsSync(ran), false);
      // AC2: a queued run whose caller stays takes the slot as before.
      const h2 = await W.hold(env, ['test']);
      const stays = spawn('bash', [script, 'test', '--', 'sh', '-c', `: > '${ran}'`], { env, stdio: 'ignore' });
      const stayed = new Promise((r) => stays.on('exit', r));
      await until(queued([h2.c.pid]));
      h2.release(); await h2.done;
      t(`${path}: AC2 a queued run whose caller stays takes the slot once it frees`, [await stayed, existsSync(ran)], [0, true]);
      rmSync(ran);
      // A TERM to the wrapper alone, as a spawnSync timeout sends it: its wait (the lease client, flock)
      // is ended with it, not waited out.
      const h3 = await W.hold(env, ['test']);
      const termed = spawn('bash', [script, 'test', '--', 'sh', '-c', `: > '${ran}'`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      let terr = ''; termed.stderr.on('data', (b) => { terr += b; });
      const ended = new Promise((r) => termed.on('exit', (code, sig) => r(code ?? sig)));
      await until(queued([h3.c.pid]));
      const waits = (readRows() ?? []).filter((r) => r.ppid === termed.pid && !/lock-caller-watch/.test(r.args)).map((r) => r.pid);
      process.kill(termed.pid, 'SIGTERM');
      t(`${path}: a TERM to the waiting wrapper alone exits non-zero at once, having left the queue`, [await Promise.race([ended, sleep(5000).then(() => 'still waiting')]), readdirSync(waiting).filter((f) => f.startsWith(String(termed.pid)))], [143, []]);
      t(`${path}: and ends the wait it ran`, waits.filter(alive), []);
      t(`${path}: and says it left the queue without running`, /leaves the queue without running/.test(terr), true);
      h3.release(); await h3.done;
      t(`${path}: and never runs its command`, existsSync(ran), false);
    } finally {
      if (caller) { try { process.kill(-caller.pid, 'SIGKILL'); } catch { /* gone */ } }
    }
  }
  // The stop never waits on bash's record of the child it ends. A flock(1) that outlives its TERM stands
  // in for one whose exit bash missed (either way bash's `wait` blocks): the run still exits, having
  // ended it with SIGKILL after about 2 s. And one that dies as the TERM arrives, the run's whole group
  // being signalled at once, is found already gone: the run exits within 3 s.
  for (const [what, ignore, group, ms] of [['does not end on its own TERM', "trap '' TERM\n", false, 10000], ['dies as the TERM arrives', '', true, 3000]]) {
    const bin = W.fresh('stub');
    const { d, env } = caseEnv(profile('off'), { PATH: `${bin}:${process.env.PATH}` });
    const pidFile = join(d, 'flock-pid');
    writeFileSync(join(bin, 'flock'), `#!/bin/sh\n[ "$1" = -n ] && exit 1\n${ignore}echo $$ > '${pidFile}'\nexec sleep 60\n`, { mode: 0o755 });
    const stuck = spawn('bash', [script, 'test', '--', 'true'], { env, detached: group, stdio: 'ignore' });
    const ended = new Promise((r) => stuck.on('exit', (code, sig) => r(code ?? sig)));
    const pid = await until(() => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8')));
    try {
      t(`a wait that ${what} is running`, pid > 0 && alive(pid), true);
      process.kill(group ? -stuck.pid : stuck.pid, 'SIGTERM');
      t(`a TERM ends a run whose wait ${what}, within ${ms / 1000} s`, await Promise.race([ended, sleep(ms).then(() => 'still waiting')]), 143);
      t('and ends that wait', await until(() => !alive(pid), 2000), true);
    } finally { for (const p of [group ? -stuck.pid : stuck.pid, pid]) if (p) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  // AC3: a run inside another locked run starts no watch, so it ends with its outer run, not its caller:
  // with its caller killed it still runs its command to the end.
  const { d, env } = caseEnv(profile('on'), { DESK_LOCK_HELD: 'test' });
  const started = join(d, 'started'), done = join(d, 'done');
  const caller = spawn('sh', ['-c', `bash '${script}' light -- sh -c ': > "${started}"; sleep 1.5; : > "${done}"'; :`], { env, detached: true, stdio: 'ignore' });
  try {
    await until(() => existsSync(started));
    process.kill(caller.pid, 'SIGKILL');
    t('AC3 a nested run whose caller exits still runs its command to the end, as before', await until(() => existsSync(done), 5000), true);
  } finally { try { process.kill(-caller.pid, 'SIGKILL'); } catch { /* gone */ } }
} finally { W.cleanup(); }

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
