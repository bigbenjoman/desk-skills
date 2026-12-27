#!/usr/bin/env node
// Fills in the 8 local agents view of the Models screen: from a saved copy of inferd's published agent speeds
// (docs/data/speed/agents.csv in github.com/Incept5-AI/inferd), and from the published size of each model's copy on
// Hugging Face, which MODELS below holds. It reads that one local file and no network, and runs no model.
//
// Every run of eight agents on a Mac Studio, of a model MODELS maps, is stored as a result of its own
// (models-benchmarks.mjs) with its build, context, Mac, date, release and preset, and inferd's id for it. A size is a result
// with a build and no speed, so each is credited to whoever published it; the view (desk-ui-models.mjs localOf) puts the two
// together by build. What a model's contexts take is stored only where inferd publishes it.
//
// A model the snapshot does not hold yet is added, and one it does keeps its publisher and licence. A model MODELS does
// not map is left out by name. A file in any other form is refused whole.
//
//   node models-speeds.mjs import <agents.csv> --owner <owner>       exit 1 when it is refused or nothing can be stored
import { readFileSync, statSync } from 'node:fs';
import { LOCAL, hostMemory } from './local-inference.mjs';
import { isMain } from './is-main.mjs';
import { isRealDay } from './machine.mjs';
import { importBenchmarks, readBenchmarks } from './models-benchmarks.mjs';
import { MAX_BYTES } from './models-catalogue.mjs';
import { over, text } from './models-common.mjs';
import { nameKey } from './models-scores.mjs';
import { plural } from './page-words.mjs';

const SPEEDS = { url: 'https://github.com/Incept5-AI/inferd/blob/main/docs/data/speed/agents.csv', licence: 'Apache 2.0', attribution: 'inferd', rights_until: null };
const SIZES = { url: 'https://huggingface.co/', licence: 'Each model’s own licence', attribution: 'Hugging Face', rights_until: null };
// The day the sizes below were read. One that is read again needs a later day, as the last read is the one shown.
const SIZED_ON = '2026-12-27';

