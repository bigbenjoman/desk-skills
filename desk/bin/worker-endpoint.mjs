// A live worker on an endpoint model: a worker-model lever value `<provider>/<model>` that has passed the
// bench (bench-gate.mjs). Its claude runs as a bench endpoint arm's does (bench-endpoint.mjs): on the
// provider's Anthropic-compatible endpoint with the model after the slash, behind endpoint-proxy.mjs,
// which alone reads the key, with no Claude credential in its environment and a config folder of its
// own, which spawn-worker.sh keeps per session so a resume finds the session there. Each start's spend
// goes to the bench's allowance ledger (bench-quota.mjs) beside the bench's own runs, so the allowance
// guard that gates the draw counts live workers too. A worker for a repo that codes on an endpoint
// subscription (any kind in endpoint-subscriptions.mjs's table) runs the same way on that
// subscription's key file and model (`--key-file`), on the providers file's entry for its kind where
// there is one and the table row's endpoint otherwise. An OpenCode Go one is held to that
// subscription's own windows (go-usage.mjs) rather than the bench gate; another kind has none desk
// reads yet.
//
// A model of an endpoint subscription kind runs only where the repo's config §3 row for that kind
// (opencode-go, or the row named by the kind) names it: any start on one it does not name, a review's
// through codex-exec.mjs included, is refused before anything is sent.
//
//   node worker-endpoint.mjs deny <settings file> <model> [<key file>]
//       adds the provider's key file (or the one given) and its folder to the settings' deny rules, for
//       every tool, and prints `<provider> <base url>`; exit 1, printing why, where it cannot be used
//   node worker-endpoint.mjs run --ticket <KEY> --session <id> --model <model> --config-dir <dir> [--key-file <file>] [--resume] -- <command> [args...]
//       runs the command (claude) through the proxy on the endpoint, the config folder fresh and empty
//       unless --resume, and exits with its code; refused, exit 1, where the model's allowance (or the
//       subscription's) has no room, a resume included. The ledger line is written when it starts, again
//       after each response the proxy records, and when it ends; endpoint-runs.mjs lists the folder
//       while it runs. A Token Pass run its credit ended writes its limit to its log once it ends (runEnding).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { isMain } from './is-main.mjs';
import { both, keyPaths, secretDenies } from './bench.mjs';
import { endpointEnv, endpointOf, loadProviders, loginReach, providersPath, proxyCommand, readAllowance } from './bench-endpoint.mjs';
import { allowanceWhy, benchStanding, isEndpointModel, readResults, standingLimit } from './bench-gate.mjs';
import { GO, accountFor, allowanceOf, armVendor, goSpend, ledgerPath, meterField, readGoMeter, readLedger, record } from './bench-quota.mjs';
import { loadPlans } from './bench-report.mjs';
import { removeRun, writeRun } from './endpoint-runs.mjs';
import { HOME, configValues, deskConfigRoot, endpointModelWhy, isNone, parseConfig, readSubs } from './desk-env.mjs';
import { envFileRels } from './desk-lines.mjs';
import { CLOUD_FILES, ENV_FILE_NAMES } from './env-secrets.mjs';
import { checkGoKey, endpointSubscriptions, goReading, goStanding, readGoForStart, readGoHold, subscriptionLimit } from './go-usage.mjs';
import * as logins from './logins.mjs';
import { KIND_LABEL, aKind, subTitle } from './logins.mjs';
import { ENDPOINT_KINDS, VERCEL_TOKEN_PASS, endpointRow, isEndpointKind, servesModel, splitModel } from './endpoint-subscriptions.mjs';
import { checkTokenPassKey, creditSpentWhy, tokenPassGate } from './token-pass-usage.mjs';
import { endpointLimitLine } from './usage-limit.mjs';

// How often a running worker's ledger line is brought up to date with the responses the proxy recorded.
const LEDGER_EVERY_MS = 10_000;

