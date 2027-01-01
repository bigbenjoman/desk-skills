// The decider: a fresh, small headless session the supervisor starts when a pass exits needing the
// person. It is given that pass's report and the recovery rules, settles what the rules let the
// orchestrator settle without asking (a requeue or a move to another batch, mostly, and under config
// §3 autopilot-judgement yes a recommended take call answered and logged), and hands
// everything else to the check-in digest. One runs at a time per repo, at low effort, and is stopped after DECIDER_TIMEOUT_MS.
//
// What a pass lists becomes items, each with an id that stays the same while the item does:
//   - an epic's feature-plan park, a lane C park, a lane D one parked at triage on its design, and anything naming a config §3 row
//     that is not `yes`, is handed straight on, as is a waiting line for a ticket whose worker is running,
//     which no decider tool acts on, and a park asking again what the park its last requeue cleared asked,
//     with no answer since (queue.mjs requeue keeps that park as `prev_park`), and a park on a step only a
//     person or another account takes (batch-state.mjs personOnlyStep), with no answer since it parked,
//     and one the ask gate asks the person on (ask-gate.mjs routeOf, its park.gate), likewise;
//   - under §3 autopilot-judgement yes, a line about a PR whose review gaps are the person's call, each
//     recommended outside the ask categories, is taken for the person without a session (takeGaps):
//     answered through needs-you record ... answer and logged, or, while its worker runs, logged and
//     kept in its briefing for the next worker on the PR, the running one left alone; a call is taken once;
//   - a waiting line for a done ticket is dropped: nothing is left for the decider or the digest to do;
//   - a park with a recorded clears-when waits on it, neither handed on nor given to a session, as does
//     one saying its worktree has no database until a pass has checked the container (pass/parks.mjs decideDbParks);
//   - a park whose clears-when no form read goes to a session to restate as a form, or as none; once a
//     session has seen it, or none will, the supervisor records it none (restateKeys);
//   - of the rest, under config §3b "Decider: judgement items only" at `on`, one a code step settles once
//     that step's preconditions hold is left to it (judgementSort);
//   - the rest go to the session, unless already handed and not answered since (an answer through
//     answer.mjs, which the ticket's briefing records), and an answered one goes with its answers;
//   - what the session does not report settled is handed on with its reason, unless the usage limit
//     refused the session, which keeps every item for the next one.
// Handed items live in <state>/handed.json, which the digest lists; one the pass no longer lists is dropped
// (a wait line once it has gone unlisted for UNLISTED_GRACE_MS), and listed again within 24 hours,
// unanswered, goes back on the digest without being handed on again.
import {
  acceptCall,
  personsCall,
  recommendedOf,
} from './accept-gaps.mjs';
import {
  LEFT_PREFIX,
  leftPark,
  moveOffer,
  moveTargetsOf,
  needsSession,
  noDbPark,
  openQuestionList,
  passRuns,
  personOnlyStep,
  planPark,
  targetsText,
  unfinishedPark,
} from './batch-state.mjs';
import { saveAnswer } from './briefing.mjs';
import {
  deciderFingerprint,
  inOrder,
} from './call-fingerprint.mjs';
import { callLogin } from './call-login.mjs';
import { fixedClaude } from './claude-policy.mjs';
import { loginOf } from './claude-logins.mjs';
import {
  CLEARS_WHEN_FORMS,
  asksStep,
  describeCond,
  personClears,
  recorded,
  restating,
} from './clears-when.mjs';
import {
  clipText,
  cutText,
} from './cut-text.mjs';
import {
  TAKE_CATEGORIES,
  appendDecisions,
  decisionEntry,
} from './decisions.mjs';
import { takeableGap } from './fix-tries.mjs';
import { answerEntriesSince } from './handoff.mjs';
import { refusedLogin, refusedSince } from './health.mjs';
import { hostActionPark } from './host-actions.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import {
  lookup,
  questionKey,
  readRegister,
} from './not-now.mjs';
import { DECIDER_STATE } from './prompt-openings.mjs';
import {
  clearsKeys,
  typedKey,
} from './reconcile-modes.mjs';
import { recommendedAnswer } from './recoveries.mjs';
import { revertFirstMode } from './revert-first.mjs';
import {
  appendRows,
  costText,
} from './session-cost.mjs';
import { compareLine } from './stop-review.mjs';
import { usageLimit } from './usage-limit.mjs';
import { lastResult } from './worker-cost.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const DECIDER_TIMEOUT_MS = 15 * 60 * 1000;
export const DECIDER_EFFORT = 'low';
export const RESULT_MARK = 'DECIDER_RESULT:';
// How every decider prompt starts, which is how cache-report.mjs tells its transcripts apart.
export const DECIDER_OPENING = 'You are the autopilot decider for ';

const h = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };

// What a WAITING ON YOU line waits on, for its id: its ticket, its class (`DRAFT`, `STUCK`, `READY TO
// MERGE`) and the PR it names, so a line whose check states or reason reword keeps its id. The batch's
// base sync line is keyed on its label alone, as its cause and commit count change pass to pass. Any
// other line with no class is keyed on its ticket and its subject (subjectOf). An outage line
// (pass/fix-tries.mjs) is keyed on the check it holds, as the open PRs it names and the figures in its
// error change while the hold goes on.
const BASE_SYNC = 'base sync';
const OUTAGE_LINE = /^OUTAGE — [^:]*: "([^"\n]+)"/;
export const baseSyncLine = (line) => String(line).split(':')[0] === BASE_SYNC;
export function waitKey(line) {
  const s = String(line);
  if (baseSyncLine(s)) return BASE_SYNC;
  const outage = OUTAGE_LINE.exec(s);
  if (outage) return `OUTAGE\0${outage[1]}`;
  const m = /^([^:]*): ([A-Z][A-Z ]*[A-Z]) — /.exec(s);
  if (!m) {
    const label = s.split(':')[0];
    const subject = subjectOf(s.slice(label.length), label, { oneKey: true });
    return subject == null ? s : `${label}\0\0${subject}`;
  }
  const pr = /PR #(\d+)/.exec(s.slice(m[0].length));
  return `${m[1]}\0${m[2]}\0${pr ? pr[1] : ''}`;
}

