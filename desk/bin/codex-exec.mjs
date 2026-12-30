// One `codex exec` call, run the way every desk caller runs it: stdin closed, so it never waits on a
// terminal; its final message read from its --output-last-message file, never from the progress it
// prints. Only an explicit, approved model can reach the executable. At
// the timeout, ended with its whole process group (SIGTERM, then SIGKILL after KILL_GRACE_MS).
//
// desk-codex.mjs (the review's read-only calls) and bench-arm3.mjs (the bench's implementation runs)
// both call codexExec. A synchronous caller runs this file instead, with the call as JSON on stdin:
//   node codex-exec.mjs   < {"args": [...], "last": "<file>", "cwd": "<dir>", "timeout": <seconds>}
// and reads one JSON line back: {"code", "timedOut", "message", "tail", "error"}.
//
// A review's finder or refuter call with the codex lever off runs this file's review form, the one
// form a worker may run, since its codex arguments are fixed here and never read from the caller:
//   node codex-exec.mjs review [--cd <dir>] [--base <ref>] [--codex-only] <prompt>
// `codex exec --sandbox read-only --skip-git-repo-check`, on the model config §3b Codex review names for the
// finder, or, where the login does not serve it, its stand-in (`codex-exec: model fallback: …` on stderr),
// ended at that row's timeout. Stdout is codex's final message alone.
// On a repo whose reviews subscription is a Claude login or an OpenCode Go one the call runs there and
// nowhere else, as desk-codex's does (claude-reviewer.mjs), and says `codex-exec: vendor <claude|opencode-go>`.
// --base makes it the finder's call there, at the finder's effort with the diff from that ref to Read;
// without it the call runs at the refuter's. On Codex --base changes nothing: codex runs git itself. With
// --codex-only, for a caller whose answer must be Codex's, a Claude or Go reviewer is refused, exit 78.
// Exit: codex's (or claude's) own, 76 the review waits for its Claude or Go subscription, 77 the call ran another
// model than it was asked for, 124 timed out (`codex-exec: timed out after <n>s` on stderr: the review records the seat as died,
// "timed out"), 127 codex did not start, 78 a configuration fault, `codex-exec: config fault: …` (this
// host's codex lacks a flag desk passes, so none ran, or desk's own policy refused the call: `<the policy
// file> refused the Codex call: <why>; arguments: …`), 1 no final message, 2 usage. After a call on Codex it says the model
// codex's session log names and `codex-exec: allowance <the Codex folder's weekly reading>` on stderr,
// and logs both in the state directory (codex-usage.mjs recordReviewCall).
import { fixedExec, FIXED_MODEL, HOLD, isFixedNativeModel, nativeModel, ownSlug, routeGuard } from './worker-policy.mjs';
import { readCatalog, roleModel, unservedModel } from './codex-catalog.mjs';
import { SILENT, START_LIMIT_MS, slowWhy, startReported, startSilent, takeStart } from './codex-holds.mjs';
import { fixedClaude, modelsRan, otherModel, withoutCompeting } from './claude-policy.mjs';
import { noteFallback, noteReviewCall, refusal } from './codex-refusals.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { globToRegExp } from './gate.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { pick } from './subcommands.mjs';
import { apiRefusal } from './usage-limit.mjs';

export const KILL_GRACE_MS = 5000;
// The model desk codes on with Codex: the bench's implementation runs and a Codex coding worker. Each
// checks it against its login's catalog (codex-catalog.mjs) before any call.
export const CODEX_MODEL = FIXED_MODEL;
// A coding run's workspace-write sandbox, the command line's `-c` overrides: only the workspace is
// writable, with no network, no approval asked, and neither temporary folder codex adds by default.
// A Codex patch's pre-push checks run under a permission profile instead (codex-publish.mjs
// checksProfile): `codex sandbox -P` ignores these keys.
export const SANDBOX_WRITE = Object.freeze(['sandbox_workspace_write.network_access=false',
  'sandbox_workspace_write.exclude_tmpdir_env_var=true', 'sandbox_workspace_write.exclude_slash_tmp=true']);
export const SANDBOX_CONFIG = Object.freeze([...SANDBOX_WRITE, 'approval_policy="never"']);
const EXIT_FOR = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

