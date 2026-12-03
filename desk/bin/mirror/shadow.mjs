// The mirror in shadow: the gate (gate.mjs pr) and the pass (pass.mjs readPrStatus) keep reading each PR
// from GitHub and deciding on that live read; after each read of an open PR they compare its gate fields
// with the mirror's copy (store.mjs readPr) and log the comparison, so a report can say whether the
// mirror is safe to read instead (DS-1248). Nothing here is ever read for a decision.
//
//   ~/.desk-autopilot/machine/mirror-shadow/<YYYY-MM-DD>.jsonl   (DESK_MIRROR_SHADOW_DIR overrides it)
//   { at, repo, pr, reader, result: 'compared', fetched_at, age_s, fields, mismatches: [{ field, live,
//     mirror, changed_at, explained }] }
//   { at, repo, pr, reader, result: 'skipped', skip: 'missing'|'old'|'stale', why, age_s }
//
// A copy fetched at most FRESH_S ago is compared; an older one, one the mirror marks stale (its repo not
// reconciled since the daemon started), or none at all, is logged as skipped. With no mirror daemon
// running, or the machine profile's github-mirror row off, nothing is logged: the read is today's.
// Comparing reads files only, never GitHub, and never throws.
//
// A mismatch's `changed_at` is the latest time the live read carries for that field's change: a check's
// completion or start, the head commit's time, a review's submission, auto-merge's enabling; for the
// merge state and mergeability, which GitHub derives from those, the latest of them all. The mirror's
// age `explained` the mismatch when that time is after the mirror fetched its copy. A field with no
// such time (draft, base, head branch) is never explained.
//
// CLI: node mirror.mjs shadow [--hours <n>] prints the report over the last n hours (24).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
// gate.mjs normaliseRollup comes in as `normalise` from each caller rather than imported here: gate.mjs
// loads this module from inside its own top-level await, and an import of gate.mjs back would wait on it.
import { localDay } from '../machine.mjs';
import * as S from './store.mjs';

export const FRESH_S = 120;
export const KEEP_DAYS = 14;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
export const logDir = (env = process.env) => env.DESK_MIRROR_SHADOW_DIR || join(env.HOME || homedir(), '.desk-autopilot', 'machine', 'mirror-shadow');

// gh's unset time is 0001-01-01.
const time = (s) => (s && !String(s).startsWith('0001-') ? s : null);
const latest = (...ts) => ts.flat().filter(Boolean).reduce((a, b) => (a == null || Date.parse(b) > Date.parse(a) ? b : a), null);
const entry = (c) => `${c.name}: ${c.status}/${c.conclusion ?? '-'}`;
const sortedEntries = (checks) => checks.map(entry).sort();
// The mirror's stored contexts as statusCheckRollup nodes, so both sides go through normaliseRollup.
const rollupOf = (contexts) => (contexts ?? []).map((c) => (c.kind === 'status'
  ? { __typename: 'StatusContext', context: c.name, state: c.conclusion ?? 'PENDING', targetUrl: c.url ?? null, startedAt: c.started_at ?? null }
  : { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion ?? null, startedAt: c.started_at ?? null, completedAt: c.completed_at ?? null, detailsUrl: c.url ?? null }));

// The gate fields a live `gh pr view --json …` read carries, each { value, changed_at }, in the
// mirror's names. Only the fields that read asked for: the gate's view has no mergeable, the pass's
// no auto-merge.
export function liveFields(v, normalise) {
  const checks = normalise(v.statusCheckRollup);
  const checkTimes = checks.map((c) => time(c.completedAt) ?? time(c.startedAt));
  const headAt = time((v.commits ?? []).find((c) => c?.oid && c.oid === v.headRefOid)?.committedDate);
  const reviewAt = latest((v.reviews ?? v.latestReviews ?? []).map((r) => time(r?.submittedAt)));
  const anyAt = latest(checkTimes, headAt, reviewAt);
  const f = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(v, k);
  if (has('headRefOid')) f.head_sha = { value: v.headRefOid ?? null, changed_at: headAt };
  if (has('headRefName')) f.head_ref = { value: v.headRefName ?? null, changed_at: null };
  if (has('baseRefName')) f.base_ref = { value: v.baseRefName ?? null, changed_at: null };
  if (has('isDraft')) f.draft = { value: !!v.isDraft, changed_at: null };
  if (has('mergeStateStatus')) f.merge_state = { value: v.mergeStateStatus || null, changed_at: anyAt };
  if (has('mergeable')) f.mergeable = { value: v.mergeable || null, changed_at: anyAt };
  if (has('reviewDecision')) f.review_decision = { value: v.reviewDecision || null, changed_at: reviewAt };
  if (has('autoMergeRequest')) f.auto_merge = { value: !!v.autoMergeRequest, changed_at: time(v.autoMergeRequest?.enabledAt) };
  if (has('statusCheckRollup')) f.checks = { value: checks, changed_at: null };
  return f;
}

