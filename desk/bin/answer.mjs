#!/usr/bin/env node
// Answer a ticket's open question — either a triage unknown (before it is spawned)
// or a live worker's paused question (while it waits).
//
// It RECORDS the answer; it never changes a ticket's state. A parked ticket stays parked: whether
// it resumes, is requeued, or is finished by hand is the orchestrator's decision (the autopilot
// skill and orchestrator-recovery.md), because a park can be a lane C/D ticket that must not run
// unattended at all, and un-parking here once sent exactly such a ticket to a headless worker.
// Exits 0 once the answer is recorded, or 11 (show the person) on any refusal or error: EXIT in
// batch-state.mjs.
import {
  ANSWER_VIA_ENV,
  acceptsByLabel,
  gapsRoute,
} from './accept-gaps.mjs';
import {
  ASK_BY_ENV,
  answerLedgerOn,
  askAnswered,
} from './ask-ledger.mjs';
import {
  EXIT,
  approvesStep,
  bareHold,
  bareHoldText,
  crashShowsPerson,
  grantFor,
  isHeld,
  neverStep,
  openUnknowns,
  readQueue,
  readTriage,
  refusedStep,
  unknownsOf,
  workerRefusedStep,
} from './batch-state.mjs';
import { useTicketBatch } from './batches.mjs';
import { saveAnswer } from './briefing.mjs';
import { readRegistry } from './claude-logins.mjs';
import { cutText } from './cut-text.mjs';
import {
  criteriaNamed,
  settlesScope,
} from './decisions-change.mjs';
import { parseDecision } from './decisions.mjs';
import {
  SAFE_ID,
  configValue,
  ghRepo,
  permission,
  queueFile,
  runBin,
  stateDir,
  ticketKind,
} from './desk-env.mjs';
import { gapsOnOpenPr } from './fix-tries.mjs';
import {
  installAnswer,
  installSaidText,
  installStage,
  installUnchanged,
} from './install-answer.mjs';
import { readSettled } from './moved-out.mjs';
import {
  DEFAULT_DAYS,
  NOT_NOW,
  addPutOff,
  clearPutOff,
  notNowPath,
  putOffEntry,
  putOffFor,
} from './not-now.mjs';
import { blockersOf } from './queue-states.mjs';
import {
  markApplied,
  matchRecorded,
  recordAnswer,
} from './recorded-answers.mjs';
import { recommendedAnswer } from './recoveries.mjs';
import {
  recordRuling,
  trackerRow,
} from './ruling-decisions.mjs';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

crashShowsPerson();
const QUEUE = join(runBin(), 'queue.mjs');

