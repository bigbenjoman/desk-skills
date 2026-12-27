// suite: desk-ui Health and Decisions reads (GET /api/health, GET /api/decisions, and their sidebar badges)
// layer: L2
// covers: desk/bin/desk-ui-health.mjs desk/bin/desk-ui-timing.mjs desk/bin/desk-ui.mjs desk/bin/desk-ui-events.mjs desk/bin/health.mjs desk/bin/installed.mjs
// The server on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, over fixture health
// records, decision logs, an install record, release.json and a merge driver lock, with a source
// checkout made here, so nothing reads your real state, git checkout or GitHub.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-health-');
const HOME = join(T, 'home');
const SRC = join(T, 'desk-skills');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_MAINT_DIR: join(T, 'maintenance'), DESK_SOURCE_CHECKOUT: SRC });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'a7'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const local = (h, m, day = 28) => new Date(2026, 10, day, h, m);
const iso = (h, m, day) => local(h, m, day).toISOString();
const STATE = (slug) => join(HOME, '.desk-autopilot', slug);
const repo = (slug, port) => {
  const root = join(T, 'checkouts', slug);
  mkdirSync(root, { recursive: true });
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n` +
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Check-in times | \`08:00, 17:00\` | \`08:00, 17:00\` |\n`);
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: {} }));
  mkdirSync(STATE(slug), { recursive: true });
};
const WEB = 'acme__studia-web', SKILLS = 'acme__desk-skills';
repo(WEB, 3700);
repo(SKILLS, 3800);
const health = (slug, rec) => writeFileSync(join(STATE(slug), 'health.json'), JSON.stringify(rec));
const pass = { ok: true };
const ALL = (more = {}) => ({ gh: pass, jira: pass, claude: pass, codex: pass, browser: pass, disk: { ok: true, gb: 212, floor: 20, path: '/' }, database: pass, ...more });

// The source checkout: main's head on origin, with origin on GitHub.
const git = (...a) => spawnSync('git', ['-C', SRC, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
mkdirSync(SRC, { recursive: true });
git('init', '-q');
git('commit', '-q', '--allow-empty', '-m', 'one');
const HEAD = git('rev-parse', 'HEAD').stdout.trim();
git('update-ref', 'refs/remotes/origin/main', HEAD);
git('remote', 'add', 'origin', 'git@github.com:bigbenjoman/desk-skills.git');
const INSTALLED = 'c47f43ab'.padEnd(40, '0');
const install = (commit, at = iso(9, 58)) => { mkdirSync(process.env.DESK_HOME, { recursive: true }); writeFileSync(join(process.env.DESK_HOME, 'installed.json'), JSON.stringify({ commit, at })); };
const release = (notified) => { mkdirSync(process.env.DESK_MAINT_DIR, { recursive: true }); writeFileSync(join(process.env.DESK_MAINT_DIR, 'release.json'), JSON.stringify({ notified })); };
const driver = (slug, version) => {
  const d = join(STATE(slug), 'merge-driver', 'repo.lock.d');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'pid'), `${process.pid}\n`);
  writeFileSync(join(d, 'version'), `${version}\n`);
};

let now = local(10, 8).getTime();
const MB = 1024 * 1024;
let rss = 200 * MB; // the server's resident memory, as its memory watch reads it
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
let builds = 0; // the feed's rebuilds, which carry the badges
// The pane cache holds nothing (ttl 0): each check writes a record and reads Health at once, before
// fs.watch has reported the write, and what is tested here is the view; test_desk_ui_panes.mjs tests the cache.
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => now, onBuild: () => { builds += 1; } }, memory: { rss: () => rss, everyMs: 60 * 60 * 1000 }, panes: { ttl: 0 } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const read = async (path) => { const r = await call('GET', path, { headers: signed }); return r.status === 200 ? JSON.parse(r.text) : r.status; };
const row = (h, id) => h.rows.find((r) => r.id === id);

t('Health needs the window signed in', (await call('GET', '/api/health')).status, 401);

