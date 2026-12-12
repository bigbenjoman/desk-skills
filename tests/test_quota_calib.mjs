// suite: quota calibration (the fit, the refusals, the guard stops and the idle-drift abort)
// layer: L1
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-quota-calib-');
for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'DESK_MACHINE']) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md') });
const C = await import('../desk/bin/quota-calib.mjs');
const { loginFile, batchPaths } = await import('../desk/bin/desk-env.mjs');
const { modelTokens } = await import('../desk/bin/worker-cost.mjs');

// Known weights (weekly percent per million tokens) and the per-chunk constant the probes add.
const W = { 'model-a': { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, 'model-b': { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 } };
const PER = 0.05;
const MIX = {
  output: { input: 2000, output: 80000, cache_read: 30000, cache_write: 3000 },
  input: { input: 500, output: 200, cache_read: 20000, cache_write: 360000 },
  cached: { input: 400, output: 160, cache_read: 380000, cache_write: 1000 },
};
// A chunk's tokens: its kind's mix, each type scaled a little differently each time so no two columns move together.
const usageOf = (model, kind, n) => ({ [model]: Object.fromEntries(Object.entries(MIX[kind]).map(([k, v], j) => [k, Math.round(v * (1 + 0.15 * ((n * 7 + j * 3) % 5)))])) });
const pointsOf = (usage) => Object.entries(usage).reduce((s, [m, u]) => s + Object.entries(u).reduce((a, [k, v]) => a + (W[m][k] * v) / 1e6, 0), 0);
const reset = Math.floor(Date.now() / 1000) + 3 * 24 * 3600;
function fixture({ rounds = 3, step = null } = {}) {
  let used = 20, n = 0;
  const q = (x) => (step ? Math.round(x / step) * step : x);
  const out = [];
  for (let r = 0; r < rounds; r++) for (const model of Object.keys(W)) for (const kind of Object.keys(MIX)) {
    const usage = usageOf(model, kind, ++n);
    const before = used;
    used += pointsOf(usage) + PER;
    out.push({ before: q(before), after: q(used), resetsAt: reset, usage });
  }
  return out;
}
const within = (fit, tol) => Object.entries(W).every(([m, w]) => Object.entries(w).every(([k, v]) => Math.abs(fit.models[m][k] - v) / v <= tol));
const worst = (fit) => Object.entries(W).flatMap(([m, w]) => Object.entries(w).map(([k, v]) => [`${m} ${k}`, Math.abs(fit.models[m][k] - v) / v, fit.se[m][k]])).filter(([k]) => !fit.loose.includes(k)).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, e, s]) => `${k} ${e.toFixed(3)} se ${s}`).join('; ');

// AC2: readings made from known weights give those weights back, within 5% each.
const exact = C.fitWeights(fixture());
t('AC2 the fit recovers every known weight within 5%', within(exact, 0.05), true);
t('AC2 the per-chunk constant is recovered', Math.abs(exact.per_chunk - PER) < 0.005, true);
t('AC2 exact readings leave no weight loose', exact.loose.length, 0);
// Rounded readings: a weight whose tokens barely move the reading cannot be pinned, and says so.
const rounded = C.fitWeights(fixture({ rounds: 4, step: 0.01 }));
const firm = (fit) => Object.entries(W).every(([m, w]) => Object.entries(w).every(([k, v]) => fit.loose.includes(`${m} ${k}`) || Math.abs(fit.models[m][k] - v) / v <= 0.05));
t(`AC2 with readings rounded to a hundredth, every weight not marked loose is within 5% (worst ${rounded.why ?? worst(rounded)}; loose ${rounded.loose})`, !rounded.why && firm(rounded), true);
t('AC2 a weight the readings cannot pin is marked loose', rounded.loose?.includes('model-b input'), true);
t('AC2 the weights the readings do pin stay firm', ['model-a output', 'model-a cache_write'].filter((k) => rounded.loose?.includes(k)).join(), '');
t('a type no chunk used is not measured, never zero', C.fitWeights(fixture().map((c) => ({ ...c, usage: Object.fromEntries(Object.entries(c.usage).map(([m, u]) => [m, { ...u, input: 0 }])) }))).models?.['model-a'].input, null);
const same = fixture().map((c) => ({ ...c, usage: Object.fromEntries(Object.entries(c.usage).map(([m, u]) => [m, { ...u, cache_write: u.input * 2 }])) }));
t('two types whose tokens move together cannot be told apart', /cannot be told apart/.test(C.fitWeights(same).why ?? ''), true);
t('too few chunks for the unknowns says so', /cannot fit 9 unknowns/.test(C.fitWeights(fixture().slice(0, 4)).why ?? ''), true);
t('a window reset mid-run does not fit', C.fitWeights(fixture().map((c, i) => (i > 3 ? { ...c, resetsAt: reset + 7 * 24 * 3600 } : c))).why, 'the weekly window reset during the run');

