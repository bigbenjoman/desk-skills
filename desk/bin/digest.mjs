#!/usr/bin/env node
// The check-in digest: at each config §3b "Check-in times" slot, one page listing every repo's open
// questions and the decisions taken since the last digest, and one push notification naming the
// counts. Every repo's pass calls checkin(); a machine-wide lock and the last digest's slot make the
// first pass past a slot the only one to build it, and a slot no pass saw is covered by the next one.
// Only a park reading `PRODUCTION BROKEN: …` or an expedited ticket's park is pushed between check-ins
// (urgentParks), and an expedited ticket intake hands on (supervisor.mjs), but for an ask
// its question-handling arm pushes as it is handed on (question-arms.mjs); the page still lists that
// one, but it is not fresh, so it sets off no second push.
//
//   digest.mjs checkin                                    this repo's check-in now, as JSON (the supervisor's idle ticks)
//   digest.mjs answer <slug> <TICKET> "<answer>"          record it through that repo's answer.mjs
//   digest.mjs override <slug> <decision-id> "<choice>"   record an override in that repo's decision log;
//                                                         a lever's adopt or revert takes on or off, and
//                                                         sets the lever by hand in its lever log too
//   digest.mjs ask-again <slug> <TICKET>                  take its put-off question out of the not-now register
//
// The page and its state live in ~/.desk-autopilot/digest/ (DESK_DIGEST_DIR overrides). Exits 0 once
// recorded, 11 (show the person) on anything it refuses: EXIT in batch-state.mjs.
import { ANSWER_VIA_ENV } from './accept-gaps.mjs';
import {
  askLines,
  askList,
} from './ask-groups.mjs';
import {
  ASK_BY_ENV,
  ASK_LEDGER_ENV,
  askId,
  ledgerOnIn,
  recordAsks,
} from './ask-ledger.mjs';
import {
  ageingText,
  browserRead,
  heldBehindOf,
  isHeld,
  leftToPass,
  openUnknowns,
  planFirst,
  planFirstDue,
  planFirstPutOff,
  planFirstWaits,
  sessionClaim,
  settlesByScript,
} from './batch-state.mjs';
import {
  archivedBatches,
  namedBatches,
} from './batches.mjs';
import { takeBorrowLock } from './borrow.mjs';
import {
  DEFAULT_TIMES,
  checkinTimes,
  latestSlot,
  repoCheckinTimes,
} from './checkin-slot.mjs';
import {
  clearsWhenMaxMs,
  planFirstWaitMs,
} from './claims.mjs';
import { describeCond } from './clears-when.mjs';
import {
  readDeciderLog,
  readHanded,
  settleCounts,
  settleLines,
} from './decider.mjs';
import { readDecisions } from './decisions.mjs';
import { configEntries } from './desk-changes.mjs';
import * as E from './desk-env.mjs';
import { baseCredit } from './desk-q-endpoints.mjs';
import {
  STALL_FOR,
  andList,
  baseFailingText,
  newHoldPrs,
  stalledPrs as stalledOf,
  triageOf,
} from './desk-q-model.mjs';
import {
  digestLines as spendLines,
  readLedger,
} from './desk-spend.mjs';
import { unreadableFollowOn } from './harvest.mjs';
import {
  SIGNIN_STALL,
  browserSignins,
} from './health.mjs';
import { handedByIntake } from './intake.mjs';
import {
  jiraSearch,
  keySearch,
} from './jira-search.mjs';
import {
  changeLine,
  isDecided,
  overrideEvent,
  recordLeverDecision,
} from './lever-changes.mjs';
import {
  appendChecked as appendCheckedLeverLog,
  isStateChange,
  read as readLeverLog,
  stampAfter,
} from './lever-log.mjs';
import {
  pageState as leversPageState,
  refresh as refreshLevers,
} from './levers-refresh.mjs';
import {
  leversDir,
  rowLine,
} from './levers-view.mjs';
import { digestNotes } from './maintenance.mjs';
import {
  followCheckText,
  followChecks,
  forInfo,
  parkClaim,
  putOffItemsByState,
  theirTicket,
} from './needs-you.mjs';
import {
  NOT_NOW,
  clearPutOff,
  daysSince,
  lookup,
  questionKey as notNowQuestionKey,
  readRegister,
} from './not-now.mjs';
import {
  readQueueMoves,
  readWarnings,
} from './pass-metrics.mjs';
import {
  PRODUCTION_BROKEN,
  STANDING_ROW,
  approve,
  promotionFor,
  promotionInputs,
  promotionQuestion,
  promotionSlot,
  recordOffered,
  standingOn,
} from './promotion.mjs';
import {
  pushedAsks,
  raisedOf,
  urgentPark,
} from './question-arms.mjs';
import {
  attachArchive,
  everyTicket,
} from './queue-store.mjs';
import { handedBySentry } from './sentry-watch.mjs';
import { readTaken } from './standing.mjs';
import {
  heldWait,
  holdNote,
} from './step-owner.mjs';
import {
  compare as compareStops,
  readStopRows,
  reviewLines,
  weekOf,
  windowStart,
} from './stop-review.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import {
  dirname,
  join,
  resolve,
} from 'node:path';
import { fileURLToPath } from 'node:url';

// The §3b Check-in times and their slots live in checkin-slot.mjs; re-exported for this module's readers.
export { DEFAULT_TIMES, checkinTimes, latestSlot, repoCheckinTimes };
export { PRODUCTION_BROKEN };
export const digestDir = () => E.expandHome(process.env.DESK_DIGEST_DIR ?? join(E.HOME, '.desk-autopilot', 'digest'));
const stateRoot = () => join(E.HOME, '.desk-autopilot');

// The row as read from config: every backtick span, since `08:00`, `17:00` is two of them.
export const checkinRow = () => (E.configValues('checkin-times') ?? []).join(' ') || null;

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const lastFile = (dir) => join(dir, 'last.json');
const answeredFile = (dir) => join(dir, 'answered.json');
const questionKey = (slug, ticket, text) => `${slug}/${ticket}/${createHash('sha256').update(String(text)).digest('hex').slice(0, 12)}`;

// Every batch with a queue or a decision log: {slug, batch, state, queue}, where `batch` is null for a
// repo's standing batch and the name of each named batch under `batches/<name>/`; a repo's standing
// batch sorts first. `self` names the calling batch's paths, which environment overrides can move
// away from the defaults; every batch of the calling repo carries `self: true`.
export function repos({ home = E.deskHome(), root = stateRoot(), self = null } = {}) {
  const found = new Map();
  const add = (r) => { const k = `${r.slug}\0${r.batch ?? ''}`; if (!found.has(k)) found.set(k, r); };
  if (self) add({ ...self, batch: self.batch ?? null });
  const qdir = join(home, 'repos');
  const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
  for (const slug of new Set([...list(qdir), ...list(root)])) {
    for (const batch of [null, ...new Set([...namedBatches(join(qdir, slug)), ...namedBatches(join(root, slug))])]) {
      const tail = batch ? [E.BATCHES_DIR, batch] : [];
      const r = { slug, batch, state: join(root, slug, ...tail), queue: join(qdir, slug, ...tail, 'queue.json'), ...(self?.slug === slug ? { self: true } : {}) };
      // A batch whose only news is what standing intake or the Sentry watcher handed on has no queue or decision log yet.
      if (existsSync(r.queue) || ['decisions.jsonl', 'intake.json', 'sentry.json'].some((f) => existsSync(join(r.state, f)))) add(r);
    }
  }
  return [...found.values()].sort((a, b) => a.slug.localeCompare(b.slug) || (a.batch ?? '').localeCompare(b.batch ?? ''));
}

// The page's heading for a batch: its repo, and the batch's name for a named one.
export const batchHeading = (r) => `## ${r.slug}${r.batch ? `, batch ${r.batch}` : ''}`;

// The batch of `slug` an answer about `ticket` goes to: the one whose queue holds it, else the standing one.
function batchFor(list, slug, ticket) {
  const inRepo = list.filter((x) => x.slug === slug);
  return inRepo.find((x) => readJson(x.queue, null)?.tickets?.[ticket]) ?? inRepo.find((x) => !x.batch) ?? inRepo[0] ?? null;
}

// The decision log, split (decisions.mjs readDecisions).
export { readDecisions };

// Is this ticket's park a question the person put off, with the same inputs? An unreadable register
// puts nothing off.
const parkPutOff = (register, t) => (t.park?.question
  ? lookup(register, { ticket: t.key, question: t.park.question, inputs: t.park.inputs ?? {} })
  : { status: 'ask' });

