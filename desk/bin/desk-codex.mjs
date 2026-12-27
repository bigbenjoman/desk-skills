#!/usr/bin/env node
// The one way a review runs codex with the codex lever on (config §3b Phase 0 levers).
//
//   desk-codex probe   [--cd <dir>]          CODEX_OK, from a passing probe under an hour old or a new one
//   desk-codex finder  [--cd <dir>] [--base <ref>] <prompt>  the cold finder's call
//   desk-codex refuter [--cd <dir>] <prompt>                 one refutation
//   desk-codex settings [--cd <dir>] [--base <ref>]          the model, effort and timeout each role runs at
//
// Every call is `codex exec --sandbox read-only --skip-git-repo-check` with the model and effort config
// §3b "Codex review" names for its role, passed on the command line so ~/.codex/config.toml's own
// never apply; `default` pins the login's verified native model. Before
// any call each role's model is checked against the Codex login's catalog (codex-catalog.mjs): a role
// whose model it does not list runs at its fallback (codex-catalog.mjs fallbackModel: the other role's
// model where the catalog lists it, else the catalog's first), said on stderr as `desk-codex: model
// fallback: <the row, the role, the model and the models the login offers>, so the <role> runs at
// <model>`; settings prints the model it falls back to. With no model left to fall back to it is a
// config fault, exit 78. An unreadable catalog also holds the call. Where §3b "Codex risky paths" names globs, the finder runs at the row's
// `risky` effort when the diff from --base's merge base to HEAD in --cd touches one; settings then adds
// `risky=<the file that chose it>` or `risky=no`, and the finder says which on stderr. Without --base
// no diff is read and the finder runs at its own effort. Its stdin is /dev/null, so it never waits on a terminal. Stdout is
// codex's final message alone, read from its --output-last-message file: the progress codex prints
// is dropped. A call still running at the row's timeout is ended, with its process group, and prints
// `desk-codex: timed out after <n>s` on stderr, exit 124: the review records that seat as died.
// A worker can pass no codex flag through this: only a role, --cd and the prompt.
//
// After each call on Codex it reads the call's own session log in the login's folder and says on stderr
// `desk-codex: ran <model> at <effort>` (or that codex reported none), which the review records as the
// model that ran, and `desk-codex: allowance <the login's weekly reading>`. Both go, with the role, the
// checkout's head and the model configured, in the state directory's codex-review-calls.jsonl
// (codex-usage.mjs logReviewCall), never into the review's PR text. A call whose log names a model other
// than the one the row names for its role has failed, whatever it answered: it says so, exit 77, and the
// review records the seat as died with that reason.
//
// With a subscriptions file, each probe runs on the repo's reviews subscription: its reviewer pin in
// the file's Repos table, else this computer's reviews default, the Codex default (codex-login.mjs),
// with CODEX_HOME set for it. The probe records that subscription for the checkout it runs from, and
// the review's finder and refuter calls keep it, so a review that started on #4 finishes on #4 when
// the default changes; the next review's probe resolves it afresh. Each call says
// `desk-codex: on Codex login <name>` and `desk-codex: on subscription #<n> Codex <plan>` on stderr for
// the review record; a default of ~/.codex with no other Codex folder runs as it always has. A
// subscription at its limit, signed out, blocked, or held after slow starts (codex-holds.mjs) is never
// swapped for another: no call runs, it says why and, at a limit or in a slow-start hold,
// `waits until <ISO time>`, exit 76, and the review waits. Off, a pin naming no
// subscription or a kind desk cannot review on: no call runs, it says why, exit 75, and the review
// records the seat as died.
//
// A Claude login or an OpenCode Go subscription reviews too: each call is then `claude -p` with the
// read-only tools alone (codex-exec.mjs claudeArgs), on that login's folder at CLAUDE_REVIEW_MODEL and
// the role's §3b effort, or on OpenCode's endpoint with that subscription's model and key
// (worker-endpoint.mjs), its credential denied to those tools. Having no shell, a finder there is given
// the diff from --base as a file to Read. Each call also says `desk-codex: vendor <claude|opencode-go>`, the vendor the
// review records for its codex seat, and settings adds ` vendor=<that vendor>`. A call whose model is
// Fable, or not one desk can fix, sends nothing: a wait, exit 76, naming the subscription and the model.
// So is one that cannot start there (claude not found, the endpoint refusing the subscription, the account
// answering 401, 403 or 429): the review never moves to Codex. A finished call says `desk-codex: model
// confirmed: <the models claude reported>`; one that reported another than the model asked for, or none,
// has failed, exit 77, as a Codex call has.
//
// A configured model the reviews subscription will not serve: the probe tries each §3b Codex review
// model, the finder's and the refuter's, and a call codex answers with a model not found, not
// accessible or not in its catalog (codex-catalog.mjs modelRefusal) records the model in the probe
// record and runs again at the role's fallback, saying `desk-codex: model fallback: …`. Later
// calls on that login run the role at its fallback from the start, and settings adds
// ` unservable=<role>:<model>` while the row still names it. Only where no fallback is left (every
// model the catalog lists refused, the catalog unreadable, or the row's `default` refused) is it a configuration fault
// (DS-1474): `desk-codex: config fault: config §3b Codex review <role> model <model> is not servable
// on <the subscription> …` on stderr for each refused model, no answer, exit 78. The review does not
// run codex then: it records the fault line as the results file's `codex.fault`, so a verdict that ran
// same-vendor for it says why. A codex CLI that lacks a flag desk passes (host-eligibility.mjs
// codexCliFault) is one too, `desk-codex: config fault: this host's <version> does not accept <flag> …`.
// So is a call desk's own policy refused (worker-policy.mjs, native-worker-config.py), naming the policy
// file, why and the arguments, and needs-you lists it for the repo.
//
// Exit: 0 answered · codex's (or claude's) own non-zero exit · 124 timed out · 75 no login can take it ·
// 76 the review waits for its subscription · 77 the call ran another model than the role runs at · 78 a
// configured model the login cannot serve, with no fallback it serves, a codex CLI lacking a flag, or a
// call desk's policy refused · 127 codex did not start, or its login was blocked during the call · 2 usage ·
// 3 lever off or §3 refuses.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as E from './desk-env.mjs';
import { CLAUDE_REVIEW_MODEL, askedModel, codexCallLogin, reviewHold } from './codex-login.mjs';
import { GO } from './logins.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { secretDenies } from './bench.mjs';
import { keyDenies } from './worker-endpoint.mjs';
import { reviewWaitQuestion } from './review-wait.mjs';
import { cdAndPrompt, claudeReviewCall, diffFiles, execArgs, finderRun, readOnlyCall, reportCall } from './codex-exec.mjs';
import { noteReviewCall, refusal } from './codex-refusals.mjs';
import { catalogRefusal, isFixedNativeModel, ownSlug, readNative, routeGuard, unqualifiedModel } from './worker-policy.mjs';
import { slowWhy } from './codex-holds.mjs';
import { REVIEW_ROW, fallbackModel, modelRefusal, notListed, readCatalog, unreadableLine } from './codex-catalog.mjs';
import { codexHome, recordReviewCall } from './codex-usage.mjs';
import { CODEX_PROBE_PROMPT as PROBE_PROMPT } from './prompt-openings.mjs';
import { SUBCOMMANDS } from './desk-codex-commands.mjs';
import { asker } from './subcommands.mjs';

