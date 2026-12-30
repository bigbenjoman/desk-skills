// suite: live model routing (the approval and its refusals, the chosen route, the next one, the hold, the limits, turning it off)
// layer: L1
// covers: desk/bin/model-router-live.mjs desk/bin/pass/router-live-run.mjs desk/bin/pass/router-trial-run.mjs desk/bin/levers.mjs desk/bin/model-router-report.mjs
// A made-up queue and pilot report. No worker is started: a session is the log it would have left.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'desk', 'bin');
const dir = scratch('rlive-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(dir, 'home'), DESK_USAGE_DIR: join(dir, 'usage'), DESK_CONFIG_ROOT: join(dir, 'config'), DESK_MERGE_LOG: join(dir, 'merges.jsonl') });
const RL = await import(join(BIN, 'pass', 'router-live-run.mjs'));
const { approveLive, endLive, liveDir, liveStanding } = await import(join(BIN, 'model-router-live.mjs'));
const { append, approvalPath, readLedger } = await import(join(BIN, 'model-router-paid.mjs'));
const { pilotCohort } = await import(join(BIN, 'model-router-report.mjs'));
const { checkPolicy } = await import(join(BIN, 'model-router.mjs'));
const { modelStep } = await import(join(BIN, 'launched-model.mjs'));
const { writeReport } = await import(join(BIN, 'router-codex.mjs'));
const { whyCode } = await import(join(BIN, 'pass-decisions.mjs'));
const levers = await import(join(BIN, 'levers.mjs'));

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const FX = JSON.parse(readFileSync(join(HERE, 'fixtures', 'model-router-pilot.json'), 'utf8'));
const ROUTE = FX.plan.route, OTHER = FX.plan.control_route, SONNET = 'claude-sonnet-5-6', OPUS = 'claude-opus-5-5', REPO = FX.plan.repo;
const START = Date.parse('2026-12-21T12:00:00.000Z'), MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const passing = (over = {}, plan = {}) => ({ verdict: 'ready_for_decision', blocks: [], plan: { digest: 'd'.repeat(16), repo: REPO, activity: 'repairs', arm: 'control', route: ROUTE, control_route: OTHER, thresholds: FX.plan.thresholds, ...plan }, ...over });
const POLICY = checkPolicy({ ...FX.policy, activities: { repairs: { routes: [OTHER, ROUTE] } } });

let n = 0;
// Live routing of its own over a made-up queue, approved unless `on` is false.
function live({ on = true, cap = 10, report = passing() } = {}) {
  const out = join(dir, `live-${++n}`), state = `${out}-state`, at = { now: START };
  for (const d of [out, join(state, 'logs'), join(state, 'workers')]) mkdirSync(d, { recursive: true });
  const approve = () => approveLive({ repo: REPO, activity: 'repairs', cap_usd: cap, report, out, now: new Date(at.now) });
  if (on) approve();
  const fix = (more = {}) => ({ kind: 'review', try: 1, of: 2, pr: 7, at: iso(START - 10 * MIN), ...more });
  const Q = { version: 1, tickets: Object.fromEntries(['A-1', 'A-2', 'A-3', 'A-4'].map((key) => [key, { key, state: 'triaged', session_id: null, resume: null, fix: fix() }])) };
  const stands = { [ROUTE]: { allowance: 'ok' }, [OTHER]: { allowance: 'ok' } }, sensitive = {}, ended = [];
  const report_ = { advanced: [], recovered: [], failed: [], waits: [], say: (cause, line) => report_.waits.push(line) };
  const ctx = { state, dry: false, GH_REPO: 'acme/app', queue: () => Q, report: report_, liveOut: out, pilotOut: `${out}-pilot`, processRows: () => [], endProcs: (target) => { ended.push(target); return { left: [] }; },
    q: (_set, key, ...pairs) => { for (const p of pairs) { const i = p.indexOf('='), v = p.slice(i + 1); Q.tickets[key][p.slice(0, i)] = v === 'null' ? null : v; } },
    pilotOpts: { repo: REPO, now: () => at.now, policy: POLICY, standing: (c) => stands[c.route] ?? { allowance: 'ok' }, facts: (k) => ({ sensitivity: sensitive[k] ?? 'ordinary' }) } };
  const tk = (key) => Q.tickets[key];
  const log = (key, sid, { model = SONNET, said = 'AUTOPILOT_DONE: pr=7 jira=none', usd = 1 } = {}) => writeFileSync(join(state, 'logs', `${key}.log`), [
    { type: 'desk_spawn', session: sid, stage: 'task', effort: 'high', at: iso(at.now) }, ...(model ? [{ type: 'system', subtype: 'init', session_id: sid, model }] : []),
    ...(said ? [{ type: 'assistant', session_id: sid, message: { content: [{ type: 'text', text: said }] } }] : []),
    ...(usd == null ? [] : [{ type: 'result', session_id: sid, duration_ms: MIN, total_cost_usd: usd, modelUsage: { [model]: { inputTokens: 10, outputTokens: 10 } } }])].map((d) => JSON.stringify(d)).join('\n'));
  const offer = (key, opts) => RL.routerOffer(ctx, tk(key), opts);
  // -> the models asked for, and what limitPreflight's answer became
  const preflight = async (key, o, { answers = [], vars = {}, sid = `s-${key}` } = {}) => {
    const asked = [];
    let env = {};
    const pre = await RL.routerPreflight(ctx, tk(key), o, { sid, base: 'opus' }, async (v, own) => {
      asked.push(own.AUTOPILOT_MODEL ?? null);
      const { model, ...a } = answers.shift() ?? {};
      env = { ...own, ...(model ? { AUTOPILOT_MODEL: model } : {}) };
      return { failure: null, limit: false, cost: { usd: 0.5, turns: 1, skipped: false }, ...a };
    }, () => env)(vars);
    return { asked, pre, started: RL.routerHeld(o, { pre, pick: {}, wait: null }) };
  };
  const start = async (key, sid = `s-${key}`) => {
    const o = offer(key);
    if (o?.arm !== 'live' || o.hold) return o;
    await preflight(key, o, { sid });
    if (RL.routerBegin(ctx, tk(key), o)) Object.assign(tk(key), { state: 'running', session_id: sid });
    return o;
  };
  const end = (key, how = {}) => { log(key, tk(key).session_id, how); tk(key).state = 'done'; };
  return { out, state, at, Q, ctx, tk, stands, sensitive, ended, report: report_, approve, log, offer, preflight, start, end, fix, settle: () => RL.settleRouter(ctx), ledger: () => readLedger(out), kinds: () => readLedger(out).map((r) => r.kind).filter((k) => k !== 'preflight'), off: () => endLive({ repo: REPO, out, now: new Date(at.now) }) };
}
const ENV = (model) => ({ AUTOPILOT_ROUTER_TRIAL: 'live', AUTOPILOT_MODEL: model, AUTOPILOT_EFFORT: 'high' });

// ---- AC1: off without an approval ------------------------------------------------------------------------
{
  const p = live({ on: false });
  p.settle();
  t('AC1 with no approval a repair is not looked at, and a pass writes nothing', [RL.routerNamed(p.ctx, p.tk('A-1')), p.offer('A-1'), existsSync(join(p.out, 'paid')), p.report], [null, null, false, { advanced: [], recovered: [], failed: [], waits: [] }]);
  t('AC1 nor is its preflight changed', (await p.preflight('A-1', null)).asked, [null]);
  writeFileSync(approvalPath(p.out), '{"v":1,"repo":"acme__widgets"}');
  p.settle();
  t('AC1 a file that is no whole approval turns nothing on, and the pass says so', [p.offer('A-1'), /cannot be used/.test(p.report.waits[0])], [null, true]);
  const fable = live();
  writeFileSync(approvalPath(fable.out), JSON.stringify({ ...liveStanding(fable.out).approval, routes: ['claude/claude-fable-5-2@claude-code:high'] }));
  t('AC4 nor does one that names Fable', fable.offer('A-1'), null);
}

// ---- AC2: what starts on the router's route ----------------------------------------------------------------
{
  const p = live();
  const o = await p.start('A-1');
  t('AC2 an approved repair starts on the route that passed its pilot, at its effort', [o.arm, o.route, o.env], ['live', ROUTE, ENV(SONNET)]);
  t('AC6 its start is one line, naming the route', p.ledger().filter((r) => r.kind !== 'preflight').map((r) => [r.kind, r.ticket, r.session, r.route, r.passed_over]), [['start', 'A-1', 's-A-1', ROUTE, []]]);
  t('AC6 the pass\'s line says what chose it, and it is no evidence for the worker-model lever', [RL.routerLine(o), modelStep({ router_trial: 'live' })], [` (live routing chose ${ROUTE})`, 'router-trial']);
  for (const [name, fix] of [['a build', null], ['a red check\'s fix', p.fix({ kind: 'checks' })], ['a review of a head', p.fix({ kind: 'rereview' })], ['a repair already finished', p.fix({ finished: iso(START) })]]) {
    t(`AC2 ${name} is other work, and is left alone`, RL.routerNamed(p.ctx, { key: 'A-2', fix }), null);
  }
  t('AC2 a repair on a cloud session\'s pull request is covered too', p.offer('A-2', { cloud: true }).route, ROUTE);
  p.ctx.pilotOpts.repo = 'acme__other';
  t('AC2 another repo\'s repair is left alone', p.offer('A-2'), null);
  p.ctx.pilotOpts.repo = REPO; p.ctx.dry = true;
  t('a dry run chooses nothing', p.offer('A-2'), null);
  p.ctx.dry = false;
  p.sensitive['A-2'] = 'sensitive';
  t('AC2 sensitive files no approved route may take start as before, saying why', [p.offer('A-2').arm, /are sensitive/.test(RL.routerLine(p.offer('A-2')))], [null, true]);
  p.ctx.pilotOpts.policy = { invalid: 'policy_absent' };
  t('AC2 router settings that cannot be used approve no route, so the repair is held, saying why', [p.offer('A-3').arm, /policy_absent/.test(p.offer('A-3').hold)], ['live', true]);
}

// ---- AC3: asking for it ---------------------------------------------------------------------------------------
{
  const ask = (report, over = {}) => { const p = live({ on: false }); return [approveLive({ repo: REPO, activity: 'repairs', cap_usd: 10, report, out: p.out, ...over }).refused ?? null, existsSync(approvalPath(p.out))]; };
  const blocked = { verdict: 'blocked', blocks: [{ type: 'quality_gate', why: 'AC-3 failed its gate' }] };
  t('AC3 a report that is not a pass is refused with its reasons, and nothing is written', ask(passing(blocked)), ['the pilot report is not a pass (blocked): quality_gate: AC-3 failed its gate', false]);
  t('AC3 so is one of no plan', ask({ plan: null, verdict: 'blocked', blocks: [{ type: 'evidence_incomplete', why: 'no plan' }] })[1], false);
  t('one that names neither of the router\'s picks is refused', ask(passing({}, { arm: null })), ['the pilot report does not say which of the router\'s picks it tested', false]);
  t('so are one of another repo, other work, no spending limit, and a route desk cannot start', [ask(passing({}, { repo: 'acme__other' })), ask(passing(), { activity: 'build' }), ask(passing(), { cap_usd: NaN }), ask(passing({}, { route: 'codex/gpt-6.1-sol@codex:high' })), ask(passing({}, { route: 'claude/claude-fable-5-2@claude-code:high' }))].map(([why, wrote]) => [typeof why, wrote]), Array(5).fill(['string', false]));
  const p = live();
  t('one repo at a time: another is refused until it is turned off', [/one repo is allowed at a time/.test(approveLive({ repo: 'acme__other', activity: 'repairs', cap_usd: 1, report: passing({}, { repo: 'acme__other' }), out: p.out }).refused), !!p.off() && !!approveLive({ repo: 'acme__other', activity: 'repairs', cap_usd: 1, report: passing({}, { repo: 'acme__other' }), out: p.out }).approval], [true, true]);

  const cohort = (activity) => pilotCohort({ ...FX.plan, activity, digest: 'x' }, { outcomes: { records: [], unreadable: 0 }, costs: new Map(FX.plan.cases.flatMap((c) => [c.ticket, c.control]).map((k) => [k, { runs: 0, usd: null, ms: null, why: ['no_run'] }])), stops: [], debits: { reconciled: true, attempts: [], held_usd: 0 }, fx: FX.fx ?? { gbp: 0.8, as_of: '2026-12-20' } }).plan.arm;
  t('a pilot report names the router\'s pick it tested, and none for builds, which either pick may make', [cohort('repairs'), cohort('build')], ['control', null]);
}

// ---- AC3 at the command, which only a person at a terminal can turn on -------------------------------------------
{
  const cfg = join(process.env.DESK_CONFIG_ROOT, 'repos', REPO);
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.md'), '# desk config\n\n## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n');
  const route = (what, over = {}) => { try { return levers.route({ repo: 'widgets', what, capUsd: 10, terminal: true, worker: false, here: () => REPO, report: () => passing(), ...over }).text; } catch (e) { return `${e.constructor.name}: ${e.message}`; } };
  const on = () => existsSync(approvalPath(liveDir()));
  t('AC1 it cannot be turned on outside a terminal, by a worker, or from another checkout', [[{ terminal: false }, /run it yourself in a terminal/], [{ worker: true }, /a worker cannot/], [{ here: () => 'acme__other' }, /checkout/]].map(([over, re]) => [re.test(route('repairs', over)), on()]), Array(3).fill([true, false]));
  t('AC3 a report that is not a pass is refused there, showing why', [route('repairs', { report: () => passing({ verdict: 'blocked', blocks: [{ type: 'inadequate_sample', why: '2 complete pair(s), below the plan\'s 3' }] }) }), on()], ['LeversRefusal: levers route: not turned on in widgets: the pilot report is not a pass (blocked): inadequate_sample: 2 complete pair(s), below the plan\'s 3', false]);
  t('it says how it stands before, while on and after', [route('status'), /^levers route: on for repairs in widgets from the next pass/.test(route('repairs')), route('status'), /^levers route: off in widgets\./.test(route('off', { terminal: false })), /^levers route: off in widgets: it was turned off at/.test(route('status')), route('off')],
    ['levers route: off in widgets: never turned on there, or since turned on for another repo', true, 'levers route: on for repairs in widgets · 0 start(s), 0 failed, $0.00 of $10 spent', true, true, 'levers route: it is not on in widgets, so there is nothing to turn off']);
}

// ---- AC4: refused, out of allowance, or on another model --------------------------------------------------------
{
  const p = live();
  p.stands[ROUTE] = { allowance: 'exhausted' };
  const next = p.offer('A-1');
  t('AC4 a route out of allowance gives way to the next approved one', [next.route, next.passed_over], [OTHER, [{ route: ROUTE, why: 'allowance_exhausted' }]]);
  p.stands[OTHER] = { allowance: 'exhausted' };
  const held = p.offer('A-1');
  t('AC4 with none left the repair is held, never started on another model', [held.arm, held.env ?? null, /allowance_exhausted/.test(held.hold), whyCode(held.hold).reason], ['live', null, true, 'route-hold']);
  const strict = live();
  strict.ctx.pilotOpts.policy = checkPolicy({ ...FX.policy, activities: { repairs: { routes: [OTHER] } } });
  t('AC4 a route the router\'s settings do not approve is passed over', strict.offer('A-1').route, OTHER);

  const LIMIT = (type) => ({ limit: true, failure: 'limit', limitDetails: { type } });
  const run = async (answers, vars) => { const q = live(), o = q.offer('A-1'), r = await q.preflight('A-1', o, { answers, vars }); return [r.asked, o.held ? 'held' : o.route, r.started.route ?? false, r.pre.cost.usd]; };
  t('AC4 a preflight that passes is the one made', await run([{}]), [[SONNET], ROUTE, false, 0.5]);
  t('AC4 AC6 a model at its own limit gives way to the next approved route, never to the usage rules\' own choice', [await run([LIMIT('seven_day_sonnet')]), await run([{ model: 'opus' }])], Array(2).fill([[SONNET, OPUS], OTHER, false, 1]));
  t('AC4 so does one the CLI cannot start on', await run([{ failure: '  MODEL  FAIL     (no check answered)' }]), [[SONNET, OPUS], OTHER, false, 1]);
  t('AC4 with every approved route refused the start is held', await run([{ model: 'opus' }, { failure: '  MODEL  FAIL     (no check answered)' }]), [[SONNET, OPUS], 'held', true, 1]);
  t('a limit of the whole login is the start\'s own, whichever route it takes', await run([LIMIT('seven_day')]), [[SONNET], ROUTE, false, 0.5]);
  t('AC4 a login of another provider starts none, and is held', await run([], { AUTOPILOT_GO_KEY: '/k' }), [[], 'held', true, null]);
}
{
  const p = live();
  await p.start('A-1'); await p.start('A-2');
  p.log('A-1', 's-A-1', { model: 'claude-fable-5-2', said: null, usd: null });
  p.log('A-2', 's-A-2', { said: null, usd: null });
  const heads = [];
  p.ctx.recordWorkerHead = (x) => heads.push([x.key, x.session_id, p.ended.length]);
  p.settle();
  t('AC4 the commit it left is recorded as its own, once it has ended, so the next start may take its worktree', heads, [['A-1', 's-A-1', 1]]);
  t('AC4 a session that named another model is stopped and its repair goes back; one on its own runs on', [p.ended.length, p.tk('A-1').state, p.tk('A-1').session_id, p.tk('A-2').state, /ran claude-fable-5-2/.test(p.report.recovered[0])], [1, 'triaged', null, 'running', true]);
  t('AC4 that route is not chosen again, for any repair', ['A-1', 'A-3'].map((k) => p.offer(k).route), [OTHER, OTHER]);
  const three = live();
  await three.start('A-1');
  three.end('A-1', { model: null });
  three.tk('A-1').state = 'triaged';
  three.settle();
  t('AC4 one that ended without naming its model rules its route out for that repair alone', [three.offer('A-1').route, three.offer('A-2').route], [OTHER, ROUTE]);
  three.tk('A-1').fix = three.fix({ at: iso(START + MIN) });
  t('and not for its next', three.offer('A-1').route, ROUTE);
  const stuck = live();
  await stuck.start('A-1');
  stuck.log('A-1', 's-A-1', { model: OPUS, said: null, usd: null });
  stuck.ctx.endProcs = () => ({ left: [9] });
  stuck.settle();
  t('one that outlives its stop is said, and tried again next pass', [stuck.kinds(), /outlived its stop/.test(stuck.report.failed[0])], [['start'], true]);
}

// ---- AC5: the limits, and turning it off ---------------------------------------------------------------------------
{
  const crossed = async (how, opts) => { const p = live(opts); for (const k of ['A-1', 'A-2']) { await p.start(k); p.end(k, how); } p.settle(); p.settle(); return [p.ledger().filter((r) => r.kind === 'stop').map((r) => r.type), p.offer('A-3'), p.report.advanced.length]; };
  t('AC5 at the plan\'s count of failed starts it is off, said once, and new repairs start as before', await crossed({ said: null }), [['quality'], null, 1]);
  t('AC5 so it is at its count of unknown costs', await crossed({ usd: null }), [['cost'], null, 1]);
  t('AC5 and once its dollars are spent', await crossed({ usd: 3 }, { cap: 6 }), [['cost'], null, 1]);
  // Both routes refused, on each of two passes, at 0.5 USD a preflight.
  const refused = async (cost, opts) => {
    const p = live(opts), no = { failure: '  MODEL  FAIL     (no check answered)', ...cost };
    for (const sid of ['s-1', 's-2']) await p.preflight('A-1', p.offer('A-1'), { answers: [{ ...no }, { ...no }], sid });
    p.settle();
    return [p.ledger().filter((r) => r.kind === 'stop').map((r) => r.type), p.kinds().includes('start')];
  };
  t('AC5 what a held repair\'s preflights cost counts to its dollars, and one of unknown cost to that limit', [await refused({}, { cap: 2 }), await refused({}, { cap: 2.5 }), await refused({ cost: { usd: null, turns: null, skipped: false } })], [[['cost'], false], [[], false], [['cost'], false]]);
  t('AC5 and a session that ended counts its preflights once, in its own cost', (await crossed({ usd: 1 }, { cap: 2.5 }))[0], []);
  t('repairs that finished or parked within the limits cross none', [(await crossed({}))[0], (await crossed({ said: 'AUTOPILOT_PARK: which way?' }))[0]], [[], []]);

  const p = live();
  append(p.ctx.pilotOut, { kind: 'stop', plan_digest: 'd'.repeat(16), reason: 'approval_expired', why: 'it ran out', at: iso(START + MIN) });
  append(p.ctx.pilotOut, { kind: 'stop', plan_digest: 'd'.repeat(16), reason: 'identity_mismatch', why: 'before it was approved', at: iso(START - MIN) });
  p.settle();
  const before = p.offer('A-1').arm;
  append(p.ctx.pilotOut, { kind: 'stop', plan_digest: 'd'.repeat(16), reason: 'approval_revoked', why: 'the approval was revoked', at: iso(START + 2 * MIN) });
  p.settle();
  t('AC5 a safety stop of the pilot it rests on ends it; one before, or an approval that ran out, does not', [before, p.ledger().at(-1).type, p.offer('A-1')], ['live', 'safety', null]);
  p.at.now = START + 5 * MIN;
  p.approve();
  t('a new approval starts a count of its own', p.offer('A-1').route, ROUTE);
}
{
  const p = live();
  await p.start('A-1');
  const late = p.offer('A-2');
  await p.preflight('A-2', late);
  p.off();
  t('AC5 turned off while a start was being made, that start does not go ahead', [RL.routerBegin(p.ctx, p.tk('A-2'), late), p.kinds()], [false, ['start']]);
  p.log('A-1', 's-A-1', { said: null, usd: null });
  p.settle();
  t('AC5 turned off, the next repair starts as before and the running worker is left alone', [RL.routerNamed(p.ctx, p.tk('A-2')), p.offer('A-2'), p.tk('A-1').state, p.ended.length], [null, null, 'running', 0]);
  p.end('A-1');
  p.settle();
  t('AC5 and it is settled as it finishes', p.ledger().at(-1).status, 'completed');
  t('off twice changes nothing', p.off(), null);
}

// ---- DS-2092 AC5: a Codex route, only behind its own trial's passing report ----------------------------------------------
{
  const GPT = 'gpt-6.1-sol', CODEX = `codex/${GPT}@codex:medium`, DIGEST = 'e'.repeat(16);
  const policy = checkPolicy({ ...FX.policy, requirements: { ...FX.policy.requirements, harnesses: ['claude-code', 'codex'] }, activities: { repairs: { routes: [CODEX, OTHER] } },
    candidates: [...FX.policy.candidates, { ...FX.policy.candidates[0], provider: 'codex', model: GPT, harness: 'codex', effort: 'medium' }] });
  // Approved on a Codex trial's report; `kept` is the one the pilot's folder keeps under its digest.
  const codex = (kept = {}, over = {}) => {
    const report = passing({}, { digest: DIGEST, route: CODEX }), p = live({ report });
    if (kept) writeReport(p.ctx.pilotOut, { ...report, ...kept, plan: { ...report.plan, ...kept.plan } }, { stamp: '', now: START });
    p.ctx.pilotOpts.policy = policy;
    p.stands[CODEX] = { allowance: 'ok', context_tokens: 400_000 };
    p.ended.length = 0;
    Object.assign(p.ctx, { ownLogin: { name: 'own', dir: '/own' }, vendorRoute: () => ({ codex: { tool: 'codex', name: 'cx', dir: '/cx', n: 4 } }), nativeModel: () => GPT, checkLogin: () => ({ state: 'signed in' }), codexReading: () => ({ until: null }), ...over });
    return p;
  };
  const WHY = 'no report of a Codex trial that passes is kept';
  for (const [name, kept] of [['none kept', null], ['one that did not pass', { verdict: 'blocked' }], ['one of a trial of another route', { plan: { route: ROUTE } }]]) {
    const o = codex(kept).offer('A-1');
    t(`DS-2092 AC5 with ${name}, live routing never chooses Codex, though its approval names it`, [o.route, o.routes, o.passed_over], [OTHER, [OTHER], [{ route: CODEX, why: WHY }]]);
  }
  const alone = codex(null);
  alone.stands[OTHER] = { allowance: 'exhausted' };
  t('DS-2092 AC5 not even where no other route is left: the repair is held', [alone.offer('A-1').route ?? null, alone.offer('A-1').hold.includes(WHY)], [null, true]);
  t('DS-2092 AC5 an approval on a Claude-only report names no Codex route at all', liveStanding(live().out).approval.routes, [ROUTE, OTHER]);

  const p = codex(), o = p.offer('A-1'), r = await p.preflight('A-1', o);
  t('DS-2092 with one that passes, it may, on the Codex subscription and as a fix-up', [o.route, o.env, r.started.pick.codex.name], [CODEX, { AUTOPILOT_ROUTER_TRIAL: 'live', AUTOPILOT_MODEL: GPT, AUTOPILOT_EFFORT: 'medium', AUTOPILOT_CODEX_FIX: '7' }, 'cx']);
  const q = codex(), next = q.offer('A-1'), again = await q.preflight('A-1', next, { answers: [{ limit: true, failure: 'limit', limitWhy: 'at its usage limit' }] });
  t('DS-2092 a Codex route refused at its limit gives way to the Claude one, on Claude\'s login', [again.asked, next.route, next.passed_over, again.started.pick], [[GPT, OPUS], OTHER, [{ route: CODEX, why: 'at its usage limit' }], {}]);
  t('DS-2092 so does one whose login cannot start', codex({}, { checkLogin: () => ({ state: 'signed out' }) }).offer('A-1').route, OTHER);

  const log = (x, key, models) => writeFileSync(join(x.state, 'logs', `${key}.log`), [{ type: 'desk_spawn', session: `s-${key}`, stage: 'task', effort: 'medium', at: iso(x.at.now) }, ...models.map((model) => ({ type: 'desk_codex_model', model }))].map((d) => JSON.stringify(d)).join('\n'));
  const s = codex();
  for (const k of ['A-1', 'A-2', 'A-3']) await s.start(k);
  log(s, 'A-1', [GPT]); log(s, 'A-2', [null]); log(s, 'A-3', []);
  s.settle();
  t('DS-2092 AC3 a live Codex session that names no model by the end of its wait is stopped, its repair going to the next route; the others run on', [s.ended.length, ['A-1', 'A-2', 'A-3'].map((k) => s.tk(k).state), s.offer('A-2').route, s.offer('A-4').route], [1, ['running', 'triaged', 'running'], OTHER, CODEX]);

  // One that met its budget parks and is started again, so it counts as failed, or nothing would end the starting again.
  const b = codex({}, { qRun: ([, key]) => { Object.assign(b.tk(key), { state: 'triaged', session_id: null, park: null }); return { ok: true, out: '' }; } });
  for (const k of ['A-1', 'A-2']) {
    await b.start(k);
    writeFileSync(join(b.state, 'logs', `${k}.log`), [{ type: 'desk_spawn', session: `s-${k}`, stage: 'task', effort: 'medium', at: iso(b.at.now) }, { type: 'desk_codex_model', model: GPT },
      { type: 'desk_codex_usage', model: GPT, tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 }, usd: 1, started: true, end: 'budget' }, { type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_PARK: stopped at its spend cap' }] } }].map((d) => JSON.stringify(d)).join('\n'));
    Object.assign(b.tk(k), { state: 'parked', park: { question: 'stopped at its spend cap' } });
  }
  b.settle();
  t('DS-2092 Codex repairs stopped at their budget start again, and count to the limit of failed starts', [b.ledger().filter((r) => r.kind === 'end').map((r) => r.status), ['A-1', 'A-2'].map((k) => b.tk(k).state), b.ledger().at(-1).type], [['failed', 'failed'], ['triaged', 'triaged'], 'quality']);
}

// ---- a session cut short, or that never was ---------------------------------------------------------------------------
{
  const p = live();
  await p.start('A-1');
  p.log('A-1', 's-A-1', { said: null, usd: 0.5 });
  Object.assign(p.tk('A-1'), { state: 'triaged', resume: 'usage', model: 'opus' });
  p.settle();
  t('AC6 one a usage limit ended is no failure and is not resumed on a model something else chose: the router chooses again', [p.ledger().at(-1).status, p.tk('A-1').resume, p.offer('A-1').route], ['cut_short', null, ROUTE]);
  const o = p.offer('A-2');
  await p.preflight('A-2', o);
  RL.routerBegin(p.ctx, p.tk('A-2'), o);
  RL.routerVoid(p.ctx, o); RL.routerVoid(p.ctx, o);
  p.settle();
  t('one whose worker was refused is given up once, and settled as nothing', p.kinds(), ['start', 'end', 'start', 'void']);
  const died = live();
  await died.start('A-1');
  Object.assign(died.tk('A-1'), { state: 'triaged', session_id: null });
  died.settle();
  t('one the pass died before starting, which no log names, is no failure, and its route stays open', [died.kinds(), died.offer('A-1').route], [['start', 'void'], ROUTE]);
  const boot = live();
  let wait = 'it waits for the restart';
  boot.ctx.rebootReady = () => ({ wait });
  await boot.start('A-1');
  boot.log('A-1', 's-A-1', { said: null });
  Object.assign(boot.tk('A-1'), { state: 'triaged', resume: 'reboot' });
  boot.settle();
  const waiting = boot.tk('A-1').resume;
  wait = null;
  boot.settle();
  t('one stopped for a planned reboot waits for it, then starts again', [waiting, boot.tk('A-1').resume, boot.ledger().at(-1).status], ['reboot', null, 'cut_short']);
  const other = live();
  await other.start('A-1');
  other.ctx.state = `${other.state}-2`;
  other.settle();
  t('another batch\'s start is that batch\'s to settle', other.kinds(), ['start']);
}

console.log(`${fails ? 'FAIL' : 'ok'}: ${fails} failure(s)`);
process.exit(fails ? 1 : 0);
