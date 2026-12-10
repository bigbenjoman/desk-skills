// Each shipped ticket's use of the usage limits, per account and window, at calibrated weights, and the
// band-standardised trend of it, for the local Trends page. These stay on this computer: only the local
// Levers writers render them (tests/test_levers_page.mjs holds any render meant for sharing to leaving them out).
//
//   weights      the bench's per-model, per-token-type weights (the quota calibration runner's weights file,
//                usage-files.mjs weightsPath, in weekly points per million tokens), the account's own login's newest fit, else the newest of any
//                login's: they give each model and token type its share, and the calibration below its scale
//   readings     the 5-hour and 7-day readings the usage ledger's lines hold (usage-ledger.mjs `windows`, at
//                each session's start and end), grouped by the account the line's login spends
//   spans        each pair of an account's consecutive readings in one window, with the local requests made
//                on the account between them (localRequests: every Claude login's transcripts, the usage
//                probe's left out). Only the requests of one mode make a span: headless (`claude -p`) or
//                interactive; a pair with both, or none, or a model or token type the weights do not
//                measure, makes none
//   calibration  per account, mode and window, the points one weighted unit moves the reading, a least
//                squares fit through zero over the spans, with its 90% interval; under MIN_SPANS spans it is
//                "not enough data". A span ending at a full window rose less than its use: the fit is then
//                flagged a lower bound
//   per ticket   each of its ledger lines (escalations, failed attempts and cloud sessions included), at its
//                account's headless calibration; a cloud ticket with no captured cloud line is "incomplete"
//   unexplained  a day's rise in an account's weekly reading less what the day's local requests explain:
//                the outside or cloud share; a week's is set against the captured cloud lines' use
//   trend        each week's shipped tickets' weekly points, raw and standardised to the whole recorded
//                period's mix of ticket bands (their Jira Size)
// A figure with nothing behind it is null with the reason, never 0.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SAME_WINDOW_S } from './bench-quota.mjs';
import { addRequestTokens, isSubagentFile, requestOf, sessionOfFile, transcriptCaller, transcripts } from './cache-report.mjs';
import { addDays, weekStart } from './day-keys.mjs';
import { usageDir } from './usage-files.mjs';
import { TOKEN_KINDS } from './worker-cost.mjs';

export const MODES = Object.freeze(['headless', 'interactive']);
export const QUOTA_WINDOWS = Object.freeze(['five_hour', 'seven_day']);
export const BANDS = Object.freeze(['XS', 'S', 'M', 'L', 'XL']);
export const UNSIZED = 'unsized';
export const MIN_SPANS = 3;
// The 90% interval's half-width in standard errors.
export const Z90 = 1.645;
export const NOT_ENOUGH = 'not enough data';
export const INCOMPLETE = 'incomplete';
export const NO_WEIGHTS = 'no calibration on record: run the quota calibration runner on a login';
export const NO_CLOUD = 'no captured cloud use in the week';
export const CLOUD_UNWEIGHED = 'captured cloud use not weighed: a cloud session ran on more than one model and records only each one\'s total, or ran on a model with no weight';
export const NO_LOCAL = 'no local request read for this account';
export const CLOUD_NO_ACCOUNT = 'captured cloud use with no account: a cloud session\'s line names neither its login nor its account, so it cannot be put against any account';
const DAY_MS = 24 * 3_600_000;
const ms = (iso) => Date.parse(iso ?? '');
const round = (v, dp = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);

// ---- accounts and weights -----------------------------------------------------------------------------
// The account a ledger line's login spends (logins.mjs loginAccount's key): the line's own, else its
// login's (`accountOfLogin(name)`), else the login standing as its own account.  -> { key, label }
export function lineAccount(l, accountOfLogin = () => null) {
  const e = typeof l?.account === 'string' && l.account.trim() ? l.account.trim().toLowerCase() : null;
  if (e) return { key: e, label: e };
  const name = l?.login ?? 'default';
  const k = l?.login ? accountOfLogin(l.login) : null;
  return { key: k ?? `login:${name}`, label: k?.includes('@') ? k : `${name} (account unknown)` };
}

