// A batch that has stopped moving with nobody told: one item, the same in needs-you and in the
// push, naming why, what desk tried and the one step that fixes it. Read from the batch's files alone,
// so any repo's supervisor tick, and desk-q, finds it for every repo (findStalls) and pushes it once
// for the machine (pushStalls): one stalled repo is never silent while another runs.
//
// Its cause, the first that holds:
//   tick-lock the repo's supervisor.tick.lock (supervisor.mjs takeTickLock) still held by its holder for
//             more than TICK_LOCK_TICKS intervals while the standing batch's tick record has not moved in that
//             time (tickLockStuck): each tick woken by an exit waits on it and runs no round. Named only on
//             the standing batch, whose state is the repo's, so a repo has one such item
//   health    a health check holding every new spawn (health.mjs `holding`) has failed for HEALTH_HOLD_MS
//             (10 minutes) since its first failing pass (`since`), in a health record written in the last
//             HEALTH_FRESH_MS: keyed as the health check's own push, `health:<slug>:<id>`, so a person
//             told by the repo's own pass is not told again. Once it has held HEALTH_RETELL_MS (2 h),
//             the key gains the latest §3b check-in slot at or after that mark,
//             `health:<slug>:<id>:held:<slot id>`, so it is told again, with its age and fix, at the
//             first check-in past 2 h and at each check-in after while it holds
//   silent    a batch handed to the supervisor whose timer is loaded has not been ticked for SILENT_MS
//             (15 minutes): its heartbeat is that old and no longer reads live (borrow.mjs stoppedAt: a
//             pass given a hard limit, or a next tick it recorded, keeps it live longer), and the
//             supervisor's own record of the last tick it finished there (lastTick) is that old too, or
//             missing, or its next tick recorded there is PASS_GRACE_MS overdue (tickLive)
//   no-pass   the same batch with that heartbeat, which its supervisor does still tick: each tick is
//             kept from running a pass, and its record says by what (`held`: a config row the check
//             before a pass refuses, a run that holds the batch's lock, or a pass that refuses or
//             fails). A stopped heartbeat alone never says the supervisor stopped: only a pass and an
//             idle tick write one
//   no-start  its passes have started nothing for NO_START_MS (60 minutes), each with work ready and a
//             worker slot free (passes.jsonl; a merge is not a start, and a pass whose tickets only
//             waited their turn, every slot of the repo's cap, the machine's or its own taken by a worker that is
//             progressing, had nothing it could start, so it ends the run as a start does: waitsItsTurn.
//             Slots held by a worker flagged NOT PROGRESSING count as a stall, and the item names it),
//             workers running or not, while passes still run (its heartbeat reads live, or its
//             last pass is under LIVE_MS old): a batch whose passes have stopped is not this cause, as
//             desk-q's no-progress note requires a live batch too
//   stallOf({ slug, batch, state, queue, q, loaded, now }) -> null, or { key, cause, since, need, fix },
//             with `told` on a no-pass cause whose own push the batch's supervisor has shown. No no-start
//             cause in any repo while a timed spawn hold's record (spawn-hold.mjs) stands: that stop is
//             on purpose. Its other causes still report. Nor while the queue's last pass was held only by
//             a machine worker cap set by hand (hand-cap.mjs; `cap` is handCap()'s, read unless given)
import {
  LIVE_MS,
  PASS_GRACE_MS,
  beatSeen,
  liveBeat,
  otherQueues,
  stoppedAt,
} from './borrow.mjs';
import { heldFile } from './build-memo.mjs';
import {
  latestSlot,
  repoCheckinTimes,
} from './checkin-slot.mjs';
import * as E from './desk-env.mjs';
import {
  holds,
  readLockFile,
  writeTextAtomic,
} from './dir-lock.mjs';
import { handCapHold } from './hand-cap.mjs';
import {
  HEALTH_TTL_MS,
  checkName,
  seenRecord,
  triedOf,
} from './health.mjs';
import { DEFAULT_PASS_INTERVAL_S } from './installed.mjs';
import { parsedFile } from './parse-cache.mjs';
import { supervisorLoaded } from './run-by.mjs';
import { since as spanOf } from './since.mjs';
import { readHold } from './spawn-hold.mjs';
import {
  diagnose,
  ready,
  reasonsOf,
  lastRun,
} from './stall-sentinel.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';

