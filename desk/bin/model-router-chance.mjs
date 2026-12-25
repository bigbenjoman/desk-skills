// The measured chance that a route passes Desk's gate: of this repo's finished tickets whose first attempt
// ran on it, the share whose first attempt was accepted, by kind of work and difficulty. It reads and
// prints; no start reads it, so it changes nothing that runs.
//
// A finished ticket has merged (the merge log) or ended without merging (model-router-evidence.mjs
// ticketOutcomes), and counts once, dated when it did. Its attempts are model-router-evidence.mjs
// attemptEvidence's up to its first merge, and its first attempt is its first start with the sessions that
// carried it on: the one after a session that handed off or parked on its own question, or that replaced
// one cut short. A start after any other ending (failed, stalled, done and sent back) is another attempt.
// It was accepted where the ticket merged with no other attempt and no fix try that could change code.
//
// An attempt cut short by a usage limit, an outage or the machine (stopCause), or never started, is left
// out and counted by cause. A finished ticket is left out, and counted by reason (LEFT_OUT), where its first
// attempt cannot be judged or placed on one route.
//
// A route is model-router.mjs routeId's: the provider, harness and effort the first start recorded, the
// effort `default` where it passed none, and the model its sessions' init events proved, or a Codex session's
// own log named, as it has no init event (attemptEvidence's `observed_model`). The kind of work and
// the difficulty are the issue type and size band of the projection on its launch line, `unknown` where it
// has none.
//
// Fewer tickets than the minimum is an unknown chance, never a default or a public score. A public coding
// score is only ever set beside the chance. The minimum and the window are model-router.json's optional block:
//   "chance": {"min_tickets": 20, "window_days": 90}
//
//   node model-router-chance.mjs [--scores <scores.json>] [--json]
//       every route, kind and difficulty with a finished ticket in the window. The public score is this
//       computer's Models snapshot's (storedScores), or for a model scores.json names, that file's:
//       {"<model>": {"value": <n>, "source": "<name>", "date": "<ISO date>"}}
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readQueue } from './batch-state.mjs';
import { ghRepo, queueFile, stateDir } from './desk-env.mjs';
import { legacyIdentity } from './launched-model.mjs';
import { readLog } from './merge-log.mjs';
import { only, plain, settingsPath } from './model-router-classify.mjs';
import { NO_CODE, UNKNOWN, attemptEvidence, launchKeys, ticketOutcomes } from './model-router-evidence.mjs';
import { parseRoute, routeId } from './model-router.mjs';
import { readBenchmarks } from './models-benchmarks.mjs';
import { sessionOwner } from './models-owner.mjs';
import { readModels } from './models-store.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { ledgerTarget } from './queue-ledger.mjs';
import { attemptOutcomes, readUsageLog, runnerOf } from './usage-ledger.mjs';
import { usageDir } from './usage-pace.mjs';

export const DEFAULTS = Object.freeze({ min_tickets: 20, window_days: 90 });
const LEFT_OUT = Object.freeze({
  merge_unrecorded: 'the queue says it merged and the merge log does not say when',
  launch_unrecorded: 'a start of it left no launch evidence',
  no_first_attempt: 'no first attempt ran to its own end',
  end_unrecorded: 'how a session of its first attempt ended was not recorded, and another start came after it',
  model_unconfirmed: 'no init event or Codex session log named the model a session of its first attempt ran on',
  several_models: 'its first attempt ran on more than one model',
  route_unrecorded: 'its first start left no start record',
});
// The stop-row classes (stop-row.mjs) of a session whose work the next start goes on with, where it said so
// itself: one that wrote its handoff and then failed or hung is inferred a handoff, and handed nothing on.
const CARRIED = Object.freeze(['handoff', 'parked']);
const DAY_MS = 86_400_000;
const ms = (iso) => Date.parse(iso ?? '');
const add = (into, k, n = 1) => { into[k] = (into[k] ?? 0) + n; };
const total = (counts) => counts.reduce((sum, c) => { for (const [k, n] of Object.entries(c)) add(sum, k, n); return sum; }, {});

// The minimum and the window in force, DEFAULTS where the settings file does not set them.
//   -> { min_tickets, window_days } | { invalid: 'settings_unreadable' | 'chance' }
export function chanceSettings(dir = usageDir()) {
  const path = settingsPath(dir);
  if (!existsSync(path)) return { ...DEFAULTS };
  let s;
  try { s = JSON.parse(readFileSync(path, 'utf8')); } catch { return { invalid: 'settings_unreadable' }; }
  if (!plain(s)) return { invalid: 'settings_unreadable' };
  if (s.chance === undefined) return { ...DEFAULTS };
  const ok = only(s.chance, Object.keys(DEFAULTS)) && Object.values(s.chance).every((n) => Number.isInteger(n) && n > 0 && n <= 10_000);
  return ok ? { ...DEFAULTS, ...s.chance } : { invalid: 'chance' };
}

