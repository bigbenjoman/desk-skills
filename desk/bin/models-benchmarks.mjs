#!/usr/bin/env node
// What benchmarks say of the coding models: a licensed document of results, imported as observations of the
// owner's Models snapshot (models-store.mjs), and read back as whole results that are ranked against each other
// only where they were measured alike. It reads no network, runs no model and grants no route.
//
// A document: { v: 1, source, as_of, models, results }
//   source   { url, licence, attribution, rights_until, archive? }, `url` where it came from (never read), `rights_until`
//            null where the licence has no end, `archive` the address of the public archive's copy it was read from
//   models   [{ publisher, release, lifecycle, weights: 'open' | 'closed', licence }], `licence` the open weights' own,
//            null where closed. One the snapshot already holds only has its weights filled in where they were not known
//   results  one model at one effort:
//            { publisher, release, basis, version, harness, harness_version, effort, figures, run?, as_of?, missing? }
//            `basis` whose figure it is (models-store.mjs BASES), `version` the benchmark's, `as_of` its own date where
//            that is not the document's, and `missing` why any of version, harness, harness_version or effort is null
//            (models-common.mjs MISSING)
//   figures  [{ metric, value, unit, currency?, token_class?, caveat?, missing? }], `missing` why its value is null, `caveat`
//            true where the source marks it as one to be careful with
//     coding_index          points          coding_index.<part>   points, percent or share: one part of the index
//     cost_per_task         micro, of `currency`, a whole number      time_per_task      seconds
//     tokens_per_task       tokens, of `token_class`: input, cache_read, cache_write, output or reasoning
//     local_total_speed     tokens_per_second over every agent, in a result with a `run` (models-store.mjs RUN)
//     general_index, general_cost_per_task, general_time_per_task, general_tokens_per_task   the same of general tasks,
//                           which no coding figure is ever read from
//     general_evaluation.<name>, general_capability.<name>   points, as its source shows them: one named general result
// A result that is not sound is set aside with why. The same result listed twice refuses the document.
//
// A result of another date is another result, so an import never replaces an earlier reading; the same date
// again corrects it. One that is taken out of force is kept, held.
//
//   node models-benchmarks.mjs import <file.json> --owner <owner>       takes a document; exit 1 when it is refused
//   node models-benchmarks.mjs withdraw <sha256> --owner <owner>        takes the figures the document of that hash added or
//                                                                       corrected out of force, kept as history
//   node models-benchmarks.mjs show --owner <owner>                     every result and each model's efforts, as JSON
//   node models-benchmarks.mjs compare <result id>... --owner <owner>   two or more results side by side; exit 1 where no
//                                                                       rank can be given
import { readFileSync, statSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { MAX_BYTES, Refused, licensedDocument, only, refuse } from './models-catalogue.mjs';
import { MISSING, NO_LICENCE, checkedDir, iso, over, sha256, site, text, time, within } from './models-common.mjs';
import { BASES, GENERAL_RESULT, LIFECYCLES, RUN_EXTRAS, RUN_FIELDS, TRUST, amend, effortAt, localRun, readModels, unlike, weightsOf } from './models-store.mjs';
import { same } from './queue-store.mjs';

// ---- a document's results --------------------------------------------------------------------------------
const PART = /^coding_index\.[a-z0-9][a-z0-9_]*$/;
const TOKENS = ['input', 'cache_read', 'cache_write', 'output', 'reasoning'];
const UNITS = { coding_index: ['points'], cost_per_task: ['micro'], time_per_task: ['seconds'], tokens_per_task: ['tokens'], local_total_speed: ['tokens_per_second'],
  general_index: ['points'], general_cost_per_task: ['micro'], general_time_per_task: ['seconds'], general_tokens_per_task: ['tokens'] };
const unitsOf = (metric) => (Object.hasOwn(UNITS, metric) ? UNITS[metric] : PART.test(metric) ? ['points', 'percent', 'share'] : GENERAL_RESULT.test(metric) ? ['points'] : null);
const COSTS = ['cost_per_task', 'general_cost_per_task'], TIMES = ['time_per_task', 'general_time_per_task'], TOKEN_COUNTS = ['tokens_per_task', 'general_tokens_per_task'];
// No task takes no time or money, so a zero of these is a source's blank.
const NEVER_ZERO = [...COSTS, ...TIMES, 'local_total_speed', 'general_tokens_per_task'];
const DETAILS = ['version', 'harness', 'harness_version', 'effort'];
export const figureKey = (f) => (f.token_class ? `${f.metric}.${f.token_class}` : f.metric);
// Whether result `r` (resultOf) is of general tasks, not coding ones.
export const isGeneral = (r) => Object.keys(r.figures).every((k) => k.startsWith('general_'));

function figureFault(f, local) {
  if (!within(f, ['metric', 'value', 'unit', 'currency', 'token_class', 'caveat', 'missing'])) return 'unknown_field';
  if (f.caveat !== undefined && f.caveat !== true) return 'invalid_field';
  const units = typeof f.metric === 'string' ? unitsOf(f.metric) : null;
  if (!units) return 'unknown_metric';
  if (!units.includes(f.unit)) return 'invalid_unit';
  if ((f.metric === 'local_total_speed') !== local) return 'run_mismatch';
  if (COSTS.includes(f.metric) ? !/^[A-Z]{3}$/.test(f.currency ?? '') : f.currency != null) return 'invalid_currency';
  if (TOKEN_COUNTS.includes(f.metric) ? !TOKENS.includes(f.token_class) : f.token_class != null) return 'invalid_token_class';
  if (f.value == null) return MISSING.includes(f.missing) ? null : 'missing_reason';
  if (f.missing != null) return 'missing_reason';
  if (!Number.isFinite(f.value) || (f.value < 0 && !GENERAL_RESULT.test(f.metric)) || (COSTS.includes(f.metric) && !Number.isSafeInteger(f.value))) return 'invalid_value';
  return f.value === 0 && NEVER_ZERO.includes(f.metric) ? 'zero_value' : null;
}
function resultFault(r, now) {
  if (!within(r, ['publisher', 'release', 'basis', ...DETAILS, 'figures', 'run', 'as_of', 'missing'])) return 'unknown_field';
  if (!text(r.publisher) || !text(r.release)) return 'unknown_model';
  if (r.as_of !== undefined && (!time(r.as_of) || !over(r.as_of, now))) return 'invalid_date';
  if (!BASES.includes(r.basis)) return 'invalid_basis';
  const missing = r.missing ?? {};
  if (!within(missing, DETAILS) || DETAILS.some((k) => (r[k] == null ? !MISSING.includes(missing[k]) : Object.hasOwn(missing, k)))) return 'missing_reason';
  if (DETAILS.some((k) => r[k] != null && !text(r[k])) || (r.effort != null && !/^[a-z0-9][a-z0-9_-]*$/.test(r.effort))) return 'invalid_field';
  if (r.run !== undefined && !localRun(r.run)) return 'invalid_run';
  if (!Array.isArray(r.figures) || !r.figures.length) return 'no_figures';
  for (const f of r.figures) { const code = figureFault(f, r.run !== undefined); if (code) return code; }
  return new Set(r.figures.map(figureKey)).size === r.figures.length ? null : 'duplicate_figure';
}
function modelFault(m) {
  if (!only(m, ['publisher', 'release', 'lifecycle', 'weights', 'licence']) || !text(m.publisher) || !text(m.release)) return 'invalid_model';
  if (!LIFECYCLES.includes(m.lifecycle)) return 'invalid_lifecycle';
  if (!['open', 'closed'].includes(m.weights)) return 'invalid_weights';
  if (m.weights === 'open' ? !text(m.licence) || NO_LICENCE.test(m.licence) : m.licence !== null) return 'weight_licence';
  return null;
}

// ---- an import --------------------------------------------------------------------------------------------
// An id made from what a record is, so the same thing imported again is the same record.
export const idFrom = (...what) => sha256(JSON.stringify(what)).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
const nameOf = (m) => JSON.stringify([m?.publisher, m?.release]);
const runKey = (run) => (run ? [...RUN_FIELDS.map((k) => run[k]), ...RUN_EXTRAS.filter((k) => run[k] !== undefined).map((k) => `${k} ${run[k]}`)] : null);
// What makes a result the one it is, of an observation or of the row it came from: its source's own id for the run where
// it gives one, so that whatever the source corrects of it is a correction. One from an archived copy is never the one
// read from the source itself, whatever the day.
const resultKey = (o) => [...(o.run?.row !== undefined ? [o.source.url, 'row', o.run.row]
  : [o.model_id, o.route_id, o.source.url, Date.parse(o.as_of), o.basis ?? null, o.metric_version, o.harness, o.harness_version ?? null, o.effort, runKey(o.run)]), ...(o.source.archive ? ['archived'] : [])];

// Adds document model `m` to snapshot `s`, or fills in the weights the one it holds did not know.  -> why not, or null
function takeModel(s, ever, m, base) {
  const licence = m.weights === 'open' ? { weight_licence: m.licence } : { weight_licence: null, missing: { weight_licence: 'not_applicable' } };
  const i = s.models.findIndex((x) => nameOf(x) === nameOf(m));
  const old = s.models[i] ?? ever.find((e) => e.table === 'models' && nameOf(e.record) === nameOf(m))?.record;
  const known = old ? weightsOf(old) : m.weights;
  if (known !== 'unknown' && known !== m.weights) return 'weights_conflict';
  const record = !old ? { id: idFrom(base.owner, 'model', m.publisher, m.release), version: 1, ...base, publisher: m.publisher, release: m.release, lifecycle: m.lifecycle, ...licence }
    : known === 'unknown' ? { ...old, missing: {}, ...licence, version: old.version + 1, captured_at: base.captured_at } : old;
  if (i < 0) s.models.push(record); else s.models[i] = record;
  return null;
}
function observationsOf(r, model_id, source, as_of, base) {
  const shared = { ...base, model_id, route_id: null, source, as_of, basis: r.basis, harness: r.harness ?? null, harness_version: r.harness_version ?? null, effort: r.effort ?? null, metric_version: r.version ?? null, ...(r.run ? { run: r.run } : {}) };
  const { version, ...details } = r.missing ?? {};
  return r.figures.map((f) => ({
    id: idFrom(base.owner, 'observation', resultKey(shared), f.metric, f.token_class ?? null), version: 1, ...shared,
    metric: f.metric, value: f.value ?? null, unit: f.unit, currency: f.currency ?? null, token_class: f.token_class ?? null, tier: null, ...(f.caveat ? { caveat: true } : {}),
    missing: { route_id: 'not_applicable', tier: 'not_applicable', ...details, ...(version ? { metric_version: version } : {}), ...(f.value == null ? { value: f.missing } : {}),
      ...(f.currency == null ? { currency: 'not_applicable' } : {}), ...(f.token_class == null ? { token_class: 'not_applicable' } : {}) },
  }));
}
// An observation without what an import of the same reading may change.
const reading = ({ version, captured_at, source: { sha256: _, ...source }, ...o }) => ({ ...o, source });

// Takes a document, given as its text.
//   -> { status: 'published' | 'unchanged', rev, sha256, coverage: { listed, kept, set_aside }, set_aside: [{ in, index, code }] }
//      | { status: 'rejected', code, problems?, set_aside? }
export function importBenchmarks(owner, data, { usage, now = Date.now() } = {}) {
  checkedDir(owner, usage);
  let set_aside = [];
  try {
    const d = licensedDocument(data, now, ['v', 'source', 'as_of', 'models', 'results'], ['url', 'licence', 'attribution', 'rights_until'], { archived: true });
    if (!time(d.as_of) || !over(d.as_of, now) || !Array.isArray(d.models) || !Array.isArray(d.results)) refuse('invalid_schema');
    const hash = sha256(data), base = { owner, captured_at: iso(now) }, source = { ...d.source, sha256: hash };
    const named = d.models.filter((m) => !modelFault(m)).map(nameOf);
    if (new Set(named).size !== named.length) refuse('duplicate_record');

    let kept = 0;
    const got = amend(owner, (s, ever) => {
      const conflicts = new Set();
      const aside = (list, index, code) => { if (code) set_aside.push({ in: list, index, code }); return !code; };
      d.models.forEach((m, i) => { if (!aside('models', i, modelFault(m) ?? takeModel(s, ever, m, base))) conflicts.add(nameOf(m)); });
      const idOf = new Map(s.models.map((m) => [nameOf(m), m.id]));
      const rows = d.results.filter((r, i) => aside('results', i, resultFault(r, now) ?? (conflicts.has(nameOf(r)) || !idOf.has(nameOf(r)) ? 'unknown_model' : null)));
      if (!rows.length) refuse('no_valid_rows');
      kept = rows.length;
      const next = rows.map((r) => observationsOf(r, idOf.get(nameOf(r)), source, r.as_of ?? d.as_of, base));
      if (new Set(next.map(([o]) => JSON.stringify(resultKey(o)))).size !== next.length) refuse('duplicate_record');
      const before = new Map(ever.filter((e) => e.table === 'observations').map((e) => [e.record.id, e.record])), at = new Map(s.observations.map((o, i) => [o.id, i]));
      for (const o of next.flat()) {
        // One put back in force is this document's, so that withdrawing it takes it out again.
        const old = before.get(o.id);
        const record = !old ? o : at.has(o.id) && same(reading(old), reading(o)) ? old : { ...o, version: old.version + 1 };
        if (at.has(o.id)) s.observations[at.get(o.id)] = record; else s.observations.push(record);
      }
      return s;
    }, { usage, now });
    if (got.problems.length) return { status: 'rejected', code: 'invalid_snapshot', problems: got.problems, set_aside };
    return { status: got.changed ? 'published' : 'unchanged', rev: got.rev, sha256: hash, coverage: { listed: d.results.length, kept, set_aside: d.results.length - kept }, set_aside };
  } catch (e) {
    if (e instanceof Refused) return { status: 'rejected', code: e.code, ...(set_aside.length ? { set_aside } : {}) };
    throw e;
  }
}

// Takes every figure the document whose hash is `hash` added or corrected out of force, none put back in its
// place. They stay as history.  -> { rev, withdrawn }
export function withdraw(owner, hash, { usage, now = Date.now() } = {}) {
  let withdrawn = 0;
  const { rev, problems } = amend(owner, (s) => {
    const observations = s.observations.filter((o) => o.source.sha256 !== hash);
    withdrawn = s.observations.length - observations.length;
    return { ...s, observations };
  }, { usage, now });
  if (problems.length) throw new Error(`the results cannot be taken out: ${problems[0].code} ${problems[0].detail}`);
  if (!withdrawn) throw new Error(`no result in force came from ${hash}`);
  return { rev, withdrawn };
}

// ---- the read model ----------------------------------------------------------------------------------------
const HEADLINES = ['coding_index', 'cost_per_task', 'time_per_task'];
const usable = (f) => f?.value != null && !f.lapsed;
const valued = (r, k) => usable(r.figures[k]);
// Of one day, a reading of the source itself comes before an archived copy of it, whichever was imported last.
const newest = (a, b) => Date.parse(b.as_of) - Date.parse(a.as_of) || !!a.source.archive - !!b.source.archive || Date.parse(b.read_at) - Date.parse(a.read_at) || (a.id < b.id ? -1 : 1);

// Its figures may be of several `documents`, one having corrected another, each under its own rights: one whose
// rights have ended is `lapsed`. What is said of the whole is the last one's.
function resultOf(key, live, all, modelOf, now) {
  const from = [...(live.length ? live : all)].sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at)), o = from.at(-1);
  const lapsed = (f) => over(f.source.rights_until, now);
  const figures = Object.fromEntries(from.map((f) => [figureKey(f), { value: f.value, unit: f.unit, currency: f.currency, missing: f.missing?.value ?? null, ...(f.caveat ? { caveat: true } : {}), ...(lapsed(f) ? { lapsed: true } : {}) }]));
  const { weights_gb, context_gb } = o.run ?? {};
  const { publisher, release } = modelOf.get(o.model_id) ?? {};
  return { id: sha256(key).slice(0, 16), model_id: o.model_id, publisher, release, route_id: o.route_id, basis: o.basis ?? 'unstated', source: { ...o.source, site: site(o.source.url) }, documents: [...new Set(from.map((f) => f.source.sha256))], as_of: o.as_of, read_at: o.captured_at,
    version: o.metric_version, harness: o.harness, harness_version: o.harness_version ?? null, effort: o.effort, figures,
    ...(o.run ? { run: { ...o.run, memory_gb: weights_gb == null || context_gb == null ? null : weights_gb + context_gb } } : {}),
    missing: { ...(o.missing?.metric_version ? { version: o.missing.metric_version } : {}), ...Object.fromEntries(DETAILS.filter((k) => o.missing?.[k]).map((k) => [k, o.missing[k]])) },
    held: [...(live.length ? [] : ['retired']), ...(from.every(lapsed) ? ['rights_expired'] : [])] };
}
// A model's row at each effort one of its results or routes has: the figures of one result, never mixed from
// several, an independent one's before a provider's, then one with an index, then the newest. An estimate measures nothing,
// and a general result says nothing of coding.
function effortsOf(results, routes) {
  const trust = (r) => TRUST.indexOf(r.basis);
  const mine = results.filter((r) => !r.run && !isGeneral(r));
  return [...new Set([...mine, ...routes].map((x) => x.effort))].sort((a, b) => effortAt(a) - effortAt(b) || (a < b ? -1 : 1)).map((effort) => {
    const best = mine.filter((r) => r.effort === effort && r.basis !== 'estimate' && !r.held.length && HEADLINES.some((k) => valued(r, k)))
      .sort((a, b) => trust(a) - trust(b) || valued(b, 'coding_index') - valued(a, 'coding_index') || newest(a, b))[0];
    return { effort, state: best ? 'measured' : 'not_measured', result: best?.id ?? null, ...Object.fromEntries(HEADLINES.map((k) => [k, best?.figures[k]?.lapsed ? null : best?.figures[k] ?? null])) };
  });
}