const EXIT_FAULT = 78;
const PROBE_FRESH_MS = 60 * 60 * 1000;
const say = (m) => process.stderr.write(`desk-codex: ${m}\n`);
const usage = () => { say('usage: desk-codex probe [--cd <dir>] | finder [--cd <dir>] [--base <ref>] <prompt> | refuter [--cd <dir>] <prompt> | settings [--cd <dir>] [--base <ref>]'); process.exit(2); };

// `conf` is the row as configured; `cfg` the same with each role's model the login cannot serve
// replaced by its fallback (fallBack below).
let cfg, conf, riskyGlobs;
// --subcommands prints the roles (subcommands.mjs asker) and calls no codex, so nothing here stops it.
const print = process.argv[2] === '--subcommands';
if (!print) try {
  if (!E.leverOn('codex')) { say('the codex lever is off (config §3b Phase 0 levers): run codex as the review skill says for the lever off'); process.exit(3); }
  if (E.permission('codex-review') === 'no') { say('config §3 codex-review is no: nothing is sent to codex'); process.exit(3); }
  conf = cfg = E.codexReview();
  riskyGlobs = E.codexRiskyPaths();
} catch (e) { say(e.message); process.exit(3); }

// The finder's model and effort for the diff from `base` in `cd`, and the file that chose the risky
// effort (null for none). `risky` is undefined where no risky paths are named: nothing to record.
function finderFor(cd, base) {
  if (!riskyGlobs.length) return { ...cfg.finder, risky: undefined };
  if (!base) return { ...cfg.finder, risky: null };
  let files;
  try { files = diffFiles(base, cd); } catch (e) { say(`git diff ${base}...HEAD failed in ${cd ?? 'the current directory'}: ${String(e.stderr || e.message).trim().split('\n')[0]}`); process.exit(2); }
  return finderRun(cfg, riskyGlobs, files);
}

