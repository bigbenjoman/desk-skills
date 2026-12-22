// suite: base-red: reading a red base, its record, its lines and its repair ticket (base-red.mjs)
// layer: L2
// The pure parts of base-red.mjs, on canned commits and check runs: which check is red on the base's
// newest completed run, what stays unknown, the record's `since`, and the text the driver, the pass and
// the repair worker read.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { scratch } from './scratch.mjs';

process.env.DESK_AUTOPILOT_STATE ??= scratch('base-red-');
const { baseState, lastMerges, liveBaseRed, nextRecord, holdLine, batchLine, repairTicket, repairTriage, baseRerun, setupFailed, timedOut, runnerLost, TIMEOUT_AGAIN_MS, SETUP_STEP, WALK, STALE_MS, GREEN_FILE, readGreen } = await import('../desk/bin/base-red.mjs');
const E = await import('../desk/bin/desk-env.mjs');

let pass = 0;
const test = (name, fn) => { fn(); pass++; console.log(`ok   ${name}`); };
const sha = (c) => c.repeat(40);
// commits: { sha: { parent, runs } }, the tip first.
const reader = (commits, { tip = Object.keys(commits)[0], failRuns = null } = {}) => ({
  tip: () => (tip ? { sha: tip, parent: commits[tip]?.parent ?? null } : null),
  commit: (s) => (commits[s] ? { sha: s, parent: commits[s].parent ?? null } : null),
  runs: (s) => (s === failRuns ? null : commits[s]?.runs ?? []),
});
const run = (name, conclusion, url = null) => ({ name, status: 'completed', conclusion, url });

test('AC1 a required check whose newest completed run failed is red, naming its run', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/9')] } }) });
  assert.deepEqual(s, { state: 'red', sha: sha('a'), checks: [{ name: 'tests', sha: sha('a'), url: 'u/9' }] });
});

// A required check that never runs on a push to the base (a PR-only review gate) is left out of the read.
test('a required PR-only gate with no run on main is left out: push checks green read green', () => {
  const s = baseState({ required: ['CI gate', 'Review gate'], branch: 'main', read: reader({ [sha('b')]: { parent: sha('a'), runs: [run('CI gate', 'success')] }, [sha('a')]: { parent: null, runs: [run('CI gate', 'success')] } }) });
  assert.deepEqual(s, { state: 'green', absent: ['Review gate'] });
});
test('a real push check failing beside the PR-only gate still reads red', () => {
  const s = baseState({ required: ['CI gate', 'Review gate'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('CI gate', 'failure', 'u/3')] } }) });
  assert.equal(s.state, 'red');
  assert.deepEqual(s.checks.map((c) => c.name), ['CI gate']);
});
test('a required check with a run still going and none completed is still waited for', () => {
  const s = baseState({ required: ['CI gate', 'e2e'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('CI gate', 'success'), { name: 'e2e', status: 'in_progress', conclusion: null }] } }) });
  assert.equal(s.state, 'unknown');
  assert.match(s.why, /no completed run of e2e/);
});
test('with no required check run on main at all, the read is unknown', () => {
  assert.equal(baseState({ required: ['Review gate'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('lint', 'success')] } }) }).state, 'unknown');
});

test('AC1 a run still going at the tip is passed over for the newest completed one below it', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [{ name: 'tests', status: 'in_progress', conclusion: null }] },
    [sha('a')]: { parent: null, runs: [run('tests', 'failure')] },
  }) });
  assert.equal(s.state, 'red');
  assert.equal(s.sha, sha('b'));
  assert.equal(s.checks[0].sha, sha('a'));
});

test('AC6 a newest completed run that passed is green, whatever ran before it', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [run('tests', 'success')] },
    [sha('a')]: { parent: null, runs: [run('tests', 'failure')] },
  }) });
  assert.deepEqual(s, { state: 'green' });
});

// DS-1778: a commit with two completed runs of a check (two push runs of its workflow) reads by the newest.
const at = (r, completed) => ({ ...r, completed });
test('DS-1778 a failure a later run on the same commit passed is not red: the newest completed run decides', () => {
  const s = baseState({ required: ['CI gate'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [at(run('CI gate', 'failure', 'u/1'), '2026-12-18T12:20:00Z'), at(run('CI gate', 'success', 'u/2'), '2026-12-18T12:40:00Z')] },
    [sha('a')]: { parent: null, runs: [run('CI gate', 'failure', 'u/0')] },
  }) });
  assert.deepEqual(s, { state: 'green' });
});
test('DS-1778 a newer failure on the same commit is red, from that run', () => {
  const s = baseState({ required: ['CI gate'], branch: 'main', read: reader({ [sha('a')]: { parent: null,
    runs: [at(run('CI gate', 'success', 'u/1'), '2026-12-18T12:20:00Z'), at(run('CI gate', 'failure', 'u/2'), '2026-12-18T12:40:00Z')] } }) });
  assert.deepEqual(s, { state: 'red', sha: sha('a'), checks: [{ name: 'CI gate', sha: sha('a'), url: 'u/2' }] });
});
test('DS-1778 a newer cancelled run leaves the failure deciding; a run with no completion time keeps any failure red', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: null,
    runs: [at(run('tests', 'failure', 'u/1'), '2026-12-18T12:20:00Z'), at(run('tests', 'cancelled', 'u/2'), '2026-12-18T12:40:00Z')] } }) });
  assert.equal(s.state, 'red');
  const old = baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: null,
    runs: [run('tests', 'failure', 'u/1'), at(run('tests', 'success', 'u/2'), '2026-12-18T12:40:00Z')] } }) });
  assert.equal(old.state, 'red');
});

test('green read below a tip whose check is still going says so, so the green mark stays before its merge', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [{ name: 'tests', status: 'in_progress', conclusion: null }] },
    [sha('a')]: { parent: null, runs: [run('tests', 'success')] },
  }) });
  assert.deepEqual(s, { state: 'green', tip_pending: true });
});

test('DS-969 AC1 a read that fails is unread, never green nor unknown', () => {
  assert.equal(baseState({ required: ['tests'], branch: 'main', read: reader({}, { tip: null }) }).state, 'unread');
  assert.equal(baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { runs: [] } }, { failRuns: sha('a') }) }).state, 'unread');
  assert.equal(baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: sha('b'), runs: [] } }) }).state, 'unread');
});

test('AC7 a check with no completed run in the walk is unknown, and the walk stops at WALK commits', () => {
  const commits = {};
  for (let i = 0; i < WALK + 2; i++) commits[sha(String(i))] = { parent: sha(String(i + 1)), runs: i === WALK ? [run('tests', 'failure')] : [] };
  const s = baseState({ required: ['tests'], branch: 'main', read: reader(commits, { tip: sha('0') }) });
  assert.equal(s.state, 'unknown');
  assert.match(s.why, new RegExp(`no completed run of tests on the newest ${WALK} commits of main`));
});

