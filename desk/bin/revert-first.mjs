// Revert first: a desk merge that turns the default branch red on a lane that runs only after merge
// (a push or schedule workflow that ran no pull_request run on the PR's head, so the merge gate never
// saw it) is answered by reverting that merge, not by a repair worker. This module reads such lanes,
// re-runs their failed jobs once, and keeps one line per merge in the shadow log; config §3b
// `revert-first` is off, shadow or on, and at shadow and on it only reads, re-runs and logs.
//
// A merge is judged on its merge commit M, for RED_WINDOW_MS after it merged, until it settles:
//   green           every push run on M completed and none failed
//   not-post-merge  every failed run's workflow ran on the PR too (the tests lane: the PR's own gate)
//   parent-red      a failed lane was not green at M's first parent, so M did not turn it red
//   no-rerun        §3 ci-rerun is not yes, so the one re-run the judgement needs cannot be had
//   passed-on-rerun the failed lanes passed when re-run once
//   runner          after the re-run every failed job is the runner's (runnerFault, a setup step, a timeout)
//   red             still red after one re-run, on the code: a revert candidate, which revertVerdict
//                   makes would-revert, or would-repair where a later commit on the default branch touches
//                   a file M changed or the revert does not apply cleanly
//
// The state, <state>/revert-first.json: { merges: { <sha>: { ticket, pr, seen, reran?: [{ id, attempt }],
//   settled?: { verdict, at } } } }, an entry dropped KEEP_MS after it was first seen.
// The shadow log, <state>/revert-first.jsonl, one line per settled red lane:
//   { at, mode, ticket, pr, sha, parent, verdict, would, lanes: [{ name, id, url }], why }
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mergedTickets } from './post-merge.mjs';
import { gh as ghCall, runnerFault, jobAnnotations } from './gate.mjs';
import { setupFailed, timedOut } from './base-red.mjs';

export const FILE = 'revert-first.json';
export const LOG = 'revert-first.jsonl';
export const MODES = Object.freeze(['off', 'shadow', 'on']);
export const DEFAULT_MODE = 'shadow';
export const RED_WINDOW_MS = 24 * 3600e3;
export const KEEP_MS = 3 * RED_WINDOW_MS;
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const short = (sha) => String(sha ?? '?').slice(0, 12);
const names = (lanes) => lanes.map((r) => `"${r.name}"`).join(', ');
const plural = (xs) => (xs.length === 1 ? '' : 's');

// The row's mode: off, shadow or on, case-blind; unset or unreadable is the default.
export function revertFirstMode(raw) {
  const v = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase();
  return MODES.includes(v) ? v : DEFAULT_MODE;
}

