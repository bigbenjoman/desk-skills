// suite: desk-q asks each git, launchctl and ps question once per build of a view, and none synchronously while it builds
// layer: L2
// desk-q's home view built in this process against four fixture repos under a throwaway HOME,
// DESK_HOME and DESK_CONFIG_ROOT, with git, ps, vm_stat, launchctl and claude on PATH as fakes that log
// every call (git and ps then run the real ones). Nothing touches launchd or your real state.
// Every synchronous process start (child_process's spawnSync, execFileSync, execSync) is recorded with
// the functions that made it, so a build that starts one is named.
import { scratch } from './scratch.mjs';
import cp from 'node:child_process';
import fs, {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  delimiter,
  dirname,
  join,
} from 'node:path';
import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';

// While `guarding`, each synchronous start is kept as { cmd, by }, `by` the desk functions on its stack.
let guarding = false;
const syncStarts = [];
const deskFrames = (stack) => stack.split('\n').slice(2).map((l) => /at (?:async )?(\S+) \(.*\/desk\/bin\/([^/]+:\d+):\d+\)$/.exec(l.trim())).filter(Boolean).map((m) => `${m[1]} (${m[2]})`);
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
  const real = cp[name];
  cp[name] = function (...a) {
    if (guarding) syncStarts.push({ cmd: [a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' '), by: deskFrames(new Error().stack).slice(0, 3).join(' < ') });
    return real.apply(this, a);
  };
}
// DS-1526 AC3: each process started without blocking (spawn) from inside a build, by its command: a
// build starts none, its held reads starting on the turn after it (build-memo.mjs begin).
// `spawns` is every one, in or out of a build. The stack is kept deep enough to reach the build from a
// start several calls inside it.
Error.stackTraceLimit = 50;
const buildSpawns = [], spawns = [];
{
  const real = cp.spawn;
  cp.spawn = function (...a) {
    const cmd = [a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' ');
    spawns.push(cmd);
    if (/\/desk\/bin\/build-memo\.mjs:\d+/.test(new Error().stack) && /\bnewBuild\b/.test(new Error().stack)) buildSpawns.push(cmd);
    return real.apply(this, a);
  };
}
// While `reading`, the path of each synchronous file read.
let reading = false;
const fileReads = [];
for (const name of ['readFileSync', 'statSync', 'existsSync', 'openSync']) {
  const real = fs[name];
  fs[name] = function (...a) {
    if (reading && typeof a[0] === 'string') fileReads.push(a[0]);
    return real.apply(this, a);
  };
}
syncBuiltinESMExports();

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };

const T = scratch('desk-q-once-');
const BIN = join(T, 'bin');
const CALLS = join(T, 'calls');
const LOADED = join(T, 'loaded');
mkdirSync(BIN);
const real = (name) => process.env.PATH.split(delimiter).map((d) => join(d, name)).find((p) => existsSync(p));
const log = (name) => `printf '%s\\t%s\\n' ${name} "$*" >> ${JSON.stringify(CALLS)}\n`;
const fake = (name, body) => writeFileSync(join(BIN, name), `#!/bin/sh\n${log(name)}${body}\n`, { mode: 0o755 });
fake('git', `exec ${JSON.stringify(real('git'))} "$@"`);
fake('ps', `exec ${JSON.stringify(real('ps'))} "$@"`);
fake('vm_stat', `echo 'Mach Virtual Memory Statistics: (page size of 4096 bytes)'; echo 'Pages free: 1000000.'`);
// `print gui/<uid>/<label>` exits 0 for each label in LOADED, else 1, as an agent launchd has not loaded.
fake('launchctl', `grep -qxF "\${2##*/}" ${JSON.stringify(LOADED)} 2>/dev/null || exit 1\necho 'state = waiting'`);
// The session registry, logged with the login folder it was asked in: every fixture ticket's session.
const SESSIONS = ['ALPHA-1', 'ALPHA-2', 'BETA-1', 'GAMMA-1', 'GAMMA-2', 'DELTA-1'].map((k) => ({ sessionId: `S-${k}`, pid: 1 }));
writeFileSync(join(BIN, 'claude'), `#!/bin/sh\nprintf '%s\\t%s\\n' claude "\${CLAUDE_CONFIG_DIR:-default} $*" >> ${JSON.stringify(CALLS)}\necho '${JSON.stringify(SESSIONS)}'\n`, { mode: 0o755 });

