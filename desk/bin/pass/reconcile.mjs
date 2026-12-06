// The reconcile step: the waits code can settle, settled by code each pass, so the decider and the person
// see only what needs judgement. Six rules, each reading a typed wait state and ending in a queue verb
// that already exists, with no model. pass.mjs calls it right after decideClears, with its handlers.
//
// Config §3b "Reconcile typed waits" (auto-reconcile: off, shadow, on; unset is off) and one row per
// rule (unset is on). A rule runs at the lower of the two: at shadow it changes nothing and logs one
// would-do line per settle; off, it reads nothing.
//
// A generator (run-phase.mjs runSteps), pure: it yields each read and write as an action. Actions
// ("->" is what the handler returns):
//   landed {key}      -> intake.mjs blockerTruth(key) on the batch's base: {landed, onBase, open}
//   merged-pr {key}   -> {pr: the ticket's own merged PR with none of its PRs open, or null}, or {error}
//   tracker {key}     -> the ticket's Jira status category, or null where it cannot be read
//   evidence {key}    -> {head, base}: a failed ticket's branch head and the base's head, each null unread
//   settle {rule, shadow, id, key, verb, would, did, question, option, category, ...}
//                     -> whether the verb was carried out. verb: release | closeout {pr} | set {fields} |
//                        drop | clear-put-off {putOff, dir} | requeue | raise. At shadow nothing is
//                        carried out, and `would` is logged. `question`, `option` and `category` are its
//                        entry in the decision log; a `quiet` one is logged in reconcile.jsonl alone
//   note {rule, id, key, line}  a line said once and changing nothing (an untyped park)
//   failed {key, cause, line}   the standing line of a failed ticket this step retries or has raised
//   ledger {ledger}             what the step remembers between passes (<state>/reconcile.json)
import { createHash } from 'node:crypto';
import { isHeld, spinePark, leftPark, stoppedHold, dateHeld, personStepPark, mergedCurrent, failedWhy, heldBehindOf } from '../batch-state.mjs';
import { closedUnlanded, isEpic } from '../desk-q-eta.mjs';
import { outsideLanded } from './parks.mjs';
import { blockersOf } from '../queue-states.mjs';
import { mergedPrs } from '../queue-store.mjs';
import { parkClass, WAITING_CLASSES } from '../failure-class.mjs';
import { subjectOf } from '../decider.mjs';
import { questionKey, entryKey } from '../not-now.mjs';
import { normaliseLine } from '../evidence.mjs';
import { UNREADABLE } from '../clears-when.mjs';

export const MASTER_ROW = 'auto-reconcile';
export const RULES = Object.freeze(['reconcile-done-merged', 'reconcile-person-step', 'reconcile-landed-hold', 'reconcile-typed-clears', 'reconcile-retry', 'reconcile-put-off-cleared']);
const RANK = { off: 0, shadow: 1, on: 2 };
const modeOf = (raw, unset) => { const v = String(raw ?? '').trim().toLowerCase(); return Object.hasOwn(RANK, v) ? v : unset; };
// Each rule's mode, from `read(rowId)`: the lower of the master row (unset is off) and its own (unset is on).
export function ruleModes(read) {
  const master = modeOf(read(MASTER_ROW), 'off');
  return Object.fromEntries(RULES.map((r) => {
    const own = modeOf(read(r), 'on');
    return [r, RANK[own] < RANK[master] ? own : master];
  }));
}
export const anyRule = (modes) => Object.values(modes).some((m) => m !== 'off');

// A failed ticket is requeued on a timer at most twice per ticket, failure class and head, the first
// RETRY_WAIT_MS[0] after the pass that first saw the failure; the failure after those is the person's.
export const RETRY_WAIT_MS = Object.freeze([15 * 60 * 1000, 60 * 60 * 1000]);
export const FAILURES_MAX = RETRY_WAIT_MS.length + 1;
// How long a line said once stays said.
export const SAID_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const h = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
// What a wait is about, however it is worded: the ticket, its cause class and its subject.
export const waitSubject = (key, text) => `${key}|${parkClass(text).class}|${subjectOf(text, key) ?? questionKey(text)}`;
// Every ticket key a line of prose names, once each.
export const keysNamed = (text, pattern) => {
  const own = pattern ? [...String(text ?? '').matchAll(new RegExp(`(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`, 'gi'))].map((m) => m[0]) : [];
  const other = String(text ?? '').match(/(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]*-\d+(?![A-Za-z0-9_])/g) ?? [];
  return [...new Set([...own, ...other].map((k) => k.toUpperCase()))];
};

const claimed = (t) => !!t.park?.claim?.session;
// A parked ticket this step may act on: not one a session holds, nor a spine's or finished batch's park.
const ownPark = (t) => t.state === 'parked' && !claimed(t) && !spinePark(t) && !leftPark(t);
const waiting = (t) => (t.state === 'parked' ? ownPark(t) : t.state === 'failed' || t.state === 'triaged');

