// suite: run-by: who runs a batch (§3b Batches run by), at setup and at Stage 4
// layer: L2
// run-by.mjs against a fixture config (DESK_CONFIG), a fake supervisor.mjs (DESK_SUPERVISOR_MJS) that
// keeps the agent's state in a file and fails a command on request, and a fake platform
// (DESK_PLATFORM), and a fake systemctl on PATH that answers only while $T/systemd exists. Nothing
// touches launchd, systemd or your real state.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { stablePath } from '../desk/bin/desk-env.mjs';
import { plist } from '../desk/bin/installed.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'run-by.mjs');
const T = realpathSync(scratch('run-by-'));
const ROOT = join(T, 'repo');
mkdirSync(ROOT, { recursive: true });

// The fake: `state` holds none, installed or loaded, and `every` the agent's interval (180 unless an
// install passed --interval); `<sub>.exit` makes that command fail with that code, and a failed
// install leaves the agent installed but not loaded, as a failed bootstrap does.
const FAKE = join(T, 'supervisor.mjs');
writeFileSync(FAKE, `import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const dir = ${JSON.stringify(T)};
const [sub, ...args] = process.argv.slice(2);
const file = join(dir, 'state');
const state = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'none';
const every = existsSync(join(dir, 'every')) ? readFileSync(join(dir, 'every'), 'utf8').trim() : '180';
appendFileSync(join(dir, 'calls'), [sub, ...args].join(' ') + '\\n');
const fail = join(dir, sub + '.exit');
if (sub === 'install') {
  const i = args.indexOf('--interval');
  writeFileSync(join(dir, 'every'), i < 0 ? '180' : args[i + 1]);
  writeFileSync(join(dir, 'install.path'), process.env.PATH ?? '');
  if (existsSync(fail)) { writeFileSync(file, 'installed'); console.error('supervisor: launchctl bootstrap failed: Bootstrap failed: 5: Input/output error'); process.exit(Number(readFileSync(fail, 'utf8'))); }
  writeFileSync(file, 'loaded');
  console.log('supervisor: installed com.desk-skills.supervisor.acme__repo: a pass every 180s');
} else if (sub === 'uninstall') {
  writeFileSync(file, 'none');
} else if (sub === 'status') {
  console.log('agent: com.desk-skills.supervisor.acme__repo ' + (state === 'none' ? 'not installed' : 'installed (every ' + every + 's), ' + (state === 'loaded' ? 'loaded' : 'not loaded')));
  process.exitCode = state === 'loaded' ? 0 : 1;
}
`);

// The mirror's fake service install: logs each call to mirror.calls and answers with a fixed result,
// which ensure passes on as `mirror`. Whether a second install changes anything is test_mirror's.
const MIRROR = join(T, 'mirror.mjs');
writeFileSync(MIRROR, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(T, 'mirror.calls'))}, process.argv.slice(2).join(' ') + '\\n');
console.log(JSON.stringify({ ok: true, installed: true, line: 'fake install' }));
`);
const mirrorCalls = () => (existsSync(join(T, 'mirror.calls')) ? readFileSync(join(T, 'mirror.calls'), 'utf8').trim().split('\n').join(' ') : '');

// systemctl --user answers while `systemd` exists, as a WSL computer with systemd=true does.
const FAKES = join(T, 'fakes');
mkdirSync(FAKES);
writeFileSync(join(FAKES, 'systemctl'), `#!/bin/sh\necho "$@" >> ${JSON.stringify(join(T, 'systemctl.calls'))}\n[ -f ${JSON.stringify(join(T, 'systemd'))} ] || { echo "Failed to connect to bus: No medium found" >&2; exit 1; }\n`, { mode: 0o755 });
const systemd = (on) => (on ? writeFileSync(join(T, 'systemd'), '') : rmSync(join(T, 'systemd'), { force: true }));

const CFG = join(T, 'config.md');
const config = (runBy) => writeFileSync(CFG, `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${ROOT}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n'
  + (runBy == null ? '' : `| Batches run by | \`supervisor\` | ${runBy} |\n`));
