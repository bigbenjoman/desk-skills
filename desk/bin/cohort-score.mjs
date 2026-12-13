#!/usr/bin/env node
// The weekly cohort score: what the tickets admitted in one week cost within 14 days of admission, over
// the unique merges to main they produced in that time, per repo. Its report goes to the terminal only.
//
//   cohort-score.mjs [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>]
//       each cohort week from the one holding --from to the one holding --to; without them, this week and
//       the four before it
//
// A cohort is a UTC week, Sunday to Saturday. Its tickets are those the repo's ticket ledger shows admitted
// in it (`admitted` events; a ticket it first saw as a seed, at the time it joined the queue). Each admission
// opens a horizon of HORIZON_DAYS from its own time, and a ticket admitted twice has both, so what falls in
// either counts once:
//   spend    the usage ledger's dollars on every line naming the ticket, whatever its caller, each run at the
//            time it ended, as the weekly reconcile counts it. Parked and failed tickets count.
//   merges   PRs merged to the repo's default branch. A child merged into its batch's base counts as the
//            promotion PR that took it to the default branch, once for all its children.
// A red base's repair is a ticket here like any other, though no guardrail rate counts it.
//
// A week gets no figure until its last horizon has passed (not mature), nor when anything it needs was not
// recorded (incomplete): a day of a ticket's horizon that failed the weekly reconcile's coverage check
// (usage-week.mjs), or a ticket ledger that starts after the week does, lost a record since it began, lacks
// an admission or a merge of the week's that the repo's queues hold, or holds a merge with no PR that may be the
// week's and that GitHub does not settle (settleUnnamed, unnamedMerges).
// Coverage is read afresh from the transcripts, which each login keeps for a limited time, so a week is
// scored soon after it matures.
//
// Beside each score, `unknown` where nothing was recorded: the repo's spend in the cohort's week that no
// ticket's ledger line covers, the share of tickets merged, the size mix, the repo's merges to main that
// week, the levers' guardrail rates over the cohort's tickets to date, and, for the computer, that week's
// quota and its months' cash (quota-snapshot.mjs).
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promotionPr, readQueue, recordedPrs, shippedElsewhereOf } from './batch-state.mjs';
import { allBatches, recordedPromotion } from './batches.mjs';
import { usd } from './cache-report.mjs';
import { DAY_MS, addDays, keyMs, monthOf } from './day-keys.mjs';
import * as E from './desk-env.mjs';
import { SIZES } from './desk-q-eta.mjs';
import { utcDay } from './desk-spend.mjs';
import { GUARDRAILS } from './lever-registry.mjs';
import { GUARDS, withOutcomes } from './levers-evaluate.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import { FAILED_RUNS_MAX, failedRuns, ticketRows } from './phase0-report.mjs';
import { ghPr } from './phase2-metrics.mjs';
import { STANDING } from './queue-ledger.mjs';
import { admissionsOf as rowAdmissions, archivedOf, everyTicket, mergedPrs, recordedPr } from './queue-store.mjs';
import { keyOf, quotaSubscriptions, readBilling, readSnapshots, readingsOf } from './quota-snapshot.mjs';
import { DATED_EARLIER, read as readLedger } from './ticket-ledger.mjs';
import { readLines, readUsageLog } from './usage-ledger.mjs';
import { readSpend, readWindow, runOf, weekReport, weekTo } from './usage-week.mjs';

export const HORIZON_DAYS = 14;
const WEEKS_SHOWN = 5;
const UNKNOWN = 'unknown';
const ms = (at) => Date.parse(at ?? '');
const inside = (spans, at) => spans.some((s) => at >= s.from && at < s.to);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// ---- weeks ---------------------------------------------------------------------------------------------
const weekOf = (day) => weekTo(addDays(day, 6 - new Date(keyMs(day)).getUTCDay()));
// The cohort weeks from the one holding day `from` to the one holding day `to`, each usage-week.mjs weekTo's.
export function cohortWeeks(from, to) {
  const out = [];
  for (let w = weekOf(from); w.from <= keyMs(to); w = weekOf(addDays(w.days[0], 7))) out.push(w);
  return out;
}
export const maturesAt = (week) => week.to + HORIZON_DAYS * DAY_MS;
// The weeks whose coverage a cohort week needs: its own and each its horizon reaches.
const weeksNeeded = (week) => cohortWeeks(week.days[0], utcDay(maturesAt(week) - 1));

// ---- the ticket ledger -----------------------------------------------------------------------------------
// Each admission in ledger `events`: [{ key, at (ms) }].
export function admissionsOf(events) {
  const seen = new Set();
  const out = [];
  for (const e of events) {
    const at = e.type === 'admitted' ? ms(e.at) : e.type === 'seeded' && !seen.has(e.key) ? ms(e.data.fields.added_at) : NaN;
    if (Number.isFinite(at)) out.push({ key: e.key, at });
    if (e.key) seen.add(e.key);
  }
  return out;
}