// The weights an account takes from the weights file's `logins`: its own logins' newest fit, else the
// newest fit on record.  `accountOfLogin(name)` gives a login's account key.  -> { models, login } | null
export function accountWeights(file, account, accountOfLogin = () => null) {
  const fits = Object.entries(file?.logins ?? {}).filter(([, f]) => f?.models && typeof f.models === 'object')
    .sort(([, a], [, b]) => String(b.fitted_at ?? '').localeCompare(String(a.fitted_at ?? '')));
  const own = fits.find(([name]) => accountOfLogin(name) === account) ?? fits[0];
  return own ? { models: own[1].models, login: own[0] } : null;
}

// Tokens by model ({ <model>: { input, output, cache_read, cache_write } }) in weighted units: each type's
// tokens in millions times its weight. A model or type with tokens and no weight is `missing`, its
// tokens left out.  -> { units, missing: ['<model> <type>'] }
export function weighted(byModel, models) {
  let units = 0;
  const missing = [];
  for (const [m, t] of Object.entries(byModel ?? {})) {
    for (const k of TOKEN_KINDS) {
      const n = Number(t?.[k]) || 0;
      if (!n) continue;
      const w = models?.[m]?.[k];
      if (Number.isFinite(w)) units += (n / 1e6) * w;
      else missing.push(`${m} ${k}`);
    }
  }
  return { units, missing };
}

// A ledger line's tokens by model and kind: its `model_tokens`, else its `models` where they are split by
// kind, else its tokens under its model where it ran on that one alone; null where no split was recorded.
const byKind = (m) => (m && typeof m === 'object' && Object.keys(m).length && Object.values(m).every((t) => t && typeof t === 'object') ? m : null);
const lineModels = (l) => byKind(l?.model_tokens) ?? byKind(l?.models)
  ?? (l?.tokens && l.model && Object.keys(l.models ?? {}).every((m) => m === l.model) ? { [l.model]: l.tokens } : null);
// A cloud line naming neither an account nor a login: one no account can be found for.
const cloudUnowned = (l) => l?.location === 'cloud' && !(typeof l.account === 'string' && l.account.trim()) && !l.login;
// The account key a ticket's figures put such lines under.
export const UNOWNED = 'cloud:no account';

// ---- readings and spans -------------------------------------------------------------------------------
// Each account's readings from ledger lines (a local session's `windows` at its start and end), in time
// order, one per time.  -> Map(account key -> [{ at, five_hour: { used, resetsAt }, seven_day }])
export function readingsOf(lines, accountOfLogin) {
  const out = new Map();
  for (const l of lines ?? []) {
    if (l?.location === 'cloud') continue;
    const a = lineAccount(l, accountOfLogin).key;
    for (const [w, at] of [[l?.windows?.start, ms(l?.started_at)], [l?.windows?.end, ms(l?.ended_at ?? l?.at)]]) {
      if (!w || !Number.isFinite(at)) continue;
      const r = { at };
      for (const k of QUOTA_WINDOWS) if (Number.isFinite(w[k]?.utilization) && Number.isFinite(w[k]?.resetsAt)) r[k] = { used: w[k].utilization * 100, resetsAt: w[k].resetsAt };
      if (!r.five_hour && !r.seven_day) continue;
      if (!out.has(a)) out.set(a, []);
      out.get(a).push(r);
    }
  }
  for (const [a, rs] of out) out.set(a, [...new Map(rs.sort((x, y) => x.at - y.at).map((r) => [r.at, r])).values()]);
  return out;
}

// The pairs of an account's consecutive readings of `window` in one window instance.  -> [{ a, b }]
function pairsOf(readings, window) {
  const rs = readings.filter((r) => r[window]);
  const out = [];
  for (let i = 1; i < rs.length; i++) {
    const a = rs[i - 1], b = rs[i];
    if (Math.abs(a[window].resetsAt - b[window].resetsAt) <= SAME_WINDOW_S && b.at > a.at) out.push({ a, b });
  }
  return out;
}

