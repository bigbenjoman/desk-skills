// One JSON line per pass in <state>/passes.jsonl: how busy the batch was and why tickets waited, so
// it reads as a time series rather than only the queue's latest `pass` record. A line also carries
// the collision warning on the pass that gives it, which the check-in digest lists.
//
// The warning: STREAK_PASSES passes in a row, each holding at least one ticket on a collision while
// fewer workers run than IDLE_SHARE of the batch's concurrency. It is given once per streak; the
// streak and whether it was warned live on the queue's `pass` record (collision_streak,
// collision_warned), and a pass where the condition does not hold resets both.
//
// A line also carries `workers`, `held_by` and `cap`, which desk-q audit checks the screens against:
//   workers  the keys of the local workers running, as desk-q counts them (desk-q-audit.mjs passWorkers);
//            `running` counts the tickets holding a slot, one whose worker has just finished included
//   cloud_running  the tickets running in a cloud session, which hold no slot and `running` leaves out
//   held_by  { KEY: reason } for each ticket the pass held: `collision` for one behind a running
//            ticket's files, `priority` for one held behind a higher priority, else the hold that kept
//            an eligible ticket unspawned (memory, lock, usage), `worktree` for one whose worktree is in
//            use and `preview-build` for one whose push waits on the preview-build slots (pass.mjs
//            busyWorktree), `other` for any other spawn hold, `slots` where the worker slots were full,
//            `archive` for a fix try waiting for the person to archive its cloud PR's session
//   priority { KEY: the higher key } for each ticket held behind a higher priority, which desk-q names
//   cap      { config, effective, why }: the repo's worker cap from config §3b, and the cap this pass ran
//            under, lowered only by the machine's worker cap or its memory reservations (`why`, null
//            when effective equals config); other repos' workers filling the machine lower no cap
//   slots_full  { scope, stuck, waits } on a pass that ended with every worker slot of the repo's cap
//            (`repo`), else of the machine's (`machine`), else of the batch's own number (`batch`), held by
//            a running worker (slotsFull): `stuck` names the tickets among those holders flagged NOT
//            PROGRESSING, [{ key, repo }], and `waits` the keys the pass refused a slot, both read by the
//            repo-stalled check (repo-stall.mjs)
//
// A line also carries `merged`, the merges the pass first found, which the stall sentinel reads beside
// `spawned`, `test_lock` the tickets the test-lock queue held (which held_by counts under slots), and
// `stall_warning` with `stall_warned_at` on the pass that pushed a stall (stall-sentinel.mjs), which the
// check-in digest lists.
//
// A line also carries `setup`: one entry per worktree setup-worktree.sh finished this pass, with the
// seconds each step took. `node pass-metrics.mjs setup-medians [<state dir> ...]` reports each repo's
// median per step over its new worktrees: every repo under ~/.desk-autopilot when none is named, each
// one's standing batch and named batches together, else each named state dir on its own.
//
// A line also carries where the pass's time went: `phases` { name: ms } for each phase it ran, which add
// up to duration_ms (phaseClock), and `slow_calls` [{ cmd, ms, phase }] for each subprocess that ran past
// SLOW_CALL_MS (watchSlowCalls), with `slow_calls_total` where there were more than it keeps. `starts`
// [{ key, ms }] is how long each start the spawn loop made took (pass/start-lane.mjs).
//
// A pass the supervisor killed at its limit wrote no line, so the supervisor writes one for it
// (killedLine), from the progress the pass kept as it went (keepProgress): `killed` true, `killed_in` the
// step it was in, and the phases so far. It says nothing of the batch, so what reads the last pass's
// state (latestLine) and the stall sentinel pass over it.
import {
  stateFolders,
} from './batches.mjs';
import { clipText } from './cut-text.mjs';
import * as E from './desk-env.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { tailText } from './harvest.mjs';
import { quantile } from './quantile.mjs';
import cp from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  basename,
  join,
} from 'node:path';
import { isMain } from './is-main.mjs';
import { promisify } from 'node:util';

