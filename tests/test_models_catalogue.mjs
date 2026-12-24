// suite: models catalogue (what each source lists, kept with its rights, its last good revision never lost to a bad input)
// layer: L2
// covers: desk/bin/models-catalogue.mjs desk/bin/models-common.mjs desk/bin/bounded-fetch.mjs desk/bin/gateway-broker.mjs desk/bin/codex-catalog.mjs desk/bin/model-list.mjs desk/bin/models-store.mjs
// Every feed, licence and login here is made up, under a throwaway HOME. The gateway is a fake fetch, and
// the claude on PATH a fake that answers the model list request alone; nothing reaches a network.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-catalogue-');
const HOME = join(T, 'home'), FAKES = join(T, 'fakes');
mkdirSync(join(HOME, '.codex'), { recursive: true });
mkdirSync(FAKES);
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: join(HOME, '.config', 'desk'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs'), PATH: `${FAKES}:${process.env.PATH}` });
delete process.env.CODEX_HOME;
const { FEEDS, catalogueHolds, importDocument, readCatalogue, refresh, rollback } = await import('../desk/bin/models-catalogue.mjs');
const { publish, readModels } = await import('../desk/bin/models-store.mjs');
const { parseSubscriptions } = await import('../desk/bin/logins.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

const MIN = 60_000, HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-23T12:00:00Z');
const isoAt = (ms) => new Date(ms).toISOString();
let owners = 0;
// An owner of its own, with the feeds' rights recorded, a clock that sleeping moves, and a gateway that gives
// `answers` in turn, the last one for good.
function desk({ rights = {} } = {}) {
  const owner = `owner-${++owners}`, dir = modelsDir(owner);
  const d = { owner, dir, now: T0, sent: [], slept: [], answers: [] };
  d.rights = (more = {}) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'sources.json'), JSON.stringify({ v: 1, sources: Object.entries(FEEDS).map(([id, f]) => ({ id, url: f.url, licence: 'Example terms 1', attribution: 'Example', rights_until: null, ...more })) }));
  };
  if (rights) d.rights(rights);
  d.refresh = (id = 'gateway', more = {}) => refresh(owner, id, { clock: () => d.now, random: () => 0.5, sleep: async (ms) => { d.slept.push(ms); d.now += ms; },
    fetch: async (url, init) => { d.sent.push({ url, init }); const a = d.answers.length > 1 ? d.answers.shift() : d.answers[0]; if (a instanceof Error) throw a; return a(init); }, ...more });
  d.read = (id = 'gateway') => readCatalogue(owner, { now: d.now }).find((s) => s.id === id);
  d.take = (doc) => importDocument(owner, typeof doc === 'string' ? doc : JSON.stringify(doc), { now: d.now });
  d.files = () => (existsSync(join(dir, 'catalogue')) ? readdirSync(join(dir, 'catalogue'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.attempt.json')).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort() : []);
  return d;
}
const model = (id, input = '0.000001', output = '0.000002') => ({ id, object: 'model', name: `The ${id}`, pricing: { input, output } });
const LIST = { object: 'list', data: [model('glint/glint-3', '0.00000125', '0.00001'), model('glint/glint-3-mini')] };
const ok = (body = LIST, headers = { etag: '"a"' }) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers });
const status = (n, headers = {}) => () => new Response(null, { status: n, headers });
const paths = (s) => s.rows.map((r) => r.path);

