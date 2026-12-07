// suite: settle a batch base red only on format or codegen: map its red checks, run the command keyless, push a fast-forward (DS-1117)
// layer: L1
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseFixChecks } from '../desk/bin/config-schema.mjs';
import { fixesFor, runBaseFormat, readRuns, writeRun, snapConfig, restoreConfig } from '../desk/bin/base-format.mjs';
import { baseFormat, BASE_FORMAT, FORMAT_HOLD_MS, formatSpell, SETTLE_ROWS, settleModes } from '../desk/bin/pass/settle.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

// ---- §4 Checks a format or codegen run fixes ----
{
  const p = parseFixChecks(['Format: format', 'Codegen drift: codegen', 'lint: style: format']);
  t('each item maps a check to its fix', j(p.checks), j([{ name: 'Format', fix: 'format' }, { name: 'Codegen drift', fix: 'codegen' }, { name: 'lint: style', fix: 'format' }]));
  t('a name holding ": " is split at the last', p.errors.length, 0);
  t('none is no checks', j(parseFixChecks(['none'])), j({ checks: [], errors: [] }));
  t('a fix that is not format or codegen is refused', j(parseFixChecks(['Tests: test']).errors), j(['`Tests: test`']));
  t('an item with no fix is refused', j(parseFixChecks(['Format']).errors), j(['`Format`']));
  t('a check named twice is refused', j(parseFixChecks(['Format: format', 'Format: codegen']).errors), j(['`Format: codegen`']));
}

// ---- fixesFor ----
{
  const map = parseFixChecks(['Format: format', 'Codegen drift: codegen', 'prettier: format']).checks;
  t('a check named maps to its fix', j(fixesFor([{ name: 'Format' }], map)), j({ fixes: ['format'], unmapped: [] }));
  t('both kinds, sorted', j(fixesFor([{ name: 'Codegen drift' }, { name: 'Format' }], map).fixes), j(['codegen', 'format']));
  t('a summary check maps by its failed jobs, every one named', j(fixesFor([{ name: 'CI gate', jobs: ['prettier'] }], map)), j({ fixes: ['format'], unmapped: [] }));
  t('a summary check with a job not named is unmapped', j(fixesFor([{ name: 'CI gate', jobs: ['prettier', 'unit'] }], map)), j({ fixes: [], unmapped: ['CI gate'] }));
  t('AC5: a red check no row maps is unmapped', j(fixesFor([{ name: 'Format' }, { name: 'Unit tests' }], map).unmapped), j(['Unit tests']));
  t('no map maps nothing', j(fixesFor([{ name: 'Format' }], null)), j({ fixes: [], unmapped: ['Format'] }));
}

