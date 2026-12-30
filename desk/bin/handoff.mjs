#!/usr/bin/env node
// A worker's handoff to a fresh session: at the end of Stage 4 it hands off to Stage 4b, and at the
// end of Stage 6 to Stage 7, so self-review and the PR stage each start on a short briefing rather
// than on a context that has grown through the build. Partway through any stage from Stage 3 on, it
// hands off when its context passes the handoff threshold (hooks/desk-handoff.py), and the fresh
// session starts that same stage again from the briefing. The worker writes $DESK_STATE/handoffs/<TICKET>.json
// with `handoff.mjs write` (below) and prints `AUTOPILOT_HANDOFF: <stage>`; pass.mjs reads the file, adds the branch and its commits
// from git, and spawns the next session with the rendered briefing in its first message.
import {
  ANSWER_HEAD,
  collectAnswers,
} from './briefing.mjs';
import {
  RESUME_STAGES,
  SAFE_ID,
  leverValue,
  stateDir,
} from './desk-env.mjs';
import { ownElsewhere, prWords } from './competing-pr.mjs';
import { prsNaming } from './recoveries.mjs';
import {
  REMOTE_GIT_MS,
  execGit,
} from './remote-git.mjs';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';

// The stages a session may start at after a handoff (those a resume starts at), and the stage each
// one follows.
export const STAGE_ORDER = Object.freeze(['0', '1', '2', '3', '4', '4b', '5', '6', '7', '8', '9']);
export const HANDOFF_STAGES = Object.freeze(Object.fromEntries(RESUME_STAGES.map((s) => [s, STAGE_ORDER[STAGE_ORDER.indexOf(s) - 1]])));

// The stage a marker names ("4b", "4b/9", "7"), or null for one no session starts at.
export const handoffStage = (v) => roundStage(String(v ?? '').replace(/^\s*stage\s+/i, ''));

export const handoffPath = (stateDir, key) => join(stateDir, 'handoffs', `${key}.json`);

// A handoff starts one session. Its start records it used (handoff_used), and a new handoff clears that
// (HANDOFF_UNUSED). A used one starts another session only on a retry queue.mjs requeue recorded
// (handoff_retry: { at, why }), which that start spends.
export const HANDOFF_UNUSED = Object.freeze(['handoff_used=null', 'handoff_retry=null']);
export const handoffSpent = (stage, session = null) => [`handoff_used=${JSON.stringify({ stage: String(stage), session, at: new Date().toISOString() })}`, 'handoff_retry=null'];
// Why ticket `t`'s pending handoff may start no session, or null where it may.
export function usedHandoff(t) {
  const u = t.handoff_used;
  if (!u || t.handoff_retry) return null;
  return `handoff to Stage ${t.handoff_stage}: it already started ${u.session ? `session ${u.session}` : 'a session'} at ${u.at}, and no retry of it is recorded, so no second session was spawned. queue.mjs requeue ${t.key} records one and starts it again`;
}

const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);

