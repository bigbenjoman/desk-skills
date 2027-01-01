// What the fix tries step does once pass/fix-tries.mjs has decided: the reads its calls make (a PR's
// conflicting files, whether a person has seen it, its scope, its review threads) and the writes that
// carry a call out (the threads a try worked, a branch refresh, the try itself). Each takes the pass
// context (pass/ctx.mjs) first and reads the pass's state from it at the call, by its pass.mjs name
// (MAIN, STATE and DRY as its main, state and dry).
import { agentSettles } from '../accept-gaps.mjs';
import { driverHolds } from '../base-reads.mjs';
import { readTriage } from '../batch-state.mjs';
import { listBatches } from '../batches.mjs';
import { buildRecord } from '../check-build.mjs';
import { seatWait } from '../codex-login.mjs';
import { onUnlessOff } from '../config-schema.mjs';
import { importOnly } from '../conflict-record.mjs';
import { clipText } from '../cut-text.mjs';
import { askCategoryIn } from '../decisions.mjs';
import {
  WAITING_CLASSES,
  fixClass,
  keptHold,
} from '../failure-class.mjs';
import {
  REPEAT_STOP,
  ROUND_LOG,
  acceptedGaps,
  adoptedCall,
  awaitsAcceptance,
  ciReviewOwed,
  feedbackReply,
  personGapsIn,
  queuedSince,
  repeatStopMode,
  roundMode,
  roundUnchanged,
  roundWaitText,
  stuckLessHeld,
  withFinish,
} from '../fix-tries.mjs';
import { recordWait } from '../levers-trips.mjs';
import { blockersOf } from '../queue-states.mjs';
import { gitErrorLine } from '../read-repos.mjs';
import { ticketStarts, ticketTries } from '../rework.mjs';
import { workerLogs } from '../worker-cost.mjs';
import {
  THREADS_QUERY,
  cachedThreads,
  dropThreads,
  localReviewSet,
  readThreads,
  readVerdict,
} from '../review-threads.mjs';
import {
  outOfScope,
  triagedScope,
} from '../scope-report.mjs';
import {
  buildCall,
  humanReviewed,
  verdictReadAt,
} from '../undraft.mjs';
import { conflictListAt, conflictNow, decideConflictNow, tryLabel } from './fix-tries.mjs';
import {
  cloudHead,
  conflictFilesIn,
  fixTryQuote,
  mergeExtra,
  verdictHandle,
} from './shared.mjs';
import {
  rerunDraft,
  reviewComments,
  stepCause,
  updateBranch,
} from './undraft-run.mjs';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

