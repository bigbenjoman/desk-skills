#!/usr/bin/env node
// The repository's git stop: set when a format or codegen command on a batch base left something in the
// repository desk could not put back (a hook, a git config key, a nested repository, the base worktree's
// `.git` pointer or its HEAD: base-format.mjs runBaseFormat's `stop` outcome). Any git call in any
// checkout of the repository would run what it left, so while the stop is set:
//  - the pass runs nothing: it keeps one needs-you item raised and ends (pass.mjs endOnGitStop), so it
//    starts no worker, base gate, audit or sync;
//  - every git call desk's scripts make through remote-git.mjs execGit is refused, base-sync.mjs syncBase
//    and ensureBaseWorktree refuse too, and the merge driver's loop holds (merge-driver.sh).
// Only the person clears it, once they have checked the repository by hand:
//   node base-quarantine.mjs clear      removes the stop and its needs-you item
//   node base-quarantine.mjs show       prints it, or nothing
// It is kept per repository (the repo's state directory, beside needs-you's asks), as every batch's
// checkouts share the repository's hooks and config. One that cannot be read holds as one set. Where it
// could not be written at all, the batch's base-format.json record of that run, outcome `stop`, holds in
// its place (fail closed), until `clear` marks it cleared.
// A pending stop (holdPending) is written before the commands run, while the state directory is still
// desk's alone, and taken off (releasePending) only once the run ended in no stop: so a run that keeps the
// stop from being written after it, or never returns, leaves the pending one standing. Until its `until`
// it holds every other process's git (a sibling batch's pass, the merge driver) with no needs-you item, as
// the run may still be going; past it, it is a stop like any other. The process that wrote it is not held.
import { randomBytes } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoStateOf, stateDir } from './desk-env.mjs';
import { addAsk, removeAsk } from './asks.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { openDir, putMode, unflag } from './unlock-path.mjs';

const BIN = fileURLToPath(new URL('.', import.meta.url));
const FILE = 'base-quarantine.json';
// base-format.mjs's record of its runs, in the batch's state directory, read here as a fallback.
const RUNS = 'base-format.json';
export const quarantinePath = (state) => join(repoStateOf(state), FILE);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
// The batch's base-format runs that ended in a stop and are not cleared. -> [[id, rec]]
const stopRuns = (state) => {
  let runs;
  try { runs = readJson(join(state, RUNS)); } catch { return []; }
  return Object.entries(runs && typeof runs === 'object' ? runs : {}).filter(([, r]) => r?.outcome === 'stop' && !r.cleared);
};

// This process's token on a pending stop it wrote, so its own run's git is not held by it.
const OWN = randomBytes(8).toString('hex');

// The stop file as it is: { rec } | { missing: true } | { rec: { why } } where it cannot be read.
function readFile(p) {
  let raw;
  try { raw = readFileSync(p, 'utf8'); } catch (e) {
    return e.code === 'ENOENT' ? { missing: true } : { rec: { why: `${p} could not be read (${e.message})` } };
  }
  try {
    const r = JSON.parse(raw);
    return { rec: r && typeof r === 'object' && !Array.isArray(r) ? r : { why: `${p} does not hold a record` } };
  } catch (e) { return { rec: { why: `${p} does not parse (${e.message})` } }; }
}

