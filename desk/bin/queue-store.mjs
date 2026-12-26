// A queue file's version number, its archive, and the merge of two writers' changes to it.
//
// Every write of a queue file goes through writeQueueFile, which numbers it one past the version it
// replaces. A file written before versions existed has none and reads as version 0.
//
// A done ticket whose PR has merged or closed, or whose work another's PR merged, moves to a sibling
// archive (queue.json beside queue.archive.json), under the queue lock, when a pass records its changes
// (queue-writer.mjs). A queue read still finds an archived ticket by key: attachArchive puts the archived tickets behind the
// live ones as their prototype, so `q.tickets[key]` and `key in q.tickets` find one, while
// Object.keys, Object.values, Object.entries and JSON.stringify see only the live tickets.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';
import { followOnPending, postMergeUnmade } from './harvest.mjs';
import { ledgerOn, recordOn, missedLine, recordWrite } from './queue-ledger.mjs';
import { parsedFile } from './parse-cache.mjs';
import { blockersOf, holdsLaid } from './queue-states.mjs';

export const versionOf = (q) => {
  const n = Number(q?.version);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

// Writes queue `q` to `file` as the version after the one it was read as. -> the version written.
// With the ledger lever on, each ticket's blockers are laid beside its held_by as the list `holds`
// (queue-states.mjs holdsLaid), and the write then appends to the ticket ledger what it changed from
// the file it replaced (queue-ledger.mjs recordWrite), naming `by` as the writer; `archived` holds the tickets
// the write moved to the archive. `onLedger(result)` hears the append's outcome; by default a missed
// append is printed to stderr. `record: false` is a writer that records its write itself (move-batch).
// In record mode (queue-ledger.mjs recordMode) the append comes first and the write records the log's
// seq as `ledger_seq`; a write refused (queue-ledger.mjs recordWrite) or an append that fails throws
// LedgerRefusal, and neither the log nor queue.json changes, so queue.json is never ahead of the log.
// A queue with no ledger_seq is stamped with the log's seq just before the first append it makes, so a
// crash between that append and the write still leaves queue.json behind the log, which a restore
// repairs (a failed append can leave the stamp, and nothing else). Any write outside record mode drops
// ledger_seq, so a queue last written while the log trailed it is never restored from the log.
export function writeQueueFile(file, q, { by, archived, record = true, onLedger = reportMissed(file) } = {}) {
  const on = record && ledgerOn();
  const strict = on && recordOn();
  const before = on ? readQueueAt(file) : null;
  if (on) holdsLaid(q);
  if (strict) {
    const stamp = before && !Number.isInteger(before.ledger_seq) ? (seq) => writeJsonAtomic(file, { ...before, ledger_seq: seq }) : undefined;
    const r = recordWrite(file, before, q, { by, archived, mode: 'record', stamp });
    if (r.refused) throw new LedgerRefusal(r.why);
    if (r.missed) throw new LedgerRefusal(`refused, queue.json not written: the ticket ledger could not be appended to (${r.why})`);
    q.ledger_seq = r.seq;
    onLedger(r);
  } else delete q.ledger_seq;
  q.version = versionOf(q) + 1;
  writeJsonAtomic(file, q);
  if (on && !strict) onLedger(recordWrite(file, before, q, { by, archived }));
  return q.version;
}

// A queue write record mode refused: its message names the ticket, its state and the event.
export class LedgerRefusal extends Error {}

export const reportMissed = (file) => (r) => { const l = missedLine(r, file); if (l) console.error(l); };

// Queue `file` as plain JSON, for the log to compare a write with: null when there is none or it does not read.
export function readQueueAt(file) {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; }
}

export const archivePath = (file) => join(dirname(file), `${basename(file).replace(/\.json$/, '')}.archive.json`);