// ---- a first refresh
const a = desk();
a.answers = [ok()];
t('a feed is published as revision 1', await a.refresh(), { status: 'published', rev: 1, coverage: { listed: 2, kept: 2, quarantined: 0 } });
{
  const s = a.read();
  t('it keeps its licence, attribution, address, hash and dates', [s.source.licence, s.source.attribution, s.source.url, /^[0-9a-f]{64}$/.test(s.sha256), s.as_of, s.effective_from, s.effective_to, s.checked_at, s.fresh_until],
    ['Example terms 1', 'Example', 'https://ai-gateway.vercel.sh/v1/models', true, isoAt(T0), isoAt(T0), null, isoAt(T0), isoAt(T0 + 36 * HOUR)]);
  t('a row is the exact path and whole millionths a million tokens, a price not listed said to be so', s.rows[0], { path: 'glint/glint-3', currency: 'USD', input: 1250000, output: 10000000, cache_read: null, cache_write: null, missing: { cache_read: 'not_published', cache_write: 'not_published' }, held: [] });
  t('nothing the feed says beside those is kept', JSON.stringify(a.files()).includes('The glint'), false);
  t('every file is its owner\'s alone', [...new Set([join(a.dir, 'catalogue'), join(a.dir, 'catalogue', 'gateway'), join(a.dir, 'catalogue', 'gateway.json'), join(a.dir, 'catalogue', 'gateway.attempt.json')].map((p) => (statSync(p).mode & 0o777).toString(8)))], ['700', '600']);
  t('the request carries no key, follows no redirect and goes to the one address', [a.sent.map((x) => x.url), Object.keys(a.sent[0].init.headers), a.sent[0].init.redirect], [[FEEDS.gateway.url], ['accept'], 'manual']);
}

// ---- AC1: an unchanged daily feed
const revisions = (d) => d.files().filter(([f]) => /^\d+-/.test(f));
const first = revisions(a);
a.now += 24 * HOUR;
a.answers = [status(304)];
t('AC1 a feed that says nothing changed reuses the revision', await a.refresh(), { status: 'unchanged', rev: 1, coverage: { listed: 2, kept: 2, quarantined: 0 } });
t('AC1 it was asked with the tag of the last answer', a.sent.at(-1).init.headers['if-none-match'], '"a"');
a.now += 24 * HOUR;
a.answers = [ok({ ...LIST, served: 'elsewhere' }, { etag: '"b"' })];
t('AC1 so does one sent whole that lists the same', (await a.refresh()).status, 'unchanged');
t('AC1 no row was recorded twice, and no file written', [paths(a.read()), revisions(a)], [['glint/glint-3', 'glint/glint-3-mini'], first]);
t('AC1 and it is fresh from the last answer', [a.read().checked_at, a.read().fresh_until, a.read().held], [isoAt(a.now), isoAt(a.now + 36 * HOUR), []]);

// ---- AC2: a refused input
const before = a.files();
const shown = () => JSON.stringify(a.read().rows.map((r) => ({ ...r, held: null })));
const seen = shown();
const refused = async (name, answer, code, { http = null, tries = 1 } = {}) => {
  const n = a.sent.length;
  a.answers = [answer];
  const got = await a.refresh();
  t(`AC2 ${name} is rejected, and not tried again`, [got, a.sent.length - n], [{ status: 'rejected', code, http, retry_at: null }, tries]);
  t(`AC2 ${name} leaves the prior rows visible and the files as they were`, [shown() === seen,a.files(), a.read().failed.code], [true, before, code]);
};
await refused('a redirect', status(302, { location: 'https://elsewhere.test/models' }), 'redirect', { http: 302 });
await refused('an answer that says it is too large', () => new Response('{}', { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) } }), 'response_too_large');
await refused('one that is, without saying so', () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1024 * 1024).fill(32)) }), { status: 200 }), 'response_too_large');
await refused('a body that is not JSON', ok('<html>'), 'invalid_schema');
await refused('a body of another schema', ok({ models: [] }), 'invalid_schema');
await refused('an empty list', ok({ data: [] }), 'no_valid_rows');
await refused('one path listed twice', ok({ data: [model('glint/x'), model('glint/x', '0.5')] }), 'duplicate_record');
await refused('a refusal', status(403), 'http_refused', { http: 403 });
for (const [name, more] of [['no licence', { licence: '' }], ['a licence nobody knows', { licence: 'Unknown' }], ['no attribution', { attribution: null }], ['rights to another address', { url: 'https://ai-gateway.vercel.sh/v2/models' }]]) {
  a.rights(more);
  await refused(name, ok(), 'rights_missing', { tries: 0 });
  t(`AC2 ${name} holds the rows it still shows`, a.read().held, ['rights_missing']);
}
a.rights({ rights_until: isoAt(a.now) });
await refused('rights that have ended', ok(), 'rights_expired', { tries: 0 });
a.rights({ licence: 'Example terms 2' });
t('rows kept under other terms than the ones now recorded are held', a.read().held, ['rights_changed']);
a.answers = [ok()];
t('and are read whole again under the new ones, as a new revision', [(await a.refresh()).rev, 'if-none-match' in a.sent.at(-1).init.headers, a.read().held, a.read().failed], [2, false, [], null]);
const none = desk({ rights: null });
none.answers = [ok()];
t('AC2 with no rights recorded at all nothing is sent', [(await none.refresh()).code, none.sent.length, none.read().state, none.read().rows], ['rights_missing', 0, 'absent', []]);

