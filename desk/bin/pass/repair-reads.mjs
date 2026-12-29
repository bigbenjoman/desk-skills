// What the superseded-repair step (repair-superseded.mjs) reads and writes outside the queue: whether a
// red-base repair is still needed, whether the red it repairs was a flaky check, and the note of that on
// its PR and in its ticket file. red-base-run.mjs runs these as that step's handlers. Each takes the pass context
// (pass/ctx.mjs) first.
import { readBaseRed, readGreenRec } from '../base-red.mjs';
import { attemptsDisagree, flakyTicketNote, repairReds, withFlakyNote } from './repair-flaky.mjs';
import { greenRead } from './repair-superseded.mjs';
import { waitsOnPr } from './repair-yield.mjs';
import { baseFixer } from './start-basefix.mjs';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Whether an attempt of one of repair `t`'s red runs failed a check that another attempt passed.
// -> { flaky } | { error } (a run could not be read) | null. A run GitHub no longer has shows nothing.
export function readFlaky(ctx, t) {
  const { shOut, GH_REPO, DEFAULT_BRANCH } = ctx;
  const { runs, names } = repairReds(t);
  if (!names.length) return null;
  let error = null;
  const view = (id, fields, more = []) => {
    const r = shOut('gh', ['run', 'view', id, '--repo', GH_REPO, ...more, '--json', fields], { fresh: true });
    try { if (r.ok) return JSON.parse(r.out); } catch { /* unread, below */ }
    if (r.ok || !/\bHTTP 404\b|\bnot found\b/i.test(r.out)) error ??= `run ${id} could not be read (${r.ok ? 'not JSON' : r.out.split('\n').pop()})`;
    return null;
  };
  for (const id of runs) {
    const run = view(id, 'attempt,headSha,url');
    const attempts = [];
    for (let n = Number(run?.attempt) || 0; n > 0 && run.attempt > 1; n--) attempts.push({ n, jobs: view(id, 'jobs', ['--attempt', String(n)])?.jobs });
    const d = attemptsDisagree(names, attempts);
    if (d) return { flaky: { base: DEFAULT_BRANCH, ...d, run: id, url: String(run.url ?? '').replace(/\/attempts\/\d+$/, '') || null, sha: run.headSha ?? null } };
  }
  return error ? { error } : null;
}

