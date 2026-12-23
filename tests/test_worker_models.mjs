// suite: worker models (the tier decision and the §3b row)
// layer: L2
// Config §3b "Worker models" and the per-ticket tier pass.mjs takes from a triage record. The spawn
// arguments, the preflight and the requeue bump run end to end in test_batch_e2e.sh.
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelTier, parseWorkerEffort, parseWorkerModels } from '../desk/bin/desk-env.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

// Triage records as triage.sh and ticket-facts.mjs write them: lane, and size or null.
const rec = (lane, size) => ({ ticket: 'T-1', lane, size, branch: 'fix/T-1', files_in_scope: [], unknowns: [] });
t('lane A, size XS: standard', modelTier(rec('A', 'XS')), 'standard');
t('lane A, size S: standard', modelTier(rec('A', 'S')), 'standard');
t('lane E, size S: standard', modelTier(rec('E', 'S')), 'standard');
t('lane B, size S: high', modelTier(rec('B', 'S')), 'high');
t('lane B, size XS: high', modelTier(rec('B', 'XS')), 'high');
t('lane A, size M: high', modelTier(rec('A', 'M')), 'high');
t('lane E, size M: high', modelTier(rec('E', 'M')), 'high');
t('lane A, no size: high', modelTier(rec('A', null)), 'high');
t('lane A, size missing from the record: high', modelTier({ lane: 'A' }), 'high');
t('lowercase size reads the same', modelTier(rec('A', 's')), 'standard');
t('no record at all: high', modelTier(), 'high');

// Config §3b "Worker effort"; the launch arguments it gives run in test_worker_tools.mjs.
const effort = (...items) => { try { return JSON.stringify(parseWorkerEffort(items)); } catch (e) { return e.message; } };
t('effort: none names no start', effort('none'), '{}');
t('effort: pairs in one span', effort('0=medium 4b=high task=low resume=max 9=xhigh'), '{"0":"medium","9":"xhigh","4b":"high","task":"low","resume":"max"}');
t('effort: pairs in two spans, or split by a comma', effort('0=low', '3=high, 7=low'), '{"0":"low","3":"high","7":"low"}');
t('effort AC4: an unknown value is refused, naming it and the row', /Worker effort.*unknown effort `turbo`/.test(effort('0=medium 4b=turbo')), true);
t('effort AC4: the CLI\'s case is not guessed at', /unknown effort `High`/.test(effort('0=High')), true);
t('effort: an unknown start is refused, naming it', /unknown start `2`/.test(effort('2=low')), true);
t('effort: a word that is not a pair is refused', /`medium` is not a pair/.test(effort('medium')), true);
t('effort: a start named twice is refused', /start `3` is named twice/.test(effort('3=low 3=high')), true);

const models = (v) => { try { return JSON.stringify(parseWorkerModels(v)); } catch (e) { return `refused: ${/Worker models/.test(e.message) ? 'names the row' : e.message}`; } };
t('default: workers explicitly run on Opus', models('default'), '{"standard":"opus","high":"opus"}');
t('two models', models('standard=sonnet high=opus'), '{"standard":"sonnet","high":"opus"}');
t('either order, full names', models('high=claude-opus-5-5 standard=claude-sonnet-5-5'), '{"standard":"claude-sonnet-5-5","high":"claude-opus-5-5"}');
t('a bracketed alias', models('standard=sonnet high=opus[1m]'), '{"standard":"sonnet","high":"opus[1m]"}');
t('only one tier is refused', models('standard=sonnet'), 'refused: names the row');
t('an unknown tier is refused', models('standard=sonnet max=opus'), 'refused: names the row');
t('a tier named twice is refused', models('standard=sonnet high=opus high=haiku'), 'refused: names the row');
t('an empty model is refused', models('standard= high=opus'), 'refused: names the row');
t('a flag for a model is refused', models('standard=--x high=opus'), 'refused: names the row');
t('a shell character is refused', models('standard=a;b high=opus'), 'refused: names the row');
t('a bare model is refused', models('opus'), 'refused: names the row');

