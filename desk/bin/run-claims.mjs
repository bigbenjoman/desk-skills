#!/usr/bin/env node
// One claim for everything a run takes before it starts: the right to write its branch, the allowance it
// may spend from its pool and the slots it fills on this computer, under one epoch that only rises. A
// second run for the same branch, the last of a pool or the last slot is refused, and a run whose claim
// has ended or passed to another can neither record a result nor free what the later one holds.
//
//   <lease dir>/claims/claims.json      { v, epoch, claims: [claim] }, on disk before a claim is given
//   <lease dir>/claims/claims.log.jsonl  one line per change of a claim
//
// A claim: { id, epoch, repo, repo_dir, branch, ticket, activity, head, revision, pr, session, worktree,
// runs, pool, debit: { <window>: units }, slots: { process, test }, state, owner: { pid, start }, group,
// group_start, reserved_at, expires_at, acked_at, why, ended_at, outcome, spend, result }. Its token is `<id>:<epoch>`.
// `pool` is null, and its debit empty, for a run that calls no model. `read_only` marks one that writes nothing
// to its branch or worktree (independent-activity.mjs).
//
//   reserved     taken, its run not yet up. Its owner is the process that took it
//   running      its run said it is up. Its owner is the process renewing it, every RENEW_MS
//   reconciling  past its TTL: recover() is reading what became of it
//   held         what became of it is not known, or a person must look. It still holds everything
//   ended        done, denied, never_started, released, or abandoned: a read-only one whose run stopped
//                without a result, all its debit counted as spent
//
// Every state but ended holds the branch, the debit and the slots, whatever the clock says: an expiry
// starts recover(), and never frees anything by itself. The supervisor runs recover() each tick
// (supervisor.mjs), so an expired claim is settled or held within RECOVER_MS.
//
// An ended claim's spend counts against its pool until a reading of the pool taken after it ended, which
// has it in. A spend nobody knows (`spend` null) counts at its debit until `settle` gives it.
//
// Each change is made under this computer's claims lock, then the repo's ledger lock (ticket-ledger.mjs),
// always in that order, with the branch's head, the revision, the pool and the slots read again inside
// both. A store that cannot be read refuses every change: it is never taken for an empty one.
//
//   run-claims.mjs reserve <claim.json> --owner <models owner> [--pid <pid>]   takes a claim, printing it as JSON
//   run-claims.mjs run <token> -- <command> [args…]      runs a command under a reserved claim, renewing it
//   run-claims.mjs finish <token> --from <sha> --head <sha> [--spend <window>=<units>,…]   records its result, once
//   run-claims.mjs release <token> --reason <why> [--spend <window>=<units>,…]   ends a claim that never ran, or a
//                                                        held one once a person has looked; --spend none for nothing spent
//   run-claims.mjs settle <token> --spend <window>=<units>,…|none   gives an ended claim's spend, once known
//   run-claims.mjs recover                               settles or holds every expired claim, as each tick does
//   run-claims.mjs list [--json]                         the claims that hold something, or whose spend is not known
//
// Exit 0 done, 2 usage, 3 refused, 4 the claims cannot be read; `run` exits with its command's code.
// Only independent-activity.mjs reserves one: starting coding runs under them is a switch of its own.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { uptime } from 'node:os';
import { parseArgs } from 'node:util';
import { quarantined } from './base-quarantine.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { EXIT_OK, EXIT_REFUSED, EXIT_UNREADABLE, EXIT_USAGE, leaseDir, startTimes } from './leases.mjs';
import { sameHead } from './merge-log.mjs';
import { bootTime } from './pass/shared.mjs';
import { psRows } from './ps-rows.mjs';
import { execGit } from './remote-git.mjs';
import { ledgerPaths } from './ticket-ledger.mjs';
import { claimRoom } from './worker-cap.mjs';
import { endProcs, groupLeft, processRows, runGroup, startsSession } from './worker-stop.mjs';

const RENEW_MS = 15_000;
export const TTL_MS = 60_000;
export const RECOVER_MS = 5 * 60_000;
// How long an ended claim whose spend is known is kept.
const KEEP_ENDED_MS = 7 * 24 * 60 * 60_000;
const LOCK_WAIT_MS = 10_000;
const LOCAL_GIT_MS = 10_000;
const ORIGIN_MS = 20_000;
const PRIVATE = { mode: 0o600, sync: true };

export class ClaimStoreError extends Error {}
class ClaimUsageError extends Error {}

