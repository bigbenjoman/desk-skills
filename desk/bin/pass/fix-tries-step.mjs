// The fix tries step, with the reads and replies it makes, then the gate reviewer and merge stages steps
// that follow it. Which ready PRs the merge driver cannot merge go back to a fix or review worker, and
// which are recorded as stuck and put to the person: pass/fix-tries.mjs decides, and the handlers below
// read git, gh and the driver's per-head rerun record, and write the queue. A §4 Check builds check gets
// its build here as a draft's does (startCheckBuild); the effects are in pass/fix-tries-run.mjs. Each
// function takes the pass context (pass/ctx.mjs) first and reads the pass's state from it at the call.
import { onUnlessOff } from '../config-schema.mjs';
import { importOnly } from '../conflict-record.mjs';
import { settledCriteria } from '../decisions-change.mjs';
import { declaredValue } from '../desk-env.mjs';
import {
  ciReviewOwed,
  confirmMergeable,
  diffHunks,
  frozenLine,
} from '../fix-tries.mjs';
import * as GR from '../gate-reviewer.mjs';
import * as MS from '../merge-stages.mjs';
import * as RM from '../review-misses.mjs';
import { dropThreads } from '../review-threads.mjs';
import { append as ledgerAppend } from '../ticket-ledger.mjs';
import {
  applyFix,
  conflictFiles,
  fixReads,
  humanSeen,
  liveNamed,
  logRepeat,
  readFeedback,
  settleWorked,
  triesUsd,
} from './fix-tries-run.mjs';
import { decideFixTries } from './fix-tries.mjs';
import { runSteps } from './run-phase.mjs';
import { SWEEP_REDO } from './settle.mjs';
import { conflictFilesIn } from './shared.mjs';
import * as SD from './soft-deadline.mjs';
import { noteConflict } from './start-basefix.mjs';
import * as PL from './start-login.mjs';
import {
  markGateHold,
  rerunBuilt,
  startCheckBuild,
} from './undraft-run.mjs';
import { fixRowErrors } from './undraft-step.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
// The files PR status s's head `head` conflicts on merged into its base's head `base` (fix-tries.mjs
// confirmMergeable), [] where git merges them cleanly, null when it cannot say (a fetch or an object
// missing).
function treeConflicts(ctx, s, base, head) {
  if (!s.base || !s.branch) return null;
  if (!ctx.shOut('git', ['-C', ctx.main, 'fetch', '-q', 'origin', s.base, s.branch]).ok) return null;
  try { ctx.execFileSync('git', ['-C', ctx.main, 'merge-tree', '--write-tree', '--name-only', '--no-messages', base, head], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); return []; }
  catch (e) { return e.status === 1 ? conflictFilesIn(String(e.stdout ?? '')) : null; }
}
// PR status s (readPrStatus) with a MERGEABLE answer confirmed by merge-tree (fix-tries.mjs
// confirmMergeable); was: the status kept for it, whose answer at the same head and base is reused.
export function confirmedStatus(ctx, s, was) {
  return s && confirmMergeable(s, was ?? null, (base, head) => treeConflicts(ctx, s, base, head));
}
// The criteria a ticket file's Decisions settle (decisions-change.mjs), so a measurement asked and
// answered is not asked again; [] with no ticket file.
export function settledOf(ctx, key) {
  try { return settledCriteria(readFileSync(join(ctx.state, 'tickets', `${key}.md`), 'utf8')); } catch { return []; }
}

