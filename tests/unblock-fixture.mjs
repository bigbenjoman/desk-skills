// A made-up repo's unblock view, built by unblock-view.mjs from in-memory batches, with one root of each kind the
// map words apart: an epic PR and a PR with failing checks that desk clears, a question desk handed back, four
// approvals that are one step, a ticket someone else has, and one put off that holds nothing. Import it only
// once HOME, DESK_HOME and DESK_CONFIG_ROOT name throwaway folders.
import { putOffEntry } from '../desk/bin/not-now.mjs';
import { buildView, withHistory } from '../desk/bin/unblock-view.mjs';

export const AT = '2026-12-20T14:02:00.000Z';
const ME = 'Sam Person', EIGHT = '2026-12-20T08:00:00.000Z';
const APPROVE = ['DEMO-71', 'DEMO-72', 'DEMO-73', 'DEMO-74'];
const WORK = {
  'DEMO-41': 'One renderer for send and preview', 'DEMO-47': 'Choose the email copy at send time', 'DEMO-48': 'Landing page for a referral link', 'DEMO-53': 'Erase the comment copy in its support ticket',
  'DEMO-55': 'Show the time zone on a booking', 'DEMO-61': 'Rename the export button', ...Object.fromEntries(APPROVE.map((k, i) => [k, `Turn on flag ${i + 1}`])), 'DEMO-99': 'Archive an old class',
};
const asks = (question) => ({ state: 'parked', park: { question, since: EIGHT } });
const held = (by, extra = {}) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')} — starts once their PRs merge`, since: EIGHT }, ...extra });
const pr = (n, checks) => ({ state: 'done', result: { pr: n }, pr_status: { pr: n, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks, head_at: EIGHT } });
const batch = (name, tickets, { q = {}, register = [] } = {}) => ({
  repo: 'acme__shop', batch: name, stateDir: `/s/${name ?? 'std'}`, queue: `/q/${name ?? 'std'}.json`, me: ME, register: new Map(register.map((e) => [e.key, e])),
  triage: (k) => ({ summary: WORK[k], ...(k === 'DEMO-55' ? { blockers: [{ key: 'DEMO-90', category: 'new', assignee: 'Dana Ops' }] } : {}) }),
  q: { ...q, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) },
});
const running = { state: 'running' };
const BLOCKED = [
  batch('DEMO-40', { 'DEMO-42': { state: 'done', merged_at: '2026-12-18T08:00:00.000Z', result: { pr: 39 } } }, { q: { epic: 'DEMO-40', base: 'epic/DEMO-40', promotion: { pr: 40, at: EIGHT, ready_by_pass: true } } }),
  batch(null, {
    'DEMO-1': running, 'DEMO-2': running, 'DEMO-41': held('DEMO-42', { held_outside: 'DEMO-42' }), 'DEMO-47': held('DEMO-41'), 'DEMO-48': held('DEMO-41'),
    'DEMO-52': pr(52, [{ name: 'tests', status: 'completed', conclusion: 'failure' }]), 'DEMO-53': held('DEMO-52'),
    'DEMO-55': held('DEMO-61|DEMO-90', { held_outside: 'DEMO-90' }), 'DEMO-61': asks('Which of the two <b>names</b> should the button have?'),
    ...Object.fromEntries(APPROVE.map((k) => [k, asks(`Approve turning on the flag for ${k} in production?`)])), 'DEMO-99': asks('Later?'),
  }, { register: [putOffEntry({ question: 'Later?', ticket: 'DEMO-99', by: ME, at: '2026-12-19T10:00:00Z', days: 3650 })] }),
];
const CLEARED = [
  { id: 'd', key: 'merge driver', label: 'merge driver', kind: 'driver', action: 'restart the merge driver', who: 'desk', desk_may_act: 'yes', frees: 4, at: '2026-12-20T11:05:00.000Z' },
  { id: 'p', key: '#22', label: '#22', kind: 'pr', action: 'merge #22', who: ME, desk_may_act: 'no', frees: 3, at: '2026-12-20T09:20:00.000Z' },
];
// The view of `batches`, after a build in which DEMO-61 was still desk's.
const repoOf = (batches) => {
  const view = buildView(batches, { now: Date.parse(AT), mergeOf: () => 'yes' }), [r] = view.repos;
  return withHistory(view, { ...view, at: '2026-12-20T13:00:00.000Z', repos: [{ ...r, roots: r.roots.map((x) => (x.key === 'DEMO-61' ? { ...x, desk_may_act: 'yes' } : x)), cleared: CLEARED }] }).repos[0];
};

// `more` overrides the view's fields.
export const mapRepo = (more = {}) => ({ ...repoOf(BLOCKED), ...more });
export const nothingHeld = () => repoOf([batch(null, { 'DEMO-1': running, 'DEMO-2': running, 'DEMO-3': running })]);
export const LOST = [['DEMO-81', 'Waiting'], ['DEMO-82', 'Waiting'], ['DEMO-83', 'Needs you'], ['DEMO-84', 'Waiting']].map(([key, row]) => ({ key, batch: null, row, why: 'it waits on nothing the graph reads' }));
export const links = { pr: (slug, n) => `https://github.com/acme/shop/pull/${n}`, ticket: (k) => `https://acme.atlassian.net/browse/${k}`, inbox: (k) => `desk://inbox${k ? `/acme__shop/${k}/parked` : ''}` };
