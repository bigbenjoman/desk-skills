// suite: cached pane routes, repo watcher invalidations and write-through invalidation
// layer: L2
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
for (const slug of repos) {
  const config = join(process.env.DESK_CONFIG_ROOT, 'repos', slug);
  mkdirSync(config, { recursive: true });
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  mkdirSync(join(process.env.HOME, '.desk-autopilot', slug), { recursive: true });
  writeFileSync(join(config, 'config.md'), `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${dir}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
  writeFileSync(queue(slug), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'DS-1': { key: 'DS-1', state: 'queued' } } }));
}
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const port = 4823;
let now = Date.now();
// Deliver watcher callbacks explicitly so the test does not depend on OS watcher scheduling.
const watchers = new Map();
const watchState = (root, _options, callback) => {
  watchers.set(root, callback);
  return { on() {}, close() { watchers.delete(root); } };
};
const changed = (file) => {
  for (const [root, callback] of watchers) if (file.startsWith(`${root}/`)) callback('change', file.slice(root.length + 1));
};
const server = makeServer({ p: port, log: () => {}, events: { now: () => now, watchState } });
const watchdog = setTimeout(() => { throw new Error('pane request timed out'); }, 30_000);
// Exercise the server's request handler without binding a port (also works in an offline sandbox).
function dispatch(method, path, { headers = {}, body } = {}) {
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
const call = (_port, method, path, options) => dispatch(method, path, options).done;
function eventStream(_port, path, headers) {
  const stream = dispatch('GET', path, { headers });
  return { opened: Promise.race([stream.opened, stream.done.then((r) => { throw new Error(JSON.stringify(r)); })]), close: () => stream.res.destroy(), get events() {
    return stream.chunks.join('').split('\n\n').flatMap((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
      return event && data ? [{ event, data: JSON.parse(data) }] : [];
    });
  } };
}
const origin = `http://127.0.0.1:${port}`;
const signed = await call(port, 'POST', '/api/auth/exchange', { headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{"token":"test-token"}' });
const headers = { Cookie: signed.headers['set-cookie'].split(';')[0], 'X-Desk-Load': JSON.parse(signed.text).loadToken };
const get = (path, extra = {}) => call(port, 'GET', path, { headers: { ...headers, ...extra } });
const paths = repos.map((r) => `/api/repos/${r}`);
const streams = [eventStream(port, '/api/events', { ...headers, Origin: origin }), eventStream(port, '/api/events', { ...headers, Origin: origin })];
try {
  await Promise.all(streams.map((s) => s.opened));
  for (const path of [...paths, `${paths[0]}/tickets/DS-1`, '/api/repos', '/api/health', '/api/decisions', '/api/workers']) {
    const first = await get(path);
    assert.equal(first.status, 200, path);
    assert(first.headers.etag, path);
    const next = await get(path, { 'If-None-Match': first.headers.etag });
    assert.equal(next.status, 304, path);
    assert.equal(next.text, '');
    assert.match(next.headers['server-timing'], /cache;desc="hit"/);
    const times = [];
    for (let i = 0; i < 30; i++) times.push(Number(/compute;dur=([\d.]+)/.exec((await get(path)).headers['server-timing'])[1]));
    assert(times.sort((a, b) => a - b)[28] <= 10, `${path} warm p95 <= 10ms`);
  }
  const before = await get(paths[1]);
  const q = JSON.parse(readFileSync(queue(repos[0])));
  q.tickets['DS-2'] = { key: 'DS-2', state: 'queued' };
  const start = performance.now();
  writeFileSync(queue(repos[0]), JSON.stringify(q));
  changed(queue(repos[0]));
  const seen = () => streams.every((s) => s.events.some((e) => e.event === 'inv' && e.data.key === paths[0]));
  while (!seen() && performance.now() - start < 3000) await new Promise((r) => setTimeout(r, 5));
  assert(seen(), 'both windows receive the repo invalidation');
  assert(performance.now() - start <= 350, 'invalidation reaches both windows within 350ms');
  const other = await get(paths[1]);
  assert.equal(other.headers.etag, before.headers.etag);
  assert.match(other.headers['server-timing'], /cache;desc="hit"/);
  assert(JSON.parse((await get(paths[0])).text).rows.some((r) => r.key === 'DS-2'));

  // Turn off the watcher: this checks the POST's own invalidation, independently of fs.watch.
  server.feed.stop();
  const posted = await call(port, 'POST', `${paths[0]}/workers`, { headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' }, body: '{"n":1}' });
  assert.equal(posted.status, 200, posted.text);
  assert.equal(JSON.parse((await get(paths[0])).text).controls.workers, 1);
  now += 5001;
  assert.match((await get(paths[1])).headers['server-timing'], /cache;desc="miss"/);
  console.log('all passed: six pane routes, ETag/304, two-window invalidation, repo isolation, POST invalidation and expiry');
} finally {
  for (const s of streams) s.close();
  server.feed.stop();
  server.emit('close');
  clearTimeout(watchdog);
}