// The archive of queue `file` as { tickets }, or { tickets: {} } when there is none. Throws when one
// exists and cannot be read, so a writer never replaces it with only what it adds.
export function readArchive(file) {
  const path = archivePath(file);
  if (!existsSync(path)) return { tickets: {} };
  const a = JSON.parse(readFileSync(path, 'utf8'));
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error(`${path} is not an archive`);
  a.tickets = a.tickets && typeof a.tickets === 'object' ? a.tickets : {};
  return a;
}

// readArchive's answer, parsed again only once the archive changes (parse-cache.mjs), for a caller that only
// reads it: a build asks for the same archive from several places, and it is the largest file it reads.
// Every caller shares the one object, so it must never be changed.
export const readArchiveSeen = (file) => parsedFile('archive', archivePath(file), () => readArchive(file));

const ARCHIVED = Symbol('archived');

// Queue `q`, read from `file`, with its archived tickets found by key behind its live ones. The archive
// is read on the first key the live tickets lack; an unreadable one finds nothing. `read` is
// readArchiveSeen for a queue its callers only read.
export function attachArchive(q, file, read = readArchive) {
  if (!q || typeof q.tickets !== 'object' || q.tickets === null || Array.isArray(q.tickets)) return q;
  let got = null;
  const archived = () => {
    if (got) return got;
    try { got = read(file).tickets; } catch { got = {}; }
    return got;
  };
  const own = (k) => typeof k === 'string' && Object.hasOwn(archived(), k);
  Object.setPrototypeOf(q.tickets, new Proxy(Object.prototype, {
    get: (target, k, recv) => (!(k in target) && own(k) ? archived()[k] : Reflect.get(target, k, recv)),
    has: (target, k) => k in target || own(k),
  }));
  Object.defineProperty(q, ARCHIVED, { value: archived });
  return q;
}

// The archived tickets behind queue `q`, by key ({} for a queue read without them).
export const archivedOf = (q) => (q?.[ARCHIVED] ? q[ARCHIVED]() : {});
// Every ticket of queue `q` by key, its archived ones included, for a reader that enumerates tickets
// (Object.values on q.tickets sees only the live ones). A ticket in both, after a crash between the
// archive's write and the queue's, is the live copy.
export const everyTicket = (q) => ({ ...archivedOf(q), ...(q?.tickets ?? {}) });
// When each admission ticket entry `t` records was made: its own, and those archiveDone kept from before it
// (an entry archived before it kept them all has only the first).
export const admissionsOf = (t) => [t?.added_at, t?.first_added_at, ...(t?.earlier_added_at ?? [])].filter(Boolean);
// Whether `key` is archived and not live in queue `q`.
export const isArchived = (q, key) => !!q?.tickets && !Object.hasOwn(q.tickets, key) && Object.hasOwn(archivedOf(q), key);

// Whether ticket `t`'s own PR (result.pr) was last read closed unmerged.
export const prClosed = (t) => t?.result?.pr != null && Number(t.pr_status?.pr) === Number(t.result.pr) && t.pr_status?.state === 'CLOSED';
// Ticket t owes its PR a reopen: the pass closed it to start its CI and has still to reopen it
// (`reopening` names the ticket's own PR; a marker naming an earlier PR owes nothing). A PR recorded
// merged (needs-you's done can record it before any pass reads it again) has nothing left to reopen,
// whatever `reopening` still says.
export const owesReopen = (t) => t?.reopening != null && t?.result?.pr != null && String(t.reopening) === String(t.result.pr)
  && !(String(t.pr_status?.pr) === String(t.result.pr) && t.pr_status?.state === 'MERGED');

// The PRs a ticket's spawns kept (merged_pr, pass.mjs keepMergedPr) as { pr, url }. A kept bare number was
// kept with no url, so no status named another repo's PR of it: it is this repo's (url null), never given
// the url of a PR status that may now name another repo's PR of its number.
export const mergedPrs = (t) => [].concat(t?.merged_pr ?? []).filter((x) => x != null)
  .map((x) => (typeof x === 'object' ? { pr: Number(x.pr), url: x.url ?? null } : { pr: Number(x), url: null }));