const describe = () => { const f = runAt(cfg.finder), r = runAt(cfg.refuter); return `finder ${shown(f.model)} at ${f.effort} · refuter ${shown(r.model)} at ${r.effort} · timeout ${cfg.timeout}s`; };

// The subscription a review runs on, recorded at its probe for the checkout it runs from, so its finder
// and refuters stay there when the reviews default changes mid-review; the next review's probe resolves
// it afresh. Kept in the state directory beside the probe record, one file per reviewed checkout: the
// --cd worktree a PR review passes, else the one the call runs from, so two PR reviews started from one
// checkout keep a subscription each.
let cdDir = null;
let baseRef = null;
const checkout = () => {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: cdDir ?? undefined, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : (cdDir ?? process.cwd());
};
const heldPath = () => { try { return join(E.stateDir(), 'codex-review', `${createHash('sha1').update(checkout()).digest('hex').slice(0, 16)}.json`); } catch { return null; } };
const readHeld = (slug) => { try { const h = JSON.parse(readFileSync(heldPath(), 'utf8')); return h.slug === slug ? h : null; } catch { return null; } };
const writeHeld = (slug, sub) => {
  const p = heldPath();
  if (!p || !sub) return;
  try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify({ slug, kind: sub.tool, name: sub.name, n: sub.n, at: new Date().toISOString() })}\n`); } catch { /* unrecorded: each call resolves it */ }
};

// The login this call runs on, picked once per call: a probe resolves the repo's reviews subscription
// and records it, a finder or refuter keeps the one its review's probe recorded. Settings needs none.
let pick = { login: null, env: process.env, runner: 'codex', dead: null };
const tool = () => pick.runner ?? 'codex';
// The review waits: why, when it lifts (epoch seconds) where known, and the question a worker parks
// with, word for word, so the pass report and desk-q read it as a review waiting on its subscription
// (review-wait.mjs reviewWaitOf) and name the subscription and its reset.
const waitExit = (why, until = null) => {
  say(`the review waits: ${why}, and desk reviews it on no other subscription, so no ${tool()} call ran`);
  if (until) say(`waits until ${new Date(until * 1000).toISOString()}`);
  if (pick.label) say(`park question: ${reviewWaitQuestion(pick.label, why)}`);
  process.exit(76);
};
const choose = (role) => {
  const slug = ownSlug();
  try { pick = codexCallLogin({ slug, held: role === 'probe' ? null : readHeld(slug) }); } catch (e) { pick = { dead: `the review logins could not be read (${e.message})` }; }
  const no = reviewHold(pick);
  if (no?.kind === 'dead') { say(`${no.why}, so no ${tool()} call ran`); process.exit(75); }
  if (no?.kind === 'fault') { say(`config fault: ${no.why}`); process.exit(EXIT_FAULT); }
  if (role === 'probe') writeHeld(slug, pick.sub);
  if (no) waitExit(no.why, no.until);
};
// A login held after slow starts, until `until` (epoch ms): the review waits. A call can meet a hold that
// began, or a try another call took, after `choose` read none (codex-exec.mjs `heldUntil`).
const waitOnHold = (until) => { if (until) waitExit(`this Codex login ${slowWhy(until)}`, until / 1000); };
// A Claude or Go reviewer's login is named with its kind, so a probe passed on one never stands for a
// Codex login of the same name.
const onLogin = () => (!pick.login ? null : pick.runner === 'claude' ? `${pick.sub.tool} ${pick.login.name}` : pick.login.name);
// The vendor a review records for its codex seat: the reviewing subscription's kind.
const vendor = () => (pick.runner === 'claude' ? pick.sub.tool : 'codex');
// What a role runs at on a Claude or Go reviewer: Claude at CLAUDE_REVIEW_MODEL and the role's effort;
// Go at its subscription's model, named without its `opencode-go/`, with no effort of its own.
const goModel = (s) => splitModel(s.model).model;
// Codex's `minimal` effort is not one of Claude's, whose lowest is `low`.
const runAt = (at) => (pick.runner !== 'claude' ? at
  : pick.sub.tool === GO ? { ...at, model: goModel(pick.sub), effort: 'default' }
    : { ...at, model: CLAUDE_REVIEW_MODEL, effort: at.effort === 'minimal' ? 'low' : at.effort });
// A role's unresolved model, as settings prints it.
const shown = (model) => model ?? 'default';
// Pin a role's default before calculating the probe key or starting a call.
function pinDefaults(env, roles) {
  const defaults = ['finder', 'refuter'].filter((role) => !conf[role].model);
  if (!defaults.length) return [];
  const native = readNative(codexHome(env), cdDir ?? process.cwd());
  if (native.refused) return defaults.filter((role) => roles.includes(role)).map((role) => settingsFault(native.refused, role, null));
  for (const role of defaults) cfg = { ...cfg, [role]: { ...cfg[role], model: native.cfg.model } };
  return [];
}
// The fault line for `role`'s call at `model` (null: none resolved), which desk's policy refused before
// it was made. needs-you lists it for the repo too.
function settingsFault(refused, role, model) {
  const { effort } = role === 'finder' ? finderFor(cdDir, baseRef) : cfg.refuter;
  const r = refusal(refused, execArgs({ sandbox: 'read-only', cd: cdDir, model, effort, last: '', prompt: '' }));
  noteReviewCall(r);
  return `${r.text} (the ${role}'s)`;
}
// No role can run on a login whose catalog `cat` is unreadable: a configuration fault, exit 78.
function unreadableExit(cat, roles) {
  say(unreadableLine(cat));
  for (const role of roles) say(`config fault: ${settingsFault(catalogRefusal(cat), role, conf[role].model)}`);
  process.exit(EXIT_FAULT);
}
// Each role whose configured model the catalog `cat` does not list, or codex refused (one of
// `refused`), runs at its fallback in `cfg`; for each of `roles` that is said on stderr.
// -> the fault line for each of `roles` left with no fallback
function fallBack(cat, refused, roles) {
  const gone = (m) => !isFixedNativeModel(m) || !cat.models.includes(m) || refused.includes(m);
  const faults = [];
  for (const role of ['finder', 'refuter']) {
    const m = conf[role].model;
    if (!m || !gone(m)) continue;
    if (!isFixedNativeModel(m)) {
      if (roles.includes(role)) faults.push(settingsFault(unqualifiedModel(m), role, m));
      continue;
    }
    const why = notListed(cat, m, `${REVIEW_ROW} ${role} model`) ?? unservableLine(role, m);
    const to = fallbackModel(cat, conf, role, gone);
    if (to) cfg = { ...cfg, [role]: { ...cfg[role], model: to } };
    if (!roles.includes(role)) continue;
    // A fault is posted on the PR, so it never takes notListed's text, which names the catalog's path.
    const unlisted = catalogRefusal(cat, m);
    if (to) say(`model fallback: ${why}, so the ${role} runs at ${to}; set a model this login offers, or default`);
    else faults.push(unlisted ? settingsFault(unlisted, role, m) : why);
  }
  return faults;
}
// The models `roles` run at, checked against the Codex login's catalog and `refused` before any call:
// one with no safe route is a configuration fault, exit 78.
function vetModels(roles, refused = []) {
  if (pick.runner === 'claude') return;
  const cat = readCatalog(pick.env);
  if (cat.unreadable) unreadableExit(cat, roles);
  const faults = [...pinDefaults(pick.env, roles), ...fallBack(cat, refused.map((x) => x.model), roles)];
  if (!faults.length) for (const role of roles) {
    const { refused: no } = readNative(codexHome(pick.env), cdDir ?? process.cwd(), cfg[role].model);
    if (no) faults.push(settingsFault(no, role, cfg[role].model));
  }
  for (const f of faults) say(`config fault: ${f}`);
  if (faults.length) process.exit(78);
}
// The credential a Claude or Go reviewer's tools may not read: the Go subscription's key file and its
// folder, or the Claude login's own .credentials.json, so no prompt in a reviewed diff can have it
// quoted into a finding.
const credentialDenies = () => (pick.sub.tool === GO ? keyDenies(pick.sub.dir) : secretDenies([join(pick.login.dir, '.credentials.json')]));
// A finder on claude has no shell, so it cannot run the git diff its brief names: the branch's diff
// from `base`, and each of its commits with its patch, are saved for it to Read, so a round from 2 on
// still reads only its brief's fix range, and the prompt says where.   -> { prompt, dir }
function withDiff(prompt, cd, base) {
  const noGit = 'You have no shell here, so you cannot run git';
  const bare = { prompt: `${prompt}\n\n${noGit}: read the changed files themselves.`, dir: null };
  if (!base) return bare;
  const dir = mkdtempSync(join(tmpdir(), 'review-diff-'));
  const branch = join(dir, 'branch.diff');
  const commits = join(dir, 'commits.patch');
  const git = (...a) => execFileSync('git', a, { cwd: cd ?? undefined, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    writeFileSync(branch, git('diff', `${base}...HEAD`));
    // --cc: a merge commit's patch is its combined diff, the hunks its conflict resolution wrote, which
    // a plain -p leaves out.
    writeFileSync(commits, git('log', '-p', '--cc', '--reverse', '--format=commit %H%n%n    %s%n', `${base}..HEAD`));
  } catch (e) { rmSync(dir, { recursive: true, force: true }); say(`the diff from ${base} could not be saved for the finder: ${e.message.split('\n')[0]}`); return bare; }
  return { prompt: `${prompt}\n\n${noGit}. Saved for you in place of the git commands the brief names:\n`
    + `- ${branch}: the output of \`git diff ${base}...HEAD\`, the whole branch.\n`
    + `- ${commits}: each commit of \`${base}..HEAD\`, oldest first, as \`commit <full SHA>\` and its patch (a merge commit's as the hunks its conflict resolution wrote).\n`
    + 'Where the brief names a range `<sha>..HEAD`, read only the commits after <sha> in the second file; where <sha> is not a commit in it (a base-branch commit, such as a merge base), or the brief names no such range, read the first. Then Read or Grep the files themselves.', dir };
}

// The last probe result, per repo, in the state directory a worker is granted, and the Codex login it
// ran on when there is a choice. Any answered call counts as a pass and any failed one as a failure, so
// a seat that ran out of usage is not reused, and a pass on one login says nothing about another.
const recordPath = () => { try { return join(E.stateDir(), 'codex-probe.json'); } catch { return null; } };
const readRecord = () => { try { return JSON.parse(readFileSync(recordPath(), 'utf8')); } catch { return null; } };
// `models` is the pair a probe proved, the fallbacks included, so a pass stands only for the row it
// ran on; `refused` lists each { role, model } codex would not serve on that login, which later calls
// there fall back from and settings shows; `fault` marks a refusal with no fallback served. A finder or
// refuter call proves its own model alone: it keeps the pair only where a probe of this row recorded
// it, and keeps every refusal and fault, so one role's answer never clears the other's.
const modelsKey = () => `finder=${runAt(cfg.finder).model} refuter=${runAt(cfg.refuter).model}`;
let callRole = null;
// The refusals this run inherited from the record (known) and met itself (refusedNow).
let known = [];
const refusedNow = [];
const sameRefusal = (x, y) => x?.role === y?.role && x?.model === y?.model;
const mergeRefused = (a, b) => [...a.filter((x) => !b.some((y) => sameRefusal(x, y))), ...b];
const sameLogin = (rec) => !!rec && (rec.login ?? null) === (onLogin() ?? null);
const writeRecord = (ok, refused = [], fault = false) => {
  const p = recordPath();
  if (!p) return;
  const login = onLogin();
  let models = modelsKey();
  refused = mergeRefused(known, refused);
  if (callRole !== 'probe') {
    const prev = readRecord();
    if (!sameLogin(prev) || prev.models !== models) models = undefined;
    if (sameLogin(prev)) {
      refused = mergeRefused(prev.refused ?? [], refused);
      fault ||= !!prev.fault;
    }
  }
  if (fault) ok = false;
  try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify({ ok, at: new Date().toISOString(), ...(login ? { login } : {}), ...(models ? { models } : {}), ...(refused.length ? { refused } : {}), ...(fault ? { fault } : {}) })}\n`); } catch { /* unrecorded: the next probe runs */ }
};

// A codex call that answered that its model is not servable on this subscription.
const refusedModel = (r) => pick.runner !== 'claude' && !r.error && !r.timedOut && r.code !== 0 && modelRefusal(`${r.tail ?? ''}\n${r.message ?? ''}`);
const where = () => (pick.label ? `subscription ${pick.label}` : onLogin() ? `Codex login ${onLogin()}` : 'this Codex login');
const unservableLine = (role, model) => `${REVIEW_ROW} ${role} model ${shown(model)} is not servable on ${where()}`;
// The roles running at a pinned model: a probe
// call stands for every role on its model.
const rolesOn = (model) => ['finder', 'refuter'].filter((role) => runAt(cfg[role]).model === model);
// Says each refused model as a configuration fault, records them, and exits 78 with no answer printed.
function faultExit(refused) {
  for (const { role, model } of refused) say(`config fault: ${unservableLine(role, model)}: codex answered that the model is not found or not in its catalog, and no fallback it serves is left, so no review runs on it; set a model this subscription serves, or none for desk's default`);
  writeRecord(false, refused, true);
  process.exitCode = EXIT_FAULT;
}
// A Codex call desk's own policy refused: said as a configuration fault, exit 78, and recorded for
// needs-you, which any call the policy lets through clears. A login blocked since `choose` read no block
// is said as the call not starting, exit 127: needs-you lists that login.   -> whether it was refused
function policyFault({ refused }) {
  noteReviewCall(refused);
  if (!refused) return false;
  say(`${refused.blocked ? 'codex did not start' : 'config fault'}: ${refused.text}`);
  writeRecord(false, refusedNow);
  process.exitCode = refused.blocked ? 127 : EXIT_FAULT;
  return true;
}
// After codex refused `model` for `roles`, each moves to its next fallback: false where one has none
// left (the catalog unreadable, the row's `default` refused, or every model the catalog lists
// refused). Each refusal rules a model out, so the retries end within the catalog.
function refusedFallback(roles, model) {
  refusedNow.push(...roles.map((role) => ({ role, model })));
  if (!model || roles.some((role) => !conf[role].model)) return false;
  const cat = readCatalog(pick.env);
  return !cat.unreadable && !fallBack(cat, mergeRefused(known, refusedNow).map((x) => x.model), roles).length;
}