// Every result of `owner`'s snapshot in force, newest first, with those taken out of force since. `held` says why one may
// not be relied on. `unqualified` is the models no independent result in force has scored.
//   -> { v, owner, state, why?, rev, results: { provider, independent, estimate, unstated },
//        models: [{ id, publisher, release, lifecycle, weights, weight_licence, efforts, local: [result id] }], unqualified: [model id] }
export function readBenchmarks(owner, { usage, now = Date.now() } = {}) {
  const m = readModels(owner, { usage, now });
  const gone = (table) => m.retired.filter((r) => r.table === table).map((r) => r.record);
  const modelOf = new Map([...gone('models'), ...m.models].map((x) => [x.id, x]));
  const keyOf = (o) => JSON.stringify(resultKey(o));
  const live = Map.groupBy(m.observations, keyOf), all = Map.groupBy([...m.observations, ...gone('observations')], keyOf);
  const results = [...all].map(([key, obs]) => resultOf(key, live.get(key) ?? [], obs, modelOf, now)).sort(newest);
  const byModel = Map.groupBy(results, (r) => r.model_id), routes = Map.groupBy(m.routes, (r) => r.model_id);
  const models = m.models.map((x) => {
    const mine = byModel.get(x.id) ?? [];
    return { id: x.id, publisher: x.publisher, release: x.release, lifecycle: x.lifecycle, weights: x.weights, weight_licence: x.weight_licence,
      efforts: effortsOf(mine, routes.get(x.id) ?? []), local: mine.filter((r) => r.run).map((r) => r.id) };
  });
  const scored = (r) => r.basis === 'independent' && !r.held.length && valued(r, 'coding_index');
  return { v: 1, owner, state: m.state, ...(m.why ? { why: m.why } : {}), rev: m.rev, results: Object.fromEntries([...BASES, 'unstated'].map((b) => [b, results.filter((r) => r.basis === b)])),
    models, unqualified: models.filter((x) => !(byModel.get(x.id) ?? []).some(scored)).map((x) => x.id) };
}

