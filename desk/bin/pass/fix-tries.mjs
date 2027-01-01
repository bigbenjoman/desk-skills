// The "fix tries" step of a pass, as a decision. A ready PR the merge driver cannot merge, red after its
// two reruns, in conflict with its base, held for review feedback, or with a review at its head that is
// not clean, goes back to a fix worker on the same branch, at most twice (fix-tries.mjs); one whose §4
// State check reading its verdict is red, which the driver never reruns, or that it holds for want of a
// clean verdict at its head, to a review worker (verdictTry). What no worker can fix, a check a person
// clears (§4 Checks workers can't fix or Pre-merge steps, or Check builds where the pass builds none) or
// a third failure, is recorded on the ticket as `stuck` and put to the person. A §4 Check builds check
// gets its build here as a draft's does, once nothing a worker fixes is red.
//
// The decision is a generator (pass/run-phase.mjs runSteps): a read only some cases make (a PR's
// conflicting files, its reviewers, its review threads) and a write whose result it goes on to use (the
// conflict record, the threads a finished try worked, a check build's start) is an action it yields,
// and what the handler returns is what the yield gives back. fix-tries.mjs's calls read a PR's runs, its
// files and the base only where they need to, through the reads the `reads` action returns. The
// decision starts no process and writes nothing; the handlers that do are pass.mjs's.
//
// The snapshot:
//   undrafted     the pass's ready PRs this step reads: [{ t (the queue's ticket), s (the PR's status) }]
//   rowErrors     a line per config row the fix tries read that does not parse; any one makes no try
//   dry           a dry run
//   base          the default branch
//   reviewer      health.mjs's failing reviewer check ({ key, why }), or null (pass/shared.mjs reviewerGated)
//   gate          config §4 Required and Advisory checks (pass/shared.mjs gateListsOf)
//   stateChecks   config §4 State checks, parsed
//   handle        the logins whose review verdicts are desk's (E.verdictLogins)
//   gateReviewers config §4 Gate reviewers' logins, comma-separated, or null where the row names none
//   conflictRows  { 'pr-conflict-reviewed', 'pr-conflict-unreviewed' }: each { perm, key }, its §3 value and key
//   feedbackFirst config §3 merge-feedback-first is not `no`
//   judgement     config §3 autopilot-judgement
//   gapPlaces     config §3b "Review: gap place lists" is not `off`: a review fix's brief names each gap's places
//   prReply       config §3 pr-reply: `yes` resolves a thread a fix try's commit answered, else it is only replied on
//   outage        the outage step's held checks (decideOutage, fix-tries.mjs outagePlan), or null
//   outageRerun   the PRs that step re-ran as a hold cleared: each waits for that run, with no fix try
//   sweepRedo     config §3b settle-sweep-redo (off, shadow or on): a sweep PR in conflict rebuilt by its
//                 recorded command (sweepRedoTry)
//   push          config §3 git-push: a sweep rebuild pushes only where it is `yes`
//   at           the pass's time (ISO), recorded with a sweep rebuild
//
// Actions, beside the shared `set` and `report` ({ type, key, ... }; "->" is what the handler returns):
//   out {line}                          a line of the pass's report
//   conflict-files {key, branch}        -> the files the PR conflicts on against the base, or null
//   note-conflict {key, what, branch, entry} -> a line for the report where the conflict record was not written, or null
//   gate-hold {key, on}                 mark, or clear, the PR's hold on the reviewer check
//   human-seen {key, pr}                -> whether anyone but the user's handle, and not a bot, reviewed or commented on it
//   reads {key, dirty, dirtyFiles}      -> the reads fix-tries.mjs's calls make, each run only when called: fixCall's
//                                          ctx, with baseMerge, moves() (the head against the base, read afresh),
//                                          comments(id) (a review's inline comments), accepted() (the gaps
//                                          the person accepted on the PR since it: acceptedGaps), atHead(payload, carry, scope)
//                                          and verdict(payload, carry, scope) (the verdict at the head, read
//                                          whether or not anything waits on it: mergeOnlyOf), and seatWait()
//                                          (codex-login.mjs seatWait for the head)
//   feedback {key, pr, fresh?}          -> the PR's review threads (review-threads.mjs readThreads, with its payload), or null;
//                                          `fresh` reads GitHub, not the copy kept while the PR is unchanged
//   settle-worked {key, pr, head, worked}   -> the ids of the threads a finished feedback try worked, replied on and resolved
//   fix-commits {key, branch, from, to} -> the commits from..to, merges left out, oldest first: [{ commit, subject,
//                                          files }] (fix-tries.mjs diffHunks), or null unread
//   answer-addressed {key, pr, head, threads, resolve}   reply `body` on each thread, resolving it where `resolve`;
//                                          record fix.answered and fix.answer_done -> the [{ id, commit, at }]
//                                          replied on now, or null (a dry run)
//   check-build {key, pr, head, call}   -> the build's record: `call` 'person' where it could not start or re-run
//   apply {key, pr, head, call}         carry out the call: stuck, requeue, held, wait, rerun or refresh
//   external-seen {key, pr, head, login, reviewedAtHead, last}   an outside reviewer's review read on a ready PR
//   external-wait {key, pr, head, login, line}   the PR waits on that reviewer: `line` is its report line, which
//                                       the pass prints unless that reviewer reads as down (gate-reviewer.mjs)
//   judge {key, pr, head, gate, dispute, finding}   -> the ruling on a disputed review finding
//                                       (dispute-judge.mjs ruleOn), or null where none was made
//   pr-body {key, pr}                   -> the PR's body, or null unread
//   sweep-redo {key, pr, branch, head, worktree, command, check}   -> the rebuild's result
//                                       (sweep-redo.mjs rebuildSweep)
//   tries-usd {key}                     -> the dollars the ticket's fix tries have cost, or null unrecorded
//   repeat-log {entry}                  a repeated fix try's line in fix-repeat.jsonl (repeatReport)
import { openStatusOf } from '../batch-state.mjs';
import { prInConflict, resumeConflict, conflictReadsMissing, conflictTries, conflictNowAt, baseHeldAt, besideReview, fixCall, gateTry, reviewFix, feedbackFix, personGapsCall, unreadableCall, unfetchedCall, withUnread, resolvable, settleable, answerable, addressedThreads, addressedReply, answeredOpen, verdictTry, QUOTES_VERDICT, externalTry, reviewerFeedback, quoteVerdicts, workableWords, lateFix, driverReviewTry, treeHeld, builtStuck, stuckLessHeld, outagePlan, outageGap, outageRerunsMax, reviewGates, OUTAGE_PRS, OUTAGE_GAP_MAX_S, refundsFor, needsFixNow, FIX_TRIES_MAX, ESCALATIONS, REPEAT_LABEL, quoteLines } from '../fix-tries.mjs';
import { countedGate, countedReview, countedStuck, openVerdicts, otherAccount, outsideGaps, placesOn, reviewerVerdicts, staleGate } from '../counted-gate.mjs';
import { reviewerGated, set, say, waitOn, stepOn, judgeDisputes, verdictHandle } from './shared.mjs';
import { sweepRedo, sweepMarker, SWEEP_REDO } from './settle.mjs';
import { OUTAGE_MS, outageWait } from './deadlines.mjs';
import { externalReview } from '../review-threads.mjs';
import { FAILED, externalPassed, loginIn } from '../gate.mjs';

const out = (line) => ({ type: 'out', line });

export function* decideFixTries(s) {
  if (s.rowErrors.length && s.undrafted.length) yield out(`fix tries: none this pass, since config ${s.rowErrors.join('; ')}. Run /desk-setup`);
  if (s.rowErrors.length) return;
  // A PR the outage step re-ran this pass, its hold cleared, waits for that run rather than a fix try.
  const snap = s.outage?.size ? s : { ...s, outage: null };
  for (const { t, s: p } of s.undrafted) {
    // A ready PR whose outside reviewer's check passed at its head was reviewed there, cleanly: that
    // reviewer is reviewing, whatever PR waits on it (gate-reviewer.mjs). The check's finish is that review's time.
    const passed = p.state === 'OPEN' && p.isDraft === false && p.head ? externalPassed(p.checks, s.stateChecks) : null;
    if (passed) {
      const last = (p.checks ?? []).filter((c) => c.name === passed.name).map((c) => c.completed ?? c.completedAt).filter(Boolean).sort().at(-1) ?? null;
      yield { type: 'external-seen', key: t.key, pr: p.pr, head: p.head, login: passed.login, reviewedAtHead: true, last };
    }
    if (s.outageRerun?.includes(p.pr)) continue;
    yield* fixTry(t, p, snap);
  }
}

// ---- base red holds released ---------------------------------------------------
// A PR held on a base red check is read against the base again every pass, at the head its hold read,
// whatever route the PR goes after: each held check that has passed there is released
// (failure-class.mjs releasedHold), so it is the PR's own to the outage, undraft and fix tries steps,
// which run after this one, and needs-you stops listing it.
//
// The snapshot: { prs (the pass's drafts and ready PRs, [{ t, s }]), dry }.
// Actions: base-release {key, head} -> the released record, or null where nothing has passed; then `out`,
// and base-red {key, record}: write the ticket's base_red so, and let the steps after this one read it
// (none on a dry run).
export function* decideBaseRelease(s) {
  for (const { t, s: p } of s.prs ?? []) {
    if (!p.head || t.base_red?.head !== p.head || !t.base_red.checks?.length) continue;
    const record = yield { type: 'base-release', key: t.key, head: p.head };
    if (!record) continue;
    const passed = record.cleared.filter((n) => t.base_red.checks.includes(n));
    yield out(`base red: ${s.dry ? '(dry run) would release' : 'released'} PR #${p.pr} (${t.key}) from its hold on ${passed.map((n) => `"${n}"`).join(', ')}, which ${passed.length === 1 ? 'has' : 'have'} passed on its base since, so ${passed.length === 1 ? 'it is' : 'they are'} the PR's own to fix`);
    if (!s.dry) yield { type: 'base-red', key: t.key, record };
  }
}

