#!/usr/bin/env node
// What can go on for a ticket while a usage limit holds its coding session: a Codex review of its
// committed head, and the repo's pre-push checks on it. Neither is a coding worker: each reads a snapshot
// of one commit, and nothing it does reaches the ticket's worktree, its branch or its PR.
//
// Config §3b "Independent activity during a hold" (independent-activity): `off`, and unset, does nothing;
// `shadow` says what would start; `on` starts it, one at a time on this computer. pass/independent-run.mjs
// reads the facts and starts this file's `run`; decideActivity is the one rule for what is due.
//
// A run holds a claim (run-claims.mjs, `read_only`) on the ticket's branch at that commit, so nothing merges
// it meanwhile and no second run starts. Its answer is recorded only as the claim ends as done, which
// run-claims.mjs refuses once the branch has moved or the claim has passed to another, and it is read back
// only for that same commit (answerAt). It is never a verdict: Stage 4b's own review takes a Codex answer
// as its codex seat, refutes it and posts the verdict, as with one it ran itself.
//
//   <state>/independent/<KEY>.<activity>.json   the last answer: { v, key, activity, head, claim, at, answer, … }
//   <state>/independent/<KEY>.runs.jsonl        one line per run started: { at, session, activity, head }
//   <state>/independent/<KEY>.<activity>.refused.json   the last one that never started: { at, head, why }
//
//   independent-activity.mjs replay <facts.json>   prints decideActivity's answer for each recorded set of
//                                                  facts, a JSON line each: it reads that file and nothing else
//   independent-activity.mjs run <spec.json>       one run, under its claim (independent-run.mjs starts it)
//   independent-activity.mjs work <spec.json>      the claimed command itself
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { barFile, configValue, deskConfigRoot, deskHome, skillsDir } from './desk-env.mjs';
import { checksBox } from './pass/codex-checks.mjs';
import { execGit } from './remote-git.mjs';
import { branchHead, factsFor, finish, readClaims, release, reserve, run as runClaimed, tokenOf } from './run-claims.mjs';
import { parseFindings } from './seat-answer.mjs';
import { endProcs } from './worker-stop.mjs';

export const ACTIVITIES = Object.freeze(['review', 'checks']);
// Runs started for one commit before it waits for the coding session: a run that gives no answer is tried once more.
const MAX_TRIES = 2;
// How long one that was refused before it started waits, so what else is due is started meanwhile.
const REFUSED_MS = 30 * 60_000;
// How long one check waits for the test lock, and how long it has with that wait.
const LOCK_WAIT_S = 20 * 60;
const CHECKS_MS = 50 * 60_000;
const HERE = dirname(fileURLToPath(import.meta.url));

const dirOf = (state) => join(state, 'independent');
const answerFile = (state, key, activity) => join(dirOf(state), `${key}.${activity}.json`);
const refusedFile = (state, key, activity) => join(dirOf(state), `${key}.${activity}.refused.json`);
export const specFile = (state, key, activity) => join(dirOf(state), `${key}.${activity}.spec.json`);
export const runsLog = (state, key) => join(dirOf(state), `${key}.runs.jsonl`);
const short = (sha) => String(sha ?? '').slice(0, 9);