// The model's provider entry, its key file checked: `keyFile`, an endpoint subscription's own key
// (logins.mjs), in place of the entry's where given. A key file goes only to a provider that is a kind
// in the endpoint subscription table (endpoint-subscriptions.mjs). With one, the providers file's entry
// for the provider is used where it has one (the bench's, a test's stub), and the table row's endpoint
// otherwise, so a kind needs no providers file entry to launch.  -> { endpoint } | { why }
export function workerEndpoint(model, { providers = providersPath(), keyFile = null } = {}) {
  const provider = armVendor({ model });
  const row = keyFile ? endpointRow(provider) : null;
  if (keyFile && !row) return { why: `${model} is on ${provider}, which is no endpoint subscription's provider, so no subscription's key is sent to it: only ${ENDPOINT_KINDS.join(', ')} models take one` };
  let all;
  // Only a missing providers file falls back to the table row: one that is there but unreadable is refused.
  try { all = row?.endpoint && !existsSync(providers) ? {} : loadProviders(providers); } catch (e) { return { why: e.message }; }
  if (!Object.hasOwn(all, provider) && !row?.endpoint) return { why: `the providers file ${providers} has no entry for ${provider}` };
  const entry = Object.hasOwn(all, provider) ? all[provider] : { base_url: row.endpoint };
  return endpointOf(keyFile ? { ...entry, key_file: resolve(keyFile) } : entry, provider, splitModel(model).model, providers);
}

// A worker on endpoint subscription `keyFile` (the repo's coding subscription, which a person chose for
// the model), whose kind must serve the model. On OpenCode Go it needs the model's bench result for its
// monthly limit, not a passing bench row, and its room is that subscription's own reading (go-usage.mjs),
// not the model's across every key. Another kind has no allowance desk reads: its spend goes to the
// ledger with no limit, Token Pass's under the one account the bench records it on too
// (bench-quota.mjs accountFor), any other kind's under `<kind>:<model>`.
//   -> { account, limit, sub } | { why }
export function subscriptionAccount(model, keyFile, { rows = null, results, plansOf = loadPlans, subs = null } = {}) {
  const kind = armVendor({ model });
  const sub = (subs ?? endpointSubscriptions()).find((s) => s.dir === resolve(keyFile));
  if (!sub) return { why: `no ${KIND_LABEL[kind] ?? kind} subscription reads the key file ${keyFile}` };
  if (!servesModel(sub.tool, model)) return { why: `${model} is not ${aKind(sub.tool)} model, so ${subTitle(sub)}'s key is not sent to ${kind}` };
  if (sub.tool === VERCEL_TOKEN_PASS.kind) return { account: { ...accountFor(sub.tool), model }, limit: null, sub: { ...sub, model } };
  if (sub.tool !== GO) return { account: { vendor: sub.tool, label: KIND_LABEL[sub.tool], model, key: `${sub.tool}:${model}`, name: `${KIND_LABEL[sub.tool]} model ${model}` }, limit: null, sub: { ...sub, model } };
  const l = subscriptionLimit({ ...sub, model }, { rows: rows ?? readResults(results), plansOf });
  if (l.why) return { why: `the allowance of ${subTitle(sub)} cannot be read: ${l.why}` };
  return { account: accountFor(GO, process.env, { model }), limit: l.limit, sub: { ...sub, model } };
}
const isGoSub = (sub) => !sub.tool || sub.tool === GO;
// How endpoint subscription `sub` with `limit` stands at a start now (go-usage.mjs goStanding), `why` naming it:
// its key refused or missing, or a window of its own at its limit. OpenCode's figures decide, from the caller's
// `check` (go-usage.mjs checkGoKey); where that check does not answer a limit OpenCode gave, that limit
// still holds (readGoHold), and only with none does the ledger decide, as at the pass's start gate (goStartGate).
// Only a Go subscription has windows desk reads: another kind stands with nothing against it here.
export function subscriptionStanding(sub, limit, { ledger = ledgerPath(), now = Date.now(), check = null } = {}) {
  if (!isGoSub(sub)) return { why: null, resetsAt: null, window: null, claude: null };
  const s = goStanding(goReading({ sub, entries: readLedger(ledger), limit: { limit }, check, hold: readGoHold(sub), now }), now);
  return { ...s, why: s.why ? `${subTitle(sub)} is ${s.why}` : null };
}
// The key check of subscription account `a` (subscriptionAccount) before a start, its hold settled by it
// (go-usage.mjs readGoForStart). `check` sends the key to OpenCode, so it is made of a Go one alone; null
// for any other kind.
const liveCheck = async (a, { check, ledger, now }) => (isGoSub(a.sub) ? (await readGoForStart(a.sub, { limit: a.limit }, { check, ledger, now })).check : null);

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

