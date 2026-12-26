// suite: desk-ui preloads: reads marked X-Desk-Preload touch no gh, Jira or needs-you child
// layer: L1
// covers: desk/bin/desk-ui.mjs desk/bin/desk-ui-preload.mjs desk/bin/desk-ui-ticket.mjs desk/bin/desk-ui-cache.mjs desk/bin/desk-ui-offthread.mjs
// The server in this process on a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT and mirror, with stubs in
// place of gh, desk-jira and the needs-you list child that count their calls, and the preload's model
// reads made in this process (the low-priority child is tested on its own at the end).
import { mkdirSync, writeFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, eventStream, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-preload-');
const HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_MIRROR_DIR: join(T, 'mirror') });
mkdirSync(HOME, { recursive: true });
const machine = (cache) => writeFileSync(process.env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`5 / 10\` | x |\n| desk-ui-cache | \`${cache}\` | x |\n`);
machine('off');
const TOKEN = ['tok', 'e7'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const SLUG = 'acme__desk-skills', GH = 'acme/desk-skills';
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'checkout')}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3900` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n\n'
  + '## 4. Tools\n\n| Field | Value |\n|---|---|\n| Required checks | `install` `lint` |\n| Jira site | `jira.example.net` |\n');

const at = (h, m) => new Date(2026, 11, 21, h, m).toISOString();
const HEAD = '73ee8aca9b1d2c3e4f5a6b7c8d9e0f1a2b3c4d5e';
const recorded = (pr, checks) => ({ pr, state: 'OPEN', isDraft: false, head: HEAD, at: at(10, 5), url: `https://github.com/${GH}/pull/${pr}`, checks });
const passed = (name) => ({ name, status: 'completed', conclusion: 'success', started: at(9, 50), completed: at(9, 54) });
mkdirSync(join(process.env.DESK_HOME, 'repos', SLUG), { recursive: true });
writeFileSync(join(process.env.DESK_HOME, 'repos', SLUG, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: {
  // In review, red: its PR is in the mirror.
  'DS-564': { key: 'DS-564', state: 'done', result: { pr: 652 }, pr_status: recorded(652, ['install', 'lint'].map(passed)) },
  // In review, with no mirror copy: the last pass's.
  'DS-566': { key: 'DS-566', state: 'done', result: { pr: 653 }, pr_status: recorded(653, [{ name: 'lint', status: 'completed', conclusion: 'failure', started: at(10, 1), completed: at(10, 2), runId: 300, jobId: 301 }]) },
  // A PR nobody has read: neither the mirror nor a pass holds it.
  'DS-572': { key: 'DS-572', state: 'done', result: { pr: 658 } },
  'DS-565': { key: 'DS-565', state: 'queued' },
} }));

// The mirror's copy of PR 652: install red, lint green (mirror.mjs prOf's shape).
const ctx = (name, conclusion, job) => ({ kind: 'check', name, status: 'COMPLETED', conclusion, started_at: at(10, 0), completed_at: at(10, 3), url: `https://github.com/${GH}/actions/runs/100/job/${job}`, workflow: 'tests' });
mkdirSync(join(process.env.DESK_MIRROR_DIR, SLUG), { recursive: true });
writeFileSync(join(process.env.DESK_MIRROR_DIR, SLUG, 'prs.json'), JSON.stringify({ prs: { 652: { fetched_at: at(10, 4), fingerprint: 'f', source: 'snapshot', value: {
  number: 652, title: 'fix: the mirror\'s title', url: `https://github.com/${GH}/pull/652`, state: 'OPEN', draft: false, head_sha: HEAD, head_ref: 'fix/x', base_ref: 'main',
  merge_state: 'BLOCKED', mergeable: 'MERGEABLE', review_decision: '', reviews: [], checks: { complete: true, contexts: [ctx('install', 'FAILURE', 2009), ctx('lint', 'SUCCESS', 2010)] } } } } }));

// The Inbox's list held from before a restart, old enough that a window's read refreshes it.
mkdirSync(join(HOME, '.desk-autopilot', 'ui'), { recursive: true });
writeFileSync(join(HOME, '.desk-autopilot', 'ui', 'inbox.json'), JSON.stringify({ v: 1, count: 1, list: { generated_at: at(8, 0), count: 1, items: [{ id: 'i1', key: 'DS-564', repo: 'desk-skills', kind: 'parked', ticket: 'DS-564' }] } }));

