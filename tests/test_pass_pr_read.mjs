// suite: pass PR read (where the pass's status read of a PR takes its view from: the tick, the mirror or GitHub)
// layer: L1
// covers: desk/bin/pass/pr-read.mjs
// The tick's read answers a PR with no GitHub read unless its worker just finished; with no mirror the
// read is live, and only a first read this pass is live to compare. No process starts: `run` is a stub.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-read-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'no-machine.md');
process.env.DESK_MIRROR_DIR = join(T, 'no-mirror');
const { prView, finishedAt } = await import('../desk/bin/pass/pr-read.mjs');

const args = ['pr', 'view', '7'];
const ticked = { state: 'OPEN', headRefOid: 'tick' };
const setup = (earlier) => {
  const calls = [];
  return {
    calls,
    o: { repo: 'o/r', args, tick: new Map([[7, ticked]]), before: () => earlier, run: (a, opts) => { calls.push([a, opts]); return JSON.stringify({ state: 'OPEN', headRefOid: 'live' }); } },
  };
};

let s = setup(undefined);
t('a PR the tick covers is its read, copied, with no GitHub read', [prView(7, s.o), s.calls.length], [{ v: ticked, copied: true, live: false }, 0]);
s = setup(undefined);
const r = prView(7, { ...s.o, finished: 0 });
t('a finished read drops the PR from the tick and reads it from GitHub, live', [r, s.calls.length, s.o.tick.has(7)], [{ v: { state: 'OPEN', headRefOid: 'live' }, copied: false, live: true }, 1, false]);
s = setup('answered');
t('a read this pass already made is not live to compare', prView(7, { ...s.o, finished: 0 })?.live, false);
s = setup(undefined);
s.o.run = () => 'not json';
t('an answer that does not parse is a failed read', prView(7, { ...s.o, finished: 0 }), null);
t('a ticket with no log has an unknown finish, 0', finishedAt(join(T, 'state'), 'X-1'), 0);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
