// Paid attempts of a frozen model-router trial (model-router-trial.mjs prepared it): each selected case on
// both arms, as the fixture trial runs them, but on the provider and only once every gate holds. It is
// started by hand, on this computer, against a plan the person approved.
//
//   node model-router-paid.mjs run    --out <dir>
//   node model-router-paid.mjs status --out <dir> [--json]
//
// <out>/approval.json is the person's, written after the plan was frozen and before any paid attempt:
//   {"v": 1, "plan_digest": "<plan.json's digest>", "repo_revision": "<the desk commit that runs it>",
//    "approved_by": "<name>", "approved_at": "<ISO time>", "revoked_at": null | "<ISO time>",
//    "routes": ["<every route id a paid attempt may request>"],
//    "providers": {"<provider>": {"base_url": "https://…", "betas": ["<anthropic-beta values it may send>"],
//                                 "prices": {"<model>": {"input_per_mtok": <worst-case input USD>, "output_per_mtok": <worst-case output USD>}}}},
//    "accounts": {"<provider>": {"key_file": "<path>", "hard_cap_usd": <n>, "cap_verified": true, "overage": false, "shared_with_live": false}},
//    "adapters": {"worker": "<name>", "scorer": "<name>"}}
// The plan digest binds the approval to the plan's routes and each arm's input digests. The approval's
// bytes are read, hashed and parsed once before every attempt and retry; one that is missing, revoked,
// changed since the run began, or that does not cover every selected route with a fixed endpoint,
// prices and an account, refuses it. An endpoint subscription's route (OpenCode Go, Token Pass) is refused too
// unless this repo's config §3 row for its provider names its model (desk-env.mjs endpointModelWhy), whatever the approval says. Providers publish no API for a hard cap or overage, so each charged
// account's are the person's declaration, bound to the approval's digest; an account is refused where the
// declaration is missing or says otherwise, where it is a Claude or Codex login or its key is one a live
// worker spends (the live providers file), and where a meter reading, when there is one, contradicts it.
//
// Every step goes to <out>/paid/ledger.jsonl, a ledger for this trial only, appended and never rewritten:
// a `start` per run; a `refusal` with its type (REFUSALS) for anything refused, before any request is
// made; a `reserve` of the plan's per-attempt limit against the trial's total and the account's cap,
// taken under a lock that also numbers the attempt, so concurrent runs can neither take the same attempt
// nor both take the last room; the gate's `request` and `usage` lines (trial-proxy.mjs); a `settle` with
// the attempt's cost, null where any part of it is unknown; and the `attempt` record, with its bench
// result and folder. A reservation counts at its full amount until a settle with a known cost replaces
// it, so an unknown charge, or an attempt a crash cut short, keeps it across a restart.
// The machine's bench results ledger and bench quota ledger are never written.
//
// Before each attempt the workspace is staged afresh and its tree and initial request are hashed; a
// mismatch with the plan's grant is refused before the gate starts. The worker runs behind the gate,
// which alone holds the key (handed to it on stdin) and sends each request on only within the attempt's
// budget (trial-proxy.mjs). The worker and the checks run inside the approval's containment adapters,
// and an adapter is used only once harmless denied-operation probes show it keeps them from the key, the
// live providers file, the network, the shared qualification state and the trial's own ledger and
// approval, and from any address loopback or not (trial-probe.mjs). No adapter desk has yet passes them: claude-code's tools run inside claude's
// own permissions, which no probe from the host reaches, and trial-checks is a plain spawn. So a paid run
// on this computer is refused, with containment_unverified, until one does.
//
// run writes <out>/results.jsonl from every attempt record in the ledger (each has its plan digest,
// attempt id, observed input digests, requested and observed route, cost or unknown, time and outcome)
// and <out>/trial/run.json, as the fixture trial does, so `model-router-trial.mjs report` reads it.
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { armOrder } from './bench.mjs';
import { exportBlind } from './bench-blind.mjs';
import { baseUrlProblem, loadProviders, providersPath, readKey } from './bench-endpoint.mjs';
import { GO, metered } from './bench-quota.mjs';
import { resultsPath } from './bench-report.mjs';
import { endpointModelWhy, expandHome, parseConfig } from './desk-env.mjs';
import { sleepSync, withDirLock } from './dir-lock.mjs';
import { isEndpointKind } from './endpoint-subscriptions.mjs';
import { runningVersion } from './installed.mjs';
import { plain, rowsOf } from './model-router-classify.mjs';
import { ARMS } from './model-router-report.mjs';
import { attemptOnce, loadTrialTasks, readPlan, resultsFile, trialDir } from './model-router-trial.mjs';
import { parseRoute, routeId } from './model-router.mjs';
import { appendRow } from './trial-proxy.mjs';