// The same fields of the mirror's stored PR (prOf's shape).
function mirrorValue(p, field, normalise) {
  switch (field) {
    case 'head_sha': return p.head_sha ?? null;
    case 'head_ref': return p.head_ref ?? null;
    case 'base_ref': return p.base_ref ?? null;
    case 'draft': return !!p.draft;
    case 'merge_state': return p.merge_state || null;
    case 'mergeable': return p.mergeable || null;
    case 'review_decision': return p.review_decision || null;
    case 'auto_merge': return !!p.auto_merge;
    case 'checks': return normalise(rollupOf(p.checks?.contexts));
    default: return undefined;
  }
}

// What differs between two check lists, each side as `<name>: <status>/<conclusion>` lines (a check
// on both sides as many times as it ran): { live, mirror } the lines only that side holds.
function checksDiff(live, mirror) {
  const left = sortedEntries(live), right = sortedEntries(mirror);
  const rest = [...right];
  const onlyLive = [];
  for (const e of left) { const i = rest.indexOf(e); if (i >= 0) rest.splice(i, 1); else onlyLive.push(e); }
  return { live: onlyLive, mirror: rest };
}

// Compares a live read's fields with the mirror's stored PR value `p`, fetched at `fetchedAt`.
// -> { fields, mismatches }. The checks are compared only where the mirror holds every one of them.
export function compareFields(live, p, fetchedAt, normalise) {
  const fields = [], mismatches = [];
  const after = (t) => t != null && Date.parse(t) > Date.parse(fetchedAt);
  for (const [field, { value, changed_at: changedAt }] of Object.entries(live)) {
    if (field === 'checks') {
      if (p.checks?.complete === false) continue;
      fields.push(field);
      const d = checksDiff(value, mirrorValue(p, field, normalise));
      if (!d.live.length && !d.mirror.length) continue;
      // The latest time a live check the mirror does not hold finished or started.
      const at = latest(value.filter((c) => d.live.includes(entry(c))).map((c) => time(c.completedAt) ?? time(c.startedAt)));
      mismatches.push({ field, live: d.live, mirror: d.mirror, changed_at: at, explained: after(at) });
      continue;
    }
    fields.push(field);
    const m = mirrorValue(p, field, normalise);
    if (JSON.stringify(m) === JSON.stringify(value)) continue;
    mismatches.push({ field, live: value, mirror: m, changed_at: changedAt, explained: after(changedAt) });
  }
  return { fields, mismatches };
}

// The comparison for one live read `view` of PR `n` in repo `slug` by `reader` ('gate' or 'pass'):
// the log record, or null where none is logged (the PR not open, no mirror daemon running, or the
// mirror off). Reads files only.
export function shadowRecord({ slug, n, reader, view, normalise, root = S.mirrorRoot(), now = Date.now(), live } = {}) {
  if (!view || typeof view !== 'object') return null;
  if (view.state != null && String(view.state).toUpperCase() !== 'OPEN') return null;
  const m = S.readMirror(root);
  if (!S.daemonRunning(m, { now, ...(live ? { live } : {}) }) || m.on === false) return null;
  const base = { at: new Date(now).toISOString(), repo: slug, pr: Number(n), reader };
  const r = S.readPr(slug, n, { root, now, ...(live ? { live } : {}) });
  if (!r) return { ...base, result: 'skipped', skip: 'missing', why: 'the mirror holds no copy of this PR', age_s: null };
  if (r.stale && S.repoStale(slug, { root, now, ...(live ? { live } : {}) })) return { ...base, result: 'skipped', skip: 'stale', why: r.why, age_s: r.age_s };
  if (r.age_s > FRESH_S) return { ...base, result: 'skipped', skip: 'old', why: `fetched ${r.age_s}s ago, over ${FRESH_S}s`, age_s: r.age_s };
  const { fields, mismatches } = compareFields(liveFields(view, normalise), r.value ?? {}, r.fetched_at, normalise);
  return { ...base, result: 'compared', fetched_at: r.fetched_at, age_s: r.age_s, fields, mismatches };
}