// Two Claude logins: the default folder and the one CLAUDE_CONFIG_DIR names.
const LOGIN_B = join(T, 'login-b');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), DESK_REPO_DIR: T, PATH: `${BIN}${delimiter}${process.env.PATH}`, CLAUDE_CONFIG_DIR: LOGIN_B });
// Free memory sets Home's room for more workers: pinned here, and on macOS by the fake vm_stat.
if (process.platform !== 'darwin') process.env.DESK_MEM_AVAIL_GB = '12';
mkdirSync(join(process.env.HOME, '.claude'), { recursive: true });
mkdirSync(LOGIN_B, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

// Four repos, every batch handed to the supervisor with a ticket running. alpha (loaded) and gamma
// (not loaded) each have a named batch as well as their standing one, so two batches read one
// supervisor label: alpha's print succeeds, gamma's fails.
const label = (name) => `com.desk-skills.supervisor.acme__${name}`;
const queue = (file, batch, key, more = {}) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, batch, supervised: true, concurrency: 2, tickets: { [key]: { key, state: 'running', stage: '4/9', session_id: `S-${key}` }, ...more } }));
};
// alpha's ready ALPHA-3 has a conflict try on a PR built here that a cloud session may take, so its
// row reads its worktree (this checkout) for what it holds that origin lacks.
const HERE = dirname(new URL(import.meta.url).pathname);
const READY = { 'ALPHA-3': { key: 'ALPHA-3', state: 'ready', cloud_ok: true, worktree: HERE, fix: { kind: 'conflict', pr: 901 } } };
['alpha', 'beta', 'gamma', 'delta'].forEach((name, i) => {
  const slug = `acme__${name}`;
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${3100 + i * 100}\` |\n`
    + '| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n| Batches run by | `supervisor` | `supervisor` |\n');
  queue(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), name, `${name.toUpperCase()}-1`, name === 'alpha' ? READY : {});
});
queue(join(process.env.DESK_HOME, 'repos', 'acme__alpha', 'batches', 'epic', 'queue.json'), 'epic', 'ALPHA-2');
queue(join(process.env.DESK_HOME, 'repos', 'acme__gamma', 'batches', 'epic', 'queue.json'), 'epic', 'GAMMA-2');
writeFileSync(LOADED, `${label('alpha')}\n${label('beta')}\n`);

const { run } = await import('../desk/bin/desk-q.mjs');
const { READS } = await import('../desk/bin/needs-you.mjs');
const { oneBuild } = await import('../desk/bin/build-memo.mjs');
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) : []);
const repeated = (cs) => [...new Set(cs.filter((c, i) => cs.indexOf(c) !== i))];
const prints = (cs, name) => cs.filter((c) => c.startsWith('launchctl\t') && c.endsWith(`/${label(name)}`)).length;

// ---- AC1, AC2, AC4: one build asks each question once, a failed one included -----------------------
rmSync(CALLS, { force: true });
// --all: the home view otherwise hides a quiet repo whose supervisor is loaded, as alpha's is.
const first = run(['--plain', '--all']);
const one = calls();
if (!t('the home view was built', /alpha/.test(first) && /delta/.test(first), true)) console.log(first);
t('AC1 launchctl print ran once for each of the four labels, alpha\'s and gamma\'s two batches included',
  ['alpha', 'beta', 'gamma', 'delta'].map((n) => prints(one, n)), [1, 1, 1, 1]);
t('AC2 no command ran twice in one build, in the same directory with the same arguments', repeated(one), []);

