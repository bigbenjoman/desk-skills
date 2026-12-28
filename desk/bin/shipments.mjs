// Every merge desk shipped, once each, from the queue's own records: what the Levers trends count, so a
// repo's levers row never changes them.
//
// A shipment is one merged PR of one ticket. A ticket's rows are read from every batch, live and archived,
// and from each queue's archive beside its live tickets (queue-store.mjs), since a ticket admitted again
// after merging has a fresh live row and its first merge only in the archive. Copies of one merge are one
// shipment. A second merged PR is a second shipment, and an admission with no merge of its own is none.
//
// A merge's time is its queue row's, or, for a PR the row kept with no time (queue-store.mjs keepPrs), its
// line in a batch's merge-stages.jsonl, or the ticket ledger's record of it. A merge desk cannot date, or
// cannot match to an admission, is a coverage gap with its reason, never a shipment on a guessed day.
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { onOpenPr, readQueue, reworked, shippedElsewhereOf } from './batch-state.mjs';
import { ranInCloud } from './cloud-worker.mjs';
import { DAY_MS } from './day-keys.mjs';
import { slugOf } from './desk-env.mjs';
import { EVIDENCE_KEEP_DAYS } from './levers-evaluate.mjs';
import { readStages } from './merge-stages.mjs';
import { keptRow, spawnRecords } from './phase0-report.mjs';
import { isBaseRedRepair } from './queue-states.mjs';
import { admissionsOf, archivedOf, mergedPrs, recordedPr } from './queue-store.mjs';
import { TRANSITIONS, joinedAs, mergesIn, movesIn, read as readLedger } from './ticket-ledger.mjs';
import { addSplits, logNames, workerLogs } from './worker-cost.mjs';

export const GAP = Object.freeze({
  undated: 'the queue kept its PR but no merge date',
  no_admission: 'no admission is recorded before it merged',
  no_ticket: 'no queue record of the ticket is left',
});

const ms = (at) => Date.parse(at ?? '');
const iso = (at) => new Date(at).toISOString();
const ordered = (xs) => [...new Set(xs)].sort((a, b) => a - b);

// When ticket entry `t` was admitted. One moved without its PR joins the other queue at the time of the move
// (queue.mjs transfer), which is no admission: its earlier times are in moved_from, where a second move leaves
// the first one's joining time too, which only the ledger tells from an admission (`joinedAt`). MOVE_MS is how
// near the last move's own time that joining is.
const MOVE_MS = 60_000;
function admittedTimes(t, joinedAt) {
  const before = (t.moved_from?.admitted ?? []).map(ms).filter(Number.isFinite);
  const joined = (at) => before.length > 0 && Math.abs(at - ms(t.moved_from.at)) < MOVE_MS;
  return ordered([...before.filter((at) => before.length < 2 || !joinedAt(t.key, at)), ...admissionsOf(t).map(ms).filter((at) => Number.isFinite(at) && !joined(at))]);
}

// The numbers of the PRs of another repo than `slug`'s that ticket `t` records (needs-you's elsewhereDone). This
// repo's own PR of that number is not the ticket's, so nothing keyed by number alone may date it.
function foreignPrs(t, slug) {
  const said = shippedElsewhereOf(t.result?.summary);
  const repo = (url) => /github\.com\/([\w.-]+\/[\w.-]+)\/pull\//.exec(url ?? '')?.[1];
  return [...mergedPrs(t), recordedPr(t, t.pr_status?.pr), ...(said ? [said] : [])].filter((x) => repo(x.url) && slugOf(repo(x.url)) !== slug).map((x) => x.pr);
}