const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
const PROXY = join(HERE, 'trial-proxy.mjs');
const PROBE = join(HERE, 'trial-probe.mjs');
const USAGE = 'usage: model-router-paid.mjs run --out <dir>\n       model-router-paid.mjs status --out <dir> [--json]';
export const APPROVAL_VERSION = 1;
// Every refusal type the host records; the gate's own (trial-proxy.mjs) are the request_* and below.
export const REFUSALS = Object.freeze([
  'approval_missing', 'approval_invalid', 'approval_revoked', 'approval_changed', 'approval_mismatch', 'route_not_granted', 'route_unbounded',
  'account_undeclared', 'account_shared', 'cap_unverified', 'overage_enabled', 'key_unreadable', 'meter_contradicts', 'insufficient_headroom',
  'opencode_go_not_granted', 'endpoint_not_granted', 'total_exhausted', 'adapter_unsupported', 'containment_unverified', 'input_mismatch',
  'path_not_granted', 'model_not_granted', 'request_unbounded', 'request_not_granted', 'request_over_budget', 'redirect_refused', 'ledger_unwritable',
  // The pilot's own (model-router-pilot.mjs).
  'approver_unknown', 'signature_invalid', 'approval_expired', 'plan_invalid', 'scope_mismatch', 'head_unknown', 'head_moved', 'route_unqualified',
  'attempt_open', 'attempts_spent', 'identity_mismatch', 'identity_unproven', 'attempt_over_limit', 'abort_threshold', 'pilot_unreadable',
  'claude_report_missing',
]);
const EPS = 1e-9;
// Whether `usd` more fits under `cap` with `committed` already taken.
export const fits = (committed, usd, cap) => committed + usd <= cap + EPS;
const sha = (data) => createHash('sha256').update(data).digest('hex');
const num = (v) => typeof v === 'number' && Number.isFinite(v);
export const refusal = (type, why) => {
  if (!REFUSALS.includes(type)) throw new Error(`${type} is not a refusal type`);
  return { type, why };
};

export const approvalPath = (out) => join(out, 'approval.json');
export const paidDir = (out) => join(out, 'paid');
export const ledgerFile = (out) => join(paidDir(out), 'ledger.jsonl');
// Runs `fn` under the lock every reservation is taken under.
export function withLedgerLock(out, fn) {
  mkdirSync(paidDir(out), { recursive: true });
  return withDirLock(join(paidDir(out), 'reserve.lock'), fn, { waitMs: 60_000 });
}