// Each account's spans in `window`: a pair of readings with the account's requests between them, all of
// one mode, in weighted units at the account's weights (`weightsOf(account)`).  `requests` are
// [{ at, account, mode, model, tokens }].  -> { spans: [{ account, mode, window, from, to, rise, units,
// full }], skipped: { mixed, idle, unweighted } }
export function spansOf({ readings, requests, window, weightsOf }) {
  const spans = [], skipped = { mixed: 0, idle: 0, unweighted: 0 };
  const byAccount = new Map();
  for (const r of requests ?? []) { if (!byAccount.has(r.account)) byAccount.set(r.account, []); byAccount.get(r.account).push(r); }
  for (const [account, rs] of readings) {
    const reqs = (byAccount.get(account) ?? []).sort((x, y) => x.at - y.at);
    const models = weightsOf(account)?.models;
    for (const { a, b } of pairsOf(rs, window)) {
      const inside = reqs.filter((q) => q.at > a.at && q.at <= b.at);
      const modes = new Set(inside.map((q) => q.mode));
      if (!inside.length) { skipped.idle += 1; continue; }
      if (modes.size > 1) { skipped.mixed += 1; continue; }
      const w = weighted(byModelOf(inside), models);
      if (!models || w.missing.length || !(w.units > 0)) { skipped.unweighted += 1; continue; }
      spans.push({ account, mode: [...modes][0], window, from: a.at, to: b.at, rise: b[window].used - a[window].used, units: w.units, full: b[window].used >= 100 });
    }
  }
  return { spans, skipped };
}

const byModelOf = (reqs) => {
  const out = {};
  for (const q of reqs) {
    out[q.model] ??= Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0]));
    for (const k of TOKEN_KINDS) out[q.model][k] += Number(q.tokens?.[k]) || 0;
  }
  return out;
};

// ---- the calibration ----------------------------------------------------------------------------------
// One account, mode and window's fit over its spans: the points one weighted unit moves the reading, a
// least squares line through zero, with its 90% interval. The readings move in whole points, so each
// span's error is taken as at least a step's rounding (1/12 of a point squared).
//   -> { spans, readings, from, to, lower_bound, k, lo, hi } | { spans, readings, reason }
export function fitSpans(spans) {
  const readings = new Set(spans.flatMap((s) => [s.from, s.to])).size;
  const base = { spans: spans.length, readings, from: spans.length ? new Date(Math.min(...spans.map((s) => s.from))).toISOString() : null,
    to: spans.length ? new Date(Math.max(...spans.map((s) => s.to))).toISOString() : null, lower_bound: spans.some((s) => s.full) };
  const sxx = spans.reduce((n, s) => n + s.units ** 2, 0);
  if (spans.length < MIN_SPANS || !(sxx > 0)) return { ...base, k: null, lo: null, hi: null, reason: NOT_ENOUGH };
  const k = spans.reduce((n, s) => n + s.units * s.rise, 0) / sxx;
  const rss = spans.reduce((n, s) => n + (s.rise - k * s.units) ** 2, 0);
  const se = Math.sqrt(Math.max(rss / (spans.length - 1), 1 / 12) / sxx);
  return { ...base, k: round(k, 4), lo: round(Math.max(0, k - Z90 * se), 4), hi: round(k + Z90 * se, 4) };
}

// The calibration of every account with readings, per mode and window.
//   -> { <account>: { label, weights_from, <mode>: { <window>: fitSpans' } } }
export function calibrate({ readings, requests, weightsOf, labels = new Map() }) {
  const out = {};
  for (const account of readings.keys()) {
    out[account] = { label: labels.get(account) ?? account, weights_from: weightsOf(account)?.login ?? null };
    for (const mode of MODES) out[account][mode] = {};
  }
  for (const window of QUOTA_WINDOWS) {
    const { spans } = spansOf({ readings, requests, window, weightsOf });
    for (const account of readings.keys()) for (const mode of MODES) out[account][mode][window] = fitSpans(spans.filter((s) => s.account === account && s.mode === mode));
  }
  return out;
}

// ---- per ticket ---------------------------------------------------------------------------------------
// Units at a fit: the points, with the interval's ends.  -> { points, lo, hi } | null
const atFit = (units, fit) => (fit?.k == null ? null : { points: units * fit.k, lo: units * fit.lo, hi: units * fit.hi });

