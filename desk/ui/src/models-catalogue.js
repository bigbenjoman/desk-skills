// What the Models screen says of the catalogue GET /api/models gives (desk-ui-models.mjs): which models a
// choice, a search and the filters keep, and each figure in words. Every score is the server's, and so is the
// order, but for a filter that leaves a model another best effort (rowsOf).
import { capital, counted, listed, plural } from './words.js';

// desk's own (desk/bin/config-schema.mjs EFFORTS, models-store.mjs effortAt), which the window cannot import;
// tests/test_desk_ui_models.mjs holds the two to the same answers.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_WORD = { xhigh: 'XHigh' };
export const effortName = (e) => (e == null ? 'No effort set' : EFFORT_WORD[e] ?? capital(e));
export const effortAt = (e) => (e == null ? EFFORTS.length + 1 : EFFORTS.includes(e) ? EFFORTS.indexOf(e) : EFFORTS.length);
export const byEffort = (a, b) => effortAt(a.effort) - effortAt(b.effort) || String(a.effort).localeCompare(String(b.effort));
export const nameAt = (m, e, join = ' · ') => (e?.effort == null ? m.release : `${m.release}${join}${effortName(e.effort)}`);

// ---- figures -----------------------------------------------------------------------------------------
export const round = (n) => String(Number(n.toFixed(1)));
export const indexText = (e) => (e?.coding_index == null ? 'No index' : round(e.coding_index));
// A cost in pounds, or null where nothing gives a rate for its currency.
export const poundsOf = (e, fx) => {
  if (e?.cost_micro == null) return null;
  const rate = e.currency === 'GBP' ? 1 : fx?.[e.currency]?.gbp;
  return rate ? (e.cost_micro / 1e6) * rate : null;
};
export const poundText = (n) => (n > 0 && n < 0.01 ? 'Under £0.01' : `£${n.toFixed(2)}`);
export function costText(e, fx) {
  if (e?.cost_micro == null) return 'No API price';
  const gbp = poundsOf(e, fx), mark = e.cost_caveat ? '*' : '';
  if (gbp == null) return `${(e.cost_micro / 1e6).toFixed(2)} ${e.currency}${mark}`;
  return `${poundText(gbp)}${mark}`;
}
export const timeText = (e) => (e?.time_s == null ? 'No time' : e.time_s >= 3600 ? `${(e.time_s / 3600).toFixed(1)} hours` : `${(e.time_s / 60).toFixed(1)} min`);
export const scoreText = (e) => (e?.score == null ? 'No score' : e.score.toFixed(1));
// The day alone, as scores are dated: a saved reading says no more of when it was taken.
export const dayText = (iso, month = 'long') => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month, year: 'numeric' });
export const readText = (iso) => `${dayText(iso, 'short')}, ${new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })} UTC`;
const DAY = 24 * 60 * 60 * 1000;
// Scores are saved readings, taken by hand, so a week is the age they are first called old at.
export const OLD_DAYS = 7;
// Counted in UTC days, as they are dated, so an age never disagrees with the day beside it.
export const daysOld = (iso, now) => Math.floor(now / DAY) - Math.floor(Date.parse(iso) / DAY);

