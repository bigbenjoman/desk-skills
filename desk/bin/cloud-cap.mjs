// Cloud cap: adjust from data. With the machine profile's `cloud-cap-adjust` row on, the pass moves the
// cloud cap (§3b "Cloud sessions at once", the number it starts from) up or down by one from what it
// measures, between the row's floor and ceiling. Off (unset is off: a machine opts in), the cap is the
// §3b row's number and nothing here runs.
//
// Up by one once every one of these has held for the whole window (cloud-cap-window-min):
//   demand    the cloud cap is full and ready cloud-able tickets are waiting. Each batch's pass sees only
//             its own waiting tickets, so a pass with none waiting is no witness: it keeps the record's
//             window where some pass saw demand within it (demand_at), and restarts it otherwise
//   usage     7-day usage is at or under an even pace to its reset (usage-pace.mjs)
//   prs       open cloud PRs are not piling up: no more than the cap open, or as many merged as opened
//             in the window (a PR read closed unmerged is not open)
//   sessions  no cloud session is erroring (a start that failed and parked, or one abandoned, in the
//             window) or stalling (sent the retry follow-up for going quiet, with no PR yet)
//   findings  cloud PRs' review findings are no worse than local ones: where #1557's shadow trial has
//             logged reviews (shadow-review.mjs readTrial), desk's local review of a cloud PR's head finds
//             no more P0+P1 a PR than the cloud review did; with none logged, cloud tickets' latest PR
//             review findings against local tickets' (MIN_FINDINGS finished tickets a side); with
//             neither it holds, and its reason says it had no data
// Down by one when any of usage, prs, sessions or findings reads bad (demand only says whether more
// cloud room is wanted: no waiting ticket is not the cloud doing badly), at most once a window. Never
// under the floor or over the ceiling. A signal that cannot be read (no usage reading) is neither: it
// holds a raise back and lowers nothing.
//
// The rows (machine profile Sizing, set with `desk-env machine set`; machine.mjs checks each):
//   cloud-cap-adjust      off | on <floor>-<ceiling>   off when unset, e.g. `on 2-8`
//   cloud-cap-window-min  minutes each raise needs every signal good, and between changes   60
//
// The cap is the repo's, as the running count it limits is (every batch's cloud sessions): the repo's
// state folder keeps { n, good_since, changed_at, demand_at, last } in cloud-cap.json (capPath), which
// every batch's pass reads, moves and writes back under its own lock (moveCap), and each change is appended to cloud-cap.jsonl beside it, named in the
// pass report, and shown by desk-q. The signals read every batch's tickets, archived ones included
// (a done ticket whose PR merged or closed moves to its queue's archive).

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic, withDirLock } from './dir-lock.mjs';
import { everyTicket, attachArchive, prClosed } from './queue-store.mjs';
import { BATCHES_DIR } from './desk-env.mjs';
import { CLOUD_ADJUST_KEY as ADJUST_KEY, CLOUD_WINDOW_KEY as WINDOW_KEY, CLOUD_ADJUST_FORM as ROW_FORM, cloudAdjustProblem as adjustProblem } from './machine.mjs';

export { ADJUST_KEY, WINDOW_KEY, adjustProblem };
export const DEFAULT_WINDOW_MIN = 60;
// The fewest finished tickets with a review findings line each side needs before cloud and local
// findings are compared.
export const MIN_FINDINGS = 3;
export const SIGNALS = Object.freeze(['demand', 'usage', 'prs', 'sessions', 'findings']);
// The signals whose going bad lowers the cap.
const LOWERS = Object.freeze(['usage', 'prs', 'sessions', 'findings']);

// The park line pass/start-cloud.mjs spawnCloud writes for a cloud start that failed, whatever failed.
export const START_FAILED = /^cloud worker did not start\b/;

// The rows through `get(key)` (a profile value or null): -> { on, floor, ceiling, windowMin, problems }.
// On only where cloud-cap-adjust reads `on <floor>-<ceiling>`; a value that does not read is off and a
// problem. A window row that does not read is its default and a problem, said only while it is on.
export function cloudCapRows(get) {
  const raw = get(ADJUST_KEY);
  const v = raw == null ? '' : String(raw).trim();
  const off = { on: false, floor: null, ceiling: null, windowMin: DEFAULT_WINDOW_MIN, problems: [] };
  if (v === '' || v === 'off') return off;
  const bad = adjustProblem(v);
  if (bad) return { ...off, problems: [`${bad}; read as off`] };
  const [, floor, ceiling] = ROW_FORM.exec(v).map(Number);
  const w = get(WINDOW_KEY);
  const ws = w == null ? '' : String(w).trim();
  const wn = Number(ws);
  const okWindow = ws === '' || (/^\d+(\.\d+)?$/.test(ws) && wn > 0);
  return {
    on: true, floor, ceiling, windowMin: ws === '' || !okWindow ? DEFAULT_WINDOW_MIN : wn,
    problems: okWindow ? [] : [`\`${WINDOW_KEY}\` is "${w}": read as ${DEFAULT_WINDOW_MIN}`],
  };
}

