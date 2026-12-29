// A made-up repo's unblock view (unblock-view.mjs), what the server says of it, its Queue and the Inbox's groups over it,
// for tests only. The counts and words are the approved boards' own: five roots hold 52 tickets, desk clears two and
// three need the person, and 8 more tickets are put off.
import { failedNote, lostNote, mapModel } from '../../bin/unblock-page.mjs';

export const SLUG = 'acme__shop';
export const AT = '2026-12-23T14:02:00.000Z';
const EIGHT = '2026-12-23T08:00:00.000Z', ME = 'Sam Person';
const keys = (from, n) => Array.from({ length: n }, (_, i) => `DEMO-${from + i}`);
const WORK = { 'DEMO-141': 'One renderer for send and preview', 'DEMO-142': 'Choose the email copy at send time', 'DEMO-143': 'Landing page for a referral link', 'DEMO-201': 'Erase the comment copy in its support ticket', 'DEMO-301': 'Script sign-off, version 80', 'DEMO-401': 'Booking drawer stays open on a phone', 'DEMO-501': 'Turn on the phase 2 flag' };
const what = (k) => WORK[k] ?? `Work of ${k}`;

const root = (id, more) => ({ id, kind: 'ticket', label: more.key, repo: SLUG, batch: null, act: null, who: ME, authority: `person:${ME}`, desk_may_act: 'no', holds_worker: false, since: EIGHT, age_hours: 6, dead: null, state: 'parked', ticket: null, question: null, returned: null, ...more });
const desk = { who: 'desk', authority: 'desk-auto', desk_may_act: 'yes', state: null };
const frees = (list, closes = []) => ({ count: new Set([...list, ...closes]).size, startable: list, closes, later: [] });
const step = (n, roots, action, more) => ({ step: n, action, act: roots[0].act, who: roots[0].who, authority: roots[0].authority, desk_may_act: roots[0].desk_may_act, roots: roots.map((r) => r.id), items: roots.map((r) => r.key), holds_worker: false, starts: [], then: [], after: [], ...more });

const EPIC = root('pr:acme__shop#40', { ...desk, kind: 'epic-pr', key: '#40', holds_worker: true });
const RED = root('pr:acme__shop#52', { ...desk, kind: 'pr', key: '#52' });
const SIGN = root('/state/shop\tDEMO-301', { key: 'DEMO-301', act: 'signoff', question: 'Read one combined diff, then sign.' });
const PHONE = root('/state/shop\tDEMO-401', { key: 'DEMO-401', act: 'phone', question: 'Six short checks on a test build, as numbered steps.' });
export const PROD = keys(501, 4).map((k, i) => root(`/state/shop\t${k}`, { key: k, act: 'prod', question: `Approve production change ${i + 1}?` }));
const HOLDS = [[EPIC, keys(141, 30), 'Waiting'], [RED, keys(201, 2), 'Waiting'], [SIGN, keys(301, 10), 'Needs you'], [PHONE, keys(401, 6), 'Needs you']];
const held = (key, state, by, r) => ({ key, batch: null, state, what: what(key), held_by: by, root: r.id, roots: [r.id], who_acts: r.who });
const OFF = keys(901, 8).map((k) => root(`/state/shop\t${k}`, { key: k, dead: { why: 'put off', by: ME, at: EIGHT } }));

export const VIEW = {
  slug: SLUG, me: ME, headline: '', counts: { waiting: 32, needs: 20, putoff: 8, running: 0 }, roots: [EPIC, RED, SIGN, PHONE, ...PROD, ...OFF],
  path: [
    step(1, [EPIC], 'epic pull request, #40', { holds_worker: true, frees: frees(HOLDS[0][1]), starts: ['DEMO-141'], then: [{ key: 'DEMO-141', frees: ['DEMO-142', 'DEMO-143'] }] }),
    step(2, [RED], 'failing checks, #52', { frees: frees(HOLDS[1][1]), starts: ['DEMO-201'] }),
    step(3, [SIGN], 'sign off the lesson scripts', { frees: frees([], HOLDS[2][1]) }),
    step(4, [PHONE], 'check the app on a phone', { frees: frees([], HOLDS[3][1]) }),
    step(5, PROD, `one round of production OKs: ${PROD.map((r) => r.key).join(', ')}`, { frees: frees([], PROD.map((r) => r.key)) }),
    ...OFF.map((r, i) => step(6 + i, [r], `answer ${r.key}`, { frees: frees([], [r.key]) })),
  ],
  items: [...HOLDS.flatMap(([r, list, state]) => list.map((k, i) => held(k, state, i === 0 ? (state === 'Waiting' ? r.key : ME) : list[0], r))), ...PROD.map((r) => held(r.key, 'Needs you', ME, r)), ...OFF.map((r) => held(r.key, 'Put off', ME, r))],
  unexplained: [], cleared: [
    { id: 'driver', key: 'merge driver', label: 'merge driver', kind: 'driver', action: 'restart the merge driver', who: 'desk', desk_may_act: 'yes', frees: 4, at: '2026-12-23T11:05:00.000Z' },
    { id: 'pr:acme__shop#22', key: '#22', label: '#22', kind: 'pr', action: 'merge the base into #22', who: 'desk', desk_may_act: 'yes', frees: 3, at: '2026-12-23T09:20:00.000Z' }],
};
export const LOST = keys(801, 4).map((key) => ({ key, batch: null, row: 'Waiting', why: 'it waits on nothing the graph reads' }));