// This checkout is a git repo, so `git -C HERE rev-parse HEAD` succeeds: asked twice in one build it
// runs once, and both answers are the same commit.
const headOf = (dir, cs) => cs.filter((c) => c === `git\t-C ${dir} rev-parse HEAD`).length;
rmSync(CALLS, { force: true });
const okTwice = oneBuild(() => [READS.git(HERE, ['rev-parse', 'HEAD']), READS.git(HERE, ['rev-parse', 'HEAD'])]);
t('AC2 a git read asked twice in one build ran once, both answers the commit',
  [/^[0-9a-f]{40}$/.test(okTwice[0] ?? ''), okTwice[0] === okTwice[1], headOf(HERE, calls())], [true, true, 1]);
// gamma is not loaded and both its batches ask for its print, which fails: it runs once.
t('AC4 a failed launchctl print was asked again and not rerun', prints(one, 'gamma'), 1);

// T is no git checkout, so `git -C T rev-parse HEAD` fails: asked twice in one build it runs once and
// both answers are the failure; asked twice outside a build it runs twice.
const headOfT = (cs) => headOf(T, cs);
rmSync(CALLS, { force: true });
const inBuild = oneBuild(() => [READS.git(T, ['rev-parse', 'HEAD']), READS.git(T, ['rev-parse', 'HEAD'])]);
t('AC4 a failed git read asked twice in one build: both fail, it ran once', [inBuild, headOfT(calls())], [[null, null], 1]);
rmSync(CALLS, { force: true });
READS.git(T, ['rev-parse', 'HEAD']); READS.git(T, ['rev-parse', 'HEAD']);
t('outside a build the same git read runs each time', headOfT(calls()), 2);

// ---- AC3: the next build reads afresh -----------------------------------------------------------
writeFileSync(LOADED, `${label('beta')}\n`);
rmSync(CALLS, { force: true });
const second = run(['--plain', '--all']);
const two = calls();
t('AC3 the next build asks launchctl again', ['alpha', 'beta', 'gamma', 'delta'].map((n) => prints(two, n)), [1, 1, 1, 1]);
// A line naming the repo that says its supervisor is off (the pass cell, or the band's "supervisor on" fix).
const offFor = (screen, name) => screen.split('\n').some((l) => l.includes(name) && /supervisor (is )?off|supervisor on/.test(l));
t('the first build shows gamma\'s supervisor off and alpha\'s not', [offFor(first, 'gamma'), offFor(first, 'alpha')], [true, false]);
t('AC3 the next build shows alpha\'s supervisor turned off', offFor(second, 'alpha'), true);

// ---- DS-1499: a view built from a shell starts no process synchronously, and within its budget ------
const Q = await import('../desk/bin/desk-q.mjs');
const { profileOf, profileLines } = await import('../desk/bin/desk-q-profile.mjs');
const { READING, savedFrame, savedReads, startFile, viewKey } = await import('../desk/bin/desk-q-start.mjs');
const { askedKeys, readsOut } = await import('../desk/bin/build-memo.mjs');
// The registry's answer is kept about 10 s across builds (codex-worker.mjs REGISTRY_KEEP_MS): each build
// here counts its own registry read, so the kept answer is dropped before it, as if that time had passed.
const { forgetWorkers } = await import('../desk/bin/codex-worker.mjs');
// Nothing is held: askedKeys lists every read asked while reads are held, and is empty otherwise.
const holding = () => askedKeys().length > 0;
// AC2's budget for one view built from a shell; the stubbed commands here cost far less than real ones.
const BUILD_MS = 1500;
const registryReads = (cs) => cs.filter((c) => c.startsWith('claude\t')).map((c) => c.split('\t')[1].split(' ')[0]).sort();
const NOW = Date.now();
// ALPHA-3's worktree read, as its row asks it.
const worktreeRead = (cs) => cs.some((c) => c.startsWith(`git\t-C ${HERE} rev-list`));
const readsWorktree = [];
// Each view built twice from a shell: the first with nothing saved from a build before, the second
// starting the commands the first asked before it builds.
for (const argv of [['--plain', '--all'], ['--json', 'home', '--all'], ['--plain', 'alpha'], ['alpha']]) {
  const name = argv.join(' ');
  const sync = run(argv, { now: NOW });
  rmSync(startFile(), { force: true });
  for (const pass of ['first', 'second']) {
    rmSync(CALLS, { force: true });
    forgetWorkers();
    syncStarts.length = 0;
    guarding = true;
    const p = await profileOf(() => Q.settledRun(argv, { now: NOW }));
    guarding = false;
    t(`AC3 ${name} (${pass} build) started no process synchronously`, syncStarts.map((s) => `${s.cmd} by ${s.by}`), []);
    t(`AC2 ${name} (${pass} build): the registry read once in each login's folder`, registryReads(calls()), ['default', LOGIN_B].sort());
    t(`AC2 ${name} (${pass} build): no command ran twice`, repeated(calls()), []);
    if (worktreeRead(calls())) readsWorktree.push(`${name} (${pass})`);
    t(`${name} (${pass} build) shows what a build reading each command in turn shows`, p.value, sync);
    if (!t(`AC3 ${name} (${pass} build) built within ${BUILD_MS} ms`, p.ms <= BUILD_MS, true)) console.log(profileLines(`slowest functions of ${name}`, p, { top: 8 }).join('\n'));
  }
  t(`${name}: the commands its build asked are kept for the next, the registry among them`, savedReads(viewKey(argv)).some((k) => k[0] === 'desk-q registry'), true);
}
t('the alpha views read ALPHA-3\'s worktree, held like every other read', ['--plain alpha', 'alpha'].every((n) => readsWorktree.includes(`${n} (first)`)), true);
t('a settled build holds nothing once it ends', holding(), false);