// The repo's cap record, in its state folder (desk-env.mjs repoStateOf).
export const capPath = (repoState) => join(repoState, 'cloud-cap.json');
export const changesPath = (repoState) => join(repoState, 'cloud-cap.jsonl');
// The record, or null when there is none or it does not read (the cap then starts again from §3b).
export function readCap(repoState) {
  try {
    const p = capPath(repoState);
    if (!existsSync(p)) return null;
    const r = JSON.parse(readFileSync(p, 'utf8'));
    return r && typeof r === 'object' && Number.isInteger(r.n) ? r : null;
  } catch { return null; }
}
export const writeCap = (repoState, rec) => writeJsonAtomic(capPath(repoState), rec);
export const dropCap = (repoState) => rmSync(capPath(repoState), { force: true });
// The record read, moved by `fn(prev)` (-> the record to keep, or null to leave it), and written back
// under the repo's cloud-cap lock, so two batches' passes never move it from the same read: the second
// reads what the first wrote. -> { prev, next } with `next` what fn returned.
export function moveCap(repoState, fn, { waitMs = 10_000 } = {}) {
  return withDirLock(join(repoState, 'cloud-cap.lock'), () => {
    const prev = readCap(repoState);
    const next = fn(prev);
    if (next && JSON.stringify(next) !== JSON.stringify(prev)) writeCap(repoState, next);
    return { prev, next };
  }, { waitMs });
}

// The repo's tickets the signals read, each with the state folder its findings file is in, as a Map:
// this batch's queue `own` (state `ownState`), then each of `siblings` (borrow.mjs otherQueues entries of
// this repo; one that did not read is skipped, as cloudRunning's count holds starts for it), every queue's
// archived tickets included: a done ticket whose PR merged or closed moves to its queue's archive, where
// Object.values on the live tickets does not see it, and those are the merged PRs and finished tickets
// the prs and findings signals count. A ticket in both a queue and its archive is the live copy.
export function repoTickets({ own, ownState, siblings = [], repoState }) {
  const out = new Map();
  const add = (q, dir) => { for (const t of Object.values(everyTicket(q))) if (t && typeof t === 'object') out.set(t, dir); };
  if (own) add(own, ownState);
  for (const o of siblings) if (o?.q) add(attachArchive(o.q, o.path), o.batch ? join(repoState, BATCHES_DIR, o.batch) : repoState);
  return out;
}

const clamp = (n, rows) => Math.min(rows.ceiling, Math.max(rows.floor, n));
// The cap this pass starts from: the stored record's, else the §3b number `base`, within the floor and
// ceiling. The one rule cloudSignals' cap and nextCap both use.
export const currentCap = (prev, base, rows) => clamp(Number.isInteger(prev?.n) ? prev.n : base, rows);
// The lowest the cap can be once this pass has moved it (by one at most, never under the floor): what a
// guess made before the signals are read counts against, so it never counts on room the pass then takes away.
export const lowestNext = (prev, base, rows) => Math.max(rows.floor, currentCap(prev, base, rows) - 1);
const ms = (iso) => Date.parse(iso ?? '');
const within = (iso, now, windowMs) => { const t = ms(iso); return Number.isFinite(t) && t <= now && now - t <= windowMs; };
const sig = (ok, why) => ({ ok, why });

