// Revert first: a desk merge that turns the default branch red on a lane that runs only after merge
// (a push or schedule workflow that ran no pull_request run on the PR's head, so the merge gate never
// saw it) is answered by reverting that merge, not by a repair worker. This module reads such lanes,
// re-runs their failed jobs once, and keeps one line per merge in the shadow log; config §3b
// `revert-first` is off, shadow or on, and at shadow and on it only reads, re-runs and logs.
//
// A merge is judged on its merge commit M, for RED_WINDOW_MS after it merged, until it settles:
//   green           every push run on M completed and none failed
//   not-post-merge  every failed run's workflow ran on the PR too (the tests lane: the PR's own gate)
//   parent-red      no failed lane was green at M's first parent, so M turned none of them red
//   no-rerun        §3 ci-rerun is not yes, so the one re-run the judgement needs cannot be had
//   passed-on-rerun the failed lanes passed when re-run once
//   runner          after the re-run every failed job is the runner's (runnerFault, a setup step, a timeout)
//   red             still red after one re-run, on the code: a revert candidate, which revertVerdict
//                   makes would-revert, or would-repair where a later commit on the default branch touches
//                   a file M changed or the revert does not apply cleanly
//   unsettled       still waiting when the window ended (logged unless no push run ever showed)
// M is a ticket's own merge commit, or a batch's promotion PR's for a child merged into another branch.
//
// The state, <state>/revert-first.json: { merges: { <sha>: { ticket, pr, seen, wait?, reran?: [{ id, attempt }],
//   settled?: { verdict, at } } } }, an entry dropped KEEP_MS after it was first seen.
// The shadow log, <state>/revert-first.jsonl, one line per settled merge with a red lane, or unsettled:
//   { at, mode, ticket, pr, sha, parent, verdict, would, lanes: [{ name, id, url }], why }
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergedTickets, ghRuns, FAILED } from './post-merge.mjs';
import { gh as ghCall, runnerFault, jobAnnotations } from './gate.mjs';
import { setupFailed, timedOut } from './base-red.mjs';

export const FILE = 'revert-first.json';
export const LOG = 'revert-first.jsonl';
export const MODES = Object.freeze(['off', 'shadow', 'on']);
export const DEFAULT_MODE = 'shadow';
export const RED_WINDOW_MS = 24 * 3600e3;
export const KEEP_MS = 3 * RED_WINDOW_MS;
const NO_RUNS = 'no push run on it yet';
const short = (sha) => String(sha ?? '?').slice(0, 12);
const names = (lanes) => lanes.map((r) => `"${r.name}"`).join(', ');
const plural = (xs) => (xs.length === 1 ? '' : 's');

// The row's mode: off, shadow or on, case-blind; unset or unreadable is `dflt`, this row's default unless given.
export function revertFirstMode(raw, dflt = DEFAULT_MODE) {
  const v = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase();
  return MODES.includes(v) ? v : dflt;
}

export const statePath = (state) => join(state, FILE);
export const logPath = (state) => join(state, LOG);
export function readState(state) {
  try { const v = JSON.parse(readFileSync(statePath(state), 'utf8')); return v && typeof v.merges === 'object' && v.merges ? v : { merges: {} }; } catch { return { merges: {} }; }
}
// Whether a merge is still being judged: the supervisor runs a pass for it on an idle batch, which
// would otherwise run none until the next post-merge scan, a day on and past the window.
// A merge GitHub still lists no push run for after an hour has none coming, and wakes nothing.
export function revertFirstDue({ state, now = Date.now() }) {
  return Object.values(readState(state).merges).some((r) => !r?.settled && now - Date.parse(r?.seen) <= (r?.wait === NO_RUNS ? NO_RUNS_WAKE_MS : KEEP_MS));
}
const NO_RUNS_WAKE_MS = 3600e3;

// Whether a run of `gh run view --json jobs` failed for the runner and not the code: every failed job a
// runner fault (gate.mjs runnerFault on its annotations), a failed setup step or a timeout.
// notes(jobId): the job's annotations, undefined unread.
export function runnerOnly(view, notes = () => undefined) {
  const jobs = (Array.isArray(view?.jobs) ? view.jobs : []).filter((j) => FAILED.has(String(j?.conclusion ?? '').toLowerCase()));
  if (!jobs.length) return false;
  const out = new Set(timedOut(view, notes));
  return jobs.every((j) => out.has(j.name) || setupFailed({ jobs: [j] }).length > 0 || runnerFault(notes(j.databaseId), j) != null);
}

