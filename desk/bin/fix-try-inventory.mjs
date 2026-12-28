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
//              merge_base, its start's cost): never put under a cause, each missing field named. A try from
//              before `checks` was recorded names its checks in its `what` (fix-tries.mjs sentFor)
//   base red   every ledger run of a repair ticket (`base-red-<branch>-<time>`), split by whether the branch
//              is the repo's default one. A repair's own CI or conflict try is listed as the try, not again as a run
// A try's outcome is its own PR's as GitHub has it now, so a run reads GitHub and stops where it cannot. A
// try whose PR cannot be told is listed by its ticket's state, never as merged, and named under the table.
// A day is a UTC day: a try is listed by when it was made, its dollars counted on the day the session that
// spent them started. The ledger's side is, for the tickets listed, its runs started as a fix try (`task`),
// and every run of a repair. `other tries` is what those tickets' other tries cost.
// The figures are the ledger's, so they stay on this computer.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';
import { namedFirst } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { addDays } from './day-keys.mjs';
import { configuredRepos, isBaseRedKey, isSpellKey, repoConfigValue } from './desk-env.mjs';
import { sentFor } from './fix-tries.mjs';
import { columns } from './machine.mjs';
import { ticketPrs } from './phase2-metrics.mjs';
import { archivePath, owesReopen } from './queue-store.mjs';
import { KIND_CAUSE, ticketStarts, ticketTries } from './rework.mjs';
import { readLines, readUsageLog, runUsd } from './usage-ledger.mjs';
import { workerLogs } from './worker-cost.mjs';

const KINDS = ['checks', 'conflict'];
const CAUSES = [...KINDS.map((k) => KIND_CAUSE[k]), 'base red (main)', 'base red (feature branch)', 'unknown'];
const OTHER = 'other tries';
const COLUMNS = [...CAUSES, OTHER];

