#!/usr/bin/env node
// Deletes a design ref (refs/desk/designs/<FOLDER> on origin, desk-design.mjs's ref store) once every
// ticket using it has finished and is past its revert window, so design refs do not pile up on origin.
//
// A design's tickets are the keys its source.json lists. A ticket is finished when its PR's code reached
// the default branch (an epic or feature batch child's from the promotion that took it there, needs-you
// outAt), or, where no queue records a merge of it, when Jira shows it Done (merged elsewhere, or closed
// with no PR to merge). One requeued (live in a batch again) is not, nor one whose PR, or the promotion PR
// that carried it, a commit on the default branch reverts: the sweep reads origin's default branch for
// those itself, and keeps every ref a merge decides where it cannot. Its window is post-merge.mjs's
// WATCH_DAYS after the last of them finished. A ticket can use a design it is not listed on
// (desk-design.mjs matches by artifact URL), so before a ref goes, Jira is searched in the repo's own
// project for an open ticket linking its artifact: one found, or a search that fails, keeps the ref, and
// the log names it.
//
// The autopilot pass sweeps the refs a queue owns (one of their tickets is in one of the repo's batches,
// archived ones included), once a day, stopping at the pass's soft deadline; desk-cleanup sweeps the
// rest. Origin's ref is deleted where config §3 branch-delete allows, as the pass's side-ref deletion
// is: at yes, and from desk-cleanup's confirmed plan at ask too, only the ref and final commit pairs that
// plan showed. Otherwise it is left, and said. Once origin's is gone, so are this clone's ref and each
// worktree's unpacked copy of it, where that copy is one of the ref's versions (never a save not yet
// published). Each deletion, and each ref kept only because of Jira, is a line of <repo state>/FILE,
// a deletion's written as soon as it is made:
//   {kind: 'deleted', ref, sha, url, tickets, why, at}   `sha` the ref's final commit, whose message
//       names the artifact: the design can be traced to it after the ref is gone
//   {kind: 'kept', ref, sha, url, tickets, why, at}      every ticket qualified, but Jira kept it
//   {kind: 'scan', at}                                    the pass's sweep, due SCAN_EVERY_MS after it;
//       none for a sweep the deadline cut short, so the next pass finishes it
//   {kind: 'shadow', repo, path, ref, sha, tree, base, at}   a copy <base> tracks at <path> (its tree
//       `tree`) differs from design ref <ref> (at `sha`), so a worker's worktree setup unpacked the ref
//       over it (recordShadows); once per mismatch
//
//   node design-refs.mjs cleanup                                desk-cleanup's plan: one line per ref no
//                                                               queue owns
//   node design-refs.mjs cleanup --apply <ref>:<sha> [...]      deletes each approved ref still due at that
//                                                               sha (branch-delete yes or ask)
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { promotionPr, readQueue, ticketFinished } from './batch-state.mjs';
import { allBatches } from './batches.mjs';
import { everyTicket } from './queue-store.mjs';
import { outAt } from './needs-you.mjs';
import { mergedPr, prMergedAt, revertedPr, SCAN_EVERY_MS, WATCH_DAYS } from './post-merge.mjs';
import { jiraSearch, keySearch } from './jira-search.mjs';
import { canonicalUrl, designDir, designsOnRefs, fetchDesignRefs, gitErr, gitOut, treeOf } from './desk-design.mjs';

export const FILE = 'design-refs.jsonl';
const DAY_MS = 86_400_000;
const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
// Enough to know one open ticket links the artifact: a page with more behind it keeps the ref as well.
const LINK_MAX = 20;
const NET_TIMEOUT = 60_000;
const APPROVED = /^(refs\/desk\/designs\/[^:\s]+):([0-9a-f]{40})$/;

const git = gitOut;
// An error's reason: a remote's own message (a hook refusing a delete) where there is one, else its last line.
const lastLine = gitErr;
const day = (at) => String(at).slice(0, 10);

// ---- reading ------------------------------------------------------------------------------------

// Origin's design refs, fetched into this clone first (pruning any origin deleted), as designsOnRefs
// reads them: [{name, ref, sha, url, tickets, …}]. A clone with no origin has none. Throws where origin
// cannot be read: a ref read only from this clone could be one origin no longer has.
export function readDesignRefs(root, dir) {
  const f = fetchDesignRefs(root);
  if (!f.ok && f.remote === false) return [];
  if (!f.ok) throw new Error(f.error);
  return designsOnRefs(root, dir);
}