// A PR ticket t recorded, n, as { pr, url }: url is the one its PR status gave it, where the status names it,
// else null.
export const recordedPr = (t, n) => ({ pr: Number(n), url: t?.pr_status?.pr != null && Number(t.pr_status.pr) === Number(n) ? t.pr_status.url ?? null : null });

// The merged_pr a ticket keeps once its PR has merged (merged_at) and it goes round again: every PR it kept
// (mergedPrs) with its current one (result.pr, as recordedPr gives it) folded in, as { pr, url } where its
// PR status names that PR and as the bare number where nothing gave it a url. Two entries are one PR when
// keyOf gives them one key: by default the same number and url; pass.mjs keepMergedPr passes its repo-aware
// key. null where there is no merge or no PR to keep. Both a spawn (pass.mjs keepMergedPr) and a requeue
// (queue.mjs) keep it this way.
export function keepPrs(t, keyOf = (x) => `${x.url ?? ''}#${x.pr}`) {
  if (!t?.merged_at || t.result?.pr == null) return null;
  const kept = new Map([...mergedPrs(t), recordedPr(t, t.result.pr)].map((x) => [keyOf(x), x]));
  return [...kept.values()].map((x) => (x.url ? x : x.pr));
}

const HOLD_FIELDS = ['held_outside', 'merge_after', 'merge_order'];
export const keys = (v) => String(v ?? '').split('|').filter(Boolean);

// Whether ticket t's PR #n, merged as status st has it, is a later merge not yet recorded: a reworked ticket
// keeps its first merged_at, so a later PR of its own merged is recorded too where its merge names another
// PR and #n merged after that merge (an older PR never replaces a later merge's record). That record is
// the one that owes the ticket its tracker Done step, so a write of it that failed is tried again
// (pass/pr-status.mjs), and the ticket is kept until it is (archivable).
export const laterMerge = (t, n, st) => st?.state === 'MERGED' && !!t.merged_at && t.merge?.pr != null && Number(t.merge.pr) !== Number(n)
  && Date.parse(st.merged_at ?? '') > Date.parse(t.merge.at ?? t.merged_at);

// Whether another ticket's merged PR finished ticket t, which records no PR of its own: that PR is its
// done_by, and that merge its merged_at (pass/parks.mjs doneByFields).
export const doneByOther = (t) => t?.result?.pr == null && t?.done_by?.pr != null && !!t.merged_at;
// The number of that PR where ticket t is done by it, or null: an admit takes such a ticket again
// (intake.mjs byHand, queue.mjs admit), as no work of its own was ever done.
export const closedByOther = (t) => (t?.state === 'done' && doneByOther(t) ? Number(t.done_by.pr) : null);

