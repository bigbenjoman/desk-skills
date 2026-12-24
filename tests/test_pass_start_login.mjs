// suite: pass start login: the login a new session starts on, and its preflight at the usage limit
// layer: L1
// First, so the fixture endpoint subscription kind is in the table before any desk module reads it.
import { TP_KIND } from './endpoint-test-row.mjs';
import { codexFixUp } from '../desk/bin/codex-attempt.mjs';
import { setCodingDefault, signInCommand } from '../desk/bin/logins.mjs';
import { passCtx } from '../desk/bin/pass/ctx.mjs';
import {
  freshPick,
  goResumeHitLimit,
  limitPreflight,
  noLogin,
  preflight,
  preflightHitLimit,
  repoLogin,
  reviewOf,
  reviewPick,
  reviewVars,
  startPick,
  subscriptionCloudGap,
  taskPick,
} from '../desk/bin/pass/start-login.mjs';
import {
  limitModel,
  limitName,
  usageLimit,
} from '../desk/bin/usage-limit.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const own = { tool: 'claude', name: 'own', folder: '~/.claude', dir: '/own', configDir: '/own' };
const repo = { tool: 'claude', name: 'work', folder: '~/.claude-work', dir: '/work', configDir: '/work', account: 'work@example.com' };
// A context as pass.mjs builds it, with the logins' checks given: `states` maps a login's name to its
// checkLogin answer.
const fakeCtx = (states, extra = {}) => {
  const checked = [];
  const stalls = [];
  const ctx = {
    inherits: false, ownLogin: own, repoSub: { login: repo, email: repo.account, from: 'config §3b Subscription', fix: 'the row' },
    health: {},
    checkLogin: (login) => { checked.push(login.name); return states[login.name]; },
    personStall: (line) => stalls.push(line),
    report: { paused: [], stalled: [] },
    repoCheck: null, noLoginWhy: null,
    ...extra,
  };
  return { ctx, checked, stalls };
};
const signedOutState = { state: 'signed out' };

// AC2: the repo login signed out: nothing falls back to another login, and the stall is said once.
{
  const { ctx, checked, stalls } = fakeCtx({ work: signedOutState });
  t('AC2 a signed-out repo login starts nothing', repoLogin(ctx), null);
  t('AC2 and the stall names the repo login signed out', ctx.noLoginWhy, `this repo's subscription work@example.com (login work, ~/.claude-work) is signed out, so nothing new starts for this repo; it never falls back to another. Sign it in, in another terminal: ${signInCommand(repo)}`);
  t('AC2 the stall goes to the person once, as at the merge-base', j(stalls), j([`${ctx.noLoginWhy}. Resumes carry on on their own logins`]));
  repoLogin(ctx);
  t('AC2 a second ask neither checks the login again nor says the stall again', `${checked.length} ${stalls.length}`, '1 1');
  noLogin(ctx, 'another reason');
  t('AC2 a later reason keeps the first', ctx.noLoginWhy.startsWith("this repo's subscription"), true);
  t('DS-1751 AC3 a signed-out login is no hold set on purpose', ctx.loginHeld ?? null, null);
  noLogin(ctx, 'set off later', { onPurpose: true });
  t('DS-1751 AC3 nor does a later reason set on purpose make the first one so', ctx.loginHeld ?? null, null);
}