// ---- the outage hold ---------------------------------------------------------
// A check red with the same platform line on several open PRs at once is one outage for the batch
// (fix-tries.mjs outagePlan): said once as waiting, every PR red with it held from fix tries (fixCall,
// draftChecksFix), and re-run on one PR at a time on a back-off until a PR it held passes it, when the
// hold clears and the other PRs' runs are re-run. Runs before the undraft step, so drafts are held too.
//
// The snapshot: { prs (the pass's drafts and ready PRs, [{ t, s }]), gate, was (the hold kept from the
// last pass, or {}), now (ms), unread (a Set of the PRs whose read failed this pass: what the hold
// keeps of one stays; a PR it holds that the pass neither read nor tried to is gone), dry, rowErrors,
// recorded (the queue's `platform_outage`, or null), base (the default branch, a named batch's base),
// repoDefault (§0 Default branch; unset, base), baseRed (that base is red: the queue's `base_red` for it
// or base-red.mjs liveBaseRed), rerunsMax (config §3b
// "Outage re-runs per run", outageRerunsMax), ciRerun and ciRerunKey (the ci-rerun class's answer and the
// §3 row that gives it: any but yes, and nothing is re-run), staleOf (t, s, names)
// -> the names red only as its base was, green on the base since (fix-tries.mjs staleChecks), or absent }.
// Actions, beside `report` and `out`:
//   set-batch {fields}                        the batch's outage record (outageRecord)
//   outage-rerun {key, branch, pr, head, run, name}   -> { ok, why, wait } (gh run rerun --failed, under
//                                             §3 ci-rerun, once it has the PR's preview-build lease; `wait` where another build holds it)
//   outage-hold {hold}                        keep the hold for the next pass
//   outage-held {held, rerun}                 the checks held this pass (Map), and the PRs re-run as it
//                                             cleared, or still owed a re-run (their run still going,
//                                             or waiting on the preview build)
// A PR's checks its base red hold names at its head (held or cleared), and, where s.staleOf reads them
// (§3 pr-update-branch yes), those red on its base where it branched and green on the base since
// (fix-tries.mjs staleChecks), are red because its base was, not because a platform fails: the outage
// reads the PR without them, so they neither start, join nor re-run a hold: its fix tries take a held
// one the base passes since, and update its branch from the base for one never held (staleBase). So is
// every red check of a PR into a branch other than the repo's default (s.repoDefault, §0 Default branch: a feature base, the batch's own base in a feature
// batch), and of a PR into the base while that is recorded red (s.baseRed): such a PR waits on its
// base's repair, not on a platform.
const baseOut = ({ staleOf, base, repoDefault, baseRed }) => (e) => {
  const red = [...new Set((e.s?.checks ?? []).filter((c) => FAILED.has(String(c.conclusion ?? '').toLowerCase())).map((c) => c.name))];
  const into = e.s?.base ?? base;
  const offBase = red.length && (into !== (repoDefault ?? base) || baseRed) ? red : [];
  const off = new Set([...baseHeldAt(e.t, e.s?.head), ...offBase, ...(red.length && staleOf ? staleOf(e.t, e.s, red) : [])]);
  return off.size ? { ...e, s: { ...e.s, checks: (e.s.checks ?? []).filter((c) => !off.has(c.name)) } } : e;
};
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const prList = (prs) => `#${prs.join(', #')}`;
export function* decideOutage(s) {
  if (s.rowErrors?.length) return;
  // A review or approval gate red on many PRs waits on its reviewer, so it is left out (reviewGates).
  const plan = outagePlan({ prs: (s.prs ?? []).map(baseOut(s)), lists: { ...s.gate, gates: reviewGates(s.stateChecks) }, was: s.was ?? {}, now: s.now, unread: s.unread ?? null, rerunsMax: s.rerunsMax });
  const keep = { ...plan.keep };
  // A PR a cleared hold still owes a re-run waits for it, with no fix try, until it is made.
  const reran = [...plan.owing];
  const owe = (name, text, r) => {
    const k = keep[name] ?? { cleared: true, text, owed: [] };
    keep[name] = { ...k, owed: [...(k.owed ?? []), { pr: r.pr, head: r.head, run: String(r.run) }] };
    reran.push(r.pr);
  };
  for (const r of plan.owe) {
    const x = yield { type: 'outage-rerun', key: r.key, branch: r.branch, pr: r.pr, head: r.head, run: r.run, name: r.name };
    if (x?.ok) reran.push(r.pr); else if (x?.wait) owe(r.name, s.was[r.name]?.text, r);
    yield out(`outage: "${r.name}"'s platform is back, and the re-run its hold owed PR #${r.pr} ${x?.ok ? 'is made now' : x?.wait ? `waits on the preview build (${x.why}), so the next pass makes it` : `could not be made (${x?.why ?? 'refused'}), so it goes on as before`}`);
  }
  for (const c of plan.cleared) {
    const done = [], refused = [], waits = [];
    for (const r of c.rerun) {
      const x = yield { type: 'outage-rerun', key: r.key, branch: r.branch, pr: r.pr, head: r.head, run: r.run, name: c.name };
      if (x?.ok) { done.push(r.pr); reran.push(r.pr); } else if (x?.wait) { waits.push(r.pr); owe(c.name, c.text, r); } else refused.push(`#${r.pr} (${x?.why ?? 'refused'})`);
    }
    // A re-run waiting on the preview build another PR holds, or on its own run still going, is owed:
    // kept on the hold file (outagePlan's `owed`), so the next pass makes it, though the PR that passed
    // has merged by then, and until then those PRs wait, with no fix try.
    const owed = [...waits, ...c.later];
    yield out(`outage: "${c.name}" passes on PR #${c.by} again, so its platform is back and the hold is cleared: ${done.length ? `re-ran it on ${prList(done)}` : owed.length ? 'nothing re-run yet' : 'no other PR had a run to re-run'}${waits.length ? `; ${prList(waits)} ${waits.length === 1 ? 'waits' : 'wait'} on the preview build` : ''}${c.later.length ? `; ${prList(c.later)} ${c.later.length === 1 ? 'has' : 'have'} a run still going` : ''}${owed.length ? `, and a later pass re-runs ${owed.length === 1 ? 'it' : 'them'}` : ''}${refused.length ? `; not re-run on ${refused.join(', ')}, which go on as before` : ''}${c.push.length ? `; ${prList(c.push)} ${c.push.length === 1 ? 'has' : 'have'} no Actions run for it: redeploy there or push to ${c.push.length === 1 ? 'it' : 'them'}` : ''}`);
  }
  for (const l of plan.lifted) yield out(`outage: "${l.name}" is no longer red with one error line on ${OUTAGE_PRS} or more open PRs, so its hold is lifted and each PR goes on as before`);
  // With re-runs not granted, none is tried, and each held check says which row stops it (`ungranted`).
  const ungrantedRow = s.ciRerun != null && s.ciRerun !== 'yes' ? `config §3 ${s.ciRerunKey ?? 'ci-rerun'} is "${s.ciRerun}"` : null;
  if (ungrantedRow) for (const h of plan.held.values()) h.ungranted = ungrantedRow;
  const probed = new Map(), tried = new Set();
  for (const r of ungrantedRow ? [] : plan.rerun) {
    const x = yield { type: 'outage-rerun', key: r.key, branch: r.branch, pr: r.pr, head: r.head, run: r.run, name: r.name };
    // Waiting on the preview build another PR holds is no re-run tried, so the back-off does not grow.
    if (x?.wait) { probed.set(r.name, `waits on the preview build before its re-run on PR #${r.pr} (${x.why})`); continue; }
    keep[r.name] = { ...keep[r.name], reruns: [...keep[r.name].reruns, { pr: r.pr, head: r.head, run: String(r.run), at: new Date(s.now).toISOString(), ok: !!x?.ok }] };
    tried.add(r.name);
    probed.set(r.name, x?.ok ? `was re-run on PR #${r.pr} now` : `could not be re-run on PR #${r.pr} (${x?.why ?? 'refused'})`);
  }
  for (const [name, h] of plan.held) {
    const n = keep[name].reruns.length;
    const next = tried.has(name) ? s.now + outageGap(n) * 1000 : Math.max(h.due, s.now);
    const runs = (h.spent ?? []).map((x) => `run ${x.run} on PR #${x.pr}`).join(', ');
    const ungranted = h.runnable && !h.spent && !!ungrantedRow;
    const how = !h.runnable
      ? 'No Actions run reports it, so nothing desk re-runs turns it green: once the platform is back, redeploy there or push to the PRs'
      : ungranted
        ? `The pass re-runs nothing while ${ungrantedRow}: once the platform is back, re-run a run yourself or push to the PRs`
      : h.spent
        ? `${probed.has(name) ? `It ${probed.get(name)}. ` : ''}It has been re-run ${outageRerunsMax(s.rerunsMax)} times at the same head (${runs}) and stayed red, so the pass re-runs it no more (config §3b "Outage re-runs per run"): check the platform's status, then re-run ${h.spent.length === 1 ? 'that run' : 'one of those runs'} or push to the PR`
      : `${probed.has(name) ? `It ${probed.get(name)}; the` : 'The'} next re-run on one PR whose run has completed is due at ${clock(next)} UTC (${Math.round(outageGap(n) / 60)} minutes after the last, doubling to ${Math.round(OUTAGE_GAP_MAX_S / 60)}); once one passes, the hold clears and the other PRs' runs are re-run`;
    // Re-run by the pass on its back-off, it waits on nobody; with nothing left to re-run, on the person,
    // and with re-runs not granted, on the §3 row.
    yield waitOn(null, ungranted ? 'grant' : h.runnable && !h.spent ? 'rerun' : 'step', `OUTAGE — the deploy platform is failing for every PR: "${name}" is red on ${h.prs.length} open PRs (${prList(h.prs)}) with the same error, "${h.text}", so no fix try is spent on it and none of them is stuck. ${how}`);
  }
  if (!s.dry && JSON.stringify(keep) !== JSON.stringify(s.was ?? {})) yield { type: 'outage-hold', hold: keep };
  yield* outageRecord(s, plan.held, keep);
  yield { type: 'outage-held', held: plan.held, rerun: reran };
}

