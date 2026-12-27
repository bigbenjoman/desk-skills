// Borrowing idle workers: a batch may start workers above its own number, up to its §3b cap, while
// other live batches on this computer leave machine slots unused. Off unless config §3b "Borrow idle
// workers" is `on`. Each pass reads every repo's queue and writes only its own, so nothing is saved
// between passes and turning it off takes effect on the next one.
//
// Free machine slots = the machine profile's cap (autopilot-concurrency) less the workers running in
// every queue (a quiet batch's running workers still hold memory), and, under a memory ceiling, the
// slots its running workers' weights leave room for (machineBudget). A batch takes them for its own
// number first; it borrows only what is left after each other live batch's first claim (the part of
// its own number it has not filled, as far as it has ready tickets to fill it with). Running work is
// never stopped, so a lender that comes back to a full machine waits for slots to free. Counting and
// claiming happen under one lock shared by every repo (takeSlotLocks), and a claim counts until its
// workers run, so two passes cannot take the same slot. Where the slots cannot be counted (another queue unreadable, no machine total, the lock
// not taken), a pass starts up to its own number, as it would with borrowing off, and nothing above.
import { startDue } from './base-fix.mjs';
import {
  batchConcurrency,
  describeCrash,
  readJsonOrRefuse,
  readQueueSeen,
  triageUnfinished,
} from './batch-state.mjs';
import { namedBatches } from './batches.mjs';
import * as E from './desk-env.mjs';
import {
  holds,
  pidFileMs,
} from './dir-lock.mjs';
import { whole } from './leases.mjs';
import {
  DRAIN_ROW,
  drainLimit,
} from './maintenance.mjs';
import { settleMoved } from './moved-out.mjs';
import { parsedFile } from './parse-cache.mjs';
import { latestLine } from './pass-metrics.mjs';
import {
  baseFixHolds,
  baseFixWaits,
  bootTime,
  creditAhead,
  pausedOnLimit,
  readyToStart,
  rebootReady,
  runningHere,
  startsInCloud,
  unverifiedStart,
  waitsForCredit,
} from './pass/shared.mjs';
import { attachArchive, readArchiveSeen } from './queue-store.mjs';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import {
  join,
  resolve,
} from 'node:path';
// The variable the supervisor names a pass's hard limit in, which the heartbeat's `until` comes from. From
// here, not pass/soft-deadline.mjs, for supervisor.mjs: suites run a copy of it beside linked modules.
export { PASS_LIMIT_ENV } from './pass/soft-deadline.mjs';

// A heartbeat fresher than this is a live batch: queue.mjs init, desk-q and borrowing all use it,
// desk-q and borrowing through liveBeat, which also counts a recorded next pass still to come.
export const LIVE_MS = 15 * 60 * 1000;

// Config §3b "Borrow idle workers": `on` or `off`, unset meaning off. Anything else is said and read
// as off: off is the side that changes nothing.
//   -> { on, bad: null | message }
export function borrowSetting(raw = E.configValue('borrow-idle')) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === '' || v === 'off') return { on: false, bad: null };
  if (v === 'on') return { on: true, bad: null };
  return { on: false, bad: `config §3b "${E.CONFIG_ROWS['borrow-idle'].row}" is "${raw}" — want \`on\` or \`off\`; read as off` };
}

// Config §3b "Batch priority": `normal` or `high`, unset meaning normal. A `high` batch's first claim on
// the machine's free slots comes before a `normal` batch's starts within its own number; between equals
// a freed slot goes to the repo whose last worker start is oldest. Anything else is said and read as normal.
//   -> { value: 'normal' | 'high', bad: null | message }
export function batchPriority(raw = E.configValue('batch-priority')) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'high') return { value: 'high', bad: null };
  if (v === '' || v === 'normal') return { value: 'normal', bad: null };
  return { value: 'normal', bad: `config §3b "${E.CONFIG_ROWS['batch-priority'].row}" is "${raw}" — want \`normal\` or \`high\`; read as normal` };
}
const rankOf = (p) => (p === 'high' ? 1 : 0);
// Repo `slug`'s Batch priority, `normal` where its config cannot be read.
export const repoPriority = (slug) => { try { return batchPriority(E.repoConfigValue(slug, 'batch-priority')).value; } catch { return 'normal'; } };

// The machine's worker total: the cap in the machine profile's autopilot-concurrency, or null.
export function machineCap(value = E.machineValue('autopilot-concurrency')) {
  return value ? E.concurrencyLimits(value).cap : null;
}

// The machine's memory ceiling for workers: the machine profile's memory-ceiling-gb, or null. Read as the
// lease pool reads it (leases.mjs capacities), so the budget and the leases share one ceiling.
export const machineCeiling = (value = E.machineValue('memory-ceiling-gb')) => whole(value);

// The GB one worker takes when its repo sets no weight: the ceiling shared flat over the worker cap, at
// least 1, so `cap` unweighted workers fit under the ceiling. Null with no ceiling.
export const flatShare = (ceiling, cap) => (ceiling > 0 ? Math.max(1, Math.floor(ceiling / Math.max(1, cap || 1))) : null);

// The GB each of a repo's workers counts for against the machine's memory ceiling: config §3b "Worker
// memory weight (GB)" (`raw`), a whole number from 1, at most the ceiling; unset or unreadable, the flat
// share. -> { gb, set }   gb null with no ceiling; set whether the repo's row gave it.
export function workerWeight(raw, { ceiling, cap }) {
  if (ceiling == null) return { gb: null, set: false };
  const s = String(raw ?? '').trim();
  return /^\d+$/.test(s) && Number(s) >= 1 ? { gb: Math.min(Number(s), ceiling), set: true } : { gb: flatShare(ceiling, cap), set: false };
}
// Repo `slug`'s weight row as written, or null: a config that cannot be read sets none.
export const repoWeightRaw = (slug) => { try { return E.repoConfigValue(slug, 'worker-memory'); } catch { return null; } };
// Each of `slugs`' GB per worker (workerWeight's gb), by slug; `raw` reads a repo's row by its slug.
export const repoWeights = (slugs, { ceiling, cap, raw = repoWeightRaw }) =>
  Object.fromEntries([...new Set(slugs)].map((s) => [s, workerWeight(raw(s), { ceiling, cap }).gb]));
// The GB `counts`, [slug, workers] pairs, hold with each slug's workers at `gbOf(slug)`.
export const weighedGB = (counts, gbOf) => counts.reduce((a, [slug, n]) => a + n * gbOf(slug), 0);
// How many workers of `gb` each fit in what `used` GB leaves of `ceiling`.
export const memoryRoom = (ceiling, used, gb) => Math.max(0, Math.floor((ceiling - used) / gb));

// How long past its recorded next pass a batch still counts as live: a wake-up runs late, and a pass
// takes time to write its heartbeat.
export const PASS_GRACE_MS = 10 * 60 * 1000;