test('a red check outranks another check left unknown; nothing required is none', () => {
  const s = baseState({ required: ['tests', 'lint'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure')] } }) });
  assert.equal(s.state, 'red');
  assert.deepEqual(s.checks.map((c) => c.name), ['tests']);
  assert.deepEqual(baseState({ required: [], branch: 'main', read: reader({}) }), { state: 'none' });
});

test('a check found red stays red when a later read in the walk fails', () => {
  const tip = { [sha('b')]: { parent: sha('a'), runs: [run('tests', 'failure')] } };
  const runsFail = baseState({ required: ['tests', 'lint'], branch: 'main', read: reader({ ...tip, [sha('a')]: { parent: null, runs: [] } }, { tip: sha('b'), failRuns: sha('a') }) });
  assert.deepEqual([runsFail.state, runsFail.checks.map((c) => c.name)], ['red', ['tests']]);
  const commitFails = baseState({ required: ['tests', 'lint'], branch: 'main', read: reader(tip, { tip: sha('b') }) });
  assert.deepEqual([commitFails.state, commitFails.checks.map((c) => c.name)], ['red', ['tests']]);
});

const cancelled = (url) => run('tests', 'cancelled', url);
test('DS-1384 AC1 main green under a cancelled newest run reads green, and no spell starts', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [cancelled('u/2')] },
    [sha('a')]: { parent: null, runs: [run('tests', 'success', 'u/1')] },
  }) });
  assert.deepEqual(s, { state: 'green', tip_pending: true });
  assert.equal(nextRecord(null, s, { branch: 'main', merges: [], at: 'T1' }), null);
});
test('DS-1384 AC2 in a red spell, a later cancelled run leaves the end to the newest non-cancelled run', () => {
  const failed = baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/1')] } }) });
  const was = nextRecord(null, failed, { branch: 'main', merges: [], at: 'T1' });
  // A success below the cancelled run ends the spell at that run.
  const ended = baseState({ required: ['tests'], branch: 'main', was, read: reader({
    [sha('c')]: { parent: sha('b'), runs: [cancelled('u/3')] },
    [sha('b')]: { parent: sha('a'), runs: [run('tests', 'success', 'u/2')] },
    [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/1')] },
  }) });
  assert.equal(ended.state, 'green');
  assert.equal(nextRecord(was, ended, { branch: 'main', merges: [], at: 'T3' }), null);
  // With no completed non-cancelled run since the failure, the failed run still decides: the spell goes on.
  const going = baseState({ required: ['tests'], branch: 'main', was, read: reader({
    [sha('b')]: { parent: sha('a'), runs: [cancelled('u/2')] },
    [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/1')] },
  }) });
  assert.deepEqual(going.checks, [{ name: 'tests', sha: sha('a'), url: 'u/1' }]);
  assert.equal(nextRecord(was, going, { branch: 'main', merges: [], at: 'T2' }).since, 'T1');
});
test('DS-1384 AC3 a failed run under a newer cancelled one reads red, from the failed run', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('c')]: { parent: sha('b'), runs: [cancelled('u/7')] },
    [sha('b')]: { parent: sha('a'), runs: [run('tests', 'failure', 'u/5'), cancelled('u/6')] },
    [sha('a')]: { parent: null, runs: [run('tests', 'success', 'u/4')] },
  }) });
  assert.deepEqual(s, { state: 'red', sha: sha('c'), checks: [{ name: 'tests', sha: sha('b'), url: 'u/5' }] });
  const rec = nextRecord(null, s, { branch: 'main', merges: [], at: 'T1' });
  assert.deepEqual([rec.checks[0].sha, rec.checks[0].url], [sha('b'), 'u/5']);
});
test('DS-1384 AC4 a check whose only completed runs are cancelled is not red', () => {
  const s = baseState({ required: ['tests'], branch: 'main', read: reader({
    [sha('b')]: { parent: sha('a'), runs: [cancelled('u/2')] },
    [sha('a')]: { parent: null, runs: [cancelled('u/1')] },
  }) });
  assert.equal(s.state, 'unknown');
  assert.match(s.why, /no completed run of tests/);
  assert.equal(nextRecord(null, s, { branch: 'main', merges: [], at: 'T1' }), null);
});
test('DS-1384 AC2 a spell whose failed run is below a walk of cancelled runs goes on, as the record had it', () => {
  const failed = baseState({ required: ['tests'], branch: 'main', read: reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/1')] } }) });
  const was = nextRecord(null, failed, { branch: 'main', merges: [], at: 'T1' });
  const walk = {};
  const shas = 'fedcb'.split('').slice(0, WALK);
  shas.forEach((c, i) => { walk[sha(c)] = { parent: sha(shas[i + 1] ?? 'a'), runs: [cancelled(`u/c${i}`)] }; });
  walk[sha('a')] = { parent: null, runs: [run('tests', 'failure', 'u/1')] };
  const going = baseState({ required: ['tests'], branch: 'main', was, read: reader(walk) });
  assert.deepEqual([going.state, going.checks], ['red', was.checks]);
  assert.equal(nextRecord(was, going, { branch: 'main', merges: [], at: 'T2' }).since, 'T1');
  // With no spell to go on, the same walk is not red (AC4).
  assert.equal(baseState({ required: ['tests'], branch: 'main', read: reader(walk) }).state, 'unknown');
});

test('the last merges are the repo\'s merged events, newest first', () => {
  const ev = [
    { repo: 'acme/w', pr: '1', event: 'merged', ticket: 'A-1', sha: 's1', at: 't1' },
    { repo: 'acme/other', pr: '9', event: 'merged' },
    { repo: 'Acme/W', pr: '2', event: 'claim' },
    { repo: 'acme/w', pr: '2', event: 'merged', sha: 's2', at: 't2' },
  ];
  assert.deepEqual(lastMerges(ev, 'acme/w'), [{ pr: 2, ticket: null, sha: 's2', at: 't2' }, { pr: 1, ticket: 'A-1', sha: 's1', at: 't1' }]);
});

test('the last merges are this driver\'s own: another batch\'s merges into another branch are not blamed', () => {
  const ev = [
    { repo: 'acme/w', pr: '1', event: 'merged', by: 'merge-driver acme__w' },
    { repo: 'acme/w', pr: '3', event: 'merged', by: 'merge-driver acme__w/batches/E-1' },
  ];
  assert.deepEqual(lastMerges(ev, 'acme/w', 'merge-driver acme__w').map((m) => m.pr), [1]);
});

test('a red spell names only the merges made since the base was last read green', () => {
  const ev = [5, 6, 7, 8, 9].map((pr, i) => ({ repo: 'acme/w', pr: String(pr), event: 'merged', at: `2026-11-18T1${i}:00:00.000Z` }));
  assert.deepEqual(lastMerges(ev, 'acme/w', null, 3, '2026-11-18T12:30:00.000Z').map((m) => m.pr), [9, 8]);
  assert.deepEqual(lastMerges(ev, 'acme/w', null, 3, null).map((m) => m.pr), [9, 8, 7]);
});

test('the green read is kept for its own branch only', () => {
  const dir = scratch('base-red-green-');
  writeFileSync(join(dir, GREEN_FILE), JSON.stringify({ branch: 'main', at: '2026-11-18T12:30:00.000Z' }));
  assert.deepEqual([readGreen(dir, 'main'), readGreen(dir, 'develop'), readGreen(join(dir, 'none'), 'main')], ['2026-11-18T12:30:00.000Z', null, null]);
});

// DS-1659 AC3: passes of different batches write the repo's one spells file at once. Under its lock each
// spell is one line and no other batch's line is lost to a rewrite from a stale read. (Moved from
// test_pass_base_gate.mjs, an L1 suite, since it starts processes.)
const { spellLine } = await import('../desk/bin/base-red-spells.mjs');
test('DS-1659 AC3 twelve passes writing at once leave one line per spell, none dropped, the fuller kept', () => {
  const T0 = Date.parse('2026-11-18T10:00:00.000Z'), at = (m) => new Date(T0 + m * 60_000).toISOString();
  const thin = spellLine({ since: at(0), checks: ['tests'] }, at(170));
  const full = spellLine({ since: at(0), branch: 'main', checks: ['tests'], repairs_seen: { 'base-red-main-1': { spawned: at(30), pr: 7, opened: at(60), merged: at(120) } } }, at(160));
  assert.deepEqual([thin.phases.length, full.phases.length], [1, 4]);
  const RD = scratch('base-red-spells-race-'), mod = new URL('../desk/bin/base-red-spells.mjs', import.meta.url).href;
  const racer = (branch, line) => `node --input-type=module -e 'import { recordSpell } from "${mod}"; recordSpell(process.argv[1], JSON.parse(process.argv[2]));' '${RD}' '${JSON.stringify({ ...line, branch })}' &`;
  const racers = Array.from({ length: 6 }, (_, i) => [racer(`b${i}`, thin), racer('main', i % 2 ? full : thin)]).flat();
  spawnSync('bash', ['-c', `${racers.join('\n')}\nwait`], { stdio: 'inherit' });
  const raced = readFileSync(join(RD, 'base-red-spells.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(raced.map((l) => [l.branch, l.phases.length]).sort(), [['b0', 1], ['b1', 1], ['b2', 1], ['b3', 1], ['b4', 1], ['b5', 1], ['main', 4]]);
});

test('AC6 a record no driver has rewritten for STALE_MS, or kept for another branch, is not current', () => {
  const dir = scratch('base-red-live-');
  const now = Date.parse('2026-11-21T12:00:00Z');
  const put = (r) => writeFileSync(join(dir, 'base-red.json'), JSON.stringify({ branch: 'main', checks: [{ name: 'tests' }], ...r }));
  put({ at: new Date(now - 60_000).toISOString() });
  assert.equal(liveBaseRed(dir, { branch: 'main', now })?.branch, 'main');
  assert.equal(liveBaseRed(dir, { branch: 'develop', now }), null);
  put({ at: new Date(now - STALE_MS - 1).toISOString() });
  assert.equal(liveBaseRed(dir, { branch: 'main', now }), null);
  put({ at: 'not a time' });
  assert.equal(liveBaseRed(dir, { now }), null);
});

test('the record keeps the red spell\'s first read as since, and is dropped once green', () => {
  const red = { state: 'red', sha: sha('a'), checks: [{ name: 'tests', sha: sha('a'), url: null }] };
  const first = nextRecord(null, red, { branch: 'main', merges: [], at: 'T1' });
  assert.equal(first.since, 'T1');
  assert.equal(first.repair_key, 'base-red-main');
  assert.equal(nextRecord(first, red, { branch: 'main', merges: [], at: 'T2' }).since, 'T1');
  assert.equal(nextRecord(first, { state: 'green' }, { branch: 'main', merges: [], at: 'T3' }), null);
});

test('DS-850 each red spell has its own repair key, kept for the spell', () => {
  const red = { state: 'red', sha: sha('a'), checks: [{ name: 'tests', sha: sha('a'), url: null }] };
  const one = nextRecord(null, red, { branch: 'main', merges: [], at: '2026-11-21T16:35:31.781Z' });
  assert.equal(one.repair_key, 'base-red-main-20261121163531');
  assert.equal(nextRecord(one, red, { branch: 'main', merges: [], at: '2026-11-21T17:00:00.000Z' }).repair_key, 'base-red-main-20261121163531');
  const two = nextRecord(null, red, { branch: 'main', merges: [], at: '2026-11-22T09:00:00.000Z' });
  assert.notEqual(two.repair_key, one.repair_key);
});

test('DS-850 a long branch\'s repair key stays a ticket id, apart from another long branch with the same start', () => {
  const long = `release/${'x'.repeat(80)}`;
  const k = E.baseRedKey(long, '2026-11-21T16:35:31Z');
  assert.ok(k.length <= 100 && E.SAFE_ID.test(k), k);
  assert.match(k, /-20261121163531$/);
  assert.notEqual(k, E.baseRedKey(`${long}y`, '2026-11-21T16:35:31Z'));
});

const rec = { branch: 'main', sha: sha('a'), checks: [{ name: 'tests', sha: sha('a'), url: 'https://x/runs/7' }], merges: [{ pr: 12, ticket: 'A-1', sha: sha('c'), at: 'T0' }], repair_key: 'base-red-main', since: 'T1' };

test('AC1 the driver\'s hold line names the check, its run and the last merges', () => {
  assert.equal(holdLine(rec), 'HOLDING on red main: required check "tests" (run https://x/runs/7) failed on its latest run there, so no PR merges into it but its repair base-red-main\'s; the last merges desk made: #12 (A-1)');
});

test('AC2 AC5 the batch line names the held PRs, and a repair no worker may make as nobody\'s step', () => {
  const off = batchLine(rec, { held: ['#5 (A-5)'], repair: { off: 'config §3 batch-base-push is "ask"' } });
  assert.match(off, /^main is red: "tests" \(run https:\/\/x\/runs\/7\) failed on its latest run there, since T1\./);
  assert.match(off, /The last merges desk made: #12 \(A-1\)\. It holds #5 \(A-5\)\./);
  assert.match(off, /The repair is a change on main that no ticket in the batch owns, so it is not one of your own steps: config §3 batch-base-push is "ask"$/);
  assert.match(batchLine(rec, { repair: { key: 'base-red-main', state: 'running' } }), /Repair ticket base-red-main is running/);
});

test('AC3 the repair ticket names the failing run and the last merges, and triages as a small lane A fix', () => {
  const t = repairTicket(rec);
  assert.match(t, /^# base-red-main\n/);
  assert.match(t, /- tests: failed at aaaaaaaaaaaa, run https:\/\/x\/runs\/7/);
  assert.match(t, /- PR #12 \(A-1\) at cccccccccccc, merged T0/);
  const r = repairTriage(rec);
  assert.deepEqual([r.ticket, r.lane, r.size, r.branch], ['base-red-main', 'A', 'S', 'fix/base-red-main']);
});

test('AC3 the repair key is a ticket id for the branch the driver merges into, an exported DESK_DEFAULT_BRANCH included', () => {
  const dir = scratch('base-red-kind-');
  const cfg = join(dir, 'config.md');
  writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `DS-[0-9]+` |\n| Other work id patterns | `none` |\n');
  const kind = (id, env = {}) => {
    const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'ticket-kind', id], { env: { ...process.env, DESK_DEFAULT_BRANCH: '', DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_QUEUE: join(dir, 'no-queue.json'), ...env }, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : `exit ${r.status}`;
  };
  assert.deepEqual([kind('base-red-main'), kind('base-red-develop')], ['base-red', 'exit 2']);
  assert.deepEqual([kind('base-red-main-20261121163531'), kind('base-red-main-2026'), kind('base-red-develop-20261121163531'), kind('base-red-main-20261321163531')], ['base-red', 'exit 2', 'exit 2', 'exit 2']);
  const long = `release/${'x'.repeat(80)}`;
  assert.equal(kind(E.baseRedKey(long, '2026-11-21T16:35:31Z'), { DESK_DEFAULT_BRANCH: long }), 'base-red');
  assert.deepEqual([kind('base-red-develop', { DESK_DEFAULT_BRANCH: 'develop' }), kind('base-red-main', { DESK_DEFAULT_BRANCH: 'develop' })], ['base-red', 'exit 2']);
});

test('DS-1212 AC2 desk-env ticketless-label names the label a repair PR opens with, under §3 pr-edit', () => {
  const dir = scratch('base-red-label-');
  const row = (label, perm) => {
    const cfg = join(dir, `config-${label}-${perm}.md`);
    writeFileSync(cfg, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n| Default branch | \`main\` |\n\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`pr-edit\` | Edit PRs | \`yes\` | \`${perm}\` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Ticket key pattern | \`DS-[0-9]+\` |\n| Other work id patterns | \`none\` |\n| Ticketless PR label | \`${label}\` |\n`);
    return cfg;
  };
  const say = (id, cfg) => {
    const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'ticketless-label', id], { env: { ...process.env, DESK_DEFAULT_BRANCH: '', DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_QUEUE: join(dir, 'no-queue.json') }, encoding: 'utf8' });
    return `${r.status} ${r.stdout.trim()}${r.stderr.trim() ? ` | ${r.stderr.trim()}` : ''}`;
  };
  const set = row('no-jira', 'yes');
  assert.deepEqual([say('base-red-main-20261201090000', set), say('DS-12', set), say('base-red-main', row('none', 'yes'))], ['0 no-jira', '0 ', '0 ']);
  assert.equal(say('base-red-main', row('no-jira', 'ask')), '3  | desk: config §3 pr-edit is "ask", so it opened without §4 Ticketless PR label no-jira');
});

test('DS-1212 createLabelled: label at create, an opened PR found, a refused label retried, any other failure stands', () => {
  const runner = (answers) => { const calls = []; return { calls, run: (a) => { calls.push(a.join(' ')); return answers.shift(); } }; };
  const url = 'https://github.com/acme/widgets/pull/9';
  let r = runner([{ ok: true, out: url }]);
  let c = E.createLabelled(r.run, ['pr', 'create'], { label: 'no-jira' }, () => ({ ok: true, out: '' }));
  assert.deepEqual([r.calls, c.made.out, c.note], [['pr create --label no-jira'], url, null]);
  r = runner([{ ok: false, out: 'could not add label' }]);
  c = E.createLabelled(r.run, ['pr', 'create'], { label: 'no-jira' }, () => ({ ok: true, out: url }));
  assert.equal(c.made.ok && c.made.out === url && r.calls.length === 1, true);
  assert.match(c.note, /failed \(could not add label\), but the PR is open: check it carries the label/);
  r = runner([{ ok: false, out: "could not add label: 'no-jira' not found" }, { ok: true, out: url }]);
  c = E.createLabelled(r.run, ['pr', 'create'], { label: 'no-jira' }, () => ({ ok: true, out: '' }));
  assert.deepEqual([r.calls, c.made.out], [['pr create --label no-jira', 'pr create'], url]);
  assert.match(c.note, /refused §4 Ticketless PR label no-jira .* so it opened without it/);
  r = runner([{ ok: false, out: 'HTTP 502' }]);
  c = E.createLabelled(r.run, ['pr', 'create'], { label: 'no-jira' }, () => ({ ok: true, out: '' }));
  assert.deepEqual([r.calls.length, c.made.ok, c.note], [1, false, null]);
  r = runner([{ ok: true, out: url }]);
  c = E.createLabelled(r.run, ['pr', 'create'], { label: null, why: 'config §3 pr-edit is "ask"' }, () => ({ ok: true, out: '' }));
  assert.deepEqual([r.calls, c.note], [['pr create'], 'config §3 pr-edit is "ask"']);
});

// DS-989: the walk through cachedRead, with every read the inner reader makes counted, and the cache
// saved and reopened between loops as the driver's processes do.
const { cachedRead, lsRemoteTip, originIs, RED_KEEP_MS } = await import('../desk/bin/base-red.mjs');
const { openCache, CACHE_MS, etagKey } = await import('../desk/bin/read-cache.mjs');
const counted = (commits, opts) => {
  const r = reader(commits, opts), calls = { tip: 0, commit: 0, runs: 0 };
  return { calls, read: { tip: (b) => (calls.tip++, r.tip(b)), commit: (s) => (calls.commit++, r.commit(s)), runs: (s) => (calls.runs++, r.runs(s)) } };
};
const loop = (path, read, now) => {
  const c = openCache(path, { now });
  const s = baseState({ required: ['tests'], branch: 'main', read: cachedRead(read, c, ['tests'], { now }) });
  c.save();
  return s;
};
const t0 = Date.parse('2026-11-22T10:00:00Z');
const below = { [sha('b')]: { parent: sha('a'), runs: [run('lint', 'success')] }, [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/1')] } };

test('DS-989 AC1 a second loop on an unchanged tip whose runs all completed makes no commit or check-runs read', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const { calls, read } = counted({ [sha('g')]: { parent: sha('b'), runs: [run('tests', 'failure', 'u/2'), run('lint', 'success')] }, ...below }, { tip: sha('g') });
  const first = loop(path, read, t0);
  assert.equal(first.state, 'red');
  assert.deepEqual(calls, { tip: 1, commit: 0, runs: 1 });
  const second = loop(path, read, t0 + 60_000);
  assert.deepEqual(second, first);
  assert.deepEqual(calls, { tip: 2, commit: 0, runs: 1 });
});

test('DS-989 AC1 AC2 a tip with no run of a required check yet is read again, as pending; the walk below it stays kept', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { ...below };
  const { calls, read } = counted(commits, { tip: sha('b') });
  assert.equal(loop(path, read, t0).state, 'red');
  assert.deepEqual(calls, { tip: 1, commit: 1, runs: 2 });
  // The tip's own tests run appears late (a workflow_run workflow): the next loop reads it, not a's.
  commits[sha('b')] = { ...commits[sha('b')], runs: [run('lint', 'success'), run('tests', 'success')] };
  assert.equal(loop(path, read, t0 + 60_000).state, 'green');
  assert.deepEqual(calls, { tip: 2, commit: 1, runs: 3 });
  assert.equal(loop(path, read, t0 + 120_000).state, 'green');
  assert.deepEqual(calls, { tip: 3, commit: 1, runs: 3 });
});

test('DS-989 AC1 a tip with a run still going is read again, and only it: the commits below stay kept', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('c')]: { parent: sha('b'), runs: [{ name: 'tests', status: 'in_progress', conclusion: null }] }, ...below };
  const { calls, read } = counted(commits, { tip: sha('c') });
  loop(path, read, t0);
  assert.deepEqual(calls, { tip: 1, commit: 2, runs: 3 });
  loop(path, read, t0 + 60_000);
  assert.deepEqual(calls, { tip: 2, commit: 2, runs: 4 });
});

test('DS-989 AC2 a commit with no runs yet is not kept, so its runs are read once they appear', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('d')]: { parent: null, runs: [] } };
  const { calls, read } = counted(commits, { tip: sha('d') });
  assert.equal(loop(path, read, t0).state, 'unknown');
  commits[sha('d')].runs = [run('tests', 'success')];
  assert.equal(loop(path, read, t0 + 60_000).state, 'green');
  assert.equal(calls.runs, 2);
});

test('DS-989 AC4 a tip that moved is walked from the new tip, the commits below it still kept', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { ...below };
  const { calls, read } = counted(commits, { tip: sha('b') });
  loop(path, read, t0);
  const moved = counted({ [sha('e')]: { parent: sha('b'), runs: [run('lint', 'success')] }, ...commits }, { tip: sha('e') });
  assert.equal(loop(path, moved.read, t0 + 60_000).state, 'red');
  // e and b are read (b, the old tip, was not kept while it had no tests run of its own); a stays kept.
  assert.deepEqual(moved.calls, { tip: 1, commit: 0, runs: 2 });
  assert.deepEqual(calls, { tip: 1, commit: 1, runs: 2 });
});

test('DS-989 AC4 a kept red read older than five minutes is read afresh: a rerun that passed on the same tip shows', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('f')]: { parent: null, runs: [run('tests', 'failure')] } };
  const { calls, read } = counted(commits, { tip: sha('f') });
  assert.equal(loop(path, read, t0).state, 'red');
  commits[sha('f')].runs = [run('tests', 'success')];
  assert.equal(loop(path, read, t0 + RED_KEEP_MS).state, 'red');
  assert.equal(loop(path, read, t0 + RED_KEEP_MS + 1).state, 'green');
  assert.equal(calls.runs, 2);
});

test('DS-1384 a kept list holding a cancelled run is read afresh past five minutes: a rerun that failed on the same tip shows', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('g')]: { parent: sha('f'), runs: [cancelled('u/c')] }, [sha('f')]: { parent: null, runs: [run('tests', 'success')] } };
  const { read } = counted(commits, { tip: sha('g') });
  assert.equal(loop(path, read, t0).state, 'green');
  commits[sha('g')].runs = [run('tests', 'failure', 'u/r')];
  assert.equal(loop(path, read, t0 + RED_KEEP_MS).state, 'green');
  assert.equal(loop(path, read, t0 + RED_KEEP_MS + 1).state, 'red');
});

test('DS-989 a tip read with no parent (git ls-remote) takes it from a commit read, kept for the next loop', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const r = reader(below, { tip: sha('b') }), calls = { commit: 0, runs: 0 };
  const read = { tip: () => ({ sha: sha('b') }), commit: (s) => (calls.commit++, r.commit(s)), runs: (s) => (calls.runs++, r.runs(s)) };
  assert.equal(loop(path, read, t0).state, 'red');
  assert.equal(loop(path, read, t0 + 60_000).state, 'red');
  // Both parents kept; only the tip's runs are read again, as it has no tests run of its own.
  assert.deepEqual(calls, { commit: 2, runs: 3 });
});

test('DS-989 lsRemoteTip takes the branch\'s own line, and null for none or a failed read', () => {
  const out = `${sha('1')}\trefs/heads/x/refs/heads/main\n${sha('2')}\trefs/heads/main\n`;
  assert.deepEqual(lsRemoteTip('main', () => out), { sha: sha('2') });
  assert.equal(lsRemoteTip('main', () => ''), null);
  assert.equal(lsRemoteTip('main', () => { throw new Error('no remote'); }), null);
});

test('DS-989 originIs matches an https, ssh or host-alias remote of the repo, any case, and nothing else', () => {
  const urls = ['https://github.com/Acme/Widgets.git\n', 'git@github.com:acme/widgets.git', 'https://github.com/acme/widgets/', 'ssh://git@github.com/acme/widgets', 'git@github-work:acme/widgets.git'];
  assert.deepEqual(urls.map((u) => originIs('acme/widgets', u)), [true, true, true, true, true]);
  assert.deepEqual(['/tmp/origin.git', 'git@github.com:acme/other.git', '', null].map((u) => originIs('acme/widgets', u)), [false, false, false, false]);
});

