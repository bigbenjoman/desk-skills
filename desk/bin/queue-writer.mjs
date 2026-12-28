// The queue commands that change one ticket's fields, the batch's or the spawn order (set, set-batch,
// park, front, order), as functions on a queue in memory, and the writer a pass records its changes
// through.
//
// queue.mjs runs each command against the file, one process and one write per command. A pass makes
// dozens, so it applies them here instead, to its own copy, and writes them in one go (flush): one hold
// of the queue lock, one write, one version number higher than the file it replaces. Changes another
// writer made since the pass read the file stay; where both changed one field, the other writer's
// value stays and the field is named.
import { readFileSync } from 'node:fs';
import { lock, unlock } from './dir-lock.mjs';
import { parkClass } from './failure-class.mjs';
import { settleMoved } from './moved-out.mjs';
import { parkCauseOf } from './park-cause.mjs';
import { versionOf, writeQueueFile, mergeQueue, archiveDone, attachArchive, same, keys as keysIn, LedgerRefusal } from './queue-store.mjs';
import { STATES, FINISHED, PARK_KINDS, blockersOf, isBaseRedRepair } from './queue-states.mjs';
import { parkKindOf, bareHold, blockedQuestion, capacityHold, capacityText, CAPACITY_PREFIX } from './batch-state.mjs';
import { wakePromoted } from './unblock-wake.mjs';
import { isAct } from './step-acts.mjs';

export { STATES, FINISHED };

// Keys a ticket carries under `result`, never at the top: `set <KEY> pr=12` would write a top-level pr
// that release and STUCK never read (they read result.pr), so set refuses it and names the right one.
// A refusal list rather than a list of allowed keys, because pass.mjs writes many fields through set.
const RESULT_KEYS = ['pr'];

// Where a ticket runs, as `set <KEY> location=…` takes it (issue-1689): `local` pins it to this
// computer, and placement at start (pass/shared.mjs cloudAble) honours that over triage's `runs:` call
// until `auto` clears it; `cloud` runs it in a cloud session (the pass writes it when one starts); `auto`
// leaves it to placement at start, stored as no location. `null` says none of these, so it is refused.
export const LOCATIONS = ['local', 'cloud', 'auto'];
const locationOf = (raw) => {
  if (LOCATIONS.includes(raw)) return raw === 'auto' ? null : raw;
  throw new Error(`location=${raw} does not say where it runs: use location=local (pin it to this computer), location=cloud (run it in a cloud session) or location=auto (clear the pin: placement at start decides). Nothing written.`);
};

