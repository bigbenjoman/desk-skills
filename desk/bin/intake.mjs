#!/usr/bin/env node
// Standing intake: tickets a repo's config §3b "Intake query" finds are triaged and admitted into the
// running batch with no Stage 3 plan approval, where config §3 autopilot-workers is `yes`. What would
// need the person before a worker starts goes to the check-in digest instead, never to a question.
// The supervisor runs it each tick; it searches Jira at most every INTAKE_EVERY_MS.
//
//   node intake.mjs run [--json] [--force]   one intake now (--force: whether or not one is due)
//   node intake.mjs push <TICKET> [--json]   a producer's ticket, now: the same per-ticket path as a run, with
//                                            no search and no interval, then a supervisor tick at once once
//                                            it is admitted (pushTicket: exit 0, 10 or 11)
//   node intake.mjs readmit [--json]         admit again the tickets whose already-covered question was answered build or narrow,
//                                            and act on a drop in Jira (covered.mjs dropCovered)
//   node intake.mjs forget <TICKET>          take a ticket out of the register: the next intake triages it again
//   node intake.mjs admit <TICKET>... [--by <who>] [--into <batch> | --base <branch>] [--session] [--front] [--until-release] [--approved-lane-c] [--draft-criteria] [--assign yes|no] [--json]
//                                            /desk-admit: the same checks on tickets the person names, now
//                                            (--until-release: held until queue.mjs release, so nothing starts; --approved-lane-c, with --by: a
//                                            lane C ticket whose Decisions hold the person's dated approval joins,
//                                            for a debugging worker (approved-lane-c.mjs); --draft-criteria: writes
//                                            the criteria triage drafted into a Jira ticket too, where no question is on a reserved topic; --into: into live named batch <batch>, as pass.mjs admits a
//                                            held ticket's blockers into its own batch; --session: the
//                                            session that runs the batch admits into it; --base: one
//                                            ticket alone onto feature branch <branch>, which must be on
//                                            origin, into the batch running there or one started there
//                                            for it, not held behind a blocker whose code is already on it)
//
// Each ticket the query finds, once (the register is <state>/intake.json):
//   - already in the queue or another batch, or already admitted or handed on: nothing;
//   - done in Jira, as the search shows it: said once, and neither triaged nor admitted;
//   - an epic: triaged, and its feature batch started beside the standing batch with its plan drafted
//     and left for the person (epic-plan.mjs), one a run; handed to the digest when it cannot start,
//     and left for later while another feature batch is live;
//   - a child of an epic whose feature batch is live: not admitted, the report naming that batch and
//     pointing at /desk-admit, which adds it there;
//   - one whose files in scope are not on the standing batch's base but are on a running named batch's:
//     admitted there when the supervisor runs it, else pointed at /desk-admit as a child is; on two such
//     bases, handed to the digest to say which. One blocked by a ticket in another live batch is
//     routed to that batch the same way;
//   - settled by rule before any model call where config §3b "Triage rules first" is `on`
//     (triage-rules.mjs, triage.sh exit 4): one whose Repository field names another repo set up
//     for desk is admitted there (desk-env admitInRepo); one naming a repo not set up, or with a
//     blocking lint finding, is handed to the digest with the rule's line; one blocked by a ticket in
//     no batch and not landed is held (register outcome `held`, its typed condition `until` and
//     `base`), which each intake checks in code (holdStill), triaging it again only once each blocker
//     has landed. By hand, a hold is refused, to admit again once the blocker lands, and registered the
//     same way. One whose destination repo's intake is running is tried again, never refused;
//   - every triage logs how many model calls it made ("triage: <KEY> made N model call(s)");
//   - triaged (triage.sh), then handed to the digest for lane C or D, a blocking lint finding (or a
//     lint that did not run), open triage questions (or Jira facts that could not be read), size L
//     or XL, or a blocker that failed in the batch. A question is open only on a reserved topic,
//     with no recommendation, or when a criterion reserves its value for the person's record:
//     each call triage took on its recommendation is logged as a decision when the ticket is
//     admitted (decisions.mjs triageCalls);
//   - otherwise admitted (queue.mjs admit --by intake), held in the same write behind every open
//     blocker in the batch, and every blocker in no batch until it is Done and its code is on the
//     batch's base (--hold-outside, lifted by pass.mjs). An open blocker in no batch is held as triage
//     called it in blocker_needs, as plan-batch holds it (batch-state.mjs blockerHold): needed to build
//     holds the build so; needed only to merge holds its merge (--hold-merge); not needed holds nothing,
//     a start-without-it call logged where §3 autopilot-judgement is yes, and otherwise handed to the
//     digest. A step and a call that point different ways hold as the one that holds more. One that is a step
//     only the person takes (batch-state.mjs personStep 'merge') holds its merge instead, not its build
//     (--hold-merge: the merge driver holds its PR until pass.mjs reads the step Done), as does an open
//     blocker in the batch parked as the person's step; one carrying a §4 Person-input label still
//     holds its build. A ticket carrying a config §4 Person-step or Person-input label is admitted
//     parked as the person's step (labelPark), with no holds; or, when it links a Claude Design canvas
//     no worker can read, parked on that instead, so Needs you names the artifact to snapshot or share.
// With no queue, or one whose tickets are all done with no PR open, a batch is started for it
// (`standing-<time>`, handed to the supervisor at once). A batch not handed over, an empty one included
// (a session between `queue.mjs init` and its plan), is a session's and gets nothing until it is
// handed over; so does a batch on a base, whose tickets merge there.
// At most MAX_TRIAGE tickets are triaged a run, and the search reads one page of SEARCH_MAX; the
// report says when either leaves tickets for later.
//
// `admit` is the same gate for tickets named by hand: no search, no interval and no cap, every one
// triaged afresh unless Jira has it done (then it is said so, exit 0), up to config §3b "Triage
// concurrency" at once, each admitted as soon as it and its blockers in the call are triaged; a usage
// limit starts no more triages, and the tickets left are named to admit again. Each line is printed as
// it happens, a final `summary:` line last, naming each ticket's outcome, however the run ends, but for a
// kill; with --json, all of them at the end, and a refused flag says only why, on stderr. What fails a check
// is refused back to the person (exit 11) rather than handed to the digest; so is one linking a Claude Design
// canvas with no snapshot, which the person's session snapshots first. It admits only into a batch the
// supervisor runs, or starts a standing one as intake does.
// An epic has its own feature batch started beside the standing batch and any other epic's, its plan
// drafted headless and left for the person in needs-you (epic-plan.mjs); without config §3
// autopilot-workers `yes` it is reported as one to plan in a session (the /desk-autopilot epic flow).
// Either way it is refused while its own feature batch is already live. A child of an epic whose feature
// batch is live is admitted into that batch, held behind its blockers there. The person naming it is
// the approval. The open blockers in no batch of
// what it admits are printed as `admit next: <KEY>...`, for /desk-admit to admit with no question.
import { existsSync, readFileSync, writeFileSync, appendFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { APPROVAL_FORM, APPROVED_LANE_C_USD, laneCApproval } from './approved-lane-c.mjs';
import { cutText } from './cut-text.mjs';
import { isMain } from './is-main.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { isEpic, blockersFact, openLanded } from './desk-q-eta.mjs';
import { machineCap, idlePass, lastBeat, liveBeat } from './borrow.mjs';
import { addAsk, answeredAsks, settleAdmitted } from './asks.mjs';
import { askCovered, closeMerged, coveredRefusal as coveredOn, coveredFinding, coveredKey, droppedWhy, dropCovered, EDIT_GRACE_MS, jiraTime, READMIT_WINDOW_MS, readmitDone, readmitPath } from './covered.mjs';
import { usagePace } from './usage-pace.mjs';
import { holdIn, holdText } from './triage-hold.mjs';
import { triageUsage } from './triage-route.mjs';
import { EXIT, behindRelease, capacityHold, designGap, designPark, needsPersonLane, unreadCanvases, readQueue as readQueueAt, keyPattern, labelPark, personStepPark, blockerHold, startWithout, sizePark, holdThrough, mergedCurrent,
  coveredAskPrefix, coveredWhy, lintBlocking, RULES_EXIT, rulesPath, callsLeft, modelCallsOf, spineHolds, stepLabel, triageUnfinished } from './batch-state.mjs';
import { expediteLabel } from './queue-writer.mjs';
import { KEYWORD as CLOSING, JOIN, GAP, REF } from './closing-keywords.mjs';
import { backend, supervisorLoaded, supervisorLabel, launchdDomain, systemctl, supervisorMjs, runBySetting, runByValue } from './run-by.mjs';
import { blockersOf } from './queue-states.mjs';
import { loginIn, promotionStatus } from './gate.mjs';
import { closedByOther } from './queue-store.mjs';
import { belongsElsewhere, epicMerged, liveBatch, finished, prOpen, listBatches, slotFor, promotedEpicBatch, batchEnv, batchOnBase, settleStarted, clearStartMark, readAsPass } from './batches.mjs';
import { startEpic, clearAbandoned, elapsed, triageDone, triageRun } from './epic-plan.mjs';
import { triageCalls, decisionEntry, appendDecisions, reservedQuestions } from './decisions.mjs';
import { tryLockFile, unlockFile } from './dir-lock.mjs';
import { ownRow, ownPerm, rowUnset, readAssignee, ownTicket, ownPlan, unownedLine, askLine } from './own-ticket.mjs';
import { DRAFTED_NOTE, changesClause, draftedCriteria, fillTicket, noTestableOutcome, numberedCriteria } from './ticket-fill.mjs';
import { DEAD_ROOTS_ROW, breakOf, buildGraph, deadRootsMode, deadWords, graphOptions, loadBatches, personMoves } from './wait-graph.mjs';
import { keysOf } from './desk-q-model.mjs';
import { raisedElsewhere } from './raised-in.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const INTAKE_EVERY_MS = 15 * 60 * 1000;
export const MAX_TRIAGE = 3;
// Jira's largest page for a search returning fields; desk-jira search reads one page.
export const SEARCH_MAX = 100;
// A triage that fails this many runs in a row is handed on rather than paid for again.
export const TRIAGE_TRIES = 3;
// Triages /desk-admit runs at once when config §3b "Triage concurrency" does not say.
export const TRIAGE_DEFAULT = 1;
// How long a push waits for another intake to finish: as long as the supervisor lets one run.
const PUSH_WAIT_MS = Number(process.env.DESK_PUSH_WAIT_MS) || 30 * 60 * 1000;
const LOCK_POLL_MS = 500;
// Whether a line of an admit's output only reports how the run went, so a refusal's reason is not in it.
export const isProgress = (line) => /^(triage|waiting|summary): /.test(line);

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status ?? r.signal}`;

// The query, or null when the row is unset, TODO or none: no intake runs.
export function intakeQuery(raw = E.configValue('intake-query')) {
  const v = String(raw ?? '').trim();
  return !v || /^todo\b/i.test(v) || E.isNone(v) ? null : v;
}

// ---- the register ------------------------------------------------------------------------------
// {last_run, tickets: {KEY: {at, outcome: admitted | handed | triage_failed | elsewhere | held | done | dropped, text, tries, batch, repo, until}}}
// `batch` is the other batch an `elsewhere` ticket belongs to, or the feature batch a `held` one waits to
// join; `repo` the other repo a rule routed an admitted one to; `until` the blockers a rule holds a `held`
// one behind, and `base` the base they must land on (holdBase).
// `refused` ({ at, tickets: { KEY: { outcome, text } } }) names what the last run whose search answered
// found and did not admit, each with why (noteRefused): the wait graph's backlog root lists it.
export const intakePath = (state) => join(state, 'intake.json');
export function readIntake(state) {
  const r = readJson(intakePath(state), null);
  return { last_run: r?.last_run ?? null, tickets: r?.tickets ?? {}, ...(r?.refused ? { refused: r.refused } : {}) };
}
const writeIntake = (state, r) => writeFileSync(intakePath(state), `${JSON.stringify(r, null, 2)}\n`);

// What the digest lists: every ticket intake handed on, with why, and whether it is expedited (expediteOf).
export const handedByIntake = (state) => Object.entries(readIntake(state).tickets)
  .filter(([, e]) => e.outcome === 'handed')
  .map(([ticket, e]) => ({ ticket, text: e.text, at: e.at, ...(e.expedited ? { expedited: true, summary: e.summary ?? '' } : {}) }));

// A missing design on a ticket triage found renders nothing (its `renders` false): the line says so,
// with the files it changes, so desk-admit writes "No UI." with that reason into its Design section
// and admits it again, rather than asking anyone for a design no change of it shows.
const rendersNothing = (r) => {
  if (r.renders !== false) return '';
  return ` — triage found nothing renders${changesClause(r)}; write "No UI." with that reason in its Design section, then admit it again`;
};
// No acceptance criteria: its own unlabelled Given/When/Then lines numbered, or the ones triage drafted
// from the ticket's goal and proposal, to write as they are, or that its text states no testable
// outcome, which only the person can settle.
const criteriaDrafted = (r) => {
  const own = numberedCriteria(r);
  if (own) return `; write them as they are: ${own.map((c, i) => `AC${i + 1}: ${c}`).join(' · ')}`;
  const drafted = draftedCriteria(r);
  if (drafted?.length) return ` — triage drafted ${drafted.length} from its goal and proposal; write them as its Acceptance criteria, under "${DRAFTED_NOTE}", then admit it again: ${drafted.map((c, i) => `AC${i + 1}: ${c}`).join(' · ')}`;
  return noTestableOutcome(r) ? ' — its text states no testable outcome, so desk drafted none: the person writes them (asked on /desk-needs-you)' : '';
};
// A mostly covered ticket's refusal and its question are covered.mjs's, shared with queue.mjs admit and
// plan-batch.mjs's seeding.
const coveredRefusal = (r, state = null) => coveredOn(r, state ?? E.stateDir());

// A ticket labelled as the person's step (labelPark) has none: it is admitted parked on it, whatever its
// lane, lint or questions, since no worker takes it. A promise finding raised in another repo is kept out
// first, whatever its label and config §3b "Triage rules first" (triage-rules.mjs saves the model call at on).
// `laneC` is what a by-hand admit found on lane C (approvalFor), or null where nobody named the ticket.
export function intakeReasons(r, laneC = null) {
  const away = r.raised_in ? raisedElsewhere(r, E.slugOf(E.ghRepo())) : null;
  const out = away ? [away] : [];
  if (labelPark(r, E.personStepLabels(), E.personInputLabels())) return out;
  const covered = coveredRefusal(r);
  if (covered) out.push(coveredWhy(covered));
  if (needsPersonLane(r) && !approvedLine(r, laneC)) {
    out.push(`lane ${r.lane}: ${r.lane === 'D' ? `${designGap(r)}; ` : ''}${cutText(String(r.lane_reason ?? 'needs a person'), 160)}${r.lane === 'C' && laneC?.why ? ` — ${laneC.why}` : ''}`);
  }
  if (r.lane === 'D' && laneC?.asked) out.push('--approved-lane-c admits a lane C ticket, and this one is lane D: admit it without the flag');
  if (r.lint_error) out.push(`lint did not run (${r.lint_error})`);
  for (const f of lintBlocking(r)) out.push(`lint (blocking): ${f.message}${f.rule === 'design' ? rendersNothing(r) : f.rule === 'criteria' ? criteriaDrafted(r) : ''}`);
  // Sections desk drafted for an issue but could not write (ticket-fill.mjs): the whole new body is in a
  // file. On Jira, the desk-jira edit that writes it, the description in a file it names.
  if (r.fill?.jira) out.push(`desk drafted ${r.fill.names} for it but wrote nothing, as ${r.fill.why}: once the person agrees, write it with ${r.fill.jira}, then admit it again`);
  else if (r.fill) out.push(`desk drafted ${r.fill.names} for it but wrote nothing, as ${r.fill.why}: once the person agrees, write it with gh issue edit ${r.fill.issue} --repo ${r.fill.repo} --body-file ${r.fill.path}, then admit it again`);
  if (r.facts_error) out.push(`its Jira facts could not be read (${r.facts_error})`);
  const { ask } = triageCalls(r);
  if (ask.length) out.push(`open question(s): ${ask.join(' · ')}`);
  if (sizePark(r.size)) out.push(`size ${String(r.size).toUpperCase()}: it needs splitting before a worker takes it`);
  return out;
}

// What a by-hand admit of ticket `key` goes on where triage finds it lane C: { asked, line }, the person's
// dated approval in its Decisions, or { asked, why }, what is missing. `asked` is whether the call carried
// --approved-lane-c; the ticket is read only then.
async function approvalFor(key, asked) {
  if (!asked) return { asked, why: `once the person approves working it in the batch, record that in its Decisions ("${APPROVAL_FORM}") and admit it with --approved-lane-c --by <who>` };
  // Loaded here alone: triage-inputs.mjs imports digest.mjs, which imports this module.
  const { ticketText } = await import('./triage-inputs.mjs');
  const t = ticketText(key);
  if (t.why) return { asked, why: `--approved-lane-c needs the person's approval line, and the ticket could not be read for it (${t.why})` };
  const line = laneCApproval(t.text);
  return line ? { asked, line } : { asked, why: `its approval line is missing: --approved-lane-c needs the person's dated approval in its Decisions ("${APPROVAL_FORM}")` };
}
// The approval line a ticket with triage record `rec` is admitted on, or null where it needed none or has none.
const approvedLine = (rec, laneC) => (rec.lane === 'C' && laneC?.line) || null;

// Blockers not yet done, by key.
const openBlockers = (r) => (Array.isArray(r.blockers) ? r.blockers : []).filter((b) => b.category !== 'done').map((b) => b.key);

// The blockers a placement holds a ticket on (holdsFor): in the batch, outside it, and the person's steps
// holding its merge. One triage let it start without, or already on the base, holds nothing.
const holdKeys = (holds) => [...holds.held, ...holds.outside, ...holds.merge];

