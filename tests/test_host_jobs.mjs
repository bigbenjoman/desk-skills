// suite: host-jobs (a host action run as a process of its own: started, waited on, collected, started again)
// layer: L2
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobStep, readJob, spanText, sweepJobs } from '../desk/bin/host-jobs.mjs';
import { actionRecord, createRegistry, definitionError, handleRequest, hostActionAsk, logFile, runFolder } from '../desk/bin/host-actions.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); } return null; };

const S = scratch('host-jobs-');
const dir = join(S, 'host-actions');
const locks = join(S, 'locks');
mkdirSync(locks);
Object.assign(process.env, { HOME: S, DESK_LOCK_DIR: locks, DESK_LEASE_DIR: locks, DESK_TEST_LOCK_SLOTS: '1', DESK_MACHINE: join(S, 'no-profile.md'), DESK_CONFIG: join(S, 'no-config.md') });

// A repo whose compare_pass.sh says it ran and, while $S/block exists, does not end.
const repo = join(S, 'repo');
const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
mkdirSync(join(repo, 'tests'), { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'tests', 'compare_pass.sh'), `echo ran >> "${S}/ran"\nwhile [ -e "${S}/block" ]; do sleep 0.1; done\nexit \${1:+0}\n`);
g('add', '-A'); g('commit', '-qm', 'base');
g('branch', 'trunk');
g('commit', '-q', '--allow-empty', '-m', 'head');
const head = g('rev-parse', 'HEAD');
const opts = { enabled: ['compare-pass'], repo, base: 'trunk', slug: 'acme/widgets' };
const req = (key, more = {}) => ({ key, head, handler: 'compare-pass', params: {}, ...more });
const step = (r, more = {}) => jobStep(dir, r, { opts, state: S, ...more });
const ran = () => { try { return readFileSync(join(S, 'ran'), 'utf8').trim().split('\n').length; } catch { return 0; } };
const jobFile = (r, ext = 'job.json') => join(dir, 'jobs', `${r.key}-${r.head}-${r.handler}.${ext}`);
const trees = (r) => { try { return readdirSync(runFolder(dir, r.key, r.head, r.handler)).filter((f) => f !== 'stdout'); } catch { return []; } };

// Holds the one test lock slot until released.
const wrapper = fileURLToPath(new URL('../desk/bin/with-lock.sh', import.meta.url));
async function holdLock() {
  const flag = join(S, 'held');
  writeFileSync(join(S, 'hold'), '');
  const p = spawn('bash', [wrapper, 'test', '--', 'sh', '-c', `: > "${flag}"; while [ -e "${S}/hold" ]; do sleep 0.1; done; rm -f "${flag}"`], { cwd: S, stdio: 'ignore' });
  const over = new Promise((done) => p.on('exit', done));
  await until(() => existsSync(flag));
  return () => { execFileSync('rm', ['-f', join(S, 'hold')]); return over; };
}

t('a wait is said in hours and minutes', [spanText(59_000), spanText(45 * 60_000), spanText(125 * 60_000)].join(' '), '0m 45m 2h 5m');
t('a paid call is never a job', definitionError({ id: 'x', capability: 'capped-call', job: true, bins: ['node'], run: () => {} }), 'handler x is a job, which neither a paid call nor a merge hold check can be');

