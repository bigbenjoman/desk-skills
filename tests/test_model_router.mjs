// suite: model router recommendation (control and Jev arms over one eligibility snapshot)
// layer: L1
// covers: desk/bin/model-router.mjs desk/bin/local-inference.mjs desk/bin/model-windows.mjs desk/bin/model-windows.json
// Hand-written policies, snapshots and assessments go through the two arms: ties, route identity,
// confidence below the threshold, each eligibility failure, a changed snapshot and a deliberate
// disagreement. Standing is injected, but for readStanding's own cases, which read a scratch key file,
// plan table and ledger; nothing is sent.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SKIP_ROUTE, checkPolicy, claudeRouteLogin, claudeRouteReading, eligibility, leverOf, loadPolicy, loginReading, parseRoute, readStanding, recommend, routeId, takeSnapshot,
} from '../desk/bin/model-router.mjs';
import { loginKey } from '../desk/bin/claude-logins.mjs';
import { SKIP, authorise, settingsPath } from '../desk/bin/model-router-classify.mjs';
import { LARGE_WINDOW, SMALL_WINDOW, contextWindow } from '../desk/bin/model-windows.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const LATER = Date.parse('2026-12-20T12:00:00.000Z'); // fixture-date-ok: a snapshot time passed as now, never read on the real clock
const EVIDENCE = { verified_at: '2026-12-01T00:00:00.000Z', expires_at: '2026-12-10T00:00:00.000Z' };
const cand = (over = {}) => ({ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high',
  tools: ['bash', 'edit'], data_handling: 'no-training', evidence: EVIDENCE, ...over });
