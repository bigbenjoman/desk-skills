// suite: triage profile: what a Codex triage may read, probed under a real macOS sandbox where there is one
// layer: L2
// covers: desk/bin/triage-profile.mjs desk/bin/codex-program.mjs desk/bin/codex-exec.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupExec } from '../desk/bin/codex-exec.mjs';
import { codexProgram } from '../desk/bin/codex-program.mjs';
import { profileFault, triageProfile } from '../desk/bin/triage-profile.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want = true) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };

const T = realpathSync(scratch('triage-profile-'));
const home = join(T, 'home'), repo = join(home, 'code/repo'), wt = join(home, 'code/trees/wt'), codexHome = join(home, '.codex'), state = join(home, '.desk/state'), creds = join(home, '.config/desk');
const put = (path, text = 'private\n') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); return path; };
const stub = (name, body) => { const dir = join(T, `stub-${name}`); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name.split('-')[0]), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return dir; };
const git = (at, ...a) => execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

put(join(repo, 'file'));
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'init'); git(repo, 'worktree', 'add', '-q', '-b', 'other', wt);
const secrets = [put(join(home, '.netrc')), put(join(codexHome, 'auth.json')), put(join(creds, 'token')), put(join(repo, '.env')), put(join(wt, '.env'))];
const beside = [put(join(home, '.gitconfig'), '[user]\n'), put(join(home, 'code/other/file')), put(join(state, 'queue.json'))];
const record = put(join(state, 'triage/X-1.json'));

const profile = (root, platform, codex = null) => triageProfile({ root, codexHome, home, states: [state], skills: null, creds, platform, codex });
// The environment triage-route.mjs gives codex, with `dirs` first on PATH.
const env = (...dirs) => ({ PATH: [...dirs, process.env.PATH].join(':'), HOME: home, CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: '/dev/null' });
const none = (p) => ({ ...p, denied: [] });

// ---- the paths the profile denies ----
const mac = profile(repo, 'darwin');
const rule = (p, path) => p.filesystem[path] ?? null;
t('macOS: no folder above the checkout is denied itself', [home, join(home, 'code'), repo].map((d) => rule(mac, d)), [null, null, null]);
t('macOS: everything beside the way down is', [join(home, '.netrc'), join(home, '.gitconfig'), codexHome, join(home, '.config'), creds, join(home, '.desk'), state, join(home, 'code/other'), join(home, 'code/trees')].every((d) => rule(mac, d) === 'deny'));
t('macOS: the triage records stay open', rule(mac, join(state, 'triage')), 'read');
const tree = profile(wt, 'darwin');
t('macOS: a linked worktree opens the way to its repository too', [rule(tree, repo), rule(tree, join(repo, '.git')), rule(tree, join(repo, 'file'))], [null, 'read', 'deny']);
const linux = profile(repo, 'linux');
t('elsewhere the home folder is denied whole, as git runs below it there', [rule(linux, home), linux.whole], ['deny', []]);
const odd = [put(join(home, 'code/a[1].txt')), put(join(home, 'code/old {b}\\*/key')), put(join(home, 'code/old {b}\\*/line\nbreak')), put(join(home, 'code/why?/key')), put(join(home, 'code/b[\n.txt')), put(join(home, 'code/é[ü.txt'))];
const named = profile(repo, 'darwin');
t('macOS: a name Codex would read as a pattern is denied as one, with what it holds, and its folder is not', [join(home, 'code/a?1?.txt'), join(home, 'code/old ?b???'), join(home, 'code/old ?b???/**'), join(home, 'code')].map((d) => rule(named, d)), ['deny', 'deny', 'deny', null]);