// What a failed CLI ended on, on one line: its last `count` lines, or, where it refused its arguments, all
// of that error, whose `error:` line is above the usage it ends with.
export function errorText(tail, count) {
  const lines = String(tail ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const from = lines.at(-1)?.startsWith('For more information, try ') ? lines.findLastIndex((l) => l.startsWith('error: ')) : -1;
  return lines.slice(from === -1 ? -count : from).join(' | ') || 'no error text';
}

// A coding run's codexExec result -> { ok, why }: the bench's and a Codex worker's one reading of it.
export function codexVerdict({ code, timedOut, message, tail, error }, timeout) {
  if (error) return { ok: false, why: `could not run codex: ${error}` };
  if (timedOut) return { ok: false, why: `timed out after ${timeout}s` };
  if (code !== 0) return { ok: false, why: `codex exited ${code}: ${errorText(tail, 3)}` };
  if (!String(message ?? '').trim()) return { ok: false, why: 'codex wrote no final message' };
  return { ok: true, why: null };
}

// Build the request. fixedExec refuses missing models and unapproved overrides before spawn. With no
// `sandbox`, the call must run under a permission profile (codexExec's `profile`).
export function execArgs({ sandbox, cd = null, model = null, effort, last, prompt, config = [] }) {
  return ['exec', ...(sandbox ? ['--sandbox', sandbox] : []), '--skip-git-repo-check', ...(cd ? ['--cd', cd] : []),
    ...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []), ...config.flatMap((c) => ['-c', c]),
    '--output-last-message', last, '--', prompt];
}

const BLOCKED = { policy: 'codex-holds.mjs', blocked: true, why: 'a call on this login reported another model or provider, so the login is blocked until a person clears it' };
const NOT_CODEX = { policy: 'codex-exec.mjs', why: "the repo's reviews subscription is not a Codex one, and this call is for Codex alone" };

// Runs codex with `args` (whose --output-last-message is `last`).
//   -> Promise<{ code, timedOut, message, tail, error }>: `tail` is the end of codex's stderr, `error`
//      why it did not start (code 127), else null. `profile` is the `-c` items of the permission profile
//      it runs under in place of a sandbox mode (triage-profile.mjs), and `program` the codex file that
//      profile lets start, else the one the PATH finds. A call that reports no model or
//      provider within `startLimit` is ended and fails, and counts towards the login's slow-start hold
//      (codex-holds.mjs). A call refused by that hold also has `heldUntil`, when it lifts (epoch ms):
//      nothing ran, and its caller waits rather than fails. A call desk refused has `refused`, what refused
//      it (codex-refusals.mjs refusal), and, but for that hold, the error HOLD. One
//      desk kept from starting at all has `started` false. Aborting `signal` ends it.
export async function codexExec({ args, last, env = process.env, cwd = undefined, timeout, review = false, profile = null, program = null, startLimit = START_LIMIT_MS, signal = null }) {
  const { args: pinned, refused } = fixedExec(args, env, cwd, review, profile);
  const quarantine = pinned && routeGuard(env);
  if (!quarantine) return { started: false, code: 1,timedOut: false, message: '', tail: '', error: HOLD, refused: refusal(refused ?? BLOCKED, args) };
  const home = env.CODEX_HOME || join(env.HOME, '.codex');
  const until = takeStart(home, { limit: startLimit });
  if (until) {
    const why = `this Codex login ${slowWhy(until)}`;
    return { started: false, code: 1, timedOut: false, message: '', tail: '', error: why, heldUntil: until, refused: refusal({ ...BLOCKED, why }, args) };
  }
  const since = Date.now();
  const r = await groupExec({ bin: 'codex', program, args: pinned, env, cwd, timeout, quarantine, startLimit, signal, reported: () => startReported(home) });
  if (!r.error || r.silent) {
    const { reviewCallEvidence } = await import('./codex-usage.mjs');
    const wt = args.includes('--cd') ? args[args.indexOf('--cd') + 1] : cwd ?? process.cwd();
    const { drift } = reviewCallEvidence({ dir: home, wt, since, prompt: args.at(-1), wantModel: pinned[pinned.indexOf('-m') + 1] });
    if (drift) {
      quarantine('session route mismatch');
      return { code: 77, timedOut: false, message: '', tail: HOLD, error: null };
    }
    if (r.silent) startSilent(home, { slug: ownSlug() });
  }
  let message = '';
  if (!r.error) try { message = readFileSync(last, 'utf8'); } catch { /* no final message */ }
  return { code: r.code, timedOut: r.timedOut, message, tail: r.tail, error: r.error, ...(r.error === HOLD ? { refused: refusal(BLOCKED, args) } : {}) };
}

