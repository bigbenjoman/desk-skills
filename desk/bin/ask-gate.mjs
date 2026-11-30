#!/usr/bin/env node
// The ask gate: whether a worker's park is the person's to answer, read from what the parked step can
// do (the capability it names and what it would spend) rather than from words in its question. A
// worker states them on the lines after its park:
//
//   AUTOPILOT_PARK_CAPABILITY: <one of CAPABILITIES, or none>
//   AUTOPILOT_PARK_USD: <what the parked call would spend, in USD>
//   AUTOPILOT_PARK_GATE: ben | desk        (the worker's own reading, logged beside the gate's)
//
// and AUTOPILOT_PARK_RECOMMENDS (recoveries.mjs) is the recommended call. §3b "Ask gate" sets what is
// done with the result: `off` reads nothing; at `shadow`, and for now at `on`, the pass logs one line
// per park to ask-gate.jsonl in the state directory, beside the text classification the park is
// routed by, and routes it as before.
import { readFileSync } from 'node:fs';
import { askCategoryIn, ASK_CATEGORIES } from './decisions.mjs';
import { personOnlyStep } from './batch-state.mjs';
import { localDay } from './desk-env.mjs';

// The capabilities only the person exercises: the ask categories, and the steps only the user can take
// (desk-ticket-routing.md "Steps only the user can take"). A closed list: anything else is unreadable.
export const USER_STEPS = ['production-migration', 'deploy', 'third-party-registration', 'sign-off', 'user-credential'];
export const CAPABILITIES = Object.freeze([...ASK_CATEGORIES, ...USER_STEPS]);
export const NO_CAPABILITY = 'none';
export const CLAIMS = ['ben', 'desk'];

export const BEN = 'ben';
export const NOT_BEN = 'not-ben';

// §3b "Ask gate": off, shadow or on; unset or anything else is shadow.
const MODES = ['off', 'shadow', 'on'];
export function askGateMode(raw) {
  const v = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase();
  return MODES.includes(v) ? v : 'shadow';
}
// The §3b test-spend rows: "Test call limit (USD)" (unset is 0.10) and "Test spend monthly budget
// (USD)" (unset is 0). A value that is not a number is null, which gateOf reads as no allowance.
export const LIMIT_DEFAULTS = Object.freeze({ 'test-call-limit': 0.1, 'test-spend-month': 0 });
export function usdRow(raw, dflt) {
  const v = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim();
  if (!v || /^todo\b/i.test(v)) return dflt;
  return /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
}

// The park's structured fields from its marker values (each the raw text, or null where the worker
// printed none): { fields: { capability, usd, claim, recommended }, unreadable: [why] }. A field that
// does not read is left out and named in unreadable, so it counts as absent.
export function parkFields({ capability = null, usd = null, gate = null, recommended = null } = {}) {
  const fields = {};
  const unreadable = [];
  if (capability != null) {
    const c = String(capability).trim().toLowerCase();
    if (c === NO_CAPABILITY || CAPABILITIES.includes(c)) fields.capability = c;
    else unreadable.push(`capability "${String(capability).trim()}" is not one of ${CAPABILITIES.join(', ')} or ${NO_CAPABILITY}`);
  }
  if (usd != null) {
    const s = String(usd).trim().replace(/^\$\s*/, '');
    if (/^\d+(\.\d+)?$/.test(s)) fields.usd = Number(s);
    else unreadable.push(`usd "${String(usd).trim()}" is not a number of USD`);
  }
  if (gate != null) {
    const g = String(gate).trim().toLowerCase();
    if (CLAIMS.includes(g)) fields.claim = g;
    else unreadable.push(`gate "${String(gate).trim()}" is not ${CLAIMS.join(' or ')}`);
  }
  if (recommended) fields.recommended = recommended;
  return { fields, unreadable };
}