// Each shipped ticket's use of each account's limits per window, from its ledger lines at its account's
// headless calibration. `shipped` is [{ slug, repo, key, merged_at, band, cloud }]: a ledger line's `repo`
// is its repo's slug.  -> [{ repo, key, merged_at, band, state: ok | incomplete, sessions, escalated,
// stopped, unknown, missing, accounts: { <account>: { <window>: { points, lo, hi } | { reason } } },
// total: { <window>: { points, lo, hi } | null } }]
export function ticketUse({ lines, shipped, calibration, weightsOf, accountOfLogin }) {
  const bySlugKey = new Map();
  for (const l of lines ?? []) { const k = `${l.repo}\0${l.ticket}`; if (!bySlugKey.has(k)) bySlugKey.set(k, []); bySlugKey.get(k).push(l); }
  return shipped.map((s) => {
    const mine = bySlugKey.get(`${s.slug}\0${s.key}`) ?? [];
    const accounts = {}, missing = new Set();
    let unknown = 0, unowned = 0;
    const sums = new Map();
    for (const l of mine) {
      const byModel = lineModels(l);
      if (!byModel) { unknown += 1; continue; }
      if (cloudUnowned(l)) { unowned += 1; continue; }
      const a = lineAccount(l, accountOfLogin).key;
      const w = weighted(byModel, weightsOf(a)?.models);
      for (const m of w.missing) missing.add(m);
      sums.set(a, (sums.get(a) ?? 0) + w.units);
    }
    const total = Object.fromEntries(QUOTA_WINDOWS.map((w) => [w, sums.size ? { points: 0, lo: 0, hi: 0 } : null]));
    for (const [a, units] of sums) {
      accounts[a] = {};
      for (const window of QUOTA_WINDOWS) {
        const fit = calibration[a]?.headless?.[window];
        const v = weightsOf(a) ? atFit(units, fit) : null;
        accounts[a][window] = v ? { points: round(v.points), lo: round(v.lo), hi: round(v.hi) } : { reason: weightsOf(a) ? fit?.reason ?? NOT_ENOUGH : NO_WEIGHTS };
        if (!v) total[window] = null;
        else if (total[window]) for (const k of ['points', 'lo', 'hi']) total[window][k] += v[k];
      }
    }
    // A cloud session no account can be found for leaves the ticket's total unknown, said as its own reason.
    if (unowned) {
      accounts[UNOWNED] = Object.fromEntries(QUOTA_WINDOWS.map((w) => [w, { reason: CLOUD_NO_ACCOUNT }]));
      for (const w of QUOTA_WINDOWS) total[w] = null;
    }
    for (const w of QUOTA_WINDOWS) if (total[w]) for (const k of ['points', 'lo', 'hi']) total[w][k] = round(total[w][k]);
    const capturedCloud = mine.some((l) => l.location === 'cloud');
    const state = s.cloud && !capturedCloud ? INCOMPLETE : 'ok';
    return {
      repo: s.repo, key: s.key, merged_at: s.merged_at, band: s.band ?? UNSIZED, state, sessions: mine.length,
      escalated: mine.filter((l) => l.escalated).length, stopped: mine.filter((l) => l.stopped_mid).length, unknown, missing: [...missing].sort(),
      accounts, total: state === INCOMPLETE ? Object.fromEntries(QUOTA_WINDOWS.map((w) => [w, null])) : total,
    };
  });
}

