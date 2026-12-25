#!/usr/bin/env node
// Read the facts plan-batch needs from Jira once, deterministically, and merge them into the ticket's
// triage record ($DESK_STATE/triage/<KEY>.json). Run by triage.sh after the model has written it, so
// plan-batch never needs the network and never takes a link from a model's summary.
//
//   ticket-facts.mjs <KEY> [--out <record>]   (--out: fill that record instead of the triage record)
//   ticket-facts.mjs --epic <KEY>...   fill in `epic` alone, for records written before it existed
//   ticket-facts.mjs --blockers <KEY>...   read `blockers` again, alone, for every key in one Jira
//                                          search (and their blockers in one more); a key that cannot
//                                          be read is left as it was and named on stderr with exit 1
//
// --epic touches nothing but `epic` and `epic_error`, so a record keeps the rest of its triage. A
// key whose issue cannot be read is left as it was, its record still without `epic`, and named on
// stderr with exit 1; pass.mjs runs this for every unfinished ticket whose record has no `epic` key.
//
// Adds, for a tracker key:
//   blockers     [{key, category, summary, type, resolution?, resolved?, assignee?, updated?, labels?, priority?}] — "is blocked by" (Blocks)
//                links, with the blocker's status category, summary and issue type, a Done one's
//                resolution (name, null when none is set, absent when it could not be read) and resolution
//                date (`resolved`, ISO, null when none is set, absent when it could not be read), its assignee (display name,
//                null when unassigned, absent when it could not be read), an open one's Jira `updated` time (ISO,
//                absent when it could not be read), and its labels where §4
//                Person-step labels or Person-input labels names any, an open one's priority (§4 Priority's field,
//                absent when unset or not read: the wait graph reads post-launch from it), less any to its own epic (its parent epic or the
//                batch's), which can never be Done before it
//   own_epic_blockers  [key] — those links to its own epic, ignored; absent when there are none
//   other_links  how many links of another type (not Blocks, not Relates) were ignored
//   size         XS|S|M|L|XL from the field named "Size", else a first description line "Size: M", else null
//   repository   the field named "Repository", as text, else null: plan-batch sends a ticket that names
//                another configured repo there (desk-env.mjs repoPlacement)
//   epic         {key, summary, children: [{key, done}]} when its Jira parent is an epic, else null; the
//                children list is left out, with epic_error, when it could not be read
//   labels       the issue's labels, as written (a feature-mode batch promotes when a `milestone` merges)
//   priority     the issue's value of the field §4 Priority names (else Jira's `priority`), as text, else
//                null: the pass ranks it for §3b "Queue order: priority"
//   priority_proposal  {label, to, line} when the ticket carries a pending proposal on its priority (a
//                label §4 Priority proposal labels matches, or a description line asking a person to
//                promote it or reject it: priority-proposal.mjs), else null; needs-you lists it
// or, when the read fails, facts_error instead (and no blockers), which plan-batch turns into a
// question: an unread link list must never read as "no blockers".
// A key that is not a tracker key gets links: "n/a", and a GitHub issue its labels' names too.
// Every ticket also gets lint, desk-jira lint's findings [{severity, rule, message}] (a ticket file
// or GitHub issue is linted here, with no size), or lint_error when the lint could not run; and
// design, desk-design's designFact for its Design section read against the batch's base, or
// design_error when it could not be read; and
//   raised_in    [slug or hash] of the repo each promise finding it was filed for was raised in, as its
//                text says (raised-in.mjs), absent when it says none: intake refuses it in any other repo
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { configValues, ghRepo, queueFile, stateDir, ticketKind, personStepLabels, personInputLabels, proposalLabelPatterns } from './desk-env.mjs';
import { priorityProposal } from './priority-proposal.mjs';
import { priorityOf } from './candidates.mjs';
import { raisedIn } from './raised-in.mjs';
import { lintTicket, designRoot, SIZE_LINE } from './ticket-lint.mjs';
import { issueBody } from './ticket-fill.mjs';
import { baseRef, designFact, refsFor } from './desk-design.mjs';
import { SIZES, sizeFieldOf, asText, repositoryOf, epicFact, blockersFact, splitOwnEpic, queueEpic } from './desk-q-eta.mjs';
import { jiraSearch, keySearch } from './jira-search.mjs';