// ---- rows set aside
const q = desk();
q.answers = [ok()];
await q.refresh();
q.answers = [ok({ data: [LIST.data[0], model('glint/glint-3-mini', '-1'), model('bad path'), model('glint/huge', '1e999'), { id: 'glint/video' }, null] })];
t('a row that is not sound is set aside with why, and the rest kept', [(await q.refresh()).coverage, q.read().quarantined, paths(q.read())], [{ listed: 6, kept: 2, quarantined: 4 },
  [{ index: 1, path: 'glint/glint-3-mini', code: 'invalid_price' }, { index: 2, path: null, code: 'invalid_path' }, { index: 3, path: 'glint/huge', code: 'invalid_price' }, { index: 5, path: null, code: 'invalid_path' }], ['glint/glint-3', 'glint/video']]);
t('a model with no price keeps none, never a zero', q.read().rows[1].input, null);
t('a path it listed before and no longer does is remembered', q.read().gone, ['glint/glint-3-mini']);
// A price that moves is dated until its path is no longer listed, whatever else the feed says since.
const p = desk();
p.answers = [ok()];
await p.refresh();
const steps = [];
for (const data of [[model('glint/glint-3', '0.000002', '0.00001'), model('glint/glint-3-mini')], [model('glint/glint-3', '0.000002', '0.00001'), model('glint/glint-3-mini'), model('glint/new')], [model('glint/new')]]) {
  p.now += HOUR;
  p.answers = [ok({ data })];
  await p.refresh();
  steps.push(p.read().repriced);
}
t('DS-1890 a price that moved says when, and one first listed or not listed any more does not', steps, [{ 'glint/glint-3': isoAt(T0 + HOUR) }, { 'glint/glint-3': isoAt(T0 + HOUR) }, {}]);