// Whether ticket `key` of queue `q` moves to the archive: done, with its PR merged (recorded by
// `queue.mjs merged`) or closed, or done by another's PR (doneByOther), with no follow-on steps waiting on
// the person or owed by the pass, and nothing live still pointing at it (another ticket's hold or merge
// gate, or the batch's own key, spine or epic). A batch with a base, an epic or feature mode counts its finished children, so it archives nothing.
export function archivable(q, key) {
  if (q.base || q.epic || q.feature === true) return false;
  const t = q.tickets[key];
  const byOther = doneByOther(t);
  if (t?.state !== 'done' || (t.result?.pr == null && !byOther) || followOnPending(t)) return false;
  const own = !byOther && Number(t.pr_status?.pr) === Number(t.result.pr) ? t.pr_status : null;
  const closed = prClosed(t);
  // merged_at stays from an earlier PR once a ticket is requeued (batch-state.mjs ownPr), so it archives
  // the ticket only while its current PR is read and not open, or, with no PR status read at all, while no
  // spawn kept an earlier PR the current one is not among. A status naming another PR leaves the current
  // one unread: the ticket stays live until a pass reads it.
  const kept = mergedPrs(t).map((x) => x.pr);
  const merged = byOther || (!!t.merged_at && (own ? own.state !== 'OPEN'
    : t.pr_status?.pr == null && (!kept.length || kept.includes(Number(t.result.pr)))));
  if (!merged && !closed) return false;
  // A PR the pass still owes a reopen (its retry was refused) is kept whatever its stored state, which a
  // failed reopen leaves as last read (OPEN): the next pass retries it.
  if (owesReopen(t)) return false;
  // A tracker Done step the pass still owes (pass/tracker-done.mjs: a read that failed, or another PR on
  // the key still open) keeps it, so the next pass makes it.
  if (t.tracker_done === 'due') return false;
  // A later PR of its own read merged whose merge is not recorded yet (its write failed): kept, so the next
  // pass records it, and that record owes the Done step.
  if (own && laterMerge(t, t.result.pr, own)) return false;
  // A merged PR's criteria its review left for after the merge that the pass has not made follow-on
  // steps yet: an append it skipped is owed to the next pass, so the ticket stays.
  if (!closed && postMergeUnmade(t)) return false;
  // A Done move the merge driver held is the pass's to make (pass/done-when.mjs), on a live ticket.
  if (!closed && t.done_when === 'due') return false;
  if ([q.batch, q.spine, q.epic].includes(key)) return false;
  return !Object.values(q.tickets).some((o) => o?.key !== key && (blockersOf(o).includes(key) || HOLD_FIELDS.some((f) => keys(o?.[f]).includes(key))));
}

// Moves every archivable ticket of `q` (read from `file`, its lock held) into the archive, which is
// written first, so a crash between the two writes leaves a ticket in both, never in neither. One
// `keep(t, key)` holds for stays live.
// -> the keys moved. Throws, moving nothing, when the archive cannot be read or written.
export function archiveDone(file, q, { keep = () => false, now = new Date().toISOString() } = {}) {
  const moving = Object.keys(q.tickets ?? {}).filter((k) => archivable(q, k) && !keep(q.tickets[k], k));
  if (!moving.length) return [];
  const a = readArchive(file);
  // A ticket archived before, admitted again and finished, keeps when it was first admitted
  // (first_added_at), so the batch's worker cost still counts that first admission's rounds, and when
  // each admission before its last was made (admissionsOf).
  for (const k of moving) {
    const t = q.tickets[k];
    const before = [...new Set([...admissionsOf(a.tickets[k]), ...admissionsOf(t)])].filter((at) => at !== t.added_at).sort();
    a.tickets[k] = { ...t, ...(before.length ? { first_added_at: before[0], earlier_added_at: before } : {}), archived_at: now };
  }
  writeJsonAtomic(archivePath(file), a);
  for (const k of moving) delete q.tickets[k];
  return moving;
}

// JSON with object keys sorted, so two reads of one value compare equal whatever order they were written in.
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
export const same = (a, b) => canon(a) === canon(b);

// Every writer stamps a ticket's updated_at, so two writers both changing it is no conflict: the later wins.
const LATEST = ['updated_at'];

// A batch field's sub-field one writer rewrites from the rest each loop: the merge driver's
// promotion.owner (promotion-owner.mjs). A write that changed only it never outweighs another writer's
// change to the rest of the field, such as the pass's next promotion record, which is buffered until
// its flush: the rest lands, keeping the owner write only where the other writer left the owner alone.
// A field absent or null at base reads as empty, since an owner write there creates `{ owner }` alone.
const DERIVED = { promotion: 'owner' };
const objectLike = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const onlySub = (b, x, sub) => (b == null || objectLike(b)) && objectLike(x) && same({ ...b, [sub]: undefined }, { ...x, [sub]: undefined });