// The weights file: keyed by login, then model, with a fitted-at date; another login's fit is kept.
const wfile = join(T, 'usage', 'quota-weights.json');
mkdirSync(dirname(wfile), { recursive: true });
writeFileSync(wfile, JSON.stringify({ unit: C.WEIGHT_UNIT, logins: { other: { fitted_at: '2026-12-01', run: 'r0', per_chunk: 0, models: {} } } }));
C.writeWeights({ path: wfile, login: 'calib', run: 'r1', fit: exact, at: new Date('2026-12-09T10:00:00Z') });
const written = JSON.parse(readFileSync(wfile, 'utf8'));
t('AC2 the weights file holds per-model, per-type weights for the login', written.logins.calib.models['model-b'].output, exact.models['model-b'].output);
t('the weights file carries the fitted-at date', written.logins.calib.fitted_at, '2026-12-09');
t('another login\'s weights are kept', written.logins.other.run, 'r0');

// AC1: a run on fakes for the probe, the ledger and the chunk: every chunk per arm, its tokens by type
// and the readings around it recorded, then the fit written.
const login = { tool: 'claude', name: 'calib', configDir: join(T, 'logins', 'calib') };
const arms = [{ name: 'a', model: 'model-a' }, { name: 'b', model: 'model-b' }];
const settings = { cap: 100, reserve: 5, defaults: [] };
function world({ stopAt = null, guard = 'cap', driftAt = null, fail = null } = {}) {
  let used = 20, n = 0, starts = 0;
  const reading = () => ({ used, resetsAt: reset, at: Date.now() });
  const nexts = [];
  return {
    nexts,
    start: ({ next }) => {
      starts++;
      nexts.push(next);
      if (starts === driftAt) used += 2;
      if (starts === stopAt) return { line: 'quota: line', why: `the guard said no (next ${next})`, guard };
      return { line: 'quota: line', before: reading(), entry: { id: `e${starts}`, account: 'claude:x' } };
    },
    end: ({ before }) => { used += PER; return { quota: { before: before.used, after: used, points: used - before.used }, line: 'quota: line' }; },
    read: () => reading(),
    chunk: ({ model, kind }) => { if (++n === fail) return { ok: false, why: 'claude exited 1' }; const usage = usageOf(model, kind, n); used += pointsOf(usage); return { ok: true, usage }; },
    sleep: () => {},
    users: () => [],
  };
}
const dir = join(T, 'usage');
const go = (deps, o = {}) => C.calibrate({ login, arms, rounds: 3, env: {}, dir, weights: join(T, `w-${o.tag ?? 'x'}.json`), settings, deps, ...o });
const fullWorld = world();
const full = go(fullWorld, { tag: 'full' });
t('AC1 a run on known weights is fitted', full.outcome, 'fitted');
const lines = readFileSync(full.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const chunks = lines.filter((l) => l.type === 'chunk');
t('AC1 every arm runs every kind each round', chunks.length, 3 * 2 * 3);
t('AC1 each chunk records its tokens by type', Object.keys(chunks[0].usage['model-a']).join(','), 'input,output,cache_read,cache_write');
t('AC1 each chunk records the weekly reading before and after it', Number.isFinite(chunks[0].before) && chunks[0].after > chunks[0].before, true);
t('AC1 the fit from the run recovers the weights within 5%', within(full.fit, 0.05), true);
t('AC1 the weights are written for the login', Object.keys(JSON.parse(readFileSync(join(T, 'w-full.json'), 'utf8')).logins).join(','), 'calib');

// AC3: a login something else uses is refused, naming what.
const busy = go({ ...world(), users: () => ['DS-9 in acme__app, in a cloud session'] }, { tag: 'busy' });
t('AC3 a login in use is refused, naming what uses it', busy.why, 'refusing to start: login calib is in use by DS-9 in acme__app, in a cloud session');
const state = batchPaths('acme__app', null).state;
mkdirSync(dirname(loginFile(state, 'DS-9')), { recursive: true });
writeFileSync(loginFile(state, 'DS-8'), JSON.stringify({ login: 'other', config_dir: '/elsewhere' }));
writeFileSync(loginFile(state, 'DS-6'), JSON.stringify({ login: 'calib', config_dir: login.configDir }));
// A cloud session's login is on its queue row (pass/start-cloud.mjs), with no login file.
const cloudOn = (dir) => ({ state: 'running', location: 'cloud', cloud: { session: 's', login: { name: 'x', config_dir: dir } } });
const queues = [{ slug: 'acme__app', batch: null, q: { tickets: { 'DS-9': cloudOn(login.configDir), 'DS-5': cloudOn(null), 'DS-8': { state: 'running' }, 'DS-6': { state: 'running' }, 'DS-7': { state: 'done' } } } },
  { slug: 'acme__web', batch: 'EP-1', error: 'not JSON' }];
const registry = () => ({ ok: true, live: [{ sessionId: 's1', name: 'review', configDir: login.configDir }, { sessionId: 's2', configDir: null }] });
t('AC3 a cloud session and a worker on the login, an unreadable queue and a live session are named', C.loginUsers(login, { queues, registry }).join(' | '),
  "DS-9 in acme__app, in a cloud session | DS-6 in acme__app, a worker here | acme__web batch EP-1's queue cannot be read (not JSON), so what runs there is unknown | session review");
t('AC3 a cloud session on the default login is read from its queue row', C.loginUsers({ name: 'default', configDir: null }, { queues: queues.slice(0, 1), registry: () => ({ ok: true, live: [] }) }).join(' | '), 'DS-5 in acme__app, in a cloud session');
t('AC3 a running ticket whose login is not recorded is never "nothing"', C.loginUsers({ name: 'free', configDir: '/free' }, { queues: [{ slug: 'acme__app', batch: null, q: { tickets: { 'DS-4': { state: 'running' } } } }], registry }).join(), 'DS-4 in acme__app, a worker here whose login is not recorded');
t('AC3 a registry that cannot be read is never "nothing"', /agent registry cannot be read/.test(C.loginUsers(login, { queues: [], registry: () => ({ ok: false, why: 'timeout' }) }).join()), true);
t('AC3 a login nothing uses is free', C.loginUsers({ name: 'free', configDir: '/free' }, { queues: queues.slice(0, 1), registry }).length, 0);

// AC4: the guard stops before a chunk and says which guard.
const capped = go(world({ stopAt: 4, guard: 'cap' }), { tag: 'cap' });
t('AC4 a cap stop is before the chunk and names the cap guard', /^stopped before chunk 4 of 18 \(b output, round 1\) by the cap guard: /.test(capped.why), true);
t('AC4 the chunks before the stop are recorded and no more', readFileSync(capped.file, 'utf8').split('\n').filter((l) => l.includes('"type":"chunk"')).length, 3);
t('AC4 a stale reading names the freshness guard', /by the freshness guard/.test(go(world({ stopAt: 1, guard: 'freshness' }), { tag: 'fresh' }).why), true);
t('AC4 the guard is told what the next chunk is expected to take', /next 1\)$/.test(go(world({ stopAt: 1 }), { tag: 'next' }).why), true);
// Chunk 7 is arm a's output chunk of round 2: it is expected to take the most arm a's output chunk took.
const most = (f) => Math.max(1, ...chunks.filter(f).map((c) => c.points));
t('AC4 a later chunk is expected to take the most its arm and kind took before', fullWorld.nexts[6], most((c) => c.arm === 'a' && c.kind === 'output' && c.n < 7));
t('AC4 a first chunk of its kind is expected to take the most its arm took before', fullWorld.nexts[1], most((c) => c.arm === 'a' && c.n < 2));
// A guard stop after the reading drifted while idle aborts, with no weights.
const stopDrift = go(world({ stopAt: 4, driftAt: 4, guard: 'reserve' }), { tag: 'stop-drift' });
t('AC5 a guard stop after idle drift aborts', `${stopDrift.outcome} ${/by the reserve guard: .*; aborted: the weekly reading rose 2 points after the last chunk/.test(stopDrift.why)}`, 'aborted true');
t('AC5 a guard stop after idle drift writes no weights', existsSync(join(T, 'w-stop-drift.json')), false);
t('AC4 a guard stop with no drift fits the chunks so far', `${capped.outcome} ${capped.unfit ?? 'fit'}`, 'stopped no weights written: 3 chunk(s) cannot fit 5 unknowns: run more rounds');

