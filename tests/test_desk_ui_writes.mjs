// suite: desk-ui writes (the allow-listed commands, their statuses, per-repo order and the audit log)
// layer: L2
// budget: 65 DS-1847 (28 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22, and about 20 more, estimated, for its bring-back lists)
// covers: desk/bin/desk-ui.mjs
// desk-ui.mjs serve on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a test-only port, with
// DESK_UI_TEST_BIN pointing at stub commands that record their argv and exit with a chosen code. A
// preload wraps the server's own file system calls and reports any write-mode open of a queue.json.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-ui.mjs');

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const T = scratch('desk-ui-writes-');
const PORT = await freePort();
const TOKEN = `tok${'c3'.repeat(30)}`;
const STUBS = join(T, 'bin');
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_UI_TEST_PORT: String(PORT), DESK_UI_TEST_BIN: STUBS, DESK_UI_STUB_DIR: T, PATH: process.env.PATH };
mkdirSync(env.HOME, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
mkdirSync(env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const repo = (slug, port, tickets, perms = '') => {
  const root = join(T, 'checkouts', slug);
  mkdirSync(root, { recursive: true });
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n` + perms +
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
  mkdirSync(join(env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets }));
  return root;
};
const SW_ROOT = repo('acme__studia-web', 3700, {
  'SV-3844': { key: 'SV-3844', state: 'triaged', open_questions: 1 },
  'SV-3845': { key: 'SV-3845', state: 'parked', park: { question: 'awaiting approval: post this comment?',
    approve: { kind: 'jira-comment', target: 'SV-3845', body: 'The fix is in PR #12.' } } },
  'SV-3846': { key: 'SV-3846', state: 'queued' },
  'SV-3847': { key: 'SV-3847', state: 'running', session_id: 's-3847', stage: '4/9 verify' },
}, // Merging a green PR is asked, so a batch grant lets desk merge in studia-web's batch.
'## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `autopilot-merge` | x | `yes` | `ask` |\n| `pr-merge-green` | x | `yes` | `ask` |\n\n');
repo('acme__desk-skills', 3800, { 'DS-1': { key: 'DS-1', state: 'triaged', open_questions: 1 } });
// DS-737: the standing batch is held on a usage limit too, which needs-you lists as a note (DS-1300), and
// its repo is pinned to a subscription set off, which it lists as the subscription-off item.
const RESETS = Math.floor(Date.now() / 1000) + 2 * 86400;
{
  const q = join(env.DESK_HOME, 'repos', 'acme__desk-skills', 'queue.json');
  writeFileSync(q, JSON.stringify({ ...JSON.parse(readFileSync(q, 'utf8')), usage_hold: { since: new Date().toISOString(), type: 'seven_day', resets_at: RESETS, paused: [] },
    subscription_off: { since: new Date().toISOString(), email: 'off@example.com' } }));
}
// DS-7 is archived done in the standing batch and parked live, awaiting approval, in batch E-1.
const DS_HOME = join(env.DESK_HOME, 'repos', 'acme__desk-skills');
writeFileSync(join(DS_HOME, 'queue.archive.json'), JSON.stringify({ tickets: { 'DS-7': { key: 'DS-7', state: 'done', result: { pr: 1 } } } }));
const E1_QUEUE = join(DS_HOME, 'batches', 'E-1', 'queue.json');
mkdirSync(dirname(E1_QUEUE), { recursive: true });
// E-1's base is behind and its base push is asked, so needs-you lists its base-push item. DS-7's write is
// longer than the write route's whole body cap (about 13 KB), which its approval must still get past.
const DS7_BODY = `Done.\n${'All of it is in the PR. '.repeat(1000)}`;
writeFileSync(E1_QUEUE, JSON.stringify({ version: 1, batch: 'E-1', concurrency: 1, base_push_ask: { base: 'epic/E-1', source: 'main' }, tickets: {
  'DS-7': { key: 'DS-7', state: 'parked', park: { question: 'awaiting approval: post this comment?', approve: { kind: 'jira-comment', target: 'DS-7', body: DS7_BODY } } } } }));

// The stub for every allow-listed command: what it does is keyed by the ticket it names, in ctl.json.
mkdirSync(STUBS, { recursive: true });
const stub = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const key = argv[0] === 'record' ? argv[2] : ['stop', 'move'].includes(argv[0]) ? argv[1] : argv[0];
const dir = process.env.DESK_UI_STUB_DIR;
let c = {};
try { c = JSON.parse(readFileSync(dir + '/ctl.json', 'utf8'))[key] ?? {}; } catch {}
const start = Date.now();
if (c.sleep) await new Promise((r) => setTimeout(r, c.sleep));
appendFileSync(dir + '/calls.jsonl', JSON.stringify({ file: process.argv[1].split('/').pop(), argv, cwd: process.cwd(), queue: process.env.DESK_QUEUE ?? null, state: process.env.DESK_AUTOPILOT_STATE ?? null, wait: process.env.DESK_STOP_PASS_WAIT_MS ?? null, start, end: Date.now() }) + '\\n');
// c.hold: hold the ticket in DESK_QUEUE as queue.mjs stop does.
if (c.hold) { const q = JSON.parse(readFileSync(process.env.DESK_QUEUE, 'utf8')); q.tickets[key] = { ...q.tickets[key], state: 'parked', session_id: null, park: { question: 'held: stopped by queue.mjs stop', since: c.hold, kind: 'stopped' }, last_round: { stage: '4/9 verify', at: c.hold } }; writeFileSync(process.env.DESK_QUEUE, JSON.stringify(q)); }
process.stdout.write(c.stdout ?? 'recorded\\n');
process.stderr.write(c.stderr ?? '');
process.exit(c.exit ?? 0);
`;
for (const f of ['needs-you.mjs', 'answer.mjs', 'not-now.mjs', 'queue.mjs', 'supervisor.mjs', 'levers.mjs', 'levers-view.mjs']) writeFileSync(join(STUBS, f), stub);
const ctl = (o) => writeFileSync(join(T, 'ctl.json'), JSON.stringify(o));
const calls = () => (existsSync(join(T, 'calls.jsonl')) ? readFileSync(join(T, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
ctl({});

// The preload: any write-mode open, write, append, rename or copy naming a queue.json, on stderr.
const GUARD = join(T, 'guard.mjs');
writeFileSync(GUARD, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const Q = (p) => /queue\\.json$/.test(String(p?.toString?.() ?? p));
const say = (how, p) => { if (Q(p)) process.stderr.write('QUEUE-WRITE ' + how + ' ' + p + '\\n'); };
const C = fs.constants;
const writes = (f) => (typeof f === 'string' ? /[wa+]/.test(f) : typeof f === 'number' && (f & (C.O_WRONLY | C.O_RDWR | C.O_APPEND | C.O_CREAT | C.O_TRUNC)) !== 0);
for (const n of ['open', 'openSync']) { const o = fs[n]; fs[n] = function (p, f, ...r) { if (writes(f ?? 'r')) say(n, p); return o.call(this, p, f, ...r); }; }
for (const n of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'truncate', 'truncateSync', 'rm', 'rmSync', 'unlink', 'unlinkSync']) { const o = fs[n]; fs[n] = function (p, ...r) { say(n, p); return o.call(this, p, ...r); }; }
for (const n of ['rename', 'renameSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync']) { const o = fs[n]; fs[n] = function (a, b, ...r) { say(n, a); say(n, b); return o.call(this, a, b, ...r); }; }
const P = fs.promises;
for (const n of ['writeFile', 'appendFile', 'truncate', 'rm', 'unlink']) { const o = P[n]; P[n] = function (p, ...r) { say('promises.' + n, p); return o.call(this, p, ...r); }; }
for (const n of ['rename', 'copyFile', 'cp']) { const o = P[n]; P[n] = function (a, b, ...r) { say('promises.' + n, a); say('promises.' + n, b); return o.call(this, a, b, ...r); }; }
{ const o = P.open; P.open = function (p, f, ...r) { if (writes(f ?? 'r')) say('promises.open', p); return o.call(this, p, f, ...r); }; }
syncBuiltinESMExports();
`);
const guardUrl = pathToFileURL(GUARD).href;
const probe = spawnSync('node', ['--import', guardUrl, '--input-type=module', '-e',
  `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(T, 'probe-queue.json'))}, '{}');`], { encoding: 'utf8' });
t('AC1 the guard sees a named-import write to a queue.json', probe.stderr.includes('QUEUE-WRITE'), true);

let logged = '';
const srv = spawn('node', ['--import', guardUrl, BIN, 'serve'], { env, cwd: T });
srv.stdout.on('data', (d) => { logged += d; });
srv.stderr.on('data', (d) => { logged += d; });
process.on('exit', () => srv.kill());
for (let i = 0; i < 300 && !logged.includes('listening'); i++) await new Promise((r) => setTimeout(r, 50));
t('the server starts on the test port', logged.includes(`listening on http://127.0.0.1:${PORT}`), true);

const ORIGIN = `http://127.0.0.1:${PORT}`;
function call(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, method, path, headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const signed = await new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: PORT, method: 'POST', path: '/api/auth/exchange',
    headers: { Host: `127.0.0.1:${PORT}`, Origin: ORIGIN, 'Content-Type': 'application/json' } }, (res) => {
    let text = ''; res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ cookie: String(res.headers['set-cookie'] ?? '').split(';')[0], load: JSON.parse(text).loadToken }));
  });
  req.on('error', reject); req.end(JSON.stringify({ token: TOKEN }));
});
const auth = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: signed.cookie, 'X-Desk-Load': signed.load };
const post = (path, body) => call('POST', path, { headers: auth, body: JSON.stringify(body) });
// Routes name a repo by its slug; needs-you's argv names it by its name.
const SLUG = { 'studia-web': 'acme__studia-web', 'desk-skills': 'acme__desk-skills' };
const record = (repoName, key, body) => post(`/api/repos/${SLUG[repoName]}/tickets/${key}/record`, body);
const answer = (repoName, key, body) => post(`/api/repos/${SLUG[repoName]}/tickets/${key}/answer`, body);
const last = () => calls().at(-1);

