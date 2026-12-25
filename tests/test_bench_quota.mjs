// suite: bench quota (the per-computer cap, the interactive reserve and unreadable readings)
// layer: L2
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const T = scratch('desk-bench-quota-');
for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DESK_MACHINE']) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md') });
const Q = await import('../desk/bin/bench-quota.mjs');
const { readCodexUsage } = await import('../desk/bin/codex-usage.mjs');

const now = Date.now();
const reset = Math.floor(now / 1000) + 3 * 24 * 3600;
const event = (sevenDay) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.02, resetsAt: reset }, seven_day: sevenDay } } });
const settings = { cap: 10, reserve: 25, defaults: [] };
const account = { vendor: 'claude', label: 'Claude', key: 'claude:/h/.claude', name: 'Claude login default' };

// Settings: unset is 10 and 25, a number is taken, anything else refuses naming the setting and value.
t('unset settings are the defaults', JSON.stringify(Q.quotaSettings({ cap: null, reserve: null })), '{"cap":10,"reserve":25,"defaults":["bench-cap-points","bench-reserve-percent"]}');
t('set settings are read', JSON.stringify(Q.quotaSettings({ cap: '4.5', reserve: '30' })), '{"cap":4.5,"reserve":30,"defaults":[]}');
t('a cap that is not a number refuses', /`bench-cap-points` is "ten"/.test(throws(() => Q.quotaSettings({ cap: 'ten', reserve: null }))), true);
t('a zero cap refuses', /bench-cap-points/.test(throws(() => Q.quotaSettings({ cap: '0', reserve: null }))), true);
t('a reserve with a % sign refuses', /`bench-reserve-percent` is "25%"/.test(throws(() => Q.quotaSettings({ cap: null, reserve: '25%' }))), true);
t('a reserve of 100 refuses', /bench-reserve-percent/.test(throws(() => Q.quotaSettings({ cap: null, reserve: '100' }))), true);
t('the defaults are said to be the defaults', Q.settingsLine(Q.quotaSettings({ cap: null, reserve: null })), 'quota: cap 10 points of each weekly allowance, reserve 25% (the defaults: neither is set on this computer)');
const profile = join(T, 'machine.md');
writeFileSync(profile, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `bench-cap-points` | `6` | asked |\n| `bench-run-limit-deepseek` | `1` | asked |\n');
process.env.DESK_MACHINE = profile;
t('the cap is read from the machine profile', JSON.stringify(Q.quotaSettings()), '{"cap":6,"reserve":25,"defaults":["bench-reserve-percent"]}');

// Claude readings: a login's probe log as usage-probe.mjs's readLoginUsage reads it.
const { readLoginUsage, loginProbeLog } = await import('../desk/bin/usage-probe.mjs');
const fresh = now - 1000;
mkdirSync(join(T, 'usage'), { recursive: true });
const probed = (text) => { writeFileSync(loginProbeLog(join(T, 'usage')), text); return readLoginUsage({ login: null, dir: join(T, 'usage'), now }); };
const atFresh = (r) => ({ ...r, at: r.at == null ? null : fresh });
t('a reading is weekly use in percent, with each window it holds', JSON.stringify(Q.claudeWeekly(atFresh(probed(event({ utilization: 0.43, resetsAt: reset }))), now)), JSON.stringify({ used: 43, resetsAt: reset, at: fresh, windows: { five_hour: 2, seven_day: 43 } }));
t('the last event stands', Q.claudeWeekly(atFresh(probed(`${event({ utilization: 0.4, resetsAt: reset })}\n${event({ utilization: 0.5, resetsAt: reset })}`)), now).used, 50);
t('no event is no reading, not zero', Q.claudeWeekly(probed('{"type":"result"}'), now).why, 'no weekly reading');
t('a plan with no weekly window says so', Q.claudeWeekly(probed(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: reset } } } })), now).why, 'its plan logs no weekly window');
t('a stale reading names its age', Q.claudeWeekly({ ...probed(event({ utilization: 0.4, resetsAt: reset })), at: now - 45 * 60000 }, now).why, 'its newest weekly reading is 45 minutes old, past the 30-minute freshness window');
t('a window past its reset is unreadable', /since reset/.test(Q.claudeWeekly(atFresh(probed(event({ utilization: 0.4, resetsAt: Math.floor(now / 1000) - 60 }))), now).why), true);

// readWeekly: a probe that prints nothing leaves the last probe's file, and that file is no reading of
// now even when it was written a moment ago (a quick run's after-probe lands within the same second).
const stubBin = join(T, 'stub-bin');
mkdirSync(stubBin, { recursive: true });
const stubClaude = (body) => { writeFileSync(join(stubBin, 'claude'), `#!/bin/sh\n${body}\n`); chmodSync(join(stubBin, 'claude'), 0o755); };
const probeEnv = { ...process.env, PATH: `${stubBin}:${process.env.PATH}` };
const claudeAccount = Q.accountFor('claude', {});
const usageAt = join(T, 'usage');
stubClaude(`echo '${event({ utilization: 0.3, resetsAt: reset })}'\necho '{"type":"result","is_error":false,"result":"ok"}'`);
t('a probe that answers is a reading', Q.readWeekly(claudeAccount, { dir: usageAt, env: probeEnv }).used, 30);
stubClaude('exit 1');
t('a silent probe right after one that answered is no new reading', /^no new weekly reading: the usage probe failed/.test(Q.readWeekly(claudeAccount, { dir: usageAt, env: probeEnv }).why ?? ''), true);
stubClaude(`echo '${event({ utilization: 0.35, resetsAt: reset })}'\necho '{"type":"result","is_error":false,"result":"ok"}'`);
t('the next probe that answers is read again', Q.readWeekly(claudeAccount, { dir: usageAt, env: probeEnv }).used, 35);

// Codex readings from a rollout's rate_limits block, read by codex-usage.mjs.
const codexHome = join(T, 'codex');
const day = join(codexHome, 'sessions', '2026', '11', '07');
mkdirSync(day, { recursive: true });
const rl = (seven) => JSON.stringify({ timestamp: new Date(now - 60000).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: {
  primary: { used_percent: 5, window_minutes: 300, resets_at: reset }, secondary: seven, plan_type: 'pro', rate_limit_reached_type: null } } });
writeFileSync(join(day, 'rollout-a.jsonl'), `${rl({ used_percent: 62, window_minutes: 10080, resets_at: reset })}\n`);
const codexLogin = { dir: codexHome };
t('a Codex weekly reading is its 10,080-minute window', Q.codexWeekly(readCodexUsage({ login: codexLogin, now }), now).used, 62);
writeFileSync(join(day, 'rollout-a.jsonl'), `${rl(null)}\n`);
t('a Codex plan with no weekly window is unreadable', Q.codexWeekly(readCodexUsage({ login: codexLogin, now }), now).why, 'its plan logs no weekly window');
t('no Codex logs is no reading', Q.codexWeekly(readCodexUsage({ login: { dir: join(T, 'none') }, now }), now).why, 'no weekly reading');
// readWeekly on a Codex login with no fresh log: one small Codex call writes one, then it is read.
const staleHome = join(T, 'codex-stale');
const staleDay = join(staleHome, 'sessions', '2026', '11', '07');
mkdirSync(staleDay, { recursive: true });
writeFileSync(join(staleHome, 'auth.json'), '{"auth_mode":"chatgpt"}');
writeFileSync(join(staleHome, 'config.toml'), 'model = "gpt-6.1-sol"\n');
writeFileSync(join(staleHome, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol' }] }));
const rlAt = (at, used) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: {
  primary: { used_percent: 5, window_minutes: 300, resets_at: reset }, secondary: { used_percent: used, window_minutes: 10080, resets_at: reset }, plan_type: 'pro', rate_limit_reached_type: null } } });
