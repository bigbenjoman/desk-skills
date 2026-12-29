// suite: router trial in the pass (review repairs on the approved route, their controls, stops, give-backs, outcomes, progress)
// layer: L2
// covers: desk/bin/pass/router-trial-run.mjs desk/bin/model-router-pilot.mjs desk/bin/worker-cost.mjs desk/bin/launched-model.mjs desk/bin/phase0-report.mjs
// Synthetic approvals only, signed by a key made here. No worker is started: a session is the log it would have left.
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
const { LIVE_ADAPTER, pilotReport, pilotStart, replayPilot, trialProgress } = await import(join(BIN, 'model-router-pilot.mjs'));
const { approvalPath, ledgerState, readLedger } = await import(join(BIN, 'model-router-paid.mjs'));
const { planDigest } = await import(join(BIN, 'model-router-report.mjs'));
const { checkPolicy } = await import(join(BIN, 'model-router.mjs'));
const { effortProof, modelStep } = await import(join(BIN, 'launched-model.mjs'));
const { spawnLine } = await import(join(BIN, 'phase0-report.mjs'));
const { stable } = await import(join(BIN, 'desk-ci.mjs'));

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
  const log = (key, sid, { model = SONNET, said = 'AUTOPILOT_DONE: pr=7 jira=none', usd = 1, ms = 30 * MIN, round = 0, from = at.now, more = [] } = {}) => writeFileSync(join(state, 'logs', `${key}.log${round ? `.round${round}` : ''}`), [
    { type: 'desk_spawn', session: sid, stage: 'task', model: 'default', effort: 'default', at: iso(from) }, ...(model ? [{ type: 'system', subtype: 'init', session_id: sid, model }] : []), ...more,
    ...(said ? [{ type: 'assistant', session_id: sid, message: { content: [{ type: 'text', text: said }] } }] : []),
    ...(usd == null ? [] : [{ type: 'result', session_id: sid, duration_ms: ms, total_cost_usd: usd, modelUsage: { [model]: { inputTokens: 10, outputTokens: 10 } } }])].map((d) => JSON.stringify(d)).join('\n'));
  const tk = (key) => Q.tickets[key];
  // One start as pass.mjs makes it: the offer, the reservation, its running record, and a control's line once it runs.
  const start = (key, sid = `s-${key}`) => {
    const offer = TR.trialOffer(ctx, tk(key));
    if (offer?.arm === 'pilot') offer.preflight_usd = 0;
    if (!offer?.arm ||!TR.trialBegin(ctx, tk(key), offer, sid)) return offer;
    Object.assign(tk(key), { state: 'running', session_id: sid });
    TR.trialStarted(ctx, tk(key), offer, { sid, model: offer.model ?? 'opus', at: iso(at.now) });
    return offer;
  };
  const end = (key, how = {}) => { log(key, tk(key).session_id, how); tk(key).state = 'done'; };
  return { out, plan, state, at, Q, ctx, tk, heads, moved, ended, report, approve, log, start, end, settle: () => TR.settleTrial(ctx), ledger: () => readLedger(out),
    offer: (key) => TR.trialOffer(ctx, tk(key)), kinds: () => readLedger(out).map((r) => r.kind), last: () => readLedger(out).filter((r) => r.kind === 'attempt').at(-1)?.record,
    opts: { ...ctx.pilotOpts, out }, spend: () => ledgerState(readLedger(out)).total };
}
const REVOKED = { revoked_at: '2026-12-21T11:00:00.000Z' };

