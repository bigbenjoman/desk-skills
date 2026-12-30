// suite: router trial in the pass (review repairs on the approved route, their controls, stops, give-backs, outcomes, progress)
// layer: L2
// covers: desk/bin/router-codex.mjs desk/bin/pass/router-trial-run.mjs desk/bin/model-router-pilot.mjs desk/bin/worker-cost.mjs desk/bin/launched-model.mjs desk/bin/phase0-report.mjs
// Synthetic approvals only, signed by a key made here. No worker is started: a session is the log it would have left.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'desk', 'bin');
const dir = scratch('rtrial-');
process.env.DESK_USAGE_DIR = join(dir, 'usage');
process.env.DESK_MERGE_LOG = join(dir, 'merges.jsonl');
const TR = await import(join(BIN, 'pass', 'router-trial-run.mjs'));
const { startLane } = await import(join(BIN, 'pass', 'start-lane.mjs'));
const { LIVE_ADAPTER, pilotReport, pilotStart, replayPilot, trialProgress } = await import(join(BIN, 'model-router-pilot.mjs'));
const { approvalPath, ledgerState, readLedger } = await import(join(BIN, 'model-router-paid.mjs'));
const { planDigest, renderPilot } = await import(join(BIN, 'model-router-report.mjs'));
const { checkPolicy } = await import(join(BIN, 'model-router.mjs'));
const { effortProof, modelStep } = await import(join(BIN, 'launched-model.mjs'));
const { spawnLine } = await import(join(BIN, 'phase0-report.mjs'));
const { stable } = await import(join(BIN, 'desk-ci.mjs'));
const { readReport, writeReport } = await import(join(BIN, 'router-codex.mjs'));
const { routerBegin, routerHeld, routerOffer, routerPreflight } = await import(join(BIN, 'pass', 'router-live-run.mjs'));
const { approveLive } = await import(join(BIN, 'model-router-live.mjs'));

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const FX = JSON.parse(readFileSync(join(HERE, 'fixtures', 'model-router-pilot.json'), 'utf8'));
const ROUTE = FX.plan.route, SONNET = 'claude-sonnet-5-6', OPUS = 'claude-opus-5-5', REPO = FX.plan.repo;
const START = Date.parse('2026-12-21T12:00:00.000Z'), MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const owner = generateKeyPairSync('ed25519');
const put = (file, v) => writeFileSync(file, JSON.stringify(v, null, 2));
const repair = (at, more = {}) => ({ kind: 'review', try: 1, of: 2, pr: 7, at: iso(at), ...more });

let n = 0;
// A trial of its own over a made-up queue: AC-1 to AC-3 the pilots, AC-11 to AC-13 their controls, AC-9 in no plan.
function trial({ plan: planOver = {}, approval = {} } = {}) {
  const out = join(dir, `trial-${++n}`), state = `${out}-state`, at = { now: START };
  for (const d of [out, join(state, 'logs'), join(state, 'workers')]) mkdirSync(d, { recursive: true });
  const body = { ...FX.plan, activity: 'repairs', ...planOver }, plan = { ...body, digest: planDigest(body) };
  put(join(out, 'plan.json'), plan);
  put(join(out, 'approvers.json'), { [FX.approval.approved_by]: owner.publicKey.export({ type: 'spki', format: 'pem' }) });
  const approve = (over = {}) => {
    const a = { ...FX.approval, activity: plan.activity, adapter: LIVE_ADAPTER, plan_digest: plan.digest, ...over };
    put(approvalPath(out), { ...a, signature: sign(null, Buffer.from(stable(a)), owner.privateKey).toString('base64') });
  };
  if (approval) approve(approval);
  const keys = [...plan.cases.flatMap((c) => [c.ticket, c.control]), 'AC-9'];
  const Q = { version: 1, tickets: Object.fromEntries(keys.map((key) => [key, { key, state: 'triaged', added_at: iso(START - 600 * MIN), session_id: null, resume: null, fix: repair(START - 10 * MIN), fix_tries: [repair(START - 10 * MIN)] }])) };
  const heads = Object.fromEntries(plan.cases.map((c) => [c.ticket, c.head])), moved = new Set(), ended = [];
  const report = { advanced: [], recovered: [], failed: [], waits: [], say: (cause, line) => report.waits.push(line) };
  const ctx = { state, dry: false, GH_REPO: 'acme/app', queue: () => Q, report, pilotOut: out, processRows: () => [], endProcs: (target) => { ended.push(target); return { ended: [], left: [] }; },
    q: (_set, key, ...pairs) => { for (const p of pairs) { const i = p.indexOf('='), v = p.slice(i + 1); Q.tickets[key][p.slice(0, i)] = v === 'null' ? null : v; } },
    pilotOpts: { repo: REPO, revision: FX.approval.repo_revision, now: () => at.now, policy: checkPolicy({ ...FX.policy, activities: { repairs: { routes: [ROUTE] } } }), standing: () => ({ allowance: 'ok' }),
      facts: (k) => ({ head: heads[k] ?? null, moved: moved.has(k), sensitivity: 'ordinary', authors: ['claude'] }) } };
  // The log session `sid` of `key` left: its start, the model it named, what it said last and its cost.
  const log = (key, sid, { model = SONNET, effort = 'high', said = 'AUTOPILOT_DONE: pr=7 jira=none', usd = 1, ms = 30 * MIN, round = 0, from = at.now, more = [] } = {}) => writeFileSync(join(state, 'logs', `${key}.log${round ? `.round${round}` : ''}`), [
    { type: 'desk_spawn', session: sid, stage: 'task', model: 'default', effort, at: iso(from) }, ...(model ? [{ type: 'system', subtype: 'init', session_id: sid, model }] : []), ...more,
    ...(said ? [{ type: 'assistant', session_id: sid, message: { content: [{ type: 'text', text: said }] } }] : []),
    ...(usd == null ? [] : [{ type: 'result', session_id: sid, duration_ms: ms, total_cost_usd: usd, modelUsage: { [model]: { inputTokens: 10, outputTokens: 10 } } }])].map((d) => JSON.stringify(d)).join('\n'));
  const tk = (key) => Q.tickets[key];
  // The preflight of `offer`: `answers` is what each it makes says, one that passed at no cost where none is left.
  //   -> the model each was asked for, the one answered last, and the budget its worker got
  const preflight = async (key, offer, { sid = `s-${key}`, vars = {}, answers = [] } = {}) => {
    const asked = [];
    let env = null;
    const pre = await TR.trialPreflight(ctx, tk(key), offer, { sid, base: 'opus' }, async (v, own) => {
      asked.push(own.AUTOPILOT_MODEL ?? null);
      const { model, during, ...a } = answers.shift() ?? {};
      during?.();
      env = { ...v, ...own, ...(model ? { AUTOPILOT_MODEL: model } : {}) };
      return { failure: null, limit: false, cost: { usd: null, turns: null, skipped: true }, ...a };
    }, () => env)(vars);
    return { asked, pre, budget: env.AUTOPILOT_BUDGET_USD ?? null, env };
  };
  // One start as pass.mjs makes it: the offer, its preflight, its running record, and a control's line once it runs.
  const start = async (key, sid = `s-${key}`) => {
    const offer = TR.trialOffer(ctx, tk(key));
    if (!offer?.arm) return offer;
    await preflight(key, offer, { sid });
    if (!offer.arm || !TR.trialBegin(ctx, tk(key), offer)) return offer;
    Object.assign(tk(key), { state: 'running', session_id: sid });
    TR.trialStarted(ctx, tk(key), offer, { sid, model: offer.model ?? 'opus', at: iso(at.now) });
    return offer;
  };
  const end = (key, how = {}) => { log(key, tk(key).session_id, how); tk(key).state = 'done'; };
  return { out, plan, state, at, Q, ctx, tk, heads, moved, ended, report, approve, log, preflight, start, end, settle: () => TR.settleTrial(ctx), ledger: () => readLedger(out),
    offer: (key) => TR.trialOffer(ctx, tk(key)), kinds: () => readLedger(out).map((r) => r.kind), last: () => readLedger(out).filter((r) => r.kind === 'attempt').at(-1)?.record,
    opts: { ...ctx.pilotOpts, out }, spend: () => ledgerState(readLedger(out)).total };
}
const REVOKED = { revoked_at: '2026-12-21T11:00:00.000Z' };
// A finished report kept in pilot folder `out`, a Claude-only trial's that did not pass unless `plan` or `verdict` says otherwise.
const keepReport = (out, { verdict = 'blocked', ...plan } = {}) => writeReport(out, { verdict, plan: { digest: 'c'.repeat(16), route: ROUTE, control_route: FX.plan.control_route, ...plan } }, { stamp: 'made up', now: START });

