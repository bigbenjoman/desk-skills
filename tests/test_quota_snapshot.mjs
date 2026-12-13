// suite: quota snapshot (each subscription's quota use once a day, and the report that sets it beside entered cash)
// layer: L2
// covers: desk/bin/quota-snapshot.mjs tests/fixtures/quota-billing.md tests/fixtures/usage-limit-allowed.json tests/fixtures/opencode-go-usage.json
// A scratch HOME with a Claude, a Codex and an OpenCode Go subscription. The Claude reading is the
// recorded rate_limit_event, the Go one the recorded usage response, the Codex one a rollout log in the
// shape Codex writes. No probe or network call leaves the suite: both are stubbed, or a fake claude runs.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures');
const SCRIPT = join(HERE, '..', 'desk', 'bin', 'quota-snapshot.mjs');
const T = scratch('quota-snapshot-');
const H = join(T, 'home');
for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BILLING']) delete process.env[k];
Object.assign(process.env, { HOME: H, DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_USAGE_DIR: join(T, 'usage'), DESK_LOCK_DIR: join(T, 'locks') });
const CLAUDE = join(H, '.claude-logins', 'work'), CODEX = join(H, '.codex');
for (const d of [CLAUDE, join(CODEX, 'sessions', '2026', '10', '21'), process.env.DESK_USAGE_DIR, process.env.DESK_LOCK_DIR, process.env.DESK_CONFIG_ROOT]) mkdirSync(d, { recursive: true });
writeFileSync(process.env.DESK_SUBSCRIPTIONS, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| `claude` | `work` | `~/.claude-logins/work` | `default` |',
  '| `codex` | `default` | `~/.codex` | `default` |', '| `opencode-go` | `main` | `~/.config/desk/opencode-logins/main.key` | `unused` |', '',
  '## Fees', '', '| Tool | Name | Plan | Monthly fee (USD) |', '|---|---|---|---|', '| `claude` | `work` | `Max` | `200` |', '| `codex` | `default` | `Plus` | `20` |', ''].join('\n'));

const S = await import(SCRIPT);
const { parseGoUsage } = await import('../desk/bin/go-usage.mjs');

// An hour before the recorded Claude event's 5-hour window resets, in October 2026.
const NOW = (1792576200 - 3600) * 1000;
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const today = iso(NOW).split('T')[0];
const touch = (p, ms) => utimesSync(p, ms / 1000, ms / 1000);
const probeLog = join(process.env.DESK_USAGE_DIR, 'probe.work.log');
const claudeReading = (ms) => { copyFileSync(join(FIX, 'usage-limit-allowed.json'), probeLog); touch(probeLog, ms); };
const rollout = join(CODEX, 'sessions', '2026', '10', '21', 'rollout-a.jsonl');
const codexReading = (ms) => {
  writeFileSync(rollout, `${JSON.stringify({ timestamp: iso(ms), type: 'event_msg', payload: { type: 'token_count', rate_limits: {
    primary: { used_percent: 31, window_minutes: 10080, resets_at: (NOW + 3 * DAY) / 1000 }, secondary: null, plan_type: 'plus', rate_limit_reached_type: null } } })}\n`);
  touch(rollout, ms);
};
const goBody = JSON.parse(readFileSync(join(FIX, 'opencode-go-usage.json'), 'utf8')).body;
const goOk = async () => ({ state: 'accepted', usage: parseGoUsage(goBody).windows, usageWhy: null, at: NOW });
const noProbe = () => { throw new Error('probed'); };
let n = 0;
const take = (opts = {}) => S.takeSnapshot({ path: join(T, `snap${n++}.jsonl`), now: () => NOW, probe: noProbe, checkGo: goOk, ...opts });
const used = (r) => Object.fromEntries(Object.entries(r.windows).map(([k, w]) => [k, w.used]));