// ---- AC3: rate limits and outages
const b = desk();
b.answers = [ok()];
await b.refresh();
b.now += 24 * HOUR;
b.sent = [];
b.answers = [status(429, { 'retry-after': '7' }), status(503), ok()];
t('AC3 a passing failure is tried again', [(await b.refresh()).status, b.sent.length], ['unchanged', 3]);
t('AC3 no sooner than the provider asked, and with a jittered delay of its own where it did not', b.slept, [7500, 2500]);
b.now += 24 * HOUR;
Object.assign(b, { sent: [], slept: [], answers: [status(429, { 'retry-after': '7200' })] });
const limitedAt = b.now;
t('AC3 a long delay is left to a later refresh', [await b.refresh(), b.sent.length, b.slept], [{ status: 'unavailable', code: 'http_refused', http: 429, retry_at: isoAt(limitedAt + 2 * HOUR) }, 1, []]);
b.now += 2 * HOUR - 1;
t('AC3 one before it is up sends nothing', [await b.refresh(), b.sent.length], [{ status: 'waiting', retry_at: isoAt(limitedAt + 2 * HOUR) }, 1]);
b.rights({ licence: '' });
await b.refresh();
b.rights();
t('AC3 nor does one after another failure in between', (await b.refresh()).status, 'waiting');
b.now += 1;
b.answers = [status(503, { 'retry-after': new Date(b.now + 3 * HOUR).toUTCString() })];
t('AC3 a delay given as a date is honoured too', (await b.refresh()).retry_at, isoAt(b.now + 3 * HOUR));
b.now += 3 * HOUR;
Object.assign(b, { sent: [], slept: [], answers: [new TypeError('fetch failed')] });
const down = await b.refresh();
t('AC3 an outage is tried three times and then left', [down.status, down.code, b.sent.length, b.slept, down.retry_at], ['unavailable', 'transport_error', 3, [1500, 2500], isoAt(b.now + 15 * MIN)]);
t('AC3 its rows are still eligible while its last answer stands', b.read().rows.map((r) => r.held), [[], []]);
b.now = Date.parse(b.read().fresh_until);
t('AC3 and lose it once that is over, still shown', [paths(b.read()), b.read().rows.map((r) => r.held), b.read().failed.code], [['glint/glint-3', 'glint/glint-3-mini'], [['catalogue_stale'], ['catalogue_stale']], 'transport_error']);
b.answers = [ok()];
t('AC3 until it answers again', [(await b.refresh()).status, b.read().held, b.read().failed], ['unchanged', [], null]);
{
  const { boundedFetch } = await import('../desk/bin/bounded-fetch.mjs');
  const code = await boundedFetch('https://example.test', {}, { timeoutMs: 20, maxBytes: 10, fetch: () => new Promise(() => {}) }).catch((e) => e.reason);
  t('a transport that never answers ends at the deadline', code, 'timeout');
}
// Two refreshes at once: the one that asked first and answers last does not undo the other.
{
  const d = desk();
  let release;
  const slow = d.refresh('gateway', { fetch: () => new Promise((r) => { release = r; }) });
  d.now += 1000;
  d.answers = [ok()];
  await d.refresh();
  release(ok({ data: [model('glint/old')] })());
  t('an answer overtaken by a later one changes nothing', [(await slow).status, paths(d.read())], ['superseded', ['glint/glint-3', 'glint/glint-3-mini']]);
}
// The same with failures: `first` is answered only once `second` has ended.
const crossed = async (first, second) => {
  const d = desk();
  let release;
  const sent = [];
  const slow = d.refresh('gateway', { fetch: () => { sent.push(1); return new Promise((r) => { release = r; }); } });
  d.now += 1000;
  d.answers = [second];
  await d.refresh();
  const until = d.now + 2 * HOUR;
  release(first());
  const got = await slow;
  return { d, got, sent: sent.length, until: isoAt(until) };
};
const limited = status(429, { 'retry-after': '7200' });
{
  const { d, got, until } = await crossed(status(302), limited);
  t('AC3 a refusal that ends last does not cut short the delay another refresh was asked for', [got.code, got.retry_at, (await d.refresh()).status], ['redirect', until, 'waiting']);
}
{
  const { d, got, sent, until } = await crossed(status(503), limited);
  t('AC3 nor is a passing failure tried again inside it', [got.status, got.retry_at, sent, (await d.refresh()).status], ['unavailable', until, 1, 'waiting']);
}
{
  const { d, until } = await crossed(ok(), limited);
  t('AC3 nor does an answer end it', await d.refresh(), { status: 'waiting', retry_at: until });
}
{
  const { d, got } = await crossed(status(403), ok());
  t('a failure that ends after a later success is not shown over it', [got.code, d.read().failed], ['http_refused', null]);
}

