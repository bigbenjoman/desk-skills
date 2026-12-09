// One `codex exec` call, run the way every desk caller runs it: stdin closed, so it never waits on a
// terminal; its final message read from its --output-last-message file, never from the progress it
// prints; the model and effort on the command line, so ~/.codex/config.toml's own never apply; and at
// the timeout, ended with its whole process group (SIGTERM, then SIGKILL after KILL_GRACE_MS).
//
// desk-codex.mjs (the review's read-only calls) and bench-arm3.mjs (the bench's implementation runs)
// both call codexExec. A synchronous caller runs this file instead, with the call as JSON on stdin:
//   node codex-exec.mjs   < {"args": [...], "last": "<file>", "cwd": "<dir>", "timeout": <seconds>}
// and reads one JSON line back: {"code", "timedOut", "message", "tail", "error"}.
//
// A review's finder or refuter call with the codex lever off runs this file's review form, the one
// form a worker may run, since its codex arguments are fixed here and never read from the caller:
//   node codex-exec.mjs review [--cd <dir>] <prompt>
// `codex exec --sandbox read-only --skip-git-repo-check`, at ~/.codex/config.toml's model and effort,
// ended at config §3b Codex review's timeout. Stdout is codex's final message alone. Exit: codex's own,
// 124 timed out (`codex-exec: timed out after <n>s` on stderr: the review records the seat as died,
// "timed out"), 127 codex did not start, 1 no final message, 2 usage. After the call it says the model
// codex's session log names and `codex-exec: allowance <the Codex folder's weekly reading>` on stderr,
// and logs both in the state directory as desk-codex.mjs does.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globToRegExp } from './gate.mjs';

export const KILL_GRACE_MS = 5000;
// The model desk codes on with Codex: the bench's implementation runs and a Codex coding worker.
export const CODEX_MODEL = 'gpt-6.1-sol';
// A coding run's workspace-write sandbox, the command line's `-c` overrides: only the workspace is
// writable, with no network, no approval asked, and neither temporary folder codex adds by default.
export const SANDBOX_CONFIG = Object.freeze(['sandbox_workspace_write.network_access=false',
  'sandbox_workspace_write.exclude_tmpdir_env_var=true', 'sandbox_workspace_write.exclude_slash_tmp=true', 'approval_policy="never"']);
const EXIT_FOR = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

// A coding run's codexExec result -> { ok, why }: the bench's and a Codex worker's one reading of it.
export function codexVerdict({ code, timedOut, message, tail, error }, timeout) {
  if (error) return { ok: false, why: `could not run codex: ${error}` };
  if (timedOut) return { ok: false, why: `timed out after ${timeout}s` };
  if (code !== 0) return { ok: false, why: `codex exited ${code}: ${String(tail ?? '').trim().split('\n').slice(-3).join(' | ') || 'no error text'}` };
  if (!String(message ?? '').trim()) return { ok: false, why: 'codex wrote no final message' };
  return { ok: true, why: null };
}

// The exec arguments. `config` items are extra `-c key=value` overrides, after the effort. With no
// model, neither model nor effort is passed, so ~/.codex/config.toml's apply.
export function execArgs({ sandbox, cd = null, model = null, effort, last, prompt, config = [] }) {
  return ['exec', '--sandbox', sandbox, '--skip-git-repo-check', ...(cd ? ['--cd', cd] : []),
    ...(model ? ['-m', model, '-c', `model_reasoning_effort="${effort}"`] : []), ...config.flatMap((c) => ['-c', c]),
    '--output-last-message', last, '--', prompt];
}

// Runs codex with `args` (whose --output-last-message is `last`).
//   -> Promise<{ code, timedOut, message, tail, error }>: `tail` is the end of codex's stderr, `error`
//      why it did not start (code 127), else null.
export async function codexExec({ args, last, env = process.env, cwd = undefined, timeout }) {
  const r = await groupExec({ bin: 'codex', args, env, cwd, timeout });
  let message = '';
  if (!r.error) try { message = readFileSync(last, 'utf8'); } catch { /* no final message */ }
  return { code: r.code, timedOut: r.timedOut, message, tail: r.tail, error: r.error };
}

// Runs `bin` with `args` in its own process group, stdin closed, ended with the group at the timeout.
// With `out`, its stdout is collected and returned as `stdout`; otherwise it is dropped.
//   -> Promise<{ code, timedOut, stdout, tail, error }>
export function groupExec({ bin, args, env = process.env, cwd = undefined, timeout, out = false }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', out ? 'pipe' : 'ignore', 'pipe'], detached: true, env, cwd });
    let tail = '';
    let stdout = '';
    child.stderr.on('data', (d) => { tail = (tail + d).slice(-4000); });
    if (out) child.stdout.on('data', (d) => { stdout += d; });
    const group = (sig) => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; group('SIGTERM'); setTimeout(() => group('SIGKILL'), KILL_GRACE_MS).unref(); }, timeout * 1000);
    const handlers = Object.keys(EXIT_FOR).map((sig) => [sig, () => { group('SIGKILL'); process.exit(128 + EXIT_FOR[sig]); }]);
    for (const [sig, h] of handlers) process.on(sig, h);
    let settled = false;
    const settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [sig, h] of handlers) process.off(sig, h);
      resolve(r);
    };
    child.on('error', (e) => settle({ code: 127, timedOut: false, stdout: '', tail, error: e.message }));
    child.on('close', (code, signal) => {
      // The command itself has closed, but a descendant that ignored the SIGTERM would outlive the
      // grace timer, which is unref'd: end the group now.
      if (timedOut) group('SIGKILL');
      settle({ code: code ?? (signal ? 128 : 1), timedOut, stdout, tail, error: null });
    });
  });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

