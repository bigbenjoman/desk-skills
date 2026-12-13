// suite: pass-pr-reads (the real pass.mjs's GitHub reads in a supervisor tick)
// layer: L3
// covers: desk/bin/pass.mjs desk/bin/pr-status-batch.mjs desk/bin/pr-reads.mjs desk/bin/pass/pr-read.mjs
// AC4: a pass the supervisor starts, its queue holding N tickets with open PRs (one a draft),
// against a fake gh that logs every call, with the tick's batched read (pr-status-batch.mjs) named in
// DESK_PR_TICK, makes no per-PR `gh pr view` and no `gh pr list`: every PR's status, and the draft's
// undraft read, come from the batched read. Each ready PR's review threads are read once, then kept
// while the tick shows the PR unchanged, so a second pass in a later tick makes no GitHub read at all.
// Scratch directory only: nothing touches GitHub.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-reads-');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const B = await import('../desk/bin/pr-status-batch.mjs');

const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.now();
const view = (n, { draft = false } = {}) => ({
  state: 'OPEN', url: `https://github.com/acme/widgets/pull/${n}`, mergedAt: null, isDraft: draft, reviewDecision: '', reviews: [],
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: `h${n}`, headRefName: `b${n}`, baseRefName: 'main', baseRefOid: 'b1',
  author: { login: 'me' }, mergeCommit: null, commits: [{ oid: `h${n}`, committedDate: iso(NOW - 3600000) }], updatedAt: iso(NOW - 3600000),
  statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', workflowName: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: iso(NOW - 600000),
    completedAt: iso(NOW - 300000), detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' }],
  // As the batched read's viewOf gives them.
  body: `PR ${n}`, createdAt: iso(NOW - 86400000), comments: [],
});

const stub = join(T, 'stub');
const views = join(T, 'views');
mkdirSync(stub, { recursive: true });
mkdirSync(views, { recursive: true });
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
} else if (a[1] === 'graphql' && a.some((x) => x.includes('reviewThreads'))) {
  console.log(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: 'h' + (a.find((x) => x.startsWith('n=')) || '').slice(2), reviewDecision: '', author: { login: 'me' },
    reviews: { nodes: [] }, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } }));
} else console.log('[]');
`, { mode: 0o755 });
writeFileSync(join(stub, 'claude'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });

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

const PRS = [11, 12, 13, 14];
for (const n of PRS) writeFileSync(join(views, `${n}.json`), JSON.stringify(view(n, { draft: n === 12 })));
const tickFile = join(W, B.TICK_FILE);
const tick = () => B.writeTick(tickFile, { repo: 'acme/widgets', at: iso(Date.now()), prs: Object.fromEntries(PRS.map((n) => [n, view(n, { draft: n === 12 })])), queries: [{ prs: PRS, cost: 1 }] });

const state = join(W, 'batch');
mkdirSync(join(state, 'logs'), { recursive: true });
mkdirSync(join(state, 'locks'), { recursive: true });
// The ETA history a repo builds once, from one merged-PR list, is built already.
writeFileSync(join(state, 'eta-history.jsonl'), '');
const q = join(state, 'queue.json');
writeFileSync(q, JSON.stringify({ version: 1, batch: 'batch', tickets: Object.fromEntries(PRS.map((pr, i) => [`A-${i + 1}`, { key: `A-${i + 1}`, state: 'done', branch: `b${pr}`, result: { pr } }])) }));
const log = join(state, 'gh.log');
// One pass in a fresh tick: the gh calls it made.
const pass = () => {
  tick();
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [join(BIN, 'pass.mjs'), '--json'], { encoding: 'utf8', cwd: repo, timeout: 120000,
    env: { ...gitEnv, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(W, 'no-machine.md'),
      DESK_LOCK_DIR: join(state, 'locks'), WT_DIR: join(W, 'wt'), AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_MIN_AVAIL_GB: '0',
      AUTOPILOT_PORT_FLOOR: '49900', DESK_MIRROR_DIR: join(T, 'no-mirror'), DESK_MIRROR_SHADOW_DIR: join(state, 'shadow'), GH_LOG: log, [B.TICK_ENV]: tickFile } });
  // Its ready PRs have no merge driver, so it ends showing the person (exit 11), the code a crash exits
  // with too: its verdict, the last stdout line, tells them apart as status `error`.
  let v = null;
  try { v = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop()); } catch { /* no verdict: it did not end */ }
  const ended = !!v?.status && v.status !== 'error' && v.code === r.status;
  if (!ended) console.log(String(r.stdout).slice(-3000), String(r.stderr).slice(-3000));
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => /^(pr|api|run|repo|issue) /.test(l)) : [];
  return { ended, calls, out: String(r.stdout) };
};
const kinds = (calls) => calls.map((l) => (l.startsWith('api graphql') ? `graphql n=${/-F n=(\d+)/.exec(l)?.[1] ?? '?'}` : l.split(' ').slice(0, 3).join(' ')));

const first = pass();
t('AC4 the pass ran to its end', first.ended, true);
t('AC4 a pass with 4 open ticket PRs makes no per-PR gh pr view and no gh pr list', first.calls.filter((l) => /^pr (view|list) /.test(l)), []);
// The queue starts with no undraft record, so one on the draft's ticket is the undraft step's decision.
const draftUndraft = JSON.parse(readFileSync(q, 'utf8')).tickets['A-2'].undraft ?? null;
t('AC4 it read the draft from the tick: the undraft step decided on it and recorded that', typeof draftUndraft?.at, 'string');
t('its only GraphQL reads are the 3 ready PRs\' review threads, none kept yet', kinds(first.calls).filter((k) => k.startsWith('graphql')), ['graphql n=11', 'graphql n=13', 'graphql n=14']);
const second = pass();
t('AC4 a pass in the next tick, the PRs unchanged, makes no GitHub GraphQL read at all: the threads are kept', [second.ended, kinds(second.calls).filter((k) => k.startsWith('graphql') || /^pr (view|list)/.test(k))], [true, []]);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
