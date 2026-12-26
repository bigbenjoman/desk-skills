// suite: desk-ui worker threads at exit (a process that ends while a thread is loading or reading)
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
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