// One merge's judgement this pass. `rec` is its kept record (reran: the runs re-run, with the attempt
// each was at). `read` gives, each called only when the judgement needs it:
//   runs()         the push runs on M: [{ id, name, workflow_id, status, conclusion, attempt, url }], null unread
//   prWorkflows()  the workflow ids with a pull_request run on the PR's head, null unread
//   parentRuns()   the push runs on M's first parent, as runs(), null unread
//   view(id)       the run's jobs (gh run view --json jobs), null unread
//   notes(jobId)   a job's annotations
// perm: §3 ci-rerun.
// -> { wait: why } (nothing settles this pass), { rerun: [{ id, attempt }], lanes, why }, or
//    { settle: verdict, lanes, why } (the verdicts above, red included).
export function judge(rec, read, { perm } = {}) {
  const runs = read.runs();
  if (runs == null) return { wait: 'its runs could not be read' };
  // GitHub lists a push's runs a moment after the push, so none yet is not green.
  if (!runs.length) return { wait: NO_RUNS };
  const done = (r) => String(r?.status ?? 'completed').toLowerCase() === 'completed' && r?.conclusion != null;
  const failed = runs.filter((r) => done(r) && FAILED.has(String(r.conclusion).toLowerCase()));
  const reran = rec?.reran ?? [];
  if (!reran.length) {
    // Judged once every run has ended, so a lane still going is never passed over.
    if (!runs.every(done)) return { wait: 'its push runs are still going' };
    if (!failed.length) return { settle: 'green', lanes: [], why: 'every push run on it passed' };
    const pr = read.prWorkflows();
    if (pr == null) return { wait: 'the PR\'s own runs could not be read' };
    const postMerge = failed.filter((r) => !pr.includes(r.workflow_id));
    if (!postMerge.length) return { settle: 'not-post-merge', lanes: [], why: `its failed run${plural(failed)} ${names(failed)} ran on the PR too, so the merge gate's to judge` };
    const parent = read.parentRuns();
    if (parent == null) return { wait: 'the runs on its first parent could not be read' };
    // Only a lane green at the first parent is this merge's to answer for; one already red is not.
    const lanes = postMerge.filter((l) => parent.some((p) => p.workflow_id === l.workflow_id && done(p) && String(p.conclusion).toLowerCase() === 'success'));
    if (!lanes.length) return { settle: 'parent-red', lanes: postMerge, why: `${names(postMerge)} ${postMerge.length === 1 ? 'was' : 'were'} not green at its first parent, so this merge did not turn ${postMerge.length === 1 ? 'it' : 'them'} red` };
    if (perm !== 'yes') return { settle: 'no-rerun', lanes, why: `config §3 ci-rerun is "${perm ?? 'no'}", so ${names(lanes)} cannot be re-run once first` };
    return { rerun: lanes.map((l) => ({ id: String(l.id), attempt: Number(l.attempt) || 1 })), lanes, why: `${names(lanes)} failed on it, ran on no PR run and ${lanes.length === 1 ? 'was' : 'were'} green at its first parent, so ${lanes.length === 1 ? 'it is' : 'they are'} re-run once` };
  }
  // Re-run once already: judged on the newer attempt of each.
  const mine = reran.map((x) => ({ x, r: runs.find((r) => String(r.id) === x.id) }));
  const lost = mine.filter((m) => !m.r);
  if (lost.length) return { wait: `re-run run${plural(lost)} ${lost.map((m) => m.x.id).join(', ')} could not be read` };
  const going = mine.filter((m) => !done(m.r) || !(Number(m.r.attempt) > m.x.attempt));
  if (going.length) return { wait: `its re-run of ${names(going.map((m) => m.r))} is still going` };
  const lanes = mine.map((m) => m.r).filter((r) => FAILED.has(String(r.conclusion).toLowerCase()));
  if (!lanes.length) return { settle: 'passed-on-rerun', lanes: mine.map((m) => m.r), why: `${names(mine.map((m) => m.r))} passed when re-run once` };
  const views = lanes.map((l) => read.view(l.id));
  if (views.some((v) => v == null)) return { wait: 'the jobs of a re-run could not be read' };
  if (views.every((v) => runnerOnly(v, read.notes))) return { settle: 'runner', lanes, why: `${names(lanes)} failed again, every failed job the runner's and not the code's` };
  return { settle: 'red', lanes, why: `${names(lanes)} failed again when re-run once, and ${lanes.length === 1 ? 'was' : 'were'} green at its first parent` };
}

