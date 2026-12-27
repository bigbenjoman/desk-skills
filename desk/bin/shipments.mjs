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
import { readQueue, reworked } from './batch-state.mjs';
import { DAY_MS } from './day-keys.mjs';
import { cloudUsageMissing } from './levers-evaluate.mjs';
import { readStages } from './merge-stages.mjs';
import { spawnRecords, ticketRow, ticketSig } from './phase0-report.mjs';
import { admissionsOf, archivedOf, mergedPrs } from './queue-store.mjs';
import { read as readLedger } from './ticket-ledger.mjs';

// How far back a merge counts: as long as the levers' evidence is kept.
export const SHIPPED_DAYS = 180;
export const GAP = Object.freeze({
  undated: 'the queue kept its PR but no merge date',
  no_admission: 'no admission is recorded before it merged',
  no_ticket: 'no queue record of the ticket is left',
});

const ms = (at) => Date.parse(at ?? '');
const iso = (at) => new Date(at).toISOString();
const ordered = (xs) => [...new Set(xs)].sort((a, b) => a - b);

// A ticket moved without its PR joins the other queue at the time of the move (queue.mjs transfer), which is
// no admission: its earlier ones are in moved_from. How near the move's own time that joining is.
const MOVE_MS = 60_000;
function admittedTimes(t) {
  const before = (t.moved_from?.admitted ?? []).map(ms).filter(Number.isFinite);
  const joined = (at) => before.length > 0 && Math.abs(at - ms(t.moved_from.at)) < MOVE_MS;
  return ordered([...before, ...admissionsOf(t).map(ms).filter((at) => Number.isFinite(at) && !joined(at))]);
}

// The merges queue row `t` records as its own: { dated: [{ pr, at }], undated: [pr], closed: [pr] }, `pr` null
// where none is named. `merged_at` is its first merge, so the first PR it kept's, and `merge` its last. One
// done by another ticket's PR (done_by) has that PR's time as its merged_at, which is no merge of its own.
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
  return { dated, undated, closed: own && s.state === 'CLOSED' ? [Number(s.pr)] : [] };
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

// When the ticket ledger beside a repo's standing queue says each PR merged: a function (key, pr) -> ms or
// null. The ledger is long, so it is read at the first question, which only an undated PR asks.
function ledgerMerges(batches) {
  let at = null;
  return (key, pr) => {
    if (!at) {
      at = new Map();
      const standing = batches.find((b) => b.name == null);
      let events = [];
      try { if (standing) events = readLedger(dirname(standing.queue)).events; } catch { /* no ledger: the PR stays undated */ }
      for (const e of events) {
        const m = e.type === 'merged' ? { pr: e.data?.pr, at: e.at } : e.data?.fields?.merge;
        const k = `${e.key}\0${Number(m?.pr)}`;
        if (m?.pr != null && Number.isFinite(ms(m.at))) at.set(k, Math.min(ms(m.at), at.get(k) ?? Infinity));
      }
    }
    return at.get(`${key}\0${pr}`) ?? null;
  };
}

// One ticket's merges, a PR once at the earliest time any record gives it: { merges: [{ pr, at }] oldest
// first, undated: [pr] }. A merge that names no PR counts only where no record of the ticket names one.
function mergesFor(key, rows, lines, logged) {
  const found = rows.map((c) => mergesOf(c.t));
  const at = new Map();
  const note = (m) => at.set(m.pr, Math.min(m.at, at.get(m.pr) ?? Infinity));
  const dated = found.flatMap((f) => f.dated);
  dated.filter((m) => m.pr != null).forEach(note);
  for (const e of lines) if (!e.unmerged && !e.unread && Number.isFinite(ms(e.merged))) note({ pr: Number(e.pr), at: ms(e.merged) });
  if (!at.size) dated.forEach(note);
  // A PR read closed, or read on GitHub as never merged, was kept without having merged.
  const never = new Set([...found.flatMap((f) => f.closed), ...lines.filter((e) => e.unmerged).map((e) => Number(e.pr))]);
  const undated = [];
  for (const pr of new Set(found.flatMap((f) => f.undated))) {
    if (at.has(pr) || never.has(pr)) continue;
    const when = logged(key, pr);
    if (when == null) undated.push(pr); else note({ pr, at: when });
  }
  return { merges: [...at].map(([pr, x]) => ({ pr, at: x })).sort((a, b) => a.at - b.at), undated };
}