export function setPath(obj, path, value) {
  const parts = path.split('.');
  let node = obj;
  for (const part of parts.slice(0, -1)) {
    if (node[part] == null || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  }
  node[parts.at(-1)] = value;
}

// A value opening with { or [ is JSON: stored as a string, a later `result.pr=…` would replace it with
// an empty object and lose the rest. Invalid JSON is an error rather than that string.
export function coerce(v) {
  if (/^\s*[[{]/.test(v)) {
    try { return JSON.parse(v); } catch (e) { throw new Error(`not valid JSON: ${v} (${e.message})`); }
  }
  return v === 'null' ? null : v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v;
}

// A new park, with its kind (`kind` where the writer names one, else the one its question opens as), its
// failure class (failure-class.mjs parkClass) whether or not the lever is on, and its cause
// (park-cause.mjs), with `lacks` where it needed a human capability that is named: the worker's own
// (`lacks`) where it gave one, else the one its question names. `act`, where desk itself parks it, is what
// the person does about it, as its code (step-acts.mjs).
export const newPark = (question, since = new Date().toISOString(), kind = null, lacks = null, act = null) => {
  const park = { question, since, kind: PARK_KINDS.includes(kind) ? kind : parkKindOf(question), ...parkClass(question), ...(act ? { act } : {}) };
  const c = parkCauseOf({ ...park, lacks });
  return { ...park, cause: c.cause, ...(c.lacks ? { lacks: c.lacks } : {}) };
};

// `park <KEY> [--kind <kind>] [--lacks <capability>] [--act <code>] <question…>`'s arguments after the key:
// { question, kind, lacks, act }. A kind that is not one of PARK_KINDS is refused, an act that is not one of
// step-acts.mjs's, and an empty lacks.
export function parkArgs(args) {
  const rest = [...args];
  const take = (flag) => {
    const at = rest.indexOf(flag);
    if (at < 0) return null;
    const v = rest[at + 1];
    rest.splice(at, 2);
    return v ?? '';
  };
  const kind = take('--kind');
  if (kind != null && !PARK_KINDS.includes(kind)) throw new Error(`bad park kind "${kind}" (want: ${PARK_KINDS.join('|')})`);
  const lacks = take('--lacks');
  if (lacks != null && !lacks.trim()) throw new Error('--lacks wants the command or permission the worker lacked');
  const act = take('--act');
  if (act != null && !isAct(act)) throw new Error(`bad park act "${act}" (want a code of step-acts.mjs)`);
  return { question: rest.join(' '), kind, lacks, act };
}

// The states a capacity hold takes a ticket from, and its release returns it to.
export const CAPACITY_FROM = ['queued', 'triaged'];
export const CAPACITY_USAGE = 'usage: queue.mjs hold <TICKET> --for "<why, and until when>" [--by <who>]';

// `hold <KEY> --for <reason> [--by <who>]` on ticket `t`: the orchestrator holds it back to free capacity
// for other work. Parked as kind capacity, so no pass spawns it and nobody is asked about it, with the
// state it was in (park.from) for its release; its branch, worktree and handoff stage stay as they were.
// Held already, the reason and holder are brought up to date. -> the words saying so.
export function holdForCapacity(t, reason, holder = null, now = new Date().toISOString()) {
  const why = String(reason ?? '').trim();
  if (!why) throw new Error(CAPACITY_USAGE);
  const who = String(holder ?? '').trim();
  if (capacityHold(t)) {
    t.park = { ...t.park, question: `${CAPACITY_PREFIX}: ${why}`, held_for: why, ...(who ? { holder: who } : {}) };
    t.updated_at = now;
    return `${t.key} is still held for capacity, now for: ${why}`;
  }
  if (!CAPACITY_FROM.includes(t.state)) {
    const how = t.state === 'running' ? ': stop its worker first (queue.mjs stop)' : t.state === 'parked' ? `, on its own park (${t.park?.question ?? '?'}), which no pass spawns already` : '';
    throw new Error(`${t.key} is ${t.state}${how}. Only a queued or triaged ticket is held for capacity. Nothing written`);
  }
  const from = t.state;
  t.state = 'parked';
  t.park = { ...newPark(`${CAPACITY_PREFIX}: ${why}`, now, 'capacity'), held_for: why, ...(who ? { holder: who } : {}), from };
  t.updated_at = now;
  return `${t.key} held for capacity: ${why}. No pass starts it, and needs-you lists it as held, not as yours; queue.mjs release ${t.key} returns it to ${from}`;
}

// The park a hold behind blockers writes (queue.mjs hold, admit --hold): released once every blocker's PR merges.
export const heldPark = (blockers) => newPark(blockedQuestion(blockers), undefined, 'hold');

export const UNTIL_RELEASE = 'admitted for later work, with nothing to start before its release';
// `admit <KEY> --until-release` on ticket `t`, as admit has just laid it: a capacity hold over it, which
// only `release` ends. Its blockers go into the hold's park (batch-state.mjs behindRelease), not held_by:
// every step that lifts a hold once its blockers merge reads held_by, in an older desk too, so none can
// end this one after a rollback. A park of its own (a lane, a size, a design) is kept there as well.
export function holdUntilRelease(t, { holder = null, why = UNTIL_RELEASE } = {}, now = new Date().toISOString()) {
  const own = t.state === 'parked' && t.park?.kind !== 'hold' ? t.park : null;
  t.park = { ...newPark(`${CAPACITY_PREFIX}: ${why}`, now, 'capacity'), held_for: why, ...(holder ? { holder } : {}), from: 'triaged', until_release: true,
    ...(t.held_by ? { held_by: t.held_by } : {}), ...(t.held_outside ? { held_outside: t.held_outside } : {}), ...(own ? { own } : {}) };
  t.state = 'parked';
  t.held_by = null;
  delete t.held_outside;
}

// `release <KEY>` on ticket `t`: ends its capacity hold, back to the state it was held from, so the next
// pass starts it as it would have (a handed-off ticket resumes at its handoff stage). -> the words saying so.
// One laid at admission (holdUntilRelease) goes back behind the blockers it kept that still hold it, as
// `still(by, outside)` reads them (-> { by, outside }), and to the park of its own it was laid over.
export function releaseCapacity(t, now = new Date().toISOString(), still = (by, outside) => ({ by, outside })) {
  if (!capacityHold(t)) throw new Error(`${t.key} is not held for capacity (state ${t.state}${t.park?.kind ? `, park kind ${t.park.kind}` : ''}), so there is nothing to release. Nothing written`);
  const to = CAPACITY_FROM.includes(t.park.from) ? t.park.from : 'triaged';
  const { until_release: laid, held_by, held_outside, own } = t.park;
  t.updated_at = now;
  if (laid) {
    const { by, outside } = still(keysIn(held_by), keysIn(held_outside));
    t.held_by = by.join('|') || null;
    if (outside.length) t.held_outside = outside.join('|');
    t.state = own || by.length ? 'parked' : to;
    t.park = own ?? (by.length ? heldPark(by) : null);
    const behind = by.length ? `held behind ${by.join(', ')} until ${by.length === 1 ? 'it merges' : 'they merge'}` : '';
    return `${t.key} released: ${own ? `back on its own park (${own.question})${behind ? `, ${behind}` : ''}` : behind || `back to ${to}, so the next pass can start it`}`;
  }
  t.state = to;
  t.park = null;
  return `${t.key} released from its capacity hold, back to ${to}${t.handoff === 'pending' && t.handoff_stage != null && to === 'triaged' ?`; it resumes at Stage ${t.handoff_stage}` : ''}`;
}

// pass.mjs spawns eligible tickets in `.tickets` key order. A ticket's place in that order is its
// position among the unfinished tickets; done and failed ones keep their slots and are never counted.
export const unfinished = (q) => Object.keys(q.tickets).filter((k) => !FINISHED.includes(q.tickets[k].state));
export const position = (q, key) => unfinished(q).indexOf(key) + 1;

// The front of the spawn order, unless the user placed the ticket (queue.mjs move): then it stays
// where they put it, and the returned text says so.
export function toFront(q, key) {
  if (q.tickets[key].placed) return `stays at position ${position(q, key)} of the spawn order, where the user placed it`;
  // An expedited ticket is already ahead of every other; it keeps its place among the expedited ones, so
  // they keep the order they were admitted in.
  if (q.tickets[key].expedited) {
    if (q.tickets[key].state === 'triaged' || q.tickets[key].state === 'queued') q.tickets[key].fronted = true;
    expeditedFirst(q);
    return `stays at position ${position(q, key)} of the spawn order, among the expedited tickets in the order they were admitted`;
  }
  q.tickets = Object.setPrototypeOf({ [key]: q.tickets[key], ...Object.fromEntries(Object.entries(q.tickets).filter(([k]) => k !== key)) },
    Object.getPrototypeOf(q.tickets));
  // Marked until it starts, so a pass that holds it for a slot counts its waits (pass.mjs front_waits).
  if (q.tickets[key].state === 'triaged' || q.tickets[key].state === 'queued') q.tickets[key].fronted = true;
  // Expedited tickets (config §3b Expedite label) stay ahead of it.
  expeditedFirst(q);
  const at = position(q, key);
  return at > 1 ? `moved to the front of the spawn order, behind the expedited ticket${at > 2 ? 's' : ''} at position${at > 2 ? 's' : ''} 1${at > 2 ? `–${at - 1}` : ''}` : 'moved to the front of the spawn order';
}

// Config §3b "Expedite label": the label as read, lowercased, or null where the row is unset, `none` or
// a TODO, when nothing is expedited.
export function expediteLabel(raw) {
  const v = String(raw ?? '').trim().replace(/^`|`$/g, '').trim();
  return !v || /^(none|todo)\b/i.test(v) ? null : v.toLowerCase();
}

// The unfinished expedited tickets laid first, in the order they hold now, a red base's repair ahead of
// the rest; every other ticket keeps its order behind them. -> whether the order changed.
export function expeditedFirst(q) {
  const keys = Object.keys(q.tickets);
  const open = keys.filter((k) => q.tickets[k].expedited && !FINISHED.includes(q.tickets[k].state));
  const first = [...open.filter((k) => isBaseRedRepair(q.tickets[k])), ...open.filter((k) => !isBaseRedRepair(q.tickets[k]))];
  const order = [...first, ...keys.filter((k) => !first.includes(k))];
  if (order.every((k, i) => k === keys[i])) return false;
  q.tickets = Object.setPrototypeOf(Object.fromEntries(order.map((k) => [k, q.tickets[k]])), Object.getPrototypeOf(q.tickets));
  return true;
}

// Ticket `key` marked expedited and put first among the unfinished tickets, ahead of the user's own
// placing (queue.mjs move) but behind every ticket expedited before it, so expedited tickets keep the
// order they were admitted in. Done and failed tickets keep their slots, as toFront leaves them.
export function toExpedited(q, key) {
  q.tickets[key].expedited = true;
  expeditedFirst(q);
  if (isBaseRedRepair(q.tickets[key])) return `expedited as a red base's repair: position ${position(q, key)} of the spawn order, ahead of every other ticket`;
  return `expedited (config §3b Expedite label): position ${position(q, key)} of the spawn order, ahead of every ticket not expedited`;
}

// `order <KEY>…`: the keys named take the places they hold now, in the order named. A ticket running,
// finished, placed by the user or expedited keeps its place, and so does every ticket not named. -> the
// keys laid.
export function layOrder(q, named) {
  const { keys, order } = laidOrder(q, named);
  q.tickets = Object.setPrototypeOf(Object.fromEntries(order.map((k) => [k, q.tickets[k]])), Object.getPrototypeOf(q.tickets));
  return keys;
}
// What layOrder would lay, leaving q as it is -> { keys: the keys laid, order: every key of the queue
// in its new order }. spawn-order.mjs projects the queue's finish from it.
export function laidOrder(q, named) {
  const free = (k) => Object.hasOwn(q.tickets, k) && !FINISHED.includes(q.tickets[k].state) && q.tickets[k].state !== 'running' && !q.tickets[k].placed && !q.tickets[k].expedited;
  const keys = [...new Set(named)].filter(free);
  const slots = new Set(keys);
  const next = keys[Symbol.iterator]();
  return { keys, order: Object.keys(q.tickets).map((k) => (slots.has(k) ? next.next().value : k)) };
}

const pairsOf = (pairs) => pairs.map((p) => {
  const i = p.indexOf('=');
  if (i < 0) throw new Error(`expected key=value, got: ${p}`);
  return [p.slice(0, i), p.slice(i + 1)];
});

// `set <KEY> k=v …` on ticket `t`: every pair is checked before any is written. A set that clears the
// last blocker from a hold's held_by and names neither state nor park releases it in the same write
// (bareHold): nothing else would, and it would sit held behind nothing. -> the words saying so, or ''.
export function applySet(t, pairs, now = new Date().toISOString()) {
  const sets = pairsOf(pairs).map(([k, raw]) => {
    const v = k === 'location' ? locationOf(raw) : coerce(raw);
    if (k === 'state' && !STATES.includes(v)) throw new Error(`bad state "${v}" (want: ${STATES.join('|')})`);
    if (RESULT_KEYS.includes(k.split('.')[0])) throw new Error(`no ticket carries a top-level "${k}", so nothing would read it: did you mean result.${k}=${raw}? Nothing written.`);
    return [k, v];
  });
  // A capacity hold ends only by queue.mjs release, or with the ticket finished: a set that would leave it
  // neither is refused, whoever makes it.
  if (capacityHold(t)) {
    const after = structuredClone({ state: t.state, park: t.park });
    for (const [k, v] of sets) if (['state', 'park'].includes(k.split('.')[0])) setPath(after, k, v);
    if (!capacityHold(after) && !FINISHED.includes(after.state)) throw new Error(`${t.key ?? 'this ticket'} is ${capacityText(t)}: no set ends that hold. Nothing written.`);
  }
  const held = blockersOf(t).length > 0, bare = bareHold(t);
  // A ticket running in a cloud session is watched only while its location reads cloud (pass/shared.mjs
  // runsInCloud): pinned local, or unpinned (location=auto, stored as none), while it still runs there,
  // no pass reads its PR, stop finds no session and requeue refuses it, so it stays running for good. It
  // is stopped first. A write that moves it off running in the same set (the pass's own move, pass.mjs
  // cloudUnfinished) is let through. Running in a cloud session is what queue.mjs stop reads as one: a
  // local worker started on a ticket triage placed in the cloud records its session id first, and the
  // pass's place handler then unpins it (location=auto), which is no cloud session to strand.
  const loc = sets.findLast(([k]) => k === 'location');
  const state = sets.findLast(([k]) => k === 'state')?.[1] ?? t.state;
  const inCloudSession = t.state === 'running' && t.location === 'cloud' && t.cloud && !t.session_id;
  if (loc && loc[1] !== 'cloud' && inCloudSession && state === 'running') {
    throw new Error(`${t.key ?? 'this ticket'} is running in a cloud session, so its location cannot be changed while it runs there (location=${loc[1] ?? 'auto'}): queue.mjs stop ${t.key ?? '<KEY>'} first (it records the session abandoned), then pin it and requeue it. Nothing written.`);
  }
  for (const [k, v] of sets) setPath(t, k, v);
  // A pin's reason (`pinned`, e.g. login-trust:<login>) belongs to the pin it was written
  // with: a location written without one, a new pin or its clearing, drops the old reason.
  if (loc && !sets.some(([k]) => k === 'pinned')) delete t.pinned;
  t.updated_at = now;
  const named = new Set(sets.map(([k]) => k.split('.')[0]));
  // A ticket recorded done keeps its PR in result.pr, the one field the merge driver and desk-q
  // read, wherever its writer kept the number (a cloud session's cloud.pr, a draft's draft_pr). Not where
  // the write sets result or result.pr itself, nor on a ticket done by another's PR, which keeps none.
  // Never an earlier round's, which a requeue keeps: a cloud PR opened before the ticket's last requeue,
  // or a PR its last status read shows closed or merged.
  const before = (at) => !!t.requeued_at && !(Date.parse(at) >= Date.parse(t.requeued_at));
  const ended = (n) => Number(t.pr_status?.pr) === n && !!t.pr_status?.state && t.pr_status.state !== 'OPEN';
  const kept = [before(t.cloud?.pr_at) ? null : t.cloud?.pr, t.draft_pr].map(Number).find((n) => Number.isInteger(n) && n > 0 && !ended(n));
  const writes = (k) => sets.some(([s]) => s === k);
  if (writes('state') && t.state === 'done' && t.result?.pr == null && kept && !writes('result') && !writes('result.pr') && !t.done_by) setPath(t, 'result.pr', kept);
  if (named.has('park')) return '';
  // `set <KEY> state=triaged` on a bare hold, as desk shows it (bareHoldText), takes its hold's park too.
  if (bare && t.state === 'triaged' && t.park) { t.park = null; return '; its hold is lifted: park=null'; }
  if (!held || !named.has('held_by') || named.has('state') || !bareHold(t)) return '';
  t.state = 'triaged';
  t.park = null;
  return '; no blocker is left, so it is released: state=triaged park=null';
}

// `set-batch k=v …` on queue `q`. `setBase(q, v)` sets the batch base, which asks origin.
export function applySetBatch(q, pairs, setBase) {
  for (const [k, raw] of pairsOf(pairs)) {
    const v = raw.trim();
    if (k === 'base') { setBase(q, v); continue; }
    setPath(q, k, coerce(v));
  }
  // A count the user set is kept as theirs: the ladder may lower `concurrency` on memory and leaves
  // `concurrency_by` alone, so `concurrency_user` is the number it raises back to.
  if (q.concurrency_by === 'user') {
    if (pairs.some((p) => p.startsWith('concurrency_by=')) || q.concurrency_user == null) q.concurrency_user = q.concurrency;
  } else delete q.concurrency_user;
}

// How long a queue write waits for the lock: 10 seconds; DESK_QUEUE_LOCK_WAIT_MS shortens it for
// tests, and anything but a positive number of milliseconds there is ignored rather than turning the
// wait into forever or nothing.
export const LOCK_WAIT_MS = Number(process.env.DESK_QUEUE_LOCK_WAIT_MS) > 0 ? Number(process.env.DESK_QUEUE_LOCK_WAIT_MS) : 10_000;

// The writer for queue `file`, read now. `waitMs` is how long a flush waits for the queue lock. The
// ticket ledger names the pass as the writer of its writes.
//   view()       the queue as it stands: the file now, with this writer's changes not yet written on top
//   apply(args)  one queue.mjs command, in memory: { ok, out } | { ok: false, why } | { direct: true }
//                for one it does not apply here (any other command, the batch base, a claim, or a
//                ticket not live in this queue), which the caller runs as queue.mjs
//   apply(['set', key, …], { when })  that set, only while `when(ticket, queue)` holds, now and when
//                written, `queue` being this writer's copy as it then stands (live tickets only);
//                { ok: true, skipped: true } when it does not hold now
//   flush({ archive, keep })  writes every change applied since the last flush, under the queue lock, and
//                with `archive` (a pass's last write, once it has handled every ticket) moves the
//                tickets done with to the archive (queue-store.mjs archivable), but for one `keep(t, key)`
//                holds for. `keep` runs under the lock, so it reads nothing slow:
//                { ok: true, wrote, version, conflicts, skipped, archived, archiveError, ops, ledgerMissed },
//                `skipped` naming the tickets whose conditional set no longer held, `ledgerMissed` why
//                the ledger lever's append for the write was missed (else null), `ledgerLegacy` how
//                many legacy_set events it appended, or, when the lock is not taken within its wait or
//                record mode refuses the write, { ok: false, why, lost } with nothing written
//   pending()    how many commands wait for the next flush, and unwritten() those commands' args
export function queueWriter(file, { waitMs = LOCK_WAIT_MS } = {}) {
  // The file's text as last read or written, so an unchanged file costs one read and no parse.
  let baseText = readFileSync(file, 'utf8');
  let base = JSON.parse(baseText);
  let mine = structuredClone(base);
  let ops = [];
  let conflicts = [];
  // The `set`s applied on a condition, { key, fields, when }, checked again under the lock at flush.
  let guards = [];

  // Takes in what other writers have written since: their changes stay, and where one changed a field
  // this writer changed too, theirs stays and the field is named at the next flush. A ticket a cut-off
  // move left here as well as in its new batch is taken out, so the next write leaves it out too.
  function rebase() {
    takeIn();
    settleMoved(file, mine);
  }
  function takeIn() {
    const text = readFileSync(file, 'utf8');
    if (text === baseText) return;
    const disk = JSON.parse(text);
    baseText = text;
    if (same(disk, base)) { base = disk; return; }
    if (!ops.length) { base = disk; mine = structuredClone(disk); return; }
    const m = mergeQueue(base, mine, disk);
    for (const c of m.conflicts) if (!conflicts.some((x) => x.ticket === c.ticket && x.field === c.field)) conflicts.push(c);
    base = disk;
    mine = m.result;
  }

  const view = () => { rebase(); return attachArchive(structuredClone(mine), file); };

  function apply(args, { when } = {}) {
    const [cmd, ...rest] = args;
    if (when) return applyIf(args, when);
    if (cmd === 'set-batch') {
      if (rest.some((p) => p.startsWith('base='))) return { direct: true };
      rebase();
      try { applySetBatch(mine, rest, () => {}); } catch (e) { return { ok: false, why: e.message }; }
      ops.push(args);
      return { ok: true, out: `batch: ${rest.join(' ')}` };
    }
    if (cmd === 'order') {
      rebase();
      const keys = layOrder(mine, rest);
      ops.push(args);
      return { ok: true, out: `spawn order: ${keys.join(' ') || 'nothing to reorder'}` };
    }
    if (!['set', 'park', 'front'].includes(cmd) || (cmd === 'park' && rest.includes('--claimed-by'))) return { direct: true };
    const [key, ...more] = rest;
    rebase();
    if (!key || !Object.hasOwn(mine.tickets ?? {}, key)) return { direct: true };
    const t = mine.tickets[key];
    let out;
    try {
      if (cmd === 'set') { const freed = applySet(t, more); out = `${key}: ${more.join(' ')}${freed}`; }
      else if (cmd === 'park') { const p = parkArgs(more); t.state = 'parked'; t.park = newPark(p.question, undefined, p.kind, p.lacks, p.act); out = `${key} parked`; }
      else out = `${key} ${toFront(mine, key)}`;
    } catch (e) { return { ok: false, why: e.message }; }
    ops.push(args);
    return { ok: true, out };
  }

  // A `set` made only while `when(ticket, queue)` holds: now, and again under the lock when it is
  // written. A ticket it no longer holds for, or not live in this queue, is left as it is: { ok,
  // skipped: true }. Under the lock the sets are checked in the order they were applied, each against
  // the queue as those before it left it, so one that depends on an earlier one taken back is too.
  function applyIf(args, when) {
    const [cmd, key, ...pairs] = args;
    if (cmd !== 'set') throw new Error(`a condition applies only to set, not ${cmd}`);
    rebase();
    const t = Object.hasOwn(mine.tickets ?? {}, key) ? mine.tickets[key] : null;
    if (!t || !when(t, mine)) return { ok: true, skipped: true, out: `${key}: not written, it changed since it was read` };
    let freed;
    try { freed = applySet(t, pairs); } catch (e) { return { ok: false, why: e.message }; }
    ops.push(args);
    // A release the set made (applySet) is taken back with it.
    guards.push({ key, fields: [...new Set([...pairs.map((p) => p.split('=')[0].split('.')[0]), ...(freed ? ['state', 'park'] : [])])], when });
    return { ok: true, out: `${key}: ${pairs.join(' ')}${freed}` };
  }

  // Under the lock, after the rebase: each conditional `set` whose ticket no longer meets its condition
  // takes back the fields it wrote, as the file has them. -> [{ key, fields }] taken back.
  function undoUnmet() {
    const undone = [];
    for (const g of guards) {
      const t = Object.hasOwn(mine.tickets ?? {}, g.key) ? mine.tickets[g.key] : null;
      if (!t || g.when(t, mine)) continue;
      const disk = base.tickets?.[g.key] ?? {};
      for (const f of g.fields) { if (Object.hasOwn(disk, f)) t[f] = structuredClone(disk[f]); else delete t[f]; }
      undone.push(g);
    }
    return undone;
  }

  // With `archive`, done tickets move to the archive even when nothing else is pending; with neither,
  // nothing is written.
  function flush({ archive = false, keep } = {}) {
    const none = () => ({ ok: true, wrote: false, version: versionOf(base), conflicts: [], skipped: [], archived: [], archiveError: null, ops: [], ledgerMissed: null });
    if (!ops.length && !archive) return none();
    const dir = `${file}.lock`;
    try {
      lock(dir, { waitMs, timeout: (pid) => new Error(`the queue is locked by pid ${pid ?? '? (no pid written yet)'}, which has held it past the ${waitMs / 1000}s wait`) });
    } catch (e) {
      const lost = ops;
      ops = []; conflicts = []; guards = []; mine = structuredClone(base);
      return { ok: false, why: e.message, lost };
    }
    let promotions = null;
    try {
      rebase();
      const skipped = undoUnmet();
      // A field a skipped set took back is not one this writer lost to another.
      const kept = conflicts.filter((c) => !skipped.some((s) => s.key === c.ticket && s.fields.includes(c.field)));
      const out = structuredClone(mine);
      let archived = []; let archiveError = null;
      const live = { ...out.tickets };
      if (archive) { try { archived = archiveDone(file, out, { keep }); } catch (e) { archiveError = e.message; } }
      if (!ops.length && !archived.length) return { ...none(), archiveError };
      out.version = versionOf(base);
      let ledger = null;
      let version;
      try {
        version = writeQueueFile(file, out, { by: 'pass', archived: Object.fromEntries(archived.map((k) => [k, live[k]])), onLedger: (l) => { ledger = l; } });
      } catch (e) {
        if (!(e instanceof LedgerRefusal)) throw e;
        // Refused by record mode: the archive's copies stay as a crash between the two writes leaves them.
        const lost = ops;
        ops = []; conflicts = []; guards = []; mine = structuredClone(base);
        return { ok: false, why: e.message, lost };
      }
      const r = { ok: true, wrote: true, version, conflicts: kept, skipped: skipped.map((s) => s.key), archived, archiveError, ops, ledgerMissed: ledger?.missed ? ledger.why : null, ledgerLegacy: ledger?.legacy ?? 0 };
      promotions = [base.promotion, out.promotion];
      base = out; baseText = readFileSync(file, 'utf8'); mine = structuredClone(out); ops = []; conflicts = []; guards = [];
      return r;
    } finally {
      unlock(dir);
      if (promotions) wakePromoted(file, ...promotions);
    }
  }

  return { view, apply, flush, pending: () => ops.length, unwritten: () => [...ops] };
}
