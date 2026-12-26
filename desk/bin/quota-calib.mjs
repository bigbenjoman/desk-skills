// The quota calibration runner: how much of a Claude login's weekly allowance one token of each type
// costs on each model. The weekly reading moves in whole steps and says nothing per model, so this
// runs fixed chunks of work per model arm on one named login, takes a fresh probe after each, and fits
// per-model, per-token-type weights to the readings.
//
//   node quota-calib.mjs run --login <name> --arm <name>=<model> [--arm …] [--rounds <n>] [--calls <n>] [--gap-s <s>] [--drift <points>]
//   node quota-calib.mjs fit <run file>
//
// Run by hand only. A pass, the supervisor or a schedule never starts it: it refuses to start inside an
// autopilot worker, a pass the supervisor started, or a cloud or scheduled Claude session (unattended),
// and nothing under desk/bin names it.
//
// Before the first chunk it refuses a login that anything else uses (loginUsers): a ticket running on it
// in any batch here, locally or in a cloud session, a base fix on it, or a live session in its agent
// registry, since their use would read as the chunks'. Each chunk runs under the bench's quota guard
// (bench-quota.mjs startRun and endRun): its own line in bench-quota.jsonl, a fresh probe before and
// after it, and a stop before any chunk that would pass the bench cap or the reserve, or whose reading
// is missing or older than FRESH_MS, naming the guard: the next chunk is expected to take the most an
// earlier chunk of its arm and kind took, else of its arm, and never less than one point. A guard stop
// still runs the idle-drift check below before it fits the chunks so far. A chunk is --calls (default 4)
// `claude -p` calls on the login, with the probe's arguments and the arm's model, of one of CHUNK_KINDS,
// each weighted to a different token type, so the types can be told apart. Every arm runs each kind
// once per --rounds (default 2). Size the bench cap for it: each chunk should move the reading by
// whole steps, or the fit has only rounding to go on.
//
// Between chunks the runner sits idle for --gap-s seconds (default 60). The reading before the next
// chunk, and one more after the last chunk's gap, is the idle-drift check: a rise of more than --drift
// points (default 0) while nothing of the run's was running is other use of the login, so the run aborts
// and writes no weights. So does a chunk that fails, and a weekly window that resets mid-run.
//
// Each chunk's line in the run file, <usage dir>/quota-calib/<run>.jsonl, holds its tokens by model
// and type (as the session's result event reports them) and the weekly readings around it. The fit is
// least squares on the readings' rise since the run's first: each chunk's tokens add up, and each chunk
// adds a constant (the probes' own use). A weight it cannot tell apart from another, or that comes out
// negative, writes nothing. The weights go into <usage dir>/quota-weights.json, beside
// bench-quota.jsonl, keyed by login name:
//   {"unit": "weekly allowance percent per million tokens", "logins": {"<login>": {"fitted_at": "<YYYY-MM-DD>", "run": "<run id>",
//     "per_chunk": <points>, "models": {"<model id>": {"input": <w>, "output": <w>, "cache_read": <w>,
//     "cache_write": <w>}}, "se": {<the same shape: each weight's standard error>},
//     "loose": ["<model> <type>", …]}}}
// A type no chunk used on a model is null: not measured, never zero. A weight is loose when two of its
// standard errors are more than LOOSE (5%) of it: few of its tokens reached the reading (claude caches
// nearly all input, so fresh input is the usual one), and a reader should not lean on it. Fitting one
// login keeps the others.
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Q from './bench-quota.mjs';
import { PROBE_ARGS, probeEnv, usageDir } from './usage-probe.mjs';
import { weightsPath } from './usage-files.mjs';
import { claudeHold } from './worker-policy.mjs';
import { claudeLogins, loginKey, readRegistry, workerLoginDir } from './claude-logins.mjs';
import { defaultLogin, loginEnv } from './logins.mjs';
import { otherQueues } from './borrow.mjs';
import { baseFixKey, batchPaths } from './desk-env.mjs';
import { runsInCloud } from './pass/shared.mjs';
import { sleepSync, writeJsonAtomic } from './dir-lock.mjs';
import { TOKEN_KINDS, modelTokens } from './worker-cost.mjs';