// The merges queue row `t` records as its own: { dated: [{ pr, at }], undated: [pr], unmerged: [pr] }, `pr` null
// where none is named. `merged_at` is its first merge, so the first PR it kept's, and `merge` its last. One
// done by another ticket's PR (done_by) has that PR's time as its merged_at, which is no merge of its own. A
// kept PR its status reads open or closed is `unmerged`: keepPrs keeps a second PR whether or not it merged.
function mergesOf(t) {
  const other = t.done_by?.pr == null ? null : Number(t.done_by.pr);
  const kept = mergedPrs(t).map((x) => x.pr);
  const dated = [];
  const undated = kept.slice(1);
  const add = (pr, at) => {
    const n = pr == null ? null : Number(pr);
    if (Number.isFinite(ms(at)) && !(other != null && (n == null || n === other))) dated.push({ pr: n, at: ms(at) });
  };
  if (t.merge?.pr != null) add(t.merge.pr, t.merge.at);
  // With other PRs kept, nothing says which one a merge recorded with no PR is.
  else if (t.merge && kept.length && t.result?.pr != null) undated.push(Number(t.result.pr));
  const s = t.pr_status;
  const own = [t.result?.pr, t.shipped_pr, t.merge?.pr, ...kept].some((n) => n != null && Number(n) === Number(s?.pr));
  if (own && s.state === 'MERGED') add(s.pr, s.merged_at);
  add(kept[0] ?? t.merge?.pr ?? t.result?.pr, t.merged_at);
  return { dated, undated, unmerged: own && ['OPEN', 'CLOSED'].includes(s.state) ? [Number(s.pr)] : [] };
}

// Each ticket's rows in `batches`, its live one before its archived one, and each batch's merge-stages lines.
//   -> { copies: Map key -> [{ b, q, t }], stages: Map key -> [line], errors: [{ file, line, message }] }
function readBatches(batches) {
  const copies = new Map();
  const stages = new Map();
  const errors = [];
  const push = (map, key, v) => map.set(key, [...(map.get(key) ?? []), v]);
  for (const b of batches) {
    for (const e of readStages(b.state)) if (e.key) push(stages, e.key, e);
    if (!existsSync(b.queue)) continue;
    let q;
    try { q = readQueue(b.queue); } catch (e) { errors.push({ file: b.queue, line: null, message: e.message }); continue; }
    const rows = (tickets, live) => { for (const [key, t] of Object.entries(tickets ?? {})) push(copies, key, { b, q, t: { ...t, key }, live }); };
    rows(q.tickets, true);
    rows(archivedOf(q), false);
  }
  return { copies, stages, errors };
}

// What the ticket ledger beside a repo's standing queue says: { mergedAt(key, pr) -> ms or null, joinedAt(key, at),
// stateBy(key, by) -> the state the ticket last took before `by` (ms), or null }. The ledger is long, so it is read
// at the first question, which only an undated PR, a ticket moved twice or a row written since asks.
function ledgerOf(batches) {
  let got = null;
  const read = () => {
    if (got) return got;
    const standing = batches.find((b) => b.name == null);
    let events = [];
    try { if (standing) events = readLedger(dirname(standing.queue)).events; } catch { /* no ledger: it answers nothing */ }
    // An event whose transition leaves the state as it was names none, unless its fields do.
    const states = new Map();
    for (const e of events) {
      const to = e.data?.fields?.state ?? TRANSITIONS[e.type]?.to;
      if (e.key && typeof to === 'string') states.set(e.key, [...(states.get(e.key) ?? []), { at: ms(e.at), to }]);
    }
    got = { merged: new Map(mergesIn(events).map(({ key, m }) => [`${key}\0${m.pr}`, ms(m.at)])), joined: movesIn(events).joined, states };
    return got;
  };
  return {
    stateBy: (key, by) => (read().states.get(key) ?? []).findLast((s) => s.at < by)?.to ?? null,
    mergedAt: (key, pr) => { const at = read().merged.get(`${key}\0${pr}`); return Number.isFinite(at) ? at : null; },
    joinedAt: (key, at) => read().joined.has(joinedAs(key, at)),
  };
}

