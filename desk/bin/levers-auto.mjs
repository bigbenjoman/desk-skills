#!/usr/bin/env node
// The levers controller's assignment: in a repo whose levers row reads `auto`, each ticket is given its
// trial arms when it is admitted, before anything about its outcome is known, and keeps them for life.
// Each low-risk lever on trial is drawn on for half the repo's tickets, independently of the others, by
// randomisation blocked within the repo and the ticket's triage size: every block of four tickets of one
// size has each lever on for exactly two of them. A lever with more than two arms (lever-registry.mjs
// `values`) is drawn one of its values the same way, each value as often as the others in a block, so
// a block then holds the least multiple of four that the value count of every such lever drawn in the
// repo divides; one declared but not on trial there leaves the repo's blocks at four. A ticket
// with no triage size is a block of its own.
//
// A lever's state in a repo is the `to` of its latest transition, override or trip in the repo's lever log
// (lever-log.mjs): off, trial, adopted, settled, reverted, frozen or overridden. With none recorded, a low-risk lever
// the registry has trialled is on trial. An adopted lever stays off for its layer's holdback share of
// tickets for its holdback weeks, recorded as the `holdback` arm, then is on for every ticket; a settled
// one is on; an overridden one is its value; any other state is off. While the machine-wide
// freeze stands, a ticket gets the repo's kept levers and no arm. A lever the row names is on whatever
// its state, and a lever whose repo preconditions fail is off.
//
// The quality-risk layer is exclusive: a ticket carries at most one quality-risk lever, or a pair proven
// together. Each quality-risk trial (a lever on trial, or a pair trial) reaches its exposure share of
// the repo's tickets, starting at the layer's first ramp share and stepping to the next once
// `step_after` tickets have carried it at the current one with no hard trip, each step one `ramp` event
// in the lever log. A ticket drawn on for none of them is the `off` arm of every one, and carries the
// repo's kept quality-risk lever: one of them, at random, while two are kept and not yet proven
// together. A ticket is drawn on for a quality-risk trial only while the tickets in flight carrying an
// unproven quality-risk lever, this one counted, stay within 30% (`cap`) of the tickets in flight, this
// one counted; so with fewer than three others in flight, none is. A quality-risk lever with more than
// two arms has its values for arms: drawn on, a ticket carries one of its values but the baseline, each
// as likely, and its off arm is the baseline. A worker model lever is balanced instead (balancedArm): the
// exposure share and the cap decide only whether a ticket enters its trial, one that enters draws the arm,
// its baseline included, with the fewest tickets of its size band on this machine among those this machine
// can run and that are not held, and one that does not enter draws no arm. Two quality-risk levers kept alone, past their holdbacks, are tried as a
// pair: the pair's `on` arm carries both, its `off` arm the kept set as it stands. A pair's state is
// its latest `pair` event for that trial (levers-evaluate.mjs writes them): adopted or settled is the
// repo's default, both on; reverted ends the trial with the levers kept alone.
//
// The draw rules. A quality-risk lever is on trial in a repo only while its levers row names it
// `trial:<lever>` beside `auto`: `auto` alone enrols none. A valued lever named `trial:<lever>=<arm>,…`
// draws its baseline and those arms alone, low-risk or quality-risk, under a trial id naming them
// (trialId), and a ticket that runs in the cloud draws none of a lever needing local workers, its pin
// saying why under `drew_none` (finder-model's: its review runs in the cloud). The instrument rule: a ticket never carries a
// finder lever's arm beside a worker lever's (instrumentRule). While the codex trial runs in a repo, no
// worker model lever is drawn there, and the assign event says so under `barred`. A model lever that
// moves one stage's start alone (text-model: lever-registry.mjs startScoped) is exclusive only against
// another on that start: it is drawn apart from the exclusive levers, so a ticket may carry it beside one
// of them, or a pair, counted once under the cap. A lever may declare the
// factorial layer (lever-registry.mjs): it is drawn beside the exclusive layer, at its share, under that
// layer's own in-flight cap. A band-scoped lever (`bands`) draws only tickets of those triage sizes, at its
// fixed `share` where it declares one, which never ramps. A ticket dropped and admitted again with the
// same key keeps its earlier draw (keptDraw). A hold for harm rolls back the tickets in flight on the held
// lever's arm at their next start (rollbackPin, run by spawn-worker.sh). A worker model lever's arm
// stopped for harm alone (armStops) is drawn by no ticket until Ben clears it, and its tickets in flight
// roll back the same way; with every arm but the baseline stopped, its tickets run on the baseline.
//
// A valued lever is in the set on any value but its baseline, and the pin's `values` names the value
// each valued lever runs on: its arm on trial, its adopted value while kept or on its holdback's
// adopted arm, the value it was set to by hand, else its baseline; one off in the repo carries none.
// One kept or set by hand with no value recorded refuses the draw, with a needs-you item naming it,
// rather than run on the baseline; one the row names is left out of the pin, with a warning, since the
// row names no value.
//
// A low-risk lever's values it names `after_evaluation` (lever-registry.mjs) are drawn only once it has an
// evaluation on record in the repo (its lever-evals.jsonl): until then each ticket is drawn one of its
// other values, its block sized by those alone, and the assign event names the held values under
// `held` with why. A levers row naming a valued lever with a `row_value` pins it on that value.
//
// A value naming an endpoint model (bench-gate.mjs) is drawn only once its bench row has passed: until
// then no ticket is drawn on it, and a lever with no other value to draw puts every ticket on its off
// arm. One that has passed but whose allowance guard says the window is spent, or whose endpoint a
// worker could not start on (its key file missing or open to others), drawn, kept or set by hand, runs
// on the baseline instead, and the assign event names it under `fallbacks` with why. Each draw of its
// trial also names, under `undrawn`, every value no ticket here can run on (its bench row not passed, or no
// login or key for its provider), with why. A repo that codes on a Codex or OpenCode Go subscription
// starts its workers on that subscription's model, so no other worker model is drawn there.
//
// The pin is the queue ticket's `levers: { set, arms, trial_ids, fp, block, at }`, with `values` where
// it carries a valued lever (lever-pin.mjs); one
// `assign` event in the lever log records the same draw, so exposure outlives the queue. A repo whose
// row has no `auto` gets the row's set and no arm. A lever log that cannot be read, or holds a line that
// does not parse, gets the row's set too, and one `needs_you` event says the repo cannot be assigned;
// where the log cannot be read as far as that event, the levers view raises the same item itself.
//
//   import { assignPin, leverStatesIn } from './levers-auto.mjs'
//   node levers-auto.mjs assign <TICKET>   pins a queued ticket that has no pin and prints the pin;
//                                          a ticket already pinned is left as it is
//   node levers-auto.mjs evaluate          the daily adopt, revert or hold of each lever on trial, if
//                                          today's has not run (levers-evaluate.mjs)
//   node levers-auto.mjs rollback <TICKET> rolls a queued ticket's pin back off any lever held for harm
//                                          since it was drawn, recording it on the pin (rollbackPin)
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { isMain } from './is-main.mjs';
import { leverStates, leversFrozen, queueFile, repoSlug, stateDir, subscriptionsPath, thisRepoSubscription, SAFE_ID } from './desk-env.mjs';
import { MODEL_LEGACY_ON, legacyModelValue } from './config-schema.mjs';
import { REGISTRY, KEPT_STATES, leverFingerprints, preconditions, repoValues, unassignableText, isValued, armOn, heldValues, leverEvaluated, inBand, notDrawing, startScoped, stopsArms, trialArms, trialValues, LIGHT_VALUE } from './lever-registry.mjs';
import { workerModelMoved } from './launched-model.mjs';
import { appendWith, isStateChange, logFile, read, spendsNeedsYou } from './lever-log.mjs';
import { pinAtAdmission } from './lever-pin.mjs';
import { readQueue } from './batch-state.mjs';
import { listBatches, repoTickets } from './batches.mjs';
import { SIZES, sizeOf } from './desk-q-eta.mjs';
import { lock, unlock } from './dir-lock.mjs';
import { writeQueueFile } from './queue-store.mjs';
import { endpointGate, isEndpointModel } from './bench-gate.mjs';
import { workerEndpoint } from './worker-endpoint.mjs';
import { SHORT_KIND, readSubscriptions, repoSubscription } from './logins.mjs';
import { lightWhy } from './light-reviewers.mjs';

export const STATES = Object.freeze(['off', 'trial', 'adopted', 'settled', 'reverted', 'frozen', 'overridden']);
export const BLOCK_SIZE = 4;
const ON_OFF = Object.freeze(['on', 'off']);
// The tickets in a block: BLOCK_SIZE, or its least multiple that the value count of each valued lever
// drawn here (`drawn`, the registry entries of those on trial in this repo) divides, so every value is
// drawn equally often in a full block. A valued lever declared but not drawn here leaves it at four.
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const blockSizeOf = (drawn) => drawn.reduce((n, l) => (n * l.values.length) / gcd(n, l.values.length), BLOCK_SIZE);
export const ACTOR = 'levers-auto';
// A lever with more than two arms kept or set by hand with no value of its own: the draw is refused
// rather than run on the baseline, and the repo gets a needs-you item naming the lever.
class ValueMissing extends Error {
  constructor(lever, message) { super(message); this.lever = lever; }
}
const WEEK_MS = 7 * 24 * 3_600_000;

// A uniform draw in [0, 1) from the system's random source.
const systemRandom = () => randomBytes(4).readUInt32LE(0) / 2 ** 32;