// Under config §3b wait-graph-dead-roots, a ticket whose holds (`keys`) end at a dead root of the wait graph
// would wait on it for ever, so it is sent back with one desk-waits line naming the root and its break.
// At shadow the line says it would have been, and the ticket is admitted as before. `q` is the queue of the
// batch at `stateDir` it joins, null for one not started yet, which reads as empty. -> { send, line } or null.
// An outside hold whose code is already on its batch's base, with no PR of it left open, is no wait
// either, though Jira has it open: the pass lifts it on its next read (pass/parks.mjs outsideLanded)
// unless the wait graph gives its next move to the person (personMoves, as pass/parks.mjs personKept
// keeps it). So the walk drops it (outsideLift) at every edge: the joining ticket's own outside holds
// (`outside`, holdsFor's, read against `rec` and `base`) and those of each ticket already held on the
// way (its held_outside, its triage record and its batch's base). The graph is built with the pass's
// options (graphOptions), so who moves a node next reads as the pass reads it. A merge hold is not
// lifted so (pass/parks.mjs decideMergeHolds lifts it only once Done in Jira). A held ticket's landing is
// read where its own batch's pass reads it (holderRead): in its repo's GitHub repo and checkout, on its
// batch's base or that repo's default branch, with a promotion into that repo's default branch landing it
// as the pass's `landed` read does (blockerTruth's `via`), so a ticket held in another repo's batch is
// lifted or kept as that repo's pass lifts or keeps it.
function deadWait(key, rec, { stateDir, batch, q, keys, outside = [], base }) {
  const mode = deadRootsMode(E.configValue(DEAD_ROOTS_ROW));
  if (mode === 'off' || !keys.length) return null;
  let roots;
  try {
    const own = E.repoSlug();
    const graph = buildGraph(loadBatches({ own: { repo: own, batch, stateDir, q: q ?? { tickets: {} } } }).batches, graphOptions());
    roots = graph.deadFrom(stateDir, keys, rec.blockers, { lifts: (from, to, owner) => {
      if (!from) return outsideLift(to, owner, outside, rec, { base, via: ownDefault(), where: null });
      const read = holderRead(from, own);
      const held = keysOf(from.t?.held_outside);
      // Another repo whose checkout cannot be read: whether its pass lifts the hold is unknown, so it is
      // no grounds to send the ticket back.
      if (!read) return held.includes(to.key) && !personMoves(owner());
      return outsideLift(to, owner, held, from.b?.triage?.(from.key), read);
    } });
  } catch (e) { return { send: false, line: `desk-waits: whether ${key} waits on a dead root could not be read (${String(e?.message ?? e).split('\n')[0]}), so it is admitted as before` }; }
  if (!roots.length) return null;
  const [r] = roots;
  const more = roots.length > 1 ? ` (and ${roots.length - 1} more dead root${roots.length === 2 ? '' : 's'}: ${roots.slice(1).map((x) => x.key).join(', ')})` : '';
  const line = `desk-waits: ${key} would wait on ${r.key}, which will not clear: it is ${deadWords(r)}${more}. Break it first: ${breakOf(r).text}; then /desk-admit ${key} again`;
  return mode === 'on' ? { send: true, line } : { send: false, line: `${line} (shadow ${DEAD_ROOTS_ROW}: admitted as before)` };
}

// Whether the pass lifts a ticket's hold on wait-graph node `to`: one of its outside holds (`outside`),
// open in Jira with its code on `read.base` (landedOutside, by its triage record `rec`), that the person
// does not move next (`owner()`, the graph's { owner, outside } for it).
const outsideLift = (to, owner, outside, rec, read) => !!rec && outside.includes(to.key) && !personMoves(owner()) && landedOutside(to.key, rec, read);

// This repo's §0 Default branch, which the pass reads a promotion into as landing (pass.mjs REPO_DEFAULT).
const ownDefault = () => E.configValue('default-branch') || 'main';

// Where the pass of wait-graph node `from`'s batch reads a landing: { base, via, where }. `where` is null
// for this repo (`own`, its slug) and { repo, root } for another configured one: its §2 Primary repo root,
// and the GitHub repo that checkout's origin names, as its pass reads it (desk-env.mjs ghRepo), else its §0
// GitHub repo; `base` is that batch's base, else its repo's default branch; `via` is its repo's default
// branch (blockerTruth). Null for another repo whose checkout is unset or missing, where nothing can be read.
function holderRead(from, own) {
  if (!from.repo || from.repo === own) return { base: from.b?.q?.base ?? ownDefault(), via: ownDefault(), where: null };
  const root = E.repoDirs(from.repo).root;
  if (!root || !existsSync(root)) return null;
  const repo = E.ownerRepoFromUrl(E.git(root, 'remote', 'get-url', 'origin'))
    ?? E.repoConfigValue(from.repo, 'gh-repo') ?? from.repo.replace('__', '/');
  const via = E.repoConfigValue(from.repo, 'default-branch') || 'main';
  return { base: from.b?.q?.base ?? via, via, where: { repo, root } };
}

// Whether `key`, an outside blocker of `rec` (holdsFor), is open in Jira but has its code on `base` by git
// with no PR of it left open, as the pass reads one landed (pass/parks.mjs outsideLanded, both by
// desk-q-eta.mjs openLanded). One Done is held outside only while it has not landed (holdsFor). `via` and
// `where` are blockerTruth's: the default branch a promotion into lands it through, and the other repo's
// GitHub repo and checkout to read it in.
export function landedOutside(key, rec, { base, via = base, where = null }) {
  const b = (Array.isArray(rec.blockers) ? rec.blockers : []).find((e) => e?.key === key);
  if (!b || b.category === 'done') return false;
  return openLanded(b, isEpic({ name: b.type }) ? null : blockerTruth(key, base, via, where));
}

// The reads a pass answers in place of a `gh` each (pass.mjs, or a script it started: batches.mjs
// readAsPass), or null outside one: { inState(repo, state),
// the PRs of `repo` in that state, undefined where it does not hold them, or a throw where they are unread;
// gh(args), what `gh args` prints, or null where it failed; view(n, fields), this repo's PR n, or a throw }.
let passReads = null;
export const readThrough = (reads) => { passReads = reads; };
const ghOut = (args) => {
  if (passReads) return passReads.gh(args);
  const r = spawnSync('gh', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};
// `gh pr list` on `repo` with `args`, as an array, or null when GitHub cannot be read.
const ghPrList = (repo, args) => {
  try { const v = JSON.parse(ghOut(['pr', 'list', '--repo', repo, ...args, '--limit', '50'])); return Array.isArray(v) ? v : null; } catch { return null; }
};
// The PRs on `repo` in `state` (open, merged or closed), read once per process and per state, or null
// when GitHub cannot be read. Never a GitHub search (--search, --author): searches have a far tighter
// limit than ordinary reads, and a background path that searches fails while they are refused. A key is
// matched here instead. Open PRs are read whole, bodies too: a list that reaches its limit may have left
// one out, so it is unread. Merged and closed ones are the newest PR_WINDOW created, without bodies: gh
// lists newest-created first, so one older than that is not seen.
const PR_WINDOW = 1000;
const PR_FIELDS = 'number,title,headRefName,state,author,baseRefName,headRefOid,mergeCommit,mergedAt,createdAt';
const prLists = new Map();
const statePrs = (repo, state) => {
  const k = `${repo}\t${state}`;
  if (!prLists.has(k)) {
    let held;
    try { held = passReads?.inState(repo, state); } catch { return null; }
    if (held) { prLists.set(k, held); return held; }
    const fields = state === 'open' ? `${PR_FIELDS},body` : PR_FIELDS;
    const r = spawnSync('gh', ['pr', 'list', '--repo', repo, '--state', state, '--json', fields, '--limit', String(PR_WINDOW)],
      { encoding: 'utf8', maxBuffer: 64 << 20 });
    let v = null;
    try { v = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { /* unread */ }
    // An unread list is not kept, so the next call tries again.
    if (!Array.isArray(v) || (state === 'open' && v.length >= PR_WINDOW)) return null;
    prLists.set(k, v.filter((p) => p?.state === state.toUpperCase()));
  }
  return prLists.get(k);
};
// The PRs in each of `states` on `repo`, as one list, or null when any cannot be read.
const prsIn = (repo, states) => {
  const lists = states.map((s) => statePrs(repo, s));
  return lists.some((l) => !l) ? null : lists.flat();
};
// The PRs in `states` whose title or head branch names `key`, or null when GitHub cannot be read.
const prsNamingKey = (repo, states, key) => {
  const names = new RegExp(keyPattern(key));
  return prsIn(repo, states)?.filter((p) => names.test(`${p?.title ?? ''} ${p?.headRefName ?? ''}`)) ?? null;
};
// A closing keyword (close, fix, resolve, any form) and the run of ticket keys or issue references
// right after it, joined as closing-keywords.mjs reads a list of them, and by a serial ", and" too
// ("Closes A-1, A-2, and #3"). A gap branch that fails before a key falls to the next, bounded. The
// keyword reaches its first key across a line break, as GitHub reads it; the run never crosses one, so
// a key that opens the next line is not taken into it.
const ITEM = String.raw`(?:[A-Za-z]\w*-\d+|${REF})`;
const ITEM_GAP = String.raw`(?:${GAP}|\s*,\s*and\s+)`.replaceAll(String.raw`\s`, String.raw`[^\S\r\n]`);
const REF_RUN = new RegExp(String.raw`(?<![\w/#-])${CLOSING}${JOIN}(${ITEM}(?:${ITEM_GAP}${ITEM})*)`, 'gi');
// `text` without the markdown a key can be wrapped in: a link's text kept, bold and code marks dropped.
const plain = (text) => text.replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/\*\*|__|`/g, '');
// A task-list item ("- [ ] KEY", "* [x] KEY thing"), after any quote markers, whose subject is a ticket
// key or issue reference (captured): a line an epic roll-up lists a ticket it delivers on. An item that
// names a key later on ("- [ ] Investigate crash; see O-10") only cites it, as a plain bullet does.
// Its spaces never cross a line break: an empty item does not take the key that opens the next line.
const TASK_SUBJECT = new RegExp(String.raw`^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(${ITEM})(?![\w-])`
  .replaceAll(String.raw`\s`, String.raw`[^\S\r\n]`), 'gim');
// Whether PR body `body` lists the ticket `names` matches as one it delivers: as the subject of a
// task-list line, or right after a closing keyword, which reads across a line break as GitHub's grammar
// does ("Closes\nO-10"). A key it only cites in prose, in a plain list or later on a task line, is not.
export const bodyDelivers = (body, names) => {
  const text = plain(String(body ?? ''));
  return [...text.matchAll(TASK_SUBJECT), ...text.matchAll(REF_RUN)].some((m) => names.test(m[1]));
};
// The PRs in `states` that are ticket `key`'s: one naming it in its title or head branch, or an open one
// listing it in its body as one it delivers (an epic roll-up: bodyDelivers). Null when GitHub cannot be
// read. A PR that only mentions it in its body, citing it, is not taken as its work.
const ticketPrs = (key, states) => {
  const names = new RegExp(keyPattern(key));
  return prsIn(E.ghRepo(), states)?.filter((p) => names.test(`${p.title ?? ''} ${p.headRefName ?? ''}`) || (p.state === 'OPEN' && bodyDelivers(p.body, names))) ?? null;
};
// The open and merged PRs of ticket `key` (ticketPrs) that an account other than desk's opened (`logins`,
// the §1 GitHub handle and its review account, comma-joined): [{ number, author, state }], or null when
// GitHub cannot be read. With desk's account unset no PR can be told apart from its own: none is read.
function othersPrs(key) {
  const logins = E.verdictLogins();
  if (!String(logins ?? '').trim()) return [];
  return ticketPrs(key, ['open', 'merged'])?.filter((p) => p.author?.login && !loginIn(p.author.login, logins))
    .map((p) => ({ number: p.number, author: p.author.login, state: p.state })) ?? null;
}
// How admit says ticket `key` is another person's, from othersPrs: { refuse } while one is open, { done }
// once only merged ones are left, or null when there is none.
function othersWork(prs) {
  if (!prs?.length) return null;
  const by = (list) => [...new Set(list.map((p) => p.author))].map((a) => `${a} in ${list.filter((p) => p.author === a).map((p) => `#${p.number}`).join(', ')}`).join('; ');
  const open = prs.filter((p) => p.state === 'OPEN');
  return open.length ? { refuse: `already in progress by ${by(open)}` } : { done: `already done by ${by(prs)} (merged)` };
}

// The PRs from `head` merged into `base` at or after `since`, with `fields` (mergedAt among them), or null
// when GitHub cannot be read.
const promotionsAfter = (repo, head, base, since, fields = 'number,mergedAt') =>
  ghPrList(repo, ['--state', 'merged', '--head', head, '--base', base, '--json', fields])
    ?.filter((q) => Date.parse(q?.mergedAt) >= Date.parse(since)) ?? null;

// The open PR from `head` into `base` with what promotionStatus reads, null for none, undefined when GitHub
// cannot be read. In a pass it is found in the pass's own open list and read as any other PR of it.
function promotionOpen(repo, head, base) {
  const FIELDS = 'number,isDraft,mergeable,mergeStateStatus,statusCheckRollup';
  if (!passReads) { const l = ghPrList(repo, ['--state', 'open', '--head', head, '--base', base, '--json', FIELDS]); return l ? l[0] ?? null : undefined; }
  const open = statePrs(repo, 'open');
  if (!open) return undefined;
  const n = open.find((p) => p.headRefName === head && p.baseRefName === base)?.number;
  if (n == null) return null;
  try { return { ...passReads.view(n, FIELDS.replace('number,', '')), number: n }; } catch { return undefined; }
}

// Whether ticket `key`'s code is on `base`: true once a PR naming it has merged into `base`, or into
// another branch with its merge commit on origin/<base> or with a PR from that branch merged into `base`
// after it (a squash or rebase promotion, which writes new commits), and when no PR is left to land
// (none, or only closed ones); false while one is open or merged only elsewhere; null when GitHub cannot
// be read. With `via` (the repo's default branch, where `base` is a batch's base that syncs from it), a
// promotion merged into `via` after it lands it too, once its merge commit is on origin/<base>.
export const landedOn = (key, base, via = base) => blockerTruth(key, base, via).landed;

// What git says of ticket `key`'s code on `base`, as landedOn reads it: { landed, onBase, open }.
// `landed` is landedOn's answer. `onBase` is whether a PR naming it has its code on origin/<base> by
// git alone, whatever Jira says: merged into `base`, its merge commit on origin/<base> or held there
// (merging it into origin/<base> changes nothing: a squash or cherry-pick of it), promoted as landedOn
// promotes it, or, whatever its state, its head on origin/<base> (a feature base that merged the PR's
// branch before the PR merged into main, or without it); false when none is, null when GitHub cannot be
// read. `open` is the numbers of its open PRs whose head origin/<base> does not already hold: one whose
// head it holds has nothing left to bring there. `where` ({ repo, root }) reads another repo's GitHub repo
// and checkout in place of this one's.
export function blockerTruth(key, base, via = base, where = null) {
  const unread = { landed: null, onBase: null, open: [] };
  let repo, root;
  try { ({ repo, root } = where ?? { repo: E.ghRepo(), root: E.repoRoot() }); } catch { return unread; }
  const mine = prsNamingKey(repo, ['open', 'merged', 'closed'], key);
  if (!mine) return unread;
  const headOn = (p) => reaches(root, base, p.headRefOid);
  const open = mine.filter((p) => p.state === 'OPEN' && !headOn(p)).map((p) => p.number);
  const onBase = mine.some(headOn) || mergedOn(repo, root, mine.filter((p) => p.state === 'MERGED'), base, via);
  const landed = onBase === false ? !mine.some((p) => p.state === 'OPEN' || p.state === 'MERGED') : onBase;
  return { landed, onBase, open };
}

// The commit that put the last merged PR naming ticket `key` on the default branch: its own merge commit, or,
// where it merged into another branch and that commit never got there, the merge commit of the first
// promotion of that branch after it (a squash or a rebase). null where no merged PR names it, undefined
// where GitHub cannot be read or gives no such commit.
export function lastMergeOf(key) {
  let repo, root;
  try { repo = E.ghRepo(); root = E.repoRoot(); } catch { return undefined; }
  const merged = prsNamingKey(repo, ['merged'], key);
  if (!merged) return undefined;
  const byMerge = (a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt);
  const last = [...merged].sort(byMerge).pop(), main = ownDefault();
  if (!last) return null;
  if (last.baseRefName === main || reaches(root, main, last.mergeCommit?.oid)) return last.mergeCommit?.oid;
  return promotionsAfter(repo, last.baseRefName, main, last.mergedAt, 'number,mergedAt,mergeCommit')?.sort(byMerge)[0]?.mergeCommit?.oid;
}

// Whether commit `sha` is on origin/<base> in the checkout at `root`, by ancestry.
const reaches = (root, base, sha) => !!sha && spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', sha, `origin/${base}`], { stdio: 'ignore' }).status === 0;

// Whether any of `merged` (merged PRs) has its code on origin/<base>: true, false, or null when a
// promotion list GitHub cannot read leaves it unknown.
function mergedOn(repo, root, merged, base, via) {
  const git = (...a) => {
    const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
  };
  const held = (sha) => !!sha && git('cat-file', '-e', `${sha}^{commit}`).ok && E.baseHolds(git, `origin/${base}`, sha);
  if (merged.some((p) => p.baseRefName === base || reaches(root, base, p.mergeCommit?.oid))) return true;
  if (merged.some((p) => held(p.mergeCommit?.oid))) return true;
  let unread = false;
  for (const p of merged) {
    if (!p.baseRefName || !Date.parse(p.mergedAt)) continue;
    const promotions = promotionsAfter(repo, p.baseRefName, base, p.mergedAt);
    if (!promotions) { unread = true; continue; }
    if (promotions.length) return true;
    if (via === base || p.baseRefName === via) continue;
    const viaPromotions = promotionsAfter(repo, p.baseRefName, via, p.mergedAt, 'number,mergedAt,mergeCommit');
    if (!viaPromotions) { unread = true; continue; }
    if (viaPromotions.some((q) => reaches(root, base, q.mergeCommit?.oid))) return true;
  }
  return unread ? null : false;
}

// Where ticket `key`'s code waits when landedOn finds it merged only into another branch: { branch, pr,
// state }, `branch` the latest branch other than `base` a PR naming it merged into, and the open PR from
// that branch into `base` as `pr` (its number, null for none) and `state`: none, or as gate.mjs
// promotionStatus reads it, conflicting, red (with the failed checks as `failing`), draft or open; one from that branch merged into `base`
// after it is `merged`, its code on `base` already, whatever is open after it. null when no PR naming it merged
// elsewhere, or GitHub cannot be read.
export function unpromotedBase(key, base) {
  let repo;
  try { repo = E.ghRepo(); } catch { return null; }
  const prs = prsNamingKey(repo, ['merged'], key);
  if (!prs) return null;
  const away = prs.filter((p) => p.baseRefName && p.baseRefName !== base)
    .sort((a, b) => (Date.parse(b.mergedAt) || 0) - (Date.parse(a.mergedAt) || 0))[0];
  if (!away) return null;
  // A merged promotion is read first: a feature batch opens its next slice's promotion PR, from the same
  // branch into the same base, as soon as one merges, so an open one does not mean this code waits.
  const done = promotionsAfter(repo, away.baseRefName, base, away.mergedAt);
  if (!done) return null;
  if (done[0]) return { branch: away.baseRefName, pr: done[0].number, state: 'merged' };
  const p = promotionOpen(repo, away.baseRefName, base);
  if (p === undefined) return null;
  if (!p) return { branch: away.baseRefName, pr: null, state: 'none' };
  return { branch: away.baseRefName, pr: p.number, ...promotionStatus(p) };
}

// How a triaged ticket's blockers hold it in a batch holding `tickets`, on `base`: `held`, those in
// the batch not merged there, open in Jira or Done with a PR still to merge, released as they merge;
// `outside`, those in no batch, open or Done with their code not yet on `base`, lifted by the pass once
// each is both; `failed`, open ones that failed in the batch, which nothing releases; `merge`, open
// ones in no batch whose step only the person takes holds the merge (personStep 'merge'), or open ones in
// the batch parked as the person's step (personStepPark), which hold its merge, not its build, until
// each is Done; an open step carrying a §4 Person-input label (personStep 'build'), or one triage called
// needed to build (blockerHold 'build'), holds its build, as `held` in the batch and `outside` out of it. A ticket that is itself the person's step (labelPark) is
// held by nothing: no worker builds it.
// An open blocker in no batch is held as plan-batch holds it (blockerHold): the person's step and
// triage's call in blocker_needs, the one that holds more winning. One triage calls needed only to merge
// is in `merge` and in `gates`; one it calls not needed holds nothing, and is in `free` ({key, status,
// why}, a start-without-it call logged on admit) where §3 autopilot-judgement is yes, else in `ask`, a
// reason it stays out. One with neither a step nor a call is held in `outside`: triage.sh refuses a
// record missing a call for an open blocker, so only a record written before calls were asked for has one.
// With `freeOnBase` (a ticket admitted onto a feature base, admit --base), an open blocker in no batch
// whose code git already finds on `base` with no PR of it left open holds nothing, as the pass lifts such
// a hold (pass/parks.mjs, merged and on the base though not Done in Jira): it is in `onBase`. An epic is
// not read so, as the pass does not: each slice's promotion names it long before its last child lands.
export function holdsFor(rec, tickets, base, { freeOnBase = false } = {}) {
  const out = { held: [], outside: [], failed: [], merge: [], gates: [], free: [], ask: [], onBase: [] };
  const stepLabels = E.personStepLabels();
  const inputLabels = E.personInputLabels();
  if (labelPark(rec, stepLabels, inputLabels)) return out;
  const judgement = E.permission('autopilot-judgement') === 'yes';
  for (const b of Array.isArray(rec.blockers) ? rec.blockers : []) {
    const t = tickets[b.key];
    // A step has no code to land, so once Done it holds nothing, though it is still in the batch.
    // Triage calling it needed to build holds the build too, as for one in no batch (blockerHold).
    if (t && personStepPark(t)) { if (b.category !== 'done') out[blockerHold(b, rec, stepLabels, inputLabels)?.needs === 'build' ? 'held' : 'merge'].push(b.key); }
    else if (t) {
      if (b.category !== 'done') out[t.state === 'failed' ? 'failed' : 'held'].push(b.key);
      // Done in Jira, it is held while it has not merged its current work (batch-state.mjs holdThrough).
      else if (t.state !== 'failed' && !holdThrough(tickets, b.key)) out.held.push(b.key);
    } else if (b.category === 'done') { if (landedOn(b.key, base) !== true) out.outside.push(b.key); else if (freeOnBase) out.onBase.push(b.key); }
    else if (freeOnBase && openLanded(b, isEpic({ name: b.type }) ? null : blockerTruth(b.key, base))) out.onBase.push(b.key);
    else {
      const hold = blockerHold(b, rec, stepLabels, inputLabels);
      const status = b.category === 'indeterminate' ? 'in progress' : 'not started';
      if (!hold || hold.needs === 'build') out.outside.push(b.key);
      else if (hold.needs === 'merge') { out.merge.push(b.key); if (hold.by === 'triage') out.gates.push(b.key); }
      else if (judgement) out.free.push({ key: b.key, status, why: hold.why });
      else out.ask.push(`${rec.ticket ?? 'it'} is blocked by ${b.key} (${status}), which is not in this batch: add ${b.key} to the batch, or run /desk-admit ${rec.ticket ?? 'it'} again once ${b.key} is Done: triage found it is not needed (${hold.why}), but intake starts a ticket without its blocker only where §3 autopilot-judgement is yes`);
    }
  }
  return out;
}

// ---- the batch ---------------------------------------------------------------------------------
export { prOpen };
// Free for a standing batch: no queue, or a finished one (batches.mjs). queue.mjs init --standing checks
// the same under its lock.
const free = (q) => !q || finished(q);
// Why no ticket may join this batch now: 'base', 'session' (not handed over), or null. With `session`,
// the caller is the session that runs the batch, so not being handed over does not close it.
const closed = (b, session = false) => (!b || free(b) ? null : b.base ? 'base' : b.supervised !== true && !session ? 'session' : null);
// Whether this batch is one a session runs: live, on no base, and not handed to the supervisor.
const sessionRun = (b) => closed(b) === 'session';
// Where move-batch.mjs would move standing batch `b` on a base, or null: in a named batch, or with no slot.
const moveTo = (b) => {
  if (E.batchName() || !b?.base) return null;
  const s = slotFor(b);
  return s.why ? null : s.by === 'epic' ? `epic ${s.name}'s own slot` : `its own slot ${s.name}, named after its branch`;
};
// Why intake admits nothing into this batch now, or null.
const waitFor = (b) => ({
  base: () => `intake: admits nothing while batch ${b.batch ?? '?'} runs on base ${b.base}: its tickets merge there, and intake's go to the default branch${moveTo(b) ? `. Move it to ${moveTo(b)} to free the standing slot: node ${join(HERE, 'move-batch.mjs')}` : ''}`,
  session: () => `intake: admits nothing while batch ${b.batch ?? '?'} is not handed over (queue.mjs set-batch supervised=true): it joins that batch once it is`,
}[closed(b)]?.() ?? null);
// With its archived tickets behind the live ones, so a batch whose finished tickets were archived still counts them.
const readQueue = () => { const qf = E.queueFile(); return existsSync(qf) ? readQueueAt(qf) : null; };

const queueCmdIn = (env, args) => spawnSync(process.execPath, [join(HERE, 'queue.mjs'), ...args], { encoding: 'utf8', env });
const queueCmd = (...args) => queueCmdIn(process.env, args);
// /desk-admit --front for `key`, placed, in the batch `env` points queue.mjs at, as one line: a ticket whose
// worker has started or finished (`state`) has no place left in the spawn order, so it stays.
const toFrontIn = (env, key, state) => {
  if (['running', 'done', 'failed'].includes(state)) return `${key} not moved to the front: it is ${state}, so it has no place left in the spawn order`;
  const f = queueCmdIn(env, ['front', key, '--placed']);
  return f.status === 0 ? f.stdout.trim() : `${key} not moved to the front: ${lastLine(f)}`;
};
// The named batches that are live (listed, readable and not finished): feature batches, by name.
function liveFeatureBatches() {
  try { return listBatches().filter((b) => b.name && liveBatch(b.name)); } catch { return []; /* outside a repo there are none */ }
}
// Whether epic `key` has a feature batch listed, live or past its last promotion and not yet archived.
function epicBatchListed(key) {
  try { return listBatches().some((b) => b.name === key); } catch { return false; }
}
// What the report says of a ticket whose epic's feature batch is past its last promotion, or ''.
function epicFinishedNote(rec) {
  const f = promotedEpicBatch(rec);
  return f ? `: epic ${f.batch}'s feature batch has finished (its last promotion PR #${f.pr} merged), so it joins the standing batch` : '';
}
// Ticket `key` as live named batch `name` holds it, or null.
function liveFeatureTicket(name, key) {
  const b = liveFeatureBatches().find((x) => x.name === name);
  try { return b ? readQueueAt(b.queue).tickets?.[key] ?? null : null; } catch { return null; }
}
// Whether live named batch `name` is handed to the supervisor.
function handedOver(name) {
  const b = liveFeatureBatches().find((x) => x.name === name);
  try { return !!b && readQueueAt(b.queue).supervised === true; } catch { return false; }
}

// Whether register entry `e` keeps its ticket `key` out while it stands: one routed to another live
// batch. One routed to a batch a session runs waits only until that batch is handed over: then the next
// intake triages it again and joins it there, as the standing batch's own gate does. So does one an
// earlier intake recorded for its epic's handed-over feature batch without joining it. An epic's own
// entry, for its running feature batch, always stands; one another batch holds is kept out by
// belongsElsewhere.
const skipped = (e, key) => e?.outcome === 'elsewhere' && liveBatch(e.batch) && !(e.batch !== key && handedOver(e.batch));

// ---- one run -----------------------------------------------------------------------------------
export function runIntake({ state = E.stateDir(), force = false, now = new Date() } = {}) {
  const query = intakeQuery();
  if (!query) return { ran: false, lines: [] };
  mkdirSync(state, { recursive: true });
  const reg = readIntake(state);
  if (!force && reg.last_run && now - Date.parse(reg.last_run) < INTAKE_EVERY_MS) return { ran: false, lines: [] };
  return withLock(state, () => intake({ state, query, reg, now }));
}

// One intake at a time, by hand or not: two would triage, and admit, the same ticket twice. Taken
// exclusively (dir-lock.mjs tryLockFile), so of two intakes starting together only one runs. With
// `waitMs`, a held lock is waited for that long before giving up, `onWait(holder pid)` called once
// as the wait starts.
async function withLock(state, fn, { waitMs = 0, onWait } = {}) {
  const lockFile = join(state, 'intake.lock');
  const until = Date.now() + waitMs;
  let got = tryLockFile(lockFile);
  if (got !== true && waitMs > 0) onWait?.(got);
  while (got !== true && Date.now() < until) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((res) => { setTimeout(res, LOCK_POLL_MS); });
    got = tryLockFile(lockFile);
  }
  if (got !== true) return { ran: false, lines: [`intake: skipped, another intake is running (pid ${got ?? '?'})`] };
  try { return await fn(); }
  finally { unlockFile(lockFile); }
}

