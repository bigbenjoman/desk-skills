#!/usr/bin/env node
// Watches one PR under Monitor until the thing waited on happens, prints one line, and exits: one
// plain command, so starting it never prompts, where a hand-written `gh pr checks` or `gh pr view`
// loop prompts every time. State lives in the process, like `queue.mjs watch`.
//
//   pr-watch.mjs checks <n>        every check on the head has completed and no workflow run on it
//                                  is still in flight; names each failed check. A PR that conflicts
//                                  with its base ends it too: GitHub runs no checks on it until the
//                                  branch is updated (an UNKNOWN mergeable, not yet computed, waits)
//   pr-watch.mjs head <n> <sha>    the head has moved off <sha>; prints the new sha
//   pr-watch.mjs merged <n>        the PR has merged or closed
//   options: --repo owner/name (default this repo), --interval <s> (default 60)
//
// With the machine profile's github-mirror-reads row on (mirror/reads.mjs), the watch reads the GitHub
// mirror's copy of the PR and sends no GitHub call: it blocks until the mirror records a change to the
// repo's PRs (store.mjs waitChange) and decides on the copy then, so it reports within a second or two
// of the mirror seeing it. A copy too old to decide on asks the mirror for a fresh one and waits for it
// (client.mjs refresh); one the mirror cannot fetch (a repo it does not keep) is polled as below. In the mirror, a workflow run still in flight is the head's check rollup still
// pending, which is how GitHub counts a job that `needs` another and has no check yet. While the mirror
// is down (its last heartbeat over 10 minutes old, none running, or idle) the watch polls GitHub every
// --interval as it does with the row off, under DESK_GH_MIRROR=degraded so the call log marks those
// reads, and says `mirror-degraded` on stderr once each time it falls back; it goes back to the mirror
// once the mirror is up again.
//
// A PR that cannot be read at start (no such PR, gh signed out) prints the error once and exits 1.
// After that a failed read is retried, and only MAX_MISSES in a row end the watch the same way.
// A read the gh wrapper held for an empty GitHub budget (exit BUDGET_EXIT) is unread, never a failure:
// it neither ends the watch at start nor counts as a miss, and the watch reads again next interval.
// `checks` and `head` also end on a PR that merges or closes, since what they wait on cannot follow.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normaliseRollup, latestPerCheck, evaluateGate, readRuns, gh } from './gate.mjs';
import { BUDGET_EXIT } from './gh-budget.mjs';
import * as S from './mirror/store.mjs';
import { DEGRADED_ENV, prRead, readMode } from './mirror/reads.mjs';
import { refresh } from './mirror/client.mjs';

const MAX_MISSES = 5;
// The longest the watch blocks on the mirror before reading its copy again, change or not.
export const MIRROR_WAIT_MS = 60 * 1000;
// The wait after a change woke the watch: the daemon moves the sequence number before it writes the
// PRs, so a copy read on waking may predate the change, and is read again this soon.
export const RECHECK_MS = 2 * 1000;
const USAGE = 'usage: pr-watch.mjs checks <n> | head <n> <sha> | merged <n> [--repo owner/name] [--interval s]';
// The check rollup states GitHub gives while a check, or a workflow run's job yet to report, is still to come.
const ROLLUP_PENDING = new Set(['PENDING', 'EXPECTED']);

const ghError = (e) => (String(e?.stderr ?? '').trim() || String(e?.message ?? e)).split('\n')[0];

const PR_FIELDS = 'number,state,headRefOid,mergedAt,statusCheckRollup,mergeable,mergeStateStatus,baseRefName';
const readPr = (n, repo) => JSON.parse(gh(['pr', 'view', n, '--repo', repo, '--json', PR_FIELDS]));

const short = (sha) => String(sha ?? '').slice(0, 7);
const ended = (pr) => pr.state === 'MERGED' ? `PR #${pr.number} merged${pr.mergedAt ? ` at ${pr.mergedAt}` : ''}`
  : pr.state === 'CLOSED' ? `PR #${pr.number} closed without merging` : null;