// AC5: a reading that moves while the runner is idle aborts the run, and no weights are written.
const drifted = go(world({ driftAt: 5 }), { tag: 'drift' });
t('AC5 drift between chunks aborts', drifted.outcome, 'aborted');
t('AC5 the abort says what moved', /rose 2 points between chunk 4 and chunk 5/.test(drifted.why), true);
t('AC5 no weights are written on a drift abort', existsSync(join(T, 'w-drift.json')), false);
const lastDrift = world();
const lateRead = lastDrift.read;
t('AC5 drift after the last chunk aborts too', go({ ...lastDrift, read: () => ({ ...lateRead(), used: lateRead().used + 1 }) }, { tag: 'late' }).outcome, 'aborted');
t('a failed chunk aborts with no weights', go(world({ fail: 2 }), { tag: 'fail' }).outcome, 'aborted');
t('a failed chunk writes no weights', existsSync(join(T, 'w-fail.json')), false);

// AC6: a pass, the supervisor or a schedule never starts it: it refuses there, and nothing in desk's
// own code names it.
t('AC6 refused inside an autopilot worker', /autopilot worker/.test(go(world(), { env: { DESK_AUTOPILOT_WORKER: '1' } }).why), true);
t('AC6 refused inside a pass the supervisor started', /a pass the supervisor started/.test(go(world(), { env: { DESK_PASS_AT: '2026-12-09T00:00:00Z' } }).why), true);
t('AC6 refused inside a cloud or scheduled session', /cloud or scheduled/.test(go(world(), { env: { CLAUDE_CODE_REMOTE: 'true' } }).why), true);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Every file, a workflow and an extensionless hook included.
const code = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? code(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));
const callers = [join(root, 'desk', 'bin'), join(root, 'desk', 'templates')].filter(existsSync).flatMap(code)
  .filter((f) => !f.endsWith('quota-calib.mjs') && readFileSync(f, 'utf8').includes('quota-calib'));
