// Triage on a repo whose coding subscription is a Claude login: that login alone, on the family of config
// §3b Worker models' `high` model, so the CLI runs its newest version and Fable is refused. Each call is
// read-only: triage-tool-check.mjs decides every tool call, under worker-settings.mjs's triage settings,
// and nothing is asked of the model unless a check of it holds first.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callLogin } from './call-login.mjs';
import { loginOf } from './claude-logins.mjs';
import { asText, claudeModel } from './claude-policy.mjs';
import { groupExec } from './codex-exec.mjs';
import * as E from './desk-env.mjs';
import { envFileRels } from './desk-lines.mjs';
import { checkLogin, claudeAccount, loginEnv, loginUnusable, signInCommand } from './logins.mjs';
import { SEMANTIC_OPENING } from './prompt-openings.mjs';
import { routeFault } from './triage-hold.mjs';
import { logStream } from './triage-log.mjs';
import { apiRefusal, limitName, usageLimit } from './usage-limit.mjs';
import { readUsage } from './usage-probe.mjs';
import { lastResult, logTokenUse, tokenRecord } from './worker-cost.mjs';

const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const TOOLS = 'Bash,Read';

function claudeLogin() {
  const c = callLogin({ fixed: true });
  if (c.refuse) throw new Error(c.refuse);
  return c.login ?? loginOf(process.env.CLAUDE_CONFIG_DIR);
}

function triageModel() {
  let name;
  try { name = E.workerModels().high; } catch (e) { throw routeFault(e.message, 'Set config §3b Worker models to `default`, or to models a worker may use'); }
  const model = claudeModel(name);
  if (!model) throw routeFault(`${name} is not a Claude model a worker may use`, 'Set config §3b Worker models to `default`, or to models a worker may use');
  return model;
}

export function claudeTriageRoute() {
  const login = claudeLogin();
  const bad = loginUnusable(login, checkLogin(login));
  if (bad) throw routeFault(bad.live ? `its folder is signed in to ${bad.live}, not ${login.account}` : 'it is signed out', `Sign it in, in a terminal: ${signInCommand(login)}`);
  return { runner: 'claude', name: login.name, home: login.dir, account: claudeAccount(login).email, model: triageModel() };
}

export const claudeTriageUsage = () => readUsage({ login: claudeLogin() }).seven_day;

const RULES = 'Bash runs one plain git command at a time: show, log, grep, diff, ls-tree, for-each-ref, rev-parse or merge-base, each option written in full, patterns and formats in single quotes, with no pipe, redirect or other program. Use --max-count to shorten a log. Name a revision as a branch, a tag or a commit, put -- before any path, and print one file with git show <revision>:<path>. Read opens a file git tracks. A refusal says why: change the command to fit. In the prompt each @ has a space put after it: read "@ name" as "@name", and write it so.';

