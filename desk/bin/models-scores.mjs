#!/usr/bin/env node
// Refreshes the coding scores on the Models screen from a saved Artificial Analysis reading: works out the document
// models-benchmarks.mjs imports, from the reading and from what the owner's Models snapshot already holds. It reads
// that one local file and no network.
//
// A reading is a JSON list of { harness, model, effort, score, usd, flag, min, hours }, one Coding Agent Index result
// each: `usd` a task's cost, `flag` whether the source marks that cost with a caveat, `min` its minutes, and `hours`
// how the source shows them, which nothing here goes by. A field with no value is left out, null or '', and is
// imported as missing. Any other field, or a value that is not valid, refuses the whole reading.
//
// It says nothing of when it was read, or of a model's publisher and weights. The date is always given. The snapshot
// holds the rest once it has been given: a model it does not know enough of is left out by name, and the usage terms,
// attribution and benchmark version are those of the newest scores in force, unless others are given.
//
//   node models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD> --owner <owner>
//        [--model <name> [--publisher <name>] [--weights <open|closed>] [--licence <licence>]]...
//        [--terms <usage terms>] [--attribution <credit>] [--rights-until <YYYY-MM-DD>] [--version <benchmark version>]
//     --publisher, --weights and --licence are of the --model before them. New --terms have no end unless
//     --rights-until gives one. Exit 1 when it is refused or no result can be taken.
//   node models-scores.mjs refresh-general <reading.json> --date <YYYY-MM-DD> --owner <owner> [the same flags but --version]
//     takes a reading of general tasks instead, which the coding scores and the ranking never go by.
//
// A general reading is a JSON list of { model, effort, index, usd, minutes, tokens_in, tokens_out, evaluations,
// capabilities }, one model at one effort each: its general index, what a task costs, takes and uses, and two objects
// giving each evaluation's and each capability's result by name, as the source shows it. Gaps, other fields and values
// that are not valid are treated as above. A result at an effort that is not one of Desk's is left out by name. With no
// general figures in force, the usage terms and attribution are those of the coding scores.
import { readFileSync, statSync } from 'node:fs';
import { EFFORTS } from './config-schema.mjs';
import { shellQuote } from './desk-env.mjs';
import { isMain } from './is-main.mjs';
import { isRealDay } from './machine.mjs';
import { figureKey, importBenchmarks, isGeneral, readBenchmarks } from './models-benchmarks.mjs';
import { MAX_BYTES } from './models-catalogue.mjs';
import { NO_LICENCE, isObject, nameKey, over, text } from './models-common.mjs';
import { GENERAL_RESULT } from './models-store.mjs';
import { plural } from './page-words.mjs';

// The one site whose saved readings this takes.
export const SITE = 'artificialanalysis.ai';
const URL_OF = `https://${SITE}/`;
// The benchmark's version where no scores in force say it.
const VERSION = '2.1';
const FIELDS = ['harness', 'model', 'effort', 'score', 'usd', 'flag', 'min', 'hours'];
// desk's own name for each harness the source names.
const HARNESS = { 'claude code': 'claude', codex: 'codex', 'codex cli': 'codex', opencode: 'opencode' };

class Refusal extends Error {}
const refuse = (why) => { throw new Refusal(why); };

// ---- values ------------------------------------------------------------------------------------------------
const absent = (v) => v == null || v === '';
const shown = (v) => JSON.stringify(v);
const harnessKey = (v) => (v == null ? null : HARNESS[nameKey(v)] ?? nameKey(v));
const bare = (version) => version.replace(/^v/i, '');
const micro = (usd) => Math.round(usd * 1e6);
const seconds = (min) => Number((min * 60).toFixed(3));
export const dayText = (time) => new Date(time).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
// The start of day `v` in UTC, or null where it is no date.
const dayStart = (v) => (isRealDay(v) ? `${v}T00:00:00Z` : null);
// A figure of a result to import, a null value one its source does not give.
const figure = (metric, value, unit) => ({ metric, value, ...unit, ...(value === null ? { missing: 'not_published' } : {}) });

