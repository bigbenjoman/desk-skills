// suite: desk-q supervisor on, off, install and status (command and s key), and a repo's config rows (set)
// layer: L2
// desk-q's supervisor command against fixture repos under a temporary HOME, DESK_HOME and
// DESK_CONFIG_ROOT, with a fake supervisor.mjs (DESK_SUPERVISOR_MJS) that keeps each repo's agent
// state in a file and a fake platform (DESK_PLATFORM). Nothing touches launchd, systemd or your real state.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-q.mjs');
// Real path, so the cwd the fake reports (macOS's /var is /private/var) matches the configured root.
const T = realpathSync(scratch('desk-q-sup-'));
const SUP = join(T, 'sup');
mkdirSync(SUP, { recursive: true });

// The fake: `<repo dir name>.state` holds none, installed or loaded; `<sub>.exit` makes that
// command fail with that code. A failed install leaves the agent installed but not loaded, as a
// failed launchctl bootstrap does. Every call is logged with the repo dir and cwd it ran in.
const FAKE = join(T, 'supervisor.mjs');
writeFileSync(FAKE, `import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
const dir = ${JSON.stringify(SUP)};
const [sub, ...rest] = process.argv.slice(2);
const name = basename(process.env.DESK_REPO_DIR);
const file = join(dir, name + '.state');
const state = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'none';
const everyFile = join(dir, name + '.every');
const every = existsSync(everyFile) ? readFileSync(everyFile, 'utf8').trim() : '180';
appendFileSync(join(dir, 'calls'), sub + ' ' + process.env.DESK_REPO_DIR + ' ' + process.cwd() + ' ' + process.env.DESK_AUTOPILOT_STATE + '\\n');
appendFileSync(join(dir, 'pins'), (process.env.DESK_REPO_OVERRIDE ?? '-') + ' ' + (process.env.GIT_DIR ?? '-') + '\\n');
const fail = join(dir, sub + '.exit');
if (sub === 'install') {
  // As install does, the agent file is written with the interval given, else an installed agent's own, else the default, before it loads.
  const i = rest.indexOf('--interval');
  const n = i >= 0 ? rest[i + 1] : state === 'none' ? '180' : every;
  writeFileSync(everyFile, n);
  if (existsSync(fail)) { writeFileSync(file, 'installed'); console.error('supervisor: launchctl bootstrap failed: Bootstrap failed: 5: Input/output error'); process.exit(Number(readFileSync(fail, 'utf8'))); }
  writeFileSync(file, 'loaded');
  console.log('supervisor: installed com.desk-skills.supervisor.acme__' + name + ': a pass every ' + n + 's and at login for a batch handed over at Stage 4 (queue.mjs set-batch supervised=true); log x');
} else if (sub === 'uninstall') {
  if (existsSync(fail)) { console.error('supervisor: launchctl bootout failed: no such process'); process.exit(Number(readFileSync(fail, 'utf8'))); }
  writeFileSync(file, 'none');
  console.log('supervisor: removed com.desk-skills.supervisor.acme__' + name + ': no further passes run for this repo. A merge driver it started keeps running until it is stopped');
} else if (sub === 'status') {
  console.log('agent: com.desk-skills.supervisor.acme__' + name + ' ' + (state === 'none' ? 'not installed (supervisor.mjs install)' : 'installed (every ' + every + 's), ' + (state === 'loaded' ? 'loaded' : 'not loaded')));
  console.log('batch vp: handed over');
  const log = join(dir, name + '.log');
  if (existsSync(log)) { console.log('log: ' + log + ', last lines:'); for (const l of readFileSync(log, 'utf8').trimEnd().split('\\n')) console.log('  ' + l); }
  process.exitCode = state === 'loaded' ? 0 : 1;
}
`);