export const HEALTH_HOLD_MS = 10 * 60 * 1000;
// A health hold this old is told again at each check-in while it lasts.
export const HEALTH_RETELL_MS = 2 * 60 * 60 * 1000;
// A health record older than this was left by passes that stopped: it says nothing of the check now.
export const HEALTH_FRESH_MS = 2 * HEALTH_TTL_MS;
export const SILENT_MS = 15 * 60 * 1000;
export const NO_START_MS = 60 * 60 * 1000;

const utc = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const mins = (ms) => `${Math.round(ms / 60000)} min`;

// The supervisor's record of the last tick it finished for a batch, <batch state>/supervisor.ticked:
// { at, began, driver, next, held }, written by every tick that reaches the batch and does not crash
// there, whatever it then ran (supervisor.mjs intervalRound). `began` is when that tick's step in the
// batch started, and `driver` is true where its pass left tickets for the merge driver. `next` is when
// its next tick is due (the installed interval on from `at`), so a supervisor installed with a long
// --interval still reads as ticking between ticks (tickLive), as a heartbeat's recorded next pass keeps
// it live (borrow.mjs stoppedAt). `held` is null, or why that tick ran no pass:
//   { by: 'config', rows: [each refused row's line], told }   the config check before a pass refused a row
//   { by: 'lock', pid }                                       a run still going holds the batch's lock
//   { by: 'pass', why, told }                                 the pass refused or failed
// `told`: whether the supervisor's own push of that cause has been shown to the person.
// Advisory, as the heartbeat is: a failed write is ignored.
export const tickFile = (state) => join(state, 'supervisor.ticked');
export function noteTick(state, held = null, now = Date.now(), next = null, { began = null, driver = false } = {}) {
  const due = {
    ...(Number.isFinite(began) ? { began: new Date(began).toISOString() } : {}),
    ...(driver ? { driver } : {}),
    ...(Number.isFinite(next) ? { next: new Date(next).toISOString() } : {}),
  };
  try { writeTextAtomic(tickFile(state), `${JSON.stringify({ at: new Date(now).toISOString(), ...due, held })}\n`); } catch { /* advisory */ }
}
// -> { at: epoch ms, began: epoch ms or null, driver, next: epoch ms or null, held }, or null with no
// record that can be read. Parsed once while the file is unchanged (parse-cache.mjs); each read takes
// its own copy.
export function lastTick(state) {
  const t = parsedFile('last tick', tickFile(state), () => tickIn(tickFile(state)));
  return t && { ...t };
}
function tickIn(file) {
  try {
    const t = JSON.parse(readFileSync(file, 'utf8'));
    const at = Date.parse(t?.at ?? '');
    const next = Date.parse(t?.next ?? '');
    const began = Date.parse(t?.began ?? '');
    return Number.isFinite(at) ? {
      at,
      began: Number.isFinite(began) ? began : null,
      driver: t.driver === true,
      next: Number.isFinite(next) ? next : null,
      held: t.held && typeof t.held === 'object' ? t.held : null,
    } : null;
  } catch { return null; }
}
// Whether the supervisor still reads as ticking a batch: its last tick is under SILENT_MS old, or the
// next tick it recorded is not yet PASS_GRACE_MS overdue (a tick runs late, as a pass does).
export const tickLive = (tick, now = Date.now()) => tick != null
  && now < Math.max(tick.at + SILENT_MS, Number.isFinite(tick.next) ? tick.next + PASS_GRACE_MS : -Infinity);

// The repo's tick lock, in the standing batch's state (the repo's): -> { file, pid, since: epoch ms }, or
// null with none that reads. `pid` is the process that still holds it (dir-lock holds: alive, and
// not a later process reusing a dead holder's pid), else null. `since` is the time its holder wrote, else
// the file's mtime. The file is parsed once while it is unchanged (parse-cache.mjs); whether its pid
// still holds it is asked afresh each read.
export const tickLockFile = (state) => join(state, 'supervisor.tick.lock');
export function readTickLock(state) {
  const file = tickLockFile(state);
  const rec = parsedFile('tick lock', file, () => readLockFile(file));
  if (!rec) return null;
  return { file, pid: rec.pid && holds(rec.pid, rec.sinceMs) ? rec.pid : null, since: rec.heldFrom };
}
// Whether `lock` (readTickLock) has a holder for more than TICK_LOCK_TICKS intervals while the standing
// batch's tick record `tick` has not moved in that time. The interval is `everyMs`, else the one the tick
// record was written with (its next tick on from its at), else the default install's.
// -> { file, pid, since, heldMs, why, fix }, or null.
const TICK_LOCK_TICKS = 3;
export function tickLockStuck({ lock, tick = null, now = Date.now(), everyMs = null }) {
  if (!lock?.pid || !Number.isFinite(lock.since)) return null;
  const every = everyMs ?? (Number.isFinite(tick?.next) && tick.next > tick.at ? tick.next - tick.at : DEFAULT_PASS_INTERVAL_S * 1000);
  const over = TICK_LOCK_TICKS * every;
  const heldMs = now - lock.since;
  if (heldMs <= over || (tick && now - tick.at <= over)) return null;
  return {
    ...lock, heldMs,
    why: `its supervisor's tick lock ${lock.file} has been held by pid ${lock.pid} for ${mins(heldMs)} and the standing batch has not been ticked in that time, so each tick an exit wakes waits on that lock and runs no round`,
    fix: `see what pid ${lock.pid} is (ps -p ${lock.pid} -o command=): if it is not a supervisor tick, delete ${lock.file}; if it is a tick stuck mid-round, stop it (kill ${lock.pid}). The next tick then runs a round`,
  };
}

