// suite: pass: a red base's stalled repair is followed by a fixing PR, else replaced by a second repair
// layer: L1
// covers: desk/bin/pass/base-repair-stalled.mjs
import { repairStall, passesRed, stalledRepair } from '../desk/bin/pass/base-repair-stalled.mjs';
import { baseRedKey, isBaseRedKey } from '../desk/bin/desk-env.mjs';
import { unpushedRepair } from '../desk/bin/pass/repair-superseded.mjs';
import { repairTicket } from '../desk/bin/base-red.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-11-27T18:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const RED_SHA = 'a'.repeat(40);
const red = { branch: 'main', sha: RED_SHA, since: '2026-11-27T10:00:00Z', checks: [{ name: 'test (1/6)' }, { name: 'lint' }] };
const run = (name, conclusion, extra = {}) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, ...extra });
const passing = [run('test (1/6)', 'SUCCESS'), run('lint', 'SUCCESS')];
const key = 'base-red-main-20261127100000';
const repair = (over = {}) => ({ key, state: 'running', stage: '3', progress_at: ago(5), idle_passes: 0, ...over });
const reads = (prs, contains = () => true) => {
  const seen = { prs: 0, contains: [] };
  return { seen, openPrs: () => { seen.prs++; return prs; }, contains: (h) => { seen.contains.push(h); return contains(h); } };
};
const decide = (r, prs = [], more = {}) => { const x = reads(prs, more.contains); return { d: stalledRepair({ repair: r, red, now: NOW, ...x, ...more, contains: x.contains }), seen: x.seen }; };

// ---- the second repair's key -------------------------------------------------------------------------
t('the second repair of a spell is the spell key suffixed -2', baseRedKey('main', red.since, 2), `${key}-2`);
t('it is a repair key of the base, as the spell key is', `${isBaseRedKey(key, 'main')} ${isBaseRedKey(`${key}-2`, 'main')}`, 'true true');
t('not of another base, and -1 or a ticket ending in a number is not one', `${isBaseRedKey(`${key}-2`, 'dev')} ${isBaseRedKey(`${key}-1`, 'main')} ${isBaseRedKey('DS-1125', 'main')}`, 'false false false');
{
  const long = `feature/${'x'.repeat(120)}`;
  const k2 = baseRedKey(long, red.since, 2);
  t('a long branch keeps its second key within 100 characters, still read as a repair key', `${k2.length <= 100} ${k2.endsWith('-2')} ${isBaseRedKey(k2, long)}`, 'true true true');
  // A slug that fits beside the spell, but not with -2 as well: the second key is cut, so it is matched whole.
  const edge = 'y'.repeat(75);
  const k1 = baseRedKey(edge, red.since), e2 = baseRedKey(edge, red.since, 2);
  const scope = { isRepair: (k) => isBaseRedKey(k, edge), repairKey: k1, secondKey: e2 };
  const left = (k) => ({ key: k, state: 'failed' });
  t('the push-fix step takes the spell\'s second repair whose key was cut, and only its own two',
    `${e2.startsWith(`${k1}-`)} ${unpushedRepair(left(e2), scope)} ${unpushedRepair(left(k1), scope)} ${unpushedRepair(left(baseRedKey(edge, red.since, 3)), scope)}`, 'false true true false');
}

// ---- AC3: a repair running and making progress: nothing changes ------------------------------------------
{
  const { d, seen } = decide(repair());
  t('AC3 a running repair that is progressing is live, and no PR is read', `${d.live?.key} ${seen.prs}`, `${key} 0`);
}
t('a repair quiet in its log but within its progress deadline is live', repairStall(repair({ idle_passes: 5, progress_at: ago(30) }), NOW), null);
t('a repair past its deadline whose log still grows is live', repairStall(repair({ idle_passes: 0, progress_at: ago(120) }), NOW), null);
t('a repair waiting on a usage limit or the test lock is live',
  `${repairStall(repair({ idle_passes: 9, progress_at: ago(120), usage_paused: { type: 'five_hour' } }), NOW)} ${repairStall(repair({ idle_passes: 9, progress_at: ago(120), suite_wait_since: NOW - 60_000 }), NOW)}`, 'null null');
t('a repair waiting for a slot, or done with its PR open, is live',
  `${repairStall(repair({ state: 'triaged' }), NOW)} ${repairStall(repair({ state: 'done', result: { pr: 12 } }), NOW)}`, 'null null');