// A fake systemctl whose user manager answers only while $T/systemd exists, as on WSL with systemd=true.
const FAKES = join(T, 'fakes');
mkdirSync(FAKES, { recursive: true });
writeFileSync(join(FAKES, 'systemctl'), `#!/bin/sh\n[ -f ${JSON.stringify(join(T, 'systemd'))} ] || { echo "Failed to connect to bus: No medium found" >&2; exit 1; }\n`, { mode: 0o755 });
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_SUPERVISOR_MJS: FAKE, DESK_PLATFORM: 'darwin', PATH: `${FAKES}:${process.env.PATH}` };
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const root = (name) => join(T, 'repos', name);
const cfgPath = (name) => join(env.DESK_CONFIG_ROOT, 'repos', `acme__${name}`, 'config.md');
const qPath = (name) => join(env.DESK_HOME, 'repos', `acme__${name}`, 'queue.json');
const stateOf = (name) => (existsSync(join(SUP, `${name}.state`)) ? readFileSync(join(SUP, `${name}.state`), 'utf8').trim() : 'none');
const setState = (name, s) => writeFileSync(join(SUP, `${name}.state`), s);
const calls = () => (existsSync(join(SUP, 'calls')) ? readFileSync(join(SUP, 'calls'), 'utf8').trim().split('\n') : []);
const clearCalls = () => rmSync(join(SUP, 'calls'), { force: true });