// The outage as the batch's record: the queue's `platform_outage` { check, since, deadline, escalated? },
// kept while any check is held, from when the first of them was, and cleared once none is (a PR passes
// it, or it is no longer red as one). Past its deadline it is escalated once (pass/deadlines.mjs outageWait).
function* outageRecord(s, held, keep) {
  const was = s.recorded ?? null;
  if (!held.size) {
    if (was && !s.dry) yield { type: 'set-batch', fields: ['platform_outage=null'] };
    return;
  }
  const check = [...held.keys()].map((n) => `"${n}"`).join(', ');
  const since = was?.since ?? [...held.keys()].map((n) => keep[n]?.since).filter(Boolean).sort()[0] ?? new Date(s.now).toISOString();
  const rec = was ? { ...was, check } : { check, since, deadline: new Date(Date.parse(since) + OUTAGE_MS).toISOString() };
  const runnable = [...held.values()].some((h) => h.runnable && !h.spent);
  const spent = !runnable && [...held.values()].some((h) => h.spent);
  const ungranted = [...held.values()].find((h) => h.ungranted)?.ungranted ?? null;
  const { rec: next, line } = outageWait(rec, new Date(s.now).toISOString(), s.base ?? 'the base', { runnable, spent, ungranted });
  if (line) yield waitOn(null, 'step', line);
  if (!s.dry && JSON.stringify(next) !== JSON.stringify(was)) yield { type: 'set-batch', fields: [`platform_outage=${JSON.stringify(next)}`] };
}

// ---- tries given back (issue-1919) ----------------------------------------------
// A fix try that failed while a red base, an outside reviewer down or a full disk held is given back
// (fix-tries.mjs refundsFor): marked `refunded` on `fix_tries`, so it counts toward none of the PR's
// caps, with a line naming the try and the condition. Runs before the undraft and fix tries steps, so
// both read the tries left after it.
//
// The snapshot: { prs (the pass's drafts and ready PRs, [{ t, s }]), spells ([{ cond, from, to, login? }]),
// gate (config §4 Required and Advisory checks), now (ms), at (the pass's time, ISO), dry }.
// Actions: `out`, and refund {key, tries}: write the ticket's fix_tries so, and let the steps after
// this one read them (none on a dry run).
const when = (iso) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : null);
const COND_TEXT = { 'base red': 'its base was red', 'reviewer outage': 'its outside reviewer was down', 'disk full': 'the disk or /tmp was full' };
const condText = (p) => `${p.cond === 'reviewer outage' && p.login ? `${p.login} was down` : COND_TEXT[p.cond] ?? p.cond} (${p.to ? `${when(p.from)} to ${when(p.to)} UTC` : `since ${when(p.from)} UTC`})`;
export function* decideRefunds(s) {
  for (const { t, s: p } of s.prs ?? []) {
    const back = refundsFor(t, s.spells, { now: s.now, needsFix: needsFixNow(p, s.gate), head: p.head ?? null });
    if (!back.length) continue;
    const marks = new Map(back.map((b) => [b.index, b]));
    const tries = t.fix_tries.map((x, i) => (marks.has(i) ? { ...x, refunded: s.at, refunded_why: marks.get(i).cond } : x));
    for (const b of back) {
      const x = t.fix_tries[b.index];
      yield out(`fix tries: ${s.dry ? '(dry run) would give back' : 'gave back'} ${tryLabel({ ...x, of: x.of ?? FIX_TRIES_MAX })} on PR #${p.pr} (${t.key}), ${x.what ?? x.kind ?? 'fix'}: it failed while ${condText(b.spell)}, so it no longer counts toward the PR's tries`);
    }
    if (!s.dry) yield { type: 'refund', key: t.key, tries };
  }
}

// How the report names a try: "capture try", "diagnosis try", "extra review try", "protected files try 1 of 2".
export function tryLabel(f) {
  if (f.kind === 'capture') return 'capture try';
  if (f.kind === 'diagnosis') return 'diagnosis try';
  if (f.extra) return `extra ${f.kind === 'rereview' ? 'review' : 'fix'} try`;
  return `${f.kind === 'rereview' ? 'review' : f.kind === 'protected' ? 'protected files' : 'fix'} try ${f.try} of ${f.of}${f.escalate ? ` (${ESCALATIONS[f.escalate]})` : ''}`;
}

// The §3 row a PR's conflict goes to a fix worker under: pr-conflict-reviewed where anyone but the user's
// handle, and not a bot, reviewed or commented on it, else pr-conflict-unreviewed. -> { row, perm, key }
function* conflictRow(t, n, rows) {
  const row = (yield { type: 'human-seen', key: t.key, pr: n }) ? 'pr-conflict-reviewed' : 'pr-conflict-unreviewed';
  return { row, ...rows[row] };
}

// ---- a Stage 7 resume whose PR is in conflict (issue-1669) -------------------
// A requeued ticket about to resume at Stage 7 whose open PR conflicts with the base, or whose requeue
// note names a conflict, goes to a conflict fix try (merge the base in, resolve, run the targeted
// suites, push) rather than a Stage 7 session, which reads its PR as done and pushes nothing
// (fix-tries.mjs resumeConflict). So does a ticket whose Stage 7 session finished with its PR in
// conflict, which the advance step parked for it (pass/advance.mjs). A conflict alone goes to a worker
// only under the §3 row a ready PR's conflict reads (conflictRow); a note naming it is the instruction to
// resolve it. Otherwise, and once the PR's conflict tries are spent, it is parked naming the conflict,
// its handoff stage kept so a requeue once the person has resolved it resumes at Stage 7 (a ticket
// parked so stays parked). One the advance step parked whose PR no longer conflicts is requeued to
// finish Stage 7.
//
// The snapshot: { resumes: [{ t, s (its PR's status), parked (the advance step's park), notes (the
// answers recorded since its last park) }], base, dry, conflictRows (as decideFixTries's) }.
// Actions, beside `set` and `report` ("->" is what the handler returns):
//   human-seen {key, pr}             -> as decideFixTries's
//   conflict-files {key, branch}     -> as decideFixTries's
//   base-at {key, head}              -> where the head stands, { base_sha, merge_base, merge_base_at? }, or null
//   park {key, question}             park it, its handoff cleared and its handoff stage kept
//   requeue {key}                    -> { ok, out }: queue.mjs requeue
//   apply {key, pr, head, call, parked}   -> whether the try was written (the pass's applyFix, which
//                                    requeues a parked ticket and clears the handoff and its stage)
export function* decideResumeConflicts(s) {
  for (const { t, s: p, parked, notes } of s.resumes) {
    const n = p.pr;
    let c = resumeConflict(t, p, { base: s.base, files: null, notes });
    if (!c) {
      if (!parked || s.dry) continue;
      const rq = yield { type: 'requeue', key: t.key };
      const line = `${t.key}: PR #${n} no longer conflicts with ${s.base}: ${rq?.ok ? 'requeued to finish Stage 7' : `its requeue was refused (${lastOf(rq?.out)})`}`;
      yield rq?.ok ? say(t.key, 'recovered', line) : waitOn(t.key, 'rerun', line);
      continue;
    }
    // Where the head stands is read only for a PR in conflict, and judges its earlier tries as fixCall's does.
    const baseAt = (yield { type: 'base-at', key: t.key, head: p.head }) ?? null;
    if (baseAt) c = resumeConflict(t, p, { base: s.base, files: null, notes, baseAt });
    if (c.call === 'stuck') { yield* parkResume(t, parked, s.dry, `CONFLICT — ${c.why}: not resumed at Stage 7, which would push nothing. Resolve it on the PR's branch and push`); continue; }
    if (!c.noted) {
      const { perm, key } = yield* conflictRow(t, n, s.conflictRows);
      if (perm !== 'yes') { yield* parkResume(t, parked, s.dry, `CONFLICT — ${c.why}, and config §3 ${key} is "${perm}", so no fix worker resolves it and it is not resumed at Stage 7: resolve it on the PR's branch and push`); continue; }
    }
    // The files are read only for a try that goes ahead.
    const files = yield { type: 'conflict-files', key: t.key, branch: p.branch ?? t.branch };
    const call = resumeConflict(t, p, { base: s.base, files, notes, baseAt });
    const wrote = yield { type: 'apply', key: t.key, pr: n, head: p.head, call, parked };
    // A try the pass did not write (its class waits, or a dry run) leaves a parked ticket parked; one
    // about to resume at Stage 7 is parked instead, as Stage 7 would push nothing.
    if (!wrote && !parked && !s.dry) yield* parkResume(t, false, false, `CONFLICT — ${c.why}, and no conflict fix try was sent for it this pass: not resumed at Stage 7, which would push nothing. Resolve it on the PR's branch and push`);
  }
}
const lastOf = (s) => String(s ?? '').split('\n').filter(Boolean).at(-1) ?? '';
function* parkResume(t, parked, dry, why) {
  if (parked) { yield stepOn(t.key, `${t.key}: ${why}`); return; }
  if (dry) { yield stepOn(t.key, `${t.key} (dry run): would park instead of resuming at Stage 7: ${why}`); return; }
  yield { type: 'park', key: t.key, act: 'conflict', question: why };
  yield say(t.key, 'parked', `${t.key}: ${why}`);
}