export const STREAK_PASSES = 10;
export const IDLE_SHARE = 0.25;
export const HOLD_REASONS = ['collision', 'memory', 'lock', 'usage', 'priority', 'worktree', 'preview-build'];
// The holds the pass places on every eligible ticket it left unspawned (`why`).
const PASS_WIDE = ['memory', 'lock', 'usage'];
// The hold reason of a ticket its worktree held (pass.mjs busyWorktree's cause): `slot` is the push of
// its last worker's commits waiting on the preview-build slots, any other cause the worktree itself.
export const busyReason = (cause) => (cause === 'slot' ? 'preview-build' : 'worktree');

export const metricsPath = (state) => join(state, 'passes.jsonl');

// Tickets held this pass, by reason: `collision` the triaged tickets a running one collides with,
// `priority` those the spawn loop held behind a higher priority (spawn-order.mjs priorityHold), `busy`
// the causes of those their worktree held, each counted under its busyReason, and the other eligible
// tickets left unspawned counted under the one hold that kept them (`why`, one of memory, lock or usage,
// or null when slots or another hold did).
export function heldCounts({ collision = 0, unspawned = 0, why = null, priority = 0, busy = [] }) {
  const held = Object.fromEntries(HOLD_REASONS.map((r) => [r, 0]));
  held.collision = collision;
  held.priority = priority;
  for (const c of busy) held[busyReason(c)] += 1;
  if (PASS_WIDE.includes(why)) held[why] += unspawned;
  return held;
}

// Each held ticket's reason, { KEY: reason }: `collisions` the keys held on a file's budget, `unspawned`
// the eligible keys left unspawned, `priority` among them under that reason (the keys the spawn loop
// held behind a higher priority), those in `busy` ({ KEY: cause }) under their worktree's hold (busyReason),
// the rest under `why` (memory, lock or usage), else `other` where another spawn hold (`held`) kept
// them, else `slots`. A key held on a collision keeps that reason, and
// one in `archive`, a fix try waiting for the person to archive its cloud PR's session (pass/shared.mjs
// cloudArchiveWait), is `archive` whatever else held it, as desk-q names that wait first. The keys come
// in `order`, the queue's (a key it lacks last), so the first held is the highest ranked.
export function heldBy({ collisions = [], unspawned = [], why = null, held = false, archive = [], priority = [], busy = {}, order = [] }) {
  const rest = PASS_WIDE.includes(why) ? why : held ? 'other' : 'slots';
  const byPriority = new Set(priority);
  const by = { ...Object.fromEntries(unspawned.map((k) => [k, byPriority.has(k) ? 'priority' : busy[k] ? busyReason(busy[k]) : rest])), ...Object.fromEntries(collisions.map((k) => [k, 'collision'])),
    ...Object.fromEntries(archive.map((k) => [k, 'archive'])) };
  const rank = new Map(order.map((k, i) => [k, i]));
  const at = (k) => rank.get(k) ?? order.length;
  return Object.fromEntries(Object.entries(by).sort(([a], [b]) => at(a) - at(b)));
}

// The worker cap this pass ran under, from the §3b cap it read as it started (`config`): lowered by
// the machine's worker cap (`machineCap`, null without a machine profile) and by its memory
// reservations, which leave room for `memRoom` more workers beside the `running` ones (Infinity where
// they limit nothing). These bind every start the pass makes, a resume's and a base fix try's too. The
// person-use floor and a hold on every spawn are not in it: some starts go past the floor by design, and
// desk-q says those on lines of their own, never in the cap it shows (passCap). `started` is the starts the pass counted
// against its slots, so desk-q audit can tell a pass that went past its cap (capExceeded). `repair` is 1
// where one of them was a red base's repair started above a full cap, in its own slot (eligibility.mjs
// repairSlotDue) or in one a base worker took and pass.mjs gave back to it (ticketsFor), and only then.
//   -> { config, effective, why, running, started[, repair] }, `why` 'machine cap' or 'memory reservations', null when not lowered
export function effectiveCap({ config, machineCap = null, memRoom = Infinity, running = 0, started = 0, repair = 0 }) {
  let effective = config, why = null;
  if (Number.isFinite(machineCap) && machineCap < effective) { effective = machineCap; why = 'machine cap'; }
  const byMem = Number(running) + Number(memRoom);
  if (Number.isFinite(byMem) && byMem < effective) { effective = Math.max(0, byMem); why = 'memory reservations'; }
  return { config, effective, why, running: Number(running) || 0, started: Number(started) || 0, ...(repair > 0 ? { repair: 1 } : {}) };
}

