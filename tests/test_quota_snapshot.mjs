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

// ---- DS-1876: a month's use, and how many attempts an allowance has room for. Every reading is made up.
const HOUR = 3_600_000;
const week = (read_at, pct, resets) => ({ v: 1, day: read_at.split('T')[0], at: read_at, kind: 'claude', name: 'plan', read_at, windows: { seven_day: { used: pct, resets_at: resets } }, why: null });
const [W1, W2, W3] = ['2026-11-08T00:00:00Z', '2026-11-15T00:00:00Z', '2026-11-22T00:00:00Z'];
const NOV = [week('2026-11-01T00:00:00Z', 0, W1), week('2026-11-07T23:00:00Z', 60, W1), week('2026-11-15T00:30:00Z', 0, W3), week('2026-11-21T00:00:00Z', 40, W3), week('2026-12-01T00:00:00Z', 0, '2026-12-06T00:00:00Z')];
const month = (rows, m = '2026-11') => S.monthUse(rows, 'claude plan', m);
// Unseen: 40 left of the first week, all of the second, 60 left of the third and all of the fourth.
t('DS-1876 AC3 a month\'s use is a range: what was read, and that with every unread stretch used in full', month(NOV), { low: 100, high: 400, capacity: 428.6, readings: 5 });
const hourGaps = [week('2026-11-01T00:00:00Z', 0, W1), week('2026-11-07T23:00:00Z', 60, W1), week('2026-11-09T00:00:00Z', 5, '2026-11-15T01:00:00Z'), week('2026-11-14T00:00:00Z', 100, '2026-11-15T01:00:00Z'),
  week('2026-11-22T00:00:00Z', 100, '2026-11-22T02:00:00Z'), week('2026-11-29T01:00:00Z', 100, '2026-11-29T03:00:00Z'), week('2026-12-01T00:00:00Z', 0, '2026-12-06T03:00:00Z')];
t('DS-1876 AC3 an hour between two windows has no room for another: only the 40 left of the first is unread', month(hourGaps), { low: 360, high: 400, capacity: 428.6, readings: 7 });
t('DS-1876 a reading recorded twice, or another subscription\'s, changes nothing', month([...NOV, NOV[1], { ...NOV[1], name: 'other', windows: { seven_day: { used: 99, resets_at: W1 } } }]), month(NOV));
t('DS-1876 AC3 days before the first reading and after the last are unread, not unused', month([week('2026-11-10T00:00:00Z', 20, W2), week('2026-11-12T00:00:00Z', 30, W2)]), { low: 30, high: 428.6, capacity: 428.6, readings: 2 });
t('DS-1876 what a window opened before the month held may be the month before\'s', month([week('2026-11-02T00:00:00Z', 20, '2026-11-05T00:00:00Z'), week('2026-11-04T00:00:00Z', 30, '2026-11-05T00:00:00Z')]).low, 10);
t('DS-1876 AC2 one reading, or none in the month, gives no figure', [month(NOV.slice(0, 1)), month(NOV, '2026-08')], [{ why: 'too_few_readings', readings: 1 }, { why: 'too_few_readings', readings: 0 }]); // cut-ok: a list

const START = Date.parse('2026-12-01T00:00:00Z');
const later = (h) => new Date(START + h * HOUR).toISOString();
const samples = (n, five, seven, ms = HOUR) => Array.from({ length: n }, () => ({ points: { five_hour: five, seven_day: seven }, ms }));
const room = (windows, o = {}) => S.capacityEstimate({ row: { read_at: later(-1), windows }, samples: samples(20, 10, 2), now: START, until: START + 168 * HOUR, ...o });
const FIVE = { used: 0, resets_at: later(5) }, SEVEN = { used: 40, resets_at: later(200) }, UNREAD = { used: null, resets_at: null, why: 'signed out' };
const full = room({ five_hour: FIVE, seven_day: SEVEN });
t('DS-1876 AC3 60 points left at 2 an attempt is 30 attempts, held by the 7-day window', [full.status, full.attempts, full.limiting], ['estimated', { low: 30, mid: 30, high: 30 }, { window: 'seven_day', certain: true }]);
t('DS-1876 AC3 every window is held to at once: at 50 points of each 5 hours, two in each until the time is up', (({ attempts, limiting }) => [attempts.mid, limiting.window])(room({ five_hour: FIVE, seven_day: SEVEN }, { samples: samples(20, 50, 1), until: START + 20 * HOUR })), [8, 'five_hour']);
t('DS-1876 with room to spare it is time that limits', (({ attempts, limiting }) => [attempts.mid, limiting.window])(room({ five_hour: FIVE, seven_day: SEVEN }, { samples: samples(20, 1, 1), until: START + 20 * HOUR, slots: 2 })), [40, 'time']);
const partial = room({ five_hour: UNREAD, seven_day: SEVEN });
t('DS-1876 AC3 a window with no reading widens the estimate and is named with its reason', [partial.status, partial.attempts.mid, partial.limiting.window, partial.uncertainty.some((x) => x.startsWith('five_hour has no reading (signed out)'))], ['estimated', null, 'seven_day', true]);
const blind = room({ five_hour: FIVE, seven_day: UNREAD });
t('DS-1876 AC3 with the 7-day window unread, the low figure is none and the high one is what an empty window holds', [blind.attempts, blind.limiting], [{ low: 0, mid: null, high: 50 }, { window: 'seven_day', certain: true }]);
t('DS-1876 AC3 the assumptions come with it', [full.assumptions.length, full.sample, full.uncertainty], [3, { attempts: 20, left_out: 0 }, [`what was used since the reading at ${later(-1)} is not counted`]]);
t('DS-1876 a reading whose window has reset is no reading', room({ five_hour: { used: 5, resets_at: later(-2) }, seven_day: SEVEN }).uncertainty[0].startsWith('five_hour has no reading (the window has reset'), true);
t('DS-1876 a window the plan lacks holds nothing back', (({ attempts, uncertainty }) => [attempts.mid, uncertainty.length])(room({ five_hour: { used: null, why: 'its plan has no 5-hour window' }, seven_day: SEVEN }, { samples: samples(20, null, 2) })), [30, 1]);
t('DS-1876 a window no attempt is measured against is named', room({ five_hour: FIVE, seven_day: SEVEN, monthly: { used: 90, resets_at: later(300) } }).uncertainty[0].startsWith('monthly was 90% used'), true);
t('DS-1876 AC2 too few attempts, no reading, or none that used anything gives no figure, and says why',
  [room({ five_hour: FIVE, seven_day: SEVEN }, { samples: samples(19, 10, 2) }), room({ five_hour: UNREAD, seven_day: UNREAD }), room({ five_hour: FIVE, seven_day: SEVEN }, { samples: samples(20, 0, 0) })].map((r) => [r.status, r.attempts, r.limiting, r.why]),
  [['too_few_attempts'], ['no_reading'], ['no_measured_use']].map((why) => ['insufficient_evidence', null, null, why]));
const mixed = [...samples(10, 1, 1), ...samples(10, 1, 9)];
t('DS-1876 unlike attempts give a spread, the same each time', (({ attempts: a }) => [a.low < a.mid && a.mid < a.high, JSON.stringify(a) === JSON.stringify(room({ five_hour: FIVE, seven_day: SEVEN }, { samples: mixed }).attempts)])(room({ five_hour: FIVE, seven_day: SEVEN }, { samples: mixed })), [true, true]);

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
