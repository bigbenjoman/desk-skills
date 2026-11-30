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
// checks pass as the base gate reads them and the gate passed at its head. An epic PR is the pass's (it
// opens, reviews and undrafts it; the driver merges it as a child), so the driver only records it.
// Merging a promotion PR stays out of this.
//
// `since` is when the owner, the next step or the PR's head last changed. One unchanged for
// OWNER_STALE_H hours, on a step that is the owner's to take (`owned`; children still to merge into the
// base are not), is one needs-you item naming the owner and the step (needs-you.mjs ownerItems). The
// record goes once the PR merges or closes, or the row is off.
//
// Config §3b "Promotion owner" is off, shadow or on: off clears the record and does nothing else;
// shadow records the owner and logs each step it would take, taking none and raising no item; on takes
// them. Unset is shadow.
//
//   node promotion-owner.mjs drive      one driver loop's look at the batch's promotion PR; prints the
//                                       lines for the driver's log. Reads DESK_QUEUE and DESK_STATE.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as E from './desk-env.mjs';
import { lock, unlock } from './dir-lock.mjs';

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
//   green        it passes gate.mjs's green at its head
//   gatePassed   the base gate passed at its head (queue gate: passed, sha the head)
//   childrenDone every child has merged into the base or left the batch
//   lag          baseLag, or null unread;  capH  the lag cap in hours
//   baseFix      a base conflict fix is open (base_fix running, or a try due to start)
//   gateBusy     the base gate is running in the base worktree
//   base, source, mode, now
// -> null with no open PR, else { record, act: 'sync' | 'undraft' | null, stale, changed }
export function decideOwner(s) {
  const p = s.promotion ?? {};
  if (p.pr == null || p.merged_at || s.pr?.state !== 'OPEN') return null;
  const prev = p.owner?.pr === p.pr ? p.owner : null;
  const owner = prev?.owner ?? (s.feature ? 'driver' : 'pass');
  const step = s.feature ? featureStep(s) : epicStep(s);
  const head = s.pr.head ?? null;
  const same = prev && prev.owner === owner && prev.next === step.next && (prev.head ?? null) === head;
  const since = same ? prev.since : new Date(s.now).toISOString();
  const record = { pr: p.pr, owner, next: step.next, owned: step.owned, head, since, mode: s.mode };
  const stale = s.mode === 'on' && step.owned && s.now - Date.parse(since) >= OWNER_STALE_H * HOUR;
  const changed = !prev || !same || prev.owned !== step.owned || prev.mode !== s.mode;
  return { record, act: step.act ?? null, stale, changed };
}

