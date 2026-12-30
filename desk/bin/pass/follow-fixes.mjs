// The "follow fixes" step of a pass, as a decision: each merged ticket's follow steps a checker, or a
// desk session, found failing (follow-steps.mjs) go to a ticket for a worker instead of the person. A step waits on an open
// ticket that already names its failing check where there is one; the rest of the ticket's failed steps
// get one Bug between them. Either way the step's record moves from follow_checks to follow_fixes, so it
// waits as any step waiting on a ticket does (follow-waits.mjs waitCond) and is checked again once that
// ticket is done. A step that fails again after that is the person's, and so is one no ticket could be
// filed for, which is tried again every FIX_RETRY_MS.
//
// A generator run by runSteps (run-phase.mjs). The snapshot:
//   tickets   the queue's tickets, by key
//   out       a Map of the keys whose code is out, to when it went out, in ms
//   files     whether desk may file: §4 Tracker is Jira and §3 jira-create is yes
//   now       the time, in ms
//   dry       whether this is a dry run, which looks for nothing, files nothing and records nothing
// The actions, each a yield:
//   find {key, step}        -> { key } the open ticket naming the step's failing check, { key: null } or { why }
//   file {key, steps}       -> { key } the Bug filed for these steps, or { why }
//   set {key, fields, when} records them, where the ticket's steps are still as read
//   out {line}              a line of the report
import { checkOf, forPr, noVerdict, FOLLOW_BROKEN_RETRY_MS } from '../follow-steps.mjs';
import { fixOf, waitCond } from '../follow-waits.mjs';
import { followOnPending, postMergeOwed, sameStep } from '../harvest.mjs';
import { clipText } from '../cut-text.mjs';
import { isEpic } from '../desk-q-eta.mjs';
import { one } from '../needs-you-shared.mjs';
import { docText } from '../shadow-review.mjs';
import { followState } from './pr-status.mjs';

export const FIX_RETRY_MS = FOLLOW_BROKEN_RETRY_MS;

// The steps of `t` a checker failed that no ticket fixes yet, each with its record: one refused a ticket
// is owed another try FIX_RETRY_MS after the last.
export const unfixedSteps = (t, now) => t.follow_on.flatMap((s) => {
  const c = checkOf(t, s), fix = fixOf(t, s);
  if (c?.result !== 'fail' || noVerdict(c) || fix?.key || (fix && now - Date.parse(fix.at) < FIX_RETRY_MS)) return [];
  return [{ ...s, result: c.result, ...(c.read ? { read: c.read } : {}), found: c.found, evidence: c.evidence, checked_at: c.at }];
});

export function* decideFollowFixes(s) {
  if (!s.files) return;
  const at = new Date(s.now).toISOString();
  for (const t of Object.values(s.tickets)) {
    if (!followOnPending(t) || postMergeOwed(t) || !s.out.has(t.key)) continue;
    const failed = unfixedSteps(t, s.now);
    if (!failed.length) continue;
    if (s.dry) { yield { type: 'out', line: `${t.key} follow steps (dry run): would look for a ticket fixing ${failed.length} failed step(s), and file a Bug where there is none` }; continue; }
    const pr = t.result?.pr ?? null;
    const rows = [], unfiled = [];
    const row = (x, more) => ({ step: x.step, ...(x.after ? { after: x.after } : {}), pr, at, ...more });
    const taken = (x, key) => row(x, { key, first: { found: x.found, evidence: x.evidence, at: x.checked_at } });
    for (const x of failed) {
      const got = yield { type: 'find', key: t.key, step: x };
      if (got?.key) {
        rows.push(taken(x, got.key));
        yield { type: 'out', line: `${t.key} follow steps: a failed step waits on ${got.key}, an open ticket that already names its check` };
      } else if (got?.key === null) unfiled.push(x);
      // Unread, it may have a ticket already, so none is filed.
      else rows.push(row(x, { refused: `whether an open ticket already names it could not be read (${got?.why ?? 'the search did not run'})` }));
    }
    if (unfiled.length) {
      const made = yield { type: 'file', key: t.key, steps: unfiled };
      rows.push(...unfiled.map((x) => (made?.key ? taken(x, made.key) : row(x, { refused: made?.why ?? 'the create did not run' }))));
      if (made?.key) yield { type: 'out', line: `${t.key} follow steps: ${made.key} filed for ${unfiled.length} failed step(s), each checked again once it is done` };
    }
    const refused = [...new Set(rows.map((r) => r.refused).filter(Boolean))];
    if (refused.length) yield { type: 'out', line: `${t.key} follow steps: no ticket was filed for ${rows.filter((r) => r.refused).length} failed step(s), listed in needs-you: ${refused.join('; ')}` };
    yield { type: 'set', key: t.key, fields: fixFields(t, rows, at), when: (x) => followState(x) === followState(t) };
  }
}

// What `rows` write on ticket `t`: its follow_fixes, and for each step a ticket now fixes, its record out
// of follow_checks and its wait on that ticket, read as open just now, into follow_waits.
function fixFields(t, rows, at) {
  const others = (list, by) => (list ?? []).filter((x) => !by.some((r) => sameStep(r, x)));
  const fixed = rows.filter((r) => r.key);
  const follow_fixes = [...others(t.follow_fixes, rows), ...rows];
  if (!fixed.length) return [`follow_fixes=${JSON.stringify(follow_fixes)}`];
  const waits = fixed.map((r) => ({ step: r.step, ...(r.after ? { after: r.after } : {}), pr: r.pr, cond: waitCond({ ...t, follow_fixes }, t.follow_on.find((s) => sameStep(s, r))), result: 'waiting', at }));
  return [`follow_fixes=${JSON.stringify(follow_fixes)}`, `follow_checks=${JSON.stringify(others(t.follow_checks, fixed))}`,
    `follow_waits=${JSON.stringify([...others(t.follow_waits, fixed), ...waits])}`];
}

