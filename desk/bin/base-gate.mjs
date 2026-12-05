#!/usr/bin/env node
// The base gate: the check a feature-mode batch's base passes before its promotion PR leaves draft.
//
// pass.mjs starts it in the background on each slice (a set number of children merged into the base,
// a milestone child merged, or every child merged), because the base's
// full suites can outlast the Bash tool's 10-minute limit, and reads its result from the queue on
// later passes. In the base worktree it merges the default branch in (as every sync does), then runs
// every acceptance spec and the repo's Typecheck, Lint and Unit tests. It passes only when each one
// passes, no spec under the acceptance directory is still marked expected-fail or skipped, and none of
// the promotion PR's own §4 Required checks is red, its review gates aside while it is a draft
// (pass/base-gate.mjs baseGateRed), and, on a draft whose required check CI skipped, each §4 Base checks
// check passed on its head (baseChecksHold); then the promotion PR is marked ready (config §3 pr-ready),
// and the merge waits for the required run that starts.
// Merging the promotion PR stays the person's.
// An acceptance directory several epics share holds the batch to its own specs only: those the base
// changed against the default branch (spine-check.mjs batchSpecPaths). Another epic's are not run.
//
// The result is the queue's `gate`: { state: 'passed' | 'failed', sha, started, finished, failures,
// close_out, pr, ready, note, slice, conflict }. `close_out` is the epic's criteria no spec covers, which the
// close-out checks one by one; null when the criteria could not be read. `slice` is pass.mjs's record
// of the children the run covers, kept as it was. `conflict` is the files merging the default branch
// in conflicted on, which pass.mjs hands to its base conflict fix worker (base-fix.mjs); else null.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { readQueue, crashShowsPerson, describeCrash } from './batch-state.mjs';
import { ensureBaseWorktree, syncBase, mergedTreeCheck } from './base-sync.mjs';
import { baseSyncSlot, openPrLookup } from './preview-slot.mjs';
import { declarations, ownedSpecs, specFilesAt, runSpecs, batchSpecPaths, idScope } from './spine-check.mjs';
import { runItem } from './baseline.mjs';
import { takesFiles } from './test-scope.mjs';
import { normaliseRollup, parseStateChecks } from './gate.mjs';
import { baseGateRed, baseChecksHold } from './pass/base-gate.mjs';
import { logTaken } from './standing.mjs';
import { sleepSync } from './dir-lock.mjs';

// How long a passed gate waits for a draft promotion PR's §4 Base checks to finish, and how often it reads them.
const BASE_CHECKS_WAIT_MS = 60 * 60 * 1000;
const BASE_CHECKS_POLL_MS = 60 * 1000;