const argv = process.argv.slice(2);
// --replay <TICKET> is the pass, once it has recorded a park: it applies to that park the answer given
// after the worker exited on it and before the pass saw it (early_answer, recorded below). That answer
// is in the briefing already, so a replay writes only what an answer does to a park: its ask answered,
// a put-off, a grant, a session step. An early answer from before the worker parked is not its answer,
// and is only cleared. pass.mjs early-answer runs it.
if (argv[0] === '--replay') {
  const key = argv[1] ?? '';
  if (!SAFE_ID.test(key) || key.includes('..')) {
    console.error(`'${key}' is not usable as a ticket id`);
    process.exit(EXIT.SHOW_PERSON);
  }
  useTicketBatch(key);
  const t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[key] : null;
  const early = t?.early_answer;
  // Kept until the park is in the queue file (a pass whose write was refused records it again next pass).
  if (!early || t.state !== 'parked') process.exit(0);
  const since = t.park?.since;
  if (since && Date.parse(early.at) >= Date.parse(since)) {
    console.log(`${key}: an answer given at ${early.at}, after its worker parked and before the pass saw the park, applied to it.`);
    recordDecision(key, stateDir(), { text: String(early.text ?? ''), by: early.by ?? 'person', stamp: early.at, ruling: true });
    await parkEffects(key, stateDir(), { text: String(early.text ?? ''), approve: early.approve === true, by: early.by ?? 'person', session: early.session ?? null, stamp: early.at });
    if (!NOT_NOW.test(String(early.text ?? ''))) recordAnswer(stateDir(), { ticket: key, park: t.park, text: String(early.text ?? ''), by: early.by ?? 'person', at: early.at });
  }
  execFileSync('node', [QUEUE, 'set', key, 'early_answer=null'], { stdio: 'ignore' });
  process.exit(0);
}
// --apply <TICKET> is the pass answering a park with the person's recorded answer to the same ticket,
// cause and subject on the same evidence (recorded-answers.mjs matchRecorded, checked again here). It
// records what an answer does, as a default's, so the applied answer is never itself recorded as theirs.
if (argv[0] === '--apply') {
  const key = argv[1] ?? '';
  if (!SAFE_ID.test(key) || key.includes('..')) {
    console.error(`'${key}' is not usable as a ticket id`);
    process.exit(EXIT.SHOW_PERSON);
  }
  useTicketBatch(key);
  const t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[key] : null;
  const m = t?.state === 'parked' && !isHeld(t) ? matchRecorded(stateDir(), t) : null;
  if (m?.verdict !== 'apply') {
    console.error(`${key}: no recorded answer applies to its park: ${m?.why ?? 'none is recorded for its ticket, cause and subject'}. Nothing recorded`);
    process.exit(EXIT.SHOW_PERSON);
  }
  const stamp = new Date().toISOString();
  // Marked first, under the file's lock: a lock that stays busy fails here with nothing saved.
  markApplied(stateDir(), m.id, m.evidence, stamp);
  saveAnswer(stateDir(), key, m.entry.answer, stamp);
  await parkEffects(key, stateDir(), { text: m.entry.answer, approve: false, by: 'default', session: null, stamp });
  console.log(`${key}: answered with your answer of ${m.entry.at}: ${m.entry.answer}`);
  process.exit(0);
}
// --taken, before the ticket, is the decider taking the option a worker's park recommended
// (decider.mjs may run answer.mjs only in this form). It takes the call as decisions.mjs log does,
// '{"question","options","chose","category"}', and refuses an ask category before writing anything,
// so the category is checked at the write and not only by the log that follows it. Such an answer
// approves no step, so it never records a grant, and a park on a refused step is refused outright.
const taken = argv[0] === '--taken';
const [ticket, ...args] = taken ? argv.slice(1) : argv;
// Leading flags, in any order. --approve says outright that the answer approves the step its park asks
// for (batch-state.mjs grantFor). --all says the answer settles every open question, as the one item
// that joins them all does (digest.mjs answer); without it an answer settles one: the triage question
// --question <n> numbers (its place in the triage record's unknowns, from 1), else the first still open.
// --decision marks the note as the person's ruling, so one naming a criterion goes into the ticket file's
// Decisions even when it answers no open question (a fix or conflict try's note, below).
const rest = [...args];
let approveFlag = false;
let settleAll = false;
let questionNo = null;
let decisionFlag = false;
while (['--approve', '--all', '--question', '--decision'].includes(rest[0])) {
  const flag = rest.shift();
  if (flag === '--approve') approveFlag = true;
  else if (flag === '--all') settleAll = true;
  else if (flag === '--decision') decisionFlag = true;
  else questionNo = rest.shift() ?? '';
}
const given = rest.join(' ').trim();
const USAGE = 'usage: answer.mjs <TICKET> [--approve] [--decision] [--all | --question <n>] "<the answer>"\n       answer.mjs --taken <TICKET> \'{"question","options":[…],"chose","category"}\'';
if (!ticket || !given) {
  console.error(USAGE);
  process.exit(EXIT.SHOW_PERSON);
}
if (questionNo !== null && (!/^[1-9]\d*$/.test(questionNo) || settleAll || taken)) {
  console.error(`--question takes the number of one triage question (1 for the first), and never goes with --all or --taken\n${USAGE}`);
  process.exit(EXIT.SHOW_PERSON);
}
const call = taken ? parseDecision(given) : null;
if (call && !call.ok) {
  console.error(`not taken: ${call.why}. Nothing recorded`);
  process.exit(EXIT.SHOW_PERSON);
}
const text = call ? recommendedAnswer(call.decision, 'the decider') : given;
if (!SAFE_ID.test(ticket) || ticket.includes('..')) {
  console.error(`'${ticket}' is not usable as a ticket id (letters, digits, . _ - only; no ..)`);
  process.exit(EXIT.SHOW_PERSON);
}
if (taken && approveFlag) {
  console.error('--taken takes a recommended call and approves no step, so it never goes with --approve');
  process.exit(EXIT.SHOW_PERSON);
}
if (taken && decisionFlag) {
  console.error('--taken is the decider\'s take, not the person\'s ruling, so it never goes with --decision');
  process.exit(EXIT.SHOW_PERSON);
}
// The answer goes to the batch holding the ticket, and the queue.mjs it runs follows (DESK_BATCH).
useTicketBatch(ticket);
const STATE = stateDir();
// A ticket done on an open PR held on review gaps the person settles (a person's call, a measurement):
// an answer here stays in its briefing, or a ticket file it may not have, and no worker on the PR acts on
// it. Its route is needs-you's answer, or the person's own comment for gaps only that accepts: named
// here, and nothing recorded. needs-you's own answer comes through here (ANSWER_VIA_ENV) and is recorded.
if (!taken && process.env[ANSWER_VIA_ENV] !== 'needs-you') {
  let t = null;
  try { t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null; } catch { /* no queue */ }
  const held = gapsOnOpenPr(t);
  if (held) {
    let repo = null;
    try { repo = ghRepo(); } catch { /* no repo config: the route names <repo> */ }
    console.error(`${ticket} is done on PR #${t.result.pr}, which is still open and held on review gaps only a person settles (a person's call or a measurement). `
      + `An answer here${decisionFlag ? ', --decision or not,' : ''} would stay in its briefing, where no worker on the PR reads it, so nothing was recorded: `
      + `${gapsRoute(ticket, t.result.pr, held, { repo, text })}.`);
    process.exit(EXIT.SHOW_PERSON);
  }
}
let takenQuestion = null;
if (taken) {
  let t = null;
  try { t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null; } catch { /* no queue */ }
  if (t?.state !== 'parked' || isHeld(t)) {
    console.error(`${ticket} is not parked, so there is no recommended call to take: nothing recorded`);
    process.exit(EXIT.SHOW_PERSON);
  }
  // A park a session has claimed is that session's, as the pass's own take leaves it (pass.mjs
  // takeRecommended): a take would requeue a worker beside the session that owns the ticket.
  if (t.park?.claim?.session) {
    console.error(`${ticket} is claimed by session ${t.park.claim.session}, so its call is that session's: nothing recorded`);
    process.exit(EXIT.SHOW_PERSON);
  }
  if (refusedStep(t.park?.question)) {
    console.error(`${ticket} parked on a refused step, which only a person approves: nothing recorded`);
    process.exit(EXIT.SHOW_PERSON);
  }
  takenQuestion = String(t.park?.question ?? '');
}

