#!/usr/bin/env node
// The one live read of a PR before a write to it: run with DESK_GH_CONFIRM=1, so desk's gh wrapper
// sends it whatever the machine's budget holds and the GitHub call log marks its line `confirm: true`
// (gh-calls.mjs). A verdict the gate reached on the GitHub mirror's copy (mirror/reads.mjs) is never
// merged on that copy alone: this read gives the head the merge is pinned to, and says whether the PR's
// draft state, review decision or checks moved since the copy the verdict rests on.
//
//   node gh-confirm.mjs merge <PR> <sha> [--state <json>] [--ticket <key>] [--repo <owner/name>]
//     before the merge driver merges PR at <sha> (the head its gate read): one live read, then
//       exit 0  `ok\t<head>`        open at <sha>, nothing moved: merge pinned to it
//       exit 3  `moved\t<head>`     open at another head: not merged on a verdict for <sha>
//               `changed\t<why>`    open at <sha>, but a draft, closed, its review decision changed or
//                                   a check failed since the PR's state the loop read (--state, merge-driver.sh
//                                   pr_state): not merged on that verdict
//       exit 4  `unread\t<why>`     the read failed, or this script did
//       exit 5  `merged\t<line>`    GitHub already shows it merged: recorded in the merge log as
//                                   recordOutside records it, and not merged again
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { ghMerged, recordOutside, sameHead } from './merge-log.mjs';

export const CONFIRM_ENV = Object.freeze({ DESK_GH_CONFIRM: '1' });

// The PR as GitHub has it now, read once as a confirming read: ghMerged's answer with `more`, or null.
export const confirmPr = (repo, pr, { env = process.env, run } = {}) =>
  ghMerged(repo, pr, { more: true, env: { ...env, ...CONFIRM_ENV }, ...(run ? { run } : {}) });

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
const failedLive = (rollup) => rollup.filter((c) => FAILED.has(String(c.conclusion ?? c.state ?? '').toUpperCase())).map((c) => c.name ?? c.context);
// The failed checks in a pr_state's `checks` (each a JSON array: type, name, workflow, status, conclusion or state, …).
const failedIn = (checks) => checks.map((s) => { try { return JSON.parse(s); } catch { return []; } })
  .filter((c) => FAILED.has(String(c[4] ?? '').toUpperCase())).map((c) => c[1]);

// Why the live read `g` differs from `state` (the PR as the loop read it) in what a merge rests on, or null.
export function changedFrom(g, state) {
  if (g.state && g.state !== 'OPEN') return `it is ${String(g.state).toLowerCase()}`;
  if (g.draft) return 'it is a draft';
  if (!state) return null;
  const was = state.review || 'NONE';
  if ((g.review || 'NONE') !== was) return `its review decision is ${g.review || 'NONE'}, not ${was}`;
  const before = new Set(failedIn(Array.isArray(state.checks) ? state.checks : []));
  const now = failedLive(g.rollup ?? []).filter((n) => !before.has(n));
  return now.length ? `${now.join(', ')} failed` : null;
}

// What the merge driver does with PR at `sha`, from one confirming read. -> { code, line }
export function beforeMerge({ repo, pr, sha, state = null, ticket = null, read = confirmPr, path }) {
  const g = read(repo, pr);
  if (!g) return { code: 4, line: `unread\tGitHub could not be read for PR #${pr}` };
  if (g.merged) {
    const o = recordOutside({ repo, pr, sha, ticket, read: () => g, ...(path ? { path } : {}) });
    return { code: 5, line: `merged\t${o.line}` };
  }
  if (!sameHead(g.head, sha)) return { code: 3, line: `moved\t${g.head ?? 'none'}` };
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
    console.error('usage: gh-confirm.mjs merge <PR> <sha> [--state <json>] [--ticket <key>] [--repo <owner/name>]');
    process.exit(2);
  }
  // Any failure here is an unread confirm, never one the driver could take for a merge on GitHub.
  try {
    const repo = flag('--repo') ?? E.ghRepo();
    const st = flag('--state');
    const r = beforeMerge({ repo, pr, sha, state: st ? JSON.parse(st) : null, ticket: flag('--ticket') });
    console.log(r.line);
    process.exitCode = r.code;
  } catch (e) {
    console.log(`unread\t${String(e?.message ?? e).split('\n')[0]}`);
    process.exitCode = 4;
  }
}
