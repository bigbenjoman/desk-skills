#!/usr/bin/env node
// Which of a ready PR's red checks are red only because its base was, the base green since: the
// merge driver's read (merge-driver.sh stale_base), before it re-runs a red PR, of the predicate the
// pass's fix tries and outage step use (fix-tries.mjs staleChecks, over base-reads.mjs). A re-run
// replays the PR's old merge commit on the red base and fails the same way, so the driver updates the
// branch from the base instead.
//
//   node stale-base.mjs <owner/repo> <base branch> <ticket key> <head sha>   with the red checks on stdin, one a line:
//                                                                             its name, or its name, a tab and its run id
//
// Decides as the pass does (fix-tries.mjs staleCall), from the ticket's base red hold and base_refresh
// (DESK_QUEUE's): exit 0 printing the stale names, one a line, to update the branch from; exit 3 while
// an update made at this head waits for its new head (no rerun); exit 1 for the usual way (none stale,
// the base unread, or an update at this head refused or long past); exit 2 on a usage error.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  makeBaseReads,
  openBaseDisk,
} from './base-reads.mjs';
import { cacheDir, configValues, repoStateOf, stateDir } from './desk-env.mjs';
import { parseOperatorChecks, staleCall, workerChecks } from './fix-tries.mjs';
import { readWorkflows, workflowsCache } from './gate.mjs';

const [repo, branch, key, head] = process.argv.slice(2);
if (!repo || !branch || !key || !/^[0-9a-f]{40}$/.test(head ?? '')) {
  console.error('usage: stale-base.mjs <owner/repo> <base branch> <ticket key> <head sha>  (red check names on stdin)');
  process.exit(2);
}
// Each line a check's name, or `<name>\t<run id>`, whose failing steps can then be read (fix-tries.mjs staleChecks).
let names = [];
try {
  const rows = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [name, runId] = l.split('\t'); return runId ? { name, runId } : { name }; });
  names = [...new Map(rows.map((f) => [f.name, f])).values()];
} catch { /* none */ }
let t = { key };
try { t = JSON.parse(readFileSync(process.env.DESK_QUEUE ?? '', 'utf8')).tickets?.[key] ?? t; } catch { /* no hold to read */ }
const gh = (args) => {
  try { return { ok: true, out: execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
  catch (e) { return { ok: false, code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() }; }
};
// The repo's disk of base reads, which the pass shares; none outside a state folder.
let repoState = null;
try { repoState = repoStateOf(stateDir()); } catch { /* no state dir: nothing kept */ }
const disk = openBaseDisk(repoState);
process.on('exit', () => disk.save());
// The base's workflow files, for which `<caller> / <job>` checks run the base's own jobs (calledJob).
const workflows = () => readWorkflows({ repo, ref: branch, run: (args) => { const r = gh(args); if (!r.ok) throw new Error(r.out); return r.out; }, cache: workflowsCache(cacheDir) });
const reads = makeBaseReads({ gh, repo, branch, disk, workflows }).forHead(head);
// Only the checks a worker fixes, as the pass hands staleBase (fix-tries.mjs workerChecks): a red §4 Check
// builds, Checks workers can't fix or Pre-merge steps check is a person's or the pass's, so it neither is
// stale nor holds the update off. Its steps come from the jobs list the base reads already make.
const row = (id) => { try { return parseOperatorChecks(configValues(id)).checks; } catch { return []; } };
names = workerChecks(names, { builds: row('check-builds'), operator: row('operator-checks'), premerge: row('pre-merge-steps'), steps: (f) => reads.failingSteps(f) });
const c = staleCall(t, head, names, reads, { base: branch });
if (c?.call === 'wait') { console.log(c.why); process.exit(3); }
if (c?.call !== 'refresh') process.exit(1);
for (const n of c.checks) console.log(n);
