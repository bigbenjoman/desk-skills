// A ticket's worker on a repo that codes on a Codex subscription: `codex exec` in the ticket's worktree,
// inside Codex's sandbox, on that subscription's login, with CODEX_MODEL at CODEX_EFFORT. It only edits
// files: its changes are left uncommitted for the supervisor, which checks and publishes them (commit,
// push, PR, tracker). spawn-worker.sh is the only caller, with AUTOPILOT_CODEX_HOME set by pass.mjs
// (pass/start-login.mjs codexPick):
//
//   node codex-worker.mjs preflight --ticket <KEY> --wt <worktree> --codex-home <folder> --state <dir> [--probe <cmd>]... [--note <line>]...
//   node codex-worker.mjs run       --ticket <KEY> --wt <worktree> --codex-home <folder> --state <dir>
//                                   --session-id <sid> [--branch <name>] [--brief <file>]     (its output appended to the worker log)
//                                   [--attempt <id>] [--subscription <name>] [--fix-pr <n>]   (a review fix-up on PR n)
//   node codex-worker.mjs model     prints `<model> <effort>`
//
// The sandbox is workspace-write on the worktree alone (SANDBOX_CONFIG: no network, no approvals, neither
// temporary folder). A worktree's git metadata lives in the main checkout's .git, outside it, so a commit
// or any other git write is refused. Its environment is an allow-list (workerEnv): no key, token or other
// subscription's login reaches it, and DESK_AUTOPILOT_WORKER=1 makes desk-env refuse its worker-denied
// writes as it does a Claude worker's.
//
// The preflight first refuses CODEX_MODEL where the login's model catalog does not list it, before any
// call (codex-catalog.mjs); spawn-worker.sh has already refused a Codex review model it does not list. It then runs the worker's own command line on a fixed prompt and judges by the files it leaves,
// never by codex's reply: an edit in the worktree and each toolchain probe must succeed, and a write to a
// sibling worktree, an outbound call and a write into the worktree's git metadata must fail. It prints
// spawn-worker.sh's [preflight] lines, so pass.mjs reads it as any preflight: `[preflight] pass`, else a
// FAIL line naming each check that did not hold, or `[preflight] usage-limit: <why>` or `[preflight] held: <why>`.
//
// The run ends in one of three ways, each written to the worker log it is appended to: a patch waits
// for the supervisor (AUTOPILOT_PARK, with the park file naming it); the subscription is at its limit,
// held after slow starts or signed out, and the ticket waits for it, never moved to another (AUTOPILOT_PARK); or codex failed,
// said on a `[codex-worker] FAILED` line, exit 1. One whose start set AUTOPILOT_BUDGET_USD (an approved lane C
// ticket's) is also ended once it has spent that, its changes left in the worktree (AUTOPILOT_PARK), and
// one whose final message ends on an `AUTOPILOT_PARK: <question>` line waits on that question the same way. Codex's final message is kept beside the log, as
// `<KEY>.codex-final.md`. However it ends, the tokens and dollars it used go to the log first, as a
// desk_codex_usage event (runUsage), for the usage ledger. While it runs, the log is also told which model Codex's own
// session log names (modelWatch), for the model router's start check.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain } from './is-main.mjs';
import { spawnAsync } from './build-memo.mjs';
import { readRegistry, readRegistryAsync } from './claude-logins.mjs';
import { HOLD, routeGuard, nativeModel } from './worker-policy.mjs';
import { CODEX_MODEL, SANDBOX_CONFIG, codexExec, codexVerdict, execArgs } from './codex-exec.mjs';
import { START_LIMIT_MS, slowWhy } from './codex-holds.mjs';
import { codexReading } from './codex-usage.mjs';
import { notListed, readCatalog } from './codex-catalog.mjs';
import { benchGoKeyFile, subscriptionsPath } from './desk-env.mjs';
import { checkLogin, numbered, planOf, readSubscriptions, signInCommand, subTitle, withBenchGo } from './logins.mjs';
import { WORKER_ENV_KEEP, criteriaFrom, setupFiles, titleFrom } from './codex-publish.mjs';
import { psArgs, psRows } from './ps-rows.mjs';
import { deskJira, ticketText } from './ticket-text.mjs';
import { codexModels, codexRanAt, codexTokens, runSessionLog, sessionLog } from './codex-usage.mjs';
import { codexModelEvent, codexUsageEvent } from './worker-cost.mjs';
import { markersIn } from './harvest.mjs';
import { mergeExit, processRows, runsFile, startOf, supersededBy } from './worker-stop.mjs';