// The probe proves the finder's model too, where it differs, before the refuter's call that answers
// it. Both models must pass, and each session is checked for drift.
function probe() {
  const finder = runAt(cfg.finder);
  if (pick.runner === 'claude' || finder.model === runAt(cfg.refuter).model) return run('probe', PROBE_PROMPT, cdDir);
  const since = Date.now();
  readOnlyCall({ prompt: PROBE_PROMPT, cd: cdDir, model: finder.model, effort: finder.effort, env: pick.env, timeout: cfg.timeout, review: true }).then((f) => {
    waitOnHold(f.heldUntil);
    if (policyFault(f)) return;
    const answered = !f.error && !f.timedOut && f.code === 0 && f.message.includes('CODEX_OK');
    const ok = !f.error && observed('finder', { model: f.model, effort: finder.effort }, cdDir, since, PROBE_PROMPT, answered);
    if (process.exitCode === 77) { writeRecord(false, refusedNow); return; }
    if (!refusedModel(f)) {
      if (ok) run('probe', PROBE_PROMPT, cdDir);
      else {
        writeRecord(false, refusedNow);
        reportCall({ ...f, message: '' }, { say, timeout: cfg.timeout, refuse: () => 'without CODEX_OK' });
      }
    } else if (refusedFallback(['finder'], finder.model)) probe();
    else faultExit(refusedNow);
  });
}

