// suite: desk-ui's off-thread runner: a process that exits while its worker thread is in a call ends cleanly
// layer: L2
// covers: desk/bin/desk-ui-offthread.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-offthread-');
const at = (f) => join(T, f);
const spin = (ms) => `{ const end = Date.now() + ${ms}; while (Date.now() < end); }`;
writeFileSync(at('awaits.mjs'), 'await null;\n');
// Its body, which says it has begun and then holds the thread, runs once awaits.mjs has settled: the
// moment a stopped thread aborts the process.
writeFileSync(at('model.mjs'), `import './awaits.mjs';
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(at('importing'))}, '');
${spin(300)}
export const read = (name) => writeFileSync(${JSON.stringify(T)} + '/' + name, '');
`);
writeFileSync(at('main.mjs'), `import { existsSync } from 'node:fs';
import { offThread } from ${JSON.stringify(new URL('../desk/bin/desk-ui-offthread.mjs', import.meta.url).href)};
const read = offThread(${JSON.stringify(new URL(`file://${at('model.mjs')}`).href)}, 'read');
read('first').catch(() => {});
read('second').catch(() => {});
setInterval(() => { if (existsSync(${JSON.stringify(at('importing'))})) process.exit(7); }, 5);
`);
const r = spawnSync(process.execPath, [at('main.mjs')], { encoding: 'utf8', timeout: 60_000 });
t('an exit during the thread\'s import ends with its own code, not an abort', [r.status, r.signal, /Fatal error/.test(r.stderr)], [7, null, false]);
t('the call the thread was in is finished', existsSync(at('first')), true);
t('a call still waiting its turn is not started', existsSync(at('second')), false);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
