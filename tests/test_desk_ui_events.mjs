// suite: desk-ui change stream (the watcher, the diff by repo and ticket, resume and the clock tick)
// layer: L2
// covers: desk/bin/desk-ui-events.mjs desk/bin/desk-ui.mjs desk/bin/desk-ui-offthread.mjs desk/bin/watch-tree.mjs
// The desk-ui server in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a
// test-only port, with fixture queue files it rewrites while a window's stream is open. Its clock,
// ping interval and event ring are the test's, so nothing waits fifteen minutes or fifteen seconds.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import { dirname, join, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BINDIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(20); } return !!pred(); };
// Waits until no rebuild has started for 600 ms (up to 10 s), so a slow one on a loaded machine has
// landed before a check counts from here.
const settled = async () => { const end = Date.now() + 10_000; for (let n = -1; n !== builds.length && Date.now() < end;) { n = builds.length; await sleep(600); } };

const T = scratch('desk-ui-events-');
const PORT = await freePort();
const TOKEN = `tok${'c3'.repeat(30)}`;
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
delete process.env.DESK_AUTOPILOT_STATE; delete process.env.DESK_QUEUE; delete process.env.DESK_SOURCE_CHECKOUT;
const env = { ...process.env };
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
mkdirSync(env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
const REPOS = { acme__widgets: 3700, acme__gadgets: 3800 };
const queueOf = (slug) => join(env.DESK_HOME, 'repos', slug, 'queue.json');
const stateOf = (slug) => join(env.HOME, '.desk-autopilot', slug);
// Written whole and renamed into place, as desk writes a queue.
const writeQueue = (slug, tickets) => {
  const f = queueOf(slug);
  writeFileSync(`${f}.tmp`, JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) }));
  renameSync(`${f}.tmp`, f);
};
for (const [slug, p] of Object.entries(REPOS)) {
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${p}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n`);
  mkdirSync(dirname(queueOf(slug)), { recursive: true });
  mkdirSync(join(stateOf(slug), 'logs'), { recursive: true });
}
const WID = {
  1: { key: 'WID-1', state: 'running', stage: '3/9' },
  2: { key: 'WID-2', state: 'parked', park: { question: 'which copy?' } },
  4: { key: 'WID-4', state: 'queued' },
};
writeQueue('acme__widgets', [WID[1], WID[2], WID[4]]);
// GAD-2 is on a fix try: its worker started on the PR it opened, so `result` is cleared and `fix` names the PR.
writeQueue('acme__gadgets', [{ key: 'GAD-1', state: 'queued' }, { key: 'GAD-2', state: 'running', stage: '4/9', result: null, fix: { pr: 41, try: 1, of: 2, what: 'install failed' } }]);
writeFileSync(join(env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: 'c0ffee1234567890', dirty: false, at: new Date().toISOString() }));

// The server, with the test's clock: `skew` moves it forward without anyone waiting.
let skew = 0;
const RING_TEST = 8, PING_TEST = 400;
const { makeServer } = await import(join(BINDIR, 'desk-ui.mjs'));
const { LIVE_MS, beatFile } = await import(join(BINDIR, 'borrow.mjs'));
const builds = []; // when each rebuild started
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => Date.now() + skew, tickMs: 60_000, pingMs: PING_TEST, ring: RING_TEST, onBuild: (at) => builds.push(at) } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const feed = server.feed;

const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ok = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = String(ok.headers['set-cookie'] ?? '').split(';')[0];
const load = JSON.parse(ok.text).loadToken;
const signedIn = { Cookie: cookie, 'X-Desk-Load': load };
// What the window sends to open its stream: Desk.app adds the app's Origin to it (desk/shell/app.mjs).
const app = { ...signedIn, Origin: ORIGIN };

// A window's stream: every event as { id, event, data, at }, in order.
function stream({ since = null, headers = app, path = '/api/events' } = {}) {
  const s = { events: [], status: null, type: null };
  let buf = '';
  s.req = request({ host: '127.0.0.1', port: PORT, method: 'GET', path, headers: { Host: `127.0.0.1:${PORT}`, ...headers, ...(since == null ? {} : { 'Last-Event-ID': String(since) }) } }, (res) => {
    s.status = res.statusCode; s.type = res.headers['content-type'] ?? null;
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const e = { id: null, event: null, data: null, at: Date.now() };
        for (const line of buf.slice(0, i).split('\n')) {
          const j = line.indexOf(': ');
          const [k, v] = [line.slice(0, j), line.slice(j + 2)];
          if (k === 'id') e.id = Number(v); else if (k === 'event') e.event = v; else if (k === 'data') e.data = JSON.parse(v);
        }
        buf = buf.slice(i + 2);
        s.events.push(e);
      }
    });
  });
  s.req.on('error', () => {});
  s.req.end();
  s.real = () => s.events.filter((e) => e.event !== 'ping');
  s.close = () => s.req.destroy();
  return s;
}
// A window's view, kept by applying each event to the snapshot.
function view(events) {
  let v = null;
  for (const e of events) {
    if (e.event === 'snapshot') v = { home: { needs_you: e.data.needs_you, machine: e.data.machine }, repos: Object.fromEntries(e.data.repos.map((r) => [r.slug, r])), tickets: Object.fromEntries(Object.entries(e.data.tickets).map(([s, rows]) => [s, Object.fromEntries(rows.map((x) => [x.key, x]))])) };
    else if (!v) continue;
    else if (e.event === 'home') v.home = { ...v.home, ...e.data };
    else if (e.event === 'repo') { if (e.data.summary) v.repos[e.data.slug] = e.data.summary; else delete v.repos[e.data.slug]; }
    else if (e.event === 'tickets') {
      const rows = (v.tickets[e.data.slug] ??= {});
      for (const x of e.data.upsert) rows[x.key] = x;
      for (const k of e.data.remove) delete rows[k];
    }
  }
  return v;
}
const counts = (v) => ({ needs: v.home.needs_you.count, repos: Object.values(v.repos).map((r) => [r.slug, r.running, r.ready, r.needs_you]).sort() });
const deskQ = () => {
  const r = spawnSync('node', [join(BINDIR, 'desk-q.mjs'), '--json', 'home', '--all'], { env, encoding: 'utf8', timeout: 30_000 });
  const j = JSON.parse(r.stdout);
  return { needs: j.needs_you.count, repos: j.repos.map((x) => [x.slug, x.running, x.ready, x.needs_you]).sort() };
};

// ---- the first event is a snapshot of every repo and its ticket rows
const w = stream();
await waitFor(() => w.events.length > 0);
const first = w.events[0];
t('a new stream answers 200 as an event stream', [w.status, String(w.type).startsWith('text/event-stream')], [200, true]);
t('its first event is a snapshot of every repo', [first?.event, first?.data?.repos?.map((r) => r.slug).sort()], ['snapshot', ['acme__gadgets', 'acme__widgets']]);
t('the snapshot carries each repo\'s ticket rows by key', Object.fromEntries(Object.entries(first?.data?.tickets ?? {}).map(([s, rows]) => [s, rows.map((x) => x.key).sort()])),
  { acme__widgets: ['WID-1', 'WID-2', 'WID-4'], acme__gadgets: ['GAD-1', 'GAD-2'] });
t('the snapshot names its revision as its event id', first?.id, first?.data?.rev);
t('the snapshot carries the usage and Levers figures the home event keeps current, and not the inputs\' ages', ['usage', 'levers', 'inputs'].map((k) => k in (first?.data ?? {})), [true, true, false]);
t('a ticket row carries its stage', first?.data?.tickets?.acme__gadgets?.find((x) => x.key === 'GAD-2')?.stage, '4/9');
t('a ticket on a fix try carries the PR it runs on, and where that PR is', ['pr', 'pr_url'].map((k) => first?.data?.tickets?.acme__gadgets?.find((x) => x.key === 'GAD-2')?.[k]),
  [41, 'https://github.com/acme/gadgets/pull/41']);
t('the snapshot\'s counts are desk-q\'s', counts(view(w.events)), deskQ());
await settled(); // anything desk-q's own read wrote has settled

// ---- AC9: a quiet stream is pinged
const quietFrom = w.events.length;
await sleep(PING_TEST * 2 + 200);
const quiet = w.events.slice(quietFrom);
t('AC9 a stream with no change is sent a ping once the interval passes', quiet.length > 0 && quiet.every((e) => e.event === 'ping'), true);
t('AC9 a ping carries the time and no revision', [quiet[0]?.id ?? null, !Number.isNaN(Date.parse(quiet[0]?.data?.at))], [null, true]);

// ---- AC3: logs growing change nothing
await settled();
const builtBefore = builds.length, seenBefore = w.real().length;
for (let i = 0; i < 10; i++) {
  appendFileSync(join(stateOf('acme__widgets'), 'logs', 'WID-1.log'), `{"type":"assistant","n":${i}}\n`);
  appendFileSync(join(stateOf('acme__gadgets'), 'logs', 'GAD-2.log'), `{"type":"assistant","n":${i}}\n`);
  await sleep(50);
}
await sleep(700);
t('AC3 growing worker logs rebuild nothing', builds.length - builtBefore, 0);
t('AC3 and send no repo or ticket event', w.real().slice(seenBefore).map((e) => e.event), []);

// ---- AC1 and AC5: a pass's write reaches the stream within a second, for its repo alone
const from = w.events.length;
const wrote = Date.now();
writeQueue('acme__widgets', [WID[1], { key: 'WID-2', state: 'running', stage: '2/9' }, { key: 'WID-3', state: 'queued' }]);
await waitFor(() => w.events.slice(from).some((e) => e.event === 'tickets'), 5000);
await sleep(400);
const change = w.events.slice(from).filter((e) => e.event !== 'ping');
const firstAt = change[0]?.at ?? Infinity;
// Where a late file event comes from, when this fails: when each rebuild and event followed the write.
if (firstAt - wrote >= 1000) console.log(`AC1 timing: rebuilds at +${builds.filter((b) => b >= wrote).map((b) => b - wrote).join(',') || 'none'} ms, events ${change.map((e) => `${e.event}@+${e.at - wrote}`).join(',') || 'none'}`);
t('AC1 the change reaches the stream within 1 s of the write', firstAt - wrote < 1000, true);
t('AC1 the window\'s counts then equal desk-q --json home\'s for the same state', counts(view(w.events)), deskQ());
t('AC5 only desk-skills\' repo is named', [...new Set(change.map((e) => e.data.slug).filter(Boolean))], ['acme__widgets']);
t('AC5 its repo event carries its summary', change.filter((e) => e.event === 'repo').map((e) => [e.data.summary?.slug, e.data.summary?.running]), [['acme__widgets', 2]]);
const tix = change.filter((e) => e.event === 'tickets').map((e) => e.data);
t('AC5 only the ticket rows that changed or left, by key', [tix.flatMap((x) => x.upsert.map((r) => r.key)).sort(), tix.flatMap((x) => x.remove)], [['WID-2', 'WID-3'], ['WID-4']]);
t('each event has its own revision, in order', change.every((e, i) => Number.isInteger(e.id) && (i === 0 || e.id === change[i - 1].id + 1)), true);
await settled();

// ---- AC4: a burst of writes is one rebuild per 250 ms at most
const burstFrom = builds.length;
for (let i = 0; i < 20; i++) {
  writeQueue('acme__widgets', [WID[1], { key: 'WID-2', state: 'running', stage: `${(i % 8) + 1}/9` }, { key: 'WID-3', state: 'queued', n: i }]);
  await sleep(10);
}
await waitFor(() => feed.snapshot().tickets.acme__widgets.find((x) => x.key === 'WID-2')?.stage === '4/9', 15_000);
await settled();
const burst = builds.slice(burstFrom);
const gaps = burst.slice(1).map((x, i) => x - burst[i]);
t('AC4 20 writes in 200 ms are rebuilt at least once', burst.length >= 1, true);
t('AC4 and never twice within 250 ms', gaps.every((g) => g >= 250), true);
t('AC4 the last write is in the model', feed.snapshot().tickets.acme__widgets.find((x) => x.key === 'WID-2')?.stage, '4/9');
t('a running ticket\'s new stage reaches the window as its row', view(w.events).tickets.acme__widgets['WID-2']?.stage, '4/9');

// ---- a worker pausing at a usage limit keeps its slot: the paused count moves and the running count does not
const pauseFrom = w.events.length;
const ranBefore = view(w.events).home.machine?.running;
const BURST_END = [{ key: 'WID-2', state: 'running', stage: '4/9' }, { key: 'WID-3', state: 'queued', n: 19 }];
writeQueue('acme__widgets', [{ ...WID[1], session_id: 's-1', usage_paused: { type: 'five_hour', resets_at: Math.floor(Date.now() / 1000) + 3600 } }, ...BURST_END]);
await waitFor(() => w.events.slice(pauseFrom).some((e) => e.event === 'home'), 5000);
t('a worker pausing at a usage limit reaches the window as the machine\'s paused count, with its running count unchanged',
  [view(w.events).home.machine?.paused, view(w.events).home.machine?.running], [1, ranBefore]);
await settled();
const resumeFrom = w.events.length;
writeQueue('acme__widgets', [WID[1], ...BURST_END]);
await waitFor(() => w.events.slice(resumeFrom).some((e) => e.event === 'home'), 5000);
t('and its resuming reaches the window too', view(w.events).home.machine?.paused, 0);
await settled();

// ---- AC8: a heartbeat ageing past LIVE_MS is sent on the next clock tick, with no write
const beat = beatFile(stateOf('acme__widgets'), queueOf('acme__widgets'));
mkdirSync(dirname(beat), { recursive: true });
const beatAt = new Date(Date.now() - LIVE_MS + 3000).toISOString();
writeFileSync(beat, JSON.stringify({ queue: queueOf('acme__widgets'), batch: null, pid: 1, at: beatAt, pass: beatAt }));
const beatWrote = Date.now();
if (!await waitFor(() => w.real().some((e) => e.event === 'repo' && e.data.slug === 'acme__widgets' && e.data.summary?.live === true), 5000)) {
  console.log(`AC8 timing: rebuilds at +${builds.filter((b) => b >= beatWrote).map((b) => b - beatWrote).join(',') || 'none'} ms`);
}
t('AC8 a fresh heartbeat is sent as the repo going live', view(w.events).repos.acme__widgets?.live, true);
await sleep(700); // a live batch's forecast saves its first estimates, a write of its own
const tickFrom = w.events.length, tickBuilds = builds.length;
skew = 5000;
await sleep(300);
t('AC8 the clock passing the threshold sends nothing before the tick', [builds.length - tickBuilds, w.events.slice(tickFrom).filter((e) => e.event !== 'ping').length], [0, 0]);
feed.tick();
await waitFor(() => w.events.slice(tickFrom).some((e) => e.event === 'repo'));
const aged = w.events.slice(tickFrom).filter((e) => e.event === 'repo').map((e) => [e.data.slug, e.data.summary?.live]);
t('AC8 the next tick sends that repo\'s summary with it no longer live', aged, [['acme__widgets', false]]);
skew = 0;
feed.tick();
await sleep(500);

// ---- AC6: a window that reconnects with a revision the ring still covers gets only what followed
const ids = w.real().map((e) => e.id);
const last = ids.at(-1);
const back = last - 2;
const again = stream({ since: back });
await waitFor(() => again.real().length >= 2);
await sleep(200);
t('AC6 a reconnect with a held revision gets only the events after it', again.real().map((e) => e.id), [back + 1, back + 2]);
t('AC6 and no snapshot', again.real().some((e) => e.event === 'snapshot'), false);
const viaQuery = stream({ path: `/api/events?since=${back}` });
await waitFor(() => viaQuery.real().length >= 2);
t('AC6 ?since= resumes as Last-Event-ID does', viaQuery.real().map((e) => e.id), [back + 1, back + 2]);
const current = stream({ since: last });
await sleep(300);
t('AC6 a window already at the latest revision is sent nothing to catch up', current.real().length, 0);
again.close(); viaQuery.close(); current.close();

// ---- AC7: a revision older than the ring holds starts with a snapshot
t('the ring has dropped early events by now', last > RING_TEST + 1, true);
for (const old of [1, 0, last + 50]) {
  const stale = stream({ since: old });
  await waitFor(() => stale.real().length > 0);
  t(`AC7 a reconnect from revision ${old} gets a full snapshot first`, [stale.real()[0]?.event, stale.real()[0]?.data?.rev], ['snapshot', last]);
  stale.close();
}

// ---- AC2: a stream or WebSocket upgrade from any Origin but the app's is refused
for (const o of ['http://evil.example', 'null', `http://localhost:${PORT}`, `http://127.0.0.1:${PORT + 1}`]) {
  const bad = stream({ headers: { ...signedIn, Origin: o } });
  await waitFor(() => bad.status != null);
  await sleep(100);
  t(`AC2 a stream with Origin ${o} is refused`, [bad.status, bad.events.length], [403, 0]);
  bad.close();
}
for (const [what, headers] of [['no Origin', signedIn], ['no Origin from another site', { ...signedIn, 'Sec-Fetch-Site': 'cross-site' }],
  ['no Origin, even from the app\'s own page', { ...signedIn, 'Sec-Fetch-Site': 'same-origin' }]]) {
  const bad = stream({ headers });
  await waitFor(() => bad.status != null);
  await sleep(100);
  t(`AC2 a stream with ${what} is refused, as a POST is`, [bad.status, bad.events.length], [403, 0]);
  bad.close();
}
const right = stream({ headers: app });
await waitFor(() => right.status != null);
t('AC2 a stream with the app\'s Origin opens', right.status, 200);
right.close();
const outsider = stream({ headers: { Cookie: cookie, Origin: ORIGIN } });
await waitFor(() => outsider.status != null);
t('a stream without the per-load token is refused', outsider.status, 401);
const upgrade = (origin) => new Promise((resolve) => {
  const s = connect(PORT, '127.0.0.1');
  let got = '';
  s.on('data', (d) => { got += d; });
  s.on('close', () => resolve(got.split('\r\n')[0]));
  s.on('error', () => resolve(got.split('\r\n')[0]));
  s.write(`GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\n${origin == null ? '' : `Origin: ${origin}\r\n`}Connection: Upgrade\r\nUpgrade: websocket\r\n`
    + `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: ${cookie}\r\nX-Desk-Load: ${load}\r\n\r\n`);
});
for (const o of ['http://evil.example', 'null', null]) t(`AC2 a WebSocket upgrade with Origin ${o ?? '(none)'} is refused`, await upgrade(o), 'HTTP/1.1 403 Forbidden');
t('a WebSocket upgrade from the app has no route yet', await upgrade(ORIGIN), 'HTTP/1.1 404 Not Found');