// Adds `rec` to its day's file; a day's first line removes files older than KEEP_DAYS. Never throws.
export function appendRecord(rec, dir = logDir(), now = new Date()) {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${localDay(now)}.jsonl`);
    const fresh = !existsSync(file);
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
    if (fresh) {
      const cut = localDay(new Date(now.getTime() - KEEP_DAYS * 86400000));
      for (const f of readdirSync(dir)) {
        const d = DAY_FILE.exec(f);
        if (d && d[1] < cut) try { unlinkSync(join(dir, f)); } catch { /* the next day tries again */ }
      }
    }
    return true;
  } catch { return false; }
}

// The gate's and the pass's call, `repo` a slug or owner/name: compares and logs, and returns the
// record (null where none). Never throws, so a live read is never held up by its shadow.
export function shadowRead({ repo, n, reader, view, normalise, root, now, dir, live } = {}) {
  try {
    const rec = shadowRecord({ slug: S.slugOf(repo), n, reader, view, normalise, root: root ?? S.mirrorRoot(), now: now ?? Date.now(), live });
    if (rec) appendRecord(rec, dir ?? logDir(), new Date(Date.parse(rec.at)));
    return rec;
  } catch { return null; }
}

// ---- the report --------------------------------------------------------------------------------------

// Every record in `dir` with `from` <= at < `to`.
export function readRecords(dir, from, to) {
  const days = new Set();
  for (let t = from.getTime() - 86400000; t <= to.getTime() + 86400000; t += 86400000) days.add(localDay(new Date(t)));
  const out = [];
  for (const day of [...days].sort()) {
    let text;
    try { text = readFileSync(join(dir, `${day}.jsonl`), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let r;
      try { r = JSON.parse(l); } catch { continue; }
      const at = Date.parse(r?.at);
      if (at >= from.getTime() && at < to.getTime()) out.push(r);
    }
  }
  return out;
}

// -> { fields: { <field>: { compared, mismatched, explained } }, compared, skipped: { <kind>: n } }
export function summarise(records) {
  const fields = {}, skipped = {};
  let compared = 0;
  for (const r of records) {
    if (r?.result === 'skipped') { skipped[r.skip ?? 'unknown'] = (skipped[r.skip ?? 'unknown'] ?? 0) + 1; continue; }
    if (r?.result !== 'compared') continue;
    compared++;
    for (const f of r.fields ?? []) fields[f] ??= { compared: 0, mismatched: 0, explained: 0 };
    for (const f of r.fields ?? []) fields[f].compared++;
    for (const x of r.mismatches ?? []) {
      fields[x.field] ??= { compared: 0, mismatched: 0, explained: 0 };
      fields[x.field].mismatched++;
      if (x.explained) fields[x.field].explained++;
    }
  }
  return { fields, compared, skipped };
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(2)}%` : '-');
// The report's lines: per field the comparisons, mismatches, mismatch rate and how many of them the
// mirror's age explains; then the reads skipped, by why.
export function reportLines(records, { from, to, dir = '' } = {}) {
  const s = summarise(records);
  const skips = Object.values(s.skipped).reduce((a, b) => a + b, 0);
  const lines = [`Mirror shadow comparisons from ${from.toISOString()} to ${to.toISOString()}${dir ? `, from ${dir}` : ''}`,
    `${s.compared} read${s.compared === 1 ? '' : 's'} compared, ${skips} skipped${skips ? ` (${Object.entries(s.skipped).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}`];
  const names = Object.keys(s.fields).sort();
  if (!names.length) return [...lines, '', 'No comparisons in this window.'];
  const rows = [['field', 'compared', 'mismatched', 'rate', 'explained by age'],
    ...names.map((f) => { const x = s.fields[f]; return [f, String(x.compared), String(x.mismatched), pct(x.mismatched, x.compared), String(x.explained)]; })];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return [...lines, '', ...rows.map((r) => r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd())];
}