// The heartbeat file pass.mjs writes for one queue file.
export const beatFile = (stateDir, queuePath) => join(stateDir, 'orchestrators', `${queuePath.replace(/[^A-Za-z0-9]/g, '-')}.json`);

// Writes one queue file's heartbeat: `at` now, `next` the pass or tick planned after (epoch ms, where
// known), and `pass` when the last pass ran: now for a pass, the earlier one carried for a supervisor's
// idle tick, which runs none (null with none recorded). `session`, the Claude Code session it runs in
// (CLAUDE_CODE_SESSION_ID), where there is one: intake.mjs admit reads it to know it runs in the session
// that runs the batch. `loop`, the session whose /loop schedules the batch's passes, where known
// (loopCarried). `tick`, the loop's tick still to come that a pass given no next time carries
// (loopTick's { at, from }, written as `tick` and `tick_pass`, the loop pass that recorded it), so a
// pass run by hand leaves `next` unset and the loop still reads armed. Advisory: a failed write is
// ignored.
export function writeBeat(stateDir, queuePath, { batch = null, next = null, pass = Date.now(), now = Date.now(), loop = null, tick = null, until = null } = {}) {
  const session = process.env.CLAUDE_CODE_SESSION_ID || null;
  const iso = (t) => (t == null ? null : new Date(t).toISOString());
  try {
    mkdirSync(join(stateDir, 'orchestrators'), { recursive: true });
    writeFileSync(beatFile(stateDir, queuePath), JSON.stringify({
      queue: queuePath, batch, pid: process.pid, at: iso(now), pass: iso(pass), ...(next == null ? {} : { next: iso(next) }),
      ...(next == null && tick != null ? { tick: iso(tick.at), tick_pass: iso(tick.from) } : {}), ...(session ? { session } : {}), ...(loop ? { loop } : {}),
      ...(until == null ? {} : { until: iso(until) }),
    }));
  } catch { /* advisory */ }
}

// The loop session a pass's heartbeat records. A pass given its next time (--next) is the loop's own,
// so its session is the loop's. One given none, as a pass run by hand is, keeps the loop's session (the
// one the last beat names as the loop's, else the one it ran in) unless the loop's next pass has gone
// by, so a pass run in another session does not move the loop there; with it gone by the loop is lost,
// and the session the pass ran in is the one to schedule the next.
//   prev: lastBeat's, or null  ->  the session, or null
export function loopCarried(prev, { next = null, session = process.env.CLAUDE_CODE_SESSION_ID || null, now = Date.now() } = {}) {
  if (next != null) return session;
  const was = prev?.loop ?? prev?.session ?? null;
  const due = dueTick(prev);
  return was && (due == null || due > now) ? was : null;
}

// The loop's tick a beat records: its next pass, else the tick a pass run by hand carried (tick).
export const dueTick = (beat) => beat?.next ?? beat?.tick ?? null;
// The pass the loop's interval runs from: the beat's own with a next pass recorded, else the loop pass
// that recorded a carried tick (tickPass), else the beat's own.
export const loopFrom = (beat) => (beat?.next == null && beat?.tick != null ? beat.tickPass ?? beat.pass : beat?.pass) ?? null;

// The loop's tick a pass given no next time carries into its heartbeat: the one the last beat records
// while it is still to come, with the loop pass it runs from, so a pass run by hand between the loop's
// passes never reads as a stall and the loop keeps its own interval. A pass given its next time (the
// loop's own) carries none.
//   prev: lastBeat's, or null  ->  { at, from } in epoch ms, or null
export function loopTick(prev, { next = null, now = Date.now() } = {}) {
  const due = dueTick(prev);
  return next == null && due != null && due > now ? { at: due, from: loopFrom(prev) } : null;
}

// A next-pass time as given on a command line: `+<seconds>` or `<seconds>` from now, or an ISO time.
//   -> epoch ms, or null for anything else
export function parseNext(word, now = Date.now()) {
  const s = String(word ?? '').trim();
  if (/^\+?\d+$/.test(s)) return now + Number(s.replace('+', '')) * 1000;
  const t = /^\d{4}-\d\d-\d\dT/.test(s) ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : null;
}

// The newest heartbeat on `queuePath`: pass.mjs (and a supervisor's idle tick) writes one per queue
// file into the state directory, so only that queue's count. `next` is the pass or tick planned after,
// where one was recorded; `pass` is when the last pass ran (`at` for a beat that does not say).
//   -> { at, next, pass, tick, tickPass, until } in epoch ms (each but at null when none), with `session` the
//      Claude Code session it was written in and `loop` the session whose /loop runs the batch (each
//      null with none), or null with no heartbeat
export function lastBeat(stateDir, queuePath) {
  const dir = join(stateDir, 'orchestrators');
  let last = null;
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    try {
      const hb = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const at = Date.parse(hb.at);
      const next = hb.next == null ? NaN : Date.parse(hb.next);
      const tick = hb.tick == null ? NaN : Date.parse(hb.tick);
      const tickPass = hb.tick_pass == null ? NaN : Date.parse(hb.tick_pass);
      const pass = 'pass' in hb ? Date.parse(hb.pass ?? '') : at;
      const until = hb.until == null ? NaN : Date.parse(hb.until);
      if (hb.queue === queuePath && Number.isFinite(at) && (last == null || at > last.at)) {
        last = { at, next: Number.isFinite(next) ? next : null, pass: Number.isFinite(pass) ? pass : null, session: typeof hb.session === 'string' ? hb.session : null,
          loop: typeof hb.loop === 'string' ? hb.loop : null, tick: Number.isFinite(tick) ? tick : null, tickPass: Number.isFinite(tickPass) ? tickPass : null,
          until: Number.isFinite(until) ? until : null };
      }
    } catch { /* a torn heartbeat is no heartbeat */ }
  }
  return last;
}
// lastBeat's answer, parsed again only once a heartbeat in the state folder changes, comes or goes
// (parse-cache.mjs). Shared by every caller: read it, never change it.
export function beatSeen(stateDir, queuePath) {
  const dir = join(stateDir, 'orchestrators');
  let names = [];
  try { names = readdirSync(dir).sort(); } catch { /* no heartbeats */ }
  return parsedFile(`heartbeat ${queuePath}`, [dir, ...names.map((n) => join(dir, n))], () => lastBeat(stateDir, queuePath));
}

// A batch is live while its last pass is fresher than LIVE_MS, or while the next pass it recorded (or
// the loop's tick a pass run by hand carried) is not yet PASS_GRACE_MS overdue: an orchestrator waiting
// longer than LIVE_MS between passes has not gone. A pass the supervisor gives a hard limit records when
// it is killed at (`until`), and reads live until then however long past LIVE_MS it runs.
// stoppedAt is when a beat stops reading live (epoch ms).
export const stoppedAt = (beat) => Math.max(beat.at + LIVE_MS, dueTick(beat) != null ? dueTick(beat) + PASS_GRACE_MS : -Infinity,
  Number.isFinite(beat.until) ? beat.until : -Infinity);
