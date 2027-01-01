// suite: desk-ui Models reads (the paged catalogue, its ranks and local view, detail, compare, routing decisions, performance and policy)
// layer: L2
// covers: desk/bin/route-performance.mjs desk/bin/model-router-observe.mjs desk/bin/model-router-observer-run.mjs desk/bin/model-router.mjs
// covers: desk/bin/desk-ui-models.mjs desk/bin/local-inference.mjs desk/ui/src/models-catalogue.js desk/bin/desk-ui.mjs desk/bin/models-store.mjs desk/bin/models-owner.mjs desk/bin/models-common.mjs desk/bin/models-catalogue.mjs
// The server on a throwaway HOME and a free port over made-up snapshots of two owners, a made-up ledger,
// router policy and router log. The claude, codex and opencode on PATH are fakes that log a call, and the
// last checks are that no read made one or wrote a file.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const T = scratch('desk-ui-models-');
const HOME = join(T, 'home'), USAGE = join(T, 'usage'), CONFIG = join(T, 'config');
const FAKES = join(T, 'fakes'), CALLS = join(T, 'calls');
for (const d of [HOME, FAKES, CONFIG, USAGE, join(T, 'costs')]) mkdirSync(d, { recursive: true });
for (const cli of ['claude', 'codex', 'opencode']) {
  writeFileSync(join(FAKES, cli), `#!/bin/sh\necho "${cli} $*" >> "${CALLS}"\n`);
  chmodSync(join(FAKES, cli), 0o755);
}
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: USAGE, DESK_COST_DIR: join(T, 'costs'), PATH: `${FAKES}:${process.env.PATH}` });
const TOKEN = ['tok', 'b2'.repeat(30)].join('');
writeFileSync(join(CONFIG, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
writeFileSync(join(CONFIG, 'subscriptions.md'), ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| claude | default | ~/.claude | default |', '| opencode-go | one | ~/k/one.key | unused |', '',
  '| Name | Account | Plan | Model |', '|---|---|---|---|', '| one | a@x.io | Go Plus | - |', ''].join('\n'));

const { publish, migrateLegacy, reverseLegacy } = await import('../desk/bin/models-store.mjs');
const { FEEDS, importDocument, refresh, rollback } = await import('../desk/bin/models-catalogue.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');
const { auditFile } = await import('../desk/bin/model-router-observe.mjs');

// ---- the snapshot
const AT = '2026-12-23T10:38:00Z', LATER = '2026-12-24T00:00:00Z';
let now = Date.parse('2026-12-23T12:00:00Z');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const recs = (owner) => (n, fields) => ({ id: id(n), version: 1, owner, captured_at: AT, ...fields });
const rec = recs('acme');
const model = (n, release, licence, more = {}) => rec(n, { publisher: 'glint', release, weight_licence: licence, lifecycle: 'active', ...(licence ? {} : { missing: { weight_licence: 'not_applicable' } }), ...more });
const route = (n, m, provider, path, effort) => rec(n, { model_id: id(m), provider, path, harness: 'claude', harness_version: '2.1.355', effort, tools: ['Bash'], context: 200000, region: 'eu' });
const entitlement = (n, r, pool, kind, name, more = {}) => rec(n, { route_id: id(r), pool_id: id(pool), subscription: { kind, name }, source: 'subscriptions file', status: 'active', observed_at: AT, expires_at: LATER, ...more });
let next = 1000;
const observed = (m, effort, metric, value, unit, more = {}) => rec(next++, { model_id: id(m), route_id: null, source: { url: 'https://bench.example/agents?key=1', sha256: 'a'.repeat(64), licence: 'CC-BY-4.0' }, as_of: AT, harness: 'claude', effort,
  metric, metric_version: '2.1', value, unit, currency: null, token_class: null, tier: null, basis: 'independent', ...more,
  missing: { route_id: 'not_applicable', token_class: 'not_applicable', tier: 'not_applicable', ...(more.currency ? {} : { currency: 'not_applicable' }), ...(value === null ? { value: 'not_observed' } : {}), ...(effort === null ? { effort: 'not_applicable' } : {}) } });
const scores = (m, effort, index, usd, seconds, more = {}) => [observed(m, effort, 'coding_index', index, 'points', more), observed(m, effort, 'cost_per_task', usd * 1e6, 'micro', { currency: 'USD', ...more }), observed(m, effort, 'time_per_task', seconds, 'seconds', more)];
const local = (m, value, agents, weights, context = 12) => observed(m, null, 'local_total_speed', value, 'tokens_per_second',
  { metric_version: 'local', run: { host: 'M5 Ultra', build: '4-bit', agents, context_per_agent: 16000, weights_gb: weights, context_gb: context } });
const PRO = 1, OPEN = 2, FAR = 3, OLD = 4, PLAIN = 5;
const LOCALS = { passes: 11, slow: 12, big: 13, untested: 14, unscored: 15, more: 16, few: 17, nocontext: 18 };
const snapshot = {
  v: 1, owner: 'acme',
  models: [model(PRO, 'pro', null), model(OPEN, 'open', 'MIT'), model(FAR, 'far', null), model(OLD, 'old', null), model(PLAIN, 'plain', null, { lifecycle: 'preview' }),
    ...Object.entries(LOCALS).map(([name, n]) => model(n, `local-${name}`, 'Apache-2.0'))],
  aliases: [rec(31, { name: 'pro-latest', model_id: id(PRO), from: '2026-12-01T00:00:00Z', to: null, missing: { to: 'not_published' } }),
    rec(32, { name: 'opus', model_id: id(OLD), from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }), rec(33, { name: 'opus', model_id: id(PRO), from: '2026-12-01T00:00:00Z', to: null, missing: { to: 'not_published' } })],
  routes: [route(41, PRO, 'anthropic', 'glint/pro', 'high'), route(42, PRO, 'anthropic', 'glint/pro', 'medium'), route(43, PRO, 'anthropic', 'glint/pro', 'low'),
    route(44, OPEN, 'opencode-go', 'opencode-go/glint/open', 'high'), route(45, PLAIN, 'opencode-go', 'opencode-go/glint/plain', 'high'), route(46, OLD, 'opencode-go', 'opencode-go/glint/old', 'high')],
  pools: [rec(51, { provider: 'anthropic' }), rec(52, { provider: 'opencode-go' })],
  entitlements: [entitlement(61, 41, 51, 'claude', 'default'), entitlement(62, 42, 51, 'claude', 'default'), entitlement(63, 43, 51, 'claude', 'default'),
    entitlement(64, 44, 52, 'opencode-go', 'one'), entitlement(65, 45, 52, 'opencode-go', 'one', { status: 'held' }), entitlement(66, 46, 52, 'opencode-go', 'one')],
  windows: [rec(71, { pool_id: id(51), window: 'weekly', model_ids: null, used: 40, limit: 100, unit: 'percent', resets_at: LATER, observed_at: AT, expires_at: LATER, missing: { model_ids: 'not_applicable' } })],
  observations: [
    ...scores(PRO, 'high', 60, 4, 1600), ...scores(PRO, 'medium', 50, 2, 400), ...scores(OPEN, 'high', 40, 1, 800), ...scores(FAR, 'high', 90, 1, 400),
    ...scores(OLD, 'high', 99, 1, 100, { metric_version: '1.0', as_of: '2026-06-01T00:00:00Z' }),
    ...Object.entries(LOCALS).filter(([k]) => k !== 'unscored').map(([, n]) => observed(n, 'max', 'coding_index', 30, 'points')),
    local(LOCALS.passes, 160, 8, 59), local(LOCALS.slow, 159, 8, 59), local(LOCALS.big, 900, 8, 250), local(LOCALS.untested, null, 8, 147), local(LOCALS.unscored, 484, 8, 33),
    local(LOCALS.more, 114, 64, 152, 128), local(LOCALS.few, 400, 4, 186), local(LOCALS.nocontext, 484, 8, 100, null),
  ],
};
const other = { v: 1, owner: 'employer', models: [recs('employer')(901, { publisher: 'secret', release: 'secret-model', weight_licence: 'MIT', lifecycle: 'active' })],
  aliases: [], routes: [recs('employer')(902, { ...route(902, 901, 'openai', 'secret/path', 'high'), owner: 'employer' })], pools: [], entitlements: [], windows: [], observations: [] };

// The window has its own copy of the efforts and their order, as it cannot import these.
const [own, { EFFORTS }, { effortAt }] = await Promise.all(['../desk/ui/src/models-catalogue.js', '../desk/bin/config-schema.mjs', '../desk/bin/models-store.mjs'].map((f) => import(f)));
t('DS-1885 the window has desk\'s own efforts, in its order', [own.EFFORTS, [...EFFORTS, 'other', null].map(own.effortAt)], [EFFORTS, [...EFFORTS, 'other', null].map(effortAt)]);
const { ENDPOINT_SUBSCRIPTIONS } = await import('../desk/bin/endpoint-subscriptions.mjs');
const providerOf = own.FIELDS.find((f) => f.id === 'provider').route;
t('the window names every endpoint subscription as desk does, as a plan and as a provider',
  ENDPOINT_SUBSCRIPTIONS.map(({ kind }) => [...own.planNames({ routes: [{ covered: true, plans: [{ kind }] }] }), ...providerOf({ provider: kind })]),
  ENDPOINT_SUBSCRIPTIONS.map(({ label }) => [label, label]));

// ---- the server
const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, events: { now: () => now }, panes: { ttl: 0 } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${PORT}`;
const signIn = async () => {
  const ex = await callPort(PORT, 'POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
  return { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
};
const signed = await signIn();
const get = (path, headers = signed) => callPort(PORT, 'GET', path, { headers });
// Each read a second after the last, so only the burst below meets the rate limit.
const read = async (path) => { now += 1001; const r = await get(path); return { status: r.status, ...JSON.parse(r.text) }; };
const refused = async (path) => { const r = await read(path); return [r.status, r.error?.code]; };
const names = (r) => r.items.map((i) => i.release);

const empty = await read('/api/models');
t('with no snapshot the catalogue is empty and says so', [empty.state, empty.rev, empty.stale, empty.items, empty.next], ['absent', null, true, [], null]);
const subs = (await import('../desk/bin/logins.mjs')).readSubscriptions(join(CONFIG, 'subscriptions.md'));
t('the made-up snapshots are sound', [publish('acme', snapshot, { subs, now }), publish('employer', other, { subs, now })], [{ rev: 1, problems: [] }, { rev: 1, problems: [] }]);
const unset = await read('/api/models');
t('with two owners and none named, neither is read', [unset.state, unset.items], ['owner_unset', []]);
const unread = await read('/api/decisions?of=routing');
t('and the router\'s decisions are not said to be none', [unread.state, unread.rev, unread.stale, unread.items], ['owner_unset', null, true, []]);
writeFileSync(join(CONFIG, 'models-owner'), 'acme\n');

// The ledger's sidecar, the router's policy and its log, for both owners' repos.
const ledger = join(T, 'costs', 'usage.jsonl');
writeFileSync(ledger, `${[1, 2, 3, 4].map((n) => JSON.stringify({ v: 1, id: `L${n}`, repo: 'acme__web', model: n < 3 ? 'glint/pro' : n === 3 ? 'open' : 'unheard-of', runner: n < 3 ? 'claude' : 'opencode-go', effort: n < 3 ? 'high' : null,
  started_at: `2026-12-2${n - 1}T00:00:00Z`, usd: 7391.25 })).join('\n')}\n`);
migrateLegacy('acme', { repos: ['acme__web'], now });
const decision = (n, more = {}) => JSON.stringify({ v: 1, at: `2026-12-2${n}T09:00:00Z`, attempt: `a${n}`, ticket: `WEB-${n}`, session: 'session-secret', status: 'observed', decision: { decision_id: `d${n}`, policy_digest: 'p', fallback: 'claude/pro@claude-code:high',
  control: { route: 'claude/pro@claude-code:high', reason: 'order' }, jev: { status: 'fallback', route: 'claude/pro@claude-code:high', reason: 'below_threshold' }, diverges: null }, ...more });
for (const [repo, lines] of Object.entries({ acme__web: [decision(1), decision(2), decision(3, { dry_run: true })], employer__app: [decision(1, { attempt: 'secret-attempt' })] })) {
  mkdirSync(dirname(auditFile(repo)), { recursive: true });
  writeFileSync(auditFile(repo), `${lines.join('\n')}\n`);
}
// Two owners' tickets, worked and merged since the sidecar was written: each run an hour on the clock, half of it
// active, for a dollar.
const { launchAttempt } = await import('../desk/bin/model-router-evidence.mjs');
const { writeStopRow } = await import('../desk/bin/worker-stop.mjs');
const { batchPaths } = await import('../desk/bin/desk-env.mjs');
function worked(repo, key, starts, { merged = true, size = 'M' } = {}) {
  const { state } = batchPaths(repo);
  for (const d of ['workers', 'triage']) mkdirSync(join(state, d), { recursive: true });
  writeFileSync(join(state, 'triage', `${key}.json`), JSON.stringify({ size }));
  starts.forEach(({ kind = 'fresh', path = 'main', effort = 'high', model: ran = 'glint/pro', most = ran, ended = 'done' }, i) => {
    const at = `2026-12-10T0${i + 1}:00:00Z`, end = `2026-12-10T0${i + 2}:00:00Z`, session = `${key}-${i}`;
    launchAttempt(state, { key }, { kind, path, configured: 'opus', drawn: 'opus', now: () => Date.parse(at) }).end('spawned', { session });
    appendFileSync(join(state, 'workers', `${key}.runs.jsonl`), `${JSON.stringify({ ticket: key, session, at })}\n`);
    writeStopRow(join(state, 'workers', `${key}.exit.json`), session, { class: ended, at: end });
    appendFileSync(ledger, `${JSON.stringify({ v: 1, id: `${repo}-${session}`, at: end, repo, batch: null, ticket: key, session, run: session, pr: null, started_at: at, ended_at: end, start: 'fresh', start_stage: '0', runner: 'claude', login: 'login-secret',
      account: 'a@x.io', model: most, actual_model: ran, effort, usd: 1, ms: 1_800_000 })}\n`);
  });
  if (merged) appendFileSync(join(HOME, '.desk-autopilot', 'merges.jsonl'), `${JSON.stringify({ at: '2026-12-11T00:00:00Z', repo: repo.replace('__', '/'), pr: '7', sha: 'c'.repeat(40), by: 'merger', event: 'merged', ticket: key })}\n`);
}
worked('acme__web', 'WEB-101', [{}, { kind: 'fix' }]);
worked('acme__web', 'WEB-102', [{}, { kind: 'resumed', path: 'handoff' }]);
for (let n = 103; n < 119; n++) worked('acme__web', `WEB-${n}`, [{}], { size: n === 103 ? 'S' : 'M' });
// One whose review seats used more tokens, on another model, than the one it started on.
for (const n of [119, 120]) worked('acme__web', `WEB-${n}`, [{ effort: 'medium', most: n === 119 ? 'open' : 'glint/pro' }]);
worked('acme__web', 'WEB-121', [{ effort: 'medium', ended: 'failed' }], { merged: false });
for (let n = 1; n < 30; n++) worked('employer__app', `EMP-${n}`, [{ model: 'secret-model', effort: 'max' }]);
const evidence = { verified_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-20T00:00:00Z' };
writeFileSync(join(USAGE, 'model-router.json'), JSON.stringify({ approval: { note: 'approval-secret' }, router: {
  requirements: { harnesses: ['claude-code'], tools: ['bash'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [{ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high', tools: ['bash'], data_handling: 'no-training', evidence }], rules: [], threshold: 0.6 } }));
const files = () => readdirSync(USAGE, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort();
const before = files();

// ---- the guards every other route has
const EVERY = ['/api/models', `/api/models/${id(PRO)}`, `/api/compare?ids=${id(41)}`, '/api/decisions?of=routing', '/api/decisions?of=stages', '/api/performance', '/api/policy', '/api/sources'];
t('each read needs a session', await Promise.all(EVERY.map(async (p) => (await get(p, {})).status)), EVERY.map(() => 401));
t('and the app\'s Host and Origin', [(await get(EVERY[0], { ...signed, Host: 'evil.example' })).status, (await get(EVERY[0], { ...signed, Origin: 'http://evil.example' })).status], [403, 403]);
t('and takes no write', (await callPort(PORT, 'POST', '/api/policy', { headers: { ...signed, Origin: ORIGIN }, body: '{}' })).status, 405);
t('no read allows another site', (await get(EVERY[0])).headers['access-control-allow-origin'], undefined);

// ---- AC1: pages
const all = await read('/api/models');
t('AC1 a page says its revision, when that was put in force and that it is fresh', [all.v, all.rev, all.asOf, all.stale, all.state, all.total], [1, 1, '2026-12-23T12:00:01.001Z', false, 'current', 13]);
const paged = [];
for (let cursor = null, n = 0; n < 9 && (n === 0 || cursor); n++) { const p = await read(`/api/models?limit=5${cursor ? `&cursor=${cursor}` : ''}`); paged.push(p.items.length); cursor = p.next; if (n === 0) t('AC1 and each page is the same list\'s next rows', names(p), names(all).slice(0, 5)); }
t('AC1 the pages hold every row once', paged, [5, 5, 3]);
const etag = (await get('/api/models')).headers.etag;
t('AC1 an unchanged page is not sent twice', [typeof etag, (await get('/api/models', { ...signed, 'If-None-Match': etag })).status], ['string', 304]);
t('the filters keep what they name', [names(await read('/api/models?provider=anthropic')), names(await read('/api/models?runnable=true')), names(await read('/api/models?lifecycle=preview')), (await read('/api/models?weights=closed')).total],
  [['pro'], ['old', 'open', 'pro'], ['plain'], 4]);
now += 3 * 24 * 3600e3;
const aged = await read('/api/models');
t('AC1 a revision two days old is stale, and what it entitled has expired', [aged.stale, aged.items.some((m) => m.runnable), aged.items.find((m) => m.release === 'pro').routes[0].held], [true, false, ['entitlement_expired', 'pool_unread']]);
// A limit no later read asks for: an answer held from here would still be fresh once the clock goes back.
const expired = [await read('/api/models?order=cost&limit=50'), await read('/api/models?order=quality&limit=50')];
t('AC4 with none that can be run the orders still differ, over every model, at each one\'s best effort', expired.map((r) => r.items.slice(0, 3).map((i) => [i.release, i.best_effort])), [[['far', 'high'], ['open', 'high'], ['pro', 'medium']], [['far', 'high'], ['pro', 'high'], ['open', 'high']]]);
t('AC4 and the reply still says when the scores were read', expired.map((r) => r.ranking.scores_read_at), [AT, AT]);
now -= 3 * 24 * 3600e3;

// ---- AC4: ranks. pro is 60 for $4 in 1600 s at high and 50 for $2 in 400 s at medium; open is 40 for $1 in 800 s. far, which
// cannot be run, is 90 for $1 in 400 s, so it is the best of each.
const ranked = async (order, more = '&runnable=true') => { const r = await read(`/api/models?order=${order}${more}`); return r.items.filter((i) => i.rank).map((i) => [i.release, i.best_effort, i.efforts[0].score]); };
t('AC4 balance', await ranked('balance'), [['pro', 'medium', 47.5], ['open', 'high', 37.5]]);
t('AC4 quality', await ranked('quality'), [['pro', 'high', 32], ['open', 'high', 15]]);
t('AC4 cost', await ranked('cost'), [['open', 'high', 65], ['pro', 'medium', 46]]);
t('AC4 speed', await ranked('speed'), [['pro', 'medium', 71], ['open', 'high', 40]]);
t('DS-2144 AC4 on your plans', await ranked('plan'), [['pro', 'medium', 46.4], ['open', 'high', 16.5]]);
const plan = (await read('/api/models?order=plan')).ranking;
t('DS-2144 AC4 which gives the API cost no weight', [plan.weights, plan.log_scale], [{ coding_index: 67, cost: 0, time: 33 }, ['time']]);
// Every score of one answer, in its order.
const scoresIn = (r) => r.items.filter((i) => i.rank).map((i) => [i.release, i.rank, i.efforts.map((e) => [e.effort, e.exact])]);
t('DS-2144 AC3 no score or place is other than it was with every subscription lapsed', [scoresIn(await read('/api/models?order=cost')), scoresIn(await read('/api/models?order=quality'))], expired.map(scoresIn));
const balance = await read('/api/models?order=balance');
t('AC4 the reply names the weights, the version and when the scores were read', balance.ranking, { order: 'balance', weights: { coding_index: 50, cost: 25, time: 25 }, log_scale: ['cost', 'time'], version: '2.1', basis: 'independent', harness: 'claude', currency: 'USD',
  scores_read_at: AT, sources: ['bench.example'] });
t('AC4 a model that is the best of every one at each figure scores 100, though it cannot be run', balance.items[0].release === 'far' && balance.items[0].efforts[0].score, 100);
const pro = balance.items.find((i) => i.release === 'pro');
t('AC4 every measured effort is there, best first, and one with no result reads as not measured', pro.efforts.map((e) => [e.effort, e.measured, e.score, e.coding_index]), [['medium', true, 47.5, 50], ['high', true, 20, 60], ['low', false, null, null]]);
const old = balance.items.find((i) => i.release === 'old');
t('AC1 one measured on an older version has no rank and comes after every one that has', [old.rank, old.efforts[0].coding_index, balance.items.slice(0, 3).every((i) => i.rank), balance.items.slice(3).some((i) => i.rank)], [null, 99, true, false]);

t('DS-1885 AC2 a route says which plan covers it, its region and tools, and one on hold is covered by none', [pro.routes[0].plans, pro.routes[0].region, pro.routes[0].tools, balance.items.find((i) => i.release === 'plain').routes[0].plans, pro.prohibited],
  [[{ kind: 'claude', plan: null }], 'eu', ['Bash'], [], false]);
t('DS-1890 AC2 a route says whether its plan\'s allowance was read, never a zero', [pro, balance.items.find((i) => i.release === 'open'), balance.items.find((i) => i.release === 'plain')].map((i) => i.routes[0].quota), ['read', 'unread', null]);
t('DS-1885 the model desk starts workers on says at which effort, by the name in force', balance.items.filter((i) => i.desk_default).map((i) => [i.release, i.desk_default]), [['pro', 'medium']]);

// ---- AC5: eight agents on 256 GB
const eight = await read('/api/models?view=local');
const verdicts = Object.fromEntries(eight.items.map((i) => [i.release, i.local.verdict]));
t('AC5 one verdict each, for the open-weight models alone', verdicts, { 'local-passes': 'passes', 'local-unscored': 'fast_no_score', 'local-more': 'too_slow', 'local-slow': 'too_slow', open: 'not_tested', 'local-few': 'not_tested', 'local-nocontext': 'not_tested',
  'local-untested': 'not_tested', 'local-big': 'too_big' });
t('AC5 what it is judged on', eight.local, { agents: 8, memory_gb: 256, min_tokens_per_second: 20 });
const figures = (name) => { const { local: l } = eight.items.find((i) => i.release === `local-${name}`); return [l.memory_gb, l.total_tokens_per_second, l.tokens_per_second_each, l.at_most, l.tested_agents]; };
t('AC5 its memory, total and per-agent speed', figures('passes'), [71, 160, 20, false, 8]);
t('AC5 a test with more agents gives the most each of eight could have, on eight agents\' share of its context, one with fewer nothing', [figures('more'), figures('few')], [[168,114, 14.25, true, 64], [198, 400, null, false, 4]]);
t('AC5 a speed nobody measured stays missing', figures('untested'), [159, null, null, false, null]);

// ---- detail and compare
const one = (await read(`/api/models/${id(PRO)}`)).items[0];
t('a model\'s detail holds its routes, aliases, pools and evidence', [one.routes.map((r) => r.effort), one.aliases.map((a) => a.name), one.pools.map((p) => p.windows[0].used), one.observations.length], [['high', 'medium', 'low'], ['pro-latest', 'opus'], [40], 6]);
t('its evidence names the site it came from, and no address', [one.observations[0].source.site, JSON.stringify(one).includes('https://')], ['bench.example', false]);
t('DS-1886 AC1 each route keeps its whole path, where its access was read, its last start, and that no source lists or prices it', one.routes.map((r) => [r.path, r.entitlements[0].source, r.last_start, r.listings, r.list_price]),
  [['glint/pro', 'subscriptions file', '2026-12-10T02:00:00Z', [], null], ['glint/pro', 'subscriptions file', '2026-12-10T01:00:00Z', [], null], ['glint/pro', 'subscriptions file', null, [], null]]);
t('DS-1886 with the owner\'s repos known, no start is said to be unknown', one.routes.map((r) => r.missing.last_start), [undefined, undefined, undefined]);
const two = await read(`/api/compare?ids=${id(44)},${id(42)},${id(43)}`);
t('routes compare in the order asked for, one not measured saying so', [two.items.map((i) => [i.model.release, i.effort, i.figures.coding_index]), two.differs, two.unmeasured], [[['open', 'high', 40], ['pro', 'medium', 50], ['pro', 'low', null]], [], [id(43)]]);
t('ones measured on two benchmark versions say they differ', (await read(`/api/compare?ids=${id(41)},${id(46)}`)).differs, ['version']);

// ---- the router and what ran
const routing = await read('/api/decisions?of=routing');
t('routing decisions are the owner\'s repos\', newest first, and no dry run', routing.items.map((i) => [i.id, i.repo, i.ticket, i.control.route]), [['a2', 'acme__web', 'WEB-2', 'claude/pro@claude-code:high'], ['a1', 'acme__web', 'WEB-1', 'claude/pro@claude-code:high']]);
t('they page too', [(await read(`/api/decisions?of=routing&limit=1&cursor=${(await read('/api/decisions?of=routing&limit=1')).next}`)).items.map((i) => i.id)], [['a1']]);
// DS-1897: a pass's recommendations for every stage, in the router's log beside the starts, each with what ran.
const HEADS = ['c0ffee12', '0ddba115', 'feedface'].map((h) => h.repeat(5));
const passLine = (from, at, tickets, more = {}) => JSON.stringify({ v: 1, type: 'activities', at, batch: null, pass: { from, to: from, count: 1 }, status: 'observed', policy_digest: 'p', snapshot: { id: 's', at, timing: 'observational' }, tickets, ...more });
const judged = (attempt, head, route, verdict = 'started') => ({ ticket: 'WEB-101', stage: '4b', attempt, real: { verdict, reason: verdict === 'started' ? 'started' : 'usage', vendor: 'claude' }, head, sensitivity: 'ordinary',
  decisions: [{ activity: 'review', route, basis: route ? 'static_order' : 'hold', prior: 'unknown', rejections: [{ route: 'claude/pro@claude-code:high', reasons: ['self_review'], next: { event: 'person-reviews', at: null } }], next_check: null }] });
// Written by the test, so also into `before`: what is left to differ from it is what a read wrote.
const log = (repo, ...more) => { const text = `${more.join('\n')}\n`; appendFileSync(auditFile(repo), text); before.find(([f]) => f === `${repo}.jsonl`)[1] += text; };
const stages = async () => (await read('/api/decisions?of=stages')).items.map((i) => [i.attempt, i.head?.slice(0, 8) ?? null, i.latest]); // cut-ok: a commit's short name
log('acme__web', passLine('2026-12-22T08:00:00Z', '2026-12-22T08:01:00Z', [judged('a2', HEADS[0], 'codex/sol@codex:high')]), passLine('2026-12-22T07:30:00Z', '2026-12-22T07:31:00Z', [{ ticket: null, decisions: [] }], { empty: true }));
log('employer__app', passLine('2026-12-22T08:00:00Z', '2026-12-22T08:01:00Z', [{ ...judged('secret-attempt', HEADS[0], null), ticket: 'EMP-1' }]));
for (const key of ['WEB-1', 'WEB-2']) writeFileSync(join(batchPaths('acme__web').state, 'triage', `${key}.json`), JSON.stringify({ size: 'M' }));
appendFileSync(ledger, `${[['a1', null, 'pro-latest'], ['a2', 'pro-latest', 'open']].map(([attempt, actual_model, ran]) => JSON.stringify({ v: 1, id: `ran-${attempt}`, repo: 'acme__web', ticket: attempt.replace('a', 'WEB-'), run: `ran-${attempt}`, session: 'session-secret', attempt, runner: 'claude', effort: 'high', model: ran, actual_model,
  started_at: '2026-12-22T08:00:05Z', ended_at: '2026-12-22T09:00:00Z', usd: 7391.25 })).join('\n')}\n`);
const staged = (await read('/api/decisions?of=stages')).items;
t('DS-1897 AC1 a stage\'s recommendation is beside what its attempt\'s session named, not the model that used the most', staged.map((i) => [i.ticket, i.attempt, i.decisions[0].route, i.ran.route, i.ran.asked, i.real.verdict]), [['WEB-101', 'a2', 'codex/sol@codex:high', 'claude/pro-latest@claude-code:high', null, 'started']]);
const { record } = await import('../desk/ui/src/stages.fixture.js');
const shape = (i) => [i, i.ran, i.real, i.decisions[0], i.decisions[0].rejections[0]].map((x) => Object.keys(x).sort());
t('DS-1897 the window\'s fixture has the server\'s own fields', shape(record(AT)), shape(staged[0]));
t('DS-1897 AC1 a start has its session\'s route only where the session named it, else what it was set to', (await read('/api/decisions?of=routing')).items.map((i) => [i.id, i.ran.route, i.ran.asked]), [['a2', 'claude/pro-latest@claude-code:high', null], ['a1', null, 'claude/pro-latest@claude-code:high']]);
log('acme__web', passLine('2026-12-22T07:00:00Z', '2026-12-22T08:30:00Z', [judged(null, HEADS[1], null, 'held')]));
t('DS-1897 AC2 one recorded later, for an older pass on an old commit, is not the latest', await stages(), [['a2', 'c0ffee12', true], [null, '0ddba115', false]]);
log('acme__web', passLine('2026-12-22T09:00:00Z', '2026-12-22T09:01:00Z', [judged(null, HEADS[2], null, 'held')]), passLine('2026-12-22T09:10:00Z', '2026-12-22T09:11:00Z', [judged(null, HEADS[2], null, 'held')]));
t('DS-1897 AC2 a newer pass on a new commit is, and passes that judged one start and commit are one', await stages(), [[null, 'feedface', true], ['a2', 'c0ffee12', false], [null, '0ddba115', false]]);
log('acme__web', decision(0, { attempt: 'late', at: '2026-12-22T10:00:00Z', start_at: '2026-12-19T09:00:00Z' }));
t('DS-1897 AC2 a start observed late is as old as its start', (await read('/api/decisions?of=routing')).items.map((i) => i.id), ['a2', 'a1', 'late']);
// A start after them all, looked at while the router was off: it is logged, with no decision.
log('acme__web', decision(0, { attempt: 'skipped', at: '2026-12-22T11:00:00Z', start_at: '2026-12-22T10:59:00Z', status: 'skipped', skip: 'observer_off', decision: undefined }));
const settings = readFileSync(join(USAGE, 'model-router.json'), 'utf8'), observing = [];
for (const observe of [undefined, { activated_at: '2026-12-01T00:00:00Z', retention_days: 30 }, { activated_at: '2026-12-01T00:00:00Z', until: '2026-12-22T00:00:00Z', retention_days: 30 }, { activated_at: 'soon' }]) {
  writeFileSync(join(USAGE, 'model-router.json'), JSON.stringify({ ...JSON.parse(settings), observe }));
  const both = [await read('/api/decisions?of=stages'), await read('/api/decisions?of=routing')];
  observing.push(both.map((r) => [r.observer, r.total, r.asOf]));
}
writeFileSync(join(USAGE, 'model-router.json'), settings);
t('DS-1897 AC3 off, on, past its end or misconfigured, what was recorded is still given, with the day it was, and a start skipped since is no part of it', observing, ['off', 'on', 'off', 'invalid'].map((o) => [[o, 3, '2026-12-22T09:11:00Z'], [o, 3, '2026-12-22T10:00:00Z']]));
// DS-2082 AC5: on, with the last record of acme__web at 11:00 on 22 December, and a worker started at 10:00 the next day.
{
  const { runFile, silentRepos } = await import('../desk/bin/model-router-observer-run.mjs');
  const since = '2026-12-22T11:00:00.000Z', state = batchPaths('acme__web').state, evidence = join(state, 'workers', 'WEB-300.launch.jsonl');
  const turn = (observe) => writeFileSync(join(USAGE, 'model-router.json'), JSON.stringify({ ...JSON.parse(settings), observe }));
  const silentAt = (at) => silentRepos(['acme__web'], { dir: USAGE, now: Date.parse(at) }).map((r) => r.since);
  const on = { activated_at: '2026-12-01T00:00:00Z', retention_days: 30 };
  turn(on);
  const quiet = silentAt('2026-12-23T12:00:00Z');
  launchAttempt(state, { key: 'WEB-300' }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now: () => Date.parse('2026-12-23T10:00:00Z') }).end('spawned', { session: 's300' });
  const said = [(await read('/api/decisions?of=stages')).silent];
  writeFileSync(runFile(state), JSON.stringify({ error: 'the observer store cannot be made: EACCES', error_at: '2026-12-23T10:05:00.000Z' }));
  said.push((await read('/api/decisions?of=stages')).silent, (await read('/api/decisions?of=routing')).silent);
  const told = { repo: 'acme__web', since, error: 'the observer store cannot be made: EACCES', error_at: '2026-12-23T10:05:00.000Z' };
  t('DS-2082 AC5 on, a day with nothing recorded while a worker started is said of the owner\'s repo, with the last error', said, [[{ ...told, error: null, error_at: null }], [told], [told]]);
  t('DS-2082 AC5 and not where no worker started, before the day is up, or while a new start may still be reached', [quiet, silentAt('2026-12-23T10:59:00Z'), silentAt('2026-12-23T11:01:00Z')], [[], [], [since]]);
  t('DS-2082 AC5 nor for a start from before the records kept, which may have been recorded and pruned since', [silentAt('2027-01-22T09:00:00Z'), silentAt('2027-01-22T11:00:00Z')], [['2026-12-23T09:00:00.000Z'], []]);
  turn({ ...on, activated_at: '2026-12-23T09:00:00Z' });
  const justOn = silentAt('2026-12-23T12:00:00Z');
  turn(undefined);
  t('DS-2082 AC5 nor in the first day it is on, or while it is off', [justOn, silentAt('2026-12-23T12:00:00Z')], [[], []]);
  for (const f of [evidence, runFile(state)]) rmSync(f);
  writeFileSync(join(USAGE, 'model-router.json'), settings);
}
const screen = await read('/api/decisions');
t('the Decisions screen\'s own read is as it was', [Object.keys(screen), screen.items], [['status', 'since', 'checkin', 'items'], []]);
const perf = await read('/api/performance');
t('performance still says how much of the ledger the sidecar could name', perf.starts, { total: 4, route_known: 2, model_known: 1, unknown: 1 });
t('DS-1888 AC1 a ticket accepted on its second attempt is one completion, and both attempts are in the cost and the time', [perf.cohort.attempts, perf.cohort.result.accepted, perf.cohort.result.retried, perf.cohort.result.spend.api, perf.cohort.result.elapsed_ms],
  [22, 20, 1, { value: 23_000_000, missing: 0 }, { value: 23 * 3_600_000, missing: 0 }]);
t('DS-1888 how the attempts ended, each with its own time and spend', perf.cohort.result.outcomes.map((o) => [o.outcome, o.attempts, o.active_ms.value, o.spend.api.value]), [['accepted', 20, 21 * 1_800_000, 21_000_000], ['again', 1, 1_800_000, 1_000_000], ['failed', 1, 1_800_000, 1_000_000]]);
t('DS-1888 the plan\'s share is unknown while the month is on, and says so', [perf.cohort.result.spend.plan, perf.cohort.result.plan_why.includes('month_not_over')], [null, true]);
t('DS-1888 AC2 each route, by the model an attempt started on, has its own count, and one with too few attempts has no figure and no place among the rest', perf.items.map((i) => [i.release, i.effort, i.harness, i.provider, i.attempts, i.enough, i.result?.accepted ?? null]),
  [['pro', 'high', 'claude', 'anthropic', 19, false, null], ['pro', 'medium', 'claude', 'anthropic', 3, false, null]]);
const few = await read('/api/performance?effort=medium');
t('DS-1888 AC2 a filter that leaves too few gives their count alone', [few.cohort, few.filters.effort], [{ attempts: 3, needed: 20, enough: false, open: 0, unverified: 0, result: null }, 'medium']);
t('DS-1888 each filter keeps what it names, and offers only what the month has', [(await read('/api/performance?size=S')).cohort.attempts, (await read('/api/performance?activity=review')).cohort.attempts, (await read('/api/performance?month=2026-11&host=mac')).cohort.attempts, perf.options],
  [1, 0, 0, { month: ['2026-12'], activity: ['build', 'review'], host: ['mac'], repo: ['acme__web'], size: ['M', 'S'], harness: ['claude'], effort: ['high', 'medium'] }]);
t('DS-1888 AC3 another owner\'s repo, or owner, is refused as one nobody has', await Promise.all(['repo=employer__app', 'repo=nobody__app', 'owner=employer'].map((q) => refused(`/api/performance?${q}`))), [[404, 'not_found'], [404, 'not_found'], [404, 'not_found']]);
t('DS-1888 AC3 an answer says which owner it was asked for', [(await read('/api/performance?owner=acme')).filters.owner, perf.filters.owner], ['acme', null]);
t('DS-1888 AC3 and nothing of it, nor any login or account, is in an answer', ['EMP-', 'employer', 'secret', 'a@x.io', 'login'].filter((s) => JSON.stringify([perf, few]).includes(s)), []);
const pol = await read('/api/policy');
t('the policy is the shadow router\'s, with lapsed evidence said', [pol.state, pol.mode, pol.items.map((c) => [c.id, c.evidence.expired]), pol.threshold, pol.prohibited], ['current', 'shadow', [['claude/claude-opus-5-5@claude-code:high', true]], 0.6, ['fable']]);
t('DS-2083 AC9 with no live trial of it, it says there is none', pol.trial, null);
t('and says when its file was written, not when it was read', pol.asOf, statSync(join(USAGE, 'model-router.json')).mtime.toISOString());

// ---- DS-1890: the sources, before any feed was read. The refreshes that go wrong are at the end.
const sourced = async () => Object.fromEntries((await read('/api/sources')).items.map((i) => [i.id, i]));
const first = await sourced();
t('DS-1890 every source is listed, one never read as missing', Object.values(first).map((i) => [i.id, i.kind, i.status]), [['scores:bench.example', 'scores', 'ok'], ['speeds:bench.example', 'speeds', 'ok'], ['arena-coding', 'ratings', 'missing'], ['claude', 'models', 'missing'], ['codex', 'models', 'missing'],
  ['gateway', 'tariffs', 'missing'], ['quota:claude', 'quota', 'ok'], ['quota:opencode-go', 'quota', 'unread'], ['outcomes', 'outcomes', 'ok']]);
t('DS-1890 AC1 a source gives when it was last read, how long that stands and under what licence', [first['quota:claude'].good_at, first['quota:claude'].until, first['scores:bench.example'].good_at, first['scores:bench.example'].licence, first['quota:opencode-go'].good_at], [AT, LATER, AT, 'CC-BY-4.0', null]);

// ---- AC2: refusals
for (const [what, path, want] of [
  ['another owner', '/api/models?owner=employer', [404, 'not_found']], ['an owner nobody is', '/api/models?owner=nobody', [404, 'not_found']],
  ['another owner\'s model', `/api/models/${id(901)}`, [404, 'not_found']], ['a model nobody has', `/api/models/${id(999)}`, [404, 'not_found']],
  ['another owner\'s route', `/api/compare?ids=${id(41)},${id(902)}`, [404, 'not_found']],
  ['a fifth route', `/api/compare?ids=${[41, 42, 43, 44, 45].map(id).join(',')}`, [400, 'filter']], ['a route twice', `/api/compare?ids=${id(41)},${id(41)}`, [400, 'filter']], ['no route', '/api/compare', [400, 'filter']],
  ['a filter it does not take', '/api/models?path=/etc/passwd', [400, 'filter']], ['an order there is not', '/api/models?order=cheapest', [400, 'filter']], ['a filter given twice', '/api/models?runnable=true&runnable=false', [400, 'filter']],
  ['a ranked local view', '/api/models?view=local&order=cost', [400, 'filter']], ['a limit past the most', '/api/models?limit=201', [400, 'limit']], ['no limit at all', '/api/models?limit=0', [400, 'limit']],
  ['a cursor it never gave', '/api/models?cursor=xyz', [400, 'cursor']], ['decisions of something else', '/api/decisions?of=spend', [400, 'filter']],
  ['a month there is not', '/api/performance?month=2026-13', [400, 'filter']], ['a repo that is a path', '/api/performance?repo=../x', [400, 'filter']],
]) t(`AC2 ${what} is refused`, await refused(path), want);
const bodies = await Promise.all([`/api/models/${id(901)}`, `/api/models/${id(999)}`, '/api/models?owner=employer', '/api/models?owner=nobody'].map(async (p) => (await get(p)).text));
t('AC2 what another owner has is answered as what nobody has', new Set(bodies).size, 1);
const cursor = (await read('/api/models?limit=5')).next;
t('AC2 a cursor is refused on another list', await refused(`/api/models?limit=5&weights=open&cursor=${cursor}`), [409, 'cursor_stale']);

// ---- AC3: a burst
now += 5000;
const burst = await Promise.all(Array.from({ length: 32 }, () => get('/api/policy')));
t('AC3 the thirty-first read in a second is refused, with when to try again', [burst.filter((r) => r.status === 200).length, burst.filter((r) => r.status === 429).length, burst.find((r) => r.status === 429)?.headers['retry-after']], [30, 2, '1']);
t('AC3 another session is not held by it', (await get('/api/policy', await signIn())).status, 200);
t('AC3 a second later it is answered again, with the policy as it was', [(await read('/api/policy')).rev, files().find(([f]) => f === 'model-router.json')], [pol.rev, before.find(([f]) => f === 'model-router.json')]);

// ---- nothing else reached a reader, a file or a model
const every = (await Promise.all([...EVERY, '/api/models?order=cost', '/api/models?view=local'].map(async (p) => (await get(p)).text))).join('');
t('no answer holds another owner\'s facts, a session, an approval, a dollar figure of the ledger or a path here', ['secret', '7391', HOME, T, 'a@x.io'].filter((s) => every.includes(s)), []);
t('no read wrote a file or started a model', [files().length === before.length && JSON.stringify(files()) === JSON.stringify(before), existsSync(CALLS) && readFileSync(CALLS, 'utf8')], [true, false]);

// ---- DS-1887: models side by side, each at one effort
const at = (m, effort) => `${id(m)}:${effort}`;
const four = await read(`/api/compare?ids=${[at(PRO, 'high'), at(PRO, 'medium'), at(OPEN, 'high'), at(FAR, 'high')].join(',')}&order=balance&harness=any`);
t('DS-1887 four models at an effort compare, one with no route here too, on one version and currency', [four.items.map((i) => [i.model.release, i.effort, i.figures.coding_index, i.model.runnable]), four.differs, four.fx.USD.gbp],
  [[['pro', 'high', 60, true], ['pro', 'medium', 50, true], ['open', 'high', 40, true], ['far', 'high', 90, false]], [], 0.78]);
t('DS-1887 one with no list price says so, and is given none', [four.example, four.items[0].example], [{ input: 1000000, output: 100000 }, { gbp: null, why: 'no_price', path: null, source: null, as_of: null }]);
t('DS-1887 AC2 a mismatch is named, whatever the harness', (await read(`/api/compare?ids=${at(PRO, 'high')},${at(OLD, 'high')}&harness=any`)).differs, ['version']);
for (const [what, path, want] of [
  ['AC2 a fifth', `/api/compare?ids=${['high', 'medium', 'low', 'max', 'xhigh'].map((e) => at(PRO, e)).join(',')}`, [400, 'filter']], ['one twice', `/api/compare?ids=${at(PRO, 'high')},${at(PRO, 'high')}`, [400, 'filter']],
  ['an effort that is no name', `/api/compare?ids=${id(PRO)}:a/b`, [400, 'filter']], ['another owner\'s model', `/api/compare?ids=${at(901, 'high')}`, [404, 'not_found']],
  ['another owner\'s model\'s results', `/api/compare?ids=${at(901, 'high')}&basis=desk`, [404, 'not_found']], ['a route\'s own results', `/api/compare?ids=${id(41)}&basis=desk`, [400, 'filter']],
]) t(`DS-1887 ${what} is refused`, await refused(path), want);

// November's work: 21 tickets run on pro at medium, 15 merged and one more with no launch evidence, three on open at
// high, one run on both, and one of another owner's repo.
const { BENCH_ONLY_PROFILE, setSizingRows } = await import('../desk/bin/machine.mjs');
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const HALF = 1_800_000, NOV = Date.parse('2026-11-10T00:00:00Z');
const lines = [], merges = [];
function work(key, hour, path, runner, effort, { repo = 'acme__web', merged = false, evidence = true, told = path } = {}) {
  const started = NOV + hour * 2 * HALF, session = `${key}-${hour}`, { state } = batchPaths(repo), utc = (n) => new Date(n).toISOString();
  lines.push({ v: 1, id: session, repo, ticket: key, run: session, session, started_at: utc(started), ended_at: utc(started + HALF), start: 'fresh', runner, login: 'default', model: told, actual_model: told, effort, usd: 7391.25, ms: HALF,
    windows: { readings: 2, start: { seven_day: { utilization: 0.1, resetsAt: 1795500000 } }, end: { seven_day: { utilization: 0.12, resetsAt: 1795500000 } } } });
  if (evidence) {
    const a = launchAttempt(state, { key }, { kind: 'fresh', configured: 'opus', drawn: 'opus', now: () => started });
    a.end('spawned', { preflight: 'opus', session });
    put(join(state, 'workers', `${key}.runs.jsonl`), `${JSON.stringify({ at: utc(started), ticket: key, session, attempt: a.attempt, runner, effort })}\n`);
    writeStopRow(join(state, 'workers', `${key}.exit.json`), session, { class: 'done', at: utc(started + HALF) });
  }
  if (merged) merges.push({ at: utc(started + 2 * HALF), repo: repo.replace('__', '/'), pr: String(100 + hour), sha: 'd'.repeat(40), by: 'merger', event: 'merged', ticket: key });
}
for (const slug of ['acme__web', 'employer__app']) put(join(CONFIG, 'repos', slug, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`${slug.replace('__', '/')}\` |\n| Default branch | \`main\` |\n`);
for (let i = 0; i < 21; i++) work(`WEB-${10 + i}`, i, 'glint/pro', 'claude', 'medium', { merged: i < 16, evidence: i !== 15 });
for (let i = 0; i < 3; i++) work(`WEB-${40 + i}`, 30 + i, 'opencode-go/glint/open', 'opencode-go', 'high', { merged: true, told: 'glint/open' });
work('WEB-50', 40, 'glint/pro', 'claude', 'medium', { merged: true });
work('WEB-50', 41, 'glint/pro', 'claude', 'high');
work('APP-1', 42, 'glint/pro', 'claude', 'medium', { repo: 'employer__app', merged: true });
writeFileSync(ledger, `${readFileSync(ledger, 'utf8')}${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
Object.assign(process.env, { DESK_MERGE_LOG: join(T, 'merges.jsonl'), DESK_BILLING: join(T, 'billing.md') });
put(join(T, 'merges.jsonl'), `${merges.map((m) => JSON.stringify(m)).join('\n')}\n`);
put(join(T, 'billing.md'), '| Tool | Name | Month | Fee (USD) | Overage (USD) |\n|---|---|---|---|---|\n| claude | default | 2026-11 | 200 | 0 |\n');
const reading = (day, used, resets_at) => JSON.stringify({ v: 1, day: day.slice(0, 10), at: day, kind: 'claude', name: 'default', read_at: day, windows: { seven_day: { used, resets_at } }, why: null }); // cut-ok: an ISO time's date
put(join(USAGE, 'quota-snapshots.jsonl'), `${[reading('2026-11-01T00:00:00Z', 0, '2026-11-08T00:00:00Z'), reading('2026-11-07T23:00:00Z', 60, '2026-11-08T00:00:00Z'), reading('2026-11-15T00:30:00Z', 0, '2026-11-22T00:00:00Z'),
  reading('2026-11-21T00:00:00Z', 40, '2026-11-22T00:00:00Z'), reading('2026-12-01T00:00:00Z', 0, '2026-12-06T00:00:00Z')].join('\n')}\n`);
const deskUrl = `/api/compare?ids=${at(PRO, 'medium')},${at(OPEN, 'high')},${at(PRO, 'low')}&basis=desk`;
const results = await read(deskUrl), [mine, thin, idle] = results.items;
t('DS-1887 desk\'s own results are the last whole month\'s, of the tickets one model alone ran', [results.desk, [mine.attempts, mine.accepted, mine.unverified, mine.ms / HALF]], [{ state: 'current', month: '2026-11', min_attempts: 20 }, [21, 15, 1, 21]]);
t('DS-1887 and a verified task has a cost, as a range where some plan use went unread', [mine.status, mine.per_task_usd.low > 0, mine.per_task_usd.high > mine.per_task_usd.low, mine.per_task_usd.high <= 200e6 / 15], ['estimated', true, true, true]);
t('DS-1887 AC3 under twenty attempts gives its counts and no rate', [thin.attempts, thin.accepted, thin.ms, thin.per_task_usd, thin.why], [3, 3, null, null, ['too_few_attempts']]);
t('DS-1887 AC3 one nothing ran on has none, not a cost of zero', [idle.attempts, idle.per_task_usd, idle.why], [0, null, ['no_attempts']]);
const endpoint = await read('/api/performance?month=2026-11&effort=high');
t('DS-1888 a run on a provider\'s endpoint, told only part of its model\'s path, is on that model\'s route here as in Compare', endpoint.items.map((i) => [i.release, i.model_id, i.attempts]).slice(0, 1), [['open', id(OPEN), 3]]);
const states = [], logged = [], toLog = process.stderr.write;
process.stderr.write = (text) => { logged.push(String(text)); return true; };
for (const value of ['a@x.io until soon', 'off']) {
  put(process.env.DESK_MACHINE, setSizingRows(BENCH_ONLY_PROFILE, [{ key: 'shared-accounts', value, why: 'a test' }]));
  states.push((await read(deskUrl)).desk.state);
}
process.stderr.write = toLog;
t('DS-1887 the server\'s log says where to read why, and names no account', [logged.join('').includes('plan-cost 2026-11 says why'), logged.join('').includes('a@x.io')], [true, false]);
t('DS-1887 the machine profile is read again each time: a row it cannot read stops the figures, and mending it brings them back', states, ['unreadable', 'current']);
put(join(T, 'merges.jsonl'), '');
const unproven = (await read(`${deskUrl}&order=cost`)).items[0];
t('DS-1887 AC3 with nothing merged the attempts stand and no task is verified', [unproven.attempts, unproven.accepted, unproven.per_task_usd, unproven.why], [21, 0, null, ['no_accepted_task']]);
const unmatchedUrl = `/api/compare?ids=${at(PRO, 'high')},${at(OLD, 'high')},${at(PRO, 'low')}&basis=desk`;
const alsoRan = (n, path, effort, more = {}) => writeFileSync(ledger, `${readFileSync(ledger, 'utf8')}${JSON.stringify({ ...lines[0], ...more, id: `also-${n}`, run: `also-${n}`, session: `also-${n}`, ticket: `WEB-6${n}`, runner: 'opencode-go', model: path, actual_model: path, effort })}\n`);
alsoRan(1, 'glint/old', 'default');
// One run read in November and again once it went on into December: it is December's alone.
alsoRan(3, 'glint/pro', 'low');
alsoRan(3, 'glint/pro', 'low', { ended_at: '2026-12-01T01:00:00Z' });
const whyNot = async (url) => (await read(url)).items.map((i) => [i.attempts, i.accepted, i.why]);
t('DS-1887 AC3 a model that ran only beside another, or at an effort nobody recorded, has unknown counts and says which', await whyNot(unmatchedUrl), [[null, null, ['runs_mixed']], [null, null, ['effort_not_recorded']], [0, 0, ['no_attempts']]]);
alsoRan(2, 'unheard-of', 'high');
t('DS-1887 AC3 and once a run matches no model, none is said to have had no attempts', (await whyNot(`${unmatchedUrl}&order=cost`))[2], [null, null, ['runs_unidentified']]);
t('DS-1887 its answer holds no run\'s own cost, no ticket and no other owner', ['7391', 'WEB-', 'employer', 'default'].filter((x) => JSON.stringify(results).includes(x)), []);

// ---- AC2, AC3: another revision, then one that cannot be trusted
const second = structuredClone(snapshot);
Object.assign(second.models[0], { lifecycle: 'deprecated', version: 2 });
// Three more that cannot be run: cheap is $0.10 at high and $0.20 at low, mid $0.50, and unpriced has no cost.
const CHEAP = 6, MID = 7, UNPRICED = 9;
second.models.push(model(CHEAP, 'cheap', null), model(MID, 'mid', null), model(UNPRICED, 'unpriced', null));
second.observations.push(...scores(CHEAP, 'low', 45, 0.2, 400), ...scores(CHEAP, 'high', 45, 0.1, 400), ...scores(MID, 'high', 55, 0.5, 400),
  ...scores(UNPRICED, 'high', 70, 1, 800).filter((o) => o.metric !== 'cost_per_task'));
t('a second revision is sound', publish('acme', second, { subs, now }), { rev: 2, problems: [] });
t('AC2 a cursor from the revision before is refused', await refused(`/api/models?limit=5&cursor=${cursor}`), [409, 'cursor_stale']);
t('performance resolved against an older revision is stale', (await read('/api/performance')).stale, true);
const beyond = await read('/api/models?order=cost');
t('AC4 models that cannot be run are ranked with the rest, each at its best effort', beyond.items.slice(0, 3).map((i) => [i.release, i.best_effort, i.efforts[0].score]), [['cheap', 'high', 73], ['far', 'high', 62.55], ['mid', 'high', 52.82]]);
t('DS-1885 and each effort carries the exact score that ranks it', beyond.items.slice(0, 3).map((i) => i.efforts[0]).every((e, i, all) => Math.abs(e.exact - e.score) <= 0.005 && (i === 0 || e.exact < all[i - 1].exact)), true);
const unpriced = async (order) => { const m = (await read(`/api/models?order=${order}`)).items.find((i) => i.release === 'unpriced'); return [m.rank, m.efforts[0].score]; };
t('DS-2144 AC4 one with no API price is ranked on your plans, and by no order that weighs the cost', [await unpriced('plan'), await unpriced('balance')], [[2, 56.7], [null, null]]);
const byPlan = await read(`/api/compare?ids=${at(UNPRICED, 'high')},${at(FAR, 'high')}&order=plan&harness=any`);
t('DS-2144 AC4 and compares in that order', [byPlan.status, byPlan.items.map((i) => i.figures.coding_index)], [200, [70, 90]]);
const third = structuredClone(second);
third.entitlements = third.entitlements.filter((e) => e.id === id(64));
t('a third, with one model that can be run, is sound', publish('acme', third, { subs, now }), { rev: 3, problems: [] });
const [lone, best] = [await read('/api/models?order=cost'), await read('/api/models?order=quality')];
t('AC4 with one model that can be run the orders still differ', [lone.items[0].release, best.items[0].release], ['cheap', 'far']);
t('DS-2144 AC3 a subscription fewer moves no score and no place', [lone.items.filter((i) => i.runnable).length < beyond.items.filter((i) => i.runnable).length, scoresIn(lone)], [true, scoresIn(beyond)]);
// Whose figure one is, and whether it may still be used: all of these would come first if they were ranked.
const fourth = structuredClone(third);
const lapsed = { url: 'https://bench.example/agents', sha256: 'b'.repeat(64), licence: 'Example terms', attribution: 'Example Bench', rights_until: AT };
const NEW = 8;
fourth.models.push(model(NEW, 'new', null));
fourth.observations.push(...scores(CHEAP, 'max', 100, 0.01, 1, { basis: 'estimate' }), ...scores(MID, 'max', 100, 0.01, 1, { source: lapsed }),
  ...scores(FAR, 'max', 100, 0.01, 1, { basis: 'provider' }), ...scores(PLAIN, 'max', 100, 0.01, 1, { source: { ...lapsed, url: 'https://other.example/agents', rights_until: null } }),
  ...scores(NEW, 'max', 100, 0.01, 1, { harness: 'codex' }), ...scores(NEW, 'high', 100, 0.01, 1, { basis: undefined }));
// One effort measured on two versions of a harness, each better at something.
fourth.observations.push(...scores(NEW, 'low', 70, 9, 9000, { harness_version: '1' }), ...scores(NEW, 'low', 20, 1, 100, { harness_version: '2' }));
// One effort measured in two harnesses, the first by name doing worse.
fourth.observations.push(...scores(OPEN, 'max', 20, 9, 9000, { harness: 'aider' }), ...scores(OPEN, 'max', 65, 1, 300, { harness: 'opencode' }));
for (const [m, more] of [[LOCALS.untested, { basis: 'estimate' }], [LOCALS.few, { source: lapsed }]]) fourth.observations.push({ ...local(m, 9000, 8, 50), ...more });
t('a fourth, saying whose each figure is, is sound', publish('acme', JSON.parse(JSON.stringify(fourth)), { subs, now }), { rev: 4, problems: [] });
const whose = await read('/api/models?order=quality');
const effortOf = (release, effort) => whose.items.find((i) => i.release === release).efforts.find((x) => x.effort === effort);
const top = (release, effort = 'max') => { const e = effortOf(release, effort); return e ? [e.basis, e.harness, e.source.site, e.score] : null; };
t('only results measured alike are ranked, and no estimate or figure whose rights have ended', [whose.ranking.basis, whose.ranking.harness, whose.ranking.sources, ['cheap', 'mid', 'far', 'plain', 'new'].map((r) => top(r)), top('new', 'high'), whose.items[0].release],
  ['independent', 'claude', ['bench.example'], [null, null, ['provider', 'claude', 'bench.example', null], ['independent', 'claude', 'other.example', null], ['independent', 'codex', 'bench.example', null]], ['unstated', 'claude', 'bench.example', null], 'far']);
t('a row is one harness version\'s figures, never the best of two', [[70, 9e6, 9000], [20, 1e6, 100]].some((w) => JSON.stringify(w) === JSON.stringify(['coding_index', 'cost_micro', 'time_s'].map((k) => effortOf('new', 'low')[k]))), true);
// harness=any: an index that scores each model in a harness of its own ranks them together, and still nothing else apart.
const any = await read('/api/models?order=quality&harness=any');
const anyOf = (release, effort) => { const e = any.items.find((i) => i.release === release).efforts.find((x) => x.effort === effort); return [e.harness, e.score]; };
t('DS-1885 AC5 with any harness, one measured in another is ranked too, and another source, basis or an estimate still is not', [any.ranking.harness, anyOf('new', 'max'), anyOf('plain', 'max')[1], anyOf('far', 'max')[1], anyOf('new', 'high')[1], any.items[0].release],
  [null, ['codex', 100], null, null, null, 'new']);
t('DS-1885 AC4 and one measured in two harnesses at one effort is ranked on the better, in every order', await Promise.all(['quality', 'cost', 'speed'].map(async (o) => { const e = (await get(`/api/models?order=${o}&harness=any`)); return JSON.parse(e.text).items.find((i) => i.release === 'open').efforts.find((x) => x.effort === 'max').harness; })),
  ['opencode', 'opencode', 'opencode']);
t('DS-1885 AC9 a local row says whose its coding index is', (await read('/api/models?view=local&harness=any')).items.filter((i) => ['open', 'local-unscored'].includes(i.release)).map((i) => [i.coding_index, i.coding_source?.site ?? null]), [[null, null], [65, 'bench.example']]);
t('DS-1885 the reply gives the rate a cost is shown at, and the cost in its own currency', [any.fx, any.items.find((i) => i.release === 'open').efforts[0].currency], [{ USD: { gbp: 0.78, as_of: '2026-12-23' } }, 'USD']);
t('DS-1885 no other harness is taken, and the local view takes it too', [await refused('/api/models?harness=codex'), (await read('/api/models?view=local&harness=any')).status], [[400, 'filter'], 200]);
const said = (await read(`/api/models/${id(MID)}`)).items[0].observations.find((o) => o.effort === 'max');
t('both are still in the model\'s evidence, with whose they are, whom to credit and when their rights ended', [(await read(`/api/models/${id(CHEAP)}`)).items[0].observations.filter((o) => o.basis === 'estimate').length, said.basis, said.source.attribution, said.source.rights_until],
  [3, 'independent', 'Example Bench', AT]);
t('neither makes a local run pass', (await read('/api/models?view=local')).items.filter((i) => ['local-untested', 'local-few'].includes(i.release)).map((i) => i.local.verdict), ['not_tested', 'not_tested']);
// A source's catalogue lists the one route that can be run, then is rolled back, so nothing confirms the listing.
const list = (...paths) => importDocument('acme', JSON.stringify({ v: 1, source: { id: 'bench', provider: 'opencode-go', url: 'https://bench.example/list', licence: 'CC-BY-4.0', attribution: 'Bench', rights_until: null },
  as_of: AT, effective_from: AT, effective_to: LATER, rows: paths.map((path) => ({ path, currency: 'USD', input: 1, output: 1, cache_read: 1, cache_write: 1 })) }), { now }).status;
const usable = async () => { const { routes: [r], runnable } = (await read(`/api/models/${id(OPEN)}`)).items[0]; return [runnable && r.runnable, r.covered, r.held, names(await read('/api/models?runnable=true'))]; };
t('a route its source lists can be run', [list('opencode-go/glint/open'), await usable()], ['published', [true, true, ['pool_unread'], ['open']]]);
const listed = (await read(`/api/compare?ids=${at(OPEN, 'high')}&harness=any&order=balance`)).items[0].example;
t('DS-1887 AC1 the example task is priced at the list\'s own prices in pounds, with none and all of its input cached', [Math.round(listed.gbp.at_0 * 1e12), Math.round(listed.gbp.at_100 * 1e12), listed.source], [858000, 858000, { site: 'bench.example', attribution: 'Bench' }]);
t('and once that list is rolled back it is held and cannot be, though its subscription still covers it', [list('opencode-go/glint/open', 'opencode-go/glint/new'), rollback('acme', 'bench', { now }).rev, await usable()],
  ['published', 1, [false, true, ['pool_unread', 'rolled_back'], []]]);
const heldRoute = (await read(`/api/models/${id(OPEN)}`)).items[0].routes[0];
t('DS-1886 AC2 its detail then gives the listing and its prices as held, with whose they are, and which reasons are its source\'s', [heldRoute.listings, heldRoute.catalogue_held], [[{ id: 'bench', as_of: AT, held: ['rolled_back'],
  source: { site: 'bench.example', licence: 'CC-BY-4.0', attribution: 'Bench' }, currency: 'USD', input: 1, output: 1, cache_read: 1, cache_write: 1, missing: {} }], ['rolled_back']]);
reverseLegacy('acme', { now });
const back = await read(`${deskUrl}&order=quality`);
t('DS-1887 once the sidecar naming the owner\'s repos is rolled back, no work is counted and no figure given', [back.desk.state, back.items.map((i) => [i.attempts, i.accepted, i.per_task_usd])], ['reversed', [[0, 0, null], [0, 0, null], [0, 0, null]]]);
t('DS-1886 nor is a route\'s last start given, and its detail says it is unknown, not that there was none', await read(`/api/models/${id(PRO)}`).then((r) => r.items[0].routes.map((x) => [x.last_start, x.missing.last_start])), Array(3).fill([null, 'not_observed']));
const undone = await read('/api/performance');
t('DS-1888 nor does any attempt count on My performance, and the read says why', [undone.state, undone.stale, undone.items, undone.cohort.attempts, undone.cohort.result, undone.options.repo], ['reversed', true, [], 0, null, []]);

// ---- DS-1890: feeds that go wrong, a price that moves and a model no longer offered
writeFileSync(join(modelsDir('acme'), 'sources.json'), JSON.stringify({ v: 1, sources: Object.entries(FEEDS).map(([id, f]) => ({ id, url: f.url, licence: 'Example terms', attribution: 'Example Gateway', rights_until: null })) }));
const PATH = 'opencode-go/glint/open';
const answers = (status, body = null, headers = {}) => async () => new Response(body && JSON.stringify(body), { status, headers });
const listing = (input) => ({ object: 'list', data: [{ id: PATH, object: 'model', name: 'Open', pricing: { input, output: '0.000002' } }] });
const pull = async (fetch) => { now += 40 * 60_000; await refresh('acme', 'gateway', { clock: () => now, sleep: async () => {}, random: () => 0, fetch }); return (await sourced()).gateway; };
const good = await pull(answers(200, listing('0.000001')));
t('DS-1890 a feed read is sound, credited and dated', [good.status, good.attribution, good.site, typeof good.good_at, Date.parse(good.until) > now], ['ok', 'Example Gateway', 'ai-gateway.vercel.sh', 'string', true]);
const wrong = [];
for (const [http, body, headers] of [[503], [401], [200, { nothing: 'like it' }], [429, null, { 'retry-after': '900' }]]) { const g = await pull(answers(http, body, headers)); wrong.push([g.status, g.good_at === good.good_at, g.retry_at && Date.parse(g.retry_at) > now - 60_000]); }
t('DS-1890 AC1 AC3 one offline, refused, corrupted or limited says which, and its last good reading and date stay', wrong, [['offline', true, true], ['refused', true, null], ['failed', true, null], ['limited', true, true]]);
t('DS-1890 AC3 and once it answers it is sound again, with a new date', await pull(answers(200, listing('0.000001'))).then((g) => [g.status, g.code, g.retry_at, g.good_at > good.good_at]), ['ok', null, null, true]);
await refresh('acme', 'codex', { clock: () => now, env: { HOME, CODEX_HOME: join(T, 'none') } });
const { codex, bench } = await sourced();
t('DS-1890 AC3 a tool\'s own list on this Mac that cannot be read is a failed read, never a provider offline', [codex.status, codex.code, codex.good_at], ['failed', 'list_unreadable', null]);
t('DS-1890 AC1 a copy put back is dated by when it was read, not when the one it replaced was', [bench.status, bench.code, bench.good_at], ['stale', 'rolled_back', AT]);
importDocument('acme', JSON.stringify({ v: 1, source: { id: 'ended', provider: 'elsewhere', url: 'https://ended.example/list', licence: 'Example terms', attribution: 'Ended', rights_until: new Date(now + 1).toISOString() },
  as_of: AT, effective_from: AT, effective_to: null, rows: [{ path: 'glint/ended', currency: 'USD', input: 1, output: 1, cache_read: 1, cache_write: 1 }] }), { now });
t('DS-1890 AC3 a licence that has ended is what is said, whatever else holds the copy', await sourced().then(({ ended }) => [ended.status, ended.code]), ['refused', 'rights_expired']);
const pointer = join(modelsDir('acme'), 'catalogue', 'gateway.json'), whole = readFileSync(pointer, 'utf8');
await pull(answers(503));
writeFileSync(pointer, '{}');
const damaged = [(await sourced()).gateway, await pull(answers(200, listing('0.000001')))];
t('DS-1890 AC1 a damaged copy is said to be one, before and after a refresh is refused over it', damaged.map((g) => [g.status, g.code]), [['failed', 'unreadable'], ['failed', 'unreadable']]);
writeFileSync(pointer, whole);

const fifth = JSON.parse(JSON.stringify(fourth));
// A route billed by price, which no plan can cover, and a reading that never said how long it stands.
fifth.routes.push(route(47, PRO, 'vercel-ai-gateway', PATH, 'high'));
fifth.windows.push(rec(72, { pool_id: id(52), window: 'weekly', model_ids: null, used: 40, limit: 100, unit: 'percent', resets_at: '2026-12-30T00:00:00Z', observed_at: AT, expires_at: null, missing: { model_ids: 'not_applicable', expires_at: 'not_published' } }));
await pull(answers(200, listing('0.000003')));
Object.assign(fifth.models.find((m) => m.id === id(OPEN)), { lifecycle: 'retired', version: 2 });
t('a fifth, with that model retired, is sound', publish('acme', fifth, { subs, now }), { rev: 5, problems: [] });
const priced = (await read(`/api/models/${id(PRO)}`)).items[0].routes.find((r) => r.id === id(47));
t('DS-1890 AC2 a gateway price that moved is dated on its route, though no plan covers it', [priced.covered, Date.parse(priced.price_changed_at) > now - 60_000], [false, true]);
const undated = (await sourced())['quota:opencode-go'];
t('DS-1890 a reading that never said how long it stands is stale since no day, not since its next reset', [undated.status, undated.until], ['stale', null]);
const gone = (await read(`/api/models/${id(OPEN)}`)).items[0];
t('DS-1890 AC2 a retired model cannot be run, though its subscription covers it', [gone.lifecycle, gone.runnable, gone.routes[0].covered, gone.routes[0].held.includes('model_retired'), names(await read('/api/models?runnable=true'))], ['retired', false, true, true, []]);
const sideBySide = (await read(`/api/compare?ids=${at(PRO, 'high')},${at(OPEN, 'high')}&harness=any`)).items;
t('DS-1887 a comparison says a retired model cannot be run, and carries each route\'s quota and moved price as the catalogue does',
  [sideBySide.map((i) => i.model.runnable), sideBySide[1].routes[0].held.includes('model_retired'), sideBySide[0].routes.find((r) => r.id === id(47)).price_changed_at], [[false, false], true, priced.price_changed_at]);

const current = JSON.parse(readFileSync(join(modelsDir('acme'), 'current.json'), 'utf8'));
writeFileSync(join(modelsDir('acme'), current.file), '{}');
const broken = await read('/api/models?runnable=true');
t('a revision that cannot be trusted gives no model to run, not the one before it', [broken.status, broken.state, broken.rev, broken.stale, broken.items], [200, 'unreadable', null, true, []]);
const without = await sourced();
t('DS-1890 AC1 the sources are still listed then, the figures of that revision as failed', [without.scores.status, without.scores.code, without.gateway.status], ['failed', 'unreadable', 'ok']);
const uncompared = await Promise.all(['', '&basis=desk'].map((b) => read(`/api/compare?ids=${at(PRO, 'high')}${b}`)));
t('DS-1887 a comparison of either kind says so too, with no figure, never that its models are gone', uncompared.map((r) => [r.status, r.state, r.items]), [[200, 'unreadable', []], [200, 'unreadable', []]]);
t('DS-1886 and one model\'s detail says so too, never that the model is gone', await read(`/api/models/${id(PRO)}`).then((r) => [r.status, r.state, r.items]), [200, 'unreadable', []]);

server.close();
console.log(fails ? `${fails} FAILED` : 'all desk-ui Models checks passed');
process.exit(fails ? 1 : 0);
