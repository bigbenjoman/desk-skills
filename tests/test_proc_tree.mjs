// suite: the per-worker process cap and the process-tree watchdog (tree measurement, the threshold decision, the stop, the wrapper's ulimit)
// layer: L2
// covers: desk/bin/proc-tree.mjs desk/bin/machine.mjs desk/bin/spawn-worker.sh
// A fixture ps listing for the measurement; stubbed stops for the decision; real throwaway process trees
// for the live measurement and the wrapper (tests/test_queue_stop.sh runs the real stop). Nothing reads or ends a process this suite did not start.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAP_DEFAULT, PS_COLUMNS, WORKER_COLUMNS, overBy, treeOf, treeSettings, treeText, treeWatch, workerTrees } from '../desk/bin/proc-tree.mjs';
import { benchSettingError } from '../desk/bin/machine.mjs';
import { parsePs } from '../desk/bin/ps-rows.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w;
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('test-proc-tree');

// ---- the settings: 2500, 300 and 16 when unset, 0 turning each off, an unreadable row its default
const rows = (o) => (k) => o[k] ?? null;
t('unset: the cap 2500 (10000 on Linux), 300 processes, 16 GB', treeSettings(rows({})), { cap: CAP_DEFAULT, maxProcs: 300, maxGb: 16, problems: [] });
t('each row as set, 0 for off', treeSettings(rows({ 'worker-proc-cap': '0', 'worker-tree-max-procs': '500', 'worker-tree-max-gb': '8.5' })), { cap: 0, maxProcs: 500, maxGb: 8.5, problems: [] });
t('a row that does not read keeps its default, named', treeSettings(rows({ 'worker-tree-max-procs': 'lots', 'worker-proc-cap': '2.5' })).problems,
  [`\`worker-proc-cap\` is "2.5": read as ${CAP_DEFAULT}`, '`worker-tree-max-procs` is "lots": read as 300']);
t('the profile takes a whole cap, 0 included', [benchSettingError('worker-proc-cap', '2500'), benchSettingError('worker-proc-cap', '0')], [null, null]);
t('and refuses a part process', benchSettingError('worker-proc-cap', '2.5'), '`worker-proc-cap` is "2.5": want a whole number of processes, 0 for no cap');
t('the GB row takes a fraction', benchSettingError('worker-tree-max-gb', '12.5'), null);

// ---- the measurement, against a fixture ps listing (PS_COLUMNS): wrapper 100 leads its group, claude
// under it, a jest fan-out under that, one orphan re-parented to init still in the group, and a
// detached child leading a group of its own under claude. 900 is someone else's shell.
const line = (pid, ppid, pgid, rss, comm, uid = 501) => `${pid} ${ppid} ${pgid} ${uid} ${rss} ${comm}`;
const fixture = [
  line(1, 0, 1, 10, '/sbin/launchd', 0),
  line(100, 1, 100, 2000, '/bin/bash'),
  line(101, 100, 100, 400000, '/Users/me/.local/bin/claude'),
  line(102, 101, 100, 3000, '/bin/zsh'),
  line(103, 102, 100, 90000, 'node'),
  ...Array.from({ length: 9 }, (_, i) => line(110 + i, 103, 100, 80000, 'node')),
  line(130, 1, 100, 5000, 'node'),
  line(140, 101, 140, 7000, '/Applications/Some App.app/Contents/MacOS/Some App'),
  line(141, 140, 140, 1000, 'sleep'),
  line(900, 1, 900, 2000, '/bin/bash'),
].join('\n');
const ps = parsePs(fixture, PS_COLUMNS);
const m = treeOf(100, ps);
t('the tree: every descendant and every process left in its group', m.procs, 16);
t('its RSS in KB, summed', m.rssKb, 2000 + 400000 + 3000 + 90000 + 9 * 80000 + 5000 + 7000 + 1000);
t('its top commands, most first, a path with spaces kept whole', m.top, [['node', 11], ['bash', 1], ['claude', 1], ['sleep', 1], ['Some App', 1]]);
t('a pid that leads no group (reused) is not a wrapper', treeOf(101, ps), null);
t('nor one that is gone', treeOf(555, ps), null);
t('nor a group leader that is not a shell', treeOf(140, ps), null);