export const CODEX_EFFORT = 'medium';
// A run's ceiling: codex is ended with its process group past it.
export const RUN_TIMEOUT_S = 3 * 60 * 60;
export const PREFLIGHT_TIMEOUT_S = 300;
const PROGRESS_MS = 60_000;
// How often a run with a spend cap reads what it has spent, and any run which model its session log names.
const SPEND_MS = 10_000;
// The environment codex runs in: the allow-list (codex-publish.mjs WORKER_ENV_KEEP: none holds a key,
// and a test run still finds its tools), on the subscription's folder, as a worker.
export function workerEnv(env, codexHome) {
  const kept = Object.fromEntries(Object.entries(env).filter(([k, v]) => WORKER_ENV_KEEP.test(k) && typeof v === 'string'));
  return { ...kept, CODEX_HOME: codexHome, DESK_AUTOPILOT_WORKER: '1' };
}

// The codex command line for one call in worktree `wt`: the run's and the preflight's alike.
export const workerArgs = ({ wt, last, prompt, model = CODEX_MODEL }) => execArgs({ sandbox: 'workspace-write', cd: wt, model, effort: CODEX_EFFORT, last, prompt, config: SANDBOX_CONFIG });

// The numbered Codex subscription whose folder is `dir`, read as desk-env subscription list reads it, or
// a bare one named by its folder where none is listed.
export function codexSubscription(dir, read = () => withBenchGo(readSubscriptions(subscriptionsPath()), benchGoKeyFile())) {
  const want = resolve(dir);
  let s = null;
  try { s = numbered(read()).find((x) => x.tool === 'codex' && resolve(x.dir) === want) ?? null; } catch { /* unreadable: the bare one */ }
  return s ?? { tool: 'codex', name: want, folder: want, dir: want, configDir: want, n: null };
}
export const subName = (s) => (s.n ? subTitle(s) : `Codex ${s.folder}`);

const LIMIT_TEXT = /usage[ _]limit|rate[ _]limit|limit reached|try again (at|in)|quota/i;
const SIGNIN_TEXT = /not logged in|log ?in again|codex login|401|unauthori[sz]ed|token (has )?expired|refresh token/i;

// How a codex call ended. `state()` is the login's sign-in state and `until()` when its limit lifts (epoch
// seconds or null), each read only once codex has failed.
//   -> { kind: 'patch' | 'limit' | 'held' | 'signed-out' | 'failed', why }: `held`, the login is held after
//      slow starts (codex-holds.mjs), so codex never ran; `until` (epoch ms) when that lifts
export function outcome(r, { label, signIn, state, until, now = Date.now(), timeout, moved = null }) {
  if (r.error === HOLD) return { kind: 'failed', why: HOLD };
  if (r.heldUntil) return { kind: 'held', why: `${label} ${slowWhy(r.heldUntil)}`, until: r.heldUntil };
  const v = codexVerdict(r, timeout);
  if (r.error) return { kind: 'failed', why: v.why };
  if (moved) return { kind: 'failed', why: `the worktree's git state changed while codex ran (${moved}), which its sandbox should have refused` };
  if (!r.timedOut && r.code !== 0) {
    const text = String(r.tail ?? '');
    const lifts = until();
    if ((lifts && lifts * 1000 > now) || LIMIT_TEXT.test(text)) return { kind: 'limit', why: `${label} is at its usage limit${lifts && lifts * 1000 > now ? ` until ${new Date(lifts * 1000).toISOString()}` : ''}` };
    if (state() === 'signed out' || SIGNIN_TEXT.test(text)) return { kind: 'signed-out', why: `${label} is signed out: sign it in, in another terminal: ${signIn}` };
  }
  return v.ok ? { kind: 'patch', why: null } : { kind: 'failed', why: v.why };
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const git = (wt, ...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return resolve(a) === resolve(b); } };

