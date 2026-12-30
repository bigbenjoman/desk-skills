// The mirror in shadow: the gate (gate.mjs pr), the pass (pass.mjs readPrStatus) and the review threads
// read (review-threads.mjs readThreads, reader 'threads', for the merge driver and the pass) keep reading
// each PR from GitHub and deciding on that live read; after each read of an open PR they compare its gate fields
// with the mirror's copy (store.mjs readPr) and log the comparison, so a report can say whether the
// mirror is safe to read instead. Nothing here is ever read for a decision.
//
//   ~/.desk-autopilot/machine/mirror-shadow/<YYYY-MM-DD>.jsonl   (DESK_MIRROR_SHADOW_DIR overrides it)
//   { at, repo, pr, reader, result: 'compared', fetched_at, age_s, fields, mismatches: [{ field, live,
//     mirror, changed_at, explained, lacked? }], unjudged?: [field] }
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
// a read that asked for no checks, commits or reviews) `explained` is null. The checks are `explained` only
// where every one that differs started or finished after the fetch, and `lacked` names those the mirror
// holds as passed and GitHub does not (running, queued, failed or missing), whatever their age.
//
// The report counts a mismatch as harmful, one that could mislead desk, where a pass is `lacked` or the age
// does not explain it (`explained` false or null), and the rest as delayed. The mirror passes while every
// field of every repo is under HARMFUL_RATE harmful and no repo had over SKIPPED_SHARE of its reads skipped.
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
// gate.mjs normaliseRollup, latestPerCheck and requiredPasses come in as `normalise`, `latest` and `passes` from
// each caller that reads checks rather than imported here: gate.mjs loads this module from inside its own
// top-level await, and an import of gate.mjs back would wait on it.
import { appendRecord } from '../gh-calls.mjs';
import { ghTime as time } from '../gh-time.mjs';
import { quantile } from '../quantile.mjs';
import * as S from './store.mjs';

export const FRESH_S = 120;
export const HARMFUL_RATE = 0.01;
export const SKIPPED_SHARE = 0.5;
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
const LIST_FIELDS = new Set(['reviews', 'threads']);
// The fields whose value is the checks themselves, each compared by its line.
const CHECK_LINES = { checks: entry, check_workflows: workflowLine };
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
  if (has('statusCheckRollup')) f.check_workflows = { value: checks, changed_at: null };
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
    case 'checks':
    case 'check_workflows': return normalise(rollupOf(p.checks?.contexts));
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
// The checks whose latest run the mirror holds as passed and GitHub does not.
function lackedPasses(live, mirror, latestRuns, passes) {
  const names = (checks) => latestRuns(checks).filter(passes).map((c) => c.name);
  return [...new Set(linesDiff(names(live), names(mirror)).mirror)];
}
// The live checks behind `lines`, those only the live side holds, as { name, at }: as many of each line as it
// has there. Where more checks share a line, the ones the mirror holds by job are left out first, then the oldest.
function newChecks(live, mirror, lines, lineOf) {
  const job = (c) => `${c.jobId} ${lineOf(c)}`;
  const held = new Set(mirror.filter((c) => c.jobId).map(job));
  const left = [...lines];
  return live.map((c) => ({ name: c.name, at: time(c.completedAt) ?? time(c.startedAt), line: lineOf(c), held: held.has(job(c)) }))
    .sort((a, b) => a.held - b.held || (Date.parse(b.at) || Infinity) - (Date.parse(a.at) || Infinity) || 0)
    .filter(({ line }) => { const i = left.indexOf(line); if (i >= 0) left.splice(i, 1); return i >= 0; });
}
// What differs between two check lists by `lineOf`: linesDiff's sides, `changed_at` the latest time a live
// check the mirror does not hold finished or started, and `explained`: true where every check that differs
// did so after the fetch, false where one did before it, null where one carries no time (a check only the
// mirror holds has none).
function checksDiff(live, mirror, lineOf, after) {
  const d = linesDiff(live.map(lineOf), mirror.map(lineOf));
  const news = newChecks(live, mirror, d.live, lineOf);
  const gone = mirror.some((c) => d.mirror.includes(lineOf(c)) && !news.some((x) => x.name === c.name));
  const judged = news.map((x) => after(x.at));
  return { ...d, changed_at: latest(news.map((x) => x.at)), explained: judged.includes(false) ? false : gone || judged.includes(null) ? null : true };
}

