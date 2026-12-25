// Triage on a repo whose coding subscription is a Claude login: that login alone, on the family of config
// §3b Worker models' `high` model, so the CLI runs its newest version and Fable is refused. Each call is
// read-only: worker-settings.mjs's triage settings under `dontAsk`, git and file reads alone, no write.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callLogin } from './call-login.mjs';
import { loginOf } from './claude-logins.mjs';
import { claudeModel } from './claude-policy.mjs';
import { groupExec } from './codex-exec.mjs';
import * as E from './desk-env.mjs';
import { checkLogin, claudeAccount, loginEnv, loginUnusable, signInCommand } from './logins.mjs';
import { SEMANTIC_OPENING } from './prompt-openings.mjs';
import { logStream } from './triage-log.mjs';
import { apiRefusal, limitName, usageLimit } from './usage-limit.mjs';
import { readUsage } from './usage-probe.mjs';
import { lastResult } from './worker-cost.mjs';

const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const TOOLS = 'Bash,Read';
const fault = (why, fix) => Object.assign(new Error(why), { fix });

function claudeLogin() {
  const c = callLogin({ fixed: true });
  if (c.refuse) throw new Error(c.refuse);
  return c.login ?? loginOf(process.env.CLAUDE_CONFIG_DIR);
}

function triageModel() {
  let name;
  try { name = E.workerModels().high; } catch (e) { throw fault(e.message, 'Set config §3b Worker models to `default`, or to models a worker may use'); }
  const model = claudeModel(name);
  if (!model) throw fault(`${name} is not a Claude model a worker may use`, 'Set config §3b Worker models to `default`, or to models a worker may use');
  return model;
}

export function claudeTriageRoute() {
  const login = claudeLogin();
  const bad = loginUnusable(login, checkLogin(login));
  if (bad) throw fault(bad.live ? `its folder is signed in to ${bad.live}, not ${login.account}` : 'it is signed out', `Sign it in, in a terminal: ${signInCommand(login)}`);
  return { runner: 'claude', name: login.name, home: login.dir, account: claudeAccount(login).email, model: triageModel() };
}

export const claudeTriageUsage = () => readUsage({ login: claudeLogin() }).seven_day;

// What the call may spend: triage.sh sets each pass's, and the semantic checks have their own.
const budget = (prompt) => (prompt.startsWith(SEMANTIC_OPENING) ? process.env.DESK_TRIAGE_CHECKER_BUDGET_USD || '1' : process.env.DESK_TRIAGE_BUDGET_USD || '2');

// One call on `route` in the current checkout, its stream-json kept in the triage log.
//   -> { message } | { limit: { until, why } } at the login's usage limit; throws on any other failure
export async function claudeTriageCall(route, prompt, timeout) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-triage-'));
  const settings = join(dir, 'settings.json');
  try {
    try { execFileSync(process.execPath, [script('worker-settings.mjs'), 'triage', '--out', settings], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { throw new Error(`triage is held: its read limits could not be written (${String(e.stderr || e.message).trim().split('\n').pop()})`); }
    const r = await groupExec({ bin: process.execPath, out: true, timeout, env: { ...loginEnv(claudeLogin()), FORCE_PROMPT_CACHING_5M: '1' },
      args: [script('claude-policy.mjs'), '-p', prompt, '--setting-sources', '', '--strict-mcp-config', '--tools', TOOLS, '--model', route.model,
        '--settings', settings, '--permission-mode', 'dontAsk', '--add-dir', E.stateDir(), '--add-dir', E.skillsDir(),
        '--max-budget-usd', budget(prompt), '--output-format', 'stream-json', '--verbose'] });
    logStream(r.stdout);
    if (r.tail) console.error(r.tail.split('\n').map((l) => `[claude] ${l}`).join('\n'));
    const result = lastResult(r.stdout);
    if (r.code === 0 && !r.timedOut && result?.is_error !== true && typeof result?.result === 'string' && result.result.trim()) {
      // The model may put a code fence or a sentence round the JSON it was asked for.
      return { message: /\{[\s\S]*\}/.exec(result.result)?.[0] ?? result.result };
    }
    const l = usageLimit(r.stdout).last;
    if (l?.kind === 'limit' && !l.resumed) return { limit: { until: l.resetsAt, why: `at ${limitName(l.type)}` } };
    if (r.error) throw new Error(`could not run claude: ${r.error}`);
    if (r.timedOut) throw new Error(`claude timed out after ${timeout}s`);
    const refused = apiRefusal(r.stdout);
    if (refused) throw new Error(`${refused.why}. That is the login, not a usage limit: sign it in again (${signInCommand(claudeLogin())})`);
    const said = r.tail.trim().split('\n').pop() || result?.subtype || 'no result';
    throw new Error(`claude exited ${r.code} with no answer: ${said}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