// One repo's put-off questions, each once however many parked tickets ask it: {question, at, by, tickets}.
export function putOffQuestions(r, register = readRegister(r.state)) {
  const q = readJson(r.queue, null);
  const out = new Map();
  for (const t of Object.values(q?.tickets ?? {})) {
    if (t.state !== 'parked' || isHeld(t) || planFirst(t) || sessionClaim(t)) continue;
    const l = parkPutOff(register, t);
    if (l.status !== 'put_off') continue;
    // Each ticket has an entry of its own; tickets put off on the same words are listed as one question.
    const k = notNowQuestionKey(l.entry.question);
    // Each one is asked again on its own, so each has its own date and ask-again.
    const o = out.get(k) ?? { question: l.entry.question, at: l.entry.at, by: l.entry.by ?? null, tickets: [], each: [] };
    o.tickets.push(t.key);
    o.each.push({ ticket: t.key, at: l.entry.at, by: l.entry.by ?? null });
    out.set(k, o);
  }
  const pf = planFirstAsk(r, q, register);
  if (pf?.l.status === 'put_off') out.set(pf.l.entry.key, { question: pf.lead, at: pf.l.entry.at, by: pf.l.entry.by ?? null, tickets: [...pf.keys] });
  const byTicket = (a, b) => a.ticket.localeCompare(b.ticket);
  return [...out.values()].map((o) => ({ ...o, tickets: o.tickets.sort(), ...(o.each ? { each: o.each.sort(byTicket) } : {}) }))
    .sort((a, b) => a.tickets[0].localeCompare(b.tickets[0]));
}

// Every put-off of a batch, as the page lists them: its parked tickets' put-off questions and
// plan-first item (putOffQuestions) and needs-you's other put-offs (`items`, needs-you.mjs
// putOffItems, less a ticket row those questions already list), less tickets in `done`, each with `held`,
// the held tickets waiting behind it, most held first, then longest put off.
export function putOffList(r, register = readRegister(r.state), done = new Set(), items = []) {
  const q = readJson(r.queue, null);
  const heldBy = (keys) => new Set(keys.flatMap((k) => [...heldBehindOf(q, k)])).size;
  const asked = putOffQuestions(r, register);
  const listed = new Set(asked.flatMap((p) => p.tickets));
  const parks = asked
    .map((p) => ({ ...p, tickets: p.tickets.filter((k) => !done.has(k)), ...(p.each ? { each: p.each.filter((e) => !done.has(e.ticket)) } : {}) }))
    .filter((p) => p.tickets.length).map((p) => ({ ...p, held: heldBy(p.tickets) }));
  const others = items.filter((i) => !done.has(i.key) && !(i.row && listed.has(i.key))).map((i) => ({ question: i.need, kind: i.kind, at: i.at, by: i.by, tickets: [i.key], held: i.held ?? 0 }));
  return [...parks, ...others].sort((a, b) => (b.held - a.held) || String(a.at ?? '').localeCompare(String(b.at ?? '')) || a.tickets[0].localeCompare(b.tickets[0]));
}
// How many put-offs a batch's section lists, most held first; the rest are counted on one line.
export const PUT_OFF_SHOWN = 10;
// How long ago `at` was at `now` (a Date), in whole days.
export const agoText = (at, now) => {
  const d = daysSince(at, now.getTime());
  return !Number.isFinite(d) ? 'when is not recorded' : d < 1 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`;
};
const heldText = (n) => (n === 1 ? '1 ticket held behind it' : `${n} tickets held behind it`);

// A key `key in (...)` can take (E.JIRA_KEY): anything else a queue holds (a work id, an issue slug) is not asked about.
export const { JIRA_KEY } = E;

// Where to run a repo's own desk-jira, so its search uses that repo's config and credentials:
// {cwd, env}, or {why} when its Jira status cannot be checked. The calling repo runs it as this process
// would; any other repo from its §2 checkout, with the overrides that would pin this repo's Jira removed.
export function jiraTarget(r, root = E.deskConfigRoot()) {
  const self = !!r.self;
  const config = self ? E.configPathOrNull() : join(root, 'repos', r.slug, 'config.md');
  if (!config || !existsSync(config)) return { why: 'it has no desk config' };
  const val = (id) => (self ? E.configValue(id) : E.repoConfigValue(r.slug, id, root));
  const tracker = String(val('tracker') ?? '').trim().split(/\s+/)[0].toLowerCase();
  if (tracker !== 'jira') return { why: `its §4 Tracker is ${tracker || 'unset'}` };
  if (self) return { cwd: process.cwd(), env: process.env };
  const cwd = E.repoDirs(r.slug, root).root;
  if (!cwd || !existsSync(cwd)) return { why: `its checkout (config §2 Primary repo root) is ${cwd ? `not at ${cwd}` : 'unset'}` };
  return { cwd, env: { ...E.otherRepoEnv(), DESK_SLUG: r.slug } };
}

// One repo's parked tickets that Jira has moved to a Done status: {done: [keys]}, {unchecked: why}, or
// null when it has no park to check. One `key in (...)` search per KEY_CHUNK keys (keySearch), never one per ticket;
// any search failing leaves the whole repo unchecked. Reads the queue, never writes it.
export function doneParks(r, { target = jiraTarget, search = jiraSearch } = {}) {
  const q = readJson(r.queue, null);
  const keys = Object.values(q?.tickets ?? {}).filter((t) => t.state === 'parked' && !isHeld(t)).map((t) => t.key);
  if (!keys.length) return null;
  const where = target(r);
  if (where.why) return { unchecked: where.why };
  const res = keySearch(keys.filter((k) => JIRA_KEY.test(k)).sort(), (jql, max) => search(where, jql, max));
  if (!res.ok) return { unchecked: res.why };
  return { done: [...res.issues.values()].filter((issue) => issue.fields?.status?.statusCategory?.key === 'done').map((issue) => issue.key).sort() };
}

// The page's line for a repo's Done check, or null when there is nothing to say.
export function jiraLine(slug, j) {
  if (j?.unchecked) return `Jira status was not checked for ${slug} (${j.unchecked}), so its parks are listed as usual.`;
  const n = j?.done?.length ?? 0;
  if (!n) return null;
  return n === 1
    ? `1 parked ticket is Done in Jira; its orchestrator can drop it: ${j.done[0]}`
    : `${n} parked tickets are Done in Jira; their orchestrators can drop them: ${j.done.join(', ')}`;
}

// The key the one plan-first question of a batch is answered under: it names no single ticket.
const PLAN_FIRST_KEY = 'plan-first';
// One repo's plan-first tickets waiting unclaimed past their wait, as needs-you's one item: their keys,
// its lead words, and whether the person put it off there (planFirstPutOff). Null with none. One assigned to
// someone else is theirs to plan (theirTicket), so it is left out.
function planFirstAsk(r, q, register) {
  const keys = Object.values(q?.tickets ?? {}).filter((t) => planFirstDue(t, planFirstWaitMs(r.slug)) && !theirTicket({ slug: r.slug, stateDir: r.state }, t)).map((t) => t.key);
  return keys.length ? { keys, lead: planFirstWaits(keys), l: lookup(register, planFirstPutOff(keys)) } : null;
}
// One repo's parked tickets a live interactive session has claimed, in any lane: [{ ticket, session }].
export function sessionWork(r) {
  const q = readJson(r.queue, null);
  return Object.values(q?.tickets ?? {}).filter((t) => sessionClaim(t)).map((t) => ({ ticket: t.key, session: t.park.claim.session }))
    .sort((a, b) => a.ticket.localeCompare(b.ticket));
}

// One repo's open questions: each parked ticket's question (a hold is not one, nor a question the
// person put off with the same inputs, nor a park waiting on a recorded clears-when, which a pass
// settles unless only a session may take the ticket or only the person's step makes it hold, or it has
// aged past §3b's limit, batch-state.mjs agedPark) and each triaged or held ticket's unanswered triage unknowns. Questions
// already answered from a digest are left out. A put-off question whose inputs changed says what changed.
// `r.triage(key)`, where given, reads a ticket's triage record in place of its file, and `q` is the queue
// as already read, so a listing that has read either reads it once.
// A batch base that has not synced (pass/batch-base.mjs), as one line: a fix try holding it, or, once
// none is left, the person's base-sync item in /desk-needs-you. -> string, or null
export function baseSyncLine(r, q = readJson(r.queue, null)) {
  const when = (at) => (at ? String(at).slice(0, 16).replace('T', ' ') : null);
  const s = q?.base_sync_stuck;
  if (s?.base) return `${s.base} has not synced with ${s.source ?? 'the default branch'}${s.since ? ` since ${when(s.since)}` : ''}, and it is yours: ${s.why} (its base-sync item in /desk-needs-you)`;
  const f = q?.base_sync_failing;
  return f?.base ? `${baseFailingText(f, when(f.since), baseCredit(q))} ${f.why ?? ''}`.trim() : null;
}

export function openQuestions(r, answered = {}, register = readRegister(r.state), q = readJson(r.queue, null)) {
  const out = [];
  // What the decider handed on: a park says why beside its question, anything else is its own line.
  // A browser sign-in is the machine's: once a slot finds its login passing it is gone, even from a
  // slot that has run no pass since. A stall names its login's session file.
  const signins = browserSignins();
  const signinOpen = (text) => !SIGNIN_STALL.test(text) || signins.some((s) => !s.file || text.includes(s.file));
  const handed = Object.values(readHanded(r.state));
  for (const h of handed.filter((x) => x.kind !== 'parked' && signinOpen(String(x.text)))) {
    const key = questionKey(r.slug, h.ticket, `${h.text}\0${h.at}`);
    if (!answered[key]) out.push({ ticket: h.ticket, kind: ['batch', 'archive'].includes(h.kind) ? h.kind : 'handed on', text: `${h.text} (${h.why})`, key });
  }
  // What standing intake did not admit: fixed in the tracker, it is tried again once forgotten.
  for (const h of handedByIntake(r.state)) {
    out.push({ ticket: h.ticket, kind: 'intake', text: `not admitted by intake: ${h.text}`, key: questionKey(r.slug, h.ticket, `${h.text}\0${h.at}`), state: r.state });
  }
  // What the Sentry watcher started no investigator for, and what an investigator found that the person
  // should see: listed until cleared.
  for (const h of handedBySentry(r.state)) {
    out.push({ ticket: h.ticket, kind: 'sentry', text: `${h.lead}: ${h.text}`, key: questionKey(r.slug, h.ticket, `${h.text}\0${h.at}`), state: r.state, id: h.id });
  }
  // Plan-first work a session works, or that has not waited unclaimed past its wait, asks nothing; what
  // is past it is one question, as needs-you lists it, unless the person put that item off there.
  const pf = planFirstAsk(r, q, register);
  if (pf && pf.l.status !== 'put_off') {
    const text = `${pf.lead}: ${pf.keys.join(', ')}. Start /desk-ticket ${pf.keys[0]} in the batch's session, which claims it${pf.l.status === 'changed' ? ` (${pf.l.line})` : ''}`;
    const key = questionKey(r.slug, PLAN_FIRST_KEY, text);
    if (!answered[key]) out.push({ ticket: pf.keys[0], kind: 'plan-first', text, key });
  }
  const maxMs = clearsWhenMaxMs(r.slug);
  for (const t of Object.values(q?.tickets ?? {})) {
    if (t.state === 'parked' && !isHeld(t)) {
      if (leftToPass(t, maxMs)) continue;
      // A park a live session claimed is that session's to settle, in any lane.
      if (planFirst(t) || sessionClaim(t)) continue;
      // A browser read or design snapshot waits for the next interactive session (needs-you queued), unpushed.
      if (browserRead(t.park?.question)) continue;
      // So is one a batch session claimed to answer (needs-you.mjs claim), until it parks again.
      if (parkClaim({ slug: r.slug, stateDir: r.state }, t, register)) continue;
      const l = parkPutOff(register, t);
      if (l.status === 'put_off') continue;
      const text = `${String(t.park?.question ?? 'parked, with no question recorded')}${l.status === 'changed' ? ` (${l.line})` : ''}`;
      // Keyed to this park, so the same question parked again after a requeue is a new one.
      const key = questionKey(r.slug, t.key, `${text}\0${t.park?.since ?? ''}`);
      const why = handed.find((x) => x.kind === 'parked' && x.ticket === t.key && x.text === String(t.park?.question ?? ''))?.why;
      // An aged park's marker is said, never keyed: its hours move every pass.
      const shown = settlesByScript(t) ? `${text} (${ageingText(t)})` : text;
      if (!answered[key]) out.push({ ticket: t.key, kind: 'parked', text: why ? `${shown} (handed on: ${why})` : shown, key });
    } else if ((t.state === 'triaged' || isHeld(t)) && (t.open_questions ?? 0) > 0) {
      const unknowns = openUnknowns((r.triage ? r.triage(t.key) : readJson(join(r.state, 'triage', `${t.key}.json`), {}))?.unknowns, t);
      const text = unknowns.length ? unknowns.join(' · ') : `${t.open_questions} triage question(s) open`;
      const key = questionKey(r.slug, t.key, text);
      if (!answered[key]) out.push({ ticket: t.key, kind: 'triage', text, key });
    }
  }
  return out.sort((a, b) => a.ticket.localeCompare(b.ticket));
}