// Every queue record of the repo's batches, archived batches and archived tickets included:
// Map of key -> [{q, t, batch}].
export function queueRows(batches) {
  const rows = new Map();
  for (const b of batches) {
    let q;
    try { q = readQueue(b.queue); } catch { continue; }
    for (const [key, t] of Object.entries(everyTicket(q))) {
      const k = t?.key ?? key;
      rows.set(k, [...(rows.get(k) ?? []), { q, t, batch: b.name ?? 'the standing batch' }]);
    }
  }
  return rows;
}

// The PRs commits on origin's <branch> since `since` revert (post-merge revertedPr), the branch fetched
// first: {prs: Map of PR number -> the reverting commit} or {error}. Only revert commits are listed, so
// a window of months stays small: every commit it reaches, as the post-merge watch reads them.
export function revertsOnDefault(root, branch, since) {
  try {
    git(root, ['fetch', '-q', 'origin', branch], { timeout: NET_TIMEOUT });
    const log = execFileSync('git', ['-C', root, 'log', `origin/${branch}`, `--since=@${Math.floor(Date.parse(since) / 1000)}`, '--grep=^Revert "', '--format=%H%x09%s'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
    const prs = new Map();
    for (const l of log.split('\n').filter(Boolean)) {
      const [sha, ...s] = l.split('\t');
      const pr = revertedPr(s.join('\t'));
      if (pr != null && !prs.has(pr)) prs.set(pr, sha);
    }
    return { prs };
  } catch (e) { return { error: lastLine(e) }; }
}

// ---- judging ------------------------------------------------------------------------------------

// When ticket `key` finished, as its queue records (`rows`, queueRows's) say: {at} once its current
// PR's code is on the default branch and no commit there reverts it; {jira: true} where they hold no
// merge of it to read (no batch holds it, or it is done with no merged PR: closed without a merge, or
// done by another's); else {why}, `loud` where the default branch could not be read. `reverted` is
// revertsOnDefault's answer, or null where it was not read. `defaultBranch`, where given, is the branch
// a PR merged elsewhere must reach by a recorded promotion before it counts.
export function queueFinish(key, rows, reverted, defaultBranch = null) {
  if (!rows?.length) return { jira: true };
  let at = null;
  for (const { q, t, batch } of rows) {
    if (!ticketFinished(t)) {
      return { why: t?.state === 'done' ? `${key}'s PR #${t.result?.pr} is not merged` : `${key} is ${t?.state ?? 'not done'} in ${batch}` };
    }
    const pr = mergedPr(t);
    if (!pr) continue;
    const merged = prMergedAt(t, pr);
    const out = outAt(q, { ...t, merged_at: merged });
    if (!out) return { why: `${key} merged into ${q.base ?? t.pr_status?.base ?? 'its batch base'}, which is not yet promoted` };
    if (!reverted?.prs) return { why: `the default branch was not read for a revert of ${key}'s PR #${pr}${reverted?.error ? ` (${reverted.error})` : ''}`, loud: true };
    const own = reverted.prs.get(pr);
    if (own) return { why: `${key}'s PR #${pr} was reverted by ${own.slice(0, 12)}` }; // cut-ok: a commit sha
    // A child the archive check stamped promoted_at may leave only the promotion's number on the queue.
    const promo = promotionPr(q, { merged_at: merged }) ?? (q.promotion?.pr != null ? { pr: q.promotion.pr } : null);
    if (out !== merged && !promo) return { why: `${key} reached the default branch in a promotion its batch does not name, so a revert of it cannot be checked`, loud: true };
    // Merged into a branch that is not the default (a custom base outAt reads as out at its merge): its
    // code is on the default branch only once a recorded promotion carried it there.
    const base = t.pr_status?.base ?? q.base ?? null;
    if (out === merged && defaultBranch && base && base !== defaultBranch && !promo) return { why: `${key} merged into ${base}, and no promotion carrying it to ${defaultBranch} is recorded` };
    const back = promo && reverted.prs.get(Number(promo.pr));
    if (back) return { why: `${key}'s PR #${pr} reached the default branch in promotion PR #${promo.pr}, which ${back.slice(0, 12)} reverted` }; // cut-ok: a commit sha
    if (!at || Date.parse(out) > Date.parse(at)) at = out;
  }
  return at ? { at } : { jira: true };
}

// When ticket `key` finished, as Jira's issue says: {at} where it is in a Done status, else {why}.
export function jiraFinish(key, issue) {
  if (!issue) return { why: `Jira does not return ${key}` };
  const f = issue.fields ?? {};
  if (f.status?.statusCategory?.key !== 'done') return { why: `${key} is ${f.status?.name ?? 'not done'} in Jira` };
  const at = f.resolutiondate ?? f.statuscategorychangedate;
  return Number.isFinite(Date.parse(at)) ? { at } : { why: `Jira gives no date ${key} was finished` };
}

// The §4 Jira project keys a row names ([] where it is unset): its leading key, so a value such as
// `DS (primary)` reads as DS.
export const jiraProjects = (values) => [].concat(values ?? []).map((p) => /^[`"]?([A-Z][A-Z0-9_]*)\b/.exec(String(p).trim())?.[1]).filter(Boolean);

// The open tickets linking the artifact at `url`, by linkJql through the repo's Jira from `where`
// (jiraSearch's {cwd, env}): jiraSearch's {ok, issues} or {ok: false, why}.
export const linkingSearch = (where, projects) => (url) => (projects.length
  ? jiraSearch({ ...where, partial: true }, linkJql(url, projects), LINK_MAX)
  : { ok: false, why: 'config §4 Jira project is unset' });

// The JQL for open tickets in `projects` whose text holds the artifact at `url`: its last path segment,
// as a phrase, which a link to it in any form carries.
export function linkJql(url, projects) {
  const id = canonicalUrl(url).split('/').pop().replace(/["\\]/g, '');
  return `project in (${projects.join(', ')}) AND statusCategory != Done AND text ~ "\\"${id}\\""`;
}

// Each ref's verdict: [{...ref, action: 'delete' | 'keep' | 'skip', why, quiet}]. `scope` 'queue' (the
// pass's) judges the refs a queue owns and skips the rest; 'unowned' (desk-cleanup's) the other way
// round. `reverted` is revertsOnDefault's answer (queueFinish). `jira` is {lookup(keys) -> keySearch's
// answer, linking(url) -> jiraSearch's}, or null with no Jira tracker: then a ticket no queue holds a
// merge of is not known to be finished, and no link search runs. `quiet` marks a keep that is the
// ordinary course (a ticket not finished, or still inside its window): only a keep Jira made, or one
// that cannot be judged, is worth a line. Once `over()`, no further link search starts: the ref is
// kept, marked `cut`, for the next sweep.
export function judgeDesignRefs({ refs, rows, reverted = null, jira = null, now = Date.now(), scope = 'queue', over = () => false, branch = null }) {
  const owned = (r) => r.tickets.some((k) => rows.has(k));
  const per = new Map();
  const want = new Set();
  const out = refs.map((r) => {
    if ((scope === 'queue') !== owned(r)) {
      return { ...r, action: 'skip', quiet: true, why: scope === 'queue' ? 'no queue holds its tickets: desk-cleanup judges it' : `${r.tickets.filter((k) => rows.has(k)).join(', ')} in a batch: the autopilot pass judges it` };
    }
    if (!r.tickets.length) return { ...r, action: 'keep', quiet: false, why: 'its source.json lists no ticket' };
    if (r.unrecorded) return { ...r, action: 'keep', quiet: false, why: 'its history holds a copy migrated with no source.json, which cannot show its design is done' };
    for (const k of r.tickets) {
      if (!per.has(k)) per.set(k, queueFinish(k, rows.get(k), reverted, branch));
      if (per.get(k).jira) want.add(k);
    }
    return { ...r, action: null };
  });
  // One Jira read for every ticket the queues cannot settle, never one a ticket.
  const keys = [...want].filter((k) => JIRA_KEY.test(k)).sort();
  let read = { ok: true, issues: new Map() };
  if (keys.length && jira) { try { read = jira.lookup(keys); } catch (e) { read = { ok: false, why: lastLine(e) }; } }
  for (const k of want) {
    if (!jira) per.set(k, { why: `no queue records ${k} merged, and with no Jira tracker whether it finished is not known` });
    else if (!JIRA_KEY.test(k)) per.set(k, { why: `no queue records ${k} merged, and it is not a Jira key` });
    else if (!read.ok) per.set(k, { why: `Jira could not be read for ${k} (${read.why})`, loud: true });
    else per.set(k, jiraFinish(k, read.issues.get(k)));
  }
  const cutoff = now - WATCH_DAYS * DAY_MS;
  return out.map((r) => {
    if (r.action) return r;
    const not = r.tickets.map((k) => per.get(k)).filter((f) => !f.at);
    if (not.length) return { ...r, action: 'keep', quiet: !not.some((f) => f.loud), why: not.map((f) => f.why).join('; ') };
    const done = r.tickets.map((k) => ({ key: k, at: per.get(k).at }));
    const last = done.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
    if (Date.parse(last.at) > cutoff) return { ...r, action: 'keep', quiet: true, why: `${last.key} finished ${day(last.at)}, inside its ${WATCH_DAYS}-day revert window` };
    const finished = `every ticket finished over ${WATCH_DAYS} days ago (${done.map((d) => `${d.key} ${day(d.at)}`).join(', ')})`;
    if (!jira) return { ...r, action: 'delete', why: `${finished}; no Jira tracker to search for other tickets linking ${r.url}` };
    if (over()) return { ...r, action: 'keep', quiet: false, cut: true, why: `${finished}, but the search for tickets linking ${r.url} is left for the next sweep: past the pass's deadline` };
    let l;
    try { l = jira.linking(r.url); } catch (e) { l = { ok: false, why: lastLine(e) }; }
    if (!l?.ok) return { ...r, action: 'keep', quiet: false, jira: true, why: `${finished}, but the Jira search for tickets linking ${r.url} failed (${l?.why ?? 'no answer'})` };
    const open = (l.issues ?? []).map((i) => i.key).filter(Boolean).sort();
    if (open.length) return { ...r, action: 'keep', quiet: false, jira: true, why: `${finished}, but ${open.join(', ')} link${open.length === 1 ? 's' : ''} ${r.url} and ${open.length === 1 ? 'is' : 'are'} not Done` };
    return { ...r, action: 'delete', why: `${finished}, and no open ticket links ${r.url}` };
  });
}

// ---- acting -------------------------------------------------------------------------------------

// The repo's worktree paths, the main one first.
const worktrees = (root) => {
  try { return git(root, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)); } catch { return [root]; }
};