// Each registry lever's state in a repo, from its lever log's events (oldest first):
//   -> { <lever>: { state, at, id, value? } }, `at` and `id` those of the event that set it, null with
//   none. A kept lever carries the `value` its adopt chose, where the event names one (a lever with
//   more than two arms), through to settled. An overridden lever (lever-changes.mjs) carries the `value`,
//   `on` or `off` (one of its values, for a lever with more than two), it was set to. An
//   override whose `to` is `on` or `off` with that same `value` (levers.mjs decide) is overridden to it;
//   one with no value (levers.mjs undo, back to a plain state) is that state. An override carrying
//   `restores: { id, at }` (levers.mjs undo) takes the restored state's `id` and `at`, so a trial keeps its
//   trial id and an adopt its holdback start.
export function leverStatesIn(events, registry = REGISTRY) {
  const out = {};
  for (const [name, l] of Object.entries(registry)) {
    out[name] = { state: l.trialled ? 'trial' : 'off', at: null, id: null };
  }
  for (const e of events) {
    if (!isStateChange(e) || !Object.hasOwn(out, e.lever)) continue;
    const pinned = e.kind === 'override' && (e.to === 'on' || e.to === 'off') && e.value === e.to;
    // A lever the registry does not trial (the ledger) is never on trial, whatever the log says.
    const state = pinned ? 'overridden' : STATES.includes(e.to) && !(e.to === 'trial' && !registry[e.lever].trialled) ? e.to : 'off';
    // A model lever's event from when it had two arms names `on` or `off`, or (an adopt) no value: the
    // model its on arm meant, or its baseline.
    const legacy = Object.hasOwn(MODEL_LEGACY_ON, e.lever);
    const value = legacyModelValue(e.lever, pinned ? e.to : e.value);
    const from = e.kind === 'override' && e.restores && typeof e.restores === 'object' ? e.restores : { at: e.at, id: e.id };
    // A value carries from adopted to settled with no event naming it again.
    const keptValue = typeof value === 'string' ? value : KEPT_STATES.includes(out[e.lever].state) ? out[e.lever].value
      : legacy && KEPT_STATES.includes(state) ? MODEL_LEGACY_ON[e.lever] : undefined;
    const kept = KEPT_STATES.includes(state) && isValued(registry[e.lever]) && keptValue ? { value: keptValue } : {};
    // An overridden lever with more than two arms carries the value it was set to, or none where the
    // override named no value of its own (the draw refuses it then). A row_set lever's `on` or `off`
    // override from when it had two arms keeps which it was as `legacy`, which the draw reads as the
    // row reads it.
    // The arm such an override named: `to` where levers decide pinned it (`to` and `value` both on or
    // off), `value` where the digest set it (`to: overridden`, lever-changes.mjs overrideEvent).
    const vals = registry[e.lever].values;
    const legacyArm = pinned ? e.to : e.kind === 'override' && e.to === 'overridden' && (e.value === 'on' || e.value === 'off') ? e.value : null;
    const overridden = vals ? (vals.includes(value) ? { value } : legacyArm && registry[e.lever].row_set ? { legacy: legacyArm } : {})
      : { value: value === 'on' ? 'on' : 'off' };
    out[e.lever] = { state, at: from.at ?? null, id: from.id ?? null, ...(state === 'overridden' ? overridden : kept) };
  }
  return out;
}

// What a lever no ticket draws was set to by hand in this repo: { slug, value, id }, `id` the event that set
// it, or null at its baseline. Throws where the lever log cannot be read whole.
export function setByHand(lever) {
  if (leverStates({}).states[lever] !== 'auto') return null;
  const slug = repoSlug();
  const log = read(slug);
  if (log.bad.length) throw new Error(`line ${log.bad[0].line} of its lever log does not parse`);
  const s = leverStatesIn(log.events)[lever];
  return s.state === 'overridden' && s.value && s.value !== REGISTRY[lever].baseline ? { slug, value: s.value, id: s.id } : null;
}

// The size a ticket is blocked by: its triage size on desk's scale, or null.
const blockSize = (size) => {
  const s = String(size ?? '').trim().toUpperCase();
  return SIZES.includes(s) ? s : null;
};

// The block the next ticket of `size` joins, from the repo's earlier assign events: the latest block
// of that size while it has fewer than `n` members and every member `fits` it, else the next one. A
// member drawn before a lever on trial had its values (its arm not one of them) does not fit, so the
// first block drawn with the values starts empty and can balance.
//   -> { id, members: [assign event] }
function nextBlock(slug, key, size, assigns, n = BLOCK_SIZE, fits = () => true) {
  if (!size) return { id: `${slug}/unsized/${key}`, members: [] };
  const sized = assigns.filter((e) => e.size === size && typeof e.block === 'string');
  const last = sized.at(-1)?.block;
  const members = last ? sized.filter((e) => e.block === last) : [];
  if (last && members.length < n && members.every(fits)) return { id: last, members };
  const next = last ? Number(last.split('/').pop()) + 1 : 1;
  return { id: `${slug}/${size}/${Number.isFinite(next) ? next : sized.length + 1}`, members: [] };
}

// One arm of `arms` (on and off, or a valued lever's values) for one lever on trial, so that a block
// of `n` holds each arm n / arms.length times: each drawn in proportion to the places it has left.
function blockedArm(lever, members, random, arms = ON_OFF, n = BLOCK_SIZE) {
  const quota = n / arms.length;
  const left = arms.map((a) => Math.max(0, quota - members.filter((e) => e.arms?.[lever] === a).length));
  const total = left.reduce((x, y) => x + y, 0);
  const u = random();
  let acc = 0;
  for (const [i, a] of arms.entries()) {
    acc += left[i];
    if (u < (total ? acc / total : (i + 1) / arms.length)) return a;
  }
  return arms.at(-1);
}

// The trial a ticket draws a lever's arm under: one per state the lever enters in the repo, and per set
// of arms its row names (`arms`, lever-registry.mjs trialArms), so no evaluation mixes two arm sets.
export const trialId = (slug, lever, s, arms = null) => `${slug}/${lever}/${s.id ?? 'initial'}${arms?.length ? `=${arms.join(',')}` : ''}`;
// The arms a trial id names (trialId's `arms`), or null for one drawn on every value.
export const trialIdArms = (id) => { const m = /^[^/]*\/[^/]*\/[^/=]*=(.+)$/.exec(typeof id === 'string' ? id : ''); return m ? m[1].split(',') : null; };
// Whether trial id `id` is one drawn in the lever's state `s` in the repo, whatever arms its row named:
// a trip, a hold for harm or an audit reads the lever's state, not its arm set.
export const inTrialRun = (id, slug, lever, s) => { const base = trialId(slug, lever, s); return id === base || (typeof id === 'string' && id.startsWith(`${base}=`)); };

// When the holdback of a lever adopted at `adoptedAt` (ms) ends, in ms: the evaluation settles it then.
export const holdbackEnd = (adoptedAt, weeks) => adoptedAt + weeks * WEEK_MS;

// Whether an adopted lever is still in its holdback at `now` (ms): admission draws a holdback arm for it,
// and desk-env levers counts those tickets.
export const inHoldback = (s, l, now) => s.state === 'adopted' && !!s.at && now < holdbackEnd(Date.parse(s.at), l.ramp.holdback_weeks);

// ---- the quality-risk layer ------------------------------------------------------------------------
// The key a pair of levers is known by in a pin's arms and trial ids: the two names, sorted, joined.
export const pairKey = (a, b) => [a, b].sort().join('+');
export const isPairKey = (k) => typeof k === 'string' && k.includes('+');
const QUALITY_KEY = (k, registry) => isPairKey(k) || registry[k]?.layer === 'quality-risk';

// The quality-risk levers a repo's tickets may carry, from its row `states`, its config `values` and
// its lever states `byLever`: those on trial, and those kept (adopted or settled), in registry order.
// With `values` null the preconditions are not read (the evaluation weighs what tickets drew). `trial`
// is the levers the row enrols (`trial:<lever>`, desk-env leverStates): one on trial and not named
// there is not drawn, so turning on `auto` enrols no quality-risk lever by itself. Left undefined, every
// lever on trial counts (a caller reading what tickets already drew).
function qualityLevers({ states, values, byLever, registry, trial }) {
  const out = { trial: [], kept: [] };
  for (const [name, l] of Object.entries(registry)) {
    if (l.layer !== 'quality-risk' || !l.trialled || states?.[name] !== 'auto') continue;
    if (values && !preconditions(name, values, registry).eligible) continue;
    const s = byLever[name];
    if (s.state === 'trial') { if (!notDrawing(l, s.state, trial)) out.trial.push(name); }
    else if (KEPT_STATES.includes(s.state)) out.kept.push(name);
  }
  return out;
}

// The id of the event that began `lever`'s latest unbroken run of kept states (adopted, then settled),
// so settling an adopted lever does not start its pair trial again. An undo that restores a state
// (levers undo) puts back the run as it stood before the call it undoes, so the pair keeps its trial id.
function keptSince(events, lever) {
  let id = null;
  let kept = false;
  const before = new Map();
  for (const e of events) {
    if (!isStateChange(e, lever)) continue;
    before.set(e.id, { id, kept });
    if (e.kind === 'override' && e.restores && before.has(e.undoes_event)) { ({ id, kept } = before.get(e.undoes_event)); continue; }
    const now = KEPT_STATES.includes(e.to);
    if (now && !kept) id = e.id ?? null;
    kept = now;
  }
  return kept ? id : null;
}