// DS-1751: the repo's Claude login set off (desk-env logins set) is a hold set on purpose.
{
  const { ctx } = fakeCtx({}, { repoSub: { login: null, off: { name: 'work' }, email: repo.account, from: 'config §3b Subscription', fix: 'the row' } });
  t('DS-1751 AC1 a Claude login set off starts nothing, and is a login hold set on purpose', j([repoLogin(ctx), ctx.loginHeld != null, ctx.loginHeld === ctx.noLoginWhy]), j([null, true, true]));
  const wrong = fakeCtx({ work: { state: 'signed in', email: 'other@example.com' } }).ctx;
  repoLogin(wrong);
  t('DS-1751 AC3 one signed in to another account is not', j([wrong.noLoginWhy != null, wrong.loginHeld ?? null]), j([true, null]));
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
    usageHold: null, usageStop: false,
  });
  const pre = preflight(ctx, 'ABC-1', '/wt', { AUTOPILOT_MODEL: 'opus' });
  t('AC3 the preflight reports the usage limit', pre.limit, true);
  t('AC3 as a failure, not a pass', pre.failure != null, true);
  t('AC3 with its cost read', j(pre.cost), j({ usd: 0.02, turns: 1, skipped: false }));
  t('AC3 it ran spawn-worker.sh in preflight mode only', j(calls.map((c) => [c.cmd, ...c.args])), j([['bash', '/bin-dir/spawn-worker.sh', 'ABC-1', '/wt', 'preflight']]));
  t('AC3 from the main checkout, with the preflight flag and the finder model set', `${calls[0].opts.cwd} ${calls[0].opts.env.AUTOPILOT_PREFLIGHT} ${calls[0].opts.env.AUTOPILOT_FINDER_MODEL}`, '/main 1 opus');
  preflightHitLimit(ctx, { key: 'ABC-1' }, pre.cost, repo);
  t('AC3 the batch holds for the limit', j(ctx.usageHold), j({ type: 'seven_day', resetsAt: 1900000000, preflight: 'ABC-1', login: repo }));
  t('AC3 and nothing else spawns this pass', ctx.usageStop, true);
  t('AC3 the report says it was not a failure', ctx.report.stalled[0], `ABC-1: its preflight was refused at ${limitName('seven_day')} — not failed, and nothing else spawns until the limit lifts`);
  t('AC3 the preflight is logged with its cost', j(logged), j([['ABC-1', pre.cost]]));
  t('AC3 and no worker started: the preflight was the only call', calls.length, 1);
  preflightHitLimit(ctx, { key: 'ABC-2' }, pre.cost, repo);
  t('AC3 a second refusal keeps the first hold', ctx.usageHold.preflight, 'ABC-1');
}

// AC3: one refused on another login waits for that login alone.
{
  const other = { tool: 'claude', name: 'spare', folder: '~/.claude-spare', dir: '/spare', configDir: '/spare' };
  const { ctx } = fakeCtx({}, {
    logPreflight: () => {}, onRepoLogin: () => false, probeOnce: () => { throw new Error('no probe'); },
    usageHold: null, usageStop: false,
  });
  preflightHitLimit(ctx, { key: 'ABC-3' }, {}, other);
  t('AC3 and the batch goes on', `${ctx.usageHold} ${ctx.usageStop} ${ctx.report.paused.length}`, 'null false 1');
}

