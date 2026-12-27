// The starts the spawn loop has under way at once. A start waits twice on a script: its preflight, then
// spawn-worker.sh. Here those waits overlap, up to STARTS_AT_ONCE starts, while everything the pass
// decides from them keeps the order it has one start at a time: what follows a wait runs for a ticket
// only once it has run for every ticket started before it. So a memory share, a port, a login's limit
// and the queue's writes are taken in ticket order, and a start that stops the loop (a usage limit, an
// outage) ends the ones behind it before they take any of those. Worktrees are set up one at a time,
// before a start gets here, as two setups would contend for the main checkout's git locks.
import { spawn } from 'node:child_process';

export const STARTS_AT_ONCE = 4;
// A start's waits, in the order it makes them. A preflight made again keeps its ticket's turn.
const WAITS = ['preflight', 'spawn'];

// Ends a start that one ahead of it stopped: `got` is what its last wait gave, null where it made none.
class Dropped extends Error {
  constructor(got) { super('a start ahead of it stopped the spawn loop'); this.got = got; }
}

//   room()            waits for a free place; the next start is timed from here
//   start(key, run)   runs start `key`, and returns once it waits on a script or has ended
//   call(key, wait, run)  one of its waits: `run()`'s result, given back once it is this ticket's turn
//   drain()           waits for every start under way to end
//   take(steps, waits)  the loop's `steps` (spawn-order.mjs deferringOrder), each given once there is room
//                     and, where waits(step), once no start is under way. A start a halt dropped is given
//                     again first, as its ticket would have been read after the halt; none after a stop
//   halt(key)         ends the starts behind `key`'s that have decided nothing yet: one past its preflight's
//                     turn is recorded running, so it always goes on
//   stop(key)         ends the loop with them. A stop is met at a preflight, so one from a start past its
//                     own was met by a start behind it, which stopped the loop itself: nothing is done
//   keys, begun, stopped  the starts under way, in order; how many ever began; whether the loop is stopped
//   times             [{ key, ms }] of each start that waited on a script and was not dropped
// `onDropped(key, got)` undoes what the loop counted for a start dropped. A start that throws stops the
// loop, and the throw comes out of the loop's next wait here.
export function startLane({ size = STARTS_AT_ONCE, now = Date.now, onDropped = () => {} } = {}) {
  const live = [], times = [];
  let from = now(), begun = 0, stopped = false, thrown = null, waiters = [];
  const moved = () => { const w = waiters; waiters = []; for (const f of w) f(); };
  const until = async (ready) => {
    // eslint-disable-next-line no-await-in-loop
    while (!ready()) await new Promise((r) => { waiters.push(r); });
  };
  const settled = async (ready) => { await until(() => thrown || ready()); if (thrown) throw thrown.error; };
  const again = [];
  const halt = (key) => { for (const s of live.slice(live.findIndex((x) => x.key === key) + 1)) if (!s.decided) s.dropped = true; };
  const stop = (key) => { if (live.some((s) => s.key === key && s.at > 0)) return; stopped = true; halt(key); };
  const room = async () => { await settled(() => live.length < size); from = now(); };
  const drain = async () => { await settled(() => live.length === 0); from = now(); };
  async function ended(s, run, began) {
    let dropped = false;
    try { await run(); } catch (e) {
      if (e instanceof Dropped) {
        dropped = true;
        onDropped(s.key, e.got);
        again.push(s.key);
      } else { thrown ??= { error: e }; stopped = true; halt(s.key); }
    }
    live.splice(live.indexOf(s), 1);
    if (s.at >= 0 && !dropped) times.push({ key: s.key, ms: now() - began });
    moved();
  }
  async function* take(steps, waits) {
    const given = new Map();
    const before = async function* (step) {
      for (;;) {
        await room(); // eslint-disable-line no-await-in-loop
        if (live.length && (!step || waits(step))) await drain(); // eslint-disable-line no-await-in-loop
        if (stopped || !again.length) return;
        yield { ...given.get(again.shift()), defer: () => false };
      }
    };
    for (const step of steps) {
      given.set(step.item.key, step);
      yield* before(step);
      if (stopped) return;
      yield step;
    }
    yield* before(null);
  }
  return {
    times,
    get keys() { return live.map((s) => s.key); },
    get begun() { return begun; },
    get stopped() { return stopped; },
    has: (key) => live.some((s) => s.key === key),
    halt, stop, room, drain, take,
    async start(key, run) {
      const s = { key, at: -1, decided: false, dropped: false };
      live.push(s);
      begun += 1;
      ended(s, run, from);
      await settled(() => s.at >= 0 || !live.includes(s));
    },
    async call(key, wait, run) {
      const s = live.find((x) => x.key === key), at = WAITS.indexOf(wait);
      if (s.dropped) throw new Dropped(null);
      s.at = Math.max(s.at, at);
      moved();
      const got = await run();
      await until(() => live.slice(0, live.indexOf(s)).every((x) => x.at > at));
      if (s.dropped) throw new Dropped(got);
      s.decided = true;
      return got;
    },
  };
}

// Whether a ticket that collides with nothing running would once the starts under way (`keys`) run: they
// fill their files' places only then. `running` is the set `collides()` reads, left as it was.
export function collidesOnceRun(keys, running, collides) {
  const more = keys.filter((k) => !running.has(k));
  if (!more.length || collides()) return false;
  for (const k of more) running.add(k);
  try { return collides(); } finally { for (const k of more) running.delete(k); }
}

// Runs a script without holding the process, with the result pass.mjs shOut gives: { ok, out }, and
// `code` where it failed, `out` then what it wrote to stderr too.
export const runAside = (cmd, args, opts = {}) => new Promise((resolve) => {
  let out = '', err = '';
  const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  child.on('error', (e) => resolve({ ok: false, code: null, out: e.message }));
  child.on('close', (code) => resolve(code === 0 ? { ok: true, out: out.trim() } : { ok: false, code, out: `${out}${err}`.trim() || `${cmd} ended with ${code ?? 'a signal'}` }));
});

// One of start `key`'s script calls: overlapped where the spawn loop has it under way (ctx.LANE), else
// run by itself through ctx.shOut, as a base fix's or an audit's is.  -> shOut's result, or its promise
export const startCall = (ctx, key, wait, cmd, args, opts) => (ctx.LANE?.has(key)
  ? ctx.LANE.call(key, wait, () => runAside(cmd, args, opts)) : ctx.shOut(cmd, args, opts));

// `then(got)`, at once for a value and once it resolves for a promise, so a step shared by an overlapped
// start and one run by itself is written once.
export const after = (got, then) => (got instanceof Promise ? got.then(then) : then(got));
