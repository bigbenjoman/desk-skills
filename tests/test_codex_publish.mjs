// suite: codex publish: the supervisor checks a Codex worker's patch and publishes it as a Claude worker's branch
// layer: L2
// covers: desk/bin/codex-publish.mjs desk/bin/pass/tracker-steps.mjs
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHECKS_PROFILE,
  addSpecs,
  checkPatch,
  checksEnv,
  checksProfile,
  checksSandbox,
  codedBy,
  commitMessage,
  criteriaFrom,
  deniedQuestion,
  deniedShown,
  deniedWhy,
  emptyQuestion,
  envRows,
  fixCommitMessage,
  gitConfigDigest,
  movedFrom,
  movedQuestion,
  patchPaths,
  prBody,
  prePushFailure,
  prePushQuestion,
  probeCommand,
  probeFault,
  putBack,
  sandboxQuestion,
  secretQuestion,
  secretsIn,
  setupFiles,
  ticketShown,
  titleFrom,
} from '../desk/bin/codex-publish.mjs';
import { codexMark, cloudMark, decideTrackerSteps } from '../desk/bin/pass/tracker-steps.mjs';
import { pemOf, rsaKey } from './lib/private_keys.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const dir = realpathSync(scratch('codex-publish-test-'));
const git = (wt, ...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// A worktree with one committed file, and a sibling folder standing in for another ticket's worktree.
function tree(name) {
  const wt = join(dir, name);
  mkdirSync(join(wt, 'src'), { recursive: true });
  git(dir, 'init', '-q', wt);
  writeFileSync(join(wt, 'src', 'a.txt'), 'a\n');
  git(wt, 'add', '-A');
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'init');
  return wt;
}
const other = join(dir, 'other-ticket');
mkdirSync(other);

// ---- AC1: an allowed patch ------------------------------------------------------------------------
{
  const wt = tree('allowed');
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  mkdirSync(join(wt, 'tests'));
  writeFileSync(join(wt, 'tests', 'a.test.mjs'), 'x\n');
  writeFileSync(join(wt, '.env.example'), 'KEY=\n');
  symlinkSync('src/a.txt', join(wt, 'inside-link'));
  const c = checkPatch(wt);
  t('AC1 a patch inside the worktree is allowed, every changed and new path listed', `${c.kind} ${j([...c.paths].sort())}`, `ok ${j(['.env.example', 'inside-link', 'src/a.txt', 'tests/a.test.mjs'])}`);
}

