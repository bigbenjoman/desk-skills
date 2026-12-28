// desk-ui's change stream, GET /api/events: server-sent events carrying each change to desk's state.
// A watcher on desk's state folders rebuilds the read model (desk-q's home and repo views) at most
// once per DEBOUNCE_MS, diffs it by repo slug and ticket key against the last one, and sends each
// difference to every open window as its own event, numbered by the revision it makes:
//   snapshot  { at, rev, ...desk-q's home view but its inputs, tickets: { <slug>: [row] } }  first, and after a gap
//   home      { needs_you, machine, no_batch, usage, levers, health, decisions, subscriptions }  the machine-wide figures;
//             health { failing, total } and decisions { count, since } are the sidebar's badges (health is
//             desk-q's { failing: [id] } where the badges' read fails)
// `subscriptions` is desk-q-model's subscriptionsJson, the Usage & costs screen's figures, without another
// owner's (subscription-owners.mjs ownOnly). A usage
// probe writes only a quiet .log, which the watcher leaves out, so the server's probe loop
// (desk-ui-probes.mjs) calls the feed's changed() after each round.
//   repo      { slug, summary }      one repo's home-view row; summary null once the repo has gone
//   tickets   { slug, upsert: [row], remove: [key] }                            the rows that moved
//   models.changed { v, rev, scope, sources } another revision of the Models snapshot is in force, or one of its
//             sources was read or refused: the revision's number, its owner and what moves with the sources (models-owner.mjs
//             sourcesOf), `rev` null with none in force and `scope` null where no owner can be told. The snapshot holds the same as `models`, so a window that missed the event compares the two and reads Models again
//   ping      { at }                 after PING_MS with nothing else sent; carries no revision
//   inbox     { at, count, needs_you }   announced by the server (desk-ui.mjs) each time it holds a new
//             Inbox list: when it was read, how many items it shows, and the needs-you count it was read at
// Worker logs (logs/, any *.log), the read-only clones (ref/) and the server's own folder (ui/) are
// not watched: workers write them all the time and they change no count. A clock tick every TICK_MS
// rebuilds when a batch's heartbeat has aged past LIVE_MS (or come back) with no file written.
// The last RING events are kept, so a window that reconnects with Last-Event-ID (or ?since=) gets only
// those after it; a revision the ring no longer covers gets a snapshot first.
import {
  lastBeat,
  liveBeat,
} from './borrow.mjs';
import { newBuild } from './build-memo.mjs';
import * as E from './desk-env.mjs';
import { scratch } from './desk-q-stamp.mjs';
import { offThread } from './desk-ui-offthread.mjs';
import { cached } from './desk-ui-timing.mjs';
import { othersHere, revisionOf, sessionOwner, sourcesOf } from './models-owner.mjs';
import { watchTree } from './watch-tree.mjs';
import {
  join,
  sep,
} from 'node:path';

const DEBOUNCE_MS = 250;
const TICK_MS = 5000;
const PING_MS = 15_000;
const RING = 500;
// A window that stops reading is dropped once this much is waiting for it.
const MAX_BACKLOG = 8 * 1024 * 1024;

// The folders whose writes can change the read model: each batch's state, its queue and each repo's config.
const stateRoots = () => [join(E.HOME, '.desk-autopilot'), join(E.deskHome(), 'repos'), join(E.deskConfigRoot(), 'repos')];

