// suite: Models Arena scores (its coding board read whole once a day, matched by exact name, shown and never ranked by)
// layer: L2
// covers: desk/bin/models-arena.mjs desk/bin/models-catalogue.mjs desk/bin/models-general.mjs desk/bin/models-owner.mjs desk/bin/models-routes.mjs desk/bin/desk-ui-models.mjs desk/bin/bounded-fetch.mjs
// Under a throwaway HOME with a fake fetch, so nothing reaches a network. The board's rows are eight real ones of Arena's
// dataset (fixtures/arena-agent-task-outcome.json: lmarena-ai/leaderboard-dataset, config agent_task_outcome, split latest,
// category code, read from Hugging Face's rows API on 2026-12-27, CC BY 4.0). Every coding index, speed and price is made up.
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-arena-');
const HOME = join(T, 'home'), CONFIG = join(HOME, '.config', 'desk');
mkdirSync(CONFIG, { recursive: true });
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_SUBSCRIPTIONS']) delete process.env[k];
const { FEEDS, readCatalogue, refresh } = await import('../desk/bin/models-catalogue.mjs');
const { matchBoard } = await import('../desk/bin/models-arena.mjs');
const { buildOnce } = await import('../desk/bin/models-routes.mjs');
const { importBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');
const { arenaGaps } = await import('../desk/bin/models-owner.mjs');
const { FLOWS, check, watchPlan } = await import('../desk/bin/promises.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const ARENA = 'arena-coding', GENERAL = 'artificial-analysis', HOUR = 3_600_000, DAY = 24 * HOUR;
const isoAt = (ms) => new Date(ms).toISOString();
const ROWS = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'arena-agent-task-outcome.json'), 'utf8'));
// The board of `rows` as the rows API gives it, `changed` some of row `i`'s fields.
const changed = (i, more) => ROWS.map((r, n) => (n === i ? { ...r, row: { ...r.row, ...more } } : r));
const pageOf = (rows, offset = 0, more = {}) => ({ features: [], rows: rows.slice(offset, offset + 100), num_rows_total: rows.length, num_rows_per_page: 100, partial: false, ...more });
const answer = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

// ---- what Desk holds: a snapshot of four models, and Artificial Analysis's list of three more
let now = Date.now();
writeFileSync(join(CONFIG, 'models-owner'), 'ben\n');
writeFileSync(join(CONFIG, 'artificial-analysis-key'), 'made-up-key\n', { mode: 0o600 });
const sourcesFile = join(modelsDir('ben'), 'sources.json');
const record = (...more) => { mkdirSync(modelsDir('ben'), { recursive: true }); writeFileSync(sourcesFile, JSON.stringify({ v: 1, sources: [{ id: GENERAL, url: FEEDS[GENERAL].url, licence: 'Example free terms', attribution: 'Example', rights_until: null }, ...more] })); };
record();
const known = (release, licence) => ({ publisher: 'glint', release, lifecycle: 'active', weights: licence ? 'open' : 'closed', licence });
const result = (release, figures, more = {}) => ({ publisher: 'glint', release, basis: 'independent', version: '2.1', harness: 'claude', harness_version: null, effort: 'high', missing: { harness_version: 'not_published' }, figures, ...more });
const scored = (release, index, usd) => result(release, [{ metric: 'coding_index', value: index, unit: 'points' }, { metric: 'cost_per_task', value: usd * 1e6, unit: 'micro', currency: 'USD' }, { metric: 'time_per_task', value: 600, unit: 'seconds' }]);
const fast = (release) => result(release, [{ metric: 'local_total_speed', value: 400, unit: 'tokens_per_second' }], { run: { host: 'M5 Ultra', build: '4-bit', agents: 8, context_per_agent: 16000, weights_gb: 60, context_gb: 12 } });
t('the made-up scores are taken', importBenchmarks('ben', JSON.stringify({ v: 1, source: { url: 'https://bench.example/', licence: 'Example terms', attribution: 'Bench', rights_until: null }, as_of: isoAt(now - DAY),
  models: [known('GPT-6.3 Astra', null), known('Lone 1', null), known('DeepSeek V4.1 Flash 1214', 'MIT'), known('Mistral 5 Nano', 'Mistral licence')],
  results: [scored('GPT-6.3 Astra', 50, 9), scored('Lone 1', 45, 1), scored('DeepSeek V4.1 Flash 1214', 40, 2), fast('Mistral 5 Nano')] }), { now }).coverage, { listed: 4, kept: 4, set_aside: 0 });
