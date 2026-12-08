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
import { readFileSync, realpathSync, rmSync } from 'node:fs';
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

// -> the stop ({ at, branch, path, why, ask? }), or null where none is set. One there but unreadable is a
// stop all the same, with why saying so; with none, an uncleared `stop` run record is one.
export function readQuarantine(state) {
  const p = quarantinePath(state);
  let raw;
  try { raw = readFileSync(p, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') return { why: `${p} could not be read (${e.message})` };
    const [run] = stopRuns(state);
    return run ? { at: run[1].at ?? null, why: run[1].why ?? 'a format or codegen run left the repository not as before', fallback: true } : null;
  }
  try {
    const r = JSON.parse(raw);
    return r && typeof r === 'object' && !Array.isArray(r) ? r : { why: `${p} does not hold a record` };
  } catch (e) { return { why: `${p} does not parse (${e.message})` }; }
}
// Writes the stop, first undoing what could keep it from being written (a directory in its place, a
// read-only or flagged state directory). Throws where it still cannot be.
export function writeQuarantine(state, rec) {
  const p = quarantinePath(state);
  try { writeJsonAtomic(p, rec); return; } catch { /* unlocked and tried again below */ }
  rmSync(p, { recursive: true, force: true });
  const dir = openDir(dirname(p));
  unflag(p);
  try { writeJsonAtomic(p, rec); } finally { putMode(dir); }
}
// The line a refused git call or pass says, or null where no stop is set.
export function quarantineLine(rec, state) {
  if (!rec) return null;
  return `desk stopped git in this repository${rec.at ? ` at ${rec.at}` : ''}: ${rec.why ?? 'no reason recorded'}. Check the repository's hooks, git config and ${rec.path ?? 'base worktree'} by hand, then clear it with: node ${join(BIN, 'base-quarantine.mjs')} clear (${quarantinePath(state)})`;
}
// Raises the stop's one needs-you item (the same text each pass, so asks.mjs keeps it one) and keeps its
// id on the stop, so clearing it takes the item off too. -> { line, error? }
export function raiseStop(state, rec) {
  const line = quarantineLine(rec, state);
  if (!line) return { line };
  try {
    const { id } = addAsk(repoStateOf(state), line, Date.now(), { kind: 'security' });
    if (rec.at && !rec.fallback && rec.ask !== id) writeQuarantine(state, { ...rec, ask: id });
    return { line };
  } catch (e) { return { line, error: String(e.message).split('\n')[0] }; }
}
// The stop's line for the state directory the process runs in (desk-env stateDir), or null. With no
// state directory to read, nothing is stopped: no pass runs there to have set one.
export function quarantined(state = null) {
  let s = state;
  if (!s) { try { s = stateDir(); } catch { return null; } }
  return quarantineLine(readQuarantine(s), s);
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

function main(argv) {
  const state = stateDir();
  if (argv[0] === 'show') { const line = quarantined(state); if (line) console.log(line); return 0; }
  if (argv[0] === 'clear') { console.log(clear(state)); return 0; }
  console.error('usage: base-quarantine.mjs show|clear');
  return 2;
}
let direct = false;
try { direct = realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { /* imported */ }
if (direct) process.exit(main(process.argv.slice(2)));