function run(role, prompt, cd, at = role === 'probe' ? cfg.refuter : cfg[role], base = null) {
  callRole = role;
  const { model, effort } = runAt(at);
  if (onLogin() && pick.runner === 'codex') say(`on Codex login ${onLogin()}`);
  if (pick.label) say(`on subscription ${pick.label}`);
  if (pick.runner === 'claude') say(`vendor ${vendor()}`);
  const refuse = (m) => (!m.trim() ? 'with no final message' : role === 'probe' && !m.includes('CODEX_OK') ? 'without CODEX_OK' : null);
  const given = pick.runner === 'claude' && role === 'finder' ? withDiff(prompt, cd, base) : { prompt, dir: null };
  const since = Date.now();
  const call = pick.runner !== 'claude' ? readOnlyCall({ prompt, cd, model, effort, env: pick.env, timeout: cfg.timeout, review: true })
    : claudeReviewCall({ prompt: given.prompt, cd, model, effort, deny: credentialDenies(), env: pick.env, timeout: cfg.timeout, go: pick.sub.tool === GO ? { keyFile: pick.sub.dir, model: pick.sub.model } : null });
  call.finally(() => { if (given.dir) rmSync(given.dir, { recursive: true, force: true }); }).then((r) => {
    waitOnHold(r.heldUntil);
    if (pick.runner !== 'claude' && policyFault(r)) return;
    // A call on a Claude or Go reviewer that could not start there waits for it, as one at its limit does.
    if (pick.runner === 'claude' && (r.error || r.refused || r.limit)) {
      writeRecord(false);
      waitExit(`${pick.label}, ${r.error ? `could not start claude on ${askedModel(pick)} (${r.error})` : r.refused ? `could not start on ${askedModel(pick)}: ${r.refused}` : 'answered that it is at its usage limit (HTTP 429)'}`);
    }
    if (r.mismatch) {
      say(`claude ${r.mismatch}, the model this review asked for: this call failed (record the seat as died, "${r.mismatch}")`);
      writeRecord(false);
      process.exitCode = 77;
      return;
    }
    if (pick.runner === 'claude' && r.code === 0 && r.ran.length) say(`model confirmed: ${r.ran.join(' and ')}`);
    const answered = !r.error && !r.timedOut && r.code === 0 && !refuse(r.message);
    const ok = pick.runner === 'claude' || r.error ? answered : observed(role, { model: r.model, effort }, cd, since, prompt, answered);
    if (process.exitCode === 77) { writeRecord(false, refusedNow); return; }
    if (refusedModel(r)) {
      if (!refusedFallback(role === 'probe' ? rolesOn(model) : [role], model)) return faultExit(refusedNow);
      return role === 'probe' ? probe() : run(role, prompt, cd, { ...at, model: cfg[role].model }, base);
    }
    reportCall(r, { say, timeout: cfg.timeout, label: `${role}, ${shown(model)} at ${effort}`, refuse, tool: tool() });
    writeRecord(ok, refusedNow);
    if (ok && role === 'probe') say(describe());
  });
}

