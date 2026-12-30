#!/usr/bin/env node
// Turn a set of triage records into a batch plan: admission, collisions, Jira dependencies, the merge
// order by blast radius, and the one batch of questions to put to the user before any code is written. It reads the
// triage records (with the facts ticket-facts.mjs merged into them), the live ticket only for one it would park or ask
// about (to triage it again first if it changed since), and, for an epic batch,
// $DESK_STATE/expansion.json from expand-parent.mjs and the feature plan the orchestrator drafts into
// $DESK_STATE/feature.json. Seeding the queue (AUTOPILOT_WRITE_QUEUE), it logs each call it took on
// triage's judgement to the decision log (decisions.mjs), and admits each ticket whose Jira Repository
// names another configured repo into that repo instead (intake.mjs admit, run in its checkout).
// Exits 0 when every ticket can start with nothing to put to the person first, or 11 (show the
// person) when one needs them before Stage 3 (`needs_person`) and on any refusal or error: EXIT in
// batch-state.mjs. With --json, stdout is one object: status (go_on | show_person | error), code,
// message (the plan), needs_person ({ticket, why, detail}; why is question, lint,
// challenge_inconclusive, challenge_not_run, parked or feature_plan) and notify.
import { existsSync, renameSync } from 'node:fs';
import { withApproval } from './approved-lane-c.mjs';
import { cutText } from './cut-text.mjs';
import { readSettled } from './moved-out.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { laneUnchecked, lanePark, needsPersonLane, designGap, designPark, sizePark, labelPark, stepLabel, blockerHold, triageGate, startWithout, EXIT, crashShowsPerson, describeCrash, readTriage, readJsonOrRefuse, readQueue, triageAsidePath, unfinishedParkText, inheritedBlockers, containerSubtasks, ticketFinished, capacityHold, HELD_PREFIX } from './batch-state.mjs';
import { newPark } from './queue-writer.mjs';
import { coveredPark } from './covered.mjs';
import { stateDir, runBin, queueFile, jiraName, githubHandle, configValue, configValues, isNone, batchBase, permission, ticketKind, SAFE_ID, workerLocation, workerLocalShare, workerBudget, levers, ghRepo, slugOf,
  cloudEnvironment, cloudEnvSharers, repoPlacement, admitInRepo, personStepLabels, personInputLabels, refactorLabels, scopeEntry } from './desk-env.mjs';
import { decisionEntry, appendDecisions } from './decisions.mjs';
import { liveChange } from './triage-inputs.mjs';
import { placement, featureRole, runsText, cliNamesEnvironment, designFetchSetting, LOCAL_SHARE } from './cloud-worker.mjs';
import { SIZES, queueEpic } from './desk-q-eta.mjs';
import { belongsElsewhere, finished, siblingEpicBatch, listBatches } from './batches.mjs';
import { MAIN_FIRST_ROW, mainFirstMode, mainFirstWhy } from './main-first.mjs';
import { ownRow, ownPerm, rowUnset, ownTicket, ownPlan, unownedLine, askLine } from './own-ticket.mjs';
import { perTicketDb } from './health.mjs';
import { appendOnlyFrom, sharedFiles } from './scope-report.mjs';
import { leverOnFor } from './lever-pin.mjs';
import { ownedIds } from './spine-check.mjs';
import { raisedElsewhere } from './raised-in.mjs';
import { SPAWN_ORDER_RULE, KEEP_ORDER_RULE, bySpawnOrder, blockersFirst, reach, plannedFiles, strongGroups, sweepFiles } from './spawn-order.mjs';

const AS_JSON = process.argv.includes('--json');
// --keep-order: spawn in the order the tickets were named (blockers still first), not by what they gate.
const KEEP_ORDER = process.argv.includes('--keep-order');
const plan = [];
const say = (s) => (AS_JSON ? plan.push(s) : console.log(s));
function verdict(status, message, needsPerson = []) {
  const code = status === 'go_on' ? EXIT.GO_ON : EXIT.SHOW_PERSON;
  if (AS_JSON) console.log(JSON.stringify({ status, code, message, needs_person: needsPerson, notify: code === EXIT.SHOW_PERSON }));
  else if (status === 'error') console.error(message);
  return code;
}
const refuse = (message) => process.exit(verdict('error', message));
crashShowsPerson((e) => verdict('error', describeCrash(e)));
const STATE = stateDir();
const QUEUE = join(runBin(), 'queue.mjs');
// --assign yes|no: the person's answer, at §3 jira-assign-self (a GitHub issue: gh-issue-edit) `ask`, to
// whether seeding assigns them the plan's unassigned tickets.
const ASSIGN_AT = process.argv.indexOf('--assign');
const ASSIGN = ASSIGN_AT >= 0 ? process.argv[ASSIGN_AT + 1] : null;
if (ASSIGN_AT >= 0 && !['yes', 'no'].includes(ASSIGN)) refuse('plan-batch: --assign wants yes or no');
const tickets = process.argv.slice(2).filter((a, i, all) => a !== '--json' && a !== '--keep-order' && a !== '--assign' && all[i - 1] !== '--assign');
if (!tickets.length) refuse('usage: plan-batch.mjs [--json] [--keep-order] [--assign yes|no] <TICKET> [<TICKET> ...]');

// A record triage.sh has set aside (`<KEY>.earlier.json`) means the ticket's last triage did not finish.
// It is planned on that record, so the rest of the batch is planned round it, and held (untriaged): nothing
// it says is verified, so it never starts, whatever record is at the live path.
const recordPath = (t) => join(STATE, 'triage', `${t}.json`);
const asidePath = (t) => triageAsidePath(STATE, t);
const unfinished = new Set();
const records = [];
// The rows already in this queue, by ticket (an epic's child is admitted before its plan is seeded).
let inQueue = {};
try { inQueue = readSettled(queueFile()).tickets ?? {}; } catch { /* no queue yet */ }
for (const t of tickets) {
  if (!SAFE_ID.test(t) || t.includes('..')) refuse(`'${t}' is not usable as a ticket id`);
  const aside = existsSync(asidePath(t)) ? readJsonOrRefuse(asidePath(t), `re-run triage.sh ${t}`) : null;
  if (!aside && !existsSync(recordPath(t))) refuse(`missing triage record for ${t} — run triage.sh ${t}`);
  if (existsSync(asidePath(t))) unfinished.add(t);
  // A lane C one the person approved stays the lane B it was admitted as.
  records.push(withApproval(aside ?? readTriage(STATE, t), inQueue[t]?.approved_lane_c));
  const elsewhere = belongsElsewhere(t, records.at(-1), queueFile());
  // Queued already in the repo its Jira Repository names: handOver finds it in place there.
  const inPlace = elsewhere?.repo && repoPlacement(records.at(-1).repository)?.ghRepo === elsewhere.repo;
  if (elsewhere && !inPlace) refuse(`${elsewhere.why}: leave it out of this plan`);
}

// Ownership boundary, the ticket equivalent of desk-clearance's "only your own PRs".
// Someone else's ticket is reported, never worked — they may already be on it, and a
// surprise branch against their ticket is worse than doing nothing. Jira reports the
// assignee by display name, so the owner is config §1's Jira display name. No default:
// a wrong name would admit someone else's tickets. With config §4 Tracker `none` a ticket is either
// a GitHub issue (`issue-<n>`), whose assignee is a GitHub login and is tested against config §1's
// GitHub handle (logins are case-insensitive), or a plain description, which has no assignee. A GitHub
// issue still in flight from before the row changed to a tracker (ticketKind kind issue) is tested the
// same way. Each owner is read only when a ticket needs it, so an unset one refuses only then.
const noTracker = /^none\b/i.test(configValue('tracker') ?? '');
const byGithub = (r) => noTracker || ticketKind(r.ticket).kind === 'issue';
const owners = {};
const ownerFor = (github) => {
  const k = github ? 'github' : 'jira';
  if (!(k in owners)) { try { owners[k] = github ? githubHandle() : jiraName(); } catch (e) { refuse(e.message); } }
  return owners[k];
};
const isOwnerOf = (r) => (byGithub(r) ? String(r.assignee).toLowerCase() === ownerFor(true).toLowerCase() : r.assignee === ownerFor(false));
const notOurs = records.filter((r) => r.assignee && !isOwnerOf(r));
const ours = records.filter((r) => !r.assignee || isOwnerOf(r));

// A ticket whose Jira Repository (ticket-facts.mjs) names another repo is never built here. One
// configured on this computer is handed to that repo when the queue is seeded (handOver); one that is
// not is asked about. Neither goes in this queue. A ticket here blocked by a handed one is held until
// that one is Done in Jira, since its code lands in the other repo, never on this base.
const placedIn = Object.fromEntries(ours.map((r) => [r.ticket, repoPlacement(r.repository)]));
const elsewhere = (r) => placedIn[r?.ticket] ?? null;
const handedOff = (k) => !!elsewhere({ ticket: k }) && !elsewhere({ ticket: k }).unknown;
const handed = ours.filter((r) => handedOff(r.ticket));
const unplaced = ours.filter((r) => elsewhere(r)?.unknown);
const here = ours.filter((r) => !elsewhere(r));
// The tickets built here that no one has: seeding makes each the person's before it is placed,
// at §3 jira-assign-self `yes` (a GitHub issue: gh-issue-edit), on the person's one answer at `ask`;
// at `no` each is seeded unassigned. ownTicket reads the assignee again, and never moves one someone has.
const unownedHere = here.filter((r) => !r.assignee && r.type !== 'Epic' && ownRow(r.ticket)).map((r) => ({ key: r.ticket, row: ownRow(r.ticket), perm: ownPerm(ownRow(r.ticket)) }));
const own = ownPlan(unownedHere, ASSIGN);
const awayWhy = (r) => (elsewhere(r).unknown
  ? `its Jira Repository, ${elsewhere(r).repository}, is ${elsewhere(r).slugs.length ? `the name of ${elsewhere(r).slugs.length} repos configured on this computer (${elsewhere(r).slugs.join(', ')})` : 'no repo configured on this computer'}`
  : `its Jira Repository is ${elsewhere(r).repository}, so it runs in ${elsewhere(r).ghRepo}`);

