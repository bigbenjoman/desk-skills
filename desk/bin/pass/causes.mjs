// Why a line of the pass's report waits, from a closed list, and so which list it goes on. A person
// cause goes under WAITING ON YOU, saying why it is the person's. A nobody cause goes under "waiting,
// nothing for you to do": it moves on a time, a slot, a higher ticket, the test lock, a usage reset, the
// next pass's own retry or a pending handoff. The list follows from the cause by rule, never from the
// line's wording or the caller's choice, so a wait that moves by itself cannot reach the person by
// mistake. A cause outside the list goes to the person, the safe side, and is logged as a desk finding.
import { findingEntry } from '../findings-log.mjs';

// cause -> { whose, why }: `why` ends the person's line, so it says why that line is theirs.
export const CAUSES = Object.freeze({
  step: { whose: 'person', why: 'a step only you can take' },
  answer: { whose: 'person', why: 'an answer only you can give' },
  grant: { whose: 'person', why: 'a config §3 row that is not yes' },
  timer: { whose: 'nobody', why: 'a time to pass' },
  slot: { whose: 'nobody', why: 'a free slot' },
  priority: { whose: 'nobody', why: 'a higher ticket' },
  'test-lock': { whose: 'nobody', why: 'the test lock' },
  'usage-reset': { whose: 'nobody', why: 'a usage limit to reset' },
  rerun: { whose: 'nobody', why: 'the next pass trying again' },
  handoff: { whose: 'nobody', why: 'a pending handoff' },
  'others-step': { whose: 'nobody', why: 'a step someone else takes' },
});
// The report list a line of cause `cause` goes on: 'waits' for a nobody cause, else 'waiting'.
export const listOf = (cause) => (CAUSES[cause]?.whose === 'nobody' ? 'waits' : 'waiting');
const knownCause = (cause) => Object.hasOwn(CAUSES, String(cause));

// What a WAITING ON YOU line adds to say why it is the person's.
export const yoursText = (cause) => (knownCause(cause) ? `(yours: ${CAUSES[cause].why})`
  : `(yours: its cause ${JSON.stringify(cause ?? null)} is not on desk's list, so it is shown to you)`);

// Line `text` as it is said with `cause`: one given as { cause, who } ends naming whose step it is, and one
// given as { cause, adds } ends with that.
export const saidLine = (cause, text) => (cause?.who ? `${text} (${cause.who}'s step, not yours)` : cause?.adds ? `${text}${/[.?!]$/.test(text) ? '' : '.'} ${cause.adds}` : text);

// Gives the pass's report lists `say(cause, line)`, the one way a line reaches `waiting` or `waits`:
// it goes on the list its cause names (listOf), and is kept in `causes` as { list, cause, line }. A cause
// outside the list is kept in `unknownCauses` too, for unknownFindings. A cause given as { cause, who }
// (step-owner.mjs prCause) is another person's step, and its line ends naming them. -> the report.
export function causedReport(report) {
  report.causes = [];
  report.unknownCauses = [];
  report.say = (said, text) => {
    const cause = said && typeof said === 'object' ? said.cause : said;
    const line = saidLine(said, text);
    const list = listOf(cause);
    report[list].push(line);
    report.causes.push({ list, cause: cause ?? null, line });
    if (!knownCause(cause)) report.unknownCauses.push({ cause: cause ?? null, line });
  };
  return report;
}

// The cause of waiting action `a`: one marked `whose` (shared.mjs stepOn) is a step on its ticket, so its
// owner is looked up as it is said (`whoseKey(key, cause)`, step-owner.mjs whoseSteps); any other keeps its own.
export const saidCause = (a, whoseKey) => (a.whose && whoseKey ? whoseKey(a.key, a.cause) : a.cause);

// The handler for a phase's report action (pass.mjs PHASE_HANDLERS): a line for either waiting list goes
// where its cause says (saidCause), whatever list the action named, and one naming no cause is the person's
// and a desk finding; any other list takes the line as named. -> (action) => void
export const reportAction = (report, whoseKey = null) => (a) => (a.list === 'waiting' || a.list === 'waits' ? report.say(saidCause(a, whoseKey), a.line) : report[a.list].push(a.line));

// The cause of each line on `list` (report.causes), by line; the last said wins.
export const causeByLine = (report, list = 'waiting') => new Map((report?.causes ?? []).filter((c) => c.list === list).map((c) => [c.line, c.cause]));

// A desk finding for each cause outside the list a line was said with (desk-findings.mjs findingEntry),
// one per cause: its content is the cause alone, never a line or its ticket, so the log keeps one however
// many passes, and lines, say it again.
export function unknownFindings(report, at = new Date().toISOString()) {
  const causes = new Set((report?.unknownCauses ?? []).map((u) => u.cause));
  return [...causes].map((cause) => findingEntry({
    source: 'pass', at,
    finding: {
      what: `a pass report line was said with the cause ${JSON.stringify(cause)}, which is not on desk's closed list, so it was listed under WAITING ON YOU`,
      evidence: ['desk/bin/pass/causes.mjs CAUSES'],
      fix: `name one of ${Object.keys(CAUSES).join(', ')} where the line is said, or add the cause to CAUSES with whose it is`,
    },
  }));
}