// Each model shown: its name in Desk, the publisher and licence it is added with, `inferd` its name there, and its copies.
//   build       what the screen calls the copy
//   checkpoint  how inferd names it: the whole name, or its start up to a space. The first that fits is taken
//   repo, bytes the weights on Hugging Face and their size, left out where that copy's size is not published
//   context     what inferd says each agent's context takes: bytes for each token, and for each agent beside that
// A model never tested has the smallest copy found that a Mac can load.
const MODELS = [
  { release: 'Mistral 5 Nano', publisher: 'Mistral', licence: 'Mistral open-weight licence', inferd: 'NemoChonk-Nano 95B-A7B', copies: [
    // inferd's README, "NemoChonk-Nano on inferd", Memory: 12.0 KB a token and about 32 MB an agent.
    { build: 'Official 4-bit', checkpoint: 'mistralai/NemoChonk-Nano-95B-A7B-Preview', repo: 'mistralai/NemoChonk-Nano-95B-A7B-Preview', bytes: 63_290_582_542, context: { token: 12_000, agent: 32_000_000 } }] },
  { release: 'Qwen3.8-27B', publisher: 'Alibaba', licence: 'Apache 2.0', inferd: 'Qwen3.8-27B', copies: [
    { build: '4-bit, MLX', checkpoint: 'mlx-community/Qwen3.8-27B-4bit', repo: 'mlx-community/Qwen3.8-27B-4bit', bytes: 16_054_541_349 }] },
  { release: 'Qwen3.8-Flash-Next', publisher: 'Alibaba', licence: 'Qwen licence', inferd: 'Qwen3.8-Flash-Next', copies: [
    { build: '4-bit, oQ4e', checkpoint: 'Jundot/Qwen3.8-Flash-Next-oQ4e-mtp', repo: 'Jundot/Qwen3.8-Flash-Next-oQ4e-mtp', bytes: 107_670_127_978 }] },
  { release: 'Qwen4-35B-A3B', publisher: 'Alibaba', licence: 'Apache 2.0', inferd: 'Qwen4-35B-A3B', copies: [
    { build: '4-bit, UD-IQ4_XS', checkpoint: 'unsloth/Qwen4-35B-A3B-GGUF UD-IQ4_XS', repo: 'unsloth/Qwen4-35B-A3B-GGUF', bytes: 32_036_540_704 },
    { build: '4-bit, UD-Q4_K_M', checkpoint: 'unsloth/Qwen4-35B-A3B-GGUF UD-Q4_K_M', repo: 'unsloth/Qwen4-35B-A3B-GGUF', bytes: 35_184_587_040 }] },
  { release: 'DeepSeek V4.1 Flash 1214', publisher: 'DeepSeek', licence: 'MIT', inferd: 'DeepSeek V4.1 Flash 1214', copies: [
    { build: 'inferd’s 256 GB build', checkpoint: 'mlx-community/DeepSeek-V4.1-Flash-1214-oQ4e-mtp at the 256 GB default start:' },
    { build: '4-bit, oQ4e', checkpoint: 'mlx-community/DeepSeek-V4.1-Flash-1214-oQ4e-mtp' }] },
  // inferd names no repo for this copy, so its size is not known.
  { release: 'GLM-5.3-Flash', publisher: 'Z.ai', licence: 'MIT', inferd: 'GLM-5.3-Flash', copies: [{ build: '4-bit, oQ4e', checkpoint: 'GLM-5.3-Flash oQ4e-mtp' }] },
  { release: 'GLM-5.3', publisher: 'Z.ai', licence: 'GLM-5.3 licence', copies: [{ build: '1-bit, UD-IQ1_S', repo: 'unsloth/GLM-5.3-GGUF', bytes: 216_715_365_893 }] },
  { release: 'Muse Glimmer 1.5', publisher: 'Meta', licence: 'Apache 2.0', copies: [{ build: '4-bit, MLX', repo: 'lmstudio-community/Muse-Glimmer-1.5-30B-MLX-4bit', bytes: 17_376_243_624 }] },
  { release: 'Mistral 5 Flash', publisher: 'Mistral', licence: 'Mistral open-weight licence', copies: [{ build: '4-bit, oQ4e', repo: 'scottlowry/NemoChonk-Flash-422B-A24B-Preview-oQ4e-mtp', bytes: 242_878_309_494 }] },
  { release: 'Kimi K3.1 Pro', publisher: 'Moonshot AI', licence: 'Kimi licence', copies: [{ build: '1-bit, the smallest found', repo: 'KarLexAI/Kimi-K3.1-Pro-GGUF', bytes: 592_677_343_328 }] },
  { release: 'Qwen3.8 Max', publisher: 'Alibaba', licence: 'qwen3.8-max', copies: [{ build: '1-bit, the smallest found', repo: 'unsloth/Qwen3.8-2.4T-A95B-GGUF', bytes: 397_256_393_248 }] },
];

class Refusal extends Error {}
const refuse = (why) => { throw new Refusal(why); };
const shown = (v) => JSON.stringify(v);

// ---- inferd's file -----------------------------------------------------------------------------------------
const COLUMNS = ['row_id', 'release', 'date', 'platform', 'machine_class', 'model', 'checkpoint', 'preset', 'drafter', 'settings', 'harness', 'context_tokens', 'agents', 'rounds', 'output_tokens', 'agg_tps', 'agg_tps_r1', 'agg_tps_r2',
  'agg_tps_r3', 'ttft_median_s', 'ttft_max_s', 'answers_correct', 'answers_total', 'errors', 'wall_w', 'tok_per_j', 'notes', 'source_id'];
// The test every one of its speeds here is from: eight agents taking a turn at once.
const HARNESS = 'quick64';

