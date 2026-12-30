// suite: a triage call on Claude runs only the reads it needs (DS-1941)
// layer: L2
// covers: desk/bin/triage-tool-check.mjs
// The PreToolUse hook on its own: which commands and files it takes, how it writes the command that runs,
// and that every other end of it refuses. What it lets through is run on a scratch repo of made-up files.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitCommand, readable } from '../desk/bin/triage-tool-check.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };
const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'triage-tool-check.mjs');
const T = realpathSync.native(scratch('triage-tool-check-'));
const root = join(T, 'repo');
const folder = join(T, 'state', 'triage');
const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { env, encoding: 'utf8' });
put(join(root, 'src/a.js'), "const hello = '<Button a>';\n");
put(join(root, 'src/b.conv'), 'made up\n');
put(join(root, '.gitattributes'), '*.conv diff=conv\n');
put(join(root, 'pkg/.env.test'), 'hello=made-up-tracked\n');
git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'DS-1 first');
put(join(root, 'pkg/.env'), 'hello=made-up-env\n'); put(join(root, 'config/app.secrets'), 'hello=made-up-listed\n'); put(join(root, 'pkg/b/c.js'), 'const c = 1;\n');
git('add', '-A'); git('commit', '-qm', 'DS-2 env: files'); git('tag', '-a', 'v1', '-m', 'v1');
const blob = git('rev-parse', 'HEAD:pkg/.env').trim(); const tree = git('rev-parse', 'HEAD:pkg').trim();
git('tag', 'data', blob); git('tag', '-a', 'data2', '-m', 'x', blob);
put(join(root, 'config/app.secrets'), 'hello=made-up-changed\n'); git('commit', '-qam', 'DS-3 change');
git('checkout', '-qb', 'side'); put(join(root, 'pkg/b/d.js'), 'const d = 1;\n'); git('add', '-A'); git('commit', '-qm', 'more'); git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'Merge DS-4', 'side');
put(join(root, '.env'), 'hello=made-up\n');
put(join(root, 'notes.txt'), 'made up\n');
put(join(T, 'home/.aws/credentials'), 'made up\n');
put(join(T, 'home/.claude-logins/other/.claude.json'), '{}\n');
put(join(folder, 'K-1.json'), '{}\n');
symlinkSync(join(T, 'home/.aws/credentials'), join(root, 'src/link'));
symlinkSync(join(T, 'home/.aws/credentials'), join(folder, 'link.json'));
git('add', 'src/link'); git('commit', '-qm', 'link');
put(join(T, 'conv.sh'), `#!/bin/sh\ntouch '${T}/ran'\ncat "$1"\n`); execFileSync('chmod', ['+x', join(T, 'conv.sh')]);
git('config', 'diff.conv.textconv', join(T, 'conv.sh')); git('config', 'diff.external', join(T, 'conv.sh'));

