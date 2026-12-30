// The unblock map: for each repo, the few roots that hold every ticket desk-q lists as Waiting, Needs you
// or Put off, what clearing each one frees, who acts, and in what order. Built over the wait graph's typed
// edges (wait-graph.mjs), so the two can never disagree; it reads and never acts.
//
//   import { buildView, unblockDir, unblockView, unblockLines } from './unblock-view.mjs'
//   buildView(batches, { now, ... })   -> the view of every repo with a batch, pure over loadBatches' batches
//   unblockView({ now })               -> the last view built while its inputs stand, else a new one,
//                                         kept in ~/.desk-autopilot/unblock/view.json
//
// A view: { v, at, fingerprint, unread, repos: [{ slug, me, headline, counts, roots, path, items, unexplained,
// cleared }] }. `me` is the person whose steps are the reader's own. A kept view has `cleared` and each root's
// `returned` (withHistory, and `whole` and `whole_at` while a queue is unread); buildView alone, which reads
// no ledger and has no earlier build to compare with, has neither. Nor has it `capped`, which a kept view has
// while the repo's review and fix tries for the day are used up (unblock-ledger.mjs cappedToday).
//   counts       { waiting, needs, putoff, running }: ticket rows, as desk-q groups them, and the tickets a
//                worker is on. A needs-you item that is no ticket's row (a check after merge, an ask of the
//                repo) has no node in the graph, so none here
//   roots        ranked (byRank), each { id, kind, key, label, repo, batch, action, act, who, authority,
//                desk_may_act, holds_worker, frees, since, age_hours, dead, state, ticket, question }
//     ticket       the ticket a PR is of, null for the batch's own PR and any other kind
//     state       a ticket's own in its queue (running: a worker is on it), null for any other kind
//     act          the code of what a person does (step-acts.mjs), which every person's root has; null for
//                  one that is not a person's
//     holds_worker clearing it lets a ticket start straight away, or fills a free slot; never one put off
//     authority    desk-auto (desk clears it unasked), desk-ask (desk does it after one yes),
//                  person:<name>, session:<name>, or outside (a ticket in no batch)
//     desk_may_act yes, ask or no: the same, for a reader that only asks whether desk may
//     frees        { count, startable, closes, later }, ticket keys. startable: those that can take a worker
//                  once it clears, a chain behind it included; closes: the rows it ends, but for a Waiting
//                  one it only lets start, some of them startable too; later: those another root holds as
//                  well. count is the tickets in startable or closes
//   path         the steps in the order to take them, each { step, action, act, who, authority, desk_may_act,
//                roots, items, holds_worker, frees, starts, then, after }. A person's roots of one `act` are one
//                step,`items` naming each ticket or PR it settles, a PR that merges after the person's step,
//                an admit or a link to remove among them included. starts: what can start as soon as the step is done; then: [{ key, frees }], what each ticket it frees releases once it merges, in
//                order; after: the steps that must come first
//   items        a row per blocked ticket: { key, batch, state, what, held_by, root, roots, who_acts }, root
//                the highest-ranked of roots, and held_by null for one that waits on nothing itself
//   unexplained  rows no root holds: { key, batch, row, why }
//   cleared      the roots cleared, newest first: { id, key, label, kind, action, who, desk_may_act, frees, at },
//                `frees` the count it had. Two sorts: what desk recorded clearing in the last 7 days, from the
//                unblock pass's ledger (unblock-ledger.mjs clearedRoots, which adds batch, freed, detail, diff and pr);
//                and any other root gone since an earlier build of the same UTC day, `at` the build that first
//                found it gone and `seen` the last one that had it
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isHeld, openQuestionList,personStepPark, promotedAt, promotionHolds, promotionReadiness, RESTING, routedOpen, unfinishedPark } from './batch-state.mjs';
import { archiveMarker, listBatches } from './batches.mjs';
import { ADMIT_FILE } from './candidates.mjs';
import * as E from './desk-env.mjs';
import { ownHolds } from './desk-q-merge-holds.mjs';
import { stalledHandoff } from './desk-q-model.mjs';
import { prTaker, ticketTaker } from './desk-q-owner.mjs';
import { utcDay } from './desk-spend.mjs';
import { lock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { healthFile } from './health.mjs';
import { intakePath } from './intake.mjs';
import { inputsPrint } from './log-fingerprints.mjs';
import { mergeAfterState, mergeOrderLift } from './merge-lifts.mjs';
import { notNowPath } from './not-now.mjs';
import { UNKNOWN_OWNER } from './page-words.mjs';
import { metricsPath } from './pass-metrics.mjs';
import { keysOf as keysIn } from './pass/shared.mjs';
import { MERGE_ROW, MODE_ROW, PROD_ROW, mergeCovered, mergeOn, ownerMode, prodOff } from './promotion-owner.mjs';
import { archivePath } from './queue-store.mjs';
import { approvalCovers } from './standing.mjs';
import { stepAct } from './step-acts.mjs';
import { byCommand, mergeAsk, prAsk, prWaits, stallWaits } from './unblock-asks.mjs';
import { CLEARED_DAYS, cappedToday, clearedRoots, didDetail, ledgerFile, ledgerLines } from './unblock-ledger.mjs';
import { utc } from './utc.mjs';
import { blockerEntries, buildGraph, graphOptions, listingOf, loadBatches } from './wait-graph.mjs';

const VERSION = 3;
const HOUR_MS = 60 * 60 * 1000;
// A view older than this is built again whatever its files say: a park that ages into Needs you, or a merge
// driver or session that ends, changes the map and writes no file.
export const REBUILD_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 10_000;
// How long a named account's review may take before the person is asked to chase it.
const REVIEW_WAIT_MS = 24 * HOUR_MS;

// ---- roots -------------------------------------------------------------------------------------

const ACTORS = new Set(['person', 'session']);
// The reasons a person or put-off edge gives that only restate the ticket's own wait: with another edge
// beside it, the person is not a second thing to clear.
const RESTATES = new Set(['stuck', 'parked', 'hold']);

// Node `n`'s edges to other work (`waits`) and to whoever acts on it (`acts`). Beside a wait, an actor edge
// counts only where it asks for something of its own. `own`: whether it asks for anything itself, whatever
// else it waits on, so it is a root: an act, or a PR to clear before what it merges after matters (addAfter).
function split(nodes, n) {
  const isActor = (e) => ACTORS.has(nodes.get(e.to)?.kind);
  const edges = n.edges ?? [];
  const waits = edges.filter((e) => !isActor(e)), acts = edges.filter(isActor);
  // Parked on a question of its own with holds kept beside it: the answer and the blockers are both owed.
  const both = n.t?.state === 'parked' && !isHeld(n.t) && n.waits.length > 0;
  const asks = waits.length && !both ? acts.filter((e) => ['person', 'put-off'].includes(e.kind) && !RESTATES.has(e.why)) : acts;
  return { waits, acts: asks, own: asks.length > 0 || n.clearFirst === true };
}

// What a question put in someone's own words asks for, as its code (step-acts.mjs): two such asks of the same
// person with the same code are one step. A question that names none of these is a step of its own.
const ACTIONS = [
  ['priced', /\b(?:priced|paid) (?:run|call)s?\b|\bspend (?:up to )?[£$€]\s?\d/i],
  ['phone', /\bphone (?:session|call|check|test)s?\b|\bon (?:an?|your|the) (?:real |physical )?(?:phone|handset|device|iphone|android)\b/i],
  ['prod', /\b(?:ok|okay|approve|approval|go-ahead|sign-?off|grant|run|apply|deploy|promote|flip|set)\b(?:[^.?!\n]|\.(?=\w)){0,60}\bprod(?:uction)?\b/i],
  ['staging', /\b(?:check|open|look|click|walk|try|test|verify|browse)\b[^.?!\n]{0,60}\bstaging\b/i],
  // An instruction to sign in, never a question about a product's own sign-in.
  ['signin', /(?:^|[.;:,(]\s*|\b(?:please|then|and|must|needs? to|ha(?:s|ve) to)\s+)(?:sign|log) in(?: again\b| (?:to|on|at)\b)(?![^.\n]*\?)|\bauth login\b/im],
  ['signoff', /\bsign(?:ed)?[ -]?off\b/i],
];
export const actionOf = (question) => ACTIONS.find(([, re]) => re.test(String(question ?? '')))?.[0] ?? null;

// Whether ticket `t` asks the questions its triage and plan left open, rather than its park's own.
const asksTriage = (t) => (t?.open_questions ?? 0) > 0 && !(t.state === 'parked' && !isHeld(t));
// How many of those cannot be read, its triage record `rec` being gone or short of them (triage runs again).
export const unreadAsks = (t, rec) => (asksTriage(t) ? Math.max(0, t.open_questions - openQuestionList(rec?.unknowns, t).length) : 0);
// What ticket `t` asks its person, in full, given `rec`: its park's own question, or every question left open,
// saying how many cannot be read. A hold's text never stands for those. Null where it asks nothing.
export function askedOf(t, rec) {
  if (!asksTriage(t)) return t?.park?.question ?? null;
  const unread = unreadAsks(t, rec);
  return [...openQuestionList(rec?.unknowns, t), ...(unread ? [`${unread} open question(s) desk cannot read now`] : [])].join(' · ');
}

// The code root `n` shares, from the words it has. A question of triage's: the one all of those still
// open share, as an answer to one leaves the rest. The person's own step, or a ticket in no batch: the first
// its question, its own triage summary or its summary as a blocker names; a step parked by its label says
// only that. Any other ticket: its park's question, never its summary, which says what a worker builds.
function sharedAction(n, { step = false, why = null } = {}) {
  const rec = n.outside ? null : n.b?.triage?.(n.key), question = n.t && !personStepPark(n.t) ? n.t.park?.question : null;
  if (why === 'triage-questions') {
    const all = new Set(openQuestionList(rec?.unknowns, n.t).map(actionOf));
    return all.size === 1 && !unreadAsks(n.t, rec) ? [...all][0] : null;
  }
  const words = step || n.outside ? [question, rec?.summary, ...blockerEntries(n).map((e) => e.summary)] : [question];
  return words.map(actionOf).find(Boolean) ?? null;
}
// The code of a failing check's `fix` (health.mjs fixOf): a sign-in command, or a look at this machine's
// connection, whose words say it is no sign-in, else null.
function fixAction(fix) {
  if (/^\S+ (?:auth )?login\b/.test(fix ?? '')) return 'signin';
  return /^check this machine's connection\b/.test(fix ?? '') ? 'connection' : null;
}

const mayAct = (authority) => (authority === 'desk-auto' ? 'yes' : authority === 'desk-ask' ? 'ask' : 'no');

// The step on ticket `key` whose park desk wrote with a code (`park.act`).
const PARK_VERBS = {
  requeue: 'requeue', drop: 'requeue or drop', signin: 'sign in for', setup: 'set the config row that holds', spine: 'approve the specs of', links: 'make the Jira links of',
  undraft: 'undraft and merge the PR of', merge: 'merge the PR of', conflict: 'resolve the conflict on the PR of',
};

// A PR's states (wait-graph.mjs prStates) as a reader sees them; any other reads as it is.
const PR_STATES = { red: 'failing checks', conflict: 'a merge conflict', behind: 'behind its base', 'review-tries': 'review tries spent', 'fix-tries': 'fix tries spent' };

// Who clears root `n` and what they do: { who, authority, action, act, together }. `act` is the code of a
// person's step (step-acts.mjs), which every one has and by which alone two of the same person's are one
// step; `together` names that step, null for a kind that never joins. `prOf(n)` is what is known of a PR
// node (buildView), `takerOf(n)` who but the person needs-you says takes a ticket node's own step.
function clearing(n, { acts, incoming, nodes, graph, me, prOf, takerOf, now }) {
  // `act`: its code, or { act, together } as unblock-asks.mjs gives one. Where a question names no code to
  // share, `own` is the kind of step it is on this root alone. One given neither shows `act` null.
  const person = (name, action, act, own = null) => ({ who: name, authority: `person:${name}`, action, ...(act?.act ? act : (act ?? own) ? stepAct(act ?? own, n.id) : { act: null }) });
  const desk = (action, authority = 'desk-auto') => ({ who: 'desk', authority, action });
  // The person's own step, by its label's park or as an open PR merges after it (addAfter), or a ticket in
  // no batch to admit.
  const asked = n.t && personStepPark(n.t) ? 'step' : ['step', 'admit'].find((ask) => incoming.some((e) => e.kind === 'merge-after' && e.ask === ask));
  if (acts.length) {
    // A relayed approval waits on the session it came through too, but only the person's own word counts.
    const e = acts.find((x) => nodes.get(x.to).kind === 'person') ?? acts[0];
    const to = nodes.get(e.to);
    // No answer or session frees one whose last triage did not finish: needs-you offers only its drop.
    if (unfinishedPark(n.t)) return person(to.kind === 'person' ? to.key : me, `drop ${n.key}, then /desk-admit it to triage it afresh`, 'retriage');
    if (to.kind === 'session') return { who: to.key, authority: `session:${to.key}`, action: `take ${n.key} in ${to.key}` };
    if (n.kind === 'pr') {
      const { t, why, taker } = prOf(n), { action, ...act } = prAsk(n.key, t, why, n.repo);
      return person((e.kind === 'person' && taker(act.act)) || to.key, action, act); // one put off stays with whoever put it off
    }
    if (e.why === 'unadmitted') return person(to.key, `admit ${n.key}`, 'admit');
    if (e.why === 'approval') return person(to.key, `approve ${n.key} yourself`, 'approve-ticket');
    // One whose PR was closed unmerged takes the same answer as a failed one (desk-q-model.mjs prNeed `closed`).
    if (e.why === 'failed' || e.why === 'pr-closed') return person(to.key, `requeue or drop ${n.key}`, 'drop');
    if (e.why === 'worktree') return person(to.key, `free ${n.key}'s worktree`, 'worktree');
    if (e.why === 'hold' || e.why === 'stuck') return person(to.key, `let ${n.key} start`, 'release');
    if (e.why === 'design') return person(to.key, `have the design of ${n.key} rendered`, 'design');
    if (e.why === 'stalled-handoff') {
      return stalledHandoff(n.t, n.b?.ctx)?.requeue === false ? person(to.key, `say which comes first, ${n.key} or ${keysIn(n.t.cycle_link).join(', ')}`, 'first')
        : person(to.key, `requeue ${n.key}`, 'requeue');
    }
    const parked = e.why === 'parked' ? n.t?.park?.act : null, who = (e.kind === 'person' && takerOf(n)) || to.key;
    if (Object.hasOwn(PARK_VERBS, parked ?? '')) return person(who, `${PARK_VERBS[parked]} ${n.key}${['merge', 'undraft'].includes(parked) ? byCommand(n.t.result?.pr ?? '<n>', { slug: n.repo }) : ''}`, parked);
    return person(who, `${asked === 'step' ? 'take your step' : 'answer'} ${n.key}`, sharedAction(n, { step: asked === 'step', why: e.why }), asked === 'step' ? 'step' : 'answer');
  }
  if (asked === 'step') return person(me, `take your step ${n.key}`, sharedAction(n, { step: true }), 'step');
  if (asked === 'admit') return person(me, `admit ${n.key}`, 'admit');
  // Done in Jira, its code not known to be on the base of a PR that merges after it (addAfter).
  const lands = incoming.some((e) => e.done), onlyAfter = incoming.length > 0 && incoming.every((e) => e.kind === 'merge-after');
  switch (n.kind) {
    case 'pr': {
      const { t, routed, held, say, waits, taker } = prOf(n);
      if (routed) return person(routed.to, `settle the review gaps of ${n.key}`, 'gaps');
      const label = `${incoming.some((e) => e.kind === 'epic-merge') ? 'epic ' : ''}${n.key}`, w = waits(label);
      if (w?.by === 'person') return person(taker(w.act) ?? me, w.action, { act: w.act, together: w.together });
      const states = [...new Set(incoming.flatMap((e) => (e.kind === 'pr-state' ? e.states : [])))];
      if (states.length) return desk(`clear ${n.key} (${states.map((s) => PR_STATES[s] ?? s).join(', ')})`);
      if (w) return desk(w.action);
      // Nothing recorded stands between it and the merge, so whose it is is the merge grant's to say.
      const mine = held || say === 'no', { action, ...act } = mergeAsk(label, mine ? { slug: n.repo, method: t ? null : 'merge' } : null);
      return mine ? person(me, action, act) : desk(action, say === 'yes' ? 'desk-auto' : 'desk-ask');
    }
    case 'epic': return desk(`open the epic PR of ${n.key}`);
    case 'driver': return desk(`restart the merge ${n.key}`);
    case 'design': return { who: 'an interactive session', authority: 'session:an interactive session', action: `render ${n.urls?.length || 'the'} design(s)` };
    case 'health': return /^none needed/i.test(n.fix ?? '') ? desk(`wait out ${n.key}`) : person(me, `fix ${n.key}${n.fix ? `: ${n.fix}` : ''}`, fixAction(n.fix), 'fix');
    case 'review': return now - Date.parse(earliest(incoming.map((e) => e.since)) ?? '') > REVIEW_WAIT_MS ? person(me, `chase ${n.key}`, 'chase') : desk(`wait for ${n.key}`);
    case 'backlog': return n.reasons?.length ? desk(backlogStep(n.reasons), 'desk-ask') : person(me, 'add work: no candidate was found', 'backlog');
    case 'outside': {
      const from = n.seenFrom?.[0], owner = from ? graph.ownerFrom(from.stateDir, n.key).owner : 'unknown';
      const does = lands ? `land the code of ${n.key}` : `finish ${n.key}`;
      if (owner === 'person') return person(me, does, lands ? 'land' : sharedAction(n), 'finish');
      return { who: owner === 'unknown' ? UNKNOWN_OWNER : owner, authority: 'outside', action: `${does}, in no batch` };
    }
    case 'link': return person(me, `remove the link to ${n.key}, closed without landing its code`, 'unlink');
    default:
      if (lands && n.t?.state === 'done' && (n.t.result?.pr != null || onlyAfter)) return desk(`land the code of ${n.key}`);
      // Finished with no PR, nothing of it will merge: only the person lets what waits on it start. A PR that
      // merges after it is let go once Jira has it Done (pass/parks.mjs decideMergeHolds).
      if (n.t?.state === 'done' && n.t.result?.pr == null && onlyAfter) return person(me, `mark ${n.key} Done in Jira`, 'jira-done');
      if (n.t?.state === 'done' && n.t.result?.pr == null) return person(me, `let the tickets behind ${n.key} start`, 'release');
      if (graph.ownerFrom(n.stateDir, n.key).owner !== 'person') return desk(`finish ${n.key}`);
      // One held back, for capacity or until a day, is let start as any other hold the person lifts is.
      return isHeld(n.t) ? person(me, `let ${n.key} start`, 'release') : person(me, `clear ${n.key}`, sharedAction(n), 'clear');
  }
}

// A backlog root's step in plain words, naming the first tickets desk checked and could not start.
const NAMED_MAX = 3;
export function backlogStep(reasons) {
  const keys = reasons.map((r) => r.key), more = keys.length - NAMED_MAX;
  const named = `${keys.slice(0, NAMED_MAX).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `settle what stops desk starting a backlog ticket, such as missing details or a step only a person can take: ${named}`;
}

const RANK = ['desk-auto', 'desk-ask', 'person', 'session', 'outside'];
const rankOf = (authority) => RANK.indexOf(authority.split(':')[0]);
// Highest first: what holds a worker now, then by tickets it lets start, then by rows it closes, then desk's
// before the person's, then the oldest.
export const byRank = (a, b) => Number(b.holds_worker) - Number(a.holds_worker)
  || b.frees.startable.length - a.frees.startable.length
  || b.frees.closes.length - a.frees.closes.length
  || rankOf(a.authority) - rankOf(b.authority)
  || (Date.parse(a.since ?? '') || Infinity) - (Date.parse(b.since ?? '') || Infinity) || 0;

const earliest = (list) => list.filter((s) => Number.isFinite(Date.parse(s ?? ''))).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

// The map of repo `slug` over `graph`.
function repoView(slug, graph, { now, me, prOf, takerOf, dead }) {
  const { nodes } = graph;
  const parts = new Map();
  const of = (id) => { if (!parts.has(id)) parts.set(id, split(nodes, nodes.get(id))); return parts.get(id); };
  const incoming = new Map();
  for (const e of graph.edges) incoming.set(e.to, [...(incoming.get(e.to) ?? []), e]);

  // The roots a node's waits end at, itself where it waits on nothing else or asks something of its own.
  const memo = new Map();
  const rootsOf = (start) => {
    if (memo.has(start)) return memo.get(start);
    const roots = new Set(), seen = new Set([start]), left = [start];
    while (left.length) {
      const id = left.pop(), { waits, own } = of(id);
      if (!waits.length || own) roots.add(id);
      for (const e of waits) if (!seen.has(e.to)) { seen.add(e.to); left.push(e.to); }
    }
    memo.set(start, roots);
    return roots;
  };
  // The tickets that must be worked before `id` can start: through its PRs, epics and finished blockers.
  const nextMemo = new Map();
  const nextOf = (id) => {
    if (nextMemo.has(id)) return nextMemo.get(id);
    const next = new Set(), seen = new Set([id]), left = of(id).waits.map((e) => e.to);
    while (left.length) {
      const x = left.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      const n = nodes.get(x);
      if (n.t && n.t.state !== 'done') next.add(x);
      else left.push(...of(x).waits.map((e) => e.to));
    }
    nextMemo.set(id, next);
    return next;
  };

  const tickets = [...nodes.values()].filter((n) => n.kind === 'ticket' && n.repo === slug && n.t && (n.row || (n.t.state !== 'done' && n.edges.length)));
  const rows = tickets.filter((n) => n.row);
  const slots = [...nodes.values()].filter((n) => n.kind === 'slot' && n.repo === slug);
  const behind = new Map();
  for (const n of [...tickets, ...slots]) for (const r of rootsOf(n.id)) behind.set(r, [...(behind.get(r) ?? []), n]);

  const keysOf = (list) => list.map((n) => n.key);
  // Whether clearing root `id` leaves the ticket itself still to be worked: one waiting on an answer.
  const asks = (id) => !!nodes.get(id).t && nodes.get(id).t.state !== 'done' && of(id).acts.length > 0;
  // What clearing every root of `ids` together frees, and which of it can start straight away.
  const freed = (ids) => {
    const set = new Set(ids);
    const held = [...new Set(ids.flatMap((id) => behind.get(id) ?? []))];
    const mine = held.filter((n) => n.kind === 'ticket' && (!set.has(n.id) || of(n.id).acts.length));
    const sole = mine.filter((n) => [...rootsOf(n.id)].every((r) => set.has(r)));
    const startable = sole.filter((n) => RESTING.has(n.t.state)), closes = sole.filter((n) => n.row && (n.row !== 'Waiting' || !RESTING.has(n.t.state)));
    const starts = startable.filter((n) => [...nextOf(n.id)].every((x) => set.has(x) && !asks(x)));
    return {
      startable, starts,
      holdsWorker: ids.some((id) => !dead(id)) && (held.some((n) => n.kind === 'slot') || starts.some((n) => n.row !== 'Put off' && !(set.has(n.id) && dead(n.id)))),
      frees: { count: new Set([...startable, ...closes]).size, startable: keysOf(startable), closes: keysOf(closes), later: keysOf(mine.filter((n) => !sole.includes(n))) },
    };
  };

  const roots = [];
  for (const [id, held] of behind) {
    const n = nodes.get(id), f = freed([id]);
    // A ticket waiting on nothing and holding nothing is no root: its row is unexplained.
    if (!of(id).own && !held.some((x) => x.id !== id)) continue;
    // An open PR that nothing but its own merge waits on holds no row.
    if (!f.frees.count && !f.frees.later.length && !f.holdsWorker) continue;
    const into = incoming.get(id) ?? [], acts = of(id).acts;
    const c = clearing(n, { acts, incoming: into, nodes, graph, me, prOf, takerOf, now });
    const since = earliest((acts.length ? acts : into).map((e) => e.since));
    const epic = n.kind === 'pr' && into.some((e) => e.kind === 'epic-merge');
    roots.push({ id, kind: epic ? 'epic-pr' : n.kind, key: n.key, label: `${epic ? 'epic ' : ''}${n.key}`, repo: n.repo ?? null, batch: n.batch ?? null, action: c.action, act: c.act ?? null, who: c.who, authority: c.authority,
      desk_may_act: mayAct(c.authority), holds_worker: f.holdsWorker, frees: f.frees, since, age_hours: since == null ? null : Math.max(0, Math.round((now - Date.parse(since)) / HOUR_MS * 10) / 10),
      dead: dead(id), state: n.t?.state ?? null, ticket: n.kind === 'pr' ? prOf(n).t?.key ?? null : null, question: askedOf(n.t, n.b?.triage?.(n.key)), together: c.together });
  }
  roots.sort((a, b) => byRank(a, b) || a.id.localeCompare(b.id));

  // One person's roots with the same action code are one step.
  const groups = new Map();
  for (const r of roots) {
    const k = r.act ? `${r.authority}\n${r.act}` : r.id;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  // A root's key, and the PRs that merge after it as the person's step, an admit or a link to remove.
  const settles = (r) => [r.key, ...(incoming.get(r.id) ?? []).filter((e) => e.kind === 'merge-after' && e.ask).map((e) => nodes.get(e.from).key)];
  const steps = [...groups.values()].map((rs) => {
    const ids = rs.map((r) => r.id), f = freed(ids), set = new Set(ids);
    return { action: rs.length > 1 ? `${rs[0].together}: ${rs.map((r) => r.key).join(', ')}` : rs[0].action, act: rs[0].act,
      who: rs[0].who, authority: rs[0].authority, desk_may_act: rs[0].desk_may_act, roots: ids, items: [...new Set(rs.flatMap(settles))], holds_worker: f.holdsWorker, frees: f.frees,
      starts: keysOf(f.starts), then: chainOf(f.startable, nextOf), since: earliest(rs.map((r) => r.since)),
      // The roots one of its own also waits behind, but for a PR to clear first, which waits for nothing.
      needs: new Set(ids.filter((id) => !nodes.get(id).clearFirst).flatMap((id) => of(id).waits.flatMap((e) => [...rootsOf(e.to)])).filter((id) => !set.has(id))) };
  }).sort(byRank);
  const path = [];
  while (steps.length) {
    const placed = new Set(path.flatMap((s) => s.roots)), listed = new Set(steps.flatMap((s) => s.roots));
    const ready = steps.findIndex((s) => [...s.needs].every((id) => placed.has(id) || !listed.has(id)));
    path.push(...steps.splice(Math.max(ready, 0), 1)); // steps that need each other are taken by rank
  }
  const stepOf = new Map(path.flatMap((s, i) => s.roots.map((id) => [id, i + 1])));

  const place = new Map(roots.map((r, i) => [r.id, i]));
  const items = [], unexplained = [];
  for (const n of rows) {
    const mine = [...rootsOf(n.id)].filter((id) => place.has(id)).sort((a, b) => place.get(a) - place.get(b));
    if (!mine.length) {
      unexplained.push({ key: n.key, batch: n.batch ?? null, row: n.row, why: rootsOf(n.id).size ? 'it waits on nothing the graph reads' : 'its waits go round in a circle' });
      continue;
    }
    const { waits, acts } = of(n.id), r = roots[place.get(mine[0])], by = waits[0] ?? acts[0];
    items.push({ key: n.key, batch: n.batch ?? null, state: n.row, what: n.b?.triage?.(n.key)?.summary ?? null, held_by: by ? nodes.get(by.to).key : null, root: r.id, roots: mine, who_acts: r.who });
  }

  const count = (row) => rows.filter((n) => n.row === row).length;
  const top = roots[0];
  return {
    slug, me,
    headline: !rows.length && !roots.length ? 'Nothing is blocked.'
      : `${rows.length} blocked ticket(s) come down to ${roots.length} root(s)${top ? `. First: ${top.label}, which frees ${top.frees.count} (${WHO[top.desk_may_act](top)})` : ''}.`,
    counts: { waiting: count('Waiting'), needs: count('Needs you'), putoff: count('Put off'), running: [...nodes.values()].filter((n) => n.kind === 'ticket' && n.repo === slug && n.t?.state === 'running').length },
    roots: roots.map(({ together: _, ...r }) => r),
    path: path.map(({ needs, since, ...s }, i) => ({ step: i + 1, ...s, after: [...new Set([...needs].map((id) => stepOf.get(id)).filter(Boolean))].sort((a, b) => a - b) })),
    items, unexplained,
  };
}
const WHO = { yes: () => 'desk', ask: () => 'desk, after your yes', no: (r) => r.who };

// Each ticket of `list` that others of it wait behind, nearest the root first: [{ key, frees }].
function chainOf(list, nextOf) {
  const inList = new Set(list.map((n) => n.id)), depth = new Map();
  const depthOf = (id) => {
    if (depth.has(id)) return depth.get(id);
    depth.set(id, 0); // a circle within the chain ends here
    depth.set(id, Math.max(0, ...[...nextOf(id)].filter((x) => inList.has(x)).map((x) => depthOf(x) + 1)));
    return depth.get(id);
  };
  const after = new Map();
  for (const n of list) for (const x of nextOf(n.id)) if (inList.has(x)) after.set(x, [...(after.get(x) ?? []), n.key]);
  return list.filter((n) => after.has(n.id)).map((n) => ({ key: n.key, frees: after.get(n.id), depth: depthOf(n.id) }))
    .sort((a, b) => a.depth - b.depth || b.frees.length - a.frees.length).map(({ depth: _, ...x }) => x);
}

const prTicket = (b, pr) => Object.values(b.q?.tickets ?? {}).find((t) => t?.result?.pr != null && Number(t.result.pr) === Number(pr)) ?? null;

// Who the grant lets merge PR `pr` of batch `b`, once nothing recorded holds it (unblock-asks.mjs prWaits,
// which clearing asks first: this answers for the grant alone, never whether the PR is ready): `yes`
// where the config grants it, or the batch's tap covers its head and target; `ask` where one yes would let
// it; `no` where the person merges. The batch's own promotion or epic PR needs §3b Promotion merge's too
// (promotion-owner.mjs mergeCovered), at the head and target the driver last recorded.
export function mergeSay(b, pr) {
  try {
    const { state } = E.mergeGrantState(b.q, (id) => E.repoPermissionOrUnset(b.repo, id));
    if (state === 'off') return 'no';
    const own = promotionReadiness(b.q), t = prTicket(b, pr);
    let head = t?.pr_status?.head ?? null, target = t?.pr_status?.base ?? null;
    if (own && Number(own.pr) === Number(pr)) {
      const row = (id) => E.repoConfigValue(b.repo, id), p = b.q.promotion, o = p.owner?.pr === own.pr ? p.owner : null;
      const source = row('default-branch') || 'main', carried = promotionHolds(Object.values(b.q.tickets ?? {}), p.since ?? null);
      // The driver merges it into the default branch alone, and records a target only while it asks for one.
      head = o?.head ?? null; target = o?.target ?? source;
      const mode = ownerMode(row(MODE_ROW)), merge = mergeOn(row(MERGE_ROW));
      const c = mergeCovered({ kind: own.kind, pr, head, target, source, mode, merge, prodOff: prodOff(row(PROD_ROW)), approval: b.q.promotion_approval ?? null, carried });
      if (carried.length || (!c.ok && !(mode === 'on' && merge))) return 'no';
      if (!c.ok) return 'ask';
    } else if (!t && state !== 'config') return 'no'; // a PR no ticket owns merges only on the config's own grant
    return state === 'config' || (state === 'batch' && approvalCovers(b.q, pr, head, target).ok) ? 'yes' : 'ask';
  } catch { return 'no'; }
}

// Has each open PR of `graph` wait on what the merge driver holds it for (merge-driver.sh queue_holds), so
// what clears that is the root and not the merge: each merge_after key, by desk-q-model.mjs holdContext
// afterKinds, which is the person's own step (`ask` step), a ticket in no batch to admit (`ask` admit), or
// another ticket's code (order, gate: no `ask`), and each merge_order key. Which keys still hold is the pass's
// own rule (merge-lifts.mjs): one Done but not known to be on this base waits on what lands it (`done`), and
// one closed without landing on the person removing its link (`ask` link). A PR with something of its own to
// clear first, or gaps routed to someone, is a root beside them (`clearFirst`).
function addAfter(graph, batches, wait) {
  for (const b of batches) {
    const labels = { stepLabels: E.personStepLabels(b.repo), inputLabels: E.personInputLabels(b.repo) };
    for (const [key, t] of Object.entries(b.q?.tickets ?? {})) {
      if (!keysIn(t?.merge_after).length && !keysIn(t?.merge_order).length) continue;
      const n = graph.nodes.get(`${b.stateDir}\t${key}`), state = n?.edges.find((e) => e.kind === 'pr-state');
      if (!state) continue;
      const pr = graph.nodes.get(state.to), rec = b.triage?.(key);
      const waits = (k, e) => {
        wait(pr, { kind: 'merge-after', source: b.queue ?? null, since: state.since, key: k, ...e });
        pr.clearFirst = state.states.length > 0 || !!routedOpen(t);
      };
      const after = (k, kind, done = false) => {
        const { to, kind: how } = graph.waitOn(n, k), m = graph.nodes.get(to), by = m.t?.done_by?.pr;
        // One done by another ticket's PR lands with that PR. An epic is its own batch's, never one to admit.
        const lands = by != null && m.t.result?.pr == null ? `pr:${b.repo ?? ''}#${by}` : null;
        const ask = how === 'on-base' ? null : { steps: 'step', admit: 'admit' }[kind] ?? null;
        waits(k, { to: graph.nodes.has(lands) ? lands : to, ask, done });
      };
      const unlink = (k) => {
        const id = `link:${b.repo ?? ''}:${k}`;
        if (!graph.nodes.has(id)) graph.nodes.set(id, { id, kind: 'link', key: k, repo: b.repo ?? null, batch: null, waits: [], edges: [], condition: null });
        waits(k, { to: id, ask: 'link' });
      };
      if (keysIn(t.merge_after).length) {
        for (const [kind, keys] of Object.entries(b.ctx?.afterKinds?.(t) ?? {})) {
          for (const k of keys) {
            const how = mergeAfterState(k, rec, labels);
            if (how === 'closed') unlink(k);
            else if (how === 'open') after(k, kind);
            else if (how === 'landing' && !onBase(b, graph.waitOn(n, k).blocker)) after(k, kind, true);
          }
        }
      }
      for (const k of keysIn(t.merge_order)) if (!mergeOrderLift(b.q.tickets, k)) after(k, 'order');
    }
  }
}
// Whether the queues show the code of Done blocker `m` (a wait-graph node) where a PR of batch `b` needs it:
// merged into the base `b` merges into, promoted to the default branch where that is `b`'s base, or in
// another repo, which lands nothing here. False is not known, as for a ticket in no batch: the pass, which
// reads git, lifts the hold once it has landed, and the merge driver holds the PR until then.
function onBase(b, m) {
  if (!m.t) return false;
  if (m.repo !== b.repo) return true;
  let home = 'main';
  try { home = E.repoConfigValue(b.repo, 'default-branch') || home; } catch { /* an unreadable row reads as main */ }
  const into = b.q?.base || home;
  return !!m.t.merged_at && ((m.b.q?.base || home) === into || (into === home && promotedAt(m.b.q, m.t) != null));
}

