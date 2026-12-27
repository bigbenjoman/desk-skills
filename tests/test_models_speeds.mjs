// suite: models speeds (inferd's published 8-agent speeds and each copy's published size, imported and shown on the 8 local agents view)
// layer: L2
// covers: desk/bin/models-speeds.mjs desk/bin/models-benchmarks.mjs desk/bin/desk-ui-models.mjs desk/bin/local-inference.mjs desk/bin/models-store.mjs
// fixtures/inferd/agents.csv is part of docs/data/speed/agents.csv in github.com/Incept5-AI/inferd (Apache 2.0), its rows as
// published. The coding scores are made up. A throwaway HOME, and nothing reaches a network.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-speeds-');
const HOME = join(T, 'home'), CONFIG = join(HOME, '.config', 'desk');
mkdirSync(CONFIG, { recursive: true });
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: CONFIG, DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs') });
const { importSpeeds, reportOf } = await import('../desk/bin/models-speeds.mjs');
const { importBenchmarks, readBenchmarks, withdraw } = await import('../desk/bin/models-benchmarks.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const HERE = dirname(fileURLToPath(import.meta.url)), FILE = join(HERE, 'fixtures', 'inferd', 'agents.csv');
const CSV = readFileSync(FILE, 'utf8'), [HEADER, ...LINES] = CSV.trimEnd().split('\n');
const NOW = Date.parse('2026-12-28T12:00:00Z');
const csvOf = (...lines) => [HEADER, ...lines, ''].join('\n');
const line = (id) => LINES.find((l) => l.startsWith(`${id},`));

let owners = 0;
const desk = () => {
  const owner = `owner-${++owners}`;
  return { owner, take: (csv = CSV) => importSpeeds(owner, csv, { now: NOW }),
    runs: () => Object.values(readBenchmarks(owner, { now: NOW }).results).flat().filter((r) => r.run),
    models: () => readBenchmarks(owner, { now: NOW }).models,
    score: (models) => importBenchmarks(owner, JSON.stringify({ v: 1, source: { url: 'https://bench.example.test/coding', licence: 'Example terms', attribution: 'Example Bench', rights_until: null }, as_of: '2026-12-21T00:00:00Z',
      models: models.map(([publisher, release, , more]) => ({ publisher, release, lifecycle: 'active', weights: 'open', licence: 'MIT', ...more })),
      results: models.map(([publisher, release, index]) => ({ publisher, release, basis: 'independent', version: '2.1', harness: 'claude', harness_version: null, effort: 'high', missing: { harness_version: 'not_published' }, figures: [{ metric: 'coding_index', value: index, unit: 'points' }] })) }), { now: NOW }),
    async view() {
      writeFileSync(join(CONFIG, 'models-owner'), `${owner}\n`);
      const { body } = await modelsRead('/api/models', 'view=local&harness=any', NOW);
      return new Map(body.items.map((i) => [i.release, i]));
    },
    files: () => { const dir = modelsDir(owner); return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort() : []; } };
};
const local = (items, release) => items.get(release)?.local;
const shown = (l) => [l.total_tokens_per_second, l.context_per_agent, l.host_gb, l.build, l.weights_gb, l.verdict];

// ---- AC1, AC7: what an import stores and leaves out
const a = desk();
a.score([['Mistral', 'Mistral 5 Nano', 31], ['DeepSeek', 'DeepSeek V4.1 Flash 1214', 49], ['Z.ai', 'GLM-5.3-Flash', 37]]);
const got = a.take();
const speeds = () => a.runs().filter((r) => r.figures.local_total_speed.value !== null);
{
  t('AC1 every 8-agent Mac Studio result of a mapped model is stored', [got.status, speeds().map((r) => r.run.row).sort()],
    ['taken', ['D0083', 'D0105', 'D0115', 'D0344', 'D0356', 'NM0020', 'NM0027', 'S0099', 'S0100', 'S0119', 'S0120', 'S0151', 'S0170', 'S0173', 'S0350', 'S0351']]);
  const r = speeds().find((x) => x.run.row === 'S0119');
  t('AC1 one keeps its build, context per agent, total speed, Mac, date, release and source', [r.release, r.run.build, r.run.context_per_agent, r.run.agents, r.figures.local_total_speed.value, r.run.host, r.as_of, r.version, r.run.preset, r.source.attribution, r.source.licence],
    ['Qwen3.8-27B', '4-bit, MLX', 16384, 8, 464.4, 'Mac Studio M5 Ultra 256 GB', '2026-12-01T00:00:00Z', '0.5.5', 'exact', 'inferd', 'Apache 2.0']);
  t('AC7 a model Desk does not map is named as left out, and nothing is stored for it', [got.left, a.models().some((m) => /inkling/i.test(m.release))], [[{ model: 'Inkling-2-Mini', results: 2, why: "Desk doesn't map it to a model." }], false]);
  t('a model already held keeps its publisher and licence, and is not added again', a.models().filter((m) => m.release === 'Mistral 5 Nano').map((m) => [m.publisher, m.weight_licence]), [['Mistral', 'MIT']]);
  const max = a.models().find((m) => m.release === 'Qwen3.8 Max');
  t('Qwen3.8 Max is listed, with open weights', [max.publisher, max.weights, max.weight_licence], ['Alibaba', 'open', 'qwen3.8-max']);
  t('the report says what was stored, what was left out and how to take it back', reportOf(got, 'solo').map((l) => l.replace(/[0-9a-f]{64}/, '<sha>')), [
    'Stored: 16 speed tests of 6 models from inferd, and 10 sizes of 9 models from Hugging Face, read on 2026-12-27.',
    '  Qwen3.8-27B: 3 speed tests', '  GLM-5.3-Flash: 2 speed tests', '  Qwen3.8-Flash-Next: 3 speed tests', '  Qwen4-35B-A3B: 3 speed tests', '  DeepSeek V4.1 Flash 1214: 3 speed tests', '  Mistral 5 Nano: 2 speed tests',
    "Left out Inkling-2-Mini (2 results). Desk doesn't map it to a model.", 'To take these back out of force, run:',
    '  node ~/.claude/desk/bin/models-benchmarks.mjs withdraw <sha> --owner solo', '  node ~/.claude/desk/bin/models-benchmarks.mjs withdraw <sha> --owner solo']);
}

// ---- AC2 to AC6: the row each model shows
{
  const v = await a.view(), row = (release) => shown(local(v, release));
  t('AC2 repeats of the newest release are averaged, and an older release is not in it', row('Qwen3.8-27B'), [464.8, 16384, 256, '4-bit, MLX', 16.1, 'fast_no_score']);
  t('AC2 the 16,384-token result comes before a newer one, and an exact one, with less context', [row('Qwen3.8-Flash-Next'), row('Qwen4-35B-A3B')], [[584.5, 16384, 256, '4-bit, oQ4e', 107.7, 'fast_no_score'], [513.95, 16384, 256, '4-bit, UD-IQ4_XS', 32, 'fast_no_score']]);
  t('AC2 a 256 GB Mac comes before a 512 GB one, however much faster, and AC5 a build with no published size has none', row('DeepSeek V4.1 Flash 1214'), [74.5, 16384, 256, 'inferd’s 256 GB build', null, 'too_slow']);
  t('AC2 the exact preset comes before the fast one', row('GLM-5.3-Flash'), [121.5, 16384, 512, '4-bit, oQ4e', null, 'too_slow']);
  const nano = local(v, 'Mistral 5 Nano');
  t('AC3 a model tested only on another Mac names it, and passes with its published context', [nano.verdict, nano.host_gb, nano.total_tokens_per_second, nano.weights_gb, nano.context_gb], ['passes', 512, 194.95, 63.3, 1.8]);
  t('AC4 one whose smallest published copy is over 256 GB is too big, at that size', ['Qwen3.8 Max', 'Kimi K3.1 Pro'].map((m) => [local(v, m).verdict, local(v, m).memory_gb, local(v, m).total_tokens_per_second]), [['too_big', 397.3, null], ['too_big', 592.7, null]]);
  t('one with a copy that fits and no test is not tested', ['GLM-5.3', 'Muse Glimmer 1.5', 'Mistral 5 Flash'].map((m) => [local(v, m).verdict, local(v, m).memory_gb]), [['not_tested', 216.7], ['not_tested', 17.4], ['not_tested', 242.9]]);
  t('AC10 the speed is credited to inferd and the size to Hugging Face', [nano.source.attribution, nano.source.site, nano.size_source.attribution, nano.size_source.site], ['inferd', 'github.com', 'Hugging Face', 'huggingface.co']);
  t('a row with no size credits none', local(v, 'GLM-5.3-Flash').size_source, null);
}
{
  const d = desk();
  d.take(csvOf(line('S0151'), line('S0350')));
  t('with no other release or preset, the one there is shows', [shown(local(await d.view(), 'Qwen3.8-27B')).slice(0, 2), shown(local(await d.view(), 'Qwen4-35B-A3B')).slice(0, 2)], [[456, 16384], [514.1, 16384]]);
  const e = desk();
  e.take(csvOf(line('D0105')));
  t('with no 16,384-token result, the one there is shows its own context', shown(local(await e.view(), 'Qwen3.8-Flash-Next')).slice(0, 2), [276.1, 4096]);
  const f = desk();
  f.take(csvOf(line('S0151'), line('S0151').replaceAll('S0151', 'X1').replace(',0.5.1,', ',0.10.0,').replace(',456.0,', ',300.0,'), line('S0151').replaceAll('S0151', 'X2').replace(',0.5.1,', ',0.10.0 line (development build),').replace(',456.0,', ',200.0,')));
  t('AC2 releases go by number, and a release comes before a build made on the way to it', shown(local(await f.view(), 'Qwen3.8-27B'))[0], 300);
  const g = desk();
  g.take(csvOf(line('S0350').replaceAll('unsloth/Qwen4-35B-A3B-GGUF UD-IQ4_XS', 'someone/Qwen4-35B-A3B-3bit')));
  t('AC5 a copy Desk does not know keeps its own name, and no size is guessed for it', shown(local(await g.view(), 'Qwen4-35B-A3B')), [514.1, 16384, 256, 'someone/Qwen4-35B-A3B-3bit', null, 'fast_no_score']);
}

// ---- AC9: the same file again
{
  const files = a.files(), again = a.take();
  t('AC9 the same file again stores nothing twice', [again.status, a.files(), reportOf(again, 'solo')[0]], ['unchanged', files, 'Nothing changed. Already in force: 16 speed tests of 6 models from inferd, and 10 sizes of 9 models from Hugging Face, read on 2026-12-27.']);
  const before = a.runs().length;
  t('nor does a later copy with one more result, but for that one', [a.take(CSV + `${line('S0151').replaceAll('S0151', 'X9')}\n`).status, a.runs().length], ['taken', before + 1]);
  a.take(CSV.replace(',464.4,', ',470.4,'));
  t('a result inferd corrects is corrected, not added', [a.runs().length, shown(local(await a.view(), 'Qwen3.8-27B'))[0]], [before + 1, 467.8]);

  const d = desk(), one = line('S0151'), after = async (csv) => { d.take(csvOf(csv)); return [d.runs().filter((r) => r.run.row === 'S0151').length, ...shown(local(await d.view(), 'Qwen3.8-27B')).slice(0, 3)]; };
  t('AC9 nor is one twice where inferd corrects its context, its Mac, its release or its date, and the row shows it as corrected',
    [await after(one), await after(one.replace(',16384,', ',4096,').replace(',456.0,', ',500.0,')), await after(one.replace('256 GB', '512 GB')), await after(one.replace(',0.5.1,', ',0.4.9,').replace(',456.0,', ',400.0,')), await after(one.replace('2026-11-30', '2026-11-29'))],
    [[1, 456, 16384, 256], [1, 500, 4096, 256], [1, 456, 16384, 512], [1, 400, 16384, 256], [1, 456, 16384, 256]]);
}

// ---- AC8: a file in another form
{
  const d = desk();
  d.take();
  const kept = d.files();
  const cases = {
    'a column gone': [CSV.replace('agg_tps,', 'total_tps,'), /no 1 column called agg_tps/],
    'a column more': [CSV.replace(/$/gm, ',x').replace(/\n,x$/, '\n'), /a column Desk doesn't know or has twice: x/],
    'a value too few': [csvOf(line('S0142').replace(',24,24,', ',24,')), /result 1 has 27 values for 28 columns/],
    'a speed that is no number': [csvOf(line('S0142').replace(',193.4,', ',fast,')), /result S0142 has a value that isn't valid, agg_tps: "fast"/],
    'a count of agents that is no number': [csvOf(line('S0142').replace(',16384,8,', ',16384,eight,')), /agents: "eight"/],
    'a date to come': [csvOf(line('S0142').replace('2026-11-30', '2027-11-30')), /date: "2027-11-30"/],
    'a preset nobody knows': [csvOf(line('S0142').replace(',exact,', ',turbo,')), /preset: "turbo"/],
    'one result twice': [csvOf(line('S0142'), line('S0142')), /gives result S0142 twice/],
    'a quote that never ends': [`${CSV}"x`, /a quoted value never ends/],
    'no 8-agent Mac Studio result': [csvOf(line('S0141'), line('S0204'), line('D0143')), /no result of 8 agents on a Mac Studio/],
    'nothing in it': ['', /28 columns called row_id/],
    'JSON in it': ['[{"model":"x"}]', /is not inferd's agents\.csv/],
  };
  for (const [name, [csv, why]] of Object.entries(cases)) { const r = d.take(csv); t(`AC8 a file with ${name} is refused with why, and changes nothing`, [r.status, why.test(r.why) || r.why, JSON.stringify(d.files()) === JSON.stringify(kept)], ['refused', true, true]); }
  t('AC7 one with only models Desk does not map stores nothing', [d.take(csvOf(line('S0142'))).status, JSON.stringify(d.files()) === JSON.stringify(kept)], ['none', true]);
}

// ---- a model Desk cannot take, and a document taken back out
{
  const d = desk();
  d.score([['Alibaba', 'Qwen3.8 27B', 20, { weights: 'closed', licence: null }], ['One', 'Qwen4 35B A3B', 20], ['Two', 'Qwen4-35B-A3B', 21], ['Moonshot', 'Kimi K3.1 Pro', 49, { weights: 'closed', licence: null }]]);
  const r = d.take();
  t('one held as closed weights, or from two publishers, is left out with why', r.left.map((l) => [l.model, l.results, l.why]), [['Inkling-2-Mini', 2, "Desk doesn't map it to a model."], ['Qwen3.8-27B', 3, 'Desk holds it as closed weights.'],
    ['Qwen4-35B-A3B', 3, "Desk knows one from One and one from Two, and can't tell which it is."], ['Kimi K3.1 Pro', 0, 'Desk holds it as closed weights.']]);
  withdraw(d.owner, r.speeds.sha256, { now: NOW });
  t('its speeds can be taken back out, and the sizes stay', shown(local(await d.view(), 'Qwen3.8-Flash-Next')), [null, null, null, '4-bit, oQ4e', 107.7, 'not_tested']);
}

// ---- the command line
{
  const BIN = join(HERE, '..', 'desk', 'bin', 'models-speeds.mjs');
  const run = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, `${r.stdout}${r.stderr}`]; };
  writeFileSync(join(T, 'bad.csv'), 'model,speed\nx,1\n');
  const [code, said] = run('import', FILE, '--owner', 'solo');
  t('import takes the file and names what it left out', [code, said.includes('Left out Inkling-2-Mini (2 results)')], [0, true]);
  const [bad, why] = run('import', join(T, 'bad.csv'), '--owner', 'solo');
  t('and exits 1 on another form, saying the results stand', [bad, why.startsWith('Refused: the file has no'), why.includes('The results in force are unchanged.')], [1, true, true]);
  t('with no owner or no file it says how it is used', [run('import', FILE)[0], run('import')[0], run()[0]], [2, 2, 2]);
}

console.log(fails ? `${fails} FAILED` : 'all models speeds checks passed');
process.exit(fails ? 1 : 0);
