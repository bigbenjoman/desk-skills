// The "reopen" and "undraft" steps of a pass, as decisions: a PR whose required checks never reported
// is closed and reopened, a child naming a migration its base renumbered goes to a worker, each done
// ticket's draft PR leaves draft under Stage 7's own rules (../undraft.mjs undraftCall) or is sent to a
// worker or the person, and a person's own undraft releases their hold.
//
// Each decision is a generator (pass/run-phase.mjs runSteps). A read the pass makes itself (a gh call,
// a git fetch) and a write whose result the decision goes on to use is an action it yields, and what
// the action's handler returns is what its yield gives back, so every read and write runs at the point
// the decision reaches it, in order. The calls in ../undraft.mjs and ../fix-tries.mjs that this decides
// with read lazily, through the functions they are given: those come in the snapshot's `reads`, which
// pass.mjs fills with its gh and git readers and a unit suite with stubs. The decision itself starts no
// process and writes nothing. The handlers that do I/O are pass.mjs's.
//
// Actions, beside the shared `set` and `report` ({ type, key, ... }; "->" is what the handler returns):
//   out {line}                         a report line
//   set-batch {fields}                 a batch-level queue write
//   pr-close {key, pr}                 -> { ok, out } (gh pr close)
//   pr-reopen {key, pr}                -> { ok, out } (gh pr reopen)
//   fetch {key, branch}                -> whether origin's default branch and the branch were fetched
//   child-renames {key, head}          -> the migrations the base renumbered under the head
//   events {key, t, pr}                -> { hold } as personHold gives it, or { unread } with why the PR's events could not say
//   first-pr {key, pr, repo}           -> { state } of the PR a held draft waits for (draft-hold.mjs), or { error } unread
//   apply-fix {key, t, pr, head, fix}  carry out a fix-tries answer (pass.mjs applyFix)
//   take {key, list, entry}            take the entry out of the pass's drafts or undrafted list
//   pr-view {key, pr}                  -> the draft's gh pr view (from the supervisor tick's read where it holds
//                                         the draft: pass/pr-read.mjs tickView), or null unread
//   pr-view {key, pr, live: true}      -> the same view read live from GitHub, never a copy
//   pr-view {key, pr, fresh: true}     -> { headRefOid, reviews } read live from GitHub, or null unread
//   gate-hold {key, t, s, on}          record, or clear, the reviewer check's hold (pass.mjs markGateHold)
//   pr-files {key, pr, head}           -> the files the PR changes at head, or null unread
//   conflict-files {key, branch}       -> the files the PR conflicts on, or null
//   base-at {key, head}                -> { base_sha, merge_base } for the head, or null unread
//   upload {key, t, pr, dir}           put dir's screenshots in the PR's body
//   rerun-draft {key, t, pr, head, c}  re-run a draft's cancelled or timed-out runs (rerun.sh)
//   cancel|build|rebuilt|evidence {key, t, pr, head, c, rec}   -> the undraft record after it
//   update-branch {key, t, pr, branch} -> { ok, out } (gh pr update-branch, under the preview-build
//                                      slot), or { wait } naming why it waits for a later pass
//   ready {key, pr, head}              -> { ok, out } (gh pr ready), or { ok: false, moved: true, out } where a head
//                                         read from the supervisor tick has moved since, or could not be confirmed
//                                         (pass/pr-read.mjs headMoved)
//   comment {key, pr, body}            -> { ok, out } (gh pr comment)
//   body-note {key, pr, queued}        -> { ok, out, already } the PR body gets the note naming the files
//                                      queued (../undraft.mjs withQueuedNote); already: it had it
//   carried {key, pr, head}            record that the carry was said at this head
//   note {line}                        a batch-notes line
//   undraft-error {line}               a gh pr ready that failed, for the pass record
//   evidence-failures {items}          settle the drafts whose evidence run failed, together
//   judge {key, pr, head, gate, dispute, finding}   -> the ruling on a disputed review finding (pass/shared.mjs judgeDisputes)
import { cutText } from '../cut-text.mjs';
import { draftHoldOn, draftHoldPast, draftReleased, mergeFirstIn, overWords, refOf, unreadWords } from '../draft-hold.mjs';
import { undraftCall, undraftComment, personHold, redraftAsk, redraftAnswered, repairSaid, verdictReadAt, verdictAtHead } from '../undraft.mjs';
import { acceptedGaps, draftHasGaps, reviewFix, instructionFix, conflictFix, syncFix, renamesFix, reviewTry, seatTry, draftChecksFix, draftGateTry, quoteVerdicts, besideReview, captureTry, outsideRerunWait, personState, prInConflict, treeConflicting } from '../fix-tries.mjs';
import { gapPlacesAt } from '../gap-places.mjs';
import { latestPerCheck, normaliseRollup } from '../gate.mjs';
import { dragCells, dragFiles } from '../evidence.mjs';
import { FOLLOW_ON_MAX } from '../harvest.mjs';
import { set, say, waitOn, cloudHead, verdictHandle, sessionLogin, UPLOAD_STEP, uploadPr, staleUpload, judgeDisputes } from './shared.mjs';
import { placesOn } from '../counted-gate.mjs';
import { draftVerdictCall, quotable, withBeside } from './fix-tries.mjs';

const out = (line) => ({ type: 'out', line });
const waiting = (cause, line) => waitOn(null, cause, line);
const lastLine = (o) => String(o ?? '').split('\n').pop();
const cap = (s) => `${s[0].toUpperCase()}${s.slice(1)}`;

// The undraft calls that act on a draft: undraft it, re-run or build its checks, or send it to a review
// or fix worker. A person's hold stops every one of them, so each is checked against the PR's events.
const UNDRAFT_ACTS =['ready', 'findings', 'checks', 'review', 'conflict', 'sync', 'rerun', 'repair', 'cancel', 'build', 'rebuilt', 'evidence', 'evidence-failed', 'capture', 'upload'];

// The calls the fix try for a red review gate's open verdict comes ahead of, since a draft whose review leaves
// work is not ready for any of them (a `findings` or `checks` call's own fix goes first). A person's call is one
// of them but for these acts, which no change to the code settles.
const AFTER_VERDICT = ['ready', 'review', 'capture', 'upload', 'evidence', 'evidence-failed', 'person'];
const NO_FIX_ACTS = ['setup', 'conflict', 'push', 'trigger'];