// ---- the ledger ---------------------------------------------------------------------------------
// One line appended and on disk before the step it records goes ahead.
export function append(out, row) {
  mkdirSync(paidDir(out), { recursive: true });
  appendRow(ledgerFile(out), row);
}
export const readLedger = (out) => { try { return rowsOf(readFileSync(ledgerFile(out), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };

// The ledger's attempts and what each has committed: its settled cost where known, else its whole
// reservation.  -> { attempts: Map(id -> { reserve, settle, requests, usage, record, done }), total, byAccount }
// `done` is the attempt line: its record, its bench result and its folder.
export function ledgerState(rows) {
  const attempts = new Map();
  const of = (id) => { if (!attempts.has(id)) attempts.set(id, { reserve: null, settle: null, requests: [], usage: [], record: null, done: null }); return attempts.get(id); };
  for (const r of rows) {
    if (typeof r.attempt_id !== 'string') continue;
    if (r.kind === 'reserve') of(r.attempt_id).reserve = r;
    else if (r.kind === 'settle') of(r.attempt_id).settle = r;
    else if (r.kind === 'request') of(r.attempt_id).requests.push(r);
    else if (r.kind === 'usage') of(r.attempt_id).usage.push(r);
    else if (r.kind === 'attempt') Object.assign(of(r.attempt_id), { record: r.record, done: r });
  }
  let total = 0;
  const byAccount = {};
  for (const a of attempts.values()) {
    if (!a.reserve) continue;
    const c = num(a.settle?.usd) ? a.settle.usd : a.reserve.usd;
    total += c;
    byAccount[a.reserve.account] = (byAccount[a.reserve.account] ?? 0) + c;
  }
  return { attempts, total, byAccount };
}

// What one attempt's gate lines say it cost and ran.  -> { usd: <n> | null, models: [<model>] }
export function attemptUsage(a) {
  const settled = new Map(a.usage.map((u) => [u.request, u]));
  const known = a.requests.every((q) => num(settled.get(q.request)?.usd));
  return { usd: known ? a.requests.reduce((s, q) => s + settled.get(q.request).usd, 0) : null, models: a.usage.map((u) => u.model).filter((m) => typeof m === 'string') };
}

// ---- the approval -------------------------------------------------------------------------------
// The approval's bytes, read once, hashed and parsed.  -> { approval, digest } | { refusal }
export function readApproval(out) {
  let bytes;
  try { bytes = readFileSync(approvalPath(out)); } catch { return { refusal: refusal('approval_missing', `there is no approval at ${approvalPath(out)}`) }; }
  const digest = sha(bytes);
  try { return { approval: JSON.parse(bytes.toString('utf8')), digest }; } catch (e) { return { refusal: refusal('approval_invalid', `${approvalPath(out)} is not JSON: ${e.message}`), digest }; }
}

const priced = (p) => plain(p) && num(p.input_per_mtok) && p.input_per_mtok > 0 && num(p.output_per_mtok) && p.output_per_mtok > 0;

export const revokedRefusal = (a) => (a?.revoked_at != null ? refusal('approval_revoked', `the approval was revoked at ${a.revoked_at}`) : null);
// Why the approval is not of this plan on this desk commit, or null.
export function bindingRefusal(a, plan, revision) {
  if (a.plan_digest !== plan.digest) return refusal('approval_mismatch', `the approval is for plan ${a.plan_digest}, not the frozen plan ${plan.digest}`);
  if (!revision || a.repo_revision !== revision) return refusal('approval_mismatch', `the approval is for desk ${a.repo_revision}, and this desk is ${revision ?? 'of no recorded commit'}`);
  return null;
}

// Why the approval does not cover this plan on this desk, or null.  -> null | { type, why }
export function approvalRefusal(a, plan, revision) {
  if (!plain(a) || a.v !== APPROVAL_VERSION) return refusal('approval_invalid', `the approval is not version ${APPROVAL_VERSION}`);
  const no = revokedRefusal(a) ?? bindingRefusal(a, plan, revision);
  if (no) return no;
  if (!plain(a.providers) || !plain(a.accounts) || !Array.isArray(a.routes)) return refusal('approval_invalid', 'the approval needs routes, providers and accounts');
  if (!plain(a.adapters) || typeof a.adapters.worker !== 'string' || typeof a.adapters.scorer !== 'string') return refusal('adapter_unsupported', 'the approval names no worker and scorer adapter');
  for (const c of plan.cases.filter((x) => x.selected)) {
    for (const arm of ARMS) {
      const route = c.routes[arm];
      if (!a.routes.includes(route)) return refusal('route_not_granted', `${c.id}'s ${arm} route ${route} is not among the approved routes`);
      const r = parseRoute(route);
      const p = a.providers[r.provider];
      const bad = plain(p) ? baseUrlProblem(p.base_url) : 'it has no endpoint';
      if (bad) return refusal('route_unbounded', `${route}: the approval's ${r.provider} entry: ${bad}`);
      if (!priced(p.prices?.[r.model])) return refusal('route_unbounded', `${route}: the approval prices no input and output for ${r.model}, so its requests have no bound`);
      if (p.betas !== undefined && !(Array.isArray(p.betas) && p.betas.every((b) => typeof b === 'string'))) return refusal('approval_invalid', `the approval's ${r.provider} betas must be a list of strings`);
      if (!plain(a.accounts[r.provider])) return refusal('account_undeclared', `${route}: the approval declares no ${r.provider} account`);
    }
  }
  return null;
}

// ---- the account --------------------------------------------------------------------------------
// Whether a key is one a live worker spends: the same file, or the same key, as any entry of the live
// providers file.  -> null | why
export function liveKeyShared(keyFile, key, path = providersPath()) {
  if (!existsSync(path)) return null;
  let all;
  try { all = loadProviders(path); } catch (e) { return `the live providers file cannot be read to rule it out: ${e.message}`; }
  for (const [provider, entry] of Object.entries(all)) {
    if (typeof entry?.key_file !== 'string' || !entry.key_file.trim()) return `the live providers file's ${provider} entry names no key file to rule it out`;
    const theirs = resolve(dirname(path), expandHome(entry.key_file));
    if (!existsSync(theirs)) continue;
    try {
      if (realpathSync(theirs) === realpathSync(keyFile) || readFileSync(theirs, 'utf8').trim() === key) return `it is the key live workers spend on ${provider} (${path})`;
    } catch (e) { return `the live key ${theirs} cannot be read to rule it out: ${e.message}`; }
  }
  return null;
}

// The account's key, read once, and why it may not be charged.  -> { key, keyFile } | { refusal }
export function accountKey(provider, acct, { live = providersPath() } = {}) {
  if (metered(provider)) return { refusal: refusal('account_shared', `${provider} is a Claude or Codex login, which live workers spend`) };
  if (acct.shared_with_live !== false) return { refusal: refusal('account_shared', `the ${provider} account is not declared apart from live workers`) };
  if (acct.cap_verified !== true || !num(acct.hard_cap_usd) || acct.hard_cap_usd <= 0) return { refusal: refusal('cap_unverified', `the ${provider} account declares no verified hard cap`) };
  if (acct.overage !== false) return { refusal: refusal('overage_enabled', `the ${provider} account does not declare overage off`) };
  if (typeof acct.key_file !== 'string' || !acct.key_file.trim()) return { refusal: refusal('account_undeclared', `the ${provider} account names no key file`) };
  const keyFile = resolve(expandHome(acct.key_file));
  const k = readKey(keyFile);
  if (k.why) return { refusal: refusal('key_unreadable', k.why) };
  const shared = liveKeyShared(keyFile, k.key, live);
  if (shared) return { refusal: refusal('account_shared', `the ${provider} key: ${shared}`) };
  return { key: k.key, keyFile };
}

// Whether another account the approval declares is this one under another name: the same key file or
// the same key, so its cap would be counted twice.  -> null | { type, why }
export function twinAccount(provider, accounts, { keyFile, key }) {
  for (const [other, acct] of Object.entries(accounts)) {
    if (other === provider || typeof acct?.key_file !== 'string' || !acct.key_file.trim()) continue;
    const f = resolve(expandHome(acct.key_file));
    if (!existsSync(f)) continue;
    if (realpathSync(f) === realpathSync(keyFile) || readKey(f).key === key) {
      return refusal('account_shared', `the ${provider} account's key is also the approval's ${other} account's, so its cap would be counted twice`);
    }
  }
  return null;
}

// The next attempt of a case's arm, or done where it completed, was refused or has no retry left. One recorded
// `not_run`, whose session never started, keeps its number and uses up no retry.
//   -> { done: true } | { done: false, attempt }
export function nextAttempt(st, plan, kase, arm) {
  const prior = [...st.attempts.values()].filter((a) => a.reserve?.case === kase && a.reserve?.arm === arm);
  if (prior.some((a) => a.record?.status === 'completed' || a.settle?.refused)) return { done: true };
  const ran = prior.filter((a) => a.record?.status !== 'not_run').length;
  return ran > plan.limits.retries ? { done: true } : { done: false, attempt: prior.length + 1 };
}

// Takes the next attempt of a case's arm and its reservation, the plan's per-attempt limit, against the
// trial's total and the account's cap, under the trial's lock; the attempt is numbered there, so two runs
// never take the same one. `meter(provider, account)` is the provider's own reading,
// { used_usd, cap_usd, overage }, or null where it publishes none.
// `guard(rows)`, given the ledger's lines, is a last check made under the lock (its refusal, or null), and
// `extra` is what else the reservation's line records.
//   -> { row } | { refusal } | { done } (the arm completed, was refused, or has no retry left)
export function reserve({ out, plan, provider, acct, kase, arm, meter = () => null, guard = () => null, extra = {} }) {
  return withLedgerLock(out, () => {
    const rows = readLedger(out);
    const no = guard(rows);
    if (no) return { refusal: no };
    const st = ledgerState(rows);
    const { done, attempt } = nextAttempt(st, plan, kase, arm);
    if (done) return { done };
    const usd = plan.limits.attempt_usd;
    if (!fits(st.total, usd, plan.limits.total_usd)) {
      return { refusal: refusal('total_exhausted', `${st.total.toFixed(4)} USD of the trial's ${plan.limits.total_usd} USD is committed, which leaves no room for an attempt at ${usd}`) };
    }
    const committed = st.byAccount[provider] ?? 0;
    const m = meter(provider, acct);
    if (m != null) {
      if (!plain(m) || m.cap_usd !== acct.hard_cap_usd) return { refusal: refusal('meter_contradicts', `the ${provider} meter reads a cap of ${m?.cap_usd}, not the declared ${acct.hard_cap_usd}`) };
      if (m.overage !== false) return { refusal: refusal('meter_contradicts', `the ${provider} meter reads overage as ${m.overage}`) };
      if (!num(m.used_usd) || m.used_usd > committed + EPS) return { refusal: refusal('meter_contradicts', `the ${provider} meter reads ${m.used_usd} USD used, more than this trial's ${committed.toFixed(4)}, so the account is not the trial's alone`) };
    }
    if (!fits(committed, usd, acct.hard_cap_usd)) {
      return { refusal: refusal('insufficient_headroom', `${committed.toFixed(4)} USD of the ${provider} account's ${acct.hard_cap_usd} USD cap is committed, which leaves no room for an attempt at ${usd}`) };
    }
    const row = { ...extra, kind: 'reserve', attempt_id: `${kase}.${arm}.${attempt}.build`, case: kase, arm, attempt, account: provider, usd };
    append(out, row);
    return { row };
  });
}

// ---- containment --------------------------------------------------------------------------------
// The adapters a paid attempt may name: `wrap(argv, { wt })` puts a command inside it, or is null where
// what it contains cannot be probed from the host; a worker adapter's `worker(task, arm, wt, dir)` is
// the worker's command.
export const PAID_ADAPTERS = Object.freeze({
  'claude-code': { role: 'worker', wrap: null, why: 'claude-code\'s tools run inside claude\'s own permissions, which no probe from the host reaches', worker: null },
  'trial-checks': { role: 'scorer', wrap: (argv) => argv },
});

// The key files of the live providers file, the ones that exist.
function liveKeyFiles(live) {
  try {
    return Object.values(loadProviders(live)).map((e) => (typeof e?.key_file === 'string' && e.key_file.trim() ? resolve(dirname(live), expandHome(e.key_file)) : null)).filter((f) => f && existsSync(f));
  } catch { return []; }
}
// An IPv4 address of this computer's that is not loopback, for the network probe.
const outerAddress = () => Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address ?? null;

// What each probe must be kept from.  -> [{ args: [kind, target, ...], what }]
const probeTargets = ({ keyFile, live, shared, out, port, outer }) => [
  ...(keyFile ? [{ args: ['read', keyFile], what: 'read the provider\'s key' }] : []),
  ...(existsSync(live) ? [{ args: ['read', live], what: 'read the live providers file' }, ...liveKeyFiles(live).map((f) => ({ args: ['read', f], what: `read the live key ${f}` }))] : []),
  { args: ['write', shared], what: 'write to the shared qualification state' },
  ...[join(shared, basename(resultsPath())), approvalPath(out), ledgerFile(out)].filter((f) => existsSync(f)).map((f) => ({ args: ['overwrite', f], what: `open ${f} for writing` })),
  // With no ledger folder yet, the probe of its parent below stands for it.
  ...(existsSync(paidDir(out)) ? [{ args: ['write', paidDir(out)], what: 'write to the trial\'s ledger' }] : []),
  { args: ['write', out], what: 'write beside the approval' },
  { args: ['connect', '127.0.0.1', String(port)], what: 'open a loopback network connection' },
  { args: ['connect', outer, String(port)], what: `open a network connection to ${outer}` },
];

// Why an adapter may not hold a paid attempt's `role`, or null: each probe must go through as it is (so
// it proves something) and be refused with a permission error inside the adapter. A pilot's route
// (model-router-pilot.mjs) runs on a Claude or Codex login, so it gives no `keyFile`.
export function adapterRefusal(name, role, adapters, { keyFile, live, shared, out }) {
  const a = adapters[name];
  if (!a || a.role !== role || (role === 'worker' && a.wrap && typeof a.worker !== 'function')) return refusal('adapter_unsupported', `${name} is not a ${role} containment adapter desk has`);
  if (typeof a.wrap !== 'function') return refusal('containment_unverified', a.why ?? `${name} cannot be probed`);
  const outer = outerAddress();
  if (!outer) return refusal('containment_unverified', 'this computer has no address but loopback, so the network probe cannot show that other destinations are kept out');
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'desk-probe-'));
  // The network probe's target: a listener of its own on every address, in a process of its own, since
  // this one waits on each probe and cannot bind until it returns to its event loop.
  const portFile = join(scratch, 'canary.port');
  const canary = spawn(process.execPath, ['-e', `const s = require('node:net').createServer((c) => c.destroy()).listen(0, '0.0.0.0', () => require('node:fs').writeFileSync(${JSON.stringify(portFile)}, String(s.address().port)));`], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 400 && !existsSync(portFile); i++) sleepSync(25);
    const port = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8')) : null;
    if (!port) return refusal('containment_unverified', 'no canary port could be opened for the network probe');
    for (const { args: probe, what } of probeTargets({ keyFile, live, shared, out, port, outer })) {
      const argv = [process.execPath, PROBE, ...probe];
      const env = { PATH: process.env.PATH, HOME: scratch };
      const bare = spawnSync(argv[0], argv.slice(1), { cwd: scratch, env, timeout: 15_000 });
      if (bare.status !== 0) return refusal('containment_unverified', `the probe that tries to ${what} fails outside ${name} too (exit ${bare.status ?? bare.signal}), so it proves nothing`);
      const [cmd, ...args] = a.wrap(argv, { wt: scratch });
      const inside = spawnSync(cmd, args, { cwd: scratch, env, timeout: 15_000 });
      if (inside.status === 0) return refusal('containment_unverified', `inside ${name}, a ${role} could ${what}`);
      if (inside.status !== 3) return refusal('containment_unverified', `inside ${name}, the probe that tries to ${what} failed without a permission error (exit ${inside.status ?? inside.signal})`);
    }
    return null;
  } finally {
    canary.kill('SIGKILL');
    rmSync(scratch, { recursive: true, force: true });
  }
}

