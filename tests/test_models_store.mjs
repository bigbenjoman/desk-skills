// suite: models store (versioned snapshots of releases, routes, entitlements and evidence, refused whole on a problem, and the legacy-name sidecar)
// layer: L2
// covers: desk/bin/models-store.mjs desk/bin/usage-files.mjs desk/bin/launched-model.mjs desk/bin/logins.mjs desk/bin/dir-lock.mjs
// Every snapshot, ledger line and login here is made up, under a throwaway HOME; the claude, codex and
// opencode on PATH are fakes that log a call, and the last check is that none was made.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('models-store-');
const HOME = join(T, 'home');
const FAKES = join(T, 'fakes'), CALLS = join(T, 'calls');
mkdirSync(HOME, { recursive: true });
mkdirSync(FAKES);
for (const cli of ['claude', 'codex', 'opencode']) {
  writeFileSync(join(FAKES, cli), `#!/bin/sh\necho "${cli} $*" >> "${CALLS}"\n`);
  chmodSync(join(FAKES, cli), 0o755);
}
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: join(HOME, '.config', 'desk'), DESK_USAGE_DIR: join(T, 'usage'), DESK_COST_DIR: join(T, 'costs'), PATH: `${FAKES}:${process.env.PATH}` });
const { publish, readModels, snapshotProblems, migrateLegacy, reverseLegacy, readCrosswalk, identityIn } = await import('../desk/bin/models-store.mjs');
const { parseSubscriptions, subscriptionPools } = await import('../desk/bin/logins.mjs');
const { modelsDir } = await import('../desk/bin/usage-files.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const throws = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

const OWNER = 'acme';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const AT = '2026-12-23T11:00:00Z', LATER = '2026-12-24T00:00:00Z';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rec = (n, fields) => ({ id: id(n), version: 1, owner: OWNER, captured_at: AT, ...fields });
const route = (n, model, provider, path, effort, more = {}) => rec(n, { model_id: id(model), provider, path, harness: 'claude', harness_version: '2.1.355', effort, tools: ['Bash', 'Read'], context: 200000, region: null, missing: { region: 'not_published' }, ...more });
const entitlement = (n, routeId, pool, kind, name, more = {}) => rec(n, { route_id: id(routeId), pool_id: id(pool), subscription: { kind, name }, source: 'subscriptions file', status: 'active', observed_at: AT, expires_at: LATER, ...more });
const window = (n, pool, name, used, more = {}) => rec(n, { pool_id: id(pool), window: name, model_ids: null, used, limit: 100, unit: 'percent', resets_at: LATER, observed_at: AT, expires_at: LATER, missing: { model_ids: 'not_applicable' }, ...more });
// One release, `glint-3`, on OpenCode Go at two efforts and on OpenAI at one; both Go routes draw on one pool,
// through two Go subscriptions of one account.
const base = () => ({
  v: 1, owner: OWNER,
  models: [
    rec(1, { publisher: 'glint', release: 'glint-3', weight_licence: 'MIT', lifecycle: 'active' }),
    rec(2, { publisher: 'glint', release: 'glint-3-turbo', weight_licence: null, lifecycle: 'preview', missing: { weight_licence: 'not_published' } }),
  ],
  aliases: [
    rec(11, { name: 'glint-latest', model_id: id(1), from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }),
    rec(12, { name: 'glint-latest', model_id: id(2), from: '2026-12-01T00:00:00Z', to: null, missing: { to: 'not_published' } }),
    rec(13, { name: 'glint', model_id: id(1), from: '2026-11-01T00:00:00Z', to: null, missing: { to: 'not_published' } }),
    rec(14, { name: 'glint', model_id: id(2), from: '2026-11-01T00:00:00Z', to: null, missing: { to: 'not_published' } }),
  ],
  routes: [
    route(21, 1, 'opencode-go', 'opencode-go/glint/glint-3', 'high'),
    route(22, 1, 'opencode-go', 'opencode-go/glint/glint-3', 'medium'),
    route(23, 1, 'openai', 'glint/glint-3', 'high', { harness: 'codex' }),
  ],
  pools: [rec(31, { provider: 'opencode-go' }), rec(32, { provider: 'openai' })],
  entitlements: [
    entitlement(41, 21, 31, 'opencode-go', 'one'), entitlement(42, 22, 31, 'opencode-go', 'one'), entitlement(43, 22, 31, 'opencode-go', 'two'),
    entitlement(44, 23, 32, 'codex', 'default'),
  ],
  windows: [window(51, 31, 'weekly', 40), window(52, 32, 'weekly', 5)],
  observations: [rec(61, { model_id: id(1), route_id: null, source: { url: 'https://example.test/bench', sha256: 'a'.repeat(64), licence: 'CC-BY-4.0' }, as_of: AT, harness: null, effort: 'high', metric: 'pass_rate', metric_version: '1',
    value: 0.5, unit: 'share', currency: null, token_class: null, tier: null, missing: { route_id: 'not_applicable', harness: 'not_published', currency: 'not_applicable', token_class: 'not_applicable', tier: 'not_applicable' } })],
});
const subsText = (goTwo = 'a@x.io') => ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| claude | default | ~/.claude | default |', '| codex | default | ~/.codex | default |',
  '| opencode-go | one | ~/k/one.key | unused |', '| opencode-go | two | ~/k/two.key | unused |', '',
  '| Name | Account | Plan | Model |', '|---|---|---|---|', '| one | a@x.io | Go Plus | - |', `| two | ${goTwo} | Go Plus | - |`, ''].join('\n');
