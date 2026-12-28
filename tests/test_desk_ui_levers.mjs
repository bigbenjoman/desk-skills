// suite: desk-ui Levers reads (GET /api/levers/<page>, GET /api/levers/ops) and the stream's Levers change
// layer: L1
// covers: desk/bin/desk-ui-levers.mjs desk/bin/desk-ui.mjs desk/bin/desk-ui-events.mjs desk/bin/levers-page.mjs
// The server on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, over a Levers build
// written by tests/levers-fixture.mjs, so nothing reads your real state.
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-levers-');
const HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'b3'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const F = await import('./levers-fixture.mjs');
const P = await import('../desk/bin/levers-page.mjs');
const DIR = join(HOME, '.desk-autopilot', 'levers');
const view = F.sixWeeks();

let now = F.NOW + 3 * 60_000;
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
// No state folder is watched: a build written here would start the server's model build in a worker
// thread, and Node 24 can abort when the suite exits while that thread loads its modules (nodejs/node#67550).
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => now, roots: () => [] } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const get = async (path) => { const r = await call('GET', path, { headers: signed }); return { status: r.status, body: JSON.parse(r.text) }; };

t('a Levers page needs the window signed in', (await call('GET', '/api/levers/overview')).status, 401);

// ---- AC8 (E): before the first build there is nothing to show, and it says why
const first = await get('/api/levers/overview');
t('no build yet: 503', first.status, 503);
t('no build yet: says nothing is there and nothing is kept', [first.body.error.code, first.body.error.message], ['unbuilt', 'view.json isn’t there, and desk has no earlier copy to show.']);
mkdirSync(DIR, { recursive: true });
writeFileSync(join(DIR, 'build.json'), JSON.stringify({ failed: { at: new Date(F.NOW).toISOString(), reason: 'timeout', where: 'the build ran out of time after 2 minutes' } }));
const firstFailed = await get('/api/levers/overview');
t('a first build that failed: says so, not that one is coming', [firstFailed.status, firstFailed.body.error.code, firstFailed.body.error.message], [503, 'failed', 'Levers couldn’t build: The build ran out of time after 2 minutes.']);
rmSync(join(DIR, 'build.json'));

// ---- AC13: each page is its slice, with its age and the static page's own body
F.writeBuild(DIR, view);
const pages = P.renderPages(view);
const mainOf = (h) => h.split('<main id="page-body" class="pb">\n')[1]?.split('\n</main>')[0] ?? '';
const ov = await get('/api/levers/overview');
t('overview: 200', ov.status, 200);
t('overview: serves overview.json as written', ov.body.slice.page, 'overview');
t('overview: its age, 3 minutes after the build', [ov.body.age.state, ov.body.age.words, ov.body.built], ['fresh', '3 min ago', '08:07']);
// AC10: the body is the static page's, byte for byte, so every number and status word is the same.
t('overview: the body is the static index.html’s', ov.body.body === mainOf(pages['index.html']), true);
t('overview: the Levers tab counts the levers', ov.body.levers, view.panels.board.levers.length);
for (const [page, file] of [['levers', 'levers.html'], ['trends', 'trends.html'], ['trends-ai-agents', 'trends-ai-agents.html'], ['changes', 'changes.html'], ['lever-preflight', 'lever-preflight.html']]) {
  const r = await get(`/api/levers/${page}`);
  t(`${page}: the body is the static ${file}’s`, r.status === 200 && r.body.body === mainOf(pages[file]), true);
}
const lever = await get('/api/levers/lever-preflight');
t('a lever: titled by its name, with the crumb’s badges', [lever.body.title, lever.body.crumb.name, /Kept/.test(lever.body.crumb.badges)], ['preflight', 'preflight', true]);
t('a lever the view does not have: 404', (await get('/api/levers/lever-nope')).status, 404);
const oneRepo = await get('/api/levers/trends-ai-agents');
t('DS-2033 AC2 one repo’s trends: under the Trends tab, its own slice', [oneRepo.body.tab, oneRepo.body.slice.repo, oneRepo.body.slice.coverage.shipments], ['trends', 'ai-agents', 9]);
const noRepo = await get('/api/levers/trends-nope');
t('DS-2033 a repo the view does not have: 404', [noRepo.status, noRepo.body.error.message], [404, 'desk has no repo named nope.']);
t('a page name that is no page: 404', (await get('/api/levers/..%2Fview')).status, 404);