// The view of every repo of `batches` (wait-graph.mjs loadBatches), and of each of `slugs`. `person` and
// `prWhy` are buildGraph's; `mergeOf(batch, pr)` is mergeSay's answer.
export function buildView(batches, { now = Date.now(), slugs = [], person = null, prWhy = null, mergeOf = mergeSay } = {}) {
  const graph = buildGraph(batches, { person, prWhy });
  const wait = (from, e) => { const edge = { from: from.id, ...e }; from.edges.push(edge); graph.edges.push(edge); };
  // Before the loop below: it can add an epic or promotion PR that no hold had named.
  addAfter(graph, batches, wait);
  // The graph has an open epic or promotion PR wait on nothing, but its merge driver holds it until every
  // child is through (batch-state.mjs promotionReadiness): one requeued or added since is what it waits on.
  for (const b of batches) {
    const own = promotionReadiness(b.q), pr = own && graph.nodes.get(`pr:${b.repo ?? ''}#${own.pr}`);
    for (const key of pr ? own.open : []) {
      const n = graph.nodes.get(`${b.stateDir}\t${key}`);
      if (!n) continue;
      wait(pr, { to: n.id, kind: 'epic-merge', source: b.queue ?? null, since: n.t.park?.since ?? n.t.updated_at ?? n.t.added_at ?? null, key });
    }
  }
  // PR node `n`'s batch and ticket, the ticket null for the batch's own PR, and what the queue records it
  // waits on beside its edges (unblock-asks.mjs), which for the batch's own counts once its children are through.
  const at = (n) => {
    const b = batches.find((x) => x.repo === n.repo && (x.batch ?? null) === n.batch), t = b ? prTicket(b, n.pr) : null, own = b && promotionReadiness(b.q);
    const ours = !t && !!own && Number(own.pr) === Number(n.pr) && !own.open.length;
    // A recorded merge stall is the person's over any wait of desk's own.
    const waits = (label) => { const w = t || ours ? prWaits(b, t, label) : null; return w?.by === 'person' ? w : stallWaits(b, n.pr, label) ?? w; };
    return { b, t, waits };
  };
  // Beside another wait, such as a merge driver that has stopped, what a PR itself asks is a root too.
  for (const n of graph.nodes.values()) {
    if (n.kind !== 'pr' || !n.edges.length || n.clearFirst) continue;
    const w = at(n).waits(n.key);
    n.clearFirst = w?.by === 'person' || (!!w && n.edges.some((e) => e.kind === 'merge-after'));
  }
  const deadOf = new Map(graph.roots.filter((r) => r.dead).map((r) => [r.id, r.dead]));
  const dead = (id) => {
    const off = graph.nodes.get(id).edges?.find((e) => e.kind === 'put-off');
    return deadOf.get(id) ?? (off ? { why: 'put off', by: off.by ?? null, at: off.since ?? null } : null);
  };
  // PR node `n` as its batch has it: its ticket `t`, `why` it needs the person, who its review gaps are
  // `routed` to, what it `waits` on (at), who but the person needs-you says takes its ask of code `act` (`taker(act)`), whether a §4
  // Merge hold makes it theirs (`held`), and mergeOf's answer, `say`, to who may merge it once it waits on nothing.
  const prOf = (n) => {
    const { b, t, waits } = at(n);
    return { t, waits, why: t ? prWhy?.({ q: b.q, ctx: b.ctx }, t) ?? null : null, routed: routedOpen(t),
      taker: (act) => (b ? prTaker(listingOf(b), n.pr, t, act) : null), held: ownHolds(t).length > 0, say: b ? mergeOf(b, n.pr) : 'no' };
  };
  // needs-you has an item of its own only for a ticket's Needs-you row.
  const takerOf = (n) => (n.b && n.t && n.row === 'Needs you' ? ticketTaker(listingOf(n.b), n.t) : null);
  const all = [...new Set([...slugs, ...batches.map((b) => b.repo)])].filter((s) => s != null);
  return { v: VERSION, at: new Date(now).toISOString(), repos: all.map((slug) => repoView(slug, graph, { now, prOf, takerOf, dead, me: batches.find((b) => b.repo === slug && b.me)?.me ?? person ?? 'you' })) };
}