// ---- AC1, AC2: what starts on the trial -------------------------------------------------------------------
{
  const p = trial();
  const a = p.start('AC-1');
  t('AC1 an approved review repair starts on the plan\'s model and effort', a.env, { AUTOPILOT_ROUTER_TRIAL: 'pilot', AUTOPILOT_MODEL: SONNET, AUTOPILOT_EFFORT: 'high' });
  t('AC1 and is a trial attempt: its reservation, then the session it was started as', p.ledger().map((r) => [r.kind, r.attempt_id, r.session ?? null]), [['reserve', 'AC-1.pilot.1.build', null], ['launch', 'AC-1.pilot.1.build', 's-AC-1']]);
  t('AC1 the pass\'s line names it', TR.trialLine(a), ' (router trial attempt AC-1.pilot.1.build)');
  const b = p.start('AC-11');
  t('AC2 its control sets no model of the trial\'s, and is recorded with its pair', [b.arm, b.env, p.ledger().at(-1)], ['control', { AUTOPILOT_ROUTER_TRIAL: 'control' },
    { kind: 'control', plan_digest: p.plan.digest, ticket: 'AC-11', pair: 'AC-1', session: 's-AC-11', model: 'opus', ready_at: iso(START - 10 * MIN), at: iso(START) }]);
  p.tk('AC-11').state = 'triaged';
  t('AC2 a control is one start: its next repair is an ordinary one', p.offer('AC-11'), null);
  t('AC2 it reserves nothing', p.spend(), 4);
  p.settle();
  t('a running attempt drains no one and settles nothing', [p.kinds(), p.report.advanced], [['reserve', 'launch', 'control'], []]);
}

