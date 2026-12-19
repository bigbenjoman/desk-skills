// suite: gh-reads (direct GitHub reads ratchet down per file; a machine can deny background reads that bypass the mirror)
// layer: L2
// covers: tests/gh_reads_scan.mjs desk/bin/gh-direct-reads.mjs desk/bin/gh-calls.mjs desk/bin/gh-shim/gh desk/bin/machine.mjs skills/**/*.md tests/fixtures/gh_reads_baseline.json
// The ratchet over the repo and over fixture trees, and desk's gh wrapper over a stub gh with
// each role and both gh-direct-reads settings. Scratch directory only: nothing touches GitHub or your
// real ~/.claude.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { BASELINE_PATH, countsOf, isReadLine, kindOf, ratchet, scan } from './gh_reads_scan.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('gh-reads-');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const D = await import('../desk/bin/gh-direct-reads.mjs');
const { SHIM_DIR, bypassesMirror, reportLines } = await import('../desk/bin/gh-calls.mjs');
const { BUDGET_EXIT } = await import('../desk/bin/gh-budget.mjs');
const { profileProblems } = await import('../desk/bin/machine.mjs');

// ---- the ratchet over the repo -----------------------------------------------------------------------
const found = scan(ROOT);
const baseline = JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'));
const problems = ratchet(found, baseline);
for (const p of problems) console.log(p);
if (problems.length) console.log(`the counts as they stand, for ${BASELINE_PATH} where every read over its baseline is meant:\n${JSON.stringify(countsOf(found), null, 2)}`);
t('AC1-AC3 every scanned file is at its baseline of direct GitHub reads', problems.length, 0);

// ---- what counts as a read ---------------------------------------------------------------------------
t('reads in a shell script or a skill: porcelain and gh api GETs', [
  'gh pr view 12 --json state', 'out=$(gh pr list --repo "$R" --state open)', 'gh pr checks "$PR"', 'gh run view 5 --log', 'gh run list --limit 1', 'gh issue list --label x',
  'gh api repos/a/b/pulls', 'gh api -X GET search/issues -f q=x', `gh api graphql -f query='query { viewer { login } }'`,
].flatMap((l) => [isReadLine(l, 'sh'), isReadLine(l, 'skill')]), Array(18).fill(true));
t('reads in a .mjs file: argument lists, and a string opening with a gh read', [
  `execFileSync('gh', ['pr', 'view', String(n), '--json', 'state'])`, `gh(["run", "list", '--json', 'x'])`, `run(['api', \`repos/\${r}/pulls\`])`,
  `execSync('gh pr view 12 --json state')`, 'sh(`gh api repos/${r}/pulls`)', `gh('pr', 'view', String(n), '--json', 'state')`, `gh('api', \`repos/\${r}/pulls\`)`,
].map((l) => isReadLine(l, 'mjs')), Array(7).fill(true));
t('not reads: writes, other commands, comments, desk-jira and desk-gh', [
  'gh pr merge 12 --squash', 'gh pr create --draft', 'gh pr comment 1 --body x', 'gh issue view 3', 'gh api -X POST repos/a/b/issues/1/labels -f labels[]=x',
  'gh api repos/a/b/issues/1/comments -f body=x', 'gh api --method PATCH repos/a/b/pulls/1', 'gh api repos/a/b/pulls/1/reviews --input r.json',
  `gh api graphql -f query='mutation { x }'`, 'desk-gh read repos/a/b/pulls', '# gh pr list, once', 'gh-pr-view.mjs', 'ugh pr view',
].map((l) => isReadLine(l, 'sh')), Array(13).fill(false));
t('not reads in a .mjs file: writes, comments, desk-jira, and a gh command in prose', [
  `gh(['api', '-X', 'POST', path])`, `run('desk-jira', ['api', path])`, `jira(['api', \`api/2/issue/\${key}\`], at),`, '// gh pr view is read through the mirror', ' * gh pr list, once',
  `lines.push('Read the failing log (gh run view <id> --log-failed) and fix it.')`, `'Bash(gh pr view:*)',`, 'lines.push(`Run \\`gh pr checks ${n}\\` first.`)',
].map((l) => isReadLine(l, 'mjs')), Array(8).fill(false));
t('a line in a skill counts though it reads like a comment', [isReadLine('# gh pr view 12', 'skill'), isReadLine('# gh pr view 12', 'sh')], [true, false]);
t('scanned kinds; the allowed homes are not scanned', ['desk/bin/pass.mjs', 'desk/bin/pass/pr-read.mjs', 'desk/bin/merge-driver.sh', 'skills/desk-ticket/SKILL.md',
  'desk/bin/mirror/reads.mjs', 'desk/bin/gh-confirm.mjs', 'desk/bin/desk-gh.mjs', 'desk/bin/gh-shim/gh', 'tests/test_x.mjs', 'docs/a.md'].map(kindOf),
['mjs', 'mjs', 'sh', 'skill', null, null, null, null, null, null]);

