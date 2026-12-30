// The undraft step, with the reads and writes its decisions ask for. The decisions are pass/undraft.mjs:
// the migration renames, then each done ticket's draft PR under Stage 7's own rules (undraft.mjs), then a
// person's own undraft releasing their hold. Before them the fix tries are given back, the base red holds
// released and a platform outage read (pass/fix-tries.mjs). The effects of the actions they yield are in
// pass/undraft-run.mjs. Each function takes the pass context (pass/ctx.mjs) first and reads the pass's
// state from it at the call.
import { setupOnly } from '../base-red.mjs';
import { buildRecord } from '../check-build.mjs';
import { seatWait } from '../codex-login.mjs';
import { onUnlessOff } from '../config-schema.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';
import {
  evidenceRecord,
  missingShots,
  ticketShotDir,
  ticketShots,
} from '../evidence.mjs';
import { releasedHold } from '../failure-class.mjs';
import { recordCarry } from '../findings.mjs';
import {
  OUTAGE_HOLD_FILE,
  awaitsAcceptance,
  baseSpells,
  draftHasGaps,
  failedSteps,
  hostSpells,
  staleChecks,
} from '../fix-tries.mjs';
import * as GR from '../gate-reviewer.mjs';
import {
  draftSkips,
  runnerFault,
  runsOnReady,
} from '../gate.mjs';
import { childRenames } from '../migration-renames.mjs';
import { runsAfter } from '../offline-runners.mjs';
import {
  evidenceHold,
  uploadHold,
} from '../preview-db.mjs';
import { logTaken } from '../standing.mjs';
import {
  REDRAFT_JQ,
  mergedOnly,
  movedByBase,
  ownCommitsOnly,
  personHold,
  reviewCarries,
  reviewScope,
  withQueuedNote,
} from '../undraft.mjs';
import * as UQ from '../upload-queue.mjs';
import {
  applyFix,
  conflictFiles,
  scopeOutside,
  triageTitle,
} from './fix-tries-run.mjs';
import {
  decideBaseRelease,
  decideOutage,
  decideRefunds,
} from './fix-tries.mjs';
import {
  settleUploadFaults,
  uploadShots,
} from './liveness.mjs';
import { runSteps } from './run-phase.mjs';
import {
  mergeExtra,
  reviewerGated,
} from './shared.mjs';
import {
  checkRunnerWait,
  formatOnMerge,
  markGateHold,
  outageRerunRun,
  readOutageHold,
  rerunBuilt,
  rerunHandlers,
  reviewComments,
  settleEvidenceFailures,
  startCheckBuild,
  startEvidence,
  stepCause,
  updateBranch,
} from './undraft-run.mjs';
import {
  decideRelease,
  decideRenames,
  decideUndraft,
} from './undraft.mjs';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// What git says about a PR's head and the base, for a head of the ticket's branch: whether a verdict for
// an older head still holds at it (carry), and whether a merge from the base last moved it (baseMerge):
// such a head, since the last try's, gets its own review try, outside the fix tries. With the
// review-reuse lever on, a verdict holds only while the files its review rests on are unchanged
// (restsOnCarries), after a rebase or any base merge; off, across clean base merges and empty commits alone. On, a clean
// verdict that does not hold is narrowed to what the base moved under it where it can be (scope:
// reviewScope), so the head's review try reads only that.
// The lever is read per ticket (leverFor). Fetched once for this head however many of these ask.
export function baseMoves(ctx, t, head) {
  const reviewReuse = ctx.leverFor('review-reuse', t);
  const base = `origin/${ctx.DEFAULT_BRANCH}`;
  let got;
  const fetched = () => (got ??= !!t.branch && git(ctx, ['fetch', '-q', 'origin', ctx.DEFAULT_BRANCH, t.branch]).ok);
  const at = { head, base, git: (args) => git(ctx, args) };
  return {
    carry: (sha, body) => fetched() && reviewCarries({ reuse: reviewReuse, from: sha, body, ...at }),
    scope: (sha, body) => reviewReuse && fetched() && reviewScope({ reuse: reviewReuse, from: sha, body, ...at }),
    baseMerge: (from) => fetched() && movedByBase({ from, ...at }),
    // Whether merges from the base alone moved the head since `from`, with no commit of its own.
    mergedOnly: (from) => fetched() && mergedOnly({ from, ...at }),
    // Whether the PR's own commits alone moved the head since `from`, with no merge.
    ownOnly: (from) => fetched() && ownCommitsOnly({ from, ...at }),
    // The base's name when it has commits the head lacks; null when the head has them or git cannot say.
    behind: () => {
      if (!fetched()) return null;
      const r = git(ctx, ['rev-list', '--count', `${head}..${base}`]);
      return r.ok && Number(r.out) > 0 ? ctx.DEFAULT_BRANCH : null;
    },
  };
}
// A failing reviewer check (health.mjs: the account desk posts verdicts from is not one §4 Gate
// reviewers counts, or cannot be read) holds every PR red only on a §4 State check of kind verdict,
// with nothing pending: a review or fix try there posts a verdict the gate does not count. The PR
// records the hold as gate_hold, which needs-you lists once for the repo; build workers still start.
export const gatedByReviewer = (ctx, s) => reviewerGated(s, { reviewer: ctx.health.reviewer, gate: ctx.gateLists(), stateChecks: ctx.stateRow.checks });
// The rows the fix tries read: one that does not parse makes none this pass.
export const fixRowErrors = (ctx) => [[`§4 Checks workers can't fix`, ctx.operatorRow, '`<check>: <what fixes it>`'], ['§4 Pre-merge steps', ctx.preMergeRow, '`<check>: <what fixes it>`'], ['§4 State checks', ctx.stateRow, '`<check>` or `<check>: verdict|approval`']]
  .filter(([, r]) => r.errors.length).map(([row, r, want]) => `${row} does not parse: ${r.errors.join(', ')} (want ${want})`);
