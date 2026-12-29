// suite: Models routes (each subscription's own model list matched to the scored models, once a day)
// layer: L2
// covers: desk/bin/models-routes.mjs desk/bin/model-list.mjs desk/bin/codex-catalog.mjs desk/bin/logins.mjs desk/bin/models-store.mjs desk/bin/supervisor.mjs
// Every login, model and score here is made up, under a throwaway HOME. The claude and codex on PATH are fakes
// that answer only a sign-in check and the model list's initialize request, and log any other call, which the last
// check finds none of. A Go list row has the shape of a real one (opencode.ai/inference/go/v1/models, 2026-12-26).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('models-routes-');
const HOME = join(T, 'home'), CONFIG = join(T, 'config'), FAKES = join(T, 'fakes'), CALLS = join(T, 'calls'), GO_LIST = join(T, 'go.json');
const LOGINS = { one: join(HOME, '.claude-logins', 'one'), two: join(HOME, '.claude-logins', 'two'), codex: join(HOME, '.codex') };
for (const d of [CONFIG, FAKES, ...Object.values(LOGINS)]) mkdirSync(d, { recursive: true });
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: CONFIG, DESK_MACHINE: join(T, 'machine.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs'),
  DESK_TEST_ENDPOINT_SUBSCRIPTIONS: JSON.stringify([{ kind: 'test-pass', label: 'Test Pass', short: 'Pass', keys: 'test-pass-keys', models: ['maker/far-1', 'maker/none-1'], contexts: { 'maker/far-1': 500000 }, efforts: { 'maker/far-1': ['high'] } }]),
  DESK_OPENCODE_MODELS_URL: pathToFileURL(GO_LIST).href, CALLS, PATH: `${FAKES}:${process.env.PATH}` });
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_SUBSCRIPTIONS']) delete process.env[k];

writeFileSync(join(FAKES, 'claude'), `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR;
if (a[0] === 'auth') { const signed = !fs.existsSync(dir + '/signed-out'); console.log(JSON.stringify({ loggedIn: signed })); process.exit(signed ? 0 : 1); }
if (!a.includes('--input-format')) { fs.appendFileSync(process.env.CALLS, 'claude ' + a.join(' ') + '\\n'); process.exit(1); }
let s = '';
process.stdin.on('data', (d) => {
  s += d;
  if (!s.includes('\\n')) return;
  if (s.includes('"user"')) fs.appendFileSync(process.env.CALLS, 'claude turn\\n');
  let models = null;
  try { models = JSON.parse(fs.readFileSync(dir + '/models.json', 'utf8')); } catch {}
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: models ? 'success' : 'error', request_id: JSON.parse(s).request_id, response: { models } } }));
  process.exit(0);
});
`);
writeFileSync(join(FAKES, 'codex'), `#!/bin/sh\n[ "$1 $2" = "login status" ] && exit 0\necho "codex $*" >> "$CALLS"\nexit 1\n`);
for (const f of ['claude', 'codex']) chmodSync(join(FAKES, f), 0o755);

