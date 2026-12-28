// suite: pass start basefix: a base fix try's start and resume, the PR that fixed a red base, and a conflict's record
// layer: L1
// First, so the fixture endpoint subscription kind is in the table before any desk module reads it.
import { TP_KIND } from './endpoint-test-row.mjs';
import {
  FIX_TRIES_MAX,
  baseFixTask,
  baseFixTicket,
} from '../desk/bin/base-fix.mjs';
import { handoffPath } from '../desk/bin/handoff.mjs';
import { memLeases } from '../desk/bin/mem-lease.mjs';
import { launchLines } from '../desk/bin/model-router-evidence.mjs';
import { holdUsage } from '../desk/bin/pass/hold-reading.mjs';
import {
  baseConflictDue,
  baseFixer,
  noteConflict,
  resumeBaseFix,
  spawnBaseFix,
} from '../desk/bin/pass/start-basefix.mjs';
import { recordExit } from '../desk/bin/worker-stop.mjs';
import { scratch } from './scratch.mjs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-start-basefix-');
let n = 0;
const dirs = () => {
  n++;
  const state = join(T, `state-${n}`);
  const wt = join(T, `wt-${n}`);
  mkdirSync(state, { recursive: true });
  mkdirSync(wt, { recursive: true });
  return { state, wt };
};
const AT = '2026-12-05T10:00:00.000Z';
const KEY = 'BASE-feature-x';
const PRE = 'preflight $0.01, 1 turn(s)';

// The context pass.mjs builds, with every process and queue write stubbed and recorded.
const baseCtx = (state, extra = {}) => {
  const rec = { q: [], calls: [], leases: [], logged: [], waits: [], ended: [], stops: [], flushes: 0 };
  const ctx = {
    state, dry: false, main: '/main', bin: '/release/bin', inherits: true, ownLogin: { dir: '/own', configDir: null }, health: {},
    checkLogin: () => ({ state: 'signed in' }),
    E: { uuid: () => 'sid-new', rotateRound: () => {}, configValue: (k) => (k === 'dev-port' ? '3200' : null) },
    PASS_AT: AT, DEFAULT_BRANCH: 'main', GH_REPO: 'o/r',
    report: { spawned: [], failed: [], paused: [], stalled: [] },
    q: (...args) => { rec.q.push(args); return ''; },
    flushQueue: () => { rec.flushes++; },
    fresh: { epic: null },
    baseOut: [], baseLines: [],
    BASE: 'feature/x', SOURCE: 'main', BASE_FIX_KEY: KEY,
    bf: null, attempts: 0, borrowLock: null, lockWhy: null,
    BORROW: { on: false }, COUNT_MACHINE: false, SIBLINGS: false,
    LOCK_QUEUE: { line: 'the test lock is busy' }, takeLockRoom: () => false,
    models: { standard: 'sonnet', high: 'opus', deep: 'opus', finder: null, text: null }, tierFor: () => 'deep',
    logPreflight: (key, cost) => { rec.logged.push([key, cost]); return 0; },
    memHeld: (key) => { memLeases.set(key, 'lease-basefix'); return null; },
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    freePort: async () => 3240,
    shOut: (cmd, args, opts) => {
      rec.calls.push({ cmd, args, env: opts?.env ?? {} });
      return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' };
    },
    spawnRefusal: (out) => (/\[spawn\] ticket=/.test(out) ? null : `spawn refused — ${out}`),
    leaseToWorker: (key, port) => rec.leases.push([key, port]),
    loginDirOf: () => join(state, 'login'),
    // The repo codes on the login its tries ran on, as INHERITS makes it the pass's own.
    REPO_LOGIN: { name: 'own', dir: join(state, 'login'), configDir: join(state, 'login') },
    onRepoLogin: (l) => l?.dir === join(state, 'login'),
    endTry: (outcome, wt) => rec.ended.push([outcome, wt]),
    recordBaseStopRow: (key, sid, o) => rec.stops.push([key, sid, o]),
    ownedBrief: () => '', reviewRun: () => null, baselineBrief: () => '', triageBrief: () => '',
    ...extra,
  };
  return { ctx, rec };
};
const mergeFix = { try: 1, of: 3, head: 'abc123', source: 'def456', files: ['a.mjs'] };

