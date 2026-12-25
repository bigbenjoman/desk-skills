// suite: desk-q in a pseudo-terminal draws its first frame and changes view within budget, every outside read slow
// layer: L2
// covers: desk/bin/desk-q-launch.mjs desk/bin/desk-q-start.mjs desk/bin/desk-q.mjs desk/bin/build-memo.mjs tests/lib/pty_run.py tests/lib/slow_fs.mjs
// budget: 75 DS-1526 (three bare node starts and twelve desk-q starts in a pseudo-terminal, eight of them changing view)
// desk-q started as bin/desk-q starts it (desk-q-launch.mjs), in a pseudo-terminal (tests/lib/pty_run.py)
// against the fixture world of tests/desk_q_setup.mjs, with git, ps, vm_stat, launchctl, claude and gh on
// PATH as fakes that each take SLOW_S seconds to answer, and every file read under the fixture world
// SLOW_FS_MS slower (tests/lib/slow_fs.mjs). A read that comes back onto the draw path makes a frame wait
// on it, so these budgets fail: the first frame within FIRST_MS of what a bare node start takes in the same
// terminal, and a change of view within VIEW_MS of the key, one to a view no screen has built yet
// included, and esc to home from a start on one repo, which holds no other repo. Each time is the best of
// three: three starts for a first frame, for a change to an unbuilt view and for esc from a start on one
// repo, three rounds of keys for a change of view, so a box busy with other suites does not stand in for
// a slow draw.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanEnv } from './desk_q_env.mjs';
import { world } from './desk_q_setup.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };

const HERE = dirname(fileURLToPath(import.meta.url));
const PTY = join(HERE, 'lib', 'pty_run.py');
const LAUNCH = join(HERE, '..', 'desk', 'bin', 'desk-q-launch.mjs');
const FIRST_MS = 300, VIEW_MS = 150, SLOW_S = 2;

// Beside the default repos, three of 60 tickets each, every one with a worker log and a triage record,
// so a read made once per ticket on a key's way to its frame costs more than the budget.
const STATES = [{ state: 'running', stage: '4/9' }, { state: 'parked', park: { question: 'which copy?' } }, { state: 'triaged', open_questions: 0 },
  { state: 'done', result: { pr: 7 } }, { state: 'failed' }];
