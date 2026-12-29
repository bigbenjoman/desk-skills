// Admission follows the coding pin: the fixed native Codex coding route, or the repo's Claude login
// (triage-claude.mjs). Any other route waits for qualification, as one needs-you item (triage-hold.mjs).
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { codexModel } from './admission-model.mjs';
import { SILENT } from './codex-holds.mjs';
import { KIND_LABEL, checkLogin, signInCommand } from './logins.mjs';
import { catalogPath } from './codex-catalog.mjs';
import { codexExec, codexVerdict, execArgs } from './codex-exec.mjs';
import { codexProgram } from './codex-program.mjs';
import { CODEX_EFFORT, outcome, workerEnv } from './codex-worker.mjs';
import { claudeModel, otherModel } from './claude-policy.mjs';
import { codexCallLogin, reviewHold } from './codex-login.mjs';
import { codexHome, codexReading, reviewCallEvidence } from './codex-usage.mjs';
import { claudeTriageCall, claudeTriageRoute, claudeTriageUsage } from './triage-claude.mjs';
import { noteRouteResolved, noteTriageHold, routeFault } from './triage-hold.mjs';
import { keepFresh, logCall, logGoesOn, logLimit } from './triage-log.mjs';
import { profileFault, triageProfile } from './triage-profile.mjs';
import { resetText } from './usage-limit.mjs';
import { configuredRoute, nativeConfig } from './worker-policy.mjs';

const overridden = () => !!process.env.DESK_SUBSCRIPTION?.trim();
// The repo's coding subscription: its Codex login, or null where it codes on Claude.
function codingSubscription() {
  if (overridden()) throw new Error('DESK_SUBSCRIPTION names another route, and triage runs only on the repo\'s own coding pin: unset it');
  const picked = configuredRoute();
  if (!picked) throw new Error('the coding subscriptions could not be read');
  if (!picked.codex && !picked.go) return null;
  const sub = picked.codex;
  if (!sub || picked.off || sub.source === 'default') throw new Error('the coding subscription has no approved fixed triage model');
  return sub;
}

// Pacing is a local reading only; an unresolved route is refused by triage after its code rules.
export function triageUsage() {
  try {
    const sub = codingSubscription();
    return sub ? codexReading(sub).claude.seven_day : claudeTriageUsage();
  } catch { return null; }
}

// Why triage stops and waits for login `name`, `until` (epoch seconds) where known: at its usage limit, or
// held after slow starts (codex-holds.mjs), which its callers wait out alike.
function limitError(name, until, why = 'at the usage limit') {
  const lifts = until && until * 1000 > Date.now() ? until : null;
  logLimit(lifts);
  return Object.assign(new Error(`triage stopped ${why} on login ${name}${lifts ? `, which resets at ${resetText(lifts)}` : ''}`), { usageLimit: true });
}

export function triageRoute({ allowFull = false } = {}) {
  const sub = codingSubscription();
  if (!sub) return claudeTriageRoute();
  const env = workerEnv(process.env, sub.dir);
  // The model the subscription's own config pins, as a coding worker reads it (codex-worker.mjs).
  const { model, sandboxMode } = nativeConfig(sub.dir) ?? {};
  if (!model) throw new Error('the coding subscription\'s fixed model cannot be verified from its config, catalog and sign-in');
  if (sandboxMode !== false) throw new Error(`a Codex config for ${sub.name} sets sandbox_mode, which switches off the limits on what triage may read (triage-profile.mjs): take that line out`);
  const catalog = JSON.parse(readFileSync(catalogPath(env), 'utf8'));
  const matches = catalog.models?.filter((m) => m.slug === model) ?? [];
  if (matches.length !== 1 || (matches[0].visibility && matches[0].visibility !== 'list') ||
      matches[0].restricted === true || (matches[0].model && matches[0].model !== model) ||
      (matches[0].upgrade?.model && matches[0].upgrade.model !== model)) {
    throw new Error(`the fixed coding model ${model} is missing, substituted or restricted in this subscription's catalog`);
  }
  const login = checkLogin(sub, { env });
  if (login.state !== 'signed in' || !login.email || (sub.account && login.email.toLowerCase() !== sub.account)) {
    throw new Error('the coding subscription is not signed in to its account');
  }
  if (!allowFull) {
    const until = codexReading(sub).until;
    if (until && until * 1000 > Date.now()) throw limitError(sub.name, until);
  }
  return { runner: 'codex', name: sub.name, home: sub.dir, account: login.email, model, effort: CODEX_EFFORT };
}

// What stops triage on this repo's route, for needs-you: the route, why, and the person's step, with the
// setting to change unless the error says none is at fault (`noSetting`).
function holdFor(error) {
  const picked = configuredRoute();
  const row = picked?.codex ?? picked?.go ?? picked?.login ?? picked?.off;
  const route = row ? `${KIND_LABEL[row.tool]} ${row.name}` : picked?.email ? `the Claude account ${picked.email}` : picked ? 'no Claude login' : 'which could not be read';
  if (error.noSetting) return { route, why: error.message, fix: error.fix };
  const setting = picked?.source === 'default' ? 'this computer\'s coding default (`desk-env subscription default coding <n>`)'
    : `${picked?.from ?? `the coding pin in ${E.subscriptionsPath()}`} (\`desk-env subscription set <repo> coding <n>\`)`;
  return { route, why: error.message, fix: `${error.fix ? `${error.fix}, or change` : 'Change'} ${setting} to a Claude or Codex login that is signed in` };
}