// Runs `bin` with `args` in its own process group, stdin closed, ended with the group at the timeout or once `signal` aborts.
// `program` is the file to start it from, else the PATH finds `bin`. With `out`, its stdout is collected
// and returned as `stdout`; otherwise it is dropped.
// A codex call reporting another model or provider is ended and quarantined; one reporting neither within
// `startLimit` ms, or by the time it exits 0, is ended as `silent`; `reported` runs once it has reported both.
//   -> Promise<{ code, timedOut, stdout, tail, error, silent }>
export function groupExec({ bin, program = null, args, env = process.env, cwd = undefined, timeout, quarantine = null, startLimit = START_LIMIT_MS, reported = null, out = false, signal = null }) {
  if (bin === 'codex' && !quarantine) throw new Error(HOLD);
  return new Promise((resolve) => {
    const child = spawn(program ?? bin, args, { stdio: ['ignore', out ? 'pipe' : 'ignore', 'pipe'], detached: true, env, cwd });
    let tail = '';
    let stdout = '';
    let provider = false;
    let verified = false;
    let mismatch = false;
    let silent = false;
    let pending = '';
    const reject = (reason) => {
      if (mismatch) return;
      mismatch = true;
      group('SIGKILL');
      quarantine?.(reason);
    };
    const giveUp = () => {
      if (!quarantine || silent || mismatch || (verified && provider)) return;
      silent = true;
      group('SIGKILL');
      setTimeout(cutOff, KILL_GRACE_MS).unref();
    };
    child.stderr.on('data', (d) => {
      tail = (tail + d).slice(-4000);
      // The CLI writes tool results to stderr too. Only startup metadata can
      // attest the route here; later turns are checked in the structured session.
      if (!quarantine || (verified && provider)) return;
      const lines = (pending + d).split('\n');
      pending = lines.pop();
      if (pending.length > 65536) giveUp();
      pending = pending.slice(-65536);
      for (const line of lines) {
        const field = /^\s*(model|provider):\s*(.*?)\s*$/.exec(line);
        if (!field) continue;
        if (field[2] !== (field[1] === 'model' ? args[args.indexOf('-m') + 1] : 'openai')) reject(`startup ${field[1]} mismatch`);
        else if (field[1] === 'model') verified = true;
        else provider = true;
        if (verified && provider) break;
      }
      if (verified && provider && !mismatch && !silent) reported?.();
    });
    if (out) child.stdout.on('data', (d) => { stdout += d; });
    const group = (sig) => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    let timedOut = false;
    // On a busy computer this process may have been held up too: lines already waiting are read first.
    const initTimer = quarantine && setTimeout(() => setImmediate(giveUp), startLimit);
    // What a call ended for its route settles as, whatever it wrote; null for any other call.
    const refused = () => (mismatch ? { code: 1, timedOut, stdout: '', tail: '', error: HOLD }
      : silent ? { code: 1, timedOut, stdout: '', tail: '', error: SILENT, silent } : null);
    // Past the grace the call is over even where a process outside the group still holds its pipes open,
    // which would keep `close` from ever coming.
    const cutOff = () => {
      group('SIGKILL');
      child.stderr.destroy();
      child.stdout?.destroy();
      settle(refused() ?? { code: 137, timedOut, stdout, tail, error: null });
    };
    let ended = false;
    const end = () => { ended = true; group('SIGTERM'); setTimeout(cutOff, KILL_GRACE_MS).unref(); };
    const timer = setTimeout(() => { timedOut = true; end(); }, timeout * 1000);
    signal?.addEventListener('abort', end, { once: true });
    const handlers = Object.keys(EXIT_FOR).map((sig) => [sig, () => { group('SIGKILL'); process.exit(128 + EXIT_FOR[sig]); }]);
    for (const [sig, h] of handlers) process.on(sig, h);
    let settled = false;
    const settle = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', end);
      clearTimeout(initTimer);
      for (const [sig, h] of handlers) process.off(sig, h);
      resolve(r);
    };
    child.on('error', (e) => settle({ code: 127, timedOut: false, stdout: '', tail, error: e.message }));
    child.on('close', (code, signal) => {
      // The command itself has closed, but a descendant that ignored the SIGTERM would outlive the
      // grace timer, which is unref'd: end the group now.
      if (code === 0) giveUp();
      if (refused()) return settle(refused());
      if (ended) group('SIGKILL');
      settle({ code: code ?? (signal ? 128 : 1), timedOut, stdout, tail, error: null });
    });
  });
}