// AC2: a merge try on a conflicting base starts one worker, with the merge-base's queue writes and report line.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state);
  mkdirSync(join(state, 'handoffs'), { recursive: true });
  writeFileSync(handoffPath(state, KEY), '{}');
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  t('AC2 its try is recorded running, as at the merge-base', j(rec.q), j([['set-batch', `base_fix=${j({
    tries: [{ try: 1, head: 'abc123', source: 'def456', files: ['a.mjs'], at: AT, session: 'sid-new' }], running: 'sid-new', port: 3240, log_bytes: 0, idle_passes: 0, model: 'opus' })}`]]));
  t('AC2 the report line is the merge-base\'s', j(ctx.report.spawned), j([`${KEY} port=3240 model=opus (conflict fix try 1 of 3 on feature/x); ${PRE}`]));
  t('AC2 nothing failed or waited', `${ctx.report.failed.length} ${rec.waits.length} ${ctx.baseOut.length}`, '0 0 0');
  t('AC2 the ticket file is the base fix ticket', readFileSync(join(state, 'tickets', `${KEY}.md`), 'utf8'),
    baseFixTicket({ key: KEY, base: 'feature/x', source: 'main', epic: null, fix: mergeFix }));
  t('AC2 an earlier try\'s handoff is set aside', `${existsSync(handoffPath(state, KEY))} ${existsSync(`${handoffPath(state, KEY)}.old`)}`, 'false true');
  t('AC2 it counts as an attempt, its port is leased and the queue is flushed', `${ctx.attempts} ${j(rec.leases)} ${rec.flushes}`, `1 ${j([[KEY, 3240]])} 1`);
  t('AC2 only the stubbed preflight and spawn ran, no real process', j(rec.calls.map((c) => [c.cmd, ...c.args])), j([
    ['bash', '/release/bin/spawn-worker.sh', KEY, wt, 'preflight'],
    ['bash', '/release/bin/spawn-worker.sh', KEY, wt, 'sid-new', join(state, 'briefings', `${KEY}.md`)],
  ]));
  t('AC2 the spawn carries its task and port', `${rec.calls[1].env.AUTOPILOT_TASK === baseFixTask({ base: 'feature/x', source: 'main', epic: null, fix: mergeFix })} ${rec.calls[1].env.AUTOPILOT_PORT} ${rec.calls[1].env.AUTOPILOT_BRANCH}`, 'true 3240 feature/x');
  const lines = launchLines(state, KEY);
  t('DS-1831 AC1 a base-fix start records one launch line, naming the base-fix path', j(lines.map((l) => [l.path, l.kind, l.outcome, l.session, l.routes, l.fallback])),
    j([['base_fix', 'fix', 'spawned', 'sid-new', { configured: 'opus', drawn: 'opus', preflight: 'opus' }, 'none']]));
  t('DS-1874 its launch line names the memory lease reserved for it', lines[0]?.reservation, 'lease-basefix');
  t('DS-1831 AC1 and the worker is given its attempt', rec.calls[1].env.AUTOPILOT_ATTEMPT, lines[0]?.attempt);
}

// A running try wants a slot of its own only once it waited for its credit, and that is back or work has moved.
{
  const waits = { base_fix: { running: 'sid-b', usage_paused: { type: 'credit:vercel-token-pass', resets_at: 1 } } };
  const full = { repoGo: { why: 'at its credit limit' } };
  t('a try waiting for its credit is due once the credit is back or its work has moved, and not before',
    j([[{ repoGo: { why: null } }, waits], [{ ...full, baseMoved: { vendor: 'go' } }, waits], [{ ...full, baseHeld: { why: 'x' } }, waits], [full, waits]].map(([c, q]) => baseConflictDue(c, q))), '[true,true,false,false]');
  t('one that holds its slot is not', baseConflictDue({ repoGo: { why: null } }, { base_fix: { running: 'sid-b' } }), false);
}

// AC2: a merge try the test lock holds spends no try: it goes on base_fix.start, as at the merge-base.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { takeLockRoom: () => true });
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  const bf = { tries: [], running: null, port: null, start: { try: 1, files: ['a.mjs'], since: AT, passes: 1, failed: 0, why: 'the test lock is busy' } };
  t('AC2 a held try records its start and nothing else', j(rec.q), j([['set-batch', `base_fix=${j(bf)}`]]));
  t('AC2 and the context carries it', j(ctx.bf), j(bf));
  t('AC2 the base line is the merge-base\'s', j(ctx.baseOut), j(['base conflict fix: held, the test lock is busy']));
  t('AC2 and nothing ran', `${rec.calls.length} ${ctx.attempts}`, '0 0');
}

// A Codex repo's try whose preflight meets a hold after slow starts waits for it to lift, spending no try.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { inherits: false, repoSub: { codex: { tool: 'codex', name: 'pro', dir: join(state, 'codex') } }, codexReading: () => ({ until: null }), nativeModel: () => 'gpt-6.2-sol',
    envOutage: () => false, shOut: () => ({ ok: false, out: '[preflight] K\n[preflight] held: Codex pro is held until 2026-12-24T12:10:00.000Z: x\n  HELD   FAIL (x)' }) });
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  t('DS-1936 AC2 a base fix try that meets a hold after slow starts waits, and none has failed',
    j([ctx.bf?.start?.failed, ctx.bf?.tries, ctx.report.failed.length, rec.waits.map((w) => w[0])]), j([0, [], 0, ['timer']]));
}

// AC2: a dry run says what it would start and records nothing.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { dry: true });
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  t('AC2 a dry run says it', j(ctx.baseOut), j([`base conflict fix (dry run): would start try 1 of 3 on feature/x in ${wt}`]));
  t('AC2 and writes or runs nothing', `${rec.q.length} ${rec.calls.length} ${launchLines(state, KEY).length}`, '0 0 0');
}