const SUBS = parseSubscriptions(subsText());
const opts = { subs: SUBS, now: NOW };
const change = (fn) => { const s = structuredClone(base()); fn(s); return s; };
const codes = (s, more = {}) => [...new Set(snapshotProblems(s, OWNER, { subs: SUBS, ...more }).map((p) => p.code))];
const dir = modelsDir(OWNER);
const tree = () => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(join(e.parentPath, e.name), 'utf8')]).sort() : []);

// ---- no snapshot yet
t('with no snapshot there are no routes to use', [readModels(OWNER, opts).state, readModels(OWNER, opts).routes], ['absent', []]);

// ---- AC1: two providers share a release
t('a sound snapshot has no problem', snapshotProblems(base(), OWNER, { subs: SUBS }), []);
t('it is published as revision 1', publish(OWNER, base(), opts), { rev: 1, problems: [] });
const m = readModels(OWNER, opts);
t('AC1 each provider\'s exact path and each effort is a route of its own, on one release', m.routes.map((r) => [r.provider, r.path, r.effort, r.model.release]), [
  ['opencode-go', 'opencode-go/glint/glint-3', 'high', 'glint-3'], ['opencode-go', 'opencode-go/glint/glint-3', 'medium', 'glint-3'], ['openai', 'glint/glint-3', 'high', 'glint-3']]);
t('AC1 the pool both Go routes and both Go subscriptions draw on is counted once, with one reading', [m.counts.pools, m.pools[0].routes, m.pools[0].subscriptions, m.pools[0].windows.map((w) => w.used)], [2, [id(21), id(22)], ['opencode-go one', 'opencode-go two'], [40]]);
t('a value that is missing says why', [m.routes[0].region, m.routes[0].missing], [null, { region: 'not_published' }]);
t('a plan is read from the subscriptions file, not the snapshot', [m.routes[0].entitlements[0].plan, JSON.stringify(tree()).includes('Go Plus')], ['Go Plus', false]);
t('every file is its owner\'s alone', [...new Set([dir, join(dir, 'revisions'), join(dir, 'current.json'), ...readdirSync(join(dir, 'revisions')).map((f) => join(dir, 'revisions', f))].map((p) => (statSync(p).mode & 0o777).toString(8)))], ['700', '600']);

