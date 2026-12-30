// The reconcile step: the waits code can settle, settled by code each pass, so the decider and the person
// see only what needs judgement. Six rules, each reading a typed wait state and ending in a queue verb
// that already exists, with no model. pass.mjs calls it right after decideClears, with its handlers.
// When a subject lands, every wait keyed to it closes in that pass (reconcile-keyed-waits): a park on
// `ticket <KEY> done` once KEY's PR merged into the base, an ask whose `until` names PRs once they and
// its tickets merged, and the not-now put-offs of each wait it closes or hold it releases.
//
// Config §3b "Reconcile typed waits" (auto-reconcile: off, shadow, on; unset is off) and one row per
// rule (unset is on). A rule runs at the lower of the two: at shadow it changes nothing and logs one
// would-do line per settle; off, it reads nothing. The one wait closed whatever the rows say is a question
// kept from a park the pass cleared (keyedAsks).
//
// A generator (run-phase.mjs runSteps), pure: it yields each read and write as an action. Actions
// ("->" is what the handler returns):
//   landed {key}      -> intake.mjs blockerTruth(key) on the batch's base: {landed, onBase, open}
//   merged-pr {key}   -> {pr: the ticket's own merged PR with none of its PRs open, or null}, {pr: null,
//                        open: the first of its PRs still open}, or {error}
//   tracker {key}     -> the ticket's Jira status category, or null where it cannot be read
//   evidence {key}    -> {head, base}: a failed ticket's branch head and the base's head, each null unread
//   pr-state {pr}     -> { state: OPEN | CLOSED | MERGED, mergedAt }, or null unread
//   edge-owner {key, blocker} -> the wait graph's { owner, outside } for blocker of held ticket key
//   worktree {wt, pr} -> { users, dirty, unpushed, branch, head, onPr } (settle.mjs worktreeRead), null where unread
//   issue {key}       -> settle.mjs issueOf of the issue, { exists: false } where Jira has no such issue,
//                        or null unread
//   contains {head, pr, of, ofPr} -> whether PR pr's head holds commit `of`, PR ofPr's head (settle.mjs
//                        headContains): true, false, or null where git cannot say
//   settle {rule, shadow, id, key, verb, would, did, question, option, category, ...}
//                     -> whether the verb was carried out. verb: release | closeout {pr} | set {fields} |
//                        drop | clear-put-off {putOff, dir} | requeue {what?} | raise | close {pr, comment} |
//                        link {other} (key is blocked by other) | unlink {other} | drop-ask {ask, until, dir}
//                        (only while the ask still waits on that `until`) |
//                        adopt {fields, pr, close, comment}: the fields set, then PR pr closed if close |
//                        drop-worktree {wt, branch, head}. A closeout is refused while the ticket's PR is open. At
//                        shadow nothing is carried out, and `would` is logged. `question`, `option` and
//                        `category` are its entry in the decision log; a `quiet` one is logged in
//                        reconcile.jsonl alone
//   note {rule, id, key, line}  a line said once and changing nothing (an untyped park, a precondition
//                               a settle verb found unmet)
//   wait {key, cause, line}     a line for the person this pass (a PR close §3 asks for, two PRs neither
//                               of which holds the other, a finished ticket's worktree kept for the work
//                               it holds, a ticket Done in Jira whose PR is still open)
//   lift {rule, key, putOff, dir}  clear a put-off (not-now.mjs clearPutOff) of what a settle just closed
//   failed {key, cause, line}   the standing line of a failed ticket this step retries or has raised
//   ledger {ledger}             what the step remembers between passes (<state>/reconcile.json)
import { createHash } from 'node:crypto';
import { isHeld, holdsKept, stoppedHold, dateHeld, personStepPark, mergedCurrent, failedWhy, needsSession, heldBehindOf } from '../batch-state.mjs';
import { PR_UNTIL } from '../asks.mjs';
import { closedUnlanded, isEpic } from '../desk-q-eta.mjs';
import { outsideLanded } from './parks.mjs';
import { openPrLine, keysOf, stepWait } from './shared.mjs';
import { blockersOf } from '../queue-states.mjs';
import { mergedPrs } from '../queue-store.mjs';
import { parkClass, WAITING_CLASSES } from '../failure-class.mjs';
import { subjectOf } from '../decider.mjs';
import { questionKey, entryKey } from '../not-now.mjs';
import { normaliseLine } from '../evidence.mjs';
import { claimed, ownPark, clearsKeys, typedKey, KEYED_WAITS } from '../reconcile-modes.mjs';
import { releaseLanded, closeSuperseded, adoptPr, adoptedOf, notDeskPr, dropWorktree, supersedingPr, prTicket, ranId, RELEASE_LANDED, CLOSE_SUPERSEDED, ADOPT_PR,
  CLOSE_GRANT, DROP_WORKTREE,
  linkMirror, blockedByLines, LINK_MIRROR, LINK_GRANT, MIRROR_EVERY_MS, MIRROR_WALK_MAX } from './settle.mjs';
import { projectOf } from '../link-requests.mjs';
import { DEAD_ROOTS_ROW, personMoves } from '../wait-graph.mjs';

export { MASTER_ROW, RULES, KEYED_WAITS, ruleModes, modesUnder, anyRule, keysNamed } from '../reconcile-modes.mjs';

