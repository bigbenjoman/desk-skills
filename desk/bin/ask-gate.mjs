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
import { askCategoryIn, ASK_CATEGORIES } from './decisions.mjs';
import { personOnlyStep } from './batch-state.mjs';
import { revertFirstMode } from './revert-first.mjs';
import { repoName, spendRow, totals } from './desk-spend.mjs';

// The capabilities only the person exercises: the ask categories, and the steps only the user can take
// (desk-ticket-routing.md "Steps only the user can take"). A closed list: anything else is unreadable.
export const USER_STEPS = ['production-migration', 'deploy', 'third-party-registration', 'sign-off', 'user-credential'];
export const CAPABILITIES = Object.freeze([...ASK_CATEGORIES, ...USER_STEPS]);
export const NO_CAPABILITY = 'none';
export const CLAIMS = ['ben', 'desk'];

export const BEN = 'ben';
export const NOT_BEN = 'not-ben';

// §3b "Ask gate": off, shadow or on; unset or anything else is shadow, read as "Revert first" is.
export const askGateMode = revertFirstMode;
// A repo's limits for gateOf, from the one source of paid-test limits and spend, desk-spend.mjs: its
// spend row (per-call limit and monthly budget) and what the ledger has recorded this UTC month. `events`
// is readLedger()'s. Cents become USD.
export function limitsOf(repo, events = [], now = Date.now()) {
  const row = spendRow(repo);
  const name = repoName(repo);
  const month = Object.entries(totals(events, now).repos)
    .filter(([r]) => repoName(r) === name)
    .reduce((sum, [, t]) => sum + t.month, 0);
  return { perCallUsd: row.perCall / 100, monthlyUsd: row.monthly / 100, spentUsd: month / 100 };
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

// Millionths of a dollar, so sums and comparisons hold exactly. A spend rounds up and an allowance
// down, so no fraction of a millionth reads as free or as within a limit it passes; the 1e-6 absorbs
// float noise such as 0.1 * 1e6.
const spendMicros = (usd) => (Number(usd) > 0 ? Math.max(1, Math.ceil(Number(usd) * 1e6 - 1e-6)) : 0);
const dollars = (m) => `$${m % 1e4 ? m / 1e6 : (m / 1e6).toFixed(2)}`;
const allowance = (usd) => (usd != null && Number.isFinite(Number(usd)) ? Math.floor(Number(usd) * 1e6 + 1e-6) : 0);

// The gate for one park. `fields` is parkFields's; `limits` is { perCallUsd, monthlyUsd, spentUsd }, the
// repo's desk-spend.mjs spend row and the ledger's month-to-date spend in USD, a limit that is not a number read as no
// allowance. Only the capability and the spend classify a park: the worker's claim and its
// recommendation are logged beside the result, and a park with neither falls back to its words.
// -> { gate, why, text: textGate's, fallback (no capability or spend, so the text decides),
//      textFalsePositive (the text says the person's, the fields say not), textMissed (the reverse) }
export function gateOf({ question, fields = {} }, { perCallUsd = null, monthlyUsd = null, spentUsd = 0 } = {}) {
  const text = textGate(question);
  if (fields.capability == null && fields.usd == null) return { gate: text.gate, why: `no capability or spend field, so ${text.why}`, text, fallback: true, textFalsePositive: false, textMissed: false };
  const verdict = (gate, why) => ({ gate, why, text, fallback: false, textFalsePositive: text.gate === BEN && gate === NOT_BEN, textMissed: text.gate === NOT_BEN && gate === BEN });
  if (fields.usd != null && fields.usd > 0) {
    const usd = spendMicros(fields.usd);
    const call = allowance(perCallUsd);
    const month = allowance(monthlyUsd);
    const spent = spendMicros(spentUsd);
    if (usd > call) return verdict(BEN, `${dollars(usd)} is over the per-call limit of ${dollars(call)}`);
    if (spent + usd > month) return verdict(BEN, `${dollars(usd)} on top of ${dollars(spent)} spent this month passes the monthly budget of ${dollars(month)}`);
  }
  if (fields.capability && fields.capability !== NO_CAPABILITY) return verdict(BEN, `it names the gated capability ${fields.capability}`);
  return verdict(NOT_BEN, `it names no gated capability${fields.usd != null ? `, and ${dollars(spendMicros(fields.usd))} is within the limits` : ''}`);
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