// AC1, AC3, AC4: with the lock held the step returns at once, a second one starts nothing more, and once a
// slot is free the job runs and its result is collected.
{
  const release = await holdLock();
  const r = req('J-1');
  t('AC1 with every slot held, a request is started and not waited for', step(r).wait, 'host action compare-pass started, in a process of its own');
  const pid = readJob(dir, r).rec.pid;
  t('AC3 the next pass waits on the same job', `${step(r).wait} ${readJob(dir, r).rec.pid === pid} ${readJob(dir, r).rec.attempt}`, 'host action compare-pass waits for a test lock slot (asked 0m ago) true 1');
  writeFileSync(join(S, 'block'), '');
  await release();
  await until(ran);
  t('AC3 nor is it started again while the comparison runs', `${step(r).wait} ${ran()}`, 'host action compare-pass is running 1');
  execFileSync('rm', ['-f', join(S, 'block')]);
  const done = await until(() => readJob(dir, r)?.state === 'done' && step(r));
  t('AC4 its result is collected as a run the pass made itself', `${done?.result?.ok} ${JSON.parse(readFileSync(done.result.outFile, 'utf8')).verdict} ${actionRecord(dir, 'J-1', head, 'compare-pass')?.outcome}`, 'true same ran');
  t('AC7 and it leaves no exported tree', trees(r).join(), '');
  sweepJobs(dir, { state: S, waiting: () => true });
  t('a job its ticket still waits on is kept', existsSync(jobFile(r)), true);
  sweepJobs(dir, { state: join(S, 'other'), waiting: () => false });
  t('and so is another batch\'s', existsSync(jobFile(r)), true);
  sweepJobs(dir, { state: S, waiting: () => false });
  t('once collected, its files and run folder go', `${existsSync(jobFile(r))} ${existsSync(runFolder(dir, 'J-1', head, 'compare-pass'))}`, 'false false');
}

// AC2, AC6: a lock that stays busy is its own result. Nothing is recorded as handled, the request runs again
// on a later pass, and two hours after it was first asked it is the person's.
{
  const release = await holdLock();
  const r = req('J-2');
  const busy = handleRequest(r, { ...opts, dir, lockWait: 1 });
  t('AC2 a busy lock is told apart from a failed run', `${busy.ok} ${busy.busy} ${/stayed busy/.test(busy.error)}`, 'false true true');
  t('AC2 it is logged and not recorded as handled', `${JSON.parse(readFileSync(logFile(dir), 'utf8').trim().split('\n').pop()).outcome} ${actionRecord(dir, 'J-2', head, 'compare-pass')}`, 'busy null');
  const asked = (minutes) => {
    writeFileSync(jobFile(r), JSON.stringify({ ...r, opts, state: S, asked: new Date(Date.now() - minutes * 60_000).toISOString(), started: new Date().toISOString(), attempt: 1, deaths: 0, code: wrapper, pid: 0 }));
    writeFileSync(jobFile(r, 'result.json'), JSON.stringify({ ...busy, attempt: 1 }));
  };
  asked(125);
  const over = step(r).result;
  t('AC6 two hours after it was asked it goes to the person, saying how long it waited', hostActionAsk('compare-pass', over), 'host action compare-pass waited 2h 5m for a test lock slot and got none, so nothing ran');
  asked(90);
  t('AC2 before that it is started again', step(r).wait, 'host action compare-pass started again, as the test lock was busy, in a process of its own');
  t('AC6 waiting only for what is left of the two hours', readJob(dir, r).rec.lockWait > 1700 && readJob(dir, r).rec.lockWait <= 1800, true);
  await release();
  await until(() => readJob(dir, r)?.state === 'done');
  t('AC2 and it runs once a slot is free', step(r).result?.ok, true);
}

// AC5: a run that could not start gives its reason.
{
  const r = req('J-3', { head: 'b'.repeat(40) });
  step(r);
  await until(() => readJob(dir, r)?.state === 'done');
  t('AC5 a run that fails for another reason goes to the person with it', /^host action compare-pass did not run to the end: .*holds no commit b{40}$/.test(hostActionAsk('compare-pass', step(r).result)), true);
}

// AC7: a job killed part way is started again, over an empty folder, and goes to the person the third time.
{
  const release = await holdLock();
  const r = req('J-4');
  const kill = async () => {
    await until(() => trees(r).includes('base') && readJob(dir, r).rec.pid);
    try { process.kill(-readJob(dir, r).rec.pid, 'SIGKILL'); } catch { /* gone */ }
    return until(() => { const j = readJob(dir, r); return j.state === 'stopped' && !j.left; });
  };
  step(r);
  await kill();
  t('AC7 a job stopped before it finished has left its trees', trees(r).includes('head'), true);
  t('AC7 the next pass starts it again', step(r).wait, 'host action compare-pass started again, as its last run was stopped before it finished, in a process of its own');
  await kill();
  step(r);
  await kill();
  t('AC7 one stopped three times goes to the person', step(r).result?.error, 'its run was stopped before it finished 3 times');
  sweepJobs(dir, { state: S, waiting: () => false });
  t('AC7 and no exported tree is left', existsSync(runFolder(dir, 'J-4', head, 'compare-pass')), false);
  await release();
}