// A red merge's verdict (AC4): a revert only where nothing landed since on a file it changed and the
// revert applies cleanly. later: the files M changed that a later commit on the default branch touched
// (null unread); clean: whether the revert of M applies to the branch's tip (null unread).
export function revertVerdict({ later, clean }) {
  if (later == null) return { would: 'repair', why: 'the commits since it could not be read' };
  if (later.length) return { would: 'repair', why: `a later commit on the branch touches ${later.slice(0, 3).map((f) => `\`${f}\``).join(', ')}${later.length > 3 ? ` and ${later.length - 3} more` : ''}, which it changed` };
  if (clean == null) return { would: 'repair', why: 'whether its revert applies cleanly could not be read' };
  if (!clean) return { would: 'repair', why: 'its revert does not apply cleanly' };
  return { would: 'revert', why: 'its revert applies cleanly and nothing since touches its files' };
}

// The pass's line for a settled red merge, and for a re-run.
export function settledLine(mode, m, v, d) {
  const lead = `revert-first (${mode}): ${m.ticket} PR #${m.pr} at ${short(m.sha)}`;
  const act = d.would === 'revert' ? 'opens a revert of it' : 'admits a repair';
  const now = mode === 'on' ? 'on would open the revert, which this version does not build yet, so it is only logged' : `at on, desk ${act}`;
  return `${lead}: ${v.why}; ${d.why}. ${now}`;
}
export const rerunLine = (mode, m, j, refused, some = !refused.length) => `revert-first (${mode}): ${m.ticket} PR #${m.pr} at ${short(m.sha)}: ${j.why}${!refused.length ? ''
  : some ? `, but GitHub refused some (${refused.join('; ')}), so it is judged on the rest` : `, but GitHub refused it (${refused.join('; ')}), so it settles as not re-run`}`;

// One pass of the step. `io` holds the reads and writes (ghIo below), so a test can stub them all.
// -> the lines for the pass's report.
export function revertFirstStep({ state, queue, branch, mode, perm, io, now = Date.now() }) {
  if (mode === 'off') return [];
  const kept = readState(state);
  const at = new Date(now).toISOString();
  const lines = [];
  // Only a desk merge landed on the default branch, with its merge commit read, inside the window; one
  // desk has re-run stays judged past it, until its re-run ends.
  const inWindow = (m) => now - Date.parse(m.merged_at) <= RED_WINDOW_MS;
  for (const m of landings(queue, branch)) {
    const sha = m.sha;
    const rec = kept.merges[sha] ?? { ticket: m.ticket, pr: m.pr, seen: at };
    if (rec.settled) continue;
    const merge = { ticket: m.ticket, pr: m.pr, sha };
    if (!inWindow(m) && !rec.reran?.length) {
      // Left the window still waiting: said and settled, never dropped unlogged.
      if (!kept.merges[sha]) continue;
      kept.merges[sha] = { ...rec, settled: { verdict: 'unsettled', at } };
      if (rec.wait && rec.wait !== NO_RUNS) {
        const why = `still waiting when its ${RED_WINDOW_MS / 3600e3} hours ended: ${rec.wait}`;
        io.log({ at, mode, ...merge, parent: io.parent(sha), verdict: 'unsettled', would: null, lanes: [], why });
        lines.push(`revert-first (${mode}): ${m.ticket} PR #${m.pr} at ${short(sha)}: not judged, ${why}`);
      }
      continue;
    }
    const parent = () => io.parent(sha);
    const read = {
      runs: () => io.runs(sha),
      prWorkflows: () => io.prWorkflows(m.pr),
      parentRuns: () => { const p = parent(); return p ? io.runs(p) : null; },
      view: (id) => io.view(id),
      notes: (jobId) => io.notes(jobId),
    };
    const j = judge(rec, read, { perm });
    if (j.wait) { kept.merges[sha] = { ...rec, wait: j.wait }; continue; }
    if (j.rerun) {
      const refused = [], started = [];
      for (const r of j.rerun) { const out = io.rerun(r.id); if (out === true) started.push(r); else refused.push(`run ${r.id}: ${out}`); }
      lines.push(rerunLine(mode, merge, j, refused, started.length > 0));
      // The lanes GitHub re-ran are judged on; with none, it settles as not re-run.
      kept.merges[sha] = started.length
        ? { ...rec, reran: started }
        : { ...rec, settled: { verdict: 'no-rerun', at } };
      if (!started.length) io.log({ at, mode, ...merge, parent: parent(), verdict: 'no-rerun', would: null, lanes: lanesOf(j.lanes), why: `the re-run was refused: ${refused.join('; ')}` });
      continue;
    }
    let would = null, why = j.why;
    if (j.settle === 'red') {
      const d = revertVerdict(io.revertable(sha));
      would = d.would; why = `${j.why}; ${d.why}`;
      lines.push(settledLine(mode, merge, j, d));
    }
    kept.merges[sha] = { ...rec, settled: { verdict: j.settle, ...(would ? { would } : {}), at } };
    if (j.lanes.length) io.log({ at, mode, ...merge, parent: parent(), verdict: j.settle, would, lanes: lanesOf(j.lanes), why });
  }
  for (const [sha, r] of Object.entries(kept.merges)) if (!(now - Date.parse(r.seen) <= KEEP_MS)) delete kept.merges[sha];
  io.save(kept);
  return lines;
}
// The desk merges that landed on the default branch, one per merge commit: a ticket's own merge into
// it, or, for a batch child merged into another branch, the promotion PR that took it on. The tickets
// one promotion landed are named together. -> [{ sha, pr, merged_at, ticket }]
export function landings(queue, branch) {
  const by = new Map();
  for (const m of mergedTickets(queue)) {
    const p = m.promotion;
    const l = !m.base || m.base === branch ? (m.own ? { sha: m.own, pr: m.pr, merged_at: m.merged_at } : null)
      : SHA40.test(String(p?.merge_commit ?? '')) && p.merged_at ? { sha: p.merge_commit, pr: p.pr, merged_at: p.merged_at } : null;
    if (!l) continue;
    const had = by.get(l.sha);
    if (!had) by.set(l.sha, { ...l, tickets: [m.ticket] });
    else if (!had.tickets.includes(m.ticket)) had.tickets.push(m.ticket);
  }
  return [...by.values()].map(({ tickets, ...l }) => ({ ...l, ticket: tickets.join(', ') }));
}
const SHA40 = /^[0-9a-f]{40}$/;
const lanesOf = (lanes) => lanes.map((r) => ({ name: r.name, id: String(r.id), url: r.url ?? null }));

