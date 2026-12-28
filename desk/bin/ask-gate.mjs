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
// routed by. At `on` the park is routed by routeOf: asked for what the handler it names can do, an
// acceptance-criterion change, or an always-ask class, and otherwise not asked for its words alone.
// The always-ask classes (alwaysAsk) are asked at every mode. `on` stands only once every shadow line
// where it would not have asked carries a review (effectiveMode, ask-gate-reviews.jsonl):
//
//   node ask-gate.mjs unreviewed                      the would-not-ask lines with no review
//   node ask-gate.mjs review <at> <ticket> yes|no [note]   records one (yes: right not to ask)
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { askCategoryIn, ASK_CATEGORIES } from './decisions.mjs';
import { personOnlyStep } from './batch-state.mjs';
import { cutText } from './cut-text.mjs';
import { revertFirstMode } from './revert-first.mjs';
import { repoName, spendRow, totals } from './desk-spend.mjs';
import { REGISTRY, alwaysAsks, hostActionPark } from './host-actions.mjs';

// The capabilities only the person exercises: the ask categories, and the steps only the user can take
// (desk-ticket-routing.md "Steps only the user can take"), and a change to an acceptance criterion,
// which is never taken by default. A closed list: anything else is unreadable.
export const USER_STEPS = ['production-migration', 'deploy', 'third-party-registration', 'sign-off', 'user-credential'];
export const AC_CHANGE = 'ac-change';
export const CAPABILITIES = Object.freeze([...ASK_CATEGORIES, ...USER_STEPS, AC_CHANGE]);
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
export function gateOf({ question, fields = {} }, limits = {}) {
  const text = textGate(question);
  if (fields.capability == null && fields.usd == null) return { gate: text.gate, why: `no capability or spend field, so ${text.why}`, text, fallback: true, textFalsePositive: false, textMissed: false };
  const verdict = (gate, why) => ({ gate, why, text, fallback: false, textFalsePositive: text.gate === BEN && gate === NOT_BEN, textMissed: text.gate === NOT_BEN && gate === BEN });
  const over = fields.usd != null ? overLimits(fields.usd, limits) : null;
  if (over) return verdict(BEN, over);
  if (fields.capability && fields.capability !== NO_CAPABILITY) return verdict(BEN, `it names the gated capability ${fields.capability}`);
  return verdict(NOT_BEN, `it names no gated capability${fields.usd != null ? `, and ${dollars(spendMicros(fields.usd))} is within the limits` : ''}`);
}