// Whether a write at `file` (relative to the watched root) can change the read model: not the server's
// own folder (ui/), nor anything quietStateName leaves out of desk-q's state stamp. Paths run
// <slug>/[batches/<batch>/]<entry>: only an entry is read as quiet, never a repo slug or a batch name,
// since a slug may end in .log and a batch may be named logs or ref.
export function counts(file) {
  if (file == null) return true; // the platform did not say which file: assume it counts
  const segs = String(file).split(/[\\/]/).filter(Boolean);
  const at = segs[1] === 'batches' ? 3 : 1; // where the entry sits
  const last = segs.length - 1;
  if (segs[0] === 'ui') return false;
  if (segs[0] === 'machine' && (segs[1] === 'gh-calls' || /^(git-answers|seen-[a-z-]+)\.json(\.|$)/.test(segs[1] ?? ''))) return false;
  // A repo's test scratch: a test run's own folder, jest's transform cache and node's compile cache.
  if (segs[1] === 'cache' && ['runs', 'jest', 'node-compile-cache'].includes(segs[2])) return false;
  if (last > at && (segs[at] === 'logs' || segs[at] === 'ref')) return false;
  if (last >= at && segs.slice(at).some(scratch)) return false;
  return !(last >= at && E.quietStateName(segs[last]));
}
// desk-q-stamp.mjs `scratch`, files desk writes many times a second that no view reads: counted, they
// kept the model dirty with every worker running, so the feed rebuilt back to back.

// The read model: desk-q's home view for every repo with a batch, each repo's ticket rows as its
// repo view lists them (their figures and stage, not the screen's line, which carries ages that move
// with the clock), and each batch's heartbeat liveness, which the clock tick checks.
// It is built in a worker thread (buildModel), since loadRepos reads synchronously throughout and would
// otherwise hold every request behind it; `checkin.of` is made here, as no function crosses back.
// `memory` is the server's memory warning (desk-ui-timing.mjs memoryWatch over()), which the Health badge counts.
let modelThread = null;
const inModelThread = (what, ...args) => (modelThread ??= offThread(import.meta.url, 'modelWork', { label: 'feed' }))(what, ...args);
export async function readModel(now, { memory = null } = {}) {
  const { slugs, checkinId, ...m } = await inModelThread('model', now, memory);
  const H = await import('./desk-ui-health.mjs');
  return { ...m, checkin: { id: checkinId, of: (at) => H.latestCheckin(slugs, at)?.id ?? null } };
}
// The usage probes due (desk-ui-probes.mjs probesDueNow), read in the model's thread, between its builds: both
// load every repo, and a thread of its own would hold a second copy of all of them.
export const probesDue = (now) => inModelThread('probes', now);
// What the model's thread runs.
export const modelWork = async (what, ...args) => (what === 'probes' ? (await import('./desk-ui-probes.mjs')).probesDueNow(...args) : buildModel(...args));
// readModel's build, run in its worker: the model with the repos' slugs and the check-in id in place of
// `checkin`. It is read as one build (build-memo.mjs newBuild), as desk-q reads a view: each git, ps or
// claude question is asked once however many repos, tickets and steps ask it, where unmemoised every
// follow step's gate asked git for the same refs again (hundreds of blocking spawns a rebuild).
export async function buildModel(now, memory = null) {
  const Q = await import('./desk-q-model.mjs');
  const H = await import('./desk-ui-health.mjs');
  // The session registry is read first, every login at once and without blocking, so the build answers
  // it from that read (codex-worker.mjs readWorkersFresh). One that fails leaves the build to read it,
  // and to say why it could not where it reads it.
  try { await (await import('./codex-worker.mjs')).readWorkersFresh(); } catch { /* read in the build */ }
  // Loaded only where another owner has a Models snapshot here, as it brings the whole store with it.
  const alone = () => othersHere()?.length === 0;
  if (alone()) {
    const model = newBuild(() => readAll(Q, H, now, memory, null));
    if (alone()) return model; // else one arrived while it was built, so it is built again, judged
  }
  const Owners = await import('./subscription-owners.mjs');
  return newBuild(() => readAll(Q, H, now, memory, Owners));
}
function readAll(Q, H, now, memory, Owners) {
  E.forgetReads(); // the server outlives edits to the machine profile and configs
  // Whose each login is is read on both sides of the build, which can take seconds (ownersOverTime).
  let owners = null;
  try { owners = Owners?.ownersOverTime(); } catch { /* read again below, where a failure blanks the figures */ }
  const repos = Q.loadRepos(now);
  const { lines, generated_at, ...body } = Q.homeJson(repos, { all: true, now });
  // An unreadable subscriptions file blanks only the Usage & costs figures, never every screen.
  // With another owner here, it blanks the usage lines and the fallback's subscriptions too, as whose they are
  // cannot be told.
  try {
    const subs = Q.subscriptionsJson(repos, { now });
    if (Owners && !owners) throw new Error('whose each subscription is could not be read');
    owners?.again();
    body.subscriptions = owners ? Owners.ownOnly(subs, owners) : subs;
    if (owners) {
      body.usage = Owners.ownUsage(body.usage, subs.claude.find((s) => s.is_default), owners);
      body.fallback_chain = Owners.ownChain(body.fallback_chain, owners);
    }
  } catch (e) {
    body.subscriptions = { error: e.message };
    if (Owners) {
      body.usage = Owners.ownUsage(body.usage, null, null);
      body.fallback_chain = Owners.ownChain(body.fallback_chain, null);
    }
  }
  // The time of a reading left out goes with it.
  if (Owners) body.inputs = { ...body.inputs, usage: Q.inputAge(body.usage?.reading?.at, now) };
  const tickets = {};
  for (const s of body.repos ?? []) {
    const r = s.error ? null : Q.repoPlace(repos, s.id);
    if (!r) { tickets[s.slug] = []; continue; }
    const stage = new Map([...(r.rows ?? []), ...(r.prs ?? [])].map((x) => [x.t.key, x.t.stage ?? null]));
    tickets[s.slug] = Q.repoJson(repos, r, { now }).tickets.map(({ line, ...row }) => ({ ...row, stage: stage.get(row.key) ?? null }));
  }
  // `slug` is the repo whose panes a change in this batch's liveness invalidates (clockMoved).
  const batches = repos.filter((r) => r.queuePath).map((r) => ({ slug: r.slug ?? null, stateDir: r.stateDir, queuePath: r.queuePath, live: !!r.live }));
  // The sidebar's Health and Decisions badges (desk-ui-health.mjs). A read that fails leaves them out,
  // never the model.
  try { Object.assign(body, H.badges(repos, { now, memory })); } catch (e) { console.error(`desk-ui: events: badges: ${e.message}`); }
  const { owner } = sessionOwner();
  body.models = { v: 1, rev: owner && revisionOf(owner), scope: owner, sources: owner && sourcesOf(owner) };
  const slugs = repos.map((r) => r.slug).filter(Boolean);
  // `wire` is the listing itself, which desk-q reads (GET /api/model); no event or snapshot carries it.
  return { at: now, body, tickets, batches, slugs, checkinId: H.latestCheckin(slugs, now)?.id ?? null, wire: Q.modelWire(repos, now) };
}

