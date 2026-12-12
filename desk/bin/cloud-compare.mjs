#!/usr/bin/env node
// Cloud vs local: how tickets worked in a cloud session compare with those worked by a local worker,
// per repo, over the tickets admitted in a window (7 days unless --days says): tickets merged, tokens
// per merged ticket, time from admission to merge, fix tries per ticket and park rate. One row per repo
// and location, from the per-ticket rows (phase0-report.mjs ticketRows), every batch's, archived ones
// included. A ticket counts once it has started: a cloud session or a local worker ran for it.
//
// A cloud session's tokens are read once its usage hook's ref is collected into its ended record
// (cloud-worker.mjs collectCloudUsage); until then (CLOUD_USAGE_WHY) its tokens per merged ticket read
// "unknown (cloud)", never 0, and a location's figure is over the merged tickets whose
// tokens were all read, saying how many of how many where some were not. A cloud ticket leaves no
// worker log, so without the repo's ticket ledger its parks are only those parked now: its park rate
// is then marked partial.
//
//   desk-q cloud-vs-local [--days <n>] [--json]      (or node cloud-compare.mjs …)
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { allBatches } from './batches.mjs';
import { CLOUD_TOKENS_UNKNOWN, CLOUD_USAGE_WHY } from './cloud-worker.mjs';
import { DAY_MS, perTicket } from './phase0-report.mjs';
import { quantile } from './quantile.mjs';
import { read as readLedger } from './ticket-ledger.mjs';
import { TOKEN_KINDS, tokenTotal } from './worker-cost.mjs';

export const DEFAULT_DAYS = 7;
export const LOCATIONS = ['cloud', 'local'];
export const PARTIAL = '(now only)';

// A cloud ticket's row has a run only once its session started (worker-cost.mjs ticketCost), so a
// ticket merely placed or pinned to the cloud has none.
const started = (r) => (r.runs ?? 0) > 0;
const merged = (r) => Number.isFinite(Date.parse(r.merged_at ?? ''));
const tokensRead = (t) => !!t && TOKEN_KINDS.every((k) => Number.isFinite(t[k]));

// The keys parked since their admission as the repo's ticket ledger records it (its `parked` events), from
// `events` (ticket-ledger.mjs read's) and the rows' admissions. -> Set of keys
export function ledgerParked(events, rows) {
  const from = new Map(rows.map((r) => [r.key, Date.parse(r.admitted_at ?? '')]));
  return new Set((events ?? []).filter((e) => e?.type === 'parked' && from.has(e.key) && !(Date.parse(e.at) < from.get(e.key))).map((e) => e.key));
}

// A ticket parked at least once: its worker printed a park, it is parked now, or the ledger has one.
const parkedOnce = (r, parked) => (r.parks ?? 0) > 0 || r.state === 'parked' || parked.has(r.key);

// One location's figures over its started rows. `ledger` says whether the repo's ticket ledger was read:
// without it a cloud ticket's parks are only those parked now, so its park rate is partial.
//   -> { location, started, merged, tokens: { per, read, of }, admit_to_merge_h, fix_tries, park_rate, park_rate_partial }
//   `tokens.per` is null with none read; `admit_to_merge_h` the median hours, null with none merged.
export function locationFigures(location, rows, parked = new Set(), ledger = false) {
  const done = rows.filter(merged);
  const read = done.filter((r) => tokensRead(r.tokens));
  const hours = done.map((r) => (Date.parse(r.merged_at) - Date.parse(r.admitted_at)) / 3_600_000).filter((h) => Number.isFinite(h) && h >= 0);
  return {
    location, started: rows.length, merged: done.length,
    tokens: { per: read.length ? read.reduce((n, r) => n + tokenTotal(r.tokens), 0) / read.length : null, read: read.length, of: done.length },
    admit_to_merge_h: quantile(hours, 0.5),
    fix_tries: rows.length ? rows.reduce((n, r) => n + (Number(r.fix_tries) || 0), 0) / rows.length : null,
    park_rate: rows.length ? rows.filter((r) => parkedOnce(r, parked)).length / rows.length : null,
    park_rate_partial: location === 'cloud' && !ledger,
  };
}

// Each repo's rows by location, the repos in the order given: [{ slug, figures: [locationFigures] }]. A
// location no ticket started in is left out, and a repo with none at all.
export function compare(repos) {
  return repos.map(({ slug, rows, parked = new Set(), ledger = false }) => {
    const live = rows.filter(started);
    return { slug, figures: LOCATIONS.map((l) => live.filter((r) => r.location === l)).map((rs, i) => (rs.length ? locationFigures(LOCATIONS[i], rs, parked, ledger) : null)).filter(Boolean) };
  }).filter((r) => r.figures.length);
}

