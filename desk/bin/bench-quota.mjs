// The bench's quota guard: before each run it reads the weekly allowance of the account the run will
// spend, and stops the bench at the per-computer cap of points the bench may use in one weekly window,
// at the interactive reserve, or on any reading it cannot trust. After each run it reads again, and the
// whole rise in that account's weekly use during the run counts as that run's quota points, other work
// on the account included: the conservative reading when workers share it.
//
// The cap and reserve are per computer, because one allowance covers every repo on it: the machine
// profile's Sizing rows `bench-cap-points` and `bench-reserve-percent` (desk-env.mjs owns the file;
// /desk-setup asks for them). Unset, they are DEFAULT_CAP points and a DEFAULT_RESERVE% reserve.
//
// A Claude account's reading is taken by a usage probe on its login just before it is read
// (usage-probe.mjs), so it is seconds old; a Codex account's comes from its own session logs
// (codex-usage.mjs), and when those hold none fresh, one small Codex call on that login writes one.
// Either is refused when older than FRESH_MS. The points each run used are kept per
// computer in <usage dir>/bench-quota.jsonl, one line per run, written before the run starts (its
// `after` and `points` null) and again once it ends; the last line for a run's id stands.
//
// OpenCode Go has no meter: the guard keeps the bench's own allowance ledger per model instead (below).
// Vercel Token Pass reports its credit, which the guard reads with the arm's key before each run and
// refuses under the reserve (token-pass-usage.mjs creditWhy).
// Any other provider with neither is refused unless the machine profile gives it a run limit.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchGoKeyFile, machineValue } from './desk-env.mjs';
import { BENCH_CAP_KEY, BENCH_RESERVE_KEY, benchRunLimitKey, benchSettingError as settingError } from './machine.mjs';
import { loginProbeLog, probeNow, readLoginUsage, usageDir } from './usage-probe.mjs';
import { loginOf } from './claude-logins.mjs';
import { cutText } from './cut-text.mjs';
import { GO, KIND_LABEL, defaultLogin, isGoModel, loginAccount, login as makeLogin } from './logins.mjs';
import { VERCEL_TOKEN_PASS, splitModel } from './endpoint-subscriptions.mjs';
import { checkText, creditJson, creditWhy } from './token-pass-usage.mjs';
import { readCodexUsage } from './codex-usage.mjs';
import { planFor } from './bench-report.mjs';
import { alive } from './dir-lock.mjs';
import { nativeModel } from './worker-policy.mjs';

export const DEFAULT_CAP = 10;
export const DEFAULT_RESERVE = 25;
export const CAP_KEY = BENCH_CAP_KEY;
export const RESERVE_KEY = BENCH_RESERVE_KEY;
// A reading older than this says too little about the allowance now.
export const FRESH_MS = 30 * 60 * 1000;
// Two readings whose weekly resets are this close are the same window.
export const SAME_WINDOW_S = 60 * 60;
const round1 = (x) => Math.round(x * 10) / 10;

// The cap and reserve, each from the machine profile or its default. A value that is not a number (or
// a reserve of 100% or more) throws, naming the setting and the value: never run uncapped.
//   -> { cap, reserve, defaults: [key] }
export function quotaSettings({ cap = machineValue(CAP_KEY), reserve = machineValue(RESERVE_KEY) } = {}) {
  const defaults = [];
  const read = (key, raw, def) => {
    if (raw == null || String(raw).trim() === '') { defaults.push(key); return def; }
    const bad = settingError(key, raw);
    if (bad) throw new Error(`refusing to start: the machine profile's ${bad}`);
    return Number(String(raw).trim());
  };
  return { cap: read(CAP_KEY, cap, DEFAULT_CAP), reserve: read(RESERVE_KEY, reserve, DEFAULT_RESERVE), defaults };
}

export function settingsLine(s) {
  const note = s.defaults.length === 2 ? ' (the defaults: neither is set on this computer)'
    : s.defaults.length ? ` (\`${s.defaults[0]}\` unset, so its default)` : '';
  return `quota: cap ${s.cap} points of each weekly allowance, reserve ${s.reserve}%${note}`;
}

// Which vendor's allowance an arm spends: the provider a `<provider>/<model>` id names before its first
// slash (GO for OpenCode Go), Codex for a GPT or Codex model, Claude otherwise.
export { GO };
export const TOKEN_PASS = VERCEL_TOKEN_PASS.kind;
export function armVendor(arm) {
  const { provider, model } = splitModel(arm?.model ?? '');
  return provider ?? (/^(gpt-|codex)/i.test(model) ? 'codex' : 'claude');
}
// Claude and Codex publish a meter the guard reads; GO has the bench's own allowance ledger instead.
export const metered = (vendor) => vendor === 'claude' || vendor === 'codex';