// The steps a red check's run failed at (fix-tries.mjs failedSteps), read once per run; null when gh cannot read them.
const runJobs = (ctx, id) => ctx.cached(`jobs:${id}`, () => { const r = ctx.shOut('gh', ['run', 'view', String(id), '--repo', ctx.GH_REPO, '--json', 'jobs']); return r.ok ? JSON.parse(r.out) : null; });
const checkSteps = (ctx, f) => { try { return failedSteps(runJobs(ctx, f.runId), f.name); } catch { return null; } };
// A run's status, start and jobs, for a draft's check stuck pending (undraft.mjs stuckCall); null when unread.
export const runOf = (ctx, id) => ctx.cached(`run:${id}`, () => { const r = ctx.shOut('gh', ['run', 'view', String(id), '--repo', ctx.GH_REPO, '--json', 'status,startedAt,jobs']); try { return r.ok ? JSON.parse(r.out) : null; } catch { return null; } });
// Why the runner killed or lost a red check rather than its code (gate.mjs runnerFault), from its job's
// annotations and steps; null when either cannot be read.
export const faultOf = (ctx, f) => {
  if (!f.runId) return null;
  try {
    return ctx.cached(`fault:${f.runId}:${f.name}`, () => {
      const job = (runJobs(ctx, f.runId)?.jobs ?? []).find((j) => j?.name === f.name);
      return job?.databaseId ? runnerFault(ctx.jobAnnotations(ctx.GH_REPO, job.databaseId), job) : null;
    });
  } catch { return null; }
};
// What a person clears, as the fix tries split a red PR's checks (fix-tries.mjs splitFailing).
export const clearsRows = (ctx) => ({
  operator: ctx.operatorRow.checks, builds: ctx.buildRow.checks, premerge: ctx.preMergeRow.checks, steps: (f) => checkSteps(ctx, f),
  setup: (f) => { try { return setupOnly(runJobs(ctx, f.runId), f.name); } catch { return []; } },
});
export const baseReads = (ctx, head) => (head ? { baseRead: ctx.baseReader.forHead(head), refreshBase: ctx.E.permission('pr-update-branch') === 'yes', formatBase: formatOnMerge(ctx.E) } : {});
// Whether a person put a draft back: { hold, redrafts } as personHold gives it, with the events it read, or { unread } with why the PR's events could not say.
// `marked` is since when this machine's workers post marked as workers, which redraftAsk reads a reason by.
export const draftHold = (ctx, t, n) => {
  const ev = ctx.shOut('gh', ['api', '--paginate', `repos/${ctx.GH_REPO}/issues/${n}/events?per_page=100`, '--jq', REDRAFT_JQ]);
  if (!ev.ok) return { unread: ev.out.split('\n').pop() };
  const redrafts = ev.out.split('\n').filter(Boolean).map((l) => { const [at, by] = l.split('\t'); return { at, by }; });
  return { hold: personHold(t, n, redrafts), redrafts, marked: ctx.POSTS_MARKED_SINCE };
};
const git = (ctx, args) => ctx.shOut('git', ['-C', ctx.main, ...args]);
// The handlers of the renames and the undraft step; an undraft error goes on `undraftErrors`.
export const UNDRAFT_HANDLERS = (ctx, undraftErrors) => ({
  ...ctx.OUT_HANDLERS,
  fetch: (a) => git(ctx, ['fetch', '-q', 'origin', ctx.DEFAULT_BRANCH, a.branch]).ok,
  'child-renames': (a) => childRenames({ head: a.head, base: `origin/${ctx.DEFAULT_BRANCH}`, git: (args) => git(ctx, args) }),
  events: (a) => ctx.UNREADS.next(a, (unread) => { const ev = draftHold(ctx, a.t, a.pr); if (ev.unread != null) unread(ev.unread); return ev; }),
  'apply-fix': (a) => applyFix(ctx, a.t, a.pr, a.head, a.fix, { status: readyOrDraft(ctx).find((e) => e.t.key === a.key)?.s ?? null, undraft: a.undraft ?? null }),
  judge: ctx.judgeDispute,
  take: (a) => { const list = a.list === 'drafts' ? ctx.drafts : ctx.undrafted; list.splice(list.indexOf(a.entry), 1); },
  'pr-view': (a) => (a.fresh ? ctx.UNREADS.next(a, (unread) => ctx.facts.liveReviews(a.pr, unread)) : ctx.facts.draft(a.pr, ctx.PR_TICK, (why) => ctx.UNREADS.note(a, why), { live: a.live === true })),
  'gate-hold': (a) => markGateHold(ctx, a.t, a.s, a.on),
  'pr-files': (a) => ctx.prFiles(a.pr, a.head),
  'conflict-files': (a) => conflictFiles(ctx, a.branch), 'base-at': (a) => ctx.baseReader.baseAtOf(a.head),
  'first-pr': (a) => { try { return { state: ctx.clearsRead.pr(a.pr, a.repo).state }; } catch (e) { return { error: String(e?.message ?? e).trim() }; } },
  upload: (a) => uploadShots(ctx, a.t, a.pr, a.dir),
  ...rerunHandlers(ctx),
  build: (a) => startCheckBuild(ctx, a.t, a.pr, a.head, a.c, a.rec),
  rebuilt: (a) => rerunBuilt(ctx, a.t, a.pr, a.head, a.c, a.rec),
  evidence: (a) => startEvidence(ctx, a.t, a.pr, a.head, a.c, a.rec),
  ready: ctx.readyPr,
  // The update is a new head, so a new preview build: it takes the branch's preview-build unit first.
  'update-branch': (a) => updateBranch(ctx, a.t, a.pr, a.branch, a.head),
  comment: (a) => ctx.shOut('gh', ['pr', 'comment', String(a.pr), '--repo', ctx.GH_REPO, '--body', a.body]),
  'body-note': (a) => {
    const { E } = ctx;
    if (E.permission('pr-edit') !== 'yes') return { ok: false, denied: true, out: `config §3 ${E.permissionKey('pr-edit')} is "${E.permission('pr-edit')}"` };
    // Asked every pass while the draft waits: read live only where the note is not in it yet, to write it back.
    let body, why, next;
    for (const how of [{ proven: true }, { fresh: true }]) {
      ({ body, why } = ctx.UNREADS.next(a, (unread) => { const got = ctx.prBody(a.pr, how); if (got.body == null) unread(got.why); return got; }));
      if (body == null) return { ok: false, out: why };
      next = withQueuedNote(body, a.queued);
      if (next === body) return { ok: true, already: true };
    }
    return ctx.shOut('gh', ['pr', 'edit', String(a.pr), '--repo', ctx.GH_REPO, '--body-file', '-'], { input: next, stdio: ['pipe', 'pipe', 'pipe'] });
  },
  'verdict-read': (a) => {
    ctx.recordVerdict(a.key, a.pr, a.head, a.location, !!a.carried);
    if (a.location === 'cloud') ctx.enrollShadow(a.key, a.pr, a.head, a.reviews, a.handle ?? ctx.conflictHandle, a.base);
  },
  'record-carry': (a) => recordCarry(ctx.state, a.t.key, { head: a.head, from: a.from, reviews: a.reviews, handle: a.handle ?? ctx.conflictHandle }),
  carried: (a) => { try { mkdirSync(ctx.DRIVER_DIR, { recursive: true }); writeFileSync(join(ctx.DRIVER_DIR, `carried-${a.pr}-${a.head}`), ''); } catch { /* the driver says it once more */ } },
  note: (a) => {
    const notesFile = join(ctx.state, 'batch-notes.md');
    if (!existsSync(notesFile)) writeFileSync(notesFile, '# Batch notes\n\n');
    appendFileSync(notesFile, `${a.line}\n`);
  },
  'undraft-error': (a) => { undraftErrors.push(a.line); },
  'evidence-failures': (a) => settleEvidenceFailures(ctx, a.items),
});
// Every PR the PR reads left for this step and the fix tries, drafts first, as the lists stand now.
const readyOrDraft = (ctx) => [...ctx.drafts, ...ctx.undrafted];
// A deploy or preview platform failing for every PR at once is one outage for the batch
// (pass/fix-tries.mjs decideOutage): its hold is kept in OUTAGE_FILE from pass to pass, and the undraft
// and fix tries steps hold each PR it covers. Its reruns are `gh run rerun --failed`, under §3 ci-rerun
// and behind the preview-build lease, and not rerun.sh, whose two reruns per head the driver has spent
// by the time a hold reruns anything.
export const OUTAGE_FILE = (ctx) => join(ctx.state, OUTAGE_HOLD_FILE);
// A rerun the ci-rerun class took, listed under Taken for you where its standing row is yes (standing.mjs).
export function takenRerun(ctx, what, { pr = null, ticket = null } = {}) {
  try { logTaken(ctx.state, 'ci-rerun', ctx.E.standingAnswer('ci-rerun'), { what, pr, ticket }); } catch { /* the log never undoes the rerun */ }
}

