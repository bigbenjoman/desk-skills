// suite: models benchmarks (licensed coding results kept as dated observations, and ranked only where they were measured alike)
// layer: L2
// covers: desk/bin/models-benchmarks.mjs desk/bin/models-store.mjs desk/bin/models-catalogue.mjs
// Every model, score and licence here is made up, under a throwaway HOME, and nothing reaches a network.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-benchmarks-');
const HOME = join(T, 'home');
mkdirSync(join(HOME, '.config', 'desk'), { recursive: true });
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: join(HOME, '.config', 'desk'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
const { compareResults, importBenchmarks, readBenchmarks, withdraw } = await import('../desk/bin/models-benchmarks.mjs');
const { importDocument, readCatalogue } = await import('../desk/bin/models-catalogue.mjs');
const { publish, readModels, snapshotProblems } = await import('../desk/bin/models-store.mjs');
const { parseSubscriptions } = await import('../desk/bin/logins.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-23T12:00:00Z');
const isoAt = (ms) => new Date(ms).toISOString();
const SOURCE = { url: 'https://bench.example.test/coding', licence: 'Example terms 1', attribution: 'Example Bench', rights_until: null };
const OPEN = { publisher: 'glint', release: 'glint-3', lifecycle: 'active', weights: 'open', licence: 'MIT' };
const CLOSED = { publisher: 'harbour', release: 'harbour-2', lifecycle: 'active', weights: 'closed', licence: null };
const fig = (metric, value, more = {}) => ({ metric, value, unit: { coding_index: 'points', cost_per_task: 'micro', time_per_task: 'seconds', tokens_per_task: 'tokens', local_total_speed: 'tokens_per_second' }[metric] ?? 'percent',
  ...(metric === 'cost_per_task' ? { currency: 'USD' } : {}), ...(value === null ? { missing: 'not_published' } : {}), ...more });
const three = (index, cost, time) => [fig('coding_index', index), fig('cost_per_task', cost), fig('time_per_task', time)];
const result = (model, effort, figures, more = {}) => ({ publisher: model.publisher, release: model.release, basis: 'independent', version: '4.1', harness: 'bench-agent', harness_version: '2.0', effort, figures, ...more });
const doc = (results, more = {}) => ({ v: 1, source: SOURCE, as_of: isoAt(T0 - DAY), models: [OPEN, CLOSED], results, ...more });

let owners = 0;
const desk = () => {
  const owner = `owner-${++owners}`, d = { owner, now: T0 };
  d.take = (x) => importBenchmarks(owner, typeof x === 'string' ? x : JSON.stringify(x), { now: d.now });
  d.read = () => readBenchmarks(owner, { now: d.now });
  d.all = () => Object.values(d.read().results).flat();
  d.model = (m) => d.read().models.find((x) => x.release === m.release);
  d.find = (m, effort, version = '4.1') => d.all().find((r) => r.release === m.release && r.effort === effort && r.version === version);
  d.files = () => { const dir = modelsDir(owner); return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort() : []; };
  return d;
};
const efforts = (m) => m.efforts.map((e) => [e.effort, e.state, e.coding_index?.value ?? null, e.cost_per_task?.value ?? null, e.time_per_task?.value ?? null]);

// ---- AC4, AC2: one model at several efforts
const a = desk();
const parts = [fig('coding_index.terminal', 41.5), fig('tokens_per_task', 90000, { token_class: 'cache_read' }), fig('tokens_per_task', 0, { token_class: 'cache_write' }), fig('tokens_per_task', 4000, { token_class: 'output' })];
const first = doc([
  result(OPEN, 'medium', three(50, 300000, 120)), result(OPEN, 'high', [...three(60, 900000, 300), ...parts]), result(OPEN, 'max', three(null, null, null)),
  result(CLOSED, 'high', three(70, 2000000, 200)),
]);
const took = a.take(first);
t('a licensed document is imported, with no snapshot there before it', [took.status, took.rev, took.coverage, took.set_aside], ['published', 1, { listed: 4, kept: 4, set_aside: 0 }, []]);
t('AC4 each effort keeps its own index, cost and time, and one with no result reads as not measured', efforts(a.model(OPEN)), [
  ['medium', 'measured', 50, 300000, 120], ['high', 'measured', 60, 900000, 300], ['max', 'not_measured', null, null, null]]);
{
  const r = a.find(OPEN, 'high');
  t('AC2 a result says its source, date, version, harness and effort', [r.source.site, r.source.url, r.source.licence, r.source.attribution, r.source.sha256 === took.sha256, r.as_of, r.version, r.harness, r.harness_version, r.effort],
    ['bench.example.test', SOURCE.url, 'Example terms 1', 'Example Bench', true, isoAt(T0 - DAY), '4.1', 'bench-agent', '2.0', 'high']);
  t('it keeps the parts of the index and the token mix, a zero the source gave with them', [r.figures['coding_index.terminal'].value, ['cache_read', 'cache_write', 'output'].map((k) => r.figures[`tokens_per_task.${k}`].value)], [41.5, [90000, 0, 4000]]);
  t('a cost is whole millionths of its currency', r.figures.cost_per_task, { value: 900000, unit: 'micro', currency: 'USD', missing: null });
}
t('AC3 a missing score says why and is no zero', a.find(OPEN, 'max').figures.coding_index, { value: null, unit: 'points', currency: null, missing: 'not_published' });
t('AC5 a model says whether its weights are open, and under which licence', [OPEN, CLOSED].map((m) => [a.model(m).weights, a.model(m).weight_licence]), [['open', 'MIT'], ['closed', null]]);
t('AC5 so does its record in the snapshot', readModels(a.owner, { now: T0 }).models.map((m) => m.weights), ['open', 'closed']);
{
  const files = a.files();
  t('the same document again changes nothing', [a.take(first).status, a.files()], ['unchanged', files]);
}

// ---- AC1: versions
a.now += DAY;
a.take(doc([result(CLOSED, 'high', three(35, 1500000, 100), { version: '5.0' })], { as_of: isoAt(T0) }));
{
  const got = compareResults([a.find(OPEN, 'high'), a.find(CLOSED, 'high', '5.0')]);
  t('AC1 results of two benchmark versions show the mismatch and have no rank', [got.comparable, got.differs.filter((d) => d.blocks), got.ranks], [false, [{ field: 'version', blocks: true, values: ['4.1', '5.0'] }], null]);
  const alike = compareResults([a.find(OPEN, 'medium'), a.find(OPEN, 'high'), a.find(CLOSED, 'high')]);
  t('results of one version are ranked figure by figure, the most points and the least cost and time first', [alike.comparable, alike.ranks.coding_index, alike.ranks.cost_per_task, alike.ranks.time_per_task], [true, [3, 2, 1], [1, 2, 3], [1, 3, 2]]);
  t('a figure not every one has is not ranked', alike.ranks['coding_index.terminal'], null);
  t('and their efforts are said to differ', alike.differs, [{ field: 'effort', blocks: false, values: ['medium', 'high', 'high'] }]);
  t('a score nobody published is not ranked', compareResults([a.find(OPEN, 'max'), a.find(OPEN, 'high')]).ranks.coding_index, null);
}
{
  const d = desk();
  const pair = (more, source = {}) => {
    d.take(doc([result(OPEN, 'low', three(10, 10, 10))]));
    d.take(doc([result(CLOSED, 'low', three(20, 20, 20), more)], { source: { ...SOURCE, ...source } }));
    const closed = d.all().filter((r) => r.release === CLOSED.release).find((r) => Object.entries({ basis: 'independent', version: '4.1', harness: 'bench-agent', ...more }).every(([k, v]) => k === 'missing' || k === 'figures' || r[k] === v) && r.source.url === (source.url ?? SOURCE.url));
    const got = compareResults([d.find(OPEN, 'low'), closed]);
    return [got.comparable, got.differs.filter((x) => x.blocks).map((x) => x.field)];
  };
  t('an estimate is not ranked against a benchmark', pair({ basis: 'estimate' }), [false, ['basis']]);
  t('nor a result of another harness', pair({ harness: 'other-agent' }), [false, ['harness']]);
  t('nor one whose version nobody gave', pair({ version: null, missing: { version: 'not_published' } }), [false, ['version']]);
  t('nor one of another source, whatever its version is called', pair({}, { url: 'https://other.example.test/coding' }), [false, ['source']]);
  const euro = desk();
  euro.take(doc([result(OPEN, 'low', three(10, 10, 10)), result(CLOSED, 'low', [fig('coding_index', 20), fig('cost_per_task', 5, { currency: 'EUR' })])]));
  const { ranks } = compareResults([euro.find(OPEN, 'low'), euro.find(CLOSED, 'low')]);
  t('costs in two currencies are not ranked, and their scores still are', [ranks.cost_per_task, ranks.coding_index], [null, [2, 1]]);
}
{
  const d = desk();
  d.take(doc([result(OPEN, 'high', three(99, 1, 1), { basis: 'estimate' }), result(OPEN, 'high', three(88, 2, 2), { basis: 'provider' }), result(CLOSED, 'high', three(77, 3, 3), { basis: 'provider' })]));
  t('provider figures and estimates are kept apart, and a model with no more is unqualified', [Object.entries(d.read().results).map(([k, v]) => [k, v.length]), d.read().unqualified.length], [[['provider', 2], ['independent', 0], ['estimate', 1], ['unstated', 0]], 2]);
  t('an estimate does not stand in for a figure somebody measured', efforts(d.model(OPEN)), [['high', 'measured', 88, 2, 2]]);
  d.take(doc([result(OPEN, 'high', three(55, 4, 4))], { as_of: isoAt(T0 - 2 * DAY) }));
  t('nor a provider\'s own for an independent one, which qualifies the model', [efforts(d.model(OPEN)), d.read().unqualified], [[['high', 'measured', 55, 4, 4]], [d.model(CLOSED).id]]);
}

{
  const d = desk(), estimate = { basis: 'estimate' };
  d.take(doc([result(OPEN, 'high', three(99, 1, 1), estimate), result(CLOSED, 'high', three(98, 1, 1), estimate), result(OPEN, 'low', three(97, 1, 1), estimate), result(OPEN, 'low', [fig('cost_per_task', 7)])]));
  t('an effort only an estimate gives is not measured, and an estimate\'s index does not hide what an independent one measured', efforts(d.model(OPEN)), [['low', 'measured', null, 7, null], ['high', 'not_measured', null, null, null]]);
  t('two estimates are not ranked', compareResults([OPEN, CLOSED].map((m) => d.find(m, 'high'))).ranks, null);
}

// ---- AC3: what a later reading leaves out
{
  const n = a.all().length;
  a.now += DAY;
  a.take(doc([result(OPEN, 'high', three(null, null, null))], { as_of: isoAt(T0 + DAY), models: [] }));
  t('AC3 a later reading with no score leaves the earlier one as it was', [a.all().length, efforts(a.model(OPEN))[1], a.all()[0].figures.coding_index.value], [n + 1, ['high', 'measured', 60, 900000, 300], null]);
  a.take(doc([result(OPEN, 'high', three(61, 900000, 300))]));
  const high = readModels(a.owner, { now: a.now }).observations.filter((o) => o.value === 61);
  t('the same date again corrects it, as the same record at a raised version', [a.all().length, efforts(a.model(OPEN))[1][2], high.map((o) => o.version)], [n + 1, 61, [2]]);
}
const SUBS = parseSubscriptions(['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| codex | default | ~/.codex | default |', ''].join('\n'));
{
  const d = desk();
  const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, rec = (n, fields) => ({ id: uid(n), version: 1, owner: d.owner, captured_at: isoAt(T0), ...fields });
  const s = { v: 1, owner: d.owner, aliases: [], pools: [], entitlements: [], windows: [],
    models: [rec(1, { publisher: 'glint', release: 'glint-3', weight_licence: null, lifecycle: 'active', missing: { weight_licence: 'not_published' } })],
    routes: [rec(2, { model_id: uid(1), provider: 'openai', path: 'glint-3', harness: 'codex', harness_version: '1', effort: 'low', tools: [], context: 1, region: 'eu' })],
    observations: [rec(3, { model_id: uid(1), route_id: uid(2), source: { url: 'https://example.test/old', sha256: 'a'.repeat(64), licence: 'CC-BY-4.0' }, as_of: isoAt(T0), harness: 'codex', effort: 'low', metric: 'coding_index', metric_version: '1', value: 9, unit: 'points',
      currency: null, token_class: null, tier: null, missing: { currency: 'not_applicable', token_class: 'not_applicable', tier: 'not_applicable' } })] };
  t('an observation from before these fields is still sound', publish(d.owner, s, { subs: SUBS, now: T0 }), { rev: 1, problems: [] });
  t('it reads with no word of whose it is, and its model\'s weights as unknown', [d.read().results.unstated.length, d.model(OPEN).weights], [1, 'unknown']);
  d.take(doc([result(OPEN, 'high', three(60, 1, 1))]));
  t('an import keeps the model\'s id and fills in weights it did not know', [d.model(OPEN).id, d.model(OPEN).weights, d.model(OPEN).weight_licence], [uid(1), 'open', 'MIT']);
  const conflict = d.take(doc([result(OPEN, 'max', three(1, 1, 1)), result(CLOSED, 'max', three(1, 1, 1))], { models: [{ ...OPEN, weights: 'closed', licence: null }, CLOSED] }));
  t('one that says otherwise of weights already known is set aside with its results', [conflict.set_aside, d.model(OPEN).weights], [[{ in: 'models', index: 0, code: 'weights_conflict' }, { in: 'results', index: 0, code: 'unknown_model' }], 'open']);

  const catalogue = { v: 1, source: { id: 'list', provider: 'openai', url: 'https://example.test/list', licence: 'CC-BY-4.0', attribution: 'Example', rights_until: null }, as_of: isoAt(T0), effective_from: isoAt(T0), effective_to: isoAt(T0 + 9 * DAY) };
  const row = (path) => ({ path, currency: null, input: null, output: null, cache_read: null, cache_write: null, missing: Object.fromEntries(['currency', 'input', 'output', 'cache_read', 'cache_write'].map((f) => [f, 'not_published'])) });
  const results = d.all();
  importDocument(d.owner, JSON.stringify({ ...catalogue, rows: [row('glint-3')] }), { now: T0 });
  importDocument(d.owner, JSON.stringify({ ...catalogue, rows: [row('other')] }), { now: T0 + 1 });
  t('AC3 a route its catalogue stops listing is held, and every result stands', [readCatalogue(d.owner, { now: T0 + 2 })[0].gone, readModels(d.owner, { now: T0 + 2 }).routes[0].held.includes('not_listed'), d.all()], [['glint-3'], true, results]);
  const file = JSON.parse(readFileSync(join(modelsDir(d.owner), 'current.json'), 'utf8')).file;
  const { snapshot } = JSON.parse(readFileSync(join(modelsDir(d.owner), file), 'utf8'));
  t('a snapshot that drops the route and what was measured on it is published', publish(d.owner, { ...snapshot, routes: [], observations: snapshot.observations.filter((o) => !o.route_id) }, { subs: SUBS, now: T0 }).problems, []);
  const old = d.read().results.unstated[0];
  t('AC3 a retired route\'s result is still there as it was, held', [old.figures.coding_index.value, old.held, efforts(d.model(OPEN))[0]], [9, ['retired'], ['low', 'not_measured', null, null, null]]);
}

// ---- AC6: local runs
{
  const d = desk();
  const run = { host: 'Example Mac, 256 GB', build: '4-bit', agents: 8, context_per_agent: 64000, weights_gb: 120, context_gb: 40 };
  const local = (speed, more = {}) => result(OPEN, null, [fig('local_total_speed', speed)], { run: { ...run, ...more }, missing: { effort: 'not_applicable' } });
  t('AC6 local runs are imported', d.take(doc([local(200), local(null, { agents: 16 }), local(90, { agents: 4, context_gb: null })])).coverage.kept, 3);
  const by = (agents) => d.all().find((r) => r.run.agents === agents);
  t('AC6 one keeps its memory, build, agents, context, host, total speed and source', [by(8).run, by(8).figures.local_total_speed.value, by(8).source.url], [{ ...run, memory_gb: 160 }, 200, SOURCE.url]);
  t('AC6 a missing speed stays missing, and so does memory not wholly known', [by(16).figures.local_total_speed, by(4).run.memory_gb], [{ value: null, unit: 'tokens_per_second', currency: null, missing: 'not_published' }, null]);
  t('a local run is no effort of its model\'s', [d.model(OPEN).efforts, d.model(OPEN).local.length], [[], 3]);
  const got = compareResults([by(8), by(4)]);
  t('runs of different numbers of agents are not ranked', [got.differs.filter((x) => x.blocks).map((x) => x.field), got.ranks], [['agents'], null]);

  const e = desk(), twice = doc([local(200, { preset: 'exact', row: 'r1' }), local(210, { preset: 'exact', row: 'r2' }), { ...local(190, { row: 'r3' }), as_of: isoAt(T0 - 5 * DAY) }]);
  t('DS-2043 two runs of one test are two results by their source\'s id, and one may give a date of its own', [e.take(twice).coverage.kept, e.all().map((r) => [r.run.row, r.as_of]).sort()],
    [3, [['r1', isoAt(T0 - DAY)], ['r2', isoAt(T0 - DAY)], ['r3', isoAt(T0 - 5 * DAY)]]]);
  t('DS-2043 a date to come, or a run field nobody knows, sets a result aside', e.take(doc([local(1), { ...local(2), as_of: isoAt(T0 + DAY) }, local(3, { note: 'x' }), local(4, { preset: '' })])).set_aside.map((s) => s.code), ['invalid_date', 'invalid_run', 'invalid_run']);
}

// ---- refusals
const b = desk();
b.take(doc([result(OPEN, 'high', three(60, 1, 1))]));
const kept = b.files();
const good = [result(OPEN, 'low', three(1, 1, 1))];
const cases = {
  'no licence': [doc(good, { source: { ...SOURCE, licence: '' } }), 'rights_missing'],
  'no attribution': [doc(good, { source: { ...SOURCE, attribution: null } }), 'rights_missing'],
  'no word on when its rights end': [doc(good, { source: { ...SOURCE, rights_until: undefined } }), 'rights_missing'],
  'rights that have ended': [doc(good, { source: { ...SOURCE, rights_until: isoAt(T0) } }), 'rights_expired'],
  'an address that is not https': [doc(good, { source: { ...SOURCE, url: 'http://bench.example.test' } }), 'invalid_schema'],
  'a date to come': [doc(good, { as_of: isoAt(T0 + 1) }), 'invalid_schema'],
  'a field nobody knows': [doc(good, { note: 'x' }), 'invalid_schema'],
  'text that is not JSON': ['{', 'invalid_schema'],
  'too much of it': [' '.repeat(5 * 1024 * 1024 + 1), 'response_too_large'],
  'one result twice': [doc([good[0], good[0]]), 'duplicate_record'],
  'one model twice': [doc(good, { models: [OPEN, OPEN] }), 'duplicate_record'],
  'no sound result': [doc([result(OPEN, 'low', [])]), 'no_valid_rows'],
};
for (const [name, [input, code]] of Object.entries(cases)) t(`a document with ${name} is refused, and changes nothing`, [b.take(input).code, b.files()], [code, kept]);
const faults = {
  zero_value: { figures: three(1, 0, 1) }, invalid_value: { figures: three(1, 0.5, 1) }, missing_reason: { figures: [fig('coding_index', null, { missing: undefined })] }, unknown_metric: { figures: [fig('elo', 1)] },
  invalid_unit: { figures: [fig('time_per_task', 1, { unit: 'ms' })] }, invalid_currency: { figures: [fig('cost_per_task', 1, { currency: undefined })] }, invalid_token_class: { figures: [fig('tokens_per_task', 1)] },
  run_mismatch: { figures: [fig('local_total_speed', 1)] }, invalid_run: { run: { agents: 8 } }, duplicate_figure: { figures: [fig('coding_index', 1), fig('coding_index', 2)] },
  invalid_basis: { basis: 'rumour' }, invalid_field: { effort: 'High' }, unknown_field: { note: 'x' }, unknown_model: { release: 'nobody' },
};
for (const [code, more] of Object.entries(faults)) {
  const d = desk();
  t(`a result with ${code} is set aside, and the rest kept`, [d.take(doc([result(OPEN, 'max', three(2, 2, 2)), { ...good[0], ...more }])).set_aside, d.all().length], [[{ in: 'results', index: 1, code }], 1]);
}
{
  const d = desk(), marked = (caveat) => doc([result(OPEN, 'max', [fig('coding_index', 30), fig('cost_per_task', 5, { caveat })])]);
  t('DS-1885 a figure its source marks with a caveat keeps it, and the ones beside it have none', [d.take(marked(true)).status, d.all()[0].figures.cost_per_task.caveat, d.all()[0].figures.coding_index.caveat ?? null], ['published', true, null]);
  t('DS-1885 a caveat is true or it is not given', d.take(marked('see note')).code, 'no_valid_rows');
}
t('a harness nobody named needs its reason', desk().take(doc([{ ...good[0], harness: null }])).set_aside, [{ in: 'results', index: 0, code: 'missing_reason' }]);
{
  const d = desk();
  t('a model of a lifecycle nobody knows is set aside with its results, and the rest kept', [d.take(doc([result(OPEN, 'low', three(1, 1, 1)), result(CLOSED, 'low', three(1, 1, 1))], { models: [{ ...OPEN, lifecycle: 'beta' }, CLOSED] })).set_aside, d.all().length],
    [[{ in: 'models', index: 0, code: 'invalid_lifecycle' }, { in: 'results', index: 0, code: 'unknown_model' }], 1]);
}
t('open weights need their licence named', desk().take(doc(good, { models: [{ ...OPEN, licence: 'unknown' }] })).set_aside[0], { in: 'models', index: 0, code: 'weight_licence' });

// ---- rights that end, and a document taken back out
{
  const d = desk();
  const { sha256 } = d.take(doc([result(OPEN, 'high', three(60, 1, 1)), result(CLOSED, 'high', three(70, 2, 2))], { source: { ...SOURCE, rights_until: isoAt(T0 + DAY) } }));
  const pair = () => compareResults([d.find(OPEN, 'high'), d.find(CLOSED, 'high')]);
  t('while its rights stand its results are ranked', pair().ranks.coding_index, [2, 1]);
  d.now += DAY;
  t('once they end they are held, not measured and not ranked, still shown', [d.find(OPEN, 'high').held, efforts(d.model(OPEN)), pair().ranks, d.all().length], [['rights_expired'], [['high', 'not_measured', null, null, null]], null, 2]);
  d.now = T0;
  t('a document can be taken back out', withdraw(d.owner, sha256, { now: T0 }), { rev: 2, withdrawn: 6 });
  t('what it said is kept, held, and qualifies nothing', [d.all().map((r) => r.held), d.find(OPEN, 'high').figures.coding_index.value, efforts(d.model(OPEN)), pair().ranks, d.read().unqualified.length], [[['retired'], ['retired']], 60, [['high', 'not_measured', null, null, null]], null, 2]);
  t('one that gave nothing in force is said', throws(() => withdraw(d.owner, sha256, { now: T0 })), `no result in force came from ${sha256}`);
  d.take(doc([result(OPEN, 'high', three(60, 1, 1))], { source: { ...SOURCE, rights_until: isoAt(T0 + DAY) } }));
  t('imported again it is the same record, in force', [d.find(OPEN, 'high').held, d.all().length], [[], 2]);
}
{
  const d = desk();
  const a1 = d.take(doc([result(OPEN, 'low', three(50, 1, 1)), result(OPEN, 'high', three(60, 1, 1))]));
  withdraw(d.owner, a1.sha256, { now: T0 });
  const b1 = d.take(doc([result(OPEN, 'low', three(50, 1, 1)), result(OPEN, 'high', three(61, 1, 1))]));
  t('a corrected document that puts withdrawn figures back takes them all out again when it is withdrawn', [withdraw(d.owner, b1.sha256, { now: T0 }).withdrawn, d.all().map((r) => r.held)], [6, [['retired'], ['retired']]]);
}
{
  const d = desk();
  const ending = { source: { ...SOURCE, rights_until: isoAt(T0 + DAY) } };
  const one = d.take(doc([result(OPEN, 'high', three(60, 1, 1)), result(CLOSED, 'high', three(70, 2, 2))], ending));
  d.now += 1;
  const two = d.take(doc([result(OPEN, 'high', [fig('coding_index', 61)]), result(CLOSED, 'high', [fig('coding_index', 71)])], { source: { ...SOURCE, rights_until: isoAt(T0 + 9 * DAY) } }));
  d.now = T0 + 2 * DAY;
  const r = d.find(OPEN, 'high'), { ranks } = compareResults([r, d.find(CLOSED, 'high')]);
  t('a result two documents made says both, and once one\'s rights end its figures alone are out of use', [r.held, r.documents, r.figures.coding_index.lapsed ?? false, r.figures.cost_per_task.lapsed, efforts(d.model(OPEN)), ranks.coding_index, ranks.cost_per_task],
    [[], [one.sha256, two.sha256], false, true, [['high', 'measured', 61, null, null]], [2, 1], null]);
}
{
  const d = desk();
  d.take(doc([result(OPEN, 'high', three(60, 1, 1))]));
  const { snapshot } = JSON.parse(readFileSync(join(modelsDir(d.owner), JSON.parse(readFileSync(join(modelsDir(d.owner), 'current.json'), 'utf8')).file), 'utf8'));
  publish(d.owner, { ...snapshot, models: [], observations: [] }, { subs: parseSubscriptions(''), now: T0 });
  const got = d.take(doc([result(CLOSED, 'high', three(1, 1, 1))], { models: [{ ...OPEN, weights: 'closed', licence: null }, CLOSED] }));
  t('a retired model whose weights a document disputes is set aside and stays retired', [got.set_aside, readModels(d.owner, { now: T0 }).models.map((m) => m.release)], [[{ in: 'models', index: 0, code: 'weights_conflict' }], ['harbour-2']]);
}
t('a snapshot with a basis or run nobody knows is refused', (() => {
  const { observations: [o], models } = readModels(b.owner, { now: T0 });
  const s = { v: 1, owner: b.owner, models: models.map(({ weights, ...m }) => m), aliases: [], routes: [], pools: [], entitlements: [], windows: [], observations: [{ ...o, basis: 'rumour', run: {} }] };
  return snapshotProblems(s, b.owner).map((p) => [p.code, p.detail]);
})(), [['invalid_field', 'basis'], ['invalid_field', 'run']]);

// ---- the command line
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'models-benchmarks.mjs');
const run = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, r.stdout.trim()]; };
writeFileSync(join(T, 'good.json'), JSON.stringify(doc([result(OPEN, 'high', three(60, 1, 1)), result(CLOSED, 'high', three(70, 2, 2)), result(CLOSED, 'low', three(70, 2, 2), { version: '5.0' })], { as_of: '2026-01-01T00:00:00Z' })));
writeFileSync(join(T, 'bad.json'), JSON.stringify(doc(good, { source: { ...SOURCE, licence: '' }, as_of: '2026-01-01T00:00:00Z' })));
const [status, printed] = run('import', join(T, 'good.json'), '--owner', 'solo');
t('import takes a document', [status, JSON.parse(printed).coverage], [0, { listed: 3, kept: 3, set_aside: 0 }]);
t('and exits 1 on one with no licence', run('import', join(T, 'bad.json'), '--owner', 'solo'), [1, '{"status":"rejected","code":"rights_missing"}']);
const shown = JSON.parse(run('show', '--owner', 'solo')[1]).results.independent;
const idOf = (release, effort) => shown.find((r) => r.release === release && r.effort === effort).id;
const compared = (...ids) => { const [code, out] = run('compare', ...ids, '--owner', 'solo'); return [code, JSON.parse(out).ranks?.coding_index ?? null]; };
t('compare ranks results measured alike', compared(idOf('glint-3', 'high'), idOf('harbour-2', 'high')), [0, [2, 1]]);
t('and exits 1 with no rank for two versions', compared(idOf('glint-3', 'high'), idOf('harbour-2', 'low')), [1, null]);
t('withdraw says what it took out', run('withdraw', JSON.parse(printed).sha256, '--owner', 'solo'), [0, '9 figures taken out of force in revision 2, kept as history']);
t('a result nobody has fails, and one alone or no owner is a usage error', [run('compare', 'x', 'y', '--owner', 'solo')[0], run('compare', 'x', '--owner', 'solo')[0], run('show')[0]], [1, 2, 2]);

console.log(fails ? `${fails} FAILED` : 'all models benchmarks checks passed');
process.exit(fails ? 1 : 0);
