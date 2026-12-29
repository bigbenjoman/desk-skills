// How a batch's work reaches the default branch, as decisions: the promotion PR a feature batch opens
// (and the next one after each merges), the epic PR an epic batch opens, takes out of draft and hands to
// the merge driver, the promotion ledger comment, and the epics read for triage records that lack one.
//
// Each section runs at its own point in the pass, so each has its own decision, a generator run by
// pass/run-phase.mjs runSteps: a read only some cases make (a gh call, a review) and a write whose result
// the decision goes on to use is an action it yields, and what the handler returns is what the yield
// gives back. The decisions start no process and write nothing; the handlers that do are pass.mjs's.
//
// Actions, beside the shared `set` and `report` ({ type, ... }; "->" is what the handler returns):
//   set-batch {fields}                  a batch-level queue write (queue.mjs set-batch)
//   base-line {line}                    a line of the batch base's report
//   out {line}                          a line of the pass's report
//   open-draft-promotion {carry, title} open the promotion or epic PR as a draft, recording `carry` with it
//   promotion-merge {pr}                -> { state, mergedAt, mergeCommit } as gh has the PR, or null unread
//   feedback {pr, fresh?}               -> the epic PR's review payload { head, payload }, or null unread;
//                                          `fresh` reads GitHub, never the kept copy
//   verdict {fb, pr}                    -> the review verdict at its head (review-threads.mjs readVerdict)
//   ready {pr}                          -> { ok, out } from taking the PR out of draft
//   unready {pr}                        -> { ok, out } from putting the PR back in draft (gh pr ready --undo)
//   seat-wait {head}                    -> why a review for its Codex seat could not run now (codex-login.mjs
//                                          seatWait), or null
//   start-try {fix}                     start the epic PR's review try in the base worktree
//   write-ledger {pr, ledger}           -> syncLedger's answer: { ok, action } or { ok: false, why }
//   read-epics {keys}                   -> { ok, out } from ticket-facts.mjs --epic
//   epic-line {line}                    a line of the epics report
import { lastPromotion } from '../batches.mjs';
import { epicCarry, epicHolders, epicDue, promotionHolds, sliceMerged } from '../batch-state.mjs';
import { epicAcceptCall, epicFreshCall, epicReviewCall, epicSeatCall, FIX_TRIES_MAX } from '../base-fix.mjs';
import { ledgerHash } from '../ledger.mjs';
import { epicUnread } from '../desk-q-eta.mjs';
import { promotionNote, promotionSeat } from '../desk-q-merge-holds.mjs';
import { mergeCommand } from '../gate.mjs';
import { epicKept } from '../promotion-owner.mjs';
import { mergeOid, waitOn } from './shared.mjs';

const prLink = (repo, n) => `https://github.com/${repo}/pull/${n}`;

// ---- promotion PR ----------------------------------------------------------
// At the batch base, once its worktree is ready and no fix worker owns it. A feature-mode batch opens
// its promotion PR as a draft on its first pass and records it, or why not, as `promotion`, so a refusal
// is not tried again; once one merges with children still to come, the next opens. An epic batch opens
// its epic PR once every child has merged into the base, and tries again each pass until one is open.
//
// The snapshot:
//   promotion   the queue's `promotion` record, as the base section read it, or null
//   tickets     the queue's tickets, by key, as the base section read them
//   ready       the base worktree is ready and no fix worker owns it
//   featureMode the batch runs in feature mode with a base
//   epicOn      an epic batch not in feature mode
//   epicDue     every epic child has merged into the base (batch-state.mjs epicDue)
//   gateBusy    the base gate is running
//   epic        the batch's epic key, or null
//   base        the batch base branch;  source  the default branch it lands on
//   dry         a dry run
//   now         the time, in ms
export function* decidePromotion(s) {
  if (!s.ready) return;
  const p = s.promotion;
  if (opensFirst(s)) yield* opening(s);
  else if (awaitsMerge(s)) yield* nextPromotion(s, p);
  // Each one opened after an earlier merged keeps that merge as `since`, and every earlier merge in
  // `merged`, through a retry too: needs-you ages a child's follow-on steps from the epic PR that
  // promoted it (needs-you.mjs outAt), so a reopen must not drop one.
  if (opensEpic(s)) yield* opening(s, epicCarry(p));
}