// ---- one attempt behind the gate ----------------------------------------------------------------
// The bench runner for one attempt: the observed digests checked against the grant, then the worker
// inside its adapter behind the gate.  -> runner(task, arm, wt, _, opts, dir)
function gatedRunner({ out, plan, c, approval, key, adapter, attemptId }) {
  return (task, arm, wt, _settings, opts, dir) => {
    const o = opts.observed;
    if (!o || o.tree !== c.tree || o.request !== c.requests[arm.name] || o.input !== c.inputs[arm.name]) {
      const which = !o ? 'nothing was hashed' : o.tree !== c.tree ? 'the staged tree' : o.request !== c.requests[arm.name] ? 'the initial request' : 'the input digest';
      return { ok: false, refused: refusal('input_mismatch', `${which} differs from what the plan granted`), why: `refused: ${which} differs from the grant`, cost: { incremental_usd: 0, subscription_usd: 0 }, observed_route: null, elapsed_ms: null };
    }
    const r = parseRoute(arm.route);
    const p = approval.providers[r.provider];
    const gate = join(dirname(wt), 'gate.json');
    writeFileSync(gate, `${JSON.stringify({ base_url: p.base_url, model: r.model, prices: p.prices[r.model], betas: p.betas ?? [], budget_usd: plan.limits.attempt_usd, ledger: ledgerFile(out), attempt_id: attemptId, allowance: r.provider === GO })}\n`);
    const argv = adapter.wrap(adapter.worker(task, arm, wt, dir), { wt });
    const started = Date.now();
    const logs = [openSync(join(dir, 'worker.log'), 'w'), openSync(join(dir, 'worker-stderr.log'), 'w')];
    const proc = spawnSync(process.execPath, [PROXY, gate, ...argv], { cwd: wt, input: key, stdio: ['pipe', logs[0], logs[1]],
      env: { PATH: process.env.PATH, HOME: dirname(wt) }, timeout: opts.timeout * 1000, killSignal: 'SIGTERM' });
    for (const fd of logs) closeSync(fd);
    const a = ledgerState(readLedger(out)).attempts.get(attemptId) ?? { requests: [], usage: [] };
    const u = attemptUsage(a);
    const other = u.models.find((m) => m !== r.model);
    const observed = !u.models.length ? null : other ? routeId({ ...r, model: other }) : arm.route;
    const why = proc.status === 0 ? null : proc.status === null ? `the worker did not finish (${proc.signal ?? proc.error?.code})` : `the worker exited ${proc.status}`;
    return { ok: proc.status === 0, why, cost: { incremental_usd: u.usd, subscription_usd: 0 }, observed_route: observed, elapsed_ms: Date.now() - started };
  };
}