// ---- AC8 (A, B): late and out of date, as the static page's banner words them
now = F.NOW + 2 * 3600_000;
const late = await get('/api/levers/overview');
t('two hours on: stale, with the late banner', [late.body.age.state, /Built 2 hours ago/.test(late.body.banner)], ['stale', true]);
now = F.NOW + 30 * 3600_000;
const old = await get('/api/levers/overview');
t('30 hours on: out of date, and the header names the day', [old.body.age.state, old.body.built, /These numbers are out of date/.test(old.body.banner)], ['old', 'Tue 29 Dec, 08:07', true]);

// ---- AC8 (C): a failed build keeps the last good one and says so in the banner
now = F.NOW + 20 * 60_000;
writeFileSync(join(DIR, 'build.json'), JSON.stringify({ failed: { at: new Date(F.NOW + 15 * 60_000).toISOString(), reason: 'timeout', where: 'the build ran out of time after 2 minutes' } }));
const failed = await get('/api/levers/overview');
t('a failed build: the banner says so and names the build shown', /Levers couldn’t update at 08:22: the build ran out of time after 2 minutes\. You’re seeing the build from 08:07\./.test(failed.body.banner), true);
t('DS-712 the window is told which banner the static page drew', [late.body.banner_kind, old.body.banner_kind, failed.body.banner_kind], ['stale', 'old', 'failed']);
t('DS-712 a failed build: the window’s banner sentence names it', failed.body.failed, 'Couldn’t rebuild Levers. The build ran out of time after 2 minutes. Showing the last good build, from 08:07.');
now = F.NOW + 80 * 60_000;
t('DS-712 a build that failed over an hour ago: no sentence', (await get('/api/levers/overview')).body.failed, undefined);
rmSync(join(DIR, 'build.json'));

// ---- DS-712 AC5: a rebuild that can't read an input line keeps the last good build, and names the line
now = F.NOW + 3 * 60_000;
const DSR = view.repos.find((r) => r.name === 'desk-skills');
const evalsFile = join(HOME, '.desk-autopilot', DSR.slug, 'lever-evals.jsonl');
writeFileSync(join(DIR, 'view.json'), JSON.stringify({ ...view, generated_at: new Date(F.NOW + 60 * 60_000).toISOString(), line: { ...view.line, state: 'broken', error: { file: evalsFile, line: 214, message: 'Unexpected token' } } }));
const broken = await get('/api/levers/overview');
t('DS-712 AC5 a broken build: the last good copy, saying which line it couldn’t read',
  [broken.status, broken.body.generated_at, broken.body.failed],
  [200, ov.body.generated_at, 'Couldn’t rebuild Levers. Line 214 of lever-evals.jsonl in desk-skills can’t be read. Showing the last good build, from 08:07.']);
writeFileSync(join(DIR, 'view.json'), `${JSON.stringify(view)}\n`);
t('DS-712 a good build again: no sentence', (await get('/api/levers/overview')).body.failed, undefined);

// ---- DS-712 AC6: a lever waiting on Ben is an Inbox item, with each levers decide choice
const { makeLevers } = await import('../desk/bin/desk-ui-levers.mjs');
const leverItems = makeLevers({ dir: () => DIR, now: () => now }).inboxItems();
const codex = leverItems.find((i) => i.lever === 'codex');
t('DS-712 AC6 codex waiting in desk-skills is an Inbox lever item, named by when it was asked', [codex?.id, codex?.kind, codex?.key, codex?.repo, codex?.actions], [`lever:desk-skills:codex:${codex?.since}`, 'lever', 'codex', 'desk-skills', []]);
t('DS-712 the item is told apart from another question on the same lever', /^lever:desk-skills:codex:\d{4}-/.test(codex?.id ?? ''), true);
t('DS-712 AC6 its choices are levers decide commands', codex?.choices.map((c) => c.command), ['levers decide desk-skills codex off', 'levers decide desk-skills codex trial']);
t('DS-712 AC6 its question and evidence', [codex?.question, codex?.text], ['codex in desk-skills needs your decision', 'codex turned off twice']);

// ---- DS-2035: a lever's card is one Inbox item, a choice that is not a levers decide offered to copy
{
  const RESET = 'node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset';
  const two = structuredClone(view);
  const card = two.panels.waiting.items.find((i) => i.lever === 'codex');
  const older = '2026-12-18T09:00:00.000Z';
  Object.assign(card, { since: older, asks: [{ at: card.at, text: 'counted again' }, { at: older, text: 'held for harm' }], check: { at: card.at, decision: 'hold', reason: 'too few audits' },
    choices: [{ choice: 'accept-reset', command: RESET }, ...card.choices] });
  const dir = join(T, 'two');
  F.writeBuild(dir, two);
  const [item, ...more] = makeLevers({ dir: () => dir, now: () => now }).inboxItems().filter((i) => i.lever === 'codex');
  t('DS-2035 AC1 one Inbox item, named and dated by its oldest question', [more.length, item.id, item.since], [0, `lever:desk-skills:codex:${older}`, older]);
  t('DS-2035 AC2 it holds each question', item.asks.map((a) => a.text), ['counted again', 'held for harm']);
  t('DS-2035 AC2 its buttons are the levers decide choices, and the rest are commands to copy', [item.choices.map((c) => c.choice), item.commands.map((c) => [c.title, c.command])], [['off', 'trial'], [['Count it on today’s code', RESET]]]);
  t('DS-2035 its latest check, as the static page words it', item.checks, [{ head: 'Latest check, 20 Dec', text: 'Held. Too few audits.' }]);
  t('DS-2035 an item with nothing else to run has no commands', codex.commands, []);
}

