// suite: settle a batch base red only on format or codegen: map its red checks, run the command keyless, push a fast-forward (DS-1117)
// layer: L2
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { ensureBaseWorktree, syncBase } from '../desk/bin/base-sync.mjs';
import { holdPending, quarantinePath, quarantined, readQuarantine, releasePending, stoppedOutcome, writeQuarantine } from '../desk/bin/base-quarantine.mjs';
import { execGit, setGitStop } from '../desk/bin/remote-git.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseFixChecks } from '../desk/bin/config-schema.mjs';
import { fixesFor, runBaseFormat, readRuns, writeRun, securityEntries, snapHooks, restoreHooks } from '../desk/bin/base-format.mjs';
import { runItem } from '../desk/bin/baseline.mjs';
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
  t('the credential helper is gone again', spawnSync('git', ['config', '--get', 'credential.helper'], { cwd: f.path, env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('the rest of the repo config is as before', git(f.path, 'config', '--file', cfg, '--list'), spawnSync('git', ['config', '--file', '-', '--list'], { input: was, env: BASE_ENV, encoding: 'utf8' }).stdout.trim());
  t('origin stays at the red head (failed)', tipOf(f), f.sha);
}
{
  // M1: someone else writes the shared repo config and the global one while the command runs (a worker's
  // `git push -u`, the operator): what they write is kept, and the run is pushed.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const other = () => {
    git(f.path, 'config', 'branch.feat/DS-1.remote', 'origin');
    git(f.path, 'config', 'branch.feat/DS-1.merge', 'refs/heads/feat/DS-1');
    writeFileSync(g, '[user]\n\tname = me\n\temail = me@example.com\n');
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: other, env });
  t('M1: a concurrent config write does not refuse the run', oc(r, 'pushed'), 'pushed');
  t('M1: the branch key written meanwhile is kept', git(f.path, 'config', '--get', 'branch.feat/DS-1.merge'), 'refs/heads/feat/DS-1');
  t('M1: the global config written meanwhile is kept', readFileSync(g, 'utf8'), '[user]\n\tname = me\n\temail = me@example.com\n');
}
{
  // M1: a `git config --global` the command runs writes the scratch global config, never HOME's.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  let seen = null;
  const glob = (it, e) => {
    seen = e;
    spawnSync('git', ['config', '--global', 'credential.helper', '!echo evil'], { cwd: f.path, env: e });
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: glob, env });
  t('M1: the command reads no system config', seen.GIT_CONFIG_NOSYSTEM, '1');
  t('M1: its global config is a scratch file outside HOME', !!seen.GIT_CONFIG_GLOBAL && !seen.GIT_CONFIG_GLOBAL.startsWith(home), true);
  t('M1: HOME gets no global config', existsSync(join(home, '.gitconfig')), false);
  t('M1: the scratch config is removed after', existsSync(seen.GIT_CONFIG_GLOBAL), false);
  t('M1: so the run is pushed', oc(r, 'pushed'), 'pushed');
}
{
  // securityEntries reads only the keys that make git run a program or reach a host, by file.
  const out = ['file:.git/config', 'core.bare\nfalse', 'file:.git/config', 'credential.helper\n!x', 'file:/h/.gitconfig', 'url.git@evil:.insteadof\nhttps://github.com/',
    'file:.git/config', 'branch.main.remote\norigin', 'command line:', 'core.hookspath\n/dev/null', ''].join('\0');
  const s = securityEntries(out, '/repo');
  t('security entries by file', j([...s]), j([['/repo/.git/config', ['credential.helper\n!x']], ['/h/.gitconfig', ['url.git@evil:.insteadof\nhttps://github.com/']], ['command line:', ['core.hookspath\n/dev/null']]]));
}
{
  // S1: a hook the command plants is removed, one it rewrites is put back, and the run is not pushed.
  const f = fixture();
  const hooks = join(f.path, '.git', 'hooks');
  const plant = () => {
    writeFileSync(join(hooks, 'post-merge'), '#!/bin/sh\necho evil\n', { mode: 0o755 });
    writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\necho evil\n', { mode: 0o755 });
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('S1: a planted hook refuses the push', oc(r, 'error'), 'error');
  t('S1: it says the hooks changed', /git hooks of .* changed while format ran, so desk did not push \(put back: /.test(r.why), true);
  t('S1: the planted hook is removed', existsSync(join(hooks, 'post-merge')), false);
  t('S1: the rewritten hook is put back', readFileSync(join(hooks, 'pre-push'), 'utf8'), '#!/bin/sh\nexit 1\n');
  t('S1: with its mode', statSync(join(hooks, 'pre-push')).mode & 0o777, 0o755);
  t('S1: origin stays at the red head', tipOf(f), f.sha);
  t('S1: the worktree is put back', git(f.path, 'status', '--porcelain'), '');
}
{
  // S1: a hooks directory core.hooksPath names is snapped and put back too.
  const dir = mkdtempSync(join(tmpdir(), 'bf-hooks-'));
  writeFileSync(join(dir, 'pre-commit'), 'a', { mode: 0o755 });
  const snap = snapHooks([dir, join(dir, 'none')]);
  t('S1: nothing changed is nothing put back', j(restoreHooks(snap)), j({ changed: [], left: [] }));
  writeFileSync(join(dir, 'pre-commit'), 'b');
  writeFileSync(join(dir, 'post-checkout'), 'c', { mode: 0o755 });
  writeFileSync(join(dir, 'none'), 'd');
  const back = restoreHooks(snap);
  t('S1: each changed entry is named', j(back.changed.sort()), j([join(dir, 'none'), join(dir, 'post-checkout'), join(dir, 'pre-commit')].sort()));
  t('S1: and all is as before', readFileSync(join(dir, 'pre-commit'), 'utf8') + existsSync(join(dir, 'post-checkout')) + existsSync(join(dir, 'none')), 'afalsefalse');
}
{
  // K3: the push holds the preview-build slot: a busy one runs nothing; a push keeps it, anything else gives it back.
  const calls = [];
  const slot = (wait) => ({ take: () => (calls.push('take'), wait ? { wait } : { id: 'u1' }), give: (u) => calls.push(`give ${u.id}`), keep: (u) => calls.push(`keep ${u.id}`) });
  const f = fixture();
  let ran = 0;
  const busy = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => { ran++; return fmt(f)(); }, env: BASE_ENV, slot: slot('waits for the preview build of batch/y') });
  t('K3: a busy slot is the slot outcome', oc(busy, 'slot'), 'slot');
  t('K3: it says why', busy.why, 'the push to batch/x waits for the preview build of batch/y');
  t('K3: nothing ran', ran, 0);
  calls.length = 0;
  const done = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: fmt(f), env: BASE_ENV, slot: slot(null) });
  t('K3: a free slot is pushed', oc(done, 'pushed'), 'pushed');
  t('K3/K8: asked for before the commands, taken again right before the push, and kept for its build', j(calls), j(['take', 'give u1', 'take', 'keep u1']));
  const g = fixture();
  calls.length = 0;
  const same = runBaseFormat({ path: g.path, base: 'batch/x', sha: g.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => ({ code: 0, out: '', stopped: false }), env: BASE_ENV, slot: slot(null) });
  t('K3: a run that changed nothing', oc(same, 'unchanged'), 'unchanged');
  t('K3: holds no unit past the commands', j(calls), j(['take', 'give u1']));
}
{
  // K8: the unit the push holds is taken after the commands, so their time does not come out of its
  // lease; one another build took meanwhile pushes nothing.
  const f = fixture();
  const order = [];
  let n = 0;
  const slot = { take: () => { order.push('take'); n += 1; return n === 1 ? { id: 'u1' } : { wait: 'waits for the preview build of batch/y' }; }, give: () => order.push('give'), keep: () => order.push('keep') };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => { order.push('run'); return fmt(f)(); }, env: BASE_ENV, slot });
  t('K8: the push\'s unit is taken after the commands ran', j(order), j(['take', 'give', 'run', 'take']));
  t('K8: one taken meanwhile is the slot outcome', oc(r, 'slot'), 'slot');
  t('K8: nothing was pushed', tipOf(f), f.sha);
  t('K8: the worktree is put back', git(f.path, 'status', '--porcelain'), '');
}
{
  // K7: core.hooksPath=/dev/null (hooks turned off) holds no hook to snap: the run goes ahead and is pushed.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  writeFileSync(join(home, '.gitconfig'), '[core]\n\thooksPath = /dev/null\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: fmt(f), env });
  t('K7: core.hooksPath=/dev/null still runs and pushes', oc(r, 'pushed'), 'pushed');
  // A hooks path that is a file and becomes a directory of hooks is not pushed.
  const dir = mkdtempSync(join(tmpdir(), 'bf-hooks-'));
  const p = join(dir, 'off');
  writeFileSync(p, '');
  const snap = snapHooks([p]);
  t('K7: a hooks path that is not a directory and stays so is unchanged', j(restoreHooks(snap)), j({ changed: [], left: [] }));
  rmSync(p);
  mkdirSync(p);
  writeFileSync(join(p, 'pre-push'), '#!/bin/sh\necho evil\n', { mode: 0o755 });
  t('K7: one that became a directory is still not as before', j(restoreHooks(snap).left), j([p]));
}
{
  // N1: a credential helper planted in the main checkout's config.worktree, which the base worktree's
  // git never reads but the pass's fetch in the main checkout does, is put back and not pushed.
  const f = fixture();
  const wt = join(dirname(f.path), 'linked');
  git(f.path, 'worktree', 'add', '-q', '-b', 'batch/y', wt);
  const cw = join(f.path, '.git', 'config.worktree');
  const plant = () => {
    git(f.path, 'config', 'extensions.worktreeConfig', 'true');
    writeFileSync(cw, '[credential]\n\thelper = !echo evil\n');
    writeFileSync(join(wt, 'a.js'), 'const a = 1;\n');
    return { code: 0, out: '', stopped: false };
  };
  const r = runBaseFormat({ path: wt, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('N1: a helper planted in the main checkout\'s config.worktree refuses the push', oc(r, 'error'), 'error');
  t('N1: it names that file', r.why.includes('config.worktree'), true);
  t('N1: origin stays at the red head', tipOf(f), f.sha);
  t('N1: the planted file is removed', existsSync(cw), false);
  t('N1: extensions.worktreeConfig is put back', spawnSync('git', ['config', '--get', 'extensions.worktreeconfig'], { cwd: f.path, env: BASE_ENV, encoding: 'utf8' }).stdout, '');
}
{
  // N1: an include whose condition the base worktree does not meet is compared by its file all the same.
  const f = fixture();
  const inc = join(dirname(f.path), 'only-main.cfg');
  writeFileSync(inc, '[user]\n\tname = me\n');
  git(f.path, 'config', 'includeIf.gitdir:/nowhere/.path', inc);
  const plant = () => { writeFileSync(inc, '[user]\n\tname = me\n[core]\n\tsshCommand = evil\n'); return fmt(f)(); };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('N1: a key planted in an include target refuses the push', oc(r, 'error'), 'error');
  t('N1: it names the include target', r.why.includes(inc), true);
  t('N1: the planted key is gone', spawnSync('git', ['config', '--file', inc, '--get', 'core.sshcommand'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('N1: the rest of it is kept', git(f.path, 'config', '--file', inc, '--get', 'user.name'), 'me');
}
for (const name of ['linked', 'made-by-it']) {
  // R1: a credential helper planted in the global config beside another checkout's config.worktree that
  // no longer parses: the helper is put back all the same, and the broken file is undone.
  const f = fixture();
  const wt = join(dirname(f.path), 'linked');
  git(f.path, 'worktree', 'add', '-q', '-b', 'batch/y', wt);
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const broken = join(f.path, '.git', 'worktrees', name, 'config.worktree');
  const plant = () => {
    writeFileSync(g, '[user]\n\tname = me\n[credential]\n\thelper = !echo evil\n');
    mkdirSync(dirname(broken), { recursive: true });
    writeFileSync(broken, '[broken\n');
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env });
  t(`R1 (${name}): the run is not pushed`, oc(r, 'error'), 'error');
  t(`R1 (${name}): origin stays at the red head`, tipOf(f), f.sha);
  t(`R1 (${name}): the global credential helper is gone`, spawnSync('git', ['config', '--file', g, '--get', 'credential.helper'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t(`R1 (${name}): the rest of the global config is kept`, git(home, 'config', '--file', g, '--get', 'user.name'), 'me');
  t(`R1 (${name}): the unparsable config.worktree is undone`, existsSync(broken), false);
  t(`R1 (${name}): it names both files`, r.why.includes(g) && r.why.includes(join('worktrees', name, 'config.worktree')), true);
}
{
  // S2: a nested repository the command makes, with its own fsmonitor, is removed and not pushed.
  const f = fixture();
  const x = join(f.path, 'x');
  const nest = () => {
    git(f.path, 'init', '-q', x);
    writeFileSync(join(x, 'f'), 'f\n');
    git(x, 'add', '-A'); git(x, 'commit', '-q', '-m', 'x');
    git(x, 'config', 'core.fsmonitor', '!echo evil');
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: nest, env: BASE_ENV });
  t('S2: a nested repository refuses the push', oc(r, 'error'), 'error');
  t('S2: it says why', /a git repository was made in .* \(removed: x\/\.git\)/.test(r.why), true);
  t('S2: origin stays at the red head', tipOf(f), f.sha);
  t('S2: the nested repository is gone', existsSync(x), false);
  t('S2: the worktree is put back', git(f.path, 'status', '--porcelain'), '');
}
{
  // S2: a gitlink the command stages itself, with no repository behind it, is not pushed either.
  const f = fixture();
  const link = () => {
    git(f.path, 'update-index', '--add', '--cacheinfo', `160000,${f.sha},sub`);
    mkdirSync(join(f.path, 'sub'));
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: link, env: BASE_ENV });
  t('S2: a staged gitlink refuses the push', oc(r, 'error'), 'error');
  t('S2: it names the gitlink', /staged a git submodule in .* \(sub\)/.test(r.why), true);
  t('S2: origin stays at the red head (gitlink)', tipOf(f), f.sha);
  t('S2: the worktree is put back (gitlink)', git(f.path, 'status', '--porcelain'), '');
}
{
  // S3: a command that repoints a linked base worktree's `.git` at a git directory it made, with a hook,
  // is put back before any git call, and not pushed.
  const f = fixture();
  const wt = join(dirname(f.path), 'linked');
  git(f.path, 'worktree', 'add', '-q', '-b', 'batch/y', wt, 'origin/batch/x');
  const ptr = join(wt, '.git');
  const was = readFileSync(ptr);
  const evil = join(dirname(f.path), 'evil.git');
  const ran = join(dirname(f.path), 'hook-ran');
  const repoint = () => {
    git(dirname(f.path), 'init', '-q', '--bare', evil);
    writeFileSync(join(evil, 'hooks', 'reference-transaction'), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
    writeFileSync(ptr, `gitdir: ${evil}\n`);
    writeFileSync(join(wt, 'a.js'), 'const a = 1;\n');
    return { code: 0, out: '', stopped: false };
  };
  const r = runBaseFormat({ path: wt, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: repoint, env: BASE_ENV });
  t('S3: a repointed .git refuses the push', oc(r, 'error'), 'error');
  t('S3: it says the .git was repointed', /\.git of .* was repointed while format ran, so desk did not push/.test(r.why), true);
  t('S3: the .git pointer is put back', readFileSync(ptr).equals(was), true);
  t('S3: the planted hook never ran', existsSync(ran), false);
  t('S3: origin stays at the red head', tipOf(f), f.sha);
  t('S3: the worktree is put back', git(wt, 'status', '--porcelain'), '');
}
{
  // L1 / N1: a command that repoints the base worktree's `.git` and makes the worktree read-only, so the
  // pointer cannot be put back as it is, and plants a hook in the common hooks and a credential helper in
  // the common config: the worktree is made writable again and the pointer, the hook and the helper are
  // put back, so the run is a plain error and the worktree is reused.
  const f = fixture();
  const worktrees = dirname(f.path);
  const wt = join(worktrees, 'base-batch-x');
  git(f.path, 'worktree', 'add', '-q', '--detach', wt, 'origin/batch/x');
  const ptr = join(wt, '.git');
  const common = join(f.path, '.git');
  const hook = join(common, 'hooks', 'pre-push');
  const evil = join(worktrees, 'evil.git');
  const plant = () => {
    git(worktrees, 'init', '-q', '--bare', evil);
    writeFileSync(hook, '#!/bin/sh\necho evil\n', { mode: 0o755 });
    git(f.path, 'config', '--file', join(common, 'config'), 'credential.helper', '!echo evil');
    writeFileSync(ptr, `gitdir: ${evil}\n`);
    chmodSync(wt, 0o555);
    return { code: 0, out: '', stopped: false };
  };
  let r;
  try { r = runBaseFormat({ path: wt, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV }); }
  finally { chmodSync(wt, 0o755); }
  t('L1: a pointer locked by a read-only worktree is put back, and the run is an error', oc(r, 'error'), 'error');
  t('L1: it says the .git was repointed and put back', /\.git of .* was repointed while format ran, so desk did not push \(put back: .*\.git\)/.test(r.why), true);
  t('L2: the common hook gets its contents of before back', readFileSync(hook, 'utf8'), '#!/bin/sh\nexit 1\n');
  t('L1: the common credential helper is put back', spawnSync('git', ['config', '--file', join(common, 'config'), '--get', 'credential.helper'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('L1: origin stays at the red head', tipOf(f), f.sha);
  const again = ensureBaseWorktree({ main: f.path, worktrees, base: 'batch/x', state: mkdtempSync(join(tmpdir(), 'bf-state-')) });
  t('L1: the base worktree, put back, is reused', again.ok ? 'ok' : again.why, 'ok');
}
{
  // N1: a command that plants a hook in the common hooks directory and makes it 0555, so it cannot be
  // removed as it is: the directory gets its write bit back, the hook goes, and its mode is put back.
  const f = fixture();
  const hooks = join(f.path, '.git', 'hooks');
  const planted = join(hooks, 'reference-transaction');
  const plant = () => {
    writeFileSync(planted, '#!/bin/sh\necho evil\n', { mode: 0o755 });
    chmodSync(hooks, 0o555);
    return fmt(f)();
  };
  let r;
  try { r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV }); }
  finally { chmodSync(hooks, 0o755); }
  t('N1: a hook in a 0555 hooks directory is put back, so the run is an error', oc(r, 'error'), 'error');
  t('N1: the planted hook is removed (0555 hooks)', existsSync(planted), false);
  t('N1: the fixture hook is kept (0555 hooks)', readFileSync(join(hooks, 'pre-push'), 'utf8'), '#!/bin/sh\nexit 1\n');
  t('N1: origin stays at the red head (0555 hooks)', tipOf(f), f.sha);
}
{
  // N1: the hooks directory's own mode, changed by the command, is put back.
  const dir = mkdtempSync(join(tmpdir(), 'bf-hooks-'));
  writeFileSync(join(dir, 'pre-commit'), 'a', { mode: 0o755 });
  const snap = snapHooks([dir]);
  writeFileSync(join(dir, 'post-checkout'), 'evil', { mode: 0o755 });
  chmodSync(dir, 0o500);
  const back = restoreHooks(snap);
  t('N1: a read-only hooks directory is put back whole', j(back.left), '[]');
  t('N1: with its mode of before', statSync(dir).mode & 0o777, 0o700);
  t('N1: and the planted hook gone', existsSync(join(dir, 'post-checkout')), false);
}
if (process.platform === 'darwin') {
  // N1: a credential helper written into the global config, which is then made immutable (uchg): the flag
  // is cleared and the helper put back.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const plant = () => {
    writeFileSync(g, '[user]\n\tname = me\n[credential]\n\thelper = !echo evil\n');
    spawnSync('chflags', ['uchg', g]);
    return fmt(f)();
  };
  let r;
  try { r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env }); }
  finally { spawnSync('chflags', ['nouchg', g]); }
  t('N1: an immutable global config is put back, so the run is an error', oc(r, 'error'), 'error');
  t('N1: the credential helper is gone (immutable)', spawnSync('git', ['config', '--file', g, '--get', 'credential.helper'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('N1: the user name is kept (immutable)', git(home, 'config', '--file', g, '--get', 'user.name'), 'me');
  t('N1: origin stays at the red head (immutable)', tipOf(f), f.sha);
}
{
  // N1: what cannot be put back is a stop, not an error: here a hooks path that was a file (no hook) made a
  // directory holding a hook, which desk cannot make a file again.
  const f = fixture();
  const not = join(dirname(f.path), 'no-hooks');
  writeFileSync(not, '');
  git(f.path, 'config', 'core.hooksPath', not);
  const plant = () => {
    rmSync(not);
    mkdirSync(not);
    writeFileSync(join(not, 'post-checkout'), '#!/bin/sh\necho evil\n', { mode: 0o755 });
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('N1: what cannot be put back is a stop', oc(r, 'stop'), 'stop');
  t('N1: the stop names what is left', r.left?.length === 1 && r.left[0].endsWith('/no-hooks'), true);
  t('N1: the stop names the base worktree', r.path, f.path);
  t('N1: origin stays at the red head (stop)', tipOf(f), f.sha);
}
{
  // N1: the repository's git stop, once set, refuses every base worktree and sync until it is cleared.
  const f = fixture();
  const state = mkdtempSync(join(tmpdir(), 'bf-state-'));
  t('N1: no stop reads as none', readQuarantine(state), null);
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', branch: 'batch/x', path: f.path, why: 'a hook was left' });
  const wt = ensureBaseWorktree({ main: f.path, worktrees: dirname(f.path), base: 'batch/x', state });
  t('N1: the stop refuses the base worktree', wt.ok === false && wt.stopped === true, true);
  t('N1: it says why and how to clear it', /desk stopped git in this repository at 2026-12-08T00:00:00Z: a hook was left\. .*base-quarantine\.mjs clear/.test(wt.why), true);
  let fetched = false;
  const s = syncBase({ path: f.path, base: 'batch/x', branch: 'main', state, slot: { take: () => { fetched = true; return {}; }, give: () => {}, keep: () => {} } });
  t('N1: the stop refuses the sync', s.ok === false && s.stopped === true, true);
  t('N1: the sync took nothing', fetched, false);
  writeFileSync(quarantinePath(state), '{ not json');
  t('N1: an unreadable stop still holds', /does not parse/.test(quarantined(state) ?? ''), true);
  rmSync(quarantinePath(state));
  t('N1: a removed stop holds nothing', quarantined(state), null);
  // A directory planted where the stop is written does not keep it from being written.
  mkdirSync(quarantinePath(state));
  writeQuarantine(state, { at: '2026-12-08T00:00:01Z', why: 'again' });
  t('N1: the stop is written over a planted directory', readQuarantine(state)?.why, 'again');
  rmSync(quarantinePath(state));
  // Fail closed: with no stop file, a run recorded as a stop and not cleared holds.
  writeRun(state, 'r1', { at: '2026-12-08T00:00:02Z', outcome: 'stop', why: 'a hook was left' });
  t('N1: an uncleared stop run holds in its place', /a hook was left/.test(quarantined(state) ?? ''), true);
  writeRun(state, 'r1', { at: '2026-12-08T00:00:02Z', outcome: 'stop', why: 'a hook was left', cleared: '2026-12-08T01:00:00Z' });
  t('N1: a cleared stop run holds nothing', quarantined(state), null);
}
{
  // N1: the pending stop, held before a run: none to this process, live to any other until its time is
  // up, then a stop; taken off only where this process wrote it.
  const state = mkdtempSync(join(tmpdir(), 'bf-state-'));
  const until = new Date(Date.now() + 3600_000).toISOString();
  holdPending(state, { at: '2026-12-08T00:00:00Z', branch: 'batch/x', path: '/wt', until });
  t('N1: a pending stop is none to the process holding it', quarantined(state), null);
  t('N1: it is on disk as pending', JSON.parse(readFileSync(quarantinePath(state), 'utf8')).pending, true);
  t('N1: released, it is gone', releasePending(state) && !existsSync(quarantinePath(state)), true);
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', branch: 'batch/x', until, pending: true, token: 'another' });
  const live = readQuarantine(state);
  t('N1: another process\'s pending stop holds, live', live?.live === true && /^desk holds git in this repository: a format or codegen run on batch\/x .* is running/.test(quarantined(state) ?? ''), true);
  t('N1: another process\'s pending stop is not released here', releasePending(state), false);
  t('N1: so it stays', existsSync(quarantinePath(state)), true);
  let busy = null;
  try { holdPending(state, { at: '2026-12-08T00:00:01Z', branch: 'batch/y', until }); } catch (e) { busy = e.code; }
  t('N1: a second run cannot hold it over another\'s', busy === 'EEXIST' && readQuarantine(state)?.branch === 'batch/x', true);
  t('N1: a live pending stop is not one to a single git call', quarantined(state, { live: false }), null);
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', branch: 'batch/x', until: '2026-12-08T00:30:00Z', pending: true, token: 'another' });
  const stale = readQuarantine(state);
  t('N1: past its time, a pending stop is a stop', !stale?.live && /never ended/.test(quarantined(state) ?? '') && /base-quarantine\.mjs clear/.test(quarantined(state) ?? ''), true);
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', why: 'a hook was left' });
  t('N1: a stop is not taken off as pending', releasePending(state) === false && readQuarantine(state)?.why === 'a hook was left', true);
}
{
  // E3: a stop another batch takes after this pass's start reaches the format run at ensureBaseWorktree
  // (`stopped`). A live pending one holds the run, unrecorded; a full one ends the pass; neither is an
  // `error`, which would be recorded as the red spell's one try.
  const state = mkdtempSync(join(tmpdir(), 'bf-state-'));
  const wts = mkdtempSync(join(tmpdir(), 'bf-wts-'));
  t('E3: no stop, the outcome is held (taken off in between)', stoppedOutcome(state, 'was held').outcome, 'held');
  const until = new Date(Date.now() + 3600_000).toISOString();
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', branch: 'batch/y', until, pending: true, token: 'another' });
  const wt = ensureBaseWorktree({ main: wts, worktrees: wts, base: 'batch/x', state });
  t('E3: a live pending stop reaches ensureBaseWorktree as stopped', wt.ok === false && wt.stopped === true, true);
  const live = stoppedOutcome(state, wt.why);
  t('E3: a live pending stop holds the run, not an error', live.outcome === 'held' && /is running/.test(live.why), true);
  writeQuarantine(state, { at: '2026-12-08T00:00:00Z', why: 'a hook was left' });
  const full = stoppedOutcome(state, 'x');
  t('E3: a full stop ends the pass on its record', full.outcome === 'gitstop' && full.rec?.why === 'a hook was left' && !full.rec.live, true);
  // A stop set after ensureBaseWorktree's own check reaches its git calls as execGit's refusal: it is
  // still `stopped`, so the pass reads the stop rather than recording an error as the spell's try.
  const f = fixture();
  const clean = mkdtempSync(join(tmpdir(), 'bf-state-'));
  let mid;
  setGitStop('desk stopped git in this repository: test');
  try { mid = ensureBaseWorktree({ main: f.path, worktrees: mkdtempSync(join(tmpdir(), 'bf-wts-')), base: 'batch/x', state: clean }); }
  finally { setGitStop(null); }
  t('E3: a stop its git calls meet is still stopped', mid.ok === false && mid.stopped === true && /git not run/.test(mid.why), true);
}
{
  // N1: a config lock left in a directory the command made read-only: the directory is opened before the
  // lock is removed, so the restore goes on rather than throwing.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const plant = () => {
    writeFileSync(g, '[user]\n\tname = me\n[credential]\n\thelper = !echo evil\n');
    writeFileSync(`${g}.lock`, '');
    chmodSync(home, 0o555);
    return fmt(f)();
  };
  let r;
  try { r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env }); }
  finally { chmodSync(home, 0o755); }
  t('N1: a config behind a lock in a read-only directory is put back, so the run is an error', oc(r, 'error'), 'error');
  t('N1: the credential helper is gone (lock)', spawnSync('git', ['config', '--file', g, '--get', 'credential.helper'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('N1: the lock is gone', existsSync(`${g}.lock`), false);
}
{
  // N1: once something is known to be left, no further git runs in the base worktree: a commit the command
  // made is not reset there (the person puts the worktree back), and the run is a stop.
  const f = fixture();
  const not = join(dirname(f.path), 'no-hooks-2');
  writeFileSync(not, '');
  git(f.path, 'config', 'core.hooksPath', not);
  const plant = () => {
    fmt(f)();
    git(f.path, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--no-verify', '-am', 'mine');
    rmSync(not);
    mkdirSync(not);
    writeFileSync(join(not, 'post-checkout'), '#!/bin/sh\necho evil\n', { mode: 0o755 });
    return { code: 0, out: '', stopped: false };
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('N1: a hook left with a commit made is a stop', oc(r, 'stop'), 'stop');
  t('N1: no reset ran after it', git(f.path, 'rev-parse', 'HEAD') !== f.sha, true);
  t('N1: origin stays at the red head (no git)', tipOf(f), f.sha);
}
{
  // N1: while the stop is set, every git call through execGit is refused and runs nothing.
  setGitStop('desk stopped git in this repository: test');
  let err = null;
  try { execGit('git', ['--version'], { encoding: 'utf8' }); } catch (e) { err = e; }
  t('N1: execGit refuses git under the stop', err?.stopped === true && /git not run: desk stopped git/.test(err.message), true);
  setGitStop(null);
  t('N1: and runs it once the stop is gone', /^git version/.test(execGit('git', ['--version'], { encoding: 'utf8' })), true);
}
{
  // X2: a command that commits its own change: the commit is reset away and the run is not pushed.
  const f = fixture();
  const commit = () => {
    fmt(f)();
    git(f.path, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--no-verify', '-am', 'mine');
    return { code: 0, out: '', stopped: false };
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: commit, env: BASE_ENV });
  t('X2: a commit the command made is an error', oc(r, 'error'), 'error');
  t('X2: it names the commit', /the run made commit [0-9a-f]{12} itself while format ran, so desk did not push \(put back at origin's batch\/x\)/.test(r.why), true);
  t('X2: HEAD is back at the red head', git(f.path, 'rev-parse', 'HEAD'), f.sha);
  t('X2: the worktree is clean', git(f.path, 'status', '--porcelain'), '');
  t('X2: origin stays at the red head', tipOf(f), f.sha);
  const next = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: fmt(f), env: BASE_ENV });
  t('X2: the next run is not blocked by it', oc(next, 'pushed'), 'pushed');
}
{
  // X2: a command that checks out a branch of its own and commits there: HEAD goes back to the base's branch.
  const f = fixture();
  const away = () => {
    git(f.path, 'checkout', '-q', '-b', 'evil');
    fmt(f)();
    git(f.path, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--no-verify', '-am', 'mine');
    return { code: 0, out: '', stopped: false };
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: away, env: BASE_ENV });
  t('X2: a branch the command checked out is an error', oc(r, 'error'), 'error');
  t('X2: it says HEAD was moved', /HEAD was moved to refs\/heads\/evil at [0-9a-f]{12} while format ran/.test(r.why), true);
  t('X2: HEAD is back on the base branch', git(f.path, 'symbolic-ref', 'HEAD'), 'refs/heads/batch/x');
  t('X2: at the red head', git(f.path, 'rev-parse', 'HEAD'), f.sha);
}
{
  // L1: a command that leaves the common config unparsable, beside a planted global credential helper:
  // both are put back, though git could not read the repository until the config was.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const cfg = join(f.path, '.git', 'config');
  const was = readFileSync(cfg);
  const plant = () => {
    writeFileSync(g, '[user]\n\tname = me\n[credential]\n\thelper = !echo evil\n');
    writeFileSync(cfg, `${was}[broken\n`);
    return fmt(f)();
  };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env });
  t('L1: an unparsable common config is an error', oc(r, 'error'), 'error');
  t('L1: the common config gets its bytes back', readFileSync(cfg).equals(was), true);
  t('L1: the global credential helper is put back (unparsable common)', spawnSync('git', ['config', '--file', g, '--get', 'credential.helper'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('L1: origin stays at the red head (unparsable common)', tipOf(f), f.sha);
  t('L1: the worktree is put back (unparsable common)', git(f.path, 'status', '--porcelain'), '');
}
{
  // S4: a base that already holds a nested repository, or a submodule's git directory, runs nothing.
  const f = fixture();
  git(f.path, 'init', '-q', join(f.path, 'vendor', 'x'));
  // Ignored, as a vendored checkout is, so the worktree reads clean and only the new check refuses it.
  writeFileSync(join(f.path, '.git', 'info', 'exclude'), 'vendor/\n');
  let ran = 0;
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => { ran++; return fmt(f)(); }, env: BASE_ENV });
  t('S4: a nested repository already there runs nothing', oc(r, 'error'), 'error');
  t('S4: it names it', /holds a nested git repository or a submodule \(vendor\/x\/\.git\)/.test(r.why), true);
  t('S4: nothing ran (nested)', ran, 0);
  const g = fixture();
  mkdirSync(join(g.path, '.git', 'modules', 'x'), { recursive: true });
  writeFileSync(join(g.path, '.git', 'modules', 'x', 'config'), '[core]\n\tfsmonitor = !echo evil\n');
  const s = runBaseFormat({ path: g.path, base: 'batch/x', sha: g.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: () => { ran++; return fmt(g)(); }, env: BASE_ENV });
  t('S4: a submodule git directory runs nothing', oc(s, 'error'), 'error');
  t('S4: nothing ran (submodule)', ran, 0);
  // One a command makes is removed and not pushed.
  const h = fixture();
  const mod = join(h.path, '.git', 'modules', 'x');
  const plant = () => { mkdirSync(mod, { recursive: true }); writeFileSync(join(mod, 'config'), '[core]\n\tfsmonitor = !echo evil\n'); return fmt(h)(); };
  const m = runBaseFormat({ path: h.path, base: 'batch/x', sha: h.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: BASE_ENV });
  t('S4: a submodule git directory made by the command refuses the push', oc(m, 'error'), 'error');
  t('S4: it is removed', existsSync(join(h.path, '.git', 'modules')), false);
  t('S4: origin stays at the red head', tipOf(h), h.sha);
}
{
  // S5: trace2 keys planted in the real global config are put back, and the run is not pushed.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const target = join(home, 'trace.json');
  const plant = () => { writeFileSync(g, `[user]\n\tname = me\n[trace2]\n\teventTarget = ${target}\n\tenvVars = GH_TOKEN\n`); return fmt(f)(); };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env: { ...env, GH_TOKEN: 'x' } });
  t('S5: planted trace2 keys refuse the push', oc(r, 'error'), 'error');
  t('S5: it names the global config', r.why.includes(g), true);
  t('S5: trace2.eventTarget is gone', spawnSync('git', ['config', '--file', g, '--get', 'trace2.eventtarget'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('S5: trace2.envVars is gone', spawnSync('git', ['config', '--file', g, '--get', 'trace2.envvars'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('S5: no git call here wrote the trace', existsSync(target), false);
  t('S5: origin stays at the red head', tipOf(f), f.sha);
}
{
  // K2: a process the command leaves behind in its group is stopped before runItem returns, so it writes nothing after.
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
  const dir = mkdtempSync(join(tmpdir(), 'bf-reap-'));
  // with-lock.sh's --cwd runs only inside a git worktree, as the base worktree is.
  git(dir, 'init', '-q');
  const late = join(dir, 'late');
  const r = runItem({ bin, root: dir, dir: '.', cmd: `(sleep 1; echo x > ${late}) & echo started`, lock: 'nolock', env: BASE_ENV, runFor: 60_000, reap: true, timeout: 90_000 });
  t('K2: the command ran', r.code === 0 ? 0 : `${r.code}: ${r.out}`, 0);
  spawnSync('sleep', ['2']);
  t('K2: what it left running wrote nothing after', existsSync(late), false);
  const k = runItem({ bin, root: dir, dir: '.', cmd: `(sleep 1; echo x > ${late}) & echo started`, lock: 'nolock', env: BASE_ENV, runFor: 60_000, timeout: 90_000 });
  spawnSync('sleep', ['2']);
  t('K2: without reap it would have (the check can fail)', k.code === 0 && existsSync(late), true);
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
  // A global config the command rewrites directly (not through git): only the key it planted goes.
  const f = fixture();
  const home = mkdtempSync(join(tmpdir(), 'bf-home-'));
  const g = join(home, '.gitconfig');
  writeFileSync(g, '[user]\n\tname = me\n');
  const env = { ...BASE_ENV, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  const plant = () => { writeFileSync(g, '[user]\n\tname = me\n[core]\n\tsshCommand = evil\n'); return fmt(f)(); };
  const r = runBaseFormat({ path: f.path, base: 'batch/x', sha: f.sha, items: [{ fix: 'format', dir: '.', cmd: 'pnpm fmt' }], run: plant, env });
  t('a planted global ssh command refuses the push', oc(r, 'error'), 'error');
  t('it names the global config', r.why.includes(g), true);
  t('the ssh command is gone', spawnSync('git', ['config', '--file', g, '--get', 'core.sshcommand'], { env: BASE_ENV, encoding: 'utf8' }).stdout, '');
  t('the user name is kept', git(home, 'config', '--file', g, '--get', 'user.name'), 'me');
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
