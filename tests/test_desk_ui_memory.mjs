// suite: desk-ui's memory under its worst load: the feed rebuilding and every heavy read running at once, over a large state
// layer: L2
// covers: desk/bin/desk-ui-offthread.mjs desk/bin/desk-ui.mjs desk/bin/desk-ui-events.mjs desk/bin/desk-ui-probes.mjs desk/bin/desk-ui-timing.mjs
// budget: 150 DS-1986 (the server, its reader threads and LOAD_S of back-to-back reads are the load itself)
// `desk-ui.mjs serve` runs in a process of its own with the node flags and environment launchd gives it, over
// a throwaway HOME: three repos with long queues and archives, triage records, worker logs and usage ledgers
// at real sizes. For LOAD_S a queue changes several times a second, so the feed rebuilds back to back and no
// pane is held, a window keeps the change stream open, and READERS loops read the heavy screens without rest.
import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './desk_q_env.mjs';
import { qPath, world } from './desk_q_setup.mjs';
import { call as callPort, eventStream, freePort } from './local-http.mjs';
import { execOut } from '../desk/bin/desk-ui-ticket.mjs';
import { MEMORY_BUDGET, mb } from '../desk/bin/desk-ui-timing.mjs';

const LOAD_S = 40, READERS = 4, WRITE_MS = 300, PROBE_MS = 50, HEALTH_MS = 2000, ANSWER_MS = 1000;
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-ui.mjs');

// ---- the state
const TEXT = 'The reader keeps its own copy of the queue, so two windows never disagree about a ticket. '.repeat(12);
const STATES = [{ state: 'running', stage: '4/9' }, { state: 'parked', park: { question: TEXT } }, { state: 'triaged', open_questions: 0 }, { state: 'queued' }, { state: 'done', result: { pr: 7 } }];
const REPOS = ['load-a', 'load-b', 'load-c'], LIVE = 120, ARCHIVED = 900;
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const repos = Object.fromEntries(REPOS.map((name, r) => {
  const keys = Array.from({ length: LIVE }, (_, i) => `L${r}-${i}`);
  return [name, { port: 4000 + r * 10, conc: '3 / 5', beat: 1,
    queue: { batch: name, concurrency: 3, tickets: Object.fromEntries(keys.map((k, i) => [k, { session_id: `S-${k}`, added_at: ago(600), notes: TEXT, ...STATES[i % STATES.length] }])) },
    triage: Object.fromEntries(keys.map((k) => [k, { summary: `${k} title`, size: 'M', lane: 'A', lane_reason: TEXT, files_in_scope: Array.from({ length: 20 }, (_, i) => `src/part-${i}/file.ts`) }])) }];
}));
const W = world(repos);
const lines = (n, one) => `${Array.from({ length: n }, (_, i) => JSON.stringify(one(i))).join('\n')}\n`;
REPOS.forEach((name, r) => {
  const state = join(W.env.HOME, '.desk-autopilot', `acme__${name}`);
  writeFileSync(qPath(W, name).replace(/\.json$/, '.archive.json'), JSON.stringify({ tickets: Object.fromEntries(Array.from({ length: ARCHIVED }, (_, i) => {
    const key = `L${r}-${LIVE + i}`;
    return [key, { key, state: 'done', session_id: `S-${key}`, added_at: ago(9000), done_at: ago(5000 + i), result: { pr: 1000 + i }, pr_status: { pr: 1000 + i, state: 'MERGED' }, notes: TEXT.repeat(3),
      rounds: Array.from({ length: 40 }, (_, n) => ({ n, at: ago(5000 + i + n), stage: `${(n % 9) + 1}/9`, session: `S-${key}-${n}`, usd: n / 7, tokens: { input: 1000 + n, output: 2000 + i } })) }];
  })) }));
  mkdirSync(join(state, 'logs'), { recursive: true });
  for (let i = 0; i < LIVE; i++) writeFileSync(join(state, 'logs', `L${r}-${i}.log`), lines(i % STATES.length ? 100 : 2000, () => ({ type: 'assistant', message: { content: [{ type: 'text', text: `AUTOPILOT_STAGE: 4/9 verify ${TEXT}` }] } })));
  writeFileSync(join(state, 'decisions.jsonl'), lines(500, (i) => ({ id: `d-${r}-${i}`, at: ago(i), ticket: `L${r}-${i % LIVE}`, question: TEXT, options: ['this', 'that'], chose: 'this', category: 'engineering', source: 'worker' })));
});
const costs = join(W.env.HOME, '.desk-autopilot', 'costs');
mkdirSync(costs, { recursive: true });
writeFileSync(join(costs, 'usage.jsonl'), lines(6000, (i) => ({ v: 1, id: `L0-${i}:r`, at: ago(i), repo: 'acme__load-a', batch: null, ticket: `L0-${i % LIVE}`, session: `S-${i}`, run: `S-${i}@0`, round: 0, caller: 'worker', model: 'claude-opus', tokens: { input: 1000, output: 2000, cache_read: 300000, cache_write: 4000 }, usd: 1.5, ms: 600000 })));
for (const [cli, says] of [['claude', '[]'], ['codex', ''], ['gh', '[]'], ['opencode', '']]) writeFileSync(join(W.T, 'bin', cli), `#!/bin/sh\necho '${says}'\n`, { mode: 0o755 });

