// suite: gh-budget (the machine's GitHub budget figure, from the mirror's and the gh wrapper's answers, and its report)
// layer: L2
// covers: desk/bin/gh-budget.mjs
// The mirror's cycle and the gh wrapper against stub gh answers with scripted rate-limit headers, a stub
// gh answering /rate_limit, and a fake clock. Scratch directory only: nothing touches GitHub or your
// real ~/.claude.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('gh-budget-');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const B = await import('../desk/bin/gh-budget.mjs');
const M = await import('../desk/bin/mirror/mirror.mjs');
const S = await import('../desk/bin/mirror/store.mjs');
const { SHIM_DIR, bucketOf } = await import('../desk/bin/gh-calls.mjs');
const { splitHttp } = await import('../desk/bin/gh-calls.mjs');
const { tryLock, unlock } = await import('../desk/bin/dir-lock.mjs');
// An answer's text as a reading, as the mirror and the wrapper read it.
const readingIn = (text, opts) => { const { status, head, body } = splitHttp(text); return B.readingOf(head, { status, body, ...opts }); };

const T0 = Date.parse('2026-12-03T10:00:00Z');
const R1 = T0 / 1000 + 3600, R2 = T0 / 1000 + 1800;
const iso = (ms) => new Date(ms).toISOString();
const ID = 'login octo';
// An answer as `gh api -i` prints it.
const answer = (status, { resource = 'graphql', limit = 5000, remaining = 4000, reset = R1, id = 'ABCD:1234', extra = [] } = {}, body = {}) => ({
  status: status === 200 || status === 304 ? 0 : 1, stderr: '',
  stdout: `${[`HTTP/2.0 ${status} X`, `X-Github-Request-Id: ${id}`, `X-Ratelimit-Limit: ${limit}`, `X-Ratelimit-Remaining: ${remaining}`, `X-Ratelimit-Used: ${limit - remaining}`,
    `X-Ratelimit-Reset: ${reset}`, `X-Ratelimit-Resource: ${resource}`, ...extra].join('\r\n')}\r\n\r\n${JSON.stringify(body)}`,
});
const emptyPage = { data: { rateLimit: { cost: 1 }, repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } };
// A stub GitHub for one mirror cycle: the list read answered 304, the snapshot from `graphql`.
const github = (graphql = () => answer(200, {}, emptyPage)) => (args) => (/\/pulls\?/.test(args[2] ?? '')
  ? answer(304, { resource: 'core', remaining: 4500, reset: R1 }) : graphql(args));
const REPO = { slug: 'acme__widgets', ghRepo: 'acme/widgets' };
const cycleAt = (root, now, run) => M.cycle({ repos: [REPO], root, now, run, log: () => {}, rand: () => 0.5, startedAt: iso(T0), identity: ID });
const daemonAt = (root, now) => S.writeMirror({ pid: process.pid, started_at: iso(T0), cycle_at: iso(now), on: true }, root);
const logText = (root) => { try { return readFileSync(B.budgetLog(root), 'utf8'); } catch { return ''; } };