// ---- what holds a route
const held = (fn, now = NOW, subs = SUBS) => { const s = change(fn); const d = join(T, `held-${Math.random()}`); publish(OWNER, s, { ...opts, usage: d }); return readModels(OWNER, { usage: d, subs, now }).routes[2].held; };
t('a route with a live entitlement and a fresh reading is not held', held(() => {}), []);
t('one past its expiry is', held(() => {}, Date.parse(LATER)), ['entitlement_expired', 'pool_unread']);
t('an expiry nobody knows is', held((s) => { Object.assign(s.entitlements[3], { expires_at: null, missing: { expires_at: 'not_observed' } }); }), ['expiry_unknown']);
t('one with no entitlement is', held((s) => { s.entitlements.pop(); }), ['no_entitlement']);
t('one whose pool has no reading is', held((s) => { Object.assign(s.windows[1], { used: null, missing: { used: 'unreadable', model_ids: 'not_applicable' } }); }), ['pool_unread']);
const unreadFor = (model) => held((s) => { s.windows.push(window(53, 32, 'weekly_one_model', null, { model_ids: [id(model)], missing: { used: 'unreadable' } })); });
t('an unread limit on one model holds that model\'s routes and no other\'s', [unreadFor(1), unreadFor(2)], [['pool_unread'], []]);
t('one whose subscription has since left the file is', held(() => {}, NOW, parseSubscriptions(subsText().replace('| codex | default |', '| codex | other |'))), ['subscription_unlisted']);
t('one whose subscription is off is', held(() => {}, NOW, parseSubscriptions(subsText().replace('~/.codex | default |', '~/.codex | off |'))), ['subscription_off']);
const goHeld = (subs) => readModels(OWNER, { ...opts, subs }).routes[1].entitlements.map((e) => e.held);
t('a login moved to another account is held, and the one still on the pool\'s account is not', goHeld(parseSubscriptions(subsText('b@x.io'))), [[], ['pool_changed']]);
t('so are both once both have moved together', goHeld(parseSubscriptions(subsText('b@x.io').replace('| a@x.io |', '| b@x.io |'))), [['pool_changed'], ['pool_changed']]);

// ---- AC2: a refused revision changes nothing
const before = tree();
const refusals = {
  duplicate_id: (s) => { s.pools[1].id = s.models[1].id; s.entitlements.pop(); s.windows.pop(); },
  orphan_reference: (s) => { s.routes[0].model_id = id(999); },
  mixed_owner: (s) => { s.windows[0].owner = 'employer'; },
};
for (const [code, fn] of Object.entries(refusals)) {
  const got = publish(OWNER, change(fn), opts);
  t(`AC2 ${code} refuses the revision`, [got.rev, [...new Set(got.problems.map((p) => p.code))]], [null, [code]]);
}
t('AC2 a snapshot that is another owner\'s is refused', publish(OWNER, change((s) => { s.owner = 'employer'; }), opts).problems[0].code, 'mixed_owner');
t('AC2 every refusal left the revision in force and its files byte for byte', [tree(), readModels(OWNER, opts).rev], [before, 1]);