// What each rule recommends the person do with an item it raises to them: its settle refused, or, for
// the retry rule, its retries spent. Written per rule, never by a model; <KEY> is the item's ticket and
// <OPTION> the option its settle would have taken.
export const RECOMMENDS = Object.freeze({
  'reconcile-done-merged': 'record it done: its own PR merged and it is Done in Jira',
  'reconcile-person-step': 'drop it from the batch and clear its not-now: the step is Done in Jira',
  'reconcile-landed-hold': 'release its hold: every blocker it waits on is on the base',
  'reconcile-typed-clears': 'restate its clears-when as <OPTION>, the one ticket it waits on, or as none',
  'reconcile-retry': 'read its log, then finish it by hand or drop it; requeue it (queue.mjs requeue <KEY>) only once the failure is understood',
  [KEYED_WAITS]: 'settle <KEY> by hand, as everything it waits on has merged: requeue its park (queue.mjs requeue <KEY>), or take it on yourself where it is lane C or D or the ask gate put it to you, or close its ask; then clear its not-now',
  'reconcile-put-off-cleared': 'clear its put-off by hand (not-now.mjs clear <KEY> "<its question>"): it holds nothing now',
  // The settle verbs (pass/settle.mjs) run through the same settle handler, so a refused one is raised too.
  [RELEASE_LANDED]: 'release its hold: every blocker it waits on is on the base',
  [CLOSE_SUPERSEDED]: 'close its PR unmerged: another PR for <KEY> merged and supersedes it',
  [LINK_MIRROR]: '<OPTION> by hand with desk-jira, so its Blocks links match its "Blocked by" lines, or change the line',
  [ADOPT_PR]: '<OPTION> by hand: first queue.mjs set <KEY> with result.pr and branch as the kept PR’s, and draft_pr=null where it names the other, then gh pr close the other unmerged; the PR kept holds every commit of the one closed',
  [DROP_WORKTREE]: 'remove its worktree and branch by hand (git worktree remove, then git branch -D): <KEY> is finished and its worktree holds nothing a remote lacks',
});
// An item rule `rule` raises for `{key, option}`: {ok: true, line} with the rule's recommendation after
// `line`, or {ok: false, why} where the rule defines none or its text needs an option the item lacks,
// so no item reaches the person without one.
export function raisedItem(rule, { key, option = null }, line, recommends = RECOMMENDS) {
  const rec = String(recommends[rule] ?? '').trim();
  if (!rec) return { ok: false, why: `rule ${rule} defines no recommendation, so its item was refused` };
  if (rec.includes('<OPTION>') && !option) return { ok: false, why: `rule ${rule}'s recommendation names the option it settles, and its item gave none, so it was refused` };
  return { ok: true, line: `${line} — Recommended: ${rec.replaceAll('<KEY>', key).replaceAll('<OPTION>', option ?? '')}` };
}

// A failed ticket is requeued on a timer at most twice per ticket, failure class and head, the first
// RETRY_WAIT_MS[0] after the pass that first saw the failure; the failure after those is the person's.
export const RETRY_WAIT_MS = Object.freeze([15 * 60 * 1000, 60 * 60 * 1000]);
export const FAILURES_MAX = RETRY_WAIT_MS.length + 1;
// How long a line said once stays said.
export const SAID_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const h = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
// What a wait is about, however it is worded: the ticket, its cause class and its subject.
export const waitSubject = (key, text) => `${key}|${parkClass(text).class}|${subjectOf(text, key) ?? questionKey(text)}`;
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
// One Done in Jira with a PR of its still open closes nothing: the person is told once a pass, naming the PR.
// A ticket it may not record done (held, claimed, a spine's or finished batch's park, queued) still gets
// that item: its recorded PR is read, and Jira only where the PR is open.
function* doneMerged(t, s) {
  if (t.merged_tail != null || !s.trackerKeys.has(t.key)) return false;
  const recorded = [t.result?.pr, t.draft_pr, t.pr_status?.pr].some((n) => n != null);
  if (!recorded && !t.branch) return false;
  let status;
  function* jiraDone() {
    if (status === undefined) status = yield { type: 'tracker', key: t.key };
    return status === 'done';
  }
  if (!waiting(t)) {
    if (!recorded) return false;
    const own = yield { type: 'merged-pr', key: t.key };
    if (own?.open != null && (yield* jiraDone())) yield* openPrDone(t, own.open, s);
    return false;
  }
  // The cheaper read goes first: a PR's state where one is recorded, else the ticket's status.
  if (!recorded && !(yield* jiraDone())) return false;
  const own = yield { type: 'merged-pr', key: t.key };
  if (own?.open != null) {
    if (yield* jiraDone()) yield* openPrDone(t, own.open, s);
    return false;
  }
  if (own?.pr == null || mergedPrs(t).some((p) => p.pr === Number(own.pr))) return false;
  if (recorded && !(yield* jiraDone())) return false;
  return yield* settle(s, 'reconcile-done-merged', {
    id: `${t.key}|${own.pr}`, key: t.key, verb: 'closeout', pr: Number(own.pr), category: 'tracker',
    would: `would record it done, Done in Jira with its PR #${own.pr} merged`,
    did: `recorded done: Done in Jira with its PR #${own.pr} merged`,
    question: `${t.key} is Done in Jira and PR #${own.pr} merged: record it done?`, option: 'record it done',
  });
}

// Done in Jira, its PR #n still open: one item for the person each pass at on, said once at shadow.
function* openPrDone(t, n, s) {
  const line = openPrLine(t.key, n, s.repo);
  if (s.modes['reconcile-done-merged'] === 'on') yield stepWait(t.key, line);
  else yield* noteOnce(s, 'reconcile-done-merged', `${t.key}|open|${n}`, t.key, `would ask about it: ${line}`);
}

// A person's step in this batch, marked Done in Jira, is dropped with what was put off about it.
function* personStepTicket(t, s) {
  if (!personStepPark(t) || claimed(t) || (yield { type: 'tracker', key: t.key }) !== 'done') return false;
  return yield* settle(s, 'reconcile-person-step', {
    id: `${t.key}|drop`, key: t.key, verb: 'drop', question: `${t.key} is a person's step and is Done in Jira: drop it from the batch and clear its not-now?`,
    option: 'drop it and clear its not-now', category: 'tracker',
    would: 'would drop it, the step being Done in Jira, and clear its not-now', did: 'the step is Done in Jira: dropped from the batch, its not-now cleared',
  });
}
// A step in no batch (needs-you's `step:<KEY>` item) put off, and since marked Done: the put-off goes.
function* personStepPutOffs(s) {
  for (const e of s.stepPutOffs) {
    const key = e.ticket.slice('step:'.length);
    if (s.tickets[key] || (yield { type: 'tracker', key }) !== 'done') continue;
    yield* settle(s, 'reconcile-person-step', {
      id: `${e.ticket}|${questionKey(e.question)}`, key: e.ticket, verb: 'clear-put-off', putOff: { ticket: e.ticket, cause: e.cause, subject: e.subject, question: e.question }, dir: e.dir, category: 'tracker',
      question: `Step ${key} is Done in Jira: clear its not-now?`, option: 'clear its not-now',
      would: `would clear its not-now, ${key} being Done in Jira`, did: `${key} is Done in Jira: its not-now cleared`,
    });
  }
}

