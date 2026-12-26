// OpenCode Go usage per subscription, in the shape a Claude or Codex reading takes (codex-usage.mjs):
// a 5-hour, 7-day and monthly window each { used (percent), resetsAt (epoch seconds), limited }, or null
// with no data, never 0%.
//
// The figures are the allowance ledger's (bench-quota.mjs): the dollars each bench run and live worker
// on the subscription's model recorded, in each rolling window, against that model's monthly limit in
// the plan table of its newest bench report, the windows being 20%, 50% and 100% of it. A ledger line
// is the subscription's whose key file its `keyFile` names; a line naming none was spent on the bench's
// own key (bench-providers.json), so it is that subscription's. A rolling window publishes no reset: a
// window resets when the oldest spend it counts ages out of it.
//
// The key is judged by OpenCode's usage endpoint, which answers 401 to a key that is not valid and 403
// to one with no Go subscription. A 200's body gives each window's status, percent used and reset
// (parseGoUsage), and where a check carries them they stand over the ledger's figures; it gives no
// email, plan or allowance, so the plan is still the row's (set by hand) or the plan table's, and a
// row's plan the newest report's plan table names sets the monthly limit. DESK_OPENCODE_USAGE_URL
// names another endpoint (a test's), as DESK_OPENCODE_MODELS_URL does for the model list.
//
// A limit OpenCode itself gave is kept as the subscription's hold (settleGoHold), and only a later answer
// of its own that shows no window at its limit ends it: not the reset time passing, not a failed read and
// not the ledger, which counts desk's spend alone. While a hold stands on failed reads the endpoint is
// asked again at growing waits (retry-wait.mjs), whichever pass or repo asks.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchGoKeyFile, readSubs, subscriptionsPath } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { GO, accountOf, fetchCode, numbered, planOf, readBearerKey, readKey } from './logins.mjs';
import { VERCEL_TOKEN_PASS, isEndpointKind } from './endpoint-subscriptions.mjs';
import { checkTokenPassKey, tokenPassGate } from './token-pass-usage.mjs';
import * as Logins from './logins.mjs';
import { GO_WINDOWS, endedAt, goPlanLimit, goUse, ledgerPath, readLedger, unknownWhy } from './bench-quota.mjs';
import { benchStanding, readResults, standingLimit } from './bench-gate.mjs';
import { loadPlans } from './bench-report.mjs';
import { asClaude } from './codex-usage.mjs';
import { retryWait, stillWaiting } from './retry-wait.mjs';
import { resetText } from './usage-limit.mjs';
import { usageDir } from './usage-files.mjs';
import { WINDOW_LABELS } from './usage-pace.mjs';

const HOUR_MS = 3_600_000;
const MONTH_MS = GO_WINDOWS.at(-1).hours * HOUR_MS;
// Each ledger window under the reading's name for it.
export const GO_READING_KEYS = Object.freeze({ '5-hour': 'five_hour', weekly: 'seven_day', monthly: 'monthly' });
export const GO_KEYS = Object.freeze(Object.values(GO_READING_KEYS));
const LONG = { five_hour: '5-hour', seven_day: '7-day', monthly: 'monthly' };
const lower = (s) => String(s ?? '').toLowerCase();

// The endpoint subscriptions of every kind in the table (endpoint-subscriptions.mjs), and the Go ones
// alone, numbered as `desk-env subscription list` numbers them, the bench's key included.
export const endpointSubscriptions = (path = subscriptionsPath()) =>
  numbered(readSubs(Logins, path)).filter((s) => isEndpointKind(s.tool));
export const goSubscriptions = (path = subscriptionsPath()) =>
  endpointSubscriptions(path).filter((s) => s.tool === GO);

// The ledger lines spent on subscription `sub`'s model with its key; `benchKey` is the bench's key file.
export function subscriptionLines(entries, sub, benchKey = benchGoKeyFile()) {
  const model = lower(sub.model);
  const bench = benchKey ? resolve(benchKey) : null;
  return entries.filter((e) => String(e.account ?? '').startsWith(`${GO}:`) && lower(String(e.account).slice(GO.length + 1)) === model
    && (e.keyFile ? resolve(e.keyFile) === sub.dir : bench === sub.dir));
}