// ---- AC4: --profile names the slowest functions ------------------------------------------------
const prof = await profileOf(() => Q.settledRun(['--plain', '--all'], { now: NOW }));
const lines = profileLines('desk-q home', prof);
t('AC4 the profile says how long the build took', /^desk-q home: \d+ ms, \d+ ms of it waiting on reads$/.test(lines[0]), true);
t('AC4 and lists functions with their own time and where they are', lines.slice(2).length > 0 && lines.slice(2).every((l) => /^\s*\d+\s+\d+\s+\S+/.test(l)), true);
t('a view that writes is never built twice', Q.settles(['alpha', 'up', 'ALPHA-1']) || Q.settles(['alpha', 'workers', '2']) || Q.settles(['costs']), false);

// ---- AC1, AC5: the open screen draws from what it holds ----------------------------------------
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode() {} });
const output = { buf: '', columns: 150, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const shown = () => output.buf.split('\x1b[H').at(-1).replace(ANSI, '');
const until = async (ok, ms = 3000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); return ok(); };
rmSync(startFile(), { force: true });
rmSync(CALLS, { force: true });
forgetWorkers();
syncStarts.length = 0;
guarding = true;
const ui = Q.interactive({ input, output, start: { kind: 'overview', all: true }, exit() {}, opener() {}, refreshMs: 600000, probeMs: 600000,
  probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }), holdsReads: true, frameKey: 'home --all' });
