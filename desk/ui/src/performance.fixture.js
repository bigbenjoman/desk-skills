// What GET /api/performance answers (desk-ui-models.mjs), for tests only: every owner, repo, model and figure is made up.
// tests/test_desk_ui_models.mjs checks the shape on the server's side.
const HOUR = 3_600_000;
const AT = '2026-12-22T07:59:00Z';
export const all = (value, missing = 0) => ({ value, missing });
export const spend = (usd, plan = usd) => ({ api: all(usd * 1e6), plan: plan == null ? null : { low: plan * 1e6, high: plan * 1e6 } });
// 20 of 25 attempts accepted in ten hours, for $10: at the made-up rate of £1 a dollar, the board's own figures.
export const RESULT = (more = {}) => ({ accepted: 20, retried: 5, rate: 0.8, interval: [0.6087, 0.9114], elapsed_ms: all(10 * HOUR), spend: spend(10), plan_why: [],
  outcomes: [{ outcome: 'accepted', attempts: 20, active_ms: all(6 * HOUR), spend: spend(8) }, { outcome: 'checks', attempts: 3, active_ms: all(HOUR), spend: spend(1.2) }, { outcome: 'usage_limit', attempts: 2, active_ms: all(0.4 * HOUR), spend: spend(0.8) }], ...more });
export const cohort = (result, more = {}) => ({ attempts: 25, needed: 20, enough: !!result, open: 0, unverified: 0, result, ...more });
export const route = (id, attempts, result, more = {}) => ({ id, model_id: null, route_id: null, release: id, harness: 'claude', provider: 'anthropic', effort: 'high', last_at: AT, ...cohort(result, { attempts }), ...more });
export const OPTIONS = { month: ['2026-12', '2026-11'], activity: ['build', 'review'], host: ['mac', 'cloud'], repo: ['acme__shop', 'acme__web'], size: ['M', 'S'], harness: ['claude', 'codex'], effort: ['high', 'medium'] };
export const body = (more = {}) => ({ v: 1, rev: 'r1', asOf: AT, stale: false, state: 'applied', next: null, total: 1, fx: { USD: { gbp: 1, as_of: '2026-12-23' } },
  items: [route('Pro 5', 25, RESULT())], cohort: cohort(RESULT()), filters: { owner: null, month: '2026-12', activity: 'build', host: null, repo: null, size: null, harness: null, effort: null }, options: OPTIONS, starts: null, ...more });
// Too few attempts to say anything of, which leaves every figure out.
export const SMALL = { items: [route('Pro 5', 3, null)], cohort: cohort(null, { attempts: 3 }) };