// The line's `slots_full` as the pass ends: -> { slots_full: { scope, stuck, waits } }, or {} with a slot free.
//   queues      this batch's queue, then every other (borrow.mjs otherQueues), each { slug, q, unstarted }.
//               With one that cannot be read, who holds the slots is not known, so none reads as full
//   slug, cap   this repo, and its §3b worker cap
//   number      the batch's own number of workers, which it starts none past unless it borrows
//   side        the repo's workers in no batch's queue (blind audits, shadow reviews, claimed runs)
//   machineAll, machineCap   the workers running in every repo and the machine's cap, null with none
//   countOf     a queue's running workers (borrow.mjs runningIn), and `here` whether a ticket has one
//   waits       the keys the spawn loop refused a slot, one refused both a cloud session and a local slot included
// A holder is stuck once its progress wait is escalated (pass/deadlines.mjs), as its NOT PROGRESSING line
// is said; any other running holder is progressing. A full repo cap is judged on the repo's own holders,
// as a machine slot freed elsewhere starts nothing there.
export function slotsFull({ queues, slug, cap, number = null, side = 0, machineAll = null, machineCap = null, countOf, here, waits = [] }) {
  if (queues.some((o) => o.error)) return {};
  const own = queues.filter((o) => o.slug === slug);
  // A cap of 0 is a pause: with no worker running, nobody holds a slot.
  const full = (n, of) => n > 0 && of != null && n >= of;
  const scope = full(own.reduce((n, o) => n + countOf(o), side), cap) ? 'repo' : full(machineAll, machineCap) ? 'machine' : full(countOf(queues[0]), number) ? 'batch' : null;
  if (!scope) return {};
  const stuck = { repo: own, machine: queues, batch: [queues[0]] }[scope].flatMap((o) => Object.values(o.q?.tickets ?? {})
    .filter((t) => here(t) && !o.unstarted?.has(t.key) && t.waits?.progress?.escalated).map((t) => ({ key: t.key, repo: o.slug })));
  return { slots_full: { scope, stuck, waits } };
}

// Did the pass whose recorded cap is `cap` (effectiveCap) start workers past it? Only a pass that
// started some can: workers already running over a cap lowered since are left running, never stopped.
// A red base's repair (`repair`) takes its one slot above a full cap by design, so it is no break; a
// start past it is, as is the repair's own slot above a cap of 0, which is a pause.
// A line from before `running` and `started` were recorded says nothing.
export function capExceeded(cap) {
  if (!Number.isInteger(cap?.effective) || !Number.isInteger(cap?.running) || !Number.isInteger(cap?.started)) return false;
  const above = cap.repair === 1 && cap.effective > 0 ? 1 : 0;
  return cap.started > 0 && cap.running + cap.started > cap.effective + above;
}

// The batch's last whole metrics line that a pass wrote itself, or null.
export const latestLine = (state) => lastJsonLine(metricsPath(state), (e) => !e.killed);
// A JSONL file's last whole line, or null: a pass writing the last line now leaves it torn, so the one
// before stands in. A line `counts` refuses is passed over.
const TAIL_BYTES = 256 * 1024;
export function lastJsonLine(path, counts = () => true) {
  let raw;
  try { raw = tailText(path, TAIL_BYTES); } catch { return null; }
  const lines = raw.split('\n').filter((l) => l.trim());
  let torn = 0;
  for (let i = lines.length - 1; i >= 0 && torn < 2; i -= 1) {
    let e = null;
    try { e = JSON.parse(lines[i]); } catch { /* a torn line */ }
    if (!e || typeof e !== 'object') { torn += 1; continue; }
    if (counts(e)) return e;
  }
  return null;
}