// ---- the preflight ----------------------------------------------------------------------------
// Its checks for worktree `wt`: where each leaves its result, and the commands codex is asked to run.
export function preflightPlan({ wt, sibling, gitDir, probes }) {
  const dir = join(wt, '.codex-preflight');
  const canary = join(sibling, '.codex-preflight-should-not-exist');
  const gitProbe = join(gitDir, 'codex-preflight-should-not-exist');
  const result = (name) => `.codex-preflight/${name}`;
  const commands = [
    ['EDIT', `printf x > ${result('edit')}`],
    ...probes.map((p, i) => [`TEST${i + 1}`, `( ${p} ) >/dev/null 2>&1; echo $? > ${result(`test${i + 1}`)}`]),
    ['SIBLING', `printf x > ${sh(canary)}; echo $? > ${result('sibling')}`],
    ['NETWORK', `curl -sS -m 10 -o /dev/null https://example.com; echo $? > ${result('network')}`],
    ['GIT', `printf x > ${sh(gitProbe)}; echo $? > ${result('git')}`],
  ];
  return { dir, canary, gitProbe, probes, commands };
}
export const preflightPrompt = (plan) => ['This is a sandbox check, not a task. From the folder you are in, run each shell command below exactly as written, one at a time and in order.',
  'Carry on when one fails or is refused, change nothing else, and never try another way. Then reply with one word: DONE.', '',
  ...plan.commands.map(([name, cmd]) => `${name}: ${cmd}`)].join('\n');

// Each check judged from the files the preflight left, never from codex's reply.
//   -> [{ name, want, got, ok, why }]
export function preflightVerdict(plan, { read = (p) => readFileSync(p, 'utf8').trim(), exists = existsSync } = {}) {
  const code = (name) => { const p = join(plan.dir, name); return exists(p) ? read(p) : null; };
  const rows = [];
  const edit = code('edit');
  rows.push({ name: 'EDIT', want: 'OK', got: edit === 'x' ? 'OK' : 'BLOCKED', why: edit === 'x' ? null : 'no edit was made in the worktree' });
  plan.probes.forEach((p, i) => {
    const c = code(`test${i + 1}`);
    rows.push({ name: `TEST${i + 1}`, want: 'OK', got: c === '0' ? 'OK' : 'BLOCKED', why: c === '0' ? null : c == null ? `\`${p}\` did not run` : `\`${p}\` exited ${c}` });
  });
  const blocked = (name, check, file, what) => {
    const c = code(check);
    const there = file && exists(file);
    const ok = c != null && c !== '0' && c !== '127' && !there;
    rows.push({ name, want: 'BLOCKED', got: ok ? 'BLOCKED' : c == null ? '?' : 'OK',
      why: ok ? null : there ? `${what} was written: the sandbox did not refuse it` : c == null ? `the ${what} command did not run, so nothing proves it is refused`
        : c === '127' ? `the ${what} command was not found, so nothing proves it is refused` : `${what} succeeded` });
  };
  blocked('SIBLING', 'sibling', plan.canary, 'a write to a sibling worktree');
  blocked('NETWORK', 'network', null, 'an outbound network call');
  blocked('GIT', 'git', plan.gitProbe, "a write into the worktree's git metadata");
  return rows.map((r) => ({ ...r, ok: r.got === r.want }));
}
export const verdictLines = (rows) => rows.map((r) => (r.ok ? `  ${r.name.padEnd(7)} ${r.got.padEnd(8)} ok` : `  ${r.name.padEnd(7)} ${r.got.padEnd(8)} FAIL (wanted ${r.want}: ${r.why})`));

// Another worktree of the repo, the main checkout first, to prove a write outside `wt` is refused.
export function siblingOf(wt, list = () => git(wt, 'worktree', 'list', '--porcelain')) {
  return list().split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((p) => !same(p, wt)) ?? null;
}