// The read limits a call from this checkout runs under (triage-profile.mjs), codex found on `env`'s PATH.
function readLimits(route, env) {
  const state = E.stateDir();
  let envFiles = null;
  try { envFiles = E.configValues('env-files'); } catch { /* unread: the dotenv names alone */ }
  return triageProfile({ root: process.cwd(), codexHome: route.home, home: E.HOME, states: [...new Set([state, E.repoStateOf(state)])],
    skills: E.skillsDir(), creds: E.credsDir(), envFiles: envFiles && !E.isNone(envFiles) ? envFiles : [], codex: codexProgram(env) });
}

// One call on `route`, a fault of the route's own recorded for needs-you and a call that answers clearing it.
//   -> { message, by }: `by` is what answered, { runner, login, model, effort?, tokens, usd }, the model the
//      call ran on and its cost, a Codex call's at API list prices (null on a model with none)
export async function triageAnswer(route, prompt, timeout) {
  let on = null;
  try {
    const now = JSON.stringify(triageRoute());
    if (now !== JSON.stringify(route)) throw Object.assign(new Error('the coding route changed during triage'), { routeFault: false });
    on = now;
    const answer = await callOn(route, prompt, timeout);
    noteTriageHold(null);
    return answer;
  } catch (e) {
    if (!e.usageLimit && !on && !overridden()) e.routeFault ??= true;
    if (e.routeFault) noteTriageHold({ ...holdFor(e), ...(on ? { on } : {}) });
    throw e;
  }
}

// The admission-model lever's Codex call: on the repo's reviews subscription and the model and effort of
// config §3b Codex review's finder, under the read limits every triage call has. It throws whatever stops
// it, and records nothing against the coding route: its caller has that route's answer to use. `started`
// runs once codex is about to be asked.   -> triageAnswer's
export async function addedAnswer(configured, prompt, timeout, started = () => {}) {
  const pick = codexCallLogin({ slug: E.repoSlug() });
  const held = reviewHold(pick);
  if (held) throw new Error(held.why);
  if (pick.runner !== 'codex') throw new Error(`the repo's reviews subscription, ${pick.label}, is not a Codex one`);
  const { model, effort } = codexModel(E.codexReview().finder);
  if (configured.runner === 'codex' && configured.model === model) throw new Error(`the configured model is already ${model}`);
  const route = { runner: 'codex', name: (pick.login ?? pick.sub)?.name ?? 'default', home: codexHome(pick.env), model, effort };
  const { r, evidence } = await runCodex(route, prompt, timeout, { review: true, started });
  const verdict = codexVerdict(r, timeout);
  if (!verdict.ok) throw new Error(verdict.why);
  return attested(route, r, evidence);
}

// A Codex answer, once its session shows it ran on the route's model and effort.
async function attested(route, r, evidence) {
  if (!evidence.log || evidence.ran.model !== route.model || evidence.ran.effort !== route.effort) {
    throw new Error(`the Codex session did not attest to the fixed coding identity (${evidence.ran.model ?? 'unknown model'} at ${evidence.ran.effort ?? 'unknown effort'})`);
  }
  console.error(`[triage] Codex ${route.model} at ${route.effort} on ${route.name}: ${evidence.log}`);
  return { message: r.message, by: { runner: 'codex', login: route.name, model: route.model, effort: route.effort, tokens: tokensOf(evidence.use), usd: await dollarsOf(evidence.path) } };
}
// A session log's dollars, null where they cannot be read: a cost never loses an answer. Imported here, as
// subscription-use.mjs reads every transcript's modules, which a triage on Claude has no use for.
async function dollarsOf(path) {
  try { return (await import('./subscription-use.mjs')).codexSessionUsd(readFileSync(path, 'utf8')).usd; } catch { return null; }
}
const tokensOf = (use) => use && { input: use.uncached, output: use.output, cache_read: use.cacheRead, cache_write: use.cacheWrite };