t('AC1 the screen drew at once, from nothing read yet', /desk-q/.test(shown()), true);
const firstFrames = output.buf.split('\x1b[H').length;
// No read being out is not enough: the last landing's reread and draw run LANDED_MS later (landedSoon), and that
// reread's stamp stats every config.md. The opening reads are kept by the draw that finds none out, so by that one.
t('AC1 once the held reads land it draws again with them', await until(() => savedReads('home --all').length > 0 && !readsOut() && registryReads(calls()).length === 2 && output.buf.split('\x1b[H').length > firstFrames), true);
t('AC1 and shows what landed: beta\'s supervisor loaded, alpha\'s not', [offFor(shown(), 'beta'), offFor(shown(), 'alpha')], [false, true]);
// Each key that moves between tabs, rows or views, and how long its frame took: the best of three
// rounds of the same moves, so a box busy with other suites does not stand in for a slow draw.
const keyTimes = new Map();
fileReads.length = 0;
reading = true;
for (let round = 0; round < 3; round++) {
  for (const [what, key] of [['Timeline', '2'], ['By day', '3'], ['Queue', '1'], ['a row down', '\x1b[B'], ['into a repo', '\r'], ['back home', '\x1b']]) {
    const before = output.buf.length;
    const t0 = performance.now();
    input.write(key);
    await until(() => output.buf.length > before, 1000);
    keyTimes.set(what, Math.min(keyTimes.get(what) ?? Infinity, Math.round(performance.now() - t0)));
  }
}
await new Promise((r) => setTimeout(r, 50));
reading = false;
t('AC1 each move drew its screen within 150 ms', [...keyTimes].filter(([, ms]) => ms > 150), []);
// DS-1526 AC3: with nothing reread, the moves read none of the files a build reads for each ticket (a
// repo's config, its cloud-archived list, a park, an answer, a worker log, a triage log, a login's
// account): the refresh read each once and holds it for every build until the next.
const perTicket = fileReads.filter((p) => /config\.md$|cloud-archived\.json$|\/parks\/|\/answers\/|\/logs\/|\/triage\/|\.claude\.json$/.test(p));
t('DS-1526 AC3 eighteen moves with nothing reread read no file a build reads for each ticket', [...new Set(perTicket)], []);
t('DS-1526 AC3 no build started a process, held reads included', buildSpawns, []);
ui.finish(0, () => {});
guarding = false;
t('AC1 the open screen started no process synchronously', syncStarts.map((s) => `${s.cmd} by ${s.by}`), []);
t('AC5 the frame it opened on is kept for the next start in a terminal of that size', savedFrame('home --all', 150, 40)?.includes('alpha') ?? false, true);
// DS-1526 AC1: in a terminal of another size, that frame cut to fit it.
const fitted = (savedFrame('home --all', 100, 30) ?? '').replace(/^\x1b\[H/, '').replace(/\x1b\[J$/, '').split('\r\n').map((l) => l.replace(ANSI, ''));
t('DS-1526 AC1 in a terminal of another size it is fitted: the same screen, no line wider and no more lines', [fitted.some((l) => l.includes('alpha')), fitted.every((l) => [...l].length <= 100), fitted.length], [true, true, 30]);
t('the screen holds nothing once it closes', holding(), false);

// DS-1526: a read made while reads are held, as the open screen's stall push is, waits for its own
// reads to land, and says when one is still unanswered, so a supervisor not yet asked is never read as
// not loaded. beta's agent is loaded.
{
  const { holdReads, releaseReads, settleRead } = await import('../desk/bin/build-memo.mjs');
  const { supervisorLoaded } = await import('../desk/bin/run-by.mjs');
  const ask = () => supervisorLoaded('acme__beta');
  holdReads();
  const cut = await settleRead(ask, { rounds: 1 });
  const whole = await settleRead(ask);
  releaseReads();
  t('DS-1526 a held read cut off before its answer lands says it is not complete', cut, { value: false, complete: false });
  t('DS-1526 waited for, it reads beta\'s supervisor as loaded', whole, { value: true, complete: true });
  t('DS-1526 with nothing held it reads at once, complete', await settleRead(ask), { value: true, complete: true });
}

// DS-1526 AC3: while reads are held, a build's sync file reads come from the refresh's index: each path
// read from the disk once until the next refresh, a write to it read again, a stamp's read never held.
{
  const { holdReads, releaseReads, newBuild, staleReads, freshRead } = await import('../desk/bin/build-memo.mjs');
  const f = join(T, 'indexed.txt');
  writeFileSync(f, 'one');
  const disk = () => fileReads.filter((p) => p === f).length;
  const read = () => newBuild(() => fs.readFileSync(f, 'utf8'));
  holdReads();
  fileReads.length = 0;
  reading = true;
  const got = [read(), read(), read()];
  const once = disk();
  writeFileSync(f, 'two');
  const afterWrite = [read(), read()];
  const written = disk();
  freshRead(() => newBuild(() => fs.readFileSync(f, 'utf8')));
  const bypassed = disk();
  staleReads();
  read();
  const refreshed = disk();
  releaseReads();
  read();
  read();
  const unheld = disk();
  reading = false;
  t('DS-1526 AC3 three builds read a file from the disk once', [got, once], [['one', 'one', 'one'], 1]);
  t('DS-1526 AC3 a write to it is read again, once', [afterWrite, written], [['two', 'two'], 2]);
  t('DS-1526 AC3 a fresh read (the state stamp) goes to the disk', bypassed, 3);
  t('DS-1526 AC3 a refresh reads it again', refreshed, 4);
  t('DS-1526 AC3 with nothing held every read goes to the disk', unheld, 6);
}

// DS-1639 AC2: a stale held read that lands with the answer it already held lands unchanged and keeps
// that answer, so an idle reread draws again only for a read whose answer moved.
{
  const { holdReads, releaseReads, newBuild, staleReads, heldRead, readsLanded } = await import('../desk/bin/build-memo.mjs');
  const landings = [];
  let answer = { stdout: 'one', status: 0 };
  holdReads({ landed: (k, changed) => landings.push(changed) });
  const ask = () => newBuild(() => heldRead(['ds1639 read'], () => answer, async () => ({ ...answer })));
  ask();
  await readsLanded();
  const first = ask();
  staleReads();
  ask();
  await readsLanded();
  const kept = ask();
  answer = { stdout: 'two', status: 0 };
  staleReads();
  ask();
  await readsLanded();
  const moved = ask();
  releaseReads();
  t('DS-1639 AC2 a first answer lands changed, the same answer again unchanged, a new one changed', landings, [true, false, true]);
  t('DS-1639 AC2 an unchanged landing keeps the answer already held', [kept === first, moved.stdout], [true, 'two']);

  // A read still out at a reread lands stale, so it lands changed even with the same answer: the build
  // it brings asks for it again.
  const { readsOut } = await import('../desk/bin/build-memo.mjs');
  const late = [];
  let go = null;
  holdReads({ landed: (k, changed) => late.push(changed) });
  const slow = () => newBuild(() => heldRead(['ds1639 slow'], () => answer, () => new Promise((res) => { go = () => res({ ...answer }); })));
  slow();
  await new Promise((res) => setImmediate(res));
  go();
  await readsLanded();
  staleReads();
  slow();
  await new Promise((res) => setImmediate(res));
  staleReads();
  go();
  await readsLanded();
  slow();
  const askedAgain = readsOut();
  releaseReads();
  t('DS-1639 AC2 the same answer landing after a reread since it began lands changed', late, [true, true]);
  t('DS-1639 AC2 and the next build reads it again', askedAgain, true);
}

// DS-1500: quitting from the ? screen keeps the view's own frame for the next start, never the help.
{
  const helpIn = new PassThrough();
  Object.assign(helpIn, { isTTY: true, setRawMode() {} });
  const helpOut = { buf: '', columns: 150, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const helpShown = () => helpOut.buf.split('\x1b[H').at(-1).replace(ANSI, '');
  const hui = Q.interactive({ input: helpIn, output: helpOut, start: { kind: 'overview', all: true }, exit() {}, opener() {}, refreshMs: 600000, probeMs: 600000,
    probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }), holdsReads: true, frameKey: 'home --all' });
  await until(() => !readsOut() && /alpha/.test(helpShown()));
  helpIn.write('?');
  t('the ? screen opened over home', await until(() => /Every action desk-q takes/.test(helpShown())), true);
  hui.finish(0, () => {});
  const kept = savedFrame('home --all', 150, 40) ?? '';
  t('a start after quitting from ? opens on home, not on the help', [kept.includes('alpha'), kept.includes('Every action desk-q takes')], [true, false]);
}

// A screen open with its reads held, as bin/desk-q opens it: `o.onWrite` is called with each write.
const heldScreen = (opts) => {
  const i = new PassThrough();
  Object.assign(i, { isTTY: true, setRawMode() {} });
  const o = { buf: '', columns: 150, rows: 40, onWrite: null, write(s) { this.buf += s; this.onWrite?.(s); }, on() {}, removeListener() {} };
  const u = Q.interactive({ input: i, output: o, exit() {}, opener() {}, refreshMs: 600000, probeMs: 600000, probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }), holdsReads: true, ...opts });
  return { i, o, u, shown: () => o.buf.split('\x1b[H').at(-1).replace(ANSI, '') };
};

