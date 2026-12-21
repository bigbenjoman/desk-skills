// suite: local gate attestation (which suites a worker ran in full and passed, posted as desk/local-gate)
// layer: L2
// covers: desk/bin/local-gate.mjs desk/bin/with-lock.sh desk/bin/push-retry.mjs
// The rules local-gate.mjs keeps: which run counts as a suite run in full, which suites a tree earns,
// the base-tip check and the 140-character description; then real with-lock.sh runs in a scratch repo
// (a full run is recorded, a partial, failing, tree-changing or lock-skipped one is not, a repo without
// the row records nothing), and attest() against a scratch origin with gh stood in for.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { CONTEXT, DESCRIPTION_MAX, STATUS_PERMISSIONS, attest, attestedSuites, decide, describe, gateItems, itemKey, ledgerPath, matchRun, passedOn, postStatus, readLedger, record, revoke, statusToken } from '../desk/bin/local-gate.mjs';
import { API, ID_ITEM, KEY_ITEM } from '../desk/bin/mirror/app-token.mjs';
import { checkRow, ROWS } from '../desk/bin/config-schema.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const withLock = join(root, 'desk', 'bin', 'with-lock.sh');

// ---- the row ---------------------------------------------------------------------------------
const PRN = ['web = pnpm --filter web test', 'portal = pnpm --filter @repo/portal test', 'api = pnpm --filter @repo/api test',
  'database = pnpm --filter database test', 'config = pnpm --filter @repo/config test', 'infra = pnpm --filter @pr-ninja/infra test',
  'payments = pnpm --filter @repo/payments test', 'typecheck = pnpm exec turbo type-check', 'zod = pnpm --filter database generate',
  'python = apps/data/scripts/test-like-ci.sh', 'build = pnpm --filter web build', 'build = pnpm --filter web verify:security-headers'];
const items = gateItems(PRN);
t('the row reads one item per span', items.length, 12);
t('an item with a directory keeps it', gateItems(['python = apps/data: uv run pytest'])[0], { suite: 'python', dir: 'apps/data', cmd: 'uv run pytest' });
t('none reads as no items', gateItems(['none']), []);
t('unset reads as no items', gateItems(null), []);
t('a row with an item that does not read attests nothing', gateItems(['web = pnpm test', 'Not A Suite = x']), []);
const row = ROWS.find((r) => r.id === 'local-gate');
t('the schema has the row, defaulting to none', [row?.label, row?.default], ['Local gate attestation', ['none']]);
t('the schema accepts the pr-ninja row', checkRow(row, PRN).errors, []);
t('the schema names an item that does not read', checkRow(row, ['pnpm test']).errors.length, 1);

// ---- names from a suite list --------------------------------------------------------------------
const keys = (...cmds) => new Set(cmds.map((c) => itemKey({ dir: '.', cmd: c })));
t('names from a suite list: each suite whose command passed, sorted',
  attestedSuites(items, keys('pnpm --filter web test', 'pnpm exec turbo type-check', 'pnpm --filter @repo/payments test')), ['payments', 'typecheck', 'web']);
t('a suite of two commands needs both: one is not enough', attestedSuites(items, keys('pnpm --filter web build')), []);
t('a suite of two commands needs both: both earn it', attestedSuites(items, keys('pnpm --filter web build', 'pnpm --filter web verify:security-headers')), ['build']);
t('a command passed in another directory earns nothing', attestedSuites(gateItems(['python = apps/data: ./t.sh']), keys('./t.sh')), []);