const big = Object.fromEntries(['big-a', 'big-b', 'big-c'].map((name, r) => {
  const keys = Array.from({ length: 60 }, (_, i) => `B${r}-${i}`);
  return [name, { port: 4000 + r * 10, conc: '3 / 5', beat: 1, queue: { batch: name, concurrency: 3, tickets: Object.fromEntries(keys.map((k, i) => [k, { session_id: `S-${k}`, ...STATES[i % STATES.length] }])) },
    triage: Object.fromEntries(keys.map((k) => [k, { summary: `${k} title`, size: 'M', lane: 'A' }])) }];
}));
const W = world(big);
for (const [name, r] of Object.entries(big)) {
  const logs = join(W.env.HOME, '.desk-autopilot', `acme__${name}`, 'logs');
  mkdirSync(logs, { recursive: true });
  for (const k of Object.keys(r.queue.tickets)) writeFileSync(join(logs, `${k}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_STAGE: 4/9 verify' }] } })}\n`.repeat(200));
}
// The slow fakes go first on PATH: git and ps answer as the real ones do, the rest as nothing loaded.
const SLOW = join(W.T, 'slow');
mkdirSync(SLOW);
const real = (name) => process.env.PATH.split(delimiter).map((d) => join(d, name)).find((p) => existsSync(p));
const fake = (name, body) => writeFileSync(join(SLOW, name), `#!/bin/sh\nsleep ${SLOW_S}\n${body}\n`, { mode: 0o755 });
fake('git', `exec ${JSON.stringify(real('git'))} "$@"`);
fake('ps', `exec ${JSON.stringify(real('ps'))} "$@"`);
fake('vm_stat', `echo 'Mach Virtual Memory Statistics: (page size of 4096 bytes)'; echo 'Pages free: 1000000.'`);
fake('launchctl', 'exit 1');
fake('claude', "echo '[]'");
fake('gh', 'exit 1');
// Every file read under the fixture world is slow too (tests/lib/slow_fs.mjs): SLOW_FS_MS each, the
// synchronous ones blocking for it, so one read per ticket on a key's way to its frame (3 x 60 tickets)
// costs more than VIEW_MS.
const SLOW_FS_MS = 1;
const env = cleanEnv({ ...W.env, PATH: `${SLOW}${delimiter}${W.env.PATH}`, TERM: 'xterm-256color',
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${pathToFileURL(join(HERE, 'lib', 'slow_fs.mjs')).href}`.trim(), SLOW_FS_ROOT: W.T, SLOW_FS_MS: String(SLOW_FS_MS) });
delete env.NO_COLOR;

// A program run in a terminal `cols` x `rows`: what it wrote, each piece with when it arrived.
function term(cmd, { cols = 150, rows = 40 } = {}) {
  const p = spawn('python3', ['-B', PTY, String(cols), String(rows), ...cmd], { env, cwd: W.T, stdio: ['pipe', 'pipe', 'pipe'] });
  const s = { p, t0: performance.now(), out: [], text: '', code: null };
  p.stdout.setEncoding('utf8').on('data', (d) => { s.out.push([performance.now(), s.text.length]); s.text += d; });
  p.stderr.setEncoding('utf8').on('data', (d) => { s.err = (s.err ?? '') + d; });
  s.exited = new Promise((res) => p.on('close', (c) => { s.code = c; res(c); }));
  return s;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// When the output from `from` (an offset into it) first held all of `re`, in ms after `t`: the arrival
// of the piece it ended in. Null where it had not by `ms`.
async function when(s, re, t, from = 0, ms = 10000) {
  const until = performance.now() + ms;
  for (;;) {
    const m = re.exec(s.text.slice(from));
    if (m) {
      const end = from + m.index + m[0].length - 1;
      let at = s.out[0][0];
      for (const [time, off] of s.out) { if (off > end) break; at = time; }
      return Math.round(at - t);
    }
    if (performance.now() > until || s.code != null) return null;
    await sleep(2);
  }
}
const best = (xs) => (xs.some((x) => x == null) ? null : Math.min(...xs));

// What a bare node start takes to write in this terminal: the part of a first frame desk-q cannot cut.
const bare = [];
for (let i = 0; i < 3; i++) {
  const s = term([process.execPath, '-e', "process.stdout.write('ready')"]);
  bare.push(await when(s, /ready/, s.t0));
  await s.exited;
}
const BARE = best(bare);
console.log(`a bare node start writes in ${BARE} ms`);

// One desk-q start on home: when its first frame and the frame holding a repo arrived; with `miss`, the
// change to Costs, a view no screen has built yet, so it builds on the key; then with `views` each
// change of view, best of three rounds, and its exit on q.
const REPO = /voicepa/;
async function once(size, views, miss = false) {
  const s = term([process.execPath, LAUNCH, '--all'], size);
  const first = await when(s, /desk-q/, s.t0);
  const repo = await when(s, REPO, s.t0);
  // Settled: the slow reads have landed and the screen has drawn what they said.
  if (views || miss) await sleep(SLOW_S * 1000 + 2500);
  let missed = null;
  if (miss) {
    const from = s.text.length, at = performance.now();
    s.p.stdin.write('5');
    missed = await when(s, /\x1b\[7m5 Costs/, at, from, 3000);
    s.p.stdin.write('1');
    await when(s, /\x1b\[7m1 Queue/, at, from, 3000);
    await sleep(50);
  }
  const shown = new Map();
  for (let round = 0; views && round < 3; round++) {
    for (const [what, key, shows] of [['Timeline', '2', /\x1b\[7m2 Timeline/], ['By day', '3', /\x1b\[7m3 By day/], ['Queue', '1', /\x1b\[7m1 Queue/]]) {
      const from = s.text.length, at = performance.now();
      s.p.stdin.write(key);
      shown.set(what, [...(shown.get(what) ?? []), await when(s, shows, at, from, 3000)]);
      await sleep(50);
    }
  }
  s.p.stdin.write('q');
  const code = await Promise.race([s.exited, sleep(5000).then(() => 'still running')]);
  if (code === 'still running') s.p.kill('SIGKILL');
  return { first, repo, missed, views: Object.fromEntries([...shown].map(([k, v]) => [k, best(v)])), code, err: s.err ?? '' };
}
// Three starts, each after `before()` sets up what it opens on, the last changing view, and with `miss`
// each changing to a view not built yet: the best first frame, repo frame and change to an unbuilt view
// of the three, the last's views and exit.
const START = join(W.env.HOME, '.desk-autopilot', 'machine', 'desk-q-start.json');
async function start(size, before = () => {}, { miss = false } = {}) {
  const runs = [];
  for (let i = 0; i < 3; i++) { before(); runs.push(await once(size, i === 2, miss)); }
  const last = runs.at(-1);
  return { ...last, first: best(runs.map((r) => r.first)), repo: best(runs.map((r) => r.repo)), missed: miss ? best(runs.map((r) => r.missed)) : null,
    code: runs.find((r) => r.code !== 0)?.code ?? 0, err: runs.map((r) => r.err).join('') };
}

const within = (ms, budget) => ms != null && ms <= budget;
// ---- AC1: no saved frame: it says it is reading within budget, then shows the queues ---------------
const cold = await start({ cols: 150, rows: 40 }, () => rmSync(START, { force: true }), { miss: true });
console.log(`no saved frame: first frame ${cold.first} ms, the queues ${cold.repo} ms, views ${JSON.stringify(cold.views)}, an unbuilt view ${cold.missed} ms`);
t(`AC1 with no saved frame the first frame was drawn within ${FIRST_MS} ms of a bare node start`, within(cold.first - BARE, FIRST_MS), true);
t('AC1 then the queues were drawn', cold.repo != null, true);
t('it left on q', [cold.code, cold.err], [0, '']);

// ---- AC2: each change of view drew within budget of its key, with every read slow -------------------
for (const [what, ms] of Object.entries(cold.views)) t(`AC2 ${what} drew within ${VIEW_MS} ms of its key`, within(ms, VIEW_MS), true);
// A view no screen has built yet builds on its key, from the files and reads held since the last refresh.
t(`AC2 a change to a view not built yet (Costs) drew within ${VIEW_MS} ms of its key, from held data`, within(cold.missed, VIEW_MS), true);

// ---- AC1: the next start draws the screen the last one kept, before it reads anything --------------
const warm = await start({ cols: 150, rows: 40 });
console.log(`saved frame: the queues ${warm.repo} ms`);
t(`AC1 the next start drew the last screen, queues and all, within ${FIRST_MS} ms of a bare node start`, within(warm.repo - BARE, FIRST_MS), true);
// In a terminal of another size, the same screen fitted to it: each start opens on the frame kept at
// 150 x 40, never on the one the start before it kept at this size.
const kept = readFileSync(START, 'utf8');
const other = await start({ cols: 110, rows: 30 }, () => writeFileSync(START, kept));
console.log(`saved frame, another size: the queues ${other.repo} ms, views ${JSON.stringify(other.views)}`);
t(`AC1 in a terminal of another size it drew the last screen fitted within ${FIRST_MS} ms of a bare node start`, within(other.repo - BARE, FIRST_MS), true);
for (const [what, ms] of Object.entries(other.views)) t(`AC2 another size: ${what} drew within ${VIEW_MS} ms of its key`, within(ms, VIEW_MS), true);

// ---- AC2: a start on one repo (desk-q big-a) holds only that repo, and esc goes home, which needs every
// repo. The key's frame is home's breadcrumb and that it is reading, within budget of the key; the read
// of every repo, each file slow, comes after it. The key is a lone esc, which waits 30 ms of the budget
// for the rest of a sequence. Best of three starts.
const HOME = /\x1b\[H\x1b\[1mdesk-q\x1b\[22m/;
async function scopedOnce() {
  const s = term([process.execPath, LAUNCH, 'big-a']);
  const repo = await when(s, /B0-0/, s.t0);
  await sleep(SLOW_S * 1000 + 2500);
  const from = s.text.length, at = performance.now();
  s.p.stdin.write('\x1b');
  const home = await when(s, HOME, at, from, 5000);
  const reading = /Reading the queues…/.test(s.text.slice(from));
  const all = await when(s, /big-b/, at, from, 15000);
  s.p.stdin.write('q');
  const code = await Promise.race([s.exited, sleep(5000).then(() => 'still running')]);
  if (code === 'still running') s.p.kill('SIGKILL');
  return { repo, home, reading, all, code, err: s.err ?? '' };
}
const scoped = [];
for (let i = 0; i < 3; i++) scoped.push(await scopedOnce());
const homeMs = best(scoped.map((r) => r.home)), allMs = best(scoped.map((r) => r.all));
console.log(`started on a repo: esc drew home's frame in ${homeMs} ms, every repo in ${allMs} ms`);
t('AC2 a start on one repo drew that repo', scoped.every((r) => r.repo != null), true);
t(`AC2 started on one repo, esc drew home's frame within ${VIEW_MS} ms of the key, saying it is reading`, [within(homeMs, VIEW_MS), scoped.every((r) => r.reading)], [true, true]);
t('AC2 then every repo was read and home drew them', allMs != null, true);
t('each left on q', [scoped.find((r) => r.code !== 0)?.code ?? 0, scoped.map((r) => r.err).join('')], [0, '']);

process.exit(fails ? 1 : 0);