// Why the repo's config §3 row for the model's endpoint subscription kind (opencode-go's, or the row
// named by another kind in the table) keeps its content from `model`, or null: a model on a provider
// that is no kind in the table is not a row's to refuse. `config` is a parsed config, the current repo's
// by default.
const endpointRowWhy = (model, config = null) => {
  const kind = armVendor({ model });
  return isEndpointKind(kind) ? endpointModelWhy(kind, model, config ?? parseConfig()) : null;
};

// Why a worker may not start on the model now, or null: the repo's §3 row for its kind, its key file,
// then its bench row and allowance. On an endpoint subscription's `keyFile`: that key file, then, on Go,
// the model's bench result and the subscription's own windows.
export function endpointStartWhy(model, { providers, rows, results, plansOf, ledger, settings, env, now, keyFile = null, subs = null, config = null, check = null } = {}) {
  if (!isEndpointModel(model)) return `${model} is not an endpoint model`;
  const row = endpointRowWhy(model, config);
  if (row) return row;
  const ep = workerEndpoint(model, { providers, keyFile });
  if (ep.why) return ep.why;
  if (keyFile) {
    const s = subscriptionAccount(model, keyFile, { rows, results, plansOf, subs });
    return s.why ?? subscriptionStanding(s.sub, s.limit, { ledger, now, check }).why;
  }
  const a = endpointAccount(model, { rows, results, plansOf, env });
  if (a.why) return a.why;
  return allowanceWhy(model, a.standing, { ledger, settings, plansOf, env, now });
}

// Resumes read the current subscription meter before the synchronous endpoint guard, settling a Go one's
// hold as the start gate does: a session's subscription need not be the one the repo's gate reads. A Token
// Pass one is asked what the pass's start gate asks (tokenPassGate): its key's scope and its credit,
// `onCheck` told { state: 'refused' | 'limit', why, resetsAt } where that refuses.
export async function endpointResumeWhy(model, options = {}, check = checkGoKey, tokenPass = checkTokenPassKey) {
  const { keyFile, rows, results, plansOf, subs, ledger, now } = options;
  const a = keyFile ? subscriptionAccount(model, keyFile, { rows, results, plansOf, subs }) : null;
  if (a && !a.why && a.sub.tool === VERCEL_TOKEN_PASS.kind) {
    // The repo's §3 row first, so a key is not checked for a model its content may not go to.
    const row = endpointStartWhy(model, options);
    if (row) return row;
    const gate = await tokenPassGate(a.sub, { check: tokenPass });
    if (!gate.why) return null;
    options.onCheck?.({ state: gate.kind === 'key' ? 'refused' : 'limit', why: gate.why, resetsAt: gate.resetsAt });
    return `${subTitle(a.sub)} ${gate.kind === 'key' ? 'has' : 'is'} ${gate.why}`;
  }
  const checked = a && !a.why ? await liveCheck(a, { check, ledger, now }) : null;
  options.onCheck?.(checked);
  return endpointStartWhy(model, { ...options, check: checked });
}

// The deny rules that keep the key file and its folder from every tool, under their real paths too.
const real = (p) => (existsSync(p) ? both(p) : [p]);
export const keyDenies = (keyFile) => secretDenies(keyPaths(keyFile).flatMap(real));

// The deny rules a claude with read-only tools runs under, so no prompt in what it reads can have a
// credential quoted back: the credentials file of every Claude and Codex login (the default, each folder
// under the logins folder, each row of subscriptions.md, removed ones too, and this session's own), every
// endpoint subscription's key, and `keyFiles`, each with its folder; desk's own config folder, where every
// repo's tokens are; the user's cloud, git and package sign-ins; and the product's env files, in any
// checkout. A login's other files stay readable: claude saves a session's long outputs under its own.
const CREDENTIALS = Object.freeze({ claude: ['.credentials.json', 'CLAUDE_CONFIG_DIR'], codex: ['auth.json', 'CODEX_HOME'] });
const SIGN_INS = Object.freeze([...CLOUD_FILES, '.ssh', '.git-credentials', '.npmrc']);
const envFileRows = () => { try { const v = configValues('env-files'); return isNone(v) ? [] : envFileRels(v); } catch { return []; } };
export function credentialDenies(keyFiles = []) {
  const subs = readSubs(logins);
  const listed = [...subs.logins, ...subs.go, ...subs.removed];
  const files = Object.entries(CREDENTIALS).flatMap(([tool, [file, variable]]) => [
    logins.defaultLogin(tool).dir, ...real(logins.loginsFolder(tool)).map((d) => join(d, '*')),
    ...listed.filter((l) => l.tool === tool).map((l) => l.dir), ...(process.env[variable] ? [resolve(process.env[variable])] : [])].map((d) => join(d, file)));
  const keys = [...ENDPOINT_KINDS.map(logins.keysFolder), ...listed.filter((l) => isEndpointKind(l.tool)).map((l) => l.dir)];
  const own = [deskConfigRoot(), ...SIGN_INS.map((f) => join(HOME, f))];
  const envFiles = [...ENV_FILE_NAMES, ...envFileRows()].map((f) => `Read(//**/${f})`);
  return [...new Set([...secretDenies([...files, ...keys, ...own].flatMap(real)), ...envFiles, ...keyFiles.flatMap(keyDenies)])];
}