// When decidePromotion opens a PR, from the fields of its snapshot: a feature batch's first promotion
// PR, the next one once the recorded one has merged, and an epic PR once every child has merged.
const opensFirst = (s) => s.featureMode && s.promotion == null;
const awaitsMerge = (s) => s.featureMode && s.promotion?.pr != null && !s.gateBusy
  && !(s.promotion.merged ?? []).some((m) => m.pr === s.promotion.pr);
const opensEpic = (s) => s.epicOn && s.epicDue && (s.promotion?.pr == null || !!s.promotion.merged_at);

// Whether decidePromotion may open a promotion or epic PR this pass, for the base sync, which syncs the
// base before it opens. `merged(pr)` reads whether the recorded promotion PR has merged (its
// promotion-merge read). A merged one that was the last slice opens nothing, so this can be true of a
// pass that opens none.
export const promotionOpens = (s, merged) => opensFirst(s) || (awaitsMerge(s) && merged(s.promotion.pr)) || opensEpic(s);

// The promotion or epic PR's title.
export const promotionTitle = (epic, base, source, slice) => `${epic ?? 'Feature'}: promote ${base} to ${source}${slice ? ` (slice ${slice})` : ''}`;

function* opening(s, carry = {}) {
  const title = promotionTitle(s.epic, s.base, s.source, carry.slice);
  if (s.dry) { yield baseLine(`promotion PR (dry run): would open ${s.base} → ${s.source} as a draft, titled "${title}"`); return; }
  yield { type: 'open-draft-promotion', carry, title };
}

// A promotion PR that merged into the default branch while children are still to merge into the base
// is followed by the next one, opened as the first was, and the count toward the next slice starts
// from that merge. The ledger comment is written afresh on the new PR by the next ledger update.
function* nextPromotion(s, p) {
  const v = yield { type: 'promotion-merge', pr: p.pr };
  if (v?.state !== 'MERGED') return;
  const slice = p.slice ?? 1;
  const merged = sliceMerged(p, v.mergedAt, mergeOid(v));
  if (lastPromotion(s.tickets, v.mergedAt)) {
    if (!s.dry) yield setBatch(`promotion.merged=${JSON.stringify(merged)}`);
    return;
  }
  yield baseLine(`promotion PR #${p.pr} (slice ${slice}) merged into ${s.source}`);
  if (s.dry) { yield baseLine(`promotion PR (dry run): would open the next one, ${s.base} → ${s.source}`); return; }
  yield setBatch('gate=null');
  yield* opening(s, { slice: slice + 1, since: v.mergedAt ?? new Date(s.now).toISOString(), merged });
}

// ---- epics ---------------------------------------------------------------
// A triage record written before ticket-facts.mjs recorded `epic` has no such key, and a ticket
// already triaged is not triaged again, so desk-q would read it as having no epic for good. Read the
// epic alone for each unfinished one (ticket-facts.mjs --epic); a record whose `epic` is null was
// looked up and has none, and is left alone. A read that fails is tried again next pass.
//
// The snapshot:
//   onJira    the repo's tracker is Jira
//   tickets   the queue's tickets, by key
//   tracker   { key: true } for each ticket whose key is a tracker key
//   triage    { key: its triage record } for each one whose record could be read
export function* decideEpicReads(s) {
  if (!s.onJira) return;
  const keys = Object.values(s.tickets).filter((t) => t.state !== 'done' && s.tracker[t.key] && epicUnread(s.triage[t.key] ?? null)).map((t) => t.key);
  if (!keys.length) return;
  const r = yield { type: 'read-epics', keys };
  const missed = r.out.split('\n').filter((l) => / epic NOT READ: /.test(l));
  yield {
    type: 'epic-line',
    line: `epics: read for ${keys.length - missed.length} of ${keys.length} triage record(s) written before epics were recorded`
      + (missed.length ? ` — not read, tried again next pass: ${missed.map((l) => l.replace(/^\[facts\]\s*/, '')).join(' | ')}` : r.ok ? '' : ` — ${r.out.split('\n').pop()}`),
  };
}