// ---- what it runs on ---------------------------------------------------------------------------------
// An endpoint subscription has desk's own name for its kind (desk/bin/endpoint-subscriptions.mjs), as its plan
// and as its provider; tests/test_desk_ui_models.mjs holds these to it.
const ENDPOINT = { 'opencode-go': 'OpenCode Go', 'vercel-token-pass': 'Vercel Token Pass' };
export const PLAN = { claude: 'Claude plan', codex: 'Codex plan', ...ENDPOINT };
const PROVIDER = { anthropic: 'Anthropic', openai: 'OpenAI', ...ENDPOINT };
const HARNESS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
export const harnessName = (h) => (h == null ? null : HARNESS[h] ?? h);
export const providerName = (p) => PROVIDER[p] ?? p;
export const planLabel = (p) => `${PLAN[p.kind] ?? p.kind}${p.plan ? ` · ${p.plan}` : ''}`;
export const uniq =(xs) => [...new Set(xs)];
export const covering = (m) => (m.routes ?? []).filter((r) => r.covered);
// The routes its plan, a search and the filters go by: those that can be run where one can, so a model that can be
// never names a plan it cannot be run on.
const waysOf = (m) => { const all = m.routes ?? []; return m.runnable ? all.filter((r) => r.runnable) : all; };
// Whether route `r` is a way to run its model at `effort`: any is where none was asked for.
export const isAt = (r, effort) => effort == null || r.effort === effort;
const plansOn = (m) => waysOf(m).filter((r) => r.covered);
export const planNames = (m) => uniq(plansOn(m).flatMap((r) => r.plans.map((p) => PLAN[p.kind] ?? p.kind)));
const isRetired = (m) => m.lifecycle === 'retired';
export const availability = (m) => (m.prohibited ? 'Not allowed' : isRetired(m) ? 'Retired' : m.runnable ? 'You can run it' : covering(m).length ? 'Held' : 'No plan');
// What limits the routes a plan covers, in the words its row says it with: { id, word, note }. A price that moved is said
// of any route, since the ones billed by price are the ones no plan covers. A model that is no longer offered has nothing
// else worth saying.
export function limitsOf(m) {
  const ways = plansOn(m), every = (test) => ways.length > 0 && ways.every(test);
  if (isRetired(m)) return [{ id: 'retired', word: 'Retired', note: 'Match a replacement' }];
  if (every((r) => r.held.includes('not_listed'))) return [{ id: 'unlisted', word: 'Not listed', note: 'Match a replacement' }];
  const moved = (m.routes ?? []).map((r) => r.price_changed_at).filter(Boolean).sort().at(-1);
  return [
    every((r) => r.quota === 'unread') ? { id: 'unread', word: 'Quota unread', note: '' } : every((r) => ['stale', 'unread'].includes(r.quota)) ? { id: 'stale', word: 'Quota expired', note: '' } : null,
    moved ? { id: 'price', word: 'Price changed', note: dayText(moved, 'short') } : null,
  ].filter(Boolean);
}
export function runsOn(m, best) {
  if (m.prohibited || !covering(m).length) return { on: isRetired(m) && !m.prohibited ? 'No plan' : availability(m), note: '' };
  const own = uniq(plansOn(m).map((r) => harnessName(r.harness)));
  const note = !m.runnable ? (limitsOf(m).some((l) => ['retired', 'unlisted'].includes(l.id)) ? '' : 'Held by its source’s list') : best?.harness && !own.includes(harnessName(best.harness)) ? `Measured in ${harnessName(best.harness)}` : '';
  return { on: listed(planNames(m)), note };
}

// ---- eight agents on one Mac -------------------------------------------------------------------------
const gb = (n) => `${Math.round(n)} GB`;
// An agent's speed never rounds up, so one just short of the mark never reads as reaching it.
export const eachText = (l) => (l.tokens_per_second_each == null ? null : l.at_most ? `Under ${Math.floor(l.tokens_per_second_each) + 1}` : String(Math.floor(l.tokens_per_second_each)));
export function verdictOf(l, agents = 8) {
  if (l.verdict === 'passes') return { word: 'Passes', tone: 'good' };
  if (l.verdict === 'too_slow') return { word: 'Too slow', tone: 'warn' };
  if (l.verdict === 'too_big') return { word: 'Too big', tone: 'warn' };
  if (l.verdict === 'fast_no_score') return { word: 'Fast, no index', tone: 'plain' };
  if (l.total_tokens_per_second == null) return { word: 'Not tested', tone: 'plain' };
  if (l.tested_agents !== agents) return { word: `Not tested at ${agents}`, tone: 'plain' };
  // With its memory known, what a run lacks is its build, its context per agent or its source.
  return { word: l.weights_gb == null || l.context_gb == null ? 'Memory not known' : 'Details not given', tone: 'plain' };
}
// The Ranked view's short form: its verdict, and the figure behind it.
export function localBrief(m, l) {
  if (m.weights === 'closed') return { word: 'Closed', tone: 'none', note: '' };
  if (!l) return { word: m.weights === 'open' ? 'Not read' : 'Not known', tone: 'none', note: '' };
  const each = eachText(l);
  const note = l.verdict === 'too_big' ? gb(l.memory_gb) : each != null ? `${each} tokens/s${l.at_most ? '' : ' each'}` : l.memory_gb != null ? `Fits, ${gb(l.memory_gb)}` : '';
  return { ...verdictOf(l), note };
}
export const memoryText = (l, of) => (l.weights_gb == null ? 'Not known' : l.memory_gb > of ? `${gb(l.memory_gb)}, over ${of}` : `${gb(l.weights_gb)}${l.context_gb ? ` + ${gb(l.context_gb)} context` : ''} of ${of}`);
// The Mac a speed was measured on, where it is not one of `of` GB, as "a 512 GB Mac"; null where it is, or nothing says.
export const macText = (l, of) => (l.total_tokens_per_second == null || !l.host || l.host_gb === of ? null : l.host_gb ? `a ${l.host_gb} GB Mac` : l.host);

