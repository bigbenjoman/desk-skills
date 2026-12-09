// A recorded answer that rules on a ticket's scope (it names a criterion, or says out of scope or a scope
// ruling: decisions-change.mjs settlesScope), written as a dated entry into the ticket's Decisions: the
// ticket file desk keeps ($DESK_STATE/tickets/<KEY>.md), and the tracker's copy where config §3 lets desk
// edit it (a GitHub issue's body under gh-issue-edit, a Jira description under jira-edit), read back
// after the write. answer.mjs writes it when the person answers; the pass writes it for a worker whose
// park asks only for that entry, then requeues it (pass.mjs settleDecisionsAsk). DS-1238.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerEntry, criteriaNamed, withDecisions } from './decisions-change.mjs';

const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status}`;
const spawn = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, maxBuffer: 16 << 20 });
// The entry's words without its bullet, which is what a read-back looks for.
const words = (entry) => entry.replace(/^[-*]\s+/, '');

// A park whose question asks only to add a Decisions entry: one question, asking to add, append, record
// or write something into the Decisions ("May I add the 2 Dec scope ruling to issue #1920 as a dated
// Decisions entry?").
export function asksDecisionsEntry(question) {
  const q = String(question ?? '');
  return (q.match(/\?/g) ?? []).length <= 1 && /\b(?:add|append|record|write|put)\b[^?]*\bDecisions\b/i.test(q);
}

// Whether a park asks for the Decisions entry of `ruling` (the person's kept ruling, {text, at}): it asks
// only for an entry (asksDecisionsEntry), about the person's ruling (it names criteria, or says ruling),
// and every criterion it names is one the ruling names. A park asking to record a scope call of the
// worker's own ("May I record that the PDF export is out of scope?") or a criterion the ruling never
// ruled on is the person's. The pass also uses the ruling up on the first park after it (pass.mjs
// settleDecisionsAsk), so it never settles a later one.
export function asksForRuling(question, ruling) {
  const q = String(question ?? '');
  if (!ruling?.text || !asksDecisionsEntry(q)) return false;
  const named = criteriaNamed(q);
  if (!named.length) return /\bruling\b/i.test(q);
  const ruled = new Set(criteriaNamed(ruling.text));
  return named.every((c) => ruled.has(c));
}

// The §3 row that lets desk edit a ticket of `kind` in its tracker, or null where its text is desk's own
// ticket file alone: a GitHub issue (gh-issue-edit), a Jira ticket under §4 Tracker jira (jira-edit).
export function trackerRow(kind, tracker) {
  if (kind === 'issue') return 'gh-issue-edit';
  if (kind === 'tracker' && String(tracker ?? '').trim().toLowerCase() === 'jira') return 'jira-edit';
  return null;
}

// How the tracker's text is read and written: {read() -> {text}|{why}, write(file) -> {}|{why}, target, ext}.
function trackerIO(key, row, repo, run) {
  if (row === 'gh-issue-edit') {
    const n = key.replace(/^issue-/, '');
    return {
      target: `${repo}#${n}`,
      ext: 'md',
      read: () => { const r = run('gh', ['issue', 'view', n, '--repo', repo, '--json', 'body', '--jq', '.body']); return r.status === 0 ? { text: r.stdout ?? '' } : { why: `gh issue view failed (${lastLine(r)})` }; },
      write: (file) => { const r = run('gh', ['issue', 'edit', n, '--repo', repo, '--body-file', file]); return r.status === 0 ? {} : { why: `gh issue edit failed (${lastLine(r)})` }; },
    };
  }
  return {
    target: `Jira ${key}`,
    ext: 'wiki',
    read: () => {
      const r = run('desk-jira', ['get', key, '--json']);
      if (r.status !== 0) return { why: `desk-jira get failed (${lastLine(r)})` };
      try { return { text: JSON.parse(r.stdout)?.fields?.description ?? '' }; } catch { return { why: 'desk-jira get printed no JSON' }; }
    },
    write: (file) => { const r = run('desk-jira', ['edit', key, `description=@${file}`]); return r.status === 0 ? {} : { why: `desk-jira edit failed (${lastLine(r)})` }; },
  };
}

// Writes `entry` into the tracker's Decisions for ticket `key` and reads it back: -> {done, target, already?}
// or {done: false, why}. Only a row at `yes` writes: any other value (ask, no, blank) leaves it to the person.
export function trackerDecision({ key, row, entry, perm, repo, state, run = spawn }) {
  let p;
  try { p = perm(row); } catch (e) { return { done: false, why: `config §3 ${row} could not be read (${e.message})` }; }
  if (p !== 'yes') return { done: false, why: `config §3 ${row} is "${p ?? ''}", so desk may not edit it` };
  if (row === 'gh-issue-edit' && !repo) return { done: false, why: 'no GitHub repo is configured' };
  const io = trackerIO(key, row, repo, run);
  const now = io.read();
  if (now.why) return { done: false, why: now.why };
  if (String(now.text).includes(words(entry))) return { done: true, already: true, target: io.target };
  mkdirSync(join(state, 'decisions-edits'), { recursive: true });
  const file = join(state, 'decisions-edits', `${key}.${io.ext}`);
  writeFileSync(file, `${withDecisions(String(now.text).trimEnd(), [entry])}\n`);
  const w = io.write(file);
  if (w.why) return { done: false, why: w.why };
  const back = io.read();
  if (back.why) return { done: false, why: `written, but not read back: ${back.why}` };
  if (!String(back.text).includes(words(entry))) return { done: false, why: `written, but ${io.target} reads back without the entry` };
  return { done: true, target: io.target };
}

// The ruling `text` (given at `stamp`, by `who`) as a dated Decisions entry for `ticket`: in its ticket
// file where desk keeps one, and in its tracker where `row` names one (trackerRow). `keepRead(file,
// before)` runs after the ticket file is written, with its stat from before (answer.mjs keepIssueRead).
// -> {entry, file: 'written'|'already'|'missing'|'failed', fileWhy?, path, tracker: null|trackerDecision's}
// or null where the text settles no scope. `given`, where passed, is the entry itself, written whatever
// the text settles.
export function recordRuling({ ticket, state, text, stamp, who, row = null, perm, repo, run = spawn, keepRead = () => {}, given = null }) {
  const entry = given ?? answerEntry({ text, who, today: String(stamp).slice(0, 10) });
  if (!entry) return null;
  const path = join(state, 'tickets', `${ticket}.md`);
  let file = 'missing', fileWhy = null;
  if (existsSync(path)) {
    try {
      const old = readFileSync(path, 'utf8');
      if (old.includes(words(entry))) file = 'already';
      else {
        const before = statSync(path);
        writeFileSync(path, `${withDecisions(old.trimEnd(), [entry])}\n`);
        keepRead(path, before);
        file = 'written';
      }
    } catch (e) { file = 'failed'; fileWhy = e.message; }
  }
  const tracker = row ? trackerDecision({ key: ticket, row, entry, perm, repo, state, run }) : null;
  return { entry, file, fileWhy, path, tracker };
}

// Whether a recordRuling result has the entry everywhere it belongs: the tracker where it has a row (a
// row desk may not edit is the person's), else the ticket file.
export const rulingPlaced = (r) => !!r && (r.tracker ? r.tracker.done && r.file !== 'failed' : r.file === 'written' || r.file === 'already');