// One settle. At shadow each is yielded once, however many passes would make it.
function* settle(s, rule, a) {
  const shadow = s.modes[rule] !== 'on';
  if (shadow) {
    const said = `shadow|${rule}|${a.id}`;
    if (s.ledger.said[said]) return false;
    s.ledger.said[said] = s.passAt;
  }
  const ok = yield { type: 'settle', rule, shadow, ...a };
  return !shadow && !!ok;
}
const on = (s, rule) => s.modes[rule] !== 'off';

// A waiting ticket Done in Jira with its own PR merged is recorded done. One sent back for work after a
// merge (an after-merge tail, or a merge kept from an earlier round) is not finished by that merge.
function* doneMerged(t, s) {
  if (!waiting(t) || t.merged_tail != null || !s.trackerKeys.has(t.key)) return false;
  const recorded = [t.result?.pr, t.draft_pr, t.pr_status?.pr].some((n) => n != null);
  if (!recorded && !t.branch) return false;
  // The cheaper read goes first: a PR's state where one is recorded, else the ticket's status.
  if (!recorded && (yield { type: 'tracker', key: t.key }) !== 'done') return false;
  const own = yield { type: 'merged-pr', key: t.key };
  if (own?.pr == null || mergedPrs(t).some((p) => p.pr === Number(own.pr))) return false;
  if (recorded && (yield { type: 'tracker', key: t.key }) !== 'done') return false;
  return yield* settle(s, 'reconcile-done-merged', {
    id: `${t.key}|${own.pr}`, key: t.key, verb: 'closeout', pr: Number(own.pr), category: 'tracker',
    would: `would record it done, Done in Jira with its PR #${own.pr} merged`,
    did: `recorded done: Done in Jira with its PR #${own.pr} merged`,
    question: `${t.key} is Done in Jira and PR #${own.pr} merged: record it done?`, option: 'record it done',
  });
}

// A person's step in this batch, marked Done in Jira, is dropped with what was put off about it.
function* personStepTicket(t, s) {
  if (!personStepPark(t) || claimed(t) || (yield { type: 'tracker', key: t.key }) !== 'done') return false;
  return yield* settle(s, 'reconcile-person-step', {
    id: `${t.key}|drop`, key: t.key, verb: 'drop', question: `${t.key} is your own step and is Done in Jira: drop it from the batch and clear its not-now?`,
    option: 'drop it and clear its not-now', category: 'tracker',
    would: 'would drop it, your step being Done in Jira, and clear its not-now', did: 'your step is Done in Jira: dropped from the batch, its not-now cleared',
  });
}
// A step in no batch (needs-you's `step:<KEY>` item) put off, and since marked Done: the put-off goes.
function* personStepPutOffs(s) {
  for (const e of s.stepPutOffs) {
    const key = e.ticket.slice('step:'.length);
    if (s.tickets[key] || (yield { type: 'tracker', key }) !== 'done') continue;
    yield* settle(s, 'reconcile-person-step', {
      id: `${e.ticket}|${questionKey(e.question)}`, key: e.ticket, verb: 'clear-put-off', putOff: { ticket: e.ticket, cause: e.cause, subject: e.subject, question: e.question }, dir: e.dir, category: 'tracker',
      question: `Your step ${key} is Done in Jira: clear its not-now?`, option: 'clear its not-now',
      would: `would clear its not-now, ${key} being Done in Jira`, did: `${key} is Done in Jira: its not-now cleared`,
    });
  }
}

// Whether blocker `p` of held ticket `t` has its code on this batch's base. One in this batch has once its
// current work merged, or, recorded done, once git has a merged PR of it there and none open. One in no
// batch lands by the rule the outside holds use (pass/parks.mjs outsideLanded).
function* hasLanded(t, p, s, truths) {
  function* truth() {
    if (!truths.has(p)) truths.set(p, yield { type: 'landed', key: p });
    return truths.get(p);
  }
  const onBase = (r) => r?.onBase === true && !r.open?.length;
  const o = s.tickets[p];
  if (o) {
    if (mergedCurrent(s.tickets, p)) return true;
    return o.state === 'done' && onBase(yield* truth());
  }
  const b = (s.triage[t.key]?.blockers ?? []).find((x) => x?.key === p);
  // Only a blocker that could have landed is read: the rule itself is parks.mjs outsideLanded.
  if (!b || closedUnlanded(b) || (b.category !== 'done' && isEpic({ name: b.type }))) return false;
  return outsideLanded(b, yield* truth());
}
function* landedHold(t, s, truths) {
  if (!isHeld(t) || stoppedHold(t) || dateHeld(t) || claimed(t)) return false;
  const by = blockersOf(t);
  if (!by.length) return false;
  for (const p of by) if (!(yield* hasLanded(t, p, s, truths))) return false;
  const what = `${by.join(', ')} landed on ${s.base}`;
  return yield* settle(s, 'reconcile-landed-hold', {
    id: `${t.key}|${by.join(',')}`, key: t.key, verb: 'release', category: 'engineering',
    would: `would release its hold: ${what}`, did: `hold released: ${what}`,
    question: `${t.key} was held behind ${by.join(', ')}, and ${what}: release it?`, option: 'release it',
  });
}

