#!/usr/bin/env node
// Each subscription's quota use, recorded once a UTC day, and the usage report that sets it beside the
// cash an operator entered. Quota is read by desk; cash is never read or worked out: a fee or an overage
// nobody entered is unknown, and the standing fee in subscriptions.md's Fees table never stands in for it.
//
//   quota-snapshot.mjs run      record today's row for each subscription that has none
//   quota-snapshot.mjs report   each subscription's quota use per day, then its fee and overage per month
//
// A snapshot row is one line of <usage dir>/quota-snapshots.jsonl:
//   { v, day, at, kind, name, read_at, windows: { <window>: { used, resets_at } }, why }
// `used` is the percent of that window's limit used, `read_at` the reading's own time, which can be older
// than `at`, the time the row was written. A window with no number has `used` null and its own `why`; the
// row's `why`, the 7-day window's, is set when none of its windows has one. A failed reading is never a
// zero, and its row stands for the day. A Vercel Token Pass row also has
// `credit: { remaining_usd, granted_usd, resets_at, why }`, each null where Vercel did not give it, and
// one `monthly` window, the share of the grant spent.
//
// The billing file, ~/.config/desk/billing.md, is filled in by hand, one row per subscription and month:
//   | Tool | Name | Month | Fee (USD) | Overage (USD) |
//   |---|---|---|---|---|
//   | claude | work | 2026-12 | 200 | 12.50 |
// Tool and name are the subscription's as `desk-env subscription list` gives them. A blank, `-` or `none`
// cell is not entered, so it prints unknown; no overage is entered as 0.
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAME_WINDOW_S } from './bench-quota.mjs';
import { inUse } from './claude-logins.mjs';
import { noCodexWindowWhy, readCodexUsage } from './codex-usage.mjs';
import { addDays, monthOf } from './day-keys.mjs';
import { deskConfigRoot, expandHome, readSubs, subscriptionsPath } from './desk-env.mjs';
import { utcDay } from './desk-spend.mjs';
import { tryLock, unlock } from './dir-lock.mjs';
import { VERCEL_TOKEN_PASS } from './endpoint-subscriptions.mjs';
import { GO_KEYS, checkGoKey } from './go-usage.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import * as Logins from './logins.mjs';
import { columns, splitRow, unquote } from './machine.mjs';
import { usageDir } from './usage-files.mjs';
import { WINDOWS } from './usage-pace.mjs';
import { checkTokenPassKey, creditJson } from './token-pass-usage.mjs';
import { probeShared, readUsage } from './usage-probe.mjs';

const { GO, KINDS, TOOLS, feeUsd, isDir, ruleWord, tilde, toolLogins } = Logins;
export const REPORT_DAYS = 7;
export const PROBE_TIMEOUT_MS = 30 * 1000;
export const snapshotsPath = (dir = usageDir()) => join(dir, 'quota-snapshots.jsonl');
export const billingPath = () => expandHome(process.env.DESK_BILLING ?? join(deskConfigRoot(), 'billing.md'));
const round1 = (n) => Math.round(n * 10) / 10;
export const keyOf = (s) => `${s.kind ?? s.tool} ${s.name}`;

// ---- the subscriptions ---------------------------------------------------------------------------
// Every subscription on this computer: each Claude and Codex login listed or found, and each OpenCode Go
// one. One the file lists is here even with its folder gone, so its failed reading is recorded; a tool's
// own default folder is one only where it exists, and a removed login is none.
export function quotaSubscriptions(path = subscriptionsPath()) {
  const subs = readSubs(Logins, path);
  const removed = new Set(subs.removed.map((r) => r.dir));
  const logins = TOOLS.flatMap((tool) => toolLogins(tool, subs)).filter((l) => !removed.has(l.dir) && (l.source === 'file' || isDir(l.dir)));
  return [...logins, ...(subs.go ?? [])];
}

