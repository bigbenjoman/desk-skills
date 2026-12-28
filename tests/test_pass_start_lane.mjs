// suite: pass start lane: starts whose waits overlap, with what follows each wait kept in ticket order
// layer: L1
// covers: desk/bin/pass/start-lane.mjs desk/bin/pass/soft-deadline.mjs
// The lane on a clock the test moves, so a 90-second start takes no time: which waits overlap, the order
// of what follows them, what a stop drops, and AC6's 12 tickets over whole passes with the time gate.
import { after, collidesOnceRun, runAside, startCall, startLane, STARTS_AT_ONCE } from '../desk/bin/pass/start-lane.mjs';
import { softDeadline, softGate, startsDeferred } from '../desk/bin/pass/soft-deadline.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// A clock that jumps to the next sleeper once nothing else can run.
function fakeClock() {
  let at = 0;
  const sleepers = [];
  const sleep = (ms, got) => new Promise((r) => { sleepers.push({ at: at + ms, r: () => r(got) }); });
  const drive = async (work) => {
    let done = false;
    const end = work.finally(() => { done = true; });
    end.catch(() => {});
    while (!done) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => { setImmediate(r); });
      if (done || !sleepers.length) continue;
      sleepers.sort((a, b) => a.at - b.at);
      const s = sleepers.shift();
      at = s.at;
      s.r();
    }
    return end;
  };
  return { now: () => at, sleep, drive };
}

// Runs the starts `spec` [{ key, preflight, spawn, then? }] through a lane as the spawn loop does.
// `then(lane)` runs once its preflight's result is given back, and a true return ends that start there.
async function loop(spec, opts = {}) {
  const c = fakeClock(), log = [], dropped = [];
  const lane = startLane({ now: c.now, onDropped: (key, got) => dropped.push([key, got]), ...opts });
  const run = async ({ key, preflight, spawn, then }) => {
    log.push(`${c.now()} ${key} begins`);
    await lane.call(key, 'preflight', () => c.sleep(preflight, `${key} pre`));
    log.push(`${c.now()} ${key} decided`);
    if (then?.(lane)) return;
    await lane.call(key, 'spawn', () => c.sleep(spawn));
    log.push(`${c.now()} ${key} started`);
  };
  await c.drive((async () => {
    for (const s of spec) {
      // eslint-disable-next-line no-await-in-loop
      await lane.room();
      if (lane.stopped) break;
      // eslint-disable-next-line no-await-in-loop
      await lane.start(s.key, () => run(s));
    }
    await lane.drain();
  })());
  return { log, dropped, lane, took: c.now() };
}

// ---- AC3: the waits overlap, what follows them keeps ticket order
{
  const r = await loop([{ key: 'A', preflight: 40, spawn: 10 }, { key: 'B', preflight: 5, spawn: 10 }, { key: 'C', preflight: 20, spawn: 1 }]);
  t('AC3 the three starts are under way together, each decided and recorded in ticket order whichever answers first', r.log,
    ['0 A begins', '0 B begins', '0 C begins', '40 A decided', '40 B decided', '40 C decided', '50 A started', '50 B started', '50 C started']);
  t('AC3 so three starts of up to 50 take 50, not 96', r.took, 50);
  t('each start\'s time is kept for the pass\'s metrics line', r.lane.times, [{ key: 'A', ms: 50 }, { key: 'B', ms: 50 }, { key: 'C', ms: 50 }]);
}
{
  const spec = Array.from({ length: 6 }, (_, i) => ({ key: `K${i}`, preflight: 10, spawn: 10 }));
  const r = await loop(spec);
  const began = r.log.filter((l) => l.endsWith('begins')).map((l) => Number(l.split(' ')[0]));
  t('no more than STARTS_AT_ONCE are under way at once', began, [...Array(STARTS_AT_ONCE).fill(0), 20, 20]);
  t('one at a time, the same starts take their sum', (await loop(spec, { size: 1 })).took, 120);
}