const setState = (s, every = '180') => { writeFileSync(join(T, 'state'), s); writeFileSync(join(T, 'every'), every); };
const failing = (sub, code) => (code == null ? rmSync(join(T, `${sub}.exit`), { force: true }) : writeFileSync(join(T, `${sub}.exit`), String(code)));
const calls = () => (existsSync(join(T, 'calls')) ? readFileSync(join(T, 'calls'), 'utf8').trim().split('\n').join(' ') : '');
const run = (cmd, platform = 'darwin') => {
  rmSync(join(T, 'calls'), { force: true });
  const p = spawnSync(process.execPath, [BIN, cmd], { cwd: ROOT, encoding: 'utf8',
    env: { PATH: `${FAKES}:${process.env.PATH}`, HOME: join(T, 'home'), DESK_CONFIG: CFG, DESK_MACHINE: join(T, 'none.md'), DESK_REPO_DIR: ROOT,
      DESK_REPO_OVERRIDE: 'acme/repo', DESK_SUPERVISOR_MJS: FAKE, DESK_MIRROR_MJS: MIRROR, DESK_PLATFORM: platform } });
  let out = null;
  try { out = JSON.parse(p.stdout); } catch { out = { raw: p.stdout, err: p.stderr }; }
  return { code: p.status, out, calls: calls() };
};

// AC1: macOS offers the row, supervisor recommended, session the other value.
config('`TODO`');
let r = run('offer');
t('AC1 macOS asks', r.out.ask, true);
t('AC1 supervisor is recommended', r.out.recommended, 'supervisor');
t('AC1 the values are supervisor and session', r.out.options?.join(' '), 'supervisor session');
t('AC1 offering touches no supervisor', r.calls, '');

// AC2: elsewhere it records session and says why in one line.
r = run('offer', 'win32');
t('AC2 neither macOS nor Linux does not ask', r.out.ask, false);
t('AC2 records session', r.out.value, 'session');
t('AC2 says the supervisor needs launchd or systemd', /needs macOS launchd or Linux systemd/.test(r.out.line) && !r.out.line.includes('\n'), true);

// #735: Linux offers the row when systemctl --user answers, and records session when it does not.
systemd(true);
r = run('offer', 'linux');
t('#735 Linux with systemd asks', `${r.out.ask} ${r.out.recommended} ${r.out.options?.join(' ')}`, 'true supervisor supervisor session');
systemd(false);
r = run('offer', 'linux');
t('#735 Linux without systemd records session', `${r.out.ask} ${r.out.value}`, 'false session');
t('#735 and says systemctl --user does not answer, in one line', /systemctl --user/.test(r.out.line) && !r.out.line.includes('\n'), true);

// AC3: setup's ensure after a supervisor answer installs and loads it.
config('`supervisor`');
setState('none'); failing('install', null);
r = run('ensure');
t('AC3 ensure installs', `${r.code} ${r.out.ok} ${r.out.installed}`, '0 true true');
t('AC3 status, install, status', r.calls, 'status install status');
t('AC3 the agent is loaded', readFileSync(join(T, 'state'), 'utf8'), 'loaded');
t('DS-1249 AC8 ensure installs the mirror service beside it, and answers with its result', `${JSON.stringify(r.out.mirror)} ${mirrorCalls()}`, '{"ok":true,"installed":true,"line":"fake install"} install');
r = run('ensure');
t('DS-1249 AC8 every ensure of a loaded supervisor asks the mirror install again', `${r.code} ${r.out.installed} ${mirrorCalls()}`, '0 false install install');
failing('install', 2); setState('none'); rmSync(join(T, 'mirror.calls'), { force: true });
r = run('ensure');
t('DS-1249 AC8 a supervisor that fails to install installs no mirror', `${r.code} ${r.out.mirror} ${mirrorCalls()}`, '11 undefined ');
failing('install', null);