// Arena's score of a model and the range it is within, whole points as Arena's own page shows them, or null with none.
export const arenaText = (a) => (a ? { score: String(Math.round(a.score)), range: `${Math.round(a.low)}–${Math.round(a.high)}` } : null);

// ---- which models ------------------------------------------------------------------------------------
export const SCOPES = [['mine', 'Models you can run'], ['all', 'All measured models'], ['open', 'Open weights'], ['fits', 'Fits a 256 GB Mac'], ['pass', 'Runs 8 agents locally']];
export const SCOPE_SAID = { mine: '', all: '', open: ', open weights', fits: ', fits a 256 GB Mac', pass: ', runs 8 agents on a 256 GB Mac' };
const measured = (m) => m.efforts.some((e) => e.measured);
const IN_SCOPE = {
  mine: (m) => m.runnable, all: measured, open: (m) => m.weights === 'open',
  fits: (m, l) => l?.memory_gb != null && l.verdict !== 'too_big', pass: (m, l) => l?.verdict === 'passes',
};
export const inScope = (items, scope, local) => items.filter((m) => IN_SCOPE[scope](m, local.get(m.id)));
const mayRun = (m) => m.runnable && !m.prohibited && !isRetired(m);
// The best model and effort of `rows` (rowsOf) that can be run, with the routes `on` which it can: null where none can.
// It may be another effort than its row shows, where no route runs the best one. Of two alike, the first.
export function pickOf(rows) {
  let pick = null;
  for (const { m, efforts, ways } of rows) {
    if (!mayRun(m)) continue;
    for (const e of efforts) {
      if (e.exact == null || (pick && e.exact <= pick.e.exact)) continue;
      const on = ways.filter((r) => r.runnable && isAt(r, e.effort));
      if (on.length) pick = { m, e, on };
    }
  }
  return pick;
}

const NONE = 'Not known';
const FRESH = [`Read in the last ${OLD_DAYS} days`, 'Older'];
// The filter panel's fields. One of a route, or of an effort, is met only where a single route, or a single
// effort, meets every one chosen: a plan and a region on two different routes are not a way to run it.
export const FIELDS = [
  { id: 'state', label: 'Availability', of: (m) => [availability(m)] },
  { id: 'provider', label: 'Provider', route: (r) => [providerName(r.provider)] },
  { id: 'plan', label: 'Subscription', route: (r) => r.plans.map(planLabel) },
  { id: 'licence', label: 'Weight licence', of: (m) => [m.weights === 'closed' ? 'Closed weights' : m.weight_licence ?? NONE] },
  { id: 'effort', label: 'Effort', effort: (e) => [effortName(e.effort)] },
  { id: 'harness', label: 'Measured in', effort: (e) => [harnessName(e.harness) ?? NONE] },
  { id: 'tool', label: 'Capability', route: (r) => r.tools },
  { id: 'region', label: 'Region', route: (r) => [r.region ?? NONE] },
  { id: 'version', label: 'Benchmark version', effort: (e) => [e.version ?? NONE] },
  { id: 'fresh', label: 'Freshness', effort: (e, now) => [FRESH[daysOld(e.as_of, now) < OLD_DAYS ? 0 : 1]] },
];
const valuesOf = (f, m, now) => (f.of ? f.of(m) : f.route ? waysOf(m).flatMap(f.route) : m.efforts.filter((e) => e.measured).flatMap((e) => f.effort(e, now)));
export const optionsOf = (f, items, now) => uniq(items.flatMap((m) => valuesOf(f, m, now))).sort(f.id === 'effort' ? (a, b) => effortAt(a.toLowerCase()) - effortAt(b.toLowerCase()) : undefined);
export const activeFilters = (filters) => Object.entries(filters).filter(([, v]) => v !== '' && v != null);

