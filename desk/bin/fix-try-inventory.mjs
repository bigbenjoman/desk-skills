// Every CI-red and conflict fix try, and every red-base repair run, of the last N days in every
// configured repo, with its cause, dollars and outcome, and those dollars by day, repo and cause beside
// the usage ledger's. Read-only, and it judges no try.
//
//   node fix-try-inventory.mjs [--days <n>]     (default 21)
//
// The tries come from each repo's queued and archived tickets (batches.mjs allBatches), and a try's
// dollars from its worker logs, as rework.mjs matches a start to a try: the matched start's, and apart
// from them those of the starts that carried it on. A try no start was matched to is `not started`.
//   unknown    a try with a field missing (its head, a red-check try's checks, a conflict try's base_sha or
//              merge_base, its start's cost): never put under a cause, each missing field named
//   base red   every ledger run of a repair ticket (`base-red-<branch>-<time>`), split by whether the branch
//              is the repo's default one. A repair's own CI or conflict try is listed as the try, not again as a run
// A day is a UTC day: a try is listed by when it was made, its dollars counted on the day its start
// started. The ledger's side is, for the tickets listed, its runs started as a fix try (`task`), and
// every run of a repair. `other tries` is what those tickets' tries of other kinds cost.
// The figures are the ledger's, so they stay on this computer.
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readQueue } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { mergedOf } from './budget-replay.mjs';
import { addDays } from './day-keys.mjs';
import { configuredRepos, isBaseRedKey, repoConfigValue } from './desk-env.mjs';
import { archivePath, archivedOf, prClosed, readArchive } from './queue-store.mjs';
import { ticketRework, ticketStarts } from './rework.mjs';
import { readLines, readUsageLog } from './usage-ledger.mjs';
import { workerLogs } from './worker-cost.mjs';

const USAGE = 'usage: fix-try-inventory.mjs [--days <n>]';
const KINDS = Object.freeze({ checks: 'CI red', conflict: 'conflict' });
export const CAUSES = Object.freeze(['CI red', 'conflict', 'base red (main)', 'base red (feature branch)', 'unknown']);
const OTHER = 'other tries';
const COLUMNS = [...CAUSES, OTHER];

export function parseArgs(argv) {
  if (!argv.length) return { days: 21 };
  if (argv.length !== 2 || argv[0] !== '--days' || !/^[1-9]\d*$/.test(argv[1])) throw new Error(USAGE);
  return { days: Number(argv[1]) };
}

const dayOf = (iso) => (Number.isFinite(Date.parse(iso ?? '')) ? new Date(iso).toISOString().slice(0, 10) : null);
const sum = (xs) => xs.reduce((n, x) => n + x, 0);

// The cause of every run of repair ticket `key`, or null for any other ticket.
const repairCause = (key, branch) => (branch && isBaseRedKey(key, branch) ? 'base red (main)' : /^base-red-.+-\d{14}(-\d+)?$/.test(key) ? 'base red (feature branch)' : null);

// The fields a CI-red or conflict try needs and did not record. `m` is its match (ticketRework's `tries`).
export function missingOf(x, m = null) {
  return [
    !x.head && 'head',
    x.kind === 'checks' && !x.checks?.length && 'checks',
    x.kind === 'conflict' && !x.base_sha && 'base_sha',
    x.kind === 'conflict' && !x.merge_base && 'merge_base',
    m && m.start.result == null && 'start cost',
  ].filter(Boolean);
}

// What came of try `x` of ticket `t`. A PR closed unmerged went to the person, as budget-replay.mjs reads one.
function outcomeOf(x, t) {
  const later = (t.fix_tries ?? []).find((y) => y?.kind === x.kind && !y.withdrawn && Date.parse(y.at) > Date.parse(x.at) && y.head && y.head !== x.head);
  if (later) return `later ${x.kind} try at ${later.head.slice(0, 12)}`; // cut-ok: a sha
  if (mergedOf(t)) return 'merged';
  return t.state === 'parked' || t.state === 'failed' || t.stuck?.why || prClosed(t) ? 'parked or stuck' : 'still open';
}

// How many carried starts' costs are lost. A start that left no result is not lost where a later one in
// the same log did: that log's running total holds both.
function lostCosts(carried) {
  let lost = 0, held = 0;
  for (const s of carried) {
    if (s.first) { lost += held; held = 0; }
    held = s.result == null ? held + 1 : 0;
  }
  return lost + held;
}

// Every ticket of `repos` ([{ slug, branch, batches: [{ queue, state }] }]), the archived copy of a ticket
// admitted again before its live one. -> { tickets: [{ repo, branch, state, t }], unread: [path] }
export function readTickets(repos) {
  const tickets = [], unread = [];
  for (const { slug, branch, batches } of repos) {
    for (const b of batches) {
      if (!existsSync(b.queue) && !existsSync(archivePath(b.queue))) continue;
      let q;
      try { q = readQueue(b.queue); } catch { unread.push(b.queue); continue; }
      try { readArchive(b.queue); } catch { unread.push(archivePath(b.queue)); }
      for (const [key, t] of [...Object.entries(archivedOf(q)), ...Object.entries(q.tickets ?? {})]) {
        if (t) tickets.push({ repo: slug, branch, state: b.state, t: { ...t, key: t.key ?? key } });
      }
    }
  }
  return { tickets, unread };
}