// Admission. C parks at triage: it needs an agreed plan or a product answer before any code. D runs
// when every Claude Design canvas its Design section links is saved on the base or snapshotted, since
// the worker builds from it and the PR's canvas table is where it is agreed; a design only in Figma,
// or a canvas not on the base, parks. A ticket sized L or XL parks too: it is to be split, not run
// whole. Those parks are still planned: their blockers go in held_by beside the park, which always
// wins over the hold, so a release can never send one to a headless worker.
// A ticket labelled as the person's own step (config §4 Person-step or Person-input labels) parks on
// that whatever its lane or size: no worker takes it. A ticket a Person-step one blocks merges after it
// instead of waiting on it; one a Person-input step blocks waits on it, as its build reads what it makes.
const STEP_LABELS = personStepLabels();
const INPUT_LABELS = personInputLabels();
const stepPark = (r) => labelPark(r, STEP_LABELS, INPUT_LABELS);
const stepParked = (r) => stepPark(r) !== null;
const inputStep = (r) => stepLabel(r?.labels, INPUT_LABELS) !== null;
const stepped = here.filter(stepParked);
const laneOk = (r) => !stepParked(r) && ['A', 'B', 'D', 'E'].includes(r.lane) && !needsPersonLane(r);
const sizeParked = (r) => laneOk(r) && sizePark(r.size) !== null;
const parked = here.filter((r) => !stepParked(r) && needsPersonLane(r));
// A C or D whose challenge could not read the code is shown as unchecked and asked about.
const unchecked = parked.filter(laneUnchecked);
const failedReads = (r) => (r.lane_challenge?.failed_reads ?? []).join('; ') || 'none listed';
const sized = here.filter(sizeParked);
// A ticket in any lane that links a Claude Design canvas no worker can read parks until a session
// snapshots it. It is still planned (its blockers, collisions and spine hold), so its held_by is
// written beside the design park and a requeue holds it behind what has not merged (queue.mjs requeue).
const designParked = (r) => laneOk(r) && !sizeParked(r) && designPark(r) !== null;
const undesigned = here.filter(designParked);
// A ticket triage found mostly covered by code the repo already has (covered.mjs) parks on the person's
// call, build, narrow or drop, as intake refuses it; it is planned like a design park.
const coveredParked = (r) => laneOk(r) && !sizeParked(r) && !designParked(r) && coveredPark(r, STATE) !== null;
const covered = here.filter(coveredParked);
let admitted = here.filter((r) => laneOk(r) && !sizeParked(r));
// Every ticket this batch will build, now or once a person has settled its park: its Blocks links are
// read, and it holds what it blocks. The person's own steps are not built, so they hold nothing.
const planned = here.filter((r) => !stepParked(r));
const plannedKeys = new Set(planned.map((r) => r.ticket));
// A ticket whose last triage did not finish (unfinished, above) waits for one that does.
const untriaged = (r) => unfinished.has(r.ticket) && !stepParked(r);
const untriagedPark = (r) => (untriaged(r) ? unfinishedParkText(r.ticket) : null);
const waiting = here.filter(untriaged);
// The park a planned ticket has of its own (triage, lane, size or design), which any hold waits beside.
const ownPark = (r) => (untriaged(r) ? untriagedPark(r)
  : laneUnchecked(r) ? `lane ${r.lane}, UNCHECKED — the challenge could not read the code; confirm or re-lane`
  : needsPersonLane(r) ? `lane ${r.lane} — ${r.lane === 'D' ? `${designGap(r)}, so ` : ''}run manually`
  : sizeParked(r) ? sizePark(r.size)
  : designParked(r) ? designPark(r)
  : coveredParked(r) ? coveredPark(r, STATE)
  : null);

// Collision detection. Two tickets that touch the same file conflict on it, and each is blind to a
// helper the other just added, so their merges are ordered (the merge chain, below), and at §3b
// "Overlap holds" `start` the later one does not start until the earlier one's PR merges. A file §4 Append-only paths covers is only added to,
// so sharing it is no collision; a row that is not a list of globs reads as none and is said below.
const appendOnly = appendOnlyFrom(() => configValues('append-only-paths'));
const collisions = [];
for (let i = 0; i < admitted.length; i++) {
  for (let j = i + 1; j < admitted.length; j++) {
    const shared = sharedFiles(admitted[i].files_in_scope, admitted[j].files_in_scope, appendOnly.globs);
    if (shared.length) collisions.push({ a: admitted[i].ticket, b: admitted[j].ticket, shared });
  }
}

// Blast radius: the change kind triage judged (change_kind), largest first. A move merged after an
// edit to what it moves conflicts badly, and git will not follow an added file across it, so the
// edit's new files strand at the old path; the same two the other way round usually merge cleanly.
const KINDS = {
  relocate: 'moves, renames or deletes files: lands before anything that edits what it moves',
  schema: 'changes a schema: lands before the shared code and surfaces that read it',
  shared: 'changes shared code: lands before the single-surface work that uses it',
  surface: 'touches one surface: lands after anything wider',
};
const KIND_ORDER = Object.keys(KINDS);
const kindOf = (r) => (KIND_ORDER.includes(r.change_kind) ? r.change_kind : null);
// A record with no kind (triage before it was asked for) is ordered as surface work, and said to be.
const radius = (r) => (kindOf(r) ? KIND_ORDER.indexOf(kindOf(r)) : KIND_ORDER.length - 1);
const kindLabel = (r) => kindOf(r) ?? 'surface (no kind recorded)';
const named = (r) => records.indexOf(r);
const sizeRank = (r) => { const i = SIZES.indexOf(String(r.size ?? '').toUpperCase()); return i < 0 ? SIZES.length : i; };
const mergesFirst = (a, b) => radius(a) - radius(b) || sizeRank(a) - sizeRank(b) || named(a) - named(b);

// Dependencies from Jira "is blocked by" links (ticket-facts.mjs). A blocker in the batch holds its
// successor until the blocker's PR merges (merge-driver.sh release_chain releases anything parked
// "held by orchestrator" once every --deps predecessor has merged). A ticket parked for its own reason
// is held the same way, its held_by beside its park, and a blocker parked for its own reason holds
// what it blocks like any other. Anything the batch cannot settle by itself is a question, never a
// silent "no blockers": a blocker outside the batch that is not done and that triage did not judge
// (outsideHolds, below), a blocker the batch will not build (someone else's, another repo's, or the
// person's step), and a link list that was never read. An epic's container stories
// hand their links to the subtasks that replaced them.
const expansionPath = join(STATE, 'expansion.json');
// Only the expansion of this batch's own epic (queue.mjs set-batch epic=<KEY>): a file left by an
// earlier epic must not reshape an unrelated batch.
const batchEpic = queueEpic(queueFile());
const expansion = existsSync(expansionPath)
  ? readJsonOrRefuse(expansionPath, `re-run expand-parent.mjs ${batchEpic ?? '<epic>'}`)
  : null;
