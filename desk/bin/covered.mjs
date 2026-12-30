// A ticket triage found mostly covered by code the repo already has (batch-state.mjs mostlyCovered):
// what refuses it, and the one needs-you question it puts to the person. Shared by every route that
// admits a ticket: intake.mjs (/desk-admit, standing intake, a feature batch's join), queue.mjs admit
// (admitInto, which epic-plan.mjs's children take) and plan-batch.mjs's seeding, so none lets a mostly
// covered ticket through to a worker.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jiraHandlers, runDecision } from './adopted-move.mjs';
import { addAsk, answeredAsks, readAsks, removeAsk } from './asks.mjs';
import { COVERED_CHOICES, coveredWhy, isCoveredAsk, mostlyCovered } from './batch-state.mjs';
import { configValue, ghRepo, permission, repoStateOf } from './desk-env.mjs';
import { doneWhen } from './done-when.mjs';
import { jiraPerson } from './own-ticket.mjs';
import { parseTransitions } from './pass/review-move.mjs';
import { transitionTo } from './pass/shared.mjs';
import { decideTrackerDone } from './pass/tracker-done.mjs';

// The finding a ticket is refused on, or null: none covers half its targets, or the person answered its
// needs-you question with `build`. `state` is any state folder of the repo, a named batch's included:
// the asks are the repo's one file in its standing folder (asks.mjs), wherever the ticket is admitted.
export function coveredRefusal(r, state) {
  const over = mostlyCovered(r);
  if (!over) return null;
  return answeredAsks(repoStateOf(state)).some((a) => isCoveredAsk(r.ticket, a.text) && a.chose === 'build') ? null : over;
}

// What a delivered ticket's question adds before its options, '' for one only covered: the criteria no
// test covers, and the drop desk recommends, which waits for the person however long they take. Each
// criterion is a code span, which needs-you shows as written (park-words.mjs rewords a bare "AC5").
const GAP = '. Test gap: ';
const ADVICE = '. Desk recommends drop';
const deliveredText = (over) => (over.delivered ? [
  over.delivered.untested?.length ? `${GAP}no test covers ${over.delivered.untested.map((c) => `\`${c.replaceAll('`', '')}\``).join('; ')}` : '',
  `${ADVICE}, and only you choose it`,
].join('') : '');
const NEVER_DROPS = 'a drop closes the ticket, so only you choose it';
// The part `narrow` leaves to build.
const restOf = (over) => (over.delivered?.untested?.length ? 'the missing tests' : 'the part not covered');

// The one needs-you question for a refused ticket that is already covered or delivered, replacing any it
// asked before with another finding: build it anyway, narrow it to the uncovered part, or drop it.
// `approvedLaneC`: the refused admit carried --approved-lane-c, so its answer admits it with the flag. -> { added }
export function askCovered(at, key, over, now = Date.now(), { approvedLaneC = false } = {}) {
  const state = repoStateOf(at);
  const text = `${key} is ${coveredWhy(over)}${deliveredText(over)}. Build it anyway (then /desk-admit ${key} again admits it), narrow it to ${restOf(over)} (answer narrow, then edit the ticket: desk admits it again once it is edited), or drop it?`;
  for (const a of readAsks(state)) if (isCoveredAsk(key, a.text) && a.text !== text) removeAsk(state, a.id);
  const advice = over.delivered ? { recommended: 'drop', never_default: NEVER_DROPS } : {};
  return addAsk(state, text, now, { until: [key], settles: 'admit', choice: { options: COVERED_CHOICES, ...advice }, approvedLaneC });
}