// A stub gh answering /rate_limit, each call noted in `calls`.
const STUB = join(T, 'stub');
mkdirSync(STUB);
const rateLimitGh = (core, graphql) => {
  const f = join(STUB, `gh-${core}-${graphql}`);
  writeFileSync(f, `#!/bin/sh
echo "$*" >> "${join(T, 'rate-calls')}"
echo '{"resources":{"core":{"limit":5000,"used":${5000 - core},"remaining":${core},"reset":${R1}},"graphql":{"limit":5000,"used":${5000 - graphql},"remaining":${graphql},"reset":${R1}}}}'
`);
  chmodSync(f, 0o755);
  return f;
};
const rateCalls = () => { try { return readFileSync(join(T, 'rate-calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };

// ---- AC1: the mirror's own answers are the figure; nothing is asked of GitHub ------------------------
{
  const root = join(T, 'ac1');
  cycleAt(root, T0, github());
  daemonAt(root, T0);
  const b = B.readBudget(root)[ID];
  t('AC1 the mirror keeps core and GraphQL from its own answers, under its token identity', [b.core.readings[0].remaining, b.core.readings[0].source, b.graphql.readings[0].remaining, b.graphql.readings[0].request_id],
    [4500, 'mirror', 4000, 'ABCD:1234']);
  const gh = rateLimitGh(1, 1);
  const got = await B.ensure({ identity: ID, resource: 'graphql', root, now: () => T0 + 59 * 1000, gh });
  const core = await B.ensure({ identity: ID, resource: 'core', root, now: () => T0 + 59 * 1000, gh });
  t('AC1 within 60s the figure is the answer\'s, remaining, limit and reset', [got.fresh, got.figure.remaining, got.figure.limit, got.figure.reset, core.figure.remaining], [true, 4000, 5000, R1, 4500]);
  t('AC1 and no rate-limit read is sent', rateCalls().length, 0);
  // A reading seen earlier never replaces one seen later for the same reset, whichever is written last.
  B.record(ID, { readings: [{ resource: 'core', limit: 5000, remaining: 4400, used: 600, reset: R1, at: iso(T0 + 30000), source: 'wrapper' }], root, now: T0 + 30000 });
  B.record(ID, { readings: [{ resource: 'core', limit: 5000, remaining: 4500, used: 500, reset: R1, at: iso(T0 + 10000), source: 'mirror' }], root, now: T0 + 31000 });
  const c = B.figure(B.readBudget(root)[ID].core, T0 + 31000);
  t('AC1 the reading seen later for a reset is kept over one written after it', [c.remaining, c.readings[0].source, c.at], [4400, 'wrapper', iso(T0 + 30000)]);
}

// ---- AC2: past 60s with no mirror call, one rate-limit read refreshes it -----------------------------
{
  const root = join(T, 'ac2');
  cycleAt(root, T0, github());
  daemonAt(root, T0 + 61 * 1000);
  const gh = rateLimitGh(4200, 3900);
  const got = await B.ensure({ identity: ID, resource: 'graphql', root, now: () => T0 + 61 * 1000, gh });
  t('AC2 one rate-limit read refreshes a figure past 60s', [rateCalls(), got.fresh, got.figure.remaining, got.figure.readings[0].source], [['api rate_limit'], true, 3900, 'rate_limit']);
  await B.ensure({ identity: ID, resource: 'core', root, now: () => T0 + 62 * 1000, gh });
  t('AC2 that one read refreshed every bucket, so the next need sends none', rateCalls().length, 1);

  // The gh wrapper's check hands the refresh to a background process, one in any 10 seconds.
  const bg = join(T, 'ac2-background');
  cycleAt(bg, T0, github());
  daemonAt(bg, T0 + 61 * 1000);
  const started = [], before = rateCalls().length;
  const background = (res) => started.push(res);
  const a = await B.ensure({ identity: ID, resource: 'core', root: bg, now: () => T0 + 61 * 1000, gh, background });
  await B.ensure({ identity: ID, resource: 'graphql', root: bg, now: () => T0 + 65 * 1000, gh, background });
  await B.ensure({ identity: ID, resource: 'core', root: bg, now: () => T0 + 72 * 1000, gh, background });
  t('AC2 the wrapper\'s check returns the figure at once, one background refresh in 10s',
    [a.figure.remaining, a.fresh, rateCalls().length - before, started], [4500, false, 0, ['core', 'core']]);
  const cliGh = join(STUB, 'gh-cli');
  writeFileSync(cliGh, '#!/bin/sh\necho \'{"resources":{"core":{"limit":5000,"used":1,"remaining":4999,"reset":4102444800}}}\'\n');
  chmodSync(cliGh, 0o755);
  const cliRoot = join(T, 'ac2-cli');
  daemonAt(cliRoot, Date.now());
  const cli = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'gh-budget.mjs'), 'refresh', 'core'], { encoding: 'utf8',
    env: { ...process.env, DESK_MIRROR_DIR: cliRoot, DESK_REAL_GH: cliGh, DESK_GH_IDENTITY: ID } });
  const fromCli = B.readBudget(cliRoot)[ID]?.core?.readings?.[0];
  t('AC2 `gh-budget.mjs refresh <resource>` is that background refresh', [cli.status, fromCli?.remaining, fromCli?.source], [0, 4999, 'rate_limit']);
  t('AC2 the bucket for the call is chosen from the command', [bucketOf(['pr', 'view', '1']), bucketOf(['api', 'repos/a/b/pulls']), bucketOf(['api', 'search/issues', '-f', 'q=x']), bucketOf(['config', 'get', 'x'])], ['graphql', 'core', 'search', null]);
}

// ---- AC4: no figure: the call goes as today, the missing figure logged at most once a minute ----------
{
  const root = join(T, 'ac4');
  const gh = rateLimitGh(2, 2);
  const before = rateCalls().length;
  const a = await B.ensure({ identity: ID, resource: 'core', root, now: () => T0, gh });
  await B.ensure({ identity: ID, resource: 'graphql', root, now: () => T0 + 30 * 1000, gh });
  const once = logText(root).split('\n').filter((l) => l.includes('no GitHub budget figure'));
  t('AC4 with no mirror daemon there is no figure, and no rate-limit read', [a.figure, a.why, rateCalls().length - before], [null, 'no mirror daemon is running', 0]);
  t('AC4 the missing figure is logged once within the minute', once.length, 1);
  await B.ensure({ identity: ID, resource: 'core', root, now: () => T0 + 61 * 1000, gh });
  t('AC4 and again once the minute has passed', logText(root).split('\n').filter((l) => l.includes('no GitHub budget figure')).length, 2);
  const logging = join(root, 'budget-missing.lock');
  tryLock(logging);
  t('AC4 while another process is logging the missing figure, this one logs nothing', B.noteMissing(ID, 'test', { root, now: T0 + 200 * 1000 }), false);
  unlock(logging);
  t('AC4 and logs once it is done', B.noteMissing(ID, 'test', { root, now: T0 + 200 * 1000 }), true);
  writeFileSync(B.budgetLog(root), 'x'.repeat(1024 * 1024 + 1));
  const moving = join(root, 'budget-log.lock');
  tryLock(moving);
  B.logLine('while another moves it', { root, now: T0 });
  unlock(moving);
  t('AC4 while another process holds the log\'s move, a full log is left to it and the line still lands',
    [existsSync(`${B.budgetLog(root)}.1`), logText(root).trim().endsWith('while another moves it')], [false, true]);
  writeFileSync(B.budgetLog(root), 'x'.repeat(1024 * 1024 + 1));
  B.logLine('after the move', { root, now: T0 });
  t('AC4 a full budget log moves whole to budget.log.1, and the next line starts a new one',
    [readFileSync(`${B.budgetLog(root)}.1`, 'utf8').length, logText(root).trim().endsWith('after the move'), logText(root).length < 100], [1024 * 1024 + 1, true, true]);

  // Through the wrapper: the call's output and exit code are gh's, and the missing figure is logged.
  const TOOLS = join(T, 'tools');
  mkdirSync(TOOLS, { recursive: true });
  for (const tool of ['node', 'dirname', 'git', 'ps']) {
    const at = tool === 'node' ? process.execPath : spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (at && !existsSync(join(TOOLS, tool))) symlinkSync(at, join(TOOLS, tool));
  }
  const WSTUB = join(T, 'wstub');
  mkdirSync(WSTUB);
  writeFileSync(join(WSTUB, 'gh'), `#!/bin/sh
if [ "$1" = api ] && [ "$2" = -i ]; then printf "$STUB_ANSWER"; exit \${STUB_EXIT:-0}; fi
echo "stub: $*"; exit 3
`);
  chmodSync(join(WSTUB, 'gh'), 0o755);
  writeFileSync(join(T, 'machine-on.md'), '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `gh-call-log` | `on` | test |\n');
  const wroot = join(T, 'ac4-wrapper');
  const run = (args, env = {}) => spawnSync('/bin/bash', [join(SHIM_DIR, 'gh'), ...args], { encoding: 'utf8', cwd: T,
    env: { HOME: T, PATH: `${SHIM_DIR}:${WSTUB}:${TOOLS}`, DESK_GH_LOG_DIR: join(T, 'calls'), DESK_MACHINE: join(T, 'machine-on.md'), DESK_MIRROR_DIR: wroot, DESK_GH_IDENTITY: ID, ...env } });
  const r = run(['pr', 'view', '12', '--repo', 'acme/widgets']);
  t('AC4 through the wrapper the call is sent as today', [r.status, r.stdout], [3, 'stub: pr view 12 --repo acme/widgets\n']);
  t('AC4 and the missing figure is logged', logText(wroot).includes(`${ID}: no GitHub budget figure (no mirror daemon is running)`), true);
  run(['pr', 'view', '13']);
  t('AC4 a second call in the minute logs nothing more', logText(wroot).split('\n').filter((l) => l.includes('no GitHub budget figure')).length, 1);

  // AC5 through the wrapper: a `gh api -i` answer refused as rate limited.
  const refusedAnswer = 'HTTP/2.0 403 Forbidden\\r\\nX-Github-Request-Id: WRAP:99\\r\\nX-Ratelimit-Limit: 5000\\r\\nX-Ratelimit-Remaining: 0\\r\\nX-Ratelimit-Reset: 4102444800\\r\\nX-Ratelimit-Resource: core\\r\\n\\r\\n{\\"message\\":\\"API rate limit exceeded for user ID 1.\\"}';
  const w = run(['api', '-i', 'repos/acme/widgets/pulls'], { STUB_ANSWER: refusedAnswer, STUB_EXIT: '1' });
  const wr = B.readBudget(wroot)[ID]?.core?.readings?.[0];
  t('AC5 the wrapper passes the refused answer through untouched', [w.status, w.stdout.startsWith('HTTP/2.0 403')], [1, true]);
  t('AC5 the wrapper records the refusal: the bucket reads empty until its reset', [wr?.remaining, wr?.refused, wr?.reset, wr?.source, wr?.request_id], [0, true, 4102444800, 'wrapper', 'WRAP:99']);
  t('AC5 the wrapper logs the refused answer\'s headers and request id', /refused as rate limited \(HTTP 403, by the wrapper\): x-ratelimit-limit: 5000, x-ratelimit-remaining: 0, x-ratelimit-reset: 4102444800, x-ratelimit-resource: core; request id WRAP:99/.test(logText(wroot)), true);
}

// ---- AC5: a refused answer empties its bucket until its own reset, whatever /rate_limit says -------
{
  const root = join(T, 'ac5');
  let logs = [];
  const refused = () => answer(200, { remaining: 0, reset: R2, id: 'DEAD:BEEF' }, { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] });
  M.cycle({ repos: [REPO], root, now: T0, run: github(refused), log: (l) => logs.push(l), rand: () => 0.5, startedAt: iso(T0), identity: ID });
  t('AC5 the mirror logs the refused answer\'s rate-limit headers and request id',
    logs.some((l) => /a graphql call was refused as rate limited \(HTTP 200, by the mirror\): x-ratelimit-limit: 5000, x-ratelimit-remaining: 0, x-ratelimit-used: 5000, x-ratelimit-reset: \d+, x-ratelimit-resource: graphql; request id DEAD:BEEF/.test(l)), true);
  t('AC5 and the budget log holds the same line', logText(root).includes('request id DEAD:BEEF'), true);
  // A later /rate_limit read for the same reset says 4,781 left: the bucket still reads empty.
  B.record(ID, { readings: [{ resource: 'graphql', limit: 5000, remaining: 4781, used: 219, reset: R2, at: iso(T0 + 120000), source: 'rate_limit' }], root, now: T0 + 120000 });
  let f = B.figure(B.readBudget(root)[ID].graphql, T0 + 120000);
  t('AC5 a later rate-limit read does not refill a refused bucket before its reset', [f.remaining, f.reset, f.readings.length], [0, R2, 1]);
  t('AC5 but dates the refusal as checked then, so the figure is fresh and not read again', [f.at, f.age_s, f.readings[0].refused, f.readings[0].source], [iso(T0 + 120000), 0, true, 'mirror']);
  B.record(ID, { readings: [{ resource: 'graphql', limit: 5000, remaining: 4990, used: 10, reset: R2 + 3600, at: iso(R2 * 1000 + 1000), source: 'rate_limit' }], root, now: R2 * 1000 + 1000 });
  f = B.figure(B.readBudget(root)[ID].graphql, R2 * 1000 + 1000);
  t('AC5 once that reset has passed, the next reading is the figure', [f.remaining, f.readings.length], [4990, 1]);
  // A secondary limit says nothing of the bucket: it is logged, not zeroed.
  const sec = readingIn(answer(403, { remaining: 3000, extra: ['Retry-After: 60'] }, { message: 'You have exceeded a secondary rate limit' }).stdout, { source: 'wrapper', now: T0 });
  t('AC5 a secondary limit is not counted as an empty bucket', [sec.refused, sec.reading.remaining, !!sec.reading.refused], ['secondary', 3000, false]);
  const nohead = readingIn('HTTP/2.0 429 X\r\nRetry-After: 30\r\n\r\n{"message":"API rate limit exceeded"}', { resource: 'core', source: 'wrapper', now: T0 });
  t('AC5 a refusal with no rate-limit headers reads empty until its retry-after',
    [nohead.refused, nohead.reading.remaining, nohead.reading.reset, nohead.reading.reset_from], ['primary', 0, T0 / 1000 + 30, 'retry-after']);
}