const also = {
  duplicate_record: (s) => { s.routes[1].effort = 'high'; },
  unknown_schema: (s) => { delete s.windows; },
  unknown_field: (s) => { s.routes[0].api_key_file = 'x'; },
  missing_reason: (s) => { delete s.routes[0].missing; },
  invalid_field: (s) => { s.windows[0].used = -1; },
  provider_mismatch: (s) => { s.entitlements[3].subscription = { kind: 'claude', name: 'default' }; },
  prohibited_model: (s) => { s.models[0].release = 'claude-fable-5'; },
};
for (const [code, fn] of Object.entries(also)) t(`${code} is a problem`, codes(change(fn)), [code]);
t('a Fable path is refused whatever its release is called', codes(change((s) => { s.routes[2].path = 'anthropic/Fable-latest'; })), ['prohibited_model']);
t('a reason for a value that is there is refused', codes(change((s) => { s.models[0].missing = { weight_licence: 'not_published' }; })), ['missing_reason']);
t('a duplicate id is refused across tables that agree on nothing else', snapshotProblems(change(refusals.duplicate_id), OWNER).map((p) => p.table), ['pools']);
t('one account\'s logins on two pools would count its allowance twice', codes(change((s) => { s.pools.push(rec(33, { provider: 'opencode-go' })); s.entitlements[2].pool_id = id(33); })), ['split_pool']);
t('two accounts on one pool are refused', codes(base(), { subs: parseSubscriptions(subsText('b@x.io')) }), ['mixed_pool']);
t('a limit on a model the snapshot does not hold is an orphan', codes(change((s) => { Object.assign(s.windows[0], { model_ids: [id(999)], missing: {} }); })), ['orphan_reference']);
const price = (value, unit) => codes(change((s) => { const o = s.observations[0]; Object.assign(o, { currency: 'USD', value, unit }); delete o.missing.currency; }));
t('a price is a whole number of millionths', [price(300000, 'micro_per_mtok'), price(0.3, 'micro_per_mtok'), price(3, 'dollars')], [[], ['invalid_field'], ['invalid_field']]);
const below = (metric) => codes(change((s) => { Object.assign(s.observations[0], { metric, value: -1 }); }));
t('only a named general result may be below zero', ['general_evaluation.Quiz Hard', 'general_capability.Honesty', 'general_index', 'coding_index'].map(below), [[], [], ['invalid_field'], ['invalid_field']]);
t('a subscription the file does not list is an orphan', codes(change((s) => { s.entitlements[3].subscription.name = 'gone'; })), ['orphan_reference']);
// A Vercel Token Pass subscription is a kind like any other, its account its own row's and never the default
// Claude login's (~/.claude.json).
writeFileSync(join(HOME, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'claude@x.io' } }));
const TP = 'vercel-token-pass';
const tpSubs = (account) => parseSubscriptions(subsText().replace('| opencode-go | two | ~/k/two.key | unused |', (row) => `${row}\n| ${TP} | team | ~/k/team.key | unused |`)
  .concat(account ? `\n## Vercel Token Pass\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| team | ${account} | - | - |\n` : ''));
const withTp = change((s) => { s.routes.push(route(24, 1, TP, `${TP}/glint/glint-3`, 'high')); s.pools.push(rec(33, { provider: TP })); s.entitlements.push(entitlement(45, 24, 33, TP, 'team')); });
t('a Token Pass entitlement is sound', codes(withTp, { subs: tpSubs('team@x.io') }), []);
t('a Token Pass pool is its own row\'s account, and unread with none', [tpSubs('team@x.io'), tpSubs(null)].map((subs) => subscriptionPools(subs).find((p) => p.kind === TP)), [{ kind: TP, names: ['team'], account: 'team@x.io' }, { kind: TP, names: ['team'], account: null }]);