// ---- the server, as launchd runs it
const { JOB } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort(), ORIGIN = `http://127.0.0.1:${PORT}`, TOKEN = `tok${'e5'.repeat(30)}`;
writeFileSync(join(W.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
const child = spawn(process.execPath, [...JOB.nodeArgs, SERVER, 'serve'], { env: cleanEnv({ ...W.env, ...JOB.vars, DESK_UI_TEST_PORT: String(PORT) }), cwd: W.T, stdio: ['ignore', 'ignore', 'pipe'] });
let err = '', ended = null;
child.stderr.on('data', (d) => { err += d; });
child.on('close', (code, signal) => { ended = signal ?? code; });
process.on('exit', () => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
const call = (method, path, opts) => callPort(PORT, method, path, opts);
let ex = null;
for (let i = 0; i < 200 && !ex && ended === null; i++) {
  ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) }).catch(() => null);
  if (!ex) await sleep(100);
}
if (ex?.status !== 200) { console.log(`FAIL the server did not start: ${ended} ${err.slice(-2000)}`); process.exit(1); }
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
// desk-q's own read of the listing carries the token file's token.
const get = (path) => call('GET', path, { headers: path === '/api/model' ? { Authorization: `Bearer ${TOKEN}` } : signed });
const rssNow = async () => Number((await execOut('ps', ['-o', 'rss=', '-p', String(child.pid)], {})).stdout.trim()) * 1024;

// ---- the load
// Each is read once first, as the first Costs read parses every worker log on the main thread, which holds
// requests whatever the memory does.
for (const path of ['/api/snapshot', '/api/costs?days=14', '/api/subscriptions']) await get(path);
const stream = eventStream(PORT, '/api/events', { ...signed, Origin: ORIGIN });
const until = Date.now() + LOAD_S * 1000;
const loading = () => Date.now() < until && ended === null;
const answers = {}, slow = [], out = new Set(); // out: the heavy reads under way
let worst = 0, peak = 0, health = null, writes = 0;
const HEAVY = ['/api/snapshot', '/api/model', '/api/repos', '/api/decisions', '/api/costs?days=14', '/api/workers', '/api/subscriptions', '/api/models', '/api/performance',
  ...REPOS.flatMap((name, r) => [`/api/repos/acme__${name}`, `/api/repos/acme__${name}/tickets/L${r}-0`, `/api/repos/acme__${name}/tickets/L${r}-${LIVE + 5}`])];
let next = 0;
async function reader() {
  while (loading()) {
    const path = HEAVY[next++ % HEAVY.length];
    out.add(path);
    const r = await get(path);
    out.delete(path);
    const a =(answers[path] ??= { n: 0, status: r.status, kb: 0 });
    a.n += 1; a.status = r.status; a.kb = Math.round(r.text.length / 1024);
  }
}
async function writer() {
  const { queue } = repos['load-a'], file = qPath(W, 'load-a');
  for (; loading(); writes++) {
    const tickets = Object.fromEntries(Object.entries(queue.tickets).map(([key, v], i) => [key, { key, ...v, ...(i === 0 ? { stage: `${(writes % 9) + 1}/9` } : {}) }]));
    writeFileSync(`${file}.tmp`, JSON.stringify({ version: writes + 2, ...queue, tickets }));
    renameSync(`${file}.tmp`, file);
    await sleep(WRITE_MS);
  }
}
// A read the server answers from memory: its wait is the event loop's.
async function prober() {
  while (loading()) {
    const from = performance.now(), beside = [...out];
    await get('/api/sessions');
    const took = performance.now() - from;
    worst = Math.max(worst, took);
    if (took > ANSWER_MS) slow.push(`${Math.round(took)} ms beside ${beside.join(' ')}`);
    await sleep(PROBE_MS);
  }
}
const told = [];
async function watcher() {
  while (loading()) {
    const [r, rss] = [await get('/api/health'), await rssNow()];
    health = r.status === 200 ? JSON.parse(r.text) : null;
    peak = Math.max(peak, rss);
    const size = (h) => `${h.used == null ? '?' : mb(h.used)}/${h.total == null ? '?' : mb(h.total)}`;
    if (health) told.push(`${mb(rss)} MB: main ${size(health.heaps.main)} ${health.heaps.threads.map((h) => `${h.name} ${size(h)}`).join(' ')}`);
    await sleep(HEALTH_MS);
  }
}
await Promise.all([...Array.from({ length: READERS }, reader), writer(), prober(), watcher()]);
const end = await rssNow();
stream.close();
for (const l of told) console.log(`     ${l}`);
console.log(`     ${writes} queue writes, ${stream.events.length} events; ${Object.entries(answers).map(([p, a]) => `${p} ${a.n}x ${a.status} ${a.kb} KB`).join(', ')}`);
console.log(`     at the end ${mb(end)} MB, at most ${mb(peak)} MB; the slowest answer of a held read took ${Math.round(worst)} ms`);

t('the server ran the whole load without stopping', [ended, err.includes('FATAL')], [null, false]);
t('every heavy read answered', Object.entries(answers).filter(([, a]) => a.status !== 200).map(([p, a]) => [p, a.status]), []);
t('Health gives the used and total heap of the main thread and of each reader thread',
  [health?.heaps.main, ...(health?.heaps.threads ?? [])].every((h) => h?.used > 0 && h.total >= h.used) && ['feed', 'loadWire', 'modelsRead', 'resultsRead'].every((n) => health.heaps.threads.some((h) => h.name === n)), true);
t(`its memory at the end of ${LOAD_S} s is at or under ${mb(MEMORY_BUDGET)} MB`, end <= MEMORY_BUDGET || `${mb(end)} MB`, true);
t(`a request during the load is answered within ${ANSWER_MS} ms`, slow, []);
child.kill('SIGTERM');
for (let i = 0; i < 100 && ended === null; i++) await sleep(100);
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