// What kept a tick from running a pass, in the item's words: -> { why, tried, fix }.
function heldWords(held, slug) {
  const log = `desk-q ${slug} supervisor`;
  if (held.by === 'config') {
    const rows = (Array.isArray(held.rows) ? held.rows : []).map(String);
    const one = rows.length === 1;
    return {
      why: `its config check refuses ${one ? 'a row' : `${rows.length || 'some'} rows`}, and no pass runs until ${one ? 'it is' : 'they are'} fixed${rows.length ? ` (${rows.join('; ')})` : ''}`,
      tried: 'it changes no config row itself',
      fix: `fix ${one ? 'that row' : 'those rows'} in the repo's desk config (/desk-setup); the next tick then runs a pass`,
    };
  }
  if (held.by === 'lock') {
    return {
      why: `a run still going (pid ${held.pid ?? '?'}) holds its lock, so each tick skips it`,
      tried: 'each tick leaves a batch alone while a run holds its lock',
      fix: `see what that run is doing: ${log}`,
    };
  }
  if (held.by === 'pass') {
    return {
      why: `its pass refuses or fails (${String(held.why ?? '').trim() || 'no reason recorded'})`,
      tried: 'each tick only starts the pass again',
      fix: `read why in the supervisor's log: ${log}`,
    };
  }
  return { why: 'each tick ends without running one', tried: 'each tick only tries again', fix: `read why in the supervisor's log: ${log}` };
}

// Every worker slot the pass ran under was taken by a running worker, so it had none to start a ticket in.
const slotsFull = (l) => {
  const cap = l?.cap?.effective == null ? NaN : Number(l.cap.effective);
  const n = Number(l?.running) || 0;
  return n > 0 && Number.isFinite(cap) && n >= cap;
};

// Whether a held ticket's [key, reason] on line `l` is a wait for a slot: held_by says slots of any
// ticket with no other hold, one no login could start included, so the pass's own list decides.
const onSlot = (l) => ([key, r]) => r === 'slots' && !!l.slots_full?.waits?.includes(key);

// The slot holders a pass recorded as NOT PROGRESSING (pass-metrics.mjs slotsFull) while it held a ticket
// on slots: [{ key, repo }].
const stuckHolders = (l) => (l?.slots_full && reasonsOf(l).some(onSlot(l)) ? l.slots_full.stuck ?? [] : []);

// A pass whose ready tickets only waited their turn, no slot holder flagged as not progressing: every slot
// it ran under was taken by the batch's own workers, or the repo's cap, the machine's or the batch's own
// number was full and every ticket it held waited on that.
const waitsItsTurn = (l) => {
  if (stuckHolders(l).length) return false;
  if (slotsFull(l)) return true;
  const held = reasonsOf(l);
  return held.length > 0 && held.every(onSlot(l));
};

// A pass with work ready that did not only wait its turn, and nothing started.
const startsNothing = (l) => ready(l) && !waitsItsTurn(l) && !(Number(l?.spawned) > 0);