// Deletes ref `r` ({name, ref, sha}) on origin, pinned to its sha, then this clone's ref and each
// worktree's unpacked copy under <dir> that is one of its versions (a tracked folder, or one holding a
// save not on the ref, is left). `allowed` is whether config §3 branch-delete lets this caller delete.
// -> {deleted: true, removed: [paths]} or {deleted: false, why}
export function deleteDesignRef(root, r, { dir, perm, allowed }) {
  if (!allowed) return { deleted: false, why: `${r.ref} on origin is left, since config §3 branch-delete is "${perm}"` };
  // --no-verify: a pre-push hook checks the code being pushed, and deleting a design ref pushes none.
  try { git(root, ['push', '-q', '--no-verify', `--force-with-lease=${r.ref}:${r.sha}`, 'origin', '--delete', r.ref], { timeout: NET_TIMEOUT }); }
  catch (e) { return { deleted: false, why: `deleting ${r.ref} on origin failed (${lastLine(e)})` }; }
  let versions = [];
  try { versions = git(root, ['log', '--format=%T', r.sha]).split('\n'); } catch { /* no history here: no copy is removed */ }
  const removed = [];
  if (dir) {
    for (const wt of worktrees(root)) {
      const rel = join(dir, r.name);
      const path = join(wt, rel);
      if (!existsSync(path)) continue;
      try {
        if (git(wt, ['ls-files', '--', `${rel}/`])) continue;
        const { tree } = treeOf(wt, path);
        if (tree && versions.includes(tree)) { rmSync(path, { recursive: true, force: true }); removed.push(path); }
      } catch { /* a copy that cannot be read is left */ }
    }
  }
  try { git(root, ['update-ref', '-d', r.ref, r.sha]); } catch { /* already gone */ }
  return { deleted: true, removed };
}