// ---- AC2: the record request runs needs-you's record with the text as its own argument
const r2 = await record('studia-web', 'SV-3844', { action: 'answer', text: 'use the blue one' });
t('AC2 the record answers 200', r2.status, 200);
t('AC2 it runs needs-you.mjs record studia-web SV-3844 answer with the text as one argument', [last()?.file, last()?.argv], ['needs-you.mjs', ['record', 'studia-web', 'SV-3844', 'answer', 'use the blue one']]);
t('AC2 it returns the exit code, stdout and stderr as written', r2.json, { exit: 0, stdout: 'recorded\n', stderr: '' });

// ---- AC3, AC4, AC5: the exit code picks the status
ctl({ 'SV-3844': { exit: 10, stdout: 'nothing yet: the pass reads it next\n' } });
const r3 = await record('studia-web', 'SV-3844', { action: 'answer', text: 'x' });
t('AC3 exit 10 is 202 with the command\'s stdout', [r3.status, r3.json?.exit, r3.json?.stdout], [202, 10, 'nothing yet: the pass reads it next\n']);
ctl({ 'SV-3844': { exit: 11, stdout: 'studia-web SV-3844: answer needs the text to record.\n', stderr: '' } });
const r4 = await record('studia-web', 'SV-3844', { action: 'answer', text: 'y' });
t('AC4 exit 11 is 409 with the command\'s stdout as written', [r4.status, r4.json?.exit, r4.json?.stdout], [409, 11, 'studia-web SV-3844: answer needs the text to record.\n']);
ctl({ 'SV-3844': { exit: 3, stdout: 'half\n', stderr: 'boom\n' } });
const r5 = await record('studia-web', 'SV-3844', { action: 'answer', text: 'z' });
t('AC5 any other exit is 500 with its exit code, stdout and stderr', [r5.status, r5.json], [500, { exit: 3, stdout: 'half\n', stderr: 'boom\n' }]);
ctl({ 'SV-3844': { exit: 1 } });
t('AC5 exit 1 is 500 too', (await record('studia-web', 'SV-3844', { action: 'answer', text: 'z' })).status, 500);
ctl({});

// ---- AC6: shell syntax in the text reaches the command unchanged, as one argument
const nasty = 'ok; rm -rf ~ && echo "$(whoami)" `id` | tee /tmp/x > /dev/null\nnext line';
const before6 = calls().length;
const r6 = await record('studia-web', 'SV-3844', { action: 'answer', text: nasty });
t('AC6 the text arrives unchanged as the last argument', [r6.status, last()?.argv.length, last()?.argv.at(-1) === nasty], [200, 5, true]);
t('AC6 exactly one command ran', calls().length - before6, 1);
const r6a = await answer('studia-web', 'SV-3845', { text: '$(whoami); rm -rf ~' });
t('AC6 answer.mjs gets it unchanged as its last argument', [r6a.status, last()?.file, last()?.argv], [200, 'answer.mjs', ['SV-3845', '$(whoami); rm -rf ~']]);

// ---- AC7: a key that is not a key, a repo not configured, or an action not offered: 400, nothing runs
const before7 = calls().length;
for (const [name, p, body] of [
  ['a lower-case key', '/api/repos/acme__studia-web/tickets/sv-3844/record', { action: 'answer', text: 'a' }],
  ['a key with no dash', '/api/repos/acme__studia-web/tickets/SV3844/record', { action: 'answer', text: 'a' }],
  ['an encoded path in the key', '/api/repos/acme__studia-web/tickets/..%2FSV-1/record', { action: 'answer', text: 'a' }],
  ['a key with a flag in it', '/api/repos/acme__studia-web/tickets/--approve/answer', { text: 'a' }],
  ['a repo that is not configured', '/api/repos/nope/tickets/SV-3844/record', { action: 'answer', text: 'a' }],
  ['a repo named by its name, not its slug', '/api/repos/studia-web/tickets/SV-3844/record', { action: 'answer', text: 'a' }],
  ['an answer for a ticket with no question open', '/api/repos/acme__studia-web/tickets/SV-3846/answer', { text: 'a' }],
  ['an action the item does not offer', '/api/repos/acme__studia-web/tickets/SV-3844/record', { action: 'drop' }],
  ['an action with an argument', '/api/repos/acme__studia-web/tickets/SV-3844/record', { action: 'answer --all', text: 'a' }],
  ['a ticket in another repo', '/api/repos/acme__desk-skills/tickets/SV-3844/record', { action: 'answer', text: 'a' }],
  ['a ticket that needs nothing', '/api/repos/acme__studia-web/tickets/SV-9999/record', { action: 'answer', text: 'a' }],
  ['an answer for a ticket in no batch', '/api/repos/acme__studia-web/tickets/SV-9999/answer', { text: 'a' }],
  ['an approval on a ticket with nothing awaiting one', '/api/repos/acme__studia-web/tickets/SV-3844/answer', { text: 'yes', approve: true, digest: createHash('sha256').update('yes').digest('hex') }],
  ['answer text that reads as a flag', '/api/repos/acme__studia-web/tickets/SV-3845/answer', { text: '--approve' }],
  ['text that is not a string', '/api/repos/acme__studia-web/tickets/SV-3844/record', { action: 'answer', text: ['a', 'b'] }],
]) {
  const r = await post(p, body);
  t(`AC7 ${name} is refused with 400`, r.status, 400);
}
t('AC7 no command ran for any of them', calls().length - before7, 0);
const notJson = await call('POST', '/api/repos/acme__studia-web/tickets/SV-3844/record', { headers: { ...auth, 'Content-Type': 'text/plain' }, body: 'action=answer' });
t('a write that is not JSON is refused', notJson.status, 415);
const asGet = await call('GET', '/api/repos/acme__studia-web/tickets/SV-3844/record', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } });
t('a write route read with GET is refused', asGet.status, 405);
const noLoad = await call('POST', '/api/repos/acme__studia-web/tickets/SV-3844/record', { headers: { ...auth, 'X-Desk-Load': 'f'.repeat(64) }, body: JSON.stringify({ action: 'answer', text: 'a' }) });
const foreign = await call('POST', '/api/repos/acme__studia-web/tickets/SV-3844/record', { headers: { ...auth, Origin: 'http://evil.example' }, body: JSON.stringify({ action: 'answer', text: 'a' }) });
t('a write without the per-load token, or from another Origin, is refused and runs nothing', [noLoad.status, foreign.status, calls().length - before7], [401, 403, 0]);

// ---- AC8: two writes for one repo run one after the other, and answer in order
ctl({ 'SV-3844': { sleep: 700, stdout: 'first\n' }, 'SV-3845': { stdout: 'second\n' } });
const order = [];
const n8 = calls().length;
const a8 = record('studia-web', 'SV-3844', { action: 'answer', text: 'one' }).then((r) => { order.push(r.json?.stdout); return r; });
const b8 = record('studia-web', 'SV-3845', { action: 'resume', text: 'two' }).then((r) => { order.push(r.json?.stdout); return r; });
await Promise.all([a8, b8]);
const [c1, c2] = calls().slice(n8);
t('AC8 both ran', [c1?.argv[2], c2?.argv[2]], ['SV-3844', 'SV-3845']);
t('AC8 the second started only after the first exited', c2?.start >= c1?.end, true);
t('AC8 the window got the results in order', order, ['first\n', 'second\n']);

// ---- AC9: a write for another repo does not wait
ctl({ 'SV-3844': { sleep: 1500, stdout: 'slow\n' }, 'DS-1': { stdout: 'quick\n' } });
const order9 = [];
const n9 = calls().length;
const sw = record('studia-web', 'SV-3844', { action: 'answer', text: 'slow' }).then((r) => order9.push(r.json?.stdout));
await new Promise((r) => setTimeout(r, 300));
const ds = record('desk-skills', 'DS-1', { action: 'answer', text: 'quick' }).then((r) => order9.push(r.json?.stdout));
await Promise.all([sw, ds]);
const run9 = Object.fromEntries(calls().slice(n9).map((c) => [c.argv[2], c]));
t('AC9 desk-skills\'s write finished while studia-web\'s was still running', [order9, run9['DS-1']?.end < run9['SV-3844']?.end], [['quick\n', 'slow\n'], true]);
ctl({});

