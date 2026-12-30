#!/usr/bin/env node
// What to admit into a free batch slot: first the unstarted Bugs and self-contained Tasks in §4 Jira
// project already assigned to the person §1 names (§1 Jira account id, else the signed-in Jira user),
// then its unassigned ones, each ranked by §4 Priority, then Bugs
// before Tasks, then newest, and checked against the default branch before it is offered. The command
// only lists and writes nothing in Jira or GitHub: /desk-admit admits, and so does the pass under the
// row named below.
//
//   node candidates.mjs [--json]   the list (exit 0); 1 when the Jira search failed, 3 with no Jira
//                                  tracker or project in the config, 2 on bad usage
//
// A Task is self-contained with no open "is blocked by" link and, unless it is the person's own, no
// parent epic whose feature batch is live: the person's own child of such an epic is offered to join
// that batch, where intake.mjs admit places it, as a feature batch never takes in a child added or
// assigned after its plan. A ticket already in a live batch, or whose summary or labels read as a decision or as access,
// key or infrastructure work outside the repo, is left out, unless its description names a file in the
// repo or its Repository field names this repo. So is one another repo's batch holds, and one whose
// Repository field names only other repos, or none configured here. One the person dropped as already
// covered and has not edited since (covered.mjs droppedWhy) is left out too, and one whose question the
// person put off with not-now, until that ends (putOffAsks). Jira is searched a priority tier at a time, and
// each ticket found is read from Jira and GitHub in priority order until CHECK_MAX are and one of them
// can start; while none can, the look goes on to later tickets and tiers, up to READ_MAX read. One with
// an open blocker, one whose admit refused it in the last day, and one an earlier look found triage's
// lint refuses and not edited since (UNREADY_FILE) cannot start and is not read. With the open or merged
// PRs unread every ticket is flagged, so that look stops at CHECK_MAX. Of each one read:
//   - a PR merged into §0 Default branch whose title or head branch names its key, or a commit on
//     origin/<default> whose subject is its own (subjectOwns), not one that only cites it: "already
//     on main (PR #n)", and not offered;
//   - an open PR, draft or not, whose title or head branch names its key: by anyone but §1 GitHub
//     handle, left out as "open PR #n by <author>"; by the person, offered flagged "open PR #n", for
//     the batch to adopt; with the open PRs unread, flagged as not checked for one;
//   - no Acceptance criteria, no design, an open decision or a criterion no worker can do, as triage's
//     lint reads them: said, so it is not sent expecting a clean admit;
//   - a file its description names that a PR merged in the last OVERLAP_DAYS days changed: that PR is
//     named as possible overlap.
// The person's own come first, in priority order; then clean unassigned candidates, then flagged ones,
// each in priority order. A ticket assigned to anyone else is never searched for.
//
// While the standing batch has a slot free and nothing ready to take it, the pass names the person's
// own as ready to admit (slotLines), and with config §3b "Propose candidates for a free slot" on, the
// unassigned ones too, read at most every CANDIDATES_EVERY_MS and kept in <state>/candidates.json
// between reads. With §3b "Admit candidates for a free slot" on as well, the pass admits the first
// candidate that passes admitRefusal's checks, one a run (admitRun); one refused only for a missing
// design link first borrows one from a recent ticket in the same area (siblingDesign), else asks the
// designer for it on needs-you in that run. With it off, one of the person's
// own listed there for OWN_WAIT_MS puts one needs-you item naming them (ownWaitLines). Both kinds of item
// are taken off again once their reason has gone (settleSlotAsks).
import {
  addAsk,
  answeredAsks,
  readAsks,
  removeAsk,
  rewordAsk,
} from './asks.mjs';
import {
  keyFamily,
  keyPattern,
} from './batch-state.mjs';
import {
  copiesElsewhere,
  copyWhere,
  listBatches,
  liveBatch,
  repoTickets,
} from './batches.mjs';
import { ticketIssue } from './closing-keywords.mjs';
import {
  droppedWhy,
  jiraTime,
} from './covered.mjs';
import {
  FIGMA_URL,
  claudeDesignLinks,
  designSection,
  sections,
} from './desk-design.mjs';
import * as E from './desk-env.mjs';
import {
  MERGED_WINDOW,
  asText,
  blockersFact,
  repositoryOf,
} from './desk-q-eta.mjs';
import { loginIn } from './gate.mjs';
import { jiraSearch } from './jira-search.mjs';
import {
  entryKey,
  expired,
  readRegister,
} from './not-now.mjs';
import {
  PASS_LIMIT_ENV,
  softDeadline,
} from './pass/soft-deadline.mjs';
import {
  mergedNaming,
  prNames,
} from './recoveries.mjs';
import {
  ownerOf,
  peopleRows,
  routedAnswered,
} from './route-step.mjs';
import { borrowDesign } from './ticket-fill.mjs';
import { lintTicket } from './ticket-lint.mjs';
import { spawnSync } from 'node:child_process';
import {
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';

// Jira's largest page for a search returning fields.
export const SEARCH_MAX = 100;
// Candidates read from Jira and GitHub a listing once one of them can start, in priority order: each
// costs a Jira get and two GitHub reads.
export const CHECK_MAX = 15;
// Tickets read a listing at most, while none read can start.
export const READ_MAX = 60;
// Further pages searched a listing, past a tier's first, while none read can start.
const PAGES_MAX = 5;
// What earlier listings read in tickets' own text that keeps them from starting: { KEY: { updated, flags |
// outside } }, each holding until the ticket's Jira `updated` moves. The newest UNREADY_MAX are kept.
export const UNREADY_FILE = 'candidates-unready.json';
const UNREADY_MAX = 1000;
export const OVERLAP_DAYS = 7;
// Open PRs read a listing, to leave out the tickets someone else's names.
const OPEN_MAX = 200;
// Merged PRs read a listing: the newest MERGED_WINDOW for the PRs naming each candidate, and the newest
// RECENT_MAX, with their files, for those merged in the last OVERLAP_DAYS.
const RECENT_MAX = 100;
export const CANDIDATES_EVERY_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const GH_TIMEOUT_MS = 30 * 1000;
// Jira's own priority names, highest first, for a §4 Priority row that lists no order.
const STANDARD = ['highest', 'high', 'medium', 'low', 'lowest'];

// §4 Priority as { field, names, order }: the custom field it names (else Jira's `priority`), the values
// it lists as written, highest first (empty where it lists none), and those in lower case (else Jira's
// own names).
// A value written with its Jira option id (`P2=10091`) is named without it.
export function priorityOf(items) {
  const list = [].concat(items ?? []).map((v) => String(v ?? '').trim()).filter((v) => v && !E.isNone(v) && !/^todo\b/i.test(v));
  const field = list.map((v) => /customfield_\d+/.exec(v)?.[0]).find(Boolean) ?? 'priority';
  const names = list.filter((v) => !/customfield_\d+/.test(v)).map((v) => v.replace(/\s*=\s*\d+$/, '')).filter(Boolean);
  return { field, names, order: names.length ? names.map((v) => v.toLowerCase()) : STANDARD };
}
// The highest of `names`, from index `from` on, that is not in `reserved` (lower case), or null: the
// priority a ticket desk files sits at.
export const highestFilable = (names, reserved, from = 0) => names.slice(from).find((n) => !reserved.includes(n.toLowerCase())) ?? null;
const valueOf = (v) => String((v && typeof v === 'object' ? v.value ?? v.name : v) ?? '').trim();
// Where an issue's priority sits in `order`: an unset or unknown value ranks after every listed one.
export function rankOf(issue, { field, order }) {
  const i = order.indexOf(valueOf(issue?.fields?.[field]).toLowerCase());
  return i < 0 ? order.length : i;
}
const NATURAL = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
// Among values §4 Priority does not list, by the value itself (P3 before P4), an unset one last.
function unlistedOrder(a, b, pr) {
  if (rankOf(a, pr) !== pr.order.length) return 0;
  const va = valueOf(a?.fields?.[pr.field]);
  const vb = valueOf(b?.fields?.[pr.field]);
  return va === vb ? 0 : !va ? 1 : !vb ? -1 : NATURAL.compare(va, vb);
}
// Within a priority, Bugs before Tasks, then newest first.
const bugFirst = (issue) => (/^bug$/i.test(issue?.fields?.issuetype?.name ?? '') ? 0 : 1);
const createdAt = (issue) => jiraTime(issue?.fields?.created) || 0;

const jqlValue = (v) => `"${String(v).replace(/["\\]/g, '\\$&')}"`;
// The searches, highest priority first, each read one page, newest first: one per value §4 Priority
// lists, then one for a value unset or unlisted, which Jira orders by the field (a select field by its
// options' order), so a backlog past a page still reads its top tickets first. With none listed, one
// search, ordered the same way. `assignee` is the search's assignee clause: unassigned unless given
// (ownAssignee).
export function candidatesJqls(project, { field, names }, assignee = 'assignee is EMPTY') {
  const base = `project = "${project}" AND issuetype in (Bug, Task) AND ${assignee} AND statusCategory = "To Do"`;
  const f = field === 'priority' ? 'priority' : `cf[${field.slice('customfield_'.length)}]`;
  const byField = `ORDER BY ${f} ${field === 'priority' ? 'DESC' : 'ASC'}, created DESC`;
  if (!names.length) return [`${base} ${byField}`];
  return [...names.map((v) => `${base} AND ${f} = ${jqlValue(v)} ORDER BY created DESC`),
    `${base} AND (${f} is EMPTY OR ${f} not in (${names.map(jqlValue).join(', ')})) ${byField}`];
}

// §1 Jira account id (desk-env.mjs), kept here for the callers that read it from candidates.mjs.
export const personOf = E.personOf;
// The assignee clause for the tickets of `person` (§1 Jira account id), else of the signed-in Jira user.
export const ownAssignee = (person) => `assignee = ${person ? jqlValue(person) : 'currentUser()'}`;

// Words in a summary or label marking a decision, or access, key or infrastructure work outside the repo.
const OUTSIDE = /\b(decide|decision|whether|policy|should we|adopt(?:ion)?|licen[cs]e|keys?|rotat(?:e|ion)|credentials?|access|IAM|WAF|DNS|infra(?:structure)?)\b/i;
// A label naming operations work, which a summary saying "ops" does not.
const OPS_LABEL = /\b((?:dev)?ops)\b/i;
// How every outsideWork reason starts.
export const OUTSIDE_WHY = 'a decision or work outside the repo';
// Why `issue` reads as a decision or work outside the repo, naming the word and where, or null.
function outsideWork(issue) {
  const why = (word, where) => `${OUTSIDE_WHY} ("${word}" in its ${where})`;
  const s = OUTSIDE.exec(String(issue?.fields?.summary ?? ''));
  if (s) return why(s[1], 'summary');
  for (const l of [].concat(issue?.fields?.labels ?? [])) {
    const m = OUTSIDE.exec(String(l)) ?? OPS_LABEL.exec(String(l));
    if (m) return why(m[1], `label ${l}`);
  }
  return null;
}

// The names a Repository field's value holds: a multi-select's are joined by commas.
const repoNames = (repository) => String(repository ?? '').split(',').map((s) => s.trim()).filter(Boolean);
// Why a ticket whose Repository field reads `repository` is not this repo's work, or null: the field is
// empty, or one of the names it holds is this repo's. `place` is
// repoPlacement's answer for one name. No reason starts with OUTSIDE_WHY, so none is routed to anyone.
export function repoLeftOut(repository, place = () => null) {
  const names = repoNames(repository);
  const placed = names.map((n) => place(n));
  if (!placed.length || placed.some((p) => !p)) return null;
  const others = [...new Set(placed.filter((p) => !p.unknown).map((p) => p.ghRepo))];
  if (others.length) return `work in ${others.join(', ')}, which its Repository field names`;
  const several = placed.flatMap((p) => p.slugs ?? []);
  return several.length ? `work in another repo: its Repository field, ${names.join(', ')}, is the name of ${several.join(', ')}`
    : `work outside the repo: its Repository field, ${names.join(', ')}, is no repo configured on this computer`;
}

// Why a searched issue is not a candidate, or null: it is in a live batch (`queued`), its summary or a
// label reads as a decision or work outside the repo, or it is a Task with an open blocker or, unless
// it is the person's own (`own`), a parent epic in `liveEpics`. The person's own child of a live epic not
// yet in its batch is a candidate: the admit (intake.mjs) places it into that epic's feature batch.
// One in `answered` (its outside step was routed and answered: route-step.mjs routeIdle) is no longer
// outside work: its answer is what the work needed. Nor is one that is `repoWork` (repoWorkOf). One
// `dropped(issue)` names is one the person dropped as already covered and has not edited since
// (covered.mjs droppedWhy). `elsewhere(key)` says another repo's batch holds it, and `placed(issue)` that
// its Repository field puts it outside this repo (repoLeftOut).
// `putOff(key)` says a question about it is put off (putOffAsks).
export function leftOut(issue, { queued = new Set(), liveEpics = new Set(), answered = new Set(), dropped = () => null, elsewhere = () => null, placed = () => null, putOff = () => null } = {}, { own = false, repoWork = false } = {}) {
  if (queued.has(issue?.key)) return 'in a batch already';
  const away = elsewhere(issue?.key) || dropped(issue) || placed(issue);
  if (away) return away;
  const out = answered.has(issue?.key) || repoWork ? null : outsideWork(issue);
  if (out) return out;
  const off = putOff(issue?.key);
  if (off) return off;
  if (!/^task$/i.test(issue?.fields?.issuetype?.name ?? '')) return null;
  const open = blockersFact(issue).filter((b) => b.category !== 'done').map((b) => b.key);
  if (open.length) return `blocked by ${open.join(', ')}`;
  const parent = issue.fields?.parent?.key;
  return parent && liveEpics.has(parent) && !own ? `a child of epic ${parent}, whose feature batch is running` : null;
}

// The flag each of triage's lint rules a candidate list names is said as.
const LINT_FLAGS = { criteria: 'no Acceptance criteria', design: 'no Design section (no design link or "No UI." line)',
  'open-decision': 'an open decision or question in its text', criterion: 'a criterion no worker can do in its branch' };
// What triage's lint (ticket-lint.mjs) refuses a description on that the list says, each once: no
// Acceptance criteria, no design, an open decision, a criterion only a person can meet.
export function lintFlags(text, key) {
  return [...new Set(lintTicket({ key, text }).filter((f) => f.severity === 'blocking' && LINT_FLAGS[f.rule]).map((f) => LINT_FLAGS[f.rule]))];
}

const EXT = 'mjs|cjs|js|jsx|ts|tsx|py|sh|md|json|ya?ml|toml|css|scss|sql|go|rs|rb|java|kt|swift|php|html|vue|svelte';
const PATH = new RegExp(String.raw`(?:^|[\s\`'"(\[{|])((?:[\w@.-]+/)+[\w@.-]+\.[A-Za-z0-9]{1,8}|[\w@-]+(?:\.[\w-]+)*\.(?:${EXT}))(?=$|[\s\`'"),.:;\]}|])`, 'g');
// The file paths a description names: ones with a directory and an extension, or a bare file name
// with a source extension.
export function namedFiles(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(PATH)) out.add(m[1].replace(/^\.\//, ''));
  return out;
}
// Whether file `f` is one `names` holds: a bare name matches that file in any directory.
const namesFile = (names, f) => [...names].some((n) => f === n || f.endsWith(`/${n}`));
// The PRs in `recent` ([{number, files: [{path}] | [path]}]) changing a file `names` holds, each with
// the files: [{number, files}].
export function overlapOf(names, recent) {
  const hits = (f) => namesFile(names, f);
  return (recent ?? []).map((p) => ({ number: p.number, files: (p.files ?? []).map((f) => (typeof f === 'string' ? f : f?.path)).filter((f) => f && hits(f)) }))
    .filter((p) => p.files.length);
}

// Whether a ticket an OUTSIDE word left out is work in this repo after all, from its read `d` ({ok,
// text, repository}): its Repository field names this repo (`ownRepo(name)` for one of its names), or its description
// names a file among `files()`, the default branch's paths (null when unread, when any named file counts).
export function repoWorkOf(d, { ownRepo = () => false, files = () => null } = {}) {
  if (!d?.ok) return false;
  if (repoNames(d.repository).some((n) => ownRepo(n))) return true;
  const names = namedFiles(d.text);
  if (!names.size) return false;
  const paths = files();
  return !paths || paths.some((f) => namesFile(names, f));
}

// A word right before a key that cites it rather than owns it: work moved to it, or pointed at it.
const CITES = /\b(?:to|see|split)[^\S\n]*[#(]?$/i;
// Whether commit subject `subject` is ticket `key`'s own: the first id of the key's family it names is
// the key (an issue-<n> key, whose family takes in PR numbers, is the first place it is named), and no
// citing word stands before it. "x: #DS-1 split to DS-2" is DS-1's, never DS-2's.
export function subjectOwns(key, subject) {
  const s = String(subject ?? '');
  const fam = ticketIssue(key) == null ? keyFamily(String(key)) : '';
  let at;
  if (fam) {
    const m = new RegExp(fam).exec(s);
    if (m?.[0] !== key) return false;
    at = m.index;
  } else {
    const m = new RegExp(keyPattern(key)).exec(s);
    if (!m) return false;
    at = m.index + Math.max(0, m[0].search(/[A-Za-z#]/));
  }
  return !CITES.test(s.slice(0, at));
}

// Whether ticket `key` is already on the default branch, from `prs` (merged into it) and `commits`
// ([{sha, subject}] on it): { pr } for a PR naming it in its title or head branch, or a commit whose
// subject is its own (subjectOwns) and names its PR; { commit } for one that does not; null for neither.
export function onMain(key, { prs = [], commits = [] } = {}) {
  const pr = mergedNaming(key, prs);
  if (pr) return { pr: pr.number };
  const c = commits.find((x) => subjectOwns(key, x?.subject));
  if (!c) return null;
  const n = /#(\d+)/.exec(c.subject)?.[1];
  return n ? { pr: Number(n) } : { commit: c.sha };
}

// An open PR's author's login, or null where gh gave none.
const authorOf = (p) => String(p?.author?.login ?? '').trim() || null;

// The listing, read through `reads` (defaultReads gives the real ones):
//   search(jql, max, fields)  -> {ok, issues, more} (one page; `more` when one lies behind it) | {ok: false, why}
//   description(key)          -> {ok, text, repository} (its Repository field, null when unset) | {ok: false, why}
//   repoFiles()               -> [path] on origin/<default>, or null when unread
//   ownRepo(name)             -> true where one name a Repository field holds is this repo's
//   placement(repository)     -> desk-env.mjs repoPlacement's answer for one name (optional: none is placed)
//   repositoryFields()        -> [field id] of Jira's fields named Repository, asked for in each search so that
//                                tickets left out by it take none of the `checkMax` checked (optional)
//   elsewhere(key)            -> where another repo's batch holds it, in words, or null (optional)
//   mergedPrs(key)            -> [{number, title, headRefName}] merged into the default branch, or null when unread
//   commits(key)              -> [{sha, subject}] on origin/<default>, or null when unread
//   recent(sinceDate)         -> [{number, files}] merged into the default branch since then, or null when unread
//   openPrs()                 -> [{number, title, headRefName, author: {login}}] open, or null when unread
//   queued()                  -> Set of keys in a live batch;  liveEpics() -> Set of epic keys with a live feature batch
//   dropped(issue)            -> why a searched issue is left out as dropped already covered, or null (optional)
//   putOff(now)               -> Map of key to why it is left out while its question is put off, as putOffAsks (optional)
//   unready()                 -> UNREADY_FILE's entries, and keepUnready(entries) writes them back (both optional)
//   refusals(now)             -> what the last free-slot admits refused, as admitRefused gives it (optional)
// `person` is §1 Jira account id (null: the signed-in Jira user), and `handle` §1 GitHub handle (null:
// every open PR is someone else's). `ownOnly` lists only the person's own.
// -> {ok, offered, unready, onMain, left, checked, skipped, unchecked, more, ownOnly} | {ok: false, why, ownOnly}.
// Each offered or on-main entry is {key, type, priority, summary, rank, own, flags, overlap, blockers
// [, pr | commit][, openPr]}, `blockers` its "is blocked by" links as [{key, category}], `openPr` the person's
// own open PR naming it, for the batch to adopt, and `epic` the parent epic whose live feature batch the
// admit places it in. Of those that cannot start, the first `checkMax` are offered, flagged, and the rest
// are keys in `unready`. `checked` counts the tickets read, `skipped` those known unready without a read.
export function listCandidates({ project, priority, person = null, handle = null, ownOnly = false, reads, now = Date.now(), checkMax = CHECK_MAX }) {
  const pr = priorityOf(priority);
  const repoFields = reads.repositoryFields?.() ?? [];
  const fields = ['issuelinks', 'parent', 'created', 'updated', ...(pr.field === 'priority' ? [] : [pr.field]), ...repoFields];
  const offs = reads.putOff?.(now) ?? new Map();
  const ctx = { putOff: (key) => offs.get(key) ?? null, queued: reads.queued(), liveEpics: reads.liveEpics(), answered: reads.answered?.() ?? new Set(), dropped: reads.dropped ?? (() => null), elsewhere: reads.elsewhere,
    placed: (issue) => repoLeftOut(repoFields.map((f) => asText(issue?.fields?.[f])).find(Boolean), reads.placement) };
  const left = [];
  // `more`: a match was not read, on a page past those searched or in a lower tier no search was needed for.
  let more = false;
  let open;
  // The person's own tiers first, then the unassigned ones, so tickets are taken in priority order.
  const searches = [...candidatesJqls(project, pr, ownAssignee(person)).map((jql) => ({ jql, mine: true })),
    ...(ownOnly ? [] : candidatesJqls(project, pr).map((jql) => ({ jql, mine: false })))];
  // Each description is read once: for one an OUTSIDE word left out, then for an offered one.
  const described = new Map();
  const describe = (key) => { if (!described.has(key)) described.set(key, reads.description(key)); return described.get(key); };
  let paths;
  const repoFiles = () => (paths === undefined ? (paths = reads.repoFiles?.() ?? null) : paths);
  const known = { ...reads.unready?.() };
  // What a ticket's own text, read as `d`, says that only an edit changes; null forgets it.
  const remember = (key, d, found) => {
    delete known[key];
    if (found && jiraTime(d.fields?.updated)) known[key] = { updated: d.fields.updated, ...found };
  };
  const { passed = {}, refused = new Set() } = reads.refusals?.(now) ?? {};
  let recent;
  const offered = [];
  const unready = [];
  const main = [];
  const read = new Set();
  let candidates = 0; // found that are not left out
  let checked = 0; // of those, read
  let startable = 0; // of those, with nothing against them
  let blind = false; // the open or merged PRs could not be read, which flags every ticket, so reading on finds none that can
  let waiting = 0; // offered though they cannot start
  let skipped = 0;
  let unchecked = 0;
  const offer = (c, clean) => {
    if (clean || waiting < checkMax) offered.push(c);
    else unready.push(c.key);
    if (!clean) waiting += 1;
  };
  const take = (i, mine) => {
    const updated = i.fields?.updated ?? null;
    const seen = known[i.key] && jiraTime(known[i.key].updated) === jiraTime(updated) ? known[i.key] : null;
    let why = leftOut(i, ctx, { own: mine });
    // A word like "policy" can name a page in the repo: one whose description names repo files, or
    // whose Repository field names this repo, is repo work whatever its summary says.
    if (why?.startsWith(OUTSIDE_WHY) && !seen?.outside) {
      if (!seen && read.size >= READ_MAX) { unchecked += 1; return; }
      if (!seen) read.add(i.key);
      const d = seen ? null : describe(i.key);
      // One remembered for what lint refuses was read as repo work.
      if (seen || repoWorkOf(d, { ownRepo: (r) => reads.ownRepo?.(r) ?? false, files: repoFiles })) why = leftOut(i, ctx, { own: mine, repoWork: true });
      else {
        // The search shows no Repository field where its id could not be read: the ticket's own read does,
        // so another repo's is not routed to anyone.
        why = (d?.ok && repoLeftOut(d.repository, reads.placement)) || why;
        if (d?.ok && !repoNames(d.repository).length && !namedFiles(d.text).size) remember(i.key, d, { outside: true });
      }
    }
    // One an open PR by someone else names is theirs, so it is left out; one only the person's own open
    // PRs name is offered, flagged with the PR.
    let openPr = null;
    if (!why) {
      if (open === undefined) open = reads.openPrs();
      const naming = (open ?? []).filter(prNames(i.key));
      const theirs = naming.find((p) => !(handle && loginIn(authorOf(p), handle)));
      if (theirs) why = `open PR #${theirs.number} by ${authorOf(theirs) ?? 'an unknown author'}`;
      else openPr = naming[0]?.number ?? null;
    }
    // The person's own left out as outside work is routed to whoever can take it (route-step.mjs routeIdle).
    if (why) { left.push({ key: i.key, why, ...(mine && why.startsWith(OUTSIDE_WHY) ? { own: true, summary: i.fields?.summary ?? '' } : {}) }); return; }
    candidates += 1;
    const c = { key: i.key, type: i.fields?.issuetype?.name ?? null, priority: valueOf(i.fields?.[pr.field]) || null,
      summary: i.fields?.summary ?? '', rank: rankOf(i, pr), own: mine, flags: [], overlap: [],
      blockers: blockersFact(i).map((b) => ({ key: b.key, category: b.category })) };
    const parent = i.fields?.parent?.key;
    if (parent && ctx.liveEpics.has(parent)) c.epic = parent;
    if (!open) c.flags.push('not checked for an open PR: the open PRs could not be read');
    if (openPr != null) { c.openPr = openPr; c.flags.push(`open PR #${openPr}`); }
    if (seen?.flags || passed[i.key] || openBlockers(c).length) {
      skipped += 1;
      c.updated = updated;
      c.flags.push(...(seen?.flags ?? []), ...(passed[i.key] ? [ADMIT_REFUSED] : []));
      offer(c, false);
      return;
    }
    if ((read.size >= READ_MAX && !read.has(i.key)) || ((startable || blind) && checked >= checkMax)) { unchecked += 1; return; }
    read.add(i.key);
    checked += 1;
    const prs = reads.mergedPrs(i.key);
    const commits = reads.commits(i.key);
    if (!open || !prs) blind = true;
    const landed = onMain(i.key, { prs: prs ?? [], commits: commits ?? [] });
    if (landed) { main.push({ ...c, ...landed }); return; }
    if (!prs || !commits) c.flags.push(`not checked against ${prs ? 'the default branch\'s commits' : 'merged PRs'}: it could not be read`);
    const d = describe(i.key);
    // The search shows no Repository field where its id could not be read.
    const away = d?.ok ? repoLeftOut(d.repository, reads.placement) : null;
    if (away) { left.push({ key: i.key, why: away }); return; }
    c.updated = d?.fields?.updated ?? null;
    if (!d?.ok) c.flags.push(`its description could not be read (${d?.why ?? 'desk-jira get failed'})`);
    else {
      const found = lintFlags(d.text, i.key);
      remember(i.key, d, found.length ? { flags: found } : null);
      c.flags.push(...found);
      const names = namedFiles(d.text);
      if (names.size) {
        if (recent === undefined) recent = reads.recent(new Date(now - OVERLAP_DAYS * DAY_MS));
        if (recent) c.overlap = overlapOf(names, recent);
        else c.flags.push(`not checked for overlap: the PRs merged in the last ${OVERLAP_DAYS} days could not be read`);
      }
    }
    const clean = !c.flags.length;
    if (clean && !refused.has(i.key)) startable += 1;
    offer(c, clean);
  };
  const inOrder = (a, b) => rankOf(a, pr) - rankOf(b, pr) || unlistedOrder(a, b, pr) || bugFirst(a) - bugFirst(b) || createdAt(b) - createdAt(a);
  const enough = () => read.size >= READ_MAX || ((startable > 0 || blind) && candidates >= checkMax);
  let pages = 0;
  for (const { jql, mine } of searches) {
    if (enough()) { more = true; break; }
    const found = new Set();
    for (;;) {
      const res = reads.search(found.size ? jqlPast(jql, found) : jql, SEARCH_MAX, fields);
      if (!res?.ok) { reads.keepUnready?.(known); return { ok: false, why: res?.why ?? 'the Jira search failed', ownOnly }; }
      const issues = res.issues.filter((i) => !found.has(i.key)).sort(inOrder);
      for (const i of issues) { found.add(i.key); take(i, mine); }
      if (!res.more) break;
      // Past a tier's first page only while nothing read can start.
      if (startable || enough() || !issues.length || pages >= PAGES_MAX) { more = true; break; }
      pages += 1;
    }
  }
  reads.keepUnready?.(known);
  // The person's own first, by priority alone; then the clean unassigned ones, then the flagged.
  const flagged = (c) => (c.own || !(c.flags.length || c.overlap.length || openBlockers(c).length) ? 0 : 1);
  offered.sort((a, b) => Number(b.own) - Number(a.own) || flagged(a) - flagged(b) || a.rank - b.rank);
  return { ok: true, offered, unready, onMain: main, left, checked: read.size, skipped, unchecked, more, ownOnly };
}
// A candidate's blockers not yet Done.
const openBlockers = (c) => (c.blockers ?? []).filter((b) => b.category !== 'done');
// The flag on a candidate its free-slot admit refused in the last ADMIT_RETRY_MS, which no run tries.
const ADMIT_REFUSED = 'its admit refused it in the last day';
// Search `jql` without the tickets `keys` names: its next page.
const jqlPast = (jql, keys) => jql.replace(' ORDER BY ', ` AND key not in (${[...keys].join(', ')}) ORDER BY `);

// What a candidate's line says after its key: priority, type, summary, then each flag and overlap.
const notes = (c) => [...c.flags, ...(openBlockers(c).length ? [`blocked by ${openBlockers(c).map((b) => b.key).join(', ')}`] : []), ...c.overlap.map((o) => `possible overlap with #${o.number}, merged in the last ${OVERLAP_DAYS} days (${o.files.join(', ')})`)];
// The listing as lines, for a person or a pass report. With `ownOnly` and none of the person's own to
// offer, a failed read included, nothing.
export function renderLines(r, { project }) {
  if (!r.ok) return r.ownOnly ? [] : [`no candidates: ${r.why}`];
  const mine = r.offered.filter((c) => c.own);
  const rest = r.offered.filter((c) => !c.own);
  if (r.ownOnly && !mine.length) return [];
  const out = [];
  // One the person's own open PR names is taken in on that PR (queue.mjs adopt), which the merge driver
  // then merges: /desk-admit would start a worker opening a second one.
  const adopt = (c) => (c.openPr != null ? [`adopt it with node ~/.claude/desk/bin/queue.mjs adopt ${c.key} ${c.openPr} --filed, not /desk-admit, which would open a second PR`] : []);
  const line = (c, i) => {
    const n = [...(c.epic ? [`joins epic ${c.epic}'s feature batch`] : []), ...notes(c), ...adopt(c)];
    return `  ${i}. ${c.key}  ${c.priority ?? 'no priority'}  ${c.type ?? '?'}  ${c.summary}${n.length ? ` — ${n.join('; ')}` : ''}`;
  };
  if (mine.length) {
    out.push(`your unstarted assigned tickets in ${project}, ready to admit:`);
    mine.forEach((c, i) => out.push(line(c, i + 1)));
  }
  if (rest.length) {
    out.push(`candidates for a free slot from ${project}, by priority:`);
    rest.forEach((c, i) => out.push(line(c, mine.length + i + 1)));
  } else if (!r.ownOnly) out.push(`no ${mine.length ? 'unassigned ' : ''}candidates for a free slot from ${project}`);
  if (r.onMain.length) {
    out.push('not offered:');
    for (const c of r.onMain) out.push(`  ${c.key}  already on main (${c.pr != null ? `PR #${c.pr}` : `commit ${c.commit}`})`);
  }
  if (r.left.length) out.push(`left out: ${r.left.map((l) => `${l.key} (${l.why})`).join(', ')}`);
  if (r.unready.length) out.push(`${r.unready.length} more not ready: ${r.unready.join(', ')}`);
  if (r.unchecked || r.more) {
    out.push(`${r.checked} checked${r.skipped ? ` and ${r.skipped} already known not ready` : ''}, ${r.unchecked ? `${r.unchecked}${r.more ? '+' : ''} more` : 'more'} not checked: a look checks ${CHECK_MAX} by priority, or up to ${READ_MAX} while none can start`);
  }
  if (r.offered.length) out.push('admit one with /desk-admit <KEY>; this list admits nothing');
  return out;
}

const ghJson = (args) => {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: 64 << 20 });
  try { const v = r.status === 0 ? JSON.parse(r.stdout) : null; return Array.isArray(v) ? v : null; } catch { return null; }
};
// The real reads, against `repo` (owner/name), the checkout at `root`, and its default branch `base`.
// Merged PRs are listed by base and state and matched here, never by a GitHub search (--search), whose
// limit is far tighter than ordinary reads. gh lists them newest-created first: the PRs naming a key are
// looked for in the newest MERGED_WINDOW, read once, and the recently merged ones in the newest RECENT_MAX.
// The Jira reads, each issue got once: get(key) -> {ok, issue} | {ok: false, why}; description(key) ->
// {ok, text, repository, fields} | {ok: false, why}; search as listCandidates' reads take it.
function jiraReads() {
  const got = new Map();
  const get = (key) => {
    if (got.has(key)) return got.get(key);
    const r = spawnSync('desk-jira', ['get', key, '--json'], { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: 64 << 20 });
    let v;
    if (r.status !== 0) v = { ok: false, why: `${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `desk-jira exited ${r.status}` };
    else { try { v = { ok: true, issue: JSON.parse(r.stdout) }; } catch { v = { ok: false, why: 'desk-jira get did not return JSON' }; } }
    got.set(key, v);
    return v;
  };
  return {
    get,
    search: (jql, max, fields) => jiraSearch({ partial: true }, jql, max, fields),
    description: (key) => { const g = get(key); return g.ok ? { ok: true, text: String(g.issue?.fields?.description ?? ''), repository: repositoryOf(g.issue), fields: g.issue?.fields ?? {} } : g; },
    // Jira may hold several fields of one name, each used by some projects.
    repositoryFields: () => {
      const r = spawnSync('desk-jira', ['fields', 'repository'], { encoding: 'utf8', timeout: GH_TIMEOUT_MS });
      return r.status === 0 ? [...String(r.stdout).matchAll(/^(customfield_\d+)\trepository\s*(?:\t|$)/gim)].map((m) => m[1]) : [];
    },
  };
}
// The reads of where a ticket is worked: this repo's batches, another repo's, and the repo a Repository
// field names. A name this repo and another both answer to is read as this repo's.
function placeReads() {
  const place = (name) => { const p = E.repoPlacement(name); return p?.slugs?.includes(E.repoSlug()) ? null : p; };
  return {
    queued: () => { try { return new Set(repoTickets(E.repoSlug(), listBatches()).map((t) => t.key)); } catch { return new Set(); } },
    elsewhere: (key) => { try { const c = copiesElsewhere(key, E.repoSlug())[0]; return c ? `queued in ${copyWhere(c)}` : null; } catch { return null; } },
    // A name that cannot be placed leaves no ticket out, and rescues none.
    placement: (name) => { try { return place(name); } catch { return null; } },
    ownRepo: (name) => { try { return place(name) === null; } catch { return false; } },
  };
}

// UNREADY_FILE's entries in `state`, {} where there are none.
function readUnready(state) {
  try { const v = JSON.parse(readFileSync(join(state, UNREADY_FILE), 'utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function writeUnready(state, entries) {
  try { writeFileSync(join(state, UNREADY_FILE), `${JSON.stringify(Object.fromEntries(Object.entries(entries).slice(-UNREADY_MAX)), null, 2)}\n`); } catch { /* read again next look */ }
}

// `prs` (passPrs) is a pass's own PR reads, taken in place of a list or view made here where it holds one.
// `dry` keeps nothing of what the listing finds.
export function defaultReads({ repo, root, base, prs = null, dry = false }) {
  // What `prs` gives by `take`, else what gh prints for `args`; null where the read failed.
  const listed = (take, args) => {
    let held;
    try { held = prs ? take(prs) : undefined; } catch { return null; }
    return held === undefined ? ghJson(['pr', 'list', '--repo', repo, ...args]) : held;
  };
  let merged;
  const mergedList = () => (merged === undefined ? (merged = listed((p) => p.merged(base), ['--state', 'merged', '--base', base, '--json', 'number,title,headRefName', '--limit', String(MERGED_WINDOW)])) : merged);
  const { get, search, description, repositoryFields } = jiraReads();
  return {
    search,
    description,
    dropped: (issue) => { try { return droppedWhy(E.stateDir(), issue?.key, { labels: issue?.fields?.labels, updatedOf: () => issue?.fields?.updated ?? get(issue?.key).issue?.fields?.updated ?? null }); } catch { return null; } },
    putOff: (now) => { try { return putOffAsks(E.stateDir(), now); } catch { return new Map(); } },
    unready: () => { try { return readUnready(E.stateDir()); } catch { return {}; } },
    keepUnready: (entries) => { if (!dry) { try { writeUnready(E.stateDir(), entries); } catch { /* no state folder */ } } },
    refusals: (now) => { try { return admitRefused(E.stateDir(), now); } catch { return {}; } },
    repoFiles: () => {
      const r = spawnSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', `origin/${base}`], { encoding: 'utf8', maxBuffer: 256 << 20 });
      return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
    },
    mergedPrs: (key) => mergedList()?.filter(prNames(key)) ?? null,
    commits: (key) => {
      const r = spawnSync('git', ['-C', root, 'log', `origin/${base}`, '-F', '--grep', key, '--format=%h%x09%s', '-n', '20'], { encoding: 'utf8' });
      if (r.status !== 0) return null;
      return r.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; });
    },
    // A list OPEN_MAX long read here may be cut short, so it reads as unread; a pass's own is whole.
    openPrs: () => { const l = listed((p) => p.open(), ['--state', 'open', '--json', 'number,title,headRefName,author', '--limit', String(OPEN_MAX)]); return l && (prs || l.length < OPEN_MAX) ? l : null; },
    recent: (since) => listed((p) => p.recent(base, since), ['--state', 'merged', '--base', base, '--json', 'number,files,mergedAt', '--limit', String(RECENT_MAX)])
      ?.filter((p) => Date.parse(p?.mergedAt) >= since.getTime()) ?? null,
    repositoryFields,
    ...placeReads(),
    liveEpics: () => { try { return new Set(listBatches().filter((b) => b.name && liveBatch(b.name, prs?.batch)).map((b) => b.name)); } catch { return new Set(); } },
    answered: () => { try { return routedAnswered(E.stateDir()); } catch { return new Set(); } },
  };
}

// defaultReads' `prs` for a pass: its shared `lists` (pass/pr-lists.mjs) and `view(n)`, its kept read of PR
// n's { state, mergedAt } (a throw where unread). `now` brings the open list up to date first, for a
// listing a ticket is admitted from.
export function passPrs({ lists, view, now = false }) {
  const field = (name) => (n) => { try { return view(n)[name] ?? null; } catch { return null; } };
  return {
    open: () => (now ? lists.openNow() : lists.open()).prs,
    merged: (base) => lists.mergedNow(base),
    recent: (base, since) => lists.mergedFiles(base, since, RECENT_MAX),
    batch: { state: field('state'), mergedAt: field('mergedAt') },
  };
}

// This repo's tracker settings, or { why } when candidates cannot come from it.
export function trackerOf() {
  if (!/^jira\b/i.test(String(E.configValue('tracker') ?? '').trim())) return { why: 'config §4 Tracker is not jira, and candidates come from a Jira project' };
  const project = /^[`"]?([A-Z][A-Z0-9_]*)\b/.exec(String([].concat(E.configValues('jira-project') ?? [])[0] ?? '').trim())?.[1];
  if (!project) return { why: 'config §4 Jira project is not set' };
  let handle = null;
  try { handle = String(E.githubHandle() ?? '').trim().replace(/^@/, '') || null; } catch { /* unset: every open PR reads as someone else's */ }
  return { project, priority: E.configValues('jira-priority'), person: personOf(), handle };
}

// The listing for this repo: { ok, lines, result, noTracker }, `noTracker` true where it has no Jira
// tracker to list from. `ownOnly` lists only the person's own unstarted assigned tickets, and says
// nothing when there are none to offer. `prs` and `dry` are defaultReads'.
export function runList({ reads, ownOnly = false, prs = null, dry = false } = {}) {
  const t = trackerOf();
  if (t.why) return { ok: false, noTracker: true, lines: ownOnly ? [] : [`no candidates: ${t.why}`], result: { ok: false, why: t.why } };
  const base = String(E.configValue('default-branch') ?? '').trim() || 'main';
  const result = listCandidates({ project: t.project, priority: t.priority, person: t.person, handle: t.handle, ownOnly,
    reads: reads ?? defaultReads({ repo: E.ghRepo(), root: E.repoRoot(), base, prs, dry }) });
  return { ok: result.ok, lines: renderLines(result, t), result };
}

// Config §3b "Propose candidates for a free slot": on, or off for anything else.
export const slotCandidatesOn = (raw = E.configValue('slot-candidates')) => String(raw ?? '').trim().toLowerCase() === 'on';

// The pass's lines for a free slot: the kept listing while it is under CANDIDATES_EVERY_MS old and was
// read with the same `ownOnly`, else a fresh one, kept unless `dry`.
export function slotLines({ state, now = Date.now(), dry = false, ownOnly = false, list = runList } = {}) {
  const file = join(state, 'candidates.json');
  let kept = null;
  try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none kept yet */ }
  if (!Array.isArray(kept?.lines) || !(now - Date.parse(kept.at) < CANDIDATES_EVERY_MS) || Boolean(kept.own_only) !== ownOnly) {
    const got = list({ ownOnly });
    const own = (got.result?.ok ? got.result.offered ?? [] : []).filter((c) => c.own).map((c) => c.key);
    const route = (got.result?.ok ? got.result.left ?? [] : []).filter((l) => l.own).map(({ key, why, summary }) => ({ key, why, summary }));
    kept = { at: new Date(now).toISOString(), own_only: ownOnly, lines: got.lines, own, route };
    if (!dry) { try { writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`); } catch { /* read again next pass */ } }
  }
  return kept.lines.map((l) => `free slot: ${l}`);
}

// The person's own tickets the kept listing names (slotLines), [] before one is kept.
export function slotOwn(state) {
  try { const k = JSON.parse(readFileSync(join(state, 'candidates.json'), 'utf8')).own; return Array.isArray(k) ? k.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

// The person's own tickets the kept listing left out as outside work (slotLines): [{key, why, summary}].
export function slotRoute(state) {
  try { const k = JSON.parse(readFileSync(join(state, 'candidates.json'), 'utf8')).route; return Array.isArray(k) ? k.filter((x) => typeof x?.key === 'string') : []; } catch { return []; }
}

// The person's own assigned tickets listed under "free slot:" while nothing admits them (§3b "Admit
// candidates for a free slot" off, or "Propose candidates", which it needs): each is timed from the
// first pass that lists it, in <state>/own-waiting.json, the clock starting again when no pass has
// listed it for OWN_GAP_MS. Once one has been listed OWN_WAIT_MS, one needs-you item names every one
// that has, and offers turning the rows on or admitting them; it replaces the one before it, is asked
// once for each ticket, and goes once they are admitted (settles: 'admit') or need nothing from the
// person (settleSlotAsks). `admits` is both rows on.
// `asks` ({add, list, remove}) are asks.mjs's on the repo's state folder. -> the pass's lines.
export const OWN_WAIT_FILE = 'own-waiting.json';
export const OWN_WAIT_MS = 24 * 60 * 60 * 1000;
export const OWN_GAP_MS = 60 * 60 * 1000;
export const OWN_WAIT_PREFIX = 'Waiting for a free slot with nothing to admit it:';
export function ownWaitText(keys, { proposeOn }) {
  const one = keys.length === 1;
  const rows = proposeOn ? 'config §3b "Admit candidates for a free slot" is off' : 'config §3b "Admit candidates for a free slot" and "Propose candidates for a free slot", which it needs, are off';
  return `${OWN_WAIT_PREFIX} ${keys.join(', ')}, your own assigned ticket${one ? '' : 's'}, ${one ? 'has' : 'have'} been listed for a free slot for over ${OWN_WAIT_MS / 3_600_000} hours, and ${rows}. Turn ${proposeOn ? 'it' : 'both'} on so a pass admits one into a free slot, or admit ${one ? 'it' : 'them'} now with /desk-admit ${keys.join(' ')}.`;
}
export function ownWaitLines({ state, own, now = Date.now(), dry = false, admits, proposeOn,
  asks = { add: (text, keys) => addAsk(E.repoStateOf(state), text, now, { until: keys, settles: 'admit' }), list: () => readAsks(E.repoStateOf(state)), remove: (id) => removeAsk(E.repoStateOf(state), id) } }) {
  const file = join(state, OWN_WAIT_FILE);
  let kept = {};
  try { kept = JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { /* none kept yet */ }
  const fresh = now - Date.parse(kept.seen) < OWN_GAP_MS;
  const before = fresh ? kept.since ?? {} : {};
  const since = admits ? {} : Object.fromEntries(own.map((k) => [k, before[k] ?? new Date(now).toISOString()]));
  const waited = Object.keys(since).filter((k) => now - Date.parse(since[k]) >= OWN_WAIT_MS);
  // With both rows on the item is dropped (settleSlotAsks), so a row turned off again asks afresh.
  const asked = admits ? [] : (kept.asked ?? []).filter((k) => own.includes(k));
  const lines = [];
  if (waited.some((k) => !asked.includes(k)) && !dry) {
    try {
      const text = ownWaitText(waited, { proposeOn });
      for (const a of asks.list()) if (String(a.text ?? '').startsWith(OWN_WAIT_PREFIX) && a.text !== text) asks.remove(a.id);
      asks.add(text, waited);
      asked.push(...waited.filter((k) => !asked.includes(k)));
      lines.push(`free slot: needs-you: ${waited.join(', ')} listed for over ${OWN_WAIT_MS / 3_600_000} hours with nothing to admit ${waited.length === 1 ? 'it' : 'them'}`);
    } catch (e) { lines.push(`free slot: needs-you could not be told ${waited.join(', ')} wait${waited.length === 1 ? 's' : ''} (${e.message}); the next pass tries again`); }
  }
  if (!dry) { try { writeFileSync(file, `${JSON.stringify({ seen: new Date(now).toISOString(), since, asked }, null, 2)}\n`); } catch { /* timed again next pass */ } }
  return lines;
}

// ---- a design link from a sibling ticket ----------------------------------------------------
// A candidate refused only for its missing design link looks for one on tickets in its §4 Jira project
// updated in the last SIBLING_DAYS days in the same area, newest first: the first SIBLING_MAX the
// search finds, of which the first SIBLING_READS are read.
export const SIBLING_DAYS = 180;
const SIBLING_MAX = 20;
const SIBLING_READS = 5;
const FIGMA_LINK = new RegExp(`${FIGMA_URL.source}[^\\s|\\])>"'}]+`, 'gi');
// Characters Jira's text search reserves, dropped from a phrase it is asked for.
const JQL_RESERVED = /[+\-&|!(){}[\]^~*?\\:/]/g;

// The design links `text` holds as ticket lint counts them: a Figma URL anywhere, a claude.ai link in
// its Design section.
export function designLinks(text) {
  const figma = [...String(text ?? '').matchAll(FIGMA_LINK)].map((m) => m[0].replace(/[.,;:!]+$/, ''));
  return [...new Set([...figma, ...claudeDesignLinks(designSection(text))])];
}

// A ticket's area: its summary's prefix (a leading [tag], else the words before its first colon), the
// files its Build on section names, and its Domain field's value (`domain`), each null or [] when absent.
export function areaOf(summary, text, domain = null) {
  const s = String(summary ?? '').trim();
  const prefix = (/^\[([^\]]{2,60})\]/.exec(s)?.[1] ?? /^([^:[\]]{2,60}):\s/.exec(s)?.[1] ?? '').trim() || null;
  const build = sections(text).filter((x) => /^build on\b/i.test(x.name)).flatMap((x) => x.lines.map((l) => l.text)).join('\n');
  return { prefix, files: [...namedFiles(build)], domain: valueOf(domain) || null };
}

// The search for tickets sharing `area` with `key`, newest first, or null where the area names nothing
// to search by. `domainField` is §4 Domain field's id, or null.
export function siblingsJql(project, key, area, domainField = null) {
  const phrase = (s) => jqlValue(`"${s.replace(JQL_RESERVED, ' ').replace(/\s+/g, ' ').trim()}"`);
  const any = [
    ...(domainField && area.domain ? [`cf[${domainField.slice('customfield_'.length)}] = ${jqlValue(area.domain)}`] : []),
    ...(area.prefix ? [`summary ~ ${phrase(area.prefix)}`] : []),
    ...area.files.slice(0, 5).map((f) => `text ~ ${phrase(f)}`),
  ];
  return any.length ? `project = "${project}" AND key != ${key} AND updated >= -${SIBLING_DAYS}d AND (${any.join(' OR ')}) ORDER BY updated DESC` : null;
}

// What area `a` shares with ticket `b` ({prefix, domain, text}), said as the Design section names it,
// or null: the same Domain, the same summary prefix, or a file a's Build on names that b names too.
export function sharedArea(a, b) {
  const same = (x, y) => !!x && !!y && x.toLowerCase() === y.toLowerCase();
  if (same(a.domain, b.domain)) return `same Domain, ${a.domain}`;
  if (same(a.prefix, b.prefix)) return `same summary prefix, "${a.prefix}"`;
  const theirs = namedFiles(b.text);
  const f = a.files.find((x) => namesFile(theirs, x));
  return f ? `both name ${f}` : null;
}

// A design link for offered candidate `c` from a recent ticket in its area, read through `reads`
// (description and search, as listCandidates takes them): {ok, link: {url, from, why} | null, why}, with
// `other` set where its description lints blocking for more than its design link, so nothing is looked
// for or asked; or {ok: false, why} where a read failed.
export function siblingDesign(c, { project, domainField = null, reads }) {
  const d = reads.description(c.key);
  if (!d?.ok) return { ok: false, why: `its description could not be read (${d?.why ?? 'desk-jira get failed'})` };
  const other = [...new Set(lintTicket({ key: c.key, text: d.text }).filter((f) => f.severity === 'blocking' && f.rule !== 'design').map((f) => f.rule))];
  if (other.length) return { ok: true, link: null, other: true, why: `it also lints blocking for ${other.join(', ')}, which a design link does not settle` };
  const area = areaOf(c.summary, d.text, domainField ? d.fields?.[domainField] : null);
  const jql = siblingsJql(project, c.key, area, domainField);
  if (!jql) return { ok: true, link: null, why: `its summary has no prefix and its Build on section names no file${domainField ? ', and its Domain field is unset' : ''}, so no ticket shares its area` };
  const res = reads.search(jql, SIBLING_MAX, ['summary', 'updated', ...(domainField ? [domainField] : [])]);
  if (!res?.ok) return { ok: false, why: `the search for tickets in the same area failed (${res?.why ?? 'desk-jira search failed'})` };
  const found = (res.issues ?? []).filter((i) => i?.key && i.key !== c.key).slice(0, SIBLING_READS); // cut-ok: a list of issues, not text
  let shared = 0;
  for (const i of found) {
    const s = reads.description(i.key);
    if (!s?.ok) continue;
    const why = sharedArea(area, { ...areaOf(i.fields?.summary, s.text, domainField ? s.fields?.[domainField] ?? i.fields?.[domainField] : null), text: s.text });
    if (!why) continue;
    shared += 1;
    const url = designLinks(s.text)[0];
    if (url) return { ok: true, link: { url, from: i.key, why } };
  }
  return { ok: true, link: null, why: shared ? `none of the ${shared} recent ticket${shared === 1 ? '' : 's'} in its area read has one` : 'no recent ticket shares its area' };
}

// Who a missing design link is asked of: §4 Designer, else §4 Product owner, by name.
export function designAsker(read = (id) => E.configValue(id)) {
  const o = ownerOf('designer', peopleRows(read));
  return o ? `the ${o.label.toLowerCase()}, ${o.name}` : 'the designer';
}

// The needs-you text for candidate `c` with no design link: `found` names one a sibling holds that was
// not written (`why`, with `command` the edit to run), else none was found.
const DESIGN_ASK = 'waits for a free slot with no design link';
export function designAskText(c, who, { found = null, why = null, command = null } = {}) {
  const head = `${c.key} (${c.summary}) ${DESIGN_ASK}`;
  if (found) return `${head}. ${found.from}, a recent ticket in the same area (${found.why}), links ${found.url}, but desk wrote nothing: ${why}.${command ? ` Run ${command} to write it,` : ' Write it into its Design section,'} or put the right link there; the next free-slot run admits it.`;
  return `${head}, and no recent ticket in the same area has one. Ask ${who} for its Figma or Claude Design link and put it in its Design section, or write "No UI." there if nothing renders; the next free-slot run admits it.`;
}

// Whether offered candidate `c` is refused for its missing design link and nothing else.
export const designOnly = (c) => c.flags?.length === 1 && c.flags[0] === LINT_FLAGS.design;

// ---- the free-slot step's own needs-you items -----------------------------------------------
// The step puts two kinds of item on needs-you: a design-link one (designAskText), for one ticket, and a
// "Waiting for a free slot" one (ownWaitText), for several. <state>/slot-asks.json holds `at`, when they
// were last judged (settleSlotAsks), and `design`, what the step asked for: { KEY: { at, updated, closed } },
// `updated` the ticket's own updated time when it was last seen asked for, or first seen `closed`.
export const SLOT_ASKS_FILE = 'slot-asks.json';
function readSlotAsks(state) {
  let f = null;
  try { f = JSON.parse(readFileSync(join(state, SLOT_ASKS_FILE), 'utf8')); } catch { /* none kept yet */ }
  return { at: f?.at ?? null, design: f?.design ?? {} };
}
function writeSlotAsks(state, f) {
  try { writeFileSync(join(state, SLOT_ASKS_FILE), `${JSON.stringify(f, null, 2)}\n`); } catch { /* judged again next run */ }
}
// The ticket a design-link item asks about, or null for any other ask.
const designAskKey = (a) => {
  const key = a?.settles === 'admit' && a.until?.length === 1 ? a.until[0] : null;
  return key && String(a.text ?? '').startsWith(`${key} (`) && a.text.includes(DESIGN_ASK) ? key : null;
};
const isWaitAsk = (a) => a?.settles === 'admit' && a.until?.length > 0 && String(a.text ?? '').startsWith(OWN_WAIT_PREFIX);
// An ask to start a session where no supervisor runs (intake.mjs admit), which asks nothing about its tickets.
const isStartAsk = (a) => String(a?.text ?? '').startsWith('start /desk-autopilot ');

// The tickets whose admit was refused on a question the person put off with not-now, while the put-off
// holds: Map of key to why it is left out. An ask is put off under `ask:<id>` (needs-you.mjs putOffKey)
// with the words it had then, so one reworded since is asked again and holds nothing.
export function putOffAsks(state, now = Date.now()) {
  const repoState = E.repoStateOf(state);
  const out = new Map();
  const asks = readAsks(repoState).filter((a) => a?.settles === 'admit' && a.until?.length && !isWaitAsk(a) && !isStartAsk(a));
  if (!asks.length) return out;
  const reg = readRegister(repoState, { write: false, now });
  if (!reg.ok) return out;
  const held = asks.map((a) => ({ a, e: reg.entries.get(entryKey({ ticket: `ask:${a.id}`, cause: 'ask', subject: '' })) }))
    .filter(({ a, e }) => e?.deadline && !e.dismissed && !expired(e, now) && String(e.inputs?.need ?? '').includes(a.text))
    .sort((x, y) => Date.parse(x.e.deadline) - Date.parse(y.e.deadline));
  // Of several put off about one ticket, the last to end is named.
  for (const { a, e } of held) for (const key of a.until) out.set(key, `put off until ${new Date(e.deadline).toISOString().split('T')[0]} by not-now on needs-you ask:${a.id}`);
  return out;
}

// Whether candidate `c`'s design link is not to be asked for: the person closed the item that asked, by an
// answer or a plain done, and the ticket is not edited since. `open` is the item while it is on the list, and
// `answered` those the person answered. A plain done leaves no time, so the ticket's updated time when the item is
// first seen gone stands for it; `asked` keeps that.
function designHeld(c, asked, { open = null, answered = [] } = {}) {
  const rec = asked[c.key];
  const edited = (since) => jiraTime(c.updated) > since;
  if (open) { asked[c.key] = { at: rec?.at ?? open.at, updated: c.updated ?? null }; return false; }
  if (rec?.closed) return !edited(jiraTime(rec.updated));
  const answer = answered.filter((a) => !rec || Date.parse(a.answered_at) >= Date.parse(rec.at)).at(-1);
  if (!rec && !answer) return false;
  if (answer && edited(Date.parse(answer.answered_at))) return false;
  asked[c.key] = { at: rec?.at ?? answer.at, updated: c.updated ?? null, closed: true };
  return true;
}

// Takes the step's own items off needs-you once their reason has gone, at most every CANDIDATES_EVERY_MS:
// a design-link one whose ticket is Done, has its design, is in a batch or is another repo's work; a
// waiting one with both §3b rows on (`admits`), and from the names of one, each ticket that is Done, in a
// batch or another repo's. An item is judged only once every ticket it names has been read, so one Jira
// cannot be read for stays as it is. `reads` is { description, placement, queued, elsewhere }, as
// listCandidates takes them. -> the pass's lines.
export function settleSlotAsks({ state, now = Date.now(), dry = false, admits, proposeOn, reads = null }) {
  if (dry) return [];
  const kept = readSlotAsks(state);
  if (now - Date.parse(kept.at) < CANDIDATES_EVERY_MS) return [];
  const repoState = E.repoStateOf(state);
  const mine = readAsks(repoState).filter((a) => designAskKey(a) || isWaitAsk(a));
  if (!mine.length) return [];
  const from = reads ?? { ...jiraReads(), ...placeReads() };
  const queued = from.queued();
  // Why ticket `key`, read as `d`, needs nothing from the person for a free slot, or null.
  const gone = (key, d) => (d.fields?.status?.statusCategory?.key === 'done' ? 'is Done'
    : queued.has(key) ? 'is in a batch' : from.elsewhere?.(key) ? `is ${from.elsewhere(key)}`
      : repoLeftOut(d.repository, from.placement) ? 'is not this repo\'s work' : null);
  const lines = [];
  for (const a of mine) {
    const read = a.until.map((key) => ({ key, d: from.description(key) }));
    if (read.some(({ d }) => !d?.ok)) continue;
    const reasons = read.map(({ key, d }) => ({ key, why: gone(key, d) ?? (designAskKey(a) && !lintFlags(d.text, key).includes(LINT_FLAGS.design) ? 'has its design' : null) }));
    const left = reasons.filter((r) => !r.why).map((r) => r.key);
    const said = reasons.filter((r) => r.why).map((r) => `${r.key} ${r.why}`).join(', ');
    const allOn = isWaitAsk(a) && admits;
    try {
      if (allOn || !left.length) {
        if (!removeAsk(repoState, a.id, { until: a.until })) continue;
        delete kept.design[designAskKey(a)];
        lines.push(`free slot: needs-you: ask ${a.id} dropped, as ${allOn ? 'both config §3b rows it asks for are on' : said}`);
      } else if (left.length < a.until.length && rewordAsk(repoState, a.id, { text: ownWaitText(left, { proposeOn }), until: left, from: a.until })) {
        lines.push(`free slot: needs-you: ask ${a.id} now names only ${left.join(', ')}, as ${said}`);
      }
    } catch (e) { lines.push(`free slot: needs-you: ask ${a.id} could not be changed (${e.message}); a later run tries again`); }
  }
  writeSlotAsks(state, { ...kept, at: new Date(now).toISOString() });
  return lines;
}

// The pass's needs-you step for a free slot, once slotLines has kept the listing: the items an earlier run
// raised go before ownWaitLines raises any, both judged on the same reading of the two §3b rows.
export function slotAskLines({ state, now = Date.now(), dry = false, proposeOn = slotCandidatesOn(), admits = proposeOn && admitCandidatesOn(), reads = null }) {
  const on = { state, now, dry, admits, proposeOn };
  return [...settleSlotAsks({ ...on, reads }), ...ownWaitLines({ ...on, own: slotOwn(state) })];
}

// The real design step: siblingDesign on this repo's tracker, borrowDesign's write under §3 jira-edit
// (ok once the ticket lints with no design finding), and needs-you's ask, settled by the admit or by
// settleSlotAsks. `asks(key)` gives the ask already made for a ticket, open and answered, as designHeld
// takes them. Each of `tracker` (trackerOf's), `reads` (siblingDesign's), `domainField`, `who`, `perm`
// (borrowDesign's) and `ask(text, key)` stands in for the real one where given.
export function defaultDesign(state, now = Date.now(), { tracker = trackerOf(), reads = jiraReads(), domainField = E.jiraDomainFieldId(), who = designAsker(), perm = null,
  ask = (text, key) => addAsk(E.repoStateOf(state), text, now, { until: [key], settles: 'admit' }) } = {}) {
  const asksOf = (list, key) => list.filter((a) => designAskKey(a) === key);
  const openAsk = (key) => asksOf(readAsks(E.repoStateOf(state)), key)[0] ?? null;
  return {
    who,
    find: (c) => (tracker.why ? { ok: false, why: tracker.why } : siblingDesign(c, { project: tracker.project, domainField, reads })),
    write: (key, link) => {
      const { rec, lines } = borrowDesign(key, link, { state, ...(perm ? { perm } : {}) });
      const still = Array.isArray(rec.lint) && rec.lint.some((f) => f.severity === 'blocking' && f.rule === 'design');
      const ok = !rec.fill && Array.isArray(rec.lint) && !still;
      const why = rec.fill?.why ?? (still ? 'the ticket still lints with no design link' : !Array.isArray(rec.lint) ? lines.at(-1) ?? 'it was not written' : null);
      return { ok, lines, why, command: rec.fill?.jira ?? null };
    },
    asks: (key) => ({ open: openAsk(key), answered: asksOf(answeredAsks(E.repoStateOf(state)), key) }),
    // One still open takes the new words, so a ticket has one item at most.
    ask: (text, key) => { const a = openAsk(key); return a ? rewordAsk(E.repoStateOf(state), a.id, { text, until: [key], from: a.until }) : ask(text, key); },
  };
}

// Config §3b "Admit candidates for a free slot": on, or off for anything else. The pass admits only with
// "Propose candidates for a free slot" on as well.
export const admitCandidatesOn = (raw = E.configValue('admit-candidates')) => String(raw ?? '').trim().toLowerCase() === 'on';
export const ADMIT_FILE = 'candidate-admit.json';
// How long a candidate the admit itself refused (its triage found a question, a lane needing a person, a
// failed lint) is passed over, so the same triage is not paid for every run.
export const ADMIT_RETRY_MS = 24 * 60 * 60 * 1000;
// The entries of `m` ({ KEY: { at } }) under ADMIT_RETRY_MS old.
const freshAt = (m, now) => Object.fromEntries(Object.entries(m ?? {}).filter(([, v]) => now - Date.parse(v?.at) < ADMIT_RETRY_MS));
// What the free-slot admits kept in `state` refused in the last ADMIT_RETRY_MS: `passed`, those still
// passed over ({ KEY: { at, why } }), and `refused`, the keys the last run's own checks refused though the
// listing had nothing against them (`clean`): one refused for a flag or a blocker is judged by the listing
// again. Neither counts as one that can start, so a look goes on past them.
function admitRefused(state, now) {
  let run = null;
  try { run = JSON.parse(readFileSync(join(state, ADMIT_FILE), 'utf8')); } catch { /* no run yet */ }
  const refused = now - Date.parse(run?.at) < ADMIT_RETRY_MS ? run.refused ?? [] : [];
  return { passed: freshAt(run?.passed_over, now), refused: new Set(refused.filter((x) => x?.clean).map((x) => x.key)) };
}
// How many admits one run tries before it stops, each refused one passed over: a triage each, so a run of
// refusals costs at most this many.
export const ADMIT_TRIES = 3;
// The share of the pass's hard limit (pass/soft-deadline.mjs) after which no admit past a run's first
// starts: an admit's triage can take over ten minutes (triage.sh's model-call timeouts), and a pass killed
// at its limit loses every step after this one, so a second or third admit starts only with that much left.
export const ADMIT_SHARE = 0.3;

// Why offered candidate `c` is not admitted unattended, or null: any flag on it (no Acceptance criteria
// or Design section, an open PR to adopt, a read that failed), a blocker not Done or whose code is not
// on `base`, or a PR naming it not landed on `base` (merged into another branch, say), and either read
// failing refuses too. `checks`:
//   landed(key, base)    -> true | false | null (unread), as intake.mjs landedOn
//   elsewhere(key, base) -> {branch, state} | null, as intake.mjs unpromotedBase, only to name the branch
export function admitRefusal(c, base, { landed, elsewhere }) {
  if (c.flags?.length) return c.flags.join('; ');
  // Why `key`'s PRs keep it off `base`, `who` naming it in the reason, or null once landedOn reads true.
  const off = (key, who) => {
    const on = landed(key, base);
    if (on === true) return null;
    if (on == null) return `whether ${who} is on ${base} could not be read`;
    const e = elsewhere(key, base);
    return e && e.state !== 'merged' ? `${who} is merged into ${e.branch}, not ${base}` : `${who} is not on ${base}`;
  };
  for (const b of c.blockers ?? []) {
    if (b.category !== 'done') return `blocker ${b.key} is not Done`;
    const why = off(b.key, `blocker ${b.key}`);
    if (why) return why;
  }
  return off(c.key, 'a PR naming it');
}

// A kept run as lines: what it admitted, what it refused and why, or why it admitted nothing.
export function admitText(run) {
  const out = [];
  const a = run?.admitted;
  if (a) out.push(`${a.dry ? 'would admit' : 'admitted'} ${a.key}${a.note ? ` (${a.note})` : ''}`);
  if (run?.refused?.length) out.push(`refused ${run.refused.map((x) => `${x.key} (${x.why})`).join(', ')}`);
  if (!a) out.push(`admitted nothing: ${run?.why ?? 'no candidate passed the checks'}`);
  return out;
}

// One unattended admission for a free slot, at most every CANDIDATES_EVERY_MS: the listing read afresh,
// and each offered candidate, in its order, checked (admitRefusal) until one passes; that one is
// admitted, at normal position, with `admit(key)` -> {admitted, assigned, why, retry, stop}. One the admit
// refused is passed over for ADMIT_RETRY_MS and the run tries the next that passes, at most ADMIT_TRIES
// admits a run, and none after the first once `clock()` reaches `deadline` (by default ADMIT_SHARE of the
// pass's hard limit, from the pass's start; none for a pass run by hand). A
// refusal with `retry` (a usage limit or a service error, no fault of the ticket's) is not passed over
// and stops the run, since the next admit would meet it too; one with `stop` (a triage that failed, which
// may be the ticket's or the model's) is passed over and stops the run. The run is kept after each
// refused admit, so a pass killed in the next one keeps it. The admit itself assigns an
// unassigned one to the person (intake.mjs, own-ticket.mjs) where `assignSelf` (config §3
// jira-assign-self) is `yes`; the run says whether it did. The run is kept
// in <state>/candidate-admit.json, which desk-q and the wait graph's backlog root read, unless `dry`;
// `listed: false` marks one whose listing failed. `on` is both §3b rows on: off, it does nothing. -> the pass's lines.
export function admitRun({ state, base, now = Date.now(), dry = false, list = runList, checks, admit, assignSelf = 'no',
  on = slotCandidatesOn() && admitCandidatesOn(), design = null, deadline = softDeadline(process.env[PASS_LIMIT_ENV], performance.timeOrigin, ADMIT_SHARE), clock = Date.now }) {
  if (!on) return [];
  const file = join(state, ADMIT_FILE);
  let kept = null;
  try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* no run yet */ }
  if (now - Date.parse(kept?.at) < CANDIDATES_EVERY_MS) return [];
  const at = new Date(now).toISOString();
  const passed = freshAt(kept?.passed_over, now);
  const waits = freshAt(kept?.design_waits, now);
  const run = { at, admitted: null, refused: [], why: null };
  const said = [];
  const slotAsks = readSlotAsks(state);
  let ds = design;
  let tries = 0;
  const save = () => { if (!dry) { writeSlotAsks(state, slotAsks); try { writeFileSync(file, `${JSON.stringify({ ...run, passed_over: passed, design_waits: waits }, null, 2)}\n`); } catch { /* run again next pass */ } } };
  const r = list({ ownOnly: false }).result;
  if (!r?.ok) Object.assign(run, { listed: false, why: r?.why ?? 'the candidates could not be listed' });
  else {
    const offered = r.offered.filter((c) => !passed[c.key]);
    if (!offered.length) run.why = r.offered.length ? 'every candidate was refused by its admit in the last day' : 'no candidates';
    for (const c of offered) {
      let why = admitRefusal(c, base, checks);
      let borrowed = null;
      if (why && designOnly(c)) {
        const d = designStep(c, { ds: ds ??= defaultDesign(state, now), dry, at, waits, asked: slotAsks.design });
        said.push(...d.lines.flatMap((l) => String(l).split('\n')));
        if (d.link) { borrowed = `design link taken from ${d.link.from}`; why = admitRefusal({ ...c, flags: [] }, base, checks); }
        else why = `${why}: ${d.why}`;
      }
      if (why) { run.refused.push({ key: c.key, why, ...(c.flags?.length || openBlockers(c).length ? {} : { clean: true }) }); continue; }
      if (dry) { run.admitted = { key: c.key, dry: true, ...(borrowed ? { note: borrowed } : {}) }; break; }
      if (tries && deadline != null && clock() >= deadline) { run.why = `${run.why}, and the pass has no time left for another admit`; break; }
      const a = admit(c.key);
      tries += 1;
      if (!a?.admitted) {
        run.refused.push({ key: c.key, why: a?.why ?? 'the admit failed', ...(a?.retry ? { retry: true } : {}) });
        if (a?.retry) { run.why = `the admit of ${c.key} met a usage limit or a service error, so no other candidate was tried`; break; }
        passed[c.key] = { at, why: a?.why ?? null };
        run.why = a?.stop ? `the triage of ${c.key} failed, so no other candidate was tried`
          : tries >= ADMIT_TRIES ? `the ${tries} candidates tried this run were refused, the most one run tries`
            : `the ${tries === 1 ? 'one candidate' : `${tries} candidates`} tried this run ${tries === 1 ? 'was' : 'were'} refused`;
        if (a?.stop || tries >= ADMIT_TRIES) break;
        save();
        continue;
      }
      run.why = null;
      run.admitted = { key: c.key };
      const notes = borrowed ? [borrowed] : [];
      if (!c.own) {
        const yes = String(assignSelf ?? '').trim().toLowerCase() === 'yes';
        notes.push(a.assigned ? 'assigned to you'
          : yes ? 'not assigned: the admit did not assign it' : `not assigned: config §3 jira-assign-self is ${String(assignSelf ?? '').trim() || 'unset'}`);
      }
      if (notes.length) run.admitted.note = notes.join('; ');
      break;
    }
  }
  save();
  return [...said, ...admitText(run)].map((l) => `free slot: ${l}`);
}

// The design step for candidate `c`, refused only for its missing design link: a link from a recent
// ticket in its area (`ds.find`) written into it (`ds.write`) -> {link, lines}; otherwise one needs-you
// item asks for it (`ds.ask`) -> {why, lines}, unless the person closed one and the ticket is not edited
// since (designHeld). Either outcome short of a link is kept in `waits` for ADMIT_RETRY_MS, so a run
// inside it neither searches nor asks again. `dry` writes and asks nothing.
function designStep(c, { ds, dry, at, waits, asked }) {
  const held = designHeld(c, asked, ds.asks?.(c.key));
  const w = waits[c.key];
  if (w) return { why: w.why, lines: [] };
  const f = ds.find(c);
  if (f.other) return { why: f.why, lines: [] };
  let lines = [];
  let text;
  let why;
  if (f.ok && f.link) {
    if (dry) return { link: f.link, lines: [] };
    const wr = ds.write(c.key, f.link);
    if (wr.ok) return { link: f.link, lines: wr.lines ?? [] };
    lines = wr.lines ?? [];
    why = `${f.link.from} links one, but it was not written (${wr.why})`;
    text = designAskText(c, ds.who, { found: f.link, why: wr.why, command: wr.command });
  } else {
    why = f.ok ? f.why : `no link was looked for: ${f.why}`;
    text = designAskText(c, ds.who);
  }
  if (dry) return { why, lines };
  if (held) {
    why = `${why}; its needs-you item was closed, so it is not asked for again until the ticket is edited`;
    waits[c.key] = { at, why };
    return { why, lines };
  }
  try {
    ds.ask(text, c.key);
    asked[c.key] = { at, updated: c.updated ?? null };
    why = `${why}; asked ${ds.who} on needs-you`;
  } catch (e) { why = `${why}; needs-you could not be told (${e.message}), so the next run tries again`; return { why, lines }; }
  waits[c.key] = { at, why };
  return { why, lines };
}

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const bad = args.filter((a) => a !== '--json');
  if (bad.length) { console.error(`candidates.mjs: unknown argument ${bad[0]}\nusage: node candidates.mjs [--json]`); process.exit(2); }
  const r = runList();
  console.log(asJson ? JSON.stringify(r.result, null, 2) : r.lines.join('\n'));
  process.exit(r.ok ? 0 : r.noTracker ? 3 : 1);
}