// One repo's parks waiting on a clears-when a pass settles (settlesByScript) that were parked before
// `before`, the check-in slot ahead of this one, and still hold tickets behind them: [{ticket, since,
// on, behind}], the most held first. Nothing asks the person for them, so a wait that has outlasted a
// whole check-in with work stalled behind it is named rather than left unseen.
export function waitingBehind(r, before) {
  const q = readJson(r.queue, null);
  const cut = before?.getTime?.();
  if (cut == null) return [];
  return Object.values(q?.tickets ?? {})
    .filter((t) => settlesByScript(t) && Date.parse(t.park?.since) < cut)
    .map((t) => ({ ticket: t.key, since: t.park.since, on: describeCond(t.park.clears_when), behind: heldBehindOf(q, t.key).size }))
    .filter((w) => w.behind > 0)
    .sort((a, b) => b.behind - a.behind || a.ticket.localeCompare(b.ticket));
}

// The check-in slot before `slot` ({id, at}, latestSlot's), or null where `times` has none.
export const previousSlot = (times, slot) => (slot ? latestSlot(times, new Date(slot.at.getTime() - 1)) : null);

// One repo's Merging PRs with no change for desk-q's STALL_MS, as desk-q words them.
const stalledPrs = (r, now) => stalledOf({ slug: r.slug, stateDir: r.state, queuePath: r.queue, q: readJson(r.queue, null), now: now.getTime() });
// One repo's PRs a change pushed after they opened put under §4 Merge holds, as desk-q words them, less
// those whose step is another person's: needs-you names them.
const newHolds = (r) => {
  const q = readJson(r.queue, null);
  return newHoldPrs(q).flatMap((h) => {
    const t = q.tickets[h.ticket], hold = holdNote(t) ?? 'merge hold: §4 Merge holds';
    const wait = heldWait(r.slug, { hold, t, rec: triageOf({ stateDir: r.state }, h.ticket) });
    return wait?.theirs ? [] : [{ ...h, ...(wait?.ask ? { first: wait.ask } : {}) }];
  });
};

// The Levers page the digest's Levers section links.
export const leversPageUrl = (dir = leversDir()) => `file://${join(dir, 'index.html')}`;

// How late a lever event may land in its log after the time it carries: an evaluation stamps its
// transitions when it starts, so one a digest built meanwhile has not seen is listed by the next.
export const LEVER_GRACE_MS = 3_600_000;

// The lever changes since the last digest, every repo's, oldest first: one per adopt, revert, settle,
// trip or override in a repo's lever log (lever-changes.mjs changeLine), each adopt or revert with its
// decision's id and override, `open` while it can still be overridden. `seen` is the ids the last digest
// read inside the grace: an event carrying an earlier time than `since` is listed when it is not among
// them. An adopt or revert whose decision was never written is recorded in the repo's standing log here.
// A repo whose lever log cannot be read gives none. -> { changes: [{slug, line, open}], seen: [id] }
export function leverChanges({ list, since = null, now = new Date(), seen = null, cmd = 'digest.mjs' }) {
  const to = now.getTime();
  // A digest before the ids were kept has none, so its own watermark holds.
  const from = since == null ? null : Date.parse(since) - (Array.isArray(seen) ? LEVER_GRACE_MS : 0);
  const listed = new Set(seen ?? []);
  const out = [];
  const recent = [];
  for (const slug of [...new Set(list.map((r) => r.slug))]) {
    let evs = [];
    try { evs = readLeverLog(slug).events; } catch { continue; }
    const taken = [];
    const overridden = new Set();
    for (const r of list.filter((x) => x.slug === slug)) {
      const d = readDecisions(r.state);
      taken.push(...d.taken.filter((x) => x.lever));
      for (const o of d.overrides) overridden.add(o.override_of);
    }
    // The repo's own decision log, where its producers write: a repo with only named batches has no
    // standing entry in the list until that log exists.
    const standingState = list.find((x) => x.slug === slug && !x.batch)?.state ?? join(stateRoot(), slug);
    for (const e of evs) {
      const t = Date.parse(e.at);
      if (!(t <= to) || (from != null && t <= from)) continue;
      if (t > to - LEVER_GRACE_MS) recent.push(e.id);
      if (listed.has(e.id)) continue;
      let decision = taken.find((d) => d.lever_event === e.id) ?? null;
      // Its producer may write the decision between the reads above and this one, which then appends
      // nothing: the decision is read back from the log either way.
      if (!decision && isDecided(e)) {
        decision = recordLeverDecision([e], { slug, state: standingState })[0]
          ?? readDecisions(standingState).taken.find((d) => d.lever_event === e.id) ?? null;
      }
      const open = !!decision && !overridden.has(decision.id);
      const line = changeLine({ ...e, repo: e.repo ?? slug }, { decision: decision && { ...decision, slug }, overridden: !open, cmd });
      if (line) out.push({ at: e.at, slug, line, open });
    }
  }
  const changes = out.sort((a, b) => a.at.localeCompare(b.at)).map(({ at, ...c }) => c);
  return { changes, seen: recent };
}