// ---- the reading -------------------------------------------------------------------------------------------
const amount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const VALID = {
  harness: text,
  effort: (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(v),
  score: amount,
  // No task takes no money or time, so a zero of either is a blank the source should have left out.
  usd: (v) => amount(v) && micro(v) > 0 && Number.isSafeInteger(micro(v)),
  min: (v) => amount(v) && seconds(v) > 0,
  flag: (v) => [true, false, 0, 1, '*'].includes(v),
  hours: (v) => ['boolean', 'number', 'string'].includes(typeof v),
};
// What is wrong with result `r` of a reading whose fields are `fields`, each of them in `valid` checked by it, or null.
function rowFault(r, fields, valid) {
  if (!isObject(r)) return 'is not a result';
  const unknown = Object.keys(r).find((k) => !fields.includes(k));
  if (unknown !== undefined) return `has a field Desk doesn't know, ${shown(unknown)}`;
  if (!text(r.model)) return 'names no model';
  const bad = Object.keys(valid).find((k) => !absent(r[k]) && !valid[k](r[k]));
  return bad ? `(${r.model}) has a value that isn't valid, ${bad}: ${shown(r[bad])}` : null;
}
// The results of reading `data`, each as `rowOf(of, r)` gives it beside its model and effort: of(field, read) is null for
// what a result does not give.
function resultsOf(data, fields, valid, rowOf) {
  let list;
  try { list = JSON.parse(data); } catch { refuse('the reading is not JSON'); }
  if (!Array.isArray(list) || !list.length) refuse('the reading is not a list of results');
  const seen = new Set();
  return list.map((r, i) => {
    const fault = rowFault(r, fields, valid);
    if (fault) refuse(`result ${i + 1} ${fault}`);
    const of = (k, read = (v) => v) => (absent(r[k]) ? null : read(r[k]));
    const row = { model: r.model, effort: of('effort', (v) => v.toLowerCase()), ...rowOf(of, r) };
    const key = shown([nameKey(row.model), row.effort, harnessKey(row.harness)]);
    if (seen.has(key)) refuse(`result ${i + 1} gives ${row.model} at ${row.effort ?? 'no effort'} a second time`);
    seen.add(key);
    return row;
  });
}
// A coding reading's: [{ model, effort, harness, score, cost, time, caveat }].
const rowsOf = (data) => resultsOf(data, FIELDS, VALID, (of, r) => ({ harness: of('harness'), score: of('score'), cost: of('usd', micro), time: of('min', seconds), caveat: !absent(r.usd) && !absent(r.flag) && !!r.flag }));

// ---- a general reading -------------------------------------------------------------------------------------
const NAMED = { evaluations: 'general_evaluation', capabilities: 'general_capability' };
const counted = (v) => amount(v) && v > 0;
// Results of `metric` by name, no two names being one, each a number or a gap. One may be below zero.
const named = (metric) => (v) => isObject(v) && Object.entries(v).every(([name, x]) => GENERAL_RESULT.test(`${metric}.${name}`) && (absent(x) || Number.isFinite(x))) && new Set(Object.keys(v).map(nameKey)).size === Object.keys(v).length;
const GENERAL_VALID = { effort: VALID.effort, index: amount, usd: VALID.usd, minutes: VALID.min, tokens_in: counted, tokens_out: counted, ...Object.fromEntries(Object.entries(NAMED).map(([k, metric]) => [k, named(metric)])) };
const generalResult = (metric, value) => figure(metric, value, { unit: 'points' });
// Its results: [{ model, effort, figures }], `figures` as models-benchmarks.mjs takes them.
const generalRowsOf = (data) => resultsOf(data, ['model', ...Object.keys(GENERAL_VALID)], GENERAL_VALID, (of) => ({ figures: [
  figure('general_index', of('index'), { unit: 'points' }),
  figure('general_cost_per_task', of('usd', micro), { unit: 'micro', currency: 'USD' }),
  figure('general_time_per_task', of('minutes', seconds), { unit: 'seconds' }),
  figure('general_tokens_per_task', of('tokens_in'), { unit: 'tokens', token_class: 'input' }),
  figure('general_tokens_per_task', of('tokens_out'), { unit: 'tokens', token_class: 'output' }),
  ...Object.entries(NAMED).flatMap(([k, metric]) => Object.entries(of(k) ?? {}).map(([name, v]) => generalResult(`${metric}.${name}`, absent(v) ? null : v))),
] }));

// ---- whose they are, and what is known of each model ---------------------------------------------------------
// The terms and credit the results are imported under: those of source `held`, but for the ones given now.
function sourceFrom(held, given, now) {
  const until = given.rights_until === undefined ? null : dayStart(given.rights_until) ?? refuse(`--rights-until is not a date, as in 2027-01-31: ${shown(given.rights_until)}`);
  const source = { licence: given.terms ?? held?.licence, attribution: given.attribution ?? held?.attribution, rights_until: until ?? (given.terms ? null : held?.rights_until ?? null) };
  const missing = [(!text(source.licence) || NO_LICENCE.test(source.licence)) && 'usage terms (--terms)', !text(source.attribution) && 'attribution (--attribution)'].filter(Boolean);
  if (missing.length) refuse(`no ${missing.join(' or ')} ${missing[0].startsWith('usage') ? 'are' : 'is'} recorded for these scores, and none was given`);
  if (over(source.rights_until, now)) refuse(`the usage terms ended on ${dayText(source.rights_until)}. Give the ones now in force with --terms`);
  return source;
}

// The details given for models, by nameKey, each checked and of a model in the reading.
function detailsFrom(list, rows) {
  const out = new Map(), read = new Set(rows.map((r) => nameKey(r.model)));
  for (const d of list) {
    if (!text(d.model)) refuse('--model names no model');
    const key = nameKey(d.model);
    if (out.has(key)) refuse(`--model ${d.model} is given twice`);
    if (!read.has(key)) refuse(`the reading has no model called ${d.model}`);
    if (d.publisher !== undefined && !text(d.publisher)) refuse(`the publisher given for ${d.model} is empty`);
    if (d.weights !== undefined && !['open', 'closed'].includes(d.weights)) refuse(`--weights is open or closed, not ${shown(d.weights)}`);
    if (d.licence !== undefined && d.weights !== 'open') refuse(`--licence is the licence of open weights, so ${d.model} needs --weights open with it`);
    if (d.licence !== undefined && (!text(d.licence) || NO_LICENCE.test(d.licence))) refuse(`the licence given for ${d.model} names none: ${shown(d.licence)}`);
    out.set(key, d);
  }
  return out;
}

// What the snapshot's `models` and details `d` say of the model called `name`.
//   -> { known, entry } or { missing: [what] }: `known` the one the snapshot holds, `entry` what it has yet to learn, either null
function identify(name, models, d = {}) {
  const named = models.filter((m) => nameKey(m.release) === nameKey(name) && (d.publisher === undefined || nameKey(m.publisher) === nameKey(d.publisher)));
  if (named.length > 1) return { missing: [`publisher (Desk knows one from ${named.map((m) => m.publisher).join(' and one from ')})`] };
  const known = named[0] ?? null;
  if (known && known.weights !== 'unknown') {
    if (d.weights && (d.weights !== known.weights || (d.licence && d.licence !== known.weight_licence))) refuse(`Desk already holds ${known.release} as ${known.weights} weights${known.weight_licence ? ` under ${known.weight_licence}` : ''}`);
    return { known, entry: null };
  }
  const publisher = known?.publisher ?? d.publisher;
  const missing = [!publisher && 'publisher', !d.weights && 'weights (open or closed)', d.weights === 'open' && !d.licence && 'open-weight licence'].filter(Boolean);
  if (missing.length) return { missing };
  return { known, entry: { publisher, release: known?.release ?? name, lifecycle: known?.lifecycle ?? 'active', weights: d.weights, licence: d.licence ?? null } };
}

// ---- the refresh -------------------------------------------------------------------------------------------
const FIGURES = [['coding_index', 'score', { unit: 'points' }], ['cost_per_task', 'cost', { unit: 'micro', currency: 'USD' }], ['time_per_task', 'time', { unit: 'seconds' }]];
const RIGHTS = ['url', 'licence', 'attribution', 'rights_until'];
const sameRights = (was, source) => RIGHTS.every((k) => (was.source[k] ?? null) === source[k]);
// Whether result `was`, in force, already says what `row` does under `source`. A time may have been rounded to the second.
// A figure `was` leaves out is not one it says is missing: an older set's would still stand in for it on the screen.
function saysSame(was, row, source) {
  if (!FIGURES.every(([metric]) => was.figures[metric])) return false;
  const held = (metric) => was.figures[metric]?.value ?? null;
  const time = held('time_per_task');
  return held('coding_index') === row.score && held('cost_per_task') === row.cost && (time === null || row.time === null ? time === row.time : Math.abs(time - row.time) < 1)
    && (was.figures.cost_per_task?.caveat === true) === row.caveat && sameRights(was, source);
}
// Row `row` of model `m` as a result to import. One that corrects `was` keeps what `was` is known by.
function resultFrom(row, m, was, version, harness) {
  const about = was ? { version: was.version, harness: was.harness, harness_version: was.harness_version, effort: was.effort } : { version, harness, harness_version: null, effort: row.effort };
  return { publisher: m.publisher, release: m.release, basis: 'independent', ...about,
    missing: Object.fromEntries(Object.keys(about).filter((k) => about[k] === null).map((k) => [k, was?.missing[k] ?? 'not_published'])),
    figures: FIGURES.map(([metric, k, unit]) => ({ ...figure(metric, row[k], unit), ...(k === 'cost' && row.caveat ? { caveat: true } : {}) })) };
}

// The source's coding scores and `general` results in force for `owner`, newest first. One a person took out of force says
// nothing of the source.
function scoresHeld(owner, { usage, now }) {
  const read = readBenchmarks(owner, { usage, now });
  if (read.state === 'unreadable') refuse(`the Models data can't be read: ${read.why}`);
  const held = read.results.independent.filter((r) => r.source.site === SITE && !r.run && !r.held.includes('retired'));
  return { models: read.models, scores: held.filter((r) => r.figures.coding_index), general: held.filter(isGeneral) };
}
// The source of whichever of `scores` was imported last, whose terms and credit are the ones now recorded: an archived
// copy imported under new terms is dated before the reading whose terms had ended.
const lastRecorded = (scores) => scores.reduce((a, b) => (a && Date.parse(a.read_at) >= Date.parse(b.read_at) ? a : b), null)?.source;
// Why no reading could be imported for `owner` under the terms and credit recorded or `given`, or null.
export function rightsRefusal(owner, given = {}, { usage, now = Date.now() } = {}) {
  try { sourceFrom(lastRecorded(scoresHeld(owner, { usage, now }).scores), given, now); return null; } catch (e) {
    if (e instanceof Refusal) return e.message;
    throw e;
  }
}

// The day a reading is of, as its start.
function dayGiven(date, now) {
  if (date === undefined) refuse('it needs the day the scores were read, as --date YYYY-MM-DD');
  const day = dayStart(date) ?? refuse(`--date is not a date, as in 2026-12-23: ${shown(date)}`);
  if (!over(day, now)) refuse(`${dayText(day)} is in the future`);
  return day;
}
// What answers fn(), a refusal in it as one.
function refusable(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof Refusal) return { status: 'refused', why: e.message };
    throw e;
  }
}
// Imports `rows` under `source` and `as_of`, but for those of a model Desk does not know enough of. resultOf(row, known, entry)
// is a row as a result to import, null where it is in force already. `said` is what else the answer says, and `left` the
// rows left out before.  -> refreshScores' answer
function importRows(owner, rows, { source, as_of, known_models, details, resultOf, said, left = [] }, { usage, now }) {
  const models = [], results = [];
  let took = 0;
  for (const [key, mine] of Map.groupBy(rows, (r) => nameKey(r.model))) {
    const { known, entry, missing } = identify(mine[0].model, known_models, details.get(key));
    if (missing) { left.push({ model: mine[0].model, results: mine.length, missing }); continue; }
    took += mine.length;
    if (entry) models.push(entry);
    results.push(...mine.map((row) => resultOf(row, known, entry)).filter(Boolean));
  }
  const answer = { as_of, ...said, took, changed: 0, left };
  if (!took) return { status: 'none', ...answer };
  if (!results.length) return { status: 'unchanged', ...answer };

  const got = importBenchmarks(owner, JSON.stringify({ v: 1, source, as_of, models, results }), { usage, now });
  if (got.status === 'rejected') refuse(`the results can't be imported (${[got.code, ...(got.set_aside ?? []).map((s) => s.code)].join(', ')})`);
  // A model an earlier revision held, and this one does not, may have been known with other weights.
  for (const [release, its] of Map.groupBy(got.set_aside.filter((s) => s.in === 'results'), (s) => results[s.index].release)) {
    left.push({ model: release, results: its.length, missing: ['weights that agree with the ones Desk held before'] });
    answer.took -= its.length;
  }
  return { status: got.status === 'unchanged' ? 'unchanged' : 'taken', ...answer, changed: got.status === 'unchanged' ? 0 : got.coverage.kept };
}