// ---- at `on` ------------------------------------------------------------------------------------
// The classes asked at every mode (CLASS_TEXT's keys), whatever a park's fields, words or handler say:
// turning the gate on never removes an ask that protects production or money.
// Production as decisions.mjs ASK_TERMS names it (prod, production, a live database, site or system).
const PROD = '(?:production|prod|live (?:account|database|db|data|site|system|environment|env|server|app)s?)\\b';
const NEAR = '[^.?!\\n]{0,60}?';
// A "db push" is a migration, never a deploy, whichever side of "production" it sits.
const SHIP = '(?:deploy\\w*|redeploy\\w*|releas\\w*|promot\\w*|ship\\w*|(?<!db )push\\w*|roll\\w* out|rollout)';
const MIGRATE = '(?:migrat\\w*|db push\\w*|schema change\\w*|backfill\\w*)';
// A paid plan or subscription, as a purchase names it, a vendor's named one included ("Vercel Pro"):
// never a bare "subscribe to" (webhook events).
const PAID = '(?:(?:[\\w.-]+ ){0,2}(?:paid|pro|premium)\\b(?: \\w+)?|(?:\\w+ )?(?:subscription|licen[cs]e)s?)';
// A price or a plan named after a subscribe, sign-up or upgrade: "Subscribe to Vercel ($20/month)".
// A period inside a name ("Fly.io") does not end the clause; one before a space or the end does.
const PRICED = '(?:[^.?!\\n]|\\.(?=\\w)){0,40}?(?:[$£€]\\s?\\d+|\\d+\\s?(?:usd|gbp|eur)\\b|\\/\\s?(?:mo|month|yr|year)\\b|per (?:month|year|seat)\\b|\\bplan\\b|\\btier\\b)';
const ALWAYS_TERMS = [
  ['production-deploy', new RegExp(`\\b${SHIP}\\b${NEAR}\\b${PROD}|\\b${PROD}${NEAR}\\b${SHIP}\\b|\\bgo(?:es|ing)? live\\b`, 'i')],
  ['production-migration', new RegExp(`\\b${MIGRATE}\\b${NEAR}\\b${PROD}|\\b${PROD}${NEAR}\\b${MIGRATE}`, 'i')],
  ['purchase', new RegExp(`\\b(?:purchas\\w*|buy|buying|bought|(?:subscrib\\w*|sign(?:ing)? up|upgrad\\w*) (?:to|for) (?:(?:a |an |the |our )?${PAID}|${PRICED})|(?:creat\\w*|start\\w*|renew\\w*|order\\w*|pay\\w* for) (?:a |an |the |our )?${PAID}|order(?:ing)? (?:a |the )?(?:domain|licen[cs]e|seat)s?)\\b`, 'i')],
  ['over-budget', /\b(?:over|past|exceed\w*|beyond|above|outside)\s+(?:the |its |a |this |that |our |your )?(?:[\w-]+ ){0,2}(?:budget|spend (?:cap|limit|ceiling)|per-call limit)\b|\bbudget\w* (?:is |was |has been )?(?:spent|exhausted|used up|reached)\b|\bstopped on the spend budget\b/i],
];
const CAPABILITY_CLASS = { deploy: 'production-deploy', 'production-migration': 'production-migration' };
const CLASS_TEXT = { 'production-deploy': 'a production deploy', 'production-migration': 'a production migration', 'over-budget': 'spend over a budget', purchase: 'a purchase' };

// The spend check gateOf and the handler reading share: why `usd` passes `limits`, or null within them.
function overLimits(usd, { perCallUsd = null, monthlyUsd = null, spentUsd = 0 } = {}) {
  const m = spendMicros(usd);
  if (!m) return null;
  if (m > allowance(perCallUsd)) return `${dollars(m)} is over the per-call limit of ${dollars(allowance(perCallUsd))}`;
  if (spendMicros(spentUsd) + m > allowance(monthlyUsd)) return `${dollars(m)} on top of ${dollars(spendMicros(spentUsd))} spent this month passes the monthly budget of ${dollars(allowance(monthlyUsd))}`;
  return null;
}

// The host action handler a park names, from the registry desk runs (never the request's word for what
// it does): { id, def (null for one desk has no handler for), params, error } or null.
function namedHandler(question, registry) {
  const p = hostActionPark(question);
  if (!p) return null;
  return { id: p.handler, def: registry.get(p.handler) ?? null, params: p.params ?? {}, error: p.error ?? null };
}

// What a capped-call handler request would spend, in USD, or null when its cents do not read.
const handlerUsd = (params) => (Number.isInteger(params?.cents) && params.cents >= 0 ? params.cents / 100 : null);

// The always-ask class a park falls in, or null: -> { cls, why }. Read from its capability field, its
// spend field and the handler it names, then its words: a false match costs a question, never a take.
export function alwaysAsk({ question, fields = {} }, limits = {}, { registry = REGISTRY } = {}) {
  const hit = (cls, why) => ({ cls, why: `${CLASS_TEXT[cls]} is always asked: ${why}` });
  const cap = CAPABILITY_CLASS[fields.capability];
  if (cap) return hit(cap, `it names the capability ${fields.capability}`);
  const over = fields.usd != null ? overLimits(fields.usd, limits) : null;
  if (over) return hit('over-budget', over);
  const h = namedHandler(question, registry);
  if (h?.def?.capability === 'capped-call') {
    if (h.def.class === 'purchase') return hit('purchase', `host action ${h.id} makes a purchase call`);
    const usd = handlerUsd(h.params);
    const hover = usd != null ? overLimits(usd, limits) : null;
    if (hover) return hit('over-budget', `host action ${h.id}: ${hover}`);
  }
  const words = ALWAYS_TERMS.find(([, re]) => re.test(String(question ?? '')));
  return words ? hit(words[0], `its words read as one ("${words[1].exec(String(question)).at(0)}")`) : null;
}