const containers = expansion && batchEpic && expansion.parent === batchEpic ? (expansion.containers ?? {}) : {};
const byKey = Object.fromEntries(records.map((r) => [r.ticket, r]));
const admittedKeys = new Set(admitted.map((r) => r.ticket));
const added = {};      // ticket -> questions plan-batch adds
const notes = {};      // ticket -> plan lines
const preds = {};      // ticket -> in-batch blockers it is held behind
const mergeOrder = {}; // ticket -> in-batch tickets whose PRs it merges after, starting meanwhile (merge_order)
const holdWhy = {};    // ticket -> blocker -> what makes it one (a Jira link, or the feature plan)
// ticket -> the start holds it carries for a shared file alone (overlap_held): the only ones a parked
// holder's file-claim release lifts (pass/parks.mjs decideClaimRelease). Any other reason for the pair
// takes it out.
const overlapHeld = {};
const because = (t, p, why) => { const w = (holdWhy[t] ??= {}); w[p] = w[p] ? `${w[p]}; ${why}` : why; };
// A start hold carries the merge order with it, so it replaces a merge-order hold on the same pair.
const holdBehind = (t, p, why) => {
  if (t === p) return;
  if (!preds[t]?.includes(p)) (preds[t] ??= []).push(p);
  if (mergeOrder[t]?.includes(p)) mergeOrder[t] = mergeOrder[t].filter((x) => x !== p);
  if (overlapHeld[t]?.includes(p)) overlapHeld[t] = overlapHeld[t].filter((x) => x !== p);
  because(t, p, why);
};
// Config §3b "Overlap holds": at `merge` (the default) a shared file, or an in-batch Jira blocker
// triage judged needs only to merge, orders the merges (merge_order, held by the merge driver and
// lifted by the pass once the named ticket's PR merges) rather than holding the start.
const OVERLAP_START = (() => { try { return String(configValue('overlap-holds') ?? '').trim().replace(/^`|`$/g, '').toLowerCase() === 'start'; } catch { return false; } })();
const mergeBehind = (t, p, why) => {
  if (t === p) return;
  if (!preds[t]?.includes(p) && !mergeOrder[t]?.includes(p)) (mergeOrder[t] ??= []).push(p);
  because(t, p, why);
};
const ask = (t, q) => (added[t] ??= []).push(q);
const note = (t, n) => (notes[t] ??= []).push(n);
let otherLinks = 0;
// An open blocker in no batch, as triage called it in `blocker_needs` and as intake acts on it
// (batch-state.mjs blockerHold): one the ticket needs to build holds it (held_outside, lifted by pass.mjs
// once the blocker is Done and on the base); one it needs only to merge holds its merge (merge_after);
// one it does not need starts without it, a call taken where §3 autopilot-judgement is yes. With no
// call recorded, it is asked. So is a blocker inherited from a container story: the pass checks a
// held_outside key against the ticket's own links, and would read an inherited one as unlinked and
// release it while it is still open.
const outsideHolds = {};  // ticket -> blockers in no batch it is held behind
const mergeAfter = {};    // ticket -> the person's steps it merges after (merge_after), built meanwhile
const stepAfter = {};     // ticket -> Set of its merge_after keys that are the person's steps lifted once Done in Jira
const taken = [];         // {ticket, decision}: calls plan-batch takes on triage's judgement
const judgement = permission('autopilot-judgement') === 'yes';
// Config §3b "Epic sibling sync": an open blocker queued in another epic's live batch (batches.mjs
// siblingEpicBatch) merges to that epic's base, so a hold on it here clears only once it reaches this
// base through the default branch. At yes the ticket joins that batch instead (the moves, below); at no,
// or where it cannot go, it is held as any blocker in no batch is, and the hold names the row.
const SIBLING_SYNC = (() => { try { return String(configValue('epic-sibling-sync') ?? '').trim().replace(/^`|`$/g, '').toLowerCase() === 'yes'; } catch { return false; } })();
const siblings = {};      // ticket -> [{ k, b, sib }]: its open blockers in a sibling epic's batch, at yes
const siblingSays = (sib, stays) => `; ${sib.blocker} is in batch ${sib.name} (epic ${sib.epic}), which reaches this base only through the default branch: config §3b "Epic sibling sync" is ${stays ? `yes, but it stays here: ${stays}` : 'no'}`;
// An open blocker in no batch of this plan, judged as intake judges it (blockerHold): the person's step
// and triage's call, the one that holds more winning, on its own link only (see outsideHolds, above).
// `also` is added to what the plan and the hold say about it.
function outsideBlocker(t, r, b, k, also = '') {
  const status = b.category === 'indeterminate' ? 'in progress' : 'not started';
  const hold = r.blockers.some((x) => x?.key === k) ? blockerHold(b, r, STEP_LABELS, INPUT_LABELS) : null;
  const said = hold?.by === 'triage' ? `triage: ${hold.why}` : hold?.why;
  if (hold?.needs === 'build') {
    (outsideHolds[t] ??= []).push(k);
    (holdWhy[t] ??= {})[k] = `${status}, not in this batch; ${said}${also}`;
  } else if (hold?.needs === 'merge') {
    (mergeAfter[t] ??= []).push(k);
    // Lifted on Done alone where the pass, reading it Done, still sees the person's step: a Done blocker's
    // labels are no longer read, so a step known only by its label falls to triage's call, which gates it
    // on landing (as pass/parks.mjs decideMergeHolds asks).
    if (hold.by === 'step' && !triageGate({ ...b, category: 'done', labels: undefined }, r, STEP_LABELS, INPUT_LABELS)) (stepAfter[t] ??= new Set()).add(k);
    note(t, `${hold.by === 'step' ? `built now, merged only once ${k} (a person's step) is Done` : `built now, merged only once ${k} is Done (${said})`}${also}`);
  } else if (hold && judgement) {
    note(t, `starts without blocker ${k} (${status}, not in this batch): triage found it is not needed (${hold.why})${also}`);
    taken.push({ ticket: t, decision: startWithout(t, k, status, hold.why) });
  } else ask(t, `${t} is blocked by ${k} (${status}), which is not in this batch: add ${k} to the batch, or confirm ${t} can start without it${also}`);
}

for (const r of planned) {
  const t = r.ticket;
  const raisedAway = r.raised_in ? raisedElsewhere(r, slugOf(ghRepo())) : null;
  if (raisedAway) ask(t, raisedAway);
  if (r.facts_error) { ask(t, `dependencies could not be read (${r.facts_error}): check its Jira links, then answer to let it start`); continue; }
  if (r.links === 'n/a' || ticketKind(t).kind !== 'tracker') continue;
  if (!Array.isArray(r.blockers)) { ask(t, 'dependencies were never read for this ticket (its triage record has no link facts): re-run triage, or confirm it has no blockers'); continue; }
  otherLinks += r.other_links ?? 0;
  const list = inheritedBlockers(t, r.blockers, containers);
  const seen = new Set();
  for (const b of list) {
    // A blocker that is a container means every one of its subtasks that is in this batch.
    const inner = containerSubtasks(containers, b.key).filter((k) => byKey[k]);
    for (const k of inner.length ? inner : [b.key]) {
      if (k === t || seen.has(k)) continue;
      seen.add(k);
      const br = byKey[k];
      // Held on its own link only: the pass reads a held_outside key against the ticket's own links.
      const direct = handedOff(k) ? r.blockers.find((x) => x?.key === k) : null;
      // A step in the batch that triage called needed to build holds the build as an input step does.
      const own = r.blockers.find((x) => x?.key === k);
      const call = own ? blockerHold(own, r, STEP_LABELS, INPUT_LABELS) : null;
      const buildCall = call?.by === 'triage' && call.needs === 'build';
      // One triage judged it needs only to merge orders the merges, as one in no batch does below.
      if (br && plannedKeys.has(k) && !OVERLAP_START && call?.by === 'triage' && call.needs === 'merge') mergeBehind(t, k, `Jira link; triage: ${call.why}`);
      else if (br && plannedKeys.has(k)) holdBehind(t, k, 'Jira link');
      else if (direct?.category === 'done') note(t, `blocker ${k} is done (${awayWhy(br)})`);
      else if (direct) {
        (outsideHolds[t] ??= []).push(k);
        (holdWhy[t] ??= {})[k] = `${direct.category === 'indeterminate' ? 'in progress' : 'not started'}; ${awayWhy(br)}`;
      } else if (
        // Only on the ticket's own link: the pass lifts merge_after once its own links no longer list the
        // step, so one inherited from a container would be lifted at once, and is asked below instead. A
        // step whose Jira Repository this computer cannot place is asked about too.
        br && b.category !== 'done' && r.blockers.some((x) => x?.key === k) && !elsewhere(br) && stepParked(br) && !inputStep(br) && !buildCall) {
        (mergeAfter[t] ??= []).push(k);
        note(t, `built now, merged only once ${k} (a person's step) is Done`);
      } else if (br) {
        const why = !ours.includes(br) ? `assigned to ${br.assignee}` : elsewhere(br) ? awayWhy(br) : inputStep(br) ? 'your input step: the build reads what it makes' : stepParked(br) && buildCall ? `your step, which triage found it needs to build: ${call.why}` : 'your step';
        ask(t, `${t} is blocked by ${k}, which this batch will not build (${why}): finish ${k} first, or confirm ${t} can start without it`);
      } else if (b.category === 'done') note(t, `blocker ${k} is done`);
      else {
        // In no batch of this plan. One queued in a sibling epic's batch, on the ticket's own link, is a
        // move at "Epic sibling sync" yes, settled once every hold is known (the moves, below), unless
        // triage found it not needed and the ticket starts without it anyway.
        const sib = siblingEpicBatch(k);
        const ownLink = r.blockers.some((x) => x?.key === k);
        const hold = ownLink ? blockerHold(b, r, STEP_LABELS, INPUT_LABELS) : null;
        const notNeeded = hold && !['build', 'merge'].includes(hold.needs) && judgement;
        if (sib && SIBLING_SYNC && ownLink && !notNeeded) (siblings[t] ??= []).push({ k, b, sib: { ...sib, blocker: k } });
        else outsideBlocker(t, r, b, k, sib ? siblingSays({ ...sib, blocker: k }, SIBLING_SYNC ? (ownLink ? 'triage found it is not needed' : `${t} inherits the link from its container story`) : null) : '');
      }
    }
  }
}

// Feature mode: an epic run on a batch base, in a repo whose §4 Acceptance specs names the spec
// directory and a command taking {ids}, with numbered criteria read by expand-parent. A spine child
// lands one expected-fail spec per criterion and every other child is held behind it; each criterion
// has one owning child, held behind every other child that contributes to it. The orchestrator drafts
// the spine and the owner table into feature.json at Stage 2; the spine is filed once the person
// approves it at Stage 3 and is planned with the rest. An ordinary batch says nothing about it.
//   {epic, spine: <KEY> | null, draft: "<the spine ticket as drafted>", owners: {<id>: <KEY>},
//    contributors: {<id>: [<KEY>]}, untestable: {<id>: {why, close_out: true once agreed}}}
const featurePath = join(STATE, 'feature.json');
const featureQs = [];  // questions on the epic's feature plan
const tableHolds = new Set();  // `<owner>><contributor>`: holds the owner table made
const feature = (() => {
  if (!batchEpic) return null;
  const off = (why) => ({ on: false, why });
  let base; let specs;
  try { base = batchBase(); specs = configValues('acceptance-specs'); } catch (e) { return off(e.message); }
  if (!base) return off('the batch has no base branch (queue.mjs set-batch base=<branch>), so each child merges to the default branch on its own');
  if (!specs) return off('config §4 Acceptance specs is unset (run /desk-setup, or set it to `none`)');
  if (isNone(specs)) return off('config §4 Acceptance specs is none');
  if (!specs.some((s) => s.includes('{ids}'))) return off('config §4 Acceptance specs has no command taking {ids}');
  const criteria = expansion?.parent === batchEpic ? expansion.criteria : null;
  if (!Array.isArray(criteria)) return off(`the criteria of ${batchEpic} were not read: re-run expand-parent.mjs ${batchEpic}`);
  if (!criteria.length) return off(`${batchEpic} has no numbered criteria (DoD or AC ids)`);
  let plan = existsSync(featurePath) ? readJsonOrRefuse(featurePath, `rewrite it for ${batchEpic}`) : null;
  const stale = plan && plan.epic !== batchEpic ? `feature.json is for ${plan.epic ?? 'no epic'}, not ${batchEpic}` : null;
  if (stale) plan = null;
  const spine = plan?.spine ?? null;
  const sr = spine ? byKey[spine] : null;
  if (sr && !admittedKeys.has(spine)) {
    const why = !ours.includes(sr) ? `assigned to ${sr.assignee}` : sizeParked(sr) ? `size ${String(sr.size).toUpperCase()}` : `lane ${sr.lane}`;
    return off(`the spine ${spine} is parked at triage (${why}), so feature mode stops for this batch and its children run as an ordinary batch`);
  }
  return { on: true, base, specs, criteria, plan, stale, spine, filed: !!sr };
})();

// Config §3b "Feature main first". In a batch on a base, an admitted ticket that restructures code the
// default branch is still changing (main-first.mjs mainFirstWhy) joins the standing batch at `on` (the
// moves, below), so it lands on the default branch first and reaches this base when it syncs; at
// `shadow` the plan only says so. The spine stays: the batch's specs are its.
const MAIN_FIRST = (() => { try { return mainFirstMode(configValue('feature-main-first')); } catch (e) { return { mode: 'off', bad: e.message }; } })();
const MAIN_ON = MAIN_FIRST.mode === 'on';
const SOURCE = (() => { try { return String(configValue('default-branch') ?? '').trim() || 'main'; } catch { return 'main'; } })();
const mainFirst = {};  // ticket -> why it lands on the default branch first
let mainFirstUnread = null;
let standingDown = null;  // why no ticket can join the standing batch now, as queue.mjs transfer would refuse it
const onBase = MAIN_FIRST.mode === 'off' ? null : (() => { try { return batchBase(); } catch { return null; } })();
if (onBase && onBase !== SOURCE) {
  // A scope path as the default branch's tree names it: no leading `./`. A directory entry (`dir/`)
  // names no one file, so it is left out.
  const pathsOf = (r) => (Array.isArray(r?.files_in_scope) ? r.files_in_scope : [])
    .map((f) => (scopeEntry(String(f)).path ?? '').trim().replace(/^(\.\/)+/, '')).filter((p) => p && !p.endsWith('/'));
  // The standing batch, read once: its queue must be running on the default branch for a ticket to join it.
  const sb = listBatches().find((x) => x.name == null);
  let tq = null;
  if (!sb || resolve(sb.queue) === resolve(queueFile()) || !existsSync(sb.queue)) standingDown = 'the standing batch is not running';
  else {
    // With its archive, as transfer reads it: a drained standing batch has archived every row.
    try { tq = readQueue(sb.queue); } catch (e) { standingDown = `the standing batch's queue could not be read (${e.message})`; }
    if (tq && finished(tq)) standingDown = 'the standing batch has finished';
    else if (tq?.base && tq.base !== SOURCE) standingDown = `the standing batch runs on ${tq.base}, not ${SOURCE}`;
  }
  // The open tickets of the standing batch, with their scopes from its triage records.
  const standing = !tq ? [] : Object.entries(tq.tickets ?? {}).filter(([k, t]) => !ticketFinished(t) && !byKey[k]).flatMap(([k]) => {
    try { return [{ key: k, files: pathsOf(readTriage(sb.state, k)) }]; } catch { return []; }
  });
  const candidates = admitted.filter((r) => r.ticket !== feature?.spine);
  const paths = [...new Set(candidates.flatMap(pathsOf))];
  let onDefault = null;
  if (standing.length && paths.length) {
    try {
      onDefault = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', `origin/${SOURCE}`, '--', ...paths], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').filter(Boolean));
    } catch (e) { mainFirstUnread = `origin/${SOURCE} could not be read (${String(e.stderr ?? e.message).trim().split('\n')[0]}), so no ticket was checked for moving code out of a file a standing-batch ticket lists`; }
  }
  let sweepAt;
  try { sweepAt = sweepFiles(configValue('sweep-files')).files; } catch { sweepAt = sweepFiles(null).files; }
  const ctx = { sweepAt, labels: refactorLabels(), onDefault, standing };
  for (const r of candidates) {
    const why = mainFirstWhy(r, pathsOf(r), ctx);
    if (why) mainFirst[r.ticket] = why;
  }
}
// The criteria `t` owns in the feature plan. Their owner makes the spec pass on this base, and no other
// child may (spine-check.mjs), so it stays, held behind the spine like any child.
const owned = (t) => (feature?.on ? ownedIds(feature.plan?.owners, t) : []);
// Whether the moves below may take `t` to the standing batch: until they decide, it is not held behind the spine.
const mayJoinStanding = (t) => MAIN_ON && !!mainFirst[t] && !standingDown && !owned(t).length;

if (feature?.on && feature.plan) {
  const { criteria, plan, spine } = feature;
  const ids = new Set(criteria.map((c) => c.id));
  const child = (k) => admittedKeys.has(k) && k !== spine;
  const owners = plan.owners ?? {};
  const contributors = plan.contributors ?? {};
  const untestable = plan.untestable ?? {};
  for (const id of new Set([...Object.keys(owners), ...Object.keys(contributors), ...Object.keys(untestable)])) {
    if (!ids.has(id)) featureQs.push(`${id} in feature.json is not one of ${batchEpic}'s criteria (${[...ids].join(', ')}): fix the owner table`);
  }
  for (const { id } of criteria) {
    const o = owners[id];
    const u = untestable[id];
    if (o && !child(o)) featureQs.push(`${id}'s owner ${o} is not a child this batch builds${o === spine ? ' (the spine writes the spec, a child makes it pass)' : ''}: name another owner`);
    else if (!o && u && u.close_out !== true) featureQs.push(`${id} cannot be written as a test (${(typeof u === 'string' ? u : u.why) || 'no reason given'}): leave it to the epic close-out check?`);
    else if (!o && !u) featureQs.push(`${id} has no owner: name the child whose PR makes its spec pass`);
    for (const p of contributors[id] ?? []) {
      if (!child(p)) featureQs.push(`${id}'s contributor ${p} is not a child this batch builds: drop it from the table or add it to the batch`);
      else if (o && child(o)) { holdBehind(o, p, `${id}: completes what ${p} contributes`); tableHolds.add(`${o}>${p}`); }
    }
  }
  if (feature.filed) for (const r of admitted) if (r.ticket !== spine && !mayJoinStanding(r.ticket)) holdBehind(r.ticket, spine, 'feature spine');
}