// -> { externalSeen, externalWaits, sentNow, cleanNow }, what later steps read of this one.
export function fixTriesStep(ctx) {
  const { E } = ctx;
  // An outside gate reviewer's reads and the PRs waiting on it, this pass (gate-reviewer.mjs).
  const externalSeen = [], externalWaits = [];
  // The ready PRs' tickets this step sent back to a worker this pass ('review' or 'fix'), or found
  // stuck on a head a fix try pushed CI-first and no review try could review ('stuck', ciReviewOwed): a
  // green one is not put to the person to merge while that try is still to run, or with that head unreviewed.
  const sentNow = new Map();
  // `<key>@<head>` for each ready PR this pass read a clean verdict at (fixReads' seenClean).
  const cleanNow = new Set();
  ctx.cleanNow = cleanNow;
  const fixTicket = (k) => ctx.undrafted.find((e) => e.t.key === k);
  runSteps({
    name: 'fix tries',
    snapshot: () => ({
      undrafted: ctx.undrafted, rowErrors: fixRowErrors(ctx), dry: ctx.dry, base: ctx.DEFAULT_BRANCH, reviewer: ctx.health.reviewer ?? null, gate: ctx.gateLists(), stateChecks: ctx.stateRow.checks,
      clean: E.configValue('clean-verdict'), handle: ctx.conflictHandle, gateReviewers: ctx.gateHandle(),
      conflictRows: Object.fromEntries(['pr-conflict-reviewed', 'pr-conflict-unreviewed'].map((r) => [r, { perm: E.permission(r), key: E.permissionKey(r) }])),
      feedbackFirst: E.permissionOrUnset('merge-feedback-first') !== 'no',
      judgement: E.permission('autopilot-judgement'), gapPlaces: onUnlessOff(E.configValue('gap-places')), workerMay: (row) => E.permission(row) === 'yes',
      prReply: E.permission('pr-reply'),
      outage: ctx.outageHeld, outageRerun: ctx.outageRerun,
      sweepRedo: ctx.RECONCILE_MODES[SWEEP_REDO], push: E.permission('git-push'), at: ctx.PASS_AT,
    }),
    decide: decideFixTries,
    report: ctx.report,
    handlers: {
      ...ctx.OUT_HANDLERS,
      'conflict-files': (a) => conflictFiles(ctx, a.branch),
      'note-conflict': (a) => noteConflict(ctx, a.what, a.entry, a.branch),
      'gate-hold': (a) => { const { t, s } = fixTicket(a.key); markGateHold(ctx, t, s, a.on); },
      'human-seen': (a) => humanSeen(ctx, a),
      reads: (a) => { const { t, s } = fixTicket(a.key); return fixReads(ctx, t, s, a.dirty, a.dirtyFiles); },
      feedback: (a) => ctx.UNREADS.next(a, (unread) => readFeedback(ctx, a.pr, a.gate, fixTicket(a.key)?.t ?? null, a.fresh, unread)),
      'settle-worked': (a) => settleWorked(ctx, fixTicket(a.key).t, a.pr, a.head, a.worked),
      'fix-commits': (a) => fixCommits(ctx, a.branch, a.from, a.to),
      'answer-addressed': (a) => answerAddressed(ctx, fixTicket(a.key).t, a.pr, a.head, a.threads, a.resolve),
      'check-build': (a) => {
        const { t } = fixTicket(a.key);
        return a.call.call === 'build' ? startCheckBuild(ctx, t, a.pr, a.head, a.call, null, true) : rerunBuilt(ctx, t, a.pr, a.head, a.call, null, true);
      },
      apply: (a) => {
        const { t, s } = fixTicket(a.key);
        // A stuck call from the feedback route (feedbackFix: `feedback`) holds the merge for the head's review
        // only where feedbackCall read that review still owed and not clean (`review_owed`): ciReviewOwed reads
        // the try history alone, so a clean verdict already at the head leaves it to the feedback's own line.
        // Any other stuck call on an owed head is the review's.
        const owed = a.call.call === 'stuck' && (a.call.feedback === true ? a.call.review_owed === true : ciReviewOwed(t, a.head));
        const r = applyFix(ctx, t, a.pr, a.head, a.call, { status: s });
        if (r === 'requeued') sentNow.set(a.key, a.call.fix?.kind === 'rereview' ? 'review' : 'fix');
        else if (owed) sentNow.set(a.key, 'stuck');
        return r;
      },
      'external-seen': (a) => { externalSeen.push(a); },
      'external-wait': (a) => { externalWaits.push(a); },
      'tries-usd': (a) => triesUsd(ctx.state, fixTicket(a.key).t),
      'repeat-log': (a) => logRepeat(ctx.state, a.entry),
      judge: ctx.judgeDispute,
      'pr-body': (a) => ctx.prBody(a.pr, { proven: true }).body, // as it is now: its sweep marker decides a rebuild and its push
      // A rebuild runs its command and check, so none starts past the soft deadline, and none runs so
      // late that it and its push could pass 90% of the pass's hard limit (supervisor.mjs stops the pass
      // there, mid-rebuild otherwise).
      'sweep-redo': (a) => (ctx.SOFT.defer('sweep rebuilds: each conflicting sweep PR waits for the next pass')
        ? { ok: false, reason: 'later', why: 'this pass is past its soft deadline' }
        : ctx.rebuildSweep({ path: a.worktree, base: ctx.DEFAULT_BRANCH, branch: a.branch, head: a.head, command: a.command, check: a.check,
          scope: ctx.triageRec(a.key)?.files_in_scope ?? [], deadline: SD.softDeadline(process.env[SD.PASS_LIMIT_ENV], performance.timeOrigin, 0.9) })),
    },
  });
  // The tries held for a full disk or /tmp, by the undraft step and this one, in one line.
  if (ctx.frozen.prs.length) ctx.out.push(frozenLine(ctx.frozen.prs, ctx.frozen.why));
  return { externalSeen, externalWaits, sentNow, cleanNow };
}