// Each repo whose Phase 0 levers row has pinned levers by hand with no `auto` for LEVERS_IDLE_MS, said
// once per row value. `seen` is the last digest's record by slug, { row, since, said }: `since` is when the
// row last changed, from its config backups (desk-changes.mjs configEntries), else when a digest first
// read it so. A repo whose row cannot be read, or that is not pinned with no auto, is dropped from it.
//   -> { lines: [{ slug: null, line, open: false }], seen }
export const LEVERS_IDLE_MS = 7 * 86_400_000;
const LEVERS_ROW = '§3b Phase 0 levers';
export function idleLevers({ list, seen = {}, now = new Date(), configRoot = E.deskConfigRoot(), changes = configEntries }) {
  const lines = [];
  const out = {};
  const configs = new Map(E.configuredRepos(configRoot).map((c) => [c.slug, c]));
  const names = E.shownNames([...configs.keys()]);
  const nameOf = new Map([...configs.keys()].map((s, i) => [s, names[i]]));
  for (const slug of [...new Set(list.map((r) => r.slug))]) {
    const c = configs.get(slug);
    if (!c) continue;
    let row;
    try { row = E.leverRow(E.repoConfigValues(slug, 'levers', configRoot)); } catch { continue; }
    if (row.auto || !row.on.length) continue;
    const key = row.on.join(' ');
    const was = seen[slug]?.row === key ? seen[slug] : null;
    const changed = changes({ path: c.config }).filter((e) => e.row === LEVERS_ROW).map((e) => e.at).sort().at(-1);
    const since = was?.since ?? changed ?? now.toISOString();
    const due = !was?.said && now.getTime() - Date.parse(since) >= LEVERS_IDLE_MS;
    out[slug] = { row: key, since, said: !!was?.said || due };
    if (due) {
      lines.push({ slug: null, open: false, line: `${nameOf.get(slug) ?? slug} has had ${andList(row.on)} on by hand with no lever trial since ${since.slice(0, 10)}: trials start once its Phase 0 levers row (config §3b) names auto, at ${rowLine(c.config)}` });
    }
  }
  return { lines, seen: out };
}

// Brings the Levers page the digest links up to date (levers-refresh.mjs), keeping the last good page
// when a build fails. -> null, or why it could not be: this refresh's failure, else one a recent
// refresh recorded (a refresh skips a failed build while its inputs are unchanged), else no page.
const buildLeversPage = () => {
  try {
    const r = refreshLevers();
    if (r.ran && !r.ok) return r.where;
    const p = leversPageState();
    return p.failed?.where ?? (p.page ? null : 'no Levers page has been built yet');
  } catch (e) { return e.message; }
};