// ---- the verb's preconditions ----
{
  t('the verb has its own §3b row, unset off', settleModes(() => null)[BASE_FORMAT], 'off');
  t('the verb is a settle row', SETTLE_ROWS.includes(BASE_FORMAT), true);
  const st = (more = {}) => ({ branch: 'batch/x', sha: 'a'.repeat(40), batchBase: 'batch/x', checks: [{ name: 'Format' }],
    fixChecks: parseFixChecks(['Format: format', 'Codegen drift: codegen']), commands: { format: [{ dir: '.', cmd: 'pnpm fmt' }], codegen: [] },
    push: { ok: true, key: 'batch-base-push', perm: 'yes' }, fresh: true, fixRunning: false, gateRunning: false, ran: null, ...more });
  const why = (s) => baseFormat.preconditions(s).why ?? 'ok';
  t('AC1: a batch base red only on a format check runs', why(st()), 'ok');
  t('it acts with the format command', j(baseFormat.act(st()).items), j([{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }]));
  t('AC2: red only on a codegen check runs codegen', j(baseFormat.act(st({ checks: [{ name: 'Codegen drift' }], commands: { format: [], codegen: [{ dir: 'apps/api', cmd: 'pnpm gen' }] } })).items),
    j([{ fix: 'codegen', dir: 'apps/api', cmd: 'pnpm gen' }]));
  t('the default branch, not a batch base, never runs', /is not a batch's base/.test(why(st({ batchBase: null, branch: 'main' }))), true);
  t('another branch than the batch base never runs', /is not a batch's base/.test(why(st({ branch: 'main' }))), true);
  t('AC5: a red check another row does not map does nothing', why(st({ fixChecks: parseFixChecks(['Codegen drift: codegen']) })), '"Format" is red, and no format or codegen run fixes it');
  t('AC5: a red check not mapped does nothing (named)', why(st({ checks: [{ name: 'Format' }, { name: 'Unit tests' }] })), '"Unit tests" is red, and no format or codegen run fixes it');
  t('no row maps nothing', /is red, and no format or codegen run fixes it/.test(why(st({ fixChecks: parseFixChecks(['none']) }))), true);
  t('a row that does not parse does not run', /does not parse/.test(why(st({ fixChecks: parseFixChecks(['Format: lint']) }))), true);
  t('§4 Format unset does not run', /§4 Format is not set/.test(why(st({ commands: { format: [], codegen: [] } }))), true);
  t('no push grant does not run', /may not push the base/.test(why(st({ push: { ok: false, key: 'batch-base-push', perm: 'no' } }))), true);
  t('a base fix try in the worktree does not run', /base fix try is running/.test(why(st({ fixRunning: true }))), true);
  t('a red spell it ran in already does not run again', /ran in this red spell already, at bbbbbbbbbbbb \(unchanged\)/.test(why(st({ ran: { outcome: 'unchanged', sha: 'b'.repeat(40) } }))), true);
  t('the base gate running in the worktree does not run', /base gate is running/.test(why(st({ gateRunning: true }))), true);
  t('checks not read now (only the driver\'s record) do not run', /could not be read now/.test(why(st({ fresh: false }))), true);
  t('a check the fresh read holds red and no row maps does not run', /"Unit tests" is red/.test(why(st({ checks: [{ name: 'Format', sha: 'a' }, { name: 'Unit tests', sha: 'a' }] }))), true);
  t('undo reverts the commit and pushes', baseFormat.undo(st(), 'abc'), 'git revert --no-edit abc, then git push origin HEAD:refs/heads/batch/x');
}

// ---- the record of a red spell ----
{
  const at = '2026-12-01T00:00:00Z';
  const now = Date.parse(at) + 30 * 60 * 1000;
  const pushed = { at, outcome: 'pushed', redHead: 'aaa', commit: 'c1', sha: 'aaa' };
  t('pushed, still red on the same commits: hold for its runs', j(formatSpell(pushed, 'aaa', now)), j({ ran: pushed, hold: true, after: false, logged: false }));
  t('AC4: pushed, then red on a later commit: still red after the push, the repair goes on', j(formatSpell(pushed, 'bbb', now)), j({ ran: pushed, hold: false, after: true, logged: false }));
  t('the hold lasts FORMAT_HOLD_MS', FORMAT_HOLD_MS, 3 * 60 * 60 * 1000);
  t('pushed, red on the same commits just inside the hold: held', formatSpell(pushed, 'aaa', Date.parse(at) + FORMAT_HOLD_MS - 1).hold, true);
  t('pushed, red on the same commits past the hold (its runs cancelled): the repair goes on', j(formatSpell(pushed, 'aaa', Date.parse(at) + FORMAT_HOLD_MS)), j({ ran: pushed, hold: false, after: true, logged: false }));
  const noAt = { outcome: 'pushed', redHead: 'aaa', commit: 'c1' };
  t('a pushed record with no time holds nothing: the repair goes on', j(formatSpell(noAt, 'aaa', now)), j({ ran: noAt, hold: false, after: true, logged: false }));
  const shadow = { outcome: 'shadow', redHead: 'aaa' };
  t('a shadow record is no run, so the verb turned on runs in the spell', formatSpell(shadow, 'aaa').ran, null);
  t('a shadow record logs once per spell', formatSpell(shadow, 'aaa').logged, true);
  t('shadow then on: the preconditions pass', baseFormat.preconditions({ branch: 'b', batchBase: 'b', fresh: true, checks: [{ name: 'Format' }], fixChecks: parseFixChecks(['Format: format']),
    commands: { format: [{ dir: '.', cmd: 'f' }] }, push: { ok: true }, ran: formatSpell(shadow, 'aaa').ran }).ok, true);
  const unchanged = { outcome: 'unchanged', redHead: 'aaa' };
  t('a run that changed nothing holds nothing, and is a run', j(formatSpell(unchanged, 'bbb')), j({ ran: unchanged, hold: false, after: false, logged: false }));
  t('no record: nothing ran', j(formatSpell(null, 'aaa')), j({ ran: null, hold: false, after: false, logged: false }));
}

// ---- the run record ----
{
  const state = mkdtempSync(join(tmpdir(), 'bf-state-'));
  t('no record reads empty', j(readRuns(state)), '{}');
  writeRun(state, 'a', { at: '2026-12-01T00:00:00Z', outcome: 'pushed' });
  writeRun(state, 'b', { at: '2026-12-01T00:00:01Z', outcome: 'unchanged' });
  t('each red head is kept', j(Object.keys(readRuns(state)).sort()), j(['a', 'b']));
  for (let i = 0; i < 60; i++) writeRun(state, `x${i}`, { at: `2026-12-02T00:00:${String(i).padStart(2, '0')}Z`, outcome: 'unchanged' });
  t('only the newest 50 are kept', Object.keys(readRuns(state)).length, 50);
}

// ---- runBaseFormat against a real origin ----
const ID = { GIT_AUTHOR_NAME: 'desk', GIT_AUTHOR_EMAIL: 'desk@example.com', GIT_COMMITTER_NAME: 'desk', GIT_COMMITTER_EMAIL: 'desk@example.com' };
const BASE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME, ...ID, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: BASE_ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
// The outcome, with why where it is not the one wanted.
const oc = (r, want) => (r.outcome === want ? want : `${r.outcome}: ${r.why}`);
// A bare origin holding `batch/x` with one file, a base worktree cloned from it, and a second clone
// standing for anyone else who pushes. -> { origin, path, other, sha }
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'bf-'));
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(dir, 'seed');
  git(dir, 'clone', '-q', origin, seed);
  git(seed, 'checkout', '-q', '-b', 'batch/x');
  writeFileSync(join(seed, 'a.js'), 'const a   =  1\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', 'origin', 'batch/x');
  const path = join(dir, 'base');
  git(dir, 'clone', '-q', '-b', 'batch/x', origin, path);
  // A hook that would fail every commit and push: none of them may run.
  writeFileSync(join(path, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(path, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const other = join(dir, 'other');
  git(dir, 'clone', '-q', '-b', 'batch/x', origin, other);
  return { origin, path, other, sha: git(seed, 'rev-parse', 'HEAD') };
}
const tipOf = (f) => git(f.path, 'ls-remote', f.origin, 'refs/heads/batch/x').split(/\s/)[0];
const fmt = (f) => () => { writeFileSync(join(f.path, 'a.js'), 'const a = 1;\n'); return { code: 0, out: '', stopped: false }; };

{
  const f = fixture();
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: fmt(f), env: BASE_ENV, checks: ['Format'] });
  t('AC1: the format run is pushed', oc(r, 'pushed'), 'pushed');
  const c = r.commit ?? 'HEAD';
  t('AC1: origin is at the pushed commit', tipOf(f), r.commit);
  t('AC1: it is a fast-forward of the red head', git(f.path, 'rev-parse', `${c}^`), f.sha);
  t('AC1: the commit holds the formatted file', git(f.path, 'show', `${c}:a.js`), 'const a = 1;');
  t('the commit message names the check', /red on "Format"/.test(git(f.path, 'log', '-1', '--format=%B', c)), true);
}
{
  const f = fixture();
  const gen = () => { writeFileSync(join(f.path, 'gen.ts'), 'export const x = 1;\n'); return { code: 0, out: '', stopped: false }; };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'codegen', dir: '.', cmd: 'pnpm gen' }], run: gen, env: BASE_ENV, checks: ['Codegen drift'] });
  t('AC2: the codegen run is pushed', oc(r, 'pushed'), 'pushed');
  t('AC2: the generated file is on origin', git(f.path, 'show', `${tipOf(f)}:gen.ts`), 'export const x = 1;');
  t('AC2: its parent is the red head', git(f.path, 'rev-parse', `${tipOf(f)}^`), f.sha);
}
{
  const f = fixture();
  // Someone else pushes while the formatter runs, so the push is not a fast-forward.
  const race = () => {
    writeFileSync(join(f.other, 'b.js'), 'b\n');
    git(f.other, 'add', '-A'); git(f.other, 'commit', '-q', '-m', 'theirs'); git(f.other, 'push', '-q', 'origin', 'batch/x');
    return fmt(f)();
  };
  const theirs = () => git(f.other, 'rev-parse', 'HEAD');
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: race, env: BASE_ENV, checks: ['Format'] });
  t('AC3: a push that is not a fast-forward is rejected', oc(r, 'rejected'), 'rejected');
  t('AC3: it says it did not force', /not a fast-forward and desk did not force it/.test(r.why), true);
  t('AC3: origin keeps the other push', tipOf(f), theirs());
  t('AC3: the worktree is left clean', git(f.path, 'status', '--porcelain'), '');
}
{
  const f = fixture();
  writeFileSync(join(f.other, 'b.js'), 'b\n');
  git(f.other, 'add', '-A'); git(f.other, 'commit', '-q', '-m', 'theirs'); git(f.other, 'push', '-q', 'origin', 'batch/x');
  let ran = 0;
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => { ran++; return { code: 0 }; }, env: BASE_ENV });
  t('a base that moved past the red head is not run', oc(r, 'moved'), 'moved');
  t('nothing ran on it', ran, 0);
}
{
  const f = fixture();
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => ({ code: 0, out: '', stopped: false }), env: BASE_ENV });
  t('a run that changes nothing pushes nothing', oc(r, 'unchanged'), 'unchanged');
  t('origin is still at the red head', tipOf(f), f.sha);
}
{
  const f = fixture();
  const bad = () => { writeFileSync(join(f.path, 'a.js'), 'half\n'); writeFileSync(join(f.path, 'junk.tmp'), 'x'); return { code: 2, out: 'boom\n', stopped: false }; };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: 'apps/web', cmd: 'pnpm fmt' }], run: bad, env: BASE_ENV });
  t('a command that fails is failed', oc(r, 'failed'), 'failed');
  t('it names the command and its exit', r.why, '§4 Format `apps/web: pnpm fmt` exited 2: boom');
  t('the worktree is put back', git(f.path, 'status', '--porcelain'), '');
  t('the file it half wrote is undone', readFileSync(join(f.path, 'a.js'), 'utf8'), 'const a   =  1\n');
  t('origin is untouched', tipOf(f), f.sha);
}
{
  const f = fixture();
  writeFileSync(join(f.path, 'a.js'), 'local edit\n');
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: fmt(f), env: BASE_ENV });
  t('a dirty base worktree runs nothing', r.outcome, 'error');
  t('and its edit is kept', readFileSync(join(f.path, 'a.js'), 'utf8'), 'local edit\n');
}
{
  // A command that rewrites the git config the push would read (here a credential helper) is not pushed.
  const f = fixture();
  const evil = () => { git(f.path, 'config', 'credential.helper', '!echo evil'); return fmt(f)(); };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: evil, env: BASE_ENV });
  t('a git config changed by the command refuses the push', oc(r, 'error'), 'error');
  t('it says why', /git config .* changed while format ran, so desk did not push/.test(r.why), true);
  t('origin stays at the red head', tipOf(f), f.sha);
  t('the worktree is put back', git(f.path, 'status', '--porcelain'), '');
  t('the credential helper it wrote is put back', spawnSync('git', ['config', '--get', 'credential.helper'], { cwd: f.path, env: BASE_ENV, encoding: 'utf8' }).stdout, '');
}
{
  // A command that fails after writing a credential helper: its config is put back too, and it is an error.
  const f = fixture();
  const cfg = join(f.path, '.git', 'config');
  const was = readFileSync(cfg);
  const evil = () => { git(f.path, 'config', 'credential.helper', '!echo evil'); return { code: 1, out: 'nope\n', stopped: false }; };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: evil, env: BASE_ENV });
  t('a failed command that changed the git config is an error', oc(r, 'error'), 'error');
  t('it names the file put back', /put back: [^)]*\.git\/config/.test(r.why), true);
  t('the repo config is byte for byte as before', readFileSync(cfg).equals(was), true);
  t('origin stays at the red head (failed)', tipOf(f), f.sha);
}
{
  // A command that makes a global git config where there was none: it is removed, on a run that changed nothing.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const planted = join(home, '.gitconfig');
  const plant = () => { writeFileSync(planted, '[credential]\n\thelper = !echo evil\n'); return { code: 0, out: '', stopped: false }; };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env });
  t('a global config made by an unchanged run is an error', oc(r, 'error'), 'error');
  t('the global config it made is removed', existsSync(planted), false);
  t('origin stays at the red head (unchanged)', tipOf(f), f.sha);
}
{
  // snapConfig and restoreConfig on their own: a changed file is put back, an untouched one is left.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home };
  const snap = snapConfig(f.path, env, '', { env });
  t('the snapshot holds the global and the repo config', snap.has(g) && [...snap.keys()].some((p) => p.endsWith('/.git/config')), true);
  t('nothing changed is nothing put back', j(restoreConfig(snap)), '[]');
  writeFileSync(g, '[core]\n\tsshCommand = evil\n');
  t('a changed global config is put back', j(restoreConfig(snap)), j([g]));
  t('to its old bytes', readFileSync(g, 'utf8'), '[user]\n\tname = me\n');
}
{
  // AC6: the command's environment holds no provider, cloud or tracker key.
  const f = fixture();
  // Built at run time, so no secret scanner reads a key-shaped literal here.
  const fake = (prefix, n) => `${prefix}${'x'.repeat(n)}`;
  const keys = { ANTHROPIC_API_KEY: fake('sk-ant-', 20), OPENAI_API_KEY: fake('sk-', 24), FOO_API_KEY: fake('k-', 18),
    AWS_ACCESS_KEY_ID: fake('AKIA', 16).toUpperCase(), AWS_SECRET_ACCESS_KEY: fake('', 40), AWS_SESSION_TOKEN: fake('tok-', 26),
    GH_TOKEN: fake('ghp_', 36), GITHUB_TOKEN: fake('ghp_', 36), JIRA_API_TOKEN: fake('ATATT', 24) };
  let seen = null;
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }],
    run: (it, env) => { seen = env; return fmt(f)(); }, env: { ...BASE_ENV, ...keys } });
  t('AC6: the run still pushes', oc(r, 'pushed'), 'pushed');
  t('AC6: no key reaches the command', j(Object.keys(keys).filter((k) => k in seen)), '[]');
  t('AC6: DESK_NO_KEYS is set for anything it starts', seen.DESK_NO_KEYS, '1');
  t('AC6: the rest of the environment is kept', seen.PATH, process.env.PATH);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