// The pair trial a repo runs, or null: its first two kept quality-risk levers, from the moment both are
// kept; never a start-scoped one (lever-registry.mjs startScoped), which shares a ticket already. Its id names the event each lever was kept from, so a lever reverted and kept again starts a new
// one, and Ben's call to test the pair again (levers decide <repo> <pair> trial: a `pair` event to `trial`
// naming the trial it `restarts`) folds that event's id in, so the trial runs again under a new one.
// `state` is the latest `pair` event's `to` for that id, `trial` with none.
//   -> { key, id, levers, state, at } | null
export function pairTrial({ slug, events, states, values = repoValues(), registry = REGISTRY }) {
  const byLever = leverStatesIn(events, registry);
  const kept = qualityLevers({ states, values, byLever, registry }).kept.filter((n) => !startScoped(registry[n]));
  if (kept.length < 2) return null;
  const [a, b] = kept;
  const key = pairKey(a, b);
  const base = `${slug}/${key}/${keptSince(events, a) ?? 'initial'}+${keptSince(events, b) ?? 'initial'}`;
  let id = base;
  for (const e of events) if (e.kind === 'pair' && e.to === 'trial' && e.restarts === id && e.id) id = `${base}/${e.id}`;
  const last = events.filter((e) => e.kind === 'pair' && e.trial_id === id && e.to != null).at(-1);
  return { key, id, levers: [a, b].sort(), state: last ? last.to : 'trial', at: last?.at ?? null, event_id: last?.id ?? null };
}

// Whether a pair trial's needs-you item (levers-evaluate.mjs raisePairVoided) is Ben's to answer now, `pt`
// the repo's pair trial (pairTrial): the trial it names, still ended. A lever change that moves the pair
// off it (one turned off, another kept ahead of one) hides it, and an undo that puts the pair back shows it.
// A breach held for want of an upper bound (`revert_held_no_bound`), a hold for harm (`held_for_harm`), or an
// audited P0 short of ending the trial (`audit_p0_held`), is asked while its trial still runs.
export const ASKED_RUNNING = Object.freeze(['revert_held_no_bound', 'held_for_harm', 'audit_p0_held']);
export const pairAsked = (item, pt) => pt != null && pt.id === item.trial_id && (pt.state === 'reverted' || (ASKED_RUNNING.includes(item.reason_code) && pt.state === 'trial'));

// Every quality-risk trial running in a repo, singles first in registry order, then the pair. `arms` is
// the arms its row names for each (lever-registry.mjs trialArms), which the trial id carries.
//   -> [{ key, id, levers }]
export function qualityTrials({ slug, events, states, values = repoValues(), registry = REGISTRY, now = Date.now(), trial, arms = {} }) {
  const byLever = leverStatesIn(events, registry);
  const q = qualityLevers({ states, values, byLever, registry, trial });
  const out = q.trial.map((n) => ({ key: n, id: trialId(slug, n, byLever[n], arms[n]), levers: [n] }));
  const p = pairTrial({ slug, events, states, values, registry, now });
  if (p?.state === 'trial') out.push({ key: p.key, id: p.id, levers: p.levers });
  return out;
}

// How many more audited tickets with a P0 a trial needs on the lever's arm than off it to be turned off
// (levers-audit.mjs p0Events). While it leads by that many it is not adopted (levers-evaluate.mjs).
export const P0_MARGIN = 2;

// The blind audits recorded for the trial `id` names, `key` its lever or pair, among audit.jsonl's `rows`
// ([{ rec, line }]), in the order recorded:
//   [{ rec, line, on, own, p0 }]
// `on` is its arm, `own` whether the trial's own sample took it rather than another trial's, and `p0`
// whether it found one. A lever's rows are those of its trial's run, whatever arms its row named
// (inTrialRun), so an earlier trial's are never read. An audit that ended with no findings line measured
// nothing, so it is left out.
export function auditsUnder(rows, { key, id }, registry = REGISTRY) {
  const run = (x) => (typeof x === 'string' ? x.split('=')[0] : null);
  const under = (x) => run(x) != null && run(x) === run(id);
  return rows.flatMap((r) => {
    const own = under(r.rec.trial_id);
    if (!Number.isInteger(r.rec.p0) || (!own && !under(r.rec.trial_ids?.[key]))) return [];
    const a = r.rec.arms?.[key];
    return [{ ...r, on: a == null ? r.rec.arm === 'on' : armOn(registry[key], a), own, p0: r.rec.p0 > 0 }];
  });
}

// Weighs a trial's audits (auditsUnder) in the order they were recorded: its lead is the audited tickets
// with a P0 on the lever's arm less those off it. A ticket counts once however many P0s it had. It is turned
// off at the first audit that leaves the lead at P0_MARGIN or more both over every audit and over as many
// on each side: all the shorter side has, and as many of the longer's, the trial's own sample first. A side
// whose own sample is longer than the other side waits for it. The other trials' audits past that number
// never leave the sides uneven for good: a ticket off one lever is often off several.
//   -> { off: the last on-arm audit with a P0 when it is turned off, or null, lead, p0: { on, off } }
export function weighP0s(audits) {
  const sides = { on: [], off: [] };
  const found = (list) => list.filter((a) => a.p0).length;
  const own = (list) => list.filter((a) => a.own);
  const leadOver = (n) => {
    const some = (list) => [...own(list), ...list.filter((a) => !a.own)].slice(0, n); // cut-ok: a list of audits
    return found(some(sides.on)) - found(some(sides.off));
  };
  const result = (off) => ({ off, lead: leadOver(Infinity), p0: { on: found(sides.on), off: found(sides.off) } });
  let latest = null;
  for (const a of audits) {
    sides[a.on ? 'on' : 'off'].push(a);
    if (a.p0 && a.on) latest = a;
    const n = Math.min(sides.on.length, sides.off.length);
    const even = Math.max(own(sides.on).length, own(sides.off).length) <= n;
    if (even && leadOver(Infinity) >= P0_MARGIN && leadOver(n) >= P0_MARGIN) return result(latest);
  }
  return result(null);
}

// Whether trial `t` ({ key, id }) leads by P0_MARGIN or more over audit.jsonl's records `recs`, so it is not
// adopted while that stands.
export const p0sLead = (recs, t, registry = REGISTRY) => weighP0s(auditsUnder(recs.map((rec) => ({ rec })), t, registry)).lead >= P0_MARGIN;

// The live review trials in a repo beside the finder-model lever's (qualityTrials, `o` its arguments): the
// levers on trial there whose trial changes how a review runs (lever-registry.mjs `review`).
export const reviewTrials = (o) => [...new Set(qualityTrials(o).flatMap((t) => t.levers))].filter((n) => (o.registry ?? REGISTRY)[n].review);

// A quality-risk trial's exposure from the repo's log events: its share now, and how many tickets that
// carried it since it reached that share (its last ramp, or the trial's start) have merged, so ran to
// the end with every hard trip able to fire. `merged` holds the repo's merged ticket keys.
//   -> { share, step, carried }
export function exposureOf(events, trial, ramp, merged = new Set(), registry = REGISTRY) {
  const ramps = events.filter((e) => e.kind === 'ramp' && e.trial_id === trial.id && Number.isFinite(e.to));
  const share = ramps.at(-1)?.to ?? ramp.ramp[0];
  const from = ramps.length ? events.indexOf(ramps.at(-1)) : -1;
  const carried = new Set(events.slice(from + 1).filter((e) => e.kind === 'assign' && armOn(registry[trial.key], e.arms?.[trial.key]) && e.trial_ids?.[trial.key] === trial.id && merged.has(e.ticket)).map((e) => e.ticket)).size;
  return { share, step: ramp.ramp.indexOf(share), carried };
}

// Whether a trip held for Ben's call is open for `lever` in the run of its state `id` (leverStatesIn's
// `id`): the ask is spent only by a state change (lever-log.mjs spendsNeedsYou).
export const tripHeldFor = (events, lever, id) => events.some((e) => e.kind === 'needs_you' && e.reason_code === 'trip_held' && e.lever === lever && (e.from_id ?? null) === (id ?? null));

// Whether trial `t` ({ key, id }) is held for harm (levers-evaluate.mjs `held_for_harm`): a lever's hold
// names its lever and the run of its state, `byLever` the repo's lever states (leverStatesIn); a pair's
// names its trial. Until Ben answers it (lever-log.mjs spendsNeedsYou), a held trial draws no ticket on,
// so no ticket admitted after the hold carries its arm.
//   -> the open hold event, or undefined
export const harmHeld = (events, t, byLever) => events.find((e, i) => e.kind === 'needs_you' && e.reason_code === 'held_for_harm'
  && (isPairKey(t.key) ? e.pair === t.key && e.trial_id === t.id : e.lever === t.key && (e.state_id ?? null) === (byLever[t.key]?.id ?? null))
  && !events.slice(i + 1).some((x) => spendsNeedsYou(e, x)));

// The needs-you event that stopped the triage-model lever's model (triage-lane.mjs) since the lever was last
// set, or undefined: `byLever` the repo's lever states (leverStatesIn).
export const TRIAGE_LEVER = 'triage-model';
export const laneStop = (events, byLever) => events.find((e) => e.kind === 'needs_you' && e.reason_code === 'lane_differences'
  && e.lever === TRIAGE_LEVER && (e.state_id ?? null) === (byLever[TRIAGE_LEVER]?.id ?? null));

