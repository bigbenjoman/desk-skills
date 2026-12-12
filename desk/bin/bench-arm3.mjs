// Arm 3: every frozen task on four implementers, scored the same way: Codex Sol at medium and at high
// effort, Opus at medium, and Sonnet at the CLI's default effort.
//
//   node bench-arm3.mjs --tasks <file.json> --max-budget-usd <usd> [--total-budget-usd <usd>]
//                       [--out <dir>] [--timeout <seconds>] [--seed <n>] [--fable]
//
// --fable adds a fifth side on Fable. It is refused before any run unless every Claude account desk
// signs in with reads usage credits off (bench-credits.mjs), checked again before each Fable run. A
// Fable run whose log records a request using overage is ended, and no further Fable run starts.
//
// The Claude sides run as every bench arm does (bench.mjs). A Codex side runs through codex-exec.mjs,
// as desk-codex's calls do: stdin closed, its final message captured to last-message.txt in the run's
// folder, ended with its process group at --timeout, and the model and effort on the command line. A
// caller's Codex arm with `system` text has it at the head of the prompt, kept as system.md. Its
// sandbox is workspace-write with the task's throwaway checkout as the workspace, no network, and
// neither /tmp nor $TMPDIR writable, so it can write only inside that checkout. It runs on the Codex
// login bench.mjs's quota guard reads before and after it, whose weekly rise is its quota points, in a
// home of its own that hides the person's skills and user-level instructions (isolateHome), as
// `--setting-sources ''` does for a Claude side.
// Its tokens come from its own session log (the rollout under that login's sessions folder whose
// session_meta names the checkout), copied to codex-session.jsonl. Any tool call the sandbox refused is
// listed in result.json's `refusals`; the run is still scored on its hidden tests. A Codex side whose
// model that login's catalog does not list (codex-catalog.mjs) is stopped before any call, naming the
// model and the models the login offers, and the other sides run.
import { readFileSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { armEnv, keepSystem, parseArgs as benchArgs, printBench, promptFor, runBench, runClaude } from './bench.mjs';
import { CODEX_MODEL, SANDBOX_CONFIG, codexVerdict, execArgs, KILL_GRACE_MS } from './codex-exec.mjs';
import { accountFor } from './bench-quota.mjs';
import { cutText } from './cut-text.mjs';
import { usageDir } from './usage-probe.mjs';
import { fableEnv, fableRefusal, usingOverage } from './bench-credits.mjs';
import { codexRanAt, sessionLog } from './codex-usage.mjs';
import { notListed, readCatalog } from './codex-catalog.mjs';

const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
// Only the checkout is writable: no network, and neither temporary folder codex adds by default.
export { CODEX_MODEL, SANDBOX_CONFIG, codexVerdict };

// Where codex, or a command it runs, would find the person's own skills, instructions and hooks: in the
// home folder, and in the Codex login's folder.
const HOME_HIDDEN = Object.freeze(['.agents', '.claude', '.codex']);
const LOGIN_HIDDEN = Object.freeze(['AGENTS.md', 'AGENTS.override.md', 'skills', 'plugins', 'memories', 'hooks.json']);

function linkEntries(from, to, hidden) {
  mkdirSync(to, { recursive: true });
  let names = [];
  try { names = readdirSync(from); } catch { /* no such folder: nothing to link */ }
  for (const n of names) if (!hidden.includes(n)) symlinkSync(join(from, n), join(to, n));
}

// A throwaway home for one Codex run, or bench-blind.mjs's Codex judge: links to everything in the person's home and the Codex login
// folder `loginDir` but the entries hidden above, so the login, its config and the toolchain's caches
// work as usual. Not under the temporary folder, where codex will not put its helpers, nor the run's
// own, which no arm may read.   -> { env, record (for result.json), end }; `end` removes it
export function isolateHome(loginDir, env) {
  const homes = join(usageDir(), 'bench-homes');
  mkdirSync(homes, { recursive: true });
  const home = mkdtempSync(join(homes, 'run-'));
  const codexHome = join(home, '.codex');
  linkEntries(env.HOME || homedir(), home, HOME_HIDDEN);
  // Made where missing, so the run's session log lands in the login's folder.
  mkdirSync(join(loginDir, 'sessions'), { recursive: true });
  linkEntries(loginDir, codexHome, LOGIN_HIDDEN);
  const signIn = () => { try { return readFileSync(join(loginDir, 'auth.json'), 'utf8'); } catch { return null; } };
  const before = signIn();
  return { env: { ...env, HOME: home, CODEX_HOME: codexHome },
    record: { home, codex_home: codexHome, hidden: [...HOME_HIDDEN.map((n) => `~/${n}`), ...LOGIN_HIDDEN.map((n) => `CODEX_HOME/${n}`)] },
    end() {
      try {
        // A refreshed sign-in saved by rename replaces the link: the login must keep it, or
        // its old token is spent, unless the login signed in again itself meanwhile.
        const auth = join(codexHome, 'auth.json');
        if (lstatSync(auth, { throwIfNoEntry: false })?.isFile() && signIn() === before) copyFileSync(auth, join(loginDir, 'auth.json'));
      } finally { rmSync(home, { recursive: true, force: true }); }
    } };
}

export const CODEX_TASK_HEADING = '## Task';

// The prompt a Codex side starts from: an arm's `system` text first, then the task under its own
// heading. It goes at the head of the prompt rather than in a `-c` developer-instructions key, which a
// codex version that does not know the key may ignore while the run goes on without the brief.
export const codexPrompt = (task, arm) => (arm.system ? `${arm.system.trim()}\n\n${CODEX_TASK_HEADING}\n\n${promptFor(task, arm)}` : promptFor(task, arm));

// One Codex side: codex in its sandbox in the checkout, workspace-write unless the arm names its own
// `sandbox` and `config`. An arm's `system` text is kept as the run's system.md, as a Claude side's is.
// -> bench.mjs's runner result.
export function runCodex(task, arm, wt, _settings, opts, dir, { env = armEnv(), now = Date.now } = {}) {
  const last = join(dir, 'last-message.txt');
  keepSystem(arm, dir);
  const call = { args: execArgs({ sandbox: arm.sandbox ?? 'workspace-write', cd: wt, model: arm.model, effort: arm.effort, last, prompt: codexPrompt(task, arm), config: arm.config ?? SANDBOX_CONFIG }),
    last, cwd: wt, timeout: opts.timeout };
  const loginDir = accountFor('codex', env).login.dir;
  const iso = isolateHome(loginDir, env);
  const started = now();
  let r;
  try {
    // The bridge ends codex at the timeout itself; this ceiling only catches a bridge that never returns.
    r = spawnSync(process.execPath, [join(HERE, 'codex-exec.mjs')], { input: JSON.stringify(call), env: iso.env, encoding: 'utf8',
      timeout: (opts.timeout + 60) * 1000 + KILL_GRACE_MS, killSignal: 'SIGTERM' });
  } finally { iso.end(); }
  let res;
  try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { res = { code: r.status ?? 1, timedOut: false, message: '', tail: r.stderr ?? '', error: r.error?.message ?? `codex-exec printed no result: ${(r.stderr || '').trim()}` }; }
  const log = sessionLog(loginDir, wt, started);
  let text = '';
  if (log) { copyFileSync(log, join(dir, 'codex-session.jsonl')); text = readFileSync(log, 'utf8'); }
  const ran = log ? codexRanAt(text) : { model: null, effort: null, why: 'no Codex session log names the run\'s checkout' };
  return { ...codexVerdict(res, opts.timeout), cost: null, tokens: log ? codexTokens(text) : null, attempts: [], ranAt: ran,
    extra: { runner: 'codex', isolation: iso.record, refusals: log ? sandboxRefusals(text) : [], session_log: log } };
}

const events = (text) => String(text).split('\n').flatMap((l) => { try { const e = JSON.parse(l); return e && typeof e === 'object' ? [e] : []; } catch { return []; } });

// The session's tokens by kind from its last token_count event's running total, in the shape the
// Claude runs record: input_tokens includes the cached input, so uncached is the rest.
export function codexTokens(text) {
  let total = null;
  for (const e of events(text)) if (e.payload?.type === 'token_count' && e.payload.info?.total_token_usage) total = e.payload.info.total_token_usage;
  if (!total) return null;
  const n = (v) => Number(v) || 0;
  return { uncached: Math.max(0, n(total.input_tokens) - n(total.cached_input_tokens)), cacheWrite: 0, cacheRead: n(total.cached_input_tokens),
    output: n(total.output_tokens), reasoning: n(total.reasoning_output_tokens) };
}

const REFUSED = /operation not permitted|read-only file system|permission denied|sandbox(ed)? (denied|error|violation)|writing outside of the project|rejected by (user|the) approval/i;
const TOOL_OUT = /_output$|^exec_command_end$|^patch_apply_end$/;
const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);

