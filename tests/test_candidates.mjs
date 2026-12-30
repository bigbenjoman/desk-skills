// suite: candidates (what to admit into a free batch slot, checked against main before it is offered)
// layer: L2
// covers: desk/bin/candidates.mjs
// listCandidates with stubbed Jira, GitHub and git reads; slotLines' keeping between passes; admitRun's
// one admission a run with a stubbed admit, and desk-q's line for it; ownWaitLines' one needs-you item
// for the person's own ticket listed a day with nothing admitting it; the command with no Jira
// tracker. Scratch directories only.
import {
  addAsk,
  answerAsk,
  readAsks,
  removeAsk,
} from '../desk/bin/asks.mjs';
import {
  ADMIT_RETRY_MS,
  ADMIT_TRIES,
  CANDIDATES_EVERY_MS,
  OUTSIDE_WHY,
  OWN_GAP_MS,
  OWN_WAIT_MS,
  OWN_WAIT_PREFIX,
  admitCandidatesOn,
  admitRefusal,
  admitRun,
  areaOf,
  candidatesJqls,
  defaultDesign,
  defaultReads,
  designAskText,
  designAsker,
  designLinks,
  designOnly,
  leftOut,
  lintFlags,
  listCandidates,
  namedFiles,
  onMain,
  overlapOf,
  ownAssignee,
  ownWaitLines,
  ownWaitText,
  passPrs,
  personOf,
  priorityOf,
  rankOf,
  renderLines,
  settleSlotAsks,
  siblingsJql,
  slotAskLines,
  slotCandidatesOn,
  slotLines,
  slotOwn,
} from '../desk/bin/candidates.mjs';
import { askCovered } from '../desk/bin/covered.mjs';
import { repositoryOf } from '../desk/bin/desk-q-eta.mjs';
import { admitHead } from '../desk/bin/desk-q.mjs';
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const PRIORITY = ['customfield_10300', 'P0', 'P1', 'P2'];
const issue = (key, type, p, extra = {}) => ({ key, fields: { issuetype: { name: type }, summary: `${key} summary`, customfield_10300: p ? { value: p } : null, issuelinks: [], ...extra } });
const blockedBy = (key, category) => ({ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key, fields: { status: { statusCategory: { key: category } } } } });
const CLEAN = 'h2. Acceptance criteria\n* Given x, when y, then z\nh2. Design\nNo UI.';

// reads: every ticket's description, merged PRs and commits keyed by ticket, and the recent PRs. The
// search answers each priority tier's JQL with that tier's issues, one page of `max`.
// An issue's `assignee` is an account id; the search answers `assignee = currentUser()` as ME, and a
// search with no assignee clause, as Jira does, with every assignee.
const ME = 'acct-me';
function readsOf({ issues, desc = {}, prs = {}, commits = {}, recent = [], queued = [], liveEpics = [], open = [] }) {
  const calls = { search: [], recent: 0, openPrs: 0 };
  return {
    calls,
    search: (jql, max, fields) => {
      calls.search.push({ jql, max, fields });
      const tier = /cf\[10300\] = "([^"]+)"/.exec(jql)?.[1];
      const rest = /is EMPTY OR/.test(jql);
      const who = /assignee is EMPTY/.test(jql) ? null : /assignee = currentUser\(\)/.test(jql) ? ME : /assignee = "([^"]+)"/.exec(jql)?.[1];
      const hits = issues.filter((i) => who === undefined || (i.fields.assignee?.accountId ?? null) === who)
        .filter((i) => { const v = i.fields.customfield_10300?.value ?? null; return tier ? v === tier : rest ? !['P0', 'P1', 'P2'].includes(v) : true; });
      return { ok: true, issues: hits.slice(0, max), more: hits.length > max };
    },
    description: (k) => (k in desc ? { ok: true, text: desc[k] } : { ok: false, why: 'no such issue' }),
    mergedPrs: (k) => prs[k] ?? [],
    openPrs: () => { calls.openPrs++; return open; },
    commits: (k) => commits[k] ?? [],
    recent: () => { calls.recent++; return recent; },
    queued: () => new Set(queued),
    liveEpics: () => new Set(liveEpics),
  };
}
// The searches a listing made for unassigned tickets, after the person's own.
const unassigned = (r) => r.calls.search.filter((c) => /assignee is EMPTY/.test(c.jql));
const list = (reads) => listCandidates({ project: 'ACME', priority: PRIORITY, reads, now: Date.parse('2026-11-25T12:00:00Z') });

// AC1: unassigned, unstarted Bugs and self-contained Tasks, ranked by the repo's priority field.
const BASE = 'project = "ACME" AND issuetype in (Bug, Task) AND assignee is EMPTY AND statusCategory = "To Do"';
t('AC1 the searches ask for unassigned, unstarted Bugs and Tasks, a priority tier each, then the unset or unlisted by the field', candidatesJqls('ACME', priorityOf(PRIORITY)), [
  `${BASE} AND cf[10300] = "P0" ORDER BY created DESC`,
  `${BASE} AND cf[10300] = "P1" ORDER BY created DESC`,
  `${BASE} AND cf[10300] = "P2" ORDER BY created DESC`,
  `${BASE} AND (cf[10300] is EMPTY OR cf[10300] not in ("P0", "P1", "P2")) ORDER BY cf[10300] ASC, created DESC`,
]);
t('AC1 with no values listed, one search Jira orders by its own priority', candidatesJqls('ACME', priorityOf(['none'])), [`${BASE} ORDER BY priority DESC, created DESC`]);
t('AC1 with only a custom field named, one search ordered by its options', candidatesJqls('ACME', priorityOf(['customfield_10300'])), [`${BASE} ORDER BY cf[10300] ASC, created DESC`]);
t('AC1 a quote in a value is escaped', candidatesJqls('ACME', priorityOf(['Must "now"']))[0], `${BASE} AND priority = "Must \\"now\\"" ORDER BY created DESC`);
t('AC1 a value written with its option id is searched and ranked by its name', priorityOf(['customfield_10207', 'P0=10089', 'P1=10090']), { field: 'customfield_10207', names: ['P0', 'P1'], order: ['p0', 'p1'] });
{
  const r = readsOf({
    issues: [issue('ACME-1', 'Task', 'P2'), issue('ACME-2', 'Bug', 'P0'), issue('ACME-3', 'Task', null), issue('ACME-4', 'Bug', 'P1')],
    desc: { 'ACME-1': CLEAN, 'ACME-2': CLEAN, 'ACME-3': CLEAN, 'ACME-4': CLEAN },
  });
  const got = list(r);
  t('AC1 ranked by §4 Priority\'s own order, an unset one last', got.offered.map((c) => c.key), ['ACME-2', 'ACME-4', 'ACME-1', 'ACME-3']);
  t('AC1 the priority field is asked for beside the links and parent', r.calls.search[0].fields, ['issuelinks', 'parent', 'created', 'updated', 'customfield_10300']);
}
{
  // The repo's own row form, option ids beside the names: P2s are searched and checked before any P4,
  // Bugs before Tasks within a priority, newest first.
  const P = ['customfield_10300', 'P0=1', 'P1=2', 'P2=3', 'P3=4', 'P4=5'];
  const at = (d) => ({ created: `2026-11-${d}T09:00:00.000+0000` });
  const issues = [issue('ACME-31', 'Task', 'P4', at(10)), issue('ACME-32', 'Task', 'P2', at(11)), issue('ACME-33', 'Bug', 'P4', at(12)),
    issue('ACME-34', 'Task', 'P2', at(20)), issue('ACME-35', 'Bug', 'P2', at(5)), issue('ACME-36', 'Bug', 'P2', at(15))];
  const r = readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) });
  const got = listCandidates({ project: 'ACME', priority: P, reads: r, checkMax: 4 });
  t('AC1 the P2s are checked before any P4', got.offered.map((c) => c.key), ['ACME-36', 'ACME-35', 'ACME-34', 'ACME-32']);
  t('AC3 Bugs before Tasks at one priority, each newest first', got.offered.map((c) => c.type), ['Bug', 'Bug', 'Task', 'Task']);
  t('AC1 a priority at option-id form ranks by its name', got.offered.map((c) => c.rank), [2, 2, 2, 2]);
  t('AC1 the P2 tier filled the list, so no P4 search ran', unassigned(r).map((c) => /cf\[10300\] = "([^"]+)"/.exec(c.jql)?.[1]), ['P0', 'P1', 'P2']);
}
{
  // Values the row does not list rank by their own text: P3 before P4, then Bugs, then newest, unset last.
  const at = (d) => ({ created: `2026-${d}T09:00:00.000+0000` });
  const issues = [issue('ACME-51', 'Task', 'P4', at('11-20')), issue('ACME-52', 'Task', 'P3', at('01-10')), issue('ACME-53', 'Bug', null, at('11-25')),
    issue('ACME-54', 'Task', 'P3', at('04-10')), issue('ACME-55', 'Bug', 'P4', at('02-10')), issue('ACME-56', 'Task', 'P2', at('03-10'))];
  const got = list(readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) }));
  t('AC1 P3 before P4 though the row lists neither, a Bug first in each, unset last', got.offered.map((c) => c.key), ['ACME-56', 'ACME-54', 'ACME-52', 'ACME-55', 'ACME-51', 'ACME-53']);
}

// AC2: a decision, or access, key or infrastructure work outside the repo, is left out naming the word.
{
  const say = (k, s, extra) => leftOut({ ...issue(k, 'Task', 'P2', extra), fields: { ...issue(k, 'Task', 'P2', extra).fields, summary: s } });
  t('AC2 a policy question is left out', say('ACME-40', 'Decide whether to adopt the new retention schedule'), 'a decision or work outside the repo ("Decide" in its summary)');
  t('AC2 a key rotation is left out', say('ACME-41', 'Rotate the licence key for the reporting service'), 'a decision or work outside the repo ("Rotate" in its summary)');
  t('AC2 a WAF rule is left out', say('ACME-42', 'Promote WAF rule 12 to block'), 'a decision or work outside the repo ("WAF" in its summary)');
  t('AC2 a label marks it too', say('ACME-43', 'Move the build cache', { labels: ['infra'] }), 'a decision or work outside the repo ("infra" in its label infra)');
  t('AC2 a Bug is left out the same way', leftOut({ key: 'ACME-44', fields: { issuetype: { name: 'Bug' }, summary: 'Staff lose access to reports after sign-in' } }), 'a decision or work outside the repo ("access" in its summary)');
  t('AC2 a word inside another word is not one', say('ACME-45', 'Accessibility of the infrared sensor page'), null);
  t('AC2 a should-we is left out', say('ACME-48', 'Should we drop Node 18?'), 'a decision or work outside the repo ("Should we" in its summary)');
  t('AC2 a key is left out', say('ACME-49', 'Issue a new Sentry key for staging'), 'a decision or work outside the repo ("key" in its summary)');
  t('AC2 an ops label marks it', say('ACME-50', 'Bump the runner image', { labels: ['devops-ci'] }), 'a decision or work outside the repo ("devops" in its label devops-ci)');
  t('AC2 a label or summary only containing those letters is not one', [say('ACME-57', 'Keyboard focus lost in modal', { labels: ['opsdashboard'] }), say('ACME-58', 'Show ops totals on the dashboard')], [null, null]);
  const tickets = [issue('ACME-46', 'Task', 'P2'), { ...issue('ACME-47', 'Task', 'P2'), fields: { ...issue('ACME-47', 'Task', 'P2').fields, summary: 'Should we adopt pnpm workspaces?' } }];
  const got = list(readsOf({ issues: tickets, desc: { 'ACME-46': CLEAN, 'ACME-47': CLEAN } }));
  t('VERIFY a policy-question Task is listed under left out, not offered', [got.offered.map((c) => c.key), renderLines(got, { project: 'ACME' }).find((l) => l.startsWith('left out'))],
    [['ACME-46'], 'left out: ACME-47 (a decision or work outside the repo ("Should we" in its summary))']);
}