// What the verdicts that draft `s`'s red review gates read at its head give it, off its view `v`, as a ready PR's
// do (pass/fix-tries.mjs): { opens, quote, call }. `opens`: each that leaves something open, [] where undraftCall's
// answer `c` waits on none. `quote(rf)`: the try `rf` quoting them all. `call(skip)`: draftVerdictCall's answer.
// `comments(id)`: a review's inline comments.
function gateVerdicts(t, s, v, c, { cfg, gates, dry, reads }, comments) {
  const head = v.headRefOid, n = s.pr;
  if (s.head !== head || !['findings', 'checks', ...AFTER_VERDICT].includes(c.call) || (c.call === 'person' && NO_FIX_ACTS.includes(c.act))) return { opens: [] };
  const conf = { gate: gates, stateChecks: cfg.stateChecks, handle: cfg.handle, gateReviewers: cfg.gateReviewers, judgement: cfg.judgement, workerMay: cfg.workerMay, gapPlaces: cfg.gapPlaces, clean: cfg.clean, dry };
  // Findings a review of an older head left, which hold here too, are not among the verdicts at this one.
  const older = c.call === 'findings' && c.verdict?.sha && !String(head).startsWith(c.verdict.sha);
  const login = older ? v.reviews.find((r) => r.id === c.reviewId)?.author?.login : null;
  const carried = login ? { id: c.reviewId, login, at: null, verdict: c.verdict, body: c.review } : null;
  const fb = { head, carried, payload: { data: { repository: { pullRequest: { headRefOid: head, reviews: { nodes: v.reviews ?? [] } } } } } };
  const accepted = () => acceptedGaps(t, v, { logins: cfg.handle, head });
  const opens = quotable(t, s, conf, fb);
  return { opens, quote: (rf) => quoteVerdicts(rf, opens, accepted, placesOn(conf)),
    call: (skip) => draftVerdictCall(t, s, conf, fb, { comments, accepted, outside: () => reads.outside?.(n, head, t.key) ?? null, title: () => reads.title?.(t.key) ?? null, settled: () => reads.settled?.(t.key) ?? [], moves: () => reads.baseMoves(t, head) }, skip) };
}