const claimsDir = (dir = leaseDir()) => join(dir, 'claims');
const storeFile = (dir) => join(claimsDir(dir), 'claims.json');
const logFile = (dir) => join(claimsDir(dir), 'claims.log.jsonl');
const iso = (t) => new Date(t).toISOString();
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
const text = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const units = (v) => Number.isFinite(v) && v >= 0;
const isSpend = (v) => isObject(v) && Object.values(v).every(units);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
export const tokenOf = (c) => `${c.id}:${c.epoch}`;
const nameOf = (c) => `${c.ticket} ${c.activity} (claim ${tokenOf(c)})`;
const no = (why) => ({ ok: false, why });

// ---- the store ---------------------------------------------------------------------------------------
const STATES = ['reserved', 'running', 'reconciling', 'held', 'ended'];
const holding = (c) => c.state !== 'ended';
const isClaim = (c) => isObject(c) && text(c.id) && isCount(c.epoch) && STATES.includes(c.state) && text(c.repo) && text(c.repo_dir) && text(c.branch)
  && isSha(c.head) && (text(c.pool) || c.pool === null) && isSpend(c.debit) && isCount(c.slots?.process) && isCount(c.slots?.test) && Number.isInteger(c.owner?.pid)
  && Number.isFinite(Date.parse(c.expires_at)) && (c.state !== 'ended' || (Number.isFinite(Date.parse(c.ended_at)) && (c.spend === null || isSpend(c.spend))));

// The claims in lease folder `dir`, read without a lock. Throws ClaimStoreError where they cannot be read, and
// where the log says there were some and the file is gone.
export function readClaims(dir) {
  const file = storeFile(dir);
  let s;
  try { s = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT' && !existsSync(logFile(dir))) return { v: 1, epoch: 0, claims: [] };
    throw new ClaimStoreError(`the claims ${file} cannot be read (${e.code === 'ENOENT' ? 'the file is gone, though its log is there' : e.message})`);
  }
  if (s?.v !== 1 || !isCount(s.epoch) || !Array.isArray(s.claims) || !s.claims.every(isClaim)) throw new ClaimStoreError(`the claims ${file} cannot be read (not a store of claims)`);
  return s;
}

// fn(store, log) under the host's lock and then the repo's, what it changed on disk before this returns.
function locked(dir, repoDir, fn, now) {
  const held = (what) => ({ waitMs: LOCK_WAIT_MS, timeout: (pid) => new ClaimStoreError(`${what} lock is held by pid ${pid ?? '?'} past ${LOCK_WAIT_MS / 1000}s`) });
  return withDirLock(join(claimsDir(dir), '.lock'), () => withDirLock(ledgerPaths(repoDir).lock, () => {
    const store = readClaims(dir);
    const was = JSON.stringify(store);
    const lines = [];
    const out = fn(store, (event, c, more = {}) => lines.push({ at: iso(now), event, id: c.id, epoch: c.epoch, repo: c.repo, branch: c.branch, ticket: c.ticket, activity: c.activity, ...more }));
    if (JSON.stringify(store) !== was) {
      store.claims = store.claims.filter((c) => holding(c) || c.spend === null || now - Date.parse(c.ended_at) < KEEP_ENDED_MS);
      mkdirSync(claimsDir(dir), { recursive: true, mode: 0o700 });
      writeJsonAtomic(storeFile(dir), store, PRIVATE);
    }
    // The store is the record; a log line that cannot be written loses the line, not the change.
    if (lines.length) try { appendFileSync(logFile(dir), lines.map((l) => `${JSON.stringify(l)}\n`).join(''), { mode: 0o600 }); } catch { /* as above */ }
    return out;
  }, held("the repo's ledger")), held("this computer's claims"));
}

// The claim `token` names, whatever its state, or null: an id and epoch the store no longer pairs is stale.
const claimOf = (store, token) => store.claims.find((c) => tokenOf(c) === token) ?? null;
const STALE = (token) => `claim ${token} is not one this computer holds: it ended, or its epoch is stale`;
const lapsed = (c, now) => now >= Date.parse(c.expires_at);

// fn(claim, log, store) on the claim `token` names, under both locks; refused where there is none.
function change(token, { dir, now }, fn) {
  const seen = claimOf(readClaims(dir), token);
  if (!seen) return no(STALE(token));
  return locked(dir, seen.repo_dir, (store, log) => {
    const c = claimOf(store, token);
    return c ? fn(c, log, store) : no(STALE(token));
  }, now);
}
const end = (c, now, outcome, spend, more = {}) => Object.assign(c, { state: 'ended', ended_at: iso(now), outcome, spend, why: null, ...more });

// ---- taking a claim ----------------------------------------------------------------------------------
// What claims `claims` still take from window `w` ({ window, free, observed_at }) of pool `id`.
function taken(claims, id, w) {
  return claims.filter((c) => c.pool === id).reduce((n, c) => {
    if (holding(c) || c.spend === null) return n + (c.debit[w.window] ?? 0);
    return Date.parse(w.observed_at) > Date.parse(c.ended_at) ? n : n + (c.spend[w.window] ?? 0);
  }, 0);
}