// The spells the disk or /tmp was full, kept from pass to pass (fix-tries.mjs hostSpells), and the fix
// tries that failed in one, or while the base was red or an outside reviewer down, given back
// (pass/fix-tries.mjs decideRefunds) before the undraft and fix tries steps count them. The red base's
// spells are kept beside them (`base`), so a try that failed in one is given back once the base is green.
export function refundTries(ctx) {
  const { HOST_FULL_FILE, PASS_AT, DEFAULT_BRANCH } = ctx;
  const [hostSpellsNow, baseSpellsNow] = (() => {
    let was = {};
    try { was = JSON.parse(readFileSync(HOST_FULL_FILE, 'utf8')) ?? {}; } catch { /* none kept yet */ }
    const baseRed = ctx.queue().base_red;
    const red = baseRed?.since && (baseRed.branch ?? DEFAULT_BRANCH) === DEFAULT_BRANCH ? baseRed : null;
    const next = hostSpells(was.spells ?? [], ctx.HOST_FULL, PASS_AT);
    // The names whole from `checks`; a record written before it kept them only as the line's `check`.
    const base = baseSpells(was.base ?? [], red ? (Array.isArray(red.checks) ? red.checks : String(red.check ?? '').split(', ').filter(Boolean)) : null, PASS_AT, red?.since);
    if ((next !== was.spells || base !== was.base) && !ctx.dry) {
      try { writeJsonAtomic(HOST_FULL_FILE, { spells: next, base }); } catch (e) { ctx.out.push(`fix tries: the disk-full record could not be kept (${String(e?.message ?? e).split('\n')[0]})`); }
    }
    return [next, base];
  })();
  runSteps({
    name: 'refunds',
    snapshot: () => {
      const outages = (() => { try { return GR.readRecord(ctx.E.repoStateOf(ctx.state)).outages ?? []; } catch { return []; } })();
      return {
        prs: readyOrDraft(ctx), gate: ctx.gateLists(), now: Date.now(), at: PASS_AT, dry: ctx.dry,
        spells: [
          ...baseSpellsNow.map((b) => ({ cond: 'base red', from: b.from, to: b.to ?? null, checks: b.checks ?? [] })),
          ...outages.map((o) => ({ cond: 'reviewer outage', from: o.from, to: o.to ?? null, login: o.login })),
          ...hostSpellsNow.map((h) => ({ cond: 'disk full', from: h.from, to: h.to ?? null })),
        ],
      };
    },
    decide: decideRefunds,
    handlers: {
      ...ctx.OUT_HANDLERS,
      refund: (a) => {
        ctx.q('set', a.key, `fix_tries=${JSON.stringify(a.tries)}`);
        for (const e of readyOrDraft(ctx)) if (e.t.key === a.key) e.t.fix_tries = a.tries;
      },
    },
    report: ctx.report,
  });
}
export function releaseBaseRed(ctx) {
  runSteps({
    name: 'base red release',
    snapshot: () => ({ prs: readyOrDraft(ctx), dry: ctx.dry }),
    decide: decideBaseRelease,
    handlers: {
      ...ctx.OUT_HANDLERS,
      'base-release': (a) => releasedHold(readyOrDraft(ctx).find((e) => e.t.key === a.key).t.base_red, a.head, ctx.baseReader.forHead(a.head)),
      'base-red': (a) => {
        ctx.q('set', a.key, `base_red=${JSON.stringify(a.record)}`);
        for (const e of readyOrDraft(ctx)) if (e.t.key === a.key) e.t.base_red = a.record;
      },
    },
    report: ctx.report,
  });
}
export function readOutage(ctx) {
  const { E, DEFAULT_BRANCH } = ctx;
  runSteps({
    name: 'outage',
    snapshot: () => ({ prs: readyOrDraft(ctx), gate: ctx.gateLists(), stateChecks: ctx.stateRow.checks, was: readOutageHold(ctx), now: Date.now(), unread: ctx.UNREADS.unread, dry: ctx.dry, rowErrors: fixRowErrors(ctx), recorded: ctx.queue().platform_outage ?? null, base: DEFAULT_BRANCH, repoDefault: ctx.REPO_DEFAULT,
      baseRed: !!ctx.BASE_RED || (!ctx.BASE_GREEN_NOW && !!ctx.queue().base_red && (ctx.queue().base_red.branch ?? DEFAULT_BRANCH) === DEFAULT_BRANCH), rerunsMax: ctx.configOr('outage-reruns-max'), ciRerun: E.classPerm('ci-rerun'), ciRerunKey: E.classKey('ci-rerun'),
      staleOf: (t, p, names) => { const r = baseReads(ctx, p?.head); return r.refreshBase ? staleChecks(t, p.head, names, r.baseRead) : []; } }),
    decide: decideOutage,
    handlers: {
      ...ctx.OUT_HANDLERS,
      'set-batch': (a) => ctx.q('set-batch', ...a.fields),
      'outage-rerun': (a) => outageRerunRun(ctx, a),
      'outage-hold': (a) => {
        const file = OUTAGE_FILE(ctx);
        try { if (Object.keys(a.hold).length) writeFileSync(file, `${JSON.stringify(a.hold, null, 2)}\n`); else if (existsSync(file)) unlinkSync(file); }
        catch (e) { ctx.out.push(`outage: its hold could not be kept (${e.message}), so the next pass starts it again`); }
      },
      'outage-held': (a) => { ctx.outageHeld = a.held.size ? a.held : null; ctx.outageRerun = a.rerun; },
    },
    report: ctx.report,
  });
}
export function renameMigrations(ctx, handlers) {
  runSteps({
    name: 'migration renames',
    snapshot: () => ({ drafts: ctx.drafts, undrafted: ctx.undrafted, base: ctx.DEFAULT_BRANCH }),
    decide: decideRenames,
    handlers,
    report: ctx.report,
  });
}
export function undraftDrafts(ctx, handlers) {
  const { E, state: STATE, qNow, uploadPerm } = ctx;
  runSteps({
    name: 'undraft',
    snapshot: () => (!ctx.drafts.length ? { drafts: ctx.drafts } : {
      drafts: [...ctx.drafts], spine: qNow.spine, dry: ctx.dry, at: ctx.PASS_AT, repo: ctx.GH_REPO, base: ctx.DEFAULT_BRANCH,
      cfg: {
        perm: E.classPerm('undraft'), permKey: E.classKey('undraft'), approved: qNow.approved?.undraft === true, rerun: E.classPerm('ci-rerun'),
        updateBranch: E.permission('pr-update-branch'), holdRelease: E.permissionOrUnset('standing-undraft') === 'yes',
        localReview: E.configValue('local-review'), clean: E.configValue('clean-verdict'), gapPlaces: onUnlessOff(E.configValue('gap-places')), judgement: E.permission('autopilot-judgement'), workerMay: (row) => E.permission(row) === 'yes',
        conflictUnreviewed: E.permission('pr-conflict-unreviewed'), conflictReviewed: E.permission('pr-conflict-reviewed'),
        handle: ctx.conflictHandle, gateReviewers: ctx.gateHandle(),
        ...ctx.gateLists(), stateChecks: ctx.stateRow.checks, builds: ctx.buildRow.checks, evidence: ctx.evidenceRow?.workflow ? ctx.evidenceRow : null,
        // Cells whose files desk holds and never tried to upload go to uploadShots (cellCall `upload`).
        upload: uploadPerm === 'yes' || process.env.DESK_UPLOAD_APPROVED ? 'yes' : uploadPerm,
      },
      gates: ctx.gateLists(), mergeExtra: mergeExtra(), evidenceErrors: ctx.evidenceRow?.errors ?? null, buildErrors: ctx.buildRow.errors, fixRowErrors: fixRowErrors(ctx), clearsRows: clearsRows(ctx), failureClass: (t) => ctx.leverFor('failure-class', t),
      causeOf: (t, w) => stepCause(ctx, t, w), gatedByReviewer: (s) => gatedByReviewer(ctx, s), reviewerMismatch: ctx.health.reviewer?.kind === 'mismatch', outage: ctx.outageHeld, outageRerun: ctx.outageRerun,
      reads: {
        untriggered: ctx.untriggeredOf, runOf: (id) => runOf(ctx, id), fault: (f) => faultOf(ctx, f), runnerWait: (c) => checkRunnerWait(ctx, c), runsAfter: (head, job, check, workflow) => runsAfter(job, check, workflow, ctx.workflowsAt(head)),
        draftSkips: (head, names) => draftSkips(names, ctx.workflowsAt(head)), onReady: (head, c) => runsOnReady(c, ctx.workflowsAt(head)),
        // A reopen already made at this base head is not waited on again: the check is the person's then.
        stale: (base, head, branch, baseHead) => {
          let x;
          try { x = ctx.triggersOf(base, head, branch); } catch { return {}; }
          const again = baseHead && String(baseHead) === String(qNow.reopened_at ?? '');
          return { behind: x.behind, reopen: again ? {} : x.reopen };
        },
        seatWait, baseMoves: (t, head) => baseMoves(ctx, t, head), driver: ctx.driverReruns, built: (n, head) => buildRecord(ctx.BUILD_DIR, n, head), waived: ctx.waivedAt,
        outside: (n, head, key) => scopeOutside(ctx, n, head, key), title: (key) => triageTitle(ctx, key), settled: ctx.settledOf,
        evidenceRun: (n, head) => evidenceRecord(ctx.EVIDENCE_DIR, n, head, ctx.viewRun), evidenceHold: (n) => evidenceHold(STATE, n),
        uploadHold: (n, t, shots) => uploadHold(STATE, n, ticketShotDir(t, STATE), shots),
        missingShots: (body, t) => missingShots(body, ticketShots(t, STATE)), shotDir: (t) => ticketShotDir(t, STATE),
        nonUi: (t) => { const rec = ctx.triageRec(t.key); return !!rec && rec.renders !== true; },
        uploadBroken: (t, names) => UQ.uploadBroken(ctx.QUEUE_FILE, t.key, { names }),
        baseReads: (head) => baseReads(ctx, head), reviewComments: (id, a) => reviewComments(ctx, id, a), repos: () => E.configuredRepos(undefined, { tolerant: true }).map((r) => r.ghRepo),
      },
    }),
    decide: decideUndraft,
    handlers,
    report: ctx.report,
  });
}
// A draft this pass newly left on review gaps desk settles itself (§3 accept-review-gaps unset,
// accept-gaps.mjs agentSettles) is settled now, as a ready PR's are in applyFix, and its DRAFT line is
// taken back off the person's list: it never waits on them (DS-1460 AC1). grantedPost posts nothing
// where any of its gaps names what only the person has, and then the line stands.
export function settleDraftGaps(ctx) {
  if (!ctx.acceptAgent || ctx.dry) return;
  const { report } = ctx;
  for (const t of Object.values(ctx.queue().tickets)) {
    if (t.state === 'running' || t.state === 'queued' || t.undraft?.at !== ctx.PASS_AT || !draftHasGaps(t) || !awaitsAcceptance(t)) continue;
    if (!ctx.settleAcceptance(t)) continue;
    const mine = (line) => String(line).startsWith(`${t.key}: DRAFT — PR #${t.result.pr} `);
    // In place: other steps hold these lists.
    const drop = (list, at) => { for (let i = list.length - 1; i >= 0; i--) if (mine(at(list[i]))) list.splice(i, 1); };
    for (const list of ['waiting', 'waits']) if (Array.isArray(report[list])) drop(report[list], (l) => l);
    if (Array.isArray(report.causes)) drop(report.causes, (c) => c.line);
  }
}
export function releasePersonHolds(ctx) {
  runSteps({
    name: 'person undraft release',
    snapshot: () => ({ undrafted: ctx.undrafted, dry: ctx.dry, at: ctx.PASS_AT }),
    decide: decideRelease,
    handlers: ctx.OUT_HANDLERS,
    report: ctx.report,
  });
}

// The whole step, in order: -> the undraft errors it met, which the pass record keeps.
export function undraftStep(ctx) {
  const undraftErrors = [];
  const handlers = UNDRAFT_HANDLERS(ctx, undraftErrors);
  refundTries(ctx);
  releaseBaseRed(ctx);
  readOutage(ctx);
  renameMigrations(ctx, handlers);
  undraftDrafts(ctx, handlers);
  // The last step that uploads has run.
  settleUploadFaults(ctx);
  settleDraftGaps(ctx);
  releasePersonHolds(ctx);
  return undraftErrors;
}