// voicepa and pr-ninja have batches (voicepa's the freshest, so first); forewatt has none. The §3
// merge rows are ask, and voicepa's batch recorded no approvals.
for (const [name, port, beat, batch] of [['voicepa', 3100, 1, 'vp'], ['pr-ninja', 3200, 2, 'pn'], ['forewatt', 3300, null, null]]) {
  mkdirSync(root(name), { recursive: true });
  mkdirSync(dirname(cfgPath(name)), { recursive: true });
  writeFileSync(cfgPath(name), `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root(name)}\` |\n\n`
    + '## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| `autopilot-merge` | The merge driver merges | `ask` | `ask` |\n| `pr-merge-green` | Merge a green PR | `ask` | `ask` |\n\n'
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
  if (!batch) continue;
  mkdirSync(dirname(qPath(name)), { recursive: true });
  writeFileSync(qPath(name), JSON.stringify({ version: 1, batch, concurrency: 2, approved: { workers: false }, tickets: { [`${batch.toUpperCase()}-1`]: { key: `${batch.toUpperCase()}-1`, state: 'running', stage: '4/9' } } }));
  const state = join(env.HOME, '.desk-autopilot', `acme__${name}`, 'orchestrators');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'q.json'), JSON.stringify({ queue: qPath(name), batch, pid: 1, at: minsAgo(beat) }));
}
const run = (args, extra = {}) => { const r = spawnSync('node', [BIN, ...args], { encoding: 'utf8', env: { ...env, ...extra }, cwd: T }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
const oneLine = (s) => s.split('\n').length === 1;

// ---- AC1: on, with no supervisor loaded
const on = run(['voicepa', 'supervisor', 'on']);
t('AC1 on installs and loads it', `${on.code} ${stateOf('voicepa')}`, '0 loaded');
t('AC1 and prints one line saying so', oneLine(on.out) && /^voicepa: supervisor on\. It runs a pass every 180s and at login/.test(on.out), true);
t('AC1 install runs in the named repo\'s checkout, with its state', calls().includes(`install ${root('voicepa')} ${root('voicepa')} ${join(env.HOME, '.desk-autopilot', 'acme__voicepa')}`), true);
t('on with it already loaded installs nothing again', `${run(['voicepa', 'supervisor', 'on']).out} ${calls().filter((c) => c.startsWith('install')).length}`, 'voicepa: the supervisor is already on, a pass every 180s. Nothing changed. 1');

// ---- AC2: off, with it loaded
const off = run(['voicepa', 'supervisor', 'off']);
t('AC2 off uninstalls it', `${off.code} ${stateOf('voicepa')}`, '0 none');
t('AC2 one line: no further passes, running workers carry on', oneLine(off.out) && /No further passes run, and running workers carry on to their end/.test(off.out), true);
t('off with it already off says so', run(['voicepa', 'supervisor', 'off']).out, 'voicepa: the supervisor is already off. Nothing changed.');
setState('voicepa', 'installed');
t('off removes an agent installed but not loaded, which would load at login', `${run(['voicepa', 'supervisor', 'off']).code} ${stateOf('voicepa')}`, '0 none');

// ---- AC3: status, for any repo
setState('voicepa', 'loaded');
writeFileSync(join(SUP, 'voicepa.log'), '== 2026-10-24T07:00:00Z pass: exit 0 (ok)\n== 2026-10-24T07:03:00Z skipped: a pass is still running (pid 12)\n');
const st = run(['voicepa', 'supervisor']);
t('AC3 status says installed and loaded, then its last log line', st.out, 'voicepa: the supervisor is on: installed and loaded, a pass every 180s.\nLast log line: == 2026-10-24T07:03:00Z skipped: a pass is still running (pid 12)');
t('AC3 a repo with no batch has a status too', run(['forewatt', 'supervisor']).out, 'forewatt: the supervisor is off: not installed. Turn it on: desk-q forewatt supervisor on.\nNo supervisor log yet.');
setState('pr-ninja', 'installed');
t('AC3 installed but not loaded says so', /^pr-ninja: the supervisor is installed but not loaded, so no passes run\./.test(run(['pr-ninja', 'supervisor']).out), true);
setState('pr-ninja', 'none');
t('anything but on, off or install is refused', /On, off, install or its status\?/.test(run(['voicepa', 'supervisor', 'maybe']).err), true);
t('a word after on is refused, and the word is read in any case', `${/On, off, install or its status\?/.test(run(['voicepa', 'supervisor', 'on', 'now']).err)} ${run(['voicepa', 'supervisor', 'ON']).out}`, 'true voicepa: the supervisor is already on, a pass every 180s. Nothing changed.');
t('a refused verb names the verbs, not the words below one', /Verbs: .*supervisor, claim/.test(run(['voicepa', 'nope']).err), true);

// ---- AC7: an install that fails
writeFileSync(join(SUP, 'install.exit'), '1');
const bad = run(['forewatt', 'supervisor', 'on']);
t('AC7 a failed install prints its error', bad.code !== 0 && /could not be turned on: launchctl bootstrap failed: Bootstrap failed: 5/.test(bad.err), true);
t('AC7 and the supervisor is as it was: not installed', stateOf('forewatt'), 'none');
// An agent installed but not loaded keeps its own interval, whether the load fails or not.
setState('forewatt', 'installed'); writeFileSync(join(SUP, 'forewatt.every'), '600');
const bad2 = run(['forewatt', 'supervisor', 'on']);
t('AC7 a failed load leaves an installed agent installed, with its interval', `${bad2.code !== 0} ${stateOf('forewatt')} ${readFileSync(join(SUP, 'forewatt.every'), 'utf8')}`, 'true installed 600');
rmSync(join(SUP, 'install.exit'));
t('on keeps an installed agent\'s interval', `${run(['forewatt', 'supervisor', 'on']).out.includes('every 600s')} ${stateOf('forewatt')} ${readFileSync(join(SUP, 'forewatt.every'), 'utf8')}`, 'true loaded 600');
setState('forewatt', 'none'); rmSync(join(SUP, 'forewatt.every'));

// An override that pins the calling repo never reaches the named repo's supervisor.
rmSync(join(SUP, 'pins'), { force: true });
run(['forewatt', 'supervisor'], { DESK_REPO_OVERRIDE: 'acme/voicepa', GIT_DIR: join(T, 'elsewhere', '.git') });
t('the calling repo\'s overrides are not passed on', readFileSync(join(SUP, 'pins'), 'utf8').trim(), '- -');

// ---- AC8: neither macOS nor Linux
clearCalls();
const other = run(['pr-ninja', 'supervisor', 'on'], { DESK_PLATFORM: 'win32' });
t('AC8 on a computer that is neither macOS nor Linux, one line saying it needs launchd or systemd', `${other.code !== 0} ${other.err}`, 'true The supervisor needs macOS launchd or Linux systemd, so it cannot run on this computer. Nothing changed.');
t('AC8 and nothing changes: supervisor.mjs is never run', `${calls().length} ${stateOf('pr-ninja')}`, '0 none');
// #1416: on Linux whose systemd user manager does not answer (WSL without systemd=true), on is refused
// with why, and status says there is no supervisor rather than offering to turn it on.
const wsl = run(['pr-ninja', 'supervisor', 'on'], { DESK_PLATFORM: 'linux' });
t('#1416 AC3 on Linux with no systemd user manager, on says why it cannot run', `${wsl.code !== 0} ${wsl.err}`,
  'true The supervisor needs systemctl --user to answer, and it does not here (on WSL, set systemd=true under [boot] in /etc/wsl.conf), so it cannot run on this computer. Nothing changed.');
const wslStatus = run(['pr-ninja', 'supervisor'], { DESK_PLATFORM: 'linux' }).out;
t('#1416 AC3 and nothing changes, and status offers no supervisor on', `${calls().length} ${stateOf('pr-ninja')} ${wslStatus.startsWith('pr-ninja: no supervisor.')} ${wslStatus.includes('supervisor on')}`, '0 none true false');
// #735: on Linux the supervisor is a systemd timer, turned on and off as on macOS.
writeFileSync(join(T, 'systemd'), '');
const linux = run(['pr-ninja', 'supervisor', 'on'], { DESK_PLATFORM: 'linux' });
t('#735 on Linux, on turns the supervisor on', `${linux.code} ${stateOf('pr-ninja')}`, '0 loaded');
t('#735 on Linux, status reads it', /^pr-ninja: the supervisor is on: installed and loaded/.test(run(['pr-ninja', 'supervisor'], { DESK_PLATFORM: 'linux' }).out), true);
setState('pr-ninja', 'none');

// ---- AC9: on changes no §3 row and no batch approval
const cfgBefore = readFileSync(cfgPath('pr-ninja'), 'utf8'), qBefore = readFileSync(qPath('pr-ninja'), 'utf8');
t('AC9 on with the merge rows at ask', run(['pr-ninja', 'supervisor', 'on']).code, 0);
t('AC9 the config is unchanged', readFileSync(cfgPath('pr-ninja'), 'utf8') === cfgBefore, true);
t('AC9 the queue, and its approvals, are unchanged', readFileSync(qPath('pr-ninja'), 'utf8') === qBefore, true);
setState('pr-ninja', 'none');

// ---- DS-1502 AC2: install runs run-by.mjs ensure in the repo's checkout: the supervisor, then this
// computer's GitHub mirror (a fake, DESK_MIRROR_MJS, failing while MIRROR_FAIL is set).
const MIRROR = join(T, 'mirror.mjs');
writeFileSync(MIRROR, "console.log(JSON.stringify(process.env.MIRROR_FAIL ? { ok: false, error: 'systemctl --user enable failed' } : { ok: true, installed: true }));\n");
env.DESK_MIRROR_MJS = MIRROR;
clearCalls();
const inst = run(['forewatt', 'supervisor', 'install']);
t('DS-1502 AC2 install installs and loads the supervisor, in the repo\'s checkout with its state',
  `${inst.code} ${stateOf('forewatt')} ${calls().includes(`install ${root('forewatt')} ${root('forewatt')} ${join(env.HOME, '.desk-autopilot', 'acme__forewatt')}`)}`, '0 loaded true');
t('DS-1502 AC2 and shows the result, the mirror\'s too', inst.out, "forewatt: supervisor installed and loaded. This computer's GitHub mirror is installed now.");
t('DS-1502 AC2 with it loaded, it says so, and a mirror that fails gives its error and the retry',
  run(['forewatt', 'supervisor', 'install'], { MIRROR_FAIL: '1' }).out,
  "forewatt: the supervisor was already installed and loaded, so nothing changed there. This computer's GitHub mirror could not be installed: systemctl --user enable failed. Retry: desk-q forewatt supervisor install");
setState('forewatt', 'none');
writeFileSync(join(SUP, 'install.exit'), '1');
const instBad = run(['forewatt', 'supervisor', 'install']);
t('DS-1502 AC2 a failed install shows its error and the command to retry',
  `${instBad.code !== 0} ${/^forewatt: the supervisor could not be installed: .*Bootstrap failed: 5.*\. Retry: \S/.test(instBad.err)}`, 'true true');
rmSync(join(SUP, 'install.exit'));
setState('forewatt', 'none');

// ---- DS-1502 AC3: <repo> set changes a config row through desk-env row set, run in the repo's checkout,
// which names its config by its origin remote.
spawnSync('git', ['init', '-q', root('forewatt')]);
spawnSync('git', ['-C', root('forewatt'), 'remote', 'add', 'origin', 'https://github.com/acme/forewatt.git']);
const cfgWas = readFileSync(cfgPath('forewatt'), 'utf8');
const setOk = run(['forewatt', 'set', 'pr-merge-green', 'no']);
t('DS-1502 AC3 set writes the row, keeping the previous copy, and shows it read back',
  `${setOk.code} ${setOk.out} ${readFileSync(`${cfgPath('forewatt')}.bak`, 'utf8') === cfgWas}`, `0 forewatt: SET §3 pr-merge-green: \`ask\` -> \`no\` (previous copy: ${cfgPath('forewatt')}.bak) true`);
const cfgNow = readFileSync(cfgPath('forewatt'), 'utf8');
const setBad = run(['forewatt', 'set', 'pr-merge-green', 'sometimes']);
t('DS-1502 AC3 a value the row does not take is refused naming the form, and nothing is written',
  `${setBad.code !== 0} ${setBad.err} ${readFileSync(cfgPath('forewatt'), 'utf8') === cfgNow}`, 'true forewatt: nothing written: §3 pr-merge-green: "sometimes" is not `yes`, `ask` or `no` true');
t('DS-1502 AC3 a value row given words for one value says to quote it',
  /takes one value, not 2\. Put a value with spaces in double quotes\.$/.test(run(['forewatt', 'set', 'repo-description', 'a', 'shop']).err), true);
t('DS-1502 AC3 a quoted value with spaces is one value', run(['forewatt', 'set', 'repo-description', '"a', 'shop"']).out.startsWith('forewatt: SET §0 One-line description: (no row) -> `a shop`'), true);
t('DS-1502 AC3 set, machine set and machine without a value say what they take',
  `${run(['forewatt', 'set']).err.startsWith('Which row, and what value?')} ${run(['machine', 'set']).err.startsWith('Which value?')} ${run(['machine']).err.startsWith('Which value?')}`, 'true true true');

// ---- DS-1502 AC2: ensure rewrites a loaded agent whose PATH names a release folder. install says so,
// and a rewrite that fails is a failure with its error and the retry, though ensure still answers ok.
// The agent file is written by hand, with the keys installed.mjs's readPlist reads: importing that
// module here would load desk-env.mjs before this suite's HOME is set.
const PLIST = join(env.HOME, 'Library', 'LaunchAgents', 'com.desk-skills.supervisor.acme__forewatt.plist');
mkdirSync(dirname(PLIST), { recursive: true });
writeFileSync(PLIST, '<plist version="1.0">\n<dict>\n\t<key>Label</key>\n\t<string>com.desk-skills.supervisor.acme__forewatt</string>\n'
  + `\t<key>WorkingDirectory</key>\n\t<string>${root('forewatt')}</string>\n\t<key>EnvironmentVariables</key>\n\t<dict>\n`
  + `\t\t<key>PATH</key>\n\t\t<string>${env.DESK_HOME}/releases/r1/bin:/usr/bin:/bin</string>\n`
  + `\t\t<key>DESK_REPO_DIR</key>\n\t\t<string>${root('forewatt')}</string>\n\t</dict>\n</dict>\n</plist>\n`);
setState('forewatt', 'loaded');
clearCalls();
const instStale = run(['forewatt', 'supervisor', 'install']);
t('DS-1502 AC2 a loaded agent whose PATH names a release folder is rewritten, and install says so',
  `${instStale.code} ${calls().some((c) => c.startsWith('install '))} ${instStale.out}`,
  "0 true forewatt: the supervisor was already installed, and its agent was rewritten and reloaded with its PATH through desk's own bin folder. This computer's GitHub mirror is installed now.");
setState('forewatt', 'loaded');
writeFileSync(join(SUP, 'install.exit'), '1');
const instStaleBad = run(['forewatt', 'supervisor', 'install']);
t('DS-1502 AC2 a rewrite that fails shows its error and the command to retry, not "nothing changed"',
  `${instStaleBad.code !== 0} ${instStaleBad.out === ''} ${/^forewatt: the supervisor is installed, but its PATH names a release folder, and rewriting it failed: .*Bootstrap failed: 5.*\. This computer's GitHub mirror is installed now\. Retry: \S/.test(instStaleBad.err)}`, 'true true true');
rmSync(join(SUP, 'install.exit'));
rmSync(PLIST);
setState('forewatt', 'none');

// ---- the full screen: AC4, AC5, AC6 and AC10, in-process. desk-env reads HOME when first imported.
Object.assign(process.env, env);
const Q = await import(BIN);
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode: () => {} });
const output = { buf: '', columns: 160, rows: 24, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ui = Q.interactive({ input, output, start: { kind: 'overview', all: false }, exit: () => {}, refreshMs: 600000, probeWith: async () => ({ ran: false }) });
const raw = () => output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, ''));
const frame = () => raw().map((l) => l.replace(ANSI, ''));
const press = async (s) => { input.write(s); await sleep(s === '\x1b' ? 600 : 30); };
const QUESTION = 'Turn off the supervisor for voicepa? Running workers finish.  y / n';
await sleep(30);
t('the key bar names s', frame().some((l) => / s supervisor · /.test(l)), true);