// The arms of `lever` (one that stops arms alone, lever-registry.mjs stopsArms) stopped for harm in the
// run of its state in `byLever` (leverStatesIn), each with the `arm_stop` event that stopped it. An arm
// stays stopped until Ben clears it (levers.mjs clear); a change of the lever's state ends every stop.
//   -> Map<arm, event>
export const armStops = (events, lever, byLever) => armEvents(events, lever, byLever, 'arm_stop');
// The latest clear of each arm of `lever` in the run of its state, by a later stop or not. -> Map<arm, event>
export const armClears = (events, lever, byLever) => armEvents(events, lever, byLever, 'arm_clear');
function armEvents(events, lever, byLever, kind) {
  const id = byLever[lever]?.id ?? null;
  const out = new Map();
  for (const e of events) {
    if (e.lever !== lever || (e.state_id ?? null) !== id || !['arm_stop', 'arm_clear'].includes(e.kind)) continue;
    if (e.kind === kind) out.set(e.arm, e);
    else if (kind === 'arm_stop') out.delete(e.arm);
  }
  return out;
}
// A trial's rows (each with its `arm`) less a cleared arm's tickets drawn before its latest clear in
// `clears` (armClears), so that arm's tests count from the clear while every other arm keeps its evidence.
// A ticket is timed by its first `assign` of that arm under the same trial in `events`, since a move or a
// readmission keeps the draw under a fresh admission; with none, by its admission.
export const sinceClears = (rows, clears, events = [], lever = null) => rows.filter((r) => {
  const c = clears.get(r.arm);
  if (!c) return true;
  const drawn = events.find((e) => e.kind === 'assign' && e.ticket === r.key && e.arms?.[lever] === r.arm
    && (e.trial_ids?.[lever] ?? null) === (r.pin?.trial_ids?.[lever] ?? null));
  return Date.parse(drawn?.at ?? r.admitted_at) > Date.parse(c.at);
});

// The next ramp event due among the repo's quality-risk trials, or null: a trial whose `step_after`
// merged tickets at its current share ran with no hard trip steps to the ramp's next share. A hard trip
// reverts its lever (levers-trips.mjs), which ends the trial, so a trial still running has had none.
// A trip held for Ben's call (`trip_held`) leaves the trial running, so a trial holds its share while one
// is open for its lever in the state it runs in.
function rampDue({ slug, key, events, states, values, registry, now, merged, trial, arms }) {
  const byLever = leverStatesIn(events, registry);
  const held = (lever) => tripHeldFor(events, lever, byLever[lever]?.id);
  for (const t of qualityTrials({ slug, events, states, values, registry, trial, arms })) {
    // A lever with a fixed share (lever-registry.mjs `share`) does not ramp.
    if (t.levers.some(held) || registry[t.key]?.share != null) continue;
    const ramp = registry[t.levers[0]].ramp;
    const x = exposureOf(events, t, ramp, merged, registry);
    if (x.step < 0 || x.step >= ramp.ramp.length - 1 || x.carried < ramp.step_after) continue;
    const to = ramp.ramp[x.step + 1];
    const pct = (v) => `${Math.round(v * 100)}%`;
    return {
      kind: 'ramp', ...(isPairKey(t.key) ? { pair: t.key, levers: t.levers } : { lever: t.key }), actor: ACTOR, reason_code: 'ramp_clean',
      at: now.toISOString(), from: x.share, to, trial_id: t.id, ticket: key,
      reason: `${x.carried} merged tickets carried ${t.levers.join(' with ')} at ${pct(x.share)} with no hard trip, so it now reaches ${pct(to)} of ${slug}'s tickets`,
    };
  }
  return null;
}

// Whether a pin carries an unproven quality-risk lever: drawn on for a quality-risk trial; with
// `isKey` another layer's (the factorial one's).
const carriesUnproven = (pin, registry, isKey = QUALITY_KEY) => Object.entries(pin?.arms ?? {}).some(([k, a]) => armOn(registry[k], a) && isKey(k, registry));
const FACTORIAL_KEY = (k, registry) => registry[k]?.layer === 'factorial';
// Whether a ticket may be drawn on for a trial of a layer with an in-flight cap: the tickets in flight
// carrying one of its unproven levers (`isKey`), this one counted, stay within `cap` of those in flight.
const capRoom = (inFlight, registry, cap, isKey) => {
  const live = inFlight.filter((p) => p && typeof p === 'object');
  return (live.filter((p) => carriesUnproven(p, registry, isKey)).length + 1) / (live.length + 1) <= cap;
};

// The codex lever pins the review model: while its trial runs in a repo no worker model lever is drawn
// there, so codex adopts or stops before any worker model draws.
export const REVIEW_LEVER = 'codex';
// The instrument rule: a ticket carries no finder lever's arm beside a worker lever's, so neither arm
// is blurred by the other. Drawn on for one, it has no arm in the others already; drawn on for none, a
// holdback arm keeps its kind, else one kind, at random, keeps its off arms and the other's are dropped.
function instrumentRule(out, registry, random) {
  const ofKind = (m) => Object.keys(out.arms).filter((k) => registry[k]?.model === m);
  const finder = ofKind('finder');
  const worker = ofKind('worker');
  if (!finder.length || !worker.length) return;
  const held = (ks) => ks.some((k) => ['holdback', 'adopted'].includes(out.arms[k]));
  const drop = held(finder) ? worker : held(worker) ? finder : random() < 0.5 ? finder : worker;
  for (const k of drop) { delete out.arms[k]; delete out.trialIds[k]; }
}

// The repo's tickets: the keys of those merged, from every batch with archived tickets and archived
// batches included (batches.mjs repoTickets), so the ramp counts a carrier a pass archived; and the pins
// of those in flight, from the live tickets of the live batches only (not merged or failed), since an
// archived ticket is done, its PR merged or closed, and an archived batch is finished.
// `saved` holds the key of every ticket whose pin a queue holds, so a draw the log records and no queue
// has saved yet is told apart (pendingPins).
//   -> { inFlight: [pin], merged: Set<key>, saved: Set<key> }
export function ticketsOf(slug) {
  const out = { inFlight: [], merged: new Set(), saved: new Set() };
  try {
    for (const t of repoTickets(slug)) {
      if (t?.merged_at) out.merged.add(t.key);
      if (t?.levers != null) out.saved.add(t.key);
    }
    for (const t of repoTickets(slug, listBatches(slug))) {
      if (!t || t.archived_at || t.merged_at || t.state === 'failed' || !t.levers || typeof t.levers !== 'object') continue;
      out.inFlight.push(t.levers);
    }
  } catch { return { inFlight: [], merged: new Set(), saved: new Set() }; }
  return out;
}

// How long a draw the lever log records counts as in flight before any queue has saved its pin. Each
// batch saves its pin under its own queue lock after the draw, so two batches admitting at once would
// otherwise each draw against a count missing the other's; a draw whose queue write failed stops
// counting once this has passed.
export const PENDING_MS = 10 * 60_000;
// The pins of draws written to the log less than PENDING_MS before `now`, or after it, for tickets other
// than `key` that no queue holds yet (`saved`) and that have not merged: the latest assign of each, as a
// pin's arms. A draw stamped after `now` counts: an admission that started later can take the lock first.
export function pendingPins(events, { saved, merged, key, now }) {
  const latest = new Map();
  for (const e of events ?? []) {
    if (e?.kind !== 'assign' || !e.ticket || e.ticket === key) continue;
    const at = Date.parse(e.at);
    if (!(now - at < PENDING_MS) || saved.has(e.ticket) || merged.has(e.ticket)) continue;
    latest.set(e.ticket, { arms: e.arms ?? {} });
  }
  return [...latest.values()];
}

// The values of a lever with more than two arms a ticket may be drawn on: each but its baseline, or the
// arms its row names (`arms`), less an endpoint model still waiting on the bench (bench-gate.mjs) and a
// value waiting on its replay (lightGate).
const onValues = (l, gate, arms) => trialValues(l, arms).filter((v) => v !== l.baseline && !['bench', 'replay'].includes(gate(v)?.kind));
// One of those values, each as likely.
const onValue = (l, random, gate, arms) => {
  const others = onValues(l, gate, arms);
  return others[Math.min(others.length - 1, Math.floor(random() * others.length))];
};

// Why this repo's coding subscription starts no worker on `value`, or null: a Codex or OpenCode Go one starts
// every new session on its own model, and a Claude account no login here is signed in to, or only one
// set off, starts no Claude model (pass/start-login.mjs). One that cannot be read refuses nothing.
export function codingWhy(value, read = () => thisRepoSubscription({ repoSubscription }, readSubscriptions(subscriptionsPath()))) {
  let r = null;
  try { r = read(); } catch { return null; }
  const sub = r.codex ?? r.go ?? null;
  if (!sub && !r.login && (r.email || r.source === 'unknown email') && !isEndpointModel(value)) {
    return `this repo's Claude subscription${r.email ? ` ${r.email}` : ''} has no login on this computer that may start ${value}`;
  }
  if (!sub || (sub.tool !== 'codex' && sub.model === value)) return null;
  return `this repo codes on its ${SHORT_KIND[sub.tool]} subscription ${sub.name}, which starts no worker on ${value}`;
}
// The gate lever `l`'s values are read through: a worker lever's must also be ones the repo's coding
// subscription starts (`coding`, codingWhy).
const gateOf = (l, gate, coding) => (l.model !== 'worker' ? gate : (v) => {
  const why = v === l.baseline ? null : coding(v);
  return why ? { kind: 'provider', why } : gate(v);
});
// The gate `gate` with the finder-model lever's sonnet-light value refused, with why, until its replay passed
// and Ben approved it, and while another review trial is live (light-reviewers.mjs).
export const lightGate = (gate, { events, ...o }) => {
  let why;
  return (v) => {
    if (v !== LIGHT_VALUE) return gate(v);
    if (why === undefined) why = lightWhy(events, reviewTrials({ events, ...o }));
    return why ? { kind: 'replay', why } : null;
  };
};
// The refusals that stand until something on this computer changes, unlike a spent allowance.
const STANDING = Object.freeze(['bench', 'endpoint', 'provider', 'replay']);

