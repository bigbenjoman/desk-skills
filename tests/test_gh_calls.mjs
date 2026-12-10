// suite: gh-calls (the GitHub call log's gh wrapper and its report)
// layer: L2
// covers: desk/bin/gh-calls.mjs desk/bin/gh-shim/gh desk/bin/gh-shim/env.sh desk/bin/desk-gh.mjs desk/bin/gh-budget.mjs install.sh
// The wrapper runs a stub gh by absolute path and adds one line per call to the log; the report counts
// the top callers for an hour, REST and GraphQL apart, then by role and token identity. Scratch
// directory only.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHIM_DIR, SWEPT_FILE, apiOf, callerIn, callerOf, commandOf, debugFilter, dropRateLimitAnswers, ghCacheDir, ghCallPath, graphqlCost, identityOf, promptsOnTerminal, rateLimitAnswer, readCalls, record, refusedLine, repoOf, reportLines, shimmedPath, tokenOfRecord, tokenTypeOf, windowOf, workerPostsMarkedSince } from '../desk/bin/gh-calls.mjs';
import { PROBE_QUERY, refusalLines, refusalsIn } from '../desk/bin/gh-budget.mjs';
import { BEHAVIOURS, behaviourOf, registryProblems } from '../desk/bin/behaviours.mjs';
import { localDay } from '../desk/bin/machine.mjs';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHIM = join(ROOT, 'desk', 'bin', 'gh-shim', 'gh');
const DESK_GH = join(ROOT, 'desk', 'bin', 'desk-gh.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('gh-calls-');
const STUB = join(T, 'stub');
mkdirSync(STUB);
// The stub gh prints its arguments; `api -i` answers as gh does on a 304, a status line and exit 1;
// STUB_PIPE ends it by SIGPIPE, as a gh writing to a closed pipe ends. STUB_REFUSE (a file each call's
// arguments are added to) refuses every call for a rate limit, as gh prints it, but the two reads the
// wrapper probes the refusing counter with, which answer with their rate-limit headers.
writeFileSync(join(STUB, 'gh'), `#!/bin/sh
if [ -n "$STUB_PIPE" ]; then kill -PIPE $$; fi
if [ -n "$STUB_REFUSE" ]; then
  echo "$*" >> "$STUB_REFUSE"
  if [ "$1 $2" = "api graphql" ]; then printf 'HTTP/2.0 200 OK\\r\\nX-Ratelimit-Resource: graphql\\r\\nX-Ratelimit-Used: 5000\\r\\nX-Ratelimit-Remaining: 0\\r\\nX-Ratelimit-Reset: 1764903900\\r\\n\\r\\n{"data":{"rateLimit":{"used":5000,"remaining":0,"resetAt":"2025-12-05T03:05:00Z"}}}'; exit 0; fi
  if [ "$1 $2 $3" = "api -i rate_limit" ]; then printf 'HTTP/2.0 200 OK\\r\\nX-Ratelimit-Resource: core\\r\\nX-Ratelimit-Used: 3\\r\\nX-Ratelimit-Reset: 1764903480\\r\\n\\r\\n{"resources":{"core":{"limit":5000,"used":3,"remaining":4997,"reset":1764903480},"graphql":{"limit":5000,"used":0,"remaining":5000,"reset":1764903480}}}'; exit 0; fi
  echo "GraphQL: API rate limit already exceeded for user ID 1." >&2; echo "a second line" >&2; exit 1
fi
if [ -n "$STUB_ENTRY" ]; then if [ -e "$STUB_ENTRY" ]; then echo "entry: kept"; else echo "entry: gone"; fi; fi
if [ "$1" = api ] && [ "$3" = -i ]; then printf 'HTTP/2.0 304 Not Modified\\r\\nEtag: "x"\\r\\n\\r\\n'; exit 1; fi
# STUB_PAGES: with GH_DEBUG set, the request lines gh prints for that many API requests and one log download.
if [ -n "$STUB_PAGES" ] && [ -n "$GH_DEBUG" ]; then
  i=0; while [ $i -lt "$STUB_PAGES" ]; do printf '* Request at 2026-12-07 10:00:00\\n* Request to https://api.github.com/repos/acme/widgets/x?page=%s\\n* Request took 10ms\\n' $i >&2; i=$((i+1)); done
  echo "* Request to https://pipelines.actions.githubusercontent.com/log" >&2
fi
# STUB_GITECHO: with GH_DEBUG set, the echo of each git command gh runs, as gh prints it.
if [ -n "$STUB_GITECHO" ] && [ -n "$GH_DEBUG" ]; then printf '[git remote -v]\\n[git config --get-regexp ^remote\\\\..*\\\\.gh-resolved$]\\n' >&2; fi
# STUB_BODY: what a post would send, the text of its --body-file as gh would read it.
if [ -n "$STUB_BODY" ]; then ( while [ $# -gt 1 ]; do if [ "$1" = --body-file ]; then printf 'file: '; while IFS= read -r l || [ -n "$l" ]; do printf '%s\\n' "$l"; done < "$2"; fi; shift; done ); fi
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
const profile = (value) => { const p = join(T, `machine-${value}.md`); writeFileSync(p, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`gh-call-log\` | \`${value}\` | test |\n`); return p; };
const ON = profile('on');
const OFF = profile('off');
// gh's own login, as gh keeps it; the token must never reach the log.
const GH_CONFIG = join(T, 'gh-config');
mkdirSync(GH_CONFIG);
writeFileSync(join(GH_CONFIG, 'hosts.yml'), 'github.com:\n    users:\n        octo:\n            oauth_token: gho_SECRET\n    git_protocol: https\n    user: octo\n    oauth_token: gho_SECRET\n');
// Every call goes through a named parent script, as a pass or the merge driver runs gh, so the caller is
// found by walking the process table, never handed in.
const PARENT = join(T, 'fake-pass.mjs');
writeFileSync(PARENT, `import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
const r = spawnSync('/bin/bash', process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 128 + constants.signals[r.signal]);
`);
const run = (args, env = {}) => spawnSync(process.execPath, [PARENT, SHIM, ...args], { encoding: 'utf8', cwd: T,
  env: { HOME: T, PATH: `${SHIM_DIR}:${STUB}:${BASE_PATH}`, DESK_GH_LOG_DIR: LOG, DESK_MACHINE: ON, GH_CONFIG_DIR: GH_CONFIG, ...env } });