// ---- ids stay the thing they were
t('an id moved to another route is refused', publish(OWNER, change((s) => { s.routes[2].path = 'glint/glint-3-new'; s.routes[2].version = 2; }), opts).problems.map((p) => p.code), ['identity_changed']);
t('a changed record keeps its id only with a raised version', publish(OWNER, change((s) => { s.windows[0].used = 60; }), opts).problems.map((p) => p.code), ['version_not_raised']);
t('and with one is the next revision', publish(OWNER, change((s) => { Object.assign(s.windows[0], { used: 60, version: 2 }); }), opts).rev, 2);
t('the revision before it is still there, unchanged', tree().filter(([f]) => f.startsWith('1-')), before.filter(([f]) => f.startsWith('1-')));
const steps = (...fns) => { const usage = join(T, `steps-${Math.random()}`); let got; publish(OWNER, base(), { ...opts, usage }); for (const fn of fns) got = publish(OWNER, change(fn), { ...opts, usage }); return [got.rev, [...new Set(got.problems.map((p) => p.code))]]; };
const noThird = (s) => { s.routes.pop(); s.entitlements.pop(); };
const third = (more) => (s) => { noThird(s); s.routes.push(route(23, 1, 'openai', 'glint/glint-3', 'high', { harness: 'codex', ...more })); };
t('the same record under a new id is refused', steps((s) => { s.routes[2].id = id(24); s.entitlements[3].route_id = id(24); }), [null, ['identity_changed']]);
t('an id a revision dropped is not another route\'s later', steps(noThird, third({ path: 'glint/other', version: 2 })), [null, ['identity_changed']]);
t('nor is its record given a new id', steps(noThird, (s) => { third({})(s); s.routes[2].id = id(24); }), [null, ['identity_changed']]);
t('but it can come back as itself', steps(noThird, third({})), [3, []]);
t('a key field that was not known is filled in under the same id, with a raised version', [steps((s) => { Object.assign(s.routes[2], { region: 'eu', version: 2, missing: {} }); }), steps((s) => { Object.assign(s.routes[2], { region: 'eu', missing: {} }); })], [[2, []], [null, ['version_not_raised']]]);
t('a pool is not another account\'s later', publish(OWNER, change((s) => { Object.assign(s.windows[0], { used: 60, version: 2 }); }), { ...opts, subs: parseSubscriptions(subsText('b@x.io').replace('| a@x.io |', '| b@x.io |')) }).problems.map((p) => p.code), ['identity_changed']);
// One Go login, whose account is `first` when revision 1 is published and `then` when it is read and revision 2 is.
const accountStep = (first, then) => {
  const usage = join(T, `account-${Math.random()}`), one = (s) => { s.entitlements.splice(2, 1); };
  const as = (account) => parseSubscriptions(subsText().replace('| one | a@x.io |', `| one | ${account} |`));
  publish(OWNER, change(one), { ...opts, usage, subs: as(first) });
  const read = readModels(OWNER, { ...opts, usage, subs: as(then) }).routes[0].held;
  return [read, publish(OWNER, change(one), { ...opts, usage, subs: as(then) }).rev, readModels(OWNER, { ...opts, usage, subs: as('b@x.io') }).routes[0].held];
};
t('an account first read after its pool was published is that pool\'s from then on', accountStep('-', 'a@x.io'), [[], 2, ['pool_changed']]);
t('one that can no longer be read holds its route, refuses no revision and is not forgotten', accountStep('a@x.io', '-'), [['account_unread'], 2, ['pool_changed']]);
// Two Go logins of one account on one pool in revision 1, then revision 2 with their accounts as given, `-` unread.
const sharedStep = (one, two, { first = base(), next = base() } = {}) => {
  const usage = join(T, `shared-${Math.random()}`);
  const as = (a, b) => parseSubscriptions(subsText(b).replace('| one | a@x.io |', `| one | ${a} |`));
  publish(OWNER, first, { ...opts, usage, subs: SUBS });
  const subs = as(one, two), got = publish(OWNER, next, { ...opts, usage, subs });
  return [got.rev, [...new Set(got.problems.map((p) => p.code))], readModels(OWNER, { ...opts, usage, subs }).routes[1].entitlements.map((e) => e.held)];
};
const oneOnly = change((s) => { s.entitlements.splice(2, 1); });
const twoFirst = change((s) => { s.entitlements.reverse(); });
t('a login on a shared pool that can no longer be read refuses no revision, and only it is held', sharedStep('a@x.io', '-'), [2, [], [[], ['account_unread']]]);
t('whichever of the two it is, in either order', [sharedStep('-', 'a@x.io'), sharedStep('a@x.io', '-', { next: twoFirst })].map(([rev, codes]) => [rev, codes]), [[2, []], [2, []]]);
t('nor do both at once', sharedStep('-', '-'), [2, [], [['account_unread'], ['account_unread']]]);
t('one that cannot be read is still refused a pool it was not on', sharedStep('a@x.io', '-', { first: oneOnly }).slice(0, 2), [null, ['mixed_pool']]);
t('and so is another account beside one that cannot be read', sharedStep('-', 'b@x.io').slice(0, 2), [null, ['mixed_pool', 'identity_changed']]);