export const liveBeat = (beat, now = Date.now()) => beat != null && now < stoppedAt(beat);
// Whether queue `q`'s last pass found the batch idle (pass.mjs `idle_at`): a session ends its loop then,
// though that pass's beat still reads live for LIVE_MS.
export const idlePass = (q) => q?.pass?.idle_at != null && q.pass.idle_at === q.pass.at;

// The state directory of `slug`'s standing batch, or of its named `batch`, under `stateRoot`.
const batchStateDir = (stateRoot, slug, batch) => join(stateRoot, slug, ...(batch ? [E.BATCHES_DIR, batch] : []));

// Whether otherQueues() entry `o` has an orchestrator with a live beat.
export const queueLive = (o, { now = Date.now(), stateRoot = join(E.HOME, '.desk-autopilot') } = {}) =>
  liveBeat(lastBeat(batchStateDir(stateRoot, o.slug, o.batch), o.path), now);

// Every batch's queue under $DESK_HOME/repos but `self`, read and never written: each repo's standing
// batch, then its named batches (this repo's own included), in slug order. Each is
// { slug, batch, path, q } or { slug, batch, path, error } for one that cannot be read or is not a
// queue, `batch` null for a standing batch. `seen`: each queue is the one readQueueSeen keeps, parsed
// again only once it changes, for a caller that only reads them; its `q` is then shared, never changed.
/** @param {{ self?: string, home?: string, seen?: boolean }} [opts] */
export function otherQueues({ self, home = E.deskHome(), seen = false } = {}) {
  const raw = (path) => settleMoved(path, readJsonOrRefuse(path, 'restore it, or start a new batch there'));
  const read = (path) => (seen ? readQueueSeen(path, (p) => attachArchive(raw(p), p, readArchiveSeen)) : raw(path));
  const dir = join(home, 'repos');
  const out = [];
  for (const slug of existsSync(dir) ? readdirSync(dir).sort() : []) {
    const batches = [[null, join(dir, slug, 'queue.json')], ...namedBatches(join(dir, slug)).map((b) => [b, join(dir, slug, E.BATCHES_DIR, b, 'queue.json')])];
    for (const [batch, path] of batches) {
      if ((self && resolve(path) === resolve(self)) || !existsSync(path)) continue;
      try {
        const q = read(path);
        if (q == null || typeof q !== 'object' || Array.isArray(q)) throw new Error(`${path} is not a queue (it holds ${Array.isArray(q) ? 'a list' : String(q)}): restore it, or start a new batch there`);
        out.push({ slug, batch, path, q });
      } catch (e) { out.push({ slug, batch, path, error: describeCrash(e) }); }
    }
  }
  return out;
}

// The tickets running in repo `slug` across its live batches (an orchestrator's beat is live), in a cloud
// session or here: what a hold on "<repo> has <N> running" reads (queue.mjs hold --until, hold-until.mjs).
// A batch that cannot be read counts none, so the hold waits rather than lifting early.
export function liveRunning(slug, { queues = otherQueues({}), now = Date.now(), stateRoot } = {}) {
  return queues.filter((o) => o.slug === slug && !o.error && queueLive(o, { now, stateRoot }))
    .reduce((n, o) => n + Object.values(o.q.tickets ?? {}).filter((t) => t?.state === 'running').length, 0);
}

// The workers a queue has running here: its running tickets but those in a cloud session, which hold
// nothing on this computer, and its base conflict fix while one runs (baseFixHolds). `unstarted` holds the keys of those
// whose start never came up (never-started.mjs), which hold no worker: its withUnstarted puts it
// on each otherQueues entry.
// A batch's live slot claim (claimSlots) counts as running too: the slots its pass counted under the
// machine-wide lock and is still starting, so a pass that counts while it starts them sees them taken.
// `claim: false` leaves it out, for the batch's own count of what it runs.
export const runningIn = (q, unstarted = null, { claim = true } = {}) => {
  const n = Object.values(q.tickets ?? {}).filter((t) => runningHere(t) && !unstarted?.has(t.key)).length + (baseFixHolds(q.base_fix) ? 1 : 0);
  return claim && claimLive(q.slot_claim) ? Math.max(n, Math.floor(Number(q.slot_claim.floor) || 0)) : n;
};
// Those of runningIn's workers that keep their slot but do no work now: paused at a usage limit, or a
// base conflict fix stopped for the maintenance window. They put no load on the computer.
export const pausedIn = (q) => Object.values(q.tickets ?? {}).filter(pausedOnLimit).length + (baseFixPaused(q.base_fix) ? 1 : 0);
export const baseFixPaused = (bf) => baseFixHolds(bf) && (bf.resume === 'maintenance' || !!bf.usage_paused);

// A pass's claim on the slots it counted, kept on its batch's queue as `slot_claim`: { pid, at, floor },
// `floor` being the batch's running count once every slot it claimed has started. It holds while the
// pass that wrote it runs (a pid reused since `at` is not it) and for at most SLOT_CLAIM_MAX_MS, so a
// pass that died before clearing it holds nothing and nothing needs clearing by hand.
export const SLOT_CLAIM_MAX_MS = 3 * 60 * 60 * 1000;
export function claimLive(c, now = Date.now()) {
  if (!c || typeof c !== 'object') return false;
  const at = Date.parse(c.at);
  const pid = Number(c.pid);
  return Number.isFinite(at) && now - at < SLOT_CLAIM_MAX_MS && Number.isInteger(pid) && pid > 0 && holds(pid, at);
}

