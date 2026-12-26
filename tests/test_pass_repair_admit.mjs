// suite: pass: a red base's repair ticket is admitted only once the base's current head failed too
// layer: L1
// covers: desk/bin/pass/repair-admit.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headRead, headWait, redRunHolds } from '../desk/bin/pass/repair-admit.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const OLD = 'a'.repeat(40), HEAD = 'b'.repeat(40);
const red = (...names) => ({ branch: 'main', sha: OLD, checks: names.map((name) => ({ name, sha: OLD, url: null })) });
const run = (name, conclusion, completed = null) => ({ name, status: conclusion ? 'completed' : 'in_progress', conclusion, completed });
// The reads of a base whose head HEAD has `runs` (null: unread), as base-red.mjs ghRead gives them.
// `push`: its push workflow runs; `mins`: how long ago the head was first read; `work`: what a pass there ran.
const NOW = Date.parse('2026-12-26T12:00:00Z');
const head = (runs, { push = [], mins = 0, work = 'ran' } = {}) => ({ tip: () => ({ sha: HEAD, parent: OLD }), runs: (sha) => (sha === HEAD ? runs : [run('tests', 'failure')]),
  waiting: () => push, seen: () => NOW - mins * 60e3, work: () => work });

// ---- the head's newest completed run decides ---------------------------------------------------------
t('an old failure followed by a newer pass on the head: no ticket',
  headWait(red('tests'), head([run('tests', 'success')])), 'main\'s head bbbbbbbbbbbb passed "tests", so the older failure needs no repair');
t('the head failed: a ticket', headWait(red('tests'), head([run('tests', 'failure')])), null);
t('the head timed out: a ticket', headWait(red('tests'), head([run('tests', 'timed_out')])), null);
const waits = 'main\'s head bbbbbbbbbbbb has no run of "tests" that passed or failed yet, so desk waits for one and does not go by the older failure';
t('the head\'s run still going: waits', headWait(red('tests'), head([run('tests', null)])), waits);
t('the head with no run of the check yet: waits', headWait(red('tests'), head([run('lint', 'failure')])), waits);
t('the head\'s only run cancelled: waits', headWait(red('tests'), head([run('tests', 'cancelled')])), waits);
t('two runs on the head: the newest completed one counts, a pass',
  headWait(red('tests'), head([run('tests', 'failure', '2026-12-26T01:00:00Z'), run('tests', 'success', '2026-12-26T02:00:00Z')])) === null, false);
t('and a failure', headWait(red('tests'), head([run('tests', 'success', '2026-12-26T01:00:00Z'), run('tests', 'failure', '2026-12-26T02:00:00Z')])), null);

// ---- a check skipped on the head has no run to come, so the older failure stands --------------------------
t('the check skipped on the head: a ticket', headWait(red('tests'), head([run('tests', 'skipped')])), null);
t('skipped, with another red check still going: waits for that one',
  headWait(red('lint', 'tests'), head([run('lint', 'skipped'), run('tests', null)])), waits);

// ---- a pass that ran no work, as one the base is still red past ---------------------------------------------
t('the head passed but ran no work: a ticket', headWait(red('tests'), head([run('tests', 'success')], { work: 'none' })), null);
t('that pass, with another red check still going: waits for that one',
  headWait(red('lint', 'tests'), head([run('lint', 'success'), run('tests', null)], { work: 'none' })), waits);

// ---- no result on the head, and none to come ----------------------------------------------------------------
{
  const at = (runs, o) => headWait(red('tests'), head(runs, o), { now: NOW });
  const done = [{ id: '1', status: 'completed' }], going = [{ id: '1', status: 'queued' }];
  t('no run of the check 30 minutes on, every push run ended: a ticket', at([run('lint', 'success')], { push: done, mins: 30 }), null);
  t('nor any push run at all: a ticket', at([], { mins: 30 }), null);
  t('only a cancelled run 30 minutes on: a ticket', at([run('tests', 'cancelled')], { push: done, mins: 30 }), null);
  t('short of 30 minutes: waits', at([run('lint', 'success')], { push: done, mins: 29 }), waits);
  t('a push run still to end: waits', at([], { push: going, mins: 300 }), waits);
  t('the push runs unread: waits', at([], { push: null, mins: 300 }), waits);
  t('the check\'s own run still going: waits, however long', at([run('tests', null)], { push: done, mins: 300 }), waits);
}

// ---- when the head was first read ---------------------------------------------------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), 'repair-admit-'));
  const kept = () => { try { return JSON.parse(readFileSync(join(dir, 'base-tip.json'), 'utf8')); } catch { return null; } };
  headRead('o/r', 'main', dir, true).seen(HEAD);
  t('a dry run keeps no record of the head', kept(), null);
  headRead('o/r', 'main', dir, false).seen(HEAD);
  t('a pass keeps the head it first read', kept()?.sha, HEAD);
  writeFileSync(join(dir, 'base-tip.json'), JSON.stringify({ branch: 'main', sha: HEAD, at: '2026-12-26T01:00:00Z' }));
  t('and goes by that time while the head stands', headRead('o/r', 'main', dir, false).seen(HEAD), Date.parse('2026-12-26T01:00:00Z'));
  rmSync(dir, { recursive: true, force: true });
}

// ---- more than one red check ----------------------------------------------------------------------------
t('one of two red checks failed on the head, the other still going: a ticket', headWait(red('lint', 'tests'), head([run('lint', 'failure'), run('tests', null)])), null);
t('one passed on the head, the other still going: waits for the other', headWait(red('lint', 'tests'), head([run('lint', 'success'), run('tests', null)])), waits);

// ---- unread ---------------------------------------------------------------------------------------------
t('the head\'s runs unread: waits, and says so', headWait(red('tests'), head(null)),
  'the runs on main\'s head bbbbbbbbbbbb could not be read, so desk waits and reads them again on the next pass');
t('the head itself unread: waits, and says so', headWait(red('tests'), { tip: () => null, runs: () => { throw new Error('no head to read runs of'); } }),
  'the runs on main\'s head could not be read, so desk waits and reads them again on the next pass');

// ---- whether a red run holds a merged repair -------------------------------------------------------------
{
  const M = 'c'.repeat(40);
  const w = { key: 'base-red-main-1', pr_status: { merge_commit: M } };
  const holds = (out, row = w) => { const r = redRunHolds({ shOut: () => out, repo: 'o/r', red: red('tests') }, row); return `${r.holds} ${r.why ?? null}`; };
  t('a red commit ahead of the merge holds it', holds({ ok: true, out: 'ahead\n' }), 'true null');
  t('one behind it does not', holds({ ok: true, out: 'behind\n' }), 'false null');
  t('an unread compare is neither', holds({ ok: false, out: '' }), 'null the compare of aaaaaaaaaaaa with it could not be read');
  t('nor is an unread merge commit', holds({ ok: false, out: '' }, { key: 'base-red-main-1', result: { pr: 5 } }), 'null the merge commit of base-red-main-1\'s PR could not be read');
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