// What a line or park with no class waits on, so rewording it keeps its id: the PR it names, with any
// name it quotes (a required check's, so each red check on one PR stays its own item), else its
// specific terms (parkTerms) where it has two or more, else null, when only its whole text tells it
// apart. With `oneKey`, a wait line whose one term is another ticket's key waits on that ticket.
const TICKET_TERM = /^[a-z][a-z0-9]*-\d+$/;
export function subjectOf(text, ticket = '', { oneKey = false } = {}) {
  const s = String(text ?? '');
  const pr = /\bPR #?(\d+)\b/.exec(s);
  if (pr) {
    const named = [...new Set([...s.matchAll(/"([^"\n]+)"/g)].map((m) => m[1].trim()))].sort();
    return [`PR ${pr[1]}`, ...named.map((n) => `"${n}"`)].join(' ');
  }
  const terms = [...parkTerms(s, ownTerm(ticket))].sort();
  if (terms.length >= 2) return terms.join(' ');
  return oneKey && terms.length === 1 && TICKET_TERM.test(terms[0]) ? terms[0] : null;
}

// Do two parks ask the same thing? Workers word a repeat afresh each time, so past an exact match (as
// not-now.mjs matches a question) it compares the specific terms (paths, SHAs, other keys): the same
// question when at least half of them are shared. A term naming the ticket itself (its key, branch or
// worktree) or a remote ref (`origin/main`) is in nearly every park it makes, so it is not counted.
const parkTerms = (s, own) => new Set((String(s).toLowerCase().match(/[\w./-]+/g) ?? [])
  .map((w) => w.replace(/[.\-/]+$/, ''))
  .filter((w) => w.length >= 3 && /[\d/._]/.test(w) && !own?.test(w) && !w.startsWith('origin/')));
function ownTerm(ticket) {
  const key = String(ticket ?? '').toLowerCase().replace(/[^\w-]/g, '');
  return key ? new RegExp(`(^|[^a-z0-9])${key}([^a-z0-9]|$)`) : null;
}
export function samePark(a, b, ticket = '') {
  if (!String(a ?? '').trim() || !String(b ?? '').trim()) return false;
  if (questionKey(a) === questionKey(b)) return true;
  const own = ownTerm(ticket);
  const x = parkTerms(a, own);
  const y = parkTerms(b, own);
  if (x.size < 2 || y.size < 2) return false;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / new Set([...x, ...y]).size >= 0.5;
}

// One item per parked ticket and per WAITING ON YOU line, as the pass's verdict names them. A line
// whose label is no queue ticket (`BASE GATE`, `base sync`) is the batch's, with no ticket to answer.
// A park carries its round (which park in a row this is, counted by queue.mjs requeue), the park the
// last requeue cleared, whether this one asks the same thing, and the clears-when it had when listed.
// A triaged ticket's line carries its open questions word for word (openQuestionsOf). A park's `note`
// (its PR conflicting with the base, say) and its `ageing` marker go in its text, never its id, so the
// item stays one item. A park's id is its ticket and subject (subjectOf), as a wait line's is, else its
// whole question.
// The base sync line carries `baseSha`, origin's head of the batch base, as its `base`: one handed on
// is dropped once that moves (pruneHanded), so a new base gets one new session.
// `askGate` is the mode §3b "Ask gate" runs at now (ask-gate.mjs effectiveMode). A park's recorded
// route (park.gate) that asks is carried at every mode, so a mode change never drops an ask; one that
// does not ask only while the gate is on.
export function deciderItems(v, q = {}, state = null, { baseSha = null, askGate = null } = {}) {
  const tickets = q.tickets ?? {};
  const parked = (Array.isArray(v?.parked) ? v.parked : []).map((p) => {
    const prev = tickets[p.key]?.prev_park ?? null;
    const recorded = tickets[p.key]?.park?.gate;
    const gate = recorded && (recorded.asked || askGate === 'on') ? recorded : null;
    const subject = subjectOf(p.question, p.key);
    const plain = `${p.question ?? ''}${p.note ? ` (${p.note})` : ''}`;
    return {
      id: `park-${h(subject == null ? `${p.key}\0${p.question ?? ''}` : `${p.key}\0\0${subject}`)}`, ticket: p.key, kind: 'parked', text: `${plain}${p.ageing ? ` (${p.ageing})` : ''}`, lane: tickets[p.key]?.lane ?? null, aged: !!p.ageing,
      ...(p.ageing ? { plain } : {}),
      since: tickets[p.key]?.park?.since ?? null, clears: condKey(tickets[p.key]?.park?.clears_when),
      round: (prev?.round ?? 0) + 1, prev, repeat: !!prev && samePark(prev.question, p.question, p.key),
      takenOnce: !!tickets[p.key]?.auto_answered && samePark(tickets[p.key].auto_answered.question, p.question, p.key),
      ...(tickets[p.key]?.park?.session_step ? { step: tickets[p.key].park.session_step } : {}),
      ...(gate ? { gate } : {}),
      // A park saying it has no database that no pass has checked against the container yet (park.db_check).
      ...(noDbPark(p.question) && !tickets[p.key]?.park?.db_check ? { dbUnchecked: true } : {}),
      ...(restating(tickets[p.key]?.park?.clears_when) ? { restate: String(tickets[p.key].park.clears_when.text ?? '') } : {}),
    };
  });
  const waiting = (Array.isArray(v?.waiting) ? v.waiting : []).map((line) => {
    const label = String(line).split(':')[0];
    const item = { id: `wait-${h(waitKey(line))}`, ticket: label, kind: tickets[label] ? 'waiting' : 'batch', text: String(line), lane: tickets[label]?.lane ?? null, state: tickets[label]?.state ?? null,
      ...(baseSyncLine(line) && baseSha ? { base: baseSha } : {}) };
    const questions = item.state === 'triaged' ? openQuestionsOf(state, label, tickets[label]) : [];
    return questions.length ? { ...item, questions } : item;
  });
  return [...parked, ...waiting];
}

// A triaged ticket's open questions (openQuestionList), its triage record read from `state`, so none of its without it.
export const openQuestionsOf = (state, key, t = {}) => openQuestionList(state ? readJson(join(state, 'triage', `${key}.json`), {})?.unknowns : null, t);

// The review gaps a line about a PR (not a park: a park's call is the session's, onTake) marks as the
// person's call, each with the option it recommends: {pr, gaps: [{gap, answer}], answer}, or null where
// it names no PR or no tagged gap, or any tagged gap has no recommendation, recommends accepting it
// (only the person's own comment does, accept-gaps.mjs), reads as an ask category, or needs a route
// §3 denies workers (`workerMay`, row -> granted): fix-tries.mjs takeableGap, as a review fix try
// reads it. A recommendation runs to the end of its sentence, so the line's own words after it are not
// taken as part of it. `answer` is what needs-you records: the one recommendation, or one line
// per gap.
// It reads the item's `gapText` first, needs-you's pr-kind item for its ticket (withGapText), where a
// pass's line names gaps it does not quote (a draft's "not clean (… gaps=1)").
export function gapCall(item, workerMay = null) {
  if (!item || item.kind === 'parked' || item.kind === 'batch') return null;
  const s = String(item.gapText ?? item.text ?? '');
  const pr = /\bPR #(\d+)\b/.exec(s);
  const at = [...s.matchAll(/PERSON['’]S CALL/g)].map((m) => m.index);
  if (!pr || !at.length) return null;
  const gaps = at.map((i, n) => {
    const gap = s.slice(i, at[n + 1]).replace(/[\s;,]+$/, '');
    const rec = /\bRecommended:/i.exec(gap);
    const cut = rec ? gap.slice(0, rec.index) + gap.slice(rec.index).split(/[.;](?:\s+(?=[A-Z])|$)/)[0] : gap;
    return { gap: cut.trim(), answer: recommendedOf(cut) };
  });
  if (!gaps.every((g) => g.answer && personsCall(g.gap) && takeableGap(g.gap, workerMay))) return null;
  const answer = gaps.length === 1 ? gaps[0].answer : gaps.map((g) => `${g.gap.replace(/\s*Recommended:.*$/is, '').trim().replace(/[.;,]$/, '')}: ${g.answer}`).join('\n');
  return { pr: Number(pr[1]), gaps, answer };
}

// A line that names a PR's review gaps, quoted or only counted.
const GAPS_NAMED = /\bgaps=[1-9]|\b(?:requirement|review) gaps?\b|PERSON['’]S CALL/i;
// The items whose gaps only needs-you's pr-kind item quotes (needs-you.mjs list reads them from the
// review on GitHub): under autopilot-judgement yes, a ticket's line naming a PR and its review gaps that
// gapCall cannot read a call from as it stands. None otherwise, so nothing is read.
export const gapTextWanted = (items, judgement) => (judgement !== 'yes' ? []
  : items.filter((i) => i.kind === 'waiting' && /\bPR #\d+\b/.test(String(i.text)) && GAPS_NAMED.test(String(i.text)) && !gapCall(i)));
// Gives each of `items` the question of the pr-kind item `listed` (needs-you.mjs list --json's items)
// holds for its ticket and the same PR, as its `gapText`. In place, so each item stays the one listed.
export function withGapText(items, listed) {
  for (const i of items) {
    const pr = /\bPR #(\d+)\b/.exec(String(i.text))?.[1];
    const it = (Array.isArray(listed) ? listed : []).find((x) => x?.kind === 'pr' && x.key === i.ticket && pr && /\bPR #(\d+)\b/.exec(String(x.question ?? ''))?.[1] === pr);
    if (it) i.gapText = String(it.question);
  }
  return items;
}

// Items the rules hand on without a session: {hand: [{item, why}], ask: [item], waits: [item], drop: [item], take: [{item, call}]}.
// A §3 row is read as the pass's line gives it. A waiting line for a done ticket that names no such row
// is dropped, and one for a ticket whose worker is running is handed on: no decider tool acts on either. A park that asks again what the park its last requeue
// cleared asked, with no answer since that one, is handed on: another worker would park the same way.
// So is a park on a step only a person or another account takes, with no answer since it parked.
// With no `state` to read answers from, none is counted. A park with a recorded clears-when waits on
// it: each pass checks it and settles the park, so it needs neither a session nor the person. So does a
// park saying the worktree has no database until a pass has checked that against the container. One whose
// clears-when no form read goes to the session to restate, unless the rules above hand it on first.
// Under config §3 autopilot-judgement yes (`judgement`), a line about a PR whose review gaps are the
// person's call, each with a recommendation outside the ask categories (gapCall), is taken: the
// supervisor answers it with those recommendations (takeGaps), whatever the ticket's state, a running
// worker's included. One in an ask category, or with any gap lacking a recommendation, is sorted as before.
export function presort(items, state = null, { judgement = null, workerMay = null } = {}) {
  const hand = [];
  const ask = [];
  const waits = [];
  const drop = [];
  const take = [];
  const short = (s) => clipText(s, 160);
  for (const item of items) {
    const row = /config §3 `?([\w-]+)`? is "([^"]*)"/.exec(item.text);
    const prevAt = item.prev?.since ?? item.prev?.requeued_at;
    if (item.kind === 'parked' && planPark({ state: 'parked', park: { question: item.text } })) {
      hand.push({ item, why: 'an epic\'s drafted plan: only the person starts, edits or discards it' });
    } else if (item.kind === 'parked' && leftPark({ state: 'parked', park: { question: item.text } })) {
      hand.push({ item, why: 'left in a finished feature batch: only the person moves it to the standing batch or drops it' });
    } else if (item.kind === 'parked' && unfinishedPark({ state: 'parked', park: { question: item.text } })) {
      hand.push({ item, why: 'its last triage did not finish: only a triage that finishes clears it, so no answer requeues it' });
    } else if (item.kind === 'parked' && item.step) {
      hand.push({ item, why: `the person approved a step no worker can run (${short(String(item.step.step))}): it goes to an interactive desk-ticket session` });
    } else if (item.kind === 'parked' && needsSession({ lane: item.lane, park: { question: item.text } })) {
      hand.push({ item, why: `lane ${item.lane} park: never requeued for a headless worker, it goes to an interactive desk-ticket session` });
    } else if (item.kind === 'parked' && item.gate?.asked && !(state && item.since && answered(state, { ticket: item.ticket, at: item.since }))) {
      hand.push({ item, why: `the ask gate asks you, with no answer since it parked: ${short(String(item.gate.why ?? ''))}` });
    } else if (item.kind === 'parked' && item.gate?.asked && item.clears && passRuns(JSON.parse(item.clears).kind)) {
      // Answered (the branch above hands on one that is not): no pass runs the read or handler for a park
      // the gate asks on (batch-state.mjs waitingOnRead), so none settles it. The session acts on the answer:
      // a yes releases the gate (queue.mjs gate-yes) so the pass runs the step, a no records clears-when none.
      ask.push(item);
    } else if (item.kind === 'parked' && item.dbUnchecked) {
      // A pass checks it against the container (pass/parks.mjs decideDbParks), requeueing it with its
      // database where that exists, and records the check, after which it is sorted as any other park.
      waits.push(item);
    } else if (item.kind === 'parked' && item.restate != null) {
      ask.push(item);
    } else if (item.kind === 'parked' && item.clears && personClears(JSON.parse(item.clears), item.text)) {
      const c = JSON.parse(item.clears);
      // personClears(c, '') reads the file alone (marked the person's, or an answer file), with no question.
      hand.push({ item, why: c.kind === 'links-made'
        ? 'waits on issue links only the person makes: a pass records it done again once each is on Jira'
        : c.kind === 'file-exists' && (personClears(c, '') || asksStep(item.text))
          ? `waits on a file only the person makes (${describeCond(c)}): a pass requeues it once the file is there`
          : `waits on an approval or sign-off only the person gives (${describeCond(c)}): a pass requeues it once that holds` });
    } else if (item.kind === 'parked' && item.clears && item.aged) {
      hand.push({ item, why: `still waiting on ${describeCond(JSON.parse(item.clears))} past config §3b "Show a park a pass checks after (hours)": a pass still requeues it once that holds` });
    } else if (item.kind === 'parked' && item.clears) {
      waits.push(item);
    } else if (item.kind === 'parked' && personOnlyStep(item.text) && !(state && item.since && answered(state, { ticket: item.ticket, at: item.since }))) {
      hand.push({ item, why: `its step is one only a person or another account takes, with no answer since it parked: a requeue would park again ("${short(personOnlyStep(item.text))}")` });
    } else if (item.kind === 'parked' && item.repeat && !(state && prevAt && answered(state, { ticket: item.ticket, at: prevAt }))) {
      hand.push({ item, why: `park ${item.round} asks what park ${item.round - 1} asked, with no answer since: a requeue would park again (last park: "${short(item.prev.question)}")` });
    } else if (item.kind === 'parked' && item.takenOnce && !(state && item.since && answered(state, { ticket: item.ticket, at: item.since }))) {
      hand.push({ item, why: 'its recommended option was taken once already (auto_answered) and it parked on the same call again: a call is taken once, so it is the person\'s' });
    } else if (acceptCall(item.text)) {
      hand.push({ item, why: 'it recommends accepting a review gap, which only a comment from the person\'s own GitHub handle does: no default, decider or worker applies it' });
    } else if (row && row[2] !== 'yes') {
      hand.push({ item, why: `needs config §3 ${row[1]}, which is "${row[2]}"` });
    } else if (judgement === 'yes' && gapCall(item, workerMay)) {
      take.push({ item, call: gapCall(item, workerMay) });
    } else if (item.kind === 'waiting' && item.state === 'done') {
      drop.push(item);
    } else if (item.kind === 'waiting' && item.state === 'running') {
      hand.push({ item, why: `${item.ticket}'s worker is running, and the decider can only requeue or record clears-when for a parked ticket: stopping the worker or letting it run is the person's call` });
    } else ask.push(item);
  }
  return { hand, ask, waits, drop, take };
}

// ---- judgement items only ------------------------------------------------------------------------
// Config §3b "Decider: judgement items only" (decider-judgement-only: off, shadow, on; unset is shadow).
// What presort would give a session is sorted by its cause class (judgementSort). One a code step
// settles once that step's preconditions hold (CODE_SETTLES) is left to the step at `on`, and at
// `shadow` still goes to the session, logged as one it would have left. One in the judgement list
// (JUDGEMENT_CAUSES) goes to the session, and one in neither goes too, logged as unclassified. At `off`
// nothing is sorted.
export const JUDGEMENT_ROW = 'decider-judgement-only';
export const judgementMode = (raw) => revertFirstMode(raw);

// The cause classes a pass step settles by code, each with the preconditions read from `c`: {tickets
// (the queue's), modes (reconcile-modes.mjs ruleModes), pattern (§4 Ticket key pattern)}, through the
// predicates the reconcile step itself uses (reconcile-modes.mjs). A recorded clears-when (presort's
// `waits`) and a done ticket's line (`drop`) are settled by code before this. The reconcile rules that
// read the tracker first (done-merged, person-step) are not here: a pass runs them before its verdict,
// so one whose read held was settled there, and one whose settle was refused is the person's. Nor are
// two that never reach the decider: a held ticket is never in the pass's parked list (pass/report.mjs
// ownParks), and a failure on the retry rule's timer is listed as waiting on nobody (pass/causes.mjs
// `timer`). A rule matches only the park itself, never a line the pass prints about its ticket, such as
// its own settle refused, which is the person's.
export const CODE_SETTLES = Object.freeze([
  {
    cause: 'untyped wait on one ticket', rule: 'reconcile-typed-clears', what: 'its clears-when names one other ticket, so a pass types it as that ticket done',
    holds: (i, c) => i.kind === 'parked' && c.modes?.['reconcile-typed-clears'] === 'on' && !!typedKey(clearsKeys(c.tickets?.[i.ticket], c.pattern), c.pattern),
  },
]);

// The causes only a reading of prose against the ticket's intent settles, which no rule encodes.
export const JUDGEMENT_CAUSES = Object.freeze([
  { cause: 'failure unexplained after timed retries', test: /\bFAILED \d+ times\b/ },
  { cause: 'acceptance-criteria change', test: /\bacceptance criteri(?:on|a)\b|\bAC ?\d+\b/i },
  { cause: 'scope conflict', test: /\bscope\b|\bconflicts? with (?:[A-Z][A-Z0-9]*-\d+|another ticket|the ticket)\b/ },
  { cause: 'product question', test: /\b(?:product|design|copy|wording|pricing|catalog(?:ue)?)\b[^\n]{0,60}?\b(?:call|decision|question|ruling|choice|data)\b|\bRecommended\b|\(recommended\)/i },
]);
// An item's judgement cause, read from its text, its open questions and the gaps it quotes, or null.
export function judgementCause(item) {
  const s = [item?.text, ...(item?.questions ?? []), item?.gapText].filter(Boolean).join('\n');
  return JUDGEMENT_CAUSES.find((j) => j.test.test(s))?.cause ?? null;
}

// presort's `ask` sorted under `mode`: {ask (still for a session), code: [{item, cause, rule, what}],
// unclassified: [item]}. `code` is left out of `ask` only at `on`.
export function judgementSort(items, mode, c = {}) {
  const out = { ask: [], code: [], unclassified: [] };
  if (mode === 'off') return { ...out, ask: [...items] };
  for (const item of items) {
    const s = CODE_SETTLES.find((r) => r.holds(item, c));
    if (s) {
      out.code.push({ item, cause: s.cause, rule: s.rule, what: s.what });
      if (mode !== 'on') out.ask.push(item);
      continue;
    }
    out.ask.push(item);
    if (!judgementCause(item)) out.unclassified.push(item);
  }
  return out;
}

// ---- the decider log -----------------------------------------------------------------------------
// <state>/decider.jsonl, what the weekly settle counts read (settleCounts) and the control-plane report's
// count of repeat verdicts (control-plane-records.mjs deciderCalls): a row per session reaped ({kind:
// 'session', caller, id, items, settled, changed, cost, fingerprint, fingerprint_version, verdict}, the
// fingerprint call-fingerprint.mjs's of what it was given), per session started ({kind: 'started', caller,
// id, fingerprint, fingerprint_version}, startRow), per repeat park the first time it is listed
// ({kind: 'repeat', ticket, since}), per item a session was given with no cause class ({kind:
// 'unclassified', ticket, item, text}), and at shadow per item a code step would have settled
// ({kind: 'would-skip', ticket, item, rule}). Every row has its `at`.
export const deciderLogPath = (state) => join(state, 'decider.jsonl');
export const readDeciderLog = (state) => jsonlRows(deciderLogPath(state));
export function logDecider(state, rows) {
  appendRows(deciderLogPath(state), rows);
}

// The repeat parks among `items` not logged yet, as rows: each park once, by its ticket and when it parked.
export function repeatRows(state, items, now = new Date()) {
  const seen = new Set(readDeciderLog(state).filter((r) => r.kind === 'repeat').map((r) => `${r.ticket}\0${r.since}`));
  return items.filter((i) => i.kind === 'parked' && i.repeat && !seen.has(`${i.ticket}\0${i.since}`))
    .map((i) => ({ at: now.toISOString(), kind: 'repeat', ticket: i.ticket, since: i.since ?? null }));
}

// Whether the queue `q` now holds `item`'s ticket otherwise than when it was listed: in another state,
// gone, or, for a park, parked afresh or waiting on a clears-when it did not have. A wait line recorded
// only the ticket's state, so only that is compared. An unread queue says no.
export function stateChanged(item, q) {
  if (!q?.tickets || item.kind === 'batch') return false;
  const t = q.tickets[item.ticket];
  if (!t) return true;
  if (item.kind !== 'parked') return (t.state ?? null) !== (item.state ?? null);
  if (t.state !== 'parked' || (t.park?.since ?? null) !== (item.since ?? null)) return true;
  return condKey(t.park?.clears_when) !== item.clears;
}

// What an item came to, read from the queue `q` as the session left it, since its own words for it differ
// each time. One still on the same park is read from that park alone, settled or `handed`: outcome takes a
// park listed with an ageing marker or a note as no longer parked, and one whose ask gate the session
// released (queue.mjs gate-yes) as handed on.
function cameTo(item, q, handed) {
  const t = q?.tickets?.[item.ticket];
  if (item.kind === 'parked' && t?.state === 'parked' && (t.park?.since ?? null) === (item.since ?? null)) {
    if (item.gate?.asked && t.park?.gate?.yes_at) return 'gate released';
    const clears = condKey(t.park?.clears_when);
    return clears && clears !== item.clears ? `waits on ${describeCond(t.park.clears_when)}` : 'handed';
  }
  if (handed) return 'handed';
  if (!q?.tickets) return 'settled';
  if (!stateChanged(item, q)) return 'left as it was';
  if (!t) return 'left the batch';
  return item.kind === 'parked' ? 'requeued' : 'state changed';
}
// A session's verdict: [[ticket, what it came to]] per item, in the fingerprint's order, so the same
// verdict on the same items reads the same. Null for one that gave none: the usage limit refused it, it
// ran out of time, or its answer could not be read.
function verdictOf(o, q) {
  if (o.kept || o.error) return null;
  const did = new Map([...o.settled.map((x) => [x.item, cameTo(x.item, q, false)]), ...o.handed.map((x) => [x.item, cameTo(x.item, q, true)])]);
  return inOrder([...did.keys()]).map((i) => [i.ticket, did.get(i)]);
}

// A reaped session's row: of what it says it settled (outcome), how many tickets the queue `q` holds
// otherwise since, its verdict, and the fingerprint startDecider took of its inputs, null on one started
// before it took any. One the usage limit refused settled nothing.
export const sessionRow = (rec, o, q, now = new Date()) => ({
  at: now.toISOString(), kind: 'session', caller: 'decider', id: rec.id, items: rec.items?.length ?? 0,
  settled: o.kept ? 0 : o.settled.length, changed: o.kept ? 0 : o.settled.filter((x) => stateChanged(x.item, q)).length,
  cost: o.cost ?? null, ...(o.kept ? { kept: true } : {}),
  fingerprint: rec.fingerprint ?? null, fingerprint_version: rec.fingerprint_version ?? null, verdict: verdictOf(o, q),
});

// A session's row as it starts (`rec` startDecider's): the fingerprint of what it was given, so a call whose
// session row is never written (the supervisor lost its record, or it is still running) still says it.
export const startRow = (rec, now = new Date()) => ({
  at: now.toISOString(), kind: 'started', caller: 'decider', id: rec.id, fingerprint: rec.fingerprint ?? null, fingerprint_version: rec.fingerprint_version ?? null,
});

// One window's settle counts, [from, to) in ms: `code`, the reconcile step's settles in the decision
// log (`decisions`, source reconcile); `deciderChanged`, the tickets decider sessions settled with a
// state change; `noChange`, the sessions that changed none; `sessions`; `repeats`, repeat parks.
export function settleCounts(log, decisions, from, to) {
  const inWin = (at) => { const t = Date.parse(at); return t >= from && t < to; };
  const sessions = log.filter((r) => r.kind === 'session' && inWin(r.at));
  return {
    code: decisions.filter((d) => d.source === 'reconcile' && inWin(d.at)).length,
    deciderChanged: sessions.reduce((n, r) => n + (Number(r.changed) || 0), 0),
    noChange: sessions.filter((r) => !Number(r.changed)).length,
    sessions: sessions.length,
    repeats: log.filter((r) => r.kind === 'repeat' && inWin(r.at)).length,
  };
}
const SETTLE_LINES = [['code', 'code settles'], ['deciderChanged', 'decider settles with a state change'], ['noChange', 'decider sessions with no state change'], ['repeats', 'repeat parks'], ['sessions', 'decider sessions']];
// The counts as lines, this week against the week before ({now, before}, each settleCounts'), or none
// where both are empty: `- code settles: 4 (week before 2, +2)` (stop-review.mjs compareLine).
export function settleLines(cmp) {
  if (!cmp || SETTLE_LINES.every(([k]) => !cmp.now[k] && !cmp.before[k])) return [];
  return SETTLE_LINES.map(([k, name]) => compareLine(name, cmp.now[k], cmp.before[k]));
}

// ---- taking a recommended review gap ---------------------------------------------------------------
// Each gap call the supervisor took, in <state>/taken-gaps.json by ticket and PR: {ticket, pr, answer,
// at, applied, refused}. `applied` once needs-you recorded the answer on the PR; until then the answer
// waits in the ticket's briefing, while the ticket's own worker runs or is about to. `refused` (needs-you's
// reason) once recording it was refused. Keyed on the ticket and PR alone, not the gap's wording: a
// review that words the same gap or its recommendation afresh is the same call, taken once.
export const takenGapsPath = (state) => join(state, 'taken-gaps.json');
export const readTakenGaps = (state) => readJson(takenGapsPath(state), {}) ?? {};
const takenKey = (item, call) => `gap-${h(`${item.ticket}\0PR ${call.pr}`)}`;

// The call as the decision log keeps it: the recommendation taken over leaving the gap to the person.
export const gapDecision = (call) => ({
  question: `PR #${call.pr} review gap${call.gaps.length === 1 ? '' : 's'} marked the person's call: ${call.gaps.map((g) => g.gap.replace(/\s+/g, ' ')).join(' | ')}`,
  options: [call.answer, 'leave the gap to the person'], chose: call.answer, category: 'review',
});

// Takes each recommended gap call (presort's `take`) for the person under autopilot-judgement yes.
// With the ticket's worker running or about to start, that worker is left alone: the answer goes into
// the ticket's briefing for the next worker on the PR and is logged as taken, and a later decide whose
// ticket no longer runs records it on the PR.
// Otherwise it is recorded through `record(ticket, answer)` (needs-you.mjs record <repo> <TICKET> answer
// --by decider, which posts it on the PR marked as desk's take, keeps it for the PR's next worker,
// out of the ticket's Decisions, and requeues it), then logged. A call taken once whose gap a later pass still lists on that PR, however it
// is worded, is the person's. So is one needs-you refused: the refusal is kept, so no later tick tries it
// again (needs-you posts on the PR before what can refuse it). Both come back in `hand`.
// -> {lines, hand: [{item, why}]}.
export function takeGaps(state, take, { record, repo = null, now = new Date() }) {
  const reg = readTakenGaps(state);
  const lines = [];
  const hand = [];
  let wrote = false;
  for (const { item, call } of take) {
    const key = takenKey(item, call);
    const was = reg[key];
    const waiting = ['queued', 'triaged', 'running'].includes(item.state);
    if (was?.refused) {
      hand.push({ item, why: `taking its review gap's recommendation ("${was.answer}") on PR #${call.pr} was refused at ${was.refused_at}: ${was.refused}` });
      continue;
    }
    if (was?.applied) {
      // Requeued, or its worker on the PR still running: the answer has not been carried out yet.
      if (waiting) continue;
      hand.push({ item, why: `its review gap's recommendation ("${was.answer}") was taken once already on PR #${call.pr}, and a pass still lists a gap on it: a call is taken once, so it goes to a person` });
      continue;
    }
    const log = () => appendDecisions([decisionEntry({ decision: gapDecision(call), ticket: item.ticket, run: 'decider', repo, pr: call.pr, source: 'decider', at: now.toISOString() })], state);
    // A worker running, or one about to start: it is left alone. The answer goes into the ticket's
    // briefing, which its next worker reads (as needs-you.mjs movedOn keeps one), and a later decide
    // that finds the ticket out of a worker records it on the PR.
    if (waiting) {
      if (was) continue;
      saveAnswer(state, item.ticket, `${call.answer}\n\n(The recommended option on PR #${call.pr}'s review gap marked the person's call, taken by the decider under config §3 autopilot-judgement yes, not by the person.)`, now.toISOString());
      reg[key] = { ticket: item.ticket, pr: call.pr, answer: call.answer, at: now.toISOString(), applied: false };
      wrote = true;
      log();
      const why = item.state === 'running' ? `${item.ticket}'s worker is running and is left alone` : `${item.ticket} is ${item.state}, its worker not started`;
      lines.push(`decider: took for the person under autopilot-judgement: ${item.ticket} PR #${call.pr} review gap, "${call.answer}"; kept in its briefing for the next worker on the PR, as ${why}, and posted on the PR once no worker runs`);
      continue;
    }
    // A call kept while a worker ran is recorded as it was kept, whatever a later review words.
    const answer = was?.answer ?? call.answer;
    const r = record(item.ticket, answer);
    if (!r.ok) {
      const why = String(r.out ?? '').trim().split('\n').pop() || 'needs-you said nothing';
      reg[key] = { ticket: item.ticket, pr: call.pr, answer, at: was?.at ?? now.toISOString(), applied: false, refused: why, refused_at: now.toISOString() };
      wrote = true;
      hand.push({ item, why: `taking its review gap's recommendation ("${answer}") was refused: ${why}` });
      continue;
    }
    reg[key] = { ticket: item.ticket, pr: call.pr, answer, at: was?.at ?? now.toISOString(), applied: true };
    wrote = true;
    if (!was) log();
    lines.push(`decider: took for the person under autopilot-judgement: ${item.ticket} PR #${call.pr} review gap, "${answer}" (needs-you record answer: ${String(r.out ?? '').trim().split('\n').pop()})`);
  }
  if (wrote) { mkdirSync(state, { recursive: true }); writeFileSync(takenGapsPath(state), `${JSON.stringify(reg, null, 2)}\n`); }
  return { lines, hand };
}

// A recorded clears-when as one comparable string, or null for none or one still to be restated.
function condKey(c) {
  return recorded(c) ? JSON.stringify(c) : null;
}

// The tickets of `items` parked on an unreadable clears-when, and with a queue `q` only those whose park
// still is. Once a session has seen them, or none will, the supervisor records each as none, so the park
// is the person's.
export const restateKeys = (items, q = null) => [...new Set(items.filter((i) => i.restate != null).map((i) => i.ticket))]
  .filter((k) => !q || restating(q.tickets?.[k]?.park?.clears_when));

// ---- the handed register -----------------------------------------------------------------------
export const handedPath = (state) => join(state, 'handed.json');
export const readHanded = (state) => readJson(handedPath(state), {}) ?? {};
const writeHanded = (state, r) => writeFileSync(handedPath(state), `${JSON.stringify(r, null, 2)}\n`);

// Has the person answered this ticket since the item was handed on? answer.mjs records every answer,
// the digest's included, in the ticket's briefing.
export function answers(state, entry) {
  const brief = join(state, 'briefings', `${entry.ticket}.md`);
  if (!existsSync(brief)) return [];
  return answerEntriesSince(readFileSync(brief, 'utf8'), entry.at);
}
export const answered = (state, entry) => answers(state, entry).length > 0;

// Items a session may be started for: none handed on and still unanswered. One answered since it was
// handed on carries those answers ([{at, text}]), so the session acts on them, and so does a park
// never handed on that was answered since it parked.
export function freshItems(state, items, handed = readHanded(state)) {
  return items
    .filter((i) => !handed[i.id] || answered(state, handed[i.id]))
    .map((i) => {
      const got = handed[i.id] ? answers(state, handed[i.id]) : i.kind === 'parked' && i.since ? answers(state, { ticket: i.ticket, at: i.since }) : [];
      return got.length ? { ...i, answers: got } : i;
    });
}

// A handed item the pass stops listing leaves a tombstone in <state>/handed-gone.json. Listed again
// within TOMBSTONE_MS and unanswered since it was handed on, it is handed again by no one: it goes back
// on the digest as it was, its `repeats` one more. Later, it is handed on afresh, carrying its count.
// A tombstone is kept TOMBSTONE_KEEP_MS.
export const TOMBSTONE_MS = 24 * 60 * 60 * 1000;
export const TOMBSTONE_KEEP_MS = 7 * TOMBSTONE_MS;
// A handed wait line the pass stops listing stays on the digest this long, its entry marked `unlisted` with
// when the pass first left it out, before it leaves: a base read flipping between red and unknown, an outage hold
// lifting and coming back as PRs cross its threshold, or a pass that skips the check writing the line
// leaves a line out for about an hour, and it is the same item when it comes back.
export const UNLISTED_GRACE_MS = 2 * 60 * 60 * 1000;
export const gonePath = (state) => join(state, 'handed-gone.json');
export const readGone = (state) => readJson(gonePath(state), {}) ?? {};
const writeGone = (state, r) => writeFileSync(gonePath(state), `${JSON.stringify(r, null, 2)}\n`);

// Records items handed on and returns the ones newly recorded, each with its `repeats` where it has
// some. One already handed and still unanswered keeps its time, so a later answer still counts; one
// answered since is handed again from now.
export function handItems(state, handed, now = new Date()) {
  const r = readHanded(state);
  const gone = readGone(state);
  const added = [];
  for (const h of handed) {
    if (r[h.item.id] && !answered(state, r[h.item.id])) continue;
    const repeats = gone[h.item.id] ? (gone[h.item.id].repeats ?? 0) + 1 : 0;
    delete gone[h.item.id];
    r[h.item.id] = { id: h.item.id, ticket: h.item.ticket, kind: h.item.kind, text: h.item.text, why: h.why, at: now.toISOString(), ...(h.item.base ? { base: h.item.base } : {}), ...(repeats ? { repeats } : {}) };
    added.push(repeats ? { ...h, repeats } : h);
  }
  if (added.length) writeHanded(state, r);
  if (added.some((x) => x.repeats)) writeGone(state, gone);
  return added;
}

// Removes the handed items `ids`.
export function dropHanded(state, ids) {
  const r = readHanded(state);
  for (const id of ids) delete r[id];
  writeHanded(state, r);
}

// Takes every handed item the latest pass no longer lists off the digest, leaving its tombstone: it was
// settled some other way, or it is gone for now. A wait line (any kind but a park) is kept through
// UNLISTED_GRACE_MS first, marked `unlisted`, and listed again in that time it simply goes on; one whose
// ticket is done or that was answered since it was handed on leaves at once, as does every item with
// `grace` false (the supervisor sets it false on an idle verdict). `q` is the queue as the pass
// left it. One it still lists keeps its time and takes the line's latest wording, unless it was handed on
// at another base than the item now names, which drops it with no tombstone. One listed again that its
// tombstone puts back is returned in `back`. The archive check's own items (kind `archive`, batch.mjs)
// are no pass's, and that check drops them. Returns {kept, back}.
export function pruneHanded(state, items, now = new Date(), { q = null, grace = true } = {}) {
  const r = readHanded(state);
  const gone = readGone(state);
  const live = new Map(items.map((i) => [i.id, i]));
  const age = (t) => now - Date.parse(t.gone);
  const back = [];
  let tombs = false;
  let unlisting = false;
  const leaves = (id, e, at) => {
    const { unlisted: _, ...rest } = e;
    gone[id] = { ...rest, gone: at };
    delete r[id];
    tombs = true;
  };
  // One left out past its grace left the digest when the grace ran out, whether or not it is listed now.
  for (const [id, e] of Object.entries(r)) {
    const end = e.unlisted ? Date.parse(e.unlisted) + UNLISTED_GRACE_MS : NaN;
    if (end <= now.getTime()) leaves(id, e, new Date(end).toISOString());
  }
  // An entry recorded under the id an earlier key gave the same item (its ticket, kind and text, or for a
  // wait line the key its text gives now) takes the item's id, so a register written before the key changed
  // is not handed on afresh. An aged park's text carries its ageing marker, which that entry predates, so
  // its `plain` text matches too.
  let rekeyed = false;
  for (const [id, i] of live) {
    if (r[id] || gone[id]) continue;
    const old = Object.entries(r).find(([k, e]) => !live.has(k) && e.ticket === i.ticket && e.kind === i.kind
      && (e.text === i.text || (i.plain != null && e.text === i.plain) || (i.kind !== 'parked' && waitKey(e.text) === waitKey(i.text))));
    if (!old) continue;
    r[id] = { ...old[1], id };
    delete r[old[0]];
    rekeyed = true;
  }
  for (const id of live.keys()) {
    const t = gone[id];
    if (!t || r[id]) continue;
    if (age(t) < TOMBSTONE_MS && !answered(state, t)) {
      const { gone: _, ...e } = t;
      r[id] = { ...e, repeats: (t.repeats ?? 0) + 1 };
      back.push(r[id]);
      delete gone[id];
      tombs = true;
    } else if (answered(state, t)) {
      delete gone[id];
      tombs = true;
    }
  }
  const moved = (e, i) => !!(e.base && i.base && e.base !== i.base);
  const kept = {};
  const graced = (e) => grace && e.kind !== 'parked' && q?.tickets?.[e.ticket]?.state !== 'done' && !answered(state, e);
  for (const [id, e] of Object.entries(r)) {
    if ((live.has(id) && !moved(e, live.get(id))) || e.kind === 'archive') {
      const { unlisted, ...rest } = e;
      kept[id] = unlisted && live.has(id) ? rest : e;
      if (unlisted && live.has(id)) unlisting = true;
    } else if (live.has(id)) {
      // Handed on at another base: dropped, with no tombstone.
    } else if (graced(e)) {
      kept[id] = e.unlisted ? e : { ...e, unlisted: now.toISOString() };
      if (!e.unlisted) unlisting = true;
    } else {
      leaves(id, e, now.toISOString());
    }
  }
  for (const [id, t] of Object.entries(gone)) {
    if (!(age(t) < TOMBSTONE_KEEP_MS)) { delete gone[id]; tombs = true; }
  }
  const reworded = Object.entries(kept).filter(([id, e]) => live.has(id) && (e.text !== live.get(id).text || (!e.base && live.get(id).base)));
  for (const [id, e] of reworded) {
    e.text = live.get(id).text;
    if (live.get(id).base) e.base = live.get(id).base;
  }
  if (Object.keys(kept).length !== Object.keys(r).length || reworded.length || back.length || rekeyed || unlisting || tombs) writeHanded(state, kept);
  if (tombs) writeGone(state, gone);
  return { kept, back: back.filter((e) => kept[e.id]) };
}

// A listed item's ticket as the queue holds it: its state and, for a park, when it parked. A session
// that settled an item the next pass still lists settled nothing only where this is unchanged.
export const liveState = (item) => JSON.stringify([item.kind === 'parked' ? 'parked' : item.state ?? null, item.since ?? null]);

// ---- moving a ticket to another batch --------------------------------------------------------------
// The repo's other running batches a ticket of this batch can be moved into (batch-state.mjs
// moveTargetsOf), asked of queue.mjs in the supervisor's checkout. None when queue.mjs cannot say.
export function runningBatches(bin, { cwd, env = process.env } = {}) {
  const r = spawnSync(process.execPath, [join(bin, 'queue.mjs'), 'running'], { cwd, env, encoding: 'utf8' });
  try { return r.status === 0 ? moveTargetsOf(r.stdout) : []; } catch { return []; }
}
// A hand-on about a ticket's base or batch offers the person needs-you's move (batch-state.mjs moveOffer).
const BASE_ASK = /\b(base|batch)\b/i;

// ---- the session ---------------------------------------------------------------------------------
// Only what settling needs: requeue, move and record, read the ticket and the PR, read the state directory.
// Under config §3 autopilot-judgement yes (`judgement`), also take a call a worker parked on with a
// recommended option: answer it (answer.mjs --taken, which records no grant) and log it as the decider's.
export function deciderSettings({ bin, state, judgement = null }) {
  return {
    permissions: {
      allow: [
        `Bash(node ${join(bin, 'queue.mjs')} requeue:*)`,
        `Bash(node ${join(bin, 'needs-you.mjs')} move:*)`,
        `Bash(node ${join(bin, 'queue.mjs')} clears-when:*)`,
        `Bash(node ${join(bin, 'queue.mjs')} gate-yes:*)`,
        `Bash(node ${join(bin, 'queue.mjs')} render)`,
        ...(judgement === 'yes' ? [
          `Bash(node ${join(bin, 'answer.mjs')} --taken:*)`,
          `Bash(node ${join(bin, 'decisions.mjs')} log --source decider:*)`,
        ] : []),
        'Bash(desk-jira get:*)',
        'Bash(gh pr view:*)',
        `Read(/${state}/**)`,
        `Grep(/${state}/**)`,
        `Glob(/${state}/**)`,
      ],
      deny: ['Edit', 'Write', 'WebFetch', 'WebSearch', 'Agent'],
      additionalDirectories: [state],
    },
  };
}

// Whether an item's clears-when (a JSON string) is a live read or host action a pass runs.
const passRunsOf = (clears) => { try { return !!clears && passRuns(JSON.parse(clears)?.kind); } catch { return false; } };

export function deciderPrompt({ slug, report, items, rules, bin, state = null, webRead = false, targets = [], judgement = null }) {
  const answerLines = (i) => (i.answers ?? []).map((a) => `  - answered ${a.at}: ${a.text.replace(/\n/g, '\n    ')}`);
  const prevLines = (i) => (i.prev?.question ? [`  - park ${i.round}; the last requeue cleared park ${i.round - 1}: ${i.prev.question.replace(/\n/g, ' ')}`] : []);
  const questionLines = (i) => (i.questions ?? []).map((x) => `  - open question: ${x}`);
  const restateLines = (i) => (i.restate != null ? [`  - clears-when to restate: ${i.restate.replace(/\n/g, ' ')}`] : []);
  const notAsked = (i) => i.kind === 'parked' && i.gate && !i.gate.asked;
  const gateLines = (i) => (notAsked(i) ? [`  - not the person's by the ask gate: ${String(i.gate.why ?? '').replace(/\n/g, ' ')}`] : []);
  const gateYes = (i) => i.kind === 'parked' && i.gate?.asked && i.answers?.length && passRunsOf(i.clears);
  const gateYesLines = (i) => (gateYes(i) ? ['  - asked by the ask gate on a step only a pass runs (a live read or host action)'] : []);
  const list = items.flatMap((i) => [`- id \`${i.id}\` · ${i.ticket} · ${i.kind}${i.lane ? ` · lane ${i.lane}` : ''}: ${i.text}`, ...restateLines(i), ...gateLines(i), ...gateYesLines(i), ...questionLines(i), ...prevLines(i), ...answerLines(i)]).join('\n');
  // Only when such an item is answered, so a prompt without any reads as it always has. A requeued
  // worker cannot run the step, so it would park on it again and be asked again: the yes releases the
  // gate instead, and the pass runs the step itself (queue.mjs gate-yes).
  const onGateYes = items.some(gateYes) ? [
    `- an item marked "asked by the ask gate on a step only a pass runs" is answered: never requeue it, since its worker cannot run that step and would only park on it again. Where the answer says yes to the step, release its gate with \`node ${join(bin, 'queue.mjs')} gate-yes <TICKET>\`, so the next pass runs the step and requeues the ticket with its output, and settle the item. Where the answer says no, record \`node ${join(bin, 'queue.mjs')} clears-when <TICKET> none\`, which leaves the park the person's, and hand the item on with the answer as its \`why\`. Where the answer is neither, hand it on`,
  ] : [];
  // Only at §3b "Ask gate" on, where an item carries the gate's reading, so a prompt without any reads as it always has.
  const onGate = items.some(notAsked) ? [
    '- an item marked "not the person\'s by the ask gate" names no step only the person may take (config §3b "Ask gate" is `on`, which reads what the parked step can do, not its words): money, production or other ask-category words in its question do not make it an ask category or a reason to hand it on. The other rules here still apply to it',
  ] : [];
  // Only when an item's clears-when did not read, so a prompt without any reads as it always has.
  const onRestate = items.some((i) => i.restate != null) ? [
    `- an item with a "clears-when to restate" under it was parked with a condition no form reads, often a command or a sentence. Restate it once: where it names one fact a script can read, record that fact as one of the forms above (a \`gh pr view <n> … MERGED\` is \`pr <n> merged\`), keeping its meaning and adding nothing; where it names nothing a script can read (a person's answer, a comment, a sign-off), record \`none\` with \`node ${join(bin, 'queue.mjs')} clears-when <TICKET> none\`. Then deal with the item as the rest of these rules say: one now waiting on a recorded form is settled, and one recorded \`none\` goes to the person unless another rule settles it`,
  ] : [];
  // Only when a parked item names a host action no pass is running, so a prompt without any reads as it always has.
  const onHost = items.some((i) => i.kind === 'parked' && hostActionPark(i.text) && !passRunsOf(i.clears)) ? [
    '- an item that names a `host action` is one no pass started: its result file (`host-<action>-<commit>.json`) is never written, so never record a clears-when on that file (it is refused). Hand it on with what it asks for beside the action, or why the action did not run, as its `why`, unless another rule settles it',
  ] : [];
  // Only when an item has a previous park, so a prompt without any reads as it always has.
  const onRepeats = items.some((i) => i.prev?.question) ? [
    '- an item whose last requeue cleared a park asking the same thing in other words, with no answer under it, would only park again: hand it on, naming both parks in its `why`, rather than requeue it',
  ] : [];
  // Only when an item has answers, so a prompt without any reads as it always has.
  const onAnswers = items.some((i) => i.answers?.length) ? [
    '- an item with an answer under it was answered by the person since it parked or was handed on: act on the answer, and never hand the same question back. Where the answer lets the ticket carry on and it is lane A, B, D or E, and its park does not start `lane C` or `lane D` (one parked at triage), requeue it (its worker reads the answer from the briefing) and settle the item. Where the answer says to run it in another batch or on another base, move it there instead (a requeue would respawn it here, on this base): a batch that is not running cannot take it, so hand the item on naming the batches running. Where the step the answer asks for needs a config §3 row that is not `yes` (merging a green PR needs `pr-merge-green`, for one), hand the item on with that step and that row as its `why`, not the original question',
  ] : [];
  // Only when an item is parked, so a prompt without any reads as it always has.
  const onMove = items.some((i) => i.kind === 'parked') ? [
    `- move a parked ticket into another running batch of this repo, its next worker on that batch's base: \`node ${join(bin, 'needs-you.mjs')} move ${slug} <TICKET> <batch>\` (the standing batch is \`standing\`). The batches running beside this one: ${targetsText(targets)}`,
  ] : [];
  // Only where this repo's workers can read the web, so a prompt for any other repo reads as it always has.
  const onWeb = webRead ? [
    '- a park asking only for a public fact (a published figure, or a page, robots.txt or terms anyone can read on the web) is not a fact only the person holds: this repo\'s workers can search and read the web (config §3 `worker-web-read` is `yes`). On lane A, B, D or E, requeue it for its worker to look the fact up, and settle the item',
  ] : [];
  // Only where config §3 autopilot-judgement is yes and an item is parked, so a prompt for any other
  // repo reads as it always has. The ask categories are decisions.mjs ASK_CATEGORIES, worded as ask-or-take.md asks them.
  const takes = judgement === 'yes' && items.some((i) => i.kind === 'parked');
  const onTake = takes ? [
    `- take a call a worker could have taken itself (config §3 \`autopilot-judgement\` is \`yes\`): a park on lane A, B, D or E whose question marks one option as recommended (or as the worker's pick), on a ${TAKE_CATEGORIES.join(', ')} call, that touches no money, legal or regulatory matter, production data or credentials, new customer-facing copy or customer copy where length means cost, or fact only the person holds. Write the call once as <CALL>, \`'{"question": "<the question parked on, one line>", "options": ["<the recommended option>", "<each other option>"], "chose": "<the recommended option>", "category": "<one of ${TAKE_CATEGORIES.join(', ')}>"}'\`. Record it as the answer (which refuses an ask category before it writes anything), requeue it as above, then log the call, in that order, each only once the one before it succeeded, and settle the item:`,
    `  \`node ${join(bin, 'answer.mjs')} --taken <TICKET> <CALL>\`, which gives the worker "${recommendedAnswer({ chose: '<the recommended option>', category: '<category>' }, 'the decider')}"`,
    `  \`node ${join(bin, 'decisions.mjs')} log --source decider <TICKET> <CALL>\``,
    '  Keep the shell quoting whole: inside the single-quoted JSON write an apostrophe as `\'\\\'\'`, and leave `` ` `` and `$` out of it',
    '  A park with no option marked recommended, one in an ask category, one a session has claimed, one naming a config §3 row that is not `yes`, one asking what its last requeue\'s park asked, or one either command refuses: hand it on',
  ] : [];
  return [
    `${DECIDER_OPENING}${slug}. A pass has just exited needing the person, and nobody is reading: settle what the recovery rules below let the orchestrator do without asking, and hand everything else to the check-in digest. You cannot ask anything.`,
    '',
    'What you may do, and nothing else:',
    `- requeue a ticket whose worker parked asking for more agent work, on lane A, B, D or E:\`node ${join(bin, 'queue.mjs')} requeue <TICKET>\``,
    ...onMove,
    `- read: \`node ${join(bin, 'queue.mjs')} render\`, \`desk-jira get <KEY>\`, \`gh pr view <n> --json state,isDraft,headRefOid\`, and ${DECIDER_STATE}${state ? ` (${state})` : ''} with the Read, Grep and Glob tools only. Run each allowed command on its own: no \`cd\`, pipe or \`;\`, which are refused`,
    `- never requeue a lane C ticket or a park that starts \`lane C\` or \`lane D\` (parked at triage on its lane), never requeue or record a clears-when for a park that starts \`${LEFT_PREFIX}\` (left in a finished feature batch), never answer a ${takes ? 'product, design or copy question other than by taking its recommended option as below' : 'product, design or copy question'}, and never act on anything that needs a config §3 row that is not \`yes\`: hand those on`,
    `- for a parked ticket you hand on that waits on something a script can read, record it so a later pass settles it with no session: \`node ${join(bin, 'queue.mjs')} clears-when <TICKET> "<${CLEARS_WHEN_FORMS}>"\``,
    ...onHost,
    ...onRestate,
    ...onAnswers,
    ...onGateYes,
    ...onTake,
    ...onGate,
    ...onWeb,
    ...onRepeats,
    '',
    '## The items',
    '',
    list,
    '',
    '## The pass report',
    '',
    String(report ?? '').trimEnd(),
    '',
    '## The recovery rules',
    '',
    String(rules ?? '').trimEnd(),
    '',
    '## Your answer',
    '',
    `End your reply with one line, at the start of a line, giving every item id once: \`${RESULT_MARK} {"settled": [{"id": "<id>", "did": "<what you did, one line>"}], "handed": [{"id": "<id>", "why": "<why it needs the person, one line>"}]}\`. An item you leave out is handed on.`,
  ].join('\n');
}

// A decider session's id, which names its files: the time it started, with nothing a file name cannot hold.
const runId = (now) => now.toISOString().replace(/[:.]/g, '-');
// When the decider session `id` started, in ms, or NaN for a name that is no such id.
export function runTime(id) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/.exec(id);
  return m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`) : NaN;
}

// Starts the session detached, on the login new work starts on (call-login.mjs), its JSON result written to
// <state>/decider/<id>.json. Returns the record the supervisor keeps until the session ends, or
// { wait }, starting nothing, when the subscription is at its limit, no login here is signed in to it,
// or the pass's last health check found the API refusing its login (health.mjs refusedLogin), which
// that check's own item names to the person.
export function startDecider({ state, slug, bin, report, items, rules, webRead = false, targets = [], judgement = null, cwd, env = process.env, claude = 'claude', now = new Date() }) {
  const run = startHeadless({ state, kind: 'decider', id: runId(now), effort: DECIDER_EFFORT, addDirs: [state], cwd, env, claude, now,
    settings: deciderSettings({ bin, state, judgement }), prompt: deciderPrompt({ slug, report, items, rules, bin, state, webRead, targets, judgement }) });
  return run.wait ? run : { ...run, items, targets, ...deciderFingerprint({ state, items, rules, webRead, targets, judgement }) };
}

// Starts one short headless session detached, on the login new work starts on (call-login.mjs), its settings,
// prompt and `--output-format json` result written to <state>/<kind>/<id>.*. -> { id, pid, started, out,
// login }, or { wait }, starting nothing, when no login can take it now, the pass's last health check
// found the API refusing its login (health.mjs refusedLogin), or a session on it was refused and no
// health check of it has passed since (refusedSince).
export function startHeadless({ state, kind, id, dir, settings, prompt, addDirs, effort, cwd, env: callerEnv = process.env, claude = 'claude', now = new Date() }) {
  const call = headlessCall({ state, kind, id, dir, settings, prompt, addDirs, effort, env: callerEnv, now });
  if (call.wait) return call;
  const fd = openSync(call.out, 'w');
  const child = spawn(claude, call.args, { cwd, env: call.env, detached: true, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  child.on('error', () => {});
  child.unref();
  return { id, pid: child.pid ?? null, started: now.toISOString(), out: call.out, login: call.login };
}

// What one short headless session runs with, its settings and prompt written to <state>/<kind>/<id>.* (`dir`
// in place of <state>/<kind> where given):
// { args (claude's), env, out (where its `--output-format json` result goes), login }, or { wait } as
// startHeadless gives it. The caller starts it, detached or not.
export function headlessCall({ state, kind, id, dir = join(state, kind), settings, prompt, addDirs, effort, env: callerEnv = process.env, now = new Date() }) {
  const { login, env, wait } = callLogin({ env: callerEnv, now: now.getTime(), fixed: true });
  if (wait) return { wait };
  const own = loginOf(callerEnv.CLAUDE_CONFIG_DIR);
  const refused = refusedLogin(state, login, login ? own : null);
  if (refused) return { wait: `its login${login ? ` ${login.name}` : ''} failed its health check, ${refused}` };
  const since = refusedSince(state, login, own);
  if (since) return { wait: `its login${login ? ` ${login.name}` : ''} was refused at ${since.at} and has passed no health check since: ${since.why}` };
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.settings.json`);
  writeFileSync(join(dir, `${id}.prompt.md`), prompt);
  const args = ['-p', prompt, '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--settings', JSON.stringify(settings), ...addDirs.flatMap((d) => ['--add-dir', d]), '--effort', effort];
  // One short session: the 5-minute prompt cache costs less to write than the 1-hour one.
  const call = fixedClaude(args, { ...env, FORCE_PROMPT_CACHING_5M: '1' });
  const settingsAt = call.args.indexOf('--settings') + 1;
  writeFileSync(file, `${JSON.stringify(JSON.parse(call.args[settingsAt]), null, 2)}\n`);
  call.args[settingsAt] = file;
  return { args: call.args, env: call.env, out: join(dir, `${id}.json`), login: login?.name ?? null };
}

// The payload on the last `mark` line of a headless session's `--output-format json` text:
// {cost, payload}, or {cost, error} when there is no result line, no mark line or no JSON after it.
export function markedResult(text, mark) {
  const d = lastResult(text);
  if (!d) return { cost: null, error: `no result (${cutText(String(text ?? '').trim().split('\n').at(-1), 120) || 'empty output'})` };
  const cost = Number(d.total_cost_usd) || 0;
  const line = String(d.result ?? '').split('\n').reverse().find((l) => l.trimStart().startsWith(mark));
  if (!line) return { cost, error: `no ${mark} line` };
  try { return { cost, payload: JSON.parse(line.trimStart().slice(mark.length)) }; } catch { return { cost, error: `an unreadable ${mark} line` }; }
}

// A headless session's marked payload from its output file `out`: {cost, payload}, or {cost, error} when
// there is none to read, with `limit: true` when the usage limit stopped it.
export function readMarked(out, mark) {
  let text = '';
  try { text = readFileSync(out, 'utf8'); } catch { return { cost: null, error: 'no output' }; }
  const r = markedResult(text, mark);
  if (r.error && usageLimit(text).last?.kind === 'limit') return { cost: r.cost, error: 'stopped at the usage limit', limit: true };
  return r;
}

// The session's answer from its JSON result: {cost, settled: {id: did}, handed: {id: why}} or
// {cost, error} when there is no result line to read, with `limit: true` when the usage limit refused it.
export function readResult(out) {
  const { cost, error, limit, payload: r } = readMarked(out, RESULT_MARK);
  if (error) return { cost, error, ...(limit ? { limit } : {}) };
  const pairs = (xs, k) => Object.fromEntries((Array.isArray(xs) ? xs : []).filter((x) => x?.id).map((x) => [x.id, String(x[k] ?? '')]));
  return { cost, settled: pairs(r.settled, 'did'), handed: pairs(r.handed, 'why') };
}

// What a finished session settled and handed on. A park it says it settled that is still parked with
// the same question was not settled, unless it now waits on a clears-when it did not have, which each
// pass checks, or is put off in the "not now" register (read from `state`): either is settled, whatever
// the session called it. `q` is the queue as it stands now. A session the usage limit refused settled
// and handed on nothing: its items are kept for the next one. A park handed on that is about the
// ticket's base or batch offers the move, with the batches running when the session started.
export function outcome(rec, result, q = {}, { state = null } = {}) {
  if (result.limit) return { settled: [], handed: [], kept: rec.items, cost: result.cost ?? null };
  const settled = [];
  const handed = [];
  const ts = rec.targets ?? [];
  const offered = (item, why) => (item.kind === 'parked' && ts.length && (BASE_ASK.test(item.text) || BASE_ASK.test(why)) && !why.includes('move <batch>')
    ? `${why}; ${moveOffer(ts)}` : why);
  let register = null;
  const putOff = (t) => {
    if (!state) return false;
    register ??= readRegister(state);
    return lookup(register, { ticket: t.key, question: t.park.question, inputs: t.park.inputs ?? {} }).status === 'put_off';
  };
  for (const item of rec.items) {
    const did = result.settled?.[item.id];
    const t = q.tickets?.[item.ticket];
    const still = item.kind === 'parked' && t?.state === 'parked' && String(t.park?.question ?? '') === item.text;
    const waits = still && condKey(t.park?.clears_when) && condKey(t.park.clears_when) !== item.clears;
    if (waits) settled.push({ item, did: `recorded clears-when "${describeCond(t.park.clears_when)}", which a later pass checks` });
    else if (still && putOff(t)) settled.push({ item, did: 'put off with "not now": left parked until its inputs change' });
    else if (did != null && !still) settled.push({ item, did });
    else if (did != null) handed.push({ item, why: offered(item, `the decider said "${did}", but ${item.ticket} is still parked`) });
    else handed.push({ item, why: offered(item, result.error ? `decider ${result.error}` : result.handed?.[item.id] || 'the decider handed it on') });
  }
  return { settled, handed, cost: result.cost ?? null, ...(result.error ? { error: result.error } : {}) };
}

// The one ticket every item a session was given is about, for its usage ledger line; null where they are
// about several, or any is the batch's own.
export function ticketOfItems(items = []) {
  const keys = new Set(items.map((i) => (i.kind === 'batch' ? null : i.ticket)));
  return keys.size === 1 ? [...keys][0] ?? null : null;
}

// One line for the batch report: the session's cost and what it settled or handed on.
export function reportLine(rec, o) {
  if (o.kept) return `decider ${rec.id}: ${costText(o.cost)}; stopped at the usage limit, so it settled nothing and handed nothing on; ${o.kept.map((i) => i.ticket).join(', ') || 'nothing'} kept for the next decider`;
  const s = o.settled.map((x) => `${x.item.ticket} (${x.did})`).join(', ') || 'nothing';
  const hd = o.handed.map((x) => `${x.item.ticket} (${x.why})`).join(', ') || 'nothing';
  return `decider ${rec.id}: ${costText(o.cost)}; settled ${s}; handed to the digest ${hd}`;
}

// What it did and cost, for the workers and the orchestrator who read the batch notes.
export function noteOutcome(state, o, now = new Date()) {
  if (o.kept) return;
  const at = now.toISOString();
  const lines = [
    `- [decider] ${at} a session ran: ${costText(o.cost)}\n`,
    ...o.settled.map((x) => `- [decider] ${at} ${x.item.ticket}: ${x.did}\n`),
    ...o.handed.map((x) => `- [decider] ${at} ${x.item.ticket}: handed to the check-in digest (${x.why})\n`),
  ];
  if (lines.length) appendFileSync(join(state, 'batch-notes.md'), lines.join(''));
}