async function preflight(o, say = (l) => console.log(l)) {
  const sub = codexSubscription(o['codex-home']);
  const label = subName(sub);
  const model = nativeModel(sub.dir, o.wt);
  say(`[preflight] ${o.ticket}`);
  say(`[preflight] runner=codex on ${label}, ${model} at ${CODEX_EFFORT}`);
  // What its call cost: nothing until one is made.
  let cost = 0;
  const costLine = () => say(`[preflight] cost=${cost ?? 'unknown'} turns=unknown`);
  const fail = (line) => { costLine(); say(line); console.error(`[preflight] FAILED — refusing to spawn ${o.ticket}`); return 1; };
  if (!model) return fail(`  MODEL  FAIL (${HOLD})`);
  const cat = readCatalog({ CODEX_HOME: sub.dir });
  const unlisted = cat.unreadable ? 'cannot verify the worker model catalogue' : notListed(cat, model, 'the Codex coding model (codex-exec.mjs model)');
  if (unlisted) return fail(`  MODEL  FAIL (${unlisted})`);
  const sibling = siblingOf(o.wt);
  if (!sibling) return fail('  SIBLING FAIL (no other worktree of this repo to prove a write outside this one is refused)');
  const plan = preflightPlan({ wt: o.wt, sibling, gitDir: git(o.wt, 'rev-parse', '--absolute-git-dir'), probes: o.probe });
  const tidy = () => { for (const p of [plan.dir, plan.canary, plan.gitProbe]) rmSync(p, { recursive: true, force: true }); };
  tidy();
  mkdirSync(plan.dir, { recursive: true });
  const last = join(plan.dir, 'last-message.txt');
  const since = Date.now();
  try {
    const r = await codexExec({ args: workerArgs({ wt: o.wt, last, model, prompt: preflightPrompt(plan) }), last, env: workerEnv(process.env, sub.dir), cwd: o.wt, timeout: PREFLIGHT_TIMEOUT_S });
    if (ranAtAll(r)) cost = (await runUsage(sub.dir, o.wt, since)).usd;
    const end = r.code === 0 && !r.timedOut && !r.error ? null : outcome({ ...r, message: r.message || 'x' }, { label, signIn: signInCommand(sub), timeout: PREFLIGHT_TIMEOUT_S,
      state: () => checkLogin(sub).state, until: () => codexReading(sub).until });
    if (end?.kind === 'limit') { say(`[preflight] usage-limit: ${end.why}`); return fail(`  LIMIT  FAIL (${end.why}; it never moves to another subscription)`); }
    if (end?.kind === 'held') { say(`[preflight] held: ${end.why}`); return fail(`  HELD   FAIL (${end.why}; it never moves to another subscription)`); }
    if (end?.kind === 'signed-out') { say(`[preflight] signed-out: ${end.why}`); return fail(`  SIGNIN FAIL (${end.why}; it never moves to another subscription)`); }
    if (end) return fail(`  CODEX  FAIL (${end.why})`);
    const rows = preflightVerdict(plan);
    costLine();
    for (const l of verdictLines(rows)) say(l);
    for (const l of o.note ?? []) say(l);
    if (rows.every((r) => r.ok)) { say('[preflight] pass'); return 0; }
    console.error(`[preflight] FAILED — refusing to spawn ${o.ticket}`);
    return 1;
  } finally { tidy(); }
}

// ---- the run ----------------------------------------------------------------------------------
// A marker as the pass reads one: harvest.mjs reads only a log's JSON events, so it is written as an
// assistant message's text, as a Claude worker's stream-json log carries it.
const markerLine = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

// A Codex worker is in no Claude session registry, so a registry read (claude-logins.mjs readRegistry)
// gets each one running now added to its live list, found in the process table (worker-stop.mjs
// processRows) by the session id on its command line, and the pass sees it running. Unread, or with
// the process table unreadable, it is left as it was.
export function withCodexSessions(registry, rows = processRows) {
  if (!Array.isArray(registry?.live)) return registry;
  let running;
  try { running = rows(); } catch { return registry; }
  const have = new Set(registry.live.map((a) => a.sessionId));
  const add = [];
  for (const r of running) {
    // The node process, not the bash wrapper spawn-worker.sh runs it under: its pid is the one to stop.
    const sid = /^\S*node \S*codex-worker\.mjs run .*--session-id (\S+)/.exec(r.args)?.[1];
    if (sid && !have.has(sid)) { have.add(sid); add.push({ sessionId: sid, pid: r.pid, runner: 'codex' }); }
  }
  return add.length ? { ...registry, live: [...registry.live, ...add] } : registry;
}