setState('voicepa', 'loaded');
clearCalls();
await press('s');
t('AC4 s on a loaded repo asks inline', frame().at(-1), QUESTION);
await press('q'); await press('x');
t('AC4 nothing changes until it is answered', `${stateOf('voicepa')} ${calls().filter((c) => !c.startsWith('status')).length} ${frame().at(-1)}`, `loaded 0 ${QUESTION}`);
// AC10: the question in the terminal's own text colour, only its keys bold: no colour of desk-q's own.
const fg = (l) => /\x1b\[(3[0-9]|9[0-7]|4[0-9]|10[0-7])(;[0-9;]*)?m/.test(l);
t('AC10 the question sets no text or background colour', fg(raw().at(-1)), false);
await press('n');
t('AC5 n leaves it on and the line goes', `${stateOf('voicepa')} ${frame().includes(QUESTION)}`, 'loaded false');
await press('s'); await press('\x1b');
t('AC5 esc leaves it on and the line goes', `${stateOf('voicepa')} ${frame().includes(QUESTION)}`, 'loaded false');
await press('s'); await press('y');
const said = frame().find((l) => l.startsWith('voicepa: supervisor off.')) ?? '';
t('y turns it off and says so', `${stateOf('voicepa')} ${said !== ''}`, 'none true');
// Found in the stripped frame, read in the raw one: a colour before the text must not hide the line.
const at = frame().findIndex((l) => l.startsWith('voicepa: supervisor off.'));
t('AC10 the result line sets no text or background colour', at >= 0 && !fg(raw()[at]), true);

await press('\x1b[B');
t('pr-ninja is selected', /^› pr-ninja\s/.test(frame().find((l) => l.startsWith('›')) ?? ''), true);
await press('s');
t('AC6 s on a repo with none loaded turns it on with no question', `${stateOf('pr-ninja')} ${frame().some((l) => l.startsWith('Turn off'))}`, 'loaded false');
t('AC6 and says so', frame().some((l) => l.startsWith('pr-ninja: supervisor on.')), true);
// DS-1502 AC2: on a repo's Queue, s installs the supervisor through run-by.mjs ensure and shows the result.
await press('\r');
setState('pr-ninja', 'none');
await press('s');
t('DS-1502 AC2 s on a repo\'s Queue installs it and shows the result', `${stateOf('pr-ninja')} ${frame().some((l) => l.startsWith("pr-ninja: supervisor installed and loaded. This computer's GitHub mirror is installed now."))}`, 'loaded true');
await press('\x1b');
process.env.DESK_PLATFORM = 'win32';
await press('s');
t('AC8 s on a computer that is neither macOS nor Linux says it needs launchd or systemd', frame().some((l) => l.startsWith('The supervisor needs macOS launchd or Linux systemd')), true);
ui.finish(0);

console.log(fails ? `${fails} failed` : 'all desk-q supervisor checks passed');
process.exit(fails ? 1 : 0);