// ---- AC2: every check passing
install(HEAD);
health(WEB, { at: iso(10, 7), results: ALL(), failing: [] });
health(SKILLS, { at: iso(10, 2), results: ALL({ jira: undefined, database: undefined }), failing: [] });
let h = await read('/api/health');
t('AC2 every check and desk pass, 8 rows', [h.rows.map((r) => [r.id, r.state]), h.failing, h.total],
  [[['gh', 'ok'], ['jira', 'ok'], ['claude', 'ok'], ['codex', 'ok'], ['browser', 'ok'], ['disk', 'ok'], ['database', 'ok'], ['desk', 'ok']], 0, 8]);
t('AC2 checked at the newest record', h.at, iso(10, 7));
t('the main thread\'s heap and each reader thread\'s, used and total', [Object.keys(h.heaps), h.heaps.threads.map((x) => x.name).includes('loadWire'), [h.heaps.main, ...h.heaps.threads].filter((x) => !(x.used > 0 && x.total >= x.used))], [['main', 'threads'], true, []]);
t('AC2 a passing check names the repos it ran for', row(h, 'jira').text, 'studia-web');
t('AC2 desk up to date', row(h, 'desk').text, `Desk ${HEAD.slice(0, 8)} · up to date with main · every supervisor and merge driver runs the installed code`);

// ---- What a failing row holds and its fix, as the pass applies them
health(WEB, { at: iso(10, 7), failing: ['gh', 'database'],
  results: ALL({ gh: { ok: false, why: 'API rate limit exceeded', kind: 'limit', reset: '10:42' }, database: { ok: false, why: 'no such container', container: 'web-pg' } }),
  reviewer: { ok: false, kind: 'network', why: 'gh api user failed: timeout', fix: "check this machine's connection to GitHub", told: false } });
h = await read('/api/health');
t('a used-up API limit holds nothing, offers no sign-in, and names its reset', [row(h, 'gh').holds, row(h, 'gh').run, row(h, 'gh').fix],
  ['holds no spawn; it clears at its reset', null, 'nothing to do: it is no sign-in, and the GitHub API limit resets at 10:42']);
t('a database fix names the container the failing repo checked', row(h, 'database').fix,
  'start Docker and the container web-pg; the queued tickets spawn on the first pass it answers');
t('a reviewer not yet told holds nothing', row(h, 'reviewer').holds, 'holds nothing until the next pass checks it again');
health(WEB, { at: iso(10, 7), failing: [], results: ALL({ database: { ok: false, why: 'no such container' } }),
  reviewer: { ok: false, kind: 'mismatch', why: 'the gate counts a', fix: 'set §4 Review account', told: true } });
h = await read('/api/health');
t('a database record with no container names the repo, not this server\'s config', row(h, 'database').fix,
  'start Docker and the database container of studia-web; the queued tickets spawn on the first pass it answers');
t('a told reviewer holds review and fix tries', row(h, 'reviewer').holds, 'holds review and fix tries on PRs red only on a verdict check, not spawns');
health(WEB, { at: iso(10, 7), failing: ['database'], results: ALL({ database: { ok: false, why: 'no such container', container: 'web-pg', capped: true } }) });
h = await read('/api/health');
t('a database past its daily restarts says desk will not restart it until tomorrow', row(h, 'database').fix,
  'start Docker and the container web-pg; desk restarted it 2 times today, its limit, and restarts it again no sooner than tomorrow; the queued tickets spawn on the first pass it answers');
health(WEB, { at: iso(10, 7), failing: ['gh'], results: ALL({ gh: { ok: false, why: 'HTTP 503: Service Unavailable', kind: 'server' } }) });
h = await read('/api/health');
t('a server error holds nothing and offers no sign-in, as the pass applies it', [row(h, 'gh').holds, row(h, 'gh').run, row(h, 'gh').fix],
  ['holds no spawn; a later pass tries it again', null, 'none needed: GitHub CLI answered with a server error, which is not a sign-in, and a later pass checks it again']);
health(SKILLS, { at: iso(10, 7), failing: ['gh'], results: ALL({ gh: { ok: false, why: 'not logged in', kind: 'auth' } }) });
h = await read('/api/health');
t('a sign-out in one repo leads the row over a server error in another', [row(h, 'gh').why, row(h, 'gh').holds, row(h, 'gh').run, row(h, 'gh').repos],
  ['not logged in', 'holds every spawn in desk-skills', 'gh auth login', ['desk-skills', 'studia-web']]);
