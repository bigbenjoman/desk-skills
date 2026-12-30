// A lane C ticket the person approved for the batch (intake.mjs admit --approved-lane-c): what counts as
// their approval, and what its worker is told and may spend. Its queue row carries `approved_lane_c`
// ({ by, at, line }) and runs as lane B, as a lane C ticket handed back does (queue.mjs handback), so its
// parks are questions a requeue answers, not work only a session takes.
import { ticketDecisions } from './decisions-change.mjs';

// The spend cap of one session of an approved lane C worker, in place of config §3b's per-worker budget.
export const APPROVED_LANE_C_USD = 40;
// The Decisions line that records the approval, as a refusal and desk-admit give it.
export const APPROVAL_FORM = '* <yyyy-mm-dd> <who>: Approved to run in the batch as lane C.';

// `<date> <who>: approved …` or `<date> <Who> approved …`, the who one to three words: the approval opens
// what the person said, so a line that only mentions one ("an approved worker may …") is not read as it.
const WORD = "[\\p{L}\\d_.'’-]*";
const SAID = new RegExp(`^\\d{4}-\\d{2}-\\d{2},?\\s+(?:@?[\\p{L}\\d]${WORD}(?:\\s+[\\p{L}\\d]${WORD}){0,2}(?:\\s+\\([^)]*\\))?\\s*:|\\p{Lu}${WORD}(?:\\s+\\p{Lu}${WORD}){0,2})\\s*[Aa]pproved\\b(.*)$`, 'u');
const NOBODY = /^\d{4}-\d{2}-\d{2},?\s+(?:not|nobody|no one|none|never|desk|triage|question|pending|todo|tbd)\b/i;
// What it approves: nothing named, or running this ticket, in words from this list alone. Anything else it
// names ("approved the copy", "approved for the batch export") is another decision's.
const IT = '(?:\\s+(?:it|this|(?:this|the)\\s+(?:one|ticket|bug)))?';
const RUNS_IT = new RegExp(`^(?:[,\\s]+(?:and\\s+)?(?:${[
  `to\\s+(?:be\\s+)?(?:run|worked|work|debugged|debug|investigated|investigate)(?:\\s+on)?${IT}`,
  `(?:for\\s+)?(?:running|working|debugging|investigating)(?:\\s+on)?${IT}`,
  `let\\s+(?:a|the)\\s+worker\\s+(?:run|work|debug|investigate)(?:\\s+on)?${IT}`,
  '(?:for|by|with|in|on)\\s+(?:a\\s+|the\\s+|this\\s+)?(?:debugging\\s+)?(?:worker|batch)',
  'as\\s+(?:a\\s+)?lane\\s+C(?:\\s+(?:ticket|bug))?',
].join('|')})(?![\\w-]))*\\s*$`, 'i');
// A question or a condition anywhere in the line is not an approval yet.
const CONDITION = /\?|\b(?:not|never|no|nor|unless|until|till|except|without|once|if|when|after|before|pending|provided|providing|subject|only|assuming|but|(?:as|so) long as|wait|hold)\b|n['’]t\b/i;
// An entry that takes an approval back.
const WITHDRAWN = /\b(?:not|never|no longer)\s+(?:be\s+)?approved\b|\b(?:withdr[ae]wn?|withdrew|revoked?|cancell?ed|cancel|rescind(?:ed)?)\b.*\b(?:approv\w*|lane C|batch|worker)\b|\bapproval\b.*\b(?:withdrawn|revoked|cancell?ed|rescinded)\b|\b(?:do not|don['’]t)\s+(?:run|work)\b/i;

// Whether Decisions entry `line` (its date first, no bullet) is the person's approval to run the ticket.
export function approvesLaneC(line) {
  const one = String(line ?? '').trim();
  const said = NOBODY.test(one) ? null : SAID.exec(one)?.[1];
  if (said == null || CONDITION.test(said)) return false;
  return RUNS_IT.test(said.split(/[.;!](?:\s|$)/)[0]); // cut-ok: to the end of the first sentence
}

// The latest dated approval in ticket `text`'s Decisions section, or null with none, or with one a later
// entry takes back. Entries of one date are read in the order they are written.
export const laneCApproval = (text) => ticketDecisions(text).sort((a, b) => a.date.localeCompare(b.date))
  .reduce((kept, { line }) => (approvesLaneC(line) ? line : WITHDRAWN.test(line) ? null : kept), null);

// Triage record `r` as a ticket holding `approval` (its row's `approved_lane_c`) is planned and placed:
// lane B, carrying the approval. Any other lane, or no approval, is left as it is.
export const withApproval = (r, approval) => (approval && r.lane === 'C' ? { ...r, lane: 'B', approved_lane_c: approval } : r);

// Ticket `t`'s per-worker budget (desk-env.mjs workerBudget's shape): an approved lane C one's own, else
// `budget`, the configured one.
export const budgetOf = (t, budget) => (t?.approved_lane_c ? { usd: APPROVED_LANE_C_USD } : budget);
// The same as spawn-worker.sh and codex-worker.mjs read it, for a start's environment: nothing for any other ticket.
export const budgetEnvOf = (t) => (t?.approved_lane_c ? { AUTOPILOT_BUDGET_USD: String(APPROVED_LANE_C_USD) } : {});

// The flags that admit ticket `t` in another repo on the same approval, which refuses its lane without
// them: '' for any other ticket.
export const admitFlagsOf = (t) => (t?.approved_lane_c ? ` --by ${t.approved_lane_c.by ?? '<who>'} --approved-lane-c` : '');

// The briefing section that makes an approved lane C ticket's worker a debugging one, or '' for any other,
// for one with only its tail left, and for a fix try, whose task is the fix it names.
export function approvedLaneCBrief(t) {
  const a = t?.approved_lane_c;
  if (!a || t.cleared?.tail || (t.fix && !t.fix.finished)) return '';
  return [
    '## This is an approved lane C ticket: find the cause before you fix it',
    '',
    `The person approved working it in this batch: "${a.line}". That is the agreement lane C waits for, so do not stop after Stage 2 for a plan, and never park because the ticket is lane C. Work it in this order:`,
    '',
    '1. Reproduce the bug (Stage 2). Change nothing to fix it until you have seen it fail. Where it is intermittent, run it repeatedly, under the load or order the ticket names, and record how often it fails.',
    '2. Find the cause. Test one explanation at a time against the failing case, until you have evidence that shows the cause rather than suggests it.',
    '3. Only then fix it (Stage 3), at the cause, and show that the reproduction which failed now passes. Put the cause and its evidence in the PR.',
    '',
    'Park only on a real question for the person: a choice between fixes, or evidence you cannot get. Ask that one question, with what you found so far and your recommendation. '
      + 'Leave the words "lane C" out of it, or the answer cannot bring the ticket back to a worker. The one exception is a step no setting unlocks, which the worker contract has you park as `lane C: `. '
      + 'If you run on Codex, with no park of your own, make the last line of your final message `AUTOPILOT_PARK: <the question>`, on one line.',
    '',
    `This session may spend up to $${APPROVED_LANE_C_USD}.`,
    '',
  ].join('\n');
}