// What a search reads of a model, worked out once for each model an answer holds.
const searched = new WeakMap();
const searchText = (m) => {
  if (!searched.has(m)) searched.set(m, [m.release, m.publisher, ...planNames(m), ...waysOf(m).map((r) => r.path)].join('\n').toLowerCase());
  return searched.get(m);
};
const largest = (a, b) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : b - a);
// The rows of `items` that the search and filters keep, in the order they came: each { m, best, efforts, ways }, the
// efforts best first and `ways` the routes that meet the filters. A filter on an effort leaves only the efforts that
// meet it, so a row is then its model's best among those, and the rows go by that one's exact score, as the shown one is rounded.
// One with none is last, and equal ones keep the order they came in.
export function rowsOf(items, { query = '', filters = {}, fx = {}, now = Date.now() } = {}) {
  const want = query.trim().toLowerCase();
  const on = new Map(activeFilters(filters));
  const max = on.has('max') ? Number(on.get('max')) : null;
  const chosen = FIELDS.filter((f) => on.has(f.id));
  const by = (kind) => chosen.filter((f) => f[kind]).map((f) => [f[kind], on.get(f.id)]);
  const [ofModel, ofRoute, ofEffort] = [by('of'), by('route'), by('effort')];
  const meets = (tests, x) => tests.every(([of, v]) => of(x, now).includes(v));
  const cut = ofEffort.length > 0 || max != null;
  const out = [];
  for (const m of items) {
    if (want && !searchText(m).includes(want)) continue;
    if (!meets(ofModel, m)) continue;
    const ways = ofRoute.length ? waysOf(m).filter((r) => meets(ofRoute, r)) : waysOf(m);
    if (ofRoute.length && !ways.length) continue;
    const efforts = cut ? m.efforts.filter((e) => e.measured && meets(ofEffort, e) && (max == null || (poundsOf(e, fx) ?? Infinity) <= max)) : m.efforts;
    if (cut && !efforts.length) continue;
    out.push({ m, best: efforts[0] ?? null, efforts, ways });
  }
  return cut ? out.sort((a, b) => largest(a.best.exact, b.best.exact)) : out;
}