// The finder and text models: unset unless named, after either form, and never on their own.
t('AC1 no finder or text model: neither is set', models('standard=sonnet high=opus'), '{"standard":"sonnet","high":"opus"}');
t('AC2 a finder model after the tiers', models('standard=sonnet high=opus finder=haiku'), '{"standard":"sonnet","high":"opus","finder":"haiku"}');
t('AC3 a text model after default', models('default text=sonnet'), '{"standard":"opus","high":"opus","text":"sonnet"}');
t('both, in any order among the tiers', models('text=sonnet high=opus finder=haiku standard=sonnet'), '{"standard":"sonnet","high":"opus","finder":"haiku","text":"sonnet"}');
t('a finder model with no tiers or default is refused', models('finder=haiku'), 'refused: names the row');
t('the tiers after default are refused', models('default standard=sonnet high=opus'), 'refused: names the row');
t('a finder named twice is refused', models('default finder=haiku finder=sonnet'), 'refused: names the row');
t('an empty finder model is refused', models('default finder='), 'refused: names the row');
t('a flag for a text model is refused', models('default text=--x'), 'refused: names the row');
t('a full model name for the finder is refused: the Agent tool takes an alias', models('default finder=claude-haiku-5-5'), 'refused: names the row');
t('a full model name for the text model is accepted', models('default text=claude-sonnet-5-5'), '{"standard":"opus","high":"opus","text":"claude-sonnet-5-5"}');
const why = (v) => { try { parseWorkerModels(v); return 'accepted'; } catch (e) { return e.message; } };
for (const row of ['standard=fable high=opus', 'standard=opus high=claude-fable-5-2', 'default text=Fable', 'default finder=fable']) {
  t(`DS-1856 AC1 ${row} is refused with the reason`, /workers may not use Fable/.test(why(row)), true);
}
t('DS-1856 AC1 a tier naming default also resolves to Opus', models('standard=default high=opus'), '{"standard":"opus","high":"opus"}');
t('AC5 an unknown key is refused, naming the key and the row', /Worker models.*unknown key `reviewer`/.test(why('default reviewer=haiku')), true);
t('AC5 an unknown key after the tiers is named too', /unknown key `finders`/.test(why('standard=sonnet high=opus finders=haiku')), true);

// `desk-env model finder|text` prints the model, or `none` with exit 0 when the row names none.
const T = scratch('worker-models-');
const cli = (row, which, extra = {}) => {
  const cfg = join(T, 'config.md');
  writeFileSync(cfg, `## 3b. Caps\n| Field | Value |\n|---|---|\n| Worker models | \`${row}\` |\n`);
  const env = { ...process.env, DESK_CONFIG: cfg, DESK_MACHINE: join(T, 'none.md'), HOME: T, ...extra };
  delete env.DESK_LEVERS;
  delete env.DESK_LEVER_VALUES;
  if (extra.DESK_LEVERS != null) env.DESK_LEVERS = extra.DESK_LEVERS;
  if (extra.DESK_LEVER_VALUES != null) env.DESK_LEVER_VALUES = extra.DESK_LEVER_VALUES;
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'model',...which.split(' ')],
    { encoding: 'utf8', env });
  return `${r.status} ${r.stdout.trim()}`;
};
t('DS-398 AC6 finder unset: prints none, exits 0', cli('standard=sonnet high=opus', 'finder'), '0 none');
t('DS-398 AC6 text unset under default: prints none, exits 0', cli('default', 'text'), '0 none');
t('DS-398 AC6 finder set: prints it', cli('default finder=haiku', 'finder'), '0 haiku');
t('DS-398 a malformed row still exits 4', cli('opus', 'finder').split(' ')[0], '4');
// A ticket's pin that drew the finder-model lever a model prints that model; on its baseline, or with
// none, what the row says.
const drew = (m, set = 'finder-model') => ({ DESK_LEVERS: set, DESK_LEVER_VALUES: `finder-model=${m}` });
t('DS-1036 AC3 drew haiku, finder unset: its finders run on haiku', cli('default', 'finder', drew('haiku')), '0 haiku');
t('DS-1036 AC3 drew sonnet beside other levers, finder=opus: sonnet wins', cli('default finder=opus', 'finder', { DESK_LEVERS: 'memory finder-model', DESK_LEVER_VALUES: 'handoff-threshold=30 finder-model=sonnet' }), '0 sonnet');
t('DS-1036 on its baseline, finder=haiku: the row\'s haiku', cli('default finder=haiku', 'finder', drew('config', 'none')), '0 haiku');
t('DS-1036 on its baseline, finder unset: none', cli('default', 'finder', drew('config', 'none')), '0 none');
t('DS-1036 a drawn value that is no Agent tool alias is not passed on', cli('default finder=haiku', 'finder', drew('claude-haiku-5-5')), '0 haiku');
t('DS-1036 a pin from when finder-model had two arms, on with no value: sonnet, as it meant then', cli('default finder=opus', 'finder', { DESK_LEVERS: 'memory finder-model' }), '0 sonnet');
t('DS-1000 AC3 lever off, finder unset: none', cli('default', 'finder', { DESK_LEVERS: 'memory' }), '0 none');
t('DS-1000 AC3 lever off, finder=haiku: haiku', cli('default finder=haiku', 'finder', { DESK_LEVERS: 'none' }), '0 haiku');
t('DS-1000 the lever does not move the text model', cli('default text=haiku', 'text', drew('sonnet')), '0 haiku');
t('DS-1000 --row: the row\'s finder whatever the lever (the simplicity seat)', cli('default finder=haiku', 'finder --row', drew('sonnet')), '0 haiku');
t('DS-1000 --row with finder unset: none', cli('default', 'finder --row', drew('sonnet')), '0 none');
t('DS-1000 lever on, a malformed row still exits 4', cli('opus', 'finder', drew('sonnet')).split(' ')[0], '4');
t('DS-1000 an unknown flag is refused', cli('default', 'finder --raw').split(' ')[0] === '0', false);
rmSync(T, { recursive: true, force: true });

console.log(fails ? `${fails} failed` : 'worker models: all checks passed');
process.exit(fails ? 1 : 0);