// A worker model lever's draw is balanced: a ticket that enters its trial, by its exposure share under the
// in-flight cap, draws whichever of its arms this machine can run and that are not held, its baseline
// among them, has the fewest tickets of the ticket's size band drawn under the trial on this machine, one
// of the fewest at random. A ticket that does not enter draws no arm and runs on the baseline. An arm the
// gate refuses for good here (STANDING) is not eligible; one it refuses for now (a spent allowance), or
// one stopped for harm (armStops), is held.
const balanced = (l) => l?.model === 'worker';
// Each such arm of lever `l` (its trial's `arms`), `stopped` those stopped for harm:
//   -> { eligible: [arm], held: { values, why } | null }
function balancedArms(l, gate, arms, stopped = new Map()) {
  const eligible = [], held = [], why = [];
  for (const v of trialValues(l, arms)) {
    if (stopped.has(v)) { held.push(v); why.push(`${l.name} draws no ticket on ${v}: it is stopped for harm until you clear it (levers clear)`); continue; }
    const g = v === l.baseline ? null : gate(v);
    if (!g) eligible.push(v);
    else if (!STANDING.includes(g.kind)) { held.push(v); why.push(`${l.name} draws no ticket on ${v} here: ${g.why}`); }
  }
  return { eligible, held: held.length ? { values: held, why: why.join('; ') } : null };
}
// The arm of `eligible` drawn fewest times under `trial` among the repo's assign events for tickets of
// `size` on `machine`, one of the fewest at random. An event naming no machine was drawn before arms were
// balanced, when a ticket that missed the exposure draw still recorded the baseline, so it is not counted.
export function balancedArm(events, { lever, trial, size, machine, eligible, random }) {
  const n = new Map(eligible.map((a) => [a, 0]));
  for (const e of events) {
    if (e.kind !== 'assign' || e.trial_ids?.[lever] !== trial || (e.size ?? null) !== (size ?? null) || e.machine !== machine) continue;
    const a = e.arms?.[lever];
    if (n.has(a)) n.set(a, n.get(a) + 1);
  }
  const least = Math.min(...n.values());
  const fewest = eligible.filter((a) => n.get(a) === least);
  return fewest[Math.min(fewest.length - 1, Math.floor(random() * fewest.length))];
}

// The quality-risk part of a ticket's draw: { set, arms, trialIds, fallbacks, undrawn }. A trial whose lever has
// no value a ticket may be drawn on is never picked, so each ticket is on its off arm. A ticket picked
// for an endpoint model the gate refuses now (its allowance is spent) is on the baseline instead, and
// one whose kept lever runs on such a model does not carry it: `fallbacks` names each, with why, and
// `undrawn` each value of a trial no ticket here can run on (STANDING), whatever this one drew.
// A ticket outside a band-scoped lever's bands (`size`, its triage size) draws no arm of it, and while
// the codex trial runs no worker model lever is drawn: `barred` names each such lever with that trial.
// The exclusive levers are drawn first, then each stage's start-scoped model levers (lever-registry.mjs
// startScoped) apart from them, so one shares a ticket with any lever but another of its own stage.
function qualityDraw({ slug, size = null, machine = null, events, byLever, states, frozen, values, random, now, registry, inFlight, gate, coding, trial, arms = {} }) {
  const q = qualityLevers({ states, values, byLever, registry, trial });
  const out = { set: [], arms: {}, trialIds: {}, fallbacks: {}, undrawn: {}, barred: {}, held: {} };
  const pair = pairTrial({ slug, events, states, values, registry });
  const running = frozen ? [] : qualityTrials({ slug, events, states, values, registry, trial, arms });
  const codexTrial = running.find((t) => t.key === REVIEW_LEVER);
  const trials = running.filter((t) => {
    // A pair holding a lever held for harm on its own is not drawn either: its on arm carries that lever.
    if (!inBand(registry[t.key], size) || harmHeld(events, t, byLever) || (isPairKey(t.key) && t.levers.some((n) => harmHeld(events, { key: n }, byLever)))) return false;
    if (codexTrial && registry[t.key]?.model === 'worker') { out.barred[t.key] = codexTrial.id; return false; }
    return true;
  });
  const gateFor = (l) => gateOf(l, gate, coding);
  for (const { key } of trials.filter((t) => isValued(registry[t.key]))) {
    const refused = trialValues(registry[key], arms[key]).map((v) => [v, gateFor(registry[key])(v)]).filter(([, g]) => STANDING.includes(g?.kind));
    if (refused.length) out.undrawn[key] = Object.fromEntries(refused.map(([v, g]) => [v, [g.endpoint_why, g.why].filter(Boolean).join('; ')]));
  }
  const draws = { slug, size, machine, events, byLever, frozen, random, now, registry, inFlight, gateFor, arms };
  const group = (inIt, groupPair) => drawGroup(out, { ...draws, pair: groupPair, trials: trials.filter((t) => inIt(registry[t.key])), keptLevers: q.kept.filter((n) => inIt(registry[n])) });
  group((l) => !startScoped(l), pair);
  for (const stage of new Set(Object.values(registry).filter(startScoped).map((l) => l.stage))) group((l) => startScoped(l) && l.stage === stage, null);
  return out;
}
// One group of quality-risk levers, at most one of them (or the pair) carried by the ticket, drawn into
// `out`.
function drawGroup(out, { slug, size, machine, events, byLever, frozen, random, now, registry, inFlight, gateFor, arms, pair, trials, keptLevers }) {
  const balance = Object.fromEntries(trials.filter((t) => balanced(registry[t.key])).map((t) => [t.key,
    balancedArms(registry[t.key], gateFor(registry[t.key]), arms[t.key], stopsArms(registry[t.key]) ? armStops(events, t.key, byLever) : undefined)]));
  for (const [k, b] of Object.entries(balance)) if (b.held) out.held[k] = b.held;
  // A balanced lever is drawable while an arm but its baseline is eligible and not held.
  const drawable = trials.filter((t) => (balance[t.key] ? balance[t.key].eligible.length > 1
    : isPairKey(t.key) || !isValued(registry[t.key]) || onValues(registry[t.key], gateFor(registry[t.key]), arms[t.key]).length));
  let picked = null;
  if (drawable.length) {
    // Drawn on only while the repo's tickets in flight, this one counted, stay within the cap.
    if (capRoom(inFlight, registry, registry[drawable[0].levers[0]].ramp.cap, QUALITY_KEY)) {
      // A lever with a fixed share is drawn on at that share, else at its exposure's.
      const shares = drawable.map((t) => registry[t.key]?.share ?? exposureOf(events, t, registry[t.levers[0]].ramp, undefined, registry).share);
      const total = shares.reduce((n, s) => n + s, 0);
      const scale = total > 1 ? 1 / total : 1;
      const u = random();
      let acc = 0;
      for (const [i, t] of drawable.entries()) {
        acc += shares[i] * scale;
        if (u < acc) { picked = t; break; }
      }
    }
  }
  // A kept lever whose value the gate refuses now runs on its baseline, so it is not carried.
  const keptRefused = (n) => {
    const v = byLever[n].value;
    const refused = isValued(registry[n]) && v ? gateFor(registry[n])(v) : null;
    if (refused) out.fallbacks[n] = { value: v, why: refused.why };
    return !!refused;
  };
  let refusedPick = false;
  // A lever with more than two arms is drawn one of its other values on, and its baseline off. A pair
  // trial drawn on carries both its kept levers, so one the gate refuses puts the ticket on its off arm.
  for (const t of trials) {
    if (picked && picked !== t) continue;
    const l = registry[t.key];
    // A balanced lever records no arm on a ticket that did not enter its trial. One that entered carries
    // no other lever of the group on any arm, its baseline included, so every arm runs beside the same rest.
    if (balance[t.key]) {
      if (picked !== t) continue;
      const arm = balancedArm(events, { lever: t.key, trial: t.id, size, machine, eligible: balance[t.key].eligible, random });
      out.arms[t.key] = arm;
      out.trialIds[t.key] = t.id;
      if (arm !== l.baseline) out.set.push(...picked.levers);
      return;
    }
    let arm = !isValued(l) ? (picked === t ? 'on' : 'off') : picked === t ? onValue(l, random, gateFor(l), arms[t.key]) : l.baseline;
    const refused = picked === t && isValued(l) ? gateFor(l)(arm) : null;
    if (refused) {
      out.fallbacks[t.key] = { value: arm, why: refused.why };
      arm = l.baseline;
      refusedPick = true;
    } else if (picked === t && isPairKey(t.key) && t.levers.filter(keptRefused).length) {
      arm = 'off';
      refusedPick = true;
    }
    out.arms[t.key] = arm;
    out.trialIds[t.key] = t.id;
  }
  if (picked && !refusedPick) { out.set.push(...picked.levers); return; }
  const kept = keptLevers.filter((n) => !keptRefused(n));
  // A kept lever held for harm (harmHeld) is carried by no ticket admitted after the hold, past its
  // holdback as within it; within it, as `held` below, it still records its holdback arm.
  const carried = kept.filter((n) => !harmHeld(events, { key: n }, byLever));
  // Not drawn on for a trial: the kept set, exclusive unless its pair is proven.
  if (pair && KEPT_STATES.includes(pair.state) && pair.levers.every((n) => carried.includes(n))) { out.set.push(...pair.levers); instrumentRule(out, registry, random); return; }
  const pick = (names) => (names.length === 1 ? names[0] : names[Math.min(names.length - 1, Math.floor(random() * names.length))]);
  // A lever adopted lately draws its holdback arm: `adopted` carries it, `holdback` what the repo kept
  // before it, the other kept levers (one, at random).
  const held = frozen ? null : kept.find((n) => inHoldback(byLever[n], registry[n], now.getTime()));
  if (held) {
    // One held for harm (harmHeld) draws its holdback arm, so no ticket admitted after the hold carries it.
    out.arms[held] = harmHeld(events, { key: held }, byLever) || random() < registry[held].ramp.holdback ? 'holdback' : 'adopted';
    out.trialIds[held] = trialId(slug, held, byLever[held]);
    const before = carried.filter((n) => n !== held);
    if (out.arms[held] === 'adopted') out.set.push(held);
    else if (before.length) out.set.push(pick(before));
  } else if (carried.length) out.set.push(pick(carried));
  instrumentRule(out, registry, random);
}

