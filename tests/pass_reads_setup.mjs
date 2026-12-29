// The world the pass-reads suites (test_pass_pr_reads.mjs, test_pass_pr_reads_default.mjs) run the real
// pass.mjs in: a fixture repo and config under a throwaway HOME, a fake gh that answers from the PR views
// in `views` and logs every call, a stub claude, and `pass`, one pass in a fresh supervisor tick. Each
// suite that imports it gets a scratch directory of its own. Nothing touches GitHub or your real state.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

export const T = scratch('pass-pr-reads-');
export const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const B = await import('../desk/bin/pr-status-batch.mjs');

export const iso = (ms) => new Date(ms).toISOString();
export const NOW = Date.now();
export const view = (n, { draft = false } = {}) => ({
  state: 'OPEN', url: `https://github.com/acme/widgets/pull/${n}`, mergedAt: null, isDraft: draft, reviewDecision: '', reviews: [],
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: `h${n}`, headRefName: `b${n}`, baseRefName: 'main', baseRefOid: 'b1',
  author: { login: 'me' }, mergeCommit: null, commits: [{ oid: `h${n}`, committedDate: iso(NOW - 3600000) }], updatedAt: iso(NOW - 3600000),
  statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', workflowName: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: iso(NOW - 600000),
    completedAt: iso(NOW - 300000), detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' }],
  // As the batched read's viewOf gives them.
  body: `PR ${n}`, createdAt: iso(NOW - 86400000), comments: [],
});

export const stub = join(T, 'stub');
export const views = join(T, 'views');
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
  // The tick's batched query, as a pass makes it for the PRs its tick lacks: with a PR's checks only where its view has \`checked\`.
  const asked = [...a.join(' ').matchAll(/pr(\\d+): pullRequest/g)].map((m) => m[1]);
  const node = (n) => { const f = ${JSON.stringify(views)} + '/' + n + '.json'; if (!fs.existsSync(f)) return null; const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    return { ...v, author: { __typename: 'User', login: 'me' }, reviews: { totalCount: v.reviews.length, nodes: v.reviews }, comments: { totalCount: 0, nodes: [] }, commits: { nodes: [{ commit: { oid: v.headRefOid, statusCheckRollup: v.checked ? { contexts: { pageInfo: { hasNextPage: false }, nodes: v.statusCheckRollup } } : null } }] } }; };
  console.log(JSON.stringify({ data: { rateLimit: { cost: 1 }, repository: Object.fromEntries(asked.map((n) => ['pr' + n, node(n)])) } }));
} else if (a[1] === 'graphql' && a.some((x) => x.includes('reviewThreads'))) {
  console.log(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: 'h' + (a.find((x) => x.startsWith('n=')) || '').slice(2), reviewDecision: '', author: { login: 'me' },
    reviews: { nodes: [] }, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } }));
} else if (a[0] === 'run' && a[1] === 'view') console.log('{"status":"completed","conclusion":"success"}');
else if (!a.some((x) => x.includes('convert_to_draft'))) console.log('[]'); // no PR was put back to draft
`, { mode: 0o755 });
writeFileSync(join(stub, 'claude'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });

export const W = join(T, 'pass');
const bin = join(process.env.DESK_HOME, 'bin');
mkdirSync(bin, { recursive: true });
const link = (files) => { for (const f of files) { try { symlinkSync(join(BIN, f), join(bin, f)); } catch { /* there already */ } } };
link(['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']);
export const repo = join(W, 'repo');
export const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
export const config = join(W, 'config.md');
writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${repo}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, ''].join('\n'));

// The open ticket PRs the tick holds, one a draft.
export const PRS = [11, 12, 13, 14];
for (const n of PRS) writeFileSync(join(views, `${n}.json`), JSON.stringify(view(n, { draft: n === 12 })));
const tickFile = join(W, B.TICK_FILE);
const tick = () => B.writeTick(tickFile, { repo: 'acme/widgets', at: iso(Date.now()), prs: Object.fromEntries(PRS.map((n) => [n, view(n, { draft: n === 12 })])), queries: [{ prs: PRS, cost: 1 }] });

// A batch's state directory `name`, with `dirs` made in it too: { state, q, log } as `pass` takes them.
export function batchAt(name, dirs = []) {
  const state = join(W, name);
  for (const d of ['logs', 'locks', ...dirs]) mkdirSync(join(state, d), { recursive: true });
  // The ETA history a repo builds once, from one merged-PR list, is built already.
  writeFileSync(join(state, 'eta-history.jsonl'), '');
  return { state, q: join(state, 'queue.json'), log: join(state, 'gh.log') };
}
// What `code` prints with desk-env.mjs as E, under config `cfg`.
export const envSays = (cfg, code) => spawnSync(process.execPath, ['--input-type=module', '-e', `const E = await import(${JSON.stringify(join(BIN, 'desk-env.mjs'))}); console.log(${code})`],
  { encoding: 'utf8', cwd: repo, env: { ...gitEnv, DESK_CONFIG: cfg } }).stdout.trim();

// One pass in a fresh tick: the gh calls it made.
export const pass = ({ state, q, log, config: cfg = config }) => {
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
export const prReads = (r) => r.calls.filter((l) => /^pr (view|list) /.test(l));

// A Jira repo whose workers may run, at `name`: its config, with `rows` added to §4. Admits run for real up to
// their triage, which `triageLimited` has Codex refuse.
export function jiraConfig(name, rows = '') {
  link(readdirSync(BIN));
  const routing = join(process.env.HOME, '.agents', 'skills', 'desk-ticket', 'references', 'desk-ticket-routing.md'); // triage.sh wants it
  mkdirSync(dirname(routing), { recursive: true });
  writeFileSync(routing, '');
  const cfg = join(W, name);
  writeFileSync(cfg, `${readFileSync(config, 'utf8')}
## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | \`me\` |\n
## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |\n| \`pr-images\` | Upload PR screenshots | \`yes\` | \`yes\` |\n
## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Auto-unblock | \`off\` | \`on\` |\n
## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n| Jira project | \`J\` |\n| Ticket key pattern | \`J-[0-9]+\` |\n${rows}`);
  return cfg;
}
// An open bug `key` in Jira, read from the state directory `st`, where desk-jira finds no other ticket.
export function jiraBug(st, key) {
  writeFileSync(join(st, `${key}.json`), JSON.stringify({ key, fields: { summary: `Fix ${key}`, issuetype: { name: 'Bug' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, issuelinks: [], labels: [], updated: iso(NOW - 86400000), description: 'The total in src/x.mjs is wrong.' } }));
  writeFileSync(join(stub, 'desk-jira'), `#!/bin/sh\n[ "$1" = get ] && [ -f '${st}/'"$2.json" ] && exec cat '${st}/'"$2.json"\n[ "$1" = get ] && exit 1\necho '{"issues":[]}'\n`, { mode: 0o755 });
}
// The coding subscription, a signed-in Codex login with a fixed model, refuses each triage at a usage limit
// that gives no reset time. Triage runs on it alone (triage-route.mjs), so a triage asked of Claude is not
// counted; `sessions` is the shell that answers Claude's session list. -> how many triages were tried.
export function triageLimited(st, sessions = "echo '[]'") {
  const tried = join(st, 'triaged'), codexHome = join(process.env.HOME, '.codex'), model = 'gpt-6.1-sol';
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
  writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({ models: [{ slug: model, visibility: 'list' }] }));
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `x.${Buffer.from('{"email":"me@example.com"}').toString('base64url')}.x` } }));
  writeFileSync(join(codexHome, 'config.toml'), `model = "${model}"\n`);
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'subscriptions.md'), ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| `codex` | `default` | `~/.codex` | `default` |', '',
    '## Coding', '', '| Coding default |', '|---|', '| `codex default` |', ''].join('\n'));
  // `sandbox` is the probe of what a triage may read (triage-profile.mjs): the checkout reads, codex starts, and no denied file does.
  writeFileSync(join(stub, 'codex'), `#!/bin/sh\ncase "$1" in\n  login) exit 0 ;;\n  mcp) echo '[]'; exit 0 ;;\n  sandbox) echo reads; echo starts; exit 0 ;;\n  exec) echo x >> '${tried}'; printf 'model: ${model}\\nprovider: openai\\nYou have hit your usage limit\\n' >&2; exit 1 ;;\nesac\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(stub, 'claude'), `#!/bin/sh\ncase " $* " in *" -p "*) exit 1 ;; esac\n[ "$1" = auth ] && { echo '{"loggedIn":true,"email":"me@example.com"}'; exit 0; }\n${sessions}\n`, { mode: 0o755 });
  return () => (existsSync(tried) ? readFileSync(tried, 'utf8').length / 2 : 0);
}