// The time (ms) by which ticket ledger `log` (ticket-ledger.mjs read) had lost the last record it lost, -Infinity
// with none: that of the next event dated as it was written (ticket-ledger.mjs DATED_EARLIER are not), with
// WRITE_LAG_MS for its wait on the ledger lock, and never before an event written ahead of the loss. An append
// noted as failed is dated by its note. The lost one can be a merge, dated when it merged, so it may belong to any
// week that began before then.
export const WRITE_LAG_MS = 60_000;
export const lostBy = ({ events, torn, gaps, missed }) => [...gaps, ...torn].reduce((lost, { after }) => {
  const next = events.find((e) => e.seq > after && !DATED_EARLIER.includes(e.type));
  if (!next) return Infinity;
  return events.reduce((at, e) => (e.seq <= after ? Math.max(at, ms(e.at)) : at), Math.max(lost, ms(next.at) + WRITE_LAG_MS));
}, Math.max(-Infinity, ...missed.map((m) => (Number.isFinite(ms(m.at)) ? ms(m.at) : Infinity))));

// The merge ledger event `e` records, if any. One recorded with no base or no head is a field of the ticket's, not
// an event of its own.
const mergeOf = (e) => (e.type === 'merged' ? { ...e.data, at: e.at } : e.data?.fields?.merge);

// Each merge `events` record: [{ key, batch, m, since }], `since` (ms) when the ledger first names its ticket. A
// ticket's records of one PR are one merge, each given the earliest of their times. One with no PR is left with its
// `pr` null, never matched to a record by guess, for none says which PR's merge it is (settleUnnamed).
function mergesIn(events) {
  const recs = [], since = new Map(), first = new Map();
  for (const e of events) {
    if (!e.key) continue;
    if (!since.has(e.key)) since.set(e.key, ms(e.at));
    const m = mergeOf(e);
    if (!m) continue;
    recs.push({ key: e.key, batch: e.batch, m, since: since.get(e.key) });
    if (m.pr == null) continue;
    const was = first.get(`${e.key}\0${m.pr}`);
    if (!(ms(was) <= ms(m.at))) first.set(`${e.key}\0${m.pr}`, m.at);
  }
  return recs.map((r) => (r.m.pr == null ? r : { ...r, m: { ...r.m, at: first.get(`${r.key}\0${r.m.pr}`) } }));
}

// The merges `events` record with no PR, one a ticket and time: [{ key, since, at (ms) }]. Each may be one that is
// counted already, or one that is not, made at any time from `since` to `at`, when it was typed. A later PR's merge
// can go unrecorded behind it too (queue-store.mjs laterMerge). Read after settleUnnamed, these are the ones GitHub
// did not settle.
export const unnamedMerges = (events) => [...new Map(mergesIn(events).filter((r) => r.m.pr == null)
  .map(({ key, since, m }) => [`${key}\0${m.at}`, { key, since, at: ms(m.at) }])).values()];