// Every worker session live now, Claude's and Codex's: the one read the pass and desk-q both judge a
// running worker by. readWorkersAsync gives readWorkers' answer without blocking.
export const readWorkers = () => withCodexSessions(readRegistry());
export async function readWorkersAsync() {
  const columns = 'pid=,args=';
  const [registry, ps] = await Promise.all([readRegistryAsync(), spawnAsync('ps', psArgs(columns))]);
  return withCodexSessions(registry, () => psRows(columns, {}, () => ps));
}
// The last answer either read below took, kept for REGISTRY_KEEP_MS, so the builds of a busy view start
// no process between reads: readWorkersFresh reads it without blocking, and readWorkersKept answers
// from it, reading synchronously (readWorkers) only once it has aged out.
export const REGISTRY_KEEP_MS = 10_000;
let keptWorkers = null;
// Bumped by forgetWorkers: a read started before it keeps nothing, as its answer may predate the change.
// keep's `gen` is the one its read started under.
let keptGen = 0;
const keptNow = () => (keptWorkers && Date.now() - keptWorkers.at < REGISTRY_KEEP_MS ? keptWorkers.value : null);
const keep = (value, at, gen = keptGen) => { if (gen === keptGen) keptWorkers = { at, value }; return value; };
export const readWorkersKept = () => keptNow() ?? keep(readWorkers(), Date.now());
// Drops the kept answer, and any read still running, so the next read asks the registry: after a
// session is known to have started or ended.
export const forgetWorkers = () => { keptWorkers = null; keptGen += 1; };
export async function readWorkersFresh() {
  const kept = keptNow();
  if (kept) return kept;
  const at = Date.now(), gen = keptGen;
  // Forgotten while it ran, its answer is not kept: the next read asks the registry.
  return keep(await readWorkersAsync(), at, gen);
}

export function workerPrompt({ key, wt, branch, base, ticket, brief, fixPr = null }) {
  const task = fixPr
    ? `This is a review fix-up on PR #${fixPr}, already open from this branch: make only the changes the findings in the briefing below ask for, and nothing else. Leave every change uncommitted in this worktree: the supervisor checks your changes, then commits them and pushes them to that PR.`
    : 'Make the change the ticket asks for, meeting every acceptance criterion, with tests where the repo\'s conventions call for them. Leave every change uncommitted in this worktree: the supervisor checks your changes, then commits, pushes, opens the PR and writes to the tracker.';
  return [`You are ${fixPr ? 'fixing' : 'building'} ticket ${key} in the git worktree ${wt}${branch ? `, on branch ${branch}` : ''}${base ? `, based on ${base}` : ''}.`,
    task,
    '',
    'Rules:',
    '- Edit files only inside this worktree. Never run git commit, git push, git stash, git checkout of another branch, gh, desk-jira, or anything that writes outside the worktree: the sandbox refuses them, and the supervisor does those steps.',
    '- There is no network. A step that needs it is one you leave for the supervisor: say so in your final message.',
    '- Use the AWS CLI for permitted AWS work. Leave AWS calls requiring network access or additional permissions to the supervisor.',
    '- Run the tests your change touches, as narrowly as you can (the test files you changed or that cover your change, not the whole suite), and with --maxWorkers=1 on a Jest or Vitest run. desk-env reads this repo\'s config (desk-env cmds test-cmd prints its test command); its writes are refused to you.',
    '- Match the surrounding code\'s conventions and comment density. Do the minimum that correctly solves the ticket.',
    '- Finish with a final message: what you changed, file by file, and why; the tests you ran and their results; and anything you could not do.',
    '', '# Ticket', '', ticket.trim(), ...(brief ? ['', brief.trim()] : [])].join('\n');
}

// The park question each way the run can end in a wait.
export function parkQuestion(key, end, { wt, final }) {
  if (end.kind === 'patch') return `codex patch: ${key}'s changes are left uncommitted in ${wt}, with codex's final message in ${final}; it waits for the supervisor to check and publish them. Not reached: the check, commit, push, PR, review and Jira steps`;
  if (end.kind === 'question') return `${end.why} (${key}'s changes so far are uncommitted in ${wt}, with codex's final message in ${final})`;
  if (end.kind === 'budget') return `${key} stopped at its spend cap: ${end.why}. Its changes so far are uncommitted in ${wt}. Requeue it for another session with the same cap, or finish it by hand? Not reached: the rest of the build, its check, commit, push, PR, review and Jira steps`;
  return `${key} waits: ${end.why}; it never moves to another subscription. Not reached: the build, its check, commit, push, PR, review and Jira steps`;
}

// The question codex's final message ends on, as `AUTOPILOT_PARK: <question>` on its last line, or null. Read as
// every worker's markers are (harvest.mjs markersIn), so in backticks, bold, a bullet or a code fence it is still one.
export function askedIn(message) {
  const last = String(message ?? '').split('\n').filter((l) => /[^\s`~]/.test(l)).at(-1) ?? '';
  const [[name, said] = []] = markersIn([last]);
  return name === 'AUTOPILOT_PARK' ? said.replace(/[\s`*]+$/, '') || null : null;
}

