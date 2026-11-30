// suite: pass start login: the login a new session starts on, and its preflight at the usage limit
// layer: L1
import {
  noLogin,
  preflight,
  preflightHitLimit,
  repoLogin,
} from '../desk/bin/pass/start-login.mjs';
import { signInCommand } from '../desk/bin/logins.mjs';
import { limitName } from '../desk/bin/usage-limit.mjs';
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
  const cloud = repoLogin(ctx, { fallback: false });
  t('AC2 a cloud session never starts on the fallback: the signed-out repo login gives none', cloud, null);
  t('AC2 and the stall names the repo login signed out', ctx.noLoginWhy, `this repo's subscription work@example.com (login work, ~/.claude-work) is signed out, so nothing new starts for this repo; it never falls back to another. Sign it in, in another terminal: ${signInCommand(repo)}`);
}

// AC2: the same logins with this pass still on the default: nothing falls back, and the stall is said once.
{
  const { ctx, checked, stalls } = fakeCtx({ work: signedOutState, spare: fbIn });
  t('AC2 off the fallback, a signed-out repo login starts nothing', repoLogin(ctx), null);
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

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
