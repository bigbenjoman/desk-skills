// suite: models scores (one command imports a saved reading under the day it was read, and the Models reads date it by that day)
// layer: L2
// covers: desk/bin/models-scores.mjs desk/bin/models-benchmarks.mjs desk/bin/desk-ui-models.mjs
// Every model, score and licence here is made up, under a throwaway HOME, and nothing reaches a network.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-scores-');
const HOME = join(T, 'home'), CONFIG = join(HOME, '.config', 'desk');
mkdirSync(CONFIG, { recursive: true });
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
const { refreshGeneral, refreshScores, reportOf } = await import('../desk/bin/models-scores.mjs');
const { importBenchmarks, readBenchmarks, withdraw } = await import('../desk/bin/models-benchmarks.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const NOW = Date.parse('2026-12-26T14:24:00Z');
const row = (model, effort, score, usd, min, more = {}) => ({ harness: 'Claude Code', model, effort, score, usd, flag: false, min, hours: false, ...more });
const TERMS = { terms: 'Example terms', attribution: 'Example Analysis' };
const KNOWN = [{ model: 'Glint 3', publisher: 'Glint', weights: 'open', licence: 'MIT' }, { model: 'Harbour 2', publisher: 'Harbour', weights: 'closed' }];
const READING = [row('Glint 3', 'high', 60, 1.64, 14.9), row('Glint 3', 'max', 62, 10.92, 66, { hours: true }), row('Harbour 2', 'xhigh', 70, 2.5, 8.7, { harness: 'Codex', flag: true })];

let owners = 0;
const desk = () => {
  const owner = `owner-${++owners}`;
  const d = { owner };
  d.refresh = (rows, given = {}, now = NOW) => refreshScores(owner, typeof rows === 'string' ? rows : JSON.stringify(rows), { date: '2026-12-23', ...given }, { now });
  d.all = (now = NOW) => readBenchmarks(owner, { now }).results.independent;
  d.find = (release, effort, day = '2026-12-23') => d.all().find((r) => r.release === release && r.effort === effort && r.as_of.startsWith(day));
  d.files = () => { const dir = modelsDir(owner); return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort() : []; };
  return d;
};
const figures = (r) => ['coding_index', 'cost_per_task', 'time_per_task'].map((k) => r.figures[k].value);
// A desk that holds READING, read on 23 December, with both its models known.
const full = () => { const d = desk(); d.refresh(READING, { ...TERMS, details: KNOWN }); return d; };

// ---- AC5: whose terms
{
  const d = desk();
  t('AC5 with no terms or credit recorded it is refused, naming both', d.refresh(READING, { details: KNOWN }), { status: 'refused', why: 'no usage terms (--terms) or attribution (--attribution) are recorded for these scores, and none was given' });
  t('AC5 and with one given it names the other', d.refresh(READING, { details: KNOWN, terms: 'Example terms' }).why, 'no attribution (--attribution) is recorded for these scores, and none was given');
  t('AC5 terms that name none are no terms', d.refresh(READING, { details: KNOWN, ...TERMS, terms: 'unknown' }).why, 'no usage terms (--terms) are recorded for these scores, and none was given');
  t('AC5 and nothing is written', d.files(), []);
}

// ---- AC1, AC6: an import
{
  const d = full();
  const next = d.refresh([row('Glint 3', 'high', 61, 1.5, 15), row('Harbour 2', 'xhigh', 71, 2.4, 8)], { date: '2026-12-25' });
  t('AC1 a reading of models Desk knows is imported with its date alone', [next.status, next.took, next.changed, next.left, next.as_of], ['taken', 2, 2, [], '2026-12-25T00:00:00Z']);
  const r = d.find('Harbour 2', 'xhigh');
  t('a cost is whole millionths, a time seconds, and the flag marks its cost', [figures(r), r.figures.cost_per_task.currency, r.figures.cost_per_task.caveat, r.figures.coding_index.caveat ?? null], [[70, 2500000, 522], 'USD', true, null]);
  t('min is minutes whatever hours says', d.find('Glint 3', 'max').figures.time_per_task.value, 3960);
  t('each result names its benchmark version, harness and source', [r.version, r.harness, d.find('Glint 3', 'high').harness, r.source.site, r.source.licence, r.source.attribution], ['2.1', 'codex', 'claude', 'artificialanalysis.ai', 'Example terms', 'Example Analysis']);
  t('AC1 the command says how many it took and left out', reportOf(next), ['Took 2 results and left out 0.', 'Read on 25 December 2026. Coding Agent Index v2.1.']);
}
{
  const d = desk();
  const { usd, effort, ...bare } = row('Harbour 2', 'high', 50, 1, 10);
  t('AC6 results with no cost and no effort are imported', d.refresh([row('Glint 3', 'high', 60, null, 10, { flag: true }), bare], { ...TERMS, details: KNOWN }).took, 2);
  const [none, least] = [d.find('Glint 3', 'high'), d.find('Harbour 2', null)];
  t('AC6 and each gap reads as missing', [none.figures.cost_per_task.value, none.figures.cost_per_task.missing, least.effort, least.missing.effort, least.figures.cost_per_task.missing], [null, 'not_published', null, 'not_published', 'not_published']);
}

// ---- AC2, AC3: a model Desk does not know enough of
{
  const d = full(), more = [...READING, row('Nova 1.5', 'high', 55, 1, 10), row('Nova 1.5', 'max', 57, 2, 20)];
  const got = d.refresh(more);
  t('AC2 it is left out by name with what is missing, and the rest stand', [got.status, got.took, got.left], ['unchanged', 3, [{ model: 'Nova 1.5', results: 2, missing: ['publisher', 'weights (open or closed)'] }]]);
  t('AC2 and the command says so and what to add', reportOf(got).slice(2), ["Left out Nova 1.5 (2 results). Desk doesn't know its publisher or its weights (open or closed).", 'To take what was left out, run the command again and add:',
    "  --model 'Nova 1.5' --publisher '<publisher>' --weights closed (or --weights open --licence '<licence>')"]);
  t('AC2 open weights need their licence', d.refresh(more, { details: [{ model: 'Nova 1.5', publisher: 'Nova', weights: 'open' }] }).left[0].missing, ['open-weight licence']);
  const taken = d.refresh(more, { details: [{ model: 'nova-1.5', publisher: 'Nova', weights: 'open', licence: 'Apache-2.0' }] });
  t('AC3 once they are given its results are imported, and the others are not touched', [taken.status, taken.took, taken.changed, taken.left, d.find('Nova 1.5', 'max').version], ['taken', 5, 2, [], '2.1']);
  t('AC3 and the command says which were new', reportOf(taken)[0], 'Took 5 results and left out 0. New or changed: 2. Already in force: 3.');
  t('AC3 a later reading needs none of it', d.refresh([row('Nova 1.5', 'high', 58, 1, 10)], { date: '2026-12-26' }).took, 1);
  const files = d.files();
  t('details that dispute what Desk holds are refused', [d.refresh(more, { details: [{ model: 'Nova 1.5', weights: 'closed' }] }).why, d.files()], ['Desk already holds Nova 1.5 as open weights under Apache-2.0', files]);
}
{
  const d = desk();
  const mixed = d.refresh([...READING, row('Nova 1.5', 'high', 55, 1, 10)], { ...TERMS, details: KNOWN });
  t('AC2 a first import takes the models it can', [mixed.status, mixed.took, mixed.left.map((l) => l.model)], ['taken', 3, ['Nova 1.5']]);
  t('with every model left out nothing is taken', [desk().refresh(READING, TERMS)].map((g) => [g.status, g.took, reportOf(g)[0]]), [['none', 0, 'Took no results and left out 3. The scores in force are unchanged.']]);
}

// ---- AC4: refusals
{
  const d = full(), files = d.files();
  const one = (more) => [{ ...READING[0], ...more }];
  const cases = {
    'no date': [READING, { date: undefined }, 'it needs the day the scores were read, as --date YYYY-MM-DD'],
    'a day there is not': [READING, { date: '2026-02-30' }, '--date is not a date, as in 2026-12-23: "2026-02-30"'],
    'a date in the future': [READING, { date: '2026-12-27' }, '27 December 2026 is in the future'],
    'an unknown field': [one({ rank: 1 }), {}, 'result 1 has a field Desk doesn\'t know, "rank"'],
    'no model': [one({ model: '' }), {}, 'result 1 names no model'],
    'a score in words': [one({ score: '60' }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, score: "60"'],
    'a cost below nothing': [one({ usd: -1 }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, usd: -1'],
    'a cost of nothing': [one({ usd: 0 }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, usd: 0'],
    'no time at all': [one({ min: 0 }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, min: 0'],
    'an effort in a sentence': [one({ effort: 'very high' }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, effort: "very high"'],
    'a flag that is neither': [one({ flag: 'maybe' }), {}, 'result 1 (Glint 3) has a value that isn\'t valid, flag: "maybe"'],
    'one result twice': [[READING[0], READING[0]], {}, 'result 2 gives Glint 3 at high a second time'],
    'text that is not JSON': ['{', {}, 'the reading is not JSON'],
    'something other than a list': [{ results: [] }, {}, 'the reading is not a list of results'],
    'details of a model it does not have': [READING, { details: [{ model: 'Nobody' }] }, 'the reading has no model called Nobody'],
    'terms that have ended': [READING, { ...TERMS, rights_until: '2026-12-25' }, 'the usage terms ended on 25 December 2026. Give the ones now in force with --terms'],
  };
  for (const [name, [rows, given, why]] of Object.entries(cases)) t(`AC4 a reading with ${name} is refused, says why, and changes nothing`, [d.refresh(rows, given), JSON.stringify(d.files()) === JSON.stringify(files)], [{ status: 'refused', why }, true]);
}

// ---- AC7: the same reading again
{
  const d = full(), files = d.files(), again = d.refresh(READING, {}, NOW + 1000);
  t('AC7 the same reading again changes nothing and says so', [again.status, reportOf(again)[0], d.files()], ['unchanged', 'Nothing changed. The 3 results it could take are already in force. Left out 0.', files]);
  t('one figure corrected is the one result written', [d.refresh([{ ...READING[0], score: 61 }, ...READING.slice(1)]).changed, d.find('Glint 3', 'high').figures.coding_index.value, d.all().length], [1, 61, 3]);
  t('new terms are kept with the results', [d.refresh(READING, { terms: 'Newer terms' }).status, d.find('Glint 3', 'max').source.licence], ['taken', 'Newer terms']);
}
{
  // The same day's scores written by hand: another time of day, other spellings, a time rounded and no cost named.
  const d = desk();
  const fig = (metric, value, unit, more = {}) => ({ metric, value, unit, ...more });
  const doc = { v: 1, source: { url: 'https://artificialanalysis.ai/agents/coding', licence: 'By hand', attribution: 'Example Analysis', rights_until: null }, as_of: '2026-12-23T10:38:00Z', models: [{ publisher: 'Glint', release: 'Glint 3', lifecycle: 'active', weights: 'open', licence: 'MIT' }],
    results: [['high', [fig('coding_index', 60, 'points'), fig('cost_per_task', 1640000, 'micro', { currency: 'USD' }), fig('time_per_task', 523, 'seconds')]], ['max', [fig('coding_index', 62, 'points'), fig('time_per_task', 3960, 'seconds')]]].map(([effort, its]) => (
      { publisher: 'Glint', release: 'Glint 3', basis: 'independent', version: 'v2.1', harness: 'Claude Code', harness_version: null, effort, figures: its, missing: { harness_version: 'not_observed' } })) };
  importBenchmarks(d.owner, JSON.stringify(doc), { now: NOW });
  const rows = [row('Glint 3', 'high', 60, 1.64, 8.71), row('Glint 3', 'max', 62, null, 66)];
  t('a set written by hand for the same day is known as the same reading, but for the cost it left out, now said to be missing', [d.refresh(rows).changed, d.all().length, d.find('Glint 3', 'max').figures.cost_per_task.missing], [1, 2, 'not_published']);
  t('AC7 and then nothing changes', [d.refresh(rows).status, d.all().length], ['unchanged', 2]);
  t('and a correction to it is made in its place, under its own time and spellings', [d.refresh([rows[0], { ...rows[1], score: 63 }]).changed, d.all().length, d.find('Glint 3', 'max').as_of, d.find('Glint 3', 'max').harness], [1, 2, '2026-12-23T10:38:00Z', 'Claude Code']);
  t('a later reading goes by its source, version and harness too', [d.refresh([rows[0]], { date: '2026-12-25' }).took, ...['harness', 'version'].map((k) => d.find('Glint 3', 'high', '2026-12-25')[k]), d.find('Glint 3', 'high', '2026-12-25').source.url], [1, 'Claude Code', 'v2.1', doc.source.url]);
  importBenchmarks(d.owner, JSON.stringify({ ...doc, source: { ...doc.source, url: 'https://artificialanalysis.ai/', licence: 'Later' }, as_of: '2026-12-26T08:00:00Z' }), { now: NOW + 1000 });
  const held = d.all().length, high = () => d.find('Glint 3', 'high');
  t('a correction to an earlier day keeps that day\'s address, under the terms recorded last', [d.refresh([{ ...rows[0], score: 59 }], {}, NOW + 2000).changed, d.all().length === held, figures(high())[0], high().source.url, high().source.licence], [1, true, 59, doc.source.url, 'Later']);
  for (const sha of new Set(d.all().flatMap((r) => r.documents))) withdraw(d.owner, sha, { now: NOW });
  t('AC5 terms taken out of force with their scores are not gone by', d.refresh(rows).status, 'refused');
}

// ---- AC8, AC9, AC10: what the Models reads say of when the scores were read
{
  const d = full();
  writeFileSync(join(CONFIG, 'models-owner'), `${d.owner}\n`);
  const read = async (path, query = '', now = NOW) => (await modelsRead(path, query, now)).body;
  const catalogue = () => read('/api/models', 'order=balance&harness=any');
  const scores = async () => (await read('/api/sources')).items.find((i) => i.kind === 'scores');
  t('AC8 the catalogue and the sources say the day the scores were read, not the day they were imported', [(await catalogue()).ranking.scores_read_at, (await scores()).good_at], ['2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z']);
  d.refresh([row('Glint 3', 'high', 61, 1.5, 15), row('Glint 3', 'max', 63, null, 60)], { date: '2026-12-25' });
  const after = await catalogue(), harbour = after.items.find((m) => m.release === 'Harbour 2'), glint = after.items.find((m) => m.release === 'Glint 3');
  t('AC10 with a newer set that leaves a model out, both go by the newer one', [after.ranking.scores_read_at, (await scores()).good_at], ['2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z']);
  t('AC10 and the model it leaves out is still ranked, under its own older date', [harbour.rank != null, harbour.efforts[0].as_of, (await read(`/api/models/${harbour.id}`)).items[0].observations[0].as_of], [true, '2026-12-23T00:00:00Z', '2026-12-23T00:00:00Z']);
  const max = glint.efforts.find((e) => e.effort === 'max');
  t('AC6 a cost the newer set has none of reads as missing, never as the older set\'s', [max.coding_index, max.cost_micro, max.as_of], [63, null, '2026-12-25T00:00:00Z']);
}

// ---- general readings
const general = (model, effort, more = {}) => ({ model, effort, index: 40, usd: 0.5, minutes: 2, tokens_in: 9000, tokens_out: 1500, evaluations: { 'Quiz Hard': 55.5 }, capabilities: { Honesty: -12 }, ...more });
const GENERAL = [general('Glint 3', 'high'), general('Glint 3', 'max', { index: 44, usd: 1.25, minutes: 4.5 }), general('Harbour 2', 'high', { index: 50 })];
// A desk that holds READING and can take general readings, each by g(rows, given, now), with what it holds of one.
const both = () => {
  const d = full();
  d.g = (rows, given = {}, now = NOW) => refreshGeneral(d.owner, typeof rows === 'string' ? rows : JSON.stringify(rows), { date: '2026-12-24', ...given }, { now });
  d.general = () => d.all().filter((r) => r.figures.general_index);
  d.of = (release, effort, day = '2026-12-24') => d.general().find((r) => r.release === release && r.effort === effort && r.as_of.startsWith(day));
  return d;
};
const valuesOf = (r) => Object.fromEntries(Object.entries(r.figures).map(([k, f]) => [k, f.value]));
{
  const d = both(), got = d.g(GENERAL);
  t('general AC1 a reading is imported under its date, by the terms of the coding scores', [got.status, got.took, got.changed, got.left, d.of('Glint 3', 'max').as_of, d.of('Glint 3', 'max').source.licence], ['taken', 3, 3, [], '2026-12-24T00:00:00Z', 'Example terms']);
  t('general AC1 with every figure it gives, one below zero too', valuesOf(d.of('Glint 3', 'max')), { general_index: 44, general_cost_per_task: 1250000, general_time_per_task: 270, 'general_tokens_per_task.input': 9000, 'general_tokens_per_task.output': 1500, 'general_evaluation.Quiz Hard': 55.5, 'general_capability.Honesty': -12 });
  t('general AC1 the command says so', reportOf(got), ['Took 3 results and left out 0.', 'Read on 24 December 2026. General figures, which rank nothing.']);
  const files = d.files(), again = d.g(GENERAL, {}, NOW + 1000);
  t('general AC6 the same reading again changes nothing and says so', [again.status, reportOf(again)[0], JSON.stringify(d.files()) === JSON.stringify(files)], ['unchanged', 'Nothing changed. The 3 results it could take are already in force. Left out 0.', true]);
  const next = d.g([general('Glint 3', 'high', { index: 41, evaluations: { 'Quiz Harder': 55.5 } }), ...GENERAL.slice(1)]), high = d.of('Glint 3', 'high').figures;
  t('general a correction of the same day is made in its place, and a name it leaves out no longer stands', [next.changed, d.general().length, high.general_index.value, high['general_evaluation.Quiz Harder'].value, high['general_evaluation.Quiz Hard'].value, high['general_evaluation.Quiz Hard'].missing], [1, 3, 41, 55.5, null, 'not_published']);
  t('general a later reading keeps the earlier one', [d.g([GENERAL[0]], { date: '2026-12-25' }).changed, d.general().length, d.of('Glint 3', 'high').figures.general_index.value], [1, 4, 41]);
}
{
  const d = both(), missing = { version: 'not_observed', harness: 'not_applicable', harness_version: 'not_applicable' };
  importBenchmarks(d.owner, JSON.stringify({ v: 1, source: { url: 'https://artificialanalysis.ai/', licence: 'Example terms', attribution: 'Example Analysis', rights_until: null }, as_of: '2026-12-24T00:00:00Z', models: [],
    results: [{ publisher: 'Glint', release: 'Glint 3', basis: 'independent', version: null, harness: null, harness_version: null, effort: 'high', missing, figures: [{ metric: 'general_index', value: 30, unit: 'points' }, { metric: 'general_tokens_per_task', value: 70, unit: 'tokens', token_class: 'cache_read' }] }] }), { now: NOW });
  const before = valuesOf(d.of('Glint 3', 'high')), got = d.g([GENERAL[0]]), now = valuesOf(d.of('Glint 3', 'high'));
  t('general a result imported with a token count a reading has no field for is still corrected', [before, got.status, got.left, d.general().length, now.general_index, now['general_tokens_per_task.cache_read']], [{ general_index: 30, 'general_tokens_per_task.cache_read': 70 }, 'taken', [], 1, 40, 70]);
}
{
  const d = both(), files = d.files();
  const one = (more) => [{ ...GENERAL[0], ...more }], bad = (k, v) => [one({ [k]: v }), {}, `result 1 (Glint 3) has a value that isn't valid, ${k}: ${JSON.stringify(v)}`];
  const cases = {
    'no date': [GENERAL, { date: undefined }, 'it needs the day the scores were read, as --date YYYY-MM-DD'],
    'an unknown field': [one({ score: 1 }), {}, 'result 1 has a field Desk doesn\'t know, "score"'],
    'an index in words': bad('index', '40'),
    'a cost of nothing': bad('usd', 0),
    'no time at all': bad('minutes', 0),
    'no tokens at all': bad('tokens_in', 0),
    'an effort in a sentence': bad('effort', 'very high'),
    'evaluations in a list': bad('evaluations', [1]),
    'an evaluation in words': bad('evaluations', { 'Quiz Hard': 'good' }),
    'a capability with no name': bad('capabilities', { '': 1 }),
    'an evaluation whose name is broken over two lines, beside a sound result': [[...one({ evaluations: { 'Quiz\nHard': 1 } }), GENERAL[2]], {}, 'result 1 (Glint 3) has a value that isn\'t valid, evaluations: {"Quiz\\nHard":1}'],
    'one evaluation under two spellings': bad('evaluations', { 'Quiz Hard': 1, 'quiz-hard': 2 }),
    'one result twice': [[GENERAL[0], GENERAL[0]], {}, 'result 2 gives Glint 3 at high a second time'],
    'terms that have ended': [GENERAL, { ...TERMS, rights_until: '2026-12-25' }, 'the usage terms ended on 25 December 2026. Give the ones now in force with --terms'],
  };
  for (const [name, [rows, given, why]] of Object.entries(cases)) t(`general AC2 a reading with ${name} is refused, says why, and changes nothing`, [d.g(rows, given), JSON.stringify(d.files()) === JSON.stringify(files)], [{ status: 'refused', why }, true]);
  t('general AC2 the coding refresh takes no general reading', d.refresh(GENERAL).why, 'result 1 has a field Desk doesn\'t know, "index"');
  t('general with no terms recorded it is refused', refreshGeneral('nobody', JSON.stringify(GENERAL), { date: '2026-12-24' }, { now: NOW }).status, 'refused');
}
{
  const d = both(), rows = [...GENERAL, general('Glint 3', 'ultra'), general('Glint 3', null), general('Nova 1.5', 'low')], got = d.g(rows);
  t('general AC3 a model or an effort Desk does not know is left out by name, and the rest are imported', [got.status, got.took, d.general().length, reportOf(got).slice(2)], ['taken', 3, 3, [
    "Left out Glint 3 at ultra (1 result). Desk doesn't know the effort ultra.", 'Left out Glint 3 at no effort (1 result). The reading gives no effort for it.', "Left out Nova 1.5 (1 result). Desk doesn't know its publisher or its weights (open or closed).",
    'To take what was left out, run the command again and add:', "  --model 'Nova 1.5' --publisher '<publisher>' --weights closed (or --weights open --licence '<licence>')"]]);
  t('general AC3 a model whose details are given is taken', [d.g(rows, { details: [{ model: 'Nova 1.5', publisher: 'Nova', weights: 'closed' }] }).changed, d.of('Nova 1.5', 'low').figures.general_index.value], [1, 40]);
  t('general AC3 with every one left out nothing is taken', d.g([general('Glint 3', 'ultra')]).status, 'none');
}
{
  const d = both();
  d.g([{ model: 'Glint 3', effort: 'high', index: 40, usd: null, minutes: '', evaluations: { 'Quiz Hard': null } }]);
  const gaps = Object.entries(d.of('Glint 3', 'high').figures).filter(([k]) => k !== 'general_index').map(([, f]) => [f.value, f.missing]);
  t('general AC4 every gap reads as missing, never as zero', gaps, Array(5).fill([null, 'not_published']));
}
{
  const d = both();
  writeFileSync(join(CONFIG, 'models-owner'), `${d.owner}\n`);
  const coding = async () => {
    const { models, results, unqualified } = readBenchmarks(d.owner, { now: NOW });
    const [{ items, ranking }, sources] = [(await modelsRead('/api/models', 'order=balance&harness=any', NOW)).body, (await modelsRead('/api/sources', '', NOW)).body.items.filter((i) => i.kind === 'scores')];
    return JSON.stringify([models, results.independent.filter((r) => r.figures.coding_index), unqualified, items, ranking, sources]);
  };
  const before = await coding();
  const took = d.g([...GENERAL, general('Glint 3', 'low', { index: 99, usd: 0.01, minutes: 0.1 })], { date: '2026-12-26', terms: 'General terms' });
  t('general AC5 the coding scores, their dates, terms and the ranking are as they were', [took.changed, await coding() === before], [4, true]);
  t('general AC5 and a coding refresh still goes by its own terms', [d.refresh(READING).status, d.find('Glint 3', 'high').source.licence, d.g(GENERAL, { date: '2026-12-26' }).status], ['unchanged', 'Example terms', 'unchanged']);
}

// ---- the command line
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'models-scores.mjs');
const run = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, r.stdout.trim().split('\n')[0], r.stderr.trim().split('\n')[0]]; };
const file = join(T, 'reading.json');
writeFileSync(file, JSON.stringify(READING));
const DETAILS = ['--model', 'Glint 3', '--publisher', 'Glint', '--weights', 'open', '--licence', 'MIT', '--model', 'Harbour 2', '--publisher', 'Harbour', '--weights', 'closed'];
const WHO = ['--owner', 'solo'], ON = ['--date', '2026-01-05'];
t('the command refuses a reading with no date, on exit 1', run('refresh', file, ...WHO), [1, '', 'Refused: it needs the day the scores were read, as --date YYYY-MM-DD. The scores in force are unchanged.']);
t('it takes each model\'s details after its name', run('refresh', file, ...WHO, ...ON, '--terms', 'Example terms', '--attribution', 'Example Analysis', ...DETAILS), [0, 'Took 3 results and left out 0.', '']);
t('and needs none of them again', run('refresh', file, ...ON, ...WHO), [0, 'Nothing changed. The 3 results it could take are already in force. Left out 0.', '']);
t('no owner, no file, a flag it does not have and details with no model are usage errors', [run('refresh', file, ...ON), run('refresh', ...ON, ...WHO), run('refresh', file, ...ON, ...WHO, '--force', 'x'), run('refresh', file, ...ON, ...WHO, '--weights', 'open')].map((r) => r[0]), [2, 2, 2, 2]);
const generalFile = join(T, 'general.json');
writeFileSync(generalFile, JSON.stringify(GENERAL));
t('refresh-general takes a general reading with its date alone, and no benchmark version', [run('refresh-general', generalFile, ...ON, ...WHO), run('refresh-general', generalFile, ...ON, ...WHO), run('refresh-general', generalFile, ...WHO)[0], run('refresh-general', generalFile, ...ON, ...WHO, '--version', '3')[0]],
  [[0, 'Took 3 results and left out 0.', ''], [0, 'Nothing changed. The 3 results it could take are already in force. Left out 0.', ''], 1, 2]);

console.log(fails ? `${fails} FAILED` : 'all models scores checks passed');
process.exit(fails ? 1 : 0);
