// Every CI-red and conflict fix try, and every red-base repair run, of the last N days in every
// configured repo, with its cause, dollars and outcome, and those dollars by day, repo and cause beside
// the usage ledger's. Read-only, and it judges no try.
//
//   node fix-try-inventory.mjs [--days <n>]     (default 21)
//
// The tries come from each repo's queued and archived tickets (batches.mjs allBatches), and a try's
// dollars from its worker logs, as rework.mjs ticketTries matches a start to a try: the matched start's,
// and apart from them those of the starts that carried it on. A try no start was matched to is `not started`.
//   unknown    a try with a field missing (its head, a red-check try's checks, a conflict try's base_sha or
//              merge_base, its start's cost): never put under a cause, each missing field named
//   base red   every ledger run of a repair ticket (`base-red-<branch>-<time>`), split by whether the branch
//              is the repo's default one. A repair's own CI or conflict try is listed as the try, not again as a run
// A try's outcome is its own PR's. Where the ticket's records cannot say which of its PRs that was, the
// outcome says the PR's end is not recorded, rather than giving another PR's.
// A day is a UTC day: a try is listed by when it was made, its dollars counted on the day the session that
// spent them started. The ledger's side is, for the tickets listed, its runs started as a fix try (`task`),
// and every run of a repair. `other tries` is what those tickets' other tries cost.
// The figures are the ledger's, so they stay on this computer.
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reworked } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { mergedOf } from './budget-replay.mjs';
import { addDays } from './day-keys.mjs';
import { configuredRepos, isBaseRedKey, isSpellKey, repoConfigValue } from './desk-env.mjs';
import { archivePath, mergedPrs, owesReopen, prClosed } from './queue-store.mjs';
import { KIND_CAUSE, ticketStarts, ticketTries } from './rework.mjs';
import { readLines, readUsageLog } from './usage-ledger.mjs';
import { workerLogs } from './worker-cost.mjs';

const USAGE = 'usage: fix-try-inventory.mjs [--days <n>]';
const KINDS = ['checks', 'conflict'];
const CAUSES = [...KINDS.map((k) => KIND_CAUSE[k]), 'base red (main)', 'base red (feature branch)', 'unknown'];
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
const repairCause = (key, branch) => (branch && isBaseRedKey(key, branch) ? 'base red (main)' : isSpellKey(key) ? 'base red (feature branch)' : null);

// ---- the tickets ---------------------------------------------------------------------------------
// The files holding queue `queue`'s tickets, oldest first: each archive an earlier batch of it left
// (queue.mjs init sets one aside as `.bak-<time>`), its archive, then the queue itself.
function ticketFiles(queue) {
  const dir = dirname(queue), archive = basename(archivePath(queue));
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  return [...names.filter((n) => n.startsWith(`${archive}.bak-`)).sort(), archive, basename(queue)].filter((n) => names.includes(n)).map((n) => join(dir, n));
}

// The tickets of `repos` ([{ slug, branch, batches: [{ queue, state }] }]). Two batches may hold one ticket,
// or an archive and the queue it was admitted to again: that is one ticket, and a try both hold is one try,
// the later copy's. `landed` is whether any copy recorded a merge, `since` its first admission ('' where a
// copy recorded none), `fix` its newest, and `states` every state folder of its repo: a ticket moved to
// another batch leaves its logs in the batch it left.
// -> { tickets: [{ id, repo, key, branch, landed, since, fix, tries: [{ x, t, live }], states: [path] }], unread: [path] }
function readTickets(repos) {
  const out = new Map(), unread = [];
  const add = (repo, branch, states, live, t) => {
    const id = `${repo}\0${t.key}`, since = t.first_added_at ?? t.added_at ?? '';
    if (!out.has(id)) out.set(id, { id, repo, key: t.key, branch, landed: false, since, fix: null, tries: new Map(), states });
    const held = out.get(id);
    held.landed ||= !!t.merged_at;
    if (since < held.since) held.since = since;
    if (t.fix?.at && !(Date.parse(held.fix?.at) > Date.parse(t.fix.at))) held.fix = t.fix;
    for (const x of t.fix_tries ?? []) if (x) held.tries.set(`${x.at}\0${x.kind}\0${x.head}`, { x, t, live });
  };
  for (const { slug, branch, batches } of repos) {
    const states = [...new Set(batches.map((b) => b.state))];
    for (const b of batches) {
      for (const file of ticketFiles(b.queue)) {
        let held = null;
        try { held = Object.entries(JSON.parse(readFileSync(file, 'utf8')).tickets ?? {}); } catch { unread.push(file); continue; }
        for (const [key, t] of held) if (t) add(slug, branch, states, file === b.queue, { ...t, key: t.key ?? key });
      }
    }
  }
  return { tickets: [...out.values()].map((h) => ({ ...h, tries: [...h.tries.values()] })), unread };
}

