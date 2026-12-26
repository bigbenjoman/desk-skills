// suite: desk-ui's Restart Desk (GET and POST /api/restart: accepted, each refusal, a restart launchd fails, the audit log)
// layer: L2
// covers: desk/bin/desk-ui-restart.mjs desk/bin/desk-ui.mjs
// desk-ui's server, made in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT, with a stub
// `launchctl` first on PATH that says which pid runs the job and records each kickstart, so no real job
// is ever restarted; and a stub levers-view.mjs, the write command, that runs until it is let go.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const until = async (ok, ms = 10_000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 25)); return !!ok(); };

const T = scratch('desk-ui-restart-');
const HOME = join(T, 'home'), BIN = join(T, 'bin');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_UI_TEST_BIN: BIN, STUB_DIR: T, PATH: `${BIN}:${process.env.PATH}` });
for (const d of [HOME, BIN, process.env.DESK_HOME, process.env.DESK_CONFIG_ROOT]) mkdirSync(d, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'b8'.repeat(30)].join('');
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
writeFileSync(join(BIN, 'launchctl'), `#!/bin/sh
case "$1" in
  print) printf '\\tpid = %s\\n' "$(cat "$STUB_DIR/pid")" ;;
  kickstart) [ "$(ps -o pgid= -p $$ | tr -d ' ')" = "$$" ] && echo own >> "$STUB_DIR/groups"
    echo "$*" >> "$STUB_DIR/kicks"; if [ -f "$STUB_DIR/refuse" ]; then cat "$STUB_DIR/refuse" >&2; exit 113; fi ;;
esac
`, { mode: 0o755 });
writeFileSync(join(BIN, 'levers-view.mjs'), `import { existsSync, writeFileSync } from 'node:fs';
writeFileSync(process.env.STUB_DIR + '/writing', '');
while (!existsSync(process.env.STUB_DIR + '/go')) await new Promise((r) => setTimeout(r, 20));
console.log('built');
`);
const jobPid = (pid) => writeFileSync(join(T, 'pid'), String(pid));
jobPid(process.pid);
const kicks = () => (existsSync(join(T, 'kicks')) ? readFileSync(join(T, 'kicks'), 'utf8').trim().split('\n') : []);
const audits = () => { const f = join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'); return (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []).filter((a) => a.route === '/api/restart').map(({ at, route, argv, ...a }) => a); };

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;
const server = makeServer({ p: PORT, log: () => {}, memory: { rss: () => 412 * 1024 * 1024, everyMs: 60 * 60 * 1000 }, restart: { goneMs: 3000 } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ex = await callPort(PORT, 'POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const call = async (method, path, body, headers = signed) => { const r = await callPort(PORT, method, path, { headers, body: body && JSON.stringify(body) }); return { status: r.status, json: JSON.parse(r.text) }; };
const ask = (body = {}, headers = signed) => call('POST', '/api/restart', body, headers);
const state = async () => (await call('GET', '/api/restart')).json;
let turns = [];
server.sessions.list = () => turns;
const TARGET = `gui/${process.getuid()}/com.desk-skills.ui`;

t('AC1 the read gives the server\'s memory in MB, and that nothing stops a restart', await state(), { server_mb: 412, turns: 0, refused: null, failed: null });

// ---- AC10: only the signed-in window, from the app's own origin
const { Origin: _, ...noOrigin } = signed;
t('AC10 with no session, no load token, or from another origin, it is refused', [
  (await ask({}, { Origin: ORIGIN, 'Content-Type': 'application/json' })).status, (await ask({}, { ...signed, 'X-Desk-Load': 'f'.repeat(64) })).status,
  (await ask({}, { ...signed, Origin: 'http://evil.example' })).status, (await ask({}, noOrigin)).status,
],[401, 401, 403, 403]);
t('a field it does not take, or a value not of its kind, is 400', [(await ask({ force: true })).status, (await ask({ lose_turns: 'yes' })).status], [400, 400]);
t('AC10 and nothing restarts, or is recorded', [kicks(), audits()], [[], []]);

// ---- AC7: a write command running
const write = call('POST', '/api/levers/rebuild', {});
await until(() => existsSync(join(T, 'writing')));
const during = await ask({ lose_turns: true });
t('AC7 while a write command runs, it is refused with the reason', [during.status, during.json.error.code, during.json.error.message], [409, 'writing', 'Desk is still running a command. Try again once it has finished.']);
t('AC7 the read says so too', (await state()).refused.code, 'writing');
writeFileSync(join(T, 'go'), '');
t('AC7 the command finishes and answers', [(await write).status, (await write).json.stdout], [200, 'built\n']);
t('AC7 nothing restarted', kicks(), []);

// The window that asked for the write went away: its command still runs, so it still holds the restart.
rmSync(join(T, 'go')); rmSync(join(T, 'writing'));
const { request } = await import('node:http');
const gone = request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/levers/rebuild', headers: { Host: `127.0.0.1:${PORT}`, ...signed } });
gone.on('error', () => {});
gone.end('{}');
await until(() => existsSync(join(T, 'writing')));
gone.destroy();
await new Promise((r) => setTimeout(r, 100));
t('AC7 a command whose window has gone still refuses it', (await ask()).json.error.code, 'writing');
writeFileSync(join(T, 'go'), '');
for (let i = 0; i < 200 && (await state()).refused; i++) await new Promise((r) => setTimeout(r, 25));

// ---- AC5: a turn running
turns = [{ state: 'running' }, { state: 'waiting' }, { state: 'ended' }];
t('AC5 a turn running is counted, and refused until its loss is accepted', [(await state()).turns, (await ask()).json.error.code, (await ask({ lose_turns: false })).json.error.code], [1, 'turn', 'turn']);
turns = [];

// ---- a server launchd does not run
jobPid(1);
t('AC8 a server launchd does not run as its job is refused', (await ask()).json.error.code, 'job');
jobPid(process.pid);
t('every refusal is recorded, and restarted nothing', [audits(), kicks()], [[
  { exit: null, refused: 'writing' }, { exit: null, refused: 'writing' }, { exit: null, refused: 'turn' }, { exit: null, refused: 'turn' }, { exit: null, refused: 'job' }], []]);

// ---- AC8: launchd fails the restart it was asked for
writeFileSync(join(T, 'refuse'), 'Could not find service');
t('a restart is accepted before launchd is asked', [(await ask()).status, (await until(() => kicks().length === 1))], [202, true]);
for (let i = 0; i < 200 && !(await state()).failed; i++) await new Promise((r) => setTimeout(r, 25));
t('AC8 launchd\'s failure is said, and a restart can be asked for again', await state(), { server_mb: 412, turns: 0, refused: null, failed: "macOS didn't restart Desk's server: Could not find service" });
t('AC8 the failure is recorded after the start', audits().slice(-2), [{ exit: 'started', turns_lost: 0 }, { exit: 113 }]);
rmSync(join(T, 'refuse'));

// ---- AC2, AC11: accepted
turns = [{ state: 'starting' }];
const yes = await ask({ lose_turns: true });
t('AC2 once accepted it answers 202 and restarts', [yes.status, yes.json, await until(() => kicks().length === 2)], [202, { restarting: true }, true]);
t('AC11 launchd is asked to restart the server\'s own job and no other', kicks(), [`kickstart -k ${TARGET}`, `kickstart -k ${TARGET}`]);
t('AC2 launchctl runs in a process group of its own, so ending the server\'s does not end it', readFileSync(join(T, 'groups'), 'utf8'), 'own\nown\n');
rmSync(join(T, 'writing'));
const late = await call('POST', '/api/levers/rebuild', {});
t('AC7 no write starts once a restart is accepted', [late.status, late.json.error.code, existsSync(join(T, 'writing'))], [503, 'restarting', false]);
t('a second ask while it restarts is refused', (await ask()).json.error.code, 'restarting');
t('the accepted restart is recorded with the turns it loses', audits().filter((a) => a.exit === 'started').at(-1), { exit: 'started', turns_lost: 1 });
// This process is still here, as a server launchd never stopped would be.
for (let i = 0; i < 200 && !(await state()).failed; i++) await new Promise((r) => setTimeout(r, 25));
t('AC8 a server launchd never stopped says so, and takes writes again', [(await state()).failed, (await call('POST', '/api/levers/rebuild', {})).status], ["macOS didn't stop Desk's server, so it's still the same one.", 200]);

server.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