// `queue.mjs merged` takes a merge with no PR, timed when it was typed unless a time is given. No record says which
// PR's merge that was or when it was made, and what a later write records cannot settle it: a time typed with a PR
// can be late, `merge` keeps one record a ticket and pr_status one PR, and a later merge goes unrecorded behind it
// (queue-store.mjs laterMerge). So a ticket with any such merge has its merges read from GitHub instead: every PR of
// this repo that the ledger's events or any of the ticket's queue rows, live or archived, name, as `view(pr)` (ghPr)
// has it, each merged one counted at GitHub's merge time onto GitHub's base. That stands only where every PR was
// read and each merge with no PR is matched, one each, to a PR GitHub shows merged by the time it was recorded.
// Otherwise the ticket's records stand, with each merge GitHub did show of a PR they name nowhere added, and
// unnamedMerges names them. A PR nothing of the ticket's names is not found.
//   -> { events: `events` with each settled ticket's merges replaced by GitHub's, appended as `merged` events,
//        settled: the keys of those tickets, unsettled: Map key -> { why, open }, `open` where a PR could not be
//        read or may be another repo's, so a merge of the ticket's may be missing from any time on }
export function settleUnnamed(events, { batches, ghRepo, view }) {
  const here = repoOfPr(`https://github.com/${ghRepo}/pull/`);
  const keys = new Set(events.filter((e) => e.key && mergeOf(e) && mergeOf(e).pr == null).map((e) => e.key));
  const read = new Map(), added = [], unsettled = new Map();
  for (const key of keys) {
    const recs = events.filter((e) => e.key === key && mergeOf(e));
    // This repo's PRs, by number. A number named with no url is this repo's, as the queue reads one, unless the
    // ticket also names another repo's PR of that number and nothing names this repo's: then it may be either.
    const local = new Set(), foreign = new Set(), bare = new Set();
    const note = (pr, url = null) => {
      if (pr == null || !Number.isInteger(Number(pr))) return;
      (url ? (repoOfPr(url) === here ? local : foreign) : bare).add(Number(pr));
    };
    const rowPrs = (t) => {
      // Another repo's PR its done record names in its summary, which the ledger keeps where it never keeps the
      // status's url.
      const said = shippedElsewhereOf(t.result?.summary);
      for (const x of [...mergedPrs(t), ...(said ? [said] : [])]) note(x.pr, x.url);
      // Its result's, a cloud session's and a draft's (recordedPrs), one shipped outside its worker, its merge's
      // and its status's.
      for (const pr of [...recordedPrs(t), t.shipped_pr, t.merge?.pr, t.pr_status?.pr]) if (pr != null) note(pr, recordedPr(t, pr).url);
    };
    for (const e of events) {
      if (e.key !== key) continue;
      if (e.type === 'finished') note(e.data?.pr);
      if (e.type === 'merged') note(e.data?.pr);
      if (e.data?.fields && typeof e.data.fields === 'object') rowPrs(e.data.fields);
    }
    for (const t of batches.flatMap((b) => [archivedOf(b.q)[key], b.q.tickets?.[key]]).filter(Boolean)) rowPrs(t);
    const either = [...bare].filter((pr) => foreign.has(pr) && !local.has(pr));
    const prs = new Set([...local, ...[...bare].filter((pr) => !either.includes(pr))]);
    const got = [...prs].sort((a, b) => a - b).map((pr) => [pr, view(pr)]);
    const merged = got.filter(([, v]) => ms(v?.mergedAt) > 0).map(([pr, v]) => ({ pr, base: v.baseRefName || null, at: new Date(ms(v.mergedAt)).toISOString() }))
      .sort((a, b) => ms(a.at) - ms(b.at));
    const batchOf = (pr) => (recs.find((e) => Number(mergeOf(e).pr) === pr) ?? recs.at(-1)).batch;
    const asEvent = (m) => ({ type: 'merged', key, batch: batchOf(m.pr), at: m.at, data: { by: 'github', pr: m.pr, head_sha: null, base: m.base } });
    const unread = got.find(([, v]) => !v)?.[0];
    // Each is matched to the first unmatched merged by then: a later record can take any an earlier one can.
    const pool = [...merged];
    const unmatched = [...new Set(recs.map(mergeOf).filter((m) => m.pr == null).map((m) => ms(m.at)))].sort((a, b) => a - b)
      .filter((at) => { const i = pool.findIndex((m) => ms(m.at) <= at); if (i >= 0) pool.splice(i, 1); return i < 0; });
    if (unread == null && !either.length && !unmatched.length) { read.set(key, merged.map(asEvent)); continue; }
    unsettled.set(key, unread != null ? { why: `PR #${unread} could not be read from GitHub`, open: true }
      : either.length ? { why: `PR #${either[0]} may be another repo's`, open: true }
        : { why: 'GitHub shows no PR of the ticket\'s merged by then to match it', open: false });
    const named = new Set(recs.map((e) => mergeOf(e).pr).filter((pr) => pr != null).map(Number));
    added.push(...merged.filter((m) => !named.has(m.pr)).map(asEvent));
  }
  const kept = events.flatMap((e) => {
    if (!read.has(e.key) || !mergeOf(e)) return [e];
    if (e.type === 'merged') return [];
    const { merge, ...fields } = e.data.fields;
    return [{ ...e, data: { ...e.data, fields } }];
  });
  return { events: [...kept, ...[...read.values()].flat(), ...added], settled: new Set(read.keys()), unsettled };
}

// What the moves `events` record say of their tickets' admissions: { joined, unadmitted }. A ticket moved to another
// batch without its PR joins that queue at the time of the move (queue.mjs transfer), which is no admission:
// `joined` holds each such time, as joinedAs names it. One moved with its PR keeps the time it had. A ticket moved
// so from a batch the ledger already held, with no admission logged since it last left a queue, had its admission
// lost: `unadmitted`, [{ key, from, at }], made between those times (ms), for its new row no longer says when.
const joinedAs = (key, at) => `${key}\0${at}`;
function movesIn(events) {
  const joined = new Set(), unadmitted = [], batches = new Set(), held = new Set(), moving = new Map(), left = new Map();
  for (const e of events) {
    const { key, type } = e;
    if (['admitted', 'seeded'].includes(type)) { held.add(key); moving.delete(key); }
    else if (type === 'archived' || (type === 'moved' && e.data.to == null)) { held.delete(key); left.set(key, ms(e.at)); }
    else if (type === 'moved') {
      moving.set(key, !held.has(key) && batches.has(e.data.from));
      held.add(key);
    } else if (type === 'legacy_set' && moving.has(key) && e.data.fields.added_at) {
      // The row as the move wrote it, which names a PR only where the PR went too.
      if (e.data.fields.result?.pr == null) {
        joined.add(joinedAs(key, ms(e.data.fields.added_at)));
        if (moving.get(key)) unadmitted.push({ key, from: left.get(key) ?? ms(events[0].at), at: ms(e.at) });
      }
      moving.delete(key);
    }
    batches.add(e.batch);
  }
  return { joined, unadmitted };
}