// ---- AC13: a slice that can't be read answers with the last good copy and why
renameSync(join(DIR, 'view', 'trends.json'), join(DIR, 'view', 'trends.json.away'));
const kept = await get('/api/levers/trends');
t('a missing slice: the last good copy, with why', [kept.status, kept.body.slice.page, kept.body.kept?.reason], [200, 'trends', 'trends.json isn’t there, so this is the last copy desk read.']);
writeFileSync(join(DIR, 'view', 'levers.json'), '{ not json');
const bad = await get('/api/levers/levers');
t('an unreadable slice: the last good copy, with why', [bad.status, bad.body.slice.page, /^levers\.json couldn’t be read/.test(bad.body.kept?.reason)], [200, 'levers', true]);
const never = await get('/api/levers/changes-9');
t('a Changes page past the last, with a build there: 404, not a build to wait for', [never.status, never.body.error.code, never.body.error.message], [404, 'not_found', 'desk has no page 9 of changes.']);

// ---- AC9: merge time by stage and time parked by cause, for the Repos screen
const ops = await get('/api/levers/ops');
t('merge time: the headline names the repo with most PRs', ops.body.merge.line, 'desk-skills: desk’s own work takes 2.3h at the median, over 66 merged PRs');
t('merge time: a stage no repo reached is left out', ops.body.merge.stages.map((s) => s.label), ['desk’s work', 'Out of draft', 'Merge']);
t('merge time: each cell is the median and p75', ops.body.merge.rows[0].cells, [{ median: '2.3h', p75: '5.5h' }, { median: '8m', p75: '11m' }, { median: '5m', p75: '19m' }]);
t('merge time: the note says the outside review stage is left out', ops.body.merge.note, 'Each cell is the median, then (in grey) the time 3 in 4 PRs beat. No PR waited on an outside reviewer, so that stage is left out.');
t('parking: the headline, with the share held on purpose', ops.body.parked.line, 'desk-skills this week: 20h parked over 5 tickets, 80% of it held on purpose');
t('parking: stalls apart from holds', ops.body.parked.weeks[0].groups.map((g) => g.label), ['Stalled · 4.0h over 2 tickets', 'Waiting on purpose · 16h over 3 tickets']);
// DS-1733 AC1: Server-Timing names a hit only where the held parse answered the whole route
const cacheOf = async (path) => /cache;desc="(\w+)"/.exec((await call('GET', path, { headers: signed })).headers['server-timing'] ?? '')?.[1];
t('DS-1733 the Merge time fold, from the view.json already parsed, is a hit', await cacheOf('/api/levers/ops'), 'hit');
t('DS-1733 a Levers page, which reads build.json afresh, is a miss', await cacheOf('/api/levers/overview'), 'miss');

// ---- AC11: a new build is a change on the stream, so an open page reads again
const E = await import('../desk/bin/desk-ui-events.mjs');
const built = (at) => ({ at: Date.parse(at), body: { levers: { state: 'ok', fault: null, page: 'x', figures: { needs_you: 1 }, built: { as_of: at, age_s: 0 } }, repos: [] }, tickets: {} });
const feed = E.makeFeed({ build: async (at) => built(new Date(at).toISOString()), roots: () => [], now: () => now, debounceMs: 0, stale: () => false });
const events = [];
await feed.current();
feed.subscribe({ headers: {}, once() {} }, { writeHead() {}, flushHeaders() {}, on() {}, once() {}, writableLength: 0, write: (s) => events.push(s), end() {} });
await new Promise((r) => setTimeout(r, 10));
now += 1000;
feed.changed();
await new Promise((r) => setTimeout(r, 50));
t('a new Levers build sends a home event carrying its time', events.some((s) => /^id: \d+\nevent: home\n/.test(s) && s.includes(`"as_of":"${new Date(now).toISOString()}"`)), true);
feed.stop();

await new Promise((r) => server.close(r));
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