// One ticket's merges, a PR once at the earliest time any record gives it: { merges: [{ pr, at }] oldest
// first, undated: [pr] }. A merge that names no PR counts only where no record of the ticket names one.
function mergesFor(key, rows, lines, ledger, slug) {
  const found = rows.map((c) => mergesOf(c.t));
  const foreign = new Set(rows.flatMap((c) => foreignPrs(c.t, slug)));
  const here = lines.filter((e) => !foreign.has(Number(e.pr)));
  const at = new Map();
  const note = (m) => at.set(m.pr, Math.min(m.at, at.get(m.pr) ?? Infinity));
  const dated = found.flatMap((f) => f.dated);
  dated.filter((m) => m.pr != null).forEach(note);
  for (const e of here) if (!e.unmerged && !e.unread && Number.isFinite(ms(e.merged))) note({ pr: Number(e.pr), at: ms(e.merged) });
  if (!at.size) dated.forEach(note);
  const never = new Set([...found.flatMap((f) => f.unmerged), ...here.filter((e) => e.unmerged).map((e) => Number(e.pr))]);
  const undated = [];
  for (const pr of new Set(found.flatMap((f) => f.undated))) {
    if (at.has(pr)) continue;
    const when = foreign.has(pr) ? null : ledger.mergedAt(key, pr);
    if (when != null) note({ pr, at: when });
    else if (!never.has(pr)) undated.push(pr);
  }
  return { merges: [...at].map(([pr, x]) => ({ pr, at: x })).sort((a, b) => a.at - b.at), undated };
}

// The row that holds a shipment's work: one admitted at `admitted`, before one that only remembers that
// admission, whose own fix tries and cloud session are a later round's (`own` false).
function holderOf(rows, admitted, joinedAt) {
  const own = rows.find((c) => ms(c.t.added_at) === admitted || (c.t.moved_from?.admitted ?? []).some((x) => ms(x) === admitted));
  return own ? { ...own, own: true } : { ...rows.find((c) => admittedTimes(c.t, joinedAt).includes(admitted)), own: false };
}

// The queue entry one shipment's figures are read from: `t` over its own span alone, from its admission, or
// the ticket's merge before it, to the round after it. What another round recorded is taken off it, its cloud
// session too where that started outside the span; one with no recorded start is the last merge's. `unsure`: the
// ticket keeps only its latest session, so where that ran after this merge, an earlier one may have built it.
function spanOf({ t, own }, { from, until, merged, last }) {
  const inSpan = (at) => !(at < from) && !(at >= (until ?? Infinity));
  const { cloud, ...rest } = t;
  const began = ms(cloud?.started);
  const ran = own && !!cloud && (Number.isFinite(began) ? inSpan(began) : last);
  return {
    span: { ...rest, added_at: iso(from), merged_at: iso(merged), fix_tries: (t.fix_tries ?? []).filter((y) => inSpan(ms(y.at))),
      ...(until == null ? {} : { counted_until: iso(until) }), ...(ran ? { cloud, ...(Number.isFinite(began) ? { location: 'cloud' } : {}) } : { location: 'local' }) },
    unsure: own && !ran && ranInCloud(t) && began >= merged,
  };
}

// Row `row` with what its ticket ran in the batches it was moved from added (`more`, their rows of the same span):
// a move leaves its logs and run records behind (queue.mjs transfer).
const withEarlier = (row, more) => more.reduce((r, m) => ({
  ...r, cost: r.cost + m.cost, cost_complete: r.cost_complete && m.cost_complete, input: r.input + m.input, output: r.output + m.output,
  starts: r.starts + m.starts, denials: r.denials + m.denials, start_records: [...m.start_records, ...r.start_records],
  preflight_cost: r.preflight_cost + m.preflight_cost, run_costs: [...m.run_costs, ...r.run_costs], cost_split: addSplits([m.cost_split, r.cost_split]),
}), row);

// How long after an admission its spend is followed, and how many finished weeks of admissions are.
export const FOLLOW_DAYS = 7;
export const FOLLOWED_WEEKS = 6;
const followedFrom = (now) => now - ((FOLLOWED_WEEKS + 1) * 7 + 1) * DAY_MS;