// The files a PR conflicts on, as git works them out against the base; null when it cannot. The
// merged tree, its conflicting files written with diff3 markers whatever the host's git config, is
// kept by branch with those files (CONFLICT_TREES) for importOnlyIn and the conflict_now step; where it
// names none, why is kept there instead (`unread`), unless an earlier read this pass named them.
export function conflictFiles(ctx, branch) {
  if (!branch) return null;
  const unread = (why) => { if (!ctx.CONFLICT_TREES.get(branch)?.files) ctx.CONFLICT_TREES.set(branch, { unread: why }); return null; };
  const fetched = ctx.shOut('git', ['-C', ctx.main, 'fetch', '-q', 'origin', ctx.DEFAULT_BRANCH, branch]);
  if (!fetched.ok) return unread(`git could not fetch its branch and ${ctx.DEFAULT_BRANCH}${gitSaid(fetched.out)}`);
  let o;
  try { o = execFileSync('git', ['-C', ctx.main, '-c', 'merge.conflictStyle=diff3', 'merge-tree', '--write-tree', '--name-only', '--no-messages', `origin/${ctx.DEFAULT_BRANCH}`, `origin/${branch}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) {
    if (e.status !== 1) return unread(`git could not merge it with ${ctx.DEFAULT_BRANCH}${gitSaid(e.stderr)}`);
    o = String(e.stdout ?? '');
  }
  const files = conflictFilesIn(o);
  if (!files) return unread(`git names no file in conflict between it and ${ctx.DEFAULT_BRANCH}`);
  ctx.CONFLICT_TREES.set(branch, { tree: o.split('\n')[0].trim(), files });
  return files;
}
// Git's own error in output `text`, as ` (<line>)`, or '' where it gave none.
function gitSaid(text) {
  const line = gitErrorLine(text);
  return line ? ` (${clipText(line, 160)})` : '';
}
// Why the pass's last read of `branch` named no conflicting file.
const conflictUnreadWhy = (ctx, branch) => (branch ? ctx.CONFLICT_TREES?.get(branch)?.unread : 'the ticket records no branch') ?? 'no read of them was made';
// Of `files`, those whose conflicts on `branch`'s merged tree are on import lines only
// (conflict-record.mjs importOnly). A file git will not show is not.
export function importOnlyIn(ctx, branch, files) {
  const tree = ctx.CONFLICT_TREES.get(branch)?.tree;
  if (!tree) return [];
  return files.filter((f) => {
    const r = ctx.shOut('git', ['-C', ctx.main, 'cat-file', 'blob', `${tree}:${f}`]);
    return r.ok && importOnly(r.out);
  });
}
// The step runSteps (run-phase.mjs) runs to keep the files each PR conflicts on now, for desk-q and its
// audit (decideConflictNow). `queue()` reads the queue as it stands, and `handlers` and `report` are the
// pass's. A branch is read again only where no step before this one read it this pass.
export function conflictNowStep(ctx, { queue, handlers, report }) {
  return {
    name: 'conflicting files',
    snapshot: () => ({ tickets: Object.values(queue().tickets), dry: ctx.dry }),
    decide: decideConflictNow,
    handlers: { ...handlers, 'conflict-files': (a) => ctx.CONFLICT_TREES.get(a.branch)?.files ?? conflictFiles(ctx, a.branch), 'conflict-unread': (a) => conflictUnreadWhy(ctx, a.branch) },
    report,
  };
}
// Whether anyone but the user's own handle, and not a bot, has reviewed or commented on PR n: the line
// between §3 pr-conflict-unreviewed and pr-conflict-reviewed, read as a draft's is (undraft.mjs). Unread,
// it counts as reviewed. Read live, or as GitHub has just said it still is (`proven`), never from the
// mirror: it decides which row lets a push go, and is asked every pass while a PR waits on that row.
export function humanSeen(ctx, { key, pr: n }) {
  return ctx.UNREADS.next({ key, pr: n, type: 'human-seen' }, (unread) => {
    const r = ctx.shOut('gh', ['pr', 'view', String(n), '--repo', ctx.GH_REPO, '--json', 'reviews,comments'], { proven: true });
    let v = null;
    try { v = r.ok ? JSON.parse(r.out) : null; } catch { /* unread */ }
    if (!v || typeof v !== 'object') { unread(r.ok ? 'GitHub gave no reviews for it' : r.out); return true; }
    return humanReviewed(v, ctx.conflictHandle);
  });
}
// What a review fix try weighs a widening round against (fix-tries.mjs widening): PR n's files at head
// that its triaged scope does not cover, as the out-of-scope report reads them (null when either
// cannot be read), and the ticket's title from its triage record.
export function scopeOutside(ctx, n, head, key) {
  const scope = triagedScope(ctx.state, key);
  const files = Array.isArray(scope) ? ctx.prFiles(n, head) : null;
  return files ? outOfScope(files, scope, ctx.incidental) : null;
}
export function triageTitle(ctx, key) {
  try { return readTriage(ctx.state, key)?.summary ?? null; } catch { return null; }
}
// A PR's reviews in a THREADS_QUERY payload, or undefined.
const reviewNodes = (payload) => payload?.data?.repository?.pullRequest?.reviews?.nodes;
// The desk-format verdict a live read (`payload`) found at ready PR s's head before a review try went out
// (pass/fix-tries.mjs liveReviewHold), recorded at that head as atHead's is, whatever waits on it: with it
// on the ticket, reviewTry sends that head no review try, and what still holds the PR is the person's.
// -> whether one was there to record.
export function recordPosted(ctx, t, s, payload) {
  const handle = verdictHandle(t, s.pr, ctx.conflictHandle, reviewNodes(payload));
  const r = verdictReadAt(reviewNodes(payload), handle, s.head, cloudHead(t));
  if (!r) return false;
  ctx.recordVerdict(t.key, s.pr, s.head, r.location);
  if (r.location === 'cloud') ctx.enrollShadow(t.key, s.pr, s.head, reviewNodes(payload), handle);
  return true;
}
// The reads fix-tries.mjs's calls make for ready PR s of ticket t, each run only when a call makes it:
// fixCall's ctx, the head against the base (baseMerge, and moves() read afresh for the verdict try), a
// review's inline comments, and the verdict at the head.
export function fixReads(ctx, t, s, dirty, dirtyFiles) {
  const { E } = ctx;
  const n = s.pr;
  const moves = ctx.baseMoves(t, s.head);
  const { baseMerge, behind } = moves;
  const inline = new Map();
  // A clean verdict read at the head this pass is noted (cleanNow), so the manual-merge report puts that head
  // to the person even where a fix try left it owing a review (reviewOwedHold).
  const seenClean = (r) => { if (r?.clean && r.head) ctx.cleanNow.add(`${t.key}@${r.head}`); return r; };
  const handleIn = (payload) => verdictHandle(t, n, ctx.conflictHandle, reviewNodes(payload));
  const calls = {
    // Out of draft, a §4 Check builds check is built as a draft's is, where §3 ci-rerun lets the pass.
    repo: ctx.GH_REPO, base: ctx.DEFAULT_BRANCH, ...ctx.gateLists(), mergeExtra: mergeExtra(), ...ctx.clearsRows, stateChecks: ctx.stateRow.checks,
    behind,
    build: (failing, gate) => buildCall({ pending: gate?.pending ?? [], running: gate?.running, failing }, { builds: ctx.buildRow.checks, rerun: E.classPerm('ci-rerun'), built: (head) => buildRecord(ctx.BUILD_DIR, n, head), behind }, n, s.head, t),
    ...ctx.driverReruns(n, s.head),
    // Only a merge driver the grant covers reruns a red check, running or started by the supervisor,
    // where §3 ci-rerun lets it (desk-q.mjs holdContext rerunsRun): without one a try waits on no rerun.
    rerunsRun: !!E.mergeGrant(ctx.queue()).by && (E.mergeDriverHolder(ctx.state) != null || ctx.queue().supervised === true || ctx.PASS_BY === 'supervisor')
      && E.classPerm('ci-rerun') === 'yes',
    rerunPerm: E.classPerm('ci-rerun'),
    waived: (names) => ctx.waivedAt(n, s.head, s.checks, names),
    conflictFiles: () => (dirty ? dirtyFiles : conflictFiles(ctx, t.branch)),
    baseAt: () => ctx.baseReader.baseAtOf(s.head),
    // A red-checks try that repeats the last one's failure (fix-tries.mjs repeatOf), under config §3b.
    repeatStop: repeatStopMode(E.configValue(REPEAT_STOP)),
    ownOnly: (from) => !!moves.ownOnly?.(from),
    ...ctx.baseReads(s.head),
  };
  return {
    ctx: calls,
    baseMerge,
    moves: () => ctx.baseMoves(t, s.head),
    outside: () => scopeOutside(ctx, n, s.head, t.key),
    title: () => triageTitle(ctx, t.key),
    // The criteria the ticket file's Decisions settle, so a measurement asked and answered is not asked again.
    settled: () => ctx.settledOf(t.key),
    // The review gaps the person accepted on the PR since desk's review at its head that settleAcceptance
    // would send to a worker, read live with its logins, which get no fix try (DS-1674). [] where unread.
    accepted: () => {
      try { return acceptedGaps(t, ctx.readAccepting(n, t.key), { logins: ctx.conflictHandle, head: s.head }); } catch { return []; }
    },
    // Read once per review: several of the calls above may ask for the same one's.
    comments: (id) => {
      if (inline.has(id)) return inline.get(id);
      const r = reviewComments(ctx, id, { key: t.key, pr: n });
      if (r.error) ctx.out.push(`fix tries: PR #${n} (${t.key}): its review's inline comments could not be read (${r.error}), so only its body's findings count`);
      inline.set(id, r.comments);
      return r.comments;
    },
    // The verdict at the head, read whatever waits on it, and recorded nowhere: what tells a head that merges
    // from the base alone moved since its last clean verdict, with no §4 Local review or merge grant too.
    verdict: (payload, carry, scope) => seenClean(readVerdict(payload, { handle: handleIn(payload), clean: E.configValue('clean-verdict'), carry, scope, cloudHead: cloudHead(t) })),
    // Read where the merge driver waits on a verdict, or where a fix try pushed the head CI-first and so owes
    // it a review (ciReviewOwed), merge grant or none: `owed` marks the latter.
    atHead: (payload, carry, scope) => {
      if (!localReviewSet(E.configValue('local-review'))) return null;
      const owed = !E.mergeGrant(ctx.queue()).by && ciReviewOwed(t, s.head);
      if (!owed && !E.mergeGrant(ctx.queue()).by) return null;
      const r = seenClean(readVerdict(payload, { handle: handleIn(payload), clean: E.configValue('clean-verdict'), carry, scope, cloudHead: cloudHead(t) }));
      if (r?.location) ctx.recordVerdict(t.key, n, r.head, r.location, !!r.carried);
      if (r?.location === 'cloud') ctx.enrollShadow(t.key, n, r.head, reviewNodes(payload), handleIn(payload));
      return r && owed ? { ...r, owed: true } : r;
    },
    posted: (payload) => recordPosted(ctx, t, s, payload),
    seatWait: () => seatWait(s.head),
  };
}
// The repo's named batches that still exist, or null where they cannot be listed.
export function liveNamed() { try { return listBatches().map((b) => b.name).filter(Boolean); } catch { return null; } }
// With `gate`, the read also holds `gateReview`: the latest desk-review a §4 Gate reviewer posted, where
// it is at the head and not clean, read apart from desk's own so a later verdict of desk's cannot hide
// it. A PR the reviewer check holds still gets those findings fixed (pass/fix-tries.mjs heldTry).
// `t`, the PR's ticket, where it has one: on a cloud ticket's own PR the login that opened it counts with
// the handle (verdictHandle), as in the verdict read at its head.
// The read comes from the disk cache the merge driver shares while the PR's head and updatedAt, as this
// pass's status read gave them, are unchanged (PR_FINGERPRINTS); a PR not read this pass goes to GitHub,
// and so does a `fresh` read: the one a step that resolves threads decides on (pass/pr-read.mjs).
// `unread(why)` is called where the read failed, with GitHub's reason.
export function readFeedback(ctx, n, gate = false, t = null, fresh = false, unread = () => {}) {
  const [owner, name] = ctx.GH_REPO.split('/');
  const r = cachedThreads({ dir: ctx.E.cacheDir(), repo: ctx.GH_REPO, n, ...(fresh ? {} : ctx.PR_FINGERPRINTS.get(String(n))),
    read: () => ctx.shOut('gh', ['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${n}`, '-f', `query=${THREADS_QUERY}`]) });
  if (!r.ok) { unread(r.out); return null; }
  try {
    const payload = JSON.parse(r.out);
    const clean = ctx.E.configValue('clean-verdict');
    // Only a live read is compared with the mirror's copy: a kept one may predate it.
    const read = readThreads(payload, { handle: verdictHandle(t, n, ctx.conflictHandle, reviewNodes(payload)), clean, shadow: r.cached ? null : { repo: ctx.GH_REPO, n } });
    const g = gate && ctx.gateHandle();
    if (!read) unread('GitHub gave no reviews for it');
    return read && { ...read, payload, ...(gate ? { gateReview: (g && readThreads(payload, { handle: g, clean })?.review) || null } : {}) };
  } catch { unread('GitHub gave no reviews for it'); return null; }
}
// Replies on each thread a finished feedback try worked, then resolves it: -> the ids resolved. Each
// step is recorded on the try (fix.replied, fix.resolved), so a pass that stops between them neither
// replies twice nor leaves a thread replied on and open.
export function settleWorked(ctx, t, n, head, worked) {
  if (ctx.dry) { ctx.out.push(`fix tries (dry run): would reply on and resolve ${worked.length} thread(s) fix try ${t.fix.try} worked on PR #${n} (${t.key})`); return []; }
  const replied = [...(t.fix.replied ?? [])], resolved = [...(t.fix.resolved ?? [])];
  for (const x of worked) {
    if (!replied.includes(x.id)) {
      const r = ctx.replyThread(x.id, feedbackReply(t.fix, head));
      if (!r.ok) { ctx.out.push(`fix tries: PR #${n} (${t.key}): thread ${x.text} could not be replied on (${r.why}); the next pass tries again`); continue; }
      replied.push(x.id);
    }
    const r = ctx.resolveThread(x.id);
    if (r.ok) resolved.push(x.id);
    else ctx.out.push(`fix tries: PR #${n} (${t.key}): thread ${x.text} could not be resolved (${r.why}); the next pass tries again`);
  }
  // The replies and resolves change what the PR's kept threads say, and a resolve need not move updatedAt.
  // Dropped after them, so a read the merge driver kept meanwhile goes too.
  if (worked.length) { dropThreads(ctx.E.cacheDir(), ctx.GH_REPO, n); ctx.facts.wrote(n); }
  ctx.q('set', t.key, `fix.replied=${JSON.stringify(replied)}`, `fix.resolved=${JSON.stringify(resolved)}`);
  t.fix = { ...t.fix, replied, resolved };
  const now = worked.filter((x) => resolved.includes(x.id));
  if (now.length) ctx.out.push(`fix tries: PR #${n} (${t.key}): replied on and resolved ${now.length} thread(s) fix try ${t.fix.try} worked, now at ${String(head).slice(0, 12)}`);
  return now.map((x) => x.id);
}
// A PR red only where its base was red when it branched, the base green since (fix-tries.mjs staleBase):
// its branch is updated from the base, under its preview-build unit as a push is, so its checks run
// afresh with no re-run and no fix try. Done or refused, the update is recorded at this head
// (`base_refresh`), so it is tried once per head and a refusal goes the PR's usual way on the next pass;
// one waiting on the preview build, or that got no answer, records nothing and is tried again.
export function refreshBranch(ctx, t, n, head, c) {
  const { DEFAULT_BRANCH, lastLine } = ctx;
  if (ctx.dry) { ctx.out.push(`fix tries (dry run): would update PR #${n} (${t.key})'s branch from ${DEFAULT_BRANCH}: ${c.why}`); return; }
  const r = updateBranch(ctx, t, n, t.branch, head);
  if (r.wait) { ctx.out.push(`fix tries: PR #${n} (${t.key}) waits for its branch update from ${DEFAULT_BRANCH}: it ${r.wait}`); return; }
  if (r.unreached) { ctx.out.push(`fix tries: PR #${n} (${t.key})'s branch update from ${DEFAULT_BRANCH} got no answer (${lastLine(r.out)}); the next pass tries again`); return; }
  const rec = { head, at: ctx.PASS_AT, ok: r.ok, checks: c.checks, ...(r.ok ? {} : { out: lastLine(r.out) }) };
  ctx.q('set', t.key, `base_refresh=${JSON.stringify(rec)}`);
  t.base_refresh = rec;
  if (r.ok) ctx.out.push(`fix tries: PR #${n} (${t.key}) had its branch updated from ${DEFAULT_BRANCH} (gh pr update-branch): ${c.why}`);
  else ctx.sayWait('rerun', `${t.key}: PR #${n}: ${c.checks.join(', ')} ${c.checks.length === 1 ? 'was' : 'were'} red on ${DEFAULT_BRANCH} where it branched and ${DEFAULT_BRANCH} is green since, but updating its branch was refused (${lastLine(r.out)}), so it goes its usual way from the next pass`);
}
// A review try with nothing new since the last one ended (fix-tries.mjs roundUnchanged), under config §3b
// review-round-change: logged once per round as would_skip_round in ROUND_LOG, and at `on` held, with the
// round recorded on the ticket (round_wait) for desk-q. -> whether the try is held.
export function heldRound(ctx, t, n, s) {
  const mode = roundMode(ctx.E.configValue('review-round-change'));
  if (mode === 'off') return false;
  const r = roundUnchanged(t, s);
  if (!r) return false;
  const line = `${t.key}: PR #${n} ${roundWaitText(r.head)}; its last review try ended ${r.since} and nothing has changed since`;
  if (ctx.dry) { ctx.out.push(`review rounds (dry run): ${line}${mode === 'on' ? '' : ', so at on it would wait'}`); return mode === 'on'; }
  const held = mode === 'on';
  // One line per round, kept on the ticket: a held round is said again each pass, but logged once.
  const fresh = t.round_wait?.try_at !== r.try_at;
  if (fresh) {
    try { appendFileSync(join(ctx.state, ROUND_LOG), `${JSON.stringify({ event: 'would_skip_round', at: ctx.PASS_AT, ticket: t.key, pr: n, head: r.head, mode, try_at: r.try_at, since: r.since, held })}\n`); }
    catch (e) { ctx.out.push(`review rounds: ${t.key}'s round could not be logged (${e?.code ?? e?.message ?? e})`); }
  }
  if (fresh || t.round_wait.held !== held) {
    const rec = { try_at: r.try_at, head: r.head, pr: n, at: ctx.PASS_AT, held };
    ctx.q('set', t.key, `round_wait=${JSON.stringify(rec)}`);
    t.round_wait = rec;
  }
  if (!held) { ctx.out.push(`review rounds (report): ${line}; at on it would wait, so the try goes out as before`); return false; }
  ctx.sayWait('rerun', line);
  return true;
}
// A fixCall or reviewFix answer, carried out: `stuck` is recorded on the ticket and put to the person,
// `requeue` sends the ticket back for its fix try and appends the try to `fix_tries`, with its class
// (failure-class.mjs fixClass) recorded before the worker spawns, and `held` (base red) waits with no
// try. With the failure-class lever on (read per ticket, leverFor), one classed missing decision or
// dependency wait is not requeued (the item says what it waits for), and `rerun` re-runs a draft's
// checks classed runner or resource instead of spawning a fix worker, or a state check that failed on
// a GitHub read error, in draft or out, `wait` holding that rerun for the run to finish.
// -> 'requeued' where the try was written (a dry run writes none). Options, for a try sent in place of a
// Stage 7 resume (pass/fix-tries.mjs decideResumeConflicts): `requeue` false writes the try on a ticket
// that spawns as it is, without requeueing it; `fields` ({ field: value }) are written with the try and
// put back if its requeue is refused; `instead` names what the try replaces, for the report; `status` is
// the PR as this pass read it, which a review try's round is compared with (heldRound), else pr_status;
// `undraft` is a draft's record as this pass decided it, not on the ticket yet, which says whose step its
// STUCK line is.
export function applyFix(ctx, t, n, head, c0, { requeue = true, fields = {}, instead = null, status = null, undraft = null } = {}) {
  const { E, q, PASS_AT } = ctx;
  // A fix try queued since this pass read the ticket, or one the person sent that has not started, is
  // that try's: no stuck record or other try goes over it, and the spawn starts it.
  const queued = queuedSince(t, ctx.queue().tickets?.[t.key], PASS_AT);
  if (queued) { ctx.out.push(`fix tries: PR #${n} (${t.key}) is left to the fix try queued for it (${queued.what ?? queued.kind}), which the spawn starts`); return; }
  // An adopted PR with no ticket takes no try: what one would fix is put to the person, by name.
  const c = adoptedCall(n, c0, E.adoptedTicketless(t));
  // A review's try beside a check only a person clears (pass/fix-tries.mjs withBeside): that check is said here,
  // as the try takes the place of the stuck line that would name it. One wanting a waiver label gets it, as there.
  if (c0.left?.waiver?.length) ctx.addWaiverLabel(t, n, head, c0.left.waiver);
  if (c0.left) ctx.sayWait(stepCause(ctx, t, c0.left), `${t.key}: RED — PR #${n}: red beside its review, on what no worker clears: ${c0.left.why}`);
  const rec = keptHold(t.base_red, c, PASS_AT);
  if ('base_red' in c && JSON.stringify(t.base_red ?? null) !== JSON.stringify(rec)) {
    if (!ctx.dry) q('set', t.key, `base_red=${JSON.stringify(rec)}`);
    t.base_red = rec;
  }
  // The checks red beside the base's that a person clears are for whoever takes this PR's step. Where that is
  // not the person, they are said apart, as that owner's, and the base's red is left to be said alone.
  const own = c.beside ? stepCause(ctx, t, c.beside) : null, apart = !!own?.who;
  if (apart) ctx.sayWait(own, `${t.key}: RED — PR #${n} is held on the base, and red beside it on what no worker clears: ${c.beside.why}`);
  // Held only on checks the red base names, by their own names or as called jobs (driverHolds, as needs-you
  // reads them), it is one of the PRs the batch's red base line names; held on another too, or red beside
  // them on a check the person clears (`theirs`), it keeps its own line.
  const heldOn = c.base_red?.checks ?? [];
  if (c.call === 'held' && !c.label && (!c.theirs?.length || apart) && ctx.BASE_RED && heldOn.length && heldOn.every(driverHolds(ctx.BASE_RED.checks.map((b) => b.name), ctx.baseReader.callers))) {
    ctx.baseRedHeld.push(`#${n} (${t.key})`);
    ctx.stuckWaits.push({ key: t.key, cause: 'base red' });
    return;
  }
  // Held only on checks the batch's promotion PR fails too, it waits on that PR's check try, or on the
  // person's one line for that PR (pass.mjs promotionChecksStep).
  if (c.call === 'held' && !c.label && (!c.theirs?.length || apart) && heldOn.length && heldOn.every((x) => ctx.promotionHolds?.includes(x))) {
    ctx.out.push(`base red: PR #${n} (${t.key}) is held with no fix try, and waits on the batch's promotion PR, which fails ${heldOn.join(', ')} too`);
    ctx.stuckWaits.push({ key: t.key, cause: 'base red' });
    return;
  }
  // An outage's PRs are named in its one waiting line (pass/fix-tries.mjs decideOutage).
  if (c.call === 'held' && c.label === 'OUTAGE') {
    // Held on the outage alone, every red check is a held one, so a stuck record naming one drops it,
    // whatever route wrote it (red on the base before the base recovered, say), save a check still red
    // on the base, which the call names.
    const less = stuckLessHeld(t.stuck, n, ctx.outageHeld, { whole: true, onBase: c.base_red_checks ?? [] });
    if (less !== undefined && !ctx.dry) { q('set', t.key, `stuck=${JSON.stringify(less)}`); t.stuck = less; }
    ctx.out.push(`outage: PR #${n} (${t.key}) is held, with no fix try: ${c.why}`);
    return;
  }
  // Held on a check red on the base that no worker repairs: fixing the base, or reverting, is the person's.
  // Where a reviewer answered the approval red beside it, the line says what they answered (`own.adds`).
  if (c.call === 'held') { ctx.sayWait(own?.adds ? own : 'step', `${t.key}: ${c.label ?? 'BASE RED'} — PR #${n}: ${apart ? c.beside.base : own?.adds ? `${c.beside.base}. Red beside it: ${c.beside.why}` : c.why}`); return; }
  if (c.call === 'refresh') { refreshBranch(ctx, t, n, head, c); return; }
  if (c.call === 'wait') { ctx.out.push(`undraft: PR #${n} (${t.key}) stays draft for now: ${c.why}`); return; }
  if (c.call === 'rerun') {
    if (ctx.dry) ctx.out.push(`${c.ready ? 'fix tries' : 'undraft'} (dry run): would re-run ${[...c.gate.failedRuns.map((r) => `run ${r}`), ...(c.gate.failedJobs ?? []).map((j) => `job ${j.jobId} of run ${j.runId}`)].join(', ')} on PR #${n} (${t.key}): ${c.why}`);
    else rerunDraft(ctx, t, n, head, c);
    return;
  }
  // Gaps the person accepted, which only a verdict records (DS-1674): no fix try, but the worker that posts
  // the verdict again with them accepted (pass.mjs settleAcceptance), as for any acceptance on the PR.
  if (c.call === 'accepted') {
    const now = ctx.queue().tickets[t.key];
    if (now && now.state !== 'running' && now.state !== 'queued' && ctx.settleAcceptance(now)) return;
    ctx.sayWait('step', `${t.key}: PR #${n} gets no fix try for ${c.why}: a worker on the PR posts the verdict again with them accepted, and the next pass sends one if none has yet`);
    return;
  }
  if (c.call === 'stuck') {
    if (c.waiver?.length && ctx.addWaiverLabel(t, n, head, c.waiver)) return;
    // Its checks are kept by name, so desk-q drops one from the reason once it is green.
    // A stopped repeat keeps its failing lines and tries spent, which desk-q and needs-you say (fix-tries.mjs repeatOf).
    const checks = c.checks ? { lead: c.lead ?? null, checks: c.checks, ...(c.repeat ? { repeat: c.repeat } : {}) } : {};
    if (!ctx.dry && (t.stuck?.why !== c.why || t.stuck?.head !== head || (t.stuck?.act ?? null) !== (c.act ?? null))) q('set', t.key, `stuck=${JSON.stringify({ why: c.why, act: c.act, pr: n, head, at: PASS_AT, ...checks })}`);
    // Kept once the mark clears, so the levers evaluation reads a ticket that was ever stuck as not converged.
    const budget = !!t.was_stuck?.budget || /progress budget:/.test(c.why);
    if (!ctx.dry && (!t.was_stuck || (budget && !t.was_stuck.budget))) q('set', t.key, `was_stuck=${JSON.stringify({ at: t.was_stuck?.at ?? PASS_AT, budget })}`);
    // Stuck only on gaps desk settles itself (§3 accept-review-gaps unset, accept-gaps.mjs agentSettles):
    // settled now, so it is never a wait on the person (DS-1460 AC1).
    const gaps = personGapsIn(c.why);
    if (!ctx.dry && ctx.acceptAgent && gaps.length && gaps.every((g) => agentSettles(g, askCategoryIn))) {
      const now = ctx.queue().tickets[t.key];
      if (now && now.state !== 'running' && now.state !== 'queued' && awaitsAcceptance(now) && ctx.settleAcceptance(now)) return;
    }
    const now = undraft ? { ...t, pr_status: status ?? t.pr_status, undraft } : t;
    ctx.sayWait(stepCause(ctx, now, c), `${t.key}: STUCK — PR #${n}: ${c.why}`);
    return;
  }
  // A relist try answers the review already at the head, and a seat try is for the Codex seat the last one ended
  // without (REVIEW_TRIES_PER_HEAD of them at most), so neither waits for a change there.
  if (c.call === 'requeue' && c.fix?.kind === 'rereview' && !c.fix.relist && !c.fix.seat && heldRound(ctx, t, n, status ?? t.pr_status)) return;
  // While the disk or /tmp is full (hostFullNow) no fix try is written, so none is spent or started: the
  // PR is named in the step's one line, and the next pass with space back decides it afresh.
  const full = ctx.hostFullNow();
  if (full) { ctx.frozen.prs.push(`#${n} (${t.key})`); ctx.frozen.why ??= full; return; }
  const fc = fixClass(c.fix, t);
  if (ctx.leverFor('failure-class', t) && WAITING_CLASSES.includes(fc.class)) {
    const own = stepCause(ctx, t);
    ctx.sayWait(fc.class !== 'missing decision' ? 'priority' : own === 'step' ? 'answer' : own, `${t.key}: WAITING — PR #${n}: no fix try for ${c.fix.what}, classed ${fc.class}: ${fc.waiting}`);
    // The wait goes in the run record, where the stale-wait trip reads it (levers-trips.mjs).
    if (!ctx.dry) recordWait(ctx.state, t.key, { class: fc.class, waiting: fc.waiting, blockers: [...new Set(blockersOf(t))], pr: n, head }, PASS_AT);
    return;
  }
  // An escalation try's rebuild and diagnosis read the PR's base (fix-tries.mjs rebuildSteps, diagnose.mjs):
  // a review or red-check try carries none of its own, so it gets the PR's, as its last read gave it.
  const f = { ...c.fix, class: fc.class, class_rule: fc.class_rule, ...(c.fix.escalate && !c.fix.base ? { base: t.pr_status?.base ?? ctx.DEFAULT_BRANCH } : {}) };
  const insteadOf = instead ? `, instead of ${instead}` : '';
  // One in place of a Stage 7 resume runs before the report's lines are opened (`out`), so it is said
  // in the report's recovered group.
  const tell = (line) => (instead ? ctx.report.recovered : ctx.out).push(line);
  if (ctx.dry) { tell(`fix try (dry run): would ${requeue ? 'requeue' : 'send'} ${t.key} for ${f.kind === 'capture' ? 'a capture try' : f.extra ? `an extra ${f.kind === 'rereview' ? 'review' : 'fix'} try` : `try ${f.try} of ${f.of}`} on PR #${n} — ${f.what}${insteadOf}`); return; }
  const no = sendFixTry(t, f, { at: PASS_AT, fields, unread: conflictUnreadWhy(ctx, t.branch), set: (...pairs) => { q('set', t.key, ...pairs); return null; },
    requeue: () => { const rq = requeue ? ctx.qRun(['requeue', t.key]) : { ok: true }; return rq.ok ? null : rq.out.split('\n').pop(); } });
  if (no != null) {
    ctx.sayWait('rerun', `${t.key}: STUCK — PR #${n} ${f.what}, and its fix try could not be requeued (${no})`);
    return;
  }
  tell(`${tryLabel(f)}: ${t.key} ${requeue ? 'requeued' : 'sent'} for PR #${n} — ${f.what}${insteadOf}`);
  return 'requeued';
}

// Sends fix try `f`, made at `at`, to ticket `t`, with the queue `fields` written beside it: writes it on the
// ticket, requeues it and records it among the PR's tries. The try is written first, so the spawn that
// follows the requeue reads it; a refused requeue takes it back, and puts back the fields. `set(...pairs)`
// writes the ticket's fields and `requeue()` requeues it, each giving why it was refused, else null.
// A conflict try also writes the files it is for as `conflict_now`, those saved at the same head where this
// pass read none (conflictListAt), or why none are named (`unread`): the pass's conflict_now step
// (pass/fix-tries.mjs decideConflictNow) passes by a ticket with a fix try under way, as this one now has.
// -> null, or why no try was sent.
export function sendFixTry(t, f, { at, set, requeue, fields = {}, unread = 'no read of them was made' }) {
  const pairs = Object.entries(fields);
  const prevFix = t.fix;
  const no = set(`fix=${JSON.stringify({ ...f, at })}`, ...pairs.map(([k, v]) => `${k}=${v ?? 'null'}`)) ?? requeue();
  if (no != null) {
    set(`fix=${prevFix ? JSON.stringify(prevFix) : 'null'}`, ...pairs.map(([k]) => `${k}=${t[k] ?? 'null'}`));
    return no;
  }
  const flags = Object.fromEntries(['extra', 'red', 'ready', 'fresh', 'relist', 'seat'].filter((k) => f[k]).map((k) => [k, true]));
  const now = f.check ? conflictNow(f, null, 'it fails §4 Merged-tree check with no file in conflict')
    : (!f.files?.length && conflictListAt(t, f)) || conflictNow(f, f.files, unread);
  const conflict = f.kind === 'conflict' ? [`conflict_now=${JSON.stringify(now)}`] : [];
  set(`fix_tries=${JSON.stringify([...withFinish(t.fix_tries, prevFix), { try: f.try, head: f.head, kind: f.kind, what: f.what, ...fixTryQuote(f), ...flags, ...(f.class ? { class: f.class } : {}), at }])}`, 'stuck=null', ...conflict);
  return null;
}

// As a pass ends: wakes its batch for the tries it recorded that wait for a worker, which the next pass starts,
// rather than leaving them to the timer. A pass starts workers before it records most tries. One wake whatever
// their number, naming the first; none for a try a refused requeue took back, one already started, a dry run, a
// batch the supervisor does not run, or config §3b TRY_WAKE `off`. The woken pass keeps every hold of its own.
// -> the wake's file, or null.
export const TRY_WAKE = 'fix-try-wake';
export function wakeForTries(ctx) {
  if (ctx.dry) return null;
  try {
    const q = ctx.queue();
    const t = q.supervised === true && Object.values(q.tickets ?? {}).find((x) => x.state === 'triaged' && x.fix?.at === ctx.PASS_AT && !x.fix.finished);
    if (!t || !onUnlessOff(ctx.E.configValue(TRY_WAKE))) return null;
    return ctx.E.wakeBatch(ctx.E.repoSlug(), t.key, 'fix-try', ctx.E.batchName());
  } catch { return null; /* the timer's pass starts it */ }
}

// What ticket t's fix tries so far cost, from its worker logs as rework.mjs ticketTries matches a start to a
// try: each matched start's dollars and those of the starts that carried it on. -> dollars, or null where
// no try was matched to a start, any of those starts' cost was not recorded (ticketStarts `known`), or the
// logs cannot be read.
export function triesUsd(state, t) {
  try { return matchedUsd(ticketTries(ticketStarts(workerLogs(state, t.key)), t)); } catch { return null; }
}
export const matchedUsd = (matched) => {
  const starts = matched.flatMap((m) => [m.start, ...m.carried]);
  return starts.length && starts.every((s) => s.known) ? starts.reduce((n, s) => n + s.cost, 0) : null;
};
// A repeated fix try (fix-tries.mjs repeatOf), one line each in fix-repeat.jsonl: what the comparison of
// report mode against on reads.
export const REPEAT_LOG = 'fix-repeat.jsonl';
export function logRepeat(state, entry) {
  try { appendFileSync(join(state, REPEAT_LOG), `${JSON.stringify(entry)}\n`); } catch { /* unwritable: its report line is still said */ }
}
