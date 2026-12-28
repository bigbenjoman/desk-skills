// suite: lever registry (each lever's layer, metrics, trips, code and preconditions in one place)
// layer: L1
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { scratch } from './scratch.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTRIES, REGISTRY, GUARDRAILS, DECISION_RULE, BALANCED_TIME, LeverRegistryError, loadRegistry, lever, trialable, preconditions, LOCAL_SHARE_ONLY, REASON_CODES, isValued, codeFingerprint, partOf, leverFingerprints, evaluatedIn, leverEvaluated, heldValues, evalsFile, armOn, armOff, decideChoices, startScoped, repoValuesOf, trialArms, trialValues } from '../desk/bin/lever-registry.mjs';
import { LEVERS, MODEL_BASELINE, leverRow, parseLevers, parseWorkerModels } from '../desk/bin/desk-env.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const loadError = (entries) => { try { loadRegistry(entries); return 'loaded'; } catch (e) { return e instanceof LeverRegistryError ? e.message : `other error: ${e.message}`; } };
const without = (name, drop) => ({ ...ENTRIES, [name]: drop({ ...ENTRIES[name], mechanism: { ...ENTRIES[name].mechanism } }) });

// AC1: all seven, in their layers, and the same names desk-env levers parses.
const byLayer = (layer) => Object.values(REGISTRY).filter((l) => l.layer === layer).map((l) => l.name).sort().join(' ');
t('AC1 low-risk layer', byLayer('low-risk'), 'admission-model failure-class handoff-threshold ledger ledger-record liveness-lock-aware memory preflight progress-budget question-handling start-text triage-model wrappers');
t('AC1 quality-risk layer', byLayer('quality-risk'), 'codex command-chaining effort finder-model meter rereview-seats review-reuse text-model worker-model');
const mt = REGISTRY.meter;
t('DS-1601 AC4 the meter is an on/off quality-risk lever on trial, weighed on dollars per ticket', `${mt.layer} ${isValued(mt)} ${mt.trialled} ${mt.mechanism.metric} ${mt.mechanism.minimum}`, 'quality-risk false true dollars per ticket 0.1');
t('DS-1601 AC4 it carries the shared guardrails the sequential test reads, and the audit trip', `${Object.keys(GUARDRAILS).every((k) => k in mt.guardrails)} ${mt.trips.map((x) => x.id).join(' ')}`, 'true post-merge-revert audit-p0');
t('DS-1601 AC4 with no levers row it is off', parseLevers([]).on.includes('meter'), false);
t('DS-1601 it needs local workers', `${preconditions('meter', { 'worker-location': 'local' }).eligible} ${preconditions('meter', { 'worker-location': 'cloud' }).eligible}`, 'true false');
const rs = REGISTRY['rereview-seats'];
t('DS-1438 AC1 rereview-seats is a quality-risk lever of three values on trial, config the baseline', `${rs.layer} ${isValued(rs)} ${rs.values.join(',')} ${rs.baseline} ${rs.trialled}`, 'quality-risk true config,narrow,narrow+small config true');
t('DS-1438 AC1 it trips on a post-merge revert, an audit P0, and its own step failing', rs.trips.map((x) => x.step ? `${x.id}:${x.step}` : x.id).join(' '), 'post-merge-revert own-step-error:desk-env seats audit-p0');
t('DS-1438 AC1 it is judged on its shadow sample, as the finder model lever is', `${rs.shadow?.metric} | ${REGISTRY['finder-model'].shadow === rs.shadow} | ${REGISTRY.codex.shadow}`, 'confirmed findings the arm missed in its shadow sample | true | undefined');
t('DS-1438 a shadow key that is not true fails loading', loadError(without('rereview-seats', (e) => { e.shadow = 'yes'; return e; })), 'lever-registry: lever "rereview-seats" has shadow "yes"; want true, or no shadow key');
t('DS-1632 AC1 it is weighed on review-stage dollars per merged ticket, down 15%, and adopts only after 20 shadow rounds', `${rs.mechanism.metric} ${rs.mechanism.minimum} ${rs.mechanism.minimum_set} ${rs.shadow_rounds}`, 'review-stage dollars per merged ticket 0.15 true 20');
t('DS-1632 shadow rounds that are not a whole number above 0 fail loading', loadError(without('rereview-seats', (e) => { e.shadow_rounds = 0; return e; })), 'lever-registry: lever "rereview-seats" has shadow_rounds "0"; want a whole number above 0 on a lever judged on its shadow sample');
t('DS-1632 shadow rounds on a lever with no shadow sample fail loading', loadError(without('meter', (e) => { e.shadow_rounds = 20; return e; })), 'lever-registry: lever "meter" has shadow_rounds "20"; want a whole number above 0 on a lever judged on its shadow sample');
t('DS-1632 no other lever names shadow rounds', Object.values(REGISTRY).filter((l) => l.shadow_rounds).map((l) => l.name).join(' '), 'rereview-seats');
const dropCodex = Object.fromEntries(Object.entries(ENTRIES).filter(([n]) => n !== 'codex'));
t('AC1 a lever desk-env knows with no entry fails loading, by name', loadError(dropCodex), 'lever-registry: no entry for "codex", which desk-env knows as a lever');
t('AC1 an entry desk-env does not know fails loading, by name', loadError({ ...ENTRIES, turbo: ENTRIES.memory }), 'lever-registry: entry "turbo" is not a lever desk-env knows (add it to LEVERS in desk-env.mjs)');
t('AC1 the quality-risk layer is trialled (DS-646)', Object.values(REGISTRY).filter((l) => l.layer === 'quality-risk').every((l) => l.trialled === true), true);
t('AC1 the low-risk layer is trialled, but the ledger levers', Object.values(REGISTRY).filter((l) => l.layer === 'low-risk' && !['admission-model', 'ledger', 'ledger-record', 'liveness-lock-aware', 'progress-budget', 'triage-model'].includes(l.name)).every((l) => l.trialled === true), true);
t('AC1 the ledger is declared but not trialled (DS-893)', REGISTRY.ledger.trialled, false);
t('the ledger-record lever is declared but not trialled', REGISTRY['ledger-record'].trialled, false);
// Triage's lane call on another model, set by hand and never trialled.
const tl = REGISTRY['triage-model'];
t('DS-2061 triage-model is config or sonnet, config the baseline, never trialled', `${tl.model} ${tl.values.join(',')} ${tl.baseline} ${tl.trialled}`, 'triage config,sonnet config false');
t('DS-2061 so levers decide takes its values alone, and trial for one that is trialled', `${decideChoices('triage-model').join(',')} ${decideChoices('text-model').join(',')}`, 'config,sonnet config,sonnet,trial');
const am= REGISTRY['admission-model'];
t('DS-2062 AC7 admission-model is set by hand among config, paired and codex, config the baseline, never trialled', `${isValued(am)} ${am.values.join(',')} ${am.baseline} ${am.trialled} ${am.row_value ?? 'none'}`, 'true config,paired,codex config false none');
const ht = REGISTRY['handoff-threshold'];
t('DS-1037 handoff-threshold is a low-risk lever of four values on trial, config the baseline', `${ht.layer} ${isValued(ht)} ${ht.values.join(',')} ${ht.baseline} ${ht.trialled}`, 'low-risk true config,20,30,45 config true');
t('DS-1037 it is weighed on dollars per ticket, and covers the handoff hook and handoff.mjs', `${ht.mechanism.metric} | ${ht.code.map((c) => c.path).join(' ')}`, 'dollars per ticket | hooks/desk-handoff.py desk/bin/handoff.mjs');
t('DS-1037 it needs local workers', `${preconditions('handoff-threshold', { 'worker-location': 'local' }).eligible} ${preconditions('handoff-threshold', { 'worker-location': 'cloud' }).eligible}`, 'true false');
// DS-1437 AC1: the start-text lever.
const st = REGISTRY['start-text'];
t('DS-1437 AC1 start-text is a low-risk lever on trial, valued config and diet, config the baseline', `${st.layer} ${st.trialled} ${isValued(st)} ${st.values.join(',')} ${st.baseline}`, 'low-risk true true config,diet config');
t('DS-1437 AC1 it is weighed on desk text bytes loaded per start, with a set minimum', `${st.mechanism.metric} | ${st.mechanism.direction} | ${st.mechanism.minimum_set} ${st.mechanism.minimum > 0}`, 'desk text bytes loaded per start | down | true true');
t('DS-1437 AC1 its trip is the post-merge revert', st.trips.map((x) => x.id).join(' '), 'post-merge-revert');
t('DS-1437 AC1 its code is the start-text part of spawn-worker.sh', st.code.map((c) => `${c.path}:${c.part}`).join(' '), 'desk/bin/spawn-worker.sh:start text');
const cc = REGISTRY['command-chaining'];
t('DS-1599 AC3 command-chaining is an on/off quality-risk lever on trial', `${cc.layer} ${isValued(cc)} ${cc.trialled}`, 'quality-risk false true');
t('DS-1599 AC3 it is off unless a repo\'s row names it', `${leverRow(['none']).on.includes('command-chaining')} ${leverRow(['auto']).on.includes('command-chaining')} ${leverRow(['command-chaining']).on.includes('command-chaining')}`, 'false false true');
t('DS-1599 it is weighed on dollars per ticket, the minimum unset', `${cc.mechanism.metric} ${cc.mechanism.minimum}`, 'dollars per ticket null');
t('DS-1599 trips: post-merge revert and a blind-audit P0', cc.trips.map((x) => x.id).join(' '), 'post-merge-revert audit-p0');
t('DS-1599 its code is spawn-worker\'s part and the section\'s own file', cc.code.map((c) => (c.part ? `${c.path}:${c.part}` : c.path)).join(' '), 'desk/bin/spawn-worker.sh:command chaining skills/desk-autopilot/references/worker-contract-chaining.md');
t('DS-1599 it needs local workers', `${preconditions('command-chaining', { 'worker-location': 'local' }).eligible} ${preconditions('command-chaining', { 'worker-location': 'cloud' }).eligible}`, 'true false');
t('AC1 the loaded registry is frozen', Object.isFrozen(REGISTRY) && Object.isFrozen(REGISTRY.preflight) && Object.isFrozen(REGISTRY.preflight.code), true);