// AC2: a review try whose spawn is refused is recorded with its outcome, keeping the merge try's start.
{
  const { state, wt } = dirs();
  const start = { try: 1, files: ['a.mjs'], since: AT, passes: 2, failed: 0, why: 'x' };
  const { ctx, rec } = baseCtx(state, { bf: { tries: [], running: null, port: null, start } });
  const shOut = ctx.shOut;
  ctx.shOut = (cmd, args, opts) => (args.includes('preflight') ? shOut(cmd, args, opts) : (rec.calls.push({ cmd, args }), { ok: false, out: 'boom' }));
  await spawnBaseFix(ctx, { wt, fix: { kind: 'review', try: 1, of: 2, head: 'abc123', pr: 12 } });
  t('AC2 the refused review try is recorded, as at the merge-base', j(rec.q), j([['set-batch', `base_fix=${j({
    tries: [{ kind: 'review', try: 1, head: 'abc123', pr: 12, at: AT, outcome: 'could not be spawned' }], running: null, port: null, start })}`]]));
  t('AC2 and reported failed', j(ctx.report.failed), j([`${KEY}: spawn refused — boom`]));
  t('AC2 nothing was spawned', `${ctx.report.spawned.length} ${rec.leases.length}`, '0 0');
  t('DS-1831 AC1 the refused base-fix start records that outcome', j(launchLines(state, KEY).map((l) => [l.path, l.outcome, l.session])), j([['base_fix', 'spawn_refused', 'sid-new']]));
}

// AC2: the PR that fixed a red base, from the one commit that touched the repair's files.
{
  const asked = [];
  const ctx = {
    DEFAULT_BRANCH: 'main', GH_REPO: 'o/r',
    mainGit: (args) => { asked.push(args); return { ok: true, out: 'f00d\t2026-12-05T09:00:00+00:00\tMerge pull request #77 from o/fix-red\n' }; },
    shOut: () => { throw new Error('no gh call when the subject names the PR'); },
  };
  t('AC2 the culprit fix is the merge subject\'s PR', j(baseFixer(ctx, AT, ['a.mjs'])), j({ pr: 77, at: '2026-12-05T09:00:00+00:00' }));
  t('AC2 read from the base\'s first-parent history of the files', j(asked[0]), j(['log', '--first-parent', '--format=%H%x09%cI%x09%s', `--since=${AT}`, 'origin/main', '--', 'a.mjs']));
  const gh = [];
  const squash = { ...ctx, mainGit: () => ({ ok: true, out: 'beef\t2026-12-05T09:30:00+00:00\tfix the red base\n' }),
    shOut: (cmd, args) => { gh.push([cmd, ...args]); return { ok: true, out: '81\n' }; } };
  t('AC2 a subject naming no PR asks GitHub', j(baseFixer(squash, AT, [], '2026-12-05T11:00:00.000Z')), j({ pr: 81, at: '2026-12-05T09:30:00+00:00' }));
  t('AC2 for that commit\'s PR', j(gh), j([['gh', 'api', 'repos/o/r/commits/beef/pulls', '--jq', '.[0].number // empty']]));
  const two = { ...ctx, mainGit: () => ({ ok: true, out: 'a\t2026-12-05T09:00:00Z\tMerge pull request #1 from x\nb\t2026-12-05T08:00:00Z\tMerge pull request #2 from y\n' }) };
  t('AC2 with no files and two commits, none is named', baseFixer(two, AT, []), null);
}

// AC3: a base fix whose worker ended at the usage limit resumes in its own session.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 2, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, stopped: { at: AT } };
  const { ctx, rec } = baseCtx(state, { bf });
  mkdirSync(join(state, 'briefings'), { recursive: true });
  writeFileSync(join(state, 'briefings', `${KEY}.md`), '# brief\n');
  const ended = 'stopped at the usage limit';
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: { stopped: null } });
  const after = { ...bf, port: 3240, log_bytes: 0, idle_passes: 0, model: 'opus', stopped: null };
  t('AC3 its record takes the new port and clears what the resume settles, as at the merge-base', j(rec.q), j([['set-batch', `base_fix=${j(after)}`]]));
  t('AC3 and the context carries it', j(ctx.bf), j(after));
  t('AC3 the report line is the merge-base\'s', j(ctx.report.spawned), j([`${KEY} resumed — ${ended}; session sid-old port=3240 (conflict fix try 2 of ${FIX_TRIES_MAX} on feature/x); ${PRE}`]));
  t('AC3 its own session is resumed with its briefing', j(rec.calls[1].args), j(['/release/bin/spawn-worker.sh', KEY, wt, 'sid-old', join(state, 'briefings', `${KEY}.md`)]));
  t('AC3 told to carry on, with no handoff', `${rec.calls[1].env.AUTOPILOT_RESUME.startsWith(`Your previous run of this session ended (${ended}). Carry on with your base conflict fix on feature/x`)} ${rec.calls[1].env.AUTOPILOT_NO_HANDOFF}`, 'true 1');
  t('AC3 the queue is flushed and the port leased', `${rec.flushes} ${j(rec.leases)}`, `1 ${j([[KEY, 3240]])}`);
}

// AC3: one with no base worktree left ends its try, as at the merge-base.
{
  const { state } = dirs();
  const bf = { tries: [{ try: 2, head: 'abc123', at: AT }], running: 'sid-old', port: null };
  const { ctx, rec } = baseCtx(state, { bf });
  await resumeBaseFix(ctx, { wt: null, why: null, ended: 'was stopped for the maintenance window', clear: {} });
  const outcome = 'could not be resumed after it was stopped for the maintenance window: the base worktree is gone';
  t('AC3 its try ends with why', j(rec.ended), j([[outcome, null]]));
  t('AC3 its stop row is recorded', j(rec.stops), j([[KEY, 'sid-old', { outcome, killed: true }]]));
  t('AC3 and it is reported failed', j(ctx.report.failed), j([`${KEY}: was stopped for the maintenance window, and ${outcome}`]));
  t('AC3 with no queue write of its own and nothing run', `${rec.q.length} ${rec.calls.length}`, '0 0');
}

