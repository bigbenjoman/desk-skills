// suite: gh-calls (the GitHub call log's gh wrapper and its report)
// layer: L2
// covers: desk/bin/gh-calls.mjs desk/bin/gh-shim/gh desk/bin/gh-shim/env.sh desk/bin/desk-gh.mjs
// The wrapper runs a stub gh by absolute path and adds one line per call to the log; the report counts
// the top callers for an hour, REST and GraphQL apart. Scratch directory only.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHIM_DIR, apiOf, callerIn, commandOf, ghCallPath, readCalls, record, repoOf, reportLines, shimmedPath, windowOf } from '../desk/bin/gh-calls.mjs';
import { BEHAVIOURS, behaviourOf, registryProblems } from '../desk/bin/behaviours.mjs';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHIM = join(ROOT, 'desk', 'bin', 'gh-shim', 'gh');
const DESK_GH = join(ROOT, 'desk', 'bin', 'desk-gh.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('gh-calls-');
const STUB = join(T, 'stub');
mkdirSync(STUB);
// The stub gh prints its arguments; `api -i` answers as gh does on a 304, a status line and exit 1.
writeFileSync(join(STUB, 'gh'), `#!/bin/sh
if [ "$1" = api ] && [ "$3" = -i ]; then printf 'HTTP/2.0 304 Not Modified\\r\\nEtag: "x"\\r\\n\\r\\n'; exit 1; fi
echo "stub: $*"; echo "stub err" >&2; exit \${STUB_EXIT:-0}
`);
chmodSync(join(STUB, 'gh'), 0o755);
const LOG = join(T, 'log');
// A PATH holding only the tools the wrapper uses, so no gh the machine has can stand in for the stub.
const TOOLS = join(T, 'tools');
mkdirSync(TOOLS);
for (const tool of ['node', 'dirname', 'git', 'ps']) {
  const at = tool === 'node' ? process.execPath : spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
  if (at) symlinkSync(at, join(TOOLS, tool));
}
const BASE_PATH = TOOLS;
const run = (args, env = {}) => spawnSync('/bin/bash', [SHIM, ...args], { encoding: 'utf8', cwd: T,
  env: { HOME: T, PATH: `${SHIM_DIR}:${STUB}:${BASE_PATH}`, DESK_GH_LOG_DIR: LOG, DESK_GH_CALLER: 'test-caller.mjs', ...env } });
const lines = () => readdirSync(LOG).flatMap((f) => readFileSync(join(LOG, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));

// AC1: the real gh runs with its arguments, output and exit code, and one line is logged.
let r = run(['pr', 'view', '12', '--repo', 'acme/widgets', '--json', 'state']);
t('AC1 gh output passes through', [r.status, r.stdout, r.stderr], [0, 'stub: pr view 12 --repo acme/widgets --json state\n', 'stub err\n']);
let L = lines();
t('AC1 one line is logged', L.length, 1);
t('AC1 the line has time, repo, caller, command and API', [typeof L[0].at, L[0].repo, L[0].caller, L[0].cmd, L[0].api, L[0].exit, L[0].counted],
  ['string', 'acme/widgets', 'test-caller.mjs', 'pr view', 'graphql', 0, true]);
r = run(['api', 'repos/acme/widgets/commits?per_page=5'], { STUB_EXIT: '4' });
L = lines();
t('AC1 the exit code is gh\'s own', r.status, 4);
t('AC1 a REST api path is logged as REST, without its query', [L[1].cmd, L[1].api, L[1].repo, L[1].exit], ['api repos/acme/widgets/commits', 'rest', 'acme/widgets', 4]);
run(['api', 'graphql', '-f', 'query={ repository(owner: "a", name: "b") { id } }']);
t('AC1 a graphql call is GraphQL, its repo read from the query', [lines()[2].api, lines()[2].repo], ['graphql', 'a/b']);
t('AC1 the file is named for the local day', readdirSync(LOG).every((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)), true);

// AC2: a 304 is marked as not counting against the limit.
r = run(['api', 'repos/acme/widgets/commits/abc', '-i', '-H', 'If-None-Match: "x"']);
L = lines();
t('AC2 the 304 output and exit pass through', [r.status, /^HTTP\/2.0 304/.test(r.stdout)], [1, true]);
t('AC2 a 304 is logged as not counted', [L[3].status, L[3].counted], [304, false]);

// AC4: a log that cannot be written leaves the call alone.
const BLOCKED = join(T, 'blocked');
writeFileSync(BLOCKED, 'a file where the log folder would be');
r = run(['run', 'list'], { DESK_GH_LOG_DIR: join(BLOCKED, 'log'), STUB_EXIT: '3' });
t('AC4 an unwritable log: gh output and exit code unchanged', [r.status, r.stdout, r.stderr], [3, 'stub: run list\n', 'stub err\n']);

// AC5: no real gh is a loud failure naming gh.
r = run(['pr', 'list'], { PATH: `${SHIM_DIR}:${BASE_PATH}` });
t('AC5 no real gh: exit 127 naming the missing gh', [r.status, /the real gh was not found/.test(r.stderr)], [127, true]);
r = run(['pr', 'list'], { DESK_REAL_GH: join(T, 'nope') });
t('AC5 DESK_REAL_GH not executable: named', [r.status, r.stderr.includes(join(T, 'nope'))], [127, true]);
t('AC5 the wrapper never finds itself as the real gh', run(['pr', 'list'], { PATH: `${SHIM_DIR}:${BASE_PATH}`, DESK_GH_LOG_DIR: LOG }).status, 127);

// AC6: off in the machine profile, PATH has no wrapper folder, so the real gh runs directly.
const off = () => ({ value: 'off' }), on = () => ({ value: 'on' });
t('AC6 on puts the wrapper first', ghCallPath('/opt/homebrew/bin:/usr/bin', on), `${SHIM_DIR}:/opt/homebrew/bin:/usr/bin`);
t('AC6 on twice adds it once', ghCallPath(ghCallPath('/usr/bin', on), on), `${SHIM_DIR}:/usr/bin`);
t('AC6 off removes any release\'s wrapper folder', ghCallPath(`/x/releases/abc/bin/gh-shim:/usr/bin:${SHIM_DIR}`, off), '/usr/bin');
t('AC6 an unreadable profile leaves PATH alone', ghCallPath('/usr/bin', () => { throw new Error('bad'); }), '/usr/bin');
const row = behaviourOf('gh-call-log');
t('AC6 the behaviour is a machine row, on unless set off', [row?.where, row?.default], ['machine', 'on']);
t('AC6 the registry still reads', registryProblems(BEHAVIOURS), []);

// AC7: no gh lands on a person's own PATH: the wrapper lives in its own folder, and ~/.local/bin gets none.
t('AC7 desk/bin itself holds no gh', existsSync(join(ROOT, 'desk', 'bin', 'gh')), false);
t('AC7 install.sh puts no gh shim in ~/.local/bin', /\.local\/bin\/gh"/.test(readFileSync(join(ROOT, 'install.sh'), 'utf8')), false);
const mode = spawnSync('git', ['ls-files', '-s', 'desk/bin/gh-shim/gh'], { cwd: ROOT, encoding: 'utf8' }).stdout;
t('AC7 the wrapper is committed executable', mode === '' || mode.startsWith('100755'), true);

// The worker's env file puts the wrapper back first after a profile reordered PATH.
const envr = spawnSync('/bin/bash', ['-c', `. "${join(SHIM_DIR, 'env.sh')}"; printf %s "$PATH"`], { encoding: 'utf8', env: { PATH: `/opt/homebrew/bin:${SHIM_DIR}:/usr/bin:/bin`, DESK_GH_SHIM: SHIM_DIR } });
t('the worker env file puts the wrapper first', envr.stdout.startsWith(`${SHIM_DIR}:/opt/homebrew/bin:`), true);
const envn = spawnSync('/bin/bash', ['-c', `. "${join(SHIM_DIR, 'env.sh')}"; printf %s "$PATH"`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
t('the worker env file without DESK_GH_SHIM changes nothing', envn.stdout, '/usr/bin:/bin');

// What a line says.
t('commandOf: porcelain', commandOf(['pr', 'view', '12', '--json', 'x']), 'pr view');
t('commandOf: --repo before the command', commandOf(['-R', 'a/b', 'run', 'rerun', '78']), 'run rerun');
t('commandOf: api with flags first', commandOf(['api', '-H', 'Accept: x', '--paginate', 'repos/a/b/pulls']), 'api repos/a/b/pulls');
t('apiOf', ['pr list', 'issue view', 'run view', 'api graphql', 'api user', 'auth token', 'auth status', '--version', 'label list', 'label create', 'release list']
  .map((c) => apiOf(c.split(' '))), ['graphql', 'graphql', 'rest', 'graphql', 'rest', 'none', 'rest', 'none', 'graphql', 'rest', 'rest']);
t('repoOf: --repo=', repoOf(['pr', 'list', '--repo=a/b'], {}, T, () => null), 'a/b');
t('repoOf: GH_REPO', repoOf(['pr', 'list'], { GH_REPO: 'c/d' }, T, () => null), 'c/d');
t('repoOf: the checkout\'s origin', repoOf(['pr', 'list'], {}, T, () => 'e/f'), 'e/f');
t('callerIn: node script', callerIn('/usr/local/bin/node /h/.claude/desk/releases/x/bin/pass.mjs --json'), 'pass.mjs');
t('callerIn: bash script', callerIn('bash /h/.claude/desk/bin/merge-driver.sh --batch b'), 'merge-driver.sh');
t('callerIn: a shell running a command defers', callerIn('/bin/zsh -c source /h/snapshot-zsh-1.sh && eval gh pr view'), null);
t('callerIn: node -e defers', callerIn('node -e console.log(1)'), null);
t('callerIn: a program', callerIn('claude -p hello --model x'), 'claude');
t('record: no API call is not counted', record({ args: ['auth', 'token'], exit: 0, caller: 'x', gitRemote: () => null }).counted, false);

// AC3: the report's top 10 callers for an hour, REST and GraphQL apart.
const RL = join(T, 'report');
mkdirSync(RL);
const hour = windowOf('2026-12-02T14');
const at = (min) => new Date(hour.from.getTime() + min * 60000).toISOString();
const recs = [];
for (let i = 0; i < 12; i++) for (let n = 0; n <= i; n++) recs.push({ at: at(n % 60), caller: `c${i}.mjs`, api: 'rest', counted: true });
recs.push({ at: at(5), caller: 'c11.mjs', api: 'rest', counted: false, status: 304 });
recs.push({ at: at(7), caller: 'review-post.mjs', api: 'graphql', counted: true });
recs.push({ at: at(-5), caller: 'before.mjs', api: 'rest', counted: true });
recs.push({ at: at(61), caller: 'after.mjs', api: 'rest', counted: true });
recs.push({ at: at(9), caller: 'x', api: 'none', counted: false });
const byDay = new Map();
for (const x of recs) { const d = new Date(x.at); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; byDay.set(k, `${byDay.get(k) ?? ''}${JSON.stringify(x)}\n`); }
for (const [k, v] of byDay) writeFileSync(join(RL, `${k}.jsonl`), `${v}not json\n`);
const got = readCalls(RL, hour.from, hour.to);
t('AC3 only the hour\'s lines are read', got.some((x) => /before|after/.test(x.caller)), false);
const rep = reportLines(got, hour);
const restAt = rep.findIndex((l) => l.startsWith('REST:'));
const gqlAt = rep.findIndex((l) => l.startsWith('GraphQL:'));
t('AC3 REST heading counts calls and the 304s', rep[restAt], 'REST: 79 calls, 1 answered 304 and not counted');
t('AC3 REST lists the top 10 callers by count, highest first', rep.slice(restAt + 1, restAt + 11).map((l) => l.trim().split(/\s+/)[1]),
  ['c11.mjs', 'c10.mjs', 'c9.mjs', 'c8.mjs', 'c7.mjs', 'c6.mjs', 'c5.mjs', 'c4.mjs', 'c3.mjs', 'c2.mjs']);
t('AC3 a caller\'s 304s are named', rep[restAt + 1].trim(), '13  c11.mjs  (1 not counted)');
t('AC3 the callers past 10 are counted', rep[restAt + 11].trim(), '… and 2 more callers');
t('AC3 GraphQL is its own list', [rep[gqlAt], rep[gqlAt + 1].trim()], ['GraphQL: 1 call', '1  review-post.mjs']);
t('AC3 windowOf refuses an hour it cannot read', (() => { try { windowOf('14:00'); return 'read'; } catch { return 'refused'; } })(), 'refused');
const cli = spawnSync(process.execPath, [DESK_GH, 'calls', '--hour', '2026-12-02T14'], { encoding: 'utf8', env: { ...process.env, DESK_GH_LOG_DIR: RL } });
t('AC3 desk-gh calls prints the report', [cli.status, cli.stdout.includes('REST: 79 calls'), cli.stdout.includes('GraphQL: 1 call')], [0, true, true]);
t('AC3 desk-gh calls refuses a bad flag', spawnSync(process.execPath, [DESK_GH, 'calls', '--bogus'], { encoding: 'utf8' }).status, 2);
t('shimmedPath keeps other entries in order', shimmedPath('/a:/b/gh-shim:/c', false), '/a:/c');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