const ghCalls = [], jiraCalls = [], lists = [], loads = [];
let ghAnswer = () => ({ exit: 1, stdout: '', stderr: 'unset' });
const gh = async (args) => { ghCalls.push(args); return ghAnswer(args); };
const jira = async (...args) => { jiraCalls.push(args); return { exit: 1, stdout: '', stderr: 'unset' }; };
const needsYou = { run: async () => { lists.push(1); return { exit: 0, stdout: JSON.stringify({ generated_at: new Date().toISOString(), count: 0, items: [] }), stderr: '' }; } };
const { loadWire } = await import('../desk/bin/desk-ui-events.mjs');
let hold = null; // while set, a model read waits for it
const loader = async (...args) => { loads.push(args); await hold; return { value: await loadWire(...args), cpu_ms: 2 }; };
const P = await import('../desk/bin/desk-ui-preload.mjs');
let bnow = Date.now();
const budget = P.makeBudget({ now: () => bnow });
const E = await import('../desk/bin/desk-env.mjs');

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, pr: { gh }, jira: { jira }, needsYou, preload: { loader, budget }, panes: { ttl: 0 } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const read = async (path, headers = {}) => { const r = await call('GET', path, { headers: { ...signed, ...headers } }); let body = null; try { body = JSON.parse(r.text); } catch { body = null; } return { status: r.status, body, text: r.text }; };
const pre = (path) => read(path, { 'X-Desk-Preload': '1' });
const api = (key, rest = '') => `/api/repos/${SLUG}/tickets/${key}${rest}`;
const code = (r) => [r.status, r.body?.error?.code ?? null];

// ---- AC8: with the machine's desk-ui-cache off, nothing is preloaded
t('AC8 the setting off: a preload is refused and reads nothing', [code(await pre(api('DS-564'))), loads.length, ghCalls.length], [[403, 'preload_off'], 0, 0]);
machine('on');
E.forgetReads();

// ---- AC5: only a ticket, its PR, a held job log, a Queue or the held Inbox list
t('AC5 a Jira tab is no preload', [code(await pre(api('DS-564', '/jira'))), jiraCalls.length], [[403, 'preload'], 0]);
t('AC5 the Inbox settle (a live GitHub read) is no preload', code(await pre('/api/inbox?settle=1')), [403, 'preload']);
t('AC5 the callers report is no preload', code(await pre('/api/costs/callers?from=2026-12-01&to=2026-12-21')), [403, 'preload']);
t('AC5 a write is no preload', (await call('POST', api('DS-564', '/record'), { headers: { ...signed, 'X-Desk-Preload': '1', 'Content-Type': 'application/json' }, body: '{}' })).status === 200, false);

// ---- AC2: a ticket page and a Queue, their model read through the preloader
const page = await pre(api('DS-564'));
t('AC2 a ticket page preloads, its model read through the preloader', [page.status, page.body?.key, loads.length, loads[0]?.[2]?.ticket?.key], [200, 'DS-564', 1, 'DS-564']);
const queue = await pre(`/api/repos/${SLUG}`);
t('AC2 a Queue preloads', [queue.status, queue.body?.rows?.some((x) => x.key === 'DS-565'), loads.length], [200, true, 2]);
t('AC2 the page a window reads then is the one preloaded', (await read(api('DS-564'))).body?.key, 'DS-564');

// ---- AC3: a ticket in review: its PR's last-known checks from the mirror, with no gh
const red = await pre(api('DS-564', '/pr'));
t('AC3 the PR is the mirror\'s copy, read as of its fetch', [red.status, red.body?.source, red.body?.as_of, red.body?.pr?.title], [200, 'mirror', at(10, 4), 'fix: the mirror\'s title']);
t('AC3 its checks are the mirror\'s, the red one first with its job', red.body?.checks?.map((c) => [c.name, c.status, c.job_id]), [['install', 'failed', '2009'], ['lint', 'passed', '2010']]);
t('AC5 and no gh ran', ghCalls.length, 0);
const pass = await pre(api('DS-566', '/pr'));
t('AC3 with no mirror copy it is the last pass\'s', [pass.status, pass.body?.source, pass.body?.checks?.[0]?.status, pass.body?.note], [200, 'pass', 'failed', null]);
t('a PR neither the mirror nor a pass holds is not held', code(await pre(api('DS-572', '/pr'))), [404, 'not_held']);
t('a ticket with no PR says so, as its tab does', (await pre(api('DS-565', '/pr'))).body?.pr, null);

