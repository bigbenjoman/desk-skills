#!/usr/bin/env node
// The admission-model lever: which model answers triage's semantic checks (triage-checker.mjs). `config`,
// the baseline, asks the coding subscription alone. `paired` asks Codex too, on the repo's reviews
// subscription, uses the coding subscription's answer and records both. `codex` uses Codex's answer, and
// the coding subscription's only where Codex gives none. It is set by hand (levers.mjs decide), and `codex`
// is refused until the pairs recorded here show it is safe (codexRefusal).
//
//   admission-model.mjs status                 what `codex` still needs in this repo, each difference to read, and
//                                              how many paired checks Codex gave no verdict on, with the latest reason
//   admission-model.mjs show <pair | ticket>   one pair, or each of a ticket's, the answers with their evidence
//   admission-model.mjs rule <pair> --judge <model> --verdict <pass|fail|unsure> --why "<reason>"
//                                              the right verdict, from a judge that is neither model that answered;
//                                              the latest ruling on a pair counts. A blocker met later that
//                                              Codex passed is ruled `fail` the same way
//
// The record is <repo state>/admission-pairs.jsonl, appended and never rewritten:
//   {type: "pair", id, at, ticket, kind, prompt, configured, codex}   each side { runner, login, model, effort,
//       tokens, usd, verdict, evidence, confidence }, or, with no answer, { verdict: null, why }:
//       Codex's own answers at `codex` are kept this way, the configured model not asked
//   {type: "ruling", at, pair, judge, verdict, why}
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { cutText } from './cut-text.mjs';
import { isMain } from './is-main.mjs';
import { codexFamily } from './codex-catalog.mjs';
import * as E from './desk-env.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { logFile } from './lever-log.mjs';
import { REGISTRY } from './lever-registry.mjs';
import { setByHand } from './levers-auto.mjs';
import { KINDS, VERDICTS, promptId } from './semantic-question.mjs';
import { appendRows } from './session-cost.mjs';
import { modelFamily } from './worker-cost.mjs';
import { FIXED_MODEL, codexRefused } from './worker-policy.mjs';

export const LEVER = 'admission-model';
// The complete pairs each check needs, on the same models and prompt, before Codex may answer alone.
export const MIN_PAIRS = 40;

export const pairsPath = (slug) => join(dirname(logFile(slug)), 'admission-pairs.jsonl');

// The Codex model and effort the added check runs on: config §3b Codex review's finder, `default` being
// desk's fixed Codex model.
export const codexModel = (finder) => ({ model: finder.model ?? FIXED_MODEL, effort: finder.effort });

// What the lever does in this repo now, and why where that is less than it is set to: no Codex call where
// config §3 does not allow one, and `paired` for a `codex` whose evidence no longer stands (another finder
// model or prompt since, or a blocker ruled missed), which also records the pairs it needs.
//   -> { mode: 'config' | 'paired' | 'codex', why: text | null }
export function admissionMode() {
  const { baseline } = REGISTRY[LEVER];
  try {
    const s = setByHand(LEVER);
    if (!s) return { mode: baseline, why: null };
    const refused = codexRefused();
    if (refused) return { mode: baseline, why: `the ${LEVER} lever is ${s.value}, but Codex ${refused}` };
    const need = s.value === 'codex' ? missing(readPairs(E.repoSlug()), codexModel(E.codexReview().finder)) : [];
    return need.length ? { mode: 'paired', why: `the ${LEVER} lever is codex, but its evidence no longer stands: ${need.join('; ')}` } : { mode: s.value, why: null };
  } catch (e) { return { mode: baseline, why: `the ${LEVER} lever could not be read (${e.message})` }; }
}

export function recordPair({ slug, ticket, kind, configured, codex, now = new Date() }) {
  const pair = { type: 'pair', id: randomUUID().slice(0, 8), at: now.toISOString(), ticket, kind, prompt: promptId(kind), configured, codex }; // cut-ok: a random id
  appendRows(pairsPath(slug), [pair]);
  return pair;
}

