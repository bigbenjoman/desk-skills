// suite: run claims (one claim for a run's branch, its pool debit and its slots: races for the last of each, a crash at every step, and results that come late)
// layer: L2
// covers: desk/bin/run-claims.mjs desk/bin/worker-cap.mjs desk/bin/worker-stop.mjs
// run-claims.mjs against a scratch lease folder and scratch git repositories. The races are real processes
// let go at once; the clock, the pool and the commands a claim runs are made up, and nothing is launched.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POOL, codexSnapshot } from './models_snapshot.mjs';
import { scratch } from './scratch.mjs';

const T = scratch('run-claims-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_USAGE_DIR: join(T, 'usage'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
mkdirSync(join(T, 'home'));
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'run-claims.mjs');
const { acknowledge, claimOn, evidenceOf, factsFor, finish, readClaims, recover, release, renew, reserve, run, runningOf, settle } = await import(BIN);
const { lock, lockPid, unlock } = await import('../desk/bin/dir-lock.mjs');
const { markRemoteHung } = await import('../desk/bin/remote-git.mjs');
const { publish } = await import('../desk/bin/models-store.mjs');
const { startTimes } = await import('../desk/bin/leases.mjs');
const { psRows } = await import('../desk/bin/ps-rows.mjs');
const { ledgerPaths } = await import('../desk/bin/ticket-ledger.mjs');
const { processRows, runGroup } = await import('../desk/bin/worker-stop.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const said = (r, words) => r.ok === false && r.why.includes(words);
const throws = (fn) => { try { fn(); return null; } catch (e) { return e.constructor.name; } };

const NOW = Date.parse('2026-12-20T10:00:00Z');
const S = 1000, MIN = 60 * S;
const iso = (ms) => new Date(ms).toISOString();
const SHA = 'a'.repeat(40), NEXT = 'b'.repeat(40);
let n = 0;
const lease = () => join(T, `lease${++n}`);
const want = (o = {}) => ({ repo: 'acme/widgets', repo_dir: join(T, 'acme__widgets'), branch: 'feat/T-1', ticket: 'T-1', activity: 'build', head: SHA, revision: '7', session: 'sid-1', worktree: T, runs: join(T, 'T-1.runs.jsonl'),
  pool: 'p-1', debit: { week: 10 }, slots: { process: 1, test: 0 }, ...o });
const facts = (o = {}) => ({ head: SHA, revision: '7', pool: { id: 'p-1', windows: [{ window: 'week', free: 100, observed_at: iso(NOW - MIN) }] }, slots: { process: 4, test: 1 }, ...o });
const pool = (free, observed = NOW - MIN) => ({ pool: { id: 'p-1', windows: [{ window: 'week', free, observed_at: iso(observed) }] } });
const take = (dir, o = {}, f = {}, now = NOW) => reserve(want(o), { read: () => facts(f), dir, now });
const other = (k, o = {}) => ({ branch: `feat/T-${k}`, ticket: `T-${k}`, session: `sid-${k}`, ...o });
const claims = (dir) => readClaims(dir).claims;
const states = (dir) => claims(dir).map((c) => `${c.ticket}:${c.state}`);
const log = (dir) => readFileSync(join(dir, 'claims', 'claims.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const GONE = { run: 'gone', started: false, worktree: 'clean', remote: 'still' };

// ---- AC1: one writer and one debit ---------------------------------------------------------------------
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i += 1) await new Promise((r) => { setTimeout(r, 50); }); return ok(); };
// A process that says it is up, waits for the file `go`, then reserves `w` once. -> { pid, said: its answer }
function taker(dir, w, f, go, up = () => {}) {
  const script = `import { existsSync } from 'node:fs';
    const { reserve } = await import(${JSON.stringify(BIN)});
    const [want, facts, go] = JSON.parse(process.argv[1]);
    console.log('up');
    while (!existsSync(go)) {}
    const r = reserve(want, { read: () => facts, dir: ${JSON.stringify(dir)}, now: ${NOW} });
    console.log(JSON.stringify({ ok: r.ok, why: r.why }));`;
  const c = spawn(process.execPath, ['--input-type=module', '-e', script, JSON.stringify([w, f, go])], { stdio: ['ignore', 'pipe', 'inherit'] });
  return { pid: c.pid, said: new Promise((done) => {
    let out = '';
    c.stdout.on('data', (d) => { if (!out) up(); out += d; });
    c.on('exit', () => { try { done(JSON.parse(out.trim().split('\n').at(-1))); } catch { done({ ok: null, why: out }); } });
  }) };
}
// `count` of them let go at the same moment.
async function race(dir, count, wantOf, f) {
  const go = join(T, `go${++n}`);
  let up = 0;
  return Promise.all(Array.from({ length: count }, (_, i) => taker(dir, wantOf(i), f, go, () => { up += 1; if (up === count) writeFileSync(go, ''); }).said));
}
for (const [name, wantOf, f, why] of [
  ['the last slot', (i) => want(other(i)), facts({ slots: { process: 1, test: 1 } }), '0 of 1 process slots'],
  ['the last of a pool', (i) => want(other(i)), facts(pool(15)), '5 left in its week window'],
  ['one branch', (i) => want({ activity: `a${i}`, session: `sid-${i}` }), facts(), 'feat/T-1 is held by'],
]) {
  const dir = lease();
  const got = await race(dir, 4, wantOf, f);
  const held = claims(dir);
  t(`AC1 four at once for ${name}: one gets it, and the rest are told why`, [got.filter((r) => r.ok).length, got.filter((r) => r.ok === false && r.why.includes(why)).length], [1, 3]);
  t(`AC1 and one writer, one debit and one slot are on disk for ${name}`, [held.length, held.reduce((a, c) => a + c.debit.week, 0), held.reduce((a, c) => a + c.slots.process, 0)], [1, 10, 1]);
}

{
  const dir = lease();
  const r = take(dir);
  t('a claim is reserved for a minute, under its own epoch, by the process that took it', [r.ok, r.claim.state, r.claim.epoch, r.claim.owner.pid, Date.parse(r.claim.expires_at) - NOW], [true, 'reserved', 1, process.pid, 60 * S]);
  t('the store is readable by this user alone', statSync(join(dir, 'claims', 'claims.json')).mode & 0o777, 0o600);
  // The facts are read again inside the locks, and each that is not what the claim was decided on refuses it.
  for (const [name, o, f, why] of [
    ['a head that moved', other(2), { head: NEXT }, 'is at bbbbbbbbb, not aaaaaaaaa'],
    ['a head that cannot be read', other(2), { head: null }, 'no commit that could be read'],
    ['a revision that moved', other(2), { revision: '8' }, 'decided on revision 7, and 8 is in force'],
    ['a pool with no reading', other(2), pool(null), 'no reading that stands'],
    ['a pool that is not there', other(2), { pool: undefined }, 'has no reading'],
    ['a window its debit leaves out', other(2), { pool: { id: 'p-1', windows: [...facts().pool.windows, { window: 'five_hour', free: 9, observed_at: iso(NOW) }] } }, 'says nothing of pool p-1\'s five_hour window'],
    ['a debit for a window the pool has not got', other(2, { debit: { week: 1, month: 1 } }), {}, 'has no month window'],
    ['test slots', other(2, { slots: { process: 1, test: 2 } }), {}, '1 of 1 test slots are free, and this needs 2'],
    ['slots that cannot be read', other(2), { slots: { process: null, test: 1 } }, 'process slots could not be read'],
  ]) t(`AC1 refused for ${name}`, [said(take(dir, o, f), why), claims(dir).length], [true, 1]);
  t('AC1 refused where the facts cannot be read', [said(reserve(want(other(2)), { read: () => { throw new Error('no snapshot'); }, dir, now: NOW }), 'could not be read (no snapshot)'), claims(dir).length], [true, 1]);
  t('AC1 a claim with no exact head, or no debit, is refused', [said(take(dir, { head: 'abc1234' }), 'not a full commit SHA'), said(take(dir, { debit: {} }), 'gives no units')], [true, true]);
  t('another repo\'s branch of the same name is another branch', take(dir, { repo: 'acme/gears', session: 'sid-g' }).ok, true);
}

{
  const dir = lease();
  const host = join(dir, 'claims', '.lock'), ledger = ledgerPaths(join(T, 'acme__widgets')).lock;
  let order;
  reserve(want(other(2)), { dir, now: NOW, read: () => { order = [existsSync(host), existsSync(ledger)]; return facts(); } });
  t('the facts are read inside both locks', order, [true, true]);
  // With the repo's lock held here, a taker is left holding the host's: so the host's comes first.
  const go = join(T, `go${++n}`);
  writeFileSync(go, '');
  lock(ledger);
  const c = taker(dir, want(other(3)), facts(), go);
  const first = await until(() => lockPid(host) === c.pid);
  unlock(ledger);
  t('the host\'s lock is taken before the repo\'s', [first, (await c.said).ok], [true, true]);
}
{
  const dir = lease();
  take(dir, { repo: 'Acme/Widgets' });
  t('AC1 a repo spelled in another case is the same repo', [said(take(dir, { activity: 'fix' }), 'is held by'), claims(dir)[0].repo, claimOn({ repo: 'ACME/widgets', pr: 9, sha: NEXT, branch: 'feat/T-1' }, { dir })?.ticket], [true, 'acme/widgets', 'T-1']);
}

// ---- renewing --------------------------------------------------------------------------------------------
{
  const dir = lease();
  const { token } = take(dir);
  t('a run acknowledges its claim', [acknowledge(token, { dir, now: NOW + 5 * S }).ok, states(dir)], [true, ['T-1:running']]);
  t('and only once', said(acknowledge(token, { dir, now: NOW + 6 * S }), 'is running, not waiting'), true);
  t('a renewal gives another minute', [renew(token, { dir, now: NOW + 20 * S }).ok, claims(dir)[0].expires_at], [true, iso(NOW + 80 * S)]);
  const stranger = renew(token, { pid: 1, dir, now: NOW + 21 * S });
  t('another process cannot renew it', [stranger.ok, stranger.lost], [false, true]);
  const born = renew(token, { dir, now: NOW + 21 * S, starts: (p) => new Map(p.map((x) => [x, 'another birth'])) });
  t('nor one with its pid and another birth', [born.ok, born.lost], [false, true]);
  const late = renew(token, { dir, now: NOW + 81 * S });
  t('one past its minute is reconciled, not renewed, and is not lost', [said(late, 'reconciled before it goes on'), late.lost, claims(dir)[0].expires_at], [true, false, iso(NOW + 80 * S)]);
  t('AC1 an expired claim still holds its branch, its debit and its slot', [said(take(dir, { activity: 'fix' }, {}, NOW + 9 * MIN), 'is held by'), said(take(dir, other(2), pool(15), NOW + 9 * MIN), '5 left'), said(take(dir, other(2), { slots: { process: 1, test: 0 } }, NOW + 9 * MIN), '0 of 1')], [true, true, true]);
}

// ---- AC2: a crash after the reservation -----------------------------------------------------------------
const expired = (dir, o = {}, ack = false) => {
  const { token } = take(dir, o);
  if (ack) acknowledge(token, { dir, now: NOW });
  return token;
};
const recoverAt = (dir, evidence, now = NOW + 4 * MIN) => recover({ dir, now: () => now, evidence: typeof evidence === 'function' ? evidence : () => evidence });
{
  const dir = lease();
  const token = expired(dir, {}, true);
  t('a claim inside its minute is left alone', [recoverAt(dir, { run: 'gone' }, NOW + 59 * S), states(dir)], [[], ['T-1:running']]);
  const lines = recoverAt(dir, { run: 'owner' });
  t('AC2 an acknowledged claim whose run is alive goes on, under the same epoch', [lines.length, states(dir), claims(dir)[0].epoch, renew(token, { dir, now: NOW + 4 * MIN + S }).ok], [1, ['T-1:running'], 1, true]);
}
for (const [name, ack, evidence, why] of [
  ['an acknowledged run that is gone', true, { run: 'gone' }, 'stopped without giving a result'],
  ['an acknowledged run with nobody renewing it', true, { run: 'orphan' }, 'still runs with nobody renewing it'],
  ['a run nobody can see', true, { run: 'unknown' }, 'could not be read'],
  ['a starter still up', false, { ...GONE, run: 'owner' }, 'starting it is still up'],
  ['a start on record', false, { ...GONE, started: true }, 'its start is on record'],
  ['a start record that cannot be read', false, { ...GONE, started: 'unknown' }, 'whether it started could not be read'],
  ['a worktree that changed', false, { ...GONE, worktree: 'changed' }, 'its worktree has changed'],
  ['a branch that moved on origin', false, { ...GONE, remote: 'moved' }, 'moved on origin'],
  ['origin not answering', false, { ...GONE, remote: 'unknown' }, 'could not be read'],
]) {
  const dir = lease();
  expired(dir, {}, ack);
  const lines = recoverAt(dir, evidence);
  t(`AC2 ${name}: held within five minutes, and everything it took with it`, [states(dir), claims(dir)[0].why.includes(why), lines[0]?.includes('is held'), said(take(dir, { activity: 'fix' }, {}, NOW + 5 * MIN), 'is held by'), said(take(dir, other(2), pool(15), NOW + 5 * MIN), '5 left')],
    [['T-1:held'], true, true, true, true]);
  t(`AC2 ${name}: the same reading again says nothing`, recoverAt(dir, evidence, NOW + 7 * MIN), []);
}
{
  const dir = lease();
  expired(dir);
  recoverAt(dir, GONE);
  t('AC2 one proved never to have started ends with nothing spent, and frees what it held', [states(dir), claims(dir)[0].outcome, take(dir, {}, pool(10), NOW + 5 * MIN).ok, claims(dir).at(-1).epoch], [['T-1:ended'], 'never_started', true, 2]);
}
{
  // A run that writes nothing to its branch leaves nothing for a person to look at.
  const dir = lease(), only = { read_only: true };
  expired(dir, only, true);
  const lines = recoverAt(dir, { run: 'gone' });
  t('DS-1869 a read-only run that stopped with no result frees its branch, all its debit still counted', [states(dir), claims(dir)[0].outcome, claims(dir)[0].spend, lines[0].includes('stopped without a result'), said(take(dir, { activity: 'fix' }, pool(15), NOW + 5 * MIN), '5 left')], [['T-1:ended'], 'abandoned', { week: 10 }, true, true]);
  t('DS-1869 and may be tried again', take(dir, only, {}, NOW + 5 * MIN).ok, true);
  for (const run of ['orphan', 'unknown']) {
    const held = lease();
    expired(held, only, true);
    recoverAt(held, { run });
    t(`DS-1869 one whose run reads ${run} is held like any other`, states(held), ['T-1:held']);
  }
  const free = lease(), none = { pool: null, debit: {}, slots: { process: 1, test: 1 } };
  const got = take(free, none, { pool: undefined });
  t('DS-1869 a run that calls no model takes a claim with no pool, and its slots', [got.ok, got.claim.pool, said(take(free, { ...none, ...other(2) }, { pool: undefined }), '0 of 1 test slots')], [true, null, true]);
  t('DS-1869 but no debit without a pool, nor a pool without a debit', [said(take(free, { ...none, ...other(3), debit: { week: 1 } }), 'names no pool'), said(take(free, other(3, { debit: {} })), 'gives no units'), said(take(free, other(3, { pool: '' })), 'names no pool')], [true, true, true]);
}
{
  // Evidence that throws keeps only its own claim waiting.
  const dir = lease();
  expired(dir); expired(dir, other(2));
  const lines = recoverAt(dir, (c) => { if (c.ticket === 'T-1') throw new Error('ps broke'); return GONE; });
  t('AC2 one claim that cannot be reconciled holds, and the next is still settled', [states(dir), lines.length, lines[0].includes('still holds all it took')], [['T-1:reconciling', 'T-2:ended'], 2, true]);
  t('AC2 and it is tried again', [recoverAt(dir, { ...GONE, started: true }, NOW + 5 * MIN).length, states(dir)[0]], [1, 'T-1:held']);
  // The claim is settled while its evidence is read: what that says is then nobody's.
  const during = lease();
  const token = expired(during, {}, true);
  recoverAt(during, () => { recoverAt(during, { run: 'gone' }); release(token, { reason: 'seen', dir: during, now: NOW + 4 * MIN, running: () => 'gone' }); return { run: 'owner' }; });
  t('AC2 evidence read before a claim ended never brings it back', states(during), ['T-1:ended']);
}

// The evidence itself, from a real repository, start records and processes.
{
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
  const origin = join(T, 'origin.git'), wt = join(T, 'wt');
  mkdirSync(wt);
  git(T, 'init', '-q', '--bare', origin);
  git(wt, 'init', '-q', '-b', 'feat/T-1');
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'one');
  const first = git(wt, 'rev-parse', 'HEAD');
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'two');
  const head = git(wt, 'rev-parse', 'HEAD');
  git(wt, 'remote', 'add', 'origin', origin);
  const runs = join(T, 'real.runs.jsonl');
  const c = { repo_dir: join(T, 'acme__widgets'), acked_at: null, session: 'sid-real', group: null, worktree: wt, branch: 'feat/T-1', head, runs, owner: { pid: 1, start: 'x' } };
  const read = (o = {}) => evidenceOf({ ...c, ...o }, { running: () => 'gone' });
  t('AC2 nothing of a run that never started', read(), GONE);
  const stopped = join(T, 'acme__stopped');
  mkdirSync(stopped);
  writeFileSync(join(stopped, 'base-quarantine.json'), '{"why":"a hook was left"}');
  t('AC2 no git runs for a claim whose own repo is under a git stop: nothing is known of it', read({ repo_dir: stopped }), { ...GONE, worktree: 'unknown', remote: 'unknown' });
  git(wt, 'push', '-q', 'origin', `${first}:refs/heads/feat/T-1`);
  t('AC2 origin behind the claimed head has not moved', read().remote, 'still');
  markRemoteHung('another repository\'s origin hung');
  t('AC2 one repo\'s origin that hung keeps no other repo\'s claim from being read', read().remote, 'still');
  git(wt, 'push', '-q', '-f', 'origin', `${git(wt, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'theirs')}:refs/heads/feat/T-1`);
  t('AC2 origin past the claimed head has', read().remote, 'moved');
  git(wt, 'remote', 'set-url', 'origin', join(T, 'nowhere.git'));
  t('AC2 origin that does not answer is not known', read().remote, 'unknown');
  writeFileSync(join(wt, 'left.txt'), 'x');
  t('AC2 a file left in the worktree', read().worktree, 'changed');
  rmSync(join(wt, 'left.txt'));
  t('AC2 a commit past the claimed head', read({ head: first }).worktree, 'changed');
  t('AC2 a worktree that is gone is not known', read({ worktree: join(T, 'no-such') }).worktree, 'unknown');
  appendFileSync(runs, `${JSON.stringify({ ticket: 'T-1', session: 'sid-real', desk_commit: null })}\n`);
  t('AC2 a start on record', read().started, true);

  const alive = (rows, starts = () => new Map([[1, null]])) => runningOf(c, { rows: () => rows, starts });
  t('the process that renews it is known by its pid and its birth', [alive([], () => new Map([[1, 'x']])), alive([], () => new Map([[1, 'y']]))], ['owner', 'gone']);
  t('its session on another command line, or its command\'s group, is an orphan', [alive([{ pid: 9, pgid: 9, args: 'claude -p x --session-id sid-real' }]), runningOf({ ...c, group: 9 }, { rows: () => [{ pid: 10, pgid: 9, args: 'sh' }], starts: () => new Map() })], ['orphan', 'orphan']);
  const grouped = (o = {}, birth = 'b1', boot = NOW - MIN) => runningOf({ ...c, group: 9, group_start: 'b1', acked_at: iso(NOW), ...o }, { rows: () => [{ pid: 9, pgid: 9, args: 'sh' }, { pid: 10, pgid: 9, args: 'sh' }], starts: () => new Map([[9, birth]]), bootMs: boot });
  t('its command is known by its group\'s number and its birth, and by the number alone where that was not recorded', [grouped(), grouped({}, 'b2'), grouped({ group_start: null }, 'b2')], ['orphan', 'gone', 'orphan']);
  t('a group recorded before the computer restarted is another\'s', grouped({}, 'b1', NOW + MIN), 'gone');
  t('a process table that cannot be read says nothing', runningOf(c, { rows: () => { throw new Error('ps'); }, starts: () => new Map() }), 'unknown');
}

