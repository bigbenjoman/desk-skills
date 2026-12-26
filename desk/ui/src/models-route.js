// What the route drawer (models-route.jsx) says of one model's routes, as GET /api/models/<id> gives them: whether each
// can be used and why, what it runs with, and what nobody has shown of it. The server judges; this only words it.
import { dayText, effortName, harnessName, planLabel, poundsOf, providerName, readText, scoreText, uniq } from './models-catalogue.js';
import { sourceName } from './models-sources.js';
import { windowWord } from './usage-figures.js';
import { capital, listed, plural } from './words.js';

// ---- whether it can be used ------------------------------------------------------------------------------
const NO_RIGHTS = 'Desk has no licence in force to use its source’s list';
// Why a route is held, by the server's code (models-store.mjs heldBy, models-catalogue.mjs catalogueHolds).
const WHY = {
  no_entitlement: 'no subscription covers this route',
  entitlement_held: 'your plan’s access to it is on hold',
  entitlement_unknown: 'nothing confirms that your plan includes it',
  entitlement_expired: 'the last check of your plan’s access has expired',
  subscription_unlisted: 'its subscription is no longer in Desk’s list',
  subscription_off: 'its subscription is switched off',
  pool_changed: 'its subscription is now signed in to another account',
  account_unread: 'Desk can’t tell which account its subscription is signed in to',
  pool_unread: 'its plan’s allowance hasn’t been read',
  expiry_unknown: 'one of its records doesn’t say how long it stands',
  rolled_back: 'its source’s list was put back to an earlier copy that nothing has confirmed since',
  catalogue_stale: 'its source’s list is out of date',
  catalogue_unreadable: 'its source’s saved list doesn’t match its own record',
  not_listed: 'its source no longer lists it',
  rights_missing: NO_RIGHTS, rights_expired: NO_RIGHTS, rights_unreadable: NO_RIGHTS,
  rights_changed: 'the licence recorded for its source’s list changed after the list was read',
  model_retired: 'its publisher has retired the model',
  prohibited_model: 'Desk never runs Fable',
};
// One a plan covers is held by its allowance, its model or its source: any other reason is of a second subscription it doesn't need.
const whyOf = (r) => uniq(r.held.filter((code) => !r.covered || ['pool_unread', 'model_retired', ...r.catalogue_held].includes(code))
  .map((code) => (code === 'pool_unread' && r.quota === 'stale' ? 'the last reading of its plan’s allowance has expired' : WHY[code] ?? code.replaceAll('_', ' '))));
const REPLACE = ['model_retired', 'not_listed'];
const nextOf = ({ held, catalogue_held }) => (held.includes('prohibited_model') ? '' : held.some((c) => REPLACE.includes(c)) ? ' Match a supported replacement before routing.'
  : catalogue_held.length ? ' Check its source before using it.' : ' Check the plan in Usage & costs before using it.');

export const eligibility = (r) => (!r.runnable ? r.covered ? { word: 'Held', tone: 'warn' } : { word: 'Not eligible', tone: 'plain' }
  : r.held.length ? { word: 'Check quota', tone: 'warn' } : { word: 'Eligible', tone: 'good' });

const ORDER = { balance: 'on balance', quality: 'for quality', cost: 'for cost', speed: 'for speed' };
// Why a route is recommended for model `m` (a row of the catalogue ranked by `order`), or is not.
export function rationale(r, m, order) {
  const why = whyOf(r);
  if (!r.runnable) return `Not recommended: ${why.join('; ') || 'nothing shows it can be run'}.${nextOf(r)}`;
  const from = listed(uniq(r.listings.filter((l) => !l.held.length).map((l) => l.source.attribution)));
  const cover = `${listed(plansOf(r))} covers it${from ? ` and ${from} lists it` : ''}`;
  const check = why.length ? ` Check first: ${why.join('; ')}.` : '';
  const best = m.efforts[0], mine = m.efforts.find((e) => e.effort === r.effort);
  if (r.effort == null) return `You can use it: ${cover}. It sets no effort.${check}`;
  if (best?.score == null || mine?.score == null) return `You can use it: ${cover}. Desk has no comparable result to rank it by at ${effortName(r.effort)}.${check}`;
  if (mine === best) return `${check ? 'Recommended once checked' : 'Recommended'}: ${cover}, and ${effortName(r.effort)} is this model’s best effort ${ORDER[order]}.${check}`;
  const [top, own] = [scoreText(best), scoreText(mine)];
  return `You can use it: ${cover}. ${effortName(best.effort)} does better ${ORDER[order]}${top === own ? '' : `, ${top} against ${own}`}.${check}`;
}

