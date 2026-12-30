// suite: DS-2053 a route no worker can start on is held once, and its tickets stay ready to run
// layer: L1
// covers: desk/bin/route-holds.mjs desk/bin/pass/route-holds-run.mjs desk/bin/pass/start-local.mjs desk/bin/pass/start-login.mjs desk/bin/pass/spawn-loop.mjs desk/bin/pass/start-basefix.mjs desk/bin/needs-you-logins.mjs desk/bin/worker-policy.mjs desk/bin/worker-endpoint.mjs
import { scratch } from './scratch.mjs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The machine's own desk is never read: a repo in a scratch home.
const T = scratch('desk-route-holds-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CODEX_|ANTHROPIC_|CLAUDE_|OPENAI_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: T, DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_CONFIG: join(T, 'config.md') });
writeFileSync(process.env.DESK_CONFIG, '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n');

const { anyHeld, candidateHeld, heldStart, openRoutes, routeWhy } = await import('../desk/bin/pass/route-holds-run.mjs');
const { ROUTE_CHECK_MS, changeRouteHolds, readRouteHolds } = await import('../desk/bin/route-holds.mjs');
const { preflightFailed, resumeKilled, spawnFailed, spawnHandoff } = await import('../desk/bin/pass/start-local.mjs');
const { limitPreflight } = await import('../desk/bin/pass/start-login.mjs');
const { runSteps } = await import('../desk/bin/pass/run-phase.mjs');
const { decideSpawn } = await import('../desk/bin/pass/spawn-loop.mjs');
const { launchOutcome, whyCode } = await import('../desk/bin/pass-decisions.mjs');
const { routeHoldItems } = await import('../desk/bin/needs-you-logins.mjs');
const { launchGate, runWorker } = await import('../desk/bin/worker-endpoint.mjs');
const { HOLD, configuredRoute, holdDetail, policyRefusal, startRefusal } = await import('../desk/bin/worker-policy.mjs');
const { readSubscriptions } = await import('../desk/bin/logins.mjs');
// Unless a case writes its own, the subscriptions file cannot be read: the policy refuses every start, and no
// coding default reads as changed since the pass began.
const TABLE = '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n';
const unreadable = () => writeFileSync(process.env.DESK_SUBSCRIPTIONS, `${TABLE}| no-such-tool | x | /x | default |\n`);
unreadable();

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const MODEL = 'opencode-go/kimi-k3.1-pro';
const GO = { label: '#1 Go Plus', key_file: '/keys/plus.key', model: MODEL };
const GO_ENV = { AUTOPILOT_MODEL: MODEL, AUTOPILOT_GO_KEY: GO.key_file };
const GO_PICK = { login: { name: 'own' }, go: GO, vars: GO_ENV, row: 'login=null', line: ' on #1 Go Plus' };
const REFUSED = `${HOLD}; it asked for ${MODEL} with the key file ${GO.key_file}`;
const PRE = { failure: `FAIL: ${REFUSED}\npreflight cost unknown`, cost: { usd: null, turns: null, skipped: false }, limit: false };
const same = async () => ({ reason: REFUSED });
const passes = async () => null;

let n = 0;
const newRepo = () => { const state = join(T, `repo-${++n}`); mkdirSync(state, { recursive: true }); return state; };
// A pass of batch `batch` (null: the standing one) of the repo whose state folder is `repo`.
function pass(repo, tickets, { batch = null, mode = null, check = same, ...extra } = {}) {
  const state = batch ? join(repo, 'batches', batch) : repo;
  mkdirSync(state, { recursive: true });
  const rec = { q: [], failed: [], checks: 0, waits: [], spawns: [], outages: 0, preflights: 0 };
  const q = { tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) };
  const ctx = {
    state, dry: false, bin: '/release/bin', main: T, inherits: false, DEFAULT_BRANCH: 'main', GH_REPO: 'acme/widgets', health: {},
    ownLogin: { name: 'own', dir: join(T, '.claude'), configDir: null }, repoSub: { go: { dir: GO.key_file, model: MODEL } },
    E: { configValue: (id) => (id === 'route-hold' ? mode : null), ticketKind: () => ({ kind: 'jira' }), uuid: () => 'sid-new', rotateRound: () => {} },
    models: { standard: 'sonnet', high: 'opus' }, tierFor: () => 'high', startModel: (x, base) => base, textModel: () => null,
    report: { parked: [], spawned: [], stalled: [], recovered: [], paused: [] },
    queue: () => q, q: (...a) => { rec.q.push(a); return true; },
    routeCheck: async (...a) => { rec.checks += 1; return check(...a); },
    routeWhy: (key, env) => routeWhy(ctx, key, env),
    markFailed: (key) => rec.failed.push(key), envOutage: () => { rec.outages += 1; return false; }, logPreflight: () => 0,
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    loginDirOf: () => null, checkLogin: () => ({ state: 'signed in' }), processRows: () => [], recordUnlessTalk: (key, wt, record) => record(), memHeld: () => null, freePort: async () => 3300, fixStarted: () => [],
    recordRunning: (key, pairs) => { (ctx.ranWith ??= {})[key] = pairs; return true; },
    spawnRefusal: (out) => (/\[spawn\] ticket=/.test(out) ? null : `spawn refused — ${out}`), leaseToWorker: () => {}, actedOn: () => {},
    runningKeys: new Set(), reviewKeys: new Set(), handoffMemHeld: new Map(), RESUME: { limit: 2 }, resumeRefusal: () => null, rebootReady: () => ({ why: null }), conflictHandle: null,
    ownedBrief: () => '', reviewRun: () => null, baselineBrief: () => '', triageBrief: () => '', handoffPr: () => null, competingFor: () => ({ theirs: [], own: [] }),
    handoffStart: (x) => ({ stage: String(x.handoff_stage), refused: null }), preflightStart: () => { rec.preflights += 1; return PRE; }, heldBy: () => {},
    shOut: (cmd, args) => { rec.spawns.push(args.at(2)); return { ok: false, out: PRE.failure }; },
    ...extra,
  };
  return { ctx, rec, q };
}
// The repo's named batches, as batches.mjs listBatches finds them: a hold keeps a ticket of no other.
for (const b of ['DS-900', 'DS-901']) {
  const dir = join(process.env.DESK_HOME, 'repos', 'acme__widgets', 'batches', b);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'queue.json'), '{"version":1,"tickets":{}}');
}
const row = (key, more = {}) => ({ key, state: 'triaged', branch: `feat/${key}`, ...more });
const age = (repo, ms) => changeRouteHolds(repo, (all) => { for (const h of Object.values(all)) h.checked_at = new Date(Date.parse(h.checked_at) - ms).toISOString(); });
const only = (repo) => Object.values(readRouteHolds(repo))[0];
const items = (repo, passes_) => routeHoldItems(passes_.map(({ ctx, q }) => ({ slug: 'acme__widgets', batch: ctx.state === repo ? null : ctx.state.split('/').at(-1), stateDir: ctx.state, q })));

