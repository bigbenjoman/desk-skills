// suite: gh-budget-hold (an empty GitHub bucket fails worker and background reads at once, never a write or a confirming read; the mirror's reserve)
// layer: L2
// covers: desk/bin/gh-budget.mjs desk/bin/gh-calls.mjs desk/bin/gh-shim/gh desk/bin/mirror/mirror.mjs desk/bin/mirror/store.mjs desk/bin/mirror/client.mjs desk/bin/pr-watch.mjs desk/bin/merge-driver-lib.sh
// DS-1246. The gh wrapper over a stub gh with a scripted budget file, pr-watch and the merge driver's
// signed_out over a stub gh answering the budget exit code, and the mirror's cycle against a stub GitHub
// on a fake clock. Scratch directory only: nothing touches GitHub or your real ~/.claude.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('gh-budget-hold-');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const B = await import('../desk/bin/gh-budget.mjs');
const M = await import('../desk/bin/mirror/mirror.mjs');
const S = await import('../desk/bin/mirror/store.mjs');
const C = await import('../desk/bin/mirror/client.mjs');
const { SHIM_DIR, isRead } = await import('../desk/bin/gh-calls.mjs');
const { BEHAVIOURS, behaviourOf, registryProblems } = await import('../desk/bin/behaviours.mjs');

const iso = (ms) => new Date(ms).toISOString();
const ID = 'login octo';
const reading = (remaining, reset, { limit = 5000, at = Date.now(), refused = false } = {}) =>
  ({ limit, remaining, used: limit - remaining, reset, at: iso(at), source: 'mirror', ...(refused ? { refused: true } : {}) });

// ---- which calls are reads ------------------------------------------------------------------------
t('isRead: read-only porcelain', ['pr view 1', 'pr list', 'pr checks 1', 'pr diff 1', 'run list', 'run view 2', 'issue view 3', 'search prs x', 'repo view', 'label list']
  .map((c) => isRead(c.split(' '))), [true, true, true, true, true, true, true, true, true, true]);
t('AC3 isRead: a merge, a review, a comment and a label change are writes', ['pr merge 1', 'pr review 1 --comment', 'pr comment 1 --body x', 'pr edit 1 --add-label y', 'issue comment 2 --body x', 'run rerun 5', 'pr create --draft', 'label create z', 'workflow run x.yml']
  .map((c) => isRead(c.split(' '))), [false, false, false, false, false, false, false, false, false]);
t('isRead: gh api GET, explicit or not, is a read; a method or fields make it a write', [
  ['api', 'repos/a/b/pulls'], ['api', '-X', 'GET', 'repos/a/b/pulls', '-f', 'state=open'], ['api', '--method=GET', 'repos/a/b'],
  ['api', '-X', 'POST', 'repos/a/b/issues/1/labels', '-f', 'labels[]=x'], ['api', 'repos/a/b/issues/1/comments', '-f', 'body=x'],
  ['api', '--method', 'PATCH', 'repos/a/b/pulls/1'], ['api', '-X', 'DELETE', 'repos/a/b/issues/1/labels/x'], ['api', 'repos/a/b/pulls/1/reviews', '--input', 'r.json'],
].map(isRead), [true, true, true, false, false, false, false, false]);
t('isRead: a GraphQL query is a read, a mutation or a query it cannot see is not', [
  ['api', 'graphql', '-f', 'query=query { viewer { login } }'], ['api', 'graphql', '-f', 'query={ viewer { login } }'],
  ['api', 'graphql', '-f', 'query=mutation { mergePullRequest(input: {}) { clientMutationId } }'], ['api', 'graphql', '-F', 'query=@q.graphql'],
  ['api', 'graphql', '--input', 'q.json'],
  ['api', 'graphql', '-f', 'query=# a comment first\nmutation { mergePullRequest(input: {}) { clientMutationId } }'],
  ['api', 'graphql', '-f', 'query=\n  subscription { x }'],
].map(isRead), [true, true, false, false, false, false, false]);
t('isRead: a local command or one it does not know is not a read', [['version'], ['auth', 'token'], ['extension', 'list'], ['codespace', 'list']].map(isRead), [false, false, false, false]);