// A lever whose arms share one model (lever-registry.mjs `same_model`), in a ticket's draw: a ticket
// carrying a worker-model value but its baseline drops its arm, trial id, value and set entry, so its arms
// never differ by model; so does one outside its bands, or one that drew no arm of it and neither carries
// it in the set nor has it set by hand, so no ticket off its trial launches on its baseline's setting.
// One the levers row pins (row_set) is no trial, so it stays as the row put it.
function sameModel({ registry, size, set, arms, trialIds, leverValues, byLever, states = {} }) {
  const moved = workerModelMoved(set, leverValues, registry);
  for (const [name, l] of Object.entries(registry)) {
    if (!l.same_model || states[name] === 'pinned') continue;
    if (!moved && inBand(l, size) && (arms[name] != null || set.includes(name) || byLever[name]?.state === 'overridden')) continue;
    delete arms[name];
    delete trialIds[name];
    delete leverValues[name];
    if (set.includes(name)) set.splice(set.indexOf(name), 1);
  }
}

// The draw for ticket `key` from the repo's log events: the pin and the assign event recording it.
// `cloudShare` names the levers it draws none of because it runs in the cloud share (ticketValues), and
// `cloudOff` each lever on trial here it draws none of because it runs in the cloud, with why (its
// worker-location precondition's status), which the pin and the event keep as `drew_none`. `arms` is
// the arms the row names for each lever's trial (lever-registry.mjs trialArms).
function draw({ slug, key, size, machine = hostname(), events, states, frozen, values, random, now, registry, inFlight = [], gate = () => null, coding = () => null, evaluated = () => true, cloudShare = [], cloudOff = {}, trial, arms: rowArms = {} }) {
  const byLever = leverStatesIn(events, registry);
  gate = lightGate(gate, { slug, events, states, values, registry, trial, arms: rowArms });
  const set = [];
  const arms = {};
  const trialIds = {};
  const leverValues = {};
  const fallbacks = {};
  const held = {};
  // The valued levers drawn in a block here: they size the block, and each member of the block joined
  // must hold one of their values. A value held back until the lever has an evaluation is not drawn.
  const auto = (name) => states[name] === 'auto' && preconditions(name, values, registry).eligible;
  const valuedTrials = Object.keys(registry).filter((n) => isValued(registry[n]) && registry[n].layer === 'low-risk' && registry[n].trialled && auto(n) && byLever[n].state === 'trial');
  const heldOf = Object.fromEntries(valuedTrials.map((n) => [n, heldValues(registry[n], evaluated(n))]));
  // A row naming the arms of a lever's trial draws its baseline and those alone, so a member drawn on
  // another fits no block of it.
  const drawnValues = (n) => trialValues(registry[n], rowArms[n]).filter((v) => !heldOf[n]?.values.includes(v));
  const perBlock = blockSizeOf(valuedTrials.map((n) => ({ values: drawnValues(n) })));
  const fits = (e) => valuedTrials.every((n) => trialValues(registry[n], rowArms[n]).includes(e.arms?.[n]));
  const b = frozen ? { id: null, members: [] } : nextBlock(slug, key, size, events.filter((e) => e.kind === 'assign'), perBlock, fits);
  let blocked = false;
  const refused = [];
  // Whether the factorial layer's in-flight cap leaves this ticket room, read once for all its levers.
  let factorialRoom;
  const roomFor = (l) => (factorialRoom ??= capRoom(inFlight, registry, l.ramp.cap, FACTORIAL_KEY));
  for (const name of Object.keys(registry)) {
    const row = states[name];
    // The row names no value, so it pins a lever with more than two arms only on its row_value, or with
    // none where it declares row_set.
    if (row === 'pinned' && isValued(registry[name])) {
      if (registry[name].row_value) { set.push(name); leverValues[name] = registry[name].row_value; } else if (registry[name].row_set) set.push(name); else refused.push(name);
      continue;
    }
    if (row === 'pinned') { set.push(name); continue; }
    if (!auto(name)) continue;
    const l = registry[name];
    const s = byLever[name];
    // A row_set lever set or kept with no value is a decision from when it had two arms, read as its
    // on/off arm with no value, as a row naming it is: set by hand `off` it is off and `on` set; kept,
    // it is drawn as any kept lever is, its holdback arm off.
    if (l.row_set && s.state === 'overridden' && !s.value) {
      if (s.legacy !== 'off') set.push(name);
      continue;
    }
    const legacyKept = !!l.row_set && KEPT_STATES.includes(s.state) && !s.value;
    if (isValued(l) && !legacyKept && ['overridden', ...KEPT_STATES].includes(s.state) && !s.value) {
      throw new ValueMissing(name, `${name} is ${s.state} with no value of its own recorded (want one of ${l.values.join(', ')}); set one with levers decide`);
    }
    // A valued lever runs on its baseline unless drawn, kept on or set to another value below. One off
    // in this repo (never trialled or set) carries no value, so desk's own reads for the ticket
    // (lever-pin.mjs leverValueFor) find it off, not on its baseline.
    if (isValued(l) && s.state !== 'off' && !legacyKept) leverValues[name] = ['overridden', ...KEPT_STATES].includes(s.state) ? s.value : l.baseline;
    // Set by hand: pinned to its value, with no arm, whatever the freeze or the layer; on its baseline
    // while that value is an endpoint model the gate refuses.
    if (s.state === 'overridden') {
      const refused = isValued(l) && armOn(l, s.value) ? gate(s.value) : null;
      if (refused) {
        fallbacks[name] = { value: s.value, why: refused.why };
        leverValues[name] = l.baseline;
      } else if (armOn(l, s.value)) set.push(name);
      continue;
    }
    // The quality-risk layer is drawn as one, below.
    if (l.layer === 'quality-risk') continue;
    if (frozen) {
      if (KEPT_STATES.includes(s.state) && !harmHeld(events, { key: name }, byLever)) set.push(name);
      else if (KEPT_STATES.includes(s.state) && isValued(l)) leverValues[name] = l.baseline;
      continue;
    }
    if (s.state === 'trial' && l.layer === 'factorial') {
      // The factorial layer: drawn on independently of every other lever, at its share, while its own
      // in-flight cap leaves room; a ticket outside its bands draws no arm of it.
      if (!inBand(l, size)) continue;
      const on = !harmHeld(events, { key: name }, byLever) && (!isValued(l) || onValues(l, gate, rowArms[name]).length > 0) && roomFor(l) && random() < (l.share ?? l.ramp.on_share);
      let arm = !isValued(l) ? (on ? 'on' : 'off') : on ? onValue(l, random, gate, rowArms[name]) : l.baseline;
      const fell = on && isValued(l) ? gate(arm) : null;
      if (fell) { fallbacks[name] = { value: arm, why: fell.why }; arm = l.baseline; }
      arms[name] = arm;
      trialIds[name] = trialId(slug, name, s, rowArms[name]);
      if (isValued(l)) leverValues[name] = arm;
      if (armOn(l, arm)) set.push(name);
    } else if (s.state === 'trial') {
      // A lever held for harm (harmHeld) draws no arm until Ben answers the hold.
      if (harmHeld(events, { key: name }, byLever)) continue;
      blocked = true;
      arms[name] = blockedArm(name, b.members, random, isValued(l) ? drawnValues(name) : ON_OFF, perBlock);
      trialIds[name] = trialId(slug, name, s, rowArms[name]);
      if (heldOf[name]) held[name] = heldOf[name];
      if (isValued(l)) leverValues[name] = arms[name];
      if (armOn(l, arms[name])) set.push(name);
    } else if (inHoldback(s, l, now.getTime())) {
      arms[name] = harmHeld(events, { key: name }, byLever) || random() < l.ramp.holdback ? 'holdback' : 'adopted';
      trialIds[name] = trialId(slug, name, s);
      if (isValued(l) && arms[name] === 'holdback') leverValues[name] = l.baseline;
      if (arms[name] === 'adopted') set.push(name);
    } else if (KEPT_STATES.includes(s.state)) {
      // Kept past its holdback but held for harm: off, on its baseline, until Ben answers the hold.
      if (!harmHeld(events, { key: name }, byLever)) set.push(name);
      else if (isValued(l)) leverValues[name] = l.baseline;
    }
  }
  // The block is the low-risk layer's: a quality-risk arm is drawn by its exposure, not in blocks.
  const block = blocked ? b.id : null;
  const qd = qualityDraw({ slug, size, machine, events, byLever, states, frozen, values, random, now, registry, inFlight, gate, coding, trial, arms: rowArms });
  for (const n of qd.set) if (!set.includes(n)) set.push(n);
  Object.assign(arms, qd.arms);
  Object.assign(trialIds, qd.trialIds);
  Object.assign(fallbacks, qd.fallbacks);
  Object.assign(held, qd.held);
  // A quality-risk lever with more than two arms runs on the value it drew, else on its kept or set
  // value where the ticket carries it, and on its baseline where it does not (its holdback arm, or
  // another quality-risk lever drawn or kept in its place).
  for (const [name, l] of Object.entries(registry)) {
    if (l.layer !== 'quality-risk' || !isValued(l) || !Object.hasOwn(leverValues, name)) continue;
    if (l.values.includes(arms[name])) leverValues[name] = arms[name];
    else if (!set.includes(name)) leverValues[name] = l.baseline;
  }
  sameModel({ registry, size, set, arms, trialIds, leverValues, byLever, states });
  const at = now.toISOString();
  const valued = Object.keys(leverValues).length ? { values: leverValues } : {};
  const none = Object.keys(cloudOff).length ? { drew_none: cloudOff } : {};
  const pin = { set, arms, trial_ids: trialIds, ...valued, ...none, fp: leverFingerprints(registry).fp, block, at };
  const drawn = Object.keys(arms).length;
  // Each model the gate turned the ticket off, said in the reason and kept as `fallbacks`.
  const fell = Object.entries(fallbacks);
  const fellText = Object.values(held).map((h) => `; ${h.why}`).join('')
    + fell.map(([n, f]) => `; ${n} runs on ${registry[n].baseline} instead of ${f.value}: ${f.why}`).join('')
    + Object.entries(qd.undrawn).flatMap(([n, by]) => Object.entries(by).filter(([v]) => fallbacks[n]?.value !== v).map(([v, why]) => `; ${n} cannot be drawn on ${v} here: ${why}`)).join('')
    + (cloudShare.length ? `; ${cloudShare.join(', ')} drew none: runs in the cloud share` : '')
    + Object.entries(cloudOff).filter(([n]) => !cloudShare.includes(n)).map(([n, why]) => `; ${n} drew none: ${why}`).join('')
    + Object.entries(qd.barred).map(([n, id]) => `; ${n} drew none: the ${REVIEW_LEVER} trial ${id} is open, and pins the review model until it adopts or stops`).join('');
  const event = {
    kind: 'assign', actor: ACTOR, reason_code: 'assigned_at_admission', at,
    reason: `${frozen ? `${key} was admitted while trials were frozen: kept levers only, no arm`
      : `${key} drew ${drawn ? Object.entries(arms).map(([n, a]) => `${n} ${a}`).join(', ') : 'no arm'} at admission`}${fellText}`,
    ticket: key, size, machine, block, arms, trial_ids: trialIds, set, ...valued, ...none, ...(fell.length ? { fallbacks } : {}), ...(Object.keys(held).length ? { held } : {}),
    ...(Object.keys(qd.undrawn).length ? { undrawn: qd.undrawn } : {}),
    ...(Object.keys(qd.barred).length ? { barred: qd.barred } : {}),
  };
  return { pin, event, refused };
}