const att = (id, conclusion, runId = 50) => ({ name: 'tests', status: 'completed', conclusion, url: `https://github.com/acme/widgets/actions/runs/${runId}/job/${id}` });
test('a green read is kept for the cache\'s whole lifetime, a red one only five minutes', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('h')]: { parent: null, runs: [run('tests', 'success')] } };
  const { calls, read } = counted(commits, { tip: sha('h') });
  loop(path, read, t0); loop(path, read, t0 + RED_KEEP_MS + 60_000);
  assert.equal(calls.runs, 1);
});
test('a red list kept bare, as before red lists were dated, is read again', () => {
  const path = join(scratch('base-red-cache-'), 'base-runs.json');
  const commits = { [sha('k')]: { parent: null, runs: [run('tests', 'failure')] } };
  writeFileSync(path, JSON.stringify({ [`runs:${sha('k')}`]: { value: commits[sha('k')].runs, at: new Date(t0).toISOString() } }));
  commits[sha('k')].runs = [run('tests', 'success')];
  const { read } = counted(commits, { tip: sha('k') });
  assert.equal(loop(path, read, t0 + 60_000).state, 'green');
});

test('the driver\'s check reads a rerun that passed past five minutes as green, and lifts its record', () => {
  const dir = scratch('base-red-cli-'), bin = join(dir, 'bin'), state = join(dir, 'state'), cachePath = join(dir, 'base-runs.json'), runsFile = join(dir, 'runs.json');
  mkdirSync(bin); mkdirSync(state);
  const tip = sha('a');
  // What GitHub's check-runs read gives (filter=latest): the newest attempt of each job only.
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2);
const ok = (body) => process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n' + JSON.stringify(body));
if (a[0] === 'api' && a[1] === 'repos/acme/widgets/commits/main') ok({ sha: '${tip}', parents: [] });
else if (a[0] === 'api' && a[1].startsWith('repos/acme/widgets/commits/${tip}/check-runs')) ok({ check_runs: JSON.parse(fs.readFileSync('${runsFile}', 'utf8')).map((r) => ({ ...r, details_url: r.url })) });
else if (a[0] === 'api' && a[1] === 'repos/acme/widgets/actions/runs?head_sha=${tip}&branch=main&event=push&per_page=100') ok({ total_count: 1, workflow_runs: [{ id: 50 }] });
else process.exit(1);
`, { mode: 0o755 });
  const cfg = join(dir, 'config.md');
  writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `tests` |\n');
  let said = null;
  const check = () => {
    const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'base-red.mjs'), 'check', '--branch', 'main', '--repo', 'acme/widgets', '--state', state, '--cache', cachePath],
      { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets' }, encoding: 'utf8' });
    said = JSON.parse(r.stdout.trim());
    return said.state;
  };
  const age = () => {
    const kept = JSON.parse(readFileSync(cachePath, 'utf8'));
    for (const v of Object.values(kept)) if (v?.value?.red != null) v.value.red -= RED_KEEP_MS + 1000;
    writeFileSync(cachePath, JSON.stringify(kept));
  };
  writeFileSync(runsFile, JSON.stringify([att(901, 'failure')]));
  assert.equal(check(), 'red');
  assert.equal(existsSync(join(state, 'base-red.json')), true);
  const first = JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8'));
  // The rerun's attempt 2 passes. Read again within five minutes, the kept red read still holds.
  writeFileSync(runsFile, JSON.stringify([att(902, 'success')]));
  assert.equal(check(), 'red');
  // DS-1660: a third attempt still going, read afresh past five minutes, is unknown: the red read
  // stands, and so does the hold, its record rewritten with the spell's since and repair key.
  writeFileSync(runsFile, JSON.stringify([{ ...att(903, null), status: 'in_progress' }]));
  age();
  assert.equal(check(), 'red');
  assert.equal(said.repair_key, first.repair_key);
  assert.match(said.line, /^HOLDING on red main: .*; it reads unknown now \(no completed run of tests on the newest 5 commits of main\), so this red stands until a completed run reads green$/);
  const held = JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8'));
  assert.equal(held.since, first.since);
  assert.deepEqual(held.checks.map((c) => c.url), first.checks.map((c) => c.url));
  // A completed run that passed is read afresh (a list with a run going is not kept): green, and the hold's record goes.
  writeFileSync(runsFile, JSON.stringify([att(903, 'success')]));
  assert.equal(check(), 'green');
  assert.equal(existsSync(join(state, 'base-red.json')), false);
});

// A red base the runner failed is re-run once before its repair is admitted.
const rr = (url) => ({ branch: 'main', checks: [{ name: 'Lint', sha: sha('a'), url }] });
const jobs = (...steps) => ({ jobs: [{ name: 'Install', steps: steps.map(([name, conclusion]) => ({ name, conclusion })) }] });
const installFailed = jobs(['Set up job', 'success'], ['Install browsers', 'failure']);
const URL78 = 'https://github.com/acme/widgets/actions/runs/78/job/5';
const never = () => { throw new Error('not read'); };

test('the setup steps are installs, cache restores, checkouts and the runner set-up, and not a build or test', () => {
  for (const n of ['Install dependencies', 'Install browsers', "Install desk's Playwright", 'npm ci', 'Set up job', 'Run actions/setup-node@v4', 'Run actions/checkout@v4', 'Restore cache', 'Run actions/cache@v4', 'pnpm install']) assert.ok(SETUP_STEP.test(n), n);
  for (const n of ['Run tests', 'Build', 'Lint', 'Typecheck', 'Run playwright tests']) assert.ok(!SETUP_STEP.test(n), n);
});

test('a run\'s failed setup steps are read across its jobs, so a downstream check finding nothing is explained', () => {
  const view = { jobs: [installFailed.jobs[0], { name: 'Lint', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] };
  assert.deepEqual(setupFailed(view), ['Install browsers']);
  assert.deepEqual(setupFailed(jobs(['Run tests', 'failure'])), []);
  assert.deepEqual(setupFailed(null), []);
});

test('a red base failed only at an install step is re-run once, and no repair is admitted', () => {
  const d = baseRerun(rr(URL78), { reran: [], view: () => installFailed, status: never, perm: 'yes' });
  assert.deepEqual(d.rerun, ['78']);
  assert.match(d.why, /failed at a setup step \("Install browsers"\)/);
});

test('DS-1554 AC2 a setup failure whose run is still going waits for it to end, as GitHub re-runs no run in progress', () => {
  const going = { jobs: [...installFailed.jobs, { name: 'record main', status: 'in_progress', conclusion: '', steps: [] }] };
  const d = baseRerun(rr(URL78), { reran: [], view: () => going, status: never, perm: 'yes' });
  assert.equal(d.rerun, undefined);
  assert.match(d.wait, /failed at a setup step \("Install browsers"\).* is still going, so it is re-run once it ends/);
  const ended = { jobs: going.jobs.map((j) => ({ ...j, status: 'completed' })) };
  assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => ended, status: never, perm: 'yes' }).rerun, ['78']);
});

test('a red base failed in a test or build step admits the repair as before', () => {
  assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => jobs(['Install dependencies', 'success'], ['Run tests', 'failure']), status: never, perm: 'yes' }), { admit: true });
  // as does one whose run cannot be read, or whose check names no run
  assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => null, status: never, perm: 'yes' }), { admit: true });
  assert.deepEqual(baseRerun(rr('https://ci.example.com/build/9'), { reran: [], view: never, status: never, perm: 'yes' }), { admit: true });
});

test('without the ci-rerun grant, an install failure admits the repair, saying why it was not re-run', () => {
  const d = baseRerun(rr(URL78), { reran: [], view: () => installFailed, status: never, perm: 'ask' });
  assert.equal(d.admit, true);
  assert.match(d.why, /config §3 ci-rerun is "ask"/);
});

test('once re-run, it waits while the rerun goes and while a passed rerun is read again, and admits once it fails again', () => {
  const at = (s, c) => () => ({ status: s, conclusion: c });
  assert.match(baseRerun(rr(URL78), { reran: ['78'], view: never, status: at('in_progress', ''), perm: 'yes' }).wait, /re-run once and is still going/);
  assert.match(baseRerun(rr(URL78), { reran: ['78'], view: never, status: at('completed', 'success'), perm: 'yes' }).wait, /re-run of run 78 passed/);
  const again = baseRerun(rr(URL78), { reran: ['78'], view: never, status: at('completed', 'failure'), perm: 'yes' });
  assert.equal(again.admit, true);
  assert.match(again.why, /failed again/);
  // a rerun whose run cannot be read is not waited on for ever
  assert.equal(baseRerun(rr(URL78), { reran: ['78'], view: never, status: () => null, perm: 'yes' }).admit, true);
});

test('a red base over two runs, one re-run already, re-runs only the other', () => {
  const two = { branch: 'main', checks: [{ name: 'Lint', sha: sha('a'), url: URL78 }, { name: 'e2e', sha: sha('a'), url: 'https://github.com/acme/widgets/actions/runs/79/job/6' }] };
  const done = (s, c) => () => ({ status: s, conclusion: c });
  const d = baseRerun(two, { reran: ['78'], view: () => installFailed, status: done('completed', 'success'), perm: 'yes' });
  assert.deepEqual(d.rerun, ['79']);
  // one already re-run that failed again admits the repair, and re-runs nothing
  assert.equal(baseRerun(two, { reran: ['78'], view: () => installFailed, status: done('completed', 'failure'), perm: 'yes' }).admit, true);
  // one already re-run still going waits, and re-runs nothing
  assert.ok(baseRerun(two, { reran: ['78'], view: () => installFailed, status: done('in_progress', ''), perm: 'yes' }).wait);
});

// A job or step that ran out of time, or only §4 Known flaky checks, is the runner's too.
{
  const job = (o) => ({ jobs: [{ name: 'Lint', databaseId: 41, conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }], ...o }] });
  const out = (msg) => (id) => (id === 41 ? [{ message: msg }] : null);
  test('a job whose annotation says a step timed out reads as timed out', () => {
    assert.deepEqual(timedOut(job(), out("The action 'Run tests' has timed out after 12 minutes.")), ['Lint']);
    assert.deepEqual(timedOut(job(), out('The job running on runner GitHub Actions 3 has exceeded the maximum execution time of 30 minutes.')), ['Lint']);
    assert.deepEqual(timedOut(job({ conclusion: 'timed_out' })), ['Lint']);
    assert.deepEqual(timedOut(job(), out('expect(received).toBe(expected)')), []);
    assert.deepEqual(timedOut(job(), () => undefined), []);
  });
  test('a red base whose only failure is a step timeout is re-run once, and nothing admitted', () => {
    const d = baseRerun(rr(URL78), { reran: [], view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' });
    assert.deepEqual(d.rerun, ['78']);
    assert.match(d.why, /failed at a timeout \("Lint"\)/);
  });
  test('a rerun for a timeout names the jobs it re-ran for one, with when', () => {
    const d = baseRerun(rr(URL78), { reran: [], view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes', now: Date.parse('2026-11-23T05:00:00Z') });
    assert.deepEqual(d.timeouts, [{ job: 'Lint', at: '2026-11-23T05:00:00.000Z' }]);
  });
  test('#1281: the same job timing out again within a day of its rerun admits the repair; after a day it is re-run', () => {
    const now = Date.parse('2026-11-23T20:00:00Z');
    const timeouts = [{ job: 'Lint', at: '2026-11-23T05:00:00Z' }];
    const d = baseRerun(rr(URL78), { reran: [], timeouts, now, view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' });
    assert.equal(d.admit, true);
    assert.match(d.why, /"Lint" timed out on main again within 24 hours of a rerun for a timeout/);
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], timeouts, now: now + TIMEOUT_AGAIN_MS, view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' }).rerun, ['78']);
    // a §4 Known flaky check that times out again within the day is not re-run again either
    assert.equal(baseRerun(rr(URL78), { reran: [], timeouts, now, flaky: ['Lint'], view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' }).admit, true);
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], now, flaky: ['Lint'], view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' }).timeouts, [{ job: 'Lint', at: new Date(now).toISOString() }]);
    // another job's earlier timeout does not count
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], timeouts: [{ job: 'Build', at: '2026-11-23T05:00:00Z' }], now, view: () => job(), notes: out("The action 'Run tests' has timed out after 12 minutes."), status: never, perm: 'yes' }).rerun, ['78']);
  });
  test('an assertion failing in a test step admits the repair as before', () => {
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => job(), notes: out('expect(received).toBe(expected)'), status: never, perm: 'yes' }), { admit: true });
  });
  test('a red base on §4 Known flaky checks only is re-run once; beside a check that is not, it is not', () => {
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => job(), flaky: ['Lint'], status: never, perm: 'yes' }).rerun, ['78']);
    const two = { branch: 'main', checks: [{ name: 'Lint', sha: sha('a'), url: URL78 }, { name: 'Build', sha: sha('a'), url: URL78 }] };
    assert.deepEqual(baseRerun(two, { reran: [], view: () => job(), flaky: ['Lint'], status: never, perm: 'yes' }), { admit: true });
  });
}

// A shard whose runner was lost mid-job, with the summary gate the base is read by failing after it.
{
  const fail = (message) => ({ annotation_level: 'failure', message });
  const shard = (name, id) => ({ name, databaseId: id, conclusion: 'failure', startedAt: '2026-11-27T16:00:00Z', completedAt: '2026-11-27T16:20:00Z',
    steps: [{ name: 'Run tests', status: 'completed', conclusion: 'failure' }] });
  const gate = { name: 'Lint', databaseId: 9, conclusion: 'failure', startedAt: '2026-11-27T16:20:05Z', completedAt: '2026-11-27T16:20:30Z',
    steps: [{ name: 'Check required jobs', status: 'completed', conclusion: 'failure' }] };
  const run = { jobs: [{ name: 'Frontend tests 1/4', databaseId: 1, conclusion: 'success', startedAt: '2026-11-27T16:00:00Z', completedAt: '2026-11-27T16:18:00Z' },
    shard('Frontend tests 2/4', 2), shard('Frontend tests 3/4', 3), gate] };
  const LOST = 'The self-hosted runner lost communication with the server. Verify the machine is running and has a healthy network connection.';
  const notes = (shards) => (id) => (id === 9 ? [fail('Process completed with exit code 1.'), fail('Required jobs did not pass (frontend-tests=failure)')] : shards[id] ?? []);
  const lost = notes({ 2: [fail(LOST)], 3: [fail(LOST)] });
  test('a lost runner on a shard, with the summary gate failing after it, is re-run once and names the runner fault', () => {
    const d = baseRerun(rr(URL78), { reran: [], view: () => run, notes: lost, status: never, perm: 'yes' });
    assert.deepEqual(d.rerun, ['78']);
    assert.match(d.why, /failed at a runner fault \("Frontend tests 2\/4": the runner lost communication with GitHub mid-job, "Frontend tests 3\/4": /);
  });
  test('a real test failure in another shard beside the lost runner admits the repair', () => {
    const real = notes({ 2: [fail(LOST)], 3: [fail('Process completed with exit code 1.'), fail('expect(received).toBe(expected)')] });
    assert.deepEqual(baseRerun(rr(URL78), { reran: [], view: () => run, notes: real, status: never, perm: 'yes' }), { admit: true });
  });
  test('a lost runner re-run once already that fails again admits the repair', () => {
    const again = baseRerun(rr(URL78), { reran: ['78'], view: () => run, notes: lost, status: () => ({ status: 'completed', conclusion: 'failure' }), perm: 'yes' });
    assert.equal(again.admit, true);
    assert.match(again.why, /re-run once already, run 78 failed again/);
  });
  test('a failed job is set aside as the gate only when it is a red check that started after the lost jobs ended', () => {
    assert.equal(runnerLost(run, lost, ['Lint']).length, 2);
    assert.deepEqual(runnerLost(run, lost, ['Build']), []);
    assert.deepEqual(runnerLost({ jobs: [...run.jobs.slice(0, 3), { ...gate, startedAt: '2026-11-27T16:00:00Z' }] }, lost, ['Lint']), []);
    // annotations that cannot be read are no runner fault
    assert.deepEqual(runnerLost(run, () => undefined, ['Lint']), []);
  });
  test('a red check that is a real shard, starting after the lost one ended while another still ran, is no gate', () => {
    const late = { ...shard('Frontend tests 4/4', 4), startedAt: '2026-11-27T16:21:00Z', completedAt: '2026-11-27T16:29:00Z' };
    const slow = { name: 'Frontend tests 1/4', databaseId: 1, conclusion: 'success', startedAt: '2026-11-27T16:00:00Z', completedAt: '2026-11-27T16:30:00Z' };
    assert.deepEqual(runnerLost({ jobs: [slow, shard('Frontend tests 2/4', 2), late] }, notes({ 2: [fail(LOST)], 4: [fail('Process completed with exit code 1.')] }), ['Frontend tests 4/4']), []);
  });
}

test('the batch line says no repair is admitted yet while a rerun comes first', () => {
  const l = batchLine({ branch: 'main', since: 't', checks: [{ name: 'Lint', sha: sha('a'), url: URL78 }], merges: [] }, { repair: { key: 'base-red-main', first: 'its failed run 78 failed at a setup step' } });
  assert.match(l, /No repair ticket is admitted yet: its failed run 78 failed at a setup step\. Repair ticket base-red-main is admitted if it fails again/);
});

// A red spell ends when the driver stops reading red: a required check that never runs on the base (a
// PR-only gate) is left out, so the push checks passing read green, and the next red is a spell of its own.
test('red, then green (one required check never runs on main), then red: two spells, and no record between', () => {
  const dir = scratch('base-red-spells-'), bin = join(dir, 'bin'), state = join(dir, 'state'), runsFile = join(dir, 'runs.json'), tipFile = join(dir, 'tip');
  mkdirSync(bin); mkdirSync(state);
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2), tip = fs.readFileSync('${tipFile}', 'utf8');
const ok = (body) => process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n' + JSON.stringify(body));
if (a[0] === 'api' && a[1] === 'repos/acme/widgets/commits/main') ok({ sha: tip, parents: [] });
else if (a[0] === 'api' && a[1].startsWith('repos/acme/widgets/commits/' + tip + '/check-runs')) ok({ check_runs: JSON.parse(fs.readFileSync('${runsFile}', 'utf8')).map((r) => ({ ...r, details_url: r.url })) });
else if (a[0] === 'api' && a[1] === 'repos/acme/widgets/actions/runs?head_sha=' + tip + '&branch=main&event=push&per_page=100') ok({ total_count: 1, workflow_runs: [{ id: 7 }] });
else process.exit(1);
`, { mode: 0o755 });
  const cfg = join(dir, 'config.md');
  writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `CI gate` `Review gate` |\n');
  const check = (tip, runs) => {
    writeFileSync(tipFile, tip); writeFileSync(runsFile, JSON.stringify(runs));
    const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'base-red.mjs'), 'check', '--branch', 'main', '--repo', 'acme/widgets', '--state', state],
      { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets' }, encoding: 'utf8' });
    return JSON.parse(r.stdout.trim()).state;
  };
  const ci = (conclusion) => [{ name: 'CI gate', status: 'completed', conclusion, url: 'https://github.com/acme/widgets/actions/runs/7/job/1' }];
  assert.equal(check(sha('a'), ci('failure')), 'red');
  const first = JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8'));
  // The next push is green on CI gate; Review gate runs only on PRs, so it is left out and the base reads green.
  assert.equal(check(sha('b'), ci('success')), 'green');
  assert.equal(existsSync(join(state, 'base-red.json')), false);
  assert.equal(liveBaseRed(state, { branch: 'main' }), null);
  // A later flake is a new spell, its since its own.
  spawnSync('sleep', ['1.1']);
  assert.equal(check(sha('c'), ci('failure')), 'red');
  const second = JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8'));
  assert.notEqual(second.since, first.since);
  assert.notEqual(second.repair_key, first.repair_key);
});
test('a base that could not be read keeps the record as it was', () => {
  const dir = scratch('base-red-unread-'), bin = join(dir, 'bin'), state = join(dir, 'state');
  mkdirSync(bin); mkdirSync(state);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const cfg = join(dir, 'config.md');
  writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `CI gate` |\n');
  const rec = { branch: 'main', sha: sha('a'), checks: [{ name: 'CI gate', sha: sha('a'), url: null }], merges: [], repair_key: 'base-red-main', since: 'T0', at: new Date().toISOString() };
  writeFileSync(join(state, 'base-red.json'), JSON.stringify(rec));
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'base-red.mjs'), 'check', '--branch', 'main', '--repo', 'acme/widgets', '--state', state],
    { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets' }, encoding: 'utf8' });
  assert.equal(JSON.parse(r.stdout.trim()).state, 'unread');
  assert.equal(JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8')).since, 'T0');
});