// ---- a conflict try saved without where its head stood ----------------------
// A conflict try whose base read failed when it was made (fix-tries.mjs conflictTriesMade) gets it
// filled: its merge base from the compare of the base with the try's own head, which a fixed head keeps,
// and the base's tip from the base's first-parent line as it stood when the try was made. A try whose
// reads do not both come back is left as it is, and tried again next pass.
// The snapshot: { tickets: [ticket], dry }.
// Actions, beside `set` and `report` ("->" is what the handler returns):
//   merge-base {key, head}           -> the head's merge base with the base, or null
//   base-tip {key, at}               -> the base's first-parent tip at time `at`, or null
//   fill {key, tries}                write the ticket's fix_tries
export function* decideConflictReads(s) {
  for (const t of s.tickets) {
    const missing = conflictReadsMissing(t.fix_tries);
    if (!missing.length) continue;
    const tries = [...t.fix_tries];
    const filled = [];
    for (const { i, head, at } of missing) {
      const merge_base = yield { type: 'merge-base', key: t.key, head };
      const base_sha = merge_base ? yield { type: 'base-tip', key: t.key, at } : null;
      if (!SHA.test(merge_base ?? '') || !SHA.test(base_sha ?? '')) continue;
      tries[i] = { ...tries[i], base_sha, merge_base };
      filled.push(tries[i].try ?? i + 1);
    }
    if (!filled.length) continue;
    const line = `${t.key}: conflict ${filled.length > 1 ? 'tries' : 'try'} ${filled.join(', ')}, saved without ${filled.length > 1 ? 'their' : 'its'} base reads`;
    if (s.dry) { yield say(t.key, 'recovered', `${line}: would fill them (dry run)`); continue; }
    yield { type: 'fill', key: t.key, tries };
    yield say(t.key, 'recovered', `${line}: filled`);
  }
}
const SHA = /^[0-9a-f]{40}$/;

// The `conflict_now` record: the files a PR conflicts on at its head, or why none are named.
export const conflictNow = ({ pr, head }, files, unread) => ({ pr, head: head ?? null, ...(files?.length ? { files } : { files: [], unread }) });
// Ticket `t`'s saved record where it lists files read at PR status `ps`'s own head, which a read there that
// names none keeps; else null.
export const conflictListAt = (t, ps) => { const c = conflictNowAt(t.conflict_now, ps); return c?.files?.length ? c : null; };

// ---- the files a PR conflicts on now -----------------------------------------
// Kept each pass on a ticket whose PR is in conflict after a conflict try, as `conflict_now`
// ({ pr, head, files }), beside its stuck reason and from the read that reason was made from: the one list
// desk-q's rows and its audit name (desk-q-conflict.mjs conflictShown), whatever file an earlier try was
// for. The ticket is done on the PR, or is not and has it kept as stuck_pr with no worker or fix try under
// way (a Stage 7 conflict park, or one a person holds). A read that names none keeps the list read at the same head, never an older head's; with no list to
// keep, it records why instead ({ pr, head, files: [], unread }). One no longer in conflict drops it. A
// conflict try records the same as it is sent (pass/fix-tries-run.mjs sendFixTry).
// The snapshot: { tickets: [ticket], dry }.
// Actions, beside `set` ("->" is what the handler returns):
//   conflict-files {key, branch}     -> the files the PR conflicts on now, or null
//   conflict-unread {key, branch}    -> why that read named none
export function* decideConflictNow(s) {
  if (s.dry) return;
  for (const t of s.tickets) {
    const ps = openStatusOf(t);
    if (!ps || (t.state !== 'done' && (t.state === 'running' || (t.fix && !t.fix.finished)))) continue;
    const was = t.conflict_now ?? null;
    let now = null;
    if (prInConflict(ps) && conflictTries(t.fix_tries).length) {
      const branch = ps.branch ?? t.branch;
      const files = yield { type: 'conflict-files', key: t.key, branch };
      now = (!files?.length && conflictListAt(t, ps))
        || conflictNow(ps, files, files?.length ? null : yield { type: 'conflict-unread', key: t.key, branch });
    }
    if (JSON.stringify(now) !== JSON.stringify(was)) yield set(t.key, `conflict_now=${JSON.stringify(now)}`);
  }
}

function* fixTry(t, p, s) {
  const n = p.pr;
  // A conflict goes to a fix worker only under the §3 row the base's conflict reads too, and so does a
  // head the merge driver held for failing §4 Merged-tree check merged into the base.
  const dirty = prInConflict(p);
  const tree = dirty ? null : treeHeld(t, p);
  // Each file a ready PR conflicts on goes on the conflict record, whoever then resolves it.
  const dirtyFiles = dirty ? yield { type: 'conflict-files', key: t.key, branch: t.branch } : null;
  if (dirty) {
    const noted = yield { type: 'note-conflict', key: t.key, what: `PR #${n} (${t.key})`, branch: t.branch, entry: { files: dirtyFiles, ticket: t.key, pr: n, head: p.head } };
    if (noted) yield out(noted);
  }
  // Held by the reviewer check: no review, checks or feedback fix try, as on a draft. A fix's new head
  // would need a verdict the gate does not count either. A conflict or a merged-tree hold is not red
  // only on the gate, so it still goes to its own fix below.
  // The threads a finished feedback try worked are replied on and resolved first, on every route a ready
  // PR takes (held by the reviewer check, red, or green), once its worker has pushed past them, so no
  // route reads a thread the try already answered as still open. One GitHub would not settle holds any
  // new try until a later pass settles it: a new try would replace the record of what was worked.
  let settled = [];
  if (p.state === 'OPEN' && p.isDraft === false && p.head && resolvable(t, p.head).length) {
    // Read live: it decides which threads are resolved, and a kept read may predate a reply.
    const fb = yield { type: 'feedback', key: t.key, pr: n, fresh: true };
    const worked = fb && fb.head === p.head ? settleable(t, p.head, fb.left) : [];
    settled = worked.length ? yield { type: 'settle-worked', key: t.key, pr: n, head: p.head, worked } : [];
    if (settled.length < worked.length && !s.dry) return;
  }
  // A finished try of another kind whose commits changed the line an open thread is on answers that thread
  // with a reply naming the commit, resolved only under §3 pr-reply yes.
  if (p.state === 'OPEN' && p.isDraft === false && answerable(t, p.head)) t = yield* answerAddressed(t, p, s);
  const gated = !dirty && !tree && reviewerGated(p, s);
  if (gated) { yield* heldTry(t, p, s); return; }
  yield { type: 'gate-hold', key: t.key, on: false };
  if (dirty || tree) {
    const { perm, key } = yield* conflictRow(t, n, s.conflictRows);
    if (perm !== 'yes') {
      const what = tree ? `merged into ${s.base}, fails §4 Merged-tree check \`${tree.command}\`` : `conflicts with ${s.base}`;
      const fix = tree ? `merge ${s.base} into the PR's branch, fix what the check names, and push` : "resolve it on the PR's branch and push";
      yield stepOn(t.key, `${t.key}: CONFLICT — PR #${n} is out of draft and ${what}, and config §3 ${key} is "${perm}", so no fix worker ${tree ? 'fixes' : 'resolves'} it: ${fix}`, 'grant');
      return;
    }
    // A sweep is rebuilt by its own recorded command before any fix worker is sent to its conflict.
    if (dirty && t.sweep && (s.sweepRedo ?? 'off') !== 'off' && (yield* sweepRedoTry(t, p, s))) return;
  }
  const { ctx: read, baseMerge, ...reads } = yield { type: 'reads', key: t.key, dirty, dirtyFiles };
  const ctx = s.outage ? { ...read, outage: s.outage } : read;
  // A check an outage holds is the pass's, so a stuck record naming it (written before the outage, or
  // beside it) drops it, whatever route the PR goes this pass: held, a build's wait or any other.
  const less = stuckLessHeld(t.stuck, n, s.outage, { builds: (ctx.builds ?? []).map((b) => b.name) });
  if (less !== undefined && !s.dry) { yield set(t.key, `stuck=${JSON.stringify(less)}`); t = { ...t, stuck: less }; }
  // A red check a change on the branch may clear (an unneeded protected file, a stale verdict) goes to a
  // worker before anything is put to the person.
  let c = gateTry(t, p, { ...ctx, baseMerge });
  // A stale-verdict review try on a head that merges from the base alone moved since its last clean
  // verdict says it is free: the head's review is read only for such a try.
  // One whose gate counts only another account's review is that account's to clear once desk's own verdict
  // at the head is clean, so no review try goes there.
  if (c?.fix?.kind === 'rereview' || (c?.call === 'stuck' && c.act === 'review')) {
    const fb = yield { type: 'feedback', key: t.key, pr: n };
    if (fb && fb.head === p.head) {
      const other = otherAccount(t, { gate: staleGate(p, { ...s.gate, stateChecks: s.stateChecks }), ...reviewsOf(t, p, s, fb) });
      if (other) c = other;
      else if (c.call === 'requeue' && mergeOnlyOf(fb, reads, reads.moves())()) c = gateTry(t, p, { ...ctx, baseMerge, mergeOnly: () => true });
    }
  }
  c ??= fixCall(t, p, ctx);
  // A red check beside the review gates that only a person clears holds back no try for a verdict they read.
  const beside = besideReview(t, p, ctx);
  if (beside && ((c?.call === 'stuck' && c.act === 'checks') || c?.call === 'held')) {
    const fb = yield { type: 'feedback', key: t.key, pr: n };
    const open = fb && fb.head === p.head ? yield* openVerdictCall(t, p, s, fb, reads, settled) : null;
    if (open?.call?.call === 'requeue') c = open.call;
  }
  // A wait on the driver's rerun of a failed runner setup (c.setup) gives way to review feedback, which the
  // driver reruns nothing beside.
  if (!c || c.setup) c = (yield* feedbackCall(t, p, s, ctx.waived, reads, settled)) ?? c;
  if (!c) { if (t.stuck && !s.dry) yield set(t.key, 'stuck=null'); return; }
  // Where no review try is left to pick (desk's own verdict is at the head), a verdict the gate's own
  // reviewer has posted there since is still worked.
  if (c.call === 'stuck' && c.act === 'review') {
    const fb = yield { type: 'feedback', key: t.key, pr: n };
    const theirs = fb && fb.head === p.head ? yield* openVerdictCall(t, p, s, fb, reads, settled) : null;
    c = theirs?.call ?? theirs?.passed ?? c;
    if (c.call === 'stuck' && theirs?.wait) yield externalWait(t, p, theirs.wait);
  }
  // A review at the head the live read finds goes the review's own way in this pass, off that read.
  c = yield* liveReviewHold(t, p, c, s, reads, (fb) => feedbackCall(t, p, s, ctx.waived, reads, settled, fb), settled);
  c = withBeside(c, beside);
  // Waiting on an outside reviewer or a rerun leaves the person nothing to do, so an earlier stuck record goes.
  if (c.call === 'wait') {
    if ((c.external || c.answered || c.setup) && t.stuck && !s.dry) yield set(t.key, 'stuck=null');
    // A wait on an outside reviewer is the pass's to report, once it knows whether that reviewer is down.
    if (c.external) yield externalWait(t, p, c);
    else yield out(`fix tries: PR #${n} (${t.key}) is out of draft: ${c.why}`);
    return;
  }
  // A §4 Check builds build to start or re-run: on its own, or beside a check a person clears.
  const b = c.call === 'build' || c.call === 'rebuilt' ? c : c.build;
  if (b) {
    const r = yield { type: 'check-build', key: t.key, pr: n, head: p.head, call: b };
    // One that could not start or whose re-run was refused is the person's step, with what to run.
    const person = r?.call === 'person';
    if (b === c && !person) { if (t.stuck && !s.dry) yield set(t.key, 'stuck=null'); return; }
    if (person) {
      const beside = b === c ? null : c;
      c = { ...beside, ...builtStuck(beside?.lead ?? r.lead, b.checks, { command: r.action }, beside?.checks ?? []) };
    }
  }
  // A stop is new where the ticket's stuck record is not this one already.
  const stopNew = c.call === 'stuck' && (t.stuck?.head !== p.head || t.stuck?.why !== c.why);
  // A build that failed beside another stuck check is said once, as the stuck reason does not name it and
  // the promises check (promises.mjs `check-build`) would read it as still owed.
  if (stopNew && c.failedBuild) yield out(`fix tries: PR #${n} (${t.key}) is out of draft: ${c.failedBuild}`);
  const applied = yield { type: 'apply', key: t.key, pr: n, head: p.head, call: c };
  if (c.repeat && (c.call === 'stuck' ? stopNew : applied === 'requeued' || s.dry)) yield* repeatReport(t, p, c, s);
}