// Lays the fields `mine` changed from `base` onto `out` (a copy of `theirs`), one field at a time. A
// field `theirs` also changed, to another value, keeps theirs and is listed in `conflicts`, but for a
// DERIVED sub-field change alone on one side, which yields to the other side's change.
function mergeFields(base, mine, theirs, out, ticket, conflicts) {
  for (const f of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (same(base[f], mine[f])) continue;
    if (!same(base[f], theirs[f]) && !same(mine[f], theirs[f])) {
      if (LATEST.includes(f)) { if (String(mine[f] ?? '') > String(theirs[f] ?? '')) out[f] = mine[f]; continue; }
      const sub = ticket === null ? DERIVED[f] : undefined;
      if (sub && onlySub(base[f], theirs[f], sub) && !onlySub(base[f], mine[f], sub)) {
        if (!objectLike(mine[f]) || !same(base[f]?.[sub], mine[f][sub])) { if (mine[f] === undefined) delete out[f]; else out[f] = mine[f]; continue; }
        out[f] = { ...mine[f], [sub]: theirs[f][sub] };
        if (out[f][sub] === undefined) delete out[f][sub];
        continue;
      }
      if (sub && onlySub(base[f], mine[f], sub) && !onlySub(base[f], theirs[f], sub)) continue;
      conflicts.push({ ticket, field: f });
      continue;
    }
    if (mine[f] === undefined) delete out[f]; else out[f] = mine[f];
  }
}

export const batchFields = (q) => Object.fromEntries(Object.entries(q ?? {}).filter(([k]) => k !== 'tickets' && k !== 'version'));

// The queue that holds both writers' changes: `theirs` (the file as another writer left it) with what
// `mine` changed since `base` (the file as this writer read it) laid on top, field by field. Where both
// changed one field of a ticket, or of the batch, theirs stays: { ticket (null for the batch), field }
// in `conflicts`. A ticket another writer removed takes none of mine's changes, each listed. The spawn
// order mine set is kept unless theirs reordered too. -> { result, conflicts }. Plain objects only.
export function mergeQueue(base, mine, theirs) {
  const result = structuredClone(theirs);
  result.tickets ??= {};
  const conflicts = [];
  mergeFields(batchFields(base), batchFields(mine), batchFields(theirs), result, null, conflicts);
  const bt = base.tickets ?? {}; const mt = mine.tickets ?? {}; const tt = theirs.tickets ?? {};
  for (const key of new Set([...Object.keys(bt), ...Object.keys(mt)])) {
    const b = bt[key]; const m = mt[key]; const t = tt[key];
    if (same(b, m)) continue;
    if (m === undefined) {
      if (t !== undefined && same(t, b)) delete result.tickets[key];
      else if (t !== undefined) conflicts.push({ ticket: key, field: '*' });
      continue;
    }
    if (b === undefined) {
      if (t === undefined || same(t, m)) result.tickets[key] = m;
      else conflicts.push({ ticket: key, field: '*' });
      continue;
    }
    if (t === undefined) {
      for (const f of new Set([...Object.keys(b), ...Object.keys(m)])) if (!same(b[f], m[f]) && !LATEST.includes(f)) conflicts.push({ ticket: key, field: f, gone: true });
      continue;
    }
    mergeFields(b, m, t, result.tickets[key], key, conflicts);
  }
  const among = (o, set) => Object.keys(o).filter((k) => set.has(k)).join('\n');
  const kept = new Set(Object.keys(bt).filter((k) => k in mt));
  if (among(bt, kept) !== among(mt, kept)) {
    const there = new Set([...kept].filter((k) => k in tt));
    if (among(bt, there) === among(tt, there)) {
      const order = Object.keys(mt).filter((k) => k in result.tickets);
      const rest = Object.keys(result.tickets).filter((k) => !order.includes(k));
      result.tickets = Object.fromEntries([...order, ...rest].map((k) => [k, result.tickets[k]]));
    } else if (among(mt, there) !== among(tt, there)) conflicts.push({ ticket: null, field: 'order' });
  }
  return { result, conflicts };
}