// How desk routes a park today, from its question alone: the person's when it reads as an ask category
// (decisions.mjs ASK_TERMS) or names a step only a person takes (batch-state.mjs personOnlyStep).
// -> { gate, why }
export function textGate(question) {
  const category = askCategoryIn(question);
  if (category) return { gate: BEN, why: `its text reads as ${category}` };
  const step = personOnlyStep(question);
  if (step) return { gate: BEN, why: `its text names a step only a person takes ("${step}")` };
  return { gate: NOT_BEN, why: 'its text names no ask category or person-only step' };
}

// Cents, so sums and comparisons hold exactly.
const cents = (usd) => Math.round(Number(usd) * 100);

// The gate for one park. `fields` is parkFields's; `limits` is { perCallUsd, monthlyUsd, spentUsd }, the
// repo's §3b rows and what it has spent this month, a limit that is not a number read as no allowance.
// -> { gate, why, text: textGate's, fallback (no structured field, so the text decides),
//      textFalsePositive (the text says the person's, the fields say not), textMissed (the reverse) }
export function gateOf({ question, fields = {} }, { perCallUsd = null, monthlyUsd = null, spentUsd = 0 } = {}) {
  const text = textGate(question);
  const has = ['capability', 'usd', 'claim', 'recommended'].some((k) => fields[k] != null);
  if (!has) return { gate: text.gate, why: `no structured fields, so ${text.why}`, text, fallback: true, textFalsePositive: false, textMissed: false };
  const verdict = (gate, why) => ({ gate, why, text, fallback: false, textFalsePositive: text.gate === BEN && gate === NOT_BEN, textMissed: text.gate === NOT_BEN && gate === BEN });
  if (fields.usd != null && cents(fields.usd) > 0) {
    const call = Number.isFinite(Number(perCallUsd)) && perCallUsd != null ? cents(perCallUsd) : 0;
    const month = Number.isFinite(Number(monthlyUsd)) && monthlyUsd != null ? cents(monthlyUsd) : 0;
    const spent = cents(spentUsd ?? 0);
    if (cents(fields.usd) > call) return verdict(BEN, `$${fields.usd} is over the per-call limit of $${(call / 100).toFixed(2)}`);
    if (spent + cents(fields.usd) > month) return verdict(BEN, `$${fields.usd} on top of $${(spent / 100).toFixed(2)} spent this month passes the monthly budget of $${(month / 100).toFixed(2)}`);
  }
  if (fields.capability && fields.capability !== NO_CAPABILITY) return verdict(BEN, `it names the gated capability ${fields.capability}`);
  return verdict(NOT_BEN, `it names no gated capability${fields.usd != null ? `, and $${fields.usd} is within the limits` : ''}`);
}

// What the repo's spend log (live-read.mjs spendFile) holds for the month of `now`, local time, in its
// own units: every line's `est` whose `day` falls in that month. 0 when there is no log.
export function spentThisMonth(file, now = Date.now()) {
  const month = localDay(now).slice(0, 7);
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return 0; }
  let c = 0;
  for (const line of text.split('\n')) {
    let r = null;
    try { r = JSON.parse(line); } catch { continue; }
    if (String(r?.day ?? '').slice(0, 7) === month && Number.isFinite(Number(r.est))) c += cents(r.est);
  }
  return c / 100;
}

// The one line the shadow log keeps for a park.
export function shadowLine({ at, ticket, question, fields, unreadable = [], result }) {
  return {
    at, ticket, question: String(question ?? '').slice(0, 300),
    today: result.text.gate, gate: result.gate, agrees: result.text.gate === result.gate, why: result.why,
    ...(result.fallback ? { fields_missing: true } : {}),
    ...(result.textFalsePositive ? { text_false_positive: true } : {}),
    ...(result.textMissed ? { text_missed: true } : {}),
    ...(fields.capability ? { capability: fields.capability } : {}),
    ...(fields.usd != null ? { usd: fields.usd } : {}),
    ...(fields.claim ? { claim: fields.claim } : {}),
    ...(fields.recommended ? { recommended: fields.recommended.chose ?? fields.recommended } : {}),
    ...(unreadable.length ? { unreadable } : {}),
  };
}