// The text with every raw control character inside a string literal escaped, so a file written by
// hand with a tab or a newline in a string parses. Anything outside a string is left as it is.
export function escapeRawControls(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString && !escaped && ch < ' ') { out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`; continue; }
    if (escaped) escaped = false;
    else if (inString && ch === '\\') escaped = true;
    else if (ch === '"') inString = !inString;
    out += ch;
  }
  return out;
}

// JSON.parse, and on its error a second try with raw control characters in strings escaped. A file
// neither reads throws the first error.
export function parseJsonLenient(text) {
  try { return JSON.parse(text); } catch (e) {
    try { return JSON.parse(escapeRawControls(text)); } catch { throw e; }
  }
}

// The worker's file, as { ok, data } with only the fields a briefing holds, or { ok: false, why },
// with `unreadable: true` when the file is there but is not JSON.
export function readHandoff(stateDir, key) {
  const path = handoffPath(stateDir, key);
  if (!existsSync(path)) return { ok: false, why: `its handoff briefing ${path} does not exist` };
  let d;
  try { d = parseJsonLenient(readFileSync(path, 'utf8')); } catch (e) { return { ok: false, unreadable: true, why: `its handoff briefing ${path} is not JSON (${e.message})` }; }
  if (d?.ticket != null && String(d.ticket) !== key) return { ok: false, why: `its handoff briefing ${path} is for ${d.ticket}, not ${key}` };
  const criteria = list(d?.criteria);
  if (!criteria.length) return { ok: false, why: `its handoff briefing ${path} lists no acceptance criteria` };
  const back = String(d.handed_back?.note ?? '').trim();
  const left = list(d.left);
  const seats = list(d.seats);
  const verdict = String(d.verdict ?? '').trim();
  const moved = d.moved && typeof d.moved === 'object' ? movedOf(d.moved) : null;
  return {
    ok: true,
    data: { criteria, lane: String(d.lane ?? '').trim() || 'not recorded', verification: list(d.verification), review: list(d.review), evidence: list(d.evidence),
      ...(seats.length ? { seats } : {}), ...(verdict ? { verdict } : {}), ...(moved ? { moved } : {}),
      ...(back ? { handedBack: { note: back, at: d.handed_back.at ?? null } } : {}),
      ...(left.length ? { midStage: { left, context: d.context ?? null, threshold: d.threshold ?? null } } : {}) },
  };
}

// A briefing desk built from a session moved off its login at a usage limit (move-handoff.mjs), its
// fields as the briefing shows them.
function movedOf(m) {
  const last = m.last && typeof m.last === 'object' ? { command: String(m.last.command ?? ''), result: m.last.result == null ? null : String(m.last.result), error: m.last.error === true } : null;
  return {
    from: String(m.from ?? 'not recorded'),
    transcript: m.transcript ? String(m.transcript) : null,
    wip: m.wip?.sha ? { sha: String(m.wip.sha), files: list(m.wip.files) } : null,
    wipNote: m.wip_note ? String(m.wip_note) : null,
    said: list(m.said),
    tasks: (Array.isArray(m.tasks) ? m.tasks : []).map((x) => ({ status: String(x?.status ?? 'pending'), text: String(x?.text ?? '').trim() })).filter((x) => x.text),
    last: last?.command ? last : null,
  };
}

// A lane C or D ticket the person handed back once its session step was done (queue.mjs handback, from
// desk-needs-you's resume): the handoff briefing it starts at Stage 4b on. An earlier handoff's
// criteria, verification, review and evidence are kept; with none, the session reads the criteria
// from the ticket. Written to the ticket's handoff briefing path; returns that path.
export function writeHandback(stateDir, { key, lane, note, at = new Date().toISOString() }) {
  const was = readHandoff(stateDir, key);
  const prior = was.ok ? was.data : null;
  const path = handoffPath(stateDir, key);
  mkdirSync(join(stateDir, 'handoffs'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({
    ticket: key,
    criteria: prior?.criteria ?? [`Not handed on: read them from ${key} at the start of Stage 4b`],
    lane: `${lane ?? 'not recorded'}, handed back by the person once the step that needed a session was done: do not park on the lane again`,
    verification: prior?.verification ?? [],
    review: prior?.review ?? [],
    evidence: prior?.evidence ?? [],
    handed_back: { note, at },
  }, null, 2)}\n`);
  return path;
}