health(SKILLS, { at: iso(10, 7), failing: [], results: ALL(),
  reviewer: { ok: false, kind: 'server', why: 'HTTP 502 once', fix: 'wait for the next pass', told: false } });
health(WEB, { at: iso(10, 7), failing: [], results: ALL(),
  reviewer: { ok: false, kind: 'server', why: 'HTTP 502 for two runs', fix: 'check GitHub status', told: true } });
h = await read('/api/health');
t('a reviewer told of repeated server errors leads its row over an untold one', [row(h, 'reviewer').why, row(h, 'reviewer').holds, row(h, 'reviewer').fix],
  ['HTTP 502 for two runs', 'holds review and fix tries on PRs red only on a verdict check, not spawns', 'check GitHub status']);
// DS-732: the reviewer's runs and since come from failing_runs, as every check's do; a record from
// before it falls back to its reviewer_streak count.
health(WEB, { at: iso(10, 7), failing: [], results: ALL(), failing_runs: { reviewer: { n: 4, since: iso(9, 40) } }, reviewer_streak: { reviewer: { kind: 'server', n: 2 } },
  reviewer: { ok: false, kind: 'server', why: 'HTTP 502 for four runs', fix: 'check GitHub status', told: true } });
health(SKILLS, { at: iso(10, 7), failing: [], results: ALL() });
h = await read('/api/health');
t('DS-732 a reviewer failing for passes says how many and since when', [row(h, 'reviewer').runs, row(h, 'reviewer').since], [4, iso(9, 40)]);
health(WEB, { at: iso(10, 7), failing: [], results: ALL(), reviewer_streak: { reviewer: { kind: 'server', n: 3 } },
  reviewer: { ok: false, kind: 'server', why: 'HTTP 502', fix: 'check GitHub status', told: true } });
h = await read('/api/health');
t('DS-732 a record with only reviewer_streak still counts its runs', [row(h, 'reviewer').runs, row(h, 'reviewer').since], [3, null]);
health(SKILLS, { at: iso(10, 2), results: ALL({ jira: undefined, database: undefined }), failing: [] });
health(WEB, { at: iso(10, 7), results: ALL(), failing: [] });

// ---- AC1: the browser failing for 3 passes; and a check that holds every spawn
health(SKILLS, { at: iso(10, 7), results: ALL({ browser: { ok: false, why: "Playwright can't start Chrome" }, gh: { ok: false, why: 'not logged in', kind: 'auth' } }),
  failing: ['browser', 'gh'], failing_runs: { browser: { n: 3, since: iso(9, 58) }, gh: { n: 2, since: iso(10, 0) } } });
h = await read('/api/health');
const b = row(h, 'browser');
t('AC1 the browser row: why, passes, since', [b.state, b.why, b.runs, b.since], ['failed', "Playwright can't start Chrome", 3, iso(9, 58)]);
const { SIGNIN_CMD } = await import('../desk/bin/upload-queue.mjs');
t('AC1 the browser holds what health.mjs says it holds, with its sign-in to copy', [b.holds, b.run], ['holds screenshot uploads, not spawns', SIGNIN_CMD]);
t('AC1 gh holds every spawn in desk-skills, fixed by gh auth login', [row(h, 'gh').holds, row(h, 'gh').run, row(h, 'gh').runs], ['holds every spawn in desk-skills', 'gh auth login', 2]);
t('AC1 the failing count', h.failing, 2);

// ---- AC4: main's tests check failed on its head, which is not installed
install(INSTALLED);
release({ sha: HEAD, by: SKILLS, text: 'x' });
h = await read('/api/health');
t('AC4 the desk row says main failed and what you stay on', [row(h, 'desk').state, row(h, 'desk').text],
  ['failed', `main's tests check failed on ${HEAD.slice(0, 8)}, so it wasn't installed. You stay on c47f43ab.`]);
t('AC4 See the check links the commit\'s checks', row(h, 'desk').link, `https://github.com/bigbenjoman/desk-skills/commit/${HEAD}/checks`);