// ---- AC11: approving a parked gate block runs answer.mjs with --approve, in the repo's checkout
const sha = (s) => createHash('sha256').update(s).digest('hex');
const SHOWN = sha('The fix is in PR #12.');
const r11 = await answer('studia-web', 'SV-3845', { text: 'approved as written', approve: true, digest: SHOWN });
t('AC11 the approval answers 200', r11.status, 200);
t('AC11 it runs answer.mjs SV-3845 --approve with the text', [last()?.file, last()?.argv], ['answer.mjs', ['SV-3845', '--approve', 'approved as written']]);
t('AC11 it runs in studia-web\'s checkout', realpathSync(last()?.cwd ?? T), realpathSync(SW_ROOT));
ctl({ 'SV-3845': { exit: 11, stdout: 'SV-3845: refused\n' } });
const r11b = await answer('studia-web', 'SV-3845', { text: 'approved', approve: true, digest: SHOWN });
t('AC11 its result follows the same rules', [r11b.status, r11b.json?.stdout], [409, 'SV-3845: refused\n']);
ctl({});
const n11 = calls().length;
const staleText = await answer('studia-web', 'SV-3845', { text: 'approved', approve: true, digest: sha('The fix is in PR #11.') });
const unshown = await answer('studia-web', 'SV-3845', { text: 'approved', approve: true });
const asText = await answer('studia-web', 'SV-3845', { text: 'approved', approve: true, digest: 'The fix is in PR #12.' });
const shownAlone = await answer('studia-web', 'SV-3845', { text: 'go on', digest: SHOWN });
t('an approval of text the park no longer holds is refused with 409 and runs nothing',
  [staleText.status, /changed since it was shown/.test(staleText.json?.error?.message ?? ''), calls().length - n11], [409, true, 0]);
t('an approval that sends no digest, or text in its place, or a digest on an answer that approves nothing, is refused with 400',
  [unshown.status, asText.status, shownAlone.status, calls().length - n11], [400, 400, 400, 0]);
const r11c = await answer('desk-skills', 'DS-7', { text: 'approved', approve: true, digest: sha(DS7_BODY) });
t('DS-739 a write longer than the route\'s body cap is approved by its digest', [DS7_BODY.length > 6 * 2000 + 1024, r11c.status], [true, 200]);
t('AC11 a ticket live in a named batch is approved there, not as its archived copy in the standing batch',
  [r11c.status, last()?.argv, realpathSync(last()?.queue ?? T)], [200, ['DS-7', '--approve', 'approved'], realpathSync(E1_QUEUE)]);
const r11d = await record('desk-skills', 'DS-7', { action: 'resume', text: 'go on' });
t('a record for a ticket live in a named batch names that batch to needs-you', [r11d.status, last()?.argv.slice(0, 4)], [200, ['record', 'desk-skills:E-1', 'DS-7', 'resume']]);

// ---- DS-737: the record route takes needs-you's item keys, not only ticket keys, while it lists them
const rSubOff = await record('desk-skills', 'subscription-off', { action: 'not-now' });
t('DS-737 an item key needs-you lists is recorded', [rSubOff.status, last()?.argv], [200, ['record', 'desk-skills', 'subscription-off', 'not-now']]);
const beforeUsage = calls().length;
const rUsage = await record('desk-skills', 'usage-limit', { action: 'not-now' });
t('DS-1300 a usage hold, a note and no item, is refused with 400 and runs nothing', [rUsage.status, calls().length - beforeUsage], [400, 0]);
const before737 = calls().length;
for (const [name, p, body] of [
  ['an item key the repo does not list', '/api/repos/acme__desk-skills/tickets/step%3Anope/record', { action: 'done' }],
  ['an item key that starts with a dash', '/api/repos/acme__desk-skills/tickets/-usage-limit/record', { action: 'not-now' }],
  ['an item key with a control character', '/api/repos/acme__desk-skills/tickets/usage%0Alimit/record', { action: 'not-now' }],
  ['an item key on the answer route', '/api/repos/acme__desk-skills/tickets/usage-limit/answer', { text: 'a' }],
]) t(`DS-737 ${name} is refused with 400`, (await post(p, body)).status, 400);
t('DS-737 no command ran for any of them', calls().length - before737, 0);

// ---- DS-737: undo-not-now clears the newest entry put off in the last 2 minutes, in its batch's state
const DS_STATE = join(env.HOME, '.desk-autopilot', 'acme__desk-skills');
const E1_STATE = join(DS_STATE, 'batches', 'E-1');
const undo = (key, body = {}) => post(`/api/repos/acme__desk-skills/tickets/${key}/undo-not-now`, body);
const putOff = (dir, entry) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'not-now.jsonl'), `${entry.map((e) => JSON.stringify(e)).join('\n')}\n`); };
const ago = (ms) => new Date(Date.now() - ms).toISOString();
putOff(DS_STATE, [{ key: 'a1', question: 'is DS-1 still wanted?', ticket: 'DS-1', at: ago(10 * 60_000), inputs: {}, hash: 'x' }]);
const before737u = calls().length;
const stale = await undo('DS-1');
t('DS-737 an entry put off 10 minutes ago is not taken back: 400, nothing runs', [stale.status, calls().length - before737u], [400, 0]);
putOff(DS_STATE, [{ key: 'a1', question: 'is DS-1 still wanted?', ticket: 'DS-1', at: ago(60_000), inputs: {}, hash: 'x' }]);
// b1 and d1 carry a deadline, as every entry written now does: one without is re-keyed when it is read.
putOff(E1_STATE, [{ key: 'b1', question: 'DS-1 in E-1: start it?', ticket: 'DS-1', at: ago(5_000), deadline: ago(-86_400_000), inputs: {}, hash: 'y' },
  { key: 'c1', question: 'DS-9 something else', ticket: 'DS-9', at: ago(1_000), inputs: {}, hash: 'z' }]);
const fresh = await undo('DS-1');
t('DS-737 undo-not-now runs not-now.mjs clear with the newest entry\'s key for that key', [fresh.status, last()?.file, last()?.argv], [200, 'not-now.mjs', ['clear', '--key', 'b1']]);
t('DS-737 it runs in the state of the batch holding that entry', realpathSync(last()?.state ?? T), realpathSync(E1_STATE));
t('DS-737 undo-not-now with a body is refused', (await undo('DS-1', { text: 'x' })).status, 400);
t('DS-737 undo-not-now for a key with nothing put off is refused', (await undo('DS-2')).status, 400);
// A machine-level item (the screenshot uploader's page) is put off in desk's own register, not a batch's.
putOff(env.DESK_HOME, [{ key: 'd1', question: 'PAGE-1: the uploader is down', ticket: 'PAGE-1', at: ago(3_000), deadline: ago(-86_400_000), inputs: {}, hash: 'w' }]);
const deskLevel = await undo('PAGE-1');
t('DS-737 undo-not-now finds an entry put off in desk\'s own register', [deskLevel.status, last()?.argv], [200, ['clear', '--key', 'd1']]);
t('DS-737 and clears it in that register', realpathSync(last()?.state ?? T), realpathSync(env.DESK_HOME));

// ---- DS-1842: bring-back clears the entry of the item needs-you lists as put off for the key, however
// long ago. DS-3 to DS-6 are parked for this section only; each entry is one needs-you's own lookup reads.
const bringBack = (key, body = {}) => post(`/api/repos/acme__desk-skills/tickets/${key}/bring-back`, body);
const days = (n) => n * 86_400_000;
const { putOffEntry } = await import(pathToFileURL(join(dirname(BIN), 'not-now.mjs')).href);
const DS_QUEUE = join(DS_HOME, 'queue.json');
const dsQueueWas = readFileSync(DS_QUEUE, 'utf8');
const asks = (k) => `${k}: start it?`;
{
  const q = JSON.parse(dsQueueWas);
  for (const k of ['DS-3', 'DS-4', 'DS-5', 'DS-6']) q.tickets[k] = { key: k, state: 'parked', lane: 'A', park: { question: asks(k), since: ago(days(10)) } };
  writeFileSync(DS_QUEUE, JSON.stringify(q));
}
const offFor = (k, question, msAgo, more = {}) => ({ ...putOffEntry({ ticket: k, question, inputs: {}, by: 'Ben', at: ago(msAgo), days: 7 }), ...more });
// DS-3's put-off is three days old, and a newer entry is left under it from a question it no longer asks.
const e3 = offFor('DS-3', asks('DS-3'), days(3));
putOff(DS_STATE, [e3, offFor('DS-3', 'DS-3: an earlier question?', days(1)),
  offFor('DS-4', asks('DS-4'), days(9)),
  offFor('DS-5', asks('DS-5'), days(1), { dismissed: true }),
  offFor('DS-6', 'DS-6: an earlier question?', days(1))]);
const back = await bringBack('DS-3');
t('DS-1842 AC3 bring-back of an item put off 3 days ago runs not-now.mjs clear --key with the key of the entry that holds it, not a newer one under the same ticket',
  [back.status, last()?.file, last()?.argv], [200, 'not-now.mjs', ['clear', '--key', e3.key]]);