// Whether blocker `p` of held ticket `t` has its code on this batch's base. One in this batch has once its
// current work merged, or, recorded done, once git has a merged PR of it there and none open. One in no
// batch lands by the rule the outside holds use (pass/parks.mjs outsideLanded).
function* hasLanded(t, p, s, truths) {
  if (s.tickets[p]) return yield* subjectLanded(p, s, truths);
  const b = (s.triage[t.key]?.blockers ?? []).find((x) => x?.key === p);
  // Only a blocker that could have landed is read: the rule itself is parks.mjs outsideLanded.
  if (!b || closedUnlanded(b) || (b.category !== 'done' && isEpic({ name: b.type }))) return false;
  if (!truths.has(p)) truths.set(p, yield { type: 'landed', key: p });
  return outsideLanded(b, truths.get(p));
}
// A line said once while its id is kept (SAID_KEEP_MS).
function* noteOnce(s, rule, id, key, line) {
  if (s.ledger.said[id]) return;
  s.ledger.said[id] = s.passAt;
  yield { type: 'note', rule, id, key, line };
}
// Landed holds are released by the settle verb where its row is not off, else by the reconcile rule.
const landedRule = (s) => ((s.modes[RELEASE_LANDED] ?? 'off') !== 'off' ? RELEASE_LANDED : 'reconcile-landed-hold');
// Under config §3b wait-graph-dead-roots, a landed blocker whose next move the wait graph gives the person
// (`edge-owner`) is the person's edge, and the pass never releases the hold on it; one outside every batch
// that has landed has no move left, so it is desk's. An owner that could not be read keeps the hold. At
// shadow it is said once and the hold goes on as before. -> whether the hold is kept.
function* personEdge(t, by, s, rule) {
  const mode = s.deadRoots ?? 'off';
  if (mode === 'off') return false;
  for (const p of by) {
    const o = yield { type: 'edge-owner', key: t.key, blocker: p };
    if (o && !personMoves(o)) continue;
    const line = o ? `a person moves ${p} next in the wait graph, so the pass never releases ${t.key} from it`
      : `who moves ${p} next could not be read from the wait graph, so ${t.key} is not released from it this pass`;
    yield* noteOnce(s, rule, `${t.key}|person-edge|${p}|${mode}`, t.key, mode === 'on' ? `hold kept: ${line}` : `(shadow ${DEAD_ROOTS_ROW}) would keep the hold: ${line}`);
    if (mode === 'on') return true;
  }
  return false;
}
function* landedHold(t, s, truths) {
  if (!isHeld(t) || stoppedHold(t) || dateHeld(t) || claimed(t)) return false;
  const by = blockersOf(t);
  if (!by.length) return false;
  const rule = landedRule(s);
  const what = `${by.join(', ')} landed on ${s.base}`;
  const ask = { question: `${t.key} was held behind ${by.join(', ')}, and ${what}: release it?`, option: 'release it' };
  if (rule !== RELEASE_LANDED) {
    for (const p of by) if (!(yield* hasLanded(t, p, s, truths))) return false;
    if (yield* personEdge(t, by, s, rule)) return false;
    const released = yield* settle(s, rule, { id: `${t.key}|${by.join(',')}`, key: t.key, verb: 'release', category: 'engineering',
      would: `would release its hold: ${what}`, did: `hold released: ${what}`, ...ask });
    if (released) yield* liftPutOffs(s, t.key, 'held');
    return released;
  }
  // Read up to the first blocker not landed; those after it are left unread.
  const read = [];
  for (const p of by) {
    const landed = yield* hasLanded(t, p, s, truths);
    read.push({ key: p, landed });
    if (!landed) break;
  }
  const st = { key: t.key, base: s.base, blockers: [...read, ...by.slice(read.length).map((key) => ({ key, landed: null }))] };
  const pre = releaseLanded.preconditions(st);
  if (!pre.ok) { yield* noteOnce(s, rule, `${t.key}|unmet|${pre.why}`, t.key, `hold kept: ${pre.why}`); return false; }
  if (yield* personEdge(t, by, s, rule)) return false;
  const ran = ranId(rule, t.key, [...by].sort().join(','));
  // Held again since the release, by a person, when the ticket was written after it: one unchanged since
  // (`was`, its updated_at at the release) is a release whose queue write was lost, so it runs again.
  const prior = s.ledger.ran[ran];
  if (prior && (t.updated_at ?? null) !== (prior.was ?? null)) {
    yield* noteOnce(s, rule, `${ran}|again`, t.key, `hold kept: it was released behind ${by.join(', ')} at ${prior.at} and held again since, so it is not released again`);
    return false;
  }
  st.outside = String(t.held_outside ?? '').split('|').filter((k) => k && by.includes(k));
  const undo = releaseLanded.undo(st);
  const done = yield* settle(s, rule, { id: `${t.key}|${by.join(',')}`, key: t.key, ...releaseLanded.act(st), category: 'engineering', undo,
    would: `would release its hold: ${what} (undo: ${undo})`, did: `hold released: ${what} (undo: ${undo})`, ...ask });
  if (done) {
    s.ledger.ran[ran] = { at: s.passAt, key: t.key, was: t.updated_at ?? null };
    yield* liftPutOffs(s, t.key, 'held');
  }
  return done;
}

