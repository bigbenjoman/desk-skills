#!/usr/bin/env node
// The one owner of a batch's open promotion PR, and its next step, as the merge driver records them on
// the queue's promotion: `promotion.owner` = { pr, owner, next, owned, head, since, mode }. A promotion
// PR nobody owns drifts until it cannot merge, so each driver loop that reads it writes who has it and
// what comes next.
//
// A feature batch's promotion PR with no owner is the driver's own, and the driver takes its steps:
// it syncs the base once it has lagged the default branch past half of config §3b "Promotion lag cap
// (hours)" (under the base-sync lock, as a base-sync caller of the test lock, and holding the
// preview-build unit every base push holds), leaves a sync that conflicts to the pass's conflict-fix
// worker, which merges on the base and never force-pushes, and takes the PR out of draft once its
// checks pass as the base gate reads them (promotionChecks, readyPromotion: the base gate's own) and
// the gate passed at its head. An epic PR is the pass's (it opens, reviews and undrafts it; the driver
// merges it as a child), so the driver only records it.
//
// Merging a feature's promotion PR, out of draft and green, is the driver's only under config §3b
// "Promotion merge" yes; unset or no, a person merges it, as before. With the row yes, the owner record
// carries `merge`, and the driver's merge path (merge-driver.sh promotion_pr, try_pr) merges it with
// every gate a merge there passes, pinned to its head (`--merge --match-head-commit`), where it goes into
// the default branch and §4 "Main deploys production" is no: a standing yes. Anywhere else it merges
// only on the person's approval, recorded by `approve <pr> <head> <target>` as the batch's
// `promotion_approval` = { pr, head, target, by, at } while the PR is still at the head and target they
// were shown, and only while both still match it (covers, read again before the merge). An approval
// at another head or target is void, and the step is one needs-you item, `promotion-approve:<n>@<head>`,
// asking again at the new head (prodGateOf). Under the row yes an epic PR takes the same grant.
//
// `since` is when the owner, the next step or the PR's head last changed. One unchanged for
// OWNER_STALE_H hours, on a step that is the owner's to take (`owned`; children still to merge into the
// base are not), is one needs-you item naming the owner and the step (needs-you.mjs ownerItems). The
// driver clears the record once the PR merges or closes, or the row is off.
//
// While the feature batch's children are not all merged into the base (batch-state.mjs promotionReadiness, the
// answer the driver's epic PR hold and `gate.mjs may-arm` read too), an auto-merge armed on its promotion
// PR would land the half-finished epic once its required checks pass, so the driver turns it off
// (armedStep): drive prints a `disarm` line, which merge-driver.sh's disarm takes, under "Promotion
// owner" shadow as well as on. Once every child is through, an armed auto-merge is left alone. An epic PR's is merge-driver.sh epic_pr's, which holds it.
//
// Config §3b "Promotion owner" is off, shadow or on: off clears the record and does nothing else;
// shadow records the owner and logs each step it would take, taking none and raising no item, but for the
// disarm, which it takes as on does (it only turns a merge off); on takes them all. Unset is shadow.
//
//   node promotion-owner.mjs drive      one driver loop's look at the batch's promotion PR; prints the
//                                       lines for the driver's log, and `disarm\t<pr>\t<head>\t<why>` for
//                                       an armed auto-merge the driver turns off. Reads DESK_QUEUE and DESK_STATE.
//                                       The PR is the GitHub mirror's copy with mirror reads on
//                                       (mirror/reads.mjs), and an undraft decided on that copy follows one
//                                       live read. It is read live while a feature's children are not all in.
//   node promotion-owner.mjs approve <pr> <head> <target>
//                                       records the person's approval of the batch's promotion PR <pr>
//                                       at the head and target they were shown, while it is still there
//                                       (run in the repo; --batch <name> or DESK_BATCH names a named batch).
//   node promotion-owner.mjs covers <promotion|epic> <pr> <head> <target>
//                                       exit 0 where the driver may merge it there now (mergeCovered).
import { readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { lock, unlock } from './dir-lock.mjs';
import { execGit } from './remote-git.mjs';
import { promotionReadiness, unreadyWhy, promotionHolds } from './batch-state.mjs';
import { lastPromotionRecorded, orchestratorHolder } from './batches.mjs';
import { normaliseRollup, parseStateChecks } from './gate.mjs';
import { CONFIRM_ENV } from './gh-confirm.mjs';
import { DEGRADED_ENV, prRead } from './mirror/reads.mjs';
import { baseGateRed, baseChecksHold } from './pass/base-gate.mjs';
import { logTaken, sameSha } from './standing.mjs';

export const OWNER_STALE_H = 24;
export const DEFAULT_LAG_CAP_H = 24;
export const MODE_ROW = 'promotion-owner';
export const LAG_CAP_ROW = 'promotion-lag-cap';
export const MERGE_ROW = 'promotion-merge';
export const PROD_ROW = 'main-deploys-prod';
const HOUR = 3_600_000;

// A yes-no row's first word: only `yes` (or `no`) counts; unset or anything else is neither.
const word = (raw) => String(raw ?? '').trim().toLowerCase().split(/\s+/)[0];
// §3b "Promotion merge": yes lets the driver merge; unset or anything else is no.
export const mergeOn = (raw) => word(raw) === 'yes';
// §4 "Main deploys production": only `no` says a merge into the default branch deploys nothing.
export const prodOff = (raw) => word(raw) === 'no';

// The batch's recorded approval, where it is for promotion PR `pr`.
const approvalOf = (a, pr) => (a && a.pr != null && String(a.pr) === String(pr) ? a : null);
// Whether approval `a` covers PR `pr` at `head` into `target`: the exact commit (standing.mjs sameSha, as
// the merge tap compares heads) and target it recorded. One that does not is void: it never merges.
// Kept apart from the batch's merge tap (standing.mjs approvalCovers, `approved.merge`), which approves a
// batch's child merges in one answer, so no answer about children can ever cover a production merge.
export const approvalCovers = (a, pr, head, target) => {
  const x = approvalOf(a, pr);
  return !!x && !!target && sameSha(x.head, head) && x.target === target;
};
// An approval of PR `pr` recorded at another head or target than `head` into `target`, or null.
export const voidApproval = (a, pr, head, target) => {
  const x = approvalOf(a, pr);
  return x && !approvalCovers(x, pr, head, target) ? x : null;
};

// Whether the driver's merge path (merge-driver.sh try_pr) may merge the batch's promotion PR `pr`
// (`kind` 'promotion', a feature batch's) or epic PR (`kind` 'epic') at `head` into `target`, read afresh
// before each merge. Under §3b "Promotion owner" on and "Promotion merge" yes: on the row alone into the
// default branch (`source`) where §4 "Main deploys production" is no, else only on an approval of that
// head and target. Otherwise a promotion PR is a person's to merge, and an epic PR merges as before.
// A promotion PR whose children carried §4 Merge holds into the base is a person's too (`carried`).
// -> { ok, by: 'standing' | 'approval' | 'as before' | null, why }
export function mergeCovered({ kind, pr, head, target, source, mode, merge, prodOff: off, approval, carried = [] }) {
  const on = mode === 'on' && merge;
  if (!on) return kind === 'epic' ? { ok: true, by: 'as before', why: null }
    : { ok: false, by: null, why: `§3b Promotion merge is not yes under Promotion owner on, so a person merges it` };
  if (kind !== 'epic' && carried.length) return { ok: false, by: null, why: `its children carried §4 Merge holds into its base (${carried.join('; ')}), so a person merges it` };
  if (off && target === source) return { ok: true, by: 'standing', why: null };
  if (approvalCovers(approval, pr, head, target)) return { ok: true, by: 'approval', why: null };
  const v = voidApproval(approval, pr, head, target);
  return { ok: false, by: null, why: `${v ? `your approval at ${String(v.head).slice(0, 9)} into ${v.target} is void, as it is now at ${String(head).slice(0, 9)} into ${target}; ` : ''}${target === source ? 'merging it deploys production' : `it goes into ${target}, not ${source}`}, so it merges only on your approval of this head and target (needs-you)` };
}

// §3b "Promotion owner": off, shadow or on; unset or anything else is shadow.
export const ownerMode = (raw) => {
  const v = String(raw ?? '').trim().toLowerCase();
  return ['off', 'shadow', 'on'].includes(v) ? v : 'shadow';
};
// §3b "Promotion lag cap (hours)": a positive number of hours; unset or anything else is the default.
export const lagCapHours = (raw) => {
  const n = Number(String(raw ?? '').trim());
  return String(raw ?? '').trim() !== '' && Number.isFinite(n) && n > 0 ? n : DEFAULT_LAG_CAP_H;
};

// How long the base has lagged the default branch, from `git log --first-parent --format=%ct
// <base>..<source>` (newest first): the hours since the oldest commit there landed, the last moment the
// base still held the default branch's head. -> { behind, hours }: 0 and 0 with nothing missing.
export function baseLag(log, nowMs) {
  const times = String(log ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
  if (!times.length) return { behind: 0, hours: 0 };
  return { behind: times.length, hours: Math.max(0, (nowMs - times.at(-1) * 1000) / HOUR) };
}

// The owner record and the step to take for the batch's open promotion PR.
//   promotion    the queue's promotion record
//   feature      a feature-mode batch (the PR is a promotion PR, not an epic PR)
//   pr           the PR as gh has it: { state, isDraft, head }
//   green        none of its §4 Required checks is red as the base gate reads them (promotionChecks)
//   gatePassed   the base gate passed at its head (queue gate: passed, sha the head)
//   childrenDone every child has merged into the base or left the batch
//   lag          baseLag, or null unread;  capH  the lag cap in hours
//   baseFix      a base conflict fix is open (base_fix running, or a try due to start)
//   gateBusy     the base gate is running in the base worktree
//   merge        §3b "Promotion merge" is yes (mergeOn)
//   prodOff      §4 "Main deploys production" is no (prodOff)
//   approval     the batch's promotion_approval, or null
//   carried      the holds its children carried into the base (batch-state.mjs promotionHolds), or []
//   base, source, mode, now
// pr.base is the PR's target branch. -> null with no open PR, else { record, act: 'sync' | 'undraft' |
// 'merge' | null, by: 'standing' | 'approval' (a merge's grant), stale, changed }. A merge is the
// driver's merge path's (merge-driver.sh promotion_pr), which the record's `merge` hands it to.
export function decideOwner(s) {
  const p = s.promotion ?? {};
  if (p.pr == null || promotionFinished(p) || s.pr?.state !== 'OPEN') return null;
  const prev = p.owner?.pr === p.pr ? p.owner : null;
  const owner = prev?.owner ?? (s.feature ? 'driver' : 'pass');
  // A feature promotion whose lag could not be read (a fetch that failed or ran out) takes no step this
  // loop and keeps the one recorded, its since included: a sync that is due must not read as no lag.
  const unread = s.feature && !s.lag;
  const fresh = s.feature ? featureStep(s, prev) : epicStep(s);
  const step = unread ? (prev ? { next: prev.next, owned: prev.owned, ...(prev.gate ? { gate: prev.gate } : {}) } : { ...fresh, act: null }) : fresh;
  const head = s.pr.head ?? null;
  const same = prev && prev.owner === owner && prev.next === step.next && (prev.head ?? null) === head;
  const since = same ? prev.since : new Date(s.now).toISOString();
  // A step waiting on the person's approval names the target, so its needs-you item can say it.
  const gate = step.gate ? { gate: step.gate, target: s.pr.base ?? null } : {};
  const record = { pr: p.pr, owner, next: step.next, owned: step.owned, head, since, mode: s.mode, ...gate, ...(step.act === 'merge' ? { merge: step.by } : {}) };
  const stale = !!staleOwner({ promotion: { ...p, owner: record } }, s.now);
  const changed = !prev || !same || prev.owned !== step.owned || prev.mode !== s.mode || (prev.target ?? null) !== (record.target ?? null);
  return { record, act: step.act ?? null, ...(step.by ? { by: step.by } : {}), stale, changed };
}

// The promotion has landed: merged_at set, or the pass recorded its PR among the merged promotions
// (batches.mjs lastPromotionRecorded, as feature mode writes it). Its owner record is then cleared.
export const promotionFinished = (p) => !!p?.merged_at || lastPromotionRecorded({ promotion: p });

// The step a sync that conflicted leaves: the conflict-fix worker's merge on the base.
export const conflictStep = (base, source) => ({ next: `a conflict-fix worker merges ${source} into ${base}`, owned: true });

// The steps of a PR still in draft, but for its checks, which one out of draft may wait on too.
export const REVIEW_STEP = 'a clean review stands at its head', UNDRAFT_STEP = 'undraft it';
const GATE_STEP = 'the base gate passes at its head';
export const draftStep = (next) => [REVIEW_STEP, UNDRAFT_STEP, GATE_STEP].includes(next);
// Whether owner record `o`'s next step is the merge itself, whoever makes it (mergeStep, epicStep).
export const mergeIsNext = (o) => !!o.merge || o.gate === 'prod' || /\bmerges it\b/.test(String(o.next ?? ''));

// What keeps an epic PR in draft for the person, whatever its review says, or null: { noDriver: no merge
// driver merges it (`driver` false), holds: those its children of `tickets` carried into the base }.
export function epicKept(tickets, since, driver) {
  const holds = promotionHolds(Object.values(tickets ?? {}), since ?? null);
  return driver && !holds.length ? null : { noDriver: !driver, holds };
}

// A feature batch's promotion PR, which the driver owns. A sync the driver saw conflict stays the
// conflict-fix worker's step while the base still lags, before the pass records the fix, so the step
// does not flip back to a sync each loop and its since stands until it goes stale.
function featureStep(s, prev) {
  const { base, source } = s;
  const fix = conflictStep(base, source);
  if (s.baseFix) return fix;
  if (s.lag && s.lag.behind > 0 && s.lag.hours > s.capH / 2) {
    if (prev?.next === fix.next) return fix;
    return { next: `sync ${base} with ${source}`, owned: true, act: s.gateBusy ? null : 'sync' };
  }
  if (!s.childrenDone) return { next: `children merge into ${base}`, owned: false };
  if (s.pr.isDraft) {
    if (!s.gatePassed) return { next: GATE_STEP, owned: true };
    if (!s.green) return { next: 'its checks go green at its head', owned: true };
    return { next: UNDRAFT_STEP, owned: true, act: 'undraft' };
  }
  return s.green ? mergeStep(s) : { next: 'its checks go green at its head', owned: true };
}

// Out of draft and green: who merges it. Under "Promotion merge" yes the driver does, on a standing yes
// where it goes into the default branch and that deploys nothing, else only at the head and into the
// target the person approved; any other approval is the person's to give.
// The record says what the merge path will find (mergeCovered); that path reads it all again at the merge.
const covered = (s, kind) => mergeCovered({ kind, pr: s.promotion.pr, head: s.pr.head ?? null, target: s.pr.base ?? null, source: s.source,
  mode: 'on', merge: true, prodOff: s.prodOff, approval: s.approval, carried: s.carried ?? [] });
const PROD_GATE = { next: 'a person approves merging it at its head', owned: true, gate: 'prod' };
function mergeStep(s) {
  if (!s.merge) return { next: 'a person merges it', owned: true };
  const c = covered(s, 'promotion');
  if (c.ok) return { next: c.by === 'approval' ? 'the merge driver merges it at the head you approved' : 'the merge driver merges it', owned: true, act: 'merge', by: c.by };
  if ((s.carried ?? []).length) return { next: `a person merges it: its children carried §4 Merge holds into ${s.base}`, owned: false };
  return PROD_GATE;
}

// An epic PR, which the pass opens, reviews and undrafts, and the driver merges as it merges a child:
// under "Promotion merge" yes, only on the same grant as a promotion PR.
function epicStep(s) {
  if (s.pr.isDraft) return { next: REVIEW_STEP, owned: true };
  if (!s.green) return { next: 'its checks go green at its head', owned: true };
  return s.merge && !covered(s, 'epic').ok ? PROD_GATE : { next: 'the merge driver merges it', owned: true };
}

// A feature batch's promotion PR with auto-merge armed while promotionReadiness `r` says its children are
// not all through: a disarm for the driver to take, drive's `disarm` line, under "Promotion owner" shadow
// as well as on (only the sync and the undraft wait for on). -> null (not a feature's promotion PR, ready,
// nothing armed, or off), or that line.
export function armedStep(r, { armed, head, mode }) {
  if (r?.kind !== 'promotion' || r.ready || !armed || mode === 'off') return null;
  return ['disarm', r.pr, head ?? '', `promotion PR, ${unreadyWhy(r)}`].join('\t');
}

// The queue's owner record once it is one needs-you item: under "Promotion owner" on, for the open PR
// it was written for, on a step the owner's to take, unmoved for OWNER_STALE_H hours. -> the record
// with `hours` it has stood, or null. A step waiting on the person's approval is prodGateOf's item from
// the start, so it is never a second one here.
export function staleOwner(q, now = Date.now()) {
  const p = q?.promotion, o = p?.owner;
  if (!o || o.pr == null || o.pr !== p.pr || promotionFinished(p) || o.mode !== 'on' || !o.owned || o.gate === 'prod') return null;
  const since = Date.parse(o.since);
  if (!(now - since >= OWNER_STALE_H * HOUR)) return null;
  return { ...o, hours: Math.floor((now - since) / HOUR) };
}
// The queue's owner record once it waits on the person's approval of the merge (`gate: 'prod'`), under
// "Promotion owner" on, for the open PR it was written for. -> { pr, head, target, since, voided }, where
// `voided` is an approval of this PR at another head or target than the record's (voidApproval), or null.
export function prodGateOf(q) {
  const p = q?.promotion, o = p?.owner;
  if (!o || o.pr == null || o.pr !== p.pr || promotionFinished(p) || o.mode !== 'on' || o.gate !== 'prod') return null;
  const voided = voidApproval(q.promotion_approval, o.pr, o.head ?? null, o.target ?? null);
  return { pr: o.pr, head: o.head ?? null, target: o.target ?? null, since: o.since, voided };
}

// Who the owner is, in words.
export const ownerWords = (owner) => (owner === 'driver' ? 'the merge driver' : owner === 'pass' ? 'the pass' : owner);

// The driver log's line for a stale owner record.
export const staleLine = (r, base, source, now = Date.now()) => `#${r.pr} promotion PR (${base} → ${source}) STALE: its owner, ${ownerWords(r.owner)}, has not moved it for ${Math.floor((now - Date.parse(r.since)) / HOUR)} hours; next: ${r.next} — needs-you lists it`;

// ---- the driver's look ---------------------------------------------------------------------------
// A gh call's limit, so a hung GitHub cannot hold the driver's loop; a git call that reaches the remote
// is bounded by remote-git.mjs execGit.
const GH_MS = 30_000;
const sh = (cmd, args, opts = {}) => {
  try { return { ok: true, out: String(execGit(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(cmd === 'gh' ? { timeout: GH_MS } : {}), ...opts })).trim() }; }
  catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message }; }
};
const firstLine = (s) => String(s).split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// The lock every base sync of `base` takes, the pass's, the base gate's and the driver's, so no two run
// git in the base worktree at once. -> fn()'s result, or { ok: false, reason: 'error', why } when another
// sync held it past `waitMs`.
export function withBaseSyncLock(state, base, fn, { waitMs = 300_000 } = {}) {
  const dir = join(state, `${E.baseFixKey(base)}.sync.lock.d`);
  try { lock(dir, { waitMs, pollMs: 1000 }); }
  catch { return { ok: false, reason: 'error', why: `another sync of ${base} held its lock${waitMs ? ` past ${Math.round(waitMs / 1000)}s` : ''}` }; }
  try { return fn(); } finally { unlock(dir); }
}

