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
// merges it as a child), so the driver only records it. Merging a promotion PR stays out of this.
//
// `since` is when the owner, the next step or the PR's head last changed. One unchanged for
// OWNER_STALE_H hours, on a step that is the owner's to take (`owned`; children still to merge into the
// base are not), is one needs-you item naming the owner and the step (needs-you.mjs ownerItems). The
// driver clears the record once the PR merges or closes, or the row is off.
//
// While the feature batch's children are not all merged into the base (gate.mjs promotionReadiness, the
// answer the driver's epic PR hold and `gate.mjs may-arm` read too), an auto-merge armed on its promotion
// PR would land the half-finished epic once its required checks pass, so the driver turns it off
// (armedStep): drive prints a `disarm` line, which merge-driver.sh's disarm takes. Once every child is
// through, an armed auto-merge is left alone. An epic PR's is merge-driver.sh epic_pr's, which holds it.
//
// Config §3b "Promotion owner" is off, shadow or on: off clears the record and does nothing else;
// shadow records the owner and logs each step it would take, the disarm included, taking none and
// raising no item; on takes them. Unset is shadow.
//
//   node promotion-owner.mjs drive      one driver loop's look at the batch's promotion PR; prints the
//                                       lines for the driver's log, and `disarm\t<pr>\t<head>\t<why>` for
//                                       an armed auto-merge the driver turns off. Reads DESK_QUEUE and DESK_STATE.
import { readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { lock, unlock } from './dir-lock.mjs';
import { execGit } from './remote-git.mjs';
import { lastPromotionRecorded, orchestratorHolder } from './batches.mjs';
import { normaliseRollup, parseStateChecks, promotionReadiness, unreadyWhy } from './gate.mjs';
import { baseGateRed, baseChecksHold } from './pass/base-gate.mjs';
import { logTaken } from './standing.mjs';

export const OWNER_STALE_H = 24;
export const DEFAULT_LAG_CAP_H = 24;
export const MODE_ROW = 'promotion-owner';
export const LAG_CAP_ROW = 'promotion-lag-cap';
const HOUR = 3_600_000;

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
//   base, source, mode, now
// -> null with no open PR, else { record, act: 'sync' | 'undraft' | null, stale, changed }
export function decideOwner(s) {
  const p = s.promotion ?? {};
  if (p.pr == null || promotionFinished(p) || s.pr?.state !== 'OPEN') return null;
  const prev = p.owner?.pr === p.pr ? p.owner : null;
  const owner = prev?.owner ?? (s.feature ? 'driver' : 'pass');
  // A feature promotion whose lag could not be read (a fetch that failed or ran out) takes no step this
  // loop and keeps the one recorded, its since included: a sync that is due must not read as no lag.
  const unread = s.feature && !s.lag;
  const fresh = s.feature ? featureStep(s, prev) : epicStep(s);
  const step = unread ? (prev ? { next: prev.next, owned: prev.owned } : { ...fresh, act: null }) : fresh;
  const head = s.pr.head ?? null;
  const same = prev && prev.owner === owner && prev.next === step.next && (prev.head ?? null) === head;
  const since = same ? prev.since : new Date(s.now).toISOString();
  const record = { pr: p.pr, owner, next: step.next, owned: step.owned, head, since, mode: s.mode };
  const stale = !!staleOwner({ promotion: { ...p, owner: record } }, s.now);
  const changed = !prev || !same || prev.owned !== step.owned || prev.mode !== s.mode;
  return { record, act: step.act ?? null, stale, changed };
}

// The promotion has landed: merged_at set, or the pass recorded its PR among the merged promotions
// (batches.mjs lastPromotionRecorded, as feature mode writes it). Its owner record is then cleared.
export const promotionFinished = (p) => !!p?.merged_at || lastPromotionRecorded({ promotion: p });

// The step a sync that conflicted leaves: the conflict-fix worker's merge on the base.
export const conflictStep = (base, source) => ({ next: `a conflict-fix worker merges ${source} into ${base}`, owned: true });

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
    if (!s.gatePassed) return { next: 'the base gate passes at its head', owned: true };
    if (!s.green) return { next: 'its checks go green at its head', owned: true };
    return { next: 'undraft it', owned: true, act: 'undraft' };
  }
  return s.green ? { next: 'a person merges it', owned: true } : { next: 'its checks go green at its head', owned: true };
}