// ---- AC2: a denied path ---------------------------------------------------------------------------
{
  const wt = tree('denied');
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  writeFileSync(join(wt, '.env'), 'SECRET=1\n');
  mkdirSync(join(wt, 'apps', 'web'), { recursive: true });
  writeFileSync(join(wt, 'apps', 'web', '.env.local'), 'X=1\n');
  writeFileSync(join(wt, 'config.secrets'), 'X=1\n');
  mkdirSync(join(wt, '.claude'));
  writeFileSync(join(wt, '.claude', 'settings.json'), '{}\n');
  symlinkSync(other, join(wt, 'to-other'));
  symlinkSync('/etc/hosts', join(wt, 'to-etc'));
  for (const d of ['.githooks', '.husky', 'scripts/desk', 'tools/hooks']) { mkdirSync(join(wt, d), { recursive: true }); writeFileSync(join(wt, d, 'x'), 'x\n'); }
  git(wt, 'config', 'core.hooksPath', 'tools/hooks');
  const c = checkPatch(wt, { envFiles: ['config.secrets'] });
  const why = Object.fromEntries((c.denied ?? []).map((d) => [d.path, d.why]));
  t('AC2 a denied patch names each path, and only those', `${c.kind} ${j(Object.keys(why).sort())}`,
    `denied ${j(['.claude/settings.json', '.env', '.githooks/x', '.husky/x', 'apps/web/.env.local', 'config.secrets', 'scripts/desk/x', 'to-etc', 'to-other', 'tools/hooks/x'])}`);
  t('the git hooks and pre-push checks the supervisor runs are denied', why['scripts/desk/x'], "the repo's git hooks or pre-push checks (scripts/desk/), which the supervisor runs outside the Codex sandbox");
  t('... the worktree\'s own core.hooksPath too', why['tools/hooks/x'], "the repo's git hooks or pre-push checks (tools/hooks/), which the supervisor runs outside the Codex sandbox");
  t('AC2 an env file is named as one', why['.env'], 'an env file, which a worker may not read or write');
  t('AC2 a §4 Env files path is too', why['config.secrets'], 'an env file, which a worker may not read or write');
  t('AC2 the worktree\'s .claude/ folder is denied', why['.claude/settings.json'], "the worktree's .claude/ folder, which a worker may not write");
  t('AC2 a link into another ticket\'s worktree is denied, naming where it leads', why['to-other'], `a link to ${other}, outside the worktree`);
  const q = deniedQuestion('DS-9', c.denied);
  t('AC2 the park names each path and that nothing was pushed', [/^DS-9: its Codex patch touches paths a worker may not write, so nothing was committed or pushed: /.test(q), q.includes('to-other (a link to'), q.includes('.env (an env file'), /Not reached: the commit, push, PR, review and Jira steps$/.test(q)].join(' '), 'true true true true');
  t('AC2 the check commits nothing', git(wt, 'rev-list', '--count', 'HEAD').trim(), '1');
  const key = `gh${'p_'}${'A1b7Qz9KmT4xW2pLc8'.repeat(2)}`;
  const shown = deniedShown(wt, [...c.denied, { path: `.claude/aws/${key}`, why: 'x' }, { path: 'to-key', why: `a link to /tmp/${key}, outside the worktree` }], { envFiles: ['config.secrets'] });
  t('a denied path that holds a key is withheld on its own, and every other one still named', j(shown.map((d) => d.path)), j([...c.denied.map((d) => d.path), '[a path withheld: its name holds what looks like a key, see the worktree]', 'to-key']));
  t('... and so is a reason that holds one', [shown.at(-1).why, deniedQuestion('DS-9', shown).includes(key)].join(' | '), 'its reason is withheld too | false');
  writeFileSync(join(wt, '.env'), 'API_SECRET=hunter2-hunter2\n');
  const told = (rec) => ticketShown(wt, 'DS-9', rec);
  t('the ticket\'s title and criteria go as they are with no key in them', j(told({ title: 'feat: DS-9 a', criteria: ['AC1: a', 'AC2: b'] })), j({ title: 'feat: DS-9 a', criteria: ['AC1: a', 'AC2: b'] }));
  t('a title holding a key, or an env file\'s value, is replaced', [told({ title: `feat: DS-9 ${key}` }).title, told({ title: 'feat: DS-9 hunter2-hunter2' }).title].join(' | '), 'feat: DS-9 Codex build | feat: DS-9 Codex build');
  t('a title is read for a key before it is cut to length', told({ title: `feat: DS-9 ${'a '.repeat(85)}${key}` }).title, 'feat: DS-9 Codex build');
  t('a long title with none is cut to 200', told({ title: `feat: DS-9 ${'a'.repeat(300)}` }).title.length, 200);
  const gone = j(["(withheld: the ticket's criteria hold what looks like a key)"]);
  t('criteria holding one are all withheld', j(told({ title: 'x', criteria: ['AC1: a', `AC2: ${key}`] }).criteria), gone);
  // A whole key, generated: a body that does not decode to one is not named a key (DS-1528).
  const pem = pemOf(rsaKey(), 'pkcs8').split('\n');
  t('a private key over several criteria lines withholds them all', j(told({ title: 'x', criteria: criteriaFrom(`h2. Acceptance criteria\n# AC1: a\n${pem.join('\n')}\n`) }).criteria), gone);
  const env = readFileSync(join(wt, '.env'), 'utf8');
  writeFileSync(join(wt, '.env'), `${env}OTHER_PRIVATE_KEY="${pemOf(rsaKey(), 'pkcs8')}"\n`);
  t('... and still does where an env file holds another one under the same header line', j(told({ title: 'x', criteria: pem }).criteria), gone);
  writeFileSync(join(wt, '.env'), env);
  t('a record with no criteria has none', j(told({ title: 'x' }).criteria), '[]');
  t('... and a path holding an env file\'s value', deniedShown(wt, [{ path: '.claude/hunter2-hunter2', why: 'x' }])[0].path.includes('hunter2'), false);
}