// What the person put off about `item` (a ticket, or `ask:<n>`), once a settle has closed it: each
// put-off goes, deadline and all, so nothing keyed to finished work is asked again. At on; at shadow it
// is said once; off, the put-offs stay as they were. `cause` keeps it to the put-offs of the wait closed
// (needs-you putOffKey: `park` for a park, `held` for a hold), so another item of the ticket keeps its own.
function* liftPutOffs(s, item, cause = null) {
  const mode = s.modes[KEYED_WAITS] ?? 'off';
  for (const e of s.putOffs ?? []) {
    if (e.ticket !== item || mode === 'off' || (cause && (e.cause || 'park') !== cause)) continue;
    const putOff = { ticket: e.ticket, cause: e.cause ?? null, subject: e.subject ?? null, question: e.question };
    if (mode === 'on') { s.lifted?.add(`${e.dir}|${entryKey(putOff)}`); yield { type: 'lift', rule: KEYED_WAITS, key: item, putOff, dir: e.dir }; }
    else yield* noteOnce(s, KEYED_WAITS, `${item}|lift|${questionKey(e.question)}`, item, `would lift its not-now "${e.question}" with it`);
  }
}

// Whether ticket `p` has its code on the batch's base: a merged PR of it there with none open (intake.mjs
// blockerTruth, read once a pass per key). One in this batch has once its current work merged, or,
// recorded done, once git says so too: one sent back for work has not.
function* subjectLanded(p, s, truths) {
  const o = s.tickets[p];
  if (o && mergedCurrent(s.tickets, p)) return true;
  if (o && o.state !== 'done') return false;
  if (!truths.has(p)) truths.set(p, yield { type: 'landed', key: p });
  const r = truths.get(p);
  return r?.onBase === true && !r.open?.length;
}

// A park waiting on `ticket <KEY> done` is settled once KEY's PR has merged into the base, whatever KEY's
// Jira says: requeued with the condition for its worker, its not-now lifted. A lane left for a person,
// or a park the ask gate put to the person, is never requeued for a worker: its wait is settled by
// handing it to the person, or to whoever else takes the ticket's step (`s.ownerOf`, by name), its
// clears-when recorded none with why (park.stale, which needs-you shows) and its not-now lifted, so it is no
// longer shown as waiting on finished work.
function* keyedPark(t, s, truths) {
  const c = t.park?.clears_when;
  if (!ownPark(t) || isHeld(t) || c?.kind !== 'ticket-done' || !c.ticket) return false;
  const p = String(c.ticket).toUpperCase();
  if (p === t.key.toUpperCase() || !(yield* subjectLanded(p, s, truths))) return false;
  const what = `${p} merged into ${s.base}`;
  const other = s.ownerOf?.(t.key) ?? null, who = other ?? 'you';
  const theirs = t.park?.gate?.asked ? `the ask gate put it to ${who}` : needsSession(t) ? `it is lane ${t.lane ?? 'C or D'}, which no worker resumes` : null;
  if (theirs) {
    const stale = `its wait on ${p} is over (${what}), and ${theirs}: it is ${other ? `${other}'s` : 'yours'} to take on`;
    const handed = yield* settle(s, KEYED_WAITS, {
      id: `${t.key}|park|${p}|yours`, key: t.key, verb: 'set', category: 'engineering',
      fields: [`park.clears_when=${JSON.stringify({ kind: 'none' })}`, `park.stale=${stale}`],
      would: `would hand its park to ${who}: it waits on ${p} done, and ${what}, but ${theirs}`,
      did: `park handed to ${who}: it waited on ${p} done, and ${what}, but ${theirs}`,
      question: `${t.key} is parked until ${p} is done, and ${what}, but ${theirs}: hand it to ${other ?? 'the person'}?`, option: `hand it to ${other ?? 'the person'}`,
    });
    if (handed) yield* liftPutOffs(s, t.key, 'park');
    return handed;
  }
  const done = yield* settle(s, KEYED_WAITS, {
    id: `${t.key}|park|${p}`, key: t.key, verb: 'requeue', what, category: 'engineering',
    would: `would requeue it: its park waits on ${p} done, and ${what}`, did: `requeued: its park waited on ${p} done, and ${what}`,
    question: `${t.key} is parked until ${p} is done, and ${what}: requeue it?`, option: 'requeue it',
  });
  if (done) yield* liftPutOffs(s, t.key, 'park');
  return done;
}

// A hold released by any step (the merge driver's release_chain, the pass's release-due, a triage park's
// lifted holds, an outside hold, a person) leaves its not-now behind it: each `held` put-off of a queued
// ticket that no longer holds is lifted in the pass after, deadline and all. One still held keeps its own.
// A hold shown as its own item (needs-you `link:<T>:<B>`, cause `link`, or `unpromoted:<T>:<B>`, cause
// `unpromoted`) is put off under that item's key, so it goes the same way once queued T no longer waits
// on B: no hold on it, no merge order on it, and no link marker (Won't Do, dropped, cycle) still naming it.
const HOLD_ITEMS = { link: 'link', unpromoted: 'unpromoted' };
const LINK_MARKERS = ['wont_do_link', 'dropped_link', 'cycle_link'];
export function holdItemGone(tickets, item) {
  const m = /^(link|unpromoted):([^:]+):(.+)$/.exec(String(item));
  const t = m && tickets[m[2]];
  if (!t) return false;
  const b = m[3];
  if (holdsKept(t) && blockersOf(t).includes(b)) return false;
  if (keysOf(t.merge_after).includes(b)) return false;
  return m[1] !== 'link' || !LINK_MARKERS.some((f) => keysOf(t[f]).includes(b));
}
function* releasedHolds(s) {
  const gone = new Set((s.putOffs ?? []).filter((e) => e.cause === 'held' && s.tickets[e.ticket] && !holdsKept(s.tickets[e.ticket])).map((e) => e.ticket));
  for (const k of gone) yield* liftPutOffs(s, k, 'held');
  const items = new Map((s.putOffs ?? []).filter((e) => HOLD_ITEMS[e.cause] && String(e.ticket).startsWith(`${e.cause}:`) && holdItemGone(s.tickets, e.ticket)).map((e) => [e.ticket, e.cause]));
  for (const [k, cause] of items) yield* liftPutOffs(s, k, cause);
}