// ---- AC1, AC2: what starts on the trial -------------------------------------------------------------------
{
  const p = trial();
  const a = await p.start('AC-1');
  t('AC1 an approved review repair starts on the plan\'s model and effort', a.env, { AUTOPILOT_ROUTER_TRIAL: 'pilot', AUTOPILOT_MODEL: SONNET, AUTOPILOT_EFFORT: 'high' });
  t('AC1 and is a trial attempt: its reservation, then the session it is started as, then what its preflight cost', p.ledger().map((r) => [r.kind, r.attempt_id, r.session ?? r.usd]), [['reserve', 'AC-1.pilot.1.build', 4], ['launch', 'AC-1.pilot.1.build', 's-AC-1'], ['preflight', 'AC-1.pilot.1.build', 0]]);
  t('AC1 the pass\'s line names it', TR.trialLine(a), ' (router trial attempt AC-1.pilot.1.build)');
  const b = await p.start('AC-11');
  const usual = ROUTE.replace(':high', ':default'), plain = trial({ plan: { route: usual, control_route: FX.plan.control_route.replace(':high', ':default') } });
  plain.ctx.pilotOpts.policy = checkPolicy({ ...FX.policy, candidates: [...FX.policy.candidates, { ...FX.policy.candidates[1], effort: 'default' }], activities: { repairs: { routes: [usual] } } });
  t('AC1 AC2 a plan at the default effort sets that, never leaving it to the repo\'s row or a lever', ['AC-1', 'AC-11'].map((k) => plain.offer(k).env?.AUTOPILOT_EFFORT), ['default', 'default']);
  const codex = trial({ plan: { control_route: 'codex/gpt-6.1-sol@codex:medium' } });
  keepReport(codex.out);
  t('AC2 a control on a route the pass cannot launch starts as usual', [codex.offer('AC-11').arm, /on Claude alone/.test(codex.offer('AC-11').why)], [null, true]);
  t('AC2 its control sets no model of the trial\'s but its route\'s effort, and is recorded with its pair', [b.arm, b.env, p.ledger().at(-1)], ['control', { AUTOPILOT_ROUTER_TRIAL: 'control', AUTOPILOT_EFFORT: 'high' },
    { kind: 'control', plan_digest: p.plan.digest, ticket: 'AC-11', pair: 'AC-1', session: 's-AC-11', model: 'opus', effort: 'high', ready_at: iso(START - 10 * MIN), at: iso(START) }]);
  t('AC2 a resume of its session keeps its effort, and another\'s sets none', ['AC-11', 'AC-1', 'AC-9'].map((k) => TR.trialResumed(p.ctx, p.tk(k))), [b.env, {}, {}]);
  p.tk('AC-11').state = 'triaged';
  t('AC2 the same repair started again is still the control', p.offer('AC-11').env, b.env);
  p.tk('AC-11').fix = repair(START + MIN);
  t('AC2 a control is one repair: its next is an ordinary one', p.offer('AC-11'), null);
  t('AC2 it reserves nothing', p.spend(), 4);
  p.settle();
  t('a running attempt drains no one and settles nothing', [p.kinds(), p.report.advanced], [['reserve', 'launch', 'preflight', 'control'], []]);
}

// ---- AC3, AC4: what does not --------------------------------------------------------------------------------
{
  for (const [name, how, why] of [
    ['no approval', { approval: false }, /there is no approval/], ['a revoked one', { approval: REVOKED }, /was revoked/],
    ['an expired one', { approval: { expires_at: '2026-12-21T11:59:00.000Z' } }, /expired/],
    ['one that names a sandbox adapter', { approval: { adapter: 'fixture-worker' } }, /this start would run on desk-worker/],
    ['a route the pass cannot launch', { plan: { route: 'codex/gpt-6.1-sol@codex:high' } }, /at medium effort alone/],
  ]) {
    const p = trial(how);
    keepReport(p.out);
    const offers = [await p.start('AC-1'), await p.start('AC-11')];
    t(`AC3 ${name}: neither a pilot nor, with no approval in force, its control starts on the trial`, [offers[0].arm, why.test(offers[0].why), p.kinds()], [null, true, name.startsWith('a route') || name.startsWith('one that') ? ['control'] : []]);
  }
  const p = trial();
  t('AC4 a repair in no plan is not looked at', p.offer('AC-9'), null);
  for (const [name, fix] of [['a build', null], ['a red check\'s fix', repair(START, { kind: 'checks' })], ['a review of a head', repair(START, { kind: 'rereview' })], ['a repair already finished', repair(START, { finished: iso(START) })]]) {
    p.tk('AC-1').fix = fix;
    t(`AC4 ${name} on a named ticket is not looked at`, [TR.trialNamed(p.ctx, p.tk('AC-1')), p.offer('AC-1')], [null, null]);
  }
  const q = trial();
  q.ctx.pilotOpts.repo = 'acme__other';
  t('AC4 nor is any in another repo', TR.trialNamed(q.ctx, q.tk('AC-1')), null);
  q.ctx.pilotOpts.repo = REPO; q.ctx.dry = true;
  t('a dry run starts none', TR.trialNamed(q.ctx, q.tk('AC-1')), null);
  const other = trial({ plan: { activity: 'build' } });
  t('AC4 nor in a plan of another activity, whose approval the live adapter does not hold for', [TR.trialNamed(other.ctx, other.tk('AC-1')), pilotStart({ ticket: 'AC-1', activity: 'build' }, other.opts).refusal.type], [null, 'adapter_unsupported']);
  const fake = trial(), starts = [];
  t('the live adapter holds no start of a launcher that is not the pass\'s', [pilotStart({ ticket: 'AC-1', activity: 'repairs' }, { ...fake.opts, launcher: { start: (a) => starts.push(a) } }).refusal.type, starts.length], ['adapter_unsupported', 0]);
}