// AC1, AC2, AC3: a first start and a hand-off refused, and a third ticket in another batch.
const repo = newRepo();
const wt = join(T, 'wt');
mkdirSync(wt, { recursive: true });
const a = pass(repo, [row('DS-1'), row('DS-2', { handoff: 'pending', handoff_stage: '4b', worktree: wt })]);
t('AC1 a first start whose route refuses is held, the ticket untouched and no outage asked about',
  [await preflightFailed(a.ctx, 'DS-1', PRE, { later: false, env: GO_ENV, pick: GO_PICK }), a.rec.failed, a.rec.q, a.ctx.report.parked, a.rec.outages, a.rec.checks], ['route_held', [], [], [], 0, 1]);
mkdirSync(join(repo, 'handoffs'), { recursive: true });
writeFileSync(join(repo, 'handoffs', 'DS-2.json'), JSON.stringify({ ticket: 'DS-2', criteria: ['AC1: it works'] }));
t('AC3 a hand-off to the held route starts no preflight and makes no check, its handoff kept',
  [await spawnHandoff(a.ctx, a.q.tickets['DS-2'], GO_PICK), a.rec.q, a.rec.preflights, a.rec.checks, Object.keys(a.ctx.routeWaits)], ['route_held', [], 0, 1, ['DS-1', 'DS-2']]);