// ---- the snapshot route reads the same model and revision
const snap = JSON.parse((await call('GET', '/api/snapshot', { headers: signedIn })).text);
t('/api/snapshot carries the stream\'s revision', snap.rev, feed.rev);

// ---- a new revision of the Models snapshot, heard, missed and resumed
const { publish } = await import(join(BINDIR, 'models-store.mjs'));
const revise = (version, owner = 'acme') => publish(owner, { v: 1, owner, aliases: [], routes: [], pools: [], entitlements: [], windows: [], observations: [],
  models: [{ id: '00000000-0000-4000-8000-000000000001', version, owner, captured_at: '2026-12-23T10:00:00Z', publisher: 'glint', release: 'glint-3', weight_licence: 'MIT', lifecycle: version % 2 ? 'active' : 'deprecated' }] }, { subs: { errors: [], logins: [] } });
const changed = (s) => s.real().filter((e) => e.event === 'models.changed').map((e) => e.data);
t('with no Models snapshot the stream\'s own says so', snap.models, { v: 1, rev: null, scope: null, sources: null });
revise(1);
await waitFor(() => changed(w).length === 1, 5000);
t('DS-1877 a revision put in force is sent with its number and owner', changed(w), [{ v: 1, rev: 1, scope: 'acme', sources: null }]);
const heardAt = w.real().find((e) => e.event === 'models.changed')?.id;
w.close();
revise(2);
await waitFor(() => feed.snapshot().models.rev === 2, 5000);
const resumed = stream({ since: heardAt });
await waitFor(() => changed(resumed).length > 0);
t('DS-1877 a window that missed one is sent it when it resumes', changed(resumed), [{ v: 1, rev: 2, scope: 'acme', sources: null }]);
resumed.close();
const lost = stream({ since: 1 });
await waitFor(() => lost.real().length > 0);
t('DS-1877 one gone too long gets a snapshot naming the revision now in force', [lost.real()[0]?.event, lost.real()[0]?.data?.models], ['snapshot', { v: 1, rev: 2, scope: 'acme', sources: null }]);
const { importDocument } = await import(join(BINDIR, 'models-catalogue.mjs'));
importDocument('acme', JSON.stringify({ v: 1, source: { id: 'bench', provider: 'openai', url: 'https://bench.example/list', licence: 'CC-BY-4.0', attribution: 'Bench', rights_until: null }, as_of: '2026-12-01T00:00:00Z', effective_from: '2026-12-01T00:00:00Z', effective_to: null,
  rows: [{ path: 'glint/glint-3', currency: 'USD', input: 1, output: 1, cache_read: 1, cache_write: 1 }] }));