// DS-1545: an OUTSIDE word in the summary leaves out only a ticket naming no repo file and no Repository
// field naming this repo.
{
  const titled = (k, s, assignee = null) => ({ ...issue(k, 'Task', 'P2'), fields: { ...issue(k, 'Task', 'P2').fields, summary: s, assignee: assignee ? { accountId: assignee } : null } });
  const tickets = [titled('SV-5570', '[Legal] Take ModSquad out of the privacy policy', ME), titled('SV-5571', 'Decide whether to adopt X', ME),
    titled('SV-5572', 'Remove the support team\'s access banner'), titled('SV-5573', 'Update the keys policy page'), titled('SV-5574', 'Rotate the policy keys')];
  const desc = {
    'SV-5570': `${CLEAN}\nh2. Files\n* packages/studia-web/src/content/legal/privacy-policy.tsx`,
    'SV-5571': CLEAN,
    'SV-5572': `${CLEAN}\nThe banner is in src/support/AccessBanner.tsx.`,
    'SV-5573': CLEAN,
    'SV-5574': `${CLEAN}\nSee docs/keys/rotation.md.`,
  };
  const fields = { 'SV-5570': 'studia-web', 'SV-5573': 'acme/studia-web', 'SV-5574': 'acme/other' };
  const base = readsOf({ issues: tickets, desc });
  const reads = { ...base, description: (k) => ({ ...base.description(k), repository: fields[k] ?? null }),
    repoFiles: () => ['packages/studia-web/src/content/legal/privacy-policy.tsx', 'src/support/AccessBanner.tsx'], ownRepo: (r) => /^(acme\/)?studia-web$/.test(r) };
  const got = list(reads);
  t('DS-1545 AC3 SV-5570\'s shape (a privacy policy summary, repo files, a Repository field) is listed', got.offered.find((c) => c.key === 'SV-5570')?.own, true);
  t('DS-1545 AC3 "Decide whether to adopt X" with no repo files is still left out, marked for routing', got.left.find((l) => l.key === 'SV-5571'),
    { key: 'SV-5571', why: 'a decision or work outside the repo ("Decide" in its summary)', own: true, summary: 'Decide whether to adopt X' });
  t('DS-1545 AC1 a description naming a repo file is enough, a Repository field naming this repo alone too', ['SV-5572', 'SV-5573'].map((k) => got.offered.some((c) => c.key === k)), [true, true]);
  t('DS-1545 AC1 a file not in the repo and a Repository field naming another repo leave it out', got.left.find((l) => l.key === 'SV-5574')?.why, 'a decision or work outside the repo ("Rotate" in its summary)');
  const unread = list({ ...reads, repoFiles: () => null });
  t('DS-1545 with the repo\'s files unread, any file the description names counts', unread.left.map((l) => l.key), ['SV-5571']);
  const once = [];
  list({ ...reads, description: (k) => { once.push(k); return reads.description(k); } });
  t('DS-1545 a description read for the word is not read again for the offer', once.filter((k) => k === 'SV-5570').length, 1);
  const named = (v) => ({ names: { customfield_1: 'Repository ' }, fields: { customfield_1: v } });
  t('DS-1545 the Repository field is read by its name, a select or a multi-select as text, empty or absent as null',
    [repositoryOf(named({ value: 'studia-web' })), repositoryOf(named([{ value: 'a' }, { name: 'b' }])), repositoryOf(named([])), repositoryOf({ names: {}, fields: {} })],
    ['studia-web', 'a, b', null, null]);
}
t('AC1 a row naming no field ranks Jira\'s own priority by its own names', rankOf({ fields: { priority: { name: 'High' } } }, priorityOf(['none'])), 1);
t('AC1 the field is read from the row', priorityOf(PRIORITY), { field: 'customfield_10300', names: ['P0', 'P1', 'P2'], order: ['p0', 'p1', 'p2'] });
t('AC1 a Task with an open blocker is left out', leftOut(issue('ACME-5', 'Task', 'P1', { issuelinks: [blockedBy('ACME-9', 'indeterminate')] })), 'blocked by ACME-9');
t('AC1 one whose blocker is done is self-contained', leftOut(issue('ACME-5', 'Task', 'P1', { issuelinks: [blockedBy('ACME-9', 'done')] })), null);
t('AC1 a Task under an epic with a running feature batch is left out',
  leftOut(issue('ACME-6', 'Task', 'P1', { parent: { key: 'ACME-50' } }), { liveEpics: new Set(['ACME-50']) }), 'a child of epic ACME-50, whose feature batch is running');
t('AC1 one under an epic with no live batch is self-contained', leftOut(issue('ACME-6', 'Task', 'P1', { parent: { key: 'ACME-50' } })), null);
t('AC1 a Bug is offered whatever its links', leftOut(issue('ACME-7', 'Bug', 'P1', { issuelinks: [blockedBy('ACME-9', 'new')] })), null);
t('AC1 a ticket already in a batch is left out', leftOut(issue('ACME-8', 'Bug', 'P1'), { queued: new Set(['ACME-8']) }), 'in a batch already');

// AC2: a key in a merged PR title or a commit on the default branch is already on main, and not offered.
{
  const r = readsOf({
    issues: [issue('ACME-10', 'Bug', 'P0'), issue('ACME-11', 'Task', 'P1'), issue('ACME-12', 'Task', 'P2'), issue('ACME-13', 'Bug', 'P2')],
    desc: { 'ACME-10': CLEAN, 'ACME-11': CLEAN, 'ACME-12': CLEAN, 'ACME-13': CLEAN },
    prs: { 'ACME-10': [{ number: 98, title: 'fix(login): ACME-10 redirect after sign-in', headRefName: 'fix/ACME-10-redirect' }],
      'ACME-13': [{ number: 77, title: 'fix: ACME-130 something else', headRefName: 'fix/ACME-130' }] },
    commits: { 'ACME-11': [{ sha: 'abc1234', subject: 'Merge pull request #105 from acme/feat/ACME-11-tidy' }],
      'ACME-12': [{ sha: 'def5678', subject: 'feat: ACME-12 direct to main' }] },
  });
  const got = list(r);
  t('AC2 a merged PR naming the key, a merge commit naming it and a bare commit are on main', got.onMain.map((c) => [c.key, c.pr ?? c.commit]), [['ACME-10', 98], ['ACME-11', 105], ['ACME-12', 'def5678']]);
  t('AC2 and none of them is offered; a longer key is not this one', got.offered.map((c) => c.key), ['ACME-13']);
  const lines = renderLines(got, { project: 'ACME' });
  t('AC2 the listing says already on main (PR #n)', lines.filter((l) => l.includes('already on main')), ['  ACME-10  already on main (PR #98)', '  ACME-11  already on main (PR #105)', '  ACME-12  already on main (commit def5678)']);
}
t('AC2 a key inside another word is not named', onMain('ACME-1', { prs: [{ number: 1, title: 'XACME-1 and ACME-12' }] }), null);
// A commit that names a key only as where work moved to, or to point at, is not that key's.
{
  const split = [{ sha: '6722f7b95', subject: 'chore(merge-driver): #DS-1468 split the stuck-PR fix-try criterion to DS-1515' }];
  t('DS-1602 AC1 a commit naming a key after "to", behind its own key, does not land it', onMain('DS-1515', { commits: split }), null);
  t('DS-1602 AC1 that commit still lands its own key', onMain('DS-1468', { commits: split }), { commit: '6722f7b95' });
  t('DS-1602 AC1 a key after "to", "see" or "split" with no key before it is cited, not landed',
    ['chore: move the criterion to DS-1515', 'docs: tidy the notes, see #DS-1515', 'chore: split DS-1515 out'].map((subject) => onMain('DS-1515', { commits: [{ sha: 'a1', subject }] })), [null, null, null]);
  t('DS-1602 AC1 a commit whose own key opens its subject lands it', onMain('DS-1515', { commits: [{ sha: 'b2', subject: 'fix(DS-1515): stuck PRs get fix tries' }] }), { commit: 'b2' });
  t('DS-1602 AC2 a merged PR whose title carries the key still lands it',
    onMain('DS-1515', { prs: [{ number: 2600, title: 'fix: #DS-1515 stuck PRs get fix tries', headRefName: 'fix/stuck-prs' }], commits: split }), { pr: 2600 });
}
{
  const r = readsOf({ issues: [issue('ACME-14', 'Bug', 'P0')], desc: { 'ACME-14': CLEAN } });
  r.mergedPrs = () => null;
  t('AC2 an unread GitHub is said, not taken as not on main', list(r).offered[0].flags, ['not checked against merged PRs: it could not be read']);
}

// AC3: no Acceptance criteria or no Design section is said, as triage's lint reads them.
const NO_DESIGN = 'no Design section (no design link or "No UI." line)';
t('AC3 wiki headings', lintFlags(CLEAN), []);
t('AC3 markdown headings', lintFlags('## Acceptance criteria\n- AC1\n## Design\nNo UI.'), []);
t('AC3 neither section', lintFlags('h2. Problem\nIt breaks.'), ['no Acceptance criteria', NO_DESIGN]);
t('AC3 the words in prose are not a section', lintFlags('The design has no acceptance criteria yet.'), ['no Acceptance criteria', NO_DESIGN]);
t('AC3 an empty criteria section is no criteria', lintFlags('h2. Acceptance criteria\n\nh2. Design\nNo UI.'), ['no Acceptance criteria']);
t('AC3 a Design section with no link and no "No UI." is said', lintFlags('h2. Acceptance criteria\n* AC1\nh2. Design\nTo follow.'), [NO_DESIGN]);
t('AC3 a Figma link anywhere is a design, as lint takes it', lintFlags('h2. Acceptance criteria\n* AC1\nSee https://www.figma.com/file/abc/x'), []);
t('DS-2090 AC1 an open decision, said once however many, and a criterion no worker can do are said too',
  [lintFlags(`${CLEAN}\nh2. Notes\nColour TBD.\nSize TBD.`), lintFlags('h2. Acceptance criteria\n* AC1: Given x, when y, then the operator signs off\nh2. Design\nNo UI.')],
  [['an open decision or question in its text'], ['a criterion no worker can do in its branch']]);

// AC4: a named file a PR merged in the last 7 days changed names that PR.
t('AC4 the files a description names', [...namedFiles('Fix `desk/bin/pass.mjs` and intake.mjs; see https://example.com/a/b.html and v1.2 notes.')], ['desk/bin/pass.mjs', 'intake.mjs']);
t('AC4 a bare name matches it in any directory', overlapOf(new Set(['intake.mjs', 'desk/bin/pass.mjs']), [{ number: 7, files: [{ path: 'desk/bin/intake.mjs' }, { path: 'README.md' }] }, { number: 8, files: [{ path: 'docs/x.md' }] }]),
  [{ number: 7, files: ['desk/bin/intake.mjs'] }]);