t('AC6 no pass, supervisor or schedule code names the runner', callers.join(', '), '');

// The command line.
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
t('--login is required', /--login <name> is required/.test(throws(() => C.parseArgs(['--arm', 'a=model-a']))), true);
t('an arm needs a model', /want <name>=<model>/.test(throws(() => C.parseArgs(['--login', 'x', '--arm', 'a']))), true);
t('--rounds must be whole', /--rounds must be a positive whole number/.test(throws(() => C.parseArgs(['--login', 'x', '--arm', 'a=m', '--rounds', '1.5']))), true);
t('the arguments are read', JSON.stringify(C.parseArgs(['--login', 'x', '--arm', 'a=m', '--calls', '2', '--gap-s', '0'])), '{"arms":[{"name":"a","model":"m"}],"rounds":2,"calls":2,"gapS":0,"drift":0,"login":"x"}');
t('a call\'s prompt and model replace the probe\'s', C.chunkArgs('hello', 'opus').slice(0, 4).join(' '), '-p hello --model opus');
const result = JSON.stringify({ type: 'result', modelUsage: { 'model-a': { inputTokens: 5, outputTokens: 6, cacheReadInputTokens: 7, cacheCreationInputTokens: 8 } } });
t('a session\'s tokens are read by model and type', JSON.stringify(modelTokens(`{"type":"system"}\n${result}`)), '{"model-a":{"input":5,"output":6,"cache_read":7,"cache_write":8}}');
t('a session with no result has no tokens', modelTokens('{"type":"system"}'), null);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all checks passed');
