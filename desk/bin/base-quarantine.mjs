#!/usr/bin/env node
// The repository's git stop: set when a format or codegen command on a batch base left something in the
// repository desk could not put back (a hook, a git config key, a nested repository, the base worktree's
// `.git` pointer or its HEAD: base-format.mjs runBaseFormat's `stop` outcome). Those are read by every git
// call in any checkout of the repository, with the pass's environment, so while the stop is set:
// base-sync.mjs syncBase and ensureBaseWorktree run no git (which holds the pass's sync, the base gate,
// the merge driver's sync and the format settle), and the pass starts no worker. One needs-you item says
// so, and only the person clears it, once they have checked the repository by hand:
//   node base-quarantine.mjs clear      removes the stop and its needs-you item
//   node base-quarantine.mjs show       prints it, or nothing
// It is kept per repository (the repo's state directory, beside needs-you's asks), not per batch, as
// every batch's checkouts share the repository's hooks and config. One that cannot be read holds as one set.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoStateOf, stateDir } from './desk-env.mjs';
import { removeAsk } from './asks.mjs';

const BIN = fileURLToPath(new URL('.', import.meta.url));
const FILE = 'base-quarantine.json';
export const quarantinePath = (state) => join(repoStateOf(state), FILE);

// -> the stop ({ at, branch, path, why, ask? }), or null where none is set. One there but unreadable is a
// stop all the same, with why saying so.
export function readQuarantine(state) {
  const p = quarantinePath(state);
  let raw;
  try { raw = readFileSync(p, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? null : { why: `${p} could not be read (${e.message})` }; }
  try {
    const r = JSON.parse(raw);
    return r && typeof r === 'object' && !Array.isArray(r) ? r : { why: `${p} does not hold a record` };
  } catch (e) { return { why: `${p} does not parse (${e.message})` }; }
}
export function writeQuarantine(state, rec) {
  const p = quarantinePath(state);
  mkdirSync(repoStateOf(state), { recursive: true });
  writeFileSync(`${p}.tmp`, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(`${p}.tmp`, p);
}
// The line a refused git call or spawn says, or null where no stop is set.
export function quarantineLine(rec, state) {
  if (!rec) return null;
  return `desk stopped git in this repository${rec.at ? ` at ${rec.at}` : ''}: ${rec.why ?? 'no reason recorded'}. Check the repository's hooks, git config and ${rec.path ?? 'base worktree'} by hand, then clear it with: node ${join(BIN, 'base-quarantine.mjs')} clear (${quarantinePath(state)})`;
}
// The stop's line for the state directory the process runs in (desk-env stateDir), or null. With no
// state directory to read, nothing is stopped: no pass runs there to have set one.
export function quarantined(state = null) {
  let s = state;
  if (!s) { try { s = stateDir(); } catch { return null; } }
  return quarantineLine(readQuarantine(s), s);
}

function main(argv) {
  const state = stateDir();
  const rec = readQuarantine(state);
  if (argv[0] === 'show') { if (rec) console.log(quarantineLine(rec, state)); return 0; }
  if (argv[0] === 'clear') {
    if (!rec) { console.log('no git stop is set'); return 0; }
    if (Number.isInteger(rec.ask)) { try { removeAsk(repoStateOf(state), rec.ask); } catch (e) { console.error(`its needs-you item ${rec.ask} could not be taken off: ${e.message}`); } }
    rmSync(quarantinePath(state), { force: true });
    console.log(`cleared: ${rec.why ?? 'the git stop'}`);
    return 0;
  }
  console.error('usage: base-quarantine.mjs show|clear');
  return 2;
}
let direct = false;
try { direct = realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { /* imported */ }
if (direct) process.exit(main(process.argv.slice(2)));