const BIN = E.runBin();
const started = new Date().toISOString();
const failures = [];
// The base's head as pass.mjs read it when it started this run, until a sync succeeds here. pass.mjs
// runs the gate again only once origin's base differs from the recorded sha, so a run that could not
// sync must record that head, never a stale local one, or every pass would start it again.
let sha = null;
try { sha = readQueue(E.queueFile()).gate?.sha ?? null; } catch { /* read again below */ }
// The base worktree, once this run has synced it clean: whatever the checks then write there is put
// back, however the run ends. Before that, anything in it is the person's.
let ours = null;
// The files a sync of the base met in conflict, for the pass's conflict fix worker; null otherwise.
let conflict = null;
// What §4 Merged-tree check said of the merge, when that is why the sync stopped; `conflict` is then [].
let treeCheck = null;
const git = (cwd, args) => { try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

// The promotion PR's red §4 Required checks (baseGateRed) and, on a draft CI skipped, its §4 Base checks
// (baseChecksHold): { red, base, draft }, or { why } where they could not be read, which leaves the PR as it is.
function promotionChecks(pr) {
  try {
    const repo = E.ghRepo();
    const v = JSON.parse(execFileSync('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'isDraft,statusCheckRollup'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    const list = (id) => { const x = E.configValues(id); return x && !E.isNone(x) ? x : []; };
    const { checks: stateChecks, errors } = parseStateChecks(E.configValues('state-checks'));
    if (errors.length) return { why: `config §4 State checks does not parse (${errors.join(', ')}), so PR #${pr}'s checks were not read: run /desk-setup` };
    const draft = v.isDraft === true;
    const checks = normaliseRollup(v.statusCheckRollup ?? []);
    const required = list('required-checks');
    return { red: baseGateRed(checks, { required, stateChecks, draft }), base: baseChecksHold(checks, { required, baseChecks: list('base-checks'), draft }), draft };
  } catch (e) {
    return { why: `PR #${pr}'s checks could not be read (${String(e.stderr ?? e.message).trim().split('\n').pop()}), so it was left as it is: gh pr checks ${pr}` };
  }
}

// Whatever happens, the queue gets a result: a gate that dies silently would hold the batch for ever.
function finish(extra = {}) {
  // An install or a lint fixer can write to the base worktree, and the next sync refuses a dirty one.
  if (ours && git(ours, ['status', '--porcelain'])) {
    git(ours, ['checkout', '-q', '--', '.']);
    git(ours, ['clean', '-fdq']);
  }
  const Q = readQueue(E.queueFile());
  const pr = Q.promotion?.pr ?? null;
  let ready = false;
  let note = null;
  if (pr != null) {
    let r = promotionChecks(pr);
    // Its base's full suite on CI started with the push this run synced, so it is waited for, bounded,
    // once the gate's own run has passed.
    for (const until = Date.now() + BASE_CHECKS_WAIT_MS; !failures.length && !r.why && r.base.waiting.length && Date.now() < until;) {
      sleepSync(BASE_CHECKS_POLL_MS);
      r = promotionChecks(pr);
    }
    if (r.why) note = r.why;
    else {
      for (const n of r.red) failures.push(`promotion PR #${pr}'s required check "${n}" failed${r.draft ? '' : ' out of draft'}`);
      for (const n of r.base.red) failures.push(`promotion PR #${pr}'s base check "${n}" did not pass on its head, and CI does not run on the draft`);
      if (r.base.waiting.length && !failures.length) {
        note = `PR #${pr} stays draft: CI does not run on a draft, and its §4 Base checks ${r.base.waiting.map((n) => `"${n}"`).join(', ')} had not passed on its head after ${BASE_CHECKS_WAIT_MS / 60000} minutes: once ${r.base.waiting.length > 1 ? 'they pass' : 'it passes'}, gh pr ready ${pr} --repo ${E.ghRepo()}`;
      }
    }
  }
  if (!failures.length && pr != null && note == null) {
    const repo = E.ghRepo();
    if (E.classPerm('undraft') === 'yes') {
      try {
        execFileSync('gh', ['pr', 'ready', String(pr), '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'] });
        ready = true;
        try { logTaken(E.stateDir(), 'undraft', E.standingAnswer('undraft'), { what: `undrafted the base's PR #${pr}`, pr }); } catch { /* the log never undoes the undraft */ }
      } catch (e) {
        note = `PR #${pr} could not leave draft (${String(e.stderr ?? e.message).trim().split('\n').pop()}): gh pr ready ${pr} --repo ${repo}`;
      }
    } else {
      note = `config §3 ${E.classKey('undraft')} is "${E.standingAnswer('undraft').answer}": undraft PR #${pr} yourself (gh pr ready ${pr} --repo ${repo})`;
    }
  }
  const gate = {
    state: failures.length ? 'failed' : 'passed', sha, started, finished: new Date().toISOString(), pid: process.pid,
    failures, close_out: null, pr, ready, note, slice: Q.gate?.slice ?? null, conflict, tree_check: treeCheck, ...extra,
  };
  execFileSync('node', [join(BIN, 'queue.mjs'), 'set-batch', `gate=${JSON.stringify(gate)}`], { stdio: ['ignore', 'ignore', 'inherit'] });
  console.log(`base gate ${gate.state} at ${sha ?? '?'}${failures.length ? `:\n  ${failures.join('\n  ')}` : ''}${note ? `\n${note}` : ''}`);
}
crashShowsPerson((e) => {
  failures.push(`the gate crashed: ${describeCrash(e).split('\n')[0]}`);
  try { finish(); } catch (err) { console.error(describeCrash(err)); }
});

E.applyBatchBase();
const BASE = E.batchBase();
const SOURCE = E.configValue('default-branch');
const STATE = E.stateDir();
const Q = readQueue(E.queueFile());

const tail =(out) => String(out ?? '').trim().split('\n').slice(-3).join(' ').slice(0, 300);
const items = (id) => { const v = E.configValues(id); return v && !E.isNone(v) ? v.map(E.parseCommandItem) : []; };

// The epic's criteria no spec covers: every criterion the spine was not asked to write a spec for.
function closeOut() {
  try {
    const x = JSON.parse(readFileSync(join(STATE, 'expansion.json'), 'utf8'));
    if (!Q.epic || x.parent !== Q.epic || !Array.isArray(x.criteria)) return null;
    const specced = new Set(Q.spine_ids ?? []);
    return x.criteria.map((c) => c.id).filter((id) => !specced.has(id));
  } catch { return null; }
}

function gate() {
  if (!BASE || !SOURCE || BASE === SOURCE) { failures.push('the batch has no base'); return; }
  const wt = ensureBaseWorktree({ main: E.repoRoot(), worktrees: E.worktreesDir(), base: BASE });
  if (!wt.ok) { failures.push(`base worktree: ${wt.why}`); return; }
  const path = wt.path;

  // The same grant every sync needs: one approval per batch where it is `ask`.
  const { perm, key, ok: push } = E.basePushGrant();
  // Its push starts a preview build, so it holds the preview-build slot as the pass's sync does, waiting
  // for a build in flight: the gate runs in the background.
  const repo = E.ghRepo();
  const slot = baseSyncSlot(BASE, { repo, openPr: openPrLookup(repo), wait: E.PREVIEW_WAIT_S });
  const s = syncBase({ path, base: BASE, branch: SOURCE, push, check: mergedTreeCheck(), slot });
  if (!s.ok) {
    if (s.reason === 'conflict' || s.reason === 'check') conflict = s.files;
    if (s.reason === 'check') treeCheck = s.check;
    failures.push(s.reason === 'conflict' ? `merging ${SOURCE} into ${BASE} conflicts (${s.files.join(', ')}): the pass hands it to a conflict fix worker where §3 lets one resolve it`
      : s.reason === 'check' ? `merging ${SOURCE} into ${BASE} fails §4 Merged-tree check (${s.check.command}), nothing pushed: the pass hands it to a fix worker where §3 lets one`
      : s.reason === 'permission' ? `${s.recreate ? `${BASE} is missing on origin (merged into ${SOURCE}, then deleted)` : `${BASE} is ${s.merged} commit(s) behind ${SOURCE}`} and config §3 ${key} is "${perm}", so it was not ${s.recreate ? 'recreated' : 'synced'}${perm === 'ask' ? ': run passes with AUTOPILOT_BASE_PUSH_APPROVED=1' : ''}`
        : `syncing ${BASE}: ${s.why}`);
    return;
  }
  // A push the base-push class took is listed under Taken for you where its standing row is yes.
  if (!s.dry && (s.merged || s.recreated)) {
    try { logTaken(STATE, 'base-push', E.standingAnswer('base-push'), { what: s.recreated ? `recreated ${BASE} at ${SOURCE}'s head and pushed it` : `merged ${s.merged} commit(s) from ${SOURCE} into ${BASE} and pushed it` }); } catch { /* the log never undoes the push */ }
  }
  sha = git(path, ['rev-parse', 'HEAD']);
  ours = path;
  const prefix = E.commandPrefix();
  const run = (lock, { dir, cmd }) => runItem({ bin: BIN, root: path, dir, cmd, lock, prefix });

  for (const it of items('install-cmd')) {
    const r = run('install', it);
    if (r.code !== 0) { failures.push(`§4 Install (${it.cmd}) failed with exit ${r.code}: ${tail(r.out)}`); return; }
  }

  // Every acceptance spec: none still held, and the specs of every criterion id passing when run: the
  // ids this epic's spine was asked for, and any other id a spec there is titled with. Where the base
  // changed specs under the directory, only those are this batch's: another epic's, titled with the
  // same ids, are neither held to nor run (each run takes only its id's files). Where it changed none,
  // every spec there counts and the command runs as configured, as before.
  let specDir = null;
  let cmd = null;
  try {
    const v = E.configValues('acceptance-specs');
    if (v && !E.isNone(v)) { specDir = v[0]; cmd = v.find((x) => x.includes('{ids}')) ?? null; }
  } catch (e) { failures.push(e.message); }
  if (!specDir || !cmd) failures.push('config §4 Acceptance specs names no spec directory and command taking {ids}');
  else {
    const mine = batchSpecPaths({ worktree: path, source: SOURCE, base: BASE, baseRef: 'HEAD', specDir });
    const files = specFilesAt(path, 'HEAD', specDir, mine);
    for (const f of files) {
      for (const d of declarations(f.path, f.text).filter((x) => x.held)) failures.push(`"${d.title}" in ${f.path} is still ${d.held}`);
    }
    // Bounded the way ownedSpecs matches a title, so a Python name (`test_dod4_…`) yields its id too.
    const titled = files.flatMap((f) => declarations(f.path, f.text))
      .flatMap((d) => [...d.title.matchAll(/(?:^|[^A-Za-z0-9])(AC|DoD)(\d+)(?![A-Za-z0-9])/gi)].map((m) => `${/^ac$/i.test(m[1]) ? 'AC' : 'DoD'}${m[2]}`));
    const ids = [...new Set([...(Q.spine_ids ?? []), ...titled])];
    for (const { id, specs } of ownedSpecs(files, ids)) {
      if (!specs.length) { failures.push(`${id}: no spec titled with it on ${BASE}`); continue; }
      const r = runSpecs({ bin: BIN, root: path, item: cmd, id, scope: idScope(specDir, mine, specs) });
      if (!r.ok) failures.push(`${id}: ${specs.map((x) => `"${x.title}" in ${x.path}`).join(', ')} fails when run (${r.command}): ${tail(r.out)}`);
    }
  }

  // The repo's own checks, each under its lock, the test runner capped as a worker's is.
  const capRaw = E.configValue('test-cap');
  const cap = /^\d+$/.test(String(capRaw ?? '').trim()) ? String(capRaw).trim() : null;
  for (const [id, label] of [['typecheck-cmd', 'Typecheck'], ['lint-cmd', 'Lint'], ['test-cmd', 'Unit tests']]) {
    for (const it of items(id)) {
      const c = id === 'test-cmd' && cap && takesFiles(it.cmd) ? `${it.cmd} --maxWorkers=${cap}` : it.cmd;
      const r = run(E.lockFor(id), { dir: it.dir, cmd: c });
      if (r.code !== 0) failures.push(`§4 ${label} (${it.dir === '.' ? '' : `${it.dir}: `}${c}) failed with exit ${r.code}: ${tail(r.out)}`);
    }
  }
}

gate();
finish({ close_out: closeOut() });
