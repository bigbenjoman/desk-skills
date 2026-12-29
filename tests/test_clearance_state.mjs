// suite: desk-clearance state (config rows read through desk-env)
// layer: L2
// covers: skills/desk-clearance/bin/clearance-state.mjs
// clearance-state.mjs reads its config rows through desk-env, so the memory ceiling `capacity` reports
// names the source `desk-env get memory-ceiling` reads it from. Scratch directories only.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'skills', 'desk-clearance', 'bin', 'clearance-state.mjs');
const BIN = join(ROOT, 'desk', 'bin', 'desk-env.mjs');
const CLI = join(ROOT, 'desk', 'bin', 'desk-env-cli.mjs');
const T = scratch('desk-clearance-');
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|GIT_)/.test(k)));
let n = 0;
const run = (ceilingCell, machine) => {
  const cfg = join(T, `c${n}.md`);
  writeFileSync(cfg, '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widget` |\n\n'
    + `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Memory ceiling for parallel work (GB) | WSL: \`16\` | ${ceilingCell} |\n`);
  const profile = join(T, `m${n++}.md`);
  if (machine) writeFileSync(profile, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| memory-ceiling-gb | \`${machine}\` | x |\n`);
  const env = { ...bare, HOME: T, DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_CONFIG: cfg, DESK_MACHINE: profile, DESK_ENV_MJS: BIN, DESK_CLEARANCE_DIR: join(T, 'state') };
  const r = spawnSync('node', [SCRIPT, 'capacity'], { encoding: 'utf8', env, cwd: T });
  const head = /of (\d+)G ceiling \((.*)\), /.exec(r.stdout);
  const get = spawnSync('node', [CLI, 'get', 'memory-ceiling'], { encoding: 'utf8', env, cwd: T }).stdout.trim();
  return { line: head ? `${head[1]}G ${head[2]}` : `exit ${r.status}: ${r.stderr.trim()}`, get };
};

let r = run('`24` (`GB`; the WSL default is `16`)');
t('AC6 a ceiling with a trailing note in backticks: the figure desk-env reads, named as config §3b', `${r.line} | ${r.get}`,
  '24G config §3b Memory ceiling for parallel work (GB) | 24');
r = run('`TODO` (`<GB>`)', '20');
t('a row left TODO: the machine profile\'s figure, named as the profile', `${r.line} | ${r.get}`, '20G machine profile memory-ceiling-gb | 20');
r = run('`32`', '16');
t('a row above the profile\'s limit: the profile\'s figure, named as the profile, as desk-env caps it', `${r.line} | ${r.get}`, '16G machine profile memory-ceiling-gb | 16');