// An ask (asks.mjs) whose `until` names PRs (#<n>) is closed once every PR it names has merged and every
// ticket it names is finished (the snapshot's `finished`). One naming tickets only is pruneAsks's.
// An `always` one (stuck-prs.mjs keptPark) is closed as at on, whatever the rule's mode.
function* keyedAsks(view) {
  for (const a of view.asks ?? []) {
    const s = a.always ? { ...view, modes: { ...view.modes, [KEYED_WAITS]: 'on' } } : view;
    if (!on(s, KEYED_WAITS)) continue;
    const until = Array.isArray(a.until) ? a.until.map(String) : [];
    const prs = until.filter((k) => PR_UNTIL.test(k)).map((k) => Number(k.slice(1)));
    if (!prs.length || until.some((k) => !PR_UNTIL.test(k) && !s.finished?.has(k.toUpperCase()))) continue;
    let merged = true;
    for (const n of prs) {
      if ((yield { type: 'pr-state', pr: n })?.state !== 'MERGED') { merged = false; break; }
    }
    if (!merged) continue;
    const item = `ask:${a.id}`;
    const named = until.join(', ');
    const done = yield* settle(s, KEYED_WAITS, {
      id: item, key: item, verb: 'drop-ask', ask: a.id, until, dir: a.dir, category: 'tracker',
      would: `would close it, as everything it waits on (${named}) has merged: "${a.text}"`, did: `closed, as everything it waited on (${named}) has merged: "${a.text}"`,
      question: `${item} waits on ${named}, which has all merged: close it?`, option: 'close it',
    });
    if (done) yield* liftPutOffs(s, item);
  }
}

// An open desk PR whose ticket another PR has since merged for is closed, once per PR and head. Where
// config §3 pr-close-superseded is ask the person is given it each pass and it stays open; at no it is left.
function* supersededPrs(s) {
  const tickets = Object.values(s.tickets);
  for (const p of s.prs ?? []) {
    const t = prTicket(p, tickets, s.repo);
    const by = t ? supersedingPr(t, p.number, s.repo) : null;
    if (by == null) continue;
    const ran = ranId(CLOSE_SUPERSEDED, `#${p.number}`, p.headRefOid);
    if (s.ledger.ran[ran]) continue;
    const st = { pr: p, ticket: t, by: { pr: by, ...((yield { type: 'pr-state', pr: by }) ?? { state: null, mergedAt: null }) }, handle: s.handle, base: s.base, repo: s.repo };
    const pre = closeSuperseded.preconditions(st);
    if (!pre.ok) { yield* noteOnce(s, CLOSE_SUPERSEDED, `#${p.number}|unmet|${pre.why}`, t.key, `PR #${p.number} not closed: ${pre.why}`); continue; }
    const what = `PR #${by} for ${t.key} merged and supersedes it`;
    const grant = s.closeGrant ?? 'no';
    if (s.modes[CLOSE_SUPERSEDED] === 'on' && grant !== 'yes') {
      if (grant === 'ask') yield stepWait(t.key, `${t.key}: PR #${p.number} is superseded (${what}): close it unmerged with \`gh pr close ${p.number} --repo ${s.repo}\`, or set config §3 ${CLOSE_GRANT} to yes for desk to close such PRs; it stays open until then`, 'grant');
      else yield* noteOnce(s, CLOSE_SUPERSEDED, `#${p.number}|grant|${grant}`, t.key, `PR #${p.number} not closed: ${what}, but config §3 ${CLOSE_GRANT} is ${grant}`);
      continue;
    }
    const undo = closeSuperseded.undo(st);
    const done = yield* settle(s, CLOSE_SUPERSEDED, { id: `#${p.number}|${p.headRefOid ?? ''}`, key: t.key, ...closeSuperseded.act(st), category: 'engineering', undo,
      would: `would close PR #${p.number} unmerged: ${what} (undo: ${undo})`, did: `PR #${p.number} closed unmerged: ${what} (undo: ${undo})`,
      question: `${t.key}'s PR #${p.number} is superseded (${what}): close it unmerged?`, option: 'close it unmerged' });
    if (done) { s.ledger.ran[ran] = { at: s.passAt, key: t.key }; s.closedNow.add(Number(p.number)); }
  }
}