// ---- one try -------------------------------------------------------------------------------------
// The fields a CI-red or conflict try needs and did not record. `m` is its match (ticketTries).
function missingOf(x, m) {
  return [
    !x.head && 'head',
    x.kind === 'checks' && !x.checks?.length && 'checks',
    x.kind === 'conflict' && !x.base_sha && 'base_sha',
    x.kind === 'conflict' && !x.merge_base && 'merge_base',
    m && m.start.result == null && 'start cost',
  ].filter(Boolean);
}

// The PR the worker of match `m` (ticketTries) said it finished on, or null.
function saidPr(m) {
  const done = m && [m.start, ...m.carried].findLast((s) => s.end?.kind === 'AUTOPILOT_DONE');
  return Number(/\bpr=#?(\d+)/.exec(done?.end.value ?? '')?.[1]) || null;
}

// How the PR try `x` was made on ended, as its ticket `t` records it: 'merged', 'current' (it is the ticket's
// latest PR, whose state `t` gives) or 'unrecorded'. No try records its PR. Its worker may have named it
// (`said`); otherwise it is read from when the try was made, against the two merges a ticket keeps, its
// first's time (`merged_at`) and its newest (`merge`). From its first merge on a ticket keeps every PR it had,
// in order (queue-store.mjs keepPrs), one closed unmerged included: where a try may have been on either of
// two, neither's end is taken for it. A PR closed before the first merge is kept nowhere, so a try on one is
// told apart only by its worker's word.
function prEnd(x, said, t, live) {
  const at = Date.parse(x.at), latest = t.result?.pr == null ? null : Number(t.result.pr), newest = t.merge?.pr == null ? null : Number(t.merge.pr);
  const prs = [...new Set([...mergedPrs(t).map((p) => p.pr), ...(latest == null ? [] : [latest])])];
  // A live ticket requeued after a merge (batch-state.mjs reworked) keeps that merge's record, not its latest PR's.
  const current = mergedOf(t) && !(live && reworked(t)) ? 'merged' : 'current';
  const first = at <= Date.parse(t.merged_at);
  if (said != null) {
    if (said === newest || (first && said === prs[0])) return 'merged';
    return latest == null || said === latest ? current : 'unrecorded';
  }
  if (first) return 'merged';
  // The PRs it may have been on: those after the first merge's up to the newest merge's, or those since.
  const i = prs.indexOf(newest), before = at <= Date.parse(t.merge?.at);
  const maybe = !t.merged_at ? [] : before ? prs.slice(1, i < 0 ? undefined : i + 1) : prs.slice(Math.max(i, 0) + 1);
  return maybe.length > 1 ? 'unrecorded' : before ? 'merged' : current;
}

// What came of try `x`, one of its ticket's tries `all`, as its copy `t` of the ticket records it, `m` its
// match. A PR closed unmerged went to the person, as budget-replay.mjs reads one, unless the pass closed it
// to start its CI.
function outcomeOf(x, all, t, live, m) {
  const later = all.find((y) => y.kind === x.kind && !y.withdrawn && Date.parse(y.at) > Date.parse(x.at) && y.head && y.head !== x.head);
  if (later) return `later ${x.kind} try at ${later.head.slice(0, 12)}`; // cut-ok: a sha
  const end = prEnd(x, saidPr(m), t, live);
  if (end !== 'current') return end === 'merged' ? 'merged' : 'its PR\'s end not recorded';
  return t.state === 'parked' || t.state === 'failed' || t.stuck?.why || (prClosed(t) && !owesReopen(t)) ? 'parked or stuck' : 'still open';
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

// ---- the inventory --------------------------------------------------------------------------------
// The inventory of `tickets` (readTickets') against ledger `lines` (usage-ledger.mjs readLines') over the
// `days` UTC days ending at `now`. `branches` is each repo's default branch.
// -> { from, to, days, rows: [{ repo, ticket, try, kind, at, head, cause, missing, started, dollars (null
//   where none were recorded), carried (null with no start), total (every dollar recorded for it), lost
//   (carried starts whose cost was not recorded), outcome }],
//   daily: [{ day, repo, by: { <column>: dollars }, ledger, difference }], unpriced, undated, logless }
function inventory(tickets, lines, { days, now, branches }) {
  const to = dayOf(new Date(now).toISOString()), from = addDays(to, 1 - days);
  const inWindow = (d) => d != null && d >= from && d <= to;
  const daily = new Map();
  const count = (day, repo, column, dollars) => {
    if (!inWindow(day)) return;
    const k = `${day}\0${repo}`;
    if (!daily.has(k)) daily.set(k, { day, repo, by: Object.fromEntries(COLUMNS.map((c) => [c, 0])), ledger: 0 });
    if (column === 'ledger') daily.get(k).ledger += dollars;
    else daily.get(k).by[column] += dollars;
  };
  const rows = [], listed = new Set(), matched = new Set();
  const landed = new Map(tickets.map((h) => [h.id, h.landed]));
  let undated = 0, logless = 0, unpriced = 0;
  for (const { id, repo, key, branch, tries, states, since, fix } of tickets) {
    const wanted = (x) => KINDS.includes(x.kind) && inWindow(dayOf(x.at));
    undated += tries.filter(({ x }) => KINDS.includes(x.kind) && !dayOf(x.at)).length;
    if (!tries.some(({ x }) => wanted(x))) continue;
    listed.add(id);
    const all = tries.map(({ x }) => x), repair = repairCause(key, branch);
    // Every batch's starts in one order, so a start follows the one before it whichever batch that was in.
    const starts = states.flatMap((state) => ticketStarts(workerLogs(state, key, since || null))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || 0);
    const matches = new Map(ticketTries(starts, { fix_tries: all, fix }).map((m) => [m.fix, m]));
    for (const { x, t, live } of tries) {
      const m = matches.get(x) ?? null, missing = missingOf(x, m);
      const cause = !wanted(x) ? OTHER : missing.length ? 'unknown' : repair ?? KIND_CAUSE[x.kind];
      // A repair's other tries are listed below, as its ledger runs.
      if (m && !(repair && cause === OTHER)) {
        // A resume in the same log is on its log's ledger line, so on the day that log started.
        let day = null;
        for (const s of [m.start, ...m.carried]) {
          if (s.first) day = dayOf(s.at);
          matched.add(`${id}\0${s.at}`);
          count(day, repo, cause, s.cost);
        }
      }
      if (cause === OTHER) continue;
      if (!starts.length) logless += 1;
      const carried = m ? sum(m.carried.map((s) => s.cost)) : null;
      rows.push({ repo, ticket: key, try: x.try ?? null, kind: x.kind, at: x.at, head: x.head ?? null, cause, missing, started: !!m,
        dollars: m && m.start.result != null ? m.start.cost : null, carried, total: m ? m.start.cost + carried : 0, lost: m ? lostCosts(m.carried) : 0, outcome: outcomeOf(x, all, t, live, m) });
    }
  }
  for (const l of lines) {
    const at = l.started_at ?? l.ended_at, id = `${l.repo}\0${l.ticket}`;
    const repair = repairCause(l.ticket, branches.get(l.repo));
    if (!inWindow(dayOf(at)) || !(repair || (l.start === 'task' && listed.has(id)))) continue;
    // A preflight's cost is recorded whether or not its session's was.
    const priced = Number.isFinite(l.usd), total = (priced ? l.usd : 0) + (l.preflight_usd ?? 0);
    if (!priced) unpriced += 1;
    count(dayOf(at), l.repo, 'ledger', total);
    if (!repair || matched.has(`${id}\0${at}`)) continue;
    const cause = priced ? repair : 'unknown';
    count(dayOf(at), l.repo, cause, total);
    rows.push({ repo: l.repo, ticket: l.ticket, try: null, kind: 'repair', at, head: null, cause, missing: priced ? [] : ['start cost'], started: true,
      dollars: priced ? total : null, carried: 0, total, lost: 0, outcome: !landed.has(id) ? 'landing not recorded' : landed.get(id) ? 'landed' : 'not landed' });
  }
  const order = (a, b) => String(a.repo).localeCompare(String(b.repo));
  return {
    from, to, days, undated, unpriced, logless,
    rows: rows.sort((a, b) => order(a, b) || Date.parse(a.at) - Date.parse(b.at) || a.ticket.localeCompare(b.ticket)),
    daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day) || order(a, b))
      .map((d) => ({ ...d, difference: d.ledger - sum(COLUMNS.map((c) => d.by[c])) })),
  };
}