// The pin ticket `key` is admitted with, given its triage size. In a repo with `auto` in its levers
// row, the draw and its assign event are made under the lever log's lock, so two admissions at once
// never fill one block slot twice. Every failure falls back to the row's set (pinAtAdmission), with
// `warning` saying why the repo could not be assigned. `states` is each lever's state in the row
// (desk-env leverStates), read from the row itself rather than any DESK_LEVERS the caller carries.
//   -> { pin, assigned: bool, warning: text | null }
// The config values one ticket's draw reads, from the repo's `values`. At a Worker location with a local
// share, a lever needing local workers reads eligible for the repo (lever-registry.mjs preconditions);
// a ticket draws it only where it runs here (`runs` 'local'), and one in the cloud share, or not yet
// placed, reads as a plain cloud repo: `cloud` is set then.
//   -> { values, cloud: boolean }
function ticketValues(values, runs) {
  if (!(values?.['local-share'] > 0) || values['worker-location'] !== 'cloud') return { values, cloud: false };
  if (runs === 'local') return { values: { ...values, 'worker-location': 'local', 'local-share': 0 }, cloud: false };
  return { values: { ...values, 'local-share': 0 }, cloud: true };
}

// A ticket dropped from the queue and admitted again with the same key keeps the draw it was given
// before (keptDraw), so no assign event is written for it again.
// `trial` is the quality-risk levers the row enrols (desk-env leverStates `trial`), and `arms` the arms it
// names for each lever's trial (leverStates `arms`): a lever whose arms lever-registry.mjs trialArms
// refuses reads as off, with a warning naming its values.
export function assignPin(key, {
  size = null, slug, states, trial, arms, frozen, random = systemRandom,
  now = new Date(), registry = REGISTRY, values = null, inFlight = null, merged = null, gate = null, coding = codingWhy, evaluated = null, runs = null,
} = {}) {
  if (states === undefined) { const row = leverStates({}); states = row.states; trial ??= row.trial; arms ??= row.arms; }
  const checked = trialArms({ states, trial, arms }, registry);
  const armsRefused = Object.values(checked.refused).map((m) => `levers: ${m}`);
  ({ states } = checked);
  if (trial) trial = checked.trial;
  arms = checked.arms;
  // A lever with more than two arms is never pinned by the row, which names no value for it, but on
  // its row_value, or with none where it declares row_set.
  const rowRefused = Object.keys(states).filter((n) => states[n] === 'pinned' && isValued(registry[n]) && !registry[n].row_value && !registry[n].row_set);
  const refusedText = (names) => (names.length ? `levers: the levers row names ${names.join(', ')}, which ha${names.length === 1 ? 's' : 've'} more than two arms and no value the row can give, so ${key} is not pinned with ${names.length === 1 ? 'it' : 'them'}; leave ${names.length === 1 ? 'it' : 'them'} to auto` : null);
  const rowPin = () => pinAtAdmission({ on: Object.keys(states).filter((n) => states[n] === 'pinned' && !rowRefused.includes(n)) }, now);
  const warn = (...lines) => [...armsRefused, ...lines].filter(Boolean).join('\n') || null;
  if (!Object.values(states).includes('auto')) return { pin: rowPin(), assigned: false, warning: warn(refusedText(rowRefused)) };
  let result = null;
  let unreadable = null;
  try {
    slug ??= repoSlug();
    if (frozen === undefined) frozen = leversFrozen();
    values ??= repoValues();
    gate ??= endpointGate({ now: now.getTime(), endpointWhy: (v) => workerEndpoint(v).why ?? null });
    // Whether a lever has an evaluation on record in the repo, read from its state folder at each draw.
    const state = dirname(logFile(slug));
    evaluated ??= (lever) => leverEvaluated(state, lever);
    // The repo's tickets, read under the lever log's lock with the draw, so two admissions at once
    // count each other's pins once each is saved, and each other's draws not yet saved (pendingPins).
    const tickets = () => {
      const r = inFlight && merged ? null : ticketsOf(slug);
      // A caller's own in-flight pins are the whole set: draws not yet saved are counted only beside
      // the pins read from the queues.
      return { inFlight: inFlight ?? r.inFlight, merged: typeof merged?.has === 'function' ? merged : new Set(merged ?? r.merged), saved: inFlight ? null : r.saved };
    };
    // Each exposure step due is written first, one event a time under the log's lock, so the draw
    // below reads the share it set. Never more than one step per trial per admission.
    if (!frozen) {
      for (let i = 0; i < Object.keys(registry).length + 1; i++) {
        const e = appendWith(slug, () => {
          const log = read(slug);
          return log.bad.length ? null : rampDue({ slug, key, events: log.events, states, values, registry, now, merged: tickets().merged, trial, arms });
        });
        if (!e) break;
      }
    }
    appendWith(slug, () => {
      let log;
      try { log = read(slug); } catch (e) { unreadable = e.message; }
      if (!unreadable && log.bad.length) unreadable = `line ${log.bad.map((b) => b.line).join(', ')} of its lever log does not parse`;
      if (unreadable) {
        // One item while the log stays broken: nothing else can be appended until it is fixed.
        const last = log?.events.at(-1);
        if (last?.kind === 'needs_you' && last.reason_code === 'state_unreadable') return null;
        return { kind: 'needs_you', actor: ACTOR, reason_code: 'state_unreadable', reason: unassignableText(slug, unreadable), ticket: key };
      }
      const dealt = ticketValues(values, runs);
      const again = frozen ? null : keptDraw({ slug, key, events: log.events, registry, now, arms });
      if (again) { result = { pin: again, event: null, refused: [] }; return null; }
      const t = tickets();
      const pending = t.saved ? pendingPins(log.events, { saved: t.saved, merged: t.merged, key, now: now.getTime() }) : [];
      // The levers on trial here that this ticket would draw were it to run locally.
      const byLever = leverStatesIn(log.events, registry);
      const local = { ...dealt.values, 'worker-location': 'local', 'local-share': 0 };
      const cloudOff = frozen ? {} : Object.fromEntries(Object.keys(registry)
        .filter((n) => states[n] === 'auto' && byLever[n].state === 'trial' && !notDrawing(registry[n], byLever[n].state, trial)
          && !preconditions(n, dealt.values, registry).eligible && preconditions(n, local, registry).eligible)
        .map((n) => [n, registry[n].preconditions.find((p) => p.id === 'worker-location')?.status ?? 'runs in the cloud']));
      try {
        result = draw({ slug, key, size: blockSize(size), events: log.events, states, frozen: !!frozen, values: dealt.values, random, now, registry, inFlight: [...t.inFlight, ...pending], gate, coding, evaluated, trial, arms, cloudOff,
          cloudShare: dealt.cloud ? Object.keys(registry).filter((n) => states[n] === 'auto' && preconditions(n, values, registry).eligible && !preconditions(n, dealt.values, registry).eligible) : [] });
      } catch (e) {
        if (!(e instanceof ValueMissing)) throw e;
        unreadable = e.message;
        // One item while the value stays missing: a later change to the lever spends it.
        const last = log.events.at(-1);
        if (last?.kind === 'needs_you' && last.reason_code === 'value_missing' && last.lever === e.lever) return null;
        return { kind: 'needs_you', lever: e.lever, actor: ACTOR, reason_code: 'value_missing', reason: unassignableText(slug, e.message), ticket: key };
      }
      return result.event;
    }, { registry });
  } catch (e) {
    unreadable ??= e.message;
    result = null;
  }
  if (unreadable || !result) {
    const why = `levers: ${slug} cannot be assigned trial arms (${unreadable}); ${key} is pinned with the row's named levers alone`;
    return { pin: rowPin(), assigned: false, warning: warn(why, refusedText(rowRefused)) };
  }
  return { pin: result.pin, assigned: true, warning: warn(refusedText(result.refused)) };
}

