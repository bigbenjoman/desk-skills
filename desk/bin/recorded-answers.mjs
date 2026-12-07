// The person's answers to parks, kept so the same question is not put to them twice while nothing has
// changed. Each answer is keyed on its ticket, cause class and subject (pass/reconcile.mjs waitSubject)
// and carries the evidence hash of the park it answered: its park inputs, else its question's words.
// A park arriving later with the same key and the same evidence is answered with it by the pass
// (answer.mjs --apply), once per evidence; one whose evidence changed shows the earlier answer instead.
//
// Only the person's own answer is recorded: a decider take, a default and an applied answer never are.
// None applies to a park in an ask category (decisions.mjs ASK_CATEGORIES), one awaiting approval of a
// write or asking for a refused step, or one flagged as changing the ticket's acceptance criteria.
//
// Config §3b "Apply recorded answers" (apply-recorded-answers: off, shadow, on; unset is off).
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { waitSubject } from './pass/reconcile.mjs';
import { inputsHash, questionKey } from './not-now.mjs';
import { ASK_CATEGORIES, TAKE_CATEGORIES, askCategoryIn } from './decisions.mjs';
import { asksApproval, refusedStep } from './batch-state.mjs';

export const MODE_ROW = 'apply-recorded-answers';
export const AC_CHANGE = 'ac-change';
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
// What a park's answer rests on: its inputs where the worker gave any, else the words of its question.
export function evidenceOf(park) {
  const inputs = park?.inputs && typeof park.inputs === 'object' ? park.inputs : null;
  return inputs && Object.keys(inputs).length ? `inputs:${inputsHash(inputs)}` : `question:${questionKey(park?.question ?? '')}`;
}

// Why a recorded answer never applies to `park`, or null where one may.
export function neverApplies(park) {
  const q = String(park?.question ?? '');
  if (park?.cause_class === AC_CHANGE) return 'it proposes changing the ticket\'s acceptance criteria';
  const cat = ASK_CATEGORIES.includes(park?.recommends?.category) ? park.recommends.category : askCategoryIn(q);
  if (cat) return `it is in the ${cat} ask category, which is never answered by default`;
  if (asksApproval(q)) return 'it awaits approval of an exact write';
  if (refusedStep(q)) return 'it asks for a step the config refuses workers';
  return null;
}

export function readRecorded(state) {
  try { const f = JSON.parse(readFileSync(recordedPath(state), 'utf8')); return f && typeof f.answers === 'object' ? f : { answers: {} }; } catch { return { answers: {} }; }
}
function writeRecorded(state, f) {
  mkdirSync(state, { recursive: true });
  const path = recordedPath(state);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(f, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

// Records the person's answer `text` to `park` of `ticket`, replacing any earlier one on its key.
// Refused (false) for anyone but the person, and for a park with no question.
export function recordAnswer(state, { ticket, park, text, by, at = new Date().toISOString() }) {
  if (by !== 'person' || !String(park?.question ?? '').trim() || !String(text ?? '').trim()) return false;
  const { id, subject } = answerKey(ticket, park.question);
  const f = readRecorded(state);
  f.answers[id] = { ticket, subject, question: park.question, evidence: evidenceOf(park), answer: String(text).trim(), at, applied: [] };
  writeRecorded(state, f);
  return true;
}

// What a recorded answer does for parked ticket `t`: null where none is recorded on its key, else
// {id, entry, evidence, verdict, why}, verdict one of apply, changed (its evidence moved), blocked
// (neverApplies) or spent (applied once already on this evidence, so the park is the person's).
export function matchRecorded(state, t) {
  const park = t?.park;
  if (!park?.question) return null;
  const { id } = answerKey(t.key, park.question);
  const entry = readRecorded(state).answers[id];
  if (!entry) return null;
  const evidence = evidenceOf(park);
  const never = neverApplies(park);
  const verdict = never ? 'blocked' : entry.evidence !== evidence ? 'changed' : (entry.applied ?? []).some((a) => a.evidence === evidence) ? 'spent' : 'apply';
  const why = { blocked: never, changed: 'its evidence has changed since', spent: 'it was applied once already on this evidence, and the ticket parked on it again', apply: null }[verdict];
  return { id, entry, evidence, verdict, why };
}

export function markApplied(state, id, evidence, at = new Date().toISOString()) {
  const f = readRecorded(state);
  if (!f.answers[id]) return false;
  f.answers[id].applied = [...(f.answers[id].applied ?? []), { evidence, at }];
  writeRecorded(state, f);
  return true;
}

// At shadow, each answer that would apply is said once per evidence: true the first time.
export function shadowOnce(state, id, evidence, at = new Date().toISOString()) {
  const f = readRecorded(state);
  const e = f.answers[id];
  if (!e || (e.shadowed ?? []).some((s) => s.evidence === evidence)) return false;
  e.shadowed = [...(e.shadowed ?? []), { evidence, at }];
  writeRecorded(state, f);
  return true;
}

// The category an applied answer is logged under: the park's recommended call's, else engineering.
export const appliedCategory = (park) => (TAKE_CATEGORIES.includes(park?.recommends?.category) ? park.recommends.category : 'engineering');

// The line needs-you adds to a park the pass did not answer with an earlier answer, or null.
export function earlierAnswerLine(state, t) {
  if (!existsSync(recordedPath(state))) return null;
  const m = matchRecorded(state, t);
  if (!m || m.verdict === 'apply') return null;
  return `You answered this on ${day(m.entry.at)}: "${m.entry.answer}". Not applied: ${m.why}.`;
}