// Why the driver must leave the base worktree alone now, read under the base-sync lock, or null. A base
// gate syncs under that lock, then runs its checks in the same worktree after releasing it, so a gate
// the pass started after this loop first read the queue is only seen here. A pass holding its
// orchestrator lock (`passPid`, live) may be between its own sync and recording the base fix it spawns
// to work in that worktree, so the driver waits for the pass to finish.
export function baseBusy(q, passPid = null) {
  if (q?.gate?.state === 'running') return 'the base gate is running in the base worktree';
  if (q?.base_fix?.running || q?.base_fix?.start) return 'a base conflict fix is open';
  if (passPid) return `a pass (pid ${passPid}) is running, and may start a base fix in the base worktree`;
  return null;
}

// ---- the promotion PR's checks and its undraft: the base gate's (base-gate.mjs finish) and the driver's
const lastLine = (e) => String(e.stderr ?? e.message).trim().split('\n').pop();

// The red §4 Required checks of a promotion PR as gh's view reads them (baseGateRed: its review gates
// set aside while it is a draft). -> { red, draft }
export function promotionRed(view, { required = [], stateChecks = [] } = {}) {
  const draft = view?.isDraft === true;
  return { red: baseGateRed(normaliseRollup(view?.statusCheckRollup ?? []), { required, stateChecks, draft }), draft };
}