// ---- AC3: the failing job's log, only one already read and held
t('AC3 a log no read has held is not preloaded, and runs no gh', [code(await pre(api('DS-564', '/pr/jobs/2009/log'))), ghCalls.length], [[404, 'not_held'], 0]);
const LOG = Array.from({ length: 5 }, (_, i) => `tests\tRun unit\t2026-12-21T10:05:0${i}.0Z line ${i + 1}`).join('\n');
ghAnswer = (a) => (a[0] === 'run' ? { exit: 0, stdout: `${LOG}\n`, stderr: '' } : { exit: 1, stdout: '', stderr: '' });
const live = await read(api('DS-566', '/pr/jobs/301/log'));
const ran = ghCalls.length;
const held = await pre(api('DS-566', '/pr/jobs/301/log'));
t('AC3 a log read once is preloaded from the copy held, with no gh', [held.status, held.body?.lines, ghCalls.length - ran], [200, live.body?.lines, 0]);

// ---- with no mirror copy, a PR read from GitHub is the one a preload gives, at any age
ghAnswer = () => ({ exit: 0, stdout: JSON.stringify({ number: 653, title: 'live', url: `https://github.com/${GH}/pull/653`, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED', latestReviews: [], headRefOid: HEAD, headRefName: 'fix/y', baseRefName: 'main', mergedAt: null, statusCheckRollup: [] }), stderr: '' });
await read(api('DS-566', '/pr'));
const after = ghCalls.length;
const got = await pre(api('DS-566', '/pr'));
t('the PR read held is preloaded, with no gh', [got.body?.source, got.body?.pr?.title, ghCalls.length - after], ['github', 'live', 0]);

// ---- AC3: of the read held and the mirror's copy (10:04, install red), the newer one; the last pass's
// only once it recorded another head after both
{
  const { makePrReader } = await import('../desk/bin/desk-ui-ticket.mjs');
  const t652 = { gh_repo: GH, pr: { number: 652 } }, none = { required: [], advisory: [], flaky: [] };
  const from = async (readAt, pass) => {
    const reader = makePrReader({ gh: async () => ({ exit: 0, stdout: JSON.stringify({ number: 652, state: 'OPEN', headRefOid: HEAD, statusCheckRollup: [] }), stderr: '' }), now: () => Date.parse(readAt) });
    await reader.pr(t652, none, pass, () => null);
    const { body } = await reader.pr(t652, none, pass, () => null, { preload: true });
    return [body.source, body.as_of, body.checks.filter((c) => c.status === 'failed').map((c) => c.name)];
  };
  t('AC3 a mirror copy newer than the read held is the one given, with its red check', await from(at(9, 0), recorded(652, [])), ['mirror', at(10, 4), ['install']]);
  t('AC3 a read held newer than the mirror\'s copy is the one given', await from(at(10, 30), recorded(652, [])), ['github', at(10, 30), []]);
  t('AC3 a pass that recorded another head since gives its own copy', await from(at(9, 0), { ...recorded(652, []), head: 'f'.repeat(40) }), ['pass', at(10, 5), []]);
  t('AC3 one that recorded another head before the read held does not', await from(at(10, 30), { ...recorded(652, []), head: 'f'.repeat(40) }), ['github', at(10, 30), []]);
}

// ---- AC6: a preload whose request the window closed while it waited its turn is never read
{
  const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10)); };
  const from = loads.length;
  let release;
  hold = new Promise((r) => { release = r; });
  const first = pre(api('DS-564'));
  await until(() => loads.length > from);
  const left = eventStream(PORT, `/api/repos/${SLUG}`, { ...signed, 'X-Desk-Preload': '1' });
  await new Promise((r) => setTimeout(r, 100));
  left.close();
  await new Promise((r) => setTimeout(r, 100));
  const next = pre(api('DS-565'));
  release();
  hold = null;
  t('AC6 the preload before it and the one after it are answered', [(await first).status, (await next).status], [200, 200]);
  t('AC6 the one the window closed starts no model read', loads.slice(from).map((a) => a[2]?.ticket?.key ?? 'queue'), ['DS-564', 'DS-565']);
}

// ---- DS-1977 AC2: a running preload nobody waits for any more gives way to a newer one
{
  const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10)); };
  const from = loads.length, seen = () => loads.slice(from).map((a) => a[2]?.ticket?.key);
  let release;
  hold = new Promise((r) => { release = r; });
  const left = eventStream(PORT, api('DS-564', '/pr'), { ...signed, 'X-Desk-Preload': '1' });
  await until(() => loads.length > from);
  hold = null; // only the first read is held
  const next = pre(api('DS-565'));
  await new Promise((r) => setTimeout(r, 100));
  t('DS-1977 AC2 a preload still waited for holds the next one back', seen(), ['DS-564']);
  left.close();
  const answered = await Promise.race([next, new Promise((r) => setTimeout(() => r(null), 5000))]);
  t('DS-1977 AC2 once its row is left, the next is answered without waiting for it to finish', [answered?.status ?? null, seen()], [200, ['DS-564', 'DS-565']]);
  release();
  await next;
}