// The machine-wide worker budget, borrowing on or off: the machine profile's cap is a hard limit on
// the workers running in every repo together, so a pass starts at most the cap less every queue's
// running workers. A queue that cannot be read counts at its repo's own §3b cap, the most it could
// be running. With no machine total there is no budget and each repo uses its own rows. Where the
// profile also sets a memory ceiling, the running workers' weights (each its repo's config §3b "Worker
// memory weight (GB)", the flat share where unset) must leave room under it for one of this repo's.
//   running   this batch's running workers
//   wanted    the slots this pass would otherwise fill
//   queues    otherQueues()
//   profiled  whether there is a machine profile, and capOf a repo's §3b cap by its slug: each read
//             from the config unless given
//   ceiling   the machine's memory ceiling (machineCeiling), or null: with one, each running worker
//             counts its repo's weight against it as well as one against the cap, and both must hold
//   weight    this repo's workerWeight; weightOf another repo's GB per worker by its slug
//   sideOf    another repo's running blind audits, shadow reviews and claimed runs by its slug, which belong to no
//             batch's queue: counted once per repo (none where `running` covers it, `slug` this repo's,
//             or where a queue of it cannot be read and its cap already stands for all it runs)
// -> { room, line }   room is Infinity with no machine total
export const repoCap = (slug) => E.concurrencyLimits(E.repoConfigValue(slug, 'concurrency')).cap;
export function machineBudget({ running, wanted = 0, machine = machineCap(), queues = [], profiled, capOf = repoCap, ceiling = null, weight = null, weightOf = null, sideOf = () => 0, slug = null }) {
  if (machine == null) {
    const why = (profiled ?? E.machineProfile() != null) ? 'the machine profile has no autopilot-concurrency' : 'no machine profile';
    return { room: Infinity, line: `machine budget: none — ${why}, so this repo uses its own §3b rows` };
  }
  const weighed = ceiling != null && weight?.gb != null;
  const each = (slug) => (weightOf ? weightOf(slug) : null) ?? flatShare(ceiling, machine);
  const counts = [];
  let why = '';
  for (const o of queues) {
    const n = o.error ? capOf(o.slug) : runningIn(o.q, o.unstarted);
    if (o.error) why += `; ${queueName(o)}'s queue cannot be read (${o.error}), so it counts at its cap of ${workers(n)}`;
    counts.push([o.slug, n]);
  }
  for (const s of new Set(queues.map((o) => o.slug))) {
    if (s === slug || queues.some((o) => o.slug === s && o.error)) continue;
    const n = sideOf(s) ?? 0;
    if (n > 0) counts.push([s, n]);
  }
  const all =running + counts.reduce((a, [, n]) => a + n, 0);
  const used = weighed ? running * weight.gb + weighedGB(counts, each) : 0;
  const byCount = Math.max(0, machine - all);
  const byMemory = weighed ? memoryRoom(ceiling, used, weight.gb) : Infinity;
  const room = Math.min(byCount, byMemory);
  const gbPart = weighed ? `, ${used}G of the ${ceiling}G memory ceiling by worker weight (this repo's ${weight.gb}G each${weight.set ? '' : ', the flat share'})` : '';
  const head = `machine budget: ${all} of the machine's ${machine} worker(s) running across every repo${gbPart}${why}`;
  const full = byMemory < byCount ? `the memory ceiling has no room for another ${weight.gb}G worker` : 'the machine is at its cap';
  const tail = room === 0 && wanted > 0 ? `: ${full}, so nothing starts this pass`
    : room < wanted ? `: starting at most ${room}` : '';
  return { room, line: head + tail, all };
}

// The machine budget line once the pass has spawned: it was counted before the spawns, so it adds the
// running count after them, the same count the borrowing line (borrowedLine) and desk-q show (#1747 18:44).
//   all       machineBudget's count of running workers before the spawns, or null with no machine total
//   spawned   this pass's new local workers
export function machineSpawnedLine(line, { all, spawned }) {
  if (all == null || !(spawned > 0)) return line;
  return `${line}; ${all + spawned} running after this pass started ${workers(spawned)}`;
}

// A ticket another batch could start now on a local slot: one its own pass's spawn eligibility admits by
// its record (pass/shared.mjs readyToStart: triaged, so not held, no question open, no blocker cycle),
// not one that starts in a cloud session, which takes none of these slots, not one that batch's last
// pass held on a running ticket's files (`held`, its metrics line's held_by), which waits for that ticket
// to finish, and not one stopped for a planned reboot that its own pass still holds
// (pass/eligibility.mjs rebootWaits, pass/shared.mjs rebootReady): until the restart or its repo's
// drain limit it starts nothing. Nor one whose last triage did not finish (pass/shared.mjs
// unverifiedStart), or that waits, new or not, for its subscription's used-up credit (waitsForCredit),
// which otherBatches leaves out.
//   held     that batch's last metrics line's held_by, { <key>: <cause> }
//   reboot   { bootMs, drainMins, now } as that repo's pass reads them
const rebootWaiting = (t, reboot) => t.resume === 'reboot' && !!rebootReady(t, { ...reboot, drainRow: DRAIN_ROW }).wait;
const isReady = (t, held, reboot) => readyToStart(t) && !startsInCloud(t) && held?.[t.key] !== 'collision' && !rebootWaiting(t, reboot);
// The causes of a pass's hold on every spawn (pass/report.mjs holdOf) that a free slot or memory lifts:
// a batch held by any other (a budget, a grant, its base, the test lock) cannot take the slots it claims.
export const CAP_HOLDS = new Set(['harm', 'memory', 'machine', 'load', 'pressure', 'repo-cap']);
const startsNothing = (q) => { const h = q.pass?.hold; return !!h && typeof h === 'object' && !CAP_HOLDS.has(h.cause); };
// A base conflict or failing-check fix the pass will start (base-fix.mjs startDue) is ready work for the
// batch like a ticket, and the one its other tickets wait behind. Without it a batch whose every ticket
// waits on its base counts 0 ready, keeps no slot, and its fix loses each pass to the batches that do.
// One past its failed starts is the person's and wants no slot. A batch held on its base (cause base)
// starts nothing else, but still starts the fix that clears that hold, so the fix counts through it.
// So does one waiting to resume, or to start, on used-up credit, once the reset it records has passed.
const baseFixDue = (q, now) => {
  const due = baseFixWaits(q.base_fix) ? q.base_fix : startDue(q.base_fix) ? q.base_fix.start : null;
  return due && !creditAhead(due.usage_paused, now) && (!startsNothing(q) || q.pass.hold.cause === 'base') ? 1 : 0;
};

export const batchLabel = (b) => (b == null ? 'the standing batch' : `batch ${b}`);

// Deals `free` of a repo's §3b cap slots one at a time among `claims` ({ want, got, running, last,
// batch, self, urgent }), first to a claim with `urgent` tickets (unblocking desk's own health) not yet
// dealt for, then each to the open claim running the fewest with what it has been dealt; ties go to the
// oldest last start (none first), then a named batch before the standing one, then this batch. Adds to
// each claim's `got`.
function dealSlots(free, claims) {
  const urgentLeft = (c) => ((c.urgent ?? 0) > c.got ? 1 : 0);
  const before = (a, b) => urgentLeft(b) - urgentLeft(a) || (a.running + a.got) - (b.running + b.got) || startedAt(a.last) - startedAt(b.last)
    || (a.batch == null) - (b.batch == null) || (b.self ? 1 : 0) - (a.self ? 1 : 0);
  for (let n = 0; n < free; n++) {
    const open = claims.filter((c) => c.got < c.want);
    if (!open.length) break;
    open.sort(before)[0].got += 1;
  }
}