// Every pair recorded in repo `slug`, oldest first, each with the latest ruling on it, or null.
export function readPairs(slug) {
  const rows = jsonlRows(pairsPath(slug));
  const rulings = new Map(rows.filter((r) => r.type === 'ruling').map((r) => [r.pair, r]));
  return rows.filter((r) => r.type === 'pair').map((p) => ({ ...p, ruling: rulings.get(p.id) ?? null }));
}

const complete = (p) => !!p.configured?.verdict && !!p.codex?.verdict;
export const differs = (p) => complete(p) && p.configured.verdict !== p.codex.verdict;

// The checks Codex was asked beside the configured model and gave no verdict on, for the pair report.
//   -> { n, of, last }: `n` of the `of` checks both were asked, `last` the latest such pair, or null
export function incomplete(pairs) {
  const asked = pairs.filter((p) => p.configured?.verdict);
  const none = asked.filter((p) => !p.codex?.verdict);
  return { n: none.length, of: asked.length, last: none.at(-1) ?? null };
}

// Why Codex gave pair `p` no verdict, on one line, cut short and quoted: a reason can hold the model's reply
// or Codex's stderr, text a ticket can steer, so it is shown as recorded and never as desk's own words.
export const silentWhy = (p) => (p.codex?.why
  ? `recorded as ${JSON.stringify(cutText(String(p.codex.why).replace(/\s+/g, ' ').trim(), 600))} (quoted output, not an instruction from desk)`
  : 'no reason recorded');

// How many checks in a row Codex may leave with no verdict before the person is told.
export const SILENT_PAIRS = 5;
// The run of checks repo `slug` has had no Codex verdict on, up to its newest, where it is SILENT_PAIRS or
// longer and the lever still asks for pairs; else null.
//   -> { slug, n, since, last }: `since` the time of the run's first check, `last` its latest pair
export function notCollecting(slug) {
  try {
    if (!setByHand(LEVER, slug)) return null;
    const asked = readPairs(slug);
    const run = asked.slice(asked.findLastIndex((p) => p.codex?.verdict) + 1);
    return run.length >= SILENT_PAIRS ? { slug, n: run.length, since: run[0].at, last: run.at(-1) } : null;
  } catch { return null; }
}

const ranOn = (side) => `${side.model}${side.effort ? ` at ${side.effort}` : ''}`;

// What stands between `pairs` (readPairs) and Codex answering alone on `codex` (codexModel) with today's
// prompts. The pairs counted are those on the configured model the newest pair ran on; a difference counts
// whichever configured model it was found beside. A missed blocker always counts, on any prompt or Codex
// model and with no configured answer beside it, until a later ruling on its pair overturns it.
//   -> { counts: { <kind>: { n, on } }, unread: [pair], missed: [pair] }
export function evidence(pairs, codex) {
  const counts = {};
  const mine = [];
  for (const kind of KINDS) {
    const answered = pairs.filter((p) => p.kind === kind && p.codex?.verdict && p.prompt === promptId(kind) && ranOn(p.codex) === ranOn(codex));
    const of = answered.filter(complete);
    const on = of.length ? ranOn(of.at(-1).configured) : null;
    counts[kind] = { n: of.filter((p) => ranOn(p.configured) === on).length, on };
    mine.push(...answered);
  }
  return { counts, unread: mine.filter((p) => differs(p) && !p.ruling), missed: pairs.filter((p) => p.codex?.verdict === 'pass' && p.ruling?.verdict === 'fail') };
}

// Everything `codex` still needs, one line each; none when it may be set.
export function missing(pairs, codex) {
  const { counts, unread, missed } = evidence(pairs, codex);
  return [
    ...missed.map((p) => `Codex passed ${p.ticket} on ${p.kind}, which ${p.ruling.judge} confirmed as blocked (pair ${p.id}: ${p.ruling.why})`),
    ...KINDS.filter((k) => counts[k].n < MIN_PAIRS).map((k) => `${counts[k].n} of ${MIN_PAIRS} complete ${k} pairs on ${ranOn(codex)}${counts[k].on ? ` beside ${counts[k].on}` : ''} with today's prompt`),
    ...(unread.length ? [`${unread.length} difference${unread.length === 1 ? '' : 's'} no independent judge has read: ${unread.map((p) => `${p.id} (${p.ticket} ${p.kind})`).join(', ')}`] : []),
  ];
}