t('DS-1842 AC3 it runs in the state of the batch holding that entry', realpathSync(last()?.state ?? T), realpathSync(DS_STATE));
t('DS-1842 undo-not-now still takes back nothing that old', (await undo('DS-3')).status, 400);
const before1842 = calls().length;
const none = await bringBack('DS-2');
t('DS-1842 AC4 bring-back of a key with nothing put off is 400 with the sentence, running nothing',
  [none.status, none.json?.error?.code, none.json?.error?.message, calls().length - before1842],
  [400, 'bring-back', 'Nothing is put off for DS-2 in desk-skills, so there is nothing to bring back.', 0]);
t('DS-1842 AC4 a put-off past its deadline is not put off: 400, nothing runs', [(await bringBack('DS-4')).status, calls().length - before1842], [400, 0]);
t('DS-1842 a dropped item is not put off either: 400, nothing runs', [(await bringBack('DS-5')).status, calls().length - before1842], [400, 0]);
t('DS-1842 AC4 an item asked again, with only an entry it no longer keys to, is not put off: 400, nothing runs', [(await bringBack('DS-6')).status, calls().length - before1842], [400, 0]);
t('DS-1842 bring-back with a body is refused, running nothing', [(await bringBack('DS-3', { text: 'x' })).status, calls().length - before1842], [400, 0]);
// DS-1847: both batches' base pushes are put off, under one item key and one entry key, E-1's the longer ago.
writeFileSync(DS_QUEUE, JSON.stringify({ ...JSON.parse(readFileSync(DS_QUEUE, 'utf8')), base_push_ask: { base: 'epic/w', source: 'main' } }));
const listed1847 = () => JSON.parse(spawnSync('node', [join(dirname(BIN), 'needs-you.mjs'), 'list', '--json', '--no-settle', '--item', 'base-push', 'desk-skills'], { env, encoding: 'utf8' }).stdout);
const pushOff = (batch, msAgo) => ({ ...putOffEntry({ ticket: 'base-push', cause: 'base-push', subject: '', question: 'base-push base-push', by: 'Ben', at: ago(msAgo),
  inputs: { ticket: 'base-push', need: asked1847.find((i) => i.batch === batch)?.question } }) });
const asked1847 = listed1847().items;
const newer = pushOff('desk-skills', days(1)), older = pushOff('desk-skills:E-1', days(2));
putOff(DS_STATE, [newer]);
putOff(E1_STATE, [older]);
t('DS-1847 two batches list a put-off base push under one key and one entry key', listed1847().put_off_items.map((i) => [i.batch, i.key, i.entry_key]).sort(),
  [['desk-skills', 'base-push', newer.key], ['desk-skills:E-1', 'base-push', newer.key]]);
for (const [batch, dir] of [['desk-skills:E-1', E1_STATE], ['desk-skills', DS_STATE]]) {
  const r = await bringBack('base-push', { batch, entry_key: newer.key });
  t(`DS-1847 bring-back naming ${batch} clears the entry in that batch's state`, [r.status, last()?.argv, realpathSync(last()?.state ?? T)], [200, ['clear', '--key', newer.key], realpathSync(dir)]);
}
const before1847 = calls().length;
t('DS-1847 a batch or an entry with nothing put off is 400, and so is one that is not text; nothing runs',
  [(await bringBack('base-push', { batch: 'desk-skills:nope', entry_key: newer.key })).json?.error?.code, (await bringBack('base-push', { batch: 'desk-skills', entry_key: 'nope' })).json?.error?.code,
    (await bringBack('base-push', { batch: ['desk-skills'] })).json?.error?.code, calls().length - before1847], ['bring-back', 'bring-back', 'body', 0]);