// ---- epic PR ---------------------------------------------------------------
// An epic batch not in feature mode lands its base through the epic PR the base section opens once
// every child has merged into the base. It leaves draft once a clean review stands at its head, which a
// review try in the base worktree posts (epicReviewCall), and the merge driver merges it once it is
// green, as it merges a child. Whatever only the person can clear (no PR, a closed one, no review after
// its tries, no merge driver, a merge hold) is put to them: nothing else would reach it.

// What the epic PR is waiting on, in a line. `own` false: another batch's epic, read from its queue
// alone. `epicPr` is this batch's epic PR as the pass read it (pass.mjs readEpicPr).
export function epicState(qx, { own = true, base, defaultBranch, epicPr }) {
  const p = qx.promotion ?? {};
  const b = own ? base : qx.base;
  if (!epicDue(qx)) {
    if (p.merged_at) return `epic PR #${p.pr} merged into ${defaultBranch}`;
    const left = epicHolders(qx).map((h) => h.key);
    return `no epic PR until ${left.join(', ') || 'every child'} merge${left.length === 1 ? 's' : ''} into ${b}`;
  }
  if (p.pr == null) return `no epic PR: ${p.why ?? `not opened yet from ${b}`}`;
  if (!own) return `epic PR #${p.pr}, which batch ${qx.epic} lands`;
  if (!epicPr) return `epic PR #${p.pr}, opened as a draft this pass`;
  if (epicPr.state !== 'OPEN') return `epic PR #${p.pr}, ${epicPr?.unreadable ? 'which could not be read' : String(epicPr?.state ?? 'unread').toLowerCase()}`;
  return `epic PR #${p.pr}, ${epicPr.isDraft ? 'in draft until a clean review stands at its head' : promotionSeat(p, epicPr.head) ? `out of draft, but not merged yet: ${promotionSeat(p, epicPr.head)}` : 'out of draft, merged by the merge driver once green'}`;
}

// Whether the epic PR step has work this pass: true for an epic batch whose children have all merged.
export const epicPending = (s) => !!s.epicOn && !!s.due;

// The snapshot:
//   epicOn       an epic batch not in feature mode;  due  epicDue of the queue
//   promotion    the queue's `promotion` record, or null
//   tickets      the queue's tickets, by key
//   epicPr       the epic PR as readEpicPr read it, or null; `unseated` why its clean review owes a Codex read
//   approval     whose step its approval is, where the person cannot give it (step-owner.mjs batchPrStep), or null
//   bf           the batch's base_fix record, or null;  baseFixLive  its worker is live
//   baseFix      a conflict fix starts in the base worktree this pass
//   baseFixRoom  a base worker may start this pass;  noRoom  why not, when it may not
//   baseWt       the base worktree's path, or null
//   readyPerm    config §3 pr-ready;  readyKey  its config key
//   base, source, repo, dry
//   at           when the pass began, as an ISO string
// Not due, the snapshot need hold only epicOn and due. Its reads, beside the module's list:
//   merger                 -> spine-check.mjs spineMerger of the queue: { driver, rows }
//   driver-running         -> whether a merge driver holds this state directory
//   acceptance {fb}        -> fix-tries.mjs gapsAccepted of the review payload: { by, at, url, gaps }, or null
// A draft whose review tries are spent is recorded as `promotion.review_stuck` ({ pr, head, why, tried,
// since, accepted?, fresh? }), which needs-you lists with the tickets it holds until `accepted` (the person's
// comment accepting every gap its review leaves open) or `fresh` (the unblock pass's grant,
// unblock-tries.mjs) is set, each of which starts one more review try. The
// record goes once the step no longer finds the tries spent; a PR or review that could not be read keeps it.
// One whose clean review at its head ran with no Codex seat is recorded as `promotion.seat_try` ({ pr, head,
// due, why }) until its verdict is another, `due` once a review there could run: the pass claims a slot by it.
// Out of draft it stays until that verdict is clean, `unclean` in place of `due` for one that is not (readyReview).
export function* decideEpicPr(s) {
  if (!epicPending(s)) return;
  const kept = yield* epicPrStep(s);
  if (!kept && s.promotion?.review_stuck && !s.dry) yield setBatch('promotion.review_stuck=null');
}