// Compares a live read's fields with the mirror's stored PR value `p`, fetched at `fetchedAt`.
// -> { fields, mismatches, unjudged }. The checks and the review threads are compared only where the
// mirror holds every one of them. A mergeability or merge state either side holds as UNKNOWN is not
// compared: its field goes in `unjudged`. `latestRuns` keeps the latest run of each check, and `passes` says
// whether one passes; without them no `lacked` is recorded, and the report judges by the lines (lackedIn).
export function compareFields(live, p, fetchedAt, normalise, latestRuns, passes) {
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
    if (CHECK_LINES[field]) {
      fields.push(field);
      const held = mirrorValue(p, field, normalise);
      const d = checksDiff(value, held, CHECK_LINES[field], after);
      if (d.live.length || d.mirror.length) mismatches.push({ field, ...d, ...(field === 'checks' && latestRuns && passes ? { lacked: lackedPasses(value, held, latestRuns, passes) } : {}) });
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
export function shadowRecord({ slug, n, reader, view, normalise, latest: latestRuns, passes, root = S.mirrorRoot(), now = Date.now(), live } = {}) {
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
  const { fields, mismatches, unjudged } = compareFields(liveFields(view, normalise), r.value ?? {}, r.fetched_at, normalise, latestRuns, passes);
  return { ...base, result: 'compared', fetched_at: r.fetched_at, age_s: r.age_s, fields, mismatches, ...(unjudged.length ? { unjudged } : {}) };
}

// The gate's and the pass's call, `repo` a slug or owner/name: compares and logs, and returns the
// record (null where none). Never throws, so a live read is never held up by its shadow.
export function shadowRead({ repo, n, reader, view, normalise, latest: latestRuns, passes, root, now, dir, live } = {}) {
  try {
    const rec = shadowRecord({ slug: S.slugOf(repo), n, reader, view, normalise, latest: latestRuns, passes, root: root ?? S.mirrorRoot(), now: now ?? Date.now(), live });
    if (rec) appendRecord(rec, dir ?? logDir(), new Date(Date.parse(rec.at)));
    return rec;
  } catch { return null; }
}

// ---- the report --------------------------------------------------------------------------------------

// The checks a `checks` mismatch holds as passed that GitHub does not: as recorded, or, in a record from
// before `lacked` was, by name from the lines each side holds alone.
const PASSED_LINE = /^(.*): completed\/(?:success|skipped)$/;
function lackedIn(x) {
  if (x.field !== 'checks') return [];
  if (Array.isArray(x.lacked)) return x.lacked;
  const names = (lines) => (lines ?? []).map((l) => PASSED_LINE.exec(l)?.[1]).filter((n) => n != null);
  return linesDiff(names(x.live), names(x.mirror)).mirror;
}
// Why a mismatch is harmful: 'lacked' (a pass GitHub lacks), 'unexplained' (it changed before the fetch) or
// 'untimed' (no time to judge by); 'delayed' where it is not.
const kindOf = (x) => (lackedIn(x).length ? 'lacked' : x.explained === true ? 'delayed' : x.explained === false ? 'unexplained' : 'untimed');

// -> { repos: { <slug>: { compared, skipped: { <kind>: n }, fields: { <field>: { compared, harmful, lacked,
//      unexplained, untimed, delayed, unjudged } } } }, checkAges: [<age_s>] }
// `harmful` is the sum of the three kinds kindOf gives it. `unjudged`: the reads whose live or stored value was
// UNKNOWN, so the field was not compared. `checkAges`: the mirror's age on each read with a checks or
// check_workflows mismatch.
export function summarise(records) {
  const repos = {}, checkAges = [];
  for (const r of records) {
    if (r?.result !== 'skipped' && r?.result !== 'compared') continue;
    const repo = (repos[r.repo ?? 'unknown'] ??= { compared: 0, skipped: {}, fields: {} });
    if (r.result === 'skipped') { repo.skipped[r.skip ?? 'unknown'] = (repo.skipped[r.skip ?? 'unknown'] ?? 0) + 1; continue; }
    const row = (f) => (repo.fields[f] ??= { compared: 0, harmful: 0, lacked: 0, unexplained: 0, untimed: 0, delayed: 0, unjudged: 0 });
    repo.compared++;
    for (const f of r.fields ?? []) row(f).compared++;
    for (const f of r.unjudged ?? []) row(f).unjudged++;
    for (const x of r.mismatches ?? []) {
      const kind = kindOf(x);
      row(x.field)[kind]++;
      if (kind !== 'delayed') row(x.field).harmful++;
    }
    if (Number.isFinite(r.age_s) && (r.mismatches ?? []).some((x) => CHECK_LINES[x.field])) checkAges.push(r.age_s);
  }
  return { repos, checkAges };
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(2)}%` : '-');
const reads = (n) => `${n} read${n === 1 ? '' : 's'}`;
// The report's verdict on summarise's `repos`, one line each: every field at HARMFUL_RATE or over, then every
// repo with over SKIPPED_SHARE of its reads skipped, else that the mirror passes.
export function verdictLines(repos) {
  const out = [], few = [];
  for (const [repo, r] of Object.entries(repos).sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const [field, x] of Object.entries(r.fields).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (x.compared && x.harmful / x.compared >= HARMFUL_RATE) out.push(`The mirror fails: ${repo} ${field} ${pct(x.harmful, x.compared)} harmful (${x.harmful} of ${reads(x.compared)}), against under ${HARMFUL_RATE * 100}%`);
    }
    const skipped = sum(r.skipped), all = r.compared + skipped;
    if (skipped / all > SKIPPED_SHARE) few.push(`Too little to judge: ${repo} had ${pct(skipped, all)} of its ${reads(all)} skipped (${Object.entries(r.skipped).map(([k, n]) => `${pct(n, all)} ${k}`).join(', ')})`);
  }
  if (!Object.keys(repos).length) return ['Too little to judge: no reads in this window'];
  return out.length || few.length ? [...out, ...few]
    : [`The mirror passes: every field is under ${HARMFUL_RATE * 100}% harmful in every repo, and at least half of each repo's reads were compared`];
}
// The report's lines: per repo and field the comparisons, the harmful mismatches with their rate and why each
// is, those only delayed, and the reads not compared for an UNKNOWN; with them the reads skipped, by why, and
// the mirror's lag on mismatched check reads; then the verdict.
export function reportLines(records, { from, to, dir = '' } = {}) {
  const s = summarise(records);
  const repos = Object.values(s.repos), skipped = {};
  for (const r of repos) for (const [k, n] of Object.entries(r.skipped)) skipped[k] = (skipped[k] ?? 0) + n;
  const skips = sum(skipped);
  const lines = [`Mirror shadow comparisons from ${from.toISOString()} to ${to.toISOString()}${dir ? `, from ${dir}` : ''}`,
    `${reads(repos.reduce((a, r) => a + r.compared, 0))} compared, ${skips} skipped${skips ? ` (${Object.entries(skipped).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}`];
  const verdict = verdictLines(s.repos);
  const fields = Object.keys(s.repos).sort().flatMap((repo) => Object.keys(s.repos[repo].fields).sort().map((f) => [repo, f, s.repos[repo].fields[f]]));
  if (!fields.length) return [...lines, '', 'No comparisons in this window.', '', ...verdict];
  const rows = [['repo', 'field', 'compared', 'harmful', 'rate', 'pass GitHub lacks', 'not explained by age', 'no change time', 'delayed', 'unknown'],
    ...fields.map(([repo, f, x]) => [repo, f, ...[x.compared, x.harmful].map(String), pct(x.harmful, x.compared), ...[x.lacked, x.unexplained, x.untimed, x.delayed, x.unjudged].map(String)])];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const n = s.checkAges.length;
  const lag = n ? `Check-run lag: the mirror's age on the ${n} read${n === 1 ? '' : 's'} with a checks mismatch, median ${Math.round(quantile(s.checkAges, 0.5))}s, p90 ${Math.round(quantile(s.checkAges, 0.9))}s`
    : 'Check-run lag: no read with a checks mismatch';
  return [...lines, '', ...rows.map((r) => r.map((c, i) => (i > 1 ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ').trimEnd()), '', lag, '', ...verdict];
}