// Verification: a ticket in a merged PR title is on main, one lacking ACs is flagged, a clean one is first.
{
  const r = readsOf({
    issues: [issue('ACME-20', 'Bug', 'P0'), issue('ACME-21', 'Bug', 'P0'), issue('ACME-22', 'Task', 'P1'), issue('ACME-23', 'Task', 'P2')],
    desc: { 'ACME-20': CLEAN, 'ACME-21': 'h2. Design\nNo UI.', 'ACME-22': `${CLEAN}\nTouches desk/bin/intake.mjs.`, 'ACME-23': CLEAN },
    prs: { 'ACME-20': [{ number: 300, title: 'fix: ACME-20 done already', headRefName: 'fix/ACME-20' }] },
    recent: [{ number: 310, files: [{ path: 'desk/bin/intake.mjs' }] }],
  });
  const got = list(r);
  t('VERIFY the clean one is offered first, then the flagged ones by priority', got.offered.map((c) => c.key), ['ACME-23', 'ACME-21', 'ACME-22']);
  t('VERIFY the one lacking ACs says so', got.offered.find((c) => c.key === 'ACME-21').flags, ['no Acceptance criteria']);
  t('VERIFY the overlapping one names the PR', got.offered.find((c) => c.key === 'ACME-22').overlap, [{ number: 310, files: ['desk/bin/intake.mjs'] }]);
  t('VERIFY the merged PRs are read once a listing', r.calls.recent, 1);
  const lines = renderLines(got, { project: 'ACME' });
  t('VERIFY the listing', lines, [
    'candidates for a free slot from ACME, by priority:',
    '  1. ACME-23  P2  Task  ACME-23 summary',
    '  2. ACME-21  P0  Bug  ACME-21 summary — no Acceptance criteria',
    '  3. ACME-22  P1  Task  ACME-22 summary — possible overlap with #310, merged in the last 7 days (desk/bin/intake.mjs)',
    'not offered:',
    '  ACME-20  already on main (PR #300)',
    'admit one with /desk-admit <KEY>; this list admits nothing',
  ]);
}
{
  const issues = Array.from({ length: 20 }, (_, i) => issue(`ACME-${100 + i}`, 'Bug', 'P1'));
  const r = readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) });
  const got = listCandidates({ project: 'ACME', priority: PRIORITY, reads: r, checkMax: 3 });
  t('only the first checkMax are checked, the rest counted, and no lower tier searched', [got.offered.length, got.unchecked, got.more, unassigned(r).length], [3, 17, true, 2]);
  t('the listing says so', renderLines(got, { project: 'ACME' }).at(-2), '3 checked, 17+ more not checked: a look checks 15 by priority, or up to 60 while none can start');
}
// Tickets that cannot start do not hide one below them that can.
{
  const T1 = '2026-11-20T10:00:00.000+0000';
  const T2 = '2026-11-24T10:00:00.000+0000';
  const NONE = 'h2. Problem\nIt breaks.';
  const many = (n, from, p, extra = {}) => Array.from({ length: n }, (_, i) => issue(`ACME-${from + i}`, 'Bug', p, { updated: T1, ...extra }));
  const keys = (l) => l.map((x) => x.key);
  // Counts every read a look makes, keeps what it finds unready for the next, and honours a search's `key not in`.
  const world = (issues, texts, over = {}) => {
    const w = { issues, texts, kept: {}, refusals: {}, over };
    w.look = (opts = {}) => {
      const r = readsOf({ issues: w.issues, ...w.over });
      const n = { get: [], prs: [], commits: [] };
      const search = r.search;
      const got = listCandidates({ project: 'ACME', priority: PRIORITY, now: Date.parse('2026-11-25T12:00:00Z'), ...opts, reads: { ...r,
        search: (jql, max, fields) => {
          const past = /key not in \(([^)]+)\)/.exec(jql)?.[1].split(', ') ?? [];
          const a = search(jql, 1e9, fields);
          const rest = a.issues.filter((i) => !past.includes(i.key));
          return { ok: true, issues: rest.slice(0, max), more: rest.length > max };
        },
        description: (k) => { n.get.push(k); return { ok: true, text: w.texts[k] ?? CLEAN, repository: null, fields: { updated: w.issues.find((i) => i.key === k).fields.updated } }; },
        mergedPrs: (k) => { n.prs.push(k); return r.mergedPrs(k); },
        commits: (k) => { n.commits.push(k); return r.commits(k); },
        unready: () => w.kept,
        keepUnready: (e) => { w.kept = JSON.parse(JSON.stringify(e)); },
        refusals: () => w.refusals } });
      return { got, n, searches: r.calls.search.length, clean: keys(got.offered.filter((c) => !c.flags.length && !c.blockers.length)) };
    };
    return w;
  };
  const bare = (issues) => Object.fromEntries(issues.map((i) => [i.key, NONE]));

  {
    const high = many(15, 500, 'P0');
    const w = world([...high, ...many(1, 600, 'P2')], bare(high));
    const a = w.look();
    t('DS-2090 AC1 15 higher-priority tickets that cannot start do not hide the one that can', [a.clean, a.got.offered.length], [['ACME-600'], 16]);
    const b = w.look();
    t('DS-2090 AC4 the next look reads none of the 15 again, and still offers the one, with their flags', [b.n.get, b.n.prs, b.clean, b.got.offered.at(-1).flags], [['ACME-600'], ['ACME-600'], ['ACME-600'], ['no Acceptance criteria', NO_DESIGN]]);
    w.issues = w.issues.map((i) => (i.key === 'ACME-503' ? { ...i, fields: { ...i.fields, updated: T2 } } : i));
    w.texts['ACME-503'] = CLEAN;
    const c = w.look();
    t('DS-2090 AC4 one edited since is read again, and as it can start now no lower tier is searched', [c.n.get, c.clean, c.got.more], [['ACME-503'], ['ACME-503'], true]);
    t('DS-2090 AC4 and forgotten once it has its sections', ['ACME-503' in w.kept, 'ACME-504' in w.kept], [false, true]);
  }
  {
    const all = many(150, 700, 'P1');
    const w = world(all, bare(all));
    const a = w.look();
    t('DS-2090 AC2 with nothing to start a look stops at 60 tickets read', [a.n.get.length, a.n.prs.length, a.n.commits.length, a.got.checked, a.got.unchecked, a.got.more, a.clean], [60, 60, 60, 60, 40, true, []]);
    const lines = renderLines(a.got, { project: 'ACME' });
    t('DS-2090 AC2 it says how many it checked and how many it did not', lines.at(-2), '60 checked, 40+ more not checked: a look checks 15 by priority, or up to 60 while none can start');
    t('DS-2090 the first 15 that cannot start are listed, the rest named on one line', [a.got.offered.length, a.got.unready.length, lines.filter((l) => l.startsWith('45 more not ready: ACME-')).length], [15, 45, 1]);
    const b = w.look();
    t('DS-2090 AC4 the next look moves on, past the tier\'s first page', [b.n.get.length, b.n.get.some((k) => a.n.get.includes(k)), b.got.checked, b.got.skipped], [60, false, 60, 60]);
    const c = w.look();
    t('DS-2090 AC4 and the one after reads what is left', [c.n.get.length, c.got.skipped, c.got.unchecked, c.got.more], [30, 120, 0, false]);
    t('DS-2090 AC4 a look with all of them known reads none', w.look().n.get, []);
  }
  {
    const w = world([...many(20, 900, 'P0'), ...many(5, 930, 'P1')], {});
    const a = w.look();
    t('DS-2090 AC3 with 15 that can start a look reads 15 and searches no lower tier', [a.n.get.length, a.n.prs.length, a.n.commits.length, a.searches, a.clean.length], [15, 15, 15, 5, 15]);
    // Of 20, the first cannot start: still 15 reads.
    w.texts['ACME-900'] = NONE;
    t('DS-2090 AC3 nor does one among them that cannot start add a read', [w.look().n.get.length, w.look().n.get.length], [15, 15]);
  }
  {
    // An open blocker is judged from the search, each look; the ticket is not read, nor remembered.
    const blocked = many(15, 940, 'P0', { issuelinks: [blockedBy('ACME-9', 'new')] });
    const w = world([...blocked, ...many(1, 960, 'P2')], {});
    const a = w.look();
    t('DS-2090 blocked Bugs are passed over unread, and said to be blocked', [a.n.get, a.clean, w.kept, renderLines(a.got, { project: 'ACME' }).filter((l) => l.endsWith('— blocked by ACME-9')).length], [['ACME-960'], ['ACME-960'], {}, 15]);
    w.issues = w.issues.map((i) => (i.key === 'ACME-940' ? { ...i, fields: { ...i.fields, issuelinks: [blockedBy('ACME-9', 'done')] } } : i));
    t('DS-2090 one whose blocker is done is read, though unedited', w.look().n.get, ['ACME-940']);
  }
  {
    // An open decision keeps a ticket from starting as a missing section does.
    const high = many(15, 1200, 'P0');
    const w = world([...high, ...many(1, 1220, 'P2')], Object.fromEntries(high.map((i) => [i.key, `${CLEAN}\nh2. Notes\nColour TBD.`])));
    t('DS-2090 AC1 15 with an open decision do not hide the one that can start', w.look().clean, ['ACME-1220']);
    t('DS-2090 AC4 nor are they read again', w.look().n.get, ['ACME-1220']);
  }
  {
    // With the open or merged PRs unread every ticket is flagged, so reading on would find none.
    const all = many(40, 1300, 'P0');
    const blind = (over) => { const r = readsOf({ issues: all, desc: Object.fromEntries(all.map((i) => [i.key, CLEAN])) }); return list({ ...r, ...over }); };
    t('DS-2090 AC3 with the open or the merged PRs unread a look still reads 15',
      [blind({ openPrs: () => null }), blind({ mergedPrs: () => null })].map((g) => [g.checked, g.unchecked]), [[15, 25], [15, 25]]);
  }
  {
    // A failed read is no finding of the ticket's own text.
    const w = world(many(1, 970, 'P0'), {});
    const r = readsOf({ issues: w.issues });
    let kept = null;
    list({ ...r, keepUnready: (e) => { kept = e; } });
    t('DS-2090 a failed read is not remembered', kept, {});
  }
  {
    // Those the free-slot admit refused cannot start either.
    const high = many(15, 1000, 'P0');
    const w = world([...high, ...many(1, 1020, 'P2')], {});
    w.refusals = { passed: Object.fromEntries(high.map((i) => [i.key, { at: '2026-11-25T01:00:00Z', why: 'open questions' }])) };
    const a = w.look();
    t('DS-2090 AC1 15 the admit refused in the last day do not hide the one that can start', [a.n.get, a.clean], [['ACME-1020'], ['ACME-1020']]);
    w.refusals = { refused: new Set(keys(high)) };
    t('DS-2090 AC1 nor do 15 the last run\'s checks refused', w.look().clean.includes('ACME-1020'), true);
  }
  {
    // Worded as outside work, with no file and no Repository field: read once, until edited.
    const outside = many(15, 1100, 'P0').map((i) => ({ ...i, fields: { ...i.fields, summary: 'Decide the retention period' } }));
    const w = world([...outside, ...many(1, 1120, 'P2')], {});
    const a = w.look();
    const b = w.look();
    t('DS-2090 AC4 tickets left out as outside work are not read again either', [a.n.get.length, b.n.get, b.got.left.length, b.clean], [16, ['ACME-1120'], 15, ['ACME-1120']]);
    const named = [{ ...outside[0], key: 'ACME-1130' }];
    const v = world(named, { 'ACME-1130': `${NONE}\nSee src/a.ts.` });
    const first = v.look();
    const second = v.look();
    t('DS-2090 AC4 nor is one that is repo work but lacks its sections', [first.n.get.length > 0, second.n.get, keys(second.got.offered)], [true, [], ['ACME-1130']]);
  }
}
{
  // The real reads keep what a look found in the state folder, and nothing on a dry pass; a kept admit run's refusals are read from it.
  const S = scratch('candidates-unready-');
  const old = process.env.DESK_AUTOPILOT_STATE;
  process.env.DESK_AUTOPILOT_STATE = S;
  const reads = (dry) => defaultReads({ repo: 'acme/widgets', root: S, base: 'main', dry });
  const entry = { 'ACME-1': { updated: '2026-11-20T10:00:00.000+0000', flags: ['no Acceptance criteria'] } };
  reads(true).keepUnready(entry);
  const dry = reads(false).unready();
  reads(false).keepUnready(entry);
  t('DS-2090 a dry look keeps nothing, a real one keeps what it found', [dry, reads(false).unready()], [{}, entry]);
  const now = Date.parse('2026-11-25T12:00:00Z');
  writeFileSync(join(S, 'candidate-admit.json'), JSON.stringify({ at: '2026-11-25T11:00:00Z', refused: [{ key: 'ACME-2', why: 'x', clean: true }, { key: 'ACME-3', why: 'limit', retry: true }, { key: 'ACME-6', why: 'no Acceptance criteria' }],
    passed_over: { 'ACME-4': { at: '2026-11-25T11:00:00Z' }, 'ACME-5': { at: '2026-11-20T11:00:00Z' } } }));
  const f = reads(false).refusals(now);
  t('DS-2090 the last day\'s refusals are read, less one a usage limit stopped and one refused for a flag, which may be fixed since', [Object.keys(f.passed), [...f.refused]], [['ACME-4'], ['ACME-2']]);
  if (old === undefined) delete process.env.DESK_AUTOPILOT_STATE; else process.env.DESK_AUTOPILOT_STATE = old;
}
{
  // A backlog past a page: the first page of the top tier is read, not refused.
  const issues = Array.from({ length: 150 }, (_, i) => issue(`ACME-${200 + i}`, 'Bug', 'P0'));
  const r = readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) });
  const got = list(r);
  t('a tier past one page lists its first page', [got.ok, got.offered.length, got.offered[0].key, got.unchecked, got.more], [true, 15, 'ACME-200', 85, true]);
}
t('a failed search is said', renderLines(listCandidates({ project: 'ACME', priority: PRIORITY, reads: { ...readsOf({ issues: [] }), search: () => ({ ok: false, why: 'HTTP 401' }) } }), { project: 'ACME' }), ['no candidates: HTTP 401']);

// AC1's auto-fill: the pass's lines, kept between passes and read again once CANDIDATES_EVERY_MS has passed.
{
  const S = scratch('candidates-');
  let n = 0;
  const lst = () => { n++; return { lines: [`run ${n}`] }; };
  const now = Date.parse('2026-11-25T12:00:00Z');
  t('a first pass lists and keeps', slotLines({ state: S, now, list: lst }), ['free slot: run 1']);
  t('a pass before the interval reads the kept listing', slotLines({ state: S, now: now + CANDIDATES_EVERY_MS - 1, list: lst }), ['free slot: run 1']);
  t('one after it lists again', slotLines({ state: S, now: now + CANDIDATES_EVERY_MS, list: lst }), ['free slot: run 2']);
  t('a dry pass keeps nothing', [slotLines({ state: S, now: now + 3 * CANDIDATES_EVERY_MS, dry: true, list: lst }), JSON.parse(readFileSync(join(S, 'candidates.json'), 'utf8')).lines], [['free slot: run 3'], ['run 2']]);
  t('the row is on only at on', ['on', 'ON', 'off', '', null, 'TODO'].map((v) => slotCandidatesOn(v)), [true, true, false, false, false, false]);
}