// The entry is read from the register, so one there that no longer puts the item off is refused too.
putOff(E1_STATE, [{ ...older, dismissed: true }]);
putOff(DS_STATE, [{ ...newer, deadline: ago(days(1)) }]);
for (const [what, key, batch] of [['dropped', 'base-push', 'desk-skills:E-1'], ['past its deadline', 'base-push', 'desk-skills']]) {
  t(`DS-1847 an entry ${what} is 400, running nothing`, [(await bringBack(key, { batch, entry_key: newer.key })).json?.error?.code, calls().length - before1847], ['bring-back', 0]);
}
putOff(DS_STATE, [newer]);
t('DS-1847 an entry sent with another item\'s key is 400, running nothing', [(await bringBack('base-sync', { batch: 'desk-skills', entry_key: newer.key })).json?.error?.code, calls().length - before1847], ['bring-back', 0]);
putOff(DS_STATE, []);
putOff(E1_STATE, []);
// DS-1847: both batches record one failing health check, a hold that is the repo's, and E-1 passed last,
// so a list of every repo, the Inbox's, reads E-1 first and a list of this repo the standing batch.
{
  const needsYou = (...args) => spawnSync('node', [join(dirname(BIN), 'needs-you.mjs'), ...args], { env, encoding: 'utf8' });
  const offRows = (...word) => JSON.parse(needsYou('list', '--json', ...(word.length ? ['--no-settle'] : ['--mirror']), ...word).stdout).put_off_items.filter((i) => i.key === 'repo-stalled');
  for (const [dir, queue, batch, mins] of [[DS_STATE, DS_QUEUE, 'w', 5], [E1_STATE, E1_QUEUE, 'E-1', 1]]) {
    mkdirSync(join(dir, 'orchestrators'), { recursive: true });
    writeFileSync(join(dir, 'orchestrators', 'q.json'), JSON.stringify({ queue, batch, pid: 1, at: ago(mins * 60_000) }));
    writeFileSync(join(dir, 'health.json'), JSON.stringify({ at: ago(mins * 60_000), failing: ['database'], holding: ['database'], since: { database: ago(30 * 60_000) },
      results: { database: { ok: false, why: 'docker not found' } }, fixes: { database: 'start Docker' } }));
  }
  const recorded = needsYou('record', 'desk-skills', 'repo-stalled', 'not-now');
  const [inbox, ...more] = offRows();
  t('DS-1847 a health hold two batches share is put off once, listed first under E-1, whose pass was last', [recorded.status, more.length, inbox?.id], [0, 0, 'desk-skills:E-1:repo-stalled:repo-stalled']);
  t('DS-1847 every list names it by the batch whose register keeps it', [inbox, ...offRows('desk-skills')].map((i) => [i?.batch, i?.entry_key]), [['desk-skills', inbox?.entry_key], ['desk-skills', inbox?.entry_key]]);
  const r = await bringBack('repo-stalled', { batch: inbox?.batch, entry_key: inbox?.entry_key });
  t('DS-1847 bring-back of it, named as the Inbox lists it, clears its entry in the standing batch\'s state',
    [r.status, last()?.argv, realpathSync(last()?.state ?? T)], [200, ['clear', '--key', inbox?.entry_key], realpathSync(DS_STATE)]);
  for (const dir of [DS_STATE, E1_STATE]) for (const f of [join('orchestrators', 'q.json'), 'health.json']) rmSync(join(dir, f));
  putOff(DS_STATE, []);
}
// DS-1847: the machine's items are kept in desk's home. desk-skills's standing batch is quiet with nothing
// that needs the person, so the Inbox's list leaves it out and reads E-1, or, with E-1 idle too, neither.
{
  const needsYou = (...args) => spawnSync('node', [join(dirname(BIN), 'needs-you.mjs'), ...args], { env, encoding: 'utf8' });
  const listed = () => JSON.parse(needsYou('list', '--json', '--mirror').stdout);
  const e1Was = readFileSync(E1_QUEUE, 'utf8');
  const cfg = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__desk-skills', 'config.md'), cfgWas = readFileSync(cfg, 'utf8');
  const uploads = join(env.DESK_HOME, 'upload-queue.json');
  const signins = join(env.HOME, '.desk-autopilot', 'health-browser-signin');
  const pass = join(E1_STATE, 'orchestrators', 'q.json');
  const quiet = (batch) => JSON.stringify({ version: 1, batch, concurrency: 1, tickets: {} });
  writeFileSync(DS_QUEUE, quiet('w'));
  writeFileSync(pass, JSON.stringify({ queue: E1_QUEUE, batch: 'E-1', pid: 1, at: ago(60_000) }));
  writeFileSync(uploads, JSON.stringify({ jobs: [], page: { at: ago(60_000), why: "GitHub's PR page changed", repo: 'acme/desk-skills', pr: 9 } }));
  mkdirSync(signins, { recursive: true });
  writeFileSync(join(signins, 'abc.json'), JSON.stringify({ at: ago(60_000), why: 'expired', state: DS_STATE, slug: 'acme__desk-skills', file: '/p.json' }));
  writeFileSync(cfg, cfgWas.replace('| Preferred dev-server port', '| Worker location | `local` | `cloud` |\n| Preferred dev-server port'));
  const KEYS = ['upload-page', 'login-trust:default', 'browser-signin:abc'];
  for (const key of KEYS) t(`DS-1847 ${key} is put off`, needsYou('record', 'desk-skills', key, 'not-now').status, 0);
  const check = async (keys, when, id) => {
    const off = listed().put_off_items;
    for (const key of keys) {
      const [inbox, ...more] = off.filter((i) => i.key === key);
      t(`DS-1847 ${key} put off, ${when}: the Inbox lists it once`, [more.length, inbox?.id.split(`:${key}`)[0]], [0, id]);
      const ran = calls().length;
      const r = await bringBack(key, { batch: inbox?.batch ?? '', entry_key: inbox?.entry_key ?? '' });
      t(`DS-1847 ${key} put off, ${when}: bring-back named as the Inbox lists it clears its entry in desk's home`,
        [r.status, calls().length - ran, last()?.argv, realpathSync(last()?.state ?? T)], [200, 1, ['clear', '--key', inbox?.entry_key], realpathSync(env.DESK_HOME)]);
    }
  };
  await check(KEYS, 'the standing batch quiet and E-1 live', 'desk-skills:E-1');
  // Both batches quiet: a login's item stays with its own repo, never another repo's batch.
  rmSync(pass);
  writeFileSync(E1_QUEUE, quiet('E-1'));
  await check(KEYS.slice(1), 'its repo off the home screen', 'desk-skills');
  for (const f of [uploads, join(signins, 'abc.json')]) rmSync(f);
  // A login's item about a repo with no batch at all is listed, and brought back, in the machine's home.
  writeFileSync(cfg, cfgWas);
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__idle'), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__idle', 'config.md'), cfgWas.replace('| Preferred dev-server port', '| Worker location | `local` | `cloud` |\n| Preferred dev-server port'));
  putOff(env.DESK_HOME, []);
  const trust = (i) => i.key === 'login-trust:default';
  const asked = listed().items.find(trust);
  t('DS-1847 a login yet to trust a repo with no batch is put off where it is listed', needsYou('record', asked?.batch ?? '', 'login-trust:default', 'not-now').status, 0);
  const orphan = listed().put_off_items.find(trust);
  const back2 = await post(`/api/repos/acme__${orphan?.repo}/tickets/login-trust:default/bring-back`, { batch: orphan?.batch ?? '', entry_key: orphan?.entry_key ?? '' });
  t('DS-1847 and brought back there', [back2.status, last()?.argv, realpathSync(last()?.state ?? T)], [200, ['clear', '--key', orphan?.entry_key], realpathSync(env.DESK_HOME)]);
  // The machine's home is the live repo that passed last, so it moves between the Inbox's list and the
  // click: that login's item, and desk waiting on macOS, are still found in desk's home.
  const passed = (dir, queue, batch, msAgo) => { mkdirSync(join(dir, 'orchestrators'), { recursive: true }); writeFileSync(join(dir, 'orchestrators', 'q.json'), JSON.stringify({ queue, batch, pid: 1, at: ago(msAgo) })); };
  const SW_STATE = join(env.HOME, '.desk-autopilot', 'acme__studia-web'), SW_QUEUE = join(env.DESK_HOME, 'repos', 'acme__studia-web', 'queue.json');
  passed(SW_STATE, SW_QUEUE, 'w', 3 * 60_000);
  passed(DS_STATE, DS_QUEUE, 'w', 2 * 60_000);
  const release = join(env.HOME, '.desk-autopilot', 'maintenance', 'release.json');
  const macosWait = (hours) => { mkdirSync(dirname(release), { recursive: true }); writeFileSync(release, JSON.stringify({ macos_wait: { base: 'a'.repeat(40), head: 'c'.repeat(40), since: ago(hours * 3_600_000), fault: null } })); };
  macosWait(13);
  t('DS-1847 macos-wait is put off in the machine\'s home', needsYou('record', 'desk-skills', 'macos-wait', 'not-now').status, 0);
  // An hour later its age has moved, which does not end the put-off.
  macosWait(14);
  const moving = listed().put_off_items;
  passed(SW_STATE, SW_QUEUE, 'w', 0);
  for (const key of ['macos-wait', 'login-trust:default']) {
    const inbox = moving.find((i) => i.key === key);
    t(`DS-1847 ${key} is listed as put off under the repo that passed last`, inbox?.batch, 'desk-skills');
    const ran = calls().length;
    const r = await bringBack(key, { batch: inbox?.batch ?? '', entry_key: inbox?.entry_key ?? '' });
    t(`DS-1847 ${key}: once another repo has passed since, bring-back still clears its entry in desk's home`,
      [r.status, calls().length - ran, last()?.argv, realpathSync(last()?.state ?? T)], [200, 1, ['clear', '--key', inbox?.entry_key], realpathSync(env.DESK_HOME)]);
  }
  const ran = calls().length;
  t('DS-1847 an entry desk\'s home does not hold is still refused there: 400, nothing runs', [(await bringBack('macos-wait', { batch: 'desk-skills', entry_key: 'nope' })).status, calls().length - ran], [400, 0]);
  rmSync(release);
  rmSync(join(SW_STATE, 'orchestrators', 'q.json'));
  rmSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__idle'), { recursive: true });
  putOff(env.DESK_HOME, []);

  // A PR no ticket owns that both batches record, neither handed over, so the merge driver skips both and
  // the item names the one it reads: the standing batch, unless the Inbox leaves that one out as quiet.
  writeFileSync(cfg, `${cfgWas}\n## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`autopilot-merge\` | x | \`yes\` | \`yes\` |\n| \`pr-merge-green\` | x | \`yes\` | \`yes\` |\n\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Main deploys production | \`no\` |\n| Local review command | \`/desk-review\` |\n`);
  const PR = 'ticketless:9';
  const recording = (batch, title) => JSON.stringify({ ...JSON.parse(quiet(batch)), ticketless_prs: [{ pr: 9, title, branch: 'fix/flaky', since: ago(days(1)) }] });
  writeFileSync(DS_QUEUE, recording('w', 'fix: an older title'));
  writeFileSync(E1_QUEUE, recording('E-1', 'fix: the flaky spec'));
  rmSync(join(DS_STATE, 'orchestrators', 'q.json'));
  passed(E1_STATE, E1_QUEUE, 'E-1', 60_000);
  t('DS-1847 a PR two batches record is put off for the named one', needsYou('record', 'desk-skills:E-1', PR, 'not-now').status, 0);
  const bothWays = async (when, id) => {
    const [inbox, ...more] = listed().put_off_items.filter((i) => i.key === PR);
    t(`DS-1847 ${PR} put off, ${when}: the Inbox lists it once, named by the repo`, [more.length, inbox?.id, inbox?.batch], [0, `${id}:${PR}:ticketless`, 'desk-skills']);
    const r = await bringBack(PR, { batch: inbox?.batch ?? '', entry_key: inbox?.entry_key ?? '' });
    t(`DS-1847 ${PR} put off, ${when}: bring-back clears its entry in the standing batch's state`,
      [r.status, last()?.argv, realpathSync(last()?.state ?? T)], [200, ['clear', '--key', inbox?.entry_key], realpathSync(DS_STATE)]);
  };
  await bothWays('the standing batch quiet and E-1 live', 'desk-skills:E-1');
  passed(DS_STATE, DS_QUEUE, 'w', 5 * 60_000);
  await bothWays('both live and E-1 passed last', 'desk-skills');
  // The standing batch stopped while the PR waited on a reviewer, and only E-1's record has the answer: this
  // repo's own list reads the old record, so has nothing put off for it, while the Inbox's list has it.
  const waited = JSON.parse(recording('w', 'fix: an older title'));
  waited.ticketless_prs[0].waiting_on = ['carol'];
  writeFileSync(DS_QUEUE, JSON.stringify(waited));
  rmSync(join(DS_STATE, 'orchestrators', 'q.json'));
  t(`DS-1847 ${PR}: this repo's own list has it waiting on its reviewer, not put off`, JSON.parse(needsYou('list', '--json', '--no-settle', '--item', PR, 'desk-skills').stdout).put_off_items, []);
  await bothWays('the stopped standing batch\'s record still waiting on a reviewer', 'desk-skills:E-1');
  writeFileSync(DS_QUEUE, recording('w', 'fix: an older title'));
  passed(DS_STATE, DS_QUEUE, 'w', 5 * 60_000);
  // One put off before it was keyed on words the batches share, on the item's whole question.
  putOff(DS_STATE, []);
  const whole = listed().items.find((i) => i.key === PR)?.question;
  putOff(DS_STATE, [putOffEntry({ ticket: PR, cause: 'ticketless', subject: '', question: `${PR} ticketless`, at: ago(days(1)), inputs: { ticket: PR, need: whole } })]);
  t('DS-1847 one put off on its whole question before stays put off', listed().put_off_items.some((i) => i.key === PR), true);
  for (const dir of [DS_STATE, E1_STATE]) rmSync(join(dir, 'orchestrators', 'q.json'));
  putOff(DS_STATE, []);
  writeFileSync(cfg, cfgWas);
  writeFileSync(E1_QUEUE, e1Was);
}
writeFileSync(DS_QUEUE, dsQueueWas);