// Whether route `r` is a way to run its model at `effort`: any is where none was asked for.
export const isAt = (r, effort) => effort == null || r.effort === effort;
// Its routes, those at `effort` first, then those that can be used, else as the server gives them.
export const inOrder = (routes, effort) => [...routes].sort((a, b) => (b.effort === effort) - (a.effort === effort) || b.runnable - a.runnable || b.covered - a.covered);

// ---- what it runs with -----------------------------------------------------------------------------------
const MISSING = { not_published: 'not published', not_observed: 'not observed', not_applicable: 'doesn’t apply', not_licensed: 'not licensed', unreadable: 'couldn’t be read', unresolved: 'not resolved' };
const lacking = (o, field) => `Unknown, ${MISSING[o.missing?.[field]] ?? 'not recorded'}`;
const plansOf = (r) => uniq(r.plans.map(planLabel));
const sourceOfListing = (l) => sourceName({ id: l.id, kind: l.currency ? 'tariffs' : 'models', ...l.source });
const count = (n) => n.toLocaleString('en-GB');

// A price in millionths of `currency`, in pounds where `fx` has its rate.
function priceText(micro, currency, fx) {
  const gbp = poundsOf({ cost_micro: micro, currency }, fx), n = gbp ?? micro / 1e6;
  const text = n.toFixed(n > 0 && n < 0.1 ? 3 : 2);
  return gbp == null ? `${text} ${currency}` : `£${text}`;
}
const PARTS = [['input', 'fresh input'], ['cache_read', 'cache read'], ['cache_write', 'cache write'], ['cache_write_5m', '5-minute cache write'], ['cache_write_1h', '1-hour cache write'], ['output', 'output with reasoning']];
const partsText = (prices, currency, fx, missing = {}) => capital(PARTS.filter(([k]) => prices[k] != null || missing[k]).map(([k, name]) => `${name} ${prices[k] != null ? priceText(prices[k], currency, fx) : MISSING[missing[k]] ?? 'unknown'}`).join(', '));
// Each price list that gives one for the route, desk's own only where no source does.  -> [{ text, from }]
export function pricesOf(r, fx) {
  const from = r.listings.filter((l) => l.currency).map((l) => ({ text: partsText(l, l.currency, fx, l.missing), from: `${sourceOfListing(l)}, ${dayText(l.as_of, 'short')}${l.held.length ? ', not confirmed' : ''}` }));
  if (from.length || !r.list_price) return from;
  const { currency, prices, over } = r.list_price;
  return [{ text: partsText(prices, currency, fx), from: `Desk’s own API price list, undated${over ? `. A prompt over ${count(over.above)} tokens costs more` : ''}` }];
}

const usedText = (w) => (w.used == null ? `not read` : w.unit === 'percent' ? `${w.used}% used` : `${count(w.used)}${w.limit == null ? '' : ` of ${count(w.limit)}`} ${w.unit} used`);
// What limits the plans behind route `r` of model `id`, a line a window, and how many other routes draw on the same.
export function limitsOn(r, id, pools) {
  const mine = pools.filter((p) => r.entitlements.some((e) => e.pool_id === p.id));
  const lines = mine.flatMap((p) => p.windows.filter((w) => w.model_ids === null || w.model_ids.includes(id))
    .map((w) => `${capital(windowWord(w.window) ?? w.window.replaceAll('_', ' '))}: ${usedText(w)}${w.resets_at ? `, resets ${readText(w.resets_at)}` : ''}${w.used != null && w.stale ? '. This reading has expired' : ''}`));
  const others = new Set(mine.flatMap((p) => p.routes).filter((x) => x !== r.id)).size;
  return { lines, shared: others ? `Shared with ${plural(others, 'other route')}` : null };
}

