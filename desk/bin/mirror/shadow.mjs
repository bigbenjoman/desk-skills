// The mirror in shadow: the gate (gate.mjs pr), the pass (pass.mjs readPrStatus) and the review threads
// read (review-threads.mjs readThreads, reader 'threads', for the merge driver and the pass) keep reading
// each PR from GitHub and deciding on that live read; after each read of an open PR they compare its gate fields
// with the mirror's copy (store.mjs readPr) and log the comparison, so a report can say whether the
// mirror is safe to read instead. Nothing here is ever read for a decision.
//
//   ~/.desk-autopilot/machine/mirror-shadow/<YYYY-MM-DD>.jsonl   (DESK_MIRROR_SHADOW_DIR overrides it)
//   { at, repo, pr, reader, result: 'compared', fetched_at, age_s, fields, mismatches: [{ field, live,
//     mirror, changed_at, explained }], unjudged?: [field] }
//   { at, repo, pr, reader, result: 'skipped', skip: 'missing'|'old'|'stale', why, age_s }
//
// A copy fetched at most FRESH_S ago is compared; an older one, one the mirror marks stale (its repo not
// reconciled since the daemon started, or a write asking for a newer copy), or none at all, is logged as
// skipped. With no mirror daemon
// running, or the machine profile's github-mirror row off, nothing is logged: the read is today's.
// Comparing reads files only, never GitHub, and never throws.
//
// A mismatch's `changed_at` is the latest time the live read carries for that field's change: a check's
// completion or start, the head commit's time, a review's submission, a thread's latest comment,
// auto-merge's enabling; for the merge state and mergeability, which GitHub derives from those, the
// latest of them all. The mirror's
// age `explained` the mismatch (true) when that time is after the mirror fetched its copy, and did not
// (false) when it is before. Where the read carries no such time (draft, base and head branch, base
// and merge commit always;
// a read that asked for no checks, commits or reviews) `explained` is null, and the report counts it
// apart, as one it cannot judge.
//
// A field the read carries no data for is not compared: the head commit's time where the read's commits
// do not hold its head. Nor is a mergeability or merge state of UNKNOWN, live or stored, which GitHub
// answers while it computes them: the record lists those fields as `unjudged`, and the report counts
// them apart.
//
// The day files are the GitHub call log's (gh-calls.mjs appendRecord and readCalls), in their own folder.
//
// CLI: node mirror.mjs shadow [--hours <n>] prints the report over the last n hours (24).
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
// gate.mjs normaliseRollup comes in as `normalise` from each caller rather than imported here: gate.mjs
// loads this module from inside its own top-level await, and an import of gate.mjs back would wait on it.
import { appendRecord } from '../gh-calls.mjs';
import { ghTime as time } from '../gh-time.mjs';
import { quantile } from '../quantile.mjs';
import * as S from './store.mjs';

export const FRESH_S = 120;
export const logDir = (env = process.env) => env.DESK_MIRROR_SHADOW_DIR || join(env.HOME || homedir(), '.desk-autopilot', 'machine', 'mirror-shadow');

const latest = (...ts) => ts.flat().filter(Boolean).reduce((a, b) => (a == null || Date.parse(b) > Date.parse(a) ? b : a), null);
const entry = (c) => `${c.name}: ${c.status}/${c.conclusion ?? '-'}`;
// The mirror's stored contexts as statusCheckRollup nodes, so both sides go through normaliseRollup.
export const rollupOf =(contexts) => (contexts ?? []).map((c) => (c.kind === 'status'
  ? { __typename: 'StatusContext', context: c.name, state: c.conclusion ?? 'PENDING', targetUrl: c.url ?? null, startedAt: c.started_at ?? null, description: c.description ?? null }
  : { __typename: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion ?? null, startedAt: c.started_at ?? null, completedAt: c.completed_at ?? null, detailsUrl: c.url ?? null, workflowName: c.workflow ?? null }));

