#!/usr/bin/env node
// The local gate attestation: which suites a worker ran IN FULL, and passed, on the tree it pushes,
// posted as a `desk/local-gate` commit status so the repo's CI can skip them.
//
// Config §4 "Local gate attestation" says what counts, one span per command: `<suite> = [<dir>: ]<command>`,
// e.g. `web = pnpm --filter web test` `python = apps/data/scripts/test-like-ci.sh`. A suite named by
// several spans counts only when every one of them passed on the tree. `none` or unset (every repo
// but the ones that set it) records nothing and posts nothing, so nothing changes there.
//
// 1. Recording. with-lock.sh asks `match` whether the command it is about to run is one of the row's
//    commands exactly: the same directory, the same words, with nothing added but §4 Command prefix in
//    front, `bash -c` around it, or `--maxWorkers=<n>` after it. Items that are tests/run.sh and a suite
//    file (`bash tests/run.sh test_x.mjs`) also match a run of that command with several of their files
//    and `-j <n>` before them, which is each of those items. Path arguments, `vitest related` and any
//    other extra word make it a partial run, which is never recorded. A match runs under `run`,
//    which takes the worktree's tree (tracked and untracked files, as `git add -A` would commit them)
//    before and after the command, and records the command against that tree only when it exited 0
//    and the tree did not change. A run the test lock skipped (with-lock.sh exits 75 having started
//    nothing) never reaches `run`, so it is never recorded. The record is a line in the worktree's own
//    git directory (desk-local-gate.jsonl).
// 2. Posting. push-retry.mjs calls attest() before it pushes the branch. It reads the records for the
//    branch head's tree, and where the head contains the PR base's tip (the base branch's commit on
//    origin now), it mints a token as desk's GitHub App, pushes the head to refs/desk/gate/<sha>, a ref
//    no workflow runs on, then posts the status on that commit, and only then is the branch pushed: CI
//    reads the status once, seconds after the push, so it must already be there. The gate ref is
//    deleted after the branch push. Every failure is said and never stops the push; CI then runs the
//    suites in full. A token that cannot be minted posts nothing and pushes no gate ref.
//    The App: CI counts a status only from desk's App bot (tests/plan_shards.mjs), so the status is
//    never posted with the gh login. It is the mirror's App (mirror/app-token.mjs, Keychain items
//    desk-github-app-id and desk-github-app-key), which needs "Commit statuses: write". Each post
//    mints a token for the one repo with statuses write only, held in memory and handed to the request
//    on stdin: never on a command line, in a log or in a file.
//    Status: context desk/local-gate, state success, description `tree=<head tree> suites=<a,b,…>`,
//    at most 140 characters (suites that would not fit are left off and run in CI).
// 3. Revoking. A status is about its commit's tree, which never changes, so it does not go stale; CI
//    checks the base itself. `revoke <sha> [failure|pending]` posts a newer one, as the App too, where a
//    person wants CI to run everything on that commit after all.
//
//   node local-gate.mjs match -- <command...>          prints the matched items' keys, one per line, or nothing
//   node local-gate.mjs run --key <keys> -- <command...> runs it and records a pass of each key, one per line (with-lock.sh)
//   node local-gate.mjs suites [<ref>]                  the suites recorded for <ref>'s tree (HEAD)
//   node local-gate.mjs attest <branch>                 what push-retry does before a push; exit 0
//   node local-gate.mjs revoke <sha> [failure|pending]  posts a newer non-success status
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNone, parseGateItem } from './config-schema.mjs';
import { API, appJwt, appKey, failed, httpSync, keychain, tokenOf } from './mirror/app-token.mjs';
import { deskUntracked } from './untracked.mjs';

export const CONTEXT = 'desk/local-gate';
export const DESCRIPTION_MAX = 140;
export const GATE_REF_PREFIX = 'refs/desk/gate/';
const LEDGER = 'desk-local-gate.jsonl';
const LEDGER_KEEP = 500;
const MAX_WORKERS = /^--maxWorkers=\d+$/;