// ---- AC3, AC4: what does not --------------------------------------------------------------------------------
{
  for (const [name, how, why] of [
    ['no approval', { approval: false }, /there is no approval/], ['a revoked one', { approval: REVOKED }, /was revoked/],
    ['an expired one', { approval: { expires_at: '2026-12-21T11:59:00.000Z' } }, /expired/],
    ['one that names a sandbox adapter', { approval: { adapter: 'fixture-worker' } }, /this start would run on desk-worker/],
    ['a route the pass cannot launch', { plan: { route: 'codex/gpt-6.1-sol@codex:high' } }, /on Claude alone/],
  ]) {
    const p = trial(how), offers = ['AC-1', 'AC-11'].map((k) => p.start(k));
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
  const cost = (usd) => ({ usd, turns: 1, skipped: false });
  const run = async (offer, vars, answers) => {
    const asked = [];
    let started = null;
    const pre = await TR.trialPreflight(offer, 'opus', async (v, env) => { asked.push(env.AUTOPILOT_MODEL ?? null); const a = answers.shift(); started = { ...env, AUTOPILOT_MODEL: a.model ?? env.AUTOPILOT_MODEL }; return { failure: null, limit: false, cost: cost(1), ...a }; }, () => started)(vars);
    budget = started.AUTOPILOT_BUDGET_USD ?? null;
    return [asked, offer?.arm ?? null, pre.cost.usd];
  };
  let budget = null;
  const fresh = () => trial().offer('AC-1');
  t('AC1 a trial model that passes is the one preflight made', await run(fresh(), {}, [{}]), [[SONNET], 'pilot', 1]);
  t('AC6 its worker gets the attempt\'s limit less the headroom and what its preflight cost', budget, '2.6');
  await run(fresh(), {}, [{ cost: { usd: null, turns: null, skipped: true } }]);
  t('AC6 a preflight that was skipped cost nothing', budget, '3.6');
  t('AC6 one that does not say what it cost leaves no budget to hold it to, so it is no attempt', [await run(fresh(), {}, [{ cost: cost(null) }, {}]), budget], [[[SONNET, null], null, null], null]);
  t('AC6 nor is one whose preflight took all of its limit', [await run(fresh(), {}, [{ cost: cost(3.6) }, {}]), budget], [[[SONNET, null], null, 4.6], null]);
  t('one refused at the trial model\'s own limit holds nothing: the start goes on as an ordinary one', await run(fresh(), {}, [{ limit: true, failure: 'limit', limitDetails: { type: 'seven_day_sonnet' } }, {}]), [[SONNET, null], null, 2]);
  t('one the CLI cannot start on is no attempt: the start goes on as an ordinary one, both costs counted', await run(fresh(), {}, [{ failure: 'MODEL FAIL' }, {}]), [[SONNET, null], null, 2]);
  t('nor is one at its own weekly limit, which would run on Opus', await run(fresh(), {}, [{ model: 'opus' }, {}]), [[SONNET, null], null, 2]);
  t('a login at its limit waits, and is still an attempt', await run(fresh(), {}, [{ limit: true, failure: 'limit', limitDetails: { type: 'seven_day' } }]), [[SONNET], 'pilot', 1]);
  t('a start on Codex or OpenCode Go is none', [await run(fresh(), { AUTOPILOT_CODEX_HOME: '/c' }, [{}]), await run(fresh(), { AUTOPILOT_GO_KEY: '/k' }, [{}])], [[[null], null, 1], [[null], null, 1]]);
  const p = trial();
  t('AC2 a control runs on the model this repo configures, whatever its own levers drew', await run(p.offer('AC-11'), {}, [{}]), [['opus'], 'control', 1]);
  t('a start with nothing to say of the trial is preflighted as before', await run(null, {}, [{}]), [[null], null, 1]);
}

// ---- AC5: another model ---------------------------------------------------------------------------------------
{
  const p = trial();
  p.start('AC-1'); p.start('AC-2');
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
  killed.start('AC-1');
  writeFileSync(join(killed.state, 'logs', 'AC-1.log'), `${JSON.stringify({ type: 'desk_spawn', session: 's-AC-1', stage: 'task', at: iso(START) })}\nWorker held: Claude reported an unapproved model\n`);
  killed.tk('AC-1').state = 'failed';
  killed.settle();
  t('AC5 one desk\'s own wrapper ended for naming another family stops the trial too', [killed.last().status, killed.offer('AC-2').arm], ['failed', null]);

  const stubborn = trial();
  stubborn.start('AC-1');
  stubborn.log('AC-1', 's-AC-1', { model: OPUS, said: null, usd: null });
  stubborn.ctx.endProcs = () => ({ ended: [], left: [9] });
  stubborn.settle();
  t('AC5 one that outlives its stop keeps its ticket, and still no new attempt starts', [stubborn.tk('AC-1').state, stubborn.offer('AC-2').arm], ['running', null]);
}

// ---- AC6: the ceiling and the abort count -----------------------------------------------------------------------
{
  const p = trial();
  p.start('AC-1'); p.start('AC-2');
  t('AC6 with the approved 10 USD committed, the third repair starts as usual', [p.spend(), p.offer('AC-3').arm, /does not fit what is left/.test(p.offer('AC-3').why)], [8, null, true]);
  const f = trial({ approval: { cap_usd: 20 } });
  for (const k of ['AC-1', 'AC-2']) { f.start(k); f.end(k, { said: 'AUTOPILOT_PARK: which way?' }); }
  f.settle();
  t('AC6 at the plan\'s abort count no new attempt starts, on the next pass or later', [f.offer('AC-3').arm, /2 attempt\(s\) failed/.test(f.offer('AC-3').why), f.offer('AC-13').arm], [null, true, null]);
  const late = trial();
  const offer = late.offer('AC-1');
  late.approve(REVOKED);
  t('AC3 an approval revoked between the offer and the start starts nothing, and the next pass decides it again', [TR.trialBegin(late.ctx, late.tk('AC-1'), offer, 's'), late.report.waits.length, late.kinds(), late.offer('AC-1').arm], [false, 1, [], null]);
  const swapped = trial(), old = swapped.offer('AC-1');
  const body = { ...swapped.plan, limits: { ...swapped.plan.limits, attempt_usd: 2 } }, next = { ...body, digest: planDigest(body) };
  put(join(swapped.out, 'plan.json'), next);
  swapped.approve({ plan_digest: next.digest });
  t('AC6 nor does one offered under a plan another approved one has replaced since, which would run on the old limit', [TR.trialBegin(swapped.ctx, swapped.tk('AC-1'), old, 's'), swapped.kinds(), swapped.offer('AC-1').attempt_usd], [false, [], 2]);
}

// ---- a session cut short, or that never was --------------------------------------------------------------------
{
  const p = trial();
  p.start('AC-1');
  p.log('AC-1', 's-AC-1', { said: null, usd: 0.5 });
  Object.assign(p.tk('AC-1'), { state: 'triaged', resume: 'usage', resume_why: 'limit' });
  p.settle();
  t('a session a usage limit ended is no failure of the route, costs what it cost, and is never resumed', [p.last().status, p.spend(), p.tk('AC-1').resume], ['cut_short', 0.5, null]);
  p.heads['AC-1'] = '7'.repeat(40);
  t('one retry is the plan\'s, from the commit the last attempt left', [p.last().left, p.offer('AC-1').why], [FX.plan.cases[0].head, `AC-1 is no longer at ${FX.plan.cases[0].head}`]);
  p.heads['AC-1'] = FX.plan.cases[0].head;
  t('and starts there', p.start('AC-1', 's2').attempt_id, 'AC-1.pilot.2.build');

  const pushed = trial();
  pushed.start('AC-1');
  pushed.heads['AC-1'] = '7'.repeat(40);
  pushed.settle();
  t('an attempt\'s own push to its pull request is no stop', [pushed.kinds(), pushed.offer('AC-2').arm], [['reserve', 'launch'], 'pilot']);
  pushed.log('AC-1', 's-AC-1', { said: null, usd: 3.6 });
  Object.assign(pushed.tk('AC-1'), { state: 'triaged', resume: 'budget' });
  pushed.settle();
  t('one stopped at its budget has used its attempt, and gets no more of it', [pushed.last().left, pushed.tk('AC-1').resume], ['7'.repeat(40), null]);
  t('its retry starts from the commit it pushed', pushed.offer('AC-1').arm, 'pilot');

  const none = trial();
  const offer = Object.assign(none.offer('AC-1'), { preflight_usd: 0.25 });
  TR.trialBegin(none.ctx, none.tk('AC-1'), offer, 's');
  none.settle();
  t('one whose worker is still starting is out of sight, not ended', none.kinds(), ['reserve', 'launch']);
  TR.trialVoid(none.ctx, offer);
  none.settle();
  t('one that never started costs its preflight alone and stops nothing', [none.last().status, none.spend(), none.offer('AC-2').arm], ['not_run', 0.25, 'pilot']);
  const dead = trial(), began = Object.assign(dead.offer('AC-1'), { preflight_usd: 0.25 });
  TR.trialBegin(dead.ctx, dead.tk('AC-1'), began, 's');
  dead.log('AC-1', 's', { model: null, said: null, usd: null });
  dead.settle();
  t('nor does one whose worker ended before its session began', [dead.last().status, dead.spend()], ['not_run', 0.25]);
  const other = trial();
  other.tk('AC-9').resume = 'usage'; other.tk('AC-9').session_id = 'mine';
  other.start('AC-1'); other.settle();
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
  p.start('AC-1'); p.start('AC-11');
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
  one.start('AC-1'); one.start('AC-11');
  one.end('AC-1', { usd: 1 }); one.end('AC-11', { model: OPUS, usd: 2, ms: 60 * MIN });
  one.at.now += 60 * MIN;
  one.settle(); merge(one, 'AC-1', 1); merge(one, 'AC-11', 2); one.settle();
  put(join(one.state, 'queue.json'), one.Q);
  writeFileSync(join(one.state, 'review-misses.jsonl'), '{"pr":1,"misses":[]}\n{"pr":2,"misses":[{"kind":"docs"}]}\n');
  Object.assign(process.env, { DESK_AUTOPILOT_STATE: one.state, DESK_QUEUE: join(one.state, 'queue.json') });
  const r = pilotReport({ ...one.opts, fx: { gbp: 1, as_of: '2026-12-20' } });
  t('AC8 the report reads the repair\'s own cost and time, without the build before it, and what escaped', [r.arms.pilot.gbp, r.arms.pilot.hours, r.arms.control.gbp, r.arms.control.hours, r.arms.control.escaped, r.evidence.missing], [1, 0.5, 2, 1, 1, {}]);

  const old = trial();
  old.tk('AC-1').merged_at = iso(START - 200 * MIN);
  old.start('AC-1'); old.end('AC-1'); old.settle();
  t('a merge before the trial\'s start is not its outcome', old.kinds().includes('end'), false);
  Object.assign(old.tk('AC-1'), { merged_at: null, result: { pr: 7 }, pr_status: { pr: 7, state: 'CLOSED' } });
  old.settle();
  t('one closed unmerged ended with nothing accepted', old.ledger().at(-1).outcome.accepted_head, null);
  // A pass names github-automerge for any merge it finds no maker of, so only the merge log's armed line tells them apart.
  const head = '1'.padStart(40, 'a'), armed = { event: 'armed', repo: 'Acme/app', pr: 1, sha: head, by: 'merge-driver acme', at: iso(START) };
  const gateOf = (log, by = 'github-automerge') => {
    logged(log);
    const p2 = trial();
    p2.start('AC-1'); p2.end('AC-1'); p2.settle();
    merge(p2, 'AC-1', 1, by ? { merge: { by, pr: 1, head_sha: head, at: iso(p2.at.now) } } : { merge: null }); p2.settle();
    const { accepted_head, gate } = p2.ledger().at(-1).outcome;
    return [accepted_head, gate?.passed ?? null];
  };
  t('AC7 one merged by hand has no verified head, whatever name it is logged under', [null, 'github-automerge', 'github ben', 'unknown', 'hand', 'other'].map((by) => gateOf([], by)), Array(6).fill([null, null]));
  t('AC7 one a desk merger merged at the head it claimed passed desk\'s gate', gateOf([claimed(1)], DRIVER), [head, true]);
  t('AC7 one GitHub merged at a head pushed after the claim, or after its claim was given up, did not', [gateOf([claimed(1, { sha: 'b'.repeat(40) })], DRIVER), gateOf([claimed(1), claimed(1, { event: 'failed' })], DRIVER)], [[null, null], [null, null]]);
  t('AC7 one GitHub merged at the head desk armed it at passed desk\'s gate', gateOf([armed]), [head, true]);
  t('AC7 one disarmed since, or armed at another head, did not', [gateOf([armed, { ...armed, event: 'disarmed' }]), gateOf([{ ...armed, sha: 'b'.repeat(40) }])], [[null, null], [null, null]]);
  logged([claimed(1), claimed(2)]);
}

// ---- AC9: how far it has got ---------------------------------------------------------------------------------------
{
  const p = trial();
  const seen = () => trialProgress(p.opts);
  t('AC9 an approved trial not yet started shows its pairs and its limit', seen(), { state: 'running', finished: 0, needed: 3, spent_usd: 0, limit_usd: 10 });
  p.start('AC-1'); p.start('AC-11'); p.end('AC-1', { usd: 1.25 });
  p.at.now += 60 * MIN;
  merge(p, 'AC-1', 1); p.settle();
  t('AC9 a pair is finished only once both have ended, and what was spent is what attempts cost', [seen().finished, seen().spent_usd], [0, 1.25]);
  p.end('AC-11', { model: OPUS }); merge(p, 'AC-11', 2); p.settle();
  t('AC9 then it is', [seen().finished, seen().state], [1, 'running']);
  p.approve(REVOKED);
  t('AC9 revoked, it still says how far it got, stopped', [seen().state, seen().finished], ['stopped', 1]);
  t('AC9 with no plan, an unapproved one or one of another activity there is nothing to show', [trialProgress({ ...p.opts, out: join(dir, 'none') }), trialProgress(trial({ approval: false }).opts), trialProgress(trial({ plan: { activity: 'build' } }).opts)], [null, null, null]);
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