// AC2: a name in a repo's levers row that the registry does not declare is refused, by name.
const row = trialable(['preflight', 'turbo', 'memory', 'warp-drive']);
t('AC2 declared levers may be trialled', row.ok.join(' '), 'preflight memory');
t('AC2 undeclared levers are refused', row.refused.join(' '), 'turbo warp-drive');
t('AC2 the message names each refused lever', /"turbo"/.test(row.message) && /"warp-drive"/.test(row.message), true);
t('AC2 the message does not name a declared lever as refused', /"preflight"/.test(row.message), false);
t('AC2 nothing refused, no message', trialable(['wrappers', 'effort']).message, null);
t('AC2 a lever removed from the registry is refused', trialable(['codex'], loadRegistry(dropCodex, LEVERS.filter((n) => n !== 'codex'))).refused.join(' '), 'codex');
const raw = trialable(['Preflight, turbo', 'MEMORY']);
t('AC2 the row is read as desk-env reads it: case and comma-separated items', `${raw.ok.join(' ')} | ${raw.refused.join(' ')}`, 'preflight memory | turbo');
t('AC2 and agrees with desk-env on which are on', raw.ok.join(' '), parseLevers(['Preflight, turbo', 'MEMORY']).on.join(' '));

// AC3: loading fails naming the lever and the missing key.
t('AC3 the shipped registry loads', loadError(ENTRIES), 'loaded');
t('AC3 no mechanism metric', loadError(without('memory', (e) => { delete e.mechanism.metric; return e; })), 'lever-registry: lever "memory" is missing "mechanism.metric"');
t('AC3 an empty mechanism metric', loadError(without('wrappers', (e) => { e.mechanism.metric = ''; return e; })), 'lever-registry: lever "wrappers" is missing "mechanism.metric"');
t('AC3 no mechanism at all', loadError(without('codex', (e) => { delete e.mechanism; return e; })), 'lever-registry: lever "codex" is missing "mechanism"');
t('AC3 no code files', loadError(without('preflight', (e) => { delete e.code; return e; })), 'lever-registry: lever "preflight" is missing "code"');
t('AC3 an empty code list', loadError(without('effort', (e) => { e.code = []; return e; })), 'lever-registry: lever "effort" is missing "code"');
t('AC3 a code entry with no path', loadError(without('review-reuse', (e) => { e.code = [{ part: 'x' }]; return e; })), 'lever-registry: lever "review-reuse" is missing "code"');
t('AC3 an unknown layer is refused', loadError(without('memory', (e) => { e.layer = 'medium'; return e; })), 'lever-registry: lever "memory" has layer "medium"; want low-risk, quality-risk or factorial');
t('AC3 every declared code file exists', Object.values(REGISTRY).flatMap((l) => l.code).filter((c) => !existsSync(join(ROOT, c.path))).map((c) => c.path).join(', '), '');