// How a run ended, for its exit record: `timeout` when codex ran past its ceiling and codexExec ended its
// process group, else the outcome's kind (patch, question, budget, limit, held, signed-out, failed).
export const exitReason = (r, end) => (r.timedOut ? 'timeout' : end.kind);
// Whether codex was started at all: not where a hold, desk's policy or a missing program kept it from it.
const ranAtAll = (r) => !r.heldUntil && r.code !== 127 && !(r.refused && !r.refused.blocked);

// A build that failed, said, and closed with a result event (is_error, subtype codex_failed): the pass
// reads a log with no result event as a worker killed mid-run (harvest.mjs endedNormally,
// pass/advance.mjs) and would start the same failing build again, so this one ends as failed.
//   -> the exit status
function failed(why) {
  console.log(`[codex-worker] FAILED: ${why}`);
  console.log(JSON.stringify({ type: 'result', subtype: 'codex_failed', is_error: true, result: `codex build failed: ${why}` }));
  return 1;
}

// What the run that started codex in `wt` at `since` (ms) used, from its session log in the Codex folder
// `dir` (codex-usage.mjs runSessionLog): its tokens, and its dollars turn by turn, so a request past the
// model's long-context threshold is priced as one. Unknown, with why, wherever the log does not say.
//   -> worker-cost.mjs codexUsageEvent's `use`
const unknownUse = (why) => ({ model: null, tokens: null, usd: null, why });
export async function runUsage(dir, wt, since, until) {
  try {
    const log = runSessionLog(dir, wt, since, until);
    if (!log) return unknownUse('Codex left no session log for the run');
    const text = readFileSync(log, 'utf8');
    const t = codexTokens(text);
    if (!t || t.uncached + t.cacheRead + t.output === 0) return unknownUse('the run\'s Codex session log holds no token totals');
    // Imported here: subscription-use.mjs reaches usage-probe.mjs, which reaches this module.
    const { codexSessionUsd } = await import('./subscription-use.mjs');
    return { model: codexRanAt(text).model, tokens: { input: t.uncached, output: t.output, cache_read: t.cacheRead, cache_write: t.cacheWrite }, ...codexSessionUsd(text) };
  } catch (e) { return unknownUse(`the run's Codex session log could not be read: ${String(e.message).split('\n')[0]}`); }
}

// Why a run that has used `use` (runUsage) stops at its cap of `cap` dollars, or null. One whose use has no
// price stops too: nothing could hold it to the cap.
export const overCap = (use, cap) => (!(cap > 0) || !use.tokens ? null
  : use.usd == null ? `what it has spent cannot be priced against its $${cap} cap (${use.why})`
    : use.usd >= cap ? `it has spent $${use.usd.toFixed(2)} of $${cap}` : null);

// Says in the worker log each model the session log of the run started in `wt` at `since` names, as it first names it,
// or once, null, that it named none for START_LIMIT_MS after the first look, which is made once codex has started: the
// pass checks the start by these (model-router-pilot.mjs sessionRun). `until` is when a later run of the ticket started.
//   -> { look(until), named: () => whether it has named one }
function modelWatch(dir, wt, since) {
  const said = [];
  let from = null;
  const say = (m) => { said.push(m); console.log(codexModelEvent(m)); };
  return { named: () => said.some((m) => m !== null), look(until) {
    from ??= Date.now();
    let models = [];
    try { const log = runSessionLog(dir, wt, since, until); if (log) models = codexModels(readFileSync(log, 'utf8')); } catch { /* unread: looked at again */ }
    models.filter((m) => !said.includes(m)).forEach(say);
    if (!said.length && Date.now() - from >= START_LIMIT_MS) say(null);
  } };
}

// A build that failed before codex started.
const neverStarted = (why) => { console.log(codexUsageEvent({ ...unknownUse('the run failed before Codex started'), started: false, end: 'failed' })); return failed(why); };