// The repo's §3b cap is shared by its batches: a pass starts at most the cap less every batch's
// running workers, less the slots kept for the others. The free slots are dealt one at a time among
// this batch and each live batch with ready work below its own number, each to the one running the
// fewest, so a batch with nothing running keeps one slot while there are slots for every such batch.
// Ties go to the batch whose last worker start is oldest (one with none first), so over successive
// passes the slots rotate and no batch starves; then a named batch before the standing one, then this
// batch. A batch that cannot be read counts at the cap.
//   batch     this batch's name, null for the standing batch
//   running   this batch's running workers
//   wanted    the slots this pass would otherwise fill
//   last      when this batch last started a worker (its queue's last_start), or null
//   urgent    this batch's tickets ready to start that unblock desk's own health, dealt to first
//   batches   otherBatches() of this repo
// -> { room, line }   room is Infinity, and line null, with no other batch live or running
export function repoBudget({ batch = null, running, wanted = 0, last = null, urgent = 0, cap, batches = [] }) {
  const shown = batches.filter((o) => o.error || o.live || o.running > 0);
  if (!shown.length) return { room: Infinity, line: null };
  let all = running;
  const each = [`${batchLabel(batch)} (this pass) ${running}`];
  const self = { self: true, batch, running, want: Math.max(0, wanted), last, urgent, got: 0 };
  const claims = [self];
  for (const o of shown) {
    if (o.error) {
      all += cap;
      each.push(`${batchLabel(o.batch)} unreadable (${o.error}), counted at the cap`);
      continue;
    }
    all += o.running;
    each.push(`${batchLabel(o.batch)} ${o.running}`);
    if (!o.live || o.share <= 0) continue;
    const want = Math.min(o.ready, Math.max(0, o.share - o.running));
    if (want > 0) claims.push({ ...o, want, got: 0 });
  }
  dealSlots(Math.max(0, cap - all), claims);
  const room = self.got;
  const kept = claims.filter((c) => !c.self && c.got > 0)
    .map((c) => `${c.got} kept for ${batchLabel(c.batch)}, which has ${c.ready} ready and ${c.running} running`);
  const head = `repo workers: ${all} of the §3b cap of ${cap} running — ${each.join(', ')}`;
  const held = kept.length ? `; ${kept.join('; ')}` : '';
  const tail = room === 0 && wanted > 0 ? ': nothing starts this pass' : room < wanted ? `: starting at most ${room}` : '';
  return { room, line: head + held + tail };
}

// What borrowing needs from each other queue: { slug, batch, live, running, ready, share, cap, repoSide,
// last, priority }, or { slug, batch, error }. `cap` is its repo's §3b cap, which all that repo's batches
// share, and `repoSide` the repo's running blind audits and shadow reviews, which belong to no batch's
// queue but which its own pass counts against that cap (pass/eligibility.mjs decideSlots). They are
// counted by `sideOf(slug)`, which pass.mjs gives (levers-audit.mjs and shadow-review.mjs import too
// much to import here without a cycle); without one they count as none. `priority` is its repo's Batch priority (repoPriority). `bootMs` is when
// this computer last started (DESK_BOOT_TIME stands in for it, as in pass.mjs).
// `urgentOf(stateDir, ticket)` (pass/budget.mjs deskTierIn) says whether a ready ticket unblocks desk's own
// health: their count is `urgent`, which repoBudget deals to first.
/** @param {{ self?: string, now?: number, home?: string, stateRoot?: string, queues?: any[], bootMs?: number, sideOf?: (slug: string) => number, urgentOf?: (stateDir: string, ticket: any) => boolean }} [opts] */
export function otherBatches({ self, now = Date.now(), home = E.deskHome(), stateRoot = join(E.HOME, '.desk-autopilot'), queues = otherQueues({ self, home }),
  bootMs = bootTime(process.env.DESK_BOOT_TIME, Date.now(), uptime()), sideOf = () => 0, urgentOf = () => false } = {}) {
  return queues.map(({ slug, batch = null, path, q, error, unstarted }) => {
    if (error) return { slug, batch, error };
    const tickets = Object.values(q.tickets ?? {});
    const dir = batchStateDir(stateRoot, slug, batch);
    const held = latestLine(dir)?.held_by;
    // Its repo's own drain limit, read only when one of its tickets stopped for a reboot.
    const drainMins = () => { try { return drainLimit(E.repoConfigValue(slug, 'maintenance-drain')).minutes; } catch { return drainLimit(null).minutes; } };
    let reboot = null;
    const ready = (t) => isReady(t, held, t.resume === 'reboot' ? (reboot ??= { bootMs, drainMins: drainMins(), now }) : null)
      && !waitsForCredit(t, now) && !unverifiedStart(t, (k) => triageUnfinished(dir, k));
    const limits = E.concurrencyLimits(E.repoConfigValue(slug, 'concurrency'));
    // An idle batch runs no pass until something changes, so nothing it holds ready starts: it keeps no slot.
    const idle = idlePass(q);
    return {
      slug,
      batch,
      live: queueLive({ slug, batch, path }, { now, stateRoot }),
      running: runningIn(q, unstarted),
      ready: idle ? 0 : (startsNothing(q) ? 0 : tickets.filter(ready).length) + baseFixDue(q, now),
      urgent: idle || startsNothing(q) ? 0 : tickets.filter((t) => ready(t) && urgentOf(dir, t)).length,
      share: batchConcurrency(q, limits).n,
      cap: limits.cap,
      repoSide: sideOf(slug),
      last: q.last_start ?? null,
      priority: repoPriority(slug),
    };
  });
}

const repoName = (slug) => slug.replace('__', '/');
const queueName = (o) => (o.batch ? `${repoName(o.slug)} batch ${o.batch}` : repoName(o.slug));
const workers = (n) => `${n} worker${n === 1 ? '' : 's'}`;

// How many workers this pass may start, and the report line that says why.
//   on        borrowing is on
//   share     the batch's own number (batchConcurrency)
//   cap       this repo's §3b cap
//   running   this batch's running workers
//   wanted    tickets this pass could start
//   others    otherBatches(), counted under the lock
//   machine   the machine's worker total (machineCap), or null
//   memory    { avail, start }: nothing starts, borrowed or not, below the spawn gate
//   held      any other reason nothing starts this pass, or null
//   lock      null when the lock was taken, else why it was not
//   elsewhere this repo's other workers on the machine that `running` leaves out: the batch's base
//             conflict fix and the repo's audits and shadow reviews, as machineBudget counts them
// The machine's count, as every borrowing line words it.
const machineCount = (machine, running, claimed) => `machine ${machine}: ${running} running, ${claimed} claimed by other batches`;

