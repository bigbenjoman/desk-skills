// suite: independent activity (a review or checks of a held ticket's commit: what is due, what one run may record, and what the pass starts)
// layer: L2
// covers: desk/bin/independent-activity.mjs desk/bin/pass/claim-slots.mjs desk/bin/pass/independent-run.mjs desk/bin/run-claims.mjs
// Recorded facts replayed through the command line with every tool a run could reach made a fake that logs
// itself; then runs under real claims on scratch repositories, their command a made-up reviewer; then the
// pass's step with its logins and its process stood in for. Nothing reaches a model, GitHub or a real login.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fake from './desk_codex_setup.mjs';
import { POOL, codexSnapshot } from './models_snapshot.mjs';
import { scratch } from './scratch.mjs';

const T = scratch('independent-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CODEX_)/.test(k)) delete process.env[k];
const CONFIG = join(T, 'config.md');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_CONFIG: CONFIG, DESK_LEASE_DIR: join(T, 'machine'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md'), DESK_MACHINE: join(T, 'no-machine.md'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
const INSTALLED_BAR = join(T, 'home', '.agents', 'skills', 'desk-review', 'references', 'review-bar.md');
mkdirSync(dirname(INSTALLED_BAR), { recursive: true });
writeFileSync(INSTALLED_BAR, 'the default bar\n');
const setMode = (v) => writeFileSync(CONFIG, `## 3b. Limits\n| Field | Value |\n|---|---|\n| Independent activity during a hold | \`${v}\` |\n`);
setMode('on');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'independent-activity.mjs');
const { answerAt, frozenHead, runActivity } = await import(BIN);
const { claimSlots } = await import('../desk/bin/pass/claim-slots.mjs');
const { buildersOf, independentStep, independentWait, reviewerNow, withAnswers } = await import('../desk/bin/pass/independent-run.mjs');
const { POLICY_FLAGS } = await import('../desk/bin/host-eligibility.mjs');
const { publish } = await import('../desk/bin/models-store.mjs');
const { checksBox } = await import('../desk/bin/pass/codex-checks.mjs');
const { acknowledge, branchHead, claimOn, readClaims, recover, reserve, runningOf } = await import('../desk/bin/run-claims.mjs');

let fails = 0;
const t = (name, got, want) => { const [g, w] = [JSON.stringify(got), JSON.stringify(want)]; const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

// ---- replay: what is due, from recorded facts alone ------------------------------------------------------
const SHA = 'a'.repeat(40);
const REVIEWER = { name: 'pro', model: 'gpt-6.1-sol', owner: 'ben', revision: '7', pool: 'p-1', debit: { weekly: 5 } };
const facts = (o = {}) => ({ mode: 'on', hold: { type: 'seven_day' }, ticket: { key: 'T-1', start: 'handoff', stage: '4b', built_by: ['claude'] }, grants: { review: null, checks: null }, room: null, writer: null,
  head: { sha: SHA, why: null }, claim: null, answered: { review: false, checks: false }, tries: { review: 0, checks: 0 }, refused: { review: null, checks: null }, reviewer: REVIEWER, commands: { items: [{ dir: '.', cmd: 'true' }] }, ...o });
const ticket = (o) => ({ ticket: { ...facts().ticket, ...o } });
const without = (k) => { const f = facts(); delete f[k]; return f; };
const CASES = [
  ['a frozen head Claude wrote and a Codex reviewer', facts(), ['due', 'due']],
  ['at shadow it is due too', facts({ mode: 'shadow' }), ['due', 'due']],
  ['the row off', facts({ mode: 'off' }), ['off', 'off']],
  ['no limit on coding', facts({ hold: null }), ['no-hold', 'no-hold']],
  ['a held fix try', facts(ticket({ start: 'fix' })), ['fix', 'fix']],
  ['a held resume', facts(ticket({ start: 'resume' })), ['resume', 'resume']],
  ['new work', facts(ticket({ start: 'new', stage: null })), ['stage', 'stage']],
  ['a handoff to Stage 7', facts(ticket({ stage: '7' })), ['stage', 'stage']],
  ['a repo whose diffs may not go to Codex', facts({ grants: { review: 'config §3 codex-review is "no"', checks: null } }), ['unauthorised', 'due']],
  ['a repo with no worker grant', facts({ grants: { review: 'no', checks: 'no' } }), ['unauthorised', 'unauthorised']],
  ['no room on the computer', facts({ room: 'memory' }), ['room', 'room']],
  ['a last session still running', facts({ writer: 'pid 9' }), ['writer', 'writer']],
  ['a worktree with uncommitted changes', facts({ head: { sha: null, why: 'dirty' } }), ['head', 'head']],
  ['a branch another claim holds', facts({ claim: 'claim C-1:1' }), ['claimed', 'claimed']],
  ['a review already answered', facts({ answered: { review: true, checks: false } }), ['answered', 'due']],
  ['two reviews with no answer', facts({ tries: { review: 2, checks: 0 } }), ['tries', 'due']],
  ['a branch Codex wrote some of', facts(ticket({ built_by: ['claude', 'codex'] })), ['not-independent', 'due']],
  ['a branch whose writer is not on record', facts(ticket({ built_by: [] })), ['builder', 'due']],
  ['a start whose model was not confirmed', facts(ticket({ built_by: ['claude', 'unknown'] })), ['builder', 'due']],
  ['a branch a third maker\'s model wrote some of', facts(ticket({ built_by: ['claude', 'moonshot'] })), ['due', 'due']],
  ['a review refused before it started', facts({ refused: { review: 'no room in its pool', checks: null } }), ['refused', 'due']],
  ['a Codex login at its limit', facts({ reviewer: { why: 'at its limit' } }), ['reviewer', 'due']],
  ['a repo that installs before its checks', facts({ commands: { why: 'install' } }), ['due', 'commands']],
  ...['grants', 'room', 'writer', 'head', 'claim', 'answered', 'tries', 'refused'].map((k) => [`a ${k} nobody read`, without(k), [k === 'grants' ? 'unauthorised' : k === 'claim' ? 'claimed' : k, k === 'grants' ? 'unauthorised' : k === 'claim' ? 'claimed' : k]]),
];
{
  // Every command a run, a worker or a write could go through.
  const fakes = join(T, 'fakes'), called = join(T, 'called.log');
  mkdirSync(fakes);
  for (const c of ['claude', 'codex', 'opencode', 'gh', 'git', 'bash', 'ps', 'python3']) { writeFileSync(join(fakes, c), `#!/bin/sh\necho "${c} $*" >> "${called}"\nexit 1\n`); chmodSync(join(fakes, c), 0o755); }
  const dir = join(T, 'replay');
  mkdirSync(dir);
  const file = join(dir, 'facts.json');
  writeFileSync(file, JSON.stringify(CASES.map(([, f]) => f)));
  const tree = () => readdirSync(T, { recursive: true }).sort();
  const before = tree();
  const r = spawnSync(process.execPath, [BIN, 'replay', file], { encoding: 'utf8', env: { ...process.env, PATH: fakes } });
  const got = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  CASES.forEach(([name, , want], i) => t(`replay: ${name}`, got.slice(2 * i, 2 * i + 2).map((d) => (d.state === 'due' ? 'due' : d.reason)), want));
  t('AC1 what is due is the review of that commit', got[0], { key: 'T-1', activity: 'review', state: 'due', head: SHA });
  t('each one held says why', got.filter((d) => d.state === 'held').every((d) => typeof d.why === 'string' && d.why !== ''), true);
  t('AC3 the replay called no command and wrote nothing', [r.status, existsSync(called), JSON.stringify(tree()) === JSON.stringify(before)], [0, false, true]);
  t('a replay of no file is a usage error', spawnSync(process.execPath, [BIN, 'replay']).status, 2);
}

// ---- one run under its claim -----------------------------------------------------------------------------
const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
let n = 0;
// A ticket's worktree on feat/T-<n>, one commit past origin/main, with an untracked-by-git secret beside it.
function repo() {
  const at = join(T, `repo${++n}`), origin = join(at, 'origin.git'), wt = join(at, 'wt'), state = join(at, 'state');
  for (const d of [at, wt, state, join(state, 'workers'), join(at, 'ledger')]) mkdirSync(d, { recursive: true });
  git(at, 'init', '-q', '--bare', origin);
  git(wt, 'init', '-q', '-b', 'main');
  writeFileSync(join(wt, '.gitignore'), '.env\n');
  git(wt, 'add', '.'); git(wt, 'commit', '-q', '-m', 'base');
  git(wt, 'remote', 'add', 'origin', origin);
  git(wt, 'push', '-q', 'origin', 'main'); git(wt, 'fetch', '-q', 'origin');
  git(wt, 'checkout', '-q', '-b', `feat/T-${n}`);
  writeFileSync(join(wt, 'work.txt'), 'the work\n');
  git(wt, 'add', '.'); git(wt, 'commit', '-q', '-m', 'work');
  writeFileSync(join(wt, '.env'), 'KEY=x\n');
  return { at, wt, state, key: `T-${n}`, branch: `feat/T-${n}`, head: git(wt, 'rev-parse', 'HEAD'), ledger: join(at, 'ledger'), lease: join(at, 'lease') };
}
const commit = (r, words = 'more') => { git(r.wt, 'commit', '-q', '--allow-empty', '-m', words); return git(r.wt, 'rev-parse', 'HEAD'); };
const specOf = (r, o = {}) => ({ v: 1, key: r.key, activity: 'review', head: r.head, branch: r.branch, worktree: r.wt, base: 'origin/main', repo: 'acme/widgets', repo_dir: r.ledger, state: r.state, session: `sid-${n}`,
  pool: 'p-1', debit: { weekly: 5 }, owner: 'ben', revision: '7', commands: [], ...o });
const free = (used = 0) => ({ id: 'p-1', windows: [{ window: 'weekly', free: 100 - used, observed_at: new Date(Date.now() - 60_000).toISOString() }] });
const readFor = (r, o = {}) => () => ({ head: branchHead({ repo_dir: r.ledger, worktree: r.wt, branch: r.branch }), revision: '7', pool: free(), slots: { process: 2, test: 1 }, ...o });
// A made-up reviewer: `body`, run in the claimed command with its spec as `s`, sets the answer `got`.
const reviewer = (body = '') => ['--input-type=module', '-e', `import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'; import { execFileSync } from 'node:child_process';
  const s = JSON.parse(readFileSync(process.argv[1], 'utf8')); let got = { answer: 'NO FINDINGS\\nFILES READ: work.txt', said: [] }; ${body}; writeFileSync(s.out, JSON.stringify(got));`];
const go = (r, { spec = {}, body = '', facts: f = {} } = {}) => runActivity(specOf(r, spec), { dir: r.lease, read: readFor(r, f), command: [process.execPath, ...reviewer(body)] });
const last = (r) => readClaims(r.lease).claims.at(-1);
{
  const r = repo();
  const seen = join(r.at, 'seen.json');
  const ran = await go(r, { body: `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ files: readdirSync(s.snap).sort(), head: execFileSync('git', ['-C', s.snap, 'rev-parse', 'HEAD', 'origin/main'], { encoding: 'utf8' }).trim().split('\\n'), snap: s.snap }))` });
  const saw = JSON.parse(readFileSync(seen, 'utf8'));
  t('a review of an unmoved head is answered, once, under a claim that ends done', [ran, answerAt(r.state, r.key, 'review', r.head)?.answer.split('\n')[0], last(r).outcome, last(r).read_only], [{ ok: true }, 'NO FINDINGS', 'done', true]);
  t('it read a snapshot of the tracked files at that commit, with the base beside it', [saw.files, saw.head], [['.git', '.gitignore', 'work.txt'], [r.head, git(r.wt, 'rev-parse', 'origin/main')]]);
  t('AC3 the worktree and its branch are as they were, and the snapshot is gone', [git(r.wt, 'status', '--porcelain'), git(r.wt, 'rev-parse', 'HEAD') === r.head, existsSync(saw.snap)], ['', true, false]);
  t('the whole of its share counts as spent', last(r).spend, { weekly: 5 });
  t('AC3 the same review at the same commit is not run again', (await go(r)).why.includes('already did this'), true);
  const next = commit(r);
  t('AC2 its answer is none at any other commit', [answerAt(r.state, r.key, 'review', next), answerAt(r.state, r.key, 'checks', r.head)], [null, null]);
}
{
  const r = repo();
  const ran = await go(r, { body: `execFileSync('git', ['-C', ${JSON.stringify(r.wt)}, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'moved'])` });
  const moved = git(r.wt, 'rev-parse', 'HEAD');
  t('AC2 a head that moved while the review ran: its answer is not taken', [ran.ok, ran.why.includes('its answer is not taken'), answerAt(r.state, r.key, 'review', r.head), answerAt(r.state, r.key, 'review', moved)], [false, true, null, null]);
  t('AC2 and the claim still holds the branch until it is reconciled', [last(r).state, claimOn({ repo: 'acme/widgets', branch: r.branch }, { dir: r.lease })?.ticket], ['running', r.key]);
  recover({ dir: r.lease, now: () => Date.now() + 5 * 60_000, evidence: () => ({ run: 'gone' }) });
  t('then ends with no result, its share still counted', [last(r).state, last(r).outcome, last(r).spend], ['ended', 'abandoned', { weekly: 5 }]);
}
{
  const r = repo();
  // While the review runs, its claim lapses and is reconciled, and another run takes the branch at the same commit.
  const store = JSON.stringify(join(r.lease, 'claims', 'claims.json'));
  const ran = await go(r, { body: `const c = JSON.parse(readFileSync(${store}, 'utf8')); Object.assign(c.claims[0], { state: 'ended', ended_at: new Date().toISOString(), outcome: 'abandoned', spend: { weekly: 5 } }); c.epoch += 1; c.claims.push({ ...c.claims[0], id: 'C-other', epoch: c.epoch, session: 'sid-other', activity: 'build', state: 'running', read_only: undefined }); writeFileSync(${store}, JSON.stringify(c))` });
  t('AC2 a claim that passed to another run: the late answer is not taken', [ran.ok, ran.why.includes('its answer is not taken'), answerAt(r.state, r.key, 'review', r.head), last(r).id], [false, true, null, 'C-other']);
}
{
  const r = repo();
  const other = reserve({ ...specOf(r), ticket: r.key, activity: 'build', session: 'sid-build', runs: join(r.at, 'runs'), slots: { process: 1, test: 0 } }, { read: readFor(r), dir: r.lease });
  acknowledge(other.token, { dir: r.lease });
  const ran = await go(r, { body: 'process.exit(9)' });
  t('AC2 a branch another run holds starts nothing', [ran.ok, ran.why.includes('is held by'), existsSync(join(r.state, 'independent'))], [false, true, false]);
}
for (const [name, opt, why] of [
  ['a branch that moved before it started', { facts: { head: 'b'.repeat(40) } }, 'is at bbbbbbbbb'],
  ['a pool with less left than its share', { facts: { pool: free(97) } }, '3 left in its weekly window'],
  ['a pool nobody has read', { facts: { pool: null } }, 'pool p-1 has no reading'],
  ['no worker slot', { facts: { slots: { process: 0, test: 1 } } }, '0 of 0 process slots'],
]) {
  const r = repo();
  const ran = await go(r, { ...opt, body: 'process.exit(9)' });
  t(`AC3 ${name}: refused, and nothing runs`, [ran.ok, ran.why.includes(why), readClaims(r.lease).claims.length, existsSync(join(r.state, 'independent'))], [false, true, 0, false]);
}
{
  const r = repo();
  const none = await go(r, { body: 'got = { answer: null, why: "the login is at its limit" }' });
  t('a call that gave no answer records none, and says why', [none, answerAt(r.state, r.key, 'review', r.head)], [{ ok: false, why: 'the login is at its limit' }, null]);
  const gone = repo();
  const bad = await go(gone, { spec: { base: 'origin/no-such' } });
  t('a snapshot that cannot be made gives its claim back with nothing spent', [bad.ok, bad.why.includes('its snapshot could not be made'), last(gone).outcome, last(gone).spend], [false, true, 'denied', {}]);
}
{
  const r = repo();
  const ran = await go(r, { spec: { activity: 'checks', pool: null, debit: {}, owner: null, revision: 'no-model', commands: [{ dir: '.', cmd: 'true' }] }, body: "got = { answer: 'passed', passed: true, commands: ['true'] }", facts: { pool: undefined, revision: 'no-model' } });
  t('checks hold a claim with no pool, a test slot and nothing spent', [ran, last(r).pool, last(r).slots, last(r).spend], [{ ok: true }, null, { process: 1, test: 1 }, {}]);
}

// The claimed command itself, codex a fake that runs what its sandbox command names, or fails its probe.
{
  const r = repo(), bin = join(r.at, 'bin'), locks = join(r.at, 'locks'), calls = join(r.at, 'codex.log');
  mkdirSync(bin); mkdirSync(locks);
  const codex = (probe) => { writeFileSync(join(bin, 'codex'), `#!/bin/sh\necho "$1 home=$HOME" >> "${calls}"\nwhile [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done; shift\ncase "$*" in *desk-sandbox-probe*) for a; do prev=$last; last=$a; done; ${probe}; exit 0;; esac\nexec "$@"\n`); chmodSync(join(bin, 'codex'), 0o755); };
  const work = (o) => {
    const file = join(r.at, 'work.json'), out = join(r.at, 'work.out');
    writeFileSync(file, JSON.stringify({ ...specOf(r), snap: r.wt, out, ...o }));
    const ran = spawnSync(process.execPath, [BIN, 'work', file], { encoding: 'utf8', cwd: r.wt, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_LOCK_DIR: locks, SECRET_KEY: 'sk-x' } });
    return [ran.status, JSON.parse(readFileSync(out, 'utf8'))];
  };
  const checks = (...cmds) => work({ activity: 'checks', commands: cmds.map((cmd) => ({ dir: '.', cmd })) });
  codex(': > "$prev"; echo wrote');
  t('checks that pass are an answer', checks('test -f work.txt', 'test -z "$SECRET_KEY"'), [0, { answer: 'passed', passed: true, commands: ['test -f work.txt', 'test -z "$SECRET_KEY"'] }]);
  const [, failed] = checks('true', 'echo broke; exit 3');
  t('and so is one that fails, with its output', [failed.passed, failed.answer.startsWith('`echo broke; exit 3` exited 3:'), failed.answer.includes('broke')], [false, true, true]);
  t('each ran in the sandbox, with none of this HOME', readFileSync(calls, 'utf8').trim().split('\n').every((l) => l.startsWith('sandbox home=') && !l.endsWith(`home=${process.env.HOME}`)), true);
  {
    // The whole run, its command and test lock the real ones: the lock's caller watch is still up as the check ends.
    const was = { PATH: process.env.PATH, DESK_LOCK_DIR: process.env.DESK_LOCK_DIR };
    Object.assign(process.env, { PATH: `${bin}:${was.PATH}`, DESK_LOCK_DIR: locks });
    const run = (cmd, o = {}) => runActivity(specOf(r, { activity: 'checks', pool: null, debit: {}, owner: null, revision: 'no-model', commands: [{ dir: '.', cmd }], ...o }), { dir: r.lease, read: readFor(r, { pool: undefined, revision: 'no-model' }) });
    t('one stopped at its time limit is no answer, though the lock gives it an exit code', await run('echo begun; sleep 90; true', { checks_ms: 4000 }), { ok: false, why: '`echo begun; sleep 90; true` was cut off' });
    // The process that made the run is this one, and is still up.
    recover({ dir: r.lease, now: () => Date.now() + 5 * 60_000, evidence: (c) => ({ run: runningOf(c, { self: process.pid }) }) });
    t('and nothing it started is left to hold the branch', [last(r).state, last(r).outcome], ['ended', 'abandoned']);
    const ran = await run('sleep 1');
    for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    t('checks run through their claim and the test lock are answered', [ran, answerAt(r.state, r.key, 'checks', r.head)?.passed], [{ ok: true }, true]);
  }
  const profile = (key) => readFileSync(join(r.state, 'codex-checks', `${key}.codex-home`, 'config.toml'), 'utf8');
  const own = profile(`${r.key}.independent`);
  checksBox({ key: 'T-other', wt: r.wt, state: r.state, paths: {}, run: () => ({ ok: true, out: 'wrote' }) });
  t('another ticket\'s sandbox leaves this one\'s limits as they were, and neither can write its own', [profile(`${r.key}.independent`) === own, own.includes(`${r.key}.independent.run"`), own.includes('codex-home')], [true, true, false]);
  codex(': > "$prev"; : > "$last"');
  t('a sandbox that lets a write out runs no check, and that is no answer', (([, x]) => [x.answer, typeof x.why])(checks('true')), [null, 'string']);
  writeFileSync(calls, '');
  writeFileSync(CONFIG, '## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `codex-review` | x | `yes` | `no` |\n');
  t('AC3 a review config §3 refuses reaches no codex call', [work({ activity: 'review' }), readFileSync(calls, 'utf8')], [[0, { answer: null, why: 'codex-exec: config §3 codex-review is no' }], '']);
  setMode('on');
}

// The review call itself, on the fake codex of desk_codex_setup.mjs, in a repo with a bar of its own.
{
  const r = repo(), out = join(r.at, 'work.out'), file = join(r.at, 'work.json');
  mkdirSync(join(r.wt, 'docs'));
  writeFileSync(join(r.wt, 'docs', 'bar.md'), 'the bar\n');
  writeFileSync(file, JSON.stringify({ ...specOf(r), snap: r.wt, out }));
  const ask = (said, name, bar) => {
    fake.mode(said);
    const cfg = fake.config(name, '`none`', `\n## 4. Conventions\n| Field | Value |\n|---|---|\n| Review bar | \`${bar}\` |\n`);
    spawnSync(process.execPath, [BIN, 'work', file], { cwd: r.wt, env: fake.env(cfg) });
    return JSON.parse(readFileSync(out, 'utf8'));
  };
  const named = (path) => fake.argv().at(-1).includes(`by the bar in ${path} and`);
  t('an answer in bold is one, as every reader of the format takes it', ask('clean', 'own-bar', 'docs/bar.md').answer, '**NO FINDINGS**\nFILES READ: a.js');
  t('the review is by the bar config §4 names, at that commit', named(join(r.wt, 'docs', 'bar.md')), true);
  t('an answer in neither form is none', ask('answer', 'no-bar', 'default').answer, null);
  t('and with no bar of its own the installed one is named', named(INSTALLED_BAR), true);
  rmSync(INSTALLED_BAR);
  t('with none anywhere there is no answer, and it says so', ask('clean', 'none', 'default').why, `there is no review bar: looked for ${INSTALLED_BAR}`);
}

// ---- the pass's step --------------------------------------------------------------------------------------
// One start on record, by `runner`, whose log's init event names `model`, or that logged none.
const runsLine = (r, runner, model = runner === 'claude' ? 'claude-opus-5-5' : null) => {
  writeFileSync(join(r.state, 'workers', `${r.key}.runs.jsonl`), `${JSON.stringify({ ticket: r.key, session: 's', desk_commit: 'c', runner })}\n`);
  mkdirSync(join(r.state, 'logs'), { recursive: true });
  writeFileSync(join(r.state, 'logs', `${r.key}.log`), model ? `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model, tools: [] })}\n` : '');
};
const row = (r, o = {}) => ({ key: r.key, state: 'triaged', handoff: 'pending', handoff_stage: '4b', worktree: r.wt, branch: r.branch, ...o });
const GRANTED = { review: null, checks: null };
function step(r, tickets, { reads = {}, hold = { type: 'seven_day' }, full = () => false } = {}) {
  const started = [];
  const lines = independentStep({ state: r.state, main: r.at, DEFAULT_BRANCH: 'main', bootMs: null }, { tickets, hold, full, repo: 'acme/widgets', repoDir: r.ledger },
    { reads: { mode: () => 'on', grants: () => GRANTED, reviewer: () => REVIEWER, commands: () => ({ items: [{ dir: '.', cmd: 'true' }] }), ...reads }, start: (ctx, s) => started.push(s) });
  return { started, lines };
}
{
  const r = repo();
  runsLine(r, 'claude');
  const { started, lines } = step(r, [row(r)]);
  t('AC1 a pass a limit holds starts one review, of the commit the worktree is at', [started.length, started[0].activity, started[0].head === r.head, started[0].pool, started[0].debit], [1, 'review', true, 'p-1', { weekly: 5 }]);
  t('and says so', lines, [`independent activity: started ${r.key}'s Codex review on pro at ${r.head.slice(0, 9)}, while its coding session waits`]);
  const both = repo();
  runsLine(both, 'claude');
  t('two tickets are due and one starts', step(r, [row(r), row(both)]).started.length, 1);
  const shadow = step(r, [row(r)], { reads: { mode: () => 'shadow' } });
  t('at shadow it is only said', [shadow.started.length, shadow.lines[0].startsWith('independent activity (shadow): would start')], [0, true]);
  t('off, or with no limit on coding, nothing is read or said', [step(r, [row(r)], { reads: { mode: () => 'off' } }), step(r, [row(r)], { hold: null })], [{ started: [], lines: [] }, { started: [], lines: [] }]);
  t('a step that fails says so and starts nothing', step(r, [row(r)], { reads: { reviewer: () => { throw new Error('no login file'); } } }), { started: [], lines: ['independent activity: not run (no login file)'] });
  for (const [name, o, opt] of [
    ['a held fix', { fix: { kind: 'review', pr: 1 } }, {}],
    ['a held resume', { handoff: null, resume: 'usage' }, {}],
    ['a repo with neither grant', {}, { reads: { grants: () => ({ review: 'no', checks: 'no' }) } }],
    ['a computer with no room', {}, { full: () => true }],
  ]) {
    let asked = 0;
    const s = step(r, [row(r, o)], { ...opt, reads: { ...opt.reads, reviewer: () => { asked += 1; return REVIEWER; } } });
    t(`AC3 ${name}: nothing starts, and no login is asked`, [s.started.length, asked], [0, 0]);
  }
  runsLine(r, 'codex');
  t('a branch Codex built has its checks run, never a Codex review', step(r, [row(r)]).started.map((s) => [s.activity, s.pool]), [['checks', null]]);
  runsLine(r, 'claude', 'gpt-6.1-sol');
  t('nor does one an OpenAI model wrote through the claude command line', step(r, [row(r)]).started.map((s) => s.activity), ['checks']);
  runsLine(r, 'claude', null);
  t('who built it comes from the model each start confirmed and the queue', [buildersOf(r.state, row(r)), buildersOf(r.state, row(r, { codex_built: { n: 1 } })), buildersOf(r.state, { key: 'none' })], [['unknown'], ['unknown', 'codex'], []]);
  writeFileSync(join(r.wt, 'loose.txt'), 'x');
  t('a worktree with loose work is not frozen', [frozenHead(r.wt, r.branch).sha, step(r, [row(r)]).started.length], [null, 0]);
}

// A start its claim refuses, through the command line as a pass starts it: this computer has no Models snapshot.
{
  const r = repo();
  runsLine(r, 'claude');
  const start = (o) => { const f = join(r.at, 'spec.json'); writeFileSync(f, JSON.stringify(specOf(r, o))); return spawnSync(process.execPath, [BIN, 'run', f], { encoding: 'utf8' }); };
  const ran = start();
  const file = join(r.state, 'independent', `${r.key}.review.refused.json`);
  const refused = JSON.parse(readFileSync(file, 'utf8'));
  t('a review refused before it started is recorded, and is no try', [ran.status, refused.head === r.head, refused.why !== '' && ran.stdout.includes(refused.why), existsSync(join(r.state, 'independent', `${r.key}.runs.jsonl`))], [1, true, true, false]);
  t('so the next pass starts what else is due', step(r, [row(r)]).started.map((s) => s.activity), ['checks']);
  const none = step(r, [row(r)], { reads: { commands: () => ({ why: 'unset' }) } });
  t('or says why nothing is', [none.started.length, none.lines[0].includes(refused.why)], [0, true]);
  writeFileSync(file, JSON.stringify({ ...refused, at: new Date(Date.now() - 31 * 60_000).toISOString() }));
  t('and it is started again after half an hour', step(r, [row(r)]).started.map((s) => s.activity), ['review']);
  writeFileSync(file, JSON.stringify({ ...refused, head: 'b'.repeat(40) }));
  t('or at once at another commit', step(r, [row(r)]).started.map((s) => s.activity), ['review']);
  start({ activity: 'checks', pool: null, debit: {}, owner: null, revision: 'no-model', base: 'origin/no-such', commands: [{ dir: '.', cmd: 'true' }] });
  t('checks refused before they started are recorded too', existsSync(join(r.state, 'independent', `${r.key}.checks.refused.json`)), true);
}

// The reviews subscription: Codex or nothing, in a pool this computer has a reading of.
{
  const pick = { runner: 'codex', dead: null, wait: null, sub: { tool: 'codex', name: 'pro' } };
  const ent = (o = {}) => ({ pool_id: 'p-1', subscription: { kind: 'codex', name: 'pro' }, held: [], ...o });
  const models = (o = {}, e = {}, unit = 'percent') => () => ({ state: 'current', rev: 7, routes: [{ harness: 'codex', path: 'openai/x', model: { release: 'gpt-6.1-sol' }, catalogue_held: [], entitlements: [ent(e)], ...o }], pools: [{ id: 'p-1', windows: [{ window: 'weekly', unit }] }] });
  const ask = (o = {}) => reviewerNow({ pick, owner: 'ben', models: models(), model: 'gpt-6.1-sol', ...o });
  t('a listed Codex login with a route and a read pool may review', ask(), REVIEWER);
  t('AC3 every other one is held, and none falls to a paid route', [
    ask({ pick: { ...pick, wait: { why: 'at its limit', until: 1 } } }), ask({ pick: { ...pick, runner: 'claude' } }), ask({ pick: { ...pick, sub: null } }), ask({ model: null }), ask({ owner: null }),
    ask({ models: () => ({ state: 'absent' }) }), ask({ model: 'gpt-6.1-luna' }), ask({ models: models({}, { held: ['pool_unread'] }) }), ask({ models: models({ catalogue_held: ['retired'] }) }), ask({ models: models({}, {}, 'tokens') }),
  ].map((x) => typeof x.why === 'string' && !x.pool), Array(10).fill(true));
}

// The facts as the pass reads them, with none stood in for: a scratch config, a Codex login signed in under the
// scratch home, a fake codex that only prints its help, and a Models snapshot of that login's pool.
{
  const r = repo();
  runsLine(r, 'claude');
  const codexDir = join(process.env.HOME, '.codex'), bin = join(T, 'fake-codex');
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(bin);
  const cliAt = (flags) => { writeFileSync(join(bin, 'codex'), `#!/bin/sh\ncase "$1" in --version) echo 'codex-cli 0.180.0' ;; *) echo 'Usage: codex exec ${flags.join(' ')}' ;; esac\n`); chmodSync(join(bin, 'codex'), 0o755); };
  cliAt(POLICY_FLAGS.codex);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const configured = (o = {}) => writeFileSync(CONFIG, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n`
    + `| \`autopilot-workers\` | Workers | \`yes\` | \`${o.workers ?? 'yes'}\` |\n| \`codex-review\` | Codex | \`yes\` | \`${o.review ?? 'yes'}\` |\n\n`
    + `## 3b. Limits\n| Field | Value |\n|---|---|\n| Independent activity during a hold | \`on\` |\n| Codex review | \`finder=gpt-6.1-sol:low\` |\n${o.checks ? `\n## 4. Commands\n| Field | Value |\n|---|---|\n| Pre-push checks | \`${o.checks}\` |\n` : ''}`);
  t('a scratch Models snapshot is put in force', publish('ben', codexSnapshot('ben')()).problems, []);
  const real = (over = {}, o = {}) => {
    configured(o);
    const started = [];
    const lines = independentStep({ state: r.state, main: r.at, DEFAULT_BRANCH: 'main', bootMs: null, ...over }, { tickets: [row(r, { session_id: `sid-real-${process.pid}` })], hold: { type: 'seven_day' }, full: () => false, repo: 'acme/widgets', repoDir: r.ledger },
      { start: (ctx, spec) => started.push(spec) });
    return { started: started.map((s) => [s.activity, s.pool, s.revision]), line: lines[0] };
  };
  t('with nothing in the way the review starts, on the login\'s own pool', real().started, [['review', POOL, '1']]);
  const none = (name, got, why) => t(`${name}: nothing starts, and the line says why`, [got.started, got.line.includes(why)], [[], true]);
  none('a config permission that is refused', real({}, { workers: 'no', checks: 'true' }), 'config §3 autopilot-workers is "no"');
  t('one refused for reviews alone leaves the checks', real({}, { review: 'no', checks: 'true' }).started.map((s) => s[0]), ['checks']);

  const live = spawn('/bin/sh', ['-c', 'sleep 600; :', 'claude', '--resume', `sid-real-${process.pid}`], { stdio: 'ignore', detached: true });
  none('a last session that still runs', real({}, { checks: 'true' }), `still runs session sid-real-${process.pid}`);
  const ended = new Promise((done) => { live.on('exit', done); });
  process.kill(-live.pid, 'SIGKILL');
  await ended;

  const blocked = join(codexDir, '.desk-model-mismatch');
  writeFileSync(blocked, 'blocked\n');
  none('a login blocked for another model', real(), 'review (Worker held');
  rmSync(blocked);
  cliAt(POLICY_FLAGS.codex.slice(1));
  none('a codex that lacks a flag desk passes', real(), `does not accept ${POLICY_FLAGS.codex[0]}`);
  cliAt(POLICY_FLAGS.codex);

  const asked = [];
  const poolHeld = (sub) => { asked.push(sub); return 'another computer owns it'; };
  none('a login whose account another computer owns', real({ poolHeld }), 'review (another computer owns it)');
  t('it is asked of the reviews login, by its folder', [asked[0]?.tool, asked[0]?.dir], ['codex', codexDir]);
  t('and its checks still start', real({ poolHeld }, { checks: 'true' }).started.map((s) => s[0]), ['checks']);
  process.env.PATH = path;
  setMode('on');
}

// ---- what Stage 4b is told -------------------------------------------------------------------------------
{
  const r = repo(), tk = row(r);
  await go(r);
  const data = { verification: ['suite passed'], seats: [] };
  const told = () => withAnswers(r.state, tk, '4b', data);
  t('Stage 4b is given the answer as a codex seat at that commit', [told().seats.length, told().seats[0].startsWith(`codex: ran at ${r.head}`), told().verification], [1, true, ['suite passed']]);
  t('no other stage is', withAnswers(r.state, tk, '7', data) === data, true);
  setMode('off');
  t('rolled back, the answer is not used and the ticket\'s review is still to do', told(), data);
  setMode('on');
  commit(r, 'after the review');
  t('AC2 nor once the head has moved', told().seats, []);
}
{
  const r = repo();
  const live = reserve({ ...specOf(r), ticket: r.key, runs: join(r.at, 'runs'), slots: { process: 1, test: 0 }, read_only: true }, { read: readFor(r) });
  acknowledge(live.token);
  t('its coding session waits while the review runs', [independentWait(row(r), 'Acme/Widgets')?.includes('review at'), independentWait(row(r, { branch: 'other' }), 'acme/widgets')], [true, null]);
  const slug = r.ledger.split('/').at(-1);
  const q = (o) => () => [{ slug, q: { tickets: { [r.key]: { key: r.key, ...o } } } }];
  const session = readClaims().claims.find((c) => c.branch === r.branch && c.state === 'running').session;
  t('the slot its claim holds is counted for its repo alone, and not beside its own running ticket', [
    claimSlots(slug, { queues: q({ state: 'triaged', session_id: session }) }), claimSlots('acme__other', { queues: q({}) }), claimSlots(slug, { queues: q({ state: 'running', session_id: session }) })], [1, 0, 0]);
  t('with no claim nothing is read', claimSlots(slug, { dir: join(T, 'no-claims'), queues: () => { throw new Error('read'); } }), 0);
  t('and one review at a time runs on this computer', (() => { const b = repo(); runsLine(b, 'claude'); const s = step(b, [row(b)]); return [s.started.length, s.lines[0].includes(`(${r.key} review, running)`)]; })(), [0, true]);
  setMode('off');
  t('rolled back, no coding session waits on one', independentWait(row(r), 'acme/widgets'), null);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