// A handoff briefing that is not JSON even with its control characters escaped, moved aside to
// `<path>.unreadable` and replaced by one that tells the session to read the criteria from the ticket,
// so the stage still starts. Returns the path the unreadable file was kept at.
export function replaceUnreadable(stateDir, { key, stage }) {
  const path = handoffPath(stateDir, key);
  const kept = `${path}.unreadable`;
  renameSync(path, kept);
  writeFileSync(path, `${JSON.stringify({
    ticket: key,
    stage,
    criteria: [`Not handed on: the earlier session's handoff briefing could not be read (kept as ${kept}), so read them from ${key} at the start of Stage ${stage}`],
    lane: 'not recorded: read it from your resume file',
    verification: [],
    review: [],
    evidence: [],
  }, null, 2)}\n`);
  return kept;
}

const WRITE_USAGE = `usage: handoff.mjs write <TICKET> --stage <${RESUME_STAGES.join('|')}> --criterion <text> [--criterion <text> …] [--lane <text>] ` +
  '[--verification <text> …] [--review <text> …] [--evidence <path> …] [--seat <text> …] [--verdict <text>] [--left <text> … --context <percent>]';
const WRITE_LISTS = { '--criterion': 'criteria', '--verification': 'verification', '--review': 'review', '--evidence': 'evidence', '--left': 'left', '--seat': 'seats' };

// `handoff.mjs write`'s arguments as the briefing it writes, or { error }. Each flag takes the next
// argument whole, whatever it starts with; the list flags repeat. `--left` makes it a mid-stage
// handoff: what is left of the stage, with the context share it handed off at (`--context`) and the
// handoff-threshold value the worker ran on (`env`'s DESK_HANDOFF_PCT, the ticket's raised one, else
// its DESK_LEVER_VALUES, `config` with neither). `--seat` is a review seat of the round in progress
// (its role, ran or died, its findings and the SHA it read), and `--verdict` that round's verdict
// draft, so the next session re-runs only the seats that did not finish.
export function handoffFromArgs(args, env = process.env) {
  const [key, ...rest] = args;
  if (!key || key.startsWith('--')) return { error: WRITE_USAGE };
  if (!SAFE_ID.test(key) || key.includes('..')) return { error: `'${key}' is not usable as a ticket id (letters, digits, . _ - only; no ..)` };
  const d = { ticket: key, stage: null, criteria: [], lane: '', verification: [], review: [], evidence: [], left: [], seats: [], verdict: '' };
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (value === undefined) return { error: `${flag} needs a value. ${WRITE_USAGE}` };
    if (WRITE_LISTS[flag]) d[WRITE_LISTS[flag]].push(value);
    else if (flag === '--stage') d.stage = value;
    else if (flag === '--lane') d.lane = value;
    else if (flag === '--verdict') d.verdict = value;
    else if (flag === '--context') d.context = value;
    else return { error: `unknown argument ${flag}. ${WRITE_USAGE}` };
  }
  const stage = handoffStage(d.stage);
  if (!stage || String(d.stage).trim().toLowerCase() !== stage) return { error: `--stage takes ${RESUME_STAGES.join(', ')}, not ${d.stage == null ? 'nothing' : `'${d.stage}'`}` };
  d.stage = stage;
  if (!d.criteria.some((c) => c.trim())) return { error: 'a criterion is required: pass --criterion <text> once for each acceptance criterion, verbatim' };
  if (!d.left.length && d.context != null) return { error: '--context goes with --left: a mid-stage handoff says what is left of the stage' };
  if (d.left.length) {
    const pct = Number(String(d.context ?? '').trim().replace(/%$/, ''));
    if (!(pct > 0 && pct <= 100)) return { error: `--context takes the context share the handoff fired at, a percentage, not ${d.context == null ? 'nothing' : `'${d.context}'`}` };
    d.context = pct;
    d.threshold = env.DESK_HANDOFF_PCT || (leverValue('handoff-threshold', env) ?? 'config');
  } else delete d.left;
  if (!d.seats.length) delete d.seats;
  if (!d.verdict.trim()) delete d.verdict;
  return { data: d };
}

function write(args) {
  const got = handoffFromArgs(args);
  if (got.error) { console.error(got.error); process.exit(2); }
  const dir = stateDir();
  const path = handoffPath(dir, got.data.ticket);
  mkdirSync(join(dir, 'handoffs'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(got.data, null, 2)}\n`);
  console.log(`wrote ${path}: ${got.data.criteria.length} criteria, for Stage ${got.data.stage}${got.data.left ? `, mid-stage at ${got.data.context}% (handoff-threshold ${got.data.threshold})` : ''}`);
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { write };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error(WRITE_USAGE); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}

