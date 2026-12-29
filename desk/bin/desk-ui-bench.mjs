// desk-ui bench: replays Desk's journeys against the running server, over HTTP, as the request sequence
// each journey's screens make, and prints for each the time from the action to first content (the first
// byte of its first answer) and to complete content (the end of its last), the median of `--runs`.
//   node desk-ui.mjs bench [--runs <n>] [--no-restart] [--results <file>]
// Signed in once with the token file's token, as Desk.app is. Each journey's requests, in order:
//   cold launch            fresh connections: /, the app's scripts and styles, /api/setup, /api/snapshot,
//                          /api/meta, and /api/events up to its first snapshot frame
//   return                 the window back in front: /api/setup, /api/snapshot, /api/meta, the stream's snapshot
//   tray                   /?view=tray, /api/snapshot, /api/inbox
//   notification to item   the Inbox read a notification's click opens on its item (notify-sender.mjs
//                          routeOf), with that item in it
//   Inbox loop             /api/inbox?settle=0, then each of up to three items' ticket page and the Inbox again
//   Repos to Queue to Ticket and its tabs
//                          /api/repos, /api/levers/ops, the Queue, the ticket, its pr, jira and cost tabs
//   Costs                  /api/costs?days=7, /api/costs/callers?days=7
//   back and forward       the Queue, then the ticket again
//   server restart         launchctl kickstart -k of the launchd job, then signing in again and the
//                          window's reads: timed from the restart (skipped with --no-restart, or when
//                          launchd does not run the server)
// The ticket is the first one in the first queue that lists any; the notification's item is the first
// needs-you item that names a ticket, and the Inbox loop opens only those. A journey with nothing to open is skipped, and says so.
// Meanwhile the server's resident memory is sampled every SAMPLE_MS, with the most needs-you.mjs
// children it had running at once. The end figure is read before the restart, which starts a new process.
// The result is saved to --results (default ~/.desk-autopilot/ui/bench.json) after it is compared with
// the one saved there before, so each run prints its change per journey.
import { request, Agent } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as E from './desk-env.mjs';
import { agentLoaded, launchctl } from './run-by.mjs';
import { MEMORY_BUDGET, mb, parseServerTiming } from './desk-ui-timing.mjs';
import { execOut } from './desk-ui-ticket.mjs';
import { parsePs, psArgs } from './ps-rows.mjs';
import { quantile } from './quantile.mjs';

const HOST = '127.0.0.1';
const SAMPLE_MS = 250;
const REQUEST_MS = 120 * 1000;
const RESTART_MS = 60 * 1000;
const INBOX_ITEMS = 3;

export const JOURNEYS = ['cold launch', 'return', 'tray', 'notification to item', 'Inbox loop', 'Repos to Queue to Ticket and its tabs', 'Costs', 'back and forward', 'server restart'];

const now = () => Number(process.hrtime.bigint()) / 1e6;
const median = (xs) => quantile(xs, 0.5);
const enc = encodeURIComponent;

