// suite: cached pane routes, repo watcher invalidations and write-through invalidation
// layer: L1
// budget: 115 DS-1858 (95 CPU s at p90 over 30 CI runs, 2026-12-20 to 12-22)
// covers: desk/bin/desk-ui.mjs desk/bin/desk-ui-cache.mjs desk/bin/desk-ui-events.mjs
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { scratch } from './scratch.mjs';

const dir = scratch('desk-ui-panes-');
Object.assign(process.env, { HOME: join(dir, 'home'), DESK_HOME: join(dir, 'desk'), DESK_CONFIG_ROOT: join(dir, 'config'),
  DESK_MACHINE: join(dir, 'machine.md'), DESK_UI_TEST_BIN: join(dir, 'bin') });
delete process.env.DESK_AUTOPILOT_STATE; delete process.env.DESK_QUEUE;
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
mkdirSync(process.env.DESK_UI_TEST_BIN, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), 'test-token');
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value |\n|---|---|\n| autopilot-concurrency | `5 / 10` |\n');
// The command writes the same state as set-batch, without consulting any shared service.
writeFileSync(join(process.env.DESK_UI_TEST_BIN, 'queue.mjs'), `
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.DESK_QUEUE, q = JSON.parse(readFileSync(file));
q.concurrency = Number(process.argv[3].split('=')[1]);
writeFileSync(file, JSON.stringify(q));
`);
const repos = ['acme__desk-skills', 'acme__ai-agents'];
const queue = (slug) => join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
const stateDir = (slug) => join(process.env.HOME, '.desk-autopilot', slug);
for (const slug of repos) {
  const config = join(process.env.DESK_CONFIG_ROOT, 'repos', slug);
  mkdirSync(config, { recursive: true });
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  mkdirSync(join(stateDir(slug), 'parks'), { recursive: true });
  writeFileSync(join(config, 'config.md'), `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${dir}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
  writeFileSync(queue(slug), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'DS-1': { key: 'DS-1', state: 'queued' } } }));
}
mkdirSync(join(process.env.HOME, '.desk-autopilot', 'machine'), { recursive: true });
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const { PANE_TTL_MS, TICK_TTL_MS } = await import('../desk/bin/desk-ui-cache.mjs');
const { readModel } = await import('../desk/bin/desk-ui-events.mjs');
const port = 4823;
const origin = `http://127.0.0.1:${port}`;
const ok = (name) => console.log(`ok   ${name}`);

// Exercise a server's request handler without binding a port (also works in an offline sandbox).
function dispatch(server, method, path, { headers = {}, body } = {}) {
  const req = Readable.from(body == null ? [] : [Buffer.from(body)]);
  Object.assign(req, { method, url: path, headers: Object.fromEntries(Object.entries({ Host: `127.0.0.1:${port}`, ...headers }).map(([k, v]) => [k.toLowerCase(), v])) });
  const chunks = [], out = {};
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk.toString()); done(); } });
  res.hasHeader = (key) => key.toLowerCase() in out;
  res.setHeader = (key, value) => { out[key.toLowerCase()] = value; };
  res.writeHead = (status, h) => {
    res.statusCode = status;
    for (const [key, value] of Object.entries(h)) res.setHeader(key, value);
    res.headersSent = true;
  };
  const opened = new Promise((r) => { res.flushHeaders = () => r(res.statusCode); });
  const done = new Promise((r) => res.on('finish', () => r({ status: res.statusCode, headers: out, text: chunks.join('') })));
  server.emit('request', req, res);
  return { res, chunks, opened, done };
}
// A signed-in window on `server`: its GET, its POST and its event streams.
async function windowOn(server) {
  const call = (method, path, options) => dispatch(server, method, path, options).done;
  const signed = await call('POST', '/api/auth/exchange', { headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{"token":"test-token"}' });
  const headers = { Cookie: signed.headers['set-cookie'].split(';')[0], 'X-Desk-Load': JSON.parse(signed.text).loadToken };
  return {
    get: (path, extra = {}) => call('GET', path, { headers: { ...headers, ...extra } }),
    post: (path, body) => call('POST', path, { headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    stream() {
      const s = dispatch(server, 'GET', '/api/events', { headers: { ...headers, Origin: origin } });
      // Each event as it arrives, with the monotonic time it was read.
      const events = [];
      let tail = '';
      const write = s.res._write.bind(s.res);
      s.res._write = (chunk, encoding, done) => {
        const at = performance.now();
        tail += chunk.toString();
        const blocks = tail.split('\n\n');
        tail = blocks.pop();
        for (const block of blocks) {
          const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data), at });
        }
        write(chunk, encoding, done);
      };
      return { opened: Promise.race([s.opened, s.done.then((r) => { throw new Error(JSON.stringify(r)); })]), close: () => s.res.destroy(), events };
    },
  };
}
const paths = repos.map((r) => `/api/repos/${r}`);
const panes = [...paths, ...paths.map((p) => `${p}/tickets/DS-1`), '/api/repos', '/api/health', '/api/decisions', '/api/workers'];
const watchdog = setTimeout(() => { console.log('FAIL pane suite timed out'); process.exit(1); }, 240_000);
const p95 = (xs) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. The real watcher (fs.watch on the state roots), as a running Desk has it.
const server = makeServer({ p: port, log: () => {} });
const w = await windowOn(server);
const streams = [w.stream(), w.stream()];
try {
  await Promise.all(streams.map((s) => s.opened));
  for (const path of panes) {
    const first = await w.get(path);
    assert.equal(first.status, 200, path);
    assert(first.headers.etag, path);
    const next = await w.get(path, { 'If-None-Match': first.headers.etag });
    assert.equal(next.status, 304, path);
    assert.equal(next.text, '');
    assert.match(next.headers['server-timing'], /cache;desc="hit"/);
    const times = [];
    for (let i = 0; i < 30; i++) times.push(Number(/compute;dur=([\d.]+)/.exec((await w.get(path)).headers['server-timing'])[1]));
    assert(p95(times) <= 10, `${path} warm p95 <= 10ms`);
  }
  ok('AC1 AC2 six pane routes answer a repeat GET from cache in 10 ms at p95, and 304 to their ETag');

  // AC4: N writes to one repo's queue, each timed from the write to the inv for that repo's Queue key
  // on each of two open windows, through fs.watch.
  const N = 20, lags = [];
  const before = await w.get(paths[1]);
  for (let i = 0; i < N; i++) {
    await w.get(paths[0]); // held again, so the write has an answer to invalidate
    const from = streams.map((s) => s.events.length);
    const q = JSON.parse(readFileSync(queue(repos[0])));
    q.tickets[`DS-${100 + i}`] = { key: `DS-${100 + i}`, state: 'queued' };
    const start = performance.now();
    writeFileSync(queue(repos[0]), JSON.stringify(q));
    const inv = (s, k) => s.events.slice(from[k]).find((e) => e.event === 'inv' && e.data.key === paths[0]);
    while (!streams.every(inv) && performance.now() - start < 3000) await sleep(2);
    assert(streams.every(inv), `write ${i}: both windows receive the repo invalidation`);
    for (const [k, s] of streams.entries()) lags.push(inv(s, k).at - start);
    assert(JSON.parse((await w.get(paths[0])).text).rows.some((r) => r.key === `DS-${100 + i}`), `write ${i} shows on the next read`);
    await sleep(50); // so a late duplicate event from this write is not timed as the next one's
  }
  assert(p95(lags) <= 350, `invalidation p95 ${p95(lags).toFixed(1)} ms <= 350 ms over ${lags.length} deliveries`);
  ok(`AC4 ${N} writes through fs.watch reach both windows as inv at p95 ${p95(lags).toFixed(1)} ms, and the next read shows each`);
  const other = await w.get(paths[1]);
  assert.equal(other.headers.etag, before.headers.etag);
  assert.match(other.headers['server-timing'], /cache;desc="hit"/);
  ok('AC3 writes to one repo leave the other repo\'s Queue a cache hit');

  // AC3: a pass's first heartbeat under one repo's state flips its batch live in the rebuild it
  // schedules (desk-ui-events.mjs clockMoved), which leaves the other repo's panes held.
  const mine = server.feed.held.batches.find((b) => b.slug === repos[0]);
  assert(mine && !mine.live, 'the first repo\'s batch starts not live');
  const held = await Promise.all([paths[1], `${paths[1]}/tickets/DS-1`].map((p) => w.get(p)));
  mkdirSync(join(stateDir(repos[0]), 'orchestrators'), { recursive: true });
  writeFileSync(join(stateDir(repos[0]), 'orchestrators', 'pass.json'), JSON.stringify({ queue: mine.queuePath, at: new Date().toISOString() }));
  const beatAt = performance.now();
  while (!server.feed.held.batches.find((b) => b.slug === repos[0])?.live && performance.now() - beatAt < 5000) await sleep(10);
  assert(server.feed.held.batches.find((b) => b.slug === repos[0])?.live, 'the heartbeat flipped the first repo\'s batch live');
  for (const [i, p] of [paths[1], `${paths[1]}/tickets/DS-1`].entries()) {
    const again = await w.get(p);
    assert.equal(again.headers.etag, held[i].headers.etag, p);
    assert.match(again.headers['server-timing'], /cache;desc="hit"/, `${p} held when another repo's batch went live`);
  }
  assert.match((await w.get(paths[0])).headers['server-timing'], /cache;desc="miss"/, 'the repo whose batch went live is read again');
  ok('AC3 a heartbeat flipping one repo\'s batch live leaves the other repo\'s Queue and Ticket cache hits');

  // AC5: with the watcher off, only the POST's own invalidation can show its write.
  server.feed.stop();
  const posted = await w.post(`${paths[0]}/workers`, { n: 1 });
  assert.equal(posted.status, 200, posted.text);
  assert.equal(JSON.parse((await w.get(paths[0])).text).controls.workers, 1);
  ok('AC5 a POST has invalidated its repo before it returns');
} finally {
  for (const s of streams) s.close();
  server.feed.stop();
  server.emit('close');
}

// 2. Clock-moved answers and a 1,000-step verify fuzz, on a server whose watcher callbacks the test
// delivers itself, with the paths fs.watch would give relative to each state root, so every write is
// invalidated before the reads after it.
let now = Date.now();
const watchers = new Map();
const watchState = (root, _options, callback) => {
  watchers.set(root, callback);
  return { on() {}, close() { watchers.delete(root); } };
};
const changed = (file) => {
  for (const [root, callback] of watchers) if (file.startsWith(`${root}/`)) callback('change', file.slice(root.length + 1));
};
let live = false;
// A mismatch names the first JSON path where the held and fresh answers part.
const parted = (a, b, at = '') => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const p = parted(a[k], b[k], `${at}.${k}`); if (p) return p; }
  }
  return `${at}: ${JSON.stringify(a)?.slice(0, 120)} -> ${JSON.stringify(b)?.slice(0, 120)}`;
};
const said = (key, held, fresh) => console.log(`FAIL pane cache mismatch ${key} ${held.status}/${fresh.status} ${parted(JSON.parse(held.body), JSON.parse(fresh.body))}`);
// No pane reads the feed's model, so the rebuilds the fuzz's writes schedule answer the model already
// held, rather than reading every repo again beside the pane reads being checked.
let fuzzing = false;
const build = (at, options) => (fuzzing ? fuzzed.feed.held : readModel(at, options));
const fuzzed = makeServer({ p: port, log: () => {}, events: { now: () => now, watchState, stale: () => live, build }, panes: { verify: true, onMismatch: said } });
const v = await windowOn(fuzzed);
try {
  await v.get('/api/workers');
  for (const path of panes) await v.get(path);
  // AC1: nothing written, past the 5 s tick: Queue, Ticket and Decisions still held. Repos, Workers and
  // Health ask git, ps or files outside the watched roots, so they are short-lived keys on that tick.
  // AC7: past the clock expiry, every pane is read again.
  const ticked = new Set(['/api/repos', '/api/workers', '/api/health']);
  now += TICK_TTL_MS + 1;
  for (const path of panes) {
    assert.match((await v.get(path)).headers['server-timing'], ticked.has(path) ? /cache;desc="miss"/ : /cache;desc="hit"/, `${path} past the 5 s tick with nothing written`);
  }
  // The clock alone moves liveness (the feed's tick), and a non-watcher change (feed.changed()): each
  // leaves no pane held, so the refetch the new model prompts reads afresh.
  await fuzzed.feed.current();
  live = true;
  fuzzed.feed.tick();
  live = false;
  for (const path of panes) assert.match((await v.get(path)).headers['server-timing'], /cache;desc="miss"/, `${path} read again once liveness moved`);
  fuzzed.feed.changed();
  for (const path of panes) assert.match((await v.get(path)).headers['server-timing'], /cache;desc="miss"/, `${path} read again after feed.changed()`);
  for (const path of panes) await v.get(path);
  now += PANE_TTL_MS + 1;
  for (const path of panes) assert.match((await v.get(path)).headers['server-timing'], /cache;desc="miss"/, `${path} read again past its clock expiry`);
  ok('AC1 AC7 Queue, Ticket and Decisions held past the 5 s tick, Repos, Workers and Health not; every pane read again when liveness moves, on feed.changed() and past the clock expiry');

  // Deterministic writes to the real queue and batch (state folder) files, a machine-wide write now and
  // then, and a POST that changes a queue with no watcher event, each followed by reads of pane routes:
  // verify mode computes every hit afresh beside it and counts each that differs.
  fuzzing = true;
  let seed = 1726, n = 2, hits = 0;
  const rand = (k) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % k; };
  const STEPS = 1000, started = performance.now();
  for (let step = 0; step < STEPS; step++) {
    const r = rand(2), slug = repos[r], kind = rand(10);
    if (kind < 5) {
      const q = JSON.parse(readFileSync(queue(slug)));
      const keys = Object.keys(q.tickets);
      if (kind === 0 || keys.length < 2) { const key = `DS-${n++}`; q.tickets[key] = { key, state: 'queued' }; }
      else q.tickets[keys[rand(keys.length)]].state = ['queued', 'parked', 'failed'][rand(3)];
      writeFileSync(queue(slug), JSON.stringify(q));
      changed(queue(slug));
    } else if (kind < 8) {
      const park = join(stateDir(slug), 'parks', 'DS-1.json');
      writeFileSync(park, JSON.stringify({ question: `step ${step}: which?` }));
      changed(park);
    } else if (kind === 8) {
      const file = join(process.env.HOME, '.desk-autopilot', 'machine', 'notes.json');
      writeFileSync(file, JSON.stringify({ step }));
      changed(file);
    } else if (step % 10 === 9) {
      const posted = await v.post(`${paths[r]}/workers`, { n: 1 + rand(3) });
      assert.equal(posted.status, 200, posted.text);
    }
    // Two routes at random, each held from whichever earlier step last read it: a write that
    // failed to invalidate it shows as a mismatch here.
    for (let i = 0; i < 2; i++) if (/cache;desc="hit"/.test((await v.get(panes[rand(panes.length)])).headers['server-timing'])) hits += 1;
  }
  assert.equal(fuzzed.panes.mismatches, 0, 'cached and fresh answers match');
  assert(hits > STEPS / 4,`the fuzz verified ${hits} held answers`);
  ok(`verify: ${STEPS}-step fuzz of queue, batch, machine and POST writes over ${panes.length} pane routes, ${hits} held answers verified, 0 mismatches (${((performance.now() - started) / 1000).toFixed(1)} s)`);
} finally {
  fuzzed.feed.stop();
  fuzzed.emit('close');
  clearTimeout(watchdog);
}