// ---- the hold rules --------------------------------------------------------------------------------
const NOW = Date.parse('2026-12-05T10:00:00Z');
const R = NOW / 1000 + 600;
const emptyBudget = (reset = R, extra = []) => ({ [ID]: { graphql: { readings: [reading(0, reset, { at: NOW - 1000, refused: true }), ...extra] } } });
t('AC2 a worker read of an empty bucket is held until its reset', B.readHold({ budget: emptyBudget(), identity: ID, resource: 'graphql', role: 'worker', now: NOW }), { resource: 'graphql', until: R * 1000, reset: R });
t('AC2 another bucket, another identity, or no figure holds nothing', [
  B.readHold({ budget: emptyBudget(), identity: ID, resource: 'core', role: 'worker', now: NOW }),
  B.readHold({ budget: emptyBudget(), identity: 'login other', resource: 'graphql', role: 'worker', now: NOW }),
  B.readHold({ budget: {}, identity: ID, resource: 'graphql', role: 'worker', now: NOW }),
], [null, null, null]);
t('AC6 a figure that is not empty holds nothing', B.readHold({ budget: { [ID]: { graphql: { readings: [reading(3, R)] } } }, identity: ID, resource: 'graphql', role: 'worker', now: NOW }), null);
t('the person\'s own sessions and the mirror are never held', ['interactive', 'mirror', undefined].map((role) => B.readHold({ budget: emptyBudget(), identity: ID, resource: 'graphql', role, now: NOW })), [null, null, null]);
t('AC2 a worker read goes once the reset passes', B.readHold({ budget: emptyBudget(), identity: ID, resource: 'graphql', role: 'worker', now: R * 1000 + 1 }), null);
const jitters = Array.from({ length: 400 }, (_, i) => B.jitterMs(1000 + i, R));
t('AC7 each process\'s share of the jitter is 0 to 120s, spread, and the same on every read', [
  jitters.every((j) => j >= 0 && j <= B.HOLD_JITTER_MS), Math.min(...jitters) < 15000, Math.max(...jitters) > 105000, B.jitterMs(4242, R) === B.jitterMs(4242, R)], [true, true, true, true]);
const bg = (now, seed) => B.readHold({ budget: emptyBudget(), identity: ID, resource: 'graphql', role: 'background', now, seed });
const seed = 1000 + jitters.findIndex((j) => j > 30000 && j < 90000), j = B.jitterMs(seed, R);
t('AC7 a background read is held until the reset plus its share of 0 to 120s', [bg(NOW, seed)?.until, bg(R * 1000 + j - 1, seed)?.until, bg(R * 1000 + j, seed)], [R * 1000 + j, R * 1000 + j, null]);
// The empty reading outlives its reset for the hold, in the file as merged, but no figure reads it.
const kept = B.merged(emptyBudget(), ID, [], R * 1000 + 30000);
t('AC7 an empty reading is kept 120s past its reset for the hold, read by no figure', [kept[ID]?.graphql?.readings?.length, B.figure(kept[ID]?.graphql, R * 1000 + 30000)], [1, null]);
t('AC7 and dropped after', B.merged(emptyBudget(), ID, [], R * 1000 + B.HOLD_JITTER_MS + 1), {});
const afterReset = emptyBudget(R, [reading(4990, R + 3600, { at: R * 1000 + 5000 })]);
t('AC7 a fresh bucket after the reset holds a worker no more, a background process until its share', [
  B.readHold({ budget: afterReset, identity: ID, resource: 'graphql', role: 'worker', now: R * 1000 + 10000 }),
  B.readHold({ budget: afterReset, identity: ID, resource: 'graphql', role: 'background', now: R * 1000 + 10000, seed })?.until], [null, R * 1000 + j]);
t('belowReserve: under 15% of the limit, none without a figure or a limit', [
  B.belowReserve({ remaining: 749, limit: 5000, reset: R }), B.belowReserve({ remaining: 750, limit: 5000, reset: R }), B.belowReserve(null), B.belowReserve({ remaining: 3, limit: null })],
  [{ remaining: 749, limit: 5000, reset: R, kept: 750 }, null, null, null]);

