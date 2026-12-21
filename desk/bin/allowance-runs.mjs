#!/usr/bin/env node
// Subscription allowance spent per worker run, by the stage it started at and by its launch kind, beside
// the list-price dollars of the same runs, from the usage ledger (usage-ledger.mjs). Terminal only: the
// figures stay on this computer.
//
//   points       a run's rise in its login's 5-hour and 7-day readings from its first reading to its last
//                (usage-ledger.mjs windowPoints), split evenly between it and the other Claude runs live on
//                its account meanwhile (its line's `spent.others`, or the ledger's count now where that is more)
//   unknown      a run with no reading to read a window from, or on an account another computer also
//                spends (the machine profile's shared-accounts, before its end date): counted, never zero
//   per run      the mean over a cell's runs with a figure
//   per ticket   over the cell's runs of merged tickets (one gone round again since its merge is not): their
//                points over how many merged tickets they are, a ticket with an unknown run in the cell left
//                out whole
//   list price   beside each window's figure, the dollars of that figure's own runs
//   too few      a figure behind fewer than MIN_RUNS runs is not estimated
//
//   node allowance-runs.mjs [--days <n>]   the last n days of ended runs, 14 without one
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lineAccount } from './quota-per-ticket.mjs';
import { accountsOf, readLines, readUsageLog, runStage, runUsd, windowPoints, othersLive } from './usage-ledger.mjs';

export const DAYS = 14;
export const MIN_RUNS = 20;
export const WINDOWS = Object.freeze(['seven_day', 'five_hour']);
export const LAUNCH_KINDS = Object.freeze(['fresh', 'fix', 'review', 'resume']);
export const TOO_FEW = 'too few to estimate';
export const SHARED = 'account shared with another computer';
export const NO_READING = 'no reading at either end';
const DAY_MS = 24 * 3_600_000;
const timeOf = (iso) => Date.parse(iso ?? '');
const round = (v, dp = 2) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);

// A run's launch kind: its line's, else its start kind with a task start as task (a line from before
// launch kinds were recorded cannot tell a fix try from a review try).
export const launchKind = (l) => l.launch ?? (l.start === 'task' ? 'task' : l.start ?? 'fresh');

// Whether run `l` spent an account in `shared` ([{ account, until }], machine.mjs sharedAccountsOf) while
// another computer pooled it: the account its login spends (lineAccount, `accountOf(login)` a login's
// account) or its login named, and it started before the entry's end.
export function onShared(l, shared, accountOf = () => null) {
  const who = [lineAccount(l, accountOf).key, l.login].filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase());
  const at = timeOf(l.started_at);
  return shared.some((s) => who.includes(s.account) && (s.until == null || !(at >= s.until)));
}

// One run's allowance: each window's points, its share once split with the runs live beside it, or the
// reason it is unknown.  -> { <window>: { points } | { reason }, others }
export function runAllowance(l, { lines = [], shared = [] } = {}) {
  const others = Math.max(Number(l.spent?.others) || 0, othersLive(l, lines));
  const out = { others };
  const isShared = onShared(l, shared, accountsOf(lines));
  for (const w of WINDOWS) {
    const p = isShared ? null : windowPoints(l, w);
    out[w] = isShared ? { reason: SHARED } : p == null ? { reason: NO_READING } : { points: p / (others + 1) };
  }
  return out;
}

// The mean of `sum` over `n` runs, or null (too few to estimate) under MIN_RUNS runs.
const figure = (sum, n) => (n >= MIN_RUNS ? round(sum / n) : null);

