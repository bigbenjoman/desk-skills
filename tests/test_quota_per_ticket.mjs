// suite: quota per ticket (each shipped ticket's use of the usage limits at calibrated weights, the calibration by account, mode and window, the unexplained share and the band-standardised trend)
// layer: L1
// covers: desk/bin/quota-per-ticket.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import * as Q from '../desk/bin/quota-per-ticket.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-07T08:00:00.000Z');
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const A = 'a@example.com';
const MODEL = 'claude-opus-test';
const RESET7 = Math.floor(Date.parse('2026-12-12T00:00:00Z') / 1000), RESET5 = Math.floor(Date.parse('2026-12-07T23:00:00Z') / 1000);
// Output tokens weigh 50 points per million: 20,000 output tokens are one unit.
const WEIGHTS = { unit: 'weekly allowance percent per million tokens', logins: { bench: { fitted_at: '2026-12-01', models: { [MODEL]: { input: null, output: 50, cache_read: 1, cache_write: 10 } } } } };
const out = (units) => ({ [MODEL]: { input: 0, output: units * 20_000, cache_read: 0, cache_write: 0 } });
const reading = (u7, u5) => ({ seven_day: { utilization: u7 / 100, resetsAt: RESET7 }, five_hour: { utilization: u5 / 100, resetsAt: RESET5 } });

// Readings an hour apart on one account, carried by ledger lines; between each pair, one kind of use.
// Headless use moves the weekly reading 1 point a unit and the 5-hour 3; interactive 2 and 6.
const seq = [['headless', 2], ['interactive', 1], ['headless', 3], ['interactive', 2], ['headless', 4], ['interactive', 3]];
const k7 = { headless: 1, interactive: 2 }, k5 = { headless: 3, interactive: 6 };
let u7 = 10, u5 = 0;
const readingLines = [], requests = [];
seq.forEach(([mode, units], i) => {
  const from = T0 + i * HOUR, to = from + HOUR;
  const before = reading(u7, u5);
  u7 += units * k7[mode]; u5 += units * k5[mode];
  readingLines.push({ repo: 'acme__app', ticket: `R-${i}`, account: A, login: 'w1', started_at: iso(from), ended_at: iso(to), windows: { start: before, end: reading(u7, u5) }, tokens: null });
  requests.push({ at: from + HOUR / 2, account: A, mode, model: MODEL, tokens: out(units)[MODEL] });
});
// Then an hour with no local use, in which the weekly reading still rises 5: outside or cloud use.
readingLines.push({ repo: 'acme__app', ticket: 'R-6', account: A, login: 'w1', started_at: iso(T0 + 6 * HOUR), ended_at: iso(T0 + 7 * HOUR), windows: { start: reading(u7, u5), end: reading(u7 + 5, u5 + 5) }, tokens: null });

// AC1: a shipped ticket's sessions: a first try that stopped part way, an escalation, and one with no tokens read.
const ticketLines = [
  { repo: 'acme__app', ticket: 'DS-9', account: A, login: 'w1', started_at: iso(T0), ended_at: iso(T0 + HOUR), models: out(1), tokens: out(1)[MODEL], stopped_mid: true },
  { repo: 'acme__app', ticket: 'DS-9', account: A, login: 'w1', started_at: iso(T0 + 2 * HOUR), ended_at: iso(T0 + 3 * HOUR), models: out(3), tokens: out(3)[MODEL], escalated: true },
  { repo: 'acme__app', ticket: 'DS-9', account: A, login: 'w1', started_at: iso(T0 + 4 * HOUR), ended_at: iso(T0 + 5 * HOUR), tokens: null },
];
const shipped = [{ slug: 'acme__app', repo: 'app', key: 'DS-9', merged_at: iso(NOW - HOUR), band: 'M', cloud: false }];
const figs = (extra = {}) => Q.quotaFigures({ lines: [...readingLines, ...ticketLines], requests, weights: WEIGHTS, shipped, now: NOW, ...extra });
const f = figs();
const cal = f.calibration[A];

