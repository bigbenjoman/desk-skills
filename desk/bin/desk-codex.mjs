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
// model and effort never apply. Where §3b "Codex risky paths" names globs, the finder runs at the row's
// `risky` effort when the diff from --base's merge base to HEAD in --cd touches one; settings then adds
// `risky=<the file that chose it>` or `risky=no`, and the finder says which on stderr. Without --base
// no diff is read and the finder runs at its own effort. Its stdin is /dev/null, so it never waits on a terminal. Stdout is
// codex's final message alone, read from its --output-last-message file: the progress codex prints
// is dropped. A call still running at the row's timeout is ended, with its process group, and prints
// `desk-codex: timed out after <n>s` on stderr, exit 124: the review records that seat as died.
// A worker can pass no codex flag through this: only a role, --cd and the prompt.
//
// With a subscriptions file, each probe runs on the repo's reviews subscription: its reviewer pin in
// the file's Repos table, else this computer's reviews default, the Codex default (codex-login.mjs),
// with CODEX_HOME set for it. The probe records that subscription for the checkout it runs from, and
// the review's finder and refuter calls keep it, so a review that started on #4 finishes on #4 when
// the default changes; the next review's probe resolves it afresh. Each call says
// `desk-codex: on Codex login <name>` and `desk-codex: on subscription #<n> Codex <plan>` on stderr for
// the review record; a default of ~/.codex with no other Codex folder runs as it always has. A
// subscription at its limit or signed out is never swapped for another: no call runs, it says why and,
// at a limit, `waits until <ISO time>`, exit 76, and the review waits. Off, a pin naming no
// subscription or a kind desk cannot review on: no call runs, it says why, exit 75, and the review
// records the seat as died.
//
// Exit: 0 answered · codex's own non-zero exit · 124 timed out · 75 no Codex login can take it · 76 the
// review waits for its subscription · 2 usage · 3 lever off or §3 refuses.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as E from './desk-env.mjs';
import { codexCallLogin } from './codex-login.mjs';
import { reviewWaitQuestion } from './review-wait.mjs';
import { cdAndPrompt, diffFiles, finderRun, readOnlyCall, reportCall } from './codex-exec.mjs';

const PROBE_PROMPT = 'Reply with exactly: CODEX_OK';
const PROBE_FRESH_MS = 60 * 60 * 1000;
const say = (m) => process.stderr.write(`desk-codex: ${m}\n`);
const usage = () => { say('usage: desk-codex probe [--cd <dir>] | finder [--cd <dir>] [--base <ref>] <prompt> | refuter [--cd <dir>] <prompt> | settings [--cd <dir>] [--base <ref>]'); process.exit(2); };

