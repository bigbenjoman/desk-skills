// Which past second review repairs were sent for a P0 or P1 in the same file as the repair before them, so
// would be asked for the cause the two share (fix-tries.mjs sharedCauseBrief), what the next review found in
// that file, and what those repairs cost. It applies the brief's own rule (secondReview, sharedFiles).
//
//   node shared-cause-replay.mjs [--days <n>]     (default 21)
//
// The repairs come from each configured repo's queued and archived tickets (fix-try-inventory.mjs
// readTickets), a ticket's own second one listed by when it was made. Each is one of:
//   same file      both quote a P0 or P1 in one file
//   other          both recorded what they quoted, and no file is in both
//   missing        one of them recorded nothing it quoted, or a P0 or P1 that names no file
// The next review is the first round recorded after the repair at another head, and before the ticket's next
// review repair (findings.mjs roundRows). Its findings are those of its results file kept in the batch's
// state folder, or those the next review repair quoted at that head. One neither holds, or that cannot be
// told from a round recovered with no time of its own, is not known, and is in no rate. A repair's dollars are its worker's start and what carried it on (rework.mjs ticketTries); one
// with no start here, or whose cost was not recorded, is not known either.
// A case is no proof the two findings shared a cause. It reads only local records, makes no GitHub call and
// writes nothing. The figures are the ledger's kind, so they stay on this computer.
import { isMain } from './is-main.mjs';
import { DAY_MS } from './day-keys.mjs';
import { recordedRounds } from './duplicate-rounds.mjs';
import { keptResults } from './findings-backfill.mjs';
import { findingFile, quoted, secondReview, sharedFiles, trySnapshot } from './fix-tries.mjs';
import { everyRepo, parseArgs, plural, readTickets, ticketMatches, usd } from './fix-try-inventory.mjs';
import { columns } from './machine.mjs';
import { sameHead } from './merge-log.mjs';
import { matchedUsd } from './pass/fix-tries-run.mjs';
import { verdictModule } from './review-verdict.mjs';

const { tally, savedRound } = verdictModule;
const ms = (iso) => Date.parse(iso ?? '');
const sameTry = (a, b) => a.at === b.at && a.kind === b.kind && a.head === b.head;

// Why `pair` (secondReview's) cannot be read by the rule where it names no shared file, or null.
function missingWhy({ before, now }) {
  if (!quoted(now)) return 'it recorded nothing it quoted';
  if (!quoted(before)) return 'the repair before it recorded nothing it quoted';
  const [a, b] = [before, now].map((x) => trySnapshot(x).findings);
  return a.length && b.length && [...a, ...b].some((f) => !findingFile(f)) ? 'a P0 or P1 it or the repair before it quoted names no file' : null;
}

// The P0s and P1s round `row` of ticket `key` counted, as findings with their file:line, from the results
// file kept in one of its `states`, or null where none, or more than one review's, is of its commit, round,
// counts and, where it recorded one, review id.
function savedBlocking(states, key, row) {
  const fits = new Map();
  for (const { run, results: r } of states.flatMap((state) => keptResults(state, key))) {
    if (!sameHead(r?.sha, row.head) || r.round !== row.round || (row.review_run && row.review_run !== run)) continue;
    try {
      const got = tally(savedRound(r));
      // A verdict given again for an accepted gap is kept as a copy of its round's results.
      if (got.n.p0 === row.p0 && got.n.p1 === row.p1) fits.set(run.replace(/-accepted$/, ''), got.checks.filter((c) => c.severity !== 'P2').map((c) => ({ text: c.where ?? '' })));
    } catch { /* not readable as a round: another may be */ }
  }
  return fits.size === 1 ? [...fits.values()][0] : null;
}

// Whether the review after repair `x` found a P0 or P1 in one of `files`: true, false, or null where that is
// not known. `tries` are its ticket's, `rows` its recorded rounds. A round recovered later (findings-backfill.mjs)
// may hold no time of its own, only the recovery's: at a head no try up to `x` was sent at, it may be the next
// one, so no recorded round is taken as it.
function foundAgain(x, files, { key, states, tries, rows }) {
  const next = tries.filter((y) => y.kind === 'review' && !y.withdrawn && ms(y.at) > ms(x.at)).sort((a, b) => ms(a.at) - ms(b.at))[0];
  const before = tries.filter((y) => !(ms(y.at) > ms(x.at)));
  const later = rows.map((r) => ({ ...r, at: r.backfilled && !r.fingerprint?.started ? null : ms(r.fingerprint?.started ?? r.at) }))
    .filter((r) => !r.carried && !before.some((y) => sameHead(r.head, y.head)));
  const row = later.some((r) => r.at == null) ? null
    : later.filter((r) => r.at > ms(x.at) && !(next && r.at > ms(next.at))).sort((a, b) => a.at - b.at)[0];
  if (row && !row.p0 && !row.p1) return false;
  const quotes = next && next.head !== x.head && quoted(next) && (!row || sameHead(row.head, next.head)) ? trySnapshot(next).findings : null;
  const found = (row && savedBlocking(states, key, row)) ?? quotes;
  if (!found) return null;
  if (found.some((f) => files.includes(findingFile(f)))) return true;
  return found.some((f) => !findingFile(f)) ? null : false;
}