// DS-970: the REST reads go conditionally, against a counting gh stub that answers 304 to the ETag it
// last gave for a path, as GitHub does, and whose 304s the rate limit does not count.
const { ghRead, condGet, COMMIT_JQ, RUNS_JQ, PUSH_RUNS_JQ, ETAG_MS } = await import('../desk/bin/base-red.mjs');
const { parseHttp } = await import('../desk/bin/gh-calls.mjs');
const api = (store) => {
  const calls = [];
  const run = (args) => {
    const path = args[1], inm = args[3] === '-H' ? args[4].replace(/^If-None-Match: /, '') : null;
    const e = store[path];
    const r = !e ? 404 : inm === e.etag ? 304 : 200;
    calls.push({ path, conditional: inm != null, status: r });
    if (r === 404) return { status: 1, stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}' };
    if (r === 304) return { status: 1, stdout: `HTTP/2.0 304 Not Modified\nEtag: ${e.etag}\r\n\r\n` };
    return { status: 0, stdout: `HTTP/2.0 200 OK\nContent-Type: application/json\r\nEtag: ${e.etag}\r\n\r\n${JSON.stringify(e.body)}` };
  };
  return { calls, run, counted: () => calls.filter((c) => c.status !== 304).length };
};
const R = 'acme/widgets';
const commitAt = (s, parent) => ({ etag: `W/"c${s.slice(0, 4)}"`, body: { sha: s, parents: parent ? [{ sha: parent }] : [] } });
const runsAt = (tag, runs) => ({ etag: `W/"r${tag}"`, body: { total_count: runs.length, check_runs: runs.map((r) => ({ ...r, details_url: r.url, url: undefined })) } });
const tipPath = `repos/${R}/commits/main`, runsPath = (s) => `repos/${R}/commits/${s}/check-runs?filter=latest&per_page=100`;
test('DS-1860 a passing check on page two stops the walk below an in-progress tip', () => {
  const store = {
    [tipPath]: commitAt(sha('d'), sha('b')),
    [`repos/${R}/commits/${sha('b')}`]: commitAt(sha('b'), sha('a')),
    [runsPath(sha('a'))]: runsAt('old', [run('tests', 'failure')]),
  };
  store[runsPath(sha('d'))] = runsAt('tip', [{ name: 'tests', status: 'in_progress', conclusion: null }]);
  const rows = Array.from({ length: 124 }, (_, i) => run(`watcher ${i}`, 'success'));
  rows.push(run('tests', 'success'));
  store[runsPath(sha('b'))] = runsAt('first', rows.slice(0, 100));
  store[runsPath(sha('b'))].body.total_count = 125;
  store[`${runsPath(sha('b'))}&page=2`] = runsAt('second', rows.slice(100));
  store[`${runsPath(sha('b'))}&page=2`].body.total_count = 125;
  const read = () => {
    const gh = api(store);
    const state = baseState({ required: ['tests'], branch: 'main', read: ghRead(R, { run: gh.run, viaGit: false }) });
    assert.equal(gh.calls.some((c) => c.path === runsPath(sha('a'))), false);
    return state.state;
  };
  assert.equal(read(), 'green');
  delete store[`${runsPath(sha('b'))}&page=2`];
  assert.equal(read(), 'unread');
  store[`${runsPath(sha('b'))}&page=2`] = runsAt('empty', []);
  store[`${runsPath(sha('b'))}&page=2`].body.total_count = 125;
  assert.equal(read(), 'unread');
});
// A base whose required `review` check runs only on PRs, so it is never on the tip: the ticket's repro.
const base = () => ({
  [tipPath]: commitAt(sha('d'), sha('b')),
  [`repos/${R}/commits/${sha('d')}`]: commitAt(sha('d'), sha('b')),
  [`repos/${R}/commits/${sha('b')}`]: commitAt(sha('b'), sha('a')),
  [`repos/${R}/commits/${sha('a')}`]: commitAt(sha('a'), null),
  [runsPath(sha('d'))]: runsAt('t', [run('tests', 'success')]),
  [runsPath(sha('b'))]: runsAt('b', [run('tests', 'success')]),
  [runsPath(sha('a'))]: runsAt('a', [run('tests', 'failure')]),
});
const ghLoop = (path, run, now, { viaGit = false, tip = null } = {}) => {
  const c = openCache(path, { now });
  const gr = ghRead(R, { cache: c, run, viaGit: false });
  const read = viaGit ? { ...gr, tip: () => tip } : gr;
  const s = baseState({ required: ['tests', 'review'], branch: 'main', read: cachedRead(read, c, ['tests', 'review'], { now }) });
  c.save();
  return s;
};

test('DS-970 parseHttp reads the status, the ETag and the body, whatever the line endings; null status for no response', () => {
  assert.deepEqual(parseHttp('HTTP/2.0 200 OK\nEtag: W/"ab"\r\nX: 1\r\n\r\n{"a":1}'), { status: 200, etag: 'W/"ab"', body: '{"a":1}' });
  assert.deepEqual(parseHttp('HTTP/2.0 304 Not Modified\r\netag: "x"\r\n\r\n'), { status: 304, etag: '"x"', body: '' });
  assert.deepEqual(parseHttp(''), { status: null, etag: null, body: '' });
  assert.equal(parseHttp(null).status, null);
});

test('DS-970 AC1 AC4 an unmoved tip with a check that never runs on a push costs only 304s on the next loop, read via git one call', () => {
  const path = join(scratch('base-red-etag-'), 'base-runs.json');
  const gh = api(base());
  const first = ghLoop(path, gh.run, t0);
  assert.deepEqual(first, { state: 'green', absent: ['review'] });
  const n = gh.calls.length;
  const second = ghLoop(path, gh.run, t0 + 60_000);
  assert.deepEqual(second, first);
  const after = gh.calls.slice(n);
  // The tip by name and its runs (review never on it, so not kept for good): both conditional, both 304.
  assert.deepEqual(after.map((c) => [c.path, c.conditional, c.status]), [[tipPath, true, 304], [runsPath(sha('d')), true, 304]]);
  // With the tip read from origin by git, as the driver does where origin is the repo: one call, a 304.
  const viaGit = api(base()), p2 = join(scratch('base-red-etag-'), 'base-runs.json');
  ghLoop(p2, viaGit.run, t0, { viaGit: true, tip: { sha: sha('d') } });
  const m = viaGit.calls.length;
  assert.deepEqual(ghLoop(p2, viaGit.run, t0 + 60_000, { viaGit: true, tip: { sha: sha('d') } }), first);
  assert.deepEqual(viaGit.calls.slice(m).map((c) => [c.path, c.status]), [[runsPath(sha('d')), 304]]);
});

test('DS-970 AC2 AC3 a new commit is the only one read in full, and the result is the uncached read\'s', () => {
  const path = join(scratch('base-red-etag-'), 'base-runs.json');
  const store = base(), gh = api(store);
  ghLoop(path, gh.run, t0);
  store[tipPath] = commitAt(sha('e'), sha('d'));
  store[`repos/${R}/commits/${sha('e')}`] = commitAt(sha('e'), sha('d'));
  store[runsPath(sha('e'))] = runsAt('n', [run('tests', 'failure', 'u/7')]);
  const n = gh.calls.length;
  const s = ghLoop(path, gh.run, t0 + 60_000);
  const fresh = ghLoop(join(scratch('base-red-etag-'), 'base-runs.json'), api(store).run, t0 + 60_000);
  assert.deepEqual(s, fresh);
  assert.equal(s.state, 'red');
  // The tip moved (a full read) and its runs are read; the old tip's runs, never kept while it was the
  // tip, are a 304 the limit does not count, and kept from now on; b and a are not read at all.
  assert.deepEqual(gh.calls.slice(n).map((c) => [c.path, c.status]), [[tipPath, 200], [runsPath(sha('e')), 200], [runsPath(sha('d')), 304]]);
  const m = gh.calls.length;
  ghLoop(path, gh.run, t0 + 120_000);
  assert.deepEqual(gh.calls.slice(m).map((c) => [c.path, c.status]), [[tipPath, 304], [runsPath(sha('e')), 304]]);
});

test('DS-970 a changed answer on the same tip (a rerun) is a full read, not the kept one', () => {
  const path = join(scratch('base-red-etag-'), 'base-runs.json');
  const store = base(), gh = api(store);
  store[runsPath(sha('d'))] = runsAt('t1', [run('tests', 'failure', 'u/8')]);
  assert.equal(ghLoop(path, gh.run, t0).state, 'red');
  store[runsPath(sha('d'))] = runsAt('t2', [run('tests', 'success')]);
  // Past RED_KEEP_MS, so cachedRead asks again; the ETag no longer matches, so the new list comes back.
  const n = gh.calls.length;
  // The tip's new list comes back in full and reads green; a's red list, read again past RED_KEEP_MS
  // only because review is still left to find, is unchanged, so it is a 304.
  assert.equal(ghLoop(path, gh.run, t0 + RED_KEEP_MS + 1).state, 'green');
  assert.deepEqual(gh.calls.slice(n).filter((c) => c.path.includes('/check-runs')).map((c) => [c.path, c.status]), [[runsPath(sha('d')), 200], [runsPath(sha('a')), 304]]);
});

test('DS-970 condGet: a failed read is null and keeps nothing; a 304 with nothing kept is null; a commit read by SHA goes conditionally too', () => {
  const c = openCache(null);
  assert.equal(condGet('repos/x/y/nope', (j) => j, c, api({}).run), null);
  assert.equal(c.get('etag:repos/x/y/nope'), undefined);
  const odd = () => ({ status: 1, stdout: 'HTTP/2.0 304 Not Modified\r\n\r\n' });
  assert.equal(condGet('p', (j) => j, c, odd), null);
  const store = base(), gh = api(store), kept = openCache(null);
  const r = ghRead(R, { cache: kept, run: gh.run, viaGit: false });
  r.commit(sha('b')); r.commit(sha('b'));
  assert.deepEqual(gh.calls.map((x) => [x.conditional, x.status]), [[false, 200], [true, 304]]);
  assert.deepEqual(r.commit(sha('b')), { sha: sha('b'), parent: sha('a') });
  assert.equal(r.runs(sha('d'))[0].url, null);
});