// The account a run spends: the Claude login its environment points at, the signed-in Codex login, one
// OpenCode Go model's allowance (Go limits each model on its own), Vercel Token Pass's credit (one for
// every model it serves), or another provider as a whole.
// `account` is the account a Claude or Codex reading belongs to (logins.mjs loginAccount): the lower-cased
// email the login is signed in to, or the login marked account unknown; two logins on one account share
// it, and a run's quota record carries it as `onAccount`. `key` stays the login, as the ledger records it.
//   -> { vendor, label, login, key, account, name } (an OpenCode Go account: { vendor, label, model, key, name })
export function accountFor(vendor, env = process.env, arm = null) {
  if (vendor === GO) return { vendor, label: KIND_LABEL[GO], model: arm?.model ?? null, key: `${GO}:${arm?.model}`, name: `${KIND_LABEL[GO]} model ${arm?.model}` };
  if (vendor === TOKEN_PASS) return { vendor, label: VERCEL_TOKEN_PASS.label, key: TOKEN_PASS, name: VERCEL_TOKEN_PASS.label };
  if (!metered(vendor)) return { vendor, label: vendor, key: vendor, name: `provider ${vendor}` };
  const l = vendor === 'codex'
    ? (env.CODEX_HOME ? makeLogin({ tool: 'codex', name: basename(resolve(env.CODEX_HOME)), folder: env.CODEX_HOME, rule: null, source: 'env' }) : defaultLogin('codex'))
    : loginOf(env.CLAUDE_CONFIG_DIR || null);
  const label = vendor === 'codex' ? 'Codex' : 'Claude';
  return { vendor, label, login: l, key: `${vendor}:${l.dir}`, account: loginAccount(l).label, name: `${label} login ${l.name}` };
}

// The refusal for an arm on a provider other than Claude or Codex that carries no runner of its own:
// the bench's default runner is claude, which would send the run to the Claude login.
export const noRunner = (account) => `${account.name} has no runner that sends its runs there${account.vendor === GO ? ' and records each response\'s opencode.allowance' : ''}, and the default runner, claude, would spend the Claude login instead, so its arm is refused`;

// The stop for a reading that cannot be trusted, before a run or (`when`) after one.
export const unreadable = (account, why, when = '') => `the ${account.label} quota is unreadable for ${account.name}${when}: ${why}`;

const STALE = 'freshness window';
const staleWhy = (age) => `its newest weekly reading is ${Math.round(age / 60000)} minutes old, past the ${FRESH_MS / 60000}-minute ${STALE}`;

// A reading's weekly window as { used (percent), resetsAt (s), at (ms) }, or { why } naming what makes it
// unreadable. A missing reading is never zero.
export function weekly({ used, resetsAt, at, why }, now = Date.now()) {
  if (why) return { why };
  if (at == null) return { why: 'no weekly reading' };
  if (!Number.isFinite(used) || !Number.isFinite(resetsAt)) return { why: 'its weekly reading could not be parsed' };
  if (now - at > FRESH_MS) return { why: staleWhy(now - at) };
  if (resetsAt * 1000 <= now) return { why: 'its newest weekly reading is from a window that has since reset' };
  return { used, resetsAt, at };
}

// A reading in the { seven_day, at, none } shape both vendors' readers return (usage-probe.mjs
// readLoginUsage, codex-usage.mjs) as its weekly window; `pct` gives the window's use in percent.
// `windows` is every window the reading holds, by its key, in percent, so the ledger logs each.
function weeklyOf(r, pct, now) {
  if (!r || r.at == null) return weekly({ at: null }, now);
  if (r.none?.includes('seven_day')) return { why: 'its plan logs no weekly window' };
  if (!r.seven_day) return { why: 'its weekly reading could not be parsed or is from a window that has since reset' };
  const w = weekly({ used: pct(r.seven_day), resetsAt: r.seven_day.resetsAt, at: r.at }, now);
  if (w.why) return w;
  const all = { five_hour: r.five_hour, seven_day: r.seven_day, monthly: r.monthly, ...r.others };
  return { ...w, windows: Object.fromEntries(Object.entries(all).filter(([, x]) => x).map(([k, x]) => [k, round1(pct(x))])) };
}
export const claudeWeekly = (r, now = Date.now()) => weeklyOf(r, (w) => w.utilization * 100, now);
export const codexWeekly = (r, now = Date.now()) => weeklyOf(r, (w) => w.used, now);

