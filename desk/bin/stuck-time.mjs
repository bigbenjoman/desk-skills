// Time stuck by cause: each park, hold and stall a ticket sits in, as an interval with its cause, and the
// hours per cause per repo per ISO week (UTC, Monday to Monday). A pass hands stuckStep the causes it
// sees each ticket in (a parked ticket's park kind and failure class, or the person's step, a put-off
// question or an unpromoted blocker; a merge hold on a done ticket's PR; a spawn the pass held, for the
// tickets it kept waiting: usage, memory harm by signal, low memory, the lock, the test lock queue, a
// collision with a running ticket's files, a red base, a gate reviewer down) and the step diffs them
// against the batch's open intervals: a new cause opens one (from the park's `since`, else the pass's
// time), a cause gone closes it at the pass's time, and a ticket finished closes its own at its finish
// (a dropped one at its drop, closeTicket). Each opening and closing is one line of the repo's
// <state>/stuck-intervals.jsonl, appended (the latest line per interval wins, a cut line is skipped),
// and one `stuck` event in the ticket ledger where the ledger lever is on, written first:
//   { key, batch, created, cause, start, end (null while open), recorded }
// A batch's identity is <batch state>/stuck-batch.json, { name, created }, written by its first pass: the
// name its passes record intervals under (DESK_BATCH, null for the standing batch) and when that pass
// ran. An archive carries it with the batch's folder; a move retires the standing slot's, so the moved batch
// and the next standing batch each write their own. Every reader takes a batch's name and
// `created` from it alone (batchIdentity), falling back to the batch's listed name only where it is
// missing. A batch started later under a name an archived one had has a new folder, so it is another
// batch, which neither closes nor takes up the earlier one's intervals. Each pass also notes when
// it ran, per batch, in <state>/stuck-passes.json: a reader given the repo's live batches (liveOf) counts
// an interval still open in a batch that has gone (archived, discarded, or replaced by a later one of its
// name, so no pass will close it) as closed at that batch's last pass.
// A cause's tracking issue is set by hand, in <state>/stuck-links.json:
//   node stuck-time.mjs link <cause> <issue number | #N | URL>     node stuck-time.mjs unlink <cause>
//   node stuck-time.mjs                                            this week's and last week's lines
// DESK_STUCK_NOW (ISO) stands in for the clock those lines are read at.
import { unpromotedHolds } from './batch-state.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import {
  HUMAN_CAPABILITY,
  REVIEW_WAIT,
  causeOfStuck,
} from './park-cause.mjs';
import {
  keys,
  prClosed,
} from './queue-store.mjs';
import { reviewWaitOf } from './review-wait.mjs';
import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

const fileOf = (state) => join(state, 'stuck-intervals.jsonl');
const linksFile = (state) => join(state, 'stuck-links.json');
const passesFile = (state) => join(state, 'stuck-passes.json');
const batchFile = (batchState) => join(batchState, 'stuck-batch.json');
const HOUR_MS = 3600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const ms = (iso) => Date.parse(iso ?? '');
const pair = (key, cause) => `${key}\0${cause}`;
const ticketOf = (e) => `${e.batch ?? ''}\0${e.key}`;
// A batch as an interval and the passes record name it: its name and when it began.
const batchOf = (name, created) => `${name ?? ''}\0${created ?? ''}`;
const hours = (m) => Math.round((m / HOUR_MS) * 10) / 10;
// How many causes the line names.
const TOP = 3;

// A parked ticket's cause: its park kind (queue-states.mjs PARK_KINDS), and its failure class where set.
const parkCause = (kind, cls) => `park: ${kind ?? 'question'}${cls ? ` (${cls})` : ''}`;

// A park interval's cause as park-cause.mjs names it (`park_cause`) and the capability it lacked
// (`lacks`), where the park gives them, kept on its every line.
const parkWhy = (p) => ({ ...(p?.park_cause ? { park_cause: p.park_cause } : {}), ...(p?.lacks ? { lacks: p.lacks } : {}) });

