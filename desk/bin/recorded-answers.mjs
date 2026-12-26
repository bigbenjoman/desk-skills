// The person's answers to parks, kept so the same question is not put to them twice while nothing has
// changed. Each answer is keyed on its ticket, cause class and subject (pass/reconcile.mjs waitSubject)
// and carries the evidence hash of the park it answered: its question's words, and its park inputs
// where the worker gave any. A park arriving later asking the same question (decider.mjs samePark) on
// the same key and evidence is answered with it by the pass (answer.mjs --apply), once per evidence;
// one whose evidence changed shows the earlier answer instead.
//
// Only the person's own answer is recorded: a decider take, a default and an applied answer never are.
// None applies to a park naming a capability only the person exercises (an ac-change included), one the
// ask gate puts to them, one in a never-default category (an ask category, a product call, accepting a
// review gap), or one awaiting approval of a write or asking for a refused step.
//
// Config §3b "Apply recorded answers" (apply-recorded-answers: off, shadow, on; unset is off).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { heldFile } from './build-memo.mjs';
import { waitSubject } from './pass/reconcile.mjs';
import { inputsHash, questionKey } from './not-now.mjs';
import { ASK_CATEGORIES, TAKE_CATEGORIES, askCategoryIn, parseDecision } from './decisions.mjs';
import { asksApproval, refusedStep, workerRefusedStep } from './batch-state.mjs';
import { AC_CHANGE, NO_CAPABILITY } from './ask-gate.mjs';
import { neverDefault } from './ask-defaults.mjs';
import { neverDefaults } from './question-arms.mjs';
import { samePark } from './decider.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

export const MODE_ROW = 'apply-recorded-answers';
const MODES = ['off', 'shadow', 'on'];
export const applyMode = (raw) => { const v = String(raw ?? '').trim().toLowerCase(); return MODES.includes(v) ? v : 'off'; };

export const recordedPath = (state) => join(state, 'recorded-answers.json');
const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const day = (at) => String(at ?? '').slice(0, 10);

// A park's key: {id, subject}, the subject being its ticket, cause class and subject.
export function answerKey(ticket, question) {
  const subject = waitSubject(ticket, question);
  return { id: sha(subject), subject };
}
// What a park's answer rests on: the words of its question, and its inputs where the worker gave any.
export function evidenceOf(park) {
  const inputs = park?.inputs && typeof park.inputs === 'object' ? park.inputs : null;
  const words = `question:${questionKey(park?.question ?? '')}`;
  return inputs && Object.keys(inputs).length ? `inputs:${inputsHash(inputs)}|${words}` : words;
}

// Why a recorded answer `answer` never applies to `park`, or null where it may.
export function neverApplies(park, answer = '') {
  const q = String(park?.question ?? '');
  const cap = park?.capability;
  if (cap === AC_CHANGE) return 'it proposes changing the ticket\'s acceptance criteria';
  if (cap && cap !== NO_CAPABILITY) return `it names the capability ${cap}, which only a person exercises`;
  if (park?.gate?.asked) return `the ask gate asks it afresh${park.gate.why ? ` (${park.gate.why})` : ''}`;
  const cat = ASK_CATEGORIES.includes(park?.recommends?.category) ? park.recommends.category : askCategoryIn(`${q} ${answer}`);
  if (cat) return `it is in the ${cat} ask category, which is never answered by default`;
  const d = parseDecision(JSON.stringify(park?.recommends ?? null));
  if (d.ok && neverDefaults(d.decision)) return `its ${d.decision.category} call is one desk never takes for you`;
  const never = neverDefault(q, answer);
  if (never) return never;
  if (park?.approve || asksApproval(q)) return 'it awaits approval of an exact write';
  if (refusedStep(q)) return 'it asks for a step the config refuses workers';
  // A step its worker says it cannot run: a yes to it makes the ticket a session item (answer.mjs
  // park.session_step), which only the person's own answer to this park may do.
  const step = workerRefusedStep(q);
  if (step) return `it asks for a step its worker cannot run (${step})`;
  return null;
}

export function readRecorded(state) {
  try { const f = JSON.parse(readFileSync(recordedPath(state), 'utf8')); return f && typeof f.answers === 'object' ? f : { answers: {} }; } catch { return { answers: {} }; }
}
// fn(file) under the file's lock, written back when it returns true: answer.mjs and the pass both write it.
function update(state, fn) {
  mkdirSync(state, { recursive: true });
  return withDirLock(`${recordedPath(state)}.lock`, () => {
    const f = readRecorded(state);
    const changed = fn(f);
    if (changed) writeJsonAtomic(recordedPath(state), f);
    return changed;
  });
}

// Records the person's answer `text` to `park` of `ticket`, replacing any earlier one on its key.
// Refused (false) for anyone but the person, and for a park with no question.
export function recordAnswer(state, { ticket, park, text, by, at = new Date().toISOString() }) {
  if (by !== 'person' || !String(park?.question ?? '').trim() || !String(text ?? '').trim()) return false;
  const { id, subject } = answerKey(ticket, park.question);
  return update(state, (f) => {
    f.answers[id] = { ticket, subject, question: park.question, evidence: evidenceOf(park), answer: String(text).trim(), at, applied: [] };
    return true;
  });
}

// What a recorded answer does for parked ticket `t`: null where none is recorded on its key for the
// same question, else {id, entry, evidence, verdict, why}, verdict one of apply, changed (its evidence
// moved), blocked (neverApplies) or spent (applied once already on this evidence, so the park is the
// person's).
export function matchRecorded(state, t) {
  const park = t?.park;
  if (!park?.question) return null;
  const { id } = answerKey(t.key, park.question);
  const entry = readRecorded(state).answers[id];
  if (!entry || !samePark(entry.question, park.question, t.key)) return null;
  const evidence = evidenceOf(park);
  const never = neverApplies(park, entry.answer);
  const verdict = never ? 'blocked' : entry.evidence !== evidence ? 'changed' : (entry.applied ?? []).some((a) => a.evidence === evidence) ? 'spent' : 'apply';
  const why = { blocked: never, changed: 'its evidence has changed since', spent: 'it was applied once already on this evidence, and the ticket parked on it again', apply: null }[verdict];
  return { id, entry, evidence, verdict, why };
}

export function markApplied(state, id, evidence, at = new Date().toISOString()) {
  return update(state, (f) => {
    if (!f.answers[id]) return false;
    f.answers[id].applied = [...(f.answers[id].applied ?? []), { evidence, at }];
    return true;
  });
}

// At shadow, each answer that would apply is said once per evidence: true the first time.
export function shadowOnce(state, id, evidence, at = new Date().toISOString()) {
  return update(state, (f) => {
    const e = f.answers[id];
    if (!e || (e.shadowed ?? []).some((s) => s.evidence === evidence)) return false;
    e.shadowed = [...(e.shadowed ?? []), { evidence, at }];
    return true;
  });
}

// The category an applied answer is logged under: the park's recommended call's, else engineering.
export const appliedCategory = (park) => (TAKE_CATEGORIES.includes(park?.recommends?.category) ? park.recommends.category : 'engineering');

// The line needs-you adds to a park the pass did not answer with an earlier answer, or null.
export function earlierAnswerLine(state, t) {
  const p = recordedPath(state);
  if (!heldFile(['exists', p], () => existsSync(p))) return null;
  const m = matchRecorded(state, t);
  if (!m || m.verdict === 'apply') return null;
  return `You answered this on ${day(m.entry.at)}: "${m.entry.answer}". Not applied: ${m.why}.`;
}