const put = (file, body) => writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
const account = (dir, emailAddress) => put(join(dir, '.claude.json'), { oauthAccount: { emailAddress, planDisplayName: 'Ultra' } });
const listed = (value, resolvedModel, supportedEffortLevels) => ({ value, resolvedModel, displayName: value, description: '', supportedEffortLevels });
const CLAUDE = [listed('default', 'claude-glint-5-6[1m]', ['low', 'high']), listed('glint', 'claude-glint-5-6', ['low', 'high']), listed('small', 'claude-small-4-5-20260101'), listed('fable', 'claude-fable-5-2', ['high'])];
const codexList = (fetched_at) => put(join(LOGINS.codex, 'models_cache.json'), { fetched_at, models: [{ slug: 'gpt-9.3-astra', priority: 1, context_window: 272000, max_context_window: 872000, supported_reasoning_levels: [{ effort: 'medium', description: '' }] }, { slug: 'gpt-9-new', priority: 2 }] });
const goRow = (id, name, more = {}) => ({ id, object: 'model', owned_by: 'opencode', name, type: 'chat', capabilities: { reasoning: { effort: ['low', 'high', 'max'] } }, limit: { context: 1048576, output: 131072 }, ...more });
const goLists = (rows) => put(GO_LIST, { object: 'list', data: rows });
const GO_ROWS = [goRow('kite-k3.1-pro', 'Kite K3.1 Pro'), goRow('kite-k3.1-pro-fast', 'Kite K3.1 Pro Fast'), goRow('twin-1', 'Twin 1'), goRow('pick-1', 'Pick 1', { type: 'decision' })];
const subscriptions = (more = [], accounts = []) =>put(join(CONFIG, 'subscriptions.md'), ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| claude | one | ~/.claude-logins/one | default |', '| claude | two | ~/.claude-logins/two | unused |',
  '| codex | default | ~/.codex | default |', '| opencode-go | kite | ~/kite.key | unused |', ...more, '', '| Name | Account | Plan | Model |', '|---|---|---|---|', '| kite | a@x.io | Go Plus | - |', ...accounts, ''].join('\n'));

const DAY = 24 * 60 * 60 * 1000, NOW = Date.now(), iso = (at) => new Date(at).toISOString();
account(LOGINS.one, 'a@x.io');
account(LOGINS.two, 'a@x.io');
for (const d of [LOGINS.one, LOGINS.two]) put(join(d, 'models.json'), CLAUDE);
codexList(iso(NOW - 60_000));
goLists(GO_ROWS);
writeFileSync(join(HOME, 'kite.key'), 'k\n', { mode: 0o600 });
subscriptions();