// ---- AC6: two readings for one bucket with different resets -----------------------------------------
{
  const root = join(T, 'ac6');
  B.record(ID, { readings: [
    { resource: 'graphql', limit: 5000, remaining: 4781, used: 219, reset: R1, at: iso(T0), source: 'rate_limit' },
    { resource: 'graphql', limit: 5000, remaining: 12, used: 4988, reset: R2, at: iso(T0 - 30000), source: 'mirror' },
    { resource: 'graphql', limit: 5000, remaining: 4700, used: 300, reset: R1 + 1, at: iso(T0 + 1000), source: 'wrapper' },
  ], root, now: T0 + 1000 });
  const f = B.figure(B.readBudget(root)[ID].graphql, T0 + 2000);
  t('AC6 the lower remaining and the later reset of the two', [f.remaining, f.reset, f.readings.length], [12, R1 + 1, 2]);
  t('AC6 a reading within a second or two of a reset is the same record, the newer kept', f.readings.map((r) => r.remaining).sort((a, b) => a - b), [12, 4700]);
  const lines = B.reportLines(B.readBudget(root), { now: T0 + 2000 });
  t('AC6 the report shows both readings', [lines.some((l) => /from 2 readings with different resets/.test(l)), lines.filter((l) => /^ {11}\S.* left, resets /.test(l)).length], [true, 2]);
}