const lastLine = (e) => String(e.stderr ?? e.message ?? e).trim().split('\n').pop();
const jira = (args) => JSON.parse(execFileSync('desk-jira', [...args, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));

// `blockers` from the issue, less a link to the ticket's own epic, which is kept as own_epic_blockers.
// Each open blocker is read for what a link does not carry: its assignee, by display name or null when
// unassigned, so needs-you can tell whose it is to queue; its Jira `updated` time, so the pass tries an
// outside admit it was refused again once the blocker changes (outside_admit_tried); and, where §4 Person-step labels or
// Person-input labels names any, its labels, so personStep can tell a blocker labelled as the person's
// step. One that cannot be read gets neither: no `assignee` key, and it holds as an ordinary blocker.
// A Done blocker is read once for its resolution (name, or null when none is set) and when it was
// resolved (`resolved`, Jira's resolution date, or null), which the link does not carry, so a pass can
// tell one closed without landing (closedUnlanded) and how long one has been Done, and its assignee, whose
// step a PR of it still open is (step-owner.mjs); the record's last read is kept while it stays Done, and
// one that cannot be read has none of these keys.
// `fieldsOf(key)` reads a blocker's fields, or undefined when it cannot be read.
const getFields = (key) => { try { return jira(['get', key]).fields; } catch { return undefined; } };
// The record's blockers as last read, by key.
const lastRead = (rec) => new Map((Array.isArray(rec.blockers) ? rec.blockers : []).map((b) => [b?.key, b]));
// A blocker last read Done with its resolution and its date, which are kept rather than read again.
const resolutionKept = (p) => p?.category === 'done' && 'resolution' in p && 'resolved' in p;
// The blockers in `issue`'s links that setBlockers reads fields for, given its record `rec`.
const blockersToRead = (rec, issue) => {
  const was = lastRead(rec);
  return blockersFact(issue).filter((b) => b.category !== 'done' || !resolutionKept(was.get(b.key)) || !('assignee' in was.get(b.key))).map((b) => b.key);
};
// The assignee in an issue's fields `f`: their display name, null when unassigned, undefined when unread.
const assigneeOf = (f) => {
  const who = !f || typeof f !== 'object' ? undefined : f.assignee == null ? null : f.assignee.displayName;
  return who === null || typeof who === 'string' ? who : undefined;
};
function setBlockers(rec, issue, fieldsOf = getFields) {
  const { blockers, own } = splitOwnEpic(blockersFact(issue), epicFact(issue, null)?.key, queueEpic(queueFile()));
  const labelled = personStepLabels().length > 0 || personInputLabels().length > 0;
  const was = lastRead(rec);
  for (const b of blockers.filter((x) => x.category === 'done')) {
    const p = was.get(b.key);
    const f = resolutionKept(p) && 'assignee' in p ? null : fieldsOf(b.key);
    if (f && typeof f === 'object') {
      Object.assign(b, { resolution: f.resolution?.name ?? null, resolved: f.resolutiondate ?? null });
      const who = assigneeOf(f);
      if (who !== undefined) b.assignee = who;
    } else if (resolutionKept(p)) { // kept as last read; one never read has no resolution known, an ordinary Done blocker
      Object.assign(b, { resolution: p.resolution, resolved: p.resolved }, 'assignee' in p ? { assignee: p.assignee } : {});
    }
  }
  for (const b of blockers.filter((x) => x.category !== 'done')) {
    const f = fieldsOf(b.key);
    if (f === undefined) continue; // its assignee unknown, and unlabelled
    const who = assigneeOf(f);
    if (who !== undefined) b.assignee = who;
    if (labelled && Array.isArray(f?.labels)) b.labels = f.labels.map(String);
    if (typeof f?.updated === 'string') b.updated = f.updated;
    const prio = f && typeof f === 'object' ? asText(f[priorityField()]) : null;
    if (prio) b.priority = prio;
  }
  rec.blockers = blockers;
  if (own.length) rec.own_epic_blockers = own;
  else delete rec.own_epic_blockers;
}
const ownEpicNote = (rec) => (rec.own_epic_blockers?.length ? `  ignored: blocked by its own epic ${rec.own_epic_blockers.join(', ')}` : '');

// The epic's children in this repo, so the forecast can count the ones not queued yet; a child
// under another key pattern never runs in this queue (expand-parent.mjs drops it the same way).
// `kids` caches each epic's children across the keys of one --epic run.
function epicOf(issue, kids = new Map()) {
  const out = {};
  let children = null;
  if (epicFact(issue, null)) {
    const parent = issue.fields.parent.key;
    try {
      if (!kids.has(parent)) kids.set(parent, jira(['children', parent]).filter((c) => { const k = ticketKind(c?.key); return k.ok && k.kind === 'tracker'; }));
      children = kids.get(parent);
    } catch (e) { out.epic_error = lastLine(e) || 'desk-jira children failed'; }
  }
  out.epic = epicFact(issue, children);
  return out;
}

const priorityField = () => { try { return priorityOf(configValues('jira-priority')).field; } catch { return 'priority'; } };

// `keys`' issues with `fields` beside desk-jira's own, in one search per KEY_CHUNK keys (keySearch).
const searchIssues = (keys, fields) => keySearch(keys, (jql, max) => jiraSearch({}, jql, max, fields));

if (process.argv[2] === '--blockers') {
  let failed = 0;
  const recs = new Map();
  for (const key of process.argv.slice(3)) {
    const path = join(stateDir(), 'triage', `${key}.json`);
    try { recs.set(key, { path, rec: JSON.parse(readFileSync(path, 'utf8')) }); } catch (e) { failed++; console.error(`[facts] ${key}  blockers NOT READ: no readable triage record at ${path}`); }
  }
  // Every key's links in one search, then every blocker that needs reading in one more, never a read
  // per ticket. Either search failing leaves every record as it was, each key named as not read.
  const notRead = (why) => {
    for (const key of recs.keys()) console.error(`[facts] ${key}  blockers NOT READ: ${why}`);
    process.exit(1);
  };
  // The tracker priority rides the same search, so a priority changed since triage, and a record
  // triaged before priority was read, rank as the tracker has them now (spawn-order.mjs priorityRank).
  // Jira's own priority is among desk-jira's fields already; a custom field is asked for (candidates.mjs).
  const pField = priorityField();
  const links = recs.size ? searchIssues([...recs.keys()], ['issuelinks', 'parent', ...(pField === 'priority' ? [] : [pField])]) : { ok: true, issues: new Map() };
  if (!links.ok) notRead(links.why);
  const issues = links.issues;
  const wanted = [...new Set([...recs].flatMap(([key, { rec }]) => (issues.has(key) ? blockersToRead(rec, issues.get(key)) : [])))];
  const details = wanted.length ? searchIssues(wanted, ['resolution', 'resolutiondate', 'updated', ...(pField === 'priority' ? [] : [pField])]) : { ok: true, issues: new Map() };
  if (!details.ok) notRead(`their blockers' search failed: ${details.why}`);
  for (const [key, { path, rec }] of recs) {
    const issue = issues.get(key);
    if (!issue) { failed++; console.error(`[facts] ${key}  blockers NOT READ: not returned by the Jira search`); continue; }
    setBlockers(rec, issue, (k) => details.issues.get(k)?.fields);
    // A search that did not return the field leaves the recorded priority as it was.
    if (issue.fields && pField in issue.fields) rec.priority = asText(issue.fields[pField]);
    writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
    console.log(`[facts] ${key}  blocked by ${rec.blockers.map((b) => `${b.key} (${b.category})`).join(', ') || 'nothing'}${ownEpicNote(rec)}`);
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[2] === '--epic') {
  const kids = new Map();
  let failed = 0;
  for (const key of process.argv.slice(3)) {
    const path = join(stateDir(), 'triage', `${key}.json`);
    const kind = ticketKind(key);
    let rec;
    try { rec = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { failed++; console.error(`[facts] ${key}  epic NOT READ: no readable triage record at ${path}`); continue; }
    if (!kind.ok || kind.kind !== 'tracker') { failed++; console.error(`[facts] ${key}  epic NOT READ: not a tracker key`); continue; }
    let issue;
    try { issue = jira(['get', key]); } catch (e) { failed++; console.error(`[facts] ${key}  epic NOT READ: ${lastLine(e) || 'desk-jira get failed'}`); continue; }
    delete rec.epic_error;
    Object.assign(rec, epicOf(issue, kids));
    writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
    console.log(`[facts] ${key}  epic ${rec.epic?.key ?? 'none'}${rec.epic_error ? `  children NOT READ: ${rec.epic_error}` : ''}`);
  }
  process.exit(failed ? 1 : 0);
}

const key = process.argv[2];
const kind = ticketKind(key);
if (!kind.ok) { console.error(kind.error); process.exit(2); }
// --out <path>: the record to read and fill, in place of the triage record (triage-rules.mjs reads the
// facts before the model has written one).
const outAt = process.argv.indexOf('--out');
const path = outAt > 2 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(stateDir(), 'triage', `${key}.json`);
if (!existsSync(path)) { console.error(`no triage record at ${path}`); process.exit(1); }
const rec = JSON.parse(readFileSync(path, 'utf8'));
for (const f of ['blockers', 'own_epic_blockers', 'other_links', 'size', 'repository', 'labels', 'components', 'priority', 'priority_proposal', 'epic', 'epic_error', 'facts_error', 'links', 'lint', 'lint_error', 'design', 'design_error', 'raised_in']) delete rec[f];

const raised = (text) => { const r = raisedIn(text); if (r.length) rec.raised_in = r; };

// The design fact, read against the base a worker branches from, as origin has it where fetched.
function design(text) {
  try {
    const { root = process.cwd(), dir = null, ref = baseRef(root) } = designRoot();
    rec.design = designFact(text, { root, dir, ref, state: stateDir(), key, refs: refsFor(text, root, dir) });
  } catch (e) { rec.design_error = lastLine(e) || 'design not read'; }
}

const asSize = (v) => {
  const s = String((v && typeof v === 'object' ? v.value ?? v.name : v) ?? '').trim().toUpperCase();
  return SIZES.includes(s) ? s : null;
};
// A GitHub issue's label names, as the pass reads a tracker issue's (spawn-order.mjs isSweep): [] where
// they cannot be read.
const issueLabels = (n, repo) => {
  try {
    const names = JSON.parse(execFileSync('gh', ['issue', 'view', n, '--repo', repo, '--json', 'labels', '--jq', '[.labels[].name]'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    return Array.isArray(names) ? names.map(String) : [];
  } catch { return []; }
};

if (kind.kind !== 'tracker') {
  rec.links = 'n/a';
  // A GitHub issue's text is the issue; every other key that is not a tracker key has a ticket file.
  const file = join(stateDir(), 'tickets', `${key}.md`);
  let text = null;
  if (kind.kind === 'issue') {
    const n = key.replace(/^issue-/, '');
    const b = issueBody(n, ghRepo());
    if (b.why) rec.lint_error = b.why;
    else text = b.text;
    rec.labels = issueLabels(n, ghRepo());
  } else if (existsSync(file)) text = readFileSync(file, 'utf8');
  else rec.lint_error = `no ticket file at ${file}`;
  if (text !== null) { rec.lint = lintTicket({ key, text, wiki: false }, designRoot()); design(text); raised(text); }
} else {
  let issue = null;
  try {
    issue = jira(['get', key]);
  } catch (e) {
    rec.facts_error = lastLine(e) || 'desk-jira get failed';
  }
  if (issue) {
    const links = issue.fields?.issuelinks ?? [];
    setBlockers(rec, issue);
    rec.other_links = links.filter((l) => !/block/i.test(l.type?.name ?? '') && !/^relates$/i.test(l.type?.name ?? '')).length;
    const sizeField = sizeFieldOf(issue);
    const firstLine = String(issue.fields?.description ?? '').split('\n').find((l) => l.trim()) ?? '';
    rec.size = (sizeField && asSize(issue.fields?.[sizeField]))
      ?? asSize(SIZE_LINE.exec(firstLine)?.[1]);
    rec.repository = repositoryOf(issue);
    rec.labels = Array.isArray(issue.fields?.labels) ? issue.fields.labels.map(String) : [];
    // Its Jira components' names: the pass starts one naming desk's release, merge driver or health first
    // (spawn-order.mjs unblocksDesk).
    rec.components = Array.isArray(issue.fields?.components) ? issue.fields.components.map((c) => asText(c)).filter(Boolean) : [];
    // The tracker priority, from the field §4 Priority names (else Jira's own): the pass ranks it for
    // §3b "Queue order: priority" (spawn-order.mjs priorityRank). Unset is null.
    rec.priority = asText(issue.fields?.[priorityField()]);
    rec.priority_proposal = priorityProposal({ labels: rec.labels, description: issue.fields?.description }, proposalLabelPatterns());
    Object.assign(rec, epicOf(issue));
    design(issue.fields?.description);
    raised(issue.fields?.description);
    // Exit 1 with findings on stdout is a blocking finding, still a result; anything else is a lint
    // that did not run.
    try { rec.lint = jira(['lint', key]); }
    catch (e) {
      try { if (e.status !== 1) throw e; rec.lint = JSON.parse(e.stdout); }
      catch { rec.lint_error = lastLine(e) || 'desk-jira lint failed'; }
    }
  }
}

writeFileSync(path, `${JSON.stringify(rec, null, 2)}\n`);
const blocking = (rec.lint ?? []).filter((f) => f.severity === 'blocking').length;
console.log(`[facts] ${key}  ${rec.links === 'n/a' ? 'links n/a'
  : rec.facts_error ? `NOT READ: ${rec.facts_error}`
  : `blocked by ${rec.blockers.map((b) => b.key).join(', ') || 'nothing'}${ownEpicNote(rec)}  size ${rec.size ?? '-'}`}  ${rec.lint_error ? `lint NOT RUN: ${rec.lint_error}` : `lint ${blocking} blocking`}`);