// loadRepos's listing for desk-ui's screens and writes (desk-ui.mjs loadAll): { Q, all }, `all` read in a
// worker thread (loadWire) and brought back as desk-q reads desk-ui's (modelWire, then modelRepos), so
// no screen's load holds the server's other requests. A view built from the listing is built there too,
// as its needs count asks git (needs-you's follow gates) and its slots ask ps (never-started.mjs, the
// pass lock's holder): with `health` (healthJson's options: { now, memory, restart }), `health`,
// /api/health's answer; with `home`
// (a time), `home`, the Repos screen's rows and the machine's room (homeView); with `queue`
// ({ id, at }), `queue`, that Queue's page and controls (queueView); with `ticket` ({ slug, key, at }),
// `ticket`, that ticket's page (ticketView), whose wait and forecast ask ps as a Queue's slots do; with
// `usage` (a time), `usage`, every Claude and Codex login as the Usage view lists them (usageLogins),
// whose readings walk every Codex rollout log and each batch's logs. `read` makes the read in place of
// the worker thread: a preload's low-priority child (desk-ui-preload.mjs).
let loadThread = null;
export async function loadOffThread(now = Date.now(), { health = null, home = null, queue = null, ticket = null, usage = null } = {}, read = (loadThread ??= offThread(import.meta.url, 'loadWire'))) {
  const got = await read(now, health, { home, queue, ticket, usage });
  const Q = await import('./desk-q-model.mjs');
  E.forgetReads(); // what the caller reads next itself (a config, the machine profile) is read again too
  return { Q, all: Q.modelRepos(got.wire) ?? [], health: got.health, home: got.home ?? null, queue: got.queue ?? null, ticket: got.ticket ?? null,
    usage: got.usage ?? null };
}
// loadOffThread's read, run in its worker: { wire, health, home, queue, ticket, usage }, each view null unless asked for.
// With `pages` ({ slug, keys, at }), only { pages }: the page of each of `keys` repo `slug` holds, by key
// (desk-ui-preload.mjs pages), with no listing to carry back.
export async function loadWire(now, health, { home = null, queue = null, ticket = null, usage = null, pages = null } = {}) {
  const Q = await import('./desk-q-model.mjs');
  const H = health == null ? null : await import('./desk-ui-health.mjs');
  const B = ticket == null && pages == null ? null : await import('./batches.mjs');
  return newBuild(() => {
    E.forgetReads();
    const repos = Q.loadRepos(now);
    if (pages) return { pages: Object.fromEntries(pages.keys.map((key) => [key, ticketView(Q, B, repos, { slug: pages.slug, key, at: pages.at }).page]).filter(([, page]) => page)) };
    return { wire: Q.modelWire(repos, now), health: H ? H.healthJson(repos, health) : null,
      home: home == null ? null : homeView(Q, repos, home), queue: queue == null ? null : queueView(Q, repos, queue.id, queue.at),
      ticket: ticket ? ticketView(Q, B, repos, ticket) : null, usage: usage == null ? null : usageLogins(Q, repos, usage) };
  });
}
// Every Claude and Codex login at `now` as desk-q's Usage view lists them (desk-q-json.mjs usageViewJson's
// `logins`), as plain data: { logins }.
export function usageLogins(Q, repos, now) {
  return JSON.parse(JSON.stringify({ logins: Q.usageViewJson(repos, { now }).logins }));
}
// Ticket `key`'s page (desk-q-json.mjs ticketPageJson) in the one batch of repo `slug` holding it, as
// plain data: { page }, page null where no batch or more than one holds it (desk-ui.mjs holding says
// which, from the listing).
export function ticketView(Q, B, repos, { slug, key, at }) {
  const held = B.holdersOf(repos.filter((r) => r.slug === slug).map((b) => ({ b, q: b.q ?? {} })), key);
  const page = held.length === 1 ? Q.ticketPageJson(held[0], key, { now: at }) : null;
  return { page: page == null ? null : JSON.parse(JSON.stringify(page)) };
}
// The Repos screen's part of home with --all at `now`: { repos, no_batch, room }, as plain data.
export function homeView(Q, repos, now) {
  const h = Q.homeJson(repos, { all: true, now });
  return JSON.parse(JSON.stringify({ repos: h.repos, no_batch: h.no_batch, room: h.machine?.room ?? null }));
}
// A batch's worker controls on its Queue: { workers, cap, running }, or null for a repo with no batch.
// `page` is `place`'s Queue page where already built, so `own`'s is not built twice.
export function queueControls(Q, own, place, page, now) {
  if (!own?.q) return null;
  const w = (own === place ? page : Q.queuePageJson(own, { now })).figures?.workers;
  return w ? { workers: own.workers ?? 0, cap: own.cap, running: w.running } : null;
}
// The Queue of repo or batch `id` (the snapshot's repos[].id or a batches[].id) at `now`: { page,
// controls }, the controls the batch's own whose id it is, or { page: null } for an id no repo has.
export function queueView(Q, repos, id, now) {
  const r = Q.repoPlace(repos, id);
  if (!r) return { page: null, controls: null };
  const page = Q.queuePageJson(r, { now });
  return JSON.parse(JSON.stringify({ page, controls: queueControls(Q, repos.find((b) => b.id === id), r, page, now) }));
}
// The repos whose panes moved: [] for none, [null] for every repo, else each slug once. A batch with no
// slug, or a check-in passing (the Decisions badge's count, which every repo's answers carry), is every repo.
const reposOf = (batches, checkinMoved) => {
  if (checkinMoved || batches.some((b) => b.slug == null)) return [null];
  return [...new Set(batches.map((b) => b.slug))];
};
// Whether the clock alone has moved the model since it was read, with nothing written: the repos of each
// batch whose liveness moved, or a check-in passing, which starts the Decisions badge's count again (reposOf).
// A batch's liveness is its own repo's: one batch starting never recomputes another repo's panes.
export const livenessMoved = (model, now) => {
  const moved = (model.batches ?? []).filter((b) => liveBeat(lastBeat(b.stateDir, b.queuePath), now) !== b.live);
  const repos = reposOf(moved, !!model.checkin && model.checkin.of(now) !== model.checkin.id);
  return repos.length ? repos : false;
};
// The repos (reposOf) whose panes a rebuild moved by carrying liveness or a check-in the held model did
// not: the clock moved it, so no watched write invalidated them, whichever change scheduled the rebuild.
// Only the repo of a batch whose liveness moved: a heartbeat write under one repo's state can flip its
// batch live, and the other repos' panes stay held.
const livenessKey = (b) => `${b.stateDir}\0${b.queuePath}`;
export function clockMoved(prev, next) {
  if (!prev) return [];
  const was = new Map((prev.batches ?? []).map((b) => [livenessKey(b), b.live]));
  const moved = (next.batches ?? []).filter((b) => was.has(livenessKey(b)) && was.get(livenessKey(b)) !== b.live);
  return reposOf(moved, (prev.checkin?.id ?? null) !== (next.checkin?.id ?? null));
}
// What `stale` answered as the repos to invalidate: an array as livenessMoved gives, or any other truthy
// answer (a test's `stale`) as every repo.
const staleRepos = (answer) => (Array.isArray(answer) ? answer : answer ? [null] : []);