// The page: every repo with something to answer or something taken, questions first.
// The weekly maintenance window's notes are the computer's, not a repo's, so they head the page, and so
// do the lever changes, which end on the Levers page's link.
// Paid test calls are this computer's ledger too (desk-spend.mjs): one line per repo with ledger rows
// this month, shown on every page that has them and never counted as something to answer.
const spendSection = (spend) => (spend.length ? ['## Spend on paid test calls', '', ...spend.map((l) => `- ${l}`), ''] : []);
// What only the person can do (ask-groups.mjs): every repo's, so it comes before them, one line per numbered
// group, most valuable first. `asks` is { groups }, { why } where the list could not be built, or null.
const asksSection = (asks, bin) => {
  if (asks?.why) return ['## Only you can do', '', `The list of what only you can do could not be built: ${asks.why}`, ''];
  if (!asks?.groups?.length) return [];
  return ['## Only you can do', '', `Most valuable first. A group keeps its number from one check-in to the next. Answer one for every ticket in it: \`node ${join(bin, 'ask-groups.mjs')} answer <number> <action> "<text>"\``, '',
    ...asks.groups.flatMap((g) => { const [head, ...more] = askLines(g); return [`- [ ] **${g.n}.** ${head}`, ...more.map((l) => `  - ${l}`)]; }), ''];
};
export function renderPage({ slot, since, groups, bin = E.binDir(), maintenance = [], spend = [], levers = [], leversPage = leversPageUrl(), asks = null, now = new Date() }) {
  const nq = groups.reduce((n, g) => n + g.questions.length, 0);
  const nd = groups.reduce((n, g) => n + g.decisions.length, 0);
  const nc = groups.reduce((n, g) => n + (g.checks?.length ?? 0), 0);
  const np = groups.reduce((n, g) => n + (g.putOff?.length ?? 0), 0);
  const nm = maintenance.length;
  const ns = groups.reduce((n, g) => n + (g.stalled?.length ?? 0), 0);
  const nh = groups.reduce((n, g) => n + (g.held?.length ?? 0), 0);
  const nw = groups.reduce((n, g) => n + (g.warnings?.length ?? 0), 0);
  const nwait = groups.reduce((n, g) => n + (g.waiting?.length ?? 0), 0);
  const nmv = groups.reduce((n, g) => n + (g.moves?.length ?? 0), 0);
  const npr = groups.filter((g) => g.promotion?.key).length;
  const nj = groups.filter((g) => jiraLine(g.slug, g.jira)).length;
  const ndone = groups.reduce((n, g) => n + (g.jira?.done?.length ?? 0), 0);
  const cmd = join(bin, 'digest.mjs');
  const lines = [`# Check-in ${slot.replace('T', ' ')}`, ''];
  // A repo the promotion window skipped says why, last, whatever else the page holds.
  const skipped = groups.filter((g) => g.promotion?.why).map((g) => `No promotion question for ${g.slug}: ${g.promotion.why}.`);
  const footer = () => (skipped.length ? [...lines, '## Promotion', '', ...skipped, ''] : lines).join('\n');
  const nl = levers.length;
  const nlc = levers.filter((l) => l.slug).length;
  const nses = groups.reduce((n, g) => n + (g.sessions?.length ?? 0), 0);
  const nf = groups.reduce((n, g) => n + (g.follows?.length ?? 0), 0);
  const nb = groups.filter((g) => g.base).length;
  const nst = groups.filter((g) => g.stops).length;
  const ntk = groups.reduce((n, g) => n + (g.takenForYou?.length ?? 0), 0);
  const na = asks?.groups?.length ?? 0;
  if (!na && !asks?.why && !nq && !nd && !nc && !np && !nm && !npr && !nj && !ns && !nh && !nw && !nl && !nses && !nwait && !nmv && !nf && !nb && !nst && !ntk) {
    lines.push(`Nothing to answer, and no decisions taken${since ? ` since ${since}` : ''}.`, '', ...spendSection(spend));
    return footer();
  }
  lines.push(`${nq} question(s) to answer${npr ? `, ${npr} promotion question(s)` : ''}${nf ? `, ${nf} check(s) after merge` : ''}, ${nd} decision(s) taken${nc ? `, ${nc} question(s) settled by checking` : ''}${since ? ` since ${since}` : ''}${nlc ? `; ${nlc} lever change(s)` : ''}${np ? `; ${np} put off` : ''}${nm ? `; ${nm} maintenance note(s)` : ''}${ndone ? `; ${ndone} parked ticket(s) already Done in Jira` : ''}${ns ? `; ${ns} merging PR(s) with no change for ${STALL_FOR} or more` : ''}${nh ? `; ${nh} PR(s) that now need your merge` : ''}${nw ? `; ${nw} warning(s)` : ''}${nwait ? `; ${nwait} wait(s) past the last check-in with tickets held behind` : ''}${nmv ? `; ${nmv} placed ticket(s) moved` : ''}${nses ? `; ${nses} being worked in a session` : ''}${nb ? `; ${nb} batch base(s) not syncing` : ''}${nst ? `; the weekly stop review for ${nst} batch(es)` : ''}${ntk ? `; ${ntk} action(s) taken for you` : ''}${na ? `; ${na} action(s) only you can do` : ''}.`, '');
  lines.push(...asksSection(asks, bin));
  if (nm) {
    lines.push('## Maintenance', '');
    for (const m of maintenance) lines.push(`- ${m.at.slice(0, 16).replace('T', ' ')}: ${m.text}`);
    lines.push('');
  }
  lines.push(...spendSection(spend));
  if (nl) {
    lines.push('## Levers', '');
    for (const l of levers) lines.push(`- ${l.open ? '[ ] ' : ''}${l.line}`);
    lines.push('', `open: ${leversPage}`, '');
  }
  for (const g of groups.filter((x) => x.questions.length || x.follows?.length || x.sessions?.length || x.decisions.length || x.checks?.length || x.putOff?.length || x.promotion?.key || jiraLine(x.slug, x.jira) || x.stalled?.length || x.held?.length || x.waiting?.length || x.warnings?.length || x.moves?.length || x.base || x.stops || x.settles || x.takenForYou?.length)) {
    lines.push(batchHeading(g), '');
    const jl = jiraLine(g.slug, g.jira);
    if (jl) lines.push(jl, '');
    if (g.base) lines.push('### Base not syncing', '', `- ${g.base}`, '');
    if (g.warnings?.length) {
      lines.push('### Warnings', '');
      for (const w of g.warnings) lines.push(`- ${w.at.slice(0, 16).replace('T', ' ')}: ${w.text}`);
      lines.push('');
    }
    const p = g.promotion;
    if (p?.key) {
      lines.push('### Promotion', '');
      lines.push(`- [ ] Promote \`${p.range}\` (${p.count} change(s) merged since the last promotion) to production? Staging check: ${p.page}`);
      lines.push(`  go: \`node ${cmd} promote ${g.slug} ${p.range} go\``, '');
    }
    if (g.questions.length) {
      lines.push('### Questions', '');
      for (const q of g.questions) {
        lines.push(`- [ ] \`${q.ticket}\` (${q.kind}): ${q.text}`);
        // The batch's own items have no ticket to answer: they go once a pass no longer lists them.
        lines.push(q.kind === 'batch' ? '  no answer to record: it clears once a pass no longer lists it'
          : q.kind === 'plan-first' ? '  no answer to record: it clears once a session claims them'
          : q.kind === 'archive' ? '  no answer to record: it clears once the PR is merged or closed'
          : q.kind === 'intake' ? `  fix the ticket, or run it in a desk-ticket session; to let intake try it again: \`DESK_AUTOPILOT_STATE=${q.state} node ${join(bin, 'intake.mjs')} forget ${q.ticket}\``
          : q.kind === 'sentry' ? `  look at it in Sentry, or raise a ticket for it; to take it off this list: \`DESK_AUTOPILOT_STATE=${q.state} node ${join(bin, 'sentry-watch.mjs')} clear ${q.id}\``
            : `  answer: \`node ${cmd} answer ${g.slug} ${q.ticket} "<answer>"\``);
      }
      lines.push('');
    }
    if (g.sessions?.length) {
      lines.push('### Being worked in a session', '');
      for (const s of g.sessions) lines.push(`- \`${s.ticket}\`: being worked in session ${s.session}`);
      lines.push('');
    }
    // A reconcile settle (pass/reconcile.mjs) and a recorded answer the pass applied (recorded-answers.mjs)
    // are listed apart, with the rule that fired.
    const forYou = (d) => d.source === 'reconcile' || d.source === 'recorded-answer';
    for (const [heading, listed] of [['Decisions taken', g.decisions.filter((d) => !forYou(d))], ['Taken for you', g.decisions.filter(forYou)]]) {
      if (!listed.length) continue;
      lines.push(`### ${heading}`, '');
      for (const d of listed) {
        lines.push(`- [ ] \`${d.ticket}\` ${d.rule ? `rule \`${d.rule}\`, ` : ''}${d.category}: ${d.question} Chose **${d.chose}** (options: ${d.options.join(' · ')})${d.pr ? ` [PR](${d.pr})` : ''} · id \`${d.id}\``);
        lines.push(`  override: \`node ${cmd} override ${g.slug} ${d.id} "<choice>"\``);
      }
      lines.push('');
    }
    // What a class's config §3 standing-<class> row at yes let desk do (standing.mjs taken.jsonl).
    if (g.takenForYou?.length) {
      lines.push('### Taken for you', '');
      for (const k of g.takenForYou) lines.push(`- ${k.ticket ? `\`${k.ticket}\` ` : ''}${k.class}: ${k.what} · ${k.at}`);
      lines.push('');
    }
    if (g.checks?.length) {
      lines.push('### Checked instead of asking', '');
      for (const c of g.checks) lines.push(`- \`${c.ticket}\`: ${c.question} Checked ${c.checked}: ${c.showed}${c.pr ? ` [PR](${c.pr})` : ''}`);
      lines.push('');
    }
    if (g.stalled?.length) {
      lines.push(`### Merging, no change for ${STALL_FOR} or more`, '');
      for (const s of g.stalled) lines.push(`- \`${s.ticket}\` ${s.url ? `[#${s.pr}](${s.url})` : `#${s.pr}`}: ${s.check} · no change for ${s.for}`);
      lines.push('');
    }
    if (g.held?.length) {
      lines.push('### Now needs your merge', '');
      for (const h of g.held) lines.push(`- \`${h.ticket}\` ${h.url ? `[#${h.pr}](${h.url})` : `#${h.pr}`}: ${h.text}, changed after it opened under §4 Merge holds${h.first ? `. It waits first on ${h.first}` : ''}`);
      lines.push('');
    }
    // Follow steps after everything that needs the person (questions, decisions, merges): each is a check
    // after a merge, so it is listed apart; one a session has claimed (needs-you.mjs claim) says which
    // session is checking it.
    if (g.follows?.length) {
      lines.push('### Checks after merge', '');
      for (const f of g.follows) {
        lines.push(`- [ ] \`${f.ticket}\`: ${f.claim ? `checking (${f.claim}) · ` : ''}${f.text}`);
        lines.push(`  once it has run, say done on \`${f.key}\` in /desk-needs-you`);
      }
      lines.push('');
    }
    if (g.moves?.length) {
      lines.push('### Placed tickets moved', '');
      for (const m of g.moves) lines.push(`- ${m.at.slice(0, 16).replace('T', ' ')}: \`${m.key}\` moved ${m.text} (§3b Queue order: placed tickets is move-and-say)`);
      lines.push('');
    }
    if (g.waiting?.length) {
      lines.push('### Waiting since before the last check-in, with tickets held behind', '');
      for (const w of g.waiting) lines.push(`- \`${w.ticket}\`: waiting on ${w.on} since ${String(w.since).slice(0, 16).replace('T', ' ')} · ${w.behind} ticket(s) held behind it`);
      lines.push('');
    }
    // Every put-off, most held first (putOffList), each with its age and held count; past PUT_OFF_SHOWN,
    // one line counts the rest. A needs-you item (`kind`) has no ask-again: it is back once its inputs change.
    if (g.putOff?.length) {
      lines.push('### Put off', '');
      const on = (x) => `${x.at ? `on ${String(x.at).slice(0, 10)}` : ''}${x.by ? ` by ${x.by}` : ''}${x.at ? `, ${agoText(x.at, now)}` : ''}`.trim();
      for (const p of g.putOff.slice(0, PUT_OFF_SHOWN)) {
        const each = p.each?.length > 1 ? p.each : null;
        lines.push(`- ${p.tickets.map((k) => `\`${k}\``).join(', ')}${p.kind ? ` (${p.kind})` : ''}: ${p.question}${each ? '' : ` Put off ${on(p) || 'with no date recorded'};`} ${heldText(p.held ?? 0)}; asked again when its inputs change.`);
        if (p.kind) continue;
        if (!each) lines.push(`  ask it now: \`node ${cmd} ask-again ${g.slug} ${p.tickets[0]}\``);
        else for (const e of each) lines.push(`  \`${e.ticket}\`, put off ${on(e)}; ask it now: \`node ${cmd} ask-again ${g.slug} ${e.ticket}\``);
      }
      const more = g.putOff.length - PUT_OFF_SHOWN;
      if (more > 0) lines.push(`- +${more} more, each holding no more tickets than those above: desk-q lists every one under Put off`);
      lines.push('');
    }
    // The first page of each week: why worker sessions stopped, this week against the week before.
    if (g.stops) lines.push('### Why work stopped: this week against the week before', '', ...reviewLines(g.stops), '');
    // And, on the repo's standing batch, what code and the decider settled.
    if (g.settles) lines.push('### Settles: this week against the week before', '', ...g.settles, '');
  }
  return footer();
}