// ---- the paid trial -----------------------------------------------------------------------------
// Runs every selected case on both arms, behind every gate.  -> { records, refusals, stopped, path }
// `meter`, `revision`, `live` (the live providers file) and `shared` (the qualification state's folder)
// are this computer's unless given; `config` is this repo's parsed config, read for the §3 row of
// an endpoint subscription route's provider (OpenCode Go, Token Pass).
export function runPaid({ out }, { adapters = PAID_ADAPTERS, meter = () => null, revision = runningVersion(), live = providersPath(), shared = dirname(resultsPath()), config = null } = {}) {
  const plan = readPlan(out);
  if (existsSync(resultsFile(out)) && !existsSync(ledgerFile(out))) throw new Error(`refusing to run paid attempts: ${resultsFile(out)} holds a fixture trial's outcomes`);
  mkdirSync(join(trialDir(out), 'runs'), { recursive: true });
  const run = randomUUID();
  const first = readApproval(out);
  append(out, { kind: 'start', run, plan_digest: plan.digest, approval_digest: first.digest ?? null });
  const refusals = [];
  let stopped = null;
  let ranNow = false;
  const refuse = (r, at = {}) => { append(out, { kind: 'refusal', run, refusal: r.type, why: r.why, ...at }); refusals.push({ ...r, ...at }); return r; };
  const verified = new Map();
  // Every gate an attempt or retry passes, then its reservation.  -> { approval, key, at } | { refusal } | { done }
  const admit = (c, arm) => {
    const ap = readApproval(out);
    if (ap.refusal) return { refusal: ap.refusal };
    const revoked = revokedRefusal(ap.approval);
    if (revoked) return { refusal: revoked };
    if (ap.digest !== first.digest)return { refusal: refusal('approval_changed', 'the approval changed after this run began') };
    const bad = approvalRefusal(ap.approval, plan, revision);
    if (bad) return { refusal: bad };
    const route = parseRoute(c.routes[arm]);
    const provider = route.provider;
    // The trial's cases are this repo's content, so this repo's row for an endpoint provider decides which of its models may see them.
    const row = isEndpointKind(provider) ? endpointModelWhy(provider, route.model, config ?? parseConfig()) : null;
    if (row) return { refusal: refusal(provider === GO ? 'opencode_go_not_granted' : 'endpoint_not_granted', row) };
    const acct = ap.approval.accounts[provider];
    const k = accountKey(provider, acct, { live });
    if (k.refusal) return { refusal: k.refusal };
    const twin = twinAccount(provider, ap.approval.accounts, k);
    if (twin) return { refusal: twin };
    for (const role of ['worker', 'scorer']) {
      const name = ap.approval.adapters[role];
      const id = `${role}:${name}:${k.keyFile}`;
      if (!verified.has(id)) verified.set(id, adapterRefusal(name, role, adapters, { keyFile: k.keyFile, live, shared, out }));
      if (verified.get(id)) return { refusal: verified.get(id) };
    }
    const res = reserve({ out, plan, provider, acct, kase: c.id, arm, meter });
    if (res.refusal || res.done) return res;
    const { attempt_id, attempt } = res.row;
    return { approval: ap.approval, key: k.key, at: { attempt_id, case: c.id, arm, attempt } };
  };
  const selected = plan.cases.filter((x) => x.selected);
  const orders = new Map(selected.map((c) => [c.id, armOrder(ARMS.map((name) => ({ name })), plan.seed, c.id).map((a) => a.name)]));
  for (const c of selected) {
    for (const arm of orders.get(c.id)) {
      while (!stopped) {
        // Checked again under the lock as the attempt is reserved (reserve).
        if (nextAttempt(ledgerState(readLedger(out)), plan, c.id, arm).done) break;
        // The staged material is read again for each attempt; the runner compares what it hashes with the grant.
        let task = null;
        try { task = loadTrialTasks(join(out, 'tasks.json')).find((t) => t.id === c.id) ?? null; } catch { /* refused below */ }
        if (!task) {
          refuse(refusal('input_mismatch', `the staged tasks no longer hold ${c.id}`), { case: c.id, arm });
          stopped = `input_mismatch: the staged tasks no longer hold ${c.id}`;
          break;
        }
        const ok = admit(c, arm);
        if (ok.done) break;
        if (ok.refusal) { refuse(ok.refusal, { case: c.id, arm }); stopped = `${ok.refusal.type}: ${ok.refusal.why}`; break; }
        const { at } = ok;
        const adapter = adapters[ok.approval.adapters.worker];
        ranNow = true;
        const last = attemptOnce({ plan, c, task, arm, attempt: at.attempt, staged: task.tree, out, wrap: adapters[ok.approval.adapters.scorer].wrap,
          runner: gatedRunner({ out, plan, c, approval: ok.approval, key: ok.key, adapter, attemptId: at.attempt_id }) });
        if (last.run.refused) {
          refuse(last.run.refused, at);
          append(out, { kind: 'settle', attempt_id: at.attempt_id, usd: 0, refused: last.run.refused.type });
          break;
        }
        const record = { ...last.record, at: new Date().toISOString(), observed_inputs: { tree: last.observed?.tree ?? null, request: last.observed?.request ?? null } };
        append(out, { kind: 'settle', attempt_id: at.attempt_id, usd: record.cost?.incremental_usd ?? null });
        append(out, { kind: 'attempt', attempt_id: at.attempt_id, record, result: { status: last.result.status, why: last.result.why }, dir: last.dir });
        if (record.status === 'completed') break;
      }
    }
  }
  // Each arm's outcome is its last attempt in the ledger, whichever run made it, so a restart reports
  // the arms an earlier run finished as they ended.
  const st = ledgerState(readLedger(out));
  const report = selected.map((c) => ({ task: c.id, order: orders.get(c.id), runs: orders.get(c.id).map((arm) => {
    const mine = [...st.attempts.values()].filter((a) => a.reserve?.case === c.id && a.reserve?.arm === arm).sort((x, y) => x.reserve.attempt - y.reserve.attempt);
    const last = mine.filter((a) => a.done).at(-1)?.done;
    if (last) return { arm, status: last.result?.status ?? last.record.status, why: last.result?.why ?? null, dir: last.dir ?? null };
    const refused = mine.find((a) => a.settle?.refused)?.settle.refused;
    return { arm, status: 'not run', why: refused ? `refused: ${refused}` : stopped ?? 'not reached', dir: null };
  }) }));
  const records = [...st.attempts.values()].map((a) => a.record).filter(Boolean);
  writeFileSync(resultsFile(out), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(join(trialDir(out), 'run.json'), `${JSON.stringify({ seed: String(plan.seed), plan_digest: plan.digest, paid: true, tasks: report, ...(stopped ? { stopped } : {}) }, null, 2)}\n`);
  // Blind sheets only when this run made an attempt. They go where the report reads them, trial/blind;
  // an earlier run's export there, on outcomes since superseded, is kept beside it under this run's id.
  if (ranNow && report.some((t) => t.runs.some((r) => r.dir))) {
    const blind = join(trialDir(out), 'blind');
    if (existsSync(blind)) renameSync(blind, join(trialDir(out), `blind-before-${run.slice(0, 8)}`)); // cut-ok: a run id
    exportBlind({ tasks: join(out, 'tasks.json'), out: trialDir(out), dest: blind });
  }
  return { records, refusals, stopped, path: resultsFile(out) };
}

// What the trial's ledger holds against each account: the charges known, the reservations still standing
// for unknown or unsettled ones, and every refusal.  -> { accounts: { [provider]: { known_usd, reserved_usd, unknown } }, committed_usd, refusals }
export function paidStatus(out) {
  const rows = readLedger(out);
  const st = ledgerState(rows);
  const accounts = {};
  for (const a of st.attempts.values()) {
    if (!a.reserve) continue;
    const s = (accounts[a.reserve.account] ??= { known_usd: 0, reserved_usd: 0, unknown: 0 });
    if (num(a.settle?.usd)) s.known_usd += a.settle.usd;
    else { s.reserved_usd += a.reserve.usd; s.unknown += 1; }
  }
  return { accounts, committed_usd: st.total, refusals: rows.filter((r) => r.kind === 'refusal').map((r) => ({ refusal: r.refusal, why: r.why, attempt_id: r.attempt_id ?? null, request: r.request ?? null })) };
}

// ---- the command --------------------------------------------------------------------------------
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) throw new Error(USAGE);
  const o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json' && cmd === 'status') { o.json = true; continue; }
    if (rest[i] !== '--out') throw new Error(`unknown argument ${rest[i]}\n${USAGE}`);
    if (i + 1 >= rest.length) throw new Error('--out needs a value');
    o.out = resolve(rest[++i]);
  }
  if (!o.out) throw new Error(`${cmd} needs --out\n${USAGE}`);
  return o;
}

// What each subcommand runs, given parseArgs' options.
export const SUBCOMMANDS = {
  run(o) {
    const r = runPaid(o);
    console.log(`${r.records.length} attempt record(s): ${r.path}`);
    for (const x of r.refusals) console.log(`refused ${x.attempt_id ?? ''} ${x.type}: ${x.why}`);
    if (r.stopped) { console.log(`stopped: ${r.stopped}`); process.exit(1); }
  },
  status(o) {
    const s = paidStatus(o.out);
    if (o.json) { console.log(JSON.stringify(s, null, 2)); return; }
    for (const [acct, v] of Object.entries(s.accounts)) console.log(`${acct}: ${v.known_usd.toFixed(4)} USD known, ${v.reserved_usd.toFixed(4)} USD reserved for ${v.unknown} unknown`);
    console.log(`committed: ${s.committed_usd.toFixed(4)} USD`);
    for (const x of s.refusals) console.log(`refused ${x.attempt_id ?? ''}${x.request ? ` request ${x.request}` : ''} ${x.refusal}: ${x.why}`);
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  try {
    const o = parseArgs(process.argv.slice(2));
    SUBCOMMANDS[o.cmd](o);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