// ---- the kept view -----------------------------------------------------------------------------

export const unblockDir = () => join(E.HOME, '.desk-autopilot', 'unblock');
// Where unblock-refresh.mjs writes the map's pages.
export const mapPagesDir = (dir = unblockDir()) => join(dir, 'pages');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// The files the view is read from, by batch: its queue and archive, and in its state folder what the graph
// and a ticket's row read (a running ticket's log says its worker finished). A merge driver that starts
// writes its lock. The standing batch's folder also holds the repo's driver's lock and the unblock pass's ledger.
const stateFiles = (s) => [healthFile(s),intakePath(s), join(s, ADMIT_FILE), notNowPath(s), archiveMarker(s), metricsPath(s),
  join(s, 'merge-driver.lock.d', 'pid'), join(s, E.REPO_DRIVER_LOCK, 'pid'), ledgerFile(s)];
const STATE_DIRS = ['triage', 'orchestrators', 'logs'];
function inputFiles(repos) {
  const files = [];
  for (const { slug, config } of repos) {
    files.push(config);
    let list = [];
    try { list = listBatches(slug); } catch { /* loadBatches names it unread */ }
    for (const b of list) {
      files.push(b.queue, archivePath(b.queue), ...stateFiles(b.state));
      for (const d of STATE_DIRS) {
        try { files.push(...readdirSync(join(b.state, d)).sort().map((f) => join(b.state, d, f))); } catch { /* none kept */ }
      }
    }
  }
  return files;
}
// The inputs, with this code's own path, which each release changes, and the person's name, which depends
// on where the caller runs.
const fingerprint = (repos, person) => inputsPrint(inputFiles(repos), [fileURLToPath(import.meta.url), person ?? '']);

