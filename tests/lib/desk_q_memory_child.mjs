// The open screen of tests/test_desk_q_memory.mjs, run in a process of its own under bin/desk-q's node
// flags: desk-q.mjs's interactive() on an injected terminal over the fixture world the suite's env names,
// its refresh compressed. Every tick the clock moves and one queue changes, so each tick rereads; a new
// ticket joins every NEW_EVERY ticks and the oldest leaves. Prints one JSON line per mark (5min, a day mark
// every MARK_EVERY ticks of the day run, 24h): { mark, tick, rss, heap, data, held, listeners, entries }, heap
// after a full collection, data the part of it outside V8's code (dataHeap), entries each loaded Map and Set's count by the line that made it, then { done, timers, listeners, handles, rereadFailed, started } once the screen has finished.
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import v8 from 'node:v8';
import vm from 'node:vm';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const { BIN, QUEUE, LOGS, WARM_TICKS, DAY_TICKS, NEW_EVERY, MARK_EVERY, PROBE_MS } = JSON.parse(process.argv[2]);
const STEP_MS = 2000, DAY_MS = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
// Every other handle (a child process, a pipe, a socket, a watcher), file requests in flight aside.
const handles = () => process.getActiveResourcesInfo().filter((r) => r !== 'Timeout' && !r.startsWith('FSReq'));
// This process's own stdout and stderr are opened on first use: open them before counting.
void [process.stdout, process.stderr];
const timers0 = timers(), handles0 = handles();
// The handles open now that were not before desk-q was imported, by kind.
const newHandles = () => { const was = [...handles0]; return handles().filter((h) => { const i = was.indexOf(h); if (i < 0) return true; was.splice(i, 1); return false; }); };
// Every Map and Set made while desk-q's modules load, by the file:line that made it: the modules' own
// caches among them, whatever module holds one, so a cache that gains a key every refresh shows as a
// count that climbs, however few bytes each key costs. Tracked only during the import; WeakRefs, so a
// collection the modules drop is not kept alive by the count.
const loaded = [];
const counted = (Base) => class extends Base {
  constructor(...a) {
    super(...a);
    const at = new Error().stack.split('\n')[2]?.match(/\/desk\/bin\/(.+?):(\d+):\d+\)?$/);
    if (at) loaded.push({ at: `${at[1]}:${at[2]}`, ref: new WeakRef(this) });
  }
};
const [Map0, Set0] = [globalThis.Map, globalThis.Set];
Object.assign(globalThis, { Map: counted(Map0), Set: counted(Set0) });
const Q = await import(BIN);
Object.assign(globalThis, { Map: Map0, Set: Set0 });
const M = await import(join(BIN, '..', 'build-memo.mjs'));
// Each live loaded collection's entry count, summed by the line that made it.
const entries = () => {
  const by = {};
  for (const { at, ref } of loaded) { const c = ref.deref(); if (c) by[at] = (by[at] ?? 0) + c.size; }
  return by;
};
// `reads`: the screen's reads of its clock, which every refresh makes.
let now = Date.now(), reads = 0;
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode: () => {} });
let rereadFailed = false;
const outputHeard = new Set();
const output = { columns: 160, rows: 45, write(s) { if (s.includes('Could not reread')) rereadFailed = true; },
  on(_, f) { outputHeard.add(f); }, removeListener(_, f) { outputHeard.delete(f); } };
