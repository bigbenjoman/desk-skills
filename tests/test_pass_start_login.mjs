// suite: pass start login: the login a new session starts on, and its preflight at the usage limit
// layer: L1
import {
  noLogin,
  preflight,
  preflightHitLimit,
  repoLogin,
  limitPreflight,
  reviewOf,
  reviewPick,
  reviewVars,
  freshPick,
  startPick,
  subscriptionCloudGap,
  taskPick,
} from '../desk/bin/pass/start-login.mjs';
import { signInCommand } from '../desk/bin/logins.mjs';
import { codexFixUp } from '../desk/bin/codex-attempt.mjs';
import { limitModel, limitName, usageLimit } from '../desk/bin/usage-limit.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const own = { tool: 'claude', name: 'own', folder: '~/.claude', dir: '/own', configDir: '/own' };
const repo = { tool: 'claude', name: 'work', folder: '~/.claude-work', dir: '/work', configDir: '/work', account: 'work@example.com' };
const fb = { tool: 'claude', name: 'spare', folder: '~/.claude-spare', dir: '/spare', configDir: '/spare' };
// A context as pass.mjs builds it, with the logins' checks given: `states` maps a login's name to its
// checkLogin answer.
const fakeCtx = (states, extra = {}) => {
  const checked = [];
  const stalls = [];
  const ctx = {
    inherits: false, ownLogin: own, repoSub: { login: repo, email: repo.account, from: 'config §3b Subscription', fix: 'the row' },
    fallbackLogin: fb, onFallback: false, fallbackCheck: states[fb.name], health: {},
    checkLogin: (login) => { checked.push(login.name); return states[login.name]; },
    personStall: (line) => stalls.push(line),
    report: { paused: [], stalled: [] },
    repoCheck: null, noLoginWhy: null,
    ...extra,
  };
  return { ctx, checked, stalls };
};
const signedOutState = { state: 'signed out' };
const fbIn = { state: 'signed in', email: 'Spare@Example.com' };

// AC2: the repo login signed out and the fallback signed in, with this pass on the fallback.
{
  const { ctx, checked, stalls } = fakeCtx({ work: signedOutState, spare: fbIn }, { onFallback: true });
  const pick = repoLogin(ctx);
  t('AC2 on the fallback, a new session starts on the fallback login', pick?.login, fb);
  t('AC2 its email is the fallback\'s, lower-cased', pick?.email, 'spare@example.com');
  t('AC2 its spawn names the fallback\'s folder', j(pick?.vars), j({ AUTOPILOT_LOGIN_DIR: '/spare' }));
  t('AC2 its queue field records it as the fallback', pick?.row, `login=${j({ name: 'spare', config_dir: '/spare', email: 'spare@example.com', fallback: true })}`);
  t('AC2 and its report text says so', pick?.line, ' login=spare (fallback)');
  t('AC2 the signed-out repo login is not checked for it', checked.length, 0);
  t('AC2 and nothing stalls', stalls.length, 0);
  t('AC2 its answer carries fallback: true, which a cloud start reads', pick?.fallback, true);
}

// AC2: the same logins with this pass still on the default: nothing falls back, and the stall is said once.
{
  const { ctx, checked, stalls } = fakeCtx({ work: signedOutState, spare: fbIn });
  t('AC2 off the fallback, a signed-out repo login starts nothing', repoLogin(ctx), null);
  t('AC2 and the stall names the repo login signed out', ctx.noLoginWhy, `this repo's subscription work@example.com (login work, ~/.claude-work) is signed out, so nothing new starts for this repo; it never falls back to another. Sign it in, in another terminal: ${signInCommand(repo)}`);
  t('AC2 the stall goes to the person once, as at the merge-base', j(stalls), j([`${ctx.noLoginWhy}. Resumes carry on on their own logins`]));
  repoLogin(ctx);
  t('AC2 a second ask neither checks the login again nor says the stall again', `${checked.length} ${stalls.length}`, '1 1');
  noLogin(ctx, 'another reason');
  t('AC2 a later reason keeps the first', ctx.noLoginWhy.startsWith("this repo's subscription"), true);
}