// The row that holds a shipment's work: one admitted at `admitted`, before one that only remembers that
// admission, whose own fix tries and cloud session are a later round's (`own` false).
function holderOf(rows, admitted) {
  const own = rows.find((c) => ms(c.t.added_at) === admitted || (c.t.moved_from?.admitted ?? []).some((x) => ms(x) === admitted));
  return own ? { ...own, own: true } : { ...rows.find((c) => admittedTimes(c.t).includes(admitted)), own: false };
}

// The queue entry one shipment's figures are read from: `t` over its own span alone, from its admission, or
// the ticket's merge before it, to the round after it. What another round recorded is taken off it.
function spanOf({ t, own }, { from, until, merged, last }) {
  const inSpan = (y) => { const at = ms(y.at); return !(at < from) && !(at >= (until ?? Infinity)); };
  const { cloud, ...rest } = t;
  return { ...rest, added_at: iso(from), merged_at: iso(merged), fix_tries: (t.fix_tries ?? []).filter(inSpan),
    ...(until == null ? {} : { counted_until: iso(until) }), ...(own && last ? (cloud ? { cloud } : {}) : { location: 'local' }) };
}

// Every shipment of repo `slug`'s `batches` in the SHIPPED_DAYS before `now`, as its per-ticket row
// (phase0-report.mjs ticketRow) with its `pr`. `admissions` is how often the tickets it holds were admitted, a
// red base's repair left out. Each row is kept in `memo` (log-fingerprints.mjs logMemo), so its worker logs
// are read again only once they change, except a cloud row whose usage is not collected yet: collection lands
// in the cloud state file, which the signature does not cover.
//   -> { rows, admissions, gaps: [{ key, pr, merged_at, why }] newest first, errors }
export function shippedRows(slug, batches, now, memo) {
  const since = now - SHIPPED_DAYS * DAY_MS;
  const { copies, stages, errors } = readBatches(batches);
  const records = new Map();
  const recordsOf = (state) => { if (!records.has(state)) records.set(state, spawnRecords(state)); return records.get(state); };
  const logged = ledgerMerges(batches);
  const rows = [];
  const gaps = [];
  let admissions = 0;
  for (const key of new Set([...copies.keys(), ...stages.keys()])) {
    const mine = copies.get(key) ?? [];
    const { merges, undated } = mergesFor(key, mine, stages.get(key) ?? [], logged);
    const inWindow = (m) => m.at >= since && m.at < now;
    if (!merges.some(inWindow)) continue;
    for (const pr of undated) gaps.push({ key, pr, merged_at: null, why: GAP.undated });
    const admitted = ordered(mine.flatMap((c) => admittedTimes(c.t)));
    const shipped = merges.map((m) => ({ ...m, admitted: admitted.findLast((a) => a <= m.at) ?? null }));
    let counted = false;
    shipped.forEach((m, i) => {
      if (!inWindow(m)) return;
      if (m.admitted == null) { gaps.push({ key, pr: m.pr, merged_at: iso(m.at), why: mine.length ? GAP.no_admission : GAP.no_ticket }); return; }
      const holder = holderOf(mine, m.admitted);
      const { b, q, t } = holder;
      const before = shipped[i - 1];
      const last = shipped[i + 1]?.admitted !== m.admitted;
      const from = before?.admitted === m.admitted ? before.at : m.admitted;
      // A ticket sent round again since is working towards another merge, so what it does now is not this one's.
      const again = holder.live && reworked(t);
      const until = last && !again ? admitted.find((a) => a > m.at) ?? null : m.at;
      const span = spanOf(holder, { from, until, merged: m.at, last });
      const id = `${slug}|${b.name ?? ''}|${key}|${m.pr ?? ''}`;
      const sig = ticketSig(b.state, span);
      let row = memo.get(id, sig);
      if (!row) {
        row = ticketRow({ q, state: b.state, slug, batch: b.name ?? null, t: span, records: recordsOf(b.state) });
        if (!cloudUsageMissing(row)) memo.put(id, sig, row);
      }
      // Its merge is made, whatever round the ticket is on now; the fix tries of a round no row holds are not known.
      rows.push({ ...row, pr: m.pr, admitted_at: iso(m.admitted), reworked: false, ...(holder.own ? {} : { fix_tries: null }) });
      if (!row.base_red_repair) counted = true;
    });
    if (counted) admissions += admitted.length;
  }
  gaps.sort((a, b) => (b.merged_at ?? '').localeCompare(a.merged_at ?? '') || a.key.localeCompare(b.key));
  return { rows, admissions, gaps, errors };
}
