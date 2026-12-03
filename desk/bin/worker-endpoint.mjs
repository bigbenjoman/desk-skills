// A live worker on an endpoint model: a worker-model lever value `<provider>/<model>` that has passed the
// bench (bench-gate.mjs). Its claude runs as a bench endpoint arm's does (bench-endpoint.mjs): on the
// provider's Anthropic-compatible endpoint with the model after the slash, behind endpoint-proxy.mjs,
// which alone reads the key, with no Claude credential in its environment and a config folder of its
// own, which spawn-worker.sh keeps per session so a resume finds the session there. Each start's spend
// goes to the bench's allowance ledger (bench-quota.mjs) beside the bench's own runs, so the allowance
// guard that gates the draw counts live workers too.
//
//   node worker-endpoint.mjs deny <settings file> <model>
//       adds the provider's key file and its folder to the settings' deny rules, for every tool, and
//       prints `<provider> <base url>`; exit 1, printing why, where the endpoint cannot be used
//   node worker-endpoint.mjs run --ticket <KEY> --session <id> --model <model> --config-dir <dir> [--resume] -- <command> [args...]
//       runs the command (claude) through the proxy on the endpoint, the config folder fresh and empty
//       unless --resume, and exits with its code; refused, exit 1, where the model's allowance has no
//       room, a resume included. The ledger line is written when it starts, again
//       after each response the proxy records, and when it ends; endpoint-runs.mjs lists the folder
//       while it runs.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { both, keyPaths, secretDenies } from './bench.mjs';
import { endpointEnv, endpointOf, loadProviders, loginReach, providersPath, proxyCommand, readAllowance } from './bench-endpoint.mjs';
import { allowanceWhy, benchStanding, isEndpointModel, readResults, standingLimit } from './bench-gate.mjs';
import { GO, accountFor, allowanceOf, armVendor, ledgerPath, record } from './bench-quota.mjs';
import { loadPlans } from './bench-report.mjs';
import { removeRun, writeRun } from './endpoint-runs.mjs';

// How often a running worker's ledger line is brought up to date with the responses the proxy recorded.
const LEDGER_EVERY_MS = 10_000;

// The model's provider entry, its key file checked.  -> { endpoint } | { why }
export function workerEndpoint(model, { providers = providersPath() } = {}) {
  const provider = armVendor({ model });
  let all;
  try { all = loadProviders(providers); } catch (e) { return { why: e.message }; }
  if (!Object.hasOwn(all, provider)) return { why: `the providers file ${providers} has no entry for ${provider}` };
  return endpointOf(all[provider], provider, model.slice(model.indexOf('/') + 1), providers);
}

// The ledger account the model's spend is held to and its monthly limit, read as the gate reads them:
// the bench's own spelling of the model, from its passing bench row.  -> { account, limit, standing } | { why }
export function endpointAccount(model, { rows = null, results, plansOf = loadPlans, env = process.env } = {}) {
  const standing = benchStanding(model, rows ?? readResults(results));
  if (!standing.passed) return { why: `waiting on the bench: ${standing.why}` };
  const vendor = armVendor({ model });
  if (vendor !== GO) return { why: `${vendor} has no allowance guard desk can read` };
  const { arm, ...l } = standingLimit(model, standing, plansOf);
  const account = accountFor(GO, env, arm);
  if (l.why) return { why: `the allowance of ${account.name} cannot be read: ${l.why}` };
  return { account, limit: l.limit, standing };
}

// Why a worker may not start on the model now, or null: its key file, then its bench row and allowance.
export function endpointStartWhy(model, { providers, rows, results, plansOf, ledger, settings, env, now } = {}) {
  if (!isEndpointModel(model)) return `${model} is not an endpoint model`;
  const ep = workerEndpoint(model, { providers });
  if (ep.why) return ep.why;
  const a = endpointAccount(model, { rows, results, plansOf, env });
  if (a.why) return a.why;
  return allowanceWhy(model, a.standing, { ledger, settings, plansOf, env, now });
}

// The deny rules that keep the key file and its folder from every tool, under their real paths too.
export const keyDenies = (keyFile) => secretDenies(keyPaths(keyFile).flatMap((p) => (existsSync(p) ? both(p) : [p])));

export function addDenies(settingsPath, keyFile) {
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  s.permissions ??= {};
  const deny = s.permissions.deny ?? [];
  s.permissions.deny = [...deny, ...keyDenies(keyFile).filter((r) => !deny.includes(r))];
  writeFileSync(settingsPath, `${JSON.stringify(s, null, 2)}\n`);
}

// A start's ledger line, given the allowance values the proxy has recorded so far: a run with no
// response yet has counted nothing, and one whose responses cannot be read is unknown, which holds the
// model's draws as the bench's unreadable runs do. A line still open carries `seen`, when its values
// were read, so the guard's windows place its spend then rather than at its start (bench-quota.mjs goUse).
export function ledgerLine(entry, values, { ended = null, seen = null } = {}) {
  const done = ended != null ? { ended: new Date(ended).toISOString() } : seen != null ? { seen: new Date(seen).toISOString() } : {};
  if (!Array.isArray(values) || !values.length) return { ...entry, ...done, allowance: 0, responses: 0 };
  const a = allowanceOf(values);
  if (a.why) return { ...entry, ...done, allowance: null, responses: values.length, why: a.why };
  return { ...entry, ...done, allowance: a.usd, responses: values.length };
}