// ---- what the terminal shows ---------------------------------------------------------------------
const usd = (n) => `${n < -0.005 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Rows of cells as padded columns, the first row the headings.
function table(rows) {
  const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(wide[i])).join('  ').trimEnd());
}
const startCell = (r) => (!r.started ? 'not started' : r.dollars == null ? 'not recorded' : usd(r.dollars));
const carriedCell = (r) => (!r.started ? '-' : `${usd(r.carried)}${r.lost ? ` (${r.lost} not recorded)` : ''}`);

function inventoryLines(v, unread) {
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
  const off = v.daily.filter((d) => Math.abs(d.difference) >= 0.005);
  out.push('', off.length ? `The dollars differ from the ledger's on ${plural(off.length, 'line')} above.` : 'The dollars match the ledger\'s.');
  if (v.unpriced) out.push(`${plural(v.unpriced, 'ledger run')} recorded no session cost, so the ledger's side holds at most ${v.unpriced === 1 ? 'its preflight' : 'their preflights'}.`);
  return out;
}

const defaultBranch = (slug) => { try { return repoConfigValue(slug, 'default-branch') ?? 'main'; } catch { return 'main'; } };
const everyRepo = () => configuredRepos().map(({ slug }) => ({ slug, branch: defaultBranch(slug), batches: allBatches(slug) }));

// -> { inventory, text } for `days` days of `repos` (every configured one) against ledger `entries`.
export function runInventory({ days }, { now = Date.now(), repos = everyRepo(), entries = readUsageLog() } = {}) {
  const { tickets, unread } = readTickets(repos);
  const v = inventory(tickets, readLines(entries), { days, now, branches: new Map(repos.map((r) => [r.slug, r.branch])) });
  return { inventory: v, text: `${inventoryLines(v, unread).join('\n')}\n` };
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
