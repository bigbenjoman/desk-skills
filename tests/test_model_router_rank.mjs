// suite: the shadow router's economic pick (routes ranked by expected cost, time, allowance and measured chance)
// layer: L2
// covers: desk/bin/model-router-rank.mjs desk/bin/model-router.mjs desk/bin/model-router-chance.mjs desk/bin/models-store.mjs desk/bin/models-benchmarks.mjs desk/bin/models-routes.mjs
// A made-up Models snapshot and benchmark document are published to a throwaway usage folder and read back
// through the stores, with synthetic plan readings and finished tickets on a fixed clock. Nothing is read from
// this computer's logins and nothing is sent.
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('model-router-rank-');
const CONFIG = join(T, 'config');
mkdirSync(join(T, 'home'), { recursive: true });
mkdirSync(CONFIG);
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: CONFIG, DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs'),
  DESK_QUEUE: join(T, 'queue.json'), DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_MERGE_LOG: join(T, 'merges.jsonl'), DESK_GH_REPO: 'acme/app' });
writeFileSync(join(CONFIG, 'subscriptions.md'), ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| claude | default | ~/.claude | default |', '| codex | default | ~/.codex | default |', ''].join('\n'));
const { publish } = await import('../desk/bin/models-store.mjs');
const { importBenchmarks } = await import('../desk/bin/models-benchmarks.mjs');
const { checkPolicy, claudeRouteLogin, parseRoute, routeId, takeSnapshot } = await import('../desk/bin/model-router.mjs');
const { difficultyOf, modelsCandidates, prepareRanking, rankRoutes, readEconomics } = await import('../desk/bin/model-router-rank.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [got, want].map((v) => JSON.stringify(v)); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const H = 3_600_000, DAY = 24 * H;
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (n) => new Date(n).toISOString();
const AT = iso(NOW - H), LATER = iso(NOW + DAY), MEASURED = iso(NOW - 9 * DAY);
const OWNER = 'acme';
const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';
const SOL = 'codex/gpt-6.1-sol@codex:high';

// ---- the Models data -------------------------------------------------------------------------------
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rec = (n, fields) => ({ id: id(n), version: 1, owner: OWNER, captured_at: AT, ...fields });
const model = (n, publisher, release, more = {}) => rec(n, { publisher, release, weight_licence: null, lifecycle: 'active', missing: { weight_licence: 'not_applicable' }, ...more });
const route = (n, m, provider, path, harness, effort) => rec(n, { model_id: id(m), provider, path, harness, harness_version: '2.1.355', effort, tools: ['Bash', 'Edit'], context: 400000, region: 'eu' });
const entitled = (n, r, pool, kind) => rec(n, { route_id: id(r), pool_id: id(pool), subscription: { kind, name: 'default' }, source: 'subscriptions file', status: 'active', observed_at: AT, expires_at: LATER });
const windowed = (n, pool, used) => rec(n, { pool_id: id(pool), window: 'weekly', model_ids: null, used, limit: 100, unit: 'percent', resets_at: LATER, observed_at: AT, expires_at: LATER, missing: { model_ids: 'not_applicable' } });
const snapshot = (change = () => {}) => {
  const s = { v: 1, owner: OWNER,
    models: [model(1, 'anthropic', 'claude-opus-5-5'), model(2, 'anthropic', 'claude-sonnet-5-5'), model(3, 'openai', 'gpt-6.1-sol'), model(4, 'anthropic', 'claude-opus-4-1', { lifecycle: 'retired' }), model(5, 'anthropic', 'claude-fable-5-1')],
    aliases: [], pools: [rec(31, { provider: 'anthropic' }), rec(32, { provider: 'openai' })],
    routes: [route(21, 1, 'anthropic', 'claude-opus-5-5', 'claude', 'high'), route(22, 2, 'anthropic', 'claude-sonnet-5-5', 'claude', 'medium'), route(23, 3, 'openai', 'gpt-6.1-sol', 'codex', 'high'),
      route(24, 4, 'anthropic', 'claude-opus-4-1', 'claude', 'high'), route(25, 1, 'anthropic', 'claude-opus-5-5', 'claude', 'max')],
    entitlements: [entitled(41, 21, 31, 'claude'), entitled(42, 22, 31, 'claude'), entitled(43, 23, 32, 'codex'), entitled(44, 24, 31, 'claude')],
    windows: [windowed(51, 31, 20), windowed(52, 32, 5)], observations: [] };
  change(s);
  return s;
};
// Each model's figures at one effort: its coding index, dollars and seconds a task, null for one not published.
const FIGURES = { 'claude-opus-5-5 high': [60, 10, 3600], 'claude-sonnet-5-5 medium': [50, 2, 1800], 'gpt-6.1-sol high': [58, 10, 3600] };
const document = (figures = FIGURES, more = () => ({})) => JSON.stringify({ v: 1, source: { url: 'https://bench.example.test/coding', licence: 'Example terms 1', attribution: 'Example Bench', rights_until: null }, as_of: MEASURED,
  models: [...new Set(Object.keys(figures).map((k) => k.split(' ')[0]))].map((release) => ({ publisher: release.startsWith('gpt') ? 'openai' : 'anthropic', release, lifecycle: 'active', weights: 'closed', licence: null })),
  results: Object.entries(figures).map(([k, [index, usd, seconds]]) => {
    const [release, effort] = k.split(' ');
    const figure = (metric, value, unit, extra = {}) => ({ metric, value, unit, ...extra, ...(value === null ? { missing: 'not_published' } : {}) });
    return { publisher: release.startsWith('gpt') ? 'openai' : 'anthropic', release, basis: 'independent', version: '4.1', harness: 'bench-agent', harness_version: '2.0', effort,
      figures: [figure('coding_index', index, 'points'), figure('cost_per_task', usd === null ? null : usd * 1e6, 'micro', { currency: 'USD' }), figure('time_per_task', seconds, 'seconds')], ...more(release) };
  }) });
let folders = 0;
// The Models data as readEconomics reads it, from a usage folder of its own.
function modelsData({ change, figures, more } = {}) {
  const dir = join(T, `usage-${folders++}`);
  process.env.DESK_USAGE_DIR = dir;
  const put = publish(OWNER, snapshot(change), { usage: dir, now: NOW });
  if (put.problems.length) throw new Error(JSON.stringify(put.problems));
  const took = importBenchmarks(OWNER, document(figures, more), { usage: dir, now: NOW - 1 });
  if (took.status !== 'published' || took.set_aside.length) throw new Error(JSON.stringify(took));
  return readEconomics(join(T, 'state'), { dir, now: NOW });
}

// ---- finished tickets, readings and the policy -------------------------------------------------------
// `accepted` of ten finished stories of one size on one route.
const ten = (r, difficulty, accepted, kind = 'story') => Array.from({ length: 10 }, (_, i) => ({ ticket: `${r} ${difficulty} ${i}`, finished: iso(NOW - (i + 1) * DAY), stopped: {}, left: null, route: r, kind, difficulty, accepted: i < accepted }));
// Every route does the small ones; Sonnet passes few of the larger ones first time.
const HISTORY = [...ten(OPUS, 'S', 9), ...ten(SONNET, 'S', 9), ...ten(SOL, 'S', 9), ...ten(OPUS, 'M', 9), ...ten(SONNET, 'M', 3), ...ten(SOL, 'M', 9)];
const CHANCE = { min_tickets: 10, window_days: 90 };
const MID = 3.5 * DAY; // half the week gone, so projected use is twice the use so far
const claude = (used) => ({ five_hour: null, seven_day: { utilization: used, resetsAt: (NOW + MID) / 1000 }, at: NOW, none: ['five_hour'] });
const codex = (used) => ({ reading: { five_hour: null, seven_day: { used: used * 100, resetsAt: (NOW + MID) / 1000, limited: false }, at: NOW, none: ['five_hour'] }, until: null });
const EVIDENCE = { verified_at: AT, expires_at: LATER };
const ECONOMICS = { value_of_time_gbp_per_hour: 60, allowance_rate: 1, order: [SOL, OPUS, SONNET], data_handling: { claude: 'no-training', codex: 'no-training' } };
const block = (economics = ECONOMICS, over = {}) => ({
  requirements: { harnesses: ['claude-code', 'codex'], tools: ['bash', 'edit'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [{ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high', tools: ['bash', 'edit'], data_handling: 'no-training', evidence: EVIDENCE }],
  threshold: 0.6, ...(economics ? { economics } : {}), ...over });
const load = (b) => { const r = checkPolicy(b); if (r.invalid) throw new Error(`fixture policy invalid: ${r.invalid}`); return r; };
const BASE = modelsData();
const ready = ({ economics = ECONOMICS, over, data = BASE, results = HISTORY, chance = CHANCE, use = 0.2875, sol = 0.2875 } = {}) => prepareRanking(load(block(economics, over)), { ...data, results, chance },
  { now: NOW, rows: [], readings: { claude: () => claude(use), codex: () => (sol === null ? null : codex(sol)) } });
const small = { issue_type: 'story', size_band: 'S' }, medium = { issue_type: 'story', size_band: 'M' };
const rank = (opts, given = {}) => rankRoutes(ready(opts), { projection: medium, sensitivity: 'ordinary', ...given });
const says = (r) => [r.route, r.basis, r.reason, r.missing];
const row = (r, routeName) => r.ranked.find((x) => x.route === routeName);
const why = (r, routeName) => r.excluded.find((x) => x.route === routeName)?.reasons ?? null;

// ---- the candidates ----------------------------------------------------------------------------------
{
  const names = BASE.routes.length ? modelsCandidates(BASE).map((c) => c.route) : null;
  t('AC6 the candidates are the Models data\'s routes a plan covers, not the policy\'s one, with no retired model and none on no plan', names, [OPUS, SONNET, SOL]);
  // The store refuses to publish such a route, so one is put in past it.
  const fable = { ...BASE.routes[0], path: 'claude-fable-5-1' }, renamed = { ...BASE.routes[0], path: 'claude-next', model: { ...BASE.routes[0].model, release: 'claude-fable-6' } };
  t('AC6 a Fable model is never one, by its path or its release', modelsCandidates({ ...BASE, routes: [fable, renamed] }), []);
  t('AC6 nor may the fixed order name one', checkPolicy(block({ order: ['claude/claude-fable-5-1@claude-code:high'] })).invalid, 'economics');
  const extra = rank({ economics: { ...ECONOMICS, order: ['claude/claude-haiku-5-5@claude-code:low', SONNET], value_of_time_gbp_per_hour: undefined } });
  t('AC6 the fixed order orders the candidates and adds none', [says(extra), extra.ranked.map((r) => r.route)], [[SONNET, 'fixed_order', 'figures_missing', ['value_of_time_gbp_per_hour']], [SONNET, OPUS, SOL]]);
  t('AC6 with no Models data there is no candidate, whatever the policy lists', says(rank({ data: { ...readEconomics(join(T, 'state'), { dir: join(T, 'empty'), now: NOW }) } })), [null, 'hold', 'models_absent', []]);
}

// ---- a model an endpoint subscription names with its maker ----------------------------------------------
{
  const TP = 'vercel-token-pass', models = ['zai/glm-5.3', 'zai/glm-5.3-flash', 'moonshotai/kimi-k3', 'moonshotai/kimi-k3.1-pro'];
  const on = (provider, path) => ({ ...BASE.routes[0], provider, path });
  const found = modelsCandidates({ ...BASE, routes: models.map((m) => on(TP, `${TP}/${m}`)) }, { [TP]: 'no-training' });
  t('each Token Pass model is a candidate a route can name, held for nothing', found.map((c) => [c.provider, c.model, c.route, c.source.held]).sort(), models.map((m) => [TP, m, `${TP}/${m}@claude-code:high`, []]).sort());
  t('a route\'s provider ends at the first slash, and its id is read back whole', models.map((m) => { const r = parseRoute(`${TP}/${m}@claude-code:high`); return [r?.provider, r?.model, r && routeId(r)]; }), models.map((m) => [TP, m, `${TP}/${m}@claude-code:high`]));
  const named = `${TP}/zai/glm-5.3@claude-code:high`;
  const policy = (c) => checkPolicy(block({ ...ECONOMICS, order: [named, OPUS] }, { candidates: [...block().candidates, { ...block().candidates[0], provider: TP, model: 'zai/glm-5.3', ...c }], rules: [{ id: 'easy', when: { complexity: ['low'] }, prefer: named }] }));
  t('a policy may name one as a candidate, in a rule and in the fixed order', [policy().invalid ?? null, policy().policy?.candidates.map((c) => c.route)], [null, [OPUS, named]]);
  t('no other provider\'s model holds a slash, nor does one hold two, an empty part or a Fable name in the order',
    [parseRoute('claude/zai/glm-5.3@claude-code:high'), parseRoute('codex/openai/gpt-6.1-sol@codex:high'), parseRoute(`${TP}/a/b/c@claude-code:high`), parseRoute(`${TP}/zai/@claude-code:high`), parseRoute(`${TP}//glm-5.3@claude-code:high`),
      policy({ provider: 'claude' }).invalid, policy({ model: 'a/b/c' }).invalid, checkPolicy(block({ order: [`${TP}/anthropic/claude-fable-5-1@claude-code:high`] })).invalid], [null, null, null, null, null, 'candidates', 'candidates', 'economics']);
}

// ---- a Token Pass route's credit, from the quota snapshot -------------------------------------------------
{
  const TP = 'vercel-token-pass', EP = `${TP}/zai/glm-5.3`, route = `${EP}@claude-code:high`;
  const keys = join(T, 'keys');
  mkdirSync(keys);
  const key = (name) => { const f = join(keys, name); writeFileSync(f, 'vck-test\n', { mode: 0o600 }); return f; };
  const subs = [{ n: 1, tool: TP, name: 'tp', dir: key('tp.key'), rule: 'unused' }];
  const arm = (name, m) => ({ arm: name, model: m, ran: ['t1'], accepted: 1, rejected: 0, failed: 0, gbp_per_task: 1 });
  const rows = [{ at: AT, report: '/r.md', baseline: 'opus', arms: [arm('opus', 'opus'), arm('glm', EP)] }];
  const read = (left, over = {}) => ({ v: 1, day: '2026-12-23', at: AT, kind: TP, name: 'tp', read_at: AT, windows: { monthly: left == null ? { used: null, resets_at: null, why: 'x' } : { used: (200 - left) / 2, resets_at: LATER } }, credit: { remaining_usd: left, granted_usd: 200, resets_at: LATER, why: null }, ...over });
  const refused = read(null, { read_at: null, credit: { remaining_usd: null, granted_usd: null, resets_at: null, why: 'Vercel answered 401: the key is not valid' } });
  // Through prepareRanking and readStanding, the network refused: a reading that asked for it would throw.
  const fetchWas = globalThis.fetch;
  const asked = [];
  globalThis.fetch = (url) => { asked.push(String(url)); throw new Error('no network here'); };
  const at = (snapshots, over = {}) => {
    const ready = prepareRanking(load(block({ ...ECONOMICS, order: [route, OPUS], data_handling: { ...ECONOMICS.data_handling, [TP]: 'no-training' } })),
      { ...BASE, routes: [...BASE.routes, { ...BASE.routes[0], provider: TP, path: EP }], results: [...HISTORY, ...ten(route, 'M', 9)], chance: CHANCE },
      { now: NOW, rows, subs, snapshots, providers: join(T, 'no-providers.json'), readings: { claude: () => claude(0.2875), codex: () => codex(0.2875) }, ...over });
    const r = rankRoutes(ready, { projection: medium, sensitivity: 'ordinary' });
    return { excluded: why(r, route), ranked: row(r, route), standing: ready.snapshot.routes[route], from: ready.snapshot.provenance[route] };
  };
  const good = at([read(120)]);
  // 40% of the month's credit gone with a day of it left will expire unused, so the hour at £60 over a 90% chance is all it costs.
  t('a Token Pass route with credit over the reserve is ranked and scored, its credit priced as a monthly window', [good.excluded, good.ranked?.score, good.ranked?.missing, good.standing.allowance, good.from.allowance_price.window], [null, 66.666667, [], 'ok', 'monthly']);
  const old = iso(NOW - 5 * H), stale = at([read(120, { at: old, read_at: old })]);
  t('... unscored where its reading is too old to price, saying so', [stale.excluded, stale.ranked?.score, stale.ranked?.missing, stale.from.allowance_price.why], [null, null, ['allowance'], 'reading_too_old']);
  t('... its reading dated when Vercel was asked', [good.from.reading, good.from.reading_as_of], ['read', AT]);
  const spent = at([read(120, { at: iso(NOW - DAY) }), read(4.5)]);
  t('one whose newest reading is under the reserve is left out as used up, with its reset', [spent.excluded, spent.ranked ?? null, spent.standing.resets_at, /\$4\.50 of credit left, under the \$5\.00 reserve/.test(spent.standing.why)], [['allowance_exhausted'], null, LATER, true]);
  const left = { 'no reading': [[], /no credit reading is recorded/], 'another subscription\'s reading alone': [[read(120, { name: 'other' })], /no credit reading is recorded/], 'a refused key': [[read(120, { at: iso(NOW - DAY) }), refused], /credit cannot be read: Vercel answered 401/],
    'a balance Vercel could not give': [[read(null)], /credit is unknown/], 'a reading over two days old': [[read(120, { at: iso(NOW - 3 * DAY), read_at: iso(NOW - 3 * DAY) })], /too old to go by/],
    'credit that has reset since': [[read(120, { credit: { remaining_usd: 120, granted_usd: 200, resets_at: iso(NOW - 1), why: null } })], /has reset since/], 'a reading taken after the snapshot': [[read(120, { at: LATER, read_at: LATER })], /no credit reading is recorded/] };
  for (const [name, [snapshots, says]] of Object.entries(left)) {
    const r = at(snapshots);
    t(`one with ${name} is left out, saying so`, [r.excluded, r.standing.allowance, says.test(r.standing.why) || r.standing.why, r.from.reading], [['endpoint_unusable'], 'unusable', true, 'absent']);
  }
  const using = (list, snapshots = [read(120)]) => at(snapshots, { subs: list });
  t('one with its key file gone, its subscription off or none set up is left out', [using([{ ...subs[0], dir: join(keys, 'gone.key') }]), using([{ ...subs[0], rule: 'off' }]), using([])].map((r) => [r.excluded, r.standing.why.includes('gone.key') || /no Vercel Token Pass subscription here is set to be used/.test(r.standing.why)]), Array(3).fill([['endpoint_unusable'], true]));
  t('of two subscriptions the one with credit stands for the route', using([...subs, { n: 2, tool: TP, name: 'spare', dir: key('spare.key'), rule: 'unused' }], [read(1), read(90, { name: 'spare' })]).standing.allowance, 'ok');
  t('one that has not passed the bench is still left out', at([read(120)], { rows: [] }).excluded, ['bench_unpassed']);
  t('and no reading asked the network', asked, []);
  globalThis.fetch = fetchWas;
}

// ---- every route that passes the hard checks is scored -------------------------------------------------
{
  const r = rank();
  t('AC1 every route that passes is scored, the cheapest expected build first', [says(r), r.ranked.map((x) => x.route)], [[SOL, 'score', 'lowest_expected_cost', []], [SOL, OPUS, SONNET]]);
  t('AC1 two that cost the same are in the fixed order', row(r, SOL).score, row(r, OPUS).score);
  // $10 at 0.78 is £7.80, half of it charged for the allowance, and an hour at £60, over a 90% chance.
  t('AC1 the score is one attempt\'s cost and time over the chance, so retries count once', row(r, OPUS), { route: OPUS, missing: [], chance: { value: 0.9, status: 'measured', tickets: 10, accepted: 9, minimum: 10, from: iso(NOW - 10 * DAY), to: iso(NOW - DAY) },
    score: 71, attempt: { cash_gbp: 0, allowance_gbp: 3.9, time_gbp: 60, hours: 1 }, expected: { attempts: 1.111111, gbp: 4.333333, hours: 1.111111 } });
  const dearer = rank({ sol: 0.1 });
  t('AC1 of two routes alike but for their plan, the one with allowance to spare comes first', [dearer.ranked.map((x) => x.route).slice(0, 2), row(dearer, SOL).attempt.allowance_gbp], [[SOL, OPUS], 0]);
  t('AC1 ... and the other way round', rank({ use: 0.1 }).ranked.map((x) => x.route).slice(0, 2), [OPUS, SOL]);
  t('AC1 time that is worth nothing leaves the cost to decide', rank({ economics: { ...ECONOMICS, value_of_time_gbp_per_hour: 0 } }).route, SONNET);

  const need = (over) => ({ over: { requirements: { ...block().requirements, ...over } } });
  t('AC1 hard checks: tools, context and harness', [why(rank(need({ tools: ['browser'] })), OPUS), why(rank(need({ context_tokens: 500000 })), OPUS), why(rank(need({ harnesses: ['claude-code'] })), SOL)], [['tools_insufficient'], ['context_insufficient'], ['harness_unsupported']]);
  t('AC1 hard checks: rights, by a provider whose handling nobody gave and a ticket that is sensitive', [why(rank({ economics: { ...ECONOMICS, data_handling: { claude: 'no-training' } } }), SOL), why(rank({}, { sensitivity: 'sensitive' }), OPUS)], [['handling_unknown'], ['sensitive_disallowed']]);
  t('AC1 hard checks: a plan at its limit, as its login or the Models data reads it', [why(rank({ use: 1 }), OPUS), why(rank({ data: modelsData({ change: (s) => { s.windows[1].used = 100; } }) }), SOL)], [['allowance_exhausted'], ['allowance_exhausted']]);
  const lapsed = rank({ data: modelsData({ change: (s) => { s.entitlements[2].expires_at = AT; } }) });
  t('AC1 hard checks: an entitlement that has expired', why(lapsed, SOL), ['evidence_expired', 'entitlement_expired']);
  t('AC1 ... and a route left out is no part of what the rest are ranked by', [lapsed.basis, lapsed.ranked.map((x) => x.route)], ['score', [OPUS, SONNET]]);
  const paid = { ...BASE, routes: BASE.routes.slice(0, 1).map((r) => ({ ...r, provider: 'gateway' })) };
  t('AC1 hard checks: a provider that is no plan is unapproved spend', why(rank({ data: paid }), 'gateway/claude-opus-5-5@claude-code:high').includes('spend_unapproved'), true);
  t('AC1 none left is a hold', says(rank({ use: 1, sol: 1, over: { requirements: { ...block().requirements, harnesses: ['claude-code'] } } })), [null, 'hold', 'none_eligible', []]);
}

// ---- the figures and their dates -----------------------------------------------------------------------
{
  const f = ready().figures;
  t('AC2 the score, price, time and allowance are recorded with their dates', f.routes[OPUS], { route_id: id(21),
    measured: { result: f.routes[OPUS].measured.result, source: 'Example Bench', as_of: MEASURED, basis: 'independent', version: '4.1', harness: 'bench-agent' },
    coding_index: 60, price: { micro: 10_000_000, currency: 'USD', gbp: 7.8, fx_as_of: '2026-12-23' }, time_s: 3600,
    allowance: { share: 0.5, window: 'seven_day', why: null, as_of: iso(NOW), windows: [{ window: 'weekly', used: 20, limit: 100, unit: 'percent', resets_at: LATER, observed_at: AT, stale: false }] } });
  t('AC2 ... with the revision, the time of the reading and the settings they were used under', [f.models.state, f.models.rev, f.snapshot.at, f.settings], ['current', BASE.rev, iso(NOW), { value_of_time_gbp_per_hour: 60, allowance_rate: 1 }]);
  // The other picks' snapshot holds Opus alone, and the login has moved on since.
  const loaded = load(block()), asked = [], reading = (used) => ({ now: NOW, rows: [], readings: { claude: () => { asked.push(used); return claude(used); }, codex: () => codex(0.2875) } });
  const later = prepareRanking(loaded, { ...BASE, results: HISTORY, chance: CHANCE }, { ...reading(0.1), snapshot: takeSnapshot(loaded, reading(0.2875)) });
  t('AC2 every route on a login has the one reading the other picks were made from', [asked, [OPUS, SONNET].map((r) => later.figures.routes[r].allowance.share)], [[0.2875], [0.5, 0.5]]);
  const swapped = modelsData({ figures: { ...FIGURES, 'claude-opus-5-5 high': [1, 10, 3600], 'claude-sonnet-5-5 medium': [99, 2, 1800] } });
  const picked = (r) => r.ranked.map((x) => [x.route, x.score, x.chance.value]);
  t('AC2 a coding score is never the chance of passing: another score changes neither the chance nor the ranking', picked(rank({ data: swapped })), picked(rank()));
}

// ---- difficulty ------------------------------------------------------------------------------------------
{
  const easy = rank({}, { projection: small }), hard = rank({}, { projection: medium });
  t('AC3 the same routes, an easy ticket and a harder one: another route comes first', [easy.route, hard.route], [SONNET, SOL]);
  t('AC3 the record says why: the difficulty, the chance at it, and which route each difficulty puts first',
    [easy, hard].map((r) => [r.difficulty.level, r.difficulty.from, row(r, SONNET).chance.value, r.first_at]), [['low', 'rules', 0.9, { low: SONNET, medium: SOL, high: SOL }], ['medium', 'rules', 0.3, { low: SONNET, medium: SOL, high: SOL }]]);
  const both = [...HISTORY, ...ten(OPUS, 'XS', 1)];
  t('AC3 XS and S tickets are one difficulty, counted together', row(rank({ results: both }, { projection: small }), OPUS).chance.tickets, 20);
}

// ---- a figure that is missing ------------------------------------------------------------------------------
{
  const without = (i) => modelsData({ figures: { ...FIGURES, 'claude-sonnet-5-5 medium': FIGURES['claude-sonnet-5-5 medium'].map((v, k) => (k === i ? null : v)) } });
  for (const [i, name] of ['coding_index', 'price', 'time'].entries()) {
    const r = rank({ data: without(i) });
    t(`AC4 no ${name} for one route: the fixed order, saying so`, [says(r), row(r, SONNET).missing], [[SOL, 'fixed_order', 'figures_missing', [name]], [name]]);
  }
  const unread = rank({ sol: null });
  t('AC4 an allowance nobody has read is not free', [unread.basis, unread.missing, row(unread, SOL).score, row(unread, SOL).attempt.allowance_gbp], ['fixed_order', ['allowance'], null, null]);
  const { 'claude-sonnet-5-5 medium': sonnet, ...others } = FIGURES;
  t('AC4 a figure at another effort does not stand in', rank({ data: modelsData({ figures: { ...others, 'claude-sonnet-5-5 high': sonnet } }) }).missing, ['coding_index', 'price', 'time']);
  // A route and a result with no effort, each saying why: the result's figures are the route's only where neither takes one.
  const untold = (ofRoute, ofResult) => ready({ data: modelsData({ change: (s) => { Object.assign(s.routes[0], { effort: null, missing: { effort: ofRoute } }); },
    more: (release) => (release === 'claude-opus-5-5' ? { effort: null, missing: { effort: ofResult } } : {}) }) }).figures.routes['claude/claude-opus-5-5@claude-code:default'].coding_index;
  t('AC4 nor does one whose effort nobody told, for a route whose effort nobody told', [untold('not_published', 'not_published'), untold('not_applicable', 'not_published'), untold('not_applicable', 'not_applicable')], [null, null, 60]);
  const few = rank({ results: HISTORY.slice(1) }, { projection: small });
  t('AC4 too few finished tickets: the chance is unknown, with the count so far', [says(few), row(few, OPUS).chance.tickets, row(few, OPUS).score], [[SOL, 'fixed_order', 'figures_missing', ['chance']], 9, null]);
  t('AC4 finished tickets that could not be read', rank({ results: null }).missing, ['finished_tickets', 'chance']);
  t('AC4 a price in a currency with no rate', rank({ data: { ...BASE, benchmarks: JSON.parse(JSON.stringify(BASE.benchmarks).replaceAll('"USD"', '"JPY"')) } }).missing, ['price']);
  t('AC4 figures of two versions of a benchmark are not compared', rank({ data: modelsData({ more: (release) => (release.startsWith('gpt') ? { version: '3.0' } : {}) }) }).missing, ['comparable_figures']);
  for (const k of ['value_of_time_gbp_per_hour', 'allowance_rate']) {
    const { [k]: _, ...rest } = ECONOMICS;
    t(`AC4 with no ${k} approved, the fixed order, naming it`, says(rank({ economics: rest })), [SOL, 'fixed_order', 'figures_missing', [k]]);
  }
  t('AC4 a kind and a size nobody recorded', rank({}, { projection: null }).missing, ['kind', 'difficulty', 'chance']);
  t('AC4 with no fixed order approved it holds', says(rank({ economics: { ...ECONOMICS, order: undefined }, results: [] })), [null, 'hold', 'order_absent', ['chance']]);
  t('AC4 and where the order names none that passed', says(rank({ economics: { ...ECONOMICS, order: ['claude/other@claude-code:high'] }, results: [] })), [null, 'hold', 'none_in_order', ['chance']]);
  const never = rank({ results: [...ten(OPUS, 'M', 0), ...ten(SONNET, 'M', 3), ...ten(SOL, 'M', 0)] });
  t('AC4 a route that has never passed is known to, and comes last', [never.route, never.basis, never.ranked.map((x) => x.score != null)], [SONNET, 'score', [true, false, false]]);
}

// ---- Jev -----------------------------------------------------------------------------------------------------
{
  const jev = (value, confidence) => ({ status: 'assessed', complexity: { value, confidence }, ambiguity: { value: 0.3 }, verifiability: { value: 0.8 } });
  const { policy } = load(block());
  t('AC5 Jev\'s complexity is the difficulty where it is sure', [difficultyOf(policy, jev('high', 0.9), small), rank({}, { projection: small, assessment: jev('high', 0.9) }).route], [{ level: 'high', from: 'jev', size: 'S' }, SOL]);
  const off = [['off', { status: 'skipped', reason: 'shadow_off' }, 'shadow_off'], ['unavailable', { status: 'unavailable', reason: 'timeout' }, 'timeout'], ['unsure', jev('high', 0.4), 'below_threshold'], ['absent', null, 'classification_unavailable']];
  for (const [name, assessment, code] of off) {
    const r = rank({}, { projection: small, assessment });
    t(`AC5 with Jev ${name} the fixed rules still give a ranking`, [r.route, r.basis, r.difficulty], [SONNET, 'score', { level: 'low', from: 'rules', size: 'S', why_not_jev: code }]);
  }
}

// ---- the policy ----------------------------------------------------------------------------------------------
for (const [name, e] of [['an unknown field', { speed: 1 }], ['a negative value of time', { value_of_time_gbp_per_hour: -1 }], ['a rate that is text', { allowance_rate: '1' }], ['an order that names no route', { order: ['opus'] }],
  ['a route twice in the order', { order: [OPUS, OPUS] }], ['handling that is no name', { data_handling: { claude: 1 } }], ['null', null]]) t(`policy invalid: ${name}`, checkPolicy(block({}, { economics: e })).invalid, 'economics');
t('a policy without the block is checked to the fields it had, so its digest is as it was', Object.keys(load(block(null)).policy), ['requirements', 'candidates', 'rules', 'threshold', 'allowance']);

// ---- the routes the daily job writes ---------------------------------------------------------------------------
// Fake claude and codex on PATH answer a sign-in check and the model list alone, and the Claude login's reading is
// its own probe log's, so its route's login is found as it is on a real computer.
{
  const HOME = process.env.HOME, FAKES = join(T, 'fakes'), usage = join(T, 'usage-built'), GO_LIST = join(T, 'go.json');
  for (const d of [FAKES, usage, join(HOME, '.claude'), join(HOME, '.codex')]) mkdirSync(d, { recursive: true });
  const put = (file, body) => writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  Object.assign(process.env, { DESK_USAGE_DIR: usage, DESK_CONFIG: join(CONFIG, 'desk-config.md'), DESK_OPENCODE_MODELS_URL: pathToFileURL(GO_LIST).href, PATH: `${FAKES}:${process.env.PATH}` });
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_SUBSCRIPTION', 'DESK_SUBSCRIPTIONS']) delete process.env[k];
  put(process.env.DESK_CONFIG, '## 3b. Limits\n\n| Key | Value | Why |\n|---|---|---|\n');
  const listed = [['opus', 'claude-opus-5-5', 'high'], ['sonnet', 'claude-sonnet-5-5', 'medium']].map(([value, resolvedModel, effort]) => ({ value, resolvedModel, supportedEffortLevels: [effort] }));
  put(join(FAKES, 'claude'), `#!${process.execPath}
if (process.argv[2] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
process.stdin.once('data', (d) => { console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: JSON.parse(d).request_id, response: { models: ${JSON.stringify(listed)} } } })); process.exit(0); });
`);
  put(join(FAKES, 'codex'), '#!/bin/sh\nexit 0\n');
  for (const f of ['claude', 'codex']) chmodSync(join(FAKES, f), 0o755);
  put(join(HOME, '.codex', 'models_cache.json'), { fetched_at: AT, models: [{ slug: 'gpt-6.1-sol', priority: 1, context_window: 272000, supported_reasoning_levels: [{ effort: 'high' }] }] });
  const goRow = (id, more) => ({ id, type: 'chat', capabilities: { reasoning: { effort: ['high'] } }, ...more });
  put(GO_LIST, { data: [goRow('kimi-k3.1-pro', { limit: { context: 1048576 } }), goRow('bare-1')] });
  for (const k of ['go', 'pass']) writeFileSync(join(HOME, `${k}.key`), 'k\n', { mode: 0o600 });
  const subscriptions = (goRule) => put(join(CONFIG, 'subscriptions.md'), ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| claude | default | ~/.claude | default |', '| codex | default | ~/.codex | default |',
    `| opencode-go | go | ~/go.key | ${goRule} |`, '| vercel-token-pass | pass | ~/pass.key | unused |', ''].join('\n'));
  subscriptions('unused');
  const probe = join(usage, 'probe.log'), window = (utilization) => ({ utilization, resetsAt: (NOW + MID) / 1000 });
  put(probe, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { seven_day: window(0.2875) } } })}\n`);
  utimesSync(probe, NOW / 1000, NOW / 1000);

  const { buildRoutes } = await import('../desk/bin/models-routes.mjs');
  const { callLogin } = await import('../desk/bin/call-login.mjs');
  const EFFORTS = ['low', 'high', 'max'];
  importBenchmarks(OWNER, document({ ...FIGURES, ...Object.fromEntries(EFFORTS.flatMap((e) => [[`kimi-k3.1-pro ${e}`, [55, 3, 1800]], [`glm-5.3 ${e}`, [54, 2, 1800]]])), 'bare-1 high': [40, 1, 1800] }), { now: NOW - 1 });
  const built = await buildRoutes({ now: NOW });
  t('the daily job reads every list', [built.failed, built.lines.filter((l) => l.includes('could not be read'))], [false, []]);
  const GO_MODELS = ['opencode-go/kimi-k3.1-pro', 'opencode-go/bare-1'], PASS_MODELS = ['vercel-token-pass/zai/glm-5.3', 'vercel-token-pass/moonshotai/kimi-k3.1-pro'];
  const [GO, BARE] = GO_MODELS.map((m) => `${m}@claude-code:high`), PASSES = PASS_MODELS.flatMap((m) => EFFORTS.map((e) => `${m}@claude-code:${e}`));
  // Each endpoint model has passed the bench, its key file is in place, and the quota snapshot holds its plan's use.
  const plans = join(T, 'plans.json'), providers = join(T, 'providers.json');
  put(plans, { plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go', windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: GO_MODELS.map((model) => ({ model })) }] });
  put(providers, { providers: { 'opencode-go': { base_url: 'http://127.0.0.1:9/go', key_file: join(HOME, 'go.key') } } });
  const benched = [{ at: AT, report: '/r.md', plans, baseline: 'opus', arms: ['opus', ...GO_MODELS, ...PASS_MODELS].map((m) => ({ arm: m, model: m, ran: ['t1'], accepted: 1, rejected: 0, failed: 0, gbp_per_task: 1 })) }];
  const HALF = iso(NOW + 15 * DAY); // half the month gone
  const recorded = (read_at) => [{ v: 1, day: '2026-12-23', at: read_at, read_at, kind: 'opencode-go', name: 'go', windows: { five_hour: { used: 1, resets_at: iso(NOW + 2 * H) }, seven_day: { used: 1, resets_at: iso(NOW + MID) }, monthly: { used: 40, resets_at: HALF } } },
    { v: 1, day: '2026-12-23', at: read_at, read_at, kind: 'vercel-token-pass', name: 'pass', windows: { monthly: { used: 20, resets_at: HALF } }, credit: { remaining_usd: 160, granted_usd: 200, resets_at: HALF, why: null } }];
  const HANDLING = { claude: 'no-training', codex: 'no-training', 'opencode-go': 'no-training', 'vercel-token-pass': 'no-training' };
  const data = readEconomics(join(T, 'state'), { now: NOW });
  const ranked = ({ rows = benched, from = data, read = AT } = {}) => rankRoutes(prepareRanking(load(block({ ...ECONOMICS, data_handling: HANDLING })), { ...from, results: [...HISTORY, ...[GO, ...PASSES].flatMap((x) => ten(x, 'M', 9))], chance: CHANCE },
    { now: NOW, rows, providers, ledger: join(T, 'no-ledger.jsonl'), settings: { cap: 50, reserve: 10 }, snapshots: recorded(read), readings: { codex: () => codex(0.2875) } }), { projection: medium, sensitivity: 'ordinary' });
  const r = ranked();
  t('DS-1993 AC1 a signed-in Claude login with a reading is not left out', [OPUS, SONNET].map((x) => why(r, x)), [null, null]);
  t('DS-1993 AC3 every built route that passes is ranked, each effort Token Pass\'s models take among them', r.ranked.map((x) => x.route).sort(), [OPUS, SONNET, SOL, GO, ...PASSES].sort());
  t('DS-1993 AC3 and each has a score, so the pick is by it', [r.ranked.filter((x) => x.score == null || x.missing.length), r.basis, r.missing], [[], 'score', []]);
  // $3 at 0.78, charged in full: the month is on course to end at 80%, past its line. Token Pass's is on course for 40%.
  t('DS-1993 AC3 an endpoint plan is charged for by its recorded use', [GO, PASSES[1]].map((x) => row(r, x).attempt.allowance_gbp), [2.34, 0]);
  const stale = ranked({ read: iso(NOW - 5 * H) });
  t('DS-1993 AC3 with its use read too long ago it is ranked with that figure named, never guessed', [stale.basis, stale.missing, [GO, ...PASSES].map((x) => row(stale, x).score)], ['fixed_order', ['allowance'], Array(7).fill(null)]);
  t('DS-1993 AC4 one whose context nothing gives is left out, saying so', r.excluded, [{ route: BARE, reasons: ['context_unknown'] }]);
  const own = ranked({ rows: [] });
  t('DS-1993 AC3 with the endpoint ones left out, not having passed the bench, the pick is among the rest', [says(own), own.ranked.map((x) => x.route)], [[SOL, 'score', 'lowest_expected_cost', []], [SOL, OPUS, SONNET]]);
  const opus = data.routes.find((x) => x.path === 'claude-opus-5-5');
  t('DS-1993 AC4 one whose tools nothing gives is left out, saying so', why(ranked({ from: { ...data, routes: [{ ...opus, tools: [] }] } }), OPUS), ['tools_unknown']);
  t('DS-1993 of two records of one route, the one whose facts are known stands', [[{ ...opus, tools: [] }, opus], [opus, { ...opus, context: null }]].map((routes) => { const [c] = modelsCandidates({ routes }); return [c.tools.length > 0, c.context_tokens]; }), [[true, 1_000_000], [true, 1_000_000]]);

  subscriptions('default');
  t('DS-1993 AC1 in a repo that codes on OpenCode Go they are read on the Claude default, and a real call is still refused', [claudeRouteLogin({ now: NOW }).login?.name, callLogin({ now: NOW, fixed: true }).refuse !== null, why(ranked(), OPUS)], ['default', true, null]);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