// ---- DS-1977 AC2: with both running reads left, the row rested on now still waits for neither
{
  const started = [], stopped = [], own = P.makeBudget(), waits = [true, true, true];
  const endless = (args, id) => { started.push(args[0]); return args[0] === 3 ? Promise.resolve({ value: { pages: { c: id } }, cpu_ms: 1 }) : new Promise(() => {}); };
  const loader = Object.assign((...args) => endless(args, 'page'), { stop: () => stopped.push(1) });
  const three = P.makePreloader({ loader, budget: own });
  const ask = (n) => three.pages({ at: n }, () => waits[n - 1]).catch((e) => e.refuse?.[1] ?? e.message);
  const a = ask(1);
  waits[0] = false;
  ask(2);
  waits[1] = false;
  await new Promise((r) => setTimeout(r, 30));
  const c = await Promise.race([ask(3), new Promise((r) => setTimeout(() => r('held back'), 2000))]);
  t('DS-1977 AC2 a third row is read while two left ones still run, the older of them ended', [c, started, stopped.length], [{ c: 'page' }, [1, 2, 3], 1]);
  t('DS-1977 AC2 the read ended is answered as dropped, and charged the time it ran', [await a, own.spent() >= 25], ['preload_dropped', true]);
}

// ---- DS-1977 AC1: the pages of a Queue's rows on screen, from one model read
{
  const from = loads.length, gh = ghCalls.length;
  const pages = (keys, headers = { 'X-Desk-Preload': '1' }) => read(`/api/repos/${SLUG}/tickets?keys=${keys}`, headers);
  const got = await pages('DS-564,DS-565,DS-999');
  t('DS-1977 AC1 the pages asked for are answered by key, from one model read, one no batch holds left out', [got.status, Object.keys(got.body?.pages ?? {}), loads.length - from], [200, ['DS-564', 'DS-565'], 1]);
  const still = ({ schedule, ...page }) => page; // its times move with the clock
  t('DS-1977 AC1 each as its own read answers it', still(got.body.pages['DS-564']), still((await read(api('DS-564'))).body));
  t('DS-1977 AC3 and runs no gh or Jira', [ghCalls.length - gh, jiraCalls.length], [0, 0]);
  t('DS-1977 more than a screenful, or a key no queue admits, is refused', [code(await pages(Array.from({ length: P.PAGES_MAX + 1 }, (_, i) => `DS-${i}`).join(','))), code(await pages('../x'))], [[400, 'ticket'], [400, 'ticket']]);
  t('DS-1977 only a preload may ask for them', (await pages('DS-564', {})).status, 404);
  const [Q, { newBuild }] = await Promise.all([import('../desk/bin/desk-q-model.mjs'), import('../desk/bin/build-memo.mjs')]);
  const one = newBuild(() => { const [r] = Q.loadRepos(); return [Q.needsOnce(r) === Q.needsOnce(r), r]; });
  t('DS-1977 AC3 a build counts what a batch needs once, however many of its pages it makes, and the next build afresh', [one[0], newBuild(() => Q.needsOnce(one[1])) === newBuild(() => Q.needsOnce(one[1]))], [true, false]);
}