// Every worker's tree at once, by its wrapper's command line: 200 with an orphan still in its group, and
// 210, a wrapper its own test run started in a group of its own; 300 another worker; 400 no worker.
{
  const GB = 1024 * 1024;
  const row = (pid, ppid, pgid, rss, args) => `${pid} ${ppid} ${pgid} ${rss} ${args}`;
  const listed = parsePs([
    row(200, 1, 200, GB / 4, 'bash -c x desk-worker claude -p'), row(201, 200, 200, GB, 'claude -p'), row(202, 1, 200, GB / 2, 'node orphan.js'),
    row(210, 201, 210, GB / 4, 'bash -c y desk-worker claude -p'), row(300, 1, 300, 2 * GB, '/bin/bash -c x desk-worker node codex-worker.mjs'),
    row(400, 1, 400, 9 * GB, '/Applications/IDE.app/ide'), row(500, 201, 200, 0, 'grep desk-worker x'),
  ].join('\n'), WORKER_COLUMNS);
  t('each worker\'s tree in GB, an orphan in its group and a wrapper under it included', workerTrees(listed), [2, 2]);
  t('no worker running: no tree', workerTrees(listed.filter((r) => r.pid === 400)), []);
}

// ---- the decision
const s = treeSettings(rows({}));
t('under both thresholds: nothing', overBy(m, s), []);
t('over the process count', overBy(m, { ...s, maxProcs: 10 }), ['16 processes, over worker-tree-max-procs 10']);
t('over the memory', overBy(m, { ...s, maxGb: 1 }), ['1.2 GB RSS, over worker-tree-max-gb 1']);
t('a threshold at 0 is off', overBy(m, { ...s, maxProcs: 0, maxGb: 0 }), []);
t('the text names the counts and the top commands', treeText(m, overBy(m, { ...s, maxProcs: 10 })),
  'ended by the process-tree watchdog: 16 processes, over worker-tree-max-procs 10 (16 processes, 1.2 GB RSS); top commands: node x11, bash x1, claude x1, sleep x1, Some App x1');

// ---- the watch over a batch: the running ticket over a threshold is stopped and logged; one under, one
// parked, one in the cloud, one whose pid file names an earlier session and one whose pid no longer runs
// its session are left; a refused stop is left for the next tick
const B = join(T, 'batch');
mkdirSync(join(B, 'workers'), { recursive: true }); mkdirSync(join(B, 'logs'), { recursive: true });
const run = (sid, more = {}) => ({ state: 'running', session_id: sid, ...more });
const queue = { tickets: { 'A-1': run('s-1'), 'A-2': run('s-2'), 'A-3': { state: 'parked', session_id: 's-3' }, 'A-4': run('s-4', { location: 'cloud' }),
  'A-5': run('s-5b'), 'A-6': run('s-6') } };
for (const [k, line] of [['A-1', '100 s-1'], ['A-2', '900 s-2'], ['A-3', '100 s-3'], ['A-4', '100 s-4'], ['A-5', '100 s-5'], ['A-6', '100 s-6']]) writeFileSync(join(B, 'workers', `${k}.pid`), `${line}\n`);
const stops = [];
const watch = (over = {}) => treeWatch({ batches: [{ name: null, state: B, queue: 'q' }], rows: ps, settings: { ...s, maxProcs: 10, ...over }, uid: 501,
  readQueue: () => queue, isWorker: (pid, sid) => pid === 100 && sid !== 's-6', stop: (b, key, text, sid) => { stops.push([key, sid, text]); return `${key} stopped`; },
  now: () => '2026-12-18T00:00:00Z', ...over.with });