// A cycle can never release, so everything on one is parked for the user to fix the links. Every
// strongly connected group of two or more (Tarjan) is a cycle; a plain depth-first search misses a
// ticket that reaches the cycle only through a node it has already finished.
// A merge-order hold counts: one each way, or one against a start hold, waits forever as well.
const after = (t) => [...(preds[t] ?? []), ...(mergeOrder[t] ?? [])];
const onCycle = new Map();
for (const group of strongGroups(planned.map((r) => r.ticket), after)) {
  const label = `${group.reverse().join(' ↔ ')}`;
  for (const g of group) onCycle.set(g, label);
}
// A cycle through a feature-plan hold keeps the queue unseeded: one through an owner-table hold is the
// table's to fix; one through the spine hold alone is the spine's Jira links to a child.
const tableCycles = new Set();
const spineCycles = new Set();
for (const [t, label] of onCycle) {
  for (const p of preds[t] ?? []) {
    if (onCycle.get(p) !== label) continue;
    if (tableHolds.has(`${t}>${p}`)) tableCycles.add(label);
    else if (p === feature?.spine && feature.filed) spineCycles.add(label);
  }
}
for (const label of tableCycles) featureQs.push(`the owner table makes a dependency cycle (${label}): change an owner or a contributor in feature.json`);
for (const label of spineCycles) {
  if (!tableCycles.has(label)) featureQs.push(`the spine ${feature.spine} is on a dependency cycle (${label}) through its Jira links to a child: drop the link, or choose another spine`);
}
const cycleFix = (label) => (tableCycles.has(label) ? 'fix the owner table in feature.json, or the Jira links' : 'fix the Jira links');
for (const [t] of onCycle) { delete preds[t]; delete mergeOrder[t]; }
for (const holds of [preds, mergeOrder]) {
  for (const [t, ps] of Object.entries(holds)) {
    const bad = ps.filter((p) => onCycle.has(p));
    for (const p of bad) ask(t, `${t} is blocked by ${p}, which is on a dependency cycle: ${cycleFix(onCycle.get(p))} first`);
    holds[t] = ps.filter((p) => !onCycle.has(p));
    if (!holds[t].length) delete holds[t];
  }
}
admitted = admitted.filter((r) => !onCycle.has(r.ticket));

// The moves, at §3b "Epic sibling sync" yes. A ticket whose open blockers in sibling epics' batches are
// all in one batch joins it (queue.mjs transfer --sibling, when the queue is seeded), and is held there
// behind them on the same base. A ticket in this plan held behind one that moves goes with it, so the
// chain stays on one base. One that cannot go is held as at no, the plan saying why: parked for its
// own reason (a park is settled where it was planned), asked a question by this plan (the move carries
// none of the plan's questions), a child of a batch in feature mode (its spine and specs are here),
// blocked from two such batches, on a cycle, or held behind (or merging only after) a ticket that stays, since a hold across two
// epics' bases clears only through the default branch either way.
const moves = {};      // ticket -> the batch it joins
const moveWhy = {};    // ticket -> what takes it there, for the plan
const stayWhy = {};    // ticket -> why a ticket with a blocker in a sibling batch stays
const liveNow = new Set(admitted.map((r) => r.ticket));
// Its row here already, as queue.mjs transfer reads it: one it would refuse to move stays.
const rowNow = (() => { try { return readSettled(queueFile()).tickets ?? {}; } catch { return {}; } })();
// `toMain`: a move to the standing batch (Feature main first), which a child of a feature batch may make.
const cannotMove = (r, toMain = false) => (onCycle.has(r.ticket) ? `it is on a dependency cycle (${onCycle.get(r.ticket)})`
  : ownPark(r) ? `it is parked (${ownPark(r)})`
  : rowNow[r.ticket]?.state === 'running' ? 'its worker is running in this batch'
  : rowNow[r.ticket]?.result?.pr != null && rowNow[r.ticket].pr_status?.state !== 'CLOSED' ? `it has PR #${rowNow[r.ticket].result.pr} against this batch's base`
  : added[r.ticket]?.length ? `this plan asks about it (${added[r.ticket][0]})`
  : !liveNow.has(r.ticket) ? `it is not admitted (lane ${r.lane})`
  : feature?.on && !toMain ? `it is a child of epic ${batchEpic}, whose batch runs in feature mode`
  : null);
// A move's destination, as the plan names it: `standing` is the standing batch.
const STANDING = 'standing';
const batchName = (to) => (to === STANDING ? 'the standing batch' : `batch ${to}`);
const ownLinkTo = (t, p) => (byKey[t]?.blockers ?? []).some((x) => x?.key === p);
for (const [t, list] of Object.entries(siblings)) {
  const names = [...new Set(list.map((s) => s.sib.name))];
  const why = cannotMove(byKey[t]) ?? (names.length > 1 ? `its blockers are in ${names.length} sibling batches (${names.join(', ')})` : null);
  if (why) stayWhy[t] = why;
  else { moves[t] = names[0]; moveWhy[t] = `its blocker${list.length > 1 ? 's' : ''} ${list.map((s) => s.k).join(', ')} ${list.length > 1 ? 'are' : 'is'} there`; }
}
for (let grew = true; grew;) {
  grew = false;
  for (const r of planned) {
    const t = r.ticket;
    if (moves[t] || stayWhy[t] || cannotMove(r)) continue;
    const via = (preds[t] ?? []).filter((p) => moves[p]);
    const to = [...new Set(via.map((p) => moves[p]))];
    if (to.length !== 1) continue;
    moves[t] = to[0];
    moveWhy[t] = `with ${via.join(', ')}, which it is held behind`;
    grew = true;
  }
}
// Feature main first at `on`: each ticket it names joins the standing batch alone. What it blocks here
// stays, held until it is Done and on this base (leaveBehind). One that cannot move stays, as does one
// pruned below; mainStay names why. So does one waiting on a blocker in a sibling epic's batch: the
// standing batch would not hold it behind that blocker, so it stays and keeps that hold (the sibling
// holds, below).
const mainStay = {};  // ticket -> why a ticket Feature main first names stays
if (MAIN_ON) {
  for (const [t, why] of Object.entries(mainFirst)) {
    const own = owned(t);
    const sibs = (siblings[t] ?? []).map((s) => s.k);
    const cant = moves[t] ? `it joins ${batchName(moves[t])} (config §3b "Epic sibling sync" yes)`
      : standingDown ?? (own.length ? `it owns the spec of ${own.join(', ')} in the feature plan, which only this batch's base can make pass`
        : sibs.length ? `it waits on ${sibs.join(', ')} in a sibling epic's batch, which the standing batch would not hold it behind`
        : cannotMove(byKey[t], true));
    if (cant) mainStay[t] = cant;
    else { moves[t] = STANDING; moveWhy[t] = `to land on ${SOURCE} first: ${why}`; }
  }
}
// Pruned until none is left held behind a ticket that does not join the same batch, or behind one by a
// link it does not have of its own (transfer carries only its own Jira blockers). Its merge order counts
// as its start holds do: one that merges only after a ticket staying here would wait, on that epic's base,
// for this batch's promotion, which a ticket here left merging after it may itself be waiting on.
// So does a hold on a ticket queued in this batch but not in this plan (held_outside or merge_after),
// which reaches that epic's base only through this batch's promotion too. A merge_after on the person's
// step does not: the pass lifts it once the step is Done in Jira, wherever the ticket is, so it keeps none.
const movesOn = (t) => [...(preds[t] ?? []), ...(mergeOrder[t] ?? [])];
const queuedHere = (t) => [...(outsideHolds[t] ?? []), ...(mergeAfter[t] ?? []).filter((p) => !stepAfter[t]?.has(p))]
  .filter((p) => Object.hasOwn(rowNow, p) && !byKey[p]);