// An epic PR, which the pass opens, reviews and undrafts, and the driver merges as it merges a child.
function epicStep(s) {
  if (s.pr.isDraft) return { next: 'a clean review stands at its head', owned: true };
  return s.green ? { next: 'the merge driver merges it', owned: true } : { next: 'its checks go green at its head', owned: true };
}

// A feature batch's promotion PR with auto-merge armed while promotionReadiness `r` says its children are
// not all through: under "Promotion owner" on, a disarm for the driver to take; in shadow, the line saying
// it would. -> null (not a feature's promotion PR, ready, nothing armed, or off), or { disarm, line }:
// with disarm, line is drive's `disarm` line.
export function armedStep(r, { armed, head, mode }) {
  if (r?.kind !== 'promotion' || r.ready || !armed || mode === 'off') return null;
  const why = `promotion PR, ${unreadyWhy(r)}`;
  if (mode === 'shadow') return { disarm: false, line: `#${r.pr} promotion PR (shadow): would disarm its auto-merge: ${why}` };
  return { disarm: true, line: ['disarm', r.pr, head ?? '', why].join('\t') };
}

// The queue's owner record once it is one needs-you item: under "Promotion owner" on, for the open PR
// it was written for, on a step the owner's to take, unmoved for OWNER_STALE_H hours. -> the record
// with `hours` it has stood, or null.
export function staleOwner(q, now = Date.now()) {
  const p = q?.promotion, o = p?.owner;
  if (!o || o.pr == null || o.pr !== p.pr || promotionFinished(p) || o.mode !== 'on' || !o.owned) return null;
  const since = Date.parse(o.since);
  if (!(now - since >= OWNER_STALE_H * HOUR)) return null;
  return { ...o, hours: Math.floor((now - since) / HOUR) };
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
  const v = sh('gh', ['pr', 'view', String(p.pr), '--repo', repo, '--json', 'state,isDraft,headRefOid,statusCheckRollup,autoMergeRequest']);
  let view = null, pr = null;
  try { view = JSON.parse(v.out); pr = { state: view.state, isDraft: view.isDraft === true, head: view.headRefOid ?? null }; } catch { /* unread */ }
  if (!pr) { out(`#${p.pr} promotion PR: could not be read for its owner record — tried again next loop`); return 0; }
  if (pr.state !== 'OPEN') return clear(`#${p.pr} is ${String(pr.state).toLowerCase()}`);
  const feature = q.feature === true;
  const ready = promotionReadiness(q);
  const armed = armedStep(ready, { armed: view.autoMergeRequest != null, head: pr.head, mode });
  if (armed) out(armed.line);
  const checks = promotionChecks(p.pr, repo, view);
  // A draft whose §4 Base checks have not all passed is not green: CI skips its required checks on a
  // draft, and the base gate keeps it in draft until they pass (base-gate.mjs finish).
  const green = !checks.why && checks.red.length === 0 && !checks.base.red.length && !checks.base.waiting.length;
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
  };
  const d = decideOwner(s);
  if (!d) return 0;
  const r = d.record;
  const setOwner = (rec) => ownerWrite(rec.pr, JSON.stringify(rec));
  if (d.changed) {
    const w = setOwner(r);
    out(w.ok ? `#${r.pr} promotion PR: owner ${r.owner}, next: ${r.next}${mode === 'shadow' ? ' (shadow)' : ''}`
      : `#${r.pr} promotion PR: its owner record could not be written (${firstLine(w.out)}) — tried again next loop`);
  }
  if (d.stale) out(staleLine(r, base, source));
  if (!d.act) return 0;
  if (mode === 'shadow') { out(`#${r.pr} promotion PR (shadow): would ${d.act === 'sync' ? `sync ${base} with ${source}, ${s.lag.behind} commit(s) and over ${Math.floor(s.lag.hours)} hours behind (cap ${s.capH})` : 'undraft it, green with the base gate passed at its head'}`); return 0; }
  if (d.act === 'undraft') {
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

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'drive') { console.error('usage: promotion-owner.mjs drive'); process.exit(2); }
  process.exit(await drive());
}