// DS-1525 AC3: a loaded agent whose plist PATH names a release folder is rewritten, its PATH through
// ~/.claude/desk/bin; one whose PATH names none is left as it is.
const DESK = join(T, 'home', '.claude', 'desk');
const slug = 'acme__repo';
const PLIST = join(T, 'home', 'Library', 'LaunchAgents', `com.desk-skills.supervisor.${slug}.plist`);
mkdirSync(dirname(PLIST), { recursive: true });
const agentPlist = (path) => writeFileSync(PLIST, plist({ Label: `com.desk-skills.supervisor.${slug}`, WorkingDirectory: ROOT, EnvironmentVariables: { PATH: path, DESK_REPO_DIR: ROOT } }));
agentPlist(`${DESK}/releases/r1/bin/gh-shim:/usr/bin:/bin`); setState('loaded', '300');
r = run('ensure');
t('DS-1525 AC3 ensure rewrites a loaded agent whose PATH names a release folder, keeping its interval', `${r.code} ${r.out.ok} ${r.out.rewritten} ${r.calls}`, '0 true true status install --reload --interval 300');
t('DS-1525 AC3 the rewrite\'s PATH names ~/.claude/desk/bin, not the release folder', readFileSync(join(T, 'install.path'), 'utf8'), `${DESK}/bin/gh-shim:/usr/bin:/bin`);
agentPlist(`${DESK}/bin/gh-shim:/usr/bin:/bin`);
r = run('ensure');
t('DS-1525 AC3 a loaded agent whose PATH names no release folder is left as it is', `${r.code} ${r.out.rewritten} ${r.calls}`, '0 undefined status');
rmSync(PLIST);
t('DS-1525 AC3 stablePath names each release folder through the stable bin, once, and leaves the rest',
  stablePath('/h/releases/r1/bin/gh-shim:/h/bin/gh-shim:/h/releases/r2/bin:/h/releases/r1/lib:/usr/bin', '/h'), '/h/bin/gh-shim:/h/bin:/h/releases/r1/lib:/usr/bin');

// AC4: supervisor row, already loaded: handed over, nothing installed.
setState('loaded');
r = run('stage4');
t('AC4 handed to the supervisor', `${r.code} ${r.out.by}`, '0 supervisor');
t('AC4 no install', r.calls, 'status');

// AC5: supervisor row, not installed or not loaded: installed without asking, then handed over.
for (const [s, want] of [['none', 'status install status'], ['installed', 'status install --interval 180 status']]) {
  setState(s);
  r = run('stage4');
  t(`AC5 ${s}: handed to the supervisor`, `${r.code} ${r.out.by} ${r.out.installed}`, '0 supervisor true');
  t(`AC5 ${s}: installed it`, r.calls, want);
}
// An agent installed but not loaded keeps its own interval when it is installed again.
setState('installed', '600');
r = run('stage4');
t('AC5 installed: keeps its interval', `${r.out.by} ${r.calls} ${readFileSync(join(T, 'every'), 'utf8')}`, 'supervisor status install --interval 600 status 600');

// AC6: supervisor row, install fails: the session runs it, with the error and the retry command.
setState('none'); failing('install', 1);
r = run('stage4');
t('AC6 exits 11', r.code, 11);
t('AC6 runs in the session', r.out.by, 'session');
t('AC6 gives the install error', /Bootstrap failed: 5/.test(r.out.error ?? ''), true);
t('AC6 gives the retry command', r.out.retry, `node ~/.claude/desk/bin/supervisor.mjs install (run in ${ROOT})`);
t('AC6 a failed fresh install leaves no agent behind', `${r.calls} ${readFileSync(join(T, 'state'), 'utf8')}`, 'status install uninstall none');
// One installed before the failed install stays installed.
setState('installed');
r = run('stage4');
t('AC6 installed before: still installed', `${r.code} ${r.out.by} ${r.calls} ${readFileSync(join(T, 'state'), 'utf8')}`, '11 session status install --interval 180 installed');
failing('install', null);

// AC7: session row runs in the session, installed or not, without asking the supervisor.
config('`session`');
for (const s of ['loaded', 'none']) {
  setState(s);
  r = run('stage4');
  t(`AC7 ${s}: runs in the session`, `${r.code} ${r.out.by} ${r.out.note}`, '0 session null');
  t(`AC7 ${s}: touches no supervisor`, r.calls, '');
}