// What the queues of `batches` (mainMerges') hold that ledger `events` do not, since the ledger began: a queue is
// written before its events are appended, so a crash in between, or a spell with the ledger lever off, leaves the
// ledger whole and without them. { admissions: [{ key, from, at }], each made between those times (ms), merges:
// [a ledger event for each, as mainMerges takes them] }. A ticket's archived row is read beside its live one, which
// a later admission made.
export function unlogged(events, batches) {
  const start = ms(events[0]?.at);
  const rows = batches.flatMap((b) => [...Object.entries(archivedOf(b.q)), ...Object.entries(b.q.tickets ?? {})]
    .map(([key, t]) => ({ key, t, batch: b.archived ?? b.name ?? STANDING })));
  // Each time a row says its ticket joined a queue, but by a move, has an admission from then on, before the next
  // such time.
  const moves = movesIn(events);
  const joined = new Map();
  for (const { key, t } of rows) for (const at of rowAdmissions(t).map(ms)) if (at >= start && !moves.joined.has(joinedAs(key, at))) joined.set(key, (joined.get(key) ?? new Set()).add(at));
  const logged = new Map();
  for (const a of admissionsOf(events)) logged.set(a.key, [...(logged.get(a.key) ?? []), a.at]);
  const admissions = [...moves.unadmitted, ...[...joined].flatMap(([key, set]) => {
    const times = [...set].sort((a, b) => a - b);
    return times.filter((at, i) => !(logged.get(key) ?? []).some((x) => x >= at && !(x >= times[i + 1]))).map((at) => ({ key, from: at, at }));
  })];
  const named = new Set(), dated = new Set(), numbered = new Set();
  const dateOf = (key, at) => `${key}\0${ms(at)}`;
  const nameOf = (key, m) => `${dateOf(key, m.at)}\0${m.pr ?? ''}`;
  for (const e of events) {
    const m = mergeOf(e);
    if (m) { named.add(nameOf(e.key, m)); dated.add(dateOf(e.key, m.at)); numbered.add(`${e.key}\0${m.pr}`); }
    if (e.data?.fields?.merged_at) dated.add(dateOf(e.key, e.data.fields.merged_at));
  }
  const merges = rows.flatMap(({ key, t, batch }) => {
    const lost = t.merge && !named.has(nameOf(key, t.merge)) ? [t.merge] : [];
    // merged_at keeps the first merge once `merge` names a later one. One done by another's PR has that PR's time.
    if (t.merged_at && !t.done_by && ms(t.merged_at) !== ms(t.merge?.at) && !dated.has(dateOf(key, t.merged_at))) lost.push({ pr: null, base: null, at: t.merged_at });
    // A PR of its own a pass read merged, whose merge no record names.
    const st = t.pr_status?.state === 'MERGED' ? t.pr_status : null;
    const its = (x) => x != null && Number(x) === Number(st?.pr);
    if (st && [t.result?.pr, ...mergedPrs(t).map((x) => x.pr)].some(its) && !its(t.merge?.pr) && !numbered.has(`${key}\0${st.pr}`)) lost.push({ pr: st.pr, base: null, at: st.merged_at });
    return lost.filter((m) => ms(m.at) >= start).map((merge) => ({ type: 'legacy_set', key, batch, at: merge.at, data: { fields: { merge } } }));
  });
  return { admissions, merges };
}

// Which of `batches` was running at `at` (ms), undefined where nothing says. Batches on one base, or of one name,
// follow each other, so it is the last to start by then. One moved from the standing slot records no start:
// beside another, it is the one `mine` picks.
const startOf = (b) => ms(b.q.started_at);
function runningAt(batches, at, mine) {
  const begun = batches.filter((b) => !(startOf(b) > at));
  if (begun.length < 2) return begun[0];
  if (begun.every((b) => Number.isFinite(startOf(b)))) return begun.reduce((a, b) => (startOf(b) > startOf(a) ? b : a));
  const own = begun.filter(mine);
  return own.length === 1 ? own[0] : undefined;
}
// Whether queue ticket `t` records merge `m` as its own: by its PR, or by its time where it names none. A ticket
// admitted again into another batch has a row there that does not.
const recordsMerge = (t, m) => !!t && (m.pr == null ? [t.merge?.at, t.merged_at].includes(m.at)
  : [t.merge?.pr, t.result?.pr, t.pr_status?.pr, ...mergedPrs(t).map((x) => x.pr)].some((pr) => pr != null && Number(pr) === Number(m.pr)));

