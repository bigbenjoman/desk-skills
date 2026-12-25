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
put(join(root, '.env'), 'hello=made-up\n');
put(join(root, 'config/app.secrets'), 'hello=made-up\n');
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
  'git show --stat HEAD', 'git rev-parse --verify HEAD', 'git merge-base main HEAD', 'git grep -rniE -A 2 "hel+o" HEAD~1', 'git log -p -n 1 main', "git grep -n '<Button' main", 'git grep -e hello --and -e Button main', 'git diff HEAD~1:src/a.js HEAD:src/a.js'];
for (const c of PROMPTS) t(`taken, and runs: ${c}`, run(c).startsWith('exit '), false);
t('a search finds what it names', run("git grep -n '<Button' main -- src"), "main:src/a.js:1:const hello = '<Button a>';");
t('the same in zsh, where there is one', spawnSync('zsh', ['-c', 'true']).status === 0 ? run("git grep -n '<Button' main -- src", 'zsh') : "main:src/a.js:1:const hello = '<Button a>';", "main:src/a.js:1:const hello = '<Button a>';");
t('a quote in a pattern stays text', taken('git grep "it\'s"').includes("-e 'it'\\''s' -- "), true);
t('a search leaves env files out, tracked ones too', /made-up/.test(run('git grep hello') + run('git show HEAD~1') + run('git log -p main')), false);
run('git show HEAD~1'); run('git log -p main'); run('git diff HEAD~1 HEAD');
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
