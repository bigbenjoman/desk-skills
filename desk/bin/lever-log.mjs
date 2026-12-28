// A repo's lever log: every lever action, automatic or by hand, as one JSON line in
// ~/.desk-autopilot/<slug>/levers.jsonl. It sits in the repo's own state folder, not a batch's, so it
// outlives queue archiving. Every event shares one envelope; `kind` and `reason_code` come from closed
// lists, and `reason` is the actor's own sentence, stored as written.
//
//   import { append, read } from './lever-log.mjs'
//   append(slug, { lever, kind, actor, reason_code, reason, ... })  -> the event as written
//   appendWith(slug, () => event | null)                            -> the event as written, or null
//   read(slug, { kinds, since })                                    -> { events, bad: [{ line, error }] }
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { batchPaths, SAFE_ID } from './desk-env.mjs';
import { withDirLock } from './dir-lock.mjs';
import { KEPT_STATES, REGISTRY, REASON_CODES, stopsArms } from './lever-registry.mjs';

export const VERSION = 1;
export const KINDS = Object.freeze(['assign', 'transition', 'trip', 'ramp', 'override', 'freeze', 'thaw', 'row_change', 'fp_reset', 'evidence_incomplete', 'audit', 'audit_deferred', 'needs_you', 'pair', 'recount', 'arm_stop', 'arm_clear', 'replay', 'approval']);
// The kinds that change one lever's state, and whether `e` is such a change (of `lever`, when given).
export const STATE_KINDS = Object.freeze(['transition', 'override', 'trip']);
export const isStateChange = (e, lever) => STATE_KINDS.includes(e?.kind) && e.to != null && (lever === undefined || e.lever === lever);
// The actor of Ben's own calls (a transition by hand has no evaluation or evidence file behind it), and
// the latest state changes `levers undo` reverses: his own override, or desk's keep (a transition into a
// kept state).
export const BY_HAND = 'ben';
export const byHand = (e) => e?.kind === 'override' && e.actor === BY_HAND;
export const keptByDesk = (e) => e?.kind === 'transition' && KEPT_STATES.includes(e.to);
export const undoable = (e) => byHand(e) || keptByDesk(e);
// Kinds that may name no lever: those acting on every lever in the repo or on the machine, a ticket's
// assignment across every lever, an item about the whole repo, a pair trial's state change (its
// `levers` names the two), and a recount of every lever's evidence.
const NO_LEVER = Object.freeze(['freeze', 'thaw', 'row_change', 'assign', 'needs_you', 'pair', 'recount']);
// Kinds that act on the machine rather than one repo: their `repo` is `*` in whichever log holds them.
const MACHINE_WIDE = Object.freeze(['freeze', 'thaw']);

export class LeverLogError extends Error {}

export function logFile(slug) {
  if (typeof slug !== 'string' || !SAFE_ID.test(slug) || slug.includes('..')) throw new LeverLogError(`lever-log: "${slug}" is not a repo slug`);
  return join(batchPaths(slug).state, 'levers.jsonl');
}

const text = (v) => typeof v === 'string' && v.trim() !== '';