// ---- AC4 from the install clone: the release fetches main into <desk home>/src, never the source
// checkout, so a failure on a commit only the clone has fetched still shows.
const CLONE = join(process.env.DESK_HOME, 'src');
const cgit = (...a) => spawnSync('git', ['-C', CLONE, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
mkdirSync(CLONE, { recursive: true });
cgit('init', '-q');
cgit('commit', '-q', '--allow-empty', '-m', 'two');
const NEXT = cgit('rev-parse', 'HEAD').stdout.trim();
cgit('update-ref', 'refs/remotes/origin/main', NEXT);
cgit('remote', 'add', 'origin', 'git@github.com:bigbenjoman/desk-skills.git');
release({ sha: NEXT, by: SKILLS, text: 'x' });
h = await read('/api/health');
t('AC4 a failure only the install clone has fetched shows, with its check', [row(h, 'desk').state, row(h, 'desk').text, row(h, 'desk').link],
  ['failed', `main's tests check failed on ${NEXT.slice(0, 8)}, so it wasn't installed. You stay on c47f43ab.`, `https://github.com/bigbenjoman/desk-skills/commit/${NEXT}/checks`]);
rmSync(CLONE, { recursive: true, force: true });

// ---- AC3: studia-web's merge driver on old desk code
release(null);
driver(WEB, 'oldoldold');
h = await read('/api/health');
t('AC3 the desk row is moving, since the install', [row(h, 'desk').state, row(h, 'desk').text, row(h, 'desk').since],
  ['moving', "studia-web's merge driver runs old desk code. It moves to the installed code when it next waits between loops.", iso(9, 58)]);
driver(WEB, INSTALLED);
h = await read('/api/health');
t('AC3 once it runs the installed code, the row passes, naming main not installed', [row(h, 'desk').state, row(h, 'desk').text],
  ['ok', `Desk c47f43ab · main at ${HEAD.slice(0, 8)} not installed yet · every supervisor and merge driver runs the installed code`]);

// ---- A loaded supervisor on old desk code: only a reinstall moves it, so the row says so with the command
// (whether launchd has it loaded is desk-q-model's stallOf, which this server cannot fake, so the row is built directly)
const { deskRow } = await import('../desk/bin/desk-ui-health.mjs');
const inputs = { installed: { commit: INSTALLED, at: iso(9, 58) }, failed: null, head: HEAD, remote: 'git@github-work:bigbenjoman/desk-skills.git', src: SRC, drivers: [] };
const names = new Map([[SKILLS, 'desk-skills'], [WEB, 'studia-web']]);
let dr = deskRow({ ...inputs, supervisors: [SKILLS] }, { names });
t('a stale supervisor is the desk row, with ./install.sh to copy', [dr.state, dr.text, dr.run],
  ['stale', "desk-skills' supervisor runs old desk code. Run ./install.sh in desk-skills.", `cd ${SRC} && ./install.sh`]);
dr = deskRow({ ...inputs, supervisors: [SKILLS, WEB], drivers: [{ slug: WEB, version: 'oldoldold' }] }, { names });
t('two stale supervisors come before a moving driver', [dr.state, dr.text], ['stale', 'The supervisors of desk-skills and studia-web run old desk code. Run ./install.sh in desk-skills.']);
dr = deskRow({ ...inputs, failed: { sha: HEAD } }, { names });
t('See the check reads an ssh host alias origin', dr.link, `https://github.com/bigbenjoman/desk-skills/commit/${HEAD}/checks`);

// ---- AC5, AC6: decisions since the 08:00 check-in
const dec = (id, ticket, at, more = {}) => ({ id, at, repo: 'acme/x', ticket, question: `Q ${id}?`, options: ['a', 'b'], chose: 'a', category: 'engineering', pr: null, source: 'worker', ...more });
let d = await read('/api/decisions');
t('AC6 none since the 08:00 check-in', [d.since, d.checkin, d.items], [iso(8, 0), true, []]);
const lines = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
writeFileSync(join(STATE(SKILLS), 'decisions.jsonl'), `${lines([
  dec('d1', 'DS-679', iso(9, 43)), dec('d0', 'DS-679', iso(7, 59)), dec('d2', 'DS-563', iso(9, 12)),
  { kind: 'check', id: 'c1', ticket: 'DS-563', at: iso(9, 0), question: 'Q?', checked: 'x', showed: 'y' },
  { override_of: 'd2', ticket: 'DS-563', chose: 'b', by: 'ben', at: iso(9, 30) },
])}\n`);
writeFileSync(join(STATE(WEB), 'decisions.jsonl'), `${lines([dec('w1', 'SV-1', iso(8, 31), { options: ['x', 'y', 'z'], chose: 'y' })])}\n`);
d = await read('/api/decisions');
t('AC5 the calls since 08:00, newest first, no check and none before', d.items.map((i) => [i.id, i.repo, i.ticket]),
  [['d1', 'desk-skills', 'DS-679'], ['d2', 'desk-skills', 'DS-563'], ['w1', 'studia-web', 'SV-1']]);
t('AC5 each keeps its question and options as logged', [d.items[2].question, d.items[2].options, d.items[2].chose], ['Q w1?', ['x', 'y', 'z'], 'y']);
t('AC5 an override is applied', [d.items[1].chose, d.items[1].was, d.items[1].by], ['b', 'a', 'ben']);
d = await read(`/api/decisions?since=${encodeURIComponent(iso(7, 0))}`);
t('since= reads from that time, not the check-in', [d.checkin, d.items.map((i) => i.id)], [false, ['d1', 'd2', 'w1', 'd0']]);
t('a since that is no ISO time is 400', await read('/api/decisions?since=yesterday'), 400);
const routing = await read('/api/decisions?of=routing');
t('DS-1877 the router\'s decisions are a list of their own, holding none of these, and not fresh with no owner to read for', [routing.items, routing.next, routing.state, routing.stale], [[], null, 'absent', true]);

// ---- AC8, AC9: the badges ride the snapshot
const snap = await read('/api/snapshot');
const counts = ({ rev, ...b }) => b;
t('the snapshot carries the badges', [counts(snap.health), counts(snap.decisions)], [{ failing: 2, total: 8 }, { count: 3, since: iso(8, 0) }]);
// An override changes what Decisions shows but not its count; a new reason, Health's row but not its count.
writeFileSync(join(STATE(WEB), 'decisions.jsonl'), `${lines([dec('w1', 'SV-1', iso(8, 31), { options: ['x', 'y', 'z'], chose: 'y' }),
  { override_of: 'w1', ticket: 'SV-1', chose: 'z', by: 'ben', at: iso(9, 50) }])}\n`);
health(SKILLS, { at: iso(10, 7), results: ALL({ browser: { ok: false, why: 'profile locked' }, gh: { ok: false, why: 'not logged in', kind: 'auth' } }),
  failing: ['browser', 'gh'], failing_runs: { browser: { n: 3, since: iso(9, 58) }, gh: { n: 2, since: iso(10, 0) } } });
const moved = await read('/api/snapshot');
t('the badges\' rev moves with the detail while the counts stay', [counts(moved.health), counts(moved.decisions), moved.health.rev !== snap.health.rev, moved.decisions.rev !== snap.decisions.rev],
  [{ failing: 2, total: 8 }, { count: 3, since: iso(8, 0) }, true, true]);
now += 60_000;
t('the clock alone does not move Health\'s rev', (await read('/api/snapshot')).health.rev, moved.health.rev);

// health.mjs keeps failing_runs as runs go
const { markFailed } = await import('../desk/bin/health.mjs');
markFailed('disk', 'no room', { state: STATE(WEB), slug: WEB, now: local(10, 9).getTime() });
markFailed('disk', 'no room', { state: STATE(WEB), slug: WEB, now: local(10, 10).getTime() });
t('markFailed counts the runs and keeps since', JSON.parse(readFileSync(join(STATE(WEB), 'health.json'), 'utf8')).failing_runs, { disk: { n: 2, since: iso(10, 9) } });
health(WEB, { at: iso(10, 7), failing: [], results: ALL(), failing_runs: { reviewer: { n: 2, since: iso(10, 0) } }, reviewer: { ok: false, kind: 'mismatch', why: 'x', told: true } });
markFailed('disk', 'no room', { state: STATE(WEB), slug: WEB, now: local(10, 9).getTime() });
t('DS-732 markFailed keeps a failing reviewer\'s runs', JSON.parse(readFileSync(join(STATE(WEB), 'health.json'), 'utf8')).failing_runs,
  { reviewer: { n: 2, since: iso(10, 0) }, disk: { n: 1, since: iso(10, 9) } });

// ---- AC4: desk-ui's resident memory over its 600 MB budget for over 5 minutes is a warning on Health
health(WEB, { at: iso(10, 7), failing: [], results: ALL() });
health(SKILLS, { at: iso(10, 7), failing: [], results: ALL() });
const memRow = async () => row(await read('/api/health'), 'memory') ?? null;
now = local(11, 0).getTime();
t('AC4 memory under the budget shows no warning', await memRow(), null);
rss = 712 * MB;
t('AC4 memory just over the budget shows none yet', await memRow(), null);
now = local(11, 5).getTime();
t('AC4 nor at exactly 5 minutes over', await memRow(), null);
const settle = () => new Promise((r) => setTimeout(r, 1500)); // past the feed's debounce, so a changed() has rebuilt
await settle();
const quiet = builds;
await settle();
t('AC4 with nothing written, the feed does not rebuild by itself', builds, quiet);
now = local(11, 5).getTime() + 1000;
rss = 650 * MB;
h = await read('/api/health');
await settle();
t('AC4 the warning starting on the clock alone rebuilds the feed, so the badge and an open Health screen move', builds > quiet, true);
t('AC4 over the budget for over 5 minutes is a failing row naming the size', [row(h, 'memory')?.state, row(h, 'memory')?.why, row(h, 'memory')?.since],
  ['failed', 'desk-ui holds 650 MB, over its 600 MB budget', iso(11, 0)]);
t('AC4 the row comes before desk\'s own and offers the restart', [h.rows.at(-2).id, /^launchctl kickstart -k gui\/\d+\/com\.desk-skills\.ui$/.test(row(h, 'memory').run)], ['memory', true]);
const memBadge = (await read('/api/snapshot')).health;
t('AC4 the sidebar and tray badge counts the memory row as Health does', [memBadge.failing, memBadge.total], [h.failing, h.total]);
rss = 590 * MB;
t('AC4 the warning clears once memory is back under the budget', await memRow(), null);
const clearedBadge = (await read('/api/snapshot')).health;
t('AC4 and the badge stops counting it, its rev moving', [clearedBadge.failing, clearedBadge.total, clearedBadge.rev !== memBadge.rev], [h.failing - 1, h.total - 1, true]);
rss = 700 * MB;
now += 60 * 1000;
t('AC4 and going over again starts the 5 minutes again', await memRow(), null);
const { memoryWatch } = await import('../desk/bin/desk-ui-timing.mjs');
let wNow = 0, wRss = 601 * MB;
const w = memoryWatch({ rss: () => wRss, now: () => wNow });
w.sample();
wNow = 4 * 60 * 1000; wRss = 300 * MB; w.sample();
wNow = 4 * 60 * 1000 + 1; wRss = 900 * MB; w.sample();
wNow = 6 * 60 * 1000; w.sample();
t('AC4 a sample under the budget between two over it restarts the hold', w.over(), null);

// ---- What a read made on the main thread leaves is collected before the next Health answer, a held one too
const HELD_PORT = await freePort();
const holding = makeServer({ p: HELD_PORT, log: () => {}, events: { now: () => now }, memory: { rss: () => rss, everyMs: 60 * 60 * 1000 }, panes: { ttl: 60_000 } });
await new Promise((r) => holding.listen(HELD_PORT, '127.0.0.1', r));
const heldEx = await callPort(HELD_PORT, 'POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${HELD_PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const heldHealth = async () => { const r = await callPort(HELD_PORT, 'GET', '/api/health', { headers: { Cookie: String(heldEx.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(heldEx.text).loadToken } }); return { etag: r.headers.etag, used: JSON.parse(r.text).heaps.main.used }; };
await heldHealth();
const beforeRead = await heldHealth();
for (let i = 0; i < 12; i++) new Array(MB).fill(i + 0.5);
const afterRead = await heldHealth();
t('AC3 a held Health answer counts none of the garbage a read has left since', [afterRead.etag === beforeRead.etag, afterRead.used - beforeRead.used < 32 * MB || `${Math.round((afterRead.used - beforeRead.used) / MB)} MB more`], [true, true]);
holding.close();

server.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