// The park a route that seeds or admits a ticket straight into a queue gives a mostly covered one, or
// null. The park is its one needs-you question: an answer reaches the worker the requeue starts, so
// `build` builds it, and narrowing or dropping it is the person's edit or `queue.mjs drop`. The person's
// own step (labelPark) is checked first by every caller, so it never reaches here.
export function coveredPark(r, state) {
  const over = coveredRefusal(r, state);
  if (!over) return null;
  return `${coveredWhy(over)}${deliveredText(over)}. Build it anyway (answer build), narrow it to ${restOf(over)} (answer narrowed, then edit the ticket), or drop it (queue.mjs drop ${r.ticket})?`;
}

// ---- an answer to the covered question, and a drop ----------------------------------------------
// Each answer intake acted on (intake.mjs readmitCovered) is recorded in the repo's
// <state>/covered-readmit.json by its ask id: {done: {<id>: {key, chose, at, ...}}}. Answers older than
// READMIT_WINDOW_MS are left to the person.
export const READMIT_FILE = 'covered-readmit.json';
export const READMIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const readmitPath = (state) => join(repoStateOf(state), READMIT_FILE);
export const readmitDone = (state) => { try { return JSON.parse(readFileSync(readmitPath(state), 'utf8'))?.done ?? {}; } catch { return {}; } };
// The ticket a covered question asks about, or null for any other ask.
export const coveredKey = (a) => {
  const key = Array.isArray(a?.until) && a.until.length === 1 ? a.until[0] : null;
  return key && isCoveredAsk(key, a.text) ? key : null;
};
// What triage found, as its question words it: "already covered by <path>: <share>", or "already
// delivered by <ticket> #<pr>: <files>".
export const coveredFinding = (a) => {
  const text = String(a?.text ?? '');
  const key = coveredKey(a);
  const ends = [GAP, ADVICE, '. Build it anyway'].map((s) => text.indexOf(s)).filter((i) => i > 0);
  return key && ends.length ? text.slice(`${key} is `.length, Math.min(...ends)) : 'already covered';
};

// The label a drop leaves where desk may not close the ticket, so the drop outlives desk's own state.
export const DROP_LABEL = 'desk-dropped-covered';
// A Jira `updated` this long past the drop is the person's edit, not desk's own writes or clock skew.
export const EDIT_GRACE_MS = 2 * 60 * 1000;
// A Jira time in ms (NaN unread): Jira writes the offset without a colon (`+0000`), which ISO date
// parsing does not promise to read.
export const jiraTime = (s) => Date.parse(String(s ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

// The last covered answer for `key`, from the asks kept answered and the answers intake acted on: {chose,
// at (ms), finding, superseded?} or null. A drop acted on is timed from when it was acted on, after desk's own
// writes; one intake did not act on, from its answer. `superseded` is why a drop no longer holds.
export function lastCoveredAnswer(state, key) {
  const seen = [
    ...answeredAsks(repoStateOf(state)).filter((a) => coveredKey(a) === key).map((a) => ({ chose: a.chose, at: Date.parse(a.answered_at), finding: coveredFinding(a) })),
    ...Object.values(readmitDone(state)).filter((d) => d?.key === key).map((d) => ({ chose: d.chose, at: Date.parse(d.at), finding: d.finding ?? 'already covered', ...(d.superseded ? { superseded: d.superseded } : {}) })),
  ].filter((x) => Number.isFinite(x.at));
  return seen.sort((a, b) => a.at - b.at).at(-1) ?? null;
}

// Why ticket `key` is left out as dropped, or null: its last covered answer is drop, not superseded, and it
// was not edited since (`updatedOf()` its Jira `updated`, read only then; unread counts as unedited), or, with no answer
// on record (desk's state reset), it carries DROP_LABEL (`labels`).
export function droppedWhy(state, key, { labels = [], updatedOf = () => null } = {}) {
  const last = lastCoveredAnswer(state, key);
  if (last) {
    if (last.chose !== 'drop' || last.superseded) return null;
    if (jiraTime(updatedOf()) > last.at + EDIT_GRACE_MS) return null;
    return `dropped as ${last.finding} on ${new Date(last.at).toISOString().slice(0, 10)}: edit the ticket to have it triaged again`;
  }
  return [].concat(labels ?? []).includes(DROP_LABEL) ? `dropped as already covered (label ${DROP_LABEL}): remove the label to have it triaged again` : null;
}

// The tracker state a drop moves a ticket to: the workflow's won't-do state where it has one, else `done`.
const WONT_DO = ["Won't Do", 'Wont Do', "Won't Fix", 'Wont Fix'];
export const dropTransition = (list, done) => WONT_DO.map((s) => transitionTo(list, s)).find(Boolean) ?? (done ? transitionTo(list, done) : null);
export const dropComment = (key, finding) => `Dropped: triage found this ticket ${finding}, and the person answered drop on its needs-you question, so desk closed it. Edit the ticket and reopen it to have it triaged again. (${key}/desk-covered-drop)`;

const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: String(r.stdout ?? ''), err: `${r.stderr ?? ''}${r.error?.message ?? ''}`.trim() };
};
const lastOf = (s) => String(s ?? '').trim().split('\n').pop();