// The causes a park's kind and class do not name: a done ticket whose open PR a merge hold keeps, a
// ticket waiting on the person's own step, a park whose question the person put off, and a hold
// behind a blocker merged only into a branch that is not yet on the default branch.
// And a review waiting on its repo's reviews subscription, at its limit or signed out (review-wait.mjs).
export const MERGE_HELD = 'merge-held', PERSON_WAIT = 'person-wait', PUT_OFF = 'put-off', UNPROMOTED = 'unpromoted', REVIEW_WAITS = 'review-waits';
// The causes a parked ticket's park stands under: its kind's and class's, or one of the five above.
const parkish = (cause) => String(cause).startsWith('park: ') || [MERGE_HELD, PERSON_WAIT, PUT_OFF, UNPROMOTED, REVIEW_WAITS].includes(cause);

// When queue ticket `t` finished, as an ISO time (`now` where it records none), or null while it has
// not: failed, or done with no PR of its own, or done on a PR that merged or closed unmerged. Its latest
// merge (`merge`) must be of its PR: merged_at keeps the first merge, so a ticket sent back for more
// work and done on a new PR has not finished until that one merges.
export function finishedAt(t, now) {
  if (t?.state === 'failed') return t.updated_at ?? now;
  if (t?.state !== 'done') return null;
  const pr = t.result?.pr;
  if (pr == null) return t.merged_at ?? t.updated_at ?? now;
  if (prClosed(t)) return t.updated_at ?? now;
  if (!t.merged_at || (t.merge?.pr != null && Number(t.merge.pr) !== Number(pr))) return null;
  return t.merge?.at ?? t.merged_at;
}

// Which of those queue ticket `t` waits under at `now`, null for none: `kind` is its park kind
// (batch-state.mjs parkKind), `putOff` whether the person put its question off (not-now.mjs), and
// `personHold` whether a blocker it is held behind is the person's own step. A merge hold on a done
// ticket's PR, open and unmerged, is the person's steps it merges after (merge_after), the batch's merge
// order (merge_order), or the merge driver's `merge hold:` note.
export function waitCause(t, { kind = null, putOff = false, personHold = false, now = new Date().toISOString() } = {}) {
  if (t?.state === 'parked') {
    if (kind === 'person-step' || personHold) return PERSON_WAIT;
    if (putOff) return PUT_OFF;
    if (reviewWaitOf(t.park)) return REVIEW_WAITS;
    return unpromotedHolds(t, ms(now)).length ? UNPROMOTED : null;
  }
  if (t?.state !== 'done' || t.result?.pr == null || finishedAt(t, now) != null) return null;
  return keys(t.merge_after).length || keys(t.merge_order).length || String(t.merge_blocked ?? '').startsWith('merge hold:') ? MERGE_HELD : null;
}

// The cause of the spawn hold a pass's metrics count (`why`: usage, memory or lock) or, with none of
// those, of the hold that kept every spawn (`held`, pass/eligibility.mjs's words); `harm` is the
// newest memory harm signal (TMPFS-HIGH, VMMEM-HIGH, …) where one holds. Null where nothing held.
export function spawnHoldCause({ why = null, held = null, harm = null } = {}) {
  if (why === 'usage') return 'usage';
  if (why === 'memory') return harm ? `memory harm: ${harm}` : 'memory: low available';
  if (why === 'lock') return 'lock';
  if (!held) return null;
  return /maintenance/.test(held) ? 'maintenance' : /^a timed spawn hold/.test(held) ? 'spawn hold' : /budget/.test(held) ? 'budget' : /health check/.test(held) ? 'health check' : 'config';
}

// The cause a usage spawn hold records for one held ticket: an escalation try waiting to start, a limit
// scoped to one model (a type other than the 5-hour or weekly window), pacing, else the login's own limit.
// `both` (new work on a Claude fallback, held there too) is kept for older ledger lines: nothing writes it now.
export const USAGE_CAUSES = Object.freeze({ login: 'usage: login', model: 'usage: model', pacing: 'usage: pacing', both: 'usage: both logins', escalation: 'usage: escalation' });
const WINDOW_TYPES = new Set(['five_hour', 'seven_day', 'unknown']);
export function usageHoldCause({ type = null, paced = false, escalation = false } = {}) {
  if (escalation) return USAGE_CAUSES.escalation;
  if (type && !WINDOW_TYPES.has(type)) return USAGE_CAUSES.model;
  return paced && !type ? USAGE_CAUSES.pacing : USAGE_CAUSES.login;
}

