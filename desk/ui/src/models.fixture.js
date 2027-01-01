// What GET /api/models, /api/sources and /api/compare answer (desk-ui-models.mjs), for tests only: every model, plan, price,
// score and source is made up. tests/test_desk_ui_models.mjs checks the shapes on the server's side.
const HOUR = 60 * 60 * 1000, DAY = 24 * HOUR;
export const SOURCE = { site: 'bench.example', licence: 'Example terms', attribution: 'Example Bench' };
const WEIGHTS = { balance: [50, 25, 25], plan: [67, 0, 33], quality: [80, 10, 10], cost: [30, 60, 10], speed: [30, 10, 60] };

export const unmeasured = (name) => ({ effort: name, measured: false, harness: null, version: null, basis: null, coding_index: null, cost_micro: null, currency: null, cost_caveat: false, time_s: null, as_of: null, source: null, score: null, exact: null });
// A route given no effort is one at each of its model's (model): `effort: null` is one that sets none.
export const route = (kind, more = {}) => ({ id: `${kind}-route`, provider: { claude: 'anthropic', codex: 'openai', 'opencode-go': 'opencode-go' }[kind], path: `${kind}/path`, harness: kind === 'opencode-go' ? 'opencode' : kind,
  region: 'eu', tools: ['Bash'], covered: true, runnable: true, plans: [{ kind, plan: 'Example plan' }], held: [], quota: 'read', price_changed_at: null, ...more });
const atEach = (efforts) => (r) => (r.effort !== undefined ? [r] : efforts.map((e) => ({ ...r, id: `${r.id}-${e.effort}`, effort: e.effort })));
export const model = (id, efforts, { routes = [route('claude')], ...more } = {}) => ({ id, publisher: 'Glint', release: id, lifecycle: 'active', weights: 'closed', weight_licence: null, runnable: true, prohibited: false, desk_default: null, best_effort: efforts[0]?.effort ?? null,
  efforts, routes: routes.flatMap(atEach(efforts)), rank: 1, ...more });
// A model of the local view, with how it runs on one Mac and Arena's score of it, if any.
export const open = (id, index, local, arena = null) => ({ id, publisher: 'Glint', release: id, lifecycle: 'active', weights: 'open', weight_licence: 'MIT', runnable: false, prohibited: false, coding_index: index, coding_source: index == null ? null : SOURCE, arena, local });
export const ARENA = { site: 'arena.ai', attribution: 'Arena', licence: 'CC BY 4.0', board_at: '2026-12-23' };