const listeners = () => input.listenerCount('data') + outputHeard.size;
// The usage probe and desk-env's login check each start a real child process, piped as desk-q's own
// nodeRun pipes it, so a child handle, pipe or listener either path keeps past its end is left after
// finish. A probe already running refuses a second, as the real probe's start lock does. `kids`: the
// children running now; `started`: how many each path started.
let kids = 0;
const started = { probe: 0, logins: 0 };
const child = (path, out) => new Promise((res) => {
  kids += 1; started[path] += 1;
  const p = spawn('echo', [out], { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  p.stdout.on('data', (d) => { text += d; });
  p.stderr.on('data', () => {});
  p.on('close', (code) => { kids -= 1; res({ code, out: text, err: '' }); });
});
let probing = false;
const probeWith = async ({ done }) => {
  if (probing) return { ran: false };
  probing = true;
  await child('probe', '');
  probing = false;
  done();
  return { ran: true };
};
M.holdReads();
const ui = Q.interactive({ input, output, start: { kind: 'overview', all: true }, exit: () => {}, opener: () => {}, refreshMs: 5, clock: () => { reads += 1; return now; },
  probeMs: PROBE_MS, probeWith, holdsReads: true,
  loginsWith: (a, done) => { child('logins', '{"logins":[]}').then(done); } });
const q = JSON.parse(readFileSync(QUEUE, 'utf8'));
const keys = Object.keys(q.tickets);
// Until the screen has refreshed twice from now: the second refresh's stamp is taken after this call.
async function refreshed() {
  for (let n = 0; n < 2; n++) { const r = reads; while (reads === r) await sleep(2); }
}
// One tick: the clock moves `step`, a ticket's stage and its log change, and the screen refreshes.
// Every other tick the screen shows Usage (key 6), whose login check runs once the clock has moved a
// minute, and the Queue (key 1) between them.
async function tick(i, step) {
  now += step;
  input.write(i % 2 ? '6' : '1');
  // A new ticket joins and the oldest leaves, so the queue keeps its size while its keys keep changing.
  if (i % NEW_EVERY === 0) { const k = `NEW-${i}`; q.tickets[k] = { key: k, state: 'triaged', stage: '1/9' }; keys.push(k); delete q.tickets[keys.shift()]; }
  const k = keys[i % keys.length];
  q.tickets[k].stage = `${(i % 9) + 1}/9`;
  writeFileSync(QUEUE, JSON.stringify(q));
  appendFileSync(join(LOGS, `${k}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `AUTOPILOT_STAGE: ${q.tickets[k].stage} step ${i}` }] } })}\n`);
  await refreshed();
}
// The heap in use outside V8's code and trusted spaces. Those hold machine code, bytecode and their tables,
// which V8 makes and drops by its own timing: a few hundred KB either way over the day run, on no cache's account.
const dataHeap = () => v8.getHeapSpaceStatistics().filter((x) => !/code|trusted/.test(x.space_name)).reduce((a, x) => a + x.space_used_size, 0);
// `data` is the least of DATA_SAMPLES collections a few turns apart: a refresh under way at one of them holds
// its half-made model there, which a later one no longer sees, while what the screen keeps is in every one.
const DATA_SAMPLES = 5;
// Measured once the reads a tick made stale have landed and its probe and login children have ended:
// one still out holds its answer in flight, and on a slow runner more are out at a mark, which moves a
// third's peak heap by the tenths of a MB the day projection carries across 43,200 refreshes. The clock
// and queue stand still meanwhile, so no refresh makes a read stale.
const mark = async (name, i) => {
  await M.readsLanded();
  while (kids > 0) await sleep(2);
  let data = Infinity;
  for (let n = 0; n < DATA_SAMPLES; n++) { gc(); gc(); data = Math.min(data, dataHeap()); await sleep(7); }
  gc(); gc();
  const m = process.memoryUsage();
  console.log(JSON.stringify({ mark: name, tick: i, rss: m.rss, heap: m.heapUsed, data, held: M.askedKeys().length, listeners: listeners(), entries: entries() }));
};
await sleep(500);
let i = 0;
// The first five minutes, at the screen's own pace.
for (; i < WARM_TICKS; i++) await tick(i, STEP_MS);
await mark('5min', i);
// The rest of the day in DAY_TICKS ticks, the clock moving further each one.
const step = (DAY_MS - WARM_TICKS * STEP_MS) / DAY_TICKS;
for (let j = 1; j <= DAY_TICKS; j++, i++) {
  await tick(i, step);
  if (j % MARK_EVERY === 0 && j < DAY_TICKS) await mark('day', i + 1);
}
await mark('24h', i);
// The reads the last tick made stale run as children of their own, and finish drops held reads without
// waiting for them: let them land first, so a read still running is not counted as left behind. The
// clock no longer moves, so no refresh starts another.
await M.readsLanded();
ui.finish(0);
// A child started before finish runs to its end; only what outlives it is left behind.
for (let n = 0; kids > 0 && n < 500; n++) await sleep(10);
await sleep(50);
console.log(JSON.stringify({ done: true, timers: timers() - timers0, listeners: listeners(), handles: newHandles(), rereadFailed, started }));
process.exit(0);