// ---- the preflight ------------------------------------------------------------------------------------------
{
  const cost = (usd) => ({ cost: { usd, turns: 1, skipped: false } });
  // Each on a trial of its own: the models asked for, what the start still is, what its preflights cost, its worker's
  // budget, and what the ledger holds against the trial once the next pass has settled it.
  const run = async (answers, { key = 'AC-1', vars = {} } = {}) => {
    const p = trial(), offer = p.offer(key), { asked, pre, budget } = await p.preflight(key, offer, { vars, answers: answers.map((a) => ({ ...cost(1), ...a })) });
    p.settle();
    return [asked, offer.arm, pre.cost.usd, budget, p.spend()];
  };
  t('AC1 AC6 a trial model that passes is the one preflight made, and its worker gets the limit less the headroom and what that cost', await run([{}]), [[SONNET], 'pilot', 1, '2.6', 4]);
  t('AC6 a preflight that was skipped cost nothing', (await run([{ cost: { usd: null, turns: null, skipped: true } }]))[3], '3.6');
  t('AC6 one that does not say what it cost leaves no budget to hold it to, so it is no attempt and keeps its reservation', await run([cost(null), {}]), [[SONNET, null], null, null, null, 4]);
  t('AC6 nor is one whose preflight took all of its limit, which the trial is charged', await run([cost(3.6), {}]), [[SONNET, null], null, 4.6, null, 3.6]);
  t('one refused at the trial model\'s own limit: the start goes on as an ordinary one', await run([{ limit: true, failure: 'limit', limitDetails: { type: 'seven_day_sonnet' } }, {}]), [[SONNET, null], null, 2, null, 1]);
  t('one the CLI cannot start on is no attempt: the start goes on as an ordinary one, both costs counted, one of them the trial\'s', await run([{ failure: 'MODEL FAIL' }, {}]), [[SONNET, null], null, 2, null, 1]);
  t('nor is one at its own weekly limit, which would run on Opus', await run([{ model: 'opus' }, {}]), [[SONNET, null], null, 2, null, 1]);
  t('a login at its limit waits, its attempt given up at what its preflight cost', await run([{ limit: true, failure: 'limit', limitDetails: { type: 'seven_day' } }]), [[SONNET], 'pilot', 1, null, 1]);
  t('a start on Codex or OpenCode Go is none, and reserves nothing', [await run([{}], { vars: { AUTOPILOT_CODEX_HOME: '/c' } }), await run([{}], { vars: { AUTOPILOT_GO_KEY: '/k' } })], Array(2).fill([[null], null, 1, null, 0]));
  t('AC2 a control runs on the model this repo configures, whatever its own levers drew', await run([{}], { key: 'AC-11' }), [['opus'], 'control', 1, null, 0]);
  t('a start with nothing to say of the trial is preflighted as before', (await trial().preflight('AC-9', null)).asked, [null]);

  const p = trial();
  let during = null;
  await p.preflight('AC-1', p.offer('AC-1'), { answers: [{ ...cost(1), during: () => { during = [p.kinds(), p.spend()]; } }] });
  t('AC6 its whole limit is reserved before its preflight is paid for', during, [['reserve', 'launch'], 4]);
  const again = trial();
  for (let i = 0; i < 3; i++) {
    await again.preflight('AC-1', again.offer('AC-1'), { answers: [{ ...cost(0.5), limit: true, failure: 'limit', limitDetails: { type: 'seven_day' } }] });
    again.settle();
  }
  t('AC6 attempts that never ran use up no retry of the plan\'s, and every preflight is charged', [again.offer('AC-1').arm, again.spend(), again.report.advanced], ['pilot', 1.5, []]);

  // The pass's own lane, where AC-9 starts ahead and stops the starts behind it: `made` is whether AC-1's preflight had run.
  const droppedBy = async (made) => {
    const d = trial(), offer = d.offer('AC-1'), got = [], lane = startLane({ onDropped: (key, ran) => got.push([key, ran?.out ?? null]) });
    let release;
    const ahead = new Promise((r) => { release = r; });
    await lane.start('AC-9', async () => { await lane.call('AC-9', 'preflight', () => ahead); lane.halt('AC-9'); });
    await lane.start('AC-1', async () => {
      if (!made) { release(); await new Promise((r) => { setTimeout(r, 5); }); }
      await TR.trialPreflight(d.ctx, d.tk('AC-1'), offer, { sid: 's', base: 'opus' }, () => lane.call('AC-1', 'preflight', async () => ({ ok: true, out: '[preflight] cost=0.25 turns=1' })), () => ({}))({});
    });
    release();
    await lane.drain();
    return [got.length, d.last()?.status ?? null, d.spend(), d.offer('AC-1').arm];
  };
  t('AC1 AC6 a start dropped by one ahead of it gives its attempt up at what its preflight cost, and is offered it again', [await droppedBy(true), await droppedBy(false)], [[1, 'not_run', 0.25, 'pilot'], [1, 'not_run', 0, 'pilot']]);
  const thrown = trial();
  await thrown.preflight('AC-1', thrown.offer('AC-1'), { answers: [{ during: () => { throw new Error('boom'); } }] }).catch(() => {});
  t('AC6 one whose preflight threw has no known cost, so its reservation is kept whole', [thrown.last().status, thrown.spend()], ['not_run', 4]);

  const own = trial();
  await own.preflight('AC-1', own.offer('AC-1'), { sid: 'same', answers: [{ ...cost(1), failure: 'MODEL FAIL' }, {}] });
  Object.assign(own.tk('AC-1'), { session_id: 'same', resume: 'budget' });
  own.settle();
  t('the ordinary start that follows a given-up attempt is no trial session: it keeps its resume', [own.tk('AC-1').resume, own.report.advanced], ['budget', []]);
}

// ---- AC5: another model ---------------------------------------------------------------------------------------
{
  const p = trial();
  await p.start('AC-1'); await p.start('AC-2');
  p.log('AC-1', 's-AC-1', { model: 'claude-sonnet-5-7', said: null, usd: null });
  p.log('AC-2', 's-AC-2', { said: null, usd: null });
  p.ctx.processRows = () => ['s-AC-1', 's-AC-2'].map((sid, i) => ({ pid: 90001 + i, ppid: 1, pgid: 90001 + i, args: `claude -p --session-id ${sid}` }));
  p.settle();
  t('AC5 a session on another model is stopped, its processes and no other\'s, and its repair goes back to start again', [p.ended, p.tk('AC-1').state, p.tk('AC-1').session_id, p.tk('AC-2').state], [[{ groups: [90001], pids: [] }], 'triaged', null, 'running']);
  t('AC5 no new attempt starts, and the pass says so', [p.offer('AC-3').arm, /ran claude-sonnet-5-7/.test(p.offer('AC-3').why), p.report.advanced.length], [null, true, 1]);
  p.settle();
  t('AC5 with no known cost it keeps its whole reservation', [p.last().identity, p.spend()], ['mismatch', 8]);
  t('AC5 and neither does a control', p.offer('AC-13').arm, null);

  const killed = trial();
  await killed.start('AC-1');
  writeFileSync(join(killed.state, 'logs', 'AC-1.log'), `${JSON.stringify({ type: 'desk_spawn', session: 's-AC-1', stage: 'task', at: iso(START) })}\nWorker held: Claude reported an unapproved model\n`);
  killed.tk('AC-1').state = 'failed';
  killed.settle();
  t('AC5 one desk\'s own wrapper ended for naming another family stops the trial too', [killed.last().status, killed.offer('AC-2').arm], ['failed', null]);

  const stubborn = trial();
  await stubborn.start('AC-1');
  stubborn.log('AC-1', 's-AC-1', { model: OPUS, said: null, usd: null });
  stubborn.ctx.endProcs = () => ({ ended: [], left: [9] });
  stubborn.settle();
  t('AC5 one that outlives its stop keeps its ticket, and still no new attempt starts', [stubborn.tk('AC-1').state, stubborn.offer('AC-2').arm], ['running', null]);
}

