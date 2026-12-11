// Which tickets' text (the PR's title or body, or desk's ticket comment) a person rewrote by hand, for
// the text-model lever's redo guardrail (levers-evaluate.mjs repoRows). Workers write as the person's
// own accounts, so an edit's author does not say who made it: a ticket was rewritten by hand where
// GitHub and Jira hold more rewrites of its text than its workers' logs do (rework.mjs stage7Of).
import { JIRA_KEY } from './digest.mjs';
import { jiraSearch, keySearch } from './jira-search.mjs';

const CHUNK = 10;
const OPENS = '<!-- desk-pr: body -->';
const ENDS = '<!-- desk-pr: end -->';

// What a person would reword in a PR body: desk's own section, without its tables, whose image cells
// desk's upload fills in, or whether a task item is ticked.
function wording(body) {
  const b = String(body ?? '');
  const from = b.indexOf(OPENS);
  const to = b.indexOf(ENDS);
  const own = from >= 0 && to > from ? b.slice(from + OPENS.length, to) : b;
  return own.split('\n').filter((l) => !/^\s*\|/.test(l)).map((l) => l.replace(/^(\s*[-*+]\s+)\[[ xX]\]/, '$1')).join(' ').replace(/\s+/g, ' ').trim();
}

// The times one PR's title or body was reworded, from GitHub's record of it. The body's record lists
// the body as opened first, and only once it has been edited; a bot's edits do not count.
function prRewrites(pr) {
  const bodies = [...(pr.userContentEdits?.nodes ?? [])].sort((a, b) => Date.parse(a.editedAt) - Date.parse(b.editedAt));
  const reworded = bodies.filter((e, i) => i > 0 && e.editor?.__typename === 'User' && wording(e.diff) !== wording(bodies[i - 1].diff));
  return reworded.length + (pr.timelineItems?.nodes ?? []).filter((e) => e.actor?.__typename === 'User').length;
}

// -> Map(PR number -> its rewrites), without a PR that could not be read. A query one of whose PRs is
// not found exits 1 and still answers for the others.
function readPrs(numbers, repo, gh) {
  const out = new Map();
  const [owner, name] = String(repo ?? '').split('/');
  if (!owner || !name) return out;
  for (let i = 0; i < numbers.length; i += CHUNK) {
    const part = numbers.slice(i, i + CHUNK);
    const asked = part.map((n) => `p${n}: pullRequest(number:${n}){userContentEdits(first:100){nodes{editedAt diff editor{__typename}}} timelineItems(first:100,itemTypes:[RENAMED_TITLE_EVENT]){nodes{... on RenamedTitleEvent{actor{__typename}}}}}`).join(' ');
    let found = null;
    try { found = JSON.parse(gh(['api', 'graphql', '-f', `query=query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${asked}}}`]).stdout)?.data?.repository; } catch { /* not read */ }
    for (const n of part) if (found?.[`p${n}`]) out.set(n, prRewrites(found[`p${n}`]));
  }
  return out;
}

// -> Map(key -> the desk comments on it edited since they were posted), empty where Jira cannot be read.
// A desk comment carries desk-ticket's `<KEY>/desk-ticket` marker, whose key Jira may turn into a link.
function readComments(keys, target, search) {
  const res = keySearch(keys.filter((k) => JIRA_KEY.test(k)), (jql, max) => search(target, jql, max, ['comment']));
  const edited = (i) => (i.fields?.comment?.comments ?? []).filter((c) => c.updated !== c.created && JSON.stringify(c.body ?? '').includes('/desk-ticket'));
  return new Map(res.ok ? [...res.issues].map(([key, i]) => [key, edited(i).length]) : []);
}

// The keys among `tickets` ([{ key, pr, edits: { pr, comment } }], `edits` the rewrites its workers'
// logs hold) whose text a person rewrote by hand. One whose record cannot be read is not among them.
// `target` is where the repo's Jira is asked (digest.mjs jiraTarget), one with a `why` not asked.
export function handRewritten(tickets, { repo, target, gh, search = jiraSearch }) {
  const prs = readPrs([...new Set(tickets.map((t) => t.pr).filter(Number.isInteger))], repo, gh);
  const comments = target.why ? new Map() : readComments(tickets.map((t) => t.key), target, search);
  return new Set(tickets.filter((t) => (prs.get(t.pr) ?? 0) > (t.edits?.pr ?? 0) || (comments.get(t.key) ?? 0) > (t.edits?.comment ?? 0)).map((t) => t.key));
}
