// suite: desk-ui worker streams (the running workers, a log followed only while watched, the rate cap, rotation, tool output on demand)
// layer: L2
// covers: desk/bin/desk-ui-worker.mjs desk/bin/desk-ui.mjs
// The server in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, with
// fixture worker logs in the batch's state folder that the test appends to, renames and locks while a
// window's stream is open. The log lines keep the shape of a real worker's stream-json log
// (claude -p --output-format stream-json, as ~/.desk-autopilot/<slug>/logs/<KEY>.log holds it).
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(10); } return fn(); };

const T = scratch('desk-ui-worker-');
const HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
mkdirSync(HOME, { recursive: true });
// The default login's folder, so the live-session registry is read, and a fake `claude agents --json`
// printing bin/agents.json: the base conflict fix's session, s-9, is live until a check removes it.
const BIN = join(T, 'bin');
const AGENTS = join(BIN, 'agents.json');
mkdirSync(join(HOME, '.claude'), { recursive: true });
mkdirSync(BIN, { recursive: true });
writeFileSync(join(BIN, 'claude'), '#!/bin/sh\nd=${0%/*}\n[ -f "$d/agents.json" ] || exit 1\nwhile IFS= read -r x || [ -n "$x" ]; do printf \'%s\\n\' "$x"; done < "$d/agents.json"\n', { mode: 0o755 });
writeFileSync(AGENTS, JSON.stringify([{ sessionId: 's-9' }]));
process.env.PATH = `${BIN}:${process.env.PATH}`;
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'w7'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const SLUG = 'acme__desk-skills';
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'checkout')}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3900` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const SPAWNED = new Date(Date.now() - 40 * 60e3).toISOString();
const QUEUE_FILE = join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json');
mkdirSync(join(process.env.DESK_HOME, 'repos', SLUG), { recursive: true });
const FIX_AT = new Date(Date.now() - 60e3).toISOString();
// When DS-678's usage limit lifts, in epoch seconds as the pass records it.
const RESETS = 1792768800;
writeFileSync(QUEUE_FILE, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, base: 'main',
  base_fix: { running: 's-9', idle_passes: 3, tries: [{ try: 1, at: FIX_AT, session: 's-9' }] }, tickets: {
  'DS-679': { key: 'DS-679', state: 'running', location: 'cloud', spawned_at: SPAWNED },
  'DS-676': { key: 'DS-676', state: 'running', spawned_at: SPAWNED, model: 'claude-opus-5-5', effort: 'high', idle_passes: 0, port: 4831, login: { email: 'ben@studia.example' } },
  'DS-677': { key: 'DS-677', state: 'running', spawned_at: new Date(Date.now() - 5 * 60e3).toISOString(), idle_passes: 2, fix: { pr: 9, try: 1, of: 2 } },
  'DS-678': { key: 'DS-678', state: 'running', spawned_at: SPAWNED, session_id: 's-678', usage_paused: { type: 'five_hour', resets_at: RESETS } },
  'DS-680': { key: 'DS-680', state: 'queued' },
  'DS-681': { key: 'DS-681', state: 'queued' },
} }));
const STATE = join(HOME, '.desk-autopilot', SLUG);
const LOGS = join(STATE, 'logs');
mkdirSync(LOGS, { recursive: true });
const NEXT = new Date(Date.now() + 10 * 60e3).toISOString();
mkdirSync(join(STATE, 'orchestrators'), { recursive: true });
writeFileSync(join(STATE, 'orchestrators', 'q.json'), JSON.stringify({ queue: QUEUE_FILE, batch: 'w', pid: process.pid, at: new Date().toISOString(), pass: new Date().toISOString(), next: NEXT }));

// Log lines as a worker writes them.
const L = {
  spawn: () => ({ type: 'desk_spawn', session: 's-1', stage: '0', model: 'claude-opus-5-5', effort: 'high', at: new Date().toISOString() }),
  init: () => ({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's-1' }),
  stage: (label) => ({ type: 'assistant', message: { content: [{ type: 'text', text: `AUTOPILOT_STAGE: ${label}` }] } }),
  tool: (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }),
  result: (id, text, error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], is_error: error }] } }),
};
const line = (o) => `${JSON.stringify(o)}\n`;
const LOG = join(LOGS, 'DS-676.log');
writeFileSync(LOG, [L.spawn(), L.init(), L.stage('3/9 implement'), L.tool('t0', 'Read', { file_path: '/w/desk/bin/desk-ui.mjs' }), L.result('t0', 'one\ntwo')].map(line).join(''));

// ---- the line reader, on its own
const W = await import('../desk/bin/desk-ui-worker.mjs');
t('a Bash call is summarised as its command', W.summarise('Bash', { command: 'bash  tests/run.sh\ntest_x.sh' }), { summary: 'bash tests/run.sh test_x.sh' });
t('an Edit names its file and the lines it adds and removes', W.summarise('Edit', { file_path: '/a/b.mjs', old_string: 'x', new_string: 'y\nz' }), { summary: '/a/b.mjs', added: 2, removed: 1 });
t('a long path keeps its file name', W.summarise('Read', { file_path: `/${'d/'.repeat(100)}stitch.mjs` }).summary.endsWith('/stitch.mjs'), true);
t('a line that is not JSON is no event', W.parseLine('{not json', 0), []);
t('a stage marker in the worker\'s text is a stage event', W.parseLine(JSON.stringify(L.stage('4/9 verify'))).map((e) => [e.kind, e.label ?? null]), [['stage', '4/9 verify'], ['text', null]]);
const out = W.parseLine(JSON.stringify(L.result('t9', 'a\nb\nc', true)), 1234, 99);
t('a tool result is an output event naming its offset and size, with no body', out, [{ kind: 'output', id: 't9', offset: 1234, bytes: 99, lines: 3, error: true }]);
// A real session's end at the 5-hour limit: the limit's event, Claude Code's message in the model's place
// (three times, a subagent's reply between them) and the result that ends the session.
const atLimit = readFileSync(new URL('./fixtures/usage-limit-five-hour-session.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).flatMap((l) => W.parseLine(l));
t('DS-1850 the usage limit\'s own message and the result that ends the session at it are marked, and the worker\'s other text is not',
  atLimit.map((e) => [e.kind, e.limit ?? false]), [['rate', false], ['text', true], ['text', true], ['text', false], ['text', true], ['result', true]]);

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, workers: { pollMs: 50 } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const app = { ...signed, Origin: ORIGIN };
const get = async (path) => { const r = await call('GET', path, { headers: signed }); return { status: r.status, body: (() => { try { return JSON.parse(r.text); } catch { return null; } })() }; };

// A window's worker stream: every frame as { event, data, at, raw }.
function stream(ids, headers = app) {
  const s = { events: [], status: null, raw: '' };
  let buf = '';
  s.req = request({ host: '127.0.0.1', port: PORT, method: 'GET', path: `/api/events?watch=${ids.join(',')}`, headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
    s.status = res.statusCode;
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d; s.raw += d;
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const e = { event: null, data: null, at: Date.now() };
        for (const l of buf.slice(0, i).split('\n')) {
          const j = l.indexOf(': ');
          if (l.startsWith('event: ')) e.event = l.slice(7); else if (l.startsWith('data: ')) e.data = JSON.parse(l.slice(j + 2));
        }
        buf = buf.slice(i + 2);
        if (e.event) s.events.push(e);
      }
    });
  });
  s.req.on('error', () => {});
  s.req.end();
  s.of = (kind) => s.events.filter((e) => e.event === 'worker' && e.data.kind === kind);
  s.close = () => s.req.destroy();
  return s;
}
const ID = `${SLUG}/DS-676`;

// ---- GET /api/workers
const list = (await get('/api/workers')).body;
const w676 = list.workers.find((w) => w.key === 'DS-676');
t('the running workers are listed, longest running first', list.workers.map((w) => w.key).slice(0, 2), ['DS-676', 'DS-678']);
t('a worker carries its repo, model, effort, subscription, port and log', [w676.slug, w676.repo, w676.model, w676.effort, w676.subscription, w676.port, w676.log.endsWith('/logs/DS-676.log')],
  [SLUG, 'desk-skills', 'claude-opus-5-5', 'high', 'ben@studia.example', 4831, true]);
t('a worker\'s log time is its log\'s mtime, and one with no log has none', [typeof w676.log_at, list.workers.find((w) => w.key === 'DS-677').log_at], ['string', null]);
t('a worker on a fix try says which, and its idle passes', [list.workers.find((w) => w.key === 'DS-677').fix_try, list.workers.find((w) => w.key === 'DS-677').idle_passes], [1, 2]);
t('DS-1850 AC1 a worker paused at a usage limit carries which limit and when it lifts, and one not paused carries none',
  [list.workers.find((w) => w.key === 'DS-678').usage_paused, w676.usage_paused, 'usage_paused' in w676], [{ type: 'five_hour', resets_at: new Date(RESETS * 1000).toISOString() }, null, true]);
t('AC10 each repo\'s ready tickets and the next pass are counted', [list.ready, list.next_pass_at], [[{ slug: SLUG, repo: 'desk-skills', count: 2 }], NEXT]);
t('the workers read needs the window signed in', (await call('GET', '/api/workers')).status, 401);
t('a ticket running in a cloud session is not a worker here', list.workers.some((w) => w.key === 'DS-679'), false);
const fixW = list.workers.find((w) => w.key === 'base-main');
t('a batch\'s running base conflict fix is a worker, on its try, with its log', [fixW?.spawned_at, fixW?.fix_try, fixW?.log?.endsWith('/logs/base-main.log')], [FIX_AT, 1, true]);
t('AC3 a base conflict fix carries the idle passes the pass counted for it', fixW?.idle_passes, 3);
// The registry's answer is kept about 10 s (codex-worker.mjs REGISTRY_KEEP_MS), in the worker thread the
// server reads its state in (desk-ui-events.mjs loadOffThread), so this thread's forgetWorkers cannot drop
// it: each change to it here waits that time out.
const { REGISTRY_KEEP_MS } = await import('../desk/bin/codex-worker.mjs');
const waitOutKept = () => sleep(REGISTRY_KEEP_MS + 200);
writeFileSync(AGENTS, '[]');
await waitOutKept();
t('a base conflict fix whose session has gone is not a running worker, as the header does not count it',
  (await get('/api/workers')).body.workers.some((w) => w.key === 'base-main'), false);
writeFileSync(AGENTS, JSON.stringify([{ sessionId: 's-9' }]));
await waitOutKept();
writeFileSync(join(LOGS, 'base-main.log'), line(L.spawn()));
const fx = stream([`${SLUG}/base-main`]);
await until(() => fx.events.length);
t('a base conflict fix\'s log is streamed by its id', [fx.status, fx.events[0]?.data.events.map((e) => e.kind)], [200, ['spawn']]);
fx.close();
await until(() => server.workers.open === 0);
const queue = JSON.parse(readFileSync(QUEUE_FILE, 'utf8'));
writeFileSync(QUEUE_FILE, JSON.stringify({ ...queue, base_fix: { ...queue.base_fix, running: null } }));
const fx2 = stream([`${SLUG}/base-main`, ID]);
await until(() => fx2.events.length >= 2);
t('a base conflict fix the pass has finished is still streamed, beside the other logs watched', [fx2.status, fx2.events.map((e) => e.data.key).sort()], [200, [`${SLUG}/DS-676`, `${SLUG}/base-main`]]);
t('a finished base conflict fix is no longer a running worker', (await get('/api/workers')).body.workers.some((w) => w.key === 'base-main'), false);
fx2.close();
writeFileSync(QUEUE_FILE, JSON.stringify(queue));
await until(() => server.workers.open === 0);

// ---- the stream's own refusals
const refused = async (ids, headers = app) => { const s = stream(ids, headers); await until(() => s.status); await sleep(30); s.close(); return s.status; };
t('a stream with no Origin is refused', await refused([ID], signed), 403);
t('a watch that is not <slug>/<KEY> is refused', await refused(['DS-676']), 400);
t('a key with .. is refused', await refused([`${SLUG}/DS..676`]), 400);
t('a ticket in no batch is refused', await refused([`${SLUG}/DS-999`]), 404);
t('more than 40 logs is refused', await refused(Array.from({ length: 41 }, (_, i) => `${SLUG}/DS-${i}`)), 400);
t('a refused stream opened no log', server.workers.open, 0);

// ---- the backfill, then AC4: a tool call within 1 s
const a = stream([ID]);
await until(() => a.events.length);
const bf = a.events[0];
t('a window is sent its log so far first, as one backfill', [bf.event, bf.data.key, bf.data.round, bf.data.events.map((e) => e.kind)], ['backfill', ID, 1, ['spawn', 'init', 'stage', 'text', 'tool', 'output']]);
t('the backfill names the log\'s time', typeof bf.data.log_at, 'string');
const wrote = Date.now();
appendFileSync(LOG, line(L.tool('t1', 'Bash', { command: 'bash tests/run.sh test_desk_ui_worker.mjs' })));
const tool = await until(() => a.of('tool')[0], 1500);
t('AC4 the tool call is sent within 1 s, naming the tool and its input', [tool?.data.name, tool?.data.summary, tool ? tool.at - wrote < 1000 : null], ['Bash', 'bash tests/run.sh test_desk_ui_worker.mjs', true]);
t('AC4 a live event carries when it was read', typeof tool?.data.at, 'string');

// ---- AC5: a tool result's body is not sent, and is read on demand
const BODY = 'PASS  the secret-looking output body 0xC0FFEE';
const before = Buffer.byteLength((await import('node:fs')).readFileSync(LOG));
appendFileSync(LOG, line(L.result('t1', `${BODY}\nline 2\nline 3`)));
const o = await until(() => a.of('output')[0]);
t('AC5 the output event names its offset, round and line count', [o?.data.id, o?.data.offset, o?.data.round, o?.data.lines, o?.data.error], ['t1', before, 1, 3, false]);
t('AC5 the body is not in anything the window was sent', a.raw.includes('0xC0FFEE'), false);
const api = (key, q) => `/api/repos/${SLUG}/tickets/${key}/log${q}`;
const body = await get(api('DS-676', `?at=${before}&round=1`));
t('AC5 the body is read when asked for', [body.status, body.body?.results?.[0]?.id, body.body?.results?.[0]?.text.split('\n')[0], body.body?.results?.[0]?.lines], [200, 't1', BODY, 3]);
t('an offset that is not a line\'s start is a 404', (await get(api('DS-676', `?at=${before + 3}`))).status, 404);
t('a line that is not a tool result is a 404', (await get(api('DS-676', '?at=0'))).status, 404);
t('an offset that is not a number is refused', (await get(api('DS-676', '?at=-1'))).status, 400);
t('the log read needs the window signed in', (await call('GET', api('DS-676', '?at=0'))).status, 401);

// ---- two windows share one tailer
const b = stream([ID]);
await until(() => b.events.length);
t('two windows on one log open it once', server.workers.open, 1);
b.close();
await sleep(50);
t('one window leaving keeps the other\'s log open', server.workers.open, 1);

// ---- AC6: a burst of 100 tool calls
a.events.length = 0;
const burst = Date.now();
appendFileSync(LOG, Array.from({ length: 100 }, (_, i) => line(L.tool(`b${i}`, 'Grep', { pattern: `p${i}` }))).join(''));
await sleep(900);
const firstSecond = a.events.filter((e) => e.event === 'worker' && e.at - burst < 1000);
t('AC6 the window is sent at most 20 events in the first second', [firstSecond.length > 0, firstSecond.length <= 20], [true, true]);
const merged = await until(() => a.of('tools')[0], 2500);
t('AC6 the calls that waited are merged into one tools event', [merged?.data.n, merged?.data.names], [100 - a.of('tool').length, ['Grep']]);
t('AC6 every call is accounted for', a.of('tool').length + a.of('tools').reduce((n, e) => n + e.data.n, 0), 100);

// ---- AC9: the log moves to a new round
renameSync(LOG, `${LOG}.round1`);
writeFileSync(LOG, line(L.spawn()));
const rot = await until(() => a.of('rotated')[0], 2500);
t('AC9 a log renamed to a new round is a rotated event, round 2', [rot?.data.kind, rot?.data.round, typeof rot?.data.at], ['rotated', 2, 'string']);
appendFileSync(LOG, line(L.result('r2', 'two')));
const o2 = await until(() => a.of('output').find((e) => e.data.id === 'r2'));
t('AC9 the new round\'s output names round 2', o2?.data.round, 2);
const old = await get(api('DS-676', `?at=${before}&round=1`));
t('AC9 a round the log has moved on from is read from the file it was kept in', [old.status, old.body?.results?.[0]?.id, old.body?.results?.[0]?.text.split('\n')[0]], [200, 't1', BODY]);
const rounds = (n) => get(`/api/repos/${SLUG}/tickets/DS-676/rounds/${n}`);
const r1 = await rounds(1);
t('AC9 an earlier round is read as its events, its output naming that round', [r1.status, r1.body?.round, r1.body?.events.find((e) => e.kind === 'output' && e.id === 't1')?.round], [200, 1, 1]);
t('AC9 an earlier round\'s events carry no result body', JSON.stringify(r1.body).includes('0xC0FFEE'), false);
t('the round the log is on is not read as an earlier one', (await rounds(2)).status, 404);
t('a round the log never had is a 404', (await rounds(7)).status, 404);
const join2 = stream([ID]);
await until(() => join2.events.length);
const j2 = join2.events[0].data;
t('AC9 a window joining a shared log on round 2 is sent round 1, the divider, then round 2', [j2.round, j2.events.filter((e) => e.kind === 'rotated').map((e) => e.round), j2.events.at(-1)?.id], [2, [2], 'r2']);
join2.close();

// ---- AC7: no window watching, no read
a.close();
await until(() => server.workers.open === 0);
t('AC7 the log is closed once no window watches it', server.workers.open, 0);
const reads = server.workers.reads;
appendFileSync(LOG, line(L.tool('z', 'Bash', { command: 'true' })));
await sleep(300);
t('AC7 a log nobody watches is not read as it grows', server.workers.reads - reads, 0);
const fresh = stream([ID]);
await until(() => fresh.events.length);
const fr = fresh.events[0].data;
t('AC9 a window opening a log already on round 2 starts at that round\'s divider', [fr.round, fr.events[0]?.kind, fr.events[0]?.round, typeof fr.events[0]?.at], [2, 'rotated', 2, 'string']);
fresh.close();
await until(() => server.workers.open === 0);

// ---- a worker with no log yet
const c = stream([`${SLUG}/DS-678`]);
await until(() => c.events.length);
t('a worker with no log yet is backfilled as waiting', c.events[0].data.events.map((e) => e.kind), ['waiting']);
writeFileSync(join(LOGS, 'DS-678.log'), line(L.spawn()));
const sp = await until(() => c.of('spawn')[0]);
t('its log starting is streamed as it is written', sp?.data.key, `${SLUG}/DS-678`);
c.close();
// A finished round the pass kept gzipped is read unpacked.
writeFileSync(join(LOGS, 'DS-678.log.round1.gz'), gzipSync([L.spawn(), L.tool('g1', 'Read', { file_path: '/w/a.mjs' })].map(line).join('')));
const gz = await get(`/api/repos/${SLUG}/tickets/DS-678/rounds/1`);
t('AC9 a gzipped earlier round is read as its events', [gz.status, gz.body?.events?.map((e) => e.kind)], [200, ['spawn', 'tool']]);

// ---- AC11: a log the server cannot read
const root = process.getuid?.() === 0;
const LOCKED = join(LOGS, 'DS-677.log');
writeFileSync(LOCKED, line(L.spawn()));
chmodSync(LOCKED, 0o000);
const d = stream([`${SLUG}/DS-677`]);
await until(() => d.events.length);
const err = d.events[0]?.data.events.find((e) => e.kind === 'error');
if (root) console.log('skip AC11: running as root, which reads any file');
else t('AC11 a log it cannot read is an error naming the file, the reason and the path to tail', [err?.file, err?.code, err?.reason, err?.path?.endsWith('/logs/DS-677.log')], ['DS-677.log', 'EACCES', 'permission denied', true]);
d.close();
chmodSync(LOCKED, 0o600);

await until(() => server.workers.open === 0);
t('every log is closed once every window has gone', server.workers.open, 0);
server.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