// ---- DS-737: a record's batch picks the item of that batch; a batch that lists nothing for it is refused
const rBatch = await record('desk-skills', 'DS-7', { action: 'resume', text: 'go on', batch: 'desk-skills:E-1' });
t('DS-737 a record naming the item\'s batch records it there', [rBatch.status, last()?.argv.slice(0, 4)], [200, ['record', 'desk-skills:E-1', 'DS-7', 'resume']]);
const before737b = calls().length;
const rOther = await record('desk-skills', 'DS-7', { action: 'resume', text: 'go on', batch: 'desk-skills' });
t('DS-737 a record naming a batch that does not list the key is 400, offering nothing',
  [rOther.status, rOther.json?.error?.code, /nothing there needs you/.test(rOther.json?.error?.message ?? '')], [400, 'action', true]);
const rUnknown = await record('desk-skills', 'DS-7', { action: 'resume', text: 'go on', batch: 'nope' });
t('DS-737 an unknown batch is 400 too', [rUnknown.status, rUnknown.json?.error?.code], [400, 'action']);
t('DS-737 a batch that is not a string is 400', (await record('desk-skills', 'DS-7', { action: 'resume', text: 'a', batch: ['x'] })).json?.error?.code, 'batch');
t('DS-737 no command ran for the refused batches', calls().length - before737b, 0);

// ---- DS-737: a session ask's own choices (Plan2) pass the action check; the item must still offer them
const rPlan = await record('desk-skills', 'DS-1', { action: 'Plan2' });
t('DS-737 a mixed-case choice like Plan2 reaches the offered check, not the verb check',
  [rPlan.status, rPlan.json?.error?.message?.startsWith('desk-skills DS-1 does not offer Plan2')], [400, true]);
t('review feedback\'s hand <login> reaches the offered check too', (await record('desk-skills', 'DS-1', { action: 'hand carol' })).json?.error?.message?.startsWith('desk-skills DS-1 does not offer hand carol'), true);
t('DS-737 an action with a space is still refused by the verb check', (await record('desk-skills', 'DS-1', { action: 'Plan 2' })).json?.error?.message, 'That action is not one this route records.');

// ---- DS-737: the Inbox's list carries a usage item's reset, and the recent records log
const RECORDS = join(env.HOME, '.desk-autopilot', 'needs-you-records.jsonl');
writeFileSync(RECORDS, [{ at: ago(7 * 3600_000), batch: 'studia-web', key: 'SV-1', action: 'done', line: 'old' },
  { at: ago(60_000), batch: 'studia-web', key: 'SV-3952', action: 'done', line: 'recorded studia-web SV-3952 done' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
const inbox737 = await call('GET', '/api/inbox?settle=0', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } });
t('DS-737 the usage note carries resets_at as an ISO time', inbox737.json?.usage?.find((i) => i.key === 'usage-limit')?.resets_at, new Date(RESETS * 1000).toISOString());
t('DS-1300 and no usage-limit item is listed', inbox737.json?.items?.some((i) => i.key === 'usage-limit'), false);
t('DS-737 recorded holds the last 6 hours of the records log', inbox737.json?.recorded?.map((e) => [e.key, e.line]), [['SV-3952', 'recorded studia-web SV-3952 done']]);

// ---- A batch grant runs queue.mjs set-batch on that batch's queue, only with the repo's name typed
const SW_QUEUE = join(env.DESK_HOME, 'repos', 'acme__studia-web', 'queue.json');
const grant = (slug, body) => post(`/api/repos/${slug}/batch/approve`, body);
const inbox739 = (await call('GET', '/api/inbox?settle=0', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } })).json;
const inboxGrants = inbox739?.grants;
t('DS-739 the Inbox says which batches a merge grant would let desk merge in', [inboxGrants?.['studia-web'], inboxGrants?.['desk-skills']], [{ merge: 'ask' }, { merge: 'off' }]);
const bpItem = inbox739?.items?.find((i) => i.kind === 'base-push');
t('DS-739 the Inbox marks a base push\'s approve, and only it, as confirmed by typing',
  bpItem?.actions?.map((a) => [a.action, a.confirm ?? null]), [['approve', 'typed'], ['not-now', null]]);
const g8 = await grant('acme__studia-web', { grant: 'merge', confirm: 'studia-web', batch: 'studia-web' });
t('DS-739 AC8 the grant runs queue.mjs set-batch approved.merge=true and answers with its output', [g8.status, last()?.file, last()?.argv, g8.json?.stdout], [200, 'queue.mjs', ['set-batch', 'approved.merge=true'], 'recorded\n']);
t('DS-739 AC8 it runs on studia-web\'s batch queue', realpathSync(last()?.queue ?? T), realpathSync(SW_QUEUE));
const before739 = calls().length;
for (const [name, slug, body, code] of [
  ['AC9 a confirm that is not the repo\'s name', 'acme__studia-web', { grant: 'merge', confirm: 'studia-we', batch: 'studia-web' }, 'confirm'],
  ['AC9 a confirm in another case', 'acme__studia-web', { grant: 'merge', confirm: 'Studia-web', batch: 'studia-web' }, 'confirm'],
  ['AC9 a confirm with a space around it', 'acme__studia-web', { grant: 'merge', confirm: ' studia-web', batch: 'studia-web' }, 'confirm'],
  ['AC9 the slug typed in place of the name', 'acme__studia-web', { grant: 'merge', confirm: 'acme__studia-web', batch: 'studia-web' }, 'confirm'],
  ['AC9 no confirm at all', 'acme__studia-web', { grant: 'merge', batch: 'studia-web' }, 'confirm'],
  ['a grant desk does not read', 'acme__studia-web', { grant: 'deploy', confirm: 'studia-web', batch: 'studia-web' }, 'grant'],
  ['a workers grant, which no screen asks for', 'acme__studia-web', { grant: 'workers', confirm: 'studia-web', batch: 'studia-web' }, 'grant'],
  ['an undraft grant', 'acme__studia-web', { grant: 'undraft', confirm: 'studia-web', batch: 'studia-web' }, 'grant'],
  ['a base push grant, which is needs-you\'s record', 'acme__studia-web', { grant: 'base_push', confirm: 'studia-web', batch: 'studia-web' }, 'grant'],
  ['a batch the repo does not have', 'acme__studia-web', { grant: 'merge', confirm: 'studia-web', batch: 'studia-web:nope' }, 'batch'],
  ['a field the route does not read', 'acme__studia-web', { grant: 'merge', confirm: 'studia-web', batch: 'studia-web', key: 'approved.merge' }, 'fields'],
]) {
  const r = await grant(slug, body);
  t(`DS-739 ${name} is refused with 400`, [r.status, r.json?.error?.code], [400, code]);
}
const off = await grant('acme__desk-skills', { grant: 'merge', confirm: 'desk-skills', batch: 'desk-skills' });
t('DS-739 a merge grant the config would not honour is 409, saying why', [off.status, /autopilot-merge is "no"/.test(off.json?.error?.message ?? '')], [409, true]);
t('DS-739 no command ran for any refused grant', calls().length - before739, 0);
const audit739 = readFileSync(join(env.HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
t('DS-739 the grant is audited with its batch', [audit739.route, audit739.argv, audit739.batch], ['/api/repos/acme__studia-web/batch/approve', ['queue.mjs', 'set-batch', 'approved.merge=true'], 'studia-web']);

// ---- A base push's approve grants the batch, so the record route needs the repo's name typed
const bp = (body) => record('desk-skills', 'base-push', { action: 'approve', batch: 'desk-skills:E-1', ...body });
const before739b = calls().length;
const bpNone = await bp({});
const bpWrong = await bp({ confirm: 'desk' });
const bpOther = await record('studia-web', 'SV-3844', { action: 'answer', text: 'a', confirm: 'studia-web' });
t('DS-739 a base push approved with no confirm, or the wrong one, is 400 and runs nothing',
  [bpNone.status, bpNone.json?.error?.code, bpWrong.status, calls().length - before739b], [400, 'confirm', 400, 0]);
t('DS-739 a confirm on an answer that grants nothing is 400 too', [bpOther.status, bpOther.json?.error?.code], [400, 'confirm']);
const bpOk = await bp({ confirm: 'desk-skills' });
t('DS-739 AC5 with desk-skills typed it runs needs-you\'s approve for the base-push item of that batch', [bpOk.status, last()?.argv], [200, ['record', 'desk-skills:E-1', 'base-push', 'approve']]);

// ---- DS-743: the stop route runs queue.mjs stop <KEY> on a running ticket's batch, and only then
const stop = (slug, key, body = {}) => post(`/api/repos/${slug}/tickets/${key}/stop`, body);
ctl({ 'SV-3847': { exit: 11, stdout: '', stderr: "queue: SV-3847's worker has already printed AUTOPILOT_DONE, so the next pass records it done and stops its session: nothing was changed\n" } });
const s3 = await stop('acme__studia-web', 'SV-3847');
t('DS-743 AC1 a stop runs queue.mjs stop SV-3847', [last()?.file, last()?.argv], ['queue.mjs', ['stop', 'SV-3847']]);
t('DS-743 AC1 it runs in studia-web\'s checkout on its batch\'s queue, waiting for a pass at most 2 minutes',
  [realpathSync(last()?.cwd ?? T), realpathSync(last()?.queue ?? T), last()?.wait], [realpathSync(SW_ROOT), realpathSync(SW_QUEUE), '120000']);
t('DS-743 AC3 exit 11 is 409 with the refusal as written and the state unchanged before and after',
  [s3.status, s3.json?.exit, s3.json?.stderr, s3.json?.before?.state, s3.json?.after?.state, s3.json?.after?.held], [409, 11, "queue: SV-3847's worker has already printed AUTOPILOT_DONE, so the next pass records it done and stops its session: nothing was changed\n", 'running', 'running', false]);
const HELD_AT = new Date().toISOString();
ctl({ 'SV-3847': { exit: 0, stdout: 'SV-3847 stopped: its worker (pid 1) ended; nothing to commit (its worktree was clean); SV-3847 is held, and starts again only once you let it (needs-you: start)\n', hold: HELD_AT } });
const s0 = await stop('acme__studia-web', 'SV-3847');
t('DS-743 AC1 exit 0 is 200 with the output as written, and the ticket read back held', [s0.status, s0.json?.stdout.startsWith('SV-3847 stopped:'), s0.json?.before?.state, s0.json?.after],
  [200, true, 'running', { state: 'parked', held: true, stage: '4/9 verify', at: HELD_AT }]);
ctl({});
const before743 = calls().length;
for (const [name, slug, key, body, status] of [
  ['AC5 a ticket that is not running (it is now held)', 'acme__studia-web', 'SV-3847', {}, 409],
  ['AC5 a ticket that is queued', 'acme__studia-web', 'SV-3846', {}, 409],
  ['AC5 a ticket in no batch of the repo', 'acme__studia-web', 'SV-9999', {}, 409],
  ['AC5 a ticket of another repo', 'acme__desk-skills', 'SV-3846', {}, 409],
  ['a body with anything in it', 'acme__studia-web', 'SV-3846', { force: true }, 400],
  ['a key that is a flag', 'acme__studia-web', '--all', {}, 400],
  ['a key with a path in it', 'acme__studia-web', '..%2FSV-1', {}, 400],
  ['a repo that is not configured', 'nope', 'SV-3846', {}, 400],
]) t(`DS-743 ${name} is refused with ${status}`, (await stop(slug, key, body)).status, status);
t('DS-743 AC5 no command ran for any of them', calls().length - before743, 0);
t('DS-743 a stop read with GET is refused', (await call('GET', '/api/repos/acme__studia-web/tickets/SV-3846/stop', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } })).status, 405);