const prunedOn = {};  // ticket -> the ticket whose staying (or other batch) kept it here
for (let shrank = true; shrank;) {
  shrank = false;
  for (const t of Object.keys(moves)) {
    const bad = movesOn(t).find((p) => moves[p] !== moves[t] || !ownLinkTo(t, p)) ?? queuedHere(t)[0];
    if (!bad) continue;
    prunedOn[t] = { bad, inherits: moves[bad] === moves[t] };
    delete moves[t];
    delete moveWhy[t];
    shrank = true;
  }
}
// Worded once pruning is done, so a ticket named as joining a batch was not itself kept here later.
for (const [t, { bad, inherits }] of Object.entries(prunedOn)) {
  stayWhy[t] = inherits && moves[bad] ? `${t} inherits its link to ${bad}, which joins ${batchName(moves[bad])}, from its container story`
    : `it ${preds[t]?.includes(bad) || outsideHolds[t]?.includes(bad) ? 'is held behind' : 'merges only after'} ${bad}, which ${moves[bad] ? `joins ${batchName(moves[bad])}` : 'stays in this batch'}`;
  if (mainFirst[t] && MAIN_ON) mainStay[t] = stayWhy[t];
}
// A ticket that stays, held behind one that moves, now waits on a blocker in a sibling batch: held until
// it is Done and on this base (held_outside), or, where triage judged it needs only to merge, its merge
// held (merge_after). A link it inherits from its container story is asked, as for any blocker outside.
// Each change is kept (leftBehind), so a move refused when the queue is seeded can give the hold back.
const leftBehind = {};  // ticket -> [{ p, why, merge, asked }]: a hold it had on p, changed because p moves
// Whether `t` waits on `p` through the holds so far. A hold a ticket that stays gave up because its
// blocker moves (leftBehind) counts too: a move refused at seeding gives it back unchecked (rejoin), so a
// hold added without it could close a cycle with it.
const waitsOn = (t, p) => {
  const seen = new Set(); const stack = [t];
  while (stack.length) {
    const y = stack.pop();
    for (const x of [...after(y), ...(leftBehind[y] ?? []).map((h) => h.p)]) {
      if (x === p) return true;
      if (!seen.has(x)) { seen.add(x); stack.push(x); }
    }
  }
  return false;
};
// A ticket Feature main first named that stays is a child like any other: held behind the spine again.
// Where the spine already waits on it, that hold would close a cycle: asked, as a cycle through the spine is.
const holdOnSpine = (t) => {
  if (!feature?.filed || t === feature.spine || preds[t]?.includes(feature.spine)) return;
  if (waitsOn(feature.spine, t)) featureQs.push(`the spine ${feature.spine} waits on ${t}, which stays in this batch and so must wait on the spine: drop the link, or choose another spine`);
  else holdBehind(t, feature.spine, 'feature spine');
};
for (const [t, why] of Object.entries(mainStay)) {
  holdOnSpine(t);
  note(t, `stays in this batch, though ${mainFirst[t]} (config §3b "${MAIN_FIRST_ROW}" on): ${why}`);
}
if (MAIN_FIRST.mode === 'shadow') for (const [t, why] of Object.entries(mainFirst)) note(t, `would join the standing batch to land on ${SOURCE} first: ${why} (config §3b "${MAIN_FIRST_ROW}" shadow, so it stays)`);
// A ticket that stays keeps every hold on a blocker in a sibling batch as at no, the plan naming why.
const saidStays = new Set();
const sayStays = (t, why) => { if (!saidStays.has(t)) { saidStays.add(t); note(t, `stays in this batch (config §3b "Epic sibling sync" yes): ${why}`); } };
for (const [t, list] of Object.entries(siblings)) {
  if (moves[t]) continue;
  for (const { k, b, sib } of list) outsideBlocker(t, byKey[t], b, k, siblingSays(sib, stayWhy[t]));
  sayStays(t, stayWhy[t]);
}
// Why `t` stays while a ticket it is held behind (or merges after) moves, for its hold line and note.
function stayReason(t) {
  if (stayWhy[t]) return stayWhy[t];
  const cant = byKey[t] ? cannotMove(byKey[t]) : null;
  if (cant) return cant;
  const starts = preds[t] ?? [];
  if (!starts.some((p) => moves[p])) return 'it is not held behind them to start, only merged after them, so it is built here';
  const staying = starts.find((p) => !moves[p]);
  if (staying) return `it is held behind ${staying}, which stays in this batch`;
  const to = [...new Set(starts.map((p) => moves[p]))];
  return `the tickets it is held behind join ${to.length} batches (${to.join(', ')})`;
}
// What a ticket held behind `p`, which moves, is told: a move to the standing batch names its row.
const joins = (p) => (moves[p] === STANDING ? `joins the standing batch with this plan (config §3b "${MAIN_FIRST_ROW}" on)` : `joins batch ${moves[p]} with this plan`);
function leaveBehind(t) {
  const lb = (leftBehind[t] ??= []);
  // Nothing follows a ticket to the standing batch, so only a sibling epic's move asks why `t` stays.
  const hasMover = [...(preds[t] ?? []), ...(mergeOrder[t] ?? [])].some((x) => moves[x] && moves[x] !== STANDING);
  const reason = hasMover ? stayReason(t) : null;
  const stays = reason ? `, and ${t} stays in this batch: ${reason}` : '';
  if (reason) sayStays(t, reason);
  for (const p of (preds[t] ?? []).filter((x) => moves[x])) {
    preds[t] = preds[t].filter((x) => x !== p);
    const why = holdWhy[t][p];
    const also = `; ${p} ${joins(p)}, which reaches this base only through the default branch${stays}`;
    if (ownLinkTo(t, p)) { (outsideHolds[t] ??= []).push(p); holdWhy[t][p] = `${why}${also}`; lb.push({ p, why }); }
    else {
      const asked = `${t} is blocked by ${p}, which ${joins(p)}${stays}: finish ${p} first, or confirm ${t} can start without it`;
      delete holdWhy[t][p]; ask(t, asked); lb.push({ p, why, asked });
    }
  }
  for (const p of (mergeOrder[t] ?? []).filter((x) => moves[x])) {
    mergeOrder[t] = mergeOrder[t].filter((x) => x !== p);
    (mergeAfter[t] ??= []).push(p);
    lb.push({ p, why: holdWhy[t][p], merge: true });
    note(t, `built now, merged only once ${p} is Done and on this base (${holdWhy[t][p]}; ${p} ${joins(p)}${stays})`);
  }
  if (preds[t] && !preds[t].length) delete preds[t];
  if (mergeOrder[t] && !mergeOrder[t].length) delete mergeOrder[t];
}
// Gives `t` back the hold leaveBehind changed on `p`, once p stays after all.
function rejoin(t, p) {
  for (const h of (leftBehind[t] ?? []).filter((x) => x.p === p)) {
    if (h.merge) { mergeAfter[t] = mergeAfter[t].filter((k) => k !== p); (mergeOrder[t] ??= []).push(p); }
    else {
      outsideHolds[t] = (outsideHolds[t] ?? []).filter((k) => k !== p);
      if (h.asked) added[t] = added[t].filter((q) => q !== h.asked);
      (preds[t] ??= []).push(p);
    }
    holdWhy[t][p] = h.why;
  }
  if (leftBehind[t]) leftBehind[t] = leftBehind[t].filter((x) => x.p !== p);
}
// A move refused when the queue is seeded: the ticket stays, held as at no, and so does every ticket
// planned to go with it, each held behind it here again; a ticket staying here gets back its hold on each,
// and each pair sharing files with one that stays is chained again. -> the tickets whose holds changed.
function stayAtSeed(t, why) {
  const left = [t];
  const changed = new Set(left);
  for (let i = 0; i < left.length; i++) {
    const x = left[i];
    const toMain = moves[x] === STANDING;
    delete moves[x]; delete moveWhy[x]; stayWhy[x] = why;
    if (toMain) holdOnSpine(x);
    if (liveNow.has(x) && !admitted.includes(byKey[x])) { admitted.push(byKey[x]); liveKeys.add(x); }
    for (const { k, b, sib } of siblings[x] ?? []) outsideBlocker(x, byKey[x], b, k, siblingSays(sib, why));
    leaveBehind(x);
    for (const r of planned) {
      if (moves[r.ticket]) { if (movesOn(r.ticket).includes(x) && !left.includes(r.ticket)) { left.push(r.ticket); changed.add(r.ticket); } }
      else if (leftBehind[r.ticket]?.some((h) => h.p === x)) { rejoin(r.ticket, x); changed.add(r.ticket); }
    }
  }
  for (let i = movedPairs.length - 1; i >= 0; i--) {
    const c = movedPairs[i];
    if (moves[c.a] || moves[c.b]) continue;
    collisions.push(...movedPairs.splice(i, 1));
    chain(c);
    changed.add(c.a).add(c.b);
  }
  return changed;
}
for (const r of planned) if (!moves[r.ticket]) leaveBehind(r.ticket);
for (const t of Object.keys(moves)) {
  note(t, moves[t] === STANDING ? `joins the standing batch when the queue is seeded, ${moveWhy[t]} (config §3b "${MAIN_FIRST_ROW}" on): this base takes it in when it syncs from ${SOURCE}`
    : `joins batch ${moves[t]} when the queue is seeded, ${moveWhy[t]} (config §3b "Epic sibling sync" yes): held there behind its blockers on that epic's base`);
}
admitted = admitted.filter((r) => !moves[r.ticket]);
const movedPairs = [];  // collisions with a ticket that moves, chained again by stayAtSeed if it stays
for (let i = collisions.length - 1; i >= 0; i--) if (moves[collisions[i].a] || moves[collisions[i].b]) movedPairs.push(...collisions.splice(i, 1));

// The merge chain. Two tickets that share files merge one after the other, the larger blast radius
// first; two of a kind, the smaller ticket first so only one of them pays, then the order they were
// named in. Tickets that share no files are never chained, whatever their kinds. A Jira link (or the
// feature plan) that already orders a pair wins, and the plan names where it contradicts the kinds,
// except the spine hold, which every child has by design.
// A pair one of which already waits on the other is held in that order, and any other pair in the
// order the kinds give, so the chain cannot close a cycle. At §3b "Overlap holds" `merge` the chain
// orders only the merges (merge_order): both start, and the later one's PR waits for the earlier one's.
// waitsOn, above, counts the holds leftBehind gave up, so a pair chained here cannot close a cycle either.
const contradictions = [];
const contradicts = (first, then, how) => {
  if (radius(then) < radius(first)) contradictions.push(`${then.ticket} (${kindLabel(then)}) merges after ${first.ticket} (${kindLabel(first)}): ${how}`);
};
for (const r of admitted) {
  for (const p of after(r.ticket)) {
    const why = holdWhy[r.ticket][p];
    if (why === 'feature spine') continue;  // every child waits on the spine by design
    contradicts(byKey[p], r, /Jira link/.test(why) ? `${r.ticket} is blocked by ${p} through a Jira link, and the link wins`
      : `the feature plan holds ${r.ticket} behind ${p} (${why}), and the plan wins`);
  }
}
const liveKeys = new Set(admitted.map((r) => r.ticket));
const overlapBehind = OVERLAP_START ? (t, p, why) => {
  const fresh = t !== p && !preds[t]?.includes(p);
  holdBehind(t, p, why);
  if (fresh) (overlapHeld[t] ??= []).push(p);
} : mergeBehind;
// Each ticket is held behind every earlier one it shares a file with, not only the one just before it,
// even where another hold already implies the order. The holds a person changes are one ticket's own:
// with C sharing a file with A and B and held behind B alone, dropping B (queue.mjs drop) or freeing
// C from B (needs-you's free command) would let C start while A's PR is unmerged. The list's hold walk
// reads each blocker once (desk-q-model.mjs blockerHold's memo), so a whole chain does not multiply its paths.
function chain(c) {
  if (!liveKeys.has(c.a) || !liveKeys.has(c.b)) return;
  const [a, b] = [byKey[c.a], byKey[c.b]];
  const files = `shares ${c.shared.join(', ')}`;
  if (waitsOn(c.a, c.b) || waitsOn(c.b, c.a)) {
    const [first, then] = waitsOn(c.a, c.b) ? [b, a] : [a, b];
    if (!after(then.ticket).includes(first.ticket)) {
      contradicts(first, then, `they share files, and its dependencies already put ${first.ticket} first, which wins`);
      overlapBehind(then.ticket, first.ticket, `${files}; its other holds already put ${first.ticket} first`);
    }
    return;
  }
  const [first, then] = mergesFirst(a, b) < 0 ? [a, b] : [b, a];
  const why = radius(first) !== radius(then) ? `${kindOf(first)} before ${kindLabel(then)}`
    : sizeRank(first) !== sizeRank(then) ? `both ${kindLabel(first)}, ${first.ticket} is smaller`
      : `both ${kindLabel(first)}, ${first.ticket} named first`;
  overlapBehind(then.ticket, first.ticket, `${files}; ${why}`);
}
for (const c of collisions) chain(c);
const mergesAfter = (t) => (mergeOrder[t] ?? []).map((p) => `${p} (${holdWhy[t][p]})`).join(', ');
const holdsOf = (t) => [...(preds[t] ?? []), ...(outsideHolds[t] ?? [])];
const held = (t) => holdsOf(t).length > 0;
const heldBy = (t) => holdsOf(t).map((p) => `${p} (${holdWhy[t][p]})`).join(', ');
// What a hold waits for: the in-batch blockers' PRs to merge, each one in no batch to be Done and on
// the base, and each one handed to another repo to be Done in Jira.
const heldUntil = (t) => {
  const each = (ks, what) => ks.length > 0 && `${ks.join(', ')} ${ks.length === 1 ? 'is' : 'are'} ${what}`;
  const out = outsideHolds[t] ?? [];
  return [preds[t]?.length && 'their PRs merge', each(out.filter((k) => !handedOff(k)), 'Done and on the base'), each(out.filter(handedOff), 'Done in Jira')]
    .filter(Boolean).join(', and ');
};
// Only a ticket the driver may release: one parked for its own reason keeps that park whatever merges.
const depsArg = Object.entries(preds).filter(([t]) => liveKeys.has(t)).map(([t, ps]) => `${t}:${ps.join(',')}`).join(' ');

// Blockers before what they block; otherwise the order given. A ticket that stays is seeded after each
// one it was held behind that moves, so that one is moved before anything here is held behind it. A
// ticket that moves is seeded after each it merges only after, so a refused move takes it along first.
const topo = (list) => blockersFirst(list, (r) => [...(preds[r.ticket] ?? []), ...(leftBehind[r.ticket] ?? []).map((h) => h.p),
  ...(moves[r.ticket] ? mergeOrder[r.ticket] ?? [] : [])], (r) => r.ticket);