// The account's weekly reading now: for Claude, a probe on its login and then that probe's output,
// which counts only if this probe wrote it. A probe that prints nothing leaves the last one's output in
// place, and that is not a reading of now, however recent: the file is compared with what it held
// before the probe, never judged by its age, since a quick run's two probes can land within a second.
const snapshot = (file) => { try { return { at: statSync(file).mtimeMs, text: readFileSync(file, 'utf8') }; } catch { return null; } };
//   -> { after: <the probe file now, or null>, fresh: <this probe wrote it>, failed: <': why', or ''> }
export function freshProbe({ dir = usageDir(), env = process.env, login }) {
  const file = loginProbeLog(dir, login);
  const prior = snapshot(file);
  const p = probeNow({ dir, env, login });
  const after = snapshot(file);
  return { after, fresh: Boolean(after) && !(prior && prior.at === after.at && prior.text === after.text), failed: p.ok ? '' : `: the usage probe failed (${p.why})` };
}
// One small Codex call on the login, read-only and at low effort, for the session log it writes: the
// only place Codex records its allowance. Through codex-exec.mjs, so it is ended at its timeout.
//   -> '' when codex answered, else ': why'
const CODEX_PROBE_PROMPT = 'Reply with: ok';
export function codexProbeNow({ env = process.env, login, timeoutS = 120 }) {
  const tmp = mkdtempSync(join(tmpdir(), 'desk-bench-codex-probe-'));
  const last = join(tmp, 'last-message.txt');
  const model = nativeModel(login.dir, tmp);
  if (!model) {
    rmSync(tmp, { recursive: true, force: true });
    return ': the Codex usage probe has no verified model';
  }
  const call = { args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-m', model, '-c', 'model_reasoning_effort="low"',
    '--output-last-message', last, '--', CODEX_PROBE_PROMPT], last, cwd: tmp, timeout: timeoutS };
  const bridge = join(dirname(fileURLToPath(import.meta.url)), 'codex-exec.mjs');
  const r = spawnSync(process.execPath, [bridge], { input: JSON.stringify(call), env: { ...env, CODEX_HOME: login.dir }, encoding: 'utf8', timeout: (timeoutS + 30) * 1000 });
  rmSync(tmp, { recursive: true, force: true });
  let res = null;
  try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* below */ }
  if (!res) return `: the Codex usage probe printed no result${r.error ? ` (${r.error.message})` : ''}`;
  if (res.error) return `: the Codex usage probe did not start (${res.error})`;
  if (res.timedOut) return `: the Codex usage probe timed out after ${timeoutS}s`;
  return res.code === 0 ? '' : `: the Codex usage probe exited ${res.code}`;
}
export function readWeekly(account, { dir = usageDir(), env = process.env, now = () => Date.now(), codexProbe = codexProbeNow } = {}) {
  if (account.vendor === 'codex') {
    const read = () => readCodexUsage({ login: account.login, now: now() });
    const r = read();
    // Missing or stale: nothing else in the bench writes a new Codex log before its next run would.
    if (r?.at != null && now() - r.at <= FRESH_MS) return codexWeekly(r, now());
    const failed = codexProbe({ env, login: account.login });
    const w = codexWeekly(read(), now());
    return w.why ? { why: `${w.why}${failed}` } : w;
  }
  const l = account.login.configDir ? account.login : null;
  const { after, fresh, failed } = freshProbe({ dir, env, login: l });
  if (!after) return { why: `no weekly reading${failed}` };
  if (now() - after.at > FRESH_MS) return { why: `${staleWhy(now() - after.at)}${failed}` };
  if (!fresh) return { why: `no new weekly reading${failed || ': the usage probe printed nothing'}` };
  const r = claudeWeekly(readLoginUsage({ login: l, dir, now: now() }), now());
  // Rate-limit events none of which could be read are a reading that cannot be parsed, not no reading.
  if (r.why === 'no weekly reading' && after.text.includes('"rate_limit_event"')) return { why: `its weekly reading could not be parsed${failed}` };
  return r.why ? { why: `${r.why}${failed}` } : r;
}

// ---- the ledger ------------------------------------------------------------------------------
export const ledgerPath = (dir = usageDir()) => join(dir, 'bench-quota.jsonl');

// Each run's newest line, by id.  -> [entry]
export function readLedger(path = ledgerPath()) {
  const byId = new Map();
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  for (const line of text.split('\n')) {
    try { const e = JSON.parse(line); if (e?.id && e.account) byId.set(e.id, e); } catch { /* a torn line */ }
  }
  return [...byId.values()];
}

export function record(entry, path = ledgerPath()) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

// Whether the bench process that wrote a run's line still runs. A line with no pid is from a bench
// that predates the pid, so long gone.
const benchAlive = (e) => Number.isInteger(e.pid) && alive(e.pid);

// The ids of this account's open runs, in windows not yet reset, whose bench is gone and that no run
// has closed yet. A run starting now closes them: its before-reading, taken after this check, is the
// first reading of the account since their bench died.
const goneOpen = (entries, account, at) => entries
  .filter((e) => e.account === account.key && !Number.isFinite(e.points) && Number.isFinite(e.before)
    && e.resetsAt * 1000 > at && !benchAlive(e) && !entries.some((o) => o.closes?.includes(e.id)))
  .map((e) => e.id);

// The points the bench has used of this account's allowance in the window `now` reads: each run's
// points, and a run whose after-reading never came counted as the rise from its before-reading to the
// before-reading of the run that closed it (the first run to start after its bench was gone), since all
// use after that is other work on the account; with no run closing it, to now. A run started while
// the open run's bench still ran does not close it: that bench may have spent more after. With no
// reading now, the windows not yet reset, open runs counted at their known points only.
export function benchUsed(entries, account, now, at = Date.now()) {
  const mine = entries.filter((e) => e.account === account.key
    && (now.why ? e.resetsAt * 1000 > at : Math.abs(e.resetsAt - now.resetsAt) <= SAME_WINDOW_S));
  const closedAt = (e) => mine
    .filter((o) => o.closes?.includes(e.id) && Number.isFinite(o.before))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0]?.before;
  let used = 0;
  for (const e of mine) {
    if (Number.isFinite(e.points)) { used += e.points; continue; }
    const upTo = closedAt(e);
    used += upTo != null ? Math.max(0, upTo - e.before) : now.why ? 0 : Math.max(0, now.used - e.before);
  }
  return round1(used);
}