// ---- what is due -------------------------------------------------------------------------------------
// Whether `activity` is due for one ticket, by facts `f` alone. Each fact that can stop it is null where
// nothing does, so one that is missing, or was not read, holds it:
//   mode      off, shadow or on
//   hold      the usage limit holding its coding session, or null with none
//   ticket    { key, start: new | fix | resume | handoff, stage, built_by: [the maker of each model that worked on it, or unknown] }
//   grants    { review, checks }: why config §3 does not allow it
//   room      why this computer may start nothing more
//   writer    why its last session is not known to have ended
//   head      { sha, why }: the commit its clean worktree is at
//   claim     what holds its branch, or runs on another ticket
//   answered  { review, checks }: whether it has an answer at that commit
//   tries     { review, checks }: the runs started at that commit
//   refused   { review, checks }: why its last start there was refused, for REFUSED_MS (refusedAt)
//   reviewer  { why } | { name, model, pool, … }: the Codex subscription that would review it
//   commands  { why } | { items: [{ dir, cmd }] }: the checks
// They are read in this order and only as needed, so the pass gives them as getters.
//   -> { key, activity, state: 'due', head } | { key, activity, state: 'held', reason, why }
export function decideActivity(f, activity) {
  const t = f.ticket;
  const held = (reason, why) => ({ key: t.key, activity, state: 'held', reason, why: why ?? `its ${reason} could not be read` });
  if (!['shadow', 'on'].includes(f.mode)) return held('off', 'independent activity is off for this repo');
  if (!f.hold) return held('no-hold', 'no usage limit holds its coding session');
  if (t.start === 'resume') return held('resume', 'its killed session resumes, and that is a coding session');
  if (t.start === 'fix') return held('fix', 'its fix try writes to its branch');
  if (t.start !== 'handoff' || t.stage !== '4b') return held('stage', 'only a branch handed off to Stage 4b is ready for review');
  if (f.grants?.[activity] !== null) return held('unauthorised', f.grants?.[activity]);
  if (f.room !== null) return held('room', f.room);
  if (f.writer !== null) return held('writer', f.writer);
  const head = f.head?.sha;
  if (!head) return held('head', f.head?.why);
  if (f.claim !== null) return held('claimed', f.claim);
  if (f.answered?.[activity] !== false) return held('answered', f.answered?.[activity] ? `it has its answer at ${short(head)}` : null);
  if (!(f.tries?.[activity] < MAX_TRIES)) return held('tries', f.tries ? `${f.tries[activity]} runs at ${short(head)} gave no answer` : null);
  if (f.refused?.[activity] !== null) return held('refused', f.refused?.[activity]);
  if (activity === 'checks') {
    if (!f.commands?.items?.length) return held('commands', f.commands?.why);
    return { key: t.key, activity, state: 'due', head };
  }
  const by = t.built_by ?? [];
  if (by.includes('codex')) return held('not-independent', 'Codex wrote some of it, so a Codex review is not an independent one');
  if (!by.length || by.includes('unknown')) return held('builder', 'which model wrote some of it is not on record');
  if (!f.reviewer?.pool) return held('reviewer', f.reviewer?.why);
  return { key: t.key, activity, state: 'due', head };
}