// Builds the digest for the latest slot if no digest has covered it yet, under a machine-wide lock
// never waited on: a live holder is building the same slot. Returns {status, push, ...}: `sent` with
// the page and counts, `not_due` (the latest slot already has one) or `busy`. `push` is {key, text},
// or null when nothing is new since the last digest: a question the last page did not list, or a
// decision taken since. The repo that built the latest digest keeps getting its push until the next
// slot, so a notification that failed goes out on a later pass; consumers send each key once.
// A repo's promotion for the day's last slot: {why} (no Promotion ref, or unreadable), {empty: true}
// (nothing merged since it) or {range, prs, page}. Tests pass their own.
const readPromotion = (r) => promotionFor(promotionInputs(r.slug));
// Whether a repo has config §4 "Promotion: standing item" on.
const readStanding = (r) => { try { return standingOn(E.repoConfigValue(r.slug, STANDING_ROW)); } catch { return false; } };
// Each ticket whose worker's follow_on= field no step could be read from, as a warning dated when the pass read it.
// Archived tickets too: one whose PR merged before the check-in has left the live queue.
const followOnWarnings = (r) => Object.values(everyTicket(attachArchive(readJson(r.queue, null) ?? { tickets: {} }, r.queue)))
  .filter((t) => t?.follow_on_unreadable?.at)
  .map((t) => ({ at: t.follow_on_unreadable.at, text: `${t.key}: ${unreadableFollowOn(t.follow_on_unreadable.raw)}` }));

// The batch's follow steps listed in needs-you (followChecks): {key, ticket, text, claim}, `text` from
// its first check on, `claim` the session (or person) checking it or null. One another person takes
// (forInfo) is left out, as is a batch that cannot be read.
export function followsOf(r, register = readRegister(r.state), checks = followChecks) {
  let fs;
  try { fs = checks({ slug: r.slug, stateDir: r.state, q: readJson(r.queue, null) }, register); } catch { return []; }
  return fs.filter(({ item }) => !forInfo(item)).map(({ t, item }) => ({ key: t.key, ticket: item.ticket, text: followCheckText(item).replace(/ Then say done\.$/, ''), claim: item.claim?.session ?? item.claim?.person ?? null }));
}

// `putOffs` reads needs-you's put-off items of every batch, by resolved state folder (putOffItemsByState).
export async function checkin({ times, now = new Date(), dir = digestDir(), list = repos(), bin = E.binDir(), self = null, pid = process.pid, promote = readPromotion, standingFor = readStanding, checkJira = doneParks, putOffs = putOffItemsByState, asksOf = askList } = {}) {
  const slot = latestSlot(times, now);
  if (!slot) return { status: 'not_due', push: null };
  mkdirSync(dir, { recursive: true });
  const lock = await takeBorrowLock({ dir, name: 'digest.lock.d', waitMs: 0, pid });
  if (!lock.ok) return { status: 'busy', why: lock.why, push: null };
  try {
    // Read under the lock: a pass that took it a moment earlier may have just sent this slot.
    const last = readJson(lastFile(dir), null);
    if (last?.slot && last.slot >= slot.id) {
      const carried = last.slot === slot.id && self && last.by === self ? last.push ?? null : null;
      return { status: 'not_due', slot: slot.id, push: carried };
    }
    const answered = readJson(answeredFile(dir), {});
    const since = last?.through ?? null;
    const inWindow = (d) => (!since || d.at > since) && d.at <= now.toISOString();
    const name = slot.id.replace(':', '');
    const prev = previousSlot(times, slot);
    // The first page of each week (Monday's first slot, or the first a pass saw after it) carries each
    // batch's stop review: its seven days to this slot against the seven before. A repo's standing batch
    // also counts its archived batches' stops, so a batch archived in the fortnight is not lost.
    const stopWeek = weekOf(slot.id);
    const stopStates = (r) => (r.batch ? [r.state] : [r.state, ...archivedBatches({ queueRoot: dirname(r.queue), stateRoot: r.state }).map((b) => b.state)]);
    const stopsOf = (r) => (last?.stop_week === stopWeek ? null : compareStops(stopStates(r).flatMap(readStopRows), { now: slot.at.getTime() }));
    // The same page carries each repo's settle counts (decider.mjs settleCounts), on its standing batch,
    // from every batch of the repo the page lists and the standing batch's archived ones.
    const settlesOf = (r) => {
      if (r.batch || last?.stop_week === stopWeek) return null;
      const states = [...new Set([...stopStates(r), ...list.filter((x) => x.slug === r.slug && x.batch).map((x) => x.state)])];
      const log = states.flatMap(readDeciderLog);
      const decisions = states.flatMap((s) => readDecisions(s).taken);
      const end = slot.at.getTime();
      const start = windowStart(end);
      const lines = settleLines({ now: settleCounts(log, decisions, start, end), before: settleCounts(log, decisions, windowStart(end, undefined, 2), start) });
      return lines.length ? lines : null;
    };
    // Going to production is asked once a day, in the last slot; nothing merged asks nothing.
    // Promotion is the repo's, so only its standing batch asks it. A repo with the standing item on has
    // that item in needs-you instead, so the window asks nothing.
    const promotionOf = (r) => {
      if (r.batch || !promotionSlot(times, slot.id) || standingFor(r)) return null;
      let p;
      try { p = promote(r); } catch (e) { p = { why: `the promotion range could not be read: ${e.message}` }; }
      if (!p || p.empty) return null;
      if (p.why) return { why: p.why };
      recordOffered(r.state, p.range);
      return promotionQuestion({ slug: r.slug, p, dir, name });
    };
    // Read once for the page, only once a batch asks; one that cannot be read lists none.
    let offs = null;
    const offsOf = (r) => {
      if (!offs) { try { offs = putOffs(now.getTime()); } catch { offs = new Map(); } }
      return offs.get(resolve(r.state)) ?? [];
    };
    const groups = list.map((r) => {
      const { taken, checks, overrides } = readDecisions(r.state);
      const overridden = new Set(overrides.map((o) => o.override_of));
      const register = readRegister(r.state);
      // A park Jira already has as Done asks nothing: the page names it once, for its orchestrator.
      let jira;
      try { jira = checkJira(r); } catch (e) { jira = { unchecked: e.message }; }
      const done = new Set(jira?.done ?? []);
      // A park or triage question that is another person's step is not asked here: needs-you names its owner.
      const held = readJson(r.queue, null)?.tickets ?? {};
      const theirs = (q) => ['parked', 'triage'].includes(q.kind) && !!held[q.ticket] && theirTicket({ slug: r.slug, stateDir: r.state }, held[q.ticket]);
      return {
        slug: r.slug,
        batch: r.batch ?? null,
        questions: openQuestions(r, answered, register).filter((q) => !(q.kind === 'parked' && done.has(q.ticket)) && !theirs(q)),
        follows: followsOf(r, register),
        sessions: sessionWork(r).filter((s) => !done.has(s.ticket)),
        // A lever's adopt or revert is listed with its evidence under Levers instead.
        decisions: taken.filter((d) => inWindow(d) && !overridden.has(d.id) && !d.lever),
        checks: checks.filter(inWindow),
        takenForYou: readTaken(r.state).filter(inWindow),
        putOff: putOffList(r, register, done, offsOf(r)),
        promotion: promotionOf(r),
        jira,
        stalled: stalledPrs(r, now),
        base: baseSyncLine(r),
        held: newHolds(r),
        waiting: waitingBehind(r, prev?.at).filter((w) => !done.has(w.ticket)),
        warnings: [...readWarnings(r.state), ...followOnWarnings(r)].filter(inWindow),
        moves: readQueueMoves(r.state).filter(inWindow),
        stops: stopsOf(r),
        settles: settlesOf(r),
      };
    });
    const maintenance = digestNotes().filter(inWindow);
    const { changes: levers, seen: leverSeen } = leverChanges({ list, since, now, seen: last?.lever_seen ?? null, cmd: join(bin, 'digest.mjs') });
    if (levers.length) {
      const why = buildLeversPage();
      if (why) levers.push({ slug: null, line: `the Levers page could not be rebuilt, so it may be out of date: ${why}`, open: false });
    }
    const idle = idleLevers({ list, seen: last?.levers_idle ?? {}, now });
    levers.push(...idle.lines);
    const page = join(dir, `${name}.md`);
    let spend;
    try { spend = spendLines(readLedger()); } catch (e) { spend = [`the spend ledger could not be read: ${e.message}`]; }
    let asks;
    try { asks = asksOf({ dir, now: now.getTime() }); } catch (e) { asks = { why: e.message }; }
    writeFileSync(page, renderPage({ slot: slot.id, since, groups, bin, maintenance, spend, levers, asks, now }));
    const nq = groups.reduce((n, g) => n + g.questions.length, 0);
    const nd = groups.reduce((n, g) => n + g.decisions.length, 0);
    const nc = groups.reduce((n, g) => n + g.checks.length, 0);
    const nm = maintenance.length;
    const nw = groups.reduce((n, g) => n + g.warnings.length, 0);
    const nwait = groups.reduce((n, g) => n + g.waiting.length, 0);
    const nmv = groups.reduce((n, g) => n + g.moves.length, 0);
    const promotions = groups.filter((g) => g.promotion?.key), na = asks?.groups?.length ?? 0;
    const pushed = pushedQuestions(list, groups);
    // A group is new where its action was not on the last page, unless a push has already told the person all of it.
    const told = new Set(groups.flatMap((g) => g.questions.filter((q) => pushed.has(q.key)).map((q) => `${g.slug}\t${q.ticket}`)));
    const askKeys = (asks?.groups ?? []).map((g) => `only-you:${g.sig}`);
    const quiet = new Set([...pushed, ...(asks?.groups ?? []).filter((g) => g.members.every((m) => m.repos.every((repo) => told.has(`${repo}\t${m.key}`)))).map((g) => `only-you:${g.sig}`)]);
    const listed = [...groups.flatMap((g) => g.questions.map((q) => q.key)), ...promotions.map((g) => g.promotion.key), ...askKeys];
    const fresh = listed.filter((k) => !(last?.listed ?? []).includes(k));
    const repoCount = new Set([
      ...groups.filter((g) => g.questions.length || g.decisions.length || g.checks.length || g.warnings.length || g.waiting.length || g.moves.length || g.promotion?.key).map((g) => g.slug),
      ...levers.filter((l) => l.slug).map((l) => l.slug),
      ...(asks?.groups ?? []).flatMap((g) => g.members.flatMap((m) => m.repos)),
    ]).size;
    // Put-off questions and settled checks are listed, never pushed: neither asks anything of the person.
    const nl = levers.filter((l) => l.slug).length;
    const push = nd || nm || nw || nl || nwait || nmv || fresh.some((k) => !quiet.has(k))
      ? { key: `digest:${slot.id}`, text: `Check-in ${slot.id.slice(11)}: ${nq} question(s)${promotions.length ? `, ${promotions.length} promotion question(s)` : ''}${na ? `, ${na} action(s) only you can do` : ''}, ${nd} decision(s)${nc ? `, ${nc} check(s)` : ''}${nl ? `, ${nl} lever change(s)` : ''}${nm ? `, ${nm} maintenance note(s)` : ''}${nw ? `, ${nw} warning(s)` : ''}${nwait ? `, ${nwait} wait(s) holding tickets` : ''}${nmv ? `, ${nmv} placed ticket(s) moved` : ''} across ${repoCount} repo(s). ${page}` }
      : null;
    writeFileSync(lastFile(dir), `${JSON.stringify({ slot: slot.id, through: now.toISOString(), page, questions: nq, decisions: nd, listed, lever_seen: leverSeen, levers_idle: idle.seen, stop_week: stopWeek, by: self, push }, null, 2)}\n`);
    const ledger = presentAsks({ list, groups, fresh, pushed, page, push, now });
    return { status: 'sent', slot: slot.id, page, questions: nq, promotions: promotions.length, decisions: nd, push, ledger };
  } finally { lock.release(); }
}

