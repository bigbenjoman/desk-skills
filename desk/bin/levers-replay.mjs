// Whether each revert desk made on the acceptance guardrail would still happen now that acceptance is scored
// on every ticket ACCEPT_DAYS after its admission (levers-evaluate.mjs acceptanceOf). It reads only, and
// prints to the terminal.
//
//   node levers-replay.mjs [<lever> …]     (default: every lever reverted on acceptance, in every repo)
//
// Only the score is changed: the tickets are those the revert's evidence file counted, and the rule is the one
// desk used that day, a revert once the arm is DECISION_RULE.probability likely to be worse than its margin.
// The evidence of the time left out the tickets still open, so those the lever log drew for the trial
// (`assign`) and the file does not hold are added, each dated by the repo's other evidence files. One in none
// of them is listed as unknown, never guessed.
//
// Two sets are printed and never mixed: the counts as they stood when desk acted, a merge after that day
// unknown to them, and the outcomes learned since of the tickets pending that day. The result rests on the
// first, and on the other guardrails the revert recorded: one of them over its limit that day would have
// reverted the lever whatever acceptance read. It is indeterminate where the evidence is missing or is not the
// file desk recorded, or where the unknown tickets could change the answer.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { DECISION_RULE, GUARDRAILS, OFF_STATES, REGISTRY, evalsFile } from './lever-registry.mjs';
import { read } from './lever-log.mjs';
import { ACCEPT_DAYS, acceptExcludedWhy, acceptanceOf, guardrailEstimates, rowFps } from './levers-evaluate.mjs';
import { autopilotRoot, readJsonl } from './levers-view.mjs';

const ms = (iso) => Date.parse(iso ?? '');
const day = (at) => new Date(at).toISOString().slice(0, 10);
const pct = (v) => `${Math.round(v * 100)}%`;
const REPAIR = "a red base's repair";
const OTHER_CODE = 'ran on other lever code';
const OTHER_ARM = 'drew an arm the evaluation did not weigh';

// The reverts on acceptance among a repo's lever log `events`.
export const acceptanceReverts = (events) => events.filter((e) => e.kind === 'transition' && OFF_STATES.includes(e.to) && e.reason_code === 'guardrail_acceptance');

// The latest row each admission of the tickets `keys` has in the repo's evidence files, with when that file
// was written: Map(key -> [{ at, row }]). `evals` are the repo's lever-evals.jsonl rows.
export function historyOf(state, evals, keys) {
  const files = new Map();
  for (const x of evals) if (x.evidence_file && !x.evidence_from && Number.isFinite(ms(x.at))) files.set(x.evidence_file, ms(x.at));
  const out = new Map();
  const seen = new Set();
  for (const [file, at] of [...files].sort(([, a], [, b]) => b - a)) {
    let body;
    try { body = readFileSync(join(state, file), 'utf8'); } catch { continue; }
    for (const line of body.split('\n')) {
      const key = /"key":"([^"]*)"/.exec(line)?.[1];
      const id = `${key}|${/"admitted_at":"([^"]*)"/.exec(line)?.[1]}`;
      if (!keys.has(key) || seen.has(id)) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      seen.add(id);
      out.set(key, [...(out.get(key) ?? []), { at, row }]);
    }
  }
  return out;
}

// The acceptance guardrail of `arm` against `baseline` over scored tickets ({ arm, admitted_at, outcome }).
function reading(tickets, { arm, baseline, seed }) {
  const rows = tickets.filter((x) => x.arm === arm || x.arm === baseline).map((x) => ({ slug: '', on: x.arm === arm, admitted_at: x.admitted_at, acceptance: x.outcome }));
  const g = guardrailEstimates(rows, { seed, minN: 1, names: ['acceptance'] })[0];
  return { est: g.est, p_worse: g.p_worse, worse: g.p_worse != null && g.p_worse >= DECISION_RULE.probability };
}
const tally = (tickets, arms) => Object.fromEntries(arms.map((a) => {
  const n = (o) => tickets.filter((x) => x.arm === a && x.outcome === o).length;
  return [a, { mature: n('accepted') + n('not_accepted'), accepted: n('accepted'), not_accepted: n('not_accepted'), pending: n('pending') }];
}));