// ---- the unexplained share ----------------------------------------------------------------------------
// Each account's days: the weekly reading's rise over its pairs of readings ending that day, what the
// local requests between them explain at the mode's calibration, and the rest, the outside or cloud
// share, as a range over the calibration's interval.  -> [{ account, day, movement, explained: { points,
// lo, hi }, unexplained: { points, lo, hi }, share } | { account, day, movement, reason }]
export function unexplainedDays({ readings, requests, calibration, weightsOf }) {
  const out = [];
  const byAccount = new Map();
  for (const r of requests ?? []) { if (!byAccount.has(r.account)) byAccount.set(r.account, []); byAccount.get(r.account).push(r); }
  for (const [account, rs] of readings) {
    const days = new Map();
    const reqs = byAccount.get(account) ?? [];
    const read = byAccount.has(account);
    for (const { a, b } of pairsOf(rs, 'seven_day')) {
      const d = days.get(dayOf(b.at)) ?? { movement: 0, units: { headless: 0, interactive: 0 }, missing: false };
      days.set(dayOf(b.at), d);
      d.movement += Math.max(0, b.seven_day.used - a.seven_day.used);
      for (const mode of MODES) {
        const w = weighted(byModelOf(reqs.filter((q) => q.mode === mode && q.at > a.at && q.at <= b.at)), weightsOf(account)?.models);
        if (w.missing.length) d.missing = true;
        d.units[mode] += w.units;
      }
    }
    for (const [day, d] of [...days].sort(([x], [y]) => x.localeCompare(y))) {
      const ex = MODES.map((m) => (d.units[m] ? atFit(d.units[m], calibration[account]?.[m]?.seven_day) : { points: 0, lo: 0, hi: 0 }));
      if (!weightsOf(account) || !read || d.missing || ex.some((x) => !x)) {
        const why = MODES.map((m) => calibration[account]?.[m]?.seven_day?.reason).find((r) => r && r !== NOT_ENOUGH) ?? NOT_ENOUGH;
        out.push({ account, day, movement: round(d.movement), reason: !weightsOf(account) ? NO_WEIGHTS : !read ? NO_LOCAL : why });
        continue;
      }
      const explained = { points: ex.reduce((n, x) => n + x.points, 0), lo: ex.reduce((n, x) => n + x.lo, 0), hi: ex.reduce((n, x) => n + x.hi, 0) };
      const un = { points: Math.max(0, d.movement - explained.points), lo: Math.max(0, d.movement - explained.hi), hi: Math.max(0, d.movement - explained.lo) };
      out.push({ account, day, movement: round(d.movement), explained: { points: round(explained.points), lo: round(explained.lo), hi: round(explained.hi) },
        unexplained: { points: round(un.points), lo: round(un.lo), hi: round(un.hi) }, share: d.movement > 0 ? round(un.points / d.movement) : null });
    }
  }
  return out;
}

// Each account's weeks: the unexplained rise in its weekly reading against the use its captured cloud
// lines (a ledger line at location cloud) show at its headless calibration. They match when their ranges
// over the calibration's interval meet. A week with a captured cloud line it cannot weigh whole (a cloud
// session's `models` are one total per model, so one on several models has no split by kind) gives a
// reason, never a match on part of its use.  -> [{ account, week, unexplained, cloud, match: true | false } |
// { account, week, unexplained, reason }]
export function cloudMatch({ days, lines, calibration, weightsOf, accountOfLogin }) {
  const weeks = new Map();
  for (const d of days) {
    if (!d.unexplained) continue;
    const k = `${d.account}\0${weekStart(d.day)}`;
    const w = weeks.get(k) ?? { account: d.account, week: weekStart(d.day), points: 0, lo: 0, hi: 0, cloud: 0, unweighed: 0 };
    weeks.set(k, w);
    for (const f of ['points', 'lo', 'hi']) w[f] += d.unexplained[f];
  }
  // The weeks holding a captured cloud line no account can be found for: any account's use in them may be
  // that line's, so none of them reads as matched, or as having no cloud use.
  const unowned = new Set();
  for (const l of lines ?? []) {
    if (l?.location !== 'cloud') continue;
    if (cloudUnowned(l)) { unowned.add(weekStart(dayOf(ms(l.ended_at ?? l.at)))); continue; }
    const a = lineAccount(l, accountOfLogin).key;
    const w = weeks.get(`${a}\0${weekStart(dayOf(ms(l.ended_at ?? l.at)))}`);
    if (!w) continue;
    const byModel = lineModels(l);
    const u = byModel ? weighted(byModel, weightsOf(a)?.models) : null;
    if (!u || u.missing.length) w.unweighed += 1;
    else w.cloud += u.units;
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week) || a.account.localeCompare(b.account)).map((w) => {
    const unexplained = { points: round(w.points), lo: round(w.lo), hi: round(w.hi) };
    if (unowned.has(w.week)) return { account: w.account, week: w.week, unexplained, reason: CLOUD_NO_ACCOUNT };
    if (w.unweighed) return { account: w.account, week: w.week, unexplained, reason: CLOUD_UNWEIGHED };
    if (!w.cloud) return { account: w.account, week: w.week, unexplained, reason: NO_CLOUD };
    const c = atFit(w.cloud, calibration[w.account]?.headless?.seven_day);
    if (!c) return { account: w.account, week: w.week, unexplained, reason: NOT_ENOUGH };
    const cloud = { points: round(c.points), lo: round(c.lo), hi: round(c.hi) };
    return { account: w.account, week: w.week, unexplained, cloud, match: cloud.lo <= unexplained.hi && unexplained.lo <= cloud.hi };
  });
}