// DS-1307: clearance's merge list holds a PR until each §4 Merge extra check passed on its head, names
// the one it waits on, and says to disarm an armed auto-merge, which GitHub fires on required checks alone.
{
  const mac = 'macOS related suites';
  const stub = join(T, 'stub');
  mkdirSync(stub, { recursive: true });
  const cr = (name, status, conclusion, run, workflow = name === mac ? 'macOS PR' : 'CI') => ({ name, status, conclusion, startedAt: '2026-12-02T09:00:00Z',
    detailsUrl: `https://github.com/acme/widget/actions/runs/${run}/job/${run}`, checkSuite: { workflowRun: { workflow: { name: workflow } } } });
  const pr = (number, macRuns, autoMerge = false) => ({ number, title: `fix: ${number}`, url: `u${number}`, state: 'OPEN', isDraft: false,
    baseRefName: 'main', headRefName: `fix/${number}`, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '',
    autoMergeRequest: autoMerge ? { enabledAt: '2026-12-02T09:01:46Z', mergeMethod: 'MERGE' } : null, author: { login: 'me' },
    assignees: { nodes: [] }, reviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, comments: { nodes: [] }, reviewRequests: { nodes: [] },
    commits: { nodes: [{ commit: { oid: `${number}`.repeat(40).slice(0, 40), committedDate: '2026-12-02T08:50:00Z', statusCheckRollup: { state: 'PENDING',
      contexts: { pageInfo: { hasNextPage: false }, nodes: [cr('tests', 'COMPLETED', 'SUCCESS', number * 10), ...macRuns.map(([s, c, w], i) => cr(mac, s, c, number * 10 + i + 1, w))] } } } }] } });
  const search = { data: { search: { issueCount: 4, nodes: [
    pr(1, [['COMPLETED', 'SKIPPED'], ['QUEUED', null]], true), // #2110 at its merge: the draft's skip, then the ready run queued
    pr(2, [['COMPLETED', 'SKIPPED'], ['COMPLETED', 'SUCCESS']]),
    pr(3, [['COMPLETED', 'SKIPPED']]), // undrafted, its ready run not yet reported
    pr(4, [['COMPLETED', 'FAILURE'], ['COMPLETED', 'SUCCESS', 'Nightly']]), // a newer run of another workflow's same-named check hides no failure
  ] } } };
  writeFileSync(join(T, 'search.json'), JSON.stringify(search));
  writeFileSync(join(stub, 'gh'), `#!${process.execPath}
const a = process.argv.slice(2); const j = (x) => console.log(JSON.stringify(x));
if (a[0] === 'api' && a[1] === 'graphql') { require('fs').appendFileSync(${JSON.stringify(join(T, 'graphql.log'))}, a.join(' ') + '\\n'); console.log(require('fs').readFileSync(${JSON.stringify(join(T, 'search.json'))}, 'utf8')); }
else if (a[0] === 'api' && /rules\\/branches/.test(a[1])) j([]);
else if (a[0] === 'api' && /\\/branches\\/main$/.test(a[1])) j({ protection: { required_status_checks: { contexts: ['tests'] } } });
else if (a[0] === 'api' && a[1] === '--paginate') console.log('src/a.ts');
else if (a[0] === 'api' && /pulls\\/\\d+$/.test(a[1])) console.log('null');
else if ((a[0] === 'pr' || a[0] === 'run') && a[1] === 'list') j([]);
else { console.error('fake gh: unhandled ' + a.join(' ')); process.exit(1); }
`, { mode: 0o755 });
  const cfg = join(T, 'extra.md');
  const rows = (extra) => '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widget` |\n| Default branch | `main` |\n\n'
    + '## 1. You\n\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n\n'
    + '## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `pr-merge-green` | Merge on green | `no` | `yes` |\n| `merge-feedback-first` | Feedback first | `yes` | `yes` |\n\n'
    + `## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Merge method | \`merge\` |\n| Required checks | \`tests\` |\n| Advisory checks | \`none\` |\n| Merge holds | \`none\` |\n| Merge extra checks | ${extra} |\n`;
  const derive = (extra) => {
    writeFileSync(cfg, rows(extra));
    const env = { ...bare, HOME: T, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_CONFIG: cfg, DESK_ENV_MJS: BIN, DESK_CLEARANCE_DIR: join(T, `state-${n++}`) };
    const r = spawnSync('node', [SCRIPT, 'derive', '--no-git'], { encoding: 'utf8', env, cwd: T });
    return { out: r.stdout, err: r.stderr, status: r.status };
  };
  const line = (out, re) => out.split('\n').find((l) => re.test(l)) ?? '';
  let d = derive(`\`${mac}\``);
  t('DS-1307 derive runs against the fake gh', `${d.status} ${d.err.trim().split('\n').pop() ?? ''}`, '0 ');
  t('DS-1307 AC1 only the PR whose extra check passed is in the merge list', line(d.out, /MERGE NOW/).trim(), 'MERGE NOW (serial lane)  #2');
  t('DS-2107 AC2 its merge command, which the skill runs as printed, asks for the Codex seat first', line(d.out, /gh pr merge/).trim(),
    `node ~/.claude/desk/bin/gate.mjs may-arm 2 --merge --repo acme/widget && gh pr merge 2 --repo acme/widget --merge --match-head-commit ${'2'.repeat(40)}`);
  t('DS-1307 AC2 the PR merged with the macOS check queued is held, and its note names the check', line(d.out, /^ {2}#1 /).includes(`not merged: merge extra check "${mac}" is queued`), true);
  t('DS-1307 AC1 a draft\'s skipped run with the ready run to come is held too, named', line(d.out, /^ {2}#3 /).includes(`not merged: merge extra check "${mac}" is skipped on this head, waiting for its run`), true);
  t('DS-1307 AC1 armed auto-merge with an extra check named is to be disarmed', line(d.out, /DISARM: auto-merge is armed, but/).endsWith('#1'), true);
  t('DS-2107 AC2 an armed PR is to be asked of may-arm again', /going green merges these: #1\n {4}run node ~\/\.claude\/desk\/bin\/gate\.mjs may-arm <n> on each, and DISARM one it refuses/.test(d.out), true);
  t('DS-1307 the query asks each check run for its run id, start and workflow, which the gate keys its latest run by',
    /CheckRun\{name conclusion status detailsUrl startedAt checkSuite\{workflowRun\{workflow\{name\}\}\}\}/.test(readFileSync(join(T, 'graphql.log'), 'utf8')), true);
  t('DS-1307 a failed check is not hidden by a newer same-named run of another workflow', /#4\b/.test(line(d.out, /MERGE NOW/)), false);
  d = derive('`none`');
  t('DS-1307 AC3 with no extra check, the merge list is today\'s: a skipped run passes, a queued one still holds', line(d.out, /MERGE NOW/).trim(), 'MERGE NOW (serial lane)  #2 #3');
  t('DS-1307 AC3 and no disarm is asked for', /DISARM: auto-merge is armed, but/.test(d.out), false);
}

process.exit(fails ? 1 : 0);