const append = (state, recs) => { if (!recs.length) return; mkdirSync(state, { recursive: true }); appendFileSync(join(state, FILE), recs.map((x) => `${JSON.stringify(x)}\n`).join('')); };

export function readLog(state) {
  try { return readFileSync(join(state, FILE), 'utf8').split('\n').flatMap((l) => { try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } }); }
  catch { return []; }
}

// The copies a worker's worktree setup found the base tracking where a design ref differs from them
// (desk-design.mjs prepare's `shadowed`: [{path, ref, sha, tree}]), each logged in <state>/FILE once per
// mismatch: one repo, folder, ref and tracked copy (its tree) is one line, however many workers meet it.
// -> the records written now.
export function recordShadows(state, { repo, base, shadows, now = Date.now() }) {
  const id = (x) => [x.repo, x.path, x.ref, x.tree].join('\t');
  const seen = new Set(readLog(state).filter((r) => r.kind === 'shadow').map(id));
  const at = new Date(now).toISOString();
  const recs = [];
  for (const s of shadows) {
    const r = { kind: 'shadow', repo, path: s.path, ref: s.ref, sha: s.sha, tree: s.tree, base, at };
    if (seen.has(id(r))) continue;
    seen.add(id(r));
    recs.push(r);
  }
  append(state, recs);
  return recs;
}