// One codex call under the read limits, which are checked at each launch. Only the host writes the model's
// final JSON to evidence. Every call asked of codex is a line of the triage log, whatever came of it.
// `review` is a call on the reviews subscription, which need not be the coding one.
async function runCodex(route, prompt, timeout, { review = false, started = () => {} } = {}) {
  // The limits deny the person's own git config, which git refuses to start without reading.
  const env = { ...workerEnv(process.env, route.home), GIT_CONFIG_GLOBAL: '/dev/null' };
  const limits = readLimits(route, env);
  const fault = profileFault(limits, env);
  if (fault) {
    if (fault.said) console.error(fault.said.split('\n').map((l) => `[codex] ${l}`).join('\n'));
    throw Object.assign(routeFault(`triage is held: ${fault.why}`, fault.fix), { noSetting: true });
  }
  const dir = mkdtempSync(join(tmpdir(), 'desk-triage-'));
  const last = join(dir, 'last.json');
  const since = Date.now();
  const stopTouching = keepFresh();
  let r;
  let evidence;
  try {
    const args = execArgs({ sandbox: null, cd: limits.root, model: route.model, effort: route.effort, last, prompt, config: ['approval_policy="never"'] });
    started();
    r = await codexExec({ args, last, env, timeout, review, profile: limits.overrides, program: limits.program });
  } finally {
    stopTouching();
    evidence = reviewCallEvidence({ dir: route.home, wt: limits.root, since, prompt });
    logCall({ call_id: randomUUID(), session_id: evidence.session, runner: route.runner, login: route.name, model: route.model, effort: route.effort, tokens: tokensOf(evidence.use) });
    rmSync(dir, { recursive: true, force: true });
  }
  // Marked line by line: Codex's stderr holds text a ticket can steer, and the log's readers trust a line by how it starts.
  if (r.tail) console.error(r.tail.split('\n').map((l) => `[codex] ${l}`).join('\n'));
  return { r, evidence };
}

async function callOn(route, prompt, timeout) {
  if (route.runner === 'claude') return claudeCall(route, prompt, timeout);
  const { r, evidence } = await runCodex(route, prompt, timeout);
  const verdict = codexVerdict(r, timeout);
  if (!verdict.ok) {
    let until = null;
    const end = outcome(r, { label: route.name, signIn: 'codex login', state: () => 'unknown',
      until: () => (until = codexReading({ dir: route.home }).until), timeout });
    if (end.kind === 'limit') throw limitError(route.name, until);
    if (end.kind === 'held') throw limitError(route.name, Math.ceil(end.until / 1000), 'by a hold after slow starts');
    // A slow start is waited out, and a prompt too long to pass is the ticket's.
    if (r.error && r.error !== SILENT && !/E2BIG/.test(r.error)) throw routeFault(verdict.why);
    // Read from what Codex ended on alone: what it printed before may be the ticket's words.
    const ended = { ...r, tail: String(r.tail ?? '').trim().split('\n').at(-1) };
    if (outcome(ended, { label: route.name, signIn: 'codex login', state: () => 'unknown', until: () => null, timeout }).kind === 'signed-out') {
      throw routeFault('its sign-in is refused', `Sign it in, in a terminal: ${signInCommand(codingSubscription())}`);
    }
    throw new Error(verdict.why);
  }
  return attested(route, r, evidence);
}

async function claudeCall(route, prompt, timeout) {
  const stopTouching = keepFresh();
  try {
    const { message, ran, limit } = await claudeTriageCall(route, prompt, timeout);
    if (limit) throw limitError(route.name, limit.until, limit.why);
    return { message, by: { runner: 'claude', login: route.name, model: ran.model ?? route.model, tokens: ran.tokens, usd: ran.usd } };
  } finally { stopTouching(); }
}

// One call on `route`'s Claude login with `model` in place of its own (triage-lane.mjs). The route's own model
// answers where it fails, so its failure is neither the route's hold nor the triage's usage limit.
//   -> { message, models: the models it reports } | { why }
export async function claudeTry(route, model, prompt, timeout) {
  const stopTouching = keepFresh();
  try {
    if (JSON.stringify(triageRoute()) !== JSON.stringify(route)) return { why: 'the coding route changed during triage' };
    const { message, limit, ran } = await claudeTriageCall({ ...route, model }, prompt, timeout);
    if (limit) return { why: limit.why };
    const { models } = ran;
    return otherModel(models, claudeModel(model)) ? { why: `it ran on ${models.join(', ') || 'a model it did not name'}` } : { message, models };
  } catch (e) { return { why: e.message }; } finally { stopTouching(); logGoesOn(); }
}

// A failed call or route, as triage.sh reads it from the log: a usage limit's line and exit 3, else a FAIL line.
export function sayFailure(e) {
  console.error(e.usageLimit ? `USAGE LIMIT: ${process.env.DESK_TRIAGE_TICKET} ${e.message}` : `FAIL: triage route: ${e.message}`);
  process.exitCode = e.usageLimit ? 3 : 1;
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  resolve(after) {
    const now = triageRoute({ allowFull: after === '--after' });
    console.log(JSON.stringify(now));
    noteRouteResolved(now);
  },
  async call(route, seconds, prompt) { process.stdout.write((await triageAnswer(JSON.parse(route), prompt, Number(seconds))).message); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(SUBCOMMANDS, cmd)) throw new Error('expected resolve or call');
    await SUBCOMMANDS[cmd](...args);
  } catch (e) {
    // An override in the caller's environment is no setting of the repo's.
    if (cmd === 'resolve' && !overridden()) { if (e.usageLimit) noteRouteResolved(); else noteTriageHold(holdFor(e)); }
    sayFailure(e);
  }
}