// The try `c` for a review, given what the checks beside the red review gates leave the person (`beside`,
// fix-tries.mjs besideReview, or null): `left` on the call, which the pass tells them (applyFix), and the checks
// its worker leaves red on the try (`not_mine`). Any other call is returned as it is.
export function withBeside(c, beside) {
  if (!beside || c?.call !== 'requeue' || !QUOTES_VERDICT.has(c.fix?.kind)) return c;
  const { not_mine, ...left } = beside;
  return { ...c, ...('base_red' in left ? { base_red: left.base_red } : {}), left, fix: { ...c.fix, not_mine } };
}

// A red-checks try that repeats the last one's failure (fix-tries.mjs repeatOf): said, with the dollars the
// ticket's tries have cost so far, and logged once (repeat-log) as `would_stop_repeat` where it was sent
// (report mode) or `stop_repeat` where it was stopped (on).
function* repeatReport(t, p, c, s) {
  const r = c.repeat, stop = c.call === 'stuck';
  const kind = stop ? 'stop_repeat' : 'would_stop_repeat';
  const usd = yield { type: 'tries-usd', key: t.key };
  const lines = quoteLines(r.lines);
  const cost = usd == null ? 'the earlier tries\' dollars were not recorded' : `$${usd.toFixed(2)} spent on the earlier tries`;
  yield out(`fix tries: ${kind}${s.dry ? ' (dry run)' : ''}: PR #${p.pr} (${t.key}) still fails ${r.checks.map((x) => `"${x}"`).join(', ')} with the lines fix try ${r.prev ?? r.try - 1} was sent at (${lines}), at a head holding only that try's commits on an unmoved base: fix try ${r.try} ${stop ? 'is not sent' : `is sent as before, config §3b "${REPEAT_LABEL}" being report`}; ${cost}`);
  if (!s.dry) yield { type: 'repeat-log', entry: { at: s.at ?? null, kind, ticket: t.key, pr: p.pr, head: p.head, checks: r.checks, try: r.try, spent: r.spent, usd, lines: r.lines } };
}

// A ready sweep PR in conflict, rebuilt on the base by the command its body records (pass/settle.mjs
// sweepRedo), once per head. -> true where that settles the conflict for this pass: the rebuild was
// pushed, or refused with one item for the person (its command or check failed, or it changed files
// outside the sweep's scope), which stands while the head does, or left for the next pass with too little
// of this one left. Otherwise the conflict goes on to a fix worker as any PR's does: a PR recording no
// command, config §3 git-push not `yes`, a rebuild that could not be tried, and at shadow.
function* sweepRedoTry(t, p, s) {
  const n = p.pr;
  const was = t.sweep_redo;
  if (was?.head === p.head && was.outcome === 'refused') { yield stepOn(t.key, was.line); return true; }
  const body = yield { type: 'pr-body', key: t.key, pr: n };
  const st = { ticket: t, pr: { number: n, head: p.head, branch: p.branch ?? t.branch, body }, base: s.base, conflict: true };
  const pre = sweepRedo.preconditions(st);
  if (!pre.ok) {
    if (sweepMarker(body)) yield out(`fix tries: ${SWEEP_REDO}: PR #${n} (${t.key}) is not rebuilt by its sweep command: ${pre.why}`);
    return false;
  }
  const a = sweepRedo.act(st);
  const how = `merge ${s.base} into it taking ${s.base}'s side, run \`${a.command}\` again and check it with \`${a.check}\``;
  if (s.sweepRedo !== 'on' || s.dry) {
    yield out(`fix tries (${s.dry ? 'dry run' : 'shadow'}) ${SWEEP_REDO}: PR #${n} (${t.key}) is a sweep in conflict with ${s.base}: would ${how}, and push the result if the check passes`);
    return s.sweepRedo === 'on';
  }
  // The rebuild pushes to the PR's branch, so it needs config §3 git-push as a worker's push does.
  if (s.push !== 'yes') {
    yield out(`fix tries: ${SWEEP_REDO}: PR #${n} (${t.key}) is not rebuilt by its sweep command: config §3 git-push is "${s.push ?? 'unset'}"`);
    return false;
  }
  let r = (yield { type: 'sweep-redo', key: t.key, ...a }) ?? { ok: false, reason: 'error', why: 'the rebuild did not run' };
  const record = (outcome, more = {}) => set(t.key, `sweep_redo=${JSON.stringify({ head: p.head, outcome, at: s.at ?? null, ...more })}`);
  // Too little of the pass was left: the next pass rebuilds it. A run the deadline stopped (`cut`) is
  // recorded, and a second at the same head is a command or check that does not finish in a pass,
  // refused as a failed one is, so it is never retried on every pass.
  if (r.reason === 'later' && r.cut && was?.head === p.head && was.outcome === 'cut') {
    r = { ok: false, reason: r.cut.reason, item: r.cut.item, output: 'it did not finish in the time a pass leaves it, twice' };
  } else if (r.reason === 'later') {
    if (r.cut && !s.dry) yield record('cut');
    yield out(`fix tries: ${SWEEP_REDO}: PR #${n} (${t.key}) is a sweep in conflict with ${s.base}, rebuilt by its sweep command next pass: ${r.why}`);
    return true;
  }
  if (r.ok && r.pushed) {
    const undo = sweepRedo.undo({ ...st, pushed: r.pushed });
    yield record('pushed', { pushed: r.pushed });
    yield say(t.key, 'recovered', `${SWEEP_REDO}: PR #${n} (${t.key}) was in conflict with ${s.base}: rebuilt on it by its sweep command, checked, and pushed at ${r.pushed.slice(0, 9)} (undo: ${undo})`);
    return true;
  }
  if (r.ok) {
    // Nothing to push: the head already holds the base. Right after a rebuild GitHub can still read the
    // pushed head as in conflict, so that one pass waits; otherwise the conflict is a fix worker's.
    yield record('current');
    yield out(`fix tries: ${SWEEP_REDO}: PR #${n} (${t.key}) reads as in conflict, but merging ${s.base} and running its sweep command again changed nothing`);
    return was?.pushed === p.head;
  }
  if (r.reason === 'error' || r.reason === 'push') {
    yield record('error', { why: r.why });
    yield out(`fix tries: ${SWEEP_REDO}: PR #${n} (${t.key}) could not be rebuilt by its sweep command: ${r.why}`);
    return false;
  }
  const why = r.reason === 'scope' ? `running \`${a.command}\` again there changed files outside the sweep's scope: ${r.files.join(', ')}`
    : `${r.reason === 'check' ? 'its check' : 'its sweep command'} \`${r.item}\` failed on the rebuilt branch: ${String(r.output).split('\n').filter(Boolean).at(-1) ?? ''}`;
  const line = `${t.key}: PR #${n} is a sweep in conflict with ${s.base}, and ${why}. Nothing was pushed: ${r.reason === 'scope' ? "widen the sweep's scope, or resolve" : 'resolve'} the conflict on the PR's branch and push`;
  yield record('refused', { reason: r.reason, line });
  yield stepOn(t.key, line);
  return true;
}

