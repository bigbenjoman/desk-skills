// suite: desk-ui Inbox read (GET /api/inbox: needs-you's list as data, settled at most once a minute)
// layer: L2
// covers: desk/bin/desk-ui.mjs desk/bin/needs-you.mjs desk/bin/needs-you-only.mjs desk/bin/needs-you-mirror.mjs
// The server on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, over fixture parks in
// two repos, with a stub in place of the GitHub check, so nothing reads your real queues or GitHub.
// L2: the server reads the list again in a needs-you child, and a gh stub on PATH shows that child ran no gh.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-inbox-');
const HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n| desk-ui-cache | `on` | x |\n');
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const repo = (slug, port, tickets) => {
  const root = join(T, 'checkouts', slug);
  mkdirSync(root, { recursive: true });
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | \`Avery Dev\` |\n\n` +
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n` +
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n| Check-in times | \`08:00, 17:00\` | \`03:07, 21:43\` |\n`);
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets }));
};
const Q3844 = "SV-3844 PR #2699 is an external-shape change with no live check possible from a worker (curl denied, no Sentry token): can someone with a Sentry token run the checks in the PR's Testing list, or accept merging with them as post-merge checks?";
const parked = (key, question, h, more = {}) => ({ key, state: 'parked', park: { question, since: ago(h), ...more } });
repo('acme__studia-web', 3700, {
  'SV-3844': { ...parked('SV-3844', Q3844, 8 * 24 + 19), result: { pr: 2699 } },
  'SV-3845': parked('SV-3845', 'awaiting approval: post this comment?', 4 * 24, { approve: { kind: 'jira-comment', target: 'SV-3845', body: 'Root cause: the cache key.\nThe fix is in PR #12.' } }),
  'SV-3846': { ...parked('SV-3846', 'Keep the old route or redirect it?', 2), draft_pr: 2701 },
  'SV-4021': parked('SV-4021', 'PRODUCTION BROKEN: course player 500s for every SCORM 1.2 package', 0.25),
});
// DS-9 is assigned to someone else, so it is their step (DS-1861).
repo('acme__desk-skills', 3800, { 'DS-1': parked('DS-1', 'Use the cached embeddings or rebuild them?', 7), 'DS-9': parked('DS-9', 'Which plan name goes on the invoice?', 6) });
const TRIAGE = join(HOME, '.desk-autopilot', 'acme__desk-skills', 'triage');
mkdirSync(TRIAGE, { recursive: true });
writeFileSync(join(TRIAGE, 'DS-9.json'), JSON.stringify({ ticket: 'DS-9', assignee: 'Chris Anthony' }));

// Every file under desk's state, with its last write.
const STATE = [process.env.DESK_HOME, join(HOME, '.desk-autopilot')];
// The GitHub budget's own log of a missing figure (gh-budget.mjs, at most once a minute) is telemetry,
// not a queue, park or answer file.
const files = () => STATE.flatMap(function walk(d) {
  let es; try { es = readdirSync(d, { withFileTypes: true }); } catch { return []; }
  return es.flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [[join(d, e.name), statSync(join(d, e.name)).mtimeMs]]));
}).filter(([f]) => !/[\\/]github[\\/]budget[^\\/]*$/.test(f) && !/[\\/]ui[\\/]inbox\.json$/.test(f)).sort();
// A gh on PATH that only notes it was run, so a read that reached GitHub live shows in GH_LOG.
const STUBS = join(T, 'stubs');
const GH_LOG = join(T, 'gh.log');
mkdirSync(STUBS, { recursive: true });
writeFileSync(join(STUBS, 'gh'), `#!/bin/sh\necho "$*" >> '${GH_LOG}'\nexit 1\n`, { mode: 0o755 });
process.env.PATH = `${STUBS}:${process.env.PATH}`;
const ghRuns = () => { try { return readFileSync(GH_LOG, 'utf8').split('\n').filter(Boolean); } catch { return []; } };