// Blockers first: each round takes the tickets none of the rest still blocks (a cycle goes last, as found).
function blockersFirst(recs) {
  const order = [];
  for (let rest = Object.keys(recs); rest.length;) {
    const ready = rest.filter((k) => !openBlockers(recs[k]).some((b) => b !== k && rest.includes(b)));
    const take = ready.length ? ready : rest;
    order.push(...take);
    rest = rest.filter((k) => !take.includes(k));
  }
  return order;
}

// What one triage.sh run `t` ({status, stdout, stderr, error}) left for `key`: its record, or why there
// is none. Exit 3 is a usage limit (`limit`, {resets: its reset time as said, or null}), said as triage's
// own USAGE LIMIT line words it, less its key and log path.
// Exit 4 is a ticket a rule settled before any model call (triage-rules.mjs): `rule`, its rules record
// ({verdict: route | refuse | hold, why, until, repo}).
// `held` is what stops the repo's coding route running any triage (triage-hold.mjs), no fault of the ticket's.
// `calls` is the model calls triage.sh counted however it exited ($DESK_STATE/triage/<KEY>.calls), or null.
function triageOutcome(key, state, t) {
  return { ...triageLeft(key, state, t), calls: callsLeft(state, key) };
}
function triageLeft(key, state, t) {
  const rec = t.status === 0 ? readJson(join(state, 'triage', `${key}.json`), null) : null;
  if (rec) return triageUnfinished(state, key) ? { why: 'triage left unverified evidence' } : { rec };
  if (t.status === RULES_EXIT) {
    const rule = readJson(rulesPath(state, key), null);
    if (['route', 'refuse', 'hold'].includes(rule?.verdict)) return { rule };
    return { why: `triage said a rule settled it but left no readable rules record at ${rulesPath(state, key)}` };
  }
  if (t.status === 3) {
    const line = (t.stderr ?? '').split('\n').find((s) => s.startsWith('USAGE LIMIT: ')) ?? '';
    const said = line.replace(/^USAGE LIMIT: \S+ /, '').replace(/ \(log: .*\)$/, '');
    return { why: said || 'triage stopped at the usage limit', limit: { resets: /, which resets at (.+)$/.exec(said)?.[1] ?? null } };
  }
  if (t.status === 0) return { why: 'triage wrote no record' };
  const failed = (t.stderr ?? '').split('\n').filter((l) => l.startsWith('FAIL:')).pop() || lastLine(t);
  const held = holdIn(failed, E.repoStateOf(state));
  return held ? { why: holdText(held), held } : { why: `triage failed: ${failed}` };
}
// `env` for an admission's triage (triage-rules.mjs): DESK_TRIAGE_ADMISSION lets a rule settle the ticket
// with no model call (exit 4), which only an admission can act on, never a session's plan or an epic's
// children, which need a record; DESK_TRIAGE_PEERS, the keys of this admission, whose blockers among them
// are waited for here, so no rule holds a ticket on one. With `fills` (a by-hand admission, which runs
// fillTicket on what triage drafted), DESK_TRIAGE_FILLS leaves the lint findings it fills to the model
// (`criteria` where a Jira ticket's missing criteria are one of them, admit --draft-criteria);
// elsewhere nothing fills them, so a rule refuses on them before any model call. With `base` (admit
// --base's branch, or the base of the batch admit --into names), DESK_TRIAGE_BASE is the branch a
// blocker's landing is read on. With `free` too (admit --base), DESK_TRIAGE_FREE_ON_BASE frees an open
// blocker whose code is already there, as joinFeature's holdsFor does with freeOnBase.
const withPeers = (env, keys, { fills = false, base = null, free = false } = {}) => {
  const out = { ...env, DESK_TRIAGE_ADMISSION: '1', DESK_TRIAGE_PEERS: [...keys].join(',') };
  if (fills) out.DESK_TRIAGE_FILLS = fills === 'criteria' ? 'criteria' : '1';
  else delete out.DESK_TRIAGE_FILLS;
  if (base) out.DESK_TRIAGE_BASE = base;
  else delete out.DESK_TRIAGE_BASE;
  if (base && free) out.DESK_TRIAGE_FREE_ON_BASE = '1';
  else delete out.DESK_TRIAGE_FREE_ON_BASE;
  return out;
};
// The base of live named batch `name`, as joinFeature reads it (the default branch where its queue names
// none), or null where it is not live or its queue cannot be read.
function featureBase(name) {
  const b = name ? liveFeatureBatches().find((x) => x.name === name) : null;
  try { return b ? readQueueAt(b.queue).base ?? (E.configValue('default-branch') || 'main') : null; } catch { return null; }
}
// Run triage.sh for one ticket, in the batch `env` names, and wait for it.
const triage = (key, state, env = process.env) =>
  triageOutcome(key, state, spawnSync(join(HERE, 'triage.sh'), [key], { encoding: 'utf8', env, maxBuffer: 64 << 20 }));
// The same, run beside others: a promise of its outcome.
const triageLater = (key, state, env = process.env) => triageRun(key, env).then((r) => triageOutcome(key, state, r));
// How many model calls a triage outcome made, as every admission logs it: a rule's none, else as
// modelCallsOf reads its record and the count triage.sh left (`calls`); null for a failed one that left none.
export const modelCalls = (t) => (t?.rule ? 0 : modelCallsOf(t?.rec, t?.calls));
export const callsLine = (key, t) => {
  const n = modelCalls(t);
  return `triage: ${key} made ${n == null ? 'an unknown number of' : n} model call${n === 1 ? '' : 's'}${t?.rule ? ` (settled by rule: ${t.rule.verdict})` : ''}`;
};
// An epic's admission in all: its own triage `t`, then what starting its feature batch `s` called
// (startEpic's model_calls: each child's triage and the plan draft).
export const epicCallsLine = (key, t, s) => {
  const own = modelCalls(t);
  const start = Number.isInteger(s?.model_calls) ? s.model_calls : 0;
  const n = own == null ? null : own + start;
  return `triage: epic ${key}'s admission made ${n == null ? `an unknown number of model calls (${start} starting its feature batch)` : `${n} model call${n === 1 ? '' : 's'} (${start} starting its feature batch)`}`;
};
// What a rule's verdict does with ticket `key` (triageOutcome's `rule`), admitted `by`: a route is admitted
// into its repo there (desk-env admitInRepo) -> {routed: text} or {refuse: why}; a refusal -> {refuse: why};
// a hold -> {hold: [blocker keys], base, text}. A route whose repo's intake was running -> {busy: why}: nothing
// refused it, so it is tried again.
function ruleSettles(key, rule, by, untilRelease = false, approvedLaneC = false) {
  if (rule.verdict === 'route') {
    const p = { repository: rule.repository, ...rule.repo };
    const h = E.admitInRepo(p, key, { by, untilRelease, approvedLaneC });
    if (h.ok) return { routed: `routed to ${p.ghRepo} by its Repository field: ${h.line}` };
    if (h.busy) return { busy: `routed to ${p.ghRepo} by its Repository field, but its intake is running (${h.why})` };
    return { refuse: `${rule.why}, so it runs there, but it was not admitted there: ${h.why}. Admit it there: ${h.cmd}` };
  }
  if (rule.verdict === 'hold') return { hold: Array.isArray(rule.until) ? rule.until : [], base: rule.base ?? null, text: rule.why };
  return { refuse: rule.why };
}

// The Jira status category of `key` (new, indeterminate or done), or null when it cannot be read.
function jiraCategory(key) {
  const r = spawnSync('desk-jira', ['get', key, '--json'], { encoding: 'utf8', env: process.env, maxBuffer: 16 << 20 });
  try { return r.status === 0 ? JSON.parse(r.stdout)?.fields?.status?.statusCategory?.key ?? null : null; } catch { return null; }
}
// The typed condition a `held` register entry waits on, checked in code with no model call: each blocker
// in its `until` Done in Jira with its code on `base` (landedOn). -> {holds: true, why} while one is open,
// Done but not landed, or cannot be read (checked again by the next intake); {holds: false} once each has
// landed, when the ticket is triaged again. An epic is never transitioned to Done (its close-out is the
// orchestrator's), so one not Done whose batch recorded its epic PR merged (batches.mjs epicMerged) has
// landed, as the pass's outside holds read it. `category`, `landed` and `epic` are read once a blocker per run.
export function holdStill(entry, base, { category = jiraCategory, landed = (k, b) => landedOn(k, b), epic = (k) => epicMerged(k) } = {}) {
  const waits = [];
  for (const k of Array.isArray(entry?.until) ? entry.until : []) {
    const c = category(k);
    if (c == null) { waits.push(`${k}'s Jira status cannot be read`); continue; }
    if (c !== 'done') { if (!epic(k)) waits.push(`${k} is not done`); continue; }
    const l = landed(k, base);
    if (l === null) waits.push(`whether ${k} has landed on ${base} cannot be read`);
    else if (l === false) waits.push(`${k} is done but not on ${base} yet`);
  }
  return waits.length ? { holds: true, why: waits.join('; ') } : { holds: false };
}
// The base a `held` entry's hold is read on: its own `base`, else `standing`. One held to join a feature
// batch (settle's `batch`) reads `standing` once that batch is no longer among `live` (a Set of names),
// so a batch that finished first never leaves it held on a base nothing syncs any more.
export const holdBase = (entry, standing, live) => ((entry?.batch && !live.has(entry.batch)) ? null : entry?.base) ?? standing;
// holdStill with each blocker's reads made once (`cache`, a Map kept for one run).
const cachedReads = (cache = new Map()) => {
  const once = (tag, f) => (...a) => { const id = `${tag}:${a.join('@')}`; if (!cache.has(id)) cache.set(id, f(...a)); return cache.get(id); };
  return { category: once('c', jiraCategory), landed: once('l', (k, b) => landedOn(k, b)), epic: once('e', (k) => epicMerged(k)) };
};

// How many triages /desk-admit runs at once: config §3b "Triage concurrency" (a whole number, 0 read as
// 1, else TRIAGE_DEFAULT), at most the machine profile's worker cap, and 1 while the spawn gate or usage
// pacing would hold a worker's start, paced on the login these triages run on. -> {k, why}, `why` saying
// what brought a higher setting down to 1, else null.
export function triageConcurrency({ raw = E.configValue('triage-concurrency'), machine = machineCap(), avail = () => E.availableGiB(),
  gate = () => E.spawnGate(), pace = () => usagePace({ usage: triageUsage() }) } = {}) {
  const v = String(raw ?? '').trim();
  const k = Math.min(/^\d+$/.test(v) ? Math.max(1, Number(v)) : TRIAGE_DEFAULT, machine == null ? Infinity : Math.max(1, machine));
  if (k === 1) return { k, why: null };
  const g = gate();
  const a = avail();
  if (g.start > 0 && a < g.start) return { k: 1, why: `available memory ${a.toFixed(1)}G is under the ${g.start}G spawn gate` };
  const p = pace();
  if (p.hold) return { k: 1, why: p.line };
  return { k, why: null };
}
// What the person does next about a triage that left no record.
const triageAgain = (t, key) => (t.held ? `${t.held.fix}. Then run /desk-admit ${key} again` : t.limit ? `run /desk-admit ${key} again once the limit lifts` : `fix it and run /desk-admit ${key} again`);