const listed = (n, name) => ({ id: `id-${n}`, name, release_date: '2026-12-01', model_creator: { name: 'Alibaba' }, pricing: null, performance: null, evaluations: null });
const LIST = [listed(1, 'Qwen4 35B A3B'), listed(2, 'Qwen4 35B A3B (xhigh)'), listed(3, 'Qwen3.8 27B (Low)'), listed(4, 'Qwen3.8-Flash-Next')];

// Both feeds, `board` giving Arena's answer for the page at `offset`, and what Arena was sent.
let board = (offset) => answer(pageOf(ROWS, offset));
const sent = [];
const feed = { clock: () => now, random: () => 0, sleep: async () => {}, fetch: async (url, init) => {
  if (url.startsWith(FEEDS[GENERAL].url)) return answer({ intelligence_index_version: 5, pagination: { page: 1, page_size: 9, total_pages: 1, has_more: false }, data: LIST });
  sent.push({ url, init });
  return board(Number(new URL(url).searchParams.get('offset')));
} };
const arena = () => readCatalogue('ben', { now }).find((s) => s.id === ARENA);
const read = async (query) => (await modelsRead('/api/models', query, now)).body;
const local = () => read('view=local&harness=any');
const rowIn = (body, release) => body.items.find((m) => m.release === release);
const source = async () => (await modelsRead('/api/sources', '', now)).body.items.find((s) => s.id === ARENA);

// ---- before any read
const ORDERS = ['balance', 'quality', 'cost', 'speed'];
const ranked = async () => JSON.stringify(await Promise.all(ORDERS.map((o) => read(`order=${o}&harness=any`))));
const [rankedBefore, before] = [await ranked(), await local()];
t('with no board kept the view credits none, and the sources say it was never read', [before.arena, before.items.map((m) => m.arena), await source().then((s) => [s.kind, s.status])], [null, [null, null], ['ratings', 'missing']]);

// ---- AC1, AC6: the daily run
const ran = await buildOnce({ day: '2026-12-27', feed });
t('AC1 the day\'s run reads the board and says of which day it is, with nothing set up for it', ran.lines.filter((l) => l.startsWith('Arena')), ['Arena: 8 coding scores read, from its board of 23 December 2026']);
t('AC1 it asks for the coding rows alone, with no key, and follows no redirect', [sent.map((s) => new URL(s.url).searchParams.get('where')), sent[0].init.headers, sent[0].init.redirect], [['"category"=\'code\''], { accept: 'application/json' }, 'manual']);
t('AC1 a model keeps its score, range, rank and the board\'s day', (({ name, organization, licence, score, low, high, rank, board_at }) => ({ name, organization, licence, score, low, high, rank, board_at }))(arena().rows.find((r) => r.name === 'Qwen3.8-27B')),
  { name: 'Qwen3.8-27B', organization: 'alibaba', licence: 'Apache 2.0', score: 1079.1390336486859, low: 1056.206009275455, high: 1102.0720580219167, rank: 60, board_at: '2026-12-23' });
t('AC6 the one name that is no model Desk holds is listed as not matched', ran.lines.filter((l) => l.includes('not matched')), ['  not matched to any of Desk\'s models: NVIDIA-Nemotron-3.5-Super-VL-120B-A12B (NVFP4)']);

// ---- AC2, AC3, AC4, AC8: the local view
const view = await local();
const shown = (m) => [m.release, m.weight_licence, m.coding_index, m.arena && [Math.round(m.arena.score), Math.round(m.arena.low), Math.round(m.arena.high), m.arena.rank]];
t('AC2 AC3 each open model Desk holds has a row, Arena\'s score beside any coding index', view.items.map(shown).sort(), [
  ['DeepSeek V4.1 Flash 1214', 'MIT', 40, [1194, 1157, 1230, 29]], ['Mistral 5 Nano', 'Mistral licence', null, [1080, 1044, 1116, 59]],
  ['Qwen3.8-27B', 'Apache 2.0', null, [1079, 1056, 1102, 60]], ['Qwen3.8-Flash-Next', 'qwen-community-1.0', null, [1102, 1080, 1124, 50]], ['Qwen4-35B-A3B', 'Apache 2.0', null, [1090, 1047, 1133, 55]]]);