// The ticket's triage questions, numbered as --question numbers them; none without a triage record.
let unknowns = [];
try { unknowns = unknownsOf(readTriage(STATE, ticket).unknowns); } catch { /* no triage record: no question to name */ }
if (questionNo !== null) {
  let t = null;
  try { t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null; } catch { /* no queue */ }
  const n = Number(questionNo);
  const named = unknowns[n - 1];
  const why = !named ? `${ticket} has ${unknowns.length} triage question(s), so there is no question ${n}`
    : !(Number(t?.open_questions) > 0) ? `${ticket} has no triage question open`
      : !openUnknowns(unknowns, t).includes(named) ? `${ticket}'s question ${n} is already answered ("${named}")` : null;
  if (why) {
    console.error(`${why}: nothing recorded`);
    process.exit(EXIT.SHOW_PERSON);
  }
}

const stamp = new Date().toISOString();
const putOffAnswer = NOT_NOW.test(text);
if (putOffAnswer) takeBackInstall(ticket);

mkdirSync(join(STATE, 'answers'), { recursive: true });
mkdirSync(join(STATE, 'briefings'), { recursive: true });

// Is a worker actually live for this ticket right now? Only then does the mailbox make sense.
let waiting = false;
let sessionId = null;
let parkedReason = null;
let heldNow = false;
let running = false;
let answersQuestion = false;
let parkAnswered = null;
try {
  const Q0 = readSettled(queueFile());
  const sid = Q0.tickets?.[ticket]?.session_id;
  sessionId = sid ?? null;
  const park = Q0.tickets?.[ticket]?.park;
  if (park) parkedReason = cutText(park.question ?? JSON.stringify(park), 300);
  running = Q0.tickets?.[ticket]?.state === 'running';
  heldNow = isHeld(Q0.tickets?.[ticket]);
  answersQuestion = parkedQuestion(Q0.tickets?.[ticket]) || Number(Q0.tickets?.[ticket]?.open_questions) > 0;
  if (parkedQuestion(Q0.tickets?.[ticket])) parkAnswered = Q0.tickets[ticket].park;
  if (sid) {
    waiting = !!readRegistry().live?.some((a) => a.sessionId === sid);
  }
} catch { waiting = false; }