// ---- AC1: one row per subscription, with its use per window and the time read
claudeReading(NOW - 60_000);
codexReading(NOW - 2 * 3600 * 1000);
const path = join(T, 'ac1.jsonl');
await take({ path });
const rows = S.readSnapshots(path);
t('AC1 one row per subscription', rows.map((r) => [r.day, r.kind, r.name]), [[today, 'claude', 'work'], [today, 'codex', 'default'], [today, 'opencode-go', 'main']]);
t('AC1 each row holds the quota used per window', rows.map(used), [{ five_hour: 1, seven_day: 43 }, { five_hour: null, seven_day: 31 }, { five_hour: 0, seven_day: 24, monthly: 12 }]);
t('AC1 each row holds the time of its reading, not of the snapshot', rows.map((r) => r.read_at), [iso(NOW - 60_000), iso(NOW - 2 * 3600 * 1000), iso(NOW)]);
t('AC1 a window the plan lacks says so', rows[1].windows.five_hour, { used: null, resets_at: null, why: 'its plan has no 5-hour window' });
await take({ path, checkGo: noProbe });
t('a later run the same day reads nothing and adds no row', S.readSnapshots(path).length, 3);
await take({ path, now: () => NOW + DAY, probe: () => ({ ok: false, why: 'refused' }) });
t('the next day records a row each again', S.readSnapshots(path).length, 6);

// ---- AC2: a failed reading records the reason and no number
rmSync(probeLog);
rmSync(rollout);
let probes = 0;
const bad = (await take({ probe: () => { probes++; return { ok: false, why: 'OAuth token revoked' }; }, checkGo: async () => ({ state: 'refused', why: 'OpenCode answered 401: the key is not valid' }) })).rows;
t('AC2 each failed reading records its reason', bad.map((r) => r.why), ['OAuth token revoked', 'no Codex session log under it holds a usage reading', 'OpenCode answered 401: the key is not valid']);
t('AC2 no number, never a zero, and no reading time', bad.map((r) => [...new Set(Object.values(used(r)))].concat(r.read_at)), [[null, null], [null, null], [null, null]]);
t('an idle Claude login is probed once', probes, 1);
const thrown = (await take({ probe: noProbe, checkGo: noProbe })).rows;
t('AC2 a reader that throws is a failed reading, and the others still run', thrown.map((r) => [r.why, used(r).seven_day]), [['its reading failed: probed', null], ['no Codex session log under it holds a usage reading', null], ['its reading failed: probed', null]]);
t('a probe that leaves a reading is recorded', used((await take({ probe: () => { claudeReading(NOW); return { ok: true }; } })).rows[0]), { five_hour: 1, seven_day: 43 });
const late = (1792576200 + 60) * 1000;
claudeReading(late - 3600 * 1000);
t('a window past its reset is no reading, with no probe while the 7-day one stands', (await take({ now: () => late })).rows[0].windows.five_hour, { used: null, resets_at: null, why: 'the window has reset since its last reading' });

// ---- which subscriptions there are
rmSync(CLAUDE, { recursive: true });
t('a listed subscription whose folder is gone still has its row', S.quotaSubscriptions().map((s) => `${s.tool} ${s.name}`), ['claude work', 'codex default', 'opencode-go main']);
mkdirSync(CLAUDE);
t('with no file and no tool folder there is none', S.quotaSubscriptions(join(T, 'none.md')).filter((s) => s.tool === 'claude'), []);

// ---- AC5: each day's use is the rise since the day before
const row = (kind, name, day, pct, resets = '2026-10-24T00:00:00.000Z') => ({ v: 1, day, at: `${day}T00:05:00.000Z`, kind, name, read_at: `${day}T00:00:00.000Z`,
  windows: { seven_day: pct == null ? { used: null, resets_at: null, why: 'signed out' } : { used: pct, resets_at: resets } }, why: pct == null ? 'signed out' : null });
t('AC5 the rise since the day before', S.dayUse(row('claude', 'w', 'd', 12.3), row('claude', 'w', 'd', 10)), 2.3);
t('a fall is a reset: the new use', S.dayUse(row('claude', 'w', 'd', 4), row('claude', 'w', 'd', 90)), 4);
t('a moved reset is a reset though the use rose', S.dayUse(row('claude', 'w', 'd', 15, '2026-10-31T00:00:00.000Z'), row('claude', 'w', 'd', 10)), 15);
t('a reset a second apart is the same window', S.dayUse(row('claude', 'w', 'd', 15, '2026-10-24T00:00:01.000Z'), row('claude', 'w', 'd', 10)), 5);
t('no number on either day is unknown', [S.dayUse(row('claude', 'w', 'd', null), row('claude', 'w', 'd', 1)), S.dayUse(row('claude', 'w', 'd', 1), row('claude', 'w', 'd', null)), S.dayUse(row('claude', 'w', 'd', 1), undefined)], [null, null, null]);