export function parseArgs(argv, script = 'fix-try-inventory.mjs') {
  if (!argv.length) return { days: 21 };
  if (argv.length !== 2 || argv[0] !== '--days' || !/^[1-9]\d*$/.test(argv[1])) throw new Error(`usage: ${script} [--days <n>]`);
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

// The tickets of `repos` ([{ slug, gh, branch, batches: [{ queue, state }] }], `gh` its owner/name). Two batches may hold one ticket,
// or an archive and the queue it was admitted to again: that is one ticket, and a try both hold is one try,
// the later copy's. `landed` is whether any copy recorded a merge, `since` its first admission ('' where a
// copy recorded none), `fix` its newest, and `states` every state folder of its repo: a ticket moved to
// another batch leaves its logs in the batch it left.
// -> { tickets: [{ id, repo, gh, key, branch, landed, since, fix, tries: [{ x, t }], states: [path] }], unread: [path] }
export function readTickets(repos) {
  const out = new Map(), unread = [];
  const add = ({ slug: repo, gh, branch }, states, t) => {
    const id = `${repo}\0${t.key}`, since = t.first_added_at ?? t.added_at ?? '';
    if (!out.has(id)) out.set(id, { id, repo, gh, key: t.key, branch, landed: false, since, fix: null, tries: new Map(), states });
    const held = out.get(id);
    held.landed ||= !!t.merged_at;
    if (since < held.since) held.since = since;
    if (t.fix?.at && !(Date.parse(held.fix?.at) > Date.parse(t.fix.at))) held.fix = t.fix;
    for (const x of t.fix_tries ?? []) if (x) held.tries.set(`${x.at}\0${x.kind}\0${x.head}`, { x, t });
  };
  for (const r of repos) {
    const states = [...new Set(r.batches.map((b) => b.state))];
    for (const b of r.batches) {
      for (const file of ticketFiles(b.queue)) {
        let held = null;
        try { held = Object.entries(JSON.parse(readFileSync(file, 'utf8')).tickets ?? {}); } catch { unread.push(file); continue; }
        for (const [key, t] of held) if (t) add(r, states, { ...t, key: t.key ?? key });
      }
    }
  }
  return { tickets: [...out.values()].map((h) => ({ ...h, tries: [...h.tries.values()] })), unread };
}

// The worker starts of ticket `h` (readTickets'), and its tries matched to them (ticketTries).
// -> { starts, matches }
export function ticketMatches({ key, tries, states, since, fix }) {
  // Every batch's starts in one order, so a start follows the one before it whichever batch that was in.
  const starts = states.flatMap((state) => ticketStarts(workerLogs(state, key, since || null))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || 0);
  return { starts, matches: ticketTries(starts, { fix_tries: tries.map(({ x }) => x), fix }) };
}

// ---- one try -------------------------------------------------------------------------------------
// The fields a CI-red or conflict try needs and did not record. `m` is its match (ticketTries).
function missingOf(x, m) {
  return [
    !x.head && 'head',
    x.kind === 'checks' && !sentFor(x).length && 'checks',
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

// GitHub's PRs of `repo` (owner/name), every one, and the commits of its PR #n. Both throw where GitHub does
// not give them: a try's outcome is never guessed from the queue instead.
function ghJson(repo, what, args) {
  const r = spawnSync('gh', ['pr', ...args, '--repo', repo], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000, maxBuffer: 256 << 20 });
  try { if (r.status === 0) return JSON.parse(r.stdout); } catch { /* unread, as below */ }
  throw new Error(`${what} of ${repo} could not be read from GitHub, so how its fix tries ended is not known: ${String(r.stderr || r.error?.message || 'no answer').trim()}`);
}
const GITHUB = {
  prs: (repo) => ghJson(repo, 'the PRs', ['list', '--state', 'all', '--limit', '100000', '--json', 'number,state,title,headRefName,headRefOid,createdAt,closedAt']),
  commits: (repo, n) => ghJson(repo, `PR #${n}`, ['view', String(n), '--json', 'commits']).commits.map((c) => c.oid),
};

// The PR of `repo` that try `x` of ticket `t` was made on, as GitHub has it, or null where that is not known.
// No try records its PR, and a number the queue holds may be another repo's PR (phase2-metrics.mjs ticketPrs
// leaves those out). So it is one of the ticket's PRs already opened by then: those it recorded, on its branch
// or named for it. Of those, the one the try's worker named (`said`), or still at the try's head, or open when
// the try was made (else the last to close before it). Where several were open and ended differently, it is
// the one that holds the try's head.
function prOf(x, said, t, repo, { prs, commits }) {
  const at = Date.parse(x.at), recorded = new Set(ticketPrs(t, repo).prs.map(Number));
  const ours = prs(repo).filter((p) => Date.parse(p.createdAt) <= at
    && (p.number === said || recorded.has(p.number) || (t.branch && p.headRefName === t.branch) || p.headRefName.endsWith(`/${t.key}`) || namedFirst(t.key, p)));
  const sure = ours.find((p) => p.number === said) ?? ours.find((p) => x.head && p.headRefOid === x.head);
  if (sure) return sure;
  const open = ours.filter((p) => !(Date.parse(p.closedAt) <= at));
  if (!open.length) return ours.sort((a, b) => Date.parse(a.closedAt) - Date.parse(b.closedAt)).at(-1) ?? null;
  if (new Set(open.map((p) => p.state)).size === 1) return open[0];
  const holding = x.head ? open.filter((p) => commits(repo, p.number).includes(x.head)) : [];
  return holding.length === 1 ? holding[0] : null;
}

// What came of try `x`, one of its ticket's tries `all`, as { outcome, placed }: `t` is its copy of the ticket,
// `m` its match. A PR closed unmerged went to the person, as budget-replay.mjs reads one, unless the pass
// closed it to start its CI. With no PR known for it (`placed` false) the ticket's state stands for it, and
// never reads as merged.
function outcomeOf(x, all, t, m, repo, github) {
  const later = all.find((y) => y.kind === x.kind && !y.withdrawn && Date.parse(y.at) > Date.parse(x.at) && y.head && y.head !== x.head);
  if (later) return { outcome: `later ${x.kind} try at ${later.head.slice(0, 12)}`, placed: true }; // cut-ok: a sha
  const pr = prOf(x, saidPr(m), t, repo, github);
  if (pr?.state === 'MERGED') return { outcome: 'merged', placed: true };
  const ended = pr ? pr.state === 'CLOSED' && !(owesReopen(t) && Number(t.reopening) === pr.number) : t.state === 'done';
  return { outcome: ended || t.state === 'parked' || t.state === 'failed' || t.stuck?.why ? 'parked or stuck' : 'still open', placed: !!pr };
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
// `days` UTC days ending at `now`. `branches` is each repo's default branch, and
// `github` reads a repo's PRs and a PR's commits (GITHUB's shape).
// -> { from, to, days, rows: [{ repo, ticket, try, kind, at, head, cause, missing, started, dollars (null
//   where none were recorded), carried (null with no start), total (every dollar recorded for it), lost
//   (carried starts whose cost was not recorded), outcome, placed (false where its PR is not known), from (a
//   try's only: { x, tries, gh, branch, base }, the try as recorded, every try of its ticket, in the window
//   or not, its repo's owner/name and default branch, and the branch its ticket's PR merges into) }],
//   daily: [{ day, repo, by: { <column>: dollars }, ledger, difference }], unpriced, undated, logless }
function inventory(tickets, lines, { days, now, branches, github }) {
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
  for (const h of tickets) {
    const { id, repo, gh, key, branch, tries } = h;
    const wanted = (x) => KINDS.includes(x.kind) && inWindow(dayOf(x.at));
    undated += tries.filter(({ x }) => KINDS.includes(x.kind) && !dayOf(x.at)).length;
    if (!tries.some(({ x }) => wanted(x))) continue;
    listed.add(id);
    const all = tries.map(({ x }) => x), repair = repairCause(key, branch);
    const own = ticketMatches(h), { starts } = own, matches = new Map(own.matches.map((m) => [m.fix, m]));
    for (const { x, t } of tries) {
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
        dollars: m && m.start.result != null ? m.start.cost : null, carried, total: m ? m.start.cost + carried : 0, lost: m ? lostCosts(m.carried) : 0, ...outcomeOf(x, all, t, m, gh, github),
        from: { x, tries: all, gh, branch, base: t.pr_status?.base ?? branch } });
    }
  }
  for (const l of lines) {
    if (!branches.has(l.repo)) continue;
    const at = l.started_at ?? l.ended_at, id = `${l.repo}\0${l.ticket}`;
    const repair = repairCause(l.ticket, branches.get(l.repo));
    if (!inWindow(dayOf(at)) || !(repair || (l.start === 'task' && listed.has(id)))) continue;
    // A preflight's cost is recorded whether or not its session's was.
    const known = runUsd(l), priced = known != null, total = known ?? l.preflight_usd ?? 0;
    if (!priced) unpriced += 1;
    count(dayOf(at), l.repo, 'ledger', total);
    if (!repair || matched.has(`${id}\0${at}`)) continue;
    const cause = priced ? repair : 'unknown';
    count(dayOf(at), l.repo, cause, total);
    rows.push({ repo: l.repo, ticket: l.ticket, try: null, kind: 'repair', at, head: null, cause, missing: priced ? [] : ['start cost'], started: true,
      dollars: priced ? total : null, carried: 0, total, lost: 0, outcome: !landed.has(id) ? 'landing not recorded' : landed.get(id) ? 'landed' : 'not landed', placed: true });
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
export const usd = (n) => `${n < -0.005 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const startCell = (r) => (!r.started ? 'not started' : r.dollars == null ? 'not recorded' : usd(r.dollars));
const carriedCell = (r) => (!r.started ? '-' : `${usd(r.carried)}${r.lost ? ` (${r.lost} not recorded)` : ''}`);

function inventoryLines(v, unread) {
  const out = [`Fix tries for red checks and conflicts, and red-base repair runs, ${v.from} to ${v.to} (UTC): ${v.rows.length}`];
  if (unread.length) out.push(`Could not read, so left out: ${unread.join(', ')}`);
  if (v.undated) out.push(`Left out, with no readable time: ${plural(v.undated, 'try', 'tries')}`);
  if (v.logless) out.push(`${plural(v.logless, 'try', 'tries')} on tickets with no worker log left here, so no start could be matched`);
  if (v.rows.length) {
    out.push('', ...columns(['Repo', 'Ticket', 'Try', 'Kind', 'At', 'Head', 'Cause', 'Start', 'Carried on', 'Outcome'],
      v.rows.map((r) => [r.repo, r.ticket, r.try ?? '-', r.kind, r.at, r.head?.slice(0, 12) ?? '-', // cut-ok: a sha
        r.missing.length ? `unknown: no ${r.missing.join(', ')}` : r.cause, startCell(r), carriedCell(r), r.outcome])));
  }
  const unplaced = v.rows.filter((r) => !r.placed);
  if (unplaced.length) out.push('', `PR not known, so the outcome is the ticket's state: ${unplaced.map((r) => `${r.ticket} ${r.kind} at ${r.at}`).join(', ')}`);
  const line = (c) => {
    const rs = v.rows.filter((r) => r.cause === c), total = sum(rs.map((r) => r.total)), carried = sum(rs.map((r) => r.carried ?? 0));
    const idle = rs.filter((r) => !r.started).length, lost = rs.filter((r) => r.started && r.dollars == null).length;
    const notes = [idle && `${idle} not started`, lost && `${lost} with no start cost recorded`].filter(Boolean);
    return `  ${c}: ${usd(total)} (${usd(carried)} of it carried on), ${usd(total / v.days)} a day, ${rs.length} listed${notes.length ? `, ${notes.join(', ')}` : ''}`;
  };
  out.push('', `By cause, over ${plural(v.days, 'day')}:`, ...CAUSES.filter((c) => c !== 'unknown').map(line), 'Unknown, in no cause above:', line('unknown'));
  if (v.daily.length) {
    out.push('', 'Dollars by day, repo and cause, against the usage ledger for the same tickets:', '',
      ...columns(['Day', 'Repo', ...COLUMNS, 'Ledger', 'Difference'], v.daily.map((d) => [d.day, d.repo, ...COLUMNS.map((c) => usd(d.by[c])), usd(d.ledger), usd(d.difference)])));
  }
  const off = v.daily.filter((d) => Math.abs(d.difference) >= 0.005);
  out.push('', off.length ? `The dollars differ from the ledger's on ${plural(off.length, 'line')} above.` : 'The dollars match the ledger\'s.');
  if (v.unpriced) out.push(`${plural(v.unpriced, 'ledger run')} recorded no session cost, so the ledger's side holds at most ${v.unpriced === 1 ? 'its preflight' : 'their preflights'}.`);
  return out;
}

const defaultBranch = (slug) => { try { return repoConfigValue(slug, 'default-branch') ?? 'main'; } catch { return 'main'; } };
export const everyRepo = () => configuredRepos().map(({ slug, ghRepo }) => ({ slug, gh: ghRepo, branch: defaultBranch(slug), batches: allBatches(slug) }));

// -> { inventory, unread (the queues and archives that did not read), text } for `days` days of `repos` (every configured one) against ledger `entries`.
export function runInventory({ days }, { now = Date.now(), repos = everyRepo(), entries = readUsageLog(), github = GITHUB } = {}) {
  const { tickets, unread } = readTickets(repos);
  // A repo's PRs are listed once, and only where one of its tries needs them.
  const lists = new Map();
  const prs = (repo) => { if (!lists.has(repo)) lists.set(repo, github.prs(repo)); return lists.get(repo); };
  const v = inventory(tickets, readLines(entries), { days, now, branches: new Map(repos.map((r) => [r.slug, r.branch])), github: { ...github, prs } });
  return { inventory: v, unread, text: `${inventoryLines(v, unread).join('\n')}\n` };
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    process.stdout.write(runInventory(parseArgs(process.argv.slice(2))).text);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