export function addDenies(settingsPath, keyFile) {
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  s.permissions ??= {};
  const deny = s.permissions.deny ?? [];
  s.permissions.deny = [...deny, ...keyDenies(keyFile).filter((r) => !deny.includes(r))];
  writeFileSync(settingsPath, `${JSON.stringify(s, null, 2)}\n`);
}

// A start's ledger line, given the allowance values the proxy has recorded so far: a run with no
// response yet has counted nothing, and while it runs it counts the allowance its responses carried and
// how many carried none. At its end, a run whose responses cannot say what it spent (no response carried
// one, or an upstream error cut it short) is read from Go's usage meter (bench-quota.mjs goSpend, `meter`
// reading it now against the entry's `meter_before`). A response of a shape the bench cannot read, or a
// meter that cannot be read either, leaves the line unknown, which holds the model's draws as the bench's
// unreadable runs do. A line still open carries `seen`, when its values were read, so the guard's
// windows place its spend then rather than at its start (bench-quota.mjs goUse).
export function ledgerLine(entry, values, { ended = null, seen = null, meter = () => ({ why: 'no meter read was given' }) } = {}) {
  const done = ended != null ? { ended: new Date(ended).toISOString() } : seen != null ? { seen: new Date(seen).toISOString() } : {};
  if (!Array.isArray(values) || !values.length) return { ...entry, ...done, allowance: 0, responses: 0 };
  const a = allowanceOf(values);
  if (a.why) return { ...entry, ...done, allowance: null, responses: values.length, why: a.why };
  if (ended == null || !a.meter) return { ...entry, ...done, allowance: a.usd, responses: values.length, ...(a.missing ? { missing: a.missing } : {}), ...(a.errors ? { errors: a.errors } : {}) };
  const s = goSpend(values, { limit: entry.limit, before: entry.meter_before, read: meter, id: entry.id });
  if (s.why) return { ...entry, ...done, allowance: null, responses: values.length, why: s.why };
  return { ...entry, ...done, ...s.fields, allowance: s.allowance };
}

// What a Token Pass run's last response says once it has ended, for its log: its credit used up
// (endpoint-proxy.mjs responseValue's `credit`) is the subscription's limit, the line usage-limit.mjs
// reads as one (endpointLimitLine), resetting when Vercel's credit read says. With that read failing,
// it is read again after CREDIT_RECHECK_S rather than resumed at once. Any other 403 is its key or the
// model refused, never a limit. Null for any other run or ending.
//   -> Promise of { out: line } | { err: line } | null
export const CREDIT_RECHECK_S = 3600;
export async function runEnding(values, { kind, keyFile, ticket, check = checkTokenPassKey, now = Date.now() }) {
  if (kind !== VERCEL_TOKEN_PASS.kind || !keyFile || !Array.isArray(values)) return null;
  const last = values.at(-1);
  if (!last || typeof last !== 'object' || last.error !== 403) return null;
  if (!last.credit) return { err: `worker-endpoint: ${VERCEL_TOKEN_PASS.label} refused ${ticket}'s request with HTTP 403, not for its credit: its key or the model was refused, which is not a limit` };
  let c;
  try { c = await check({ dir: keyFile }); } catch (e) { c = { state: 'error', why: String(e?.message ?? e) }; }
  const resetsAt = c.state === 'accepted' && c.credit.resetsAt != null ? c.credit.resetsAt : Math.floor(now / 1000) + CREDIT_RECHECK_S;
  return { out: endpointLimitLine(kind, resetsAt) };
}
// Whether `line` is runWorker's refusal of a start on a repo's endpoint subscription at its limit or not
// checked, or on an endpoint subscription whose key its provider will not take: both pass, so the start waits
// (pass/advance.mjs). Any other refusal needs a fix.
export const waitsForGo = (line) => /^worker-endpoint: refusing to start \S+ on \S+: (usage_limit_reached|key_unusable): /.test(line ?? '');