// DS-1448 AC5: a limit naming a model-scoped type keeps that type on the hold, and limitModel names its
// model family, which the pass records beside it (test_pass_workers_kills.sh). No such event has been
// recorded, so it is the shape of a recorded rejection with that type in it; the overage window
// (tests/fixtures/usage-windows-overage.jsonl) and a type desk has never seen name no model.
{
  const rejected = (type) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1900000000, rateLimitType: type } });
  const holdOn = (type) => {
    const { ctx } = fakeCtx({}, { logPreflight: () => {}, onRepoLogin: () => true, usageHold: null, usageStop: false,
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
// starts on, as a ticket's start does. `limited` names the logins the usage limit refuses.
const reviewCtx = (limited) => {
  const runs = [];
  const { ctx } = fakeCtx({ work: { state: 'signed in', email: repo.account } }, {
    logPreflight: () => {}, usageHold: null, usageStop: false,
    onRepoLogin: (login) => login === repo,
    probeOnce: () => ({ limit: { type: 'seven_day', resetsAt: 1900000000 } }),
  });
  const dirOf = (vars) => vars.AUTOPILOT_LOGIN_DIR ?? '/own';
  const run = (vars) => { runs.push(dirOf(vars)); const at = limited.includes(dirOf(vars)); return { limit: at, failure: at ? 'usage limit' : null, cost: { usd: 0.01, turns: 1, skipped: false } }; };
  return { ctx, runs, run };
};
// DS-1724: a Claude limit on the default holds as a usage hold, with no fallback: tried once, it waits.
{
  const { ctx, runs, run } = reviewCtx(['/work']);
  const r = limitPreflight(ctx, 'shadow.DS-1', repoLogin(ctx), run);
  t('DS-1724 refused on the default, the preflight is not run again on any other login', j(runs), j(['/work']));
  t('DS-1724 it waits, naming the default', r.wait, 'its preflight was refused at the usage limit on login work');
  t('DS-1724 the batch holds as a usage hold on the default', `${ctx.usageHold?.type} ${ctx.usageHold?.login?.name} ${ctx.usageHold?.preflight} ${ctx.usageStop}`, 'seven_day work shadow.DS-1 true');
  t('DS-1724 and the pick stays on the default', r.pick.login, repo);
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
    const made = fakeCtx({}, { repoSub: { login: null, go, email: go.account, source: 'default' }, repoGo: { sub: go, why: null, kind: null, ...gate },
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
  t('DS-1274 a Fable escalation try on a Go repo starts on the pass\'s own Claude login, no Go model or key', j([fable?.login === own, fable?.vars, fable?.go ?? null, fable?.row]), j([false, null, null, null]));
  t('DS-1274 a prohibited escalation cannot start during a Go limit', startPick(goCtx({ why: 'at its monthly limit until Dec 31 00:00', kind: 'limit' }).ctx, { task: true, fable: true }) === null, true);
  t('DS-1274 any other fix try on a Go repo starts on the subscription', j(startPick(goCtx({}).ctx, { task: true })?.vars), j({ AUTOPILOT_MODEL: 'opencode-go/kimi-k3.1-pro', AUTOPILOT_GO_KEY: '/keys/plus.key' }));

  // A repo coding on a subscription of another kind in the table starts there the same way, on
  // its model and key file; one coding with a model its kind does not serve starts nothing.
  const tp = { tool: TP_KIND, name: 'tp', folder: '~/.config/desk/test-logins/tp.key', dir: '/keys/tp.key', n: 8, plan: null, account: null, model: `${TP_KIND}/glm-5.3` };
  const tpCtx = (sub) => fakeCtx({}, { repoSub: { login: null, go: sub, email: null, source: 'row' }, repoGo: { sub, why: null, kind: null } });
  const tpMade = tpCtx(tp);
  const tpPick = repoLogin(tpMade.ctx);
  t('DS-1764 AC2 a worker starts on the fixture provider subscription\'s model and key file, on the pass\'s own login',
    j([tpPick?.vars, tpPick?.login === own, tpPick?.line, tpMade.stalls]), j([{ AUTOPILOT_MODEL: `${TP_KIND}/glm-5.3`, AUTOPILOT_GO_KEY: '/keys/tp.key' }, true, ' on #8 Test', []]));
  const tpOther = tpCtx({ ...tp, model: 'opencode-go/kimi-k3.1-pro' });
  t('DS-1764 a fixture provider subscription coding with a Go model starts nothing, naming its kind',
    repoLogin(tpOther.ctx) === null && /opencode-go\/kimi-k3\.1-pro, not a Test Provider model/.test(tpOther.stalls[0] ?? ''), true);
  let tpDefault = null;
  try { setCodingDefault({ errors: [], logins: [], go: [tp] }, tp); } catch (e) { tpDefault = e.message; }
  t('DS-1764 a fixture provider subscription is refused as the coding default, naming the repo pin instead',
    tpDefault, `#8 ${TP_KIND} tp is a Test Provider subscription, which codes only for a repo pinned to it, never as the coding default: desk-env subscription set <repo> coding <n>`);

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
  const check = { state: "accepted", usage: { seven_day: { used: 40 } } };
  const room = goCtx({ check });
  room.ctx.goFullWhy = (go, carried) => { t("DS-1855 AC1 the start receives the gate check", carried, check); return null; };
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
    const made = fakeCtx(states, { repoSub: { login: null, codex: pro, email: null, source: 'row' }, subs: { logins: [pro], go: [] },
      nativeModel: () => 'gpt-6.2-sol', codexUntil: () => null, sayWait: (cause, line) => waits.push([cause, line]), ...extra });
    return { ...made, waits };
  };
  const { ctx, stalls } = codexCtx({ pro: { state: 'signed in' } });
  const pick = repoLogin(ctx);
  t('DS-1303 AC1 a worker starts on the Codex login\'s folder, with no Claude model', j(pick?.vars), j({ AUTOPILOT_MODEL: 'gpt-6.2-sol', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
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

  // DS-1751: a login set off, or a subscription waiting at its usage limit, is a hold set on purpose
  // (ctx.loginHeld, which the pass records for the promised-flow checks); one signed out is not.
  t('DS-1751 AC1 a Codex login set off is a login hold set on purpose', j([off.ctx.loginHeld != null, off.ctx.loginHeld === off.ctx.noLoginWhy]), j([true, true]));
  t('DS-1751 AC1 so is a subscription waiting at its usage limit', j([full.ctx.loginHeld != null, full.ctx.loginHeld === full.ctx.noLoginWhy]), j([true, true]));
  t('DS-1751 AC3 a Codex login signed out is not', j([out.ctx.noLoginWhy != null, out.ctx.loginHeld ?? null]), j([true, null]));

  // A preflight refused at the limit waits there: no Claude login is probed, nothing falls back.
  const late = codexCtx({ pro: { state: 'signed in' } }, { onRepoLogin: () => { throw new Error('probed a Claude login'); } });
  const r = limitPreflight(late.ctx, 'DS-9', repoLogin(late.ctx), () => ({ failure: 'x', limit: true, limitWhy: '#1 Codex is at its usage limit', cost: {} }));
  t('DS-1303 AC7 a Codex preflight at its limit waits, naming it, on no other subscription', /new work waits for #1 Codex, whose preflight was refused at its usage limit \(#1 Codex is at its usage limit\); it never moves/.test(r.wait ?? ''), true);

  t('DS-1303 a review on a Codex-coding repo starts on the pass\'s own login', `${reviewPick(ctx)?.login === own} ${j(reviewPick(ctx)?.vars)}`, 'true {}');
  t('DS-1303 a pick on the Codex login reads as the pass\'s own for work that pushes', `${j(reviewOf(ctx, pick)?.vars)} ${j(reviewVars(pick.vars))}`, '{} {}');
  t('DS-1303 a base fix or other task on a Codex repo takes the pass\'s own login', `${taskPick(ctx)?.login === own} ${j(taskPick(ctx)?.vars)}`, `true ${j(pick.vars)}`);
  // DS-1274: a round resuming at a later stage runs on Claude on a Codex repo, so a signed-out Codex
  // login does not hold it, while a fresh build still waits for that login.
  const outLater = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1274 a later-stage round on a Codex repo waits while the configured login is signed out', `${startPick(outLater.ctx, { later: true })?.login === own} ${outLater.stalls.length}`, 'false 1');
  t('DS-1274 a fresh build there still starts nothing', startPick(outLater.ctx, {}), null);
  // A round asked for as a later stage that resumeRound sends back to Stage 0 is a fresh Codex build again.
  const own0 = startPick(ctx, { later: true });
  t('DS-1274 a later-stage round sent back to Stage 0 is picked on the Codex subscription again', j(freshPick(ctx, own0, { stage: null })?.vars), j({ AUTOPILOT_MODEL: 'gpt-6.2-sol', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
  t('DS-1274 and with that login signed out it waits, starting nothing on Claude', freshPick(outLater.ctx, startPick(outLater.ctx, { later: true }), { stage: null }), null);
  t('DS-1274 one that does resume keeps the pass\'s own login', freshPick(ctx, own0, { stage: '4' }) === own0, true);
  t('DS-1274 a fix try keeps its own login', freshPick(ctx, own0, { stage: null, fixing: true }) === own0, true);
  // DS-1274: no cloud session runs on Codex or OpenCode Go, so those repos' cloud-eligible tickets run here.
  t('DS-1274 a Codex-coding repo has a cloud gap naming its subscription', subscriptionCloudGap({ codex: { name: 'pro' } }, null)?.why, 'this repo codes on Codex pro, and no cloud session runs on Codex');
  t('DS-1274 a numbered one is named by number and plan', /^this repo codes on #1 Codex.*, and no cloud session runs on Codex$/.test(subscriptionCloudGap({ codex: { ...pro, n: 1 } }, null)?.why ?? ''), true);
  t('DS-1274 a Go-coding repo has its own', /no cloud session runs on OpenCode Go$/.test(subscriptionCloudGap({ go: {} }, { sub: { tool: 'opencode-go', name: 'plus', folder: '/k', dir: '/k', n: 6, plan: 'Go Plus', account: null, model: 'opencode-go/kimi-k3.1-pro' } })?.why ?? ''), true);
  t('DS-1274 a Claude repo has none', subscriptionCloudGap({ login: own }, null), null);
  t('DS-1764 AC5 a repo coding on any endpoint subscription is refused a cloud session, naming its kind',
    subscriptionCloudGap({ go: {} }, { sub: { tool: TP_KIND, name: 'tp', folder: '/k', dir: '/k', n: 8, plan: null, account: null, model: `${TP_KIND}/glm-5.3` } })?.why,
    'this repo codes on #8 Test, and no cloud session runs on Test Provider');
  const preOut = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] usage-limit: #1 Codex is at its usage limit\n  LIMIT  FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  t('DS-1303 a preflight reads the usage-limit line\'s reason', `${preOut.limit} ${preOut.limitWhy}`, 'true #1 Codex is at its usage limit');
  // A sign-out only the preflight saw waits for a sign-in, as one codexPick saw does: never a failure.
  const outPre = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] signed-out: #1 Codex is signed out: sign it in\n  SIGNIN FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  t('DS-1303 AC7 a preflight reads the signed-out line', `${outPre.limit} ${outPre.signedOutWhy}`, 'false #1 Codex is signed out: sign it in');
  const gone = codexCtx({ pro: { state: 'signed in' } });
  const g = limitPreflight(gone.ctx, 'DS-9', repoLogin(gone.ctx), () => outPre);
  t('DS-1303 AC7 a Codex preflight that finds it signed out waits for a sign-in, telling the person', `${g.noLogin} ${g.wait} ${/#1 Codex is signed out: sign it in/.test(gone.stalls[0] ?? '')}`, 'true null true');
  // A hold after slow starts that only the preflight met lifts by itself: a wait, never a failure or a stall.
  const heldPre = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] held: #1 Codex is held until 2026-12-24T12:10:00.000Z: x\n  HELD   FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  const heldAt = codexCtx({ pro: { state: 'signed in' } });
  const h = limitPreflight(heldAt.ctx, 'DS-9', repoLogin(heldAt.ctx), () => heldPre);
  t('DS-1936 AC2 a Codex preflight that meets a hold after slow starts waits for it to lift', j([/new work waits: #1 Codex is held until 2026-12-24T12:10:00\.000Z/.test(h.wait ?? ''), heldAt.waits.map((w) => w[0]), heldAt.stalls.length]), j([true, ['timer'], 0]));
  const fixGone = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1303 a fix try or handoff on a Codex repo holds while its Codex login is signed out', taskPick(fixGone.ctx) === null, true);
  // DS-1304 AC7: a review fix-up on a Codex-built PR runs as a Codex worker on the repo's subscription.
  t('DS-1304 AC7 a review fix-up on a Codex-built PR starts on the Codex subscription', j(startPick(ctx, { task: true, codexFix: true })?.vars), j({ AUTOPILOT_MODEL: 'gpt-6.2-sol', AUTOPILOT_CODEX_HOME: '/codex/pro', AUTOPILOT_CODEX_SUB: 'pro' }));
  t('DS-1304 AC7 and waits for that subscription while it is signed out', startPick(fixGone.ctx, { task: true, codexFix: true }), null);
  t('DS-1304 a legacy Fable escalation is refused', startPick(ctx, { task: true, codexFix: true, fable: true }) === null, true);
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
  const spare = { tool: 'claude', name: 'spare', folder: '~/.claude-spare', dir: '/spare', configDir: '/spare' };
  const subs = { logins: [{ ...repo, seq: 0, fee: { plan: 'Ultra' } }, { ...spare, seq: 1 }], go: [] };
  const { ctx } = fakeCtx({ work: { state: 'signed in', email: repo.account } }, { subs });
  t('DS-1277 AC10 a Claude start line names its subscription by number and plan', repoLogin(ctx)?.line, ' login=work on #1 Claude Ultra');
}

{
  const { ctx } = fakeCtx({}, { logPreflight: () => {}, sayWait: () => {} });
  const go = { label: '#4 Go' };
  preflightHitLimit(ctx, { key: 'DS-1855' }, {}, repo, null, go, 'seven-day limit');
  t('DS-1855 a base try Go refused names Go', ctx.loginHeld.includes('#4 Go'), true);
  t('DS-1855 a Go refusal does not stop Claude work', !!ctx.usageStop, false);
}
// A Go resume refused at its limit, then a ticket whose Claude login is signed out: the sign-out is still
// said to the person, and only the resume is among the tickets the hold refused.
{
  const p = passCtx({ env: {}, state: '/nowhere', writer: () => ({}), run: () => null, flushLines: () => [] });
  const waits = [];
  const logged = [];
  const { ctx, stalls } = fakeCtx({ work: signedOutState }, { logPreflight: (key, cost, opts) => logged.push([key, opts]), sayWait: (kind, line) => waits.push([kind, line]),
    loginHeld: null, loginRefused: [], heldKeys: [], heldBy: p.heldBy, loginHeldRec: p.loginHeldRec });
  goResumeHitLimit(ctx, { key: 'ABC-6' }, {}, { label: '#4 Go' }, 'seven-day limit');
  t('DS-1855 a refused Go resume waits, naming Go', j(waits), j([['usage-reset', 'ABC-6: waits for #4 Go, whose preflight was refused at its usage limit (seven-day limit)']]));
  t('a refused Go resume logs its preflight as a resume\'s', j(logged), j([['ABC-6', { resume: true }]]));
  t('DS-1855 it leaves new work free to start', ctx.noLoginWhy, null);
  repoLogin(ctx);
  ctx.loginRefused.push('ABC-7');
  t('DS-1855 a signed-out Claude login after it is still said to the person', stalls.length, 1);
  t('DS-1855 and the ticket it stopped is not recorded as held on purpose', j(ctx.loginHeldRec().tickets), j(['ABC-6']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