t('Stage 5 has the longer progress deadline', repairStall(repair({ stage: '5', idle_passes: 6, progress_at: ago(60) }), NOW), null);
t('a repair quiet for fewer passes than the pass stops a worker at is live, past its deadline or not',
  repairStall(repair({ idle_passes: 5, progress_at: ago(120) }), NOW), null);
{
  const TIP = 'f'.repeat(40);
  const closed = (over = {}) => repair({ state: 'done', closed_superseded: 'yes', closed_at: ago(10), closed_tip: TIP, ...over });
  // The PR that landed its fix named: doneByFields records its merge as merged_at, with done_by.
  const named = () => closed({ merged_at: ago(12), done_by: { pr: 41, why: 'it fixed the red main this repair was for' } });
  const seenFix = [];
  const onFix = (yes) => (x) => { seenFix.push(x.closed_tip); return yes; };
  t('one the pass closed as superseded, or done by another PR, is not dead while no red check has failed on a commit holding its fix, nor one handed to its next session',
    `${repairStall(closed(), NOW, undefined, onFix(false))} ${repairStall(named(), NOW, undefined, onFix(false))} ${repairStall(repair({ state: 'done', done_by: { pr: 3 } }), NOW, undefined, onFix(true))} ${repairStall(repair({ state: 'done', handoff: { stage: '7' } }), NOW)}`, 'null null null null');
  t('the fix is asked of by the tip it was closed on', seenFix.join(' '), `${TIP} ${TIP}`);
  t('read with no redOnFix (an unread history) it holds the red, as before', repairStall(closed(), NOW), null);
  const DEAD = 'closed as superseded, and a red check has failed since on a commit holding its fix';
  t('a superseded repair whose fix a red check has failed on is dead: the red outlived it', repairStall(closed(), NOW, undefined, onFix(true)), DEAD);
  t('so is one closed naming the PR that landed its fix, though that PR\'s merge is recorded as merged_at', repairStall(named(), NOW, undefined, onFix(true)), DEAD);
  {
    const { d } = decide(named(), [], { redOnFix: onFix(true) });
    t('so a second repair is admitted for it', d.admit, DEAD);
  }
  {
    // The red carried down from the fix's parent while the fix's own checks still run: not on the fix.
    const { d, seen } = decide(closed(), [], { redOnFix: onFix(false) });
    t('a red only read below the fix (its checks still running) admits nothing, and reads no PR', `${d.live?.key} ${seen.prs}`, `${key} 0`);
  }
  {
    const second = (over) => ({ ...named(), key: `${key}-2`, ...over });
    const a = stalledRepair({ repair: repair({ state: 'failed' }), second: second(), red, now: NOW, openPrs: () => [], contains: () => true, redOnFix: onFix(false) });
    const b = stalledRepair({ repair: repair({ state: 'failed' }), second: second(), red, now: NOW, openPrs: () => [], contains: () => true, redOnFix: onFix(true) });
    t('a second closed as superseded is live until a red check fails on its fix, then exhausted, not taken as merged', `${a.live?.key} ${b.exhausted}`, `${key}-2 ${DEAD}`);
  }
}

// ---- paused or dead ------------------------------------------------------------------------------------
t('a parked repair is paused, its question named', repairStall(repair({ state: 'parked', park: { question: 'which login?' } }), NOW), 'parked (which login?)');
t('a failed repair is dead', repairStall(repair({ state: 'failed' }), NOW), 'failed');
t('one recorded done with no PR is dead', repairStall(repair({ state: 'done' }), NOW), 'done with no PR');
t('a failed or PR-less repair whose fix the pass pushes this pass is not',
  `${repairStall(repair({ state: 'failed' }), NOW, () => true)} ${repairStall(repair({ state: 'done' }), NOW, () => true)}`, 'null null');
t('a running repair quiet in its log and past its progress deadline is dead',
  repairStall(repair({ idle_passes: 6, progress_at: ago(50) }), NOW), 'running with no output for 6 passes and no stage change, commit or push for 50 minutes');

