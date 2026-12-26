// suite: desk-ui worker threads: at exit (a process that ends while a thread is loading or reading), collecting garbage between calls, and closing an idle one
// layer: L2
// covers: desk/bin/desk-ui-offthread.mjs
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-offthread-');
const at = (name) => join(T, name);
const file = (name, text) => { writeFileSync(at(name), text); return at(name); };
const OFF = new URL('../desk/bin/desk-ui-offthread.mjs', import.meta.url).href;
const hold = (ms) => `for (const end = Date.now() + ${ms}; Date.now() < end;);`;
// V8 aborts when a thread is ended inside a module that waited on another's top-level await, as loads.mjs does.
file('awaits.mjs', 'await null;\n');
const LOADS = file('loads.mjs', `import './awaits.mjs';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.STARTED, '');\n${hold(700)}\nexport const read = (name) => writeFileSync(${JSON.stringify(T)} + '/' + name, '');\n`);
const READS = file('reads.mjs', `import { writeFileSync } from 'node:fs';\nexport function read() { writeFileSync(process.env.STARTED, ''); ${hold(60_000)} }\n`);
const IDLE = file('idle.mjs', 'export const read = () => 1;\n');
// Ends with code 3 once the thread is inside the module, a second call queued behind the first, or once
// an idle one has answered.
const CHILD = file('child.mjs', `import { existsSync } from 'node:fs';
const { offThread } = await import(${JSON.stringify(OFF)});
const read = offThread(process.argv[2], 'read');
const call = read('first');
call.catch(() => {});
if (process.env.STARTED) {
  read('second').catch(() => {});
  setInterval(() => { if (existsSync(process.env.STARTED)) process.exit(3); }, 5);
} else { await call; process.exit(3); }
`);
const ends = (module, started) => new Promise((resolve) => {
  const env = { ...process.env, ...(started ? { STARTED: at(started) } : {}) };
  const c = spawn(process.execPath, [CHILD, pathToFileURL(module).href], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  const from = performance.now();
  let err = '';
  c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code, signal) => resolve({ end: signal ?? code, err: err.trim().slice(0, 400), ms: performance.now() - from }));
});
const [loading, reading, idle] = await Promise.all([ends(LOADS, 'loading'), ends(READS, 'reading'), ends(IDLE)]);
t('a process that ends while a thread loads its modules exits with its own code', [loading.end, loading.err], [3, '']);
t('the call the thread was in is finished', existsSync(at('first')), true);
t('a call still waiting its turn is not started', existsSync(at('second')), false);
t('a thread that never answers holds the exit for its cap, not for good', [reading.end, reading.ms >= 4500, reading.ms < 30_000], [3, true, true]);
t('a thread with no call out does not hold the exit', [idle.end, idle.ms < 4500], [3, true]);
// A thread keeps no garbage between calls, and an idle one is closed.
const { offThread } = await import(OFF);
const litter = offThread(pathToFileURL(file('litter.mjs', `import { getHeapStatistics } from 'node:v8';
export function read() { const used = getHeapStatistics().used_heap_size / 1048576; let a = []; for (let i = 0; i < 100; i++) a.push(new Array(131072).fill(i + 0.5)); a = null; return used; }
`)).href, 'read');
const used = [];
for (let i = 0; i < 8; i++) used.push(await litter());
t('a thread starts each call without the last ones\' garbage', Math.max(...used) < 70, true);
const resting = offThread(pathToFileURL(file('which.mjs', `import { threadId } from 'node:worker_threads';\nexport const read = () => threadId;\n`)).href, 'read', { idleMs: 150 });
const was = await resting();
t('a thread called again within its idle time is kept', await resting() === was, true);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
for (let i = 0; resting.host() && i < 100; i++) await pause(50);
t('an idle thread is closed', resting.host(), null);
t('and the next call starts another', await resting() !== was, true);
const slow = offThread(pathToFileURL(file('slow.mjs', `export const read = async (ms) => { await new Promise((r) => setTimeout(r, ms)); return 'read'; };\n`)).href, 'read', { idleMs: 100 });
await slow(1);
t('a read longer than the idle time is not cut off', await slow(500), 'read');
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