// The rise in a window's `key` percent from `before` to `after`, or all of `after` where the window reset
// between them.  -> { rise, reset }
function windowRise(before, after, key) {
  const reset = after.resetsAt - before.resetsAt > SAME_WINDOW_S;
  return { rise: reset ? after[key] : Math.max(0, after[key] - before[key]), reset };
}

// One run's points: the whole rise in weekly use from before to after, or, where the window reset
// during the run, all of the new window's use.  -> { points, resetsAt }
export function runPoints(before, after) {
  const w = windowRise(before, after, 'used');
  return { points: round1(w.rise), resetsAt: w.reset ? after.resetsAt : before.resetsAt };
}

// Whether a run may start, and which guard stops it: `freshness` (the reading is older than FRESH_MS),
// `reading` (it is missing or cannot be trusted otherwise), `cap` or `reserve`. `next` is the points the
// run is expected to take: a run that would pass the cap or go under the reserve stops before it starts.
//   -> null | { guard, why }
export function gateGuard({ account, reading, used, settings, next = 0 }) {
  if (reading.why) return { guard: reading.why.includes(STALE) ? 'freshness' : 'reading', why: unreadable(account, reading.why) };
  if (used >= settings.cap) return { guard: 'cap', why: `the bench has used ${used} of its ${settings.cap}-point cap of ${account.name}'s weekly allowance this week` };
  if (next > 0 && used + next > settings.cap) return { guard: 'cap', why: `the bench has used ${used} of its ${settings.cap}-point cap of ${account.name}'s weekly allowance this week, and the next run would take about ${round1(next)} more` };
  const left = round1(100 - reading.used);
  if (left < settings.reserve) return { guard: 'reserve', why: `${account.name} has ${left}% of its weekly allowance left, under the ${settings.reserve}% interactive reserve` };
  if (next > 0 && left - next < settings.reserve) return { guard: 'reserve', why: `${account.name} has ${left}% of its weekly allowance left, and the next run would take about ${round1(next)} of it, under the ${settings.reserve}% interactive reserve` };
  return null;
}

// The points line printed at every stop and in the report.
export const pointsLine = (account, used, settings, reading) =>
  `quota: ${account.name}: the bench has used ${used} of ${settings.cap} points this week${reading?.why ? '' : `, weekly use ${round1(reading.used)}%`}`;

// Before one run: reads the account, and either says why the run may not start or records its ledger
// line. `fields` sit in that line after the account's name. An OpenCode Go run needs the plan table
// (`plans`, as bench-report.mjs's loadPlans returns it) and its `arm`. `next` is the points a metered
// run is expected to take (gateGuard); a stop on a metered account names its `guard`.
// A Token Pass run's credit is read with its arm's key by `credit` (readTokenPassCredit).
//   -> { line, why, guard? } | { line, before, entry }
export function startRun({ account, settings, ledger = ledgerPath(), env = process.env, id, fields = {}, plans, arm, now = Date.now(), next = 0, meter = readGoMeter, credit = readTokenPassCredit }) {
  if (!metered(account.vendor) && typeof arm?.runner !== 'function') return { line: `quota: ${account.name}: no runner`, why: noRunner(account) };
  if (account.vendor === GO) return goStart({ account, settings, ledger, id, fields, plans, arm, now, meter });
  if (account.vendor === TOKEN_PASS) return tokenPassStart({ account, ledger, id, fields, arm, now, credit });
  if (!metered(account.vendor)) return limitStart({ account, ledger, id, fields, now });
  const closes = goneOpen(readLedger(ledger), account, now);
  const before = readWeekly(account, { env });
  const used = benchUsed(readLedger(ledger), account, before);
  const line = pointsLine(account, used, settings, before);
  const stop = gateGuard({ account, reading: before, used, settings, next });
  if (stop) return { line, why: stop.why, guard: stop.guard };
  const entry = { id, account: account.key, name: account.name, ...fields, resetsAt: before.resetsAt, before: before.used, after: null, points: null, at: new Date().toISOString(), pid: process.pid, ...(closes.length ? { closes } : {}),
    ...(before.windows ? { windows_before: before.windows } : {}) };
  record(entry, ledger);
  return { line, before, entry };
}

// After one run: reads the account again and records the run's points. `label` names the run in the
// stop an unreadable reading makes. An OpenCode Go run's points come from its `result`'s
// opencode_allowance instead, or from Go's usage meter (`meter`) where those cannot say.  -> { quota, line } | { quota, stop }
export function endRun({ account, settings, ledger = ledgerPath(), env = process.env, before, entry, label, result, now = Date.now(), meter = readGoMeter, credit = readTokenPassCredit }) {
  if (account.vendor === GO) return goEnd({ account, settings, ledger, before, entry, label, result, now, meter });
  if (account.vendor === TOKEN_PASS) return tokenPassEnd({ account, ledger, before, entry, now, credit });
  if (!metered(account.vendor)) {
    record({ ...entry, ended: new Date(now).toISOString() }, ledger);
    return { quota: { account: account.name, points: null, unmetered: true }, line: limitLine(account, entry.limit, runsThisWeek(readLedger(ledger), account, now)) };
  }
  let after = readWeekly(account, { env });
  // The reading the run started on, read again, says nothing of what the run spent.
  if (!after.why && !(after.at > before.at)) after = { why: 'no weekly reading newer than the one the run started on' };
  // `onAccount`: the account the reading belongs to, so runs on two logins of one account read as one.
  const on = { account: account.name, onAccount: account.account };
  if (after.why) return { quota: { ...on, before: before.used, after: null, points: null, why: after.why }, stop: unreadable(account, after.why, ` after ${label}`) };
  const p = runPoints(before, after);
  record({ ...entry, resetsAt: p.resetsAt, after: after.used, points: p.points, ...(after.windows ? { windows_after: after.windows } : {}) }, ledger);
  return { quota: { ...on, before: before.used, after: after.used, points: p.points }, line: pointsLine(account, benchUsed(readLedger(ledger), account, after), settings, after) };
}