// ---- one reading ---------------------------------------------------------------------------------
const NO_WINDOW = 'its plan has no such window';
const LAPSED = 'the window has reset since its last reading';
const unread = (why) => ({ used: null, resets_at: null, why });
const windowAt = (used, resetsAt) => ({ used: round1(used), resets_at: Number.isFinite(resetsAt) ? new Date(resetsAt * 1000).toISOString() : null });

// A Claude login's windows from its newest reading, after one shared probe where that holds no 7-day
// window still running. A login set off, or one desk was never told to use, is not probed.
function readClaude(login, { now, probe }) {
  const live = (w) => w && w.resetsAt * 1000 > now();
  let r = readUsage({ login, now: now() });
  let why = null;
  if (!live(r.seven_day) && !(r.at != null && r.none.includes('seven_day'))) {
    if (inUse(login)) {
      const a = probe({ login, timeoutMs: PROBE_TIMEOUT_MS });
      r = readUsage({ login, now: now() });
      why = a.ok ? 'its probe gave no usage reading' : a.why;
    } else why = `no recent reading, and it is ${ruleWord(login) ?? 'not set up'}, so it was not probed`;
  }
  const all = { five_hour: r.five_hour, seven_day: r.seven_day, ...r.others };
  return { at: r.at, windows: Object.fromEntries(Object.entries(all).map(([k, w]) => [k,
    live(w) ? windowAt(w.utilization * 100, w.resetsAt) : unread(r.none.includes(k) ? NO_WINDOW : w ? LAPSED : why ?? 'its reading does not give this window')])) };
}

function readCodex(login, { now }) {
  const r = readCodexUsage({ login, now: now() });
  return { at: r.at, windows: Object.fromEntries(WINDOWS.map((k) => [k, r[k] ? windowAt(r[k].used, r[k].resetsAt)
    : unread(noCodexWindowWhy(r, k))])) };
}

// A Go subscription's windows as OpenCode's usage endpoint gives them. Desk's own ledger counts only what
// desk spent on the key, so it never stands in for a failed reading.
async function readGo(sub, { checkGo }) {
  const c = await checkGo(sub);
  const why = c.why ?? c.usageWhy ?? 'its usage response does not give this window';
  return { at: c.usage ? c.at : null, windows: Object.fromEntries(GO_KEYS.map((k) => [k, c.usage?.[k] ? windowAt(c.usage[k].used, c.usage[k].resetsAt) : unread(why)])) };
}

// A Token Pass subscription's credit as Vercel's credits read gives it, and its monthly window as the
// share of the grant spent, where Vercel gives both the grant and what remains.
async function readTokenPass(sub, { checkTokenPass }) {
  const c = await checkTokenPass(sub);
  if (c.state !== 'accepted') return { at: null, windows: { monthly: unread(c.why) }, credit: creditJson(c) };
  const { remaining, granted, resetsAt } = c.credit;
  const monthly = remaining != null && granted > 0 ? windowAt(Math.max(0, (granted - remaining) / granted) * 100, resetsAt)
    : unread(remaining == null ? 'Vercel could not read the Token Pass balance' : 'Vercel gave no Token Pass grant');
  return { at: c.at, windows: { monthly }, credit: creditJson(c) };
}

const READERS = { claude: readClaude, codex: readCodex, [GO]: readGo, [VERCEL_TOKEN_PASS.kind]: readTokenPass };
const firstLine = (e) => String(e?.message ?? e).split('\n')[0];

// One subscription's row for `day`.
async function rowOf(sub, day, deps) {
  let r;
  try { r = await READERS[sub.tool](sub, deps); } catch (e) { r = { at: null, windows: { seven_day: unread(`its reading failed: ${firstLine(e)}`) } }; }
  const read = Object.values(r.windows).some((w) => w.used != null) || r.credit?.remaining_usd != null;
  const why = read ? null : (r.windows.seven_day ?? Object.values(r.windows)[0])?.why ?? null;
  return { v: 1, day, at: new Date(deps.now()).toISOString(), kind: sub.tool, name: sub.name, read_at: r.at == null ? null : new Date(r.at).toISOString(), windows: r.windows,
    ...(r.credit ? { credit: r.credit } : {}), why };
}