// DS-1526 AC2: a screen started on one repo (desk-q alpha) holds only that repo. Its first key that
// leaves the repo's own views (esc to home, 5 to Costs) builds nothing: its frame is the new place's
// breadcrumb and that it is reading, written before any file is read; every repo is read, and the place
// built, on a turn after that frame.
for (const [what, key, there, built] of [['esc to home', '\x1b', /^desk-q · \d\d:\d\d/, /delta/], ['5 to Costs', '5', /^desk-q › costs › alpha · /, /5 Costs/]]) {
  const S = heldScreen({ start: { kind: 'repo', slug: 'acme__alpha' }, word: 'alpha' });
  await until(() => !readsOut() && /ALPHA-1/.test(S.shown()));
  await new Promise((r) => setTimeout(r, 100));
  const others = () => fileReads.filter((p) => /acme__(beta|gamma|delta)/.test(p)).length;
  fileReads.length = 0;
  reading = true;
  let first = null;
  // The first frame written after the key (a write that homes the cursor; the tab's title is not one).
  S.o.onWrite = (s) => { if (s.includes('\x1b[H')) first ??= { text: s.split('\x1b[H').at(-1).replace(ANSI, ''), read: [...new Set(fileReads)] }; };
  S.i.write(key);
  await until(() => first != null, 1000);
  t(`DS-1526 AC2 scoped, ${what}: the key's frame is the new place, saying it is reading`, [there.test(first?.text ?? ''), first?.text.includes(READING) ?? false], [true, true]);
  t(`DS-1526 AC2 scoped, ${what}: no file was read before that frame`, first?.read ?? null, []);
  t(`DS-1526 AC2 scoped, ${what}: every repo is read after it, and the place drawn in its stead`,
    [await until(() => others() > 0 && built.test(S.shown()) && !S.shown().includes(READING)), there.test(S.shown())], [true, true]);
  reading = false;
  S.u.finish(0, () => {});
}

