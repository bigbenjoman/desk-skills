// suite: pass-pr-reads (the real pass.mjs's GitHub reads in a supervisor tick)
// layer: L3
// covers: desk/bin/pass.mjs desk/bin/pr-status-batch.mjs desk/bin/pr-reads.mjs desk/bin/pass/pr-read.mjs desk/bin/pass/pr-changes.mjs desk/bin/pass/child-reads.mjs
// AC4: a pass the supervisor starts, its queue holding N tickets with open PRs (one a draft),
// against a fake gh that logs every call, with the tick's batched read (pr-status-batch.mjs) named in
// DESK_PR_TICK, makes no per-PR `gh pr view` and no `gh pr list`: every PR's status, and the draft's
// undraft read, come from the batched read. Each ready PR's review threads are read once, then kept
// while the tick shows the PR unchanged, so a second pass in a later tick makes no GitHub read at all.
// Scratch directory only: nothing touches GitHub.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
fs.appendFileSync(process.env.GH_LOG, a.join(' ').replace(/\\s+/g, ' ') + '\\n'); // one line a call, a query's own lines joined
if (a[0] === 'pr' && a[1] === 'view') {
  const f = ${JSON.stringify(views)} + '/' + a[2] + '.json';
  if (!fs.existsSync(f)) process.exit(1);
  const v = JSON.parse(fs.readFileSync(f, 'utf8'));
  const want = a[a.indexOf('--json') + 1].split(',');
  console.log(a.includes('--jq') ? v[a[a.indexOf('--jq') + 1].slice(1)] : JSON.stringify(Object.fromEntries(want.filter((k) => k in v).map((k) => [k, v[k]]))));
} else if (a[0] === 'pr' && a[1] === 'list' && a[a.indexOf('--state') + 1] === 'merged' && !a.includes('--head')) {
  const all = fs.readdirSync(${JSON.stringify(views)}).map((f) => ({ number: Number(f.split('.')[0]), title: 'PR', files: [{ path: 'src/x.mjs' }], ...JSON.parse(fs.readFileSync(${JSON.stringify(views)} + '/' + f, 'utf8')) }));
  console.log(JSON.stringify(all.filter((v) => v.state === 'MERGED')));
} else if (a[0] === 'api' && String(a[1]).startsWith('repos/acme/widgets/pulls?')) {
  // The newest-updated PRs, as REST gives them, and a 304 to the ETag of the same answer.
  const all = fs.readdirSync(${JSON.stringify(views)}).map((f) => [f.split('.')[0], JSON.parse(fs.readFileSync(${JSON.stringify(views)} + '/' + f, 'utf8'))]);
  const body = JSON.stringify(all.map(([n, v]) => ({ number: Number(n), state: v.state === 'OPEN' ? 'open' : 'closed', title: 'PR ' + n, html_url: v.url, body: v.body, created_at: v.createdAt, updated_at: v.updatedAt,
    merged_at: v.mergedAt, user: { login: 'me', type: 'User' }, head: { ref: v.headRefName, sha: v.headRefOid, repo: { full_name: 'acme/widgets' } }, base: { ref: v.baseRefName, repo: { full_name: 'acme/widgets' } } }))
    .sort((x, y) => (x.updated_at < y.updated_at ? 1 : -1)));
  const etag = '"' + require('crypto').createHash('sha256').update(body).digest('hex') + '"';
  if (a.includes('If-None-Match: ' + etag)) { process.stdout.write('HTTP/2.0 304 Not Modified\\r\\nEtag: ' + etag + '\\r\\n\\r\\n'); process.exit(1); }
  process.stdout.write('HTTP/2.0 200 OK\\r\\nEtag: ' + etag + '\\r\\n\\r\\n' + body);
} else if (a[1] === 'graphql' && a.some((x) => x.includes('pullRequest(number: '))) {
  // The tick's batched query, as a pass makes it for the PRs its tick lacks.
  const asked = [...a.join(' ').matchAll(/pr(\\d+): pullRequest/g)].map((m) => m[1]);
  const node = (n) => { const f = ${JSON.stringify(views)} + '/' + n + '.json'; if (!fs.existsSync(f)) return null; const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    return { ...v, author: { __typename: 'User', login: 'me' }, reviews: { totalCount: 0, nodes: [] }, comments: { totalCount: 0, nodes: [] }, commits: { nodes: [{ commit: { oid: v.headRefOid, statusCheckRollup: null } }] } }; };
  console.log(JSON.stringify({ data: { rateLimit: { cost: 1 }, repository: Object.fromEntries(asked.map((n) => ['pr' + n, node(n)])) } }));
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
const main = { state, q, log };
// One pass in a fresh tick: the gh calls it made.
const pass = ({ state, q, log, config: cfg = config } = main) => {
  tick();
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [join(BIN, 'pass.mjs'), '--json'], { encoding: 'utf8', cwd: repo, timeout: 120000,
    env: { ...gitEnv, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(W, 'no-machine.md'),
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

// Tickets that wait on PRs the tick does not hold, each a read every pass while it waits: a park on
// another's open PR, a park whose branch has no PR, and a cloud session with no PR yet.
{
  const st = join(W, 'waiting');
  mkdirSync(join(st, 'logs'), { recursive: true });
  mkdirSync(join(st, 'locks'), { recursive: true });
  writeFileSync(join(st, 'eta-history.jsonl'), '');
  const now = iso(Date.now());
  const parked = (key, branch, cond) => ({ key, state: 'parked', branch, park: { question: 'waits on a PR', since: now, clears_when: cond } });
  const waiting = { state: st, q: join(st, 'queue.json'), log: join(st, 'gh.log') };
  writeFileSync(join(views, '50.json'), JSON.stringify(view(50)));
  writeFileSync(waiting.q, JSON.stringify({ version: 1, batch: 'waiting', tickets: {
    'W-1': { key: 'W-1', state: 'done', branch: 'b11', result: { pr: 11 } },
    'W-2': parked('W-2', 'b60', { kind: 'pr-merged', pr: 50 }),
    'W-3': parked('W-3', 'b61', { kind: 'pr-merged', pr: 50 }),
    'W-4': { key: 'W-4', state: 'running', location: 'cloud', branch: 'b70', spawned_at: now, cloud: { session: 'session_x', url: 'https://claude.ai/code/session_x', started: now } },
  } }));
  // A ticket held on an epic whose batch was archived with its epic PR closed and no merge recorded.
  const standing = spawnSync(process.execPath, ['--input-type=module', '-e', `const E = await import(${JSON.stringify(join(BIN, 'desk-env.mjs'))}); console.log(E.batchPaths(E.repoSlug()).queue)`],
    { encoding: 'utf8', cwd: repo, env: { ...gitEnv, DESK_CONFIG: config } }).stdout.trim();
  const archive = join(dirname(standing), 'batches', '.done', 'E-10');
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(archive, 'queue.json'), JSON.stringify({ epic: 'E-10', base: 'feat/w', feature: false, promotion: { pr: 40 }, tickets: {} }));
  writeFileSync(join(views, '40.json'), JSON.stringify({ ...view(40), state: 'CLOSED' }));
  const held = JSON.parse(readFileSync(waiting.q, 'utf8'));
  held.tickets['W-5'] = { key: 'W-5', state: 'parked', park: { question: 'held by orchestrator: behind E-10', since: now }, held_by: 'E-10', held_outside: 'E-10' };
  writeFileSync(waiting.q, JSON.stringify(held));
  // A close-out note for a ticket whose own PR is still open: it waits, asking every pass.
  held.tickets['W-6'] = { ...parked('W-6', 'b52', { kind: 'none' }), draft_pr: 52 };
  writeFileSync(waiting.q, JSON.stringify(held));
  writeFileSync(join(views, '52.json'), JSON.stringify(view(52)));
  const note = join(st, 'closed-out', 'W-6.json');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, JSON.stringify({ ticket: 'W-6', how: 'done', pr: null, at: iso(Date.now()), queue: waiting.q }));
  const epicRead = join(archive, 'promotion-read.json');
  // A preview database made for PR 13, and screenshots of W-1, whose open PR 11 does not name it: each asks
  // whether its PR is still open every pass.
  mkdirSync(join(st, 'preview-db'), { recursive: true });
  writeFileSync(join(st, 'preview-db', '13.json'), JSON.stringify({ pr: 13, branch: 'b13', db: 'db13', repo: 'acme/widgets', at: now, steps: [] }));
  mkdirSync(join(st, 'images', 'W-1'), { recursive: true });
  writeFileSync(join(st, 'images', 'W-1', 'a.png'), 'x');
  const reads = (r) => r.calls.filter((l) => /^pr (view|list) /.test(l) || (l.startsWith('api graphql') && l.includes('pullRequest(number: ')));
  const one = pass(waiting);
  t('DS-1915 AC2 a first pass reads the open PR list once, for every step that needs it', [one.ended, one.calls.filter((l) => /^pr list .*--state open --limit/.test(l)).length], [true, 1]);
  const lists = reads(one).filter((l) => l.startsWith('pr list'));
  t('DS-1915 and no list twice', new Set(lists).size, lists.length);
  t('DS-1915 and the PR they wait on once, in a batched query', reads(one).filter((l) => l.includes('pr50: pullRequest(')).length, 1);
  t('DS-1915 and the archived epic\'s closed PR once', [reads(one).filter((l) => l.startsWith('pr view 40 ')).length, existsSync(epicRead) && JSON.parse(readFileSync(epicRead, 'utf8')).state], [1, 'CLOSED']);
  rmSync(epicRead, { force: true }); // its half hour is up: the next pass asks again
  const two = pass(waiting);
  // Whether the PR they wait on now conflicts moves with its base, not with it, so that is asked each pass.
  const batched = (l) => l.startsWith('api graphql');
  t('DS-1915 AC1 the next pass, no PR changed, makes no gh pr view and no gh pr list, and asks for the mergeability of the PR they wait on in one query',
    [two.ended, reads(two).filter((l) => !batched(l)), reads(two).filter(batched).length], [true, [], 1]);
  t('DS-1915 the first pass read the PR of the preview database and that of the screenshots, and both are still kept',
    [[11, 13].map((n) => reads(one).filter((l) => l.startsWith(`pr view ${n} `) && l.includes('--jq .state')).length), existsSync(join(st, 'images', 'W-1', 'a.png')), existsSync(join(st, 'preview-db', '13.json'))], [[1, 1], true, true]);
  t('DS-1915 the archived epic\'s PR was asked for again, and answered from the kept read', existsSync(epicRead) && JSON.parse(readFileSync(epicRead, 'utf8')).state, 'CLOSED');
  const waits = (r) => /W-6 is not recorded done: its PR #52 is still open/.test(r.out);
  t('DS-1915 AC1 a close-out note waiting on its ticket\'s open PR reads it live once, and the next pass still waits on the kept read',
    [reads(one).filter((l) => l.startsWith('pr view 52 ') && l.includes('--jq .state')).length, waits(one), waits(two), existsSync(note)], [1, true, true, true]);
  t('DS-1915 it asked GitHub once whether any PR changed', two.calls.filter((l) => l.startsWith('api repos/acme/widgets/pulls?')).length, 1);
  writeFileSync(join(views, '50.json'), JSON.stringify({ ...view(50), state: 'MERGED', mergedAt: iso(Date.now()), updatedAt: iso(Date.now() + 1000) }));
  const three = pass(waiting);
  t('DS-1915 once the PR they wait on merges, the pass reads it and clears both parks',
    [reads(three).length > 0, ['W-2', 'W-3'].map((k) => JSON.parse(readFileSync(waiting.q, 'utf8')).tickets[k].state === 'parked')], [true, [false, false]]);
}

// A standing batch with a slot free and both §3b free-slot rows on: the listing, and the admit's own, ask
// for a running epic's PR, the open PRs and the merged ones. Its interval is up at every pass here.
{
  const st = join(W, 'free-slot');
  mkdirSync(join(st, 'logs'), { recursive: true });
  mkdirSync(join(st, 'locks'), { recursive: true });
  writeFileSync(join(st, 'eta-history.jsonl'), '');
  const cfg = join(W, 'config-free-slot.md');
  writeFileSync(cfg, `${readFileSync(config, 'utf8')}\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Propose candidates for a free slot | \`off\` | \`on\` |\n| Admit candidates for a free slot | \`off\` | \`on\` |\n
## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Jira project | \`J\` |\n| Ticket key pattern | \`J-[0-9]+\` |\n`);
  const issue = (key, type, more = {}) => ({ key, fields: { summary: `Fix ${key}`, issuetype: { name: type }, status: { statusCategory: { key: 'new' } }, issuelinks: [], description: 'The total in src/x.mjs is wrong.', ...more } });
  writeFileSync(join(st, 'found.json'), JSON.stringify({ issues: [issue('J-95', 'Bug'), issue('J-96', 'Task', { parent: { key: 'J-20' } })] }));
  writeFileSync(join(st, 'J-95.json'), JSON.stringify(issue('J-95', 'Bug')));
  writeFileSync(join(stub, 'desk-jira'), `#!/bin/sh\n[ "$1" = get ] && exec cat '${st}/'"$2.json"\ncase "$*" in *"assignee is EMPTY"*) cat '${st}/found.json' ;; *) echo '{"issues":[]}' ;; esac\n`, { mode: 0o755 });
  const free = { state: st, q: join(st, 'queue.json'), log: join(st, 'gh.log'), config: cfg };
  writeFileSync(free.q, JSON.stringify({ version: 1, batch: 'free-slot', supervised: true, tickets: {} }));
  const [standing, cache] = spawnSync(process.execPath, ['--input-type=module', '-e', `const E = await import(${JSON.stringify(join(BIN, 'desk-env.mjs'))}); console.log(E.batchPaths(E.repoSlug()).queue); console.log(E.cacheDir())`],
    { encoding: 'utf8', cwd: repo, env: { ...gitEnv, DESK_CONFIG: cfg } }).stdout.trim().split('\n');
  const epic = join(dirname(standing), 'batches', 'J-20', 'queue.json');
  mkdirSync(dirname(epic), { recursive: true });
  writeFileSync(epic, JSON.stringify({ version: 1, batch: 'J-20', epic: 'J-20', base: 'feat/e', promotion: { pr: 41 }, tickets: { 'J-21': { key: 'J-21', state: 'done', merged_at: iso(NOW - 3600000) } } }));
  writeFileSync(join(views, '41.json'), JSON.stringify(view(41)));
  rmSync(join(cache, 'pr-lists'), { recursive: true, force: true }); // each list is to be read here, not kept from the passes above
  const kept = ['candidates.json', 'candidate-admit.json'].map((f) => join(st, f));
  const due = () => kept.forEach((f) => rmSync(f, { force: true }));
  const prReads = (r) => r.calls.filter((l) => /^pr (view|list) /.test(l));
  const listed = () => kept.every((f) => existsSync(f)) && [/possible overlap with #50/, /J-96 \(a child of epic J-20, whose feature batch is running\)/].map((x) => x.test(readFileSync(kept[0], 'utf8')));
  const one = pass(free);
  t('DS-1915 both free-slot listings ran, on the merged PR\'s files and the running epic\'s PR', [one.ended, listed()], [true, [true, true]]);
  const lists = prReads(one).filter((l) => l.startsWith('pr list'));
  t('DS-1915 AC2 they read the open PRs from the pass\'s one list, and the files of the merged ones once',
    [lists.filter((l) => l.includes('--state open')).length, lists.filter((l) => l.includes('--json number,files')).length, new Set(lists).size === lists.length], [1, 1, true]);
  due();
  const two = pass(free);
  t('DS-1915 AC1 AC3 the next listings, no PR changed, make no gh pr view and no gh pr list', [two.ended, listed(), prReads(two)], [true, [true, true], []]);
  writeFileSync(join(views, '41.json'), JSON.stringify({ ...view(41), state: 'MERGED', mergedAt: iso(NOW), updatedAt: iso(Date.now() + 2000) }));
  due();
  const three = pass(free);
  t('DS-1915 once the epic\'s last promotion merges, its child is no longer left out for it', [three.ended, listed()], [true, [true, false]]);
}

// Steps the pass tries again every pass while nothing changes, most in a script it starts: a queued ticket
// whose admit is refused (a child of a running epic, and one with a failed blocker and a Done one outside
// the batch), an outside blocker whose triage a usage limit cuts off, a built ticket whose move to its
// blocker's base is refused, and a parked ticket whose PR body names none of its screenshots.
{
  const st = join(W, 'refused');
  for (const d of ['logs', 'locks', 'triage', 'images/J-34']) mkdirSync(join(st, d), { recursive: true });
  writeFileSync(join(st, 'eta-history.jsonl'), '');
  for (const f of readdirSync(BIN)) { try { symlinkSync(join(BIN, f), join(bin, f)); } catch { /* there already */ } }
  const cfg = join(W, 'config-refused.md');
  writeFileSync(cfg, `${readFileSync(config, 'utf8')}
## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | \`me\` |\n
## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |\n| \`pr-images\` | Upload PR screenshots | \`yes\` | \`yes\` |\n
## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Auto-unblock | \`off\` | \`on\` |\n
## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Jira project | \`J\` |\n| Ticket key pattern | \`J-[0-9]+\` |\n`);
  const routing = join(process.env.HOME, '.agents', 'skills', 'desk-ticket', 'references', 'desk-ticket-routing.md'); // triage.sh wants it
  mkdirSync(dirname(routing), { recursive: true });
  writeFileSync(routing, '');
  const old = new Date(NOW - 86400000), at = iso(NOW - 86400000);
  const record = (key, more = {}) => {
    const f = join(st, 'triage', `${key}.json`);
    writeFileSync(f, JSON.stringify({ ticket: key, type: 'Bug', lane: 'A', size: 'S', summary: 's', branch: `fix/${key}`, files_in_scope: [], unknowns: [], blockers: [], labels: [], ...more }));
    utimesSync(f, old, old);
  };
  record('J-32', { epic: { key: 'J-30' } });
  record('J-33', { blockers: [{ key: 'J-40', category: 'new', type: 'Bug' }, { key: 'J-90', category: 'done', type: 'Bug' }] });
  record('J-35', { blockers: [{ key: 'J-91', category: 'new', type: 'Bug', updated: at }], blocker_needs: { 'J-91': { needs: true, why: 'w' } } });
  record('J-36', { blockers: [{ key: 'J-92', category: 'new', type: 'Bug', updated: at }], blocker_needs: { 'J-92': { needs: false, why: 'w' } } });
  const queued = (key) => ({ key, type: 'Bug', lane: '?', state: 'queued', added_at: at });
  // The checkout does not hold J-36's PR head, so its move is refused once the PR has been read.
  const ticketsNow = {
    'J-40': { key: 'J-40', state: 'failed', lane: 'A' },
    'J-32': queued('J-32'), 'J-33': queued('J-33'),
    'J-34': { key: 'J-34', state: 'parked', branch: 'b43', draft_pr: 43, park: { question: 'a call for the person', since: at } },
    'J-35': { key: 'J-35', state: 'parked', held_by: 'J-91', held_outside: 'J-91', outside_blockers: [{ key: 'J-91' }], park: { question: 'held by orchestrator: blocked by J-91', since: at } },
    'J-36': { key: 'J-36', state: 'done', branch: 'b44', result: { pr: 44 }, merge_after: 'J-92', pr_status: { pr: 44, state: 'OPEN', base: 'main', branch: 'b44', head: 'a'.repeat(40), author: 'me' } },
  };
  writeFileSync(join(st, 'images', 'J-34', 'shot.png'), 'x');
  writeFileSync(join(views, '43.json'), JSON.stringify(view(43)));
  writeFileSync(join(views, '44.json'), JSON.stringify({ ...view(44), headRefOid: 'a'.repeat(40) }));
  writeFileSync(join(views, '42.json'), JSON.stringify(view(42)));
  // J-92's code merged into feat/j30, the base of the running epic batch J-30, whose promotion PR 42 is open.
  writeFileSync(join(views, '45.json'), JSON.stringify({ ...view(45), title: 'fix: J-92 done', state: 'MERGED', mergedAt: iso(NOW - 7200000), headRefName: 'fix/J-92', baseRefName: 'feat/j30', mergeCommit: { oid: 'c'.repeat(40) } }));
  const standing = spawnSync(process.execPath, ['--input-type=module', '-e', `const E = await import(${JSON.stringify(join(BIN, 'desk-env.mjs'))}); console.log(E.batchPaths(E.repoSlug()).queue)`],
    { encoding: 'utf8', cwd: repo, env: { ...gitEnv, DESK_CONFIG: cfg } }).stdout.trim();
  const epic = join(dirname(standing), 'batches', 'J-30', 'queue.json');
  mkdirSync(dirname(epic), { recursive: true });
  writeFileSync(epic, JSON.stringify({ version: 1, batch: 'J-30', epic: 'J-30', base: 'feat/j30', supervised: true, promotion: { pr: 42 }, tickets: { 'J-31': { key: 'J-31', state: 'done', merged_at: iso(NOW - 3600000) }, 'J-37': { key: 'J-37', state: 'triaged' } } }));
  writeFileSync(join(st, 'J-91.json'), JSON.stringify({ key: 'J-91', fields: { summary: 'Fix J-91', issuetype: { name: 'Bug' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, issuelinks: [], labels: [], updated: at, description: 'The total in src/x.mjs is wrong.' } }));
  writeFileSync(join(stub, 'desk-jira'), `#!/bin/sh\n[ "$1" = get ] && [ -f '${st}/'"$2.json" ] && exec cat '${st}/'"$2.json"\n[ "$1" = get ] && exit 1\necho '{"issues":[]}'\n`, { mode: 0o755 });
  // Claude refuses the triage at a usage limit; the session list, the only other call, stays empty.
  writeFileSync(join(stub, 'claude'), `#!/bin/sh\ncase " $* " in *" -p "*) echo x >> '${st}/triaged'; echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"seven_day","resetsAt":1900000000}}'; echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"Claude AI usage limit reached"}'; exit 1 ;; esac\n[ "$1" = auth ] && { echo '{"loggedIn":true,"email":"me@example.com"}'; exit 0; }\necho '[]'\n`, { mode: 0o755 });
  const refused = { state: st, q: join(st, 'queue.json'), log: join(st, 'gh.log'), config: cfg };
  writeFileSync(refused.q, JSON.stringify({ version: 1, batch: 'refused', supervised: true, tickets: ticketsNow }));
  const prReads = (r) => r.calls.filter((l) => /^pr (view|list) /.test(l));
  const one = pass(refused);
  const triaged = () => (existsSync(join(st, 'triaged')) ? readFileSync(join(st, 'triaged'), 'utf8').length / 2 : 0);
  // The steps that ran: both queued admits refused (said once each), the triage cut off, the move refused.
  const steps = (r) => [/J-91 again once the limit lifts/.test(r.out), /moving it there was refused \(queue: PR #44's head/.test(r.out)];
  const refusals = ['J-32', 'J-33'].map((k) => JSON.parse(readFileSync(refused.q, 'utf8')).tickets[k].admit_refused);
  t('DS-1915 the first pass refused both queued admits, the outside blocker at the usage limit and the move',
    [one.ended, /child of epic J-30, whose feature batch J-30 is running/.test(refusals[0]), /blocked by J-40, which failed in the batch/.test(refusals[1]), steps(one), triaged()], [true, true, true, [true, true], 1]);
  const viewsOf = (r, n) => prReads(r).filter((l) => l.startsWith(`pr view ${n} `)).length;
  t('DS-1915 AC2 it and the scripts it started read each PR list once, the open one too',
    [prReads(one).filter((l) => /^pr list .*--state open --limit/.test(l)).length, new Set(prReads(one)).size === prReads(one).length], [1, true]);
  t('DS-1915 and read the epic\'s promotion PR and the parked ticket\'s PR once each', [42, 43].map((n) => viewsOf(one, n)), [1, 1]);
  const two = pass(refused);
  t('DS-1915 AC1 AC2 the next pass tries each step again, and with no PR changed makes no gh pr view and no gh pr list', [two.ended, steps(two), triaged(), prReads(two)], [true, [true, true], 2, []]);
  // The promotion merged: a kept read of it no longer stands, and J-32's epic batch is past its last promotion.
  writeFileSync(join(views, '42.json'), JSON.stringify({ ...view(42), state: 'MERGED', mergedAt: iso(NOW), updatedAt: iso(Date.now() + 3000) }));
  const epicNow = JSON.parse(readFileSync(epic, 'utf8'));
  delete epicNow.tickets['J-37'];
  writeFileSync(epic, JSON.stringify(epicNow));
  const three = pass(refused);
  t('DS-1915 once the promotion PR merges, the admit it held back reads that and goes through', [three.ended, viewsOf(three, 42) > 0, JSON.parse(readFileSync(refused.q, 'utf8')).tickets['J-32'].state === 'queued'], [true, true, false]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