const USAGE = 'usage: quota-calib.mjs run --login <name> --arm <name>=<model> [--arm …] [--rounds <n>] [--calls <n>] [--gap-s <seconds>] [--drift <points>]\n       quota-calib.mjs fit <run file>';
export const WEIGHT_UNIT = 'weekly allowance percent per million tokens';
const CHUNK_TIMEOUT_MS = 10 * 60 * 1000;
const { SAME_WINDOW_S } = Q;
const round = (x, d = 4) => Number(x.toPrecision(d));
// A weight is loose when its 95% interval (two standard errors) is wider than this share of it.
export const LOOSE = 0.05;

// ---- chunks ---------------------------------------------------------------------------------------
// A fixed block of text, the same in every run, of about 90k tokens: the weekly reading moves in whole
// steps, so a chunk has to be large for its use to show. It goes in on stdin, past argv's limit.
const BLOCK = Array.from({ length: 15000 }, (_, i) => `${String(i + 1).padStart(5, '0')} ${['amber', 'basalt', 'cedar', 'delta', 'ember', 'fjord', 'granite', 'harbour'][i % 8]} ${(i * 7919) % 10007}`).join('\n');
// Each kind leans on one token type: output on output, input on fresh input written to the cache
// (its first line differs every call), cached on cache reads (the same text every time). Each gives
// one call's { prompt, input } (stdin, or null for none).
export const CHUNK_KINDS = Object.freeze({
  output: () => ({ prompt: 'Write the whole numbers from 1 to 2000 in English words, one per line, and nothing else.', input: null }),
  input: (nonce) => ({ prompt: 'Reply with: ok', input: `Reference ${nonce}.\n\n${BLOCK}` }),
  cached: () => ({ prompt: 'Reply with: ok', input: BLOCK }),
});

// The probe's arguments with the call's prompt and model.
export function chunkArgs(prompt, model) {
  const args = [...PROBE_ARGS];
  args[args.indexOf('-p') + 1] = prompt;
  args[args.indexOf('--model') + 1] = model;
  return args;
}

// Adds one call's tokens into a chunk's.
const addUsage = (into, u) => {
  for (const [m, t] of Object.entries(u)) { into[m] ??= Object.fromEntries(TOKEN_KINDS.map((k) => [k, 0])); for (const k of TOKEN_KINDS) into[m][k] += t[k]; }
  return into;
};