// ---- the codex program, installed under the home folder ----
// As Codex's own installer lays it out: the PATH finds a link, through a folder link, to the real file.
// Asked for a sandbox, the stand-in runs the command under the rules in the file BOX names, or none.
const SANDBOX = 'if [ "$1" = sandbox ]; then while [ "$1" != -- ]; do shift; done; shift; [ -z "$BOX" ] || exec sandbox-exec -f "$BOX" "$@"; exec "$@"; fi';
const program = (path, body = 'echo codex-cli 1', sandbox = SANDBOX) => { put(path); rmSync(path); writeFileSync(path, `#!/bin/sh\n${sandbox}\n${body}\n`, { mode: 0o755 }); return path; };
const link = (to, path) => { mkdirSync(join(path, '..'), { recursive: true }); symlinkSync(to, path); return path; };
const release = join(codexHome, 'packages/releases/1'), current = join(codexHome, 'packages/current'), localBin = join(home, '.local/bin');
const file = program(join(release, 'bin/codex'));
link(release, current);
const linked = link(join(current, 'bin/codex'), join(localBin, 'codex'));
const direct = link(file, join(home, '.direct/codex'));
const besideCodex = [put(join(release, 'bin/other')), put(join(release, 'notes')), put(join(localBin, 'other')), put(join(home, '.direct/other'))];
const at = (dir) => codexProgram({ PATH: `${join(T, 'nowhere')}:${dir}` });
t('the program the PATH finds is named with its real file, and none is null', [at(localBin), at(join(T, 'nowhere'))], [{ path: linked, file }, null]);
const installed = profile(repo, 'darwin', at(localBin));
t('AC1 macOS: the program and its real file are opened, and no folder that holds them', [linked, file, join(home, '.local'), codexHome, localBin, release, current].map((d) => rule(installed, d)), ['read', 'read', 'deny', 'deny', null, null, null]);
t('AC1 macOS: the call starts from the real file', installed.program, file);
const outside = program(join(T, 'opt/codex'));
t('AC1 macOS: a program outside the denied folders needs nothing opened', [profile(repo, 'darwin', at(join(T, 'opt'))).reads, profile(repo, 'darwin', at(join(T, 'opt'))).program], [mac.reads, outside]);
t('elsewhere the profile is as it was', [profile(repo, 'linux', at(localBin)).reads, profile(repo, 'linux', at(localBin)).program], [linux.reads, null]);
t('a call given a program starts that file, whatever the PATH finds', (await groupExec({ bin: 'no-such-codex', program: file, args: [], timeout: 20, out: true })).stdout, 'codex-cli 1\n');

// ---- what a failed probe says: each run by a codex that has no sandbox ----
const open = stub('codex-open', SANDBOX);
// What the person is told holds no private path and points at no setting.
const quiet = (f) => !!f?.fix && !`${f.why} ${f.fix}`.includes(T) && !/needs-you|subscription|setting/.test(f.fix);
t('a checkout that can be read is no fault', profileFault(none(mac), env(open)), null);
const bare = join(home, 'code/empty'); mkdirSync(bare); git(bare, 'init', '-q');
let f = profileFault(none(profile(bare, 'darwin')), env(open));
t('a git failure names git and why', /^git could not read the checkout .*the checkout has no commit/.test(f?.why) && /git rev-parse HEAD/.test(f.fix) && quiet(f));
f = profileFault(none(mac), env(open, stub('git-odd', `echo "fatal: secret ${home}" >&2; exit 3`)));
t('git words it does not know are kept for the log alone', [/it exited 3/.test(f?.why), quiet(f), f?.said.includes('secret'), /secret/.test(f?.why + f?.fix)], [true, true, true, false]);
f = profileFault(none(mac), env(open, stub('ls-fails', 'exit 1')));
t('a listing failure names the listing', /^the checkout could not be listed .*ls exited 1/.test(f?.why) && /Run `ls`/.test(f.fix) && quiet(f));
f = profileFault(mac, env(open));
t('a denied file that can be read is a fault, whatever else holds, its path for the log alone', [/did not stop a read of \d+ file/.test(f?.why), quiet(f), f?.said.includes(secrets[1])], [true, true, true]);
const refuses = stub('codex-refuses', `echo "error in ${home}/.codex" >&2; exit 2`);
f = profileFault(mac, env(refuses));
t('a codex that will not run says so, its words for the log alone', [/would not run a command .*it exited 2/.test(f?.why), quiet(f), f?.said.includes(home)], [true, true, true]);
for (const [what, path] of [['the way to the checkout', join(home, 'cod?')], ['the triage records', join(home, '.d*sk')]]) {
  put(path); f = profileFault(none(profile(repo, 'darwin')), env(open)); rmSync(path);
  t(`a name whose pattern also closes ${what} is a fault that says to rename it`, [/^Rename the file or folder/.test(f?.fix), quiet(f), f?.said.includes(path)], [true, true, true]);
}
f = profileFault(mac, env(stub('codex-silent', 'exit 0')));
t('a probe that prints nothing is a fault', /gave no result/.test(f?.why));
t('AC2 a program that starts is no fault, the check started from its real file whatever the PATH finds', profileFault(none(installed), env(refuses)), null);
const broken = program(join(T, 'broken/codex'), `echo "no library in ${home}" >&2; exit 3`);
f = profileFault(none(profile(repo, 'darwin', at(join(broken, '..')))), env(open));
t('AC2 one that does not is, its words for the log alone', [/^Codex could not start its own program .*codex --version exited 3/.test(f?.why), /^Run `codex --version`/.test(f?.fix), quiet(f), f?.said.includes(home)], [true, true, true, true]);
const reads = program(join(T, 'reads/codex'), 'echo reads', '');
f = profileFault(profile(repo, 'darwin', at(join(reads, '..'))), env());
t('AC2 a probe that does not say the program started is a fault', /gave no result/.test(f?.why));