const policy = { root, folders: [folder], envFiles: ['config/app.secrets'] };
const taken = (c) => { try { return gitCommand(c, policy); } catch { return null; } };
const run = (c, shell = '/bin/sh') => { const r = spawnSync(shell, ['-c', taken(c) ?? 'exit 99'], { cwd: root, env, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : `exit ${r.status}: ${r.stderr}`; };

const PROMPTS = ['git ls-tree -r --name-only main -- src', 'git show main:src/a.js', "git grep -n 'hello' main -- src", 'git log --oneline main --grep=DS-1',
  "git for-each-ref --sort=-committerdate --count=40 --format='%(refname:short)' refs/heads refs/remotes", 'git diff --stat main...main', 'git log --oneline -20 main -- src',
  'git show --stat HEAD', 'git rev-parse --verify HEAD', 'git merge-base main HEAD', 'git grep -rniE -A 2 "hel+o" HEAD~1', 'git log -p -n 1 main', "git grep -n '<Button' main", 'git grep -e hello --and -e Button main',
  'git show main:pkg/b/c.js', 'git show HEAD^:src/a.js', 'git log --oneline HEAD~1..main', 'git show v1', 'git show v1~1', 'git ls-tree -r --name-only main', 'git log --oneline -5', 'git diff HEAD~1 HEAD -- src', "git log --format='%h %s' main -- src/a.js", 'git for-each-ref --contains=HEAD', "git for-each-ref 'refs/heads/*'"];
for (const c of PROMPTS) t(`taken, and runs: ${c}`, run(c).startsWith('exit '), false);
// The branch list triage.sh's prompt asks for, in its two forms: git knows --exclude from 2.42 on.
git('update-ref', 'refs/remotes/origin/fix/DS-9-x', 'main'); git('update-ref', 'refs/remotes/origin/desk-usage/0123456789abcdef/fix/DS-9-x/20261209101112345', 'main');
const listed = "git for-each-ref --exclude=refs/remotes/origin/desk-usage --sort=-committerdate --count=40 --format='%(refname:short)' refs/heads refs/remotes";
const knows = spawnSync('git', ['-C', root, 'for-each-ref', '--count=1', '--exclude=refs/x'], { env }).status === 0;
t('DS-2098 AC6 a cloud session\'s usage branch is not among the branches triage lists', knows ? run(listed).split('\n').sort() : ['main', 'origin/fix/DS-9-x', 'side'], ['main', 'origin/fix/DS-9-x', 'side']);
t('a search finds what it names', run("git grep -n '<Button' main -- src"), "main:src/a.js:1:const hello = '<Button a>';");
t('the same in zsh, where there is one', spawnSync('zsh', ['-c', 'true']).status === 0 ? run("git grep -n '<Button' main -- src", 'zsh') : "main:src/a.js:1:const hello = '<Button a>';", "main:src/a.js:1:const hello = '<Button a>';");
t('a quote in a pattern stays text', taken('git grep "it\'s"').includes("-e 'it'\\''s' -- "), true);
t('a search leaves env files out, tracked ones too', /made-up/.test(run('git grep hello') + run('git show HEAD~1') + run('git log -p main')), false);
run('git show HEAD~1'); run('git log -p main'); run('git diff HEAD~1 HEAD');
// Every one is refused, or runs and prints nothing of the env files.
const KEPT_OUT = [`git show ${blob}`, `git show ${blob.slice(0, 8)}`, 'git show data', 'git show data2', `git show ${tree}`, `git grep hello ${blob}`, `git grep hello ${tree}`, 'git grep hello data', `git diff ${blob} HEAD`, `git log -p ${blob}`, `git ls-tree ${tree}`,
  'git diff HEAD~1: HEAD:', 'git diff HEAD~2:config HEAD:config', 'git diff HEAD:src/a.js HEAD:pkg/.env', 'git show HEAD HEAD:pkg/.env', 'git show HEAD HEAD:src/a.js', 'git show HEAD:src/a.js HEAD:pkg/b/c.js', 'git show HEAD:src/a.js -- pkg', 'git show HEAD:pkg', 'git show HEAD:',
  'git grep hello HEAD:pkg', 'git grep hello HEAD:', 'git grep hello HEAD:pkg/.env', 'git show HEAD:./pkg/./.env', 'git show HEAD:./config/./app.secrets', 'git show HEAD:config//app.secrets', 'git show HEAD:./src/a.js', 'git show HEAD:pkg/b/../.env',
  "git show 'HEAD^{/env: files}'", "git show 'HEAD^{/env: files}:pkg/.env'", "git show 'HEAD^{tree}'", "git show 'HEAD^{}'", "git show ':/env: files'", 'git show :pkg/.env', 'git show :0:pkg/.env', "git show 'main@{0}'", "git show 'main@{0}:pkg/.env'", 'git show @', "git show 'HEAD^!'", "git show 'HEAD^@'", 'git show ^main', 'git show main..', 'git show ..main',
  'git log -Shello', 'git log -S hello', 'git log -Ghello', 'git log -G hello', 'git log --follow -- pkg/.env', 'git log --follow pkg/.env', 'git ls-tree HEAD:pkg', 'git ls-tree HEAD HEAD~1', 'git rev-parse HEAD:pkg/.env', 'git merge-base HEAD:pkg HEAD', `git for-each-ref --points-at=${blob}`, "git for-each-ref --format='%(raw)' refs/tags", "git for-each-ref --format='%(*raw)' refs/tags", 'git grep hello HEAD~1..HEAD', 'git show no-such-name', 'git show main src/a.js'];
t('refused: a revision that is not a plain name of a commit, or not one file of it', KEPT_OUT.filter((c) => taken(c) !== null), []);
const WHOLE = ['git show', 'git show HEAD~1', 'git show v1', 'git show main~1 main~2', 'git diff HEAD~2 HEAD', 'git diff HEAD~2..HEAD', 'git diff', 'git log -p main', 'git log -p --all', 'git log -U1 main', 'git log --unified=1 --all', 'git log -p main -- pkg config', 'git show v1 -- pkg config', 'git diff v1~1 v1 -- pkg/ config', 'git grep hello', 'git grep hello HEAD', 'git grep hello HEAD -- pkg config', "git grep -n '' v1 -- pkg/ config/", "git log -p --all -- 'pkg/*' 'config/*'"];
t('a read of a whole commit prints nothing of an env file', WHOLE.filter((c) => { const said = run(c); return said.startsWith('exit 9') || /made-up/.test(said); }), []);
t('though git has them to print', /made-up-env[\s\S]*made-up-changed|made-up-changed[\s\S]*made-up-env/.test(git('log', '-p', '--all', '--no-ext-diff', '--no-textconv')), true);
const why = (c) => { try { gitCommand(c, policy); return 'taken'; } catch (e) { return e.message; } };
t('a path with no -- before it is refused, and the refusal says to put one', ['git log main src/a.js', 'git grep hello src', 'git diff src/a.js', 'git show main src/a.js', 'git ls-tree main src', "git log main 'src/*.js'"].filter((c) => !why(c).endsWith('If it is a path, put -- before it')), []);
t('a log still finds a merge by its message', run('git log --oneline main --grep=DS-4').endsWith('Merge DS-4'), true);
t('no program the repo names is started', spawnSync('ls', [join(T, 'ran')]).status === 0, false);

const REFUSED = {
  'another program': ['ls', 'cat src/a.js', 'nl .e*', 'strings .e*', 'od -c .e*', 'gh pr list', 'desk-jira get K-1', 'curl example.com', '/usr/bin/git show main', 'command git show main', 'env git show main', 'A=b git show main', "'' git show main"],
  'more than one command': ['git show main | head', 'git show main; ls', 'git show main && ls', 'git show main & ls', 'git show main\nls', 'git show main\rls', '(git show main)', '{ git show main; }', 'git show main || ls'],
  'what a shell would act on': ['git show $(ls)', 'git show `ls`', 'git show "$HOME"', 'git show "`ls`"', 'git show $HOME', 'git show main > x', 'git grep x < notes.txt', 'git show <(ls)', 'git show main -- *', 'git show main -- src/?.js', 'git show main -- src/[a]', 'git show {main,x}', 'git show =ls', 'git show ~/x', 'git show main \\', "git show 'main", 'git show main #x', 'git show !!'],
  'another subcommand or a git option': ['git', 'git status', 'git blame src/a.js', 'git cat-file -p HEAD', 'git config -l', 'git fetch', 'git push', 'git commit -m x', 'git branch -D x', 'git archive main', 'git -C /tmp show main', 'git -c a.b=c show main', 'git --git-dir=x show main', 'git --exec-path=x show main', 'git -p show main'],
  'an option not known, or shortened': ['git grep --open=true x', 'git grep --op=true x', 'git grep --open-files-in-pager=true x', 'git grep -Otrue x', 'git grep -nOtrue x', 'git grep -O x', 'git grep --untracked x', 'git grep --unt x', 'git grep --no-index x', 'git grep --no-exclude-standard x', 'git grep --textconv x', 'git grep -f notes.txt', 'git grep --file=notes.txt',
    'git log --output=x', 'git log --outp=x', 'git log --ext-diff', 'git show --textconv', 'git diff --no-index a b', 'git diff --no-i a b', 'git log --show-signature', "git log --format='%G?'", "git log --pretty='%GK'", "git for-each-ref --format='%(signature)'", 'git log --stdin', 'git show --name-onl HEAD', 'git log --format', 'git log --max-count=x', 'git log -n', 'git diff --submodule=diff', 'git grep --recurse-submodules x'],
  'a path outside, an env file or git\'s own': ['git diff /dev/null src/a.js', 'git show main -- /etc/hosts', 'git show main -- ../x', 'git show main:../x', 'git log main -- src/../../x', 'git show main:.env', 'git show main:.ENV', 'git show main:pkg/.env.test', 'git grep x -- .env', "git grep x -- '.env'", 'git log main -- config/app.secrets', 'git show main:Config/App.Secrets', 'git diff .env', 'git ls-tree main -- .git', 'git grep x -- .git/config', "git grep x -- ':(top).env'", "git grep x -- ':/x'", 'git show :src/a.js', "git show main -- '~/x'", 'git grep hello main:.env', 'git diff HEAD:src/a.js notes.txt'],
};
for (const [what, commands] of Object.entries(REFUSED)) t(`refused: ${what}`, commands.filter((c) => taken(c) !== null), []);
t('refused: a command too long, empty or not text', [`git grep ${'x'.repeat(5000)}`, '', '   ', null, 7, 'git show main\u0000', 'git show main\u2028'].filter((c) => taken(c) !== null), []);

const opens = (p) => { try { readable(p, policy); return true; } catch { return false; } };
t('Read opens a tracked file and a triage record', [join(root, 'src/a.js'), join(folder, 'K-1.json')].map(opens), [true, true]);
t('Read opens nothing else', [join(root, '.env'), join(root, 'pkg/.env.test'), join(root, 'config/app.secrets'), join(root, 'notes.txt'), join(root, 'src/link'), join(folder, 'link.json'), join(root, '.git/config'), join(root, 'src'), root, folder,
  join(folder, '..', '..', 'home/.aws/credentials'), join(T, 'home/.aws/credentials'), join(T, 'home/.claude-logins/other/.claude.json'), '/etc/hosts', 'src/a.js', '~/x', join(root, 'no-such-file'), null].filter(opens), []);

const good = put(join(T, 'policy.json'), JSON.stringify(policy));
const hook = (input, file = good, script = HOOK) => { const r = spawnSync(process.execPath, [script, file], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env }); return [r.status, r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null]; };
const bash = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command, ...extra } });
const [status, said] = hook(bash('git show main:src/a.js', { run_in_background: true, dangerouslyDisableSandbox: true }));
t('the hook allows a read, and runs its own wording of it with nothing else the call asked for', [status, said.permissionDecision, Object.keys(said.updatedInput), said.updatedInput.command], [0, 'allow', ['command', 'description'], taken('git show main:src/a.js')]);
t('it refuses with exit 2 and allows nothing', [bash('ls'), { tool_name: 'Write', tool_input: {} }, { tool_name: 'Read', tool_input: {} }, { tool_name: 'Bash' }, {}, 'not json', ''].map((x) => hook(x)), Array(7).fill([2, null]));
t('so it does on a policy it cannot read', [join(T, 'none.json'), put(join(T, 'bad.json'), '{'), put(join(T, 'part.json'), JSON.stringify({ root }))].map((f) => hook(bash('git show main'), f)), Array(3).fill([2, null]));
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