// ---- the ratchet over fixture trees ------------------------------------------------------------------
const tree = (name, files) => {
  const root = join(T, name);
  for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); }
  return root;
};
const BASE = { 'desk/bin/a.mjs': 2, 'desk/bin/b.sh': 1 };
const two = `const x = 1;\nexecFileSync('gh', ['pr', 'view', '1']);\ngh(['api', 'repos/a/b/pulls']);\n`;
let f = scan(tree('same', { 'desk/bin/a.mjs': two, 'desk/bin/b.sh': 'gh run list\n', 'desk/bin/mirror/m.mjs': 'gh pr list\n', 'skills/s/SKILL.md': 'No reads here.\n' }));
t('at the baseline: no failure; the mirror\'s own reads are not counted', [ratchet(f, BASE), countsOf(f)], [[], BASE]);
f = scan(tree('added', { 'desk/bin/a.mjs': `${two}x = sh('gh pr checks 9');\n`, 'desk/bin/b.sh': 'gh run list\n' }));
let p = ratchet(f, BASE);
t('AC1 a read added to a file fails, naming the file and the line', [p.length, p[0]?.includes('desk/bin/a.mjs: 3 direct GitHub reads, over its baseline of 2'), p[0]?.includes("desk/bin/a.mjs:4: x = sh('gh pr checks 9');")], [1, true, true]);
f = scan(tree('new', { 'desk/bin/a.mjs': two, 'desk/bin/b.sh': 'gh run list\n', 'skills/x/SKILL.md': 'Run `gh pr view 12 --json body`.\n' }));
p = ratchet(f, BASE);
t('AC2 a new file with a read fails, naming the file and the line', [p.length, p[0]?.includes('skills/x/SKILL.md: 1 direct GitHub read, over its baseline of 0'), p[0]?.includes('skills/x/SKILL.md:1: Run `gh pr view 12 --json body`.')], [1, true, true]);
f = scan(tree('dropped', { 'desk/bin/a.mjs': `const x = 1;\nexecFileSync('gh', ['pr', 'view', '1']);\n` }));
p = ratchet(f, BASE);
t('AC3 a file under its baseline fails, asking for the baseline to come down', p, [
  `desk/bin/a.mjs: 1 direct GitHub read, under its baseline of 2: lower it to 1 in ${BASELINE_PATH}`,
  `desk/bin/b.sh: 0 direct GitHub reads, under its baseline of 1: lower it to 0 in ${BASELINE_PATH} (remove the entry)`]);

// ---- which background reads bypass the mirror --------------------------------------------------------
const bg = (args, env = {}) => bypassesMirror({ role: 'background', args, env });
t('AC4 a background read outside the mirror bypasses it', [['pr', 'view', '12', '--json', 'state'], ['pr', 'list', '--repo', 'a/b'], ['api', 'repos/a/b/pulls'],
  ['pr', 'view', '12', '--json', 'body,headRefOid'], ['issue', 'list', '--label', 'bug'], ['api', 'graphql', '-f', 'query=query { viewer { login } }'], ['api', 'rate_limit']].map((a) => bg(a)), Array(7).fill(true));