// Whether the pass's daily sweep is due in repo state folder <state>.
export function sweepDue(state, now = Date.now()) {
  const last = Math.max(-Infinity, ...readLog(state).filter((r) => r.kind === 'scan').map((r) => Date.parse(r.at)).filter(Number.isFinite));
  return now - last >= SCAN_EVERY_MS;
}

// Whether queue <q> holds a ticket one of this clone's design refs lists, so the pass's sweep judges that
// ref. Read from the refs as last fetched, with no network: cheap enough for the supervisor's idle tick.
export function ownsDesignRef(root, q) {
  const keys = new Set(Object.entries(everyTicket(q)).map(([k, t]) => t?.key ?? k));
  return keys.size > 0 && designsOnRefs(root, '').some((r) => r.tickets.some((k) => keys.has(k)));
}

// The reverts a sweep needs read: origin's <branch> since the first merge any in-scope ref's tickets
// record, or none to read where no queue records one.
function revertsFor(root, branch, refs, rows) {
  const times = [...new Set(refs.flatMap((r) => r.tickets))].flatMap((k) => (rows.get(k) ?? []).map(({ t }) => Date.parse(t?.merged_at))).filter(Number.isFinite);
  if (!times.length) return { prs: new Map() };
  if (!branch) return { error: 'no default branch given' };
  return revertsOnDefault(root, branch, new Date(Math.min(...times) - 3_600_000).toISOString());
}

// One sweep: origin's refs read, judged (judgeDesignRefs, with `scope`) against the repo's batches and
// the reverts on origin's <branch>, and each due deleted where `allowed`; each deletion and each keep
// Jira made logged in <state>/FILE. `apply` false judges without deleting (desk-cleanup's plan), and
// `approved` (Map of ref -> sha), where given, is the only refs it may delete, each at that sha. Nothing
// new starts once `clock()` passes `deadline`. -> {lines, verdicts}
export function sweep({ root, state, dir, batches, jira, perm, allowed, branch = null, scope = 'queue', apply = true, approved = null,
  now = Date.now(), scan = false, deadline = null, clock = Date.now }) {
  const at = new Date(now).toISOString();
  const over = () => deadline != null && clock() >= deadline;
  let cut = false;
  const done = (out) => { if (scan && !cut) append(state, [{ kind: 'scan', at }]); return out; };
  let refs;
  try { refs = readDesignRefs(root, dir); } catch (e) { return done({ lines: [`design refs: not swept, origin's could not be read (${lastLine(e)})`], verdicts: [] }); }
  const rows = queueRows(batches);
  const verdicts = judgeDesignRefs({ refs, rows, reverted: scope === 'queue' ? revertsFor(root, branch, refs, rows) : null, jira, now, scope, over, branch });
  cut = verdicts.some((v) => v.cut);
  const lines = [];
  const kept = [];
  const rec = (kind, v) => ({ kind, ref: v.ref, sha: v.sha, url: v.url, tickets: v.tickets, why: v.why, at });
  const left = (v, why) => { v.left = why; lines.push(`design refs: ${v.ref} at ${v.sha} is due (${v.why}), but ${why}`); };
  for (const v of verdicts) {
    if (v.action === 'keep' && !v.quiet) {
      lines.push(`design refs: ${v.ref} kept: ${v.why}`);
      if (v.jira) kept.push(rec('kept', v));
    }
    if (v.action !== 'delete' || !apply) continue;
    if (approved && approved.get(v.ref) !== v.sha) {
      left(v, approved.has(v.ref) ? `its final commit is now ${v.sha}, not the ${approved.get(v.ref)} the approved plan shows` : 'it is not in the approved plan');
      continue;
    }
    if (over()) { cut = true; left(v, "it is left for the next sweep: past the pass's deadline"); continue; }
    const d = deleteDesignRef(root, v, { dir, perm, allowed });
    if (!d.deleted) { left(v, d.why); continue; }
    v.deleted = true;
    // Written as it is made: a pass killed later in the sweep keeps the record of each ref already gone.
    append(state, [rec('deleted', v)]);
    lines.push(`design refs: deleted ${v.ref} at ${v.sha} (${v.tickets.join(', ')}): ${v.why}${d.removed.length ? `; removed its copies ${d.removed.join(', ')}` : ''}`);
  }
  append(state, kept);
  return done({ lines, verdicts });
}