// ---- the band-standardised trend ----------------------------------------------------------------------
// Each week's shipped tickets' weekly points (a ticket with no figure left out): their mean (raw), and
// the mean of each band's mean weighted by the band's share of every ticket in the series (standardised),
// so a week whose tickets differ from the others only in their mix of bands reads the same. A week
// missing a band takes the shares of those it has, named in `missing`.
//   -> { mix: { <band>: share }, weeks: [{ week, n, raw, standardised, missing: [band] }] }
export function bandTrend(tickets) {
  const rows = tickets.filter((t) => t.total?.seven_day?.points != null && Number.isFinite(ms(t.merged_at)));
  const mix = {};
  for (const r of rows) mix[r.band] = (mix[r.band] ?? 0) + 1 / rows.length;
  const byWeek = new Map();
  for (const r of rows) { const w = weekStart(dayOf(ms(r.merged_at))); if (!byWeek.has(w)) byWeek.set(w, []); byWeek.get(w).push(r); }
  const mean = (xs) => xs.reduce((n, x) => n + x, 0) / xs.length;
  const weeks = [...byWeek].sort(([a], [b]) => a.localeCompare(b)).map(([week, rs]) => {
    const bands = Object.keys(mix).filter((b) => rs.some((r) => r.band === b));
    const share = bands.reduce((n, b) => n + mix[b], 0);
    const standardised = bands.reduce((n, b) => n + mix[b] * mean(rs.filter((r) => r.band === b).map((r) => r.total.seven_day.points)), 0) / share;
    return { week, n: rs.length, raw: round(mean(rs.map((r) => r.total.seven_day.points))), standardised: round(standardised), missing: Object.keys(mix).filter((b) => !bands.includes(b)).sort() };
  });
  return { mix: Object.fromEntries(Object.entries(mix).map(([b, s]) => [b, round(s, 3)])), weeks };
}

// ---- reading what is on this computer -----------------------------------------------------------------
const MINUTE_MS = 60_000;
// localRequests' cache, beside the weights file.
export const requestsCachePath = (dir = usageDir()) => join(dir, 'quota-requests.json');
// One transcript's requests, once each by request id (its largest output kept), summed by minute and
// model: { session, caller, buckets: { <minute ms>: { <model>: tokens } } }.
function readTranscript(file, worktrees) {
  const lines = readFileSync(file, 'utf8').split('\n').flatMap((s) => { try { return s.trim() ? [JSON.parse(s)] : []; } catch { return []; } });
  const seen = new Map();
  for (const d of lines) {
    const r = requestOf(d);
    if (!r || !Number.isFinite(r.at) || !r.model) continue;
    const key = r.id ?? `line-${seen.size}`;
    const had = seen.get(key);
    if (had) had.output = Math.max(had.output, r.output);
    else seen.set(key, { ...r });
  }
  const buckets = {};
  for (const r of seen.values()) {
    const m = Math.floor(r.at / MINUTE_MS) * MINUTE_MS;
    buckets[m] ??= {};
    addRequestTokens(buckets[m][r.model] ??= Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0])), r);
  }
  return { session: sessionOfFile(file), caller: isSubagentFile(file) ? null : transcriptCaller(lines, worktrees), buckets };
}

