// suite: pass start login: the login a new session starts on, and its preflight at the usage limit
// layer: L1
// First, so the fixture endpoint subscription kind is in the table before any desk module reads it.
import { TP_KIND } from './endpoint-test-row.mjs';
import { nextCheck } from '../desk/bin/capacity-check.mjs';
import { codexFixUp } from '../desk/bin/codex-attempt.mjs';
import { setCodingDefault, signInCommand } from '../desk/bin/logins.mjs';
import { passRecord } from '../desk/bin/pass-decisions.mjs';
import { passCtx } from '../desk/bin/pass/ctx.mjs';
import {
  checkpointPick,
  freshPick,
  goResumeHeld,
  goResumeHitLimit,
  limitPreflight,
  noLogin,
  poolWhy,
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
import { holdUsage } from '../desk/bin/pass/hold-reading.mjs';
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
    loginChecks: null, noLoginWhy: null,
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
  // With a reader of the login's usage, the hold carries the reading as it was then.
  const at = Date.now() - 40_000;
  const read = [];
  Object.assign(ctx, { usageHold: null, loginReading: (login) => { read.push(login.name); return { five_hour: null, seven_day: { utilization: 0.04, resetsAt: 1900000000 }, at, none: ['five_hour'] }; } });
  preflightHitLimit(ctx, { key: 'ABC-3' }, pre.cost, repo);
  preflightHitLimit(ctx, { key: 'ABC-4' }, pre.cost, repo);
  const { reading_age_s: age, ...usage } = holdUsage(ctx.usageHold);
  t('DS-1829 AC1 a refused preflight\'s hold carries its login\'s reading and age, read once', j([usage, age >= 40 && age < 50, read]),
    j([{ login: 'work', vendor: 'claude', window: 'seven_day', pct: 4, resets_at: new Date(1900000000 * 1000).toISOString() }, true, ['work']]));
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
  ctx.subscriptionHolds = [];
  ctx.loginReading = () => ({ five_hour: null, seven_day: { utilization: 0.97, resetsAt: 1900000000 }, at: Date.now() - 40_000, none: ['five_hour'] });
  preflightHitLimit(ctx, { key: 'ABC-3' }, {}, other, { type: 'seven_day', resetsAt: 1900000000 });
  t('DS-1965 AC3 that login\'s limit is the ticket\'s reason for not starting', ctx.turnedBack?.['ABC-3'],
    `the usage limit was met this pass: its preflight was refused at ${limitName('seven_day')} on its own login ${other.name}, which it waits for`);
  const { login, vendor, window, pct } = holdUsage(ctx.subscriptionHolds[0]);
  t('DS-1829 AC1 the record names that login and its reading, and the batch still goes on', j([login, vendor, window, pct, ctx.usageHold, ctx.usageStop]), j(['spare', 'claude', 'seven_day', 97, null, false]));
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

  const monthReset = Math.floor(Date.now() / 1000) + 86400;
  const month = goCtx({ why: 'at its monthly limit until x', kind: 'limit', window: 'monthly', resetsAt: monthReset, claude: { five_hour: null, seven_day: null, at: Date.now() - 5000, none: [], others: { monthly: { utilization: 1.02, resetsAt: monthReset } } } });
  repoLogin(month.ctx);
  t('DS-1829 AC1 AC4 a Go subscription at its limit is the hold the record names, by name', j([holdUsage(month.ctx.subscriptionHolds[0])].map(({ reading_age_s: age, ...rest }) => [rest, age])),
    j([[{ login: 'plus', vendor: 'go', window: 'monthly', pct: 102, resets_at: new Date(monthReset * 1000).toISOString() }, 5]]));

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
  // The gate read the week fuller, before the 5-hour window filled.
  const goRead = (five, week, at) => ({ five_hour: { utilization: five, resetsAt: monthReset }, seven_day: { utilization: week, resetsAt: monthReset + 9 }, at, none: [] });
  const fiveFull = () => ({ why: '#6 Go Plus is at its 5-hour limit until 14:00', window: 'five_hour', resetsAt: monthReset, claude: goRead(1, 0.8, Date.now() - 2000) });
  late.ctx.repoGo.claude = goRead(0.6, 0.8, Date.now() - 600_000);
  late.ctx.goStanding = fiveFull;
  const runs = [];
  const r = limitPreflight(late.ctx, 'DS-9', latePick, (vars) => { runs.push(vars); return { failure: null, limit: false, cost: {} }; });
  t('DS-1277 AC8 a Go window filled mid-pass holds the start before its preflight, failing nothing',
    `${runs.length} ${/: new work waits, as #6 Go Plus is at its 5-hour limit until 14:00; it never moves to another subscription$/.test(r.wait ?? '')} ${r.pre?.failure}`, '0 true null');
  t('DS-1277 AC8 said once as a wait, and later picks this pass wait too', `${late.waits.length} ${late.waits[0]?.[0]} ${repoLogin(late.ctx)} ${late.waits.length}`, '1 usage-reset null 1');
  const goHeld = (c) => { const { reading_age_s: age, ...rest } = holdUsage(c.subscriptionHolds[0]); return j([rest, age < 60]); };
  t('DS-1829 AC1 the record names the window filled mid-pass, from the check that found it full, not the start gate\'s',
    goHeld(late.ctx), j([{ login: 'plus', vendor: 'go', window: 'five_hour', pct: 100, resets_at: new Date(monthReset * 1000).toISOString() }, true]));
  const check = { state: "accepted", usage: { seven_day: { used: 40 } } };
  const room = goCtx({ check });
  room.ctx.goStanding = (go, carried) => {
    t("DS-1855 AC1 the start receives the gate check", carried, check);
    return { why: null, window: null, resetsAt: null, claude: goRead(0.98, 0.4, Date.now() - 2000) };
  };
  const roomRuns = [];
  t('DS-1277 with room the preflight runs', limitPreflight(room.ctx, 'DS-9', repoLogin(room.ctx), (vars) => { roomRuns.push(vars); return { failure: null, limit: false, cost: {} }; }).wait ?? roomRuns.length, 1);
  t('DS-1829 with room there is no hold to record', room.ctx.subscriptionHolds?.[0] ?? null, null);
  // Refused all the same: OpenCode names no window, so the record gives the fullest of the check just made.
  Object.assign(room.ctx, { onRepoLogin: () => false, logPreflight: () => {} });
  limitPreflight(room.ctx, 'DS-9', repoLogin(room.ctx), () => ({ failure: 'x', limit: true, limitWhy: 'x', limitDetails: null, cost: {} }));
  t('DS-1829 AC1 a refused Go preflight is recorded on its subscription, not the pass\'s Claude login',
    goHeld(room.ctx), j([{ login: 'plus', vendor: 'go', window: 'five_hour', pct: 98, resets_at: new Date(monthReset * 1000).toISOString() }, true]));

  // A blind audit or shadow review keeps its own fixed model: on a Go-coding repo it runs on the pass's
  // own login, never on the subscription's model and key, and the subscription's limit does not hold it.
  const audit = goCtx({ why: 'at its monthly limit until Dec 31 00:00', kind: 'limit' });
  audit.ctx.goStanding = fiveFull;
  const auditPick = reviewPick(audit.ctx);
  t('DS-1277 a review on a Go-coding repo starts on the pass\'s own login with no Go variables', `${auditPick?.login === own} ${j(auditPick?.vars)} ${auditPick?.line === ''}`, 'true {} true');
  const auditRuns = [];
  const ar = limitPreflight(audit.ctx, 'audit.DS-9', auditPick, (vars) => { auditRuns.push(vars); return { failure: null, limit: false, cost: {} }; });
  t('DS-1277 and the subscription\'s limit neither holds it nor reaches its preflight', `${ar.wait} ${j(auditRuns)} ${audit.waits.length}`, 'null [{}] 0');
  t('DS-1277 a pick limitPreflight moved to that names the Go subscription reads as the pass\'s own login', j(reviewOf(ctx, pick)?.vars), '{}');
  t('DS-1277 and its variables carry no Go model or key', j(reviewVars(pick.vars)), '{}');
  // The account checked is the one the session spends: a review's is the pass's own login, not Go's.
  const asked = [];
  audit.ctx.poolHeld = (sub) => { asked.push([sub.tool, sub.dir]); return sub.tool === 'claude' ? 'another computer owns it' : null; };
  const pooled = limitPreflight(audit.ctx, 'audit.DS-9', auditPick, (vars) => { auditRuns.push(vars); return { failure: null, limit: false, cost: {} }; });
  t('DS-1894 AC1 a review waits, with no preflight, while another computer owns the account it would spend', j([pooled.wait, pooled.pool, auditRuns.length]), j(['another computer owns it', true, 1]));
  t('DS-1894 AC1 the coding start beside it is checked on the Go subscription, and starts', j([poolWhy(audit.ctx, pick), asked]), j([null, [['claude', '/own'], ['opencode-go', pick.go.key_file]]]));
  const accounts = [];
  poolWhy({ subs: { logins: [], go: [go] }, poolHeld: (sub) => { accounts.push(sub.account); return null; } }, { login: own, go: pick.go });
  t('DS-1894 AC1 a Go session recorded with no email is checked on its key file\'s account', j(accounts), j(['ben@x.io']));
  const tpSub = { tool: 'vercel-token-pass', name: 'tp', folder: '/keys/tp.key', dir: '/keys/tp.key', account: 'team@x.io', model: 'vercel-token-pass/zai/glm-5.3' };
  const seen = [];
  for (const rows of [[go, tpSub], [go]]) poolWhy({ subs: { logins: [], go: rows }, poolHeld: (sub) => { seen.push([sub.tool, sub.account]); return null; } }, { login: own, go: { name: 'tp', key_file: tpSub.dir, model: tpSub.model } });
  t('a Token Pass session is checked on its own subscription\'s account, and as Token Pass with that row gone', j(seen), j([['vercel-token-pass', 'team@x.io'], ['vercel-token-pass', null]]));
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
      nativeModel: () => 'gpt-6.2-sol', codexReading: () => ({ until: null }), sayWait: (cause, line) => waits.push([cause, line]), ...extra });
    return { ...made, waits };
  };
  const resets = Math.floor(Date.now() / 1000) + 3600;
  const codexFull = { until: resets, claude: { five_hour: { utilization: 1, resetsAt: resets }, seven_day: { utilization: 0.4, resetsAt: resets + 86400 }, at: Date.now() - 90_000, none: [] } };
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

  const full = codexCtx({ pro: { state: 'signed in' } }, { codexReading: () => codexFull });
  t('DS-1303 AC7 at its limit no worker starts', repoLogin(full.ctx), null);
  t('DS-1303 AC7 it waits for that subscription\'s reset, as a wait not a stall', `${full.waits.length} ${full.waits[0]?.[0]} ${full.stalls.length} ${/new work waits for #1 Codex, which is at its usage limit until .*; it never moves to another subscription/.test(full.waits[0]?.[1] ?? '')}`, '1 usage-reset 0 true');

  const seen = (h) => { const { reading_age_s: age, ...rest } = holdUsage(h); return j([rest, age >= 90 && age < 100]); };
  const proFull = j([{ login: 'pro', vendor: 'codex', window: 'five_hour', pct: 100, resets_at: new Date(resets * 1000).toISOString() }, true]);
  t('DS-1829 AC1 a Codex subscription at its limit is the hold the record names, with its reading', seen(full.ctx.subscriptionHolds[0]), proFull);
  t('DS-1829 one signed out is no usage hold', out.ctx.subscriptionHolds?.[0] ?? null, null);

  // DS-1751: a login set off, or a subscription waiting at its usage limit, is a hold set on purpose
  // (ctx.loginHeld, which the pass records for the promised-flow checks); one signed out is not.
  t('DS-1751 AC1 a Codex login set off is a login hold set on purpose', j([off.ctx.loginHeld != null, off.ctx.loginHeld === off.ctx.noLoginWhy]), j([true, true]));
  t('DS-1751 AC1 so is a subscription waiting at its usage limit', j([full.ctx.loginHeld != null, full.ctx.loginHeld === full.ctx.noLoginWhy]), j([true, true]));
  t('DS-1751 AC3 a Codex login signed out is not', j([out.ctx.noLoginWhy != null, out.ctx.loginHeld ?? null]), j([true, null]));

  // A preflight refused at the limit waits there: no Claude login is probed, nothing falls back.
  const late = codexCtx({ pro: { state: 'signed in' } }, { onRepoLogin: () => { throw new Error('probed a Claude login'); } });
  const r = limitPreflight(late.ctx, 'DS-9', repoLogin(late.ctx), () => ({ failure: 'x', limit: true, limitWhy: '#1 Codex is at its usage limit', cost: {} }));
  t('DS-1303 AC7 a Codex preflight at its limit waits, naming it, on no other subscription', /new work waits for #1 Codex, whose preflight was refused at its usage limit \(#1 Codex is at its usage limit\); it never moves/.test(r.wait ?? ''), true);

  const lateFull = codexCtx({ pro: { state: 'signed in' } });
  const latePro = repoLogin(lateFull.ctx);
  lateFull.ctx.codexReading = () => codexFull;
  limitPreflight(lateFull.ctx, 'DS-9', latePro, () => ({ failure: 'x', limit: true, limitWhy: 'x', cost: {} }));
  t('DS-1829 AC1 and one its preflight found at its limit', seen(lateFull.ctx.subscriptionHolds[0]), proFull);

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
  t('DS-1965 AC4 the sign-in problem is the ticket\'s reason for not starting', j(gone.ctx.turnedBack ?? null), j({ 'DS-9': 'no login could start a new session: #1 Codex is signed out: sign it in' }));
  // A hold after slow starts that only the preflight met lifts by itself: a wait, never a failure or a stall.
  const heldPre = preflight({ shOut: () => ({ out: '[preflight] DS-1\n[preflight] held: #1 Codex is held until 2026-12-24T12:10:00.000Z: x\n  HELD   FAIL (x)' }), bin: '/b', main: '/m', models: {} }, 'DS-1', '/wt', {});
  const heldAt = codexCtx({ pro: { state: 'signed in' } });
  const h = limitPreflight(heldAt.ctx, 'DS-9', repoLogin(heldAt.ctx), () => heldPre);
  t('DS-1936 AC2 a Codex preflight that meets a hold after slow starts waits for it to lift', j([/new work waits: #1 Codex is held until 2026-12-24T12:10:00\.000Z/.test(h.wait ?? ''), heldAt.waits.map((w) => w[0]), heldAt.stalls.length]), j([true, ['timer'], 0]));
  t('DS-1829 and the decision record is told it is a slow-start wait, not a usage hold', j([heldAt.ctx.subscriptionHolds?.[0] ?? null,heldAt.ctx.slowStartWait, full.ctx.slowStartWait ?? false]), j([null, true, false]));
  const fixGone = codexCtx({ pro: { state: 'signed out' } });
  t('DS-1303 a fix try or handoff on a Codex repo holds while its Codex login is signed out', taskPick(fixGone.ctx) === null, true);
  // On a Codex repo a checkpoint starts on the pass's own login, and only where its approval names it.
  const to = (name) => checkpointPick(ctx, { approved: { to: name } });
  t('DS-1870 AC2 a checkpoint approved for the pass\'s own login starts on it on a Codex repo', j([to('own')?.login === own, to('own')?.codex ?? null, to('own')?.vars]), j([true, null, {}]));
  t('DS-1870 any other approval keeps the configured subscription', j([to('pro')?.codex?.name, to('spare')?.codex?.name, checkpointPick(ctx, {})?.codex?.name]), j(['pro', 'pro', 'pro']));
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
  t('DS-1829 AC1 and its hold is recorded on Go', ctx.subscriptionHolds[0]?.vendor, 'go');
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
  t('DS-1829 AC1 and its hold is recorded on Go', ctx.subscriptionHolds[0]?.vendor, 'go');
  t('a refused Go resume logs its preflight as a resume\'s', j(logged), j([['ABC-6', { resume: true }]]));
  t('DS-1855 it leaves new work free to start', ctx.noLoginWhy, null);
  repoLogin(ctx);
  ctx.loginRefused.push('ABC-7');
  t('DS-1855 a signed-out Claude login after it is still said to the person', stalls.length, 1);
  t('DS-1855 and the ticket it stopped is not recorded as held on purpose', j(ctx.loginHeldRec().tickets), j(['ABC-6']));
}

// DS-1868: one pass meets the limits of two subscriptions, new work on Codex and a paused session on Go. The
// record keeps the one that resets first, whichever the pass met first, and the batch's next check is set for it.
{
  const now = Date.now();
  const at = (hours) => Math.floor(now / 1000) + hours * 3600;
  const iso = (s) => new Date(s * 1000).toISOString();
  const pro = { tool: 'codex', name: 'pro', folder: '~/.codex-logins/pro', dir: '/codex/pro', configDir: '/codex/pro', rule: 'in rotation', seq: 0 };
  const go = { name: 'plus', label: '#6 Go Plus', key_file: '/keys/plus.key' };
  const spare = { tool: 'claude', name: 'spare', folder: '~/.claude-spare', dir: '/spare', configDir: '/spare' };
  const waits = {
    codex: { key: 'ABC-1', kind: 'new', verdict: 'held', reason: 'no-login', stage: '0', pool: { login: 'pro', vendor: 'codex' } },
    go: { key: 'ABC-2', kind: 'resume', verdict: 'held', reason: 'usage', stage: '3', pool: { login: 'plus', vendor: 'go' } },
    claude: { key: 'ABC-3', kind: 'resume', verdict: 'held', reason: 'usage', stage: '3', pool: { login: 'spare', vendor: 'claude' } },
  };
  // The check left by a pass that met limits on Codex, Go and another Claude login, in the order `met` lists
  // them, each at the reset `resets` gives it, with a ticket waiting on each of `waiting` and `kept` the
  // check it had before.
  const checkAfter = (met, resets, waiting, kept) => {
    const { ctx } = fakeCtx({ pro: { state: 'signed in' } }, { repoSub: { login: null, codex: pro, email: null, source: 'row' }, subs: { logins: [pro], go: [] },
      sayWait: () => {}, logPreflight: () => {}, onRepoLogin: () => false, loginReading: () => null,
      codexReading: () => ({ until: resets.codex, claude: { five_hour: { utilization: 1, resetsAt: resets.codex }, seven_day: null, at: now, none: ['seven_day'] } }), goStanding: () => ({ why: 'at its 5-hour limit', window: 'five_hour', resetsAt: resets.go, claude: null }) });
    const meet = { codex: () => repoLogin(ctx), go: () => goResumeHeld(ctx, go), claude: () => preflightHitLimit(ctx, { key: 'ABC-3' }, {}, spare, { type: 'five_hour', resetsAt: resets.claude }) };
    for (const vendor of met) meet[vendor]();
    const line = passRecord({ at: new Date(now).toISOString(), repo: 'acme__w', limits: ctx.subscriptionHolds, kept, everyMs: 180_000, candidates: waiting.map((vendor) => waits[vendor]) });
    const check = nextCheck(kept, line, { now, random: () => 0 });
    return j(check && [check.event, check.pool.vendor, check.resets_at]);
  };
  const bothWays = (name, met, resets, want, { waiting = met, kept = null } = {}) => {
    for (const order of [met, [...met].reverse()]) t(`DS-1868 ${name}, ${order.join(' then ')}`, checkAfter(order, resets, waiting, kept), j(want));
  };
  bothWays('Go resets first', ['codex', 'go'], { codex: at(3), go: at(1) }, ['reset', 'go', iso(at(1))]);
  bothWays('Codex resets first', ['codex', 'go'], { codex: at(1), go: at(3) }, ['reset', 'codex', iso(at(1))]);
  bothWays('a Go reset past and not confirmed is retried first', ['codex', 'go'], { codex: at(1), go: at(-1) }, ['retry', 'go', iso(at(-1))]);
  const tried = { v: 1, event: 'retry', pool: { vendor: 'go', login: 'plus' }, resets_at: iso(at(-1)), set_at: iso(at(-0.1)), due_at: iso(at(0)), tries: 4 };
  bothWays('but not once its retries have backed off past the Codex reset', ['codex', 'go'], { codex: at(0.1), go: at(-1) }, ['reset', 'codex', iso(at(0.1))], { kept: tried });
  bothWays('a Claude limit with no known reset gives way', ['claude', 'go'], { claude: null, go: at(3) }, ['reset', 'go', iso(at(3))]);
  bothWays('so does one whose reset has passed', ['claude', 'go'], { claude: at(-1), go: at(3) }, ['reset', 'go', iso(at(3))]);
  // A review worker's limit: sooner, and no ticket waits on its login.
  bothWays('a limit no ticket waits on gives way to Codex', ['codex', 'claude'], { codex: at(3), claude: at(1) }, ['reset', 'codex', iso(at(3))], { waiting: ['codex'] });
  bothWays('and to Go', ['go', 'claude'], { go: at(3), claude: at(1) }, ['reset', 'go', iso(at(3))], { waiting: ['go'] });

  // A Token Pass session out of credit: its hold is Token Pass's own monthly one, never OpenCode Go's.
  const TP = 'vercel-token-pass';
  const tp = { name: 'tp', label: '#7 Token Pass', key_file: '/keys/tp.key', model: `${TP}/zai/glm-5.3` };
  const tpAfter = (check) => {
    const { ctx } = fakeCtx({}, { goStanding: () => ({ why: null, window: null, resetsAt: null, claude: null }) });
    const why = goResumeHeld(ctx, tp, check);
    const line = passRecord({ at: new Date(now).toISOString(), repo: 'acme__w', limits: ctx.subscriptionHolds ?? [], everyMs: 180_000, candidates: [{ ...waits.go, pool: { login: 'tp', vendor: TP } }] });
    const next = nextCheck(null, line, { now, random: () => 0 });
    return j([why, line.usage && [line.usage.vendor, line.usage.login, line.usage.window], next && [next.event, next.pool.vendor, next.resets_at]]);
  };
  t('DS-1762 a Token Pass resume out of credit is recorded and checked again as Token Pass\'s monthly limit', tpAfter({ state: 'limit', why: 'at its credit limit (x)', resetsAt: at(200) }),
    j(['#7 Token Pass is at its credit limit (x)', [TP, 'tp', 'monthly'], ['reset', TP, iso(at(200))]]));
  t('DS-1762 one whose credit cannot be read is retried', tpAfter({ state: 'limit', why: 'unreadable', resetsAt: null }), j(['#7 Token Pass is unreadable', [TP, 'tp', 'monthly'], ['retry', TP, null]]));
  t('DS-1762 a refused Token Pass key is no hold', tpAfter({ state: 'refused', why: 'key refused (x)', resetsAt: null }), j([null, undefined, null]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