const OPUS = 'claude/claude-opus-5-5@claude-code:high';
const SONNET = 'claude/claude-sonnet-5-5@claude-code:medium';
const block = (over = {}) => ({
  requirements: { harnesses: ['claude-code'], tools: ['bash', 'edit'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [cand(), cand({ model: 'claude-sonnet-5-5', effort: 'medium' })],
  rules: [{ id: 'easy-builds', when: { complexity: ['low'] }, prefer: SONNET }],
  threshold: 0.6,
  ...over,
});
const load = (b) => { const r = checkPolicy(b); if (r.invalid) throw new Error(`fixture policy invalid: ${r.invalid}`); return r; };
const unread = () => ({ allowance: 'unread' });
const snap = (loaded, now = NOW, standing = unread) => takeSnapshot(loaded, { now, standing });
const jev = (complexity, confidence, extra = {}) => ({ status: 'assessed', model: 'jev-1.14.0', question_version: 1, projection_version: 1, cached: false,
  complexity: { value: complexity, ...(confidence === undefined ? {} : { confidence }) }, ambiguity: { value: 0.3 }, verifiability: { value: 0.8 }, ...extra });
const FALLBACK = 'claude/claude-opus-5-5@claude-code:high';
const run = (loaded, snapshot, assessment, over = {}) => recommend({ policy: loaded, snapshot, assessment, fallback: FALLBACK, work: 'build', ticket: 'DS-1', ...over });

// --- route identity --------------------------------------------------------------------------------
t('route id covers provider, model, harness and effort', routeId({ provider: 'opencode-go', model: 'glm-5', harness: 'claude-code', effort: 'low' }), 'opencode-go/glm-5@claude-code:low');
t('a route id parses back to its parts', JSON.stringify(parseRoute(OPUS)), '{"provider":"claude","model":"claude-opus-5-5","harness":"claude-code","effort":"high"}');
t('a route id with a part holding a separator is not one', parseRoute('claude/a/b@claude-code:high'), null);
t('a Claude route runs a bare model lever; an endpoint route runs provider/model', `${leverOf(cand())} ${leverOf(cand({ provider: 'opencode-go', model: 'glm-5' }))}`, 'claude-opus-5-5 opencode-go/glm-5');
t('candidates differing only in effort are different routes', new Set(load(block({ candidates: [cand(), cand({ effort: 'low' })], rules: [] })).policy.candidates.map((c) => c.route)).size, 2);

// --- the policy is checked strictly --------------------------------------------------------------
for (const [name, b, want] of [
  ['no router block', undefined, 'policy_absent'],
  ['an unknown field', { ...block(), extra: 1 }, 'policy_fields'],
  ['requirements missing a field', block({ requirements: { harnesses: ['claude-code'], tools: [], data_handling: [] } }), 'requirements'],
  ['a candidate with an unknown field', block({ candidates: [cand({ speed: 'fast' })] }), 'candidates'],
  ['a candidate whose provider is not its model\'s vendor', block({ candidates: [cand({ provider: 'codex' })] }), 'candidates'],
  ['a model part that names its provider again', block({ candidates: [cand({ model: 'opencode-go/glm-5', provider: 'opencode-go' })] }), 'candidates'],
  ['an evidence date that does not parse', block({ candidates: [cand({ evidence: { verified_at: 'soon', expires_at: EVIDENCE.expires_at } })] }), 'candidates'],
  ['evidence verified at the moment it expires', block({ candidates: [cand({ evidence: { verified_at: EVIDENCE.expires_at, expires_at: EVIDENCE.expires_at } })] }), 'candidates'],
  ['evidence verified after it expires', block({ candidates: [cand({ evidence: { verified_at: '2026-12-11T00:00:00.000Z', expires_at: EVIDENCE.expires_at } })] }), 'candidates'], // fixture-date-ok: a load-time shape check, read on no clock
  ['a repeated route', block({ candidates: [cand(), cand()], rules: [] }), 'candidate_repeated'],
  ['a rule preferring a route no candidate names', block({ rules: [{ id: 'r', when: { complexity: ['low'] }, prefer: 'claude/x@claude-code:low' }] }), 'rules'],
  ['a rule with no conditions', block({ rules: [{ id: 'r', when: {}, prefer: OPUS }] }), 'rules'],
  ['a rule bound with min above max', block({ rules: [{ id: 'r', when: { ambiguity: { min: 0.8, max: 0.2 } }, prefer: OPUS }] }), 'rules'],
  ['two rules with one id', block({ rules: [{ id: 'r', when: { complexity: ['low'] }, prefer: OPUS }, { id: 'r', when: { complexity: ['high'] }, prefer: SONNET }] }), 'rules'],
  ['a threshold above 1', block({ threshold: 1.5 }), 'threshold'],
  ['an activity nobody knows', block({ activities: { gardening: { routes: [OPUS] } } }), 'activities'],
  ['routes for an activity software alone does', block({ activities: { release: { routes: [OPUS] } } }), 'activities'],
  ['an activity route no candidate names', block({ activities: { review: { routes: ['claude/x@claude-code:low'] } } }), 'activities'],
  ['an activity with no route', block({ activities: { review: { routes: [] } } }), 'activities'],
  ['sensitive handling with no list', block({ sensitive: {} }), 'sensitive'],
]) t(`policy invalid: ${name}`, checkPolicy(b).invalid, want);
t('DS-1895 the activity blocks change the digest only where they are set', `${load(block()).digest === load(block({ activities: undefined })).digest} ${load(block()).digest === load(block({ activities: { review: { routes: [OPUS] } } })).digest}`, 'true false');
t('a policy with no rules and no threshold is valid', checkPolicy(block({ rules: undefined, threshold: undefined })).invalid, undefined);

const dir = scratch('model-router-');
t('no settings file is no policy', loadPolicy(dir).invalid, 'policy_absent');
mkdirSync(dir, { recursive: true });
writeFileSync(settingsPath(dir), JSON.stringify({ shadow: 'off', router: block() }));
t('the router block is read from model-router.json with the classifier off', loadPolicy(dir).invalid, undefined);
t('the classifier accepts a settings file holding a router block', authorise(dir).skip, 'shadow_off');
writeFileSync(settingsPath(dir), JSON.stringify({ shadow: 'sideways', router: block() }));
t('a classifier setting it refuses leaves the policy readable', loadPolicy(dir).invalid, undefined);

// --- AC1: determinism, ties included ---------------------------------------------------------------
const P = load(block({ rules: [
  { id: 'easy-builds', when: { complexity: ['low'] }, prefer: SONNET },
  { id: 'low-ambiguity', when: { ambiguity: { max: 0.5 } }, prefer: OPUS },
] }));
const S = snap(P);
const tie = jev('low', 0.9);
const a1 = run(P, S, tie);
const a2 = run(P, snap(P), tie);
t('AC1 the same inputs give the same decision, id included', JSON.stringify(a1), JSON.stringify(a2));
t('AC1 the snapshot id is the same for the same reading at the same time', snap(P).id, S.id);
t('AC1 tie: two matching rules take the first in the configured order', `${a1.jev.route} ${a1.jev.rule}`, `${SONNET} easy-builds`);
const swapped = load(block({ rules: [P.policy.rules[1], P.policy.rules[0]] }));
t('AC1 tie: the order is the policy\'s, so swapping the rules swaps the winner', run(swapped, snap(swapped), tie).jev.rule, 'low-ambiguity');
t('AC1 control: the first eligible candidate in order, with its rank', `${a1.control.route} ${a1.control.reason} ${a1.control.rank}`, `${OPUS} order 1`);
t('AC1 each arm\'s route is stored with its parts', a1.control.parts.effort, 'high');

// --- AC2: eligibility ------------------------------------------------------------------------------
const reasons = (over, standing = unread, req = {}) => {
  const p = load(block({ candidates: [cand(over)], rules: [], requirements: { ...block().requirements, ...req } }));
  return eligibility(p.policy, snap(p, NOW, standing))[0];
};
t('AC2 an eligible Claude route carries the unread-allowance caveat and no exclusion', JSON.stringify(reasons({})), JSON.stringify({ route: OPUS, eligible: true, excluded: [], caveats: ['allowance_unread'] }));
t('AC2 missing evidence', reasons({ evidence: undefined }).excluded.join(), 'evidence_missing');
t('AC2 expired evidence', reasons({ evidence: { ...EVIDENCE, expires_at: '2026-12-03T11:59:59.000Z' } }).excluded.join(), 'evidence_expired');
t('AC2 unsupported harness', reasons({ harness: 'opencode' }).excluded.join(), 'harness_unsupported');
t('AC2 insufficient tools', reasons({ tools: ['bash'] }).excluded.join(), 'tools_insufficient');
t('AC2 insufficient context', reasons({ model: 'claude-sonnet-4-5' }, unread, { context_tokens: 500000 }).excluded.join(), 'context_insufficient');
t('AC2 an endpoint model with no recorded window', reasons({ provider: 'opencode-go', model: 'glm-5' }, () => ({ allowance: 'ok', bench: 'passed' })).excluded.join(), 'context_unknown');
t('AC2 exhausted allowance', reasons({}, () => ({ allowance: 'exhausted', bench: 'passed', why: 'full' })).excluded.join(), 'allowance_exhausted');
t('AC2 disallowed provider handling', reasons({ data_handling: 'trains-on-input' }).excluded.join(), 'handling_disallowed');
t('DS-1895 AC2 a Fable route is prohibited', reasons({ model: 'claude-fable-5-1' }).excluded.join(), 'model_prohibited');
t('DS-1895 AC2 a provider paid per use has no approved spend', reasons({ provider: 'gateway', model: 'glm-5' }, () => ({ allowance: 'ok', bench: 'passed' })).excluded.join(), 'context_unknown,spend_unapproved');
{
  const both = (sensitivity) => { const r = run(P, S, null, { sensitivity }); return [r.control.route, r.jev.route, r.eligibility[0].excluded.join()]; };
  t('DS-1895 AC2 neither arm recommends a route for a sensitive ticket, or one not known to be ordinary, the policy naming none', JSON.stringify(['sensitive', 'unknown'].map(both)), JSON.stringify(Array(2).fill([null, null, 'sensitive_disallowed'])));
  t('DS-1895 AC2 ... and both do for an ordinary one', both('ordinary').join(), `${OPUS},${OPUS},`);
}
t('AC2 a bench that has not passed', reasons({ provider: 'opencode-go', model: 'glm-5' }, () => ({ allowance: 'unread', bench: 'unpassed', why: 'no bench report' })).excluded.join(), 'bench_unpassed,context_unknown');
t('AC2 every failing check is reported, in order', reasons({ evidence: undefined, harness: 'x', tools: [] }).excluded.join(), 'evidence_missing,harness_unsupported,tools_unknown');
t('AC2 an endpoint whose key or allowance cannot be read is unusable', reasons({}, () => ({ allowance: 'unusable', bench: 'passed', why: 'no key' })).excluded.join(), 'endpoint_unusable');
t('AC2 evidence verified after the snapshot is unverified', reasons({ evidence: { verified_at: '2026-12-04T00:00:00.000Z', expires_at: EVIDENCE.expires_at } }).excluded.join(), 'evidence_unverified');
t('AC2 a Codex route\'s window is looked up as codex/<model>, so with none recorded it is unknown', reasons({ provider: 'codex', model: 'gpt-6.1-sol' }).excluded.join(), 'context_unknown');
const thrown = takeSnapshot(load(block({ rules: [] })), { now: NOW, standing: () => { throw new Error('key file unreadable'); } });
t('AC2 a standing that throws leaves the route unusable and the snapshot made', `${thrown.routes[OPUS].allowance} ${thrown.routes[OPUS].why} ${typeof thrown.id}`, 'unusable key file unreadable string');
const none = load(block({ candidates: [cand({ harness: 'x' })], rules: [] }));
const noneR = run(none, snap(none), jev('high', 0.9));
t('AC2 no eligible candidate: both arms say so', `${noneR.control.route}/${noneR.control.reason} ${noneR.jev.route}/${noneR.jev.reason}`, 'null/none_eligible null/none_eligible');
t('AC2 a candidate the snapshot did not read is excluded', eligibility(P.policy, { ...S, routes: {} })[0].excluded[0], 'not_in_snapshot');
{
  // A Claude or Codex route's allowance from its default login's newest local reading, injected here.
  const SOON = NOW / 1000 + 3600, GONE = NOW / 1000 - 60;
  const claude = (r) => ({ readings: { claude: () => r, codex: () => null } });
  const codex = (r) => ({ readings: { claude: () => null, codex: () => r } });
  const CODEX = cand({ provider: 'codex', model: 'gpt-6.1-sol' });
  const empty = { five_hour: null, seven_day: null, at: null, none: [] };
  t('readStanding: a Claude route with no local reading is unread', readStanding(cand(), NOW, claude(empty)).allowance, 'unread');
  t('readStanding: a Claude route whose window has room is ok', readStanding(cand(), NOW, claude({ ...empty, seven_day: { utilization: 0.4, resetsAt: SOON } })).allowance, 'ok');
  const fullClaude = readStanding(cand(), NOW, claude({ ...empty, five_hour: { utilization: 1, resetsAt: SOON }, seven_day: { utilization: 0.5, resetsAt: SOON } }));
  t('readStanding: a Claude route with a full window is exhausted, saying which', `${fullClaude.allowance} ${fullClaude.why}`, `exhausted the five_hour window is at 100% until ${new Date(SOON * 1000).toISOString()}`);
  t('readStanding: a full Claude window past its reset is ok', readStanding(cand(), NOW, claude({ ...empty, five_hour: { utilization: 1, resetsAt: GONE } })).allowance, 'ok');
  t('readStanding: a Codex route with no local reading is unread', readStanding(CODEX, NOW, codex(null)).allowance, 'unread');
  t('readStanding: a Codex route whose login is limited is exhausted', readStanding(CODEX, NOW, codex({ reading: { ...empty, five_hour: { used: 80, resetsAt: SOON, limited: true } }, until: SOON })).allowance, 'exhausted');
  t('readStanding: a Codex route with room is ok', readStanding(CODEX, NOW, codex({ reading: { ...empty, seven_day: { used: 20, resetsAt: SOON, limited: false } }, until: null })).allowance, 'ok');
  // Its window from its own login's catalog, which is all that names one.
  const cx = scratch('model-router-codex-'), kept = process.env.DESK_SUBSCRIPTIONS;
  writeFileSync(join(cx, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', context_window: 400000 }] }));
  writeFileSync(join(cx, 'subscriptions.md'), `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | cx | ${cx} | default |\n`);
  process.env.DESK_SUBSCRIPTIONS = join(cx, 'subscriptions.md');
  const room = (c, at) => readStanding(c, at, codex({ reading: { ...empty, seven_day: { used: 20, resetsAt: SOON, limited: false } }, until: null }));
  t('DS-2092 AC2 a Codex route qualifies on the window its login\'s catalog gives, one the catalog does not list never, nor one too small',
    [reasons({ provider: 'codex', model: 'gpt-6.1-sol' }, room), reasons({ provider: 'codex', model: 'gpt-6.2-sol' }, room), reasons({ provider: 'codex', model: 'gpt-6.1-sol' }, room, { context_tokens: 500000 })].map((r) => r.excluded.join() || 'none').join(' '), 'none context_unknown context_insufficient');
  if (kept === undefined) delete process.env.DESK_SUBSCRIPTIONS; else process.env.DESK_SUBSCRIPTIONS = kept;
  // Through the snapshot to either arm: one spent login excludes both Claude routes, so neither arm has one.
  const spent = load(block({ rules: [] }));
  const spentSnap = takeSnapshot(spent, { now: NOW, readings: { claude: () => ({ ...empty, seven_day: { utilization: 1, resetsAt: SOON } }) } });
  const spentR = run(spent, spentSnap, jev('high', 0.9));
  t('AC2 a Claude route whose local reading is full is excluded by either arm', `${spentR.eligibility[0].excluded.join()} ${spentR.control.route} ${spentR.jev.route}`, `allowance_exhausted null null`);
}
{
  // The Claude login read is the one this repo's new workers start on (call-login.mjs callLogin), read
  // from its own probe log: a login with a config folder of its own is never read as ~/.claude.
  const work = { tool: 'claude', name: 'work', dir: '/logins/work', configDir: '/logins/work' };
  const picks = (login, refuse = null) => () => ({ login, env: {}, wait: refuse, refuse });
  t('the Claude route\'s login is the one new work starts on', claudeRouteLogin({ call: picks(work) }).login.name, 'work');
  t('with no subscriptions file, the caller\'s own login (CLAUDE_CONFIG_DIR) is read', claudeRouteLogin({ env: { CLAUDE_CONFIG_DIR: '/logins/own' }, call: picks(null) }).login.dir, '/logins/own');
  t('a subscription no login here is signed in to has no login', claudeRouteLogin({ call: picks(null, 'not signed in'), other: () => null }).missing, 'not signed in');
  t('DS-1993 AC1 the login is asked for as a call whose model is fixed', claudeRouteLogin({ call: ({ fixed }) => picks(work, fixed ? null : 'model not fixed')(), other: () => null }).login?.name, 'work');
  // Asked of call-login.mjs itself, on a computer with no subscriptions file: the caller's own login, not a refusal.
  const bare = scratch('model-router-bare-'), kept = [process.env.DESK_CONFIG, process.env.DESK_SUBSCRIPTIONS];
  writeFileSync(join(bare, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n');
  Object.assign(process.env, { DESK_CONFIG: join(bare, 'config.md'), DESK_SUBSCRIPTIONS: join(bare, 'none.md') });
  const real = claudeRouteLogin({ env: { CLAUDE_CONFIG_DIR: '/logins/own' } });
  ['DESK_CONFIG', 'DESK_SUBSCRIPTIONS'].forEach((k, i) => { if (kept[i] === undefined) delete process.env[k]; else process.env[k] = kept[i]; });
  t('DS-2083 AC1 the real pick of a login gives a Claude route one', `${real.login?.dir} ${real.missing ?? ''}`, '/logins/own ');
  const now = Date.now(), SOON = Math.round(now / 1000) + 3600;
  const usage = scratch('model-router-usage-');
  const line = (u) => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: u, resetsAt: SOON }, seven_day: { utilization: 0.2, resetsAt: SOON } } } })}\n`;
  writeFileSync(join(usage, 'probe.log'), line(0.1));
  writeFileSync(join(usage, `probe.${loginKey(work)}.log`), line(1));
  const read = (o) => loginReading({ ...o, dir: usage, dirs: [] });
  const standing = (route) => readStanding(cand(), now, { readings: { claude: (at) => claudeRouteReading(at, { route, read }), codex: () => null } });
  t('a spent login with its own config folder is exhausted, though ~/.claude has room', standing({ login: work }).allowance, 'exhausted');
  t('~/.claude is read from its own probe log', standing({ login: { tool: 'claude', name: 'default', dir: '/home/.claude', configDir: null } }).allowance, 'ok');
  const none = standing({ missing: 'not signed in' });
  t('no login here to run on is no_login, saying why', `${none.allowance} ${none.why}`, 'no_login not signed in');
  // Read on the real clock, so its evidence is dated from that clock, not EVIDENCE's fixed expiry.
  const fresh = { verified_at: new Date(now - 86_400_000).toISOString(), expires_at: new Date(now + 30 * 86_400_000).toISOString() };
  const p = load(block({ candidates: [cand({ evidence: fresh })], rules: [] }));
  const noLogin = takeSnapshot(p, { now, readings: { claude: () => ({ missing: 'not signed in' }), codex: () => null } });
  t('AC2 a Claude route with no login here to run on is excluded, not merely unread', eligibility(p.policy, noLogin)[0].excluded.join(), 'login_missing');
}
t('readStanding: an endpoint route with no bench row is unpassed', readStanding(cand({ provider: 'opencode-go', model: 'glm-5' }), NOW, { rows: [] }).bench, 'unpassed');
{
  // A passed bench row, a key file in place and the model's ledger: room, spent, or unreadable.
  const EP = 'opencode-go/kimi-k3.1-pro';
  const ep = scratch('model-router-ep-');
  mkdirSync(join(ep, 'keys'), { recursive: true });
  writeFileSync(join(ep, 'keys', 'go.key'), 'sk-test\n');
  chmodSync(join(ep, 'keys', 'go.key'), 0o600);
  const providers = join(ep, 'providers.json');
  writeFileSync(providers, JSON.stringify({ providers: { 'opencode-go': { base_url: 'http://127.0.0.1:9/go', key_file: 'keys/go.key' } } }));
  const plans = join(ep, 'plans.json');
  writeFileSync(plans, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
    windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: EP }] }] }));
  const arm = (a, model, x) => ({ arm: a, model, ran: ['t1', 't2'], accepted: 2, rejected: 0, failed: 0, gbp_per_task: 1, ...x });
  const rows = [{ at: '2026-12-02T00:00:00.000Z', report: '/bench/report.md', plans, baseline: 'opus', arms: [arm('opus', 'opus', { gbp_per_task: 2 }), arm('go-kimi', EP)] }];
  const ledger = (name, entry) => { const p = join(ep, name); writeFileSync(p, entry ? `${JSON.stringify({ id: 'r1', account: `opencode-go:${EP}`, model: EP, at: new Date(NOW).toISOString(), ended: new Date(NOW).toISOString(), ...entry })}\n` : ''); return p; };
  const sub = { n: 1, tool: 'opencode-go', name: 'go', dir: join(ep, 'keys', 'go.key'), rule: 'unused' };
  const read = (l, settings = { cap: 50, reserve: 10 }, snapshots = []) => readStanding({ provider: 'opencode-go', model: 'kimi-k3.1-pro' }, NOW, { rows, providers, ledger: l, settings, subs: [sub], snapshots });
  const roomy = (snapshots) => { const s = read(ledger('empty.jsonl'), undefined, snapshots); return [s.allowance, s.bench, s.price.share, s.price.window, s.price.why].join(); };
  t('readStanding: a passed endpoint with room in its allowance is ok, its price unknown with no reading', roomy([]), 'ok,passed,,,no_reading');
  const at = (ms) => new Date(NOW + ms).toISOString(), DAY = 86_400_000;
  const used = (five, week, month) => ({ five_hour: { used: five, resets_at: at(DAY / 8) }, seven_day: { used: week, resets_at: at(3 * DAY) }, monthly: { used: month, resets_at: at(15 * DAY) } });
  const row = (windows, over = {}) => ({ v: 1, day: '2026-12-03', at: at(-60_000), read_at: at(-60_000), kind: 'opencode-go', name: 'go', windows, ...over });
  t('DS-1993 AC3 readStanding: its price is its dearest recorded window\'s, the monthly one included', roomy([row(used(1, 1, 60))]), 'ok,passed,1,monthly,');
  t('DS-1993 AC3 ... and nothing while every window will end well under its line', roomy([row(used(1, 1, 2))]).split(',')[2], '0'); // cut-ok: a list
  t('DS-1993 AC3 ... unknown with a window unread, a reading too old or another subscription\'s alone',
    [roomy([row({ ...used(1, 1, 2), monthly: { used: null, resets_at: null, why: 'x' } })]), roomy([row(used(1, 1, 2), { read_at: at(-DAY / 4) })]), roomy([row(used(1, 1, 2), { name: 'other' })])].join(' '),
    'ok,passed,,,window_unread ok,passed,,,reading_too_old ok,passed,,,no_reading');
  t('readStanding: a spent allowance is exhausted', read(ledger('spent.jsonl', { allowance: 0.3 }), { cap: 0.4, reserve: 10 }).allowance, 'exhausted');
  t('readStanding: an allowance that cannot be read (a run with none recorded) is unusable, never exhausted', read(ledger('unknown.jsonl', { why: 'no usage in the response' })).allowance, 'unusable');
}

// --- DS-1901: a route on a computer of the person's own ---------------------------------------------
{
  const FACTS = { licence: 'MIT', host: 'studio', host_key: `SHA256:${'A'.repeat(43)}`, boundary: 'owner-network', context_tokens: 200000 };
  const LOCAL = 'local/open-coder@claude-code:high';
  const local = (facts, over = {}) => cand({ provider: 'local', model: 'open-coder', ...(facts ? { local: { ...FACTS, ...facts } } : {}), ...over });
  const excluded = (facts) => { const p = load(block({ candidates: [local(facts)], rules: [] })); return eligibility(p.policy, takeSnapshot(p, { now: NOW, rows: [] }))[0].excluded.join(); };
  t('DS-1901 AC3 a local route with every fact known is still inactive', excluded({}), 'local_inactive');
  t('DS-1901 AC2 an unknown licence', excluded({ licence: null }), 'licence_unknown,local_inactive');
  t('DS-1901 AC2 an unknown host identity', excluded({ host_key: null }), 'host_unpinned,local_inactive');
  t('DS-1901 AC2 an unknown data boundary', excluded({ boundary: 'anywhere' }), 'boundary_unknown,local_inactive');
  t('DS-1901 AC2 no facts at all', excluded(null), 'context_unknown,licence_unknown,host_unpinned,boundary_unknown,local_inactive');
  t('DS-1901 a context per agent under the policy\'s', excluded({ context_tokens: 100000 }), 'context_insufficient,local_inactive');
  t('DS-1901 a fact of the wrong type, one nobody knows, or local facts on another provider refuse the policy',
    [local({ licence: 1 }), local({ ssh: 'studio' }), cand({ local: FACTS })].map((c) => checkPolicy(block({ candidates: [c], rules: [] })).invalid).join(), 'candidates,candidates,candidates');
  const first = load(block({ candidates: [local({}), cand()], rules: [{ id: 'local-first', when: { complexity: ['low'] }, prefer: LOCAL }] }));
  const r = run(first, takeSnapshot(first, { now: NOW, rows: [], standing: (c, at, o) => (c.provider === 'local' ? readStanding(c, at, o) : unread()) }), jev('low', 0.9));
  t('DS-1901 AC3 neither the order nor a rule picks a local route', `${r.control.route} ${r.jev.route} ${r.jev.reason}`, `${OPUS} ${OPUS} order`);
  t('DS-1901 AC3 nor does being the configured fallback', JSON.stringify(run(P, S, null, { fallback: LOCAL }).jev), '{"status":"fallback","route":null,"reason":"local_inactive","parts":null}');
}

// --- AC3: unavailable classification and the threshold ---------------------------------------------
for (const [name, a, want] of [
  ['an unavailable classification', { status: 'unavailable', reason: 'timeout' }, 'classification_unavailable'],
  ['no assessment at all', null, 'classification_unavailable'],
  ['a classifier skip that is a failure to classify', { status: 'skipped', reason: 'no_reservation' }, 'classification_unavailable'],
  ['confidence below the threshold', jev('low', 0.5), 'below_threshold'],
  ['confidence missing with a threshold set', jev('low'), 'below_threshold'],
]) {
  const r = run(P, S, a, { fallback: SONNET });
  t(`AC3 ${name}: the Jev arm records the configured route as its fallback`, `${r.jev.status} ${r.jev.route} ${r.jev.reason}`, `fallback ${SONNET} ${want}`);
  t(`AC3 ${name}: the control still returns its own`, r.control.route, OPUS);
}
const fbOut = run(P, S, null, { fallback: 'claude/claude-haiku-5-5@claude-code:low' });
t('AC3 a fallback no candidate names is recorded with no eligibility', `${fbOut.fallback.route} ${fbOut.fallback.eligible}`, 'claude/claude-haiku-5-5@claude-code:low null');
t('DS-1895 AC3 ... and not recommended: the static order\'s first eligible route is, marked so', `${fbOut.jev.status} ${fbOut.jev.route} ${fbOut.jev.unqualified}`, `fallback ${OPUS} true`);
t('AC3 a fallback that differs from the control diverges as a fallback', JSON.stringify(run(P, S, null, { fallback: SONNET }).diverges), '{"reason":"fallback"}');
t('DS-1895 AC3 an ineligible fallback with no other route eligible is a hold', JSON.stringify(run(none, snap(none), null).jev), '{"status":"fallback","route":null,"reason":"classification_unavailable","unqualified":true,"parts":null}');
const noThreshold = load(block({ threshold: undefined }));
t('AC3 with no threshold set, a missing confidence is not a fallback', run(noThreshold, snap(noThreshold), jev('low')).jev.reason, 'rule');
t('AC3 confidence exactly at the threshold passes', run(P, S, jev('low', 0.6)).jev.reason, 'rule');

// --- AC4: denied disclosure and out of scope -------------------------------------------------------
for (const reason of ['shadow_off', 'approval_revoked', 'billing_unverified', 'quota_shared']) {
  const r = run(P, S, { status: 'skipped', reason });
  t(`AC4 disclosure denied (${reason}): the Jev arm is skipped with no route`, `${r.jev.status} ${r.jev.reason} ${'route' in r.jev}`, 'skipped disclosure_denied false');
  t(`AC4 disclosure denied (${reason}): no divergence is recorded`, r.diverges, null);
}
const oos = run(P, S, jev('low', 0.9), { work: 'review' });
t('AC4 an out-of-scope ticket: the Jev arm is skipped, the control still recommends', `${oos.jev.status} ${oos.jev.reason} ${oos.control.route}`, `skipped out_of_scope ${OPUS}`);
t('AC4 every classifier skip is routed to skip or fallback', SKIP.every((s) => ['skip', 'fallback'].includes(SKIP_ROUTE[s])), true);

// --- AC5: a deliberate disagreement ----------------------------------------------------------------
const easy = run(P, S, jev('low', 0.9));
t('AC5 the control ranks one route first and a Jev rule prefers another', `${easy.control.route} ${easy.jev.route}`, `${OPUS} ${SONNET}`);
t('AC5 the result names the differing rule', JSON.stringify(easy.diverges), '{"rule":"easy-builds"}');
const agree = run(P, S, jev('high', 0.9, { ambiguity: { value: 0.9 } }));
t('AC5 no rule matching: the Jev arm agrees with the control by order', `${agree.jev.route} ${agree.jev.reason} ${agree.diverges}`, `${OPUS} order null`);
const sonnetOut = load(block({ candidates: [cand(), cand({ model: 'claude-sonnet-5-5', effort: 'medium', tools: ['bash'] })] }));
t('AC5 a rule whose route is ineligible is passed over', run(sonnetOut, snap(sonnetOut), jev('low', 0.9)).jev.reason, 'order');
t('Verification: removing the assessment leaves the control unchanged', JSON.stringify(run(P, S, null).control), JSON.stringify(easy.control));

// --- AC6: a newer snapshot -------------------------------------------------------------------------
const newer = snap(P, LATER);
const later = run(P, newer, jev('low', 0.9));
t('AC6 each decision names its own snapshot', `${easy.snapshot.id !== later.snapshot.id} ${later.snapshot.at}`, 'true 2026-12-20T12:00:00.000Z'); // fixture-date-ok: LATER as text
t('AC6 the evidence that was fresh is stale in the newer snapshot, so no route is eligible', `${later.control.reason} ${later.eligibility[0].excluded.join()}`, 'none_eligible evidence_expired');
t('AC6 the decision id changes with the snapshot', easy.decision_id !== later.decision_id, true);
const exhausted = takeSnapshot(P, { now: NOW + 1000, standing: (c) => (c.route === OPUS ? { allowance: 'exhausted', bench: 'passed', why: 'full' } : unread()) });
t('AC6 a route made ineligible in a newer snapshot changes the control\'s pick', run(P, exhausted, null).control.route, SONNET);
let threw = '';
try { run(load(block({ threshold: 0.1 })), S, null); } catch (e) { threw = e.message; }
t('AC6 a snapshot taken for another policy is refused', threw.includes('another policy'), true);

// --- context windows -------------------------------------------------------------------------------
t('windows: a Claude family at or past its 1M version is 1M', contextWindow('claude-opus-5-5'), LARGE_WINDOW);
t('windows: an older Claude version is 200k', contextWindow('claude-sonnet-4-5'), SMALL_WINDOW);
t('windows: its [1m] variant is 1M', contextWindow('claude-sonnet-4-5[1m]'), LARGE_WINDOW);
t('windows: an alias names no version, so no window', contextWindow('opus'), null);
t('windows: an endpoint model the file does not record has none', contextWindow('opencode-go/glm-5'), null);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