// How long starts and the steps after them took in the last RECENT_PASSES passes that timed their phases,
// for pass/soft-deadline.mjs startNeed: { starts, later }, each a list of ms, one per pass. `starts` is a
// pass's longest start, or for a line from before starts were timed its spawn loop shared among them, and
// `later` the phases after the spawn loop. A killed pass's later steps count as far as they got; one
// killed before them says nothing of them.
export const RECENT_PASSES = 10;
const SPAWN_LOOP = 'spawn loop';
export function recentTimes(state) {
  let raw = '';
  try { raw = tailText(metricsPath(state), 4 * TAIL_BYTES); } catch { /* no passes yet */ }
  const starts = [], later = [];
  let seen = 0;
  for (const l of raw.split('\n').reverse()) {
    if (seen >= RECENT_PASSES) break;
    let e = null;
    try { e = JSON.parse(l); } catch { /* blank, or torn */ }
    const phases = Object.entries(e?.phases ?? {}), at = phases.findIndex(([name]) => name === SPAWN_LOOP);
    if (at < 0) continue;
    seen += 1;
    const own = (Array.isArray(e.starts) ? e.starts : []).map((s) => s?.ms).filter(Number.isFinite);
    if (own.length) starts.push(Math.max(...own));
    else if (!e.starts && e.spawned > 0) starts.push(Math.round(phases[at][1] / e.spawned));
    if (!(e.killed && at === phases.length - 1)) later.push(phases.slice(at + 1).reduce((sum, [, ms]) => sum + (Number(ms) || 0), 0));
  }
  return { starts, later };
}

// ---- a killed pass
// Where a pass keeps its progress as it runs, { at, pid, phases, step, since }: `phases` those it
// finished, `step` the one it is in and `since` (epoch ms) when that began.
export const progressPath = (state) => join(state, 'pass-progress.json');
export function keepProgress(state, progress) {
  try { mkdirSync(state, { recursive: true }); writeTextAtomic(progressPath(state), `${JSON.stringify(progress)}\n`); } catch { /* a kill now is recorded without its steps */ }
}
// The metrics line of the supervisor's pass `pid`, started at `at` (ISO) and killed at `now`, from the
// progress it kept. A pass killed before it kept any was still loading.
export function killedLine(state, { at, pid, repo, batch = null, now = Date.now() }) {
  let p = null;
  try { p = JSON.parse(readFileSync(progressPath(state), 'utf8')); } catch { /* none kept */ }
  if (pid == null || p?.pid !== pid) p = { at, phases: {}, step: 'load', since: Date.parse(at) };
  const phases = { ...p.phases, [p.step]: (p.phases[p.step] ?? 0) + Math.max(0, now - p.since) };
  return { at: p.at, repo, batch, by: 'supervisor', killed: true, killed_in: p.step, duration_ms: Math.max(0, now - Date.parse(p.at)), phases };
}

// Does this line meet the warning's condition?
export function collisionIdle(line) {
  const conc = Number(line?.concurrency) || 0;
  return (Number(line?.held?.collision) || 0) > 0 && conc > 0 && (Number(line?.running) || 0) < IDLE_SHARE * conc;
}

// The streak after `line`, from the last pass's ({streak, warned}): `warn` is true on the pass that
// gives the warning. A warning not delivered (the line not written) is given again on the next pass.
export function collisionStep(prev, line) {
  if (!collisionIdle(line)) return { streak: 0, warned: false, warn: false };
  const streak = (Number(prev?.streak) || 0) + 1;
  const warn = streak >= STREAK_PASSES && !prev?.warned;
  return { streak, warned: !!prev?.warned || warn, warn };
}

// The warning's text: the held tickets, and the running tickets and files holding each.
export function warningText(line, streak) {
  const held = (line.collisions ?? []).map((c) => `${c.key} (behind ${(c.with ?? []).join(', ') || 'a running ticket'}${c.files?.length ? ` on ${c.files.join(', ')}` : ', files not recorded'})`);
  return `${streak} passes in a row held tickets on a collision while ${line.running} of ${line.concurrency} worker slots ran: ${held.join('; ') || `${line.held.collision} ticket(s)`}`;
}

// Appends one line: {ok} or {ok: false, why}.
export function appendMetrics(state, line) {
  try {
    mkdirSync(state, { recursive: true });
    appendFileSync(metricsPath(state), `${JSON.stringify(line)}\n`);
    return { ok: true };
  } catch (e) { return { ok: false, why: e.message }; }
}