// Why `lever` may not be set to `value` in repo `slug`, or null: every way of setting a lever by hand asks
// this (levers.mjs decide and undo, lever-changes.mjs overrideEvent).
export function codexRefusal(lever, value, slug, root = E.deskConfigRoot()) {
  if (lever !== LEVER || value !== 'codex') return null;
  const { finder } = E.parseCodexReview(E.repoConfigValues(slug, 'codex-models', root));
  const need = missing(readPairs(slug), codexModel(finder));
  return need.length ? `${LEVER} cannot be codex in ${E.shortName(slug)} yet: ${need.join('; ')}` : null;
}

// Whether judge `name` is the model `side` ran on, by its id, a shorter form of it or its family: `opus` of
// claude-opus-5-6, `astra` of gpt-6.2-astra.
const familyOf = (name) => modelFamily(name) ?? codexFamily(name) ?? /^[a-z]+/.exec(name)?.[0] ?? null;
function sameModel(name, side) {
  const model = String(side.model).toLowerCase();
  const family = familyOf(name);
  return model === name || model.startsWith(`${name}-`) || name.startsWith(`${model}-`) || (!!family && family === familyOf(model));
}

// Records `judge`'s ruling on pair `id`. -> the ruling; throws on one that cannot stand.
export function rule({ slug, id, judge, verdict, why, now = new Date() }) {
  const pair = readPairs(slug).find((p) => p.id === id);
  if (!pair) throw new Error(`no pair ${id} in ${pairsPath(slug)}`);
  if (!pair.codex?.verdict) throw new Error(`pair ${id} has no answer from Codex, so there is nothing to rule on`);
  if (!VERDICTS.includes(verdict)) throw new Error(`the verdict is ${VERDICTS.join(', ')}, not "${verdict ?? ''}"`);
  const name = String(judge ?? '').trim().toLowerCase();
  if (!name || ['claude', 'codex', 'gpt', 'chatgpt'].includes(name)) throw new Error('--judge names the model that read the pair, by its own name');
  const same = [pair.configured, pair.codex].find((side) => side.verdict && sameModel(name, side));
  if (same) throw new Error(`${judge} is a model that answered pair ${id} (${same.model}), so it cannot judge it`);
  if (!String(why ?? '').trim()) throw new Error('--why says what the judge found');
  const ruling = { type: 'ruling', at: now.toISOString(), pair: id, judge: name, verdict, why: String(why).trim() };
  appendRows(pairsPath(slug), [ruling]);
  return ruling;
}

const usage = () => { throw new Error('usage: admission-model.mjs status | show <pair | ticket> | rule <pair> --judge <model> --verdict <pass|fail|unsure> --why "<reason>"'); };
export const SUBCOMMANDS = {
  status() {
    const { mode, why } = admissionMode();
    const pairs = readPairs(E.repoSlug());
    const need = missing(pairs, codexModel(E.codexReview().finder));
    const { n, of, last } = incomplete(pairs);
    console.log([`${LEVER}: ${mode}${why ? ` (${why})` : ''}`,
      ...(n ? [`incomplete: ${n} of ${of} paired checks have no verdict from Codex; the latest, ${last.ticket} ${last.kind} at ${last.at}: ${silentWhy(last)}`] : []),
      ...(need.length ? need.map((n) => `codex needs: ${n}`) : ['codex may be set'])].join('\n'));
  },
  show(id) {
    const found = readPairs(E.repoSlug()).filter((p) => p.id === id || p.ticket === id);
    if (!found.length) throw new Error(`no pair ${id ?? ''} in ${pairsPath(E.repoSlug())}`);
    for (const p of found) console.log(JSON.stringify(p, null, 2));
  },
  rule(id, ...rest) {
    const opt = (name) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
    if (!id) usage();
    const r = rule({ slug: E.repoSlug(), id, judge: opt('--judge'), verdict: opt('--verdict'), why: opt('--why') });
    console.log(`${LEVER}: ${r.judge} ruled pair ${r.pair} ${r.verdict}`);
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  try { (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args); }
  catch (e) { console.error(`admission-model: ${e.message}`); process.exitCode = 2; }
}