// An unreadable clears-when naming exactly one other ticket waits on that ticket being done. One naming
// several is left as it is, and said once for its ticket, cause and subject.
function* typedClears(t, s, ledger) {
  const c = t.park?.clears_when;
  if (!ownPark(t) || isHeld(t) || c?.kind !== UNREADABLE) return;
  // Other tickets only: its own key names nothing it waits on. A token of another project's shape counts, so a doubtful wait is left.
  const keyRe = s.ticketPattern ? new RegExp(`^(?:${s.ticketPattern})$`, 'i') : null;
  const keys = keysNamed(c.text, s.ticketPattern).filter((k) => k !== t.key.toUpperCase());
  if (keys.length >= 2) {
    const id = `untyped|${waitSubject(t.key, c.text)}`;
    if (ledger.said[id]) return;
    ledger.said[id] = s.passAt;
    yield { type: 'note', rule: 'reconcile-typed-clears', id, key: t.key, line: `untyped: its clears-when "${c.text}" names ${keys.join(', ')}, so it is left as it is` };
    return;
  }
  const [key] = keys;
  if (!key || !keyRe || !keyRe.test(key)) return;
  yield* settle(s, 'reconcile-typed-clears', {
    id: `${t.key}|${key}|${h(c.text)}`, key: t.key, verb: 'set', category: 'engineering',
    fields: [`park.clears_when=${JSON.stringify({ kind: 'ticket-done', ticket: key })}`],
    would: `would type its clears-when "${c.text}" as ticket ${key} done`, did: `clears-when "${c.text}" typed as ticket ${key} done`,
    question: `${t.key} waits on "${c.text}": read it as ticket ${key} done?`, option: `ticket ${key} done`,
  });
}

// Whether what put-off `e` hid has settled: the ticket it is keyed to is no longer parked on that
// question (a park's put-off) or has its current work merged or is done with no PR (any other's: a PR
// closed unmerged still waits on drop or requeue), and no ticket of `tickets`
// is still held behind it. A put-off for a ticket not in `tickets` is left: nothing here says what
// became of it.
export function putOffCleared(e, tickets) {
  const t = tickets?.[e?.ticket];
  if (!t || e.claim) return false;
  const own = (e.cause ?? 'park') === 'park'
    ? !(t.state === 'parked' && entryKey({ ticket: t.key, question: t.park?.question ?? '' }) === entryKey(e))
    : mergedCurrent(tickets, t.key) || (t.state === 'done' && t.result?.pr == null);
  return own && heldBehindOf({ tickets }, t.key).size === 0;
}
// A put-off whose hold has cleared is removed, and nothing is said to the person.
function* clearedPutOffs(s) {
  for (const e of s.putOffs ?? []) {
    if (!putOffCleared(e, s.tickets)) continue;
    yield* settle(s, 'reconcile-put-off-cleared', {
      id: `${entryKey(e)}|${e.at}`, key: e.ticket, verb: 'clear-put-off', quiet: true, category: 'tracker',
      putOff: { ticket: e.ticket, cause: e.cause ?? null, subject: e.subject ?? null, question: e.question }, dir: s.putOffDir,
      would: `would clear its put-off "${e.question}", which holds nothing now`, did: `put-off "${e.question}" cleared: it holds nothing now`,
      question: `${e.ticket}'s put-off "${e.question}" holds nothing now: clear it?`, option: 'clear it',
    });
  }
}