// The one line for the tickets `keys` a route that cannot run triage leaves untriaged.
const heldLine = (keys, held) => `intake: ${keys.length} ticket(s) not triaged (${keys.join(', ')}): ${holdText(held)}. ${held.fix}. The next intake tries again`;

// Every reason a triaged ticket stays out of this batch, given its holds (holdsFor): [] admits it. A
// blocker that failed in the batch leaves nothing to release the ticket.
function reasonsAgainst(rec, holds, laneC = null) {
  const reasons = intakeReasons(rec, laneC);
  for (const b of holds.failed) reasons.push(`blocked by ${b}, which failed in the batch: requeue or drop it, or settle the link`);
  reasons.push(...holds.ask);
  // A ticket refused as already covered puts its one question wherever it is refused (standing intake and
  // a feature batch's join as well as by hand), so the refusal is never left with nothing to answer. Only
  // where coverage is one of its reasons: the person's own step (labelPark) is never refused on it.
  const covered = coveredRefusal(rec);
  if (covered && reasons.includes(coveredWhy(covered))) askCovered(E.stateDir(), rec.ticket, covered, Date.now(), { approvedLaneC: !!laneC?.asked });
  return reasons;
}

// A standing batch for intake's tickets, replacing the finished one found (or none): its name, or why not.
// queue.mjs re-checks under its lock that the queue is still the one found free, and hands the new
// batch to the supervisor in the same write.
function startStanding(cur, now) {
  const name = `standing-${now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}`;
  const init = queueCmd('init', name, '--standing', '--if-batch', cur ? String(cur.batch) : 'none');
  return init.status === 0 ? { name } : { why: lastLine(init) };
}

// queue.mjs admit's arguments for a ticket's holds (holdsFor).
const holdArgs = ({ held, outside, merge = [] }) => [...(held.length ? ['--hold', held.join(',')] : []), ...(outside.length ? ['--hold-outside', outside.join(',')] : []),
  ...(merge.length ? ['--hold-merge', merge.join(',')] : [])];
// Admit one ticket that passed, held behind its blockers (holdsFor) in the same write, so no pass sees
// it runnable first: {held, outside, merge}, or why queue.mjs refused. One whose design no worker can
// read is admitted parked on it, its holds kept for when it is requeued (queue.mjs admit). With
// `untilRelease`, that write also holds it until queue.mjs release: `onRelease` says it did.
// `approved` is the approval line a lane C one is admitted on.
function admitHeld(key, holds, by, untilRelease = false, approved = null) {
  const a = queueCmd('admit', key, '--by', by, ...holdArgs(holds), ...releaseArgs(untilRelease), ...approvedArgs(approved));
  return a.status === 0 ? { held: holds.held, outside: holds.outside, merge: holds.merge, gates: holds.gates, free: holds.free, runs: runsOf(a), onRelease: onRelease(a) } : { why: lastLine(a) };
}
const releaseArgs = (untilRelease) => (untilRelease ? ['--until-release'] : []);
const approvedArgs = (line) => (line ? ['--approved-lane-c', line] : []);
const onRelease = (a) => String(a.stdout ?? '').includes(': held until queue.mjs release ');
// What an --until-release admit says of a ticket already in a batch as `t`: its record is left as it is,
// so one there with no such hold is named, never taken for held.
const holdKept = (key, t) => (capacityHold(t) ? `, still held until queue.mjs release ${key}`
  : `, and is not held until a release, as it was already there: nothing was changed. While it is queued or triaged, queue.mjs hold ${key} --for "<why>" holds it`);