// ---- the row ---------------------------------------------------------------------------------
// The row's items -> [{ suite, dir, cmd }]; [] where it is unset, `none` or holds an item that does not
// read (a row with a typo attests nothing rather than something it did not mean).
export function gateItems(row) {
  const items = [].concat(row ?? []).map((x) => String(x).trim()).filter(Boolean);
  if (!items.length || isNone(items)) return [];
  const parsed = items.map(parseGateItem);
  return parsed.every(Boolean) ? parsed : [];
}
// An item as the ledger and with-lock.sh's argv carry it: its directory and command, in the row's own form.
export const itemKey = ({ dir, cmd }) => `${dir}: ${cmd}`;

// ---- matching a run --------------------------------------------------------------------------
// The words a run's command line comes to once the wrapping desk allows is taken off: `bash -c '<one
// line>'`, then §4 Command prefix in front. -> words
function unwrap(words, prefix) {
  let ws = [...words];
  // Only a one-line script of plain words: a newline, `;`, `&`, `|`, a quote, `$`, a backtick, a
  // bracket or a redirect would run something other than the words it splits into.
  if (ws.length === 3 && /^(?:ba|z|da)?sh$/.test(ws[0].split('/').pop()) && ws[1] === '-c') {
    if (/[^\S \t]|[;&|'"$`()<>\\]/.test(ws[2])) return null;
    ws = ws[2].trim().split(/[ \t]+/);
  }
  const pre = String(prefix ?? '').trim().split(/\s+/).filter(Boolean);
  if (pre.length && pre.every((w, i) => ws[i] === w)) ws = ws.slice(pre.length);
  return ws;
}
// A suite file an item's command ends on: a bare file name with an extension (`test_x.mjs`).
const SUITE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.[A-Za-z0-9]+$/;
// The one runner known to run every suite file it is given, in full, and to refuse a name it does not
// know: desk's tests/run.sh. Any other command may read only its first argument (`node a.mjs b.mjs`).
const LIST_RUNNER = /(^|\/)tests\/run\.sh$/;
// A list run: several items that are tests/run.sh followed by a suite file (`bash tests/run.sh
// test_x.mjs`), run as that command once with their files after it, and `-j <n>` before the first file
// at most. -> the keys of every item it runs, or null where any word is not one of those files.
function listRun(items, dir, ws) {
  const groups = new Map();   // the command before the file -> Map(file -> key)
  for (const it of items) {
    const w = it.cmd.split(' ');
    if (it.dir !== dir || w.length < 2 || !SUITE_FILE.test(w.at(-1)) || !LIST_RUNNER.test(w.at(-2))) continue;
    const head = w.slice(0, -1).join(' ');
    if (!groups.has(head)) groups.set(head, new Map());
    groups.get(head).set(w.at(-1), itemKey(it));
  }
  for (const [head, files] of groups) {
    const hw = head.split(' ');
    if (!hw.every((w, i) => ws[i] === w)) continue;
    let rest = ws.slice(hw.length);
    if (rest[0] === '-j' && /^\d+$/.test(rest[1] ?? '')) rest = rest.slice(2);
    if (!rest.length || !rest.every((f) => files.has(f))) continue;
    return [...new Set(rest.map((f) => files.get(f)))];
  }
  return null;
}
// The keys of the items this run is, in full, one per line, or null. `dir` is the run's directory
// relative to the worktree root (`.` there), `words` the command as with-lock.sh was given it.
export function matchRun({ items, dir, words, prefix = '' }) {
  let ws = unwrap(words.map(String), prefix);
  // A word holding whitespace is one argument that reads as two once joined: never a match.
  if (!ws || ws.some((w) => /\s/.test(w))) return null;
  // The worker test cap the contract has a worker append, alone or after a `--`: a full run still.
  if (ws.length && MAX_WORKERS.test(ws.at(-1))) {
    ws = ws.slice(0, -1);
    if (ws.at(-1) === '--') ws = ws.slice(0, -1);
  }
  const line = ws.join(' ');
  const hit = items.find((it) => it.dir === dir && it.cmd.trim().split(/\s+/).join(' ') === line);
  if (hit) return itemKey(hit);
  return listRun(items, dir, ws)?.join('\n') ?? null;
}

// ---- which suites a tree passed ---------------------------------------------------------------
// The suites whose every item passed: `passed` is a Set of item keys recorded for the tree. Sorted.
export function attestedSuites(items, passed) {
  const by = new Map();
  for (const it of items) by.set(it.suite, [...(by.get(it.suite) ?? []), itemKey(it)]);
  return [...by].filter(([, keys]) => keys.every((k) => passed.has(k))).map(([s]) => s).sort();
}
// The status description, `tree=<sha> suites=<a,b>`, kept to DESCRIPTION_MAX characters by leaving off
// the suites that would not fit (they run in CI). -> { description, suites, dropped }
export function describe(tree, suites) {
  const kept = [];
  const dropped = [];
  for (const s of suites) {
    const next = `tree=${tree} suites=${[...kept, s].join(',')}`;
    if (next.length <= DESCRIPTION_MAX) kept.push(s); else dropped.push(s);
  }
  return { description: kept.length ? `tree=${tree} suites=${kept.join(',')}` : null, suites: kept, dropped };
}
// What a push attests, from what it read. -> { post: { state, description }, suites, dropped } or { skip }
export function decide({ items, passed, tree, base, baseTip, contained }) {
  if (!items.length) return { skip: null };   // the row is none or unset: say nothing, change nothing
  if (!/^[0-9a-f]{40}$/.test(tree ?? '')) return { skip: 'the head tree could not be read' };
  const suites = attestedSuites(items, passed);
  if (!suites.length) return { skip: `no suite in §4 Local gate attestation passed in full on tree ${tree.slice(0, 9)}` };
  if (!baseTip) return { skip: `the tip of the base ${base ?? '(unknown)'} on origin could not be read` };
  if (!contained) return { skip: `the head does not contain ${base}'s tip ${baseTip.slice(0, 9)}, so CI would test a tree the gate did not` };
  const d = describe(tree, suites);
  if (!d.description) return { skip: 'no suite name fits the status description' };
  return { post: { state: 'success', description: d.description }, suites: d.suites, dropped: d.dropped };
}

// ---- git -------------------------------------------------------------------------------------
const gitIn = (cwd, args, opts = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts });
const out = (r) => (r.status === 0 ? r.stdout.trim() : null);
export function worktreeTop(cwd = process.cwd()) {
  const t = out(gitIn(cwd, ['rev-parse', '--show-toplevel']));
  return t ? realpathSync(t) : null;
}
export function ledgerPath(cwd = process.cwd()) {
  return out(gitIn(cwd, ['rev-parse', '--path-format=absolute', '--git-path', LEDGER]));
}
// The tree the worktree's files make, tracked and untracked but not ignored, as `git add -A` then
// `git write-tree` would: through a copy of the index, so the real one is never touched. null on failure.
// An untracked file desk itself leaves and never commits (untracked.mjs deskUntracked: a desk-review
// run's briefs and results, a resume file) is left out: the worker cleans it before the push, so a
// tree that held it would never be the pushed head's, and no suite run beside it would ever count.
export function worktreeTree(top) {
  let tmp = null;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'desk-local-gate-'));
    const index = join(tmp, 'index');
    const real = out(gitIn(top, ['rev-parse', '--path-format=absolute', '--git-path', 'index']));
    if (real && existsSync(real)) copyFileSync(real, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const others = out(gitIn(top, ['ls-files', '-z', '--others', '--exclude-standard']));
    if (others == null) return null;
    const skip = others.split('\0').filter((f) => f && deskUntracked(f)).map((f) => `:(exclude,literal)${f}`);
    if (gitIn(top, ['add', '-A', '--', '.', ...skip], { env }).status !== 0) return null;
    return out(gitIn(top, ['write-tree'], { env }));
  } catch { return null; } finally { try { if (tmp) rmSync(tmp, { recursive: true, force: true }); } catch { /* left in TMPDIR */ } }
}
export function readLedger(path) {
  try { return readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; }
}
export function record(path, entry) {
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
  const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  if (rows.length > LEDGER_KEEP * 2) writeFileSync(path, `${rows.slice(-LEDGER_KEEP).join('\n')}\n`);
}
export const passedOn = (ledger, tree) => new Set(ledger.filter((e) => e?.tree === tree && typeof e.key === 'string').map((e) => e.key));