// Every interval recorded in repo state `state`, the latest line of each; none with no file, and null
// for a file that is there but cannot be read. A line that does not read is skipped.
function readAll(state) {
  let text = '';
  try { text = readFileSync(fileOf(state), 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? [] : null; }
  const byId = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e?.key && e.cause && Number.isFinite(ms(e.start))) byId.set(`${batchOf(e.batch, e.created)}\0${e.key}\0${e.cause}\0${e.start}`, e);
    } catch { /* skipped */ }
  }
  return [...byId.values()];
}
const readIntervals = (state) => readAll(state) ?? [];
const readJson = (file) => {
  try { const v = JSON.parse(readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
};

// The identity of the batch whose state folder is `batchState`, { name, created }, as its first pass
// wrote it; null where none is written.
export function batchIdentity(batchState) {
  const v = batchState ? readJson(batchFile(batchState)) : {};
  const ok = (v.name === null || (typeof v.name === 'string' && v.name)) && typeof v.created === 'string' && Number.isFinite(ms(v.created));
  return ok ? { name: v.name, created: v.created } : null;
}
// The repo's live batches as readers take them, from batch entries { name, state } (batches.mjs
// listBatches; an archived entry is left out): [{ name, created }], each from its identity, or its listed
// name and no `created` where it has none.
export const liveOf = (batches) => (batches ?? []).filter((b) => !b?.archived)
  .map((b) => batchIdentity(b.state) ?? { name: b.name ?? null, created: null });

// The intervals as a reader counts them: with `live` (liveOf), one still open in a batch not among them
// closes at that batch's last pass, or at its own record where none is noted. Null where the file
// cannot be read.
function counted(state, live) {
  const all = readAll(state);
  if (!all || !live) return all;
  const names = new Set(live.map((b) => batchOf(b.name, b.created)));
  const passes = readJson(passesFile(state));
  return all.map((e) => {
    if (e.end != null || names.has(batchOf(e.batch, e.created))) return e;
    const last = [e.recorded, passes[batchOf(e.batch, e.created)]].filter((x) => Number.isFinite(ms(x))).sort((a, b) => ms(a) - ms(b)).at(-1);
    return { ...e, end: last && ms(last) > ms(e.start) ? last : e.start };
  });
}

// Every interval of repo state `state` as a reader counts them (`live` as counted takes it), [] where the
// file cannot be read.
export const readCounted = (state, live = null) => counted(state, live) ?? [];

// One line appended; a line cut off mid-write before it stays a line of its own.
function record(state, entry) {
  const f = fileOf(state);
  mkdirSync(dirname(f), { recursive: true });
  let lead = '';
  try {
    const fd = openSync(f, 'r');
    try {
      const { size } = fstatSync(fd);
      const b = Buffer.alloc(1);
      if (size && readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 10) lead = '\n';
    } finally { closeSync(fd); }
  } catch { /* a new file */ }
  appendFileSync(f, `${lead}${JSON.stringify(entry)}\n`);
}

// Writes one opening or closing: its ledger event first, where `ledger` is set, then its line, each
// failure said in `lines`.
const writer = (state, ledger, lines) => (entry) => {
  const what = `${entry.key}'s ${entry.cause} interval`;
  if (ledger) {
    try { ledger(entry); } catch (e) { lines.push(`stuck time: ${what} could not be added to the ticket ledger (${String(e?.message ?? e).split('\n')[0]}); the next pass tries again`); return; }
  }
  try { record(state, entry); } catch (e) { lines.push(`stuck time: ${what} could not be recorded (${String(e?.message ?? e).split('\n')[0]})`); }
};

// The ticket ledger's `stuck` event for interval `e`, in ledger batch `batch`, under an id the interval fixes.
export const stuckEvent = (e, batch) => ({ id: `stuck:${e.key}:${e.cause}:${e.start}:${e.end == null ? 'open' : 'close'}`, type: 'stuck', batch, key: e.key,
  data: { cause: e.cause, start: e.start, end: e.end } });

// Closes ticket `key`'s open intervals in the batch whose state folder is `batchState` at `at`, never
// before one's start: a dropped ticket leaves the queue, so no pass names it again. `ledger` as
// stuckStep's. -> the lines saying what could not be written.
export function closeTicket(state, { batchState, key, at = new Date().toISOString(), ledger = null }) {
  const id = batchIdentity(batchState);
  if (!id) return [];
  const lines = [];
  const write = writer(state, ledger, lines);
  for (const e of readIntervals(state)) {
    if (e.end != null || e.key !== key || batchOf(e.batch, e.created) !== batchOf(id.name, id.created)) continue;
    write({ ...e, end: ms(at) < ms(e.start) ? e.start : at, recorded: at });
  }
  return lines;
}

// One pass's step for batch `batch` (null for the standing one), whose state folder is `batchState`
// (its first pass notes there when it began). `parked`: [{ key, kind, class, since, cause?, park_cause?,
// lacks? }] for each parked ticket, `cause` (waitCause) standing in for its kind and class where set, and
// `park_cause` and `lacks` (park-cause.mjs) kept on its interval; `waits`:
// [{ key, cause }] for each ticket a hold or stall kept waiting this pass; `finished`: [{ key, at }] for
// each ticket done or failed (finishedAt), whose open intervals close at `at` (held between their start
// and the pass) and which opens none (a dropped ticket's close at its drop, closeTicket). A park whose
// cause changes opens the new one at the pass. `ledger(entry)`, where the ledger lever is on, appends its event
// under an id fixed by the interval and throws on a failed write: the change is then not recorded, so
// the next pass makes it again. -> the pass's report lines (only what could not be written).
export function stuckStep(state, { batch = null, batchState = null, parked = [], waits = [], finished = [], ledger = null, now = new Date().toISOString() }) {
  let created = batchIdentity(batchState)?.created ?? null;
  if (batchState && !created) {
    try { writeJsonAtomic(batchFile(batchState), { name: batch, created: now }); created = now; } catch { /* written by the next pass */ }
  }
  const ended = new Map((finished ?? []).filter((f) => f?.key).map((f) => [f.key, f.at]));
  const open = readIntervals(state).filter((e) => e.end == null && batchOf(e.batch, e.created) === batchOf(batch, created));
  // A park whose cause changes while it stays parked (a question put off, a hold whose blocker turns out
  // unpromoted) opens its new cause at the pass: the old one already holds the time up to it.
  const parkOpen = new Map(open.filter((e) => parkish(e.cause)).map((e) => [e.key, e.cause]));
  const want = new Map();
  for (const p of parked) {
    if (!p?.key || ended.has(p.key)) continue;
    const cause = p.cause ?? parkCause(p.kind, p.class);
    const since = Number.isFinite(ms(p.since)) && ms(p.since) <= ms(now) && !(parkOpen.has(p.key) && parkOpen.get(p.key) !== cause) ? p.since : now;
    want.set(pair(p.key, cause), { key: p.key, cause, start: since, ...parkWhy(p) });
  }
  for (const w of waits) if (w?.key && w.cause && !ended.has(w.key) && !want.has(pair(w.key, w.cause))) want.set(pair(w.key, w.cause), { key: w.key, cause: w.cause, start: now });
  const endOf = (e) => {
    const at = ended.get(e.key);
    if (!Number.isFinite(ms(at)) || ms(at) >= ms(now)) return now;
    return ms(at) < ms(e.start) ? e.start : at;
  };
  const lines = [];
  const write = writer(state, ledger, lines);
  for (const e of open) {
    if (!want.has(pair(e.key, e.cause))) write({ key: e.key, batch, created, cause: e.cause, start: e.start, ...parkWhy(e), end: endOf(e), recorded: now });
  }
  const opened = new Map(open.map((e) => [pair(e.key, e.cause), e]));
  for (const [k, w] of want) {
    const e = opened.get(k);
    if (!e) { write({ ...w, batch, created, end: null, recorded: now }); continue; }
    // An interval opened before its park carried a cause (or whose lacks the worker named since) takes
    // them at its start: the same open interval again, so no ledger event (readAll keeps the last line).
    if (!(w.park_cause && w.park_cause !== e.park_cause) && !(w.lacks && w.lacks !== e.lacks)) continue;
    try { record(state, { ...e, batch, created, ...parkWhy(w), end: null, recorded: now }); } catch (err) { lines.push(`stuck time: ${e.key}'s ${e.cause} interval's park cause could not be recorded (${String(err?.message ?? err).split('\n')[0]})`); }
  }
  try { writeJsonAtomic(passesFile(state), { ...readJson(passesFile(state)), [batchOf(batch, created)]: now }); } catch { /* the next pass notes it */ }
  return lines;
}

// The length of the union of spans [[a, b]].
export function unionMs(spans) {
  let total = 0, end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

// Each ticket's hours stuck up to `now` (an interval still open runs to it, or to its gone batch's last
// pass, `live` as counted takes it), overlapping causes counted once: a function of (batch, created, key,
// from) giving the hours of that batch's ticket from `from` (ms; the ticket's admission, so a ticket
// admitted again does not carry its earlier stay's), 0 with none recorded; null where the file cannot be
// read. A batch with no `created` (no identity) takes every interval of its name. `to` (ms) ends the
// count there, and `counts(cause)`, where given, keeps only the intervals whose cause it accepts.
export function parkedHours(state, { now = Date.now(), live = null } = {}) {
  const all = counted(state, live);
  if (!all) return null;
  const spans = new Map();
  const add = (k, span) => spans.set(k, [...(spans.get(k) ?? []), span]);
  for (const e of all) {
    const a = ms(e.start), b = Math.min(e.end == null ? now : ms(e.end), now);
    if (!(b > a)) continue;
    add(ticketOf(e), [a, b, e.cause]);
    if (e.created) add(`${batchOf(e.batch, e.created)}\0${e.key}`, [a, b, e.cause]);
  }
  return (batch, created, key, from = -Infinity, { to = Infinity, counts = null } = {}) => {
    const s = (spans.get(created ? `${batchOf(batch, created)}\0${key}` : `${batch ?? ''}\0${key}`) ?? [])
      .filter(([, , cause]) => !counts || counts(cause))
      .map(([a, b]) => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a);
    return hours(unionMs(s));
  };
}

const readLinks = (state) => readJson(linksFile(state));

// The Monday 00:00 UTC that starts the ISO week holding `t`, and the week's name, 2026-W48. A copy of
// levers-audit.mjs weekStart: that module reaches this one through levers-view, so importing it would
// make a cycle.
const weekStart = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); };
const weekName = (start) => {
  const thu = new Date(start + 3 * 24 * HOUR_MS);
  const y = thu.getUTCFullYear();
  return `${y}-W${String(Math.floor((thu - Date.UTC(y, 0, 1)) / WEEK_MS) + 1).padStart(2, '0')}`;
};

// A deliberate hold (`park: hold` or `park: capacity`, with or without its class, a merge hold, a
// question put off) rather than a stall someone can act on.
export const isHold = (cause) => ['hold', 'capacity'].some((k) => cause === parkCause(k) || String(cause).startsWith(`${parkCause(k)} (`))
  || cause === MERGE_HELD || cause === PUT_OFF;

// Repo state `state`'s time stuck in the ISO week `weeksAgo` before the one holding `now`: each cause with
// its hours, tickets and tracking issue, most hours first, and the same split into the stalls and the
// deliberate holds (isHold), each group with its hours and tickets (a ticket's overlapping causes and
// batches counted once within a group); the hours are the two groups' summed, the tickets every one
// affected (`live` as counted takes it):
//   { week, from, to, hours, tickets, causes: [cause], groups: { stalled, held: { hours, tickets, causes: [cause] } } }
//   cause: { cause, hours, tickets, link: { ref, url } | null }
export function weekSummary(state, { now = Date.now(), weeksAgo = 0, live = null } = {}) {
  const from = weekStart(now) - weeksAgo * WEEK_MS, to = from + WEEK_MS, upto = Math.min(to, now);
  const links = readLinks(state);
  // A ticket counts once, by its key, whichever batches it sat stuck in (a move reopens its park in the
  // new batch from the park's since, over the time the old batch's interval already holds): its spans,
  // and each cause's, are joined before they are summed.
  const byCause = new Map(), spans = new Map(), bySide = { stalled: new Map(), held: new Map() };
  const add = (m, k, span) => m.set(k, [...(m.get(k) ?? []), span]);
  for (const e of counted(state, live) ?? []) {
    const a = Math.max(ms(e.start), from), b = Math.min(e.end == null ? now : ms(e.end), upto);
    if (!(b > a)) continue;
    if (!byCause.has(e.cause)) byCause.set(e.cause, new Map());
    add(byCause.get(e.cause), e.key, [a, b]);
    add(bySide[isHold(e.cause) ? 'held' : 'stalled'], e.key, [a, b]);
    add(spans, e.key, [a, b]);
  }
  const msOf = (m) => [...m.values()].reduce((n, s) => n + unionMs(s), 0);
  const causes = [...byCause].map(([cause, m]) => ({ cause, ms: msOf(m), tickets: m.size })).sort((x, y) => y.ms - x.ms)
    .map(({ cause, ms: m, tickets }) => ({ cause, hours: hours(m), tickets, link: links[cause] ?? null }));
  const group = (side) => ({ hours: hours(msOf(bySide[side])), tickets: bySide[side].size, causes: causes.filter((c) => isHold(c.cause) === (side === 'held')) });
  const groups = { stalled: group('stalled'), held: group('held') };
  return { week: weekName(from), from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    hours: Math.round((groups.stalled.hours + groups.held.hours) * 10) / 10, tickets: spans.size, causes, groups };
}

// A park interval's cause (park-cause.mjs PARK_CAUSES): the one it carries, else its stuck cause's; null
// for an interval that is not a park (a hold on a spawn, a stall, a merge hold on a done ticket).
function parkCauseOfInterval(e) {
  if (e.park_cause) return e.park_cause;
  if (e.cause === UNPROMOTED) return 'dependency wait';
  if (e.cause === PERSON_WAIT || e.cause === PUT_OFF) return 'other';
  if (e.cause === REVIEW_WAITS) return REVIEW_WAIT;
  return causeOfStuck(e.cause);
}

// The joined spans of [[a, b]], those that overlap or touch made one: a park whose stuck cause changed,
// or a park reopened in the batch it moved to, is still one park.
function joinSpans(spans) {
  const out = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (out.length && a <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], b);
    else out.push([a, b]);
  }
  return out;
}