// One start of a worker on the model.  -> Promise of its exit code
export function runWorker({ ticket, session, model, configDir, resume = false, command, args = [], providers, results, plansOf,
  ledger = ledgerPath(), settings = null, env = process.env, runs, spawnFn = spawn, now = () => Date.now(), every = LEDGER_EVERY_MS }) {
  const refuse = (why) => { console.error(`worker-endpoint: refusing to start ${ticket} on ${model}: ${why}`); return Promise.resolve(1); };
  const ep = workerEndpoint(model, { providers });
  if (ep.why) return refuse(ep.why);
  const a = endpointAccount(model, { results, plansOf, env });
  if (a.why) return refuse(a.why);
  // Checked at every start, a resume's too: the pass checks a fresh start before its preflight, and
  // the allowance may have filled since.
  const full = allowanceWhy(model, a.standing, { ledger, settings, plansOf, env, now: now() });
  if (full) return refuse(full);
  const dir = resolve(configDir);
  if (resume && !existsSync(dir)) return refuse(`its config folder ${dir} is gone, so its session cannot be resumed there`);
  mkdirSync(dir, { recursive: true });
  const e = endpointEnv(env, ep.endpoint, dir);
  const reach = loginReach(e, { resumed: resume });
  if (reach) return refuse(reach);
  const allowanceFile = `${dir}.allowance.json`;
  const started = now();
  // keyFile names the Go subscription the spend is on (go-usage.mjs).
  const entry = { id: `worker:${ticket}:${session}:${started}`, account: a.account.key, name: a.account.name, model: a.account.model,
    ticket, session, worker: true, keyFile: ep.endpoint.keyFile, limit: a.limit, at: new Date(started).toISOString(), points: null };
  let last = ledgerLine(entry, []);
  record(last, ledger);
  const runFile = writeRun({ configDir: dir, ticket, session, slug: env.DESK_SLUG ?? '' }, runs);
  const [node, ...proxy] = proxyCommand(ep.endpoint.keyFile, allowanceFile, command);
  const child = spawnFn(node, [...proxy, ...args], { stdio: 'inherit', env: e });
  const update = (ended = null) => {
    const line = ledgerLine(entry, readAllowance(allowanceFile), ended == null ? { seen: now() } : { ended });
    if (ended == null && line.responses === last.responses && line.allowance === last.allowance) return;
    record(line, ledger);
    last = line;
  };
  const timer = setInterval(() => update(), every);
  const forward = (sig) => () => { try { child.kill(sig); } catch { /* already gone */ } };
  const handlers = ['SIGTERM', 'SIGINT', 'SIGHUP'].map((sig) => [sig, forward(sig)]);
  for (const [sig, h] of handlers) process.on(sig, h);
  return new Promise((done) => {
    const finish = (code) => {
      clearInterval(timer);
      for (const [sig, h] of handlers) process.off(sig, h);
      update(now());
      removeRun(runFile);
      done(code);
    };
    child.on('error', (err) => { console.error(`worker-endpoint: could not start the endpoint proxy: ${err.message}`); finish(127); });
    child.on('close', (code, signal) => finish(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

// ---- CLI ---------------------------------------------------------------------------------------
function parseRun(argv) {
  const cut = argv.indexOf('--');
  if (cut < 0 || cut === argv.length - 1) throw new Error('run needs -- <command> [args...]');
  const o = { resume: false };
  const flags = argv.slice(0, cut);
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    if (f === '--resume') { o.resume = true; continue; }
    const name = { '--ticket': 'ticket', '--session': 'session', '--model': 'model', '--config-dir': 'configDir' }[f];
    if (!name || flags[i + 1] == null) throw new Error(`unknown or empty flag ${f}`);
    o[name] = flags[++i];
  }
  for (const k of ['ticket', 'session', 'model', 'configDir']) if (!o[k]) throw new Error(`run needs --${k === 'configDir' ? 'config-dir' : k}`);
  return { ...o, command: argv[cut + 1], args: argv.slice(cut + 2) };
}

const USAGE = 'usage: worker-endpoint.mjs deny <settings file> <model> | run --ticket <KEY> --session <id> --model <model> --config-dir <dir> [--resume] -- <command> [args...]';
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'deny' && rest.length === 2) {
    const ep = workerEndpoint(rest[1]);
    if (ep.why) { console.error(`worker-endpoint: ${rest[1]}: ${ep.why}`); process.exit(1); }
    addDenies(rest[0], ep.endpoint.keyFile);
    console.log(`${ep.endpoint.provider} ${ep.endpoint.baseUrl}`);
  } else if (cmd === 'run') {
    let o;
    try { o = parseRun(rest); } catch (e) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
    process.exit(await runWorker(o));
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}
