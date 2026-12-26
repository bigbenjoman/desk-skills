// Git LFS: whether a checkout declares LFS-tracked files, and whether a ticket's worktree needs the
// real files rather than pointer text. setup-worktree.sh checks a worktree out with pointers and pulls
// the files only where lfsNeeded says so; a cloud session's brief tells it to pull them (LFS_PULL).
//
//   node lfs.mjs need <triage record>      exit 0 printing why the ticket needs the files, else exit 1
//   node lfs.mjs in-use <dir> [<ref>]      exit 0 printing each .gitattributes declaring LFS, else exit 1;
//                                          the working tree without a ref
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ticketNeeds } from './ticket-needs.mjs';

// Why a ticket's build or tests read LFS files, from its triage record, or null: those that run the app
// (ticketNeeds) do.
export function lfsNeeded(rec) {
  const n = ticketNeeds(rec);
  if (n.browser) return 'triage says it renders';
  if (n.db) return 'triage says it needs a database';
  if (n.services.length) return 'triage says it needs local services';
  return null;
}

// A .gitattributes line assigning the LFS filter: a pattern, then `filter=lfs` as an attribute of its
// own. A comment line, or `filter=lfs` inside another word, is not one.
const DECLARES = '^[[:space:]]*[^#[:space:]].*[[:space:]]filter=lfs([[:space:]]|$)';

// The .gitattributes files at `ref` (the working tree when null) in the repository at `dir` that
// declare LFS, as repo-relative paths.
export function lfsAttributes(dir, ref = null) {
  const r = spawnSync('git', ['-C', dir, 'grep', '-l', '-E', '-e', DECLARES, ...(ref ? [ref] : []), '--', '.gitattributes', ':(glob)**/.gitattributes'], { encoding: 'utf8' });
  if (r.status !== 0) return [];
  return r.stdout.split('\n').filter(Boolean).map((l) => (ref && l.startsWith(`${ref}:`) ? l.slice(ref.length + 1) : l));
}

export const lfsInUse = (dir, ref = null) => lfsAttributes(dir, ref).length > 0;

// The cloud brief's step for a repository lfsInUse finds: a session's checkout holds pointer text until
// it pulls.
export const LFS_PULL = 'This repository keeps files in Git LFS (its `.gitattributes` declares `filter=lfs`), and your checkout may hold pointer text in their place: ' +
  'before you build or test, run `git lfs install && git lfs pull` (install `git-lfs` first if `git lfs version` fails), so you work on the real files.';

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  need(record) {
    let rec = null;
    try { rec = JSON.parse(readFileSync(record, 'utf8')); } catch { /* no record: nothing says it needs them */ }
    const why = lfsNeeded(rec);
    if (why) console.log(why);
    return why ? 0 : 1;
  },
  'in-use'(dir, ref) {
    const files = lfsAttributes(dir, ref ?? null);
    for (const f of files) console.log(f);
    return files.length ? 0 : 1;
  },
};
if (isMain) {
  const [cmd, arg, ref] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !arg) { console.error('usage: lfs.mjs need <triage record> | lfs.mjs in-use <dir> [<ref>]'); process.exit(2); }
  process.exit(SUBCOMMANDS[cmd](arg, ref));
}