// The second review repairs of `repos` (fix-try-inventory.mjs everyRepo's) made in the `days` days to `now`.
// -> { days, now, unread, undated, repairs: [{ repo, ticket, at, files, missing, again, cost, before }] },
// oldest first: `files` [] for one that names no shared file, `missing` why it could not be read, or null, and,
// with a shared file, `again` as foundAgain gives it and `cost` and `before` the dollars of the repair and
// the one before it, null where not known.
export function sharedCauses({ days, now = Date.now(), repos = everyRepo() }) {
  const { tickets, unread } = readTickets(repos);
  const rounds = new Map();
  const roundsOf = (repo) => { if (!rounds.has(repo)) rounds.set(repo, recordedRounds(repos.find((r) => r.slug === repo).batches)); return rounds.get(repo); };
  const repairs = [];
  let undated = 0;
  for (const h of tickets) {
    // Each batch's copy of the ticket has its own tries, and a repair two copies hold is one.
    const pairs = [];
    for (const t of new Set(h.tries.map((y) => y.t))) {
      const pair = secondReview(t.fix_tries);
      if (pair && !pairs.some((p) => sameTry(p.now, pair.now))) pairs.push(pair);
    }
    for (const pair of pairs) {
      const at = ms(pair.now.at);
      if (!Number.isFinite(at)) { undated += 1; continue; }
      if (at < now - days * DAY_MS || at > now) continue;
      const files = sharedFiles(pair).map((s) => s.file);
      const row = { repo: h.repo, ticket: h.key, at: pair.now.at, files, missing: files.length ? null : missingWhy(pair) };
      if (files.length) {
        const { matches } = ticketMatches(h);
        const cost = (x) => matchedUsd(matches.filter((m) => sameTry(m.fix, x)));
        Object.assign(row, { again: foundAgain(pair.now, files, { key: h.key, states: h.states, tries: h.tries.map((y) => y.x), rows: roundsOf(h.repo).get(h.key)?.rows ?? [] }), cost: cost(pair.now), before: cost(pair.before) });
      }
      repairs.push(row);
    }
  }
  return { days, now, unread, undated, repairs: repairs.sort((a, b) => ms(a.at) - ms(b.at)) };
}

const money = (n) => (n == null ? 'not known' : usd(n));
const total = (xs) => { const known = xs.filter((n) => n != null); return `${usd(known.reduce((n, x) => n + x, 0))}${known.length < xs.length ? ` (${xs.length - known.length} not known)` : ''}`; };

// The report, for the terminal, from sharedCauses' answer.
export function replayText({ days, now, unread, undated, repairs }) {
  const day = (n) => new Date(n).toISOString().slice(0, 10); // cut-ok: a day
  const cases = repairs.filter((r) => r.files.length), missing = repairs.filter((r) => r.missing);
  const known = cases.filter((r) => r.again != null), again = known.filter((r) => r.again);
  const out = [`Second review repairs, ${day(now - days * DAY_MS)} to ${day(now)} (UTC): ${repairs.length}`,
    `  same file as the repair before: ${cases.length}`, `  other files, or no P0 or P1 in both: ${repairs.length - cases.length - missing.length}`, `  missing records: ${missing.length}`,
    'A case is no proof the two findings shared a cause.'];
  if (unread.length) out.push(`Could not read, so left out: ${unread.join(', ')}`);
  if (undated) out.push(`Left out, with no readable time: ${plural(undated, 'repair')}`);
  if (cases.length) {
    out.push('', ...columns(['Repo', 'Ticket', 'At', 'Next review, in that file', 'Repair', 'Repair before', 'File'],
      cases.map((r) => [r.repo, r.ticket, r.at, r.again == null ? 'not known' : r.again ? 'another P0 or P1' : 'none', money(r.cost), money(r.before), r.files.join(', ')])));
  }
  out.push('', `The next review found another P0 or P1 in that file: ${again.length} of ${known.length}${known.length ? ` (${Math.round((100 * again.length) / known.length)}%)` : ''}, and ${cases.length - known.length} not known`,
    `What the repairs cost: ${total(cases.map((r) => r.cost))}, and the repairs before them ${total(cases.map((r) => r.before))}`);
  if (missing.length) out.push('', 'Missing records, in no figure above:', ...missing.map((r) => `  ${r.repo} ${r.ticket} at ${r.at}: ${r.missing}`));
  return out.join('\n');
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const { days } = parseArgs(process.argv.slice(2), 'shared-cause-replay.mjs');
    console.log(replayText(sharedCauses({ days })));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