// ---- a full run, and the partial runs that are never recorded ---------------------------------------
const m = (words, dir = '.', prefix = '') => matchRun({ items, dir, words: words.split(' '), prefix });
t('the exact command is a full run', m('pnpm --filter web test'), '.: pnpm --filter web test');
t('the worker test cap after it is still a full run', m('pnpm --filter web test --maxWorkers=4'), '.: pnpm --filter web test');
t('the cap after -- is still a full run', m('pnpm --filter web test -- --maxWorkers=2'), '.: pnpm --filter web test');
t('the command prefix in front is still a full run', m('mise exec -- pnpm exec turbo type-check', '.', 'mise exec --'), '.: pnpm exec turbo type-check');
t('bash -c around it (the pre-push hook) is still a full run', matchRun({ items, dir: '.', words: ['bash', '-c', 'pnpm --filter database generate'] }), '.: pnpm --filter database generate');
t('a partial run: path arguments are not a full run', m('pnpm --filter web test src/a.test.ts'), null);
t('a partial run: the cap and a path are not a full run', m('pnpm --filter web test --maxWorkers=4 src/a.test.ts'), null);
t('a partial run: vitest related is not a full run', m('pnpm exec vitest related --run --passWithNoTests src/a.ts', 'apps/web'), null);
t('a partial run: test-like-ci.sh with arguments is not a full run', m('apps/data/scripts/test-like-ci.sh tests/unit'), null);
t('the same command in another directory is not that item', m('pnpm --filter web test', 'apps/web'), null);
t('a compound bash -c is not a full run', matchRun({ items, dir: '.', words: ['bash', '-c', 'pnpm --filter web test && rm -rf x'] }), null);
t('one argument holding a space is not the two words it reads as', matchRun({ items, dir: '.', words: ['pnpm', '--filter', 'web test'] }), null);
t('a bash -c of two lines is not a full run', matchRun({ items, dir: '.', words: ['bash', '-c', 'pnpm --filter\nweb test'] }), null);
t('a bash -c with a quote or a substitution is not a full run', [matchRun({ items, dir: '.', words: ['bash', '-c', "pnpm --filter 'web' test"] }), matchRun({ items, dir: '.', words: ['bash', '-c', 'pnpm --filter $W test'] })], [null, null]);

// ---- a run of several suite files at once (desk-skills' row: one span per tests/run.sh suite) ------------
const RS = gateItems(['test-x-mjs = bash tests/run.sh test_x.mjs', 'test-y-mjs = bash tests/run.sh test_y.mjs', 'test-z-sh = bash tests/run.sh test_z.sh']);
const rs = (line) => matchRun({ items: RS, dir: '.', words: line.split(' ') });
t('DS-1789 AC1 several suites with -j <n> are each of their items', rs('bash tests/run.sh -j 1 test_x.mjs test_y.mjs'), '.: bash tests/run.sh test_x.mjs\n.: bash tests/run.sh test_y.mjs');
t('DS-1789 AC1 several suites without -j, and one suite with it', [rs('bash tests/run.sh test_y.mjs test_z.sh'), rs('bash tests/run.sh -j 3 test_x.mjs')], ['.: bash tests/run.sh test_y.mjs\n.: bash tests/run.sh test_z.sh', '.: bash tests/run.sh test_x.mjs']);
t('DS-1789 AC3 a suite not in the row makes nothing a full run', rs('bash tests/run.sh -j 1 test_x.mjs test_other.mjs'), null);
t('DS-1789 AC3 a path filter, --no-hook-test or -j after a suite is not a full run',
  ['bash tests/run.sh tests/test_x.mjs', 'bash tests/run.sh --no-hook-test test_x.mjs', 'bash tests/run.sh test_x.mjs -j 2', 'bash tests/run.sh -j x test_x.mjs', 'bash tests/run.sh -j 2'].map(rs), [null, null, null, null, null]);
t('DS-1789 AC3 a command followed by words that are not files lists nothing', m('pnpm --filter web test build'), null);
const NR = gateItems(['a = node a.mjs', 'b = node b.mjs', 'c = bash scripts/one.sh c.txt', 'd = bash scripts/one.sh d.txt']);
t('DS-1789 only tests/run.sh lists: a command that may read only its first file is not each item',
  ['node a.mjs b.mjs', 'bash scripts/one.sh c.txt d.txt'].map((l) => matchRun({ items: NR, dir: '.', words: l.split(' ') })), [null, null]);