// The plan table of the newest bench report that names one (loadPlans's shape).
export function newestPlans(rows = readResults(), plansOf = loadPlans) {
  const line = [...rows].reverse().find((r) => typeof r?.plans === 'string' && r.plans);
  return line ? plansOf(line.plans) : { ok: false, why: 'no bench report names a plan table' };
}

// The monthly limit of subscription `sub`'s model: its row's plan's, where the newest bench report's
// plan table names that plan, else as the bench gate reads it, from the plan table of the newest bench
// report that ran the model. A row with a plan and no model yet still takes its plan's limit (the plan
// row's own windows, as no entry serves a model it has not named).  -> { limit, plan } | { why }
export function subscriptionLimit(sub, { rows = null, plansOf = loadPlans } = {}) {
  const read = rows ?? readResults();
  const own = sub.plan ? goPlanLimit(newestPlans(read, plansOf), sub.plan, sub.model) : null;
  if (own) return own;
  if (!sub.model) return { why: 'it codes with no model yet' };
  const st = benchStanding(sub.model, read);
  if (!st.report) return { why: st.why };
  const { arm, ...limit } = standingLimit(sub.model, st, plansOf);
  return limit;
}

// One subscription's reading at `now` from the ledger's `entries`, its model's `limit` (subscriptionLimit)
// and its key `check` (checkGoKey), when one was made. With no line in the month it is no data (`at`
// null); a line whose spend was never recorded makes the windows unreadable (`why`), as it holds the bench.
// `hold` is the subscription's kept hold (readGoHold): unless `check` answers it (answersHold), it stands
// over the ledger and an older check, its window `held`, which no reset time lifts.
//   -> { five_hour, seven_day, monthly, at, none: [], why, account, plan, model, key, keyWhy }
export function goReading({ sub, entries, limit, check = null, hold = null, benchKey = benchGoKeyFile(), now = Date.now() }) {
  // Its plan is its row's, else the plan table's row that serves its model (bench-quota.mjs goLimit).
  const base = { five_hour: null, seven_day: null, monthly: null, at: null, none: [], why: null, account: accountOf(sub), plan: planOf(sub) ?? limit?.plan ?? null,
    model: sub.model ?? null, key: check?.state ?? null, keyWhy: check?.why ?? null };
  // OpenCode's own figures, where its usage response gave them, stand over the ledger's.
  const stands = hold && !answersHold(hold, check);
  if (check?.usage && !stands) {
    const at = check.at ?? now;
    // At its limit though its reset is already past as read: this computer's clock is ahead, and OpenCode's word stands.
    const windows = Object.entries(check.usage).map(([k, w]) => [k, w?.limited && w.resetsAt * 1000 <= at ? { ...w, held: true } : w]);
    return { ...base, ...Object.fromEntries(windows), at };
  }
  if (stands) return { ...base, ...check?.usage, [hold.window]: { used: 100, resetsAt: hold.resetsAt, limited: true, held: true }, at: Date.parse(hold.seen_at) || now };
  const mine = sub.model ? subscriptionLines(entries, sub, benchKey).filter((e) => now - endedAt(e) < MONTH_MS) : [];
  if (!mine.length) return base;
  const at = Math.max(...mine.map(endedAt));
  if (limit.why) return { ...base, at, why: `its allowance cannot be read: ${limit.why}` };
  const key = `${GO}:${sub.model}`;
  const use = goUse(mine.map((e) => ({ ...e, account: key })), { key }, limit.limit, now);
  if (use.unknown) return { ...base, at, why: unknownWhy(use.unknown) };
  const out = { ...base, at };
  for (const w of use.windows) {
    const spent = mine.filter((e) => e.allowance > 0 && now - endedAt(e) < w.hours * HOUR_MS);
    const oldest = spent.length ? Math.min(...spent.map(endedAt)) : null;
    out[GO_READING_KEYS[w.name]] = { used: w.pct, resetsAt: oldest == null ? null : Math.ceil((oldest + w.hours * HOUR_MS) / 1000),
      limited: w.pct >= 100, usd: w.used, size: w.size };
  }
  return out;
}