// The open threads on a line the commits since t's last try's head changed (addressedThreads), each
// replied on (answer-addressed) and resolved where s.prReply is yes. -> t, its fix.answered as recorded.
function* answerAddressed(t, p, s) {
  const f = t.fix;
  // Read live, as its replies may resolve the threads it names.
  const fb = yield { type: 'feedback', key: t.key, pr: p.pr, fresh: true };
  if (!fb || fb.head !== p.head) return t;
  const was = new Set((f.answered ?? []).map((a) => a.id));
  const open = fb.left.filter((x) => x.id && x.path && x.line && !was.has(x.id));
  const commits = open.length ? yield { type: 'fix-commits', key: t.key, branch: p.branch ?? t.branch, from: f.head, to: p.head } : [];
  if (!commits) { yield out(`fix tries: PR #${p.pr} (${t.key}): the commits since fix try ${f.try} could not be read, so the threads they addressed are answered on a later pass`); return t; }
  const resolve = s.prReply === 'yes';
  const threads = addressedThreads(open, commits, p.head).map((x) => ({ ...x, body: addressedReply(f, x, resolve) }));
  const answered = yield { type: 'answer-addressed', key: t.key, pr: p.pr, head: p.head, threads, resolve };
  return answered ? { ...t, fix: { ...f, answered: [...(f.answered ?? []), ...answered] } } : t;
}

// A PR the reviewer check holds. The hold is for a review that is missing or stale, so a review at the
// head that is not clean, a §4 Gate reviewer's (`gate` on the read) or else desk's own, still goes to a
// review fix, or to the person for the gaps only they settle; the hold lifts only where one goes.
// Where the check fails only because the gate counts another account (kind `mismatch`), desk still
// posts its verdicts and the merge driver counts them though the gate does not, so a head the driver
// would hold for want of a clean verdict gets its review try now, while the gate is red. Nothing else
// goes to it: red checks and threads wait.
function* heldTry(t, p, s) {
  const reads = yield { type: 'reads', key: t.key, dirty: false, dirtyFiles: null };
  const fb = yield { type: 'feedback', key: t.key, pr: p.pr, gate: true };
  const atHead = !!fb && fb.head === p.head;
  const review = atHead ? fb.gateReview ?? fb.review : null;
  const findings = function* (f, r) {
    const gate = r === f.gateReview, gates = quotable(t, p, s, f);
    return quoteVerdicts((yield* findingsFix(t, p, s, { ...f, review: r }, reads, gate, gate || gates.some((x) => x.own))) ?? reviewLeft(t, p, s, r, reads, gate), gates, reads.accepted, placesOn(s));
  };
  // The verdict the red gate reads goes the way it does on a PR the check does not hold: its P2s and
  // deferrals too, so its try quotes all of it.
  const theirs = atHead ? (yield* gateVerdictCall(t, p, s, fb, reads)).call : null;
  const worked = theirs ?? (review ? yield* findings(fb, review) : null);
  // The hold is recorded, and listed, only where nothing goes to the PR's findings.
  yield { type: 'gate-hold', key: t.key, on: !worked };
  if (!atHead) return;
  let c = worked;
  if (!worked && !review && s.reviewer?.kind === 'mismatch') {
    const moves = reads.moves();
    const { carry, scope, baseMerge } = moves;
    const r = driverReviewTry(t, p, { atHead: () => reads.atHead(fb.payload, carry, scope), stateChecks: s.stateChecks, base: s.base, baseMerge, mergeOnly: mergeOnlyOf({ ...fb, review }, reads, moves), seatWait: reads.seatWait });
    c = r?.call === 'requeue' ? r : null;
  }
  // A review at the head the live read finds is worked as one the kept read held is, and lifts the hold.
  if (c) c = yield* liveReviewHold(t, p, c, s, reads, function* (live) {
    const w = live.review ? yield* findings(live, live.review) : null;
    if (w) yield { type: 'gate-hold', key: t.key, on: false };
    return w;
  });
  if (c?.call === 'requeue') c = withBeside(c, besideReview(t, p, s.outage ? { ...reads.ctx, outage: s.outage } : reads.ctx));
  if (c?.call === 'wait') yield out(`fix tries: PR #${p.pr} (${t.key}) is out of draft: ${c.why}`);
  else if (c) yield { type: 'apply', key: t.key, pr: p.pr, head: p.head, call: c };
}
// A review try (kind rereview) for a ready PR, read off a kept copy of its reviews by every route that
// picks one (gateTry, verdictTry, driverReviewTry, heldTry), goes out only once the PR's reviews are read
// live: a verdict posted at the head since the copy was kept (a cloud session's, or another pass's worker's)
// settles the head, so no try goes there. Any verdict at the head counts, clean (readThreads' `verdict`)
// or not (its `review`).
// Sending no try is not enough to settle it: gateTry's stale line and verdictTry's red check pick the try
// from the PR's checks alone, so they would pick it again on every pass while the check is red, and the PR
// would wait for ever with nothing put to the person. So the verdict is recorded at the head
// (reads.posted, as atHead records one where the driver waits on it). With it on the ticket, reviewTry
// answers the next pass that no review runs there again and that what still holds the PR is the person's,
// while a route that only wanted a verdict finds it and sends nothing. A review that is not clean goes
// its own way in this pass, off the live read (`findings(fb)`: a findings fix, or the person's step),
// since the try picked in its place kept it from that route.
// Only a read that failed or a head that moved waits with nothing recorded: neither has a verdict to settle.
// Where a red review gate reads another account's verdict at the head, that verdict answers in place of the
// try (gateVerdictCall), after desk's own unclean review there; a try the merge driver's own hold owes
// (`held`, `owed`) still goes, and so does one feedbackCall sent ahead of what only a person settles in
// that verdict (`c.ahead`).
// -> c, a wait, gateVerdictCall's call, or what `findings` answers.
function* liveReviewHold(t, p, c, s, reads, findings, settled = []) {
  if (c?.call !== 'requeue' || c.fix?.kind !== 'rereview') return c;
  const fb = yield { type: 'feedback', key: t.key, pr: p.pr, fresh: true };
  if (!fb) return { call: 'wait', why: 'its reviews could not be read live before a review try; the next pass tries again' };
  if (fb.head !== p.head) return { call: 'wait', why: `its head moved to ${String(fb.head ?? '').slice(0, 12) || '(unread)'} since it was read; the next pass reads that head` };
  // A try for a review that ran with no Codex seat goes to a head that has one posted: it is dropped only
  // where the live read has another, which the next pass takes.
  if (c.fix.seat) {
    const { carry, scope } = reads.moves();
    const now = reads.verdict(fb.payload, carry, scope);
    return now?.seat ? c : { call: 'wait', why: `the review at its head ${String(p.head).slice(0, 12)} changed since it was read, so no review try goes out; the next pass reads it` };
  }
  const posted = !!(fb.verdict || fb.review);
  if (posted) reads.posted(fb.payload);
  // A relist try may be for a review a gate counts (countedCall) that is not desk's latest at the head, so
  // it is picked again off the live read though that latest verdict is clean.
  const rf = posted && (fb.review || c.fix.relist) ? yield* findings(fb) : null;
  // Never a review try from the live read's own route: the head has its verdict. A relist try, for a
  // verdict whose review desk cannot read in full, still goes.
  if (rf && (rf.fix?.kind !== 'rereview' || rf.fix.relist)) return rf;
  const theirs = c.fix.relist || c.fix.held || c.fix.owed ? null : yield* openVerdictCall(t, p, s, fb, reads, settled);
  const instead = theirs?.call ?? theirs?.passed;
  if (instead && (instead.call === 'requeue' || !c.ahead)) {
    if (instead.call === 'stuck' && theirs.wait) yield externalWait(t, p, theirs.wait);
    return instead;
  }
  if (!posted) return c;
  return { call: 'wait', why: `a review verdict is posted at its head ${String(p.head).slice(0, 12)}, read live, so no review try goes out: that head is recorded as reviewed, and a check still red on it at the next pass goes to needs-you` };
}
// Whether merges from the base alone moved a ready PR's head since its last clean verdict,
// read once and only when asked: no unclean review at the head (fb.review), a clean verdict for an older
// head that does not hold here (`cleanAt`), and no commit of the PR's own since it (undraft.mjs mergedOnly).
// The verdict is read with reads.verdict, not atHead, so the answer stands where nothing waits on a verdict
// for a merge (no §4 Local review command, or no merge grant) and only a red verdict state check holds it.
function mergeOnlyOf(fb, reads, { carry, scope, mergedOnly }) {
  let got;
  return () => (got ??= (() => {
    if (fb.review) return false;
    const v = reads.verdict?.(fb.payload, carry, scope);
    return !!(v && !v.clean && !v.settle && !v.person && v.cleanAt && mergedOnly?.(v.cleanAt));
  })());
}
// The review fix a ready PR's review at its head that is not clean gets (reviewFix), marked ready, with
// the disputes its last try made on findings the review still lists ruled on (judgeDisputes). `gate`
// marks a §4 Gate reviewer's review.
// `allP2`: the review is one a gate blocks on for its P2s too, so they go beside its P0s and P1s.
function* findingsFix(t, p, s, fb, reads, gate = false, allP2 = false) {
  // Read once: reviewFix may run twice when a judge upholds a dispute (judgeDisputes' refix).
  let read;
  const comments = () => (read ??= { got: reads.comments(fb.review.id) }).got;
  // Who posted another account's review, for a brief that sends its worker to read it.
  const by = gate ? reviewsOf(t, p, s, fb).reviews.find((r) => r.id === fb.review.id)?.author?.login ?? null : null;
  const fixFor = (tk) => reviewFix(tk, { pr: p.pr, head: p.head, verdict: fb.review.verdict, body: fb.review.body, comments, by }, { judgement: s.judgement, workerMay: s.workerMay, gapPlaces: s.gapPlaces, outside: reads.outside, title: reads.title, settled: reads.settled, accepted: reads.accepted, relist: !gate, allP2 });
  const rf = yield* judgeDisputes(t, fixFor(t), { pr: p.pr, head: p.head, body: fb.review.body, gate, dry: s.dry, refix: fixFor });
  return rf?.call === 'requeue' ? { ...rf, fix: { ...rf.fix, ready: true } } : rf;
}
// The person's step for a ready PR's review `r` with no fix try to send: its gaps only they settle, what
// desk still cannot read after its relist try, or both in one. `outside`: another account's review, which
// desk never posts again, so a relist try at the head was not for it.
const reviewLeft = (t, p, s, r, reads, outside = false) => withUnread(outside ? null : unreadableCall(t, { ...r, head: p.head, comments: () => reads.comments(r.id) }),
  personGapsCall(r, { judgement: s.judgement, workerMay: s.workerMay, settled: reads.settled }));