// ---- a comparison ------------------------------------------------------------------------------------------
// What local runs must share beyond what any results must (models-store.mjs unlike), and what is only said where it differs.
const RUN_ALIKE = Object.fromEntries(['host', 'agents', 'context_per_agent'].map((k) => [k, (r) => r.run?.[k] ?? null]));
const SAID = { harness_version: (r) => r.harness_version, effort: (r) => r.effort, as_of: (r) => r.as_of };

// Puts results of readBenchmarks side by side. `ranks` gives each figure's order, 1 the best and equal ones the same, null
// for a figure not every result has in one unit and currency; `ranks` is null as a whole unless the results are `comparable`.
//   -> { comparable, differs: [{ field, blocks, values: [per result] }], ranks: { <figure>: [per result] | null } | null, results }
export function compareResults(results) {
  const differs = [...unlike(results), ...(results.some((r) => r.run) ? unlike(results, RUN_ALIKE) : [])].map(({ field, values }) => ({ field, blocks: true, values }));
  for (const [field, of] of Object.entries(SAID)) { const values = results.map(of); if (new Set(values).size > 1) differs.push({ field, blocks: false, values }); }
  if (results.some((r) => r.held.length)) differs.push({ field: 'held', blocks: true, values: results.map((r) => r.held) });
  const comparable = !differs.some((d) => d.blocks);
  const rank = (key) => {
    const fs = results.map((r) => r.figures[key]);
    if (!fs.every(usable) || new Set(fs.map((f) => `${f.unit} ${f.currency}`)).size > 1) return null;
    const low = [...COSTS, ...TIMES].includes(key);
    return fs.map((f) => 1 + fs.filter((g) => (low ? g.value < f.value : g.value > f.value)).length);
  };
  const keys = [...new Set(results.flatMap((r) => Object.keys(r.figures)))].filter((k) => unitsOf(k));
  return { comparable, differs, ranks: comparable ? Object.fromEntries(keys.map((k) => [k, rank(k)])) : null, results };
}