// A review call's `[--cd <dir>] <prompt>`, for this file's review form and desk-codex's roles: a --cd
// that is not a directory exits 2, and anything but one non-empty prompt runs `usage`. With `base`,
// `--base <ref>` is taken too, before the prompt; with `prompt` false, no prompt is.
export function cdAndPrompt(rest, say, usage, { base: takesBase = false, prompt: takesPrompt = true } = {}) {
  let cd = null, base = null;
  for (;;) {
    if (rest[0] === '--cd' && cd == null) {
      cd = rest[1];
      try { if (!cd || !statSync(cd).isDirectory()) throw new Error(); } catch { say(`--cd ${cd ?? ''} is not a directory`); process.exit(2); }
    } else if (takesBase && rest[0] === '--base' && base == null) {
      base = rest[1];
      if (!base || base.startsWith('-')) { say(`--base ${base ?? ''} is not a git ref`); process.exit(2); }
    } else break;
    rest = rest.slice(2);
  }
  if (!takesPrompt) { if (rest.length) usage(); return { cd, base }; }
  if (rest.length !== 1 || !rest[0].trim()) usage();
  return { cd, base, prompt: rest[0] };
}

// The files a diff from `base`'s merge base to HEAD touches, read in `cd` (else the current
// directory), a rename's old path and new path both. Throws when git fails.
export function diffFiles(base, cd = null) {
  return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`], { cwd: cd ?? undefined, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    .split('\0').filter(Boolean);
}

// The codex finder's run for a diff touching `files`: config §3b Codex review's `risky` effort where
// one of them matches a §3b Codex risky paths glob, else the finder's own.
//   -> { model, effort, risky }: `risky` the first file that matched, else null
export function finderRun(review, globs, files) {
  const res = globs.map(globToRegExp);
  const risky = files.find((f) => res.some((re) => re.test(f))) ?? null;
  return { model: review.finder.model, effort: risky ? review.risky : review.finder.effort, risky };
}

// One read-only review call, its final message read from a scratch file removed afterwards. With no
// model, ~/.codex/config.toml's model and effort apply. -> codexExec's result.
export async function readOnlyCall({ prompt, cd = null, model = null, effort, env, timeout }) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-review-'));
  const last = join(dir, 'last-message.txt');
  try { return await codexExec({ args: execArgs({ sandbox: 'read-only', cd, model, effort, last, prompt }), last, env, timeout }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

// The tools a review call on claude has: it reads the checkout, and runs and writes nothing.
export const CLAUDE_REVIEW_TOOLS = 'Read,Grep,Glob';
// One read-only review call's claude arguments: print mode, its answer as one JSON result, the
// read-only tools alone, no settings or MCP servers from any folder, and no session kept. With no
// effort, none is passed (an OpenCode Go model takes none). `deny`: permission rules loaded as the
// call's only settings, which keep the reviewer from reading a credential (desk-codex.mjs).
export function claudeArgs({ prompt, model = null, effort = null, deny = [] }) {
  return ['-p', '--output-format', 'json', '--tools', CLAUDE_REVIEW_TOOLS, '--allowedTools', CLAUDE_REVIEW_TOOLS,
    '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
    ...(deny.length ? ['--settings', JSON.stringify({ permissions: { deny } })] : []),
    ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), '--', prompt];
}

// One read-only review call on claude, in `cd`: on a Claude login (its environment, `env`), or, with
// `go` ({ keyFile, model }), through worker-endpoint.mjs on that OpenCode Go subscription's key and
// model (claude is given the model after its `opencode-go/`, as a Go worker is), its spend on that
// subscription's ledger lines. `message` is the result's text; `limit` is true where the account
// answered HTTP 429, and `refused` names why worker-endpoint or its proxy started nothing.
//   -> Promise<{ code, timedOut, message, tail, error, limit, refused }>
const ENDPOINT = fileURLToPath(new URL('./worker-endpoint.mjs', import.meta.url));
const REFUSED = /(?:worker-endpoint: )?(refusing to start [^\n]*|could not start the endpoint proxy[^\n]*|could not run [^\n]*)/;
export async function claudeReviewCall({ prompt, cd = null, model = null, effort = null, deny = [], env = process.env, timeout, go = null, bin = 'claude', node = process.execPath }) {
  const dir = go ? mkdtempSync(join(tmpdir(), 'review-go-')) : null;
  const args = claudeArgs({ prompt, model: go ? go.model.slice(go.model.indexOf('/') + 1) : model, effort: go ? null : effort, deny });
  const call = go
    ? { bin: node, args: [ENDPOINT, 'run', '--ticket', 'review', '--session', randomUUID(), '--model', go.model, '--config-dir', join(dir, 'config'), '--key-file', go.keyFile, '--', bin, ...args] }
    : { bin, args };
  try {
    const r = await groupExec({ ...call, env, cwd: cd ?? undefined, timeout, out: true });
    const refused = go && r.code !== 0 ? REFUSED.exec(r.tail)?.[1] ?? null : null;
    let j = null;
    try { j = JSON.parse(r.stdout.trim().split('\n').at(-1)); } catch { /* not a result */ }
    const failed = j?.is_error === true;
    return { code: r.code === 0 && failed ? 1 : r.code, timedOut: r.timedOut, message: failed ? '' : String(j?.result ?? ''),
      tail: failed ? `${r.tail}\n${String(j.result ?? '')}` : r.tail, error: r.error, limit: j?.api_error_status === 429, refused };
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

// A review call's outcome, as a CLI reports it: the final message on stdout, why it failed on stderr
// (`label` after each reason), and the exit code: 127 not started, 124 timed out, codex's own, 1 an
// answer `refuse` turns down (by default an empty one). Sets process.exitCode, never process.exit: a
// pipe write on macOS is asynchronous, and exiting at once would cut a long final message short.
//   -> whether codex answered
export function reportCall({ code, timedOut, message, tail, error }, { say, timeout, label = '', refuse = (m) => (m.trim() ? null : 'with no final message'), tool = 'codex' }) {
  const at = label ? ` (${label})` : '';
  if (error) { say(`${tool} did not start: ${error}`); process.exitCode = 127; return false; }
  if (timedOut) { say(`timed out after ${timeout}s${at}`); process.exitCode = 124; return false; }
  if (message) process.stdout.write(message.endsWith('\n') ? message : `${message}\n`);
  if (code !== 0) { say(`${tool} exited ${code}${at}: ${tail.trim().split('\n').slice(-5).join(' | ') || 'no error text'}`); process.exitCode = code; return false; }
  const why = refuse(message);
  if (why) { say(`${tool} answered ${why}${at}`); process.exitCode = 1; return false; }
  process.exitCode = 0;
  return true;
}

// The review form: a read-only call whose arguments only this file sets.
async function review(rest) {
  const say = (m) => process.stderr.write(`codex-exec: ${m}\n`);
  const { cd, prompt } = cdAndPrompt(rest, say, () => { say('usage: codex-exec.mjs review [--cd <dir>] <prompt>'); process.exit(2); });
  let timeout, E;
  try { E = await import('./desk-env.mjs'); timeout = E.codexReview().timeout; } catch (e) { say(e.message); process.exit(2); }
  const since = Date.now();
  const r = await readOnlyCall({ prompt, cd, timeout });
  const answered = reportCall(r, { say, timeout });
  if (!r.error) await logAllowance({ E, say, cd, since, answered });
}

// After a review call on codex's own model, the model its session log names and the weekly allowance of
// the Codex folder it ran on: said on stderr and logged as desk-codex logs its calls (codex-usage.mjs
// logReviewCall), so every review that ran a Codex seat has the reading, with the lever off too.
async function logAllowance({ E, say, cd, since, answered }) {
  const U = await import('./codex-usage.mjs');
  const wt = cd ?? process.cwd();
  const dir = U.codexHome();
  const { ran, allowance } = U.reviewCallEvidence({ dir, wt, since });
  if (ran.model) say(`ran ${ran.model}${ran.effort ? ` at ${ran.effort}` : ''}`);
  say(`allowance ${U.allowanceWords(allowance)}`);
  let state = null, slug = null;
  try { state = E.stateDir(); slug = E.repoSlug(); } catch { /* unlogged: stderr still says it */ }
  let head = null;
  try { head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not a checkout */ }
  if (state) U.logReviewCall(state, { at: new Date().toISOString(), slug, role: 'review', checkout: wt, head, login: null, dir, subscription: null,
    want: null, want_effort: null, ran: ran.model, ran_effort: ran.effort, answered, mismatch: false, allowance });
}

if (isMain && process.argv[2] === 'review') review(process.argv.slice(3));
else if (isMain) {
  let call;
  try {
    call = JSON.parse(readFileSync(0, 'utf8'));
    if (!Array.isArray(call.args) || typeof call.last !== 'string' || !(Number(call.timeout) > 0)) throw new Error('want {"args": [...], "last": "<file>", "timeout": <seconds>}');
  } catch (e) {
    console.error(`codex-exec: ${e.message}`);
    process.exit(2);
  }
  codexExec({ ...call, timeout: Number(call.timeout) }).then((r) => { process.stdout.write(`${JSON.stringify(r)}\n`); });
}