// ---- the sentences -----------------------------------------------------------------------------------
const less = (a, b, what) => {
  const v = Math.round((1 - a / b) * 100);
  return v === 0 ? `the same ${what}` : `${Math.abs(v)}% ${v < 0 ? 'more' : 'less'} ${what}`;
};
// Why `best` was picked, against the highest coding index that can be run. An order that gives cost no weight says nothing of it.
export function pickWhy(best, items, weights) {
  const rows = items.filter(mayRun).flatMap((m) => m.efforts.filter((e) => e.score != null && waysOf(m).some((r) => r.runnable && isAt(r, e.effort))));
  if (!rows.length) return '';
  const tie = weights.cost ? 'cost_micro' : 'time_s';
  const top = rows.reduce((a, b) => (b.coding_index > a.coding_index || (b.coding_index === a.coding_index && b[tie] < a[tie]) ? b : a));
  const gap = Number((top.coding_index - best.coding_index).toFixed(1));
  if (gap === 0) return 'The top score of the models you can run.';
  return `${plural(gap, 'point')} below the top score of ${indexText(top)}, for ${weights.cost ? `${less(best.cost_micro, top.cost_micro, 'cost')} and ` : ''}${less(best.time_s, top.time_s, 'time')}.`;
}
// Said of a pick (pickOf) measured in another tool than any it can be run in, or '' where it was not.
export function measuredElsewhere({ e, on }) {
  const own = uniq(on.map((r) => harnessName(r.harness))), its = harnessName(e.harness);
  return its == null || own.includes(its) ? '' : `Measured in ${its}. Desk runs it in ${listed(own)}.`;
}
// What the first model whose highest effort costs much more than its best one gains by it.
export function effortWhy(items) {
  for (const m of items) {
    // A result with no effort set is neither a higher effort nor a lower one.
    const best = m.efforts[0], most = m.efforts.filter((e) => e.score != null && e.effort != null).sort(byEffort).at(-1);
    if (best?.score == null || best.effort == null || most === best || most.cost_micro < 2 * best.cost_micro) continue;
    const more = Number((most.coding_index - best.coding_index).toFixed(1));
    return `${m.release} at ${effortName(most.effort)} costs ${round(most.cost_micro / best.cost_micro)} times as much as at ${effortName(best.effort)}, for ${more > 0 ? plural(more, 'more point') : 'no more points'}.`;
  }
  return '';
}
// The local view's headline and the lines under it. `mine` is the best model that can be run now, { m, best }.
export function localSaid(items, mine, { agents, memory_gb }) {
  const passes = items.filter((m) => m.local.verdict === 'passes'), best = passes[0];
  const slow = best ? null : items.find((m) => m.local.verdict === 'too_slow' && m.coding_index != null);
  // Fast enough with no index to pass on, and faster than the one that passes where one does.
  const fast = items.filter((m) => m.local.verdict === 'fast_no_score' && (!best || m.local.tokens_per_second_each > best.local.tokens_per_second_each)).map((m) => m.release);
  const families = uniq(fast.map((name) => /^[A-Za-z]+/.exec(name)?.[0])), family = families.length === 1 && families[0] ? `${families[0]} ` : '';
  const head = !best ? 'No model passes yet' : passes.length === 1 ? `${best.release} is the only model that passes` : `${passes.length} models pass, ${best.release} with the best score`;
  const against = mine ? `, against ${indexText(mine.best)} for ${nameAt(mine.m, mine.best, ' at ')}` : '', mac = best && macText(best.local, memory_gb);
  return { head, why: [
    best && `It gives ${agents} agents about ${eachText(best.local)} tokens a second each${mac ? `, tested on ${mac}` : ''}. Its coding index is ${indexText(best)}${against}.`,
    slow && `${slow.release} scores ${indexText(slow)}${slow.local.memory_gb != null ? ` and fits in ${memory_gb} GB` : ''}, but is too slow for ${agents} agents.`,
    fast.length > 0 && `${fast.length === 1 ? `${fast[0]} is` : `${counted(fast.length)} ${family}models are`} ${best ? 'faster' : 'fast enough'} but ${fast.length === 1 ? 'has' : 'have'} no index.`,
  ].filter(Boolean).join(' ') };
}
// The sites a credit links to: the ones the shell opens (desk/shell/app.mjs CREDIT_SITES, held to these by
// models.test.jsx). Any other is credited in words alone.
export const CREDIT_SITES = ['arena.ai', 'artificialanalysis.ai', 'huggingface.co', 'llamaperf.com'];
// The page of a source that is one of many on github.com, by the name it is credited by.
const PAGES = { inferd: 'https://github.com/Incept5-AI/inferd' };
export const linkOf = (site, name) => (site === 'github.com' && Object.hasOwn(PAGES, name ?? '') ? PAGES[name] : site === 'github.com' || CREDIT_SITES.includes(site) ? `https://${site}/` : null);
// Whom to credit for figures: { name, site } once each.
export const creditsOf = (sources) => [...new Map(sources.filter((s) => s?.site).map((s) => [s.site, { name: s.attribution ?? s.site, site: s.site }])).values()];