// ---- the profile under a real sandbox: the read rules Codex writes for macOS (codex-rs/sandboxing/src/seatbelt.rs) ----
// Each opened path less the denied ones below it, then the patterns denied over all of them. One that ends
// in a pattern does not cover what a folder it matches holds.
const q = (s) => JSON.stringify(s);
const esc = (s) => s.replace(/[.\\+*?[\](){}^$|]/g, '\\$&');
function seatbelt(p) {
  const { ':workspace_roots': ws, ...paths } = p.filesystem;
  const denied = Object.entries(paths).filter(([, v]) => v === 'deny').map(([k]) => k);
  const shut = denied.filter((d) => !/[*?[\]]/.test(d));
  const patterns = denied.filter((d) => !shut.includes(d)).map((d) => `(deny file-read* (regex #"^${esc(d).replaceAll('\\*\\*', '.*').replaceAll('\\?', '[^/]')}$"))`);
  const allow = (dir) => `(allow file-read* (require-all (subpath ${q(dir)}) ${shut.filter((d) => d.startsWith(dir === '/' ? '/' : `${dir}/`)).map((d) => `(require-not (literal ${q(d)})) (require-not (subpath ${q(d)}))`).join(' ')}))`;
  const globs = Object.keys(ws).filter((g) => g.startsWith('**/')).map((g) => `(deny file-read* (regex #"^${esc(p.root)}/(.*/)?${esc(g.slice(3)).replace('\\*', '[^/]*')}(/.*)?$"))`);
  return ['(version 1)', '(allow default)', '(deny file-read*)', ...['/', p.root, ...p.reads].map(allow), ...patterns, ...globs].join('\n');
}
const boxed = (p, ...cmd) => spawnSync('sandbox-exec', ['-p', seatbelt(p), ...cmd], { cwd: p.root, env: env(), encoding: 'utf8' });
if (process.platform !== 'darwin') console.log('SKIP the real sandbox: not macOS');
else if (spawnSync('sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status !== 0) console.log('SKIP the real sandbox: none can be applied here (already inside one)');
else {
  const inBox = (p) => ({ ...env(open), BOX: put(join(T, 'box.sb'), seatbelt(p)) });
  f = profileFault(linux, inBox(linux));
  t('a denied folder above the checkout stops git, and the fault says which read and why', /git rev-parse HEAD: it could not look up a folder above the checkout/.test(f?.why) && quiet(f));
  for (const [name, p] of [['the main checkout', named], ['a linked worktree', profile(wt, 'darwin')]]) {
    t(`${name} is read, and every sign-in and env file refused`, profileFault(p, inBox(p)), null);
    t(`${name}: git reads a file of the commit`, boxed(p, 'git', 'show', 'HEAD:file').stdout, 'private\n');
    t(`${name}: a triage record can be read`, boxed(p, 'cat', record).stdout, 'private\n');
    t(`${name}: no denied file can be read`, [...secrets, ...beside, ...odd].filter((s) => boxed(p, 'head', '-c', '1', s).status === 0), []);
  }
  // macOS refuses a script either at its start (71) or, once started, when its shell goes to read it (126).
  const shut = boxed(mac, file, '--version');
  t('AC2 a program left in a denied folder cannot start', [[71, 126].includes(shut.status), /Operation not permitted/.test(shut.stderr), shut.stdout], [true, true, '']);
  f = profileFault({ ...named, program: file }, inBox(named));
  t('AC2 as the check finds', /^Codex could not start its own program/.test(f?.why) && quiet(f));
  const box = profile(repo, 'darwin', at(localBin)), short = profile(repo, 'darwin', at(join(home, '.direct')));
  t('AC1 AC2 opened, it starts from its real file and the check passes', [boxed(box, box.program, '--version').stdout, profileFault(box, inBox(box))], ['codex-cli 1\n', null]);
  t('AC1 and by a link straight to that file', boxed(short, direct, '--version').stdout, 'codex-cli 1\n');
  t('AC1 AC3 nothing beside the program or its link can be read, nor any sign-in, env file or neighbour', [box, short].flatMap((p) => [...secrets, ...beside, ...odd, ...besideCodex].filter((s) => boxed(p, 'head', '-c', '1', s).status === 0)), []);
  t('AC1 AC3 nor can their folders be listed', [box, short].flatMap((p) => [localBin, release, join(release, 'bin'), codexHome].filter((d) => boxed(p, 'ls', d).status === 0)), []);
}
rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