// ---- the wrapper -----------------------------------------------------------------------------------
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
const MACHINE = join(T, 'machine-on.md');
writeFileSync(MACHINE, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `gh-call-log` | `on` | test |\n');
const WROOT = join(T, 'wrapper-mirror');
mkdirSync(WROOT);
const LOG = join(T, 'calls');
const SHIM = join(ROOT, 'desk', 'bin', 'gh-shim', 'gh');
const gh = (args, env = {}) => spawnSync('/bin/bash', [SHIM, ...args], { encoding: 'utf8', cwd: T,
  env: { HOME: T, PATH: `${SHIM_DIR}:${STUB}:${TOOLS}`, DESK_GH_LOG_DIR: LOG, DESK_MACHINE: MACHINE, GH_CONFIG_DIR: GH_CONFIG, DESK_MIRROR_DIR: WROOT, ...env } });
const sent = (r) => r.stdout.startsWith('stub: ');
const lastLine = () => { const f = readdirSync(LOG).sort().at(-1); return JSON.parse(readFileSync(join(LOG, f), 'utf8').trim().split('\n').at(-1)); };
const reset = Math.floor(Date.now() / 1000) + 900;
writeFileSync(B.budgetFile(WROOT), JSON.stringify({ [ID]: { graphql: { readings: [reading(0, reset, { refused: true })] } } }));

let r = gh(['pr', 'view', '12', '--repo', 'acme/widgets', '--json', 'state'], { DESK_GH_ROLE: 'worker' });
t('AC2 a worker\'s read of an empty bucket fails at once with the budget exit code, not sent', [r.status, sent(r)], [B.BUDGET_EXIT, false]);
t('AC2 its message gives the reset time', r.stderr.includes(iso(reset * 1000)), true);
t('AC2 the held call is logged as held, not counted', [lastLine().held, lastLine().counted, lastLine().exit], ['budget', false, B.BUDGET_EXIT]);
t('AC5 the message reads as none of a 401, a 404 or signed out to the callers that look for them',
  /HTTP 40[14]|gh auth login|not logged in|bad credentials|Not Found|Could not resolve/i.test(r.stderr), false);
r = gh(['pr', 'list', '--repo', 'acme/widgets'], { DESK_GH_ROLE: 'background' });
t('AC7 a background process\'s read of an empty bucket fails at once too', [r.status, sent(r)], [B.BUDGET_EXIT, false]);
for (const [name, args] of [['a merge', ['pr', 'merge', '12', '--squash']], ['a review post', ['pr', 'review', '12', '--comment', '-b', 'x']],
  ['a comment', ['pr', 'comment', '12', '--body', 'x']], ['a label change', ['pr', 'edit', '12', '--add-label', 'y']],
  ['a GraphQL mutation', ['api', 'graphql', '-f', 'query=mutation { x }']]]) {
  r = gh(args, { DESK_GH_ROLE: 'worker' });
  t(`AC3 ${name} on an empty bucket is sent`, [r.status, sent(r)], [0, true]);
}
r = gh(['pr', 'view', '12', '--json', 'state,headRefOid,mergedBy'], { DESK_GH_ROLE: 'background', DESK_GH_CONFIRM: '1' });
t('AC4 the one confirming read before a write is sent on an empty bucket', [r.status, sent(r)], [0, true]);
r = gh(['pr', 'view', '12'], {});
t('the person\'s own read is sent', [r.status, sent(r)], [0, true]);
r = gh(['api', 'repos/acme/widgets/pulls'], { DESK_GH_ROLE: 'worker' });
t('a read from a bucket that is not empty (core) is sent', [r.status, sent(r)], [0, true]);
r = gh(['api', 'graphql', '-f', 'query=# refresh\nmutation { addComment(input: {}) { clientMutationId } }'], { DESK_GH_ROLE: 'worker' });
t('AC3 a GraphQL mutation after a leading comment is a write, sent on an empty bucket', [r.status, sent(r)], [0, true]);
writeFileSync(B.budgetFile(WROOT), JSON.stringify({ [ID]: { core: { readings: [reading(0, reset, { refused: true })] } } }));
r = gh(['api', 'repos/acme/widgets/pulls'], { DESK_GH_ROLE: 'worker' });
t('a worker\'s core read of an empty core bucket is held', [r.status, sent(r)], [B.BUDGET_EXIT, false]);
r = gh(['api', 'rate_limit'], { DESK_GH_ROLE: 'worker' });
t('gh api rate_limit, which GitHub answers on an empty bucket and does not count, is sent', [r.status, sent(r)], [0, true]);
r = gh(['api', 'rate_limit'], { DESK_GH_ROLE: 'background' });
t('and from a background process too', [r.status, sent(r)], [0, true]);
r = gh(['pr', 'view', '12'], { DESK_GH_ROLE: 'worker', DESK_MIRROR_DIR: join(T, 'no-budget') });
t('AC6 with no budget figure the read is sent as today', [r.status, sent(r)], [0, true]);
writeFileSync(B.budgetFile(WROOT), '{ not json');
r = gh(['pr', 'view', '12'], { DESK_GH_ROLE: 'worker' });
t('AC6 a budget file it cannot read holds nothing', [r.status, sent(r)], [0, true]);

// ---- AC5: callers read the budget exit code as unread -----------------------------------------------
// The merge driver's signed_out: exit 75 is never signed out, whatever gh's error file says.
const ERR = join(T, 'gh.err');
writeFileSync(ERR, 'HTTP 401: Bad credentials\n');
const so = (rc) => spawnSync('/bin/bash', ['-c', `. "${join(ROOT, 'desk', 'bin', 'merge-driver-lib.sh')}"; if signed_out ${rc} "${ERR}"; then echo yes; else echo no; fi`], { encoding: 'utf8' }).stdout.trim();
t('AC5 the merge driver reads the budget exit code as unread, never as signed out', [so(75), so(4), so(1)], ['no', 'yes', 'yes']);
// pr-watch: a held read neither ends the watch at start nor counts as a miss.
const PW = join(T, 'pw');
mkdirSync(PW);
const watchGh = (held, then) => {
  writeFileSync(join(PW, 'gh'), `#!/bin/sh
n=$(cat "${join(PW, 'n')}" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${join(PW, 'n')}"
if [ $n -le ${held} ]; then echo "desk gh wrapper: this worker read was not sent" >&2; exit ${B.BUDGET_EXIT}; fi
${then}
`);
  chmodSync(join(PW, 'gh'), 0o755);
  writeFileSync(join(PW, 'n'), '0');
};
const watch = () => spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'pr-watch.mjs'), 'merged', '7', '--repo', 'acme/widgets', '--interval', '0.02'],
  { encoding: 'utf8', env: { ...process.env, PATH: `${PW}:${process.env.PATH}` }, timeout: 30000 });