function wantProblem(w) {
  const missing = ['repo', 'repo_dir', 'branch', 'ticket', 'activity', 'revision', 'session', 'worktree', 'runs', ...(w?.pool === null ? [] : ['pool'])].filter((k) => !text(w?.[k]));
  if (missing.length) return `it names no ${missing.join(', ')}`;
  if (!isSha(w.head)) return 'its head is not a full commit SHA';
  const debits = isSpend(w.debit) ? Object.keys(w.debit).length : null;
  if (w.pool === null ? debits !== 0 : !debits) return w.pool === null ? 'it names no pool, and its debit is not empty' : 'its debit gives no units for any window of its pool';
  if (!isCount(w.slots?.process) || w.slots.process < 1 || !isCount(w.slots?.test)) return 'its slots are not whole numbers, at least one process';
  if (w.pr != null && !(isCount(w.pr) && w.pr > 0)) return 'its PR is not a PR number';
  return null;
}

// Takes one claim for `asked` ({ repo, repo_dir, branch, ticket, activity, head, revision, session, worktree,
// runs, pool, debit, slots, pr?, read_only? }), owned by process `pid` until its run acknowledges it. `read(claims)`
// gives the facts as they are now and is called inside both locks: { head, revision, pool: { id, windows:
// [{ window, free, observed_at }] }, slots: { process, test } }, `slots` those this computer has for claims.
// A fact that is missing, or not what `asked` was decided on, refuses it and changes nothing.
//   -> { ok: true, claim, token } | { ok: false, why }
export function reserve(asked, { read, pid = process.pid, dir, now = Date.now(), starts = startsOf }) {
  const bad = wantProblem(asked);
  if (bad) return no(`the claim cannot be taken: ${bad}`);
  // GitHub reads a repo's name in any case, so two spellings of one must meet on its branch.
  const want = { ...asked, repo: asked.repo.toLowerCase() };
  return locked(dir, want.repo_dir, (store, log) => {
    const held = store.claims.filter(holding);
    const same = (c) => c.repo === want.repo && c.ticket === want.ticket && c.activity === want.activity && c.head === want.head;
    const writer = held.find((c) => c.repo === want.repo && c.branch === want.branch);
    if (writer) return no(`${want.branch} is held by ${nameOf(writer)}, ${writer.state}`);
    const twin = held.find(same) ?? store.claims.find((c) => c.outcome === 'done' && same(c));
    if (twin) return no(`${nameOf(twin)} ${holding(twin) ? 'already runs' : 'already did'} this at ${want.head.slice(0, 9)}`);
    let f;
    try { f = read(store.claims); } catch (e) { return no(`the facts it rests on could not be read (${String(e.message).split('\n')[0]})`); }
    if (f?.head !== want.head) return no(`${want.branch} is at ${f?.head?.slice(0, 9) ?? 'no commit that could be read'}, not ${want.head.slice(0, 9)}`);
    if (f.revision !== want.revision) return no(`it was decided on revision ${want.revision}, and ${f.revision ?? 'none'} is in force`);
    const windows = want.pool === null ? [] : f.pool?.id === want.pool ? f.pool.windows ?? [] : [];
    if (want.pool !== null && !windows.length) return no(`pool ${want.pool} has no reading`);
    const unnamed = Object.keys(want.debit).filter((w) => !windows.some((x) => x.window === w));
    if (unnamed.length) return no(`pool ${want.pool} has no ${unnamed.join(', ')} window`);
    for (const w of windows) {
      if (!Number.isFinite(w.free) || !Number.isFinite(Date.parse(w.observed_at))) return no(`pool ${want.pool}'s ${w.window} window has no reading that stands`);
      if (!(w.window in want.debit)) return no(`its debit says nothing of pool ${want.pool}'s ${w.window} window`);
      const left = w.free - taken(store.claims, want.pool, w);
      if (want.debit[w.window] > left) return no(`pool ${want.pool} has ${Math.max(0, left)} left in its ${w.window} window, and this needs ${want.debit[w.window]}`);
    }
    for (const kind of ['process', 'test']) {
      if (!isCount(f.slots?.[kind])) return no(`this computer's ${kind} slots could not be read`);
      const left = claimRoom(f.slots[kind], held, kind);
      if (want.slots[kind] > left) return no(`${left} of ${f.slots[kind]} ${kind} slots are free, and this needs ${want.slots[kind]}`);
    }
    const start = starts([pid]).get(pid);
    if (start == null) return no(`its owner, pid ${pid}, is not running`);
    store.epoch += 1;
    const c = { id: `C-${randomBytes(5).toString('hex')}`, epoch: store.epoch, repo: want.repo, repo_dir: want.repo_dir, branch: want.branch, ticket: want.ticket, activity: want.activity,
      head: want.head, revision: want.revision, pr: want.pr ?? null, session: want.session, worktree: want.worktree, runs: want.runs, pool: want.pool, debit: { ...want.debit },
      slots: { process: want.slots.process, test: want.slots.test }, ...(want.read_only === true ? { read_only: true } : {}), state: 'reserved', owner: { pid, start }, group: null, group_start: null, reserved_at: iso(now), expires_at: iso(now + TTL_MS), acked_at: null, why: null };
    store.claims.push(c);
    log('reserve', c, { pool: c.pool, debit: c.debit, slots: c.slots, owner: c.owner });
    return { ok: true, claim: c, token: tokenOf(c) };
  }, now);
}
const startsOf = (pids) => startTimes(pids, psRows);