// null when the session can start in this worktree on this branch, else what is missing.
// The head worktree `wt` was left at, as a ticket's worker_head ({ sha, at }), or null when git cannot
// read it or it is `was`'s (the record already kept). pass.mjs records it when it finds a worker exited,
// and queue.mjs requeue when it ends a paused worker live.
export function workerHeadRecord(wt, was, at = new Date().toISOString()) {
  let sha;
  try { sha = execFileSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  return /^[0-9a-f]{40}$/.test(sha) && sha !== was?.sha ? { sha, at } : null;
}

// `land(on)`, where given, is asked about a worktree on another branch `on` before it is refused: it
// returns undefined where `on` is no branch it lands (refused as any other), null once it has moved the
// worktree onto `branch`, or what it returns instead, a refusal or a { wait } (pass.mjs handoffRefusal).
export function handoffTarget({ worktree, branch, land = null }) {
  if (!worktree || !existsSync(worktree)) return `its worktree ${worktree ?? '(none recorded)'} no longer exists`;
  if (!branch) return 'no branch is recorded for it';
  const git = (...a) => { try { return execFileSync('git', ['-C', worktree, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  if (git('rev-parse', '--verify', '-q', `refs/heads/${branch}`) == null) return `its branch ${branch} no longer exists`;
  let on = git('branch', '--show-current');
  const landed = on && on !== branch && land ? land(on) : undefined;
  if (landed) return landed;
  if (landed === null) on = git('branch', '--show-current');
  if (on !== branch) return `its worktree ${worktree} is on ${on || 'a detached HEAD'}, not its branch ${branch}`;
  return null;
}

// The ticket's own open PR as { number, head, recorded }, or null. Its recorded PR (`pr`) when that one
// is open, read by its number, else the one open PR whose title or head branch names `key`; a fork's PR
// is never its own. `recorded` says which, since an unrecorded one is only a PR naming the ticket;
// `naming: false` reads only the recorded one. Its read is bounded as a remote git call is. `view(n, fields)`
// reads the recorded one in gh's place, a throw where unread (a pass's kept reads, batches.mjs readAsPass).
export function openPrOf({ key, pr = null, repo, worktree, naming: byName = true, view = null }) {
  const gh = (...a) => {
    try {
      return JSON.parse(execFileSync('gh', [...a, ...(repo ? ['--repo', repo] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: REMOTE_GIT_MS, ...(worktree && existsSync(worktree) ? { cwd: worktree } : {}) }) || 'null');
    } catch { return null; }
  };
  const ownOpen = (p) => p?.headRefName && !p.isCrossRepository && (p.state == null || p.state === 'OPEN');
  const as = (p, recorded) => ({ number: Number(p.number), head: String(p.headRefName), recorded });
  if (pr != null) {
    const FIELDS = 'number,state,headRefName,isCrossRepository';
    const kept = () => { try { return view(pr, FIELDS); } catch { return null; } };
    const v = view ? kept() : gh('pr', 'view', String(pr), '--json', FIELDS);
    if (ownOpen(v)) return as(v, true);
  }
  if (!byName) return null;
  let naming;
  try {
    naming = prsNaming(repo, 'open', key, { fields: 'title,isCrossRepository', inTitle: true,...(worktree && existsSync(worktree) ? { cwd: worktree } : {}) }).filter(ownOpen);
  } catch { return null; }
  return naming.length === 1 ? as(naming[0], false) : null;
}

// Brings origin's copy of the PR's head into the worktree, as refs/remotes/origin/<head>: null once
// fetched, else why not. Kept apart from repointToPr so the network call runs before the queue lock, and
// bounded (execGit), since a pass's requeue waits on it.
export function fetchPrHead({ worktree, pr }) {
  if (!pr?.head || !worktree || !existsSync(worktree)) return null;
  try {
    execGit('git',['-C', worktree, 'fetch', '-q', 'origin', `+refs/heads/${pr.head}:refs/remotes/origin/${pr.head}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return null;
  } catch (e) { return String(e.stderr || e.message).trim().split('\n').pop(); }
}

// A worktree whose queued branch is not its open PR's head (or is its head's name, but missing), moved
// onto that head as fetched (fetchPrHead): checked out, a local copy behind the PR fast-forwarded, and
// the queued branch, where it still exists, renamed to a backup ref. Returns { branch, backup } once on
// the PR's head; { why, ahead } when the queued branch (or a detached HEAD) holds commits the PR's head
// does not, `ahead` listing them; { why } when anything else stops it, before any change; and null when
// there is nothing to move to.
export function repointToPr({ worktree, branch, pr, fetchError = null }) {
  if (!pr?.head || !worktree || !existsSync(worktree)) return null;
  const run = (...a) => { try { return { ok: true, out: execFileSync('git', ['-C', worktree, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { ok: false, out: String(e.stderr ?? e.message).trim() }; } };
  const has = (ref) => run('rev-parse', '--verify', '-q', ref).ok;
  const last = (r) => r.out.split('\n').pop();
  const on = run('branch', '--show-current').out;
  if (pr.head === branch && has(`refs/heads/${branch}`)) return null;
  const remote = `refs/remotes/origin/${pr.head}`;
  if (fetchError || !has(remote)) return { why: `its open PR #${pr.number} is on ${pr.head}, which could not be fetched (${fetchError ?? 'no copy of it from origin'})` };
  const hasQueued = branch !== pr.head && has(`refs/heads/${branch}`);
  const keep = [...(hasQueued ? [`refs/heads/${branch}`] : []), ...(on ? [] : ['HEAD'])];
  if (keep.length) {
    const extra = run('log', '--format=%h %s', ...keep, '--not', remote);
    if (!extra.ok) return { why: `its open PR #${pr.number} is on ${pr.head}, and the commits not on it could not be listed (${last(extra)})` };
    if (extra.out) return { why: `its open PR #${pr.number} is on ${pr.head}, but ${hasQueued ? `its branch ${branch}` : 'its detached HEAD'} has commits that are not on it, so it was not re-pointed: ${extra.out.split('\n').join('; ')}`, ahead: extra.out };
  }
  // A local copy of the PR's head must hold everything the PR does, or the worker reviews stale code:
  // behind it is fast-forwarded below, and diverged from it is refused here, before anything moves.
  const local = has(`refs/heads/${pr.head}`);
  const behind = local && !run('merge-base', '--is-ancestor', remote, `refs/heads/${pr.head}`).ok;
  if (behind && !run('merge-base', '--is-ancestor', `refs/heads/${pr.head}`, remote).ok) {
    const own = run('log', '--format=%h %s', `refs/heads/${pr.head}`, '--not', remote).out.split('\n').join('; ');
    return { why: `its open PR #${pr.number} is on ${pr.head}, but the local ${pr.head} has diverged from it, so it was not re-pointed: ${own}` };
  }
  if (on !== pr.head || behind) {
    const dirty = run('status', '--porcelain', '--untracked-files=no');
    if (!dirty.ok || dirty.out) return { why: `its open PR #${pr.number} is on ${pr.head}, but its worktree ${worktree} has uncommitted changes, so it was not re-pointed` };
  }
  // One step each way, so a failure leaves the worktree where it was: a local copy behind the PR is
  // reset to it as it is checked out (it holds nothing the PR lacks), and one already checked out is
  // fast-forwarded in place.
  if (on !== pr.head) {
    const moved = !local || behind ? run('checkout', '-q', '-B', pr.head, remote) : run('checkout', '-q', pr.head);
    if (!moved.ok) return { why: `its open PR #${pr.number} is on ${pr.head}, which its worktree could not be moved onto (${last(moved)})` };
  } else if (behind) {
    const ff = run('merge', '-q', '--ff-only', remote);
    if (!ff.ok) return { why: `its open PR #${pr.number} is on ${pr.head}, and its worktree is on it, but could not be brought up to the PR (${last(ff)})` };
  }
  if (!hasQueued) return { branch: pr.head, backup: null };
  let backup = `desk-backup/${branch}`;
  for (let n = 2; run('rev-parse', '--verify', '-q', `refs/heads/${backup}`).ok; n++) backup = `desk-backup/${branch}-${n}`;
  const renamed = run('branch', '-m', branch, backup);
  return { branch: pr.head, backup: renamed.ok ? backup : branch };
}

// The branch's own commits, oldest first, as `<sha> <subject>`.
export function branchCommits(worktree, base) {
  try {
    return execFileSync('git', ['-C', worktree, 'log', '--reverse', '--format=%h %s', `${base}..HEAD`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter(Boolean);
  } catch { return []; }
}

// Handoffs in a row that moved no stage and added no commit before pass.mjs raises the ticket's
// threshold: to the one its session ran on plus RAISE_POINTS, capped at RAISE_CAP.
export const STAGELESS_RAISE = 2;
const RAISE_POINTS = 25;
const RAISE_CAP = 80;
export const raisedThreshold = (ran) => Math.min(RAISE_CAP, ran + RAISE_POINTS);
// The ticket's raised threshold (pass.mjs handedOff's handoff_pct) for a worker's env, on every session
// it runs after the raise: one spawned from its handoff and one resumed after it was stopped.
export const handoffPctEnv = (t) => (t.handoff_pct != null ? { DESK_HANDOFF_PCT: String(t.handoff_pct) } : {});

// The handoff hook's per-session state (<dir>/<session>.json, dir being <deskHome>/handoff), or null.
export function hookState(dir, session) {
  const safe = String(session ?? '').replace(/[^A-Za-z0-9_-]/g, '') || 'unknown';
  try { return JSON.parse(readFileSync(join(dir, `${safe}.json`), 'utf8')); } catch { return null; }
}

// The threshold a session's handoff hook stamped (its state's `arm`), or null.
export function sessionThreshold(deskHome, session) {
  const pct = Number(hookState(join(deskHome, 'handoff'), session)?.arm?.pct);
  return pct > 0 ? pct : null;
}

// A respawn after the worker's own park resumes at the stage that round reached, from Stage 3 on: the
// stages before it only read the ticket and the code again. pass.mjs records `last_round` on the queue
// when a worker parks and reads it at the next fresh spawn. A stage before 3, or a stage it cannot
// read, starts at Stage 0.
// "4/9" or "4b" as the stage a session starts at, or null for one before Stage 3 or none.
export function roundStage(v) {
  const s = /^\s*(4b|\d)(?:\/9)?\b/i.exec(String(v ?? ''))?.[1]?.toLowerCase();
  return RESUME_STAGES.includes(s) ? s : null;
}

// The stage a respawn resumes ticket `t`'s last round at, or null: no round to resume, or an unfinished
// fix try, whose next worker gets the try's own task (pass.mjs fixTask).
export const resumedStage = (t) => (t?.fix && !t.fix.finished ? null : roundStage(t?.last_round?.stage));

// Where a plain requeue of ticket `t` starts its next session: { stage, from }, `from` being 'round' (the
// stage its last round parked at, resumedStage) or 'handoff' (the stage its last handoff named), or null
// for Stage 0. A round past its handoff's stage resumes there, since the handoff's stage is finished
// (pass.mjs spawnHandoff); a round it cannot resume falls back to the handoff's stage.
export function requeueStage(t) {
  const handed = t?.handoff_stage == null ? null : String(t.handoff_stage);
  const round = resumedStage(t);
  if (round && (!handed || STAGE_ORDER.indexOf(round) > STAGE_ORDER.indexOf(handed))) return { stage: round, from: 'round' };
  return handed ? { stage: handed, from: 'handoff' } : null;
}

export const resumeFilePath = (worktree, key) => join(worktree, '.claude', `desk-ticket-${key}.json`);

// A worker's resume file. The harness write-protects a worktree's `.claude/`, so a worker keeps its
// resume file in the state dir, where its settings let it write this one file.
export const workerResumePath = (stateDir, key) => join(stateDir, 'resume', `${key}.json`);

// Moves an earlier session's handoff briefing and resume file aside to `.old`, so neither stands in for
// the new session's (desk-ticket resumes from a resume file it finds). `resume: false` keeps the resume
// file, for a round that is resumed.
export function setAsideRound(stateDir, key, { resume = true } = {}) {
  for (const p of [handoffPath(stateDir, key), ...(resume ? [workerResumePath(stateDir, key)] : [])]) if (existsSync(p)) renameSync(p, `${p}.old`);
}

// Whether the round can be resumed in this worktree: { ok: true, path } or { ok: false, why, path }. The
// worktree must be on the queue's branch, and desk-ticket's resume file, where there is one, must record
// it: the worker's in the state dir first, else one in the worktree's `.claude/`. `path` is the file
// read, or the worker's own when there is none, so a briefing names the file that was checked.
export function resumeCheck({ worktree, key, branch, stateDir }) {
  const missing = handoffTarget({ worktree, branch });
  if (missing) return { ok: false, why: missing, path: null };
  const found = [workerResumePath(stateDir, key), resumeFilePath(worktree, key)].find((p) => existsSync(p));
  if (!found) return { ok: true, path: workerResumePath(stateDir, key) };
  const no = (why) => ({ ok: false, why, path: found });
  let d;
  try { d = parseJsonLenient(readFileSync(found, 'utf8')); } catch (e) { return no(`its resume file ${found} is not JSON (${e.message})`); }
  if (!d?.branch) return no(`its resume file ${found} records no branch`);
  if (String(d.branch) !== branch) return no(`its resume file is for branch ${d.branch}, not the queue's ${branch}`);
  return { ok: true, path: found };
}

// The answers recorded in a briefing since `since` (ISO), oldest first: each answer.mjs section's
// text, its heading being `## Answer from the user (<ISO time>)`.
export const answersSince = (brief, since) => answerEntriesSince(brief, since).map((a) => a.text);

// The same answers with their times: [{at, text}], `at` as the heading gives it.
export function answerEntriesSince(brief, since) {
  const t0 = Date.parse(since ?? '');
  return collectAnswers(brief).split(ANSWER_HEAD).slice(1)
    .map((s) => /^ \(([^)]+)\)\n([\s\S]*)$/.exec(s))
    .filter((m) => m && Date.parse(m[1]) >= t0)
    .map((m) => ({ at: m[1], text: m[2].trim() }))
    .filter((a) => a.text);
}

// The last round's summary: the stage it reached, the park question and its answer, and the branch
// and its commits.
export function renderLastRound({ key, round, answers, branch, worktree, base, commits, resumePath, competing = null }) {
  const at = roundStage(round.stage);
  const items = (xs, none) => (xs.length ? xs.map((x) => `- ${x}`) : [`- ${none}`]);
  return [
    `## Last round: this session resumes at Stage ${round.stage}`,
    '',
    `The last round of ${key} reached Stage ${round.stage} and parked. This session starts at Stage ${round.stage} rather than Stage 0: ` +
      `do not redo the stages before it. Check git status and git log in your worktree, and read your resume file ${resumePath} where there is one.`,
    '',
    ...(at === '7' || (at === '4b' && (commits?.length || competing?.theirs?.length)) ? pushFirst(null, at, { key, branch, competing }) : []),
    '### Park question',
    '',
    round.question || 'not recorded',
    '',
    '### Its answer',
    '',
    ...items(answers, 'none recorded since it parked'),
    '',
    '### Branch and its commits',
    '',
    `\`${branch}\` in ${worktree}. Its commits since \`${base}\`:`,
    '',
    ...items(commits, 'none'),
    '',
  ].join('\n');
}

// A respawn that could have resumed but does not: it starts at Stage 0 and says why in its first line.
export function renderNoResume({ round, why, path }) {
  return [
    '## Last round: not resumed, this session starts at Stage 0',
    '',
    `The last round reached Stage ${round.stage} and parked, but it is not resumed: ${why}. Start at Stage 0, and do not resume from ${path ? `its resume file ${path}` : 'a resume file in the worktree'}. ` +
      'Your first stage line says why, as:',
    '',
    `AUTOPILOT_STAGE: 0/9 triage (not resumed from Stage ${round.stage}: ${why})`,
    '',
  ].join('\n');
}

// What a Stage 7 or Stage 4b session does before any review round: its work goes onto origin and into a
// draft PR first, so a handoff partway through the round loses nothing, and the pass has a pushed head
// to send to a review try if the stage keeps handing off (pass.mjs handedOff). `pr` is the ticket's open
// PR, or null. `competing` is the pass's search of every author's open PRs for the ticket `key` (pass.mjs
// competingFor), { theirs, own } or { failed }: another author's PR stops the push and any PR, and a
// failed search is said as one, never as no PR. One of the ticket's own on `branch` is its PR where `pr` is null.
export function pushFirst(pr, stage = '7', { key, branch, competing = null } = {}) {
  const self = stage === '4b';
  const check = `node ~/.claude/desk/bin/competing-pr.mjs ${key}`;
  if (competing?.theirs?.length) {
    const many = competing.theirs.length > 1;
    return [
      '### Before any push: another open PR names this ticket',
      '',
      `${prWords(competing.theirs)} ${many ? 'are' : 'is'} open and ${many ? 'name' : 'names'} ${key}. Do not push, and do not open a PR. Run \`${check}\`, which looks again, and park on the \`AUTOPILOT_PARK:\` line it prints, ` +
        `unless an answer in this briefing already settles ${many ? 'each of those PRs' : 'that PR'} by number, or it now finds none. Only then carry on: push and open the draft PR before you run any review ${self ? 'seat' : 'round'}, running it again immediately before that push.`,
      '',
    ];
  }
  const mine = pr ?? competing?.own?.find((p) => p.head === branch)?.number ?? null;
  const found = competing?.failed != null
    ? [`The pass could not search the open PRs for ${key} (${competing.failed}). That is not proof there is none.`, '']
    : mine == null && competing?.own?.length ? [`${ownElsewhere(key, competing.own)} The rest of this section is for that second case.`, ''] : [];
  return [
    '### Before any review round',
    '',
    ...found,
    ...(mine != null ? [] : [`Immediately before the first push, and again before \`gh pr create\`, run \`${check}\`: another author's PR may have opened since this briefing was written. Exit 0: carry on. Exit 3 (another author's PR) or 4 (the search failed): do not push or open a PR, and park on the line it prints, unless an answer here already settles that PR by number.`, '']),
    mine != null
      ? `Your PR #${mine} is open on this branch. Push every commit not on it yet (push-retry.mjs, after the Stage 5 file's §4 base check) before you ${self ? 'run any review seat' : 'start a review round'}, so a handoff partway through the round loses no work.`
      : self
        ? 'The branch has commits and no PR yet: push it (push-retry.mjs, after the Stage 5 file\'s §4 base check) and open the draft PR (desk-pr) before you run any review seat, then carry on with self-review. The PR stays in draft, and its body is finished at Stage 7: a handoff partway through self-review then loses no work, and the next session finds the PR.'
        : 'Where the branch has commits and no PR yet, push it (push-retry.mjs, after the Stage 5 file\'s §4 base check) and open the draft PR (desk-pr) before you run any review round, then post the review on it once the round is done: a handoff partway through the round then loses no work, and the next session finds the PR.',
    '',
    'This push comes first even where the Stage 4 file\'s `verdict.mjs --check` or the Stage 5 file\'s §4 asks for a review before a push: they bind every push after it, and the PR stays in draft until the round\'s review is posted.',
    '',
  ];
}

// A moved session's sections: its WIP commit and files, its last messages, its task list, and the
// last command it ran with its result.
function movedLines(m, items) {
  const quote = (s) => s.split('\n').map((l) => `> ${l}`).join('\n');
  const fence = (s) => ['```', s.replace(/```/g, '`​``'), '```'];
  return [
    '### Where it stopped',
    '',
    m.wip ? `Its unfinished work is the WIP commit \`${m.wip.sha}\`, which changed:` : `No WIP commit was made${m.wipNote ? ` (${m.wipNote})` : ''}.`,
    '',
    ...(m.wip ? [...items(m.wip.files, 'no files listed'), ''] : []),
    `Read from its transcript ${m.transcript ?? '(path not recorded)'}.`,
    '',
    '### Its last messages',
    '',
    ...(m.said.length ? m.said.flatMap((s) => [quote(s), '']) : ['- none', '']),
    '### Its task list',
    '',
    ...items(m.tasks.map((x) => `[${x.status}] ${x.text}`), 'none kept'),
    '',
    '### The last command it ran',
    '',
    ...(m.last
      ? [...fence(m.last.command), '', m.last.result == null ? 'No result came back before it stopped.' : `Its result${m.last.error ? ' (an error)' : ''}:`, '',
        ...(m.last.result == null ? [] : [...fence(m.last.result), ''])]
      : ['- none', '']),
  ];
}

// The briefing: the ticket key, its acceptance criteria, the branch and its commits, the lane, the
// verification results, the self-review findings so far, the review seats and verdict draft of a round
// in progress, and the evidence paths, and nothing else. A Stage 7 briefing opens with pushFirst(pr), and
// so does a Stage 4b one with committed work, or with another author's open PR for the ticket.
export function renderHandoff({ key, stage, data, branch, worktree, base, commits, pr = null, competing = null }) {
  const items = (xs, none) => (xs.length ? xs.map((x) => `- ${x}`) : [`- ${none}`]);
  return [
    `## Handoff: this session starts at Stage ${stage}`,
    '',
    ...(data.handedBack
      ? ['This ticket needed an interactive session, and the person did that step and handed it back to a worker. What they did, in their words:', '',
        `> ${data.handedBack.note.split('\n').join('\n> ')}`, '',
        'Self-review the branch as it stands, then finish the ticket from there (evidence, the PR, Jira). This is everything handed on.']
      : data.moved
        ? [`An earlier session of this ticket finished Stages 0 to ${HANDOFF_STAGES[stage]} and was partway through Stage ${stage} when its login, ${data.moved.from}, reached its usage limit. ` +
          'It could not write a handoff there, so desk ended it, committed its worktree and built this briefing from its transcript. ' +
          `Carry on with Stage ${stage} from where it stopped: do not redo the stages before it, and check git status and git log first. ` +
          'Its last messages and the last command below say what it was doing; a command that got no result may not have finished, so check what it changed before running it again.']
      : data.midStage
        ? [`An earlier session of this ticket finished Stages 0 to ${HANDOFF_STAGES[stage]} and handed off partway through Stage ${stage}, as its context passed the handoff threshold ` +
          `(${data.midStage.context ?? '?'}% used; handoff-threshold ${data.midStage.threshold ?? 'config'}). Carry on with Stage ${stage} from what is left below: do not redo the stages before it, ` +
          'and check git status and git log first, since its work so far is on the branch. This is everything it handed on.']
        : [`An earlier session of this ticket finished Stages 0 to ${HANDOFF_STAGES[stage]} and ended so that this one starts fresh. This is everything it handed on.`]),
    '',
    ...(data.midStage ? [`### Left of Stage ${stage}`, '', ...items(data.midStage.left, 'not recorded'), ''] : []),
    ...(data.moved ? movedLines(data.moved, items) : []),
    ...(stage === '7' || (stage === '4b' && (commits.length || pr != null || competing?.theirs?.length)) ? pushFirst(pr, stage, { key, branch, competing }) : []),
    '### Ticket',
    '',
    key,
    '',
    '### Acceptance criteria',
    '',
    ...items(data.criteria, 'none recorded'),
    '',
    '### Branch and its commits',
    '',
    `\`${branch}\` in ${worktree}. Its commits since \`${base}\`:`,
    '',
    ...items(commits, 'none'),
    '',
    '### Lane',
    '',
    data.lane,
    '',
    '### Verification results',
    '',
    ...items(data.verification, 'none recorded'),
    '',
    '### Self-review findings so far',
    '',
    ...items(data.review, 'none yet'),
    '',
    ...(data.seats?.length ? ['### Review seats already run', '',
      'The review round in progress when the last session handed off. Re-run only the seats not listed here as ran at the branch\'s head, and take the findings of those that did as this round\'s: do not start the round over.', '',
      ...items(data.seats, 'none'), ''] : []),
    ...(data.verdict ? ['### Verdict draft', '', data.verdict, ''] : []),
    '### Evidence captured',
    '',
    ...items(data.evidence, 'none'),
    '',
  ].join('\n');
}