// -> the stop ({ at, branch, path, why, ask?, live? }), or null where none is set. One there but unreadable
// is a stop all the same, with why saying so; with none, an uncleared `stop` run record is one. A pending
// stop is none to the process that wrote it, `live` (git held, no needs-you item) to any other until its
// `until`, and a stop past it.
export function readQuarantine(state, now = Date.now()) {
  const p = quarantinePath(state);
  const f = readFile(p);
  if (f.missing) {
    const [run] = stopRuns(state);
    return run ? { at: run[1].at ?? null, why: run[1].why ?? 'a format or codegen run left the repository not as before', fallback: true } : null;
  }
  const r = f.rec;
  if (r.pending !== true) return r;
  if (r.token === OWN) return null;
  const until = Date.parse(r.until ?? '');
  if (until > now) return { ...r, live: true, why: `a format or codegen run on ${r.branch ?? 'a batch base'} started at ${r.at ?? '(unknown)'} is running, so desk runs no git in this repository until it ends (by ${r.until})` };
  return { ...r, why: `a format or codegen run on ${r.branch ?? 'a batch base'} started at ${r.at ?? '(unknown)'} never ended (it was due to by ${r.until ?? '(unknown)'}), so what it left was never checked` };
}
// Writes the pending stop before a run (`rec`: { at, branch, path, until }), only where no record is there:
// another batch's run holding it, or a stop, is never replaced. Throws where it cannot be written, with
// `code` EEXIST where a record is already there.
export function holdPending(state, rec) {
  const p = quarantinePath(state);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${OWN}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...rec, pending: true, token: OWN }, null, 2)}\n`);
  // A hard link is made only where nothing is at `p`, in one step, so two runs cannot both hold it.
  try { linkSync(tmp, p); } finally { rmSync(tmp, { force: true }); }
}
// Takes off the pending stop this process wrote, once its run ended in no stop. Any other record (a stop,
// another process's pending one) is left. -> true where it took one off. Throws where it could not.
export function releasePending(state) {
  const p = quarantinePath(state);
  const f = readFile(p);
  if (f.missing || f.rec.pending !== true || f.rec.token !== OWN) return false;
  rmSync(p, { force: true });
  return true;
}
// Writes the stop, first undoing what could keep it from being written (a directory in its place, a
// read-only or flagged state directory). Throws where it still cannot be.
// The record there now (a pending stop) stays until the new one replaces it in one rename: only a
// directory in its place is removed.
export function writeQuarantine(state, rec) {
  const p = quarantinePath(state);
  try { writeJsonAtomic(p, rec); return; } catch { /* unlocked and tried again below */ }
  try { if (lstatSync(p).isDirectory()) rmSync(p, { recursive: true, force: true }); } catch { /* not there */ }
  const dir = openDir(dirname(p));
  unflag(p);
  try { writeJsonAtomic(p, rec); } finally { putMode(dir); }
}
// What a format or codegen run does on finding the stop set where it starts (ensureBaseWorktree's
// `stopped`, or holdPending's EEXIST), taken after the pass's own read at its start: another batch's
// live pending stop, or none any more, is `held` (nothing ran, nothing is recorded, the next pass reads it
// again); a full stop is `gitstop`, which ends the pass on it (pass.mjs endOnGitStop) before anything is
// recorded, so it never spends the red spell's one try.
// -> { outcome: 'held', why } | { outcome: 'gitstop', rec, why }
export function stoppedOutcome(state, why = null) {
  const rec = readQuarantine(state);
  if (!rec) return { outcome: 'held', why: why ?? 'the repository\'s git stop was taken off while this run started' };
  return rec.live ? { outcome: 'held', why: rec.why } : { outcome: 'gitstop', rec, why: rec.why };
}
// The line a refused git call or pass says, or null where no stop is set.
export function quarantineLine(rec, state) {
  if (!rec) return null;
  if (rec.live) return `desk holds git in this repository: ${rec.why}`;
  return `desk stopped git in this repository${rec.at ? ` at ${rec.at}` : ''}: ${rec.why ?? 'no reason recorded'}. Check the repository's hooks, git config and ${rec.path ?? 'base worktree'} by hand, then clear it with: node ${join(BIN, 'base-quarantine.mjs')} clear (${quarantinePath(state)})`;
}
// Raises the stop's one needs-you item (the same text each pass, so asks.mjs keeps it one) and keeps its
// id on the stop, so clearing it takes the item off too. -> { line, error? }
export function raiseStop(state, rec) {
  const line = quarantineLine(rec, state);
  // A live pending stop is a run going on, not yet the person's.
  if (!line || rec.live) return { line };
  try {
    const { id } = addAsk(repoStateOf(state), line, Date.now(), { kind: 'security' });
    if (rec.at && !rec.fallback && rec.ask !== id) {
      const { why, live, ...kept } = rec;
      writeQuarantine(state, { ...(rec.pending ? kept : rec), ask: id });
    }
    return { line };
  } catch (e) { return { line, error: String(e.message).split('\n')[0] }; }
}
// The stop's line for the state directory the process runs in (desk-env stateDir), or null. With no
// state directory to read, nothing is stopped: no pass runs there to have set one.
// `live` false leaves out a live pending stop: one git call partway through an operation that started
// before the run is not refused by it (its refusal would read as that operation's own failure); a live
// one holds only where an operation starts (a pass, a sync, a base worktree, the merge driver's loop).
export function quarantined(state = null, { live = true } = {}) {
  let s = state;
  if (!s) { try { s = stateDir(); } catch { return null; } }
  const rec = readQuarantine(s);
  return !live && rec?.live ? null : quarantineLine(rec, s);
}

function clear(state) {
  const rec = readQuarantine(state);
  if (!rec) return 'no git stop is set';
  if (Number.isInteger(rec.ask)) { try { removeAsk(repoStateOf(state), rec.ask); } catch (e) { console.error(`its needs-you item ${rec.ask} could not be taken off: ${e.message}`); } }
  rmSync(quarantinePath(state), { recursive: true, force: true });
  const runs = stopRuns(state);
  if (runs.length) {
    const all = readJson(join(state, RUNS));
    for (const [id] of runs) all[id] = { ...all[id], cleared: new Date().toISOString() };
    writeJsonAtomic(join(state, RUNS), all);
  }
  return `cleared: ${rec.why ?? 'the git stop'}`;
}

// What each subcommand runs, given the state directory.
export const SUBCOMMANDS = {
  show(state) { const line = quarantined(state); if (line) console.log(line); },
  clear(state) { console.log(clear(state)); },
};

function main([cmd]) {
  const state = stateDir();
  if (Object.hasOwn(SUBCOMMANDS, cmd)) { SUBCOMMANDS[cmd](state); return 0; }
  console.error('usage: base-quarantine.mjs show|clear');
  return 2;
}
let direct = false;
try { direct = !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { /* imported */ }
if (direct) process.exit(main(process.argv.slice(2)));
