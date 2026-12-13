#!/usr/bin/env node
// The one live read of a PR before a write to it: run with DESK_GH_CONFIRM=1, so desk's gh wrapper
// sends it whatever the machine's budget holds and the GitHub call log marks its line `confirm: true`
// (gh-calls.mjs). A verdict the gate reached on the GitHub mirror's copy (mirror/reads.mjs) is never
// merged on that copy alone: this read gives the head the merge is pinned to, and says whether the PR's
// draft state, review decision or checks moved since the copy the verdict rests on.
//
//   node gh-confirm.mjs merge <PR> <sha> [--state <json>] [--base <branch>] [--ticket <key>] [--repo <owner/name>]
//     before the merge driver merges PR at <sha> (the head its gate read): one live read, then
//       exit 0  `ok\t<head>`        open at <sha>, nothing moved: merge pinned to it
//       exit 3  `moved\t<head>`     open at another head: not merged on a verdict for <sha>
//               `changed\t<why>`    open at <sha>, but a draft, closed, its review decision changed or
//                                   a check failed since the PR's state the loop read (--state, merge-driver.sh
//                                   pr_state), or it targets another branch than --base (GitHub pins a
//                                   merge to its head, never to its target): not merged on that verdict
//       exit 4  `unread\t<why>`     the read failed, or this script did
//       exit 5  `merged\t<line>`    GitHub already shows it merged: recorded in the merge log as
//                                   recordOutside records it, and not merged again
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { failedChecks, normaliseRollup } from './gate.mjs';
import { ghMerged, recordOutside, sameHead } from './merge-log.mjs';

export const CONFIRM_ENV = Object.freeze({ DESK_GH_CONFIRM: '1' });

// The PR as GitHub has it now, read once as a confirming read: ghMerged's answer with `more`, or null.
export const confirmPr = (repo, pr, { env = process.env, run } = {}) =>
  ghMerged(repo, pr, { more: true, env: { ...env, ...CONFIRM_ENV }, ...(run ? { run } : {}) });

// The checks failed on their latest run, as the gate judges them (gate.mjs failedChecks), from
// statusCheckRollup nodes.
export const failedNames = (nodes) => failedChecks(normaliseRollup(nodes));
// The checks failed in `nodes` that are not among `before`, names failed when the decision was made.
export const newlyFailed = (before, nodes) => {
  const was = new Set(before);
  return failedNames(nodes).filter((n) => !was.has(n));
};
// A pr_state `checks` entry (merge-driver.sh pr_state: a JSON array of type, name, workflow, status,
// conclusion or state, link, startedAt, completedAt) back as the rollup node it was read from.
const nodeOf = (s) => {
  let c; try { c = JSON.parse(s); } catch { return null; }
  if (!Array.isArray(c)) return null;
  const [type, name, workflowName, status, conclusion, link, startedAt, completedAt] = c;
  return type === 'StatusContext'
    ? { context: name, state: conclusion, targetUrl: link }
    : { name, workflowName, status, conclusion, detailsUrl: link, startedAt, completedAt };
};

// Why the live read `g` differs from `state` (the PR as the loop read it) in what a merge rests on, or null.
export function changedFrom(g, state) {
  if (g.state && g.state !== 'OPEN') return `it is ${String(g.state).toLowerCase()}`;
  if (g.draft) return 'it is a draft';
  if (!state) return null;
  const was = state.review || 'NONE';
  if ((g.review || 'NONE') !== was) return `its review decision is ${g.review || 'NONE'}, not ${was}`;
  // Already failed: as the gate judged the checks its verdict rests on (`failed`, its checksFailed),
  // which a list holding only the first page of a PR's checks would miss; else as the loop's list read them.
  const before = Array.isArray(state.failed) ? state.failed
    : failedNames((Array.isArray(state.checks) ? state.checks : []).map(nodeOf).filter(Boolean));
  const now = newlyFailed(before, g.rollup ?? []);
  return now.length ? `${now.join(', ')} failed` : null;
}

// What the merge driver does with PR at `sha`, from one confirming read. -> { code, line }
export function beforeMerge({ repo, pr, sha, state = null, base = null, ticket = null, read = confirmPr, path }) {
  const g = read(repo, pr);
  if (!g) return { code: 4, line: `unread\tGitHub could not be read for PR #${pr}` };
  if (g.merged) {
    const o = recordOutside({ repo, pr, sha, ticket, read: () => g, ...(path ? { path } : {}) });
    return { code: 5, line: `merged\t${o.line}` };
  }
  if (!sameHead(g.head, sha)) return { code: 3, line: `moved\t${g.head ?? 'none'}` };
  if (base && g.base !== base) return { code: 3, line: `changed\tit targets ${g.base ?? 'no branch'}, not ${base}` };
  const why = changedFrom(g, state);
  if (why) return { code: 3, line: `changed\t${why}` };
  return { code: 0, line: `ok\t${g.head}` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const a = process.argv.slice(2);
  const flag = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1] ?? null; };
  const [cmd, pr, sha] = a;
  if (cmd !== 'merge' || !/^[1-9]\d*$/.test(pr ?? '') || !/^[0-9a-f]{7,40}$/.test(sha ?? '')) {
    console.error('usage: gh-confirm.mjs merge <PR> <sha> [--state <json>] [--base <branch>] [--ticket <key>] [--repo <owner/name>]');
    process.exit(2);
  }
  // Any failure here is an unread confirm, never one the driver could take for a merge on GitHub.
  try {
    const repo = flag('--repo') ?? E.ghRepo();
    const st = flag('--state');
    const r = beforeMerge({ repo, pr, sha, state: st ? JSON.parse(st) : null, base: flag('--base'), ticket: flag('--ticket') });
    console.log(r.line);
    process.exitCode = r.code;
  } catch (e) {
    console.log(`unread\t${String(e?.message ?? e).split('\n')[0]}`);
    process.exitCode = 4;
  }
}