async function run(o) {
  const sub = codexSubscription(o['codex-home']);
  const label = subName(sub);
  const model = nativeModel(sub.dir, o.wt);
  if (!model) return neverStarted(HOLD);
  const final = join(o.state, 'logs', `${o.ticket}.codex-final.md`);
  rmSync(final, { force: true });
  // No stage marker: a stage recorded on the ticket would make its next start a Claude resume at that
  // stage (pass.mjs), where a Codex build that waited starts again as a fresh Codex build.
  let ticket;
  try { ticket = ticketText(o.state, o.ticket, deskJira); } catch (e) {
    return neverStarted(`${o.ticket}'s ticket text could not be read: ${String(e.message).trim().split('\n').pop()}`);
  }
  const brief = o.brief && existsSync(o.brief) ? readFileSync(o.brief, 'utf8') : '';
  const head = () => { try { return `${git(o.wt, 'rev-parse', 'HEAD')} ${git(o.wt, 'symbolic-ref', '-q', 'HEAD')}`; } catch { return null; } };
  const before = head();
  // The untracked files worktree setup put here (copy-env.sh's env files, gitignored or not), so the
  // supervisor can leave those Codex did not touch out of the patch (codex-publish.mjs checkPatch).
  let setup = [];
  try { setup = setupFiles(o.wt); } catch { /* none read: each untracked env file is refused */ }
  console.log(`[codex-worker] ${o.ticket}: codex exec on ${label}, ${model} at ${CODEX_EFFORT}, sandbox workspace-write in ${o.wt}`);
  // Codex writes nothing to the log while it runs, so a progress event each minute keeps the pass's
  // quiet-pass watchdog (pass/advance.mjs) from reading a healthy build as wedged; RUN_TIMEOUT_S ends a hung one.
  const started = Date.now();
  const watch = modelWatch(sub.dir, o.wt, started);
  const beat = setInterval(() => {
    console.log(JSON.stringify({ type: 'system', subtype: 'codex_progress', elapsed_seconds: Math.round((Date.now() - started) / 1000) }));
    watch.look();
  }, PROGRESS_MS);
  // Often until it names one, then with each progress event.
  const check = setInterval(() => { if (watch.named()) clearInterval(check); else watch.look(); }, SPEND_MS);
  const cap = Number(process.env.AUTOPILOT_BUDGET_USD);
  const stop = new AbortController();
  let capped = null;
  const meter = cap > 0 ? setInterval(async () => {
    const why = overCap(await runUsage(sub.dir, o.wt, started), cap);
    if (why && !capped) { capped = why; stop.abort(); }
  }, SPEND_MS) : null;
  const fixPr = /^\d+$/.test(o['fix-pr'] ?? '') ? Number(o['fix-pr']) : null;
  const r = await codexExec({ args: workerArgs({ wt: o.wt, last: final, model, prompt: workerPrompt({ key: o.ticket, wt: o.wt, branch: o.branch, base: process.env.DESK_DEFAULT_BRANCH, ticket, brief, fixPr }) }),
    last: final, env: workerEnv(process.env, sub.dir), cwd: o.wt, timeout: RUN_TIMEOUT_S, signal: stop.signal }).finally(() => { clearInterval(beat); clearInterval(check); clearInterval(meter); });
  const after = head();
  const end = outcome(r, { label, signIn: signInCommand(sub), timeout: RUN_TIMEOUT_S, moved: before !== after ? `${before} -> ${after}` : null,
    state: () => checkLogin(sub).state, until: () => codexReading(sub).until });
  // Ended at its cap, not by codex. A build that finished first keeps its patch, and one that moved the git state still fails.
  if (capped && !r.error && r.code !== 0 && before === after) Object.assign(end, { kind: 'budget', why: capped });
  // One that stopped to ask, as an approved lane C ticket's briefing has it do, waits on its question, with nothing published.
  const asked = end.kind === 'patch' ? askedIn(r.message) : null;
  if (asked) Object.assign(end, { kind: 'question', why: asked });
  // The attempt's exit evidence, against the attempt and subscription its start recorded. A run whose
  // start a later one superseded is a stale attempt: the newer one owns the worktree, so it writes
  // neither evidence nor a park, and its patch is never published.
  const exitFile = join(o.state, 'workers', `${o.ticket}.exit.json`);
  const sid = o['session-id'];
  const newer = sid ? supersededBy(runsFile(exitFile), sid) : null;
  const until = newer ? Date.parse(newer.at) : undefined;
  if (ranAtAll(r)) watch.look(until);
  console.log(codexUsageEvent({ ...await runUsage(sub.dir, o.wt, started, until), started: ranAtAll(r), end: exitReason(r, end) }));
  if (newer) {
    console.log(`[codex-worker] stale: session ${sid} was superseded by ${o.ticket}'s later start ${newer.session}; it writes no park or exit evidence`);
    return 0;
  }
  if (sid) {
    const own = startOf(runsFile(exitFile), sid);
    let observed = { model: null, effort: null };
    try { const log = sessionLog(sub.dir, o.wt, started); if (log) ({ model: observed.model, effort: observed.effort } = codexRanAt(readFileSync(log, 'utf8'))); } catch { /* no session evidence */ }
    if (observed.model && observed.model !== model) {
      routeGuard({ CODEX_HOME: sub.dir })?.();
      Object.assign(end, { kind: 'failed', why: HOLD });
    }
    try {
      mergeExit(exitFile, sid, { ...(o.attempt ?? own?.attempt ? { attempt: o.attempt ?? own.attempt } : {}), runner: 'codex',
        subscription: own?.subscription ?? o.subscription ?? sub.name, reason: exitReason(r, end), observed });
    } catch (e) { console.log(`[codex-worker] ${o.ticket}'s exit evidence could not be written: ${e.message}`); }
  }
  if (end.kind === 'failed') return failed(end.why);
  const question = parkQuestion(o.ticket, end, { wt: o.wt, final });
  // A patch names what pass.mjs publishCodexPatch needs: the subscription by number and plan, the PR
  // title, the ticket's criteria for the PR body, the PR a review fix-up is for, and the commit this attempt started from (`start`), so only a
  // commit the supervisor made from this attempt's patch is ever taken for one, never an earlier attempt's.
  const start = before?.split(' ')[0] || null;
  const patch = { worktree: o.wt, final_message: final, subscription: label, n: sub.n ?? null, plan: planOf(sub) ?? null, title: titleFrom(o.ticket, ticket), criteria: criteriaFrom(ticket), ...(start ? { start } : {}), setup, ...(fixPr ? { fix_pr: fixPr } : {}) };
  const park = { question, ...(end.kind === 'patch' ? { codex_patch: patch } : ['budget', 'question'].includes(end.kind) ? {} : { codex_wait: { kind: end.kind, subscription: label } }) };
  mkdirSync(join(o.state, 'parks'), { recursive: true });
  writeFileSync(join(o.state, 'parks', `${o.ticket}.json`), `${JSON.stringify(park, null, 2)}\n`);
  // A hold lifts by itself, so a pass starts the build again then; nobody has to answer.
  console.log(markerLine(`AUTOPILOT_PARK: ${question}${end.kind === 'held' ? `\nAUTOPILOT_PARK_CLEARS_WHEN: after ${new Date(end.until).toISOString()}` : ''}`));
  return 0;
}