// AC3: a preflight the usage limit refuses on the repo's login holds the batch and starts no worker.
{
  const calls = [];
  const logged = [];
  const out = '[preflight] usage-limit\n!! the usage limit refused the call\n[preflight] cost=0.02 turns=1';
  const { ctx } = fakeCtx({}, {
    bin: '/bin-dir', main: '/main', models: { finder: 'opus', text: null },
    shOut: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { ok: true, out }; },
    logPreflight: (key, cost) => logged.push([key, cost]),
    onRepoLogin: (login) => login === repo,
    probeOnce: () => ({ limit: { type: 'seven_day', resetsAt: 1900000000 } }),
    fallBackMidPass: () => false,
    usageHold: null, usageStop: false,
  });
  const pre = preflight(ctx, 'ABC-1', '/wt', { AUTOPILOT_MODEL: 'opus' });
  t('AC3 the preflight reports the usage limit', pre.limit, true);
  t('AC3 as a failure, not a pass', pre.failure != null, true);
  t('AC3 with its cost read', j(pre.cost), j({ usd: 0.02, turns: 1, skipped: false }));
  t('AC3 it ran spawn-worker.sh in preflight mode only', j(calls.map((c) => [c.cmd, ...c.args])), j([['bash', '/bin-dir/spawn-worker.sh', 'ABC-1', '/wt', 'preflight']]));
  t('AC3 from the main checkout, with the preflight flag and the finder model set', `${calls[0].opts.cwd} ${calls[0].opts.env.AUTOPILOT_PREFLIGHT} ${calls[0].opts.env.AUTOPILOT_FINDER_MODEL}`, '/main 1 opus');
  const moved = preflightHitLimit(ctx, { key: 'ABC-1' }, pre.cost, repo);
  t('AC3 nothing moves to the fallback', moved, false);
  t('AC3 the batch holds for the limit', j(ctx.usageHold), j({ type: 'seven_day', resetsAt: 1900000000, preflight: 'ABC-1', login: repo }));
  t('AC3 and nothing else spawns this pass', ctx.usageStop, true);
  t('AC3 the report says it was not a failure', ctx.report.stalled[0], `ABC-1: its preflight was refused at ${limitName('seven_day')} — not failed, and nothing else spawns until the limit lifts`);
  t('AC3 the preflight is logged with its cost', j(logged), j([['ABC-1', pre.cost]]));
  t('AC3 and no worker started: the preflight was the only call', calls.length, 1);
  preflightHitLimit(ctx, { key: 'ABC-2' }, pre.cost, repo);
  t('AC3 a second refusal keeps the first hold', ctx.usageHold.preflight, 'ABC-1');
}

// AC3: one refused on another login waits for that login alone; one a fallback can take moves there.
{
  const { ctx } = fakeCtx({}, {
    logPreflight: () => {}, onRepoLogin: () => false, probeOnce: () => { throw new Error('no probe'); },
    fallBackMidPass: () => false, usageHold: null, usageStop: false,
  });
  t('AC3 on its own login it holds nothing', preflightHitLimit(ctx, { key: 'ABC-3' }, {}, fb), false);
  t('AC3 and the batch goes on', `${ctx.usageHold} ${ctx.usageStop} ${ctx.report.paused.length}`, 'null false 1');
  const moving = fakeCtx({}, {
    logPreflight: () => {}, onRepoLogin: () => true, probeOnce: () => ({}), fallBackMidPass: () => true, usageHold: null, usageStop: false,
  }).ctx;
  t('AC3 with a fallback to move to, new work moves there', preflightHitLimit(moving, { key: 'ABC-4' }, {}, repo), true);
  t('AC3 and nothing holds', `${moving.usageHold} ${moving.usageStop}`, 'null false');
}