// A review call's `[--cd <dir>] <prompt>`, for this file's review form and desk-codex's roles: a --cd
// that is not a directory exits 2, and anything but one non-empty prompt runs `usage`. With `base`,
// `--base <ref>` is taken too, before the prompt, and with `only`, `--codex-only`; with `prompt` false, no
// prompt is.
export function cdAndPrompt(rest, say, usage, { base: takesBase = false, only: takesOnly = false, prompt: takesPrompt = true } = {}) {
  let cd = null, base = null, codexOnly = false;
  for (;;) {
    if (takesOnly && rest[0] === '--codex-only' && !codexOnly) {
      codexOnly = true;
      rest = rest.slice(1);
      continue;
    }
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
  return { cd, base, codexOnly, prompt: rest[0] };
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
// model the policy holds the call. -> codexExec's result.
export async function readOnlyCall({ prompt, cd = null, model = null, effort, env = process.env, timeout, review = false }) {
  model ??= nativeModel(env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex')), cd ?? process.cwd());
  const dir = mkdtempSync(join(tmpdir(), 'codex-review-'));
  const last = join(dir, 'last-message.txt');
  try { return { ...await codexExec({ args: execArgs({ sandbox: 'read-only', cd, model, effort, last, prompt }), last, env, timeout, review }), model }; }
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
// answered HTTP 429, and `refused` names why nothing started: worker-endpoint or its proxy, or the account
// answering 401 or 403 (usage-limit.mjs apiRefusal). `ran` is the models the call reported; where they are not the one asked for
// (claude-policy.mjs otherModel) the call has failed, code 77, its answer dropped, and `mismatch` says so.
//   -> Promise<{ code, timedOut, message, tail, error, limit, refused, ran, mismatch }>
const ENDPOINT = fileURLToPath(new URL('./worker-endpoint.mjs', import.meta.url));
const REFUSED = /(?:worker-endpoint: )?(refusing to start [^\n]*|could not start the endpoint proxy[^\n]*|could not run [^\n]*)/;
export async function claudeReviewCall({ prompt, cd = null, model = null, effort = null, deny = [], env = process.env, timeout, go = null, bin = 'claude', node = process.execPath }) {
  const dir = go ? mkdtempSync(join(tmpdir(), 'review-go-')) : null;
  const args = claudeArgs({ prompt, model: go ? splitModel(go.model).model : model, effort: go ? null : effort, deny });
  let fixed;
  try { if (!go) fixed = fixedClaude(args, env); }
  catch (e) { return { code: 1, timedOut: false, message: '', tail: '', error: e.message, limit: false, refused: e.message }; }
  const call = go
    ? { bin: node, args: [ENDPOINT, 'run', '--ticket', 'review', '--session', randomUUID(), '--model', go.model, '--config-dir', join(dir, 'config'), '--key-file', go.keyFile, '--', bin, ...args] }
    : { bin, args: fixed.args };
  try {
    const r = await groupExec({ ...call, env: fixed?.env ?? withoutCompeting(env), cwd: cd ?? undefined, timeout, out: true });
    let j = null;
    try { j = JSON.parse(r.stdout.trim().split('\n').at(-1)); } catch { /* not a result */ }
    const status = j?.api_error_status;
    const refused = (go && r.code !== 0 ? REFUSED.exec(r.tail)?.[1] : null) ?? apiRefusal(r.stdout)?.why ?? null;
    const failed = j?.is_error === true;
    const message = failed ? '' : String(j?.result ?? '');
    const ran = modelsRan(j);
    const want = go ? splitModel(go.model).model : fixed.model;
    const answered = r.code === 0 && !r.timedOut && !!message.trim();
    if (otherModel(ran, want, { exact: !!go, answered })) {
      const mismatch = `ran ${ran.join(' and ') || 'a model claude did not report'}, not ${want}`;
      return { code: 77, timedOut: false, message: '', tail: `claude ${mismatch}`, error: null, limit: false, refused: null, ran, mismatch };
    }
    return { code: r.code === 0 && failed ? 1 : r.code, timedOut: r.timedOut, message,
      tail: failed ? `${r.tail}\n${String(j.result ?? '')}` : r.tail, error: r.error, limit: status === 429, refused, ran, mismatch: null };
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
  if (code !== 0) { say(`${tool} exited ${code}${at}: ${errorText(tail, 5)}`); process.exitCode = code; return false; }
  const why = refuse(message);
  if (why) { say(`${tool} answered ${why}${at}`); process.exitCode = 1; return false; }
  process.exitCode = 0;
  return true;
}

// The review form's call on a Claude or Go reviewer, `pick` (codex-login.mjs codexCallLogin's answer): it runs
// there, or the review waits, exit 76.
async function claudeReview(pick, { prompt, cd, base, conf, say }) {
  const { callClaudeReviewer, claudeCallWait, claudeRunAt, sayClaudeModels, sayReviewWait } = await import('./claude-reviewer.mjs');
  const { reviewHold } = await import('./codex-login.mjs');
  const wait = (hold) => { sayReviewWait(pick, hold, say); process.exitCode = 76; };
  const hold = reviewHold(pick);
  if (hold) return wait(hold);
  say(`on subscription ${pick.label}`);
  say(`vendor ${pick.sub.tool}`);
  const { timeout } = conf;
  const { model, effort } = claudeRunAt(pick, base ? conf.finder : conf.refuter);
  const r = await callClaudeReviewer(pick, { prompt, cd, base, finder: !!base, model, effort, timeout, say });
  const why = claudeCallWait(pick, r);
  if (why) return wait({ why });
  // The repo's reviews reach their subscription, so a refusal recorded on an earlier one no longer stands.
  noteReviewCall(null);
  noteFallback(null);
  sayClaudeModels(r, say);
  if (r.mismatch) { process.exitCode = 77; return; }
  reportCall(r, { say, timeout, label: `${model} at ${effort}`, tool: 'claude' });
}

// How a review's call names, in the results file, the model it ran in place of the configured one.
export const recordFallback = (from, to) => `record it in the results file: "codex": {"fallback": ${JSON.stringify({ [from]: to })}}`;

// The review form's call on a Codex login (its environment `env`), at the model config §3b Codex review (`conf`)
// names for the finder. Where the login's catalog does not list that model, or codex answers that it does not
// serve it, the call runs at its stand-in (codex-catalog.mjs roleModel), said through `say` and recorded for
// needs-you. With none to stand in it is made as configured, for the policy or codex to refuse.
//   -> { r: readOnlyCall's result, since: when that call started }
async function servedCall({ conf, recommended, env, say }, call) {
  const named = conf.finder.model;
  const models = readCatalog(env).models ?? [];
  const refused = [];
  const runsAt = () => roleModel({ models }, conf, 'finder', { verified: isFixedNativeModel, recommended, refused }).model;
  let model = runsAt() ?? named;
  for (;;) {
    if (model !== named) say(`model fallback: config §3b Codex review names ${named}, which this Codex login does not serve, so the call runs at ${model}; ${recordFallback(named, model)}`);
    const since = Date.now();
    const r = await readOnlyCall({ ...call, model, env, review: true });
    const unserved = unservedModel(r);
    if (unserved) refused.push(model);
    const next = unserved ? runsAt() : null;
    if (!next) {
      if (!r.refused && !unserved) noteFallback(model === named ? null : { [named]: model }, models.filter(isFixedNativeModel));
      return { r, since };
    }
    model = next;
  }
}

// The review form: a read-only call whose arguments only this file sets.
async function review(rest) {
  const say = (m) => process.stderr.write(`codex-exec: ${m}\n`);
  const { cd, base, codexOnly, prompt } = cdAndPrompt(rest, say, () => { say('usage: codex-exec.mjs review [--cd <dir>] [--base <ref>] [--codex-only] <prompt>'); process.exit(2); }, { base: true, only: true });
  let conf, E;
  try { E = await import('./desk-env.mjs'); conf = E.codexReview();
    if (E.permission('codex-review') === 'no') { say('config §3 codex-review is no'); process.exit(3); } } catch (e) { say(e.message); process.exit(2); }
  const { codexCallLogin } = await import('./codex-login.mjs');
  const pick = codexCallLogin({ slug: E.repoSlug() });
  if (pick.runner === 'claude' && !codexOnly) return claudeReview(pick, { prompt, cd, base, conf, say });
  const { timeout, finder: { model: named } } = conf;
  const { codexCliFault } = await import('./host-eligibility.mjs');
  const cliFault = !pick.dead && pick.runner === 'codex' && codexCliFault({ env: pick.env });
  if (cliFault) { say(`config fault: ${cliFault.why}`); process.exitCode = 78; return; }
  if (pick.dead || pick.wait) {
    say(pick.dead ?? pick.wait.why);
    process.exitCode = 1;
    return;
  }
  if (pick.login) say(`on Codex login ${pick.login.name}`);
  if (pick.label) say(`on subscription ${pick.label}`);
  const { r, since } = pick.runner === 'codex' ? await servedCall({ conf, recommended: E.codexRecommended(), env: pick.env, say }, { prompt, cd, timeout })
    : { r: { refused: refusal(NOT_CODEX, execArgs({ sandbox: 'read-only', cd, model: named, last: '', prompt })) } };
  // A --codex-only call refused for the repo's own choice of reviewer is no fault for needs-you to list.
  if (pick.runner === 'codex') noteReviewCall(r.refused);
  if (r.refused) {
    say(`${r.refused.blocked ? 'codex did not start' : 'config fault'}: ${r.refused.text}`);
    process.exitCode = r.refused.blocked ? 127 : 78;
    return;
  }
  if (!r.error) {
    const U = await import('./codex-usage.mjs');
    const wt = cd ?? process.cwd();
    const answered = r.code === 0 && !r.timedOut && !!r.message.trim();
    const { ran, mismatch, drift } = U.recordReviewCall({ dir: U.codexHome(pick.env), wt, since, prompt, answered, say,
      fields: { role: 'review', checkout: wt, login: pick.login?.name ?? null, subscription: pick.label ?? null, want: r.model, want_effort: null } });
    if (mismatch) {
      routeGuard(pick.env)?.('session route mismatch');
      say(drift?.field === 'provider' ? 'codex session reported a different provider: this call failed' : `codex ran ${drift?.actual ?? ran.model}, not ${r.model}: this call failed`);
      process.exitCode = 77;
      return;
    }
  }
  reportCall(r, { say, timeout });
}

// The call codex-worker.mjs and desk's own callers give as JSON on stdin, its result printed as JSON.
function stdinCall() {
  let call;
  try {
    call = JSON.parse(readFileSync(0, 'utf8'));
    if (!Array.isArray(call.args) || typeof call.last !== 'string' || !(Number(call.timeout) > 0)) throw new Error('want {"args": [...], "last": "<file>", "timeout": <seconds>}');
  } catch (e) {
    console.error(`codex-exec: ${e.message}`);
    process.exit(2);
  }
  codexExec({ ...call, review: false, profile: null, program: null, timeout: Number(call.timeout) }).then((r) => { process.stdout.write(`${JSON.stringify(r)}\n`); });
}
// What each subcommand runs, given its arguments; '' with none named.
export const SUBCOMMANDS = { '': stdinCall, review };
if (isMain(import.meta.url, process.argv[1])) {
  const { run, rest } = pick(SUBCOMMANDS, process.argv.slice(2));
  run(rest);
}
