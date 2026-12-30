// Which model each worker start ran on, against the one the worker-model lever's arm gave it. The proof
// is only ever the model the session's own init event names (phase0-report.mjs logFacts): a start whose
// log names none is unproven, whatever it was asked to run on.
//
//   startModels   what a ticket's start records say of it (phase0-report.mjs startRecords)
//   armProof      each arm's starts counted over the rows an evaluation weighs (levers-evaluate.mjs)
//   effortProof   the effort lever's arms' worker starts, each launched on its arm or not (below)
//   legacyIdentity which model and route of a Models snapshot a recorded name is (models-store.mjs)
//   modelSelection whether a start's model is fixed by the worker policy (host-eligibility.mjs)
//   launchIdentity whether a session proved the model a pilot approved (model-router-pilot.mjs)
import { claudeModel } from './claude-policy.mjs';
import { ALIAS, MODEL_BASELINE } from './config-schema.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { REGISTRY } from './lever-registry.mjs';
import { PROVIDER_OF } from './logins.mjs';
import { isFable } from './models-common.mjs';
import { isFixedEndpointModel, isFixedNativeModel } from './worker-policy.mjs';

export const WORKER_LEVER = 'worker-model';
// The share of an arm's starts that must be proven on its model for the arm to be judged.
export const MIN_PROVEN = 0.9;

export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,79}$/;
// The model a worker log's init event `d` names, or null where it names none.
export const initModel = (d) => (typeof d?.model === 'string' && MODEL_ID.test(d.model) ? d.model : null);

// `fixed` where the worker policy pins the model `cli` launches on (a Claude model it names, `default` being
// its Opus; a fixed native Codex model; a fixed OpenCode Go or Token Pass model on Claude's CLI), `mutable` where
// the CLI or its config could choose another. A Fable model is never fixed.
export function modelSelection(cli, model) {
  const m = model ?? 'default';
  const fixed = cli === 'codex' ? isFixedNativeModel(m) : !!claudeModel(m) || isFixedEndpointModel(m);
  return fixed ? 'fixed' : 'mutable';
}

const triedModels = (registry) => (registry[WORKER_LEVER]?.values ?? []).filter((v) => v !== MODEL_BASELINE);

// Whether the model a session named, `launched`, is the one asked for, `want`: an alias (`sonnet`) is any
// model of that family, a full name is itself or its dated release, and an endpoint model
// (`<provider>/<model>`) is the model after its first slash, slashes and all, which is all its session is
// told; a launched name that still carries the provider is read the same way.
export function isModel(want, launched) {
  const bare = (m) => String(m).toLowerCase().replace(/\[.*\]$/, '');
  const w = bare(splitModel(String(want)).model);
  return [String(launched), splitModel(String(launched)).model].map(bare)
    .some((l) => l === w || (ALIAS.test(w) ? l.split(/[-.]/).includes(w) : l.startsWith(`${w}-`) && /^\d{8}$/.test(l.slice(w.length + 1))));
}

// Whether `want` names one release, not an alias, of a model the worker policy fixes for `cli`. Claude's CLI is asked
// for a family and picks the release, so only the session's own report (launchIdentity) proves which one ran.
export const namesRelease = (cli, want) => !ALIAS.test(splitModel(String(want)).model) && modelSelection(cli, want) === 'fixed';

// Whether a session of the CLI `cli` proved the one model it was approved to run on: 'unproven' where it named
// none, 'matched', or 'mismatch' where it named another, a Fable, or no readable name, or where `want` names no
// one release.
export function launchIdentity(cli, want, launched) {
  if (launched == null) return 'unproven';
  return namesRelease(cli, want) && MODEL_ID.test(launched) && !isFable(launched) && isModel(want, launched) ? 'matched' : 'mismatch';
}

// Which model and route of a Models snapshot (models-store.mjs) a start recorded as `{ model, runner, effort,
// at }` ran on, by exact name only: a release, a route's whole path, or an alias in force at `at`. A name
// two models answer to, or a start two routes fit, stays unresolved with its candidates: nothing is guessed
// from a family name, and an effort the record lacks is never assumed.
//   -> { status: 'resolved' | 'model_only' | 'unresolved', model_id, route_id, reason, candidates }
export function legacyIdentity({ model, runner, effort, at }, { models = [], aliases = [], routes = [] }) {
  const none = (reason, candidates = []) => ({ status: 'unresolved', model_id: null, route_id: null, reason, candidates });
  if (typeof model !== 'string' || !model || model === MODEL_BASELINE) return none('not_recorded');
  const when = Date.parse(at ?? '');
  const inForce = (a) => Date.parse(a.from) <= when && (a.to == null || when < Date.parse(a.to));
  const ids = [...new Set([
    ...models.filter((m) => m.release === model).map((m) => m.id),
    ...routes.filter((r) => r.path === model).map((r) => r.model_id),
    ...aliases.filter((a) => a.name === model && inForce(a)).map((a) => a.model_id),
  ])].sort();
  if (ids.length !== 1) return none(ids.length ? 'ambiguous_name' : 'unknown_name', ids);
  const only = (reason, candidates = []) => ({ status: 'model_only', model_id: ids[0], route_id: null, reason, candidates });
  // A name that is a route's whole path is that path's routes alone, never another path of the same model.
  const named = routes.filter((r) => r.path === model);
  const on = (named.length ? named : routes).filter((r) => r.model_id === ids[0] && r.provider === (PROVIDER_OF[runner] ?? runner));
  if (!on.length) return only('unknown_route');
  if (!effort) return only('effort_not_recorded', on.map((r) => r.id).sort());
  const fit = on.filter((r) => r.effort === effort).map((r) => r.id).sort();
  if (fit.length !== 1) return only(fit.length ? 'ambiguous_route' : 'unknown_route', fit);
  return { status: 'resolved', model_id: ids[0], route_id: fit[0], reason: null, candidates: [] };
}

