// The pass's kept PR reads (pr-changes.mjs, pr-lists.mjs) for the scripts it starts: queue.mjs, intake.mjs,
// the triage-rules.mjs intake runs, and gate.mjs held. A step the pass tries again every pass, such as a
// refused admit or move, runs in one of these, and would otherwise read the same unchanged PRs from GitHub
// each time. Every script the pass's runner starts is given them (pass.mjs confirming), so a new one only
// has to read its PRs here. One that outlives the pass (the merge driver, the base gate, a worker) reads
// GitHub itself.
//
// The pass names its cache directory in CHILD_ENV (childEnv), with what it has written to GitHub so far,
// which is read live here as it is there. Set only for a pass that keeps reads: with mirror reads off, and
// started by the supervisor. A script run any other way reads GitHub itself. A read is answered from what is
// kept only on a change read under PROVEN_MS old, and kept in the same files, so the pass, its next one and
// their scripts share it. A step that then writes to the PR reads it live first.
import { spawnSync } from 'node:child_process';
import { CHILD_ENV, keptByPass, readsOfPass } from './pr-changes.mjs';
import { listsPath, prLists } from './pr-lists.mjs';

export { CHILD_ENV };

// What a pass adds to the environment of a script it starts: its cache directory `dir` and its kept reads
// `kept` (keptReads), or nothing for a pass that keeps none.
export const childEnv = (dir, kept) => (dir && kept ? { [CHILD_ENV]: JSON.stringify({ dir, written: kept.written() }) } : {});

// Ended after this, so a hung call cannot hold the pass that waits on the script.
const TIMEOUT_MS = 2 * 60 * 1000;
const ghRun = (args, opts) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: TIMEOUT_MS, killSignal: 'SIGKILL', ...opts });

// The reads for a script a pass started, or null for any other. `own()` is this repo (owner/name).
//   view(n, fields)      -> this repo's PR n, { <field>: value }; throws where it is unread
//   gh(args)             -> what `gh args` prints, or null where it failed
//   inState(repo, state) -> prLists' inState of `repo`; throws where they are unread
export function childReads(own, { env = process.env, run = ghRun } = {}) {
  const set = readsOfPass(env);
  if (!set) return null;
  const live = (what, args, opts) => {
    const r = run(args, opts);
    if (r.status !== 0) throw new Error(`${what}: ${String(r.stderr || r.error?.message || 'gh failed').trim().split('\n').pop()}`);
    return String(r.stdout ?? '').trim();
  };
  const repos = new Map();
  const of = (repo) => {
    if (!repos.has(repo)) {
      const reads = keptByPass(repo, { env, run });
      repos.set(repo, { reads, lists: prLists({ repo, path: listsPath(set.dir, repo), changes: reads.changes, run: live }) });
    }
    return repos.get(repo);
  };
  const ask = (repo, args) => of(repo).reads.through(args, (a) => live(`gh ${a.slice(0, 3).join(' ')}`, a), { proven: true });
  return {
    view(n, fields) { const repo = own(); return JSON.parse(ask(repo, ['pr', 'view', String(n), '--repo', repo, '--json', fields])); },
    gh(args) { try { return ask(args[args.indexOf('--repo') + 1], args); } catch { return null; } },
    inState: (repo, state) => of(repo).lists.inState(state),
  };
}