// ---- the Queue's writes: a move, the workers count and the supervisor, each one of desk's own commands
const queueOf = (slug) => post(`/api/repos/${slug}/move`, {});
const move = (slug, body) => post(`/api/repos/${slug}/move`, body);
const m0 = await move('acme__studia-web', { key: 'SV-3846', to: 1, batch: null });
t('DS-740 AC1 a move runs queue.mjs move SV-3846 1 on studia-web\'s queue', [m0.status, last()?.file, last()?.argv, realpathSync(last()?.queue ?? T)],
  [200, 'queue.mjs', ['move', 'SV-3846', '1'], realpathSync(SW_QUEUE)]);
t('DS-740 AC2 a move that took answers with the ticket\'s Queue row, read after it', [m0.json?.row?.key, m0.json?.lock], ['SV-3846', false]);
t('DS-740 a move to the bottom runs move SV-3846 last', [(await move('acme__studia-web', { key: 'SV-3846', to: 'last' })).status, last()?.argv], [200, ['move', 'SV-3846', 'last']]);
ctl({ 'SV-3846': { exit: 11, stdout: '', stderr: 'queue: the queue is locked by pid 42, which has held it past the 10s wait: nothing was changed. Run this again once that process finishes\n' } });
const mLock = await move('acme__studia-web', { key: 'SV-3846', to: 1 });
t('DS-740 AC4 refused for the queue lock, it is 409 with lock true', [mLock.status, mLock.json?.exit, mLock.json?.lock], [409, 11, true]);
ctl({ 'SV-3846': { exit: 11, stdout: '', stderr: 'queue: position 9 is out of range: give 1 to 3 (the unfinished tickets), or last\n' } });
const mOther = await move('acme__studia-web', { key: 'SV-3846', to: 9 });
t('DS-740 AC3 any other refusal is 409 with lock false and desk\'s words', [mOther.status, mOther.json?.lock, mOther.json?.stderr.startsWith('queue: position 9')], [409, false, true]);
ctl({});
const before740 = calls().length;
for (const [name, slug, body, status] of [
  ['a move with no ticket', 'acme__studia-web', { to: 1 }, 400],
  ['a move to position 0', 'acme__studia-web', { key: 'SV-3846', to: 0 }, 400],
  ['a move to a position given as text', 'acme__studia-web', { key: 'SV-3846', to: '1' }, 400],
  ['a move with another field', 'acme__studia-web', { key: 'SV-3846', to: 1, force: true }, 400],
  ['a move of a key that is a flag', 'acme__studia-web', { key: '--all', to: 1 }, 400],
  ['a move of a ticket in no batch of the repo', 'acme__studia-web', { key: 'SV-9999', to: 1 }, 409],
  ['a move counted in a batch that does not hold the ticket', 'acme__studia-web', { key: 'SV-3846', to: 1, batch: 'other' }, 409],
  ['a move whose batch is not text', 'acme__studia-web', { key: 'SV-3846', to: 1, batch: 3 }, 400],
  ['a move on a batch the repo does not have', 'acme__studia-web:nope', { key: 'SV-3846', to: 1 }, 404],
  ['a move on a repo that is not configured', 'nope', { key: 'SV-3846', to: 1 }, 400],
]) t(`DS-740 ${name} is refused with ${status}`, (await move(slug, body)).status, status);
t('DS-740 an empty move body is refused too', (await queueOf('acme__studia-web')).status, 400);

const workers = (slug, body) => post(`/api/repos/${slug}/workers`, body);
for (const [name, body, status] of [
  ['workers above the repo\'s cap of 3', { n: 4 }, 400],
  ['a negative count', { n: -1 }, 400],
  ['a count given as text', { n: '2' }, 400],
  ['a fraction', { n: 1.5 }, 400],
]) t(`DS-740 ${name} is refused with ${status}`, (await workers('acme__studia-web', body)).status, status);
const capped = await workers('acme__studia-web', { n: 4 });
t('DS-740 AC8 above the cap says where the cap changes', capped.json?.error?.message, "3 is this repo's cap. Change the cap in /desk-setup.");

const sup = (body) => post('/api/repos/acme__studia-web/supervisor', body);
for (const [name, body] of [
  ['turning it off with nothing typed', { on: false }],
  ['turning it off with another name typed', { on: false, confirm: 'studia' }],
  ['turning it on with a name typed', { on: true, confirm: 'studia-web' }],
  ['on given as text', { on: 'false', confirm: 'studia-web' }],
]) t(`DS-740 AC11 ${name} is refused with 400`, (await sup(body)).status, 400);
t('DS-740 none of the refused writes ran a command', calls().length - before740, 0);

const w3 = await workers('acme__studia-web', { n: 3 });
t('DS-740 AC7 workers 3 runs queue.mjs set-batch concurrency=3 concurrency_by=user on studia-web\'s queue', [w3.status, last()?.file, last()?.argv, realpathSync(last()?.queue ?? T)],
  [200, 'queue.mjs', ['set-batch', 'concurrency=3', 'concurrency_by=user'], realpathSync(SW_QUEUE)]);
t('DS-740 AC7 AC9 it answers with the count, the workers running and the machine\'s room', [w3.json?.n, typeof w3.json?.running, typeof w3.json?.room, 'next_pass_at' in (w3.json ?? {})], [3, 'number', 'number', true]);
const w0 = await workers('acme__studia-web', { n: 0 });
t('DS-740 AC10 0 workers is set as asked', [w0.status, last()?.argv], [200, ['set-batch', 'concurrency=0', 'concurrency_by=user']]);

const sOff = await sup({ on: false, confirm: 'studia-web' });
t('DS-740 AC12 with studia-web typed it runs supervisor.mjs uninstall in studia-web\'s checkout', [sOff.status, last()?.file, last()?.argv, realpathSync(last()?.cwd ?? T)],
  [200, 'supervisor.mjs', ['uninstall'], realpathSync(SW_ROOT)]);