// On a held route a paused try ends rather than waiting with the base worktree: unspent on the login the repo is
// on, and for the person on one it has left. A new try waits, asking on the model it starts on.
{
  const bf = { tries: [{ try: 2, head: 'abc123', at: AT }], running: 'sid-old', port: null };
  const resumed = async (extra) => {
    const { state, wt } = dirs();
    const { ctx, rec } = baseCtx(state, { bf, routeWhy: () => 'its route is held', landed: () => false, ...extra });
    ctx.report.advanced = [];
    await resumeBaseFix(ctx, { wt, why: null, ended: 'was stopped', clear: {} });
    return [rec.calls.length, rec.ended.length, ctx.report.advanced.length, ctx.report.failed.length];
  };
  t('DS-2053 AC3 a paused try on a held route ends unspent, with nothing run', j(await resumed({})), j([0, 1, 1, 0]));
  t('DS-2053 AC5 and one on a login the repo has left ends for the person', j(await resumed({ REPO_LOGIN: { name: 'other', dir: '/other', configDir: '/other' }, inherits: false, onRepoLogin: () => false })), j([0, 1, 0, 1]));
  const { state, wt } = dirs();
  const asked = [];
  const { ctx, rec } = baseCtx(state, { routeWhy: (key, env) => { asked.push(env.AUTOPILOT_MODEL); return 'its route is held'; } });
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  t('DS-2053 AC3 a new try on a held route runs nothing', j([asked, rec.calls.length, ctx.attempts]), j([['opus'], 0, 0]));
}