// The inventory of `tickets` (readTickets') against ledger `lines` (usage-ledger.mjs readLines') over the
// `days` UTC days ending at `now`.
// -> { from, to, days, rows: [{ repo, ticket, try, kind, at, head, cause, missing, started, dollars, carried
//   (null with no start), total (every dollar recorded for it), lost (carried starts whose cost was not
//   recorded), outcome }],
//   daily: [{ day, repo, by: { <column>: dollars }, ledger, difference, apart }], unpriced, undated, logless }
// `dollars` is null where none were recorded; `apart` is what carried starts in logs of their own cost,
// which the ledger holds as resumes or fresh starts.
export function inventory(tickets, lines, { days = 21, now = Date.now(), branches = new Map() } = {}) {
  const to = dayOf(new Date(now).toISOString()), from = addDays(to, 1 - days);
  const inWindow = (d) => d != null && d >= from && d <= to;
  const daily = new Map();
  const cell = (day, repo) => {
    const k = `${day}\0${repo}`;
    if (!daily.has(k)) daily.set(k, { day, repo, by: Object.fromEntries(COLUMNS.map((c) => [c, 0])), ledger: 0, apart: 0 });
    return daily.get(k);
  };
  // A ticket in two batches, or archived and admitted again, may hold a try twice: the copy with a start
  // stands, else the later one.
  const tries = new Map(), listed = new Set(), merged = new Map();
  let undated = 0, logless = 0;
  for (const { repo, branch, state, t } of tickets) {
    const id = `${repo}\0${t.key}`;
    merged.set(id, merged.get(id) || mergedOf(t));
    const made = (t.fix_tries ?? []).filter(Boolean);
    undated += made.filter((x) => KINDS[x.kind] && !dayOf(x.at)).length;
    if (!made.some((x) => KINDS[x.kind] && inWindow(dayOf(x.at)))) continue;
    listed.add(id);
    const logs = workerLogs(state, t.key, t.first_added_at ?? t.added_at);
    const matches = new Map(ticketRework(ticketStarts(logs), t).tries.map((m) => [m.fix, m]));
    for (const x of made) {
      const k = `${id}\0${x.at}\0${x.kind}`, m = matches.get(x) ?? null;
      if (dayOf(x.at) && (m || !tries.get(k)?.m)) tries.set(k, { repo, t, x, m, repair: repairCause(t.key, branch), logs: logs.length });
    }
  }
  const rows = [], matched = new Set();
  for (const { repo, t, x, m, repair, logs } of tries.values()) {
    const missing = missingOf(x, m);
    const cause = !KINDS[x.kind] || !inWindow(dayOf(x.at)) ? OTHER : missing.length ? 'unknown' : repair ?? KINDS[x.kind];
    const carried = m ? sum(m.carried.map((s) => s.cost)) : null;
    if (m && cause !== OTHER) for (const s of [m.start, ...m.carried]) matched.add(`${repo}\0${t.key}\0${s.at}`);
    if (m && inWindow(dayOf(m.start.at)) && !(repair && cause === OTHER)) {
      const c = cell(dayOf(m.start.at), repo);
      c.by[cause] += m.start.cost + carried;
      if (!repair) c.apart += sum(m.carried.filter((s) => s.first && s.stage !== 'task').map((s) => s.cost));
    }
    if (cause === OTHER) continue;
    if (!logs) logless += 1;
    rows.push({ repo, ticket: t.key, try: x.try ?? null, kind: x.kind, at: x.at, head: x.head ?? null, cause, missing, started: !!m,
      dollars: m && m.start.result != null ? m.start.cost : null, carried, total: m ? m.start.cost + carried : 0, lost: m ? lostCosts(m.carried) : 0, outcome: outcomeOf(x, t) });
  }
  let unpriced = 0;
  for (const l of lines) {
    const at = l.started_at ?? l.ended_at, id = `${l.repo}\0${l.ticket}`;
    const repair = repairCause(l.ticket, branches.get(l.repo));
    if (!inWindow(dayOf(at)) || !(repair || (l.start === 'task' && listed.has(id)))) continue;
    const dollars = Number.isFinite(l.usd) ? l.usd + (l.preflight_usd ?? 0) : null;
    if (dollars == null) unpriced += 1;
    const c = cell(dayOf(at), l.repo);
    c.ledger += dollars ?? 0;
    if (!repair || matched.has(`${id}\0${at}`)) continue;
    const cause = dollars == null ? 'unknown' : repair;
    c.by[cause] += dollars ?? 0;
    rows.push({ repo: l.repo, ticket: l.ticket, try: null, kind: 'repair', at, head: null, cause, missing: dollars == null ? ['start cost'] : [], started: true,
      dollars, carried: 0, total: dollars ?? 0, lost: 0, outcome: !merged.has(id) ? 'landing not recorded' : merged.get(id) ? 'landed' : 'not landed' });
  }
  const order = (a, b) => String(a.repo).localeCompare(String(b.repo));
  return {
    from, to, days, undated, unpriced, logless,
    rows: rows.sort((a, b) => order(a, b) || Date.parse(a.at) - Date.parse(b.at) || a.ticket.localeCompare(b.ticket)),
    daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day) || order(a, b))
      .map((d) => ({ ...d, difference: d.ledger - sum(COLUMNS.map((c) => d.by[c])) })),
  };
}