// Each merge `events` record that reached `home`, the default branch of GitHub repo `ghRepo`: { merges: [{ key,
// id (its PR, or its ticket where none is recorded), at }], unplaced: [{ key, at }] }, `unplaced` the merges
// nothing shows reached it or did not. `batches` are the repo's, { name, archived, q }, and `view(pr)` is one of
// its PRs as GitHub has it (phase2-metrics.mjs ghPr), asked for a promotion PR whose merge no queue records: a
// person's, on a batch archived before a pass read it.
export function mainMerges(events, { home, ghRepo, batches, view }) {
  const here = repoOfPr(`https://github.com/${ghRepo}/pull/`);
  const merges = [], unsure = [], placed = new Set();
  const nameOf = (key, m) => `${key}\0${m.pr}`;
  const place = (key, m, id, at) => { merges.push({ key, id, at }); placed.add(nameOf(key, m)); };
  // The batch holding ticket `key`'s row that records merge `m`, recorded in batch `batch`.
  const holdingOf = (key, batch, m) => {
    const mine = (b) => recordsMerge(everyTicket(b.q)[key], m);
    return { mine, holding: runningAt(batches.filter((b) => (b.archived ?? b.name ?? STANDING) === batch && mine(b)), ms(m.at), mine) };
  };
  // The url the ledger's own field writes gave a ticket's PR since its last admission, by each merge recorded with
  // no base: a ticket dropped and admitted again has a fresh row that no longer names it. The ledger never records
  // pr_status, so a url is a kept merged_pr's, or the other repo's that a done record shipped there names in its
  // summary. An admission forgets them, so this repo's PR of that number merged after it is never read as theirs.
  const urlThen = new Map(), named = new Map();
  for (const e of events) {
    if (e.type === 'admitted') for (const k of named.keys()) if (k.startsWith(`${e.key}\0`)) named.delete(k);
    const f = e.data?.fields;
    if (e.key && f && typeof f === 'object') {
      const said = shippedElsewhereOf(f.result?.summary);
      for (const x of [...mergedPrs(f), ...(said ? [said] : [])]) if (x.url) named.set(`${e.key}\0${x.pr}`, x.url);
    }
    const m = mergeOf(e);
    if (m && !m.base && e.key && m.pr != null) urlThen.set(e, named.get(`${e.key}\0${Number(m.pr)}`));
  }
  // A merge closed on a PR merged in another repo: only its url says so, as the ledger gave it then, else as the
  // ticket's row does. It is left out before a ticket's records of one PR number take their earliest time, so it
  // never dates this repo's PR of that number.
  const foreign = (e) => {
    const m = mergeOf(e);
    if (!m || m.base || !e.key) return false;
    const rowUrl = () => {
      const { holding } = holdingOf(e.key, e.batch, m);
      const t = holding && everyTicket(holding.q)[e.key];
      return t && [...mergedPrs(t), recordedPr(t, m.pr)].find((x) => x.pr === Number(m.pr) && x.url)?.url;
    };
    const url = urlThen.get(e) ?? rowUrl();
    return !!url && repoOfPr(url) !== here;
  };
  for (const e of mergesIn(events.filter((x) => !foreign(x)))) {
    const { m } = e;
    const at = ms(m.at);
    if (!Number.isFinite(at)) continue;
    const { mine, holding } = holdingOf(e.key, e.batch, m);
    const base = m.base ?? (holding ? holding.q.base || home : null);
    if (base === home) { place(e.key, m, m.pr ?? e.key, at); continue; }
    // The batch whose promotion takes `base` to main: the one on it then, for a batch can leave the slot its
    // merges name (move-batch.mjs) and a later one can take its base, else the ticket's own, where that is on one.
    const on = base ? batches.filter((b) => b.q.base === base) : [];
    const batch = on.length ? runningAt(on, at, mine) : (holding?.q.base ? holding : null);
    const q = batch?.q;
    const recorded = q && promotionPr(q, { merged_at: m.at });
    if (recorded) { place(e.key, m, recorded.pr, ms(recorded.merged_at)); continue; }
    const asked = q?.promotion?.pr != null && !recordedPromotion(q) ? view(q.promotion.pr) : undefined;
    if (ms(asked?.mergedAt) > at) place(e.key, m, q.promotion.pr, ms(asked.mergedAt));
    // An archived batch with no promotion to ask about may have reached main by another way, as may one whose
    // base a later batch took: that one's promotion can carry what its own did not.
    else if (!q || asked === null || (asked === undefined && batch.archived) || on.some((b) => b !== batch && !(startOf(b) < startOf(batch)))) unsure.push({ key: e.key, at, name: nameOf(e.key, m) });
  }
  return { merges, unplaced: unsure.filter((u) => !placed.has(u.name)).map(({ key, at }) => ({ key, at })) };
}