// The step that chose a start's model in place of the worker-model arm, from its record, or null:
// `escalation` for a Fable try (a rebuild or clean one starts on the ticket's own model), `router-trial` for a
// start the router trial or live routing made (pass/router-live-run.mjs), or `stage7-text-model` for a Stage 7 start on §3b's text model or the text-model lever's. A Stage 7 record
// with no `text_step` does not say what chose its model, so it is read as the text model's.
export function modelStep(rec, stage = rec?.stage) {
  if (rec?.escalate === 'fable') return 'escalation';
  if (rec?.router_trial) return 'router-trial';
  return rec?.text_step || (/^7\b/.test(String(stage ?? '')) && rec?.text_step == null) ? 'stage7-text-model' : null;
}

// For each of a ticket's starts ({ sid, record, launched }, in order), beside its record's own fields:
//   launched_model     the model its session named, absent where it named none
//   assigned_model     the model the ticket's worker-model arm gave it: the drawn one, or on the baseline the
//                      row's, `default` where §3b Worker models is
//   other_model_step   in its place, the step that chose the model instead of the arm (modelStep), its
//                      resumes included
//   worker_fallback    true on a start the drawn model could not run, which ran on the row's model instead.
//                      One on the repo's own Codex or OpenCode Go subscription is none: it ran on neither
// `pin` is the ticket's; one with no worker-model arm leaves launched_model alone.
export function startModels(starts, pin, registry = REGISTRY) {
  const arm = pin?.arms?.[WORKER_LEVER];
  const tried = triedModels(registry);
  const value = arm === 'adopted' ? pin.values?.[WORKER_LEVER] ?? null : tried.includes(arm) ? arm : MODEL_BASELINE;
  const drawn = value !== MODEL_BASELINE;
  // A resume carries on its session's model, so the session's first record names the step.
  const firstOf = new Map();
  for (const s of starts) if (s.record && !firstOf.has(s.sid)) firstOf.set(s.sid, s.record);
  return starts.map(({ sid, record, launched }) => {
    const out = launched ? { launched_model: launched } : {};
    if (arm == null) return out;
    const step = modelStep(firstOf.get(sid));
    if (step) return { ...out, other_model_step: step };
    const assigned = drawn ? value : record?.model_fallback ?? record?.model ?? null;
    const fell = drawn && record?.model_fallback === value && record.runner !== 'codex' && !record.endpoint;
    return { ...out, ...(assigned ? { assigned_model: assigned } : {}), ...(fell ? { worker_fallback: true } : {}) };
  });
}

// Whether start record `s` of a ticket on `arm` is proven on the arm's model. The baseline's `default` names
// no model, so there any but one the lever tries is it.
function proven(s, arm, tried) {
  const want = s.assigned_model ?? (tried.includes(arm) ? arm : 'default');
  return want === 'default' ? !tried.some((m) => isModel(m, s.launched_model)) : isModel(want, s.launched_model);
}

// Each of `arms`' starts over per-ticket `rows`, one with none there too. Rows pooled across repos may
// hold another repo's arm, which is not counted, nor is a start another step chose the model of.
//   -> { <arm>: { starts, proven, fallbacks, unproven, other } }, `other` those proven on another model
export function armProof(rows, arms, registry = REGISTRY) {
  const tried = triedModels(registry);
  const out = Object.fromEntries(arms.map((a) => [a, { starts: 0, proven: 0, fallbacks: 0, unproven: 0, other: 0 }]));
  for (const r of rows) {
    const arm = r.pin?.arms?.[WORKER_LEVER];
    const n = arms.includes(arm) ? out[arm] : null;
    if (!n) continue;
    for (const s of r.start_records ?? []) {
      if (s.other_model_step) continue;
      n.starts += 1;
      n[s.worker_fallback ? 'fallbacks' : !s.launched_model ? 'unproven' : proven(s, arm, tried) ? 'proven' : 'other'] += 1;
    }
  }
  return out;
}

