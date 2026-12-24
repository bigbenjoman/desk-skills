// suite: the shadow router's price for a plan's allowance
// layer: L1
// covers: desk/bin/allowance-price.mjs desk/bin/model-router.mjs
// Synthetic readings on a fixed clock, priced alone and through the router's snapshot. Nothing is read
// from this computer's logins and nothing is sent.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWANCE_DEFAULTS, allowancePrice, allowanceSettings, codexAllowance } from '../desk/bin/allowance-price.mjs';
import { importClosure } from '../desk/bin/import-closure.mjs';
import { checkPolicy, recommend, takeSnapshot } from '../desk/bin/model-router.mjs';

let fails = 0;
const t = (name, got, want) => { const [g, w] = [got, want].map((v) => JSON.stringify(v)); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const H = 3_600_000, DAY = 24 * H;
const NOW = Date.parse('2026-12-03T12:00:00.000Z');
// A window used to `used` (a share of its limit) that resets `left` ms from now.
const win = (used, left) => ({ utilization: used, resetsAt: (NOW + left) / 1000 });
const MID = 3.5 * DAY; // half the week gone, so projected use is twice the use so far
const reading = (over = {}) => ({ five_hour: null, seven_day: null, at: NOW, none: Object.keys(over).includes('five_hour') ? [] : ['five_hour'], ...over });
const weekly = (used, left = MID, over = {}) => reading({ seven_day: win(used, left), ...over });
const price = (r, s) => allowancePrice(r, NOW, s);

// --- AC1 -------------------------------------------------------------------------------------------
t('AC1 a plan projected to end its week at 40% is free', price(weekly(0.2)).share, 0);
t('AC1 the record holds the use, its projection and the line it was judged against', price(weekly(0.2)).windows.seven_day,
  { used: 0.2, projected: 0.4, reserve: 0.65, share: 0, resets_at: '2026-12-07T00:00:00.000Z' });
t('AC1 use is carried forward from when it was read, not from now', price({ ...weekly(0.2), at: NOW - 3 * H }).windows.seven_day.projected, 0.4148);

// --- AC2 -------------------------------------------------------------------------------------------
const rising = Array.from({ length: 101 }, (_, i) => price(weekly(i / 100)).share);
t('AC2 the price never falls as use rises', rising.every((s, i) => i === 0 || s >= rising[i - 1]), true);
t('AC2 it is nothing at the foot of the band, half way up inside it and the full API price at the line', [0.25, 0.2875, 0.325].map((u) => price(weekly(u)).share), [0, 0.5, 1]);
t('AC2 past the line, used up included, it stays at the API price', [0.6, 1].map((u) => price(weekly(u)).share), [1, 1]);

// --- AC3 -------------------------------------------------------------------------------------------
const both = (five, seven) => { const p = price(weekly(seven, MID, { five_hour: win(five, 2.5 * H) })); return [p.share, p.window]; };
t('AC3 the short window is the dearer: it sets the price and is named', both(0.3, 0.2), [0.6667, 'five_hour']);
t('AC3 the weekly window is the dearer', both(0.1, 0.3), [0.6667, 'seven_day']);
t('AC3 at the same price the window nearer its line is named', [both(0.1, 0.2), both(0.2, 0.1)], [[0, 'seven_day'], [0, 'five_hour']]);

// --- AC4 -------------------------------------------------------------------------------------------
// Projected to end the week at 70% either way: past the usual line, short of the late one.
const at70 = (left) => price(weekly(0.7 * (1 - left / (7 * DAY)), left));
t('AC4 in the week\'s last 36 hours the reserve line is higher and the price lower', [at70(37 * H), at70(36 * H)].map((p) => [p.windows.seven_day.reserve, p.share]), [[0.65, 1], [0.85, 0]]);
t('AC4 a weekly plan with little left near its reset is still at the API price', price(weekly(0.84, 12 * H)).share, 1);
t('AC4 the short window, always within 36 hours of its reset, keeps the usual line', price(weekly(0.1, MID, { five_hour: win(0.1, H) })).windows.five_hour.reserve, 0.65);

// --- AC5 -------------------------------------------------------------------------------------------
const why = (r) => { const p = price(r); return [p.share, p.why]; };
t('AC5 no reading', [why(null), why(reading())], [[null, 'no_reading'], [null, 'no_reading']]);
t('AC5 a reading at the oldest usable age prices, one past it does not', [why({ ...weekly(0.1), at: NOW - 4 * H }), why({ ...weekly(0.1), at: NOW - 4 * H - 1 })], [[0, null], [null, 'reading_too_old']]);
t('AC5 a reading with no time of its own', why({ ...weekly(0.1), at: null }), [null, 'reading_undated']);
t('AC5 a window the plan has but its reading lacks', why({ ...weekly(0.1), none: [] }), [null, 'window_unread']);

// --- a window that has just reset, or just begun -----------------------------------------------------
t('a window reset since a recent reading counts as unused', [why(weekly(0.9, -60_000)), price(weekly(0.9, -60_000)).windows.seven_day.resets_at], [[0, null], null]);
t('... but not since a reading too old to use', why({ ...weekly(0.9, -60_000), at: NOW - 5 * H }), [null, 'reading_too_old']);
t('a window one minute old is projected as if an hour old', price(weekly(0.1, MID, { five_hour: win(0.02, 5 * H - 60_000) })).windows.five_hour.projected, 0.1197);

// --- AC6 -------------------------------------------------------------------------------------------
t('AC6 of two plans that can run one model, the mostly unused one is cheaper', [price(weekly(0.05)).share, price(weekly(0.95)).share], [0, 1]);

// --- Codex readings ----------------------------------------------------------------------------------
const cx = (over) => ({ five_hour: null, seven_day: { used: 30, resetsAt: (NOW + MID) / 1000, limited: false }, at: NOW, none: ['five_hour'], plan: 'pro', ...over });
t('a Codex reading prices as the same Claude one does', price(codexAllowance(cx())), price(weekly(0.3)));
t('a Codex window past its reset counts as unused', price(codexAllowance(cx({ none: [] }))).windows.five_hour.used, 0);
t('a Codex window at its limit below 100% is priced as used up', price(codexAllowance(cx({ seven_day: { used: 10, resetsAt: (NOW + MID) / 1000, limited: true } }))).share, 1);
t('no Codex reading is no price', why(codexAllowance({ five_hour: null, seven_day: null, at: null, none: [] })), [null, 'no_reading']);

// --- the settings ------------------------------------------------------------------------------------
t('the settings start at Auto Model Router\'s defaults', allowanceSettings(), { reserve: 0.65, band: 0.15, late_reserve: 0.85, late_hours: 36, max_reading_age_hours: 4, min_elapsed_hours: 1 });
t('one given is used, the rest at their defaults', price(weekly(0.2), allowanceSettings({ reserve: 0.4 })).share, 1);
for (const [name, s] of [['an unknown setting', { reserv: 0.5 }], ['a share over 1', { late_reserve: 1.1 }], ['a band wider than the reserve', { band: 0.7 }],
  ['a late line below the usual one', { late_reserve: 0.5 }], ['a band of 0', { band: 0 }], ['text', { late_hours: '36' }], ['null', null]]) t(`refused: ${name}`, allowanceSettings(s), null);

// --- through the router's snapshot --------------------------------------------------------------------
const EVIDENCE = { verified_at: '2026-12-01T00:00:00.000Z', expires_at: '2026-12-10T00:00:00.000Z' };
const cand = (over) => ({ provider: 'claude', model: 'claude-opus-5-5', harness: 'claude-code', effort: 'high', tools: ['bash'], data_handling: 'no-training', evidence: EVIDENCE, ...over });
const block = { requirements: { harnesses: ['claude-code'], tools: ['bash'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [cand(), cand({ model: 'claude-sonnet-5-5' }), cand({ provider: 'codex', model: 'gpt-6.1-sol' }), cand({ provider: 'opencode-go', model: 'glm-5' })] };
const [OPUS, , SOL, GLM] = checkPolicy(block).policy.candidates.map((c) => c.route);
const loaded = checkPolicy(block);
const snap = (r, policy = loaded) => takeSnapshot(policy, { now: NOW, rows: [], readings: { claude: () => r, codex: () => ({ reading: cx(), until: null }) } });
const priced = (s, route) => { const p = s.provenance[route].allowance_price; return [p.share, p.window, p.why]; };
const cheap = snap(weekly(0.05)), dear = snap(weekly(0.6));
t('the snapshot records each route\'s price beside its reading', [priced(dear, OPUS), priced(dear, SOL)], [[1, 'seven_day', null], [0.6667, 'seven_day', null]]);
t('an endpoint route\'s price is unknown with the reason, never zero', priced(dear, GLM), [null, null, 'endpoint_plan']);
{
  const local = checkPolicy({ ...block, candidates: [cand({ provider: 'local', model: 'open-coder' })] });
  t('a local route has no plan, so its price is unknown as its own reason', priced(snap(null, local), local.policy.candidates[0].route), [null, null, 'local_route']);
}
t('a route with no login here to run on has no price', priced(snap({ missing: 'not signed in' }), OPUS), [null, null, 'no_login']);
t('the policy\'s own settings price it', priced(snap(weekly(0.05), checkPolicy({ ...block, allowance: { reserve: 0.1, band: 0.05 } })), OPUS), [1, 'seven_day', null]);
t('a policy whose allowance settings are not sound is invalid', checkPolicy({ ...block, allowance: { band: 2 } }).invalid, 'allowance');
t('a policy with none given takes the defaults', loaded.policy.allowance, { ...ALLOWANCE_DEFAULTS });

// --- AC7 -------------------------------------------------------------------------------------------
const picks = (s) => { const { eligibility, control, jev } = recommend({ policy: loaded, snapshot: s, fallback: OPUS, work: 'build' }); return { eligibility, control, jev }; };
t('AC7 a dear plan and a free one get the same eligibility and recommendations', picks(dear), picks(cheap));
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const passLoads = importClosure('desk/bin/pass.mjs', (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : ''));
const inPass = (names) => names.filter((n) => passLoads.includes(`desk/bin/${n}`));
const STARTS = ['pass/start-local.mjs', 'pass/start-cloud.mjs', 'pass/start-basefix.mjs', 'usage-pace.mjs'];
t('AC7 a pass loads its worker starts and usage holds', inPass(STARTS), STARTS);
t('AC7 and nothing a pass loads, at any depth, loads the shadow router or a price', inPass(['model-router.mjs', 'allowance-price.mjs']), []);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