// ---- AC3: a late process, a stale epoch --------------------------------------------------------------------
{
  const dir = lease();
  const old = expired(dir, {}, true);
  recoverAt(dir, { run: 'gone' });
  t('AC3 a held claim is not released without a reason, nor while its run is alive', [said(release(old, { dir, now: NOW + 5 * MIN, running: () => 'gone' }), 'say why'), said(release(old, { reason: 'x', dir, now: NOW + 5 * MIN, running: () => 'orphan' }), 'still has a process'), said(release(old, { reason: 'x', dir, now: NOW + 5 * MIN, running: () => 'unknown' }), 'could not be read')], [true, true, true]);
  t('a person releases it', release(old, { reason: 'looked: nothing kept', dir, now: NOW + 5 * MIN, running: () => 'gone' }).claim.outcome, 'released');
  const next = take(dir, { session: 'sid-2' }, {}, NOW + 6 * MIN);
  acknowledge(next.token, { dir, now: NOW + 6 * MIN });
  const before = JSON.stringify(claims(dir).at(-1));
  const late = { dir, now: NOW + 6 * MIN + S };
  t('AC3 the late run\'s result is refused', said(finish(old, { from: SHA, head: NEXT, spend: {}, read: () => NEXT, ...late }), 'its result is not taken'), true);
  t('AC3 its renewal says its claim is lost, so its command is stopped', renew(old, late).lost, true);
  t('AC3 its release changes nothing', release(old, late).already, true);
  const mixed = `${next.claim.id}:1`;
  t('AC3 the successor\'s id with the old epoch is stale', [finish(mixed, { from: SHA, head: NEXT, read: () => NEXT, ...late }), renew(mixed, late), release(mixed, late), acknowledge(mixed, late), settle(mixed, { spend: {}, ...late })].map((r) => said(r, 'epoch is stale')), [true, true, true, true, true]);
  t('AC3 and the successor\'s claim is as it was', [JSON.stringify(claims(dir).at(-1)) === before, next.claim.epoch], [true, 2]);
}
{
  const dir = lease();
  const token = expired(dir, {}, true);
  const at = NOW + 30 * S;
  const done = (o = {}, now = at) => finish(token, { from: SHA, head: NEXT, spend: { week: 4 }, read: () => NEXT, dir, now, ...o });
  t('AC3 a result built from another commit is refused', said(done({ from: NEXT }), 'was built from bbbbbbbbb'), true);
  t('AC3 a branch that went somewhere else is refused', [said(done({ read: () => 'c'.repeat(40) }), 'neither where'), said(done({ read: () => { throw new Error('git'); } }), 'no commit that could be read')], [true, true]);
  t('AC3 a result whose run nobody can see is refused', said(done({ running: () => 'unknown' }), 'still runs could not be read'), true);
  t('AC3 nor one given by another process while the claim\'s own still runs', said(done({ pid: 1 }), 'still has a process running'), true);
  t('a spend that leaves out a window of the debit, or names another, is refused', [said(done({ spend: { wek: 4 } }), 'its spend is for wek'), said(done({ spend: { week: 4, month: 1 } }), 'debits week')], [true, true]);
  t('AC3 a result past the minute waits for its claim to be reconciled', said(done({}, NOW + 2 * MIN), 'is reconciled before'), true);
  t('AC3 a result is taken once', [done().ok, states(dir), said(done(), 'has ended (done)'), log(dir).filter((l) => l.event === 'finish').length], [true, ['T-1:ended'], true, 1]);
  t('AC1 the same work at the same head is not claimed again', said(take(dir, {}, {}, NOW + MIN), 'already did this at aaaaaaaaa'), true);
  t('the next epoch is higher', take(dir, { head: NEXT }, { head: NEXT }, NOW + MIN).claim.epoch, 2);
}
{
  const dir = lease();
  const token = expired(dir, {}, true);
  recoverAt(dir, { run: 'gone' });
  t('a run held after it ended may still give its result, as nothing else had its branch', finish(token, { from: SHA, head: NEXT, spend: {}, read: () => NEXT, dir, now: NOW + 6 * MIN }).ok, true);
  const unacked = lease();
  t('one never acknowledged has no result', said(finish(expired(unacked), { from: SHA, head: SHA, read: () => SHA, dir: unacked, now: NOW }), 'never acknowledged'), true);
  t('the process that took a claim gives it back where nothing started', [release(claims(unacked).map((c) => `${c.id}:${c.epoch}`)[0], { dir: unacked, now: NOW }).claim.outcome, take(unacked, {}, pool(10)).ok], ['denied', true]);
}

