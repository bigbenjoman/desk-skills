// suite: allowance per run (each run's rise in its login's 5-hour and 7-day readings, split with the runs live beside it, by stage and launch kind, per run and per merged ticket, beside its list-price dollars)
// layer: L1
// covers: desk/bin/allowance-runs.mjs desk/bin/machine.mjs
// Fixture ledger lines built here, as usage-ledger.mjs writes them; nothing on this computer is read.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
const ROOT = scratch('allowance-runs-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k) || k === 'CLAUDE_CONFIG_DIR') delete process.env[k];
Object.assign(process.env, { HOME: join(ROOT, 'home'), DESK_CONFIG_ROOT: join(ROOT, 'config'), DESK_COST_DIR: join(ROOT, 'costs') });
const R = await import('../desk/bin/allowance-runs.mjs');
const { sharedAccountsOf } = await import('../desk/bin/machine.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const HOUR = 3_600_000;
const NOW = Date.parse('2027-01-10T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const A = 'a@example.com', B = 'b@example.com';

// One run's ledger line: on `account`, from `start` for `hours`, its 7-day and 5-hour readings rising by
// `seven` and `five` points (null for a run whose log held no reading), at `usd` list-price dollars.
let n = 0;
function run({ ticket, start, hours = 1, seven = 1, five = 2, account = A, login = 'work', launch = 'fresh', startKind = launch === 'review' || launch === 'fix' ? 'task' : launch, stage = '0', usd = 3, spent }) {
  const w = (u5, u7) => ({ five_hour: { utilization: u5, resetsAt: Math.floor((start + 5 * HOUR) / 1000) }, seven_day: { utilization: u7, resetsAt: Math.floor((NOW + 3 * 24 * HOUR) / 1000) } });
  const windows = seven == null ? { start: null, end: null, readings: 0 } : { start: w(0.1, 0.3), end: w(0.1 + five / 100, 0.3 + seven / 100), readings: 3 };
  return { v: 1, repo: 'r', ticket, run: `run-${++n}`, session: `s-${n}`, started_at: iso(start), ended_at: iso(start + hours * HOUR), at: iso(start + hours * HOUR),
    start: startKind, ...(launch === 'task' ? {} : { launch }), start_stage: stage, login, account, usd, preflight_usd: 0, windows, ...(spent ? { spent } : {}) };
}

// 22 fresh runs at stage 0 on 11 merged tickets, one after another: each 1 point of the week, 2 of the 5 hours, $3.
const fresh = Array.from({ length: 22 }, (_, i) => run({ ticket: `DS-${1 + (i >> 1)}`, start: NOW - 5 * 24 * HOUR + i * 2 * HOUR }));
// Two review tries on an unmerged ticket, live together: 4 points each, split between them.
const reviews = [run({ ticket: 'DS-50', launch: 'review', stage: 'task', seven: 4, start: NOW - 24 * HOUR }), run({ ticket: 'DS-50', launch: 'review', stage: 'task', seven: 4, start: NOW - 24 * HOUR + HOUR / 2 })];
// A run whose log held no reading.
const unread = run({ ticket: 'DS-60', stage: '5', seven: null, start: NOW - 2 * 24 * HOUR });
// Two resumed runs on an account the other computer pooled until 2027-01-04: one before it ends, one after.
const pooled = [run({ ticket: 'DS-70', launch: 'resume', stage: 'resume', account: B, start: Date.parse('2027-01-03T10:00:00Z') }),
  run({ ticket: 'DS-70', launch: 'resume', stage: 'resume', account: B, start: Date.parse('2027-01-05T10:00:00Z') })];
// A task start written before launch kinds were recorded, and a run ended before the 14 days.
const old = run({ ticket: 'DS-80', launch: 'task', stage: 'task', start: NOW - 3 * 24 * HOUR });
const before = run({ ticket: 'DS-1', start: NOW - 20 * 24 * HOUR });
const lines = [...fresh, ...reviews, unread, ...pooled, old, before];
const merged = new Set(Array.from({ length: 11 }, (_, i) => `r\0DS-${i + 1}`));
const shared = sharedAccountsOf(`${B} until 2027-01-04`).accounts;

const r = R.allowanceReport({ lines, merged, shared, now: NOW });
const cell = (list, name) => list.find((c) => c.name === name);
const stage0 = cell(r.by_stage, '0');

// ---- AC2: per run and per merged ticket, by stage and by launch kind, with the count behind each ----
t('AC2: only the runs ended in the 14 days are read', r.runs, 28);
t('AC2: stage 0\'s 7-day points per run and per merged ticket, with the runs and tickets behind them', j([stage0.runs, stage0.seven_day.per_run, stage0.seven_day.known, stage0.seven_day.per_ticket, stage0.seven_day.tickets, stage0.seven_day.ticket_runs]), j([22, 1, 22, 2, 11, 22]));
t('AC2: the 5-hour points the same way', j([stage0.five_hour.per_run, stage0.five_hour.per_ticket]), j([2, 4]));
t('AC2: every launch kind has a cell, in order, then one for a task start that cannot say which try', j(r.by_launch.map((c) => [c.name, c.runs])), j([['fresh', 23], ['fix', 0], ['review', 2], ['resume', 2], ['task', 1]]));
t('AC2: a run of no merged ticket counts per run but not per merged ticket', j([cell(r.by_launch, 'review').seven_day.known, cell(r.by_launch, 'review').seven_day.tickets]), j([2, 0]));
t('AC1/AC2: two runs live together on one login each count half the rise', j(R.runAllowance(reviews[0], { lines }).seven_day), j({ points: 2 }));
t('AC1: a line\'s own count of runs live beside it stands where the ledger now shows fewer', j(R.runAllowance({ ...fresh[0], spent: { others: 3 } }, { lines }).seven_day), j({ points: 0.25 }));
const withCodex = lines.map((l) => (l === reviews[1] ? { ...l, runner: 'codex' } : l));
t('AC1/AC2: a Codex run beside it spends another subscription, so the rise is the run\'s own', j(R.runAllowance(reviews[0], { lines: withCodex }).seven_day), j({ points: 4 }));
const loginOnly = lines.map((l) => (l === reviews[1] ? { ...l, account: null } : l));
t('AC1/AC2: a run whose line names only its login splits with runs on that login\'s account', j(R.runAllowance(reviews[0], { lines: loginOnly }).seven_day), j({ points: 2 }));

// ---- AC3: no reading, or a shared account, is unknown, never zero -------------------------------------
t('AC3: a run with no reading at either end is unknown, not zero', j(R.runAllowance(unread, { lines }).seven_day), j({ reason: R.NO_READING }));
t('AC3: its cell counts it as unknown and none as known', j([cell(r.by_stage, '5').seven_day.known, cell(r.by_stage, '5').seven_day.unknown]), j([0, 1]));
t('AC3: a run on a shared account before pooling ends is unknown', j(R.runAllowance(pooled[0], { lines, shared }).seven_day), j({ reason: R.SHARED }));
t('AC3: one after pooling ends is read', j(R.runAllowance(pooled[1], { lines, shared }).seven_day), j({ points: 1 }));
t('AC3: the resume cell counts one known and one unknown', j([cell(r.by_launch, 'resume').seven_day.known, cell(r.by_launch, 'resume').seven_day.unknown]), j([1, 1]));
t('AC3: an account named with no end date is shared whatever the date', R.onShared(pooled[1], sharedAccountsOf(B).accounts), true);
const pooledLogin = { ...pooled[0], login: 'pool', account: null };
t('AC3: a line naming only its login is on the shared account another line names for that login',
  j(R.runAllowance(pooledLogin, { lines: [...lines, { ...pooled[1], login: 'pool' }], shared }).seven_day), j({ reason: R.SHARED }));
t('AC3: the report\'s count of unknown runs', r.unknown, 2);

// ---- AC4: under 20 runs, too few to estimate ----------------------------------------------------------
t('AC4: a cell of 2 runs gives no figure', j([cell(r.by_launch, 'review').seven_day.per_run, cell(r.by_launch, 'review').seven_day.usd.per_run]), j([null, null]));
const fewer = R.allowanceReport({ lines: fresh.slice(0, 19), merged, now: NOW });
t('AC4: 19 runs are too few, per run and per merged ticket', j([fewer.by_stage[0].seven_day.per_run, fewer.by_stage[0].seven_day.per_ticket, fewer.by_stage[0].seven_day.usd.per_run]), j([null, null, null]));
const text = R.reportText(r, { shared });
t('AC4: the text says so', text.includes(`review: 2 run(s)\n    per run     7-day ${R.TOO_FEW} (2 runs, 0 unknown)`), true);

// ---- AC5: the list-price dollars beside each cell ----------------------------------------------------
t('AC5: the same runs\' list-price dollars per run and per merged ticket', j([stage0.seven_day.usd.per_run, stage0.seven_day.usd.runs, stage0.seven_day.usd.per_ticket]), j([3, 22, 6]));
t('AC5: the text prints the dollars beside the points', text.includes('per run     7-day 1.00 pts (22 runs, 0 unknown), list price $3.00 (22 runs) · 5-hour 2.00 pts (22 runs, 0 unknown), list price $3.00 (22 runs)'), true);
t('AC5: and per merged ticket', text.includes('per merged  7-day 2.00 pts (11 tickets, 22 runs), list price $6.00 · 5-hour 4.00 pts (11 tickets, 22 runs), list price $6.00'), true);
const unpriced = R.allowanceReport({ lines: fresh.map((l, i) => (i ? l : { ...l, usd: null })), merged, now: NOW }).by_stage[0].seven_day.usd;
t('AC5: a run with no dollars is left out of the dollars and counted', j([unpriced.runs, unpriced.unpriced, unpriced.per_run, unpriced.per_ticket]), j([21, 1, 3, null]));
// One run whose 5-hour window reset while it ran: it has a 7-day figure and no 5-hour one.
const reset = (l) => ({ ...l, usd: 9, windows: { ...l.windows, end: { ...l.windows.end, five_hour: { ...l.windows.end.five_hour, resetsAt: l.windows.end.five_hour.resetsAt + 6 * 3600 } } } });
const split = R.allowanceReport({ lines: fresh.map((l, i) => (i ? l : reset(l))), merged, now: NOW }).by_stage[0];
t('AC5: each window\'s dollars are its own runs\', a run with no 5-hour figure priced in the 7-day dollars alone',
  j([split.seven_day.usd.runs, split.five_hour.usd.runs, split.seven_day.usd.per_run, split.five_hour.usd.per_run]), j([22, 21, 3.27, 3]));

// ---- the shared-accounts row -------------------------------------------------------------------------
t('shared-accounts: accounts with and without an end date', j(sharedAccountsOf('A@example.com until 2027-01-04, b@example.com').accounts), j([{ account: A, until: Date.parse('2027-01-04T00:00:00Z') }, { account: B, until: null }]));
t('shared-accounts: off and unset name none', j([sharedAccountsOf('off'), sharedAccountsOf(null)].map((s) => [s.accounts.length, s.problem])), j([[0, null], [0, null]]));
t('shared-accounts: a date it cannot read is a problem, naming no account', j([sharedAccountsOf(`${A} until soon`).accounts, !!sharedAccountsOf(`${A} until soon`).problem]), j([[], true]));
t('the text names the shared accounts', text.includes(`Shared accounts: ${B} until 2027-01-04`), true);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