// Where what is said of a route comes from.
export const provenance = (r) => [
  ...r.entitlements.map((e) => `Access: ${e.source}, checked ${readText(e.observed_at)}${e.expires_at ? `, stands until ${readText(e.expires_at)}` : ''}`),
  ...r.listings.map((l) => `Listing: ${sourceOfListing(l)}, ${readText(l.as_of)}. ${l.source.licence}${l.held.length ? '. Not confirmed' : ''}`),
];

// Every row of a route's table but its prices, limits and provenance, as [name, text].
export const factsOf = (r, m) => [
  ['Provider', providerName(r.provider)],
  ['Harness', `${harnessName(r.harness)}${r.harness_version ? ` ${r.harness_version}` : ''}`],
  ['Effort', effortName(r.effort)],
  ['Plan', listed(plansOf(r)) || 'None that covers it'],
  ['Region / retention', `${r.region ?? lacking(r, 'region')} · Retention unconfirmed, so no sensitive payloads`],
  ['Context', r.context == null ? lacking(r, 'context') : `${count(r.context)} tokens`],
  ['Tools', r.tools.length ? r.tools.join(', ') : 'None recorded'],
  ['Weight licence', m.weights === 'closed' ? 'Closed weights' : m.weight_licence ?? 'Unknown'],
  ['Credentials', r.covered ? 'Your plan’s own sign-in, not tested here' : 'Unverified'],
  ['Last start', r.last_start ? readText(r.last_start) : r.missing.last_start ? lacking(r, 'last_start') : 'None recorded'],
];

// What nobody has shown of route `r`, whose model has `m.efforts`: what holds it, then each fact and figure not to hand.
export function missingOf(r, m) {
  const facts = [['harness_version', 'harness version'], ['effort', 'effort'], ['region', 'region'], ['context', 'context size']]
    .filter(([k]) => r[k] == null && r.missing[k] !== 'not_applicable').map(([k, name]) => `${name}: ${MISSING[r.missing[k]] ?? 'not recorded'}`);
  return [...whyOf(r), ...facts,
    !r.listings.length && 'no source’s list confirms this path',
    !r.listings.some((l) => l.currency) && !r.list_price && 'no price is recorded',
    !m.efforts.some((e) => e.effort === r.effort && e.measured) && `no coding result${r.effort == null ? ' without an effort set' : ` at ${effortName(r.effort)}`}`,
  ].filter(Boolean).map(capital);
}

// ---- the benchmark ---------------------------------------------------------------------------------------
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}m` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const TOKEN = { input: 'fresh input', cache_read: 'cache read', cache_write: 'cache write', output: 'output', reasoning: 'reasoning' };
// The figures a row can hold, by the metric each was measured as (desk-ui-models.mjs FIGURES).
const ROW = [['coding_index', 'coding_index'], ['cost_per_task', 'cost_micro'], ['time_per_task', 'time_s']];
// What the result behind effort row `e` also measured, from the model's `observations`, newest first. That result is
// the one that gave the first figure the row has.
//   -> { components, tokens, harness }, each null where its source gives none
export function behind(e, observations) {
  const [metric, figure] = ROW.find(([, k]) => e[k] != null);
  const like = observations.filter((o) => o.effort === e.effort && o.harness === e.harness && o.version === e.version && o.basis === e.basis && o.source.site === e.source.site);
  const top = like.find((o) => o.metric === metric && o.value === e[figure]);
  const same = like.filter((o) => o.value != null && o.harness_version === top?.harness_version && o.route_id === top?.route_id && o.as_of === top?.as_of);
  const said = (xs) => (xs.length ? capital(xs.join(', ')) : null);
  return {
    components: said(same.filter((o) => o.metric.startsWith('coding_index.')).map((o) => `${o.metric.slice('coding_index.'.length).replaceAll('_', ' ')} ${o.unit === 'share' ? `${Math.round(o.value * 100)}%` : `${o.value}${o.unit === 'percent' ? '%' : ''}`}`)),
    tokens: said(same.filter((o) => o.metric === 'tokens_per_task').map((o) => `${TOKEN[o.token_class]} ${tokens(o.value)}`)),
    harness: [harnessName(e.harness) ?? 'Harness not given', top?.harness_version].filter(Boolean).join(' '),
  };
}