// ---- one cohort ------------------------------------------------------------------------------------------
// Cohort week `week` of repo `repo`, from its records: `events` its ticket ledger's (null with none), `lost`
// lostBy's reading of that ledger, with settleUnnamed's merges, `unsettled` settleUnnamed's, `merged` mainMerges'
// reading of the events, `missing` what unlogged finds, its merges as mainMerges reads them, `lines` the usage ledger's
// (readLines'), `coverage` the weekReport of every week weeksNeeded gives, by its first day, and
// `rowsOf(admissions)` the cohort's per-ticket rows (phase0-report.mjs ticketRows, withOutcomes), read only for
// a cohort that gets a figure.
//   -> { repo, status: 'mature' | 'not mature' | 'incomplete' | 'empty', why?, and for a mature one: tickets,
//        spend, merges, ratio (null with no merge), unattributed, merged, sizes, per_week, unplaced, rates }
export function cohortOf({ repo, week, events, unsettled = new Map(), lost, merged, missing, lines, coverage, rowsOf, now }) {
  const out = (status, why) => ({ repo, status, why });
  const lacks = (what, found) => out('incomplete', `the repo's ticket ledger lacks ${plural(found.length, what)} its queues hold (${found[0].key}${found.length > 1 ? ` and ${found.length - 1} more` : ''})`);
  if (now < maturesAt(week)) return out('not mature', `its last 14-day horizon ends ${utcDay(maturesAt(week))}`);
  if (!events?.length) return out('incomplete', 'the repo has no ticket ledger, so its admissions are not recorded');
  if (ms(events[0].at) > week.from) return out('incomplete', `the repo's ticket ledger starts ${utcDay(ms(events[0].at))}, after the week does`);
  if (lost >= week.from) return out('incomplete', `the repo's ticket ledger lost a record${Number.isFinite(lost) ? ` by ${utcDay(lost)}` : ' after its last event'}, so an admission or a merge may be missing`);
  // The lost event would have been dated just after the time the queue holds.
  const unseen = missing.admissions.filter((a) => a.from < week.to && a.at >= week.from - WRITE_LAG_MS);
  if (unseen.length) return lacks('admission', unseen);
  const admissions = admissionsOf(events).filter((a) => inside([week], a.at));
  if (!admissions.length) return out('empty', 'no ticket admitted');

  const spans = new Map();
  for (const a of admissions) spans.set(a.key, [...(spans.get(a.key) ?? []), { from: a.at, to: a.at + HORIZON_DAYS * DAY_MS }]);
  const ofCohort = (m) => spans.has(m.key) && inside(spans.get(m.key), m.at);
  // One made in the week, or in a horizon of it, whichever time it was made at: by the time it was recorded, or at
  // any time where a PR of its ticket's could not be read.
  const unnamed = unnamedMerges(events).filter((m) => m.since < week.to && (m.at >= week.from || unsettled.get(m.key)?.open));
  if (unnamed.length) {
    const [{ key, at }] = unnamed, why = unsettled.get(key)?.why ?? 'GitHub was not read';
    return out('incomplete', `${plural(unnamed.length, 'merge')} recorded with no PR may be one already counted or not (${key} at ${new Date(at).toISOString()}: ${why}${unnamed.length > 1 ? `; and ${unnamed.length - 1} more` : ''})`);
  }
  const unmerged = [...missing.merges.merges, ...missing.merges.unplaced].filter((m) => ofCohort(m) || inside([week], m.at));
  if (unmerged.length) return lacks('merge', unmerged);
  const failed = failedDays(coverage);
  const bad = [...failed].filter((d) => [...spans.values()].flat().some((s) => d >= utcDay(s.from) && d <= utcDay(s.to - 1))).sort();
  if (bad.length) {
    return out('incomplete', `${bad.length} day(s) of its tickets' horizons failed the coverage check (${daysText(bad)}); usage-ledger.mjs reconcile --week ${weekOf(bad[0]).days.at(-1)} says why`);
  }
  const runs = lines.filter((l) => l.repo === repo && spans.has(l.ticket)).map(runOf).filter((r) => inside(spans.get(r.l.ticket), r.end));
  const unread = runs.filter((r) => r.usd == null).length;
  if (unread) return out('incomplete', `${unread} of its runs have no dollars recorded`);

  const spend = sum(runs.map((r) => r.usd));
  const own = merged.merges.filter(ofCohort);
  const merges = new Set(own.map((m) => String(m.id))).size;
  const rows = rowsOf(admissions);
  const tickets = rows.filter((r) => !r.base_red_repair);
  const sizes = new Map();
  for (const key of spans.keys()) { const s = rows.find((r) => r.key === key)?.size ?? UNKNOWN; sizes.set(s, (sizes.get(s) ?? 0) + 1); }
  return {
    ...out('mature'), tickets: spans.size, spend, merges, ratio: merges ? spend / merges : null,
    unattributed: week.days.some((d) => failed.has(d)) ? null : coverage.get(week.days[0]).unattributed.get(repo) ?? 0,
    merged: new Set(own.map((m) => m.key)).size, sizes,
    per_week: new Set(merged.merges.filter((m) => inside([week], m.at)).map((m) => String(m.id))).size, unplaced: merged.unplaced.filter(ofCohort).length,
    // A ticket whose queue row is gone counts among those not read.
    rates: guardrailRates(tickets, spans.size - (rows.length - tickets.length)),
  };
}

// The days weekReports `coverage` fail: every day of a week that fails with no day of its own to name.
function failedDays(coverage) {
  return new Set([...coverage.values()].flatMap((r) => {
    if (r.coverage.ok) return [];
    const bad = r.coverage.days.filter((d) => !d.ok);
    return (bad.length ? bad : r.coverage.days).map((d) => d.day);
  }));
}
const daysText = (days) => (days.length > 3 ? `${days[0]} to ${days.at(-1)}` : days.join(', '));