// DS-1440 AC1: no row (or TODO) where a supervisor can run hands the batch to it, installing it if
// it is not, and says the row is unset and /desk-setup can set it.
for (const [name, v] of [['no row', null], ['TODO', '`TODO`']]) {
  config(v);
  setState('loaded');
  r = run('stage4');
  t(`DS-1440 AC1 ${name} on macOS, loaded: handed to the supervisor`, `${r.code} ${r.out.by} ${r.out.installed} ${r.calls}`, '0 supervisor false status');
  t(`DS-1440 AC1 ${name}: says the row is unset and /desk-setup can set it`, /not set.*supervisor runs this batch.*\/desk-setup can set it/.test(r.out.note ?? ''), true);
  setState('none');
  r = run('stage4');
  t(`DS-1440 AC1 ${name} on macOS, not installed: installed, then handed over`, `${r.code} ${r.out.by} ${r.out.installed} ${r.calls}`, '0 supervisor true status install status');
  t(`DS-1440 AC1 ${name}: the note says both`, /not set.*; the supervisor was not installed/.test(r.out.note ?? ''), true);
}
config(null);
systemd(true); setState('none');
r = run('stage4', 'linux');
t('DS-1440 AC1 no row on Linux with systemd: installed, then handed over', `${r.code} ${r.out.by} ${r.out.installed} ${r.calls}`, '0 supervisor true status install status');
failing('install', 1); setState('none');
r = run('stage4');
t('DS-1440 AC1 no row, install fails: the session runs it, exit 11 with the retry', `${r.code} ${r.out.by} ${!!r.out.retry}`, '11 session true');
failing('install', null);

// DS-1440 AC2: no row where no supervisor can run: the session, with the reason, touching no supervisor.
systemd(false); setState('none');
for (const [platform, why] of [['win32', /not set, but the supervisor needs macOS launchd or Linux systemd/], ['linux', /not set, but systemctl --user does not answer/]]) {
  r = run('stage4', platform);
  t(`DS-1440 AC2 no row on ${platform}: runs in the session`, `${r.code} ${r.out.by} ${r.calls}`, '0 session ');
  t(`DS-1440 AC2 no row on ${platform}: says why the supervisor cannot run`, why.test(r.out.note ?? ''), true);
}

// An unreadable row is said and read as session; a supervisor row off macOS reads as session too.
config('`launchd`');
r = run('stage4');
t('an unreadable row reads as session', `${r.out.by} ${/want `supervisor` or `session`/.test(r.out.note ?? '')}`, 'session true');
config('`supervisor`');
r = run('stage4', 'win32');
t('supervisor on neither macOS nor Linux runs in the session', `${r.code} ${r.out.by} ${/needs macOS launchd or Linux systemd/.test(r.out.note ?? '')} ${r.calls}`, '0 session true ');

// #735: on Linux with systemd, Stage 4 installs the supervisor as on macOS; without it, the session runs it.
systemd(true); setState('none');
r = run('stage4', 'linux');
t('#735 Linux with systemd: handed to the supervisor, installed', `${r.code} ${r.out.by} ${r.out.installed} ${r.calls}`, '0 supervisor true status install status');
systemd(false); setState('none');
r = run('stage4', 'linux');
t('#735 Linux without systemd: runs in the session and says why', `${r.code} ${r.out.by} ${/systemctl --user/.test(r.out.note ?? '')} ${r.calls}`, '0 session true ');

// DS-1440: runByValue, what intake, the supervisor's takeover and desk-q read the row as: unset is the
// supervisor where one can run, a set row is itself.
const valueOf = (raw, platform) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { runByValue } from ${JSON.stringify(BIN)}; console.log(runByValue(${JSON.stringify(raw)}))`],
{ cwd: ROOT, encoding: 'utf8', env: { PATH: `${FAKES}:${process.env.PATH}`, HOME: join(T, 'home'), DESK_CONFIG: CFG, DESK_MACHINE: join(T, 'none.md'), DESK_REPO_DIR: ROOT, DESK_PLATFORM: platform } }).stdout.trim();
systemd(false);
t('DS-1440 runByValue: unset is supervisor on macOS and on Linux with systemd, session elsewhere; a set row is itself',
  [valueOf('', 'darwin'), valueOf('', 'win32'), valueOf('', 'linux'), (systemd(true), valueOf('', 'linux')), valueOf('session', 'darwin'), valueOf('supervisor', 'win32')].join(' '),
  'supervisor session session supervisor session supervisor');

rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