const usd = (n) => `${n < -0.005 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Rows of cells as padded columns, the first row the headings.
function table(rows) {
  const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(wide[i])).join('  ').trimEnd());
}
const startCell = (r) => (!r.started ? 'not started' : r.dollars == null ? 'not recorded' : usd(r.dollars));
const carriedCell = (r) => (!r.started ? '-' : `${usd(r.carried)}${r.lost ? ` (${r.lost} not recorded)` : ''}`);

// The inventory as the terminal shows it.
export function inventoryLines(v, { unread = [] } = {}) {
  const out = [`Fix tries for red checks and conflicts, and red-base repair runs, ${v.from} to ${v.to} (UTC): ${v.rows.length}`];
  if (unread.length) out.push(`Could not read, so left out: ${unread.join(', ')}`);
  if (v.undated) out.push(`Left out, with no readable time: ${plural(v.undated, 'try', 'tries')}`);
  if (v.logless) out.push(`${plural(v.logless, 'try', 'tries')} on tickets with no worker log left here, so no start could be matched`);
  if (v.rows.length) {
    out.push('', ...table([['Repo', 'Ticket', 'Try', 'Kind', 'At', 'Head', 'Cause', 'Start', 'Carried on', 'Outcome'],
      ...v.rows.map((r) => [r.repo, r.ticket, String(r.try ?? '-'), r.kind, r.at, r.head?.slice(0, 12) ?? '-', // cut-ok: a sha
        r.missing.length ? `unknown: no ${r.missing.join(', ')}` : r.cause, startCell(r), carriedCell(r), r.outcome])]));
  }
  const line = (c) => {
    const rs = v.rows.filter((r) => r.cause === c), total = sum(rs.map((r) => r.total)), carried = sum(rs.map((r) => r.carried ?? 0));
    const idle = rs.filter((r) => !r.started).length, lost = rs.filter((r) => r.started && r.dollars == null).length;
    const notes = [idle && `${idle} not started`, lost && `${lost} with no start cost recorded`].filter(Boolean);
    return `  ${c}: ${usd(total)} (${usd(carried)} of it carried on), ${usd(total / v.days)} a day, ${rs.length} listed${notes.length ? `, ${notes.join(', ')}` : ''}`;
  };
  out.push('', `By cause, over ${plural(v.days, 'day')}:`, ...CAUSES.filter((c) => c !== 'unknown').map(line), 'Unknown, in no cause above:', line('unknown'));
  if (v.daily.length) {
    out.push('', 'Dollars by day, repo and cause, against the usage ledger for the same tickets:', '',
      ...table([['Day', 'Repo', ...COLUMNS, 'Ledger', 'Difference'], ...v.daily.map((d) => [d.day, d.repo, ...COLUMNS.map((c) => usd(d.by[c])), usd(d.ledger), usd(d.difference)])]));
  }
  const off = v.daily.filter((d) => Math.abs(d.difference) >= 0.005), apart = sum(v.daily.map((d) => d.apart));
  out.push('', off.length ? `The dollars differ from the ledger's on ${plural(off.length, 'line')} above.` : 'The dollars match the ledger\'s.');
  if (apart >= 0.005) out.push(`${usd(apart)} was carried on in sessions the ledger holds as resumes or fresh starts, so its side leaves that out.`);
  if (v.unpriced) out.push(`${plural(v.unpriced, 'ledger run')} recorded no cost, so the ledger's side leaves ${v.unpriced === 1 ? 'it' : 'them'} out.`);
  return out;
}

const defaultBranch = (slug) => { try { return repoConfigValue(slug, 'default-branch') ?? 'main'; } catch { return 'main'; } };
const everyRepo = () => configuredRepos().map(({ slug }) => ({ slug, branch: defaultBranch(slug), batches: allBatches(slug) }));

// -> { inventory, text } for `days` days of `repos` (every configured one) against ledger `entries`.
export function runInventory({ days }, { now = Date.now(), repos = everyRepo(), entries = readUsageLog() } = {}) {
  const { tickets, unread } = readTickets(repos);
  const v = inventory(tickets, readLines(entries), { days, now, branches: new Map(repos.map((r) => [r.slug, r.branch])) });
  return { inventory: v, text: `${inventoryLines(v, { unread }).join('\n')}\n` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  try {
    process.stdout.write(runInventory(parseArgs(process.argv.slice(2))).text);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