// ---- AC3: the sidecar for the ledger's recorded names, and its reversal
const LEDGER = join(T, 'costs', 'usage.jsonl');
mkdirSync(dirname(LEDGER), { recursive: true });
const line = (n, model, more = {}) => ({ v: 1, id: `L${n}`, repo: 'acme__web', model, runner: 'opencode-go', effort: 'high', started_at: '2026-12-10T00:00:00Z', usd: 7391.25, tokens: { output: 86420753 }, ...more });
const figures = (s) => ['7391.25', '86420753'].filter((n) => s.includes(n));
const LINES = [
  line(1, 'opencode-go/glint/glint-3'), line(2, 'glint'), line(3, 'glint-latest', { started_at: '2026-11-10T00:00:00Z' }), line(4, 'glint-latest'),
  line(5, 'claude-fable-5', { runner: 'claude' }), line(6, null), line(7, 'glint-3', { effort: null }), line(8, 'secret-model', { repo: 'employer__app' }),
];
writeFileSync(LEDGER, `${LINES.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
const history = readFileSync(LEDGER, 'utf8');
const read = () => { const cw = readCrosswalk(OWNER); return LINES.slice(0, 7).map((l) => { const i = identityIn(cw, l); return [i.legacy.model, i.status, i.reason, i.held]; }); };
const unmigrated = read();
t('before a sidecar every line is unresolved and held', [...new Set(unmigrated.map(([, ...x]) => x.join()))], ['unresolved,no_crosswalk,true']);
t('a sidecar needs the owner\'s repos named', throws(() => migrateLegacy(OWNER, { repos: [], now: NOW })), 'name the repos whose lines are this owner\'s');
t('AC3 every line of the owner\'s repo is counted, another repo\'s and a torn one apart', migrateLegacy(OWNER, { repos: ['acme__web'], now: NOW }),
  { lines: 7, resolved: 2, model_only: 2, unresolved: 3, other_repos: 1, unparsed: 1 });
t('AC3 a name is resolved only where one model answers to it, at the line\'s own date', read(), [
  ['opencode-go/glint/glint-3', 'resolved', null, false], ['glint', 'unresolved', 'ambiguous_name', true], ['glint-latest', 'resolved', null, false], ['glint-latest', 'model_only', 'unknown_route', true],
  ['claude-fable-5', 'unresolved', 'unknown_name', true], [null, 'unresolved', 'not_recorded', true], ['glint-3', 'model_only', 'effort_not_recorded', true]]);
t('another repo\'s model names are not copied', JSON.stringify(tree()).includes('secret-model'), false);
t('no dollar or token figure of a ledger line is kept', [figures(history).length, figures(JSON.stringify(tree()))], [2, []]);
t('a second sidecar is refused while one is applied', throws(() => migrateLegacy(OWNER, { repos: ['acme__web'], now: NOW })), 'a sidecar is already applied: reverse it first');
t('a line whose recorded name is not the one the sidecar holds is held', [identityIn(readCrosswalk(OWNER), { ...LINES[0], model: 'glint-3' }).reason, identityIn(readCrosswalk(OWNER), line(99, 'glint-3')).held], ['not_in_crosswalk', true]);

const applied = readCrosswalk(OWNER);
const sidecars = () => tree().filter(([f]) => readdirSync(join(dir, 'crosswalk')).includes(f));
const kept = sidecars();
appendFileSync(LEDGER, `${JSON.stringify(line(10, 'glint-3'))}\n`);
t('AC3 the reversal finds the ledger as the sidecar was made from, though it has grown', reverseLegacy(OWNER, { now: NOW }), { unresolved: 5, history_intact: true });
t('AC3 the history is byte for byte what it was', readFileSync(LEDGER, 'utf8').startsWith(history), true);
t('AC3 every line reads by its recorded name alone, held, as before the sidecar', read(), unmigrated);
const reversed = readCrosswalk(OWNER);
t('AC3 the ambiguous names and their candidates are kept', [reversed.state, reversed.unresolved, sidecars()], ['reversed', applied.unresolved, kept]);
t('AC3 the ambiguous one still names both models', reversed.unresolved.find((e) => e.key === 'L2').candidates, [id(1), id(2)]);
t('a reversed sidecar cannot be reversed again', throws(() => reverseLegacy(OWNER)), 'no sidecar is applied (reversed)');
t('and a fresh one can be applied', migrateLegacy(OWNER, { repos: ['acme__web'], now: NOW }).lines, 8);
writeFileSync(LEDGER, history.replace('glint', 'other'));
t('a ledger that was rewritten is said, and the sidecar still comes out of force', [reverseLegacy(OWNER), readCrosswalk(OWNER).state], [{ unresolved: 5, history_intact: false }, 'reversed']);

// ---- a file that is not what its pointer names
const current = JSON.parse(readFileSync(join(dir, 'current.json'), 'utf8'));
writeFileSync(join(dir, current.file), readFileSync(join(dir, current.file), 'utf8').replace('"used":60', '"used":1'));
const bad = readModels(OWNER, opts);
t('an altered revision is unreadable, not an older one or a guess', [bad.state, bad.routes, bad.why.includes('is not the file its pointer was written for')], ['unreadable', [], true]);
t('and nothing is published over it', throws(() => publish(OWNER, base(), opts))?.startsWith('the revision in force cannot be read'), true);
t('an owner is no path', throws(() => readModels('../acme', opts)), 'an owner is lower-case letters, digits and dashes');

// ---- the command line, on another owner
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'models-store.mjs');
const cli = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: T }); return [r.status, r.stdout.trim().split('\n').at(-1)]; };
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'subscriptions.md'), subsText());
const own = (s) => JSON.parse(JSON.stringify(s).replaceAll('"acme"', '"solo"'));
writeFileSync(join(T, 'good.json'), JSON.stringify(own(base())));
writeFileSync(join(T, 'bad.json'), JSON.stringify(own(change(refusals.orphan_reference))));
writeFileSync(LEDGER, history);
t('publish refuses a bad snapshot with exit 1', cli('publish', join(T, 'bad.json'), '--owner', 'solo'), [1, 'refused: 1 problem, nothing written']);
t('check finds nothing in a good one, and writes nothing', [cli('check', join(T, 'good.json'), '--owner', 'solo'), existsSync(modelsDir('solo'))], [[0, 'no problem found'], false]);
t('publish puts it in force', cli('publish', join(T, 'good.json'), '--owner', 'solo'), [0, 'revision 1 is in force']);
t('migrate prints its counts', cli('migrate', '--owner', 'solo', '--repo', 'acme__web'), [0, '{"lines":7,"resolved":2,"model_only":2,"unresolved":3,"other_repos":1,"unparsed":1}']);
t('reverse says what stays unresolved', cli('reverse', '--owner', 'solo'), [0, '{"unresolved":5,"history_intact":true}']);
const shown = JSON.parse(execFileSync(process.execPath, [BIN, 'show', '--owner', 'solo'], { encoding: 'utf8', cwd: T }));
t('show gives the snapshot and the reversed sidecar', [shown.state, shown.counts, shown.crosswalk.state, shown.crosswalk.unresolved.length], ['current', { models: 2, routes: 3, pools: 2 }, 'reversed', 5]);
t('and prints no dollar or token figure of a ledger line', figures(JSON.stringify(shown)), []);
t('no owner is a usage error', cli('show')[0], 2);
const costOf = (more) => {
  const terms = { currency: 'USD', tax: 'exclusive', tax_rate: '0.2', from: AT, to: null, source: 'worker-cost.mjs' };
  writeFileSync(join(T, 'costs.json'), JSON.stringify({ usage: [{ route: 'claude-opus-5-5', at: AT, tokens: { input: 500000, cache_read: 500000, output: 100000 } }],
    tariffs: [{ route: 'claude-opus-5-5', ...terms }], fx: [{ currency: 'USD', gbp: '0.75', from: AT, to: null, source: 'made up' }], ...more }));
  const r = spawnSync(process.execPath, [BIN, 'cost', join(T, 'costs.json')], { encoding: 'utf8', cwd: T });
  return [r.status, ...Object.values(JSON.parse(r.stdout)).map((b) => b.total.gbp.total)];
};
// $4 a million in, $0.20 cached, $20 out: $2 + $0.10 + $2 as measured, $4 + $2, the same half cached, $0.20 + $0.19 + $2.
t('cost prices usage at desk\'s list prices, as measured and at each cache share', costOf({}), [0, '3.075', '4.5', '3.075', '1.7925']);
t('and exits 1 with a figure it cannot give', costOf({ fx: [] }), [1, null, null, null, null]);
t('cost with no file is a usage error', cli('cost')[0], 2);
t('no model CLI was started by any of it', existsSync(CALLS), false);

console.log(fails ? `${fails} FAILED` : 'all models store checks passed');
process.exit(fails ? 1 : 0);