// The epic PR's step; true where `promotion.review_stuck` still stands.
function* epicPrStep(s) {
  const p = s.promotion ?? {};
  const { epicPr, base, source, repo } = s;
  if (p.pr == null || !epicPr) return false;
  const n = p.pr;
  const link = p.url ?? prLink(repo, n);
  if (epicPr.unreadable) { yield out(`epic PR #${n}: could not be read; the next pass tries again`); return true; }
  if (epicPr.state === 'CLOSED') {
    yield waiting('step', `EPIC PR: #${n} (${base} → ${source}) was closed without merging, so nothing lands on ${source}: reopen it, or open a new one with queue.mjs set-batch promotion=null. ${link}`);
    return false;
  }
  if (epicPr.isDraft) {
    const fb = yield { type: 'feedback', pr: n };
    if (!fb) { yield out(`epic PR #${n}: its review could not be read; the next pass tries again`); return true; }
    const v = yield { type: 'verdict', fb, pr: n };
    if (!v?.seat && p.seat_try && !s.dry) yield setBatch('promotion.seat_try=null');
    if (v?.clean) {
      const step = personStep(s, p, yield { type: 'merger' });
      if (step) { yield step.quiet ? out(`epic PR #${n}: stays draft, ${step.why}`) : waiting('step', `EPIC PR: #${n} stays draft: ${step.why}. ${READY_COST} ${link}`); return; }
      if (s.readyPerm !== 'yes') { yield waiting('grant', `EPIC PR: #${n} has a clean review at its head, but config §3 ${s.readyKey} is "${s.readyPerm}": mark it ready (gh pr ready ${n} --repo ${repo}). ${link}`); return; }
      if (s.dry) { yield out(`epic PR #${n} (dry run): would mark it ready, its review clean at its head`); return; }
      const r = yield { type: 'ready', pr: n, head: fb.head };
      if (r.skipped) { yield out(`epic PR #${n}: stays draft for now: marking it ready was ${r.out}; the next pass tries again`); return; }
      if (!r.ok) { yield waiting('rerun', `EPIC PR: #${n} has a clean review at its head, but gh pr ready failed (${r.out.split('\n').pop()}): mark it ready. The next pass tries again. ${link}`); return; }
      yield setBatch('promotion.ready_by_pass=true');
      const why = v.range ? `its clean review at ${String(v.carried).slice(0, 12)} is carried to its head, not reviewed there: ${source}'s range ${v.range} changed none of the files it rests on` : 'its review is clean at its head';
      yield out(`epic PR #${n}: ${why}, so it is out of draft; the merge driver merges it once it is green`);
      return;
    }
    const c = v?.seat ? yield* seatReview(s, p, fb.head, v.why) : epicReviewCall(s.bf, { pr: n, head: fb.head }, { alive: s.baseFixLive });
    return yield* startReview(s, p, fb, v, c, link);
  }
  // Out of draft: the merge driver's, where config §3 lets one merge and nothing holds it for the person.
  const merger = yield { type: 'merger' };
  const step = personStep(s, p, merger);
  // Only a PR this pass took out of draft goes back: one the person readied is theirs to merge.
  if (step && p.ready_by_pass && s.readyPerm === 'yes') {
    if (s.dry) { yield out(`epic PR #${n} (dry run): would put it back in draft, ${step.why}`); return; }
    const r = yield { type: 'unready', pr: n };
    if (!r.ok) { yield out(`epic PR #${n}: gh pr ready --undo failed (${r.out.split('\n').pop()}); the next pass tries again`); return; }
    yield setBatch('promotion.ready_by_pass=null');
    yield waiting('step', `EPIC PR: #${n} is back in draft: ${step.why}. ${READY_COST} ${link}`);
    return;
  }
  // While its review owes a Codex read nobody is asked to merge it, but another hold on it is still said.
  const owed = yield* readyReview(s, p, link);
  if (owed && !promotionNote(p)) return owed.kept;
  if (!merger.driver && !owed) yield waiting('step', `EPIC PR: #${n} is out of draft, but no merge driver merges it (${merger.rows}): merge it yourself once it is green, pinned to its head (${mergeCommand(n, repo)}). ${link}`);
  else if (promotionNote(p)) yield waiting(s.approval ?? 'step', `EPIC PR: #${n} is out of draft, but the merge driver holds it: ${promotionNote(p)}. ${s.approval ? `${s.approval.said} ` : ''}${link}`);
  else if (promotionHolds(Object.values(s.tickets), p.since ?? null).length) { /* said by promotionHoldLine (pass/report.mjs) */ }
  else if (!(yield { type: 'driver-running' })) yield waiting('step', `EPIC PR: #${n} is out of draft, and no merge driver is running to merge it: start one, or merge it yourself once it is green, pinned to its head (${mergeCommand(n, repo)}). ${link}`);
  else yield out(`epic PR #${n}: out of draft; the merge driver merges it once it is green`);
  return owed?.kept;
}

