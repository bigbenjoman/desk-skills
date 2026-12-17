// suite: pass start basefix: a base fix try's start and resume, the PR that fixed a red base, and a conflict's record
// layer: L1
import {
  FIX_TRIES_MAX,
  baseFixTask,
  baseFixTicket,
} from '../desk/bin/base-fix.mjs';
import { handoffPath } from '../desk/bin/handoff.mjs';
import {
  migrateSubscriptions,
  parseSubscriptions,
  renderSubscriptions,
  restOf,
} from '../desk/bin/logins.mjs';
import {
  baseFixer,
  noteConflict,
  resumeBaseFix,
  spawnBaseFix,
} from '../desk/bin/pass/start-basefix.mjs';
import { scratch } from './scratch.mjs';
import {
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
    BORROW: { on: false }, MACHINE_CAP: null, SIBLINGS: false,
    LOCK_QUEUE: { line: 'the test lock is busy' }, takeLockRoom: () => false,
    models: { off: false, deep: 'opus', finder: null, text: null }, tierFor: () => 'deep',
    logPreflight: (key, cost) => { rec.logged.push([key, cost]); return 0; },
    memHeld: () => null,
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    freePort: async () => 3240,
    shOut: (cmd, args, opts) => {
      rec.calls.push({ cmd, args, env: opts?.env ?? {} });
      return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' };
    },
    spawnRefusal: (out) => (/\[spawn\] ticket=/.test(out) ? null : `spawn refused — ${out}`),
    leaseToWorker: (key, port) => rec.leases.push([key, port]),
    loginDirOf: () => join(state, 'login'),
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
    tries: [{ try: 1, head: 'abc123', source: 'def456', files: ['a.mjs'], at: AT, session: 'sid-new' }], running: 'sid-new', port: 3240, log_bytes: 0, idle_passes: 0 })}`]]));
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

// AC2: a dry run says what it would start and records nothing.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { dry: true });
  await spawnBaseFix(ctx, { wt, fix: mergeFix });
  t('AC2 a dry run says it', j(ctx.baseOut), j([`base conflict fix (dry run): would start try 1 of 3 on feature/x in ${wt}`]));
  t('AC2 and writes or runs nothing', `${rec.q.length} ${rec.calls.length}`, '0 0');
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
  const after = { ...bf, port: 3240, log_bytes: 0, idle_passes: 0, stopped: null };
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

// AC3: a dry run says what it would resume.
{
  const { state, wt } = dirs();
  const { ctx, rec } = baseCtx(state, { dry: true, bf: { tries: [{ try: 1 }], running: 'sid-old' } });
  await resumeBaseFix(ctx, { wt, why: null, ended: 'stopped', clear: {} });
  t('AC3 a dry run says it and writes nothing', `${j(ctx.baseOut)} ${rec.q.length}`, `${j(['base conflict fix (dry run): would resume session sid-old on feature/x, which stopped'])} 0`);
}

// A try paused at a 5-hour limit on a login new work has moved off (the repo's subscription is now
// another): that limit lifted, so the pass resumes it, and the resume's preflight is refused again, at
// the login's weekly limit. Nothing in its log names that limit, so waiting would read the 5-hour one as
// lifted on every pass and hold the base, and every spawn, until the weekly reset. The try ends in the
// same pass instead, spending none, and the next starts on the repo's login.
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
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null, idle_passes: 100 };
  const { ctx, rec } = limitCtx(state, bf, LOGIN3);
  const ended = 'exited at the 5-hour usage limit, which lifted (its reset at 2026-12-05 06:40 UTC passed)';
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: { resume_limits: 1 } });
  const outcome = `${ended}, but its resume was refused at the weekly usage limit until 2026-12-08 08:00 UTC on login login-5, which new work has moved off, so it ends`;
  t('moved off: a resume refused on a login new work moved off ends its try, spending none', j(rec.ended), j([[outcome, wt, { usage_moved: true }]]));
  t('moved off: its stop row says so, owned by desk', j(rec.stops), j([[KEY, 'sid-old', { outcome, extra: { usage_moved: true } }]]));
  t('moved off: the weekly limit is noted for login-5, from its probe', j([rec.probes, rec.notes]), j([[LOGIN5.dir], [[LOGIN5.dir, WEEKLY]]]));
  t('moved off: its preflight is logged once', rec.logged.length, 1);
  t('moved off: no session is resumed, and nothing holds the batch', `${rec.calls.length} ${ctx.report.spawned.length} ${ctx.usageStop} ${ctx.usageHold}`, '1 0 false null');
  t('moved off: the report says the next try starts on the login new work starts on', j(ctx.report.advanced), j([`${KEY}: ${outcome}; it spends no try, and the next starts on the login new work starts on`]));
  t('moved off: nothing is reported paused or failed', `${ctx.report.paused.length} ${ctx.report.failed.length}`, '0 0');
}
// The same refusal on the repo's own login holds the batch, as before: the try is not ended.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, LOGIN5);
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('own login: a resume refused on the repo\'s login ends no try', rec.ended.length, 0);
  t('own login: the batch holds on the limit its probe names', j([ctx.usageStop, ctx.usageHold?.type, ctx.usageHold?.preflight]), j([true, 'seven_day', KEY]));
  t('own login: nothing is resumed', ctx.report.spawned.length, 0);
}
// With no login for new work at all (REPO_LOGIN null) nothing could start in the try's place, so it
// waits on its own login rather than end.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const { ctx, rec } = limitCtx(state, bf, null);
  await resumeBaseFix(ctx, { wt, why: null, ended: 'exited at the 5-hour usage limit, which lifted', clear: {} });
  t('no repo login: the try is not ended', `${rec.ended.length} ${rec.stops.length}`, '0 0');
  t('no repo login: it waits on its own login, holding nothing', `${ctx.report.paused.length} ${ctx.usageStop} ${rec.logged.length}`, '1 false 1');
}
// DS-1724: a try paused on a login an older desk stored as `fallback` is never resumed there: it ends
// before its preflight, spending none, unless that login is the repo's own subscription.
{
  const subs = { logins: [{ tool: 'claude', name: 'login-5', dir: LOGIN5.dir, stored: 'fallback' }] };
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const ended = 'exited at the 5-hour usage limit, which lifted';
  let { state, wt } = dirs();
  let { ctx, rec } = limitCtx(state, bf, LOGIN3, { subs });
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: {} });
  const outcome = `${ended}, but its session lives on login login-5, which desk used as a Claude fallback and no longer uses, so it ends`;
  t('DS-1724 a try on a retired fallback ends, spending none, with no preflight', j([rec.ended, rec.calls.length]), j([[[outcome, wt, { usage_moved: true }]], 0]));
  t('DS-1724 and the report says the next starts on the login new work starts on', j(ctx.report.advanced), j([`${KEY}: ${outcome}; it spends no try, and the next starts on the login new work starts on`]));
  ({ state, wt } = dirs());
  ({ ctx, rec } = limitCtx(state, bf, LOGIN5, { subs }));
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: {} });
  t('DS-1724 on the repo\'s own subscription it is not ended', `${rec.ended.length} ${rec.calls.length > 0}`, '0 true');
}
// DS-1724: the same try after a write of subscriptions.md (logins migrate, desk-q's Usage, logins
// default, set, remove or fee) stored that row as `unused`: the file keeps the folder in its Retired
// fallbacks table, so the try still never resumes there. A base fix's record names no login, so the
// row's word was all the gate had.
{
  const file = ['| Tool | Name | Folder | Rule |', '|---|---|---|---|',
    `| \`claude\` | \`login-3\` | \`${LOGIN3.dir}\` | \`default\` |`,
    `| \`claude\` | \`login-5\` | \`${LOGIN5.dir}\` | \`fallback\` |`].join('\n');
  const before = parseSubscriptions(file);
  const migrated = migrateSubscriptions(before);
  const text = renderSubscriptions(migrated.logins.filter((l) => l.source === 'file'), before.removed, restOf(before));
  const subs = parseSubscriptions(text);
  t('DS-1724 rewritten: the row is stored unused now', subs.logins.find((l) => l.name === 'login-5')?.stored, 'unused');
  // A second write, with no `fallback` row left to carry it, keeps the mark.
  const again = parseSubscriptions(renderSubscriptions(subs.logins.filter((l) => l.source === 'file'), subs.removed, restOf(subs)));
  t('DS-1724 rewritten twice: the folder is still marked retired', j((again.retired ?? []).map((r) => r.dir)), j([LOGIN5.dir]));
  const bf = { tries: [{ try: 1, head: 'abc123', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
  const ended = 'exited at the 5-hour usage limit, which lifted';
  const { state, wt } = dirs();
  const { ctx, rec } = limitCtx(state, bf, LOGIN3, { subs: again });
  await resumeBaseFix(ctx, { wt, why: null, ended, clear: {} });
  const outcome = `${ended}, but its session lives on login login-5, which desk used as a Claude fallback and no longer uses, so it ends`;
  t('DS-1724 rewritten: the try still ends, spending none, with no preflight', j([rec.ended, rec.calls.length]), j([[[outcome, wt, { usage_moved: true }]], 0]));
  // Made the Claude default since, it is this computer's own subscription again: its mark goes.
  const made = parseSubscriptions(renderSubscriptions(again.logins.map((l) => ({ ...l, stored: l.name === 'login-5' ? 'default' : 'unused' })), again.removed, restOf(again)));
  t('DS-1724 made the default: the retired mark goes', (made.retired ?? []).length, 0);
}
// A merge try whose push landed on origin's base before it paused ends with `landed`, as the base sync's
// end of a try records it, so the next conflict starts its tries afresh.
{
  const { state, wt } = dirs();
  const bf = { tries: [{ try: 2, head: 'abc123', source: 'def456', at: AT, session: 'sid-old' }], running: 'sid-old', port: null };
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