let probes = 0;
let gh = { ok: true };
let now = Date.now();
const { makeServer, githubState } = await import('../desk/bin/desk-ui.mjs');
const { listItems } = await import('../desk/bin/needs-you.mjs');
const { loadWire } = await import('../desk/bin/desk-ui-events.mjs');
// A flow of desk's own that stopped, as the hourly promises check records it: a session's to take.
const { addAsk } = await import('../desk/bin/asks.mjs');
const STOPPED = `ask:${addAsk(join(HOME, '.desk-autopilot', 'acme__desk-skills'), "desk's promised flow m-flow has stopped on this machine", Date.now() - 3600_000, { settles: 'promise', flow: 'm-flow', window: 3600_000 }).id}`;
// A preload's model read, run here in place of its low-priority child.
const loader = async (...args) => ({ value: await loadWire(...args), cpu_ms: 0 });
// Neither server watches the state folders: a Mac can report the fixtures' own writes after a server has
// started, and that model read would move the held list between two checks. A write through the API still
// tells the feed itself.
const watchState = () => ({ on() {}, close() {} });
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => now, watchState }, github: async () => { probes++; return gh; }, preload: { loader } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const inbox = async (q = '') => { const r = await call('GET', `/api/inbox${q}`, { headers: signed }); return r.status === 200 ? JSON.parse(r.text) : r.status; };

t('the Inbox needs the window signed in', (await call('GET', '/api/inbox')).status, 401);

// ---- AC1, AC2: the same items in needs-you's order, and nothing written
const before = files();
const first = await inbox();
const after = files();
const all = listItems({ settle: false, reads: null }), want = { ...all, items: all.items.filter((i) => !i.theirs && i.key !== STOPPED) };
t('DS-2001 AC1 a stopped flow is in needs-you\'s list for a session, and not in the Inbox', [all.items.filter((i) => i.for_session).map((i) => i.key), first.items?.some((i) => i.key === STOPPED), first.count === first.items?.length], [[STOPPED], false, true]);
t('DS-1861 AC2 another person\'s step is in needs-you\'s list, and not in the Inbox', [all.items.filter((i) => i.theirs).map((i) => i.key), first.items?.some((i) => i.key === 'DS-9')], [['DS-9'], false]);
t('AC1 the Inbox lists needs-you\'s items, in its order', first.items?.map((i) => i.id), want.items.map((i) => i.id));
t('AC1 each item carries its key, kind, repo and waited time', first.items?.map((i) => [i.key, i.kind, i.repo, i.waited_s > 0]),
  want.items.map((i) => [i.key, i.kind, i.repo, true]));
t('AC2 opening the Inbox writes no queue, park or answer file', after, before);
t('AC2 opening the Inbox does not settle, and checks no GitHub', [first.settled, first.settled_at, probes], [false, null, 0]);