const { buildOnce, buildRoutes } = await import('../desk/bin/models-routes.mjs');
const { importBenchmarks, readBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
const { amend, publish, readModels } = await import('../desk/bin/models-store.mjs');
const { modelsRead } = await import('../desk/bin/desk-ui-models.mjs');
const { WORKER_TOOLS } = await import('../desk/bin/worker-tools.mjs');
const { FEEDS } = await import('../desk/bin/models-catalogue.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

// ---- the scores
t('with no Models data there is nothing to build', [await buildOnce({ day: '2026-12-01' }), existsSync(join(T, 'desk', 'models-routes-daily.json'))], [null, false]);
const NAMES = [['Claude Glint 5.6', 60], ['Small 4.5', 30], ['Fable 5.2', 99], ['GPT-9.3 Astra', 55], ['GPT-9.3', 54], ['Kite K3.1 Pro', 50], ['Far 1', 70], ['Twin 1', 20], ['twin-1', 21]];
const document = { v: 1, source: { url: 'https://bench.example/agents', licence: 'CC-BY-4.0', attribution: 'Bench', rights_until: null }, as_of: iso(NOW - DAY),
  models: NAMES.map(([release]) => ({ publisher: 'glint', release, lifecycle: 'active', weights: 'closed', licence: null })),
  results: NAMES.map(([release, value]) => ({ publisher: 'glint', release, basis: 'independent', version: '2.1', harness: 'claude', harness_version: null, effort: 'high', missing: { harness_version: 'not_published' },
    figures: [{ metric: 'coding_index', value, unit: 'points' }, { metric: 'cost_per_task', value: value * 1e4, unit: 'micro', currency: 'USD' }, { metric: 'time_per_task', value: 600, unit: 'seconds' }] })) };
t('the made-up scores are taken', importBenchmarks('ben', JSON.stringify(document), { now: NOW - 1000 }).coverage, { listed: 9, kept: 9, set_aside: 0 });
// The daily run also reads Arena's public scores, which need nothing set up: with no licence recorded nothing is sent.
put(join(modelsDir('ben'), 'sources.json'), { v: 1, sources: [{ id: 'arena-coding', url: FEEDS['arena-coding'].url, licence: '', attribution: 'Arena', rights_until: null }] });
const observations = () => JSON.stringify(readModels('ben').observations);
const scores = observations();

const shown = async (now = NOW) => (await modelsRead('/api/models', 'order=balance&harness=any', now)).body.items;
const mine = async (now) => (await shown(now)).filter((m) => m.runnable).map((m) => [m.release, m.rank != null, [...new Set(m.routes.flatMap((r) => r.plans.map((p) => `${p.kind} ${p.plan}`)))]]).sort();
const build = (now = NOW) => buildRoutes({ now });
t('before a build no model can be run', await mine(), []);

// ---- a build
// What a worker of this repo starts on: the coding subscription and the models of its config, read afresh.
put(join(CONFIG, 'desk-config.md'), '## 3b. Limits\n\n| Key | Value | Why |\n|---|---|---|\n');
const START = `const [{ configuredRoute }, E] = await Promise.all(['worker-policy.mjs', 'desk-env.mjs'].map((f) => import(process.argv[1] + '/' + f)));
const r = configuredRoute(); console.log(JSON.stringify([r?.login?.tool, r?.login?.name, r?.go ?? null, r?.codex ?? null, E.workerModels()]));`;
const starts = () => spawnSync(process.execPath, ['--input-type=module', '-e', START, pathToFileURL(BIN).href], { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: join(CONFIG, 'desk-config.md') } }).stdout;
const startsOn = starts();
t('a worker starts on the coding default', JSON.parse(startsOn || '[]').slice(0, 4), ['claude', 'one', null, null]);
const first = await build();
t('AC11 with routes in the Models data its subscription and model are as before', starts(), startsOn);
const ALL = [['Claude Glint 5.6', true, ['claude Ultra']], ['GPT-9.3 Astra', true, ['codex null']], ['Kite K3.1 Pro', true, ['opencode-go Go Plus']], ['Small 4.5', true, ['claude Ultra']]];
t('AC1 every scored model the subscriptions offer can be run, ranked, naming its plan', await mine(), ALL);
const far = (await shown()).find((m) => m.release === 'Far 1');
t('AC2 one no subscription offers has no plan', [far.runnable, far.routes], [false, []]);
t('AC3 a listed model with no exact match is named and matched to nothing', [first.lines.filter((l) => l.includes('no exact match')), (await shown()).find((m) => m.release === 'GPT-9.3').routes],
  [["  no exact match in Desk's models: gpt-9-new", "  no exact match in Desk's models: opencode-go/kite-k3.1-pro-fast"], []]);
t('AC3 nor is one whose name fits two', [first.lines.filter((l) => l.includes('more than one')), (await shown()).filter((m) => /twin/i.test(m.release)).map((m) => m.runnable)], [["  more than one of Desk's models has this name: opencode-go/twin-1"], [false, false]]);
const fable = (await shown()).find((m) => m.release === 'Fable 5.2');
t('AC4 a Fable model gets no route', [fable.prohibited, fable.runnable, fable.routes, first.lines.filter((l) => l.includes('not allowed'))], [true, false, [], ['  not allowed: claude-fable-5-2']]);
const pools = () => readModels('ben').pools.map((p) => p.subscriptions.sort()).sort();
t('AC5 two logins on one account share one allowance', pools(), [['claude one', 'claude two'], ['codex default'], ['opencode-go kite']]);
t('AC10 the scores and their dates are as they were', observations() === scores, true);
t('each match is recorded as an exact name', readModels('ben').aliases.map((a) => a.name).sort(), ['claude-glint-5-6', 'claude-small-4-5-20260101', 'gpt-9.3-astra', 'opencode-go/kite-k3.1-pro']);
t('an effort its tool gives is a route of its own', readModels('ben').routes.map((r) => `${r.path} ${r.effort}`).sort(),
  ['claude-glint-5-6 high', 'claude-glint-5-6 low', 'claude-small-4-5-20260101 null', 'gpt-9.3-astra medium', 'opencode-go/kite-k3.1-pro high', 'opencode-go/kite-k3.1-pro low', 'opencode-go/kite-k3.1-pro max']);
const facts = (path, now = NOW) => { const r = readModels('ben', { now }).routes.find((x) => x.path === path); return [r.harness, r.tools, r.context]; };
t('DS-1993 AC2 each route names its harness\'s tools and its model\'s context', ['claude-glint-5-6', 'gpt-9.3-astra', 'opencode-go/kite-k3.1-pro'].map((p) => facts(p)), [['claude', WORKER_TOOLS, 200000], ['codex', ['Bash', 'Edit'], 272000], ['claude', WORKER_TOOLS, 1048576]]);
const ids = () => { const m = readModels('ben'); return ['aliases', 'routes', 'pools'].map((k) => m[k].map((r) => r.id).sort()); };
const kept = JSON.stringify(ids());
await build(NOW + 1000);
t('a second build keeps every id', JSON.stringify(ids()) === kept, true);

// ---- a list that cannot be read
const T1 = NOW + DAY;
codexList(iso(T1 - 60_000));
goLists('not a list');
const partly = await build(T1);
t('AC7 the output says which list failed', [partly.failed, partly.lines.filter((l) => l.includes('could not be read')).map((l) => l.split(':')[0])], [true, ['OpenCode Go kite']]);
t('AC7 its last routes are kept', await mine(T1), ALL);
t('AC8 until two days after they were confirmed, while the others go on', (await mine(NOW + 1000 + 2 * DAY)).map(([r]) => r), ['Claude Glint 5.6', 'GPT-9.3 Astra', 'Small 4.5']);
t('AC8 and with no build for two days no model can be run', await mine(T1 + 2 * DAY), []);
put(join(LOGINS.one, 'signed-out'), '');
const out = await build(T1);
t('AC7 a signed-out login is named, and one still signed in answers for the account', [out.lines.filter((l) => l.startsWith('Claude one')).map((l) => l.includes('it is signed out')), out.lines.some((l) => l.startsWith('Claude two: 3 listed, 2 scored'))], [[true], true]);
t('and both stay on one allowance', pools()[0], ['claude one', 'claude two']);
rmSync(join(LOGINS.one, 'signed-out'));
codexList(iso(T1 - 2 * DAY));
t('AC8 a Codex catalog two days old confirms nothing', (await build(T1)).lines.some((l) => l.startsWith('Codex default: its model list could not be read (Codex last fetched')), true);
codexList(iso(T1));
goLists(GO_ROWS.filter((r) => r.id !== 'kite-k3.1-pro'));
await build(T1);
t('a model its tool stops listing has no plan at once', (await shown(T1)).find((m) => m.release === 'Kite K3.1 Pro').routes, []);
goLists(GO_ROWS);
await build(T1);
t('and one listed again keeps the ids it had', JSON.stringify(ids()) === kept, true);

// ---- a login that changes account, or goes
account(LOGINS.two, 'b@x.io');
await build(T1);
t('a login on another account now has an allowance of its own', pools(), [['claude one'], ['claude two'], ['codex default'], ['opencode-go kite']]);
put(join(CONFIG, 'subscriptions.md'), readFileSync(join(CONFIG, 'subscriptions.md'), 'utf8').replace(/^\| claude \| two .*\n/m, ''));
await build(T1);
t('a login no longer listed has none', pools(), [['claude one'], ['codex default'], ['opencode-go kite']]);

// ---- an entitlement published by hand on an allowance of its own
let inForce = null;
amend('ben', (s) => { inForce = structuredClone(s); return s; });
const byHand = inForce.entitlements.find((e) => e.subscription.name === 'one'), HAND = '00000000-0000-4000-8000-0000000000aa';
t('one is published by hand', publish('ben', { ...inForce, pools: [{ id: HAND, version: 1, owner: 'ben', captured_at: iso(NOW), provider: 'anthropic' }], routes: inForce.routes.filter((r) => r.id === byHand.route_id),
  entitlements: [{ ...byHand, version: byHand.version + 1, pool_id: HAND, source: 'by hand' }], windows: [] }).problems, []);
const poolsOf = (name) => readModels('ben').pools.filter((p) => p.subscriptions.includes(name)).map((p) => p.id);
await build(T1);
t('the next build draws that account on it, and builds the others', [poolsOf('claude one'), pools()], [[HAND], [['claude one'], ['codex default'], ['opencode-go kite']]]);
account(LOGINS.one, 'c@x.io');
const moved = await build(T1);
t('once the login is on another account it is left out, and the build goes on', [poolsOf('claude one').includes(HAND), pools(), moved.lines.filter((l) => l.includes('left out')).length], [false, [['claude one'], ['codex default'], ['opencode-go kite']], 1]);
account(LOGINS.one, 'a@x.io');

// ---- a kind that serves a fixed list, as Token Pass does
subscriptions(['| test-pass | team | ~/team.key | unused |']);
t('a fixed-list subscription with no key is named, and offers nothing', [(await build(T1)).lines.some((l) => l.startsWith('Test Pass team: its model list could not be read')), (await shown(T1)).find((m) => m.release === 'Far 1').routes], [true, []]);
writeFileSync(join(HOME, 'team.key'), 'k\n', { mode: 0o600 });
t('with one, its models are matched by the name after their vendor', [(await build(T1)).lines.filter((l) => l.includes('test-pass/')), (await shown(T1)).find((m) => m.release === 'Far 1').routes.map((r) => [r.path, r.harness, r.runnable])],
  [["  no exact match in Desk's models: test-pass/maker/none-1"], [['test-pass/maker/far-1', 'claude', true]]]);
t('DS-1993 AC2 and its route has the context and the effort recorded beside the list', [facts('test-pass/maker/far-1', T1), readModels('ben', { now: T1 }).routes.filter((r) => r.path === 'test-pass/maker/far-1').map((r) => r.effort)], [['claude', WORKER_TOOLS, 500000], ['high']]);
goLists(GO_ROWS.map(({ limit, ...r }) => r));
await build(T1);
t('DS-1993 AC4 a model whose list gives no context has none, saying why', readModels('ben', { now: T1 }).routes.filter((r) => r.path === 'opencode-go/kite-k3.1-pro').map((r) => [r.context, r.missing.context]), Array(3).fill([null, 'not_published']));
goLists(GO_ROWS);
await build(T1);

// ---- a login with no readable account, on a name whose allowance has since been recorded for an account
const KEYS = ['lone', 'mate'], keyRow = (n) => `| opencode-go | ${n} | ~/${n}.key | unused |`, onAccount = (n) => `| ${n} | d@x.io | Go Plus | - |`;
for (const n of KEYS) writeFileSync(join(HOME, `${n}.key`), 'k\n', { mode: 0o600 });
const buildWith = async (names, accounts) => { subscriptions(names.map(keyRow), accounts.map(onAccount)); await build(T1); return names.map((n) => poolsOf(`opencode-go ${n}`)); };
const [[byName]] = await buildWith(['lone'], []);
t('once its account is known it and a second key on that account share its allowance', await buildWith(KEYS, KEYS), [byName, byName].map((id) => [id]));
t('with the login gone the second key keeps it', await buildWith(['mate'], ['mate']), [[byName]]);
const [apart, mates] = await buildWith(KEYS, ['mate']);
t('listed again with no account it has another allowance, and the build goes on', [apart.length, apart[0] !== byName, mates], [1, true, [byName]]);
t('which the next build keeps', await buildWith(KEYS, ['mate']), [apart, mates]);
t('and nothing holds its routes for another account\'s allowance', [...new Set(readModels('ben', { now: T1 }).routes.flatMap((r) => r.entitlements).filter((e) => e.subscription.name === 'lone').flatMap((e) => e.held))], ['pool_unread']);
t('its account known again, the two share one', new Set((await buildWith(KEYS, KEYS)).flat()).size, 1);

// ---- another owner's
subscriptions();
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rec = (n, fields) => ({ id: ID(n), version: 1, owner: 'employer', captured_at: iso(NOW), ...fields });
const theirs = { v: 1, owner: 'employer', models: [rec(1, { publisher: 'x', release: 'x', weight_licence: 'MIT', lifecycle: 'active' })], aliases: [],
  routes: [rec(2, { model_id: ID(1), provider: 'anthropic', path: 'x', harness: 'claude', harness_version: '1', effort: 'high', tools: [], context: 1, region: 'eu' })], pools: [rec(3, { provider: 'anthropic' })],
  entitlements: [rec(4, { route_id: ID(2), pool_id: ID(3), subscription: { kind: 'claude', name: 'two' }, source: 'by hand', status: 'active', observed_at: iso(NOW), expires_at: iso(NOW + 9 * DAY) })], windows: [], observations: [] };
t('a build has already made routes from the login another owner then names', pools().flat().includes('claude two'), true);
t('another owner\'s snapshot is sound', publish('employer', theirs).problems, []);
const unset = await build(T1).catch((e) => e.message);
t('with two owners and none named nothing is built', String(unset).startsWith('whose Models data to build is not known'), true);
put(join(CONFIG, 'models-owner'), 'ben\n');
const shared = await build(T1);
t('AC6 no route is made from a subscription another owner\'s data names, and the output does not name it', [pools().flat().includes('claude two'), shared.lines.filter((l) => l.startsWith('#')), shared.lines.some((l) => l.includes('two'))],
  [false, ['#2 may belong to another owner, so no route was made from it'], false]);
t('AC6 and theirs is left alone', readModels('employer').rev, 1);
put(join(CONFIG, 'models-owner'), 'employer\n');
t('AC6 nor does their build take the logins yours covers', [(await build(T1)).lines.filter((l) => l.startsWith('#')).map((l) => l.split(' ')[0]), readModels('employer').rev], [['#1', '#3', '#4'], 1]);
put(join(CONFIG, 'models-owner'), 'ben\n');

// ---- a refusal, and the day
put(join(CONFIG, 'subscriptions.md'), `${readFileSync(join(CONFIG, 'subscriptions.md'), 'utf8').replace('| codex | default | ~/.codex | default |', '| codex | default | ~/.codex | sometimes |')}`);
const rev = readModels('ben').rev;
t('a subscriptions file desk cannot read changes nothing', [String(await build(T1).catch((e) => e.message)).startsWith('the subscriptions file has rows'), readModels('ben').rev], [true, rev]);
subscriptions();
const run = () => spawnSync(process.execPath, [join(BIN, 'models-routes.mjs'), 'run'], { encoding: 'utf8', env: process.env });
const once = run(), again = run();
t('AC9 the day\'s first run builds the routes', [once.status, once.stdout.includes(`revision ${rev + 1} is in force`)], [0, true]);
t('AC9 and a later one that day does nothing', [again.status, again.stdout, readModels('ben').rev], [0, '', rev + 1]);
t('AC9 the next day builds them again', (await buildOnce({ day: '2099-01-01' })).rev > rev + 1, true);
t('AC10 the scores are still as they were', [observations() === scores, readBenchmarks('ben').results.independent.length], [true, 9]);

t('the lists cost no model turn', existsSync(CALLS) ? readFileSync(CALLS, 'utf8') : '', '');
process.exit(fails ? 1 : 0);