// The keys of the parks the page lists that were pushed already as their ask was handed on.
function pushedQuestions(list, groups) {
  return new Set(list.flatMap((r, i) => {
    if (!(groups[i]?.questions ?? []).some((q) => q.kind === 'parked')) return [];
    const asks = pushedAsks(r.state, r.queue);
    if (!asks.size) return [];
    const tickets = readJson(r.queue, null)?.tickets ?? {};
    return (groups[i]?.questions ?? []).filter((q) => q.kind === 'parked' && asks.has(askId(q.ticket, tickets[q.ticket]?.park?.since))).map((q) => q.key);
  }));
}

// Each park the page lists fresh is an ask it presents (ask-ledger.mjs), raised where nothing raised it
// before: written to its own repo's ticket ledger, under that ledger's lock, with that repo's ledger
// lever on. `groups` are the page's, one per batch of `list`. Each carries its `share` of the page's
// one push: 1 over the fresh parks across every repo the page lists that no push has presented, 0 for
// one pushed already (`pushed`, keys) or with no push sent. -> the lines of any write that failed.
function presentAsks({ list, groups, fresh, pushed, page, push, now }) {
  const isFresh = new Set(fresh);
  const sharing = groups.flatMap((g) => g.questions ?? []).filter((q) => q.kind === 'parked' && isFresh.has(q.key) && !pushed.has(q.key)).length;
  const shareOf = (key) => (push && sharing && !pushed.has(key) ? Math.round((1 / sharing) * 1e6) / 1e6 : 0);
  return list.flatMap((r, i) => {
    const parks = (groups[i]?.questions ?? []).filter((q) => q.kind === 'parked' && isFresh.has(q.key));
    if (!parks.length) return [];
    const q = readJson(r.queue, null);
    const tickets = q?.tickets ?? {};
    const steps = parks.flatMap(({ ticket, key }) => {
      const p = tickets[ticket]?.park;
      if (!p?.since) return [];
      return [raisedOf({ ...tickets[ticket], key: ticket }, q),
        { step: 'presented', key: ticket, since: p.since, via: 'digest', ref: page, notification: push?.key ?? null, share: shareOf(key) }];
    });
    return recordAsks(r.queue, steps, { on: ledgerOnIn(r.slug), by: 'digest', now });
  });
}

// Pushed at once, outside the check-in times: each urgent park (question-arms.mjs urgentPark), an
// expedited one marked so.
export const urgentParks = (parked, slug) => parked
  .filter(urgentPark)
  .map((p) => ({ key: `urgent:${slug}:${p.key}`, text: `${p.key}${p.expedited ? ' (expedited)' : ''}: ${p.question}` }));

// Marks a line of the latest page: the question or decision named by `match`, with `note`, after `trim`
// takes off what no longer applies.
export function markPage(dir, match, note, trim = (l) => l) {
  const page = readJson(lastFile(dir), null)?.page;
  if (!page || !existsSync(page)) return false;
  const lines = readFileSync(page, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.startsWith('- [ ] ') && match(l));
  if (at < 0) return false;
  lines[at] = `${trim(lines[at]).replace('- [ ] ', '- [x] ')} — ${note}`;
  writeFileSync(page, lines.join('\n'));
  return true;
}

const who = () => {
  try { const n = E.configValue('name'); if (n) return n; } catch { /* outside a repo */ }
  return userInfo().username;
};