// What refuses a start on the model now, asked before anything is sent to it but a check of its key.
//   -> Promise of { why } | { ep: workerEndpoint's, a: the account its spend goes to }
export async function launchGate({ model, keyFile = null, providers, results, plansOf, ledger = ledgerPath(), settings = null, env = process.env, now = () => Date.now(), subs = null, config = null,
  check = checkGoKey, tokenPass = checkTokenPassKey }) {
  const refuse = (why) => ({ why });
  // Only a non-Fable model of an endpoint subscription kind, which that kind's §3 row then approves
  // (endpointRowWhy); whether such a worker may launch at all is worker-policy.mjs's at its spawn.
  if (!isEndpointKind(armVendor({ model })) || /fable/i.test(model)) return refuse('the worker endpoint requires an approved non-Fable endpoint subscription model');
  const row = endpointRowWhy(model, config);
  if (row) return refuse(row);
  const vendor = armVendor({ model });
  const ep = workerEndpoint(model, { providers, keyFile });
  if (ep.why) return refuse(ep.why);
  const a = keyFile ? subscriptionAccount(model, keyFile, { results, plansOf, subs }) : endpointAccount(model, { results, plansOf, env });
  if (a.why) return refuse(a.why);
  // Checked at every start, a resume's too: the pass checks a fresh start before its preflight, and
  // the allowance may have filled since. A Token Pass key is asked for its scope and credit, as the pass's
  // gate asks: one that cannot be checked waits, as one at its limit does, and credit that runs out later is
  // read once the run ends (runEnding).
  const checked = !keyFile ? null : vendor === VERCEL_TOKEN_PASS.kind ? await tokenPass(a.sub, { scope: true }) : await liveCheck(a, { check, ledger, now: now() });
  if (checked && ['refused', 'missing'].includes(checked.state)) return refuse(`key_unusable: ${subTitle(a.sub)}: ${checked.why ?? checked.state}`);
  const onTokenPass = vendor === VERCEL_TOKEN_PASS.kind && checked;
  if (onTokenPass && checked.state === 'error') return refuse(`usage_limit_reached: ${subTitle(a.sub)} could not be checked (${checked.why ?? 'no reason given'})`);
  const spent = onTokenPass ? creditSpentWhy(checked) : null;
  if (spent) return refuse(`usage_limit_reached: ${subTitle(a.sub)} is at its credit limit (${spent})`);
  const full = keyFile ? subscriptionStanding(a.sub, a.limit, { ledger, now: now(), check: checked }).why : allowanceWhy(model, a.standing, { ledger, settings, plansOf, env, now: now() });
  return full ? refuse(keyFile ? `usage_limit_reached: ${full}` : full) : { ep, a };
}