// Whether process `pid` is the one that owns claim `c`: its number and its birth.
const owns = (c, pid, starts) => c.owner.pid === pid && starts([pid]).get(pid) === c.owner.start;
const past = (c) => `${nameOf(c)} passed its ${TTL_MS / 1000}s without a renewal, and is reconciled before it goes on`;

// The run of claim `token` says it is up, as process `pid`, which renews it from here on.
export function acknowledge(token, { pid = process.pid, dir, now = Date.now(), starts = startsOf } = {}) {
  return change(token, { dir, now }, (c, log) => {
    if (c.state !== 'reserved') return no(`${nameOf(c)} is ${c.state}, not waiting for its run`);
    if (lapsed(c, now)) return no(past(c));
    const start = starts([pid]).get(pid);
    if (start == null) return no(`pid ${pid} is not running`);
    Object.assign(c, { state: 'running', owner: { pid, start }, acked_at: iso(now), expires_at: iso(now + TTL_MS) });
    log('acknowledge', c, { owner: c.owner });
    return { ok: true, claim: c };
  });
}

// Gives claim `token` another TTL, for the process that owns it and before it has lapsed. `group` is the
// process group its command leads. `lost` is true on a refusal no recovery can undo.
export function renew(token, { pid = process.pid, group = null, dir, now = Date.now(), starts = startsOf } = {}) {
  const r = change(token, { dir, now }, (c) => {
    if (c.state === 'ended') return { ...no(`${nameOf(c)} has ended`), lost: true };
    if (!owns(c, pid, starts)) return { ...no(`${nameOf(c)} is owned by pid ${c.owner.pid}, not ${pid}`), lost: true };
    // Known before the claim is looked at for its age: recover() needs it of a run that then stops renewing.
    if (group && c.group !== group) Object.assign(c, { group, group_start: starts([group]).get(group) ?? null });
    if (!['reserved', 'running'].includes(c.state) || lapsed(c, now)) return no(past(c));
    c.expires_at = iso(now + TTL_MS);
    return { ok: true, claim: c };
  });
  return r.ok || 'lost' in r ? r : { ...r, lost: r.why === STALE(token) };
}

// ---- ending a claim ----------------------------------------------------------------------------------
// Why claim `c` cannot end while `run` (runningOf) is what still runs of it, or null.
const stillRuns = (c, run) => (run === 'gone' ? null : run === 'unknown' ? `whether ${nameOf(c)} still runs could not be read` : `${nameOf(c)} still has a process running`);
// Why `spend` is not one claim `c` can end with, or null: null (not known), {} (nothing spent), or units for
// each window of its debit and no other, as one left out would count as nothing spent.
function spendProblem(c, spend) {
  if (spend === null) return null;
  if (!isSpend(spend)) return 'its spend is not a number of units for each window';
  const names = Object.keys(spend);
  return !names.length || (names.length === Object.keys(c.debit).length && names.every((w) => w in c.debit)) ? null
    : `its spend is for ${names.join(', ')}, and ${nameOf(c)} debits ${Object.keys(c.debit).join(', ')}`;
}