export const statePath = (state) => join(state, FILE);
export const logPath = (state) => join(state, LOG);
export function readState(state) {
  try { const v = JSON.parse(readFileSync(statePath(state), 'utf8')); return v && typeof v.merges === 'object' && v.merges ? v : { merges: {} }; } catch { return { merges: {} }; }
}
export function readShadowLog(state) {
  try { return readFileSync(logPath(state), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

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
  const done = (r) => String(r?.status ?? 'completed').toLowerCase() === 'completed' && r?.conclusion != null;
  const failed = runs.filter((r) => done(r) && FAILED.has(String(r.conclusion).toLowerCase()));
  const reran = rec?.reran ?? [];
  if (!reran.length) {
    // Judged once every run has ended, so a lane still going is never passed over.
    if (!runs.every(done)) return { wait: 'its push runs are still going' };
    if (!failed.length) return { settle: 'green', lanes: [], why: 'every push run on it passed' };
    const pr = read.prWorkflows();
    if (pr == null) return { wait: 'the PR\'s own runs could not be read' };
    const lanes = failed.filter((r) => !pr.includes(r.workflow_id));
    if (!lanes.length) return { settle: 'not-post-merge', lanes: [], why: `its failed run${plural(failed)} ${names(failed)} ran on the PR too, so the merge gate's to judge` };
    const parent = read.parentRuns();
    if (parent == null) return { wait: 'the runs on its first parent could not be read' };
    const notGreen = lanes.filter((l) => !parent.some((p) => p.workflow_id === l.workflow_id && done(p) && String(p.conclusion).toLowerCase() === 'success'));
    if (notGreen.length) return { settle: 'parent-red', lanes: notGreen, why: `${names(notGreen)} ${notGreen.length === 1 ? 'was' : 'were'} not green at its first parent, so this merge did not turn ${notGreen.length === 1 ? 'it' : 'them'} red` };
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
export const rerunLine = (mode, m, j, refused) => `revert-first (${mode}): ${m.ticket} PR #${m.pr} at ${short(m.sha)}: ${j.why}${refused.length ? `, but GitHub refused it (${refused.join('; ')}), so it settles as not re-run` : ''}`;

// One pass of the step. `io` holds the reads and writes (ghIo below), so a test can stub them all.
// -> the lines for the pass's report.
export function revertFirstStep({ state, queue, branch, mode, perm, io, now = Date.now() }) {
  if (mode === 'off') return [];
  const kept = readState(state);
  const at = new Date(now).toISOString();
  const lines = [];
  // Only a desk merge into the default branch, with its merge commit read, inside the window.
  const merges = mergedTickets(queue).filter((m) => m.own && (!m.base || m.base === branch) && now - Date.parse(m.merged_at) <= RED_WINDOW_MS);
  for (const m of merges) {
    const sha = m.own;
    const rec = kept.merges[sha] ?? { ticket: m.ticket, pr: m.pr, seen: at };
    if (rec.settled) continue;
    const parent = () => io.parent(sha);
    const read = {
      runs: () => io.runs(sha),
      prWorkflows: () => io.prWorkflows(m.pr),
      parentRuns: () => { const p = parent(); return p ? io.runs(p) : null; },
      view: (id) => io.view(id),
      notes: (jobId) => io.notes(jobId),
    };
    const j = judge(rec, read, { perm });
    const merge = { ticket: m.ticket, pr: m.pr, sha };
    if (j.wait) { kept.merges[sha] = rec; continue; }
    if (j.rerun) {
      const refused = [];
      for (const r of j.rerun) { const out = io.rerun(r.id); if (out !== true) refused.push(`run ${r.id}: ${out}`); }
      lines.push(rerunLine(mode, merge, j, refused));
      kept.merges[sha] = refused.length
        ? { ...rec, settled: { verdict: 'no-rerun', at } }
        : { ...rec, reran: j.rerun };
      if (refused.length) io.log({ at, mode, ...merge, parent: parent(), verdict: 'no-rerun', would: null, lanes: lanesOf(j.lanes), why: `the re-run was refused: ${refused.join('; ')}` });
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
const lanesOf = (lanes) => lanes.map((r) => ({ name: r.name, id: String(r.id), url: r.url ?? null }));

// The step's reads and writes on GitHub and the main checkout `cwd`, for the pass.
export function ghIo({ state, repo, branch, cwd, gh = ghCall }) {
  const api = (path) => { try { return JSON.parse(gh(['api', path])); } catch { return null; } };
  const git = (args) => { try { return { ok: true, out: execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { ok: false, status: e?.status ?? null, out: String(e?.stdout ?? '') }; } };
  const parents = new Map();
  let fetched = false;
  const fetch = () => { if (!fetched) { fetched = true; git(['fetch', '-q', 'origin', branch]); } };
  return {
    runs: (sha) => {
      const page = api(`repos/${repo}/actions/runs?head_sha=${sha}&branch=${encodeURIComponent(branch)}&event=push&per_page=100`);
      if (!Array.isArray(page?.workflow_runs) || Number(page.total_count) > page.workflow_runs.length) return null;
      return page.workflow_runs.map((r) => ({ id: r.id, name: r.name, workflow_id: r.workflow_id, status: r.status, conclusion: r.conclusion, attempt: r.run_attempt, url: r.html_url }));
    },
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
    rerun: (id) => { try { gh(['run', 'rerun', String(id), '--repo', repo, '--failed']); return true; } catch (e) { return String(e?.stderr || e?.message || e).trim().split('\n').pop(); } },
    // Whether the revert of `sha` is clean on the branch's tip: a later commit touching a file it changed,
    // and git merge-tree of its first parent onto the tip with `sha` as the base.
    revertable: (sha) => {
      fetch();
      const files = git(['diff', '--name-only', `${sha}^1`, sha]);
      if (!files.ok) return { later: null, clean: null };
      const list = files.out.split('\n').filter(Boolean);
      const touched = list.length ? git(['log', '--format=', '--name-only', `${sha}..origin/${branch}`, '--', ...list]) : { ok: true, out: '' };
      const later = touched.ok ? [...new Set(touched.out.split('\n').filter(Boolean))] : null;
      const tree = git(['merge-tree', '--write-tree', `--merge-base=${sha}`,`origin/${branch}`, `${sha}^1`]);
      return { later, clean: tree.ok ? true : tree.status === 1 ? false : null };
    },
    log: (line) => { mkdirSync(state, { recursive: true }); appendFileSync(logPath(state), `${JSON.stringify(line)}\n`); },
    save: (kept) => { mkdirSync(state, { recursive: true }); writeFileSync(statePath(state), `${JSON.stringify(kept, null, 2)}\n`); },
  };
}