// The answers/ file is a mailbox for a worker that is WAITING RIGHT NOW. Writing it when
// nobody is waiting leaves a stale file that satisfies the next worker's wait instantly,
// so its very first wait reads as answered. Triage answers go to the briefing only.
//
// A parked worker exits almost at once (it cannot block under dontAsk), so an answer that
// needs a human routinely arrives after the worker has gone. That is not a delivery failure
// to retry; the work is simply nobody's until the orchestrator picks it up. Say so loudly:
// a one-line "(no worker waiting)" reads as though it had been handled.
//
// A RUNNING (not parked) worker does not poll the mailbox either — use SendMessage for it.
if (waiting) {
  writeFileSync(join(STATE, 'answers', `${ticket}.txt`), `${text}\n`);
  console.log(`(worker for ${ticket} is live — mailbox written. It only reads the mailbox while parked; if it is working, SendMessage it instead and delete the file.)`);
} else {
  console.log(
    sessionId
      ? `(worker for ${ticket} has EXITED — nothing received this answer)`
      : `(no worker running for ${ticket} — recorded in the briefing, not the mailbox)`,
  );
  // A held ticket releases by itself, and a put-off one waits for its inputs to change.
  if (parkedReason && !heldNow && !putOffAnswer) {
    console.log(
      `\n!! ${ticket} is parked and no worker will act on this answer.\n` +
        '   THE ORCHESTRATOR MUST COMPLETE THE PARKED STEP ITSELF, or requeue the ticket\n' +
        '   (see references/orchestrator-recovery.md). Do not assume answering was enough.\n' +
        `   Parked on: ${parkedReason}`,
    );
  }
}

// The briefing is what a future or resumed worker actually reads, so the answer has to
// survive there too — the answers file is consumed and deleted by the worker.
saveAnswer(STATE, ticket, text, stamp);

// Who answered: the decider when taken, by default when the pass took a recommended option
// (ASK_BY_ENV), the decider too when ASK_BY_ENV says so (needs-you.mjs record answer --by decider, a
// review gap's recommendation it took on a PR), else the person, in the session it came from where one is named.
const by = taken || process.env[ASK_BY_ENV] === 'decider' ? 'decider' : process.env[ASK_BY_ENV] === 'default' ? 'default' : 'person';
const session = by === 'default' ? null : process.env.CLAUDE_CODE_SESSION_ID ?? null;

recordDecision(ticket, STATE, { text, by, stamp, ruling: decisionFlag || answersQuestion });

// The person's answer to a park is kept on its ticket, cause and subject, for the pass to apply to the
// same park on the same evidence (recorded-answers.mjs). A "not now" answers nothing, and a take or a
// default is never kept as theirs.
if (parkAnswered && !putOffAnswer) {
  try { recordAnswer(STATE, { ticket, park: parkAnswered, text, by, at: stamp }); } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but not kept for the same question asked again: ${e.message}`);
  }
}

// A worker parks and exits at once, and the pass records the park later: until then the ticket reads
// running with no worker live, and nothing here can act on a park the queue does not hold yet. The
// answer is kept on the ticket, and the pass replays it on the park it records (--replay above). The
// latest answer is the one kept, as a later answer takes a grant away.
if (running && !waiting) {
  try {
    execFileSync('node', [QUEUE, 'set', ticket, `early_answer=${JSON.stringify({ text, approve: approveFlag, by, session, at: stamp })}`], { stdio: 'ignore' });
    console.log(`${ticket}: it reads running with no worker live, so if its worker parked, the pass applies this answer to that park once it records it.`);
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but not kept for a park its worker may have left: ${e.message}`);
  }
}