await waitFor(() => changed(lost).some((m) => m.sources), 5000);
t('DS-1890 a source read or refused is sent too, with the revision as it was', changed(lost).map((m) => [m.rev, /^[0-9a-f]{16}$/.test(m.sources)]).at(-1), [2, true]);
lost.close();

await sleep(100);
t('a closed window is dropped', feed.clients, 0);
feed.stop();
server.close();

// ---- which names the watcher and desk-q's stamp leave out
const { quietStateName } = await import(join(BINDIR, 'desk-env.mjs'));
t('logs, clones and log files are quiet, a rotated round included', ['logs', 'ref', 'WID-1.log', 'WID-1.log.round2', 'WID-1.log.round2.gz'].map(quietStateName), [true, true, true, true, true]);
t('a repo slug with .log. in it is not', ['acme__build.log.tools', 'queue.json', 'catalog'].map(quietStateName), [false, false, false]);

// ---- which writes the watcher rebuilds for, by path under its root
const { makeFeed, counts: writeCounts } = await import(join(BINDIR, 'desk-ui-events.mjs'));
const under = (...p) => p.join(sep);
t('a queue write counts, in a repo whose slug ends in .log or holds .log., and in a batch named logs, ref or x.log', [
  under('acme__build.log', 'batches', 'B-1', 'queue.json'), under('acme__build.log.tools', 'batches', 'B-1', 'queue.json'), under('acme__widgets', 'batches', 'B-1', 'queue.json'),
  under('acme__widgets', 'batches', 'logs', 'queue.json'), under('acme__widgets', 'batches', 'ref', 'parks', 'X-1.json'), under('acme__widgets', 'batches', 'x.log'),
].map(writeCounts), [true, true, true, true, true, true]);
t('a log, a rotated log, anything under logs/ or ref/, and the server\'s ui/ do not', [
  under('acme__build.log', 'batches', 'B-1', 'WID-1.log'), under('acme__widgets', 'batches', 'B-1', 'WID-1.log.round2.gz'),
  under('acme__widgets', 'batches', 'B-1', 'logs', 'x.json'), under('acme__widgets', 'batches', 'logs', 'logs', 'x.json'), under('acme__widgets', 'ref', 'repo', 'README.md'),
  under('acme__widgets', 'supervisor.log'), under('ui', 'state.json'),
].map(writeCounts), [false, false, false, false, false, false, false]);
t('locks, temporary copies, captured stderr, the merge driver\'s said notes, the gh-call log, the git answers, what desk keeps of settled files and test scratch do not', [
  under('machine', 'leases.json.lock'), under('machine', 'leases.json.lock', 'pid'), under('levers', 'evaluate.lock.d', 'pid'),
  under('acme__widgets', 'batches', 'B-1', 'merge-driver', 'pr-files.json.tmp.40316'), under('usage', 'probe.login-7.log.98481.part'),
  under('acme__widgets', 'batches', 'B-1', 'merge-driver', 'gh-pr-list.err'), under('acme__widgets', 'batches', 'B-1', 'merge-driver', 'said.29684', 'loop'),
  under('machine', 'gh-calls', '2026-12-16.jsonl'), under('acme__widgets', 'cache', 'runs', '70407', 'pr.json'), under('acme__widgets', 'cache', 'jest', 'df', 'x.map'),
  under('machine', 'git-answers.json'), under('machine', 'seen-triage-ends.json'), under('machine', 'seen-old-log-folders.json.tmp.12'),
].map(writeCounts), [false, false, false, false, false, false, false, false, false, false, false, false, false]);
t('the state beside them still counts: the leases, a merge driver\'s PR files, a cached PR list, and a merge driver\'s own locks', [
  under('machine', 'leases.json'), under('acme__widgets', 'batches', 'B-1', 'merge-driver', 'pr-files.json'), under('acme__widgets', 'cache', 'pr-lists', 'main.json'),
  under('acme__widgets', 'batches', 'B-1', 'merge-driver.lock.d'), under('acme__widgets', 'merge-driver.lock.d', 'version'), under('acme__widgets', 'merge-driver', 'repo.lock.d', 'pid'),
].map(writeCounts), [true, true, true, true, true, true]);