// ---- the stale row and the route it lists
const SUBS = parseSubscriptions(['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| codex | default | ~/.codex | default |', ''].join('\n'));
const c = desk();
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FAR = isoAt(T0 + 90 * 24 * HOUR);
const rec = (n, fields) => ({ id: uid(n), version: 1, owner: c.owner, captured_at: isoAt(T0), ...fields });
t('a snapshot with one live route is published', publish(c.owner, { v: 1, owner: c.owner, aliases: [], observations: [],
  models: [rec(1, { publisher: 'openai', release: 'gpt-x', weight_licence: null, lifecycle: 'active', missing: { weight_licence: 'not_applicable' } })],
  routes: [rec(2, { model_id: uid(1), provider: 'openai', path: 'gpt-x', harness: 'codex', harness_version: '1', effort: 'high', tools: [], context: 1, region: 'eu' })],
  pools: [rec(3, { provider: 'openai' })],
  entitlements: [rec(4, { route_id: uid(2), pool_id: uid(3), subscription: { kind: 'codex', name: 'default' }, source: 'file', status: 'active', observed_at: isoAt(T0), expires_at: FAR })],
  windows: [rec(5, { pool_id: uid(3), window: 'weekly', model_ids: null, used: 1, limit: 100, unit: 'percent', resets_at: FAR, observed_at: isoAt(T0), expires_at: FAR, missing: { model_ids: 'not_applicable' } })],
}, { subs: SUBS, now: T0 }), { rev: 1, problems: [] });
const routeHeld = () => readModels(c.owner, { subs: SUBS, now: c.now }).routes[0].held;
// Codex's own list, fetched now unless `fetched` says when.
const codexFile = (slugs, fetched, pad) => writeFileSync(join(HOME, '.codex', 'models_cache.json'), JSON.stringify({ fetched_at: fetched, pad, models: slugs.map((slug, priority) => ({ slug, priority })) }));
const codexList = (...slugs) => codexFile(slugs, isoAt(c.now));
t('a route no source has listed is not a catalogue\'s to hold', routeHeld(), []);
codexList('gpt-x', 'gpt-y');
t('the Codex login\'s own list is a feed', [(await c.refresh('codex')).status, paths(c.read('codex')), routeHeld()], ['published', ['gpt-x', 'gpt-y'], []]);
c.now += 36 * HOUR;
writeFileSync(join(HOME, '.codex', 'models_cache.json'), '{');
t('AC3 once it can no longer be read and its answer is over, the route it lists is held', [(await c.refresh('codex')).code, routeHeld()], ['list_unreadable', ['catalogue_stale']]);
codexList('gpt-y');
await c.refresh('codex');
t('one it stops listing is held too', routeHeld(), ['not_listed']);
codexList('gpt-x', 'gpt-y');
await c.refresh('codex');
t('and not once it is listed again', routeHeld(), []);

// ---- rollback
t('a rollback puts the revision before back', rollback(c.owner, 'codex', { now: c.now }), { rev: 2 });
t('what it lists is held until it is confirmed, whatever its age', [paths(c.read('codex')), c.read('codex').held, routeHeld()], [['gpt-y'], ['rolled_back'], ['not_listed', 'rolled_back']]);
rollback(c.owner, 'codex', { now: c.now });
t('so is a route it lists that was verified before', [c.read('codex').rev, routeHeld()], [1, ['rolled_back']]);
t('the first revision has none before it', throws(() => rollback(c.owner, 'codex', { now: c.now })), 'revision 1 of codex is its first');
c.now += 1000;
t('a refresh confirms it, under the same number', [await c.refresh('codex').then((r) => [r.status, r.rev]), routeHeld()], [['unchanged', 1], []]);
codexList('gpt-x', 'gpt-z');
t('and a new revision never takes a number already used', (await c.refresh('codex')).rev, 4);
{
  const said = () => catalogueHolds(readCatalogue(c.owner, { now: c.now }), { provider: 'openai', path: 'gpt-z' });
  t('a path the revision in force lists is not held', said(), []);
  rollback(c.owner, 'codex', { now: c.now });
  t('one that only the revision rolled away listed is held', said(), ['not_listed', 'rolled_back']);
  c.now += 1000;
  codexList('gpt-x', 'gpt-y');
  t('and still is once the source confirms the one before without it', [(await c.refresh('codex')).status, said()], ['unchanged', ['not_listed']]);
  codexList('gpt-x');
  t('and after a revision after that', [(await c.refresh('codex')).status, said()], ['published', ['not_listed']]);
  codexList('gpt-x', 'gpt-z');
  await c.refresh('codex');
}