// Imports reading `data`, given as its text, for `owner`.
//   given: { date, version, terms, attribution, rights_until, details: [{ model, publisher, weights, licence }], archive }, all but
//     `date` optional: `archive` the address of the public archive's copy it is from, `date` then the day of that copy
//   -> { status: 'refused', why } with nothing written
//      | { status: 'taken' | 'unchanged' | 'none', as_of, version, archived, took, changed, left: [{ model, results, missing: [what] }] }: `took`
//        the results now in force, `changed` those that were not already, and `none` where every one was left out
export function refreshScores(owner, data, given = {}, { usage, now = Date.now() } = {}) {
  return refusable(() => {
    const day = dayGiven(given.date, now);
    if (given.version !== undefined && !text(given.version)) refuse('--version names no version');
    const rows = rowsOf(data), details = detailsFrom(given.details ?? [], rows);

    const { models: known_models, scores } = scoresHeld(owner, { usage, now }), archived = !!given.archive;
    const onDay = scores.filter((r) => r.as_of.startsWith(given.date) && !!r.source.archive === archived), latest = onDay[0] ?? scores[0];
    // A reading of the same day corrects the one in force, so it goes by that one's time and spellings. An archived copy
    // and a saved reading never correct each other.
    const as_of = onDay[0]?.as_of ?? day;
    // Its address is part of what a result is known by, so a correction keeps the one it corrects.
    const source = { url: latest?.source.url ?? URL_OF, ...sourceFrom(lastRecorded(scores), given, now), ...(archived ? { archive: given.archive } : {}) };
    const wanted = given.version ?? latest?.version ?? VERSION;
    const version = scores.find((r) => r.version && bare(r.version) === bare(wanted))?.version ?? bare(wanted);
    const harnessOf = (v) => (v === null ? null : scores.find((r) => harnessKey(r.harness) === harnessKey(v))?.harness ?? HARNESS[nameKey(v)] ?? v);

    const resultOf = (row, known, entry) => {
      const was = known && onDay.find((r) => r.model_id === known.id && r.as_of === as_of && r.version === version && r.effort === row.effort && harnessKey(r.harness) === harnessKey(row.harness));
      return entry || !was || !saysSame(was, row, source) ? resultFrom(row, entry ?? known, was, version, harnessOf(row.harness)) : null;
    };
    return importRows(owner, rows, { source, as_of, known_models, details, resultOf, said: { version, archived } }, { usage, now });
  });
}