// The repo's own Jira, as the sweep reads it from <cwd> (its main checkout): null with no Jira tracker.
export function liveJira(cwd) {
  const tracker = String(E.configValue('tracker') ?? '').trim().split(/\s+/)[0].toLowerCase();
  if (tracker !== 'jira') return null;
  const where = { cwd, env: process.env };
  return {
    lookup: (keys) => keySearch(keys, (jql, max) => jiraSearch(where, jql, max, ['resolutiondate', 'statuscategorychangedate'])),
    linking: linkingSearch(where, jiraProjects(E.configValues('jira-project'))),
  };
}

// The pass's sweep, once a day: the refs a queue owns, deleted at config §3 branch-delete yes, reverts
// read from origin's <branch>, nothing new started past `deadline`. -> the lines for the pass's report.
export function passSweep({ root, state, branch, deadline = null, now = Date.now() }) {
  if (!sweepDue(state, now)) return [];
  try {
    const perm = E.permission('branch-delete');
    return sweep({ root, state, dir: designDir(), batches: allBatches(E.repoSlug()), jira: liveJira(root), perm, allowed: perm === 'yes', branch, deadline, now, scan: true }).lines;
  } catch (e) {
    // Counted as the day's scan, as an unreadable origin is: the supervisor wakes an idle batch while one is due.
    try { append(state, [{ kind: 'scan', at: new Date(now).toISOString() }]); } catch { /* left due */ }
    return [`design refs: not swept (${lastLine(e)})`];
  }
}

// ---- desk-cleanup's CLI ---------------------------------------------------------------------------

function cleanup(approved) {
  const root = E.repoRoot();
  const state = E.batchPaths(E.repoSlug()).state;
  const perm = E.permission('branch-delete');
  const apply = !!approved;
  const { lines, verdicts } = sweep({ root, state, dir: designDir(), batches: allBatches(E.repoSlug()), jira: liveJira(root), perm,
    allowed: perm === 'yes' || perm === 'ask', scope: 'unowned', apply, approved });
  for (const v of verdicts) {
    if (v.action === 'skip') continue;
    const what = v.deleted ? 'deleted' : v.action === 'delete' ? (apply ? 'left' : 'delete') : 'keep';
    console.log([what, v.ref, v.sha, v.tickets.join(',') || '-', v.left ?? v.why].join('\t'));
  }
  for (const l of lines.filter((x) => x.includes('not swept'))) console.error(l);
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const [cmd, flag, ...pairs] = process.argv.slice(2);
  const plan = cmd === 'cleanup' && flag === undefined;
  const apply = cmd === 'cleanup' && flag === '--apply' && pairs.length > 0 && pairs.every((p) => APPROVED.test(p));
  if (!plan && !apply) { console.error('usage: design-refs.mjs cleanup [--apply <ref>:<sha> ...]'); process.exit(2); }
  cleanup(apply ? new Map(pairs.map((p) => APPROVED.exec(p).slice(1, 3))) : null);
}