// A taken call is taken once, as the pass's own take records it (pass.mjs takeRecommended): the same
// park asked again goes to the person, not to another take.
if (taken) {
  try {
    execFileSync('node', [QUEUE, 'set', ticket, `auto_answered=${JSON.stringify({ question: takenQuestion, chose: call.decision.chose, at: stamp, by: 'decider' })}`], { stdio: 'ignore' });
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but not as taken once: ${e.message}`);
    process.exit(EXIT.SHOW_PERSON);
  }
}

await parkEffects(ticket, STATE, { text, approve: approveFlag, by, session, stamp });

// A triaged ticket's questions are its triage unknowns: a count reaching zero is what makes it eligible
// to spawn. An answer settles one of them, or every one with --all, so a ticket answered one question
// at a time does not start half answered. A parked ticket's count goes down too, but it is left parked,
// with its park intact, for the orchestrator to decide.
try {
  const Q = existsSync(queueFile()) ? readQueue(queueFile()) : { tickets: {} };
  if (Q.tickets?.[ticket]) {
    const st = Q.tickets[ticket].state;
    const open = Math.max(0, Number(Q.tickets[ticket].open_questions) || 0);
    const left = settleAll ? 0 : Math.max(0, open - 1);
    // The triage questions this answer closes, each recorded answered once: every open one with --all,
    // the one --question numbers, else only the one question open, when it is a triage question. An
    // answer naming neither, with several open, lowers the count and records no question answered:
    // nothing says which it answered, and recording the wrong one would hide a question nobody answered.
    const openNow = open ? openUnknowns(unknowns, Q.tickets[ticket]) : [];
    const closes = settleAll ? openNow : questionNo !== null ? [unknowns[Number(questionNo) - 1]]
      : open === 1 && openNow.length === 1 ? openNow : [];
    const had = Array.isArray(Q.tickets[ticket].answered_questions) ? Q.tickets[ticket].answered_questions : [];
    const settle = () => {
      execFileSync('node', [QUEUE, 'set', ticket, `open_questions=${left}`,
        ...(closes.length ? [`answered_questions=${JSON.stringify([...had, ...closes])}`] : [])], { stdio: 'ignore' });
      for (const c of closes) console.log(`${ticket}: closed triage question ${unknowns.indexOf(c) + 1}: ${c}`);
    };
    const stillNos = openNow.filter((u) => !closes.includes(u)).map((u) => unknowns.indexOf(u) + 1);
    const stillOpen = left ? `; ${left} question(s) still open (answer each with answer.mjs ${ticket} --question <n> "<answer>"${stillNos.length ? `, <n> one of ${stillNos.join(', ')}` : ''}, or all at once with --all)` : '';
    if (isHeld(Q.tickets[ticket])) {
      // Held behind a Jira blocker: the answer settles its questions, and the hold stays, so it
      // still starts only once the blocker's PR has merged (release_chain, or the sanctioned release).
      settle();
      const by = blockersOf(Q.tickets[ticket]);
      if (bareHold(Q.tickets[ticket])) console.log(`${ticket}: answered${stillOpen}. It is ${bareHoldText(ticket)}.`);
      else console.log(`${ticket}: answered${stillOpen}. It is held — it releases when ${by.join(', ') || '?'} merge${by.length > 1 ? '' : 's'}.`);
    } else if (st === 'triaged' || st === 'queued') {
      settle();
      console.log(left ? `${ticket}: answered${stillOpen}. It does not start until they are answered.` : `${ticket}: answered.`);
    } else if (st === 'parked') {
      // The count is not the park: a parked ticket stays parked, but its questions are answered, so
      // a re-laned ticket can be requeued once none is open (queue.mjs requeue refuses open questions).
      settle();
      if (left) console.log(`${ticket}: answered${stillOpen}.`);
      if (putOffAnswer) {
        console.log(`${ticket}: put off. It stays parked and is not asked again until its inputs change ` +
          '(or `digest.mjs ask-again` clears it): do not requeue it or do the parked step.');
      } else {
        console.log(`${ticket}: answer recorded in its briefing. It is STILL PARKED — the orchestrator decides whether it ` +
          'resumes, is requeued (`queue.mjs requeue <TICKET>`), or is finished by hand. A lane C or D ' +
          'park is never requeued for a headless worker.');
      }
    } else {
      console.log(`${ticket}: answer recorded (state ${st}).`);
    }
  } else {
    console.log(`${ticket}: answer recorded (not in the queue yet — it will be read at spawn).`);
  }
} catch (e) {
  console.error(`answer recorded, but the queue could not be updated: ${e.message}`);
  process.exit(EXIT.SHOW_PERSON);
}

// A ticket waiting on the person's answer to its park: a hold is not a question.
function parkedQuestion(t) {
  return t?.state === 'parked' && !!t.park && !isHeld(t);
}

// An answer settling scope (it names a criterion such as AC3, or says out of scope or a scope ruling:
// decisions-change.mjs settlesScope) goes into the ticket's Decisions section as a dated entry naming who
// decided, where desk-review reads it as settling that criterion (phase-5-requirements.md) and the pass
// restarts the worker for it (decisions-change.mjs). Only a ruling is written: an answer to a parked or
// triage question, or a note sent with --decision. Any other note, such as a fix or conflict try's hint,
// stays in the briefing, whatever criteria it names, unless it accepts a gap by its criterion's label
// (accept-gaps.mjs acceptsByLabel): that is the person's ruling on the criterion however it came, and the
// next review reads the gap as settled only from the Decisions, so no fix try is spent on it (DS-1689).
// It goes into the ticket file desk keeps
// ($DESK_STATE/tickets/<KEY>.md), and into the tracker's copy where config §3 lets desk edit it (a GitHub
// issue under gh-issue-edit, a Jira ticket under jira-edit), read back after (ruling-decisions.mjs), so a
// worker never parks to ask for it (DS-1238). A "not now" settles nothing, and nor does the decider's or
// a default's take: settling scope is the person's ruling, and a recommendation that accepts a gap is
// never taken for them. The ruling is kept on a queued ticket (`ruling`), so the pass can write it for a
// worker whose park asks only for that entry (pass.mjs settleDecisionsAsk).
function recordDecision(ticket, STATE, { text, by, stamp, ruling }) {
  if (NOT_NOW.test(text) || !settlesScope(text)) return;
  const named = criteriaNamed(text);
  const what = named.length ? `it names ${named.join(', ')}` : 'it rules on its scope';
  if (by !== 'person') {
    console.log(`${ticket}: ${what}, but it is the ${by}'s take, not the person's ruling, so it is not written into its Decisions.`);
    return;
  }
  if (!ruling && !acceptsByLabel(text, criteriaNamed)) {
    console.log(`${ticket}: ${what}, but it answers no parked or triage question, accepts no gap by its label and was not sent with --decision, so it is in the briefing only, not its Decisions.`);
    return;
  }
  let who = null;
  try { who = configValue('name') ?? null; } catch { /* outside a repo */ }
  let row = null, repo = null;
  try { row = trackerRow(ticketKind(ticket).kind, configValue('tracker')); } catch { /* no config: the ticket file alone */ }
  try { repo = ghRepo(); } catch { /* no repo config: an issue is not written */ }
  const r = recordRuling({ ticket, state: STATE, text, stamp, who, row, perm: permission, repo, keepRead: (file, before) => keepIssueRead(ticket, file, before) });
  const settles = named.length ? `, which desk-review reads as settling ${named.length === 1 ? 'it' : 'them'}` : '';
  if (r.file === 'written' || r.file === 'already') console.log(`${ticket}: ${what}, so it is in its ticket file's Decisions (${r.path})${settles}.`);
  else if (r.file === 'failed') console.error(`${ticket}: answer recorded in the briefing, but not in its ticket file's Decisions: ${r.fileWhy}`);
  if (r.tracker?.done) console.log(`${ticket}: ${what}, so it is in ${r.tracker.target}'s Decisions too, read back after the write${r.tracker.already ? ' (it was there already)' : ''}.`);
  else if (r.tracker) console.log(`${ticket}: ${what}, but it is not in the tracker's Decisions: ${r.tracker.why}. Add it there by hand if the ticket needs it.`);
  if (r.file === 'missing' && !r.tracker?.done) console.log(`${ticket}: ${what}, but desk keeps no ticket file for it, so it is not in a Decisions section: record it on the ticket itself for desk-review to read it as settled.`);
  try {
    const t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null;
    if (t) execFileSync('node', [QUEUE, 'set', ticket, `ruling=${JSON.stringify({ text, at: stamp })}`], { stdio: 'ignore' });
  } catch (e) {
    console.error(`${ticket}: its ruling is in its Decisions, but not kept on the ticket for the pass: ${e.message}`);
  }
}

// An issue's ticket file is refreshed from the issue only when the issue changed since it was last read:
// its queue `issue_read`, else the file's mtime (ticket-refresh.mjs issueChanged). Writing the answer
// moves that mtime, so an issue edited before the answer would read as already in the file and never
// reach it. So the last read stays what it was: recorded as `issue_read` where the queue holds the
// ticket with none yet, else the file's mtime is put back.
function keepIssueRead(ticket, file, before) {
  let kind = null;
  try { kind = ticketKind(ticket).kind; } catch { /* no config: not an issue desk refreshes */ }
  if (kind !== 'issue') return;
  let t = null;
  try { t = existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null; } catch { /* no queue */ }
  if (t?.issue_read) return;
  if (t) {
    try { execFileSync('node', [QUEUE, 'set', ticket, `issue_read=${before.mtime.toISOString()}`], { stdio: 'ignore' }); return; } catch { /* the mtime is put back instead */ }
  }
  try { utimesSync(file, before.atime, before.mtime); } catch (e) {
    console.error(`${ticket}: its ticket file's time could not be put back (${e.message}), so an issue edit made before this answer may not reach it until the issue changes again`);
  }
}

// A "not now" takes back an earlier answer on the packages a park asks for, so no pass adds them and the
// person is asked again. Done before anything is recorded, and before the put-off, which records the
// actions the asked park offers. Where it cannot be taken back (they are being added now, or already are,
// or the queue refused the write), nothing is recorded and the person is told so, never that nothing is installed.
function takeBackInstall(ticket) {
  const read = () => (existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null);
  let t = null;
  try { t = read(); } catch { /* no queue */ }
  if (!t?.park?.install) return;
  let why = installStage(t) ? installSaidText(t) : null;
  if (!why) {
    try {
      execFileSync('node', [QUEUE, 'set', ticket, 'park.install=null', 'park.gate.asked=true', ...installUnchanged(t)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      console.log(`${ticket}: its earlier answer on the packages it asks for is withdrawn: nothing is installed until you say yes again.`);
      return;
    } catch (e) {
      let after = null;
      try { after = read(); } catch { /* said below */ }
      why = installStage(after) ? installSaidText(after)
        : `its earlier answer on the packages it asks for could not be taken back, so a pass may still add them (${String(e.stderr || e.message).trim()}). Say "not now" again.`;
    }
  }
  console.error(`${ticket}: ${why} Nothing recorded`);
  process.exit(EXIT.SHOW_PERSON);
}

// What an answer does to the ticket's park, where it holds one: an answer given now, or one given before
// the pass recorded the park, replayed onto it (--replay). Each part reads the queue as it stands.
async function parkEffects(ticket, STATE, { text, approve, by, session, stamp }) {
  const putOffAnswer = NOT_NOW.test(text);
  const now = () => (existsSync(queueFile()) ? readQueue(queueFile()).tickets?.[ticket] : null);

  // An answer to a park answers its ask (ask-ledger.mjs), by `by`. A "not now" puts the ask off, and
  // answers nothing.
  try {
    const t = now();
    if (t?.state === 'parked' && t.park?.since && !isHeld(t) && !putOffAnswer) {
      for (const l of askAnswered(queueFile(), { key: ticket, since: t.park.since, by, session, at: stamp }, { on: answerLedgerOn(), by: 'answer.mjs' })) console.error(l);
    }
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but not as its ask's answer: ${e.message}`);
  }

  // A "not now" answer to a park puts its question off: it goes in the register with the inputs it
  // depends on, and is not asked again until they change (not-now.mjs). Any other answer to it ends an
  // earlier deferral, so the same question parked again is asked. Only a park is put off: a running
  // worker's question is not in the queue yet, and triage unknowns are counted down by any answer.
  try {
    const t = now();
    const question = t?.state === 'parked' && t.park?.question && !isHeld(t) ? t.park.question : null;
    if (putOffAnswer && question) {
      let name = null;
      try { name = configValue('name') ?? null; } catch { /* outside a repo */ }
      const { days } = putOffFor(text);
      addPutOff(putOffEntry({ question, ticket, inputs: t.park.inputs ?? {}, by: name, at: stamp, days }), STATE);
      console.log(`${ticket}: put off in ${notNowPath(STATE)}; it is not asked again until its inputs change or ${days === DEFAULT_DAYS ? 'a week passes' : `${days} days pass`}.`);
      // With the actions its needs-you item offers, so one it gains brings it back there.
      try { (await import('./needs-you.mjs')).stampActions({ stateDir: STATE, ticket, question }); }
      catch (e) { console.error(`${ticket}: put off, but without its actions, so a new one will not bring it back: ${e.message}`); }
    } else if (putOffAnswer) {
      console.log(`${ticket}: "not now", but it has no parked question to put off, so nothing went in the register.`);
    } else if (question && clearPutOff({ ticket, question }, STATE).ok) {
      console.log(`${ticket}: answered, so its question is no longer put off.`);
    }
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but the not-now register was not updated: ${e.message}`);
  }

  // An answer approving the step a park was refused records it as the ticket's one-off grant, which the
  // next worker's settings allow as that exact command (worker-settings.mjs). A step no worker is ever
  // allowed gets no grant: a requeue would only park it again, so it is a session's. A grant is the latest
  // answer's: any later answer that records none takes an earlier one away.
  try {
    const t = now();
    let granted = false;
    if (t?.state === 'parked' && !isHeld(t) && !putOffAnswer && refusedStep(t.park?.question)) {
      const g = grantFor({ t, text, approve });
      if (g.grant) {
        execFileSync('node', [QUEUE, 'set', ticket, `grant=${JSON.stringify(g.grant)}`], { stdio: 'ignore' });
        granted = true;
        console.log(`${ticket}: approved once: its next worker may run \`git push --force-with-lease=${g.grant.branch}:${g.grant.lease} origin ${g.grant.branch}\`, and nothing wider.`);
      } else if (neverStep(t.park?.question)) {
        // What the answer still asks the worker to do decides it, not the park's words: an answer that
        // drops or defers the step (anything but --approve or a plain yes to it, approvesStep) leaves the
        // worker nothing it cannot run, so it is not a session's step.
        console.log(approve || approvesStep(text)
          ? `${ticket}: ${g.why}: do not requeue it for a worker. Open an interactive session and run /desk-ticket ${ticket}.`
          : `${ticket}: its park names a step no worker can run (${neverStep(t.park.question)}), but this answer does not ask for it, so it is not flagged as a session's step.`);
      } else {
        console.log(`${ticket}: no grant recorded (${g.why}).`);
      }
    }
    if (!granted && t?.grant) {
      execFileSync('node', [QUEUE, 'set', ticket, 'grant=null'], { stdio: 'ignore' });
      console.log(`${ticket}: its earlier one-off force-push grant is withdrawn: this answer approves none.`);
    }
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but its grant was not: ${e.message}`);
  }

  // The person's answer to a park asking desk to add packages, kept on it for the next pass, which adds
  // them on a yes and otherwise sends the ticket back with the answer (pass/host-actions-run.mjs). One
  // given once they are being added, or have been, changes nothing there, and says so.
  try {
    const t = now();
    let who = null;
    try { who = configValue('name') ?? null; } catch { /* outside a repo */ }
    const said = putOffAnswer || isHeld(t) ? null : installAnswer({ t, text, approve, by, who, at: stamp });
    if (said) {
      if (!installStage(t)) {
        try { execFileSync('node', [QUEUE, 'set', ticket, `park.install=${JSON.stringify(said)}`, 'park.gate.asked=false', ...installUnchanged(t)], { stdio: 'ignore' }); }
        catch (e) { if (!installStage(now())) throw e; }
      }
      console.log(`${ticket}: ${installSaidText(now())}`);
    }
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but not as its answer on the packages it asks for: ${e.message}`);
  }

  // An answer approving a step its park says no worker can run makes the ticket a session item naming
  // that step (park.session_step): a requeue would only park it again. Once the person has run it, done
  // on that item hands the ticket back to a worker with the step recorded done (queue.mjs step-done).
  // Any later answer that approves nothing takes it back to an ordinary park.
  try {
    const t = now();
    const live = t?.state === 'parked' && !isHeld(t) && !putOffAnswer;
    const step = live ? workerRefusedStep(t.park?.question) : null;
    if (step && (approve || approvesStep(text))) {
      execFileSync('node', [QUEUE, 'set', ticket, `park.session_step=${JSON.stringify({ step, at: stamp })}`], { stdio: 'ignore' });
      console.log(`${ticket}: you approved a step no worker can run (${step}), so it is a session item now, not a requeue: do it in an interactive session (/desk-ticket ${ticket}), then record done and it goes back to a worker with the step recorded done.`);
    } else if (live && t.park?.session_step) {
      execFileSync('node', [QUEUE, 'set', ticket, 'park.session_step=null'], { stdio: 'ignore' });
      console.log(`${ticket}: this answer approves no step, so it is no longer a session item for the step approved earlier (${t.park.session_step.step}).`);
    }
  } catch (e) {
    console.error(`${ticket}: answer recorded in the briefing, but whether it approved a step no worker can run was not: ${e.message}`);
  }
}