// A Codex call's evidence, said on stderr and logged in the state directory (codex-usage.mjs
// recordReviewCall). Where the model it ran is not `want.model`, the one config §3b Codex review names
// for the role, an answered call has failed: exit 77.   -> whether the call still counts as answered
function observed(role, want, cd, since, prompt, answered) {
  const { ran, mismatch, drift } = recordReviewCall({ dir: codexHome(pick.env), wt: cd ?? process.cwd(), since, prompt, answered, say,
    fields: { role, checkout: checkout(), login: onLogin(), subscription: pick.label ?? null, want: want.model, want_effort: want.effort } });
  if (!mismatch) return answered;
  routeGuard(pick.env)?.('session route mismatch');
  const actual = drift?.actual ?? ran.model;
  if (drift?.field === 'provider') say('codex session reported a different provider: this call failed');
  else say(`codex ran ${actual}, not ${want.model}, the model config §3b Codex review names for the ${role === 'probe' ? 'refuter' : role}: this call failed (record the seat as died, "ran ${actual}, not ${want.model}")`);
  process.exitCode = 77;
  return false;
}

const [role, ...rest] = process.argv.slice(2);
const riskyNote = (at) => (at.risky === undefined ? '' : ` risky=${at.risky ?? 'no'}`);
const is = asker(role, { print });
if (!print && !Object.hasOwn(SUBCOMMANDS, role)) usage();
const { cd, base, prompt } = cdAndPrompt(rest, say, usage, print ? { prompt: false } : SUBCOMMANDS[role]);
[cdDir, baseRef] = [cd, base];
if (is('settings')) {
  // The subscription the review's calls run on, read without stopping: a dead or waiting one is said by
  // the probe, and settings prints the models the roles run at there.
  const slug = ownSlug();
  let codexEnv = process.env;
  try { const p = codexCallLogin({ slug, held: readHeld(slug) }); if (p.runner === 'claude' && p.sub) pick = p; else codexEnv = p.env ?? codexEnv; } catch { /* Codex's settings */ }
  const refused = pick.runner === 'claude' ? [] : readRecord()?.refused ?? [];
  if (pick.runner !== 'claude') {
    const cat = readCatalog(codexEnv);
    if (cat.unreadable) unreadableExit(cat, ['finder', 'refuter']);
    for (const f of pinDefaults(codexEnv, ['finder', 'refuter'])) say(`config fault: ${f}`);
    fallBack(cat, refused.map((x) => x?.model), ['finder', 'refuter']);
  }
  const at = runAt(finderFor(cd, base));
  const ref = runAt(cfg.refuter);
  // A model the last probe found not servable, while the row still names it for that role.
  const unservable = refused.filter((x) => conf[x?.role]?.model === x.model);
  for (const { role: r, model } of unservable) if (cfg[r].model === model) say(`config fault: ${REVIEW_ROW} ${r} model ${model} is not servable on the reviews subscription (its last probe)`);
  const unservableNote = unservable.length ? ` unservable=${unservable.map((x) => `${x.role}:${x.model}`).join(',')}` : '';
  console.log(`finder=${shown(at.model)}:${at.effort} refuter=${shown(ref.model)}:${ref.effort} timeout=${cfg.timeout}${riskyNote(at)}${pick.runner === 'claude' ? ` vendor=${vendor()}` : ''}${unservableNote}`);
} else if (is('probe')) {
  choose(role);
  // Refusals under an hour old on this login stand, so a fallback's pass stays fresh; an older probe,
  // or one after a fault, tries the row's own models again.
  const r = readRecord();
  const age = sameLogin(r) ? Date.now() - Date.parse(r.at) : NaN;
  if (age >= 0 && age < PROBE_FRESH_MS && !r.fault) known = r.refused ?? [];
  vetModels(['finder', 'refuter'], known);
  if (r?.ok === true && r.models === modelsKey() && age >= 0 && age < PROBE_FRESH_MS) {
    console.log('CODEX_OK');
    say(`a probe passed ${Math.round(age / 60000)} min ago${onLogin() && pick.runner === 'codex' ? ` on Codex login ${onLogin()}` : ''}, so none ran · ${describe()}`);
    if (pick.label) say(`on subscription ${pick.label}`);
    if (pick.runner === 'claude') say(`vendor ${vendor()}`);
  } else probe();
} else if (is('finder')) {
  choose(role);
  // Every refusal recorded on this login stands for a finder or refuter call, so it starts on the
  // fallback its review's probe proved.
  const r = readRecord();
  known = sameLogin(r) ? r.refused ?? [] : [];
  vetModels([role], known);
  const at = finderFor(cd, base);
  if (at.risky !== undefined) say(`finder at ${at.effort}: ${at.risky ? `risky path ${at.risky}` : base ? 'no risky path in the diff' : 'no --base, so no diff was read'}`);
  run(role, prompt, cd, at, base);
} else if (is('refuter')) {
  choose(role);
  const r = readRecord();
  known = sameLogin(r) ? r.refused ?? [] : [];
  vetModels([role], known);
  run(role, prompt, cd);
} else usage();