// ---- a stop
{
  const r = await loop([{ key: 'A', preflight: 5, spawn: 30 }, { key: 'B', preflight: 10, spawn: 5, then: (l) => { l.stop('B'); return true; } }, { key: 'C', preflight: 1, spawn: 5 }, { key: 'D', preflight: 50, spawn: 5 }]);
  t('a start that stops the loop ends the ones behind it before they decide anything, and the one ahead goes on', r.log,
    ['0 A begins', '0 B begins', '0 C begins', '0 D begins', '5 A decided', '10 B decided', '35 A started']);
  t('each one dropped is handed its preflight\'s result, for its cost', r.dropped, [['C', 'C pre'], ['D', 'D pre']]);
  t('a dropped start gives no time', r.lane.times.map((x) => x.key), ['B', 'A']);
  t('and the loop reads as stopped', r.lane.stopped, true);
}
{
  const r = await loop([{ key: 'A', preflight: 10, spawn: 5, then: (l) => { l.halt('A'); return true; } }, { key: 'B', preflight: 1, spawn: 5 }]);
  t('a halt ends the starts behind it and leaves the loop going', [r.dropped.map(([k]) => k), r.lane.stopped], [['B'], false]);
}
{
  // C stops the loop at its preflight while A and B are at their spawns; A ends next, and passes the stop on.
  const c = fakeClock(), log = [], dropped = [];
  const lane = startLane({ now: c.now, onDropped: (key) => dropped.push(key) });
  const spawns = (key, ms) => async () => {
    await lane.call(key, 'preflight', () => c.sleep(1));
    await lane.call(key, 'spawn', () => c.sleep(ms));
    if (key === 'A') lane.stop('A');
    log.push(`${key} started`);
  };
  await c.drive((async () => {
    await lane.start('A', spawns('A', 20));
    await lane.start('B', spawns('B', 30));
    await lane.start('C', async () => { await lane.call('C', 'preflight', () => c.sleep(5)); lane.stop('C'); });
    await lane.start('D', spawns('D', 1));
    await lane.drain();
  })());
  t('a start past its preflight is never dropped, by a stop behind it or by one ahead passing that stop on', [log, dropped, lane.stopped], [['A started', 'B started'], ['D'], true]);
}
{
  // The loop's steps: a halt's dropped starts are read again, in order, before the ones after them.
  const c = fakeClock(), read = [], lane = startLane({ now: c.now });
  let held = false;
  const steps = ['A', 'B', 'C', 'D'].map((key, i, all) => ({ item: { key }, ahead: all.slice(i + 1).map((k) => ({ key: k })), deferred: false, defer: () => true }));
  await c.drive((async () => {
    for await (const step of lane.take(steps, (s) => s.item.key === 'D')) {
      const { key } = step.item;
      read.push(`${key}${held ? ' once held' : ''}${step.defer() ? '' : ', given again'}`);
      if (held) continue;
      await lane.start(key, async () => {
        await lane.call(key, 'preflight', () => c.sleep(key === 'A' ? 10 : 1));
        if (key === 'A') { held = true; lane.halt('A'); return; }
        await lane.call(key, 'spawn', () => c.sleep(1));
      });
    }
  })());
  t('AC3 the starts a memory halt dropped are read again before the tickets behind them', read, ['A', 'B', 'C', 'B once held, given again', 'C once held, given again', 'D once held']);
}
{
  const c = fakeClock(), read = [], lane = startLane({ now: c.now });
  let held = false;
  await c.drive((async () => {
    for await (const step of lane.take(['A', 'B'].map((key) => ({ item: { key }, ahead: [], defer: () => true })), () => false)) {
      const { key } = step.item;
      read.push(key);
      if (!held) await lane.start(key, async () => { await lane.call(key, 'preflight', () => c.sleep(5)); if (key === 'A') { held = true; lane.halt('A'); } });
    }
  })());
  t('AC3 so is one dropped after the last ticket was read', read, ['A', 'B', 'B']);
}
{
  let said = null;
  try { await loop([{ key: 'A', preflight: 10, spawn: 5, then: () => { throw new Error('a bug'); } }, { key: 'B', preflight: 1, spawn: 5 }]); } catch (e) { said = e.message; }
  t('a start that throws stops the loop with its own error', said, 'a bug');
}
{
  // A preflight made again on another model keeps its ticket's turn: the ticket behind decides after it.
  const c = fakeClock(), lane = startLane({ now: c.now }), order = [];
  const twice = async () => { for (const n of [1, 2]) { await lane.call('A', 'preflight', () => c.sleep(10)); order.push(`A${n}`); } }; // eslint-disable-line no-await-in-loop
  const once = async () => { await lane.call('B', 'preflight', () => c.sleep(1)); order.push('B'); };
  await c.drive((async () => { await lane.start('A', twice); await lane.start('B', once); await lane.drain(); })());
  t('a preflight made again keeps its ticket\'s turn', order, ['A1', 'A2', 'B']);
}
{
  const c = fakeClock(), lane = startLane({ now: c.now });
  await c.drive((async () => { await lane.start('A', async () => {}); await lane.drain(); })());
  t('a start that ends before any wait is over at once, and counts no time', [lane.keys, lane.times, lane.begun], [[], [], 1]);
}