// Records an answer through the named repo's answer.mjs, as an answer given there would be. The page
// lists a ticket once, its triage unknowns joined into one item, so the answer settles all of them.
// `decision` marks it as the person's ruling (answer.mjs --decision) where it answers no open question.
// `via` names the script it comes through (needs-you), which answer.mjs reads (accept-gaps.mjs ANSWER_VIA_ENV).
// `by` is who answered as answer.mjs reads it (ASK_BY_ENV): 'decider' for a call the decider took; else
// answer.mjs reads the caller's environment, the person by default.
export function answer({ slug, ticket, text, decision = false, via = null, by = null, dir = digestDir(), list = repos(), bin = E.runBin(), now = new Date() }) {
  const r = batchFor(list, slug, ticket);
  if (!r) return { ok: false, why: `no repo ${slug} in the digest (it has no queue and no decision log)` };
  const question = openQuestions(r).find((q) => q.ticket === ticket);
  // answer.mjs reads that repo's config, not the caller's, where it has one; its ask is gated on that
  // repo's ledger lever either way, which is off for a repo with no config.
  const config = join(E.deskConfigRoot(), 'repos', slug, 'config.md');
  let out;
  try {
    out = execFileSync('node', [join(bin, 'answer.mjs'), ticket, '--all', ...(decision ? ['--decision'] : []), text], {
      encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_STATE: r.state, DESK_QUEUE: r.queue, [ASK_LEDGER_ENV]: ledgerOnIn(slug) ? 'on' : 'off', ...(via ? { [ANSWER_VIA_ENV]: via } : {}), ...(by ? { [ASK_BY_ENV]: by } : {}), ...(existsSync(config) ? { DESK_CONFIG: config } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) { return { ok: false, why: `answer.mjs refused: ${`${e.stdout ?? ''}${e.stderr ?? ''}`.trim()}` }; }
  // A "not now" is not settled: the register hides it, and ask-again must be able to bring it back.
  if (question && !NOT_NOW.test(text)) {
    const answered = readJson(answeredFile(dir), {});
    answered[question.key] = now.toISOString();
    mkdirSync(dir, { recursive: true });
    writeFileSync(answeredFile(dir), `${JSON.stringify(answered, null, 2)}\n`);
  }
  const marked = markPage(dir, (l) => l.includes(`\`${ticket}\` (`) && pageRepo(dir, l, slug), `answered ${now.toISOString()}`);
  return { ok: true, out, marked };
}

// True when the page line sits under a heading of the repo's: its standing batch's or a named one's.
function pageRepo(dir, line, slug) {
  const page = readJson(lastFile(dir), null)?.page;
  const lines = readFileSync(page, 'utf8').split('\n');
  const heading = lines.slice(0, lines.indexOf(line)).reverse().find((l) => l.startsWith('## '));
  return heading === batchHeading({ slug }) || Boolean(heading?.startsWith(`${batchHeading({ slug })}, batch `));
}

// Records an override of a taken call in its repo's decision log, with who and when. The next pass
// in that repo lists the ticket under WAITING ON YOU (pass.mjs).
// A lever's adopt or revert takes `on` or `off`, and is set by hand first: one `override` event in the
// repo's lever log (lever-changes.mjs), written under its lock, so a lever whose log refuses it keeps its
// decision unoverridden.
export function override({ slug, id, choice, dir = digestDir(), list = repos(), by = who(), now = new Date() }) {
  const inRepo = list.filter((x) => x.slug === slug);
  if (!inRepo.length) return { ok: false, why: `no repo ${slug} in the digest (it has no queue and no decision log)` };
  // The batch whose log took the call, else the standing one.
  const r = inRepo.find((x) => readDecisions(x.state).taken.some((d) => d.id === id)) ?? inRepo.find((x) => !x.batch) ?? inRepo[0];
  const { taken, overrides } = readDecisions(r.state);
  const d = taken.find((x) => x.id === id);
  if (!d) return { ok: false, why: `no decision ${id} in ${slug}'s log` };
  if (overrides.some((o) => o.override_of === id)) return { ok: false, why: `decision ${id} is already overridden` };
  let at = now.toISOString();
  let leverEvent = null;
  let superseded = false;
  if (d.lever) {
    let why = null;
    try {
      ({ why } = appendCheckedLeverLog(slug, (events) => {
        // An override this decision already has (a run that stopped before its decision log entry, or
        // one alongside this) is finished, never written twice; one to the other value is refused.
        const had = events.find((e) => e.kind === 'override' && e.decision_id === id);
        if (had) {
          if (had.value !== choice) return { why: `decision ${id} is already overridden ${had.value} in ${slug}'s lever log` };
          leverEvent = had;
          at = had.at;
          // A state change written after it (another decision's override, a trip) is what admission reads now.
          superseded = events.slice(events.indexOf(had) + 1).some((e) => e.lever === d.lever && isStateChange(e));
          return null;
        }
        at = stampAfter(events, at);
        const o = overrideEvent(d, choice, events, { at });
        if (o.why) return { why: o.why };
        leverEvent = o.event;
        return o.event;
      }));
    } catch (e) { why = `${slug}'s lever log refused it: ${e.message}`; }
    if (why) return { ok: false, why };
  }
  const entry = {
    id: createHash('sha256').update(['override', id, choice, at].join('\0')).digest('hex').slice(0, 16),
    override_of: id, at, repo: d.repo, ticket: d.ticket, question: d.question, was: d.chose, chose: choice, by,
    ...(d.lever ? { lever: d.lever } : {}),
  };
  appendFileSync(join(r.state, 'decisions.jsonl'), `${JSON.stringify(entry)}\n`);
  // A lever's line carries its override command, done with once used.
  const marked = markPage(dir, (l) => l.includes(`id \`${id}\``), `overridden to **${choice}** by ${by} at ${at}`, (l) => (d.lever ? l.replace(/ · override: `[^`]*`$/, '') : l));
  return { ok: true, entry, marked, leverEvent, superseded };
}

// A "go" on a promotion question: recorded in that repo's batch notes with the range, and marked on
// the page. What runs next is the repo's own promotion steps, never a skill.
export function promote({ slug, range, text, dir = digestDir(), list = repos(), by = who(), now = new Date() }) {
  const r = list.find((x) => x.slug === slug && !x.batch) ?? list.find((x) => x.slug === slug);
  if (!r) return { ok: false, why: `no repo ${slug} in the digest (it has no queue and no decision log)` };
  if (!/^go$/i.test(String(text ?? '').trim())) return { ok: false, why: `only "go" is recorded; anything else, leave it and the next promotion window asks again` };
  const a = approve({ slug, state: r.state, range, by, now });
  if (!a.ok) return a;
  const marked = markPage(dir, (l) => l.includes(`Promote \`${range}\``) && pageRepo(dir, l, slug), `go from ${by} at ${now.toISOString()}`);
  return { ...a, marked };
}

// Takes a parked ticket's put-off question out of its repo's register, so it is asked again. A plan-first
// ticket's is the one item its batch's plan-first tickets make.
export function askAgain({ slug, ticket, list = repos() }) {
  const r = batchFor(list, slug, ticket);
  if (!r) return { ok: false, why: `no repo ${slug} in the digest (it has no queue and no decision log)` };
  const t = readJson(r.queue, null)?.tickets?.[ticket];
  if (planFirst(t)) return clearPutOff(planFirstPutOff([ticket]), r.state);
  const question = t?.park?.question;
  if (!question) return { ok: false, why: `${ticket} has no parked question in ${slug}` };
  return clearPutOff({ ticket, question }, r.state);
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

// What each subcommand runs, given its repo slug, target and text, and `refuse`, which says why and exits.
// `needs` names the ones it cannot run without.
export const SUBCOMMANDS = {
  checkin: { needs: [], async run({ refuse }) {
    const times = checkinTimes(checkinRow());
    if (!times.ok) refuse(times.why);
    const self = E.repoSlug();
    console.log(JSON.stringify(await checkin({ times: times.times, self, list: repos({ self: { slug: self, batch: E.batchName(), state: E.stateDir(), queue: E.queueFile(), self: true } }) })));
    process.exit(0);
  } },
  'ask-again': { needs: ['slug', 'target'], run({ slug, target, refuse }) {
    const r = askAgain({ slug, ticket: target });
    if (!r.ok) refuse(`not cleared: ${r.why}`);
    console.log(`digest: ${target}'s question is out of ${slug}'s not-now register; the next check-in lists it to answer`);
  } },
  promote: { needs: ['slug', 'target', 'text'], run({ slug, target, text, refuse }) {
    const r = promote({ slug, range: target, text });
    if (!r.ok) refuse(`not recorded: ${r.why}`);
    console.log(`digest: promoting ${slug} ${r.from}..${r.to} approved and recorded in its batch notes. Now run that repo's own promotion steps; skills never deploy production.`);
  } },
  answer: { needs: ['slug', 'target', 'text'], run({ slug, target, text, refuse }) {
    const r = answer({ slug, ticket: target, text });
    if (!r.ok) refuse(r.why);
    process.stdout.write(r.out);
    console.log(r.marked ? 'digest: marked answered on the page' : 'digest: recorded; the latest page does not list that question');
  } },
  override: { needs: ['slug', 'target', 'text'], run({ slug, target, text, refuse }) {
    const r = override({ slug, id: target, choice: text });
    if (!r.ok) refuse(r.why);
    console.log(r.leverEvent && r.superseded
      ? `digest: decision ${target} overridden to ${r.leverEvent.value} earlier, now recorded; ${r.leverEvent.lever} has changed in ${slug} since, so admission reads its latest state (desk-env levers)`
      : r.leverEvent
      ? `digest: decision ${target} overridden: ${r.leverEvent.lever} is ${r.leverEvent.value} in ${slug} by hand, for every ticket admitted from now on`
      : `digest: decision ${target} overridden to "${text}" by ${r.entry.by}; the next pass in ${slug} lists ${r.entry.ticket} under WAITING ON YOU`);
    if (!r.marked) console.log('digest: the latest page does not list that decision');
  } },
};

if (isMain) {
  const { EXIT, crashShowsPerson } = await import('./batch-state.mjs');
  crashShowsPerson();
  const [cmd, slug, target, ...rest] = process.argv.slice(2);
  const given = { slug, target, text: rest.join(' ').trim() };
  const refuse = (why) => { console.error(why); process.exit(EXIT.SHOW_PERSON); };
  const sub = Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : null;
  if (!sub?.needs.every((k) => given[k])) {
    refuse('usage: digest.mjs answer <slug> <TICKET> "<answer>" | digest.mjs override <slug> <decision-id> "<choice>" | digest.mjs ask-again <slug> <TICKET> | digest.mjs promote <slug> <from>..<to> go');
  }
  if (sub.needs.includes('slug') && (!E.SAFE_ID.test(slug) || slug.includes('..'))) refuse(`'${slug}' is not a repo slug`);
  await sub.run({ ...given, refuse });
}