const w = watch();
t('only the running local ticket over a threshold, whose wrapper runs its session, is stopped, with its session and text', stops, [['A-1', 's-1', treeText(m, ['16 processes, over worker-tree-max-procs 10'])]]);
t('its line for the supervisor log', [w.ended, w.lines.length, w.lines[0].startsWith('PROC-TREE: A-1 ended by the process-tree watchdog: 16 processes')], [['A-1'], 1, true]);
const logged = JSON.parse(readFileSync(join(B, 'logs', 'A-1.log'), 'utf8').trim());
t('and a desk_tree_kill line in the worker log', [logged.type, logged.procs, logged.rss_gb, logged.top[0]], ['desk_tree_kill', 16, 1.2, ['node', 11]]);
const w2 = watch({ with: { stop: () => { throw new Error('a pass is running (pid 77) and did not finish within 60s, so nothing was stopped'); } } });
t('a refused stop is said and left for the next tick, nothing else ended', [w2.ended, w2.lines[0].endsWith('queue.mjs stop refused (a pass is running (pid 77) and did not finish within 60s, so nothing was stopped); the next tick measures it again')], [[], true]);
{
  const { holdOf } = await import('../desk/bin/desk-q-model.mjs');
  const held = (question) => holdOf({ tickets: {} }, { key: 'A-9', state: 'parked', park: { question, kind: 'stopped', since: '2026-12-18T00:00:00Z' } }).text;
  t('needs-you names a watchdog stop\'s counts and top commands', held(`held by orchestrator: stopped by queue.mjs stop at 2026-12-18T00:00:00Z, ${treeText(m, ['16 processes, over worker-tree-max-procs 10'])}; its work so far is nothing to commit. Starts again only once you let it`),
    `its worker was stopped, ${treeText(m, ['16 processes, over worker-tree-max-procs 10'])}: let it start`);
  t('and any other stop as before', held('held by orchestrator: stopped by queue.mjs stop at 2026-12-18T00:00:00Z; its work so far is nothing to commit. Starts again only once you let it'), 'its worker was stopped: let it start');
}
t('a limit written 0.0 is off, as the profile stores it', treeSettings(rows({ 'worker-tree-max-procs': '0.0', 'worker-proc-cap': '0.0' })), { cap: 0, maxProcs: 0, maxGb: 16, problems: [] });
t('the user under the cap: no cap line', watch({ maxProcs: 0 }).atCap, null);
const capped = watch({ maxProcs: 0, cap: 15 });
t('a count given (threads, on Linux) is what is checked', watch({ maxProcs: 0, cap: 15, with: { count: 14 } }).atCap, null);
t('at or over the cap, every process of the user counted: the count and a line saying forks are refused', [capped.atCap, capped.lines.at(-1)],
  [17, 'PROC-CAP: you run 17 processes, at or over worker-proc-cap 15: every worker\'s forks are refused until that falls']);

// ---- a real tree: a session leader (as desk_detach starts the wrapper) with a child and a grandchild
// in its group, measured from the live table
const leader = spawn('perl', ['-MPOSIX', '-e', 'POSIX::setsid(); exec @ARGV or exit 127', 'bash', '-c', 'trap "" TERM; sleep 300 & (sleep 300 & wait) & wait'], { stdio: 'ignore', detached: false });
const table = () => parsePs(spawnSync('ps', ['-axo', PS_COLUMNS], { encoding: 'utf8' }).stdout, PS_COLUMNS);
let live = table(), lm = treeOf(leader.pid, live);
for (let i = 0; i < 50 && !(lm?.procs >= 4); i++) { await new Promise((r) => setTimeout(r, 100)); live = table(); lm = treeOf(leader.pid, live); }
t('a live wrapper tree is measured from the table', lm && lm.procs >= 4, true);
await new Promise((done) => { leader.on('exit', done); try { process.kill(-leader.pid, 'SIGKILL'); } catch { done(); } });