writeFileSync(join(staleDay, 'rollout-old.jsonl'), `${rlAt(now - 45 * 60000, 40)}\n`);
const staleAccount = { vendor: 'codex', label: 'Codex', login: { dir: staleHome }, key: `codex:${staleHome}`, name: 'Codex login stale' };
let probes = 0;
const probeWrites = ({ login }) => { probes += 1; writeFileSync(join(login.dir, 'sessions', '2026', '11', '07', 'rollout-new.jsonl'), `${rlAt(Date.now(), 44)}\n`); return ''; };
t('a stale Codex reading is refreshed by a Codex call, then read', Q.readWeekly(staleAccount, { codexProbe: probeWrites }).used, 44);
t('and the call ran once', probes, 1);
t('a fresh Codex reading runs no call', `${Q.readWeekly(staleAccount, { codexProbe: probeWrites }).used} ${probes}`, '44 1');
rmSync(join(staleDay, 'rollout-new.jsonl'));
t('a Codex call that writes nothing leaves the reading stale, saying why', Q.readWeekly(staleAccount, { codexProbe: () => ': the Codex usage probe exited 1' }).why, 'its newest weekly reading is 45 minutes old, past the 30-minute freshness window: the Codex usage probe exited 1');
// The real call, against a stub codex on PATH that writes a session log in the CODEX_HOME it is given.
writeFileSync(join(stubBin, 'codex'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === 'mcp' && a[1] === 'list') { console.log('[]'); process.exit(0); }
console.error('model: ' + a[a.indexOf('-m') + 1]);
console.error('provider: openai');
const d = path.join(process.env.CODEX_HOME, 'sessions', '2026', '11', '07');
fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(d, 'rollout-stub.jsonl'), ${JSON.stringify(rlAt(0, 51)).replace('1970-01-01T00:00:00.000Z', '__AT__')}.replace('__AT__', new Date().toISOString()) + '\\n');
fs.writeFileSync(a[a.indexOf('--output-last-message') + 1], 'ok');
`);
chmodSync(join(stubBin, 'codex'), 0o755);
t('codexProbeNow runs codex on the login it is given', Q.readWeekly(staleAccount, { env: probeEnv }).used, 51);
t('DS-1856 the native quota probe refuses an account without a verified model', Q.codexProbeNow({ env: probeEnv, login: { dir: codexHome } }), ': the Codex usage probe has no verified model');
t('an arm on a GPT model spends Codex', Q.armVendor({ model: 'gpt-5-codex' }), 'codex');
t('an arm on an Opus model spends Claude', Q.armVendor({ model: 'opus' }), 'claude');
t('an arm with no model spends Claude', Q.armVendor({ model: null }), 'claude');

// The gate: under the cap runs, at the cap stops, under the reserve stops, unreadable stops.
const reading = (used) => ({ used, resetsAt: reset, at: fresh });
const gateWhy = (o) => Q.gateGuard(o)?.why ?? null;
t('under the cap and over the reserve runs', gateWhy({ account, reading: reading(40), used: 9.9, settings }), null);
t('at the cap stops', gateWhy({ account, reading: reading(40), used: 10, settings }), "the bench has used 10 of its 10-point cap of Claude login default's weekly allowance this week");
t('under the reserve stops', gateWhy({ account, reading: reading(80), used: 0, settings }), 'Claude login default has 20% of its weekly allowance left, under the 25% interactive reserve');
t('at the reserve runs', gateWhy({ account, reading: reading(75), used: 0, settings }), null);
t('unreadable stops, with its reason', gateWhy({ account, reading: { why: 'no weekly reading' }, used: 0, settings }), 'the Claude quota is unreadable for Claude login default: no weekly reading');
// gateGuard: which guard stops a run, and a run expected to pass the cap or the reserve stops before it.
t('the guard stopping at the cap is named', Q.gateGuard({ account, reading: reading(40), used: 10, settings })?.guard, 'cap');
t('the guard stopping under the reserve is named', Q.gateGuard({ account, reading: reading(80), used: 0, settings })?.guard, 'reserve');
t('a stale reading is the freshness guard', Q.gateGuard({ account, reading: { why: 'its newest weekly reading is 45 minutes old, past the 30-minute freshness window' }, used: 0, settings })?.guard, 'freshness');
t('a missing reading is the reading guard', Q.gateGuard({ account, reading: { why: 'no weekly reading' }, used: 0, settings })?.guard, 'reading');
t('a run that would pass the cap stops before it', Q.gateGuard({ account, reading: reading(40), used: 8, settings, next: 3 })?.why, "the bench has used 8 of its 10-point cap of Claude login default's weekly allowance this week, and the next run would take about 3 more");
t('a run that fits under the cap runs', Q.gateGuard({ account, reading: reading(40), used: 8, settings, next: 2 }), null);
t('a run that would go under the reserve stops before it', Q.gateGuard({ account, reading: reading(70), used: 0, settings, next: 6 })?.guard, 'reserve');
t('with no next run expected, the gate is as before', gateWhy({ account, reading: reading(70), used: 9.9, settings }), null);
t('a Codex account says Codex', /^the Codex quota is unreadable/.test(gateWhy({ account: { ...account, vendor: 'codex', label: 'Codex' }, reading: { why: 'x' }, used: 0, settings })), true);

// Points: the whole rise counts, a reset mid-run counts the new window, the ledger sums one window.
t('the whole rise is the run\'s points', Q.runPoints(reading(40), reading(43.5)).points, 3.5);
t('a fall counts nothing', Q.runPoints(reading(40), reading(39)).points, 0);
t('a reset during the run counts the new window\'s use', JSON.stringify(Q.runPoints(reading(90), { used: 2, resetsAt: reset + 7 * 86400, at: fresh })), JSON.stringify({ points: 2, resetsAt: reset + 7 * 86400 }));
const ledger = join(T, 'usage', 'bench-quota.jsonl');
Q.record({ id: 'r1', account: account.key, resetsAt: reset, before: 40, after: null, points: null }, ledger);
Q.record({ id: 'r1', account: account.key, resetsAt: reset, before: 40, after: 43, points: 3 }, ledger);
Q.record({ id: 'r2', account: account.key, resetsAt: reset - 7 * 86400, before: 1, after: 9, points: 8 }, ledger);
Q.record({ id: 'r3', account: 'claude:/other', resetsAt: reset, before: 1, after: 9, points: 8 }, ledger);
Q.record({ id: 'r4', account: account.key, resetsAt: reset, before: 44, after: null, points: null }, ledger);
const entries = Q.readLedger(ledger);
t('a run\'s last line stands', entries.find((e) => e.id === 'r1').points, 3);
t('only this window and account count; an unfinished run counts its rise to now', Q.benchUsed(entries, account, reading(46)), 5);
t('with no reading, the windows not yet reset count at their known points', Q.benchUsed(entries, account, { why: 'x' }, now), 3);
t('no ledger is nothing used', Q.benchUsed(Q.readLedger(join(T, 'nope.jsonl')), account, reading(10)), 0);
const open1 = { id: 'o1', account: account.key, resetsAt: reset, before: 40, after: null, points: null, at: '2026-11-20T10:00:00.000Z', pid: process.pid };
const next2 = { id: 'o2', account: account.key, resetsAt: reset, before: 44, after: 45, points: 1, at: '2026-11-20T11:00:00.000Z' };
t('AC1 an open run no later run closed counts its rise to now', Q.benchUsed([open1, next2], account, reading(50)), 11);
t('AC1 one a later run closed counts its rise to that run\'s before-reading', Q.benchUsed([open1, { ...next2, closes: ['o1'] }], account, reading(50)), 5);

// Only a run started after the open run's bench is gone closes it: a run started while it still ran
// (a second bench on the account) leaves it counting to now.
const liveLedger = join(T, 'usage', 'live.jsonl');
Q.record({ ...open1, id: 'alive', account: claudeAccount.key }, liveLedger);
Q.record({ ...open1, id: 'gone', account: claudeAccount.key, pid: undefined }, liveLedger);
stubClaude(`echo '${event({ utilization: 0.41, resetsAt: reset })}'\necho '{"type":"result","is_error":false,"result":"ok"}'`);
const beside = Q.startRun({ account: claudeAccount, settings, ledger: liveLedger, env: probeEnv, id: 'beside' });
t('AC1 a run started beside a live bench closes only the gone bench\'s run', JSON.stringify(beside.entry?.closes), '["gone"]');
// startRun passes the run's expected points to the guard and names the guard that stops it.
const over = Q.startRun({ account: claudeAccount, settings, ledger: join(T, 'usage', 'next.jsonl'), env: probeEnv, id: 'over', next: 11 });
t('a run expected to pass the cap is stopped by startRun, naming the cap guard', `${over.guard} ${!over.entry}`, 'cap true');

// AC2: a bench killed mid-run, then restarted for one run, then other work on the account; the next
// start counts the killed run up to the restarted bench's first reading, not to now.
const { spawn } = await import('node:child_process');
const killLedger = join(T, 'usage', 'killed.jsonl');
const benchScript = join(T, 'bench-run.mjs');
writeFileSync(benchScript, `const Q = await import(${JSON.stringify(new URL('../desk/bin/bench-quota.mjs', import.meta.url).href)});
const s = Q.startRun({ account: Q.accountFor('claude', {}), settings: ${JSON.stringify(settings)}, ledger: process.argv[2], env: process.env, id: 'killed', fields: { task: 'k' } });
console.log(s.why ?? 'started');
setInterval(() => {}, 1000);
`);
const weeklyAt = (pct) => stubClaude(`echo '${event({ utilization: pct / 100, resetsAt: reset })}'\necho '{"type":"result","is_error":false,"result":"ok"}'`);
weeklyAt(60);
const bench = spawn(process.execPath, [benchScript, killLedger], { env: probeEnv, stdio: ['ignore', 'pipe', 'inherit'] });
t('AC2 the first bench started its run', await new Promise((r) => bench.stdout.once('data', (d) => r(String(d).trim()))), 'started');
bench.kill('SIGKILL');
await new Promise((r) => bench.once('exit', r));
const quotaRun = (id) => Q.startRun({ account: claudeAccount, settings, ledger: killLedger, env: probeEnv, id, fields: { task: id } });
weeklyAt(64);
const next = quotaRun('next');
t('AC2 the next run closes the killed run', JSON.stringify(next.entry?.closes), '["killed"]');
weeklyAt(66);
const nextEnd = Q.endRun({ account: claudeAccount, settings, ledger: killLedger, env: probeEnv, before: next.before, entry: next.entry, label: 'next' });
weeklyAt(75);
const later = quotaRun('later');
t('AC2 the killed run counts its 4 points to the next reading, not the 15 to now', `${later.why ?? 'runs'}: ${/the bench has used (\S+) of 10 points this week, weekly use 75%$/.exec(later.line)?.[1]}`, 'runs: 6');

// DS-1448 AC4: the ledger logs every window of the readings before and after a run: the overage window as
// recorded (tests/fixtures/usage-windows-overage.jsonl), with a model's own and a key desk has never seen
// added to it, as no event here has carried either.
{
  const { readFileSync: readText } = await import('node:fs');
  const rec = JSON.parse(readText(new URL('./fixtures/usage-windows-overage.jsonl', import.meta.url), 'utf8').split('\n')[0]);
  const windowsAt = (pct) => {
    const u = rec.rate_limit_info.unifiedWindows;
    for (const w of Object.values(u)) w.resetsAt = reset;
    u.seven_day.utilization = pct / 100;
    Object.assign(u, { seven_day_opus: { utilization: 0.81, resetsAt: reset }, lunar_cycle: { utilization: 0.07, resetsAt: reset } });
    stubClaude(`echo '${JSON.stringify(rec)}'\necho '{"type":"result","is_error":false,"result":"ok"}'`);
  };
  const winLedger = join(T, 'usage', 'windows.jsonl');
  windowsAt(30);
  const w1 = Q.startRun({ account: claudeAccount, settings, ledger: winLedger, env: probeEnv, id: 'w1' });
  windowsAt(32);
  Q.endRun({ account: claudeAccount, settings, ledger: winLedger, env: probeEnv, before: w1.before, entry: w1.entry, label: 'w1' });
  const line = Q.readLedger(winLedger).find((e) => e.id === 'w1');
  t('DS-1448 AC4 the run\'s line logs every window before and after', JSON.stringify([line?.windows_before, line?.windows_after]),
    JSON.stringify([{ seven_day: 30, seven_day_overage_included: 50, seven_day_opus: 81, lunar_cycle: 7 }, { seven_day: 32, seven_day_overage_included: 50, seven_day_opus: 81, lunar_cycle: 7 }]));
  t('DS-1448 AC4 and its points are still the weekly rise', line?.points, 2);
}

// OpenCode Go: no meter, so the bench's own allowance per model, from what each response reported,
// against the model's monthly limit in the plan table. The response shape is recorded from Go.
const { readFileSync } = await import('node:fs');
const { loadPlans } = await import('../desk/bin/bench-report.mjs');
const fx = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-responses.json', import.meta.url), 'utf8'));
t('the Go fixtures say they are recorded', `${fx.recorded} ${/^RECORDED/.test(fx.source)}`, 'true true');
t('an arm on an opencode-go/ model spends OpenCode Go', Q.armVendor({ model: 'opencode-go/kimi-k3' }), Q.GO);
t('an arm on another provider/model spends that provider', Q.armVendor({ model: 'DeepSeek/v4.1-flash' }), 'deepseek');
const plansPath = join(T, 'plans.json');
writeFileSync(plansPath, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go Plus', price: 40, currency: 'USD', read: '2026-11-09', url: 'https://opencode.ai/docs/console/go',
  windows: [{ name: 'monthly', hours: 720, size: 15, unit: 'usd' }], serves: [{ model: 'opencode-go/kimi-k3' }] }] }));
const plans = loadPlans(plansPath);
const runner = () => ({});
const kimi = { name: 'kimi', model: 'opencode-go/kimi-k3', runner };
const goAccount = Q.accountFor(Q.GO, {}, kimi);
const goLedger = join(T, 'usage', 'go.jsonl');
const H = 3_600_000;
// What a Go runner records from each response body: the proxy's own reader.
const { bodyAllowance } = await import('../desk/bin/endpoint-proxy.mjs');
const allowances = (...bodies) => ({ opencode_allowance: bodies.map((b) => bodyAllowance(JSON.stringify(b), 'application/json') ?? null) });
const go = (id, at, more = {}) => Q.startRun({ account: goAccount, settings, ledger: goLedger, id, fields: { task: id, arm: 'kimi' }, plans, arm: kimi, now: at, ...more });
const goEnd = (s, result, at) => Q.endRun({ account: goAccount, settings, ledger: goLedger, before: s.before, entry: s.entry, label: `${s.entry.task} (kimi)`, result, now: at });

t('AC1 the windows are 20%, 50% and 100% of the monthly limit, and say they count the bench\'s own use only', go('g1', now).line,
  "quota: OpenCode Go model opencode-go/kimi-k3: 5-hour $0.00 of $3.00 (0%), weekly $0.00 of $7.50 (0%), monthly $0.00 of $15.00 (0%); the bench's own use only: Go publishes no meter");
const g1 = Q.readLedger(goLedger).find((e) => e.id === 'g1');
const end1 = goEnd({ before: { limit: 15 }, entry: g1 }, allowances(fx.good), now + 1000);
t('AC4 a run\'s points are its dollars as a share of each window, weekly as its points', JSON.stringify(end1.quota),
  JSON.stringify({ account: 'OpenCode Go model opencode-go/kimi-k3', model: 'opencode-go/kimi-k3', allowance: 0.3, points: 4, windows: { '5-hour': 10, weekly: 4, monthly: 2 } }));
t('AC4 on that model\'s own line in the ledger', JSON.stringify(Q.readLedger(goLedger).filter((e) => e.id === 'g1').map((e) => [e.account, e.allowance])), JSON.stringify([['opencode-go:opencode-go/kimi-k3', 0.3]]));
t('AC1 the cap applies to the 5-hour window, naming the bench\'s own use', go('g-capped', now + 2000).why,
  "the bench has used 10% of OpenCode Go model opencode-go/kimi-k3's 5-hour allowance ($0.30 of $3.00), at its 10-point cap; the bench's own use only: Go publishes no meter");
const s2 = go('g2', now + 6 * H);
t('the 5-hour window rolls past an old run while the week still counts it', `${s2.why ?? 'runs'} ${/5-hour \$0\.00 of \$3\.00 \(0%\), weekly \$0\.30 of \$7\.50 \(4%\)/.test(s2.line)}`, 'runs true');
const end2 = goEnd(s2, allowances(fx.missing), now + 6 * H + 1000);
const noMeter = "its one response carries no opencode.allowance, and Go's usage meter was not read before the run (no key file to read it with)";
t('DS-1495 AC3 a run with no allowance and no meter stops, naming provider, model, the meter\'s error and settle', end2.stop,
  `the OpenCode Go quota is unreadable for OpenCode Go model opencode-go/kimi-k3 after g2 (kimi): ${noMeter}: settle it with node bench-quota.mjs settle g2 <usd>`);
t('DS-1495 AC3 and the next run is stopped before it starts', go('g3', now + 7 * H).why,
  `the OpenCode Go quota is unreadable for OpenCode Go model opencode-go/kimi-k3: run g2 (task g2, arm kimi) has no allowance recorded: ${noMeter}: settle it with node bench-quota.mjs settle g2 <usd>`);
t('a run that died before its end is unknown too', Q.goUse([{ id: 'x', account: goAccount.key, at: new Date(now).toISOString(), allowance: null }], goAccount, 15, now).unknown?.id, 'x');
t('an unknown run past the month window no longer stops the model', go('g4', now + 31 * 24 * H).why, undefined);
// Settling an unknown run: the stated dollars stand as its allowance, and the model runs again.
const settleLedger = join(T, 'usage', 'settle.jsonl');
const goS = (id, at) => Q.startRun({ account: goAccount, settings, ledger: settleLedger, id, fields: { task: id, arm: 'kimi' }, plans, arm: kimi, now: at });
const u1 = goS('task-a.kimi.abc@1', now);
Q.endRun({ account: goAccount, settings, ledger: settleLedger, before: u1.before, entry: u1.entry, label: 'u1', result: allowances(fx.missing), now: now + 1000 });
t('settle: the unknown run holds the model first', /has no allowance recorded/.test(goS('u2', now + 2000).why), true);
t('settle: a value that is not dollars is refused', Q.settleGo({ ledger: settleLedger, run: 'task-a', usd: 'lots', now }).why, '"lots" is not a finite non-negative number of dollars');
t('settle: a part naming no unsettled run is refused, listing them', Q.settleGo({ ledger: settleLedger, run: 'nope', usd: '0.3', now }).why, 'no unsettled OpenCode Go run matches "nope"; unsettled: task-a.kimi.abc@1');
const settled = Q.settleGo({ ledger: settleLedger, run: 'task-a', usd: '0.3', why: 'meter bound', now: now + 3000 });
t('settle: the run\'s line now carries the dollars, their shares and the reason', JSON.stringify([settled.entry.allowance, settled.entry.points, settled.entry.settled.why, settled.entry.settled.was, 'why' in settled.entry]),
  JSON.stringify([0.3, { '5-hour': 10, weekly: 4, monthly: 2 }, 'meter bound', `${noMeter}: settle it with node bench-quota.mjs settle task-a.kimi.abc@1 <usd>`, false]));
t('settle: and the model is gated on what it counted, not held as unknown', goS('u3', now + 4000).why, "the bench has used 10% of OpenCode Go model opencode-go/kimi-k3's 5-hour allowance ($0.30 of $3.00), at its 10-point cap; the bench's own use only: Go publishes no meter");
const live = join(T, 'usage', 'settle-live.jsonl');
Q.record({ id: 'running', account: goAccount.key, at: new Date(now).toISOString(), limit: 15, allowance: null, pid: process.pid }, live);
t('settle: a run whose bench still runs is refused', Q.settleGo({ ledger: live, run: 'running', usd: '0.3', now }).why, `run running is still running (bench pid ${process.pid}); its end records what it spent`);
Q.record({ id: 'died', account: goAccount.key, at: new Date(now - 40 * 24 * H).toISOString(), limit: 15, allowance: null }, live);
const died = Q.settleGo({ ledger: live, run: 'died', usd: '1', now });
t('settle: a run that never finished counts from its start, not from the settling', `${died.entry.ended} ${Q.goUse(Q.readLedger(live), goAccount, 15, now).windows.every((w) => w.used === 0)}`, `${new Date(now - 40 * 24 * H).toISOString()} true`);
t('settle: a settled run is not settled twice', /no unsettled OpenCode Go run matches/.test(Q.settleGo({ ledger: settleLedger, run: 'task-a', usd: '0', now }).why), true);
t('AC2 an allowance in a shape the reader does not know', Q.allowanceOf(allowances(fx.unknownShape).opencode_allowance).why, 'response 1 of 1\'s opencode.allowance is {"usd":0.3}, a shape the bench cannot read');
t('AC2 a negative allowance', Q.allowanceOf([0.1, -1]).why, 'response 2 of 2\'s opencode.allowance is -1, not a finite non-negative number of dollars');
t('DS-1495 a run with no responses is read from the meter', Q.allowanceOf(undefined).meter, 'the run recorded no response carrying opencode.allowance');
t('a run\'s allowance is the sum of its responses', Q.allowanceOf([0.1, 0.25, 0]).usd, 0.35);

// DS-1495: one response with no allowance no longer holds the model. The responses are the recorded
// fixtures through the proxy's reader, and the 502 is what the proxy records for one (endpoint-proxy.mjs responseValue).
const { responseValue } = await import('../desk/bin/endpoint-proxy.mjs');
const upstream502 = responseValue(502, JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Upstream response was invalid' } }), 'application/json');
const mixed = allowances(fx.good, fx.missing, fx.good).opencode_allowance;
const meterAt = (monthly, resetsAt = reset + 20 * 24 * 3600) => () => ({ monthly, resetsAt });
const meterDown = () => ({ why: 'OpenCode could not be reached: ECONNREFUSED' });
const nullLedger = join(T, 'usage', 'go-nulls.jsonl');
const goN = (id, at, meter) => Q.startRun({ account: goAccount, settings: { cap: 90, reserve: 5 }, ledger: nullLedger, id, fields: { task: id, arm: 'kimi' }, plans, arm: kimi, now: at, meter });
const endN = (s, values, at, meter) => Q.endRun({ account: goAccount, settings, ledger: nullLedger, before: s.before, entry: s.entry, label: s.entry.id, result: { opencode_allowance: values }, now: at, meter });
const lineOf = (id) => Q.readLedger(nullLedger).find((e) => e.id === id);
const n1 = goN('n1', now, meterDown);
const n1end = endN(n1, mixed, now + 1000, () => { throw new Error('the meter is not read when the responses say'); });
t('DS-1495 AC1 numbers and a null: the sum of the numbers counts, with how many carried none', JSON.stringify([n1end.stop ?? null, n1end.quota.allowance, lineOf('n1').missing, lineOf('n1').method]), JSON.stringify([null, 0.6, 1, 'responses']));
// A run that starts is ended at once, as an open run holds its model until it ends.
const startsAt = (id, at) => { const s = goN(id, at, meterDown); if (!s.why) endN(s, [0], at + 1, meterDown); return s.why; };
t('DS-1495 AC1 and the model is not held', startsAt('n1b', now + 2000), undefined);
const n2 = goN('n2', now + 3000, meterAt(12));
const n2end = endN(n2, [null, null], now + 4000, meterAt(14));
t('DS-1495 AC2 only nulls: the meter\'s monthly rise times the limit, the method on the line', JSON.stringify([n2end.stop ?? null, n2end.quota.method, lineOf('n2').allowance, lineOf('n2').method, lineOf('n2').meter_before.monthly, lineOf('n2').meter_after.monthly]),
  JSON.stringify([null, 'meter', 0.3, 'meter', 12, 14]));
const n3 = goN('n3', now + 5000, meterAt(14));
const n3end = endN(n3, [...allowances(fx.good).opencode_allowance, upstream502], now + 6000, meterAt(14));
t('DS-1495 AC2 cut short by a 502: read from the meter, never under what its responses reported', JSON.stringify([n3end.stop ?? null, lineOf('n3').method, lineOf('n3').allowance, lineOf('n3').errors, lineOf('n3').meter_why]),
  JSON.stringify([null, 'meter', 0.3, 1, 'it ended on an upstream error (1 of its 2 responses was one)']));
const n3b = goN('n3b', now + 6500, meterDown);
const n3bend = endN(n3b, [...allowances(fx.good).opencode_allowance, upstream502, ...allowances(fx.good).opencode_allowance], now + 6600, () => { throw new Error('the meter is not read for a retried error'); });
t('DS-1495 AC2 an error the client retried past is not a cut-short run: the numbers count', JSON.stringify([n3bend.stop ?? null, lineOf('n3b').method, lineOf('n3b').allowance, lineOf('n3b').errors]), JSON.stringify([null, 'responses', 0.6, 1]));
const n4 = goN('n4', now + 7000, meterAt(14, reset));
t('DS-1495 AC2 a paid period that reset during the run counts all of the new one\'s use', endN(n4, [upstream502], now + 8000, meterAt(1)).quota.allowance, 0.15);
t('DS-1495 AC2 and the model is not held', startsAt('n5', now + 9000), undefined);
const n6 = goN('n6', now + 10000, meterAt(14));
const n6end = endN(n6, [upstream502], now + 11000, meterDown);
t('DS-1495 AC3 the meter unreadable after: held, naming settle and the meter\'s error', n6end.stop,
  'the OpenCode Go quota is unreadable for OpenCode Go model opencode-go/kimi-k3 after n6: it ended on an upstream error (1 of its 1 response was one), and Go\'s usage meter cannot be read after it (OpenCode could not be reached: ECONNREFUSED): settle it with node bench-quota.mjs settle n6 <usd>');
t('DS-1495 AC3 and the model is held', /run n6 .*has no allowance recorded/.test(goN('n7', now + 12000, meterDown).why ?? ''), true);
t('DS-1495 with no key file the meter is not read at all', Q.readGoMeter(null).why, 'no key file to read it with');
const noRow = { name: 'other', model: `opencode-go/${fx.noPlanRow.model}`, runner };
t('AC2 a model with no plan table row stops, naming it', Q.startRun({ account: Q.accountFor(Q.GO, {}, noRow), settings, ledger: goLedger, id: 'n1', plans, arm: noRow, now }).why,
  `the OpenCode Go quota is unreadable for OpenCode Go model opencode-go/no-such-model: no row in the plan table ${plansPath} serves it`);
t('AC2 with no plan table at all, it stops', go('n2', now, { plans: loadPlans(join(T, 'none.json')) }).why, `the OpenCode Go quota is unreadable for OpenCode Go model opencode-go/kimi-k3: there is no plan table at ${join(T, 'none.json')}`);
const use80 = { windows: [{ name: 'weekly', hours: 168, size: 7.5, used: 6, pct: 80 }], unknown: null };
t('AC1 the reserve applies to each window', Q.goGate({ account: goAccount, use: use80, settings: { cap: 90, reserve: 25 } }),
  "OpenCode Go model opencode-go/kimi-k3 has 20% of its weekly allowance left, under the 25% interactive reserve; the bench's own use only: Go publishes no meter");

// A provider with no meter and no ledger: refused, unless the machine profile gives it a run limit.
const limitLedger = join(T, 'usage', 'limit.jsonl');
const zai = Q.accountFor('zai', {});
t('AC3 a provider with no meter and no run limit is refused', Q.startRun({ account: zai, settings, ledger: limitLedger, id: 'z1', arm: { name: 'z', model: 'zai/glm-5.3', runner }, now }).why,
  'provider zai has no meter and no allowance ledger the bench can read, so its arm is refused rather than run unmetered: set a run limit with `desk-env machine set bench-run-limit-zai=<runs a week>`');
const deepseek = Q.accountFor('deepseek', {});
const dsArm = { name: 'ds', model: 'deepseek/v4.1-flash', runner };
const d1 = Q.startRun({ account: deepseek, settings, ledger: limitLedger, id: 'd1', arm: dsArm, now });
t('AC3 with a run limit set, it runs', d1.why, undefined);
t('AC3 an unmetered run records no points', JSON.stringify(Q.endRun({ account: deepseek, settings, ledger: limitLedger, entry: d1.entry, label: 'd1', now }).quota), JSON.stringify({ account: 'provider deepseek', points: null, unmetered: true }));
t('AC3 and stops at the limit', Q.startRun({ account: deepseek, settings, ledger: limitLedger, id: 'd2', arm: dsArm, now }).why, 'the bench has started 1 run(s) on provider deepseek this week, at its 1-run limit');

// Vercel Token Pass: the credit Vercel reports, read with the arm's key before and after each run.
const { parseCredits } = await import('../desk/bin/token-pass-usage.mjs');
const credits = JSON.parse(readFileSync(new URL('./fixtures/vercel-token-pass-credits.json', import.meta.url), 'utf8'));
const tpCredit = (body, remaining) => ({ state: 'accepted', credit: { ...parseCredits(body).credit, ...(remaining === undefined ? {} : { remaining }) }, at: now });
const tpArm = { name: 'tp-glm', model: 'vercel-token-pass/zai/glm-5.3', runner, endpoint: { keyFile: '/keys/tp.key' } };
const tpAccount = Q.accountFor(Q.armVendor(tpArm), {}, tpArm);
const tpLedger = join(T, 'usage', 'token-pass.jsonl');
const keysRead = [];
const tpStart = (id, c) => Q.startRun({ account: tpAccount, settings, ledger: tpLedger, id, fields: { task: id, arm: tpArm.name }, arm: tpArm, now, credit: (k) => { keysRead.push(k); return c; } });
const tp1 = tpStart('tp1', tpCredit(credits.active, 40));
t('DS-1768 AC1 $40 of credit left: the arm runs, its credit read with the arm\'s key', JSON.stringify([tp1.why ?? null, keysRead.at(-1)]), JSON.stringify([null, '/keys/tp.key']));
t('DS-1768 AC1 and its line reports the dollars left', tp1.line, 'quota: Vercel Token Pass: $40.00 left of $150.00, resets 2027-01-17');
const tp1end = Q.endRun({ account: tpAccount, settings, ledger: tpLedger, before: tp1.before, entry: tp1.entry, label: 'tp1', now: now + 1000, credit: () => tpCredit(credits.active, 38.75) });
t('DS-1768 after the run: the dollars the credit fell by, on its ledger line and in its quota', JSON.stringify([tp1end.stop ?? null, tp1end.quota.usd, Q.readLedger(tpLedger).find((e) => e.id === 'tp1').usd, tp1end.line]),
  JSON.stringify([null, 1.25, 1.25, 'quota: Vercel Token Pass: $38.75 left of $150.00, resets 2027-01-17']));
const tp1unknown = Q.endRun({ account: tpAccount, settings, ledger: tpLedger, before: tp1.before, entry: tp1.entry, label: 'tp1', now: now + 2000, credit: () => tpCredit(credits.remaining_null) });
t('DS-1768 an after-reading that cannot say does not stop the bench', JSON.stringify([tp1unknown.stop ?? null, tp1unknown.quota.usd]), JSON.stringify([null, null]));
t('DS-1768 AC2 credit under the $5 reserve: refused, naming the amount left and the reset date', tpStart('tp2', tpCredit(credits.active, 3.2)).why,
  'Vercel Token Pass has $3.20 of credit left, under the $5.00 reserve, until it resets 2027-01-17');
t('DS-1768 AC3 a balance Vercel cannot read: refused, saying the credit is unknown', tpStart('tp3', tpCredit(credits.remaining_null)).why, 'the Vercel Token Pass credit is unknown: Vercel cannot read the balance now');
t('DS-1768 AC3 a credit read that failed: refused, naming why', tpStart('tp4', { state: 'error', why: 'Vercel could not be reached: ECONNREFUSED' }).why, 'the Vercel Token Pass credit cannot be read: Vercel could not be reached: ECONNREFUSED');
t('DS-1768 a refused start leaves no ledger line', Q.readLedger(tpLedger).map((e) => e.id).join(), 'tp1');
t('DS-1768 with no key file the credit is not read at all', Q.readTokenPassCredit(null).why, 'no key file to read it with');
t('DS-1768 the credit read in a child names a missing key file', /^the key file .*missing\.key does not exist/.test(Q.readTokenPassCredit(join(T, 'missing.key')).why ?? ''), true);

// An arm on such a provider with no runner of its own would run on claude: refused before any ledger line.
const before = Q.readLedger(goLedger).length;
t('a Go arm with no runner is refused', go('r1', now + 40 * 24 * H, { arm: { name: 'kimi', model: 'opencode-go/kimi-k3' } }).why,
  "OpenCode Go model opencode-go/kimi-k3 has no runner that sends its runs there and records each response's opencode.allowance, and the default runner, claude, would spend the Claude login instead, so its arm is refused");
t('and it leaves no ledger line to hold the model', Q.readLedger(goLedger).length, before);
t('an arm on another provider with no runner is refused, run limit or not', Q.startRun({ account: deepseek, settings, ledger: limitLedger, id: 'd3', arm: { name: 'ds', model: 'deepseek/v4.1-flash' }, now: now + 8 * 24 * H }).why,
  'provider deepseek has no runner that sends its runs there, and the default runner, claude, would spend the Claude login instead, so its arm is refused');
const { benchSettingError } = await import('../desk/bin/machine.mjs');
t('a run limit must be a whole number of runs', benchSettingError('bench-run-limit-zai', '1.5'), '`bench-run-limit-zai` is "1.5": want a whole number of runs a week, 1 or more');
t('a run limit of a whole number is taken', benchSettingError('bench-run-limit-zai', '3'), null);

// Each OpenCode Go subscription's own reading, from the same ledger, in the shape a Codex reading takes.
const G = await import('../desk/bin/go-usage.mjs');
const { goRow } = await import('../desk/bin/logins.mjs');
const { resetText } = await import('../desk/bin/usage-limit.mjs');
const keyA = join(T, 'keys', 'plus.key'), keyB = join(T, 'keys', 'work.key');
mkdirSync(join(T, 'keys'), { recursive: true });
const subA = { ...goRow({ name: 'plus', dir: keyA, source: 'bench', seq: 0, account: 'a@example.com', plan: 'Go Plus', model: 'opencode-go/kimi-k3' }), n: 6 };
const subB = { ...goRow({ name: 'work', dir: keyB, source: 'file', seq: 1, account: 'b@example.com', plan: 'Go', model: 'opencode-go/kimi-k3' }), n: 7 };
const ago = (h) => new Date(now - h * H).toISOString();
const spent = (id, h, usd, more = {}) => ({ id, account: goAccount.key, name: goAccount.name, model: 'opencode-go/kimi-k3', limit: 15, at: ago(h + 0.1), ended: ago(h), allowance: usd, ...more });
const goLines = [spent('a1', 1, 0.3), spent('a2', 100, 1.2), spent('a3', 400, 3), spent('b1', 2, 3, { keyFile: keyB }), spent('old', 800, 9)];
const limit15 = { limit: 15 };
const readA = G.goReading({ sub: subA, entries: goLines, limit: limit15, benchKey: keyA, now });
const readB = G.goReading({ sub: subB, entries: goLines, limit: limit15, benchKey: keyA, now });
const secs = (h, w) => Math.ceil((now - h * H + w * H) / 1000);
t('DS-1276 AC1 the 5-hour window: its own spend, resetting when its oldest ages out', JSON.stringify(readA.five_hour), JSON.stringify({ used: 10, resetsAt: secs(1, 5), limited: false, usd: 0.3, size: 3 }));
t('DS-1276 AC1 the 7-day window counts the week\'s spend', JSON.stringify([readA.seven_day.used, readA.seven_day.resetsAt]), JSON.stringify([20, secs(100, 168)]));
t('DS-1276 AC1 the monthly window counts the month\'s, not older', JSON.stringify([readA.monthly.used, readA.monthly.resetsAt]), JSON.stringify([30, secs(400, 720)]));
t('DS-1276 AC1 a second subscription reads only the lines spent on its own key', JSON.stringify([readB.five_hour.used, readB.seven_day.used, readB.monthly.used]), JSON.stringify([100, 40, 20]));
// The bench key's allowance guard counts only the bench key's spend: a repo's own subscription key fills
// its own windows, never the bench's for the same model.
const subLines = [...goLines, spent('s1', 1, 2, { keyFile: keyB, subscription: true }), spent('s2', 1, 0.5, { keyFile: keyA, subscription: true })];
const benchSide = Q.benchLines(subLines, keyA);
t('DS-1277 the bench guard reads every line but a subscription worker\'s on another key', benchSide.map((e) => e.id).join(' '), 'a1 a2 a3 b1 old s2');
t('DS-1277 so a second subscription\'s spend leaves the bench key\'s 5-hour window as it was', Q.goUse(benchSide, goAccount, 15, now).windows[0].used, 3.8);
t('DS-1277 a lever worker\'s line on the key its providers file names is counted, whatever the default file names', Q.benchLines([spent('l1', 1, 1, { keyFile: join(T, 'other.key') })], keyA).length, 1);
t('DS-1277 with no bench key, a subscription worker\'s line is not the bench\'s', Q.benchLines(subLines, null).map((e) => e.id).join(' '), 'a1 a2 a3 b1 old');
t('DS-1276 AC2 the row carries the subscription\'s account and plan', JSON.stringify([readA.account, readA.plan, readB.account, readB.plan]), JSON.stringify(['a@example.com', 'Go Plus', 'b@example.com', 'Go']));
const fakeFetch = (status) => async (url, o) => ({ status, ok: status >= 200 && status < 300, url, auth: o.headers.Authorization });
writeFileSync(keyA, 'k-plus\n');
chmodSync(keyA, 0o600);
let asked = null;
const okCheck = await G.checkGoKey(subA, { fetch: async (url, o) => { asked = [url, o.headers.Authorization]; return { status: 200, ok: true }; } });
t('DS-1276 AC2 a key OpenCode accepts, asked on its usage endpoint with the key', JSON.stringify([okCheck.state, asked]), JSON.stringify(['accepted', [G.GO_USAGE_URL, 'Bearer k-plus']]));
const refused = await G.checkGoKey(subA, { fetch: fakeFetch(401) });
t('DS-1276 AC3 a 401 is key refused', JSON.stringify(refused), JSON.stringify({ state: 'refused', why: 'OpenCode answered 401: the key is not valid' }));
t('DS-1276 AC3 a 403 is key refused too', (await G.checkGoKey(subA, { fetch: fakeFetch(403) })).state, 'refused');
t('DS-1276 AC3 a server error is not a refusal', (await G.checkGoKey(subA, { fetch: fakeFetch(502) })).state, 'error');
t('DS-1276 AC3 no key file is no key, and nothing is asked', (await G.checkGoKey(subB, { fetch: () => { throw new Error('asked'); } })).state, 'missing');
writeFileSync(keyA, 'k-plus\nk-two\n');
t('a key file of two lines is refused by name, the key never printed, and nothing is asked', JSON.stringify(await G.checkGoKey(subA, { fetch: () => { throw new Error('asked'); } })),
  JSON.stringify({ state: 'missing', why: `its key file ${subA.folder} does not hold one key on one line` }));
writeFileSync(keyA, 'k-plus\n');
const leak = await G.checkGoKey(subA, { fetch: async () => { throw Object.assign(new TypeError('"Bearer k-plus" is an invalid header value'), { cause: { code: 'ERR_INVALID_ARG' } }); } });
t('a failed fetch names its code, never its message, which can quote the key', JSON.stringify([leak.state, leak.why.includes('k-plus'), leak.why]), JSON.stringify(['error', false, 'OpenCode could not be reached: ERR_INVALID_ARG']));
// DS-1281 AC3 (as amended 2026-12-05): an accepted key's check carries OpenCode's own windows, from its
// usage response as recorded in fixtures/opencode-go-usage.json, and the row shows them over the ledger's.
const usageFx = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-usage.json', import.meta.url), 'utf8'));
const isoSecs = (s) => Math.ceil(Date.parse(s) / 1000);
const fxWin = (name) => usageFx.body.usage[name];
const withUsage = await G.checkGoKey(subA, { fetch: async () => ({ status: 200, ok: true, json: async () => usageFx.body }) });
t('DS-1281 AC3 the recorded usage response gives each window its status, percent and reset', JSON.stringify([withUsage.state, withUsage.usageWhy, withUsage.usage]), JSON.stringify(['accepted', null, {
  five_hour: { used: fxWin('rolling').percent, resetsAt: isoSecs(fxWin('rolling').resetsAt), status: 'ok', limited: false },
  seven_day: { used: fxWin('weekly').percent, resetsAt: isoSecs(fxWin('weekly').resetsAt), status: 'ok', limited: false },
  monthly: { used: fxWin('monthly').percent, resetsAt: isoSecs(fxWin('monthly').resetsAt), status: 'ok', limited: false } }]));
const fxRead = G.goReading({ sub: subA, entries: goLines, limit: limit15, check: withUsage, benchKey: keyA, now });
t('DS-1281 AC3 OpenCode\'s windows stand over the ledger\'s, with its plan', JSON.stringify([fxRead.five_hour.used, fxRead.seven_day.used, fxRead.monthly.used, fxRead.plan, fxRead.at != null]),
  JSON.stringify([0, 24, 12, 'Go Plus', true]));
t('DS-1281 AC3 a subscription that ran nothing still shows OpenCode\'s windows', G.goReading({ sub: { ...subB, name: 'fresh', dir: join(T, 'keys', 'fresh.key'), n: 9 }, entries: goLines, limit: limit15, check: withUsage, benchKey: keyA, now }).seven_day.used, 24);
t('DS-1281 a body with no usage object reads as no usage, saying why, and the key still accepted', JSON.stringify(G.parseGoUsage({ error: 'x' })), JSON.stringify({ why: 'its usage response has no usage object' }));
t('DS-1281 a malformed window is not guessed at', G.parseGoUsage({ usage: { weekly: { status: 'ok', percent: '24', resetsAt: 'x' } } }).why, 'its usage response\'s weekly window is not { status, percent, resetsAt }');
t('DS-1495 the meter reading is the recorded usage response\'s monthly window', JSON.stringify(G.meterOf({ state: 'accepted', usage: G.parseGoUsage(usageFx.body).windows })),
  JSON.stringify({ monthly: 12, resetsAt: isoSecs(fxWin('monthly').resetsAt) }));
t('DS-1495 a key refused is the meter\'s error', G.meterOf({ state: 'refused', why: 'OpenCode answered 401: the key is not valid' }).why, 'OpenCode answered 401: the key is not valid');
t('DS-1281 a window left out is no data', JSON.stringify(G.parseGoUsage({ usage: { weekly: fxWin('weekly') } }).windows.five_hour), 'null');
const notJson = await G.checkGoKey(subA, { fetch: async () => ({ status: 200, ok: true, json: async () => { throw new SyntaxError('x'); } }) });
t('DS-1281 a 200 that is not JSON still accepts the key, with no usage', JSON.stringify([notJson.state, notJson.usage]), JSON.stringify(['accepted', null]));
// The walk and the synchronous start share the key check despite an overfull ledger.
const { subscriptionStanding } = await import("../desk/bin/worker-endpoint.mjs");
const disagreementLedger = join(T, "disagreement.jsonl");
Q.record({ id: "overcount", account: "opencode-go:" + subA.model, keyFile: subA.dir,
  at: new Date(now).toISOString(), ended: new Date(now).toISOString(), allowance: 200 }, disagreementLedger);
const gateOpts = { subs: [subA], ledger: disagreementLedger, rows: [], now };
const openGate = await G.goStartGate(subA, { ...gateOpts, check: async () => withUsage });
t("DS-1855 AC1 the ledger alone refuses Go", subscriptionStanding(subA, 15, { ledger: disagreementLedger, now }).why != null, true);
t("DS-1855 AC1 the gate accepts OpenCode figures", openGate.why, null);
t("DS-1855 AC1 its retained check lets the start through", subscriptionStanding(subA, 15, { ledger: disagreementLedger, now, check: openGate.check }).why, null);
const { walkChain } = await import("../desk/bin/pass/limit-chain.mjs");
const chainSubs = { go: [subA], logins: [{ tool: "codex", name: "cx", dir: "/cx", rule: "default" }] };
const walkGo = (gate) => walkChain({ fallback: { order: ["go", "codex"] }, subs: chainSubs,
  endpointGate: async () => gate, codexState: () => ({ unusable: null, until: null }), now });
t("DS-1855 AC1 the fallback selects Go", (await walkGo(openGate)).pick?.vendor, "go");
const fullCheck = { state: "accepted", usage: { seven_day: { used: 100, limited: true, resetsAt: Math.ceil(now / 1000) + 3600 } } };
const fullGate = await G.goStartGate(subA, { ...gateOpts, check: async () => fullCheck });
t("DS-1855 AC2 OpenCode weekly limit holds Go", fullGate.kind, "limit");

const nextVendor = await walkGo(fullGate);
t("DS-1855 AC2 the fallback tries Codex next", nextVendor.pick?.vendor, "codex");
t("DS-1855 AC2 the skip names Go weekly limit", nextVendor.skipped[0]?.why.includes("7-day limit"), true);

const limitedUse = G.parseGoUsage({ usage: { ...usageFx.body.usage, rolling: { status: 'rate_limited', percent: 100, resetsAt: new Date(now + 2 * H).toISOString() } } }).windows;
const limitedRead = G.goReading({ sub: subA, entries: [], limit: limit15, check: { state: 'accepted', usage: limitedUse, at: now }, benchKey: keyA, now });
t('DS-1281 a window OpenCode says is not ok holds the start gate until its reset', G.goStartWhy(limitedRead, now), `at its 5-hour limit until ${resetText(Math.ceil((now + 2 * H) / 1000))}`);
t('DS-1281 and the readings row names OpenCode\'s status', G.goReadingsText([{ login: subA, reading: limitedRead }], now).includes('5h at its limit (rate_limited) until'), true);
const refusedRead = G.goReading({ sub: subA, entries: goLines, limit: limit15, check: refused, benchKey: keyA, now });
t('DS-1276 AC3 a refused key starts nothing, whatever its windows say', G.goStartWhy(refusedRead, now), 'key refused (OpenCode answered 401: the key is not valid)');
t('DS-1276 AC3 and its row says so, and that desk starts nothing on it', [/^#6 plus  a@example\.com · Go Plus · opencode-go\/kimi-k3 · key refused · 5h 10%/, / · starts nothing: key refused \(OpenCode answered 401: the key is not valid\)$/]
  .map((re) => re.test(G.goReadingsText([{ login: subA, reading: refusedRead }], now))).join(), 'true,true');
const idle = { ...subB, name: 'idle', dir: join(T, 'keys', 'idle.key'), n: 8 };
const idleRead = G.goReading({ sub: idle, entries: goLines, limit: limit15, benchKey: keyA, now });
t('DS-1276 AC4 a subscription that ran no worker is no data, not 0%', JSON.stringify([idleRead.at, idleRead.five_hour, idleRead.seven_day, idleRead.monthly]), '[null,null,null,null]');
t('DS-1276 AC4 and its row says no data', G.goReadingsText([{ login: idle, reading: idleRead }]), '#8 idle  b@example.com · Go · opencode-go/kimi-k3 · no data');
t('DS-1276 AC4 a window with no spend in it, on a subscription that has run, is 0% with no reset', JSON.stringify(G.goReading({ sub: subA, entries: [spent('a9', 50, 0.3)], limit: limit15, benchKey: keyA, now }).five_hour),
  JSON.stringify({ used: 0, resetsAt: null, limited: false, usd: 0, size: 3 }));
t('DS-1276 AC5 a 5-hour window at 100% answers the start gate with its reset', G.goStartWhy(readB, now), `at its 5-hour limit until ${resetText(secs(2, 5))}`);
t('DS-1276 AC5 a window with room starts', G.goStartWhy(readA, now), null);
t('DS-1276 AC5 the readings row gives the start gate\'s answer', G.goReadingsText([{ login: subB, reading: readB }], now).endsWith(` · starts nothing: at its 5-hour limit until ${resetText(secs(2, 5))}`), true);
t('a subscription with room has no start refusal on its row', G.goReadingsText([{ login: subA, reading: readA }], now).includes('starts nothing'), false);
t('a run whose spend was never recorded makes the reading unreadable, as it holds the bench', /has no allowance recorded/.test(G.goReading({ sub: subA, entries: [spent('u', 1, null)], limit: limit15, benchKey: keyA, now }).why), true);
// DS-1274 (DS-1276 AC2): a row that names no plan takes the plan table's that serves its model.
t('DS-1276 AC2 a row with no plan reads the plan table\'s', G.goReading({ sub: { ...subA, plan: null }, entries: goLines, limit: { limit: 15, plan: 'Go Plus' }, benchKey: keyA, now }).plan, 'Go Plus');
t('DS-1276 AC2 the row\'s own plan comes first', G.goReading({ sub: subB, entries: goLines, limit: { limit: 15, plan: 'Go Plus' }, benchKey: keyA, now }).plan, 'Go');
t('DS-1276 AC2 the plan table names its row\'s plan with the limit', JSON.stringify(Q.goLimit({ ok: true, path: 'p', plans: [{ provider: 'OpenCode', plan: 'Go Plus', windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: 'opencode-go/kimi-k3' }] }] }, { model: 'opencode-go/kimi-k3' })), JSON.stringify({ limit: 60, plan: 'Go Plus' }));
// A row whose plan the newest bench report's plan table names takes that plan's monthly limit.
const monthly = (size) => [{ name: 'monthly', hours: 720, size, unit: 'usd' }];
const goTable = { ok: true, path: 'new.json', plans: [
  { provider: 'OpenCode', plan: 'Go', windows: monthly(12), serves: [{ model: 'opencode-go/kimi-k3' }] },
  { provider: 'OpenCode', plan: 'Go Plus', windows: monthly(60), serves: [{ model: 'opencode-go/kimi-k3', windows: monthly(45) }] },
  { provider: 'Anthropic', plan: 'Max', windows: monthly(100), serves: [{ model: 'claude-opus-5-5' }] }] };
const oldTable = { ok: true, path: 'old.json', plans: [{ provider: 'OpenCode', plan: 'Go', windows: monthly(5), serves: [{ model: 'opencode-go/kimi-k3' }] }] };
const benchRows = [{ report: 'r1', plans: 'old.json', arms: [{ arm: 'kimi', model: 'opencode-go/kimi-k3' }] }, { report: 'r2', plans: 'new.json', arms: [{ arm: 'opus', model: 'claude-opus-5-5' }] }];
const tables = (p) => (p === 'new.json' ? goTable : oldTable);
t('DS-1696 AC3 the row\'s plan sets the limit, from the newest report\'s plan table', JSON.stringify(G.subscriptionLimit({ ...subB, plan: 'go' }, { rows: benchRows, plansOf: tables })), JSON.stringify({ limit: 12, plan: 'Go' }));
t('DS-1696 AC3 a plan\'s own entry for the model stands over its windows', G.subscriptionLimit({ ...subA, plan: 'Go Plus' }, { rows: benchRows, plansOf: tables }).limit, 45);
t('DS-1696 AC3 and the reading measures the windows against it', G.goReading({ sub: subB, entries: goLines, limit: G.subscriptionLimit(subB, { rows: benchRows, plansOf: tables }), benchKey: keyA, now }).monthly.size, 12);
t('DS-1696 a row with no plan still reads the table of the report that ran its model', G.subscriptionLimit({ ...subA, plan: null }, { rows: benchRows, plansOf: tables }).limit, 5);
t('DS-1696 AC3 a row with a plan and no model yet still takes that plan\'s limit', JSON.stringify(G.subscriptionLimit({ ...subB, model: null, plan: 'go' }, { rows: benchRows, plansOf: tables })), JSON.stringify({ limit: 12, plan: 'Go' }));
t('DS-1696 a row with neither a plan nor a model says it has no model', G.subscriptionLimit({ ...subB, model: null, plan: null }, { rows: benchRows, plansOf: tables }).why, 'it codes with no model yet');
t('DS-1696 a plan the table no longer names falls back to that too', G.subscriptionLimit({ ...subA, plan: 'Go Ultra' }, { rows: benchRows, plansOf: tables }).limit, 5);
t('DS-1696 AC4 the Go plans a table names, an OpenCode provider\'s or one serving a Go model', Q.goPlans(goTable).map((p) => p.plan).join(', '), 'Go, Go Plus');
t('DS-1696 the newest report naming a plan table is read', G.newestPlans([...benchRows, { report: 'r3', arms: [] }], tables).path, 'new.json');
t('DS-1696 no report naming one says so', G.newestPlans([{ report: 'r0', arms: [] }], tables).why, 'no bench report names a plan table');
// DS-1274: one unreadable line holds the subscription, however little its known lines spent, as the
// bench gate holds the bench key, so no start goes past a cap the ledger cannot read.
const unread = G.goReading({ sub: subB, entries: [...goLines, spent('u', 1, null, { keyFile: keyB })], limit: limit15, benchKey: keyA, now });
t('DS-1274 a Go reading with a spend never recorded starts nothing, saying why', /^unreadable, so held as at its limit \(run u .*has no allowance recorded/.test(G.goStartWhy(unread, now) ?? ''), true);
t('DS-1274 nor does one whose allowance cannot be read', G.goStartWhy(G.goReading({ sub: subA, entries: goLines, limit: { why: 'no row' }, benchKey: keyA, now }), now),
  'unreadable, so held as at its limit (its allowance cannot be read: no row)');
t('DS-1274 a refused key still comes first', G.goStartWhy({ ...unread, key: 'refused', keyWhy: 'x' }, now), 'key refused (x)');
t('a model with no limit says why', G.goReading({ sub: subA, entries: goLines, limit: { why: 'no row' }, benchKey: keyA, now }).why, 'its allowance cannot be read: no row');
t('a subscription with no model is no data', G.goReading({ sub: { ...subA, model: null }, entries: goLines, limit: limit15, benchKey: keyA, now }).at, null);
const { spawnSync } = await import('node:child_process');
const cli = spawnSync(process.execPath, [new URL('../desk/bin/go-usage.mjs', import.meta.url).pathname, 'readings'], { encoding: 'utf8', env: process.env });
t('the readings command runs, saying when there is no Go subscription', `${cli.status} ${cli.stdout.trim()}`, '0 no OpenCode Go subscription');
// AC6: the bench gate reads the ledger per model as before, a subscription's tag changing nothing.
t('DS-1276 AC6 the bench gate counts every line of the model, tagged or not', Q.goUse(goLines, goAccount, 15, now).windows.map((w) => w.pct).join(','), '110,60,50');

// DS-1450: the account a reading belongs to, beside the per-login key the ledger keeps.
t('DS-1450 AC5 a Claude login whose account cannot be read is its own account, marked', claudeAccount.account, `${claudeAccount.login.name} (account unknown)`);
t('DS-1450 AC1 a run\'s quota record carries the account its reading belongs to', `${nextEnd.quota.account} / ${nextEnd.quota.onAccount}`, `${claudeAccount.name} / ${claudeAccount.account}`);
const twoDir = join(T, 'home', '.claude-logins', 'two');
mkdirSync(twoDir, { recursive: true });
writeFileSync(join(twoDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'Me@X.io' } }));
writeFileSync(join(T, 'home', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@x.io' } }));
const onTwo = Q.accountFor('claude', { CLAUDE_CONFIG_DIR: twoDir }), onDefault = Q.accountFor('claude', {});
t('DS-1450 two logins on one account: each reading belongs to that account, the ledger key stays the login', `${onTwo.account} ${onDefault.account} ${onTwo.key === onDefault.key}`, 'me@x.io me@x.io false');
t('DS-1450 an OpenCode Go model keeps no login account', 'account' in goAccount, false);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench quota checks passed');
