// Admission follows the coding pin. Only the fixed native Codex coding route is qualified for
// read-only triage; other harnesses wait for qualification.
import { readFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { checkLogin, readSubscriptions, repoSubscription } from './logins.mjs';
import { catalogPath } from './codex-catalog.mjs';
import { CODEX_MODEL, codexExec, codexVerdict, execArgs } from './codex-exec.mjs';
import { CODEX_EFFORT, outcome, workerEnv } from './codex-worker.mjs';
import { codexReading, reviewCallEvidence } from './codex-usage.mjs';
import { resetText } from './usage-limit.mjs';

function codingSubscription() {
  const subs = readSubscriptions(E.subscriptionsPath());
  if (subs.errors.length) throw new Error('the coding subscriptions could not be read');
  const picked = E.thisRepoSubscription({ repoSubscription }, subs);
  const sub = picked.codex;
  if (!sub || picked.off || sub.source === 'default') throw new Error('the coding subscription has no approved fixed triage model');
  return sub;
}

// Pacing is a local reading only; an unresolved route is refused by triage after its code rules.
export function triageUsage() {
  try { return codexReading(codingSubscription()).claude.seven_day; } catch { return null; }
}

function limitError(name, until) {
  return Object.assign(new Error(`triage stopped at the usage limit on login ${name}${until && until * 1000 > Date.now() ? `, which resets at ${resetText(until)}` : ''}`), { usageLimit: true });
}

export function triageRoute({ allowFull = false } = {}) {
  const sub = codingSubscription();
  const env = workerEnv(process.env, sub.dir);
  const catalog = JSON.parse(readFileSync(catalogPath(env), 'utf8'));
  const matches = catalog.models?.filter((m) => m.slug === CODEX_MODEL) ?? [];
  if (matches.length !== 1 || (matches[0].visibility && matches[0].visibility !== 'list') ||
      matches[0].restricted === true || (matches[0].model && matches[0].model !== CODEX_MODEL) ||
      (matches[0].upgrade?.model && matches[0].upgrade.model !== CODEX_MODEL)) {
    throw new Error(`the fixed coding model ${CODEX_MODEL} is missing, substituted or restricted in this subscription's catalog`);
  }
  const login = checkLogin(sub, { env });
  if (login.state !== 'signed in' || !login.email || (sub.account && login.email.toLowerCase() !== sub.account)) {
    throw new Error('the coding subscription is not signed in to its account');
  }
  if (!allowFull) {
    const until = codexReading(sub).until;
    if (until && until * 1000 > Date.now()) throw limitError(sub.name, until);
  }
  return { runner: 'codex', name: sub.name, home: sub.dir, account: login.email, model: CODEX_MODEL, effort: CODEX_EFFORT };
}

// Recheck the same route at each launch. Only the host writes the model's final JSON to evidence.
export async function triageCall(route, prompt, timeout) {
  if (JSON.stringify(triageRoute()) !== JSON.stringify(route)) throw new Error('the coding route changed during triage');
  const dir = mkdtempSync(join(tmpdir(), 'desk-triage-'));
  const last = join(dir, 'last.json');
  try {
    const args = execArgs({ sandbox: 'read-only', model: route.model, effort: route.effort, last,
      prompt, config: ['approval_policy="never"', 'model_provider="openai"', 'forced_login_method="chatgpt"',
        'features.multi_agent=false', 'mcp_servers={}', 'web_search="disabled"'] });
    args.splice(1, 0, '--ignore-user-config', '--no-subagents', '--disable', 'multi_agent_v2',
      '--disable', 'hooks', '--disable', 'plugins', '--disable', 'skill_mcp_dependency_install');
    const since = Date.now();
    const r = await codexExec({ args, last, env: workerEnv(process.env, route.home), timeout });
    if (r.tail) console.error(r.tail);
    const verdict = codexVerdict(r, timeout);
    if (!verdict.ok) {
      let until = null;
      const end = outcome(r, { label: route.name, signIn: 'codex login', state: () => 'unknown',
        until: () => (until = codexReading({ dir: route.home }).until), timeout });
      if (end.kind === 'limit') throw limitError(route.name, until);
      throw new Error(verdict.why);
    }
    const evidence = reviewCallEvidence({ dir: route.home, wt: process.cwd(), since, prompt });
    if (!evidence.log || evidence.ran.model !== route.model || evidence.ran.effort !== route.effort) {
      throw new Error(`the Codex session did not attest to the fixed coding identity (${evidence.ran.model ?? 'unknown model'} at ${evidence.ran.effort ?? 'unknown effort'})`);
    }
    console.error(`[triage] Codex ${route.model} at ${route.effort} on ${route.name}: ${evidence.log}`);
    return r.message;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const [cmd, route, seconds, prompt] = process.argv.slice(2);
    if (cmd === 'resolve') console.log(JSON.stringify(triageRoute({ allowFull: route === '--after' })));
    else if (cmd === 'call') process.stdout.write(await triageCall(JSON.parse(route), prompt, Number(seconds)));
    else throw new Error('expected resolve or call');
  } catch (e) {
    console.error(e.usageLimit ? `USAGE LIMIT: ${process.env.DESK_TRIAGE_TICKET} ${e.message}` : `FAIL: triage route: ${e.message}`);
    process.exitCode = e.usageLimit ? 3 : 1;
  }
}