// How many tickets in the batch each one holds, directly or through another (preds, transitively).
const gates = (() => {
  const succ = {};
  for (const [t, ps] of Object.entries(preds)) for (const p of ps) (succ[p] ??= []).push(t);
  return Object.fromEntries(ours.map((r) => [r.ticket, reach(r.ticket, succ[r.ticket] ?? [], succ).size]));
})();
// Spawn order is SPAWN_ORDER_RULE (KEEP_ORDER_RULE with --keep-order); topo puts blockers first. The
// merge order puts the larger blast radius first; the holds keep the two consistent where it matters.
const order = topo(KEEP_ORDER ? ours : ours.slice().sort(bySpawnOrder(gates, plannedFiles, named)));
const merging = blockersFirst(admitted.slice().sort((a, b) => radius(a) - radius(b) || named(a) - named(b)), (r) => after(r.ticket), (r) => r.ticket);

// What a ticket that needs a database will actually get.
const noDb = perTicketDb().none;
const DB_NOTE = noDb
  ? `${noDb}, so no per-ticket database is made and its database variables are blanked — a database-backed check is left to CI's integration run, and the worker parks after its draft PR`
  : 'its own per-ticket database will be created in the local Postgres, or the worktree is not set up';

const collidesWith = (t) => collisions.flatMap((c) => (c.a === t ? [c.b] : c.b === t ? [c.a] : []));
// desk-jira lint's blocking findings (ticket-facts.mjs): each is something a worker would park on.
const lintBlocking = (r) => (r.lint ?? []).filter((f) => f.severity === 'blocking');

// Admits `r` into the repo its Jira Repository names (desk-env.mjs admitInRepo), with `untilRelease` held there too.
const handOver = (r, untilRelease) => admitInRepo(elsewhere(r), r.ticket, { by: 'plan-batch', untilRelease, approvedLaneC: !!r.approved_lane_c });

// Config §3b "Worker location". At cloud, each admitted ticket that needs nothing on this computer can
// run in a cloud session (cloud-worker.mjs placement), and the plan says which can, and why a ticket
// stays local, before any worker starts. Where a cloud-able one runs is decided when it starts. A cloud session takes no budget flag.
// A `cloud local=<n>%` row keeps that share of the cloud-able ones here, each drawn by its key.
let location;
let budget;
let cloudEnv = null;
let share = 0;
try {
  location = workerLocation(); budget = location === 'cloud' ? workerBudget() : null; cloudEnv = location === 'cloud' ? cloudEnvironment() : null;
  share = location === 'cloud' ? workerLocalShare() : 0;
} catch (e) { refuse(e.message); }
// Each repo's cloud sessions run in its own environment, so two repos at `cloud` naming one id refuse
// the plan, whichever of a row's ids (one per login) they share: each would read the other's variables.
const sharers = cloudEnv?.id ? cloudEnvSharers(cloudEnv.ids, { self: ghRepo() }) : [];
if (sharers.length) refuse(`desk: config §3b "Cloud environment": ${[ghRepo(), ...sharers].join(' and ')} ${sharers.length === 1 ? 'both' : 'all'} name environment ${cloudEnv.ids.join(' or ')}, so each repo's cloud sessions would read the others' variables. Give each repo an environment of its own (desk-setup's Cloud environment step) and put its id in that repo's row. Refusing to plan.`);
// Whether the installed CLI can name the environment (`claude --help` lists --environment): read once.
const cliEnv = location === 'cloud' && cloudEnv?.id ? cliNamesEnvironment() : null;
const featureBatch = feature?.on ? { spine: feature.spine, owners: feature.plan?.owners } : null;
// The effort lever is read per ticket: from the pin of one already in the queue (an epic's child,
// seeded before its plan), else from the row, which `queue.mjs add` pins it with.
const rowLevers = levers();
const effortFor = (k) => { try { return location === 'cloud' && leverOnFor('effort', inQueue[k], rowLevers); } catch (e) { return refuse(e.message); } };
const designFetch = designFetchSetting(location);
const placed = Object.fromEntries(records.map((r) => [r.ticket, placement(r, location, { feature: featureRole(featureBatch, r.ticket), effort: effortFor(r.ticket), env: cloudEnv, cli: cliEnv, designFetch, share, key: r.ticket })]));

// Before it parks or asks about a ticket, the plan reads the live ticket again (triage-inputs.mjs): one
// whose inputs changed since its triage is triaged again (triage.sh, which runs a full pass on a changed
// hash), and the plan is made afresh from the new records, once. A record with no inputs hash (triaged
// before they were hashed) counts as changed; a ticket that cannot be read is planned on the record it had.
// One whose triage fails is held, its old record left aside (untriaged), so it never starts on a record
// its ticket has moved past, and never stops the plan for the rest. Both are said on stderr.
if (!process.env.DESK_PLAN_REREAD) {
  const asks = (r) => stepParked(r) || !!ownPark(r) || onCycle.has(r.ticket) || lintBlocking(r).length > 0 || !!r.lint_error
    || !!elsewhere(r)?.unknown || (r.unknowns ?? []).length > 0 || (added[r.ticket] ?? []).length > 0;
  const changed = [];
  for (const r of ours.filter((x) => !untriaged(x) && asks(x))) {
    let c;
    try { c = liveChange(r, r.ticket, { state: STATE }); } catch (e) { c = { changed: false, why: e.message }; }
    if (c.changed) changed.push(r.ticket);
    else if (c.why) console.error(`[plan-batch] ${r.ticket}  not read again before asking: ${c.why}`);
  }
  for (const t of changed) {
    console.error(`[plan-batch] ${t}  changed since its triage: triaging it again before asking`);
    const tr = spawnSync(join(runBin(), 'triage.sh'), [t], { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 });
    if (tr.status === 0) continue;
    // triage.sh set the record aside, unless it stopped before it began: then it goes aside here.
    if (existsSync(recordPath(t)) && !existsSync(asidePath(t))) renameSync(recordPath(t), asidePath(t));
    console.error(`[plan-batch] ${t}  triaging it again failed (${`${tr.stderr ?? ''}${tr.stdout ?? ''}`.trim().split('\n').pop() || `exit ${tr.status}`}): held until a triage of it finishes; run triage.sh ${t}, then plan again`);
  }
  if (changed.length) {
    const again = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, DESK_PLAN_REREAD: '1' } });
    process.exit(again.status ?? EXIT.SHOW_PERSON);
  }
}

say(`\nBATCH PLAN — ${records.length} ticket(s)\n${'='.repeat(60)}`);
if (location === 'cloud') {
  const n = admitted.filter((r) => placed[r.ticket].where === 'cloud').length;
  const kept = admitted.filter((r) => placed[r.ticket].share).length;
  const shareText = share ? `; ${kept} in the local share of ${share}% of cloud-able tickets, pinned to this computer` : '';
  say(`workers: cloud — ${n} of ${admitted.length} admitted ticket(s) can run in a cloud session, placed when each starts${shareText}; the rest local (config §3b "Worker location")${cloudEnv ? `, in cloud environment ${cloudEnv.name} (config §3b "Cloud environment")` : ''}`);
  say(`budget: ${budget.off ? 'no cap' : `$${budget.usd}`} per local worker (config §3b "Autopilot per-worker budget (USD)"); a cloud session takes no budget, and its tokens and cost are not reported`);
} else say('workers: local');
if (notOurs.length) {
  say('\nNOT YOURS — excluded from the batch:');
  for (const r of notOurs) say(`  ${r.ticket}: assigned to ${r.assignee}`);
}

const ticketVerdict = (r) => (elsewhere(r)?.unknown ? `NOT ADMITTED (${awayWhy(r)} — where does it run?)`
  : elsewhere(r) ? `ELSEWHERE (${elsewhere(r).otherName ? elsewhere(r).ghRepo.split('/').pop() : elsewhere(r).repository})`
  : stepParked(r) ? `PARK (${stepPark(r)})`
  : moves[r.ticket] ? `MOVES (into ${batchName(moves[r.ticket])}, ${moveWhy[r.ticket]})`
  : ownPark(r) && held(r.ticket) ? `HELD (blocked by ${holdsOf(r.ticket).join(', ')} — until ${heldUntil(r.ticket)}, and parked: ${ownPark(r)})`
  : ownPark(r) ? `PARK (${ownPark(r)})`
  : onCycle.has(r.ticket) ? `PARK (dependency cycle: ${onCycle.get(r.ticket)})`
  : held(r.ticket) ? `HELD (blocked by ${holdsOf(r.ticket).join(', ')} — starts once ${heldUntil(r.ticket)})`
  : 'ADMIT');