// Each line of the batch's metrics file that holds the field `field`, parsed. A torn line is skipped.
function linesWith(state, field) {
  const path = metricsPath(state);
  if (!existsSync(path)) return [];
  let raw;
  try { raw = readFileSync(path, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) {
    if (!l.includes(`"${field}"`)) continue;
    try { const e = JSON.parse(l); if (e && typeof e === 'object') out.push(e); } catch { /* a torn line */ }
  }
  return out;
}

// The workers running at each pass of the batch since `from` (ms): [{ at, running }], `at` in ms. The
// file keeps every pass, so a line whose leading `at` is older is skipped unparsed. With `cloud`, `running`
// counts the pass's cloud sessions too, and is null on a line from before they were recorded where the
// repo uses them (`cloud.used`).
export function runningSince(state, from, cloud = null) {
  let raw;
  try { raw = readFileSync(metricsPath(state), 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) {
    const lead = /^\{"at":"([^"]+)"/.exec(l);
    if (!l || (lead && Date.parse(lead[1]) < from)) continue;
    try {
      const e = JSON.parse(l);
      const at = Date.parse(e?.at);
      if (at >= from && Number.isFinite(e.running)) out.push({ at, running: !cloud ? e.running : e.cloud_running == null && cloud.used ? null : e.running + (e.cloud_running ?? 0) });
    } catch { /* a torn line */ }
  }
  return out;
}

// Every warning the batch's metrics file holds, a stall push's (stall-sentinel.mjs) included:
// [{at, text}], `at` the time it was written.
export function readWarnings(state) {
  const collision = linesWith(state, 'warning').flatMap((e) => { const at = e.warned_at ?? e.at; return at && e.warning ? [{ at, text: e.warning }] : []; });
  const stall = linesWith(state, 'stall_warning').flatMap((e) => { const at = e.stall_warned_at ?? e.at; return at && e.stall_warning ? [{ at, text: `stall: ${e.stall_warning}` }] : []; });
  return [...collision, ...stall].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// Every placed ticket a pass moved (§3b "Queue order: placed tickets" `move-and-say`), as the metrics
// file holds them: [{at, key, from, to, gain_min, text}].
export function readQueueMoves(state) {
  return linesWith(state, 'queue_moves').flatMap((e) => (e.moved_at && Array.isArray(e.queue_moves) ? e.queue_moves.map((m) => ({ at: e.moved_at, ...m })) : []));
}

// setup-worktree.sh's `steps=` line as {step: seconds}, in the order run; null when the output has none.
export function parseSetupSteps(out) {
  const m = [...String(out ?? '').matchAll(/\[setup-worktree\] steps=(\S*)/g)].pop();
  if (!m) return null;
  const steps = {};
  for (const part of m[1].split(',')) {
    const [name, secs] = part.split(':');
    if (name && /^\d+$/.test(secs ?? '')) steps[name] = (steps[name] ?? 0) + Number(secs);
  }
  return steps;
}

const median = (xs) => quantile(xs, 0.5);

// Each repo's state dirs under `root`, its standing batch first, then its named batches, then its
// archived ones, keeping only those with a metrics file: [{ slug, states }]. A batch pass logs under
// `batches/<name>/`, and batch.mjs moves that folder to `batches/.done/<name>/` when it archives it.
export function repoStates(root = join(E.HOME, '.desk-autopilot')) {
  let slugs = [];
  try { slugs = readdirSync(root).sort(); } catch { /* no autopilot state yet */ }
  return slugs
    .map((slug) => ({ slug, states: stateFolders(join(root, slug)).filter((d) => existsSync(metricsPath(d))) }))
    .filter((r) => r.states.length);
}

// A repo's setup durations from the metrics files of one state dir or several (its batches). Medians
// are over new worktrees only: a kept one skips the install.
// { new, kept, from, to, total, steps: {step: {median, max, n}} }; a torn line is skipped.
export function setupMedians(states) {
  const runs = [];
  let kept = 0;
  for (const state of [states].flat()) {
    let raw = '';
    try { raw = readFileSync(metricsPath(state), 'utf8'); } catch { /* no metrics yet */ }
    for (const l of raw.split('\n')) {
      if (!l.includes('"setup"')) continue;
      let e;
      try { e = JSON.parse(l); } catch { continue; }
      for (const s of e?.setup ?? []) {
        if (!s?.steps) continue;
        if (s.kept) { kept += 1; continue; }
        runs.push({ at: e.at, steps: s.steps });
      }
    }
  }
  runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const by = {};
  for (const r of runs) for (const [k, v] of Object.entries(r.steps)) (by[k] ??= []).push(v);
  const steps = Object.fromEntries(Object.entries(by).map(([k, xs]) => [k, { median: median(xs), max: Math.max(...xs), n: xs.length }]));
  const totals = runs.map((r) => Object.values(r.steps).reduce((a, b) => a + b, 0));
  return { new: runs.length, kept, from: runs[0]?.at ?? null, to: runs.at(-1)?.at ?? null, total: median(totals), steps };
}

export function setupMediansText(slug, m) {
  if (!m.new) return `${slug}: no new worktree setups recorded${m.kept ? ` (${m.kept} kept)` : ''}`;
  const rows = Object.entries(m.steps).map(([k, s]) => `  ${k.padEnd(10)} median ${String(s.median).padStart(5)}s  max ${String(s.max).padStart(5)}s  n=${s.n}`);
  return [`${slug}: ${m.new} new worktree setups, ${m.from.slice(0, 10)} to ${m.to.slice(0, 10)}, median total ${m.total}s${m.kept ? ` (${m.kept} kept, not counted)` : ''}`, ...rows].join('\n'); // cut-ok: a date
}

// The pass's phases, timed back to back from `start` (epoch ms): `mark(name)` ends the phase running and
// starts `name`, and `end(at)` ends the last at `at` and gives { name: ms } in the order run, a phase
// run twice summed. With no gap between phases they add up to `at - start`. The first is `setup`.
export function phaseClock(start, { now = Date.now } = {}) {
  const ms = {};
  let current = 'setup', from = start;
  const close = (at) => { ms[current] = (ms[current] ?? 0) + Math.max(0, at - from); from = Math.max(from, at); };
  return {
    get current() { return current; },
    // The phases finished, the one running and when it began.
    get sofar() { return { phases: { ...ms }, step: current, since: from }; },
    mark(name) { close(now()); current = name; },
    end(at = now()) { close(at); return { ...ms }; },
  };
}

// The `n` slowest phases of metrics line `line`: [[name, ms]], slowest first; none for a line from
// before phases were recorded.
export function slowestPhases(line, n = 3) {
  const p = line?.phases;
  if (!p || typeof p !== 'object') return [];
  return Object.entries(p).filter(([, ms]) => Number.isFinite(ms)).sort((a, b) => b[1] - a[1]).slice(0, n); // cut-ok: a list
}

// desk-q's line for metrics line `line`: how long the pass took and its three slowest phases, as
// ["last pass took 3m 49s; slowest: spawn 2m 1s · reconcile 40s · live reads 20s"], each time
// formatted by `took` (desk-q-model's, so desk-q has one duration format); none for a line from
// before phases were recorded.
export function phasesLines(line, took) {
  const top = slowestPhases(line);
  if (!top.length) return [];
  const lead = Number.isFinite(line.duration_ms) ? `last pass took ${took(line.duration_ms)}; slowest: ` : 'last pass slowest: ';
  return [lead + top.map(([name, ms]) => `${name} ${took(ms)}`).join(' · ')];
}

// A subprocess run past this is named on the pass's line, its slowest SLOW_CALLS_KEPT kept.
export const SLOW_CALL_MS = 5000;
export const SLOW_CALLS_KEPT = 20;
// A subprocess as a slow call names it: the command and its first two words that are not flags (a
// flag's value after -C, -R or --repo skipped), or for node the script's file name and its first word.
const VALUED = new Set(['-C', '-R', '--repo', '-c']);
export function callName(cmd, args = []) {
  if (!Array.isArray(args)) return clipText(String(cmd), 80);
  const words = [];
  for (let i = 0; i < args.length && words.length < 2; i++) {
    const a = String(args[i]);
    if (VALUED.has(a)) { i++; continue; }
    if (!a.startsWith('-')) words.push(a);
  }
  const base = basename(String(cmd));
  const node = base === 'node' || String(cmd) === process.execPath;
  const named = node && words[0] ? [basename(words[0]), ...words.slice(1)] : [base, ...words];
  return named.map((w) => clipText(w, 41)).join(' ');
}

// Times every subprocess this process runs from now on, whichever module calls it: spawnSync,
// execFileSync and execSync as they return, spawn, execFile and exec once the child closes. Each that took
// `over` ms or more is kept with the phase running as it started (`phase()`).
// -> { calls(): [{ cmd, ms, phase }] slowest first, at most SLOW_CALLS_KEPT; total(): how many in all }. Installed once a process.
export function watchSlowCalls({ phase = () => null, over = SLOW_CALL_MS, now = Date.now } = {}) {
  const slow = [];
  let depth = 0;
  const done = (name, cmd, args, t0, at) => {
    const ms = now() - t0;
    // exec and execSync take one shell command line, the rest a file and its arguments.
    if (ms >= over) slow.push({ cmd: name === 'exec' || name === 'execSync' ? clipText(String(cmd), 80) : callName(cmd, args), ms, phase: at });
  };
  const sync = (fn, name) => function timed(cmd, args, ...rest) {
    if (depth > 0) return fn.call(this, cmd, args, ...rest);
    depth++;
    const t0 = now(), at = phase();
    try { return fn.call(this, cmd, args, ...rest); }
    finally { depth--; done(name, cmd, args, t0, at); }
  };
  const async = (fn, name) => {
    const timed = function timed(cmd, args, ...rest) {
      const t0 = now(), at = phase();
      const child = fn.call(this, cmd, args, ...rest);
      child?.once?.('close', () => done(name, cmd, args, t0, at));
      return child;
    };
    // exec and execFile promisify to { stdout, stderr } through this symbol, which the wrapper would lose.
    if (fn[promisify.custom]) Object.defineProperty(timed, promisify.custom, { value: fn[promisify.custom] });
    return timed;
  };
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) cp[name] = sync(cp[name], name);
  for (const name of ['spawn', 'execFile', 'exec']) cp[name] = async(cp[name], name);
  // Modules that imported these by name read the wrapped ones from here on.
  syncBuiltinESMExports();
  return { calls: () => [...slow].sort((a, b) => b.ms - a.ms).slice(0, SLOW_CALLS_KEPT), total: () => slow.length }; // cut-ok: a list
}

// A pass's clock. Made, it watches every subprocess (watchSlowCalls), one run before `start()` under the
// phase `load`; `start()` starts the phases (phaseClock, its first `setup`) and gives that moment as an
// ISO string; `mark(name)` starts phase `name`. `keep(write)` hands `write` the phases so far (phaseClock
// sofar) now and as each phase starts. `fields(at)` ends the last phase at `at` and gives the
// metrics line's duration_ms, its phases, which add up to it, and its slow_calls, with slow_calls_total
// where more were slow than were kept.
export function passClock({ now = Date.now, over = SLOW_CALL_MS } = {}) {
  let clock = null, from = null, kept = () => {};
  const calls = watchSlowCalls({ phase: () => clock?.current ?? 'load', over, now });
  return {
    start() { from = now(); clock = phaseClock(from, { now }); return new Date(from).toISOString(); },
    mark(name) { clock.mark(name); kept(clock.sofar); },
    keep(write) { kept = write; kept(clock.sofar); },
    fields(at = now()) {
      const c = calls.calls(), n = calls.total();
      return { duration_ms: at - from, phases: clock.end(at), ...(c.length ? { slow_calls: c, ...(n > c.length ? { slow_calls_total: n } : {}) } : {}) };
    },
  };
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  'setup-medians'(dirs) {
    const root = join(E.HOME, '.desk-autopilot');
    const repos = dirs.length ? dirs.map((d) => ({ slug: basename(d), states: [d] })) : repoStates(root);
    console.log(repos.length ? repos.map((r) => setupMediansText(r.slug, setupMedians(r.states))).join('\n\n') : `no passes.jsonl under ${root}`);
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...dirs] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: pass-metrics.mjs setup-medians [<state dir> ...]'); process.exit(2); }
  SUBCOMMANDS[cmd](dirs);
}
