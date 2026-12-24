// A repo of an unblock view, as unblock-view.mjs keeps it, with one root of each kind the map words apart: an
// epic PR and a PR with failing checks that desk clears, a question desk handed back, four approvals that are
// one step, a ticket someone else has, and one put off that holds nothing. `more` overrides its fields.
const NONE = { count: 0, startable: [], closes: [], later: [] };
const root = (id, x) => ({ id, kind: 'ticket', key: id, label: id, repo: 'acme__shop', batch: null, act: null, holds_worker: false, frees: NONE, since: '2026-12-20T08:00:00.000Z', age_hours: 6, dead: null, question: null, returned: null, ...x });
const step = (n, x) => ({ step: n, act: null, items: x.roots, holds_worker: false, frees: NONE, starts: [], then: [], after: [], ...x });
const frees = (startable, closes = [], later = []) => ({ count: new Set([...startable, ...closes]).size, startable, closes, later });
const ME = 'Sam Person', mine = { who: ME, authority: `person:${ME}`, desk_may_act: 'no' }, desks = { who: 'desk', authority: 'desk-auto', desk_may_act: 'yes' };
const APPROVE = ['DEMO-71', 'DEMO-72', 'DEMO-73', 'DEMO-74'];

export const AT = '2026-12-20T14:02:00.000Z';
export const mapRepo = (more = {}) => ({
  slug: 'acme__shop', me: ME, headline: '', counts: { waiting: 5, needs: 5, putoff: 1, running: 2 },
  roots: [
    root('epic', { kind: 'epic-pr', key: '#40', label: 'epic #40', action: 'clear epic #40 (review tries spent)', ...desks, holds_worker: true, frees: frees(['DEMO-41', 'DEMO-47', 'DEMO-48']) }),
    root('checks', { kind: 'pr', key: '#52', label: '#52', action: 'clear #52 (failing checks)', ...desks, frees: frees(['DEMO-53']) }),
    root('DEMO-61', { action: 'answer DEMO-61', ...mine, question: 'Which of the two <b>names</b> should the button have?', returned: '2026-12-20T13:00:00.000Z', frees: frees([], ['DEMO-61'], ['DEMO-55']) }),
    ...APPROVE.map((k) => root(k, { action: `approve production for ${k}`, ...mine, act: 'prod', question: `Turn on the flag for ${k} in production?`, frees: frees([], [k]) })),
    root('DEMO-90', { kind: 'outside', action: 'finish DEMO-90, in no batch', who: 'Dana Ops', authority: 'outside', desk_may_act: 'no', frees: frees([], [], ['DEMO-55']) }),
    root('DEMO-99', { action: 'answer DEMO-99', ...mine, question: 'Later?', dead: { why: 'put off', by: ME, at: null }, frees: frees([], ['DEMO-99']) }),
  ],
  path: [
    step(1, { action: 'clear epic #40 (review tries spent)', ...desks, roots: ['epic'], holds_worker: true, frees: frees(['DEMO-41', 'DEMO-47', 'DEMO-48']), starts: ['DEMO-41'], then: [{ key: 'DEMO-41', frees: ['DEMO-47', 'DEMO-48'] }] }),
    step(2, { action: 'clear #52 (failing checks)', ...desks, roots: ['checks'], frees: frees(['DEMO-53']), starts: ['DEMO-53'] }),
    step(3, { action: `approve production: ${APPROVE.join(', ')}`, act: 'prod', ...mine, roots: APPROVE, frees: frees([], APPROVE) }),
    step(4, { action: 'answer DEMO-61', ...mine, roots: ['DEMO-61'], frees: frees([], ['DEMO-61'], ['DEMO-55']) }),
    step(5, { action: 'finish DEMO-90, in no batch', who: 'Dana Ops', authority: 'outside', desk_may_act: 'no', roots: ['DEMO-90'], frees: frees([], [], ['DEMO-55']), after: [4] }),
    step(6, { action: 'answer DEMO-99', ...mine, roots: ['DEMO-99'], frees: frees([], ['DEMO-99']) }),
  ],
  items: [
    ['DEMO-41', 'One renderer for send and preview', 'Waiting', 'epic'], ['DEMO-47', 'Choose the email copy at send time', 'Waiting', 'epic'], ['DEMO-48', 'Landing page for a referral link', 'Waiting', 'epic'],
    ['DEMO-53', 'Erase the comment copy in its support ticket', 'Waiting', 'checks'], ['DEMO-55', 'Show the time zone on a booking', 'Waiting', 'DEMO-61'], ['DEMO-61', 'Rename the export button', 'Needs you', 'DEMO-61'],
    ...APPROVE.map((k, i) => [k, `Turn on flag ${i + 1}`, 'Needs you', k]), ['DEMO-99', 'Archive an old class', 'Put off', 'DEMO-99'],
  ].map(([key, what, state, held]) => ({ key, batch: null, state, what, held_by: held, root: held, roots: [held], who_acts: 'desk' })),
  unexplained: [],
  cleared: [
    { id: 'd', key: 'merge driver', label: 'merge driver', kind: 'driver', action: 'restart the merge driver', who: 'desk', desk_may_act: 'yes', frees: 4, at: '2026-12-20T11:05:00.000Z' },
    { id: 'p', key: '#22', label: '#22', kind: 'pr', action: 'merge #22', ...mine, frees: 3, at: '2026-12-20T09:20:00.000Z' },
  ],
  ...more,
});
export const LOST = [['DEMO-81', 'Waiting'], ['DEMO-82', 'Waiting'], ['DEMO-83', 'Needs you'], ['DEMO-84', 'Waiting']].map(([key, row]) => ({ key, batch: null, row, why: 'it waits on nothing the graph reads' }));
export const nothingHeld = () => mapRepo({ roots: [], path: [], items: [], counts: { waiting: 0, needs: 0, putoff: 0, running: 3 } });
export const links = { pr: (slug, n) => `https://github.com/acme/shop/pull/${n}`, ticket: (k) => `https://acme.atlassian.net/browse/${k}`, inbox: (k) => `desk://inbox${k ? `/acme__shop/${k}/parked` : ''}` };