// ---- OpenCode Go: the bench's own allowance ledger ------------------------------------------------
// Each response reports `opencode.allowance`, the dollars that request counted against the model's
// monthly limit, and an OpenCode runner records them, one per response in order, as its result's
// `opencode_allowance`. Go's usage meter covers a run whose responses cannot say (goSpend), but it
// counts all use of the plan, so it never stands in for the ledger's per-model windows. The guard adds up what the bench's own runs on a model recorded
// in each rolling window and measures it against that model's monthly limit in the plan table: the
// 5-hour window is 20% of it, the week 50%, the month 100%. Use of the subscription outside the bench
// is invisible to it, so every figure says it counts the bench's own use only.
const HOUR_MS = 3_600_000;
export const GO_WINDOWS = Object.freeze([
  { name: '5-hour', hours: 5, share: 0.2 },
  { name: 'weekly', hours: 7 * 24, share: 0.5 },
  { name: 'monthly', hours: 30 * 24, share: 1 },
]);
// The shortest window a plan table row's monthly limit may have.
const MONTH_MIN_HOURS = 28 * 24;
export const OWN_USE = "the bench's own use only: Go publishes no meter";
const usd = (n) => `$${n > 0 && n < 0.01 ? n.toPrecision(2) : n.toFixed(2)}`;
const lower = (s) => String(s ?? '').toLowerCase();
// A live worker's open line carries `seen`, when its spend so far was read (worker-endpoint.mjs).
export const endedAt = (e) => Date.parse(e.ended ?? e.seen ?? e.at);

// The model's monthly limit in USD: the longest window in unit `usd` on the plan table row serving the
// arm (`plans` as bench-report.mjs's loadPlans returns it).  -> { limit } | { why }
export function goLimit(plans, arm) {
  if (!plans?.ok) return { why: plans?.why ?? 'no plan table was given' };
  const m = planFor(plans, { arm: arm?.name, model: arm?.model });
  if (!m) return { why: `no row in the plan table ${plans.path} serves it` };
  return monthLimit(m.plan, m.served);
}
// A plan row's monthly limit in USD for the entry it serves (whose own windows replace the plan's), with
// the plan's name: an OpenCode Go subscription whose row names no plan reads it here (go-usage.mjs goReading).
function monthLimit(plan, served) {
  const row = `the plan table's ${plan.provider} ${plan.plan} row`;
  if (plan.why) return { why: `${row} cannot be read: ${plan.why}` };
  const month = (served?.windows ?? plan.windows ?? []).filter((w) => lower(w.unit) === 'usd').sort((a, b) => b.hours - a.hours)[0];
  if (!month || month.hours < MONTH_MIN_HOURS) return { why: `${row} gives it no monthly limit in usd` };
  return { limit: month.size, plan: plan.plan ?? null };
}

// The plan table's OpenCode Go rows: an OpenCode provider's, or one serving an OpenCode Go model.
export const goPlans = (plans) => (plans?.ok ? plans.plans.filter((p) => typeof p.plan === 'string' && p.plan
  && (lower(p.provider).startsWith('opencode') || (Array.isArray(p.serves) && p.serves.some((s) => isGoModel(s?.model))))) : []);

// The monthly limit of Go plan `name` for `model`: that plan row's own entry for the model, else the
// plan's windows. Null where the table names no such Go plan.  -> null | { limit, plan } | { why }
export function goPlanLimit(plans, name, model) {
  const plan = goPlans(plans).find((p) => lower(p.plan) === lower(name));
  if (!plan) return null;
  const served = (Array.isArray(plan.serves) ? plan.serves : []).find((s) => s?.model && lower(s.model) === lower(model));
  return monthLimit(plan, served);
}

// One run's allowance from what each response reported: the sum of the numbers, with how many responses
// carried none (`missing`) and how many the upstream answered with an error (`errors`; the proxy records
// each as { error: <status> }). An error the client retried past counts nothing. `meter` says why the
// numbers cannot stand for the run, where they cannot: no response carried one, or the run ended on an
// error. Its spend is then read from Go's usage meter (goSpend). A value of a shape the bench cannot read
// still makes the run unknown (`why`).
//   -> { usd, responses, missing, errors, meter? } | { why }
const isError = (v) => v && typeof v === 'object' && !Array.isArray(v) && Number.isInteger(v.error);
export function allowanceOf(values) {
  const list = Array.isArray(values) ? values : [];
  let usd = 0, missing = 0, errors = 0;
  for (const [i, v] of list.entries()) {
    const which = `response ${i + 1} of ${list.length}`;
    if (v == null) { missing++; continue; }
    if (isError(v)) { errors++; continue; }
    if (typeof v !== 'number') return { why: `${which}'s opencode.allowance is ${cutText(JSON.stringify(v), 80)}, a shape the bench cannot read` };
    if (!Number.isFinite(v) || v < 0) return { why: `${which}'s opencode.allowance is ${v}, not a finite non-negative number of dollars` };
    usd += v;
  }
  const out = { usd, responses: list.length, missing, errors };
  const n = list.length;
  if (!n) return { ...out, meter: 'the run recorded no response carrying opencode.allowance' };
  if (isError(list[n - 1])) return { ...out, meter: `it ended on an upstream error (${errors} of its ${n} response${n === 1 ? '' : 's'} ${errors === 1 ? 'was one' : 'were'})` };
  if (missing + errors === n) return { ...out, meter: n === 1 ? 'its one response carries no opencode.allowance' : `none of its ${n} responses carries opencode.allowance` };
  return out;
}