//   priority  this repo's Batch priority (batchPriority's value)
//   slug      this repo's slug, so a claim from one of its other batches counts this batch's workers
//             against the §3b cap they share; null where it is not known
//   last      when this batch last started a worker (its queue's last_start), or null for never
//   roomCap   the machine's room by memory too (machineBudget's and the memory reservations'), Infinity for none
// -> { slots, own, borrow, line, count, yielded, priorityRoom, priorityLine, firstBy, next }   line is null when
//    there is nothing to say; priorityRoom, priorityLine and firstBy are set only behind a claim that goes
//    first; next names the repo the next free machine slot is held for
//
// Another live batch below its own number with ready tickets has first claim on the free slots: while
// any such claim is open this batch borrows nothing, a handoff's next session above its own number
// included, so a slot that frees goes to that batch. A claim from a batch of higher Batch
// priority comes before this batch's own number too, and so does one of equal priority from another
// repo whose last worker start is older than this batch's (none oldest): whichever repo's pass runs
// first after a worker exits, the slot is held for the repo that has waited longest, and once it
// starts, its start is the newest and the next slot goes to the other. A sibling batch of
// this repo is left to repoBudget, which deals the repo's §3b cap the same way.
export function borrowPlan({ on, share, cap, running, wanted, others = [], machine, memory = null, held = null, lock = null, priority = 'normal', elsewhere = 0, slug = null, last = null, roomCap = Infinity }) {
  const base = Math.max(0, share - running);
  const lowMemory = !!memory && memory.start > 0 && memory.avail < memory.start;
  if (held || lowMemory) {
    const why = lowMemory ? `available memory ${memory.avail.toFixed(1)}G is under the ${memory.start}G spawn gate` : held;
    return { slots: 0, own: 0, borrow: 0, line: on ? `borrowing: nothing starts, borrowed or not: ${why}` : null };
  }
  // A worker count of 0 is a pause, which borrowing must not undo.
  if (share <= 0) return { slots: base, own: base, borrow: 0, line: null };
  const bad = others.filter((o) => o.error);
  const counted = !bad.length && machine != null && !lock;
  // Every other batch's workers, and each other repo's audits and shadow reviews once (this repo's are
  // in `elsewhere`), as machineBudget counts them.
  const sides = [...new Map(others.filter((o) => o.slug !== slug).map((o) => [o.slug, o.repoSide ?? 0])).values()];
  const runningAll = running + elsewhere + (counted ? others.reduce((n, o) => n + o.running, 0) + sides.reduce((a, n) => a + n, 0) : 0);
  // A turn is a repo's: its last start is the newest across every batch of it, idle ones included, and
  // this repo's takes in this batch's own. Each claim carries its repo's, so a repo running two batches
  // cannot put the older one's stamp ahead of a repo that has waited longer.
  const repoLast = new Map();
  for (const [s, l] of [[slug, last], ...others.filter((o) => !o.error).map((o) => [o.slug, o.last ?? null])]) {
    if (!repoLast.has(s) || startedAt(l) > startedAt(repoLast.get(s))) repoLast.set(s, l);
  }
  const mine = repoLast.get(slug) ?? null;
  // The other live batches' first claims, a higher Batch priority first, then the oldest last start.
  const claims = repoCapped(counted ? others : [], { slug, running: running + elsewhere })
    .filter((o) => o.claim > 0).map((o) => ({ ...o, last: repoLast.get(o.slug) ?? null }))
    .sort((a, b) => rankOf(b.priority) - rankOf(a.priority) || startedAt(a.last) - startedAt(b.last));
  const claimed = claims.reduce((n, o) => n + o.claim, 0);
  const higher = (o) => rankOf(o.priority) > rankOf(priority);
  const older = (o) => o.slug !== slug && rankOf(o.priority) === rankOf(priority) && startedAt(o.last) < startedAt(mine);
  const ahead = claims.filter((o) => higher(o) || older(o));
  const aheadN = ahead.reduce((n, o) => n + o.claim, 0);
  // The machine's room by worker count, and by memory where `roomCap` (machineBudget's and the memory
  // reservations' room) is smaller, so a slot the memory ceiling frees is held in the same turn.
  const byMemory = roomCap < machine - runningAll;
  const room = Math.max(0, Math.min(machine - runningAll, roomCap));
  // Which repo the next free machine slot is held for, said wherever the machine budget leaves a pass
  // waiting (decideSlots adds it to the machine budget line): none where the claims cannot be counted.
  const next = !counted ? `the next free machine slot is held for no repo in turn: ${bad.length ? `another repo's queue cannot be read (${bad.map((o) => o.error).join('; ')})` : machine == null ? 'there is no machine total' : lock}, so the waiting repos cannot be counted`
    : ahead.length ? `the next free machine slot is held for ${queueName(ahead[0])} (${higher(ahead[0]) ? 'Batch priority high' : ahead[0].last ? `last started ${shortTime(ahead[0].last)}` : 'never started one'})`
      : `the next free machine slot is held for this batch${slug ? ` (${repoName(slug)})` : ''}`;
  const count = counted ? machineCount(machine, runningAll, claimed) : null;
  const want = Math.min(base, wanted);
  // Its own number, less what a claim that goes first takes of the free slots.
  const own = Math.min(want, Math.max(0, room - aheadN));
  const firstWord = ahead.some(higher) ? 'batch priority: ' : 'machine slots: ';
  const aheadLine = (lead) => `${lead}starting ${own} of the ${want} the batch's own number of ${share} leaves room for: ${goFirst(ahead, room - own, mine)}, and the rest start once ${ahead.length === 1 ? 'it has' : 'they have'} (${count})`;
  // With nothing going first and the machine short of its own number, the next slot to free is this
  // batch's: said, with the batches that wait behind it, so every waiting repo's pass names the one.
  const behind = claims.filter((o) => o.slug !== slug);
  const heldHere = `the next to free is held for this batch${mine ? `, last started ${shortTime(mine)}` : ', which has never started one'}${behind.length ? `, before ${claimNames(behind, mine)}` : ''}`;
  const fullLine = (lead) => `${lead}starting ${own} of the ${want} the batch's own number of ${share} leaves room for: the ${byMemory ? "machine's memory ceiling is full" : 'machine is full'} (${count}), and ${heldHere}`;
  // How much of its own number the machine has room for that a higher-priority claim takes.
  const yielded = (n) => Math.max(0, Math.min(n, room) - Math.min(n, Math.max(0, room - aheadN)));
  // What a higher-priority claim leaves of the free machine slots for every worker this batch starts,
  // an audit or a base worker as well as a ticket (decideSlots, pass.mjs), and the line saying why
  // none is left; null with no such claim.
  // `firstBy` says why: a higher Batch priority (`priority`), or an equal one's older last start (`turn`).
  const ranked = ahead.length ? { priorityRoom: Math.max(0, room - aheadN), priorityLine: `${firstWord}${goFirst(ahead, room, mine)} (${count})`,
    firstBy: ahead.some(higher) ? 'priority' : 'turn', next } : { next };
  if (!on) {
    if (!ahead.length) {
      // Waiting on the machine budget with nothing ahead: the line says the next slot is this batch's.
      const line = counted && own < want ? fullLine('machine slots: ') : null;
      return { slots: base, own: base, borrow: 0, line, next, ...(line ? { count, machine, runningAll, claimed } : {}) };
    }
    // With no ticket to start (want 0) the slots are still capped, so an audit or a base worker the
    // pass adds to them does not take a slot the claim that goes first has.
    const left = Math.min(base, Math.max(0, room - aheadN));
    if (own >= want) return { slots: left, own: left, borrow: 0, line: null, yielded: yielded(base), ...ranked };
    return { slots: own, own, borrow: 0, line: aheadLine(firstWord), count, machine, runningAll, claimed, yielded: yielded(base), ...ranked };
  }
  // The slots cannot be counted: up to its own number, as with borrowing off, and nothing above.
  const uncounted = (why) => ({ slots: base, own: base, borrow: 0, next, line: `borrowing: ${why}, so the free slots cannot be counted: starting up to the batch's own number of ${share} and nothing above it` });
  if (bad.length) return uncounted(`another repo's queue cannot be read (${bad.map((o) => o.error).join('; ')})`);
  if (machine == null) return uncounted('the machine profile has no autopilot-concurrency, so there is no machine total');
  if (lock) return uncounted(lock);

  // Its own number first, as far as the machine has room; then borrowing, only once no other batch has
  // a claim open.
  const borrow = own < base || claimed > 0 ? 0 : Math.max(0, Math.min(cap - Math.max(running, share), room - own, wanted - own));
  const plan = (line) => ({ slots: own + borrow, own, borrow, line, count, machine, runningAll, claimed, yielded: yielded(want), ...ranked });
  if (own < want) {
    if (ahead.length) return plan(aheadLine('borrowing: '));
    return plan(fullLine('borrowing: '));
  }
  if (borrow > 0) return plan(null);
  const above = Math.max(0, running - share);
  const where = above ? `${above} above the batch's own number of ${share}, starting nothing new`
    : `at ${running + own} of the batch's own number of ${share}, starting nothing above it`;
  if (wanted <= own) return plan(above ? `borrowing: ${where}: nothing more is ready` : null);
  if (running + own >= cap) return plan(`borrowing: ${where}: it is at its §3b cap of ${cap}`);
  if (claims.length) return plan(`borrowing: ${where}: ${goFirst(claims, room - own)}, so nothing is borrowed until ${claims.length === 1 ? 'it has' : 'they have'} started them (${count})`);
  return plan(`borrowing: ${where}: no free machine slot (${count})`);
}