// One start of a worker on the model.  -> Promise of its exit code
export async function runWorker({ ticket, session, model, configDir, resume = false, command, args = [], providers, results, plansOf,
  ledger = ledgerPath(), settings = null, env = process.env, runs, spawnFn = spawn, now = () => Date.now(), every = LEDGER_EVERY_MS, keyFile = null, subs = null, config = null, meter = readGoMeter, check = checkGoKey, tokenPass = checkTokenPassKey }) {
  const refuse = (why) => { console.error(`worker-endpoint: refusing to start ${ticket} on ${model}: ${why}`); return Promise.resolve(1); };
  const gate = await launchGate({ model, keyFile, providers, results, plansOf, ledger, settings, env, now, subs, config, check, tokenPass });
  if (gate.why) return refuse(gate.why);
  const { ep, a } = gate;
  // Go's usage meter is read with the key, so only a Go key is ever sent to it.
  const vendor = armVendor({ model });
  const readMeter = vendor === GO ? meter : () => ({ why: `${KIND_LABEL[vendor] ?? vendor} has no usage meter desk reads` });
  const dir = resolve(configDir);
  if (resume && !existsSync(dir)) return refuse(`its config folder ${dir} is gone, so its session cannot be resumed there`);
  mkdirSync(dir, { recursive: true });
  const e = endpointEnv(env, ep.endpoint, dir);
  const reach = loginReach(e, { resumed: resume });
  if (reach) return refuse(reach);
  const allowanceFile = `${dir}.allowance.json`;
  const started = now();
  // keyFile names the Go subscription the spend is on (go-usage.mjs); `subscription` marks a start on a
  // repo's own subscription key, whose spend the bench key's guard counts only where it is that key
  // (bench-quota.mjs benchLines).
  const entry = { id: `worker:${ticket}:${session}:${started}`, account: a.account.key, name: a.account.name, model: a.account.model,
    ticket, session, worker: true, keyFile: ep.endpoint.keyFile, ...(keyFile ? { subscription: true } : {}), limit: a.limit, at: new Date(started).toISOString(), points: null,
    meter_before: meterField(readMeter(ep.endpoint.keyFile)) };
  let last = ledgerLine(entry, []);
  record(last, ledger);
  const runFile = writeRun({ configDir: dir, ticket, session, slug: env.DESK_SLUG ?? '' }, runs);
  const [node, ...proxy] = proxyCommand(ep.endpoint.keyFile, allowanceFile, command, ep.endpoint.model);
  const child = spawnFn(node, [...proxy, ...args], { stdio: 'inherit', env: e });
  const update = (ended = null) => {
    const line = ledgerLine(entry, readAllowance(allowanceFile), ended == null ? { seen: now() } : { ended, meter: () => readMeter(ep.endpoint.keyFile) });
    if (ended == null && line.responses === last.responses && line.allowance === last.allowance) return;
    record(line, ledger);
    last = line;
  };
  const timer = setInterval(() => update(), every);
  const forward = (sig) => () => { try { child.kill(sig); } catch { /* already gone */ } };
  const handlers = ['SIGTERM', 'SIGINT', 'SIGHUP'].map((sig) => [sig, forward(sig)]);
  for (const [sig, h] of handlers) process.on(sig, h);
  return new Promise((done) => {
    const finish = async (code) => {
      clearInterval(timer);
      for (const [sig, h] of handlers) process.off(sig, h);
      update(now());
      // On a line of its own after the command's output, which may not end in a newline.
      const end = await runEnding(readAllowance(allowanceFile), { kind: vendor, keyFile: ep.endpoint.keyFile && keyFile ? ep.endpoint.keyFile : null, ticket, now: now() }).catch(() => null);
      if (end?.out) process.stdout.write(`\n${end.out}\n`);
      if (end?.err) process.stderr.write(`\n${end.err}\n`);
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
  const flags = argv.slice(0, cut); // cut-ok: a list of arguments
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    if (f === '--resume') { o.resume = true; continue; }
    const name = { '--ticket': 'ticket', '--session': 'session', '--model': 'model', '--config-dir': 'configDir', '--key-file': 'keyFile' }[f];
    if (!name || flags[i + 1] == null) throw new Error(`unknown or empty flag ${f}`);
    o[name] = flags[++i];
  }
  for (const k of ['ticket', 'session', 'model', 'configDir']) if (!o[k]) throw new Error(`run needs --${k === 'configDir' ? 'config-dir' : k}`);
  return { ...o, command: argv[cut + 1], args: argv.slice(cut + 2) };
}

const USAGE = 'usage: worker-endpoint.mjs deny <settings file> <model> [<key file>] | run --ticket <KEY> --session <id> --model <model> --config-dir <dir> [--key-file <file>] [--resume] -- <command> [args...]';
const usage = () => { console.error(USAGE); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  deny(rest) {
    if (rest.length !== 2 && rest.length !== 3) usage();
    // FAIL, so a preflight keeps the reason (start-login.mjs) and a later session parks on it (startRefusal).
    const refuse = (why) => { console.error(`FAIL: worker-endpoint: ${rest[1]}: ${why}`); process.exit(1); };
    const row = endpointRowWhy(rest[1]);
    if (row) refuse(row);
    const ep = workerEndpoint(rest[1], { keyFile: rest[2] || null });
    if (ep.why) refuse(ep.why);
    addDenies(rest[0], ep.endpoint.keyFile);
    console.log(`${ep.endpoint.provider} ${ep.endpoint.baseUrl}`);
  },
  async run(rest) {
    let o;
    try { o = parseRun(rest); } catch (e) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
    process.exit(await runWorker(o));
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);
}
