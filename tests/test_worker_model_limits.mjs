// suite: worker model limits on one Claude login
// layer: L1
import assert from 'node:assert/strict';
import { limitModel, limitName, usageLimit } from '../desk/bin/usage-limit.mjs';
import { workerFamily } from '../desk/bin/config-schema.mjs';
import { forgetGuessedLimit, rememberModelLimit, resumeOnModel, safeWorkerModel, workerModel } from '../desk/bin/worker-model.mjs';
import { preflight, preflightHitLimit } from '../desk/bin/pass/start-login.mjs';

const now = Date.parse('2026-12-22T01:00:00Z');
const reset = Math.floor(Date.now() / 1000) + 7 * 86400;
const login = { dir: '/login-6' };
const rejected = { type: 'rate_limit_event', rate_limit_info: {
  status: 'rejected', rateLimitType: 'seven_day_overage_included', resetsAt: reset,
  unifiedWindows: { five_hour: { status: 'allowed', utilization: 0.3 }, seven_day: { status: 'allowed', utilization: 0.55 } },
} };
const result = { type: 'result', api_error_status: 429, api_error_params: { limit_kind: 'model', limit_model: 'Fable' } };
const log = (...events) => events.map((e) => JSON.stringify(e)).join('\n');
const assistant = { type: 'assistant', is_api_error_message: true, api_error_params: result.api_error_params };
const fable = usageLimit(log(rejected, assistant, { type: 'result', api_error_status: 429 })).last;
assert.equal(fable.type, 'seven_day_fable');
assert.equal(fable.resetsAt, reset);
assert.equal(limitModel(fable.type), 'fable');
assert.equal(limitName(fable.type), 'the Fable weekly limit');
assert.equal(limitName('seven_day_opus'), 'the Opus weekly limit');
assert.equal(limitName('five_hour'), 'the 5-hour usage limit');
assert.equal(usageLimit(log(result)).last.type, 'seven_day_fable');
assert.equal(usageLimit(log(result)).last.resetsAt, null);
const window = structuredClone(rejected);
window.rate_limit_info.unifiedWindows.seven_day_opus = { status: 'rejected', resetsAt: reset };
assert.equal(usageLimit(log(window)).last.type, 'seven_day_opus');
assert.equal(usageLimit(log(window)).last.resetsAt, reset);
window.rate_limit_info.unifiedWindows.five_hour.status = 'rejected';
assert.equal(usageLimit(log(window)).last.type, 'seven_day_overage_included');

for (const model of [null, '', 'default', 'fable', 'Fable', 'claude-fable-5-2', 'fable[1m]']) assert.equal(safeWorkerModel(model), 'opus');
assert.equal(workerFamily('claude-opus-5-5[1m]'), 'opus');
const writes = [];
const ctx = { modelLimits: [], q: (...args) => writes.push(args) };
rememberModelLimit(ctx, fable, login);
assert.equal(writes.length, 1);
assert.equal(JSON.parse(writes[0][1].slice('model_limits='.length))[0].type, 'seven_day_fable');
assert.equal(workerModel('default', ctx.modelLimits, login, now), 'opus');
rememberModelLimit(ctx, { type: 'seven_day_opus', resetsAt: reset }, login);
assert.equal(workerModel('claude-opus-5-5', ctx.modelLimits, login, now), null);
assert.equal(workerModel('sonnet', ctx.modelLimits, login, now), 'sonnet');
assert.equal(workerModel('opus', ctx.modelLimits, { dir: '/another-login' }, now), 'opus');
rememberModelLimit(ctx, { type: 'seven_day_sonnet', resetsAt: reset }, login);
assert.equal(workerModel('opus', ctx.modelLimits, login, now), null);
assert.equal(workerModel('sonnet', ctx.modelLimits, login, reset * 1000), 'sonnet');
assert.equal(workerModel('haiku', ctx.modelLimits, login, now), 'haiku');
assert.equal(workerModel('sonnet', [{ type: 'seven_day_sonnet', resetsAt: reset, login_dir: login.dir }], login, now), 'opus');

const resumed = [];
const resumeCtx = { q: (...args) => resumed.push(args) };
const paused = { key: 'DS-1856', session_id: 'same-session' };
assert.equal(resumeOnModel(resumeCtx, paused, 'opus', fable, { rows: () => [], end: () => ({ left: [123] }) }), false);
assert.equal(resumed.length, 0);
assert.equal(resumeOnModel(resumeCtx, paused, 'opus', fable, { rows: () => [], end: () => ({ left: [] }) }), true);
assert.ok(resumed[0].includes('model=opus'));
assert.ok(resumed[0].includes('resume=usage'));
assert.ok(resumed[0].includes(`usage_paused=${JSON.stringify({ type: 'seven_day_fable', resets_at: reset })}`));
assert.equal(paused.session_id, 'same-session');