// Ticket `key` as Jira has it, and whether desk may change it: it is the person's, or config §3 jira-others
// is yes. `person` is as dropCovered takes it. -> {issue, may}, or {err} unread
function jiraTicket(key, { perm, run, person }) {
  const get = run('desk-jira', ['get', key, '--json']);
  let issue = null;
  try { issue = get.ok ? JSON.parse(get.out) : null; } catch { issue = null; }
  if (!issue) return { err: lastOf(get.err || get.out) || 'desk-jira get failed' };
  const assignee = issue.fields?.assignee?.accountId ?? null;
  const me = assignee ? (person === undefined ? jiraPerson().id : person) ?? null : null;
  return { issue, may: (!!me && assignee === me) || perm('jira-others') === 'yes' };
}

// Posts `body` on `key` unless a comment there already holds `mark`. -> {ok, posted, read, out}: `read`
// false where its comments could not be read
function commentOnce(run, key, mark, body) {
  const said = run('desk-jira', ['comments', key]);
  if (!said.ok) return { ok: false, read: false, out: lastOf(said.err || said.out) };
  if (said.out.includes(mark)) return { ok: true, posted: false };
  const c = run('desk-jira', ['comment', key, body]);
  return c.ok ? { ok: true, posted: true } : { ok: false, read: true, out: lastOf(c.err || c.out) };
}

// Closes ticket `key` on `pr`, its merged PR ({number, baseRefName, mergeCommit}), where it is in no queue:
// the Done step a pass makes for a queue's merged ticket (pass/tracker-done.mjs decideTrackerDone), with
// that step's own comment. A PR off the default branch, or §4 Done when at production, leaves it.
// `conf(id)` reads a config row and `ask(text)` puts what desk may not do on needs-you; the rest, and the
// result, are dropCovered's.
export function closeMerged(key, pr, { perm = permission, run = sh, conf = configValue, repo = ghRepo(), person, ask = () => {} } = {}) {
  const left = (line, retry = false) => ({ did: null, line, ...(retry ? { retry } : {}) });
  const { issue, may, err } = jiraTicket(key, { perm, run, person });
  if (err) return left(`${key} not closed on PR #${pr.number}: it could not be read (${err})`, true);
  const status = issue.fields?.status;
  if (status?.statusCategory?.key === 'done') return left(`${key} is already ${status.name}`);
  if (!may) return left(`${key} not closed on PR #${pr.number}: it is not the person's, and config §3 jira-others is not yes`);
  const main = conf('default-branch') || 'main';
  if (pr.baseRefName !== main) return left(`${key} not closed on PR #${pr.number}: it merged into ${pr.baseRefName}, not ${main}`);
  let mode = 'unread';
  try { mode = doneWhen(conf); } catch { /* unread: left as it is */ }
  if (mode !== 'merge') return left(`${key} not closed on PR #${pr.number}: config §4 Done when is ${mode}`);
  const lines = [];
  let did = null, retry = false;
  const jira = jiraHandlers(run);
  const cfg = (id) => String(conf(id) ?? '').trim();
  const steps = decideTrackerDone({
    tickets: { [key]: { key, tracker_done: 'due', result: { pr: pr.number }, pr_status: { pr: pr.number, merge_commit: pr.mergeCommit?.oid ?? null } } },
    tracker: new Set([key]), repo, mode, now: new Date().toISOString(), done: cfg('done-state'),
    comment: perm('jira-comment'), commentRow: 'jira-comment', close: perm('jira-close-own-merged'), closeRow: 'jira-close-own-merged',
  });
  runDecision(steps, {
    ...jira,
    transition: (a) => { const r = jira.transition(a); if (r.ok) did = 'closed'; return r; },
    'open-prs': () => ({ ok: true, prs: [] }),
    'post-once': (a) => commentOnce(run, a.key, a.mark, a.body),
    'close-issues': () => { const r = run('node', [join(dirname(fileURLToPath(import.meta.url)), 'linked-issues.mjs'), key, '--repo', repo]); lines.push(...r.out.split('\n').filter((l) => l.trim())); },
    set: () => {},
    report: (a) => { lines.push(a.line); if (a.list === 'failed') retry = true; },
    out: (a) => { lines.push(a.line); },
    ask: (a) => { ask(a.text); lines.push(`${a.text}; on needs-you`); },
  });
  return { did, line: lines.join('; '), ...(retry ? { retry } : {}) };
}