// The queue write that keeps a draft's undraft record `rec` on ticket t, or null when the record already
// says it (its `at` aside) or on a dry run.
export function undraftWrite(t, rec, { dry, at: now }) {
  const was = t.undraft ?? {};
  // unknown_since too, so a record from before it was kept gains one on its first pass with no answer;
  // failing, act and held_by too, so a draft's red set is kept current and a record from before one was kept gains it.
  if (dry || !['call', 'why', 'action', 'sha', 'carried_from', 'pr', 'unknown_since', 'unknown_repair', 'unlisted_since', 'failing', 'act', 'held_by', 'repo_step', 'offline', 'first'].some((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(rec[k] ?? null))) return null;
  // at: when this call began on this PR, kept while both stay the same, so a person's step is aged from
  // when it became theirs, not from each pass that rewords it.
  const at = was.call === rec.call && (was.pr ?? null) === (rec.pr ?? null) ? was.at ?? now : now;
  return set(t.key, `undraft=${JSON.stringify({ ...rec, at })}`);
}

// ---- reopen --------------------------------------------------------------
// A PR whose required checks never reported, though its base's copy of the workflow now runs them (the
// base gained the trigger after the PR's last pull_request event), gets a run only from a new event:
// it is closed and reopened, once per base head. The batch keeps that head as `reopened_at`, so a PR
// still unreported after its reopen goes to the person rather than round again. Each ticket owes its
// reopen (`reopening`, its PR) from before the close until the reopen lands, so one whose close or
// reopen failed is tried again next pass, at any base head, and a closed one is read again till then.
//
// The snapshot: { reopens: [{ t, s, owed }] (the PR-status read's list), reopenedAt (the batch's
// reopened_at), dry, repo }.
export function* decideReopen(snap) {
  const toReopen = snap.reopens.filter(({ s, owed }) => owed || String(s.base_head) !== String(snap.reopenedAt ?? ''));
  if (!toReopen.length) return;
  if (snap.dry) { yield out(`reopen (dry run): would close and reopen ${toReopen.map(({ t, s }) => `PR #${s.pr} (${t.key})`).join(', ')} so their CI runs`); return; }
  const done = [];
  for (const { t, s, owed } of toReopen) {
    const n = String(s.pr);
    if (!owed) yield set(t.key, `reopening=${n}`);
    const closed = s.state === 'CLOSED' ? { ok: true } : yield { type: 'pr-close', key: t.key, pr: n, head: s.head };
    const r = closed.ok ? yield { type: 'pr-reopen', key: t.key, pr: n } : closed;
    if (r.ok) {
      // Until the next pass reads it, desk-q shows it reopened rather than its unreported checks.
      yield set(t.key, 'reopening=null', 'pr_status.state=OPEN', 'pr_status.reopened=true');
      done.push(`PR #${n} (${t.key})`);
      continue;
    }
    yield waiting('rerun', closed.ok
      ? `reopen: PR #${n} (${t.key}) is closed, to start its CI, and did not reopen (${lastLine(r.out)}); the next pass tries again, or: gh pr reopen ${n} --repo ${snap.repo}`
      : `reopen: PR #${n} (${t.key}) could not be closed to start its CI (${lastLine(r.out)}); the next pass tries again`);
  }
  if (done.length) yield out(`reopen: closed and reopened ${done.join(', ')}, whose required checks never reported though ${toReopen[0].s.base}'s workflow now runs them, so their CI runs`);
  const head = toReopen.map(({ s }) => s.base_head).filter(Boolean).at(-1);
  if (head) yield { type: 'set-batch', fields: [`reopened_at=${head}`] };
}

// ---- migration renames ---------------------------------------------------
// A child naming a migration its base renumbered goes to a worker before any other fix try is read, so
// it comes out of this pass's lists. A conflict is left to the conflict tries, which merge the base.
//
// The snapshot: { drafts, undrafted (the PR-status read's lists of { t, s }), base (the default branch) }.
export function* decideRenames(snap) {
  for (const list of ['drafts', 'undrafted']) {
    for (const entry of [...snap[list]]) {
      const { t, s } = entry;
      if (!t.branch || !s.head || prInConflict(s)) continue;
      if (!(yield { type: 'fetch', key: t.key, branch: t.branch })) continue;
      const renames = yield { type: 'child-renames', key: t.key, head: s.head };
      const c = renamesFix(t, { pr: s.pr, head: s.head, base: snap.base, renames, draft: list === 'drafts' });
      if (!c) continue;
      if (list === 'drafts') {
        const held = personHold(t, s.pr) ? { hold: true } : yield { type: 'events', key: t.key, t, pr: s.pr };
        if (held.unread != null || held.hold) continue;
      }
      yield { type: 'apply-fix', key: t.key, t, pr: s.pr, head: s.head, fix: c };
      yield { type: 'take', key: t.key, list, entry };
    }
  }
}

// ---- undraft -------------------------------------------------------------
// Each done ticket's draft PR leaves draft under Stage 7's own rules (../undraft.mjs), whoever runs the
// pass, so a supervised batch does not stall on its first draft. One it may not undraft is recorded
// on the ticket as `undraft` and put to the person, unless a worker can take it on (fix-tries.mjs):
// P0s and P1s in its review, a red check, a head with no verdict to read, or a merge conflict §3
// pr-conflict-unreviewed or -reviewed lets a worker resolve. A gh pr ready that fails is kept in the
// pass record and tried again next pass, since the PR is still a draft.
//
// The snapshot:
//   drafts        the PR-status read's draft PRs, [{ t, s }], less those the renames step took
//   spine         the batch's spine key (a spine's draft is not undrafted here)
//   dry, at       a dry run; the pass's time, for the undraft record
//   repo, base    §0 GitHub repo; the default branch
//   cfg           undraftCall's configuration values: perm, permKey, approved, rerun, updateBranch, localReview,
//                 clean, judgement, conflictUnreviewed, conflictReviewed, handle, required, advisory,
//                 stateChecks, builds, evidence, upload; and holdRelease: §3 standing-undraft is yes, so a
//                 hold recorded until another PR merges lets its draft go on once that PR has
//   gates         { required, advisory } (gateLists), for the protected-files try
//   evidenceErrors, buildErrors   why §4 Evidence workflow and §4 Check builds do not parse, or null
//   fixRowErrors  the rows the fix tries read that do not parse (none parse: no checks fix this pass)
//   clearsRows    what a person clears, as fix-tries.mjs splitFailing reads it
//   failureClass  whether the failure-class lever is on, or (t) -> that for ticket t (its lever pin)
//   gatedByReviewer(s)   whether a failing reviewer check holds the PR red only on its review gate
//   reviewerMismatch     whether the reviewer check fails only because its gate counts another account
//   outage        the outage step's held checks (pass/fix-tries.mjs decideOutage), or null
//   outageRerun   the PRs that step re-ran as a hold cleared: each waits for that run, with no fix try
//   reads         the readers undraftCall and the fix tries call as they need them (pass/undraft-step.mjs's):
//                 untriggered, runOf, fault, stale, draftSkips, onReady, runnerWait, runsAfter (undraftCall's), baseMoves(t, head) -> { carry,
//                 scope, baseMerge, mergedOnly, behind }, driver(n, head) (the merge driver's rerun record),
//                 seatWait(head) (codex-login.mjs), built(n, head), evidenceRun(n, head), missingShots(body, t) (the files body's cells
//                 name that t's screenshot directory does not hold), shotDir(t), baseReads(head),
//                 reviewComments(id, { key, pr }) -> { comments } or { comments: null, error },
//                 waived(n, head, checks, names) (the merge driver waives these red checks: pass.mjs waivedAt),
//                 evidenceHold(n) (why PR n, having a preview database, takes no evidence run, or null:
//                 preview-db.mjs evidenceHold), uploadHold(n, t, shots) (why those files in t's
//                 screenshot directory may not be uploaded to PR n, or null: preview-db.mjs uploadHold),
//                 repos() (the configured repos, [owner/name], a held draft's body may name a PR of),
//                 nonUi(t) (t's triage record is there and its `renders` is not true: it changes no UI),
//                 uploadBroken(t, names) (where t's upload job waits in a queue its uploader found
//                 GitHub's page changed for: { why, files }, the paths of the files `names` (cells) name)
export function* decideUndraft(snap) {
  const { cfg, reads } = snap;
  if (!snap.drafts.length) return;
  if (snap.evidenceErrors) yield out(`undraft: no evidence runs this pass, since config §4 Evidence workflow does not parse: ${snap.evidenceErrors.join(', ')} (want \`<workflow>.yml\` or \`none\`). Run /desk-setup`);
  if (snap.buildErrors?.length) yield out(`undraft: no check builds this pass, since config §4 Check builds does not parse: ${snap.buildErrors.join(', ')} (want \`<check>: <command>\`). Run /desk-setup`);
  const passCfg = { ...cfg, untriggered: reads.untriggered, runOf: reads.runOf, fault: reads.fault, stale: reads.stale, draftSkips: reads.draftSkips, onReady: reads.onReady, runnerWait: reads.runnerWait, runsAfter: reads.runsAfter };
  // Evidence runs that failed, settled together once every draft is read, so one failure is one fix.
  const evidenceFailed = [];
  for (const { t, s } of snap.drafts) {
    const n = s.pr;
    // One waiting for its head's checks to be listed is read live: a copy may be from before they were.
    const v = yield { type: 'pr-view', key: t.key, pr: n, ...(t.undraft?.call === 'wait' && t.undraft.pr === n && t.undraft.unlisted_since ? { live: true } : {}) };
    if (!v || typeof v !== 'object') continue; // pass/pr-unread.mjs says it, with the read's reason
    const head = v.headRefOid;
    const spine = t.key === snap.spine || t.spine_check != null || t.approved === true;
    // A verdict for an older head holds at this one when only clean merges of the base and empty commits came since.
    const { carry, scope, baseMerge, behind, mergedOnly } = reads.baseMoves(t, head);
    // The logins whose verdict counts on this PR: the handle's, and a cloud ticket's PR opener's on its own PR.
    const handle = verdictHandle(t, n, cfg.handle, v.reviews);
    // A head merge-tree found in conflict with the base though GitHub said MERGEABLE (fix-tries.mjs
    // confirmMergeable, on this pass's status read) reads as in conflict here too.
    const merge = treeConflicting(s, head) ? { mergeState: 'DIRTY', mergeable: 'CONFLICTING' } : { mergeState: v.mergeStateStatus, mergeable: v.mergeable };
    const c = undraftCall(t, { number: n, head, base: v.baseRefName ?? null, baseHead: s.base_head ?? null, branch: v.headRefName ?? null, ...merge, body: v.body, reviews: v.reviews, comments: v.comments, checks: latestPerCheck(normaliseRollup(v.statusCheckRollup)), carry, scope },
      { ...passCfg, mirrored: !!v.mirrored, verdictHandle: handle, passAt: snap.at, spine, ...reads.driver(n, head), built: (h) => reads.built(n, h), behind, evidenceRun: (h) => reads.evidenceRun(n, h), shotDir: reads.shotDir(t),
        // Files a preview-database PR's cells name that did not pass its error-page check as they are count
        // as not taken, so a capture worker takes and checks them rather than their being uploaded.
        missingShots: (body) => {
          const missing = reads.missingShots(body, t);
          const held = dragFiles(body).filter((f) => !missing.includes(f));
          return held.length && reads.uploadHold?.(n, t, held) ? dragFiles(body) : missing;
        },
        // A PR with a preview database never takes an evidence run: its cells are filled from a worker's own
        // shots that passed the error-page check, or go to a capture worker, which runs that check.
        ...(reads.evidenceHold?.(n) ? { evidence: null } : {}),
        // Read against the repo's own §4 Evidence workflow, before a preview database's hold above unsets it.
        nonUi: !cfg.evidence?.workflow && reads.nonUi?.(t) === true,
        uploadBroken: (names) => reads.uploadBroken?.(t, names) ?? null,
        waived: (names) => s.head === head && !!reads.waived?.(n, head, s.checks, names) });
    if (!c) continue;
    // What was tried for a check while its self-hosted runner was offline tested nothing, so none of it
    // counts once the runner is back and the check is re-run.
    const tried = reads.driver(n, head);
    const untested = (c.untested ?? []).filter((name) => tried.reruns?.(name) || tried.rerunsOk?.(name) || tried.cancels?.(name));
    if (untested.length && !snap.dry) yield { type: 'forget-tries', key: t.key, pr: n, head, checks: untested };
    // A verdict carried to this head is recorded there (findings.mjs recordCarry), with no round run.
    if (c.carried && !snap.dry) yield { type: 'record-carry', key: t.key, t, head, from: c.carried, reviews: v.reviews, handle };
    // A desk-format verdict at the head, its cloud session's as a local review's, is read alike and
    // recorded in the ticket ledger with where it was reviewed; one carried to the head, where it was
    // reviewed at the commit it was carried from.
    const read = verdictReadAt(v.reviews, handle, head, cloudHead(t), c.carried ?? null);
    // The reviews and base go with it, for a cloud verdict's shadow review (shadow-review.mjs enroll).
    if (read && !snap.dry) yield { type: 'verdict-read', key: t.key, pr: n, head, location: read.location, carried: !!c.carried, reviews: v.reviews, base: v.baseRefName ?? null, handle };
    // A person who put it back to draft holds it, whatever the call: no undraft, no rerun or check
    // build, and no review or fix worker. The events are read only where the record cannot settle it
    // and the call would act.
    // A red check asking an approval for protected files goes to a protected-files try first, as out of
    // draft, where the draft would otherwise go to a fix worker or the person over its checks. That try
    // acts on the draft whatever the call, so it too is checked against the PR's events.
    const gateFix = ['checks', 'person'].includes(c.call) && s.head === head ? draftGateTry(t, s, { ...snap.gates, stateChecks: cfg.stateChecks }) : null;
    // An interactive desk-review posts its P0s and P1s inline: unread, they leave only the body's. Each review's
    // are read once: reviewFix may run twice when a judge upholds a dispute (judgeDisputes' refix).
    const unreadComments = [], commentsRead = new Map();
    const commentsOf = (id) => {
      if (commentsRead.has(id)) return commentsRead.get(id);
      const r = reads.reviewComments(id, { key: t.key, pr: n });
      if (r.error) unreadComments.push(out(`undraft: PR #${n} (${t.key}): its review's inline comments could not be read (${r.error}), so only its body's findings count`));
      commentsRead.set(id, r.comments);
      return r.comments;
    };
    // An open verdict a red review gate reads may send a fix try whatever the call, so it is checked against
    // the PR's events too.
    const verdicts = gateVerdicts(t, s, v, c, snap, commentsOf);
    // A hold the record gives is read against the events too: a redraft whose reason was posted asks for a
    // fix try with that reason, not a hold only the person releases, and one a fix try has had holds no
    // more.
    let hold = personHold(t, n);
    let asked = null, until = null;
    if (hold || UNDRAFT_ACTS.includes(c.call) || gateFix || verdicts.opens.length) {
      const ev = yield { type: 'events', key: t.key, t, pr: n };
      if (ev.unread != null) { yield out(`undraft: PR #${n} (${t.key}) stays draft for now: its events, which say whether a person put it back to draft, could not be read (${ev.unread}); the next pass tries again`); continue; }
      const past = draftHoldPast(t, n, ev.redrafts);
      if (past && !snap.dry) yield set(t.key, `draft_hold.past=${past.at}`);
      // A hold recorded on that redraft until another PR merges, in force or released, is the person's answer to it.
      const recorded = draftHoldOn(t, n, ev.redrafts), released = draftReleased(t, n, ev.redrafts);
      asked = recorded || released ? null : redraftAsk(t, ev.redrafts, [...(v.comments ?? []), ...(v.reviews ?? [])], { session: sessionLogin(t, n, cfg.handle), marked: ev.marked });
      hold = asked || released || redraftAnswered(t, ev.redrafts) ? null : hold ?? ev.hold;
      if (hold && recorded) until = yield* holdUntilMerged(t, n, recorded, snap);
      if (until?.over === 'MERGED' && cfg.holdRelease) hold = null;
    }
    let noteWait = null;
    // The PR its body says to merge first, which needs-you recommends a hold until.
    const first = hold && !until ? mergeFirstIn(v.body, { here: snap.repo, own: n, repos: reads.repos?.() ?? [] }) : null;
    // `held_by`: a hold whose PR has merged is kept only by the undraft class's §3 row (cfg.holdRelease).
    let rec = hold ? { call: 'held', why: hold.why, action: hold.action, sha: head ?? null, carried_from: null, pr: n, ...(first ? { first: refOf(first) } : {}), ...(until?.over === 'MERGED' ? { held_by: 'undraft' } : {}) }
      : asked ? { call: 'wait', why: `it was put back to draft${asked.by ? ` by ${asked.by}` : ''} with a reason, which a fix try carries out`, action: null, sha: head ?? null, carried_from: null, pr: n }
      : { call: c.call, why: outsideRerunWait(t, c, n, head ?? null) ?? c.why ?? null, action: c.action ?? null, ...(c.act ? { act: c.act } : {}), ...(c.held_by ? { held_by: c.held_by } : {}), sha: head ?? null, carried_from: c.carried ?? null, pr: n, ...(c.unknown_since ? { unknown_since: c.unknown_since } : {}), ...(c.unknown_repair ? { unknown_repair: c.unknown_repair } : {}), ...(c.unlisted_since ? { unlisted_since: c.unlisted_since } : {}), ...(c.offline ? { offline: c.offline } : {}),
        // The gate's code-red checks at a `checks` call, and the §4 State checks red beside them that a person
        // clears (personState), by name: desk-q-model.mjs draftNeed reads a draft held as BASE RED as waiting
        // on the base only while every one of them is a check the hold names.
        ...(c.call === 'checks' && Array.isArray(c.failing) ? { failing: [...new Set([...c.failing, ...personState(c.state, cfg.stateChecks, s.checks)].map((f) => f.name))].map((name) => ({ name })) } : {}) };
    // Red only on a verdict state check while the reviewer check fails: no review or checks fix worker,
    // as out of draft. A review at the head with findings is not held: the hold is for a review that is
    // missing or stale, and those findings are the fix worker's whatever the reviewer check says.
    const held = !hold && !asked && ['review', 'checks'].includes(c.call) && s.head === head && snap.gatedByReviewer(s);
    // Nor is one whose review gate reads an open verdict: its fix try goes, whoever posted it. Not while the
    // draft waits on a check the outage step re-ran, or the rows a checks fix reads do not parse.
    const open = !hold && !asked && !gateFix && verdicts.opens.length > 0 && !(c.call === 'checks' && (snap.outageRerun?.includes(n) || snap.fixRowErrors.length));
    const theirs = open && (held || AFTER_VERDICT.includes(c.call)) ? yield* verdicts.call() : null;
    const verdictTry = theirs?.call === 'requeue';
    yield { type: 'gate-hold', key: t.key, t, s, on: held && !verdictTry };
    // Unless the check fails only because the gate counts another account: the merge driver still
    // counts desk's verdict, so a head with none that holds still gets its review while the gate is red.
    const gated = held && !verdictTry && !(c.call === 'review' && snap.reviewerMismatch);
    const checksCtx = () => ({ repo: snap.repo, base: snap.base, ...snap.gates, mergeExtra: snap.mergeExtra ?? [], ...snap.clearsRows, stateChecks: cfg.stateChecks, builds: [], behind, ...reads.baseReads(head), ...(snap.outage?.size ? { outage: snap.outage } : {}) });
    // The checks beside the review gates that only the person clears, where a try for a verdict goes ahead of them.
    let aside = c.call === 'person' && c.act === 'checks' ? c : null;
    // A P0 or P1 in the review at its head, or under §3 autopilot-judgement yes a gap, goes back to a
    // fix worker, which reviews its new head again.
    // A red required check goes to a fix worker, and a head with no verdict to read to a review worker.
    let rf = null;
    if (hold) rf = null;
    else if (verdictTry) {
      rf = theirs;
      // Recorded as the findings it is: `ready`, kept on a draft, would read as the person putting it back.
      if (AFTER_VERDICT.includes(c.call)) {
        const { held_by: _, ...kept } = rec;
        rec = { ...kept, call: 'findings', act: 'settle', why: theirs.fix.what, action: `settle the findings on #${n}` };
      }
    }
    // Ahead of the review fix below, so gaps the review that holds at its head left go with it, each with its places.
    else if (asked) rf = { call: 'requeue', fix: instructionFix(t, { pr: n, head, ready: false, answer: asked.why, from: 'redraft', by: asked.by, redraft_at: asked.at, places: cfg.gapPlaces ? gapPlacesAt(t, v, { logins: cfg.handle, carry, gates: { ...snap.gates, stateChecks: cfg.stateChecks, reviewers: cfg.gateReviewers }, status: s }) : null }) };
    else if (gated) rf = null;
    else if (gateFix) rf = gateFix;
    else if (c.call === 'findings') {
      const fixFor = (tk) => reviewFix(tk, { pr: n, head, verdict: c.verdict, body: c.review, comments: () => commentsOf(c.reviewId) }, { judgement: cfg.judgement, workerMay: cfg.workerMay, gapPlaces: cfg.gapPlaces, allP2: verdicts.opens.some((x) => x.own), outside: () => reads.outside?.(n, head, t.key) ?? null, title: () => reads.title?.(t.key) ?? null, settled: () => reads.settled?.(t.key) ?? [],
        // The gaps the person accepted since the review, read off this same PR view: no fix try for them (DS-1674).
        // With settleAcceptance's logins (cfg.handle), never the widened `handle`: a gap is dropped only where
        // that step can send the worker that records it.
        accepted: () => acceptedGaps(tk, v, { logins: cfg.handle, head }) });
      rf = yield* judgeDisputes(t, fixFor(t), { pr: n, head, body: c.review, dry: snap.dry, refix: fixFor });
      if (open && rf?.call === 'requeue') rf = verdicts.quote(rf);
      else if (open) {
        const other = yield* verdicts.call(rf ? [c.reviewId] : []);
        if (other?.call === 'requeue') rf = other;
      }
    }
    // A draft the outage step re-ran this pass, its hold cleared, waits for that run, as a ready PR does.
    else if (c.call === 'checks' && snap.outageRerun?.includes(n)) rf = null;
    else if (c.call === 'checks' && !snap.fixRowErrors.length) {
      // A check the outage step holds (pass/fix-tries.mjs decideOutage) is held here too, with no fix try.
      const ctx = checksCtx();
      const driver = reads.driver(n, head);
      const changed = yield { type: 'pr-files', key: t.key, pr: n, head };
      rf = draftChecksFix(t, { pr: n, head, failing: [...c.failing, ...(c.state ?? [])], checks: s.checks }, { ...ctx, classRerun: { perm: cfg.rerun, ...driver, classes: typeof snap.failureClass === 'function' ? snap.failureClass(t) : snap.failureClass, changed } });
      // With none of them a worker's, the verdict's try goes; with no answer for them, what it leaves the person.
      if (open && (!rf || (rf.call === 'stuck' && rf.act === 'checks'))) {
        const other = yield* verdicts.call();
        if (other?.call === 'requeue') { aside = rf; rf = other; } else rf ??= other;
      }
    } else if (c.call === 'review') {
      // A head that merges from the base alone moved since its last clean verdict says its try is free.
      const cleanAt = verdictAtHead(v.reviews ?? [], handle, head, String(cfg.clean ?? '').trim(), carry).cleanAt;
      // The view may be a copy from before a verdict was posted at the head, so its reviews are read live first.
      const live = yield { type: 'pr-view', key: t.key, pr: n, fresh: true };
      // A try for a review that ran with no Codex seat goes to a head that has one posted, unless another is there now.
      const again = c.seat && live?.headRefOid === head && verdictAtHead(live.reviews ?? [], verdictHandle(t, n, cfg.handle, live.reviews), head, String(cfg.clean ?? '').trim(), carry).v.seat;
      const posted = !again && live?.headRefOid === head ? verdictReadAt(live.reviews, verdictHandle(t, n, cfg.handle, live.reviews), head, cloudHead(t)) : null;
      if (posted && !snap.dry) yield { type: 'verdict-read', key: t.key, pr: n, head, location: posted.location, carried: false, reviews: live.reviews, base: v.baseRefName ?? null, handle: verdictHandle(t, n, cfg.handle, live.reviews) };
      rf = !live ? { call: 'wait', why: 'its reviews could not be read live before a review try; the next pass tries again' }
        : live.headRefOid !== head ? { call: 'wait', why: `its head moved to ${String(live.headRefOid ?? '').slice(0, 12) || '(unread)'} since it was read; the next pass reads that head` }
          : posted ? { call: 'wait', why: `a review verdict is posted at its head ${head.slice(0, 12)}, read live, so no review try goes out; the next pass reads it` }
            : again ? seatTry(t, { pr: n, head, why: c.why, wait: reads.seatWait?.(head) ?? null })
            : reviewTry(t, { pr: n, head, why: c.why, base: snap.base, baseMerge, targeted: c.targeted, mergeOnly: !!(cleanAt && mergedOnly?.(cleanAt)) });
    }
    else if (c.call === 'conflict') {
      const files = yield { type: 'conflict-files', key: t.key, branch: t.branch };
      const baseAt = yield { type: 'base-at', key: t.key, head };
      rf = conflictFix(t, { pr: n, head, base: snap.base, files, baseAt });
    }
    // A check build that failed behind the base goes to a worker that merges it.
    else if (c.call === 'sync') rf = syncFix(t, { pr: n, head, base: c.base, why: c.why });
    // Screenshots nobody took go to a capture worker, once per PR.
    else if (c.call === 'capture') rf = captureTry(t, { pr: n, head, files: c.files });
    // A try for a verdict leaves the person the checks beside the review gates that only they clear, as a ready PR's does.
    if (open && rf?.call === 'requeue') {
      const left = aside && { call: 'stuck', act: 'checks', why: aside.why, ...(aside.checks ? { checks: aside.checks } : {}),
        not_mine: (aside.checks ?? []).map((f) => ({ name: f.name, command: f.command ?? 'it is with the person', state: true })) };
      rf = withBeside(rf, besideReview(t, { ...s, isDraft: false }, { ...checksCtx(), ...reads.driver(n, head), rerunsRun: false }) ?? left);
    }
    yield* unreadComments;
    // A stuck reason holds only while the call at this head still gives one: with no fix answer here,
    // whatever it was stuck on was fixed by hand, and the undraft call says what holds it now (red
    // checks unread for a config error are not that). Held by a person, only a conflict they resolved
    // or screenshots they put in are known to be gone.
    const stale = hold ? (c.call !== 'conflict' && /^still in conflict/.test(t.stuck?.why ?? '')) || (c.call !== 'capture' && /still not taken after a capture try/.test(t.stuck?.why ?? ''))
      : !rf && !(c.call === 'checks' && snap.fixRowErrors.length);
    if (t.stuck && stale && !snap.dry) yield set(t.key, 'stuck=null');
    const carried = !c.carried ? ''
      : c.range ? `; its review verdict is carried from ${String(c.carried).slice(0, 12)}, as its own diff is unchanged and ${snap.base}'s range ${c.range} changed none of the files the review rests on`
        : `; its review verdict is carried from ${String(c.carried).slice(0, 12)}, as only clean merges of ${snap.base} and empty commits came since`;
    const act = (type) => ({ type, key: t.key, t, pr: n, head, c, rec });
    if (hold && until && !until.over) yield out(`${t.key}: HELD — PR #${n} stays draft until ${refOf(until.hold)} merges${unreadWords(until.unread)}`);
    else if (hold && until) yield waiting('step', `${t.key}: HELD — PR #${n} stays draft, and its hold is over: ${overWords(until)}. ${cap(hold.action)} (gh pr ready ${n} --repo ${snap.repo})`);
    else if (hold) yield waiting('step', `${t.key}: HELD — PR #${n} stays draft: ${hold.why}. ${cap(hold.action)} (gh pr ready ${n} --repo ${snap.repo})`);
    else if (rf) {
      yield { type: 'apply-fix', key: t.key, t, pr: n, head, fix: rf, undraft: rec };
      if (rf.call === 'rerun' || rf.call === 'wait') rec = { ...rec, call: rf.call, why: rf.why, action: null };
      // A branch updated from the base waits for the run at its new head.
      else if (rf.call === 'refresh') rec = { ...rec, call: 'wait', why: rf.why, action: null };
    }
    else if (gated) { /* the gate-hold action reported it */ }
    else if (c.call === 'wait') yield out(`undraft: PR #${n} (${t.key}) stays draft for now: ${c.why}`);
    else if (c.call === 'upload' && snap.dry) yield out(`undraft (dry run): would upload ${c.dir} to PR #${n} (${t.key}): ${c.why}`);
    else if (c.call === 'upload') {
      yield out(`undraft: PR #${n} (${t.key}) stays draft for now: ${c.why}`);
      yield { type: 'upload', key: t.key, t, pr: String(n), dir: c.dir };
    }
    else if (c.call === 'repair' && snap.dry) yield out(`undraft (dry run): would update PR #${n} (${t.key})'s branch from its base: ${c.why}`);
    else if (c.call === 'repair') {
      // One repair per spell with no answer: refused, it is the person's at once; a wait on the
      // preview build records nothing, so the next pass tries it.
      const r = yield { type: 'update-branch', key: t.key, t, pr: n, branch: v.headRefName ?? t.branch ?? null, head };
      if (r.wait) {
        yield out(`undraft: PR #${n} (${t.key}) stays draft for now: ${c.stuck}; its branch update ${r.wait}`);
        rec = { ...rec, call: 'wait', why: `${c.stuck}; its branch update ${r.wait}`, action: null };
      } else {
        const tried = { at: snap.at, head: head ?? null, ok: !!r.ok, ...(r.ok ? {} : { out: lastLine(r.out) }) };
        rec = r.ok ? { ...rec, call: 'wait', why: `${c.why}: requested`, action: null, unknown_repair: tried }
          : { ...rec, call: 'person', act: 'push', why: `${c.stuck}; ${repairSaid(tried)}`, action: c.action, unknown_repair: tried };
        yield r.ok ? out(`undraft: PR #${n} (${t.key}) stays draft for now: ${c.why}: requested`) : waiting(snap.causeOf?.(t) ?? 'step', `${t.key}: DRAFT — PR #${n} stays draft: ${rec.why}. ${cap(rec.action)}`);
      }
    }
    else if (c.call === 'rerun' && snap.dry) yield out(`undraft (dry run): would re-run run(s) ${c.runs.join(', ')} on PR #${n} (${t.key}): ${c.why}`);
    else if (c.call === 'rerun') yield { type: 'rerun-draft', key: t.key, t, pr: n, head, c };
    else if (['cancel', 'build', 'rebuilt', 'evidence'].includes(c.call)) rec = yield act(c.call);
    else if (c.call === 'evidence-failed') { evidenceFailed.push({ t, n, head, c, rec, cells: dragCells(v.body) }); continue; }
    else if (['person', 'findings', 'checks', 'review', 'conflict', 'sync', 'capture'].includes(c.call)) {
      // Review gaps, as this pass read them (`rec`), are the person's on anyone's ticket (step-owner.mjs onlyMine),
      // and the line names whose step the findings beside them are.
      const asRead = { ...t, pr_status: s, undraft: rec };
      yield waiting((draftHasGaps(asRead) ? snap.causeOf?.(asRead, { code: 'draft' }) : snap.causeOf?.(t)) ?? 'step',`${t.key}: DRAFT — PR #${n} stays draft: ${c.why}${carried}. ${cap(c.action)}`);
      // Left to the person to undraft (§3 pr-ready not yes): the step and the push are kept now, as they
      // would be had desk undrafted it, since the person is told the cells are for after the merge.
      if (c.past && !snap.dry) yield* pastStep(t, n, c.past, false);
    }
    else if (snap.dry) yield out(`undraft (dry run): would mark PR #${n} (${t.key}) ready at ${String(head).slice(0, 12)}${carried}`);
    else if (c.past?.queued && (noteWait = yield* queuedPast(t, n, c.past, true))) {
      yield out(`undraft: PR #${n} (${t.key}) stays draft for now: ${noteWait}`);
      rec = { ...rec, call: 'wait', why: noteWait, action: null };
    }
    else {
      // `head` is what the read gave: one taken from the supervisor tick's read is confirmed before the
      // undraft (pass/pr-read.mjs headMoved), and a head moved since or unconfirmed, or a PR out of draft
      // already, waits.
      const r = yield { type: 'ready', key: t.key, pr: n, head, seen: v.statusCheckRollup, reviews: v.reviews ?? [] };
      if (r.moved) {
        yield out(`undraft: PR #${n} (${t.key}) stays draft for now: ${r.out}; the next pass reads it again`);
        rec = { ...rec, call: 'wait', why: r.out, action: null };
      } else if (r.ok) {
        yield out(`undrafted: PR #${n} (${t.key}) at ${String(head).slice(0, 12)}${carried}${read?.location === 'cloud' ? ', on the verdict its cloud session posted' : ''}; ${c.why ?? 'the merge driver merges it once it is green'}`);
        const said = yield { type: 'comment', key: t.key, pr: n, body: undraftComment(c.verdict, head, cfg.clean, c.carried, c.range) };
        if (!said.ok) yield out(`undraft: PR #${n} (${t.key}) left draft, but its comment was not posted (${lastLine(said.out)})`);
        // Said here, the merge driver need not say the carry again at this head.
        else if (c.range) yield { type: 'carried', key: t.key, pr: n, head };
        if (c.note) yield { type: 'note', line: c.note };
        if (c.past && !c.past.queued) yield* crashedPast(t, n, c.past, true);
      } else if (r.skipped) {
        yield out(`undraft: PR #${n} (${t.key}) stays draft for now: marking it ready was ${r.out}; the next pass tries again`);
        rec = { ...rec, call: 'wait', why: `marking it ready was ${r.out}`, action: null };
      } else {
        const why = lastLine(r.out);
        yield { type: 'undraft-error', line: `${t.key}: gh pr ready ${n} failed: ${why}` };
        yield out(`undraft: PR #${n} (${t.key}) could not leave draft (${why}); the next pass tries again`);
        rec = { ...rec, call: 'failed', why };
      }
    }
    const w = undraftWrite(t, rec, snap);
    if (w) yield w;
  }
  if (evidenceFailed.length) yield { type: 'evidence-failures', items: evidenceFailed };
}

// The PR that hold `h` on ticket t's PR #n waits for, read now: { hold, over, unread }, as draftHoldNow
// gives it, kept on the ticket for desk-q and needs-you. One not readable keeps what was last read of it, so
// a hold already over stays over. Merged where §3 standing-undraft is yes (cfg.holdRelease), the hold
// is recorded released, before anything acts on the draft.
function* holdUntilMerged(t, n, h, snap) {
  const was = h.seen?.for === h.at ? h.seen : null;
  const r = yield { type: 'first-pr', key: t.key, pr: h.n, repo: h.repo };
  const state = r?.state ?? was?.state ?? null, unread = r?.state ? null : lastLine(r?.error) || 'no answer';
  const over = ['MERGED', 'CLOSED'].includes(state) ? state : null;
  const seen = { for: h.at, state, unread }, release = over === 'MERGED' && snap.cfg.holdRelease;
  if (!snap.dry && (release || JSON.stringify(was) !== JSON.stringify(seen))) yield set(t.key, `draft_hold.seen=${JSON.stringify(seen)}`, ...(release ? [`draft_hold.released=${h.at}`] : []));
  if (release) yield out(`${snap.dry ? 'undraft (dry run): would release' : 'released'}: PR #${n} (${t.key}) was held until ${refOf(h)} merged, and it has; its own checks and review decide when it leaves draft`);
  return { hold: h, over, unread };
}

const pastStep = (t, n, past, left) => (past.queued ? queuedPast(t, n, past, left) : crashedPast(t, n, past, left));

// A draft leaving with the cells whose files wait in the upload queue while its uploader is broken
// (undraftCall `past` with `queued`): its body names each file queued, once, and the queue's job puts
// them in once desk is installed with a fix, so no follow-on step is kept. Written before desk marks it
// ready (`leaving`), since no pass reads a ready PR's body again: a note that failed keeps it draft for
// the next pass, -> the reason, unless §3 pr-edit refuses it (`denied`), which no pass would get past.
// -> null where it may go on.
function* queuedPast(t, n, past, leaving) {
  const r = yield { type: 'body-note', key: t.key, pr: n, queued: past.queued };
  if (r?.already) return null;
  const failed = `its body could not be given the names of the screenshots queued (${lastLine(r?.out)})`;
  if (!r?.ok && leaving && !r?.denied) return `${failed}; the next pass tries again`;
  const said = r?.ok ? `its body names them: ${past.queued.files.join(', ')}` : `${failed}${leaving ? '' : '; the next pass tries again'}`;
  yield out(`undraft: PR #${n} (${t.key}) ${leaving ? 'leaves' : 'may leave'} draft with its ${past.why}; ${said}`);
  return null;
}

// A PR that changes no UI left draft with the cells its upload crashed on every try (undraftCall
// `past`): putting them in is kept as a follow-on step under §3 pr-edit, which needs-you lists once it
// merges. `left` is whether desk undrafted it (else the person is asked to). Kept once: a draft the
// person has not undrafted yet comes back every pass.
function* crashedPast(t, n, past, left) {
  const step = { step: cutText(`${UPLOAD_STEP}${n}'s body: ${past.action}`, FOLLOW_ON_MAX), row: 'pr-edit' };
  const all = Array.isArray(t.follow_on) ? t.follow_on : [];
  if (all.some((h) => h?.step === step.step)) return;
  // Steps a settled list (follow_on_done) holds were run: only the new one is left to do, as pr-status keeps it.
  const have = t.follow_on_done ? [] : all;
  yield set(t.key, `follow_on=${JSON.stringify([...have, step])}`, ...(t.follow_on_done ? ['follow_on_done=null'] : []));
  const how = left ? 'it left draft without them' : 'it may leave draft without them';
  yield out(`undraft: PR #${n} (${t.key}) changes no UI, so ${how} (the screenshots desk's upload crashed on: ${past.why}); putting them in is a follow-on step for after it merges`);
}

// The crash is told for the machine as one `health:upload` push, since the uploader is desk's and not
// the PR's, raised every pass while any ticket holds an upload step not yet run: the supervisor sends a
// key once while it stays raised, and again after a notification that failed.
export const UPLOAD_HEALTH_KEY = 'health:upload';
export function uploadPush(tickets, repo) {
  const held = Object.values(tickets ?? {}).filter((t) => !t?.follow_on_done && Array.isArray(t?.follow_on))
    .flatMap((t) => t.follow_on.filter((s) => !staleUpload(s, t.result?.pr)).map(uploadPr).filter((n) => n != null).map((n) => `PR #${n} (${t.key})`));
  if (!held.length) return [];
  return [{ key: UPLOAD_HEALTH_KEY, text: `desk: the screenshot upload crashed on every try for ${held.join(', ')} in ${repo}, which change${held.length === 1 ? 's' : ''} no UI, so ${held.length === 1 ? 'it leaves' : 'they leave'} draft without them and putting them in is a follow-on step for after the merge. desk-needs-you lists it, with the command and the upload's saved output` }];
}

// ---- person undraft release ------------------------------------------------
// The person's own undraft releases their hold: recorded as out of draft, so putting it back holds it again.
//
// The snapshot: { undrafted (the PR-status read's ready PRs, [{ t, s }]), dry, at }.
export function* decideRelease(snap) {
  for (const { t, s } of snap.undrafted) {
    if (t.undraft?.call !== 'held' || (t.undraft.pr != null && t.undraft.pr !== s.pr)) continue;
    yield out(`released: PR #${s.pr} (${t.key}) was undrafted by a person; the merge driver merges it once it is green`);
    // A hold recorded until another PR merges goes with it, so putting it back later is a hold of its own.
    if (!snap.dry) yield set(t.key, `undraft=${JSON.stringify({ call: 'ready', why: 'a person undrafted it', action: null, sha: s.head, pr: s.pr, at: snap.at })}`, ...(t.draft_hold ? ['draft_hold=null'] : []));
  }
}
