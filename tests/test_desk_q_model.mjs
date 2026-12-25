// suite: desk-q's model builds the home view's JSON on its own and loads no terminal code, with the health watchdog's failing checks
// layer: L2
// covers: desk/bin/desk-q-model.mjs desk/bin/desk-q.mjs desk/bin/desk-q-health.mjs tests/desk_q_env.mjs
// A Node process that imports desk-q-model.mjs alone builds home's JSON for a fixture repo under a
// throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT, and it matches `desk-q --json home` for the same
// state; and a resolve hook in that process sees every module it loads, through the build too, and
// neither node:readline nor desk-q.mjs is among them. launchctl and vm_stat are fakes on PATH and
// available memory is pinned (DESK_MEM_AVAIL_GB), so nothing reads launchd or this computer's memory.
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOGIN_VARS, cleanEnv } from './desk_q_env.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };

const DESK_BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const MODEL = join(DESK_BIN, 'desk-q-model.mjs');
const DESK_Q = join(DESK_BIN, 'desk-q.mjs');

const T = scratch('desk-q-model-');
const BIN = join(T, 'bin');
mkdirSync(BIN);
const fake = (name, body) => writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
fake('vm_stat', `echo 'Mach Virtual Memory Statistics: (page size of 4096 bytes)'; echo 'Pages free: 1000000.'`);
fake('launchctl', 'exit 1');
// A login of the caller's own, as a worker's shell has.
process.env.CLAUDE_CONFIG_DIR = join(T, 'caller-login');
// Each process reads available memory for itself, so a live reading would differ between the two builds.
const env = cleanEnv({ HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), DESK_REPO_DIR: T, DESK_MEM_AVAIL_GB: '12', PATH: `${BIN}${delimiter}${process.env.PATH}` });
t('a desk-q run is given no login of the shell that runs the suite', LOGIN_VARS.filter((k) => k in env), []);
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

// One repo with a batch: a running ticket and a triaged one.
const slug = 'acme__alpha';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n'
  + '| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const queuePath = join(env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(dirname(queuePath), { recursive: true });
writeFileSync(queuePath, JSON.stringify({ version: 1, batch: 'alpha', concurrency: 2, tickets: {
  'ALPHA-1': { key: 'ALPHA-1', state: 'running', stage: '4/9' },
  'ALPHA-2': { key: 'ALPHA-2', state: 'triaged', lane: 'A' },
} }));
// Its orchestrator beat a minute ago, so home shows the batch as live rather than hiding a quiet one.
const orchestrators = join(env.HOME, '.desk-autopilot', slug, 'orchestrators');
mkdirSync(orchestrators, { recursive: true });
writeFileSync(join(orchestrators, 'q.json'), JSON.stringify({ queue: queuePath, batch: 'alpha', pid: 1, at: new Date(Date.now() - 60_000).toISOString() }));

// Every age is read against its own process's clock, so the two builds are compared without them.
const timeless = (v) => (Array.isArray(v) ? v.map(timeless)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !['generated_at', 'as_of', 'age_s'].includes(k)).map(([k, x]) => [k, timeless(x)])) : v);