// AC2: headless and interactive use on one account are calibrated apart.
t('AC2 headless weekly: 1 point a unit', cal.headless.seven_day.k, 1);
t('AC2 interactive weekly: 2 points a unit', cal.interactive.seven_day.k, 2);
t('AC2 each 5-hour fit apart too', j([cal.headless.five_hour.k, cal.interactive.five_hour.k]), j([3, 6]));
// AC3: the calibration states its spans, readings, lower-bound flag and interval.
t('AC3 three spans and six readings each', j([cal.headless.seven_day.spans, cal.headless.seven_day.readings, cal.interactive.seven_day.spans]), j([3, 6, 3]));
t('AC3 a 90% interval around the fit', cal.headless.seven_day.lo < 1 && cal.headless.seven_day.hi > 1, true);
t('AC3 no span ended at a full limit: not a lower bound', cal.headless.seven_day.lower_bound, false);
t('AC3 the weights it scales are named', cal.weights_from, 'bench');
const two = Q.fitSpans([{ from: 1, to: 2, rise: 2, units: 2, full: false }, { from: 2, to: 3, rise: 3, units: 3, full: true }]);
t('AC3 under three spans: not enough data, its spans and readings still stated', j([two.k, two.reason, two.spans, two.readings, two.lower_bound]), j([null, Q.NOT_ENOUGH, 2, 3, true]));
const full = Q.fitSpans([1, 2, 3].map((u) => ({ from: u, to: u + 1, rise: u, units: u, full: u === 3 })));
t('AC3 a span ending at a full limit flags the fit a lower bound', full.lower_bound, true);
const mixed = Q.spansOf({ readings: Q.readingsOf(readingLines), requests: [...requests, { at: T0 + HOUR / 4, account: A, mode: 'interactive', model: MODEL, tokens: out(1)[MODEL] }], window: 'seven_day', weightsOf: () => ({ models: WEIGHTS.logins.bench.models }) });
t('a span with both kinds of use is left out, and one with none', j([mixed.spans.length, mixed.skipped.mixed, mixed.skipped.idle]), j([5, 1, 1]));
const unmeasured = Q.spansOf({ readings: Q.readingsOf(readingLines), requests: [{ at: T0 + HOUR / 2, account: A, mode: 'headless', model: MODEL, tokens: { input: 5000, output: 0, cache_read: 0, cache_write: 0 } }], window: 'seven_day', weightsOf: () => ({ models: WEIGHTS.logins.bench.models }) });
t('a span whose tokens the weights do not measure is left out, never read as 0', j([unmeasured.spans.length, unmeasured.skipped.unweighted]), j([0, 1]));

// AC1: the ticket's use of the account's limits per window, from its tokens at the calibrated weights,
// the stopped try and the escalation included.
const ds9 = f.tickets.find((x) => x.key === 'DS-9');
t('AC1 weekly points: 4 units at 1 point each', ds9.accounts[A].seven_day.points, 4);
t('AC1 5-hour points: 4 units at 3 points each', ds9.accounts[A].five_hour.points, 12);
t('AC1 the escalation and the stopped try count', j([ds9.sessions, ds9.escalated, ds9.stopped, ds9.unknown]), j([3, 1, 1, 1]));
t('AC1 with the calibration\'s interval', ds9.total.seven_day.lo < 4 && ds9.total.seven_day.hi > 4, true);
const noWeights = figs({ weights: {} }).tickets[0];
t('AC1 with no calibration on record, no figure, never 0', j([noWeights.total.seven_day, noWeights.accounts[A].seven_day.reason]), j([null, Q.NO_WEIGHTS]));
const two2 = Q.quotaFigures({ lines: [...readingLines.slice(0, 2), ...ticketLines], requests, weights: WEIGHTS, shipped, now: NOW }).tickets[0];
t('AC1 with too few spans the ticket reads not enough data', j([two2.total.seven_day, two2.accounts[A].seven_day.reason]), j([null, Q.NOT_ENOUGH]));
const reading2 = figs({ pending: 3 });
t('transcripts still being read: no fit yet', j([reading2.calibration[A].headless.seven_day.k, reading2.tickets[0].accounts[A].seven_day.reason]), j([null, Q.READING]));

// AC4: the day's rise the local requests do not explain is the outside or cloud share.
const day = f.days.find((d) => d.account === A && d.day === '2026-12-07');
t('AC4 the day\'s rise and what local use explains', j([day.movement, day.explained.points]), j([26, 21]));
t('AC4 the rest is the outside or cloud share', j([day.unexplained.points, day.share]), j([5, 0.19]));

// AC5: captured cloud use for the week against the unexplained rise, within the calibration's interval.
const cloudLine = (units) => ({ repo: 'acme__app', ticket: 'DS-7', account: A, location: 'cloud', ended_at: iso(T0 + 8 * HOUR), models: out(units), tokens: out(units)[MODEL] });
const week = (units) => figs({ lines: [...readingLines, ...ticketLines, cloudLine(units)] }).weeks.find((w) => w.account === A);
t('AC5 captured cloud use that explains the rest matches', j([week(5).cloud.points, week(5).match]), j([5, true]));
t('AC5 cloud use far from the rest does not', j([week(20).cloud.points, week(20).match]), j([20, false]));
t('AC5 a week with no captured cloud use says so', week(0)?.reason ?? f.weeks.find((w) => w.account === A).reason, Q.NO_CLOUD);