// Throws LeverLogError naming the first thing wrong with the event: kind, then reason code, then the
// fields that kind needs.
function check(event, registry = REGISTRY) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new LeverLogError('lever-log: an event is an object');
  const { kind, reason_code: code } = event;
  if (!KINDS.includes(kind)) throw new LeverLogError(`lever-log: kind "${kind}" is not one of ${KINDS.join(', ')}`);
  if (!Object.hasOwn(REASON_CODES, code)) throw new LeverLogError(`lever-log: reason_code "${code}" is not in the closed list (lever-registry.mjs REASON_CODES)`);
  const need = (key) => { if (!text(event[key])) throw new LeverLogError(`lever-log: a ${kind} event needs "${key}"`); };
  need('actor');
  need('reason');
  // A pair trial's own events name the pair's two levers in `levers`: a `pair` state change, and a
  // ramp that carries `pair` (its key) in place of `lever`.
  const pairOf = kind === 'pair' || (kind === 'ramp' && event.pair != null && event.lever == null);
  if (pairOf) {
    const ls = event.levers;
    if (!Array.isArray(ls) || ls.length !== 2 || ls[0] === ls[1] || ls.some((l) => !Object.hasOwn(registry, l))) throw new LeverLogError(`lever-log: a ${kind} event for a pair needs "levers", two different registry levers`);
    if (kind === 'pair') { need('from'); need('to'); }
  } else if (!NO_LEVER.includes(kind) || event.lever != null) {
    need('lever');
    if (!Object.hasOwn(registry, event.lever)) throw new LeverLogError(`lever-log: lever "${event.lever}" is not declared in the lever registry`);
  }
  if (kind === 'transition') {
    need('from');
    need('to');
    if (event.actor !== BY_HAND) { need('eval_id'); need('evidence_file'); }
  }
  // An override sets the lever by hand to `value`, on or off (lever-changes.mjs), or for a lever with
  // more than two arms one of its values.
  if (kind === 'override') {
    need('to');
    const values = registry[event.lever]?.values;
    if (event.to === 'overridden' && !(values ?? ['on', 'off']).includes(event.value)) {
      throw new LeverLogError(`lever-log: an override to overridden needs "value", ${values ? `one of ${event.lever}'s values (${values.join(', ')})` : 'on or off'}`);
    }
  }
  // A trip is a revert with no evaluation behind it: the ticket and the record that tripped it stand in.
  if (kind === 'trip') {
    for (const key of ['from', 'to', 'ticket', 'evidence_file']) need(key);
    if (!Number.isInteger(event.evidence_line) || event.evidence_line < 1) throw new LeverLogError('lever-log: a trip event needs "evidence_line", the triggering record\'s 1-based line');
  }
  // An arm stop, and Ben's clearing of one, name an arm of a lever that stops arms alone: one of its
  // values but the baseline.
  if (kind === 'arm_stop' || kind === 'arm_clear') {
    need('arm');
    const l = registry[event.lever];
    if (!stopsArms(l) || event.arm === l.baseline || !l.values.includes(event.arm)) {
      throw new LeverLogError(`lever-log: an ${kind} event needs "arm", one of the values but the baseline of a lever that stops arms alone`);
    }
  }
  // A reviewer's replay on two models, and Ben's approval of the value it was run for (light-reviewers.mjs).
  if (kind === 'replay' || kind === 'approval') {
    if (!registry[event.lever].values?.includes(event.value)) throw new LeverLogError(`lever-log: a ${kind} event needs "value", one of ${event.lever}'s values`);
    if (kind === 'approval' && event.actor !== BY_HAND) throw new LeverLogError(`lever-log: an approval is ${BY_HAND}'s own, not ${event.actor}'s`);
    if (kind === 'replay') {
      for (const key of ['reviewer', 'instructions', 'effort', 'refuter', 'evidence_file']) need(key);
      if (typeof event.passed !== 'boolean') throw new LeverLogError('lever-log: a replay event needs "passed", true or false');
    }
  }
  if (event.at != null && Number.isNaN(Date.parse(event.at))) throw new LeverLogError(`lever-log: at "${event.at}" is not a date`);
}

const LOCK_WAIT_MS = 10_000;

// Checks the event and appends it as one line, with `v`, `id`, `repo` (`*` for a machine-wide kind)
// and (unless given) `at` filled in. Throws LeverLogError, writing nothing, on an event that fails the
// check. `registry` is the lever registry the check reads (lever-registry.mjs REGISTRY).
export function append(slug, event, { registry = REGISTRY } = {}) {
  check(event, registry);
  return appendWith(slug, () => event, { registry });
}