for (const r of order) {
  const co = collidesWith(r.ticket);
  say(`\n${r.ticket}  lane ${r.lane}  size ${r.size ?? '-'}  ${ticketVerdict(r)}`);
  say(`  ${r.summary}`);
  say(`  branch: ${r.branch}`);
  if (elsewhere(r) && !elsewhere(r).unknown) say(`  ~ ${awayWhy(r)}: admitted there, not here, when the queue is seeded`);
  if (location === 'cloud' && admitted.includes(r)) say(`  ${runsText(placed[r.ticket])}`);
  if (r.needs_db) say(`  ! needs a database — ${location === 'cloud' && placed[r.ticket].where === 'cloud' ? `its session starts cloud environment ${cloudEnv.name}'s PostgreSQL` : DB_NOTE}`);
  if (co.length) say(`  ! collides with ${co.join(', ')} — ${OVERLAP_START ? 'must run sequentially' : 'runs beside them, and they merge one at a time'}`);
  if (mergeOrder[r.ticket]?.length) say(`  ~ starts now; merges only after ${mergesAfter(r.ticket)}`);
  for (const pa of r.prior_art ?? []) say(`  ! prior art: ${pa}`);
  // A step only the person can take is its own blocker ticket, not the ticket's lane.
  for (const s of Array.isArray(r.ben_steps) ? r.ben_steps : []) say(`  ! your step: ${s.step} — proposed blocker: ${s.blocker}`);
  // A planned file under a §4 Merge holds path (triage.sh merge_holds): the driver leaves the PR to the person.
  for (const h of Array.isArray(r.merge_holds) ? r.merge_holds : []) say(`  ! needs a person's merge: ${(h.files ?? []).join(', ')} — its PR touches \`${h.glob}\` (${h.why}), so the merge driver does not merge it`);
  for (const f of lintBlocking(r)) say(`  ! lint (blocking): ${f.message}`);
  if (r.lint_error) say(`  ! lint did not run: ${r.lint_error}`);
  if (r.lane_original) say(`  ~ lane ${r.lane_original} -> ${r.lane} at challenge: ${r.lane_challenge?.reason ?? ''}`);
  for (const n of notes[r.ticket] ?? []) say(`  ~ ${n}`);
}

if (MAIN_FIRST.bad) say(`\n! ${MAIN_FIRST.bad}`);
if (mainFirstUnread) say(`\n! main first: ${mainFirstUnread}`);
if (feature && !feature.on) say(`\n${'='.repeat(60)}\nFEATURE MODE — off: ${feature.why}`);
if (feature?.on) {
  const { criteria, plan, spine, base, specs } = feature;
  say(`\n${'='.repeat(60)}\nFEATURE MODE — on: ${batchEpic} on base ${base}, ${criteria.length} criteria, specs ${specs.map((s) => `\`${s}\``).join(' ')}`);
  if (!plan) say(`  no feature plan yet${feature.stale ? ` (${feature.stale})` : ''}: draft the spine ticket and the owner table into ${featurePath}, then re-run plan-batch`);
  else {
    if (feature.filed) say(`  spine ${spine}: lands first, and every other child is held behind it`);
    else {
      say(`  spine${spine ? ` ${spine}` : ''}: ${spine ? 'not in this batch: triage it and plan it with the rest' : 'not filed yet; filed under the epic through desk-jira once approved at Stage 3'}. Drafted:`);
      for (const l of String(plan.draft ?? '(no draft in feature.json)').split('\n')) say(`    | ${l}`);
    }
    const width = Math.max(9, ...criteria.map((c) => c.id.length));
    say(`  ${'criterion'.padEnd(width)}  ${'owner'.padEnd(10)}  held behind`);
    for (const { id, text } of criteria) {
      const o = plan.owners?.[id];
      const u = plan.untestable?.[id];
      const who = o ?? (u?.close_out === true ? 'close-out' : u ? 'close-out?' : '?');
      const behind = o ? (plan.contributors?.[id] ?? []).filter((p) => p !== o).join(', ') : '';
      say(`  ${id.padEnd(width)}  ${who.padEnd(10)}  ${behind || '-'}   ${text.length > 70 ? `${cutText(text, 67)}...` : text}`);
    }
  }
}

const linted = here.filter((r) => lintBlocking(r).length || r.lint_error);
if (linted.length) {
  say(`\n${'='.repeat(60)}\nLINT — ${linted.length} ticket(s) a worker would park on; fix each ticket (desk-jira lint <KEY>) before spawning:`);
  for (const r of linted) say(`  ${r.ticket}: ${r.lint_error ? `lint did not run (${r.lint_error})` : `${lintBlocking(r).length} blocking finding(s)`}`);
}
if (sized.length) {
  say(`\n${'='.repeat(60)}\nPARKED ON SIZE (${sized.length}) — L and XL are split before they are batched:`);
  for (const r of sized) say(`  ${r.ticket}: size ${String(r.size).toUpperCase()}`);
}
if (stepped.length) {
  say(`\n${'='.repeat(60)}\nYOUR STEPS (${stepped.length}) — labelled as your own step (config §4 Person-step or Person-input labels), so no worker spawns on them:`);
  for (const r of stepped) say(`  ${r.ticket}: labelled ${stepLabel(r.labels, INPUT_LABELS) ?? stepLabel(r.labels, STEP_LABELS)}`);
}
if (undesigned.length) {
  say(`\n${'='.repeat(60)}\nPARKED ON DESIGN (${undesigned.length}) — snapshot each artifact before any worker starts:`);
  for (const r of undesigned) say(`  ${r.ticket}: ${designPark(r)}`);
}
if (covered.length) {
  say(`\n${'='.repeat(60)}\nPARKED AS ALREADY COVERED (${covered.length}) — the repo already has code doing half or more of it:`);
  for (const r of covered) say(`  ${r.ticket}: ${coveredPark(r, STATE)}`);
}
if (waiting.length) {
  say(`\n${'='.repeat(60)}\nHELD FOR TRIAGE (${waiting.length}) — the last triage of each did not finish, so it does not start on the record it had:`);
  for (const r of waiting) say(`  ${r.ticket}: ${untriagedPark(r)}`);
}
if (parked.length) {
  say(`\n${'='.repeat(60)}\nPARKED AT TRIAGE (${parked.length}) — lane C, and lane D without a saved canvas, need a person, not run unattended:`);
  for (const r of parked) {
    say(`  ${r.ticket}: ${r.lane === 'D' ? `${designGap(r)}; ` : ''}${r.lane_reason}`);
    // A park is only trustworthy if the challenge actually ran. UNAVAILABLE means
    // it did not, so the lane is one unreviewed opinion — say so rather than let
    // it read as double-checked.
    const c = r.lane_challenge;
    if (!c) say('      (no challenge recorded)');
    else if (c.verdict === 'CONFIRM') say(`      challenge CONFIRMED: ${c.reason ?? ''}`);
    else if (laneUnchecked(r)) say(`      ! challenge INCONCLUSIVE — lane is unchecked, reads failed: ${failedReads(r)}`);
    else say(`      ! challenge did not run (${c.reason ?? ''}) — lane is unreviewed`);
  }
}

for (const r of unchecked) {
  ask(r.ticket, `lane ${r.lane} is unchecked: its challenge could not read the code (${failedReads(r)}). Confirm lane ${r.lane}, or re-lane it to A, B or E`);
}
const qsOf = (r) => [...(r.unknowns ?? []), ...(added[r.ticket] ?? [])];
// A parked ticket's own unknowns wait for whoever works it; only its lane and blocker questions are
// asked now.
// One held for triage asks nothing: what it would ask is from the unverified record.
const questions = [
  ...admitted.filter((r) => !untriaged(r)).flatMap((r) => qsOf(r).map((u) => ({ ticket: r.ticket, q: u }))),
  ...[...parked, ...sized].filter((r) => !untriaged(r)).flatMap((r) => (added[r.ticket] ?? []).map((u) => ({ ticket: r.ticket, q: u }))),
  ...unplaced.map((r) => ({ ticket: r.ticket, q: `${r.ticket} is not admitted here: ${awayWhy(r)}. Which repo does it run in? Admit it there (/desk-admit ${r.ticket}), or correct its Repository field and plan it again` })),
  ...featureQs.map((u) => ({ ticket: batchEpic, q: u })),
];
say(`\n${'='.repeat(60)}`);
if (questions.length) {
  say(`QUESTIONS — ${questions.length} across ${new Set(questions.map((q) => q.ticket)).size} ticket(s).`);
  say('Answer these before spawning; nothing is built until they are settled.\n');
  questions.forEach((q, i) => say(`  ${i + 1}. [${q.ticket}] ${q.q}`));
} else {
  say('QUESTIONS — none. Every admitted ticket can start immediately.');
}

if (collisions.length) {
  say(`\nCOLLISIONS — ${collisions.length}:`);
  for (const c of collisions) say(`  ${c.a} ~ ${c.b}: ${c.shared.join(', ')}`);
}
if (appendOnly.bad) say(`\ncollisions: ${appendOnly.bad} — read as none`);

const spawning = order.filter((r) => admitted.includes(r));
if (spawning.length > 1) {
  say(`\nSPAWN ORDER — ${KEEP_ORDER ? KEEP_ORDER_RULE : SPAWN_ORDER_RULE}`);
  spawning.forEach((r, i) => say(`  ${i + 1}. ${r.ticket}  gates ${gates[r.ticket] ?? 0}, ${plannedFiles(r)} planned file(s)`));
}
if (merging.length) {
  say(`\nMERGE ORDER — largest blast radius first (${KIND_ORDER.join(', ')}):`);
  merging.forEach((r, i) => {
    say(`  ${i + 1}. ${r.ticket}  ${kindLabel(r)}: ${KINDS[kindOf(r) ?? 'surface']}${r.change_kind_reason ? ` (${r.change_kind_reason})` : ''}`);
    const behind = [held(r.ticket) && heldBy(r.ticket), mergesAfter(r.ticket)].filter(Boolean).join(', ');
    if (behind) say(`       after ${behind}`);
  });
}
if (contradictions.length) {
  say(`\nCONTRADICTIONS — ${contradictions.length}, where the dependencies override the blast-radius order:`);
  for (const c of contradictions) say(`  ${c}`);
}

if (Object.keys(preds).length) {
  say(`\nDEPENDENCIES — from Jira links, the merge chain${feature?.on ? ' and the feature plan' : ''} (held tickets start once every blocker's PR merges; a parked one stays parked):`);
  for (const [t] of Object.entries(preds)) say(`  ${t} held${liveKeys.has(t) ? '' : ', and parked'}: blocked by ${heldBy(t)}`);
  if (depsArg) {
    say(`--deps "${depsArg}"`);
    say('Pass it to merge-driver.sh as it stands: it already carries the merge chain (one entry per successor, predecessors unioned).');
  }
}
if (Object.keys(mergeOrder).length) {
  say('\nMERGE-ORDER HOLDS — from shared files and Jira links triage judged need only to merge (config §3b "Overlap holds"): each starts now, and the merge driver merges it only once every PR named has merged:');
  for (const [t] of Object.entries(mergeOrder)) say(`  ${t} merges after ${mergesAfter(t)}`);
}
const unkinded = here.filter((r) => laneOk(r) && !kindOf(r)).map((r) => r.ticket);
if (unkinded.length) say(`\n! no change kind on ${unkinded.length} ticket(s): ${unkinded.join(', ')} — ordered as surface work; re-run triage.sh --force to record one`);
const unsized = here.filter((r) => laneOk(r) && !r.size).map((r) => r.ticket);
if (unsized.length) say(`\n! no size on ${unsized.length} ticket(s): ${unsized.join(', ')} — they run on their lane; size them (desk-jira's scale) so anything L or bigger is split`);
if (otherLinks) say(`\n! ${otherLinks} Jira link(s) of another type ignored — only Blocks ("is blocked by") is honoured`);

// Seed the queue in spawn order (`order`). A ticket that collides with another is marked so the spawn
// loop will not run them together. Park precedence: lane, size, cycle, then the dependency hold. A lane, size or design park
// keeps its blockers in held_by beside it, so nothing releases it while its own park stands.
// In feature mode nothing is seeded until the spine is filed and planned and the owner table is
// settled: seeded without them, every child would start with nothing held behind the spine.
const featureUnsettled = feature?.on && (!feature.filed || featureQs.length)
  ? (!feature.plan ? `no feature plan: draft the spine and the owner table into ${featurePath}`
    : !feature.filed ? 'the spine is not filed and planned: file it once approved, triage it, set its key as spine in feature.json and plan it with the rest'
      : `${featureQs.length} question(s) on the owner table: settle them in feature.json`)
  : null;
const handFailed = [];  // needs_person entries for tickets the other repo did not admit
const askRows = unownedHere.filter((u) => own.ask.includes(u.key)).map((u) => u.row);
if (own.assign.size) say(`\nASSIGN — seeding assigns ${[...own.assign].join(', ')} to you, as no one has ${own.assign.size === 1 ? 'it' : 'them'}`);
if (own.ask.length) say(`\nASSIGN — ${askLine(own.ask, askRows, 'seed with')}`);
for (const u of own.unowned.filter((x) => !rowUnset(x.row))) say(`\n${unownedLine(u).replace('admitted unassigned', 'seeded unassigned')}`);
if (process.env.AUTOPILOT_WRITE_QUEUE && !featureUnsettled) {
  if (own.ask.length) refuse(`the queue is not seeded: ${askLine(own.ask, askRows, 'seed again with')}`);
  const notOwned = [];
  for (const key of own.assign) {
    const o = ownTicket(key);
    if (o.why) notOwned.push(`${key}: ${o.why}`);
    else say(o.line);
  }
  if (notOwned.length) refuse(`the queue is not seeded: ${notOwned.length === 1 ? 'an unassigned ticket was' : 'unassigned tickets were'} not assigned to you (${notOwned.join('; ')}): re-run plan-batch to seed`);
}
if (process.env.AUTOPILOT_WRITE_QUEUE && featureUnsettled) refuse(`feature mode is on for ${batchEpic}, so the queue is not seeded: ${featureUnsettled}, then re-run plan-batch`);
if (process.env.AUTOPILOT_WRITE_QUEUE) {
  // pass.mjs reads this decision rather than re-deriving it from feature.json, which can name the
  // epic and a spine in a batch that runs as an ordinary one (a spine parked at triage, say).
  // The spine and the criterion ids it owes a spec for go with it: pass.mjs checks the finished spine
  // against them before it parks for the person's approval. So does the owner table: pass.mjs tells
  // each child the specs it owns, and checks them when it finishes.
  const spineIds = feature?.on ? feature.criteria.map((c) => c.id).filter((id) => feature.plan.owners?.[id] || !feature.plan.untestable?.[id]) : null;
  execFileSync('node', [QUEUE, 'set-batch', `feature=${feature?.on === true}`, `spine=${feature?.on ? feature.spine : 'null'}`,
    `spine_ids=${spineIds ? JSON.stringify(spineIds) : 'null'}`, `owners=${feature?.on ? JSON.stringify(feature.plan.owners ?? {}) : 'null'}`], { stdio: 'ignore' });
  // An epic's children are in this queue before its plan is seeded (epic-plan.mjs startEpic): one that
  // runs in another repo is taken out, or its dependants here would wait on it as an in-batch blocker.
  let queued = {};
  try { queued = readSettled(queueFile()).tickets ?? {}; } catch { /* no queue to take it out of */ }
  const takenOut = [];
  const movedOut = [];  // tickets moved into a sibling epic's batch
  if (Object.values(moves).some((to) => to !== STANDING)) say('\nSIBLING EPICS — joining the batch their blocker is in (config §3b "Epic sibling sync" yes):');
  if (Object.values(moves).includes(STANDING)) say(`\nMAIN FIRST — joining the standing batch, to land on ${SOURCE} before this base builds on it (config §3b "${MAIN_FIRST_ROW}" on):`);
  const holdSetsOf = (r) => [
    `collides_with=${collidesWith(r.ticket).join('|') || 'null'}`,
    `open_questions=${laneOk(r) ? qsOf(r).length : (r.unknowns ?? []).length}`,
    // The questions plan-batch adds are printed and nowhere else: the decider reads them here.
    `plan_questions=${laneOk(r) && added[r.ticket]?.length ? JSON.stringify(added[r.ticket]) : 'null'}`,
    `held_by=${held(r.ticket) ? holdsOf(r.ticket).join('|') : 'null'}`,
    `overlap_held=${overlapHeld[r.ticket]?.length ? overlapHeld[r.ticket].join('|') : 'null'}`,
    `held_outside=${outsideHolds[r.ticket]?.length ? outsideHolds[r.ticket].join('|') : 'null'}`,
    `merge_after=${mergeAfter[r.ticket]?.length ? mergeAfter[r.ticket].join('|') : 'null'}`,
    `merge_order=${mergeOrder[r.ticket]?.length ? mergeOrder[r.ticket].join('|') : 'null'}`,
  ];
  const parkOf = (r) => stepPark(r) ?? untriagedPark(r) ?? lanePark(r)
    ?? (sizeParked(r) ? sizePark(r.size)
    : designParked(r) ? designPark(r)
    : coveredParked(r) ? coveredPark(r, STATE)
    : onCycle.has(r.ticket) ? `dependency cycle: ${onCycle.get(r.ticket)} — ${cycleFix(onCycle.get(r.ticket))}`
    : held(r.ticket) ? `held by orchestrator: blocked by ${heldBy(r.ticket)} — starts once ${heldUntil(r.ticket)}`
    : null);
  // A ticket on a capacity hold (queue.mjs hold --for, admit --until-release) stays on it, as only its
  // release starts it: what the plan holds or parks it on goes into that hold's park, for its release to put back.
  // One held while still queued is released to triaged too: from queued, a pass admits it again, dropping the plan's fields.
  const onHold = (t) => capacityHold(queued[t]);
  // A refused move's question is kept first: another ticket's refused move can write this one again.
  const refusedMove = {};  // ticket -> the question its refused move asks
  const inHold = (r) => {
    const park = refusedMove[r.ticket] ?? parkOf(r);
    return ['park.until_release=true', 'park.from=triaged', `park.own=${park && !park.startsWith(HELD_PREFIX) ? JSON.stringify(newPark(park)) : 'null'}`,
      ...holdSetsOf(r).map((s) => s.replace(/^held_(by|outside)=/, 'park.held_$1='))];
  };
  const seeded = new Set();
  for (const r of order) {
    const t = r.ticket;
    if (elsewhere(r)) {
      if (queued[t]) { execFileSync('node', [QUEUE, 'drop', t], { stdio: 'ignore' }); takenOut.push(t); }
      continue;
    }
    // One already in the queue that is done or running (an epic's child that finished, merged or started
    // before its plan was seeded) keeps its record: set triaged again, it would read as gone round again
    // since its merge, so its worker's AUTOPILOT_DONE kept it from respawning and the merge driver held
    // everything behind it for ever.
    if (['done', 'running'].includes(queued[t]?.state)) {
      say(`  ${t} is ${queued[t].state} in the queue already: kept as it is`);
      continue;
    }
    execFileSync('node', [QUEUE, 'add', t, r.type ?? 'Bug', r.lane], { stdio: 'ignore' });
    const runnable = admitted.includes(r) && !held(t) && !untriaged(r) && !designParked(r) && !coveredParked(r);
    const sets = [
      `lane=${r.lane}`, `branch=${r.branch}`,
      ...(onHold(t) ? inHold(r) : [`state=${runnable ? 'triaged' : 'parked'}`, ...holdSetsOf(r)]),
      // Whether it can run in a cloud session; where it does is decided when it starts (pass/shared.mjs
      // placeAtStart). A pin to this computer (location=local) is the person's, kept until location=auto.
      // One in the local share is pinned here as queue.mjs admit pins it.
      ...(queued[t]?.location === 'local' ? [] : placed[t].share ? ['location=local', `pinned=${LOCAL_SHARE}`] : ['location=auto']),
      `cloud_ok=${placed[t].where === 'cloud' || (placed[t].share && !effortFor(t)) ? 'true' : 'null'}`,
    ];
    execFileSync('node', [QUEUE, 'set', t, ...sets], { stdio: 'ignore' });
    const park = parkOf(r);
    if (onHold(t)) say(`  ${t} stays on hold until queue.mjs release ${t}`);
    else if (park) execFileSync('node', [QUEUE, 'park', t, park], { stdio: 'ignore' });
    seeded.add(t);
    // Moved now, before anything it blocks here is seeded behind it (topo), so the move finds nothing
    // held on it. Refused, it stays held as at no on its blockers, and asks whether to move it by hand.
    if (moves[t]) {
      const to = moves[t];
      const flag = to === STANDING ? '--main-first' : '--sibling';
      const mv = spawnSync('node', [QUEUE, 'transfer', t, to, flag], { encoding: 'utf8', env: process.env });
      if (mv.status === 0) { movedOut.push(t); say(`  ${(mv.stdout ?? '').trim()}`); continue; }
      const why = `${mv.stderr ?? ''}${mv.stdout ?? ''}`.trim().split('\n').pop() || `exit ${mv.status}`;
      // Each ticket seeded already whose holds that changed is written again, and parked if now held.
      for (const k of stayAtSeed(t, `the move into ${batchName(to)} was refused (${why})`)) {
        if (!seeded.has(k)) continue;
        if (onHold(k)) { execFileSync('node', [QUEUE, 'set', k, ...inHold(byKey[k])], { stdio: 'ignore' }); continue; }
        const nowHeld = k !== t && parkOf(byKey[k])?.startsWith('held by orchestrator');
        execFileSync('node', [QUEUE, 'set', k, ...holdSetsOf(byKey[k]), ...(nowHeld ? ['state=parked'] : [])], { stdio: 'ignore' });
        if (nowHeld) execFileSync('node', [QUEUE, 'park', k, parkOf(byKey[k])], { stdio: 'ignore' });
      }
      const holding = held(t) ? `; held meanwhile by ${heldBy(t)}` : '';
      const question = `could not join ${batchName(to)} (${why}): move it with queue.mjs transfer ${t} ${to} ${flag}, or hold it here${holding}`;
      refusedMove[t] = question;
      execFileSync('node', [QUEUE, ...(onHold(t) ? ['set', t, ...inHold(r)] : ['park', t, question])], { stdio: 'ignore' });
      handFailed.push({ ticket: t, why: 'question', detail: `${t} was not moved into ${batchName(to)} (${why}): move it with queue.mjs transfer ${t} ${to} ${flag}, or hold it here` });
    }
  }
  // add leaves a ticket already queued (an epic's admitted children) where it was, so the order is laid over them too.
  // With --keep-order the user named the order, so each ticket is placed and the pass's re-sort keeps it.
  execFileSync('node', [QUEUE, 'order', ...order.filter((r) => !elsewhere(r) && !movedOut.includes(r.ticket)).map((r) => r.ticket), ...(KEEP_ORDER ? ['--placed'] : [])], { stdio: 'ignore' });
  // Seeding admits the batch, so the calls taken on triage's judgement are logged now, as intake logs
  // a record's calls when it admits the ticket.
  if (taken.length) {
    let repo = null;
    try { repo = ghRepo(); } catch { /* outside a repo: logged without one */ }
    appendDecisions(taken.map(({ ticket, decision }) => decisionEntry({ decision, ticket, run: 'plan-batch', repo, source: 'triage' })), STATE);
  }
  say('\nqueue seeded.');
  if (takenOut.length) say(`taken out of this queue, since each runs in another repo: ${takenOut.join(', ')}`);
  if (handed.length) say(`\nELSEWHERE — ${handed.length} ticket(s) admitted into the repo their Jira Repository names, not this queue:`);
  for (const r of handed) {
    const h = handOver(r, onHold(r.ticket));
    if (h.ok) say(`  ${r.ticket} → ${elsewhere(r).ghRepo}: ${h.line}`);
    else {
      say(`  ${r.ticket} → ${elsewhere(r).ghRepo}: NOT ADMITTED (${h.why}). Admit it there: ${h.cmd}`);
      handFailed.push({ ticket: r.ticket, why: 'question', detail: `${r.ticket} was not admitted in ${elsewhere(r).ghRepo} (${h.why}): admit it there with ${h.cmd}` });
    }
  }
}

// ---- verdict -------------------------------------------------------------
// Everything the person settles before Stage 3, so the orchestrator branches on this rather than on
// the plan's wording: each question, each ticket a worker would park on for its lint, each lane C or D
// park whose challenge did not confirm it, and each park (lane, size, cycle; a hold is not one).
// A park of its own is listed once, as that park.
const cycled = ours.filter((r) => onCycle.has(r.ticket) && !parked.includes(r) && !sized.includes(r));
const needsPerson = [
  ...questions.map((q) => ({ ticket: q.ticket, why: 'question', detail: q.q })),
  ...linted.map((r) => ({ ticket: r.ticket, why: 'lint',
    detail: r.lint_error ? `lint did not run (${r.lint_error})` : `${lintBlocking(r).length} blocking finding(s): fix the ticket (desk-jira lint ${r.ticket})` })),
  ...parked.filter((r) => r.lane_challenge?.verdict !== 'CONFIRM').map((r) => (laneUnchecked(r)
    ? { ticket: r.ticket, why: 'challenge_inconclusive', detail: `lane ${r.lane} is unchecked, reads failed: ${failedReads(r)}` }
    : { ticket: r.ticket, why: 'challenge_not_run', detail: `lane ${r.lane} is unreviewed: ${r.lane_challenge?.reason ?? 'no challenge recorded'}` })),
  ...[...new Set([...stepped, ...waiting, ...parked, ...sized, ...undesigned, ...covered, ...cycled])].map((r) => ({ ticket: r.ticket, why: 'parked', detail: ticketVerdict(r) })),
  ...handFailed,
  ...own.ask.map((key) => ({ ticket: key, why: 'question', detail: askLine(own.ask, askRows, 'seed with') })),
  ...(feature?.on && !feature.filed ? [{ ticket: batchEpic, why: 'feature_plan',
    detail: feature.plan ? 'approve the drafted spine and owner table, then file the spine under the epic and plan it with the rest' : `draft the spine and the owner table into ${featurePath}, then re-run plan-batch` }] : []),
];
if (needsPerson.length) say(`\nNEEDS YOU BEFORE STAGE 3: ${needsPerson.length} item(s) — ${[...new Set(needsPerson.map((n) => n.ticket))].join(', ')}`);
// exitCode, not exit(): a long plan to a pipe must flush before the process ends.
process.exitCode = verdict(needsPerson.length ? 'show_person' : 'go_on', plan.join('\n'), needsPerson);