// A GraphQL read of this repo ($owner and $name set, `vars` each a string): the payload, or null unread.
const repoGql = (ctx, query, vars = {}) => {
  const [o, name] = ctx.GH_REPO.split('/');
  const r = ctx.shOut('gh', ['api', 'graphql', '-f', `owner=${o}`, '-f', `name=${name}`, ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`]), '-f', `query=${query}`]);
  if (!r.ok) return null;
  try { return JSON.parse(r.out); } catch { return null; }
};
// Whether each outside gate reviewer PRs wait on has stopped reviewing across the repo (gate-reviewer.mjs
// reviewerStep): one that has is one repo-level ask in place of each PR's wait line.
export function gateReviewerStep(ctx, { externalSeen, externalWaits }) {
  const { E, GH_REPO } = ctx;
  let owner = null;
  try { const v = declaredValue('infra-owner'); owner = v && !/^(you|none|todo)$/i.test(v.trim()) ? v.trim() : null; } catch { /* unread: none named */ }
  // A reviewer new to the record, or a PR new to its waits, is read from GitHub (gate-reviewer.mjs seeded).
  const seed = (login, prs, cold) => GR.seedRead((query, vars) => repoGql(ctx, query, vars), GH_REPO, login, prs, cold);
  ctx.out.push(...GR.reviewerStep(E.repoStateOf(ctx.state), { seen: externalSeen, waits: externalWaits, owner, repo: GH_REPO, dry: ctx.dry, batch: E.batchName() ?? null, live: liveNamed(), seed, urgent: ctx.BASE_RED ? (k) => E.isBaseRedKey(k, ctx.DEFAULT_BRANCH) : null, hours: ctx.checkinTimesNow() }));
}
// Each merged ticket's PR time by stage (merge-stages.mjs stagesStep), read from its GitHub timeline
// once it has merged, a few a pass, into the repo's merge-stages.jsonl and, with the ledger lever on,
// the ledger. Both reads take the live tickets' merged PRs not yet recorded, so past the soft deadline they
// are left to the next pass, which reads the same ones: this pass archives nothing (archiving), as
// an archived ticket is read by neither.
export function mergeStagesStep(ctx) {
  const { E, GH_REPO, PASS_AT, LEDGER_AT, state: STATE } = ctx;
  const mergedReadsDeferred = !ctx.dry && ctx.SOFT.defer('merge stages and review misses: the merged PRs not yet read stay due');
  if (mergedReadsDeferred) ctx.archiving = () => ({ archive: false });
  if (ctx.dry || mergedReadsDeferred) return;
  let desk = null, clean = null, outages = [], required = [];
  try { desk = E.verdictLogins(); clean = E.configValue('clean-verdict'); required = E.configValues('required-checks') ?? []; } catch { /* unread: no desk rounds */ }
  try { outages = GR.readRecord(E.repoStateOf(STATE)).outages ?? []; } catch { /* none recorded */ }
  const external = ctx.stateRow.checks.find((c) => c.kind === 'external')?.login ?? null;
  ctx.out.push(...MS.stagesStep(E.repoStateOf(STATE), {
    tickets: ctx.queue().tickets, gql: (q) => repoGql(ctx, q), now: PASS_AT,
    ctx: { desk, external, clean, outages, required }, local: (key) => MS.localReview(STATE, key),
    ledger: ctx.LEDGER_ON ? (key, pr, entry) => ledgerAppend(LEDGER_AT.repoDir, [{ id: `merge_stages:${key}:${pr}`, type: 'merge_stages', batch: LEDGER_AT.batch, key, data: { pr, stages: entry } }], { by: 'pass' }) : null,
  }));
  // What the outside reviewer found after desk's clean verdict on each merged PR, and the review checks
  // learned from it (review-misses.mjs).
  ctx.out.push(...RM.missesStep(E.repoStateOf(STATE), { tickets: ctx.queue().tickets, gql: (q) => repoGql(ctx, q), run: (p) => RM.runModel(p, { refused: (login) => PL.refusedOf(ctx, login) }), now: PASS_AT, repo: GH_REPO, ctx: { desk, external, clean } }));
}

// A reply on review thread `id`, and its resolve: each -> { ok, why } (why: the last line gh printed).
export function replyThread(ctx, id, body) {
  const r = ctx.shOut('gh', ['api', 'graphql', '-f', 'query=mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}', '-f', `id=${id}`, '-f', `body=${body}`]);
  return { ok: r.ok, why: r.out.split('\n').pop() };
}
export function resolveThread(ctx, id) {
  const r = ctx.shOut('gh', ['api', 'graphql', '-f', 'query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}', '-f', `id=${id}`, '--jq', '.data.resolveReviewThread.thread.isResolved']);
  return { ok: r.ok && r.out === 'true', why: r.out.split('\n').pop() };
}
// The commits from..to on PR branch `branch`, its own line only (merges, and what they brought in from
// the base, left out), oldest first, each with the hunks it changes (fix-tries.mjs diffHunks):
// [{ commit, subject, files }], or null where git cannot read them.
export function fixCommits(ctx, branch, from, to) {
  if (!branch || !ctx.shOut('git', ['-C', ctx.main, 'fetch', '-q', 'origin', branch]).ok) return null;
  const log = ctx.shOut('git', ['-C', ctx.main, 'log', '--first-parent', '--no-merges', '--reverse', '--format=%H%x09%s', `${from}..${to}`]);
  if (!log.ok) return null;
  const commits = [];
  for (const row of log.out.split('\n').filter(Boolean)) {
    const [commit, ...rest] = row.split('\t');
    const r = ctx.shOut('git', ['-C', ctx.main, 'show', '-U0', '--no-color', '--no-ext-diff', '--format=', commit]);
    if (!r.ok) return null;
    commits.push({ commit, subject: rest.join('\t'), files: diffHunks(r.out) });
  }
  return commits;
}
// Replies on each thread a fix try's commit addressed, resolving it where `resolve` (§3 pr-reply
// yes): -> the [{ id, commit, at }] replied on now. Recorded on the try (fix.answered), and fix.answer_done
// once every one is replied on, so a pass neither replies twice nor reads the commits again.
export function answerAddressed(ctx, t, n, head, threads, resolve) {
  const { out } = ctx;
  if (ctx.dry) { if (threads.length) out.push(`fix tries (dry run): would reply on ${threads.length} thread(s) fix try ${t.fix.try}'s commit addressed on PR #${n} (${t.key})${resolve ? ' and resolve them' : ''}`); return null; }
  const now = [];
  let all = true;
  for (const x of threads) {
    const r = replyThread(ctx, x.id, x.body);
    if (!r.ok) { all = false; out.push(`fix tries: PR #${n} (${t.key}): thread ${x.text} could not be replied on (${r.why}); the next pass tries again`); continue; }
    now.push({ id: x.id, commit: x.commit, at: new Date().toISOString() });
    if (!resolve) continue;
    const v = resolveThread(ctx, x.id);
    if (!v.ok) out.push(`fix tries: PR #${n} (${t.key}): thread ${x.text} was replied on but could not be resolved (${v.why}); it waits on its reviewer`);
  }
  if (threads.length) { dropThreads(ctx.E.cacheDir(), ctx.GH_REPO, n); ctx.facts.wrote(n); }
  const answered = [...(t.fix.answered ?? []), ...now];
  ctx.q('set', t.key, `fix.answered=${JSON.stringify(answered)}`, ...(all ? ['fix.answer_done=true'] : []));
  t.fix = { ...t.fix, answered, ...(all ? { answer_done: true } : {}) };
  if (now.length) out.push(`fix tries: PR #${n} (${t.key}): replied on ${now.length} thread(s) fix try ${t.fix.try}'s commit addressed${resolve ? ' and resolved them' : ', left open for their reviewer (§3 pr-reply is not yes)'}, now at ${String(head).slice(0, 12)}`);
  return now;
}
// The backstop for a PR desk opened with no ticket key that is red on a PR-title gate wanting a key (the
// stuck call's `waiver`, fix-tries.mjs missingKeyClears): its worker left §4 Ticketless PR label off, or
// gh's label step failed after the PR opened. Under §3 pr-edit yes the pass adds the label itself, once per
// head; adding it fires the PR's `labeled` event, which re-runs a gate that offers a waiver label. A
// ticketed key, the row none, pr-edit short of yes, a failed edit, or a head the label was already
// added at, is stuck as before. -> true when the label was added (or would be, in a dry run).
export function addWaiverLabel(ctx, t, n, head, checks) {
  const { report } = ctx;
  const w = ctx.E.ticketlessLabelFor(t.key);
  if (!w?.label) return false;
  if (t.waiver_label?.pr === n && t.waiver_label.head === head) return false;
  const named = checks.map((x) => `"${x}"`).join(', ');
  if (ctx.dry) { ctx.out.push(`fix tries (dry run): would add §4 Ticketless PR label ${w.label} to PR #${n} (${t.key}), red on ${named} for want of a ticket key`); return true; }
  const r = ctx.shOut('gh', ['pr', 'edit', String(n), '--repo', ctx.GH_REPO, '--add-label', w.label]);
  if (!r.ok) { report.recovered.push(`${t.key}: PR #${n} is red on ${named} for want of a ticket key, and adding §4 Ticketless PR label ${w.label} failed (${ctx.lastLine(r.out)})`); return false; }
  const rec = { pr: n, head, label: w.label, at: ctx.PASS_AT };
  ctx.q('set', t.key, `waiver_label=${JSON.stringify(rec)}`);
  t.waiver_label = rec;
  report.recovered.push(`${t.key}: PR #${n} was red on ${named} for want of a ticket key: added §4 Ticketless PR label ${w.label} under §3 pr-edit, whose labeled event re-runs the gate`);
  return true;
}