// How a park is routed at §3b "Ask gate" `mode`: null where it is routed as before (off or shadow, and
// not an always-ask class), else { mode, asked, why, cls? }. At `on`: an always-ask class or an
// acceptance-criterion change is asked; a park naming a host action handler is asked as that handler's
// capability says (a capped-call by the test-spend rows: over the per-call limit or the month's budget,
// or a call class that always asks; read and record never); anything else is not asked, whatever its
// words. A capability the worker states for itself only ever makes a park asked: only what a handler
// can do makes one not asked.
export function routeOf({ question, fields = {} }, limits = {}, mode = 'shadow', { registry = REGISTRY } = {}) {
  const always = alwaysAsk({ question, fields }, limits, { registry });
  if (always) return { mode, asked: true, why: always.why, cls: always.cls };
  if (mode !== 'on') return null;
  const route = (asked, why) => ({ mode, asked, why });
  if (fields.capability === AC_CHANGE) return route(true, 'it changes an acceptance criterion, which is always yours');
  if (fields.capability && fields.capability !== NO_CAPABILITY) return route(true, `it names the gated capability ${fields.capability}`);
  const h = namedHandler(question, registry);
  if (h?.def?.capability === 'capped-call') {
    const always = alwaysAsks({ ...h.def, id: h.id });
    if (always) return route(true, always);
    if (handlerUsd(h.params) == null) return route(true, `host action ${h.id} makes a paid call whose cents do not read`);
    return route(false, `host action ${h.id} makes a paid call within the per-call limit and this month's budget`);
  }
  // One desk can run is asked as it is harvested (pass/host-actions-run.mjs), so any read here was refused.
  if (h?.def?.capability === 'install') return route(true, `host action ${h.id} was refused, so what its worker does instead is yours`);
  if (h?.def) return route(false, `host action ${h.id} has capability ${h.def.capability}, which is never gated`);
  return route(false, 'it names no host action handler with a gated capability');
}

// ---- turning it on -------------------------------------------------------------------------------
export const LOG = 'ask-gate.jsonl';
export const REVIEWS = 'ask-gate-reviews.jsonl';
export const VERDICTS = ['yes', 'no'];
// A JSONL file's lines; none where it does not exist yet. Any other read error is thrown.
const readLines = (file) => {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};
const reviewKey = (at, ticket) => `${at}\0${ticket}`;

// No spend limit: a line logged without `on` beside it is read again as if every paid call fit, so a
// spend it may have asked on still counts as a disagreement to review.
const NO_LIMITS = Object.freeze({ perCallUsd: 1e9, monthlyUsd: 1e9, spentUsd: 0 });
// What `on` would do with a logged line: its own `on`, or for a line logged before `on` was kept
// beside it, routeOf on its question and fields.
// -> { on, why }
export function onOf(line) {
  if (line.on) return { on: line.on, why: line.on_why ?? null };
  const r = routeOf({ question: line.question, fields: { capability: line.capability, usd: line.usd } }, NO_LIMITS, 'on');
  return { on: r.asked ? BEN : NOT_BEN, why: `read again from its question: ${r.why}` };
}
// A shadow line where the gate would not have asked and today's routing did: the disagreements the
// person reviews before `on`. A line logged while the gate was on is the gate's own routing, not one.
export const wouldNotAsk = (line) => line?.today === BEN && line.mode !== 'on' && onOf(line).on === NOT_BEN;

// The would-not-ask lines in `state`'s shadow log with no review recorded against their at and ticket.
export function unreviewed(state) {
  const done = new Set(readLines(join(state, REVIEWS)).map((r) => reviewKey(r.line_at, r.ticket)));
  return readLines(join(state, LOG)).filter((l) => wouldNotAsk(l) && !done.has(reviewKey(l.at, l.ticket)));
}