// DS-1448 AC5: a limit naming a model-scoped type keeps that type on the hold, and limitModel names its
// model family, which the pass records beside it (test_pass_workers_kills.sh). No such event has been
// recorded, so it is the shape of a recorded rejection with that type in it; the overage window
// (tests/fixtures/usage-windows-overage.jsonl) and a type desk has never seen name no model.
{
  const rejected = (type) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1900000000, rateLimitType: type } });
  const holdOn = (type) => {
    const { ctx } = fakeCtx({}, { logPreflight: () => {}, onRepoLogin: () => true, fallBackMidPass: () => false, usageHold: null, usageStop: false,
      probeOnce: () => ({ limit: usageLimit(rejected(type)).last }) });
    preflightHitLimit(ctx, { key: 'ABC-5' }, {}, repo);
    return [ctx.usageHold.type, limitModel(ctx.usageHold.type)];
  };
  t('DS-1448 AC5 a model-scoped limit keeps its type on the hold, which names its model family', j(holdOn('seven_day_opus')), j(['seven_day_opus', 'opus']));
  t('DS-1448 AC5 the overage window names no model', j(holdOn('seven_day_overage_included')), j(['seven_day_overage_included', null]));
  t('DS-1448 AC5 nor does a type desk has never seen', j(holdOn('lunar_cycle')), j(['lunar_cycle', null]));
  t('DS-1448 AC6 the weekly limit holds as it always did', j(holdOn('seven_day')), j(['seven_day', null]));
}

// DS-1302: a review worker's preflight (a shadow review, a blind audit) runs on the login new work
// starts on, as a ticket's start does. `limited` names the logins the usage limit refuses; the context
// moves new work to the fallback once a pass, as pass.mjs fallBackMidPass does.
const reviewCtx = (limited, { onFallback = false, movable = true, fbState = fbIn } = {}) => {
  const runs = [];
  const { ctx } = fakeCtx({ work: { state: 'signed in', email: repo.account }, spare: fbState }, {
    onFallback, logPreflight: () => {}, usageHold: null, usageStop: false,
    onRepoLogin: (login) => login === (ctx.onFallback ? fb : repo),
    probeOnce: () => ({ limit: { type: 'seven_day', resetsAt: 1900000000 } }),
    fallBackMidPass: () => { if (!movable || ctx.onFallback || ctx.moved) return false; ctx.moved = true; ctx.onFallback = true; return true; },
  });
  const dirOf = (vars) => vars.AUTOPILOT_LOGIN_DIR ?? '/own';
  const run = (vars) => { runs.push(dirOf(vars)); const at = limited.includes(dirOf(vars)); return { limit: at, failure: at ? 'usage limit' : null, cost: { usd: 0.01, turns: 1, skipped: false } }; };
  return { ctx, runs, run };
};
// AC1: the default at its limit, the fallback under its switch: the review runs on the fallback.
{
  const { ctx, runs, run } = reviewCtx(['/work']);
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 AC1 refused on the default, the preflight runs again on the fallback', j(runs), j(['/work', '/spare']));
  t('DS-1302 AC1 the review starts on the fallback login', r.pick.login, fb);
  t('DS-1302 AC1 with the fallback\'s spawn variables', j(r.pick.vars), j({ AUTOPILOT_LOGIN_DIR: '/spare' }));
  t('DS-1302 AC1 and it does not wait', r.wait, null);
  t('DS-1302 AC1 nothing holds the batch', `${ctx.usageHold} ${ctx.usageStop}`, 'null false');
}
// AC1: a pass already on the fallback runs the review there first, and never on the default.
{
  const { ctx, runs, run } = reviewCtx(['/work'], { onFallback: true });
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 AC1 on the fallback, only the fallback is tried', j(runs), j(['/spare']));
  t('DS-1302 AC1 and the review runs there', `${r.pick.login.name} ${r.wait}`, 'spare null');
}
// AC2: both logins held: it waits, and says which logins hold it.
{
  const { ctx, runs, run } = reviewCtx(['/work', '/spare']);
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 AC2 both refused: each tried once', j(runs), j(['/work', '/spare']));
  t('DS-1302 AC2 it waits, naming both logins', r.wait, 'its preflight was refused at the usage limit on login work and then on fallback login spare');
  t('DS-1302 AC2 and the batch holds on the fallback', `${ctx.usageHold?.login?.name} ${ctx.usageStop}`, 'spare true');
}
{
  const { ctx, runs, run } = reviewCtx(['/work', '/spare'], { onFallback: true });
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 AC2 a pass on the fallback, held: it waits after one try', j(runs), j(['/spare']));
  t('DS-1302 AC2 naming the fallback and the full default', r.wait, 'its preflight was refused at the usage limit on fallback login spare, where new work runs while default login work is full');
}
{
  const { ctx, runs, run } = reviewCtx(['/work'], { movable: false });
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 AC2 a fallback new work cannot move to: it waits on the default', j(runs), j(['/work']));
  t('DS-1302 AC2 naming the default and the fallback it could not move to', r.wait, 'its preflight was refused at the usage limit on login work, and new work could not move to fallback login spare');
}
{
  const { ctx, runs, run } = reviewCtx([]);
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1302 the default with room: the review runs once, on the default', `${j(runs)} ${r.pick.login.name} ${r.wait}`, '["/work"] work null');
}

