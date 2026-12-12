// suite: pr-status-tick (the real pass.mjs reading its PRs from the supervisor tick's batched read)
// layer: L3
// covers: desk/bin/pass.mjs desk/bin/pr-status-batch.mjs desk/bin/pass/pr-status.mjs
// Two batches' passes in one tick, each the real pass.mjs against a fake gh that logs every call, with
// the tick's file (pr-status-batch.mjs) named in DESK_PR_TICK as the supervisor names it. Scratch
// directory only: nothing touches GitHub.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pr-status-tick-');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const B = await import('../desk/bin/pr-status-batch.mjs');
// Whether a pass run with --json ran to its end: its last stdout line is its verdict, whose code is the
// exit status. Its ready PRs here have no merge driver, so it ends showing the person (exit 11), the
// code a crash exits with too, which its verdict tells apart as status `error`.
const ended = (r) => {
  let v = null;
  try { v = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop()); } catch { /* no verdict: it did not end */ }
  return !!v?.status && v.status !== 'error' && v.code === r.status;
};

const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.now();
// A PR as `gh pr view --json state,url,…,mergeCommit` prints it, on branch b<n>.
const view = (n, { draft = false, head = `h${n}` } = {}) => ({
  state: 'OPEN', url: `https://github.com/acme/widgets/pull/${n}`, mergedAt: null, isDraft: draft, reviewDecision: '', reviews: [],
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: head, headRefName: `b${n}`, baseRefName: 'main', baseRefOid: 'b1',
  author: { login: 'me' }, mergeCommit: null, commits: [{ oid: head, committedDate: iso(NOW - 3600000) }],
  statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', workflowName: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: iso(NOW - 600000),
    completedAt: iso(NOW - 300000), detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' }],
});