// Every Go subscription with its reading, held where the start gate holds it, or with `held` false what was
// used alone, for a record of use.  -> [{ login: sub, reading }]
export function goUsageBySubscription({ subs = goSubscriptions(), ledger = ledgerPath(), rows = null, plansOf = loadPlans, checks = {}, held = true, now = Date.now() } = {}) {
  const entries = readLedger(ledger);
  const read = rows ?? readResults();
  return subs.map((sub) => ({ login: sub, reading: goReading({ sub, entries, limit: subscriptionLimit(sub, { rows: read, plansOf }), check: checks[sub.name] ?? null, hold: held ? readGoHold(sub) : null, now }) }));
}

// OpenCode's usage response, checked field by field as tests/fixtures/opencode-go-usage.json records it:
// { usage: { rolling, weekly, monthly } }, each { status, percent, resetsAt (ISO) }. Its rolling window is
// Go's 5-hour one. A window it leaves out is null; anything else malformed reads as no usage at all, with
// why, rather than a guess.   -> { windows: { five_hour, seven_day, monthly } } | { why }
const GO_USAGE_WINDOWS = Object.freeze({ rolling: 'five_hour', weekly: 'seven_day', monthly: 'monthly' });
export function parseGoUsage(body) {
  const u = body?.usage;
  if (!u || typeof u !== 'object' || Array.isArray(u)) return { why: 'its usage response has no usage object' };
  const windows = { five_hour: null, seven_day: null, monthly: null };
  for (const [name, k] of Object.entries(GO_USAGE_WINDOWS)) {
    const w = u[name];
    if (w == null) continue;
    const at = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : NaN;
    if (typeof w.status !== 'string' || !w.status || !Number.isFinite(w.percent) || w.percent < 0 || !Number.isFinite(at)) {
      return { why: `its usage response's ${name} window is not { status, percent, resetsAt }` };
    }
    windows[k] = { used: w.percent, resetsAt: Math.ceil(at / 1000), status: w.status, limited: w.percent >= 100 || w.status !== 'ok' };
  }
  return { windows };
}