// A rebuild whose listing says what the held one says keeps the held one, `at` included, so a reader
// asking with that `at` (GET /api/model?at=) is told it is unchanged. Only while that `at` is under
// `keepMs` old: desk-q rereads what the listing does not carry (hold context, free memory) only when
// sent a whole one. The model's own `at` still moves.
const wireKey = (w) => { const { at, ...rest } = w; return JSON.stringify(rest); };
function keepWire(prev, next, keepMs) {
  if (!prev?.wire || !next?.wire) return;
  prev.wireKey ??= wireKey(prev.wire);
  const key = wireKey(next.wire);
  if (key === prev.wireKey && next.wire.at - prev.wire.at < keepMs) next.wire = prev.wire;
  next.wireKey = key;
}

// What a change compares: each figure, without the ones that move with the clock alone (a repo's ages,
// the Levers page's text and age) or with free memory (the machine's room). A new Levers build is a
// change (its time), so an open Levers page reads its new slices.
const summaryKey = (s) => { if (!s) return 'null'; const { last_pass, all_done_by, ...rest } = s; return JSON.stringify(rest); };
const homeOf = (body) => ({ needs_you: body.needs_you, machine: body.machine, no_batch: body.no_batch, usage: body.usage, levers: body.levers,
  health: body.health, decisions: body.decisions, subscriptions: body.subscriptions, fallback_chain: body.fallback_chain });