// The records of CSV `data`: [[field]], one in quotes holding any comma, line break or doubled quote.
function recordsOf(data) {
  const out = [];
  let row = [], field = '', quoted = false;
  const endField = () => { row.push(field); field = ''; };
  const endRow = () => { endField(); if (row.length > 1 || row[0] !== '') out.push(row); row = []; };
  const s = data.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') field += c; else if (s[i + 1] === '"') { field += c; i++; } else quoted = false; }
    else if (c === '"' && field === '') quoted = true;
    else if (c === ',') endField();
    else if (c === '\n') endRow();
    else field += c;
  }
  if (quoted) refuse('a quoted value never ends');
  endRow();
  return out;
}
const count = (v) => (/^\d+(\.0)?$/.test(v) && Number(v) > 0 ? Number(v) : null);
const speedOf = (v) => (/^\d+(\.\d+)?$/.test(v) && Number(v) > 0 ? Number(v) : null);
const FAULTS = {
  row_id: (v) => !text(v), model: (v) => !text(v), checkpoint: (v) => !text(v), machine_class: (v) => hostMemory(v) === null, release: (v) => !/^\d+\.\d+\.\d+(?!\S)/.test(v), preset: (v) => !/^(exact|fast)\b/.test(v),
  date: (v, now) => !isRealDay(v) || !over(`${v}T00:00:00Z`, now), context_tokens: (v) => count(v) === null, agg_tps: (v) => speedOf(v) === null,
};
// The runs of eight agents on a Mac Studio in CSV `data`, as { column: text }.
function runsOf(data, now) {
  const [header = [], ...records] = recordsOf(data);
  const absent = COLUMNS.filter((c) => !header.includes(c)), unknown = header.filter((c) => !COLUMNS.includes(c));
  if (absent.length) refuse(`the file has no ${plural(absent.length, 'column')} called ${absent.join(', ')}, so it is not inferd's agents.csv as Desk knows it`);
  if (unknown.length || header.length !== COLUMNS.length) refuse(`the file has a column Desk doesn't know or has twice: ${unknown.join(', ') || header.find((c, i) => header.indexOf(c) !== i)}`);
  const seen = new Set();
  const runs = records.map((r, i) => {
    if (r.length !== header.length) refuse(`result ${i + 1} has ${plural(r.length, 'value')} for ${header.length} columns`);
    return Object.fromEntries(header.map((c, k) => [c, r[k].trim()]));
  }).filter((r) => {
    if (r.harness !== HARNESS) return false;
    if (count(r.agents) === null) refuse(`result ${r.row_id} has a value that isn't valid, agents: ${shown(r.agents)}`);
    return count(r.agents) === LOCAL.agents && /^Mac Studio\b/.test(r.machine_class);
  });
  for (const r of runs) {
    const bad = Object.keys(FAULTS).find((k) => FAULTS[k](r[k], now));
    if (bad) refuse(`result ${r.row_id} has a value that isn't valid, ${bad}: ${shown(r[bad])}`);
    if (seen.has(r.row_id)) refuse(`the file gives result ${r.row_id} twice`);
    seen.add(r.row_id);
  }
  if (!runs.length) refuse(`the file has no result of ${LOCAL.agents} agents on a Mac Studio`);
  return runs;
}

// ---- what is stored ----------------------------------------------------------------------------------------
const gb = (bytes) => Number((bytes / 1e9).toFixed(1));
const contextGb = (context, tokens) => (context ? gb(LOCAL.agents * (context.token * tokens + context.agent)) : null);
// A result as an import takes it, of model `m` (held or to be added).
const resultOf = (m, { version, harness, as_of, speed, run }) => ({ publisher: m.publisher, release: m.release, basis: 'independent', version, harness, harness_version: null, effort: null, as_of, run,
  missing: { ...(version === null ? { version: 'not_applicable' } : {}), ...(harness === null ? { harness: 'not_applicable' } : {}), harness_version: harness === null ? 'not_applicable' : 'not_published', effort: 'not_applicable' },
  figures: [{ metric: 'local_total_speed', value: speed, unit: 'tokens_per_second', ...(speed === null ? { missing: 'not_observed' } : {}) }] });