// promotionRed for PR <pr>, read now unless `view` (gh pr view --json isDraft,statusCheckRollup) is
// given, with, on a draft whose required check CI skipped, its §4 Base checks (baseChecksHold).
// -> { red, base: { red, waiting }, draft }, or { why } where config or the PR could not be read,
// which leaves the PR as it is.
export function promotionChecks(pr, repo, view = null) {
  const list = (id) => { const x = E.configValues(id); return x && !E.isNone(x) ? x : []; };
  // Config is read inside the try too: a row that throws leaves the PR as it is with a reason, never a
  // base gate that dies before it records its result.
  try {
    const { checks: stateChecks, errors } = parseStateChecks(E.configValues('state-checks'));
    if (errors.length) return { why: `config §4 State checks does not parse (${errors.join(', ')}), so PR #${pr}'s checks were not read: run /desk-setup` };
    const v = view ?? JSON.parse(execFileSync('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'isDraft,statusCheckRollup'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: GH_MS }));
    const required = list('required-checks');
    const r = promotionRed(v, { required, stateChecks });
    return { ...r, base: baseChecksHold(normaliseRollup(v?.statusCheckRollup ?? []), { required, baseChecks: list('base-checks'), draft: r.draft }) };
  } catch (e) {
    return { why: `PR #${pr}'s checks could not be read (${lastLine(e)}), so it was left as it is: gh pr checks ${pr}` };
  }
}

// Take PR <pr> (a promotion PR, or an approved spine's: queue.mjs approve) out of draft where the
// undraft standing class allows it, logging it as taken (standing.mjs logTaken) as `what`, for `ticket`.
// -> { ready, note }: note says why it was not, and what a person runs.
export function readyPromotion(pr, repo, { what = `undrafted PR #${pr}`, ticket = null } = {}) {
  if (E.classPerm('undraft') !== 'yes') return { ready: false, note: `config §3 ${E.classKey('undraft')} is "${E.standingAnswer('undraft').answer}": undraft PR #${pr} yourself (gh pr ready ${pr} --repo ${repo})` };
  try {
    execFileSync('gh', ['pr', 'ready', String(pr), '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'], timeout: GH_MS });
    try { logTaken(E.stateDir(), 'undraft', E.standingAnswer('undraft'), { what, ticket, pr }); } catch { /* the log never undoes the undraft */ }
    return { ready: true, note: null };
  } catch (e) {
    return { ready: false, note: `PR #${pr} could not leave draft (${lastLine(e)}): gh pr ready ${pr} --repo ${repo}` };
  }
}

async function drive(out = console.log) {
  const mode = ownerMode(E.configValue(MODE_ROW));
  const qf = process.env.DESK_QUEUE;
  const state = process.env.DESK_STATE;
  let q;
  try { q = JSON.parse(readFileSync(qf, 'utf8')); } catch { return 0; }
  const p = q.promotion;
  const setBatch = (...pairs) => sh('node', [join(E.runBin(), 'queue.mjs'), 'set-batch', ...pairs], { env: process.env });
  // Each owner write names the promotion PR it was read for, so queue.mjs writes it only while the batch
  // still holds that record: one landing after a reset or a replacement is refused, never a new record.
  const ownerWrite = (pr, value) => setBatch('--if-promotion-pr', String(pr ?? 'none'), `promotion.owner=${value}`);
  // A record left once the row is off or the PR is gone: cleared, so needs-you raises nothing from it.
  const clear = (why) => {
    if (!p?.owner) return 0;
    const w = ownerWrite(p.pr, 'null');
    out(w.ok ? `#${p.owner.pr} promotion PR: owner record cleared (${why})` : `#${p.owner.pr} promotion PR: its owner record could not be cleared (${firstLine(w.out)}) — tried again next loop`);
    return 0;
  };
  if (mode === 'off') return clear('config §3b Promotion owner is off');
  const base = q.base, source = E.configValue('default-branch') || 'main';
  if (p?.pr == null || !base || base === source) return clear('the batch has no open promotion PR');
  if (promotionFinished(p)) return clear(`#${p.pr} merged`);
  const repo = process.env.DESK_GH_REPO;
  const root = process.env.DESK_REPO_ROOT || process.cwd();
  // The PR as GitHub has it now, null where it could not be read; `env` marks the call in the call log.
  const live = (env = {}) => {
    const v = sh('gh', ['pr', 'view', String(p.pr), '--repo', repo, '--json', 'state,isDraft,headRefOid,baseRefName,statusCheckRollup,autoMergeRequest'], { env: { ...process.env, ...env } });
    try { return JSON.parse(v.out); } catch { return null; }
  };
  const feature = q.feature === true;
  const ready = promotionReadiness(q);
  // The GitHub mirror's copy with mirror reads on (mirror/reads.mjs), one too old to decide on unread this
  // look; else live, marked in the call log where the mirror is down. While a feature's children are not
  // all through it is always live, whatever the copy says, as epic_armed's own read is: it decides a
  // write (armedStep's disarm), not a verdict, and an auto-merge armed since the mirror's copy, or while
  // the copy is unread, would otherwise stand a whole look and could land the unfinished feature.
  const m = prRead(repo, p.pr);
  const unfinished = ready?.kind === 'promotion' && !ready.ready;
  const fromCopy = m.source === 'mirror' && !unfinished;
  const view = fromCopy ? m.view : m.source === 'live' || unfinished ? live(m.mode === 'degraded' ? DEGRADED_ENV : {}) : null;
  const pr = view && { state: view.state, isDraft: view.isDraft === true, head: view.headRefOid ?? null, base: view.baseRefName ?? null };
  if (!pr) { out(`#${p.pr} promotion PR: could not be read for its owner record — tried again next loop`); return 0; }
  if (pr.state !== 'OPEN') return clear(`#${p.pr} is ${String(pr.state).toLowerCase()}`);
  const armed = armedStep(ready, { armed: view.autoMergeRequest != null, head: pr.head, mode });
  if (armed) out(armed);
  // A draft whose §4 Base checks have not all passed is not green: CI skips its required checks on a
  // draft, and the base gate keeps it in draft until they pass (base-gate.mjs finish).
  const isGreen = (v) => { const c = promotionChecks(p.pr, repo, v); return !c.why && c.red.length === 0 && !c.base.red.length && !c.base.waiting.length; };
  const green = isGreen(view);
  // A fetch that failed or ran out leaves the lag unread, so no sync is taken on stale refs.
  const fetched = sh('git', ['-C', root, 'fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`, `refs/heads/${source}:refs/remotes/origin/${source}`]);
  const log = fetched.ok ? sh('git', ['-C', root, 'log', '--first-parent', '--format=%ct', `origin/${base}..origin/${source}`]) : fetched;
  const now = Date.now();
  const bf = q.base_fix ?? null;
  const s = {
    promotion: p, feature, pr, green, base, source, mode, now,
    gatePassed: q.gate?.state === 'passed' && !!pr.head && q.gate.sha === pr.head,
    childrenDone: !ready?.open.length,
    lag: log.ok ? baseLag(log.out, now) : null,
    capH: lagCapHours(E.configValue(LAG_CAP_ROW)),
    baseFix: !!(bf?.running || bf?.start),
    gateBusy: q.gate?.state === 'running',
    merge: mergeOn(E.configValue(MERGE_ROW)),
    prodOff: prodOff(E.configValue(PROD_ROW)),
    approval: q.promotion_approval ?? null,
    carried: promotionHolds(Object.values(q.tickets ?? {}), p.since ?? null),
  };
  const d = decideOwner(s);
  if (!d) return 0;
  const r = d.record;
  const setOwner = (rec) => ownerWrite(rec.pr, JSON.stringify(rec));
  // An approval at another head or target is void: it is never merged on, and the person is asked again
  // at the new head. Nothing is written for it, so a fresh approval is never overwritten.
  const gone = d.changed ? voidApproval(s.approval, r.pr, pr.head, pr.base) : null;
  if (gone) out(`#${r.pr} promotion PR: the approval at ${String(gone.head).slice(0, 9)} into ${gone.target} is void: the PR is now at ${String(pr.head).slice(0, 9)} into ${pr.base}, so it is not merged on it`);
  if (d.changed) {
    const w = setOwner(r);
    out(w.ok ? `#${r.pr} promotion PR: owner ${r.owner}, next: ${r.next}${mode === 'shadow' ? ' (shadow)' : ''}`
      : `#${r.pr} promotion PR: its owner record could not be written (${firstLine(w.out)}) — tried again next loop`);
  }
  if (d.stale) out(staleLine(r, base, source));
  if (!d.act) return 0;
  const grant = d.by === 'approval' ? `on your approval of ${String(pr.head).slice(0, 9)} into ${pr.base}` : `on §3b Promotion merge yes, with §4 Main deploys production no`;
  if (mode === 'shadow') { out(`#${r.pr} promotion PR (shadow): would ${d.act === 'sync' ? `sync ${base} with ${source}, ${s.lag.behind} commit(s) and over ${Math.floor(s.lag.hours)} hours behind (cap ${s.capH})` : d.act === 'merge' ? `merge it into ${pr.base} at ${String(pr.head).slice(0, 9)} on the driver's merge path, ${grant}` : 'undraft it, green with the base gate passed at its head'}`); return 0; }
  // The merge itself is the driver's merge path's (promotion_pr, try_pr), with every gate a merge there
  // passes: green by desk's definition, §4 Merge holds, the merged-tree check, the grant read afresh,
  // the merge lease and log, and this grant read again (covers), pinned to the head it evaluated.
  if (d.act === 'merge') {
    if (d.changed) out(`#${r.pr} promotion PR: green at ${String(pr.head).slice(0, 9)}, handed to the merge path, ${grant}`);
    return 0;
  }
  if (d.act === 'undraft') {
    // Decided on the mirror's copy, it is taken out of draft only where one live read still shows it so.
    const v = fromCopy ? live(CONFIRM_ENV) : view;
    if (!v || v.state !== 'OPEN' || v.headRefOid !== pr.head || v.baseRefName !== pr.base || !isGreen(v)) {
      out(`#${r.pr} promotion PR: GitHub's live read does not show it open and green at ${String(pr.head).slice(0, 9)}, as the mirror's copy did, so it stays in draft — looked at again next loop`);
      return 0;
    }
    const u = readyPromotion(r.pr, repo, { what: `undrafted the promotion PR #${r.pr}, green with the base gate passed at its head` });
    if (!u.ready) { out(`#${r.pr} promotion PR: green with the base gate passed at its head, not out of draft: ${u.note}`); return 0; }
    // The gate's record says so too, as when the base gate undrafts it.
    const w = setBatch('gate.ready=true', 'gate.note=null');
    out(`#${r.pr} promotion PR: green with the base gate passed at its head, so it is out of draft${w.ok ? '' : ` (the gate's record could not say so: ${firstLine(w.out)})`}`);
    return 0;
  }
  return syncStep({ state, root, base, source, repo, r, lag: s.lag, capH: s.capH, out, setOwner });
}

// The base sync the driver owns: the default branch merged into the base in the base worktree and
// pushed, never rebased or forced (base-sync.mjs syncBase). A conflict is the pass's conflict-fix
// worker's, which its next sync starts on the same conflict.
async function syncStep({ state, root, base, source, repo, r, lag, capH, out, setOwner }) {
  const push = E.basePushGrant();
  if (!push.ok) { out(`#${r.pr} promotion PR: ${base} is ${lag.hours.toFixed(1)} hours behind ${source}, past half its ${capH}-hour cap, but config §3 ${push.key} is "${push.perm}": the pass syncs it once a person allows it`); return 0; }
  const { ensureBaseWorktree, syncBase, mergedTreeCheck } = await import('./base-sync.mjs');
  const { baseSyncSlot, openPrLookup } = await import('./preview-slot.mjs');
  // A sync already in the base worktree (the pass's, the base gate's) is left to finish: this loop skips.
  // The sync runs as the base's repair caller (lock-priority.mjs REPAIR_KEY), as the base's fix worker
  // does, so any lock it takes, the test lock's included, ranks it a base-sync caller.
  const res = withBaseSyncLock(state, base, () => {
    let q = null;
    try { q = JSON.parse(readFileSync(process.env.DESK_QUEUE, 'utf8')); } catch { return { ok: false, reason: 'error', why: 'the queue could not be read under the base-sync lock' }; }
    const busy = baseBusy(q, orchestratorHolder(state));
    if (busy) return { ok: false, reason: 'busy', why: busy };
    const was = process.env.DESK_EXIT_KEY;
    process.env.DESK_EXIT_KEY = E.baseFixKey(base);
    try {
      const wt = ensureBaseWorktree({ main: root, worktrees: E.worktreesDir(), base });
      if (!wt.ok) return { ok: false, reason: 'error', why: wt.why };
      return syncBase({ path: wt.path, base, branch: source, push: true, check: mergedTreeCheck(),
        slot: baseSyncSlot(base, { repo, openPr: openPrLookup(repo) }) });
    } finally {
      if (was === undefined) delete process.env.DESK_EXIT_KEY; else process.env.DESK_EXIT_KEY = was;
    }
  }, { waitMs: 0 });
  const lead = `#${r.pr} promotion PR: ${base} was ${lag.behind} commit(s) and ${lag.hours.toFixed(1)} hours behind ${source}, past half its ${capH}-hour cap`;
  if (res.ok) {
    // A push the base-push class took is listed under Taken for you where its standing row is yes, as
    // the base gate's and the pass's are.
    if (!res.dry && (res.merged || res.recreated)) {
      try { logTaken(state, 'base-push', push.standing, { what: res.recreated ? `recreated ${base} at ${source}'s head and pushed it` : `merged ${res.merged} commit(s) from ${source} into ${base} and pushed it` }); } catch { /* the log never undoes the push */ }
    }
    out(`${lead}: synced${res.pushed ? ', merged and pushed' : ''}`);
    return 0;
  }
  if (res.reason === 'conflict') {
    setOwner({ ...r, next: conflictStep(base, source).next, since: new Date().toISOString() });
    out(`${lead}: the merge conflicts on ${(res.files ?? []).join(', ') || 'files not listed'}, so the pass's conflict-fix worker resolves it on ${base} with a merge commit, never a force-push`);
    return 0;
  }
  out(`${lead}: not synced this loop (${res.why ?? res.reason}) — tried again next loop`);
  return 0;
}

// The person's approval of the batch's promotion PR <pr> at <head> into <target>, the commit and target
// the needs-you item showed them. Recorded only while the PR's live head and target are still those
// (as queue.mjs approve-batch --shown is), so a push or a retarget since they looked is never approved.
// -> an exit code; prints what was recorded, or why not.
const APPROVE_USAGE = 'usage: promotion-owner.mjs approve <pr> <head sha, 40 hex> <target branch>';
export function approve(prArg, headArg, targetArg, { out = console.log, err = console.error } = {}) {
  if (!/^\d+$/.test(String(prArg ?? '')) || !/^[0-9a-f]{40}$/i.test(String(headArg ?? '')) || !String(targetArg ?? '').trim()) { err(APPROVE_USAGE); return 2; }
  const pr = Number(prArg);
  let q;
  try { q = JSON.parse(readFileSync(E.queueFile(), 'utf8')); } catch (e) { err(`the batch's queue could not be read (${lastLine(e)}), so nothing was recorded`); return 1; }
  const p = q.promotion;
  const batch = E.batchName();
  if (p?.pr == null || String(p.pr) !== String(pr)) {
    err(`PR #${pr} is not the open promotion PR of ${batch ? `batch ${batch}` : 'the standing batch'} (${p?.pr != null ? `that is #${p.pr}` : 'it records none'}), so nothing was recorded${batch ? '' : ': add --batch <name> for the batch whose promotion it is'}`);
    return 1;
  }
  if (promotionFinished(p)) { err(`PR #${pr} has already merged, so nothing was recorded`); return 1; }
  const repo = E.ghRepo();
  const v = sh('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'state,headRefOid,baseRefName']);
  let view = null;
  try { view = JSON.parse(v.out); } catch { /* unread */ }
  if (!view?.headRefOid || !view?.baseRefName) { err(`PR #${pr} could not be read (${firstLine(v.out)}), so nothing was recorded`); return 1; }
  if (view.state !== 'OPEN') { err(`PR #${pr} is ${String(view.state).toLowerCase()}, so nothing was recorded`); return 1; }
  if (!sameSha(view.headRefOid, headArg) || view.baseRefName !== targetArg) {
    err(`PR #${pr} is now at ${String(view.headRefOid).slice(0, 12)} into ${view.baseRefName}, not ${String(headArg).slice(0, 12)} into ${targetArg} as you approved, so nothing was recorded: review it again at its head, then approve that`);
    return 1;
  }
  const rec = { pr, head: view.headRefOid.toLowerCase(), target: view.baseRefName, by: E.configValue('github-handle') || process.env.USER || 'person', at: new Date().toISOString() };
  const w = sh('node', [join(E.runBin(), 'queue.mjs'), 'set-batch', '--if-promotion-pr', String(pr), `promotion_approval=${JSON.stringify(rec)}`], { env: process.env });
  if (!w.ok) { err(`the approval could not be recorded (${firstLine(w.out)})`); return 1; }
  const on = mergeOn(E.configValue(MERGE_ROW));
  out(`recorded your approval of promotion PR #${pr} at ${rec.head.slice(0, 12)} into ${rec.target}: ${on
    ? 'the merge driver merges it once green, pinned to that head, and only while its head and target still match; a push or a new target voids it'
    : `but §3b Promotion merge is not yes, so the merge driver does not merge it: merge it yourself (gh pr merge ${pr} --repo ${repo} --merge --match-head-commit ${rec.head})`}`);
  return 0;
}

// The merge path's check, before each merge of the batch's promotion or epic PR <pr> at <head> into
// <target> (merge-driver.sh promotion_covered): the rows and the queue read now. Its children are read
// now too (promotionReadiness), never from the owner record, which drive writes at most once every
// PROMOTION_OWNER_SECS and keeps while the base is unread: a child requeued or added since must hold it.
// -> exit 0 to merge (stdout the grant), 1 not (stdout why).
export function covers(kind, prArg, head, target, { out = console.log } = {}) {
  let q = null;
  try { q = JSON.parse(readFileSync(process.env.DESK_QUEUE || E.queueFile(), 'utf8')); } catch (e) { out(`the queue could not be read (${lastLine(e)})`); return 1; }
  const p = q.promotion ?? {};
  if (p.pr == null || String(p.pr) !== String(prArg)) { out(`#${prArg} is not the batch's promotion PR`); return 1; }
  const ready = promotionReadiness(q);
  if (ready && !ready.ready) { out(unreadyWhy(ready)); return 1; }
  const c = mergeCovered({ kind, pr: p.pr, head, target, source: E.configValue('default-branch') || 'main',
    mode: ownerMode(E.configValue(MODE_ROW)), merge: mergeOn(E.configValue(MERGE_ROW)), prodOff: prodOff(E.configValue(PROD_ROW)),
    approval: q.promotion_approval ?? null, carried: promotionHolds(Object.values(q.tickets ?? {}), p.since ?? null) });
  out(c.ok ? (c.by === 'approval' ? `on your approval of ${String(head).slice(0, 9)} into ${target}` : c.by === 'standing' ? 'on §3b Promotion merge yes, with §4 Main deploys production no' : 'as before') : c.why);
  return c.ok ? 0 : 1;
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  drive: () => drive(),
  approve: (args) => approve(...args.slice(0, 3)),
  covers: (args) => covers(...args.slice(0, 4)),
};
if (isMain()) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error(`usage: promotion-owner.mjs drive | approve <pr> <head> <target> | covers <promotion|epic> <pr> <head> <target>`); process.exit(2); }
  process.exit(await SUBCOMMANDS[cmd](args));
}