// AC4: effort needs the local worker location.
t('AC4 effort with a cloud worker location is ineligible', preconditions('effort', { 'worker-location': 'cloud' }).eligible, false);
t('AC4 and the reason names the row', /worker-location" is cloud, want local/.test(preconditions('effort', { 'worker-location': 'cloud' }).reasons[0]), true);
t('AC4 effort with a local worker location is eligible', preconditions('effort', { 'worker-location': 'local' }).eligible, true);
t('AC4 a lever with no precondition is eligible with a cloud worker location', preconditions('memory', { 'worker-location': 'cloud' }).eligible, true);
t('AC4 an undeclared lever is never eligible', preconditions('turbo', { 'worker-location': 'local' }).eligible, false);

// DS-1456: at `cloud local=<n>%` the levers needing local workers are eligible, for the local share only.
const SHARED = { 'worker-location': 'cloud', 'local-share': 25, 'worker-model': 'opus' };
for (const n of ['effort', 'worker-model', 'handoff-threshold']) {
  const p = preconditions(n, SHARED);
  t(`DS-1456 AC12 ${n} reads eligible at a local share, with the note "local share only"`, `${p.eligible} ${p.notes.join()}`, 'true local share only');
  const plain = preconditions(n, { ...SHARED, 'local-share': 0 });
  t(`DS-1456 AC11 ${n} at plain cloud stays ineligible with today's reason`, `${plain.eligible} ${/worker-location" is cloud, want local/.test(plain.reasons[0])} ${plain.notes.length}`, 'false true 0');
}
t('DS-1456 AC12 a lever needing nothing local has no note', preconditions('memory', SHARED).notes.length, 0);
t('DS-1456 at local, no note', preconditions('effort', { 'worker-location': 'local' }).notes.length, 0);
t('DS-1456 the share does not lift another precondition', preconditions('worker-model', { ...SHARED, 'worker-model': 'sonnet' }).eligible, false);
t('DS-1456 nor notes local share only on a lever another precondition keeps ineligible', preconditions('worker-model', { ...SHARED, 'worker-model': 'sonnet' }).notes.length, 0);
t('DS-1456 AC12 the note is exported as LOCAL_SHARE_ONLY', LOCAL_SHARE_ONLY, 'local share only');

// The finder-model lever: its models against the row's finders, and its precondition on §3b Worker
// models' finder=.
const fm = lever('finder-model');
t('DS-1036 AC3 finder-model carries sonnet and haiku against config, the row\'s finders, and sonnet-light', `${fm.model} ${fm.values.join(',')} ${fm.baseline} ${fm.baseline === MODEL_BASELINE}`, 'finder config,sonnet,haiku,sonnet-light config true');
// DS-2064: sonnet-light is drawn only where the levers row names it, is never set by hand, and one missed bug ends its trial.
t('DS-2064 a trial naming no arm leaves sonnet-light out', trialValues(fm).join(), 'config,sonnet,haiku');
t('DS-2064 a trial naming it draws it against config alone', trialValues(fm, trialArms({ arms: { 'finder-model': ['sonnet-light'] } }).arms['finder-model']).join(), 'config,sonnet-light');
t('DS-2064 a trial naming sonnet and haiku is the one it always was, with no arm set of its own', JSON.stringify(trialArms({ arms: { 'finder-model': ['sonnet', 'haiku'] } }).arms), '{}');
t('DS-2064 it is not one of the choices set by hand', decideChoices('finder-model').join(), 'config,sonnet,haiku,trial');
t('DS-2064 AC6 one bug only Opus confirmed reverts the lever at once', fm.trips.some((x) => x.id === 'sonnet-miss' && x.hard), true);
t('DS-2064 AC7 the levers whose trial changes a review', Object.values(REGISTRY).filter((l) => l.review).map((l) => l.name).join(' '), 'codex review-reuse rereview-seats');
t('DS-2064 a named_only value that is the baseline fails loading', loadError(without('finder-model', (e) => { e.named_only = ['config']; return e; })), 'lever-registry: lever "finder-model" has "named_only" that is not a list of some of its values but the baseline');
t('DS-1000 each model is one the finder= check takes', trialValues(fm).filter((v) => v !== fm.baseline).map((v) => parseWorkerModels(`default finder=${v}`).finder).join(' '), 'sonnet haiku');
t('DS-1000 a lever with no model carries none', 'model' in lever('effort'), false);
t('DS-1036 a finder model that is no alias fails loading', loadError(without('finder-model', (e) => { e.values = ['config', 'claude-sonnet-5-5']; return e; })), 'lever-registry: lever "finder-model" has finder model "claude-sonnet-5-5"; want an Agent tool alias');
t('DS-1036 a model kind desk has not got fails loading', loadError(without('finder-model', (e) => { e.model = 'sonnet'; return e; })), 'lever-registry: lever "finder-model" has model "sonnet"; want finder, worker, text or triage');
t('DS-1036 a model lever with no values fails loading', loadError(without('finder-model', (e) => { delete e.values; delete e.baseline; return e; })), 'lever-registry: lever "finder-model" is missing "values"');
t('DS-1036 a model lever\'s baseline is config', loadError(without('finder-model', (e) => { e.baseline = 'sonnet'; return e; })), 'lever-registry: lever "finder-model" has model "finder" and baseline "sonnet"; a model lever\'s baseline is config');
t('DS-1000 quality-risk, dollars per start, minimum unset', `${fm.layer} ${fm.mechanism.metric} ${fm.mechanism.minimum}`, 'quality-risk dollars per start null');
t('DS-1000 trips: a bug Sonnet missed, post-merge revert, its own step, a blind-audit P0', fm.trips.map((x) => `${x.id}${x.step ? `:${x.step}` : ''}`).join(' '), 'sonnet-miss post-merge-revert own-step-error:desk-env model finder audit-p0');
t('DS-1000 its code is desk-env model finder and the light reviewers', JSON.stringify(fm.code), '[{"path":"desk/bin/desk-env.mjs","part":"model finder"},{"path":"desk/bin/desk-env-cli.mjs","part":"model finder"},{"path":"desk/bin/light-reviewers.mjs"},{"path":"desk/bin/light-seats.mjs"}]');
t('DS-1036 a repo whose finder= is already one of its models is ineligible', ['sonnet', 'haiku'].map((m) => preconditions('finder-model', { 'worker-finder-model': m }).eligible).join(' '), 'false false');
t('DS-1036 and the reason names the model, which would be the baseline', /worker-finder-model" is already haiku .*that value would be the baseline/.test(preconditions('finder-model', { 'worker-finder-model': 'haiku' }).reasons[0]), true);
t('DS-1000 AC4 finder= unset is eligible', preconditions('finder-model', { 'worker-location': 'local', 'worker-finder-model': 'none' }).eligible, true);
t('DS-1036 finder= on another model is eligible', preconditions('finder-model', { 'worker-location': 'local', 'worker-finder-model': 'opus' }).eligible, true);
t('DS-1000 AC4 an unreadable row does not make it ineligible', preconditions('finder-model', { 'worker-location': 'local', 'worker-finder-model': null }).eligible, true);
t('DS-1550 AC7 a repo whose workers run in the cloud is ineligible: its review never gets the pin', [preconditions('finder-model', { 'worker-location': 'cloud', 'worker-finder-model': 'none' }).eligible, preconditions('finder-model', { 'worker-location': 'cloud', 'local-share': 25, 'worker-finder-model': 'none' }).eligible].join(' '), 'false true');

// The worker-model lever: every start on its model against the row's.
const wm = lever('worker-model');
t('DS-1036 AC1 worker-model is a quality-risk lever with values and a baseline, on trial', `${wm.layer} ${wm.model} ${wm.values.join(',')} ${wm.baseline} ${wm.trialled}`, 'quality-risk worker config,sonnet,opencode-go/kimi-k3.1-pro config true');
t('DS-1036 AC1 a quality-risk lever with values loads', loadError({ ...ENTRIES, codex: { ...ENTRIES.codex, values: ['a', 'b'], baseline: 'a' } }), 'loaded');
t('DS-1635 AC3 weighed on worker-stage dollars per merged ticket down 15%, its code pass.mjs startModel', `${wm.mechanism.metric} ${wm.mechanism.minimum} | ${JSON.stringify(wm.code)}`, 'worker-stage dollars per merged ticket 0.15 | [{"path":"desk/bin/pass.mjs","part":"startModel"}]');
t('DS-1635 AC1 the starts it governs are every worker start but a review round\'s and Stage 7\'s', wm.mechanism.starts.join(' '), '0 3 4 5 6 8 9 task resume');
t('DS-1635 AC6 only XS and S tickets draw it', wm.bands.join(','), 'XS,S');
t('DS-1036 trips: post-merge revert and a blind-audit P0', wm.trips.map((x) => x.id).join(' '), 'post-merge-revert audit-p0');
t('DS-1036 needs local workers', `${preconditions('worker-model', { 'worker-location': 'local', 'worker-model': 'default' }).eligible} ${preconditions('worker-model', { 'worker-location': 'cloud', 'worker-model': 'default' }).eligible}`, 'true false');
t('DS-1036 a repo whose standard= is already its model is ineligible', `${preconditions('worker-model', { 'worker-location': 'local', 'worker-model': 'sonnet' }).eligible} ${preconditions('worker-model', { 'worker-location': 'local', 'worker-model': 'opus' }).eligible}`, 'false true');

// DS-1551: the text-model lever: the Stage 7 start's model against the row's.
const tm = lever('text-model');
t('DS-1551 AC4 text-model is a quality-risk lever on trial, sonnet against config', `${tm.layer} ${tm.model} ${tm.values.join(',')} ${tm.baseline} ${tm.trialled} ${tm.stage}`, 'quality-risk text config,sonnet config true 7');
t('DS-1551 AC3 weighed on Stage 7 dollars, on the tickets that ran Stage 7, with the redo guardrail', `${tm.mechanism.metric} | ${tm.rows} | ${tm.guardrails.redo?.margin.max_rate_ratio}`, 'Stage 7 dollars per ticket | tickets that ran Stage 7 | 1.25');
t('DS-1551 AC3 trips: post-merge revert and a blind-audit P0', tm.trips.map((x) => x.id).join(' '), 'post-merge-revert audit-p0');
t('DS-1551 AC4 it alone of the model levers moves one start', Object.values(REGISTRY).filter(startScoped).map((l) => l.name).join(' '), 'text-model');
t('DS-1551 AC6 it needs Stage 7 on this computer', `${preconditions('text-model', { 'worker-location': 'local' }).eligible} ${preconditions('text-model', { 'worker-location': 'cloud' }).eligible}`, 'true false');
t('DS-1551 a repo whose Stage 7 already runs on its model is ineligible', `${preconditions('text-model', { 'worker-location': 'local', 'worker-text-model': 'sonnet' }).eligible} ${preconditions('text-model', { 'worker-location': 'local', 'worker-text-model': 'opus' }).eligible}`, 'false true');
{
  const root = scratch('lever-registry-models-');
  const textIn = (row) => {
    mkdirSync(join(root, 'repos', 'a__b'), { recursive: true });
    writeFileSync(join(root, 'repos', 'a__b', 'config.md'), `## 3b. Autopilot\n\n| Field | Value |\n|---|---|\n| Worker models | \`${row}\` |\n`);
    return repoValuesOf('a__b', root)['worker-text-model'];
  };
  t('DS-1551 the Stage 7 model read is text=, else a tier it tries, else the high tier\'s', ['default', 'default text=haiku', 'standard=opus high=fable', 'standard=sonnet high=opus', 'standard=sonnet high=opus text=opus', 'nonsense'].map((r, i) => textIn(`${r}${' '.repeat(i)}`)).join(' '), 'opus haiku  sonnet opus ');
  rmSync(root, { recursive: true, force: true });
}

// AC5: the mechanism metric with its minimum, and the epic's guardrail margins.
const min = (name) => `${lever(name).mechanism.metric} ${lever(name).mechanism.direction} ${lever(name).mechanism.minimum}`;
t('AC5 preflight', min('preflight'), 'preflight dollars per start down 0.3');
t('AC5 wrappers', min('wrappers'), 'permission denials per start down 0.25');
t('AC5 memory', min('memory'), 'start bytes down 0.2');
const ef = lever('effort');
t('DS-1633 AC2 effort: worker-stage dollars per start, down at least 10%, set', `${min('effort')} ${ef.mechanism.minimum_set}`, 'worker-stage dollars per start down 0.1 true');
t('DS-1633 AC2 weighed on the worker starts alone: not a review round\'s (4b) or Stage 7\'s', ef.mechanism.starts.join(' '), '0 3 4 5 6 8 9 task resume');
t('DS-1633 AC1 effort: arms medium (baseline) and low, XS and S only, one model', `${ef.values.join(',')} ${ef.baseline} ${ef.bands.join(',')} ${ef.same_model}`, 'medium,low medium XS,S true');t('AC5 the other two name a metric with the minimum not yet set', ['failure-class', 'review-reuse'].every((n) => lever(n).mechanism.metric && lever(n).mechanism.minimum === null && lever(n).mechanism.minimum_set === false), true);
t('DS-1451 AC1 codex: seats died per review, down at least 20%', min('codex'), 'codex seats died per review down 0.2');
t('AC5 the set minimums are marked set', ['preflight', 'wrappers', 'memory', 'codex'].every((n) => lever(n).mechanism.minimum_set === true), true);
t('AC5 every lever carries the guardrails', Object.values(REGISTRY).every((l) => Object.keys(GUARDRAILS).every((k) => l.guardrails[k] === GUARDRAILS[k])), true);
t('AC5 and only codex and question handling have their own, and review-reuse and text-model, at Stage 7, the redo guardrail', Object.values(REGISTRY).filter((l) => l.guardrails !== GUARDRAILS).map((l) => `${l.name}:${Object.keys(l.guardrails).filter((k) => !Object.hasOwn(GUARDRAILS, k))}`).join(' '), 'codex:codex-p0-p1,codex-unique-share review-reuse:redo text-model:redo question-handling:interruptions');
const cg = lever('codex').guardrails;
t('DS-1451 AC1 codex guards confirmed P0 and P1 findings per Codex run, refused below 0.8 times the off arm\'s',
  JSON.stringify([cg['codex-p0-p1']?.metric, cg['codex-p0-p1']?.margin]), JSON.stringify(['confirmed P0 and P1 findings per Codex run', { min_rate_ratio: 0.8 }]));
t('DS-1451 AC1 and the Codex seat\'s unique-finding share, refused below 0.8 times the off arm\'s',
  JSON.stringify([cg['codex-unique-share']?.metric, cg['codex-unique-share']?.margin]), JSON.stringify(['the Codex seat\'s share of confirmed findings only it raised', { min_rate_ratio: 0.8 }]));
t('DS-1451 a breach of either has words of its own', ['guardrail_codex_p0_p1', 'guardrail_codex_unique_share'].every((c) => typeof REASON_CODES[c] === 'string'), true);
t('AC5 acceptance within 5 points', GUARDRAILS.acceptance.margin.max_drop_points, 5);
t('AC5 fix tries and parks rate ratio below 1.25', GUARDRAILS['fix-tries-parks'].margin.max_rate_ratio, 1.25);
t('AC5 fix tries and parks exclude quota and dependency wait', GUARDRAILS['fix-tries-parks'].excludes.join(', '), 'quota, dependency wait');
t('AC5 the other guardrails', ['ci-reds', 'review-p0-p1', 'post-merge'].every((k) => GUARDRAILS[k].margin.max_rate_ratio === 1.25), true);
t('AC5 decision rule', `${DECISION_RULE.probability} ${DECISION_RULE.cost_ratio_max} ${DECISION_RULE.min_per_arm['low-risk']} ${DECISION_RULE.min_per_arm['quality-risk']} ${DECISION_RULE.max_per_arm}`, '0.9 1 30 40 150');
t('DS-2060 AC2 the balanced time test holds from a 90% chance of more than 25% longer, and the rule\'s own bound stays 1.05', `${BALANCED_TIME.probability} ${BALANCED_TIME.slower_ratio} ${DECISION_RULE.time_ratio_max}`, '0.9 1.25 1.05');

// The rest of each entry: trips and ramps.
t('every lever reverts on a post-merge revert', Object.values(REGISTRY).every((l) => l.trips.some((x) => x.id === 'post-merge-revert')), true);
t('every lever with a step of its own reverts on it failing', Object.values(REGISTRY).filter((l) => !['admission-model', 'worker-model', 'text-model', 'triage-model', 'start-text', 'command-chaining', 'meter'].includes(l.name)).every((l) => l.trips.some((x) => x.id === 'own-step-error' && x.step)), true);
t('preflight trips on a skipped preflight failing', lever('preflight').trips.some((x) => x.id === 'skipped-preflight-failure'), true);
t('failure-class trips after 48 hours waiting', lever('failure-class').trips.find((x) => x.id === 'stale-wait')?.hours, 48);
t('low-risk ramp: a factorial at one half', `${lever('memory').ramp.on_share} ${lever('memory').ramp.exclusive}`, '0.5 false');
t('quality-risk ramp: 10, 25, 50, capped at 30%, exclusive', `${lever('codex').ramp.ramp.join(',')} ${lever('codex').ramp.cap} ${lever('codex').ramp.exclusive}`, '0.1,0.25,0.5 0.3 true');
t('quality-risk ramp steps after 15 clean tickets', lever('review-reuse').ramp.step_after, 15);
const dead = lever('codex').trips.find((x) => x.id === 'codex-dead-seats');
t('codex trips on dead seats (exit 124, 75 or 77, DS-1451\'s model mismatch) above 20% of its last 10 calls', JSON.stringify([dead?.exits, dead?.calls, dead?.rate]), '[[124,75,77],10,0.2]');
t('every reason code a DS-646 event or row carries is in the list', ['codex_dead_seats', 'ramp_clean', 'audit_missing', 'audits_pending'].every((c) => c in REASON_CODES), true);
t('every lever holds back 10% for 4 weeks after an adopt', Object.values(REGISTRY).every((l) => l.ramp.holdback === 0.1 && l.ramp.holdback_weeks === 4), true);

// A lever with more than two arms: its values and the baseline among them.
const valued = (v, baseline, o = {}) => ({ ...ENTRIES, memory: { ...ENTRIES.memory, values: v, baseline, ...o } });
const vreg = loadRegistry(valued(['one-at-a-time', 'batched', 'mixed'], 'one-at-a-time'));
t('a lever may declare values and its baseline', `${vreg.memory.values.join(' ')} | ${vreg.memory.baseline} | ${isValued(vreg.memory)}`, 'one-at-a-time batched mixed | one-at-a-time | true');
t('a valued lever\'s values are frozen', Object.isFrozen(vreg.memory.values), true);
t('a lever with no values is on or off, as before', `${isValued(REGISTRY.memory)} ${'values' in REGISTRY.memory} ${'baseline' in REGISTRY.memory}`, 'false false false');
t('a baseline that is not one of the values fails loading', loadError(valued(['a', 'b'], 'c')), 'lever-registry: lever "memory" has baseline "c"; want one of its values (a, b)');
t('a single value fails loading', loadError(valued(['a'], 'a')), 'lever-registry: lever "memory" has "values" that are not two or more distinct arm names');
t('a value named like an on/off arm fails loading', loadError(valued(['on', 'b'], 'b')), 'lever-registry: lever "memory" has value "on"; want a lower-case word other than on, off, adopted, holdback');
t('a value DESK_LEVER_VALUES could not carry fails loading', /has value "a b"/.test(loadError(valued(['a b', 'c'], 'c'))), true);
const wmWith = (values) => ({ ...ENTRIES, 'worker-model': { ...ENTRIES['worker-model'], values } });
t('DS-1038 a worker model lever may name an endpoint model, <provider>/<model>', loadRegistry(wmWith(['config', 'sonnet', 'opencode-go/kimi-k3.1-pro']))['worker-model'].values.at(-1), 'opencode-go/kimi-k3.1-pro');
t('DS-1038 an endpoint model in capitals fails loading', /has value "OpenCode-Go\/kimi"/.test(loadError(wmWith(['config', 'OpenCode-Go/kimi']))), true);
t('DS-1038 a lever that is not a worker model lever may not name one', /has value "opencode-go\/kimi"/.test(loadError(valued(['a', 'opencode-go/kimi'], 'a'))), true);
t('DS-1200 AC7 the registry loads with its first endpoint value, on the worker-model lever only',
  Object.entries(REGISTRY).filter(([, l]) => l.values?.some((v) => v.includes('/'))).map(([n, l]) => `${n} ${l.values.filter((v) => v.includes('/'))}`).join(' | '), 'worker-model opencode-go/kimi-k3.1-pro');

// Question handling: three arms, batched the baseline, on trial.
const qh = lever('question-handling');
t('question handling: its arms, batched the baseline', `${qh.values.join(' ')} | ${qh.baseline} | ${qh.trialled}`, 'batched one-at-a-time mixed | batched | true');
t('question handling: ask dollars per asking ticket, down at least 10%', min('question-handling'), 'ask dollars per asking ticket down 0.1');
t('question handling: weighed only on the tickets that raised an ask', qh.rows, 'tickets that raised an ask');
t('question handling: parked hours guarded, as every lever is', qh.guardrails['parked-hours'] === GUARDRAILS['parked-hours'], true);
t('question handling: interruptions per ticket refused past 1.25 times batched\'s', qh.guardrails.interruptions.margin.max_rate_ratio, 1.25);
t('question handling: a breach of its guardrail has words of its own', REASON_CODES.guardrail_interruptions, 'interruptions per ticket rose past their margin');
t('question handling: its code is the arms module', qh.code.map((c) => c.path).join(' '), 'desk/bin/question-arms.mjs');
t('question handling: needs the ledger on', `${preconditions('question-handling', { ledger: 'off' }).eligible} ${preconditions('question-handling', { ledger: 'on' }).eligible}`, 'false true');
t('question handling: an unreadable levers row leaves it ineligible', preconditions('question-handling', { ledger: null }).eligible, false);
const ownGuard = (g) => ({ ...ENTRIES, memory: { ...ENTRIES.memory, guardrails: g } });
t('a guardrail of a lever\'s own may not reuse a shared key', loadError(ownGuard({ acceptance: { metric: 'x', margin: { max_rate_ratio: 1.1 } } })), 'lever-registry: lever "memory" has guardrail "acceptance", which is a shared one');
t('a guardrail of a lever\'s own needs a margin', loadError(ownGuard({ pings: { metric: 'pings per ticket' } })), 'lever-registry: lever "memory" has guardrail "pings" with no metric or rate-ratio margin');
t('DS-1451 a floor margin loads between 0 and 1', loadError(ownGuard({ pings: { metric: 'pings per ticket', margin: { min_rate_ratio: 0.9 } } })), 'loaded');
t('DS-1451 a floor of 1 or more, or a margin naming both a floor and a ceiling, fails loading',
  [loadError(ownGuard({ pings: { metric: 'p', margin: { min_rate_ratio: 1 } } })), loadError(ownGuard({ pings: { metric: 'p', margin: { min_rate_ratio: 0.8, max_rate_ratio: 1.2 } } }))].every((e) => /has guardrail "pings" with no metric or rate-ratio margin/.test(e)), true);
t('rows that name nothing fail loading', loadError({ ...ENTRIES, memory: { ...ENTRIES.memory, rows: '' } }), 'lever-registry: lever "memory" is missing "rows"');

// DS-1441: the preflight lever's values, the one a levers row pins, and the one held back until it is evaluated.
const pf = REGISTRY.preflight;
t('DS-1441 preflight is a low-risk lever of three values on trial, config the baseline', `${pf.layer} ${isValued(pf)} ${pf.values.join(',')} ${pf.baseline} ${pf.trialled}`, 'low-risk true config,fingerprint,haiku config true');
t('DS-1441 a levers row naming it pins fingerprint, its on arm from when it had two', pf.row_value, 'fingerprint');
t('DS-1441 haiku is held back until the lever has an evaluation', pf.after_evaluation.join(','), 'haiku');
const withPreflight = (more) => ({ ...ENTRIES, preflight: { ...ENTRIES.preflight, ...more } });
t('DS-1441 AC4 an endpoint model named as a preflight value is refused, naming it', loadError(withPreflight({ values: ['config', 'fingerprint', 'opencode-go/kimi-k3.1-pro'] })),
  'lever-registry: lever "preflight" has value "opencode-go/kimi-k3.1-pro", an endpoint model; only the worker-model lever runs on an endpoint, and preflight runs on Claude alone');
t('DS-1441 AC4 so is one held back until an evaluation', /has value "openrouter\/glm-5", an endpoint model/.test(loadError(withPreflight({ values: ['config', 'fingerprint', 'haiku', 'openrouter/glm-5'] }))), true);
t('DS-1441 AC4 a Claude model is a value as before', loadError(withPreflight({ values: ['config', 'fingerprint', 'haiku', 'sonnet'] })), 'loaded');
t('DS-1441 a row_value must be one of its values but the baseline', loadError(withPreflight({ row_value: 'config' })), 'lever-registry: lever "preflight" has row_value "config"; want one of its values but the baseline');
t('DS-1441 after_evaluation names its values but the baseline', loadError(withPreflight({ after_evaluation: ['opus'] })), 'lever-registry: lever "preflight" has "after_evaluation" that is not a list of its values but the baseline');
t('DS-1441 after_evaluation leaves a value to draw before an evaluation', loadError(withPreflight({ after_evaluation: ['fingerprint', 'haiku'] })), 'lever-registry: lever "preflight" has "after_evaluation" naming every value but the baseline, so none could be drawn before an evaluation');
t('DS-1441 after_evaluation is the low-risk block draw\'s alone', loadError(withPreflight({ layer: 'quality-risk' })), 'lever-registry: lever "preflight" has "after_evaluation", which only the low-risk block draw reads');
t('DS-1441 a row naming why a lever was not weighed is no evaluation', evaluatedIn([{ lever: 'preflight', reason_code: 'not_evaluated' }, { lever: 'preflight', reason_code: 'state_unreadable' }, { lever: 'memory', reason_code: 'below_min_sample' }], 'preflight'), false);
t('DS-1441 a row that weighed it is', evaluatedIn([{ lever: 'preflight', reason_code: 'below_min_sample' }], 'preflight'), true);
t('DS-1441 a pin from when preflight had two arms reads on as its on arm and off as its baseline', ['on', 'off', 'fingerprint', 'haiku', 'config'].map((a) => `${armOn(pf, a)}/${armOff(pf, a)}`).join(' '), 'true/false false/true true/false true/false false/true');
const evalDir = scratch('lever-registry-');
t('DS-1441 a repo with no evaluations file has no evaluation', leverEvaluated(evalDir, 'preflight'), false);
writeFileSync(evalsFile(evalDir), `${JSON.stringify({ lever: 'memory', reason_code: 'below_min_sample' })}\nnot json\n${JSON.stringify({ lever: 'preflight', reason_code: 'below_min_sample' })}\n`);
t('DS-1441 one read from the repo\'s lever-evals.jsonl, past a torn line', leverEvaluated(evalDir, 'preflight'), true);
rmSync(evalDir, { recursive: true, force: true });
t('DS-1441 AC5 with no evaluation, haiku is held and the reason names the lever', JSON.stringify(heldValues(pf, false)), JSON.stringify({ values: ['haiku'], why: 'haiku is not drawn until preflight has an evaluation on record in this repo' }));
t('DS-1441 with one, nothing is held', heldValues(pf, true), null);

// A part's fingerprint covers only the lines its markers hold.
const files = (o) => (p) => (Object.hasOwn(o, p) ? Buffer.from(o[p]) : null);
const PART = [{ path: 'a.sh', part: 'p' }];
const marked = (inside, outside = 'echo before') => `${outside}\n# lever-part: p start\n${inside}\n# lever-part: p end\necho after\n`;
const fpOf = (o, code = PART) => codeFingerprint(code, files(o));
t('DS-1065 AC1 only the part is hashed: an edit outside it leaves the fingerprint', fpOf({ 'a.sh': marked('run it') }).fp, fpOf({ 'a.sh': marked('run it', 'echo something else') }).fp);
t('DS-1065 AC1 an edit inside the part changes it', fpOf({ 'a.sh': marked('run it') }).fp === fpOf({ 'a.sh': marked('run it twice') }).fp, false);
t('DS-1065 AC1 the part is the lines between its markers', partOf(marked('one\ntwo'), 'p'), 'one\ntwo');
t('DS-1065 a part marked in two places is both blocks, in order', partOf('# lever-part: p start\na\n# lever-part: p end\nx\n// lever-part: p start\nb\n// lever-part: p end\n', 'p'), 'a\nb');
t('DS-1065 another part\'s markers are not its text', partOf('# lever-part: p start\na\n# lever-part: q start\nb\n# lever-part: q end\n# lever-part: p end\n', 'p'), 'a\nb');
t('DS-1065 an end with no start, or a start never ended, is no part', [partOf('a\n# lever-part: p end\n', 'p'), partOf('# lever-part: p start\na\n', 'p'), partOf('# lever-part: p start\n# lever-part: p start\na\n# lever-part: p end\n', 'p')].join(' '), '  ');
const unmarked = fpOf({ 'a.sh': 'echo before\nrun it\n' });
t('DS-1065 AC2 a part whose markers are missing makes the lever null, never a whole-file hash', `${unmarked.fp} ${unmarked.missing.join(' ')}`, 'null a.sh');
const mixed = fpOf({ 'a.sh': 'no markers\n', 'b.mjs': 'whole\n' }, [...PART, { path: 'b.mjs' }]);
t('DS-1065 AC2 even beside a whole file that reads', `${mixed.fp} ${mixed.missing.join(' ')}`, 'null a.sh');
const asBefore = createHash('sha256').update(`b.mjs\0${6}\0`).update('whole\n').digest('hex').slice(0, 16);
t('DS-1065 a whole file hashes as it always has, so a lever with no part keeps its fingerprint', fpOf({ 'b.mjs': 'whole\n' }, [{ path: 'b.mjs' }]).fp, asBefore);
t('DS-1065 AC3 every declared part has its markers in its file', Object.values(REGISTRY).flatMap((l) => l.code).filter((c) => c.part && partOf(readFileSync(join(ROOT, c.path), 'utf8'), c.part) == null).map((c) => `${c.path} (${c.part})`).join(', '), '');
t('DS-1065 AC3 the parts declared: the preflight block, start text, command chaining, effort, model finder, startModel, wrappers, meter, review reuse and seats', Object.values(REGISTRY).flatMap((l) => l.code).filter((c) => c.part).map((c) => `${c.path}:${c.part}`).sort().join(' '),
  ['desk/bin/spawn-worker.sh:preflight block', 'desk/bin/spawn-worker.sh:start text', 'desk/bin/spawn-worker.sh:command chaining', 'desk/bin/worker-settings.mjs:wrappers', 'hooks/desk-worker-hints.py:wrappers', 'desk/bin/worker-settings.mjs:meter', 'hooks/desk-worker-hints.py:meter', 'desk/bin/undraft.mjs:review reuse', 'desk/bin/review-threads.mjs:review reuse', 'desk/bin/desk-env.mjs:effort', 'desk/bin/desk-env-cli.mjs:effort', 'desk/bin/desk-env.mjs:model finder', 'desk/bin/desk-env-cli.mjs:model finder', 'desk/bin/pass.mjs:startModel', 'desk/bin/pass.mjs:textModel','desk/bin/desk-env-cli.mjs:seats'].sort().join(' '));
const inTree = (p) => join(ROOT, p);
t('DS-1065 AC3 every lever has a fingerprint of the code in this tree', Object.entries(leverFingerprints(REGISTRY, inTree).fp).filter(([, v]) => !v).map(([k]) => k).join(' '), '');
// The recount's map from git history starts git, so it is tested in the L2 test_lever_fp_history.mjs.

// DS-1454: a lever may declare the factorial layer, a band scope and a fixed share (at most one half).
const withEntry = (name, extra) => ({ ...ENTRIES, [name]: { ...ENTRIES[name], ...extra } });
const fac = loadRegistry(withEntry('memory', { layer: 'factorial' })).memory;
t('DS-1454 AC4 a lever declaring the factorial layer loads with its own cap and on share', `${fac.layer} ${fac.ramp.cap} ${fac.ramp.on_share} ${fac.ramp.exclusive}`, 'factorial 0.3 0.5 false');
t('DS-1454 AC4 the factorial layer has its own minimum per arm', DECISION_RULE.min_per_arm.factorial, 40);
const scoped = loadRegistry(withEntry('review-reuse', { bands: ['XS', 'S'], share: 0.25 }))['review-reuse'];
t('DS-1454 AC5 a band-scoped lever keeps its bands and share', `${scoped.bands.join(',')} ${scoped.share}`, 'XS,S 0.25');
t('DS-1454 AC5 unsized is a band', loadError(withEntry('review-reuse', { bands: ['unsized'] })), 'loaded');
t('DS-1454 AC6 a share above one half is refused, naming the lever', loadError(withEntry('codex', { share: 0.6 })), 'lever-registry: lever "codex" has share 0.6, above 0.5: its off arm would be the smaller');
t('DS-1454 AC6 one half itself loads', loadError(withEntry('codex', { share: 0.5 })), 'loaded');
t('DS-1454 a share of nothing is refused', loadError(withEntry('codex', { share: 0 })), 'lever-registry: lever "codex" has share "0"; want a share above 0 and at most 0.5');
t('DS-1454 a band desk does not size is refused, naming the lever', loadError(withEntry('codex', { bands: ['XXL'] })), 'lever-registry: lever "codex" has "bands" that are not distinct bands from XS, S, M, L, XL, unsized');
t('DS-1454 a low-risk lever takes no band scope or share', loadError(withEntry('memory', { share: 0.25 })), 'lever-registry: lever "memory" is low-risk and declares a band scope or share; only a quality-risk or factorial lever takes one');
t('DS-1454 no shipped lever but effort (DS-1633) and worker-model (DS-1635) declares a band scope, a share or the factorial layer', Object.entries(REGISTRY).filter(([, l]) => l.bands || l.share != null || l.layer === 'factorial').map(([n]) => n).join(' '), 'effort worker-model');
t('DS-1633 same_model is refused on an on/off lever, naming it', loadError(withEntry('memory', { same_model: true })), 'lever-registry: lever "memory" has same_model "true"; want true on a valued lever that is no model lever, or no same_model key');
t('DS-1633 and on a model lever', /lever "worker-model" has same_model/.test(loadError(withEntry('worker-model', { same_model: true }))), true);
t('DS-1635 worker-model declares a band scope but no share and is not factorial', `${REGISTRY['worker-model'].share ?? 'none'} ${REGISTRY['worker-model'].layer}`, 'none quality-risk');

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
