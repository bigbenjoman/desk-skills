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
import { LEASE_ENV, baseSyncSlot, openPrLookup } from './preview-slot.mjs';
import { declarations, ownedSpecs, specFilesAt, runSpecs, batchSpecPaths, idScope } from './spine-check.mjs';
import { gateLint, runItem } from './baseline.mjs';
import { machineCap, machineCeiling, workerWeight } from './borrow.mjs';
import { releaseLint, reserveForLint } from './mem-lease.mjs';
import { changesIn, takesFiles } from './test-scope.mjs';
import { withBaseSyncLock, promotionChecks, readyPromotion } from './promotion-owner.mjs';
import { logTaken } from './standing.mjs';
import { sleepSync } from './dir-lock.mjs';
import { cutText } from './cut-text.mjs';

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
  // The promotion PR's red §4 Required checks, its §4 Base checks on a draft CI skipped, and its
  // undraft: the same reads the merge driver takes (promotion-owner.mjs promotionChecks, readyPromotion).
  let repo = null;
  if (pr != null) {
    try { repo = E.ghRepo(); } catch (e) { note = `PR #${pr}'s checks could not be read (${e.message}), so it was left as it is: gh pr checks ${pr}`; }
  }
  if (pr != null && repo) {
    let r = promotionChecks(pr, repo);
    // Its base's full suite on CI started with the push this run synced, so it is waited for, bounded,
    // once the gate's own run has passed.
    for (const until = Date.now() + BASE_CHECKS_WAIT_MS; !failures.length && !r.why && r.base.waiting.length && Date.now() < until;) {
      sleepSync(BASE_CHECKS_POLL_MS);
      r = promotionChecks(pr, repo);
    }
    if (r.why) note = r.why;
    else {
      for (const n of r.red) failures.push(`promotion PR #${pr}'s required check "${n}" failed${r.draft ? '' : ' out of draft'}`);
      for (const n of r.base.red) failures.push(`promotion PR #${pr}'s base check "${n}" did not pass on its head, and CI does not run on the draft`);
      if (r.base.waiting.length && !failures.length) {
        note = `PR #${pr} stays draft: CI does not run on a draft, and its §4 Base checks ${r.base.waiting.map((n) => `"${n}"`).join(', ')} had not passed on its head after ${BASE_CHECKS_WAIT_MS / 60000} minutes: once ${r.base.waiting.length > 1 ? 'they pass' : 'it passes'}, gh pr ready ${pr} --repo ${repo}`;
      }
    }
  }
  if (!failures.length && pr != null && note == null) ({ ready, note } = readyPromotion(pr, repo, { what: `undrafted the base's PR #${pr}` }));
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

const tail =(out) => cutText(String(out ?? '').trim().split('\n').slice(-3).join(' '), 300);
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

// Lints the base in `path`: §4 Related lint on the files the batch changed against the default branch, or
// §4 Lint in full (baseline.mjs gateLint). It waits for memory beside the workers for as long as it takes,
// before it asks for the lint's lock, so a suite never queues behind a lint that is only waiting.
function lintBase(path, run) {
  const fullItems = items('lint-cmd');
  if (!fullItems.length) return;
  const relatedItems = items('related-lint-cmd');
  const plan = gateLint({ changes: relatedItems.length ? changesIn(path, `origin/${SOURCE}...HEAD`) : null, relatedItems, fullItems });
  console.log(`base lint: ${plan.items.map((i) => `${i.dir === '.' ? '' : `${i.dir}: `}${i.label}`).join(' · ') || 'nothing to lint'} (${plan.reason})`);
  if (!plan.items.length) return;
  const cap = machineCap() ?? E.concurrencyLimits().cap;
  const { gb: weight } = workerWeight(E.configValue('worker-memory'), { ceiling: machineCeiling(), cap });
  const mem = reserveForLint({ env: LEASE_ENV, cap, weight, label: `${E.ghRepo()} base lint on ${BASE}`, wait: Infinity,
    say: (l) => console.log(`${new Date().toISOString()} ${l}`) });
  try {
    for (const it of plan.items) {
      const r = run(E.lockFor(it.of ? 'related-lint-cmd' : 'lint-cmd'), { dir: it.dir, cmd: it.run });
      if (r.code !== 0) failures.push(`§4 ${it.of ? 'Related lint' : 'Lint'} (${it.dir === '.' ? '' : `${it.dir}: `}${it.label}) failed with exit ${r.code}: ${tail(r.out)}`);
    }
  } finally { releaseLint({ env: LEASE_ENV, id: mem.id }); }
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
  const s = withBaseSyncLock(STATE, BASE, () => syncBase({ path, base: BASE, branch: SOURCE, push, check: mergedTreeCheck(), slot }));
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
    if (id === 'lint-cmd') { lintBase(path, run); continue; }
    for (const it of items(id)) {
      const c = id === 'test-cmd' && cap && takesFiles(it.cmd) ? `${it.cmd} --maxWorkers=${cap}` : it.cmd;
      const r = run(E.lockFor(id), { dir: it.dir, cmd: c });
      if (r.code !== 0) failures.push(`§4 ${label} (${it.dir === '.' ? '' : `${it.dir}: `}${c}) failed with exit ${r.code}: ${tail(r.out)}`);
    }
  }
}

gate();
finish({ close_out: closeOut() });