// One revert `event` replayed from repo state folder `state`, `events` being the repo's lever log, `evals` its
// evaluation rows and `history` a historyOf over at least the trial's tickets (read here where not given).
//   -> { lever, at, arm, baseline, stood, later, left_out, unknown, later_unknown,
//        result: 'would still happen' | 'would not happen' | 'indeterminate', why }
export function replay({ state, event, events, evals, history = null, now = Date.now(), registry = REGISTRY }) {
  const { lever } = event;
  const act = ms(event.at);
  const out = { lever, at: event.at };
  const cannot = (why) => ({ ...out, result: 'indeterminate', why });

  let body;
  try { body = readFileSync(join(state, event.evidence_file ?? ''), 'utf8'); } catch (e) { return cannot(`its evidence file ${event.evidence_file ?? '(none named)'} cannot be read (${e.code ?? e.message})`); }
  if (createHash('sha256').update(body).digest('hex') !== event.evidence_sha256) return cannot(`${event.evidence_file} is not the file desk acted on: its sha256 is not the one the lever log recorded`);
  const evaluated = evals.find((x) => x.eval_id === event.eval_id && x.lever === lever);
  if (!evaluated) return cannot(`its evaluation ${event.eval_id} is not in lever-evals.jsonl, so the arms it weighed are not known`);
  // A lever with values acted on one of them against its baseline.
  const arm = evaluated.value ?? 'on';
  const baseline = evaluated.baseline ?? 'off';
  const arms = evaluated.values ? [...Object.keys(evaluated.values), baseline] : [arm, baseline];
  const armOf = (r) => r.pin?.arms?.[lever];
  const idOf = (r) => r.pin?.trial_ids?.[lever];
  // The file may hold other repos' tickets, which the guardrail never read.
  const rows = body.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => (r.slug ?? event.repo) === event.repo && arms.includes(armOf(r)));
  if (!rows.length) return cannot(`${event.evidence_file} holds no ticket of its trial`);
  const trial = idOf(rows.at(-1));

  const held = new Set(rows.map((r) => r.key));
  const drawn = new Map(events.filter((e) => e.kind === 'assign' && e.trial_ids?.[lever] === trial && ms(e.at) <= act && !held.has(e.ticket)).map((e) => [e.ticket, e]));
  const past = history ?? historyOf(state, evals, new Set([...held, ...drawn.keys()]));
  // What the evidence files say of one ticket on its arm of this trial, over every admission of it there.
  const known = (key, a) => {
    const hits = (past.get(key) ?? []).filter(({ row }) => idOf(row) === trial && armOf(row) === a).sort((x, y) => ms(x.row.admitted_at) - ms(y.row.admitted_at));
    if (!hits.length) return null;
    const merges = hits.map(({ row }) => row.merged_at).filter(Boolean).sort((x, y) => ms(x) - ms(y));
    return { row: hits[0].row, starts: hits.flatMap(({ row }) => row.start_records ?? []), merged_at: merges[0] ?? null, at: Math.max(...hits.map((h) => h.at)) };
  };

  const leftOut = {};
  const leave = (why) => { leftOut[why] = (leftOut[why] ?? 0) + 1; };
  const isRepair = (r) => r.base_red_repair || E.isSpellKey(r.key);
  // Why acceptance does not count a ticket: as acceptExcludedWhy, but for its code, read as the code of the
  // tickets the evaluation did count that day.
  const codes = new Set(rows.filter((r) => !r.excluded).flatMap((r) => rowFps(r, lever)));
  const notCounted = (r) => acceptExcludedWhy(r, lever, null, null, registry)
    ?? (rowFps(r, lever).some((f) => !codes.has(f)) ? OTHER_CODE : null);

  const tickets = [];
  const unknown = [];
  const add = (key, a, r, merged_at) => {
    const outcome = acceptanceOf({ ...r, merged_at: ms(merged_at) <= act ? merged_at : null }, act);
    if (outcome == null) unknown.push({ key, arm: a, admitted_at: null, why: 'no admission date' });
    else tickets.push({ key, arm: a, admitted_at: r.first_admitted_at ?? r.admitted_at, merged_at, outcome });
  };
  for (const r of rows) {
    const why = isRepair(r) ? REPAIR : r.excluded === 'fp_reset' ? OTHER_CODE : r.excluded ? notCounted(r) : null;
    if (why) leave(why); else add(r.key, armOf(r), r, r.merged_at);
  }
  for (const [key, e] of drawn) {
    const a = e.arms[lever];
    if (E.isSpellKey(key)) { leave(REPAIR); continue; }
    if (!arms.includes(a)) { leave(OTHER_ARM); continue; }
    const h = known(key, a);
    if (!h) { unknown.push({ key, arm: a, admitted_at: e.at, why: 'in no evidence file' }); continue; }
    // As it stood: the starts made since are not that day's.
    const why = isRepair(h.row) ? REPAIR : notCounted({ ...h.row, start_records: h.starts.filter((s) => ms(s.at) <= act) });
    if (why) leave(why); else add(key, a, h.row, h.merged_at);
  }

  // Each ticket pending that day, scored since: its merge as any evidence file dates it, or not accepted once a
  // file written after its ACCEPT_DAYS still shows none.
  const later = [];
  const laterUnknown = [];
  for (const x of tickets.filter((y) => y.outcome === 'pending')) {
    const h = known(x.key, x.arm);
    const merged_at = x.merged_at ?? h?.merged_at ?? null;
    const outcome = acceptanceOf({ admitted_at: x.admitted_at, merged_at }, now);
    const settled = merged_at || outcome === 'pending' || acceptanceOf({ admitted_at: x.admitted_at }, h?.at ?? act) === 'not_accepted';
    if (settled) later.push({ ...x, outcome }); else laterUnknown.push({ key: x.key, arm: x.arm, admitted_at: x.admitted_at });
  }

  const opts = { arm, baseline, seed: event.eval_id };
  const scored = (xs) => xs.filter((x) => x.outcome !== 'pending');
  const got = reading(scored(tickets), opts);
  Object.assign(out, { arm, baseline, stood: tally(tickets, arms), later: tally(later, arms), left_out: leftOut, unknown, later_unknown: laterUnknown });

  // The unknown tickets that were old enough to be scored, counted wholly against the arm, then wholly for it.
  const open = unknown.filter((x) => [arm, baseline].includes(x.arm) && (x.admitted_at == null || acceptanceOf(x, act) !== 'pending'));
  const filled = (against) => reading([...scored(tickets), ...open.map((x) => ({ ...x, admitted_at: x.admitted_at ?? event.at, outcome: (x.arm === arm) === against ? 'not_accepted' : 'accepted' }))], opts);
  const unsure = open.length > 0 && filled(true).worse !== filled(false).worse;
  // The guardrails desk recorded over their limits beside acceptance. Desk reverted on one only where its
  // interval was bounded.
  const others = (event.guardrails ?? []).filter((g) => g.name !== 'acceptance' && g.status === 'breached' && [g.est, g.lo90, g.hi90].every(Number.isFinite));
  if (unsure && !others.length) return { ...out, ...cannot(`${open.length} unknown ticket(s) old enough to be scored could change the answer`) };
  const { mature } = out.stood[arm];
  const words = got.p_worse == null
    ? `${mature ? baseline : arm} had no ticket admitted ${ACCEPT_DAYS} or more days before, so there was nothing to compare`
    : `acceptance is ${pct(got.p_worse)} likely to be more than ${GUARDRAILS.acceptance.margin.max_drop_points} points worse (${Math.round(got.est * 100)} points), and desk acted at ${pct(DECISION_RULE.probability)}`;
  if (others.length && (unsure || !got.worse)) {
    const also = others.map((g) => `${g.name} (${pct(g.p_worse)} likely past its margin)`).join(', ');
    return { ...out, result: 'would still happen', why: `not on acceptance alone, but on what desk recorded over its limit beside it that day: ${also}. On acceptance, ${unsure ? `${open.length} unknown ticket(s) could change the answer` : words}` };
  }
  return { ...out, result: got.worse ? 'would still happen' : 'would not happen', why: words };
}