// The last JSON line `<script> <cmd> <keyFile>` prints, run from this folder in a child process so the
// bench's synchronous run loop can wait on it, where `accept` takes it; `what` names the read in the why.
//   -> the parsed line | { why }
function readChild(script, cmd, keyFile, what, accept = () => true, timeoutS = 30) {
  if (!keyFile) return { why: 'no key file to read it with' };
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), script), cmd, keyFile], { encoding: 'utf8', timeout: timeoutS * 1000 });
  try { const v = JSON.parse(String(r.stdout).trim().split('\n').pop()); if (accept(v)) return v; } catch { /* below */ }
  return { why: `the ${what} read printed no result${r.error ? ` (${r.error.code ?? r.error.message})` : r.status ? ` (exit ${r.status})` : ''}` };
}

// Go's usage meter's monthly window, read with the key in `keyFile` by go-usage.mjs's `meter` command.
//   -> { monthly (percent), resetsAt (s) } | { why }
export function readGoMeter(keyFile) {
  return readChild('go-usage.mjs', 'meter', keyFile, 'meter');
}
// A meter reading as a ledger line keeps it.
export const meterField = (m) => (m?.why ? { why: m.why } : { monthly: m?.monthly ?? null, resetsAt: m?.resetsAt ?? null });

// The dollars a run counted by the meter: the rise in its monthly percent from `before` to `after` times the
// model's monthly limit (all of the new period's use where the paid period reset during the run), never
// under the `floor` its responses did report. The meter counts all use of the plan, so this is an upper
// bound, as settling by hand takes it.  -> { usd } | { why }
export function meterSpend({ before, after, limit, floor = 0 }) {
  const ok = (m) => m && !m.why && Number.isFinite(m.monthly) && Number.isFinite(m.resetsAt);
  if (!ok(before)) return { why: `Go's usage meter was not read before the run (${before?.why ?? 'no reading'})` };
  if (!ok(after)) return { why: `Go's usage meter cannot be read after it (${after?.why ?? 'no reading'})` };
  return { usd: Math.max(floor, (windowRise(before, after, 'monthly').rise / 100) * limit) };
}

// What a finished Go run counted, from its responses' `values` (allowanceOf) or, where those cannot say,
// from the meter: `before` is the reading the run started on (meterField) and `read` reads it now. With
// neither, the run is unknown and holds its model, naming how to settle it.
//   -> { allowance, fields } | { why }
export function goSpend(values, { limit, before, read, id }) {
  const a = allowanceOf(values);
  if (a.why) return { why: a.why };
  const fields = { method: 'responses', responses: a.responses, missing: a.missing, ...(a.errors ? { errors: a.errors } : {}) };
  if (!a.meter) return { allowance: a.usd, fields };
  const after = read();
  const m = meterSpend({ before, after, limit, floor: a.usd });
  if (m.why) return { why: `${a.meter}, and ${m.why}: settle it with node bench-quota.mjs settle ${id} <usd>` };
  return { allowance: m.usd, fields: { ...fields, method: 'meter', meter_why: a.meter, meter_before: before, meter_after: meterField(after) } };
}

// The bench's own use of one model's allowance in each rolling window ending at `at`, a run counted
// from when it ended (until it ends, when its spend was last read, or else when it started). `unknown` is the first run in the month whose
// allowance was never recorded: it died, or its responses could not be read.
//   -> { windows: [{ name, hours, size, used, pct }], unknown: entry | null }
export function goUse(entries, account, limit, at = Date.now()) {
  const mine = entries.filter((e) => e.account === account.key && at - endedAt(e) < GO_WINDOWS.at(-1).hours * HOUR_MS);
  const unknown = mine.find((e) => !Number.isFinite(e.allowance)) ?? null;
  const windows = GO_WINDOWS.map((w) => {
    const used = mine.filter((e) => Number.isFinite(e.allowance) && at - endedAt(e) < w.hours * HOUR_MS).reduce((s, e) => s + e.allowance, 0);
    const size = limit * w.share;
    return { name: w.name, hours: w.hours, size, used, pct: round1((used / size) * 100) };
  });
  return { windows, unknown };
}