// DS-1277: a repo that codes on an OpenCode Go subscription starts its workers there, on its model and
// key file, keeping the pass's own login; at its limit it waits, and with its key refused it stalls.
{
  const go = { tool: 'opencode-go', name: 'plus', folder: '~/.config/desk/opencode-logins/plus.key', dir: '/keys/plus.key', n: 6, plan: 'Go Plus', account: 'ben@x.io', model: 'opencode-go/kimi-k3.1-pro' };
  const goCtx = (gate) => {
    const waits = [];
    const made = fakeCtx({}, { repoSub: { login: null, go, email: go.account, source: 'default' }, fallbackLogin: null, repoGo: { sub: go, why: null, kind: null, ...gate },
      sayWait: (cause, line) => waits.push([cause, line]) });
    return { ...made, waits };
  };
  const { ctx, checked, stalls } = goCtx({});
  const pick = repoLogin(ctx);
  t('DS-1277 AC1 a worker starts on the Go subscription\'s model and key file', j(pick?.vars), j({ AUTOPILOT_MODEL: 'opencode-go/kimi-k3.1-pro', AUTOPILOT_GO_KEY: '/keys/plus.key' }));
  t('DS-1277 AC1 keeping the pass\'s own login for everything else', pick?.login, own);
  t('DS-1277 AC10 its start line names the subscription by number and plan', pick?.line, ' on #6 Go Plus');
  t('DS-1277 AC4 its queue field records the subscription, which a resume reads', pick?.row,
    `login=${j({ name: 'own', config_dir: '/own', email: 'ben@x.io', go: { n: 6, name: 'plus', key_file: '/keys/plus.key', model: 'opencode-go/kimi-k3.1-pro', label: '#6 Go Plus' } })}`);
  t('DS-1277 no Claude login is checked, and nothing stalls', `${checked.length} ${stalls.length}`, '0 0');

  // DS-1274: a Fable escalation try runs on its fixed Claude model, so on the Go repo it starts on the
  // pass's own login, with no Go model or key in its variables; other work starts on the subscription.
  const fable = startPick(goCtx({}).ctx, { task: true, fable: true });
  t('DS-1274 a Fable escalation try on a Go repo starts on the pass\'s own Claude login, no Go model or key', j([fable?.login === own, fable?.vars, fable?.go ?? null, fable?.row]), j([true, {}, null, 'login=null']));
  t('DS-1274 a Fable escalation try waits for no Go limit', startPick(goCtx({ why: 'at its monthly limit until Dec 31 00:00', kind: 'limit' }).ctx, { task: true, fable: true })?.login === own, true);
  t('DS-1274 any other fix try on a Go repo starts on the subscription', j(startPick(goCtx({}).ctx, { task: true })?.vars), j({ AUTOPILOT_MODEL: 'opencode-go/kimi-k3.1-pro', AUTOPILOT_GO_KEY: '/keys/plus.key' }));

  const full = goCtx({ why: 'at its monthly limit until Dec 31 00:00', kind: 'limit' });
  t('DS-1277 AC8 at its monthly limit no worker starts', repoLogin(full.ctx), null);
  t('DS-1277 AC8 the repo shows it waiting for that subscription\'s reset, once, as a wait not a stall', `${full.waits.length} ${full.waits[0]?.[0]} ${full.stalls.length}`, '1 usage-reset 0');
  t('DS-1277 AC8 naming the subscription and its reset, and that it never moves', /new work waits for #6 Go Plus, which is at its monthly limit until Dec 31 00:00; it never moves to another subscription/.test(full.waits[0]?.[1] ?? ''), true);
  repoLogin(full.ctx);
  t('DS-1277 AC8 a second ask says nothing again', full.waits.length, 1);

  const refused = goCtx({ why: 'key refused (OpenCode answered 401: the key is not valid)', kind: 'key' });
  t('DS-1277 AC9 a refused key starts no worker', repoLogin(refused.ctx), null);
  t('DS-1277 AC9 the repo shows why, to the person, and it does not move', /codes on #6 Go Plus, which has key refused \(OpenCode answered 401: the key is not valid\), so nothing new starts .*; it never moves to another subscription/.test(refused.stalls[0] ?? ''), true);

  const noModel = goCtx({});
  noModel.ctx.repoGo = { sub: { ...go, model: null }, why: null, kind: null };
  t('DS-1277 a Go subscription with no model starts nothing, naming the command', repoLogin(noModel.ctx) === null && /desk-env subscription model 6 <model>/.test(noModel.stalls[0] ?? ''), true);
  const otherModel = goCtx({});
  otherModel.ctx.repoGo = { sub: { ...go, model: 'zai/glm-5' }, why: null, kind: null };
  t('DS-1277 nor one coding with a model OpenCode Go does not serve', repoLogin(otherModel.ctx) === null && /zai\/glm-5, not an OpenCode Go model/.test(otherModel.stalls[0] ?? ''), true);

  // Filled since the pass read its gate: the start waits for the reset, its preflight never run.
  const late = goCtx({});
  const latePick = repoLogin(late.ctx);
  late.ctx.goFullWhy = () => '#6 Go Plus is at its 5-hour limit until 14:00';
  const runs = [];
  const r = limitPreflight(late.ctx, 'DS-9', latePick, (vars) => { runs.push(vars); return { failure: null, limit: false, cost: {} }; });
  t('DS-1277 AC8 a Go window filled mid-pass holds the start before its preflight, failing nothing',
    `${runs.length} ${/: new work waits, as #6 Go Plus is at its 5-hour limit until 14:00; it never moves to another subscription$/.test(r.wait ?? '')} ${r.pre?.failure}`, '0 true null');
  t('DS-1277 AC8 said once as a wait, and later picks this pass wait too', `${late.waits.length} ${late.waits[0]?.[0]} ${repoLogin(late.ctx)} ${late.waits.length}`, '1 usage-reset null 1');
  const room = goCtx({});
  room.ctx.goFullWhy = () => null;
  const roomRuns = [];
  t('DS-1277 with room the preflight runs', limitPreflight(room.ctx, 'DS-9', repoLogin(room.ctx), (vars) => { roomRuns.push(vars); return { failure: null, limit: false, cost: {} }; }).wait ?? roomRuns.length, 1);

  // A blind audit or shadow review keeps its own fixed model: on a Go-coding repo it runs on the pass's
  // own login, never on the subscription's model and key, and the subscription's limit does not hold it.
  const audit = goCtx({ why: 'at its monthly limit until Dec 31 00:00', kind: 'limit' });
  audit.ctx.goFullWhy = () => '#6 Go Plus is at its 5-hour limit until 14:00';
  const auditPick = reviewPick(audit.ctx);
  t('DS-1277 a review on a Go-coding repo starts on the pass\'s own login with no Go variables', `${auditPick?.login === own} ${j(auditPick?.vars)} ${auditPick?.line === ''}`, 'true {} true');
  const auditRuns = [];
  const ar = limitPreflight(audit.ctx, 'audit.DS-9', auditPick, (vars) => { auditRuns.push(vars); return { failure: null, limit: false, cost: {} }; });
  t('DS-1277 and the subscription\'s limit neither holds it nor reaches its preflight', `${ar.wait} ${j(auditRuns)} ${audit.waits.length}`, 'null [{}] 0');
  t('DS-1277 a pick limitPreflight moved to that names the Go subscription reads as the pass\'s own login', j(reviewOf(ctx, pick)?.vars), '{}');
  t('DS-1277 and its variables carry no Go model or key', j(reviewVars(pick.vars)), '{}');
  const workIn = { work: { state: 'signed in', email: 'work@example.com' } };
  t('DS-1277 on a Claude-coding repo a review picks as repoLogin does', j(reviewPick(fakeCtx(workIn).ctx)), j(repoLogin(fakeCtx(workIn).ctx)));
  t('DS-1277 and its variables are kept', j(reviewVars({ AUTOPILOT_LOGIN_DIR: '/fb' })), j({ AUTOPILOT_LOGIN_DIR: '/fb' }));
}

// A repo that codes on a Codex subscription starts a fresh ticket's worker as codex exec on that login;
// signed out or off it stalls, at its limit it waits, and none of them moves the work.
{
  const pro = { tool: 'codex', name: 'pro', folder: '~/.codex-logins/pro', dir: '/codex/pro', configDir: '/codex/pro', rule: 'in rotation', seq: 0 };
  const codexCtx = (states, extra = {}) => {
    const waits = [];
    const made = fakeCtx(states, { repoSub: { login: null, codex: pro, email: null, source: 'row' }, fallbackLogin: null, subs: { logins: [pro], go: [] },
      codexUntil: () => null, sayWait: (cause, line) => waits.push([cause, line]), ...extra });
    return { ...made, waits };
  };
  const { ctx, stalls } = codexCtx({ pro: { state: 'signed in' } });
  const pick = repoLogin(ctx);
  t('DS-1303 AC1 a worker starts on the Codex login\'s folder, with no Claude model', j(pick?.vars), j({ AUTOPILOT_MODEL: '', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
  t('DS-1303 AC1 keeping the pass\'s own login for everything else', pick?.login, own);
  t('DS-1303 AC1 its start line names the subscription', pick?.line, ' on #1 Codex (codex exec)');
  t('DS-1303 and nothing stalls', stalls.length, 0);
  t('DS-1303 its queue field records the Codex subscription', JSON.parse(pick.row.slice(6)).codex.folder, '/codex/pro');

  const out = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1303 AC7 signed out starts nothing', repoLogin(out.ctx), null);
  t('DS-1303 AC7 and tells the person, never moving the work', /codes on #1 Codex, which is signed out, .*it never moves to another subscription\. Sign it in/.test(out.stalls[0] ?? ''), true);
  const off = codexCtx({}, { repoSub: { login: null, codex: { ...pro, rule: 'off' }, source: 'row' }, subs: { logins: [{ ...pro, rule: 'off' }], go: [] } });
  t('DS-1303 set off starts nothing, naming the fix', repoLogin(off.ctx) === null && /desk-env logins set codex pro unused/.test(off.stalls[0] ?? ''), true);

  const full = codexCtx({ pro: { state: 'signed in' } }, { codexUntil: () => Date.now() / 1000 + 3600 });
  t('DS-1303 AC7 at its limit no worker starts', repoLogin(full.ctx), null);
  t('DS-1303 AC7 it waits for that subscription\'s reset, as a wait not a stall', `${full.waits.length} ${full.waits[0]?.[0]} ${full.stalls.length} ${/new work waits for #1 Codex, which is at its usage limit until .*; it never moves to another subscription/.test(full.waits[0]?.[1] ?? '')}`, '1 usage-reset 0 true');

  // A preflight refused at the limit waits there: no Claude login is probed, nothing falls back.
  const late = codexCtx({ pro: { state: 'signed in' } }, { onRepoLogin: () => { throw new Error('probed a Claude login'); } });
  const r = limitPreflight(late.ctx, 'DS-9', repoLogin(late.ctx), () => ({ failure: 'x', limit: true, limitWhy: '#1 Codex is at its usage limit', cost: {} }));
  t('DS-1303 AC7 a Codex preflight at its limit waits, naming it, on no other subscription', /new work waits for #1 Codex, whose preflight was refused at its usage limit \(#1 Codex is at its usage limit\); it never moves/.test(r.wait ?? ''), true);

  t('DS-1303 a review on a Codex-coding repo starts on the pass\'s own login', `${reviewPick(ctx)?.login === own} ${j(reviewPick(ctx)?.vars)}`, 'true {}');
  t('DS-1303 a pick on the Codex login reads as the pass\'s own for work that pushes', `${j(reviewOf(ctx, pick)?.vars)} ${j(reviewVars(pick.vars))}`, '{} {}');
  t('DS-1303 a base fix or other task on a Codex repo takes the pass\'s own login', `${taskPick(ctx)?.login === own} ${j(taskPick(ctx)?.vars)}`, 'true {}');
  // DS-1274: a round resuming at a later stage runs on Claude on a Codex repo, so a signed-out Codex
  // login does not hold it, while a fresh build still waits for that login.
  const outLater = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1274 a later-stage round on a Codex repo starts on the pass\'s own login, the Codex login signed out', `${startPick(outLater.ctx, { later: true })?.login === own} ${outLater.stalls.length}`, 'true 0');
  t('DS-1274 a fresh build there still starts nothing', startPick(outLater.ctx, {}), null);
  // A round asked for as a later stage that resumeRound sends back to Stage 0 is a fresh Codex build again.
  const own0 = startPick(ctx, { later: true });
  t('DS-1274 a later-stage round sent back to Stage 0 is picked on the Codex subscription again', j(freshPick(ctx, own0, { stage: null })?.vars), j({ AUTOPILOT_MODEL: '', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
  t('DS-1274 and with that login signed out it waits, starting nothing on Claude', freshPick(outLater.ctx, startPick(outLater.ctx, { later: true }), { stage: null }), null);
  t('DS-1274 one that does resume keeps the pass\'s own login', freshPick(ctx, own0, { stage: '4' }) === own0, true);
  t('DS-1274 a fix try keeps its own login', freshPick(ctx, own0, { stage: null, fixing: true }) === own0, true);
  // DS-1274: no cloud session runs on Codex or OpenCode Go, so those repos' cloud-eligible tickets run here.
  t('DS-1274 a Codex-coding repo has a cloud gap naming its subscription', subscriptionCloudGap({ codex: { name: 'pro' } }, null)?.why, 'this repo codes on Codex pro, and no cloud session runs on Codex');
  t('DS-1274 a numbered one is named by number and plan', /^this repo codes on #1 Codex.*, and no cloud session runs on Codex$/.test(subscriptionCloudGap({ codex: { ...pro, n: 1 } }, null)?.why ?? ''), true);
  t('DS-1274 a Go-coding repo has its own', /no cloud session runs on OpenCode Go$/.test(subscriptionCloudGap({ go: {} }, { sub: { tool: 'opencode-go', name: 'plus', folder: '/k', dir: '/k', n: 6, plan: 'Go Plus', account: null, model: 'opencode-go/kimi-k3.1-pro' } })?.why ?? ''), true);
  t('DS-1274 a Claude repo has none', subscriptionCloudGap({ login: own }, null), null);
  const preOut = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] usage-limit: #1 Codex is at its usage limit\n  LIMIT  FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  t('DS-1303 a preflight reads the usage-limit line\'s reason', `${preOut.limit} ${preOut.limitWhy}`, 'true #1 Codex is at its usage limit');
  // A sign-out only the preflight saw waits for a sign-in, as one codexPick saw does: never a failure.
  const outPre = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] signed-out: #1 Codex is signed out: sign it in\n  SIGNIN FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  t('DS-1303 AC7 a preflight reads the signed-out line', `${outPre.limit} ${outPre.signedOutWhy}`, 'false #1 Codex is signed out: sign it in');
  const gone = codexCtx({ pro: { state: 'signed in' } });
  const g = limitPreflight(gone.ctx, 'DS-9', repoLogin(gone.ctx), () => outPre);
  t('DS-1303 AC7 a Codex preflight that finds it signed out waits for a sign-in, telling the person', `${g.noLogin} ${g.wait} ${/#1 Codex is signed out: sign it in/.test(gone.stalls[0] ?? '')}`, 'true null true');
  const fixGone = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1303 a fix try or handoff on a Codex repo starts on the pass\'s own login even while Codex is signed out', taskPick(fixGone.ctx)?.login === own, true);
  // DS-1304 AC7: a review fix-up on a Codex-built PR runs as a Codex worker on the repo's subscription.
  t('DS-1304 AC7 a review fix-up on a Codex-built PR starts on the Codex subscription', j(startPick(ctx, { task: true, codexFix: true })?.vars), j({ AUTOPILOT_MODEL: '', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
  t('DS-1304 AC7 and waits for that subscription while it is signed out', startPick(fixGone.ctx, { task: true, codexFix: true }), null);
  t('DS-1304 a Fable escalation of it keeps its Claude model', startPick(ctx, { task: true, codexFix: true, fable: true })?.login === own, true);
}
// DS-1304 AC7: which fix tries are a Codex-built PR's review fix-ups.
{
  const built = { codex_built: { n: 4, plan: 'pro' } };
  t('DS-1304 AC7 a review try on a Codex-built PR is a Codex fix-up', codexFixUp({ ...built, fix: { kind: 'review', pr: 7 } }), true);
  t('DS-1304 AC7 so is a review-feedback try', codexFixUp({ ...built, fix: { kind: 'feedback', pr: 7 } }), true);
  t('DS-1304 a conflict or capture try is not', [codexFixUp({ ...built, fix: { kind: 'conflict', pr: 7 } }), codexFixUp({ ...built, fix: { kind: 'capture', pr: 7 } })].join(' '), 'false false');
  t('DS-1304 nor a finished one, a Fable escalation, or a Claude-built PR\'s', [codexFixUp({ ...built, fix: { kind: 'review', finished: 'x' } }), codexFixUp({ ...built, fix: { kind: 'review', escalate: 'fable' } }), codexFixUp({ fix: { kind: 'review' } })].join(' '), 'false false false');
  t('DS-1304 nor a clean rebuild, which builds and commits on a branch of its own', codexFixUp({ ...built, fix: { kind: 'review', escalate: 'clean' } }), false);
}

// DS-1277 AC10: a start on a Claude subscription names it by number and plan too.
{
  const subs = { logins: [{ ...repo, seq: 0, fee: { plan: 'Ultra' } }, { ...fb, seq: 1 }], go: [] };
  const { ctx } = fakeCtx({ work: { state: 'signed in', email: repo.account } }, { subs });
  t('DS-1277 AC10 a Claude start line names its subscription by number and plan', repoLogin(ctx)?.line, ' login=work on #1 Claude Ultra');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