// Two open desk PRs for one ticket: the one whose head holds the other's is adopted as the ticket's PR
// and the other closed, once per pair of heads; the close is under config §3 pr-close-superseded as a
// superseded close is, and the adoption is made whatever it says. Neither holding the other is one item
// for the person each pass, naming both. A ticket with more than two is said once and left.
function* containingPrs(s) {
  const tickets = Object.values(s.tickets);
  const byTicket = new Map();
  for (const p of s.prs ?? []) {
    if (s.closedNow.has(Number(p.number))) continue;
    const t = prTicket(p, tickets, s.repo);
    if (t) byTicket.set(t, [...(byTicket.get(t) ?? []), p]);
  }
  for (const [t, prs] of byTicket) {
    if (prs.length < 2) continue;
    const named = prs.map((p) => `#${p.number}`).sort().join(', ');
    if (prs.length > 2) { yield* noteOnce(s, ADOPT_PR, `${t.key}|many|${named}`, t.key, `PRs ${named} are all open for it, so none is adopted or closed`); continue; }
    const [p, q] = [...prs].sort((a, b) => Number(a.number) - Number(b.number));
    const pair = `#${p.number}|#${q.number}`;
    const ran = ranId(ADOPT_PR, pair, `${p.headRefOid ?? ''}|${q.headRefOid ?? ''}`);
    const was = s.ledger.ran[ran];
    if (was?.closed) continue;
    const base = { ticket: t, prs: [p, q], handle: s.handle, base: s.base, repo: s.repo };
    // Neither head is read for a PR desk may not close.
    const theirs = [p, q].map((x) => notDeskPr(x, s)).find(Boolean);
    const holds = theirs ? [null, null] : [
      yield { type: 'contains', head: p.headRefOid, pr: p.number, of: q.headRefOid, ofPr: q.number },
      yield { type: 'contains', head: q.headRefOid, pr: q.number, of: p.headRefOid, ofPr: p.number },
    ];
    const st = { ...base, holds };
    const pre = adoptPr.preconditions(st);
    if (pre.apart && s.modes[ADOPT_PR] === 'on') {
      yield stepWait(t.key, `${t.key}: PRs #${p.number} (${p.headRefName}) and #${q.number} (${q.headRefName}) are both open for it, and neither holds the other's commits: keep one and close the other (\`gh pr close <number> --repo ${s.repo}\`), or bring one's commits into the other; desk leaves both open`);
      continue;
    }
    if (!pre.ok) { yield* noteOnce(s, ADOPT_PR, `${pair}|unmet|${pre.why}`, t.key, `PRs #${p.number} and #${q.number} left as they are: ${pre.why}`); continue; }
    const { keep, drop } = adoptedOf(st);
    // Adopted once at these heads and since set back by a person: theirs, so neither is it adopted again
    // nor its other PR closed or asked about.
    if (was && Number(t.result?.pr) !== Number(keep.number)) {
      yield* noteOnce(s, ADOPT_PR, `${pair}|set-back`, t.key, `PRs #${p.number} and #${q.number} left as they are: PR #${keep.number} was adopted at these heads, and ${t.key} has been set back since`);
      continue;
    }
    const act = { ...adoptPr.act(st), ...(was ? { fields: [] } : {}) };
    const grant = s.closeGrant ?? 'no';
    const close = s.modes[ADOPT_PR] !== 'on' || grant === 'yes';
    const what = `PR #${keep.number} holds every commit of PR #${drop.number}`;
    const undo = adoptPr.undo(st);
    if (act.fields.length || close) {
      const did = [act.fields.length ? `PR #${keep.number} adopted` : null, close ? `PR #${drop.number} closed unmerged` : null].filter(Boolean).join(', ');
      const done = yield* settle(s, ADOPT_PR, { id: `${pair}|${p.headRefOid ?? ''}|${q.headRefOid ?? ''}${close ? '' : '|adopt'}`, key: t.key, ...act, close, category: 'engineering', undo,
        would: `would adopt PR #${keep.number} and close PR #${drop.number} unmerged: ${what} (undo: ${undo})`, did: `${did}: ${what} (undo: ${undo})`,
        question: `${t.key} has PRs #${keep.number} and #${drop.number} open, and ${what}: adopt #${keep.number} and close #${drop.number}?`, option: `adopt #${keep.number} and close #${drop.number}` });
      if (!done) continue;
      s.ledger.ran[ran] = { at: s.passAt, key: t.key, closed: close };
      if (close) continue;
    }
    if (grant === 'ask') yield stepWait(t.key, `${t.key}: PR #${drop.number} is superseded (${what}, adopted as its PR): close it unmerged with \`gh pr close ${drop.number} --repo ${s.repo}\`, or set config §3 ${CLOSE_GRANT} to yes for desk to close such PRs; it stays open until then`, 'grant');
    else yield* noteOnce(s, ADOPT_PR, `${pair}|grant|${grant}`, t.key, `PR #${drop.number} not closed: ${what}, but config §3 ${CLOSE_GRANT} is ${grant}`);
  }
}

// Each worktree in the Worktrees directory of a finished ticket: one recorded done in this batch, or one no
// batch holds whose ticket is done in Jira (dropped, or finished outside a batch). It is removed where no
// process works in it and it holds nothing a remote lacks. One holding work is kept, and at on the person
// is given it each pass with the command that settles it; any other precondition unmet is said once. A
// ticket still being worked is never read, and nor is a worktree no batch holds while a batch is unread.
function* finishedWorktrees(s) {
  for (const d of s.worktreeDirs ?? []) {
    const t = s.tickets[d.name];
    let finished;
    if (t) {
      // A ticket that records a worktree elsewhere has this one as no worktree of its own.
      if (t.state !== 'done' || (t.worktree && t.worktree.replace(/\/+$/, '') !== d.path)) continue;
      finished = 'done';
    } else {
      if (s.ownersUnread || s.owned?.has(d.name) || !d.tracker) continue;
      if ((yield { type: 'tracker', key: d.name }) !== 'done') continue;
      finished = 'dropped';
    }
    const fix = !!(t?.fix && !t.fix.finished);
    const pr = t?.result?.pr ?? null;
    const read = fix ? null : yield { type: 'worktree', wt: d.path, pr };
    const st = { key: d.name, wt: d.path, root: s.root, finished, fix, pr, users: null, dirty: null, unpushed: null, branch: null, head: null, onPr: false, ...read };
    const pre = dropWorktree.preconditions(st);
    if (!pre.ok) {
      if (pre.hold && s.modes[DROP_WORKTREE] === 'on') {
        yield { type: 'wait', key: d.name, cause: 'step', line: `${d.name}: its worktree ${d.path} is kept: ${pre.why}. To clear it, ${dropWorktree.settle(st, pre.hold)}; a pass removes it once it holds nothing a remote lacks` };
      } else yield* noteOnce(s, DROP_WORKTREE, `${d.path}|unmet|${pre.why}`, d.name, `worktree ${d.path} kept: ${pre.why}`);
      continue;
    }
    const undo = dropWorktree.undo(st);
    const gone = `worktree ${d.path}${st.branch ? ` and its branch ${st.branch}` : ''}`;
    const why = `${d.name} is ${finished === 'done' ? 'done' : 'done in Jira and in no batch'}, and it holds nothing a remote lacks`;
    yield* settle(s, DROP_WORKTREE, { id: `${d.path}|${st.head}`, key: d.name, ...dropWorktree.act(st), category: 'engineering', undo,
      would: `would remove its ${gone}: ${why} (undo: ${undo})`, did: `${gone} removed: ${why} (undo: ${undo})`,
      question: `${d.name} is finished and its worktree ${d.path} holds nothing a remote lacks: remove it?`, option: 'remove it' });
  }
}