// ---- text --------------------------------------------------------------------------------------
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));
const pct = (u) => `${Math.round(u * 100)}%`;
export function tokensCell(f) {
  if (!f.merged) return '–';
  if (f.tokens.per == null) return f.location === 'cloud' ? CLOUD_TOKENS_UNKNOWN : 'unknown';
  return `${compact(f.tokens.per)}${f.tokens.read < f.tokens.of ? ` (${f.tokens.read} of ${f.tokens.of})` : ''}`;
}
const parkCell = (f) => (f.park_rate == null ? '–' : `${pct(f.park_rate)}${f.park_rate_partial ? ` ${PARTIAL}` : ''}`);
const cells = (slug, f) => [slug.split('__').pop(), f.location, String(f.started), String(f.merged), tokensCell(f),
  f.admit_to_merge_h == null ? '–' : `${f.admit_to_merge_h.toFixed(1)}h`, f.fix_tries == null ? '–' : f.fix_tries.toFixed(2),
  parkCell(f)];
const HEAD = ['REPO', 'WHERE', 'STARTED', 'MERGED', 'TOKENS / MERGED', 'ADMIT TO MERGE', 'FIX TRIES / TICKET', 'PARK RATE'];

// The table, under a line naming the window, and notes on what each figure is and what it leaves out.
export function compareText(result, { days, until, unread = [] }) {
  const out = [`Cloud vs local: tickets admitted in the ${days} day(s) to ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC that started, per repo and where they ran`];
  if (!result.length) out.push('', '  no ticket admitted in the window has started');
  else {
    const table = [HEAD, ...result.flatMap((r) => r.figures.map((f) => cells(r.slug, f)))];
    const width = HEAD.map((_, i) => Math.max(...table.map((row) => row[i].length)));
    out.push('', ...table.map((row) => `  ${row.map((c, i) => (i < 2 ? c.padEnd(width[i]) : c.padStart(width[i]))).join('  ')}`.trimEnd()));
  }
  out.push('', 'TOKENS / MERGED adds fresh input, output, cache reads and cache writes over the merged tickets whose tokens were all read, with how many of how many where some were not.',
    `A cloud session's tokens are read from its usage hook's ref once the pass collects it; until then they are unknown: ${CLOUD_USAGE_WHY}.`,
    'ADMIT TO MERGE is the median hours from admission to merge. FIX TRIES / TICKET is the mean over the tickets started.',
    'PARK RATE is the share of them that parked at least once: their worker printed a park, they are parked now, or the repo\'s ticket ledger records one.',
    `A cloud ticket leaves no worker log, so where the repo has no ticket ledger its park rate counts only the tickets parked now, marked ${PARTIAL}.`);
  for (const u of unread) out.push(`${u.slug}: ${u.why}`);
  return out.join('\n');
}

// ---- reading -----------------------------------------------------------------------------------
// Every configured repo's per-ticket rows for the window, with its ledger's parks and whether it has a
// ledger at all (the ledger lever on): { repos, unread }.
export function gather({ since, until = Date.now(), repos = E.configuredRepos() } = {}) {
  const out = [], unread = [];
  for (const { slug } of repos) {
    let got;
    try { got = perTicket({ slug, batches: allBatches(slug), since, until, ci: false, repo: null }); } catch (e) { unread.push({ slug, why: `not read: ${e.message}` }); continue; }
    for (const u of got.unreadable) unread.push({ slug, why: `${u.batch ?? 'the standing batch'} not read: ${u.why}` });
    let events = [];
    try { events = readLedger(dirname(E.batchPaths(slug).queue)).events ?? []; } catch { /* no ledger: parks from the logs and the queue */ }
    out.push({ slug, rows: got.rows, parked: ledgerParked(events, got.rows), ledger: events.length > 0 });
  }
  return { repos: out, unread };
}

export const USAGE = 'usage: desk-q cloud-vs-local [--days <n>] [--json]';
// -> { days, json } or null on a usage error.
export function parseArgs(argv) {
  let days = DEFAULT_DAYS, json = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--days' && /^[1-9]\d*$/.test(argv[i + 1] ?? '')) days = Number(argv[++i]);
    else return null;
  }
  return { days, json };
}

export function cli(argv, { out = console.log, err = console.error, now = Date.now(), read = gather } = {}) {
  const a = parseArgs(argv);
  if (!a) { err(USAGE); return 2; }
  const since = now - a.days * DAY_MS;
  const { repos, unread } = read({ since, until: now });
  const result = compare(repos);
  if (a.json) out(JSON.stringify({ days: a.days, since: new Date(since).toISOString(), until: new Date(now).toISOString(), repos: result, unread }, null, 2));
  else out(compareText(result, { days: a.days, until: now, unread }));
  return 0;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) process.exitCode = cli(process.argv.slice(2));