const unfetched = (r, reads) => unfetchedCall({ ...r, comments: () => reads.comments(r.id) });

// The reviews of PR `p` and whose verdicts count, as counted-gate.mjs reads them.
function reviewsOf(t, p, s, fb) {
  const reviews = fb.payload?.data?.repository?.pullRequest?.reviews?.nodes ?? [];
  return { head: p.head, reviews, handle: verdictHandle(t, p.pr, s.handle, reviews), reviewers: s.gateReviewers ?? null, carried: fb.carried ?? null };
}
// What a red approval gate whose error line counts findings or gaps (counted-gate.mjs countedGate) sends: the
// review it counts, whoever posted it (`review`), takes the route desk's own does. `call` is null where no review
// of the head gives a call, and `left` what the person is told where no other route takes the PR either.
function* countedCall(t, p, s, fb, reads) {
  const gate = countedGate(p, { ...s.gate, stateChecks: s.stateChecks });
  if (!gate) return { call: null, left: null, review: null };
  const of = reviewsOf(t, p, s, fb);
  const review = countedReview(gate.counts, of.reviews, of);
  const call = yield* gateReviewCall(t, p, s, fb, reads, of, { ...gate, counted: true }, review);
  if (!review) return { call, left: countedStuck(gate, null), review };
  // A review quoted in a try already is the person's only once no other route has a try either.
  if (call?.call === 'stuck' && call.feedback) return { call: null, left: call, review };
  return { call, left: unfetched(review, reads) ?? countedStuck(gate, review, gapsArePersons(s)), review };
}
// The call for `review` (null for none), which the red gate `gate` reads, whoever posted it: otherAccount's,
// else the route desk's own review takes, else a try quoting its body, or null. `of`: reviewsOf's.
function* gateReviewCall(t, p, s, fb, reads, of, gate, review) {
  const other = otherAccount(t, { gate, review, ...of });
  if (other || !review) return other;
  const outside = !loginIn(review.login, of.handle);
  const fix = yield* findingsFix(t, p, s, { ...fb, review }, reads, outside, true);
  const left = fix ? null : reviewLeft(t, p, s, review, reads, outside);
  const said = fix || (left && !leavesWork(review)) ? null : bodyFix(t, p, s, reads, gate, review, !outside);
  const call = fix ?? (said?.call === 'requeue' ? said : left ?? said);
  return quoteVerdicts(outside ? outsideGaps(call, gate, review) : call, [{ name: gate.name, review, own: !outside }], reads.accepted, placesOn(s));
}
// Whether a review's verdict leaves more than requirement gaps: a finding or a deferral.
const leavesWork = ({ verdict: v }) => ['p0', 'p1', 'p2', 'deferred'].some((k) => Number(v?.[k]) > 0);
// The try for what `review` leaves that reviewFix read nothing to send for (a deferral, or a finding or gap in
// a form desk cannot parse): its body quoted whole, on any red review gate and whoever posted it. null where
// the body has no words for a worker, which stays the person's; where its inline comments were not given; and
// for gaps alone where they are the person's (gapsArePersons).
function bodyFix(t, p, s, reads, gate, review, own) {
  const personGaps = gapsArePersons(s);
  if (!workableWords(review.body) || unfetched(review, reads) || (personGaps && !leavesWork(review))) return null;
  return reviewerFeedback(t, { pr: p.pr, head: p.head, check: gate.name, review, own, places: placesOn(s), personGaps });
}
// Without §3 autopilot-judgement every requirement gap is the person's, on any review gate and whoever posted
// the verdict.
const gapsArePersons = (s) => s.judgement !== 'yes';
// What the verdicts the red review gates read at the head give them (counted-gate.mjs reviewerVerdicts), read
// off `fb`: { call, passed, reviews }. `reviews`: every one that leaves something open. `call`: a fix try for
// the first of them a worker can take, quoting them all, else the person's step for the first that has one.
// `passed`: the stuck call where every such gate's verdict is another account's and clean. Each else null. A
// verdict with nothing for a worker to read is the person's; on a gate that counts it, countedCall puts it to
// them, but for gaps that are the person's. `skip`: the ids of reviews a caller asked about already, so
// that no judge rules twice on one.
function* gateVerdictCall(t, p, s, fb, reads, skip = []) {
  const of = reviewsOf(t, p, s, fb);
  const { opens, passed } = reviewerVerdicts(p, { ...s.gate, stateChecks: s.stateChecks }, of);
  const asked = new Set(skip);
  let call = null;
  for (const x of opens) {
    if (asked.has(x.review.id)) continue;
    asked.add(x.review.id);
    const personGaps = gapsArePersons(s) && !leavesWork(x.review);
    const c = (yield* gateReviewCall(t, p, s, fb, reads, of, x, x.review)) ?? unfetched(x.review, reads)
      ?? (x.counted && !personGaps ? null : countedStuck(x, x.review, personGaps));
    if (c?.call === 'requeue') { call = c; break; }
    call ??= c;
  }
  return { call: quoteVerdicts(call, quotable(t, p, s, fb), reads.accepted, placesOn(s)), passed, reviews: opens.map((x) => x.review) };
}
// counted-gate.mjs openVerdicts of PR `p`, read off `fb`.
export const quotable = (t, p, s, fb) => openVerdicts(p, { ...s.gate, stateChecks: s.stateChecks }, reviewsOf(t, p, s, fb), { clean: s.clean ?? null, external: (login) => externalReview(fb.payload, login) });