// What an epic PR out of draft whose clean review ran with no Codex seat gets: that review's own tries (seatReview),
// as a draft's does, since the merge driver holds it and no person may merge it. Its verdict is read only for one
// the pass read unseated (pass.mjs readBasePr) or recorded so, which stays recorded until a clean verdict stands
// at its head: one those tries leave unclean is put to the person with why. -> null where its review holds
// nothing, else { kept }, whether `promotion.review_stuck` still stands.
function* readyReview(s, p, link) {
  const n = p.pr, recorded = p.seat_try?.pr === n;
  if (!s.epicPr.unseated && !recorded) return null;
  const fb = yield { type: 'feedback', pr: n };
  const v = fb ? yield { type: 'verdict', fb, pr: n } : null;
  if (!v) { yield out(`epic PR #${n}: its review could not be read; the next pass tries again`); return { kept: true }; }
  if (v.clean) {
    if (recorded && !s.dry) yield setBatch('promotion.seat_try=null');
    return null;
  }
  if (v.seat) return { kept: yield* startReview(s, p, fb, v, yield* seatReview(s, p, fb.head, v.why), link) };
  const tries = (s.bf?.tries ?? []).filter((x) => x.kind === 'review' && x.pr === n);
  const live = s.baseFixLive && s.bf.tries.at(-1) === tries.at(-1) ? tries.at(-1) : null;
  if (!live) yield* noteSeat(s, p, { pr: n, head: fb.head, unclean: true, why: v.why });
  return { kept: yield* startReview(s, p, fb, v, live ? { call: 'wait', try: live } : { call: 'stuck', why: v.why, tried: tries.length }, link) };
}
// Records `rec` as `promotion.seat_try`, where it changed.
function* noteSeat(s, p, rec) {
  if (!s.dry && JSON.stringify(p.seat_try) !== JSON.stringify(rec)) yield setBatch(`promotion.seat_try=${JSON.stringify(rec)}`);
}