// ---- AC6: the ceiling and the abort count -----------------------------------------------------------------------
{
  const p = trial();
  await p.start('AC-1'); await p.start('AC-2');
  t('AC6 with the approved 10 USD committed, the third repair starts as usual', [p.spend(), p.offer('AC-3').arm, /does not fit what is left/.test(p.offer('AC-3').why)], [8, null, true]);
  const f = trial({ approval: { cap_usd: 20 } });
  for (const k of ['AC-1', 'AC-2']) { await f.start(k); f.end(k, { said: 'AUTOPILOT_PARK: which way?' }); }
  f.settle();
  t('AC6 at the plan\'s abort count no new attempt starts, on the next pass or later', [f.offer('AC-3').arm, /2 attempt\(s\) failed/.test(f.offer('AC-3').why), f.offer('AC-13').arm], [null, true, null]);
  // What may change on the approver's side while a start is being made.
  const swap = (p) => {
    const body = { ...p.plan, limits: { ...p.plan.limits, attempt_usd: 2 } }, next = { ...body, digest: planDigest(body) };
    put(join(p.out, 'plan.json'), next);
    p.approve({ plan_digest: next.digest });
  };
  for (const [name, change, then] of [['an approval revoked', (p) => p.approve(REVOKED), null], ['a plan another approved one replaced', swap, 2]]) {
    const early = trial(), offered = early.offer('AC-1');
    change(early);
    t(`AC3 AC6 ${name} after the offer reserves nothing: the start goes on as an ordinary one`, [(await early.preflight('AC-1', offered)).asked, offered.arm, early.kinds(), early.offer('AC-1').attempt_usd ?? null], [[null], null, [], then]);
    const late = trial(), offer = late.offer('AC-1');
    await late.preflight('AC-1', offer, { answers: [{ cost: { usd: 0.25, turns: 1, skipped: false }, during: () => change(late) }] });
    const began = TR.trialBegin(late.ctx, late.tk('AC-1'), offer);
    TR.trialVoid(late.ctx, offer); TR.trialVoid(late.ctx, offer);
    late.settle();
    t(`AC3 AC6 ${name} while its preflight ran starts nothing, costs that preflight alone, and the next pass decides it again`, [began, late.report.waits.length, late.kinds().filter((k) => k === 'launch_void').length, late.last().status, late.spend(), late.offer('AC-1').attempt_usd ?? null], [false, 1, 1, 'not_run', 0.25, then]);
  }
  for (const [name, over, then] of [['a lower limit', { cap_usd: 5 }, 'pilot'], ['another adapter', { adapter: 'fixture-worker' }, null]]) {
    const late = trial(), offer = late.offer('AC-1');
    await late.preflight('AC-1', offer, { answers: [{ during: () => late.approve(over) }] });
    const began = TR.trialBegin(late.ctx, late.tk('AC-1'), offer);
    TR.trialVoid(late.ctx, offer);
    late.settle();
    t(`AC3 AC6 an approval of the same plan with ${name}, given while its preflight ran, is not the one it was reserved under`, [began, late.offer('AC-1').arm], [false, then]);
  }
}

