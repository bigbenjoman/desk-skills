// A lane C ticket the person approved for the batch (intake.mjs admit --approved-lane-c): what counts as
// their approval, and what its worker is told and may spend. Its queue row carries `approved_lane_c`
// ({ by, at, line }) and runs as lane B, as a lane C ticket handed back does (queue.mjs handback), so its
// parks are questions a requeue answers, not work only a session takes.
import { ticketDecisions } from './decisions-change.mjs';

// The spend cap of one session of an approved lane C worker, in place of config §3b's per-worker budget.
export const APPROVED_LANE_C_USD = 40;
// The Decisions line that records the approval, as a refusal and desk-admit give it.
export const APPROVAL_FORM = '* <yyyy-mm-dd> <who>: Approved to run in the batch as lane C.';

// `<date> <who>: approved …` or `<date> <Who> approved …`: the approval opens what the person said, so a
// line that only mentions one ("an approved worker may …") is not read as it.
const SAID = /^\d{4}-\d{2}-\d{2}[\s,]+(?:[^:]*[^:\s]\s*:|[A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,2})\s*(approve[sd]?\b.*)$/;
const NOBODY = /^\d{4}-\d{2}-\d{2}[\s,]+(?:not|nobody|no one|none|never)\b/i;
// What it approves: nothing named, or running the ticket. One naming anything else ("approved the copy") is
// another decision's, and one that sets a condition is not an approval yet.
const BARE = /^approve[sd]?\W*$/i;
const RUNS_IT = /\blane C\b|\bbatch\b|\bworker\b|\bdebug\w*|\binvestigat\w*|\bto run\b/i;
const CONDITION = /\b(?:not|never|no|unless|until|except|without|once|if|when|after|pending)\b|n't\b/i;

// Whether Decisions entry `line` (its date first, no bullet) is the person's approval to run the ticket.
export function approvesLaneC(line) {
  const one = String(line ?? '').trim();
  // Case is matched on the who, so a lower-case word before "approved" is never a name.
  const said = NOBODY.test(one) ? null : SAID.exec(one.replace(/\bApprove/g, 'approve'))?.[1];
  if (!said) return false;
  const first = said.split(/[.;!?](?:\s|$)/)[0]; // cut-ok: to the end of the first sentence
  return !CONDITION.test(first) && (BARE.test(first) || RUNS_IT.test(first));
}

// The latest dated approval in ticket `text`'s Decisions section, or null.
export const laneCApproval = (text) => ticketDecisions(text).filter((d) => approvesLaneC(d.line))
  .sort((a, b) => a.date.localeCompare(b.date)).pop()?.line ?? null;

// Ticket `t`'s per-worker budget (desk-env.mjs workerBudget's shape): an approved lane C one's own, else
// `budget`, the configured one.
export const budgetOf = (t, budget) => (t?.approved_lane_c ? { usd: APPROVED_LANE_C_USD } : budget);
// The same as spawn-worker.sh reads it, for a start's environment: nothing for any other ticket.
export const budgetEnvOf = (t) => (t?.approved_lane_c ? { AUTOPILOT_BUDGET_USD: String(APPROVED_LANE_C_USD) } : {});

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
      + 'Leave the words "lane C" out of it, or the answer cannot bring the ticket back to a worker. The one exception is a step no setting unlocks, which the worker contract has you park as `lane C: `.',
    '',
    `This session may spend up to $${APPROVED_LANE_C_USD}.`,
    '',
  ].join('\n');
}