// ---- AC3: the report ---------------------------------------------------------------------------------
{
  const root = join(T, 'ac3');
  cycleAt(root, T0, github());
  B.record('app installation', { readings: [{ resource: 'core', limit: 15000, remaining: 14000, used: 1000, reset: R2, at: iso(T0), source: 'mirror' }], root, now: T0 });
  const lines = B.reportLines(B.readBudget(root), { now: T0 + 90 * 1000, down: null });
  const text = lines.join('\n');
  t('AC3 every token identity has its own lines', [lines.includes(ID), lines.includes('app installation')], [true, true]);
  t('AC3 core and GraphQL each give remaining, limit, reset and the figure\'s age',
    [/ {2}core {5}4,500 of 5,000 left, resets \d\d:\d\d:\d\d \(in 59m\), figure 90s old \(stale\)/.test(text), / {2}GraphQL {2}4,000 of 5,000 left, resets \d\d:\d\d:\d\d \(in 59m\), figure 90s old/.test(text)], [true, true]);
  t('AC3 a bucket with no reading says so', /app installation\n {2}core .*\n {2}GraphQL {2}no figure/.test(text), true);
  const cli = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'gh-budget.mjs'), 'report', '--no-refresh'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_DIR: root } });
  t('AC3 `gh-budget.mjs report` prints it', [cli.status, cli.stdout.includes('GitHub budget on this computer'), cli.stdout.includes(ID), cli.stdout.includes('no mirror daemon is running')], [0, true, true, true]);
  const bad = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'gh-budget.mjs'), 'nope'], { encoding: 'utf8' });
  t('AC3 an unknown command prints the usage', [bad.status, bad.stderr.trim()], [2, 'usage: gh-budget.mjs report [--no-refresh] | refresh <resource> | hold-left']);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