export const readSnapshots = (path = snapshotsPath()) => jsonlRows(path).filter((r) => r.v === 1 && typeof r.day === 'string' && r.windows);

// Records today's row for each subscription that has none, each written as it is read, so a run cut
// short leaves only the rest to the next one. One run at a time on this computer.
//   -> { day, rows, busy? }
export async function takeSnapshot({ path = snapshotsPath(), subs = quotaSubscriptions(), now = Date.now, probe = probeShared, checkGo = checkGoKey, checkTokenPass = checkTokenPassKey } = {}) {
  const day = utcDay(now());
  const lock = `${path}.lock`;
  if (tryLock(lock) !== true) return { day, rows: [], busy: true };
  try {
    const held = new Set(readSnapshots(path).filter((r) => r.day === day).map(keyOf));
    const rows = [];
    for (const sub of subs.filter((s) => !held.has(keyOf(s)))) {
      const row = await rowOf(sub, day, { now, probe, checkGo, checkTokenPass });
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(row)}\n`);
      rows.push(row);
    }
    return { day, rows };
  } finally { unlock(lock); }
}

// ---- the billing file ----------------------------------------------------------------------------
const BILLING_COLUMNS = '| Tool | Name | Month | Fee (USD) | Overage (USD) |';
const cellsOf = (line) => splitRow(line).map(unquote);
const BILLING_HEADER = cellsOf(BILLING_COLUMNS).join('|').toLowerCase();

// The billing table's rows. A row desk cannot read is named and counts as not entered.
//   -> { rows: [{ kind, name, month, fee, overage }], errors: ["line <n>: <why>"] }, null where blank
export function parseBilling(text) {
  const rows = [], errors = [];
  let header = null;
  for (const [i, raw] of String(text ?? '').split('\n').entries()) {
    const line = raw.trim();
    if (!line.startsWith('|')) { header = null; continue; }
    const c = cellsOf(line);
    if (c.every((x) => /^:?-{2,}:?$/.test(x))) continue;
    const bad = (why) => errors.push(`line ${i + 1}: ${why}`);
    if (header == null) {
      header = c.join('|').toLowerCase();
      if (header !== BILLING_HEADER) bad(`the table's columns are not ${BILLING_COLUMNS}, so its rows are not read`);
      continue;
    }
    if (header !== BILLING_HEADER) continue;
    const [kind, name, month, feeText, overageText] = c;
    const fee = feeUsd(feeText), overage = feeUsd(overageText);
    if (c.length !== 5 || !KINDS.includes(kind) || !name) bad(`a billing row wants a tool (${KINDS.join(', ')}), a name, a month, a fee and an overage`);
    else if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) bad(`${kind} ${name}: month "${month}" is not YYYY-MM`);
    else if (fee === undefined) bad(`${kind} ${name}: fee "${feeText}" is not dollars`);
    else if (overage === undefined) bad(`${kind} ${name}: overage "${overageText}" is not dollars`);
    else if (rows.some((r) => r.kind === kind && r.name === name && r.month === month)) bad(`${kind} ${name} repeats ${month}`);
    else rows.push({ kind, name, month, fee, overage });
  }
  return { rows, errors };
}
export function readBilling(path = billingPath()) {
  try { return { exists: true, ...parseBilling(readFileSync(path, 'utf8')) }; } catch (e) {
    return { exists: e.code !== 'ENOENT', rows: [], errors: e.code === 'ENOENT' ? [] : [`it cannot be read (${firstLine(e)})`] };
  }
}

// ---- the report ----------------------------------------------------------------------------------
// The points of a subscription's 7-day limit used since the day before's row `prev`. Where the window
// reset between the two (its use fell, or its reset time moved), all of the new window's use.
//   -> points, or null where either day has no number
export function dayUse(row, prev) {
  const a = row?.windows?.seven_day, b = prev?.windows?.seven_day;
  if (!Number.isFinite(a?.used) || !Number.isFinite(b?.used)) return null;
  const moved = Math.abs(Date.parse(a.resets_at) - Date.parse(b.resets_at)) > SAME_WINDOW_S * 1000;
  return round1(moved || a.used < b.used ? a.used : a.used - b.used);
}