// Its files are held while desk-q holds its reads (build-memo.mjs heldFile), so a screen reads them once a
// refresh, and otherwise parsed once while each is unchanged (parse-cache.mjs).
export function stallOf({ slug, batch = null, state, queue, q = null, loaded = false, now = Date.now(),
  health = heldFile(['health record', state], () => seenRecord(state)), beat = heldFile(['last beat', state, queue], () => beatSeen(state, queue)),
  tick = heldFile(['last tick', state], () => lastTick(state)),
  hold = readHold(), cap = undefined, lock = batch ? null : heldFile(['tick lock', state], () => readTickLock(state)), times = undefined } = {}) {
  const where = `${slug}${batch ? ` (batch ${batch})` : ''}`;
  const tag = `${slug}${batch ? `:${batch}` : ''}`;
  // tick-lock: the lock every woken tick waits on, still held by its holder while the standing batch goes
  // unticked. Read on the standing batch alone, whose tick record and state are the repo's.
  const stuck = !batch && loaded && tickLockStuck({ lock, tick, now });
  if (stuck) {
    return {
      key: `stalled:${slug}:tick-lock`, cause: 'tick-lock', since: stuck.since, fix: stuck.fix,
      need: `${where}: ${stuck.why}, so nothing new starts or merges in its standing batch. Desk tried nothing: it never clears a lock a live process holds. Fix: ${stuck.fix}`,
    };
  }
  // health: the oldest check holding spawns past HEALTH_HOLD_MS, in a record a pass wrote lately.
  const age = now - Date.parse(health?.at ?? '');
  const fresh = age >= 0 && age < HEALTH_FRESH_MS;
  const held = (fresh && Array.isArray(health?.holding) ? health.holding : [])
    .map((id) => ({ id, since: Date.parse(health.since?.[id] ?? '') }))
    .filter((h) => Number.isFinite(h.since) && now - h.since >= HEALTH_HOLD_MS)
    .sort((a, c) => a.since - c.since)[0];
  if (held) {
    const r = health.results?.[held.id] ?? {};
    const fix = health.fixes?.[held.id] ?? 'see the health line in desk-q';
    const heldMs = now - held.since;
    // Past HEALTH_RETELL_MS the key names the latest check-in slot at or after that mark, so the first
    // check-in past it, and each one after while it holds, is a key nobody was told (DS-1800).
    const slot = heldMs >= HEALTH_RETELL_MS ? latestSlot(times ?? repoCheckinTimes(slug), new Date(now)) : null;
    const retell = slot && slot.at.getTime() >= held.since + HEALTH_RETELL_MS ? slot.id : null;
    return {
      key: `health:${slug}:${held.id}${retell ? `:held:${retell}` : ''}`, cause: 'health', since: held.since, fix,
      need: `${where}: the ${checkName(held.id)} health check has failed since ${utc(held.since)} (${r.why ?? 'failing'}), so no new worker has started there for ${spanOf(heldMs)}. ${triedOf(r) || 'Desk tried nothing: it has no remedy for this check.'} Fix: ${fix}`,
    };
  }
  // A handed-over batch under a loaded timer whose heartbeat has stopped. Only a pass and an idle tick
  // write one, so that alone does not say the supervisor stopped: its own record of its last tick does.
  const stale = q?.supervised === true && loaded && beat && now - beat.at >= SILENT_MS && now >= stoppedAt(beat);
  const ticking = tickLive(tick, now);
  // silent: the supervisor should be ticking it and is not.
  if (stale && !ticking) {
    const last = Math.max(beat.at, tick?.at ?? -Infinity);
    const fix = `check the supervisor: desk-q ${slug} supervisor`;
    return {
      key: `stalled:${tag}:silent`, cause: 'silent', since: last, fix,
      need: `${where}: its supervisor has not ticked it since ${utc(last)} (${mins(now - last)} ago) though its timer is loaded, so nothing new starts or merges there. Desk tried nothing: the supervisor that would is the one not ticking. Fix: ${fix}`,
    };
  }
  // no-pass: the supervisor ticks it, and each tick is kept from running a pass.
  if (stale && tick.held) {
    const w = heldWords(tick.held, slug);
    return {
      key: `stalled:${tag}:no-pass`, cause: 'no-pass', since: beat.at, fix: w.fix, told: tick.held.told === true,
      need: `${where}: its supervisor ticks it, but no pass has run there since ${utc(beat.at)} (${mins(now - beat.at)} ago): ${w.why}. So nothing new starts or merges there. Desk tried nothing: ${w.tried}. Fix: ${w.fix}`,
    };
  }
  // no-start: passes run, and start nothing with work ready. A timed spawn hold stops every repo's
  // starts on purpose, so this cause is left out while its record stands: until the first pass after
  // its end removes it, and that pass starts workers again.
  if (hold) return null;
  // The passes ending at the last one that each started nothing, oldest first.
  const lines = heldFile(['no-start run', state], () => lastRun(state, 'no-start', startsNothing));
  const stuckLast = stuckHolders(lines.at(-1));
  // Nor while the last pass was held only by a machine worker cap someone set by hand: that stop is on
  // purpose too (hand-cap.mjs), unless a worker flagged as not progressing holds one of its slots. One
  // worker-cap-adjust lowered, or the memory ceiling, still reports.
  if (!stuckLast.length && handCapHold(q?.pass?.hold, cap)) return null;
  const run = lines.length ? { since: lines[0].at, lines } : null;
  const since = run ? Date.parse(run.since) : NaN;
  const lastAt = run ? Date.parse(lines.at(-1).at) : NaN;
  const running = liveBeat(beat, now) || (Number.isFinite(lastAt) && now - lastAt < LIVE_MS);
  if (run && running && Number.isFinite(since) && now - since >= NO_START_MS) {
    const d = diagnose(run, { now: new Date(now).toISOString() });
    const holds = d.holds.map((x) => `${x.key} ${x.reason}`).join('; ') || `${lines.at(-1).eligible ?? 0} eligible, no hold recorded`;
    const by = stuckLast.map((h) => `${h.key} (${h.repo})`).join(', ');
    const fix = by ? `see why ${by} ${stuckLast.length === 1 ? 'is' : 'are'} not progressing: ${[...new Set(stuckLast.map((h) => h.repo))].map((r) => `desk-q ${r}`).join(', ')}`
      : `see what holds them: desk-q ${slug}`;
    return {
      key: `stalled:${tag}:no-start`, cause: 'no-start', since, fix,
      need: `${where}: passes have started nothing since ${utc(since)} (${mins(now - since)}) with work ready on every one: ${holds}.${by ? ` Worker slots are held by ${by}, flagged NOT PROGRESSING.` : ''} Fix: ${fix}`,
    };
  }
  return null;
}