// ---- the tree watch under the feed: a file replaced by rename is heard every time, in a folder made later too
{
  const { watchTree } = await import(join(BINDIR, 'watch-tree.mjs'));
  const root = join(T, 'tree');
  mkdirSync(join(root, 'a'), { recursive: true });
  const seen = [];
  const tree = watchTree(root, {}, (_type, file) => seen.push(file));
  const replace = (file) => { writeFileSync(join(root, `${file}.tmp`), 'x'); renameSync(join(root, `${file}.tmp`), join(root, file)); };
  const hears = async (file) => { await sleep(100); seen.length = 0; replace(file); return waitFor(() => seen.includes(file), 10_000); };
  const queue = join('a', 'queue.json'), later = join('b', 'c', 'queue.json');
  t('a file replaced by rename is heard each time', [await hears(queue), await hears(queue), await hears(queue)], [true, true, true]);
  mkdirSync(join(root, 'b', 'c'), { recursive: true });
  await waitFor(() => seen.some((f) => f?.startsWith('b')), 10_000);
  t('so is one in a folder made after the watch began', [await hears(later), await hears(later)], [true, true]);
  renameSync(join(root, 'b'), join(root, 'gone'));
  mkdirSync(join(root, 'b', 'c'), { recursive: true });
  await sleep(300);
  t('and in a folder that took the place of a watched one', [await hears(later), await hears(later)], [true, true]);
  tree.close();
  await sleep(100);
  seen.length = 0;
  replace(queue);
  await sleep(300);
  t('a closed watch hears nothing', seen, []);
}