// DS-1526 AC3: Usage's account check is a process (desk-env logins check). The build that finds it due
// starts it on the turn after, never inside the build.
{
  const S = heldScreen({ start: { kind: 'overview', all: true } });
  await until(() => !readsOut() && /alpha/.test(S.shown()));
  buildSpawns.length = 0;
  spawns.length = 0;
  S.i.write('6');
  const checkRan = () => spawns.some((c) => /desk-env-cli\.mjs logins check --json$/.test(c));
  t('DS-1526 AC3 6 opens Usage, and its account check starts', [await until(checkRan), /6 Usage/.test(S.shown())], [true, true]);
  t('DS-1526 AC3 no build started it, or any other process', buildSpawns, []);
  S.u.finish(0, () => {});
}

// ---- the launcher's hold on the screen it entered before desk-q loaded -------------------------
const { enterEarly, LEAVE_SCREEN } = await import('../desk/bin/desk-q-start.mjs');
const term = () => { const i = new PassThrough(); Object.assign(i, { isTTY: true, raw: null, setRawMode(on) { this.raw = on; } }); return [i, { buf: '', write(s) { this.buf += s; } }]; };
const tick = () => new Promise((r) => setImmediate(r));
const realExit = process.exit;
let exited = null;
process.exit = (c) => { exited = c; };
try {
  const [i1, o1] = term();
  const hand1 = enterEarly('FRAME', i1, o1);
  i1.write('x');
  await tick();
  hand1();
  t('keys typed while the launcher holds the screen are read by the screen after it', [o1.buf.endsWith('FRAME'), i1.raw, String(i1.read() ?? ''), exited], [true, true, 'x', null]);
  for (const [what, act, code] of [['Ctrl-C', (i) => i.write('\x03'), 130], ['a closed terminal', () => process.emit('SIGHUP'), 129], ['a kill', () => process.emit('SIGTERM'), 143]]) {
    const [i, o] = term();
    exited = null;
    const hand = enterEarly('FRAME', i, o);
    act(i);
    await tick();
    hand();
    t(`${what} before desk-q has loaded leaves the screen and exits`, [exited, o.buf.endsWith(LEAVE_SCREEN), i.raw], [code, true, false]);
  }
} finally { process.exit = realExit; }

process.exit(fails ? 1 : 0);