// ---- what an ended claim still takes of its pool -----------------------------------------------------------
{
  const dir = lease();
  const token = expired(dir, {}, true);
  finish(token, { from: SHA, head: NEXT, spend: { week: 4 }, read: () => NEXT, dir, now: NOW + 30 * S });
  const ask = (units, observed) => { const r = take(dir, other(2, { debit: { week: units } }), pool(10, observed), NOW + MIN); if (r.ok) release(r.token, { dir, now: NOW + MIN }); return r.ok; };
  t('a spend counts until a reading taken after it', [ask(6, NOW), ask(7, NOW), ask(10, NOW + 40 * S)], [true, false, true]);
  const unsure = lease();
  const u = expired(unsure, {}, true);
  finish(u, { from: SHA, head: NEXT, read: () => NEXT, dir: unsure, now: NOW + 30 * S });
  const left = () => take(unsure, other(2, { debit: { week: 6 } }), pool(15, NOW + 9 * MIN), NOW + 10 * MIN);
  t('a spend nobody knows counts at its debit whatever is read since', said(left(), '5 left'), true);
  t('until it is given, once', [settle(u, { spend: { week: 2 }, dir: unsure, now: NOW + 10 * MIN }).ok, said(settle(u, { spend: {}, dir: unsure, now: NOW + 10 * MIN }), 'already recorded'), left().ok], [true, true, true]);
}