// Records the person's yes (right not to ask) or no against one would-not-ask line. -> the record.
export function recordReview(state, { at, ticket, verdict, note = null }, now = new Date()) {
  const v = String(verdict ?? '').trim().toLowerCase();
  if (!VERDICTS.includes(v)) throw new Error(`the review is yes or no, not "${verdict}"`);
  const line = readLines(join(state, LOG)).find((l) => l.at === at && l.ticket === ticket && wouldNotAsk(l));
  if (!line) throw new Error(`no line in ${join(state, LOG)} at ${at} for ${ticket} where the gate would not have asked`);
  const rec = { at: now.toISOString(), line_at: at, ticket, verdict: v, ...(note ? { note: String(note) } : {}) };
  appendFileSync(join(state, REVIEWS), `${JSON.stringify(rec)}\n`);
  return rec;
}

// The mode the pass runs at for config value `raw`: `on` is refused, and read as shadow, while any
// would-not-ask disagreement is unreviewed. -> { mode, refused: why or null }.
export function effectiveMode(state, raw) {
  const mode = askGateMode(raw);
  if (mode !== 'on') return { mode, refused: null };
  let open;
  try { open = unreviewed(state); } catch (e) {
    return { mode: 'shadow', refused: `config §3b "Ask gate" on is refused, read as shadow: whether every would-not-ask park was reviewed could not be read (${String(e?.message ?? e).split('\n')[0]})` };
  }
  if (!open.length) return { mode, refused: null };
  return { mode: 'shadow', refused: `config §3b "Ask gate" on is refused, read as shadow: ${open.length} park${open.length === 1 ? '' : 's'} in ${LOG} where it would not have asked ${open.length === 1 ? 'has' : 'have'} no review (\`node ask-gate.mjs unreviewed\` lists them, \`review <at> <ticket> yes|no\` records one)` };
}

// The one line the shadow log keeps for a park. `route` is routeOf's at `on`: what on would do;
// `mode` the mode the pass ran at.
export function shadowLine({ at, ticket, question, fields, unreadable = [], result, route = null, mode = null }) {
  return {
    at, ticket, question: cutText(String(question ?? ''), 300), ...(mode ? { mode } : {}),
    today: result.text.gate, gate: result.gate, agrees: result.text.gate === result.gate, why: result.why,
    ...(route ? { on: route.asked ? BEN : NOT_BEN, on_why: route.why } : {}),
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

const usage = () => { console.error('usage: ask-gate.mjs unreviewed | review <at> <ticket> yes|no [note]'); process.exit(2); };
// What each subcommand runs, given the state directory and its arguments.
export const SUBCOMMANDS = {
  unreviewed(state) {
    const open = unreviewed(state);
    for (const l of open) { const o = onOf(l); console.log(`${l.at} ${l.ticket}: ${l.question}\n  today: ${l.today}; on: ${o.on} (${o.why ?? 'no reason logged'})`); }
    console.log(open.length ? `${open.length} unreviewed: record each with \`node ask-gate.mjs review <at> <ticket> yes|no [note]\`` : 'none unreviewed');
  },
  review(state, [at, ticket, verdict, ...note]) {
    if (!at || !ticket || !verdict) usage();
    const r = recordReview(state, { at, ticket, verdict, note: note.join(' ') || null });
    console.log(`recorded ${r.verdict} against ${r.ticket} at ${r.line_at} in ${join(state, REVIEWS)}`);
  },
};

if (isMain(import.meta.url, process.argv[1])) {
  const { stateDir } = await import('./desk-env.mjs');
  const [cmd, ...args] = process.argv.slice(2);
  const state = stateDir();
  try {
    if (!Object.hasOwn(SUBCOMMANDS, cmd)) usage();
    SUBCOMMANDS[cmd](state, args);
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exit(1);
  }
}