// Repo state `state`'s parks in the `days` before `now`, by cause (park-cause.mjs): each cause with its
// parks (a ticket's park counted once however many intervals it spans) and the hours they sat in the
// window, most hours first, and the capabilities its human-capability parks lacked, each with its parks
// (`lacks` null for those that named none). `live` as counted takes it.
//   { days, from, to, parks, hours, causes: [{ cause, parks, hours }], lacks: [{ lacks, parks, hours }] }
export function parksByCause(state, { now = Date.now(), days = 7, live = null } = {}) {
  const from = now - days * 24 * HOUR_MS;
  const byCause = new Map(), byLacks = new Map();
  const add = (m, k, key, span) => {
    if (!m.has(k)) m.set(k, new Map());
    m.get(k).set(key, [...(m.get(k).get(key) ?? []), span]);
  };
  for (const e of counted(state, live) ?? []) {
    const cause = parkCauseOfInterval(e);
    if (!cause) continue;
    const a = Math.max(ms(e.start), from), b = Math.min(e.end == null ? now : ms(e.end), now);
    if (!(b > a)) continue;
    add(byCause, cause, e.key, [a, b]);
    if (cause === HUMAN_CAPABILITY) add(byLacks, e.lacks ?? null, e.key, [a, b]);
  }
  const sum = (m) => [...m.values()].reduce((n, s) => ({ parks: n.parks + joinSpans(s).length, ms: n.ms + unionMs(s) }), { parks: 0, ms: 0 });
  const rows = (m, field) => [...m].map(([k, keys]) => ({ [field]: k, ...sum(keys) })).sort((x, y) => y.ms - x.ms || y.parks - x.parks)
    .map(({ ms: m2, ...r }) => ({ ...r, hours: hours(m2) }));
  const causes = rows(byCause, 'cause');
  return { days, from: new Date(from).toISOString(), to: new Date(now).toISOString(),
    parks: causes.reduce((n, c) => n + c.parks, 0), hours: Math.round(causes.reduce((n, c) => n + c.hours, 0) * 10) / 10,
    causes, lacks: rows(byLacks, 'lacks') };
}