// Each shared lever guardrail's mean over `rows`, with how many of the `of` tickets it was recorded on: [{ name,
// metric, rate (null with none), n, of }].
export const guardrailRates = (rows, of) => Object.entries(GUARDRAILS).map(([name, { metric }]) => {
  const values = rows.map(GUARDS[name].value).filter((v) => v != null);
  return { name, metric, rate: values.length ? sum(values) / values.length : null, n: values.length, of };
});

// ---- quota and cash ----------------------------------------------------------------------------------------
// Each subscription's points of its 7-day limit used over `week`, null where a day has no reading, and the fee
// and overage entered for each month the week touches, null where not entered.
//   -> [{ name, used, cash: [{ month, fee, overage }] }]
export function quotaAndCash(week, { subs, snapshots, billing }) {
  const months = [...new Set(week.days.map(monthOf))];
  const { use, cash } = readingsOf({ snapshots, billing });
  const names = new Set([...subs, ...snapshots.filter((r) => week.days.includes(r.day)), ...billing.rows.filter((r) => months.includes(r.month))].map(keyOf));
  return [...names].map((name) => {
    const used = week.days.map((d) => use(name, d));
    return { name, used: used.includes(null) ? null : sum(used), cash: months.map((month) => ({ month, fee: cash(name, month)?.fee ?? null, overage: cash(name, month)?.overage ?? null })) };
  });
}

// ---- text ----------------------------------------------------------------------------------------------------
const money = (n) => (n == null ? UNKNOWN : usd(n));
const pct = (x) => `${Math.round(100 * x)}%`;
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function cohortLines(c) {
  if (c.status !== 'mature') return [`  ${c.repo}: ${c.status === 'empty' ? c.why : `${c.status.toUpperCase()}, no figure: ${c.why}`}`];
  const sizes = [...SIZES, UNKNOWN].filter((s) => c.sizes.has(s)).map((s) => `${s} ${c.sizes.get(s)}`);
  const rate = (g) => `${g.metric} ${g.rate == null ? UNKNOWN : `${g.name === 'acceptance' ? pct(g.rate) : g.rate.toFixed(2)}${g.n < g.of ? ` (${g.n} of ${g.of} tickets read)` : ''}`}`;
  return [
    c.ratio == null ? `  ${c.repo}: no ratio: ${usd(c.spend)} spent, 0 merges to main`
      : `  ${c.repo}: ${usd(c.ratio)} per merge to main: ${usd(c.spend)} spent over ${plural(c.merges, 'unique merge')}`,
    `    unattributed, that week's spend no ticket's ledger line covers: ${money(c.unattributed)}`,
    `    merge yield: ${pct(c.merged / c.tickets)} (${c.merged} of ${plural(c.tickets, 'ticket')})`,
    `    size mix: ${sizes.join(', ')}`,
    `    merges to main that week, any cohort's: ${c.per_week}`,
    ...(c.unplaced ? [`    not counted: ${plural(c.unplaced, 'merge')} of its tickets that nothing shows reached main or did not`] : []),
    `    guardrail rates to date: ${c.rates.map(rate).join('; ')}`,
  ];
}

function usageLines(usage) {
  if (!usage.length) return [`  quota: ${UNKNOWN}`, `  cash: ${UNKNOWN}`];
  return [
    `  quota, points of each 7-day limit used that week: ${usage.map((u) => `${u.name} ${u.used == null ? UNKNOWN : `${Math.round(u.used * 10) / 10}%`}`).join('; ')}`,
    `  cash, as entered for the month: ${usage.flatMap((u) => u.cash.map((m) => `${u.name} ${m.month} fee ${money(m.fee)}, overage ${money(m.overage)}`)).join('; ')}`,
  ];
}

// The report over `scored`: [{ week, cohorts: [cohortOf's], usage: quotaAndCash's }].
export function scoreText(scored) {
  return [`COHORT SCORE: each UTC week's admitted tickets, what they cost within ${HORIZON_DAYS} days of admission over their unique merges to main in that time`,
    ...scored.flatMap(({ week, cohorts, usage }) => ['', `admitted ${week.days[0]}..${week.days.at(-1)}`, ...cohorts.flatMap(cohortLines),
      ...(cohorts.some((c) => c.status === 'mature') ? usageLines(usage) : [])])].join('\n');
}

// ---- reading -----------------------------------------------------------------------------------------------
// What ledger `events` (null with none) and the queues of `batches` give cohortOf: { events, unsettled } as
// settleUnnamed gives them, `merged` and `missing` as mainMerges reads them, on default branch `home`.
export function readRecords(events, { batches, ghRepo, home, view }) {
  const placed = (evs) => mainMerges(evs, { home, ghRepo, batches, view });
  const s = events ? settleUnnamed(events, { batches, ghRepo, view }) : { events: null, settled: new Set(), unsettled: new Map() };
  // A settled ticket's merges are GitHub's, which its queue rows add nothing to.
  const { admissions, merges } = unlogged(events ?? [], batches);
  return { events: s.events, unsettled: s.unsettled, merged: placed(s.events ?? []), missing: { admissions, merges: placed(merges.filter((m) => !s.settled.has(m.key))) } };
}

