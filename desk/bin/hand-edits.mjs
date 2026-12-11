// Which tickets' text (the PR's title or body, or desk's ticket comment) a person rewrote by hand, for
// the text-model lever's redo guardrail (levers-evaluate.mjs repoRows). Workers write as the person's
// own accounts, so an edit's author does not say who made it: a ticket was rewritten by hand where
// GitHub and Jira hold more rewrites of its text than its workers' logs do (rework.mjs stage7Of).
import { spawnSync } from 'node:child_process';

const CHUNK = 10;
const JIRA_CHUNK = 50;
const TIMEOUT_MS = 60_000;
const OPENS = '<!-- desk-pr: body -->';
const ENDS = '<!-- desk-pr: end -->';

// What a person would reword in a PR body: desk's own section, without its tables, whose image cells
// desk's upload fills in.
function wording(body) {
  const b = String(body ?? '');
  const from = b.indexOf(OPENS);
  const to = b.indexOf(ENDS);
  const own = from >= 0 && to > from ? b.slice(from + OPENS.length, to) : b;
  return own.split('\n').filter((l) => !/^\s*\|/.test(l)).join(' ').replace(/\s+/g, ' ').trim();
}

// The times one PR's title or body was reworded, from GitHub's record of it. The body's record lists
// the body as opened first, and only once it has been edited; a bot's edits do not count.
function prRewrites(pr) {
  const bodies = [...(pr.userContentEdits?.nodes ?? [])].sort((a, b) => Date.parse(a.editedAt) - Date.parse(b.editedAt));
  const reworded = bodies.filter((e, i) => i > 0 && e.editor?.__typename === 'User' && wording(e.diff) !== wording(bodies[i - 1].diff));
  return reworded.length + (pr.timelineItems?.nodes ?? []).filter((e) => e.actor?.__typename === 'User').length;
}

const jiraRun = (args, cwd) => spawnSync('desk-jira', args, { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 << 20, cwd });
const parsed = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

// -> Map(PR number -> its rewrites), without a PR that could not be read.
function readPrs(numbers, repo, gh) {
  const out = new Map();
  const [owner, name] = String(repo ?? '').split('/');
  if (!owner || !name) return out;
  for (const part of chunks(numbers, CHUNK)) {
    const asked = part.map((n) => `p${n}: pullRequest(number:${n}){userContentEdits(first:100){nodes{editedAt diff editor{__typename}}} timelineItems(first:100,itemTypes:[RENAMED_TITLE_EVENT]){nodes{... on RenamedTitleEvent{actor{__typename}}}}}`).join(' ');
    const found = parsed(gh(['api', 'graphql', '-f', `query=query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${asked}}}`]))?.data?.repository;
    for (const n of part) if (found?.[`p${n}`]) out.set(n, prRewrites(found[`p${n}`]));
  }
  return out;
}

// -> Map(key -> the desk comments on it edited since they were posted), without a ticket that could not
// be read. A desk comment carries desk-ticket's `<KEY>/desk-ticket` marker.
function readComments(keys, jira) {
  const out = new Map();
  for (const part of chunks(keys, JIRA_CHUNK)) {
    const found = parsed(jira(['search', `key in (${part.join(', ')})`, String(JIRA_CHUNK), '--fields=comment', '--json']));
    for (const i of found?.issues ?? []) {
      const comments = i.fields?.comment?.comments;
      if (Array.isArray(comments)) out.set(i.key, comments.filter((c) => c.updated !== c.created && JSON.stringify(c.body ?? '').includes(`${i.key}/desk-ticket`)).length);
    }
  }
  return out;
}

// The keys among `tickets` ([{ key, pr, edits: { pr, comment } }], `edits` the rewrites its workers'
// logs hold) whose text a person rewrote by hand. One whose record cannot be read is not among them.
// `cwd` is the repo's checkout, whose Jira it asks; null where its tracker is not Jira, whose tickets
// desk leaves no comment on.
export function handRewritten(tickets, { repo, cwd, gh, jira = (args) => jiraRun(args, cwd) }) {
  const prs = readPrs([...new Set(tickets.map((t) => t.pr).filter(Number.isInteger))], repo, gh);
  const comments = cwd ? readComments(tickets.map((t) => t.key), jira) : new Map();
  return new Set(tickets.filter((t) => (prs.get(t.pr) ?? 0) > (t.edits?.pr ?? 0) || (comments.get(t.key) ?? 0) > (t.edits?.comment ?? 0)).map((t) => t.key));
}