// ---- the base-tip check, and the description ----------------------------------------------------
const TREE = 'a'.repeat(40), TIP = 'b'.repeat(40);
const all = keys(...PRN.map((x) => x.split(' = ')[1]));
const d = (over) => decide({ items, passed: all, tree: TREE, base: 'main', baseTip: TIP, contained: true, ...over });
t('the base-tip check: a head containing the base tip attests', d().post?.state, 'success');
t('the base-tip check: a head without the base tip attests nothing', d({ contained: false }).skip?.startsWith("the head does not contain main's tip bbbbbbbbb"), true);
t('the base-tip check: a tip that could not be read attests nothing', !!d({ baseTip: null }).skip, true);
t('no suite passed attests nothing', !!d({ passed: new Set() }).skip, true);
t('a repo without the row says nothing at all', d({ items: [] }), { skip: null });
const every = d().post.description;
t('the description is under 140 characters with every pr-ninja suite', [every.length <= DESCRIPTION_MAX, every.length], [true, 125]);
t('the description is the contract form', /^tree=[0-9a-f]{40} suites=[a-z0-9-]+(?:,[a-z0-9-]+)*$/.test(every), true);
t('the description names every suite', every.split('suites=')[1], 'api,build,config,database,infra,payments,portal,python,typecheck,web,zod');
const long = describe(TREE, Array.from({ length: 20 }, (_, i) => `suite-number-${i}`));
t('a list that would not fit leaves suites off, and stays under 140', [long.description.length <= DESCRIPTION_MAX, long.dropped.length > 0, long.suites.length + long.dropped.length], [true, true, 20]);