t('AC2 one the snapshot does not hold says who made it, and is neither run nor tested', (({ publisher, weights, runnable, local: l }) => [publisher, weights, runnable, l.verdict])(rowIn(view, 'Qwen4-35B-A3B')), ['Alibaba', 'open', false, 'not_tested']);
t('AC4 one fast enough with an Arena score and no coding index does not pass', rowIn(view, 'Mistral 5 Nano').local.verdict, 'fast_no_score');
t('AC8 the view says whose board it is, under what licence and of which day', view.arena, { site: 'arena.ai', attribution: 'Arena', licence: 'CC BY 4.0', board_at: '2026-12-23' });
t('a filter such a model cannot be known to meet leaves it out', [(await read('view=local&runnable=true')).total, (await read('view=local&weights=closed')).total, (await read('view=local&weights=open')).total], [0, 0, 5]);

// ---- AC5: the ranks
t('AC5 every order of the Ranked view is as it was without the scores', await ranked() === rankedBefore, true);
t('AC5 and so is the order of the models the local view already had', view.items.filter((m) => rowIn(before, m.release)).map((m) => m.release), before.items.map((m) => m.release));

// ---- AC7: a board that cannot be read, or whose form has changed
const [items, good] = [JSON.stringify(view.items), (await source()).good_at];
const refused = async (name, answers, want, why) => {
  now += HOUR;
  board = answers;
  const got = await refresh('ben', ARENA, feed), after = await local(), said = await source();
  t(`AC7 ${name}: the last good scores stay with their day, and the sources say what failed`, [JSON.stringify(after.items) === items, after.arena?.board_at, said.status, said.code, said.good_at === good, got.why?.includes(why) ?? null], [true, '2026-12-23', ...want, true, why ? true : null]);
};
const whole = (rows, more) => (offset) => answer(pageOf(rows, offset, more));
await refused('Arena\'s data offline', () => answer('', 503), ['offline', 'http_refused'], 'page 1 could not be read (HTTP 503)');
now += HOUR;
await refused('an answer that is not JSON', () => answer('<html>'), ['failed', 'invalid_schema'], 'it is not JSON');
await refused('one of another shape', () => answer({ error: 'no such config' }), ['failed', 'invalid_schema'], 'it is not a page of rows');
await refused('part of a board', whole(ROWS, { partial: true }), ['failed', 'invalid_schema'], 'only part of the board');
await refused('rows missing', whole(ROWS, { num_rows_total: 9 }), ['failed', 'invalid_schema'], 'its number of rows does not add up');
await refused('one row in a changed form', whole(changed(6, { index_score: undefined, rating: 1079 })), ['failed', 'invalid_schema'], 'row 7 (Qwen3.8-27B) can\'t be read');
await refused('a score given as text', whole(changed(0, { index_score: '1518.9' })), ['failed', 'invalid_schema'], 'row 1 (GPT-6.3 Astra (Max)) can\'t be read');
await refused('a row of another category', whole(changed(1, { category: 'overall' })), ['failed', 'invalid_schema'], 'row 2 can\'t be read');
await refused('a board of two days', whole(changed(2, { leaderboard_publish_date: '2026-12-24' })), ['failed', 'invalid_schema'], 'given on different days');
await refused('one name twice', whole(changed(1, { model_name: 'GPT-6.3 Astra (Max)' })), ['failed', 'duplicate_record'], null);
board = whole(changed(0, { organization: null, license: '' }));
now += HOUR;
t('a row that names no maker or licence is still a score', [(await refresh('ben', ARENA, feed)).coverage.kept, (await source()).status], [8, 'ok']);
{
  const many = Array.from({ length: 130 }, (_, i) => ({ ...ROWS[0], row: { ...ROWS[0].row, model_name: `Glint ${i}`, rank: i + 1 } }));
  now += HOUR;
  sent.length = 0;
  board = whole(many);
  t('a board of more than one page is read to its end', [(await refresh('ben', ARENA, feed)).coverage.kept, sent.map((s) => new URL(s.url).searchParams.get('offset'))], [130, ['0', '100']]);
}
board = whole(ROWS);
now += HOUR;
await refresh('ben', ARENA, feed);
now += 3 * DAY;
t('AC7 a board no later read has confirmed is still shown, and said to be out of date', [JSON.stringify((await local()).items.map(shown)) === JSON.stringify(view.items.map(shown)), (await source()).status], [true, 'stale']);