function speedResult(m, copies, r) {
  const copy = copies.find((c) => c.checkpoint && (r.checkpoint === c.checkpoint || r.checkpoint.startsWith(`${c.checkpoint} `))), tokens = count(r.context_tokens);
  const run = { host: r.machine_class, build: copy?.build ?? r.checkpoint, agents: LOCAL.agents, context_per_agent: tokens, weights_gb: null, context_gb: contextGb(copy?.context, tokens), preset: /^\w+/.exec(r.preset)[0],
    setup: `drafter ${r.drafter || 'not given'}; settings ${r.settings || 'default'}`, row: r.row_id };
  return resultOf(m, { version: r.release, harness: HARNESS, as_of: `${r.date}T00:00:00Z`, speed: speedOf(r.agg_tps), run });
}
const sizeResult = (m, copy) => resultOf(m, { version: null, harness: null, as_of: `${SIZED_ON}T00:00:00Z`, speed: null,
  run: { host: null, build: copy.build, agents: null, context_per_agent: null, weights_gb: gb(copy.bytes), context_gb: null } });

// Which model of the snapshot's `held` mapped model `x` is, or the one to add.  -> { model, entry } or { why } it can be neither
function identify(x, held) {
  const named = held.filter((m) => nameKey(m.release) === nameKey(x.release)), mine = named.length > 1 ? named.filter((m) => nameKey(m.publisher) === nameKey(x.publisher)) : named;
  if (named.length && mine.length !== 1) return { why: `Desk knows one from ${named.map((m) => m.publisher).join(' and one from ')}, and can't tell which it is.` };
  const [model = x] = mine;
  if (model.weights === 'closed') return { why: 'Desk holds it as closed weights.' };
  return { model, entry: model.weights === 'open' ? null : { publisher: model.publisher, release: model.release, lifecycle: model.lifecycle ?? 'active', weights: 'open', licence: x.licence } };
}

// Imports `parts`, [{ entry, results }] a model each, from `source`.  -> { status, sha256, kept: Map of results stored by release, aside: [release] }
function store(owner, source, as_of, parts, opts) {
  const results = parts.flatMap((p) => p.results), models = parts.map((p) => p.entry).filter(Boolean);
  const got = importBenchmarks(owner, JSON.stringify({ v: 1, source, as_of, models, results }), opts);
  // Only a model some earlier revision held with closed weights is set aside, and then all of its results are.
  const aside = new Set((got.set_aside ?? []).filter((s) => s.in === 'results').map((s) => results[s.index].release));
  if (got.status === 'rejected' && got.code !== 'no_valid_rows') refuse(`the results can't be imported (${[got.code, ...(got.problems ?? []).map((p) => p.code)].join(', ')})`);
  return { status: got.status === 'rejected' ? 'none' : got.status, sha256: got.sha256 ?? null, kept: new Map(parts.map((p) => [p.model.release, p.results.length]).filter(([r]) => !aside.has(r))), aside: [...aside] };
}