// The figures of general row `row`, and the named results `was` gives and `row` does not, now missing: an import takes
// none out, so a name left out of a correction would stand.
const figuresFrom = (row, was) => {
  const has = new Set(row.figures.map(figureKey));
  return [...row.figures, ...Object.keys(was?.figures ?? {}).filter((k) => GENERAL_RESULT.test(k) && !has.has(k)).map((k) => generalResult(k, null))];
};
// Imports general reading `data`, as refreshScores does a coding one.
//   given: refreshScores', less `version` and `archive`
//   -> refreshScores' answer, `general` true in place of `version` and `archived`. One of `left` at an effort Desk does not
//      know says `why` in place of `missing`
export function refreshGeneral(owner, data, given = {}, { usage, now = Date.now() } = {}) {
  return refusable(() => {
    const as_of = dayGiven(given.date, now), rows = generalRowsOf(data), details = detailsFrom(given.details ?? [], rows);
    const { models: known_models, scores, general } = scoresHeld(owner, { usage, now });
    const source = { url: URL_OF, ...sourceFrom(lastRecorded(general) ?? lastRecorded(scores), given, now) };

    const known_effort = (r) => EFFORTS.includes(r.effort);
    const left = rows.filter((r) => !known_effort(r)).map((r) => ({ model: `${r.model} at ${r.effort ?? 'no effort'}`, results: 1, why: r.effort === null ? 'The reading gives no effort for it.' : `Desk doesn't know the effort ${r.effort}.` }));
    const resultOf = (row, known, entry) => {
      const was = known && general.find((r) => r.model_id === known.id && r.as_of === as_of && r.effort === row.effort), figures = figuresFrom(row, was);
      if (!entry && was && sameRights(was, source) && figures.every((f) => was.figures[figureKey(f)]?.value === f.value)) return null;
      const m = entry ?? known;
      return { publisher: m.publisher, release: m.release, basis: 'independent', version: null, harness: null, harness_version: null, effort: row.effort,
        missing: { version: 'not_observed', harness: 'not_applicable', harness_version: 'not_applicable' }, figures };
    };
    return importRows(owner, rows.filter(known_effort), { source, as_of, known_models, details, resultOf, said: { general: true }, left }, { usage, now });
  });
}