// A ready PR's review, read as the merge driver reads it (review-threads.mjs): a desk-review at its
// head that is not clean goes to a review fix (reviewFix), and, where §3 merge-feedback-first holds
// the merge for them, threads left unresolved or changes requested to a feedback fix (feedbackFix).
// `settled`: the threads fixTry replied on and resolved this pass, which the next try does not quote.
// `live`: the PR's review read live already (liveReviewHold), decided on in place of the kept read.
// Whichever route a fix try comes from, it quotes the verdict of every red review gate whole (quoteVerdicts).
function* feedbackCall(t, p, s, waived, reads, settled = [], live = null) {
  if (p.state !== 'OPEN' || p.isDraft !== false || !p.head) return null;
  const n = p.pr;
  const fb = live ?? (yield { type: 'feedback', key: t.key, pr: n });
  if (!fb) { yield out(`fix tries: PR #${n} (${t.key}): its review threads could not be read; the next pass tries again`); return null; }
  if (fb.head !== p.head) return null;
  const gates = quotable(t, p, s, fb);
  return quoteVerdicts(yield* feedbackRoute(t, p, s, fb, gates, waived, reads, settled), gates, reads.accepted, placesOn(s));
}
// What externalTry answers for the red checks an outside reviewer's review clears, off `fb`: { ext, seen }. `ext`:
// undefined with none, null while one is not read yet, or its call. `seen`: each such reviewer's reviews, by login.
function externalRead(t, p, s, fb, reads, settled = []) {
  const seen = new Map();
  const external = (login) => { if (!seen.has(login)) seen.set(login, externalReview(fb.payload, login)); return seen.get(login); };
  // mergedOnly: git is read only for a review carried forward with a reply after it (carriedAnswered).
  const ext = externalTry(t, p, { ...s.gate, stateChecks: s.stateChecks, external, clean: s.clean ?? null, gapPlaces: placesOn(s), personGaps: gapsArePersons(s), resolvedNow: settled, mergedOnly: (from) => !!reads.moves().mergedOnly?.(from) });
  return { ext, seen };
}
// externalRead's `ext`, each read of that reviewer reported (external-seen), so the pass can tell it has stopped
// reviewing across the repo from one PR waiting on it (gate-reviewer.mjs).
function* externalCall(t, p, s, fb, reads, settled = []) {
  const { ext, seen } = externalRead(t, p, s, fb, reads, settled);
  for (const [login, r] of seen) yield { type: 'external-seen', key: t.key, pr: p.pr, head: p.head, login, reviewedAtHead: !!r?.reviewed && r.head === p.head, last: r?.last ?? null };
  return ext;
}
// gateVerdictCall's answer with an outside reviewer's red checks read too, for a caller off feedbackCall's route:
// a try either has goes, quoting every open verdict. `wait`: the wait on an outside reviewer that stands beside
// the answer, which never replaces the caller's own call.
function* openVerdictCall(t, p, s, fb, reads, settled = []) {
  const ext = yield* externalCall(t, p, s, fb, reads, settled);
  if (ext?.call === 'requeue') return { call: quoteVerdicts(ext, quotable(t, p, s, fb), reads.accepted, placesOn(s)), passed: null, wait: null };
  return { ...(yield* gateVerdictCall(t, p, s, fb, reads)), wait: ext?.call === 'wait' ? ext : null };
}
// The same for a draft (pass/undraft.mjs), off `fb`, its reviews: the try for the verdicts its red review gates
// read, quoting them all and worded for a draft, else what they leave the person, or null. It waits on no outside
// reviewer, who may review no draft. `skip`: gateVerdictCall's.
export function* draftVerdictCall(t, p, s, fb, reads, skip = []) {
  const { ext } = externalRead(t, p, s, fb, reads);
  const c = ext?.call === 'requeue' ? quoteVerdicts(ext, quotable(t, p, s, fb), reads.accepted, placesOn(s))
    : (yield* gateVerdictCall(t, p, s, fb, reads, skip)).call ?? (ext?.call === 'stuck' ? ext : null);
  if (c?.call !== 'requeue') return c;
  const { ready: _, ...fix } = c.fix;
  return { ...c, fix: fix.kind === 'feedback' ? { ...fix, draft: true } : fix };
}
// The report of `c`, PR `p`'s wait on an outside reviewer (externalTry).
const externalWait = (t, p, c) => ({ type: 'external-wait', key: t.key, pr: p.pr, head: p.head, login: c.login, line: `fix tries: PR #${p.pr} (${t.key}) is out of draft: ${c.why}` });
// The route feedbackCall picks off `fb`. `gates`: quotable's.
function* feedbackRoute(t, p, s, fb, gates, waived, reads, settled) {
  const n = p.pr;
  // A red check reading an outside reviewer's review goes ahead of desk's own review and feedback
  // routes: it waits for that reviewer at the head, then sends their findings (externalTry).
  const external = (login) => externalReview(fb.payload, login);
  const ext = yield* externalCall(t, p, s, fb, reads, settled);
  if (ext === null || ext?.call === 'requeue') return ext;
  // A gate that waits on its reviewer, or is the person's, holds back no try for the verdict another red gate
  // reads. `or` gives that try in place of `c`, where there is one. `asked`: the reviews `c` was made from.
  const or = function* (c, asked = []) {
    if (c.call !== 'stuck') return c;
    const other = (yield* gateVerdictCall(t, p, s, fb, reads, asked)).call;
    return other?.call === 'requeue' ? other : c;
  };
  if (ext?.call === 'wait') {
    const other = (yield* gateVerdictCall(t, p, s, fb, reads)).call;
    // What the other verdict leaves the person is said now, and the wait reported beside it.
    if (other?.call === 'stuck') yield externalWait(t, p, ext);
    return other ?? ext;
  }
  if (ext) return yield* or(ext);
  // Ahead of a late post's fix try, which takes P0s and P1s alone: one worker gets all the gate counts.
  const counted = yield* countedCall(t, p, s, fb, reads);
  if (counted.call) return yield* or(counted.call, counted.review ? [counted.review.id] : []);
  if (fb.review) {
    // Its P2s go too where a red review gate reads it.
    const rf = yield* findingsFix(t, p, s, fb, reads, false, gates.some((x) => x.own));
    if (rf) return yield* or(rf, [fb.review.id]);
  }
  // Ahead of a late post's try too, and of the open threads': each would quote only part of that verdict.
  // What only a person settles in it (`held`) waits for those routes, which a worker can still take.
  const theirs = yield* gateVerdictCall(t, p, s, fb, reads);
  if (theirs.call?.call === 'requeue') return theirs.call;
  const held = theirs.call;
  // A P0 or P1 another reviewer posted after desk's clean verdict at the head (fb.late) goes to a fix try
  // with each finding quoted, which holds the merge until it is done and its new head reviewed. Not the
  // held verdict's own: that call is already made, its tries spent or its comments unread.
  const late = lateFix(t, { pr: n, head: p.head, posts: held ? (fb.late ?? []).filter((x) => !theirs.reviews.some((r) => r.id === x.id)) : fb.late });
  if (late) return late;
  const moves = reads.moves();
  const { carry, scope, baseMerge } = moves;
  const atHead = () => reads.atHead(fb.payload, carry, scope);
  const mergeOnly = mergeOnlyOf(fb, reads, moves);
  // A red verdict state check with no unclean review at the head to fix: a review worker posts one. So
  // does a green PR the driver would hold for want of a clean verdict, where a driver may merge.
  // verdict: the verdict at the head whatever waits on it, for a review gate that never reported there.
  const review = () => verdictTry(t, p, { ...s.gate, stateChecks: s.stateChecks, settled: !!fb.review, resolvedNow: settled, atHead, verdict: () => reads.verdict?.(fb.payload, carry, scope) ?? null, external, clean: s.clean ?? null, waived, base: s.base, baseMerge, mergeOnly, seatWait: reads.seatWait });
  const feedback = s.feedbackFirst && (fb.left.length || fb.decision === 'CHANGES_REQUESTED');
  // A review try the open threads wait on, marked so liveReviewHold does not put `held` in its place.
  const ahead = (rv) => (held ? { ...rv, ahead: true } : rv);
  // A head that merges from the base alone moved since its last clean verdict owes a review
  // of the head first: the threads the stale verdict leaves open are the ones it settled, so they go to
  // no fix try, whose tries may be spent, and the review try is free of them. Only where that review try
  // goes: where nothing waits on a verdict (no red verdict check, no driver's hold), the threads keep
  // their feedback route as before.
  if (feedback && mergeOnly()) {
    const rv = review();
    if (rv?.call === 'requeue') return ahead(rv);
  }
  // A head a fix try pushed CI-first (atHead `owed`) with no clean verdict gets its review try before the
  // feedback route: desk's own threads from the earlier review are settled only by a verdict at this head
  // (readThreads), so a feedback wait or try first would wait on a review nothing sends.
  if (feedback && !externalPassed(p.checks, s.stateChecks)) {
    const at = atHead();
    if (at?.owed && !at.clean) {
      const rv = review();
      // The threads the last try answered (answeredOpen reads them from the current try) go with the review
      // try, so once it is done they still wait on their reviewer rather than going to a feedback try.
      if (rv?.call === 'requeue') return ahead(t.fix?.answered?.length ? { ...rv, fix: { ...rv.fix, answered: t.fix.answered } } : rv);
    }
  }
  // A thread a fix try's commit answered (answerAddressed), with nothing newer on it, waits on its
  // reviewer's re-review at the head: no try is spent on it, and it is no stuck reason. Only once every
  // thread left is so answered does the PR wait; any other goes to its feedback try as before.
  const answered = feedback ? answeredOpen(t, fb.left) : [];
  const open = fb.left.filter((x) => !settled.includes(x.id) && !answered.some((a) => a.id === x.id));
  if (answered.length && !open.length) {
    if (held) return held;
    const who = [...new Set(answered.map((x) => x.by).filter(Boolean))];
    return { call: 'wait', answered: true, why: `${answered.length === 1 ? 'its open thread' : `its ${answered.length} open threads`} (${answered.map((x) => x.text).join('; ')}) ${answered.length === 1 ? 'was' : 'were'} answered by fix try ${t.fix.try}'s commit, so it waits on ${who.length ? who.join(' and ') : 'the reviewer'}'s re-review at ${String(p.head).slice(0, 12)}` };
  }
  // Changes requested with no thread to quote is no try's beside `held`: it would quote nothing.
  const ff = feedback && (open.length || !held) ? feedbackFix(t, { pr: n, head: p.head, decision: fb.decision, threads: open }) : null;
  if (ff && ff.call !== 'stuck') return ff;
  // No route has a try left: `held` goes first, and once it is settled what the feedback is stuck on is said.
  if (held) return held;
  // A stuck feedback route on a head a fix try pushed CI-first still holds the merge for that head's review
  // where no clean verdict is at it (`review_owed`, read by the pass's sentNow): resolving the threads, or the
  // reviewer clearing their request, would leave the head unreviewed. With a clean verdict there, it does not,
  // nor where an outside reviewer's state check passed at the head: the merge driver takes that as its review.
  if (ff) {
    if (externalPassed(p.checks, s.stateChecks)) return ff;
    const at = atHead();
    return at?.owed && !at.clean ? { ...ff, review_owed: true } : ff;
  }
  // What only the person can settle waits on their call, whatever the checks or the merge grant say.
  const left = fb.review ? reviewLeft(t, p, s, fb.review, reads) ?? unfetched(fb.review, reads) : null;
  if (left) return left;
  return review() ?? counted.left;
}
