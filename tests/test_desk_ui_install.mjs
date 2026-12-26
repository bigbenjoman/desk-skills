// suite: desk-ui install and uninstall (the token file, the port check and the launchd job)
// layer: L3
// covers: desk/bin/desk-ui.mjs install.sh
// desk-ui.mjs install and install.sh --uninstall-ui on a throwaway HOME with a fake launchctl, which
// starts and stops the server itself on a test-only port. Nothing touches your real launchd,
// ~/.claude, ~/.config/desk or state.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { freePort } from './local-http.mjs';
import { installShFn } from './install-sh.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-ui.mjs');

const answers = (port) => new Promise((resolve) => { const c = connect({ host: '127.0.0.1', port }); c.once('connect', () => { c.destroy(); resolve(true); }); c.once('error', () => resolve(false)); });

const T = scratch('desk-ui-install-');
const PORT = await freePort();
const UID = process.getuid();
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'home', '.claude', 'desk'), DESK_CONFIG_ROOT: join(T, 'home', '.config', 'desk'),
  DESK_PLATFORM: 'darwin', DESK_UI_TEST_PORT: String(PORT), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
mkdirSync(join(T, 'bin'), { recursive: true });
mkdirSync(env.HOME, { recursive: true });
// launchd: `print` answers while loaded, with the server's pid, `bootstrap` starts the server
// (FAKE_OLD's script in its place, to stand in for an old one), `bootout` sends it SIGTERM without
// waiting for it to exit, and fails (as launchctl does, "No such process") when the job is not loaded.
// With a bsfail file, the next bootstrap removes it and fails with launchd's error 5.
const LAUNCHCTL = join(T, 'bin', 'launchctl');
writeFileSync(LAUNCHCTL, `#!/bin/sh
echo "$@" >> "${T}/launchctl.calls"
case "$1" in
  print) [ -f "${T}/loaded" ] || exit 113; [ -f "${T}/server.pid" ] && printf '\\tpid = %s\\n' "$(cat "${T}/server.pid")"; exit 0 ;;
  bootstrap) if [ -f "${T}/bsfail" ]; then rm -f "${T}/bsfail"; echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; fi
    : > "${T}/loaded"; node "\${FAKE_OLD:-${BIN}}" serve >> "${T}/server.out" 2>&1 & echo $! > "${T}/server.pid" ;;
  bootout) [ -f "${T}/loaded" ] || exit 3
    [ -f "${T}/server.pid" ] && kill "$(cat "${T}/server.pid")" 2>/dev/null; rm -f "${T}/loaded" "${T}/server.pid"; sleep 0.3 ;;
esac
`, { mode: 0o755 });
const strays = [];
process.on('exit', () => { for (const pid of [...strays, serverPid()]) { try { process.kill(pid, 'SIGKILL'); } catch { /* not running */ } } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const serverPid = () => { try { return Number(readFileSync(join(T, 'server.pid'), 'utf8')); } catch { return null; } };
const exitedPid = async (pid) => { for (let i = 0; pid && alive(pid) && i < 50; i++) await sleep(100); return !alive(pid); };

const calls = () => { try { return readFileSync(join(T, 'launchctl.calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
const clearCalls = () => writeFileSync(join(T, 'launchctl.calls'), '');
const install = (more = {}) => { const r = spawnSync('node', [BIN, 'install'], { env: { ...env, ...more }, encoding: 'utf8', timeout: 30000 }); return { code: r.status, out: r.stdout + r.stderr }; };
const TOKEN = join(env.DESK_CONFIG_ROOT, 'ui-token');
const PLIST = join(env.HOME, 'Library', 'LaunchAgents', 'com.desk-skills.ui.plist');

// State that must never change: a queue and a batch's state files.
mkdirSync(join(env.DESK_HOME, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(env.DESK_HOME, 'repos', 'acme__widgets', 'queue.json'), '{"version":1,"tickets":{}}');
mkdirSync(join(env.HOME, '.desk-autopilot', 'acme__widgets', 'parks'), { recursive: true });
writeFileSync(join(env.HOME, '.desk-autopilot', 'acme__widgets', 'parks', 'WID-1.json'), '{"question":"which?"}');
const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])) : []);
const state = () => [join(env.DESK_HOME, 'repos'), join(env.HOME, '.desk-autopilot', 'acme__widgets')].flatMap(walk).sort()
  .map((f) => `${f} ${createHash('sha256').update(readFileSync(f)).digest('hex')}`);

// ---- elsewhere than macOS, nothing is installed
const linux = install({ DESK_PLATFORM: 'linux' });
t('off macOS the install is skipped and touches nothing', [linux.code, /skipped/.test(linux.out), calls().length, existsSync(TOKEN)], [0, true, 0, false]);

// ---- AC8: another process on the port is reported, naming it, and the job is loaded all the same,
// so launchd starts the server once the port frees
const holder = createServer().listen(PORT, '127.0.0.1');
await new Promise((r) => holder.once('listening', r));
const clash = install();
t('AC8 another listener on the port is reported', clash.code, 3);
t('AC8 the message names the port', clash.out.includes(`port ${PORT}`) && /never moves to another port/.test(clash.out), true);
t('AC8 the job is loaded on its plist, though it was not before', [calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(PLIST), existsSync(join(T, 'loaded'))], [1, true, true]);
t('AC8 the server it starts exits while the port is held', await exitedPid(serverPid()), true);

// A repo whose dev-server ports reach this one, on a held port: the port is reported taken and the
// job left loaded (AC2), and the claim is named too, since the server refuses a claimed port.
const CLAIM = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__claims');
mkdirSync(CLAIM, { recursive: true });
writeFileSync(join(CLAIM, 'config.md'), `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${PORT}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
clearCalls();
const claimed = install();
t('AC2 a held port that is also claimed is reported taken, naming the claim, and the job left loaded', [claimed.code, /in use by another process/.test(claimed.out), /acme__claims's dev-server ports/.test(claimed.out), calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(join(T, 'loaded'))], [3, true, true, 1, true]);
await exitedPid(serverPid());
rmSync(CLAIM, { recursive: true, force: true });
await new Promise((r) => holder.close(r));
clearCalls();

// ---- AC9: with no token file, the install writes it for you alone and loads a job that answers
rmSync(TOKEN, { force: true }); // the refused install above wrote one
const before = state();
const first = install();
t('AC9 the install succeeds, writing the token', [first.code, first.out.includes('token written')], [0, true]);
t('AC9 the token file exists, readable only by you', [existsSync(TOKEN), existsSync(TOKEN) && (statSync(TOKEN).mode & 0o777).toString(8)], [true, '600']);
t('AC9 the token is 32 random bytes', /^[0-9a-f]{64}$/.test(readFileSync(TOKEN, 'utf8').trim()), true);
t('AC9 the launchd job is loaded from its plist', calls().includes(`bootstrap gui/${UID} ${PLIST}`), true);
t('AC9 and answers on 127.0.0.1', [await answers(PORT), first.out.includes(`answering on http://127.0.0.1:${PORT}`)], [true, true]);
const plist = existsSync(PLIST) ? readFileSync(PLIST, 'utf8') : '';
t('AC9 the job runs desk-ui serve, kept alive by launchd',
  [/<key>Label<\/key>\s*<string>com\.desk-skills\.ui<\/string>/.test(plist), /desk-ui\.mjs<\/string>\s*<string>serve<\/string>/.test(plist), /<key>KeepAlive<\/key>\s*<true\/>/.test(plist)], [true, true, true]);
t('the server runs with macOS\'s large-allocation cache off and a capped young generation',
  [/<key>MallocLargeCache<\/key>\s*<string>0<\/string>/.test(plist), /<string>--max-semi-space-size=8<\/string>\s*<string>[^<]*desk-ui\.mjs<\/string>/.test(plist)], [true, true]);
const token = readFileSync(TOKEN, 'utf8');

// Run again, the server it already runs is not a clash, and the token stays.
clearCalls();
const again = install();
t('a second install reloads its own server', [again.code, calls().filter((c) => /^(bootout|bootstrap) /.test(c)).map((c) => c.split(' ')[0])], [0, ['bootout', 'bootstrap']]);
t('a second install keeps the token', readFileSync(TOKEN, 'utf8'), token);
t('AC9 the install changes no queue or state file', state(), before);

clearCalls();
writeFileSync(join(T, 'bsfail'), '');
const retried = install({ DESK_BOOTSTRAP_BACKOFF_MS: '20' });
t('DS-1953 AC3 a first bootstrap that fails with error 5 is tried again, and the server answers',
  [retried.code, /bootstrap/.test(retried.out), calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(join(T, 'loaded')), await answers(PORT)], [0, false, 2, true, true]);

// ---- an old server that is slow to stop. Each stand-in holds the port, and on SIGTERM blocks its
// event loop for FAKE_HOLD_MS before exiting, as a model build does, or with -1 never exits.
mkdirSync(join(T, 'old'), { recursive: true });
const OLD_UI = join(T, 'old', 'desk-ui.mjs');
const NOT_UI = join(T, 'old', 'other.mjs');
const standIn = `import { createServer } from 'node:net';
const hold = Number(process.env.FAKE_HOLD_MS);
createServer().listen(Number(process.env.DESK_UI_TEST_PORT), '127.0.0.1');
process.on('SIGTERM', () => { if (hold < 0) return; const end = Date.now() + hold; while (Date.now() < end); process.exit(0); });
`;
writeFileSync(OLD_UI, standIn);
writeFileSync(NOT_UI, standIn);
// Replaces the job's server with `script`, loaded as launchd would have it, and checks the stand-in
// is the one holding the port, so a check below never passes on a server left over from before.
const runOld = async (script, holdMs) => {
  spawnSync(LAUNCHCTL, ['bootout', `gui/${UID}/com.desk-skills.ui`]);
  const gone = await exitedPid(serverPid());
  for (let i = 0; i < 50 && (await answers(PORT)); i++) await sleep(100);
  const freed = !(await answers(PORT));
  spawnSync(LAUNCHCTL, ['bootstrap', `gui/${UID}`, PLIST], { env: { ...process.env, ...env, FAKE_OLD: script, FAKE_HOLD_MS: String(holdMs) } });
  const pid = serverPid();
  strays.push(pid);
  for (let i = 0; i < 50 && !(await answers(PORT)); i++) await sleep(100);
  t(`the stand-in ${script.split('/').pop()} holds the port, the server before it gone`, [gone, freed, alive(pid), await answers(PORT)], [true, true, true, true]);
  clearCalls();
  return pid;
};

// AC1: the old server holds the port for 5 s after it is told to stop, longer than install's ~3 s
// port poll, so only the wait for the job's pid lets the install succeed.
const slow = await runOld(OLD_UI, 5000);
const slowRun = install();
t('AC1 an install over a server slow to stop succeeds', [slowRun.code, slowRun.out.includes(`answering on http://127.0.0.1:${PORT}`)], [0, true]);
t('AC1 the old server exited by itself, and the new one answers', [alive(slow), /killing/.test(slowRun.out), serverPid() !== slow, await answers(PORT)], [false, false, true, true]);

// AC3: an old desk-ui server that never exits is killed once the limit passes, and the install goes on.
const stuck = await runOld(OLD_UI, -1);
const stuckRun = install({ DESK_UI_TEST_STOP_MS: '1500' });
t('AC3 an install over a desk-ui server that never stops kills it and succeeds', [stuckRun.code, stuckRun.out.includes(`pid ${stuck}`) && /killing it/.test(stuckRun.out)], [0, true]);
t('AC3 the stuck server is gone, and the new one answers', [alive(stuck), serverPid() !== stuck, await answers(PORT)], [false, true, true]);

// AC3: the job's pid now running something that is not desk-ui is never killed. It holds the port,
// so the install reports the port taken and leaves the job loaded (AC2).
const other = await runOld(NOT_UI, -1);
const otherRun = install({ DESK_UI_TEST_STOP_MS: '1500' });
t('AC3 a process that is not desk-ui is never killed', [otherRun.code, alive(other), /killing/.test(otherRun.out)], [3, true, false]);
t('AC2 the port is reported taken and the job left loaded', [otherRun.out.includes(`port ${PORT}`), calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(join(T, 'loaded'))], [true, 1, true]);
await exitedPid(serverPid());
process.kill(other, 'SIGKILL');
await exitedPid(other);
clearCalls();
t('after them, an install starts the server again', [install().code, await answers(PORT)], [0, true]);

// ---- AC10: install.sh --uninstall-ui unloads the job and removes its plist, and nothing else
clearCalls();
const un = spawnSync('bash', [join(ROOT, 'install.sh'), '--uninstall-ui'], { env, encoding: 'utf8', timeout: 30000 });
t('AC10 install.sh --uninstall-ui succeeds', [un.status, /removed com\.desk-skills\.ui/.test(un.stdout)], [0, true]);
t('AC10 the launchd job is unloaded', calls().includes(`bootout gui/${UID}/com.desk-skills.ui`), true);
t('AC10 its plist is removed', existsSync(PLIST), false);
t('AC10 the server no longer answers', await answers(PORT), false);
t('AC10 no queue or state file changes', state(), before);
t('AC10 the token file stays', readFileSync(TOKEN, 'utf8'), token);
const twice = spawnSync('bash', [join(ROOT, 'install.sh'), '--uninstall-ui'], { env, encoding: 'utf8', timeout: 30000 });
t('uninstalling again says it was not installed', [twice.status, /was not installed/.test(twice.stdout)], [0, true]);

t('install.sh --help lists --uninstall-ui', spawnSync('bash', [join(ROOT, 'install.sh'), '--help'], { env, encoding: 'utf8' }).stdout.includes('--uninstall-ui'), true);

// install.sh's own functions, taken from it and run under its shell options with its output helpers
// stubbed: the install step on macOS, and what --rollback does about the job. DESKDIR's bin is this
// checkout's desk/bin.
const DESKDIR = join(T, 'deskdir');
mkdirSync(DESKDIR, { recursive: true });
symlinkSync(join(ROOT, 'desk', 'bin'), join(DESKDIR, 'bin'));
const shFn = installShFn(ROOT, { ...env, DESKDIR, OS: 'mac' });
clearCalls();
const offMac = shFn('install_desk_ui', { OS: 'linux' });
t('install.sh skips the server off macOS', [offMac.code, /^note: skipped/m.test(offMac.out), calls().length], [0, true, 0]);
const onMac = shFn('install_desk_ui');
t('install.sh loads the server on macOS', [onMac.code, /^ok: desk-ui: com\.desk-skills\.ui loaded and answering/m.test(onMac.out), calls().includes(`bootstrap gui/${UID} ${PLIST}`), existsSync(PLIST)], [0, true, true, true]);
t('and it answers', await answers(PORT), true);
spawnSync(join(T, 'bin', 'launchctl'), ['bootout', `gui/${UID}/com.desk-skills.ui`]); // stop ours; its plist stays
const holder2 = createServer().listen(PORT, '127.0.0.1');
await new Promise((r) => holder2.once('listening', r));
clearCalls();
const shClash = shFn('install_desk_ui');
t('AC8 install.sh warns naming the port and carries on with the rest of the install', [shClash.code, /^warn: the desk-ui server was not started/m.test(shClash.out), shClash.out.includes(`port ${PORT}`)], [0, true, true]);
t('AC8 and loads the job, which starts the server once the port frees', [calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(join(T, 'loaded'))], [1, true]);
await exitedPid(serverPid());
await new Promise((r) => holder2.close(r));
spawnSync(LAUNCHCTL, ['bootout', `gui/${UID}/com.desk-skills.ui`]);

// --rollback: onto a release with the server the job stays; onto one without it, the job goes.
clearCalls();
const keep = shFn('ui_after_rollback');
t('a rollback onto a release with desk-ui leaves the job', [keep.code, existsSync(PLIST), calls().length], [0, true, 0]);
const OLD = join(T, 'olddesk');
mkdirSync(join(OLD, 'bin'), { recursive: true });
// The job is not loaded here (booted out above, and its plist left), so the bootout
// fails, as launchctl's does: the plist must still go and the rollback must not fail.
const gone = shFn('ui_after_rollback', { DESKDIR: OLD });
t('a rollback onto a release without desk-ui removes its plist, even with the job not loaded', [gone.code, calls().includes(`bootout gui/${UID}/com.desk-skills.ui`), existsSync(PLIST), /removed com\.desk-skills\.ui/.test(gone.out)], [0, true, false, true]);
t('and changes no queue or state file', state(), before);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