// Carries out `c`, the call on the epic PR's next review try (epicReviewCall's, or null for none this pass), for
// its review `fb` and verdict `v`. -> whether `promotion.review_stuck` still stands.
function* startReview(s, p, fb, v, c, link) {
  if (!c) return false;
  const { base } = s, n = p.pr;
  // Out of tries, the person's acceptance of its gaps starts one more (spentReviews), as a try does.
  const spent = c.call === 'stuck';
  let fix = c.fix;
  if (spent && !s.baseFixLive) {
    fix = yield* spentReviews(s, p, fb, c, link);
    if (!fix) return true;
  }
  if (s.baseFixLive && c.call !== 'wait') yield out(`epic PR #${n}: its review try waits on the base conflict fix worker on ${base}`);
  else if (c.call === 'wait') yield out(`epic PR #${n}: review try ${c.try?.try ?? '?'} of ${FIX_TRIES_MAX} is at it (session ${s.bf.running})`);
  else if (!s.baseWt) yield out(`epic PR #${n}: review try ${fix.try} of ${fix.of} waits on the base worktree`);
  else if (s.baseFix || !s.baseFixRoom) yield out(`epic PR #${n}: review try ${fix.try} of ${fix.of} starts once a worker may (none may this pass: ${s.baseFix ? `the conflict fix on ${base} starts first` : s.noRoom})`);
  else {
    // The read above may be a kept copy from before a verdict was posted at the head, so the reviews are
    // read live before the try: a verdict there it did not hold waits for the next pass to read it.
    const live = yield { type: 'feedback', pr: n, fresh: true };
    // A try carrying an acceptance follows the unclean verdict at its head, so only a newer review holds it.
    // Nor does a clean one that ran with no Codex seat hold it, while it is still the verdict there: the try
    // reviews that head again.
    const posted = live && live.head === fb.head && ((live.review && live.review.id !== fb.review?.id)
      || (!fix.accepted && live.verdict && !(v?.seat && (yield { type: 'verdict', fb: live, pr: n })?.seat)));
    if (!live || live.head !== fb.head || posted) yield out(`epic PR #${n}: no review try this pass: ${!live ? 'its reviews could not be read live' : posted ? `a review verdict is posted at its head ${String(fb.head).slice(0, 12)}, read live` : 'its head moved since it was read'}; the next pass reads it`);
    else yield { type: 'start-try', fix };
  }
  return spent;
}

// The review try owed an epic PR whose clean review at `head` ran with no Codex seat, for `why`: base-fix.mjs
// epicSeatCall's answer, or null where none starts this pass. One waits while a review there would end the same
// way, and until the pass after it was recorded due, which claims its slot (pass.mjs epicReviewDue).
function* seatReview(s, p, head, why) {
  const n = p.pr;
  const c = epicSeatCall(s.bf, { pr: n, head }, why, { alive: s.baseFixLive });
  if (c.call !== 'spawn') return c;
  const wait = yield { type: 'seat-wait', head };
  const was = p.seat_try?.pr === n && p.seat_try.head === head ? p.seat_try : null;
  yield* noteSeat(s, p, { pr: n, head, due: !wait, why });
  if (!wait && was?.due) return c;
  yield out(`epic PR #${n}: ${s.epicPr.isDraft ? 'stays draft' : 'is not merged yet'}: ${why}; ${wait ? `no review try yet: ${wait}` : 'one more review try reviews that head, from the next pass'}`);
  return null;
}

const READY_COST ='Marking it ready starts its one full CI run, so mark it ready once the step is done.';