// What had become of a ticket by `until`, the end of the time its admission at `at` is followed for: `holder`
// is holderOf's for that admission and `merges` the ticket's. `finished` is done with no merge of its own on
// record and no PR still open. The row says how it stands now, so what a later round or write replaced is asked
// of the ledger (`stateBy`, ledgerOf's); where that does not say, a ticket sent round again reads open.
function endOf({ t, own }, merges, at, until, stateBy) {
  if (merges.some((m) => m.at >= at && m.at < until)) return 'merged';
  const before = (x) => !(ms(x) >= until);
  const written = before(t.archived_at ?? t.updated_at);
  if (!own || !before(t.requeued_at)) return stateBy(t.key, until) === 'failed' ? 'failed' : 'open';
  if (t.state === 'failed' && before(t.failed?.at)) return 'failed';
  // Only a requeue clears a row's failure, so one recorded done since, a person having shipped it, still has it.
  if (ms(t.failed?.at) < until && (stateBy(t.key, until) ?? (written ? t.state : 'failed')) === 'failed') return 'failed';
  if (t.state !== 'done' || onOpenPr(t) || merges.some((m) => m.at >= at)) return 'open';
  return written || stateBy(t.key, until) === 'done' ? 'finished' : 'open';
}

// Every shipment of repo `slug`'s `batches` in the EVIDENCE_KEEP_DAYS before `now`, as its per-ticket row
// (phase0-report.mjs ticketRow) with its `pr` and the span its logs are `counted` over, and the row of each red base's repair admitted then that ran and
// has not merged, `merged_at` null, whose spend counts. `admissions` is how often the tickets it holds were
// admitted, a repair left out, and `admitted` every admission made then, merged or not, a repair's left out too.
// Each row is kept in `memo` (phase0-report.mjs keptRow).
// `followed` is each admission since followedFrom, merged or not, with its known spend in the FOLLOW_DAYS after
// it, or up to the ticket's next admission: a run counts when it ends, and `cost_complete` is false where one
// started in that time is not in the spend. `tickets` is every ticket the queues hold.
//   -> { rows, admissions, admitted: [{ key, at }], followed: [{ key, at, end (endOf's), repair, cost, cost_complete }],
//        tickets: [key], gaps: [{ key, pr, merged_at, why }] newest first, errors }
export function shippedRows(slug, batches, now, memo) {
  const inWindow = (at) => at >= now - EVIDENCE_KEEP_DAYS * DAY_MS && at < now;
  const { copies, stages, errors } = readBatches(batches);
  const records = new Map();
  const recordsOf = (state) => { if (!records.has(state)) records.set(state, spawnRecords(state)); return records.get(state); };
  // Each row read, by the logs and the cloud session its spend is of. `spendIn` gives a row of the same spend,
  // reading its logs only where none has.
  const read = new Map();
  const listed = new Map();
  const logsOf = (state, t) => {
    if (!listed.has(state)) listed.set(state, logNames(state));
    return workerLogs(state, t.key, t.added_at, t.counted_until, listed.get(state));
  };
  const spendId = ({ b }, t) => JSON.stringify([b.state, t.key, ranInCloud(t) ? t.cloud?.session ?? true : null, logsOf(b.state, t)]);
  const rowIn = (c, t, part) => {
    const row = keptRow(memo, { q: c.q, state: c.b.state, slug, batch: c.b.name ?? null, t, records: recordsOf(c.b.state) }, part);
    read.set(spendId(c, t), row);
    return row;
  };
  const spendIn = (c, t, part) => read.get(spendId(c, t)) ?? rowIn(c, t, part);
  const ledger = ledgerOf(batches);
  // The row of `holder` (holderOf's) over `span`, with what the ticket ran in the batches it was moved from, and
  // whether one of those is gone, with what it ran there before `end`.
  const rowOver = (key, holder, span, part, end, rowBy = rowIn) => {
    const { b, t } = holder;
    const { cloud: _session, ...localSpan } = span;
    const earlier = !t.moved_from ? [] : [...new Map(batches.filter((x) => x.state !== b.state).map((x) => [x.state, x])).values()]
      .filter((x) => logsOf(x.state, span).length)
      .map((x) => rowBy({ b: x, q: holder.q }, { ...localSpan, location: 'local' }, part));
    const lost = !!t.moved_from && !earlier.length && ms(t.moved_from.at) < end && !batches.some((x) => (x.archived ?? x.name ?? null) === (t.moved_from.batch ?? null));
    return { row: withEarlier(rowBy(holder, span, part), earlier), lost };
  };
  const rows = [];
  const gaps = [];
  const everyAdmission = [];
  const toFollow = [];
  const follow = (key, mine, merges, at, next) => {
    const until = Math.min(next ?? Infinity, at + FOLLOW_DAYS * DAY_MS);
    const holder = holderOf(mine, at, ledger.joinedAt);
    const { span, unsure } = spanOf(holder, { from: at, until, merged: until, last: next == null });
    const { row, lost } = rowOver(key, holder, span, `|admitted ${iso(at)}`, until, spendIn);
    const end = endOf(holder, merges, at, until, ledger.stateBy);
    const ran = new Set(row.run_costs.map((r) => r.session));
    const unread = recordsOf(holder.b.state).some((r) => r.ticket === key && ms(r.at) >= at && ms(r.at) < until && !ran.has(r.session));
    // A merged ticket with no run on record was worked where desk recorded nothing.
    const whole = row.cost_complete && !unsure && !lost && !unread && !(end === 'merged' && !ran.size);
    return { key, at: iso(at), end, repair: isBaseRedRepair(mine[0].t), cost: row.cost, cost_complete: whole };
  };
  let admissions = 0;
  for (const key of new Set([...copies.keys(), ...stages.keys()])) {
    const mine = copies.get(key) ?? [];
    const admitted = ordered(mine.flatMap((c) => admittedTimes(c.t, ledger.joinedAt)));
    if (mine.length && !isBaseRedRepair(mine[0].t)) everyAdmission.push(...admitted.filter(inWindow).map((at) => ({ key, at: iso(at) })));
    const { merges, undated } = mergesFor(key, mine, stages.get(key) ?? [], ledger, slug);
    if (!merges.length && mine.length && isBaseRedRepair(mine[0].t) && inWindow(ms(mine[0].t.added_at))) {
      const row = rowIn(mine[0], mine[0].t, '|unmerged');
      if (row.runs) rows.push({ ...row, merged_at: null });
    }
    admitted.forEach((at, i) => { if (at >= followedFrom(now) && at < now) toFollow.push([key, mine, merges, at, admitted[i + 1]]); });
    if (!merges.some((m) => inWindow(m.at))) continue;
    for (const pr of undated) gaps.push({ key, pr, merged_at: null, why: GAP.undated });
    const shipped = merges.map((m) => ({ ...m, admitted: admitted.findLast((a) => a <= m.at) ?? null }));
    let counted = false;
    shipped.forEach((m, i) => {
      if (!inWindow(m.at)) return;
      if (m.admitted == null) { gaps.push({ key, pr: m.pr, merged_at: iso(m.at), why: mine.length ? GAP.no_admission : GAP.no_ticket }); return; }
      const holder = holderOf(mine, m.admitted, ledger.joinedAt);
      const { t } = holder;
      const before = shipped[i - 1];
      const last = shipped[i + 1]?.admitted !== m.admitted;
      const from = before?.admitted === m.admitted ? before.at : m.admitted;
      // A ticket sent round again since is working towards another merge, so what it does now is not this one's.
      const again = holder.live && reworked(t);
      const until = last && !again ? admitted.find((a) => a > m.at) ?? null : m.at;
      const { span, unsure } = spanOf(holder, { from, until, merged: m.at, last });
      const { row, lost } = rowOver(key, holder, span, `|${m.pr ?? ''}`, m.at);
      // Its merge is made, whatever round the ticket is on now; the fix tries of a round no row holds are not known.
      rows.push({ ...row, ...(unsure || lost ? { cost_complete: false } : {}), pr: m.pr, admitted_at: iso(m.admitted), counted: { from: span.added_at, until: span.counted_until ?? null }, reworked: false, ...(holder.own ? {} : { fix_tries: null }) });
      if (!row.base_red_repair) counted = true;
    });
    if (counted) admissions += admitted.length;
  }
  gaps.sort((a, b) => (b.merged_at ?? '').localeCompare(a.merged_at ?? '') || a.key.localeCompare(b.key));
  // After every shipment's row is read, as most admissions' spend is one of those.
  const followed = toFollow.map((x) => follow(...x));
  return { rows, admissions, admitted: everyAdmission, followed, tickets: [...copies.keys()], gaps, errors };
}