// A job is only its own request's: one with other params is ended and never answers this one. And a pid
// another process has since been given is not the job's, so its group is left alone.
{
  const release = await holdLock();
  const sleeper = () => {
    const p = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
    return { pid: p.pid, gone: new Promise((done) => p.on('exit', () => done(true))) };
  };
  const up = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const record = (r, more) => writeFileSync(jobFile(r), JSON.stringify({ ...r, opts, state: S, asked: new Date().toISOString(), started: new Date().toISOString(), attempt: 1, deaths: 0, code: wrapper, ...more }));
  const a = req('J-5', { handler: 'replay', params: { suite: 'test_a.sh' } });
  const b = { ...a, params: { suite: 'test_b.sh' } };
  const old = sleeper();
  record(a, { pid: old.pid, spawned: Date.now() });
  t('a run with other params is ended, not waited on as this request', step(b).wait, 'host action replay is still out with other parameters, and that run is being ended: this one starts on a later pass');
  await old.gone;
  t('and this request then starts as its own', `${step(b).wait} ${readJob(dir, b).rec.params.suite}`, 'host action replay started, in a process of its own test_b.sh');
  await until(() => readJob(dir, b)?.state === 'done');
  record(a, { attempt: 7, pid: 0 });
  writeFileSync(jobFile(a, 'result.json'), JSON.stringify({ ok: true, handler: 'replay', attempt: 7 }));
  t('nor does a finished run with other params answer it', `${step(b).wait} ${readJob(dir, b).rec.attempt}`, 'host action replay started, in a process of its own 8');

  const c = req('J-6');
  const stranger = sleeper();
  record(c, { pid: stranger.pid, spawned: Date.now() - 3_600_000 });
  t('a job whose pid is now another process\'s is started again', step(c).wait, 'host action compare-pass started again, as its last run was stopped before it finished, in a process of its own');
  t('and that process is left alone', up(stranger.pid), true);
  process.kill(-stranger.pid, 'SIGKILL');
  await release();
  await until(() => readJob(dir, c)?.state === 'done');
}

// An exit 75 of the comparison's own is a result, not a busy lock, and a run past its limit says so.
{
  const runner = fileURLToPath(new URL('../desk/bin/host-head-run.mjs', import.meta.url));
  const run = (sh, limit) => {
    writeFileSync(join(repo, 'tests', 'compare_pass.sh'), sh);
    g('add', '-A'); g('commit', '-qm', sh);
    const reg = createRegistry([{ id: 'head-run', capability: 'read', job: true, bins: ['node'], params: {},
      run: () => ({ bin: 'node', args: [runner, 'compare-pass', '--repo', repo, '--head', g('rev-parse', 'HEAD'), '--base', 'trunk', '--out', join(S, `out-${limit}`), '--lock-wait', '60', '--limit-ms', String(limit)],
        env: { DESK_LOCK_DIR: locks, DESK_LEASE_DIR: locks, DESK_TEST_LOCK_SLOTS: '1' } }) }]);
    return handleRequest({ key: `J-${limit}`, head, handler: 'head-run', params: {} }, { enabled: ['head-run'], dir, registry: reg });
  };
  const own = run('exit 75\n', 60_000);
  t('a comparison that itself exits 75 is a result', `${own.ok} ${JSON.parse(own.out || '{}').verdict}`, 'true compare_pass exited 75');
  t('AC5 a run past its limit says so last', /: host-head-run: the run did not finish within 1s of getting the test lock$/.test(run('sleep 60\n', 1000).error), true);
}

console.log(fails ? `${fails} failed` : 'host-jobs: all checks passed');
process.exit(fails ? 1 : 0);