// ---- a feed on its own: a failed read on the tick, and a window that leaves while the model is read
const empty = { at: 0, body: { repos: [] }, tickets: {}, batches: [] };
const errs = [];
const failing = makeFeed({ build: async () => empty, stale: () => { throw new Error('ENOENT: the batch was archived'); }, roots: () => [], tickMs: 60_000, onError: (e) => errs.push(e.message) });
await failing.current();
let threw = false;
try { failing.tick(); } catch { threw = true; }
t('a read that fails on the clock tick is logged and the server carries on', [threw, errs], [false, ['ENOENT: the batch was archived']]);
failing.stop();
const slow = makeFeed({ build: () => sleep(150).then(() => empty), roots: () => [], tickMs: 60_000 });
const res = Object.assign(new EventEmitter(), { writableLength: 0, writeHead() { this.opened = true; }, flushHeaders() {}, write() {} });
const opening = slow.subscribe({ headers: {} }, res);
res.emit('close');
await opening;
t('a window that leaves while the model is read is never added', [slow.clients, !!res.opened], [0, false]);
slow.stop();
// A stream still opening when the server stops is answered and ended, never opened, so it cannot hold the exit.
const stopping = makeFeed({ build: () => sleep(150).then(() => empty), roots: () => [], tickMs: 60_000 });
const late = Object.assign(new EventEmitter(), { writableLength: 0, writeHead(s) { this.status = s; }, flushHeaders() {}, write() {}, end() { this.ended = true; } });
const lateOpening = stopping.subscribe({ headers: {} }, late);
stopping.stop();
await lateOpening;
t('a stream still opening at the stop is answered 503 and ended, and never added', [late.status, !!late.ended, stopping.clients], [503, true, 0]);
const afterStop = await Promise.race([stopping.current().then(() => 'answered'), sleep(1000).then(() => 'waiting')]);
t('a read after the stop is answered, not left waiting on a rebuild that will never run', afterStop, 'answered');
// A rebuild that reads the same listing keeps the held one and its `at`, which GET /api/model?at= answers
// against, until that `at` is REREAD_MS old; one that reads a changed listing carries its own.
let listed = ['WID-1'], clockAt = 1000;
const rereads = makeFeed({ build: async (at) => ({ ...empty, at, wire: { v: 1, at, repos: [...listed] } }), now: () => clockAt, roots: () => [], tickMs: 60_000, debounceMs: 0 });
const held = await rereads.current();
clockAt = 2000;
const unchanged = await rereads.current({ fresh: true });
clockAt = 3000;
listed = ['WID-1', 'WID-2'];
const moved = await rereads.current({ fresh: true });
t('an unchanged rebuild keeps the listing\'s at while the model\'s own moves, and a changed one dates its own', [held.wire.at, unchanged.at, unchanged.wire.at, moved.wire.at, moved.wire.repos], [1000, 2000, 1000, 3000, ['WID-1', 'WID-2']]);
const { REREAD_MS } = await import(join(BINDIR, 'desk-q-model.mjs'));
clockAt = 3000 + REREAD_MS - 1;
const youngWire = await rereads.current({ fresh: true });
clockAt = 3000 + REREAD_MS;
const agedWire = await rereads.current({ fresh: true });
t('an unchanged listing keeps its at only while it is under REREAD_MS old, so a reader is sent it whole again', [youngWire.wire.at, agedWire.wire.at], [3000, 3000 + REREAD_MS]);
rereads.stop();
// A rebuild a write in another repo scheduled, while the feed was never idle for the tick to see it, still
// invalidates every pane when it carries liveness or a check-in the held model did not, before its events.
let liveNow = true, checkinNow = 'c1';
const heard = [];
const clocked = makeFeed({ build: async (at) => ({ ...empty, at, batches: [{ slug: 'y', stateDir: '/y', queuePath: '/y/q.json', live: liveNow }, { slug: 'z', stateDir: '/z', queuePath: '/z/q.json', live: true }], checkin: { id: checkinNow, of: () => checkinNow } }),
  stale: () => false, roots: () => [], tickMs: 60_000, debounceMs: 0, onChange: (repo) => heard.push(repo) });