// Imports CSV `data`, given as its text, for `owner`.
//   -> { status: 'refused', why } with nothing written
//      | { status: 'taken' | 'unchanged' | 'none', speeds, sizes, left: [{ model, results, why }] }: `speeds` and `sizes` each as
//        store gives it, and `none`, with neither, where no result could be stored
export function importSpeeds(owner, data, { usage, now = Date.now() } = {}) {
  try {
    const runs = runsOf(data, now), read = readBenchmarks(owner, { usage, now });
    if (read.state === 'unreadable') refuse(`the Models data can't be read: ${read.why}`);
    const known = MODELS.map((x) => ({ ...x, ...identify(x, read.models) })), left = [], tested = [];
    for (const [name, mine] of Map.groupBy(runs, (r) => r.model)) {
      const x = known.find((k) => k.inferd === name);
      if (!x || x.why) left.push({ model: name, results: mine.length, why: x?.why ?? "Desk doesn't map it to a model." });
      else tested.push({ ...x, results: mine.map((r) => speedResult(x.model, x.copies, r)) });
    }
    if (!tested.length) return { status: 'none', left };
    const sized = known.filter((x) => !x.why && x.copies.some((c) => c.bytes)).map((x) => ({ ...x, results: x.copies.filter((c) => c.bytes).map((c) => sizeResult(x.model, c)) }));
    const newest = runs.map((r) => r.date).sort().at(-1);
    // Both were checked above, so only a snapshot that can take neither refuses them, and it refuses the first.
    const sizes = store(owner, SIZES, `${SIZED_ON}T00:00:00Z`, sized, { usage, now }), speeds = store(owner, SPEEDS, `${newest}T00:00:00Z`, tested, { usage, now });
    const closed = 'Desk held it as closed weights before.';
    for (const x of tested.filter((p) => speeds.aside.includes(p.model.release))) left.push({ model: x.inferd, results: x.results.length, why: closed });
    for (const x of known.filter((k) => !runs.some((r) => r.model === k.inferd) && (k.why || sizes.aside.includes(k.model.release)))) left.push({ model: x.release, results: 0, why: x.why ?? closed });
    const all = [speeds.status, sizes.status];
    return { status: all.includes('published') ? 'taken' : all.includes('unchanged') ? 'unchanged' : 'none', speeds, sizes, left };
  } catch (e) {
    if (e instanceof Refusal) return { status: 'refused', why: e.message };
    throw e;
  }
}

// ---- the command line --------------------------------------------------------------------------------------
// What importSpeeds came to, in lines.
export function reportOf({ status, why, speeds, sizes, left }, owner) {
  if (status === 'refused') return [`Refused: ${why}. The results in force are unchanged.`];
  const total = (kept) => [...kept.values()].reduce((n, k) => n + k, 0), stored = (part, what) => `${plural(total(part.kept), what)} of ${plural(part.kept.size, 'model')}`;
  return [
    ...(status === 'none' ? ['Stored nothing. The results in force are unchanged.'] : [
      `${status === 'unchanged' ? 'Nothing changed. Already in force' : 'Stored'}: ${stored(speeds, 'speed test')} from inferd, and ${stored(sizes, 'size')} from Hugging Face, read on ${SIZED_ON}.`,
      ...[...speeds.kept].map(([release, n]) => `  ${release}: ${plural(n, 'speed test')}`)]),
    ...left.map((l) => `Left out ${l.model}${l.results ? ` (${plural(l.results, 'result')})` : ''}. ${l.why}`),
    ...(status === 'taken' ? ['To take these back out of force, run:', ...[speeds, sizes].filter((p) => p.status === 'published').map((p) => `  node ~/.claude/desk/bin/models-benchmarks.mjs withdraw ${p.sha256} --owner ${owner}`)] : []),
  ];
}

// What each subcommand runs, given its file and owner. -> exit code
export const SUBCOMMANDS = {
  import(file, owner) {
    if (statSync(file).size > MAX_BYTES) throw new Error(`${file} is over ${MAX_BYTES} bytes`);
    const got = importSpeeds(owner, readFileSync(file, 'utf8')), failed = ['refused', 'none'].includes(got.status);
    for (const line of reportOf(got, owner)) (failed ? console.error : console.log)(line);
    return failed ? 1 : 0;
  },
};

function main([cmd, file, flag, owner, ...more]) {
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !file || flag !== '--owner' || !owner || more.length) { console.error('usage: models-speeds.mjs import <agents.csv> --owner <owner>'); return 2; }
  return SUBCOMMANDS[cmd](file, owner);
}

if (isMain(import.meta.url, process.argv[1])) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`models-speeds: ${e.message}`); process.exitCode = 1; }
}