// ---- DS-1727: the list is held, saved, read again one child at a time, and GitHub only from the mirror
t('DS-1727 AC5 serving the Inbox runs no gh: SV-3844\'s PR is the mirror\'s to read, and it has none', ghRuns(), []);
t('DS-1727 AC5 every GitHub fact the list read came from the mirror', (first.github_facts ?? []).filter((f) => f.source !== 'mirror'), []);
const saved = join(HOME, '.desk-autopilot', 'ui', 'inbox.json');
t('DS-1727 AC2 the list read is saved to disk', existsSync(saved) && JSON.parse(readFileSync(saved, 'utf8')).list.generated_at, first.generated_at);
const again = await inbox();
t('DS-1727 AC1 a second read is the held list, with the time it was made', again.generated_at, first.generated_at);
// A second server on the same state is the restart.
const PORT2 = await freePort();
const fresh = makeServer({ p: PORT2, log: () => {}, events: { now: () => now, watchState }, github: async () => { probes++; return gh; } });
await new Promise((r) => fresh.listen(PORT2, '127.0.0.1', r));
const ex2 = await callPort(PORT2, 'POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${PORT2}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed2 = { Cookie: String(ex2.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex2.text).loadToken };
const inbox2 = async () => { const r = await callPort(PORT2, 'GET', '/api/inbox', { headers: signed2 }); return r.status === 200 ? JSON.parse(r.text) : r.status; };
const started = Date.now();
const restarted = await inbox2();
const took = Date.now() - started;
t('DS-1727 AC2 after a restart, the first read is the list saved before it', [restarted.generated_at, restarted.items?.map((i) => i.id)], [first.generated_at, first.items.map((i) => i.id)]);
console.log(`     (the restarted server answered its first Inbox read in ${took} ms)`);
// The snapshot reads the feed's model, whose needs-you count is not the one the saved list was read at
// (none: no model had been read): one refresh starts behind it.
const snap = JSON.parse((await callPort(PORT2, 'GET', '/api/snapshot', { headers: signed2 })).text);
t('DS-1727 AC8 the snapshot carries the held list\'s figures for the badge', [snap.inbox?.at, snap.inbox?.count, snap.inbox?.needs_you], [first.generated_at, first.count, null]);
const three = await Promise.all([inbox2(), inbox2(), inbox2()]);
t('DS-1727 AC4 reads while the refresh runs are answered from the held list', three.map((x) => x.generated_at), [first.generated_at, first.generated_at, first.generated_at]);
let landed = null;
for (let i = 0; i < 300 && !landed; i++) {
  await new Promise((r) => setTimeout(r, 50));
  const x = JSON.parse(readFileSync(saved, 'utf8')).list.generated_at;
  if (x !== first.generated_at) landed = x;
}
t('DS-1727 AC3 a moved needs-you count reads the list again behind the reads', landed !== null, true);
await new Promise((r) => setTimeout(r, 500));
t('DS-1727 AC4 one refresh ran for the count and the three reads: the held list moved once',
  [JSON.parse(readFileSync(saved, 'utf8')).list.generated_at, (await inbox2()).generated_at], [landed, landed]);
t('DS-1727 AC8 the refreshed list is held at the snapshot\'s count', JSON.parse(readFileSync(saved, 'utf8')).count, snap.needs_you?.count ?? null);
t('DS-1727 AC5 the refresh ran no gh either', ghRuns(), []);
fresh.close();

// ---- DS-1727 AC6: a record re-reads only its own item; one settled since is a confirmation
const { listItems: listAll } = await import('../desk/bin/needs-you.mjs');
t('DS-1727 AC6 --item lists that item as the whole list does', listAll({ settle: false, reads: null, only: 'SV-3846' }).items.map((i) => [i.id, i.question]),
  listAll({ settle: false, reads: null }).items.filter((i) => i.key === 'SV-3846').map((i) => [i.id, i.question]));
// The server's own folder (ui/: its conversations' registry, the held list) is not a queue, park or answer.
const stateFiles = () => files().filter(([f]) => !/[\\/]\.desk-autopilot[\\/]ui[\\/]/.test(f));
const recordOf = (slug, key) => call('POST', `/api/repos/${slug}/tickets/${key}/record`, { headers: { ...signed, Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resume', text: 'go on' }) });
// DS-1, on the held list, is answered in another window: it leaves its queue.
repo('acme__desk-skills', 3800, {});
const beforeRecord = stateFiles();
const rec = await recordOf('acme__desk-skills', 'DS-1');
t('DS-1727 AC6 an answer to an item the list showed that no batch lists any more is a 200 saying it was already settled',
  [rec.status, JSON.parse(rec.text).already, JSON.parse(rec.text).exit, /already settled elsewhere/.test(JSON.parse(rec.text).stdout)], [200, 'settled', 0, true]);
t('DS-1727 AC6 and records nothing', stateFiles(), beforeRecord);
const never = await recordOf('acme__studia-web', 'SV-9999');
t('DS-1727 AC6 a key the list never showed is still refused, offering nothing', [never.status, JSON.parse(never.text).error?.code], [400, 'action']);
repo('acme__desk-skills', 3800, { 'DS-1': parked('DS-1', 'Use the cached embeddings or rebuild them?', 7) });

// ---- AC3, AC4, AC8: what the detail shows
const item = (key) => first.items.find((i) => i.key === key);
t('AC8 a production-broken park is first, and says so', [first.items[0].key, first.items[0].production_broken], ['SV-4021', true]);
t('AC3 SV-3844\'s question is needs-you\'s, whole', item('SV-3844').question, want.items.find((i) => i.key === 'SV-3844').question);
t('AC3 SV-3844 carries its PR', item('SV-3844').pr, 2699);
t('AC4 a park awaiting approval carries the exact text, line for line', item('SV-3845').approve,
  { kind: 'jira-comment', target: 'SV-3845', body: 'Root cause: the cache key.\nThe fix is in PR #12.' });
t('AC4 a park with nothing to approve carries none', item('DS-1').approve, null);
t('AC9 the next check-in is given', typeof first.next_checkin_at === 'string' && Date.parse(first.next_checkin_at) > Date.now(), true);
const hhmm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
t('AC9 the next check-in is one of the repos\' own Check-in times', ['03:07', '21:43'].includes(hhmm(first.next_checkin_at)), true);
t('AC3 a park with only a draft PR carries the draft', item('SV-3846').pr, 2701);

// ---- AC14: settling runs at most once a minute, and a request while one runs shares it
const s1 = await inbox('?settle=1');
t('AC14 the first press checks GitHub and settles', [probes, s1.settled, s1.settled_at === s1.generated_at, s1.github], [1, true, true, { ok: true }]);
const s2 = await inbox('?settle=1');
t('AC14 a second press within the minute settles nothing more', [probes, s2.settled, s2.settled_at], [1, false, s1.settled_at]);
now += 61_000;
const [a, b] = await Promise.all([inbox('?settle=1'), inbox('?settle=1')]);
t('AC14 two presses at once, a minute on, share one settling list', [probes, a.settled, b.settled, a.generated_at === b.generated_at], [2, true, true, true]);

// ---- AC10, AC11: GitHub not answering, or signed out
now += 61_000;
gh = { ok: false, reason: 'down', detail: 'gh: HTTP 502' };
const down = await inbox('?settle=1');
t('AC10 GitHub not answering: the list still comes, unsettled, with what GitHub said', [down.settled, down.github, down.settled_at, down.items.length], [false, gh, b.settled_at, want.items.length]);
t('AC10 the next plain read still says GitHub did not answer', (await inbox()).github, gh);
await inbox('?settle=1');
t('AC10 Try again checks GitHub again at once, as nothing settled', probes, 4);
gh = { ok: true };
t('AC10 once GitHub answers, it settles', (await inbox('?settle=1')).settled, true);
t('AC10 a 502 from gh reads as GitHub down', githubState('HTTP 502: Bad Gateway (https://api.github.com/rate_limit)'), { ok: false, reason: 'down', detail: 'gh: HTTP 502' });
t('AC11 a 401 from gh reads as signed out', githubState('gh: Bad credentials (HTTP 401)').reason, 'signin');
t('AC11 no gh login reads as signed out', githubState('To get started with GitHub CLI, please run:  gh auth login').reason, 'signin');
t('a reply that names no status says what gh said', githubState('error connecting to api.github.com\n').detail, 'gh: error connecting to api.github.com');

// ---- DS-1842 AC3: after bring-back, the next read lists the item as asked, though no feed count moved
// DS-2 keeps the batch listed: one that is not running and has every item put off is left off the list.
const { addPutOff, putOffEntry } = await import('../desk/bin/not-now.mjs');
repo('acme__desk-skills', 3800, { 'DS-1': parked('DS-1', 'Use the cached embeddings or rebuild them?', 7), 'DS-2': parked('DS-2', 'Which index first?', 7) });
addPutOff(putOffEntry({ ticket: 'DS-1', question: 'Use the cached embeddings or rebuild them?', inputs: {}, by: 'Ben', at: ago(72), days: 7 }), join(HOME, '.desk-autopilot', 'acme__desk-skills'));
now += 61_000;
const offList = await inbox('?settle=1');
const where = (l) => [l.items.some((i) => i.key === 'DS-1'), l.put_off_items.some((i) => i.key === 'DS-1'), l.put_off];
t('DS-1842 the held list has DS-1 put off 3 days ago', [where(offList), where(await inbox())], [[false, true, 1], [false, true, 1]]);
const brought = await call('POST', '/api/repos/acme__desk-skills/tickets/DS-1/bring-back', { headers: { ...signed, Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' });
// A preload meanwhile is not given the list from before the write, which the window would then hold as fresh.
const preloaded = async () => {
  const r = await call('GET', '/api/inbox?settle=0', { headers: { ...signed, 'X-Desk-Preload': '1' } });
  return r.status === 200 ? where(JSON.parse(r.text)) : [r.status, JSON.parse(r.text).error?.code];
};
t('DS-1734 a preload straight after bring-back is not given the list from before it', await preloaded(), [404, 'not_held']);
t('DS-1842 AC3 the read straight after bring-back lists it with the shown items', [brought.status, where(await inbox())], [200, [true, false, 0]]);
t('DS-1734 and once the list is read again a preload is given it', await preloaded(), [true, false, 0]);

server.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