export const LINKS = { pr: (_, n) => `https://github.com/acme/shop/pull/${n}`, ticket: (k) => `https://acme.example/browse/${k}`, inbox: (k) => (k ? `/inbox/${SLUG}/${k}/parked` : '/inbox') };
// The server's answer for `view` (desk-ui-unblock.mjs), `more` over it.
export const mapBody = (view = VIEW, { failed = null, ...more } = {}) => {
  const m = mapModel(view, { at: AT, links: LINKS });
  return { slug: SLUG, name: 'shop', at: AT, stale: false, updating: false, refreshing: false, failed: failed && failedNote(failed, AT), lost: m.figures.unexplained ? lostNote(m.figures.unexplained) : null, ...m, ...more };
};

// Its Queue, as GET /api/repos/<slug> gives it: every held ticket, one ready and one running.
const GROUP = { Waiting: 'waiting', 'Needs you': 'needs', 'Put off': 'putoff' };
const row = (key, group, more = {}) => ({ key, group, state: group, stage: null, pos: null, need: '', holders: [], behind: [], starts: '—', ships: '—', title: what(key), lane: 'A', size: 'M', batch: null, ...more });
export const QUEUE = (() => {
  const rows = [...VIEW.items.map((i, n) => row(i.key, GROUP[i.state], { pos: n + 1, need: i.state === 'Waiting' ? `behind ${i.held_by}` : i.state === 'Needs you' ? 'answer the park' : 'put off', size: n % 3 === 1 ? 'S' : 'M' })), ...keys(1, 14).map((k) => row(k, 'done'))];
  return { v: 1, id: SLUG, slug: SLUG, name: 'shop', repo: 'shop', jira_browse: 'https://acme.example/browse/', error: null, unreadable: [], rows, controls: { workers: 4, cap: 30, running: 0 },
    figures: { needs_you: 20, running: 0, ready: 0, merging: 0, waiting: 32, done: 14, last_pass: '● supervisor · just now', workers: { running: 0, allowed: 4, cap: 30, ready_no_place: 0 } }, passes: { live: true, last: null, next: null, run_by: 'supervisor', supervisor_off: false } };
})();

// needs-you's list over it: the person's questions as items, and the groups one answer settles (ask-groups.mjs inboxAsks).
const item = (r) => ({ id: `shop:${r.key}:parked`, cause: null, kind: 'parked', repo: 'shop', batch: 'shop', key: r.key, ticket: r.key, since: EIGHT, waited_s: 21600, question: r.question, note: null, behind: 0, production_broken: false, repo_level: false, pr: null, approve: null,
  actions: [{ action: 'resume', recommended: true, why: 'a worker finishes it once it has your answer', note: null, needs_text: true }, { action: 'not-now', recommended: false, why: null, note: null, needs_text: false }] });
const member = (r) => ({ id: r.id, key: r.key, label: r.key, repos: [SLUG], detail: r.question, items: [item(r).id], map: SLUG, answered: null });
export const ASKS = [
  { seen: 'a'.repeat(16), act: 'signoff', title: 'Sign off the lesson scripts', tickets: 10, price: null, recommendation: 'sign. All five versions are in one diff.', answers: [{ verb: 'done', needs_text: false, hint: null }, { verb: 'answer', needs_text: true, hint: null }], recommended: null, put_off: { needs_owner: false }, answered: null, members: [member(SIGN)] },
  { seen: 'b'.repeat(16), act: 'phone', title: 'Check the app on a phone', tickets: 6, price: null, recommendation: 'do these before the next release', answers: [{ verb: 'done', needs_text: true, hint: 'what you saw' }], recommended: 'done', put_off: { needs_owner: false }, answered: null, members: [member(PHONE)] },
  { seen: 'c'.repeat(16), act: 'prod', title: 'One round of production OKs, 4 together', tickets: 4, price: null, recommendation: 'do them in one sitting, then answer approve', answers: [{ verb: 'done', needs_text: false, hint: null }, { verb: 'approve', needs_text: false, hint: null }, { verb: 'answer', needs_text: true, hint: null }], recommended: 'approve', put_off: { needs_owner: false }, answered: null, members: PROD.map(member) },
];
export const INBOX = { v: 1, generated_at: AT, settled: false, count: 6, put_off: 0, items: [SIGN, PHONE, ...PROD].map(item), asks: ASKS, settled_at: null, github: null, next_pass_at: null, next_checkin_at: null };
export const SNAPSHOT = { at: AT, rev: 1, needs_you: { count: 6 }, machine: { running: 0, cap: 30, room: 25 }, no_batch: [], tickets: {},
  repos: [{ id: SLUG, slug: SLUG, name: 'shop', error: null, running: 0, needs_you: 6, batches: [], production_broken: [], jira_browse: 'https://acme.example/browse/' }] };