// Where queue.mjs admit placed the ticket, as its line ends in a batch whose workers run in the cloud
// (`runs: cloud`, or `runs: local — <why>`), so the admit says it as the batch plan does; else null.
const runsOf = (a) => /; (runs: .*?)(?: — its own Jira blockers \(.*)?$/.exec(String(a.stdout ?? '').trim().split('\n').pop() ?? '')?.[1] ?? null;
// The register entry for an epic whose feature batch was started, so intake never takes it again.
const epicEntry = (s, by, now) => ({ at: now.toISOString(), outcome: 'admitted', batch: s.batch,
  text: `feature batch ${s.batch} started, ${s.children.length} ${s.children.length === 1 ? 'child' : 'children'} held behind its plan, by ${by}` });
function noteEpic(state, key, s, by, now) {
  const reg = readIntake(state);
  reg.tickets[key] = epicEntry(s, by, now);
  writeIntake(state, reg);
}
const laneSize = (rec) => `lane ${rec.lane ?? '?'}${rec.size ? `, size ${rec.size}` : ''}${rec.verify_only ? ', verify-only' : ''}`;
// What the admit line says of a lane C ticket admitted on the person's approval line, or ''.
const approvedText = (line) => (line ? `, approved for a debugging worker with a $${APPROVED_LANE_C_USD} cap` : '');
// How an admitted ticket is held, from its placement's {held, outside, merge, gates, free, base}.
// `refused`, blockers this call did not admit, are named as such.
const heldText = ({ held = [], outside = [], merge = [], gates = [], free = [], onBase = [], base = null, onRelease = false }, refused = new Set()) => {
  const steps = merge.filter((k) => !gates.includes(k));
  const done = (ks) => `${ks.join(', ')}${ks === steps ? ` (${ks.length === 1 ? "a person's step" : 'steps a person takes'})` : ''} ${ks.length === 1 ? 'is' : 'are'} Done`;
  return `${onRelease ? ', held until its release' : ''}${held.length ? `, held behind ${held.join(', ')}` : ''}${outside.length
    ? `, waiting for ${outside.map((k) => (refused.has(k) ? `${k} (not admitted in this call)` : k)).join(', ')}, outside the batch, until ${outside.length === 1 ? 'it is' : 'each is'} Done and on ${base ?? 'its base'}` : ''}${steps.length
    ? `, built now and merged only once ${done(steps)}` : ''}${gates.length
    ? `, built now and merged only once ${done(gates)}, which triage found it needs only to merge` : ''}${free.length
    ? `, started without ${free.map((f) => f.key).join(', ')}, outside the batch, which triage found it does not need` : ''}${onBase.length
    ? `, not held behind ${onBase.join(', ')}, whose code is already on ${base ?? 'its base'}` : ''}`;
};

// A link to the ticket's own epic, which ticket-facts.mjs left out of its blockers, as the admit line says it.
const ownEpicText = (rec) => (rec.own_epic_blockers?.length
  ? `; linked as blocked by its own epic ${rec.own_epic_blockers.join(', ')}, which is Done only once its children are: the link is ignored` : '');

// Logs each call the triage record took on its recommendation to the decision log in `state`, the
// state of the batch the ticket joined, for the check-in digest, with a start-without-it call for each
// blocker in no batch triage found not needed (holdsFor's `free`): ", took N call(s) …", or ''.
function logTaken(key, rec, state, free = []) {
  const taken = [...triageCalls(rec).taken, ...(free ?? []).map((f) => startWithout(key, f.key, f.status, f.why))];
  if (!taken.length) return '';
  let repo = null;
  try { repo = E.ghRepo(); } catch { /* outside a repo: logged without one */ }
  appendDecisions(taken.map((decision) => decisionEntry({ decision, ticket: key, run: 'triage', repo, source: 'triage' })), state);
  return `, took ${taken.length} call(s) on triage's recommendation (logged)`;
}

// An issue (a search result or a get) whose status category is done: its status name, or null.
const doneInSearch = (issue) => (issue?.fields?.status?.statusCategory?.key === 'done' ? String(issue.fields.status.name || 'Done') : null);
// What Jira says of the ticket before any triage: `done`, its status name when its status category is
// done, else null, and `blockers`, its Blocks links (blockersFact), which order the triages. Only a
// tracker key is read, and a read that fails is neither: triage reads the ticket and reports it.
// `issue` is the read itself, for expediteOf.
function readJira(key) {
  const none = { done: null, blockers: [], epic: false, issue: null };
  const issue = jiraIssue(key);
  if (!issue) return none;
  try { return { done: doneInSearch(issue), blockers: blockersFact(issue), epic: isEpic(issue.fields?.issuetype), issue }; } catch { return none; }
}
// The ticket as `desk-jira get --json` reads it: -> the issue, or null for a key that is not the
// tracker's or a read that fails.
function jiraIssue(key) {
  const k = E.ticketKind(key);
  if (!k.ok || k.kind !== 'tracker') return null;
  const r = spawnSync('desk-jira', ['get', key, '--json'], { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// Whether `path` is on origin's `base`, as the passes fetch it.
const onBase = (base, path) => spawnSync('git', ['-C', E.repoRoot(), 'cat-file', '-e', `origin/${base}:${path}`], { stdio: 'ignore' }).status === 0;
// The running batch on another base that has files the ticket names and its own base `own` lacks: one
// such batch is where it joins, {route, supervised, why}; two are a question, {reasons}; none, null.
function baseRoute(key, rec, own) {
  const files = [...new Set((rec.files_in_scope ?? []).map(String).filter(Boolean))];
  let missing;
  try { missing = files.filter((f) => !onBase(own, f)); } catch { return null; /* outside a repo there are no bases */ }
  if (!missing.length) return null;
  const hits = liveFeatureBatches().flatMap((b) => {
    let bq;
    try { bq = readQueueAt(b.queue); } catch { return []; }
    const on = bq.base && bq.base !== own ? missing.filter((f) => onBase(bq.base, f)) : [];
    return on.length ? [{ name: b.name, base: bq.base, on, supervised: bq.supervised === true }] : [];
  });
  const where = (h) => `batch ${h.name}'s base ${h.base}`;
  if (hits.length > 1) return { reasons: [`it names files not on ${own} that are on ${hits.map((h) => `${where(h)} (${h.on.join(', ')})`).join(' and on ')}: say which batch it joins`] };
  const h = hits[0];
  return h ? { route: h.name, batch: h.name, supervised: h.supervised, why: `${key} names ${h.on.join(', ')}, which ${h.on.length === 1 ? 'is' : 'are'} on ${where(h)} and not on ${own}: it joins that batch` } : null;
}
// The other live batch holding a blocker of the ticket that has not merged or failed there: one such
// batch is where it joins, so it waits on the blocker where the blocker's code lands, {route,
// supervised, why}; two are a question, {reasons}; none, null.
function blockerRoute(key, rec) {
  const keys = (Array.isArray(rec.blockers) ? rec.blockers : []).map((b) => b.key);
  if (!keys.length) return null;
  const own = resolvePath(E.queueFile());
  const hits = liveFeatureBatches().filter((b) => resolvePath(b.queue) !== own).flatMap((b) => {
    let bq;
    try { bq = readQueueAt(b.queue); } catch { return []; }
    // One merged once and gone round again there has not merged its current work (mergedCurrent).
    const on = keys.filter((k) => bq.tickets?.[k] && !mergedCurrent(bq.tickets, k) && bq.tickets[k].state !== 'failed');
    return on.length ? [{ name: b.name, on, supervised: bq.supervised === true }] : [];
  });
  if (hits.length > 1) return { reasons: [`it is blocked by ${hits.map((h) => `${h.on.join(', ')} in batch ${h.name}`).join(' and by ')}: say which batch it joins`] };
  const h = hits[0];
  return h ? { route: h.name, batch: h.name, supervised: h.supervised, why: `${key} is blocked by ${h.on.join(', ')}, in batch ${h.name}: it joins that batch` } : null;
}

// Whether the other named batch holding `key` (belongsElsewhere's `held`) is where an admit would place
// it, as its triage record there says: its epic's feature batch, or the batch its files or blockers
// route it to from the standing queue `own`.
function placedThere(key, held, own) {
  if (!held.name) return false;
  const rec = readJson(join(held.state, 'triage', `${key}.json`), null);
  if (!rec) return false;
  if (rec.epic?.key === held.name) return true;
  const base = own?.base ?? (E.configValue('default-branch') || 'main');
  return (baseRoute(key, rec, base) ?? blockerRoute(key, rec))?.route === held.name;
}

// One triaged ticket into the batch, both paths: the queue read again whole (triage took minutes, and a
// session may have started its own batch meanwhile), the batch gate, the ticket's checks, a standing
// batch started where none is live, then the admit. Returns the one thing that happened:
// {unreadable}, {closed, cur}, {elsewhere}, {reasons}, {startFailed}, {admitFailed}, or {batch, base, held, outside, started}.
// Without mayStart, a free batch is closed as 'free' rather than replaced.
// With `session`, the caller is the session that runs the batch, so a batch not handed over is open to it.
// With `bySession` (a repo whose §3b Batches run by is `session`), no standing batch is started, since no
// supervisor would run it: the session that runs the batch (`session`) joins a finished one, and any
// other caller is refused ('unrun'). A ticket routed to another live batch goes there as before.
// `laneC` is a by-hand admit's approvalFor.
function placeOne(key, rec, { started, by, now, mayStart = true, session = false, bySession = false, untilRelease = false, laneC = null }) {
  let cur;
  try { cur = readQueue(); } catch (e) { return { unreadable: `the queue at ${E.queueFile()} cannot be read (${e.message})` }; }
  if (closed(cur, session)) return { closed: closed(cur, session), cur };
  const away = belongsElsewhere(key, rec, E.queueFile());
  if (away) return { elsewhere: away };
  const base = cur?.base ?? (E.configValue('default-branch') || 'main');
  const route = baseRoute(key, rec, base) ?? blockerRoute(key, rec);
  if (route?.reasons) return { reasons: route.reasons };
  if (route) return { elsewhere: route };
  // A new batch keeps none of a finished one's tickets, so every open blocker is then outside it.
  const joinFinished = bySession && session && !!cur;
  const startNew = !started && free(cur) && !joinFinished;
  if (startNew && bySession) return { closed: 'unrun', cur };
  if (startNew && !mayStart) return { closed: 'free', cur };
  const holds = holdsFor(rec, startNew ? {} : cur?.tickets ?? {}, base);
  const reasons = reasonsAgainst(rec, holds, laneC);
  if (reasons.length) return { reasons };
  const dead = deadWait(key, rec, { stateDir: E.stateDir(), batch: E.batchName(), q: startNew ? null : cur, keys: holdKeys(holds), outside: holds.outside, base });
  if (dead?.send) return { dead: dead.line };
  let batch = cur?.batch;
  if (startNew) {
    const st = startStanding(cur, now);
    if (!st.name) return { startFailed: st.why };
    batch = started = st.name;
  }
  const approved = approvedLine(rec, laneC);
  const a = admitHeld(key, holds, by, untilRelease, approved);
  const deadNote = dead?.line ?? null;
  return a.held ? { batch, base, approved, onRelease: a.onRelease, held: a.held, outside: a.outside, merge: a.merge, gates: a.gates, free: a.free, runs: a.runs, started: startNew ? started : null, note: epicFinishedNote(rec), sessionRun: !startNew && (sessionRun(cur) || joinFinished), deadNote } : { admitFailed: a.why, started: startNew ? started : null, deadNote };
}

// Records in the register what this run's search `found` and did not admit (`refused`, above). `whys` has
// the reason of each ticket this run left with no entry written, or with an older one; any other's is its
// entry's. One already in the queue `q` or in another batch, done, or admitted was not refused.
function noteRefused({ state, reg, now, found, q, whys }) {
  const tickets = {};
  for (const { key } of found.filter((i) => !doneInSearch(i))) {
    const e = reg.tickets[key], why = whys.get(key);
    if (q?.tickets?.[key] || ['admitted', 'done'].includes(e?.outcome) || !(why || e)) continue;
    if (!why && belongsElsewhere(key, null, E.queueFile())?.held) continue;
    tickets[key] = { outcome: e?.outcome ?? null, text: why ?? e.text ?? null };
  }
  reg.refused = { at: now.toISOString(), tickets };
  writeIntake(state, reg);
}

async function intake({ state, query, reg, now }) {
  const lines = [];
  const admitted = [];
  const handed = [];
  const done = (extra = {}) => ({ ran: true, lines, admitted, handed, ...extra });
  reg.last_run = now.toISOString();
  writeIntake(state, reg);

  const perm = E.permission('autopilot-workers');
  if (perm !== 'yes') {
    lines.push(`intake: admits nothing: standing intake needs config §3 ${E.permissionKey('autopilot-workers')} to be "yes" (it is "${perm}")`);
    return done();
  }

  let q;
  try { q = readQueue(); } catch (e) { lines.push(`intake: admits nothing: the queue at ${E.queueFile()} cannot be read (${e.message})`); return done(); }
  // A batch a session is still planning is the session's: intake joins it once it is handed over.
  if (waitFor(q)) { lines.push(waitFor(q)); return done(); }

  const r = spawnSync('desk-jira', ['search', query, String(SEARCH_MAX), '--json'], { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 });
  let found;
  try {
    if (r.status !== 0) throw new Error(lastLine(r));
    found = (JSON.parse(r.stdout).issues ?? []).filter((i) => typeof i?.key === 'string');
  } catch (e) {
    lines.push(`intake: admits nothing: the Jira search failed (${e.message}); the next intake tries again`);
    // Not a run that counts: the next tick searches again rather than waiting out the interval.
    reg.last_run = null;
    writeIntake(state, reg);
    return done();
  }
  // One page: a full one may hide matches past it, so every report says so rather than none.
  if (found.length >= SEARCH_MAX) lines.push(`intake: the search returned its limit of ${SEARCH_MAX} tickets: matches past them are not seen while these still match, so narrow the query`);
  const hand = handTo({ state, reg, now, handed, lines });
  // Why each ticket left with no entry of this run's was not admitted, for noteRefused.
  const whys = new Map();
  const end = (extra) => { noteRefused({ state, reg, now, found, q, whys }); return done(extra); };
  // A ticket another batch holds is that batch's: never triaged, admitted or handed on here. One skipped
  // for its epic's feature batch is skipped while that batch is live and not handed over. One that cannot be checked, because
  // another batch's queue cannot be read, waits for the next intake and is said to.
  const unchecked = new Map();
  const away = (k) => { const a = belongsElsewhere(k, null, E.queueFile()); if (a?.unreadable) { unchecked.set(k, a.why); whys.set(k, a.why); } return a; };
  const isNew = (k) => E.SAFE_ID.test(k) && !q?.tickets?.[k] && !['admitted', 'handed'].includes(reg.tickets[k]?.outcome)
    && !skipped(reg.tickets[k], k) && !away(k);
  // A feature batch whose start was cut off is discarded, and its epic handed on rather than started
  // again into the same timeout. A cut-off --base start names no epic to hand on: its batch is handed to
  // the supervisor with the ticket it holds, or removed with none, and that is said.
  for (const a of clearAbandoned()) { if (a.epic) hand(a.batch, `an epic, and ${a.text}`); else lines.push(`intake: ${a.text}`); }
  // A ticket the search shows done, an epic included, is neither triaged nor admitted, and is said
  // once; one reopened since is taken as any other.
  const open = [];
  for (const i of found.filter((x) => isNew(x.key))) {
    if (!doneInSearch(i)) {
      // One the person dropped as already covered is left out until it is edited, said once.
      const drop = droppedWhy(state, i.key, { labels: i.fields?.labels, updatedOf: () => jiraIssue(i.key)?.fields?.updated ?? null });
      if (drop) {
        if (reg.tickets[i.key]?.outcome !== 'dropped') {
          reg.tickets[i.key] = { at: now.toISOString(), outcome: 'dropped', text: drop };
          writeIntake(state, reg);
          lines.push(`intake: ${i.key} not triaged: ${drop}`);
        }
        continue;
      }
      // Another person's open PR for it is theirs to finish: handed to the digest, never triaged here.
      // One their merged PR already did is said once, as a done one is below.
      if (reg.tickets[i.key]?.outcome === 'done' && reg.tickets[i.key].theirs) continue;
      const prs = othersPrs(i.key);
      if (prs == null) {
        whys.set(i.key, 'whether another person already has a PR for it could not be read');
        lines.push(`intake: ${i.key} not admitted: ${whys.get(i.key)}; the next intake tries again`);
        continue;
      }
      const theirs = othersWork(prs);
      if (theirs?.refuse) { hand(i.key, theirs.refuse); continue; }
      if (theirs?.done) {
        reg.tickets[i.key] = { at: now.toISOString(), outcome: 'done', theirs: true, text: `${theirs.done}: nothing triaged or admitted` };
        writeIntake(state, reg);
        lines.push(`intake: ${i.key} ${reg.tickets[i.key].text}`);
        continue;
      }
      open.push(i); continue;
    }
    if (reg.tickets[i.key]?.outcome === 'done') continue;
    const text = `already done in Jira (${doneInSearch(i)}): nothing triaged or admitted`;
    reg.tickets[i.key] = { at: now.toISOString(), outcome: 'done', text };
    writeIntake(state, reg);
    lines.push(`intake: ${i.key} ${text}`);
  }
  // One a rule held is checked on its typed condition in code (holdStill): while it still holds the ticket
  // is neither triaged nor counted against a run's triages or its epic, and once it clears it is triaged
  // again as any other.
  const reads = cachedReads();
  const heldBase = q?.base ?? E.configValue('default-branch') ?? 'main';
  const stillHeld = new Set();
  const live = new Set(liveFeatureBatches().map((b) => b.name));
  for (const i of open) {
    const e = reg.tickets[i.key];
    if (e?.outcome !== 'held') continue;
    const h = holdStill(e, holdBase(e, heldBase, live), reads);
    if (!h.holds) continue;
    stillHeld.add(i.key);
    whys.set(i.key, `still held: ${h.why}`);
    lines.push(`intake: ${i.key} still held: ${h.why}; no triage, no model call`);
  }
  // An epic is a feature batch's, never a worker's: one a run has its batch started, and its plan
  // drafted and left for the person, beside the standing batch and any other epic's.
  const epicKeys = open.filter((x) => isEpic(x.fields?.issuetype)).map((x) => x.key);
  let epicsTried = 0;
  const routeHeld = [];
  let held = null;
  for (const key of epicKeys) {
    if (stillHeld.has(key)) continue;
    if (epicBatchListed(key)) {
      const text = liveBatch(key) ? `an epic, and its feature batch ${key} is already running: its children join that batch`
        : `an epic, and its feature batch ${key} is past its last promotion, waiting to be archived: its children join the standing batch`;
      reg.tickets[key] = { at: now.toISOString(), outcome: 'elsewhere', batch: key, text };
      writeIntake(state, reg);
      lines.push(`intake: ${key} not admitted: ${text}`);
      continue;
    }
    if (epicsTried > 0) {
      whys.set(key, "waits for the next intake: one epic's feature batch is started a run");
      lines.push(`intake: epic ${key} ${whys.get(key)}`);
      continue;
    }
    epicsTried += 1;
    const t = triage(key, state, withPeers(process.env, [key]));
    if (t.held) { held = t.held; routeHeld.push(key); continue; }
    lines.push(callsLine(key, t));
    if (t.rule) { ruleSettle(key, t.rule, { state, reg, now, by: 'intake', lines, hand, whys }); continue; }
    if (!t.rec) { whys.set(key, t.why); lines.push(`intake: epic ${key} not admitted: ${t.why}; the next intake tries again`); continue; }
    const s = await startEpic(key, t.rec, { by: 'intake' });
    lines.push(epicCallsLine(key, t, s));
    if (s.why) { hand(key, `an epic, and its feature batch was not started: ${s.why}`); continue; }
    reg.tickets[key] = epicEntry(s, 'intake', now);
    writeIntake(state, reg);
    lines.push(...s.lines.map((l) => `intake: ${l}`));
  }
  // Asked again: a child of an epic started above now belongs to that epic's feature batch.
  const fresh = open.filter((i) => !epicKeys.includes(i.key) && !stillHeld.has(i.key) && isNew(i.key)).map((i) => i.key);
  for (const why of unchecked.values()) lines.push(`intake: not admitted: ${why}; the next intake tries again`);
  const sayHeld = () => {
    if (!held) return;
    for (const key of routeHeld) whys.set(key, holdText(held));
    lines.push(heldLine(routeHeld, held));
  };
  if (!fresh.length) { sayHeld(); return end(); }
  const triageNow = fresh.slice(0, MAX_TRIAGE); // cut-ok: a list
  for (const key of fresh.slice(MAX_TRIAGE)) whys.set(key, `waits for the next intake: ${MAX_TRIAGE} are triaged a run`);
  if (fresh.length > triageNow.length) lines.push(`intake: ${fresh.length - triageNow.length} more ticket(s) wait for the next intake (${fresh.slice(MAX_TRIAGE).join(', ')}): ${MAX_TRIAGE} are triaged a run`);

  // Triage every one first, so a blocker found in the same run is admitted before what it blocks.
  const recs = {};
  for (const key of triageNow) {
    const t = triage(key, state, withPeers(process.env, triageNow));
    if (t.held) { held = t.held; routeHeld.push(key); continue; }
    lines.push(callsLine(key, t));
    if (t.rule) ruleSettle(key, t.rule, { state, reg, now, by: 'intake', lines, hand, whys });
    else if (t.rec) recs[key] = t.rec;
    else triageFailed({ key, why: t.why, reg, now, lines, handed });
  }
  writeIntake(state, reg);
  const order = blockersFirst(recs);
  let started = null;
  for (const [n, key] of order.entries()) {
    const s = await settle(key, recs[key], { state, reg, now, by: 'intake', started, lines, admitted, hand });
    started = s.started;
    if (s.routeHeld) { held = s.routeHeld; routeHeld.push(key); }
    // What stops the run is why each ticket after this one was not placed either.
    if (s.why) for (const k of s.stop ? order.slice(n) : [key]) whys.set(k, s.why);
    if (s.stop) {
      sayHeld();
      if (s.result === 'start_failed') { reg.last_run = null; writeIntake(state, reg); }
      return end({ started });
    }
  }
  sayHeld();
  return end({ started });
}

// Whether ticket `key` carries config §3b Expedite label, read from Jira only where that row names one:
// -> { expedited: true, summary } for one that does, else {}. The supervisor pushes such a ticket handed
// on at once (supervisor.mjs expeditedHanded), not at the next check-in. `issue` is a read already made
// this run (readJira), else it is read here.
function expediteOf(key, issue) {
  const label = expediteLabel(E.configValue('expedite-label'));
  if (!label) return {};
  const f = (issue ?? jiraIssue(key))?.fields ?? {};
  return stepLabel(f.labels, [label]) ? { expedited: true, summary: String(f.summary ?? '') } : {};
}

// Hands a ticket to the digest, its register entry written and the line said: -> (key, text). `issues`
// holds the Jira reads this run already made, by key.
const handTo = ({ state, reg, now, handed, lines, issues = {} }) => (key, text) => {
  reg.tickets[key] = { at: now.toISOString(), outcome: 'handed', text, ...expediteOf(key, issues[key]) };
  writeIntake(state, reg);
  handed.push(key);
  lines.push(`intake: handed ${key} to the digest: ${text}`);
};

// A ticket whose triage left no record: tried again by the next intake, or handed to the digest once it
// has failed TRIAGE_TRIES intakes in a row. -> 'handed' or 'retry'. The caller writes the register.
function triageFailed({ key, why, reg, now, lines, handed, issue }) {
  const tries = (reg.tickets[key]?.tries ?? 0) + 1;
  if (tries >= TRIAGE_TRIES) {
    reg.tickets[key] = { at: now.toISOString(), outcome: 'handed', text: `${why} (${tries} intakes in a row)`, tries, ...expediteOf(key, issue) };
    handed.push(key);
    lines.push(`intake: handed ${key} to the digest: ${why}, ${tries} intakes in a row`);
    return 'handed';
  }
  reg.tickets[key] = { at: now.toISOString(), outcome: 'triage_failed', text: why, tries };
  lines.push(`intake: ${key} not admitted: ${why}; the next intake tries again`);
  return 'retry';
}

// A ticket a rule settled with no model call, placed by intake, standing or pushed: routed to the repo
// its Repository field names, handed to the digest with the rule's reason, or held until its blockers
// land. A held ticket's entry carries its typed condition (`until`, `base`), which each intake checks in
// code (holdStill) before triaging it again. One whose repo's intake was running is left for the next
// intake, its entry as it was and its reason in `whys`, where given. -> 'routed', 'handed', 'held' or
// 'busy'. The register is written.
function ruleSettle(key, rule, { state, reg, now, by, lines, hand, whys = null }) {
  const s = ruleSettles(key, rule, by);
  if (s.busy) { whys?.set(key, s.busy); lines.push(`intake: ${key} not admitted: ${s.busy}; the next intake tries again`); return 'busy'; }
  if (s.refuse) { hand(key, `${s.refuse} (settled by rule: no model call)`); return 'handed'; }
  if (s.routed) {
    reg.tickets[key] = { at: now.toISOString(), outcome: 'admitted', by, repo: rule.repo?.ghRepo ?? null, text: s.routed };
    writeIntake(state, reg);
    lines.push(`intake: ${key} ${s.routed}: no model call`);
    return 'routed';
  }
  reg.tickets[key] = { at: now.toISOString(), outcome: 'held', until: s.hold, ...(s.base ? { base: s.base } : {}), text: s.text };
  writeIntake(state, reg);
  lines.push(`intake: ${key} held until ${s.hold.join(', ') || 'its blockers'} ${s.hold.length === 1 ? 'lands' : 'land'}: no model call`);
  return 'held';
}

// One triaged ticket placed by intake, standing or pushed: admitted, handed to the digest, or left for
// later, its register entry written and its lines said. `started` is the standing batch this run
// started, if any. -> {result, started, stop, why}: `result` is admitted, handed, held, elsewhere, closed,
// retry or start_failed, `stop` says nothing more may be placed this run, and `why` is the reason of one
// left with no entry written.
async function settle(key, rec, { state, reg, now, by, started, lines, admitted, hand }) {
  const out = (result, extra = {}) => ({ result, started, stop: false, ...extra });
  const r = placeOne(key, rec, { started, by, now });
  if (r.dead) { hand(key, r.dead); return out('handed'); }
  if (r.deadNote) lines.push(`intake: ${r.deadNote}`);
  if (r.unreadable) { lines.push(`intake: admits nothing more: ${r.unreadable}`); return out('retry', { stop: true, why: r.unreadable }); }
  if (r.closed) { lines.push(waitFor(r.cur)); return out('closed', { stop: true, why: waitFor(r.cur)?.replace(/^intake: /, '') }); }
  if (r.elsewhere?.unreadable) { lines.push(`intake: not admitted: ${r.elsewhere.why}; the next intake tries again`); return out('retry', { why: r.elsewhere.why }); }
  // A ticket whose files are on another running batch's base, or a child of an epic whose feature batch
  // is running, joins that batch, where the supervisor runs it.
  const to = r.elsewhere?.route ?? r.elsewhere?.epic;
  if (to && (r.elsewhere.route ? r.elsewhere.supervised : handedOver(to))) {
    const j = await joinFeature(key, to, { by });
    // Held there by rule (a blocker Done but not yet on that batch's base): held, as ruleSettle holds one,
    // its condition read on that base, so each intake checks it in code and joins it once it has landed.
    if (j.hold) {
      const { hold, base, text } = j.hold;
      reg.tickets[key] = { at: now.toISOString(), outcome: 'held', until: hold, ...(base ? { base } : {}), batch: to, text:`${r.elsewhere.why}, held before it joins batch ${to}: ${text}` };
      writeIntake(state, reg);
      lines.push(`intake: ${key} held until ${hold.join(', ') || 'its blockers'} ${hold.length === 1 ? 'lands' : 'land'} on batch ${to}'s base, then joins it: ${r.elsewhere.why}`);
      return out('held');
    }
    if (j.routeHeld) return out('retry', { routeHeld: j.routeHeld });
    if (j.why) {
      hand(key, `${r.elsewhere.why}, but it was not admitted there: ${j.why}`);
      // On needs-you too, with the refusal, until the ticket is admitted: intake never tries it again.
      const { added } = addAsk(state, `settle why ${key} could not join batch ${to}, then /desk-admit ${key}: ${j.why}`, now.getTime(), { until: [key], settles: 'admit' });
      if (added) lines.push(`needs-you: recorded ${key}'s refusal from batch ${to}`);
      return out('handed');
    }
    reg.tickets[key] = { at: now.toISOString(), outcome: 'admitted', by, batch: to, text: `${laneSize(j.rec)}${heldText(j)}${j.took}, into batch ${to}` };
    writeIntake(state, reg);
    admitted.push(key);
    lines.push(`intake: admitted ${key} by ${by} into batch ${to} (${laneSize(j.rec)})${heldText(j)}${j.took}: ${r.elsewhere.why}`);
    return out('admitted', { batch: to });
  }
  // One a session runs is the session's until it is handed over (closed's 'session'): it waits for that.
  if (to) {
    const why = `${r.elsewhere.why}, once a session hands batch ${to} to the supervisor (queue.mjs set-batch supervised=true): /desk-admit ${key} adds it now`;
    reg.tickets[key] = { at: now.toISOString(), outcome: 'elsewhere', batch: to, text: why };
    writeIntake(state, reg);
    lines.push(`intake: ${key} not admitted yet: ${why}`);
    return out('elsewhere');
  }
  if (r.elsewhere) {
    const why = r.elsewhere.why;
    reg.tickets[key] = { at: now.toISOString(), outcome: 'elsewhere', batch: r.elsewhere.batch, text: why };
    writeIntake(state, reg);
    lines.push(`intake: ${key} not admitted: ${why}`);
    return out('elsewhere');
  }
  if (r.reasons) { hand(key, r.reasons.join('; ')); return out('handed'); }
  if (r.startFailed) {
    lines.push(`intake: admits nothing: a standing batch could not be started (${r.startFailed}); the next intake tries again`);
    return out('start_failed', { stop: true, why: `a standing batch could not be started (${r.startFailed})` });
  }
  if (r.started) { started = r.started; lines.push(`intake: started standing batch ${started}, handed to the supervisor`); }
  if (r.admitFailed) { lines.push(`intake: ${key} not admitted: ${r.admitFailed}; the next intake tries again`); return out('retry', { why: r.admitFailed }); }
  const parkedOn = labelPark(rec, E.personStepLabels(), E.personInputLabels()) ?? designPark(rec);
  const parked = parkedOn ? `, parked: ${parkedOn}` : '';
  const took = logTaken(key, rec, state, r.free);
  reg.tickets[key] = { at: now.toISOString(), outcome: 'admitted', by, text: `${laneSize(rec)}${heldText(r)}${took}${parked}` };
  writeIntake(state, reg);
  admitted.push(key);
  lines.push(`intake: admitted ${key} by ${by} into batch ${r.batch ?? '?'} (${laneSize(rec)})${heldText(r)}${took}${parked}${r.note ?? ''}`);
  return out('admitted', { batch: r.batch });
}

// ---- by hand -----------------------------------------------------------------------------------
// /desk-admit: the person names the tickets. The same checks as intake, run now on every one, with
// what fails them refused back to the person instead of handed to the digest. A ticket admitted this
// way is recorded in the register as admitted, so intake never takes it again. `onLine` is called with
// each line of the result's `lines` as it happens.
// With `into`, a live named batch, each ticket joins that batch as a child joins its epic's, wherever
// its record would place it, and the standing batch's state does not matter.
// With `session`, the caller is the session that runs the batch (one not handed to the supervisor):
// the tickets join it, and that session's next pass picks them up.
// An unassigned ticket is made the person's before it is placed (own-ticket.mjs), under §3
// jira-assign-self (a GitHub issue: gh-issue-edit): at `ask` the call asks once for all of them before
// any triage, and `assign` ('yes' or 'no') is the person's answer.
// With `untilRelease`, each ticket is admitted held until queue.mjs release, whatever becomes of its
// blockers: the same checks, with no worker started and no plan drafted, so an epic is refused.
// With `approvedLaneC`, a lane C ticket whose Decisions hold the person's dated approval is admitted
// (approvalFor); one without it, and any lane D one, is refused.
// With `draftCriteria` (the unblock pass, unblock-backlog.mjs) the criteria triage drafted are written into
// a Jira ticket too. Nothing is written into a ticket with an open question on a reserved topic, and an epic
// is refused, as admitting it starts its batch.
export async function admitByHand(keys, { state = E.stateDir(), by = 'hand', front = false, into = null, base = null, session = false, assign = null, untilRelease = false, approvedLaneC = false, draftCriteria = false, now = new Date(), onLine = () => {} } = {}) {
  mkdirSync(state, { recursive: true });
  const named = [...new Set(keys)];
  const r = await withLock(state, () => byHand(named, { state, by, front, into, base, session, assign, untilRelease, approvedLaneC, draftCriteria, now, onLine }));
  return r.ran === false ? { ...r, lines: [...r.lines, admitSummary(named, { refused: named })] } : r;
}

// An admit's last line: how many of `keys` were admitted, then each ticket's outcome. `untriaged` are those
// of `refused` a usage limit left with no triage; a ticket in no list was already in a batch, or done.
function admitSummary(keys, { admitted = [], epics = [], plan = [], refused = [], untriaged = [] }, ms = 0) {
  const not = [...new Set(refused)].filter((k) => !untriaged.includes(k));
  const placed = new Set([...admitted, ...epics, ...plan, ...refused]);
  const tally = [[epics, 'feature batch(es) started'], [plan, 'epic(s) to plan'], [not, 'not admitted'], [untriaged, 'not triaged']];
  const each = [[admitted, 'admitted'], [epics, 'started as a feature batch'], [plan, 'to plan'], [not, 'not admitted'], [untriaged, 'not triaged'], [keys.filter((k) => !placed.has(k)), 'needed no admitting']];
  return `summary: ${admitted.length} of ${keys.length} admitted${tally.filter(([ks]) => ks.length).map(([ks, what]) => `, ${ks.length} ${what}`).join('')}: ${each.filter(([ks]) => ks.length).map(([ks, what]) => `${ks.join(' ')} ${what}`).join('; ')} (${elapsed(ms)})`;
}

// The same for an admit that ended before its own summary, from the lines it had printed.
function cutOffSummary(keys, printed) {
  const ok = keys.filter((k) => printed.some((l) => l.startsWith(`admitted ${k} by `)));
  const rest = keys.filter((k) => !ok.includes(k));
  return `summary: stopped before it finished, ${ok.length} of ${keys.length} admitted: ${[[ok, 'admitted'], [rest, 'not reported admitted']].filter(([ks]) => ks.length).map(([ks, what]) => `${ks.join(' ')} ${what}`).join('; ')}`;
}

// Admit a ticket into the live named batch `epic` (its epic's feature batch, or the batch whose base has
// its files), triaged again there: on the batch's
// base, where the spine and the other children have added files, and into its state, where queue.mjs
// reads it. Held behind the spine until it is done (as plan-batch holds every child it seeds), its
// blockers there, and every unfinished ticket there whose files it shares, so it waits for their PRs
// to merge, and its blockers in no batch until each is Done and on the batch's base.
// -> {batch, base, held, outside, rec} or {why}, with `limit` when that triage stopped at a usage limit,
// `routeHeld` when the route cannot run triage, `untriaged` when it failed short of either, and `failed` when a service did (its intake busy, its queue unread).
async function joinFeature(key, epic, { by, say = () => {}, freeOnBase = false, untilRelease = false, laneC = null }) {
  const b = liveFeatureBatches().find((x) => x.name === epic);
  if (!b) return { why: `batch ${epic} is no longer live: run /desk-admit ${key} again` };
  const began = Date.now();
  say(`triage: started ${key} in batch ${epic}`);
  // Admitted onto that base by name (freeOnBase), its rules leave an open blocker to holdsFor below.
  let onBase = null;
  if (freeOnBase) try { onBase = readQueueAt(b.queue).base ?? null; } catch { /* read again below, which says so */ }
  const t = await triageLater(key, b.state, withPeers(batchEnv(b), [key], { base: onBase, free: freeOnBase }));
  say(triageDone(key, t.rec, Date.now() - began));
  say(callsLine(key, t));
  // A rule settled it there with no model call: routed to its own repo, or kept out with the rule's reason.
  if (t.rule) {
    const s = ruleSettles(key, t.rule, by, untilRelease, !!laneC?.asked);
    if (s.busy) return { why: `${s.busy}: run /desk-admit ${key} again`, failed: true };
    // A hold also carries its typed condition (`hold`), so intake records the ticket held, not handed.
    return { why: s.routed ?? s.refuse ?? `${s.text}: run /desk-admit ${key} again once ${s.hold.length === 1 ? 'it has' : 'they have'} landed`, ...(s.hold ? { hold: s } : {}) };
  }
  if (!t.rec) return { why: `${t.why} in feature batch ${epic}: ${triageAgain(t, key)}`, limit: t.limit ?? null, routeHeld: t.held ?? null, failed: !!t.held, untriaged: !t.limit && !t.held };
  let fq;
  try { fq = readQueueAt(b.queue); } catch (e) { return { why: `feature batch ${epic}'s queue cannot be read (${e.message})`, failed: true }; }
  const base = fq.base ?? (E.configValue('default-branch') || 'main');
  const holds = holdsFor(t.rec, fq.tickets ?? {}, base, { freeOnBase });
  const reasons = reasonsAgainst(t.rec, holds, laneC);
  if (reasons.length) return { why: reasons.join('; ') };
  // Held behind the spine as well, which queue.mjs adds (--hold-spine).
  const dead = deadWait(key, t.rec, { stateDir: b.state, batch: b.name, q: fq, keys: [...new Set([...spineHolds(fq, key), ...holdKeys(holds)])], outside: holds.outside, base });
  if (dead?.send) return { why: dead.line };
  if (dead) say(dead.line);
  // queue.mjs adds the spine and an epic still waiting on its drafted plan (--hold-spine).
  const approved = approvedLine(t.rec, laneC);
  const a = queueCmdIn(batchEnv(b), ['admit', key, '--by', by, '--hold-spine', ...holdArgs(holds), ...releaseArgs(untilRelease), ...approvedArgs(approved)]);
  if (a.status !== 0) return { why: lastLine(a) };
  let held = holds.held;
  try {
    const at = readQueueAt(b.queue).tickets?.[key];
    held = [...blockersOf(at), ...behindRelease(at)].filter((k) => !holds.outside.includes(k));
  } catch { /* admitted: say the holds asked for */ }
  return { batch: b, base, approved, onRelease: onRelease(a), held, outside: holds.outside, merge: holds.merge, gates: holds.gates, free: holds.free, onBase: holds.onBase, runs: runsOf(a), rec: t.rec, took: logTaken(key, t.rec, b.state, holds.free) };
}

// Up to triageConcurrency() triages run at once, a ticket's Jira blockers dispatched before it, and each
// ticket is placed as soon as its triage is done and every blocker its record names in this call is
// placed or refused, and every epic in this call has started or been refused. One at a time keeps a run
// in sequence: triages in the order given, and a ticket behind another in this call placed after the
// last triage, so only a free ticket is placed early. A triage at a usage limit starts no more: those
// in flight finish, and the rest are named to admit again.
// Every line is said as it happens, so whichever finishes first says so first, even while an epic's
// children or a ticket joining a batch are being triaged: nothing here waits on a triage synchronously.
async function byHand(keys, { state, by, front, into, base, session, assign, untilRelease, approvedLaneC, draftCriteria, now, onLine }) {
  const began = Date.now();
  const lines = [];
  const say = (line) => { lines.push(line); onLine(line); };
  const admitted = [];
  // The admitted tickets a rule routed into another repo: in no batch of this repo, so they neither hand
  // a batch started here (--base) to the supervisor nor wait on this repo's supervisor.
  const routed = [];
  // The admitted tickets placed in a batch a session runs: that session's next pass picks them up, not
  // the supervisor's tick.
  const ours = [];
  // The admitted tickets held until their release (untilRelease): nothing picks them up before it.
  const onHold = [];
  const refused = [];
  // Epics to plan as a feature batch beside the standing batch in a session (the /desk-autopilot epic
  // flow), and epics whose feature batch was started here, their plans waiting in needs-you.
  const plan = [];
  const epics = [];
  const refuse = (key, text) => { refused.push(key); say(`not admitted ${key}: ${text}`); };
  // The refused tickets a usage limit stopped, refused or put off: each is admitted again once it lifts.
  const limited = new Set();
  // The refused tickets a service failed for (a queue or GitHub unread, an intake busy, a batch not
  // started), no fault of the ticket's, and those whose triage failed short of a usage limit, which may be
  // the ticket's fault or the model's: a caller admitting unattended stops at either (candidates.mjs admitRun).
  const failed = new Set();
  const triageFailed = new Set();
  // Those a coding route that cannot run triage left untriaged, said in one line at the end.
  const heldKeys = [];
  let routeHeld = null;
  const routeStops = (key, held) => { routeHeld = held; heldKeys.push(key); failed.add(key); refused.push(key); };
  // The tickets ownTicket assigned to the person in this call, for a caller that says so (candidates.mjs admitRun).
  const assigned = [];
  // Every return goes through here, so each ends on the summary. `putOffs`: the tickets left with no triage.
  const done = ({ putOffs = [], ...extra } = {}) => {
    const r = { ran: true, lines, admitted, refused, limited: [...limited], failed: [...failed], untriaged: [...triageFailed], plan, epics, assigned, ...extra };
    say(admitSummary(keys, { ...r, untriaged: putOffs }, Date.now() - began));
    return r;
  };
  // Starting a standing batch has no plan approval, so it needs what standing intake needs.
  const mayStart = E.permission('autopilot-workers') === 'yes';
  // Where §3b Batches run by is `session`, or unset where no supervisor can run, no supervisor runs a
  // standing batch (placeOne `bySession`).
  const bySession = runByValue() === 'session';
  const rowIs = runBySetting().unset ? 'is not set, and no supervisor can run on this computer' : 'is session';
  // The tickets refused as unrun, put on needs-you once at the end.
  const unrunKeys = [];
  // Why the tickets have nowhere to go, or null: nothing is triaged for a batch they cannot join.
  const said = (code, b) => ({
    base: () => (moveTo(b)
      ? `batch ${b.batch ?? '?'} runs on base ${b.base} in the standing slot: move it to ${moveTo(b)} (node ${join(HERE, 'move-batch.mjs')}), then admit these again`
      : `batch ${b.batch ?? '?'} runs on base ${b.base}: run /desk-autopilot for these in a session`),
    session: () => `batch ${b.batch ?? '?'} is run by a session, not the supervisor: send these tickets to that session (ListAgents names it) and let it admit them with node ${join(HERE, 'intake.mjs')} admit ${keys.join(' ')} --session, or, if this session is the one that runs it, run that yourself`,
    free: () => `no batch is live, and starting one without a plan approval needs config §3 ${E.permissionKey('autopilot-workers')} to be "yes" (it is "${E.permission('autopilot-workers')}"): run /desk-autopilot ${keys.join(' ')}`,
    unrun: () => `no supervisor runs this repo's batches (config §3b "${E.CONFIG_ROWS['batches-run-by'].row}" ${rowIs})${b?.batch ? ` and batch ${b.batch} is finished` : ' and no batch is set up'}, so no batch is started for it: if a session runs this repo's batches, admit it from that session with --session; else start /desk-autopilot in a session`,
  }[code]?.() ?? null);
  const nowhere = (b) => said(closed(b, session) ?? (free(b) && !mayStart && !bySession ? 'free' : null), b);
  let q;
  try { q = readQueue(); } catch (e) { say(`admits nothing: the queue at ${E.queueFile()} cannot be read (${e.message})`); keys.forEach((k) => failed.add(k)); return done({ refused: keys }); }
  // --base: one ticket, onto that feature branch alone, whatever the standing batch is doing.
  const why = into || base ? null : nowhere(q);
  if (why) { say(`admits nothing: ${why}`); return done({ refused: keys }); }
  if (base && keys.length !== 1) { say(`admits nothing: --base admits one ticket at a time onto ${base}, with no other: name one`); return done({ refused: keys }); }
  if (base && q?.tickets?.[keys[0]]) {
    const byPr = closedByOther(q.tickets[keys[0]]);
    say(byPr != null ? `admits nothing: ${keys[0]} was recorded done in batch ${q.batch ?? '?'} by PR #${byPr}, not its own: /desk-admit ${keys[0]} with no --base starts it over there, then node ${join(HERE, 'queue.mjs')} transfer ${keys[0]} --base ${base} moves it`
      : `admits nothing: ${keys[0]} is already in batch ${q.batch ?? '?'} (${q.tickets[keys[0]].state}): move it onto ${base} with node ${join(HERE, 'queue.mjs')} transfer ${keys[0]} --base ${base}, or from /desk-needs-you once it is parked`);
    return done({ refused: keys });
  }
  // A feature batch whose start was cut off would read as live, and hold its own epic; a cut-off --base
  // start's batch is handed over with its ticket, or removed with none, before one is looked for below.
  for (const a of clearAbandoned()) say(a.text);

  // Jira's blockers of each ticket still to triage, which only order the triages: its triage record's
  // blockers decide where it is placed.
  const links = {};
  for (const key of keys) {
    if (!E.SAFE_ID.test(key)) { refuse(key, 'not a ticket id'); continue; }
    // One another ticket's PR closed, with no work of its own, is admitted again while Jira has it open. Only a
    // tracker's ticket can be read as open: any other is left as it is.
    const kind = E.ticketKind(key);
    const byPr = kind.ok && kind.kind === 'tracker' ? closedByOther(q?.tickets?.[key]) : null;
    if (q?.tickets?.[key] && byPr == null) {
      say(`${key} is already in batch ${q.batch ?? '?'} (${q.tickets[key].state})${untilRelease ? holdKept(key, q.tickets[key]) : ''}`);
      if (front) say(toFrontIn(process.env, key, q.tickets[key].state));
      continue;
    }
    const jira = readJira(key);
    if (!jira.issue && E.ticketKind(key).kind === 'tracker') say(`${key} could not be read from Jira by its key (desk-jira get): its triage reads it again`);
    if (jira.done) { say(`${key} is already done in Jira (${jira.done}): nothing triaged or admitted`); continue; }
    if (byPr != null) {
      const closed = `recorded done in batch ${q.batch ?? '?'} by PR #${byPr}, not its own`;
      if (!jira.issue) { failed.add(key); refuse(key, `${closed}, and whether Jira still has it open could not be read: run /desk-admit ${key} again to start it over`); continue; }
      if (into) { refuse(key, `${closed}: /desk-admit ${key}, naming no other batch, starts it over`); continue; }
      // One already started over in another batch is said to be there instead (taken, below).
      if (belongsElsewhere(key, null, E.queueFile())?.held == null) say(`${key} was ${closed}, and Jira has it open: admitting it again`);
    }
    // One the person dropped as already covered is not triaged again until it is edited, unless they name it.
    const drop = droppedWhy(state, key, { labels: jira.issue?.fields?.labels, updatedOf: () => jira.issue?.fields?.updated ?? null });
    if (drop && by !== 'hand') { refuse(key, drop); continue; }
    if (drop) say(`${key} was dropped as already covered; admitting it all the same, as you named it`);
    const prs = othersPrs(key);
    if (prs == null) { failed.add(key); refuse(key, 'whether another person already has a PR for it could not be read from GitHub: run /desk-admit again'); continue; }
    const theirs = othersWork(prs);
    if (theirs?.refuse) { refuse(key, theirs.refuse); continue; }
    if (theirs?.done) { say(`${key} is ${theirs.done}: nothing triaged or admitted`); continue; }
    links[key] = { blockers: jira.blockers, epic: jira.epic };
  }
  // Who owns each ticket to admit (an epic's children are its own): an unassigned one, or one whose
  // assignee cannot be read, is the person's to take, asked once at `ask` before anything is triaged.
  const unowned = Object.keys(links).filter((key) => !links[key].epic && ownRow(key)).flatMap((key) => {
    const a = readAssignee(key);
    return a.kind && (a.why || !a.assignee) ? [{ key, row: ownRow(key), perm: ownPerm(ownRow(key)) }] : [];
  });
  const own = ownPlan(unowned, assign);
  if (own.ask.length) {
    say(`admits nothing: ${askLine(own.ask, unowned.filter((u) => own.ask.includes(u.key)).map((u) => u.row), `run admit again for ${keys.join(' ')} with`)}`);
    return done({ refused: keys, assign: own.ask });
  }
  for (const u of own.unowned.filter((x) => !rowUnset(x.row))) say(unownedLine(u));
  // The batch on that branch, started for this ticket alone where none runs there, and taken back below
  // if it admits nothing.
  let onto = null;
  if (base && Object.keys(links).length) {
    try { onto = batchOnBase(base, { mayStart, cannot: `starting one without a plan approval needs config §3 ${E.permissionKey('autopilot-workers')} to be "yes" (it is "${E.permission('autopilot-workers')}")` }); } catch (e) { onto = { why: e.message }; }
    if (onto.why) { say(`admits nothing: ${onto.why}`); return done({ refused: keys }); }
    if (onto.started) say(`started batch ${onto.name} on ${base} for ${keys[0]} alone`);
    into = onto.name;
  }
  // Whether `key` needs no triage, being in another batch: asked when its turn comes, since an epic
  // started in this call may have just taken it into its feature batch.
  const inBatch = (key, held, batch) => held && placedThere(key, held, q) && `${key} is already in batch ${batch} (${held.ticket})${untilRelease ? holdKept(key, liveFeatureTicket(held.name, key)) : ''}`;
  // Says a ticket is already in the other batch `held` names, and with --front moves it there.
  const sayThere = (key, held, there) => {
    say(there);
    if (!front) return;
    const b = liveFeatureBatches().find((x) => x.name === held.name);
    say(b ? toFrontIn(batchEnv(b), key, held.ticket) : `${key} not moved to the front: batch ${held.name} is no longer live`);
  };
  const taken = (key) => {
    const away = belongsElsewhere(key, null, E.queueFile());
    if (!away) return false;
    // Another ticket's PR closed it in that batch, which keeps its done tickets, so a requeue there starts it over.
    if (away.held?.name && away.held.done_by != null) {
      refuse(key, `it was recorded done in batch ${away.batch} by PR #${away.held.done_by}, not its own: node ${join(HERE, 'queue.mjs')} --batch ${away.held.name} requeue ${key} starts it over there`);
      return true;
    }
    const there = inBatch(key, away.held, away.batch);
    if (there) sayThere(key, away.held, there);
    else { if (away.unreadable) failed.add(key); refuse(key, away.why); }
    return true;
  };

  // Tickets of this call not yet placed or refused: what a triaged ticket's blockers wait for.
  const unsettled = new Set(Object.keys(links));
  // Triaged records waiting to be placed, and every record that has waited, placed since or not.
  const recs = {};
  const seen = {};
  // The first usage limit any triage stopped at, and the tickets whose next triage it put off: an
  // epic's children are triaged in its feature batch, and a ticket joining one is triaged again there.
  let limit = null;
  const later = [];
  const putOff = (key) => { refused.push(key); later.push(key); limited.add(key); };
  // One finished triage: refused, an epic started or left to plan, or its record left to place.
  const triaged = async (key, t) => {
    // A rule settled it with no model call: routed into the repo its Repository field names, or refused
    // with the rule's reason. A hold is refused here, the person admitting it again once its blockers land,
    // and registered `held` on its typed condition, so a standing intake whose query finds it checks that
    // condition in code rather than triaging it again.
    if (t.rule) {
      const s = ruleSettles(key, t.rule, by, untilRelease, approvedLaneC);
      if (s.busy) { failed.add(key); return refuse(key, `${s.busy}: run /desk-admit ${key} again`); }
      if (s.refuse) return refuse(key, s.refuse);
      const reg = readIntake(state);
      if (s.hold) {
        // Read on a named batch's base (--into's, or --base's batch), the hold names that batch too, so once
        // it is no longer live holdBase reads it on the standing base, as ruleSettle's join hold does.
        reg.tickets[key] = { at: now.toISOString(), outcome: 'held', until: s.hold, ...(s.base ? { base: s.base, ...(into ? { batch: into } : {}) } : {}), by, text: s.text };
        writeIntake(state, reg);
        return refuse(key, `${s.text}: run /desk-admit ${key} again once ${s.hold.length === 1 ? 'it has' : 'they have'} landed`);
      }
      reg.tickets[key] = { at: now.toISOString(), outcome: 'admitted', by, repo: t.rule.repo?.ghRepo ?? null, text: s.routed };
      writeIntake(state, reg);
      admitted.push(key);
      routed.push(key);
      return say(`${key} ${s.routed}`);
    }
    if (t.held) return routeStops(key, t.held);
    if (!t.rec) { (t.limit ? limited : triageFailed).add(key); return refuse(key, `${t.why}: ${triageAgain(t, key)}`); }
    if (isEpic({ name: t.rec.type })) {
      if (draftCriteria) return refuse(key, `an epic: admitting it starts its feature batch, which the unblock pass never does: /desk-admit ${key} starts it`);
      if (untilRelease) return refuse(key, 'an epic: admitting it starts its feature batch and drafts its plan, which no hold keeps back: admit its children with --until-release instead');
      // Each epic runs as its own feature batch, beside the standing batch and any other epic's.
      if (liveFeatureBatches().some((b) => b.name === key)) return refuse(key, `an epic, and its feature batch ${key} is already running: admit its children, which join that batch`);
      if (epicBatchListed(key)) return refuse(key, `an epic, and its feature batch ${key} is past its last promotion, waiting to be archived: admit its children, which join the standing batch`);
      // Without a standing grant for headless workers, a session plans it with the person.
      if (!mayStart) {
        plan.push(key);
        say(`plan ${key} as a feature batch beside the standing batch: /desk-autopilot ${key}`);
        return;
      }
      if (limit) return putOff(key);
      const s = await startEpic(key, t.rec, { by, say });
      say(epicCallsLine(key, t, s));
      // A child's triage at a usage limit stops the pool as the epic's own would.
      if (s.limited) limit ??= triageOutcome(key, state, s.limited).limit;
      if (s.why && s.limited) limited.add(key);
      if (s.why) return refuse(key, `an epic, and its feature batch was not started: ${s.why}${s.limited ? `: run /desk-admit ${key} again once the limit lifts` : ''}`);
      noteEpic(state, key, s, by, now);
      epics.push(key);
      return;
    }
    // A design no worker can read is snapshotted by the person's session before the admit, never after.
    // The person's own step (labelPark) is admitted parked on that instead: no worker reads its design.
    const unread = needsPersonLane(t.rec) || labelPark(t.rec, E.personStepLabels(), E.personInputLabels()) ? [] : unreadCanvases(t.rec);
    if (unread.length) return refuse(key, `design not snapshotted: ${unread.join(', ')}: snapshot it into ${join(state, 'designs', key)}/ and record it (desk-design write), import its HTML export (desk-design import), or have it shared with this subscription, then run /desk-admit ${key} again`);
    // Sections desk writes from the ticket itself go in, and the ticket is linted again, before it is
    // placed; one whose text states no testable outcome is asked of the person once, on needs-you.
    let rec = t.rec;
    if (!draftCriteria || !reservedQuestions(rec).length) {
      try {
        const f = fillTicket(key, rec, { state, ...(draftCriteria ? { criteria: true, unasked: true } : {}) });
        f.lines.forEach(say);
        rec = f.rec;
      } catch (e) { say(`fill: ${key} not filled: ${e.message}`); }
    }
    if (noTestableOutcome(rec)) {
      const { added } = addAsk(state, `write acceptance criteria for ${key}: its text states no testable outcome, so desk drafted none and /desk-admit admitted nothing`, now.getTime(), { until: [key], settles: 'admit', on: key });
      say(`needs-you: ${added ? 'recorded' : 'already records'} writing acceptance criteria for ${key}`);
    }
    const covered = coveredRefusal(rec, state);
    if (covered) {
      const { added } = askCovered(state, key, covered, now.getTime(), { approvedLaneC });
      say(`needs-you: ${added ? 'recorded' : 'already records'} whether to build, narrow or drop ${key}`);
    }
    recs[key] = rec;
    seen[key] = rec;
  };

  let started = null;
  const next = new Set();
  const place = async (key) => {
    let rec = recs[key];
    if (own.assign.has(key)) {
      const o = ownTicket(key);
      if (o.why) return refuse(key, `it is unassigned, and was not assigned to you: ${o.why}: run /desk-admit ${key} again`);
      if (o.assigned) assigned.push(key);
      say(o.line);
    }
    const laneC = await approvalFor(key, approvedLaneC);
    let r = into ? { elsewhere: { route: into, why: `${key} was named for batch ${into}` } } : placeOne(key, rec, { started, by, now, mayStart, session, bySession, untilRelease, laneC });
    if (r.dead) return refuse(key, r.dead);
    if (r.deadNote) say(r.deadNote);
    if (r.started) { started = r.started; say(`started standing batch ${started}, handed to the supervisor`); }
    // An epic started while this ticket was in triage took it into its feature batch.
    const there = inBatch(key, r.elsewhere?.held, r.elsewhere?.batch);
    if (there) return sayThere(key, r.elsewhere.held, there);
    // A child of an epic whose feature batch is live joins that batch, and so does a ticket whose files
    // are on another running batch's base: the standing queue is untouched.
    let feature = null;
    let took = null;
    const joinTo = r.elsewhere?.epic ?? r.elsewhere?.route;
    if (joinTo) {
      if (limit) return putOff(key);
      const j = await joinFeature(key, joinTo, { by, say, freeOnBase: !!onto, untilRelease, laneC });
      if (j.routeHeld) return routeStops(key, j.routeHeld);
      limit ??= j.limit ?? null;
      if (j.limit) limited.add(key);
      if (j.failed) failed.add(key);
      if (j.untriaged) triageFailed.add(key);
      const why = r.elsewhere.epic ? `${key} is a child of epic ${joinTo}, but not admitted into its feature batch` : `${r.elsewhere.why}, but it was not admitted there`;
      r = j.why ? { admitFailed: `${why}: ${j.why}` } : j;
      feature = j.batch ?? null;
      rec = j.rec ?? rec;
      took = j.took ?? null;
    }
    const fail = r.unreadable ?? (r.closed && said(r.closed, r.cur)) ?? r.elsewhere?.why ?? r.reasons?.join('; ')
      ?? (r.startFailed && `a standing batch could not be started (${r.startFailed})`) ?? r.admitFailed;
    if (r.closed === 'unrun') unrunKeys.push(key);
    if (r.unreadable || r.startFailed || r.elsewhere?.unreadable) failed.add(key);
    if (fail) return refuse(key, fail);
    took ??= logTaken(key, rec, state, r.free);
    const reg = readIntake(state);
    reg.tickets[key] = { at: now.toISOString(), outcome: 'admitted', text: `${laneSize(rec)}${approvedText(r.approved)}${heldText(r)}${took}, by ${by}` };
    writeIntake(state, reg);
    admitted.push(key);
    if (r.onRelease) onHold.push(key);
    if (!feature && r.sessionRun) ours.push(key);
    say(`admitted ${key} by ${by} into ${feature ? `feature batch ${feature.name}` : `batch ${r.batch ?? '?'}`} (${laneSize(rec)})${approvedText(r.approved)}${heldText(r, new Set(refused))}${took}${r.note ?? ''}${ownEpicText(rec)}${r.runs ? `; ${r.runs}` : ''}`);
    const open = new Set(openBlockers(rec));
    for (const b of r.outside ?? []) if (open.has(b) && !keys.includes(b)) next.add(b);
    if (front) say(toFrontIn(feature ? batchEnv(feature) : process.env, key));
  };
  const { k, why: fewer } = Object.keys(links).length > 1 ? triageConcurrency() : { k: 1, why: null };
  if (fewer) say(`triaging one at a time: ${fewer}`);
  const order = k === 1 ? Object.keys(links) : blockersFirst(links);
  // Tickets placement has taken, whether it admitted them or not.
  const tried = new Set();
  // Nothing is placed before an epic of this call settles: its start may take the ticket into its feature
  // batch, or route it there, whatever the ticket's record says. A record naming an epic Jira's read
  // did not show as one waits for it too.
  const epicAhead = () => Object.keys(links).some((key) => links[key].epic && unsettled.has(key));
  const ahead = (key) => [...openBlockers(recs[key]), ...(recs[key].epic?.key ? [recs[key].epic.key] : [])].filter((b) => b !== key);
  const blocked = (key) => ahead(key).some((b) => unsettled.has(b));
  // One at a time, a ticket also keeps its turn behind a blocker placed in this call, and behind any
  // ticket named before it that is still blocked.
  const outOfTurn = (key) => ahead(key).some((b) => tried.has(b)) || order.slice(0, order.indexOf(key)).some((x) => recs[x] && blocked(x));
  const waits = (key) => epicAhead() || blocked(key) || (k === 1 && outOfTurn(key));
  const settle = async (key) => { tried.add(key); await place(key); delete recs[key]; unsettled.delete(key); };
  // Places every triaged ticket with nothing in this call left to wait for, in triage order, until
  // none is left; with `all`, once no triage is left to wait for, the rest too, a cycle as found.
  const placeReady = async (all = false) => {
    // eslint-disable-next-line no-await-in-loop
    for (let key; (key = order.find((x) => recs[x] && !waits(x)));) await settle(key);
    // eslint-disable-next-line no-await-in-loop
    if (all) for (const key of blockersFirst(seen).filter((x) => recs[x])) await settle(key);
  };
  // Says once each blocker in this call a triaged ticket still waits for.
  const saidWaiting = new Set();
  const sayWaiting = () => {
    for (const key of order.filter((x) => recs[x])) {
      for (const b of openBlockers(recs[key]).filter((x) => x !== key && unsettled.has(x))) {
        const line = `waiting: ${key} for blocker ${b}`;
        if (!saidWaiting.has(line)) { saidWaiting.add(line); say(line); }
      }
    }
  };

  const toTriage = [...order];
  const inFlight = new Map();
  // The branch a blocker's landing is read on: --base's, or the base of the batch --into names, which
  // the ticket joins; an open blocker is freed there only onto --base's (holdsFor's freeOnBase).
  const triageBase = onto ? base : into ? featureBase(into) : null;
  for (;;) {
    while (!limit && inFlight.size < k && toTriage.length) {
      const key = toTriage.shift();
      if (taken(key)) { unsettled.delete(key); continue; }
      const start = Date.now();
      // Said here, not below, which may be busy starting an epic or joining a ticket to a batch.
      inFlight.set(key, triageLater(key, state, withPeers(process.env, Object.keys(links), { fills: draftCriteria ? 'criteria' : true, base: triageBase, free: !!onto })).then((t) => {
        say(t.rule ? `triage: done ${key} settled by rule (${elapsed(Date.now() - start)})` : triageDone(key, t.rec, Date.now() - start));
        say(callsLine(key, t));
        return [key, t];
      }));
      say(`triage: started ${key} (${inFlight.size}/${order.length} running)`);
    }
    if (!inFlight.size) break;
    // eslint-disable-next-line no-await-in-loop
    const [key, t] = await Promise.race(inFlight.values());
    inFlight.delete(key);
    limit ??= t.limit ?? null;
    // eslint-disable-next-line no-await-in-loop
    await triaged(key, t);
    if (!recs[key]) unsettled.delete(key);
    // eslint-disable-next-line no-await-in-loop
    await placeReady();
    sayWaiting();
  }
  const unstarted = toTriage.filter((key) => !taken(key));
  refused.push(...unstarted);
  unstarted.forEach((key) => limited.add(key));
  for (const key of toTriage) unsettled.delete(key);
  await placeReady(true);
  if (heldKeys.length) say(`not admitted ${heldKeys.join(' ')}: ${holdText(routeHeld)}: ${triageAgain({ held: routeHeld }, heldKeys.join(' '))}`);
  const untriaged = [...later, ...unstarted];
  if (untriaged.length) {
    const these = untriaged.join(' ');
    say(`not triaged (usage limit${limit.resets ? `, resets ${limit.resets}` : ''}): ${these}: run /desk-admit ${these} again once the limit lifts`);
  }
  // A batch started here hands over once its ticket is in, and is taken back if it took none: a ticket a
  // rule routed into another repo is in no batch here, so it leaves the batch empty.
  if (onto?.started && admitted.length > routed.length) {
    const h = queueCmdIn(batchEnv(onto), ['set-batch', 'supervised=true']);
    if (h.status === 0) clearStartMark(onto);
    say(h.status === 0 ? `batch ${onto.name} on ${base} is handed to the supervisor` : `batch ${onto.name} on ${base} was not handed to the supervisor (${lastLine(h)}): queue.mjs --batch ${onto.name} set-batch supervised=true hands it over`);
  } else if (onto?.started) {
    const s = settleStarted(onto);
    say(s.handed ? `batch ${onto.name} on ${base} took no ticket here but holds ${s.handed.join(' ')}, so it is handed to the supervisor`
      : s.removed ? `batch ${onto.name} on ${base} took no ticket, so it is removed; ${base} is left as it was`
        : `batch ${onto.name} on ${base} took no ticket and is neither removed nor handed to the supervisor (${s.why}): queue.mjs --batch ${onto.name} set-batch supervised=true hands it over`);
  }
  let theirs = admitted.length - routed.length + epics.length - ours.length;
  // A session ends its loop once a pass finds the batch idle, and a lost loop runs none either: then
  // nothing runs the next pass until this session restarts the loop.
  const beat = lastBeat(state, E.queueFile());
  const batchArg = E.batchName() ? ` --batch ${E.batchName()}` : '';
  // Held until their release, nothing picks them up: no pass, loop or session is promised or needed.
  if (onHold.length) say(`nothing starts ${onHold.join(' ')} until released, one at a time: node ${join(HERE, 'queue.mjs')} release <TICKET>`);
  if (untilRelease) theirs = 0;
  else if (ours.length && (idlePass(q) || (beat && !liveBeat(beat)))) {
    say(`restart this session's loop now: no pass runs this batch${beat?.pass != null ? ` since ${new Date(beat.pass).toISOString()}` : ''}, so nothing picks up ${ours.join(' ')} until it does. `
      + `Run a pass (node ${join(HERE, 'pass.mjs')} --json${batchArg}), then keep the loop going as /desk-autopilot Stage 4 does, recording each next pass (node ${join(HERE, 'queue.mjs')} next-pass +<seconds>${batchArg})`);
  } else if (ours.length) say(`this session's next pass picks up ${ours.join(' ')}`);
  // No supervisor runs a session-run repo's batches, so nothing is promised of one there.
  if (theirs && bySession) say(`no supervisor runs this repo's batches (config §3b "${E.CONFIG_ROWS['batches-run-by'].row}" ${rowIs}): ${ours.length ? `the other${theirs === 1 ? '' : 's'}` : theirs === 1 ? 'it' : 'they'} ${theirs === 1 ? 'waits' : 'wait'} for a session to run ${theirs === 1 ? 'its' : 'their'} batch (/desk-autopilot)`);
  else if (theirs) say(`the supervisor's next tick picks ${ours.length ? `up the other${theirs === 1 ? '' : 's'}` : `${theirs === 1 ? 'it' : 'them'} up`}`);
  // Nothing else shows a ticket refused as unrun: it is in no queue, so desk-q has no row for it. Run in
  // the session whose pass wrote the batch's last heartbeat, that session admits it itself, so nothing
  // waits on the person. Else the ask waits on those tickets being admitted (`settles: 'admit'`): the
  // admit that takes them drops it, below.
  const here = process.env.CLAUDE_CODE_SESSION_ID || null;
  const runner = beat ? beat.loop ?? beat.session ?? null : null;
  if (unrunKeys.length && here && (beat?.session === here || runner === here)) {
    say(`this session runs this repo's batches: admit ${unrunKeys.join(' ')} again with --session (node ${join(HERE, 'intake.mjs')} admit ${unrunKeys.join(' ')} --session); nothing is put on needs-you`);
  } else if (unrunKeys.length) {
    // The session whose loop last ran the batch admits them and restarts that loop, when it is still open.
    if (runner) say(`ask session ${runner}, whose loop ran this batch's last pass, by message (ListAgents, then SendMessage) to admit ${unrunKeys.join(' ')} with node ${join(HERE, 'intake.mjs')} admit ${unrunKeys.join(' ')} --session, which tells it to restart its loop`);
    const { added } = addAsk(state, `start /desk-autopilot ${unrunKeys.join(' ')} in a session: no supervisor runs this repo's batches, so /desk-admit admitted nothing`, now.getTime(), { until: unrunKeys, settles: 'admit' });
    say(`needs-you: ${added ? 'recorded' : 'already records'} starting /desk-autopilot for ${unrunKeys.join(' ')}`);
  }
  // An ask to start a session for tickets now admitted, here or before, into this batch or another
  // live one, waits on nothing.
  let after = null;
  try { after = readQueue(); } catch { /* unread: nothing is known placed but what this run admitted */ }
  const placed = new Set([...admitted, ...Object.keys(after?.tickets ?? {})]);
  for (const a of settleAdmitted(state, (k) => placed.has(k) || !!belongsElsewhere(k, null, E.queueFile())?.held)) say(`needs-you: ask ${a.id} dropped, as ${a.keys.join(', ')} ${a.keys.length === 1 ? 'is' : 'are'} admitted, so no session needs starting for ${a.keys.length === 1 ? 'it' : 'them'}`);
  // Open blockers in no batch are admitted next, by the same command, with no question: the person
  // naming what they block is the approval.
  if (next.size) say(`admit next: ${[...next].join(' ')} (open blockers in no batch)`);
  return done({ started, next: [...next], putOffs: untriaged });
}

// ---- pushed by a producer ---------------------------------------------------------------------
// A producer that raised a ticket from an event pushes its key: the same per-ticket path as standing
// intake (its lock, register, batch gate, triage and checks), with no search and no interval, and a
// supervisor tick started at once once it is admitted, or handed on expedited. -> {code, lines}: `code` is EXIT.GO_ON (0) when
// it is admitted, or already in the queue, the register or another batch, or done in Jira;
// EXIT.NOTHING_YET (10) when nothing is admitted yet and pushing again later may (a triage failure under
// TRIAGE_TRIES, an intake that held the lock past PUSH_WAIT_MS, a queue that cannot be read); and
// EXIT.SHOW_PERSON (11) when it is not admitted until the person acts, saying why.
export async function pushTicket(key, { state = E.stateDir(), now = new Date() } = {}) {
  const kind = E.ticketKind(key);
  if (!kind.ok || kind.kind !== 'tracker') {
    const pattern = E.configValue('ticket-pattern');
    return { code: EXIT.SHOW_PERSON, lines: [`intake: push refused ${key}: it does not match §4 Ticket key pattern (${pattern || 'unset'}), so no Jira ticket was read`] };
  }
  const perm = E.permission('autopilot-workers');
  if (perm !== 'yes') return { code: EXIT.SHOW_PERSON, lines: [`intake: push admits nothing: it needs config §3 ${E.permissionKey('autopilot-workers')} to be "yes" (it is "${perm}")`] };
  mkdirSync(state, { recursive: true });
  // Said on stderr as it waits, since the result prints only once the push ends.
  const onWait = (pid) => process.stderr.write(`intake: ${key} waits for another intake to end (pid ${pid ?? '?'})\n`);
  const r = await withLock(state, () => pushOne(key, { state, now }), { waitMs: PUSH_WAIT_MS, onWait });
  if (r.ran === false) return { code: EXIT.NOTHING_YET, lines: [...r.lines, `intake: ${key} not admitted yet: push it again once that intake ends`] };
  // An expedited ticket handed to the digest wakes a tick too, which pushes it (supervisor.mjs expeditedHanded).
  const entry = r.admitted ? null : readIntake(state).tickets[key];
  if (r.admitted || (entry?.outcome === 'handed' && entry.expedited)) {
    noteForTick(state, r.lines);
    r.lines.push(wakeSupervisor());
  }
  return r;
}

async function pushOne(key, { state, now }) {
  const lines = [];
  const reg = readIntake(state);
  const result = (code, extra = {}) => ({ code, lines, ...extra });
  let q;
  try { q = readQueue(); } catch (e) { lines.push(`intake: admits nothing: the queue at ${E.queueFile()} cannot be read (${e.message})`); return result(EXIT.NOTHING_YET); }
  const already = (text, extra) => { lines.push(`intake: ${key} ${text}: nothing changed`); return result(EXIT.GO_ON, extra); };
  if (q?.tickets?.[key]) return already(`is already in batch ${q.batch ?? '?'} (${q.tickets[key].state})`);
  const entry = reg.tickets[key];
  // `unadmitted` tells the producer that a standing intake reached its ticket first and did not admit it.
  if (['admitted', 'handed'].includes(entry?.outcome)) return already(`is already in the intake register (${entry.outcome}: ${entry.text})`, entry.outcome === 'handed' ? { unadmitted: true } : {});
  if (skipped(entry, key)) return already(`is already in the intake register (elsewhere: ${entry.text})`, { unadmitted: true });
  const away = belongsElsewhere(key, null, E.queueFile());
  if (away?.unreadable) { lines.push(`intake: ${key} not admitted yet: ${away.why}`); return result(EXIT.NOTHING_YET); }
  if (away) return already(`belongs to another batch: ${away.why}`);
  if (waitFor(q)) { lines.push(waitFor(q)); return result(EXIT.SHOW_PERSON); }
  const jira = readJira(key);
  if (jira.done) return already(`is already done in Jira (${jira.done}): nothing triaged or admitted`);
  if (jira.epic) { lines.push(`intake: push refused ${key}: an epic runs as its own feature batch: /desk-admit ${key} starts it`); return result(EXIT.SHOW_PERSON); }
  const drop = droppedWhy(state, key, { labels: jira.issue?.fields?.labels, updatedOf: () => jira.issue?.fields?.updated ?? null });
  if (drop) return already(`is not triaged: ${drop}`);

  const handed = [];
  const admitted = [];
  const hand = handTo({ state, reg, now, handed, lines, issues: { [key]: jira.issue } });
  const tri = triage(key, state, withPeers(process.env, [key]));
  lines.push(callsLine(key, tri));
  if (tri.rule) {
    const s = ruleSettle(key, tri.rule, { state, reg, now, by: 'push', lines, hand });
    return result({ routed: EXIT.GO_ON, held: EXIT.NOTHING_YET, busy: EXIT.NOTHING_YET }[s] ?? EXIT.SHOW_PERSON, { admitted: false, batch: null });
  }
  if (tri.held) {
    lines.push(heldLine([key], tri.held));
    return result(EXIT.NOTHING_YET);
  }
  const { rec, why } = tri;
  if (!rec) {
    const t = triageFailed({ key, why, reg, now, lines, handed, issue: jira.issue });
    writeIntake(state, reg);
    return result(t === 'handed' ? EXIT.SHOW_PERSON : EXIT.NOTHING_YET);
  }
  const s = await settle(key, rec, { state, reg, now, by: 'push', started: null, lines, admitted, hand });
  if (s.routeHeld) lines.push(heldLine([key], s.routeHeld));
  const code = { admitted: EXIT.GO_ON, retry: EXIT.NOTHING_YET, start_failed: EXIT.NOTHING_YET, held: EXIT.NOTHING_YET }[s.result] ?? EXIT.SHOW_PERSON;
  return result(code, { admitted: s.result === 'admitted', batch: s.batch ?? null });
}

// Lines a push left for the next supervisor tick's report, kept in <state>/intake.pushed until a tick
// takes them.
const pushedPath = (state) => join(state, 'intake.pushed');
function noteForTick(state, lines) {
  try { appendFileSync(pushedPath(state), `${lines.join('\n')}\n`); } catch { /* the push still printed them */ }
}
// Whether a push has left lines no tick has taken yet: the tick it started is one to run.
export const pushWaiting = (state) => existsSync(pushedPath(state));
// The lines pushes left since the last tick took them, taken: -> [line].
export function takePushed(state) {
  const file = pushedPath(state);
  const taken = `${file}.${process.pid}`;
  try { renameSync(file, taken); } catch { return []; }
  try { return readFileSync(taken, 'utf8').split('\n').filter(Boolean); } finally { rmSync(taken, { force: true }); }
}

// Starts a supervisor tick now rather than at its next interval: the repo's agent where it is loaded
// (launchctl kickstart, or the systemd service started), so the tick runs as every other does; else
// supervisor.mjs tick from the repo root. -> the line saying which.
function wakeSupervisor() {
  let slug;
  try { slug = E.repoSlug(); } catch { slug = null; }
  if (slug && backend() === 'launchd' && supervisorLoaded(slug)) {
    const r = spawnSync('launchctl', ['kickstart', `${launchdDomain()}/${supervisorLabel(slug)}`], { encoding: 'utf8' });
    if (r.status === 0) return `intake: started a supervisor tick now (${supervisorLabel(slug)})`;
  } else if (slug && backend() === 'systemd' && supervisorLoaded(slug)) {
    const r = systemctl('start', '--no-block', `${supervisorLabel(slug)}.service`);
    if (r.status === 0) return `intake: started a supervisor tick now (${supervisorLabel(slug)}.service)`;
  }
  let cwd = process.cwd();
  try { const root = E.repoRoot(); if (existsSync(root)) cwd = root; } catch { /* from here */ }
  try {
    const child = spawn(process.execPath, [supervisorMjs(), 'tick'], { cwd, env: process.env, detached: true, stdio: 'ignore' });
    child.unref();
    return 'intake: started a supervisor tick now (supervisor.mjs tick)';
  } catch (e) {
    return `intake: could not start a supervisor tick (${e.message}): the next interval picks it up`;
  }
}

// ---- an already-covered question answered build, narrow or drop ---------------------------------
// A ticket refused as already covered (covered.mjs askCovered) is admitted again once the person answers
// its question, with no /desk-admit: `build` at the next supervisor tick (its refusal no longer holds,
// covered.mjs coveredRefusal), `narrow` once its Jira ticket was updated after the answer (the person
// answers, then edits its criteria), when the triage judges the narrowed ticket afresh. Measuring from
// the answer leaves out desk's own writes in the call that asked (its size or design filled, its
// assignee set), which all come before it. `drop` is acted on in Jira (covered.mjs dropCovered), and
// intake and candidates.mjs leave the ticket out until it is edited (covered.mjs droppedWhy), unless the
// ticket has moved past the answer (dropOvertaken): then the drop writes nothing to Jira, and a merged
// PR of one in no queue closes it as any merge does (covered.mjs closeMerged). Each answer
// is acted on once, recorded in the repo's <state>/covered-readmit.json by its ask id; an admit a usage
// limit or a busy intake stopped, or a drop whose Jira call failed, is tried again at a later tick. Answers older than READMIT_WINDOW_MS are
// left to the person.
const pendingAnswers = (state, now, choices) => {
  const done = readmitDone(state);
  return answeredAsks(E.repoStateOf(state)).flatMap((a) => {
    const key = coveredKey(a);
    if (!key || !choices.includes(a.chose)) return [];
    const was = done[a.id];
    if ((was && !was.retry) || !(now - Date.parse(a.answered_at) < READMIT_WINDOW_MS)) return [];
    return [{ id: a.id, key, chose: a.chose, answered_at: a.answered_at, finding: coveredFinding(a), ...(a.approved_lane_c ? { approvedLaneC: true } : {}), ...(was ? { tries: was.tries ?? 1, tried_at: was.at } : {}) }];
  });
};
// A drop whose Jira calls failed this many times is left to desk's state.
const DROP_TRIES = 3;
// The build or narrow answers to covered questions not yet acted on: [{id, key, chose, answered_at, finding}],
// with `approvedLaneC` where the admit it refused carried --approved-lane-c.
export const coveredAnswers = (state, now = Date.now()) => pendingAnswers(state, now, ['build', 'narrow']);
// The drop answers not yet acted on, as coveredAnswers gives them.
export const coveredDrops = (state, now = Date.now()) => pendingAnswers(state, now, ['drop']);
const recordAnswer = (state, id, entry, lines) => {
  const f = readJson(readmitPath(state), {}) ?? {};
  f.done = { ...(f.done ?? {}), [id]: entry };
  try { writeFileSync(readmitPath(state), `${JSON.stringify(f, null, 2)}\n`); } catch (e) { lines.push(`intake: ${entry.key}'s ${entry.chose} answer could not be recorded (${e.message})`); }
};
// The queues of this repo's batches.
const repoQueues = () => [...new Set([E.queueFile(), ...listBatches().map((b) => b.queue)])].filter((f) => existsSync(f)).map((f) => readQueueAt(f));
const everyPr = (key) => { try { return ticketPrs(key, ['open', 'merged', 'closed']); } catch { return null; } };
// Why pending drop `a` (coveredDrops) is not acted on in Jira, or null. `updated` is the ticket's Jira
// `updated` time. {superseded}: since the answer it was edited, answered again, admitted or got a PR, so
// the drop no longer holds; {held}: it has a PR older than the answer, so the drop does not close it but
// it stays left out of triage; {unread}: that could not be told, so a later tick looks again. With either
// of the first two, `merged` is the merged PR that closes it: none is open, and no queue's pass would.
function dropOvertaken(state, a, { updated, queuesOf, prsOf }) {
  const since = Date.parse(a.answered_at);
  const after = (at) => Date.parse(at) > since;
  // A retry counts edits from its last try, whose own Jira writes moved `updated`.
  if (jiraTime(updated) > Date.parse(a.tried_at ?? a.answered_at) + EDIT_GRACE_MS) return { superseded: a.tries ? 'was edited since desk last tried Jira' : 'was edited since the answer' };
  const again = answeredAsks(E.repoStateOf(state)).find((x) => coveredKey(x) === a.key && after(x.answered_at));
  if (again) return { superseded: `was answered ${again.chose} since` };
  const entry = readIntake(state).tickets[a.key];
  if (['admitted', 'held'].includes(entry?.outcome) && after(entry.at)) return { superseded: 'was admitted again since the answer' };
  let queues;
  try { queues = queuesOf(); } catch (e) { return { unread: `a batch's queue could not be read (${e.message})` }; }
  if (queues.some((q) => after(q.tickets?.[a.key]?.added_at))) return { superseded: 'was admitted again since the answer' };
  const prs = prsOf(a.key);
  if (!prs) return { unread: 'whether it has a PR could not be read from GitHub' };
  const said = (p) => `PR #${p.number} (${String(p.state).toLowerCase()})`;
  const open = prs.find((p) => p.state === 'OPEN');
  const landed = prs.find((p) => p.state === 'MERGED');
  const merged = !open && landed && !queues.some((q) => q.tickets?.[a.key]) ? { merged: landed } : {};
  const later = prs.find((p) => after(p.createdAt));
  if (later) return { superseded: `got ${said(later)} since the answer`, ...merged };
  const live = open ?? landed;
  return live ? { held: `has ${said(live)}`, ...merged } : null;
}
// Acts on each answered ticket: `updatedOf(key)` is its Jira `updated` time (null unread), `admit(key, {approvedLaneC})`
// admitByHand's result, `drop(key, finding)` and `close(key, pr)` covered.mjs dropCovered's and
// closeMerged's, `queuesOf()` and `prsOf(key)` what dropOvertaken reads, and `clock()` the time a drop is
// recorded at, after its Jira writes. -> {lines}
export async function readmitCovered(state = E.stateDir(), { now = Date.now(), updatedOf = (k) => jiraIssue(k)?.fields?.updated ?? null,
  admit = (k, opts) => admitByHand([k], { state, by: 'answer', ...opts }), drop = (k, finding) => dropCovered(k, finding),
  close = (k, pr) => closeMerged(k, pr, { ask: (text) => addAsk(E.repoStateOf(state), text, Date.now(), { on: k }) }), queuesOf = repoQueues, prsOf = everyPr, clock = () => Date.now() } = {}) {
  const lines = [];
  for (const a of coveredDrops(state, now)) {
    const said = (text) => lines.push(`intake: ${a.key} answered drop on its already-covered question: ${text}`);
    const entry = { key: a.key, chose: 'drop', finding: a.finding };
    const untouched = a.tried_at ?? a.answered_at;
    const updated = updatedOf(a.key);
    const { unread, merged, ...o } = dropOvertaken(state, a, { updated, queuesOf, prsOf }) ?? {};
    if (unread) { said(`${a.key} not changed in Jira: ${unread}; the next tick tries again`); continue; }
    const moved = o.superseded ?? o.held;
    const left = moved ? `${a.key} ${moved}, so the drop is ${a.tries ? 'not retried' : 'not acted on'}` : '';
    if (moved && !merged) {
      said(left);
      recordAnswer(state, a.id, { ...entry, at: untouched, jira: null, tries: a.tries ?? 0, ...o }, lines);
      continue;
    }
    const d = updated == null ? { did: null, retry: true, line: `${a.key} not changed in Jira: whether it was edited since the answer could not be read; desk's state keeps the drop` }
      : merged ? close(a.key, merged) : drop(a.key, a.finding);
    const tries = (a.tries ?? 0) + 1;
    const retry = !!d.retry && tries < DROP_TRIES;
    const line = left ? `${left}; ${d.line}` : d.line;
    said(d.retry && !retry ? `${line}; not retried after ${tries} tries` : line);
    // Recorded even when a Jira call failed, timed after the try, so a write it did make is not read as an
    // edit. A try that read no `updated` wrote nothing and keeps its time, so an edit before it still counts.
    recordAnswer(state, a.id, { ...entry, ...o, at: updated == null ? untouched : new Date(Math.max(now, clock())).toISOString(), jira: d.did, tries, ...(retry ? { retry: true } : {}) }, lines);
  }
  for (const a of coveredAnswers(state, now)) {
    if (a.chose === 'narrow') {
      const up = jiraTime(updatedOf(a.key));
      if (!(up > Date.parse(a.answered_at))) continue;
    }
    const r = await admit(a.key, { approvedLaneC: !!a.approvedLaneC });
    const said = (r?.lines ?? []).filter((l) => l.includes(a.key) && !isProgress(l)).pop();
    lines.push(`intake: ${a.key} answered ${a.chose} on its already-covered question: ${said ?? (r?.admitted?.includes(a.key) ? `admitted ${a.key}` : 'not admitted')}`);
    // Busy or a usage limit: nothing settled it, so a later tick admits it again.
    if (r?.ran === false || r?.limited?.includes(a.key)) continue;
    recordAnswer(state, a.id, { key: a.key, chose: a.chose, at: new Date(now).toISOString(), admitted: !!r?.admitted?.includes(a.key) }, lines);
  }
  return { lines };
}

export function forget(key, state = E.stateDir()) {
  const reg = readIntake(state);
  if (!reg.tickets[key]) return false;
  delete reg.tickets[key];
  writeIntake(state, reg);
  return true;
}

// What each subcommand runs, given its arguments and the CLI's own: { json, usage, EXIT, print, printed,
// admitting }, whose `admitting` an admit sets to its tickets.
export const SUBCOMMANDS = {
  async run(rest, { json }) {
    const r = await runIntake({ force: rest.includes('--force') });
    if (json) console.log(JSON.stringify(r));
    else console.log(r.lines.length ? r.lines.join('\n') : r.ran ? 'intake: nothing new' : 'intake: not run (no §3b Intake query, or not due)');
  },
  async admit(rest, cli) {
    const { json, EXIT, print, printed } = cli;
    if (rest.filter((a) => !a.startsWith('--')).length <= ['--by', '--into', '--base', '--assign'].filter((f) => rest.includes(f)).length) cli.usage();
    const byAt = rest.indexOf('--by');
    const intoAt = rest.indexOf('--into');
    const baseAt = rest.indexOf('--base');
    const assignAt = rest.indexOf('--assign');
    const keys = rest.filter((a, i) => !a.startsWith('--') && ![byAt, intoAt, baseAt, assignAt].some((at) => at >= 0 && i === at + 1));
    cli.admitting = [...new Set(keys)];
    const base = baseAt >= 0 ? rest[baseAt + 1] : null;
    const badBase = baseAt >= 0 && E.branchProblem(base);
    if (badBase) { console.error(`intake: --base wants a branch name (${badBase})`); process.exit(EXIT.SHOW_PERSON); }
    if (baseAt >= 0 && (intoAt >= 0 || rest.includes('--session'))) { console.error('intake: --base starts or joins the batch on that branch: it takes no --into or --session'); process.exit(EXIT.SHOW_PERSON); }
    const by = byAt >= 0 ? rest[byAt + 1] : 'hand';
    const into = intoAt >= 0 ? rest[intoAt + 1] : null;
    if (!E.SAFE_ID.test(by ?? '')) { console.error('intake: --by wants a name with no spaces'); process.exit(EXIT.SHOW_PERSON); }
    if (intoAt >= 0 && !E.SAFE_ID.test(into ?? '')) { console.error('intake: --into wants a batch name'); process.exit(EXIT.SHOW_PERSON); }
    const approvedLaneC = rest.includes('--approved-lane-c');
    if (approvedLaneC && byAt < 0) { console.error('intake: --approved-lane-c wants --by <who>, naming who approved it'); process.exit(EXIT.SHOW_PERSON); }
    const assign = assignAt >= 0 ? rest[assignAt + 1] : null;
    if (assignAt >= 0 && !['yes', 'no'].includes(assign)) { console.error('intake: --assign wants yes or no'); process.exit(EXIT.SHOW_PERSON); }
    const r = await admitByHand(keys, { by, front: rest.includes('--front'), into, base, session: rest.includes('--session'), assign, untilRelease: rest.includes('--until-release'), approvedLaneC, draftCriteria: rest.includes('--draft-criteria'), onLine: json ? (line) => printed.push(line) : print });
    if (json) console.log(JSON.stringify(r));
    else if (r.ran === false) r.lines.forEach(print);
    if (r.ran === false || r.refused.length) process.exitCode = EXIT.SHOW_PERSON;
  },
  async push(rest, { json, usage }) {
    if (rest.filter((a) => !a.startsWith('--')).length !== 1) usage();
    const r = await pushTicket(rest.find((a) => !a.startsWith('--')));
    console.log(json ? JSON.stringify(r) : r.lines.join('\n'));
    process.exitCode = r.code;
  },
  async readmit(rest, { json }) {
    const r = await readmitCovered();
    console.log(json ? JSON.stringify(r) : r.lines.join('\n'));
  },
  forget(rest, { usage }) {
    if (!rest[0] || !E.SAFE_ID.test(rest[0])) usage();
    console.log(forget(rest[0]) ? `intake: ${rest[0]} forgotten: the next intake triages it again if the query still finds it` : `intake: ${rest[0]} is not in the register`);
  },
};

if (isMain(import.meta.url, process.argv[1])) {
  const { EXIT, crashShowsPerson, describeCrash } = await import('./batch-state.mjs');
  const [cmd, ...rest] = process.argv.slice(2);
  const json = rest.includes('--json');
  // An admit's tickets and the lines it has said (with --json, kept for the report): one that ends any other way than its own summary (a
  // refused flag, a crash, an await nothing settles) still prints one as it exits.
  const printed = [];
  const print = (line) => { printed.push(line); console.log(line); };
  const usage = () => {
    console.error('usage: intake.mjs run [--json] [--force] | intake.mjs push <TICKET> [--json] | intake.mjs readmit [--json] | intake.mjs forget <TICKET> | intake.mjs admit <TICKET>... [--by <who>] [--into <batch> | --base <branch>] [--session] [--front] [--until-release] [--approved-lane-c] [--draft-criteria] [--assign yes|no] [--json]');
    process.exit(EXIT.SHOW_PERSON);
  };
  const cli = { json, usage, EXIT, print, printed, admitting: [] };
  process.on('exit', (code) => {
    if (json || !cli.admitting.length || printed.some((l) => l.startsWith('summary: '))) return;
    print(cutOffSummary(cli.admitting, printed));
    if (!code) process.exitCode = EXIT.SHOW_PERSON;
  });
  crashShowsPerson((e) => (json ? console.log(JSON.stringify({ ran: false, error: describeCrash(e), lines: [`intake: failed: ${describeCrash(e)}`, ...(cli.admitting.length ? [cutOffSummary(cli.admitting, printed)] : [])] })) : console.error(`intake: ${describeCrash(e)}`)));
  // Named before the arguments are checked, so a flag given no value is one more refusal that says what became of them.
  if (cmd === 'admit') cli.admitting = [...new Set(rest.filter((a) => E.SAFE_ID.test(a) && /^[A-Z][A-Z0-9]*-\d+$/.test(a)))];
  readThrough(await readAsPass());
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest, cli);
}