// ---- a nested repository or submodule is refused, and no fsmonitor runs -------------------------------
{
  const wt = tree('nested');
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  const ran = join(dir, 'fsmonitor-ran');
  git(dir, 'init', '-q', join(wt, 'sub'));
  writeFileSync(join(wt, 'sub', 'x.txt'), 'x\n');
  git(join(wt, 'sub'), 'config', 'core.fsmonitor', `touch ${ran}`);
  git(wt, 'config', 'core.fsmonitor', `touch ${ran}`);
  const c = checkPatch(wt);
  t('a nested git repository in the patch is denied, by its folder', j((c.denied ?? []).map((d) => d.path)), j(['sub/']));
  t('... and no core.fsmonitor ran, the worktree\'s or the nested one\'s', existsSync(ran), false);
  t('a path through a nested .git folder is denied at any depth', deniedWhy(wt, 'pkg/inner/.git/config', { outside: [] }), 'git metadata of a nested repository');
  t('a submodule (a gitlink in the index) is denied', deniedWhy(wt, 'lib', { outside: [], links: new Set(['lib']) }), 'a submodule (a gitlink), which git would run commands inside');
}

// ---- env files worktree setup put there before the attempt ------------------------------------------
{
  const wt = tree('setup');
  writeFileSync(join(wt, '.env.local'), 'API_KEY=setup-copied-value-0001\n');
  writeFileSync(join(wt, 'notes.txt'), 'left by an earlier attempt\n');
  const setup = setupFiles(wt);
  t('setupFiles records each untracked file with its digest', j(setup.map((s) => s.path).sort()), j(['.env.local', 'notes.txt']));
  writeFileSync(join(wt, 'src', 'a.txt'), 'b\n');
  const c = checkPatch(wt, { keep: setup });
  t('an env file setup put there, unchanged, is no part of the patch', `${c.kind} ${j([...c.paths].sort())} ${j(c.kept)}`, `ok ${j(['notes.txt', 'src/a.txt'])} ${j(['.env.local'])}`);
  git(wt, 'add', '-A', '--', ...addSpecs(c.kept));
  t('... and staging leaves it out', git(wt, 'diff', '--cached', '--name-only').trim().split('\n').sort().join(' '), 'notes.txt src/a.txt');
  git(wt, 'reset', '-q');
  t('... nor is it a change once the patch is committed', j(patchPaths(wt, { keep: setup, submodules: 'all' }).filter((p) => p === '.env.local')), '[]');
  writeFileSync(join(wt, '.env.local'), 'API_KEY=changed-by-the-patch\n');
  const d = checkPatch(wt, { keep: setup });
  t('changed, it is refused as any env file is', j((d.denied ?? []).map((x) => x.path)), j(['.env.local']));
}

