// What the spawn loop does at each step a candidate's decision yields (pass/spawn-loop.mjs decideSpawn),
// and what those steps read: whether its worktree is free, whether its fix try still stands, whether
// another repo owns it and whether config lacks a row it needs. Each takes the pass context (pass/ctx.mjs)
// first and reads from it, at the call, the pass's state and helpers by their pass.mjs names (STATE, DRY,
// MAIN and HEALTH as its state, dry, main and health), what runs git, reads GitHub or reads the process
// table among them, so a stand-in context starts no process.
import { addAsk } from '../asks.mjs';
import {
  baseMergesOnly,
  behindRelease,
  gitHeld,
  gitHold,
  mergeAutoMerges,
  shippedSet,
} from '../batch-state.mjs';
import {
  openPrOf,
  openPrRefusal,
} from '../closeout.mjs';
import {
  attributionFound,
  authorMismatches,
} from '../cloud-worker.mjs';
import { triagePlacement } from '../desk-env.mjs';
import {
  considered,
  devDirsIn,
  takeRows,
} from '../drift-asks.mjs';
import {
  redraftable,
  unrunFields,
} from '../fix-tries.mjs';
import { resumedStage } from '../handoff.mjs';
import { keepReviewResults } from '../harvest.mjs';
import { markFailed as markHealthFailed } from '../health.mjs';
import { pilotStart } from '../model-router-pilot.mjs';
import { transientPush } from '../push-retry.mjs';
import { blockersOf } from '../queue-states.mjs';
import { markRemoteHung } from '../remote-git.mjs';
import * as UQ from '../upload-queue.mjs';
import {
  toHandoff,
  toResume,
} from './eligibility.mjs';
import { tryLabel } from './fix-tries.mjs';
import * as LC from './limit-chain-run.mjs';
import * as RH from './route-holds-run.mjs';
import {
  cloudSessionLive,
  fixStartSets,
  placeTicket,
  runsInCloud,
  verdictPosted,
} from './shared.mjs';
import {
  abandonCloud,
  cloudFixHead,
  listForArchive,
} from './start-cloud.mjs';
import {
  refreshDesignPark,
  setUpWorktree,
} from './start-local.mjs';
import * as PL from './start-login.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Why a ticket's worktree must not get a worker now, or null. A worktree another process works in (a
// session fixing the branch by hand) would have the worker reset or push over its work, and the pass
// sees only the sessions it spawned. A fix try is held too while the worktree has uncommitted changes
// or its branch has commits not on origin: a fresh fix worker starts from the branch's pushed head.
// Untracked files do not count: setup-worktree.sh leaves its own (agent links, a disabled settings
// file) in repos that do not ignore them. The ticket keeps its state, and the next pass looks again.
// Commits up to the head the ticket's own last worker left (worker_head) are that worker's: with `push`
// (the spawn about to start it) they are pushed, no force. A push refused because that worker rebased
// the branch is retried with a lease on the origin tip just fetched, only when every commit origin has
// that the head lacks is in the head by its patch (git cherry) and none is a merge (git cherry skips
// merges, whose resolutions it cannot compare), so nothing on origin is lost; else it holds, naming the
// exact lease push. An origin head with the head's own tree, a rewrite of messages or authors only, is
// never pushed over: the ticket adopts it as its head instead. Nor is a branch the pass's own attribution
// rewrite cleaned (pass_rewrite) pushed with commits that break the rules it enforced: that holds.
// Uncommitted changes at that head are its interrupted worker's:
// the fix try spawns over them (fix.left_dirty names them) and its worker tests and commits them.
// The branch is fetched first, so a stale origin ref never counts pushed commits as unpushed.
// `key` waits for the next pass: a Desk conversation holds, or may hold, its worktree (`talk`, the why).
// A conversation that holds it is the person's step (they end it); a claim lock held only for now
// clears by itself, so it waits on the next pass (rerun).
export function holdForTalk(ctx, key, talk, cause = 'step') {
  const { dry: DRY, PASS_AT, q, sayWait } = ctx;
  busyNow.set(key, cause);
  if (!DRY) q('set', key, `worktree_busy=${JSON.stringify({ why: talk, at: PASS_AT })}`);
  sayWait(cause, `${key}: WORKTREE IN USE — ${talk}, so no worker was spawned. The next pass looks again`);
}
// -> null, or { why, cause }: the hold, and its cause (pass/causes.mjs). A hold is the person's step (they
// commit, push or discard the work, or end the process or the Desk conversation), but for a §3 row that
// is not yes (grant) and a push waiting on the preview slot (slot), and a push that got no answer or a
// 5xx, which the next pass tries again (rerun).
const worktreeHold = (why, cause = 'step') => ({ why, cause });
export const pushCause = (r) => (r.unreached || transientPush(r.out) ? 'rerun' : 'step');
export function busyWorktree(ctx, t, { push = false } = {}) {
  const { state: STATE, dry: DRY, E, BASE, DEFAULT_BRANCH, PASS_AT, WORKTREES, bootMs, conversationHold, freeSlot, keepSlot, lastLine, previewSlot, q, report, shOut, userHold, writerHold } = ctx;
  const writer = writerHold(t, { state: STATE, bootMs });
  if (writer) return worktreeHold(writer);
  if (runsInCloud(t)) return null;
  const resumed = toResume(t) || toHandoff(t);
  const wt = resumed ? t.worktree : join(WORKTREES, t.key);
  if (!wt || !existsSync(wt)) return null;
  const talk = conversationHold(wt) ?? userHold(wt);
  if (talk) return worktreeHold(talk);
  if (!(t.fix && !t.fix.finished) || resumed) return null;
  const git = (args) => { const o = shOut('git', ['-C', wt, ...args]); return o.ok ? o.out : null; };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch && branch !== 'HEAD') git(['fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  // A worktree git cannot read is not held: setup-worktree.sh says so.
  const why = gitHold(wt, git) ?? null;
  const own = Boolean(t.worker_head?.sha) && git(['rev-parse', 'HEAD']) === t.worker_head.sha;
  // Uncommitted changes at the head its own last worker left: that worker was interrupted mid-try.
  if (why && own && gitHeld(why)?.wt) {
    const files = (git(['diff', '--name-only', 'HEAD']) ?? '').split('\n').filter(Boolean);
    if (push && !DRY) {
      q('set', t.key, `fix.left_dirty=${JSON.stringify(files)}`);
      t.fix.left_dirty = files;
      report.recovered.push(`${t.key}: its worktree holds its interrupted worker's uncommitted changes (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}): its fix try spawns over them, to test and commit them`);
    }
    return null;
  }
  // On a sync try, an ahead hold of base merges alone (a merge an earlier sync worker never pushed) holds
  // nothing of the branch's own (batch-state baseMergesOnly): with `push` they are dropped, so the sync try
  // starts from the pushed head and merges the current base afresh; the worktree is free either way. Any
  // other try merges no base, so its worktree stays held for the person as before.
  if (why && t.fix.kind === 'sync' && gitHeld(why)?.wt === null) {
    const base = BASE ?? DEFAULT_BRANCH;
    git(['fetch', '-q', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]);
    const merges = baseMergesOnly(git, branch, base);
    if (merges) {
      if (!push || DRY) return null;
      if (git(['reset', '-q', '--keep', `origin/${branch}`]) == null) return worktreeHold(`${why}: only merges of ${base} with nothing of their own, which the pass drops so its sync try merges ${base} afresh, but its git reset --keep origin/${branch} in ${wt} failed`);
      const what = merges.length ? `merge(s) of ${base} (${merges.slice(0, 3).map((s) => s.slice(0, 9)).join(', ')}${merges.length > 3 ? ', …' : ''}), with nothing of their own` : `commits, all already on ${base}`; // cut-ok: a list of shas
      report.recovered.push(`${t.key}: dropped ${branch}'s unpushed ${what}: reset to origin/${branch}, so its sync try merges ${base} afresh rather than wait on the worktree`);
      return null;
    }
  }
  // Only an ahead hold (gitHeld names no worktree) can be the last worker's own commits.
  if (!why || gitHeld(why)?.wt !== null || !own) return why ? worktreeHold(why) : null;
  if (E.permission('git-push') !== 'yes') return worktreeHold(`${why}: they are its last worker's, but config §3 git-push is "${E.permission('git-push')}", so the pass does not push them`, 'grant');
  if (!push || DRY) return null;
  const slot = previewSlot(t, branch);
  if (slot.wait) return worktreeHold(`${why}: they are its last worker's, but the pass's push of them ${slot.wait}`, 'slot');
  const pushed = shOut('git', ['-C', wt, 'push', 'origin', branch]);
  if (pushed.ok) {
    keepSlot(slot);
    report.recovered.push(`${t.key}: pushed ${branch} to ${t.worker_head.sha.slice(0, 9)}, the head its last worker left, before its fix try`);
    return null;
  }
  const said = pushed.out.split('\n').map((l) => l.trim()).filter((l) => /^(remote:|!|error:|fatal:)/.test(l)).slice(-3);
  // Refused as not a fast-forward: its last worker rebased the branch. The lease is origin's tip as just
  // fetched, and every commit there that the head lacks must be in the head: by its patch (git cherry),
  // or, where a worker folded its fix into the rebased commit and so changed that patch, held anyway
  // (heldAnyway).
  const tip = git(['rev-parse', `origin/${branch}`]);
  if (/non-fast-forward|fetch first|\(rejected\)/.test(pushed.out) && tip) {
    const lease = `--force-with-lease=${branch}:${tip}`;
    // Origin's head with the head's own tree is a rewrite of its messages or authors only (an attribution
    // clean-up, by a person or by the pass): nothing of the head is lost there, and a push would undo it.
    // The ticket adopts origin's head instead: the worktree's branch moves to it, and so does worker_head.
    const tree = (rev) => git(['rev-parse', `${rev}^{tree}`]);
    if (tree('HEAD') && tree('HEAD') === tree(tip)) {
      freeSlot(slot);
      if (git(['reset', '-q', '--keep', tip]) == null) return worktreeHold(`${why}: origin/${branch} is a rewrite of its last worker's head with the same tree, which the pass adopts rather than overwrite, but its git reset --keep ${tip.slice(0, 9)} in ${wt} failed`);
      const adopted = { sha: tip, at: PASS_AT, adopted: t.worker_head.sha };
      q('set', t.key, `worker_head=${JSON.stringify(adopted)}`);
      t.worker_head = adopted;
      report.recovered.push(`${t.key}: adopted origin's ${branch} at ${tip.slice(0, 9)} as its head, not pushing ${adopted.adopted.slice(0, 9)}, the head its last worker left, over it: the two have the same tree, so origin's is a rewrite of its messages or authors only`);
      return null;
    }
    // A branch the pass's own attribution rewrite cleaned (rewriteCloudCommits records it): a push that puts
    // back a commit breaking the rules it enforced undoes it, whatever git cherry says. A head whose commits
    // keep to them (a worker's rebase of the rewritten commits) goes on to the rule below.
    if (t.pass_rewrite?.branch === branch) {
      const broken = rewriteUndone(git, tip, t.pass_rewrite);
      if (broken == null || broken.length) {
        freeSlot(slot);
        const what = broken == null ? 'the pass could not read the commits a push would add' : broken.slice(0, 3).join('; ');
        return worktreeHold(`${why}: its last worker rebased it, but a push would put back what the pass's own attribution rewrite of ${branch} removed (${what}), so the pass does not overwrite it. Fix those commits, then push with git push ${lease} origin ${branch} from ${wt}`);
      }
    }
    const merges = git(['rev-list', '--merges', `HEAD..origin/${branch}`]);
    const missing = merges ? null : git(['cherry', 'HEAD', `origin/${branch}`]);
    const lost = missing == null ? null : missing.split('\n').filter((l) => l.startsWith('+'));
    const anyway = lost?.length ? heldAnyway(ctx, git, wt, branch, tip, lost) : null;
    if (lost && (!lost.length || anyway)) {
      const forced = shOut('git', ['-C', wt, 'push', lease, 'origin', branch]);
      if (forced.ok) {
        keepSlot(slot);
        const how = anyway ? `origin's ${lost.length} commit(s) differ from it by their patch, but ${anyway}` : 'every commit origin had is in it by its patch';
        report.recovered.push(`${t.key}: pushed ${branch} to ${t.worker_head.sha.slice(0, 9)}, the head its last worker rebased it to, with ${lease}: ${how}`);
        return null;
      }
      freeSlot(slot);
      return worktreeHold(`${why}: its last worker rebased it, and the pass's git push ${lease} origin ${branch} was refused (${lastLine(forced.out)})`, pushCause(forced));
    }
    // Origin's only extra commits are automatic merges (a merge of the base, say): merged into the head
    // and pushed, no force, so nothing on origin is overwritten.
    const merged = merges ? mergeAutoMerges(git, branch, merges.split('\n').filter(Boolean)) : null;
    if (merged?.head) {
      const plain = shOut('git', ['-C', wt, 'push', 'origin', branch]);
      if (plain.ok) {
        keepSlot(slot);
        report.recovered.push(`${t.key}: merged origin/${branch} into ${t.worker_head.sha.slice(0, 9)}, the head its last worker rebased it to, and pushed ${branch} to ${merged.head.slice(0, 9)}, no force: origin's only commits the head lacked are automatic merges, ${merged.shas.map((s) => s.slice(0, 9)).join(', ')}, each with an empty remerge-diff`); // cut-ok: a sha
        return null;
      }
      git(['reset', '-q', '--keep', t.worker_head.sha]);
      freeSlot(slot);
      return worktreeHold(`${why}: its last worker rebased it, and origin/${branch}'s only extra commits are automatic merges, but the pass's git push origin ${branch} of the head with them merged in was refused (${lastLine(plain.out)})`, pushCause(plain));
    }
    const has = merges ? `${merges.split('\n').filter(Boolean).length} merge commit(s) the head does not hold, whose resolutions git cherry cannot compare`
      : lost ? `${lost.length} commit(s) the head does not hold by their patch` : 'commits git cherry could not compare';
    freeSlot(slot);
    return worktreeHold(`${why}: its last worker rebased it, but origin/${branch} has ${has}, so the pass does not overwrite them. Check them, then push with git push ${lease} origin ${branch} from ${wt}`);
  }
  freeSlot(slot);
  return worktreeHold(`${why}: they are its last worker's, and the pass's git push origin ${branch} was refused (${said.length ? said.join('; ') : lastLine(pushed.out)})`, pushCause(pushed));
}
// The commits a push of HEAD over `tip` would add that break the rules the pass's attribution rewrite
// `rw` (pass_rewrite) enforced: an attribution mark where it stripped them, or an author other than its
// own. Like the rewrite, it reads only the commits its base lacks, fetched first, so base commits a
// worker's rebase brought in are not counted. -> one line per break, [] for none, or null where git could
// not list them.
function rewriteUndone(git, tip, rw) {
  const ref = rw.base ? `refs/remotes/origin/${rw.base}` : null;
  if (ref) git(['fetch', '-q', 'origin', `+refs/heads/${rw.base}:${ref}`]);
  const base = ref ? git(['rev-parse', '-q', '--verify', ref]) : null;
  const log = git(['log', '--format=%H%x1f%an%x1f%ae%x1f%B%x1e', 'HEAD', `^${tip}`, ...(base ? [`^${base}`] : [])]);
  if (log == null) return null;
  const commits = log.split('\x1e').map((s) => s.replace(/^\n+/, '')).filter(Boolean).map((s) => {
    const [oid, name, email, body] = s.split('\x1f');
    return { oid, messageHeadline: body ?? '', messageBody: '', authors: [{ name, email }] };
  });
  return [...(rw.strip ? attributionFound({ commits }) : []), ...authorMismatches({ commits }, rw.author)];
}
// Origin's commits on `branch` (up to `tip`, none a merge) that git cherry finds no patch for (`lost`,
// its '+ <sha>' lines) are still the head's when either holds, and the reason, else null:
// - each is rewritten in the head by this worktree: this worktree once held it (it is reachable from an
//   entry of the branch's or HEAD's reflog), and a commit since the merge base keeps its author, author
//   date and subject, as a rebase, an amend or a fixup folded into it does. A commit dropped (a reset
//   away, a rebase that drops it) has no such commit, and one someone rewrote on origin (an amend pushed
//   over the worker's) was never in this worktree, so either holds;
// - the head holds their change: origin's diff from the merge base applies to it in reverse.
const REFLOG_ENTRIES = 200;
function heldAnyway(ctx, git, wt, branch, tip, lost) {
  const { shOut } = ctx;
  const base = git(['merge-base', 'HEAD', tip]);
  if (!base) return null;
  const who = (range) => (git(['log', '--no-walk=unsorted', '--format=%ae %ad %s', '--date=raw', ...range]) ?? '').split('\n').filter(Boolean);
  const ours = new Set((git(['log', '--format=%ae %ad %s', '--date=raw', `${base}..HEAD`]) ?? '').split('\n').filter(Boolean));
  const shas = lost.map((l) => l.slice(2).trim());
  const theirs = who(shas);
  const entries = [...new Set([`refs/heads/${branch}`, 'HEAD']
    .flatMap((ref) => (git(['reflog', 'show', '--format=%H', '-n', String(REFLOG_ENTRIES), ref]) ?? '').split('\n').filter(Boolean)))];
  const local = entries.length ? new Set((git(['rev-list', ...entries, `^${base}`]) ?? '').split('\n').filter(Boolean)) : new Set();
  if (theirs.length === shas.length && theirs.every((x) => ours.has(x)) && shas.every((x) => local.has(x))) {
    return `each is rewritten in it: a commit there keeps its author, author date and subject`;
  }
  if (shOut('sh', ['-c', 'git -C "$1" diff --binary "$2" "$3" | git -C "$1" apply --check -R --cached', 'sh', wt, base, tip]).ok) {
    return `the head holds their change: origin's diff from ${base.slice(0, 9)} applies to it in reverse`;
  }
  return null;
}

// A key in a worker's transcript is a security ask (key-scan.mjs), scanned before its worktree is removed (endReview, for a review).
function scanTranscript(ctx, state, key, session) {
  const { main: MAIN, E, sayWait, scanWorker } = ctx;
  scanWorker({ stateDir: state, key, session, repo: MAIN, ask: (text) => addAsk(E.repoStateOf(state), text, Date.now(), { kind: 'security' }), say: (text) => sayWait('step', text) });
}
export function endReview(ctx, item) {
  const { state: STATE, main: MAIN, shOut } = ctx;
  scanTranscript(ctx, item.state_dir ?? STATE, item.key, item.session);
  if (item.worktree) shOut('git', ['-C', MAIN, 'worktree', 'remove', '--force', item.worktree]);
}
// Recorded each time the pass finds a worker exited: the head its worktree was left at.
export function recordWorkerHead(ctx, t) {
  const { state: STATE, dry: DRY, PASS_AT, WORKTREES, q, workerHeadRecord } = ctx;
  if (DRY || runsInCloud(t)) return;
  scanTranscript(ctx, STATE, t.key, t.session_id);
  const wt = t.worktree || join(WORKTREES, t.key);
  if (!existsSync(wt)) return;
  const head = workerHeadRecord(wt, t.worker_head, PASS_AT);
  if (head) q('set', t.key, `worker_head=${JSON.stringify(head)}`);
  // The review rounds it ran outlive its session, for a later worker's accepted re-verdict.
  keepReviewResults(wt, STATE, t.key);
}

// A fix try is queued against its PR as it was then, and may wait passes for a slot: just before it
// spawns, its PR is read again. Merged, closed, at a head past the one the try was made for, or, for a
// review try, with a verdict posted at that head since (verdictPosted), the try ends with no worker and
// the ticket is done on its PR again, whose own reading records the merge or the close and drafts any try
// still needed; a review try sent in place of a stage goes on to the stage after it (thenStage). No worker
// ran it, so it is marked `no_worker`, which every reader of a finished try's work refuses (fix-tries.mjs
// workerFinished), and taken out of fix_tries, so it counts against none of the PR's tries. A PR that
// cannot be read holds it this pass. A moved head never ends a try whose worker started, which stays a
// try made however it ends. Only a merge or a close ends a person's call (their answer on the gaps, their
// instruction, a review they sent back): its worker carries it out at the new head. -> true when it must not spawn.
function fixTryStale(ctx, t) {
  const { dry: DRY, GH_REPO, PASS_AT, UNREADS, conflictHandle, prVerdict, q, readOrThrow, report, sayWait, thenStage } = ctx;
  const f = t.fix;
  if (!f || f.finished || f.pr == null) return false;
  // Sent back for its after-merge steps (tailAfterMerge): its PR merged by design, and that tail is what
  // spawns. Its try had a worker, so, as a resumed one on a merge, it is finished and stays a try made,
  // which keeps the fix brief and task off the tail worker's spawn.
  if (t.cleared?.tail) {
    if (!DRY) q('set', t.key, `fix.finished=${PASS_AT}`, `fix.ended=PR #${f.pr} merged: ${t.key} went back for its after-merge steps`);
    f.finished = PASS_AT;
    return false;
  }
  const resumed = toResume(t) || toHandoff(t);
  // A try whose worker started already (fix.started) and was requeued since may have moved the head itself.
  const ran = resumed || Boolean(f.started);
  const verb = resumed ? 'resumed' : ran ? 'spawned again' : 'spawned';
  // A renames fix holds the merge as an instruction does (merge-driver.sh instruction_held), so a moved head does not end it either.
  const headBound = Boolean(f.head) && !ran && redraftable(f);
  const what = `${tryLabel(f)} on PR #${f.pr}`;
  let v = null;
  try { v = JSON.parse(readOrThrow(`gh pr view ${f.pr}`, 'gh', ['pr', 'view', String(f.pr), '--repo', GH_REPO, '--json', `state,headRefOid,mergedAt${f.kind === 'rereview' ? ',reviews' : ''}`], { proven: true })); } catch (e) {
    UNREADS.note({ key: t.key, pr: f.pr }, e.message); sayWait('rerun', `${t.key}: its ${what} was not ${verb}: the PR could not be read to check it is still open${headBound ? ' at the try\'s head' : ''} (${e.message}). The next pass reads it again`);
    return true;
  }
  if (!v?.state || (headBound && !v.headRefOid)) {
    UNREADS.note({ key: t.key, pr: f.pr }, `GitHub gave no ${v?.state ? 'head' : 'state'} for it`); sayWait('rerun', `${t.key}: its ${what} was not ${verb}: gh gave no ${v?.state ? 'head' : 'state'} for the PR, so it is not known to be open${headBound ? ' at the try\'s head' : ''}. The next pass reads it again`);
    return true;
  }
  const merged = v.state === 'MERGED'; UNREADS.got({ key: t.key, pr: f.pr });
  const posted = v.state === 'OPEN' && redraftable(f) && verdictPosted(t, f, v, conflictHandle, ran);
  const ended = merged ? `PR #${f.pr} merged${v.mergedAt ? ` at ${v.mergedAt}` : ''}`
    : v.state === 'CLOSED' ? `PR #${f.pr} was closed unmerged`
    : headBound && v.headRefOid !== f.head ? `head moved: PR #${f.pr} is at ${String(v.headRefOid).slice(0, 9)}, past ${String(f.head).slice(0, 9)} the try was made for`
    : posted ? `a review verdict is posted at PR #${f.pr}'s head ${String(v.headRefOid).slice(0, 9)} since the try was queued` : null;
  if (!ended) return false;
  const said = `${v.state === 'OPEN' ? `${prVerdict(f.pr, t)}; ` : ''}its ${what} was not ${verb}, ${ended}: the try is finished`;
  const line = `${t.key}: ${said} and the ticket done on its PR again`;
  if (DRY) { report.done.push(`${line} (dry run: nothing recorded)`); return true; }
  // A try whose worker ran stays a try made. Its spawn cleared result, so the PR is put back.
  const unrun = ran ? [] : unrunFields(t, f);
  q('set', t.key, `fix.finished=${PASS_AT}`, `fix.ended=${ended}`, ...unrun, `result.pr=${f.pr}`, 'state=done', 'handoff=null', ...(resumed ? ['resume=null'] : []), 'worktree_busy=null');
  if (posted && f.then) { thenStage(t, { log: '', h: '', pr: f.pr, stage: String(f.then), line: said, ended }); return true; }
  // --pr replaces the ticket's merge record, so a merge already recorded on this PR (and who merged it) is
  // kept; one recorded on an earlier PR is replaced, and this one owes the tracker Done step.
  if (merged) q('merged', t.key, ...(v.mergedAt ? [v.mergedAt] : []), ...(t.merge?.pr != null && Number(t.merge.pr) === Number(f.pr) ? [] : ['--pr', String(f.pr)]));
  report.done.push(merged ? `${line}, recorded merged` : line);
  return true;
}
export function fixStarted(ctx, t) { return fixStartSets(t, ctx.PASS_AT); }
// A spawn from Stage 0, with no worker's session, fix try or PR in this repo behind it.
export const startsFresh = (t) => !toResume(t) && !toHandoff(t) && !t.login_move && !(t.fix && !t.fix.finished) && t.result?.pr == null && t.draft_pr == null;
// A ticket whose triage record puts its code in another configured repo (desk-env.mjs triagePlacement)
// is admitted there by intake.mjs admit and leaves this queue. One naming a repo with no config here,
// or whose admit there fails, parks with what settles it, and so does one that tickets here are held
// behind, which a drop would leave waiting on a merge that never lands here (as queue.mjs transfer
// refuses). No worker is spawned either way.
function handAway(ctx, t, p) {
  const { dry: DRY, E, q, queue, report, sayWait } = ctx;
  const park = (line) => {
    if (!DRY) q('park', t.key, line);
    report.parked.push(`${t.key}: ${line}`);
  };
  // This copy would refuse that admit until it is dropped, unless the admit names this repo as handing it over.
  const admit = `DESK_ADMIT_FROM=${E.currentRepo().slug ?? ''} node intake.mjs admit ${t.key}`;
  if (p.unknown) return park(`${p.why}, so no worker was spawned: which repo does it run in? Admit it in that repo's checkout with ${admit}, then queue.mjs drop ${t.key} here`);
  const behind = Object.values(queue().tickets).filter((o) => o.key !== t.key && [...blockersOf(o), ...behindRelease(o)].includes(t.key)).map((o) => o.key);
  if (behind.length) return park(`${p.why}, so no worker was spawned, but ${behind.join(', ')} ${behind.length === 1 ? 'is' : 'are'} held behind it here: release or drop ${behind.length === 1 ? 'it' : 'them'}, then admit ${t.key} in ${p.ghRepo}'s checkout with ${admit} and queue.mjs drop ${t.key} here`);
  if (DRY) {
    sayWait('rerun', `${t.key}: ${p.why}: would be admitted into ${p.ghRepo} and taken out of this queue (dry run)`);
    return;
  }
  const h = E.admitInRepo(p, t.key, { by: 'pass' });
  if (!h.ok) return park(`${p.why}, so no worker was spawned, but admitting it into ${p.ghRepo} failed (${h.why}). Admit it there: ${h.cmd}, then queue.mjs drop ${t.key}`);
  if (q('drop', t.key)) report.done.push(`${t.key}: ${p.why}, so it was admitted into ${p.ghRepo} (${h.line}) and taken out of this queue, no worker spawned`);
  else report.failed.push(`${t.key}: admitted into ${p.ghRepo} (${h.line}), but not taken out of this queue: queue.mjs drop ${t.key}`);
}

// The rows a ticket starting fresh needs that the config lacks, as the park line that asks for them, or
// null: a ticket that renders (its triage record's `renders`) has its screenshots taken signed in, so
// with an app to run (§4 Dev server) and §4 Test sign-in unset it would only park on NOSIGNIN after
// its PR opens. `none` there is the person's answer that no app needs signing in to.
function rowsNeeded(ctx, key, rec) {
  const { state: STATE, dry: DRY, E, report } = ctx;
  if (rec?.renders !== true) return null;
  let dev, signin;
  try { dev = E.configValues('dev-cmd'); signin = E.configValues('test-signin'); } catch { return null; }
  if (!dev || E.isNone(dev) || signin) return null;
  // A user the repo's seed files create, for its one app, is desk's to take where the config lacks the row:
  // written noted as desk's and logged for the check-in digest, and the ticket spawns.
  if (!DRY) {
    try {
      const config = E.configPathOrNull();
      const m = E.configDrift({ config }).missing.find((x) => x.section === '4' && x.label === '"Test sign-in"');
      const root = E.configFileRoot(config) ?? E.currentRepo().dir;
      const c = m && considered(m, { root, devDirs: devDirsIn(dev) });
      const took = c ? takeRows(config, [{ m, ...c }], { slug: E.repoSlug(), state: E.repoStateOf(STATE) }) : null;
      if (took?.done.length) {
        report.recovered.push(`${key}: desk set config ${took.done[0]} (${c.why}), so its screenshots can sign in; ${took.unlogged.length ? `the decision log could not be written (${took.unlogged[0]}), so the check-in digest does not list it: the row's note in the config says it is desk's` : 'in the check-in digest'}`);
        return null;
      }
    } catch { /* not taken: the person is asked, below */ }
  }
  return `NEEDS ROW — ${key} renders, so its screenshots sign in as a test user, and §4 Test sign-in is unset, so no worker was spawned to park on it after its PR opens. Add one item per app a §4 Dev server item names, \`<app dir>: <email>\` (bare for the root), of an existing development user who holds the grant its signed-in pages need, never a password, or \`none\` where no app needs signing in to. Where the config has no such row, add it with node ${join(E.runBin(), 'desk-env-cli.mjs')} add-row 4 "Test sign-in" "<value>"; else set it in ${E.configPathOrNull() ?? 'the config'}. Then requeue it`;
}

// A worktree held is kept on the ticket (`worktree_busy`), so desk-q and desk-needs-you show it as
// needing the person (desk-q worktreeBusy) and not as ready; it is dropped once a pass finds it clean.
export const busyNow = new Map();
// The decision is pass/spawn-loop.mjs decideSpawn, run for each candidate in turn: its snapshot is the
// loop's state as the candidate's turn comes, its reads and locked writes are the handlers below, made
// as the decision yields them (runSteps), and its last action is the verdict. A `start` verdict's
// worker is started by pass.mjs startHere.
export function SPAWN_HANDLERS(ctx) {
  const { state: STATE, dry: DRY, health: HEALTH, CHAIN, CHAIN_IN, PASS_AT, PHASE_HANDLERS, PIN_MOVED, QUEUE_FILE, WORKTREES, chainTakesTicket, clearsRead, holdsOnBudget, kindArgs, lockQueueHeld, lockQueueHolds,
    loginRefused, personStall, q, refreshReadRepos, report, sayWait, shippedElsewhere, triageRec } = ctx;
  return {
    ...PHASE_HANDLERS,
    'pilot-gate': (a, s) => pilotStart({ ticket: a.key, activity: s.t.pilot?.activity }),
    'file-budget': (a, s) => holdsOnBudget(s.t),
    'fix-try-stale': (a, s) => fixTryStale(ctx, s.t),
    // Shipped outside its worker, but with a PR of its own still open (closeout.mjs openPrOf): the done
    // record is refused, naming that PR, and it spawns as any other ticket does, its worker on that PR.
    shipped: (a, s) => {
      const hit = shippedElsewhere(s.t);
      if (!hit) return null;
      const open = openPrOf(s.t, { pr: hit.pr ?? null, how: 'merged', read: (n) => clearsRead.pr(n).state });
      if (!open) return hit;
      report.clears.push(`${openPrRefusal(a.key, open)}, though ${hit.pr != null ? `PR #${hit.pr} merged from ${hit.branch}` : 'it is Done in Jira'} outside its worker`);
      return null;
    },
    fresh: (a, s) => startsFresh(s.t),
    placement: (a) => triagePlacement(triageRec(a.key)),
    'rows-needed': (a) => rowsNeeded(ctx, a.key, triageRec(a.key)),
    busy: (a, s) => busyWorktree(ctx, s.t, { push: true }),
    'busy-held': (a) => { busyNow.set(a.key, a.cause); },
    'lock-queue': (a, s) => lockQueueHolds(s.t),
    'lock-queue-held': (a) => { lockQueueHeld.push(a.key); },
    'claim-upload': (a) => {
      try { return { ok: true, up: DRY ? UQ.inFlight(UQ.readUploadQueue(), QUEUE_FILE, a.key) : UQ.claimForSpawn(QUEUE_FILE, a.key) }; } catch (e) { return { ok: false, why: e.message }; }
    },
    'read-repos': () => (ctx.readRepoFailures ??= refreshReadRepos()),
    login: (a, s) => {
      // A round resumed at a later stage (handoff.mjs resumedStage) commits and pushes, so it asks as such work (startPick).
      const off = a.checkpoint ? PL.checkpointPick(ctx, s.t.checkpoint) : LC.offPinStart(ctx, CHAIN_IN.pin, PIN_MOVED, s.t, WORKTREES);
      const pick = off !== undefined ? off : CHAIN && chainTakesTicket(s.t) ? LC.chainPick(ctx, CHAIN) : PL.startPick(ctx, { ...a, later: existsSync(join(WORKTREES, s.t.key)) && resumedStage(s.t) != null });
      if (!pick) loginRefused.push(a.key);
      return pick;
    },
    'take-slot': () => { ctx.attempts += 1; },
    'take-cloud-slot': () => { ctx.cloudAttempts += 1; },
    // Its place at start: location says where it runs from here on (cloud_ok keeps that it could run in
    // the cloud, for a requeue), and start_place what desk-q shows, with why.
    place: (a, s) => {
      const fields = placeTicket(s.t, { where: a.where, why: a.why, cloudFix: a.cloudFix ?? s.cloudFix, at: PASS_AT, pushed: !!a.pushed });
      if (!DRY) q('set', a.key, ...fields);
    },
    'route-held': (a, s) => RH.candidateHeld(ctx, s.t, a.pick),
    setup: (a, s) => setUpWorktree(ctx, s.t),
    'remote-hung': (a) => { markRemoteHung(a.why); },
    'db-down': (a) => {
      ctx.dbDown = markHealthFailed('database', a.why, { state: STATE });
      HEALTH.line = ctx.dbDown.line;
      HEALTH.push.push(ctx.dbDown.push);
      personStall(ctx.dbDown.stall);
    },
    skip: () => {},
    'record-done': (a, s) => {
      const before = report.failed.length;
      // shipped_pr keeps it live until a pass reads that PR's review (harvest.mjs postMergeUnmade), as the
      // merge driver's record does: a kept status names an earlier PR, or none once dropped.
      if (!DRY) q(...(a.dropStatus ? [...shippedSet({ ...s.t, pr_status: null }, a.how, a.pr, a.mergedAt), 'pr_status=null'] : shippedSet(s.t, a.how, a.pr, a.mergedAt)),
        ...(a.pr != null ? [`shipped_pr=${a.pr}`] : []));
      if (report.failed.length === before) report.done.push(a.line);
    },
    park: (a) => {
      // The spawn loop parks only when a ticket could not be spawned (an unreachable host, a failed
      // worktree setup): a failure, not a question.
      q('park', a.key, ...kindArgs({ ...a, kind: 'failure' }), a.line);
      report.parked.push(`${a.key}: ${a.line}`);
    },
    'park-ask': (a, s) => {
      // A design park whose issue changed the ticket file is not parked (pass/start-local.mjs refreshDesignPark).
      const refreshed = a.design && !DRY ? refreshDesignPark(ctx, s.t) : null;
      if (refreshed) return sayWait('rerun', `${a.key}: not parked on its design${refreshed.line}; its worktree setup reads the refreshed ticket on the next pass`);
      // A question for the person before any worker runs: no slot is taken.
      if (!DRY) q('park', a.key, ...kindArgs({ ...a, kind: 'question' }), a.line);
      report.parked.push(`${a.key}: ${a.line}`);
    },
    'hand-away': (a, s) => handAway(ctx, s.t, a.placement),
    // A fix try held until its cloud PR's session is archived: a live one is recorded abandoned and put on
    // needs-you's archive list (abandonCloud), and one already abandoned is put there if it is not yet.
    'cloud-archive-wait': (a, s) => {
      const live = cloudSessionLive(s.t);
      if (DRY) return live ? 'its session would be recorded abandoned (dry run: nothing recorded)' : 'its session is recorded abandoned (dry run: needs-you\'s archive list not checked)';
      return live ? abandonCloud(ctx, s.t, null) : listForArchive(ctx, s.t);
    },
    // A try whose archive wait lapsed runs here (DS-1296): the session it no longer waits on is given its
    // PR's head now (abandoned_head), so setUpWorktree reads the branch against it and lateCloudPush
    // reports a push from it, or puts it on watch from the head the local writer starts at.
    'archive-watch': (a, s) => {
      const c = s.t.cloud ?? {};
      if (c.abandoned_head || DRY) return { ok: true };
      const got = cloudFixHead(ctx, s.t);
      if (!got.head) return { ok: false, why: got.why };
      const cloud = { ...c, abandoned_head: got.head };
      q('set', s.t.key, `cloud=${JSON.stringify(cloud)}`);
      s.t.cloud = cloud;
      return { ok: true };
    },
    start: () => {},
  };
}