const conflicting = (pr) => pr.state === 'OPEN' && (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY')
  ? `PR #${pr.number} conflicts with ${pr.baseRefName || 'its base'} at ${short(pr.headRefOid)}: no checks run until the branch is updated` : null;
function verdict(pr, checks, failed) {
  const at = `PR #${pr.number} checks done on ${short(pr.headRefOid)}`;
  return failed.length
    ? `${at}: ${failed.length} of ${checks.length} failed: ${failed.map((c) => `${c.name} (${c.conclusion})`).join(', ')}`
    : `${at}: none failed (${checks.length} checks)`;
}

// The line to print when the wait is over, or null to keep waiting. A job that `needs` another has
// no check until that one finishes, so a workflow run still in flight is checks still to come. The runs
// are read after the PR, so a check a run reported between the two reads is missing from that PR: once
// the runs are all done, the verdict comes from the PR read again (`confirm`), after them.
function checksDone(pr, repo, confirm = true) {
  const conflict = conflicting(pr);
  if (conflict) return conflict;
  const all = normaliseRollup(pr.statusCheckRollup);
  const checks = latestPerCheck(all);
  if (!checks.length || checks.some((c) => c.status !== 'completed')) return ended(pr);
  const { pending, failing: failed } = evaluateGate(all, { runs: readRuns(repo, pr.headRefOid) });
  if (pending.length) return ended(pr);
  if (confirm) return checksDone(readPr(String(pr.number), repo), repo, false);
  return verdict(pr, checks, failed);
}

// checksDone on the mirror's copy (`view` as gh gives it, `value` as the store keeps it), with no
// GitHub read: a run still in flight is the head's rollup state still pending, and the copy is one read,
// so there is no second read to confirm against.
export function mirrorChecksDone(view, value) {
  const conflict = conflicting(view);
  if (conflict) return conflict;
  const all = normaliseRollup(view.statusCheckRollup);
  const checks = latestPerCheck(all);
  if (!checks.length || checks.some((c) => c.status !== 'completed') || ROLLUP_PENDING.has(value?.checks?.state)) return ended(view);
  const { pending, failing: failed } = evaluateGate(all, { runs: [] });
  return pending.length ? ended(view) : verdict(view, checks, failed);
}

function headMoved(pr, sha) {
  if (pr.headRefOid && !pr.headRefOid.toLowerCase().startsWith(sha.toLowerCase())) return `PR #${pr.number} head moved: ${short(sha)} -> ${pr.headRefOid}`;
  const end = ended(pr);
  return end && `${end}, head still ${short(pr.headRefOid)}`;
}

// One read of the mirror's copy, and what the watch does next: print `line`; wait for the repo's
// sequence number to pass `seq`, or for the fresh copy prRead asked for; end on `gone` (GitHub has no
// such PR); or read GitHub, `live` being the mode prRead read it in.
// -> { line } | { wait: 'change', seq } | { wait: 'refresh' } | { gone } | { live: mode, why }.
export function mirrorStep(repo, n, cmd, done, { root = S.mirrorRoot(), now = Date.now() } = {}) {
  const slug = S.slugOf(repo);
  // Read before the copy, so a change stored between the two is still a change to wait past.
  const seq = S.readSeq(slug, root);
  const m = prRead(repo, Number(n), { root, now, checks: cmd === 'checks' });
  if (m.source === 'live') return { live: m.mode, why: m.why };
  if (m.source === 'gone') return { gone: m.why };
  if (m.source === 'unread') return { wait: 'refresh' };
  const line = cmd === 'checks' ? mirrorChecksDone(m.view, m.value) : done(m.view);
  return line ? { line } : { wait: 'change', seq };
}

// What ends each subcommand's wait, given the repo and the SHA it was asked about: read a PR, and give
// the line to print, or null to keep waiting.
export const SUBCOMMANDS = {
  checks: (repo) => (pr) => checksDone(pr, repo),
  head: (repo, sha) => (pr) => headMoved(pr, sha),
  merged: () => ended,
};

export async function main(argv, { root = S.mirrorRoot(), log = (l) => console.error(l) } = {}) {
  const opt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v ?? ''; };
  const repoArg = opt('--repo');
  const iv = opt('--interval');
  const intervalMs = (iv !== null && Number(iv) > 0 ? Number(iv) : 60) * 1000;
  const [cmd, n, sha] = argv;
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !/^\d+$/.test(n ?? '') || (cmd === 'head' && !/^[0-9a-f]{7,40}$/i.test(sha ?? ''))) {
    console.log(USAGE);
    return 2;
  }
  const repo = repoArg || (await import('./desk-env.mjs')).ghRepo();
  const done = SUBCOMMANDS[cmd](repo, sha);
  const slug = S.slugOf(repo);
  const ownMirrorEnv = process.env.DESK_GH_MIRROR;
  let misses = 0, degraded = false, woke = false;
  for (let first = true; ; ) {
    let md = readMode({ root });
    if (md.mode === 'on') {
      const s = mirrorStep(repo, n, cmd, done, { root });
      if (s.line) { console.log(s.line); return 0; }
      if (s.gone) { console.log(`pr-watch: PR #${n} in ${repo}: ${s.gone}`); return 1; }
      if (s.live) md = { mode: s.live, why: s.why }; // a copy holding only the first of the PR's checks
      else {
        first = false;
        if (s.wait === 'change') {
          woke = (await S.waitChange(slug, s.seq, { root, timeoutMs: woke ? RECHECK_MS : MIRROR_WAIT_MS })).changed;
          degraded = false;
          continue;
        }
        woke = false;
        let r;
        try { r = await refresh(slug, Number(n), { root, timeoutMs: MIRROR_WAIT_MS, why: 'pr-watch' }); }
        catch (e) { r = { refreshed: false, why: e.message }; } // its request could not be written
        if (r.refreshed) { degraded = false; continue; }
        // The mirror cannot fetch it (it does not keep the repo, its daemon is gone, its bucket is empty):
        // degraded for this PR, so this pass polls rather than asking again at once.
        md = { mode: 'degraded', why: `the mirror cannot fetch PR #${n}: ${r.why}` };
      }
    }
    if (md.mode === 'degraded') {
      if (!degraded) log(`pr-watch: mirror-degraded: ${md.why}; polling GitHub every ${intervalMs / 1000}s`);
      degraded = true;
      Object.assign(process.env, DEGRADED_ENV);
    } else {
      degraded = false;
      if (ownMirrorEnv === undefined) delete process.env.DESK_GH_MIRROR; else process.env.DESK_GH_MIRROR = ownMirrorEnv;
    }
    try {
      const line = done(readPr(n, repo));
      misses = 0;
      first = false;
      if (line) { console.log(line); return 0; }
    } catch (e) {
      if (e?.status === BUDGET_EXIT) { /* unread: neither the start's failure nor a miss */ }
      else if (first || ++misses >= MAX_MISSES) {
        console.log(`pr-watch: PR #${n} in ${repo}${first ? '' : ` (${misses} reads in a row)`}: ${ghError(e)}`);
        return 1;
      }
    }
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.log(`pr-watch: ${e.message}`); process.exit(1); });