// One ticket's result, or null while it is unfinished.
//   attempts  attemptEvidence's, oldest first; outcomes: usage-ledger.mjs attemptOutcomes' answer for them
//   starts    the ticket's start records (phase0-report.mjs spawnRecords)
//   ended     ticketOutcomes' word for it: 'merged', 'not_merged' or undefined
//   -> { ticket, finished, stopped: { <cause>: n }, left } with `left` a LEFT_OUT key, or null beside
//      { route, kind, difficulty, accepted }
export function ticketResult({ ticket, attempts, outcomes, starts, ended }) {
  const merged = [...outcomes.accepted].sort((a, b) => ms(a.at) - ms(b.at))[0] ?? null;
  if (!merged && !ended) return null;
  const its = attempts.filter((a) => !merged || !(ms(a.at) > ms(merged.at)));
  const last = its.at(-1);
  const stopped = {};
  const tries = [];
  // Whether the next start carries the attempt on: null where the last session's end was not recorded. A
  // session cut short leaves it as it was, so the start that replaces it stands in its place.
  let carries = false;
  let unrecorded = false;
  for (const a of its) {
    const cause = a.started ? a.result?.cut : a.outcome;
    if (cause) add(stopped, cause);
    if (!a.started || cause || a.kind === NO_CODE) continue;
    if (tries.length === 1 && carries === null && a.kind !== 'fix') unrecorded = true;
    if (carries && a.kind !== 'fix') tries.at(-1).push(a); else tries.push([a]);
    carries = a.result ? CARRIED.includes(a.result.class) && !a.result.inferred : null;
  }
  const base = { ticket, finished: merged?.at ?? last?.result?.at ?? last?.at ?? null, stopped };
  const leave = (left) => ({ ...base, left });
  if (!merged && ended === 'merged') return leave('merge_unrecorded');
  if (its.some((a) => a.started && !a.decision)) return leave('launch_unrecorded');
  const first = tries[0];
  // A fix try mends an earlier attempt, so it is never a first one.
  if (!first || first[0].kind === 'fix') return leave('no_first_attempt');
  if (unrecorded) return leave('end_unrecorded');
  const models = new Set(first.map((a) => outcomes.attempts.find((o) => o.attempt === a.attempt)?.actual_model ?? a.observed_model ?? null));
  if (models.has(null)) return leave('model_unconfirmed');
  if (models.size > 1) return leave('several_models');
  const start = starts.find((r) => r.session === first[0].session);
  if (!start) return leave('route_unrecorded');
  const provider = runnerOf(start);
  const p = first[0].pilot?.projection;
  return {
    ...base, left: null,
    route: routeId({ provider, model: [...models][0], harness: provider === 'codex' ? 'codex' : 'claude-code', effort: start.effort ?? 'default' }),
    kind: p?.issue_type ?? UNKNOWN, difficulty: p?.size_band ?? UNKNOWN,
    accepted: !!merged && tries.length === 1 && !its.some((a) => a.started && a.kind === 'fix'),
  };
}

// Every finished ticket of a batch's state folder that has launch evidence.  -> [ticketResult's]
//   opts: q (its queue), repo (the slug), ghRepo (its GitHub name), entries (the usage ledger's session
//   lines), merges (the merge log's events)
export function finishedTickets(state, { q, repo, ghRepo: gh, entries, merges }) {
  const ended = ticketOutcomes(q);
  const spawns = spawnRecords(state);
  // A ticket neither the queue nor the merge log says has ended is not read: its logs are the slow part.
  const logged = new Set(merges.filter((m) => m?.event === 'merged').map((m) => m.ticket));
  return launchKeys(state).filter((k) => ended.has(k) || logged.has(k)).flatMap((ticket) => {
    const attempts = attemptEvidence(state, ticket, spawns);
    const outcomes = attemptOutcomes({ repo, ghRepo: gh, ticket, attempts, entries, merges });
    return ticketResult({ ticket, attempts, outcomes, starts: spawns.filter((r) => r.ticket === ticket), ended: ended.get(ticket) }) ?? [];
  });
}

// finishedTickets of the batch whose state folder is `state`, from its own queue and this computer's records.
export function finishedHere(state = stateDir()) {
  const queue = queueFile();
  return finishedTickets(state, { q: readQueue(queue), repo: basename(ledgerTarget(queue).repoDir), ghRepo: ghRepo(), entries: readUsageLog(), merges: readLog() });
}

const inWindow = (results, { window_days: days }, now) => results.filter((r) => ms(r.finished) > now - days * DAY_MS && ms(r.finished) <= now);

// A public coding score as it is set beside a chance, or null: one with no value, source or date is not recorded.
// `effort` is the one it was measured at, where that is known.
export const publicScore = (s) => (plain(s) && Number.isFinite(s.value) && typeof s.source === 'string' && s.source.trim() && Number.isFinite(ms(s.date))
  ? { value: s.value, source: s.source, date: s.date, ...(s.effort ? { effort: s.effort } : {}) } : null);