// ---- the collision check
{
  const running = new Set(['R']);
  const over = (n) => () => running.size >= n;
  t('AC3 a ticket the starts under way will collide with waits for them', collidesOnceRun(['A'], running, over(2)), true);
  t('one that collides already is answered as it stands', collidesOnceRun(['A'], running, over(1)), false);
  t('one that collides with neither does not wait', collidesOnceRun(['A'], running, over(3)), false);
  t('with nothing under way there is nothing to wait for', collidesOnceRun([], running, over(1)), false);
  t('and the running set is left as it was', [...running], ['R']);
}

// ---- the scripts
{
  const node = process.execPath;
  t('a script\'s output comes back as shOut gives it', await runAside(node, ['-e', 'console.log(" hi "); console.error("aside")']), { ok: true, out: 'hi' });
  t('a failed one gives its code, and what it wrote to both', await runAside(node, ['-e', 'console.log("out"); console.error("err"); process.exitCode = 3']), { ok: false, code: 3, out: 'out\nerr' });
  t('one that cannot run says why', (await runAside('/no/such/script', [])).ok, false);
  const shOut = (cmd, args) => ({ ok: true, out: [cmd, ...args].join(' ') });
  t('a start the loop has not under way runs through shOut, at once', startCall({ shOut }, 'base', 'preflight', 'bash', ['x']), { ok: true, out: 'bash x' });
  t('after() is at once for a value and later for a promise', [after(1, (n) => n + 1), await after(Promise.resolve(1), (n) => n + 1)], [2, 2]);
}

// ---- AC6: 12 ready tickets, a start of 90 seconds, a 20-minute limit
// Each pass is 150 s before its spawn loop and `later` after it, the slowest measured.
const LIMIT = 20 * 60 * 1000, S = 1000;
async function passes({ size, later, start = 90 * S }) {
  let queue = Array.from({ length: 12 }, (_, i) => `T-${i + 1}`);
  const times = { starts: [], later: [] }, took = [], order = [], said = [];
  while (queue.length && took.length < 20) {
    const c = fakeClock(), done = [];
    const hard = softDeadline(LIMIT, 0, 1), gate = softGate({ deadline: softDeadline(LIMIT, 0), now: c.now, say: (l) => said.push(l) });
    const lane = startLane({ now: c.now, size });
    const left = [...queue];
    // eslint-disable-next-line no-await-in-loop
    await c.drive((async () => {
      await c.sleep(150 * S);
      while (left.length) {
        // eslint-disable-next-line no-await-in-loop
        await lane.room();
        if (startsDeferred(gate, { hard, times, own: lane.times.map((x) => x.ms), begun: lane.begun, waiting: () => left.length, now: c.now })) break;
        const key = left.shift();
        // eslint-disable-next-line no-await-in-loop
        await lane.start(key, async () => {
          await lane.call(key, 'preflight', () => c.sleep(start / 2));
          await lane.call(key, 'spawn', () => c.sleep(start / 2));
          done.push(key);
        });
      }
      await lane.drain();
      await c.sleep(later);
    })());
    took.push(c.now());
    order.push(...done);
    queue = queue.filter((k) => !done.includes(k));
    if (lane.times.length) times.starts.push(Math.max(...lane.times.map((x) => x.ms)));
    times.later.push(later);
  }
  return { took, order, said, left: queue };
}
for (const [name, o] of [['overlapping', { size: STARTS_AT_ONCE, later: 472 * S }], ['one at a time', { size: 1, later: 472 * S }], ['of 294 s, one at a time', { size: 1, later: 472 * S, start: 294 * S }]]) {
  const r = await passes(o); // eslint-disable-line no-await-in-loop
  t(`AC6 with starts ${name}, no pass reaches its 20 minutes, the first with no history to go by included`, r.took.every((ms) => ms < LIMIT), true);
  t(`AC6 with starts ${name}, all 12 start, in order`, r.order, Array.from({ length: 12 }, (_, i) => `T-${i + 1}`));
}
{
  const r = await passes({ size: 1, later: 472 * S });
  t('AC1 a pass that stops starting says how many wait for the next', /^deferred: too little time left — starting workers: one more start \(1m 30s\) and the later steps \(\d+m \d+s\), by recent passes, need more than the \d+m \d+s left; \d+ tickets wait for the next pass$/.test(r.said[0]), true);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