// The list fields, each item one line, so a mismatch records only the lines one side holds. A body is
// its short hash, so the log never carries one.
const digest = (s) => (s == null ? '-' : createHash('sha256').update(String(s)).digest('hex').slice(0, 8));
const workflowLine = (c) => `${c.name} <- ${c.workflow ?? '-'}`;
const reviewLine = (r) => `${r.id ?? '-'} ${r.author ?? '-'} ${r.state ?? '-'} at ${r.submitted_at ?? '-'} on ${r.commit ?? '-'} body ${digest(r.body)}`;
const threadLine = (t) => [`${t.id ?? '-'} ${t.resolved ? 'resolved' : 'open'} ${t.path ?? '-'}:${t.line ?? '-'}/${t.original_line ?? '-'}`,
  `first ${t.first?.author ?? '-'} body ${digest(t.first?.body)} review ${t.first?.review?.id ?? '-'} on ${t.first?.review?.commit ?? '-'}`,
  `latest ${t.latest?.author ?? '-'} at ${t.latest?.at ?? '-'} body ${digest(t.latest?.body)}`].join(', ');
const LIST_FIELDS = new Set(['check_workflows', 'reviews', 'threads']);
// GitHub answers UNKNOWN while it computes these, so an UNKNOWN on either side is no value to compare.
const UNKNOWN_FIELDS = new Set(['mergeable', 'merge_state']);
// gh pr view gives a list; a GraphQL payload (review-threads.mjs THREADS_QUERY) a connection's nodes.
const nodesOf = (x) => (Array.isArray(x) ? x : x?.nodes ?? []);
// A commit as gh pr view gives it ({ oid, committedDate }), or a GraphQL commits node ({ commit: { … } }).
const commitOf = (c) => c?.commit ?? c;

// The gate fields a live read carries, each { value, changed_at }, in the mirror's names: a
// `gh pr view --json …` read, or a THREADS_QUERY pullRequest. Only the fields that read asked for: the
// gate's view has no mergeable, the pass's no auto-merge, and only the threads read has review threads.
// `reviews` only where the read has every review (not latestReviews).
export function liveFields(v, normalise) {
  const has = (k) => Object.prototype.hasOwnProperty.call(v, k);
  const checks = has('statusCheckRollup') ? normalise(v.statusCheckRollup) : [];
  const checkTimes = checks.map((c) => time(c.completedAt) ?? time(c.startedAt));
  const headAt = time(nodesOf(v.commits).map(commitOf).find((c) => c?.oid && c.oid === v.headRefOid)?.committedDate);
  const reviews = nodesOf(has('reviews') ? v.reviews : v.latestReviews);
  const reviewAt = latest(reviews.map((r) => time(r?.submittedAt)));
  const anyAt = latest(checkTimes, headAt, reviewAt);
  const f = {};
  if (has('headRefOid')) f.head_sha = { value: v.headRefOid ?? null, changed_at: headAt };
  if (has('headRefName')) f.head_ref = { value: v.headRefName ?? null, changed_at: null };
  if (has('baseRefName')) f.base_ref = { value: v.baseRefName ?? null, changed_at: null };
  if (has('isDraft')) f.draft = { value: !!v.isDraft, changed_at: null };
  if (has('mergeStateStatus')) f.merge_state = { value: v.mergeStateStatus || null, changed_at: anyAt };
  if (has('mergeable')) f.mergeable = { value: v.mergeable || null, changed_at: anyAt };
  if (has('reviewDecision')) f.review_decision = { value: v.reviewDecision || null, changed_at: reviewAt };
  if (has('autoMergeRequest')) f.auto_merge = { value: !!v.autoMergeRequest, changed_at: time(v.autoMergeRequest?.enabledAt) };
  if (has('statusCheckRollup')) f.checks = { value: checks, changed_at: null };
  if (has('statusCheckRollup')) f.check_workflows = { value: checks.map(workflowLine), changed_at: latest(checkTimes) };
  if (has('baseRefOid')) f.base_sha = { value: v.baseRefOid || null, changed_at: null };
  if (has('mergeCommit')) f.merge_commit = { value: v.mergeCommit?.oid ?? null, changed_at: null };
  // Only where the read's commits hold its head: otherwise it carries no head time to compare.
  if (has('commits') && has('headRefOid') && headAt != null) f.head_at = { value: headAt, changed_at: headAt };
  if (has('reviews')) f.reviews = { value: reviews.map((r) => reviewLine(S.reviewOf(r))), changed_at: reviewAt };
  if (has('reviewThreads')) {
    const threads = nodesOf(v.reviewThreads).map(S.threadOf);
    f.threads = { value: threads.map(threadLine), changed_at: latest(threads.map((t) => time(t.latest?.at)), reviewAt) };
  }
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
    case 'check_workflows': return normalise(rollupOf(p.checks?.contexts)).map(workflowLine);
    case 'base_sha': return p.base_sha ?? null;
    case 'merge_commit': return p.merge_commit ?? null;
    case 'head_at': return time(p.head_at);
    case 'reviews': return (p.reviews ?? []).map(reviewLine);
    case 'threads': return (p.threads?.list ?? []).map(threadLine);
    default: return undefined;
  }
}