// The coding index `owner`'s Models snapshot has in force for a route's model (models-benchmarks.mjs effortsOf):
// at the route's effort, else the newest at another.  -> (parseRoute's parts) => publicScore's, or null
export function storedScores(owner, { usage, now = Date.now() } = {}) {
  if (!owner) return () => null;
  const names = readModels(owner, { usage, now });
  const { models, results } = readBenchmarks(owner, { usage, now });
  const resultOf = new Map(Object.values(results).flat().map((r) => [r.id, r]));
  return ({ model, effort }) => {
    const { model_id } = legacyIdentity({ model, at: new Date(now).toISOString() }, names);
    const scored = (models.find((m) => m.id === model_id)?.efforts ?? []).filter((e) => e.coding_index?.value != null)
      .map((e) => ({ value: e.coding_index.value, source: resultOf.get(e.result).source.attribution, date: resultOf.get(e.result).as_of, effort: e.effort }));
    return publicScore(scored.find((s) => s.effort === effort) ?? scored.sort((a, b) => ms(b.date) - ms(a.date))[0]);
  };
}

// The chance of passing for one route, kind of work and difficulty, over finishedTickets' `results`.
//   opts: settings (chanceSettings'), now, score (the model's public score, which changes nothing else)
//   -> { route, kind, difficulty, status: 'measured' | 'unknown', chance: 0..1 | null, tickets, accepted,
//        minimum, from, to (the first and last counted ticket's finish), stopped, public_score }
export function chanceOf(results, { route, kind, difficulty }, { settings = DEFAULTS, now = Date.now(), score = null } = {}) {
  const its = inWindow(results, settings, now).filter((r) => !r.left && r.route === route && r.kind === kind && r.difficulty === difficulty);
  const accepted = its.filter((r) => r.accepted).length;
  const enough = its.length >= settings.min_tickets;
  const dates = its.map((r) => r.finished).sort();
  return {
    route, kind, difficulty, status: enough ? 'measured' : 'unknown', chance: enough ? accepted / its.length : null,
    tickets: its.length, accepted, minimum: settings.min_tickets, from: dates[0] ?? null, to: dates.at(-1) ?? null,
    stopped: total(its.map((r) => r.stopped)), public_score: publicScore(score),
  };
}

// Every chance `results` holds a ticket for, with what the whole window left out. A model `scores` names has
// that score, and any other has `stored`'s (storedScores).
//   -> { settings, tickets, stopped, left_out: { <LEFT_OUT key>: n }, chances: [chanceOf's] }
export function chanceReport(results, { settings = DEFAULTS, now = Date.now(), scores = {}, stored = () => null } = {}) {
  const its = inWindow(results, settings, now);
  const left_out = {};
  for (const r of its) if (r.left) add(left_out, r.left);
  const groups = new Map(its.filter((r) => !r.left).map(({ route, kind, difficulty }) => [`${route} ${kind} ${difficulty}`, { route, kind, difficulty }]));
  const scoreOf = (route) => { const r = parseRoute(route); return !r ? null : Object.hasOwn(scores, r.model) ? scores[r.model] : stored(r); };
  return {
    settings, tickets: its.length, stopped: total(its.map((r) => r.stopped)), left_out,
    chances: [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => chanceOf(results, g, { settings, now, score: scoreOf(g.route) })),
  };
}

// ---- rendering ----------------------------------------------------------------------------------
const day = (iso) => iso.slice(0, 10);
const counts = (o) => Object.entries(o).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
export function renderChance(c) {
  const what = c.status === 'measured' ? `${(100 * c.chance).toFixed(0)}%, ${c.accepted} of ${c.tickets} tickets accepted first time`
    : `unknown, ${c.tickets} of the ${c.minimum} finished tickets it needs`;
  const s = c.public_score;
  return [`${c.route}, ${c.kind}, size ${c.difficulty}: ${what}${c.from ? `, finished ${day(c.from)} to ${day(c.to)}` : ''}`,
    `  attempts left out as stopped: ${counts(c.stopped)}`,
    `  public coding score, not used in the chance: ${s ? `${s.value} (${s.source}, ${s.date}${s.effort ? `, at ${s.effort} effort` : ''})` : 'not recorded'}`];
}
export const renderReport = (r) => [
  `Chance of passing first time, from this repo's tickets finished in the last ${r.settings.window_days} days: ${r.tickets}`,
  ...Object.entries(r.left_out).map(([k, n]) => `  left out, ${n}: ${LEFT_OUT[k]}`), `  attempts left out as stopped: ${counts(r.stopped)}`,
  ...r.chances.flatMap(renderChance),
];

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const args = process.argv.slice(2);
  const usage = () => { console.error('usage: model-router-chance.mjs [--scores <scores.json>] [--json]'); process.exit(2); };
  const die = (m) => { console.error(`model-router-chance: ${m}`); process.exit(1); };
  let json = false, file = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--scores' && args[i + 1]) file = args[++i];
    else usage();
  }
  const settings = chanceSettings();
  if (settings.invalid) die(`${settingsPath()} is not usable: ${settings.invalid}`);
  try {
    const scores = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
    if (!plain(scores)) die(`${file} is not an object of scores by model`);
    const r = chanceReport(finishedHere(), { settings, scores, stored: storedScores(sessionOwner().owner) });
    console.log(json ? JSON.stringify(r, null, 2) : renderReport(r).join('\n'));
  } catch (e) { die(e.message); }
}