// Records the result of claim `token`'s run, once, and frees what it held: `from` the commit it was built
// from, `head` the one it left. `read()` gives the branch's head now, inside both locks. A run that ended
// and was held (recover) may still give its result, as nothing else has had the branch since; one whose
// claim has ended, or passed to a later one, may not, nor one with anything still running, which may yet
// write: only `pid`, the process giving it, may be the claim's own. `spend` null is not known, and stays counted.
//   -> { ok: true, claim } | { ok: false, why }
export function finish(token, { from, head, spend = null, read, pid = process.pid, dir, now = Date.now(), running = runningOf }) {
  if (!isSha(from) || !isSha(head)) return no('a result names the full commit it was built from and the one it left');
  return change(token, { dir, now }, (c, log) => {
    const bad = spendProblem(c, spend);
    if (bad) return no(bad);
    if (c.state === 'ended') return no(`${nameOf(c)} has ended (${c.outcome}), so its result is not taken`);
    if (!c.acked_at) return no(`${nameOf(c)} was never acknowledged, so it has no result`);
    if (c.state === 'reconciling' || (c.state === 'running' && lapsed(c, now))) return no(past(c));
    if (from !== c.head) return no(`${nameOf(c)} holds ${c.branch} at ${c.head.slice(0, 9)}, and its result was built from ${from.slice(0, 9)}`); // cut-ok: two SHAs
    let at = null;
    try { at = read(c); } catch { /* unread: refused below */ }
    if (at !== head && at !== c.head) return no(`${c.branch} is at ${at?.slice(0, 9) ?? 'no commit that could be read'}, neither where ${nameOf(c)} took it nor where it left it`);
    const left = stillRuns(c, running(c, { self: pid }));
    if (left) return no(left);
    end(c, now, 'done', spend, { result: { from, head } });
    log('finish', c, { from, head, spend });
    return { ok: true, claim: c };
  });
}

// Ends claim `token` without a result. Its own process may end one that was never acknowledged, with
// nothing spent; a person may end a held one with a `reason`, once nothing of its run is left. Ending one
// twice changes nothing.
export function release(token, { reason = null, spend = null, pid = process.pid, dir, now = Date.now(), starts = startsOf, running = runningOf } = {}) {
  return change(token, { dir, now }, (c, log) => {
    if (c.state === 'ended') return { ok: true, claim: c, already: true };
    const bad = spendProblem(c, spend);
    if (bad) return no(bad);
    if (c.state === 'reserved' && !lapsed(c, now) && owns(c, pid, starts)) end(c, now, 'denied', {});
    else if (c.state !== 'held') return no(`${nameOf(c)} is ${c.state}: only one that is held, or that its own process never started, is released`);
    else {
      if (!text(reason)) return no(`${nameOf(c)} is held (${c.why}): say why it can go`);
      const left = stillRuns(c, running(c));
      if (left) return no(left);
      end(c, now, 'released', spend);
    }
    log('release', c, { outcome: c.outcome, spend: c.spend, ...(reason ? { reason } : {}) });
    return { ok: true, claim: c };
  });
}

// Gives the spend of an ended claim that ended without one.
export function settle(token, { spend, dir, now = Date.now() }) {
  if (spend == null) return no('it is given no spend');
  return change(token, { dir, now }, (c, log) => {
    const bad = spendProblem(c, spend);
    if (bad) return no(bad);
    if (c.state !== 'ended') return no(`${nameOf(c)} is ${c.state}: its spend is given as it ends`);
    if (c.spend !== null) return no(`${nameOf(c)}'s spend is already recorded`);
    c.spend = spend;
    log('settle', c, { spend });
    return { ok: true, claim: c };
  });
}

// ---- recovery ----------------------------------------------------------------------------------------
// What still runs of claim `c`: `owner` the process that renews it, `orphan` its session or its command's
// group with nobody renewing, `gone` none of them, `unknown` where the process table cannot be read. An
// owner that is `self`, the process asking, is not counted, nor is a group whose number is another's now
// (worker-stop.mjs groupLeft): its leader is the command itself, known by its birth where that was recorded.
export function runningOf(c, { self = null, rows = processRows, starts = startsOf, bootMs = bootTime(process.env.DESK_BOOT_TIME, Date.now(), uptime()) } = {}) {
  try {
    if (c.owner.pid !== self && starts([c.owner.pid]).get(c.owner.pid) === c.owner.start) return 'owner';
    const table = rows();
    const leads = () => c.group_start == null || starts([c.group]).get(c.group) === c.group_start;
    const left = c.group ? groupLeft({ id: c.group, at: Date.parse(c.acked_at ?? c.reserved_at) || null }, table, { bootMs, leads }) : [];
    return left.length || table.some((r) => startsSession(r.args, c.session)) ? 'orphan' : 'gone';
  } catch { return 'unknown'; }
}

