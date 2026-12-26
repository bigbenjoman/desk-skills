// suite: batch state (every path batch-state.mjs builds under the state folder is a declared state path)
// layer: L1
// covers: desk/bin/batch-state.mjs
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_PATHS, statePath, openQuestion, parkApproval, readTriage } from '../desk/bin/batch-state.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The state-folder paths a source builds that are not declared: a path built on the state folder (a
// name holding "state" in any case: stateDir, batchStateDir, STATE) by join or resolve with it as any
// argument, a template string or a `+ '/…'`, all of which bypass STATE_PATHS; or a statePath call
// naming a path STATE_PATHS lacks. statePath's own join, on STATE_PATHS, is the one allowed.
const STATE = '[\\w.]*[sS][tT][aA][tT][eE]\\w*';
const BUILT = [
  new RegExp(`\\b(?:join|resolve)\\([^;\\n]*?\\b${STATE}\\s*,[^;\\n]*`, 'g'),
  new RegExp(`\`[^\`\\n]*\\$\\{\\s*${STATE}\\s*\\}\\/[^\`\\n]*\``, 'g'),
  new RegExp(`\\b${STATE}\\s*\\+\\s*['"\`]\\/[^;\\n]*`, 'g'),
];
function undeclared(src) {
  const out = [];
  for (const re of BUILT) for (const m of src.matchAll(re)) if (!/\bjoin\(\s*\w+\s*,\s*STATE_PATHS\[/.test(m[0])) out.push(m[0].trim());
  for (const m of src.matchAll(/statePath\(\s*\w+\s*,\s*['"]([^'"]+)['"]/g)) if (!Object.hasOwn(STATE_PATHS, m[1])) out.push(m[1]);
  return out;
}
const src = readFileSync(join(root, 'desk', 'bin', 'batch-state.mjs'), 'utf8');

// #881 AC4
t('#881 batch-state.mjs builds no state-folder path outside STATE_PATHS', undeclared(src), []);
t('#881 it builds every declared one through statePath', Object.keys(STATE_PATHS).filter((n) => !src.includes(`statePath(stateDir, '${n}'`)), []);
t('#881 a join on the state folder is named', undeclared("const f = join(stateDir, 'fixtures', `${t}.json`);"), ["join(stateDir, 'fixtures', `${t}.json`)"]);
t('#881 a join on a differently cased state folder is named', undeclared("join(batchStateDir, 'x')"), ["join(batchStateDir, 'x')"]);
t('#881 a template path under the state folder is named', undeclared('const p = `${stateDir}/fixtures/${t}`;'), ['`${stateDir}/fixtures/${t}`']);
t('#881 the state folder as a later argument, in a later template slot, or concatenated is named',
  ["resolve(base, stateDir, 'x')", 'f(`${root}/${stateDir}/x`)', "stateDir + '/x'"].flatMap(undeclared),
  ["resolve(base, stateDir, 'x')", '`${root}/${stateDir}/x`', "stateDir + '/x'"]);
t('#881 statePath takes a key with $ literally', statePath('/s', 'parks', 'A$&1'), '/s/parks/A$&1.json');
t('#881 a statePath call naming an undeclared path is named', undeclared("statePath(stateDir, 'fixtures', t)"), ['fixtures']);
let refused = null;
try { statePath('/s', 'fixtures', 'A-1'); } catch (e) { refused = e.message; }
t('#881 statePath refuses an undeclared path', refused, 'not a declared state path: fixtures');
t('#881 statePath fills in the ticket', statePath('/s', 'parks', 'A-1'), '/s/parks/A-1.json');

// The readers still find their files.
const dir = scratch('batch-state-');
try {
  for (const d of ['parks', 'answers', 'triage']) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'parks', 'A-1.json'), JSON.stringify({ question: 'q?', approve: { kind: 'jira-comment', target: 'A-1', body: 'b' } }));
  writeFileSync(join(dir, 'triage', 'A-1.json'), JSON.stringify({ lane: 'A' }));
  t('openQuestion reads the park file', openQuestion(dir, 'A-1'), 'q?');
  t('parkApproval reads its approve', parkApproval(dir, 'A-1', 'q?').approve?.body, 'b');
  t('readTriage reads the triage record', readTriage(dir, 'A-1'), { lane: 'A' });
  writeFileSync(join(dir, 'answers', 'A-1.txt'), 'yes');
  t('an answer beside it closes the question', openQuestion(dir, 'A-1'), null);
} finally { rmSync(dir, { recursive: true, force: true }); }

// A ticket's blockers read the same from held_by as a pipe-joined string, as a queue written before
// the holds list has it, and from the holds list alone, in the order they were added.
{
  const { blockersOf } = await import('../desk/bin/queue-states.mjs');
  const { holdsKept, heldBehindOf, epicChildren, stoppedHold } = await import('../desk/bin/batch-state.mjs');
  const park = { kind: 'hold', question: 'held behind its blockers' };
  for (const [form, held] of [['a pipe-joined held_by', { held_by: 'B|A' }], ['a holds list', { holds: ['B', 'A'] }]]) {
    const q = { epic: 'E', tickets: { A: { key: 'A', state: 'running' }, B: { key: 'B', state: 'running' },
      C: { key: 'C', state: 'parked', park, ...held }, D: { key: 'D', state: 'parked', park, held_by: 'C|E' } } };
    t(`${form}: the blockers in the order they were added`, blockersOf(q.tickets.C), ['B', 'A']);
    t(`${form}: the ticket keeps its holds`, holdsKept(q.tickets.C), true);
    t(`${form}: so it is not a stopped hold`, stoppedHold(q.tickets.C), false);
    t(`${form}: tickets held behind A, through the chain`, [...heldBehindOf(q, 'A')], ['C', 'D']);
    t(`${form}: the epic's children leave out the one held behind the epic`, epicChildren(q).map((x) => x.key), ['A', 'B', 'C']);
  }
  t('held_by wins over a holds list beside it', blockersOf({ held_by: null, holds: ['A'] }), []);
  t('a ticket with neither has no blockers', blockersOf({ key: 'X' }), []);
}

// What holds an epic batch's epic PR: a deferred child holds nothing (AC1), nor does a child parked until
// a commit is on main (AC2); any other unfinished child holds it (AC4), a hold on a merged sibling
// included, and each holding child is named with why (AC3).
{
  const { epicChildren, epicDue, epicHolders, epicHoldersText, deferredMovable } = await import('../desk/bin/batch-state.mjs');
  const park = { kind: 'hold', question: 'held behind its blockers' };
  const merged = { state: 'done', result: { pr: 7 }, merged_at: '2026-12-06T10:00:00Z' };
  const epic = (tickets) => ({ epic: 'E', base: 'feat/E', tickets });
  const q1 = epic({ A: { key: 'A', ...merged }, D: { key: 'D', state: 'triaged', deferred: true } });
  t('AC1 a deferred child is no child', epicChildren(q1).map((x) => x.key), ['A']);
  t('AC1 so the epic PR is due', epicDue(q1), true);
  const started = epic({ A: { key: 'A', ...merged }, D: { key: 'D', state: 'running', deferred: true, worktree: '/w/D' } });
  t('AC1 a deferred child already started holds nothing either', epicDue(started), true);
  t('but only one not started and not parked may be moved', [q1.tickets.D, started.tickets.D, { key: 'P', state: 'parked', deferred: true }].map(deferredMovable), [true, false, false]);
  const onMain = (sha, wait) => ({ state: 'parked', park: { question: 'needs B on main', clears_when: { kind: 'commit-on', sha, branch: 'main' } }, ...(wait ? { promotion_wait: wait } : {}) });
  const q2 = epic({ B: { key: 'B', ...merged }, A: { key: 'A', ...onMain('4f2a9c1', '4f2a9c1') } });
  t('AC2 a child parked until a commit on the base is on main is no child', epicChildren(q2).map((x) => x.key), ['B']);
  t('AC2 so the epic PR is due', epicDue(q2), true);
  t('a child parked until a commit not on the base is on main still holds it', epicChildren(epic({ B: { key: 'B', ...merged }, A: { key: 'A', ...onMain('4f2a9c1') } })).map((x) => x.key), ['B', 'A']);
  t('so does one whose park has moved on to another commit', epicChildren(epic({ B: { key: 'B', ...merged }, A: { key: 'A', ...onMain('99aa001', '4f2a9c1') } })).map((x) => x.key), ['B', 'A']);
  const q3 = epic({ B: { key: 'B', ...merged }, A: { key: 'A', state: 'parked', park, held_by: 'B' } });
  t('a child held behind a sibling merged into the base still holds it, as that hold is released at the merge', epicChildren(q3).map((x) => x.key), ['B', 'A']);
  const q4 = epic({ B: { key: 'B', state: 'done', result: { pr: null } }, A: { key: 'A', state: 'parked', park, held_by: 'B' } });
  t('a parked child held behind a sibling done with no PR still holds it', epicDue(q4), false);
  const q5 = epic({ A: { key: 'A', ...merged }, C: { key: 'C', state: 'triaged' } });
  t('AC4 an ordinary unfinished child holds it as before', epicDue(q5), false);
  const q6 = epic({ A: { key: 'A', state: 'done', result: { pr: 9 } }, C: { key: 'C', state: 'triaged' }, R: { key: 'R', state: 'running' },
    H: { key: 'H', state: 'parked', park, held_by: 'C' }, P: { key: 'P', state: 'parked', park: { question: 'which colour?' } }, D: { key: 'D', state: 'triaged', deferred: true } });
  t('AC3 each holding child is named with why', epicHoldersText(epicHolders(q6)),
    'A (PR #9 not merged into feat/E), C (not started), R (running), H (held behind C), P (parked for you)');
  t('DS-1861 AC2 a parked child whose step is someone else\'s is parked for them, by name', epicHoldersText(epicHolders(q6, (x) => (x.key === 'P' ? 'Chris Anthony' : null))).split('), ').at(-1),
    'P (parked for Chris Anthony)');
  const { epicHoldHead } = await import('../desk/bin/desk-q-model.mjs');
  t('desk-q shows no line for a batch that is no epic batch', epicHoldHead({ batch: 'E', q: { epic: 'E', feature: true, base: 'feat/E', tickets: q6.tickets } }), []);
  t('AC3 desk-q names each holding child of a repo\'s epic batch, and why', epicHoldHead({ batches: [{ batch: null, q: { tickets: {} } }, { batch: 'E', slug: 'acme__none', stateDir: join(scratch('epic-hold-'), 'state'), q: q6 }] }),
    ['batch E: epic PR held by A (PR #9 not merged into feat/E), C (not started), R (running), H (held behind C), P (parked for you)']);
  t('desk-q shows no line for an epic PR nothing holds', epicHoldHead({ batch: 'E', q: q1 }), []);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