test('DS-970 a spawn that errored (stdout cut at the buffer: ENOBUFS) is null and keeps nothing, never a parse of what it printed', () => {
  const c = openCache(null);
  const cut = () => ({ status: null, error: Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' }), stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"x"\r\n\r\n{"sha":"' });
  assert.equal(condGet('p', (j) => j, c, cut), null);
  assert.equal(c.get('etag:p'), undefined);
  // Even a complete-looking body is not trusted once the spawn reports an error.
  const whole = () => ({ status: null, error: new Error('ENOBUFS'), stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"x"\r\n\r\n{"a":1}' });
  assert.equal(condGet('p', (j) => j, c, whole), null);
});

// The check-runs read names no event, so a commit's check runs are kept only where their Actions run is
// one of its push runs to the base: a promotion PR whose head is the base's tip has its pull_request
// runs (and its branch's push runs) on that same commit.
const pushPath = (s) => `repos/${R}/actions/runs?head_sha=${s}&branch=main&event=push&per_page=100`;
const actionsUrl = (id) => `https://github.com/${R}/actions/runs/${id}/job/1`;
// Every workflow run on each commit, of every event; the API answers event=push&branch=main with the push runs to main only.
const workflowRuns = {
  [sha('d')]: [{ id: 30, event: 'push', head_branch: 'main' }, { id: 31, event: 'pull_request', head_branch: 'batch/x' }, { id: 32, event: 'push', head_branch: 'batch/x' }],
  [sha('b')]: [{ id: 20, event: 'push', head_branch: 'main' }],
};
const pushAt = (s) => {
  const w = workflowRuns[s].filter((r) => r.event === 'push' && r.head_branch === 'main');
  return { etag: `W/"p${s.slice(0, 4)}"`, body: { total_count: w.length, workflow_runs: w } };
};
const mixed = (tipRuns) => ({
  [tipPath]: commitAt(sha('d'), sha('b')),
  [`repos/${R}/commits/${sha('b')}`]: commitAt(sha('b'), null),
  [runsPath(sha('d'))]: runsAt('m', tipRuns),
  [runsPath(sha('b'))]: runsAt('mb', [run('tests', 'success', actionsUrl(20))]),
  [pushPath(sha('d'))]: pushAt(sha('d')),
  [pushPath(sha('b'))]: pushAt(sha('b')),
});
const mixedState = (store, required = ['tests'], gh = api(store)) => baseState({ required, branch: 'main', read: ghRead(R, { cache: null, run: gh.run, viaGit: false, branch: 'main' }) });

test('DS-1098 AC1 a promotion PR\'s failed pull_request run on the tip is not red main; the push run below stands', () => {
  assert.deepEqual(mixedState(mixed([run('tests', 'failure', actionsUrl(31))])), { state: 'green', tip_pending: true });
  // nor is a failed push run of the promotion branch on the same commit
  assert.deepEqual(mixedState(mixed([run('tests', 'failure', actionsUrl(31)), run('e2e', 'failure', actionsUrl(32))]), ['tests', 'e2e']), { state: 'green', tip_pending: true, absent: ['e2e'] });
});

test('DS-1098 AC2 a failed push run on the tip is red main as before, beside a pull_request run', () => {
  assert.deepEqual(mixedState(mixed([run('tests', 'failure', actionsUrl(30)), run('lint', 'failure', actionsUrl(31))])),
    { state: 'red', sha: sha('d'), checks: [{ name: 'tests', sha: sha('d'), url: actionsUrl(30) }] });
});

test('DS-1098 a check run naming no Actions run is kept; with none, the push runs are not read; an unread push list is unread', () => {
  const ci = 'https://ci.example.com/build/9';
  assert.equal(mixedState(mixed([run('tests', 'failure', ci), run('lint', 'success', actionsUrl(31))])).state, 'red');
  const store = mixed([run('tests', 'failure', ci)]), gh = api(store);
  assert.equal(mixedState(store, ['tests'], gh).state, 'red');
  assert.deepEqual(gh.calls.filter((c) => c.path.includes('/actions/runs?')), []);
  const lost = mixed([run('tests', 'failure', actionsUrl(30))]);
  delete lost[pushPath(sha('d'))];
  assert.equal(mixedState(lost).state, 'unread');
  // more push runs than one page is not a complete list
  const many = mixed([run('tests', 'failure', actionsUrl(30))]);
  many[pushPath(sha('d'))].body.total_count = 101;
  assert.equal(mixedState(many).state, 'unread');
});

test('DS-1358 the push runs are one read for the check runs and the waiting runs; one kept in an older shape is read again', () => {
  const store = mixed([run('tests', 'failure', actionsUrl(30))]), kept = openCache(null);
  for (const r of store[pushPath(sha('d'))].body.workflow_runs) r.status = 'completed';
  // An id-only list kept under the path alone, as before the projection carried each run's status.
  kept.set(`etag:${pushPath(sha('d'))}`, { etag: store[pushPath(sha('d'))].etag, value: ['30'] }, { ttl: ETAG_MS });
  const gh = api(store), read = ghRead(R, { cache: kept, run: gh.run, viaGit: false, branch: 'main' });
  assert.deepEqual(read.waiting(sha('d')), [{ id: '30', status: 'completed', conclusion: null }]);
  assert.deepEqual(read.runs(sha('d')).map((r) => r.url), [actionsUrl(30)]);
  assert.deepEqual(gh.calls.filter((c) => c.path === pushPath(sha('d'))).map((c) => [c.conditional, c.status]), [[false, 200], [true, 304]]);
});

// Recorded from GitHub for one main tip: filter=latest keeps a same-named check run per suite, and the
// push runs' ids are the ones its Actions check runs' details_url name.
test('DS-1098 on a recorded main tip only the push runs\' check runs are kept, not the workflow_run or schedule ones', () => {
  const rec = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'base-red-main-tip.json'), 'utf8'));
  const repo = 'bigbenjoman/desk-skills';
  const gh = api({
    [`repos/${repo}/commits/${rec.sha}/check-runs?filter=latest&per_page=100`]: { etag: 'W/"rc"', body: rec.check_runs },
    [`repos/${repo}/actions/runs?head_sha=${rec.sha}&branch=main&event=push&per_page=100`]: { etag: 'W/"rp"', body: rec.push_runs },
  });
  const kept = ghRead(repo, { cache: null, run: gh.run, viaGit: false, branch: 'main' }).runs(rec.sha);
  assert.deepEqual(kept.map((r) => r.name).sort(), ['bash 3.2', 'macOS plan', 'macOS shard 1/4', 'macOS shard 2/4', 'macOS shard 3/4', 'macOS shard 4/4',
    'plan', 'shard 1/6', 'shard 2/6', 'shard 3/6', 'shard 4/6', 'shard 5/6', 'shard 6/6']);
});

// Recorded from GitHub for a main commit whose one push run was cancelled: its `tests` summary job runs
// always, so it concluded failure for the shards cancelled under it, while `record main` passed.
const cancelledMain = (below) => {
  const rec = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'base-red-main-cancelled.json'), 'utf8'));
  const repo = 'bigbenjoman/desk-skills', parent = sha('b'), url = `https://github.com/${repo}/actions/runs/9/job/1`;
  const store = {
    [`repos/${repo}/commits/main`]: commitAt(rec.sha, parent),
    [`repos/${repo}/commits/${parent}`]: commitAt(parent, null),
    [`repos/${repo}/commits/${rec.sha}/check-runs?filter=latest&per_page=100`]: { etag: 'W/"rc"', body: rec.check_runs },
    [`repos/${repo}/actions/runs?head_sha=${rec.sha}&branch=main&event=push&per_page=100`]: { etag: 'W/"rp"', body: rec.push_runs },
    [`repos/${repo}/commits/${parent}/check-runs?filter=latest&per_page=100`]: runsAt('b', [run('tests', below, url)]),
    [`repos/${repo}/actions/runs?head_sha=${parent}&branch=main&event=push&per_page=100`]: { etag: 'W/"pb"', body: { total_count: 1, workflow_runs: [{ id: 9, conclusion: below }] } },
  };
  return { rec, url, read: ghRead(repo, { cache: null, run: api(store).run, viaGit: false, branch: 'main' }) };
};
test('DS-1384 on a recorded cancelled main run the failed summary check reads cancelled, and its passes stand', () => {
  const { rec, read } = cancelledMain('success');
  const kept = read.runs(rec.sha), of = (n) => kept.filter((r) => r.name === n).map((r) => r.conclusion);
  assert.deepEqual([of('tests'), of('record main'), of('plan'), of('shard 1/6')], [['cancelled'], ['success'], ['success'], ['cancelled']]);
});
test('DS-1384 AC1 AC3 AC4 the merge driver\'s read of main passes over a cancelled push run to the run below it', () => {
  assert.deepEqual(baseState({ required: ['tests'], branch: 'main', read: cancelledMain('success').read }), { state: 'green', tip_pending: true });
  const red = cancelledMain('failure');
  assert.deepEqual(baseState({ required: ['tests'], branch: 'main', read: red.read }), { state: 'red', sha: red.rec.sha, checks: [{ name: 'tests', sha: sha('b'), url: red.url }] });
  assert.equal(baseState({ required: ['tests'], branch: 'main', read: cancelledMain('cancelled').read }).state, 'unknown');
});
test('DS-1384 condGet: a value kept under another projection is read in full, then kept under this one', () => {
  const c = openCache(null), gh = api({ p: { etag: 'W/"x"', body: { a: 1 } } });
  for (const jq of ['old', 'new', 'new']) condGet('p', (j) => j, c, gh.run, jq);
  assert.deepEqual(gh.calls.map((x) => [x.conditional, x.status]), [[false, 200], [false, 200], [true, 304]]);
});