// Whether the mirror holds all of a list field, so a comparison of it means something: every check, and
// every review thread (a copy stored before threads were kept whole holds none).
const mirrorWhole = (p, field) => (field === 'checks' || field === 'check_workflows' ? p.checks?.complete !== false
  : field === 'threads' ? p.threads?.complete !== false && Array.isArray(p.threads?.list) : true);

// What differs between two lists of lines, each line on a side as many times as it is there:
// { live, mirror } the lines only that side holds.
function linesDiff(left, right) {
  const rest = [...right].sort();
  const onlyLive = [];
  for (const e of [...left].sort()) { const i = rest.indexOf(e); if (i >= 0) rest.splice(i, 1); else onlyLive.push(e); }
  return { live: onlyLive, mirror: rest };
}
// What differs between two check lists, each side as `<name>: <status>/<conclusion>` lines (a check
// on both sides as many times as it ran).
const checksDiff = (live, mirror) => linesDiff(live.map(entry), mirror.map(entry));

// Compares a live read's fields with the mirror's stored PR value `p`, fetched at `fetchedAt`.
// -> { fields, mismatches, unjudged }. The checks and the review threads are compared only where the
// mirror holds every one of them. A mergeability or merge state either side holds as UNKNOWN is not
// compared: its field goes in `unjudged`.
export function compareFields(live, p, fetchedAt, normalise) {
  const fields = [], mismatches = [], unjudged = [];
  // null where the read carries no time for the change: the report cannot say either way.
  const after = (t) => (t == null ? null : Date.parse(t) > Date.parse(fetchedAt));
  for (const [field, { value, changed_at: changedAt }] of Object.entries(live)) {
    if (!mirrorWhole(p, field)) continue;
    if (UNKNOWN_FIELDS.has(field) && (value === 'UNKNOWN' || mirrorValue(p, field, normalise) === 'UNKNOWN')) { unjudged.push(field); continue; }
    if (LIST_FIELDS.has(field)) {
      fields.push(field);
      const d = linesDiff(value, mirrorValue(p, field, normalise));
      if (d.live.length || d.mirror.length) mismatches.push({ field, live: d.live, mirror: d.mirror, changed_at: changedAt, explained: after(changedAt) });
      continue;
    }
    if (field === 'checks') {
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
  return { fields, mismatches, unjudged };
}

// Whether reads are compared now: a mirror daemon running, and not off in the machine profile. The
// gate asks GitHub for the head's commits and the reviews only then, for their change times.
export function shadowActive({ root = S.mirrorRoot(), now = Date.now(), live } = {}) {
  try {
    const m = S.readMirror(root);
    return S.daemonRunning(m, { now, ...(live ? { live } : {}) }) && m.on !== false;
  } catch { return false; }
}

// The comparison for one live read `view` of PR `n` in repo `slug` by `reader` ('gate', 'pass' or 'threads'):
// the log record, or null where none is logged (the PR not open, no mirror daemon running, or the
// mirror off). Reads files only.
export function shadowRecord({ slug, n, reader, view, normalise, root = S.mirrorRoot(), now = Date.now(), live } = {}) {
  if (!view || typeof view !== 'object') return null;
  if (view.state != null && String(view.state).toUpperCase() !== 'OPEN') return null;
  if (!shadowActive({ root, now, live })) return null;
  const base = { at: new Date(now).toISOString(), repo: slug, pr: Number(n), reader };
  const r = S.readPr(slug, n, { root, now, ...(live ? { live } : {}) });
  if (!r) return { ...base, result: 'skipped', skip: 'missing', why: 'the mirror holds no copy of this PR', age_s: null };
  if (r.stale && S.repoStale(slug, { root, now, ...(live ? { live } : {}) })) return { ...base, result: 'skipped', skip: 'stale', why: r.why, age_s: r.age_s };
  // On the exact time since the fetch: age_s is rounded, so 120.4s would read as 120.
  if (!(now - Date.parse(r.fetched_at) <= FRESH_S * 1000)) return { ...base, result: 'skipped', skip: 'old', why: `fetched ${r.age_s}s ago, over ${FRESH_S}s`, age_s: r.age_s };
  // A fresh copy the mirror still marks stale: a write has asked for a newer one, so no reader would use it.
  if (r.stale) return { ...base, result: 'skipped', skip: 'stale', why: r.why, age_s: r.age_s };
  const { fields, mismatches, unjudged } = compareFields(liveFields(view, normalise), r.value ?? {}, r.fetched_at, normalise);
  return { ...base, result: 'compared', fetched_at: r.fetched_at, age_s: r.age_s, fields, mismatches, ...(unjudged.length ? { unjudged } : {}) };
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

// -> { fields: { <field>: { compared, mismatched, explained, untimed, unjudged } }, compared, skipped: { <kind>: n },
//      checkAges: [<age_s>] }
// `untimed`: the mismatches whose read carried no change time, so the age neither explains them nor not.
// `unjudged`: the reads whose live or stored value was UNKNOWN, so the field was not compared. `checkAges`: the
// mirror's age on each read with a checks or check_workflows mismatch.
export function summarise(records) {
  const fields = {}, skipped = {}, checkAges = [];
  const row = (f) => (fields[f] ??= { compared: 0, mismatched: 0, explained: 0, untimed: 0, unjudged: 0 });
  let compared = 0;
  for (const r of records) {
    if (r?.result === 'skipped') { skipped[r.skip ?? 'unknown'] = (skipped[r.skip ?? 'unknown'] ?? 0) + 1; continue; }
    if (r?.result !== 'compared') continue;
    compared++;
    for (const f of r.fields ?? []) row(f).compared++;
    for (const f of r.unjudged ?? []) row(f).unjudged++;
    for (const x of r.mismatches ?? []) {
      row(x.field).mismatched++;
      if (x.explained) fields[x.field].explained++;
      else if (x.explained === null) fields[x.field].untimed++;
    }
    if (Number.isFinite(r.age_s) && (r.mismatches ?? []).some((x) => x.field === 'checks' || x.field === 'check_workflows')) checkAges.push(r.age_s);
  }
  return { fields, compared, skipped, checkAges };
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(2)}%` : '-');
// The report's lines: per field the comparisons, mismatches, mismatch rate, how many of them the
// mirror's age explains, how many carried no time to judge by, and how many reads were not compared
// for an UNKNOWN; then the reads skipped, by why, and the mirror's lag on mismatched check reads.
export function reportLines(records, { from, to, dir = '' } = {}) {
  const s = summarise(records);
  const skips = Object.values(s.skipped).reduce((a, b) => a + b, 0);
  const lines = [`Mirror shadow comparisons from ${from.toISOString()} to ${to.toISOString()}${dir ? `, from ${dir}` : ''}`,
    `${s.compared} read${s.compared === 1 ? '' : 's'} compared, ${skips} skipped${skips ? ` (${Object.entries(s.skipped).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}`];
  const names = Object.keys(s.fields).sort();
  if (!names.length) return [...lines, '', 'No comparisons in this window.'];
  const rows = [['field', 'compared', 'mismatched', 'rate', 'explained by age', 'no change time', 'unknown'],
    ...names.map((f) => { const x = s.fields[f]; return [f, String(x.compared), String(x.mismatched), pct(x.mismatched, x.compared), String(x.explained), String(x.untimed), String(x.unjudged)]; })];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const n = s.checkAges.length;
  const lag = n ? `Check-run lag: the mirror's age on the ${n} read${n === 1 ? '' : 's'} with a checks mismatch, median ${Math.round(quantile(s.checkAges, 0.5))}s, p90 ${Math.round(quantile(s.checkAges, 0.9))}s`
    : 'Check-run lag: no read with a checks mismatch';
  return [...lines, '', ...rows.map((r) => r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd()), '', lag];
}
