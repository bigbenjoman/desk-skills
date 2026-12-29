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
//                                   pr_state), a required check that had passed (its `passed`, the gate's
//                                   checksPassed) is queued or running again, or it targets another
//                                   branch than --base (GitHub pins a merge to its head, never to its
//                                   target): not merged on that verdict
//       exit 4  `unread\t<why>`     the read failed, or this script did
//       exit 5  `merged\t<line>`    GitHub already shows it merged: recorded in the merge log as
//                                   recordOutside records it, and not merged again
//
//   node gh-confirm.mjs write <update|rerun|disarm> <PR> [--sha <sha>] [--check <name>]... [--repo <owner/name>]
//     before the merge driver updates a PR's branch, reruns its checks or turns off its auto-merge on a
//     decision it reached on the GitHub mirror's copy: one live read, then
//       exit 0  `ok\t<head>`        still as the decision assumed: write
//       exit 3  `changed\t<why>`    not open (merged or closed); for update and rerun, at another head than
//                                   --sha; for rerun, a --check no longer failed (passed, or running
//                                   again); for disarm, no auto-merge armed: the write is skipped
//       exit 4  `unread\t<why>`     the read failed, or this script did: the write waits for a later loop
//
// The pass asks beforeWrite the same before it marks a PR ready, closes, reopens or updates its branch
// (pass/pr-facts.mjs).
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { failedChecks, failedLatest, latestPerCheck, normaliseRollup } from './gate.mjs';
import { ghMerged, recordOutside, sameHead } from './merge-log.mjs';

export const CONFIRM_ENV = Object.freeze({ DESK_GH_CONFIRM: '1' });

// The PR as GitHub has it now, read once as a confirming read: ghMerged's answer with `more`, or null.
// `auto` adds whether an auto-merge is armed, and `reviews` the reviews (ghMerged's `auto`, `reviews`).
export const confirmPr = (repo, pr, { env = process.env, run, auto = false, reviews = false } = {}) =>
  ghMerged(repo, pr, { more: true, auto, reviews, env: { ...env, ...CONFIRM_ENV }, ...(run ? { run } : {}) });

// The PR open from `branch`, { number, url }, read once as a confirming read before one is made from it, or
// null for none or a failed read. `run(cmd, args, opts)` -> { out } runs gh in that repo's checkout.
export function openPrFrom(branch, run) {
  const r = run('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url'], { env: { ...process.env, ...CONFIRM_ENV } });
  try { const [pr] = JSON.parse(r.out); return pr?.number ? pr : null; } catch { return null; }
}

// The issue of `repo` titled exactly `title`, open or closed, { title, url }, read once as a confirming read
// before one is filed, or null for none. Throws where it could not be read. `run(args, env)` -> { ok, out, err }
// runs gh.
export function issueTitled(repo, title, run) {
  const r = run(['issue', 'list', '--repo', repo, '--state', 'all', '--search', `"${title.replace(/["\\]/g, ' ')}" in:title`, '--limit', '50', '--json', 'title,url'], { ...process.env, ...CONFIRM_ENV });
  if (!r.ok) throw new Error(r.err);
  let issues;
  try { issues = JSON.parse(r.out); } catch { throw new Error('gh did not return JSON'); }
  return issues.find((i) => i.title === title) ?? null;
}

// The checks failed on their latest run, as the gate judges them (gate.mjs failedChecks), from
// statusCheckRollup nodes.
export const failedNames = (nodes) => failedChecks(normaliseRollup(nodes));
// The checks failed in `nodes` that are not among `before`, names failed when the decision was made.
export const newlyFailed = (before, nodes) => {
  const was = new Set(before);
  return failedNames(nodes).filter((n) => !was.has(n));
};
// The checks of `passed`, names that passed when the decision was made, whose latest run in `nodes` has not
// finished.
export function runningAgain(passed, nodes) {
  const open = new Set(latestPerCheck(normaliseRollup(nodes)).filter((c) => c.status !== 'completed').map((c) => c.name));
  return passed.filter((n) => open.has(n));
}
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
  if (now.length) return `${now.join(', ')} failed`;
  const again = runningAgain(state.passed ?? [], g.rollup ?? []);
  return again.length ? `${again.join(', ')} ${again.length === 1 ? 'is' : 'are'} queued or running again` : null;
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