// The bodies and rows that carry times, all counted from `now`. `listed` is when a route was last read, and `resets` when
// its allowance starts again.
export function modelsAt(now, { listed = new Date(now - HOUR).toISOString(), resets = new Date(now + 6 * DAY).toISOString() } = {}) {
  const ago = (days) => new Date(now - days * DAY).toISOString();
  const inHours = (h) => new Date(now + h * HOUR).toISOString();
  const page = (items, more = {}) => ({ v: 1, rev: 1, asOf: ago(1), stale: false, state: 'current', items, next: null, total: items.length, ...more });

  const effort = (name, index, usd, minutes, score, more = {}) => ({ effort: name, measured: true, harness: 'claude', version: '2.1', basis: 'independent', coding_index: index,
    cost_micro: usd == null ? null : usd * 1e6, currency: usd == null ? null : 'USD', cost_caveat: false, time_s: minutes == null ? null : minutes * 60, as_of: ago(1), source: SOURCE, score, exact: score, ...more });
  const rankedBody = (order, items, more = {}) => {
    const [coding_index, cost, time] = WEIGHTS[order];
    return page(items, { ranking: { order, weights: { coding_index, cost, time }, log_scale: ['cost', 'time'].filter((k) => k !== 'cost' || cost), version: '2.1', basis: 'independent', harness: null, currency: 'USD', scores_read_at: ago(1), sources: [SOURCE.site] },
      fx: { USD: { gbp: 0.78, as_of: '2026-12-23' } }, ...more });
  };

  const run = (verdict, more = {}) => ({ verdict, memory_gb: 71, weights_gb: 59, context_gb: 12, total_tokens_per_second: 195, tokens_per_second_each: 24.375, at_most: false, tested_agents: 8, context_per_agent: 16000, build: '4-bit', host: 'Mac Studio M5 Ultra 256 GB', host_gb: 256, as_of: ago(1),
    source: { site: 'speed.example', licence: 'Example terms', attribution: 'Speed Lab' }, size_source: { site: 'sizes.example', licence: 'Example terms', attribution: 'Size Lab' }, ...more });
  const localBody = (items, arena = null) => page(items, { local: { agents: 8, memory_gb: 256, min_tokens_per_second: 20 }, arena });

  // The sources, every one sound; `wrong` replaces fields of the one of that id.
  const source = (id, kind, more = {}) => ({ id, kind, status: 'ok', code: null, good_at: inHours(-1), until: inHours(35), retry_at: null, attribution: null, licence: null, site: null, ...more });
  const sourcesBody = (wrong = {}) => page([source('scores:bench.example', 'scores', { until: null, attribution: 'Example Bench', licence: 'Example terms', site: 'bench.example' }), source('claude', 'models', { attribution: 'Glint' }), source('codex', 'models'), source('gateway', 'tariffs', { site: 'gateway.example' }),
    source('quota:claude', 'quota', { plan: 'claude', of: 2, short: 0 }), source('outcomes', 'outcomes', { until: null })].map((s) => ({ ...s, ...wrong[s.id] })), { rev: JSON.stringify(wrong).length, asOf: ago(0) });

  // A model as GET /api/models/<id> gives it: its routes in full, their listings and allowances, and what was seen of it.
  const listing = (id, more = {}) => ({ id, as_of: listed, held: [], source: { site: null, licence: 'Example terms', attribution: 'Glint' }, currency: null, input: null, output: null, cache_read: null, cache_write: null, missing: {}, ...more });
  const access = (id, pool, more = {}) => ({ id, pool_id: pool, kind: 'claude', plan: 'Example plan', source: 'subscriptions file', status: 'active', observed_at: listed, expires_at: resets, held: [], ...more });
  const full = (id, kind, more = {}) => route(kind, { id, effort: null, harness_version: '2.1.355', context: 200000, missing: {}, catalogue_held: [], entitlements: [access(`${id}-access`, 'pool')], listings: [listing('claude')], list_price: null, last_start: null, ...more });
  const window = (name, used, more = {}) => ({ window: name, model_ids: null, used, limit: 100, unit: 'percent', resets_at: resets, observed_at: listed, stale: false, missing: {}, ...more });
  const seen = (metric, value, unit, more = {}) => ({ id: `${metric}-${more.token_class ?? ''}`, route_id: null, metric, version: '2.1', value, unit, currency: null, token_class: null, tier: null, basis: 'independent', harness: 'claude', harness_version: '2.1.300', effort: 'medium',
    as_of: ago(1), read_at: ago(1), source: SOURCE, missing: {}, ...more });
  const detailOf = ({ id, publisher, release, lifecycle, weights, weight_licence, runnable, prohibited }, more) => ({ id, publisher, release, lifecycle, weights, weight_licence, runnable, prohibited, missing: {}, aliases: [], ...more });

  const priced = (at_0, at_100) => ({ gbp: { at_0, at_100 }, why: null, path: 'x', source: { site: 'prices.example', attribution: 'Example Prices' }, as_of: ago(0) });
  const compareBody = (items, more = {}) => ({ v: 1, rev: 1, state: 'current', items, differs: [], unmeasured: [], example: { input: 1000000, output: 100000 }, fx: { USD: { gbp: 0.78, as_of: '2026-12-23' } }, ...more });
  return { ago, inHours, page, effort, rankedBody, run, localBody, source, sourcesBody, listing, access, full, window, seen, detailOf, priced, compareBody };
}