const days = [15, 16, 17, 18, 19, 20, 21].map((d) => `2026-10-${d}`);
const snapshots = [
  ...days.map((d, i) => row('claude', 'work', d, [10, 15, 15, 30.5, 2, 8, 9][i], i < 4 ? undefined : '2026-10-31T00:00:00.000Z')),
  ...days.map((d, i) => row('codex', 'default', d, [1, 2, null, 4, 5, 6, 7][i])),
];
const snapFile = S.snapshotsPath();
writeFileSync(snapFile, snapshots.map((r) => `${JSON.stringify(r)}\n`).join(''));
const billing = S.readBilling(join(FIX, 'quota-billing.md'));
const report = S.reportLines({ subs: S.quotaSubscriptions(), snapshots: S.readSnapshots(), billing, now: Date.parse('2026-10-21T12:00:00Z'), file: '/x/billing.md' });
const cells = (start) => report.filter((l) => l.startsWith(`  ${start}`)).map((l) => l.trim().split(/ {2,}/));
t('AC5 the report shows the seven days', cells('SUBSCRIPTION')[0], ['SUBSCRIPTION', ...days]);
t('AC5 each day\'s share, the first unknown with no day before it', cells('claude work')[0], ['claude work', 'unknown', '5%', '0%', '15.5%', '2%', '6%', '1%']);
t('AC5 a day with no number leaves it and the next unknown', cells('codex default')[0], ['codex default', 'unknown', '1%', 'unknown', 'unknown', '1%', '1%', '1%']);
t('the failed day is named with its reason', report.includes('  2026-10-17 codex default: signed out'), true);

// ---- AC3, AC4: cash only as entered
t('AC3 the fee and overage entered, per month', cells('claude work').slice(1), [['claude work', '2026-10', '$200.00', '$12.50'], ['claude work', '2026-11', '$200.00', '$0.00']]);
t('AC4 a subscription with no entry is unknown, whatever its standing fee', cells('codex default').slice(1), [['codex default', '2026-10', 'unknown', 'unknown'], ['codex default', '2026-11', 'unknown', 'unknown']]);
t('AC4 a blank overage is unknown beside its fee, and a month with no entry is unknown', cells('opencode-go main').slice(1), [['opencode-go main', '2026-10', '$40.00', 'unknown'], ['opencode-go main', '2026-11', 'unknown', 'unknown']]);
t('a row desk cannot read is named', billing.errors, ['line 10: codex default: month "2026-13" is not YYYY-MM', 'line 11: codex default: fee "lots" is not dollars', 'line 12: claude work repeats 2026-10']);
t('a table under other columns is named, not skipped in silence', S.parseBilling('| Tool | Name | Fee |\n|---|---|---|\n| claude | work | 200 |').errors.length, 1);

// ---- the command line
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
const cli = run(['report']);
t('report runs with no billing file, every month unknown', [cli.status, /no such file yet/.test(cli.stdout), /\$/.test(cli.stdout.split('Cash per month')[1].split('\n').slice(1).join('\n'))], [0, true, false]);
const bin = join(T, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "not signed in" >&2\nexit 1\n');
chmodSync(join(bin, 'claude'), 0o755);
rmSync(probeLog, { force: true });
rmSync(snapFile);
const ran = run(['run'], { PATH: `${bin}:${process.env.PATH}` });
t('run records every subscription and says which has no reading', [ran.status, S.readSnapshots().map((r) => r.why != null), /claude work has no reading: claude exited 1 with no answer: not signed in/.test(ran.stdout)], [0, [true, true, true], true]);
t('a second run the same day says nothing', run(['run']).stdout, '');
t('a usage error exits 2', run([]).status, 2);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