t('AC4 these stay live: confirm, degraded, PR text, ci-main-red, the login check', [
  bg(['pr', 'view', '12', '--json', 'state'], { DESK_GH_CONFIRM: '1' }), bg(['pr', 'list'], { DESK_GH_MIRROR: 'degraded' }),
  bg(['pr', 'view', '12', '--repo', 'a/b', '--json', 'body']), bg(['pr', 'view', '12', '--json', 'body,comments']), bg(['pr', 'view', '12', '--json=comments']),
  bg(['api', 'repos/a/b/issues/12/comments']), bg(['api', 'repos/a/b/pulls/12/comments?per_page=100']),
  bg(['issue', 'list', '--repo', 'a/b', '--label', 'ci-main-red', '--state', 'open']), bg(['issue', 'list', '--label=ci-main-red']),
  bg(['auth', 'status', '--active']),
], Array(10).fill(false));
t('AC6 writes, and every other role, never bypass it', [bg(['pr', 'merge', '12']), bg(['pr', 'comment', '1', '--body', 'x']), bg(['version']),
  ...['worker', 'mirror', 'interactive', undefined].map((role) => bypassesMirror({ role, args: ['pr', 'list'] }))], Array(7).fill(false));
t('the mode: deny only when it says so', ['deny', ' deny ', 'log', '', null, 'Deny', 'on'].map(D.directReadsMode), ['deny', 'deny', 'log', 'log', 'log', 'log', 'log']);
const profile = (v) => ({ sizing: { 'gh-direct-reads': { value: v } } });
t('the profile check names a wrong value and what it reads as', [profileProblems(profile('deny')), profileProblems(profile('log')), profileProblems(profile('on'))],
  [[], [], ['`gh-direct-reads` is "on": want log or deny; background reads outside the mirror are sent and logged']]);

// ---- the wrapper -------------------------------------------------------------------------------------
const STUB = join(T, 'stub');
mkdirSync(STUB);
writeFileSync(join(STUB, 'gh'), '#!/bin/sh\necho "stub: $*"; exit 0\n');
chmodSync(join(STUB, 'gh'), 0o755);
const TOOLS = join(T, 'tools');
mkdirSync(TOOLS);
for (const tool of ['node', 'dirname', 'git', 'ps']) {
  const at = tool === 'node' ? process.execPath : spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
  if (at) symlinkSync(at, join(TOOLS, tool));
}
const GH_CONFIG = join(T, 'gh-config');
mkdirSync(GH_CONFIG);
writeFileSync(join(GH_CONFIG, 'hosts.yml'), 'github.com:\n    user: octo\n    oauth_token: gho_SECRET\n');
const machine = (rows) => {
  const file = join(T, `machine-${Object.values(rows).join('-') || 'none'}.md`);
  writeFileSync(file, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |\n`).join('')}`);
  return file;
};
const MROOT = join(T, 'wrapper-mirror');
mkdirSync(MROOT);
const SHIM = join(ROOT, 'desk', 'bin', 'gh-shim', 'gh');
const run = (log, profileFile, args, env = {}) => spawnSync('/bin/bash', [SHIM, ...args], { encoding: 'utf8', cwd: T,
  env: { HOME: T, PATH: `${SHIM_DIR}:${STUB}:${TOOLS}`, DESK_GH_LOG_DIR: log, DESK_MACHINE: profileFile, GH_CONFIG_DIR: GH_CONFIG, DESK_MIRROR_DIR: MROOT, ...env } });
const sent = (r) => r.stdout.startsWith('stub: ');
const lines = (log) => { try { return readdirSync(log).sort().flatMap((f) => readFileSync(join(log, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))); } catch { return []; } };
const BG = { DESK_GH_ROLE: 'background' };
const READ = ['pr', 'view', '12', '--repo', 'acme/widgets', '--json', 'state'];