// Each queued tracker ticket not done has its "Blocked by <KEY>" lines mirrored as Blocks links, its
// description read again at most every MIRROR_EVERY_MS. A link the mirror made (ledger.mirrored) is
// removed once its line has gone; one removed by a person while its line stands is not made again. A link
// that would close a cycle is not made, and stays one item for the person while the cycle stands.
function* mirrorLinks(s) {
  const mode = s.modes[LINK_MIRROR];
  const now = Date.parse(s.passAt);
  const issues = new Map();
  function* issue(key) {
    if (!issues.has(key)) issues.set(key, (yield { type: 'issue', key }) ?? null);
    return issues.get(key);
  }
  // The links this pass made, which the issues read before them do not show.
  const added = new Map();
  const blockers = (k, i) => [...(i?.blockedBy ?? []), ...(added.get(k) ?? [])];
  // The chain `key` is blocked by `other` ... is blocked by `key` that linking them would close, walked
  // over blocked-by links; walked false where an issue could not be read or MIRROR_WALK_MAX was reached.
  function* cycleOf(key, other) {
    if (other === key) return { cycle: [key, key], walked: true };
    const prev = new Map([[other, null]]);
    const todo = [other];
    for (let reads = 0; todo.length; reads++) {
      if (reads >= MIRROR_WALK_MAX) return { cycle: null, walked: false };
      const k = todo.shift();
      const i = yield* issue(k);
      if (!i?.exists) return { cycle: null, walked: false };
      for (const b of blockers(k, i)) {
        if (b === key) {
          const back = [];
          for (let x = k; x != null; x = prev.get(x)) back.unshift(x);
          return { cycle: [key, ...back, key], walked: true };
        }
        if (!prev.has(b)) { prev.set(b, k); todo.push(b); }
      }
    }
    return { cycle: null, walked: true };
  }
  for (const t of Object.values(s.tickets)) {
    if (t.state === 'done' || !s.trackerKeys.has(t.key)) continue;
    const last = s.ledger.mirror_read[t.key];
    if (last && now - Date.parse(last) < MIRROR_EVERY_MS) continue;
    const own = yield* issue(t.key);
    if (!own?.exists) continue;
    s.ledger.mirror_read[t.key] = s.passAt;
    for (const k of ['mirror_cycles', 'mirror_asks']) for (const [id, c] of Object.entries(s.ledger[k])) if (c.key === t.key) delete s.ledger[k][id];
    const lines = blockedByLines(own.description);
    const made = Object.values(s.ledger.mirrored).filter((m) => m.key === t.key && !lines.includes(m.other)).map((m) => m.other);
    for (const other of [...lines, ...made]) {
      const id = `${t.key}|${other}`;
      const line = lines.includes(other);
      const linked = blockers(t.key, own).includes(other);
      const m = s.ledger.mirrored[id];
      // Desk's link removed by a person while its line stands is released: theirs from then on, so a link
      // standing later is one they made, and never desk's to remove.
      if (m && !linked && line) {
        if (!m.released) s.ledger.mirrored[id] = { ...m, released: s.passAt };
        yield* noteOnce(s, LINK_MIRROR, `${id}|removed|${m.at}`, t.key, `"Blocked by ${other}" not linked again: desk linked it at ${m.at} and it has been removed since, so it stays a person's: remove the line, or link it by hand`);
        continue;
      }
      if (m && (!linked || m.released)) { delete s.ledger.mirrored[id]; continue; }
      if (line && linked) continue;
      const st = { key: t.key, other, line, linked, mirrored: !!m, exists: null, cycle: null, walked: false };
      if (line && projectOf(other) === projectOf(t.key)) {
        st.exists = (yield* issue(other))?.exists ?? null;
        if (st.exists) Object.assign(st, yield* cycleOf(t.key, other));
      }
      const pre = linkMirror.preconditions(st);
      if (!pre.ok) {
        if (pre.cycle && mode === 'on') s.ledger.mirror_cycles[id] = { key: t.key, other, cycle: pre.cycle };
        else yield* noteOnce(s, LINK_MIRROR, `${id}|unmet|${pre.why}`, t.key, `"Blocked by ${other}" not linked: ${pre.why}`);
        continue;
      }
      const { verb } = linkMirror.act(st);
      const cmd = linkMirror.command(st);
      const what = verb === 'link' ? `its "Blocked by ${other}" line has no Blocks link` : `the Blocks link desk mirrored from its "Blocked by ${other}" line, now gone`;
      const grant = s.linkGrant ?? 'no';
      if (mode === 'on' && grant !== 'yes') {
        if (grant === 'ask') s.ledger.mirror_asks[id] = { key: t.key, line: `${t.key}: ${what}: run \`${cmd}\`, or set config §3 ${LINK_GRANT} to yes for desk to keep such links` };
        else yield* noteOnce(s, LINK_MIRROR, `${id}|grant|${grant}`, t.key, `${what}, but config §3 ${LINK_GRANT} is ${grant}: \`${cmd}\``);
        continue;
      }
      const undo = linkMirror.undo(st);
      const done = yield* settle(s, LINK_MIRROR, verb === 'link'
        ? { id: `${id}|link`, key: t.key, verb, other, category: 'tracker', undo,
          would: `would link it as blocked by ${other}, mirrored from its "Blocked by ${other}" line (undo: ${undo})`,
          did: `linked as blocked by ${other}, mirrored from its "Blocked by ${other}" line (undo: ${undo})`,
          question: `${t.key}'s description reads "Blocked by ${other}" with no Blocks link: link it?`, option: 'link it' }
        : { id: `${id}|unlink|${m.at}`, key: t.key, verb, other, category: 'tracker', undo,
          would: `would remove the link to ${other} desk mirrored, its "Blocked by ${other}" line gone (undo: ${undo})`,
          did: `mirrored link to ${other} removed, its "Blocked by ${other}" line gone (undo: ${undo})`,
          question: `${t.key}'s "Blocked by ${other}" line is gone and desk made its Blocks link: remove the link?`, option: 'remove the link' });
      if (!done) continue;
      if (verb === 'link') {
        s.ledger.mirrored[id] = { at: s.passAt, key: t.key, other };
        added.set(t.key, [...(added.get(t.key) ?? []), other]);
      } else delete s.ledger.mirrored[id];
    }
  }
  if (mode !== 'on') return;
  // Each cycle, and each link waiting on the person under §3 jira-edit ask, is one item on every pass
  // until its ticket is read again.
  for (const c of Object.values(s.ledger.mirror_cycles)) {
    if (s.tickets[c.key].state === 'done') continue;
    yield stepWait(c.key, `${c.key}: its "Blocked by ${c.other}" line is not linked, as that would make a cycle: ${c.cycle.join(' is blocked by ')}: remove the line, or one of the links in the cycle`);
  }
  if (s.linkGrant !== 'ask') return;
  for (const a of Object.values(s.ledger.mirror_asks)) if (s.tickets[a.key].state !== 'done') yield stepWait(a.key, a.line, 'grant');
}