// ---- a list its tool fetched some time ago
{
  const o = desk();
  codexFile(['gpt-x'], '2026-12-23T02:00:00.047173874Z');
  await o.refresh('codex');
  const fetched = Date.parse('2026-12-23T02:00:00.047Z');
  t('AC3 a list Codex keeps is as old as Codex fetched it, not as it was read', [o.read('codex').checked_at, o.read('codex').fresh_until], [isoAt(fetched), isoAt(fetched + 36 * HOUR)]);
  o.now += 24 * HOUR;
  t('AC3 reading the same file again makes it no fresher', [(await o.refresh('codex')).status, o.read('codex').fresh_until], ['unchanged', isoAt(fetched + 36 * HOUR)]);
  o.now += 24 * HOUR;
  t('AC3 one past its time is no answer, and its rows are held, still shown', [(await o.refresh('codex')).code, paths(o.read('codex')), o.read('codex').held], ['list_stale', ['gpt-x'], ['catalogue_stale']]);
  codexFile(['gpt-x']);
  t('nor is one that does not say when it was fetched', (await o.refresh('codex')).code, 'list_undated');
  codexFile(['gpt-x'], isoAt(o.now + 90 * 24 * HOUR));
  t('one dated ahead stands no longer than one fetched now', [(await o.refresh('codex')).status, o.read('codex').fresh_until], ['unchanged', isoAt(o.now + 36 * HOUR)]);
  c.now = Math.max(c.now, o.now);
  codexList('gpt-x', 'gpt-z');
  await c.refresh('codex');
}

// ---- the Claude CLI's list
const cli = (models, first = '') => { writeFileSync(join(FAKES, 'claude'), `#!/bin/sh\nread -r line\n${first}echo '{"type":"control_response","response":{"subtype":"success","request_id":"desk-model-list","response":{"models":${JSON.stringify(models)}}}}'\n`); chmodSync(join(FAKES, 'claude'), 0o755); };
cli([{ value: 'opus' }, { value: 'claude-fable-5-2' }]);
t('the Claude CLI\'s list is a feed, and a Fable model on it is never eligible', [(await c.refresh('claude')).status, c.read('claude').rows.map((r) => [r.path, r.held])], ['published', [['opus', []], ['claude-fable-5-2', ['prohibited_model']]]]);
cli([]);
t('a CLI that gives none leaves the list as it was', [(await c.refresh('claude')).code, paths(c.read('claude'))], ['list_unreadable', ['opus', 'claude-fable-5-2']]);
{
  const kept = c.files();
  const large = { status: 'rejected', code: 'response_too_large', http: null, retry_at: null };
  cli([{ value: 'haiku' }], 'head -c 6000000 /dev/zero | tr "\\0" " "\necho\n');
  t('AC2 a CLI that prints too much is rejected, and changes nothing', [await c.refresh('claude'), c.files()], [large, kept]);
  codexFile(['gpt-x'], isoAt(c.now), ' '.repeat(5 * 1024 * 1024));
  t('AC2 so is a Codex list that is too large', [await c.refresh('codex'), c.files()], [large, kept]);
  codexList('gpt-x', 'gpt-z');
}

// ---- a licensed import
const d = desk({ rights: null });
const noPrice = Object.fromEntries(['currency', 'input', 'output', 'cache_read', 'cache_write'].map((f) => [f, 'not_published']));
const row = (path, more = {}) => ({ path, currency: null, input: null, output: null, cache_read: null, cache_write: null, missing: noPrice, ...more });
const doc = (more = {}, source = {}) => ({ v: 1, source: { id: 'bench', provider: 'openai', url: 'https://example.test/list', licence: 'CC-BY-4.0', attribution: 'Example Bench', rights_until: null, ...source },
  as_of: isoAt(T0 - 24 * HOUR), effective_from: isoAt(T0 - 24 * HOUR), effective_to: isoAt(T0 + 48 * HOUR), rows: [row('gpt-x')], ...more });
