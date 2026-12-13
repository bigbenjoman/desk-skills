// Which model each worker start ran on, against the one the worker-model lever's arm gave it. The proof
// is only ever the model the session's own init event names (phase0-report.mjs logFacts): a start whose
// log names none is unproven, whatever it was asked to run on.
//
//   startModels   what a ticket's start records say of it (phase0-report.mjs startRecords)
//   armProof      each arm's starts counted over the rows an evaluation weighs (levers-evaluate.mjs)
import { ALIAS, MODEL_BASELINE } from './config-schema.mjs';
import { REGISTRY } from './lever-registry.mjs';

export const WORKER_LEVER = 'worker-model';
// The share of an arm's starts that must be proven on its model for the arm to be judged.
export const MIN_PROVEN = 0.9;

export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,79}$/;
// The model a worker log's init event `d` names, or null where it names none.
export const initModel = (d) => (typeof d?.model === 'string' && MODEL_ID.test(d.model) ? d.model : null);

const triedModels = (registry) => (registry[WORKER_LEVER]?.values ?? []).filter((v) => v !== MODEL_BASELINE);

// Whether the model a session named, `launched`, is the one asked for, `want`: an alias (`sonnet`) is any
// model of that family, a full name is itself or its dated release, and an endpoint model
// (`<provider>/<model>`) is the model after the slash, which is all its session is told.
export function isModel(want, launched) {
  const bare = (m) => String(m).toLowerCase().split('/').pop().replace(/\[.*\]$/, '');
  const [w, l] = [bare(want), bare(launched)];
  return l === w || (ALIAS.test(w) ? l.split(/[-.]/).includes(w) : l.startsWith(`${w}-`) && /^\d{8}$/.test(l.slice(w.length + 1)));
}

// The step that chose a start's model in place of the worker-model arm, from its record, or null:
// `escalation` for a Fable try (a rebuild or clean one starts on the ticket's own model), or
// `stage7-text-model` for a Stage 7 start on §3b's text model or the text-model lever's. A Stage 7 record
// with no `text_step` does not say what chose its model, so it is read as the text model's.
export function modelStep(rec, stage = rec?.stage) {
  if (rec?.escalate === 'fable') return 'escalation';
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