// The ledger lines the bench key's allowance guard counts: every line but those a worker on a repo's own
// OpenCode Go subscription wrote (worker-endpoint.mjs marks them `subscription`) on a key file that is
// not the bench's (bench-providers.json's opencode-go key_file). That spend is its subscription's
// (go-usage.mjs subscriptionLines), never the bench key's allowance.
export function benchLines(entries, benchKey = benchGoKeyFile()) {
  const bench = benchKey ? resolve(benchKey) : null;
  return entries.filter((e) => !e.subscription || !e.keyFile || resolve(e.keyFile) === bench);
}

export const unknownWhy = (e) => `run ${e.id}${e.task ? ` (task ${e.task}, arm ${e.arm})` : ''} has no allowance recorded: ${e.why ?? 'it never finished'}`;

// Whether a run on this model may start: each window under the cap and over the reserve.  -> null | why
export function goGate({ account, use, settings }) {
  if (use.unknown) return unreadable(account, unknownWhy(use.unknown));
  for (const w of use.windows) {
    if (w.pct >= settings.cap) return `the bench has used ${w.pct}% of ${account.name}'s ${w.name} allowance (${usd(w.used)} of ${usd(w.size)}), at its ${settings.cap}-point cap; ${OWN_USE}`;
    if (100 - w.pct < settings.reserve) return `${account.name} has ${round1(100 - w.pct)}% of its ${w.name} allowance left, under the ${settings.reserve}% interactive reserve; ${OWN_USE}`;
  }
  return null;
}

export const goLine = (account, use) =>
  `quota: ${account.name}: ${use.windows.map((w) => `${w.name} ${usd(w.used)} of ${usd(w.size)} (${w.pct}%)`).join(', ')}; ${OWN_USE}`;

// The meter is read as the run starts, so a run whose responses cannot say what it spent is read by its rise.
function goStart({ account, settings, ledger, id, fields, plans, arm, now, meter }) {
  const l = goLimit(plans, arm);
  if (l.why) return { line: `quota: ${account.name}: no monthly limit`, why: unreadable(account, l.why) };
  const use = goUse(benchLines(readLedger(ledger)), account, l.limit, now);
  const line = goLine(account, use);
  const why = goGate({ account, use, settings });
  if (why) return { line, why };
  const keyFile = arm?.endpoint?.keyFile ?? null;
  const entry = { id, account: account.key, name: account.name, model: account.model, ...fields, limit: l.limit, at: new Date(now).toISOString(), allowance: null, points: null, pid: process.pid,
    meter_before: meterField(meter(keyFile)) };
  record(entry, ledger);
  return { line, before: { limit: l.limit, keyFile }, entry };
}

// Dollars as a share of each window of a model's monthly limit.  -> { '5-hour', weekly, monthly }
const goShare = (dollars, limit) => Object.fromEntries(GO_WINDOWS.map((w) => [w.name, round1((dollars / (limit * w.share)) * 100)]));

// A finished Go run's line: its dollars, how they were counted, and their share of each window, weekly as its points.
function goEnd({ account, ledger, before, entry, label, result, now, meter }) {
  const ended = new Date(now).toISOString();
  const s = goSpend(result?.opencode_allowance, { limit: before.limit, before: entry.meter_before, read: () => meter(before.keyFile), id: entry.id });
  if (s.why) {
    record({ ...entry, ended, why: s.why }, ledger);
    return { quota: { account: account.name, model: account.model, allowance: null, points: null, why: s.why }, stop: unreadable(account, s.why, ` after ${label}`) };
  }
  const share = goShare(s.allowance, before.limit);
  record({ ...entry, ended, ...s.fields, allowance: s.allowance, points: share }, ledger);
  const quota = { account: account.name, model: account.model, allowance: s.allowance, points: share.weekly, windows: share, ...(s.fields.method === 'meter' ? { method: 'meter' } : {}) };
  return { quota, line: goLine(account, goUse(benchLines(readLedger(ledger)), account, before.limit, now)) };
}

// A Go run whose allowance was never recorded holds its model's runs for 30 days, since what it spent
// is unknown. Settling it states the dollars it counted: from the OpenCode console, or an upper bound,
// Go's usage meter's monthly percent of the allowance times the model's monthly limit, read in the paid
// period the run ran in, so it counts all use of the plan that period, the run's included. A run whose
// bench still runs is refused: its own end may yet record what it spent. The settled line is appended,
// so it stands as the run's last; a run that never finished keeps its start as the time it counts
// from, and the line keeps the dollars, the reason given and why the run was unknown.
//   node bench-quota.mjs settle <run id, or a part of it naming one unsettled Go run> <usd> [why...]
//   -> { entry } | { why }
export function settleGo({ ledger = ledgerPath(), run, usd: dollars, why = '', now = Date.now() }) {
  const n = Number(dollars);
  if (String(dollars ?? '').trim() === '' || !Number.isFinite(n) || n < 0) return { why: `${JSON.stringify(dollars ?? null)} is not a finite non-negative number of dollars` };
  const open = readLedger(ledger).filter((e) => String(e.account).startsWith(`${GO}:`) && !Number.isFinite(e.allowance));
  const exact = open.filter((e) => e.id === run);
  const hits = exact.length ? exact : open.filter((e) => run && e.id.includes(run));
  if (hits.length !== 1) {
    const which = hits.length ? `${hits.length} unsettled ${KIND_LABEL[GO]} runs match` : `no unsettled ${KIND_LABEL[GO]} run matches`;
    return { why: `${which} ${JSON.stringify(run ?? '')}${open.length ? `; unsettled: ${open.map((e) => e.id).join(', ')}` : ''}` };
  }
  const { why: was, ...e } = hits[0];
  if (!e.ended && benchAlive(e)) return { why: `run ${e.id} is still running (bench pid ${e.pid}); its end records what it spent` };
  if (!(e.limit > 0)) return { why: `run ${e.id} has no monthly limit recorded, so its share cannot be counted` };
  const settled = { at: new Date(now).toISOString(), why: String(why || 'settled by hand'), was: was ?? 'it never finished' };
  const entry = { ...e, ended: e.ended ?? e.at, allowance: n, points: goShare(n, e.limit), settled };
  record(entry, ledger);
  return { entry };
}