// ---- AC4 and AC5: the Inbox's held list preloads, and starts no needs-you list
const box = await pre('/api/inbox?settle=0');
t('AC4 the Inbox list held is preloaded', [box.status, box.body?.items?.map((i) => i.id)], [200, ['i1']]);
t('AC5 a preload of a list past its age starts no needs-you list', lists.length, 0);
await read('/api/inbox?settle=0');
await new Promise((r) => setTimeout(r, 50));
t('a window\'s own read of it does (the stub counts them)', lists.length > 0, true);
t('AC5 no preload here ran gh or Jira', [jiraCalls.length, ghCalls.filter((a) => a[0] === 'pr').length], [0, 1]);

// ---- AC7: past 5% of one core in the hour, preloads are refused until the hour moves on
budget.spend(budget.limit);
t('AC7 past the hour\'s CPU budget a preload is refused', code(await pre(api('DS-564'))), [429, 'preload_budget']);
bnow += P.BUDGET_WINDOW_MS + 1;
t('AC7 and allowed again once that CPU is an hour old', (await pre(api('DS-564'))).status, 200);
t('AC7 the budget is 5% of one core over an hour', budget.limit, 0.05 * 60 * 60 * 1000);
t('AC7 the CPU a preload\'s model read took is charged', budget.spent() >= 2, true);
// What the server itself spent answering is charged beside the model read's 2 ms.
const before = budget.spent();
await pre(api('DS-564', '/pr'));
t('AC7 the CPU the server spent answering a preload is charged too', budget.spent() - before > 2, true);

server.close();

// ---- AC7: a model read that fails is charged what it cost
const failing = P.makePreloader({ loader: async () => { throw Object.assign(new Error('no read'), { cpu_ms: 7 }); }, budget });
const spentBefore = budget.spent();
const failed = await failing.load(Date.now(), {}).then(() => null, (e) => e.message);
// Rounded: the budget's running total holds measured fractional milliseconds, so the difference can carry float noise.
t('AC7 a model read that fails is charged what it cost', [failed, Math.round((budget.spent() - spentBefore) * 1e6) / 1e6], ['no read', 7]);

// ---- AC7: a read waiting its turn when the budget runs out is refused, not made
{
  const made = [];
  const own = P.makeBudget();
  const one = P.makePreloader({ loader: async (at) => { made.push(at); throw Object.assign(new Error('no read'), { cpu_ms: own.limit }); }, budget: own });
  const ends = await Promise.all([1, 2].map((n) => one.load(n).then(() => null, (e) => e.refuse?.[1] ?? e.message)));
  t('AC7 a read whose turn comes past the budget is refused and not made', [ends, made], [['no read', 'preload_budget'], [1]]);
}

// ---- AC7: the model reads run in a child at the lowest OS priority (nice 19)
const { offProcess } = await import('../desk/bin/desk-ui-offthread.mjs');
const eventsUrl = new URL('../desk/bin/desk-ui-events.mjs', import.meta.url).href;
const child = offProcess(eventsUrl, 'loadWire');
const one = await child(Date.now(), null, { ticket: { slug: SLUG, key: 'DS-564', at: Date.now() } }).catch((e) => ({ error: e.message }));
t('AC7 the child reads the model and the ticket', [one.error ?? null, one.value?.ticket?.page?.key], [null, 'DS-564']);
t('AC7 and says what the read cost', typeof one.cpu_ms === 'number' && one.cpu_ms > 0, true);
t('AC7 it runs at nice 19, the lowest priority', getPriority(child.pid()), 19);
const thrown = await offProcess(eventsUrl, 'noSuchExport')().then(() => null, (e) => [/exports no function noSuchExport/.test(e.message), e.cpu_ms >= 0]);
t('AC7 a call that throws in the child says what it cost too', thrown, [true, true]);
child.stop();

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