// A replay as it prints: the two sets under their own headings, then the result.
export function replayLines(x, event, name) {
  const on = day(ms(x.at));
  const lines = [`${x.lever} in ${name}: ${event.from} to ${event.to} on ${on}`, `  desk's reason then: ${event.reason}`];
  if (x.stood) {
    const list = (xs) => xs.map((u) => `${u.key} (${u.arm}, ${u.admitted_at ? `admitted ${day(ms(u.admitted_at))}` : u.why})`).join(', ');
    const arms = (by) => Object.entries(by).map(([a, n]) => `    ${a}: ${n.mature} mature, ${n.accepted} accepted, ${n.not_accepted} not accepted, ${n.pending} pending`);
    lines.push(`  as it stood on ${on} (accepted: merged within ${ACCEPT_DAYS} days of admission):`, ...arms(x.stood));
    const left = Object.entries(x.left_out);
    if (left.length) lines.push(`    left out: ${left.map(([why, n]) => `${n} ${why}`).join(', ')}`);
    if (x.unknown.length) lines.push(`    unknown, no dated history: ${list(x.unknown)}`);
    lines.push(`  later outcomes, learned after ${on}, of the tickets pending that day:`, ...arms(x.later));
    if (x.later_unknown.length) lines.push(`    unknown, no later outcome recorded: ${list(x.later_unknown)}`);  }
  lines.push(`  result: ${x.result}${x.arm ? ` (${x.arm} against ${x.baseline})` : ''}: ${x.why}`);
  return lines;
}

if (isMain(import.meta.url, process.argv[1])) {
  const wanted = process.argv.slice(2);
  if (wanted.some((l) => !Object.hasOwn(REGISTRY, l))) { console.error('usage: levers-replay.mjs [<lever> …]'); process.exit(2); }
  let found = 0;
  try {
    for (const { slug, ghRepo } of E.configuredRepos()) {
      const { events, bad } = read(slug);
      if (bad.length) console.log(`note: line ${bad.map((b) => b.line).join(', ')} of ${slug}'s lever log does not parse, so a ticket or revert it names is missing here`);
      const reverts = acceptanceReverts(events).filter((e) => !wanted.length || wanted.includes(e.lever));
      if (!reverts.length) continue;
      const state = join(autopilotRoot(), slug);
      const evals = readJsonl(evalsFile(state)).rows;
      const history = historyOf(state, evals, new Set(events.filter((e) => e.kind === 'assign').map((e) => e.ticket)));
      for (const event of reverts) {
        found += 1;
        console.log(`${replayLines(replay({ state, event, events, evals, history }), event, (ghRepo ?? slug).split('/').pop()).join('\n')}\n`);
      }
    }
  } catch (e) { console.error(`levers-replay: ${e.message}`); process.exit(1); }
  console.log(found ? 'read only: nothing written' : 'no lever was reverted on acceptance');
}