// While the last try's session is not known to have ended, no try starts or resumes on the base.
{
  const left = [{ pid: 4180, ppid: 1, pgid: 4100, args: 'node build.mjs' }];
  const says = 'its last session is not known to have ended: pid 4180 is left in process group 4100, which session sid-old ran in';
  const held = (over = {}, code = null) => {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'workers'));
    writeFileSync(join(state, 'workers', `${KEY}.pid`), '4100 sid-old\n');
    if (code != null) recordExit(join(state, 'workers', `${KEY}.exit.json`), 'sid-old', code);
    return { wt, state, ...baseCtx(state, { processRows: () => left, ...over }) };
  };
  const s = held();
  await spawnBaseFix(s.ctx, { wt: s.wt, fix: mergeFix });
  t('DS-1870 AC1 a held base try runs nothing and records nothing running', j([s.rec.calls, s.ctx.attempts, s.ctx.bf.running, s.ctx.bf.tries]), j([[], 0, null, []]));
  t('DS-1870 AC1 and spends no failed start', j([s.ctx.bf.start.failed, s.ctx.bf.start.why]), j([0, says]));
  t('DS-1870 AC1 it says why, and that the base stays held', j(s.rec.waits), j([['step', `${KEY}: the next conflict fix try waits: ${says}. feature/x stays held and nothing is started on it. End what is left of that session; the next pass looks again`]]));
  const review = held();
  const back = await spawnBaseFix(review.ctx, { wt: review.wt, fix: { kind: 'review', try: 1, of: 2, head: 'abc123', pr: 12 } });
  t('DS-2014 and its caller is told what holds it', j(back), j({ held: says }));
  t('DS-1870 AC1 a review try waits too, not counted as made at this head', j([review.rec.calls, review.rec.q, review.rec.waits.length]), j([[], [], 1]));
  const ended = held({}, 0);
  await spawnBaseFix(ended.ctx, { wt: ended.wt, fix: mergeFix });
  t('DS-1870 a last session that exited by itself does not hold the next try', ended.rec.calls.length, 2);
  const bf = { tries: [{ try: 2, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const res = held({ bf });
  await resumeBaseFix(res.ctx, { wt: res.wt, why: null, ended: 'stopped for the maintenance window', clear: {} });
  t('DS-1870 AC1 a held resume runs nothing, writes nothing and keeps its try', j([res.rec.calls, res.rec.q, res.rec.ended, res.ctx.bf]), j([[], [], [], bf]));
  t('DS-1870 AC1 and says why', res.rec.waits[0]?.[1].startsWith(`${KEY}: stopped for the maintenance window, and waits to resume: ${says}`), true);
  const unread = held({ bf, processRows: () => { throw new Error('ps could not be read'); } });
  await resumeBaseFix(unread.ctx, { wt: unread.wt, why: null, ended: 'stopped', clear: {} });
  t('DS-1870 AC1 a process table that cannot be read holds it', j([unread.rec.calls.length, unread.rec.waits.length]), j([0, 1]));
}

// AC3: a dry run says what it would resume.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { dry: true, bf: { tries: [{ try: 1 }], running: 'sid-old' } });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'stopped', clear: {} });
  t('AC3 a dry run says it and writes nothing', `${j(ctx.baseOut)} ${rec.q.length}`, `${j(['base conflict fix (dry run): would resume session sid-old on feature/x, which stopped'])} 0`);
}

// A Claude try paused on a login other than the one a new base try would start on now (an older desk's
// fallback, or left behind by a change of the repo's subscription) resumes on its own login, never ending
// so the next try starts on another Claude login. Refused at the limit there again, it waits paused on
// that login, holding nothing, with the limit it hit noted for that login.
const LOGIN5 = { name: 'login-5', dir: '/logins/login-5', configDir: '/logins/login-5' };
const LOGIN3 = { name: 'login-3', dir: '/logins/login-3', configDir: '/logins/login-3' };
const WEEKLY = { type: 'seven_day', resetsAt: Date.parse('2026-12-08T08:00:00Z') / 1000 };
const refusedPre = (rec) => (cmd, args, opts) => {
  rec.calls.push({ cmd, args, env: opts?.env ?? {} });
  return args.includes('preflight') ? { ok: true, out: '[preflight] K\n[preflight] cost=0 turns=1\n[preflight] usage-limit: the account is at its usage limit (weekly limit, resets Dec 8 at 8am)' } : { ok: true, out: '[spawn] ticket=ok' };
};
const limitCtx = (state, bf, repo, extra = {}) => {
  const { ctx, rec } = baseCtx(state, { bf, inherits: false, ...extra });
  rec.notes = [];
  rec.probes = [];
  const repoLogin = repo;
  rec.landedAsked = [];
  Object.defineProperty(ctx, 'REPO_LOGIN', { get: () => repoLogin, configurable: true });
  Object.assign(ctx, {
    landed: (sha) => { rec.landedAsked.push(sha); return false; },
    report: { ...ctx.report, advanced: [] },
    loginDirOf: () => LOGIN5.configDir,
    checkLogin: () => ({ state: 'signed in' }),
    shOut: refusedPre(rec),
    onRepoLogin: (l) => !!repoLogin && l?.dir === repoLogin.dir,
    probeOnce: (l) => { rec.probes.push(l.dir); return { ok: false, limit: WEEKLY }; },
    noteLimit: (l, lim) => rec.notes.push([l.dir, lim]),
    endTry: (outcome, wt, x) => rec.ended.push([outcome, wt, x]),
    usageHold: null, usageStop: false,
    ...extra,
  });
  return { ctx, rec };
};
const waitsOwn = (ctx, rec) => j([rec.ended.length, rec.stops.length, ctx.report.advanced.length, rec.calls.filter((c) => c.args.includes('preflight')).length,
  rec.notes, ctx.report.paused.length, ctx.report.spawned.length, ctx.usageStop, ctx.usageHold]);
const waitedOwn = j([0, 0, 0, 1, [[LOGIN5.dir, WEEKLY]], 1, 0, false, null]);
// (a) The repo codes on login-3; the try is paused on login-5, which subscriptions.md stores `unused`
// (as any write of the file leaves an older desk's fallback), or does not list at all.
for (const subs of [{ logins: [{ tool: 'claude', name: 'login-5', dir: LOGIN5.dir, stored: 'unused' }] }, { logins: [] }]) {
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, idle_passes: 100 };
  const { ctx, rec } = limitCtx(state, bf, LOGIN3, { subs });
  const ended = 'exited at the 5-hour usage limit, which lifted (its reset at 2026-12-05 06:40 UTC passed)';
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: { resume_limits: 1 } });
  const on = subs.logins.length ? 'stored unused' : 'not in the file';
  t(`AC2 off the repo's login (${on}), refused at the limit: no try ends, it waits paused on its own login with that limit noted, holding nothing`, waitsOwn(ctx, rec), waitedOwn);
}
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, LOGIN3);
  ctx.shOut = (cmd, args, opts) => { rec.calls.push({ cmd, args, env: opts?.env ?? {} }); return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' }; };
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('AC2 off the repo\'s login, its limit lifted: its session resumes on its own login, ending no try', j([rec.ended.length, ctx.report.spawned.length, rec.calls.at(-1)?.args.includes('sid-old'), rec.calls.at(-1)?.env.AUTOPILOT_LOGIN_DIR]), j([0, 1, true, LOGIN5.configDir]));
}
// (b) With no repo Claude login (REPO_LOGIN null) and the repo not on Codex (it codes on Go, or its
// Claude default is off), a Claude try waits on its own login the same way.
for (const [what, repoSub] of [['a Go repo', { go: { label: 'OpenCode Go' } }], ['a Claude repo whose default is off', { login: null, off: { name: 'login-3' } }]]) {
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, null, { subs: { logins: [] }, repoSub, ownLogin: { dir: '/own', configDir: '/own' } });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t(`${what}: the Claude try ends nothing and waits paused on its own login`, waitsOwn(ctx, rec), waitedOwn);
}
// (b2) A Codex repo's base try runs on the pass's own Claude login (taskPick), with no `go` on its
// record and REPO_LOGIN null (a Codex pin names no Claude login). Stopped for the maintenance window or
// paused at a limit since lifted, it resumes there, ending nothing; refused at the limit again, it waits
// paused on that login (preflightHitLimit), as a new try refused there would.
const CODEX = { codex: { name: 'codex-1' } };
for (const [ended, clear] of [['stopped for the maintenance window', { resume: null }], ['exited at the 5-hour usage limit, which lifted', { resume_limits: 1 }]]) {
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, resume: clear.resume === null ? 'maintenance' : undefined };
  const { ctx, rec } = limitCtx(state, bf, null, { subs: { logins: [] }, repoSub: CODEX, ownLogin: LOGIN5 });
  ctx.shOut = (cmd, args, opts) => { rec.calls.push({ cmd, args, env: opts?.env ?? {} }); return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' }; };
  await resumeBaseFix(ctx, { wt, why: null, ended, clear });
  t(`a Codex repo (${ended}): the try resumes on the pass's own login, ending none`, j([rec.ended.length, rec.stops.length, ctx.report.advanced.length, ctx.report.spawned.length, rec.calls.at(-1)?.args.includes('sid-old')]), j([0, 0, 0, 1, true]));
}
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, null, { subs: { logins: [] }, repoSub: CODEX, ownLogin: LOGIN5 });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('a Codex repo, refused at the limit again: no try ends', rec.ended.length, 0);
  t('a Codex repo, refused at the limit again: it waits paused on that login, as a new try would', j([ctx.report.paused.length, ctx.usageStop, ctx.report.advanced.length]), j([1, false, 0]));
}
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, null, { subs: { logins: [] }, repoSub: CODEX, ownLogin: { dir: '/own', configDir: '/own' } });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('a Codex repo, a try on a folder not the pass\'s own: it ends nothing and waits paused on its own login', waitsOwn(ctx, rec), waitedOwn);
}
// (b3) A Go try whose subscription is at its own limit waits to resume, and the pass's decision record
// names that subscription and its window.
{
  const { state, wt } = dirs();
  const go = { n: 1, name: 'plus', key_file: join(T, 'no-such.key'), model: 'opencode-go/kimi-k3.1-pro', label: '#1 Go Plus' };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, model: go.model, go };
  const { ctx, rec } = limitCtx(state, bf, null, { subs: { logins: [] }, sayWait: () => {},
    goStanding: () => ({ why: '#1 Go Plus is at its weekly limit', window: 'seven_day', resetsAt: WEEKLY.resetsAt, claude: { five_hour: null, seven_day: { utilization: 1, resetsAt: WEEKLY.resetsAt }, at: Date.now(), none: [] } }) });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'stopped for the maintenance window', clear: {} });
  const { login, vendor, window, pct } = holdUsage(ctx.subscriptionHolds[0]);
  t('DS-1829 AC1 a Go try held at its limit is recorded on its subscription, and ends no try', j([login, vendor, window, pct, rec.ended.length, rec.calls.length]), j(['plus', 'go', 'seven_day', 100, 0, 0]));
}
// (c) On the repo's own login the try resumes there: a refusal at the limit holds the batch, as before,
// and ends no try.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, LOGIN5);
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('own login: a resume refused on the repo\'s login ends no try', rec.ended.length, 0);
  t('own login: the batch holds on the limit its probe names', j([ctx.usageStop, ctx.usageHold?.type, ctx.usageHold?.preflight]), j([true, 'seven_day', KEY]));
  t('own login: nothing is resumed', ctx.report.spawned.length, 0);
}
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, LOGIN5);
  ctx.shOut = (cmd, args, opts) => { rec.calls.push({ cmd, args, env: opts?.env ?? {} }); return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' }; };
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('own login: its session resumes there, ending no try', j([rec.ended.length, ctx.report.spawned.length, rec.calls.at(-1)?.args.includes('sid-old')]), j([0, 1, true]));
}
// A base try that started on a subscription of another kind in the endpoint subscription table
// resumes on that subscription's key file and model, on the table row's endpoint and the §3 row named
// by its kind, as an OpenCode Go one does.
{
  const { state, wt } = dirs();
  const U = join(T, 'usage-ds1764');
  mkdirSync(join(U, 'keys'), { recursive: true });
  const TP = `${TP_KIND}/glm-5.3`;
  const keyFile = join(U, 'keys', 'tp.key');
  writeFileSync(keyFile, 'k-tp\n');
  chmodSync(keyFile, 0o600);
  writeFileSync(join(U, 'bench-providers.json'), j({ providers: {} }));
  const subsFile = join(U, 'subscriptions.md');
  writeFileSync(subsFile, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', `| \`${TP_KIND}\` | \`tp\` | \`${keyFile}\` | \`unused\` |`, '',
    '| Name | Account | Plan | Model |', '|---|---|---|---|', `| \`tp\` | \`-\` | \`-\` | \`${TP}\` |`, ''].join('\n'));
  const configFile = join(U, 'config.md');
  writeFileSync(configFile, `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`${TP_KIND}\` | models | \`no\` | \`glm-5.3 eu zero-retention\` |\n`);
  const was = { usage: process.env.DESK_USAGE_DIR, subs: process.env.DESK_SUBSCRIPTIONS, config: process.env.DESK_CONFIG };
  Object.assign(process.env, { DESK_USAGE_DIR: U, DESK_SUBSCRIPTIONS: subsFile, DESK_CONFIG: configFile });
  const go = { n: 1, name: 'tp', key_file: keyFile, model: TP, label: '#1 Test' };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, go, model: TP };
  const { ctx, rec } = baseCtx(state, { bf });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'stopped at the usage limit', clear: {} });
  t('DS-1764 AC2 a fixture provider base try resumes on its subscription\'s key file and model, ending none',
    j([rec.ended.length, rec.waits, rec.calls.map((c) => [c.args.at(-1), c.env.AUTOPILOT_GO_KEY, c.env.AUTOPILOT_MODEL])]), j([0, [], [['preflight', keyFile, TP], ['sid-old', keyFile, TP]]]));
  for (const [k, v] of [['DESK_USAGE_DIR', was.usage], ['DESK_SUBSCRIPTIONS', was.subs], ['DESK_CONFIG', was.config]]) if (v == null) delete process.env[k]; else process.env[k] = v;
}
// (d) A try on an OpenCode Go subscription refused at that subscription's limit: it waits while new work
// has no Claude login, and ends, spending none, once new work starts on one. No Claude login is probed or
// noted at a limit either way.
for (const [what, repoLogin, ends] of [['new work still on Go', null, false], ['new work on a Claude login', LOGIN5, true]]) {
  const { state, wt } = dirs();
  const go = { n: 1, name: 'plus', key_file: '/keys/plus.key', model: 'stub', label: '#1 Go Plus' };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, model: 'stub', go };
  const { ctx, rec } = limitCtx(state, bf, repoLogin, { loginHeld: null });
  const held = [];
  ctx.heldBy = (key, why) => held.push([key, why]);
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t(`a Go try refused, ${what}: ${ends ? 'it ends, spending none' : 'it waits, its try kept'}`, j([rec.ended.map((e) => [/on #1 Go Plus \(.*weekly limit.*\), which new work has moved off/.test(e[0]), e[2]]), held.length, rec.waits.length]),
    j(ends ? [[[true, { usage_moved: true }]], 0, 0] : [[], 1, 1]));
  t(`a Go try refused, ${what}: no Claude login is probed, noted or holds the batch`, j([rec.probes, rec.notes, ctx.usageStop]), j([[], [], false]));
}
// DS-1932: a try whose resume the start check refuses, at its preflight or its spawn, ends, spending none, with
// no outage asked about.
for (const at of ['preflight', 'spawn']) {
  const { state, wt } = dirs();
  const go = { n: 1, name: 'plus', key_file: '/keys/plus.key', model: 'stub', label: '#1 Go Plus' };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, model: 'stub', go };
  const { ctx, rec } = limitCtx(state, bf, null, { envOutage: () => { throw new Error('a refusal is no outage'); } });
  const HOLD = 'FAIL: Worker held: a fixed non-Fable model cannot be verified; it asked for stub';
  ctx.shOut = (cmd, args) => (at === 'spawn' && args.includes('preflight') ? { ok: true, out: '[preflight] pass' } : { ok: false, out: HOLD });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'was stopped for the maintenance window', clear: {} });
  t(`DS-1932 a base try refused by the start check at its ${at} ends with the reason, spending none`, j([rec.ended.map((e) => [/its resume was refused \(Worker held: .*it asked for stub\), so it ends$/.test(e[0]), e[2]]), ctx.report.failed.length]), j([[[true, { usage_moved: true }]], 0]));
}
// A Claude try the start check refuses: where its next try would start on another Claude login it fails, its
// try counted, so its paused work is not carried there; anywhere else it ends, spending none.
for (const at of ['preflight', 'spawn']) {
  for (const [what, repoLogin, repoSub, unspent] of [['the repo on another Claude login', LOGIN3, undefined, false], ['the repo on its login', LOGIN5, undefined, true], ['the repo on an endpoint provider', null, { go: { label: '#2 Token Pass' } }, true]]) {
    const { state, wt } = dirs();
    const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
    const { ctx, rec } = limitCtx(state, bf, repoLogin, { envOutage: () => { throw new Error('a refusal is no outage'); }, ...(repoSub ? { repoSub } : {}) });
    const HOLD = 'FAIL: Worker held: a fixed non-Fable model cannot be verified';
    ctx.shOut = (cmd, args) => (at === 'spawn' && args.includes('preflight') ? { ok: true, out: '[preflight] pass' } : { ok: false, out: HOLD });
    await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
    t(`a Claude try refused by the start check at its ${at}, ${what}, ${unspent ? 'ends spending none' : 'fails for the person'}`, j([rec.ended.map((e) => e[2]?.usage_moved ?? false), ctx.report.failed.length]), j([[unspent], unspent ? 0 : 1]));
  }
}
// The same on a real Go model, whose endpoint is asked before any preflight: no subscription reads this
// key file, so the start is refused with no call to OpenCode.
for (const [what, repoLogin, ends] of [['new work still on Go', null, false], ['new work on a Claude login', LOGIN5, true]]) {
  const { state, wt } = dirs();
  const go = { n: 1, name: 'plus', key_file: join(state, 'none.key'), model: 'opencode-go/kimi-k3.1-pro', label: '#1 Go Plus' };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, model: go.model, go };
  const { ctx, rec } = limitCtx(state, bf, repoLogin, { loginHeld: null });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'was stopped for the maintenance window', clear: {} });
  t(`a Go try its endpoint refuses, ${what}: ${ends ? 'it ends, spending none' : 'it waits, its try kept'}, with no preflight`,
    j([rec.ended.map((e) => [/its resume was refused on #1 Go Plus \(.+\), which new work has moved off/.test(e[0]), e[2]]), rec.waits.length, rec.calls.length]),
    j(ends ? [[[true, { usage_moved: true }]], 0, 0] : [[], 1, 0]));
}
// A try on an account another computer owns starts nothing. A Claude try waits on its own login, wherever new
// Claude work starts, as ending it would carry its work to another Claude login. It ends, spending none, where
// new work starts on an endpoint provider this computer may use, as an endpoint provider's own try does where
// it starts on a Claude login.
const GO_HELD = { n: 1, name: 'go-1', label: 'OpenCode Go', model: 'go-model', key_file: '/keys/go' };
const GO_SUB = { tool: 'opencode-go', name: 'go-2', dir: '/keys/go-2' };
for (const [what, repoLogin, ends, over = {}] of [
  ['new work on the same account', LOGIN5, false],
  ['new work on another Claude login', LOGIN3, false],
  ['new work on an endpoint provider', null, true, { repoSub: { go: GO_SUB } }],
  ['new work on an endpoint provider whose account is held too', null, false, { repoSub: { go: GO_SUB }, held: ['/keys/go-2'] }],
  ['new work moved off the repo\'s pin to an account free here', null, true, { repoSub: { go: { ...GO_SUB, dir: GO_HELD.key_file } }, go: GO_HELD, baseMoved: { sub: GO_SUB } }],
  ['new work moved off the repo\'s pin to an account held too', null, false, { repoSub: { go: { ...GO_SUB, dir: '/keys/free' } }, go: GO_HELD, baseMoved: { sub: GO_SUB }, held: ['/keys/go-2'] }],
  ['an endpoint provider\'s try, new work on a Claude login', LOGIN3, true, { go: GO_HELD }],
  ['an endpoint provider\'s try, new work on a held Claude login', LOGIN5, false, { go: GO_HELD }],
]) {
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, ...(over.go ? { go: over.go } : {}) };
  const heldDirs = [LOGIN5.dir, GO_HELD.key_file, ...(over.held ?? [])];
  const { ctx, rec } = limitCtx(state, bf, repoLogin, { poolHeld: (l) => (heldDirs.includes(l.dir) ? 'another computer owns it' : null), ...(over.repoSub ? { repoSub: over.repoSub } : {}), ...(over.baseMoved ? { baseMoved: over.baseMoved } : {}) });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'was stopped for the maintenance window', clear: {} });
  t(`DS-1894 AC1 a try whose account another computer owns, ${what}: ${ends ? 'it ends, spending none' : 'it waits, its try kept'}, with nothing started`,
    j([rec.ended.map((e) => e[2]), rec.waits.length, rec.calls.length]), j(ends ? [[{ usage_moved: true }], 0, 0] : [[], 1, 0]));
}
// A Go merge try whose push landed on origin's base before it paused ends with `landed`, as the base
// sync's end of a try records it, so the next conflict starts its tries afresh.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 2, head: 'abc123', source: 'def456', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, go: { label: 'OpenCode Go', model: 'go-model', key_file: '/keys/go' } };
  const { ctx, rec } = limitCtx(state, bf, LOGIN3);
  ctx.landed = (sha) => { rec.landedAsked.push(sha); return true; };
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('landed: the ended try carries landed beside usage_moved', j([rec.landedAsked, rec.ended.map((e) => e[2])]), j([['def456'], [{ usage_moved: true, landed: true }]]));
}
// After the move-off the next try starts on the repo's login, not the one the ended try ran on.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, {
    inherits: false, ownLogin: { dir: '/own', configDir: '/own' }, repoSub: { login: LOGIN3 },
    checkLogin: () => ({ state: 'signed in', email: null }), health: {},
    bf: { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old', outcome: 'moved', usage_moved: true }], running: null, port: null },
  });
  await spawnBaseFix(ctx, { wt, fix: { ...mergeFix, try: 1 } });
  t('restart: the next try spawns on the repo\'s login', j(rec.calls.map((c) => c.env.AUTOPILOT_LOGIN_DIR)), j([LOGIN3.configDir, LOGIN3.configDir]));
  t('restart: and reports it', ctx.report.spawned[0]?.includes(' login=login-3 '), true);
}