// jq stands in for gh's own (gojq): the projections use nothing the two differ on.
const hasJq = spawnSync('jq', ['--version']).status === 0;
if (!hasJq) console.log('skip DS-970 projection check: jq not installed');
if (hasJq) test('DS-970 each read sends its gh-side projection, and what it gives is picked as the whole body is', () => {
  const sent = [], gh = api(base());
  const r = ghRead(R, { cache: openCache(null), run: (a) => (sent.push(a), gh.run(a)), viaGit: false });
  r.commit(sha('b')); r.runs(sha('d'));
  assert.deepEqual(sent.map((a) => a[a.indexOf('--jq') + 1]), [COMMIT_JQ, RUNS_JQ]);
  const project = (expr, body) => {
    const out = spawnSync('jq', ['-c', expr], { input: JSON.stringify(body), encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  // Bodies as GitHub sends them, with what no pick reads (a commit's file patches, a run's output) beside what one does.
  const patch = { files: [{ filename: 'x', patch: '+'.repeat(5000) }] };
  const bodies = [
    [COMMIT_JQ, { sha: sha('b'), parents: [{ sha: sha('a'), url: 'u' }, { sha: sha('c') }], ...patch }],
    [COMMIT_JQ, { sha: sha('a'), parents: [], ...patch }],
    [COMMIT_JQ, { sha: sha('a'), ...patch }],
    [RUNS_JQ, { total_count: 2, check_runs: [{ name: 'tests', status: 'completed', conclusion: 'failure', details_url: 'u/1', html_url: 'h/1', output: { text: 'x'.repeat(5000) } }, { name: 'lint', status: 'queued', conclusion: null, html_url: 'h/2' }] }],
    [RUNS_JQ, { message: 'odd' }],
  ];
  const pushBody = { total_count: 2, workflow_runs: [{ id: 30, event: 'push', status: 'completed', conclusion: 'cancelled', head_commit: { message: 'x'.repeat(5000) } }, { id: 33, event: 'push', status: 'pending' }] };
  assert.deepEqual(JSON.parse(project(PUSH_RUNS_JQ, pushBody)), { total_count: 2, workflow_runs: [{ id: 30, status: 'completed', conclusion: 'cancelled' }, { id: 33, status: 'pending', conclusion: null }] });
  for (const [expr, body] of bodies) {
    const answer = (txt) => () => ({ status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: W/"e"\r\n\r\n${txt}` });
    const call = (txt) => { const g = ghRead(R, { cache: null, run: answer(txt), viaGit: false }); return expr === COMMIT_JQ ? g.commit(sha('a')) : g.runs(sha('a')); };
    const projected = project(expr, body);
    assert.deepEqual(call(projected), call(JSON.stringify(body)));
    assert.ok(projected.length < 1000, `projected to ${projected.length} bytes`);
  }
});

test('DS-970 AC2 past CACHE_MS, when cachedRead\'s own entries expire, the whole walk is read again as 304s only, and again past the next', () => {
  const path = join(scratch('base-red-etag-'), 'base-runs.json');
  const gh = api(base());
  const first = ghLoop(path, gh.run, t0);
  const last = t0 + 2 * CACHE_MS + 120_000;
  for (const at of [t0 + CACHE_MS + 60_000, last]) {
    const n = gh.calls.length;
    assert.deepEqual(ghLoop(path, gh.run, at), first);
    const after = gh.calls.slice(n);
    assert.ok(after.some((c) => c.path === runsPath(sha('a'))), 'the walk below the tip is read again');
    assert.deepEqual(after.filter((c) => c.status !== 304), [], 'nothing but 304s');
  }
  // An ETag nothing has used for ETAG_MS is dropped.
  const gone = openCache(path, { now: last + ETAG_MS + 1 });
  assert.notEqual(openCache(path, { now: last }).get(etagKey(runsPath(sha('a')), RUNS_JQ)), undefined);
  assert.equal(gone.get(etagKey(runsPath(sha('a')), RUNS_JQ)), undefined);
});

test('read-cache: an entry set with its own ttl outlives the cache\'s, and one without it does not', () => {
  const path = join(scratch('read-cache-ttl-'), 'c.json');
  const c = openCache(path, { now: t0 });
  c.set('short', 1); c.set('long', 2, { ttl: 2 * CACHE_MS });
  c.save();
  assert.deepEqual([openCache(path, { now: t0 + CACHE_MS + 1 }).get('short'), openCache(path, { now: t0 + CACHE_MS + 1 }).get('long')], [undefined, 2]);
  assert.equal(openCache(path, { now: t0 + 2 * CACHE_MS + 1 }).get('long'), undefined);
});

// #1532: a pass of a check main was red on counts only where its job ran work.
{
  const { ranWork, failingFiles, untestedWords, readGreenRec } = await import('../desk/bin/base-red.mjs');
  const was = { branch: 'main', checks: [{ name: 'tests', sha: sha('a'), url: 'u/job/1', files: ['guards.spec.ts'] }] };
  const idleLog = 'No tasks were executed as part of this run.\n Tasks:    0 successful, 0 total\n';
  const workRead = (commits, verdicts, calls = []) => ({ ...reader(commits), work: (w, prev) => { calls.push([w, prev]); return verdicts[w.url] ?? 'ran'; } });

  test('#1532 ranWork: turbo with 0 tasks is no work; any task, the failing file, or no signal is work', () => {
    assert.equal(ranWork(idleLog), 'none');
    assert.equal(ranWork('\x1b[1mTasks:\x1b[0m    0 successful, 0 total'), 'none');
    assert.equal(ranWork('Tasks:    0 successful, 0 total\nTasks:    3 successful, 3 total'), 'ran');
    assert.equal(ranWork(`${idleLog}PASS src/guards.spec.ts`, ['guards.spec.ts']), 'ran');
    assert.equal(ranWork('pytest: 12 passed'), 'ran');
    assert.equal(ranWork(null), 'ran');
  });
  test('#1532 failingFiles names the test files on a log\'s failing-file lines only', () => {
    assert.deepEqual(failingFiles('PASS a.spec.ts\n\x1b[31mFAIL\x1b[0m src/inngest-function-guards.spec.ts\n FAIL b.test.tsx > x'), ['inngest-function-guards.spec.ts', 'b.test.tsx']);
    assert.deepEqual(failingFiles(null), []);
  });

  test('#1532 AC1/AC2 a pass of the red check that ran nothing keeps main red as it was, with no_work', () => {
    const calls = [];
    const s = baseState({ required: ['tests'], branch: 'main', was, read: workRead({ [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/2')] } }, { 'u/job/2': 'none' }, calls) });
    assert.deepEqual(s, { state: 'red', sha: sha('b'), checks: was.checks, no_work: [{ name: 'tests', sha: sha('b'), url: 'u/job/2' }] });
    assert.deepEqual(calls[0][1], was.checks[0]);
  });
  test('#1532 AC1 below an idle pass the walk reads on, and finds the failure still there', () => {
    const s = baseState({ required: ['tests'], branch: 'main', was, read: workRead({
      [sha('c')]: { parent: sha('b'), runs: [run('tests', 'success', 'u/job/3')] },
      [sha('b')]: { parent: null, runs: [run('tests', 'failure', 'u/job/1')] },
    }, { 'u/job/3': 'none' }) });
    assert.equal(s.state, 'red');
    assert.deepEqual(s.checks.map((c) => c.sha), [sha('b')]);
    assert.deepEqual(s.no_work.map((w) => w.sha), [sha('c')]);
  });
  test('#1532 a pass that ran work below an idle tip pass reads green, standing for the tip', () => {
    const s = baseState({ required: ['tests'], branch: 'main', was, read: workRead({
      [sha('c')]: { parent: sha('b'), runs: [run('tests', 'success', 'u/job/3')] },
      [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/4')] },
    }, { 'u/job/3': 'none' }) });
    assert.deepEqual(s, { state: 'green' });
  });
  test('#1532 a pass that ran work, a check not red before, and a read with no work() read as before', () => {
    assert.deepEqual(baseState({ required: ['tests'], branch: 'main', was, read: workRead({ [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/2')] } }, {}) }), { state: 'green' });
    const calls = [];
    assert.deepEqual(baseState({ required: ['tests'], branch: 'main', was: { ...was, branch: 'dev' }, read: workRead({ [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/2')] } }, { 'u/job/2': 'none' }, calls) }), { state: 'green' });
    assert.equal(calls.length, 0);
    assert.deepEqual(baseState({ required: ['tests'], branch: 'main', was, read: reader({ [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/2')] } }) }), { state: 'green' });
  });
  test('#1532 a failing run\'s test files are read once and kept on its check', () => {
    let reads = 0;
    const read = { ...reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/job/1')] } }), files: () => { reads++; return ['guards.spec.ts']; } };
    const s = baseState({ required: ['tests'], branch: 'main', read });
    assert.deepEqual(s.checks, [{ name: 'tests', sha: sha('a'), url: 'u/job/1', files: ['guards.spec.ts'] }]);
    baseState({ required: ['tests'], branch: 'main', read, was: { branch: 'main', checks: s.checks } });
    assert.equal(reads, 1);
  });
  test('#1532 AC2 the record keeps no_work and the batch line says main\'s last green run tested nothing', () => {
    const s = { state: 'red', sha: sha('b'), checks: was.checks, no_work: [{ name: 'tests', sha: sha('b'), url: 'u/job/2' }] };
    const rec = nextRecord(null, s, { branch: 'main', merges: [], at: '2026-11-26T18:00:00Z' });
    assert.deepEqual(rec.no_work, s.no_work);
    assert.equal(untestedWords(rec), 'main\'s last green run tested nothing for "tests"');
    assert.match(batchLine(rec, { repair: { key: rec.repair_key, state: 'queued' } }), /main's last green run tested nothing for "tests", so it stays red\./);
    assert.equal(nextRecord(null, { ...s, no_work: undefined }, { branch: 'main', merges: [], at: '2026-11-26T18:00:00Z' }).no_work, undefined);
  });
  test('#1532 AC1 a skipped run of the red check is no work: main stays red as it was, with no_work', () => {
    const skipped = (url) => ({ name: 'tests', status: 'completed', conclusion: 'skipped', url });
    const commits = {};
    for (let i = 0; i < WALK; i++) commits[sha(String(i))] = { parent: i < WALK - 1 ? sha(String(i + 1)) : null, runs: [skipped(`u/job/${i}`)] };
    const s = baseState({ required: ['tests'], branch: 'main', was, read: reader(commits) });
    assert.deepEqual([s.state, s.checks, s.no_work.length, s.no_work[0]], ['red', was.checks, WALK, { name: 'tests', sha: sha('0'), url: 'u/job/0' }]);
    // A skipped tip over a pass that ran work stands for the tip; a check not red before reads as it did.
    assert.deepEqual(baseState({ required: ['tests'], branch: 'main', was, read: reader({ [sha('c')]: { parent: sha('b'), runs: [skipped('u/job/3')] }, [sha('b')]: { parent: null, runs: [run('tests', 'success', 'u/job/4')] } }) }), { state: 'green' });
    assert.equal(baseState({ required: ['tests'], branch: 'main', read: reader(commits) }).state, 'unknown');
  });
  test('#1532 AC1 ghRead reads a check\'s job log by the job id in its URL: a turbo run of 0 tasks is no work, a failing run names its spec', () => {
    const fixture = (f) => readFileSync(join(import.meta.dirname, 'fixtures', f), 'utf8');
    const calls = [];
    const logs = { 'repos/acme/widgets/actions/jobs/45875655153/logs': fixture('gh-job-log-turbo-no-tasks.txt'), 'repos/acme/widgets/actions/jobs/45870000001/logs': fixture('gh-job-log-jest-fail.txt') };
    const stub = (args) => { calls.push(args.join(' ')); return logs[args[1]] != null ? { status: 0, stdout: logs[args[1]] } : { status: 1, stdout: '' }; };
    const read = ghRead('acme/widgets', { run: stub, viaGit: false });
    const files = read.files('https://github.com/acme/widgets/actions/runs/9/job/45870000001');
    assert.deepEqual(files, ['inngest-function-guards.spec.ts']);
    assert.equal(read.work({ url: 'https://github.com/acme/widgets/actions/runs/9/job/45875655153' }, { files }), 'none');
    assert.equal(read.work({ url: 'https://github.com/acme/widgets/actions/runs/9/job/45870000001' }, { files }), 'ran');
    // A URL with no job id, or a log that cannot be read, reads as work: the base reads as it did before.
    assert.equal(read.work({ url: 'https://github.com/acme/widgets/actions/runs/9' }, { files }), 'ran');
    assert.equal(read.work({ url: 'https://github.com/acme/widgets/actions/runs/9/job/1' }, { files }), 'ran');
    assert.equal(calls.filter((c) => c.includes('/actions/jobs/')).length, 4);
  });
  test('DS-1399 AC1 a job log GitHub failed is kept failed in the cache and not asked for again; a rate-limit refusal is', () => {
    const calls = [];
    const stub = (args) => {
      calls.push(args[1]);
      if (args[1].includes('/jobs/1/')) return { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
      return { status: 1, stdout: '', stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' };
    };
    const cache = openCache(null);
    for (let i = 0; i < 3; i++) {
      const read = ghRead('acme/widgets', { cache, run: stub, viaGit: false });
      assert.equal(read.files('https://github.com/acme/widgets/actions/runs/9/job/1'), null);
      assert.equal(read.files('https://github.com/acme/widgets/actions/runs/9/job/2'), null);
    }
    assert.deepEqual([calls.filter((c) => c.includes('/jobs/1/')).length, calls.filter((c) => c.includes('/jobs/2/')).length], [1, 3]);
    assert.equal(cache.get('failed:job-log:1'), true);
  });
  test('#1532 AC1/AC3 the driver\'s check keeps main red on a pass whose job log ran nothing, and a green read records the tip it read', () => {
    const dir = scratch('base-red-work-'), bin = join(dir, 'bin'), state = join(dir, 'state'), runsFile = join(dir, 'runs.json'), tipFile = join(dir, 'tip');
    mkdirSync(bin); mkdirSync(state);
    const logFile = join(import.meta.dirname, 'fixtures', 'gh-job-log-turbo-no-tasks.txt');
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2), tip = fs.readFileSync('${tipFile}', 'utf8');
const ok = (body) => process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n' + JSON.stringify(body));
if (a[0] === 'api' && a[1] === 'repos/acme/widgets/commits/main') ok({ sha: tip, parents: [] });
else if (a[0] === 'api' && a[1].startsWith('repos/acme/widgets/commits/' + tip + '/check-runs')) ok({ check_runs: JSON.parse(fs.readFileSync('${runsFile}', 'utf8')).map((r) => ({ ...r, details_url: r.url })) });
else if (a[0] === 'api' && a[1] === 'repos/acme/widgets/actions/runs?head_sha=' + tip + '&branch=main&event=push&per_page=100') ok({ total_count: 1, workflow_runs: [{ id: 7 }] });
else if (a[0] === 'api' && a[1] === 'repos/acme/widgets/actions/jobs/2/logs') process.stdout.write(fs.readFileSync('${logFile}', 'utf8'));
else process.exit(1);
`, { mode: 0o755 });
    const cfg = join(dir, 'config.md');
    writeFileSync(cfg, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `tests` |\n');
    const check = (tip, runs) => {
      writeFileSync(tipFile, tip); writeFileSync(runsFile, JSON.stringify(runs));
      const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'base-red.mjs'), 'check', '--branch', 'main', '--repo', 'acme/widgets', '--state', state],
        { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets' }, encoding: 'utf8' });
      return JSON.parse(r.stdout.trim()).state;
    };
    const job = (id, conclusion) => [{ name: 'tests', status: 'completed', conclusion, url: `https://github.com/acme/widgets/actions/runs/7/job/${id}` }];
    assert.equal(check(sha('a'), job(1, 'failure')), 'red');
    // The docs-only push: its job passed and its log shows turbo ran 0 tasks.
    assert.equal(check(sha('b'), job(2, 'success')), 'red');
    const rec = JSON.parse(readFileSync(join(state, 'base-red.json'), 'utf8'));
    assert.deepEqual([rec.checks[0].sha, rec.no_work], [sha('a'), [{ name: 'tests', sha: sha('b'), url: 'https://github.com/acme/widgets/actions/runs/7/job/2' }]]);
    assert.equal(existsSync(join(state, GREEN_FILE)), false);
    // A pass whose log is not a no-work one ends the red, and the green record names the tip it read.
    assert.equal(check(sha('c'), job(3, 'success')), 'green');
    assert.equal(existsSync(join(state, 'base-red.json')), false);
    assert.equal(JSON.parse(readFileSync(join(state, GREEN_FILE), 'utf8')).sha, sha('c'));
  });
  test('#1532 readGreenRec reads the tip SHA a green record keeps; readGreen still gives its time', () => {
    const dir = scratch('base-green-sha-');
    writeFileSync(join(dir, GREEN_FILE), JSON.stringify({ branch: 'main', at: '2026-11-26T18:00:00Z', sha: sha('b') }));
    assert.deepEqual(readGreenRec(dir, 'main'), { at: '2026-11-26T18:00:00Z', sha: sha('b') });
    assert.equal(readGreen(dir, 'main'), '2026-11-26T18:00:00Z');
    writeFileSync(join(dir, GREEN_FILE), JSON.stringify({ branch: 'main', at: '2026-11-26T18:00:00Z' }));
    assert.deepEqual(readGreenRec(dir, 'main'), { at: '2026-11-26T18:00:00Z', sha: null });
    assert.equal(readGreenRec(dir, 'dev'), null);
  });
}

// DS-1184: a feature base is read by §4 Base checks, which base-tests.yml's push run reports, and one with
// no run of them on its head 30 minutes on reads no_ci rather than unknown.
{
  const { checksFor, tipSeen, noCi, liveNoCi, NO_CI_MS, TIP_FILE, NO_CI_FILE } = await import('../desk/bin/base-red.mjs');
  const BASE = 'base tests / tests';
  test('DS-1184 a feature base is read by §4 Base checks; the default branch, or a row with none, by §4 Required checks', () => {
    assert.deepEqual(checksFor('feat/x', { home: 'main', required: ['tests'], base: [BASE] }), { checks: [BASE], feature: true });
    assert.deepEqual(checksFor('main', { home: 'main', required: ['tests'], base: [BASE] }), { checks: ['tests'], feature: false });
    assert.deepEqual(checksFor('feat/x', { home: 'main', required: ['tests'], base: [] }), { checks: ['tests'], feature: false });
  });
  test('DS-1184 a tip keeps the time it was first read until it moves', () => {
    const was = { branch: 'feat/x', sha: sha('a'), at: 'T0' };
    assert.equal(tipSeen(was, 'feat/x', sha('a'), 'T1'), was);
    assert.deepEqual(tipSeen(was, 'feat/x', sha('b'), 'T1'), { branch: 'feat/x', sha: sha('b'), at: 'T1' });
    assert.deepEqual(tipSeen(was, 'feat/y', sha('a'), 'T1'), { branch: 'feat/y', sha: sha('a'), at: 'T1' });
  });
  test('DS-1184 AC5 noCi: no run on the tip 30 minutes on is no_ci, from unknown or green below the tip; red, a run on the tip, or a newer tip are not', () => {
    const now = Date.parse('2026-11-29T10:00:00Z'), seen = (mins) => ({ branch: 'feat/x', sha: sha('a'), at: new Date(now - mins * 60e3).toISOString() });
    const unknown = { state: 'unknown', why: 'w' };
    assert.deepEqual(noCi(unknown, { checks: [BASE], tipRuns: [], seen: seen(31), now }),
      { state: 'no_ci', sha: sha('a'), since: seen(31).at, checks: [BASE], why: `no run of "${BASE}" on the tip ${sha('a').slice(0, 12)} since it was first read at ${seen(31).at}` });
    assert.equal(noCi({ state: 'green', tip_pending: true }, { checks: [BASE], tipRuns: [run('tests', 'success')], seen: seen(31), now }).state, 'no_ci');
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [], seen: seen(29), now }), unknown);
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [{ name: BASE, status: 'queued' }], seen: seen(31), now }), unknown);
    const red = { state: 'red', sha: sha('a'), checks: [] };
    assert.equal(noCi(red, { checks: [BASE], tipRuns: [], seen: seen(31), now }), red);
    assert.equal(noCi({ state: 'green' }, { checks: [BASE], tipRuns: [], seen: seen(31), now }).state, 'green');
    assert.equal(NO_CI_MS, 30 * 60e3);
  });
  // base-tests.yml keeps one run going and one waiting per base, and a waiting run posts no
  // check run until it starts, so a tip behind a long run has a push run waiting and no check run.
  test('DS-1358 AC3 AC4 a tip whose push run waits behind a running one is not no_ci; green from below it stays tip_pending', () => {
    const now = Date.parse('2026-12-04T10:00:00Z'), seen = { branch: 'feat/x', sha: sha('c'), at: new Date(now - 45 * 60e3).toISOString() };
    const unknown = { state: 'unknown', why: 'w' }, pending = { state: 'green', tip_pending: true };
    // The tip's base tests run, pending on its concurrency group (GitHub's status for it), the one below in progress.
    const waiting = [{ id: '8', status: 'pending' }];
    // AC3: 45 minutes behind a running one, read as a value or lazily.
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [], seen, waiting, now }), unknown);
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [], seen, waiting: () => waiting, now }), unknown);
    for (const status of ['queued', 'waiting', 'requested', 'in_progress']) assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [], seen, waiting: [{ id: '1', status }], now }), unknown, status);
    // AC4: newest completed run green below the tip, the tip's own waiting: green with the tip pending, as today.
    const s = baseState({ required: [BASE], branch: 'feat/x', read: reader({
      [sha('c')]: { parent: sha('b'), runs: [] },
      [sha('b')]: { parent: sha('a'), runs: [{ name: BASE, status: 'in_progress', conclusion: null }] },
      [sha('a')]: { parent: null, runs: [run(BASE, 'success')] },
    }) });
    assert.deepEqual(s, pending);
    assert.deepEqual(noCi(s, { checks: [BASE], tipRuns: [], seen, waiting, now }), pending);
    // A push run that completed with no check run (one replaced while it waited), none at all, or an unread list: no_ci as before.
    for (const w of [[{ id: '2', status: 'completed' }], [], null, () => null, [{ id: '3' }]]) assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [], seen, waiting: w, now }).state, 'no_ci', JSON.stringify(w));
    // Red stays red, and a check run on the tip needs no read of its push runs.
    const red = { state: 'red', sha: sha('c'), checks: [] };
    assert.equal(noCi(red, { checks: [BASE], tipRuns: [], seen, waiting, now }), red);
    let asked = 0;
    noCi(unknown, { checks: [BASE], tipRuns: [{ name: BASE, status: 'queued' }], seen, waiting: () => { asked++; return []; }, now });
    assert.equal(asked, 0);
  });
  // base-tests.yml's `base gate` job skips the `base tests` job on a branch it reads as a ticket's.
  test('DS-1366 AC4 noCi: a tip whose base tests job the gate skipped is not no_ci; a run still going, the gate alone or another workflow\'s is', () => {
    const now = Date.parse('2026-12-05T10:00:00Z'), seen = { branch: 'feat/x', sha: sha('a'), at: new Date(now - 60 * 60e3).toISOString() };
    const unknown = { state: 'unknown', why: 'w' };
    const gate = { name: 'base gate', status: 'completed', conclusion: 'success' };
    const skipped = { name: 'base tests', status: 'completed', conclusion: 'skipped' };
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [gate, skipped], seen, now }), unknown);
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [skipped], seen, now }), unknown);
    assert.equal(noCi({ state: 'green', tip_pending: true }, { checks: [BASE], tipRuns: [skipped], seen, now }).state, 'green');
    // Another job of the called workflow, under `base tests / `, is CI having run there too.
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [{ name: 'base tests / plan', status: 'completed', conclusion: 'success' }], seen, now }), unknown);
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [{ ...skipped, status: 'in_progress', conclusion: null }], seen, now }).state, 'no_ci');
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [gate], seen, now }).state, 'no_ci');
    assert.equal(noCi(unknown, { checks: [BASE], tipRuns: [{ name: 'base testsuite', status: 'completed', conclusion: 'success' }], seen, now }).state, 'no_ci');
    assert.equal(noCi(unknown, { checks: ['tests'], tipRuns: [skipped], seen, now }).state, 'no_ci');
  });
  test('DS-1184 AC3 AC4 AC5 the driver\'s check on a feature base: red and green by its base check, no_ci 30 minutes on with none, cleared by a run', () => {
    const dir = scratch('base-red-feature-'), bin = join(dir, 'bin'), state = join(dir, 'state'), runsFile = join(dir, 'runs.json'), tipFile = join(dir, 'tip'), pushFile = join(dir, 'push.json');
    mkdirSync(bin); mkdirSync(state);
    writeFileSync(pushFile, JSON.stringify([{ id: 7, status: 'completed' }]));
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'), a = process.argv.slice(2), tip = fs.readFileSync('${tipFile}', 'utf8');
const ok = (body) => process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n' + JSON.stringify(body));
if (a[0] === 'api' && a[1] === 'repos/acme/widgets/commits/feat%2Fx') ok({ sha: tip, parents: [] });
else if (a[0] === 'api' && a[1].startsWith('repos/acme/widgets/commits/' + tip + '/check-runs')) ok({ check_runs: JSON.parse(fs.readFileSync('${runsFile}', 'utf8')).map((r) => ({ ...r, details_url: r.url })) });
else if (a[0] === 'api' && a[1] === 'repos/acme/widgets/actions/runs?head_sha=' + tip + '&branch=feat%2Fx&event=push&per_page=100') { const w = JSON.parse(fs.readFileSync('${pushFile}', 'utf8')); ok({ total_count: w.length, workflow_runs: w }); }
else process.exit(1);
`, { mode: 0o755 });
    const cfg = join(dir, 'config.md');
    writeFileSync(cfg, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n| Default branch | \`main\` |\n\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | \`tests\` |\n| Base checks | \`${BASE}\` |\n`);
    const check = (tip, runs) => {
      writeFileSync(tipFile, tip); writeFileSync(runsFile, JSON.stringify(runs));
      const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'base-red.mjs'), 'check', '--branch', 'feat/x', '--repo', 'acme/widgets', '--state', state],
        { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_DEFAULT_BRANCH: 'feat/x' }, encoding: 'utf8' });
      return JSON.parse(r.stdout.trim());
    };
    const job = (name, conclusion) => [{ name, status: 'completed', conclusion, url: 'https://github.com/acme/widgets/actions/runs/7/job/1' }];
    // AC3: the base suite failed at the head.
    const red = check(sha('a'), job(BASE, 'failure'));
    assert.deepEqual([red.state, red.checks.map((c) => c.name)], ['red', [BASE]]);
    // AC4: it passed at the head.
    assert.equal(check(sha('b'), job(BASE, 'success')).state, 'green');
    assert.equal(existsSync(join(state, 'base-red.json')), false);
    // A `tests` run on the head is not the base's check, so the head still has no CI.
    assert.equal(check(sha('c'), job('tests', 'success')).state, 'unknown');
    assert.equal(JSON.parse(readFileSync(join(state, TIP_FILE), 'utf8')).sha, sha('c'));
    assert.equal(existsSync(join(state, NO_CI_FILE)), false);
    // AC5: 30 minutes after the head was first read, still no run: no_ci, kept for needs-you.
    const since = new Date(Date.now() - NO_CI_MS - 60e3).toISOString();
    writeFileSync(join(state, TIP_FILE), JSON.stringify({ branch: 'feat/x', sha: sha('c'), at: since }));
    assert.equal(check(sha('c'), []).state, 'no_ci');
    assert.deepEqual(Object.entries(liveNoCi(state, { branch: 'feat/x' })).filter(([k]) => k !== 'at'), [['branch', 'feat/x'], ['sha', sha('c')], ['since', since], ['checks', [BASE]]]);
    // Its base tests run waiting behind a running one, past the 30 minutes, is not no CI.
    writeFileSync(pushFile, JSON.stringify([{ id: 7, status: 'pending' }]));
    assert.equal(check(sha('c'), []).state, 'unknown');
    assert.equal(liveNoCi(state), null);
    writeFileSync(pushFile, JSON.stringify([{ id: 7, status: 'completed' }]));
    assert.equal(check(sha('c'), []).state, 'no_ci');
    // A run on the head ends it.
    assert.equal(check(sha('c'), job(BASE, 'success')).state, 'green');
    assert.equal(liveNoCi(state), null);
  });
}