// The draw ticket `key` was given at an earlier admission, as a pin, where the repo's log records one
// with arms and every trial it drew under still runs there (the lever on trial, or adopted in its
// holdback, under the same trial id; a pair trial still on trial), else null: a ticket dropped from the
// queue and admitted again keeps its arms. `arms` is the arms the row names now (trialArms): a trial
// whose arm set changed since is another trial.
export function keptDraw({ slug, key, events, registry = REGISTRY, now = new Date(), arms = {} }) {
  const before = events.filter((e) => e.kind === 'assign' && e.ticket === key).at(-1);
  if (!before?.arms || !Object.keys(before.arms).length || !before.trial_ids) return null;
  const byLever = leverStatesIn(events, registry);
  const pairs = events.filter((e) => e.kind === 'pair' && e.trial_id);
  const runs = (k, id) => {
    if (isPairKey(k)) {
      const last = pairs.filter((e) => e.trial_id === id).at(-1);
      return k.split('+').every((n) => KEPT_STATES.includes(byLever[n]?.state)) && (!last || last.to === 'trial');
    }
    const s = byLever[k];
    return !!s && (s.state === 'trial' ? trialId(slug, k, s, arms[k]) === id : trialId(slug, k, s) === id && inHoldback(s, registry[k], now.getTime()));
  };
  if (!Object.keys(before.arms).every((k) => runs(k, before.trial_ids[k]))) return null;
  return { set: [...(before.set ?? [])], arms: { ...before.arms }, trial_ids: { ...before.trial_ids }, ...(before.values ? { values: { ...before.values } } : {}),
    fp: leverFingerprints(registry).fp, block: before.block ?? null, at: now.toISOString(), readmitted: before.at ?? null };
}

// A hold for harm rolls back the tickets in flight on the held lever's arm: from its next start, a ticket
// whose pin drew the lever on (or its `adopted` holdback arm) under the run of its state that the
// `held_for_harm` item names runs on its baseline, off or the baseline value, and its pin records the
// rollback under `rollbacks`. Its drawn arm stays, so the evaluation still reads the draw. So does an arm
// stopped for harm alone (armStops), for the tickets drawn on that arm. A hold for any other reason (a
// trip held for Ben's call, a breach with no upper bound) leaves the pin as it is.
//   -> the new pin, or null where nothing rolls back
export function rollbackPin(pin, { slug, events, registry = REGISTRY, now = new Date() }) {
  if (!pin || typeof pin !== 'object' || !pin.arms || typeof pin.arms !== 'object') return null;
  const byLever = leverStatesIn(events, registry);
  let out = null;
  for (const [lever, arm] of Object.entries(pin.arms)) {
    const l = registry[lever];
    if (!l || pin.rollbacks?.[lever] || !(armOn(l, arm) || arm === 'adopted')) continue;
    const s = byLever[lever];
    if (!inTrialRun(pin.trial_ids?.[lever], slug, lever, s)) continue;
    const stop = stopsArms(l) && s.state === 'trial' ? armStops(events, lever, byLever).get(legacyModelValue(lever, arm)) : undefined;
    const hold = harmHeld(events, { key: lever }, byLever) ?? stop;
    if (!hold) continue;
    out ??= { ...pin, set: [...(pin.set ?? [])], ...(pin.values ? { values: { ...pin.values } } : {}), rollbacks: { ...(pin.rollbacks ?? {}) } };
    const to = isValued(l) ? l.baseline : 'off';
    if (isValued(l)) out.values = { ...(out.values ?? {}), [lever]: to };
    out.set = out.set.filter((n) => n !== lever);
    out.rollbacks[lever] = { arm, to, at: now.toISOString(), reason_code: hold.kind === 'arm_stop' ? 'arm_stopped_for_harm' : 'held_for_harm', event_id: hold.id ?? null, guardrail: hold.guardrail ?? null };
  }
  return out;
}

const usage = (what) => { console.error(`usage: levers-auto.mjs ${what}`); process.exit(2); };
const wholeUsage = () => usage('assign <TICKET> | rollback <TICKET> | evaluate');
function evaluateCommand(args) {
  if (args.length) wholeUsage();
  // Not awaited: levers-evaluate.mjs imports this module, which must finish evaluating first.
  import('./levers-evaluate.mjs').then(({ evaluateDue }) => {
    const r = evaluateDue();
    console.log(r.line ?? { none: 'levers evaluate: no repo on this computer has `auto` in its levers row', busy: 'levers evaluate: another pass is evaluating now', not_due: 'levers evaluate: today\'s evaluation has run' }[r.status]);
    for (const l of r.detail ?? []) console.log(l);
  }).catch((e) => {
    console.error(`levers-auto: ${e.message ?? e}`);
    process.exit(1);
  });
}
// Run by spawn-worker.sh before each start: rolls the ticket's pin back off a lever held for harm.
function rollbackCommand([key, ...more]) {
  if (!key || !SAFE_ID.test(key) || key.includes('..') || more.length) usage('rollback <TICKET>');
  try {
    const qf = queueFile();
    const peek = existsSync(qf) ? readQueue(qf).tickets?.[key]?.levers : null;
    // Nothing to roll back without a drawn arm: the queue is not locked.
    if (!peek?.arms || !Object.keys(peek.arms).length) process.exit(0);
    const slug = repoSlug();
    const log = read(slug);
    if (log.bad.length) throw new Error(`line ${log.bad.map((b) => b.line).join(', ')} of ${slug}'s lever log does not parse, so no rollback is read`);
    const qLock = `${qf}.lock`;
    lock(qLock, { timeout: (pid) => new Error(`the queue is locked by pid ${pid ?? '?'} past the 10s wait: nothing was changed`) });
    const q = readQueue(qf);
    const t = q.tickets && Object.hasOwn(q.tickets, key) ? q.tickets[key] : null;
    const before = t?.levers?.rollbacks ?? {};
    const pin = t ? rollbackPin(t.levers, { slug, events: log.events }) : null;
    if (pin) { t.levers = pin; writeQueueFile(qf, q); }
    unlock(qLock);
    for (const [lever, r] of Object.entries(pin?.rollbacks ?? {})) if (!before[lever]) console.log(`${key} rolled back off ${lever}: ${r.arm} -> ${r.to}, as ${r.reason_code === 'arm_stopped_for_harm' ? `its ${r.arm} arm is stopped for harm` : `${lever} is held for harm`}`);
  } catch (e) {
    console.error(`levers-auto: ${e.message ?? e}`);
    process.exit(1);
  }
}
function assignCommand([key]) {
  if (!key || !SAFE_ID.test(key) || key.includes('..')) wholeUsage();
  try {
    const qf = queueFile();
    if (!existsSync(qf)) throw new Error(`no queue at ${qf}`);
    const qLock = `${qf}.lock`;
    lock(qLock, { timeout: (pid) => new Error(`the queue is locked by pid ${pid ?? '?'} past the 10s wait: nothing was changed`) });
    const q = readQueue(qf);
    // Only a live ticket: an archived one is found by key behind them, but the queue write keeps none.
    const t = q.tickets && Object.hasOwn(q.tickets, key) ? q.tickets[key] : null;
    if (!t) throw new Error(`no such ticket in the queue: ${key}${q.tickets?.[key] ? ' (it is archived)' : ''}`);
    if (t.levers != null) {
      unlock(qLock);
      console.log(`${key} is already pinned; unchanged: ${JSON.stringify(t.levers)}`);
      process.exit(0);
    }
    const { pin, warning } = assignPin(key, { size: sizeOf(stateDir(), key) });
    t.levers = pin;
    writeQueueFile(qf, q);
    unlock(qLock);
    if (warning) console.error(warning);
    console.log(`${key} pinned: ${JSON.stringify(pin)}`);
  } catch (e) {
    console.error(`levers-auto: ${e.message ?? e}`);
    process.exit(1);
  }
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { assign: assignCommand, rollback: rollbackCommand, evaluate: evaluateCommand };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : wholeUsage)(args);
}