// deny
const DENY = machine({ 'gh-direct-reads': 'deny', 'gh-call-log': 'off' }), LDENY = join(T, 'calls-deny');
let r = run(LDENY, DENY, READ, BG);
t('AC4 deny: a background read outside the mirror is refused with the budget exit code, not sent', [r.status, sent(r)], [BUDGET_EXIT, false]);
t('AC4 its message names the row', [r.stderr.includes('bypasses the GitHub mirror'), r.stderr.includes('gh-direct-reads row is deny')], [true, true]);
let last = lines(LDENY).at(-1);
t('AC4 it is logged with its caller, with the call log off', [last?.held, last?.bypass, last?.counted, last?.exit, typeof last?.caller, last?.cmd], ['direct-reads', true, false, BUDGET_EXIT, 'string', 'pr view']);
for (const [name, args, env] of [['a confirming read', READ, { ...BG, DESK_GH_CONFIRM: '1' }], ['a degraded read', READ, { ...BG, DESK_GH_MIRROR: 'degraded' }],
  ['a PR body read', ['pr', 'view', '12', '--json', 'body'], BG], ['the ci-main-red list', ['issue', 'list', '--label', 'ci-main-red'], BG],
  ['the login check', ['auth', 'status', '--active'], BG], ['a write', ['pr', 'merge', '12', '--squash'], BG], ['a GraphQL mutation', ['api', 'graphql', '-f', 'query=mutation { x }'], BG],
  ['a worker\'s read', READ, { DESK_GH_ROLE: 'worker' }], ['the mirror\'s read', READ, { DESK_GH_ROLE: 'mirror' }], ['the person\'s own read', READ, {}]]) {
  r = run(LDENY, DENY, args, env);
  t(`AC4/AC6 deny: ${name} is sent as today`, [r.status, sent(r)], [0, true]);
}
t('AC4 deny: only the refused read is logged with the call log off', lines(LDENY).length, 1);

// log, set and unset
for (const [label, file] of [['log', machine({ 'gh-direct-reads': 'log' })], ['unset', machine({})], ['a wrong value', machine({ 'gh-direct-reads': 'on' })]]) {
  const LOG = join(T, `calls-${label.replace(/ /g, '-')}`);
  r = run(LOG, file, READ, BG);
  last = lines(LOG).at(-1);
  t(`AC5 ${label}: a background read outside the mirror is sent and logged as one`, [r.status, sent(r), last?.bypass, last?.held ?? null, last?.counted], [0, true, true, null, true]);
}
const LON = join(T, 'calls-on'), ON = machine({ 'gh-call-log': 'on' });
for (const [args, env] of [[READ, { ...BG, DESK_GH_CONFIRM: '1' }], [READ, { DESK_GH_ROLE: 'worker' }], [['pr', 'merge', '12'], BG]]) run(LON, ON, args, env);
t('AC6 with the call log on, a confirming read, a worker\'s read and a write are logged without bypass', lines(LON).map((l) => l.bypass ?? false), [false, false, false]);

// ---- the report --------------------------------------------------------------------------------------
const from = new Date('2026-12-13T10:00:00'), to = new Date('2026-12-13T11:00:00');
const rec = (o) => ({ at: '2026-12-13T10:30:00.000Z', caller: 'pass.mjs', role: 'background', api: 'graphql', counted: true, cmd: 'pr view', ...o });
const rep = reportLines([rec({ bypass: true }), rec({ bypass: true }), rec({ bypass: true, held: 'direct-reads', counted: false, caller: 'gate.mjs', cmd: 'pr list' }), rec({})], { from, to });
const at = rep.findIndex((l) => l.startsWith('Background reads outside the mirror'));
t('the report counts background reads outside the mirror by caller and command, the refused ones named', rep.slice(at, at + 3),
  ['Background reads outside the mirror: 3, 1 refused (gh-direct-reads deny)', '  2  pass.mjs  gh pr view', '  1  gate.mjs  gh pr list']);
t('a refused read is not a read held for an empty budget', rep.some((l) => /held for an empty budget/.test(l)), false);
t('and with none it says so', reportLines([rec({})], { from, to }).includes('Background reads outside the mirror: none'), true);

process.exit(fails ? 1 : 0);