await clocked.current();
await clocked.current({ fresh: true });
const unmoved = heard.length;
liveNow = false;
await clocked.current({ fresh: true });
const afterLive = [...heard];
checkinNow = 'c2';
await clocked.current({ fresh: true });
t('DS-1726 a rebuild carrying moved liveness invalidates only that batch\'s repo, a passed check-in every repo, an unchanged one nothing', [unmoved, heard], [0, ['y', null]]);
t('DS-1726 the liveness invalidation was heard on the rebuild itself, for its own repo alone', afterLive, ['y']);
clocked.stop();
// The same on the tick: a stale answer naming repos invalidates those, any other truthy one every repo.
const { clockMoved, livenessMoved } = await import(join(BINDIR, 'desk-ui-events.mjs'));
const was = { batches: [{ slug: 'x', stateDir: '/x', queuePath: '/x/q.json', live: false }, { slug: 'y', stateDir: '/y', queuePath: '/y/q.json', live: true }], checkin: { id: 'c1' } };
t('DS-1726 clockMoved names the repo of each batch whose liveness moved, every repo for a check-in or a batch with no slug',
  [clockMoved(null, was), clockMoved(was, was), clockMoved(was, { ...was, batches: [{ ...was.batches[0], live: true }, was.batches[1]] }),
    clockMoved(was, { ...was, checkin: { id: 'c2' } }), clockMoved({ batches: [{ stateDir: '/x', queuePath: '/x/q.json', live: false }] }, { batches: [{ stateDir: '/x', queuePath: '/x/q.json', live: true }] })],
  [[], [], ['x'], [null], [null]]);
t('DS-1726 livenessMoved answers false while no batch nor check-in moved', livenessMoved({ batches: [], checkin: { id: 'c', of: () => 'c' } }, Date.now()), false);
const tickHeard = [];
let staleAnswer = false;
const ticked = makeFeed({ build: async (at) => ({ ...empty, at }), stale: () => staleAnswer, roots: () => [], tickMs: 60_000, debounceMs: 0, onChange: (repo) => tickHeard.push(repo) });
await ticked.current();
ticked.tick();
const unstale = tickHeard.length;
staleAnswer = ['x'];
ticked.tick();
staleAnswer = false;
const tickRepo = [...tickHeard];
await ticked.current();
staleAnswer = true;
ticked.tick();
staleAnswer = false;
t('DS-1726 the tick invalidates the repos a stale answer names, every repo for a bare true, nothing for false', [unstale, tickRepo, tickHeard], [0, ['x'], ['x', null]]);
ticked.stop();
// A rebuild that takes longer than the debounce leaves the feed as long at rest after it as it took, so a
// change written while it ran waits for that, and the rebuilds a stream of writes schedules never run back to back.
const spans = [];
const block = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };
const busy = makeFeed({ build: async () => { const a = performance.now(); block(200); spans.push([a, performance.now()]); return empty; }, roots: () => [], tickMs: 60_000, debounceMs: 20 });
await busy.current();
busy.changed();
await busy.current();
const rested = spans.length === 2 ? Math.round(spans[1][0] - spans[0][1]) : null;
t('a rebuild that took 200ms is followed by at least 200ms idle before the next', [spans.length, rested >= 195], [2, true]);
busy.stop();
// A fresh read (/api/snapshot) is somebody waiting, and the build runs off the event loop: it waits out
// only the debounce, not the rest after a slow rebuild, so it costs one build, not two (DS-1723 AC2).
const restless = makeFeed({ build: () => sleep(300).then(() => empty), roots: () => [], tickMs: 60_000, debounceMs: 20 });
await restless.current();
const askedAt = performance.now();
await restless.current({ fresh: true });
const freshTook = Math.round(performance.now() - askedAt);
t('a fresh read after a 300ms rebuild is answered in one build, without the rest', [freshTook >= 290, freshTook < 500], [true, true]);
restless.stop();
// /api/snapshot's read caps its wait (DS-1723 AC2): a rebuild slower than `within` is not waited out,
// the model already read is answered with its revision, and the rebuild's change follows as an event.
{
  let n = 0;
  const one = (slug) => ({ at: n, body: { repos: [{ slug, n }] }, tickets: {}, batches: [] });
  const capped = makeFeed({ build: () => (n += 1) === 1 ? Promise.resolve(one('a')) : sleep(800).then(() => one('a')), roots: () => [], tickMs: 60_000, debounceMs: 20 });
  await capped.current();
  const before = capped.rev;
  const at = performance.now();
  const m = await capped.current({ fresh: true, within: 200 });
  const took = Math.round(performance.now() - at);
  t('a capped fresh read is answered from the model it holds once the cap passes, not after the slow rebuild', [took >= 190, took < 600, m.body.repos[0].n, capped.snapshot().rev], [true, true, 1, before]);
  await capped.current();
  t('the rebuild it started carries on and its change moves the revision', [capped.snapshot().repos[0].n, capped.rev > before], [2, true]);
  const none = makeFeed({ build: () => sleep(300).then(() => empty), roots: () => [], tickMs: 60_000 });
  const coldAt = performance.now();
  await none.current({ fresh: true, within: 50 });
  t('with no model yet the cap does not apply: the first build is waited out', Math.round(performance.now() - coldAt) >= 290, true);
  capped.stop();
  none.stop();
}
// The change stream opens at once on the model it holds, never behind a rebuild in flight (DS-1723 AC2:
// /api/events is the request a window makes right after /api/snapshot, whose fresh read starts one). The
// rebuild's change follows on the open stream as an event.
{
  let n = 0;
  const one = () => ({ at: n, body: { repos: [{ slug: 'a', n }] }, tickets: {}, batches: [] });
  const streamed = makeFeed({ build: () => (n += 1) === 1 ? Promise.resolve(one()) : sleep(800).then(one), roots: () => [], tickMs: 60_000, debounceMs: 20 });
  await streamed.current();
  const rebuilding = streamed.current({ fresh: true });
  await sleep(50);
  const frames = [];
  const sink = Object.assign(new EventEmitter(), { writableLength: 0, writeHead(s) { this.status = s; }, flushHeaders() {}, write(x) { frames.push(x); }, end() {} });
  const at = performance.now();
  await streamed.subscribe({ headers: {} }, sink);
  const took = Math.round(performance.now() - at);
  t('a stream opened while a rebuild runs opens at once on the held model', [sink.status, took < 200, /event: snapshot/.test(frames[0] ?? ''), /"n":1/.test(frames[0] ?? '')], [200, true, true, true]);
  await rebuilding;
  t('and the rebuild\'s change reaches it as an event', frames.some((f) => /event: repo/.test(f) && /"n":2/.test(f)), true);
  streamed.stop();
}
{
  const cold = makeFeed({ build: () => sleep(200).then(() => empty), roots: () => [], tickMs: 60_000 });
  const sink = Object.assign(new EventEmitter(), { writableLength: 0, writeHead(s) { this.status = s; }, flushHeaders() {}, write() {}, end() {} });
  const at = performance.now();
  await cold.subscribe({ headers: {} }, sink);
  t('with no model yet the first stream waits for the first build', [sink.status, Math.round(performance.now() - at) >= 190], [200, true]);
  cold.stop();
}
// desk-q's GET /api/model is answered from the listing the server holds while it is under REREAD_MS old,
// never behind a rebuild in flight (DS-1723 AC2: desk-q gives up after 200 ms and reads every repo
// itself); an older one waits on its reread for the snapshot's cap at most.
{
  const { REREAD_MS } = await import(join(BINDIR, 'desk-q-model.mjs'));
  let n = 0, clockAt = 10_000;
  const one = () => { const at = clockAt; return { ...empty, at, body: { repos: [{ slug: 'a', n }] }, wire: { v: 1, at, repos: [n] } }; };
  const MODEL_PORT = await freePort();
  const modelServer = makeServer({ p: MODEL_PORT, log: () => {}, events: { build: () => (n += 1) === 1 ? Promise.resolve(one()) : sleep(3000).then(one), now: () => clockAt, roots: () => [], tickMs: 60_000, debounceMs: 0 } });
  await new Promise((r) => modelServer.listen(MODEL_PORT, '127.0.0.1', r));
  const ask = async () => { const a = performance.now(); const r = await callPort(MODEL_PORT, 'GET', '/api/model', { headers: { Authorization: `Bearer ${TOKEN}` } }); return { status: r.status, ms: performance.now() - a, body: r.text }; };
  await modelServer.feed.current();
  const rebuilding = modelServer.feed.current({ fresh: true });
  await sleep(50);
  const young = await ask();
  t('a held listing under REREAD_MS old is answered at once while a rebuild runs', [young.status, young.ms < 200, JSON.parse(young.body).repos], [200, true, [1]]);
  await rebuilding;
  clockAt += REREAD_MS + 1;
  const aged = await ask();
  t('an older one waits on its reread for the snapshot\'s cap at most, then is refused so desk-q reads the files', [aged.status, aged.ms >= 1400, aged.ms < 2500], [500, true, true]);
  modelServer.feed.stop();
  modelServer.close();
}