// A red summary check names the jobs under it that failed; a repair merged with the base still red is
// followed by one more once a failed run includes its merge, up to the cap.
{
  const mod = await import('../desk/bin/base-red.mjs');
  const { applySet } = await import('../desk/bin/queue-writer.mjs');
  const { repairAfter, failedOn, REPAIR_CAP, REPAIR_CAP_MS } = mod;
  test('AC4 a red check names the failed jobs of its run, its own job left out, read once and kept', () => {
    let reads = 0;
    const read = { ...reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/runs/7/job/3')] } }), jobs: () => { reads++; return ['types', 'shard 1/6']; } };
    const s = baseState({ required: ['tests'], branch: 'main', read });
    assert.deepEqual(s.checks, [{ name: 'tests', sha: sha('a'), url: 'u/runs/7/job/3', jobs: ['types', 'shard 1/6'] }]);
    baseState({ required: ['tests'], branch: 'main', read, was: { branch: 'main', checks: s.checks } });
    assert.equal(reads, 1);
    const rec = nextRecord(null, s, { branch: 'main', merges: [], at: '2026-12-01T10:00:00Z' });
    assert.deepEqual(rec.checks[0].jobs, ['types', 'shard 1/6']);
    assert.deepEqual(failedOn(rec), ['tests', 'types', 'shard 1/6']);
    assert.deepEqual(failedOn({ checks: [{ name: 'Lint' }] }), ['Lint']);
    assert.match(holdLine(rec), /"tests" \(run u\/runs\/7\/job\/3, failed jobs in its run: "types", "shard 1\/6"\)/);
    assert.match(repairTicket(rec), /- tests: failed at a{12}, run u\/runs\/7\/job\/3, failed jobs in its run: types, shard 1\/6/);
  });
  test('AC4 ghRead names a run\'s failed jobs from the jobs API, leaving out the check\'s own job', () => {
    const calls = [];
    const jobs = [{ id: 3, name: 'tests', conclusion: 'failure' }, { id: 4, name: 'types', conclusion: 'failure' }, { id: 5, name: 'shard 1/6', conclusion: 'timed_out' }, { id: 6, name: 'lint', conclusion: 'success' }];
    const stub = (args) => { calls.push(args); return args[1] === 'repos/acme/widgets/actions/runs/7/jobs?per_page=100' ? { status: 0, stdout: JSON.stringify(jobs) } : { status: 1, stdout: '' }; };
    const read = ghRead('acme/widgets', { run: stub, viaGit: false });
    assert.deepEqual(read.jobs('https://github.com/acme/widgets/actions/runs/7/job/3'), ['types', 'shard 1/6']);
    assert.equal(calls[0][calls[0].indexOf('--jq') + 1], '[.jobs[] | {id, name, conclusion}]');
    assert.equal(read.jobs('https://github.com/acme/widgets/actions/runs/8/job/3'), null);
    assert.equal(read.jobs('u/no-run'), null);
  });

  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const iso = (hoursAgo) => new Date(NOW - hoursAgo * 3600e3).toISOString();
  const rec = { branch: 'main', since: '2026-11-30T21:41:41Z', repair_key: E.baseRedKey('main', '2026-11-30T21:41:41Z'), checks: [{ name: 'tests', sha: sha('b') }] };
  const rows = (o) => (k) => o[k] ?? null;
  const contains = (holds) => { const calls = []; const f = (w) => { calls.push(w.key); return { holds, merge: sha('m') }; }; f.calls = calls; return f; };
  test('AC1 a spell repair merged, a failed run holding its merge: the next repair is keyed from its merge time', () => {
    const first = { key: rec.repair_key, state: 'done', merged_at: iso(3), result: { pr: 1994 } };
    const c = contains(true);
    const r = repairAfter(rec, { row: rows({ [rec.repair_key]: first }), contains: c, merged: [first], now: NOW });
    assert.equal(r.key, E.baseRedKey('main', first.merged_at));
    assert.notEqual(r.key, rec.repair_key);
    assert.equal(E.isBaseRedKey(r.key, 'main'), true);
    assert.equal(r.after.key, rec.repair_key);
    assert.deepEqual(c.calls, [rec.repair_key]);
    // Once that repair is admitted, the chain lands on it and asks nothing more.
    const c2 = contains(true);
    const on = repairAfter(rec, { row: rows({ [rec.repair_key]: first, [r.key]: { key: r.key, state: 'running' } }), contains: c2, merged: [first], now: NOW });
    assert.equal(on.key, r.key);
    assert.deepEqual(c2.calls, []);
  });
  test('AC2 a failed run from before the repair merged admits nothing: it waits for a run that includes it', () => {
    const first = { key: rec.repair_key, state: 'done', merged_at: iso(1) };
    const r = repairAfter(rec, { row: rows({ [rec.repair_key]: first }), contains: contains(false), merged: [first], now: NOW });
    assert.deepEqual([r.key, r.wait, r.last.key, r.merge], [undefined, 'before', rec.repair_key, sha('m')]);
    assert.equal(repairAfter(rec, { row: rows({ [rec.repair_key]: first }), contains: contains(null), merged: [first], now: NOW }).wait, 'unread');
  });
  test('AC3 two repairs merged within the day and still red on a run holding the last: no third', () => {
    // Each signed for the red it repaired, the one still failing (DS-1518).
    const first = { key: rec.repair_key, state: 'done', merged_at: iso(5), red_sig: mod.redSignature(rec) };
    const k2 = E.baseRedKey('main', first.merged_at);
    const second = { key: k2, state: 'done', merged_at: iso(1), red_sig: mod.redSignature(rec) };
    const r = repairAfter(rec, { row: rows({ [rec.repair_key]: first, [k2]: second }), contains: contains(true), merged: [first, second], now: NOW });
    assert.equal(REPAIR_CAP, 2);
    assert.deepEqual([r.key, r.cap.map((m) => m.key), r.last.key], [k2, [rec.repair_key, k2], k2]);
    // The first merged more than a day ago: one in the window, so the third is admitted.
    const old = { ...first, merged_at: new Date(NOW - REPAIR_CAP_MS - 60e3).toISOString() };
    const k2b = E.baseRedKey('main', old.merged_at);
    const r2 = repairAfter(rec, { row: rows({ [rec.repair_key]: old, [k2b]: { ...second, key: k2b } }), contains: contains(true), merged: [old, { ...second, key: k2b }], now: NOW });
    assert.equal(r2.key, E.baseRedKey('main', second.merged_at));
  });
  test('AC3 a new spell after two repairs of the base merged within the day starts none: the cap holds across spells', () => {
    const a = { key: 'base-red-main-20261130080000', state: 'done', merged_at: iso(6), red_sig: mod.redSignature(rec) };
    const b = { key: 'base-red-main-20261201060000', state: 'done', merged_at: iso(2), red_sig: mod.redSignature(rec) };
    const c = contains(true);
    const r = repairAfter(rec, { row: rows({}), contains: c, merged: [a, b], now: NOW });
    assert.deepEqual([r.key, r.cap.map((m) => m.key), r.last, r.after], [rec.repair_key, [a.key, b.key], null, undefined]);
    assert.deepEqual(c.calls, []);
    // Its own repair already admitted is worked on whatever the count.
    assert.equal(repairAfter(rec, { row: rows({ [rec.repair_key]: { state: 'running' } }), contains: c, merged: [a, b], now: NOW }).after, null);
  });
  // DS-1518: the cap counts repairs of the same failure only (redSignature: check, failed jobs, failing suites).
  test('DS-1518 AC1 AC3 two repaired failures and a third, different failing suite: a repair starts whatever the count for the check', () => {
    const { redSignature } = mod;
    const red = (files) => ({ ...rec, checks: [{ name: 'tests', sha: sha('b'), jobs: ['shard 1/8'], files }] });
    const a = { key: 'base-red-main-20261130080000', state: 'done', merged_at: iso(6), red_sig: redSignature(red(['scratch-import.test.ts'])) };
    const b = { key: 'base-red-main-20261201060000', state: 'done', merged_at: iso(2), red_sig: redSignature(red(['early.test.ts'])) };
    const now = red(['fixture-evidence.test.ts']);
    const r = repairAfter(now, { row: rows({}), contains: contains(true), merged: [a, b], now: NOW });
    assert.equal(r.cap, undefined, 'a new failure on the capped check gets a repair');
    assert.deepEqual(r, { key: rec.repair_key, after: null });
    // Two repairs of this same failure (the same suite, in either order of jobs and files) cap it.
    const same = { checks: [{ name: 'tests', jobs: ['shard 1/8'], files: ['fixture-evidence.test.ts'] }] };
    const a2 = { ...a, red_sig: redSignature(same) }, b2 = { ...b, red_sig: redSignature(same) };
    assert.deepEqual(repairAfter(now, { row: rows({}), contains: contains(true), merged: [a2, b2], now: NOW }).cap.map((m) => m.key), [a2.key, b2.key]);
    // One of them the same: under the cap, so a repair starts.
    assert.equal(repairAfter(now, { row: rows({}), contains: contains(true), merged: [a, b2], now: NOW }).cap, undefined);
    // A row kept before rows carried a signature is of no known failure: it does not count, so two of them
    // do not cap a new failure (the DS-1518 incident, the day after this ships).
    const { red_sig: _a, ...legacy } = a, { red_sig: _b, ...legacy2 } = b;
    assert.deepEqual(repairAfter(now, { row: rows({}), contains: contains(true), merged: [legacy, legacy2], now: NOW }), { key: rec.repair_key, after: null });
  });
  test('DS-1518 a check whose log or jobs were not read is matched by its name: its own repairs count, never another check\'s', () => {
    const { redSignature, redSigField, UNREAD } = mod;
    const tests = { checks: [{ name: 'tests', jobs: ['shard 1/8'], files: ['fixture-evidence.test.ts'] }] };
    const a = { key: 'base-red-main-20261130080000', state: 'done', merged_at: iso(6), red_sig: redSignature(tests) };
    const b = { key: 'base-red-main-20261201060000', state: 'done', merged_at: iso(2), red_sig: redSignature(tests) };
    // Two repairs signed for "tests", then a red on another check with no Actions run (no files, no jobs
    // ever read): a repair starts.
    const other = { ...rec, checks: [{ name: 'deploy', sha: sha('b'), url: 'https://ci.example.com/build/9' }] };
    assert.deepEqual(redSignature(other), [`deploy|${UNREAD}|${UNREAD}`]);
    assert.deepEqual(repairAfter(other, { row: rows({}), contains: contains(true), merged: [a, b], now: NOW }), { key: rec.repair_key, after: null });
    // "tests" red again with its log unread: the repairs of "tests" count, so the cap holds for that check.
    const unread = { ...rec, checks: [{ name: 'tests', sha: sha('b'), jobs: ['shard 1/8'] }] };
    assert.deepEqual(repairAfter(unread, { row: rows({}), contains: contains(true), merged: [a, b], now: NOW }).cap.map((m) => m.key), [a.key, b.key]);
    // A repair admitted with its log unread counts against a later, fully read red of that check, and
    // against no other check's.
    const p1 = { ...a, red_sig: redSignature(unread) }, p2 = { ...b, red_sig: redSignature(unread) };
    const read = { ...rec, checks: [{ name: 'tests', sha: sha('b'), jobs: ['shard 1/8'], files: ['other.test.ts'] }] };
    assert.equal(repairAfter(read, { row: rows({}), contains: contains(true), merged: [p1, p2], now: NOW }).cap.length, 2);
    assert.equal(repairAfter({ ...rec, checks: [{ name: 'Lint', sha: sha('b'), jobs: [], files: [] }] }, { row: rows({}), contains: contains(true), merged: [p1, p2], now: NOW }).cap, undefined);
    // A different failed job on the same check is another failure, read or not.
    assert.equal(repairAfter({ ...rec, checks: [{ name: 'tests', sha: sha('b'), jobs: ['shard 2/8'] }] }, { row: rows({}), contains: contains(true), merged: [a, b], now: NOW }).cap, undefined);
    // What the pass writes with queue.mjs set comes back as sameFailure reads it, a partial one too.
    const stored = (r) => { const t = { key: 'k', state: 'done' }; applySet(t, [redSigField(r)]); return t.red_sig; };
    assert.deepEqual(stored(unread), redSignature(unread));
    assert.deepEqual(stored(other), redSignature(other));
    assert.equal(repairAfter(read, { row: rows({}), contains: contains(true), merged: [{ ...a, red_sig: stored(unread) }, { ...b, red_sig: stored(unread) }], now: NOW }).cap.length, 2);
    // baseState keeps an empty list for a read that found none, and none for a read that failed.
    const r1 = { [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/runs/7/job/3')] } };
    const st = (files, jobs) => baseState({ required: ['tests'], branch: 'main', read: { ...reader(r1), files: () => files, jobs: () => jobs } });
    assert.deepEqual(redSignature(st(null, [])), [`tests||${UNREAD}`]);
    assert.deepEqual(redSignature(st([], null)), [`tests|${UNREAD}|`]);
    assert.deepEqual(redSignature(st([], [])), ['tests||']);
  });
  test('DS-1778 the failed runs the pass writes on a repair row come back as sameRun reads them', () => {
    const { repairFields, redSignature, sameRun } = mod;
    const red = { ...rec, checks: [{ name: 'CI gate', sha: sha('b'), url: 'https://github.com/o/r/actions/runs/41/job/1' }, { name: 'deploy', sha: sha('b'), url: 'https://ci.example.com/build/9' }] };
    const t = { key: 'k', state: 'parked' };
    applySet(t, repairFields(red));
    assert.deepEqual([t.red_runs, t.red_sig], [['41', 'https://ci.example.com/build/9'], redSignature(red)]);
    // The same run read again, its failed job re-run (a new job id under the run's id), is the same run.
    assert.equal(sameRun(t, { checks: [{ name: 'CI gate', url: 'https://github.com/o/r/actions/runs/41/job/7' }] }), true);
    assert.equal(sameRun(t, { checks: [{ name: 'CI gate', url: 'https://github.com/o/r/actions/runs/42/job/1' }] }), false);
    assert.equal(sameRun({ key: 'k' }, red), false);
  });
  test('DS-1518 redSignature is the same for the same failure read twice, and differs by suite, job or check', () => {
    const { redSignature } = mod;
    const s = (checks) => JSON.stringify(redSignature({ checks }));
    assert.equal(s([{ name: 'tests', jobs: ['b', 'a'], files: ['y.test.ts', 'x.test.ts'], url: 'u1', sha: sha('a') }]), s([{ name: 'tests', jobs: ['a', 'b'], files: ['x.test.ts', 'y.test.ts'], url: 'u2', sha: sha('c') }]));
    assert.notEqual(s([{ name: 'tests', files: ['x.test.ts'] }]), s([{ name: 'tests', files: ['z.test.ts'] }]));
    assert.notEqual(s([{ name: 'tests', jobs: ['shard 1/8'] }]), s([{ name: 'tests', jobs: ['shard 2/8'] }]));
    assert.notEqual(s([{ name: 'tests' }]), s([{ name: 'Lint' }]));
  });
  test('DS-1518 AC2 a red check keeps its log\'s failing-suite lines for the person, read with its files in one download', () => {
    const { failingLines } = mod;
    assert.deepEqual(failingLines('2026-12-10T00:35:01.1234567Z \x1b[31mFAIL\x1b[0m src/evidence.test.ts > fixture evidence is current\nPASS a.test.ts\nFAIL: not a suite\n'), ['FAIL src/evidence.test.ts > fixture evidence is current']);
    assert.deepEqual(failingLines(null), []);
    assert.equal(failingLines(Array.from({ length: 5 }, (_, i) => `FAIL t${i}.test.ts`).join('\n')).length, 3);
    const calls = [];
    const stub = (args) => { calls.push(args[1]); return { status: 0, stdout: 'FAIL src/evidence.test.ts > x\n' }; };
    const read = ghRead('acme/widgets', { run: stub, viaGit: false });
    const url = 'https://github.com/acme/widgets/actions/runs/7/job/3';
    assert.deepEqual([read.files(url), read.lines(url)], [['evidence.test.ts'], ['FAIL src/evidence.test.ts > x']]);
    assert.equal(calls.filter((c) => c.endsWith('/jobs/3/logs')).length, 1);
    const s = baseState({ required: ['tests'], branch: 'main', read: { ...reader({ [sha('a')]: { parent: null, runs: [run('tests', 'failure', 'u/runs/7/job/3')] } }), files: () => ['evidence.test.ts'], lines: () => ['FAIL src/evidence.test.ts > x'] } });
    assert.deepEqual(s.checks[0].lines, ['FAIL src/evidence.test.ts > x']);
  });
  test('a spell whose repair has not merged, or has none yet, is on its own key, as before', () => {
    const c = contains(true);
    assert.deepEqual(repairAfter(rec, { row: rows({}), contains: c, now: NOW }), { key: rec.repair_key, after: null });
    assert.equal(repairAfter(rec, { row: rows({ [rec.repair_key]: { state: 'running' } }), contains: c, now: NOW }).key, rec.repair_key);
    assert.deepEqual(c.calls, []);
  });
  test('the repair ticket of a follow-on repair names the one that merged before it', () => {
    const t = repairTicket({ ...rec, repair_key: 'base-red-main-20261201090000', merges: [] }, { key: rec.repair_key, pr: 1994, merged_at: '2026-12-01T09:00:00Z' });
    assert.match(t, /^# base-red-main-20261201090000/);
    assert.match(t, /An earlier repair of this red, base-red-main-20261130214141 \(PR #1994\), merged at 2026-12-01T09:00:00Z/);
    assert.match(batchLine({ ...rec, merges: [] }, { repair: { key: 'k', line: 'Repair ticket k merged, waiting for a run that includes the repair' } }), /\. Repair ticket k merged, waiting for a run that includes the repair$/);
  });
}

// DS-1214: the pass checks the driver's red record against the base read now, so a gate gone green
// between the driver's loop and the pass is no RED BASE.
{
  const { readBaseNow, redNow } = await import('../desk/bin/base-red.mjs');
  const { decideBaseRed } = await import('../desk/bin/pass/base-gate.mjs');
  const kept = { branch: 'main', sha: sha('a'), checks: [{ name: 'CI gate', sha: sha('a'), url: 'u/1' }], merges: [], repair_key: 'base-red-main-20261201002434',
    since: '2026-12-01T00:24:34Z', at: '2026-12-01T02:20:00Z' };
  const recorded = { branch: 'main', check: 'CI gate', checks: ['CI gate'], since: kept.since, deadline: '2026-12-01T01:24:34Z', merges: [], escalated: '2026-12-01T01:25:00Z' };
  const at = '2026-12-01T02:24:00Z';
  const now = (commits) => readBaseNow({ repo: 'o/r', branch: 'main', checks: ['CI gate'], was: kept, read: reader(commits) });
  test('DS-1214 AC3 a required gate that turns green between cache and pass shows no RED BASE line', () => {
    // The repair commit's gate passed after the driver's last red read.
    const s = now({ [sha('b')]: { parent: sha('a'), runs: [run('CI gate', 'success', 'u/2')] }, [sha('a')]: { parent: null, runs: [run('CI gate', 'failure', 'u/1')] } });
    assert.equal(s.state, 'green');
    assert.equal(redNow(kept, s), null);
    const acts = decideBaseRed({ recorded, red: redNow(kept, s), known: true, line: null, repairWait: null, at, dry: false });
    // The spell's phase times go to the spells log first.
    assert.deepEqual(acts.map((a) => a.type), ['spell', 'set-batch']);
    assert.deepEqual(acts[1], { type: 'set-batch', fields: ['base_red=null'] });
    assert.deepEqual([acts[0].line.detected, acts[0].line.green, acts[0].line.phases], [kept.since, at, [{ from: 'detected', to: 'green', minutes: 119.4 }]]);
  });
  test('DS-1778 the incident: the driver held red on an older commit\'s failed run, a newer commit passed, the tip still runs: no red, so no repair is filed', () => {
    // b2ec8e0's CI gate failed (the driver's record); b0fdd3c's passed at 12:29Z, its job running work; the tip's is still going.
    const ended = (r, completed) => ({ ...r, completed });
    const commits = { [sha('c')]: { parent: sha('b'), runs: [{ name: 'CI gate', status: 'in_progress', conclusion: null, url: 'u/3' }] },
      [sha('b')]: { parent: sha('a'), runs: [ended(run('CI gate', 'success', 'u/2'), '2026-12-18T12:29:00Z')] },
      [sha('a')]: { parent: null, runs: [ended(run('CI gate', 'failure', 'u/1'), '2026-12-18T11:50:00Z')] } };
    const work = [];
    const s = readBaseNow({ repo: 'o/r', branch: 'main', checks: ['CI gate'], was: kept, read: { ...reader(commits), work: (w) => { work.push(w.sha); return 'ran'; } } });
    assert.deepEqual([s.state, s.tip_pending, work], ['green', true, [sha('b')]]);
    assert.equal(redNow(kept, s), null);
    // The same with the pass and an earlier failure both on b0fdd3c, as two push runs of the workflow.
    commits[sha('b')].runs.unshift(ended(run('CI gate', 'failure', 'u/1b'), '2026-12-18T12:05:00Z'));
    assert.equal(redNow(kept, readBaseNow({ repo: 'o/r', branch: 'main', checks: ['CI gate'], was: kept, read: reader(commits) })), null);
  });
  test('DS-1214 AC1 still red on the latest completed run, or unread, the record stands and its line is said', () => {
    const red = now({ [sha('b')]: { parent: sha('a'), runs: [run('CI gate', 'failure', 'u/2')] }, [sha('a')]: { parent: null, runs: [] } });
    assert.equal(red.state, 'red');
    assert.equal(redNow(kept, red), kept);
    assert.equal(redNow(kept, { state: 'unread', why: 'x' }), kept);
    assert.equal(redNow(kept, null), kept);
    const acts = decideBaseRed({ recorded, red: redNow(kept, red), known: true, line: 'l', repairWait: null, at, dry: false });
    assert.ok(acts.some((a) => a.type === 'report' && /main: RED BASE — it has been red for \d+ minutes/.test(a.line)));
  });
  test('DS-1214 AC1 green and no_ci are no red, as the driver removes its record on each; unknown (DS-1660) and none (no check to read by) keep it', () => {
    for (const state of ['green', 'no_ci']) assert.equal(redNow(kept, { state }), null, state);
    assert.equal(redNow(kept, { state: 'unknown', why: 'x' }), kept);
    assert.equal(redNow(kept, { state: 'none' }), kept);
    assert.equal(redNow(null, { state: 'red' }), null);
    assert.equal(redNow(null, { state: 'unknown' }), null);
    assert.equal(readBaseNow({ repo: 'o/r', branch: 'main', checks: [], read: reader({}) }).state, 'none');
    const going = now({ [sha('b')]: { parent: null, runs: [{ name: 'CI gate', status: 'in_progress', conclusion: null }] } });
    assert.equal(going.state, 'unknown');
  });
  test('DS-1554 AC2 a tip read by git names no parent, and a red below it, the tip still going, is still red', () => {
    const tip = { sha: sha('b') };
    const read = { ...reader({ [sha('b')]: { parent: sha('a'), runs: [{ name: 'CI gate', status: 'in_progress', conclusion: null }] }, [sha('a')]: { parent: null, runs: [run('CI gate', 'failure', 'u/1')] } }), tip: () => tip };
    const at1554 = (r) => readBaseNow({ repo: 'o/r', branch: 'main', checks: ['CI gate'], was: kept, read: r });
    assert.equal(at1554(read).state, 'red');
    assert.equal(redNow(kept, at1554(read)), kept);
    // a tip whose parent cannot be read is unread, which clears nothing
    assert.equal(at1554({ ...read, commit: () => null }).state, 'unread');
    // and one with no parent at all ends the walk as before
    assert.equal(at1554({ ...read, commit: (s) => ({ sha: s, parent: null }) }).state, 'unknown');
  });
}

// DS-1660: a red read stands through an unknown one (no completed run of a check yet), in the pass and in
// the driver, until a completed run reads green; and the repair after a merged one is admitted while it does.
{
  const { readBaseNow, redNow, keptRed, repairAfter } = await import('../desk/bin/base-red.mjs');
  const { decideBaseRed } = await import('../desk/bin/pass/base-gate.mjs');
  // 2026-12-09: the driver read main red at 00:57:30Z, "tests" failed on run 48191492633; every pass to
  // 04:22Z read "tests" still going on each of main's newest WALK commits, and cleared the red.
  const since = '2026-12-09T00:57:30.572Z', T0 = Date.parse('2026-12-09T01:10:00Z');
  const url = 'https://github.com/bigbenjoman/desk-skills/actions/runs/48191492633/job/147949375698';
  const red0912 = { branch: 'main', sha: sha('f'), checks: [{ name: 'tests', sha: sha('f'), url, jobs: [] }], merges: [], repair_key: E.baseRedKey('main', since), since, at: '2026-12-09T01:04:52.388Z' };
  const going = {};
  const line = 'abcde'.split('');
  line.forEach((c, i) => { going[sha(c)] = { parent: i + 1 < line.length ? sha(line[i + 1]) : sha('f'), runs: [{ name: 'tests', status: 'in_progress', conclusion: null }] }; });
  going[sha('f')] = { parent: null, runs: [run('tests', 'failure', url)] };
  const s0912 = readBaseNow({ repo: 'o/r', branch: 'main', checks: ['tests'], was: red0912, read: reader(going) });
  test('DS-1660 AC1 the 2026-12-09 case: "tests" still going on main\'s newest commits reads unknown, and the pass keeps the driver\'s red', () => {
    assert.equal(s0912.state, 'unknown');
    assert.match(s0912.why, /^no completed run of tests on the newest 5 commits of main$/);
    assert.equal(redNow(red0912, s0912), red0912);
    const acts = decideBaseRed({ recorded: null, red: redNow(red0912, s0912), known: true, line: 'l', repairWait: null, at: new Date(T0).toISOString(), dry: false });
    assert.ok(!acts.some((a) => a.type === 'set-batch' && a.fields.includes('base_red=null')));
    assert.ok(acts.some((a) => a.type === 'set-batch' && a.fields.some((f) => f.startsWith('base_red=') && f.includes(since))));
    // A completed run that passed, past the going ones, is what ends it.
    const greenNow = readBaseNow({ repo: 'o/r', branch: 'main', checks: ['tests'], was: red0912, read: reader({ ...going, [sha('a')]: { parent: sha('b'), runs: [run('tests', 'success', 'u/ok')] } }) });
    assert.equal(greenNow.state, 'green');
    assert.equal(redNow(red0912, greenNow), null);
  });
  test('DS-1660 AC1 the driver keeps its current record through an unknown read, as red; a stale record, another branch\'s or a green read does not', () => {
    const k = keptRed(red0912, s0912, { branch: 'main', now: T0 });
    assert.deepEqual(k, { state: 'red', sha: sha('f'), checks: red0912.checks, kept: s0912.why });
    // The record it then writes keeps the spell's since, so its repair key.
    const next = nextRecord(red0912, k, { branch: 'main', merges: [], at: new Date(T0).toISOString() });
    assert.equal(next.since, since);
    assert.equal(next.repair_key, red0912.repair_key);
    assert.equal(keptRed(red0912, s0912, { branch: 'main', now: Date.parse(red0912.at) + STALE_MS + 1000 }), s0912);
    assert.equal(keptRed(red0912, s0912, { branch: 'release', now: T0 }), s0912);
    assert.equal(keptRed(null, s0912, { branch: 'main', now: T0 }), s0912);
    for (const s of [{ state: 'green' }, { state: 'no_ci' }, { state: 'unread', why: 'x' }]) assert.equal(keptRed(red0912, s, { branch: 'main', now: T0 }), s);
    const idle = { ...red0912, no_work: [{ name: 'tests', sha: sha('e'), url: 'u/idle' }] };
    assert.deepEqual(keptRed(idle, s0912, { branch: 'main', now: T0 }).no_work, idle.no_work);
  });
  test('DS-1660 AC2 a repair merged, main\'s next completed run on it failed, and the pass reading main unknown: the next repair is admitted that pass', () => {
    // #2402 merged at 05:07:35Z; the driver's record names the failed run on a commit holding it, and the
    // pass's own read finds the newer commits' runs still going.
    const repair = { key: red0912.repair_key, state: 'done', merged_at: '2026-12-09T05:07:35Z', result: { pr: 2402 } };
    const after = { ...red0912, at: '2026-12-09T05:39:10Z' };
    const kept = redNow(after, s0912);
    assert.equal(kept, after);
    const r = repairAfter(kept, { row: (k) => (k === repair.key ? repair : null), contains: () => ({ holds: true }), merged: [repair], now: Date.parse('2026-12-09T05:45:00Z') });
    assert.equal(r.key, E.baseRedKey('main', repair.merged_at));
    assert.equal(r.after.key, repair.key);
    assert.equal(r.wait, undefined);
  });
}

console.log(`base-red: ${pass} passed, 0 failed`);