// ---- the config ------------------------------------------------------------------------------
async function rowItems() {
  try {
    const E = await import('./desk-env.mjs');
    return { items: gateItems(E.configValues('local-gate')), prefix: E.commandPrefix(), E };
  } catch { return { items: [], prefix: '', E: null }; }
}
const relDir = (top, cwd) => { const r = relative(top, realpathSync(cwd)); return r === '' ? '.' : r.split(sep).join('/'); };

// ---- desk's App --------------------------------------------------------------------------------
// The one permission the status token asks for, and the only one it may come back with but GitHub's
// implicit metadata read.
export const STATUS_PERMISSIONS = Object.freeze({ statuses: 'write' });
// A minted token's answer covers `name` alone with statuses write alone.
function scopedTo(json, name) {
  const perms = Object.entries(json?.permissions ?? {});
  const repos = json?.repositories;
  return json?.permissions?.statuses === 'write'
    && perms.every(([k, v]) => (k === 'statuses' && v === 'write') || (k === 'metadata' && v === 'read'))
    && Array.isArray(repos) && repos.length === 1 && String(repos[0]?.name).toLowerCase() === name.toLowerCase();
}
// A token as desk's GitHub App for `repo` (owner/name) only, with statuses write only. -> { token } or
// { why }. `read` reads a Keychain item, `http` makes one request (mirror/app-token.mjs httpSync's shape).
// The token is never logged or written: a why never holds it.
export function statusToken(repo, { read = keychain, http = httpSync, now = Date.now() } = {}) {
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(String(repo ?? ''));
  if (!m) return { why: `${repo} does not name a GitHub repo as owner/name` };
  const k = appKey(read);
  if (k.why) return { why: `desk's GitHub App is unavailable: ${k.why}` };
  const bearer = appJwt(k.appId, k.key, now);
  const inst = http({ method: 'GET', url: `${API}/repos/${m[1]}/${m[2]}/installation`, bearer });
  if (inst.status !== 200 || !Number.isInteger(inst.json?.id)) {
    return { why: inst.status === 404 ? `desk's GitHub App is not installed on ${repo}` : `desk's GitHub App installation on ${repo} could not be read (${failed(inst)})` };
  }
  const a = http({ method: 'POST', url: `${API}/app/installations/${inst.json.id}/access_tokens`, bearer, body: { repositories: [m[2]], permissions: STATUS_PERMISSIONS } });
  const t = a.status === 201 ? tokenOf(a.json) : null;
  if (!t) return { why: `desk's GitHub App could not mint a statuses token for ${repo} (${failed(a)}${a.status === 422 ? '; give the App "Commit statuses: write"' : ''})` };
  if (!scopedTo(a.json, m[2])) {
    http({ method: 'DELETE', url: `${API}/installation/token`, bearer: t.token });
    return { why: `the token GitHub minted is not scoped to ${repo} with statuses write alone, so it was revoked unused` };
  }
  return { token: t.token };
}
// Posts one commit status with a token from statusToken(). -> { ok: true } or { why }.
export function postStatus(repo, sha, { context, state, description }, token, { http = httpSync } = {}) {
  const r = http({ method: 'POST', url: `${API}/repos/${repo}/statuses/${sha}`, bearer: token, body: { context, state, description } });
  return r.status === 201 ? { ok: true } : { why: failed(r) };
}
export const APP = { token: (repo) => statusToken(repo), post: (repo, sha, status, token) => postStatus(repo, sha, status, token) };