// The step's reads and writes on GitHub and the main checkout `cwd`, for the pass. `taken(what)` is
// told of each rerun GitHub took (the pass lists it under Taken for you).
export function ghIo({ state, repo, branch, cwd, gh = ghCall, taken = null }) {
  const api = (path) => { try { return JSON.parse(gh(['api', path])); } catch { return null; } };
  const git = (args) => { try { return { ok: true, out: execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { ok: false, status: e?.status ?? null, out: String(e?.stdout ?? '') }; } };
  const parents = new Map();
  let fetched = null;
  const fetch = () => (fetched ??= git(['fetch', '-q', 'origin', branch]).ok);
  return {
    runs: (sha) => { try { return ghRuns(repo, branch, sha, gh); } catch { return null; } },
    prWorkflows: (pr) => {
      const head = api(`repos/${repo}/pulls/${pr}`)?.head?.sha;
      if (!head) return null;
      const page = api(`repos/${repo}/actions/runs?head_sha=${head}&event=pull_request&per_page=100`);
      return Array.isArray(page?.workflow_runs) ? [...new Set(page.workflow_runs.map((r) => r.workflow_id))] : null;
    },
    parent: (sha) => {
      if (!parents.has(sha)) {
        fetch();
        const r = git(['rev-parse', '--verify', '-q', `${sha}^1`]);
        parents.set(sha, r.ok ? r.out.trim() || null : api(`repos/${repo}/commits/${sha}`)?.parents?.[0]?.sha ?? null);
      }
      return parents.get(sha);
    },
    view: (id) => { try { return JSON.parse(gh(['run', 'view', String(id), '--repo', repo, '--json', 'jobs'])); } catch { return null; } },
    notes: (jobId) => jobAnnotations(repo, jobId),
    rerun: (id) => {
      try { gh(['run', 'rerun', String(id), '--repo', repo, '--failed']); } catch (e) { return String(e?.stderr || e?.message || e).trim().split('\n').pop(); }
      taken?.(`reran run ${id} to judge a red default branch (revert-first)`);
      return true;
    },
    // Whether the revert of `sha` is clean on the branch's tip: a later commit touching a file it changed,
    // and git merge-tree of its first parent onto the tip with `sha` as the base. Read from a fresh
    // fetch only: a stale tip could hide the later commit. A later merge counts by its first-parent diff.
    revertable: (sha) => {
      if (!fetch()) return { later: null, clean: null };
      const files = git(['diff', '--name-only', `${sha}^1`, sha]);
      if (!files.ok) return { later: null, clean: null };
      const list = files.out.split('\n').filter(Boolean);
      const touched = list.length ? git(['log', '--first-parent', '--diff-merges=first-parent', '--format=', '--name-only', `${sha}..origin/${branch}`, '--', ...list]) : { ok: true, out: '' };
      const later = touched.ok ? [...new Set(touched.out.split('\n').filter(Boolean))] : null;
      const tree = git(['merge-tree', '--write-tree', `--merge-base=${sha}`,`origin/${branch}`, `${sha}^1`]);
      return { later, clean: tree.ok ? true : tree.status === 1 ? false : null };
    },
    log: (line) => { mkdirSync(state, { recursive: true }); appendFileSync(logPath(state), `${JSON.stringify(line)}\n`); },
    save: (kept) => { mkdirSync(state, { recursive: true }); writeFileSync(statePath(state), `${JSON.stringify(kept, null, 2)}\n`); },
  };
}