// ---- AC1: paused or dead, and no open PR fixes it: a second repair ----------------------------------------
{
  const { d, seen } = decide(repair({ state: 'parked' }), []);
  t('AC1 a parked repair with no open PR: a second repair is admitted', `${d.admit} ${seen.prs}`, 'parked 1');
}
// ---- DS-1778: a parked repair of the same failed run holds it -----------------------------------------------
{
  const url = (run, job) => `https://github.com/o/r/actions/runs/${run}/job/${job}`;
  const onRun = { ...red, checks: [{ name: 'test (1/6)', url: url(41, 1) }] };
  const pick = (r, prs = []) => { const x = reads(prs); return { d: stalledRepair({ repair: r, red: onRun, now: NOW, ...x }), seen: x.seen }; };
  const held = () => repair({ state: 'parked', park: { question: 'handoff' }, red_runs: ['41'] });
  {
    const { d, seen } = pick(held());
    t('DS-1778 a repair parked on the run the red fails on holds it: no second repair', `${d.live?.key} ${d.admit ?? null} ${seen.prs}`, `${key} null 1`);
  }
  {
    const { d } = pick(held(), [{ number: 9, head: 'h9', key: 'DS-9', checks: [run('test (1/6)', 'SUCCESS')] }]);
    t('DS-1778 an open PR that fixes the red is still followed while it holds', `${d.follow?.number} ${d.live ?? null} ${d.admit ?? null}`, '9 null null');
  }
  t('DS-1778 with the open PRs unread it still holds, not marked unread', (() => { const d = stalledRepair({ repair: held(), red: onRun, now: NOW, openPrs: () => null, contains: () => true }); return `${d.live?.key} ${d.unread ?? null}`; })(), `${key} null`);
  t('DS-1778 so does one told of that run since (red_again), its failed jobs re-run under the same run id',
    pick(repair({ state: 'parked', red_runs: ['7'], red_again: { checks: [{ name: 'test (1/6)', url: url(41, 9) }] } })).d.live?.key, key);
  t('DS-1778 a repair parked on another run is replaced as before', pick(repair({ state: 'parked', red_runs: ['40'] })).d.admit, 'parked');
  t('DS-1778 a parked row that names no run (admitted before rows kept one) is replaced as before', pick(repair({ state: 'parked' })).d.admit, 'parked');
  t('DS-1778 a failed repair of the same run is still replaced', pick(repair({ state: 'failed', red_runs: ['41'] })).d.admit, 'failed');
  // The ticket's incident: base-red-main-20261218122829 was admitted before rows kept red_runs and parked at its
  // 4b handoff; its run is named in the ticket file the pass wrote at admission, so it holds that run.
  {
    const state = scratch('repair-stalled-');
    mkdirSync(join(state, 'tickets'));
    const legacy = () => repair({ state: 'parked', park: { question: 'handoff 4b' } });
    const named = repairTicket({ ...onRun, repair_key: key, checks: [{ name: 'CI gate', sha: RED_SHA, url: url(41, 1) }], merges: [] });
    writeFileSync(join(state, 'tickets', `${key}.md`), named);
    const at = (r, red = onRun) => { const x = reads([]); return stalledRepair({ repair: r, red, now: NOW, ...x, state }); };
    t('DS-1778 a parked row with no red_runs holds the run its ticket file names: no second repair', `${at(legacy()).live?.key} ${at(legacy()).admit ?? null}`, `${key} null`);
    t('DS-1778 its ticket file naming another run is replaced as before', at(legacy(), { ...onRun, checks: [{ name: 'test (1/6)', url: url(42, 1) }] }).admit, 'parked (handoff 4b)');
    writeFileSync(join(state, 'tickets', `${key}.md`), `${repairTicket({ ...onRun, repair_key: key, checks: [{ name: 'CI gate', url: url(40, 1) }], merges: [] })}\nmain went red again since this ticket was made: test (1/6) (run ${url(41, 3)}) at ${RED_SHA.slice(0, 12)}.\n`);
    t('DS-1778 so is a later red the pass appended to that file', at(legacy()).live?.key, key);
    t('DS-1778 with no ticket file it names no run, replaced as before', at(repair({ state: 'parked', key: 'base-red-main-none' })).admit, 'parked');
  }
}
{
  const prs = [{ number: 7, head: 'h7', key: 'DS-7', checks: [run('test (1/6)', 'FAILURE'), run('lint', 'SUCCESS')] },
    { number: 8, head: 'h8', key: 'DS-8', checks: [run('lint', 'SUCCESS')] }];
  const { d, seen } = decide(repair({ state: 'failed' }), prs);
  t('AC1 open PRs that fail a red check, or never run it, fix nothing: admitted, no history read', `${d.admit} ${seen.contains.length}`, 'failed 0');
}
{
  const { d } = decide(repair({ state: 'failed' }), [{ number: 9, head: 'h9', key: 'DS-9', checks: passing }], { contains: () => false });
  t('AC1 a PR passing the checks on a head without the red commit fixes nothing: admitted', d.admit, 'failed');
}