// One call on the login, on the 5-minute prompt cache: a chunk's calls run back to back.
//   -> { ok: true, usage } | { ok: false, why }
function runCall({ login, model, call, env, claude }) {
  if (claudeHold()) return { ok: false, why: claudeHold() };
  const r = spawnSync(claude, chunkArgs(call.prompt, model), { env: { ...probeEnv(env, login), FORCE_PROMPT_CACHING_5M: '1' }, encoding: 'utf8', timeout: CHUNK_TIMEOUT_MS, input: call.input ?? '', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, why: r.error.code === 'ETIMEDOUT' ? `no answer within ${CHUNK_TIMEOUT_MS / 60000} minutes` : r.error.message };
  if (r.status !== 0) return { ok: false, why: `${claude} exited ${r.status ?? r.signal}${(r.stderr ?? '').trim() ? `: ${cutText(r.stderr.trim().split('\n').pop(), 200)}` : ''}` };
  const usage = modelTokens(r.stdout);
  return usage ? { ok: true, usage } : { ok: false, why: 'its output has no result event with token use' };
}

// One chunk on the login: `calls` calls of its kind, their tokens added.  -> { ok: true, usage } | { ok: false, why }
export function runChunk({ login, model, kind, nonce, calls = 1, env = process.env, claude = 'claude' }) {
  const usage = {};
  for (let c = 1; c <= calls; c++) {
    const r = runCall({ login, model, call: CHUNK_KINDS[kind](`${nonce}.${c}`), env, claude });
    if (!r.ok) return { ok: false, why: `call ${c} of ${calls}: ${r.why}` };
    addUsage(usage, r.usage);
  }
  return { ok: true, usage };
}

// ---- refusals -------------------------------------------------------------------------------------
// Why this process must not start a calibration: it runs unattended.  -> null | why
export function unattended(env = process.env) {
  if (env.DESK_AUTOPILOT_WORKER === '1') return 'this is an autopilot worker';
  if (env.DESK_PASS_AT) return 'this is a pass the supervisor started';
  if (env.CLAUDE_CODE_REMOTE) return 'this is a cloud or scheduled Claude session';
  return null;
}

// The Claude login a name gives, or null.
export const namedLogin = (name) => claudeLogins().find((l) => l.name === name) ?? (name === 'default' ? defaultLogin('claude') : null);

// What uses the login now, each in words: a running ticket recorded on it in any batch here, in a
// cloud session or as a worker here; a base fix on it; a live session in its agent registry. A queue or
// registry that cannot be read, or a running ticket whose login is not recorded, is named too, since a
// failure must never read as "nothing".
//   -> [why]
export function loginUsers(login, { queues = otherQueues({}), registry = readRegistry } = {}) {
  const on = login.configDir ?? null;
  const users = [];
  for (const o of queues) {
    const where = `${o.slug}${o.batch ? ` batch ${o.batch}` : ''}`;
    if (o.error) { users.push(`${where}'s queue cannot be read (${o.error}), so what runs there is unknown`); continue; }
    const state = batchPaths(o.slug, o.batch).state;
    for (const [key, t] of Object.entries(o.q.tickets ?? {})) {
      if (t?.state !== 'running') continue;
      // A cloud session's login is on its queue row; a worker's in the file spawn-worker.sh writes.
      const cloud = runsInCloud(t), dir = cloud ? (t.cloud?.login ? t.cloud.login.config_dir ?? null : false) : workerLoginDir(state, key, false);
      if (dir === false) users.push(`${key} in ${where}, ${cloud ? 'a cloud session' : 'a worker here'} whose login is not recorded`);
      else if ((dir || null) === on) users.push(`${key} in ${where}, ${cloud ? 'in a cloud session' : 'a worker here'}`);
    }
    if (o.q.base_fix?.running && workerLoginDir(state, baseFixKey(o.q.base ?? 'base')) === on) users.push(`the base fix in ${where}`);
  }
  const reg = registry();
  if (!reg.ok) users.push(`the agent registry cannot be read (${reg.why}), so what runs on the login is unknown`);
  else for (const a of reg.live.filter((x) => (x.configDir ?? null) === on)) users.push(`session ${a.name ?? a.sessionId ?? 'unnamed'}${a.cwd ? ` in ${a.cwd}` : ''}`);
  return users;
}

// ---- the fit --------------------------------------------------------------------------------------
// Least squares by modified Gram-Schmidt on the columns. A column that adds nothing the earlier ones
// have not (its remainder under 1e-9 of its length) cannot be told apart. `floor` is the least
// variance the readings' errors are taken to have.  -> { x, se, rss } | { dependent: j }
function leastSquares(cols, y, floor = 0) {
  const n = y.length, qs = [], r = cols.map(() => new Array(cols.length).fill(0));
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  for (let j = 0; j < cols.length; j++) {
    const v = [...cols[j]];
    // Twice over: one pass leaves nearly parallel columns less than orthogonal.
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < j; i++) { const c = dot(qs[i], v); r[i][j] += c; for (let k = 0; k < n; k++) v[k] -= c * qs[i][k]; }
    const norm = Math.sqrt(dot(v, v));
    if (!(norm > 1e-9 * Math.sqrt(dot(cols[j], cols[j])))) return { dependent: j };
    r[j][j] = norm;
    qs.push(v.map((e) => e / norm));
  }
  const qy = qs.map((q) => dot(q, y));
  const p = cols.length, x = new Array(p).fill(0);
  for (let j = p - 1; j >= 0; j--) x[j] = (qy[j] - r[j].slice(j + 1).reduce((s, v, i) => s + v * x[j + 1 + i], 0)) / r[j][j];
  // Each estimate's standard error: the residual variance times the diagonal of (RᵀR)⁻¹, the squared
  // rows of R⁻¹.
  const rinv = r.map(() => new Array(p).fill(0));
  for (let j = p - 1; j >= 0; j--) {
    rinv[j][j] = 1 / r[j][j];
    for (let k = j + 1; k < p; k++) rinv[j][k] = -r[j].slice(j + 1, k + 1).reduce((s, v, i) => s + v * rinv[j + 1 + i][k], 0) / r[j][j];
  }
  const rss = y.reduce((s, v, i) => s + (v - cols.reduce((a, col, j) => a + col[i] * x[j], 0)) ** 2, 0);
  const s2 = Math.max(n > p ? rss / (n - p) : 0, floor);
  const se = rinv.map((row) => Math.sqrt(s2 * row.reduce((s, v) => s + v * v, 0)));
  return { x, se, rss };
}