// ---- the snapshot ------------------------------------------------------------------------------------
const git = (dir, ...args) => String(execGit('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();

// The commit worktree `wt` is at, where it is on `branch` with nothing uncommitted. -> { sha, why }, one of them null
export function frozenHead(wt, branch) {
  const no = (why) => ({ sha: null, why });
  if (!wt || !branch || !existsSync(wt)) return no('it has no worktree on this computer');
  try {
    if (git(wt, 'symbolic-ref', '--short', 'HEAD') !== branch) return no(`its worktree is not on ${branch}`);
    if (git(wt, 'status', '--porcelain') !== '') return no('its worktree has uncommitted changes');
    return { sha: git(wt, 'rev-parse', 'HEAD'), why: null };
  } catch { return no('its worktree could not be read'); }
}

// A checkout of `spec.head` in a clone of its own, whose refs, config and hooks are not the repo's: the
// tracked files alone, so no env file. It keeps the base's ref and the repo's origin URL, which the checks read.
function snapshot(spec) {
  const dir = join(dirOf(spec.state), `${spec.key}.${spec.activity}`);
  rmSync(dir, { recursive: true, force: true });
  git(spec.worktree, 'clone', '--quiet', '--shared', '--no-checkout', spec.worktree, dir);
  git(dir, 'fetch', '--quiet', spec.worktree, `+refs/remotes/${spec.base}:refs/remotes/${spec.base}`);
  git(dir, 'remote', 'set-url', 'origin', git(spec.worktree, 'remote', 'get-url', 'origin'));
  git(dir, 'checkout', '--quiet', '--detach', spec.head);
  return dir;
}

// ---- one run -----------------------------------------------------------------------------------------
// Ends what is left in the process group of claim `token`'s command once that has exited, as the claim holds
// its branch while any of it runs: a check cut off at its limit leaves the processes it started, and the test
// lock its caller watch, which goes by itself within a poll (lock-caller-watch.mjs).
function endRest(token, dir) {
  try {
    const group = readClaims(dir).claims.find((c) => tokenOf(c) === token)?.group;
    if (group) endProcs({ groups: [group], pids: [] });
  } catch { /* unread: the claim is held while anything of it may run */ }
}

// Runs `spec` (made in independent-run.mjs startFirst) under its claim, and records its answer only as the
// claim ends as done. A run with no answer, or whose claim refuses it, records nothing: its claim lapses, and
// the supervisor ends it (run-claims.mjs recover). `read` gives reserve its facts, and `command` is what runs
// under the claim. -> { ok, why?, started? }, `started` false where it was refused before its run was logged
export async function runActivity(spec, { dir, read = null, command = [process.execPath, fileURLToPath(import.meta.url), 'work'] } = {}) {
  const no = (why) => ({ ok: false, why });
  const { key, activity, head, state } = spec;
  const want = { repo: spec.repo, repo_dir: spec.repo_dir, branch: spec.branch, ticket: key, activity, head, revision: spec.revision, session: spec.session, worktree: spec.worktree,
    runs: runsLog(state, key), pool: spec.pool, debit: spec.debit, slots: { process: 1, test: activity === 'checks' ? 1 : 0 }, read_only: true };
  const r = reserve(want, { read: read ?? await factsFor(want, spec.owner), dir });
  if (!r.ok) return { ...no(r.why), started: false };
  let snap = null;
  try {
    const file = join(dirOf(state), `${key}.${activity}.work.json`), out = `${file}.out`;
    try {
      snap = snapshot(spec);
      rmSync(out, { force: true });
      writeJsonAtomic(file, { ...spec, snap, out });
      appendFileSync(runsLog(state, key), `${JSON.stringify({ at: new Date().toISOString(), session: spec.session, activity, head })}\n`);
    } catch (e) {
      release(r.token, { dir });
      return { ...no(`its snapshot could not be made (${String(e.stderr || e.message).trim().split('\n')[0]})`), started: false };
    }
    const code = await runClaimed(r.token, [...command, file], { dir });
    endRest(r.token, dir);
    let got = null;
    try { got = JSON.parse(readFileSync(out, 'utf8')); } catch { /* it wrote none */ }
    if (code !== 0 || !got?.answer) return no(got?.why ?? `it ended with code ${code} and no answer`);
    const done = finish(r.token, { from: head, head, spend: { ...spec.debit }, read: branchHead, dir });
    if (!done.ok) return no(`its answer is not taken: ${done.why}`);
    writeJsonAtomic(answerFile(state, key, activity), { v: 1, key, activity, head, claim: r.token, at: new Date().toISOString(), ...got });
    return { ok: true };
  } finally { if (snap) rmSync(snap, { recursive: true, force: true }); }
}

// The Codex seat's brief: desk-review's own, by its files, over this range.
function reviewPrompt({ base, head, snap }, skill, bar) {
  return `You are the codex cold finder of a desk-review, reading the repository at ${snap}, checked out at ${head}. Follow the brief under "The codex cold finder" in ${join(skill, 'references', 'phase-3-find.md')}, `
    + `"Tracing a server-set value" there included, by the bar in ${bar} and in the FINDING format of ${join(skill, 'SKILL.md')} "Every seat's prompt". `
    + `The change is \`git diff ${base}...${head}\`, and <TIP> is ${head}. It is round 1, with no author-written description. Change nothing. `
    + 'Answer only with FINDING blocks or NO FINDINGS, then the FILES READ line.';
}

function reviewWork(spec) {
  const skill = join(skillsDir(), 'desk-review');
  const installed = join(skill, 'references', 'review-bar.md');
  const bar = barFile(String(configValue('review-bar') ?? '').trim(), spec.snap, installed);
  if (!bar) return { answer: null, why: `there is no review bar: looked for ${installed}` };
  const r = spawnSync(process.execPath, [join(HERE, 'codex-exec.mjs'), 'review', '--cd', spec.snap, '--codex-only', reviewPrompt(spec, skill, bar)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  const said = String(r.stderr ?? '').trim().split('\n').filter((l) => l.startsWith('codex-exec: '));
  const text = String(r.stdout ?? '').trim();
  if (r.status !== 0 || !parseFindings(text)) return { answer: null, why: said.at(-1) ?? `the review call ended with code ${r.status} and no findings answer` };
  return { answer: text, said };
}

// The checks run code the branch can change, so they run as a Codex patch's do (pass/codex-checks.mjs), and
// behind the test lock. One that never started, for the lock or the sandbox, is no answer.
function checksWork(spec) {
  const run = (bin, args, opts = {}) => { const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts }); return { ok: r.status === 0, code: r.status, timedOut: r.error?.code === 'ETIMEDOUT', out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || String(r.error?.message ?? '') }; };
  const sb = checksBox({ key: `${spec.key}.independent`, wt: spec.snap, state: spec.state, run, paths: { DESK_HOME: deskHome(), DESK_CONFIG_ROOT: deskConfigRoot(), DESK_SKILLS_DIR: skillsDir() } });
  if (!sb.box) return { answer: null, why: sb.fault ?? `Codex has no sandbox command on ${process.platform}` };
  const failed = [];
  for (const { dir, cmd } of spec.commands) {
    const c = sb.box(['/bin/sh', '-c', `cd "$1" && ${cmd}`, 'sh', dir || '.']);
    // The lock is taken in this process's own environment: the sandbox's HOME is empty, and would name another lock.
    const boxed = ['env', '-i', ...Object.entries(sb.env).map(([k, v]) => `${k}=${v}`), c.bin, ...c.args];
    const r = run('bash', [join(HERE, 'with-lock.sh'), 'tsc', '--timeout', String(LOCK_WAIT_S), '--', ...boxed], { cwd: spec.snap, timeout: spec.checks_ms ?? CHECKS_MS });
    // with-lock.sh ends a run its caller stops with an exit code of its own, so the time limit is read apart from the code.
    const cut = r.timedOut || r.code === null;
    if (cut || r.code === 75) return { answer: null, why: `\`${cmd}\` ${cut ? 'was cut off' : 'was not started: the test lock stayed busy'}` };
    if (!r.ok) failed.push(`\`${cmd}\` exited ${r.code}:\n${r.out.split('\n').slice(-40).join('\n')}`);
  }
  return { answer: failed.length ? failed.join('\n\n') : 'passed', passed: !failed.length, commands: spec.commands.map((c) => c.cmd) };
}

// ---- reading an answer -------------------------------------------------------------------------------
// Ticket `key`'s answer from `activity` at commit `head`, or null: one given at any other commit is none.
export function answerAt(state, key, activity, head) {
  let r;
  try { r = JSON.parse(readFileSync(answerFile(state, key, activity), 'utf8')); } catch { return null; }
  return head && r?.v === 1 && r.key === key && r.activity === activity && r.head === head && typeof r.answer === 'string' ? r : null;
}

// Why ticket `key`'s last start of `activity` at `head` was refused, for REFUSED_MS after it was, or null.
export function refusedAt(state, key, activity, head) {
  let r;
  try { r = JSON.parse(readFileSync(refusedFile(state, key, activity), 'utf8')); } catch { return null; }
  return r?.head === head && Date.now() - Date.parse(r.at) < REFUSED_MS ? `its last start was refused, and is tried again ${REFUSED_MS / 60_000} minutes after: ${r.why}` : null;
}

// What a Stage 4b briefing says of the answers at `head` (handoff.mjs renderHandoff's `seats` and `verification`).
export function briefedAt(state, key, head) {
  const review = answerAt(state, key, 'review', head), checks = answerAt(state, key, 'checks', head);
  return {
    seats: review ? [`codex: ran at ${head} on a snapshot, while this ticket waited for its login. Its answer is the \`answer\` of ${answerFile(state, key, 'review')}, and what its call printed is \`said\` there. `
      + 'Refute its findings as you would any codex finder\'s. If HEAD is another commit when you review, it is no seat: run codex again'] : [],
    verification: checks ? [`${checks.commands.map((c) => `\`${c}\``).join(', ')} ${checks.passed ? 'passed' : 'FAILED'} at ${head} on a snapshot, while this ticket waited for its login${checks.passed ? '' : `: see the \`answer\` of ${answerFile(state, key, 'checks')}`}`] : [],
  };
}

// ---- the command line --------------------------------------------------------------------------------
// What each subcommand does with the JSON of the file it is given. -> exit code
export const SUBCOMMANDS = {
  replay(given) {
    for (const f of [].concat(given)) for (const a of ACTIVITIES) console.log(JSON.stringify(decideActivity(f, a)));
    return 0;
  },
  async run(given) {
    mkdirSync(dirOf(given.state), { recursive: true });
    let r;
    try { r = await runActivity(given); } catch (e) { r = { ok: false, why: e.message, started: false }; }
    if (r.started === false) writeJsonAtomic(refusedFile(given.state, given.key, given.activity), { at: new Date().toISOString(), head: given.head, why: r.why });
    console.log(`${new Date().toISOString()} ${given.key} ${given.activity} at ${short(given.head)}: ${r.ok ? 'answered' : r.why}`);
    return r.ok ? 0 : 1;
  },
  work(given) {
    const got = given.activity === 'checks' ? checksWork(given) : reviewWork(given);
    writeFileSync(given.out, JSON.stringify(got), { mode: 0o600 });
    return 0;
  },
};

async function cli([cmd, file, ...rest]) {
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !file || rest.length) { console.error('usage: independent-activity.mjs replay <facts.json> | run <spec.json> | work <spec.json>'); return 2; }
  let given;
  try { given = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error(`independent-activity: ${file} could not be read: ${e.message}`); return 2; }
  return SUBCOMMANDS[cmd](given);
}

// Never a top-level await: run-claims.mjs says why.
if (isMain(import.meta.url, process.argv[1])) cli(process.argv.slice(2)).then((code) => { process.exitCode = code; });