// ---- AC2: an open PR fixes the red: followed, no second repair --------------------------------------------
{
  const prs = [{ number: 7, head: 'h7', key: 'DS-7', checks: [run('lint', 'FAILURE')] }, { number: 9, head: 'h9', key: 'DS-9', checks: passing }];
  const { d, seen } = decide(repair({ state: 'parked' }), prs);
  t('AC2 a PR whose latest run of each red check passes on a head holding the red commit is followed', `${d.follow?.number} ${d.follow?.key} ${d.admit ?? null} ${seen.contains.join(',')}`, '9 DS-9 null h9');
}
{
  const own = { number: 5, head: 'h5', key, checks: passing };
  const { d, seen } = decide(repair({ state: 'parked', draft_pr: 5 }), [own]);
  t('the stalled repair\'s own PR is never followed, however it passes: admitted', `${d.admit} ${d.follow ?? null} ${seen.contains.length}`, 'parked null 0');
}
{
  const checks = [run('lint', 'FAILURE', { detailsUrl: 'https://github.com/o/r/actions/runs/1/job/1', startedAt: ago(30), workflowName: 'CI' }),
    run('lint', 'SUCCESS', { detailsUrl: 'https://github.com/o/r/actions/runs/2/job/2', startedAt: ago(10), workflowName: 'CI' }), run('test (1/6)', 'SUCCESS')];
  t('only the latest run of a check counts: a failure a later run passed does not', passesRed({ checks }, ['lint', 'test (1/6)']), true);
  t('a skipped or pending run has not shown the fix',
    `${passesRed({ checks: [run('lint', 'SKIPPED')] }, ['lint'])} ${passesRed({ checks: [{ name: 'lint', status: 'IN_PROGRESS' }] }, ['lint'])}`, 'false false');
}
{
  const { d } = decide(repair({ state: 'parked' }), null);
  t('open PRs that cannot be read: nothing admitted, tried again', `${d.unread} | ${d.why} ${d.admit ?? null}`, 'the open PRs could not be read | parked null');
}
{
  const { d } = decide(repair({ state: 'parked' }), [{ number: 9, head: 'h9', key: null, checks: passing }], { contains: () => null });
  t('a passing PR whose history cannot be read: nothing admitted, tried again', `${d.unread} ${d.admit ?? null}`, `whether PR #9's head holds ${RED_SHA.slice(0, 12)} could not be read null`);
}

// ---- the second repair -----------------------------------------------------------------------------------
{
  const second = { key: `${key}-2`, state: 'running', stage: '3', progress_at: ago(5), idle_passes: 0 };
  const { d, seen } = decide(repair({ state: 'parked' }), [], { second });
  t('with a second repair working, it is the live one, and no PR is read', `${d.live?.key} ${seen.prs}`, `${key}-2 0`);
  t('a second repair that stalls too is the person\'s: no third', decide(repair({ state: 'parked' }), [], { second: { ...second, state: 'failed' } }).d.exhausted, 'failed');
  t('nor after it merges with the base still red', decide(repair({ state: 'parked' }), [], { second: { ...second, state: 'done', merged_at: '2026-11-27T17:00:00Z' } }).d.exhausted, 'merged at 2026-11-27T17:00:00Z with main still red');
  const prDone = { ...second, state: 'done', result: { pr: 31 } };
  const closedOf = (yes) => (x) => yes && x.key === `${key}-2`;
  t('nor once its PR closed unmerged for good',
    decide(repair({ state: 'parked' }), [], { second: prDone, prClosed: closedOf(true) }).d.exhausted, 'done with its PR #31 closed unmerged');
  t('while its PR is open, it is the live one', decide(repair({ state: 'parked' }), [], { second: prDone, prClosed: closedOf(false) }).d.live?.key, `${key}-2`);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