// An unreadable clears-when naming exactly one other ticket waits on that ticket being done. One naming
// several is left as it is, and said once for its ticket, cause and subject.
function* typedClears(t, s) {
  // Other tickets only: its own key names nothing it waits on. A token of another project's shape counts, so a doubtful wait is left.
  const keys = clearsKeys(t, s.ticketPattern);
  if (!keys) return;
  const c = t.park.clears_when;
  if (keys.length >= 2) {
    yield* noteOnce(s, 'reconcile-typed-clears', `untyped|${waitSubject(t.key, c.text)}`, t.key, `untyped: its clears-when "${c.text}" names ${keys.join(', ')}, so it is left as it is`);
    return;
  }
  const key = typedKey(keys, s.ticketPattern);
  if (!key) return;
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
// A put-off whose hold has cleared is removed, and nothing is said to the person. Only this batch's own
// register is read (putOffDir), and one a keyed wait lifted this pass is left to that lift.
function* clearedPutOffs(s) {
  for (const e of s.putOffs ?? []) {
    if ((e.dir ?? s.putOffDir) !== s.putOffDir || s.lifted?.has(`${s.putOffDir}|${entryKey(e)}`)) continue;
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
    const item = raisedItem('reconcile-retry', { key: t.key }, `${t.key}: FAILED ${r.failures} times (${cause}) at head ${at}: ${why}`);
    if (!item.ok) { yield { type: 'note', rule: 'reconcile-retry', id: `${t.key}|refused`, key: t.key, line: item.why }; return; }
    const { line } = item;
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
    yield { type: 'failed', key: t.key, cause: 'timer', due: r.due, line: `${t.key}: FAILED (${why}) — reconcile requeues it at ${r.due}, or sooner on changed evidence` };
  }
}

// The snapshot: tickets, triage (each ticket's triage record), modes (ruleModes), ledger (what the last
// passes left), passAt (ISO), base (the batch's base), trackerKeys, ticketPattern (§4 Ticket key pattern),
// stepPutOffs ([{ticket: 'step:<KEY>', question, dir}], the put-off step items), putOffs (every put-off,
// the same shape with cause, subject and at), putOffDir (this batch's state folder: the cleared put-off
// rule reads only the put-offs there), asks ([{id, text, until, dir}], asks.mjs; [] in a named batch)
// and finished (the keys a ticket in an ask's `until` counts as finished by). For the settle verbs
// (pass/settle.mjs), whose modes are in `modes` too: prs (the open PRs into the base, as the pass lists
// them, with headRefOid; read while a superseded close or an adopt is not off), handle (desk's logins),
// repo (§0 GitHub repo), closeGrant (§3 pr-close-superseded) and linkGrant (§3 jira-edit); worktreeDirs
// ([{name, path, tracker}], each folder in §2 Worktrees directory, `tracker` where its name is a tracker
// key), root (the main checkout), owned (the keys other batches hold) and ownersUnread.
export function* decideReconcile(s) {
  const fresh = ([, at]) => Date.parse(s.passAt) - Date.parse(at) < SAID_KEEP_MS;
  const kept = Object.entries(s.ledger?.said ?? {}).filter(fresh);
  // What a settle verb did is kept while its ticket is in the queue, never aged out with what was said:
  // a person's undo (a hold put back, a PR reopened) must stay theirs however long it stands.
  const queued = ([, r]) => r?.key && s.tickets[r.key];
  const ran = Object.entries(s.ledger?.ran ?? {}).filter(queued);
  // The links the mirror made, when each ticket was last read for it, and the cycles and asks it stands
  // on, the same while the ticket is queued.
  const mirror = (k) => Object.fromEntries(Object.entries(s.ledger?.[k] ?? {}).filter(queued));
  const ledger = { said: Object.fromEntries(kept), retries: { ...s.ledger?.retries }, ran: Object.fromEntries(ran),
    mirrored: mirror('mirrored'), mirror_cycles: mirror('mirror_cycles'), mirror_asks: mirror('mirror_asks'),
    mirror_read: Object.fromEntries(Object.entries(s.ledger?.mirror_read ?? {}).filter(([k]) => s.tickets[k])) };
  for (const k of Object.keys(ledger.retries)) if (!s.tickets[k] || s.tickets[k].state === 'done') delete ledger.retries[k];
  const view = { ...s, ledger, closedNow: new Set(), lifted: new Set() };
  const truths = new Map();
  for (const t of Object.values(s.tickets)) {
    if (t.state === 'done' || t.state === 'running') continue;
    if (on(s, 'reconcile-done-merged') && (yield* doneMerged(t, view))) continue;
    if (on(s, 'reconcile-person-step') && (yield* personStepTicket(t, view))) continue;
    if (on(s, landedRule(s)) && (yield* landedHold(t, view, truths))) continue;
    if (on(s, KEYED_WAITS) && (yield* keyedPark(t, view, truths))) continue;
    if (on(s, 'reconcile-typed-clears')) yield* typedClears(t, view);
    if (on(s, 'reconcile-retry') && t.state === 'failed') yield* retry(t, view, ledger);
  }
  if (on(s, 'reconcile-person-step')) yield* personStepPutOffs(view);
  yield* keyedAsks(view);
  if (on(s, KEYED_WAITS)) yield* releasedHolds(view);
  if (on(s, 'reconcile-put-off-cleared')) yield* clearedPutOffs(view);
  if ((s.modes[CLOSE_SUPERSEDED] ?? 'off') !== 'off') yield* supersededPrs(view);
  if ((s.modes[ADOPT_PR] ?? 'off') !== 'off') yield* containingPrs(view);
  if ((s.modes[LINK_MIRROR] ?? 'off') !== 'off') yield* mirrorLinks(view);
  if ((s.modes[DROP_WORKTREE] ?? 'off') !== 'off') yield* finishedWorktrees(view);
  yield { type: 'ledger', ledger };
}