export const WRITES = Object.freeze(['update', 'rerun', 'disarm']);
// Whether the write `kind` to PR `pr` still rests on the PR as its decision read it, from one confirming
// read. `sha` the head it decided at, `checks` the checks a rerun is for, and for `ready` the check
// rollup `seen` and the `reviews` it was decided from. A `reopen` needs the PR closed, every other kind
// open. -> { code, line }, as the `write` command prints them.
export function beforeWrite({ kind, repo, pr, sha = null, checks = [], seen = null, reviews = null, read = (r, n) => confirmPr(r, n, { auto: true }) }) {
  const g = read(repo, pr);
  if (!g) return { code: 4, line: `unread\tGitHub could not be read for PR #${pr}` };
  const changed = (why) => ({ code: 3, line: `changed\t${why}` });
  if (g.merged) return changed('it is merged');
  const state = String(g.state ?? '').toLowerCase();
  if (kind === 'reopen' ? state !== 'closed' : state && state !== 'open') return changed(`it is ${state}${kind === 'reopen' ? ', not closed' : ''}`);
  if (kind === 'disarm') return g.auto ? { code: 0, line: `ok\t${g.head}` } : changed('no auto-merge is armed on it');
  if (kind === 'ready') {
    if (!g.draft) return changed('it is already out of draft');
    const failed = seen ? newlyFailed(failedNames(seen), g.rollup ?? []) : [];
    if (failed.length) return changed(`${failed.join(', ')} failed`);
    // A verdict is a review with a body, so a newer one may say something else of the same head.
    const last = (g.reviews ?? []).filter((r) => String(r.body ?? '').trim()).at(-1);
    if (reviews && last && !reviews.some((r) => r.id === last.id)) return changed('a review was posted since it was read');
  }
  if (sha && !sameHead(g.head, sha)) return changed(`it is open at ${g.head ?? 'no head'}, not ${sha}`);
  if (kind === 'rerun' && checks.length) {
    // The gate names a failing check bare (its `failing`), failedChecks with its workflow: either counts.
    const nodes = normaliseRollup(g.rollup ?? []);
    const red = new Set([...failedLatest(nodes).map((c) => c.name), ...failedChecks(nodes)]);
    const gone = checks.filter((c) => !red.has(c));
    if (gone.length) return changed(`${gone.map((c) => `"${c}"`).join(', ')} no longer failed`);
  }
  return { code: 0, line: `ok\t${g.head}` };
}

function write(a) {
  const flag = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1] ?? null; };
  const checks = a.flatMap((x, i) => (x === '--check' && a[i + 1] != null ? [a[i + 1]] : []));
  const [kind, pr] = a, sha = flag('--sha');
  if (!WRITES.includes(kind) || !/^[1-9]\d*$/.test(pr ?? '') || (sha != null && !/^[0-9a-f]{7,40}$/.test(sha))) {
    console.error('usage: gh-confirm.mjs write <update|rerun|disarm> <PR> [--sha <sha>] [--check <name>]... [--repo <owner/name>]');
    process.exit(2);
  }
  try {
    const r = beforeWrite({ kind, repo: flag('--repo') ?? E.ghRepo(), pr, sha, checks });
    console.log(r.line);
    process.exitCode = r.code;
  } catch (e) {
    console.log(`unread\t${String(e?.message ?? e).split('\n')[0]}`);
    process.exitCode = 4;
  }
}
const mergeUsage = () => {
  console.error('usage: gh-confirm.mjs merge <PR> <sha> [--state <json>] [--base <branch>] [--ticket <key>] [--repo <owner/name>]');
  process.exit(2);
};
function merge(a) {
  const flag = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1] ?? null; };
  const [pr, sha] = a;
  if (!/^[1-9]\d*$/.test(pr ?? '') || !/^[0-9a-f]{7,40}$/.test(sha ?? '')) mergeUsage();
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
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { merge, write };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : mergeUsage)(args);
}
