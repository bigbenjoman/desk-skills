// suite: desk-ui Repos and Queue reads (GET /api/repos, GET /api/repos/<id>, the figures the rows draw from)
// layer: L1
// covers: desk/bin/desk-ui.mjs desk/bin/desk-q-model.mjs
// The server in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port: four
// configured repos, one folder whose setup was never finished, and a passes.jsonl that holds twelve
// ready tickets behind DS-606 on a shared file.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-repos-');
const HOME = join(T, 'home');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md') });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 30` | x |\n');
const TOKEN = ['tok', 'r7'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60e3;
// `m` minutes ago, kept in today (the local day the done figure counts) for m up to 60, newest last:
// in the first hour of a day the span since midnight is shared out in the same order instead.
const DAY0 = new Date(NOW).setHours(0, 0, 0, 0);
const agoToday = (m) => NOW - Math.min(m * MIN, ((NOW - DAY0) * m) / 61);
// Each repo: its config, its queue and, where `pass` is given, a session's heartbeat at that time.
function repo(slug, port, tickets, { pass = null, concurrency = 2 } = {}) {
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, slug)}\` |\n\n`
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Autopilot worker concurrency | \`2 / 30\` | \`2 / 30\` |\n\n`
    + '## 4. Tools\n\n| Field | Value |\n|---|---|\n| Jira site | `jira.example.net` |\n');
  const qp = join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(qp, JSON.stringify({ version: 1, batch: 'b', concurrency, tickets }));
  const state = join(HOME, '.desk-autopilot', slug);
  mkdirSync(join(state, 'orchestrators'), { recursive: true });
  if (pass != null) writeFileSync(join(state, 'orchestrators', 'o.json'), JSON.stringify({ queue: qp, batch: 'b', pid: process.pid, at: iso(pass), pass: iso(pass), next: iso(NOW + 10 * MIN) }));
  return state;
}