const GIT = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
// Refused while the claim's own repo is under a git stop (base-quarantine.mjs): execGit reads only that of
// the repo this process works in, and claims are every repo's.
function git(c, ...args) {
  const why = quarantined(c.repo_dir);
  if (why) throw new Error(`git not run: ${why}`);
  return String(execGit('git', ['-C', c.worktree, ...args], { ...GIT, alone: true, timeout: args[0] === 'ls-remote' ? ORIGIN_MS : LOCAL_GIT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).trim();
}
export const branchHead = (c) => git(c, 'rev-parse', '--verify', `refs/heads/${c.branch}^{commit}`);
const attempt = (fn) => { try { return fn(); } catch { return 'unknown'; } };

// What claim `c`'s run left: { run (runningOf), started (its session has a start record), worktree (`clean`
// at the head it was claimed at, or `changed`), remote (`still`, its branch on origin holding nothing the
// claimed head does not, or `moved`) }, each `unknown` where it cannot be read. origin is asked only where
// everything else says it never started.
export function evidenceOf(c, { running = runningOf } = {}) {
  const e = { run: running(c), started: 'unknown', worktree: 'unknown', remote: 'unknown' };
  if (c.acked_at || e.run !== 'gone') return e;
  e.started = attempt(() => { try { return readFileSync(c.runs, 'utf8').includes(c.session); } catch (x) { if (x.code === 'ENOENT') return false; throw x; } });
  e.worktree = attempt(() => (git(c, 'symbolic-ref', '--short', 'HEAD') === c.branch && git(c, 'rev-parse', 'HEAD') === c.head && git(c, 'status', '--porcelain') === '' ? 'clean' : 'changed'));
  if (e.started !== false || e.worktree !== 'clean') return e;
  e.remote = attempt(() => {
    const tip = git(c, 'ls-remote', 'origin', `refs/heads/${c.branch}`).split(/\s/)[0];
    if (!tip || tip === c.head) return 'still';
    // A tip this checkout does not have is one the claimed head was not built on.
    try { git(c, 'merge-base', '--is-ancestor', tip, c.head); return 'still'; } catch (x) { if ([1, 128].includes(x.status)) return 'moved'; throw x; }
  });
  return e;
}

// What evidence `e` (evidenceOf) makes of expired claim `c`: an acknowledged run still renewing goes on
// under the same epoch, one proved never to have started ends with nothing spent, and all else is held. A
// read-only one with nothing left running can have left nothing to look at, so it ends too.
//   -> { state, why, outcome?, spend? }
function verdictOf(c, e) {
  if (c.read_only && e.run === 'gone') return { state: 'ended', why: null, ...(c.acked_at ? { outcome: 'abandoned', spend: { ...c.debit } } : {}) };
  if (c.acked_at) {
    if (e.run === 'owner') return { state: 'running', why: null };
    return { state: 'held', why: { orphan: 'its command still runs with nobody renewing it', gone: 'its run stopped without giving a result', unknown: 'whether it still runs could not be read' }[e.run] };
  }
  if (e.run === 'gone' && e.started === false && e.worktree === 'clean' && e.remote === 'still') return { state: 'ended', why: null };
  const said = [
    e.run === 'owner' ? 'the process starting it is still up' : e.run === 'orphan' ? 'its command runs though it never said so' : e.run === 'unknown' && 'whether it runs could not be read',
    e.started === true && 'its start is on record',
    e.worktree === 'changed' && 'its worktree has changed',
    e.remote === 'moved' && 'its branch moved on origin',
  ].filter(Boolean);
  return { state: 'held', why: said.join(', ') || 'whether it started could not be read' };
}

// Reads what became of each claim past its TTL, and of each one held, and settles it (verdictOf). The
// evidence is read outside the locks, with the claim marked reconciling, so nothing it holds can go
// meanwhile. One that fails never keeps the rest from theirs. -> a line for each claim whose state changed.
export function recover({ dir, now = Date.now, evidence = evidenceOf } = {}) {
  const lines = [];
  for (const seen of readClaims(dir).claims) {
    if (!holding(seen) || (['reserved', 'running'].includes(seen.state) && !lapsed(seen, now()))) continue;
    const token = tokenOf(seen);
    try {
      const m = change(token, { dir, now: now() }, (c, log) => {
        if (c.state === 'ended' || (['reserved', 'running'].includes(c.state) && !lapsed(c, now()))) return no('settled meanwhile');
        if (c.state !== 'held' && c.state !== 'reconciling') { log('expire', c, { was: c.state }); c.state = 'reconciling'; }
        return { ok: true, claim: c };
      });
      if (!m.ok) continue;
      const e = evidence(m.claim);
      const r = change(token, { dir, now: now() }, (c, log) => {
        if (!['reconciling', 'held'].includes(c.state)) return no('settled meanwhile');
        const v = verdictOf(c, e);
        if (v.state === c.state && v.why === c.why) return no('as it was');
        if (v.state === 'ended') end(c, now(), v.outcome ?? 'never_started', v.spend ?? {});
        else Object.assign(c, v, v.state === 'running' ? { expires_at: iso(now() + TTL_MS) } : {});
        log(v.state === 'ended' ? 'release' : v.state === 'held' ? 'hold' : 'adopt', c, { evidence: e, ...(v.why ? { why: v.why } : {}) });
        return { ok: true, claim: c };
      });
      if (r.ok) lines.push(`claims: ${nameOf(r.claim)} on ${r.claim.branch} ${{ running: 'goes on', ended: r.claim.outcome === 'abandoned' ? 'stopped without a result, so its branch is free' : 'never started, so all it held is free', held: `is held: ${r.claim.why}` }[r.claim.state]}`);
    } catch (e) { lines.push(`claims: ${nameOf(seen)} could not be reconciled, still holds all it took, and is tried again: ${String(e.message).split('\n')[0]}`); }
  }
  return lines;
}

// The claim that still holds what PR `pr` of `repo` would merge: the PR itself, commit `sha`, or `branch`.
// With `branch` not known, a claim that names no PR may be on it, and counts. Null with none. Throws
// ClaimStoreError.
export const claimOn = ({ repo, pr, sha, branch = null }, { dir } = {}) => readClaims(dir).claims
  .find((c) => holding(c) && c.repo === String(repo).toLowerCase() && (c.pr === Number(pr) || sameHead(c.head, sha) || (branch == null ? c.pr == null : c.branch === branch))) ?? null;

// ---- the command line ----------------------------------------------------------------------------------
// The facts `want` is checked against (reserve's read): the branch's head from its worktree, the pool and the
// revision from `owner`'s Models snapshot (models-store.mjs), and the slots of this computer's worker cap and
// lock less the workers running outside any claim. One that calls no model needs no snapshot.
export async function factsFor(want, owner) {
  const [{ readModels }, { machineCap, otherQueues, runningIn }, E] = await Promise.all([import('./models-store.mjs'), import('./borrow.mjs'), import('./desk-env.mjs')]);
  return (claims) => {
    const m = want.pool === null ? null : readModels(owner);
    if (m && m.state !== 'current') throw new Error(`${owner}'s Models snapshot is ${m.state}`);
    const pool = m?.pools.find((p) => p.id === want.pool);
    const sessions = new Set(claims.filter(holding).map((c) => c.session));
    const loose = otherQueues({}).reduce((n, o) => {
      if (o.error) throw new Error(o.error);
      return n + runningIn(o.q) - Object.values(o.q.tickets ?? {}).filter((t) => t?.state === 'running' && sessions.has(t.session_id)).length;
    }, 0);
    const cap = machineCap();
    return { head: branchHead(want), revision: m ? String(m.rev) : want.revision,
      pool: pool && { id: pool.id, windows: pool.windows.map((w) => ({ window: w.window, observed_at: w.observed_at, free: w.stale || w.used == null || w.limit == null ? null : w.limit - w.used })) },
      slots: { process: cap == null ? null : Math.max(0, cap - Math.max(0, loose)), test: E.testLockSlots() } };
  };
}

// Runs `cmd` under claim `token`, renewed until it ends. The claim is acknowledged and names the command's
// group before the command starts, so a runner that dies at any step leaves none that recover() cannot see.
// A renewal refused because the claim ended or has another owner ends the whole group, waiting `graceMs`
// before it is killed: its branch may be another run's by now. -> the command's exit code, or EXIT_REFUSED
// where it never started.
export async function run(token, cmd, { dir, say = (l) => console.error(l), renewMs = RENEW_MS, graceMs } = {}) {
  const up = acknowledge(token, { dir });
  if (!up.ok) { say(`run-claims: NOT run: ${up.why}`); return EXIT_REFUSED; }
  const keep = (group) => {
    let r;
    try { r = renew(token, { group, dir }); } catch (e) { r = no(e.message); }
    if (!r.ok) say(`run-claims: not renewed: ${r.why}`);
    return r;
  };
  let timer, started = false;
  const code = await runGroup(cmd, { say: (l) => say(`run-claims: ${l}`), ready: (group) => {
    started = keep(group).ok;
    if (started) timer = setInterval(() => {
      if (!keep(group).lost) return;
      clearInterval(timer);
      try { endProcs({ groups: [group], pids: [] }, { graceMs }); } catch (e) {
        say(`run-claims: whether its command ended could not be read (${e.message}), so it is killed`);
        try { process.kill(-group, 'SIGKILL'); } catch { /* already gone */ }
      }
    }, renewMs);
    return started;
  } });
  clearInterval(timer);
  if (!started) say('run-claims: NOT run: its claim could not be renewed as it started');
  return started ? code : EXIT_REFUSED;
}

const USAGE = `usage: run-claims.mjs reserve <claim.json> --owner <models owner> [--pid <pid>]
       run-claims.mjs run <token> -- <command> [args…]
       run-claims.mjs finish <token> --from <sha> --head <sha> [--spend <window>=<units>,…|none]
       run-claims.mjs release <token> --reason <why> [--spend <window>=<units>,…|none]
       run-claims.mjs settle <token> --spend <window>=<units>,…|none
       run-claims.mjs recover
       run-claims.mjs list [--json]`;

function spendOf(v) {
  if (v == null) return null;
  if (v === 'none') return {};
  return Object.fromEntries(v.split(',').map((p) => {
    const m = /^([^=]+)=(\d+(?:\.\d+)?)$/.exec(p.trim());
    if (!m) throw new ClaimUsageError(`--spend is <window>=<units>, a comma between two, or none, not "${v}"`);
    return [m[1], Number(m[2])];
  }));
}

const said = (r) => { if (r.ok) console.log(`${nameOf(r.claim)}: ${r.already ? 'had already ended' : r.claim.outcome}`); else console.error(`run-claims: refused: ${r.why}`); return r.ok ? EXIT_OK : EXIT_REFUSED; };

// Each subcommand: how many arguments it takes, and what it does with that one, the options and the command
// after --. -> exit code
export const SUBCOMMANDS = {
  reserve: { takes: 1, async does({ arg, opt }) {
    if (!opt.owner) throw new ClaimUsageError('reserve needs --owner');
    if (opt.pid != null && !/^[1-9]\d*$/.test(opt.pid)) throw new ClaimUsageError(`--pid is a process id, not "${opt.pid}"`);
    let want;
    try { want = JSON.parse(readFileSync(arg, 'utf8')); } catch (e) { throw new ClaimUsageError(`${arg} could not be read: ${e.message}`); }
    const r = reserve(want, { read: await factsFor(want, opt.owner), pid: opt.pid ? Number(opt.pid) : process.ppid });
    if (!r.ok) return said(r);
    console.log(JSON.stringify({ token: r.token, ...r.claim }));
    return EXIT_OK;
  } },
  run: { takes: 1, does({ arg, command }) {
    if (!command.length) throw new ClaimUsageError('run takes the command to run after --');
    return run(arg, command);
  } },
  finish: { takes: 1, does: ({ arg, opt }) => said(finish(arg, { from: opt.from, head: opt.head, spend: spendOf(opt.spend), read: branchHead })) },
  release: { takes: 1, does: ({ arg, opt }) => said(release(arg, { reason: opt.reason, spend: spendOf(opt.spend), pid: process.ppid })) },
  settle: { takes: 1, does: ({ arg, opt }) => said(settle(arg, { spend: spendOf(opt.spend) })) },
  recover: { takes: 0, does() { for (const l of recover()) console.log(l); return EXIT_OK; } },
  list: { takes: 0, does({ opt }) {
    const rows = readClaims().claims.filter((c) => holding(c) || c.spend === null);
    if (opt.json) { for (const c of rows) console.log(JSON.stringify(c)); return EXIT_OK; }
    const now = Date.now();
    for (const c of rows) {
      const late = ['reserved', 'running', 'reconciling'].includes(c.state) && now - Date.parse(c.expires_at) > RECOVER_MS - TTL_MS;
      console.log([tokenOf(c), c.state === 'ended' ? 'spend not known' : c.state, c.repo, c.branch, c.ticket, c.activity, c.head.slice(0, 9), late ? 'not reconciled within five minutes: is the supervisor running?' : c.why ?? ''].join('\t'));
    }
    if (!rows.length) console.log('no claims');
    return EXIT_OK;
  } },
};

async function cli(argv) {
  const [cmd, ...all] = argv;
  const dash = all.indexOf('--');
  const rest = dash < 0 ? all : all.slice(0, dash), command = dash < 0 ? [] : all.slice(dash + 1); // cut-ok: a list of arguments
  let pos, opt;
  try {
    ({ positionals: pos, values: opt } = parseArgs({ args: rest, allowPositionals: true, strict: true,
      options: { ...Object.fromEntries(['owner', 'pid', 'from', 'head', 'spend', 'reason'].map((k) => [k, { type: 'string' }])), json: { type: 'boolean' } } }));
  } catch (e) { throw new ClaimUsageError(e.message); }
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) throw new ClaimUsageError(cmd ? `unknown command "${cmd}"` : 'which command?');
  const { takes, does } = SUBCOMMANDS[cmd];
  if (pos.length !== takes) throw new ClaimUsageError(`${cmd} takes ${takes ? 'one argument' : 'no argument'}`);
  return does({ arg: pos[0], opt, command });
}

// Never a top-level await: factsFor imports models-store.mjs, which imports this file through usage-ledger.mjs,
// so it would wait on itself and the command would exit 13.
if (isMain(import.meta.url, process.argv[1])) cli(process.argv.slice(2)).catch((e) => {
  if (!(e instanceof ClaimUsageError || e instanceof ClaimStoreError)) throw e;
  console.error(`run-claims: ${e.message}`);
  if (e instanceof ClaimUsageError) console.error(USAGE);
  return e instanceof ClaimUsageError ? EXIT_USAGE : EXIT_UNREADABLE;
}).then((code) => process.exit(code));