// Whether OpenCode takes the subscription's key: one GET of its usage endpoint with it, and on a 200 its
// windows as that response gives them (parseGoUsage), `usage` null with `usageWhy` where it cannot be read.
//   -> { state: 'accepted', usage, usageWhy, at } | { state: 'refused' | 'missing' | 'error', why }
export const GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';
export async function checkGoKey(sub, { fetch = globalThis.fetch, url = process.env.DESK_OPENCODE_USAGE_URL || GO_USAGE_URL, timeoutMs = 15000 } = {}) {
  const k = readBearerKey(sub.dir, sub.folder);
  if (k.why) return { state: 'missing', why: k.why };
  const { key } = k;
  let r;
  try { r = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { return { state: 'error', why: `OpenCode could not be reached: ${fetchCode(e)}` }; }
  if (r.status === 401) return { state: 'refused', why: 'OpenCode answered 401: the key is not valid' };
  if (r.status === 403) return { state: 'refused', why: 'OpenCode answered 403: the key has no Go subscription' };
  if (r.ok) {
    let body = null;
    try { body = typeof r.json === 'function' ? await r.json() : null; } catch { /* not JSON: no usage */ }
    const p = parseGoUsage(body);
    return { state: 'accepted', usage: p.windows ?? null, usageWhy: p.why ?? null, at: Date.now() };
  }
  return { state: 'error', why: `OpenCode answered HTTP ${r.status}` };
}

// A key check's monthly window, as bench-quota.mjs readGoMeter takes it.  -> { monthly, resetsAt } | { why }
export function meterOf(c) {
  if (c.state !== 'accepted') return { why: c.why };
  if (!c.usage?.monthly) return { why: c.usageWhy ?? 'its usage response has no monthly window' };
  return { monthly: c.usage.monthly.used, resetsAt: c.usage.monthly.resetsAt };
}

// ---- a limit OpenCode gave, kept until OpenCode says it is over ---------------------------------------
// <usage dir>/go-hold.<hash of its key file's path>.json, one a subscription, shared by every repo here:
//   { v, name, window, resetsAt (epoch seconds), seen_at, tries: failed reads since, tried_at, retry_at }
// With `ledger`, desk's own ledger gave it while OpenCode could not be read (readGoForStart): it ends once
// OpenCode takes the key again, which leaves the limit to its figures, or to the ledger where it gives none.
const holdPath = (sub) => join(usageDir(), `go-hold.${createHash('sha1').update(sub.dir).digest('hex')}.json`);
// A file that is there but cannot be read holds too, with no reset known.
export function readGoHold(sub) {
  const path = holdPath(sub);
  try {
    const h = JSON.parse(readFileSync(path, 'utf8'));
    if (h?.v === 1 && GO_KEYS.includes(h.window)) return h;
  } catch (e) { if (e.code === 'ENOENT') return null; }
  return { v: 1, name: sub.name, window: 'monthly', resetsAt: null, seen_at: null, tries: 0, tried_at: null, retry_at: null };
}
// The windows OpenCode's `usage` gives as at their limit.
const atLimit = (usage) => GO_KEYS.filter((k) => usage[k]?.limited);
// Whether `check` gives the window `hold` is on: any window, where the hold names none it saw, and for the
// ledger's own any accepted key.
const givesHeld = (hold, check) => (hold.ledger ? check?.state === 'accepted' : hold.seen_at ? !!check?.usage?.[hold.window] : GO_KEYS.some((k) => check?.usage?.[k]));
// Whether `check` is OpenCode's word on `hold`: it gives the held window, and was read no earlier than the
// hold was last set or tried.
const answersHold = (hold, check) => givesHeld(hold, check) && ![hold.seen_at, hold.tried_at].some((at) => Date.parse(at ?? '') > check.at);
// One that cannot be written still holds this pass; the next read settles it again.
function keepHold(sub, hold) {
  try { writeJsonAtomic(holdPath(sub), hold); } catch { /* as above */ }
  return hold;
}
// `hold` after one more failed read, its next one put off.
function putOff(sub, hold, { now, random }) {
  const tries = (Number(hold.tries) || 0) + 1;
  return keepHold(sub, { ...hold, tries, tried_at: new Date(now).toISOString(), retry_at: new Date(now + retryWait(tries, random)).toISOString() });
}
// Subscription `sub`'s hold after its key `check` (checkGoKey), kept: set by OpenCode's figures, ended once
// they give the held window with room (givesHeld), and otherwise left standing with its next read put off. A key refused or missing is its own reason to start nothing and leaves the
// hold as it was.   -> the hold, or null
export function settleGoHold(sub, check, { now = Date.now(), random = Math.random } = {}) {
  const usage = check?.usage ?? {};
  const kept = readGoHold(sub);
  const full = atLimit(usage);
  if (full.length) {
    const window = full.reduce((a, b) => (usage[b].resetsAt > usage[a].resetsAt ? b : a));
    return keepHold(sub, { v: 1, name: sub.name, window, resetsAt: usage[window].resetsAt, seen_at: new Date(check.at ?? now).toISOString(), tries: 0, tried_at: null, retry_at: null });
  }
  if (!kept || ['refused', 'missing'].includes(check?.state)) return kept;
  if (!givesHeld(kept, check)) return putOff(sub, kept, { now, random });
  try { rmSync(holdPath(sub), { force: true }); } catch { /* the next read ends it again */ }
  return null;
}
// When the held subscription named `name` may next be read (ms), or null with no wait on it.
export function goRetryAt(name, subs = goSubscriptions()) {
  const sub = subs.find((s) => s.name === name);
  return Date.parse(sub ? readGoHold(sub)?.retry_at : '') || null;
}

// Why the start gate starts nothing on a Go subscription now, or null: its key refused or missing, its
// windows unreadable (a spend never recorded, or its allowance not read), which holds it as the bench
// gate holds the bench key (bench-quota.mjs goGate), or a window at its limit, the one lifting last
// where several are.
export function goStartWhy(reading, now = Date.now()) {
  if (reading.key === 'refused') return `key refused (${reading.keyWhy})`;
  if (reading.key === 'missing') return `no key (${reading.keyWhy})`;
  if (reading.why) return `unreadable, so held as at its limit (${reading.why})`;
  const k = goFullWindow(reading, now);
  if (!k) return null;
  const { held, resetsAt } = reading[k];
  if (!held) return `at its ${LONG[k]} limit until ${resetText(resetsAt)}`;
  return `at its ${LONG[k]} limit until OpenCode confirms its reset${resetsAt == null ? '' : ` (due ${resetText(resetsAt)})`}${reading.keyWhy ? `: ${reading.keyWhy}` : ''}`;
}
// The window of a Go reading at its limit with its reset still ahead, or `held` whatever its reset, the one
// lifting last where several are, or null: what the start gate holds a Go subscription on, and desk-q's
// Usage shows as its limit.
export function goFullWindow(reading, now = Date.now()) {
  const full = GO_KEYS.filter((k) => reading?.[k]?.limited && (reading[k].held || reading[k].resetsAt * 1000 > now));
  return full.length ? full.reduce((a, b) => (reading[b].resetsAt > reading[a].resetsAt ? b : a)) : null;
}

// Subscription `sub`, its allowance `limit` (subscriptionLimit), read before a start or a resume on it, its
// hold settled by the read. A key that could not be checked stops nothing by itself, but leaves a kept hold
// standing, keeps a limit the ledger gives as one, and is not checked again before that hold's next read is due.
//   -> { check, reading }
export async function readGoForStart(sub, limit, { check = checkGoKey, ledger = ledgerPath(), now = Date.now(), random = Math.random } = {}) {
  const kept = readGoHold(sub);
  const wait = kept && stillWaiting(kept.tried_at, kept.retry_at, now);
  const c = wait ? { state: 'error', why: `its last ${kept.tries} read(s) failed, and it is read again from ${kept.retry_at}` } : await check(sub);
  const hold = wait ? kept : settleGoHold(sub, c, { now, random });
  const reading = goReading({ sub, entries: readLedger(ledger), limit, check: c, hold, now });
  const full = !hold && c.state === 'error' ? goFullWindow(reading, now) : null;
  if (full) putOff(sub, { v: 1, name: sub.name, window: full, resetsAt: reading[full].resetsAt, seen_at: null, ledger: true, tries: 0 }, { now, random });
  return { check: c, reading };
}
// The start gate for a repo that codes on Go subscription `row` (logins.mjs repoSubscription's `go`):
// that subscription numbered, and why no worker may start on it now, its key checked with OpenCode
// (`kind` 'key') or a window of its own at its limit ('limit'), with when that window resets
// (`resetsAt`, epoch seconds, or null) and which it is (`window`), and `claude` the reading it judged
// (readGoForStart), in a Claude reading's shape.
// A Token Pass subscription's key never goes to OpenCode: its gate is its credit as Vercel reads it
// (token-pass-usage.mjs tokenPassGate), held under the reserve. A subscription of another endpoint kind
// has no windows desk reads yet: only its key file is checked, as readKey reads it.
//   -> { sub, why, kind, resetsAt, check, window, claude, spent }, `check`, `window` and `claude` a Go
//      subscription's alone, `spent` tokenPassGate's
export async function goStartGate(row, { subs = endpointSubscriptions(), check = checkGoKey, checkTokenPass = checkTokenPassKey, ledger = ledgerPath(), rows = null, plansOf = loadPlans, now = Date.now(), random = Math.random } = {}) {
  const sub = subs.find((s) => s.dir === row.dir) ?? { ...row, n: '?' };
  if (!sub.model) return { sub, why: null, kind: null };
  if (sub.tool === VERCEL_TOKEN_PASS.kind) return { sub, ...(await tokenPassGate(sub, { check: checkTokenPass })) };
  if (isEndpointKind(sub.tool) && sub.tool !== GO) {
    const k = readKey(sub.dir);
    return k.why ? { sub, why: `no key (${k.why})`, kind: 'key', resetsAt: null } : { sub, why: null, kind: null, resetsAt: null };
  }
  const { check: c, reading } = await readGoForStart(sub, subscriptionLimit(sub, { rows: rows ?? readResults(), plansOf }), { check, ledger, now, random });
  const { why, ...standing } = goStanding(reading, now);
  return { sub, check: c, why, kind: !why ? null : reading.key === 'refused' || reading.key === 'missing' ? 'key' : 'limit', ...standing };
}
// How a Go reading stands at a start: why none may start on it now (goStartWhy), the window at its limit
// with its reset (epoch seconds), each null with none, and `claude`, the reading in a Claude reading's
// shape, its monthly window among the others.   -> { why, resetsAt, window, claude }
export function goStanding(r, now = Date.now()) {
  const window = goFullWindow(r, now);
  return { why: goStartWhy(r, now), resetsAt: window ? r[window].resetsAt : null, window,
    claude: { five_hour: asClaude(r.five_hour), seven_day: asClaude(r.seven_day), at: r.at, none: r.none, ...(r.monthly ? { others: { monthly: asClaude(r.monthly) } } : {}) } };
}

// A subscription's printed line: its number, name, account and plan, each window's use and reset, then
// why the start gate would start nothing on it, where it would not.
function windowText(k, w) {
  if (!w) return `${WINDOW_LABELS[k]} no data`;
  if (w.held) return `${WINDOW_LABELS[k]} at its limit, its reset not confirmed`;
  if (w.limited) return `${WINDOW_LABELS[k]} at its limit${w.status && w.status !== 'ok' ? ` (${w.status})` : ''} until ${resetText(w.resetsAt)}`;
  return `${WINDOW_LABELS[k]} ${Math.round(w.used)}%${w.resetsAt ? `, resets ${resetText(w.resetsAt)}` : ''}`;
}
export function goReadingsText(rows, now = Date.now()) {
  const name = (s) => `#${s.n} ${s.name}`;
  const width = Math.max(...rows.map((r) => name(r.login).length));
  return rows.map(({ login, reading: r }) => {
    const who = [r.account ?? 'account not set', r.plan ?? 'plan not set', r.model ?? 'no model'].join(' · ');
    const key = r.key === 'refused' ? 'key refused' : r.key === 'missing' ? 'no key' : r.key === 'error' ? `key not checked (${r.keyWhy})` : null;
    const use = r.at == null ? 'no data' : r.why ? `unreadable: ${r.why}` : GO_KEYS.map((k) => windowText(k, r[k])).join(' · ');
    const stop = goStartWhy(r, now);
    return `${name(login).padEnd(width)}  ${[who, ...(key ? [key] : []), use, ...(stop ? [`starts nothing: ${stop}`] : [])].join(' · ')}`;
  }).join('\n');
}

// ---- CLI ---------------------------------------------------------------------------------------
//   readings          each Go subscription with its account, plan, model, key and 5-hour, 7-day and monthly use
//   meter <key file>  the usage meter's monthly window read with that key, as JSON (meterOf)
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = () => { console.error('usage: go-usage.mjs readings | meter <key file>'); process.exit(2); };
export const SUBCOMMANDS = {
  async readings() {
    const subs = goSubscriptions();
    const checks = Object.fromEntries(await Promise.all(subs.map(async (s) => [s.name, await checkGoKey(s)])));
    console.log(subs.length ? goReadingsText(goUsageBySubscription({ subs, checks })) : 'no OpenCode Go subscription');
  },
  async meter(file) {
    if (!file) usage();
    console.log(JSON.stringify(meterOf(await checkGoKey({ dir: resolve(file), folder: file }))));
  },
};
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