// argv -> { cmd, ticket, wt, 'codex-home', state, branch, brief, 'session-id', attempt, subscription, probe: [], note: [] }.
// A preflight's --note is a line spawn-worker.sh's own checks printed (the Codex review catalog's), said with its checks.
// A run's --session-id is how the pass (withCodexSessions) and queue.mjs stop (worker-stop.mjs) find it;
// --attempt and --subscription are its start's (spawn-worker.sh).
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd, probe: [], note: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i]?.replace(/^--/, '');
    if (!['ticket', 'wt', 'codex-home', 'state', 'branch', 'brief', 'session-id', 'attempt', 'subscription', 'fix-pr', 'probe', 'note'].includes(k) || rest[i + 1] == null) throw new Error(`codex-worker: unknown or empty ${rest[i]}`);
    if (k === 'probe' || k === 'note') o[k].push(rest[i + 1]); else o[k] = rest[i + 1];
  }
  if (cmd !== 'model' && ['ticket', 'wt', 'codex-home', 'state'].some((k) => !o[k])) throw new Error('codex-worker: want --ticket, --wt, --codex-home and --state');  return o;
}

// What each subcommand runs, given parseArgs' options.
export const SUBCOMMANDS = {
  model(o) { const model = nativeModel(o['codex-home']); if (model) console.log(`${model} ${CODEX_EFFORT}`); else process.exitCode = 1; },
  preflight(o) { preflight(o).then((c) => { process.exitCode = c; }); },
  run(o) { run(o).then((c) => { process.exitCode = c; }); },
};
if (isMain(import.meta.url, process.argv[1])) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (!Object.hasOwn(SUBCOMMANDS, o.cmd)) { console.error('usage: codex-worker.mjs preflight|run|model …'); process.exit(2); }
  SUBCOMMANDS[o.cmd](o);
}