// Each signal from what the pass has read, as { ok: true | false | null, why }, null where it cannot be read.
//   cap         the cloud cap now
//   running     cloud sessions running for the repo
//   waiting     ready cloud-able tickets the pass could start in the cloud
//   usage       the 7-day reading { utilization, resetsAt } or null, and `pace` its even pace in percent
//               (usage-pace.mjs paceAt) or null, and `hold` whether pacing holds spawns
//   tickets     the repo's ticket records, every batch's and their archives' (a list or a map)
//   cloud(t)    whether ticket t ran in a cloud session (cloud-worker.mjs ranInCloud)
//   findings(t) ticket t's latest PR review findings line { p0, p1 } or null
//   shadow      #1557's logged shadow reviews (shadow-review.mjs readTrial().reviews), each with its
//               `cloud` and `local` side { p0, p1 } (a side with no review body is null)
export function cloudSignals({ cap, running, waiting, usage = null, pace = null, hold = false, tickets = [], cloud, findings = () => null, shadow = [], now, windowMin }) {
  const windowMs = windowMin * 60_000;
  const list = Object.values(tickets ?? {}).filter((t) => t && typeof t === 'object');
  const out = {};
  // No ticket waiting here is no witness (null): another batch's may be waiting (nextCap).
  out.demand = waiting > 0 ? (running >= cap ? sig(true, `the cloud cap is full (${running} of ${cap}) with ${waiting} cloud-able ticket(s) waiting`)
    : sig(false, `the cloud cap is not full (${running} of ${cap})`))
    : sig(null, 'no cloud-able ticket of this batch is waiting');

  if (hold) out.usage = sig(false, 'usage is past its pacing headroom');
  else if (!usage || pace == null || !(usage.resetsAt * 1000 > now)) out.usage = sig(null, 'no 7-day usage reading');
  else {
    const used = Math.round(usage.utilization * 1000) / 10;
    out.usage = used <= pace ? sig(true, `7-day usage ${Math.round(used)}% is at or under pace ${Math.round(pace)}%`)
      : sig(null, `7-day usage ${Math.round(used)}% is over pace ${Math.round(pace)}%, inside its headroom`);
  }

  const cloudTickets = list.filter((t) => cloud(t));
  const open = cloudTickets.filter((t) => t.cloud?.pr_at && !t.merged_at && !prClosed(t) && t.state !== 'failed').length;
  const opened = cloudTickets.filter((t) => within(t.cloud?.pr_at, now, windowMs)).length;
  const merged = cloudTickets.filter((t) => within(t.merged_at, now, windowMs)).length;
  const prFig = `${open} cloud PR(s) open; ${opened} opened and ${merged} merged in the last ${windowMin} min`;
  out.prs = open <= cap || merged >= opened ? sig(true, prFig) : sig(false, `cloud PRs are piling up: ${prFig}, over the cap of ${cap}`);

  const erroring = cloudTickets.filter((t) => (t.state === 'parked' && START_FAILED.test(String(t.park?.question ?? '')) && within(t.park?.since, now, windowMs))
    || within(t.cloud?.abandoned_at, now, windowMs));
  const stalling = cloudTickets.filter((t) => t.state === 'running' && t.cloud?.retried_at && !t.cloud?.pr_at);
  out.sessions = erroring.length || stalling.length
    ? sig(false, [erroring.length ? `${erroring.map((t) => t.key).join(', ')} erroring` : null, stalling.length ? `${stalling.map((t) => t.key).join(', ')} stalling` : null].filter(Boolean).join('; '))
    : sig(true, 'no cloud session erroring or stalling');

  // #1557's shadow trial, where it has logged reviews: the same cloud PR head, reviewed by the cloud
  // session and by desk locally. Local finding more P0+P1 than the cloud review is the cloud's worse.
  const paired = (shadow ?? []).filter((r) => r?.cloud && r?.local);
  const pp = (side) => paired.reduce((a, r) => a + (Number(r[side].p0) || 0) + (Number(r[side].p1) || 0), 0) / paired.length;
  const r1 = (x) => Math.round(x * 10) / 10;
  if (paired.length) {
    const cm = pp('cloud'), lm = pp('local');
    const fig = `desk's local review found ${r1(lm)} P0+P1 a PR beside the cloud review's ${r1(cm)}, over ${paired.length} shadow-reviewed cloud PR(s)`;
    out.findings = lm <= cm ? sig(true, `cloud findings are no worse than local: ${fig}`) : sig(false, `cloud findings are worse than local: ${fig}`);
    return out;
  }

  const score = (side) => {
    const rows = list.filter((t) => ['done', 'failed'].includes(t.state) && cloud(t) === side).map((t) => findings(t)).filter(Boolean);
    return { n: rows.length, mean: rows.length ? rows.reduce((a, r) => a + (Number(r.p0) || 0) + (Number(r.p1) || 0), 0) / rows.length : null };
  };
  const c = score(true), l = score(false);
  const fig = (s) => (s.mean == null ? 'none' : `${Math.round(s.mean * 10) / 10} P0+P1 a PR over ${s.n}`);
  // Too few to compare holds (#1711's triage call): a cloud session writes no local worker log, so the
  // cloud side may stay short for long, and an unread signal there would hold back every raise.
  if (c.n < MIN_FINDINGS || l.n < MIN_FINDINGS) out.findings = sig(true, `findings had no data: no shadow review logged, and too few review findings to compare (cloud ${c.n}, local ${l.n}; ${MIN_FINDINGS} each wanted), read as holding`);
  else out.findings = c.mean <= l.mean ? sig(true, `cloud findings ${fig(c)} are no worse than local ${fig(l)}`)
    : sig(false, `cloud findings ${fig(c)} are worse than local ${fig(l)}`);
  return out;
}