// ---- the command line --------------------------------------------------------------------------------------
const USAGE = `usage: models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD> --owner <owner>
         [--model <name> [--publisher <name>] [--weights <open|closed>] [--licence <licence>]]...
         [--terms <usage terms>] [--attribution <credit>] [--rights-until <YYYY-MM-DD>] [--version <benchmark version>]
       models-scores.mjs refresh-general <reading.json> --date <YYYY-MM-DD> --owner <owner> [the same flags but --version]`;
const FLAGS = { '--date': 'date', '--owner': 'owner', '--terms': 'terms', '--attribution': 'attribution', '--rights-until': 'rights_until', '--version': 'version' };
const OF_MODEL = { '--publisher': 'publisher', '--weights': 'weights', '--licence': 'licence' };

// The words and flags of a command line, or null where it is not one this takes.
export function argsOf(argv) {
  const words = [], given = { details: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { words.push(a); continue; }
    const value = argv[++i], to = Object.hasOwn(OF_MODEL, a) ? given.details.at(-1) : given, name = OF_MODEL[a] ?? FLAGS[a];
    if (value === undefined) return null;
    if (a === '--model') given.details.push({ model: value });
    else if (!name || !to || Object.hasOwn(to, name)) return null;
    else to[name] = value;
  }
  return { words, given };
}