// Acts on a drop of `key` in Jira, under config §3: where jira-close and jira-comment are yes (and
// jira-others, for a ticket not the person's), a comment quoting `finding` and a move to the won't-do or
// done state; else, where jira-edit is yes (and jira-others, as above), DROP_LABEL. `person` is the
// person's Jira account id (default: own-ticket.mjs jiraPerson; unresolved, no ticket is theirs).
// `run(cmd, args)` -> {ok, out, err}. -> {did: 'closed' | 'labelled' | null, line, retry} (`retry`: a
// Jira call failed, so a later tick tries again)
export function dropCovered(key, finding, { perm = permission, run = sh, done = configValue('done-state'), person } = {}) {
  const failed = (line) => ({ did: null, line: `${line}; desk's state keeps the drop`, retry: true });
  const { may, err } = jiraTicket(key, { perm, run, person });
  if (err) return failed(`${key} not changed in Jira: it could not be read (${err})`);
  if (may && perm('jira-close') === 'yes' && perm('jira-comment') === 'yes') {
    const ts = run('desk-jira', ['transitions', key]);
    if (!ts.ok) return failed(`${key} not closed: its transitions could not be read (${lastOf(ts.err || ts.out)})`);
    const to = dropTransition(parseTransitions(ts.out), done);
    if (to) {
      const c = commentOnce(run, key, `(${key}/desk-covered-drop)`, dropComment(key, finding));
      if (!c.ok) return failed(`${key} not closed: ${c.read === false ? 'its comments could not be read' : 'the comment failed'} (${c.out})`);
      const m = run('desk-jira', ['transition', key, to.id]);
      if (m.ok) return { did: 'closed', line: `${key} moved to ${to.to}, with a comment quoting the finding` };
      return failed(`${key} not moved to ${to.to} (${lastOf(m.err || m.out)})`);
    }
  }
  if (may && perm('jira-edit') === 'yes') {
    const l = run('desk-jira', ['labels', key, 'add', DROP_LABEL]);
    if (l.ok) return { did: 'labelled', line: `${key} labelled ${DROP_LABEL}, so the drop outlives desk's state` };
    return failed(`${key} not labelled ${DROP_LABEL} (${lastOf(l.err || l.out)})`);
  }
  return { did: null, line: `${key} not changed in Jira: config §3 lets desk neither close nor label it; desk's state keeps the drop` };
}