// #1484: the person's own unstarted assigned tickets come first, then the unassigned ones.
const mine = (key, type, p, who = ME) => issue(key, type, p, { assignee: { accountId: who } });
const OWN = 'project = "ACME" AND issuetype in (Bug, Task) AND assignee = "acct-1" AND statusCategory = "To Do"';
t('#1484 AC1 the own searches ask for the §1 account id, a priority tier each', candidatesJqls('ACME', priorityOf(PRIORITY), ownAssignee('acct-1')), [
  `${OWN} AND cf[10300] = "P0" ORDER BY created DESC`,
  `${OWN} AND cf[10300] = "P1" ORDER BY created DESC`,
  `${OWN} AND cf[10300] = "P2" ORDER BY created DESC`,
  `${OWN} AND (cf[10300] is EMPTY OR cf[10300] not in ("P0", "P1", "P2")) ORDER BY cf[10300] ASC, created DESC`,
]);
t('#1484 AC1 with no account id, the signed-in Jira user', ownAssignee(null), 'assignee = currentUser()');
{
  // More of the person's own than a page: the top tier is read first, so an older P0 is not lost behind newer P2s.
  const at = (d) => ({ created: `2026-11-${String(d).padStart(2, '0')}T09:00:00.000+0000`, assignee: { accountId: ME } });
  // The fake reads in array order, so the P0 sits after a page of P2s, as a created-ordered search would hold it.
  const issues = [...Array.from({ length: 120 }, (_, i) => issue(`ACME-${300 + i}`, 'Task', 'P2', at(20))), issue('ACME-80', 'Bug', 'P0', at(1))];
  const got = list(readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) }));
  t('#1484 AC1 an older P0 of the person\'s own comes first past a page of P2s', [got.offered[0].key, got.more], ['ACME-80', true]);
}
t('#1484 AC1 the §1 row read as the person, none and TODO as unset', ['712020:0d2c', 'none', 'TODO', '', null].map((v) => personOf(v)), ['712020:0d2c', null, null, null, null]);
{
  const issues = [issue('ACME-60', 'Bug', 'P0'), mine('ACME-61', 'Task', 'P2'), mine('ACME-62', 'Bug', 'P1'), mine('ACME-63', 'Task', 'P0'),
    mine('ACME-64', 'Task', 'P0', 'acct-someone-else'), issue('ACME-65', 'Task', 'P1')];
  const r = readsOf({ issues, desc: { ...Object.fromEntries(issues.map((x) => [x.key, CLEAN])), 'ACME-62': 'h2. Design\nNo UI.' },
    open: [{ number: 400, title: 'feat: something', headRefName: 'feat/ACME-63-started', author: { login: 'mousedown' } }] });
  const got = list(r);
  t('#1484 AC1 the person\'s own come first, in priority order, a flagged one too, then the unassigned', got.offered.map((c) => [c.key, c.own]),
    [['ACME-62', true], ['ACME-61', true], ['ACME-60', false], ['ACME-65', false]]);
  t('#1484 AC1 one someone else\'s open PR names is started, so left out', got.left, [{ key: 'ACME-63', why: 'open PR #400 by mousedown' }]);
  t('#1484 AC1 the open PRs are read once a listing', r.calls.openPrs, 1);
  t('#1484 AC2 a ticket assigned to someone else is neither searched for nor offered', [r.calls.search.some((c) => c.jql.includes('acct-someone-else')), got.offered.some((c) => c.key === 'ACME-64'), got.left.some((l) => l.key === 'ACME-64')], [false, false, false]);
  t('#1484 VERIFY the listing names them first, as ready to admit', renderLines(got, { project: 'ACME' }), [
    'your unstarted assigned tickets in ACME, ready to admit:',
    '  1. ACME-62  P1  Bug  ACME-62 summary — no Acceptance criteria',
    '  2. ACME-61  P2  Task  ACME-61 summary',
    'candidates for a free slot from ACME, by priority:',
    '  3. ACME-60  P0  Bug  ACME-60 summary',
    '  4. ACME-65  P1  Task  ACME-65 summary',
    'left out: ACME-63 (open PR #400 by mousedown)',
    'admit one with /desk-admit <KEY>; this list admits nothing',
  ]);
  const only = listCandidates({ project: 'ACME', priority: PRIORITY, reads: readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])) }), ownOnly: true });
  t('#1484 AC3 own only lists the person\'s own and searches nothing else', [only.offered.map((c) => c.key), renderLines(only, { project: 'ACME' })[0]], [['ACME-63', 'ACME-62', 'ACME-61'], 'your unstarted assigned tickets in ACME, ready to admit:']);
  t('#1484 AC3 own only with none of the person\'s own says nothing', renderLines(listCandidates({ project: 'ACME', priority: PRIORITY, reads: readsOf({ issues: [issue('ACME-66', 'Bug', 'P0')] }), ownOnly: true }), { project: 'ACME' }), []);
  const failed = (ownOnly) => renderLines(listCandidates({ project: 'ACME', priority: PRIORITY, reads: { ...readsOf({ issues: [] }), search: () => ({ ok: false, why: 'HTTP 401' }) }, ownOnly }), { project: 'ACME' });
  t('#1484 AC3 own only says nothing of a failed search either; the whole list says it', [failed(true), failed(false)], [[], ['no candidates: HTTP 401']]);
  const unread = readsOf({ issues: [mine('ACME-67', 'Bug', 'P0')], desc: { 'ACME-67': CLEAN } });
  unread.openPrs = () => null;
  t('#1484 AC1 unread open PRs are said, not taken as none', list(unread).offered[0].flags, ['not checked for an open PR: the open PRs could not be read']);
  t('#1484 the unassigned heading says when only the person\'s own are offered', renderLines(list(readsOf({ issues: [mine('ACME-68', 'Bug', 'P0')], desc: { 'ACME-68': CLEAN } })), { project: 'ACME' })[2], 'no unassigned candidates for a free slot from ACME');
}
{
  // DS-1386: the person's own child of an epic whose feature batch is live, and not in it, is offered
  // for the free-slot admit, which places it into that batch (intake.mjs admit); one already in it, or
  // not the person's, is left out as before.
  const kid = (key, who = ME) => issue(key, 'Task', 'P1', { parent: { key: 'SV-4153' }, ...(who ? { assignee: { accountId: who } } : {}) });
  t('DS-1386 AC1 the person\'s own child of a live epic is a candidate', leftOut(kid('SV-4159'), { liveEpics: new Set(['SV-4153']) }, { own: true }), null);
  t('DS-1386 AC2 one already in the feature batch is left out', leftOut(kid('SV-4159'), { queued: new Set(['SV-4159']), liveEpics: new Set(['SV-4153']) }, { own: true }), 'in a batch already');
  t('DS-1386 AC3 one not the person\'s is left out, as today', leftOut(kid('SV-4170', null), { liveEpics: new Set(['SV-4153']) }), 'a child of epic SV-4153, whose feature batch is running');
  const issues = [kid('SV-4159'), kid('SV-4161'), kid('SV-4162'), kid('SV-4170', null), kid('SV-4171', 'acct-someone-else')];
  const got = list(readsOf({ issues, desc: Object.fromEntries(issues.map((x) => [x.key, CLEAN])), liveEpics: ['SV-4153'], queued: ['SV-4162'] }));
  t('DS-1386 AC1 the person\'s own children not in the batch are offered, naming the epic, with no flag', got.offered.map((c) => [c.key, c.own, c.epic, c.flags]),
    [['SV-4159', true, 'SV-4153', []], ['SV-4161', true, 'SV-4153', []]]);
  t('DS-1386 AC2 AC3 the one in the batch and the unassigned one are left out; someone else\'s is never searched', got.left,
    [{ key: 'SV-4162', why: 'in a batch already' }, { key: 'SV-4170', why: 'a child of epic SV-4153, whose feature batch is running' }]);
  t('DS-1386 the listing says it joins the epic\'s feature batch', renderLines(got, { project: 'SV' }).find((l) => l.includes('SV-4161')),
    '  2. SV-4161  P1  Task  SV-4161 summary — joins epic SV-4153\'s feature batch');
  t('DS-1386 one whose epic has no live batch names no epic', list(readsOf({ issues: [kid('SV-4159')], desc: { 'SV-4159': CLEAN } })).offered.map((c) => c.epic ?? null), [null]);
}
{
  // #1501: an open PR naming a candidate's key, by anyone but §1 GitHub handle, leaves it out; the
  // person's own keeps it offered, flagged for the batch to adopt; closed PRs change nothing.
  const issues = [issue('ACME-70', 'Bug', 'P0'), issue('ACME-71', 'Bug', 'P1'), issue('ACME-72', 'Task', 'P1'), mine('ACME-73', 'Task', 'P2'), issue('ACME-74', 'Task', 'P2')];
  const desc = Object.fromEntries(issues.map((x) => [x.key, CLEAN]));
  const open = [
    { number: 3478, title: 'fix(auth-roles): ACME-70 tell a locked account why', headRefName: 'fix/acme-70-locked', isDraft: true, author: { login: 'mousedown' } },
    { number: 3480, title: 'fix: ACME-71 retry', headRefName: 'fix/ACME-71-retry', author: { login: 'Me-GH' } },
    { number: 3481, title: 'feat: unrelated', headRefName: 'feat/ACME-73-own', author: { login: 'me-gh' } },
    { number: 3482, title: 'fix: ACME-74 by me', headRefName: 'fix/ACME-74', author: { login: 'me-gh' } },
    { number: 3483, title: 'fix: ACME-74 by them', headRefName: 'fix/ACME-74-b', author: { login: 'someone' } },
  ];
  // ACME-72's only PR is closed without merging: the open list never holds it, and no merged PR names it.
  const r = readsOf({ issues, desc, open });
  const got = listCandidates({ project: 'ACME', priority: PRIORITY, handle: 'me-gh', reads: r, now: Date.parse('2026-11-26T12:00:00Z') });
  t('#1501 AC1 another author\'s open PR, draft or not, leaves it out naming the PR and its author', got.left,
    [{ key: 'ACME-70', why: 'open PR #3478 by mousedown' }, { key: 'ACME-74', why: 'open PR #3483 by someone' }]);
  t('#1501 AC2 the person\'s own open PR keeps it offered, flagged with the PR, own or unassigned', got.offered.map((c) => [c.key, c.flags, c.openPr ?? null]),
    [['ACME-73', ['open PR #3481'], 3481], ['ACME-72', [], null], ['ACME-71', ['open PR #3480'], 3480]]);
  t('#1501 AC3 one whose PRs are all closed unmerged is offered clean', got.offered.find((c) => c.key === 'ACME-72')?.flags, []);
  t('#1501 the open PRs are read once a listing', r.calls.openPrs, 1);
  t('#1501 VERIFY the listing names them', renderLines(got, { project: 'ACME' }).filter((l) => /ACME-7[01]/.test(l)), [
    '  3. ACME-71  P1  Bug  ACME-71 summary — open PR #3480; adopt it with node ~/.claude/desk/bin/queue.mjs adopt ACME-71 3480 --filed, not /desk-admit, which would open a second PR',
    'left out: ACME-70 (open PR #3478 by mousedown), ACME-74 (open PR #3483 by someone)',
  ]);
  t('#1501 AC2 the person\'s own flagged one is adopted on its PR, not admitted to a second', renderLines(got, { project: 'ACME' }).find((l) => l.includes('ACME-73')),
    '  1. ACME-73  P2  Task  ACME-73 summary — open PR #3481; adopt it with node ~/.claude/desk/bin/queue.mjs adopt ACME-73 3481 --filed, not /desk-admit, which would open a second PR');
  t('#1501 a clean one names no adopt command', renderLines(got, { project: 'ACME' }).find((l) => l.includes('ACME-72')).includes('adopt'), false);  const noHandle = listCandidates({ project: 'ACME', priority: PRIORITY, reads: readsOf({ issues, desc, open }) });
  t('#1501 with no GitHub handle every open PR is someone else\'s', noHandle.left.map((l) => l.key), ['ACME-73', 'ACME-70', 'ACME-71', 'ACME-74']);
  const unread = readsOf({ issues, desc });
  unread.openPrs = () => null;
  const blind = listCandidates({ project: 'ACME', priority: PRIORITY, handle: 'me-gh', reads: unread });
  t('#1501 AC4 with GitHub unread, each candidate is marked unchecked, not offered as clear', [blind.left, blind.offered.map((c) => c.flags.includes('not checked for an open PR: the open PRs could not be read'))],
    [[], [true, true, true, true, true]]);
}
{
  // AC3: the idle pass asks for the person's own alone with §3b "Propose candidates" off, and a kept
  // listing read the other way is read again.
  const S = scratch('candidates-own-');
  const asked = [];
  const lst = ({ ownOnly } = {}) => { asked.push(ownOnly); return { lines: [ownOnly ? 'yours' : 'all'] }; };
  const now = Date.parse('2026-11-26T12:00:00Z');
  t('#1484 AC3 the pass names the person\'s own with the row off', slotLines({ state: S, now, ownOnly: true, list: lst }), ['free slot: yours']);
  t('#1484 AC3 kept between passes', slotLines({ state: S, now: now + 1, ownOnly: true, list: lst }), ['free slot: yours']);
  t('#1484 AC3 the row turned on reads again', [slotLines({ state: S, now: now + 2, list: lst }), asked], [['free slot: all'], [true, false]]);
}

