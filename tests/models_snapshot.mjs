// A Models snapshot (models-store.mjs) of one release, `gpt-6.1-sol`, on one Codex route that the login
// `default` draws on, its weekly window `used` percent spent and read `readAt`. Not a suite.
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const POOL = id(4);
export function codexSnapshot(owner, { used = 40, readAt = Date.now() - 60_000, stands = Date.now() + 3_600_000 } = {}) {
  const [at, until] = [readAt, stands].map((ms) => new Date(ms).toISOString());
  const rec = (n, version, fields) => ({ id: id(n), version, owner, captured_at: at, ...fields });
  return (version = 1) => ({
    v: 1, owner, aliases: [], observations: [],
    models: [rec(1, version, { publisher: 'openai', release: 'gpt-6.1-sol', weight_licence: null, lifecycle: 'active', missing: { weight_licence: 'not_applicable' } })],
    routes: [rec(2, version, { model_id: id(1), provider: 'openai', path: 'gpt-6.1-sol', harness: 'codex', harness_version: null, effort: null, tools: [], context: null, region: null,
      missing: { harness_version: 'not_observed', effort: 'not_observed', context: 'not_observed', region: 'not_published' } })],
    pools: [rec(4, version, { provider: 'openai' })],
    entitlements: [rec(3, version, { route_id: id(2), pool_id: POOL, subscription: { kind: 'codex', name: 'default' }, source: 'subscriptions file', status: 'active', observed_at: at, expires_at: until })],
    windows: [rec(5, version, { pool_id: POOL, window: 'weekly', model_ids: null, used, limit: 100, unit: 'percent', resets_at: until, observed_at: at, expires_at: until, missing: { model_ids: 'not_applicable' } })],
  });
}