// ---- Vercel Token Pass: the credit Vercel reports ------------------------------------------------
// Read with the arm's key before each run, which may start only on a credit Vercel can read with at least
// the reserve left (token-pass-usage.mjs creditWhy), and again after it, for what the run spent. The
// credit is the team's, so it counts all use of the Token Pass, not the bench's alone.

// One key check of the key in `keyFile` by token-pass-usage.mjs's `credit` command.  -> checkTokenPassKey's result
export function readTokenPassCredit(keyFile) {
  const c = readChild('token-pass-usage.mjs', 'credit', keyFile, 'credit', (v) => !!v?.state);
  return c.state ? c : { state: keyFile ? 'error' : 'missing', why: c.why };
}
const tokenPassLine = (account, c) => `quota: ${account.name}: ${checkText(c)}`;

function tokenPassStart({ account, ledger, id, fields, arm, now, credit }) {
  const keyFile = arm?.endpoint?.keyFile ?? null;
  const c = credit(keyFile);
  const line = tokenPassLine(account, c);
  const why = creditWhy(c);
  if (why) return { line, why };
  const entry = { id, account: account.key, name: account.name, model: arm?.model ?? null, ...fields, at: new Date(now).toISOString(), pid: process.pid, credit_before: creditJson(c) };
  record(entry, ledger);
  return { line, before: { keyFile, credit: c.credit }, entry };
}

// The dollars the credit fell by during the run, where both readings say and its month did not reset.
// An after-reading that cannot say does not stop the bench: the next run's start reads the credit again.
function tokenPassEnd({ account, ledger, before, entry, now, credit }) {
  const c = credit(before.keyFile);
  const after = c.state === 'accepted' ? c.credit : null;
  const known = after && Number.isFinite(before.credit.remaining) && Number.isFinite(after.remaining) && after.resetsAt === before.credit.resetsAt;
  const usd = known ? Math.round(Math.max(0, before.credit.remaining - after.remaining) * 100) / 100 : null;
  record({ ...entry, ended: new Date(now).toISOString(), credit_after: creditJson(c), usd }, ledger);
  return { quota: { account: account.name, points: null, usd, remaining_usd: after?.remaining ?? null }, line: tokenPassLine(account, c) };
}

// ---- a provider with no meter and no ledger: a run limit, or no run --------------------------------
// The machine profile's Sizing row `bench-run-limit-<provider>` is the most runs the bench may start on
// that provider in a rolling week. Unset, an arm on it is refused rather than run unmetered.
const WEEK_MS = 7 * 24 * HOUR_MS;
const runsThisWeek = (entries, account, at) => entries.filter((e) => e.account === account.key && at - Date.parse(e.at) < WEEK_MS).length;
const limitLine = (account, limit, runs) => `quota: ${account.name}: no meter, so the bench counts its runs: ${runs} of its ${limit}-run weekly limit`;

function limitStart({ account, ledger, id, fields, now }) {
  const key = benchRunLimitKey(account.vendor);
  const raw = machineValue(key);
  const refused = `${account.name} has no meter and no allowance ledger the bench can read, so its arm is refused rather than run unmetered`;
  if (raw == null) return { line: `quota: ${account.name}: no meter and no run limit`, why: `${refused}: set a run limit with \`desk-env machine set ${key}=<runs a week>\`` };
  const bad = settingError(key, raw);
  if (bad) return { line: `quota: ${account.name}: no meter and no run limit`, why: `${refused}: the machine profile's ${bad}` };
  const limit = Number(String(raw).trim());
  const runs = runsThisWeek(readLedger(ledger), account, now);
  const line = limitLine(account, limit, runs);
  if (runs >= limit) return { line, why: `the bench has started ${runs} run(s) on ${account.name} this week, at its ${limit}-run limit` };
  const entry = { id, account: account.key, name: account.name, ...fields, limit, at: new Date(now).toISOString() };
  record(entry, ledger);
  return { line, before: null, entry };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  settle([run, dollars, ...why]) {
    const r = settleGo({ run, usd: dollars, why: why.join(' ') });
    if (r.why) { console.error(`not settled: ${r.why}`); process.exit(1); }
    console.log(`settled ${r.entry.id}: $${r.entry.allowance} counted against ${r.entry.name} (${GO_WINDOWS.map((w) => `${w.name} ${r.entry.points[w.name]}%`).join(', ')})`);
  },
};
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: node bench-quota.mjs settle <run id> <usd> [why...]'); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}