// AC4: a conflict between two tickets' files goes on the conflict record, import-only files marked.
{
  const { state } = dirs();
  const file = join(state, 'conflicts.jsonl');
  const { ctx } = baseCtx(state, { CONFLICTS_FILE: file, importOnlyIn: (branch, files) => (branch === 'task/K-1-x' ? files.filter((f) => f === 'b.mjs') : []) });
  const said = noteConflict(ctx, 'PR #5', { files: ['a.mjs', 'b.mjs'], ticket: 'K-1', pr: 5, head: 'abc123' }, 'task/K-1-x');
  t('AC4 nothing to report', said, null);
  t('AC4 the conflicts.jsonl lines are the merge-base\'s', readFileSync(file, 'utf8'), [
    j({ file: 'a.mjs', ticket: 'K-1', pr: 5, head: 'abc123', at: AT }),
    j({ file: 'b.mjs', ticket: 'K-1', pr: 5, head: 'abc123', overlap: 'imports', at: AT }), ''].join('\n'));
  noteConflict(ctx, 'PR #5', { files: ['a.mjs'], ticket: 'K-1', pr: 5, head: 'abc123' });
  t('AC4 the same conflict again adds nothing', readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 2);
  t('AC4 one with no files says so', noteConflict(ctx, 'the base sync', { files: [], ticket: null }),
    'conflicts: the base sync is in conflict, but its files could not be worked out, so none went on the conflict record');
  const dry = join(state, 'dry.jsonl');
  t('AC4 a dry run records nothing', `${noteConflict({ ...ctx, dry: true, CONFLICTS_FILE: dry }, 'PR #6', { files: ['c.mjs'], ticket: 'K-2' })} ${existsSync(dry)}`, 'null false');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
