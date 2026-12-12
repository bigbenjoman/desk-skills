// suite: text shortening (a cut never ends in half an emoji, and queue.mjs prints JSON jq reads whatever the queue holds)
// layer: L2
// covers: desk/bin/cut-text.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clipText, cutText } from '../desk/bin/cut-text.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

t('DS-1591 AC1 a cut inside an emoji stops before it', cutText('ab🧪cd', 3), 'ab');
t('DS-1591 AC1 a cut after it keeps it', cutText('ab🧪cd', 4), 'ab🧪');
t('DS-1591 AC1 a cut before it is as slice', cutText('ab🧪cd', 2), 'ab');
t('DS-1591 AC1 text within the length is whole, an emoji at its end included', [cutText('ab🧪', 4), cutText('ab🧪', Infinity), cutText('', 9)], ['ab🧪', 'ab🧪', '']);
t('DS-1591 AC1 no length of a run of emoji ends in half of one', Array.from({ length: 9 }, (_, n) => cutText('🏁🧪🚀👀', n)).every((s) => s.isWellFormed()), true);
t('DS-1591 AC1 clipText ends in an ellipsis within the length, and leaves shorter text alone', [clipText('abc🧪def', 5), clipText('abc🧪', 5)], ['abc…', 'abc🧪']);

// A ticket whose summary was cut to 200 units inside an emoji before it was saved, as studia-web's queue held.
const T = scratch('desk-cut-text-');
const FILE = join(T, 'queue.json');
const HALF = `${'x'.repeat(199)}🧪`.slice(0, 200);
mkdirSync(join(T, 'home'));
writeFileSync(FILE, JSON.stringify({ version: 1, batch: 'b', tickets: { 'A-1': { key: 'A-1', state: 'done', result: { summary: HALF } } } }));
const env = { PATH: process.env.PATH, HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_QUEUE: FILE };
const queue = (...args) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '../desk/bin/queue.mjs'), ...args], { encoding: 'utf8', cwd: T, env });
for (const [args, path] of [[['list', '--json'], '.tickets["A-1"].result.summary'], [['get', 'A-1'], '.result.summary']]) {
  const out = queue(...args);
  const jq = spawnSync('jq', ['-r', path], { input: out.stdout, encoding: 'utf8', env });
  t(`DS-1591 AC2 jq reads queue.mjs ${args[0]} with half an emoji in the queue`, [out.status, jq.status, jq.stderr], [0, 0, '']);
  t(`DS-1591 AC2 and the summary ${args[0]} prints is the rest of it, with U+FFFD for the half`, jq.stdout, `${'x'.repeat(199)}�\n`);
}

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