export const fmtHours = (h) => `${h < 10 ? h.toFixed(1) : Math.round(h)}h`;
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// A recorded cause in the words a person reading the line knows it by; any other is shown as recorded.
const CAUSE_NAMES = {
  'suite starts this pass': 'waiting for the test suite', 'test lock queue': 'queued for the test lock', collision: 'waiting on shared files',
  'base red': 'base branch red', 'gate reviewer down': 'outside reviewer down', usage: 'usage limit', lock: "waiting for the repo's shared-cap lock",
  'memory: low available': 'low memory', maintenance: 'maintenance window', 'spawn hold': 'timed spawn hold', budget: 'batch budget', 'health check': 'health check failing', config: 'a config row',
  [MERGE_HELD]: 'held for a merge', [PERSON_WAIT]: "waiting on a person's step", [PUT_OFF]: 'question put off', [UNPROMOTED]: 'blocker not yet on the default branch',
  [REVIEW_WAITS]: 'review waiting on its subscription',
  [USAGE_CAUSES.login]: 'login usage limit', [USAGE_CAUSES.model]: 'model usage limit', [USAGE_CAUSES.pacing]: 'usage pacing',
  [USAGE_CAUSES.both]: 'both logins past the switch share', [USAGE_CAUSES.escalation]: 'escalation waiting on usage',
};
export const causeName = (cause) => CAUSE_NAMES[cause]
  ?? String(cause).replace(/^memory harm: (.*)$/, 'memory harm ($1)').replace(/^park: ([^(]*?)( \((.*)\))?$/, (_, kind, __, cls) => `parked: ${kind}${cls ? `, ${cls}` : ''}`);

// The summary as one line, or null with no ticket stuck that week.
export function stuckLine(s) {
  if (!s?.tickets) return null;
  const top = s.causes.slice(0, TOP).map((c) => `${causeName(c.cause)} ${fmtHours(c.hours)} (${many(c.tickets, 'ticket')}${c.link ? `, ${c.link.ref}` : ''})`);
  return `time parked by cause, week ${s.week}: ${fmtHours(s.hours)} over ${many(s.tickets, 'ticket')}; top: ${top.join(' · ')}`;
}

// What `link` stores for an issue number, #N or URL; null for anything else.
function linkOf(target, ghRepo) {
  const n = /^#?(\d+)$/.exec(target ?? '');
  if (n) return { ref: `#${n[1]}`, url: ghRepo ? `https://github.com/${ghRepo}/issues/${n[1]}` : null };
  if (!/^https?:\/\/\S+$/.test(target ?? '')) return null;
  const i = /\/(?:issues|pull|browse)\/([A-Z][A-Z0-9]*-\d+|\d+)\b/.exec(target);
  return { ref: i ? (/^\d+$/.test(i[1]) ? `#${i[1]}` : i[1]) : target, url: target };
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
const USAGE = 'usage: stuck-time.mjs [link <cause> <issue number | #N | URL> | unlink <cause>]';
const usage = () => { console.error(USAGE); process.exit(2); };
// What each subcommand runs, given desk-env's exports, the repo's state directory and its arguments; ''
// with none named.
export const SUBCOMMANDS = {
  async ''(E, state) {
    const fixed = process.env.DESK_STUCK_NOW;
    const now = fixed ? Date.parse(fixed) : Date.now();
    if (!Number.isFinite(now)) { console.error(`stuck-time: DESK_STUCK_NOW "${fixed}" is not a date`); process.exit(2); }
    const { listBatches } = await import('./batches.mjs');
    let live = null;
    try { live = liveOf(listBatches(E.repoSlug())); } catch { /* every batch read as live */ }
    for (const weeksAgo of [0, 1]) {
      const s = weekSummary(state, { now, weeksAgo, live });
      console.log(stuckLine(s) ?? `time parked by cause, week ${s.week}: none recorded`);
    }
  },
  link(E, state, cause, target) {
    if (!cause || !target) usage();
    let gh = null;
    try { gh = E.ghRepo(); } catch { /* the issue number alone */ }
    const link = linkOf(target, gh);
    if (!link) { console.error(`stuck-time: "${target}" is not an issue number, #N or URL\n${USAGE}`); process.exit(2); }
    writeJsonAtomic(linksFile(state), { ...readLinks(state), [cause]: link });
    console.log(`stuck-time: ${cause} → ${link.ref}${link.url && link.url !== link.ref ? ` (${link.url})` : ''}`);
  },
  unlink(E, state, cause) {
    if (!cause) usage();
    const links = readLinks(state);
    if (!(cause in links)) { console.error(`stuck-time: no link for "${cause}"`); process.exit(1); }
    delete links[cause];
    writeJsonAtomic(linksFile(state), links);
    console.log(`stuck-time: ${cause} unlinked`);
  },
};
// Run once this module has loaded, not awaited at its top level: batches.mjs imports this module, so
// awaiting its import here would wait on this module's own loading.
async function main() {
  const [cmd = '', ...args] = process.argv.slice(2);
  try {
    const E = await import('./desk-env.mjs');
    if (!Object.hasOwn(SUBCOMMANDS, cmd)) usage();
    await SUBCOMMANDS[cmd](E, E.repoStateOf(E.stateDir()), ...args);
  } catch (e) {
    console.error(`stuck-time: ${e.message ?? e}`);
    process.exit(1);
  }
}
if (isMain()) main();