// AC7: a cloud ticket without captured usage reads incomplete; with it, it counts.
const cloudShipped = [{ ...shipped[0], key: 'DS-7', cloud: true }];
const incomplete = figs({ shipped: cloudShipped }).tickets[0];
t('AC7 a cloud ticket without captured usage is incomplete', j([incomplete.state, incomplete.total.seven_day]), j([Q.INCOMPLETE, null]));
const captured = figs({ lines: [...readingLines, cloudLine(2)], shipped: cloudShipped }).tickets[0];
t('AC7 with its cloud session captured, it counts', j([captured.state, captured.total.seven_day.points]), j(['ok', 2]));

// AC6: cohorts that differ only in their mix of ticket bands: the standardised series is flat, the raw moves.
const per = { S: 2, M: 5, L: 10 };
const cohort = (day, mix) => Object.entries(mix).flatMap(([band, n]) => Array.from({ length: n }, () => ({ band, merged_at: `${day}T12:00:00.000Z`, total: { seven_day: { points: per[band] } } })));
const trend = Q.bandTrend([...cohort('2026-11-24', { S: 3, M: 1, L: 1 }), ...cohort('2026-12-01', { S: 1, M: 1, L: 3 })]);
t('AC6 the raw series moves with the mix', j(trend.weeks.map((w) => w.raw)), j([4.2, 7.4]));
t('AC6 the standardised series is flat', trend.weeks[0].standardised === trend.weeks[1].standardised, true);
t('AC6 the reference mix is the whole period\'s', j(trend.mix), j({ S: 0.4, M: 0.2, L: 0.4 }));
const gap = Q.bandTrend([...cohort('2026-11-24', { S: 1, L: 1 }), ...cohort('2026-12-01', { S: 1 })]);
t('a week missing a band names it', j(gap.weeks[1].missing), j(['L']));
t('a ticket with no figure is left out of the trend', Q.bandTrend([{ band: 'S', merged_at: iso(NOW), total: { seven_day: null } }]).weeks.length, 0);

// Accounts: a line with no account stands as its login's own, marked account unknown.
t('a line with no account stands as its login\'s', j(Q.lineAccount({ login: 'w2' })), j({ key: 'login:w2', label: 'w2 (account unknown)' }));
t('an account takes its own login\'s fit first', Q.accountWeights({ logins: { old: { fitted_at: '2026-11-01', models: {} }, mine: { fitted_at: '2026-10-01', models: {} } } }, A, (n) => (n === 'mine' ? A : null)).login, 'mine');
t('else the newest fit on record', Q.accountWeights({ logins: { old: { fitted_at: '2026-11-01', models: {} }, newer: { fitted_at: '2026-12-01', models: {} } } }, A).login, 'newer');

// Local requests from transcripts: interactive and headless sessions told apart, a subagent's its
// session's, the usage probe's left out, a repeated request once, and an unchanged file not read again.
{
  const dir = scratch('quota-requests-');
  const proj = join(dir, 'projects', 'p');
  mkdirSync(join(proj, 'sess-h', 'subagents'), { recursive: true });
  const at = (m) => iso(NOW - HOUR + m * 60_000);
  const req = (id, m, output) => ({ type: 'assistant', requestId: id, timestamp: at(m), message: { model: MODEL, usage: { input_tokens: 0, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  const jl = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
  writeFileSync(join(proj, 'sess-i.jsonl'), jl([{ type: 'user', entrypoint: 'cli', cwd: '/x', message: { content: 'hello' } }, req('r1', 1, 100), req('r1', 1, 300)]));
  writeFileSync(join(proj, 'sess-h.jsonl'), jl([{ type: 'user', entrypoint: 'sdk-cli', cwd: '/x', message: { content: 'work' } }, req('r2', 2, 200)]));
  writeFileSync(join(proj, 'sess-h', 'subagents', 'agent-1.jsonl'), jl([{ ...req('r3', 3, 50), isSidechain: true }]));
  writeFileSync(join(proj, 'sess-p.jsonl'), jl([{ type: 'user', entrypoint: 'sdk-cli', cwd: '/x', message: { content: 'Reply with: ok' } }, req('r4', 4, 5)]));
  const cache = { files: {} };
  const got = Q.localRequests({ logins: [{ dir, account: A }], from: NOW - 2 * HOUR, cache });
  const by = (mode) => got.requests.filter((r) => r.mode === mode).reduce((n, r) => n + r.tokens.output, 0);
  t('interactive: one request, its largest output', by('interactive'), 300);
  t('headless: the session and its subagent, the probe left out', by('headless'), 250);
  t('every file read, none pending', j([got.files, got.pending]), j([4, 0]));
  const again = Q.localRequests({ logins: [{ dir, account: A }], from: NOW - 2 * HOUR, cache, budgetMs: -1 });
  t('an unchanged file comes from the cache', j([again.pending, again.requests.length]), j([0, got.requests.length]));
  const cold = Q.localRequests({ logins: [{ dir, account: A }], from: NOW - 2 * HOUR, cache: { files: {} }, budgetMs: -1 });
  t('past the read budget, the rest is pending', cold.pending, 4);
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