// The other live batches' first claims, each `min(share - running, ready)` and no more than its repo's
// §3b cap lets it start: that cap is shared by all the repo's batches, so their claims together take
// at most the cap less every worker the repo's batches run and its audits and shadow reviews (this
// batch's too, where `slug` is its repo).
// The room is dealt as repoBudget deals it (dealSlots). A batch with no `cap` is not capped.
//   others    otherBatches(), every one readable
//   slug      this repo's slug, or null; running this batch's workers in that repo
function repoCapped(others, { slug, running }) {
  const claims = others.filter((o) => o.live).map((o) => ({ ...o, claim: Math.min(Math.max(0, o.share - o.running), o.ready) }));
  for (const repo of new Set(claims.filter((o) => o.cap != null).map((o) => o.slug))) {
    const mine = claims.filter((o) => o.slug === repo);
    // This batch's `running` already holds its repo's audits and shadow reviews (`elsewhere`).
    const used = others.filter((p) => p.slug === repo).reduce((n, p) => n + p.running, 0) + (repo === slug ? running : mine[0].repoSide ?? 0);
    const dealt = mine.map((o) => ({ ...o, want: o.claim, got: 0 }));
    dealSlots(Math.max(0, mine[0].cap - used), dealt);
    mine.forEach((o, i) => { o.claim = dealt[i].got; });
  }
  return claims;
}

// When a batch last started a worker, as epoch ms: never (null) is the oldest.
const startedAt = (last) => (last ? Date.parse(last) || 0 : -Infinity);
// A last start as the lines give it, to the minute in UTC.
const shortTime = (last) => (Number.isFinite(Date.parse(last)) ? `${new Date(Date.parse(last)).toISOString().slice(0, 16)}Z` : String(last));
// Each claim named with what it waits with; where `last` (this batch's last start) is given, a claim
// started earlier says when, the reason its slot comes first.
const claimNames = (claims, last) => claims.map((o) => {
  const when = last !== undefined && startedAt(o.last) < startedAt(last) ? (o.last ? `, last started ${shortTime(o.last)}` : ', never started one') : '';
  return `${queueName(o)} (${o.ready} ready, ${o.running} of its own ${o.share} running${o.priority === 'high' ? ', Batch priority high' : ''}${when})`;
}).join(', then ');
// Which batches the free slots go to first, and why: each below its own number with ready tickets, a
// higher Batch priority first, then the oldest last start. `free` is how many the machine has now; with
// none, the next to free.
const goFirst = (claims, free, last) => {
  const who = claimNames(claims, last);
  return `${free > 0 ? `the ${free === 1 ? 'free slot goes' : `${free} free slots go`} first to` : 'no free machine slot, and the next to free goes first to'} ${who}, below ${claims.length === 1 ? 'its own number' : 'their own numbers'} with ready tickets`;
};

// The report line once the pass has spawned: how many of its new workers were borrowed. `lockHeld` is
// how many tickets the pass's lock-queue gate held: with borrowed slots left unused, the line names it.
export function borrowedLine(plan, { share, running, spawned, lockHeld = 0 }) {
  // The machine's running count after this pass's spawns, as desk-q then shows it: the plan's was
  // counted before them, so a plan line naming it takes the count after them too.
  const count = plan.count != null ? machineCount(plan.machine, plan.runningAll + spawned, plan.claimed) : null;
  if (plan.line != null) return count != null && spawned > 0 ? plan.line.replace(plan.count, count) : plan.line;
  if (!plan.borrow) return plan.line;
  const borrowed = Math.max(0, spawned - plan.own);
  const total = Math.max(0, running + spawned - share);
  const gate = lockHeld > 0 ? `: the lock gate held ${lockHeld}` : '';
  if (!borrowed) return `borrowing: ${plan.borrow} may be borrowed, none started${gate} (${count})`;
  const unused = borrowed < plan.borrow && gate ? `, ${plan.borrow - borrowed} left unused${gate}` : '';
  return `borrowing: ${workers(borrowed)} borrowed this pass, so the batch runs ${running + spawned}: its own ${share} + ${total} borrowed${unused} (${count})`;
}