// A feature batch's promotion PR, which the driver owns.
function featureStep(s) {
  const { base, source } = s;
  if (s.baseFix) return { next: `a conflict-fix worker merges ${source} into ${base}`, owned: true };
  if (s.lag && s.lag.behind > 0 && s.lag.hours > s.capH / 2) {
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

// The queue's owner record once it is one needs-you item: under "Promotion owner" on, for the open PR
// it was written for, on a step the owner's to take, unmoved for OWNER_STALE_H hours. -> the record
// with `hours` it has stood, or null.
export function staleOwner(q, now = Date.now()) {
  const p = q?.promotion, o = p?.owner;
  if (!o || o.pr == null || o.pr !== p.pr || p.merged_at || o.mode !== 'on' || !o.owned) return null;
  const since = Date.parse(o.since);
  if (!(now - since >= OWNER_STALE_H * HOUR)) return null;
  return { ...o, hours: Math.floor((now - since) / HOUR) };
}
// Who the owner is, in words.
export const ownerWords = (owner) => (owner === 'driver' ? 'the merge driver' : owner === 'pass' ? 'the pass' : owner);

// The driver log's line for a stale owner record.
export const staleLine = (r, base, source, now = Date.now()) => `#${r.pr} promotion PR (${base} → ${source}) STALE: its owner, ${ownerWords(r.owner)}, has not moved it for ${Math.floor((now - Date.parse(r.since)) / HOUR)} hours; next: ${r.next} — needs-you lists it`;

// ---- the driver's look ---------------------------------------------------------------------------
const sh = (cmd, args, opts = {}) => {
  try { return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim() }; }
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

async function drive(out = console.log) {
  const mode = ownerMode(E.configValue(MODE_ROW));
  if (mode === 'off') return 0;
  const qf = process.env.DESK_QUEUE;
  const state = process.env.DESK_STATE;
  let q;
  try { q = JSON.parse(readFileSync(qf, 'utf8')); } catch { return 0; }
  const p = q.promotion;
  const base = q.base, source = E.configValue('default-branch') || 'main';
  if (p?.pr == null || p.merged_at || !base || base === source) return 0;
  const repo = process.env.DESK_GH_REPO;
  const root = process.env.DESK_REPO_ROOT || process.cwd();
  const v = sh('gh', ['pr', 'view', String(p.pr), '--repo', repo, '--json', 'state,isDraft,headRefOid']);
  let pr = null;
  try { const j = JSON.parse(v.out); pr = { state: j.state, isDraft: j.isDraft === true, head: j.headRefOid ?? null }; } catch { /* unread */ }
  if (!pr) { out(`#${p.pr} promotion PR: could not be read for its owner record — tried again next loop`); return 0; }
  if (pr.state !== 'OPEN') return 0;
  const feature = q.feature === true;
  const g = sh('node', [join(E.runBin(), 'gate.mjs'), 'pr', String(p.pr), '--repo', repo]);
  let green = false;
  try { green = JSON.parse(g.out)?.gate?.state === 'pass'; } catch { /* unread: not green */ }
  const { childDone } = await import('./batch-state.mjs');
  sh('git', ['-C', root, 'fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`, `refs/heads/${source}:refs/remotes/origin/${source}`]);
  const log = sh('git', ['-C', root, 'log', '--first-parent', '--format=%ct', `origin/${base}..origin/${source}`]);
  const now = Date.now();
  const bf = q.base_fix ?? null;
  const s = {
    promotion: p, feature, pr, green, base, source, mode, now,
    gatePassed: q.gate?.state === 'passed' && !!pr.head && q.gate.sha === pr.head,
    childrenDone: Object.values(q.tickets ?? {}).every((t) => childDone(t)),
    lag: log.ok ? baseLag(log.out, now) : null,
    capH: lagCapHours(E.configValue(LAG_CAP_ROW)),
    baseFix: !!(bf?.running || bf?.start),
    gateBusy: q.gate?.state === 'running',
  };
  const d = decideOwner(s);
  if (!d) return 0;
  const r = d.record;
  const setOwner = (rec) => sh('node', [join(E.runBin(), 'queue.mjs'), 'set-batch', `promotion.owner=${JSON.stringify(rec)}`], { env: process.env });
  if (d.changed) {
    const w = setOwner(r);
    out(w.ok ? `#${r.pr} promotion PR: owner ${r.owner}, next: ${r.next}${mode === 'shadow' ? ' (shadow)' : ''}`
      : `#${r.pr} promotion PR: its owner record could not be written (${firstLine(w.out)}) — tried again next loop`);
  }
  if (d.stale) out(staleLine(r, base, source));
  if (!d.act) return 0;
  if (mode === 'shadow') { out(`#${r.pr} promotion PR (shadow): would ${d.act === 'sync' ? `sync ${base} with ${source}, ${s.lag.behind} commit(s) and over ${Math.floor(s.lag.hours)} hours behind (cap ${s.capH})` : 'undraft it, green with the base gate passed at its head'}`); return 0; }
  if (d.act === 'undraft') {
    const perm = E.permission('pr-ready');
    if (perm !== 'yes') { out(`#${r.pr} promotion PR: green with the base gate passed at its head, but config §3 ${E.permissionKey('pr-ready')} is "${perm}": a person undrafts it`); return 0; }
    const u = sh('gh', ['pr', 'ready', String(r.pr), '--repo', repo]);
    out(u.ok ? `#${r.pr} promotion PR: green with the base gate passed at its head, so it is out of draft`
      : `#${r.pr} promotion PR: gh pr ready failed (${firstLine(u.out)}) — tried again next loop`);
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
  const res = withBaseSyncLock(state, base, () => {
    const wt = ensureBaseWorktree({ main: root, worktrees: E.worktreesDir(), base });
    if (!wt.ok) return { ok: false, reason: 'error', why: wt.why };
    return syncBase({ path: wt.path, base, branch: source, push: true, check: mergedTreeCheck(),
      slot: baseSyncSlot(base, { repo, openPr: openPrLookup(repo) }) });
  }, { waitMs: 0 });
  const lead = `#${r.pr} promotion PR: ${base} was ${lag.behind} commit(s) and ${lag.hours.toFixed(1)} hours behind ${source}, past half its ${capH}-hour cap`;
  if (res.ok) { out(`${lead}: synced${res.pushed ? ', merged and pushed' : ''}`); return 0; }
  if (res.reason === 'conflict') {
    setOwner({ ...r, next: `a conflict-fix worker merges ${source} into ${base}`, since: new Date().toISOString() });
    out(`${lead}: the merge conflicts on ${(res.files ?? []).join(', ') || 'files not listed'}, so the pass's conflict-fix worker resolves it on ${base} with a merge commit, never a force-push`);
    return 0;
  }
  out(`${lead}: not synced this loop (${res.why ?? res.reason}) — tried again next loop`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== 'drive') { console.error('usage: promotion-owner.mjs drive'); process.exit(2); }
  process.exit(await drive());
}