// The weights a run's chunks give, in WEIGHT_UNIT, and the points each chunk adds besides (per_chunk).
// `chunks` are the run file's chunk lines in order: { before, after, resetsAt, usage }. `se` holds each
// weight's standard error, and `loose` the weights it leaves wider than LOOSE.
//   -> { models: { <model>: { <type>: w | null } }, se, loose: ['<model> <type>'], per_chunk, rms, chunks } | { why }
export function fitWeights(chunks) {
  if (!chunks.length) return { why: 'no chunk finished' };
  const resets = chunks[0].resetsAt;
  if (chunks.some((c) => Math.abs(c.resetsAt - resets) > SAME_WINDOW_S)) return { why: 'the weekly window reset during the run' };
  const keys = [];
  for (const c of chunks) for (const [m, u] of Object.entries(c.usage)) for (const k of TOKEN_KINDS) if (u[k] > 0 && !keys.some(([a, b]) => a === m && b === k)) keys.push([m, k]);
  const cols = keys.map(() => []), steps = [], y = [];
  const sum = keys.map(() => 0);
  chunks.forEach((c, i) => {
    keys.forEach(([m, k], j) => { sum[j] += (c.usage[m]?.[k] ?? 0) / 1e6; cols[j].push(sum[j]); });
    steps.push(i + 1);
    y.push(c.after - chunks[0].before);
  });
  const names = [...keys.map(([m, k]) => `${m} ${k}`), 'the per-chunk constant'];
  if (chunks.length < names.length + 1) return { why: `${chunks.length} chunk(s) cannot fit ${names.length} unknowns: run more rounds` };
  // The readings' step (whole points, tenths, …): rounding to it is an error of at least step²/12 in
  // each, which a fit of few chunks can otherwise absorb into its weights and read as none.
  const all = chunks.flatMap((c) => [c.before, c.after]);
  const step = [1, 0.1, 0.01, 0.001].find((s) => all.every((v) => Math.abs(v / s - Math.round(v / s)) < 1e-6)) ?? 0;
  const ls = leastSquares([...cols, steps], y, step ** 2 / 12);
  if (ls.dependent != null) return { why: `${names[ls.dependent]} cannot be told apart from the other weights: its chunks' tokens move together with theirs` };
  const neg = keys.findIndex((_, j) => ls.x[j] < 0);
  if (neg >= 0) return { why: `${names[neg]} fits as ${round(ls.x[neg])}, below zero: the readings are too coarse or too noisy for this many chunks` };
  const models = {}, se = {}, loose = [];
  for (const m of new Set(chunks.flatMap((c) => Object.keys(c.usage)))) { models[m] = Object.fromEntries(TOKEN_KINDS.map((k) => [k, null])); se[m] = { ...models[m] }; }
  keys.forEach(([m, k], j) => {
    models[m][k] = round(ls.x[j]);
    se[m][k] = round(ls.se[j], 3);
    if (2 * ls.se[j] > LOOSE * ls.x[j]) loose.push(`${m} ${k}`);
  });
  return { models, se, loose, per_chunk: round(ls.x.at(-1)), rms: round(Math.sqrt(ls.rss / y.length), 3), chunks: chunks.length };
}

export { weightsPath };

// Writes one login's fit into the weights file, keeping every other login's.
export function writeWeights({ path = weightsPath(), login, run, fit, at = new Date() }) {
  let all = {};
  try { all = JSON.parse(readFileSync(path, 'utf8')); } catch { /* a first fit */ }
  if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
  const logins = all.logins && typeof all.logins === 'object' ? all.logins : {};
  logins[login] = { fitted_at: at.toISOString().slice(0, 10), run, per_chunk: fit.per_chunk, models: fit.models, se: fit.se, loose: fit.loose };
  writeJsonAtomic(path, { unit: WEIGHT_UNIT, logins });
}

// ---- the run --------------------------------------------------------------------------------------
export const runFile = (dir, run) => join(dir, 'quota-calib', `${run}.jsonl`);
const readRun = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// The points the next chunk is expected to take: the most an earlier chunk of its arm and kind took,
// else of its arm, else one whole step.
const expected = (done, arm, kind) => {
  const of = (f) => done.filter(f).map((c) => c.points).filter(Number.isFinite);
  const same = of((c) => c.arm === arm && c.kind === kind), arms = of((c) => c.arm === arm);
  return Math.max(1, ...(same.length ? same : arms));
};