// ---- posting ---------------------------------------------------------------------------------
// The base recorded for a PR from `branch`: its open PR's, else the one its worker inherited
// (DESK_DEFAULT_BRANCH), else that of the live batch whose queue holds a ticket on it. `gh` runs gh with
// its arguments: { status, stdout }, or a promise of it. With no `repo`, gh reads the checkout's own.
// -> { base, why, note }: `base` null where none is recorded, `note` set where gh could not say.
export async function recordedBase({ E, repo = null, branch, gh }) {
  const r = await gh(['pr', 'list', ...(repo ? ['--repo', repo] : []), '--head', branch, '--state', 'open', '--limit', '1', '--json', 'number,baseRefName', '-q', '.[] | "\\(.baseRefName) \\(.number)"']);
  const [pr, number] = r.status === 0 ? r.stdout.trim().split(' ') : [];
  if (pr) return { base: pr, why: `the base of PR #${number}`, note: null };
  const note = r.status === 0 ? null : 'gh could not say whether the branch has an open pull request';
  const queueBase = (file) => {
    try { const q = JSON.parse(readFileSync(file, 'utf8')); return Object.values(q.tickets ?? {}).some((t) => t?.branch === branch) ? String(q.base ?? '').trim() : ''; } catch { return ''; }
  };
  const base = process.env.DESK_DEFAULT_BRANCH || (E?.repoQueueFiles({ archived: false }) ?? []).map(queueBase).find(Boolean) || null;
  return { base, why: base && 'the base desk recorded for its batch', note };
}
// The base a PR from `branch` merges into: the one recorded for it, else the default branch.
async function baseOf(o) {
  try { return (await recordedBase(o)).base ?? o.E?.defaultBranch() ?? 'main'; } catch { return 'main'; }
}
// Before a push of `branch`: post the status where the row is set and the head's tree passed something.
// -> { ref } the gate ref pushed (for after()), or {}. Says each step with say(); never throws. `app`
// mints the App's token and posts with it (APP's shape).
export async function attest({ branch, repo, cwd = process.cwd(), say = (l) => console.error(l), git = (a) => gitIn(cwd, a, { timeout: 120_000 }), gh = (a) => spawnSync('gh', a, { cwd, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }), app = APP } = {}) {
  try {
    const { items, E } = await rowItems();
    if (!items.length || !repo) return {};
    const head = out(git(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]));
    const tree = head && out(git(['rev-parse', `${head}^{tree}`]));
    const passed = passedOn(readLedger(ledgerPath(cwd)), tree);
    const base = await baseOf({ E, repo, branch, gh });
    const tip = /^([0-9a-f]{40})\s/.exec(out(git(['ls-remote', 'origin', `refs/heads/${base}`])) ?? '')?.[1] ?? null;
    const contained = !!(tip && head && git(['merge-base', '--is-ancestor', tip, head]).status === 0);
    const d = decide({ items, passed, tree, base, baseTip: tip, contained });
    if (d.skip) { say(`local-gate: not attesting ${head?.slice(0, 9) ?? branch}: ${d.skip}; CI runs every suite`); return {}; }
    // Minted first: with no token there is nothing to post, so no gate ref is pushed either.
    const minted = app.token(repo);
    if (!minted?.token) { say(`local-gate: not attesting ${head.slice(0, 9)}: ${minted?.why ?? 'no App token'}; CI runs every suite`); return {}; }
    const ref = `${GATE_REF_PREFIX}${head}`;
    const pushed = git(['push', '--no-verify', '--quiet', 'origin', `${head}:${ref}`]);
    if (pushed.status !== 0) { say(`local-gate: could not push ${ref} (${(pushed.stderr || '').trim().split('\n').pop()}); not attesting, CI runs every suite`); return {}; }
    const posted = app.post(repo, head, { context: CONTEXT, state: d.post.state, description: d.post.description }, minted.token);
    if (!posted?.ok) { say(`local-gate: could not post ${CONTEXT} on ${head.slice(0, 9)} as desk's GitHub App (${posted?.why ?? 'no answer'}); CI runs every suite`); return { ref }; }
    say(`local-gate: ${CONTEXT} success on ${head.slice(0, 9)}: ${d.suites.join(', ')}${d.dropped.length ? ` (left off to fit: ${d.dropped.join(', ')})` : ''}`);
    return { ref };
  } catch (e) {
    say(`local-gate: not attesting: ${String(e?.message ?? e).split('\n')[0]}; CI runs every suite`);
    return {};
  }
}
// After the branch push: delete the gate ref, which only had to carry the commit until the branch did.
export function after({ ref } = {}, { cwd = process.cwd(), say = (l) => console.error(l), git = (a) => gitIn(cwd, a, { timeout: 60_000 }) } = {}) {
  if (!ref) return;
  try {
    const r = git(['push', '--no-verify', '--quiet', 'origin', `:${ref}`]);
    if (r.status !== 0) say(`local-gate: could not delete ${ref} on origin; harmless, delete it with git push origin :${ref}`);
  } catch { /* harmless */ }
}

