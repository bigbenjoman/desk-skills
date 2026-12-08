// Git LFS: whether a checkout declares LFS-tracked files, and whether a ticket's worktree needs the
// real files rather than pointer text. setup-worktree.sh checks a worktree out with pointers and pulls
// the files only where lfsNeeded says so; a cloud session's brief tells it to pull them (LFS_PULL).
//
//   node lfs.mjs need <triage record>   exit 0 printing why the ticket needs the files, else exit 1
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Why a ticket's build or tests read LFS files, from its triage record, or null. Those that run the app
// do: it renders (or is lane D), needs a database, or needs §4 Local services, as cloudNeeds reads them.
export function lfsNeeded(rec) {
  if (rec?.lane === 'D' || rec?.renders === true) return 'triage says it renders';
  if (rec?.needs_db === true) return 'triage says it needs a database';
  if (Array.isArray(rec?.needs_services) && rec.needs_services.some((s) => String(s ?? '').trim())) return 'triage says it needs local services';
  return null;
}

// Whether any .gitattributes at `ref` in the repository at `dir` declares `filter=lfs`.
export function lfsInUse(dir, ref = 'HEAD') {
  const r = spawnSync('git', ['-C', dir, 'grep', '-q', '-e', 'filter=lfs', ref, '--', '.gitattributes', ':(glob)**/.gitattributes'], { stdio: 'ignore' });
  return r.status === 0;
}

// The cloud brief's step for a repository lfsInUse finds: a session's checkout holds pointer text until
// it pulls.
export const LFS_PULL = 'This repository keeps files in Git LFS (its `.gitattributes` declares `filter=lfs`), and your checkout may hold pointer text in their place: ' +
  'before you build or test, run `git lfs install && git lfs pull` (install `git-lfs` first if `git lfs version` fails), so you work on the real files.';

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== 'need' || !file) { console.error('usage: lfs.mjs need <triage record>'); process.exit(2); }
  let rec = null;
  try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch { /* no record: nothing says it needs them */ }
  const why = lfsNeeded(rec);
  if (why) console.log(why);
  process.exit(why ? 0 : 1);
}