// Turning it on reads the agent's status first, as desk-q's supervisor on does (run-by.mjs turnOn).
const AGENT = (s) => `supervisor: agent: ${s}\nsupervisor: log: none\n`;
ctl({ status: { stdout: AGENT('not installed') } });
const sOn = await sup({ on: true });
t('DS-740 AC13 turning it on runs supervisor.mjs install, with no typing', [sOn.status, last()?.file, last()?.argv], [200, 'supervisor.mjs', ['install']]);
ctl({ status: { stdout: AGENT('installed (every 600s), not loaded') } });
t('DS-740 AC13 an agent installed but not loaded is installed naming no interval, so install keeps its own', [(await sup({ on: true })).status, last()?.argv], [200, ['install']]);
ctl({ status: { stdout: AGENT('not installed') }, install: { exit: 1, stdout: '', stderr: 'supervisor: launchctl bootstrap failed\n' } });
const sFail = await sup({ on: true });
t('DS-740 AC13 an install that fails from no agent takes its agent file away again', [sFail.status, sFail.json?.undone, last()?.argv], [500, true, ['uninstall']]);
const beforeLoaded = calls().length;
ctl({ status: { stdout: AGENT('installed (every 180s), loaded') } });
const sLoaded = await sup({ on: true });
t('DS-740 AC13 a supervisor already on is left as it is', [sLoaded.status, typeof sLoaded.json?.already, calls().slice(beforeLoaded).map((c) => c.argv[0])], [200, 'string', ['status']]);
ctl({ status: { stdout: 'nothing useful\n', exit: 1 } });
t('DS-740 AC13 a status it cannot read is refused, and nothing is installed', [(await sup({ on: true })).status, last()?.argv], [409, ['status']]);
ctl({});
const qRead = await call('GET', '/api/repos/acme__studia-web', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } });
t('DS-740 the Queue read names its own batch\'s workers and cap for the stepper', [qRead.status, qRead.json?.controls?.cap, typeof qRead.json?.controls?.workers, typeof qRead.json?.controls?.running], [200, 3, 'number', 'number']);
t('DS-740 a workers write read with GET is refused', (await call('GET', '/api/repos/acme__studia-web/workers', { headers: { Cookie: auth.Cookie, 'X-Desk-Load': auth['X-Desk-Load'] } })).status, 405);

// ---- any text the length limit allows gets an HTTP answer, however many bytes it takes
const wide = '漢'.repeat(2000);
const rWide = await record('studia-web', 'SV-3844', { action: 'answer', text: wide });
t('2,000 three-byte characters are recorded whole', [rWide.status, last()?.argv.at(-1) === wide], [200, true]);
const ctrl = '\u0001'.repeat(2000);
t('2,000 characters JSON escapes as \\u0001 are recorded too', (await record('studia-web', 'SV-3844', { action: 'answer', text: ctrl })).status, 200);
t('2,001 characters are refused with 400', (await record('studia-web', 'SV-3844', { action: 'answer', text: `${wide}x` })).status, 400);

// ---- DS-712: a lever decision, its undo and the Levers rebuild each run desk's own levers command
const lever = (body) => post(`/api/repos/${SLUG['desk-skills']}/levers`, body);
ctl({ decide: { stdout: 'levers: desk-skills codex: recorded off (decision d-41)\n' } });
const d1 = await lever({ op: 'decide', lever: 'codex', choice: 'off' });
t('DS-712 AC6 a decision runs levers decide <repo> <lever> <choice>', [d1.status, last()?.file, last()?.argv], [200, 'levers.mjs', ['decide', 'desk-skills', 'codex', 'off']]);
t('DS-712 AC6 its output comes back as written', d1.json, { exit: 0, stdout: 'levers: desk-skills codex: recorded off (decision d-41)\n', stderr: '' });
ctl({ decide: { exit: 2, stdout: '', stderr: 'levers: desk-skills\'s Phase 0 levers row is not auto\n' } });
const d2 = await lever({ op: 'decide', lever: 'codex', choice: 'trial' });
t('DS-712 AC12 levers\' refusal (exit 2) is 409 with its error as written', [d2.status, d2.json], [409, { exit: 2, stdout: '', stderr: 'levers: desk-skills\'s Phase 0 levers row is not auto\n' }]);
ctl({ decide: { exit: 1, stderr: 'levers: could not write\n' } });
t('DS-712 AC12 any other exit is 500', (await lever({ op: 'decide', lever: 'codex', choice: 'off' })).status, 500);
ctl({ undo: { stdout: 'levers: desk-skills wrappers: undone\n' } });
const u1 = await lever({ op: 'undo', lever: 'wrappers' });
t('DS-712 AC10 AC11 an undo runs levers undo <repo> <lever>', [u1.status, last()?.argv, u1.json.stdout], [200, ['undo', 'desk-skills', 'wrappers'], 'levers: desk-skills wrappers: undone\n']);
t('DS-712 a pair is decided by its key', [(await lever({ op: 'decide', lever: 'codex+effort', choice: 'off' })).status, last()?.argv], [200, ['decide', 'desk-skills', 'codex+effort', 'off']]);
t('DS-712 a value with a slash, as the registry names it, is one argument', [(await lever({ op: 'decide', lever: 'worker-model', choice: 'opencode-go/kimi-k3.1-pro' })).status, last()?.argv],
  [200, ['decide', 'desk-skills', 'worker-model', 'opencode-go/kimi-k3.1-pro']]);
t('a value with a plus, as the registry names it, is one argument', [(await lever({ op: 'decide', lever: 'rereview-seats', choice: 'narrow+small' })).status, last()?.argv],
  [200, ['decide', 'desk-skills', 'rereview-seats', 'narrow+small']]);
const leverCalls = calls().length;
const refusals = [
  [{ op: 'undo', lever: 'codex+effort' }, 'lever'],
  [{ op: 'drop', lever: 'codex' }, 'op'], [{ op: 'decide', lever: '--all', choice: 'off' }, 'lever'], [{ op: 'decide', lever: 'codex' }, 'choice'],
  [{ op: 'decide', lever: 'codex', choice: '-x' }, 'choice'], [{ op: 'undo', lever: 'codex', choice: 'off' }, 'choice'], [{ op: 'undo', lever: 'codex', extra: 1 }, 'fields'],
];
for (const [body, code] of refusals) t(`DS-712 ${JSON.stringify(body)} is refused, running nothing`, [(await lever(body)).json?.error?.code], [code]);
t('DS-712 a lever write for a repo desk has not set up runs nothing', (await post('/api/repos/acme__nope/levers', { op: 'undo', lever: 'codex' })).status, 400);
t('DS-712 no refused lever write ran a command', calls().length, leverCalls);
ctl({ build: { stdout: 'levers-view: wrote view.json and build.json (line: working)\n' } });
const b1 = await post('/api/levers/rebuild', {});
t('DS-712 AC4 Rebuild runs levers-view build', [b1.status, last()?.file, last()?.argv, b1.json.stdout], [200, 'levers-view.mjs', ['build'], 'levers-view: wrote view.json and build.json (line: working)\n']);
ctl({ build: { exit: 1, stderr: 'levers-view: another Levers build held the lock\n' } });
const b2 = await post('/api/levers/rebuild', {});
t('DS-712 a rebuild that fails is 500 with its error as written', [b2.status, b2.json.stderr], [500, 'levers-view: another Levers build held the lock\n']);
t('DS-712 a rebuild takes no fields', (await post('/api/levers/rebuild', { force: true })).status, 400);
ctl({});

// ---- AC10: one audit line per write, with the time, route, redacted command and exit code
const AUDIT = join(env.HOME, '.desk-autopilot', 'ui', 'audit.jsonl');
const lines = readFileSync(AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('AC10 one audit line per command run', lines.length, calls().length);
const a2 = lines[0];
t('AC10 a line holds the time, the route, the command and the exit code', [!Number.isNaN(Date.parse(a2.at)), a2.route, a2.argv, a2.exit],
  [true, '/api/repos/acme__studia-web/tickets/SV-3844/record', ['needs-you.mjs', 'record', 'studia-web', 'SV-3844', 'answer', '<redacted>'], 0]);
t('AC10 an answer\'s line redacts its text and keeps its flag', lines.find((l) => l.argv.includes('--approve'))?.argv, ['answer.mjs', 'SV-3845', '--approve', '<redacted>']);
t('AC10 the exit codes are logged as the commands gave them', lines.slice(1, 5).map((l) => l.exit), [10, 11, 3, 1]);
const auditText = readFileSync(AUDIT, 'utf8');
t('AC10 no free text reaches the audit log', ['use the blue one', 'whoami', 'approved as written', 'slow', 'quick'].some((s) => auditText.includes(s)), false);

// ---- a shutdown lets a write in flight finish: its command's result is answered and audited
// and an open change stream, which never ends by itself, does not hold the stop open.
ctl({ 'SV-3844': { sleep: 1500 } });
const streamEnded = new Promise((resolve) => {
  const req = request({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: { Host: `127.0.0.1:${PORT}`, ...auth } }, (res) => {
    res.resume(); res.on('end', () => resolve(res.statusCode)); res.on('error', () => resolve(res.statusCode));
  });
  req.on('error', () => resolve(null));
  req.end();
});
const inFlight = answer('studia-web', 'SV-3844', { text: 'answered at shutdown' }).catch(() => ({ status: null }));
await new Promise((r) => setTimeout(r, 700));
const closed = new Promise((r) => srv.once('close', () => r(true)));
srv.kill();
const atStop = await inFlight;
const exited = await Promise.race([closed, new Promise((r) => setTimeout(() => r(false), 10_000))]);
const auditAfter = readFileSync(AUDIT, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('a write in flight when the server is stopped is answered, and audited', [atStop.status, auditAfter.length - lines.length, auditAfter.at(-1)?.argv],
  [200, 1, ['answer.mjs', 'SV-3844', '<redacted>']]);
t('an open change stream is ended at the stop, and the server exits', [await streamEnded, exited], [200, true]);

// ---- AC1: the server never opened a queue file for writing
t('AC1 the server never opened a queue.json for writing', logged.split('\n').filter((l) => l.startsWith('QUEUE-WRITE')), []);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