// The arms of `proof` too few of whose starts are proven to judge, in words, or null with none. The share is
// rounded down, so one just under the bar never reads as at it.
export function shortArms(proof) {
  const short = Object.entries(proof).filter(([, n]) => n.starts && n.proven / n.starts < MIN_PROVEN);
  if (!short.length) return null;
  const words = short.map(([arm, n]) => `${arm} ${Math.floor((100 * n.proven) / n.starts)}% (${n.proven} of ${n.starts})`);
  return `starts proven on their arm's model are under ${MIN_PROVEN * 100}%: ${words.join(', ')}`;
}

// `proof` as the evaluation prints it.
export const proofWords = (proof) => Object.entries(proof).map(([arm, n]) => `${arm} ${n.starts} drawn, ${n.proven} proven, ${n.fallbacks} fell back, ${n.unproven} unproven${n.other ? `, ${n.other} on another model` : ''}`).join('; ');

// ---- the effort lever's launches ---------------------------------------------------------------------------
// Each arm of the effort lever launches its worker starts at its own effort on the model the other arm's
// start would have used. A start launched off its arm stays in that arm, its cost with it, and is counted
// as a mismatch: at another effort than the arm's (or, from a rollback on, the rollback's), with no spawn
// record to say, or on another model (one that fell back, a ticket carrying a worker-model value but its
// baseline, or a session naming another model than it was launched with). With more than MAX_MISMATCH of
// an arm's starts mismatched, the lever holds, naming the arm and its share.
export const EFFORT_LEVER = 'effort';
export const MAX_MISMATCH = 0.1;
// Whether a ticket with the pin set `set` and lever values `values` carries a worker-model value but its
// baseline: the draw gives such a ticket no arm of a same_model lever (levers-auto.mjs sameModel), and its
// starts count here as on another model.
export function workerModelMoved(set, values, registry = REGISTRY) {
  const wm = registry[WORKER_LEVER];
  const v = values?.[WORKER_LEVER];
  return !!wm && v != null && v !== wm.baseline && (set ?? []).includes(WORKER_LEVER);
}
const movedModel = (pin, registry) => workerModelMoved(pin?.set, pin?.values, registry);
// Why worker start `s` of a ticket with pin `pin` launched off the effort `want`: 'unrecorded', 'effort' or
// 'model', or null where it launched on it.
function launchedOff(s, want, pin, registry) {
  if (s.stage == null || s.effort == null) return 'unrecorded';
  if (s.effort !== want) return 'effort';
  if (s.model_fallback || movedModel(pin, registry)) return 'model';
  return s.launched_model && s.model && s.model !== 'default' && !isModel(s.model, s.launched_model) ? 'model' : null;
}
// Each of `arms`' worker starts (the lever's `mechanism.starts`, a Fable escalation's and the router's (its
// trial's and live routing's) left out, as each sets its own model and effort) over per-ticket `rows`, one with none there too. A start with
// no spawn record counts, as nothing says it was not a worker start.
//   -> { <arm>: { starts, matched, mismatched, unrecorded, effort, model } }
export function effortProof(rows, arms, registry = REGISTRY) {
  const starts = registry[EFFORT_LEVER]?.mechanism?.starts ?? [];
  const out = Object.fromEntries(arms.map((a) => [a, { starts: 0, matched: 0, mismatched: 0, unrecorded: 0, effort: 0, model: 0 }]));
  for (const r of rows) {
    const arm = r.pin?.arms?.[EFFORT_LEVER];
    const n = arms.includes(arm) ? out[arm] : null;
    if (!n) continue;
    const back = r.pin?.rollbacks?.[EFFORT_LEVER];
    for (const s of r.start_records ?? []) {
      if (s.stage != null && (!starts.includes(String(s.stage)) || s.escalate === 'fable' || s.router_trial)) continue;
      const want = back && Date.parse(s.at ?? '') >= Date.parse(back.at ?? '') ? back.to : arm;
      const off = launchedOff(s, want, r.pin, registry);
      n.starts += 1;
      if (!off) { n.matched += 1; continue; }
      n.mismatched += 1;
      n[off] += 1;
    }
  }
  return out;
}
// The arms of `proof` with more than MAX_MISMATCH of their starts mismatched, in words, or null with none.
// The share is rounded up, so one just over the bar never reads as at it.
export function mismatchedArms(proof) {
  const over = Object.entries(proof).filter(([, n]) => n.starts && n.mismatched / n.starts > MAX_MISMATCH);
  if (!over.length) return null;
  return `starts launched off their arm's effort or model are over ${MAX_MISMATCH * 100}%: ${over.map(([arm, n]) => `${arm} ${Math.ceil((100 * n.mismatched) / n.starts)}% (${n.mismatched} of ${n.starts})`).join(', ')}`;
}
// `proof` as the decision line names it: each arm's mismatches over its starts, and why.
export const mismatchWords = (proof) => Object.entries(proof).map(([arm, n]) => `${arm} ${n.mismatched} of ${n.starts}`
  + `${n.mismatched ? ` (${['effort', 'model', 'unrecorded'].filter((k) => n[k]).map((k) => `${n[k]} ${k === 'unrecorded' ? 'with no record' : `on another ${k}`}`).join(', ')})` : ''}`).join(', ');
