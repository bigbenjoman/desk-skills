// suite: desk-ui worker threads: at exit (a process that ends while a thread is loading or reading), their memory cap, and closing an idle one
// layer: L2
// covers: desk/bin/desk-ui-offthread.mjs
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-offthread-');
const file = (name, text) => { writeFileSync(join(T, name), text); return join(T, name); };
const OFF = new URL('../desk/bin/desk-ui-offthread.mjs', import.meta.url).href;
const hold = (ms) => `for (const end = Date.now() + ${ms}; Date.now() < end;);`;
// V8 aborts when a thread is ended inside a module that waited on another's top-level await, as loads.mjs does.
file('awaits.mjs', 'await null;\n');
const LOADS = file('loads.mjs', `import './awaits.mjs';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.STARTED, '');\n${hold(700)}\nexport const read = () => 1;\n`);
const READS = file('reads.mjs', `import { writeFileSync } from 'node:fs';\nexport function read() { writeFileSync(process.env.STARTED, ''); ${hold(60_000)} }\n`);
const IDLE = file('idle.mjs', 'export const read = () => 1;\n');
// Ends with code 3 once the thread is inside the module, or once an idle one has answered.
const CHILD = file('child.mjs', `import { existsSync } from 'node:fs';
const { offThread } = await import(${JSON.stringify(OFF)});
const call = offThread(process.argv[2], 'read')();
call.catch(() => {});
if (process.env.STARTED) setInterval(() => { if (existsSync(process.env.STARTED)) process.exit(3); }, 5);
else { await call; process.exit(3); }
`);
const ends = (module, started) => new Promise((resolve) => {
  const env = { ...process.env, ...(started ? { STARTED: join(T, started) } : {}) };
  const c = spawn(process.execPath, [CHILD, pathToFileURL(module).href], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  const from = performance.now();
  let err = '';
  c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code, signal) => resolve({ end: signal ?? code, err: err.trim().slice(0, 400), ms: performance.now() - from }));
});
const [loading, reading, idle] = await Promise.all([ends(LOADS, 'loading'), ends(READS, 'reading'), ends(IDLE)]);
t('a process that ends while a thread loads its modules exits with its own code', [loading.end, loading.err], [3, '']);
t('a thread that never answers holds the exit for its cap, not for good', [reading.end, reading.ms >= 4500, reading.ms < 30_000], [3, true, true]);
t('a thread with no call out does not hold the exit', [idle.end, idle.ms < 4500], [3, true]);
// Each thread's heap is capped, one that runs out is followed by one with a larger cap, and an idle one is closed.
const { offThread } = await import(OFF);
const USES = pathToFileURL(file('uses.mjs', `import { resourceLimits, threadId } from 'node:worker_threads';
const kept = [];
export function read(mb = 0) { for (let i = 0; i < mb; i++) kept.push(new Array(131072).fill(i + 0.5)); return { cap: resourceLimits.maxOldGenerationSizeMb, young: resourceLimits.maxYoungGenerationSizeMb, thread: threadId }; }
`)).href;
const small = offThread(USES, 'read', { heapMb: 40 });
const first = await small();
t('a thread starts with the cap it is given, and a capped young generation', [first.cap, first.young > 0 && first.young <= 32], [40, true]);
t('a thread has a cap when none is given', (await offThread(USES, 'read')()).cap <= 1024, true);
const over = await small(60).then(() => 'answered', (e) => e.code);
t('a read past the cap fails alone', over, 'ERR_WORKER_OUT_OF_MEMORY');
t('and the next call runs in a thread with twice the cap', (await small()).cap, 80);
t('which the same read fits in', (await small(60)).cap, 80);
const growing = offThread(USES, 'read', { heapMb: 200 });
const caps = [];
for (let i = 0; i < 12; i++) { caps.push((await growing(60)).cap); await new Promise((r) => { setTimeout(r, 60); }); }
t('a reader whose state grows moves to a larger cap before it nears its own', [caps[0], caps.at(-1) > 200], [200, true]);
const litter = offThread(pathToFileURL(file('litter.mjs', `import { getHeapStatistics } from 'node:v8';
export function read() { const used = getHeapStatistics().used_heap_size / 1048576; let a = []; for (let i = 0; i < 100; i++) a.push(new Array(131072).fill(i + 0.5)); a = null; return used; }
`)).href, 'read');
const used = [];
for (let i = 0; i < 8; i++) used.push(await litter());
t('a thread starts each call without the last ones\' garbage', Math.max(...used) < 70, true);
const resting = offThread(USES, 'read', { idleMs: 150 });
const was = (await resting()).thread;
t('a thread called again within its idle time is kept', (await resting()).thread === was, true);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
for (let i = 0; resting.host() && i < 100; i++) await pause(50);
t('an idle thread is closed', resting.host(), null);
t('and the next call starts another', (await resting()).thread !== was, true);
const slow = offThread(pathToFileURL(file('slow.mjs', `export const read = async (ms) => { await new Promise((r) => setTimeout(r, ms)); return 'read'; };\n`)).href, 'read', { idleMs: 100 });
await slow(1);
t('a read longer than the idle time is not cut off', await slow(500), 'read');
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