// Every local request on `logins` ([{ dir, account }], account the loginAccount key) since `from`, from
// their transcripts, by minute and model, each at its minute's middle: headless for a `claude -p`
// session, interactive for an interactive one, a subagent's its session's. The usage probe's, tiny and
// on a model no calibration weighs, are left out. A transcript is read again only once its size or time
// has changed since `cache` ({ files: { <path>: { mtimeMs, size, session, caller, buckets } } }, updated
// in place); new reads stop once `budgetMs` has passed, the rest `pending` for the next build.
//   -> { requests: [{ at, account, mode, model, tokens }], files, pending }
export function localRequests({ logins, from, worktrees = [], cache = { files: {} }, budgetMs = 30_000, clock = Date.now }) {
  const start = clock(), keep = {}, out = [];
  let files = 0, pending = 0;
  for (const l of logins) {
    const mine = transcripts(join(l.dir, 'projects')).flatMap((f) => { try { const s = statSync(f); return s.mtimeMs >= from ? [{ f, s }] : []; } catch { return []; } })
      .sort((a, b) => Number(isSubagentFile(a.f)) - Number(isSubagentFile(b.f)));
    const read = [];
    for (const { f, s } of mine) {
      files += 1;
      let e = cache.files?.[f];
      if (!e || e.mtimeMs !== s.mtimeMs || e.size !== s.size) {
        if (clock() - start > budgetMs) { pending += 1; continue; }
        try { e = { mtimeMs: s.mtimeMs, size: s.size, ...readTranscript(f, worktrees) }; } catch { continue; }
      }
      keep[f] = e;
      read.push(e);
    }
    const callers = new Map(read.filter((e) => e.caller).map((e) => [e.session, e.caller]));
    for (const e of read) {
      const caller = e.caller ?? callers.get(e.session) ?? 'other';
      if (caller === 'usage probe') continue;
      const mode = caller === 'interactive' ? 'interactive' : 'headless';
      for (const [m, byModel] of Object.entries(e.buckets)) {
        if (Number(m) + MINUTE_MS < from) continue;
        for (const [model, tokens] of Object.entries(byModel)) out.push({ at: Number(m) + MINUTE_MS / 2, account: l.account, mode, model, tokens });
      }
    }
  }
  cache.files = keep;
  return { requests: out, files, pending };
}

// Everything the cards show, from the usage ledger's `lines`, the local `requests`, the weights file
// `weights` and the `shipped` tickets, as of `now`: the calibration over the last `days`, each shipped
// ticket's use, the trend over the whole recorded period, and the unexplained share by day and week.
// With transcripts still `pending` (localRequests'), a span cannot be told headless or interactive, so
// every fit reads READING until they are all read.
export const CALIBRATION_DAYS = 14;
export const READING = 'transcripts still being read: the figures follow once every one is';
export function quotaFigures({ lines, requests, weights, shipped, accountOfLogin = () => null, now = Date.now(), days = CALIBRATION_DAYS, pending = 0 }) {
  const from = now - days * DAY_MS;
  const all = readingsOf(lines, accountOfLogin);
  const recent = new Map([...all].map(([a, rs]) => [a, rs.filter((r) => r.at >= from && r.at <= now)]));
  const labels = new Map((lines ?? []).map((l) => { const a = lineAccount(l, accountOfLogin); return [a.key, a.label]; }));
  const cache = new Map();
  const weightsOf = (a) => { if (!cache.has(a)) cache.set(a, accountWeights(weights, a, accountOfLogin)); return cache.get(a); };
  const calibration = calibrate({ readings: recent, requests, weightsOf, labels });
  if (pending) for (const c of Object.values(calibration)) for (const m of MODES) for (const w of QUOTA_WINDOWS) c[m][w] = { ...c[m][w], k: null, lo: null, hi: null, reason: READING };
  const tickets = ticketUse({ lines, shipped, calibration, weightsOf, accountOfLogin });
  const daysOut = unexplainedDays({ readings: recent, requests, calibration, weightsOf });
  const lastDay = dayOf(now), firstDay = addDays(lastDay, -(days - 1));
  return {
    window_days: days, from: new Date(from).toISOString(), to: new Date(now).toISOString(), weights: !!Object.keys(weights?.logins ?? {}).length,
    calibration, tickets, trend: bandTrend(tickets),
    days: daysOut.filter((d) => d.day >= firstDay), weeks: cloudMatch({ days: daysOut, lines, calibration, weightsOf, accountOfLogin }),
    labels: Object.fromEntries(labels),
  };
}