// One calibration on `login` over `arms` ([{ name, model }]), `rounds` of every kind on every arm.
// `deps` replaces what reaches outside: the probe and ledger (start, end, read), the chunk, the wait.
//   -> { outcome: 'refused' | 'stopped' | 'aborted' | 'fitted', why?, guard?, fit?, file? }
export function calibrate({ login, arms, rounds = 2, calls = 4, gapMs = 60_000, drift = 0, env = process.env, dir = usageDir(), weights = weightsPath(dir), settings = Q.quotaSettings(), deps = {}, log = () => {} }) {
  const { start = Q.startRun, end = Q.endRun, read = Q.readWeekly, chunk = runChunk, sleep = sleepSync, users = loginUsers, now = () => new Date() } = deps;
  const away = unattended(env);
  if (away) return { outcome: 'refused', why: `refusing to start: ${away}, and a calibration is only ever started by hand` };
  const busy = users(login);
  if (busy.length) return { outcome: 'refused', why: `refusing to start: login ${login.name} is in use by ${busy.join('; ')}` };
  // The login's own environment for every probe, so a caller's CLAUDE_CONFIG_DIR never moves them.
  const lenv = loginEnv(login, env);
  const account = Q.accountFor('claude', lenv);
  const run = `${loginKey(login)}-${now().toISOString().replace(/[:.]/g, '-')}`;
  const file = runFile(dir, run);
  mkdirSync(dirname(file), { recursive: true });
  const write = (o) => appendFileSync(file, `${JSON.stringify(o)}\n`);
  write({ type: 'run', run, login: login.name, arms, rounds, calls, gap_s: gapMs / 1000, drift, cap: settings.cap, reserve: settings.reserve, at: now().toISOString() });
  log(Q.settingsLine(settings));
  const done = [];
  const finish = (r) => { write({ type: 'end', ...r, at: now().toISOString() }); return { ...r, file }; };
  const driftWhy = (prev, reading, when) => {
    if (Math.abs(reading.resetsAt - prev.resetsAt) > SAME_WINDOW_S) return 'the weekly window reset during the run';
    const rise = reading.used - prev.after;
    return rise > drift ? `the weekly reading rose ${round(rise, 3)} points ${when}, while no chunk ran: something else used login ${login.name}` : null;
  };
  // The idle-drift check on a fresh reading after the last chunk's gap.  -> null | why
  const idleDrift = () => {
    const last = read(account, { env: lenv });
    return last.why ? `the idle-drift check after the last chunk has no reading (${last.why})` : driftWhy(done.at(-1), last, 'after the last chunk');
  };
  const plan = [];
  for (let r = 0; r < rounds; r++) for (const arm of arms) for (const kind of Object.keys(CHUNK_KINDS)) plan.push({ round: r + 1, arm, kind });
  for (const [i, p] of plan.entries()) {
    const label = `chunk ${i + 1} of ${plan.length} (${p.arm.name} ${p.kind}, round ${p.round})`;
    if (i > 0) sleep(gapMs);
    const s = start({ account, settings, env: lenv, id: `quota-calib:${run}:${i + 1}`, fields: { calib: run, arm: p.arm.name, kind: p.kind }, next: expected(done, p.arm.name, p.kind) });
    if (s.why) {
      log(s.line);
      const guard = s.guard ?? 'reading', stopped = `stopped before ${label} by the ${guard} guard: ${s.why}`;
      const moved = done.length ? idleDrift() : null;
      if (moved) return finish({ outcome: 'aborted', guard, why: `${stopped}; aborted: ${moved}; no weights written` });
      return finish({ outcome: 'stopped', guard, why: stopped, ...fitOrNot(done, login, run, weights) });
    }
    const prev = done.at(-1);
    const moved = prev && driftWhy(prev, s.before, `between chunk ${i} and chunk ${i + 1}`);
    if (moved) {
      Q.record({ ...s.entry, after: s.before.used, points: 0, why: 'not run: the calibration aborted' });
      return finish({ outcome: 'aborted', why: `aborted before ${label}: ${moved}; no weights written` });
    }
    log(`run ${label}`);
    const c = chunk({ login, model: p.arm.model, kind: p.kind, nonce: `${run}:${i + 1}`, calls, env });
    const e = end({ account, settings, env: lenv, before: s.before, entry: s.entry, label });
    if (!c.ok) return finish({ outcome: 'aborted', why: `aborted: ${label} failed (${c.why}), so what it spent is unknown; no weights written` });
    if (e.stop) return finish({ outcome: 'stopped', guard: 'reading', why: `stopped after ${label} by the reading guard: ${e.stop}`, ...fitOrNot(done, login, run, weights) });
    const rec = { type: 'chunk', n: i + 1, round: p.round, arm: p.arm.name, model: p.arm.model, kind: p.kind, before: s.before.used, after: e.quota.after, resetsAt: s.before.resetsAt, points: e.quota.points, usage: c.usage, at: now().toISOString() };
    write(rec);
    done.push(rec);
    log(`  ${e.quota.points} points; ${e.line}`);
  }
  sleep(gapMs);
  const moved = idleDrift();
  if (moved) return finish({ outcome: 'aborted', why: `aborted: ${moved}; no weights written` });
  const f = fitOrNot(done, login, run, weights);
  return finish({ outcome: f.fit ? 'fitted' : 'stopped', ...f });
}