const stub = join(T, 'stub');
const views = join(T, 'views');
mkdirSync(stub, { recursive: true });
mkdirSync(views, { recursive: true });
// Logs every call; answers a PR view from <views>/<n>.json with the fields it asks for, as gh does.
writeFileSync(join(stub, 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
if (a[0] === 'pr' && a[1] === 'view') {
  const f = ${JSON.stringify(views)} + '/' + a[2] + '.json';
  if (!fs.existsSync(f)) process.exit(1);
  const v = JSON.parse(fs.readFileSync(f, 'utf8'));
  const want = a[a.indexOf('--json') + 1].split(',');
  console.log(JSON.stringify(Object.fromEntries(want.filter((k) => k in v).map((k) => [k, v[k]]))));
} else if (a[1] === 'graphql' && a.some((x) => x.includes('reviewThreads')) && !process.env.NO_THREADS) {
  console.log(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: 'h' + (a.find((x) => x.startsWith('n=')) || '').slice(2), reviewDecision: '', author: { login: 'me' },
    reviews: { nodes: [] }, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } }));
} else console.log('[]');
`, { mode: 0o755 });
writeFileSync(join(stub, 'claude'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
// Live, PR 7 is now a draft: the tick read it before that, so a pass that reads the tick's copy keeps it ready.
for (const [n, v] of [[7, view(7, { draft: true })], [8, view(8)], [9, view(9)]]) writeFileSync(join(views, `${n}.json`), JSON.stringify(v));

const W = join(T, 'pass');
const bin = join(process.env.DESK_HOME, 'bin');
mkdirSync(bin, { recursive: true });
for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) { try { symlinkSync(join(BIN, f), join(bin, f)); } catch { /* there already */ } }
const repo = join(W, 'repo');
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
const config = join(W, 'config.md');
writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${repo}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, ''].join('\n'));

// The supervisor's tick: PRs 7 and 9 read in its batched query; PR 8 opened after it.
const tickFile = join(W, B.TICK_FILE);
B.writeTick(tickFile, { repo: 'acme/widgets', at: iso(Date.now()), prs: { 7: view(7), 9: view(9) }, queries: [{ prs: [7, 9], cost: 1 }] });

let floor = 48900;
// One batch's pass, its queue holding `tickets` ({ key: pr, or { pr, ...more of the ticket } }), with
// DESK_PR_TICK naming `tick` (none: unset) `files` ({ path: text }) in its state folder and `env` added.
function pass(name, tickets, tick, files = {}, env = {}) {
  const state = join(W, name);
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(state, f)), { recursive: true }); writeFileSync(join(state, f), text); }
  mkdirSync(join(state, 'logs'), { recursive: true });
  mkdirSync(join(state, 'locks'), { recursive: true });
  const q = join(state, 'queue.json');
  writeFileSync(q, JSON.stringify({ version: 1, batch: name, tickets: Object.fromEntries(Object.entries(tickets).map(([key, x]) => {
    const { pr, ...more } = typeof x === 'object' ? x : { pr: x };
    return [key, { key, state: 'done', branch: `b${pr}`, result: { pr }, ...more }];
  })) }));
  const r = spawnSync(process.execPath, [join(BIN, 'pass.mjs'), '--json'], { encoding: 'utf8', cwd: repo, timeout: 120000,
    env: { ...gitEnv, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(W, 'no-machine.md'),
      DESK_LOCK_DIR: join(state, 'locks'), WT_DIR: join(W, 'wt'), AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_MIN_AVAIL_GB: '0',
      AUTOPILOT_PORT_FLOOR: String(floor += 100), DESK_MIRROR_DIR: join(T, 'no-mirror'), DESK_MIRROR_SHADOW_DIR: join(state, 'shadow'), GH_LOG: join(state, 'gh.log'),
      ...(tick ? { [B.TICK_ENV]: tick } : {}), ...env } });
  if (!existsSync(join(state, 'gh.log')) || !ended(r)) {
    console.log(`pass ${name}: status ${r.status} signal ${r.signal}${existsSync(join(state, 'gh.log')) ? '' : ', no gh call'}\n${[r.stdout, r.stderr].map((s) => String(s ?? '').split('\n').slice(-25).join('\n')).join('\n')}`);
  }
  const calls = existsSync(join(state, 'gh.log')) ? readFileSync(join(state, 'gh.log'), 'utf8').split('\n') : [];
  const kept = JSON.parse(readFileSync(q, 'utf8')).tickets;
  // The status read (pass.mjs readPrStatus), by its field list: other steps read other fields of a PR.
  return { ended: ended(r), views: (n) => calls.filter((l) => l.startsWith(`pr view ${n} `) && l.includes('--json state,url,mergedAt,')).length, pr: (key) => kept[key]?.pr_status ?? null,
    unfinished: (() => { try { return JSON.parse(r.stdout.trim().split('\n').pop()).unfinished; } catch { return null; } })() };
}

const a = pass('batch-a', { 'A-1': 7, 'A-2': 8 }, tickFile);
const b = pass('batch-b', { 'B-1': 9 }, tickFile);
t('both batches\' passes ran to their end', [a.ended, b.ended], [true, true]);
t('AC2 neither pass reads a PR the tick covers from GitHub', [a.views(7), b.views(9)], [0, 0]);
t('AC2 each keeps the tick\'s status on its ticket', [a.pr('A-1')?.state, a.pr('A-1')?.isDraft, a.pr('A-1')?.head, b.pr('B-1')?.state, b.pr('B-1')?.head], ['OPEN', false, 'h7', 'OPEN', 'h9']);
t('AC3 a PR opened after the tick\'s read is read live, once', a.views(8), 1);
t('AC3 and its status is the live read\'s', [a.pr('A-2')?.state, a.pr('A-2')?.head], ['OPEN', 'h8']);
// A fix try whose worker finished after the tick may have pushed since: its PR is read live.
const fixed = pass('fix-finished', { 'E-1': { pr: 7, fix: { kind: 'review', at: iso(Date.now() - 600000), pr: 7, head: 'h7' } } }, tickFile);
t('a PR whose fix try finished after the tick is read live, not from the tick', [fixed.views(7), fixed.pr('E-1')?.isDraft], [1, true]);
const alone = pass('by-hand', { 'C-1': 7 }, null);
t('a pass the supervisor did not start reads its PR live', [alone.views(7), alone.pr('C-1')?.isDraft], [1, true]);
const other = join(W, 'other-tick.json');
B.writeTick(other, { repo: 'acme/other', at: iso(Date.now()), prs: { 7: view(7) }, queries: [] });
t('a tick file for another repo is not read', pass('other-repo', { 'D-1': 7 }, other).views(7), 1);

// What the verdict leaves to the next pass (`unfinished`), so the supervisor never skips it as unchanged.
const red = view(9);
red.statusCheckRollup[0].conclusion = 'FAILURE';
const redTick = join(W, 'red-tick.json');
B.writeTick(redTick, { repo: 'acme/widgets', at: iso(Date.now()), prs: { 9: red }, queries: [] });
const secs = Math.floor(Date.now() / 1000);
t('a pass with only a ready PR to merge leaves nothing to the next one', b.unfinished, false);
t('one whose read of a PR\'s review threads failed leaves it to the next', pass('unread', { 'B-1': 9 }, tickFile, {}, { NO_THREADS: '1' }).unfinished, true);
t('one with a check build still running leaves it to the next, and one whose build ended before it does not', [
  pass('build-on', { 'F-1': 9 }, tickFile, { 'check-builds/9-h9.json': JSON.stringify({ pid: process.pid, command: 'x' }) }).unfinished,
  pass('build-over', { 'F-1': 9 }, tickFile, { 'check-builds/9-h9.json': JSON.stringify({ pid: 0, command: 'x' }), 'check-builds/9-h9.code': '0' }).unfinished], [true, false]);
t('so does one with a red PR inside its rerun cooldown, and not once that is over', [
  pass('cooling', { 'G-1': 9 }, redTick, { 'merge-driver/cooldown-9': `${secs}\n` }).unfinished,
  pass('cooled', { 'G-1': 9 }, redTick, { 'merge-driver/cooldown-9': `${secs - 7200}\n` }).unfinished], [true, false]);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