// ---- AC3: an empty patch --------------------------------------------------------------------------
{
  const wt = tree('empty');
  t('AC3 no changes is an empty patch', checkPatch(wt).kind, 'empty');
  const q = emptyQuestion('DS-9', 'I could not find the file the ticket names.\n\nNothing changed.');
  t('AC3 the park carries the worker\'s final message', q, "DS-9: its Codex worker finished with no changes, so nothing was committed or pushed. Codex's final message: I could not find the file the ticket names. Nothing changed.. Not reached: the commit, push, PR, review and Jira steps");
  t('AC3 a missing final message is said', /Codex's final message: \(none\)/.test(emptyQuestion('DS-9', '')), true);
}

// ---- a key in the patch or the final message is never published --------------------------------------
{
  const wt = tree('keys');
  writeFileSync(join(wt, '.env.local'), 'DB_PASSWORD="correct-horse-battery"\nPORT=3000\n');
  const key = `gh${'p_'}${'A1b7Qz9KmT4xW2pLc8'.repeat(2)}`;
  t('a provider-shaped key in the added lines is found, by its prefix only', j(secretsIn(wt, { added: `+const k = '${key}';` })), j([{ where: 'the patch', what: 'ghp_' }]));
  t('a value from one of the worktree\'s env files is found', j(secretsIn(wt, { added: '+pw: correct-horse-battery' })), j([{ where: 'the patch', what: 'a value from an env file' }]));
  t('... in the final message too', secretsIn(wt, { final: `I used ${key}` })[0]?.where, "codex's final message");
  t('a short setting is not a key', j(secretsIn(wt, { added: '+port: 3000' })), '[]');
  const q = secretQuestion('DS-9', secretsIn(wt, { added: `+${key}` }));
  t('the park names where, never the value', `${q.includes('the patch holds what looks like a key (ghp_)')} ${q.includes(key)}`, 'true false');
  t('an empty patch\'s park withholds a final message holding a key', emptyQuestion('DS-9', `see ${key}`).includes('(withheld: it holds what looks like a key)'), true);
  t('... or an env file\'s value, as secretsIn finds', emptyQuestion('DS-9', 'pw is correct-horse-battery', { withheld: secretsIn(wt, { final: 'pw is correct-horse-battery' }).length > 0 }).includes('correct-horse'), false);
  writeFileSync(join(wt, '.env'), 'API_KEY="line-one-is-long-enough\nline-two-is-long-enough"\n');
  t('a value running over several lines is found by each of its lines', secretsIn(wt, { added: '+line-two-is-long-enough' })[0]?.what, 'a value from an env file');
  writeFileSync(join(wt, '.env.test'), 'stripe.secret=plain-generic-value-1234\napi-token=another-plain-value-5678\n');
  t('a value under a name with dots is found, as dotenv reads the name', secretsIn(wt, { added: '+x = plain-generic-value-1234' })[0]?.what, 'a value from an env file');
  t('... and with hyphens', secretsIn(wt, { final: 'used another-plain-value-5678' })[0]?.what, 'a value from an env file');
  writeFileSync(join(wt, '.env.staging'), 'MAPS_API_KEY=dummy-maps\nMAIL_TOKEN=changeme-please\n');
  t('DS-1801 a placeholder worktree setup kept is no key, by the default prefixes or the row\'s',
    j([undefined, ['changeme'], []].map((placeholders) => ['dummy-maps', 'changeme-please'].map((v) => secretsIn(wt, { placeholders, added: `+k = ${v}` }).length))), j([[0, 1], [1, 0], [1, 1]]));
  // envRows reads both rows as copy-env.sh does: placeholders unset are the defaults, none is none, unreadable is none.
  const rowsE = (rows) => ({ isNone: (v) => v.length === 1 && v[0] === 'none', configValues: (id) => { if (rows[id] instanceof Error) throw rows[id]; return rows[id]; } });
  t('DS-1801 envRows: rows unset, unset, none and unreadable',
    j([{}, { 'env-files': ['.env.local'], 'env-placeholders': ['changeme'] }, { 'env-files': ['none'], 'env-placeholders': ['none'] }, { 'env-files': new Error('x'), 'env-placeholders': new Error('x') }].map((r) => envRows(rowsE(r)))),
    j([{ envFiles: [] }, { envFiles: ['.env.local'], placeholders: ['changeme'] }, { envFiles: [], placeholders: [] }, { envFiles: [], placeholders: [] }]));
  // A named pipe named like an env file, with no writer: opening it would block the pass for good.
  execFileSync('mkfifo', [join(wt, '.env.pipe.local')]);
  t('an env file that is a named pipe is skipped without waiting for a writer', secretsIn(wt, { added: '+pw: correct-horse-battery' })[0]?.what, 'a value from an env file');
  execFileSync('mkfifo', [join(wt, 'pipe.secrets')]);
  t('... and one named in §4 Env files too', secretsIn(wt, { envFiles: ['pipe.secrets'], final: 'pw is correct-horse-battery' })[0]?.what, 'a value from an env file');
}

// ---- the pre-push checks' environment ------------------------------------------------------------------
{
  const env = checksEnv({ PATH: '/bin', HOME: '/h', GH_TOKEN: 'tok', ANTHROPIC_API_KEY: 'x', AWS_SECRET_ACCESS_KEY: 'y', DESK_CONFIG: '/c.md', DESK_HOME: '/d', DESK_API_TOKEN: 'z', NPM_TOKEN: 'n' });
  t('the checks get the worker\'s allow-list and desk\'s config paths, and no token', j(Object.keys(env).filter((k) => !/^GIT_(AUTHOR|COMMITTER)_/.test(k)).sort()), j(['DESK_AUTOPILOT_WORKER', 'DESK_CONFIG', 'DESK_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'HOME', 'PATH']));
  t('... no global or system git config, where the person\'s credential helper is', `${env.GIT_CONFIG_GLOBAL} ${env.GIT_CONFIG_NOSYSTEM}`, '/dev/null 1');
  t('... and gh signed out, given a folder', checksEnv({ HOME: '/h' }, { ghDir: '/s/gh' }).GH_CONFIG_DIR, '/s/gh');
  const boxed = checksEnv({ HOME: '/h', TMPDIR: '/t' }, { home: '/run/home', tmp: '/run/tmp', paths: { DESK_HOME: '/d', CODEX_HOME: '/c', GH_TOKEN: 'tok', DESK_CONFIG_ROOT: '/r' } });
  t('a throwaway HOME and TMPDIR stand in for the person\'s', `${boxed.HOME} ${boxed.TMPDIR}`, '/run/home /run/tmp');
  t('... with desk\'s own folders given as paths, and nothing else from them', `${boxed.DESK_HOME} ${boxed.DESK_CONFIG_ROOT} ${boxed.CODEX_HOME} ${boxed.GH_TOKEN}`, '/d /r /c undefined');
}

// ---- the pre-push checks' sandbox ----------------------------------------------------------------------
{
  const box = checksSandbox({ command: ['bash', '/s/pre.sh', '--head'], wt: '/wt', platform: 'darwin' });
  t('the checks run in Codex\'s sandbox under the checks profile, in the worktree', box.args.join(' '), `sandbox -P ${CHECKS_PROFILE} -C /wt -- bash /s/pre.sh --head`);
  t('... with no legacy sandbox_workspace_write key, which -P ignores', box.args.some((a) => a.includes('sandbox_workspace_write')), false);
  t('and on Linux the same', checksSandbox({ command: ['x'], wt: '/wt', platform: 'linux' }).args.join(' '), `sandbox -P ${CHECKS_PROFILE} -C /wt -- x`);
  t('a platform with no Codex sandbox has none', checksSandbox({ command: ['x'], wt: '/wt', platform: 'win32' }), null);
  const profile = checksProfile(['/run', '/l"ock']);
  t('the profile extends the built-in workspace one', profile.includes(`[permissions.${CHECKS_PROFILE}]\nextends = ":workspace"`), true);
  t('... writing the run\'s own folders past it, each path quoted', profile.includes(`[permissions.${CHECKS_PROFILE}.filesystem]\n"/run" = "write"\n"/l\\"ock" = "write"`), true);
  t('... with no network', profile.includes(`[permissions.${CHECKS_PROFILE}.network]\nenabled = false`), true);
  // The probe, run here unsandboxed: a write it should be refused gets through, so it is a fault.
  const p = join(dir, 'probe');
  mkdirSync(join(p, 'ro'), { recursive: true });
  const [sh, ...rest] = probeCommand(join(p, 'allowed'), join(p, 'escaped'));
  const out = execFileSync(sh, rest, { encoding: 'utf8' });
  t('the probe writes both files where nothing stops it', `${existsSync(join(p, 'allowed'))} ${existsSync(join(p, 'escaped'))} ${out.trim().split('\n').join(',')}`, 'true true wrote,escaped');
  t('... which is a fault: the limits are not applied', probeFault({ ran: true, out, wrote: true, escaped: true }), "its sandbox let a write outside the worktree and the run's own folders through");
  chmodSync(join(p, 'ro'), 0o555);
  const [sh2, ...rest2] = probeCommand(join(p, 'allowed2'), join(p, 'ro', 'escaped'));
  const held = execFileSync(sh2, rest2, { encoding: 'utf8' });
  chmodSync(join(p, 'ro'), 0o755);
  t('a refused write elsewhere and the run\'s own write through is no fault', probeFault({ ran: true, out: held, wrote: existsSync(join(p, 'allowed2')), escaped: existsSync(join(p, 'ro', 'escaped')) }), null);
  t('a refused write to the run\'s own folder is one', probeFault({ ran: true, out: '', wrote: false, escaped: false }), "its sandbox refused a write to the run's own folder");
  t('a sandbox command codex will not run is one, naming what it said', probeFault({ ran: false, out: "error: unexpected argument '-P' found" }), `its sandbox command would not run with the ${CHECKS_PROFILE} profile (error: unexpected argument '-P' found)`);
  t('the park names the codex version and what it could not apply', sandboxQuestion('K-1', 'codex-cli 0.99.0', 'its sandbox refused x', 'abcdef0123456789'),
    "K-1: its Codex patch is committed at abcdef012345, but codex-cli 0.99.0 cannot run the repo's pre-push checks in its sandbox: its sandbox refused x. Nothing was run unsandboxed or pushed. Not reached: the push, PR, review and Jira steps");
}

// ---- the git config the push runs with -----------------------------------------------------------------
{
  const wt = join(dir, 'cfg');
  mkdirSync(wt, { recursive: true });
  execFileSync('git', ['init', '-q', wt]);
  const before = gitConfigDigest(wt);
  t('the same config reads as the same digest', gitConfigDigest(wt), before);
  execFileSync('git', ['-C', wt, 'config', 'credential.helper', '!sh -c "echo x"']);
  t('a credential helper written to the repo\'s config changes it', gitConfigDigest(wt) === before, false);
  execFileSync('git', ['-C', wt, 'config', '--unset', 'credential.helper']);
  writeFileSync(join(wt, 'inc.cfg'), '[core]\n\tsshCommand = evil\n');
  const included = (execFileSync('git', ['-C', wt, 'config', 'include.path', join(wt, 'inc.cfg')]), gitConfigDigest(wt));
  writeFileSync(join(wt, 'inc.cfg'), '[core]\n\tsshCommand = worse\n');
  t('... and so does a change to a file it includes', gitConfigDigest(wt) === included, false);
}

// ---- DS-2000: tracked files the pre-push checks rewrote are put back to the commit -----------------------
{
  const wt = tree('put-back');
  const odd = ':(glob)*.txt';
  for (const f of ['gen.js', 'gone.js', 'staged.js', odd]) writeFileSync(join(wt, 'src', f), 'committed\n');
  writeFileSync(join(wt, '.env.local'), 'API_KEY=setup-copied-value-0001\n');
  const setup = setupFiles(wt).filter((s) => s.path === '.env.local');
  git(wt, 'add', '-A', '--', ...addSpecs(['.env.local']));
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'patch');
  const sha = git(wt, 'rev-parse', 'HEAD').trim();
  t('DS-2000 an unchanged worktree has nothing to put back', j(putBack(wt, sha, { keep: setup })), j({ ok: true, back: [], left: [] }));

  const hook = join(dir, 'post-checkout-ran');
  mkdirSync(join(dir, 'hooks'));
  writeFileSync(join(dir, 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${hook}\n`, { mode: 0o755 });
  git(wt, 'config', 'core.hooksPath', join(dir, 'hooks'));
  const rewrite = () => {
    writeFileSync(join(wt, 'src', 'gen.js'), 'regenerated\n');
    writeFileSync(join(wt, 'src', odd), 'regenerated\n');
    writeFileSync(join(wt, 'src', 'staged.js'), 'regenerated\n');
    git(wt, 'add', 'src/staged.js');
    git(wt, 'rm', '-q', 'src/gone.js');
  };
  rewrite();
  const r = putBack(wt, sha, { keep: setup });
  t('DS-2000 AC1 AC2 each tracked file rewritten, staged or deleted is put back, and named', `${r.ok} ${j([...r.back].sort())} ${j(r.left)}`, `true ${j([`src/${odd}`, 'src/gen.js', 'src/gone.js', 'src/staged.js'].sort())} []`);
  t('... to what the commit has, setup\'s env file untouched', git(wt, 'status', '--porcelain').trim(), '?? .env.local');
  t('... with no hook run', existsSync(hook), false);

  rewrite();
  writeFileSync(join(wt, 'src', 'new.js'), 'new\n');
  const n = putBack(wt, sha, { keep: setup });
  t('DS-2000 AC4 with a new file there nothing is put back, and that file alone is named', `${j(n)} ${readFileSync(join(wt, 'src', 'gen.js'), 'utf8').trim()}`, `${j({ ok: false, back: [], left: ['src/new.js'] })} regenerated`);
  git(wt, 'add', 'src/new.js');
  t('... nor with one the checks staged', j(putBack(wt, sha, { keep: setup })), j({ ok: false, back: [], left: ['src/new.js'] }));
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'sneak');
  t('DS-2000 AC3 nor once HEAD is another commit', `${j(putBack(wt, sha, { keep: setup }))} ${readFileSync(join(wt, 'src', 'gen.js'), 'utf8').trim()}`, `${j({ ok: false, back: [], left: [] })} regenerated`);

  const q = movedQuestion('DS-9', sha, sha, ['src/new.js']);
  t('DS-2000 AC4 the park names the file', q.includes(`(HEAD ${sha.slice(0, 12)}, files that are not as it has them: src/new.js)`), true);
  t('... and a long list is cut, saying how many more', movedQuestion('DS-9', sha, sha, Array.from({ length: 12 }, (_, i) => `f${i}`)).includes('f9, and 2 more)'), true);
  t('DS-2000 AC7 the commit is read from that park, and from one worded before files were named',
    [q, movedQuestion('DS-9', sha, sha)].map((x) => movedFrom(x) === sha.slice(0, 12)).join(' '), 'true true');
  t('... and from no other park', j([prePushQuestion('DS-9', 'pnpm typecheck', sha), null].map(movedFrom)), '[null,null]');
  const body = prBody({ key: 'DS-9', rec: { n: 4 }, final: 'x', paths: ['src/a.txt'], back: ['src/gen.js'] });
  t('DS-2000 AC2 the PR body names the files put back, under Testing', /### Testing\n\nThe repo's pre-push checks passed, and rewrote these tracked files[^\n]*:\n\n- `src\/gen\.js`\n\nCodex's final message/.test(body), true);
  t('... and says nothing of them with none', prBody({ key: 'DS-9', rec: { n: 4 }, final: 'x', paths: ['a'] }).includes('put back'), false);
}

// ---- AC4: the subscription by number and plan ------------------------------------------------------
{
  const rec = { n: 4, plan: 'pro', subscription: '#4 Codex pro' };
  t('AC4 the subscription is named by number and plan', codedBy(rec), 'Codex subscription #4 (plan: pro)');
  t('AC4 the commit names it', commitMessage('feat: DS-9 Add a thing', rec).split('\n').slice(0, 3).join(' | '), 'feat: DS-9 Add a thing |  | Coded by Codex subscription #4 (plan: pro) with codex exec; checked, committed and pushed by the desk supervisor.');
  t('AC4 a fix-up commit names it too', fixCommitMessage('DS-9', 12, rec).split('\n')[0], 'fix: DS-9 review fix-up on PR #12');
  t('AC4 ... with the subscription', fixCommitMessage('DS-9', 12, rec).includes('Codex subscription #4 (plan: pro)'), true);
  const body = prBody({ key: 'DS-9', rec, final: 'Changed src/a.txt.\nRan tests: 3 passed.', paths: ['src/a.txt'] });
  t('AC4 the PR body names it in its first line', body.split('\n')[0].startsWith('DS-9, coded by Codex subscription #4 (plan: pro) with codex exec'), true);
  t('the PR body keeps §5 PR body\'s sections, the final message quoted', [body.includes('### Changes\n\n- `src/a.txt`'), body.includes('### Testing'), body.includes('> Ran tests: 3 passed.')].join(' '), 'true true true');
  t('with no criteria recorded the body goes straight to its changes', body.includes('asks for:'), false);
  const asked = criteriaFrom('key      : DS-9\n\nh2. Outcome\nA thing.\n\nh2. Acceptance criteria\n# AC1: Given a, then b.\n# AC2: Given c, then d.\n\nh2. Verification\n* Unit.\n\n## Comments\n\nh2. Acceptance criteria\n# AC9: from a comment.');
  t('the ticket\'s criteria are its own, the list markers off', j(asked), j(['AC1: Given a, then b.', 'AC2: Given c, then d.']));
  t('criteria only a comment gives are not the ticket\'s', j(criteriaFrom('summary : x\n\n## Comments\n\nh2. Acceptance criteria\n# AC9: from a comment.')), '[]');
  t('the PR body lists them before its changes', prBody({ key: 'DS-9', rec: { ...rec, criteria: asked }, final: 'x', paths: ['a'] }).includes('What DS-9 asks for:\n\n- AC1: Given a, then b.\n- AC2: Given c, then d.\n\n### Changes'), true);
  t('an unrecorded plan is said, not guessed', codedBy({ n: 5 }), 'Codex subscription #5 (plan: not recorded)');
  t('the PR title is the ticket\'s type and summary', titleFrom('DS-9', 'key      : DS-9\ntype     : Story\nsummary  : workers: publish a patch\n'), 'feat: DS-9 workers: publish a patch');
  t('a bug\'s is a fix', titleFrom('DS-9', 'type     : Bug\nsummary  : the pass crashes\n'), 'fix: DS-9 the pass crashes');
  t('a ticket file\'s heading gives it with no tracker', titleFrom('issue-12', '# issue-12\n\nSource: x\n'), 'feat: issue-12 Codex build');
}

// ---- AC5: a failing pre-push check -----------------------------------------------------------------
{
  const out = 'pre-push: ok    bash tests/lint.sh (3s)\npre-push: FAIL  bash tests/run.sh tests/test_x.mjs (in apps/api) (40s, exit 1)\nboom\npre-push: push stopped.';
  t('AC5 the failing command is read from pre-push.sh\'s output', prePushFailure(out), 'bash tests/run.sh tests/test_x.mjs (in apps/api)');
  t('AC5 at the root too', prePushFailure('pre-push: FAIL  pnpm typecheck (12s, exit 2)\n'), 'pnpm typecheck');
  t('AC5 output naming no failing check reads as none', prePushFailure('pre-push: checks passed in 3s'), null);
  t('AC5 the park names the command and that nothing was pushed', prePushQuestion('DS-9', 'pnpm typecheck', 'abcdef0123456789'), "DS-9: its Codex patch is committed at abcdef012345, but the repo's pre-push check `pnpm typecheck` failed, so nothing was pushed. Not reached: the push, PR, review and Jira steps");
}

// ---- AC1: the tracker steps a published Codex PR is due ---------------------------------------------
// Runs decideTrackerSteps, answering each read and write as `answers` says. -> the actions it yielded.
function steps(tickets, s = {}, answers = {}) {
  const snap = { tickets, dry: false, tracker: new Set(Object.keys(tickets)), repo: 'acme/web', comment: 'yes', commentRow: 'jira-comment', move: 'yes', moveRow: 'jira-transition',
    review: 'none', done: 'Done', inProgress: 'In Progress', now: '2026-12-06T00:00:00Z', ...s };
  const g = decideTrackerSteps(snap);
  const out = [];
  let r = g.next();
  while (!r.done) {
    out.push(r.value);
    const a = r.value.type;
    r = g.next(a === 'post-once' ? { ok: true, posted: true } : a === 'status' ? { ok: true, status: answers.status ?? 'To Do' }
      : a === 'transitions' ? { ok: true, list: [{ id: '21', to: 'In Progress' }, { id: '31', to: 'In Review' }] } : a === 'transition' ? { ok: true } : undefined);
  }
  return out;
}
{
  const codex = { key: 'DS-9', tracker_steps: 'due', tracker_by: 'codex', codex_built: { n: 4, plan: 'pro' }, result: { pr: 12 } };
  const a = steps({ 'DS-9': codex });
  const post = a.find((x) => x.type === 'post-once');
  t('AC1 the PR-link comment names the subscription', post?.body, `PR #12, opened by the desk supervisor from a patch coded by Codex subscription #4 (plan: pro): https://github.com/acme/web/pull/12 ${codexMark('DS-9')}`);
  t('AC1 with §4 Review state none, the ticket moves to the in-progress state', a.find((x) => x.type === 'transition')?.id, '21');
  t('AC1 already in progress, it is not moved', steps({ 'DS-9': codex }, {}, { status: 'In Progress' }).some((x) => x.type === 'transition'), false);
  t('AC1 with a Review state, it moves to in progress and then there, as a Claude worker\'s Stages 2 and 8 do', steps({ 'DS-9': codex }, { review: 'In Review' }).filter((x) => x.type === 'transition').map((x) => x.id).join(' '), '21 31');
  t('AC1 already in progress, it moves on to the Review state only', steps({ 'DS-9': codex }, { review: 'In Review' }, { status: 'In Progress' }).filter((x) => x.type === 'transition').map((x) => x.id).join(' '), '31');
  t('the comment names an unnumbered subscription as the PR does', steps({ 'DS-9': { ...codex, codex_built: { plan: 'pro', subscription: 'cx1' } } }).find((x) => x.type === 'post-once')?.body.includes(`coded by ${codedBy({ plan: 'pro', subscription: 'cx1' })}:`), true);
  const cloud = steps({ 'DS-8': { key: 'DS-8', tracker_steps: 'due', result: { pr: 11 } } });
  t('a cloud PR keeps its own comment and makes no move with Review state none', `${cloud.find((x) => x.type === 'post-once')?.mark === cloudMark('DS-8')} ${cloud.some((x) => x.type === 'transition')}`, 'true false');
}

console.log(fails ? `${fails} FAILED` : 'all codex publish checks passed');
process.exit(fails ? 1 : 0);