// The `superseded` read of repair `t` (repair-superseded.mjs): its base gone green since it began (the
// driver's last green read of the tip, later than its admission, with no red record now), or its changes
// all on the base already (each file it changed reads the same there). One with a change of its own whose
// red run passed on a rerun is flaky instead, unless a PR landed since that changed its files; where the
// green read is of the red commit itself no PR turned the base green, so it is flaky whatever landed. One
// kept as flaky already is judged the same way on the evidence its row holds, its runs not read again. One
// waiting on another desk's PR (repair-yield.mjs) that merged is done by that PR once the base is green:
// `prState(n)` -> { state, mergedAt, mergeCommit } or null.
export function supersededRead(ctx, t, prState = () => null) {
  const { mainGit, shOut, state: STATE, main: MAIN, DEFAULT_BRANCH } = ctx;
  const since = t.added_at ?? t.spawned_at ?? null;
  const began = Date.parse(since ?? '');
  if (!Number.isFinite(began)) return null;
  const g = greenRead({ red: readBaseRed(STATE), greenRec: readGreenRec(STATE, DEFAULT_BRANCH), base: DEFAULT_BRANCH, began, closedGreen: t.closed_green ?? null });
  if (g.untested) return { why: 'untested', words: g.untested };
  const { green, mark, at: greenAt } = g;
  const theirs = green && waitsOnPr(t) ? prState(t.wait_pr.pr) : null;
  if (theirs?.state === 'MERGED') return { why: 'green', by: { pr: t.wait_pr.pr, at: theirs.mergedAt }, mark, ...(theirs.mergeCommit ? { tip: theirs.mergeCommit } : {}) };
  // Its own changes: its worktree's, else its branch's on origin, read into a ref of its own.
  let files = [], onBase = false;
  const ref = `refs/desk-repair/${t.key}`;
  let dir = null, head = null;
  // The base as it is on origin now: a stale tracking ref would miss a fix that has landed. Unread,
  // only the driver's own green read (which reads the remote tip) can settle it, naming no PR.
  const based = mainGit(['fetch', '-q', 'origin', `+refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}`]).ok;
  if (!based) {
    if (t.flaky) return { why: 'flaky', flaky: t.flaky };
    if (!green) return null;
    const f = readFlaky(ctx, t);
    return f ? { error: f.error ?? `its red run passed on a rerun, and ${DEFAULT_BRANCH} could not be fetched to read its changes` } : { why: 'green', by: null, mark };
  }
  if (t.worktree && existsSync(t.worktree)) { dir = t.worktree; head = 'HEAD'; }
  else if (t.branch && mainGit(['fetch', '-q', 'origin', `+refs/heads/${t.branch}:${ref}`]).ok) { dir = MAIN; head = ref; }
  try {
    if (dir) {
      const names = shOut('git', ['-C', dir, 'diff', '--name-only', `origin/${DEFAULT_BRANCH}...${head}`]);
      if (!names.ok) return { error: `its changes could not be read (${names.out.split('\n').pop()})` };
      files = names.out.split('\n').filter(Boolean);
      // A repair with a PR whose branch changes nothing past its merge base (the base merged in, its
      // own fix already there) is done too, however far the base has moved since; one with no PR may
      // simply not have started.
      const pr = t.result?.pr ?? t.draft_pr;
      onBase = files.length > 0 ? shOut('git', ['-C', dir, 'diff', '--quiet', `origin/${DEFAULT_BRANCH}`, head, '--', ...files]).ok : pr != null;
    }
  } finally { if (head === ref) mainGit(['update-ref', '-d', ref]); }
  // Kept already, and not green or its changes not read: nothing here says its check was fixed.
  if (t.flaky && !onBase && !(green && files.length)) return { why: 'flaky', flaky: t.flaky };
  if (!green && !onBase) return null;
  // Its own files, where it has any, name the commit that fixed it in either case.
  const by = baseFixer(ctx, since, files, onBase || files.length ? null : new Date(greenAt).toISOString());
  if (!onBase && files.length) {
    const f = t.flaky ? { flaky: t.flaky } : readFlaky(ctx, t);
    if (f?.error && !by) return f;
    if (f?.flaky && (!by || f.flaky.sha === mark)) return { why: 'flaky', flaky: f.flaky };
  }
  // The base commit that holds its fix, kept on the closed repair (closed_tip): the newest first-parent
  // commit on the base that touched its files, else the tip just fetched. Not the tip where it has files:
  // a newer tip whose checks skip would leave a failure on the fix itself reading as below it.
  const tip = mainGit(['log', '-1', '--first-parent', '--format=%H', `origin/${DEFAULT_BRANCH}`, ...(onBase && files.length ? ['--', ...files] : [])]);
  return { why: onBase ? 'on-base' : 'green', by, ...(onBase ? {} : { mark }),
    ...(tip.ok && /^[0-9a-f]{40}$/.test(tip.out.trim()) ? { tip: tip.out.trim() } : {}) };
}

// The flaky check said in PR `pr`'s body, once. A body that says so already (the pass opened it so) needs
// no §3 pr-edit. -> { ok, denied?, out? }
export function noteFlakyPr(ctx, { pr, flaky }) {
  const { E, shOut, prBody, GH_REPO } = ctx;
  const { body, why } = prBody(pr, { fresh: true });
  if (body == null) return { ok: false, out: why };
  const next = withFlakyNote(body, flaky);
  if (next === body) return { ok: true };
  const perm = E.permission('pr-edit');
  if (perm !== 'yes') return { ok: false, denied: true, out: `config §3 ${E.permissionKey('pr-edit')} is "${perm}"` };
  return shOut('gh', ['pr', 'edit', pr, '--repo', GH_REPO, '--body-file', '-'], { input: next, stdio: ['pipe', 'pipe', 'pipe'] });
}
// The same in the repair's ticket file, which a worker sent to it later reads.
export function noteFlakyTicket(ctx, { key, flaky }) {
  try { appendFileSync(join(ctx.state, 'tickets', `${key}.md`), flakyTicketNote(flaky)); } catch { /* its row and PR say it */ }
}