// Fits the chunks so far and writes the weights when the fit holds.  -> { fit } | { unfit: why }
function fitOrNot(done, login, run, weights) {
  const fit = fitWeights(done);
  if (fit.why) return { unfit: `no weights written: ${fit.why}` };
  writeWeights({ path: weights, login: login.name, run, fit });
  return { fit };
}

// argv -> options. Throws, naming the flag, on anything missing or malformed.
export function parseArgs(argv) {
  const o = { arms: [], rounds: 2, calls: 4, gapS: 60, drift: 0 };
  const names = { '--login': 'login', '--rounds': 'rounds', '--calls': 'calls', '--gap-s': 'gapS', '--drift': 'drift' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key && argv[i] !== '--arm') throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    const v = argv[++i];
    if (key) { o[key] = v; continue; }
    const m = /^([\w.-]+)=(\S+)$/.exec(v);
    if (!m) throw new Error(`--arm ${v}: want <name>=<model>`);
    o.arms.push({ name: m[1], model: m[2] });
  }
  if (!o.login) throw new Error(`refusing to start: --login <name> is required\n${USAGE}`);
  if (!o.arms.length) throw new Error(`refusing to start: --arm <name>=<model> is required\n${USAGE}`);
  if (new Set(o.arms.map((a) => a.name)).size !== o.arms.length) throw new Error('--arm: each arm needs its own name');
  const whole = (n) => Number.isInteger(n) && n > 0, some = (n) => n >= 0;
  for (const [flag, k, ok] of [['--rounds', 'rounds', whole], ['--calls', 'calls', whole], ['--gap-s', 'gapS', some], ['--drift', 'drift', some]]) {
    const n = Number(o[k]);
    if (String(o[k]).trim() === '' || !Number.isFinite(n) || !ok(n)) throw new Error(`${flag} must be a ${ok === whole ? 'positive whole number' : 'number zero or more'}, not ${o[k]}`);
    o[k] = n;
  }
  return o;
}

const fitLines = (fit) => [
  ...Object.entries(fit.models).map(([m, w]) => `${m}: ${TOKEN_KINDS.map((k) => `${k} ${w[k] == null ? 'not measured' : `${w[k]} ±${fit.se[m][k]}${fit.loose.includes(`${m} ${k}`) ? ' (loose)' : ''}`}`).join(', ')}`),
  `per chunk ${fit.per_chunk} points; rms ${fit.rms} points over ${fit.chunks} chunks (${WEIGHT_UNIT})`,
];

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  run(rest) {
    const o = parseArgs(rest);
    const login = namedLogin(o.login);
    if (!login) throw new Error(`refusing to start: no Claude login named ${o.login}`);
    const r = calibrate({ login, arms: o.arms, rounds: o.rounds, calls: o.calls, gapMs: o.gapS * 1000, drift: o.drift, log: (l) => console.log(l) });
    if (r.why) console.log(r.why);
    if (r.unfit) console.log(r.unfit);
    if (r.fit) { for (const l of fitLines(r.fit)) console.log(l); console.log(`weights written to ${weightsPath()} for login ${login.name}`); }
    if (r.file) console.log(`run file: ${r.file}`);
    process.exit(r.outcome === 'fitted' ? 0 : 1);
  },
  fit(rest) {
    if (rest.length !== 1) throw new Error(USAGE);
    const fit = fitWeights(readRun(rest[0]).filter((l) => l.type === 'chunk'));
    if (fit.why) { console.error(`no fit: ${fit.why}`); process.exit(1); }
    for (const l of fitLines(fit)) console.log(l);
  },
};
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(SUBCOMMANDS, cmd)) throw new Error(USAGE);
    SUBCOMMANDS[cmd](rest);
  } catch (e) { console.error(e.message); process.exit(2); }
}