// #1710: the pass admits one checked candidate for a free slot.
{
  t('#1710 AC1 the admit row is off unless on', [admitCandidatesOn('on'), admitCandidatesOn('off'), admitCandidatesOn(''), admitCandidatesOn(undefined)], [true, false, false, false]);
  const cand = (key, extra = {}) => ({ key, own: false, flags: [], overlap: [], blockers: [], ...extra });
  const checks = (landed = {}, away = {}) => ({ landed: (k) => (k in landed ? landed[k] : true), elsewhere: (k) => away[k] ?? null });
  t('#1710 AC1 a clean candidate passes', admitRefusal(cand('ACME-1', { blockers: [{ key: 'ACME-9', category: 'done' }] }), 'main', checks()), null);
  t('#1710 AC1 one with no Acceptance criteria is refused', admitRefusal(cand('ACME-2', { flags: ['no Acceptance criteria'] }), 'main', checks()), 'no Acceptance criteria');
  t('#1710 AC1 a blocker not Done is refused', admitRefusal(cand('ACME-3', { blockers: [{ key: 'ACME-9', category: 'indeterminate' }] }), 'main', checks()), 'blocker ACME-9 is not Done');
  t('#1710 AC1 a Done blocker whose work is merged only into a feature branch is refused', admitRefusal(cand('ACME-4', { blockers: [{ key: 'ACME-9', category: 'done' }] }), 'main',
    checks({ 'ACME-9': false }, { 'ACME-9': { branch: 'feat/ACME-100-epic', state: 'none' } })), 'blocker ACME-9 is merged into feat/ACME-100-epic, not main');
  t('#1710 AC1 a blocker GitHub could not be read for is refused', admitRefusal(cand('ACME-5', { blockers: [{ key: 'ACME-9', category: 'done' }] }), 'main', checks({ 'ACME-9': null })),
    'whether blocker ACME-9 is on main could not be read');
  t('#1710 AC1 a PR naming it merged into a feature branch is refused', admitRefusal(cand('ACME-6'), 'main', checks({ 'ACME-6': false }, { 'ACME-6': { branch: 'feat/x', state: 'open' } })), 'a PR naming it is merged into feat/x, not main');
  t('#1710 AC1 one whose own PRs GitHub could not be read for is refused, not passed', admitRefusal(cand('ACME-8'), 'main', checks({ 'ACME-8': null })),
    'whether a PR naming it is on main could not be read');
  t('#1710 AC1 one not landed on the base, the branch unnamed, is refused', admitRefusal(cand('ACME-8'), 'main', checks({ 'ACME-8': false })), 'a PR naming it is not on main');
  t('#1710 AC1 a Done blocker not on the base, the branch unnamed, is refused', admitRefusal(cand('ACME-8', { blockers: [{ key: 'ACME-9', category: 'done' }] }), 'main', checks({ 'ACME-9': false })),
    'blocker ACME-9 is not on main');
  t('#1710 AC1 one whose feature branch already merged into the base passes', admitRefusal(cand('ACME-7'), 'main', checks({}, { 'ACME-7': { branch: 'feat/x', state: 'merged' } })), null);

  // admitRun: the listing's offered entries, the admit stubbed: it assigns an unassigned one at assign-self yes, as intake.mjs does.
  const now = Date.parse('2026-11-28T12:00:00Z');
  const runWith = (S, offered, { admitted = () => true, retry = () => false, stop = () => false, own = false, assignSelf = 'yes', at = now, dry = false, landed = {}, away = {}, on = true, design = null,
    deadline = null, clock = Date.now, onAdmit = () => {} } = {}) => {
    const calls = { admit: [], list: 0 };
    const lines = admitRun({ state: S, base: 'main', now: at, dry, assignSelf, on, checks: checks(landed, away), design, deadline, clock,
      list: () => { calls.list++; return { result: { ok: true, offered: offered.map((c) => ({ ...c, own: own || c.own })) } }; },
      admit: (k) => { calls.admit.push(k); onAdmit(k); return admitted(k) ? { admitted: true, assigned: assignSelf === 'yes' && !own }
        : retry(k) ? { admitted: false, retry: true, why: `not admitted ${k}: the usage limit` }
          : stop(k) ? { admitted: false, stop: true, why: `not admitted ${k}: triage failed` } : { admitted: false, why: `not admitted ${k}: open questions` }; } });
    return { lines, calls, kept: (() => { try { return JSON.parse(readFileSync(join(S, 'candidate-admit.json'), 'utf8')); } catch { return null; } })() };
  };
  {
    const S = scratch('candidates-admit-');
    const r = runWith(S, [cand('ACME-20', { flags: ['no Acceptance criteria'] }),
      cand('ACME-21', { blockers: [{ key: 'ACME-9', category: 'done' }] }), cand('ACME-22'), cand('ACME-23')],
    { landed: { 'ACME-9': false }, away: { 'ACME-9': { branch: 'feat/ACME-100-epic', state: 'none' } } });
    t('#1710 AC2 one clean candidate is admitted, the first in order, and assigned by the admit', [r.calls.admit, r.kept.admitted], [['ACME-22'], { key: 'ACME-22', note: 'assigned to you' }]);
    t('#1710 AC3 the pass says what it admitted and refused, with why', r.lines, [
      'free slot: admitted ACME-22 (assigned to you)',
      'free slot: refused ACME-20 (no Acceptance criteria), ACME-21 (blocker ACME-9 is merged into feat/ACME-100-epic, not main)',
    ]);
    t('#1710 AC3 the run is kept for desk-q', [r.kept.at, r.kept.admitted, r.kept.refused.map((x) => x.key)], ['2026-11-28T12:00:00.000Z', { key: 'ACME-22', note: 'assigned to you' }, ['ACME-20', 'ACME-21']]);
    t('DS-2090 a refusal is kept as clean only where the listing had nothing against the ticket', r.kept.refused.map((x) => x.clean ?? false), [false, true]);
    t('#1710 AC3 desk-q\'s repo screen shows the last run and its reasons', admitHead({ stateDir: S }, now + 5 * 60_000), [
      'free-slot admit 5m ago: admitted ACME-22 (assigned to you) · refused ACME-20 (no Acceptance criteria), ACME-21 (blocker ACME-9 is merged into feat/ACME-100-epic, not main)']);
    t('#1710 AC3 and nothing before a run', admitHead({ stateDir: scratch('candidates-admit-none-') }, now), []);
    const again = runWith(S, [cand('ACME-23')], { at: now + 60_000 });
    t('#1710 AC2 a second pass inside the interval reads and admits nothing', [again.lines, again.calls.list, again.calls.admit], [[], 0, []]);
  }
  {
    const S = scratch('candidates-admit-refused-');
    const r = runWith(S, [cand('ACME-30'), cand('ACME-31'), cand('ACME-32')], { admitted: (k) => k !== 'ACME-30' });
    t('DS-1704 AC1 a candidate the admit refuses does not stop the run: the next is tried and admitted', [r.calls.admit, r.kept.admitted, r.lines], [['ACME-30', 'ACME-31'], { key: 'ACME-31', note: 'assigned to you' },
      ['free slot: admitted ACME-31 (assigned to you)', 'free slot: refused ACME-30 (not admitted ACME-30: open questions)']]);
    t('DS-1704 AC1 the refused one is kept under refused with its reason, and passed over', [r.kept.refused, Object.keys(r.kept.passed_over), r.kept.why],
      [[{ key: 'ACME-30', why: 'not admitted ACME-30: open questions' }], ['ACME-30'], null]);
    const next = runWith(S, [cand('ACME-30'), cand('ACME-32')], { at: now + CANDIDATES_EVERY_MS });
    t('DS-1704 AC4 a run within ADMIT_RETRY_MS passes the refused one over, as before', next.calls.admit, ['ACME-32']);
    const day = runWith(S, [cand('ACME-30')], { at: now + 2 * CANDIDATES_EVERY_MS + ADMIT_RETRY_MS });
    t('#1710 after a day it is tried again', day.calls.admit, ['ACME-30']);
  }
  {
    const S = scratch('candidates-admit-all-refused-');
    const r = runWith(S, ['ACME-33', 'ACME-34', 'ACME-35', 'ACME-36', 'ACME-37'].map((k) => cand(k)), { admitted: () => false });
    t('DS-1704 AC2 with every candidate refused the run tries ADMIT_TRIES admits and stops, saying why', [ADMIT_TRIES, r.calls.admit, r.kept.admitted, r.lines.at(-1)],
      [3, ['ACME-33', 'ACME-34', 'ACME-35'], null, 'free slot: admitted nothing: the 3 candidates tried this run were refused, the most one run tries']);
    t('DS-1704 AC2 the three tried are passed over, the two untried are not', Object.keys(r.kept.passed_over), ['ACME-33', 'ACME-34', 'ACME-35']);
    const S2 = scratch('candidates-admit-two-refused-');
    const two = runWith(S2, [cand('ACME-38'), cand('ACME-39')], { admitted: () => false });
    t('DS-1704 AC2 fewer candidates than the cap: each is tried once, and the run says so', [two.calls.admit, two.lines.at(-1)],
      [['ACME-38', 'ACME-39'], 'free slot: admitted nothing: the 2 candidates tried this run were refused']);
  }
  {
    const S = scratch('candidates-admit-limit-');
    const r = runWith(S, [cand('ACME-45'), cand('ACME-46')], { admitted: () => false, retry: (k) => k === 'ACME-45' });
    t('DS-1704 AC3 a usage limit or service error stops the run at once, trying no other candidate', [r.calls.admit, r.lines], [['ACME-45'],
      ['free slot: refused ACME-45 (not admitted ACME-45: the usage limit)', 'free slot: admitted nothing: the admit of ACME-45 met a usage limit or a service error, so no other candidate was tried']]);
    t('DS-1704 AC3 and it is not passed over: the next run tries it again', [r.kept.passed_over, runWith(S, [cand('ACME-45')], { at: now + CANDIDATES_EVERY_MS }).calls.admit], [{}, ['ACME-45']]);
    const St = scratch('candidates-admit-triage-failed-');
    const tf = runWith(St, [cand('ACME-47'), cand('ACME-48')], { admitted: () => false, stop: (k) => k === 'ACME-47' });
    t('DS-1704 AC3 a failed triage stops the run, and is passed over so it cannot hold the next run', [tf.calls.admit, tf.lines.at(-1), Object.keys(tf.kept.passed_over)],
      [['ACME-47'], 'free slot: admitted nothing: the triage of ACME-47 failed, so no other candidate was tried', ['ACME-47']]);
  }
  {
    // A refused admit is kept before the next starts, and none after the first starts at the pass's deadline.
    const S = scratch('candidates-admit-deadline-');
    let seen = null;
    const r = runWith(S, [cand('ACME-80'), cand('ACME-81'), cand('ACME-82')], { admitted: () => false, deadline: 1000, clock: () => (seen ? 1000 : 0),
      onAdmit: (k) => { if (k === 'ACME-81') seen = JSON.parse(readFileSync(join(S, 'candidate-admit.json'), 'utf8')); } });
    t('DS-1704 the first refusal is kept before the second admit starts', Object.keys(seen.passed_over), ['ACME-80']);
    t('DS-1704 past the deadline no further admit starts, saying so', [r.calls.admit, r.lines.at(-1)],
      [['ACME-80', 'ACME-81'], 'free slot: admitted nothing: the 2 candidates tried this run were refused, and the pass has no time left for another admit']);
  }
  {
    const S = scratch('candidates-admit-assign-');
    t('#1710 AC2 with jira-assign-self not yes it is admitted unassigned, saying so', runWith(S, [cand('ACME-40')], { assignSelf: 'no' }).lines, ['free slot: admitted ACME-40 (not assigned: config §3 jira-assign-self is no)']);
    const Sa = scratch('candidates-admit-ask-');
    t('#1591 at jira-assign-self ask the unattended admit admits it unassigned, saying so', runWith(Sa, [cand('ACME-44')], { assignSelf: 'ask' }).lines, ['free slot: admitted ACME-44 (not assigned: config §3 jira-assign-self is ask)']);
    const S2 = scratch('candidates-admit-own-');
    const own = runWith(S2, [cand('ACME-41')], { own: true });
    t('#1710 AC2 the person\'s own is admitted with no assignment', own.lines, ['free slot: admitted ACME-41']);
    const S3 = scratch('candidates-admit-dry-');
    const dry = runWith(S3, [cand('ACME-42')], { dry: true });
    t('#1710 a dry run admits nothing and keeps nothing', [dry.calls.admit, dry.lines, dry.kept], [[], ['free slot: would admit ACME-42'], null]);
  }
  {
    // DS-1386: the supervisor's idle free-slot pass admits the person's own child of a live epic, through
    // the admit that places it into the epic's feature batch.
    // The entry listCandidates offers, so the case fails with the child left out or flagged.
    const S = scratch('candidates-admit-epic-child-');
    const kid = issue('SV-4159', 'Task', 'P1', { parent: { key: 'SV-4153' }, assignee: { accountId: ME } });
    const offered = list(readsOf({ issues: [kid], desc: { 'SV-4159': CLEAN }, liveEpics: ['SV-4153'] })).offered;
    const r = runWith(S, offered);
    t('DS-1386 AC1 the free-slot pass admits the person\'s own child of a live epic', [r.calls.admit, r.lines], [['SV-4159'], ['free slot: admitted SV-4159']]);
  }
  {
    const S = scratch('candidates-admit-off-');
    const off = runWith(S, [cand('ACME-50')], { on: false });
    t('#1710 AC4 with the row off nothing is listed, admitted or kept', [off.lines, off.calls, off.kept], [[], { admit: [], list: 0 }, null]);
  }
  {
    // DS-1613: a candidate refused only for its missing design link borrows one from a recent ticket in
    // the same area, written through a fake desk-jira, linted again and admitted; with none, needs-you
    // asks the designer (here the product owner) in that run.
    const S = scratch('candidates-design-');
    const J = join(S, 'jira');
    mkdirSync(J);
    mkdirSync(join(S, 'bin'));
    const log = join(S, 'desk-jira.log');
    writeFileSync(join(S, 'bin', 'desk-jira'), `#!/bin/sh
echo "$*" >> '${log}'
case "$1" in
  get) cat '${J}'/"$2".json ;;
  edit) for a in "$@"; do case "$a" in description=@*) cp "\${a#description=@}" '${J}'/"$2".edited.wiki ;; esac; done; echo "$2 updated: description" ;;
  lint) if grep -q figma.com '${J}'/"$2".edited.wiki 2>/dev/null; then echo '[]'; else echo '[{"severity":"blocking","rule":"design","message":"no design link"}]'; exit 1; fi ;;
esac
`, { mode: 0o755 });
    const FIGMA = 'https://www.figma.com/design/AbC123/Tutor-profiles?node-id=1-2';
    const NO_DESIGN = 'h2. Acceptance criteria\n* Given x, when y, then z\nh2. Build on\ndesk/bin/tutor.mjs';
    // The fixture project: the candidates, a sibling sharing the summary prefix that carries a Figma link,
    // a newer one sharing it with none, and one sharing nothing that has a link.
    const tickets = {
      'ACME-70': { summary: 'Tutor profiles: show the bio', description: NO_DESIGN },
      'ACME-71': { summary: 'Calendar: drag to move', description: NO_DESIGN.replace('tutor.mjs', 'calendar.mjs') },
      'ACME-61': { summary: 'Tutor profiles: sort reviews', description: 'h2. Design\nNo UI.', updated: '2026-11-27' },
      'ACME-60': { summary: 'Tutor profiles: photo upload', description: `h2. Design\n[Tutor profiles|${FIGMA}]`, updated: '2026-11-20' },
      'ACME-59': { summary: 'Billing: invoices', description: 'h2. Design\nhttps://www.figma.com/design/Zz9/Billing', updated: '2026-11-26' },
      'ACME-58': { summary: 'Calendar: week view', description: 'h2. Design\nNo UI.', updated: '2026-11-25' },
    };
    for (const [k, v] of Object.entries(tickets)) writeFileSync(join(J, `${k}.json`), JSON.stringify({ key: k, fields: { description: v.description } }));
    // The fake tracker's search: every other ticket, newest first, so the out-of-area ACME-59 and its link
    // are read before ACME-60 and only the code's own area check keeps it out.
    const jqls = [];
    const project = {
      description: (k) => (tickets[k] ? { ok: true, text: tickets[k].description, fields: {} } : { ok: false, why: 'no such issue' }),
      search: (jql) => {
        jqls.push(jql);
        const hits = Object.entries(tickets).filter(([k]) => !jql.includes(`key != ${k} `))
          .sort(([, a], [, b]) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
        return { ok: true, issues: hits.map(([key, v]) => ({ key, fields: { summary: v.summary } })), more: false };
      },
    };
    const asks = [];
    const design = (perm) => defaultDesign(S, now, { tracker: { project: 'ACME' }, reads: project, domainField: null, who: 'the product owner, Ben Lavender', perm: () => perm,
      ask: (text, key) => asks.push({ text, key }) });
    const offered = (key) => list(readsOf({ issues: [issue(key, 'Task', 'P1', { summary: tickets[key].summary })], desc: { [key]: tickets[key].description } })).offered;
    t('DS-1613 the candidate is offered flagged for its design link alone', offered('ACME-70').map((c) => c.flags), [['no Design section (no design link or "No UI." line)']]);
    t('DS-1613 the area is its summary prefix and the files its Build on names', areaOf(tickets['ACME-70'].summary, NO_DESIGN), { prefix: 'Tutor profiles', files: ['desk/bin/tutor.mjs'], domain: null });
    t('DS-1613 a Domain field is searched only where §4 Domain field is set', [siblingsJql('ACME', 'ACME-1', { prefix: null, files: [], domain: 'Tutors' }), siblingsJql('ACME', 'ACME-1', { prefix: null, files: [], domain: 'Tutors' }, 'customfield_10212')],
      [null, 'project = "ACME" AND key != ACME-1 AND updated >= -180d AND (cf[10212] = "Tutors") ORDER BY updated DESC']);
    t('DS-1613 a Claude Design link counts only in the Design section, a Figma one anywhere', [designLinks('see https://claude.ai/design/p/abc'), designLinks('h2. Design\nhttps://claude.ai/design/p/abc.'), designLinks(`h2. Goal\n[x|${FIGMA}]`)],
      [[], ['https://claude.ai/design/p/abc'], [FIGMA]]);
    t('DS-1613 the person asked is the designer, else the product owner', [designAsker((id) => ({ designer: 'none', 'product-owner': 'Ben Lavender (bigbenjoman)' })[id]), designAsker((id) => ({ designer: 'Muriel (mu)' })[id])],
      ['the product owner, Ben Lavender', 'the designer, Muriel']);

    const path = process.env.PATH;
    process.env.PATH = `${join(S, 'bin')}:${path}`;
    try {
      const r = runWith(S, offered('ACME-70'), { design: design('yes') });
      t('DS-1613 AC1 the search asks for recent tickets sharing its summary prefix or naming its Build on files', jqls[0],
        'project = "ACME" AND key != ACME-70 AND updated >= -180d AND (summary ~ "\\"Tutor profiles\\"" OR text ~ "\\"desk bin tutor.mjs\\"") ORDER BY updated DESC');
      const edited = readFileSync(join(J, 'ACME-70.edited.wiki'), 'utf8');
      t('DS-1613 AC1 the sibling\'s Figma link is written into a Design section naming its source ticket', [edited.includes(`h2. Design\n${FIGMA}\nTaken from ACME\\-60, a recent ticket in the same area (same summary prefix, "Tutor profiles").`), edited.startsWith(NO_DESIGN)], [true, true]);
      t('DS-1613 AC1 it is written under jira-edit with the block printed, linted again and admitted', [r.calls.admit, r.lines.includes('free slot: JIRA EDIT ACME-70 — posted'), r.lines.at(-1), asks],
        [['ACME-70'], true, 'free slot: admitted ACME-70 (design link taken from ACME-60; assigned to you)', []]);
      t('DS-1613 AC1 desk-jira got, edited and linted the candidate, reading no other ticket', readFileSync(log, 'utf8').trim().split('\n').map((l) => l.split(' ').slice(0, 2).join(' ')), ['get ACME-70', 'edit ACME-70', 'lint ACME-70']);

      const S2 = scratch('candidates-design-none-');
      const none = runWith(S2, offered('ACME-71'), { design: design('yes') });
      t('DS-1613 AC2 with no link in its area, one needs-you item asks for it in that run, naming who', [none.calls.admit, asks.map((a) => a.key), asks[0]?.text],
        [[], ['ACME-71'], 'ACME-71 (Calendar: drag to move) waits for a free slot with no design link, and no recent ticket in the same area has one. Ask the product owner, Ben Lavender for its Figma or Claude Design link and put it in its Design section, or write "No UI." there if nothing renders; the next free-slot run admits it.']);
      t('DS-1613 AC2 the pass says why it was refused and that it asked', none.lines, [
        'free slot: refused ACME-71 (no Design section (no design link or "No UI." line): none of the 1 recent ticket in its area read has one; asked the product owner, Ben Lavender on needs-you)',
        'free slot: admitted nothing: no candidate passed the checks']);
      const searched = jqls.length;
      const again = runWith(S2, offered('ACME-71'), { design: design('yes'), at: now + CANDIDATES_EVERY_MS });
      t('DS-1613 AC2 the next run neither searches nor asks again', [jqls.length - searched, asks.length, again.lines[0]], [0, 1, none.lines[0]]);

      const S4 = scratch('candidates-design-open-');
      asks.length = 0;
      const searchedBefore = jqls.length;
      // Edited after it was listed: listed with the open decision, it is not refused for its design alone.
      tickets['ACME-72'] = { summary: 'Tutor profiles: badges', description: NO_DESIGN };
      const listed = offered('ACME-72');
      tickets['ACME-72'].description = `${NO_DESIGN}\nh2. Notes\nBadge colours TBD`;
      t('DS-2090 one listed with an open decision is not refused for its design alone', designOnly(offered('ACME-72')[0]), false);
      const open = runWith(S4, listed, { design: design('yes') });
      t('DS-1613 a candidate that also lints blocking for an open decision is neither searched for nor asked about', [open.calls.admit, jqls.length - searchedBefore, asks.length, open.lines[0]],
        [[], 0, 0, 'free slot: refused ACME-72 (no Design section (no design link or "No UI." line): it also lints blocking for open-decision, which a design link does not settle)']);
      delete tickets['ACME-72'];

      const S3 = scratch('candidates-design-ask-');
      asks.length = 0;
      const wait = runWith(S3, offered('ACME-70'), { design: design('ask') });
      t('DS-1613 at jira-edit ask nothing is written: the block awaits approval and needs-you names the edit to run', [wait.calls.admit, wait.lines.includes('free slot: JIRA EDIT ACME-70 — awaiting approval'),
        asks.length, /Run DESK_STATE=\S+ desk-jira edit ACME-70 description=@\S+ACME-70\.wiki to write it/.test(asks[0]?.text ?? '')], [[], true, 1, true]);
    } finally { process.env.PATH = path; }
  }
}

// The command: no Jira tracker is exit 3, saying so.
{
  const S = scratch('candidates-cli-');
  mkdirSync(join(S, 'cfg/repos/acme__widgets'), { recursive: true });
  mkdirSync(join(S, 'home'));
  writeFileSync(join(S, 'cfg/repos/acme__widgets/config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n');
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'candidates.mjs');
  const env = { ...process.env, HOME: join(S, 'home'), DESK_CONFIG_ROOT: join(S, 'cfg'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_AUTOPILOT_STATE: join(S, 'state') };
  for (const k of ['DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_SLUG', 'DESK_STATE', 'DESK_GH_REPO', 'DESK_BATCH']) delete env[k];
  let r = spawnSync(process.execPath, [bin], { encoding: 'utf8', env, cwd: S });
  t('no Jira tracker is exit 3, saying why', [r.status, r.stdout.trim()], [3, 'no candidates: config §4 Tracker is not jira, and candidates come from a Jira project']);
  r = spawnSync(process.execPath, [bin, '--bogus'], { encoding: 'utf8', env, cwd: S });
  t('an unknown argument is exit 2', r.status, 2);
}

// DS-1334 AC3: the real merged-PR reads list by base and state against a recorded gh list and match the
// key and merge time here, never with a GitHub search; the PRs naming a key are listed once for every key.
{
  const S = scratch('candidates-gh-');
  const log = join(S, 'gh.log');
  const list = [
    { number: 1, title: 'fix(x): DS-1 the fix', headRefName: 'fix/DS-1-x', mergedAt: '2026-12-03T10:00:00Z', files: [{ path: 'a.mjs' }] },
    { number: 2, title: 'feat: DS-10 other', headRefName: 'feat/DS-10', mergedAt: '2026-11-01T10:00:00Z', files: [{ path: 'b.mjs' }] },
  ];
  writeFileSync(join(S, 'list.json'), JSON.stringify(list));
  writeFileSync(join(S, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *--search*|*--author*) echo 'API rate limit exceeded for search' >&2; exit 1 ;; esac\ncat '${join(S, 'list.json')}'\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${S}:${path}`;
  const reads = defaultReads({ repo: 'acme/widgets', root: S, base: 'main' });
  t('DS-1334 AC3 a candidate\'s merged PRs are matched to its key here', [reads.mergedPrs('DS-1')?.map((p) => p.number), reads.mergedPrs('DS-10')?.map((p) => p.number)], [[1], [2]]);
  t('DS-1334 AC3 the recently merged PRs are matched to their merge time here', reads.recent(new Date('2026-12-01T00:00:00Z'))?.map((p) => p.number), [1]);
  process.env.PATH = path;
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  t('DS-1334 AC3 the merged PRs are listed by base and state, once for both keys, with no search',
    [calls.length, calls.every((c) => /--state merged --base main /.test(c) && !/--search|--author/.test(c))], [2, true]);
}

// DS-1915: a pass's listing reads PRs through the pass's lists, and through gh only for one they do not hold.
{
  const S = scratch('candidates-pass-');
  const log = join(S, 'gh.log');
  writeFileSync(log, '');
  writeFileSync(join(S, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\necho '[{"number":7,"title":"DS-7 x","headRefName":"b7"}]'\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${S}:${path}`;
  const asked = [];
  const open = (n) => ({ prs: Array.from({ length: n }, (_, i) => ({ number: i + 1 })) });
  const lists = { open: () => { asked.push('open'); return open(300); }, openNow: () => { asked.push('openNow'); return open(1); },
    mergedNow: (b) => [{ number: 1, title: `DS-1 into ${b}`, headRefName: 'x' }], mergedFiles: (b, since, max) => [{ number: 1, mergedAt: '2026-12-03T10:00:00Z', files: [`${b}-${max}`] }] };
  const readsOf2 = (l, more = {}) => defaultReads({ repo: 'acme/widgets', root: S, base: 'main', prs: passPrs({ lists: l, view: () => { throw new Error('unread'); }, ...more }) });
  const reads = readsOf2(lists);
  t('DS-1915 the open, merged and recent PRs are the pass\'s, however many are open, with no gh call',
    [reads.openPrs().length, reads.mergedPrs('DS-1').map((p) => p.number), reads.recent(new Date('2026-12-01T00:00:00Z')).map((p) => p.files), readFileSync(log, 'utf8')], [300, [1], [['main-100']], '']);
  t('DS-1915 a listing a ticket is admitted from takes the open list as it is now', [readsOf2(lists, { now: true }).openPrs().length, asked], [1, ['open', 'openNow']]);
  t('DS-1915 lists the pass could not read are unread', (({ openPrs, mergedPrs }) => [openPrs(), mergedPrs('DS-1')])(readsOf2({ open: () => { throw new Error('HTTP 502'); }, mergedNow: () => { throw new Error('HTTP 502'); } })), [null, null]);
  t('DS-1915 merged PRs the pass does not hold are listed here', [readsOf2({ mergedNow: () => undefined }).mergedPrs('DS-7').map((p) => p.number), readFileSync(log, 'utf8').trim().split('\n').length], [[7], 1]);
  const { batch } = passPrs({ lists, view: (n) => { if (n === 2) throw new Error('unread'); return { state: 'MERGED', mergedAt: 'm' }; } });
  t('DS-1915 a batch\'s PR is asked for through the pass\'s view, null where unread', [batch.state(1), batch.mergedAt(1), batch.state(2), batch.mergedAt(2)], ['MERGED', 'm', null, null]);
  process.env.PATH = path;
}

// DS-1406 AC4: the person's own ticket listed under "free slot:" a day with admit-candidates off puts
// one needs-you item naming it, offering the row on or /desk-admit, asked once.
{
  const S = scratch('candidates-own-');
  const now = Date.parse('2026-12-05T00:51:00Z');
  const list = () => ({ lines: ['your unstarted assigned tickets in DS, ready to admit:', '  1. DS-1370  P1  Bug  x'], result: { ok: true, offered: [{ key: 'DS-1370', own: true }, { key: 'DS-9', own: false }] } });
  slotLines({ state: S, now, list, ownOnly: true });
  t('DS-1406 AC4 the kept listing names the person\'s own tickets', slotOwn(S), ['DS-1370']);
  const store = [];
  const asks = { add: (text, keys) => { store.push({ id: store.length + 1, text, keys }); return { added: true }; }, list: () => store, remove: (id) => { store.splice(store.findIndex((a) => a.id === id), 1); } };
  const pass = (at, extra = {}) => ownWaitLines({ state: S, own: slotOwn(S), now: at, admits: false, proposeOn: false, asks, ...extra });
  const step = OWN_GAP_MS / 2;
  let at = now;
  for (; at < now + OWN_WAIT_MS; at += step) pass(at);
  t('DS-1406 AC4 under a day listed, nothing is asked', store.length, 0);
  const said = pass(now + OWN_WAIT_MS);
  t('DS-1406 AC4 at a day, one needs-you item names it', store.map((a) => [a.text, a.keys]), [[ownWaitText(['DS-1370'], { proposeOn: false }), ['DS-1370']]]);
  t('DS-1406 AC4 it offers turning admit-candidates on or admitting it', /"Admit candidates for a free slot".*Turn both on.*\/desk-admit DS-1370/.test(store[0].text), true);
  t('DS-1406 AC4 the pass says so', said, ['free slot: needs-you: DS-1370 listed for over 24 hours with nothing to admit it']);
  pass(now + OWN_WAIT_MS + step);
  t('DS-1406 AC4 it is asked once, not every pass', store.length, 1);
  store.length = 0;
  pass(now + OWN_WAIT_MS + 2 * step);
  t('DS-1406 AC4 an item the person took off is not put back for the same ticket', store.length, 0);
  // A gap with no listing starts the clock again; admit-candidates on asks nothing.
  const S2 = scratch('candidates-own-');
  const st2 = [];
  const asks2 = { add: (text, keys) => { st2.push({ text, keys }); return { added: true }; }, list: () => [], remove: () => {} };
  ownWaitLines({ state: S2, own: ['DS-1'], now, admits: false, proposeOn: true, asks: asks2 });
  ownWaitLines({ state: S2, own: ['DS-1'], now: now + OWN_WAIT_MS, admits: false, proposeOn: true, asks: asks2 });
  t('DS-1406 AC4 a ticket not listed for OWN_GAP_MS is timed afresh', st2.length, 0);
  const S3 = scratch('candidates-own-');
  for (let a = now; a <= now + OWN_WAIT_MS; a += step) ownWaitLines({ state: S3, own: ['DS-1'], now: a, admits: true, proposeOn: true, asks: asks2 });
  t('DS-1406 AC4 with admit-candidates on, nothing is asked', st2.length, 0);
  t('DS-1406 AC4 the text names the one row when Propose is on', ownWaitText(['DS-1', 'DS-2'], { proposeOn: true }).startsWith(`${OWN_WAIT_PREFIX} DS-1, DS-2, your own assigned tickets, have been listed`), true);
}

// Two repos on one Jira project, each listing through the command itself against a fake desk-jira
// that answers as Jira does: two fields named Repository, and a search that returns the fields asked for.
{
  const S = scratch('candidates-two-repos-');
  for (const d of ['home', 'state', 'bin', 'jira', 'cfg/repos/acme__web', 'cfg/repos/acme__help']) mkdirSync(join(S, d), { recursive: true });
  const config = (repo) => `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`${repo}\` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Jira site | \`acme.atlassian.net\` |\n| Jira project | \`SV\` |\n`;
  writeFileSync(join(S, 'cfg/repos/acme__web/config.md'), config('acme/web'));
  writeFileSync(join(S, 'cfg/repos/acme__help/config.md'), config('acme/help'));
  const repoField = { customfield_2: { value: null }, customfield_3: null };
  const found = [['SV-1', { customfield_3: { value: 'web' } }], ['SV-2', { customfield_3: { value: 'other' } }], ['SV-3', {}], ['SV-4', { customfield_3: { value: 'Help' } }],
    ['SV-5', { customfield_3: [{ value: 'web' }, { value: 'help' }] }], ['SV-6', { customfield_3: { value: 'other' }, summary: 'Rotate the policy keys' }],
    ['SV-7', { customfield_3: [{ value: 'web' }, { value: 'help' }], summary: 'Rotate the policy keys' }]]
    .map(([key, f]) => issue(key, 'Task', null, { ...repoField, description: CLEAN, updated: '2026-12-20T10:00:00.000+0000', ...f }));
  for (const i of found) writeFileSync(join(S, 'jira', `${i.key}.json`), JSON.stringify({ ...i, names: { customfield_3: 'Repository' } }));
  writeFileSync(join(S, 'jira', 'own.json'), JSON.stringify({ issues: found }));
  writeFileSync(join(S, 'bin', 'desk-jira'), `#!/bin/sh
case "$1" in
  fields) printf 'customfield_2\\tRepository\\toption\\ncustomfield_3\\tRepository\\toption\\ncustomfield_4\\tRepository owner\\tuser\\n' ;;
  get) cat '${S}/jira/'"$2.json" ;;
  search) echo "$*" >> '${S}/searches'; case "$2" in *currentUser*) cat '${S}/jira/own.json' ;; *) echo '{"issues":[]}' ;; esac ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(S, 'bin', 'gh'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'candidates.mjs');
  const env = { ...process.env, PATH: `${join(S, 'bin')}:${process.env.PATH}`, HOME: join(S, 'home'), DESK_CONFIG_ROOT: join(S, 'cfg'), DESK_AUTOPILOT_STATE: join(S, 'state') };
  for (const k of ['DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_SLUG', 'DESK_STATE', 'DESK_GH_REPO', 'DESK_BATCH', 'DESK_QUEUE']) delete env[k];
  const listed = (repo) => {
    const r = spawnSync(process.execPath, [bin, '--json'], { encoding: 'utf8', env: { ...env, DESK_REPO_ROOT: S, DESK_REPO_OVERRIDE: repo }, cwd: S });
    if (!r.stdout) throw new Error(`candidates.mjs printed nothing in ${repo}: ${r.stderr}`);
    const got = JSON.parse(r.stdout);
    return { offered: got.offered.map((c) => c.key), left: Object.fromEntries(got.left.map((l) => [l.key, l.why])), routed: got.left.filter((l) => l.own).map((l) => l.key) };
  };
  const help = listed('acme/help');
  t('DS-1996 AC1 a ticket whose Repository field names another configured repo is left out naming it', help.left['SV-1'], 'work in acme/web, which its Repository field names');
  t('DS-1996 AC2 one whose Repository field names no configured repo is left out as work outside the repo', help.left['SV-2'], 'work outside the repo: its Repository field, other, is no repo configured on this computer');
  t('DS-1996 AC2 it is routed to nobody, whatever its summary says', [help.left['SV-6']?.startsWith('work outside the repo: '), help.routed], [true, []]);
  t('DS-1996 AC3 one with no Repository value is offered, as is one naming this repo, alone or among others, whatever its summary says', help.offered, ['SV-3', 'SV-4', 'SV-5', 'SV-7']);
  t('DS-1996 AC1 the repo the field names is offered it', listed('acme/web').offered, ['SV-1', 'SV-3', 'SV-5', 'SV-7']);
  t('DS-1996 the search asks for every field named Repository', /--fields=\S*customfield_2,customfield_3 /.test(readFileSync(join(S, 'searches'), 'utf8')), true);
}
{
  // Tickets another repo's field or batch holds take none of the places checked.
  const issues = [...Array.from({ length: 20 }, (_, i) => mine(`SV-${100 + i}`, 'Bug', 'P0')).map((i) => ({ ...i, fields: { ...i.fields, customfield_3: 'web' } })), mine('SV-200', 'Task', 'P2'), mine('SV-201', 'Task', 'P2')];
  const placement = (n) => (n === 'web' ? { slug: 'acme__web', ghRepo: 'acme/web' } : null);
  const base = readsOf({ issues, desc: { 'SV-200': CLEAN, 'SV-201': CLEAN } });
  const got = list({ ...base, repositoryFields: () => ['customfield_3'], placement, elsewhere: (k) => (k === 'SV-201' ? 'queued in acme/web\'s standing batch' : null) });
  t('DS-1996 AC1 a backlog of another repo\'s tickets does not hide this repo\'s own', [got.offered.map((c) => c.key), got.left.length], [['SV-200'], 21]);
  t('DS-1996 AC6 one in another repo\'s batch is left out, so its design is not asked for again', got.left.find((l) => l.key === 'SV-201')?.why, 'queued in acme/web\'s standing batch');
  const unnamed = readsOf({ issues: [mine('SV-202', 'Bug', 'P0')] });
  const late = list({ ...unnamed, placement, description: () => ({ ok: true, text: CLEAN, repository: 'web' }) });
  t('DS-1996 AC1 with the field\'s id unread, the ticket\'s own read leaves it out', [late.offered, late.left], [[], [{ key: 'SV-202', why: 'work in acme/web, which its Repository field names' }]]);
  // The person's own whose summary holds an outside-work word, with the field's id unread.
  const worded = (repository) => {
    const i = mine('SV-203', 'Bug', 'P0');
    const got = list({ ...readsOf({ issues: [{ ...i, fields: { ...i.fields, summary: 'Rotate the policy keys' } }] }),
      placement: (n) => (n === 'other' ? { unknown: true } : placement(n)), description: () => ({ ok: true, text: CLEAN, repository }) });
    return [got.offered.length, got.left];
  };
  t('DS-1996 AC1 with the field\'s id unread, another repo\'s ticket worded as outside work is left out naming that repo, and routed to nobody',
    worded('web'), [0, [{ key: 'SV-203', why: 'work in acme/web, which its Repository field names' }]]);
  t('DS-1996 AC2 so is one whose field names no configured repo',
    worded('other'), [0, [{ key: 'SV-203', why: 'work outside the repo: its Repository field, other, is no repo configured on this computer' }]]);
  t('DS-1996 AC3 one with no Repository value is still routed as outside work', [worded(null)[1][0].own, worded(null)[1][0].why.startsWith(OUTSIDE_WHY)], [true, true]);
}

// The step's own needs-you items go once their reason has gone (settleSlotAsks), on the real asks file.
{
  const now = Date.parse('2026-12-27T12:00:00Z');
  const NONE = 'h2. Acceptance criteria\n* AC1';
  const ticket = (over = {}) => ({ ok: true, text: NONE, repository: null, fields: { status: { statusCategory: { key: 'new' } } }, ...over });
  const done = ticket({ fields: { status: { statusCategory: { key: 'done' } } } });
  const design = (S, key) => addAsk(S, designAskText({ key, summary: 'Show the bio' }, 'the designer'), now, { until: [key], settles: 'admit' }).id;
  const settle = (S, tickets, { queued = [], elsewhere = {}, admits = false, at = now, dry = false } = {}) => settleSlotAsks({ state: S, now: at, dry, admits, proposeOn: false,
    reads: { description: (k) => tickets[k] ?? { ok: false, why: 'HTTP 503' }, queued: () => new Set(queued), elsewhere: (k) => elsewhere[k] ?? null, placement: (n) => (n === 'web' ? { ghRepo: 'acme/web' } : null) } });
  const open = (S) => readAsks(S).map((a) => a.id);
  const S = scratch('slot-asks-');
  const keys = ['SV-1', 'SV-2', 'SV-3', 'SV-4', 'SV-5', 'SV-6', 'SV-7'];
  const ids = Object.fromEntries(keys.map((k) => [k, design(S, k)]));
  const other = addAsk(S, 'start /desk-autopilot SV-1 in a session', now, { until: ['SV-1'], settles: 'admit' }).id;
  const tickets = { 'SV-1': done, 'SV-2': ticket({ text: `${NONE}\nh2. Design\nNo UI.` }), 'SV-3': ticket({ text: `${NONE}\nh2. Design\nhttps://www.figma.com/design/a/b` }),
    'SV-4': ticket(), 'SV-5': ticket({ repository: 'web' }), 'SV-6': ticket() };
  t('DS-1996 a dry pass takes nothing off', [settle(S, tickets, { dry: true }), open(S).length], [[], 8]);
  const lines = settle(S, tickets, { elsewhere: { 'SV-4': 'queued in acme/web\'s standing batch' } });
  t('DS-1996 AC4 AC5 AC6 a design item goes once its ticket is Done, has its design or "No UI.", or is another repo\'s; one still waiting, one Jira cannot be read for and another step\'s ask stay',
    open(S), [ids['SV-6'], ids['SV-7'], other]);
  t('DS-1996 the pass says why each went', lines, [['SV-1', 'is Done'], ['SV-2', 'has its design'], ['SV-3', 'has its design'], ['SV-4', 'is queued in acme/web\'s standing batch'], ['SV-5', 'is not this repo\'s work']]
    .map(([k, why]) => `free slot: needs-you: ask ${ids[k]} dropped, as ${k} ${why}`));
  t('DS-1996 inside the interval nothing is read again', [settle(S, { ...tickets, 'SV-6': done }, { at: now + CANDIDATES_EVERY_MS - 1 }), open(S).length], [[], 3]);
  settle(S, { ...tickets, 'SV-6': done }, { at: now + CANDIDATES_EVERY_MS });
  t('DS-1996 after it, the next run does', open(S), [ids['SV-7'], other]);

  const wait = (W, names) => addAsk(W, ownWaitText(names, { proposeOn: false }), now, { until: names, settles: 'admit' }).id;
  const four = ['SV-1', 'SV-2', 'SV-3', 'SV-4'];
  const all = Object.fromEntries(four.map((k) => [k, ticket()]));
  const W = scratch('slot-asks-wait-');
  const id = wait(W, four);
  settle(W, all, { queued: ['SV-1', 'SV-2', 'SV-3'] });
  t('DS-1996 AC8 a waiting item with three of its four tickets in a batch names only the fourth, under its id', readAsks(W).map((a) => [a.id, a.text, a.until]), [[id, ownWaitText(['SV-4'], { proposeOn: false }), ['SV-4']]]);
  settle(W, all, { admits: true, at: now + CANDIDATES_EVERY_MS });
  t('DS-1996 AC7 with both rows on it goes', open(W), []);
  const X = scratch('slot-asks-unread-');
  wait(X, four);
  design(X, 'SV-1');
  t('DS-1996 AC10 with Jira unread nothing is taken off, whatever else has changed', [settle(X, {}, { queued: four, admits: true }), open(X).length, readAsks(X)[0].until], [[], 2, four]);

  // A row turned off again after both were on times and asks afresh, since the item was taken off.
  const R = scratch('slot-asks-rows-');
  const says = (at, admits) => ownWaitLines({ state: R, own: ['SV-1'], now: at, admits, proposeOn: true }).length;
  const step = OWN_GAP_MS / 2;
  let at = now;
  const day = () => { let n = 0; for (const end = at + OWN_WAIT_MS; at <= end; at += step) n += says(at, false); return n; };
  const first = day();
  says(at, true);
  at += step;
  t('DS-1996 AC7 a row turned off again asks once more after a day', [first, day()], [1, 1]);

  // The pass's one step for both: the old item goes, then the ticket still waiting a day is asked for.
  const P = scratch('slot-asks-step-');
  slotLines({ state: P, now, ownOnly: true, list: () => ({ lines: [], result: { ok: true, offered: [{ key: 'SV-6', own: true }] } }) });
  const old = wait(P, ['SV-1']);
  writeFileSync(join(P, 'own-waiting.json'), JSON.stringify({ seen: new Date(now).toISOString(), since: { 'SV-6': new Date(now - OWN_WAIT_MS).toISOString() } }));
  const both = (o) => slotAskLines({ state: P, now, reads: { description: (k) => tickets[k], queued: () => new Set(), placement: () => null }, ...o });
  t('DS-1996 a dry pass changes neither', [both({ dry: true, proposeOn: false }), open(P)], [[], [old]]);
  t('DS-1996 the pass takes off the item whose reason has gone, then asks for the one still waiting', [both({ proposeOn: false }), readAsks(P).map((a) => a.until)],
    [[`free slot: needs-you: ask ${old} dropped, as SV-1 is Done`, 'free slot: needs-you: SV-6 listed for over 24 hours with nothing to admit it'], [['SV-6']]]);
  t('DS-1996 AC7 with both rows on, the pass leaves no waiting item', [both({ proposeOn: true, admits: true, now: now + CANDIDATES_EVERY_MS }).length, open(P)], [1, []]);
}

// A design-link item the person closed is not asked again until its ticket is edited.
{
  const T0 = Date.parse('2026-12-20T12:00:00Z');
  const DAY = ADMIT_RETRY_MS + CANDIDATES_EVERY_MS;
  const iso = (ms) => new Date(ms).toISOString();
  const run = (S, at, updated, summary = 'Show the bio') => admitRun({ state: S, base: 'main', now: at, on: true, deadline: null, checks: { landed: () => true, elsewhere: () => null }, admit: () => ({ admitted: false }),
    list: () => ({ result: { ok: true, offered: [{ key: 'SV-1', summary, updated: iso(updated), own: true, flags: [NO_DESIGN], overlap: [], blockers: [] }] } }),
    design: defaultDesign(S, at, { tracker: { project: 'SV' }, domainField: null, who: 'the designer', reads: { description: () => ({ ok: true, text: 'h2. Acceptance criteria\n* Given x, when y, then z', fields: {} }), search: () => ({ ok: true, issues: [] }) } }) });
  const asks = (S) => readAsks(S).length;
  const edit = T0 - DAY;

  const S = scratch('design-held-done-');
  run(S, T0, edit);
  t('DS-1996 AC9 it is asked for once', asks(S), 1);
  // A comment left before a plain done edits the ticket too, and is no reason to ask again.
  removeAsk(S, readAsks(S)[0].id);
  const lines = run(S, T0 + DAY, T0 + 1000);
  t('DS-1996 AC9 closed with a plain done, it is not asked again', [asks(S), lines[0].includes('its needs-you item was closed, so it is not asked for again until the ticket is edited')], [0, true]);
  run(S, T0 + 2 * DAY, T0 + 1000);
  t('DS-1996 AC9 nor by any later run', asks(S), 0);
  run(S, T0 + 3 * DAY, T0 + 2 * DAY + 1000);
  t('DS-1996 AC9 the ticket edited, it is asked for again', asks(S), 1);
  removeAsk(S, readAsks(S)[0].id);
  run(S, T0 + 4 * DAY, T0 + 2 * DAY + 1000);
  t('DS-1996 AC9 and closed again, held again', asks(S), 0);

  const A = scratch('design-held-answer-');
  run(A, T0, edit);
  answerAsk(A, readAsks(A)[0].id, { chose: 'no design needed', at: T0 + 5000 });
  run(A, T0 + DAY, T0 + 1000);
  t('DS-1996 AC9 answered, with no edit since the answer, it is not asked again', asks(A), 0);
  run(A, T0 + 2 * DAY, T0 + DAY + 1000);
  t('DS-1996 AC9 edited after it, it is', asks(A), 1);

  const O = scratch('design-held-old-');
  addAsk(O, designAskText({ key: 'SV-1', summary: 'Show the bio' }, 'the designer'), T0 - DAY, { until: ['SV-1'], settles: 'admit' });
  answerAsk(O, readAsks(O)[0].id, { chose: 'none', at: T0 - 1000 });
  run(O, T0, edit);
  t('DS-1996 AC9 one answered before the step kept a record is held too', asks(O), 0);

  const N = scratch('design-reworded-');
  run(N, T0, edit);
  const id = readAsks(N)[0].id;
  run(N, T0 + DAY, T0 + 1000, 'Show the full bio');
  t('DS-1996 one still open takes the new words rather than a second item', readAsks(N).map((a) => [a.id, a.text.startsWith('SV-1 (Show the full bio) ')]), [[id, true]]);
}

// A ticket whose question the person put off with not-now is left out until that ends. Each world is a
// repo of its own in a scratch home, the put-off recorded by needs-you.mjs itself, at the real time.
{
  const NEEDS_YOU = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'needs-you.mjs');
  const T0 = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const world = () => {
    const S = scratch('candidates-put-off-');
    const root = join(S, 'repo');
    const state = join(S, 'home', '.desk-autopilot', 'acme__sv');
    const cfg = join(S, 'cfg', 'repos', 'acme__sv');
    for (const d of [root, state, cfg]) mkdirSync(d, { recursive: true });
    spawnSync('git', ['init', '-q', root]);
    spawnSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/acme/sv.git']);
    writeFileSync(join(cfg, 'config.md'), `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n`);
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK|AUTOPILOT)_/.test(k))),
      HOME: join(S, 'home'), DESK_CONFIG_ROOT: join(S, 'cfg'), DESK_MACHINE: join(S, 'machine.md') };
    const putOff = (id) => { const r = spawnSync(process.execPath, [NEEDS_YOU, 'record', 'sv', `ask:${id}`, 'not-now'], { encoding: 'utf8', env, cwd: root }); return r.status === 0 ? 'put off' : `${r.stdout}${r.stderr}`; };
    // The listing at `at`, its put-offs read as a pass reads them.
    const listAt = (at, keys = ['SV-3767']) => {
      const old = process.env.DESK_AUTOPILOT_STATE;
      process.env.DESK_AUTOPILOT_STATE = state;
      try {
        return listCandidates({ project: 'SV', priority: PRIORITY, now: at,
          reads: { ...readsOf({ issues: keys.map((k) => issue(k, 'Task', 'P2')), desc: Object.fromEntries(keys.map((k) => [k, CLEAN])) }), putOff: defaultReads({ repo: 'acme/sv', root, base: 'main' }).putOff } });
      } finally { if (old === undefined) delete process.env.DESK_AUTOPILOT_STATE; else process.env.DESK_AUTOPILOT_STATE = old; }
    };
    return { state, putOff, listAt };
  };
  const offered = (r) => r.offered.map((c) => c.key);

  {
    const w = world();
    // The admit triages the ticket, finds it mostly covered and asks, worded by what that triage found.
    const slot = (at, share) => {
      const triaged = [];
      admitRun({ state: w.state, base: 'main', now: at, on: true, deadline: null, checks: { landed: () => true, elsewhere: () => null }, list: () => ({ result: w.listAt(at) }),
        admit: (k) => { triaged.push(k); askCovered(w.state, k, { path: 'src/bio.ts', share }, at); return { admitted: false, why: `not admitted ${k}: already covered` }; } });
      return triaged;
    };
    const asks = () => readAsks(w.state).map((a) => a.id);
    t('DS-2126 the free slot triages the ticket and asks about it', [slot(T0, '3 of 4 targets'), asks()], [['SV-3767'], [1]]);
    t('DS-2126 the person puts the question off', w.putOff(1), 'put off');
    const until = readFileSync(join(w.state, 'not-now.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1).deadline;
    const next = T0 + ADMIT_RETRY_MS + CANDIDATES_EVERY_MS;
    t('DS-2126 AC4 a free slot the next day neither triages it nor asks again', [slot(next, '4 of 4 targets'), asks()], [[], [1]]);
    t('DS-2126 AC2 it is listed under left out, as put off until its date', renderLines(w.listAt(next), { project: 'SV' }).find((l) => l.startsWith('left out')),
      `left out: SV-3767 (put off until ${until.slice(0, 10)} by not-now on needs-you ask:1)`);
    const last = Date.parse(until);
    t('DS-2126 AC1 it stays out until the put-off ends', offered(w.listAt(last - 1)), []);
    t('DS-2126 AC3 past that it is offered and triaged again', [offered(w.listAt(last + 1)), slot(last + DAY, '4 of 4 targets')], [['SV-3767'], ['SV-3767']]);
  }
  {
    const w = world();
    const ask = (text, until) => addAsk(w.state, text, T0, { until, settles: 'admit' }).id;
    const reworded = askCovered(w.state, 'SV-1', { path: 'src/a.ts', share: '3 of 4 targets' }, T0).id;
    const wait = ask(ownWaitText(['SV-2'], { proposeOn: true }), ['SV-2']);
    const start = ask('start /desk-autopilot SV-3 in a session: no supervisor runs this repo\'s batches, so /desk-admit admitted nothing', ['SV-3']);
    askCovered(w.state, 'SV-4', { path: 'src/d.ts', share: '3 of 4 targets' }, T0);
    const put = [reworded, wait, start].map(w.putOff);
    askCovered(w.state, 'SV-1', { path: 'src/a.ts', share: '4 of 4 targets' }, T0);
    t('DS-2126 a question reworded since, one not about the ticket and one still open hold nothing', [put, offered(w.listAt(T0 + DAY, ['SV-1', 'SV-2', 'SV-3', 'SV-4'])).toSorted()],
      [['put off', 'put off', 'put off'], ['SV-1', 'SV-2', 'SV-3', 'SV-4']]);
  }
}

process.exit(fails ? 1 : 0);