// The fallback chain without the pass's write time, which moves every pass whatever it decided.
const chainKey = (c) => (c ? { ...c, state: c.state && { ...c.state, updated_at: undefined } } : c);
const homeKey = (body) => JSON.stringify({ needs: body.needs_you, running: body.machine?.running, paused: body.machine?.paused, cap: body.machine?.cap, lockHeld: body.machine?.ready_held_test_lock, none: body.no_batch,
  usage: body.usage, levers: body.levers && { state: body.levers.state, fault: body.levers.fault, page: body.levers.page, figures: body.levers.figures, built: body.levers.built?.as_of },
  health: body.health, decisions: body.decisions, subscriptions: body.subscriptions, fallback_chain: chainKey(body.fallback_chain) });

// The events that take a window from `prev` to `next`.
function diff(prev, next) {
  const out = [];
  const before = new Map((prev.body.repos ?? []).map((s) => [s.slug, s]));
  const after = new Map((next.body.repos ?? []).map((s) => [s.slug, s]));
  for (const slug of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(slug), b = after.get(slug);
    if (summaryKey(a) !== summaryKey(b)) out.push({ event: 'repo', data: { slug, summary: b ?? null } });
    const was = new Map((prev.tickets[slug] ?? []).map((t) => [t.key, JSON.stringify(t)]));
    const now = next.tickets[slug] ?? [];
    const upsert = now.filter((t) => was.get(t.key) !== JSON.stringify(t));
    const keys = new Set(now.map((t) => t.key));
    const remove = [...was.keys()].filter((k) => !keys.has(k));
    if (upsert.length || remove.length) out.push({ event: 'tickets', data: { slug, upsert, remove } });
  }
  if (homeKey(prev.body) !== homeKey(next.body)) out.push({ event: 'home', data: homeOf(next.body) });
  if (JSON.stringify(prev.body.models) !== JSON.stringify(next.body.models)) out.push({ event: 'models.changed', data: next.body.models });
  return out;
}