// An epic PR out of review tries, in draft or (`ready` on its record) out of it: recorded as `promotion.review_stuck`, written only when it changes,
// and put to the person, unless their comment on the PR accepts every gap its review leaves open and no
// review try has carried that acceptance yet: then the acceptance is recorded and the try's fix returned,
// for the step to start as it starts any review try (epicAcceptCall). So is the fix of a fresh review the
// unblock pass granted on that record (epicFreshCall).
function* spentReviews(s, p, fb, c, link) {
  const n = p.pr;
  const accepted = yield { type: 'acceptance', fb };
  const a = accepted ? epicAcceptCall(s.bf, { pr: n, head: fb.head }, accepted) : null;
  const go = a?.call === 'spawn';
  const why = a?.call === 'stuck' ? a.why : c.why;
  const was = p.review_stuck?.pr === n ? p.review_stuck : null;
  // One more the unblock pass granted, which its record keeps until that try has started.
  const fresh = go ? null : epicFreshCall(s.bf, { pr: n, head: fb.head }, was);
  const rec = { pr: n, head: fb.head, why, tried: c.tried, since: was?.since ?? s.at, ...(go ? { accepted } : {}), ...(fresh ? { fresh: was.fresh } : {}), ...(s.epicPr.isDraft ? {} : { ready: true }) };
  if (!s.dry && JSON.stringify(was) !== JSON.stringify(rec)) yield setBatch(`promotion.review_stuck=${JSON.stringify(rec)}`);
  if (go) {
    // The pass claims the try's slot only for an acceptance already recorded when it began (pass.mjs
    // epicReviewDue), so one recorded this pass starts at the next.
    const claimed = was?.accepted?.at === accepted.at;
    yield out(`epic PR #${n}: ${c.why}; ${accepted.by}'s comment at ${accepted.at} accepts ${accepted.gaps.join(', ')}, recorded on the batch, so one more review try reviews its head with those gaps accepted${claimed ? '' : ', from the next pass'}`);
    return claimed ? a.fix : null;
  }
  if (fresh) {
    yield out(`epic PR #${n}: ${c.why}; ${was.fresh.why}, so one fresh review try reviews its head`);
    return fresh.fix;
  }
  yield waiting('step', `EPIC PR: #${n} ${s.epicPr.isDraft ? 'stays draft' : 'is out of draft, but not to be merged yet'}: ${why}. Review it yourself, fix it on ${s.base}, or post a clean review at its head; it ${s.epicPr.isDraft ? 'leaves draft' : 'may merge'} once one stands there. A comment from you accepting the gaps its review lists starts one more review try at the next pass. ${link}`);
  return null;
}

// The step only a person can take between the epic PR and its merge, or null: no merge driver to merge
// it, or holds its children carried into the base (said by promotionHoldLine there, so `quiet`).
// `merger` is the answer to the `merger` read. A merge the driver holds is not one: the driver gates
// only a PR out of draft, so a note it wrote would never clear on a draft.
function personStep(s, p, merger) {
  const kept = epicKept(s.tickets, p.since, !!merger?.driver);
  if (kept?.noDriver) return { why: `no merge driver merges it (${merger?.rows ?? 'unread'}), so the merge is yours, pinned to its head (${mergeCommand(p.pr, s.repo)})` };
  return kept ? { why: 'its children carried holds into it', quiet: true } : null;
}

// ---- promotion ledger ------------------------------------------------------
// The promotion PR carries one comment with one row per child (ledger.mjs), rewritten whenever a row
// changes, a child merging into the base included. The PR body is never touched. A comment that cannot
// be read or written is reported and the batch carries on; nothing is recorded until a write
// succeeds, so the next pass tries again.
//
// The snapshot:
//   promotion  the queue's `promotion` record, or null
//   ledger     the ledger comment as it should read now (ledger.mjs renderLedger), with a PR to put it on
//   editPerm   config §3 pr-edit;  editKey  its config key
//   dry        a dry run
export function* decideLedger(s) {
  const n = s.promotion?.pr;
  if (n == null) return;
  const hash = ledgerHash(s.ledger);
  if (s.promotion.ledger === hash) return;
  const notUpdated = (why) => out(`promotion PR #${n}: ledger not updated, ${why}. The batch carries on; the next pass tries again`);
  if (s.dry) { yield out(`promotion PR #${n} (dry run): would rewrite its ledger comment`); return; }
  if (s.editPerm !== 'yes') { yield notUpdated(`since config §3 ${s.editKey} is "${s.editPerm}"`); return; }
  const done = yield { type: 'write-ledger', pr: n, ledger: s.ledger };
  if (!done.ok) { yield notUpdated(`since ${done.why}`); return; }
  if (done.action !== 'unchanged') yield out(`promotion PR #${n}: ledger comment ${done.action}`);
  yield setBatch(`promotion.ledger=${hash}`);
}

const setBatch = (...fields) => ({ type: 'set-batch', fields });
const baseLine = (line) => ({ type: 'base-line', line });
const out = (line) => ({ type: 'out', line });
const waiting = (cause, line) => waitOn(null, cause, line);