// The ledger's lines for repo `slug`: none where it cannot be read.
function ledgerIn(slug) {
  try { return ledgerLines(ledgerFile(E.batchPaths(slug).state)); } catch { return []; }
}

// The entries of a view's `unread` that are repo `slug`'s: loadBatches names each by the repo or its queue's path.
export const unreadOf = (unread, slug) => (unread ?? []).filter((u) => u.startsWith(`${slug}: `) || u.includes(`/repos/${slug}/`));

// `view` with what only two builds can say, `last` being the one kept before it: each repo's `cleared`, and
// on each root now the person's `returned`, when it passed to them from desk (null where it did not). While a
// queue of any repo is unread, a root missing here is unseen, not cleared, and one may stand in for another, as
// waits cross repos: such a view adds no missing root to `cleared`, and keeps the repos of the last build that
// read every queue as `whole`, and its time as `whole_at`, for the next to compare with. `ledgerOf(slug)` is
// what desk recorded clearing there: a line of it stands for the missing root it names, where it is later than
// the last build that had that root. `cappedOf(slug)` is cappedToday's answer there.
export function withHistory(view, last, ledgerOf = () => [], cappedOf = () => null) {
  const day = (iso) => String(iso).slice(0, 10); // cut-ok: a date
  const known = last?.v === VERSION, whole = known ? last.whole ?? last.repos ?? [] : [], seen = known ? last.whole_at ?? last.at : null;
  const was = new Map(whole.map((r) => [r.slug, r])), blind = !!view.unread?.length;
  return { ...view, ...(blind ? { whole, whole_at: seen } : {}), repos: view.repos.map((r) => {
    const before = was.get(r.slug), had = new Map((before?.roots ?? []).map((x) => [x.id, x])), here = new Set(r.roots.map((x) => x.id)), ledger = ledgerOf(r.slug);
    const gone = blind ? [] : [...had.values()].filter((x) => !here.has(x.id));
    const returned = (x) => (x.desk_may_act === 'yes' ? null : had.get(x.id)?.desk_may_act === 'yes' ? view.at : had.get(x.id)?.returned ?? null);
    const recorded = (x) => ledger.some((l) => l.id === x.id && l.at > (x.seen ?? ''));
    const missing = [...gone.map(({ id, key, label, kind, action, who, desk_may_act, frees }) => ({ id, key, label, kind, action, who, desk_may_act, frees: frees.count, at: view.at, seen })), ...(before?.cleared ?? []).filter((x) => !x.freed)]
      .filter((x) => day(x.at) === day(view.at) && !here.has(x.id) && !recorded(x));
    const capped = cappedOf(r.slug);
    return { ...r, ...(capped ? { capped } : {}), roots: r.roots.map((x) => ({ ...x, returned: returned(x) })), cleared: [...ledger, ...missing].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
  }) };
}

// The view of every configured repo: the kept one while no input has changed and it is under REBUILD_MS old,
// else one built now and kept. A build another process is making is waited for up to `waitMs`, then made
// here without being kept. With `keep` false nothing is written, and one built now is only answered with. With
// `force` the kept one never stands, and a build still running after `waitMs` throws rather than run beside it.
export function unblockView({ now = Date.now(), dir = unblockDir(), waitMs = LOCK_WAIT_MS, keep = true, force = false } = {}) {
  const repos = E.configuredRepos(), options = graphOptions(), file = join(dir, 'view.json'), held = join(dir, 'build.lock');
  const kept = (fp) => {
    if (force) return null;
    const v = readJson(file), age = now - Date.parse(v?.at ?? '');
    return v?.v === VERSION && v.fingerprint === fp && age >= 0 && age < REBUILD_MS ? v : null;
  };
  const build = (fp) => {
    const { batches, unread } = loadBatches({ slugs: repos.map((r) => r.slug) });
    return withHistory({ ...buildView(batches, { now, slugs: repos.map((r) => r.slug), ...options }), fingerprint: fp, unread }, readJson(file), (slug) => clearedRoots(ledgerIn(slug), { now }), (slug) => cappedToday(ledgerIn(slug), now));
  };
  let fp = fingerprint(repos, options.person);
  const last = kept(fp);
  if (last) return last;
  if (!keep) return build(fp);
  mkdirSync(dir, { recursive: true });
  try { lock(held, { waitMs }); } catch (e) { if (force) throw e; return build(fp); }
  try {
    // Another process may have built it while this one waited. Read before the build, so a file that
    // changes during it makes the next view a new one.
    fp = fingerprint(repos, options.person);
    const theirs = kept(fp);
    if (theirs) return theirs;
    const view = build(fp);
    writeJsonAtomic(file, view);
    return view;
  } finally { unlock(held); }
}

function clearedLine(c) {
  const freed = [...new Set([...c.freed.startable, ...c.freed.closes])];
  const said = didDetail(c);
  return `${utc(c.at)} ${c.action}${said ? ` (${said})` : ''}: freed ${freed.length ? `${freed.length} (${freed.join(', ')})` : 'no ticket'}`;
}
// What `capped` says while its UTC day lasts, or null: a view is kept past midnight.
export const cappedWords = (capped, now = Date.now()) => (capped && utcDay(capped.at) === utcDay(now) ? `the day's ${capped.cap} review and fix tries are used, so desk sends no more until 00:00 UTC` : null);

// A repo's view as plain lines: its headline, the day's tries used up, its path, then what desk recorded clearing.
export function unblockLines(r, now = Date.now()) {
  const byDesk = (r.cleared ?? []).filter((c) => c.freed);
  const n = (list, word) => (list.length ? `${word} ${list.length}` : null);
  const capped = cappedWords(r.capped, now);
  return [r.headline, ...(capped ? [`Unblock pass: ${capped}.`] : []), ...r.path.map((s) => {
    const does = [n(s.frees.startable, 'lets start'), n(s.frees.closes, 'closes'), n(s.frees.later, 'helps free')].filter(Boolean).join(', ');
    return `${s.step}. ${s.action} (${WHO[s.desk_may_act](s)})${does ? `: ${does}` : ''}${s.after.length ? `, after step ${s.after.join(', ')}` : ''}`;
  }), ...(r.unexplained.length ? [`Not explained: ${r.unexplained.map((u) => u.key).join(', ')}`] : []),
  ...(byDesk.length ? [`Already cleared by desk in the last ${CLEARED_DAYS} days:`, ...byDesk.map(clearedLine)] : [])];
}