const flagsFor = ({ model, missing }) => [`--model ${shellQuote(model)}`, ...missing.map((what) => (what.startsWith('publisher') ? "--publisher '<publisher>'" : what.startsWith('open-weight') ? "--weights open --licence '<licence>'" : "--weights closed (or --weights open --licence '<licence>')"))].join(' ');
// What refreshScores or refreshGeneral came to, in lines. One of `left` may say `why` it was left out in place of what is missing.
export function reportOf({ status, why, as_of, version, archived, general, took, changed, left }) {
  if (status === 'refused') return [`Refused: ${why}. The scores in force are unchanged.`];
  const out = left.reduce((n, l) => n + l.results, 0), unknown = left.filter((l) => !l.why);
  return [
    status === 'none' ? `Took no results and left out ${out}. The scores in force are unchanged.`
      : status === 'unchanged' ? `Nothing changed. The ${plural(took, 'result')} it could take ${took === 1 ? 'is' : 'are'} already in force. Left out ${out}.`
        : `Took ${plural(took, 'result')} and left out ${out}.${changed < took ? ` New or changed: ${changed}. Already in force: ${took - changed}.` : ''}`,
    `${archived ? 'Archived' : 'Read'} on ${dayText(as_of)}. ${general ? 'General figures, which rank nothing' : `Coding Agent Index v${bare(version)}`}.`,
    ...left.map((l) => `Left out ${l.model} (${plural(l.results, 'result')}). ${l.why ?? `Desk doesn't know its ${l.missing.join(' or its ')}.`}`),
    ...(unknown.length ? ['To take what was left out, run the command again and add:', ...unknown.map((l) => `  ${flagsFor(l)}`)] : []),
  ];
}

// What each subcommand runs, given its file and flags. -> exit code
const running = (refresh) => (file, { owner, ...rest }) => {
  if (statSync(file).size > MAX_BYTES) throw new Error(`${file} is over ${MAX_BYTES} bytes`);
  const got = refresh(owner, readFileSync(file, 'utf8'), rest);
  const failed = ['refused', 'none'].includes(got.status);
  for (const line of reportOf(got)) (failed ? console.error : console.log)(line);
  return failed ? 1 : 0;
};
export const SUBCOMMANDS = { refresh: running(refreshScores), 'refresh-general': running(refreshGeneral) };

function main(argv) {
  const { words: [cmd, file, ...more], given } = argsOf(argv) ?? { words: [] };
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !file || more.length || !given.owner || (cmd === 'refresh-general' && given.version !== undefined)) { console.error(USAGE); return 2; }
  return SUBCOMMANDS[cmd](file, given);
}

if (isMain(import.meta.url, process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`models-scores: ${e.message}`); process.exitCode = 1; }
}