let cfg, riskyGlobs;
try {
  if (!E.leverOn('codex')) { say('the codex lever is off (config §3b Phase 0 levers): run codex as the review skill says for the lever off'); process.exit(3); }
  if (E.permission('codex-review') === 'no') { say('config §3 codex-review is no: nothing is sent to codex'); process.exit(3); }
  cfg = E.codexReview();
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

const describe = () => `finder ${cfg.finder.model} at ${cfg.finder.effort} · refuter ${cfg.refuter.model} at ${cfg.refuter.effort} · timeout ${cfg.timeout}s`;

// The subscription a review runs on, recorded at its probe for the checkout it runs from, so its finder
// and refuters stay there when the reviews default changes mid-review; the next review's probe resolves
// it afresh. Kept in the state directory beside the probe record, one file per reviewed checkout: the
// --cd worktree a PR review passes, else the one the call runs from, so two PR reviews started from one
// checkout keep a subscription each.
let cdDir = null;
const checkout = () => {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: cdDir ?? undefined, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : (cdDir ?? process.cwd());
};
const heldPath = () => { try { return join(E.stateDir(), 'codex-review', `${createHash('sha1').update(checkout()).digest('hex').slice(0, 16)}.json`); } catch { return null; } };
const repo = () => { try { return E.repoSlug(); } catch { return null; } };
const readHeld = (slug) => { try { const h = JSON.parse(readFileSync(heldPath(), 'utf8')); return h.slug === slug ? h : null; } catch { return null; } };
const writeHeld = (slug, sub) => {
  const p = heldPath();
  if (!p || !sub) return;
  try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify({ slug, kind: sub.tool, name: sub.name, n: sub.n, at: new Date().toISOString() })}\n`); } catch { /* unrecorded: each call resolves it */ }
};

// The login this call runs on, picked once per call: a probe resolves the repo's reviews subscription
// and records it, a finder or refuter keeps the one its review's probe recorded. Settings needs none.
let pick = { login: null, env: process.env, dead: null };
const choose = (role) => {
  const slug = repo();
  try { pick = codexCallLogin({ slug, held: role === 'probe' ? null : readHeld(slug) }); } catch (e) { pick = { dead: `the Codex logins could not be read (${e.message})` }; }
  if (pick.dead) { say(`${pick.dead}, so no codex call ran`); process.exit(75); }
  if (role === 'probe') writeHeld(slug, pick.sub);
  if (pick.wait) {
    say(`the review waits: ${pick.wait.why}, and desk reviews it on no other subscription, so no codex call ran`);
    if (pick.wait.until) say(`waits until ${new Date(pick.wait.until * 1000).toISOString()}`);
    // The question a worker parks with, word for word, so the pass report and desk-q read it as a review
    // waiting on its subscription (review-wait.mjs reviewWaitOf) and name the subscription and its reset.
    if (pick.label) say(`park question: ${reviewWaitQuestion(pick.label, pick.wait.why)}`);
    process.exit(76);
  }
};
const onLogin = () => pick.login?.name ?? null;

// The last probe result, per repo, in the state directory a worker is granted, and the Codex login it
// ran on when there is a choice. Any answered call counts as a pass and any failed one as a failure, so
// a seat that ran out of usage is not reused, and a pass on one login says nothing about another.
const recordPath = () => { try { return join(E.stateDir(), 'codex-probe.json'); } catch { return null; } };
const readRecord = () => { try { return JSON.parse(readFileSync(recordPath(), 'utf8')); } catch { return null; } };
const writeRecord = (ok) => {
  const p = recordPath();
  if (!p) return;
  const login = onLogin();
  try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify({ ok, at: new Date().toISOString(), ...(login ? { login } : {}) })}\n`); } catch { /* unrecorded: the next probe runs */ }
};

function run(role, prompt, cd, at = role === 'probe' ? cfg.refuter : cfg[role]) {
  const { model, effort } = at;
  if (onLogin()) say(`on Codex login ${onLogin()}`);
  if (pick.label) say(`on subscription ${pick.label}`);
  const refuse = (m) => (!m.trim() ? 'with no final message' : role === 'probe' && !m.includes('CODEX_OK') ? 'without CODEX_OK' : null);
  readOnlyCall({ prompt, cd, model, effort, env: pick.env, timeout: cfg.timeout }).then((r) => {
    const answered = reportCall(r, { say, timeout: cfg.timeout, label: `${role}, ${model} at ${effort}`, refuse });
    writeRecord(answered);
    if (answered && role === 'probe') say(describe());
  });
}

const [role, ...rest] = process.argv.slice(2);
const riskyNote = (at) => (at.risky === undefined ? '' : ` risky=${at.risky ?? 'no'}`);
if (role === 'settings') {
  const { cd, base } = cdAndPrompt(rest, say, usage, { base: true, prompt: false });
  const at = finderFor(cd, base);
  console.log(`finder=${at.model}:${at.effort} refuter=${cfg.refuter.model}:${cfg.refuter.effort} timeout=${cfg.timeout}${riskyNote(at)}`);
} else if (role === 'probe') {
  cdDir = cdAndPrompt(rest, say, usage, { prompt: false }).cd;
  choose(role);
  const r = readRecord();
  const age = r?.ok === true && (r.login ?? null) === onLogin() ? Date.now() - Date.parse(r.at) : NaN;
  if (age >= 0 && age < PROBE_FRESH_MS) {
    console.log('CODEX_OK');
    say(`a probe passed ${Math.round(age / 60000)} min ago${onLogin() ? ` on Codex login ${onLogin()}` : ''}, so none ran · ${describe()}`);
    if (pick.label) say(`on subscription ${pick.label}`);
  } else run('probe', PROBE_PROMPT);
} else if (role === 'finder') {
  const { cd, base, prompt } = cdAndPrompt(rest, say, usage, { base: true });
  cdDir = cd;
  const at = finderFor(cd, base);
  if (at.risky !== undefined) say(`finder at ${at.effort}: ${at.risky ? `risky path ${at.risky}` : base ? 'no risky path in the diff' : 'no --base, so no diff was read'}`);
  choose(role);
  run(role, prompt, cd, at);
} else if (role === 'refuter') {
  const { cd, prompt } = cdAndPrompt(rest, say, usage);
  cdDir = cd;
  choose(role);
  run(role, prompt, cd);
} else usage();