// Every tool call whose output says the sandbox refused it. -> [{ call, output }], `call` the command or
// patch that was refused where the log names it, `output` the first line saying so.
export function sandboxRefusals(text) {
  const calls = new Map();
  const out = [];
  const seen = new Set();
  for (const e of events(text)) {
    const p = e.payload;
    if (!p || typeof p.type !== 'string') continue;
    if (p.call_id && /call$/.test(p.type)) calls.set(p.call_id, String(p.arguments ?? p.input ?? ''));
    if (!TOOL_OUT.test(p.type)) continue;
    // A shell call's output is often its own JSON ({ output, metadata }) in a string.
    let body = p.output ?? p;
    if (typeof body === 'string' && body.trimStart().startsWith('{')) { try { body = JSON.parse(body); } catch { /* plain text */ } }
    const line = strings(body).flatMap((s) => s.split('\n')).find((l) => REFUSED.test(l));
    if (!line) continue;
    const key = p.call_id ?? `${out.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ call: (calls.get(p.call_id) ?? strings(p.command).join(' ')) || null, output: cutText(line.trim(), 300) });
  }
  return out;
}

// Why a Codex side may not run, before any call: its model is not in the catalog of the Codex login it
// would run on. Null where the catalog lists it or cannot be read.
export function codexRefusal(arm, env) {
  const cat = readCatalog({ CODEX_HOME: accountFor('codex', env).login.dir });
  return cat.unreadable ? null : notListed(cat, arm.model, `bench arm ${arm.name}'s model`);
}

export const ARMS = Object.freeze([
  { name: 'codex-medium', model: CODEX_MODEL, effort: 'medium', runner: runCodex, refuse(env) { return codexRefusal(this, env); } },
  { name: 'codex-high', model: CODEX_MODEL, effort: 'high', runner: runCodex, refuse(env) { return codexRefusal(this, env); } },
  { name: 'opus-medium', model: 'opus', effort: 'medium' },
  { name: 'sonnet', model: 'sonnet', effort: null },
]);

// The Fable side: a Claude run while usage credits read off, watched for a request that uses them.
export function runFable(task, arm, wt, settings, opts, dir, { env = armEnv() } = {}) {
  const refused = fableRefusal({ env });
  if (refused) return { ok: false, why: refused, cost: 0, tokens: null, attempts: [], ranAt: null, stopArm: refused };
  const run = runClaude(task, arm, wt, settings, opts, dir, { command: [process.execPath, join(HERE, 'overage-watch.mjs'), 'claude'], killSignal: 'SIGTERM', env: fableEnv(env) });
  if (!usingOverage(readFileSync(join(dir, 'transcript.jsonl'), 'utf8'))) return run;
  const why = `task ${task.id} on ${accountFor('claude', env).name} recorded a request using overage, so the run was ended`;
  return { ...run, ok: false, why, stopArm: why };
}

export const FABLE_ARM = Object.freeze({ name: 'fable', model: 'claude-fable-5-1', effort: null, runner: runFable, env: fableEnv });

const spec = (a) => `${a.name}=${a.model}${a.effort ? `:${a.effort}` : ''}`;

// argv -> bench.mjs's options with arm 3's sides, Fable among them only with --fable. An --arm of its
// own is refused.
export function parseArgs(argv) {
  if (argv.includes('--arm')) throw new Error(`bench-arm3.mjs sets its own arms: ${ARMS.map(spec).join(', ')}`);
  const fable = argv.includes('--fable');
  const sides = fable ? [...ARMS, FABLE_ARM] : ARMS;
  const o = benchArgs([...argv.filter((a) => a !== '--fable'), ...sides.flatMap((a) => ['--arm', spec(a)])]);
  return { ...o, fable, arms: sides.map((a) => ({ ...a })) };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const refused = opts.fable ? fableRefusal({ env: armEnv() }) : null;
    if (refused) throw new Error(`${refused}. Nothing ran. Without --fable the other four sides run.`);
    printBench(runBench(opts, (m) => console.error(m)));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