watchGh(7, `echo '{"number":7,"state":"MERGED","mergedAt":"2026-12-05T10:00:00Z","headRefOid":"abc"}'`);
r = watch();
t('AC5 pr-watch waits through held reads, at start and past MAX_MISSES of them, and ends on the PR', [r.status, r.stdout.trim()], [0, 'PR #7 merged at 2026-12-05T10:00:00Z']);
watchGh(0, 'echo "HTTP 404: Not Found" >&2; exit 1');
r = watch();
t('AC5 a read GitHub refused at start still ends it, as before', [r.status, /HTTP 404/.test(r.stdout)], [1, true]);

// ---- DS-1394: the first refusal holds reads until the refusing counter resets -----------------------
{
  const head = (status, extra = []) => [`HTTP/2.0 ${status} X`, ...extra].join('\r\n');
  t('DS-1394 AC1 a refusal is read from stderr ("already exceeded") or a 403 with none left; a secondary limit or a plain failure is none', [
    B.refusedBy({ stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' }),
    B.refusedBy({ head: head(403, ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${R}`, 'X-Ratelimit-Resource: graphql', 'X-Github-Request-Id: AB:CD']) }),
    B.refusedBy({ head: head(403, ['Retry-After: 60', 'X-Ratelimit-Remaining: 40']), body: '{"message":"You have exceeded a secondary rate limit"}' }),
    B.refusedBy({ stderr: 'HTTP 404: Not Found' }),
  ], [{ reset: null, resource: null, request_id: null }, { reset: R, resource: 'graphql', request_id: 'AB:CD' }, null, null]);
  t('DS-1394 AC1 REST\'s refusal wording, with no "already", is one too; the search bucket\'s is not', [
    B.refusedBy({ stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' }), B.refusedBy({ stderr: 'API rate limit exceeded for installation ID 7.' }),
    B.refusedBy({ stderr: 'GraphQL: API rate limit exceeded for search' })], [{ reset: null, resource: null, request_id: null }, { reset: null, resource: null, request_id: null }, null]);
  const at = Date.parse('2026-12-06T00:51:20Z');
  const five = Date.parse('2026-12-06T01:05:00Z');
  t('DS-1394 AC2 with a reset header the hold ends at the reset plus 0 to 60s of jitter', [
    B.refusalUntil({ reset: at / 1000 + 600, now: at, jitter: 0 }).until, B.refusalUntil({ reset: at / 1000 + 600, now: at, jitter: 1 }).until,
    B.refusalUntil({ reset: at / 1000 + 600, now: at, jitter: 0.5 }).from], [at + 600000, at + 660000, 'the reset header']);
  const spread = Array.from({ length: 200 }, (_, i) => B.refusalUntil({ reset: at / 1000 + 600, now: at, jitter: i / 199 }).until - (at + 600000));
  t('DS-1394 AC2 the jitter stays within 0 to 60 seconds', [Math.min(...spread), Math.max(...spread), spread.every((x) => x >= 0 && x <= 60000)], [0, 60000, true]);
  t('DS-1394 AC3 with no reset header the hold ends at the next :05 past the hour plus 0 to 60s', [
    B.refusalUntil({ now: at, jitter: 0 }).until, B.refusalUntil({ now: at, jitter: 1 }).until, B.refusalUntil({ now: at }).from,
    B.nextFivePast(Date.parse('2026-12-06T00:03:00Z')), B.nextFivePast(Date.parse('2026-12-06T00:05:00Z'))],
  [five, five + 60000, 'the next :05 past the hour, no reset header', Date.parse('2026-12-06T00:05:00Z'), Date.parse('2026-12-06T01:05:00Z')]);
  t('DS-1394 AC3 a reset header already past reads as none', B.refusalUntil({ reset: at / 1000 - 5, now: at, jitter: 0 }).until, five);
  const HR = join(T, 'hold-root');
  const first = B.holdFromRefusal(ID, { reset: null, resource: 'graphql' }, { root: HR, now: at, jitter: 0, why: 'a background `gh pr view` was refused' });
  t('DS-1394 AC1 the first refusal writes a hold with its resume time, and logs it', [first.wrote, B.readHolds(HR)[ID]?.until, /reads are held until 2026-12-06T01:05:00.000Z/.test(readFileSync(B.budgetLog(HR), 'utf8'))], [true, five, true]);
  const second = B.holdFromRefusal(ID, { reset: at / 1000 + 60, resource: 'graphql' }, { root: HR, now: at + 1000, jitter: 0 });
  t('DS-1394 a later refusal never shortens a standing hold', [second.wrote, B.readHolds(HR)[ID].until], [false, five]);
  t('DS-1394 the hold stands until its end, for its identity only', [
    !!B.refusalHold({ holds: B.readHolds(HR), identity: ID, now: five - 1 }), B.refusalHold({ holds: B.readHolds(HR), identity: ID, now: five }),
    B.refusalHold({ holds: B.readHolds(HR), identity: 'app installation', now: at })], [true, null, null]);
  t('DS-1394 heldUntil reads the refusal hold', [B.heldUntil({ root: HR, identity: ID, now: at }), B.heldUntil({ root: HR, identity: ID, now: five + 1 })], [five, null]);
  t('DS-1394 AC4 holdWhy words it for the pass, and is null with no hold', [B.holdWhy({ root: HR, identity: ID, now: at }), B.holdWhy({ root: HR, identity: ID, now: five + 1 })],
    ['GitHub reads are held for the budget until 2026-12-06T01:05:00.000Z (a refusal, or an empty bucket)', null]);
}
{
  // The wrapper over a stub gh refusing as GitHub does: the refusal writes the hold, and the next read is held.
  const RS = join(T, 'refusing');
  mkdirSync(RS);
  writeFileSync(join(RS, 'gh'), `#!/bin/sh
case "$*" in
  "pr view 13"*) echo "GraphQL: API rate limit already exceeded for user ID 1." >&2; exit 1 ;;
  *) echo "stub: $*"; exit 0 ;;
esac
`);
  chmodSync(join(RS, 'gh'), 0o755);
  const HROOT = join(T, 'refusal-mirror');
  mkdirSync(HROOT);
  const rg = (args, env = {}) => gh(args, { PATH: `${SHIM_DIR}:${RS}:${TOOLS}`, DESK_MIRROR_DIR: HROOT, ...env });
  r = rg(['pr', 'view', '12'], { DESK_GH_ROLE: 'background' });
  t('DS-1394 no hold before a refusal: the read is sent', [r.status, sent(r), B.readHolds(HROOT)], [0, true, {}]);
  r = rg(['pr', 'view', '13', '--json', 'state'], { DESK_GH_ROLE: 'background' });
  t('DS-1394 AC1 the refused read keeps gh\'s exit and its stderr reaches the caller', [r.status, /already exceeded/.test(r.stderr)], [1, true]);
  const h = B.readHolds(HROOT)[ID];
  t('DS-1394 AC1 the refusal wrote a machine-wide hold for its identity, to the next :05 plus at most 60s', [!!h, h && h.until > Date.now(), h && h.until - B.nextFivePast(Date.parse(h.at)) <= 60000, h?.resource], [true, true, true, 'graphql']);
  t('DS-1394 AC1 the call is logged as refused', [lastLine().refused, lastLine().read], [true, true]);
  r = rg(['pr', 'view', '12'], { DESK_GH_ROLE: 'background' });
  t('DS-1394 AC1 a background read after it is held with the budget exit code, not sent', [r.status, sent(r), /GitHub refused a call by login octo as rate limited/.test(r.stderr)], [B.BUDGET_EXIT, false, true]);
  r = rg(['api', 'repos/acme/widgets/pulls'], { DESK_GH_ROLE: 'worker' });
  t('DS-1394 AC1 so is a worker\'s read from another bucket (core): the refusing counter is not the one rate_limit shows', [r.status, sent(r)], [B.BUDGET_EXIT, false]);
  for (const [name, args, env] of [['a merge', ['pr', 'merge', '12', '--squash'], { DESK_GH_ROLE: 'background' }], ['a comment', ['pr', 'comment', '12', '--body', 'x'], { DESK_GH_ROLE: 'worker' }],
    ['a review post', ['pr', 'review', '12', '--comment', '-b', 'x'], { DESK_GH_ROLE: 'worker' }], ['a confirming read', ['pr', 'view', '12', '--json', 'state'], { DESK_GH_ROLE: 'background', DESK_GH_CONFIRM: '1' }],
    ['the person\'s own read', ['pr', 'view', '12'], {}]]) {
    r = rg(args, env);
    t(`DS-1394 AC6 under the hold ${name} is sent at once`, [r.status, sent(r)], [0, true]);
  }
  // A pass's health check sends `gh auth status --active` every pass: the 2026-12-06 replay found 47 sent
  // under the hold, so it is a read the hold holds, and health.mjs reads the held exit as the limit used up.
  r = rg(['auth', 'status', '--active'], { DESK_GH_ROLE: 'background' });
  t('DS-1394 AC7 a background `gh auth status` under the hold is held, not sent', [isRead(['auth', 'status', '--active']), r.status, sent(r)], [true, B.BUDGET_EXIT, false]);
  r = rg(['auth', 'status'], {});
  t('DS-1394 the person\'s own `gh auth status` is sent', [r.status, sent(r)], [0, true]);
  r = rg(['pr', 'view', '12'], { DESK_GH_ROLE: 'background', GH_TOKEN: 'ghp_another' });
  t('DS-1394 another identity\'s read is not held', [r.status, sent(r)], [0, true]);
  r = rg(['pr', 'view', '13'], {});
  t('DS-1394 the person\'s own refused call leaves gh\'s stderr untouched', [r.status, /already exceeded/.test(r.stderr)], [1, true]);

  // AC5: the merge driver's list that exits 75 waits until the hold's resume time, not 120 seconds.
  const lib = join(ROOT, 'desk', 'bin', 'merge-driver-lib.sh');
  const wait = (root) => spawnSync('/bin/bash', ['-c', `log(){ echo "log: $*"; }; stop_if_asked(){ :; }; pause(){ echo "pause $1"; }; . "${lib}"; if budget_wait; then echo waited; else echo none; fi`],
    { encoding: 'utf8', env: { ...process.env, HOME: T, DESK_MIRROR_DIR: root, GH_CONFIG_DIR: GH_CONFIG, GH_TOKEN: '', GITHUB_TOKEN: '', DESK_GH_IDENTITY: '' } });
  const w = wait(HROOT);
  const left = Number(/pause (\d+)/.exec(w.stdout)?.[1]);
  const want = Math.ceil((B.readHolds(HROOT)[ID].until - Date.now()) / 1000);
  t('DS-1394 AC5 the driver waits until the hold\'s resume time before listing again', [/waited$/.test(w.stdout.trim()), Math.abs(left - want) <= 2, left > 120 || want <= 120], [true, true, true]);
  t('DS-1394 AC5 and says why', /held for the budget \(a refusal, or an empty bucket\): listing again in \d+s/.test(w.stdout), true);
  t('DS-1394 AC5 with no hold it does not wait, and the driver retries as before', wait(join(T, 'no-hold')).stdout.trim(), 'none');
  // The drivers' own list loops are run in tests/test_merge_driver_reruns.sh and test_merge_driver_repo.sh.
}

// ---- AC1: the mirror's reserve ---------------------------------------------------------------------
const T0 = Date.parse('2026-12-05T09:00:00Z'), RS = T0 / 1000 + 3600;
const answer = (status, { resource = 'graphql', remaining = 4000, reset = RS } = {}, body = {}) => ({
  status: status === 200 || status === 304 ? 0 : 1, stderr: '',
  stdout: `${[`HTTP/2.0 ${status} X`, 'X-Ratelimit-Limit: 5000', `X-Ratelimit-Remaining: ${remaining}`, `X-Ratelimit-Used: ${5000 - remaining}`,
    `X-Ratelimit-Reset: ${reset}`, `X-Ratelimit-Resource: ${resource}`].join('\r\n')}\r\n\r\n${JSON.stringify(body)}`,
});
const node = (n, running = true) => ({ number: n, title: `t${n}`, state: 'OPEN', headRefOid: `sha${n}`, updatedAt: iso(T0),
  latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  commits: { nodes: [{ commit: { oid: `sha${n}`, statusCheckRollup: { state: running ? 'PENDING' : 'SUCCESS', contexts: { totalCount: 1, pageInfo: { hasNextPage: false },
    nodes: [{ __typename: 'CheckRun', name: 'tests', status: running ? 'IN_PROGRESS' : 'COMPLETED', conclusion: running ? null : 'SUCCESS' }] } } } }] } });
// A stub GitHub: the open-PR list, a snapshot page of `open` PRs with a check running, and named PRs;
// every call counted, each answer carrying `left()` as the bucket's remaining.
const github = (calls, left, open = [1, 2]) => (args) => {
  calls.push(args);
  const q = args.find((a) => a.startsWith('query=')) ?? '';
  if (/\/pulls\?/.test(args[2] ?? '')) return answer(304, { resource: 'core', remaining: left() });
  if (/pullRequests\(states/.test(q)) return answer(200, { remaining: left() }, { data: { rateLimit: { cost: 1 }, repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: open.map((n) => node(n)) } } } });
  const repo = {};
  for (const m of q.matchAll(/pr(\d+): pullRequest/g)) repo[`pr${m[1]}`] = node(Number(m[1]), false);
  return answer(200, { remaining: left() }, { data: { rateLimit: { cost: 1 }, repository: repo } });
};
const REPO = { slug: 'acme__widgets', ghRepo: 'acme/widgets' };
const cycleAt = (root, now, run, reserve) => M.cycle({ repos: [REPO], root, now, run, log: () => {}, rand: () => 0.5, startedAt: iso(T0), identity: ID, reserve });
// Six cycles a minute apart from T0, the bucket's remaining `left`: -> the calls sent by each.
function minutes(reserve, left, { before = () => {} } = {}) {
  const root = join(T, `mirror-${reserve}-${left}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(root, { recursive: true });
  const per = [];
  for (let m = 0; m <= 5; m++) {
    const calls = [];
    before(root, m);
    cycleAt(root, T0 + m * 60000, github(calls, () => left), reserve);
    per.push(calls.length);
  }
  return { per, root };
}
const normal = minutes(0, 500).per;
t('AC1 with the reserve off, a repo with a check running is read every cycle (list and snapshot)', normal, [2, 2, 2, 2, 2, 2]);
const reserved = minutes(B.RESERVE_SHARE, 500).per;
t('AC1 with the reserve on and the bucket below it (500 of 5000, under 750), it is read at most every 5 minutes', reserved, [2, 0, 0, 0, 0, 2]);
t('AC1 above the reserve it is read as usual', minutes(B.RESERVE_SHARE, 3000).per, [2, 2, 2, 2, 2, 2]);
// The bucket resets: readings past their reset make no figure, so the mirror reads as usual again.
const resetRun = minutes(B.RESERVE_SHARE, 500, { before: (root, m) => { if (m === 2) writeFileSync(B.budgetFile(root), '{}'); } });
t('AC1 below the reserve until the bucket resets (no figure from then), then as usual', resetRun.per.slice(0, 3), [2, 0, 2]);
t('AC6 with no budget figure the reserve holds nothing', minutes(B.RESERVE_SHARE, 500, { before: (root) => writeFileSync(B.budgetFile(root), '{}') }).per, [2, 2, 2, 2, 2, 2]);
// Requests while below the reserve: one for display waits, one after a write is served.
{
  const root = join(T, 'mirror-requests');
  mkdirSync(root, { recursive: true });
  cycleAt(root, T0, github([], () => 500), B.RESERVE_SHARE);
  S.writeRequest(REPO.slug, 41, { at: iso(T0 + 61000), why: 'desk-q shows it', display: true }, root);
  S.writeRequest(REPO.slug, 42, { at: iso(T0 + 61000), why: 'a write' }, root);
  const calls = [];
  const res = cycleAt(root, T0 + 120000, github(calls, () => 500), B.RESERVE_SHARE);
  t('AC1 below the reserve a refresh asked for display waits, one after a write is served in one fetch', [calls.length, /pr42: pullRequest/.test(calls[0]?.join(' ')), /pr41/.test(calls[0]?.join(' '))], [1, true, false]);
  t('AC1 the display request still waits; the other is answered', [!!S.readRequest(REPO.slug, 41, root), !!S.readRequest(REPO.slug, 42, root)], [true, false]);
  t('AC1 the cycle names the repo below the reserve', [res.reserved['acme/widgets']?.resource, res.reserved['acme/widgets']?.remaining], ['core', 500]);
  const after = [];
  cycleAt(root, T0 + 180000, github(after, () => 4000), 0);
  t('AC1 with the reserve off again, the display request is served', [after.some((a) => /pr41: pullRequest/.test(a.join(' '))), !!S.readRequest(REPO.slug, 41, root)], [true, false]);
}
t('a request joined by one not for display is no longer for display', (() => {
  const root = join(T, 'mirror-join');
  S.writeRequest(REPO.slug, 9, { at: iso(T0 + 2000), why: 'shown', display: true }, root);
  const a = S.readRequest(REPO.slug, 9, root).display;
  S.writeRequest(REPO.slug, 9, { at: iso(T0 + 1000), why: 'a write' }, root);
  const b = S.readRequest(REPO.slug, 9, root);
  return [a, b.display ?? false, b.at];
})(), [true, false, iso(T0 + 2000)]);
t('client.refresh asks for display only when told to', await (async () => {
  const root = join(T, 'mirror-client');
  const got = await C.refresh(REPO.slug, 5, { root, timeoutMs: 0, display: true, live: () => false });
  return [got.refreshed, S.readRequest(REPO.slug, 5, root)?.display];
})(), [false, true]);
const lines = [];
let was = M.logReserve({}, { 'acme/widgets': { resource: 'graphql', identity: ID, remaining: 500, limit: 5000, kept: 750, reset: RS } }, 0.15, (l) => lines.push(l));
was = M.logReserve(was, { 'acme/widgets': { resource: 'graphql', identity: ID, remaining: 400, limit: 5000, kept: 750, reset: RS } }, 0.15, (l) => lines.push(l));
M.logReserve(was, {}, 0.15, (l) => lines.push(l));
t('AC1 going below the reserve and back above are each logged once', [lines.length, /below the reserve \(500 of 5000 left, 15% is 750\)/.test(lines[0]), /above the reserve again/.test(lines[1])], [2, true, true]);
const row = behaviourOf('github-reserve');
t('AC1 the reserve is a machine row, off unless set on, and new, so an early machine trials it (DS-1463)', [row?.where, row?.default, row?.isNew], ['machine', 'off', true]);
t('the registry still reads', registryProblems(BEHAVIOURS), []);

// ---- AC8: the first 5 minutes after a reset --------------------------------------------------------
// A bucket that has just reset (limit 5000), three repos with 40 open PRs each and checks running, 60
// refreshes queued while it was empty, and 20 background processes each reading every 30 seconds as a
// pass tick or a merge-driver loop does. Over 5 minutes on a fake clock the mirror cycles every minute
// and serves requests between; a background process's read goes only once readHold lets it, and from
// then on it reads on every tick. The load counted is every stub GitHub call the mirror made plus
// every background read sent, so it moves with the mirror's cadence and with each process's release
// time: together they send at most 10% of the limit.
{
  const root = join(T, 'mirror-ac8');
  const repos = ['a/one', 'a/two', 'a/three'].map((g) => ({ slug: g.replace('/', '__'), ghRepo: g }));
  const RESET = T0 / 1000;
  const calls = [];
  const run = github(calls, () => 4999, Array.from({ length: 40 }, (_, i) => i + 1));
  mkdirSync(root, { recursive: true });
  B.record(ID, { readings: [{ resource: 'graphql', ...reading(0, RESET, { at: T0 - 60000, refused: true }) }], root, now: T0 - 60000 });
  S.writeMirror({ pid: process.pid, started_at: iso(T0), cycle_at: iso(T0), on: true }, root);
  for (const r0 of repos) for (let n = 100; n < 120; n++) S.writeRequest(r0.slug, n, { at: iso(T0 - 30000), why: 'queued while empty' }, root);
  const pending = Array.from({ length: 20 }, (_, i) => 7000 + i);
  const released = new Set();
  let background = 0, atReset = null;
  for (let s = 0; s <= 300; s += 15) {
    const now = T0 + s * 1000;
    if (s % 60 === 0) M.cycle({ repos, root, now, run, log: () => {}, rand: () => 0.5, startedAt: iso(T0), identity: ID, reserve: B.RESERVE_SHARE });
    else M.serve({ repos, root, now, run, log: () => {}, rand: () => 0.5, cycleAt: T0 + Math.floor(s / 60) * 60000, identity: ID, reserve: B.RESERVE_SHARE });
    if (s % 30 === 0) {
      for (const p of [...pending]) {
        if (B.readHold({ budget: B.readBudget(root), identity: ID, resource: 'graphql', role: 'background', now, seed: p })) continue;
        released.add(p);
        pending.splice(pending.indexOf(p), 1);
      }
      background += released.size;
      atReset ??= background;
    }
  }
  const total = calls.length + background;
  t('AC8 every queued refresh was served and every background process released in the 5 minutes', [S.readRequests(root).length, pending.length, released.size], [0, 0, 20]);
  t(`AC8 the mirror (${calls.length} calls) and background processes (${background} reads) sent at most 10% of the limit in the first 5 minutes`, total <= 500, true);
  t('AC8 no background read went the moment the bucket reset: each waits its share of the jitter', atReset, 0);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