// ---- the terms
record({ id: ARENA, url: FEEDS[ARENA].url, licence: 'Own terms', attribution: 'Arena Intelligence', rights_until: null });
now += HOUR;
await refresh('ben', ARENA, feed);
t('an entry of the person\'s own replaces the shipped terms', (({ attribution, licence }) => [attribution, licence])((await local()).arena), ['Arena Intelligence', 'Own terms']);
record({ id: ARENA, url: FEEDS[ARENA].url, licence: '', attribution: 'Arena', rights_until: null });
sent.length = 0;
const off = await refresh('ben', ARENA, feed), without = await local();
t('one with no licence stops the read and takes the scores off the screen', [off.code, sent.length, without.arena, without.items.map((m) => [m.release, m.arena]), (await source()).status], ['rights_missing', 0, null, [['Mistral 5 Nano', null], ['DeepSeek V4.1 Flash 1214', null]], 'refused']);
record();
t('once that entry is gone the scores are back, and the sources no longer say they are not shown', [(await local()).arena?.attribution, await source().then((s) => [s.status, s.code])], ['Arena Intelligence', ['stale', 'rights_changed']]);

// ---- the promise to read it daily
{
  const ATTEMPT = join(modelsDir('ben'), 'catalogue', `${ARENA}.attempt.json`), at = Date.now();
  const tried = (days) => { utimesSync(ATTEMPT, new Date(at - days * DAY), new Date(at - days * DAY)); return promised(); };
  const flows = [FLOWS.find((f) => f.id === 'models-arena')];
  const rows = () => check(flows, { dirs: {}, row: () => 'supervisor', live: { arenaGaps: () => arenaGaps(at) } }, at);
  const promised = () => rows()[0].state;
  const states = [tried(1), tried(3)];
  const raised = watchPlan(rows(), flows, { open: {} }, isoAt(at));
  tried(0);
  t('reads that stop for over two days are raised, and the next read settles it', [Object.keys(raised.open), watchPlan(rows(), flows, { open: raised.open }, isoAt(at + 1000)).clear.map((c) => c.flow)], [['models-arena'], ['models-arena']]);
  tried(3);
  writeFileSync(join(CONFIG, 'models-owner'), '\n');
  states.push(promised());
  writeFileSync(join(CONFIG, 'models-owner'), 'ben\n');
  rmSync(ATTEMPT);
  t('a read is owed every day, but not where no owner is named or before the first', [...states, promised()], ['ok', 'late', 'ok', 'ok']);
}

// ---- which model a name is
const row = (name, score = 1) => ({ name, score });
const match = (names, models, list = []) => { const got = matchBoard(names.map((n, i) => row(n, i)), models.map((release) => ({ id: release, release })), list.map(([name, creator]) => ({ name, creator }))); return [[...got.of].map(([id, r]) => [id, r.name]), got.others.map((o) => o.row.name), got.unmatched]; };
t('AC6 a name is matched but for its case, spaces, hyphens and effort, and one that only looks alike is not', match(['glint-9_Pro (High)', 'Glint 9', 'Glint 9 Pro Max', 'Glint 9.1 Pro'], ['Glint 9 Pro']), [[['Glint 9 Pro', 'glint-9_Pro (High)']], [], ['Glint 9', 'Glint 9 Pro Max', 'Glint 9.1 Pro']]);
t('AC6 of one model at two efforts the better score is its', match(['Glint 9 (Low)', 'Glint 9 (Max)'], ['Glint 9']), [[['Glint 9', 'Glint 9 (Max)']], [], []]);
t('AC6 a name two models have, or two makers use, is given to neither', match(['Glint 9', 'Kite 1'], ['Glint 9', 'glint-9'], [['Kite 1', 'A'], ['Kite 1', 'B']]), [[], [], ['Glint 9', 'Kite 1']]);
t('AC6 nor are releases of two years that share a day', match(['Glint-20251214', 'Glint-20261214'], ['Glint 1214']), [[], [], ['Glint-20251214', 'Glint-20261214']]);
t('AC6 nor is one of another year than the release Desk holds, in either list', [match(['Glint-20251214'], ['Glint 20261214']), match(['Glint-20251214'], [], [['Glint 20261214', 'A']]), match(['Glint-20261214'], ['Glint 20261214'])],
  [[[], [], ['Glint-20251214']], [[], [], ['Glint-20251214']], [[['Glint 20261214', 'Glint-20261214']], [], []]]);

console.log(fails ? `${fails} check(s) did not pass` : 'all Arena score checks passed');
process.exit(fails ? 1 : 0);