// desk-skills: DS-606 running holds its one worker, and twelve ready tickets wait for it on a shared file.
const READY = Array.from({ length: 12 }, (_, i) => `DS-${610 + i}`);
const skills = repo('acme__desk-skills', 3900, {
  'DS-606': { key: 'DS-606', state: 'running', stage: 4 },
  ...Object.fromEntries(READY.map((k) => [k, { key: k, state: 'triaged' }])),
  'DS-672': { key: 'DS-672', state: 'running', stage: 0 },
  'DS-673': { key: 'DS-673', state: 'parked', held_by: 'DS-672', park: { question: 'held by orchestrator: blocked by DS-672' } },
  'DS-590': { key: 'DS-590', state: 'done', merged_at: iso(agoToday(60)), result: { pr: 640 } },
  'DS-591': { key: 'DS-591', state: 'done', merged_at: iso(agoToday(30)), result: { pr: 641 } },
}, { pass: NOW - MIN, concurrency: 2 });
writeFileSync(join(skills, 'passes.jsonl'), `${JSON.stringify({ at: iso(NOW - MIN), collisions: READY.map((k) => ({ key: k, with: ['DS-606'], files: ['skills/desk-pr/scripts/upload.mjs'] })) })}\n`);
mkdirSync(join(skills, 'triage'), { recursive: true });
writeFileSync(join(skills, 'triage', 'DS-615.json'), JSON.stringify({ summary: 'autopilot: a park waiting on a PR', lane: 'A', size: 'M' }));
// studia-web: three tickets parked on a question each.
repo('acme__studia-web', 3910, Object.fromEntries(['SV-1', 'SV-2', 'SV-3'].map((k) => [k, { key: k, state: 'parked', park: { question: `${k}: which copy?` } }])), { pass: NOW - 120 * MIN });
// studia-zendesk: one waiting for a question, nothing running.
repo('acme__studia-zendesk', 3920, { 'ZD-1': { key: 'ZD-1', state: 'parked', park: { question: 'pick a macro' } }, 'ZD-2': { key: 'ZD-2', state: 'triaged' } }, { pass: NOW - 2 * MIN });
// ai-agents: a session runs its batch.
repo('acme__ai-agents', 3930, { 'AA-1': { key: 'AA-1', state: 'running' } }, { pass: NOW - MIN });
// forewatt: a folder setup began and never wrote config.md.
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__forewatt'), { recursive: true });

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const Q = await import('../desk/bin/desk-q-model.mjs');
const { addAsk } = await import('../desk/bin/asks.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {} });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const get = async (path) => { const r = await call('GET', path, { headers: signed }); return { status: r.status, body: (() => { try { return JSON.parse(r.text); } catch { return null; } })() }; };

t('the Repos read needs the window signed in', (await call('GET', '/api/repos')).status, 401);
t('the Queue read needs the window signed in', (await call('GET', '/api/repos/acme__desk-skills')).status, 401);
t('a POST to the Repos read is refused', (await call('POST', '/api/repos', { headers: { ...signed, Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 405);

// ---- AC1: one row per repo, each count desk-q's JSON home view's
const repos = (await get('/api/repos')).body;
const home = Q.homeJson(Q.loadRepos(Date.now()), { all: true, now: Date.now() });
const COLS = ['running', 'ready', 'merging', 'waiting', 'needs_you', 'put_off', 'done', 'all_done_by', 'workers'];
const pick = (r) => [r.slug, ...COLS.map((c) => r[c])];
t('AC1 one row per configured repo', repos.repos.map((r) => r.slug).sort(), ['acme__ai-agents', 'acme__desk-skills', 'acme__studia-web', 'acme__studia-zendesk']);
t('AC1 every count equals desk-q --json home --all', repos.repos.map(pick).sort(), home.repos.map(pick).sort());
t('AC1 every row has its last pass', repos.repos.every((r) => typeof r.last_pass === 'string' && r.last_pass_at), true);
const ds = repos.repos.find((r) => r.slug === 'acme__desk-skills');
t('AC1 desk-skills: 2 running, 12 ready, 1 waiting, 2 done', [ds.running, ds.ready, ds.waiting, ds.done], [2, 12, 1, 2]);

// ---- AC3: twelve ready with no free slot, DS-606 holding them
t('AC3 desk-skills has 12 ready with no free slot', ds.workers.ready_no_place, 12);
t('AC3 the scripts\' ready_no_slot still counts slot holds alone, not the shared-file ones', ds.workers.ready_no_slot, 0);
t('AC3 the holder is DS-606, holding all 12, and it is running', ds.no_slot_holders, [{ key: 'DS-606', ready: 12, state: 'running' }]);

// ---- AC4, AC5: who runs the passes and whether the supervisor is off
const aa = repos.repos.find((r) => r.slug === 'acme__ai-agents');
t('AC5 a session runs ai-agents, live', [aa.live, aa.run_by, aa.supervisor_off], [true, 'session', false]);
const off = Q.loadRepos(Date.now());
const web = off.find((r) => r.slug === 'acme__studia-web');
web.run = { ...web.run, by: 'supervisor', agent: 'off' };
const webRow = Q.homeJson(off, { all: true, now: Date.now() }).repos.find((r) => r.slug === 'acme__studia-web');
t('AC4 a supervisor that is off reads as off, its last pass kept', [webRow.supervisor_off, webRow.run_by, Math.round((Date.now() - Date.parse(webRow.last_pass_at)) / 60e3)], [true, 'supervisor', 120]);
t('AC13 the Queue says the supervisor is off too', Q.queuePageJson(Q.repoPlace(off, 'acme__studia-web')).passes.supervisor_off, true);

// ---- AC6: a folder with no config.md
t('AC6 the unfinished setup is listed as not set up, and only it', repos.not_set_up, [{ slug: 'acme__forewatt', name: 'forewatt' }]);

// ---- AC9, AC10: the Queue's groups and rows
t('an id no repo has is a 404', (await get('/api/repos/acme__nope')).status, 404);
t('an id that is a path is no repo: a 404', (await get('/api/repos/..%2Fetc')).status, 404);
const q = (await get('/api/repos/acme__desk-skills')).body;
t('the Queue names its repo', [q.id, q.repo, q.error, q.jira_browse], ['acme__desk-skills', 'desk-skills', null, 'https://jira.example.net/browse/']);
const byGroup = (g) => q.rows.filter((r) => r.group === g).map((r) => r.key);
t('AC9 the running group', byGroup('running'), ['DS-606', 'DS-672']);
t('AC9 the ready group, in spawn order', byGroup('ready'), READY);
t('AC9 the waiting group', byGroup('waiting'), ['DS-673']);
t('AC9 the done group, newest merge first', byGroup('done'), ['DS-591', 'DS-590']);
t('AC9 every unfinished row has its spawn position, state, need, starts and ships',
  q.rows.filter((r) => r.group !== 'done' && !r.kind).every((r) => Number.isInteger(r.pos) && r.state && typeof r.need === 'string' && typeof r.starts === 'string' && typeof r.ships === 'string'), true);
t('a row carries only the fields the Queue draws', [...new Set(q.rows.flatMap((r) => Object.keys(r)))].filter((k) => !['key', 'kind', 'group', 'state', 'stage', 'pos', 'need', 'holders', 'behind', 'starts', 'ships', 'title', 'lane', 'size', 'batch'].includes(k)), []);
const webQ = (await get('/api/repos/acme__studia-web')).body;
t("the Queue's Needs you rows are as many as its header's count", [webQ.rows.filter((r) => r.group === 'needs').length, webQ.figures.needs_you], [3, 3]);
t("DS-1880 AC1 each Queue holds only its own repo's tickets", [q.rows.every((r) => r.key.startsWith('DS-')), webQ.rows.map((r) => r.key).sort(), webQ.figures.running, webQ.figures.ready], [true, ['SV-1', 'SV-2', 'SV-3'], 0, 0]);
t('DS-1880 AC2 a refused Queue read gives no rows and no figures', Object.keys((await get('/api/repos/acme__nope')).body), ['error']);
t("DS-1880 a running row carries its worker's stage, a ready one none", ['DS-606', 'DS-615'].map((k) => q.rows.find((r) => r.key === k).stage), [4, null]);
const r615 = q.rows.find((r) => r.key === 'DS-615');
t('AC10 DS-615 waits for DS-606 on a shared file', [r615.state, r615.holders, r615.need, r615.title], ['ready', ['DS-606'], 'waits for DS-606 (shared files)', 'autopilot: a park waiting on a PR']);
t('a waiting ticket names the blocker it is behind', q.rows.find((r) => r.key === 'DS-673').behind, ['DS-672']);
t('the Queue carries the repo figures the header counts from', [q.figures.running, q.figures.ready, q.figures.done], [ds.running, ds.ready, ds.done]);
t('the Queue says who runs the passes', [q.passes.live, q.passes.run_by], [true, ds.run_by]);

// ---- a repo with no batch whose session asked the person something: its Queue's header counts the ask its rows show
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__lone'), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__lone', 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'acme__lone')}\` |\n\n`);
const loneState = join(HOME, '.desk-autopilot', 'acme__lone');
mkdirSync(loneState, { recursive: true });
addAsk(loneState, 'add the deploy key to the repo settings', NOW);
const lone = (await get('/api/repos/acme__lone')).body;
t('a repo with no batch but an ask: its Needs you rows and its header count agree', [lone.error, lone.rows.filter((r) => r.group === 'needs').map((r) => r.kind), lone.figures?.needs_you], [null, ['ask'], 1]);

// ---- a merged row led by a standing batch with no queue, beside a named batch with one: its rows are the named batch's
const named = Q.loadRepos(Date.now()).find((r) => r.slug === 'acme__desk-skills');
const standing = { ...named, batch: null, q: null, rows: [], prs: [], done: 0, workers: null };
const merged = Q.queuePageJson(Q.repoRow([standing, { ...named, batch: 'b2' }]));
t('a queueless lead beside a named batch: the Queue lists the named batch, as its header counts', [merged.rows.filter((r) => r.group === 'ready').length, merged.figures?.ready], [12, 12]);

// ---- a batch of a merged row that cannot be read: the Queue says so, as desk-q's head does
const partly = Q.queuePageJson(Q.repoRow([{ ...named, batch: 'b2' }, { ...named, batch: 'bad', id: 'acme__desk-skills:bad', error: 'Unexpected end of JSON input' }]));
t('an unreadable batch is named in the Queue', partly.unreadable, ["Batch bad's queue is unreadable, so its tickets are not counted: Unexpected end of JSON input"]);
t('a Queue with every batch read names none', q.unreadable, []);

// ---- a holder in another batch is recorded as "<key> in batch <x>": the row and the Repos card name its key
const across = Q.queuePageJson({ ...named, passHolds: { 'DS-615': { with: ['DS-999 in batch other'], holds: [] } } }).rows.find((r) => r.key === 'DS-615');
t('a holder in another batch is held by its key', [across.holders, across.need], [['DS-999'], 'waits for DS-999 in batch other (shared files)']);

// ---- the Done group lists what the header's done figure counts: done today, archived ones included,
// and not a live ticket done another day
repo('acme__done-days', 3940, {
  'DD-1': { key: 'DD-1', state: 'done', merged_at: iso(agoToday(5)), result: { pr: 1 } },
  'DD-2': { key: 'DD-2', state: 'done', merged_at: iso(NOW - 3 * 24 * 60 * MIN), result: { pr: 2 } },
}, { pass: NOW - MIN });
writeFileSync(join(process.env.DESK_HOME, 'repos', 'acme__done-days', 'queue.archive.json'),
  JSON.stringify({ tickets: { 'DD-0': { key: 'DD-0', state: 'done', merged_at: iso(agoToday(10)), result: { pr: 0 } } } }));
const daysQ = (await get('/api/repos/acme__done-days')).body;
const doneRows = daysQ.rows.filter((r) => r.group === 'done').map((r) => r.key);
t("the Done group's rows are the header's done figure", [doneRows, daysQ.figures.done], [['DD-1', 'DD-0'], 2]);

// ---- a repo whose slug has a space (a remote-less checkout's): its Queue opens
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'local__my app-1a2b'), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'local__my app-1a2b', 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, 'my app')}\` |\n\n`);
t('a slug with a space opens its Queue', (await get('/api/repos/local__my%20app-1a2b')).status, 200);

server.close();
if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