// What `snapshots` and `billing` hold for subscription `n` (its keyOf): use(n, day) its dayUse that day, and
// cash(n, month) its billing row for that month, undefined where not entered.
export function readingsOf({ snapshots, billing }) {
  const at = new Map(snapshots.map((r) => [`${keyOf(r)}\0${r.day}`, r]));
  return {
    use: (n, d) => dayUse(at.get(`${n}\0${d}`), at.get(`${n}\0${addDays(d, -1)}`)),
    cash: (n, m) => billing.rows.find((r) => keyOf(r) === n && r.month === m),
  };
}

const UNKNOWN = 'unknown';
const usd = (n) => (n == null ? UNKNOWN : `$${n.toFixed(2)}`);
const table = (head, body) => columns(head, body).map((l) => `  ${l}`);

// The report's lines: the last REPORT_DAYS days' use per subscription, then each month's cash for every
// month with an entry or a snapshot, and this one.
export function reportLines({ subs, snapshots, billing, now = Date.now(), file = billingPath() }) {
  const today = utcDay(now);
  const days = Array.from({ length: REPORT_DAYS }, (_, i) => addDays(today, i + 1 - REPORT_DAYS));
  const { use: used, cash } = readingsOf({ snapshots, billing });
  const shown = snapshots.filter((r) => days.includes(r.day));
  const names = [...new Set([...subs, ...shown, ...billing.rows].map(keyOf))];
  if (!names.length) return ['no subscription on this computer, and none in the billing file'];
  const use = (n, d) => { const p = used(n, d); return p == null ? UNKNOWN : `${p}%`; };
  // A row with no 7-day window by its kind (Token Pass) failed only where it has no reading at all.
  const failed = shown.filter((r) => !Number.isFinite(r.windows.seven_day?.used) && (r.windows.seven_day || r.why)).map((r) => `  ${r.day} ${keyOf(r)}: ${r.windows.seven_day?.why ?? r.why}`);
  const months = [...new Set([...billing.rows.map((r) => r.month), ...snapshots.map((r) => monthOf(r.day)), monthOf(today)])].sort();
  return [
    `Quota used per day: the share of the 7-day limit used since the day before's snapshot (UTC days), ${UNKNOWN} where either day has no reading`,
    ...table(['SUBSCRIPTION', ...days], names.map((n) => [n, ...days.map((d) => use(n, d))])),
    ...(failed.length ? ['', 'Days with no 7-day reading', ...failed] : []),
    '',
    `Cash per month, as entered in ${tilde(file)}${billing.exists ? '' : ` (no such file yet: one row per subscription and month under ${BILLING_COLUMNS})`}`,
    ...table(['SUBSCRIPTION', 'MONTH', 'FEE', 'OVERAGE'], names.flatMap((n) => months.map((m) => [n, m, usd(cash(n, m)?.fee), usd(cash(n, m)?.overage)]))),
    ...(billing.errors.length ? ['', 'Not read in the billing file', ...billing.errors.map((e) => `  ${e}`)] : []),
  ];
}

// ---- CLI -----------------------------------------------------------------------------------------
async function main(args) {
  const [cmd] = args;
  if (args.length !== 1 || !['run', 'report'].includes(cmd)) { console.error('usage: quota-snapshot.mjs run | report'); return 2; }
  if (cmd === 'report') {
    for (const l of reportLines({ subs: quotaSubscriptions(), snapshots: readSnapshots(), billing: readBilling() })) console.log(l);
    return 0;
  }
  const { day, rows, busy } = await takeSnapshot();
  if (busy) { console.log('quota snapshot: another run is taking it'); return 0; }
  if (rows.length) console.log(`quota snapshot ${day}: ${rows.length} subscription(s) recorded`);
  for (const r of rows.filter((x) => x.why)) console.log(`  ${keyOf(r)} has no reading: ${r.why}`);
  return 0;
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`quota-snapshot: ${firstLine(e)}`); process.exitCode = 1; });