// What triage-tool-check.mjs allows a call in this checkout: the code git tracks, the triage records, the
// design snapshots and the routing rules.
function toolPolicy() {
  const state = E.stateDir();
  const envFiles = E.configValues('env-files') ?? [];
  const folders = [...new Set([state, E.repoStateOf(state)])].flatMap((s) => [join(s, 'triage'), join(s, 'designs')])
    .concat(join(E.skillsDir(), 'desk-ticket')).filter((d) => existsSync(d)).map((d) => realpathSync.native(d));
  const root = realpathSync.native(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  return { root, folders: [...new Set(folders)], envFiles: E.isNone(envFiles) ? [] : envFileRels(envFiles) };
}

// Git reads no config but the checkout's own, starts no program it names, and fetches nothing.
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false',
  GIT_PAGER: 'cat', PAGER: 'cat', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
const callEnv = () => ({ ...Object.fromEntries(Object.entries(loginEnv(claudeLogin())).filter(([k]) => !k.startsWith('GIT_'))), ...GIT_ENV, FORCE_PROMPT_CACHING_5M: '1' });

// Why the hook in `settings` would not hold a call, or null: it is run as Claude Code runs it, on a read it
// allows and on calls it refuses.
function checkFault(settings, root, env) {
  const { command } = JSON.parse(readFileSync(settings, 'utf8')).hooks.PreToolUse[0].hooks[0];
  const ends = (tool_name, tool_input) => {
    const r = spawnSync('/bin/sh', ['-c', command], { cwd: root, env, encoding: 'utf8', input: JSON.stringify({ tool_name, tool_input }), timeout: 30_000 });
    let said = null;
    try { said = JSON.parse(r.stdout).hookSpecificOutput.permissionDecision; } catch { /* nothing allowed */ }
    return r.status === 0 && said === 'allow' ? 'allowed' : r.status === 2 ? 'refused' : 'broken';
  };
  const wrong = [['Bash', { command: 'git rev-parse HEAD' }, 'allowed'], ['Bash', { command: 'ls' }, 'refused'],
    ['Read', { file_path: join(root, '.env') }, 'refused'], ['Write', { file_path: join(root, 'x') }, 'refused']].find(([tool, input, want]) => ends(tool, input) !== want);
  return wrong ? `the check on what it may read does not hold (triage-tool-check.mjs, on ${wrong[0]})` : null;
}

// What the call may spend: triage.sh sets each pass's, and the semantic checks have their own.
const budget = (prompt) => (prompt.startsWith(SEMANTIC_OPENING) ? process.env.DESK_TRIAGE_CHECKER_BUDGET_USD || '1' : process.env.DESK_TRIAGE_BUDGET_USD || '2');

// One call on `route` in the current checkout, its stream-json kept in the triage log.
//   -> { message, ran: { model, models, tokens, usd } } | { limit: { until, why } } at the login's usage limit; throws on any
//      other failure. `models` is every model it reports, `model` the one that used the most tokens.
export async function claudeTriageCall(route, prompt, timeout) {
  if (!claudeModel(route.model)) throw new Error(`${route.model} is not a Claude model triage may use`);
  const dir = mkdtempSync(join(tmpdir(), 'desk-triage-'));
  const settings = join(dir, 'settings.json');
  try {
    const env = callEnv();
    let broken;
    try {
      const policy = join(dir, 'policy.json');
      const allowed = toolPolicy();
      writeFileSync(policy, JSON.stringify(allowed));
      execFileSync(process.execPath, [script('worker-settings.mjs'), 'triage', '--policy', policy, '--out', settings], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      broken = checkFault(settings, allowed.root, env);
    } catch (e) { broken = `its read limits could not be written (${String(e.stderr || e.message).trim().split('\n').pop().replaceAll(dir, '')})`; }
    if (broken) throw routeFault(`triage is held: ${broken}`, 'Install desk again (/desk-update)');
    const r = await groupExec({ bin: process.execPath, out: true, timeout, env,
      args: [script('claude-policy.mjs'), '-p', asText(prompt), '--no-mentions', '--setting-sources', '', '--strict-mcp-config', '--tools', TOOLS, '--model', route.model,
        '--settings', settings, '--permission-mode', 'dontAsk', '--append-system-prompt', RULES,
        '--max-budget-usd', budget(prompt), '--output-format', 'stream-json', '--verbose'] });
    logStream(r.stdout);
    if (r.tail) console.error(r.tail.split('\n').map((l) => `[claude] ${l}`).join('\n'));
    const result = lastResult(r.stdout);
    if (r.code === 0 && !r.timedOut && result?.is_error !== true && typeof result?.result === 'string' && result.result.trim()) {
      // The model may put a code fence or a sentence round the JSON it was asked for.
      const { model, why, ...tokens } = tokenRecord([logTokenUse(JSON.stringify(result))]);
      return { message: /\{[\s\S]*\}/.exec(result.result)?.[0] ?? result.result,
        ran: { model, models: Object.keys(result.modelUsage ?? {}), tokens: why ? null : tokens, usd: result.total_cost_usd ?? null } };
    }
    const l = usageLimit(r.stdout).last;
    if (l?.kind === 'limit' && !l.resumed) return { limit: { until: l.resetsAt, why: `at ${limitName(l.type)}` } };
    // A prompt too long to pass is the ticket's.
    if (r.error) throw /E2BIG/.test(r.error) ? new Error(`could not run claude: ${r.error}`) : routeFault(`could not run claude: ${r.error}`);
    const unstarted = !r.stdout.trim() && /^spawn claude (?!E2BIG)\w+$/.exec(r.tail.trim().split('\n').pop());
    if (unstarted) throw routeFault(`could not run claude: ${unstarted[0]}`, 'Install Claude Code again');
    if (r.timedOut) throw new Error(`claude timed out after ${timeout}s`);
    const refused = apiRefusal(r.stdout);
    if (refused) {
      throw routeFault(`${refused.status ? `the Claude API refused the login with HTTP ${refused.status}` : refused.why}. That is the login, not a usage limit`, `Sign it in, in a terminal: ${signInCommand(claudeLogin())}`);
    }
    const said = r.tail.trim().split('\n').pop() || result?.subtype || 'no result';
    throw new Error(`claude exited ${r.code} with no answer: ${said}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