const notifiedIn = (state) => {
  try { return JSON.parse(readFileSync(join(state, 'supervisor.json'), 'utf8')).notified ?? []; } catch { return []; }
};

// Every configured repo's batches read for a stall, each key once: [{ ...stallOf, told }]. `told`: a
// health key one of that repo's own supervisors has sent (its batch's supervisor.json notified list),
// or a no-pass cause whose own push that batch's supervisor has shown (its tick record's `told`).
// A repo's timer is asked about once, and only for a batch handed to the supervisor.
export function findStalls({ now = Date.now(), queues = otherQueues({}), loadedOf = supervisorLoaded } = {}) {
  const loaded = new Map();
  const isLoaded = (slug) => (loaded.has(slug) ? loaded.get(slug) : loaded.set(slug, !!loadedOf(slug)).get(slug));
  const found = [];
  for (const o of queues) {
    if (o.error) continue;
    const { state, queue } = E.batchPaths(o.slug, o.batch);
    const st = stallOf({ slug: o.slug, batch: o.batch, state, queue, q: o.q, loaded: o.q.supervised === true && isLoaded(o.slug), now });
    if (!st || found.some((f) => f.key === st.key)) continue;
    const told = st.told === true || st.cause === 'health' && queues.some((b) => b.slug === o.slug && !b.error && notifiedIn(E.batchPaths(b.slug, b.batch).state).includes(st.key));
    found.push({ ...st, told });
  }
  return found;
}

// The stalls in `found` not yet pushed on this machine, pushed through `push(fresh) -> [keys shown]`,
// and recorded in ~/.desk-autopilot/stall-pushed.json once shown (one no notifier could show is tried
// again next run). Keys whose stall has cleared are dropped from the record, so the same cause coming
// back is told again. -> the keys shown now.
export const stallPushedFile = () => join(E.HOME, '.desk-autopilot', 'stall-pushed.json');
export function pushStalls(found, push) {
  let had = [];
  try { had = JSON.parse(readFileSync(stallPushedFile(), 'utf8')).keys ?? []; } catch { /* none recorded */ }
  const live = new Set(found.map((f) => f.key));
  const kept = had.filter((k) => live.has(k));
  const fresh = found.filter((f) => !f.told && !kept.includes(f.key));
  const shown = fresh.length ? push(fresh) ?? [] : [];
  const keys = [...kept, ...shown.filter((k) => !kept.includes(k))];
  if (keys.length !== had.length || keys.some((k) => !had.includes(k))) {
    mkdirSync(dirname(stallPushedFile()), { recursive: true });
    writeFileSync(stallPushedFile(), `${JSON.stringify({ keys }, null, 2)}\n`);
  }
  return shown;
}