// A preflight rejected on Opus waits for Opus: it is not tried again on Sonnet, nor is the next one started.
const calls = [];
const cap = { type: 'seven_day_opus', resetsAt: reset };
const preCtx = { models: {}, ownLogin: login, bin: '/bin', main: '/main', modelLimits: [],
  shOut: (cmd, args, opts) => {
    calls.push(opts.env);
    return { out: calls.length === 1 ? `[preflight] usage-limit: model cap\n[preflight] limit-json: ${JSON.stringify(cap)}\n[preflight] cost=0.01 turns=1` : '[preflight] pass\n[preflight] cost=0.02 turns=1' };
  },
};
const env = { AUTOPILOT_MODEL: 'default', AUTOPILOT_LOGIN_DIR: login.dir };
const pre = preflight(preCtx, 'DS-1856', '/wt', env);
assert.equal(pre.limitDetails.type, 'seven_day_opus');
assert.equal(env.AUTOPILOT_MODEL, 'opus');
assert.deepEqual(calls.map((e) => [e.AUTOPILOT_MODEL, e.AUTOPILOT_LOGIN_DIR]), [['opus', login.dir]]);
assert.deepEqual(pre.cost, { usd: 0.01, turns: 1, skipped: false });
const full = preflight(preCtx, 'DS-1856', '/wt', env);
assert.equal(full.limit, true);
assert.equal(full.limitDetails.type, 'seven_day_opus');
assert.equal(calls.length, 1);
// One a config row puts on Sonnet moves up to Opus at Sonnet's limit, on the same login, with both calls charged.
calls.length = 0;
cap.type = 'seven_day_sonnet';
const upCtx = { ...preCtx, modelLimits: [] };
const upEnv = { AUTOPILOT_MODEL: 'sonnet', AUTOPILOT_LOGIN_DIR: login.dir };
const up = preflight(upCtx, 'DS-1907', '/wt', upEnv);
assert.equal(up.failure, null);
assert.deepEqual(calls.map((e) => [e.AUTOPILOT_MODEL, e.AUTOPILOT_LOGIN_DIR]), [['sonnet', login.dir], ['opus', login.dir]]);
assert.deepEqual(up.cost, { usd: 0.03, turns: 2, skipped: false });
const unknownReset = { modelLimits: [] };
rememberModelLimit(unknownReset, { type: 'seven_day_opus', resetsAt: null }, login);
assert.equal(workerModel('opus', unknownReset.modelLimits, login), null);
assert.equal(workerModel('opus', unknownReset.modelLimits, login, Date.now() + 301_000), 'opus');
const knownReset = { modelLimits: [{ type: 'seven_day_opus', resetsAt: reset, login_dir: login.dir }] };
rememberModelLimit(knownReset, { type: 'seven_day_opus', resetsAt: null }, login);
assert.equal(knownReset.modelLimits[0].resetsAt, reset);
// A probe that answers clears a guessed reset on its own login only, and never one whose time is known.
forgetGuessedLimit(knownReset, { type: 'seven_day_opus' }, login);
assert.equal(workerModel('opus', knownReset.modelLimits, login), null);
forgetGuessedLimit(unknownReset, { type: 'seven_day_opus' }, { dir: '/another-login' });
assert.equal(workerModel('opus', unknownReset.modelLimits, login), null);
forgetGuessedLimit(unknownReset, { type: 'seven_day_opus' }, login);
assert.equal(workerModel('opus', unknownReset.modelLimits, login), 'opus');
const codexEnv = { AUTOPILOT_CODEX_HOME: '/codex', AUTOPILOT_MODEL: '' };
assert.equal(preflight(preCtx, 'DS-1856', '/wt', codexEnv).failure, null);
assert.equal(codexEnv.AUTOPILOT_MODEL, '');
// An untyped preflight 429 still takes the login's weekly window from its probe.
const hitCtx = { logPreflight: () => {}, onRepoLogin: () => true,
  probeOnce: () => ({ limit: { type: 'seven_day', resetsAt: reset } }), report: { stalled: [] } };
preflightHitLimit(hitCtx, { key: 'DS-1856' }, {}, login, { type: 'unknown', resetsAt: null });
assert.equal(hitCtx.usageHold.type, 'seven_day');
assert.equal(hitCtx.usageHold.resetsAt, reset);
assert.match(hitCtx.report.stalled[0], /the weekly usage limit/);
hitCtx.probeOnce = () => { throw new Error('a named model limit needs no login probe'); };
hitCtx.usageHold = null;
preflightHitLimit(hitCtx, { key: 'DS-1856' }, {}, login, fable);
assert.equal(hitCtx.usageHold.type, 'seven_day_fable');
assert.match(hitCtx.report.stalled[1], /the Fable weekly limit/);
console.log('ok DS-1856 model limits, naming, default resolution and same-login fallback');