// ---- real with-lock.sh runs in a scratch repo ------------------------------------------------------
const T = scratch('desk-local-gate-');
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
writeFileSync(join(T, 'gitconfig'), '[user]\n\temail = t@example.com\n\tname = t\n[init]\n\tdefaultBranch = main\n');
const R = join(T, 'repo');
const O = join(T, 'origin.git');
git(T, 'init', '-q', '--bare', O);
git(T, 'init', '-q', '-b', 'main', R);
mkdirSync(join(R, 'sub'));
writeFileSync(join(R, 'web.sh'), 'echo web; exit "${WEB_RC:-0}"\n');
writeFileSync(join(R, 'sub', 'tc.sh'), 'echo tc\n');
writeFileSync(join(R, 'touch.sh'), 'echo x >> touched.txt\n');
mkdirSync(join(R, 'tests'));
writeFileSync(join(R, 'tests', 'run.sh'), 'echo "$@"; exit "${WEB_RC:-0}"\n');
writeFileSync(join(R, '.gitignore'), 'ignored/\n');
git(R, 'add', '-A'); git(R, 'commit', '-q', '-m', 'init');
git(R, 'remote', 'add', 'origin', O);
git(R, 'push', '-q', 'origin', 'main');
const cfg = (cell) => {
  const p = join(T, `config-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(p, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n| Default branch | \`main\` |\n\n## 4. Tools\n| Field | Value |\n|---|---|\n${cell ? `| Local gate attestation | ${cell} |\n` : ''}`);
  return p;
};
const GATED = cfg('`web = sh web.sh` `typecheck = sub: sh tc.sh` `touch = sh touch.sh`');
// Run inside an autopilot worker, its DESK_AUTOPILOT_WORKER and DESK_CACHE_DIR would have with-lock.sh
// set a TMPDIR of its own: cleared, so every run here sees the TMPDIR its case gives.
const env = (config, extra = {}) => ({ ...process.env, DESK_AUTOPILOT_WORKER: '', DESK_CACHE_DIR: '', GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', DESK_CONFIG: config, DESK_LOCK_DIR: join(T, 'locks'), DESK_LEASE_DIR: join(T, 'locks'), DESK_TEST_LOCK_SLOTS: '1', DESK_MACHINE: join(T, 'no-machine.md'), ...extra });
mkdirSync(join(T, 'locks'));
const lock = (config, args, extra) => spawnSync('bash', [withLock, ...args], { cwd: R, env: env(config, extra), encoding: 'utf8' });
const ledger = () => readLedger(ledgerPath(R));
const tree = () => git(R, 'rev-parse', 'HEAD^{tree}').stdout.trim();

let r = lock(GATED, ['test', '--', 'sh', 'web.sh', '--maxWorkers=2']);
t('a full run under with-lock.sh runs and passes', [r.status, r.stdout.trim()], [0, 'web']);
t('a full run is recorded against the tree', ledger().map((e) => [e.tree === tree(), e.key]), [[true, '.: sh web.sh']]);
r = lock(GATED, ['tsc', '--cwd', 'sub', '--', 'sh', 'tc.sh']);
t('a run with --cwd is recorded under its directory', [r.status, ledger().at(-1)?.key], [0, 'sub: sh tc.sh']);
const n0 = ledger().length;
r = lock(GATED, ['test', '--', 'sh', 'web.sh', 'a/path']);
t('a partial run under with-lock.sh is not recorded', [r.status, ledger().length], [0, n0]);
r = lock(GATED, ['test', '--', 'sh', 'web.sh'], { WEB_RC: '3' });
t('a failing run keeps its exit and is not recorded', [r.status, ledger().length], [3, n0]);
r = lock(GATED, ['nolock', '--', 'sh', 'touch.sh']);
t('a run that changes the worktree is not recorded', [r.status, ledger().length, /changed during the run/.test(r.stderr)], [0, n0, true]);
git(R, 'checkout', '-q', '--', '.'); spawnSync('rm', ['-f', join(R, 'touched.txt')]);
// A run of several suite files under with-lock.sh records each of them, or, failing, neither.
{
  const LISTED = cfg('`s-a = sh tests/run.sh a.t` `s-b = sh tests/run.sh b.t`');
  const n = ledger().length;
  r = lock(LISTED, ['test', '--', 'sh', 'tests/run.sh', 'a.t', 'b.t'], { WEB_RC: '1' });
  t('DS-1789 AC2 a failing run of several suites records neither', [r.status, ledger().length], [1, n]);
  r = lock(LISTED, ['test', '--', 'sh', 'tests/run.sh', '-j', '1', 'a.t', 'b.t']);
  t('DS-1789 AC1 a passing run of several suites records each on the tree', [r.status, ledger().slice(n).map((e) => [e.tree === tree(), e.key])], [0, [[true, '.: sh tests/run.sh a.t'], [true, '.: sh tests/run.sh b.t']]]);
  t('DS-1789 AC1 and both suites are attested for the tree', attestedSuites(gateItems(['s-a = sh tests/run.sh a.t', 's-b = sh tests/run.sh b.t']), passedOn(ledger(), tree())), ['s-a', 's-b']);
}
// Uncommitted work counts as the tree it would commit as: the commit that follows has that tree.
writeFileSync(join(R, 'new.txt'), 'new\n');
r = lock(GATED, ['test', '--', 'sh', 'web.sh']);
git(R, 'add', 'new.txt'); git(R, 'commit', '-q', '-m', 'new');
t('a run on uncommitted work is recorded for the tree its commit then has', ledger().at(-1)?.tree, tree());
t('the suites recorded for HEAD', attestedSuites(gateItems(['web = sh web.sh', 'typecheck = sub: sh tc.sh']), passedOn(ledger(), tree())), ['web']);
// A desk-review run's scratch at the worktree root is cleaned before the push (git clean -f), so a run
// beside it is recorded for the tree the push then has, not one that holds the brief.
writeFileSync(join(R, 'desk-review-codex-brief-1de1728-q7m2xk.txt'), 'brief\n');
writeFileSync(join(R, 'desk-review-results-1de1728-q7m2xk.json'), '{}\n');
r = lock(GATED, ['test', '--', 'sh', 'web.sh']);
spawnSync('rm', ['-f', join(R, 'desk-review-codex-brief-1de1728-q7m2xk.txt'), join(R, 'desk-review-results-1de1728-q7m2xk.json')]);
t('a run beside a desk-review brief is recorded for the tree without it', [r.status, ledger().at(-1)?.tree], [0, tree()]);

// A TMPDIR the tree snapshot cannot use: the suite still runs and keeps its exit, and is not recorded.
const n2 = ledger().length;
r = lock(GATED, ['test', '--', 'sh', 'web.sh'], { TMPDIR: join(T, 'no-such-dir') });
t('an unusable TMPDIR still runs the suite, keeps its exit and records nothing', [r.status, r.stdout.trim(), ledger().length], [0, 'web', n2]);
// The lock's descriptor: told it holds fd 9 (with-lock.sh's DESK_GATE_FD9=1), run hands it to the suite.
// The probe redirects a regular command in a subshell: dash (Linux sh) exits the whole shell on a failed
// redirection of the special builtin `:`, printing neither answer.
{
  const fd = openSync(join(T, 'fd9'), 'a');
  const probe = (extra) => spawnSync('node', [join(root, 'desk', 'bin', 'local-gate.mjs'), 'run', '--key', '.: x', '--', 'sh', '-c', 'if (true >&9) 2>/dev/null; then echo has9; else echo no9; fi'],
    { cwd: R, env: { ...env(GATED), ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', null, null, null, null, null, null, fd] });
  t('a run told it holds the lock hands fd 9 to the suite; untold, it does not', [probe({ DESK_GATE_FD9: '1' }).stdout.trim(), probe({}).stdout.trim()], ['has9', 'no9']);
  closeSync(fd);
}
// with-lock.sh's job-token admission sees through the wrapper to the command, so a gated run.sh
// still gives back its admission token and takes one per suite.
{
  const fn = spawnSync('sed', ['-n', '/^script_of() {/,/^}/p', withLock], { encoding: 'utf8' }).stdout;
  const so = (...a) => spawnSync('bash', ['-c', `${fn}\nscript_of "$@"`, 'x', ...a], { encoding: 'utf8' }).stdout.trim();
  t('script_of sees through the local-gate wrapper', [so('node', '/d/desk/bin/local-gate.mjs', 'run', '--key', 'k', '--', 'bash', 'tests/run.sh', 'a'), so('bash', 'tests/run.sh')], ['tests/run.sh', 'tests/run.sh']);
}

// A suite the test lock skipped: the lock is held, the run gives up (exit 75) having run nothing.
const go = join(T, 'go'); const held = join(T, 'held');
const holder = spawn('bash', [withLock, 'test', 'sh', '-c', `: > '${held}'; while [ ! -e '${go}' ]; do sleep 0.05; done`], { cwd: R, env: env(cfg(null)), stdio: 'ignore' });
for (let i = 0; i < 200 && !existsSync(held); i++) spawnSync('sleep', ['0.05']);
const n1 = ledger().length;
r = lock(GATED, ['test', '--timeout', '1', '--', 'sh', 'web.sh']);
writeFileSync(go, '');
await new Promise((res) => holder.on('exit', res));
t('a lock-skipped suite exits 75 having run nothing', [r.status, r.stdout.includes('web')], [75, false]);
t('a lock-skipped suite is not recorded', ledger().length, n1);

// A repo without the row: with-lock.sh runs the command as before and records nothing.
const before = ledger().length;
for (const [label, config] of [['no row', cfg(null)], ['none', cfg('`none`')]]) {
  r = lock(config, ['test', '--', 'sh', 'web.sh']);
  t(`a repo with ${label}: the command runs as before`, [r.status, r.stdout.trim(), /^local-gate:/m.test(r.stderr)], [0, 'web', false]);
  t(`a repo with ${label}: nothing is recorded`, ledger().length, before);
}

// ---- attest() against a scratch origin, gh stood in for --------------------------------------------
git(R, 'checkout', '-q', '-b', 'feat');
writeFileSync(join(R, 'f.txt'), 'f\n'); git(R, 'add', 'f.txt'); git(R, 'commit', '-q', '-m', 'f');
const head = git(R, 'rev-parse', 'HEAD').stdout.trim();
record(ledgerPath(R), { tree: tree(), key: '.: sh web.sh', at: 'now' });
record(ledgerPath(R), { tree: tree(), key: 'sub: sh tc.sh', at: 'now' });
// ---- DS-1693: the status is posted as desk's GitHub App ---------------------------------------------
// A stub GitHub API in the shapes of GitHub's REST reference (GET /repos/{owner}/{repo}/installation 200
// with an Installation, POST /app/installations/{id}/access_tokens 201 with token, expires_at,
// permissions and repositories, POST /repos/{owner}/{repo}/statuses/{sha} 201 with the status and its
// creator), which checks each JWT against the public half of a key made here, and a stub Keychain.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEYS = { [ID_ITEM]: '6024934', [KEY_ITEM]: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64') };
const keyring = (items) => (item) => (items[item] ? { value: items[item] } : { value: null, why: `no ${item} item in the Keychain` });
const TOKEN = 'ghs_statusTokenNeverLogged0123456789';
function appApi({ installed = true, mint = null } = {}) {
  const g = { calls: [], statuses: [] };
  const jwtOk = (bearer) => { const [h, p, s] = String(bearer).split('.'); return !!s && createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url')); };
  g.http = ({ method, url, bearer, body = null }) => {
    const path = url.slice(API.length);
    g.calls.push({ method, path, jwt: jwtOk(bearer), bearer, body });
    if (method === 'GET' && path === '/repos/acme/widgets/installation') return installed && jwtOk(bearer) ? { status: 200, json: { id: 11, app_id: 6024934, account: { login: 'acme' } } } : { status: 404, json: { message: 'Not Found' } };
    if (method === 'POST' && path === '/app/installations/11/access_tokens' && jwtOk(bearer)) {
      return mint ?? { status: 201, json: { token: TOKEN, expires_at: new Date(Date.now() + 3600e3).toISOString(), permissions: { ...body.permissions, metadata: 'read' }, repository_selection: 'selected', repositories: body.repositories.map((name) => ({ name, full_name: `acme/${name}` })) } };
    }
    const st = /^\/repos\/acme\/widgets\/statuses\/([0-9a-f]{40})$/.exec(path);
    if (method === 'POST' && st && bearer === TOKEN) {
      g.statuses.push({ sha: st[1], ...body, creator: { login: 'desk-app[bot]', type: 'Bot' } });
      return { status: 201, json: { ...body, creator: { login: 'desk-app[bot]', type: 'Bot' } } };
    }
    if (method === 'DELETE' && path === '/installation/token') return { status: 204, json: null };
    return { status: 401, json: { message: 'Bad credentials' } };
  };
  return g;
}
{
  const g = appApi();
  const m = statusToken('acme/widgets', { read: keyring(KEYS), http: g.http });
  const [inst, mint] = g.calls;
  t('DS-1693 AC3 the token is minted with a JWT the App\'s key signed, for the repo\'s installation', [m.token, inst.method, inst.path, inst.jwt, mint.method, mint.path, mint.jwt], [TOKEN, 'GET', '/repos/acme/widgets/installation', true, 'POST', '/app/installations/11/access_tokens', true]);
  t('DS-1693 AC3 it asks for the one repo with statuses write only', mint.body, { repositories: ['widgets'], permissions: { statuses: 'write' } });
  t('DS-1693 AC3 STATUS_PERMISSIONS is statuses write alone', STATUS_PERMISSIONS, { statuses: 'write' });
  t('DS-1693 the post goes to the commit with the App token as its bearer', [postStatus('acme/widgets', 'a'.repeat(40), { context: CONTEXT, state: 'success', description: 'd' }, TOKEN, { http: g.http }), g.statuses[0]?.creator.type], [{ ok: true }, 'Bot']);
}
{
  const no = statusToken('acme/widgets', { read: keyring({}), http: () => { throw new Error('no call expected'); } });
  t('DS-1693 AC2 no App key on the machine: no token, and why', no, { why: `desk's GitHub App is unavailable: no ${ID_ITEM} item in the Keychain` });
  t('DS-1693 AC2 the App not installed on the repo: no token, and why', statusToken('acme/widgets', { read: keyring(KEYS), http: appApi({ installed: false }).http }).why, `desk's GitHub App is not installed on acme/widgets`);
  const lacks = statusToken('acme/widgets', { read: keyring(KEYS), http: appApi({ mint: { status: 422, json: { message: 'The permissions requested are not granted to this installation.' } } }).http });
  t('DS-1693 AC2 an App without statuses write: no token, and why', /could not mint a statuses token for acme\/widgets \(HTTP 422 .*"Commit statuses: write"/.test(lacks.why ?? ''), true);
  const g = appApi({ mint: { status: 201, json: { token: TOKEN, expires_at: new Date(Date.now() + 3600e3).toISOString(), permissions: { statuses: 'write', contents: 'write' }, repositories: [{ name: 'widgets' }] } } });
  const wide = statusToken('acme/widgets', { read: keyring(KEYS), http: g.http });
  t('DS-1693 AC3 a token GitHub minted wider than asked is revoked unused', [wide.token ?? null, /not scoped to acme\/widgets/.test(wide.why), g.calls.at(-1).method, g.calls.at(-1).path, g.calls.at(-1).bearer === TOKEN], [null, true, 'DELETE', '/installation/token', true]);
  t('DS-1693 a repo that is not owner/name mints nothing', !!statusToken('/tmp/origin.git', { read: keyring(KEYS), http: () => { throw new Error('no call expected'); } }).why, true);
}

const ghCalls = [];
const gh = (a) => { ghCalls.push(a); return a[0] === 'pr' ? { status: 0, stdout: 'main\n', stderr: '' } : { status: 0, stdout: '', stderr: '' }; };
const said = [];
const gitR = (a) => git(R, ...a);
let api = appApi();
const asApp = (read = keyring(KEYS)) => ({ token: (repo) => statusToken(repo, { read, http: api.http }), post: (repo, sha, s, tok) => postStatus(repo, sha, s, tok, { http: api.http }) });
let app = asApp();
const run = async (config) => { process.env.DESK_CONFIG = config; ghCalls.length = 0; said.length = 0; return attest({ branch: 'feat', repo: 'acme/widgets', cwd: R, say: (l) => said.push(l), git: gitR, gh, app }); };

let res = await run(GATED);
const post = api.statuses[0];
t('attest pushes the head to the gate ref first', [res.ref, git(O, 'rev-parse', `refs/desk/gate/${head}`).stdout.trim()], [`refs/desk/gate/${head}`, head]);
t('DS-1693 AC1 attest posts the status as desk\'s App, never with gh', [api.statuses.length, post?.creator.login, ghCalls.some((a) => a[0] === 'api')], [1, 'desk-app[bot]', false]);
t('attest posts to the head commit, context desk/local-gate, state success', [post?.sha, post?.context, post?.state], [head, CONTEXT, 'success']);
t('attest describes the head tree and its suites', post?.description, `tree=${tree()} suites=typecheck,web`);
t('DS-1693 AC3 the token is in no line attest says', said.some((l) => l.includes(TOKEN)), false);
const grepToken = (dir) => spawnSync('grep', ['-rl', TOKEN, dir], { encoding: 'utf8' }).stdout.trim();
t('DS-1693 AC3 the token is in no file in the repo, its git directory or the origin', [grepToken(R), grepToken(O)], ['', '']);
const { after } = await import('../desk/bin/local-gate.mjs');
after(res, { cwd: R, git: gitR, say: (l) => said.push(l) });
t('after the push the gate ref is deleted', git(O, 'rev-parse', '-q', '--verify', `refs/desk/gate/${head}`).status !== 0, true);

// AC2: no App key, so no token: nothing posted, no gate ref, and why. push-retry carries on (below).
api = appApi(); app = asApp(keyring({}));
res = await run(GATED);
t('DS-1693 AC2 attest with no App token posts nothing and pushes no gate ref', [res, api.calls.length, ghCalls.some((a) => a[0] === 'api'), git(O, 'rev-parse', '-q', '--verify', `refs/desk/gate/${head}`).status !== 0], [{}, 0, false, true]);
t('DS-1693 AC2 and says why', said.some((l) => l.startsWith(`local-gate: not attesting ${head.slice(0, 9)}: desk's GitHub App is unavailable: no ${ID_ITEM} item`) && l.endsWith('CI runs every suite')), true);
// A post GitHub refuses keeps the gate ref for after() and says why.
api = appApi(); app = { ...asApp(), post: () => ({ why: 'HTTP 403 Resource not accessible by integration' }) };
res = await run(GATED);
t('a refused post is said, and after() still has the ref to delete', [res.ref, said.some((l) => /could not post desk\/local-gate .* as desk's GitHub App \(HTTP 403/.test(l))], [`refs/desk/gate/${head}`, true]);
after(res, { cwd: R, git: gitR, say: (l) => said.push(l) });
app = asApp();

// revoke posts as the App too, and posts nothing without its token.
{
  api = appApi(); const lines = [];
  const code = revoke({ repo: 'acme/widgets', sha: head, state: 'failure', say: (l) => lines.push(l), app: asApp() });
  t('DS-1693 AC1 revoke posts a newer failure as desk\'s App', [code, api.statuses.map((s) => [s.sha, s.context, s.state, s.creator.login])], [0, [[head, CONTEXT, 'failure', 'desk-app[bot]']]]);
  api = appApi(); lines.length = 0;
  const none = revoke({ repo: 'acme/widgets', sha: head, state: 'failure', say: (l) => lines.push(l), app: asApp(keyring({})) });
  t('DS-1693 AC2 revoke with no App token posts nothing, says why, and exits 1', [none, api.statuses.length, /^local-gate: not revoking .*no desk-github-app-id item/.test(lines[0] ?? '')], [1, 0, true]);
}

// The base moved on: the head does not contain its tip.
git(R, 'checkout', '-q', 'main'); writeFileSync(join(R, 'm.txt'), 'm\n'); git(R, 'add', 'm.txt'); git(R, 'commit', '-q', '-m', 'm'); git(R, 'push', '-q', 'origin', 'main'); git(R, 'checkout', '-q', 'feat');
api = appApi(); app = asApp();
res = await run(GATED);
t('the base-tip check: a base that moved on attests nothing', [res.ref ?? null, api.calls.length, said.some((l) => /does not contain main's tip/.test(l))], [null, 0, true]);
t('the base-tip check: no gate ref is pushed', git(O, 'rev-parse', '-q', '--verify', `refs/desk/gate/${head}`).status !== 0, true);

for (const [label, config] of [['no row', cfg(null)], ['none', cfg('`none`')]]) {
  res = await run(config);
  t(`a repo with ${label}: attest does nothing and says nothing`, [res, ghCalls.length, said.length, api.calls.length], [{}, 0, 0, 0]);
}

// The push-retry CLI path takes the same gate: a repo with no row pushes exactly as before. gh is a
// stand-in that answers nothing, so no call leaves the machine.
mkdirSync(join(T, 'nogh'));
writeFileSync(join(T, 'nogh', 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// The scratch origin is a local path, which names no owner/repo, so DESK_REPO_OVERRIDE gives push-retry
// the repo it would read from a GitHub remote: the two runs then differ only in the row.
const pushCli = (config) => spawnSync('node', [join(root, 'desk', 'bin', 'push-retry.mjs'), 'origin', 'feat'], { cwd: R, env: { ...env(config), DESK_REPO_OVERRIDE: 'acme/widgets', PATH: `${join(T, 'nogh')}:${process.env.PATH}` }, encoding: 'utf8' });
let pr = pushCli(cfg(null));
t('push-retry in a repo with no row pushes and says nothing of the gate', [pr.status, /^local-gate:/m.test(pr.stderr)], [0, false]);
pr = pushCli(GATED);
t('push-retry in a repo with the row reaches the gate, and still pushes', [pr.status, /^local-gate: not attesting/m.test(pr.stderr)], [0, true]);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