// ---- the command line --------------------------------------------------------------------------------------
const USAGE = `usage: models-benchmarks.mjs import <file.json> --owner <owner>
       models-benchmarks.mjs withdraw <sha256> --owner <owner>
       models-benchmarks.mjs show --owner <owner>
       models-benchmarks.mjs compare <result id> <result id>... --owner <owner>`;

// Whether each subcommand takes the words after it, and what it runs given the owner and those words.
// -> exit code
export const SUBCOMMANDS = {
  import: { fits: (words) => words.length === 1, run(owner, [file]) {
    if (statSync(file).size > MAX_BYTES) throw new Error(`${file} is over ${MAX_BYTES} bytes`);
    const got = importBenchmarks(owner, readFileSync(file, 'utf8'));
    console.log(JSON.stringify(got));
    return got.status === 'rejected' ? 1 : 0;
  } },
  withdraw: { fits: (words) => words.length === 1, run(owner, [sha]) {
    const got = withdraw(owner, sha);
    console.log(`${got.withdrawn} figures taken out of force in revision ${got.rev}, kept as history`);
    return 0;
  } },
  show: { fits: (words) => !words.length, run(owner) { console.log(JSON.stringify(readBenchmarks(owner), null, 2)); return 0; } },
  compare: { fits: (words) => words.length > 1 && new Set(words).size === words.length, run(owner, words) {
    const all = new Map(Object.values(readBenchmarks(owner).results).flat().map((r) => [r.id, r]));
    const absent = words.filter((id) => !all.has(id));
    if (absent.length) throw new Error(`no result ${absent.join(', ')}`);
    const got = compareResults(words.map((id) => all.get(id)));
    console.log(JSON.stringify(got, null, 2));
    return got.comparable ? 0 : 1;
  } },
};

function main(argv) {
  const at = argv.indexOf('--owner');
  const owner = at < 0 ? null : argv[at + 1];
  const [cmd, ...words] = argv.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  if (!owner || !Object.hasOwn(SUBCOMMANDS, cmd) || !SUBCOMMANDS[cmd].fits(words)) { console.error(USAGE); return 2; }
  return SUBCOMMANDS[cmd].run(owner, words);
}

if (isMain(import.meta.url, process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`models-benchmarks: ${e.message}`); process.exitCode = 1; }
}