// As append, but `build()` runs under the log's lock and returns the event, or null to write nothing
// (append then returns null). A caller that decides from what the log already holds reads it there,
// so two callers deciding at once cannot both append. `build()` may return an array of events: each is
// checked before any is written, and all are written in one append (-> the lines, in order).
export function appendWith(slug, build, { registry = REGISTRY } = {}) {
  const file = logFile(slug);
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  return withDirLock(lock, () => {
    const built = build();
    if (built == null) return null;
    const events = Array.isArray(built) ? built : [built];
    for (const event of events) check(event, registry);
    const lines = events.map(({ v, id, repo, at, ...rest }) => ({ v: VERSION, id: randomUUID(), at: at ?? new Date().toISOString(), repo: MACHINE_WIDE.includes(rest.kind) ? '*' : slug, ...rest }));
    appendFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    return Array.isArray(built) ? lines : lines[0];
  }, {
    waitMs: LOCK_WAIT_MS,
    pollMs: 20,
    timeout: (pid) => new LeverLogError(`lever-log: ${lock} is held by pid ${pid ?? '?'} past the ${LOCK_WAIT_MS / 1000}s wait: nothing was written`),
  });
}

// The time an event written now carries: `at` (an ISO string or a Date), never earlier than the
// latest of `events`. The log is read in time order, so an event stamped before one already written
// (a trip under the same lock) would replay first and be undone.
export function stampAfter(events, at = new Date()) {
  const last = Math.max(-Infinity, ...events.map((e) => Date.parse(e.at)).filter(Number.isFinite));
  const t = at instanceof Date ? at.getTime() : Date.parse(at);
  return new Date(Math.max(t, last)).toISOString();
}

// As appendWith, for an event decided from what the log holds: `build(events)` runs under the lock on
// the log's events and returns the event (or an array of them), null to write nothing, or { why } to refuse. A log with an
// unreadable line is refused before `build` runs: admission reads it as no log at all, so an override
// written there would never pin. -> { event: the event as written, or null; why: the refusal, or null }
export function appendChecked(slug, build, { registry = REGISTRY } = {}) {
  let why = null;
  const event = appendWith(slug, () => {
    const log = read(slug);
    if (log.bad.length) {
      why = `${slug}'s lever log has ${log.bad.length} unreadable line(s) (line ${log.bad.map((b) => b.line).join(', ')}), so admission would not read it: repair the log first`;
      return null;
    }
    const r = build(log.events);
    if (r?.why) { why = r.why; return null; }
    return r;
  }, { registry });
  return { event, why };
}

// What spends a needs-you event `item`: a later change to its lever, or to any lever for an item that
// names none. An item about a pair trial (its `pair`) is spent only by a later `pair` event of that pair,
// Ben's answer: while a lever change has moved the pair off it, it is hidden instead (levers-auto.mjs
// pairAsked), so an undo that puts the pair back asks again. The levers view lists an item until one
// follows it; levers undo relists the ones a decision it reverses spent.
// A recount's ask about a trial it would empty is spent too by a recount that accepts the reset, and the
// ask about a lever with every arm stopped by Ben clearing one of them.
const SPENDS = Object.freeze(['transition', 'override', 'thaw', 'trip']);
export const spendsNeedsYou = (item, later) => (item.pair != null
  ? later.kind === 'pair' && later.pair === item.pair
  : (SPENDS.includes(later.kind) && (item.lever == null || later.lever === item.lever))
    || (item.reason_code === 'recount_review' && item.lever_state === 'trial' && later.kind === 'recount' && later.accept_reset === true)
    || (item.reason_code === 'arms_all_stopped' && later.kind === 'arm_clear' && later.lever === item.lever));

// The log's events, oldest first, narrowed to `kinds` and to those at or after `since` when given. A
// line that does not parse as an event is skipped and named in `bad` by its 1-based line number.
export function read(slug, { kinds, since } = {}) {
  let body = '';
  try { body = readFileSync(logFile(slug), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const from = since == null ? null : Date.parse(since);
  if (Number.isNaN(from)) throw new LeverLogError(`lever-log: since "${since}" is not a date`);
  const events = [];
  const bad = [];
  body.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    let e;
    try { e = JSON.parse(raw); } catch (err) { bad.push({ line: i + 1, error: err.message }); return; }
    if (!e || typeof e !== 'object' || Array.isArray(e) || !KINDS.includes(e.kind) || Number.isNaN(Date.parse(e.at))) {
      bad.push({ line: i + 1, error: 'not a lever log event' });
      return;
    }
    if (kinds && !kinds.includes(e.kind)) return;
    if (from != null && Date.parse(e.at) < from) return;
    events.push(e);
  });
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { events, bad };
}