// The cap after this pass. `prev` is the repo's stored record ({ n, good_since, changed_at, demand_at,
// last } or null), `base` the §3b number, `signals` cloudSignals' result, `now` an ISO string.
// -> { n, good_since, changed_at, last, change: null | { from, to, why, at }, why }
export function nextCap(prev, base, signals, rows, now) {
  const t = ms(now);
  const windowMs = rows.windowMin * 60_000;
  const n = currentCap(prev, base, rows);
  // demand_at: when a pass last saw demand (the cap full with its tickets waiting), whichever batch's.
  const demandAt = signals.demand?.ok === true ? now : prev?.demand_at ?? null;
  const keep = { good_since: prev?.good_since ?? null, changed_at: prev?.changed_at ?? null, demand_at: demandAt, last: prev?.last ?? null };
  const cooled = !Number.isFinite(ms(keep.changed_at)) || t - ms(keep.changed_at) >= windowMs;
  const bad = LOWERS.filter((k) => signals[k]?.ok === false);
  const step = (to, why) => {
    const change = { from: n, to, why, at: now };
    return { n: to, good_since: null, changed_at: now, demand_at: demandAt, last: change, change, why };
  };
  if (bad.length) {
    const why = bad.map((k) => signals[k].why).join('; ');
    if (n <= rows.floor) return { n, ...keep, good_since: null, change: null, why: `held at the floor of ${rows.floor}: ${why}` };
    if (!cooled) return { n, ...keep, good_since: null, change: null, why: `held at ${n}, changed at ${keep.changed_at}, under ${rows.windowMin} min ago: ${why}` };
    return step(n - 1, why);
  }
  const notGood = SIGNALS.filter((k) => signals[k]?.ok !== true && !(k === 'demand' && signals[k]?.ok === null));
  if (notGood.length) return { n, ...keep, good_since: null, change: null, why: `held at ${n}: ${notGood.map((k) => signals[k]?.why ?? `${k} unread`).join('; ')}` };
  if (signals.demand?.ok === null) {
    // This batch has no cloud-able ticket waiting, so it cannot say whether the repo wants more room:
    // the window stands where a pass saw demand inside it, and it never rises on this pass's word.
    const seen = keep.good_since && Number.isFinite(ms(demandAt)) && t - ms(demandAt) < windowMs;
    return seen ? { n, ...keep, change: null, why: `held at ${n}: ${signals.demand.why}; the window since ${keep.good_since} stands, demand last seen at ${demandAt}` }
      : { n, ...keep, good_since: null, change: null, why: `held at ${n}: ${signals.demand.why}, and no pass saw demand in the last ${rows.windowMin} min` };
  }
  const since = keep.good_since ?? now;
  if (n >= rows.ceiling) return { n, ...keep, good_since: since, change: null, why: `held at the ceiling of ${rows.ceiling}: every signal is good` };
  if (t - ms(since) < windowMs) return { n, ...keep, good_since: since, change: null, why: `held at ${n}: every signal good since ${since}; it rises after ${rows.windowMin} min of that` };
  return step(n + 1, `every signal good for ${rows.windowMin} min: ${SIGNALS.map((k) => signals[k].why).join('; ')}`);
}

// The line the pass and desk-q show for a change.
export const changeLine = (c) => `cloud cap ${c.from} → ${c.to}: ${c.why}`;
// desk-q's head line while it is on.
export const capLine = (rec, rows) => `cloud cap ${rec.n} (adjusts from data, ${rows.floor}-${rows.ceiling})${rec.last ? ` · last ${rec.last.from} → ${rec.last.to} at ${String(rec.last.at).slice(11, 16)}` : ''}`;