// The locks a pass counts its slots under (takeSlotLocks): its repo's own, then the machine-wide one.
// The repo's is held as long as the pass starts workers, as its batches share the repo's §3b cap, its
// file budget and its cloud sessions, which are counted from tickets recorded running. The machine-wide
// one is held only while the pass counts and claims: claimSlots records the slots it may still start on
// its queue (`slot_claim`, which runningIn counts) and lets it go, so a pass whose starts are slow (a
// worktree setup, a preflight, a loaded computer) never holds another repo's pass off for their length.
// Taken in that order by every pass, so no two passes each wait on the other.
//   slug     the repo's slug; null takes the machine-wide lock alone, as before
//   -> { ok: true, machineHeld(), claimSlots(…), release(), drop() } | { ok: false, why }
//      claimSlots({ n, running, write, dry })  records the claim of `n` more slots over the batch's
//                         `running` (runningIn with claim: false) on its queue, by `write(args)`, a
//                         queue.mjs command written at once -> { ok, out }, then lets the machine-wide
//                         lock go. With none to claim, or in a dry run, it writes nothing; a write
//                         refused, or an `n` that is not a count, keeps the lock held as before.
//                         -> whether it let the lock go
//      release()          clears the claim and lets both locks go, once; drop() lets them go and leaves
//                         the claim, which its pid's exit ends (for process 'exit', which must not write)
export const repoLockName = (slug) => `desk-borrow-${String(slug).replace(/[^A-Za-z0-9._-]/g, '_')}.lock.d`;
export async function takeSlotLocks({ slug = null, dir = E.lockDir(), waitMs = 120000, pollMs = 250, pid = process.pid } = {}) {
  const until = Date.now() + waitMs;
  const repo = slug ? await takeBorrowLock({ dir, name: repoLockName(slug), waitMs, pollMs, pid }) : { ok: true, release: () => {} };
  if (!repo.ok) return { ok: false, why: String(repo.why).replace('the borrow lock is held', "the repo's borrow lock is held") };
  const machine = await takeBorrowLock({ dir, waitMs: Math.max(0, until - Date.now()), pollMs, pid, what: slug ? () => {
    const batch = E.batchName();
    return `${repoName(String(slug))}'s pass (${batch ? `batch ${batch}` : 'the standing batch'}), holding it since ${new Date().toISOString()}`;
  } : null });
  if (!machine.ok) { repo.release(); return { ok: false, why: machine.why }; }
  let machineHeld = true, clear = null, done = false;
  const letGo = () => { if (machineHeld) { machineHeld = false; machine.release(); } };
  const drop = () => { if (done) return; done = true; letGo(); repo.release(); };
  return {
    ok: true,
    machineHeld: () => machineHeld,
    claimSlots({ n, running = 0, write, dry = false }) {
      if (!machineHeld || done || !Number.isInteger(n) || n < 0) return false;
      if (n > 0 && !dry) {
        const claim = { pid, at: new Date().toISOString(), floor: running + n };
        let r;
        try { r = write(['set-batch', `slot_claim=${JSON.stringify(claim)}`]); } catch { return false; }
        if (!r?.ok) return false;
        clear = () => write(['set-batch', 'slot_claim=null']);
      }
      letGo();
      return true;
    },
    release() {
      if (done) return;
      try { clear?.(); } catch { /* its pid's exit ends it */ } finally { drop(); }
    },
    drop,
  };
}

// One lock shared by every repo, around counting the free slots and starting workers into them: a
// directory under DESK_LOCK_DIR, because creating one is atomic, with the holder's pid inside, and
// `what` it is doing where given, which a taker that gives up names. A holder that has exited never
// lets go, so its lock is cleared; one with no pid yet is between its mkdir and its write, unless it
// has sat that way for a minute. It waits at most `waitMs`; a pass that cannot take it counts
// nothing that pass. -> { ok: true, release } | { ok: false, why }
export async function takeBorrowLock({ dir = E.lockDir(), name = 'desk-borrow.lock.d', waitMs = 120000, pollMs = 250, pid = process.pid, what = null } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    const r = tryBorrowLock({ dir, name, pid, what });
    if (r.ok || !r.held) return r.ok ? r : { ok: false, why: r.why };
    const waited = `waited ${Math.round(waitMs / 1000)}s`;
    if (Date.now() >= until) return { ok: false, why: `the borrow lock is held by ${r.what ? `${r.what} (pid ${r.holder ?? '?'}; ${waited})` : `pid ${r.holder ?? '?'} (${waited})`}` };
    // eslint-disable-next-line no-await-in-loop
    await new Promise((res) => { setTimeout(res, pollMs); });
  }
}

// One try at that lock, with no wait, for a caller that cannot await (usage-probe.mjs probeShared).
// A stale holder is cleared as takeBorrowLock clears it.
//   -> { ok: true, release } | { ok: false, held: true, holder, what } | { ok: false, why }
export function tryBorrowLock({ dir = E.lockDir(), name = 'desk-borrow.lock.d', pid = process.pid, what = null } = {}) {
  const path = join(dir, name);
  const holder = () => { try { return Number(readFileSync(join(path, 'pid'), 'utf8').trim()) || null; } catch { return null; } };
  const doing = () => { try { return readFileSync(join(path, 'what'), 'utf8').trim() || null; } catch { return null; } };
  const stale = () => { const p = holder(); try { return p ? !holds(p, pidFileMs(path)) : Date.now() - statSync(path).mtimeMs > 60000; } catch { return false; } };
  // Takers that all saw the same stale lock must not each remove "the lock", or a slower one removes
  // the lock a faster one has just taken. So clearing takes its own lock and looks again under it
  // (queue.mjs's rule). A clearing lock older than 5 seconds is a clearer that died mid-clear.
  const clearStale = () => {
    const clearing = `${path}.clearing`;
    try { mkdirSync(clearing); } catch (e) {
      if (e.code !== 'EEXIST') return false;
      try { if (Date.now() - statSync(clearing).mtimeMs > 5000) rmSync(clearing, { recursive: true, force: true }); } catch { /* gone */ }
      return false;
    }
    try { if (stale()) rmSync(path, { recursive: true, force: true }); } finally { rmSync(clearing, { recursive: true, force: true }); }
    return true;
  };
  for (;;) {
    try {
      mkdirSync(path);
      writeFileSync(join(path, 'pid'), String(pid));
      if (what) { try { writeFileSync(join(path, 'what'), typeof what === 'function' ? what() : what); } catch { /* the holder goes unnamed */ } }
      const release = () => { if (holder() === pid) rmSync(path, { recursive: true, force: true }); };
      return { ok: true, release };
    } catch (e) {
      if (e.code !== 'EEXIST') return { ok: false, why: `the borrow lock ${path} cannot be made (${e.code ?? e.message})` };
    }
    if (stale() && clearStale()) continue;
    return { ok: false, held: true, holder: holder(), what: doing() };
  }
}