// ---- the open ticket a failing check already has -------------------------------------------------
const TEST_FILE = /[\w.-]+\.(?:spec|test|cy)\.[a-z]+\b|\btest_[\w-]+\.[a-z]+\b|[\w-]+_test\.[a-z]+\b/gi;
// File names many tests share, which tell no check from another.
const SHARED = /^(?:index|main|page|route|layout)\./i;
const filesIn = (text) => [...new Set(String(text ?? '').match(TEST_FILE) ?? [])].filter((f) => !SHARED.test(f));
// The test files that name step `x`'s failing check: of those its text names, the ones the checker named too
// where it named any, else all of them; where its text names none, those the checker named.
export const checkFiles = (x) => {
  const own = filesIn(x.step), found = filesIn(x.found), both = own.filter((f) => found.includes(f));
  return [both, own, found].find((l) => l.length) ?? [];
};
const plain = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The JQL for the open tickets in `project` that may name step `x`'s failing check, newest first.
export function namingJql(project, x) {
  const files = checkFiles(x);
  const phrases = files.length ? files : [plain(x.step).split(' ').slice(0, 10).join(' ')];
  return `project = ${project} AND statusCategory != Done AND ${phrases.map((p) => `text ~ "\\"${p}\\""`).join(' AND ')} ORDER BY created DESC`;
}

// The first of Jira's `issues` that names step `x`'s failing check: every test file that names it, or,
// where none does, the step's own words, on a Bug or beside the merged PR `pr`. On any other ticket such
// words ("the CI run on main is green") can be a check of its own rather than a report of this one failing.
// Never ticket `own`, which left the step, nor an epic, which stays open past its fix.   -> its key, or null
export function namingTicket(issues, x, { own, pr }) {
  const files = checkFiles(x);
  const names = (text, type) => (files.length
    ? files.every((f) => new RegExp(`(?<![\\w.-])${f.replace(/[.]/g, '\\.')}(?![\\w-])`, 'i').test(text))
    : ` ${plain(text)} `.includes(` ${plain(x.step)} `) && (/bug/i.test(type) || new RegExp(`(?:/pull/|#)${Number(pr)}\\b`).test(text)));
  return issues.find((i) => {
    const type = i?.fields?.issuetype?.name ?? '';
    return i?.key && i.key !== own && !isEpic(i.fields?.issuetype) && names(`${i.fields?.summary ?? ''}\n${docText(i.fields?.description)}`, type);
  })?.key ?? null;
}

// ---- the Bug ---------------------------------------------------------------------------------------
// Quoted in a code block: a step's or a checker's own words are not the ticket's, so its lint skips them.
const block = (text) => ['```', one(text).replace(/`{3,}/g, "'''"), '```'];

// The one Bug for ticket `t`'s failed steps `steps` (unfixedSteps'), in desk-jira's ticket template. What a
// checker read in a report whose figures stay on this computer, or in a live read, stays off it (follow-steps.mjs forPr).
export function followBug(t, steps, { repo, base, today }) {
  const pr = t.result?.pr;
  const url = t.pr_status?.url ?? `https://github.com/${repo}/pull/${pr}`;
  const n = steps.length, many = n > 1;
  const checks = steps.map(forPr);
  const summary = `${many ? `${n} checks` : 'Check'} after PR #${pr} merged ${many ? 'fail' : 'fails'}: ${clipText(one(steps[0].step), 120)}`;
  const body = [
    '## Problem',
    `PR #${pr} (${t.key}) left ${many ? `${n} checks` : 'a check'} to make after it merged. desk made ${many ? 'them' : 'it'} and found ${many ? 'each one' : 'it'} failing.`,
    '',
    '## Where seen',
    `${repo} · merged PR ${url} · seen ${today}`,
    '',
    '## Steps to reproduce',
    ...checks.flatMap((c, i) => [
      `${i + 1}. Make check ${i + 1}, as ${t.key} left it:`, '', ...block(c.step), '',
      'What desk found:', '', ...block(c.found), '',
      `Its evidence: ${/^https?:\/\/\S+$/.test(one(c.evidence)) ? one(c.evidence) : `\`${one(c.evidence).replace(/`/g, "'")}\``}`, '',
    ]),
    `**Expected:** ${many ? 'each check holds' : 'the check holds'}.`,
    `**Actual:** ${many ? 'each fails' : 'it fails'} as found above.`,
    '',
    '## Diagnosis',
    'Not diagnosed.',
    'Suggested fix: read the evidence, find whether the merged code or the check itself is wrong, and fix that one.',
    '',
    '## Acceptance criteria',
    ...checks.map((_, i) => `${i + 1}. AC${i + 1}: Given a branch from ${base} with the fix, when what check ${i + 1} reads is run on it, then check ${i + 1} holds.`),
    '',
    '## Verification',
    '* Unit: a test that fails before the fix, where the merged code is what was wrong.',
    `* Manual: none. Once this ticket is Done, desk makes ${many ? 'each check' : 'the check'} again.`,
    '',
    '## Design',
    'No UI.',
    '',
    '## Out of scope',
    `* Reverting PR #${pr}.`,
    '',
    '## Decisions',
    `* ${today} desk: a check that failed after its merge goes to a worker as a Bug, and to the person only once it fails again after that.`,
    '',
    '## Build on',
    `* The merged PR: ${url}`,
    '',
  ].join('\n');
  return { summary, body };
}