// A failed ticket is requeued only on changed evidence (its head moved while it stayed failed, or the base
// moved under a red base) or on its timer; its third failure at one class and head is raised to the
// person, once while the head and failure signature are unchanged. A class that waits on a person or a
// blocker is never retried: no worker can supply what it waits for.
function* retry(t, s, ledger) {
  const why = failedWhy(t);
  const cause = parkClass(why).class;
  if (WAITING_CLASSES.includes(cause)) { delete ledger.retries[t.key]; return; }
  const ev = yield { type: 'evidence', key: t.key };
  if (!ev?.head || !ev.base) return;
  const sig = h(normaliseLine(why));
  const episode = String(t.failed?.at ?? t.updated_at ?? '');
  const now = Date.parse(s.passAt);
  const was = ledger.retries[t.key];
  const same = !!was && was.cause === cause && was.head === ev.head;
  const moved = !!was && was.cause === cause && was.episode === episode && was.head !== ev.head;
  let r = was;
  if (!same || was.episode !== episode) {
    // Counted per cause and head, so failures alternating between two classes still reach the limit.
    const ck = `${cause}|${ev.head}`;
    const counts = { ...(was?.counts ?? (was ? { [`${was.cause}|${was.head}`]: was.failures } : {})) };
    const failures = (counts[ck] ?? 0) + 1;
    counts[ck] = failures;
    r = { cause, head: ev.head, base: ev.base, sig, episode, failures, counts,
      due: failures < FAILURES_MAX ? new Date(now + RETRY_WAIT_MS[failures - 1]).toISOString() : null,
      ...(same && was.raised ? { raised: was.raised } : {}) };
    ledger.retries[t.key] = r;
  }
  const at = String(ev.head).slice(0, 9);
  if (r.failures >= FAILURES_MAX) {
    const line = `${t.key}: FAILED ${r.failures} times (${cause}) at head ${at}: ${why} — requeue it (queue.mjs requeue ${t.key}), finish it by hand, or drop it`;
    if (r.raised !== r.sig) {
      const raised = yield* settle(s, 'reconcile-retry', {
        id: `${t.key}|${cause}|${r.head}|${r.sig}|raise`, key: t.key, verb: 'raise', category: 'engineering',
        would: `would raise it to you: failed ${r.failures} times (${cause}) at head ${at}`, did: `raised to you: failed ${r.failures} times (${cause}) at head ${at}`,
        question: `${t.key} failed ${r.failures} times (${cause}) at head ${at}: retry it again?`, option: 'stop retrying and raise it',
      });
      if (raised) r.raised = r.sig;
    }
    if (s.modes['reconcile-retry'] === 'on') yield { type: 'failed', key: t.key, cause: 'step', line };
    return;
  }
  const changed = moved ? `its head moved from ${String(was.head).slice(0, 9)} to ${at}`
    : cause === 'base red' && r.base !== ev.base ? `the base moved to ${String(ev.base).slice(0, 9)}` : null;
  if (r.refused !== episode && (changed || now >= Date.parse(r.due))) {
    const on_ = changed ?? `retry ${r.failures} of ${RETRY_WAIT_MS.length} is due`;
    const done = yield* settle(s, 'reconcile-retry', {
      id: `${t.key}|${episode}|${r.head}|requeue`, key: t.key, verb: 'requeue', category: 'engineering',
      would: `would requeue it (${cause}): ${on_}`, did: `requeued (${cause}): ${on_}`,
      question: `${t.key} failed (${cause}) at head ${at}, and ${on_}: requeue it?`, option: 'requeue it',
    });
    if (done) return;
    if (s.modes['reconcile-retry'] === 'on') r.refused = episode;
  }
  if (s.modes['reconcile-retry'] === 'on' && r.refused !== episode) {
    yield { type: 'failed', key: t.key, cause: 'timer', line: `${t.key}: FAILED (${why}) — reconcile requeues it at ${r.due}, or sooner on changed evidence` };
  }
}

// The snapshot: tickets, triage (each ticket's triage record), modes (ruleModes), ledger (what the last
// passes left), passAt (ISO), base (the batch's base), trackerKeys, ticketPattern (§4 Ticket key pattern),
// stepPutOffs ([{ticket: 'step:<KEY>', question, dir}], the put-off step items), putOffs (the batch's
// not-now entries) and putOffDir (the state folder that register is in).
export function* decideReconcile(s) {
  const kept = Object.entries(s.ledger?.said ?? {}).filter(([, at]) => Date.parse(s.passAt) - Date.parse(at) < SAID_KEEP_MS);
  const ledger = { said: Object.fromEntries(kept), retries: { ...s.ledger?.retries } };
  for (const k of Object.keys(ledger.retries)) if (!s.tickets[k] || s.tickets[k].state === 'done') delete ledger.retries[k];
  const view = { ...s, ledger };
  const truths = new Map();
  for (const t of Object.values(s.tickets)) {
    if (t.state === 'done' || t.state === 'running') continue;
    if (on(s, 'reconcile-done-merged') && (yield* doneMerged(t, view))) continue;
    if (on(s, 'reconcile-person-step') && (yield* personStepTicket(t, view))) continue;
    if (on(s, 'reconcile-landed-hold') && (yield* landedHold(t, view, truths))) continue;
    if (on(s, 'reconcile-typed-clears')) yield* typedClears(t, view, ledger);
    if (on(s, 'reconcile-retry') && t.state === 'failed') yield* retry(t, view, ledger);
  }
  if (on(s, 'reconcile-person-step')) yield* personStepPutOffs(view);
  if (on(s, 'reconcile-put-off-cleared')) yield* clearedPutOffs(view);
  yield { type: 'ledger', ledger };
}
