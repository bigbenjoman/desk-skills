// suite: desk-ptyd install and uninstall (node-pty from the lockfile, a failed build, the launchd job)
// layer: L3
// covers: desk/bin/desk-ptyd.mjs install.sh
// desk-ptyd.mjs install, install.sh's install_desk_ptyd and install.sh --uninstall(-ui) on a throwaway
// HOME with a fake launchctl and a fake npm: `npm ci` writes a stand-in node-pty, or fails as a native
// build does where FAKE_NPM_FAIL is set. Nothing touches your real launchd, ~/.claude or state.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { installShFn } from './install-sh.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PTYD = join(ROOT, 'desk', 'bin', 'desk-ptyd.mjs');

const T = scratch('desk-ptyd-install-');
const UID = process.getuid();
const H = join(T, 'home');
const DH = join(H, '.claude', 'desk');
const env = { HOME: H, DESK_HOME: DH, DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_PLATFORM: 'darwin', DESK_BOOTSTRAP_BACKOFF_MS: '20', PATH: `${join(T, 'bin')}:${process.env.PATH}` };
mkdirSync(join(T, 'bin'), { recursive: true });
mkdirSync(H, { recursive: true });
// launchd, one job per label: `print` answers while loaded, `bootstrap` loads, `bootout` unloads and
// fails when not loaded. With N in linger.n, a bootout returns while the job is still torn down: the next
// N prints still find it. With N in bsfail, the next N bootstraps fail with launchd's error 5.
writeFileSync(join(T, 'bin', 'launchctl'), `#!/bin/sh
echo "$@" >> "${T}/launchctl.calls"
case "$1" in
  print) [ -f "${T}/loaded.\${2##*/}" ] || exit 113
    [ -f "${T}/linger" ] || exit 0
    n=$(cat "${T}/linger")
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${T}/linger"; else rm -f "${T}/linger" "${T}/loaded.\${2##*/}"; exit 113; fi ;;
  bootstrap) n=$(cat "${T}/bsfail" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${T}/bsfail"; echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; fi
    l="\${3##*/}"; : > "${T}/loaded.\${l%.plist}" ;;
  bootout) [ -f "${T}/loaded.\${2##*/}" ] || exit 3
    if [ -f "${T}/linger.n" ]; then mv "${T}/linger.n" "${T}/linger"; else rm -f "${T}/loaded.\${2##*/}"; fi ;;
esac
`, { mode: 0o755 });
const LOADED = join(T, 'loaded.com.desk-skills.ptyd');
// npm ci: a stand-in node-pty in its folder, or a native build that fails. Like the real one with its
// install script skipped, it starts programs through a spawn-helper left at mode 644; with
// FAKE_NPM_BAD_HELPER that helper runs nothing, whatever its mode.
const HELPER = join('node_modules', 'node-pty', 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
writeFileSync(join(T, 'node-pty.js'), `const { accessSync, constants } = require('node:fs');
const { spawn } = require('node:child_process');
const helper = require('node:path').join(__dirname, 'prebuilds', process.platform + '-' + process.arch, 'spawn-helper');
exports.spawn = (file, args) => {
  try { accessSync(helper, constants.X_OK); } catch { throw new Error('posix_spawnp failed.'); }
  const c = spawn(helper, [file, ...args]);
  return { pid: c.pid, onData: (f) => c.stdout.on('data', (d) => f(String(d))), onExit: (f) => c.on('close', (exitCode) => f({ exitCode })) };
};
`);
writeFileSync(join(T, 'bin', 'npm'), `#!/bin/sh
echo "npm $*" >> "${T}/npm.calls"
[ "$1" = ci ] || exit 1
if [ -n "$FAKE_NPM_FAIL" ]; then echo "gyp ERR! build error" >&2; exit 1; fi
mkdir -p "$(dirname "${HELPER}")"
echo '{"name":"node-pty","main":"index.js"}' > node_modules/node-pty/package.json
cp "${T}/node-pty.js" node_modules/node-pty/index.js
if [ -n "$FAKE_NPM_BAD_HELPER" ]; then printf '#!/bin/sh\\nexit 1\\n' > "${HELPER}"; else printf '#!/bin/sh\\nexec "$@"\\n' > "${HELPER}"; fi
chmod 644 "${HELPER}"
`, { mode: 0o755 });

const read = (f) => { try { return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
const calls = () => read(join(T, 'launchctl.calls'));
const clear = () => { writeFileSync(join(T, 'launchctl.calls'), ''); writeFileSync(join(T, 'npm.calls'), ''); };
const PLIST = join(H, 'Library', 'LaunchAgents', 'com.desk-skills.ptyd.plist');
const PTYDIR = join(DH, 'ptyd');
const SRC = join(ROOT, 'desk', 'ptyd');

// install.sh's own function, taken from it and run under its shell options with its helpers stubbed.
// DESKDIR's bin is this checkout's desk/bin.
const DESKDIR = join(T, 'deskdir');
mkdirSync(DESKDIR, { recursive: true });
symlinkSync(join(ROOT, 'desk', 'bin'), join(DESKDIR, 'bin'));
const shFn = installShFn(ROOT, { ...env, DESKDIR: DH, SRC: ROOT, OS: 'mac' }, 60000);
// DESKDIR for install_desk_ptyd is DESK_HOME, so the build lands where the daemon loads it from.
mkdirSync(DH, { recursive: true });
symlinkSync(join(ROOT, 'desk', 'bin'), join(DH, 'bin'));

// ---- off macOS, nothing is installed
clear();
const linux = shFn('install_desk_ptyd', { OS: 'linux' });
t('off macOS install.sh skips the daemon', [linux.code, /^note: skipped/m.test(linux.out), calls().length, read(join(T, 'npm.calls')).length], [0, true, 0, 0]);

// ---- AC5: node-pty's native module fails to build: a warning, exit 0, terminals unavailable
clear();
const failed = shFn('install_desk_ptyd', { FAKE_NPM_FAIL: '1' });
t('AC5 install.sh carries on: its step exits 0', failed.code, 0);
t('AC5 with a warning that terminals are unavailable and the rest of Desk works', /^warn: Desk's terminals are unavailable; the rest of Desk works/m.test(failed.out), true);
t('AC5 the warning names the build log', failed.out.includes('ptyd-build.log'), true);
t('AC5 npm ci ran on the lockfile', read(join(T, 'npm.calls')), ['npm ci --no-audit --no-fund']);
t('AC5 no job is loaded and no plist written', [calls().filter((c) => c.startsWith('bootstrap')).length, existsSync(PLIST), existsSync(PTYDIR)], [0, false, false]);
t('AC5 the build log holds the build error', readFileSync(join(H, '.desk-autopilot', 'ui', 'ptyd-build.log'), 'utf8').includes('gyp ERR! build error'), true);
const serve = spawnSync('node', [PTYD, 'serve'], { env, encoding: 'utf8', timeout: 10000 });
t('AC5 the daemon, started anyway, exits saying terminals are unavailable', [serve.status, /terminals are unavailable/.test(serve.stderr)], [4, true]);
const noNpm = shFn('install_desk_ptyd', { PATH: '/usr/bin:/bin' });
t('with no npm install.sh warns and carries on', [noNpm.code, /^warn: Desk's terminals are unavailable: npm is not on PATH/m.test(noNpm.out)], [0, true]);

// ---- a build that works loads the job; the same lockfile again changes nothing
clear();
const good = shFn('install_desk_ptyd');
t('install.sh installs node-pty and loads the job', [good.code, /^ok: desk-ptyd: com\.desk-skills\.ptyd loaded/m.test(good.out), calls().includes(`bootstrap gui/${UID} ${PLIST}`)], [0, true, true]);
t('node-pty lands in ~/.claude/desk/ptyd, stamped', [existsSync(join(PTYDIR, 'node_modules', 'node-pty', 'index.js')), existsSync(join(PTYDIR, 'source-hash'))], [true, true]);
const plist = existsSync(PLIST) ? readFileSync(PLIST, 'utf8') : '';
t('the job runs desk-ptyd serve, kept alive by launchd',
  [/<key>Label<\/key>\s*<string>com\.desk-skills\.ptyd<\/string>/.test(plist), /desk-ptyd\.mjs<\/string>\s*<string>serve<\/string>/.test(plist), /<key>KeepAlive<\/key>\s*<true\/>/.test(plist)], [true, true, true]);
clear();
const again = shFn('install_desk_ptyd');
t('again: no rebuild, and the running daemon (and its terminals) is not restarted',
  [again.code, /already running/.test(again.out), read(join(T, 'npm.calls')).length, calls().filter((c) => /^(bootout|bootstrap) /.test(c)).length], [0, true, 0, 0]);

// ---- DS-1985: node-pty's helper is executable however npm left it, and a copy is proved by starting a program
const mode = () => (statSync(join(PTYDIR, HELPER)).mode & 0o777).toString(8);
const echo = () => spawnSync('node', ['-e', 'require(process.argv[1]).spawn("/bin/echo", ["started"]).onData((d) => process.stdout.write(d))', join(PTYDIR, 'node_modules', 'node-pty')], { encoding: 'utf8', timeout: 10000 }).stdout.trim();
t('DS-1985 AC1 with npm skipping node-pty\'s install script, the installed copy starts a program', [mode(), echo()], ['755', 'started']);
chmodSync(join(PTYDIR, HELPER), 0o644);
clear();
const repaired = shFn('install_desk_ptyd');
t('DS-1985 AC3 an unchanged copy whose helper is not executable is repaired, with no rebuild and no restart',
  [repaired.code, /repaired node-pty/.test(repaired.out), mode(), echo(), read(join(T, 'npm.calls')).length, calls().filter((c) => /^(bootout|bootstrap) /.test(c)).length], [0, true, '755', 'started', 0, 0]);
writeFileSync(join(PTYDIR, HELPER), '#!/bin/sh\nexit 1\n');
clear();
const rebuilt = shFn('install_desk_ptyd');
t('DS-1985 AC3 one that still cannot start a program is built again, though its source has not changed', [rebuilt.code, echo(), read(join(T, 'npm.calls')).length], [0, 'started', 1]);

// ---- a changed plist (another PATH) reloads the job, though launchd is slow to unload the old
// one or refuses a bootstrap
const reload = (dir) => { clear(); return spawnSync('node', [PTYD, 'install', '--src', SRC], { env: { ...env, PATH: `${env.PATH}:${join(T, dir)}` }, encoding: 'utf8', timeout: 60000 }); };
const verbs = () => calls().map((c) => c.split(' ')[0]);
writeFileSync(join(T, 'bsfail'), '1');
const retried = reload('path1');
t('DS-1953 AC1 a first bootstrap that fails with error 5 is tried again, and the job is loaded',
  [retried.status, /com\.desk-skills\.ptyd loaded/.test(retried.stdout), retried.stderr, existsSync(LOADED), verbs().filter((v) => v === 'bootstrap').length], [0, true, '', true, 2]);
writeFileSync(join(T, 'linger.n'), '2');
const slow = reload('path2');
t('DS-1953 AC2 the first bootstrap waits until launchd no longer reports the old job',
  [slow.status, verbs().slice(verbs().indexOf('bootout')), existsSync(LOADED)], [0, ['bootout', 'print', 'print', 'print', 'bootstrap'], true]);
writeFileSync(join(T, 'bsfail'), '99');
const refused = reload('path3');
t('DS-1953 AC4 a bootstrap launchd always refuses is tried four times, then exits 1 with launchd\'s error',
  [refused.status, /Bootstrap failed: 5: Input\/output error/.test(refused.stderr), refused.stdout, verbs().filter((v) => v === 'bootstrap').length], [1, true, '', 4]);
writeFileSync(join(T, 'bsfail'), '0');
t('DS-1953 AC4 and the next install loads it', [shFn('install_desk_ptyd').code, existsSync(LOADED)], [0, true]);

// A changed lockfile whose build fails keeps the previous node-pty and the running job.
const SRC2 = join(T, 'src2');
mkdirSync(SRC2, { recursive: true });
writeFileSync(join(SRC2, 'package.json'), readFileSync(join(SRC, 'package.json'), 'utf8').replace('"private": true', '"private": true, "version": "0.0.1"'));
writeFileSync(join(SRC2, 'package-lock.json'), readFileSync(join(SRC, 'package-lock.json')));
clear();
const keep = spawnSync('node', [PTYD, 'install', '--src', SRC2], { env: { ...env, FAKE_NPM_FAIL: '1' }, encoding: 'utf8', timeout: 60000 });
t('a failed rebuild keeps the previous node-pty and says so', [keep.status, /previous install is still in use/.test(keep.stderr), existsSync(join(PTYDIR, 'node_modules', 'node-pty', 'index.js'))], [1, true, true]);
t('and leaves the job running', [existsSync(LOADED), calls().filter((c) => c.startsWith('bootout')).length], [true, 0]);

clear();
const refusedBuild = spawnSync('node', [PTYD, 'install', '--src', SRC2], { env: { ...env, FAKE_NPM_BAD_HELPER: '1' }, encoding: 'utf8', timeout: 60000 });
t('DS-1985 AC2 a new build that cannot start a program is refused, saying why, and the working copy stays',
  [refusedBuild.status, /node-pty can't start a program: \/bin\/echo gave no output \(exit 1\)/.test(refusedBuild.stderr), /previous install is still in use/.test(refusedBuild.stderr), read(join(T, 'npm.calls')).length, echo(), existsSync(`${PTYDIR}.build`)],
  [1, true, true, 1, 'started', false]);

// ---- AC6: install.sh --uninstall unloads the job and removes its plist
clear();
const un = spawnSync('bash', [join(ROOT, 'install.sh'), '--uninstall'], { env, encoding: 'utf8', timeout: 60000 });
t('AC6 install.sh --uninstall succeeds', [un.status, /removed com\.desk-skills\.ptyd/.test(un.stdout)], [0, true]);
t('AC6 its launchd job is unloaded', calls().includes(`bootout gui/${UID}/com.desk-skills.ptyd`), true);
t('AC6 its plist is removed, and node-pty with it', [existsSync(PLIST), existsSync(PTYDIR), existsSync(LOADED)], [false, false, false]);
const twice = spawnSync('bash', [join(ROOT, 'install.sh'), '--uninstall-ui'], { env, encoding: 'utf8', timeout: 60000 });
t('uninstalling again says it was not installed', [twice.status, /com\.desk-skills\.ptyd was not installed/.test(twice.stdout)], [0, true]);

// ---- --rollback onto a release without the daemon removes its job
writeFileSync(PLIST, plist);
clear();
const kept = shFn('ui_after_rollback', { DESKDIR: DESKDIR });
t('a rollback onto a release with desk-ptyd leaves its job', [kept.code, existsSync(PLIST)], [0, true]);
const OLD = join(T, 'olddesk');
mkdirSync(join(OLD, 'bin'), { recursive: true });
writeFileSync(join(OLD, 'bin', 'desk-ui.mjs'), '');
const gone = shFn('ui_after_rollback', { DESKDIR: OLD });
t('a rollback onto a release without desk-ptyd removes its plist', [gone.code, calls().includes(`bootout gui/${UID}/com.desk-skills.ptyd`), existsSync(PLIST), /removed com\.desk-skills\.ptyd/.test(gone.out)], [0, true, false, true]);

t('install.sh --help says --uninstall removes the pty daemon', /--uninstall {4}stops the desk app's server and its pty daemon/.test(spawnSync('bash', [join(ROOT, 'install.sh'), '--help'], { env, encoding: 'utf8' }).stdout), true);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