// A newer non-success status on `sha`, as desk's App, so CI runs every suite there. -> the exit code.
export function revoke({ repo, sha, state, say = (l) => console.error(l), app = APP }) {
  const minted = app.token(repo);
  if (!minted?.token) { say(`local-gate: not revoking ${sha.slice(0, 9)}: ${minted?.why ?? 'no App token'}`); return 1; }
  const posted = app.post(repo, sha, { context: CONTEXT, state, description: 'revoked by desk: CI runs every suite' }, minted.token);
  if (!posted?.ok) { say(`local-gate: could not revoke ${CONTEXT} on ${sha.slice(0, 9)} (${posted?.why ?? 'no answer'})`); return 1; }
  say(`local-gate: ${CONTEXT} ${state} on ${sha.slice(0, 9)}: CI runs every suite there`);
  return 0;
}

// ---- the CLI ---------------------------------------------------------------------------------
function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}
const afterDashes = (a) => { const i = a.indexOf('--'); return i < 0 ? [] : a.slice(i + 1); };

// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  async match(a) {
    const words = afterDashes(a);
    const { items, prefix } = await rowItems();
    const top = items.length && words.length ? worktreeTop() : null;
    if (!top) return 0;
    const key = matchRun({ items, dir: relDir(top, process.cwd()), words, prefix });
    if (key) process.stdout.write(`${key}\n`);
    return 0;
  },
  async run(a) {
    const key = a[0] === '--key' ? a[1] : null;
    const words = afterDashes(a);
    if (!key || !words.length) { console.error('usage: local-gate.mjs run --key <key> -- <command...>'); return 2; }
    const top = worktreeTop();
    const before = top ? worktreeTree(top) : null;
    // with-lock.sh says when fd 9 is the lock it holds (DESK_GATE_FD9=1), as locked-run.mjs is told:
    // the command is handed it, so it keeps the lock if this process is killed.
    const fd9 = process.env.DESK_GATE_FD9 === '1';
    delete process.env.DESK_GATE_FD9;
    const child = spawn(words[0], words.slice(1), { stdio: ['inherit', 'inherit', 'inherit', ...(fd9 ? [null, null, null, null, null, null, 9] : [])] });
    const pass = (sig) => () => { try { child.kill(sig); } catch { /* gone */ } };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, pass(sig));
    const [code, signal] = await new Promise((res) => { child.on('exit', (c, s) => res([c, s])); child.on('error', () => res([127, null])); });
    if (code === 0 && before) {
      const now = worktreeTree(top);
      const path = ledgerPath(top);
      if (now === before && path) {
        const at = new Date().toISOString();
        try { for (const k of key.split('\n').filter(Boolean)) record(path, { tree: before, key: k, at }); } catch (e) { console.error(`local-gate: could not record the pass (${e.message})`); }
      } else console.error(`local-gate: the worktree's files changed during the run, so it is not recorded for the local gate attestation`);
    }
    if (signal) { for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeAllListeners(sig); process.kill(process.pid, signal); }
    return code ?? 1;
  },
  async suites(a) {
    const { items } = await rowItems();
    const tree = out(gitIn(process.cwd(), ['rev-parse', `${a[0] ?? 'HEAD'}^{tree}`]));
    console.log(attestedSuites(items, passedOn(readLedger(ledgerPath()), tree)).join(','));
    return 0;
  },
  async attest(a) {
    if (!a[0]) { console.error('usage: local-gate.mjs attest <branch>'); return 2; }
    const E = await import('./desk-env.mjs');
    const repo = (() => { try { return E.configValue('gh-repo'); } catch { return null; } })();
    const r = await attest({ branch: a[0], repo });
    if (r.ref) console.log(r.ref);
    return 0;
  },
  async revoke(a) {
    const [sha, state = 'failure'] = a;
    if (!/^[0-9a-f]{40}$/.test(sha ?? '') || !['failure', 'pending', 'error'].includes(state)) { console.error('usage: local-gate.mjs revoke <40-hex sha> [failure|pending]'); return 2; }
    const E = await import('./desk-env.mjs');
    return revoke({ repo: E.configValue('gh-repo'), sha, state });
  },
};

async function main([cmd, ...a]) {
  if (Object.hasOwn(SUBCOMMANDS, cmd)) return SUBCOMMANDS[cmd](a);
  console.error('usage: local-gate.mjs match|run|suites|attest|revoke …');
  return 2;
}

if (isMain()) process.exitCode = await main(process.argv.slice(2));