const lines = () => readdirSync(LOG).flatMap((f) => readFileSync(join(LOG, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));

// AC1: the real gh runs with its arguments, output and exit code, and one line is logged.
let r = run(['pr', 'view', '12', '--repo', 'acme/widgets', '--json', 'state']);
t('AC1 gh output passes through', [r.status, r.stdout, r.stderr], [0, 'stub: pr view 12 --repo acme/widgets --json state\n', 'stub err\n']);
let L = lines();
t('AC1 one line is logged', L.length, 1);
t('AC1 the line has time, repo, caller, command and API', [typeof L[0].at, L[0].repo, L[0].caller, L[0].cmd, L[0].api, L[0].exit, L[0].counted],
  ['string', 'acme/widgets', 'fake-pass.mjs', 'pr view', 'graphql', 0, true]);
r = run(['api', 'repos/acme/widgets/commits?per_page=5'], { STUB_EXIT: '4' });
L = lines();
t('AC1 the exit code is gh\'s own', r.status, 4);
t('AC1 a REST api path is logged as REST, with its query (DS-1383)', [L[1].cmd, L[1].api, L[1].repo, L[1].exit], ['api repos/acme/widgets/commits?per_page=5', 'rest', 'acme/widgets', 4]);
run(['api', 'graphql', '-f', 'query={ repository(owner: "a", name: "b") { id } }']);
t('AC1 a graphql call is GraphQL, its repo read from the query', [lines()[2].api, lines()[2].repo], ['graphql', 'a/b']);
t('AC1 the file is named for the local day', readdirSync(LOG).every((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)), true);

// AC2: a 304 is marked as not counting against the limit.
r = run(['api', 'repos/acme/widgets/commits/abc', '-i', '-H', 'If-None-Match: "x"']);
L = lines();
t('AC2 the 304 output and exit pass through', [r.status, /^HTTP\/2.0 304/.test(r.stdout)], [1, true]);
t('AC2 a 304 is logged as not counted', [L[3].status, L[3].counted], [304, false]);

// AC8: the line carries the role and whose token was used, never the token.
t('AC8 no role set reads as interactive; gh\'s own login is named', [L[0].role, L[0].identity], ['interactive', 'login octo']);
t('DS-1393 a call GitHub did not refuse keeps no stderr', 'stderr' in L[0], false);
run(['run', 'list'], { DESK_GH_ROLE: 'worker' });
run(['run', 'list'], { DESK_GH_ROLE: 'background', GH_TOKEN: 'ghs_INSTALLATION' });
run(['run', 'list'], { DESK_GH_ROLE: 'mirror', DESK_GH_IDENTITY: 'app installation 42' });
L = lines();
t('AC8 the role and identity of each call', L.slice(4).map((x) => [x.role, x.identity]),
  [['worker', 'login octo'], ['background', 'app installation'], ['mirror', 'app installation 42']]);
t('DS-1393 AC5 each line names its token type', [L[0].token, ...L.slice(4).map((x) => x.token)],
  ['gh login, OAuth (gho_)', 'gh login, OAuth (gho_)', 'App installation (ghs_)', 'App installation (ghs_)']);
const KEYRING = join(T, 'gh-keyring');
mkdirSync(KEYRING);
writeFileSync(join(KEYRING, 'hosts.yml'), 'github.com:\n    users:\n        octo:\n    git_protocol: https\n    user: octo\n');
t('DS-1393 AC5 tokenTypeOf: a PAT in the environment, a keyring login, no login', [tokenTypeOf({ HOME: T, GH_TOKEN: 'github_pat_x' }), tokenTypeOf({ HOME: T, GITHUB_TOKEN: 'ghp_x' }),
  tokenTypeOf({ HOME: T, GH_CONFIG_DIR: KEYRING }), tokenTypeOf({ HOME: join(T, 'nowhere') })],
['fine-grained PAT (github_pat_)', 'classic PAT (ghp_)', 'keyring OAuth (gho_)', 'unknown']);
t('DS-1393 AC5 a line from before the token field is typed by its identity', ['app installation', 'login octo', 'token in GH_TOKEN 1a2b3c4d', undefined].map((identity) => tokenOfRecord({ identity })),
  ['App installation (ghs_)', 'gh login (token type not logged)', 'token in the environment (type not logged)', 'unknown']);
t('AC8 no token is written to the log', readdirSync(LOG).some((f) => /SECRET|INSTALLATION/.test(readFileSync(join(LOG, f), 'utf8'))), false);
const tok = (v) => identityOf({ HOME: T, GITHUB_TOKEN: v });
t('AC8 a token in GITHUB_TOKEN is named by its variable and a fingerprint, never itself',
  [/^token in GITHUB_TOKEN [0-9a-f]{8}$/.test(tok('gho_x')), tok('gho_x').includes('gho_x'), tok('gho_x') === tok('gho_x'), tok('gho_x') === tok('gho_y')], [true, false, true, false]);
t('AC8 no token and no gh login reads unknown', identityOf({ HOME: join(T, 'nowhere') }), 'unknown');

// AC4: a log that cannot be written leaves the call alone.
const BLOCKED = join(T, 'blocked');
writeFileSync(BLOCKED, 'a file where the log folder would be');
r = run(['run', 'list'], { DESK_GH_LOG_DIR: join(BLOCKED, 'log'), STUB_EXIT: '3' });
t('AC4 an unwritable log: gh output and exit code unchanged', [r.status, r.stdout, r.stderr], [3, 'stub: run list\n', 'stub err\n']);

// A gh ended by SIGPIPE ends the wrapper with the shell's status for it, its line logged.
const before = lines().length;
r = run(['pr', 'list'], { STUB_PIPE: '1' });
t('a gh ended by SIGPIPE: exit 141, no unsettled await', [r.status, /unsettled/i.test(r.stderr)], [141, false]);
t('a gh ended by SIGPIPE is logged', lines().at(-1)?.exit, 'signal SIGPIPE');

// DS-1393 AC1-AC3: a call GitHub refused for a rate limit keeps the first line of its stderr, and the
// wrapper reads which counter refused it into budget.log, at most once a minute.
const MIRROR = join(T, 'mirror');
const PROBED = join(T, 'refused.calls');
const refuse = (args, env = {}) => run(args, { STUB_REFUSE: PROBED, DESK_MIRROR_DIR: MIRROR, ...env });
const probes = () => readFileSync(PROBED, 'utf8').trim().split('\n').filter((l) => l === 'api -i rate_limit' || l.startsWith('api graphql -i '));
r = refuse(['pr', 'view', '7', '--repo', 'acme/widgets']);
t('DS-1393 AC1 a refused call: gh\'s stderr and exit code pass through', [r.status, r.stderr],
  [1, 'GraphQL: API rate limit already exceeded for user ID 1.\na second line\n']);
t('DS-1393 AC1 its line holds the first line of its stderr', [lines().at(-1).cmd, lines().at(-1).stderr], ['pr view', 'GraphQL: API rate limit already exceeded for user ID 1.']);
t('DS-1393 AC2 one graphql rateLimit read and one rate_limit read, each with -i', probes().sort(), ['api -i rate_limit', `api graphql -i -f query=${PROBE_QUERY}`]);
let probed = refusalsIn(MIRROR, new Date(0), new Date(Date.now() + 60000));
t('DS-1393 AC2 budget.log holds both reads\' x-ratelimit-resource, -used and -reset headers, with the call', [probed.length, probed[0]?.identity, probed[0]?.cmd, probed[0]?.bucket, probed[0]?.caller, probed[0]?.stderr,
  probed[0]?.graphql?.headers, probed[0]?.rate_limit?.headers],
[1, 'login octo', 'pr view', 'graphql', 'fake-pass.mjs', 'GraphQL: API rate limit already exceeded for user ID 1.',
  { 'x-ratelimit-resource': 'graphql', 'x-ratelimit-used': '5000', 'x-ratelimit-reset': '1764903900' },
  { 'x-ratelimit-resource': 'core', 'x-ratelimit-used': '3', 'x-ratelimit-reset': '1764903480' }]);
t('DS-1393 AC2 and what their bodies count', [probed[0]?.graphql?.rateLimit, probed[0]?.rate_limit?.resources?.graphql],
  [{ used: 5000, remaining: 0, resetAt: '2025-12-05T03:05:00Z' }, { used: 0, remaining: 5000, reset: 1764903480 }]);
refuse(['pr', 'list']);
refuse(['api', 'repos/acme/widgets']);
t('DS-1393 AC3 more refusals within the minute: each logged, no second probe', [lines().slice(-2).map((x) => x.stderr?.slice(0, 8)), probes().length, refusalsIn(MIRROR, new Date(0), new Date(Date.now() + 60000)).length],
  [['GraphQL:', 'GraphQL:'], 2, 1]);
writeFileSync(join(MIRROR, 'budget-probe.json'), JSON.stringify({ 'login octo': new Date(Date.now() - 61000).toISOString() }));
refuse(['pr', 'list']);
t('DS-1393 AC3 a refusal a minute after the last probe is probed again', probes().length, 4);
refuse(['pr', 'list'], { GH_TOKEN: 'github_pat_other' });
t('DS-1393 AC3 another token\'s refusal has its own minute', probes().length, 6);
t('DS-1393 refusedLine: the first line, only for a rate-limit refusal', [refusedLine('\nHTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/x)\nmore'),
  refusedLine('You have exceeded a secondary rate limit'), refusedLine('HTTP 404: Not Found'), refusedLine('')],
['HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/x)', 'You have exceeded a secondary rate limit', null, null]);

// DS-1383 AC3 / AC4 through the wrapper: a run-list read keeps its filter, and a token never reaches the log.
run(['api', 'repos/acme/widgets/actions/runs?status=queued&per_page=100']);
run(['api', 'repos/acme/widgets/actions/runs?status=queued&access_token=abc123']);
L = lines();
t('DS-1383 AC3 a run-list read is logged with its query string', L.at(-2).cmd, 'api repos/acme/widgets/actions/runs?status=queued&per_page=100');
t('DS-1383 AC4 a token in the query is redacted in the logged line', [L.at(-1).cmd, readdirSync(LOG).some((f) => readFileSync(join(LOG, f), 'utf8').includes('abc123'))],
  ['api repos/acme/widgets/actions/runs?status=queued&access_token=<redacted>', false]);

// DS-1399 AC8: a call that can make several requests is logged with each API request counted, gh's
// request lines kept off the caller's stderr.
r = run(['api', 'repos/acme/widgets/actions/runs/1/jobs', '--paginate'], { STUB_PAGES: '3' });
t('DS-1399 AC8 a --paginate call logs each request it made', [lines().at(-1).requests, lines().at(-1).counted], [3, true]);
t('DS-1399 AC8 gh\'s request lines are kept off the caller\'s stderr', [r.status, r.stdout, r.stderr], [0, 'stub: api repos/acme/widgets/actions/runs/1/jobs --paginate\n', 'stub err\n']);
run(['run', 'view', '5', '--repo', 'acme/widgets', '--log-failed'], { STUB_PAGES: '2' });
t('DS-1399 AC8 a gh run view counts its API requests, not the log download', lines().at(-1).requests, 2);
run(['api', 'repos/acme/widgets/actions/runs/1/jobs'], { STUB_PAGES: '3' });
t('DS-1399 AC8 a single-request call is not run with GH_DEBUG and keeps no count', 'requests' in lines().at(-1), false);
r = run(['api', 'repos/acme/widgets/x', '--paginate'], { STUB_PAGES: '2', GH_DEBUG: '1' });
t('DS-1399 AC8 a caller\'s own GH_DEBUG keeps the lines on its stderr, still counted', [r.stderr.includes('* Request to https://api.github.com/'), lines().at(-1).requests], [true, 2]);
// DS-1525 AC1: GH_DEBUG's echo of each git command gh runs is kept off the caller's stderr and stdout too.
r = run(['run', 'view', '5', '--repo', 'acme/widgets', '--json', 'jobs'], { STUB_PAGES: '1', STUB_GITECHO: '1' });
t('DS-1525 AC1 the wrapper\'s GH_DEBUG lines, git echoes included, reach neither stderr nor stdout', [r.status, r.stdout, r.stderr],
  [0, 'stub: run view 5 --repo acme/widgets --json jobs\n', 'stub err\n']);
r = run(['run', 'view', '5', '--repo', 'acme/widgets'], { STUB_GITECHO: '1', GH_DEBUG: '1' });
t('DS-1525 AC1 a caller\'s own GH_DEBUG keeps the git echoes', r.stderr.includes('[git remote -v]\n'), true);
t('DS-1525 AC1 a stderr line that only starts like an echo is passed on', debugFilter().push('[gitlab] note\n[git remote -v]\n'), '[gitlab] note\n');
t('DS-1399 AC8 on a terminal only a run view naming no run is left uncounted, as gh prompts for one',
  [['api', 'x', '--paginate'], ['run', 'view', '5'], ['run', 'view', '--job', '77'], ['run', 'view']].map(promptsOnTerminal), [false, false, false, true]);
const at0 = new Date('2026-12-07T10:00:00Z');
t('DS-1399 AC8 the report counts a call\'s requests', reportLines([{ at: at0.toISOString(), api: 'rest', counted: true, requests: 3 }, { at: at0.toISOString(), api: 'rest', counted: true }],
  { from: at0, to: new Date(at0.getTime() + 3600000) }).find((l) => l.startsWith('REST:')), 'REST: 2 calls (4 requests)');

// AC5: no real gh is a loud failure naming gh.
r = run(['pr', 'list'], { PATH: `${SHIM_DIR}:${BASE_PATH}` });
t('AC5 no real gh: exit 127 naming the missing gh', [r.status, /the real gh was not found/.test(r.stderr)], [127, true]);
r = run(['pr', 'list'], { DESK_REAL_GH: join(T, 'nope') });
t('AC5 DESK_REAL_GH not executable: named', [r.status, r.stderr.includes(join(T, 'nope'))], [127, true]);

// AC6: a process desk starts has this release's wrapper first on PATH, the log on or off, since the
// wrapper also drops gh's cached rate-limit answers; off only stops the logging, read after each call.
t('AC6 the wrapper goes first', ghCallPath('/opt/homebrew/bin:/usr/bin'), `${SHIM_DIR}:/opt/homebrew/bin:/usr/bin`);
t('AC6 twice adds it once', ghCallPath(ghCallPath('/usr/bin')), `${SHIM_DIR}:/usr/bin`);
t('AC6 another release\'s wrapper folder gives way to this one', ghCallPath(`/x/releases/abc/bin/gh-shim:/usr/bin:${SHIM_DIR}`), `${SHIM_DIR}:/usr/bin`);
const n = lines().length;
r = run(['pr', 'list'], { DESK_MACHINE: OFF, STUB_EXIT: '2' });
t('AC6 set off while the wrapper is on PATH: gh runs as ever, nothing logged', [r.status, r.stdout, lines().length], [2, 'stub: pr list\n', n]);
const row = behaviourOf('gh-call-log');
t('AC6 the behaviour is a machine row, off unless set on', [row?.where, row?.default], ['machine', 'off']);
t('AC6 the registry still reads', registryProblems(BEHAVIOURS), []);

// A rate-limit refusal gh cached is deleted before the next call that reaches the API, so gh asks
// GitHub again; any other cached answer stays for gh to serve. A fake cache folder, as gh lays it out.
const CACHE = join(T, 'xdg-cache');
const http = (status, headers, body) => `HTTP/2.0 ${status}\r\n${headers.map((h) => `${h}\r\n`).join('')}\r\n${body}`;
const LIMITED = http('403 Forbidden', ['Content-Type: application/json', 'X-Ratelimit-Remaining: 0', 'X-Ratelimit-Reset: 1764900000'],
  '{"message":"API rate limit exceeded for user ID 1."}');
const OK = http('200 OK', ['Content-Type: application/json', 'X-Ratelimit-Remaining: 4999'], '{"id":1}');
const entry = (key, text) => { const f = join(CACHE, 'gh', key.slice(0, 2), key.slice(2, 4), key.slice(4)); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
const limitedAt = entry('ab12cdef01', LIMITED);
const okAt = entry('cd34ef0123', OK);
const before1351 = lines().length;
r = run(['api', 'repos/acme/widgets', '--cache', '1h'], { XDG_CACHE_HOME: CACHE, STUB_ENTRY: limitedAt });
t('AC1 the cached refusal is gone before gh runs, so gh asks GitHub', [r.status, r.stdout.split('\n')[0], existsSync(limitedAt)], [0, 'entry: gone', false]);
t('AC2 an answer GitHub gave normally stays cached for gh to serve', existsSync(okAt), true);
t('AC3 the call\'s line names the path deleted', lines().slice(before1351).map((x) => x.cacheRemoved), [[limitedAt]]);
const again = entry('ab12cdef01', LIMITED);
const before1351off = lines().length;
r = run(['pr', 'list'], { XDG_CACHE_HOME: CACHE, DESK_MACHINE: OFF });
t('AC1 with the call log off, a cached refusal is still deleted, and nothing logged', [r.status, existsSync(again), lines().length], [0, false, before1351off]);
const untouched = entry('ab12cdef01', LIMITED);
run(['version'], { XDG_CACHE_HOME: CACHE });
t('a gh command that makes no API call leaves the cache alone', existsSync(untouched), true);
run(['pr', 'list'], { XDG_CACHE_HOME: CACHE }); // deletes the entry the call above left
run(['pr', 'list'], { XDG_CACHE_HOME: CACHE });
t('a call with nothing to delete logs no cacheRemoved', 'cacheRemoved' in lines().at(-1), false);

const SWEEP = join(T, 'sweep');
const sweepEntry = (key, text, mtime) => { const f = join(SWEEP, key.slice(0, 2), key.slice(2, 4), key.slice(4)); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); if (mtime) utimesSync(f, mtime / 1000, mtime / 1000); return f; };
const fresh = sweepEntry('0011aa', LIMITED);
const runLog = join(SWEEP, 'run-log-1-2.zip');
writeFileSync(runLog, LIMITED);
const now1351 = Date.now();
t('dropRateLimitAnswers deletes a refusal and returns its path, outside the entry layout nothing', [dropRateLimitAnswers(SWEEP, now1351), existsSync(runLog)], [[fresh], true]);
t('dropRateLimitAnswers stamps when its sweep began', readFileSync(join(SWEEP, SWEPT_FILE), 'utf8'), String(now1351));
const old = sweepEntry('0022bb', LIMITED, now1351 - 60000);
const later = sweepEntry('0033cc', LIMITED, now1351 + 1000);
t('dropRateLimitAnswers reads only what was written since the last sweep began', [dropRateLimitAnswers(SWEEP, now1351 + 2000), existsSync(old)], [[later], true]);
t('dropRateLimitAnswers: no cache folder deletes nothing', dropRateLimitAnswers(join(T, 'no-cache')), []);
t('ghCacheDir: XDG_CACHE_HOME, else ~/.cache, as gh finds it; GH_CACHE_DIR is not gh\'s', [ghCacheDir({ GH_CACHE_DIR: '/g', XDG_CACHE_HOME: '/x', HOME: '/h' }), ghCacheDir({ XDG_CACHE_HOME: '/x', HOME: '/h' }), ghCacheDir({ HOME: '/h' })], ['/x/gh', '/x/gh', '/h/.cache/gh']);
t('rateLimitAnswer', [
  LIMITED, OK,
  http('429 Too Many Requests', ['Retry-After: 60'], '{}'),
  http('403 Forbidden', ['X-Ratelimit-Remaining: 4000'], '{"message":"You have exceeded a secondary rate limit."}'),
  http('403 Forbidden', ['Retry-After: 60'], '{}'),
  http('403 Forbidden', ['X-Ratelimit-Remaining: 4000'], '{"message":"Resource not accessible by integration"}'),
  http('200 OK', ['X-Ratelimit-Remaining: 0'], '{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded"}]}'),
  http('200 OK', ['X-Ratelimit-Remaining: 0'], '{"data":{"viewer":{"login":"octo"}}}'),
  http('404 Not Found', ['X-Ratelimit-Remaining: 0'], '{"message":"Not Found"}'),
  '',
].map(rateLimitAnswer), [true, false, true, true, true, false, true, false, false, false]);

// Each `bash -c` below runs with --norc: its stdin is node's socketpair, which bash takes for a remote
// shell and so sources /etc/bashrc and ~/.bashrc, and a macOS runner's ~/.bashrc rewrites PATH.
// AC7: a gh outside desk is untouched: a PATH desk did not set resolves the person's own gh, desk/bin
// holds no gh, and the wrapper lives only in its own folder, committed executable.
const own = spawnSync('/bin/bash', ['--norc', '-c', 'command -v gh'], { encoding: 'utf8', env: { PATH: `${STUB}:${BASE_PATH}` } }).stdout.trim();
t('AC7 a shell desk did not start resolves its own gh', own, join(STUB, 'gh'));
t('AC7 desk/bin itself holds no gh', existsSync(join(ROOT, 'desk', 'bin', 'gh')), false);
const mode = spawnSync('git', ['ls-files', '-s', 'desk/bin/gh-shim/gh'], { cwd: ROOT, encoding: 'utf8' }).stdout;
t('AC7 the wrapper is committed executable', mode.startsWith('100755'), true);

// The worker's env file puts the wrapper back first after a profile reordered PATH.
const envr = spawnSync('/bin/bash', ['--norc', '-c', `. "${join(SHIM_DIR, 'env.sh')}"; printf %s "$PATH"`], { encoding: 'utf8', env: { PATH: `/opt/homebrew/bin:${SHIM_DIR}:/usr/bin:/bin`, DESK_GH_SHIM: SHIM_DIR } });
t('the worker env file puts the wrapper first', envr.stdout.startsWith(`${SHIM_DIR}:/opt/homebrew/bin:`), true);
const envn = spawnSync('/bin/bash', ['--norc', '-c', `. "${join(SHIM_DIR, 'env.sh')}"; printf %s "$PATH"`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
t('the worker env file without DESK_GH_SHIM changes nothing', envn.stdout, '/usr/bin:/bin');

// What a line says.
t('commandOf: porcelain', commandOf(['pr', 'view', '12', '--json', 'x']), 'pr view');
t('commandOf: --repo before the command', commandOf(['-R', 'a/b', 'run', 'rerun', '78']), 'run rerun');
t('commandOf: api with flags first', commandOf(['api', '-H', 'Accept: x', '--paginate', 'repos/a/b/pulls']), 'api repos/a/b/pulls');
t('DS-1383 AC3 commandOf keeps the query string', commandOf(['api', 'repos/a/b/actions/runs?status=queued&per_page=100']), 'api repos/a/b/actions/runs?status=queued&per_page=100');
t('DS-1383 AC4 commandOf redacts each credential parameter, by name or by a token value',
  commandOf(['api', '-X', 'GET', 'repos/a/b/actions/runs?status=completed&access_token=abc123&client_secret=s3&sig=x&assignee=octo&q=ghp_abcdef']),
  'api repos/a/b/actions/runs?status=completed&access_token=<redacted>&client_secret=<redacted>&sig=<redacted>&assignee=octo&q=<redacted>');
t('DS-1383 AC4 commandOf redacts a credential parameter whose name is percent-encoded',
  commandOf(['api', 'repos/a/b/actions/runs?access%5Ftoken=abc123']), 'api repos/a/b/actions/runs?access%5Ftoken=<redacted>');
t('apiOf', ['pr list', 'issue view', 'run view', 'api graphql', 'api user', 'auth token', 'auth status', '--version', 'label list', 'label create', 'release list']
  .map((c) => apiOf(c.split(' '))), ['graphql', 'graphql', 'rest', 'graphql', 'rest', 'none', 'rest', 'none', 'graphql', 'rest', 'rest']);
t('repoOf: --repo=', repoOf(['pr', 'list', '--repo=a/b'], {}, T, () => null), 'a/b');
t('repoOf: GH_REPO', repoOf(['pr', 'list'], { GH_REPO: 'c/d' }, T, () => null), 'c/d');
t('repoOf: the repo the process works in', repoOf(['pr', 'list'], {}, T, () => 'e/f'), 'e/f');
t('callerIn: node script', callerIn('/usr/local/bin/node /h/.claude/desk/releases/x/bin/pass.mjs --json'), 'pass.mjs');
t('callerIn: bash script', callerIn('bash /h/.claude/desk/bin/merge-driver.sh --batch b'), 'merge-driver.sh');
t('callerIn: a script under a folder with a space', callerIn('node /Users/Jane Doe/.claude/desk/bin/pass.mjs'), 'pass.mjs');
t('callerIn: a shell running a command defers', callerIn('/bin/zsh -c eval gh pr view'), null);
t('callerIn: a tool call\'s shell, sourcing its snapshot, defers', callerIn('/bin/zsh -c source /h/.claude/shell-snapshots/snapshot-zsh-1.sh && eval gh pr view'), null);
t('callerIn: a login shell defers', callerIn('-zsh'), null);
t('callerIn: node -e defers', callerIn('node -e console.log(1)'), null);
t('callerIn: a program', callerIn('claude -p hello --model x'), 'claude');
t('callerIn: node running the Claude Code CLI', callerIn('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js -p x'), 'claude');
const table = [{ pid: 50, ppid: 40, args: '/bin/zsh -c gh pr view' }, { pid: 40, ppid: 30, args: 'node /h/bin/pass.mjs' }, { pid: 30, ppid: 1, args: 'launchd' }];
t('callerOf: the nearest ancestor naming a script', callerOf(50, () => table), 'pass.mjs');
t('callerOf: a process table it cannot read', callerOf(50, () => { throw new Error('ps'); }), 'unknown');
t('record: no API call is not counted', record({ args: ['auth', 'token'], exit: 0, caller: 'x', env: { HOME: T } }).counted, false);

// A GraphQL query's reported cost, as the mirror's snapshot asks for it first (rateLimit { cost … }).
const gqlAnswer = 'HTTP/2.0 200 OK\r\nX-Ratelimit-Remaining: 4990\r\n\r\n{"data":{"rateLimit":{"cost":3,"remaining":4990,"resetAt":"2026-12-03T11:00:00Z"},"repository":{}}}';
t('DS-1391 AC10 graphqlCost reads the cost a query reported', [graphqlCost(gqlAnswer), graphqlCost('HTTP/2.0 200 OK\r\n\r\n{"data":{"repository":{}}}')], [3, null]);
const costed = record({ args: ['api', 'graphql', '-i', '-f', 'query=x'], exit: 0, cost: graphqlCost(gqlAnswer), caller: 'mirror.mjs', env: { HOME: T } });
t('DS-1391 AC10 a GraphQL call\'s record carries its cost; a REST one never does', [costed.cost, 'cost' in record({ args: ['api', 'repos/a/b'], exit: 0, cost: 3, caller: 'x', env: { HOME: T } })], [3, false]);
const costRep = reportLines([{ ...costed, at: new Date().toISOString() }, { ...costed, cost: 5 }, { ...costed, caller: 'pass.mjs', cost: undefined }], windowOf('2026-12-02T14'));
t('DS-1391 AC10 the report sums each GraphQL caller\'s reported cost', costRep.filter((l) => /mirror|pass/.test(l)).map((l) => l.trim()).slice(0, 2),
  ['2  mirror.mjs  (query cost 8 over 2 calls)', '1  pass.mjs']);

// AC3, AC9: the report's top 10 callers for an hour, REST and GraphQL apart, then by role and identity.
const RL = join(T, 'report');
mkdirSync(RL);
const hour = windowOf('2026-12-02T14');
const at = (min) => new Date(hour.from.getTime() + min * 60000).toISOString();
const recs = [];
for (let i = 0; i < 12; i++) for (let k = 0; k <= i; k++) recs.push({ at: at(k % 60), caller: `c${i}.mjs`, role: i < 6 ? 'worker' : 'background', identity: 'login octo', api: 'rest', counted: true });
recs.push({ at: at(5), caller: 'c11.mjs', role: 'background', identity: 'login octo', api: 'rest', counted: false, status: 304 });
recs.push({ at: at(7), caller: 'review-post.mjs', role: 'worker', identity: 'app installation', api: 'graphql', counted: true });
recs.push({ at: at(-5), caller: 'before.mjs', api: 'rest', counted: true });
recs.push({ at: at(61), caller: 'after.mjs', api: 'rest', counted: true });
recs.push({ at: at(9), caller: 'x', api: 'none', counted: false });
const byDay = new Map();
for (const x of recs) { const k = localDay(new Date(x.at)); byDay.set(k, `${byDay.get(k) ?? ''}${JSON.stringify(x)}\n`); }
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
const roleAt = rep.indexOf('By role:');
const idAt = rep.indexOf('By token identity:');
t('AC9 calls by role, REST and GraphQL', rep.slice(roleAt + 1, roleAt + 3).map((l) => l.trim()), ['58  background  (58 REST, 0 GraphQL)', '22  worker  (21 REST, 1 GraphQL)']);
t('AC9 calls by token identity', rep.slice(idAt + 1, idAt + 3).map((l) => l.trim()), ['79  login octo  (79 REST, 0 GraphQL)', '1  app installation  (0 REST, 1 GraphQL)']);
const heldRec = (api, min) => ({ at: at(min), caller: 'c11.mjs', role: 'background', identity: 'login octo', api, exit: 75, held: 'budget', counted: false });
const hr = reportLines([...got, heldRec('rest', 3), heldRec('graphql', 4), heldRec('graphql', 6)], hour);
const hRest = hr.findIndex((l) => l.startsWith('REST:'));
t('DS-1246 a read held for the budget is not a call, not a 304, and is named apart',
  [hr[hRest], hr[hRest + 1].trim(), hr[hr.findIndex((l) => l.startsWith('GraphQL:'))], hr[hr.indexOf('By role:') + 1].trim(), hr[hr.indexOf('By token identity:') + 1].trim()],
  ['REST: 79 calls, 1 answered 304 and not counted; 1 more read held for an empty budget and not sent', '13  c11.mjs  (1 not counted)',
    'GraphQL: 1 call; 2 more reads held for an empty budget and not sent', '58  background  (58 REST, 0 GraphQL)', '79  login octo  (79 REST, 0 GraphQL)']);
t('AC3 windowOf refuses an hour it cannot read', (() => { try { windowOf('14:00'); return 'read'; } catch { return 'refused'; } })(), 'refused');
const cli = spawnSync(process.execPath, [DESK_GH, 'calls', '--hour', '2026-12-02T14'], { encoding: 'utf8', env: { ...process.env, DESK_GH_LOG_DIR: RL } });
t('AC3 desk-gh calls prints the report', [cli.status, cli.stdout.includes('REST: 79 calls'), cli.stdout.includes('GraphQL: 1 call'), cli.stdout.includes('By role:')], [0, true, true, true]);
t('AC3 desk-gh calls refuses a bad flag', spawnSync(process.execPath, [DESK_GH, 'calls', '--bogus'], { encoding: 'utf8' }).status, 2);
t('shimmedPath keeps other entries in order', shimmedPath('/a:/b/gh-shim:/c', false), '/a:/c');

// DS-1393 AC5: GraphQL points per hour, by token type and by caller, over a window of three token types.
const two = windowOf('2026-12-02T14', new Date(), 2);
t('DS-1393 AC5 windowOf: N clock hours from the one named', two.to.getTime() - two.from.getTime(), 2 * 3600000);
const atP = (min) => new Date(two.from.getTime() + min * 60000).toISOString();
const gq = (min, caller, token, more = {}) => ({ at: atP(min), caller, role: 'worker', identity: 'x', token, api: 'graphql', counted: true, ...more });
const pts = [gq(1, 'pass.mjs', 'keyring OAuth (gho_)'), gq(2, 'pass.mjs', 'keyring OAuth (gho_)'), gq(3, 'mirror.mjs', 'App installation (ghs_)', { cost: 3 }),
  gq(4, 'claude', 'fine-grained PAT (github_pat_)'), gq(61, 'claude', 'fine-grained PAT (github_pat_)'),
  gq(62, 'pass.mjs', 'keyring OAuth (gho_)', { counted: false, status: 304 }), gq(63, 'pass.mjs', 'keyring OAuth (gho_)', { held: 'budget', counted: false }),
  { at: atP(64), caller: 'old.mjs', identity: 'app installation', api: 'graphql', counted: true },
  { at: atP(5), caller: 'rest.mjs', identity: 'x', token: 'keyring OAuth (gho_)', api: 'rest', counted: true }];
const pr = reportLines(pts, { ...two });
const pAt = pr.findIndex((l) => l.startsWith('GraphQL points by hour'));
t('DS-1393 AC5 GraphQL points by hour, token type and caller: a reported cost where recorded, else one point; 304s and held reads left out', [pr[pAt], ...pr.slice(pAt + 1)], [
  'GraphQL points by hour (an estimate: a query\'s reported cost where its record has one, else one point for each GraphQL call counted):',
  `  ${localDay(two.from)} 14:00  6 points`,
  '    by token type: 3 App installation (ghs_), 2 keyring OAuth (gho_), 1 fine-grained PAT (github_pat_)',
  '    by caller: 3 mirror.mjs, 2 pass.mjs, 1 claude',
  '    by repo: 6 no repo',
  `  ${localDay(two.from)} 15:00  2 points`,
  '    by token type: 1 App installation (ghs_), 1 fine-grained PAT (github_pat_)',
  '    by caller: 1 claude, 1 old.mjs',
  '    by repo: 2 no repo',
]);
t('DS-1393 AC5 no GraphQL call, no points section', reportLines(pts.filter((x) => x.api === 'rest'), { ...two }).some((l) => l.startsWith('GraphQL points')), false);

// DS-1487 AC3: GraphQL points per repo per hour, so the most expensive repo is named first; AC1: how often
// the mirror read each repo.
const mq = (min, repo, cost, more = {}) => gq(min, 'mirror.mjs', 'App installation (ghs_)', { role: 'mirror', repo, cost, ...more });
const mirrorRecs = [
  // acme/widgets: a read every 5 minutes, each a snapshot page and a read of its changed PRs seconds apart.
  ...[0, 5, 10, 15].flatMap((m) => [mq(m, 'acme/widgets', 40), mq(m + 0.2, 'acme/widgets', 4)]),
  // globex/api: a read every 30 minutes.
  mq(1, 'globex/api', 1), mq(31, 'globex/api', 1),
  // one read a worker made of acme/widgets is not the mirror's.
  gq(2, 'pass.mjs', 'keyring OAuth (gho_)', { repo: 'acme/widgets' }),
  mq(20, 'acme/widgets', 9, { counted: false, status: 304 }),
];
const mr = reportLines(mirrorRecs, { ...two });
const mrAt = mr.findIndex((l) => l.startsWith('Mirror reads by repo'));
t('DS-1487 AC1 the report shows how often the mirror read each repo, and what it cost, most points first', mr.slice(mrAt, mrAt + 3), [
  'Mirror reads by repo (GraphQL calls by the mirror within 30s of each other are one read):',
  '  acme/widgets  4 reads, about every 5 min, 176 points',
  '  globex/api  2 reads, about every 30 min, 2 points',
]);
const mpAt = mr.findIndex((l) => l.startsWith('GraphQL points by hour'));
t('DS-1487 AC3 GraphQL points by hour name each repo, most expensive first', mr.slice(mpAt + 1).filter((l) => l.includes('by repo:')), [
  '    by repo: 177 acme/widgets, 2 globex/api',
]);
t('DS-1487 AC1 no mirror call, no cadence section', pr.some((l) => l.startsWith('Mirror reads by repo')), false);

// DS-1393 AC6: each refusal budget.log probed, the counter that refused it beside the token's own.
const RB = join(T, 'refusal-mirror');
mkdirSync(RB);
const probeLine = (min, p) => `${atP(min)} login octo: refusal probe ${JSON.stringify(p)}`;
const P1 = { cmd: 'pr view', caller: 'pass.mjs', stderr: 'GraphQL: API rate limit already exceeded for user ID 1.',
  graphql: { status: 200, headers: { 'x-ratelimit-resource': 'graphql', 'x-ratelimit-used': '5000', 'x-ratelimit-reset': '1764903900' } },
  rate_limit: { status: 200, headers: { 'x-ratelimit-resource': 'core', 'x-ratelimit-used': '3', 'x-ratelimit-reset': '1764903480' }, resources: { graphql: { used: 0, remaining: 5000, reset: 1764903480 } } } };
writeFileSync(join(RB, 'budget.log'), [`${atP(2)} login octo: no GitHub budget figure (x), so calls go out as before`, probeLine(3, P1),
  probeLine(130, P1), probeLine(70, { cmd: 'pr list', graphql: { error: 'no answer in 5s' }, rate_limit: { error: 'gh exited 1: x' } })].join('\n'));
const rf = refusalsIn(RB, two.from, two.to);
t('DS-1393 AC6 refusalsIn: the window\'s probes, oldest first, other lines left', rf.map((x) => [x.identity, x.cmd]), [['login octo', 'pr view'], ['login octo', 'pr list']]);
const clk = (s) => { const d = new Date(s * 1000), p = (x) => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const rfl = refusalLines(rf);
t('DS-1393 AC6 each refusal names the counter that refused it and its reset, beside the token\'s own counter\'s reset', rfl.slice(1).map((l) => l.replace(/^ {2}\d\d:\d\d:\d\d {2}/, '  T  ')), [
  'Rate-limit refusals probed (budget.log, at most one probe a minute per token): 2',
  '  T  login octo, pr view by pass.mjs: GraphQL: API rate limit already exceeded for user ID 1.',
  `    refused by the graphql counter: used 5,000, resets ${clk(1764903900)}; the token's own graphql counter (rate_limit): used 0, resets ${clk(1764903480)}`,
  '  T  login octo, pr list',
  '    the GraphQL probe failed: no answer in 5s; the rate_limit probe failed: gh exited 1: x',
]);
t('DS-1393 AC6 no probe, no section', refusalLines([]), []);
// A REST call is refused by its own bucket, as rate_limit reads it, not by the GraphQL probe's counter; a
// secondary limit is no counter at all.
const rateLimitRead = { status: 200, headers: P1.rate_limit.headers, resources: { graphql: { used: 0, reset: 1764903480 }, core: { used: 5000, reset: 1764903600 } } };
const restRef = { at: 0, identity: 'login octo', cmd: 'api repos/a/b', bucket: 'core', stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)', graphql: P1.graphql, rate_limit: rateLimitRead };
const secRef = { ...restRef, cmd: 'pr view', bucket: 'graphql', stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)' };
t('DS-1393 AC6 a REST refusal names the core counter; a secondary limit names none',
  refusalLines([restRef, secRef, { ...restRef, rate_limit: { error: 'gh exited 1: x' } }]).filter((l) => l.startsWith('    ')), [
    `    refused by the core counter (rate_limit): used 5,000, resets ${clk(1764903600)}`,
    `    a secondary rate limit, which no counter shows; the token's own graphql counter (rate_limit): used 0, resets ${clk(1764903480)}`,
    '    the rate_limit probe failed: gh exited 1: x',
  ]);
const cli2 = spawnSync(process.execPath, [DESK_GH, 'calls', '--hour', '2026-12-02T14', '--hours', '2'], { encoding: 'utf8', env: { ...process.env, DESK_GH_LOG_DIR: RL, DESK_MIRROR_DIR: RB } });
t('DS-1393 desk-gh calls --hours: points by hour and the refusals probed', [cli2.status, cli2.stdout.includes('GraphQL points by hour'), cli2.stdout.includes('Rate-limit refusals probed (budget.log, at most one probe a minute per token): 2')], [0, true, true]);

// DS-1393 AC4: install.sh writes each Claude login profile's env so gh resolves to the wrapper ahead of
// Homebrew's gh; a CLAUDE_ENV_FILE of the person's own is kept. Scratch profile only.
const LOGIN = join(T, 'home', '.claude-logins', 'login-1');
mkdirSync(LOGIN, { recursive: true });
const LOGIN_SETTINGS = join(LOGIN, 'settings.json');
writeFileSync(LOGIN_SETTINGS, '{"model":"opus","env":{"FOO":"1"}}\n');
const shimEnv = (mode, file) => spawnSync('/bin/bash', ['--norc', '-c',
  'eval "$(sed -n \'/^DESK_WRITE_JSON_PY="$(cat <<.PY.$/,/^)"$/p\' "$1")"; export DESK_WRITE_JSON_PY; eval "$(sed -n \'/^gh_shim_env() {$/,/^}$/p\' "$1")"; gh_shim_env "$2" "$3" "$4"',
  'gh-shim-env', join(ROOT, 'install.sh'), mode, file, SHIM_DIR], { encoding: 'utf8' }).status;
t('DS-1393 AC4 a login profile without the wrapper: check 1, apply 0, then check 0', [shimEnv('check', LOGIN_SETTINGS), shimEnv('apply', LOGIN_SETTINGS), shimEnv('check', LOGIN_SETTINGS)], [1, 0, 0]);
const profileEnv = JSON.parse(readFileSync(LOGIN_SETTINGS, 'utf8')).env;
t('DS-1393 AC4 the profile\'s env names the wrapper\'s env file and folder, its own settings kept', profileEnv, { FOO: '1', CLAUDE_ENV_FILE: join(SHIM_DIR, 'env.sh'), DESK_GH_SHIM: SHIM_DIR });
const HOMEBREW = join(T, 'opt-homebrew-bin');
mkdirSync(HOMEBREW);
symlinkSync(join(STUB, 'gh'), join(HOMEBREW, 'gh'));
const resolvedGh = spawnSync('/bin/bash', ['--norc', '-c', '. "$CLAUDE_ENV_FILE"; command -v gh'], { encoding: 'utf8', env: { PATH: `${HOMEBREW}:/usr/bin:/bin`, ...profileEnv } }).stdout.trim();
t('DS-1393 AC4 a session shell of that profile resolves gh to the wrapper ahead of Homebrew\'s', resolvedGh, join(SHIM_DIR, 'gh'));
const OWN = join(T, 'own-settings.json');
writeFileSync(OWN, '{"env":{"CLAUDE_ENV_FILE":"/h/mine.sh"}}\n');
t('DS-1393 AC4 a CLAUDE_ENV_FILE of the person\'s own is kept', [shimEnv('apply', OWN), readFileSync(OWN, 'utf8')], [3, '{"env":{"CLAUDE_ENV_FILE":"/h/mine.sh"}}\n']);

// DS-1490: a worker's PR comment, issue comment and review body go out with the worker marker as their
// first line, however the body is given, so a reader of the PR can tell a worker's words from the
// person's under one login (undraft.mjs redraftAsk). Every other call is sent as given.
const MARK = '<!-- desk-worker -->';
const TMP = join(T, 'post-tmp');
mkdirSync(TMP);
const post = (args, env = {}, input = undefined) => spawnSync(process.execPath, [PARENT, SHIM, ...args], { encoding: 'utf8', cwd: T, input,
  env: { HOME: T, PATH: `${SHIM_DIR}:${STUB}:${BASE_PATH}`, DESK_GH_LOG_DIR: LOG, GH_CONFIG_DIR: GH_CONFIG, TMPDIR: TMP, DESK_GH_ROLE: 'worker', STUB_BODY: '1', ...env } });
const REPLY = 'Fixed desk/bin/queue.mjs:509 in abc1234.';
t('DS-1490 a worker\'s comment is sent marked as a worker\'s', post(['pr', 'comment', '7', '--repo', 'acme/widgets', '--body', REPLY]).stdout, `stub: pr comment 7 --repo acme/widgets --body ${MARK}\n${REPLY}\n`);
t('DS-1490 in every form gh takes a body in', [['pr', 'comment', '7', `--body=${REPLY}`], ['issue', 'comment', '7', '-b', REPLY], ['pr', 'review', '7', `-cb${REPLY}`], ['pr', '-R', 'acme/widgets', 'review', '7', '-cb', REPLY], ['pr', 'comment', '7', `-b=${REPLY}`]]
  .map((a) => post(a).stdout.includes(`${MARK}\n${REPLY}\n`)), [true, true, true, true, true]);
t('DS-1490 the flag keeps its form', post(['pr', 'review', '7', `-cb${REPLY}`]).stdout, `stub: pr review 7 -cb${MARK}\n${REPLY}\n`);
const BODY_FILE = join(T, 'reply.md');
writeFileSync(BODY_FILE, `${REPLY}\n`);
r = post(['pr', 'comment', '7', '--body-file', BODY_FILE]);
t('DS-1490 a body file is sent as a marked copy', [r.status, r.stdout.startsWith(`file: ${MARK}\n${REPLY}\nstub: pr comment 7 --body-file ${TMP}/`)], [0, true]);
t('DS-1490 the worker\'s own file is unchanged and the copy is removed', [readFileSync(BODY_FILE, 'utf8'), readdirSync(TMP)], [`${REPLY}\n`, []]);
r = post(['pr', 'comment', '7', '--body-file', '-'], {}, REPLY);
t('DS-1490 a body on stdin is sent as a marked file', [r.stdout.startsWith(`file: ${MARK}\n${REPLY}\nstub: pr comment 7 --body-file ${TMP}/`), readdirSync(TMP)], [true, []]);
const REPORT = join(T, 'report.md');
writeFileSync(REPORT, '<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 -->\nclean\n');
t('DS-1490 a body that opens with a desk marker is sent as given (a desk-review report keeps its first line)',
  [post(['pr', 'review', '7', '--comment', '--body-file', REPORT]).stdout, post(['pr', 'comment', '7', '--body', `${MARK}\nagain`]).stdout, post(['pr', 'review', '7', '--comment', '--body', '<!-- pullbot:local -->\nclean']).stdout],
  [`file: <!-- desk-review:local -->\n<!-- desk-review:verdict v=1 -->\nclean\nstub: pr review 7 --comment --body-file ${REPORT}\n`, `stub: pr comment 7 --body ${MARK}\nagain\n`, 'stub: pr review 7 --comment --body <!-- pullbot:local -->\nclean\n']);
t('DS-1490 the person\'s own post, and a background process\'s, is sent as given', [{ DESK_GH_ROLE: '' }, { DESK_GH_ROLE: 'background' }].map((env) => post(['pr', 'comment', '7', '--body', REPLY], env).stdout),
  [`stub: pr comment 7 --body ${REPLY}\n`, `stub: pr comment 7 --body ${REPLY}\n`]);
t('DS-1490 a worker\'s other calls are sent as given (a PR body is no post in the conversation)', [['pr', 'edit', '7', '--body', REPLY], ['pr', 'view', '7', '--json', 'body'], ['pr', 'comment', '7', '--body', ''], ['pr', 'comment', '7', '--body-file', join(T, 'no-such.md')]]
  .map((a) => post(a, { STUB_BODY: '' }).stdout), [`stub: pr edit 7 --body ${REPLY}\n`, 'stub: pr view 7 --json body\n', 'stub: pr comment 7 --body \n', `stub: pr comment 7 --body-file ${join(T, 'no-such.md')}\n`]);
r = post(['pr', 'comment', '7', '--body-file', BODY_FILE], { TMPDIR: join(T, 'no-such-folder') });
t('DS-1490 a body that cannot be marked is not posted at all', [r.status, r.stdout, /not sent: its body could not be marked as a worker's/.test(r.stderr)], [1, '', true]);
// Since when this machine's workers post marked: kept by the first pass to ask that is no dry run.
const sinceEnv = { DESK_GH_LOG_DIR: join(T, 'since', 'machine', 'gh-calls') };
const first = new Date('2026-12-08T09:00:00Z');
t('DS-1490 no time is kept until a pass keeps one, and a dry run keeps none', [workerPostsMarkedSince({ env: sinceEnv }), existsSync(join(T, 'since'))], [null, false]);
t('DS-1490 the first pass keeps its own time, beside the call log', [workerPostsMarkedSince({ create: true, env: sinceEnv, now: first }), readdirSync(join(T, 'since', 'machine'))], [first.toISOString(), ['worker-posts-marked-since']]);
t('DS-1490 and every later one reads that time', [workerPostsMarkedSince({ create: true, env: sinceEnv, now: new Date('2026-12-09T09:00:00Z') }), workerPostsMarkedSince({ env: sinceEnv })], [first.toISOString(), first.toISOString()]);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