// ---- claims that cannot be read ------------------------------------------------------------------------------
{
  const dir = lease();
  take(dir);
  const file = join(dir, 'claims', 'claims.json');
  const good = readFileSync(file, 'utf8');
  for (const [name, text] of [['torn', good.slice(0, 40)], ['of another shape', '{"v":1,"epoch":1,"claims":[{}]}'], ['of another version', good.replace('"v": 1', '"v": 2')]]) {
    writeFileSync(file, text);
    t(`a store ${name} refuses every change and is left as it is`, [throws(() => take(dir, other(2))), throws(() => recover({ dir })), throws(() => claimOn({ repo: 'acme/widgets', pr: 1, sha: SHA }, { dir })), readFileSync(file, 'utf8') === text], ['ClaimStoreError', 'ClaimStoreError', 'ClaimStoreError', true]);
  }
  rmSync(file);
  t('a store that is gone, with its log there, is never taken for an empty one', throws(() => take(dir, other(2))), 'ClaimStoreError');
  t('one that never was is empty', claims(lease()), []);
}

// ---- the command line -------------------------------------------------------------------------------------------
{
  const root = lease();
  const env = { ...process.env, DESK_LEASE_DIR: root };
  const cli = (...a) => { const r = spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
  // The claim is this suite's own until its run acknowledges it, on the real clock.
  const live = (o) => take(root, o, pool(100, Date.now()), Date.now());
  t('no claims: list says so and recover says nothing', [cli('list').out, cli('recover')], ['no claims', { code: 0, out: '', err: '' }]);
  const { token } = live();
  const ran = cli('run', token, '--', process.execPath, '-e', 'process.exit(7)');
  t('run starts the command under the claim and ends with its code', [ran.code, states(root)], [7, ['T-1:running']]);
  t('run refuses a claim already used, and starts nothing', [cli('run', token, '--', 'touch', join(T, 'ran')).code, existsSync(join(T, 'ran'))], [3, false]);
  t('list shows what is held', cli('list').out.split('\t').slice(0, 4), [token, 'running', 'acme/widgets', 'feat/T-1']);
  t('a claim still going is not released', cli('release', token, '--reason', 'x').code, 3);
  t('bad usage', [cli().code, cli('nonsense').code, cli('settle', token, '--spend', 'lots').code, cli('run', token).code], [2, 2, 2, 2]);

  // A runner killed outright leaves its command running: the claim is held, and is not freed until it is gone.
  const two = live(other(2));
  const begun = join(T, 'begun');
  const child = spawn(process.execPath, [BIN, 'run', two.token, '--', '/bin/sh', '-c', 'touch "$0"; exec sleep 600', begun], { stdio: 'ignore', env });
  const seen = () => claims(root).find((c) => c.ticket === 'T-2');
  // Killed only once its command is past the gate: a runner that dies before then has started nothing.
  const up = await until(() => existsSync(begun) && seen().group && !existsSync(join(root, 'claims', '.lock')));
  t('a runner records its command\'s group before the command starts', up, true);
  const group = seen().group;
  t('and the birth of the process that leads it', [typeof seen().group_start, startTimes([group], psRows).get(group) === seen().group_start], ['string', true]);
  // Reaped before anything below blocks: until then it counts as alive, and so does a lock it died holding.
  const reaped = new Promise((r) => { child.on('exit', r); });
  child.kill('SIGKILL');
  await reaped;
  await until(() => runningOf(seen()) === 'orphan');
  recover({ dir: root, now: () => Date.now() + 2 * MIN, evidence: (c) => evidenceOf(c) });
  t('AC2 a runner killed with its command still going: held, naming it', [seen().state, seen().why], ['held', 'its command still runs with nobody renewing it']);
  t('AC3 and neither a person nor its result can free it while it runs', [said(release(two.token, { reason: 'x', dir: root }), 'still has a process running'), said(finish(two.token, { from: SHA, head: NEXT, read: () => NEXT, dir: root }), 'still has a process running')], [true, true]);
  // With no group, a negative pid would name this suite's own.
  if (group) process.kill(-group, 'SIGKILL');
  await until(() => runningOf(seen()) === 'gone');
  t('once it is gone they can', release(two.token, { reason: 'killed by hand', dir: root }).ok, true);

  // A group number another process has been given since: the live group of this suite's own making stands for it.
  const reused = async (read_only) => {
    const root2 = lease();
    const theirs = spawn('/bin/sh', ['-c', 'sleep 600 & wait'], { stdio: 'ignore', detached: true });
    await until(() => processRows().filter((r) => r.pgid === theirs.pid).length > 1);
    const token = take(root2, { read_only }, pool(100, Date.now()), Date.now()).token;
    acknowledge(token, { dir: root2 });
    renew(token, { group: theirs.pid, dir: root2, starts: (pids) => new Map([...startTimes(pids, psRows)].map(([p, s]) => [p, p === theirs.pid ? 'the run\'s own birth' : s])) });
    const file = join(root2, 'claims', 'claims.json');
    const store = JSON.parse(readFileSync(file, 'utf8'));
    store.claims[0].owner = { pid: 999999, start: 'gone' };
    writeFileSync(file, JSON.stringify(store));
    recover({ dir: root2, now: () => Date.now() + 2 * MIN });
    const after = claims(root2)[0];
    const freed = after.state === 'held' ? release(token, { reason: 'looked', dir: root2 }).ok : null;
    process.kill(-theirs.pid, 'SIGKILL');
    return [after.state, after.why ?? after.outcome, freed];
  };
  t('a read-only claim whose group number is another\'s now is freed by recover', await reused(true), ['ended', 'abandoned', null]);
  t('and one that may have written is held as stopped, and a person can release it', await reused(false), ['held', 'its run stopped without giving a result', true]);

  // The command waits until its claim names its group, so a runner that dies before then has started nothing.
  const made = join(T, 'gated');
  const shut = await runGroup(['touch', made], { say: () => {}, ready: () => false });
  t('AC2 a command whose group was not recorded never starts', [shut, existsSync(made)], [1, false]);
  let early;
  const open = await runGroup(['touch', made], { say: () => {}, ready: () => { early = existsSync(made); return true; } });
  t('and one whose group was starts only after', [open, early, existsSync(made)], [0, false, true]);

  // A claim that is no longer the run's ends everything its command started, what ignores SIGTERM included.
  const three = lease();
  const mine = take(three, {}, pool(100, Date.now()), Date.now());
  const lost = run(mine.token, ['/bin/sh', '-c', '(trap "" TERM; while :; do sleep 0.1; done) & wait'], { dir: three, say: () => {}, renewMs: 200, graceMs: 500 });
  const theirs = claims(three)[0].group;
  const alive = () => processRows().filter((r) => r.pgid === theirs).length;
  const both = await until(() => alive() > 1);
  writeFileSync(join(three, 'claims', 'claims.json'), JSON.stringify({ v: 1, epoch: 2, claims: [] }));
  t('AC3 a run whose claim is lost is ended whole before it returns', [both, await lost, alive()], [true, 128, 0]);

  // The facts a claim rests on, read from a scratch Models snapshot, queue, machine profile and worktree.
  {
    const wt = join(T, 'facts-wt');
    mkdirSync(wt);
    const at = (...a) => spawnSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).stdout.trim();
    at('init', '-q', '-b', 'feat/T-1'); at('commit', '-q', '--allow-empty', '-m', 'one');
    process.env.DESK_MACHINE = join(T, 'machine.md');
    writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `2 / 4` | test |\n');
    const file = join(process.env.DESK_HOME, 'repos', 'acme__widgets', 'queue.json');
    mkdirSync(dirname(file), { recursive: true });
    const running = (session_id) => ({ key: session_id, state: 'running', session_id });
    writeFileSync(file, JSON.stringify({ tickets: { a: running('sid-1'), b: running('sid-2') } }));
    mkdirSync(join(process.env.HOME, '.codex'), { recursive: true });
    const w = want({ worktree: wt, pool: POOL });
    const none = await factsFor(w, 'ben');
    t('an owner with no snapshot in force gives no facts', throws(() => none([])), 'Error');
    t('a snapshot is put in force', publish('ben', codexSnapshot('ben')()).problems, []);
    const read = await factsFor(w, 'ben');
    const claim = (o = {}) => ({ session: 'sid-1', state: 'running', ...o });
    const f = read([]);
    t('its facts are the branch\'s head, the revision in force and what its pool has left', [f.head === at('rev-parse', 'HEAD'), f.revision, f.pool.id === POOL, f.pool.windows.map((x) => [x.window, x.free])], [true, '1', true, [['weekly', 60]]]);
    t('each running ticket takes a slot of the cap, less one whose session holds a claim, which is counted as the claim', [f.slots.process, read([claim()]).slots.process, read([claim({ state: 'ended' })]).slots.process], [2, 3, 2]);
    t('the next snapshot is put in force', publish('ben', codexSnapshot('ben', { readAt: Date.now() - 2 * 60 * MIN, stands: Date.now() - 60 * MIN })(2)).problems, []);
    const stale = read([]);
    t('a reading that no longer stands leaves nothing known to be free, and no claim', [stale.revision, stale.pool.windows[0].free, said(reserve({ ...w, head: stale.head, revision: '2', debit: { weekly: 1 } }, { read, dir: lease() }), 'has no reading that stands')], ['2', null, true]);
  }

  // The command line's reserve reads its facts through modules that import this one.
  const asked = join(T, 'want.json');
  writeFileSync(asked, JSON.stringify(want(other(5))));
  const refused = cli('reserve', asked, '--owner', 'nobody');
  t('reserve from the command line answers, here that it has no facts', [refused.code, refused.err.includes('refused: the facts it rests on could not be read')], [3, true]);
  writeFileSync(join(root, 'claims', 'claims.json'), '{');
  t('claims that cannot be read exit 4', [cli('list').code, cli('recover').code], [4, 4]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