// The report's cells over ledger lines `lines` (readLines') ended in the `days` to `now`: by the stage each
// run started at (usage-ledger.mjs runStage) and by launch kind. `merged` holds `<repo>\0<ticket>` of every
// merged ticket, `shared` the shared accounts.
//   -> { from, to, runs, unknown, by_stage: [cell], by_launch: [cell] }, a cell { name, runs, <window>:
//   { known, unknown, per_run, per_ticket, tickets, ticket_runs, usd: { per_run, runs, unpriced, per_ticket } } }
export function allowanceReport({ lines, merged = new Set(), shared = [], now = Date.now(), days = DAYS }) {
  const from = now - days * DAY_MS;
  const all = (lines ?? []).filter((l) => typeof l.run === 'string');
  const runs = all.filter((l) => { const t = timeOf(l.ended_at ?? l.at); return t > from && t <= now; })
    .map((l) => ({ l, a: runAllowance(l, { lines: all, shared }) }));
  const cells = (keyOf, order = []) => {
    const groups = new Map(order.map((k) => [k, []]));
    for (const r of runs) { const k = keyOf(r.l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    return [...groups].map(([name, rs]) => cellOf(name, rs, merged));
  };
  return {
    from: new Date(from).toISOString(), to: new Date(now).toISOString(), runs: runs.length,
    unknown: runs.filter((r) => WINDOWS.some((w) => r.a[w].reason)).length,
    by_stage: cells(runStage), by_launch: cells(launchKind, LAUNCH_KINDS),
  };
}

// Each window's figures carry the list-price dollars of that window's own runs.
function cellOf(name, rs, merged) {
  const cell = { name, runs: rs.length };
  for (const w of WINDOWS) {
    const known = rs.filter((r) => r.a[w].points != null);
    const ticketKey = (r) => `${r.l.repo}\0${r.l.ticket}`;
    const mine = rs.filter((r) => merged.has(ticketKey(r)));
    const whole = mine.filter((r) => !mine.some((o) => ticketKey(o) === ticketKey(r) && o.a[w].points == null));
    const tickets = new Set(whole.map(ticketKey)).size;
    const priced = known.filter((r) => runUsd(r.l) != null);
    const wholePriced = whole.every((r) => runUsd(r.l) != null);
    cell[w] = {
      known: known.length, unknown: rs.length - known.length,
      per_run: figure(known.reduce((n, r) => n + r.a[w].points, 0), known.length),
      per_ticket: whole.length >= MIN_RUNS && tickets ? round(whole.reduce((n, r) => n + r.a[w].points, 0) / tickets) : null,
      tickets, ticket_runs: whole.length,
      usd: {
        per_run: figure(priced.reduce((n, r) => n + runUsd(r.l), 0), priced.length), runs: priced.length, unpriced: known.length - priced.length,
        per_ticket: wholePriced && whole.length >= MIN_RUNS && tickets ? round(whole.reduce((n, r) => n + runUsd(r.l), 0) / tickets) : null,
      },
    };
  }
  return cell;
}

// The report as terminal text.
const pts = (v) => (v == null ? TOO_FEW : `${v.toFixed(2)} pts`);
const usd = (v) => (v == null ? TOO_FEW : `$${v.toFixed(2)}`);
const priceRun = (u) => `list price ${usd(u.per_run)} (${u.runs} runs${u.unpriced ? `, ${u.unpriced} with no dollars` : ''})`;
function cellLines(c) {
  const s = c.seven_day, f = c.five_hour;
  return [
    `  ${c.name}: ${c.runs} run(s)`,
    `    per run     7-day ${pts(s.per_run)} (${s.known} runs, ${s.unknown} unknown), ${priceRun(s.usd)} · 5-hour ${pts(f.per_run)} (${f.known} runs, ${f.unknown} unknown), ${priceRun(f.usd)}`,
    `    per merged  7-day ${pts(s.per_ticket)} (${s.tickets} tickets, ${s.ticket_runs} runs), list price ${usd(s.usd.per_ticket)} · 5-hour ${pts(f.per_ticket)} (${f.tickets} tickets, ${f.ticket_runs} runs), list price ${usd(f.usd.per_ticket)}`,
  ];
}
const dayOf = (iso) => iso.slice(0, 10); // cut-ok: an ISO time's date, ASCII only
export function reportText(r, { shared = [] } = {}) {
  return [
    `Allowance per run, ${dayOf(r.from)} to ${dayOf(r.to)}: ${r.runs} run(s), ${r.unknown} unknown in a window`,
    'Points are each window\'s rise over the run, split evenly with the other runs live on its login; a run on a shared account or with no reading is unknown, never 0.',
    `Shared accounts: ${shared.length ? shared.map((s) => `${s.account}${s.until != null ? ` until ${dayOf(new Date(s.until).toISOString())}` : ''}`).join(', ') : 'none set (machine profile shared-accounts)'}`,
    '', 'By stage started at', ...r.by_stage.flatMap(cellLines),
    '', 'By launch kind', ...r.by_launch.flatMap(cellLines),
  ].join('\n');
}

// ---- CLI -------------------------------------------------------------------------------------------
const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--days');
  const days = i < 0 ? DAYS : Number(args[i + 1]);
  if (!(Number.isInteger(days) && days > 0) || args.length !== (i < 0 ? 0 : 2)) { console.error('usage: allowance-runs.mjs [--days <n>]'); process.exit(2); }
  try {
    const { machineValue } = await import('./desk-env.mjs');
    const { SHARED_ACCOUNTS_KEY, sharedAccountsOf } = await import('./machine.mjs');
    const { repoTickets } = await import('./batches.mjs');
    const { reworked } = await import('./batch-state.mjs');
    const lines = readLines(readUsageLog());
    const s = sharedAccountsOf(machineValue(SHARED_ACCOUNTS_KEY));
    if (s.problem) console.error(`allowance-runs: ${s.problem}; no account is read as shared`);
    const merged = new Set();
    for (const slug of new Set(lines.map((l) => l.repo).filter(Boolean))) {
      let ts = [];
      try { ts = repoTickets(slug); } catch { /* a repo with no batches here: none merged */ }
      // merged_at keeps a ticket's first merge: one gone round again since is not merged work.
      for (const t of ts) if (t.merged_at && !reworked(t)) merged.add(`${slug}\0${t.key}`);
    }
    console.log(reportText(allowanceReport({ lines, merged, shared: s.accounts, days }), { shared: s.accounts }));
  } catch (e) {
    console.error(`allowance-runs: ${e.message ?? e}`);
    process.exit(1);
  }
}