// Repo `slug`'s ticket ledger, when it last lost a record, and readRecords' reading of it and its queues.
function repoRecords({ slug, ghRepo }) {
  const dir = dirname(E.batchPaths(slug).queue);
  const log = existsSync(join(dir, 'ledger')) ? readLedger(dir) : null;
  const batches = allBatches(slug);
  const queues = batches.flatMap((b) => { try { return [{ ...b, q: readQueue(b.queue) }]; } catch { return []; } });
  const home = E.repoConfigValue(slug, 'default-branch') ?? 'main';
  const prs = new Map();
  const view = (pr) => { if (!prs.has(pr)) prs.set(pr, ghPr(ghRepo, pr)); return prs.get(pr); };
  return { slug, ghRepo, batches, lost: log ? lostBy(log) : -Infinity, ...readRecords(log?.events ?? null, { batches: queues, ghRepo, home, view }) };
}

// The per-ticket rows of cohort `admissions`, one a ticket: the one whose time of joining the queue is nearest
// its first admission in the week. `ciRuns` is the repo's failed runs, or null unread.
function cohortRows({ slug, batches }, admissions, { ciRuns, now }) {
  const since = Math.min(...admissions.map((a) => a.at)) - DAY_MS;
  const all = batches.flatMap((b) => (existsSync(b.queue) ? ticketRows({ queue: b.queue, state: b.state, slug, batch: b.name ?? null, since, ciRuns }).rows ?? [] : []));
  const first = new Map();
  for (const a of admissions) if (!first.has(a.key)) first.set(a.key, a.at);
  const away = (r) => Math.abs(ms(r.admitted_at) - first.get(r.key));
  const rows = [...first.keys()].flatMap((key) => all.filter((r) => r.key === key).sort((a, b) => away(a) - away(b)).slice(0, 1)); // cut-ok: a list
  return withOutcomes(rows, batches, now).rows;
}

// Every configured repo's cohorts for `weeks`, scored now.
function gather(weeks) {
  const now = Date.now();
  const lines = readLines(readUsageLog());
  const mature = weeks.filter((w) => now >= maturesAt(w));
  const needed = new Map(mature.flatMap(weeksNeeded).map((w) => [w.days[0], w]));
  const span = [...needed.values()].map((w) => readWindow(lines, w));
  const spend = span.length ? readSpend({ from: Math.min(...span.map((s) => s.from)), to: Math.max(...span.map((s) => s.to)) }) : [];
  const reports = new Map([...needed].map(([day, week]) => [day, weekReport({ lines, spend, week })]));
  const records = E.configuredRepos().map(repoRecords);
  const failedIn = new Map();
  const ciOf = (r) => {
    if (!failedIn.has(r.slug)) {
      const got = failedRuns({ repo: r.ghRepo, since: mature[0].from, jobs: false });
      failedIn.set(r.slug, got.runs && got.runs.length < FAILED_RUNS_MAX ? got.runs.map((x) => ({ ...x, jobs: [] })) : null);
    }
    return failedIn.get(r.slug);
  };
  const quota = { subs: quotaSubscriptions(), snapshots: readSnapshots(), billing: readBilling() };
  return weeks.map((week) => ({
    week, usage: quotaAndCash(week, quota),
    cohorts: records.map((r) => cohortOf({ repo: r.slug, week, events: r.events, unsettled: r.unsettled, lost: r.lost, merged: r.merged, missing: r.missing, lines, now,
      coverage: new Map(weeksNeeded(week).flatMap((w) => (reports.has(w.days[0]) ? [[w.days[0], reports.get(w.days[0])]] : []))),
      rowsOf: (admissions) => cohortRows(r, admissions, { ciRuns: ciOf(r), now }) })),
  }));
}

// ---- CLI -----------------------------------------------------------------------------------------------------
// -> the cohort weeks `argv` asks for at `now`, or null on a usage error
export function parseArgs(argv, now = Date.now()) {
  const thisWeek = weekOf(utcDay(now)).days[0];
  const got = { '--from': null, '--to': null };
  for (let i = 0; i < argv.length; i += 2) {
    if (!(argv[i] in got) || !argv[i + 1] || !weekTo(argv[i + 1])) return null;
    got[argv[i]] = argv[i + 1];
  }
  const to = got['--to'] ?? (got['--from'] ? utcDay(now) : thisWeek);
  const from = got['--from'] ?? addDays(to, -7 * (WEEKS_SHOWN - 1));
  return from <= to && to <= utcDay(now) ? cohortWeeks(from, to) : null;
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const weeks = parseArgs(process.argv.slice(2));
  if (!weeks) { console.error('usage: cohort-score.mjs [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>], no day after today (UTC)'); process.exitCode = 2; } else {
    try { console.log(scoreText(gather(weeks))); } catch (e) { console.error(`cohort-score: ${String(e?.message ?? e).split('\n')[0]}`); process.exitCode = 1; }
  }
}