// ---- a slow build runs off the event loop: a page asked for while /api/snapshot is being built is answered at once
{
  // The server's own read model, its build held 1.5 s by a synchronous read: one repo's queue.json is a
  // FIFO that a child process fills only after that wait, so readFileSync blocks whichever thread reads it.
  const gadgets = queueOf('acme__gadgets');
  const body = JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: { 'GAD-1': { key: 'GAD-1', state: 'queued' } } });
  spawnSync('mkfifo', [`${gadgets}.fifo`]);
  renameSync(`${gadgets}.fifo`, gadgets);
  const held = performance.now();
  const writer = spawn(process.execPath, ['-e', `const fs = require('node:fs'); const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
pause(1500); for (;;) { fs.writeFileSync(process.argv[1], process.argv[2]); pause(50); }`, gadgets, body], { stdio: 'ignore' });
  const { readModel } = await import(join(BINDIR, 'desk-ui-events.mjs'));
  const SLOW_PORT = await freePort();
  const slowServer = makeServer({ p: SLOW_PORT, log: () => {}, events: { tickMs: 60_000 } });
  await new Promise((r) => slowServer.listen(SLOW_PORT, '127.0.0.1', r));
  const slowOrigin = `http://127.0.0.1:${SLOW_PORT}`;
  const signed = await callPort(SLOW_PORT, 'POST', '/api/auth/exchange', { headers: { Origin: slowOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
  const heads = { Cookie: String(signed.headers['set-cookie'] ?? '').split(';')[0], 'X-Desk-Load': JSON.parse(signed.text).loadToken };
  let snapAt = null, screensAt = null;
  const snapping = callPort(SLOW_PORT, 'GET', '/api/snapshot', { headers: heads }).then((r) => { snapAt = performance.now() - held; return r; });
  // A screen's own load (desk-ui.mjs loadAll) and /api/health's git and ps are read off the thread too (AC3).
  const screens = Promise.all(['/api/repos', '/api/health'].map((p) => callPort(SLOW_PORT, 'GET', p, { headers: heads })))
    .then((r) => { screensAt = performance.now() - held; return r; });
  await sleep(200);
  const asked = performance.now();
  const page = await callPort(SLOW_PORT, 'GET', '/', { headers: heads });
  const pageMs = performance.now() - asked;
  t('AC1 a page asked for while a slow snapshot and slow screens are read is answered within 200 ms, before them', [page.status, pageMs < 200, snapAt === null, screensAt === null], [200, true, true, true]);
  const snapped = await snapping;
  t('AC2 the snapshot is answered once its off-thread build has read the held queue, with every repo', [snapped.status, JSON.parse(snapped.text).repos?.map((r) => r.slug).sort(), snapAt >= 1500],
    [200, ['acme__gadgets', 'acme__widgets'], true]);
  const [reposAnswer, healthAnswer] = await screens;
  t('AC3 the Repos screen and /api/health, loaded off the thread, are answered once the held queue is read, with every repo',
    [reposAnswer.status, JSON.parse(reposAnswer.text).repos?.map((r) => r.slug).sort(), healthAnswer.status, Array.isArray(JSON.parse(healthAnswer.text).rows), screensAt >= 1500],
    [200, ['acme__gadgets', 'acme__widgets'], 200, true, true]);
  writer.kill();
  slowServer.feed.stop();
  slowServer.close();
  writeQueue('acme__gadgets', [{ key: 'GAD-1', state: 'queued' }]);
  const m = await readModel(Date.now());
  t('the read model built off the thread carries its check-in reader, made back on this one', [typeof m.checkin?.of, 'slugs' in m, 'checkinId' in m], ['function', false, false]);
}

// ---- the Repos screen's home and a Queue's page are built off the thread: this thread spawns nothing for them
{
  // Every synchronous spawn this thread makes is counted (a worker thread has child_process of its own).
  // Home's needs count asks git (needs-you's follow gates) and its slots ask ps (never-started.mjs), which
  // held the event loop for seconds a load on the main thread (DS-1723 AC3).
  const cp = createRequire(import.meta.url)('node:child_process');
  const real = { spawnSync: cp.spawnSync, execFileSync: cp.execFileSync, execSync: cp.execSync };
  const spawned = [];
  for (const [name, fn] of Object.entries(real)) cp[name] = function (bin, ...rest) { spawned.push(String(bin).split(sep).pop()); return fn.call(this, bin, ...rest); };
  // And every folder this thread lists: the usage view's readings walk each Codex login's sessions folder
  // (codex-usage.mjs rolloutLogs), which held the event loop for half a second a Subscriptions read.
  const fs = createRequire(import.meta.url)('node:fs');
  const realReaddir = fs.readdirSync;
  const listed = [];
  fs.readdirSync = function (dir, ...rest) { listed.push(String(dir)); return realReaddir.call(this, dir, ...rest); };
  syncBuiltinESMExports();
  const Q = await import(join(BINDIR, 'desk-q-model.mjs'));
  const { newBuild } = await import(join(BINDIR, 'build-memo.mjs'));
  newBuild(() => Q.homeJson(Q.loadRepos(Date.now()), { all: true, now: Date.now() }));
  const control = spawned.length;
  // A Codex login's sessions folder (codex-usage.mjs rolloutLogs) or a batch's logs (usage-pace.mjs newestReading).
  const sessionsOf = (dirs) => dirs.filter((d) => ['sessions', 'logs'].includes(d.split(sep).pop()));
  // Home's build above listed the same logs folders through usageOf, and log-listings.mjs keeps an
  // unchanged folder's listing for the life of the process: add and remove a name in each, so its stamp
  // moves and the next read lists it again.
  const logDirs = [...new Set(sessionsOf(listed))];
  const touchLogDirs = () => { for (const d of logDirs) { const f = join(d, '.desk-test-touch'); writeFileSync(f, ''); fs.unlinkSync(f); } };
  touchLogDirs();
  listed.length = 0;
  Q.usageViewJson(Q.loadRepos(Date.now()), { now: Date.now() });
  const usageControl = sessionsOf(listed).length;  // The install view's checkout: the clean clone (<DESK_HOME>/src), its origin/main one commit past the
  // installed one, so the view asks git for both origin/main's head and the commits between them. The
  // release check is the test's own command, so no gh runs.
  const clone = join(env.DESK_HOME, 'src');
  mkdirSync(clone, { recursive: true });
  const g = (...a) => real.spawnSync('git', ['-C', clone, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).stdout.trim();
  g('init', '-q');
  g('commit', '-q', '--allow-empty', '-m', 'one');
  const installedSha = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'two');
  const mainSha = g('rev-parse', 'HEAD');
  g('update-ref', 'refs/remotes/origin/main', mainSha);
  writeFileSync(join(env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: installedSha, dirty: false, at: new Date().toISOString() }));
  process.env.DESK_RELEASE_CHECK_CMD = 'echo success #';
  spawned.length = 0;
  const VIEW_PORT = await freePort();
  const viewServer = makeServer({ p: VIEW_PORT, log: () => {}, events: { tickMs: 60_000 } });
  await new Promise((r) => viewServer.listen(VIEW_PORT, '127.0.0.1', r));
  const viewOrigin = `http://127.0.0.1:${VIEW_PORT}`;
  const signed = await callPort(VIEW_PORT, 'POST', '/api/auth/exchange', { headers: { Origin: viewOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
  const heads = { Cookie: String(signed.headers['set-cookie'] ?? '').split(';')[0], 'X-Desk-Load': JSON.parse(signed.text).loadToken };
  spawned.length = 0;
  const [repos, queue, none, ticket, queued, noTicket, install] = await Promise.all(['/api/repos', '/api/repos/acme__widgets', '/api/repos/acme__nobody',
    '/api/repos/acme__widgets/tickets/WID-1', '/api/repos/acme__widgets/tickets/WID-3', '/api/repos/acme__widgets/tickets/WID-99', '/api/settings/install']
    .map((p) => callPort(VIEW_PORT, 'GET', p, { headers: heads })));
  // Empty this thread's folder memo too, so a subscriptions read moved back onto it would list here.
  touchLogDirs();
  listed.length = 0;
  const subscriptions = await callPort(VIEW_PORT, 'GET', '/api/settings/subscriptions', { headers: heads });
  const walked = sessionsOf(listed);
  const mine = [...spawned];
  for (const [name, fn] of Object.entries(real)) cp[name] = fn;
  fs.readdirSync = realReaddir;
  syncBuiltinESMExports();
  viewServer.feed.stop();
  viewServer.close();
  delete process.env.DESK_RELEASE_CHECK_CMD;
  t('control: home built on this thread spawns synchronously here', control > 0, true);
  const inst = JSON.parse(install.text);
  t('the install view read origin/main\'s head and the commits since the installed one from git', [inst.main?.commit === mainSha, inst.main?.ahead], [true, 1]);
  t('AC3 the Repos screen, a Queue, an unknown Queue, ticket pages and the install view are served with no synchronous spawn on the server\'s thread', mine, []);
  t('AC3 a ticket\'s page comes back from the worker thread whole, and a ticket no batch holds is a 404',
    [ticket.status, JSON.parse(ticket.text).key, queued.status, JSON.parse(queued.text).key, noTicket.status, install.status], [200, 'WID-1', 200, 'WID-3', 404, 200]);
  const page = JSON.parse(queue.text);
  t('AC3 the Repos screen\'s home and the Queue\'s page and controls come back from the worker thread whole',
    [repos.status, JSON.parse(repos.text).repos?.map((r) => r.slug).sort(), queue.status, Array.isArray(page.rows), page.controls && Object.keys(page.controls).sort(), none.status],
    [200, ['acme__gadgets', 'acme__widgets'], 200, true, ['cap', 'running', 'workers'], 404]);
  t('control: the usage view built on this thread lists a Codex login\'s sessions or a batch\'s logs here', usageControl > 0, true);
  const subs = JSON.parse(subscriptions.text);
  t('AC3 Settings\' subscriptions are read from the worker thread whole, listing no sessions or logs folder on the server\'s thread',
    [subscriptions.status, subs.error, Array.isArray(subs.rows) && subs.rows.length > 0, walked], [200, undefined, true, []]);
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
