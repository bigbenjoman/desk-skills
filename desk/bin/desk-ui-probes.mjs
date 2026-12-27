// desk-ui's usage probe loop: while the server runs, it makes the probes an open desk-q
// screen would (desk-q-model probesDue), whether or not a Desk window is open, so the figures stay no
// older than one probe interval with the app quit. Every TICK_MS it writes its heartbeat,
// ~/.desk-autopilot/ui/scheduler.json { pid, at, every_ms }, then starts the probes due, one at a time
// (the probe's start lock refuses a second caller in the same moment), telling the change stream as each
// ends, since its reading is a quiet .log the stream's watcher leaves out. A desk-q screen that finds the heartbeat fresh (schedulerFresh) leaves the
// probes to the server and shows the readings it writes; with the heartbeat stale or gone, as when the
// server has stopped, desk-q probes by itself. The heartbeat is removed on stop.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { alive as pidAlive, writeJsonAtomic } from './dir-lock.mjs';
import { probesDue } from './desk-ui-events.mjs';
import { offThread } from './desk-ui-offthread.mjs';

export const TICK_MS = 30_000;
// A heartbeat is fresh while it is younger than two ticks and this much more.
const SLACK_MS = 15_000;

export const beatPath = () => join(E.HOME, '.desk-autopilot', 'ui', 'scheduler.json');

// Pid 0 (or none) would signal this process's own group, so it is never alive here.
const alive = (pid) => Number.isInteger(pid) && pid > 0 && pidAlive(pid);

// Whether a server's probe loop is running now: its heartbeat younger than two of its ticks (and
// SLACK_MS), from a process still alive. A missing or unreadable heartbeat is not fresh.
export function schedulerFresh(now = Date.now(), path = beatPath()) {
  let b;
  try { b = JSON.parse(readFileSync(path, 'utf8')); } catch { return false; }
  const every = Number(b?.every_ms) > 0 ? Number(b.every_ms) : TICK_MS;
  const at = Number(b?.at);
  return Number.isFinite(at) && now - at >= -SLACK_MS && now - at <= 2 * every + SLACK_MS && alive(Number(b.pid));
}

// The loop. `due(now)` lists the probes to make ([{ login }]), `probe({ now, login, done })` starts one
// (usage-probe's probe), `changed()` hears each probe end. The tests pass each of them and a clock. Timers never hold the
// process open.
export function makeScheduler({ now = Date.now, tickMs = TICK_MS, path = beatPath(), due, probe, changed = () => {},
  onError = (e) => console.error(`desk-ui: probes: ${e.message}`) } = {}) {
  let timer = null, round = null, stopped = false;
  const beat = () => {
    try { writeJsonAtomic(path, { pid: process.pid, at: now(), every_ms: tickMs }); } catch (e) { onError(e); }
  };
  async function run() {
    let list = [];
    try { list = await due(now()); } catch (e) { onError(e); return; }
    // A probe returns once started and calls `done` as it exits, which is when its reading lands.
    const done = () => { if (!stopped) changed(); };
    for (const p of list) {
      if (stopped) break;
      try { await probe({ now: now(), ...p, done }); } catch (e) { onError(e); }
    }
  }
  // One round at a time: a tick while one runs only writes the heartbeat.
  function tick() {
    if (stopped) return round;
    beat();
    if (!round) round = run().finally(() => { round = null; });
    return round;
  }
  function start() {
    if (timer || stopped) return;
    tick();
    timer = setInterval(tick, tickMs);
    timer.unref?.();
  }
  function stop() {
    stopped = true;
    clearInterval(timer); timer = null;
    try {
      const b = JSON.parse(readFileSync(path, 'utf8'));
      if (b?.pid === process.pid) rmSync(path, { force: true });
    } catch { /* none, or another's: left alone */ }
  }
  return { start, stop, tick, get running() { return !!round; } };
}

// The probes desk-q's screen would make, over every repo read now: run in the feed's worker thread
// (desk-ui-events.mjs probesDue), as loadRepos would hold the server's requests while it reads.
export async function probesDueNow(now) {
  const Q = await import('./desk-q-model.mjs');
  E.forgetReads();
  return Q.probesDue(Q.loadRepos(now), { now });
}

// Whether a probe is held now (usage-probe.mjs probeHeld), read in a worker thread too: for a login
// marked signed out it runs `claude auth status` synchronously, which would hold the server's requests
// for as long as the Claude CLI takes to start. `p` is a due probe ({ login, now }).
export async function probeHeldNow(p) {
  const P = await import('./usage-probe.mjs');
  return P.probeHeld({ login: p?.login ?? null, now: p?.now ?? Date.now() });
}

// The loop desk-ui serve runs: the probes due (probesDueNow) and whether each is held (probeHeldNow),
// both read off the main thread; each probe is then started from here, as an async child.
export async function serverScheduler({ changed }) {
  const P = await import('./usage-probe.mjs');
  const heldOff = offThread(import.meta.url, 'probeHeldNow', { idleMs: TICK_MS });
  return makeScheduler({
    due: probesDue,
    probe: async ({ done, ...p }) => P.probe({ ...p, done, held: await heldOff({ login: p.login ?? null, now: p.now }) }),
    changed,
  });
}