// ---- the wrapper, as spawn-worker.sh writes it: it records its pid and starts the worker under the cap
const sw = readFileSync(join(HERE, '..', 'desk', 'bin', 'spawn-worker.sh'), 'utf8');
const from = sw.indexOf("EXIT_WRAP='") + "EXIT_WRAP='".length;
const script = sw.slice(from, sw.indexOf("exit \"$rc\"'\n", from) + 'exit "$rc"'.length);
const W = join(T, 'wrap');
mkdirSync(join(W, 'exits'), { recursive: true });
const wrap = (key, nproc) => {
  const env = { ...process.env, DESK_WORKER_PID_FILE: join(W, `${key}.pid`), DESK_WORKER_NPROC: String(nproc), DESK_TOKEN_LOG_MJS: '/nonexistent', DESK_STOP_MJS: '/nonexistent',
    DESK_EXIT_KEY: key, DESK_EXIT_SID: `s-${key}`, DESK_WORKER_LOG: join(W, `${key}.log`), DESK_EXIT_FILE: join(W, `${key}.exit.json`), DESK_EXITS_DIR: join(W, 'exits') };
  const r = spawnSync('bash', ['-c', script, 'desk-worker', 'bash', '-c', 'echo "limit=$(ulimit -u) pid=$PPID"'], { encoding: 'utf8', env });
  return { out: r.stdout.split('\n').filter(Boolean), pid: existsSync(env.DESK_WORKER_PID_FILE) ? readFileSync(env.DESK_WORKER_PID_FILE, 'utf8').trim() : null };
};
// The cap counts every process the user runs (every thread on Linux), so it sits well above this
// user's count, and at the hard limit where that is lower.
const hard = spawnSync('bash', ['-c', 'ulimit -Hu'], { encoding: 'utf8' }).stdout.trim();
const cap = live.filter((r) => String(r.uid) === String(process.getuid())).length + 3000;
const asked = hard === 'unlimited' || Number(hard) >= cap ? cap : Number(hard);
// What the platform applies for that ask: macOS clamps it to its per-user maximum.
const want = Number(spawnSync('bash', ['-c', `ulimit -u ${asked} && ulimit -u`], { encoding: 'utf8' }).stdout.trim());
const c = wrap('W-1', cap);
t('the worker and its children run under the cap, logged as a desk_proc_cap line', [c.out[0], c.out[1].split(' ')[0]], [`{"type":"desk_proc_cap","cap":${want},"set":true}`, `limit=${want}`]);
t('and the wrapper\'s pid and session are recorded, the pid the one the worker runs under', c.pid, `${c.out[1].split('pid=')[1]} s-W-1`);
const soft = spawnSync('bash', ['-c', 'ulimit -u'], { encoding: 'utf8' }).stdout.trim();
const off = wrap('W-2', 0);
t('a cap of 0 sets no limit and logs no line', off.out, [`limit=${soft} pid=${off.pid.split(' ')[0]}`]);
// Root is never held to RLIMIT_NPROC on Linux, so the refusal is checked only for another user.
if (process.getuid() !== 0) {
  const r = spawnSync('bash', ['-c', script, 'desk-worker', 'sh', '-c', 'true'], { encoding: 'utf8', env: { ...process.env, DESK_WORKER_PID_FILE: join(W, 'W-3.pid'), DESK_WORKER_NPROC: '1',
    DESK_TOKEN_LOG_MJS: '/nonexistent', DESK_STOP_MJS: '/nonexistent', DESK_EXIT_KEY: 'W-3', DESK_EXIT_SID: 's-W-3', DESK_EXIT_FILE: join(W, 'W-3.exit.json'), DESK_EXITS_DIR: join(W, 'exits') } });
  t('at the cap the worker\'s fork is refused, and says so in its log', [r.stdout.trim(), /fork: (Resource temporarily unavailable|retry)/.test(r.stderr)], ['{"type":"desk_proc_cap","cap":1,"set":true}', true]);
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