const mono = () => performance.now();
// One server-sent event, and the head every Desk stream opens with (this feed, workers', a conversation's).
export const frame = (event, data, id = null) => `${id == null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
export function openStream(res, headers = {}) {
  res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'close' });
  res.flushHeaders?.();
}

// The feed one server holds. `build(now)` reads the model (readModel), `stale(model, now)` says the clock
// alone has changed it (livenessMoved), `now` is the clock both read, `onBuild(at)` hears when each
// rebuild starts (the tests count them), and `onModel(model)` each model once it is held.
// `onChange(repo)` hears, before the rebuild it schedules, each change: the repo slug a watched path
// starts with, or the repo of a batch whose liveness the clock moved on the tick or in a rebuild
// (livenessMoved, clockMoved), or null for one no path names (changed(), a check-in passing, a watcher
// error). `stale` answers the repos as livenessMoved does, or any truthy value for every repo. `watchState` is watchTree. Timers never hold the process open.
export function makeFeed({ build = readModel, stale = livenessMoved, now = Date.now, roots = stateRoots, watchState = watchTree, debounceMs = DEBOUNCE_MS,
  memory = () => null, tickMs = TICK_MS, pingMs = PING_MS, ring = RING, onBuild = () => {}, onModel = () => {}, onChange = () => {}, onError = (e) => console.error(`desk-ui: events: ${e.message}`) } = {}) {
  // `lastBuild` is on the monotonic clock, so a wall-clock jump never stretches the debounce.
  let model = null, rev = 0, dirty = false, timer = null, building = null, lastBuild = -Infinity, lastEnd = -Infinity, rebuilds = 0, ticker = null, started = false, stopped = false;
  const held = []; // the last `ring` events: { id, event, data }
  const clients = new Set();
  const watchers = new Map(); // root -> FSWatcher
  const waiting = []; // reads waiting on the rebuild a change scheduled

  // A ping once `pingMs` passes with nothing else sent.
  const arm = (c) => {
    clearTimeout(c.ping);
    c.ping = setTimeout(() => send(c, frame('ping', { at: new Date(now()).toISOString() })), pingMs);
    c.ping.unref?.();
  };
  const send = (c, text) => {
    if (c.res.writableLength > MAX_BACKLOG) { drop(c); c.res.destroy(); return; }
    c.res.write(text);
    arm(c);
  };
  const drop = (c) => { clearTimeout(c.ping); clients.delete(c); };
  function publish(event, data) {
    rev += 1;
    held.push({ id: rev, event, data });
    if (held.length > ring) held.shift();
    const text = frame(event, data, rev);
    for (const c of clients) send(c, text);
  }

  async function rebuild() {
    clearTimeout(timer); timer = null;
    dirty = false;
    lastBuild = mono();
    rebuilds += 1;
    onBuild(Date.now());
    try {
      const next = await build(now(), { memory: memory() });
      keepWire(model, next, (await import('./desk-q-model.mjs')).REREAD_MS);
      // Before its events go out, so a window that reads again on them is not served the held answer.
      // The tick sees this only on an idle feed; a rebuild a write in another repo scheduled sees it here.
      for (const repo of clockMoved(model, next)) onChange(repo);
      if (!model) rev += 1; // the first model is a revision of its own, which only a snapshot carries
      else for (const c of diff(model, next)) publish(c.event, c.data);
      model = next;
      onModel(next);
    } catch (e) { onError(e); }
    lastEnd = mono();
  }
  function run() {
    building = rebuild().finally(() => {
      building = null;
      for (const r of waiting.splice(0)) r();
      if (dirty) schedule();
    });
    return building;
  }
  // How long until DEBOUNCE_MS has passed since the last rebuild started, rounded up, and with `rest`, until
  // the feed has also rested as long since it ended as it took. The rest is for the rebuilds writes
  // schedule: the build runs in a worker thread (readModel), so it holds no request, but without the rest
  // one that takes longer than DEBOUNCE_MS while workers keep writing starts the next as it ends, and
  // keeps a core busy rebuilding back to back. A fresh read is somebody waiting, so it does not rest.
  const untilDebounced = (rest = true) => {
    const took = rest && lastEnd > lastBuild ? lastEnd - lastBuild : 0;
    return Math.max(0, Math.ceil(Math.max(lastBuild + debounceMs, lastEnd + took) - mono()));
  };
  // Resolves once DEBOUNCE_MS has passed since the last rebuild started (untilDebounced, without the
  // rest). A timer may fire a millisecond early, so the wait is checked again on waking.
  const debounced = async () => { for (let ms = untilDebounced(false); ms > 0; ms = untilDebounced(false)) await new Promise((r) => setTimeout(r, ms)); };
  // A rebuild once DEBOUNCE_MS has passed since the last one started, so a burst of writes costs one.
  function schedule() {
    dirty = true;
    if (timer || building || stopped) return;
    timer = setTimeout(() => { timer = null; if (untilDebounced() > 0) schedule(); else run(); }, untilDebounced());
    timer.unref?.();
  }

  function watchRoots() {
    for (const root of roots()) {
      if (watchers.has(root)) continue;
      try {
        const w = watchState(root, { wants: (folder) => counts(join(folder, 'x')) }, (_type, file) => { if (counts(file)) { onChange(file == null ? null : String(file).split(/[\\/]/)[0]); schedule(); } });
        w.on('error', () => { w.close(); watchers.delete(root); onChange(null); schedule(); });
        watchers.set(root, w);
      } catch { /* not there yet: the next tick tries again */ }
    }
  }
  // A failed read (a batch archived mid-read) waits for the next tick, never ends the server.
  function tick() {
    try {
      watchRoots();
      // The clock alone moved it, with no write for the watcher to report: onChange says which repos'
      // answers cannot be trusted (null for every repo), so the reads the new model prompts compute afresh.
      if (model && !timer && !building) {
        const repos = staleRepos(stale(model, now()));
        for (const repo of repos) onChange(repo);
        if (repos.length) schedule();
      }
    } catch (e) { onError(e); }
  }
  function start() {
    if (started || stopped) return;
    started = true;
    watchRoots();
    ticker = setInterval(tick, tickMs);
    ticker.unref?.();
  }

  // The model as it stands, built first when there is none or a change is waiting. `fresh` also
  // rebuilds an unchanged one, for a read of what the watcher does not see (the machine profile): once
  // DEBOUNCE_MS has passed since the last rebuild started, unless one started since it was asked for.
  // With `within` (ms) and a model already read, the wait is capped: past it the model as it stands is
  // answered, and the rebuild carries on, its changes reaching open windows as events. Read the answer
  // through snapshot() with no model, so the model and revision it carries are read together.
  async function current({ fresh = false, within = null } = {}) {
    start();
    const asked = rebuilds; // a rebuild started after this read was asked for is fresh enough
    // Whether the answer is the model already built, waiting on no rebuild (desk-ui-timing.mjs cached):
    // one the cap answers while a rebuild carries on is.
    let built = true;
    const read = (async () => {
      if (fresh && model) await debounced();
      if (building) { built = false; await building; }
      if (!model || (fresh && rebuilds === asked)) { built = false; await run(); }
      else if (dirty && !stopped) { built = false; await new Promise((r) => waiting.push(r)); }
      return { m: model, late: false };
    })();
    let cap = null;
    const late = within == null || !model ? null : new Promise((r) => { cap = setTimeout(() => r({ m: model, late: true }), within); cap.unref?.(); });
    try {
      const got = await (late ? Promise.race([read, late]) : read);
      cached(got.late || built);
      return got.m;
    } finally { clearTimeout(cap); }
  }
  // /api/snapshot's whole read. The stream's leaves out `inputs`, the ages of what it was read from,
  // which no event keeps current.
  const snapshot = (m = model) => ({ at: new Date(m.at).toISOString(), rev, ...m.body, tickets: m.tickets });

  // The revision a window last saw, from Last-Event-ID or ?since=, or null.
  const since = (req, query) => {
    const raw = req.headers['last-event-id'] ?? query.get('since');
    return raw != null && /^\d+$/.test(String(raw).trim()) ? Number(raw) : null;
  };
  // Opens one window's stream: the events after the revision it names while the ring still holds every
  // one of them, else a snapshot.
  async function subscribe(req, res, { headers = {}, query = new URLSearchParams() } = {}) {
    let gone = false;
    res.once('close', () => { gone = true; });
    // With a model held, the stream opens on it at once, never behind a rebuild in flight: that
    // rebuild's changes reach this window as events after the revision its snapshot carries. Only the
    // first window, before any model, waits for one to be read.
    start();
    let m = model;
    if (m) cached(true); // the held model answers, with no read (desk-ui-timing.mjs)
    else m = await current();
    if (gone) return true; // the window left while the model was read: nothing to open
    // The server stopped while the model was read: no stream opens after the stop, or it would hold the exit.
    if (stopped) { res.writeHead(503, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }); res.end('desk-ui is stopping.\n'); return true; }
    if (!m) return false;
    const after = since(req, query);
    const floor = held.length ? held[0].id - 1 : rev;
    openStream(res, headers);
    const c = { res, ping: null };
    clients.add(c);
    res.on('close', () => drop(c)); // the window went away (a request's own 'close' fires once it is read)
    if (after != null && after >= floor && after <= rev) for (const e of held.filter((x) => x.id > after)) send(c, frame(e.event, e.data, e.id));
    else { const { inputs, ...s } = snapshot(m); send(c, frame('snapshot', s, rev)); }
    if (!c.ping) arm(c); // nothing missed and nothing new, so nothing was sent to arm it
    return true;
  }

  // Ends the feed for good: open streams are ended, and a read waiting on a rebuild that will now never
  // run is released, so no request still opening holds the server's close.
  function stop() {
    stopped = true;
    clearInterval(ticker); clearTimeout(timer); timer = null;
    for (const w of watchers.values()) w.close();
    watchers.clear();
    for (const c of [...clients]) { drop(c); c.res.end(); }
    for (const r of waiting.splice(0)) r();
    started = false;
  }

  // A change the watcher cannot see (a usage probe's .log, the memory warning, a logins check): a
  // rebuild, debounced as a write's is, and onChange(null), since no path says which repo it moved.
  const changed = () => { onChange(null); schedule(); };
  // An event that is not the model's (the server's own `server` event), sent to every open stream and
  // held in the ring like any other.
  const announce = (event, data) => { if (!stopped) publish(event, data); };

  // `held` is the model as it stands, never waiting on a rebuild: null before the first read.
  return { start, current, snapshot, subscribe, stop, tick, changed, announce, get held() { return model; }, get rev() { return rev; }, get clients() { return clients.size; } };
}