t('a licensed document is published', d.take(doc()), { status: 'published', rev: 1, coverage: { listed: 1, kept: 1, quarantined: 0 } });
t('the same one again is the same revision', [d.take(doc()).status, revisions(d).length], ['unchanged', 1]);
const kept = d.files();
const cases = {
  'no licence': [doc({}, { licence: undefined }), 'rights_missing'],
  'no word on when its rights end': [doc({}, { rights_until: undefined }), 'rights_missing'],
  'rights that have ended': [doc({}, { rights_until: isoAt(T0) }), 'rights_expired'],
  'a field nobody knows': [doc({ note: 'x' }), 'invalid_schema'],
  'another version': [doc({ v: 2 }), 'invalid_schema'],
  'text that is not JSON': ['{', 'invalid_schema'],
  'too much of it': [' '.repeat(5 * 1024 * 1024 + 1), 'response_too_large'],
  'an address that is not https': [doc({}, { url: 'http://example.test/list' }), 'invalid_schema'],
  'a date to come': [doc({ as_of: isoAt(T0 + HOUR) }), 'invalid_schema'],
  'an older date than the one in force': [doc({ as_of: isoAt(T0 - 48 * HOUR) }), 'older_than_current'],
  'an effect that is over': [doc({ effective_to: isoAt(T0) }), 'no_longer_effective'],
  'an effect that has not begun': [doc({ effective_from: isoAt(T0 + HOUR) }), 'not_yet_effective'],
  'a feed\'s name': [doc({}, { id: 'gateway' }), 'identity_changed'],
  'another provider under its name': [doc({}, { provider: 'anthropic' }), 'identity_changed'],
  'only unsound rows': [doc({ rows: [row('gpt-x', { missing: {} })] }), 'no_valid_rows'],
};
for (const [name, [input, code]] of Object.entries(cases)) t(`AC2 an import with ${name} is rejected, and changes nothing`, [d.take(input), d.files()], [{ status: 'rejected', code }, kept]);
t('a price in no currency, a fraction and a stray field are set aside', d.take(doc({ rows: [row('gpt-x'), row('a', { input: 1, missing: { ...noPrice, input: undefined } }), row('b', { currency: 'USD', input: 0.5, missing: { output: 'not_published', cache_read: 'not_published', cache_write: 'not_published' } }), row('c', { key: 'x' })] })).coverage, { listed: 4, kept: 1, quarantined: 3 });
d.now += 48 * HOUR;
t('an import stands until its own end date', d.read('bench').held, ['catalogue_stale']);
const e = desk({ rights: null });
e.take(doc({ effective_to: null }));
t('and one that gives none never does', e.read('bench').held, ['expiry_unknown']);

// ---- a file that is not what its pointer names
const pin = JSON.parse(readFileSync(join(c.dir, 'catalogue', 'codex.json'), 'utf8'));
writeFileSync(join(c.dir, pin.file), readFileSync(join(c.dir, pin.file), 'utf8').replace('gpt-z', 'gpt-q'));
t('an altered revision is unreadable and holds its provider\'s routes', [c.read('codex').state, c.read('codex').rows, routeHeld()], ['unreadable', [], ['catalogue_unreadable']]);
t('and no other provider\'s', catalogueHolds(readCatalogue(c.owner, { now: c.now }), { provider: 'opencode-go', path: 'x' }), []);
t('nothing is published over it', (await c.refresh('codex')).code, 'current_unreadable');
t('an owner is no path', throws(() => readCatalogue('../x')), 'an owner is lower-case letters, digits and dashes');

// ---- the command line
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'models-catalogue.mjs');
const run = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, r.stdout.trim()]; };
const nowDoc = doc({ as_of: isoAt(Date.now() - HOUR), effective_from: isoAt(Date.now() - HOUR), effective_to: isoAt(Date.now() + HOUR) });
writeFileSync(join(T, 'good.json'), JSON.stringify(nowDoc));
writeFileSync(join(T, 'bad.json'), JSON.stringify({ ...nowDoc, source: { ...nowDoc.source, licence: '' } }));
t('import publishes a document', run('import', join(T, 'good.json'), '--owner', 'solo'), [0, '{"status":"published","rev":1,"coverage":{"listed":1,"kept":1,"quarantined":0}}']);
t('and exits 1 on one with no licence', run('import', join(T, 'bad.json'), '--owner', 'solo'), [1, '{"status":"rejected","code":"rights_missing"}']);
t('refresh sends nothing without its rights, and exits 1', run('refresh', 'gateway', '--owner', 'solo'), [1, '{"status":"rejected","code":"rights_missing","http":null,"retry_at":null}']);
t('show prints every source', JSON.parse(run('show', '--owner', 'solo')[1]).map((s) => [s.id, s.state]), [['bench', 'current'], ['gateway', 'absent']]);
t('a feed that is not one, or no owner, is a usage error', [run('refresh', 'https://example.test', '--owner', 'solo')[0], run('show')[0]], [2, 2]);

console.log(fails ? `${fails} FAILED` : 'all models catalogue checks passed');
process.exit(fails ? 1 : 0);