const b = pass(repo, [row('DS-3')], { batch: 'DS-900' });
t('AC3 nor does a start in another batch, before it takes a slot or sets up a worktree',
  [anyHeld(b.ctx), /^its route is held: #1 Go Plus can start no worker \(/.test(candidateHeld(b.ctx, b.q.tickets['DS-3'], GO_PICK)), b.rec.checks], [true, true, 0]);
const listed = items(repo, [b, a]);
t('AC2 one item names the route, the reason, and each ticket with its batch',
  [listed.length, listed[0]?.r.batch, listed[0]?.item.need.startsWith(`#1 Go Plus can start no worker: ${REFUSED}. DS-1 (the standing batch), DS-2 (the standing batch) and DS-3 (batch DS-900) wait for it`)], [1, null, true]);
{
  const own = pass(newRepo(), [row('DS-2', { handoff: 'pending', handoff_stage: '4b', worktree: wt })]);
  mkdirSync(join(own.ctx.state, 'handoffs'), { recursive: true });
  writeFileSync(join(own.ctx.state, 'handoffs', 'DS-2.json'), JSON.stringify({ ticket: 'DS-2', criteria: ['AC1: it works'] }));
  t('AC1 a hand-off refused at its own preflight is held too, not parked', [await spawnHandoff(own.ctx, own.q.tickets['DS-2'], GO_PICK), own.rec.q, own.rec.failed, own.rec.preflights, own.rec.checks], ['route_held', [], [], 1, 1]);
}

// AC1: refused at the spawn itself, after its row was recorded running: every field goes back.
{
  const tk = row('DS-4', { last_round: { stage: '5', at: 'x' }, port: null, session_id: 'sid-old', fix: { try: 1, started: null } });
  const wrote = ['session_id=sid-new', 'stage=0/9', 'last_round=null', 'port=3300', 'fix.started=now'];
  for (const [what, stage, rest] of [['resumed at a stage', '5', ['last_round={"stage":"5","at":"x"}']], ['from Stage 0, whose old round was moved aside', null, []]]) {
    const p = pass(newRepo(), [tk]);
    // Another ticket's start, recorded running while this one's spawn was under way (pass/start-lane.mjs).
    p.ctx.ranWith = { 'DS-4': wrote, 'DS-5': ['session_id=sid-other', 'handoff=null'] };
    const how = await spawnFailed(p.ctx, tk, `spawn refused — FAIL: ${REFUSED}`, { later: true, stage, tried: true, env: GO_ENV, pick: GO_PICK });
    const [cmd, key, ...set] = p.rec.q[0];
    t(`AC1 a start refused at its spawn goes back as it was, ${what}`, [how, p.rec.q.length, cmd, key, set, p.rec.failed],
      ['route_held', 1, 'set', 'DS-4', ['state=triaged', 'session_id=sid-old', 'stage=null', ...rest, 'port=null', 'fix.started=null', 'progress_at=null', 'progress_sha=null', 'output_at=null', 'running_at=null'], []]);
  }
}

// AC3, AC4: checked once an interval whichever batch's pass comes, and let go once the check passes.
await openRoutes(a.ctx);
t('AC3 a pass inside the interval checks nothing', a.rec.checks, 1);
age(repo, ROUTE_CHECK_MS);
await openRoutes(b.ctx);
await openRoutes(a.ctx);
t('AC3 past it, one pass checks and the next, in another batch, does not', [b.rec.checks, a.rec.checks, Object.keys(readRouteHolds(repo)).length], [1, 1, 1]);
age(repo, ROUTE_CHECK_MS);
const none = pass(repo, [row('DS-5')], { batch: 'DS-901', check: passes });
await openRoutes(none.ctx);
t('AC4 a batch with no ticket on the route leaves its check to one that has', [none.rec.checks, Object.keys(readRouteHolds(repo)).length], [0, 1]);
const c =pass(repo, Object.values(a.q.tickets), { check: passes });
await openRoutes(c.ctx);
t('AC4 the check passes: the tickets can start and the item is gone', [c.rec.checks, anyHeld(c.ctx), candidateHeld(c.ctx, c.q.tickets['DS-1'], GO_PICK), items(repo, [c]).length, c.ctx.report.recovered.length], [1, false, null, 0, 1]);

// AC5: the coding subscription changes.
{
  const at = newRepo();
  const tied = row('DS-11', { resume: 'usage', model: MODEL, login: { go: GO }, session_id: 'sid', worktree: wt });
  const p = pass(at, [row('DS-10'), tied]);
  await preflightFailed(p.ctx, 'DS-10', PRE, { later: false, env: GO_ENV, pick: GO_PICK });
  const moved = pass(at, [row('DS-10'), tied], { repoSub: { login: { name: 'work', dir: '/logins/work' } } });
  await openRoutes(moved.ctx);
  const pick = { login: { name: 'work' }, vars: { AUTOPILOT_LOGIN_DIR: '/logins/work' } };
  t('AC5 a free ticket starts on the new route, and one tied to the old route waits for it',
    [candidateHeld(moved.ctx, row('DS-10'), pick), /^its route is held: #1 Go Plus/.test(candidateHeld(moved.ctx, tied, null))], [null, true]);
  t('AC5 and the item names only the one that waits', Object.keys(only(at).tickets), ['DS-11']);
}
// A session resumed on the route its repo has left, refused with no hold yet, is held rather than parked.
{
  const tied = row('DS-12', { resume: 'usage', resume_why: 'x', model: 'opus', session_id: 'sid', worktree: wt, resumes: 0 });
  const p = pass(newRepo(), [tied], { check: async () => ({ reason: HOLD }), shOut: () => ({ ok: false, out: `FAIL: ${HOLD}` }) });
  t('AC5 a resume the route refuses keeps its resume', [await resumeKilled(p.ctx, tied), p.rec.q, p.rec.failed, only(p.ctx.state).vendor], ['route_held', [], [], 'claude']);
}

// AC6: the route's check passes, or refuses for another reason, or finds a usage limit.
for (const [what, check] of [['passes', passes], ['refuses for another reason', async () => ({ reason: 'config §3 opencode-go names no model' })], ['meets a usage limit', async () => ({ reason: REFUSED, limit: true })], ['cannot be made', async () => { throw new Error('x'); }]]) {
  const p = pass(newRepo(), [row('DS-20')], { check });
  const how = [await preflightFailed(p.ctx, 'DS-20', PRE, { later: false, env: GO_ENV, pick: GO_PICK }), await preflightFailed(p.ctx, 'DS-20', PRE, { later: true, env: GO_ENV, pick: GO_PICK })];
  t(`AC6 a start refused where the route's check ${what} is the ticket's own, as before`, [how, p.rec.failed, p.ctx.report.parked.length, anyHeld(p.ctx)], [['preflight_failed', 'preflight_failed'], ['DS-20'], 1, false]);
}
{
  const p = pass(newRepo(), [row('DS-21')]);
  for (const out of ['  W_IN   BLOCKED  FAIL (wanted OK)', `FAIL: worker-endpoint: refusing to start DS-21 on ${MODEL}: usage_limit_reached: #1 Go Plus is full`]) await preflightFailed(p.ctx, 'DS-21', { ...PRE, failure: out }, { later: false, env: GO_ENV, pick: GO_PICK });
  t('AC6 a failed check of the ticket\'s own, or a usage limit, asks nothing of the route', [p.rec.checks, p.rec.failed.length, anyHeld(p.ctx)], [0, 2, false]);
}

// AC7: nothing starts on the refused route, on it or in place of it.
{
  const at = newRepo();
  const p = pass(at, [row('DS-30')]);
  await heldStart(p.ctx, 'DS-30', PRE.failure, GO_ENV, { on: GO_PICK });
  let ran = 0;
  const r = limitPreflight(p.ctx, 'DS-30', GO_PICK, () => { ran += 1; return PRE; });
  t('AC7 a held route\'s start runs no preflight, on the same pick', [ran, r.route, r.pick === GO_PICK], [0, true, true]);
  const acts = [];
  const answers = { 'file-budget': false, 'fix-try-stale': false, shipped: null, fresh: true, placement: null, 'rows-needed': null, busy: null, 'lock-queue': false, 'claim-upload': { ok: true, up: null }, 'read-repos': [], login: GO_PICK };
  const handlers = Object.fromEntries(['set', 'report', 'place', 'take-slot', 'setup', 'skip', 'start', 'route-held', ...Object.keys(answers)].map((type) => [type, (x) => { acts.push(type); return type === 'route-held' ? candidateHeld(p.ctx, row('DS-30'), x.pick) : answers[type]; }]));
  const snap = { t: row('DS-30'), at: '2026-12-27T10:00:00.000Z', dry: false, stop: false, attempts: 0, slots: 2, cloudAttempts: 0, cloudSlots: 0, rerun: false, resume: false, handoff: false, routesHeld: anyHeld(p.ctx) };
  const verdict = runSteps({ name: 'spawn loop', snapshot: () => snap, decide: decideSpawn, handlers, report: { failed: [] } }).at(-1);
  t('AC7 the spawn loop skips it with no slot taken and nothing set up', [verdict.type, whyCode(verdict.why), acts.filter((x) => ['take-slot', 'setup', 'place', 'start'].includes(x))], ['skip', { reason: 'route-hold' }, []]);
  t('AC7 and records a start its route held as held', launchOutcome('route_held'), { verdict: 'held', reason: 'route-hold' });
}
// A Claude login refused for one model is held for that model alone.
{
  const p = pass(newRepo(), [row('DS-31')], { check: async () => ({ reason: `${HOLD}; Worker models names worker="gpt-x"` }) });
  await heldStart(p.ctx, 'DS-31', `FAIL: ${HOLD}; Worker models names worker="gpt-x"`, { AUTOPILOT_MODEL: 'gpt-x' }, { on: { login: { name: 'own' } } });
  t('AC7 another model on that login still starts', [!!routeWhy(p.ctx, 'DS-31', { AUTOPILOT_MODEL: 'gpt-x' }), routeWhy(p.ctx, 'DS-31', { AUTOPILOT_MODEL: 'opus' })], [true, null]);
  p.ctx.models = { high: 'gpt-x', text: 'opus' };
  const own = { login: { name: 'own' }, vars: {} };
  t('AC7 before its slot, a first start is held for its tier\'s model and a Stage 7 hand-off is not', [!!candidateHeld(p.ctx, row('DS-33'), own), candidateHeld(p.ctx, row('DS-32', { handoff: 'pending', handoff_stage: '7' }), own)], [true, null]);
  const ran = (model) => { let k = 0; limitPreflight(p.ctx, 'DS-32', own, () => { k += 1; return PRE; }, model); return k; };
  t('AC3 the last gate asks on the model the start takes', [ran('gpt-x'), ran('opus')], [0, 1]);
}

// AC8: the switch.
for (const [mode, checks, logged] of [['report', 1, ['would_hold']], ['off', 0, []]]) {
  const at = newRepo();
  const p = pass(at, [row('DS-40')], { mode });
  const how = await preflightFailed(p.ctx, 'DS-40', PRE, { later: false, env: GO_ENV, pick: GO_PICK });
  const log = existsSync(join(at, 'route-holds.jsonl')) ? readFileSync(join(at, 'route-holds.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  t(`AC8 at ${mode} the start fails as before`, [how, p.rec.failed, p.rec.checks, Object.keys(readRouteHolds(at)).length, log.map((l) => l.kind)], ['preflight_failed', ['DS-40'], checks, 0, logged]);
}
{
  const at = newRepo();
  await heldStart(pass(at, [row('DS-41')]).ctx, 'DS-41', PRE.failure, GO_ENV, { on: GO_PICK });
  const off = pass(at, [row('DS-41')], { mode: 'off' });
  await openRoutes(off.ctx);
  t('AC8 a hold made before it was turned off is let go', [Object.keys(readRouteHolds(at)).length, off.rec.checks], [0, 0]);
}

// The check itself, on this scratch repo, whose coding subscription is no Go one: what the start says and what
// the check finds are one reason.
{
  const p = pass(newRepo(), [row('DS-50')], { routeCheck: undefined });
  const why = policyRefusal({ ...process.env, ...GO_ENV });
  const out = `FAIL: ${why}`;
  t('AC1 the real check refuses a route the repo is not on for the reason its start gave', [why.startsWith(`${HOLD}; it asked for an unlisted subscription for ${MODEL} with the key file ${GO.key_file}; expected `), startRefusal(out), await heldStart(p.ctx, 'DS-50', out, GO_ENV, { on: GO_PICK }), only(p.ctx.state).reason], [true, why, true, why]);
  // With no subscriptions file, the repo is on this computer's own Claude login.
  rmSync(process.env.DESK_SUBSCRIPTIONS);
  const claude = pass(newRepo(), [row('DS-51')], { routeCheck: undefined });
  const opus = { AUTOPILOT_MODEL: 'opus' };
  t('AC6 and passes the login the repo is on', await heldStart(claude.ctx, 'DS-51', `FAIL: ${HOLD}${holdDetail({ ...process.env, ...opus }, configuredRoute(), 'DS-51')}`, opus, { on: { login: { name: 'own' } } }), false);
  // A review setting's hold, in a repo that does not send reviews to Codex: no start asks that check, so nor does this.
  const at = newRepo();
  const asked = [];
  const review = pass(at, [row('DS-53')], { routeCheck: undefined, shOut: (cmd, args) => { asked.push(args); return { ok: false, out: '  CODEXCAT FAIL     (x)' }; } });
  const then = '2026-12-27T00:00:00.000Z';
  changeRouteHolds(at, (all) => { all.r = { vendor: 'claude', dir: join(T, '.claude'), model: null, worker_model: 'opus', label: 'Claude own', reason: 'x', review: 'CODEXCAT', since: then, checked_at: then, tickets: { 'DS-53': { batch: null } } }; });
  await openRoutes(review.ctx);
  t('AC4 a review check no start makes holds nothing', [asked, Object.keys(readRouteHolds(at))], [[], []]);
  const gate = await launchGate({ model: MODEL, keyFile: '/keys/none.key' });
  const said = [];
  const { error } = console;
  console.error = (l) => said.push(l);
  try { await runWorker({ ticket: 'DS-52', session: 's', model: MODEL, configDir: join(T, 'cfg'), command: 'false', keyFile: '/keys/none.key' }); } finally { console.error = error; }
  t('a run says the reason the check reads', said, [`worker-endpoint: refusing to start DS-52 on ${MODEL}: ${gate.why}`]);
  unreadable();
}

// The person changes the model a hold is of: its tickets, free to start on the new one, leave the hold.
for (const [what, env, before, after] of [
  ['Worker models row', { AUTOPILOT_MODEL: 'gpt-x' }, { repoSub: { login: { dir: join(T, '.claude') } }, models: { high: 'gpt-x' } }, { repoSub: { login: { dir: join(T, '.claude') } }, models: { high: 'opus' } }],
  ['Go subscription\'s model', GO_ENV, {}, { repoSub: { go: { dir: GO.key_file, model: 'opencode-go/kimi-k4' } } }],
]) {
  const at = newRepo();
  const reason = `${HOLD}; Worker models names worker="gpt-x"`;
  const p = pass(at, [row('DS-70')], { check: async () => ({ reason }), ...before });
  await heldStart(p.ctx, 'DS-70', `FAIL: ${reason}`, env, { on: GO_PICK });
  await openRoutes(p.ctx);
  const named = Object.keys(only(at).tickets);
  const moved = pass(at, [row('DS-70')], after);
  await openRoutes(moved.ctx);
  t(`AC4 a change to the ${what} takes the ticket off the hold and its item away`, [named, Object.keys(only(at).tickets), items(at, [moved]).length], [['DS-70'], [], 0]);
}
// DS-2051: the coding default changes. A hand-off stays on the subscription it started on, so it keeps its place
// on that route's hold, and a first start leaves it. A start refused only for that change makes no hold.
{
  const at = newRepo();
  const tickets = [row('DS-90'), row('DS-91', { handoff: 'pending', handoff_stage: '4b', login: { name: 'old', config_dir: '/logins/old' } })];
  const p = pass(at, tickets);
  for (const x of tickets) await heldStart(p.ctx, x.key, PRE.failure, { AUTOPILOT_LOGIN_DIR: '/logins/old', AUTOPILOT_MODEL: 'opus' }, { on: { login: { name: 'old' } } });
  t('DS-2051 both wait for the login the repo coded on', Object.keys(only(at).tickets), ['DS-90', 'DS-91']);
  writeFileSync(process.env.DESK_SUBSCRIPTIONS, `${TABLE}| claude | work | /logins/work | default |\n| claude | old | /logins/old | unused |\n`);
  const moved = pass(at, tickets, { repoSub: { login: { tool: 'claude', name: 'work', dir: '/logins/work' } }, subs: readSubscriptions(process.env.DESK_SUBSCRIPTIONS) });
  await openRoutes(moved.ctx);
  t('DS-2051 a hand-off stays named on the hold of the route it started on', Object.keys(only(at).tickets), ['DS-91']);
  const old = { repoSub: { go: { tool: 'opencode-go', dir: GO.key_file, model: MODEL } } };
  const first = pass(newRepo(), [row('DS-92')], old);
  t('DS-2051 a start refused as the default changed is left as it was, its old route not held',
    [await preflightFailed(first.ctx, 'DS-92', PRE, { later: false, env: GO_ENV, pick: GO_PICK }), first.rec.q, first.rec.failed, first.rec.checks, anyHeld(first.ctx)], ['not_recorded', [], [], 0, false]);
  const tk = row('DS-93', { session_id: 'sid-old', last_round: { stage: '5', at: 'x' }, fix: { try: 1, started: null } });
  const spawned = pass(newRepo(), [tk], old);
  spawned.ctx.ranWith = { 'DS-93': ['session_id=sid-new', 'last_round=null', 'fix.started=now'] };
  t('DS-2051 nor one refused so at its spawn, its row put back and its try unspent',
    [await spawnFailed(spawned.ctx, tk, `spawn refused — FAIL: ${REFUSED}`, { later: true, stage: null, tried: true, env: GO_ENV, pick: GO_PICK }), spawned.rec.q.length, spawned.rec.q[0].slice(2, 5), spawned.rec.failed, anyHeld(spawned.ctx)],
    ['not_recorded', 1, ['state=triaged', 'session_id=sid-old', 'fix.started=null'], [], false]);
  unreadable();
}
// A blind audit or shadow review, in no queue's tickets, is named on the hold it waits for until its next check.
{
  const at = newRepo();
  const p = pass(at, []);
  await heldStart(p.ctx, 'audit.DS-80', PRE.failure, GO_ENV, { on: GO_PICK });
  await openRoutes(p.ctx);
  t('AC2 a review waiting alone is named in the item', [items(at, [p]).length, items(at, [p])[0]?.item.need.includes('audit.DS-80 (the standing batch) waits for it')], [1, true]);
  age(at, ROUTE_CHECK_MS);
  await openRoutes(p.ctx);
  t('AC3 and its route is checked when due, the review named again only if it still waits', [p.rec.checks, Object.keys(only(at).tickets)], [2, []]);
}
// On a repo that codes on Codex, the policy lets one ticket's approved checkpoint onto a Claude login it
// refuses every other session: a hold the others make never holds that ticket.
{
  const dir = join(T, '.claude');
  writeFileSync(process.env.DESK_CONFIG, `${readFileSync(process.env.DESK_CONFIG, 'utf8')}\n## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | \`owner\` |\n`);
  writeFileSync(process.env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | own | ${dir} | default |\n| codex | cx | ${join(T, 'cx')} | default |\n\n## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| acme__widgets | codex cx | - |\n`);
  const HOUR = 3_600_000;
  const when = (ms) => new Date(Date.now() + ms).toISOString();
  const tied = row('DS-60', { resume: 'usage', model: 'opus', session_id: 'sid', worktree: wt });
  const approved = row('DS-61', { session_id: 'sid-old', checkpoint: { session: 'sid-old', approved: { by: 'owner', to: 'own', at: when(-HOUR), expires_at: when(HOUR) } } });
  process.env.DESK_QUEUE = join(T, 'codex-queue.json');
  writeFileSync(process.env.DESK_QUEUE, JSON.stringify({ version: 1, tickets: { 'DS-60': tied, 'DS-61': approved } }));
  const own = { login: { name: 'own' }, vars: { AUTOPILOT_LOGIN_DIR: dir } };
  const at = newRepo();
  const p = pass(at, [tied, approved], { routeCheck: undefined, repoSub: { codex: { dir: join(T, 'cx') } } });
  const why = policyRefusal({ ...process.env, AUTOPILOT_MODEL: 'opus', ...own.vars, AUTOPILOT_RESUME: 'x' }, 'DS-60');
  t('AC3 a refused resume holds its login, and the approved ticket after it still starts there',
    [await heldStart(p.ctx, 'DS-60', `FAIL: ${why}`, { AUTOPILOT_MODEL: 'opus', ...own.vars }, { on: own }), !!candidateHeld(p.ctx, tied, own), candidateHeld(p.ctx, approved, own)], [true, true, null]);
  changeRouteHolds(at, (all) => { for (const h of Object.values(all)) h.tickets['DS-61'] = { batch: null }; });
  age(at, ROUTE_CHECK_MS);
  await openRoutes(p.ctx);
  t('AC3 and a check that ticket would pass does not lift the hold from the others', [Object.keys(readRouteHolds(at)).length, !!candidateHeld(p.ctx, tied, own)], [1, true]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
