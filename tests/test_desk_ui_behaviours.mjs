// suite: desk-ui Settings · Behaviour: the read of every on/off setting, and its writes to the machine profile and repo configs
// layer: L2
// covers: desk/bin/desk-ui-settings.mjs desk/bin/desk-ui.mjs desk/bin/whats-new.mjs desk/bin/behaviours.mjs desk/bin/desk-env.mjs
// The server on a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT and DESK_MACHINE and a free port, running the real
// desk-env, so what each write leaves in those files is checked, and nothing touches your own.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-behaviours-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') && k !== 'DESK_JOB_TOKEN') delete process.env[k];
const HOME = join(T, 'home'), DESK_HOME = join(T, 'deskhome'), CONFIG = join(T, 'config'), MACHINE = join(T, 'machine.md');
Object.assign(process.env, { HOME, DESK_HOME, DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: MACHINE, DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_LOCK_DIR: join(T, 'locks') });
for (const d of [HOME, DESK_HOME, process.env.DESK_LOCK_DIR]) mkdirSync(d, { recursive: true });
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
const configOf = (slug) => join(CONFIG, 'repos', slug, 'config.md');
const ROW = 'Propose candidates for a free slot';
const repo = (slug, value) => {
  mkdirSync(join(CONFIG, 'repos', slug), { recursive: true });
  writeFileSync(configOf(slug), `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n| ${ROW} | \`off\` | \`${value}\` |\n`);
};
repo('acme__alpha', 'on'); repo('acme__beta', 'off'); repo('acme__delta', 'TODO'); repo('acme__gamma', 'on');
writeFileSync(MACHINE, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `job-tokens` | `on` | x |\n');
writeFileSync(join(CONFIG, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const { DRAWN } = await import('../desk/bin/desk-ui-settings.mjs');
const { BEHAVIOURS, GROUPS } = await import('../desk/bin/behaviours.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {} });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const Origin = `http://127.0.0.1:${PORT}`, JSON_TYPE = { Origin, 'Content-Type': 'application/json' };
const ex = await callPort(PORT, 'POST', '/api/auth/exchange', { headers: JSON_TYPE, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const VIEW = '/api/settings/behaviours';
const read = async () => JSON.parse((await callPort(PORT, 'GET', VIEW, { headers: signed })).text);
const put = async (path, body) => { const r = await callPort(PORT, 'PUT', `${VIEW}/${path}`, { headers: { ...signed, ...JSON_TYPE }, body: JSON.stringify(body) }); return { status: r.status, ...JSON.parse(r.text) }; };
const setting = (view, name) => view.settings.find((s) => s.name === name);
const files = () => ['alpha', 'beta', 'delta', 'gamma'].map((n) => new RegExp(`\\| ${ROW} \\|[^|]*\\| \`([^\`]*)\``).exec(readFileSync(configOf(`acme__${n}`), 'utf8'))?.[1]);
const profile = (key) => new RegExp(`\\| \`?${key}\`? \\| \`([^\`]*)\``).exec(readFileSync(MACHINE, 'utf8'))?.[1] ?? null;
const auditLines = () => readFileSync(join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const ALL = ['acme__alpha', 'acme__beta', 'acme__delta', 'acme__gamma'];

// ---- the read
const first = await read();
t('AC1 every registry row is listed once, a machine row in one of the groups', [first.settings.map((s) => s.name).sort(), first.groups, first.settings.filter((s) => (s.where === 'machine') !== GROUPS.includes(s.group)).map((s) => s.name)],
  [BEHAVIOURS.map((r) => r.name).sort(), [...GROUPS], []]);
t('AC1 the drawn order names only registry rows, each once', [DRAWN.filter((n) => !BEHAVIOURS.some((r) => r.name === n)), new Set(DRAWN).size], [[], DRAWN.length]);
t('AC1 each has its label, short description and a sentence of what it does', first.settings.filter((s) => !s.label || !s.short || !/^[^a-z].*\.$/.test(s.what)).map((s) => s.name), []);
const { repos: values, value, configRow, default: def } = setting(first, 'slot-candidates');
t('AC3 a repo setting has its value in each repo, one left unset reading its default', [values, value, configRow, def],
  [{ acme__alpha: 'on', acme__beta: 'off', acme__delta: 'off', acme__gamma: 'on' }, 'off', `§3b ${ROW}`, 'off']);
t('the repos are named as Settings names them', first.repos, ALL.map((slug) => ({ slug, name: slug.slice(6) })));
t('a machine setting has this computer\'s value and no repos', [setting(first, 'job-tokens').value, setting(first, 'job-tokens').repos], ['on', null]);

// ---- this computer's machine profile
const on = await put('light-express-lane/machine', { value: 'on' });
t('AC2 a machine setting turned on is on in the machine profile, and in the answer', [on.status, on.results.map((r) => [r.slug, r.was, r.ok]), setting(on.view, 'light-express-lane').value, profile('light-express-lane'), profile('job-tokens')],
  [200, [[null, 'off', true]], 'on', 'on', 'on']);
t('the previous copy is kept', existsSync(`${MACHINE}.bak`), true);
t('the write is audited, as run', auditLines().at(-1), { ...auditLines().at(-1), route: `${VIEW}/light-express-lane/machine`, argv: ['desk-env.mjs', 'machine', 'set', 'light-express-lane=on'], exit: 0 });
const shadow = await put('lock-exit-resume/machine', { value: 'shadow' });
t('AC12 shadow is stored for the setting that takes it', [shadow.status, profile('lock-exit-resume'), setting(shadow.view, 'lock-exit-resume').value], [200, 'shadow', 'shadow']);
const before = files();
const unset = await put('slot-candidates/machine', { value: 'on' });
t('AC11 a repo setting\'s value for repos that leave it unset goes in the machine profile, and no repo\'s config changes',
  [unset.status, profile('slot-candidates'), files(), setting(unset.view, 'slot-candidates').repos.acme__delta, setting(unset.view, 'slot-candidates').repos.acme__beta], [200, 'on', before, 'on', 'off']);
await put('slot-candidates/machine', { value: 'off' });

// ---- repo configs
const one = await put('slot-candidates/repos', { value: 'on', repos: ['acme__beta'] });
t('AC7 AC8 one repo\'s switch changes only that repo\'s config', [one.status, files(), setting(one.view, 'slot-candidates').repos.acme__beta], [200, ['on', 'on', 'TODO', 'on'], 'on']);
await put('slot-candidates/repos', { value: 'off', repos: ['acme__beta'] });
const runs = auditLines().length;
const all = await put('slot-candidates/repos', { value: 'on', repos: ALL });
t('AC4 turning it on everywhere writes each repo that read off, and only those', [all.status, all.results.map((r) => [r.slug, r.was, r.ok]), files(), auditLines().length - runs],
  [200, [['acme__beta', 'off', true], ['acme__delta', 'off', true]], ['on', 'on', 'on', 'on'], 2]);
const undone = await put('slot-candidates/repos', { value: 'off', repos: all.results.map((r) => r.slug) });
t('AC6 undoing it gives each repo written the value it had', [undone.status, setting(undone.view, 'slot-candidates').repos], [200, values]);
await put('slot-candidates/repos', { value: 'on', repos: ALL });
const off = await put('slot-candidates/repos', { value: 'off', repos: ALL });
t('AC5 turning it off everywhere writes every repo', [off.status, files()], [200, ['off', 'off', 'off', 'off']]);

// ---- a write that fails
const shut = join(CONFIG, 'repos', 'acme__beta');
chmodSync(shut, 0o555); // desk-env can keep no previous copy there, so it writes nothing
const partly = await put('slot-candidates/repos', { value: 'on', repos: ALL });
t('AC14 a repo that could not be written is named, and the rest are saved', [partly.status, partly.results.map((r) => [r.slug, r.ok]), files(), setting(partly.view, 'slot-candidates').repos.acme__beta, partly.error?.message === partly.results[1].said && /^Not turned on: /.test(partly.error.message)],
  [409, [['acme__alpha', true], ['acme__beta', false], ['acme__delta', true], ['acme__gamma', true]], ['on', 'off', 'on', 'on'], 'off', true]);
chmodSync(shut, 0o755);
const again = await put('slot-candidates/repos', { value: 'on', repos: ['acme__beta'] });
t('AC14 trying again writes the one that failed', [again.status, again.results.map((r) => r.slug), files()], [200, ['acme__beta'], ['on', 'on', 'on', 'on']]);
process.env.DESK_AUTOPILOT_WORKER = '1';
const no = await put('job-tokens/machine', { value: 'off' });
delete process.env.DESK_AUTOPILOT_WORKER;
t('AC13 desk\'s refusal is 409 with its own words, and the value still stored', [no.status, no.results[0].ok, /worker/.test(no.error.message), setting(no.view, 'job-tokens').value, profile('job-tokens')], [409, false, true, 'on', 'on']);

// ---- another write to the same repo's config. Stand-ins for both commands log when each starts and ends.
const STUBS = join(T, 'stubs'), LOG = join(T, 'order.log');
mkdirSync(STUBS);
const logs = (word) => `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(LOG)}, '${word}\\n');\n`;
writeFileSync(join(STUBS, 'levers.mjs'), `${logs('levers starts')}await new Promise((r) => setTimeout(r, 600));\nappendFileSync(${JSON.stringify(LOG)}, 'levers ends\\n');\n`);
writeFileSync(join(STUBS, 'desk-env.mjs'), logs('repo set'));
writeFileSync(LOG, '');
const order = () => readFileSync(LOG, 'utf8').trim().split('\n');
process.env.DESK_UI_TEST_BIN = STUBS;
const levers = callPort(PORT, 'POST', '/api/repos/acme__beta/levers', { headers: { ...signed, ...JSON_TYPE }, body: JSON.stringify({ op: 'decide', lever: 'codex', choice: 'keep' }) });
for (let i = 0; i < 400 && order()[0] !== 'levers starts'; i++) await new Promise((r) => setTimeout(r, 25));
await put('slot-candidates/repos', { value: 'off', repos: ['acme__beta'] });
const ranLevers = (await levers).status;
delete process.env.DESK_UI_TEST_BIN;
t('a repo\'s config is written in that repo\'s turn, never beside another write to it', [ranLevers, order()], [200, ['levers starts', 'levers ends', 'repo set']]);

// ---- what a request may ask
const kept = [files(), readFileSync(MACHINE, 'utf8')];
const bad = [['nope/machine', { value: 'on' }], ['job-tokens/machine', { value: 'shadow' }], ['job-tokens/machine', { value: 'on', repos: [] }], ['job-tokens/repos', { value: 'on', repos: ALL }],
  ['slot-candidates/repos', { value: 'on' }], ['slot-candidates/repos', { value: 'on', repos: ['acme__nope'] }], ['slot-candidates/repos', { value: 'yes', repos: ALL }]];
const said = [];
for (const [path, body] of bad) said.push((await put(path, body)).status);
t('an unknown setting, value, field or repo is refused, and nothing is written', [said, files(), readFileSync(MACHINE, 'utf8')], [[404, 400, 400, 400, 400, 400, 400], ...kept]);
t('the write route takes only PUT, and needs the window signed in', [(await callPort(PORT, 'POST', `${VIEW}/job-tokens/machine`, { headers: { ...signed, ...JSON_TYPE }, body: '{}' })).status,
  (await callPort(PORT, 'PUT', `${VIEW}/job-tokens/machine`, { headers: JSON_TYPE, body: '{"value":"off"}' })).status], [405, 401]);

// ---- AC21: changed elsewhere
const shell = [['machine', 'set', 'job-tokens=off'], ['repo', 'set', 'acme__gamma', 'slot-candidates=off']]
  .map((args) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env.mjs'), ...args], { cwd: T, encoding: 'utf8' }).status);
const later = await read();
t('AC21 the read has what a shell changed since', [shell, setting(later, 'job-tokens').value, setting(later, 'slot-candidates').repos.acme__gamma], [[0, 0], 'off', 'off']);

server.close();
process.exit(fails ? 1 : 0);
