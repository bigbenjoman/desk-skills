// What a desk-ui server answers for the approved boards (approved-boards.mjs): one made-up owner, acme, with two
// repos, alpha and beta, whose counts are the boards' own (5 running, 14 ready, 2 held). Every ticket, account, model,
// price and score is invented. Queues, Models, My performance and the passes are desk/ui's own test fixtures. The holds
// under Routing & capacity are written and read by the pass's own code from tests/fixtures/zero-start-incident.json, and
// the Levers pages are tests/levers-fixture.mjs's build.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPasses, nextActivities } from '../desk/bin/next-activity.mjs';
import { appendPassDecisions, passRecord } from '../desk/bin/pass-decisions.mjs';
import { model, modelsAt, open, route } from '../desk/ui/src/models.fixture.js';
import { CHAIN, incidentPasses } from '../desk/ui/src/pass.fixture.js';
import { body as performanceBody, SMALL } from '../desk/ui/src/performance.fixture.js';
import { OLD_HEAD, record, stagesBody } from '../desk/ui/src/stages.fixture.js';
import { ALPHA, BETA } from '../desk/ui/src/two-queues.fixture.js';
import { mapBody, VIEW } from '../desk/ui/src/unblock.fixture.js';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const INCIDENT = JSON.parse(readFileSync(join(HERE, 'fixtures', 'zero-start-incident.json'), 'utf8'));
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const NOW = Date.parse('2026-12-22T07:59:00.000Z');
// When the incident's weekly allowance resets, and when the Levers build was made.
export const RESET = INCIDENT.hold.resetsAt * 1000;
export const LEVERS_BUILT = Date.parse('2026-12-29T08:07:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => iso(NOW - ms);

// ---- the snapshot --------------------------------------------------------------------------------------
const WIN = (pct, resets_at) => ({ pct, resets_at, status: null });
const account = (name, plan, seven, five, more = {}) => ({ name, email: `${name}@acme.example`, label: name, plan, folder: `~/.claude-logins/${name}`, badge: 'Default', is_default: true, is_fallback: false, off: false, pinned: [], workers: 0, limit: null,
  reading: { seven_day: { pct: seven, resets_at: RESET }, five_hour: { pct: five, resets_at: NOW + 2 * HOUR }, at: NOW - MIN, none: [] }, ...more });

// Each repo's last pass, as the pass's own code writes and reads it back.
const { passes: PASSES } = incidentPasses(INCIDENT);
function passOf(name) {
  const [given, now] = PASSES[name];
  const line = passRecord({ ...given, repo: ALPHA.slug });
  const stateDir = scratch('approved-pass-');
  appendPassDecisions(stateDir, line);
  return { next: nextActivities(line, { now }).activities, passes: batchPasses([{ stateDir }]) };
}

function snapshot({ pass = 'incident', ready = [12, 2], running = 5, now = NOW } = {}) {
  const { next, passes } = passOf(pass);
  const repo = (q, i) => ({ id: q.slug, slug: q.slug, name: q.name, error: null, running: running ? q.figures.running : 0, needs_you: 1, batches: [], production_broken: [], jira_browse: null,
    workers: running ? q.figures.running : 0, email: 'login-a@acme.example', source: 'default', known: true, on: 'login-a', ready: ready[i], next: next.filter((a) => a.key.startsWith('AB'[i])), passes });
  const repos = [ALPHA, BETA].map(repo);
  return { at: iso(now), rev: 1, needs_you: { count: 2, put_off: 0, oldest_at: ago(46 * MIN) }, machine: { running, cap: 30, room: 25, avail_gib: 27.5 }, repos, no_batch: [], tickets: {},
    models: { v: 1, rev: 1, scope: 'acme', sources: 'a' }, fallback_chain: CHAIN, levers: { built: { as_of: iso(LEVERS_BUILT) } },
    subscriptions: { claude: [account('login-a', 'Ultra', 55, 1)], codex: [account('pro', null, 6, 2)], default_email: 'login-a@acme.example', fallback: null, repos, waiting: [], probe_every_ms: 5 * MIN } };
}

// ---- Repos, tickets, workers ----------------------------------------------------------------------------
const home = () => ({ no_batch: [], not_set_up: [], repos: [ALPHA, BETA].map((q) => ({ id: q.slug, slug: q.slug, name: q.name, error: null, live: true, last_pass_at: ago(0), last_pass: q.figures.last_pass, running: q.figures.running, ready: q.figures.ready,
  merging: 1, waiting: 0, needs_you: 1, put_off: 0, for_session: 0, done: q.figures.done, workers: q.figures.workers, all_done_by: 'no date yet', wait_cause: null, batches: [], production_broken: [], jira_browse: null, supervisor_off: false, run_by: 'supervisor', no_slot_holders: [] })) });
const STAGES = ['3/9 implement', '4/9 verify', '4b/9 self-review'];
const RUNNING = [ALPHA, BETA].flatMap((q) => q.rows.filter((r) => r.group === 'running').map((r, i) => ({ slug: q.slug, repo: q.name, key: r.key, title: r.title, stage: { label: STAGES[i], at: ago(18 * MIN) }, spawned_at: ago(48 * MIN),
  model: 'claude-opus-5-5', effort: 'high', subscription: 'login-a@acme.example', idle_passes: 0, fix_try: null, log_at: ago(2 * MIN), log: `~/.desk-autopilot/${q.slug}/logs/${r.key}.log`, port: 4831 })));
const ticket = () => ({ key: 'AL-1', repo: 'alpha', gh_repo: 'acme/alpha', jira_browse: null, state: 'running', group: 'running', type: 'Story', size: 'M', lane: 'A', pos: 1, places: 18, title: 'Reconcile the weekly usage window', stage: { label: STAGES[0], at: ago(18 * MIN) },
  passes: { live: true, last: ago(MIN), next: iso(NOW + 9 * MIN), merges: true }, question: null, open_questions: 0, hold: null, behind: [], wait: null, collides: [], fix: null, stuck: null, failed_why: null, merged_at: null, pr: null,
  schedule: [{ label: 'Starts', text: 'running now', note: null }, { label: 'Ships', text: 'today 13:03', note: null }], lane_reason: 'The change stays in one module and its tests.', files: ['src/usage-window.mjs'], blocks: [],
  worker: { branch: 'feat/AL-1-usage-window', worktree: '~/acme/alpha-worktrees/AL-1', port: '4831', subscription: 'login-a@acme.example', model: 'opus', effort: 'high', session_id: '0'.repeat(8), log: '~/.desk-autopilot/acme__alpha/logs/AL-1.log' } });
const logOf = (id) => ({ key: id, round: 1, log_at: ago(2 * MIN), events: [{ kind: 'stage', label: STAGES[0], at: ago(18 * MIN) }, { kind: 'tool', id: 't1', name: 'Edit', summary: 'src/usage-window.mjs', at: ago(3 * MIN) }, { kind: 'text', text: 'The window now reads one snapshot.', at: ago(2 * MIN) }] });

// ---- Inbox, Conversations, Health, Decisions --------------------------------------------------------------
const needs = [['AL-16', 'alpha', 46], ['BE-5', 'beta', 28]].map(([key, repo, min]) => ({ id: `${repo}:${key}:parked`, cause: null, kind: 'parked', repo, batch: repo, key, ticket: key, since: ago(min * MIN), waited_s: min * 60,
  question: `${key} is pinned to a session whose allowance is held. Wait for the reset, or start it afresh?`, note: null, behind: 0, production_broken: false, repo_level: false, pr: null, approve: null,
  actions: [{ action: 'resume', recommended: true, why: 'a worker finishes it once it has your answer', note: null, needs_text: true }, { action: 'not-now', recommended: false, why: null, note: null, needs_text: false }] }));
const inbox = () => ({ v: 1, generated_at: ago(MIN), settled: false, count: needs.length, put_off: 0, items: needs, settled_at: null, github: null, next_pass_at: null, next_checkin_at: null });
// A queue's unblock map: its one held ticket, which the person holds.
const HOLDER = VIEW.path.find((s) => s.act === 'signoff'), HOLDING = VIEW.roots.find((r) => r.id === HOLDER.roots[0]);
const map = (q) => {
  const { key } = q.rows.find((r) => r.group === 'needs'), root = { ...HOLDING, key, label: key };
  return mapBody({ ...VIEW, slug: q.slug, counts: { waiting: 0, needs: 1, putoff: 0, running: q.figures.running }, cleared: [], roots: [root],
    path: [{ ...HOLDER, step: 1, action: `answer ${key}`, act: null, items: [key], frees: { count: 1, startable: [], closes: [key], later: [] } }],
    items: [{ key, batch: null, state: 'Needs you', what: `${key} work`, held_by: VIEW.me, root: root.id, roots: [root.id], who_acts: VIEW.me }] }, { slug: q.slug, name: q.name, at: ago(MIN) });
};
export const SESSION = '1'.repeat(32);
const sessions = () => [{ id: SESSION, repo: ALPHA.slug, ticket: 'AL-16', state: 'waiting', startedAt: ago(40 * MIN), lastActiveAt: ago(12 * MIN), endedAt: null }, { id: '2'.repeat(32), repo: BETA.slug, ticket: 'BE-5', state: 'ended', startedAt: ago(3 * HOUR), lastActiveAt: ago(2 * HOUR), endedAt: ago(2 * HOUR) }];
const health = () => ({ at: ago(MIN), rows: [
  { id: 'claude', name: 'claude', state: 'failed', why: 'The weekly allowance is spent', runs: 3, since: ago(HOUR), holds: 'holds every new build in alpha', fix: null, run: 'node ~/.claude/desk/bin/health.mjs claude', repos: ['alpha'] },
  { id: 'codex', name: 'codex', state: 'ok', text: 'alpha, beta' }, { id: 'gh', name: 'gh', state: 'ok', text: 'alpha, beta' }, { id: 'disk', name: 'disk', state: 'ok', text: '212 GB free (floor 20 GB)' },
  { id: 'desk', name: 'desk', state: 'ok', text: 'Desk c47f43ab · up to date with main', at: ago(MIN) }] });
const decisions = () => ({ since: ago(2 * HOUR), checkin: true, items: ['AL-1', 'AL-2', 'BE-1'].map((key, i) => ({ id: `d${i}`, at: ago((i + 1) * 9 * MIN), repo: key.startsWith('AL') ? 'alpha' : 'beta', ticket: key, question: `Question ${i + 1}: keep the shared reader or add another?`,
  options: ['keep the shared reader', 'add another'], chose: 'keep the shared reader', was: null, by: null, category: 'engineering', pr: null, source: 'worker' })) });

// ---- Settings ------------------------------------------------------------------------------------------
const SETTINGS = {
  '/api/settings/repos': [ALPHA, BETA].map((q) => ({ slug: q.slug, name: q.name })),
  '/api/settings/install': { checkout: '~/acme/desk-skills', checked_at: null, installed: { commit: 'c47f43ab00', at: null }, main: { commit: 'c47f43ab00', ahead: 0, check: 'passed' }, state: { glyph: '✓', text: 'Up to date.' }, updates: null },
  '/api/settings/subscriptions': { file: '~/.config/desk/subscriptions.md', pinned: [], rows: [{ tool: 'Claude', email: 'login-a@acme.example', name: 'default', plan: 'Ultra', badge: 'Default', note: 'Claude default' }] },
};

// ---- Usage & costs ---------------------------------------------------------------------------------------
const plan = (n, kind, name, label, more = {}) => ({ n, kind, name, account: `${name}@acme.example`, plan: null, model: null, coding: null, reviews: null, coding_repos: [], reviews_repos: [], rule: 'unused', unusable: null, workers: null, limit: null,
  reading: { five_hour: null, seven_day: null, monthly: null, none: ['five_hour', 'seven_day', 'monthly'], why: null }, plan_label: label, model_label: kind === 'opencode-go' ? 'kimi-k3.1-pro' : 'n/a', ...more });
const SLUGS = [ALPHA.slug, BETA.slug];
const PLANS = [
  plan(1, 'claude', 'login-a', 'Claude Ultra', { plan: 'Ultra', coding: 'default', coding_repos: SLUGS, reading: { five_hour: WIN(1, NOW + 2 * HOUR), seven_day: WIN(55, RESET), monthly: null, none: ['monthly'] }, workers: { local: 5, cloud: 0 } }),
  plan(2, 'codex', 'pro', 'Codex', { reviews: 'default', reviews_repos: SLUGS, reading: { five_hour: null, seven_day: WIN(6, RESET), monthly: null, none: ['five_hour', 'monthly'] } }),
  plan(3, 'opencode-go', 'plus', 'Go Plus', { plan: 'Go Plus', model: 'opencode-go/kimi-k3.1-pro', reading: { five_hour: WIN(9, NOW + 2 * HOUR), seven_day: WIN(40, RESET), monthly: WIN(79, RESET), none: [] } }),
];
// The original shell's board lists seven subscriptions, one of them signed out.
const SEVEN = [...PLANS, plan(4, 'claude', 'login-b', 'Claude Ultra', { plan: 'Ultra' }), plan(5, 'claude', 'login-c', 'Claude Ultra', { plan: 'Ultra' }), plan(6, 'codex', 'spare', 'Codex', { unusable: { label: 'Signed out', why: 'is signed out' } }), plan(7, 'opencode-go', 'second', 'Go', { model: 'opencode-go/kimi-k3.1-pro' })];
const subscriptions = (rows) => ({ file: '~/.config/desk/subscriptions.md', exists: true, errors: [], subscriptions: rows, bench: 'bench', repos: SLUGS.map((slug) => ({ slug, coding: 1, coding_pinned: false, reviews: 2, reviews_pinned: false, same_reviewer: false })) });
const split = (n) => ({ cache_read: 0.85 * n, cache_write: 0.08 * n, input: 0.05 * n, output: 0.02 * n });
const day = (back) => iso(NOW - back * DAY).slice(0, 10);
const CALLERS = { worker: 0.71, triage: 0.05, decider: 0.03, probe: 0.01, interactive: 0.08, subagent: 0.12 };
const callersOf = (n) => Object.fromEntries(Object.entries(CALLERS).map(([k, share]) => [k, share * n]));
const costs = (days) => {
  const by_day = Array.from({ length: days + 1 }, (_, i) => { const n = (i % 4) * 1e6; return { day: day(days - i), tokens: split(n), rounds: n ? 1 : 0, unknown: 0, total: n, hit: n ? 0.87 : null, models: n ? { opus: n } : {} }; });
  const total = by_day.reduce((n, d) => n + d.total, 0);
  return { tokens: { empty: false, repo: null, days, since: '', until: '', by_day, total: { tokens: split(total), total, usd: 27.6, ms: 0, rounds: 11, unknown: 0 }, top: [['AL-1', 6.1e6, 16.2], ['BE-1', 4.2e6, 11.4]].map(([key, n, usd]) => ({ repo: key.startsWith('AL') ? SLUGS[0] : SLUGS[1], ticket: key, rounds: 1, unknown: 0, total: n, usd, open: true })) },
    infra: { state: 'ok', header: 'Charged $40.00 in December, 1-22', total: 40, month: 'December, 1-22', rows: [{ name: 'alpha', total: 25, note: 'Hosting', stale: false }, { name: 'beta', total: 15, note: 'Hosting', stale: false }], total_note: '', stale: [] },
    budgets: SLUGS.map((slug, i) => ({ slug, name: slug.slice(6), batch: 'one', budget_usd: 400, spent_usd: 244 - 100 * i, used: 61 - 25 * i })) };
};
const callers = (days) => ({ days, total: 1e7, by_day: Array.from({ length: days + 1 }, (_, i) => ({ day: day(days - i), callers: callersOf((i % 4) * 1e6), total: (i % 4) * 1e6, hit: i % 4 ? 0.9 : null })),
  callers: Object.entries(CALLERS).map(([caller, share]) => ({ caller, tokens: split(share * 1e7), total: share * 1e7, hit: 0.9, share: 100 * share })) });

// ---- Models ----------------------------------------------------------------------------------------------
const M = modelsAt(NOW, { resets: iso(RESET) });
const FX = { USD: { gbp: 0.78, as_of: '2026-12-22' } };
// [id, the plan that runs it, its weights, its efforts], best first. No plan runs the last, so it is not one of "Models
// you can run".
const MODELS = [['Pro 5', 'claude', 'closed', [['medium', 58, 1.64, 14.9, 74], ['max', 60, 10.92, 66, 53]]], ['Astra 6', 'codex', 'closed', [['high', 54, 2.15, 10.5, 70]]], ['Sol 6', 'codex', 'closed', [['xhigh', 50, 0.9, 12.6, 68]]],
  ['Swift 2', 'opencode-go', 'open', [['max', 49, 0.43, 19.4, 62]]], ['Nano 1', 'opencode-go', 'open', [['max', 31, 0.34, 33.8, 40]]], ['Rival 9', null, 'closed', [['high', 28, 3.1, 40, 30]]]];
// `days` is how old the scores are, `quota` how Claude's allowance was last read, and `change` replaces fields of the
// model it names and of its route.
const ranked = (order, { days = 1, quota = 'read', change = {} } = {}) => {
  const read_at = M.ago(days);
  const items = MODELS.map(([id, kind, weights, efforts], i) => model(id, efforts.map((e) => M.effort(...e, { as_of: read_at })), { weights, weight_licence: weights === 'open' ? 'MIT' : null, desk_default: i ? null : 'medium', rank: i + 1, runnable: !!kind,
    routes: kind ? [route(kind, { id, path: `${kind}/${id}`, quota: kind === 'claude' ? quota : 'read', ...change[id]?.route })] : [], ...change[id]?.model }));
  const body = M.rankedBody(order, items, { fx: FX });
  return { ...body, ranking: { ...body.ranking, scores_read_at: read_at } };
};
const local = () => M.localBody([open('Nano 1', 31, M.run('passes')), open('Swift 2', 49, M.run('too_slow', { total_tokens_per_second: 114.4, tokens_per_second_each: 14.3, weights_gb: 152, memory_gb: 164 }))]);
const detail = () => M.page([M.detailOf(ranked('balance').items[0], { routes: [M.full('pro-5', 'claude', { effort: 'medium', path: 'claude/pro-5', last_start: ago(2 * MIN) })],
  pools: [{ id: 'pool', provider: 'anthropic', routes: ['pro-5'], windows: [M.window('weekly', 55)] }],
  observations: [M.seen('coding_index', 58, 'points'), M.seen('tokens_per_task', 1240000, 'tokens', { token_class: 'input' }), M.seen('tokens_per_task', 41000, 'tokens', { token_class: 'output' })] })]);
const compared = (ids) => {
  const of = Object.fromEntries(ranked('balance').items.map((m) => [m.id, m]));
  return M.compareBody(ids.map((id, i) => { const [name, at] = id.split(':'); return { id, effort: at, model: { id: name, release: name }, routes: [], figures: of[name].efforts.find((e) => e.effort === at), example: M.priced(1.4 + i / 2, 0.6 + i / 2) }; }), { fx: FX });
};
const results = (few) => { const body = performanceBody(few ? SMALL : {}); return { ...body, filters: { ...body.filters, owner: 'acme' }, options: { ...body.options, repo: SLUGS } }; };
const pick = (path) => ({ status: 'recommended', route: path, reason: 'order', rule: null });
const SHADOW = { state: 'current', next: null, items: [{ id: 'a1', at: ago(9 * MIN), repo: BETA.slug, ticket: 'B-4', status: 'observed', skip: null, fallback: 'claude/pro-5@claude-code:high', control: pick('codex/astra-6@codex:medium'), jev: pick('codex/astra-6@codex:high'), diverges: null }] };
const BY_STAGE = stagesBody([record(ago(9 * MIN), { repo: BETA.slug, ticket: 'B-4' }), record(ago(HOUR), { id: 'r0', repo: BETA.slug, ticket: 'B-4', head: OLD_HEAD, latest: false })]);

// The Levers pages, built once for a run.
let levers = null;
function leversPage(name) {
  if (!levers) {
    levers = scratch('approved-levers-');
    execFileSync(process.execPath, [join(HERE, 'levers-fixture.mjs'), levers], { env: { ...process.env, HOME: join(levers, 'home') }, stdio: 'pipe' });
  }
  try { return JSON.parse(readFileSync(join(levers, 'api', `${name}.json`), 'utf8')).json; } catch { return undefined; }
}

export const HANG = Symbol('never answers');
// What the server answers a GET of `url` with, for a board in `state`: a body, HANG for a read left waiting, or
// undefined for a route these fixtures do not have. `state` holds what the board changes: the pass, the clock, the
// sources that are wrong, the models changed, and so on.
export function answer(url, state = {}) {
  const { pathname: path, searchParams: q } = new URL(url, 'http://desk');
  if (SETTINGS[path]) return SETTINGS[path];
  if (path.startsWith('/api/levers/')) return leversPage(decodeURIComponent(path.slice('/api/levers/'.length)));
  if (path === '/api/models') return state.models === HANG ? HANG : state.models === 'absent' ? M.page([], { state: 'absent' }) : q.get('view') === 'local' ? local() : ranked(q.get('order'), state);
  if (path.startsWith('/api/models/')) return detail();
  switch (path) {
    case '/api/setup': return { installed: true, checkout: '~/acme/desk-skills', repos: 2, found: [] };
    case '/api/meta': return { version: 'c47f43ab00', app: { build: 'one', failed: null }, installed: 'c47f43ab00', updates: { count: 0, names: [], at: ago(HOUR) } };
    case '/api/snapshot': return snapshot(state);
    case '/api/repos': return home();
    case `/api/repos/${ALPHA.slug}`: return ALPHA;
    case `/api/repos/${BETA.slug}`: return BETA;
    case `/api/unblock/${ALPHA.slug}`: return map(ALPHA);
    case `/api/unblock/${BETA.slug}`: return map(BETA);
    case `/api/repos/${ALPHA.slug}/tickets/AL-1`: return ticket();
    case '/api/workers': return { workers: RUNNING, ready: [], next_pass_at: null };
    case '/api/inbox': return inbox();
    case '/api/sessions': return { items: sessions() };
    case '/api/terminals': return { available: true, items: [] };
    case '/api/health': return health();
    case '/api/restart': return { server_mb: 412, turns: 0, refused: null, failed: null };
    case '/api/decisions': return { routing: SHADOW, stages: BY_STAGE }[q.get('of')] ?? decisions();
    case '/api/policy': return { state: 'current', rev: '0123456789abcdef', items: [], next: null };
    case '/api/subscriptions': return subscriptions(state.seven ? SEVEN : PLANS);
    case '/api/costs': return costs(Number(q.get('days')));
    case '/api/costs/callers': return callers(Number(q.get('days')));
    case '/api/sources': return M.sourcesBody(state.wrong);
    case '/api/compare': return q.get('basis') ? { state: 'current', items: [], desk: { state: 'current', month: '2026-12', min_attempts: 20 } } : compared(q.get('ids').split(','));
    case '/api/performance': return results(state.few);
    default: return undefined;
  }
}

// The events a stream opened at `url` starts with: [event, data] each.
export function events(url) {
  const q = new URL(url, 'http://desk').searchParams;
  if (q.get('watch')) return q.get('watch').split(',').map((id) => ['backfill', logOf(decodeURIComponent(id))]);
  if (q.get('session')) return [['backfill', { item: sessions().find((s) => s.id === q.get('session')) ?? null, quotes: [], frames: [] }]];
  return [];
}