// One request: { status, headers, body, first, end } with `first` and `end` on the monotonic clock in ms.
// A stream is read until its first snapshot frame, then let go.
function fetchOne(port, path, { method = 'GET', headers = {}, body = null, agent, stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: HOST, port, path, method, headers, agent, timeout: REQUEST_MS }, (res) => {
      const first = now();
      const chunks = [];
      let text = '';
      res.on('data', (c) => {
        chunks.push(c);
        if (!stream) return;
        text += c.toString('utf8');
        const at = text.indexOf('event: snapshot\n');
        if (at >= 0 && text.indexOf('\n\n', at) >= 0) {
          const end = now();
          res.destroy();
          resolve({ status: res.statusCode, headers: res.headers, body: '', first, end });
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), first, end: now() }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`${path} took over ${REQUEST_MS / 1000} s`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// A signed-in client of the server on `port`: { get(path, { stream, agent }), json(path), fresh() }.
export async function signIn(port, token) {
  const origin = `http://${HOST}:${port}`;
  const r = await fetchOne(port, '/api/auth/exchange', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (r.status !== 200) throw new Error(`signing in answered ${r.status}`);
  const cookie = String(r.headers['set-cookie'] ?? '').split(';')[0];
  const load = JSON.parse(r.body).loadToken;
  let agent = new Agent({ keepAlive: true, maxSockets: 6 });
  const headers = (stream) => ({ Cookie: cookie, 'X-Desk-Load': load, ...(stream ? { Origin: origin } : {}) });
  const get = (path, { stream = false } = {}) => fetchOne(port, path, { headers: headers(stream), agent, stream });
  return {
    get,
    boot: r.headers['x-desk-boot'] ?? null, // names this run of the server
    async json(path) { const x = await get(path); return x.status === 200 ? JSON.parse(x.body) : null; },
    // New connections, as a window that has just opened has none.
    fresh() { agent.destroy(); agent = new Agent({ keepAlive: true, maxSockets: 6 }); },
    close() { agent.destroy(); },
  };
}

// What the journeys open: { slug, key, note }, where note says why there is none.
export async function targets(client) {
  const snap = await client.json('/api/snapshot');
  const repos = snap?.repos ?? [];
  const ticket = repos.map((r) => ({ slug: r.slug, key: (snap.tickets?.[r.slug] ?? [])[0]?.key })).find((t) => t.slug && t.key) ?? null;
  const inbox = await client.json('/api/inbox?settle=0');
  const slugOf = (name) => repos.find((r) => r.name === name || r.slug === name)?.slug;
  // Only an item with a ticket opens a ticket page: a repo-level one (`templates`, a red base) has
  // `ticket: null`, and its key names no ticket.
  const items = (inbox?.items ?? []).map((i) => ({ slug: slugOf(i.repo), key: i.ticket })).filter((i) => i.slug && i.key && E.SAFE_ID.test(i.key));
  return { ticket, items, notified: items[0] ?? null };
}

const ticketPath = (t, tab = '') => `/api/repos/${enc(t.slug)}/tickets/${enc(t.key)}${tab}`;
// The scripts and styles the page names, as the window loads them.
const assetsOf = (html) => [...new Set([...String(html).matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];

// What a window reads once it is signed in (connection.jsx look, then its stream).
const WINDOW = ['/api/setup', '/api/snapshot', '/api/meta', { path: '/api/events', stream: true }];

// Each journey as the steps it takes: a list of paths, or a function of the client that runs its own
// (for the steps that depend on an answer). A step `{ path, stream: true }` reads the change stream.
function plans(t) {
  return {
    'cold launch': { fresh: true, steps: async (step) => { const page = await step('/'); for (const a of assetsOf(page.body)) await step(a); for (const s of WINDOW) await step(s); } },
    return: { steps: WINDOW },
    tray: { steps: ['/?view=tray', '/api/snapshot', '/api/inbox'] },
    'notification to item': t.notified
      ? { steps: async (step) => {
        const r = await step('/api/inbox?settle=0');
        let items = [];
        try { items = JSON.parse(r.body).items ?? []; } catch { /* not JSON: the check below fails */ }
        if (!items.some((i) => i.ticket === t.notified.key)) throw new Error(`${t.notified.key} was not in the Inbox`);
      } }
      : { skip: 'no needs-you item to be notified of' },
    'Inbox loop': { steps: ['/api/inbox?settle=0', ...t.items.slice(0, INBOX_ITEMS).flatMap((i) => [ticketPath(i), '/api/inbox?settle=0'])] },
    'Repos to Queue to Ticket and its tabs': t.ticket
      ? { steps: ['/api/repos', '/api/levers/ops', `/api/repos/${enc(t.ticket.slug)}`, ticketPath(t.ticket), ticketPath(t.ticket, '/pr'), ticketPath(t.ticket, '/jira'), ticketPath(t.ticket, '/cost')] }
      : { skip: 'no ticket in any queue' },
    Costs: { steps: ['/api/costs?days=7', '/api/costs/callers?days=7'] },
    'back and forward': t.ticket ? { steps: [`/api/repos/${enc(t.ticket.slug)}`, ticketPath(t.ticket)] } : { skip: 'no ticket in any queue' },
  };
}

// One run of a journey: { first, complete, server, notes } in ms from its start, or { error }. A read the
// screen draws a refusal for (Levers with no build yet answers 503) is timed and noted; signed out, or a
// stream that does not open, is an error.
async function runOnce(client, plan, start = now()) {
  let first = null, last = start, server = 0;
  const notes = [];
  const step = async (s) => {
    const { path, stream = false } = typeof s === 'string' ? { path: s } : s;
    const r = await client.get(path, { stream });
    if (r.status === 401 || (stream && r.status !== 200)) throw new Error(`${path} answered ${r.status}`);
    if (r.status !== 200) notes.push(`${path.split('?')[0]} answered ${r.status}`);
    first ??= r.first;
    last = r.end;
    server += parseServerTiming(r.headers['server-timing'])?.ms ?? 0;
    return r;
  };
  try {
    if (typeof plan.steps === 'function') await plan.steps(step);
    else for (const s of plan.steps) await step(s);
  } catch (e) { return { error: e.message }; }
  return { first: first - start, complete: last - start, server, notes };
}

// The server's resident memory and needs-you children, sampled until stop():
// { start, peak, end, children } with sizes in bytes. `ps()` lists [{ pid, ppid, rss (KiB), command }].
export function memorySampler(pidOf, { ps = psList, every = SAMPLE_MS } = {}) {
  const seen = { start: null, peak: 0, end: null, children: 0 };
  let stopped = false, timer = null, pid = null;
  const sample = async () => {
    const list = await ps();
    // Looked up again once the process it knew has gone, as after the restart.
    if (!pid || !list.some((p) => p.pid === pid)) pid = await pidOf();
    if (!pid) return;
    const me = list.find((p) => p.pid === pid);
    if (me) {
      const rss = me.rss * 1024;
      seen.start ??= rss;
      seen.peak = Math.max(seen.peak, rss);
      seen.last = rss;
    }
    seen.children = Math.max(seen.children, list.filter((p) => p.ppid === pid && /needs-you\.mjs/.test(p.command)).length);
  };
  const loop = async () => { if (stopped) return; try { await sample(); } catch { /* a sample that fails is skipped */ } if (!stopped) { timer = setTimeout(loop, every); timer.unref?.(); } };
  return {
    start: loop,
    sample,
    // The end figure, read now: later samples still count to the peak and children.
    mark() { seen.end = seen.last ?? null; },
    async stop() { stopped = true; clearTimeout(timer); if (seen.end == null) seen.end = seen.last ?? null; const { last, ...out } = seen; return out; },
  };
}

// ps-rows.mjs's columns and parser, run asynchronously: a blocking ps would stall the requests being timed.
const PS_COLUMNS = 'pid=,ppid=,rss=,command=';
async function psList() {
  const r = await execOut('ps', psArgs(PS_COLUMNS), { maxBuffer: 64 << 20 });
  return parsePs(r.stdout, PS_COLUMNS);
}
// The pid listening on `port`, or null.
export const listener = async (port) => Number((await execOut('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], {})).stdout.trim().split('\n')[0]) || null;

// The server restart: restart it, sign in again once a new run of it answers (the old one may still
// answer while it stops), and run the window's reads, timed from the restart. -> { result, client }.
async function restartJourney(port, token, restart, was) {
  const start = now();
  await restart();
  let client = null;
  for (let waited = 0; !client; waited = now() - start) {
    if (waited > RESTART_MS) return { result: { error: `the server did not answer within ${RESTART_MS / 1000} s of the restart` }, client: null };
    try {
      client = await signIn(port, token);
      if (client.boot === was) { client.close(); client = null; }
    } catch { client = null; }
    if (!client) await new Promise((r) => setTimeout(r, 25));
  }
  const result = await runOnce(client, { steps: WINDOW }, start);
  return { result, client };
}

const ms = (x) => (x == null ? '' : `${Math.round(x)} ms`);
// A rounded change with its sign: one that rounds to zero is +0, whichever way it went.
const signed = (n) => `${n >= 0 ? '+' : ''}${n}`;
const pct = (was, is) => (was > 0 ? ` (${is >= was ? '+' : ''}${Math.round(((is - was) / was) * 100)}%)` : '');
const change = (was, is) => {
  if (was == null || is == null) return '';
  const by = Math.round(is - was);
  return `${signed(by)} ms${by === 0 ? pct(was, was) : pct(was, is)}`;
};
const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);

// The report: one line per journey, then memory. `before` is the result saved earlier, or null.
export function report(result, before) {
  const lines = [];
  const W = Math.max(...Object.keys(result.journeys).map((j) => j.length), 7) + 2;
  lines.push(`desk-ui bench · ${result.at} · median of ${result.runs} run${result.runs === 1 ? '' : 's'}${before ? ` · change against ${before.at}` : ''}`);
  lines.push(`${pad('journey', W)}${padL('first content', 15)}${padL('complete', 12)}${padL('server', 10)}${before ? '   change: first content · complete' : ''}`);
  for (const [name, j] of Object.entries(result.journeys)) {
    if (j.skip || j.error) { lines.push(`${pad(name, W)}${j.skip ? `skipped: ${j.skip}` : `failed: ${j.error}`}`); continue; }
    const was = before?.journeys?.[name];
    const delta = was && was.first != null ? `   ${change(was.first, j.first)} · ${change(was.complete, j.complete)}` : before ? '   no earlier figure' : '';
    lines.push(`${pad(name, W)}${padL(ms(j.first), 15)}${padL(ms(j.complete), 12)}${padL(ms(j.server), 10)}${delta}`);
    for (const n of j.notes ?? []) lines.push(`${pad('', W)}  ${n}`);
  }
  const m = result.memory;
  const size = (b) => (b == null ? 'unread' : `${mb(b)} MB`);
  const memDelta = (k) => (before?.memory?.[k] != null && m[k] != null ? ` (${signed(mb(m[k] - before.memory[k]))} MB)` : '');
  lines.push(`server memory: start ${size(m.start)}${memDelta('start')} · peak ${size(m.peak || null)}${memDelta('peak')} · end ${size(m.end)}${memDelta('end')} · budget ${mb(MEMORY_BUDGET)} MB`);
  lines.push(`needs-you children at once: at most ${result.needs_you_max}`);
  return lines.join('\n');
}

// A journey's figures from its runs: the median of each, and every note any run made.
const figures = (got) => ({ first: median(got.map((g) => g.first)), complete: median(got.map((g) => g.complete)), server: median(got.map((g) => g.server)),
  ...(got.some((g) => g.notes.length) ? { notes: [...new Set(got.flatMap((g) => g.notes))] } : {}) });

const readResult = (file) => { try { const r = JSON.parse(readFileSync(file, 'utf8')); return r?.journeys ? r : null; } catch { return null; } };

// The bench itself. `token()` reads the token file; `restart()`, `pidOf()` and `ps()` stand in for
// launchctl, lsof and ps in the tests. -> the exit code.
export async function main(argv, { port, token, label, domain, restart = null, pidOf = null, ps = psList, out = (s) => console.log(s), every = SAMPLE_MS } = {}) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const runs = Number(arg('--runs') ?? 3);
  if (!Number.isInteger(runs) || runs < 1 || runs > 50) { console.error('desk-ui bench: --runs takes a whole number from 1 to 50.'); return 2; }
  const file = arg('--results') ?? join(E.HOME, '.desk-autopilot', 'ui', 'bench.json');
  const tok = token();
  if (!tok) { console.error('desk-ui bench: no token file; run install.sh first.'); return 1; }
  const restarting = !argv.includes('--no-restart') && (restart ?? (agentLoaded(label) ? () => { launchctl('kickstart', '-k', `${domain()}/${label}`); } : null));

  let client;
  try { client = await signIn(port, tok); } catch (e) { console.error(`desk-ui bench: the server on ${HOST}:${port} did not sign in (${e.message}). Is it running?`); return 1; }
  const sampler = memorySampler(pidOf ?? (() => listener(port)), { ps, every });
  await sampler.sample();
  sampler.start();

  const t = await targets(client);
  const all = plans(t);
  const journeys = {};
  for (const name of JOURNEYS.filter((j) => j !== 'server restart')) {
    const plan = all[name];
    if (plan.skip) { journeys[name] = { skip: plan.skip }; continue; }
    const got = [];
    for (let i = 0; i < runs; i++) {
      if (plan.fresh) client.fresh();
      const r = await runOnce(client, plan);
      if (r.error) { got.length = 0; journeys[name] = { error: r.error }; break; }
      got.push(r);
    }
    if (got.length) journeys[name] = figures(got);
  }
  sampler.mark();
  if (!restarting) journeys['server restart'] = { skip: argv.includes('--no-restart') ? '--no-restart' : 'launchd does not run the server here' };
  else {
    client.close();
    const r = await restartJourney(port, tok, restarting, client.boot);
    client = r.client;
    journeys['server restart'] = r.result.error ? { error: r.result.error } : figures([r.result]);
  }
  client?.close();
  const memory = await sampler.stop();

  const result = { v: 1, at: new Date().toISOString(), port, runs, journeys, memory: { start: memory.start, peak: memory.peak, end: memory.end }, needs_you_max: memory.children };
  const before = readResult(file);
  out(report(result, before));
  try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`); out(`saved to ${file.replace(E.HOME, '~')}`); }
  catch (e) { console.error(`desk-ui bench: could not save the result to ${file}: ${e.message}`); }
  return Object.values(journeys).some((j) => j.error) ? 1 : 0;
}