// ---- a session cut short, or that never was --------------------------------------------------------------------
{
  const p = trial();
  await p.start('AC-1');
  p.log('AC-1', 's-AC-1', { said: null, usd: 0.5 });
  Object.assign(p.tk('AC-1'), { state: 'triaged', resume: 'usage', resume_why: 'limit' });
  p.settle();
  t('a session a usage limit ended is no failure of the route, costs what it cost, and is never resumed', [p.last().status, p.spend(), p.tk('AC-1').resume], ['cut_short', 0.5, null]);
  p.heads['AC-1'] = '7'.repeat(40);
  t('one retry is the plan\'s, from the commit the last attempt left', [p.last().left, p.offer('AC-1').why], [FX.plan.cases[0].head, `AC-1 is no longer at ${FX.plan.cases[0].head}`]);
  p.heads['AC-1'] = FX.plan.cases[0].head;
  t('and starts there', (await p.start('AC-1', 's2')).attempt_id, 'AC-1.pilot.2.build');

  const pushed = trial();
  await pushed.start('AC-1');
  pushed.heads['AC-1'] = '7'.repeat(40);
  pushed.settle();
  t('an attempt\'s own push to its pull request is no stop', [pushed.kinds(), pushed.offer('AC-2').arm], [['reserve', 'launch', 'preflight'], 'pilot']);
  pushed.log('AC-1', 's-AC-1', { said: null, usd: 3.6 });
  Object.assign(pushed.tk('AC-1'), { state: 'triaged', resume: 'budget' });
  pushed.settle();
  t('one stopped at its budget has used its attempt, and gets no more of it', [pushed.last().left, pushed.tk('AC-1').resume], ['7'.repeat(40), null]);
  t('its retry starts from the commit it pushed', pushed.offer('AC-1').arm, 'pilot');

  // The same with the head read as the pass reads it: from the worktree and the pull request's last status, which is of
  // the commit before the attempt until a pass reads it again.
  const real = trial(), wt = join(dir, 'wt'), git = (...a) => execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } }).trim();
  mkdirSync(wt);
  const commit = (what) => { git('commit', '-q', '--allow-empty', '-m', what); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  const before = commit('before');
  Object.assign(real.tk('AC-1'), { worktree: wt, result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', head: before, head_at: '2026-01-01T00:00:00Z' } });
  const { facts: _made, ...rest } = real.ctx.pilotOpts;
  real.ctx.pilotOpts = rest;
  const body = { ...real.plan, cases: real.plan.cases.map((c) => (c.ticket === 'AC-1' ? { ...c, head: before } : c)) }, at = { ...body, digest: planDigest(body) };
  put(join(real.out, 'plan.json'), at);
  real.approve({ plan_digest: at.digest });
  mkdirSync(join(real.state, 'triage'), { recursive: true });
  put(join(real.state, 'triage', 'AC-1.json'), { ticket: 'AC-1', summary: 's', files_in_scope: ['src/list.ts'] });
  t('T1 a repair at the plan\'s commit is offered its attempt on its real facts', [real.offer('AC-1').arm, real.offer('AC-1').why ?? null], ['pilot', null]);
  await real.start('AC-1');
  const made = commit('the attempt\'s');
  real.log('AC-1', 's-AC-1', { said: null, usd: 1 });
  Object.assign(real.tk('AC-1'), { state: 'triaged', resume: 'usage' });
  real.settle();
  t('one cut short after it committed leaves its case at that commit, and its retry starts there', [real.last().status, real.last().left === made, real.offer('AC-1').arm, real.offer('AC-1').why ?? null], ['cut_short', true, 'pilot', null]);
  real.tk('AC-1').pr_status.head = '9'.repeat(40);
  t('a push by someone else, which the worktree lacks, still refuses it', /is no longer at/.test(real.offer('AC-1').why), true);

  const none = trial(), offer = none.offer('AC-1'), QUARTER = { answers: [{ cost: { usd: 0.25, turns: 1, skipped: false } }] };
  await none.preflight('AC-1', offer, QUARTER);
  none.settle();
  t('one whose worker is still starting is out of sight, not ended', none.kinds(), ['reserve', 'launch', 'preflight']);
  TR.trialVoid(none.ctx, offer);
  none.settle();
  t('one that never started costs its preflight alone and stops nothing', [none.last().status, none.spend(), none.offer('AC-2').arm], ['not_run', 0.25, 'pilot']);
  const dead = trial();
  await dead.preflight('AC-1', dead.offer('AC-1'), { sid: 's', ...QUARTER, answers: [{ cost: { usd: 0.25, turns: 1, skipped: false } }] });
  dead.log('AC-1', 's', { model: null, said: null, usd: null });
  dead.settle();
  t('nor does one whose worker ended before its session began', [dead.last().status, dead.spend()], ['not_run', 0.25]);
  const other = trial();
  other.tk('AC-9').resume = 'usage'; other.tk('AC-9').session_id = 'mine';
  await other.start('AC-1'); other.settle();
  t('a session that is no attempt keeps its resume', other.tk('AC-9').resume, 'usage');
}

// ---- AC7, AC8: how each went -------------------------------------------------------------------------------------
// Merged by the driver, which claims the PR in the merge log at the head it checked, unless `more` says otherwise.
const DRIVER = 'merge-driver acme', headOf = (i) => String(i).padStart(40, 'a');
const claimed = (pr, more = {}) => ({ event: 'claim', repo: 'acme/app', pr, sha: headOf(pr), by: DRIVER, at: iso(START), ...more });
const logged = (events) => writeFileSync(process.env.DESK_MERGE_LOG, events.map((e) => `${JSON.stringify(e)}\n`).join(''));
const merge = (p, key, i, more = {}) => Object.assign(p.tk(key), { state: 'done', merged_at: iso(p.at.now), merge: { by: DRIVER, pr: i, head_sha: headOf(i), at: iso(p.at.now) }, ...more });
logged([claimed(1), claimed(2)]);
{
  const p = trial();
  // The ticket's build before its repair, which is not the trial's.
  p.log('AC-1', 'build', { model: OPUS, usd: 30, ms: 300 * MIN, round: 1, from: START - 500 * MIN });
  await p.start('AC-1'); await p.start('AC-11');
  p.end('AC-1', { usd: 1 }); p.end('AC-11', { model: OPUS, usd: 2, ms: 60 * MIN });
  p.at.now += 60 * MIN;
  p.settle();
  t('AC7 a finished attempt is held until it merges: its settlement accepts nothing', [p.last().status, replayPilot({ ...p.opts, launcher: TR.liveLauncher(p.ctx) }).attempts[0].work, p.kinds().includes('end')], ['completed', 'held', false]);
  p.tk('AC-1').fix_tries.push(repair(START + 40 * MIN), repair(START + 45 * MIN, { kind: 'rereview' }), repair(START + 50 * MIN, { kind: 'checks' }));
  merge(p, 'AC-1', 1); merge(p, 'AC-11', 2);
  p.settle(); p.settle();
  const ends = p.ledger().filter((r) => r.kind === 'end');
  t('AC8 each is recorded once as it merged: its times, its head, its gate and the tries after its repair', ends.map((r) => [r.ticket, r.outcome.ready_at, r.outcome.ended_at, r.outcome.accepted_head, r.outcome.gate?.passed, r.outcome.rework]), [
    ['AC-1', iso(START - 10 * MIN), iso(START + 60 * MIN), '1'.padStart(40, 'a'), true, 2], ['AC-11', iso(START - 10 * MIN), iso(START + 60 * MIN), '2'.padStart(40, 'a'), true, 0]]);
  process.env.DESK_AUTOPILOT_STATE = p.state;
  process.env.DESK_QUEUE = join(p.state, 'queue.json');
  const report = (misses = []) => { put(process.env.DESK_QUEUE, p.Q); writeFileSync(join(p.state, 'review-misses.jsonl'), misses.map((m) => JSON.stringify(m)).join('\n')); return pilotReport({ ...p.opts, fx: { gbp: 1, as_of: '2026-12-20' } }); };
  const blind = report();
  t('AC8 defects nobody looked for are unknown, never none', blind.evidence.missing['AC-1'], ['escapes_unknown']);
  const told = report([{ key: 'AC-1', pr: 1, misses: [] }, { key: 'AC-11', pr: 2, misses: [{ kind: 'docs' }] }]);
  t('AC8 once the outside reviewer\'s findings are read, the pair\'s evidence is complete', ['AC-1', 'AC-11'].map((k) => told.evidence.missing[k] ?? null), [null, null]);
  // Every other pair never started, so the arms have no totals yet; one plan of this pair alone has.
  const one = trial({ plan: { cases: [FX.plan.cases[0]], thresholds: { ...FX.plan.thresholds, min_pairs: 1 } } });
  one.log('AC-1', 'build', { model: OPUS, usd: 30, ms: 300 * MIN, round: 1, from: START - 500 * MIN });
  // An attempt given up before its session began is spent, and no run its logs should hold.
  await one.preflight('AC-1', one.offer('AC-1'), { answers: [{ cost: { usd: 1.5, turns: 1, skipped: false }, limit: true, failure: 'limit', limitDetails: { type: 'seven_day' } }] });
  one.settle();
  await one.start('AC-1'); await one.start('AC-11');
  one.end('AC-1', { usd: 1 }); one.end('AC-11', { model: OPUS, usd: 2, ms: 60 * MIN });
  one.at.now += 60 * MIN;
  one.settle(); merge(one, 'AC-1', 1); merge(one, 'AC-11', 2); one.settle();
  put(join(one.state, 'queue.json'), one.Q);
  writeFileSync(join(one.state, 'review-misses.jsonl'), '{"pr":1,"misses":[]}\n{"pr":2,"misses":[{"kind":"docs"}]}\n');
  Object.assign(process.env, { DESK_AUTOPILOT_STATE: one.state, DESK_QUEUE: join(one.state, 'queue.json') });
  const r = pilotReport({ ...one.opts, fx: { gbp: 1, as_of: '2026-12-20' } });
  t('AC8 the report reads the repair\'s own cost and time, without the build before it, and what escaped', [r.arms.pilot.gbp, r.arms.pilot.hours, r.arms.control.gbp, r.arms.control.hours, r.arms.control.escaped, r.evidence.missing], [1, 0.5, 2, 1, 1, {}]);
  t('AC8 and what a given-up attempt\'s preflight cost is in what was spent', r.debits.spent_usd, 2.5);
  one.log('AC-11', 's-AC-11', { model: OPUS, effort: 'default', usd: 2, ms: 60 * MIN });
  t('AC2 AC8 a control its log shows at another effort than the plan\'s is no evidence for it', pilotReport({ ...one.opts, fx: { gbp: 1, as_of: '2026-12-20' } }).evidence.missing, { 'AC-11': ['ran_on_another_route'] });
  const resumedAs = (effort, model) => {
    // Its first turn ended with its own result, so its time is known.
    one.log('AC-11', 's-AC-11', { model: OPUS, usd: 2, ms: 30 * MIN, more: [{ type: 'result', session_id: 's-AC-11', duration_ms: 30 * MIN, total_cost_usd: 1 }, { type: 'desk_spawn', session: 's-AC-11', stage: 'resume', effort, at: iso(START) }, { type: 'system', subtype: 'init', session_id: 's-AC-11', model }] });
    return pilotReport({ ...one.opts, fx: { gbp: 1, as_of: '2026-12-20' } }).evidence.missing;
  };
  t('AC2 AC8 nor is one resumed at another effort or on another model, where one resumed as it started is', [resumedAs('medium', OPUS), resumedAs('high', SONNET), resumedAs('high', OPUS)], [{ 'AC-11': ['ran_on_another_route'] }, { 'AC-11': ['ran_on_another_route'] }, {}]);

  const old = trial();
  old.tk('AC-1').merged_at = iso(START - 200 * MIN);
  await old.start('AC-1'); old.end('AC-1'); old.settle();
  t('a merge before the trial\'s start is not its outcome', old.kinds().includes('end'), false);
  Object.assign(old.tk('AC-1'), { merged_at: null, result: { pr: 7 }, pr_status: { pr: 7, state: 'CLOSED' } });
  old.settle();
  t('one closed unmerged ended with nothing accepted', old.ledger().at(-1).outcome.accepted_head, null);
  // A pass names github-automerge for any merge it finds no maker of, so only the merge log's armed line tells them apart.
  const head = '1'.padStart(40, 'a'), armed = { event: 'armed', repo: 'Acme/app', pr: 1, sha: head, by: 'merge-driver acme', at: iso(START) };
  // The log is written once its start is made, so several asked for together each read their own.
  const gateOf = async (log, by = 'github-automerge') => {
    const p2 = trial();
    await p2.start('AC-1');
    logged(log);
    p2.end('AC-1'); p2.settle();
    merge(p2, 'AC-1', 1, by ? { merge: { by, pr: 1, head_sha: head, at: iso(p2.at.now) } } : { merge: null }); p2.settle();
    const { accepted_head, gate } = p2.ledger().at(-1).outcome;
    return [accepted_head, gate?.passed ?? null];
  };
  t('AC7 one merged by hand has no verified head, whatever name it is logged under', await Promise.all([null, 'github-automerge', 'github ben', 'unknown', 'hand', 'other'].map((by) => gateOf([], by))), Array(6).fill([null, null]));
  t('AC7 one a desk merger merged at the head it claimed passed desk\'s gate', await gateOf([claimed(1)], DRIVER), [head, true]);
  t('AC7 one GitHub merged at a head pushed after the claim, or after its claim was given up, did not', [await gateOf([claimed(1, { sha: 'b'.repeat(40) })], DRIVER), await gateOf([claimed(1), claimed(1, { event: 'failed' })], DRIVER)], [[null, null], [null, null]]);
  t('AC7 one GitHub merged at the head desk armed it at passed desk\'s gate', await gateOf([armed]), [head, true]);
  t('AC7 one disarmed since, or armed at another head, did not', [await gateOf([armed, { ...armed, event: 'disarmed' }]), await gateOf([{ ...armed, sha: 'b'.repeat(40) }])], [[null, null], [null, null]]);
  logged([claimed(1), claimed(2)]);
}

// ---- AC9: how far it has got ---------------------------------------------------------------------------------------
{
  const p = trial();
  const seen = () => trialProgress(p.opts);
  t('AC9 an approved trial not yet started shows its pairs and its limit', seen(), { state: 'running', finished: 0, needed: 3, spent_usd: 0, limit_usd: 10 });
  await p.start('AC-1'); await p.start('AC-11'); p.end('AC-1', { usd: 1.25 });
  p.at.now += 60 * MIN;
  merge(p, 'AC-1', 1); p.settle();
  t('AC9 a pair is finished only once both have ended, and what was spent is what attempts cost', [seen().finished, seen().spent_usd], [0, 1.25]);
  p.end('AC-11', { model: OPUS }); merge(p, 'AC-11', 2); p.settle();
  t('AC9 then it is', [seen().finished, seen().state], [1, 'running']);
  p.approve(REVOKED);
  t('AC9 revoked, it still says how far it got, stopped', [seen().state, seen().finished], ['stopped', 1]);
  t('AC9 with no plan, an unapproved one or one of another activity there is nothing to show', [trialProgress({ ...p.opts, out: join(dir, 'none') }), trialProgress(trial({ approval: false }).opts), trialProgress(trial({ plan: { activity: 'build' } }).opts)], [null, null, null]);
}

// ---- DS-2092: Codex, after a Claude-only trial has reported ------------------------------------------------------------
const GPT = 'gpt-6.1-sol', CODEX = `codex/${GPT}@codex:medium`, CX = { tool: 'codex', name: 'cx', dir: join(dir, 'cx'), folder: join(dir, 'cx'), rule: 'default', n: 4 };
const CODEX_POLICY = checkPolicy({ ...FX.policy, requirements: { ...FX.policy.requirements, harnesses: ['claude-code', 'codex'] }, activities: { repairs: { routes: [CODEX, ROUTE] } },
  candidates: [...FX.policy.candidates, { ...FX.policy.candidates[0], provider: 'codex', model: GPT, harness: 'codex', effort: 'medium' }] });
// With live routing on too, a trial start given up at its preflight is live routing's, as one refused at its offer is.
async function givenUpUnderLive(standing) {
  const p = codexTrial(), out = p.ctx.liveOut = `${p.out}-live`, asked = [], logged = [];
  mkdirSync(out);
  approveLive({ repo: REPO, activity: 'repairs', cap_usd: 10, out, now: new Date(START),
    report: { verdict: 'ready_for_decision', blocks: [], plan: { digest: 'd'.repeat(16), repo: REPO, activity: 'repairs', arm: 'control', route: ROUTE, control_route: FX.plan.control_route, thresholds: FX.plan.thresholds } } });
  if (standing) p.ctx.pilotOpts.standing = standing;
  p.ctx.logPreflight = (key, cost) => { if (!cost.skipped) logged.push(cost.usd); };
  const offer = routerOffer(p.ctx, p.tk('AC-1')), first = offer.arm, answers = [{ limit: true, failure: 'limit', cost: { usd: 0.1, turns: 1, skipped: false } }, { cost: { usd: 0.5, turns: 1, skipped: false } }];
  let env = {};
  const pre = await routerPreflight(p.ctx, p.tk('AC-1'), offer, { sid: 's', base: 'opus' }, async (v, own) => { asked.push(own.AUTOPILOT_MODEL ?? null); env = { ...own }; return { failure: null, limit: false, ...answers.shift() }; }, () => env)({});
  const { wait, pick } = routerHeld(offer, { pre, pick: {}, wait: null }), began = !wait && routerBegin(p.ctx, p.tk('AC-1'), offer);
  p.settle();
  return { first, asked, offer, pre, logged, wait, pick, began, live: readLedger(out).map((r) => [r.kind, r.usd ?? r.route]), trialSpend: p.spend() };
}
// A trial of that route on a computer with a Codex subscription: `kept` is the finished report its folder keeps, if any.
function codexTrial({ kept = {}, ...how } = {}) {
  const p = trial({ ...how, plan: { route: CODEX, ...how.plan } });
  if (kept) keepReport(p.out, kept);
  Object.assign(p.ctx.pilotOpts, { policy: CODEX_POLICY, standing: (c) => ({ allowance: 'ok', ...(c.provider === 'codex' ? { context_tokens: 400_000 } : {}) }) });
  p.opts = { ...p.ctx.pilotOpts, out: p.out };
  Object.assign(p.ctx, { ownLogin: { name: 'own', dir: '/own', configDir: null }, vendorRoute: () => ({ codex: CX }), nativeModel: () => GPT, checkLogin: () => ({ state: 'signed in' }), codexReading: () => ({ until: null }),
    qRun: ([cmd, key]) => { Object.assign(p.tk(key), { state: 'triaged', session_id: null, park: null }); p.requeued.push(`${cmd} ${key}`); return { ok: true, out: '' }; } });
  p.requeued = [];
  // The log a Codex session left: its start, each model its own log named, and, once it ended, how.
  p.codexLog = (key, { models = [GPT], end = 'patch', started = true, usd = 1, ms = 30 * MIN } = {}) => writeFileSync(join(p.state, 'logs', `${key}.log`), [
    { type: 'desk_spawn', session: p.tk(key).session_id, stage: 'task', model: GPT, effort: 'medium', at: iso(p.at.now) }, ...models.map((model) => ({ type: 'desk_codex_model', model, at: iso(p.at.now) })),
    ...(end ? [{ type: 'desk_codex_usage', model: GPT, tokens: usd == null ? null : { input: 10, output: 10, cache_read: 0, cache_write: 0 }, usd, started, end, at: iso(p.at.now + ms) }, { type: 'assistant', message: { content: [{ type: 'text', text: `AUTOPILOT_PARK: codex ${end}` }] } }] : []),
  ].map((d) => JSON.stringify(d)).join('\n'));
  // Its patch left for the pass to publish, parked on `question`.
  p.park = (key, question = 'codex patch: waits') => {
    mkdirSync(join(p.state, 'parks'), { recursive: true });
    put(join(p.state, 'parks', `${key}.json`), { question: 'codex patch: waits', codex_patch: { worktree: '/wt' } });
    Object.assign(p.tk(key), { state: 'parked', park: { question }, login: { codex: { name: 'cx' } } });
  };
  return p;
}
{
  const none = codexTrial({ kept: null }), refused = pilotStart({ ticket: 'AC-1', activity: 'repairs' }, none.opts).refusal;
  t('DS-2092 AC1 with no Claude-only report the gate refuses a Codex plan, saying which report is missing', [refused.type, /no finished report of a trial with Claude on both sides is kept in .*reports$/.test(refused.why)], ['claude_report_missing', true]);
  t('DS-2092 AC1 so neither its repairs nor its controls start on it, and nothing is reserved', [none.offer('AC-1').arm, none.offer('AC-11').arm, none.kinds()], [null, null, []]);
  const g = await givenUpUnderLive();
  t('a Codex trial start given up at its preflight, with live routing on, starts on the route that chooses and counts to its cap, the trial charged its own preflight alone',
    [g.first, g.asked, g.offer.arm, g.offer.route, g.pick, g.pre.cost.usd, g.logged, g.began, g.live, g.trialSpend], ['pilot', [GPT, SONNET], 'live', ROUTE, {}, 0.5, [0.1], true, [['preflight', 0.5], ['start', ROUTE]], 0.1]);
  const none_ = await givenUpUnderLive((c) => ({ allowance: c.provider === 'codex' ? 'ok' : 'exhausted', context_tokens: 400_000 }));
  t('and is held where live routing has no route for it, never started on the configured model', [none_.asked, /its route is held: live routing/.test(none_.wait), none_.began, none_.live], [[GPT], true, false, []]);
  const own = codexTrial({ kept: { route: CODEX } });
  t('DS-2092 AC1 a Codex trial\'s own report is no Claude-only one', pilotStart({ ticket: 'AC-1', activity: 'repairs' }, own.opts).refusal.type, 'claude_report_missing');
  t('DS-2092 AC2 nor does any report stand in for a signed approval', [codexTrial({ approval: false }), codexTrial({ approval: REVOKED })].map((p) => pilotStart({ ticket: 'AC-1', activity: 'repairs' }, p.opts).refusal.type), ['approval_missing', 'approval_revoked']);

  const p = codexTrial(), o = p.offer('AC-1');
  const { env, budget } = await p.preflight('AC-1', o, { answers: [{ cost: { usd: 0.1, turns: null, skipped: false } }] });
  t('DS-2092 AC2 with one, whatever its verdict, a named repair starts on Codex as a fix-up of its pull request, under the plan\'s limit', [o.arm, env.AUTOPILOT_MODEL, env.AUTOPILOT_CODEX_HOME, env.AUTOPILOT_CODEX_FIX, env.AUTOPILOT_ROUTER_TRIAL, budget], ['pilot', GPT, CX.dir, '7', 'pilot', '3.5']);
  t('DS-2092 AC2 recorded as a trial attempt on that route', [p.kinds(), p.ledger()[0].route], [['reserve', 'launch', 'preflight'], CODEX]);
  const claude = { login: {}, row: 'login=null' };
  t('DS-2092 AC2 and its session is recorded on the Codex subscription, where one that falls back keeps its own', [routerHeld(o, { pick: claude, wait: null }).pick.codex.name, routerHeld({ ...o, arm: null }, { pick: claude, wait: null }).pick === claude], ['cx', true]);
  t('DS-2092 AC2 its control still runs on Claude', [(await p.preflight('AC-11', p.offer('AC-11'))).env.AUTOPILOT_MODEL, p.offer('AC-11').arm], ['opus', 'control']);

  const usual = (change) => { const q = codexTrial(); change(q); const { arm, why } = q.offer('AC-1'); return [arm, why, q.kinds().length]; };
  for (const [name, change, why] of [
    ['out of allowance', (q) => { q.ctx.pilotOpts.standing = (c) => ({ allowance: c.provider === 'codex' ? 'exhausted' : 'ok', context_tokens: 400_000 }); }, /allowance_exhausted/],
    ['at its limit since', (q) => { q.ctx.codexReading = () => ({ until: Date.now() / 1000 + 3600 }); }, /usage limit until/],
    ['signed out', (q) => { q.ctx.checkLogin = () => ({ state: 'signed out' }); }, /signed out/],
    ['on a blocked login', (q) => { const home = `${q.out}-cx`; mkdirSync(home); writeFileSync(join(home, '.desk-model-mismatch'), 'x'); q.ctx.vendorRoute = () => ({ codex: { ...CX, dir: home } }); }, /blocked until a person clears it/],
    ['whose login codes with another model', (q) => { q.ctx.nativeModel = () => 'gpt-6.2-sol'; }, /codes with gpt-6\.2-sol, not gpt-6\.1-sol/],
    ['not allowed for this repo', (q) => { q.ctx.vendorRoute = () => null; }, /codex-review/],
    ['asked for a clean rebuild', (q) => { q.tk('AC-1').fix.escalate = 'clean'; }, /own branch/],
  ]) {
    const [arm, said, rows] = usual(change);
    t(`DS-2092 AC2 a Codex route ${name} starts nothing on it: the repair starts as usual`, [arm, why.test(said), rows], [null, true, 0]);
  }
  for (const [name, answer] of [['at its limit', { limit: true, failure: 'limit', limitWhy: 'at its limit' }], ['failing its checks', { failure: '  EDIT FAIL' }]]) {
    const q = codexTrial(), offer = q.offer('AC-1'), r = await q.preflight('AC-1', offer, { answers: [{ ...answer, cost: { usd: 0.1, turns: null, skipped: false } }] });
    q.settle();
    t(`DS-2092 AC2 a Codex preflight ${name} holds no Claude work: the start is made again as usual, charged that alone`, [r.asked, r.env.AUTOPILOT_CODEX_HOME ?? null, offer.arm, q.spend()], [[GPT, null], null, null, 0.1]);
  }
}
{
  // The start check, on a running session.
  for (const [name, models, why] of [['names another model', ['gpt-6.2-sol'], /ran gpt-6\.2-sol/], ['moves to another model', [GPT, 'gpt-6.2-sol'], /ran gpt-6\.1-sol then gpt-6\.2-sol/], ['names none once the wait is over', [null], /named no model by the end of its start check's wait/]]) {
    const p = codexTrial();
    await p.start('AC-1'); await p.start('AC-2');
    p.codexLog('AC-1', { models, end: null });
    p.codexLog('AC-2', { end: null });
    p.settle();
    t(`DS-2092 AC3 a Codex attempt whose session log ${name} is stopped, and no new attempt starts`, [p.ended.length, p.tk('AC-1').state, p.tk('AC-2').state, p.offer('AC-3').arm, why.test(p.offer('AC-3').why), p.offer('AC-13').arm], [1, 'triaged', 'running', null, true, null]);
    p.settle();
    t('DS-2092 AC3 and it has failed, its reservation kept as its cost is not known', [p.last().status, p.spend()], ['failed', 8]);
  }
  const p = codexTrial();
  await p.start('AC-1');
  p.codexLog('AC-1', { models: [], end: null });
  p.settle();
  t('DS-2092 AC3 one that has named none yet, its wait not over, runs on', [p.ended.length, p.tk('AC-1').state, p.offer('AC-2').arm], [0, 'running', 'pilot']);
  const gone = codexTrial();
  await gone.start('AC-1');
  gone.codexLog('AC-1', { models: [], end: 'failed', usd: null });
  gone.tk('AC-1').state = 'failed';
  gone.settle();
  t('DS-2092 AC3 so is one codex\'s own start check ended, having named none', [gone.last().status, gone.last().identity, gone.offer('AC-2').arm], ['failed', 'unproven', null]);
}
{
  // How an attempt ends: by its patch, which the pass publishes, or by its subscription.
  const p = codexTrial();
  await p.start('AC-1');
  p.codexLog('AC-1');
  p.park('AC-1');
  p.settle();
  t('DS-2092 AC2 an attempt is open until the pass has published its patch', [p.last() ?? null, p.offer('AC-1').why], [null, 'AC-1 has an attempt that is not settled']);
  Object.assign(p.tk('AC-1'), { state: 'done', park: null });
  p.settle();
  t('DS-2092 AC2 and has completed once it is, at its cost', [p.last().status, p.last().identity, p.spend()], ['completed', 'matched', 1]);
  const refused = codexTrial();
  await refused.start('AC-1');
  refused.codexLog('AC-1');
  refused.park('AC-1', 'codex: its checks failed');
  refused.settle();
  t('DS-2092 AC2 one whose patch the pass would not publish has failed, and waits for the person as any does', [refused.last().status, refused.requeued], ['failed', []]);
  for (const [name, log, status] of [['its subscription\'s limit ended', { end: 'limit' }, 'cut_short'], ['a hold kept from starting', { models: [], end: 'held', started: false, usd: null }, 'not_run'], ['a restart ended', { end: null }, 'cut_short'], ['its budget ended', { end: 'budget' }, 'failed']]) {
    const q = codexTrial({ approval: { cap_usd: 20 } });
    await q.start('AC-1');
    q.codexLog('AC-1', log);
    Object.assign(q.tk('AC-1'), { state: 'parked', park: { question: 'waits' }, login: { codex: { name: 'cx' } } });
    q.settle();
    t(`DS-2092 a Codex attempt ${name} is ${status}, and its repair starts again rather than wait for Codex`, [q.last().status, q.requeued, q.offer('AC-1').arm], [status, ['requeue AC-1'], 'pilot']);
  }
}
{
  // One computer, one pair at a time: a Claude-only trial to its end, then a Codex one in the same folder.
  const pair = { cases: [FX.plan.cases[0]], thresholds: { ...FX.plan.thresholds, min_pairs: 1 } };
  const finish = (p, end) => {
    Object.assign(process.env, { DESK_AUTOPILOT_STATE: p.state, DESK_QUEUE: join(p.state, 'queue.json') });
    end('AC-1'); p.end('AC-11', { model: OPUS, usd: 2, ms: 60 * MIN });
    p.at.now += 60 * MIN;
    p.settle(); merge(p, 'AC-1', 1); merge(p, 'AC-11', 2);
    p.tk('AC-1').fix_tries.push(repair(START + 40 * MIN));
    writeFileSync(join(p.state, 'review-misses.jsonl'), '{"pr":1,"misses":[]}\n{"pr":2,"misses":[{"kind":"docs"}]}\n');
    put(process.env.DESK_QUEUE, p.Q);
  };
  const first = trial({ plan: pair });
  await first.start('AC-1'); await first.start('AC-11');
  first.settle();
  t('DS-2092 AC1 a trial still running keeps no report', readReport(first.out, first.plan.digest), null);
  finish(first, (key) => first.end(key));
  first.settle();
  const kept = readReport(first.out, first.plan.digest);
  t('DS-2092 AC1 the pass keeps the report of one that has finished, though it did not pass, and says so', [kept.report.verdict, kept.report.plan.route, first.report.advanced.filter((l) => /its report is kept \(blocked\)/.test(l)).length], ['blocked', ROUTE, 1]);
  const savedAt = () => { first.at.now += MIN; first.settle(); return readReport(first.out, first.plan.digest).saved_at; };
  const same = savedAt();
  writeFileSync(join(first.state, 'review-misses.jsonl'), '{"pr":1,"misses":[]}\n');
  t('DS-2092 it is worked out again only where what it is made from has changed, and said once', [same === kept.saved_at, savedAt() === iso(first.at.now), first.report.advanced.filter((l) => /its report is kept/.test(l)).length], [true, true, 1]);
  const lost = trial({ plan: pair });
  await lost.start('AC-1'); await lost.start('AC-11');
  lost.end('AC-1');
  lost.at.now += 60 * MIN;
  lost.settle(); merge(lost, 'AC-1', 1); lost.settle();
  t('DS-2092 AC1 nor does one with a control that never ended, though its repair has', [lost.ledger().filter((r) => r.kind === 'end').map((r) => r.ticket), readReport(lost.out, lost.plan.digest)], [['AC-1'], null]);

  const p = codexTrial({ kept: null, plan: pair });
  writeReport(p.out, kept.report, { stamp: kept.stamp, now: START });
  await p.start('AC-1'); await p.start('AC-11');
  finish(p, (key) => { p.codexLog(key); Object.assign(p.tk(key), { state: 'done' }); });
  p.settle();
  const r = pilotReport({ ...p.opts, fx: { gbp: 1, as_of: '2026-12-20' } }), side = ({ gbp, hours, rework, accepted_heads, quality }) => [gbp, hours, rework, accepted_heads, quality];
  t('DS-2092 AC4 a finished Codex trial\'s report sets Codex beside its Claude control on cost, time, fix tries and outcome', [r.plan.route, r.plan.control_route, side(r.arms.pilot), side(r.arms.control), r.evidence.missing], [CODEX, FX.plan.control_route, [1, 0.5, 1, 1, 1], [2, 1, 0, 1, 0], {}]);
  t('DS-2092 AC4 in print too', ['pilot: 1 accepted head(s)', 'control: 1 accepted head(s)', '(£1)', '(£2)', 'rework rounds a ticket 1', 'rework rounds a ticket 0'].filter((s) => !renderPilot(r).join('\n').includes(s)), []);
  t('DS-2092 AC5 and it is kept beside the Claude-only one, for live routing to read', [readReport(p.out, p.plan.digest).report.plan.route, readReport(p.out, first.plan.digest).report.plan.route], [CODEX, ROUTE]);
}

// ---- its starts are no evidence for the levers ------------------------------------------------------------------------
{
  const line = (routerTrial) => JSON.parse(spawnLine({ ticket: 'A', session: 's', stage: 'task', model: 'sonnet', routerTrial, installed: null, levers: { on: [], unknown: [] }, claude: null, fingerprints: { fp: null, missing: [] } }));
  t('a trial start says which side it is, and another says nothing', [line('pilot').router_trial, 'router_trial' in line(null)], ['pilot', false]);
  t('its model was the trial\'s to choose, not the worker-model lever\'s', [modelStep(line('control')), modelStep(line(null))], ['router-trial', null]);
  const registry = { effort: { mechanism: { starts: ['task'] } } }, row = (more) => ({ pin: { arms: { effort: 'high' } }, start_records: [{ stage: 'task', effort: 'low', ...more }] });
  t('nor is it a start of the effort lever\'s arm', [effortProof([row({ router_trial: 'pilot' })], ['high'], registry).high.starts, effortProof([row({})], ['high'], registry).high.mismatched], [0, 1]);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