// A Node process that records every module it resolves (import, import() and require alike, a query
// string dropped) while it imports `mod` and runs `build`, and prints { out, loaded }.
const traced = (mod, build) => `import { registerHooks } from 'node:module';
const loaded = new Set();
registerHooks({ resolve(s, c, next) { const r = next(s, c); loaded.add(r.url.replace(/[?#].*$/, '')); return r; } });
const m = await import(${JSON.stringify(pathToFileURL(mod).href)});
const out = ${build};
console.log(JSON.stringify({ out, loaded: [...loaded] }));`;
const node = (args) => execFileSync(process.execPath, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = (mod, build) => JSON.parse(node(['--input-type=module', '-e', traced(mod, build)]));
const terminal = (urls) => urls.filter((u) => u === 'node:readline' || u.endsWith('/desk-q.mjs'));

// ---- AC1: the model alone builds what desk-q --json home prints ---------------------------------
const alone = run(MODEL, '(() => { const now = Date.now(); return m.homeJson(m.loadRepos(now), { now }); })()');
const fromModel = alone.out;
const fromCli = JSON.parse(node([DESK_Q, '--json', 'home']));
t('the fixture repo is on home, its ticket running', fromModel.repos.map((r) => [r.name, r.running]), [['alpha', 1]]);
if (!t('AC1 the model alone builds the home JSON desk-q --json home prints, ages aside', timeless(fromModel), timeless(fromCli))) {
  console.log(JSON.stringify(fromModel, null, 2));
  console.log(JSON.stringify(fromCli, null, 2));
}
t('AC1 the plain lines are the same too', fromModel.lines, fromCli.lines);

// ---- AC2: what the model loads holds neither node:readline nor desk-q.mjs -----------------------
t('the hook saw the model\'s own imports (needs-you.mjs among them)', alone.loaded.some((u) => u.endsWith('/needs-you.mjs')), true);
t('AC2 importing the model and building home loads neither node:readline nor desk-q.mjs', terminal(alone.loaded), []);
t('importing desk-q.mjs does load both, so the hook would see them',
  terminal(run(DESK_Q, 'null').loaded).map((u) => u.replace(/^.*\//, '')).sort(), ['desk-q.mjs', 'node:readline']);

// ---- home's usage percent: each window's use as windowUse reads it, null with no reading (DS-734) --
const pctOf = (r, now) => (r?.at == null ? null : Object.fromEntries(['five_hour', 'seven_day'].map((k) => [k, r[k] && !r.none?.includes(k) ? (r[k].resetsAt * 1000 <= now ? 0 : Math.round(r[k].utilization * 100)) : null])));
t('home\'s usage.pct is each window\'s use from its reading', fromModel.usage.pct, pctOf(fromModel.usage.reading, Date.parse(fromModel.generated_at)));
const repoUsage = run(MODEL, '(() => { const now = Date.now(); const rs = m.loadRepos(now); return m.repoJson(rs, rs[0], { now }).usage; })()').out;
t('the repo view carries usage.pct the same way', [Object.hasOwn(repoUsage, 'pct'), repoUsage.pct], [true, pctOf(repoUsage.reading, Date.now())]);

// ---- home's health figure: the checks the health watchdog last found failing (DS-734) ------------
t('with no health run recorded, nothing is failing', fromModel.health, { failing: [] });
const stateDir = run(MODEL, 'm.loadRepos(Date.now())[0].stateDir').out;
mkdirSync(stateDir, { recursive: true });
writeFileSync(join(stateDir, 'health.json'), JSON.stringify({ at: new Date().toISOString(), results: {}, failing: ['jira', 'gh'] }));
t('home names each check the batch\'s last health run found failing', run(MODEL, '(() => { const now = Date.now(); return m.homeJson(m.loadRepos(now), { now }).health; })()').out, { failing: ['gh', 'jira'] });

// ---- DS-1800 AC4: a health hold's line names the check holding and how long it has held ----------
const NOW1800 = Date.parse('2026-12-09T12:00:00Z');
writeFileSync(join(stateDir, 'health.json'), JSON.stringify({ at: new Date(NOW1800).toISOString(), results: {}, failing: ['database'], holding: ['database'],
  since: { database: new Date(NOW1800 - (2 * 60 + 10) * 60000).toISOString() } }));
const clock1800 = new Date(NOW1800 - (2 * 60 + 10) * 60000).toTimeString().slice(0, 5);
const held1800 = (detail) => run(join(DESK_BIN, 'desk-q-health.mjs'), `m.healthHeld({ cause: 'health', scope: 'repo', detail: ${JSON.stringify(detail)} }, (await import(${JSON.stringify(pathToFileURL(MODEL).href)})).loadRepos(${NOW1800})[0], ${NOW1800})`).out;
t('DS-1800 AC4 the hold names its check, since when and its age', held1800('a failing health check (database) holds every spawn'), `the local database health check has held new workers since ${clock1800} (2h 10m)`);
t('DS-1800 AC4 with no check in its words, the record names it', held1800(''), `the local database health check has held new workers since ${clock1800} (2h 10m)`);
writeFileSync(join(stateDir, 'health.json'), JSON.stringify({ at: new Date(NOW1800).toISOString(), results: {}, failing: [] }));
t('DS-1800 with no record of it, only that a check is failing', held1800(''), 'a health check is failing');

// ---- The live session read crosses the wire, so a listing read from desk-ui never reads it again ----
// The batch's read is stubbed (S-1 live); the listing goes through JSON as desk-ui serves it.
const wired = run(MODEL, `(() => {
  const rs = m.loadRepos(Date.now());
  const once = () => new Set(['S-1']); once.read = () => ['S-1']; rs[0].sids = once;
  const b = m.modelRepos(JSON.parse(JSON.stringify(m.modelWire(rs, 0))))[0];
  const tk = (id) => ({ key: 'X', state: 'running', session_id: id });
  return { read: [...b.sids()], live: b.ctx.gone(tk('S-1')), gone: b.ctx.gone(tk('S-2')) };
})()`).out;
t('the batch\'s live session read crosses modelWire, and its workers are judged by it', wired, { read: ['S-1'], live: false, gone: true });
t('a batch whose sessions were never read carries none', run(MODEL, '"sids" in m.modelWire(m.loadRepos(Date.now()), 0).repos[0]').out, false);

// A review try the pass holds until the PR changes (round_wait, held, for the try that ended
// at the PR's head) is the ticket's line, naming what it waits for; at another head it is not.
{
  const H = 'a'.repeat(40);
  const tk = (head, more = '') => `{ key: 'K-1', state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', isDraft: false, head: '${head}', checks: []${more} }, fix: { kind: 'rereview', head: '${H}', at: 'A', finished: 'B', seen: { head: '${H}', checks: [], reviews: null } }, fix_tries: [{ kind: 'rereview', at: 'A' }], round_wait: { try_at: 'A', head: '${H}', pr: 7, held: true } }`;
  t('DS-1834 AC2 a held review round reads as waiting for a change, naming the three things it watches', run(MODEL, `m.prNeed({ tickets: {} }, ${tk(H)})`).out,
    { k: 'waiting', segs: [[`waits for a change before another review try at ${H.slice(0, 12)}: a new commit on its head, a new review on the PR, or a check changing state`, null]] });
  t('DS-1834 AC2 once its head moves, the held round no longer stands', run(MODEL, `m.prNeed({ tickets: {} }, ${tk('b'.repeat(40))}).k`).out === 'waiting', false);
  t('DS-1834 AC2 nor once a review lands at that head with no new try', run(MODEL, `m.prNeed({ tickets: {} }, ${tk(H, ", review_mark: '1@2026-12-21T10:00:00Z'")}).k`).out === 'waiting', false);
  t('DS-1834 AC2 nor once a check changes state there', run(MODEL, `m.prNeed({ tickets: {} }, ${tk(H, ", checks: [{ workflow: 'ci', name: 'tests', status: 'completed', conclusion: 'FAILURE' }]")}).k`).out === 'waiting', false);
}

process.exit(fails ? 1 : 0);
