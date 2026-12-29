// suite: Models general feed (Artificial Analysis's free list: its pages, key, limit and what is new, read once a day)
// layer: L2
// covers: desk/bin/models-general.mjs desk/bin/models-catalogue.mjs desk/bin/models-routes.mjs desk/bin/desk-ui-models.mjs desk/bin/bounded-fetch.mjs
// Every model, figure and key here is made up, under a throwaway HOME, and the feed is a fake fetch: nothing reaches a
// network. A page has the shape public clients of the feed record (github.com/anntnzrb/agents issue 188 for the envelope
// and field names, github.com/tkellogg/model-selection for the speeds), read 2026-12-26.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-general-');
const HOME = join(T, 'home'), CONFIG = join(HOME, '.config', 'desk'), KEY_FILE = join(CONFIG, 'artificial-analysis-key');
mkdirSync(CONFIG, { recursive: true });
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_SUBSCRIPTIONS']) delete process.env[k];
const { FEEDS, clearNews, newsOf, readCatalogue, refresh, rollback } = await import('../desk/bin/models-catalogue.mjs');
const { buildOnce } = await import('../desk/bin/models-routes.mjs');
const { importBenchmarks, readBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const FEED = 'artificial-analysis', KEY = 'made-up-key-1', HOUR = 3_600_000, DAY = 24 * HOUR;
const isoAt = (ms) => new Date(ms).toISOString();
const setKey = (text = `${KEY}\n`, mode = 0o600) => { writeFileSync(KEY_FILE, text); chmodSync(KEY_FILE, mode); };
// The daily run reads Arena's scores too (test_models_arena.mjs): here they have no licence recorded, so nothing is sent for them.
const rights = (owner) => { mkdirSync(modelsDir(owner), { recursive: true }); writeFileSync(join(modelsDir(owner), 'sources.json'), JSON.stringify({ v: 1, sources: [{ id: FEED, url: FEEDS[FEED].url, licence: 'Example free terms', attribution: 'Example', rights_until: null }, { id: 'arena-coding', url: FEEDS['arena-coding'].url, licence: '', attribution: 'Arena', rights_until: null }] })); };
const lineOf = (run) => run.lines.find((l) => l.startsWith('Artificial Analysis: '));

const model = (n, more = {}) => ({ id: `id-${n}`, slug: `glint-${n}`, name: `Glint ${n}`, release_date: '2026-12-01', model_creator: { id: 'c-1', name: 'Glintworks' },
  pricing: { price_1m_input_tokens: 1.1, price_1m_output_tokens: 4.4, price_1m_cache_hit_tokens: null, price_1m_cache_write_tokens: 0 },
  performance: { median_output_tokens_per_second: 153.8, median_time_to_first_token_seconds: 14.9, median_time_to_first_answer_token_seconds: 0, median_end_to_end_response_time_seconds: null },
  artificial_analysis_intelligence_index_cost: null,
  evaluations: { artificial_analysis_intelligence_index: 62.9, artificial_analysis_coding_index: null, artificial_analysis_agentic_index: null, artificial_analysis_legal_index: 40 }, ...more });
const page = (n, total, data, more = {}) => ({ tier: 'free', intelligence_index_version: 5, pagination: { page: n, page_size: 2, total_pages: total, has_more: n < total }, data, ...more });
const pagesOf = (models, size = 2) => { const total = Math.ceil(models.length / size); return Array.from({ length: total }, (_, i) => page(i + 1, total, models.slice(i * size, (i + 1) * size))); };
const answer = (body, status = 200, headers = {}) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

let owners = 0;
// An owner of its own, a clock that sleeping moves, and a feed giving `d.pages` by number, or `d.instead[n]` for page n.
function desk() {
  const owner = `owner-${++owners}`;
  rights(owner);
  const d = { owner, now: Date.parse('2026-12-23T12:00:00Z'), sent: [], pages: [], instead: {} };
  d.fetch = async (url, init) => { d.sent.push({ url, init }); const n = Number(new URL(url).searchParams.get('page')); return (d.instead[n] ?? answer(d.pages[n - 1]))(); };
  d.how = { clock: () => d.now, random: () => 0, sleep: async (ms) => { d.now += ms; }, fetch: (...a) => d.fetch(...a) };
  d.refresh = () => refresh(owner, FEED, d.how);
  d.read = () => readCatalogue(owner, { now: d.now }).find((s) => s.id === FEED);
  d.news = () => newsOf(owner, FEED).map((m) => `${m.name} from ${m.creator}`);
  return d;
}

// ---- AC1, AC2, AC10: the first read
setKey();
const a = desk();
a.pages = pagesOf([model(1), model(2), model(3), model(4), model(5)]);
t('AC1 every page is read', [await a.refresh(), a.sent.map((s) => s.url.split('?')[1])], [{ status: 'published', rev: 1, coverage: { listed: 5, kept: 5, quarantined: 0 }, added: 0 }, ['page=1', 'page=2', 'page=3']]);
t('AC1 the key goes in the one header, to the one address', [a.sent.every((s) => s.init.headers['x-api-key'] === KEY && s.url.startsWith(`${FEEDS[FEED].url}?page=`) && s.init.redirect === 'manual'), JSON.stringify(a.sent.map((s) => s.url)).includes(KEY)], [true, false]);
const { missing, held, ...kept } = a.read().rows[0];
t('AC1 a model keeps its creator, date, scores, prices and speeds, and the time it was read', [kept, a.read().as_of], [{ path: 'id-1', currency: 'USD', input: 1100000, output: 4400000, cache_read: null, cache_write: 0,
  name: 'Glint 1', creator: 'Glintworks', released: '2026-12-01', index_version: '5', intelligence_index: 62.9, agentic_index: null, economics_index: null, engineering_index: null, finance_and_accounting_index: null, healthcare_and_medical_index: null, legal_index: 40, strategy_and_ops_index: null,
  output_tokens_per_second: 153.8, first_token_seconds: 14.9, first_answer_token_seconds: null, response_seconds: null }, '2026-12-23T12:00:00.000Z']);
t('AC2 a null is kept as missing, a blank zero time too, and a price of zero stays one', [missing.cache_read, missing.agentic_index, missing.response_seconds, missing.first_answer_token_seconds, 'cache_write' in missing], ['not_published', 'not_published', 'not_published', 'not_published', false]);
t('AC10 no model of the first copy is new', a.news(), []);
{
  const b = desk();
  b.pages = pagesOf([model(1, { pricing: null, performance: null, evaluations: null, model_creator: null, release_date: null })]);
  await b.refresh();
  t('AC2 a whole block sent as null is missing, not a fault', ['input', 'output_tokens_per_second', 'intelligence_index', 'creator', 'released'].map((f) => [b.read().rows[0][f], b.read().rows[0].missing[f]]), Array(5).fill([null, 'not_published']));
}

// ---- AC9: a model the last copy did not list
a.now += DAY;
a.pages = pagesOf([model(1), model(2, { name: 'Glint 2 renamed' }), model(3), model(4), model(5), model(6, { model_creator: { name: 'Otherworks' } })]);
t('AC9 one newly listed is new, and one only renamed is not', [(await a.refresh()).added, a.news()], [1, ['Glint 6 from Otherworks']]);
a.now += DAY;
t('AC9 it stays so over a later read, and is not new twice', [await a.refresh().then((r) => [r.status, r.added]), a.news()], [['unchanged', 0], ['Glint 6 from Otherworks']]);
clearNews(a.owner, FEED, 'id-6');
a.now += DAY;
t('AC9 once cleared it is gone, and the next read does not bring it back', [await a.refresh().then((r) => r.added), a.news()], [0, []]);

// ---- AC7: a page that fails or is not in the expected form
// Its rows but for `held`, which says how old the copy is.
const listed = () => JSON.stringify(a.read().rows.map((r) => ({ ...r, held: null })));
const before = listed();
const refused = async (name, instead, why, status = 'rejected') => {
  a.now += DAY;
  a.instead = instead;
  const got = await a.refresh();
  t(`AC7 ${name}`, [got.status, got.why, listed() === before, a.read().failed !== null], [status, why, true, true]);
  a.instead = {};
};
const unlike = (n, why) => `page ${n} is not in the form expected: ${why}`;
await refused('a page that fails', { 2: answer('', 500) }, 'page 2 could not be read (HTTP 500)', 'unavailable');
await refused('a key the feed refuses', { 1: answer('', 401) }, 'page 1 could not be read (HTTP 401)');
await refused('one that is not JSON', { 2: answer('<html>') }, unlike(2, 'it is not JSON'));
await refused('one of another shape', { 1: answer({ models: [] }) }, unlike(1, 'it is not a page of models'));
await refused('one that is another page', { 2: answer(page(1, 3, [model(1)])) }, unlike(2, 'its page numbers do not add up'));
await refused('a list that grew a page while it was read', { 2: answer(page(2, 4, [model(3), model(4)])) }, unlike(2, 'the number of pages changed while it was read'));
await refused('a list with no end', { 1: answer(page(1, 500, [model(1)])) }, unlike(1, 'it says there are 500 pages, and Desk reads at most 20'));
const renamed = (n) => { const { evaluations, ...m } = model(n); return { ...m, scores: evaluations }; };
await refused('one whose fields have other names', { 3: answer(page(3, 3, [renamed(5), renamed(6)])) }, unlike(3, 'none of its models can be read'));
a.now += DAY;
a.pages = pagesOf([model(1), model(2, { release_date: 'soon' }), model(3, { pricing: { price_1m_input_tokens: '1.1' } })], 3);
t('AC7 a model that is not sound is left out by itself, with why', [(await a.refresh()).coverage, a.read().quarantined.map((q) => [q.path, q.code])], [{ listed: 3, kept: 1, quarantined: 2 }, [['id-2', 'invalid_date'], ['id-3', 'invalid_price']]]);
a.now += DAY;
a.pages = pagesOf([model(1), model(2), model(3)]);
t('AC9 and is not new once it is sound', (await a.refresh()).added, 0);
{
  const b = desk(), next = async (...models) => { b.now += DAY; b.pages = pagesOf(models, 9); const got = await b.refresh(); return [got.added, b.news()]; };
  const late = model(3, { release_date: 'soon' });
  await next(model(1), model(2, { release_date: 'soon' }));
  t('AC9 a model not sound when it is first listed waits', [await next(model(1), model(2), late), await next(model(1), model(2), late)], [[0, []], [0, []]]);
  t('AC9 and is new once it is, though one the first copy set aside is not', await next(model(1), model(2), model(3)), [1, ['Glint 3 from Glintworks']]);
  clearNews(b.owner, FEED, 'id-3');
  const { pricing, ...bare } = model(3);
  t('AC9 one cleared is not new again after a day without its prices', [await next(model(1), model(2), bare), b.read().quarantined.map((q) => q.path), await next(model(1), model(2), model(3))], [[0, []], ['id-3'], [0, []]]);
  await next(model(1), model(2), model(3), model(4));
  clearNews(b.owner, FEED, 'id-4');
  rollback(b.owner, FEED, { now: b.now });
  t('AC9 nor after a copy from before it is put back, though one listed since is', [b.read().rows.map((r) => r.path), await next(model(1), model(2), model(3), model(4), model(5))], [['id-1', 'id-2', 'id-3'], [1, ['Glint 5 from Glintworks']]]);
  clearNews(b.owner, FEED, 'id-5');
  t('AC9 one that leaves the list and comes back is new again', [await next(model(1), model(2), model(3), model(4)), await next(model(1), model(2), model(3), model(4), model(5))], [[0, []], [1, ['Glint 5 from Glintworks']]]);
}

// ---- AC8: the request limit
const limit = async (headers) => {
  const d = desk();
  d.pages = pagesOf([model(1), model(2), model(3)]);
  d.instead = { 2: answer('', 429, headers(d.now)) };
  const start = d.now, got = await d.refresh(), n = d.sent.length;
  const again = await d.refresh();
  d.instead = {};
  const quiet = d.sent.length - n;
  d.now = Date.parse(got.retry_at);
  return { wait: Date.parse(got.retry_at) - start, n, again: again.status, quiet, then: (await d.refresh()).status, retry_at: got.retry_at };
};
const told = { n: 2, again: 'waiting', quiet: 0, then: 'published' };
const seen = ({ wait, retry_at, ...r }) => r;
const after = await limit(() => ({ 'retry-after': '7200' })), reset = await limit((now) => ({ 'x-ratelimit-reset': String((now + 5 * HOUR) / 1000) })), none = await limit(() => ({}));
t('AC8 nothing is sent before the wait it asks for', [after.wait, seen(after)], [2 * HOUR, told]);
t('AC8 nor before the time it says its window ends', [reset.wait, seen(reset)], [5 * HOUR, told]);
t('AC8 whichever of seconds and milliseconds it gives that in', (await limit((now) => ({ 'x-ratelimit-reset': String(now + 5 * HOUR) }))).wait, 5 * HOUR);
t('AC8 or in the seconds left', (await limit(() => ({ 'x-ratelimit-reset': '18000' }))).wait, 5 * HOUR);
const midnight = new Date(Date.parse('2026-12-23T12:00:00Z')).setHours(24, 0, 0, 0);
t('AC8 nor, where it gives neither, before the next day', [none.retry_at, seen(none)], [isoAt(midnight), told]);

// ---- AC4, AC5, AC6: the key
const k = desk();
k.pages = pagesOf([model(1)]);
rmSync(KEY_FILE);
const noKey = await k.refresh();
t('AC4 with no key nothing is sent, and it names the file', [noKey.code, noKey.why.includes(KEY_FILE), k.sent.length], ['key_unusable', true, 0]);
setKey(undefined, 0o644);
const open = await k.refresh();
t('AC5 a key file others can read is refused, with the command that closes it', [open.code, open.why.includes(`chmod 600 ${KEY_FILE}`), k.sent.length], ['key_unusable', true, 0]);
setKey();
rmSync(join(modelsDir(k.owner), 'sources.json'));
const noTerms = await k.refresh();
t('AC1 without its terms recorded nothing is sent, and it says where they go', [noTerms.code, noTerms.why.includes(join(modelsDir(k.owner), 'sources.json')), k.sent.length], ['rights_missing', true, 0]);
rights(k.owner);
k.fetch = async (url, init) => { throw new Error(`sent ${init.headers['x-api-key']} to ${url}`); };
const lost = await k.refresh();
const filesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'));
t('AC6 the key is in no answer, though the failure quotes it, and in no file Desk writes', [lost.status, JSON.stringify([noKey, open, noTerms, lost]).includes(KEY), filesIn(join(T, 'usage')).some((s) => s.includes(KEY))], ['unavailable', false, false]);

// ---- AC3, AC13: the daily run, on days that are never today, as the command line below runs today's
const now = Date.now();
rights('ben');
writeFileSync(join(CONFIG, 'models-owner'), 'ben\n');
importBenchmarks('ben', JSON.stringify({ v: 1, source: { url: 'https://artificialanalysis.ai/', licence: 'Example terms', attribution: 'Example', rights_until: null }, as_of: isoAt(now - DAY),
  models: [{ publisher: 'glint', release: 'Glint 1', lifecycle: 'active', weights: 'closed', licence: null }],
  results: [{ publisher: 'glint', release: 'Glint 1', basis: 'independent', version: '2.1', harness: 'claude', harness_version: null, effort: 'high', missing: { harness_version: 'not_published' }, figures: [{ metric: 'coding_index', value: 60, unit: 'points' }] }] }), { now });
const scores = () => JSON.stringify(readBenchmarks('ben', { now }).results);
const held0 = scores(), day = desk();
day.pages = pagesOf([model(1), model(2), model(3)]);
const feed = { fetch: day.fetch, clock: () => now };
const ran = await buildOnce({ day: '2099-01-01', feed });
t('AC3 the day\'s run reads the feed once and says so', [lineOf(ran), day.sent.length, await buildOnce({ day: '2099-01-01', feed }), day.sent.length], ['Artificial Analysis: 3 models read, 0 new', 2, null, 2]);
t('AC13 the coding scores and their dates are as they were', scores() === held0, true);
writeFileSync(join(CONFIG, 'subscriptions.md'), '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | one | ~/x | sometimes |\n');
const odd = await buildOnce({ day: '2099-01-02', feed });
t('AC3 it reads it though the routes could not be built', [odd.rev, odd.lines[0].startsWith('failed: the routes were not built: '), lineOf(odd), day.sent.length], [null, true, 'Artificial Analysis: 3 models read, 0 new', 4]);
rmSync(join(CONFIG, 'subscriptions.md'));
day.instead = { 1: answer('', 429, { 'retry-after': '3600' }) };
t('AC8 a limit is said, with the time', lineOf(await buildOnce({ day: '2099-01-03', feed })), `Artificial Analysis: not read: page 1 could not be read (HTTP 429). The last good copy stays in force, and nothing is sent before ${isoAt(now + HOUR)}`);
t('AC8 and so is a day that waits on it', [lineOf(await buildOnce({ day: '2099-01-04', feed })), day.sent.length], [`Artificial Analysis: not read, as it takes no more requests before ${isoAt(now + HOUR)}`, 5]);

// ---- the command line, with no key so that nothing is sent, and the Models screen
rmSync(KEY_FILE);
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const cli = (file, ...args) => spawnSync(process.execPath, [join(BIN, file), ...args], { encoding: 'utf8', env: process.env });
const run = cli('models-routes.mjs', 'run'), once = cli('models-catalogue.mjs', 'refresh', FEED, '--owner', 'ben');
t('AC4 the daily run names the file too', [run.status, run.stdout.includes(KEY_FILE)], [0, true]);
t('AC4 and so does a refresh by hand, which exits 1', [once.status, once.stdout.includes(KEY_FILE)], [1, true]);
const sources = (await modelsRead('/api/sources', '', now)).body.items;
t('the Models screen does not list the feed, read or not', [existsSync(join(modelsDir('ben'), 'catalogue', `${FEED}.json`)), sources.some((s) => s.id === 'gateway'), sources.some((s) => s.id === FEED)], [true, true, false]);

console.log(fails ? `${fails} check(s) did not pass` : 'all general feed checks passed');
process.exit(fails ? 1 : 0);
