// suite: playwright lookup and saved GitHub login
// layer: L2
// findPlaywright: desk's own pinned Playwright, never the repo's; DESK_PLAYWRIGHT overrides it.
// The saved login: a storage state, and whether it is missing or expired before a browser opens.
import { mkdirSync, writeFileSync, readFileSync, rmSync, statSync, existsSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPlaywright, importPlaywright, sessionFile, githubCookies, saveSession, loadSessionCookies, loginState } from '../desk/bin/find-playwright.mjs';
import { findDisplay } from '../desk/bin/x-display.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const put = (r, ...p) => { mkdirSync(join(r, ...p), { recursive: true }); const f = join(r, ...p, 'index.mjs'); writeFileSync(f, 'export const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH;\n'); return f; };
delete process.env.DESK_PLAYWRIGHT;
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');

// A repo with its own Playwright, run from inside it: desk's copy still wins.
const repo = scratch('desk-pw-repo-');
writeFileSync(join(repo, 'package.json'), '{}');
const repoOwn = put(repo, 'node_modules', 'playwright');
const cwd = process.cwd();
process.chdir(repo);
const desk = scratch('desk-pw-home-');
const own = put(desk, 'playwright', 'node_modules', 'playwright');
const found = findPlaywright(desk);
t("desk's copy first", found.entry, own);
t("desk's copy runs on desk's browsers", found.browsers, join(desk, 'playwright', 'browsers'));

const none = scratch('desk-pw-none-');
const miss = findPlaywright(none);
t("no desk copy: the repo's own is never used", miss.entry, null);
t('nothing installed lists what it tried', miss.tried.join(','), join(none, 'playwright', 'node_modules', 'playwright', 'index.mjs'));
process.chdir(cwd);

process.env.DESK_PLAYWRIGHT = repoOwn;
const over = findPlaywright(desk);
t('DESK_PLAYWRIGHT overrides it', over.entry, repoOwn);
t('DESK_PLAYWRIGHT keeps its own browsers', over.browsers, null);
delete process.env.DESK_PLAYWRIGHT;

// The browsers path is in place before Playwright first reads it, and left alone for an override.
process.env.PLAYWRIGHT_BROWSERS_PATH = '/elsewhere';
t('import sets the browsers path first', (await importPlaywright(found)).browsers, found.browsers);
process.env.PLAYWRIGHT_BROWSERS_PATH = '/elsewhere';
await importPlaywright(over);
t('an override import leaves the browsers path', process.env.PLAYWRIGHT_BROWSERS_PATH, '/elsewhere');
delete process.env.PLAYWRIGHT_BROWSERS_PATH;

// The saved GitHub login: github.com cookies only, owner-only on every write.
const dir = scratch('desk-session-');
const profile = join(dir, 'desk-profile');
const ctx = { cookies: async () => [
  { name: 'user_session', domain: 'github.com' }, { name: '_gh_sess', domain: '.github.com' },
  { name: 'x', domain: 'gist.github.com' }, { name: 'y', domain: 'notgithub.com' }, { name: 'z', domain: 'example.com' }] };
t('github cookies only', (await githubCookies(ctx)).map((c) => c.name).join(','), 'user_session,_gh_sess,x');
t('no session file loads nothing', loadSessionCookies(profile).length, 0);
writeFileSync(sessionFile(profile), '{}', { mode: 0o644 });
const file = saveSession(profile, 'me', await githubCookies(ctx));
t('re-save tightens a wider file to 0600', (statSync(file).mode & 0o777).toString(8), '600');
t('saved cookies load back', loadSessionCookies(profile).length, 3);
t('the saved login is a storage state the MCP can load', JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).origins), '[]');

// Before a browser opens: no login, an expired one, and one only GitHub can judge.
const at = (expires) => [{ name: 'user_session', domain: 'github.com', expires }];
const NOW = Date.parse('2026-10-18T12:00:00Z');
writeFileSync(file, '{"cookies": [], "origins": []}');
t("install.sh's empty placeholder reads as no login", loginState(profile, NOW).status, 'missing');
saveSession(profile, 'me', at(NOW / 1000 - 60));
t('a login cookie past its expiry reads as expired', loginState(profile, NOW).status, 'expired');
t('the expiry says when', loginState(profile, NOW).expiredAt, '2026-10-18T11:59:00.000Z');
saveSession(profile, 'me', at(NOW / 1000 + 60));
t('a login cookie not yet expired is ok', loginState(profile, NOW).status, 'ok');
saveSession(profile, 'me', at(-1));
t('a session cookie is left to the page check', loginState(profile, NOW).status, 'ok');
t('no file at all is no login', loginState(join(dir, 'other'), NOW).status, 'missing');

// github-signin.mjs end to end, on a fake Playwright: its browser "signs in" as FAKE_LOGIN (or never,
// when that is empty) and holds the cookies above. No real browser, GitHub or ~/.claude.
const fake = join(dir, 'fake-playwright.mjs');
writeFileSync(fake, `const cookies = ${JSON.stringify(await ctx.cookies())};
const page = { goto: async () => {}, waitForTimeout: async () => {}, evaluate: async () => process.env.FAKE_LOGIN };
import { writeFileSync } from 'node:fs';
const opened = () => {
  if (process.env.FAKE_ERROR) throw new Error(process.env.FAKE_ERROR);
  if (process.env.FAKE_OPENED) writeFileSync(process.env.FAKE_OPENED, process.env.DISPLAY ?? '');
};
export const chromium = { launchPersistentContext: async () => opened() ?? ({ pages: () => [page], newPage: async () => page, cookies: async () => cookies, close: async () => {} }) };
`);
const signin = (env) => spawnSync(process.execPath, [join(BIN, 'github-signin.mjs')], {
  encoding: 'utf8', env: { ...process.env, HOME: dir, DESK_HOME: join(dir, 'desk'), DESK_BROWSER_PROFILE: join(dir, 'signin-profile'), DESK_PLATFORM: 'linux', DESK_WSL: '0', DISPLAY: ':0', ...env },
});
const signed = signin({ DESK_PLAYWRIGHT: fake, FAKE_LOGIN: 'octocat' });
const saved = JSON.parse(readFileSync(sessionFile(join(dir, 'signin-profile')), 'utf8'));
t('signin: a signed-in page exits 0', signed.status, 0);
t('signin: it saves the login under the page\'s user', saved.user, 'octocat');
t('signin: only the github.com cookies are saved', saved.cookies.map((c) => c.name).join(','), 'user_session,_gh_sess,x');
t('signin: the saved file is owner-only', (statSync(sessionFile(join(dir, 'signin-profile'))).mode & 0o777).toString(8), '600');
const never = signin({ DESK_PLAYWRIGHT: fake, DESK_BROWSER_PROFILE: join(dir, 'never-profile'), FAKE_LOGIN: '' });
t('signin: no sign-in within the wait exits 1', never.status, 1);
t('signin: and saves nothing', existsSync(sessionFile(join(dir, 'never-profile'))), false);
const noPw = signin({ DESK_PLAYWRIGHT: '' });
t('signin: no Playwright exits 6', noPw.status, 6);
t('signin: and names what it tried', noPw.stderr.includes(join(dir, 'desk', 'playwright')), true);

// --help prints the usage and exit codes and opens no browser (a Playwright that would sign in is
// on the path); an unknown argument is refused.
const help = spawnSync(process.execPath, [join(BIN, 'github-signin.mjs'), '--help'], { encoding: 'utf8', env: { ...process.env, HOME: dir, DESK_PLAYWRIGHT: fake, FAKE_LOGIN: 'octocat', DESK_BROWSER_PROFILE: join(dir, 'help-profile') } });
t('signin: --help exits 0 with its usage and exit codes', help.status === 0 && help.stdout.includes('node ~/.claude/desk/bin/github-signin.mjs') && help.stdout.includes('Exit codes: 0 signed in') && !help.stdout.includes('//'), true);
t('signin: and opens no browser: nothing is saved', existsSync(sessionFile(join(dir, 'help-profile'))) || existsSync(join(dir, 'help-profile')), false);
t('signin: an unknown argument exits 2, naming it', (() => { const r = spawnSync(process.execPath, [join(BIN, 'github-signin.mjs'), '--bogus'], { encoding: 'utf8', env: { ...process.env, HOME: dir, DESK_PLAYWRIGHT: fake, FAKE_LOGIN: 'octocat', DESK_BROWSER_PROFILE: join(dir, 'bogus2-profile') } }); return `${r.status} ${r.stderr.includes('"--bogus"')} ${existsSync(join(dir, 'bogus2-profile'))}`; })(), '2 true false');

// The X display the sign-in window opens on (DS-1541), in a scratch WSL: wsl.conf's automount root, the
// mounts, WSLg's sockets and /tmp/.X11-unix are all under <dir>/<name>.
const servers = [];
const socket = async (folder) => {
  mkdirSync(folder, { recursive: true });
  const s = createServer();
  servers.push(s);
  // By a relative path: a socket's path is capped at 107 bytes, which a scratch folder's can pass.
  const was = process.cwd();
  process.chdir(folder);
  await new Promise((done) => { s.listen('X0', done); });
  process.chdir(was);
};
// A scratch WSL: `conf` the automount root wsl.conf names (none: no wsl.conf), `mount` where a wslg is
// mounted, `wslg` the folder whose .X11-unix holds WSLg's socket.
async function wsl(name, { conf, mount, wslg }) {
  const at = join(dir, name);
  mkdirSync(at);
  writeFileSync(join(at, 'mounts'), mount ? `none ${join(at, mount)} tmpfs rw,relatime 0 0\n` : '');
  if (conf) writeFileSync(join(at, 'wsl.conf'), `[automount]\nroot = ${join(at, conf)}\n`);
  if (wslg) await socket(join(at, wslg, '.X11-unix'));
  const x11 = join(at, 'x');
  const opened = join(at, 'opened');
  const env = { DESK_WSL: '1', DESK_WSL_CONF: join(at, 'wsl.conf'), DESK_PROC_MOUNTS: join(at, 'mounts'), DESK_X11_DIR: x11,
    DESK_PLAYWRIGHT: fake, DESK_BROWSER_PROFILE: join(at, 'profile'), FAKE_LOGIN: 'octocat', FAKE_OPENED: opened };
  return { at, x11, env, run: (more) => signin({ ...env, ...more }), display: () => (existsSync(opened) ? readFileSync(opened, 'utf8') : null) };
}
const linkOf = (f) => (lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink() ? readlinkSync(f) : null);

const win = await wsl('a', { conf: 'win', wslg: 'win/wslg' });
const winRun = win.run();
t('DS-1541 AC1 a /win automount root: the sign-in links /tmp/.X11-unix to WSLg\'s and opens the browser', `${winRun.status} ${linkOf(win.x11) === join(win.at, 'win/wslg/.X11-unix')} ${win.display()}`, '0 true :0');
t('DS-1541 AC1 and once linked, changes nothing', JSON.stringify([win.run().status, findDisplay({ env: { ...win.env, DESK_PLATFORM: 'linux', DISPLAY: ':0' } })]), '[0,{"ok":true}]');

// /mnt is read from the real filesystem, so the folder is one nothing mounts.
t('DS-1541 AC4 with no wsl.conf the root is /mnt', findDisplay({ env: { DESK_PLATFORM: 'linux', DESK_WSL: '1', DESK_WSL_CONF: join(dir, 'none'), DESK_PROC_MOUNTS: join(dir, 'none'), DESK_X11_DIR: join(dir, 'none') } }).why?.includes('/mnt/wslg/.X11-unix') ?? existsSync('/mnt/wslg/.X11-unix/X0'), true);
const mnt = await wsl('b', { conf: 'mnt', wslg: 'mnt/wslg' });
t('DS-1541 AC4 a /mnt automount root is linked, with DISPLAY unset', `${mnt.run({ DISPLAY: '' }).status} ${linkOf(mnt.x11) === join(mnt.at, 'mnt/wslg/.X11-unix')} ${mnt.display()}`, '0 true :0');
const mounted = await wsl('c', { mount: 'win/wslg', wslg: 'win/wslg' });
t('DS-1541 AC1 a wslg named only in /proc/mounts is linked', `${mounted.run().status} ${linkOf(mounted.x11) === join(mounted.at, 'win/wslg/.X11-unix')}`, '0 true');

const stale = await wsl('d', { conf: 'win', wslg: 'win/wslg' });
symlinkSync(join(stale.at, 'gone'), stale.x11);
t('DS-1541 a link left pointing at a folder that has moved is replaced', `${stale.run().status} ${linkOf(stale.x11) === join(stale.at, 'win/wslg/.X11-unix')}`, '0 true');
const held = await wsl('e', { conf: 'win', wslg: 'win/wslg' });
mkdirSync(held.x11);
t('DS-1541 a /tmp/.X11-unix folder without the socket gets a link to it', `${held.run().status} ${linkOf(join(held.x11, 'X0')) === join(held.at, 'win/wslg/.X11-unix/X0')}`, '0 true');
const blocked = await wsl('f', { conf: 'win', wslg: 'win/wslg' });
writeFileSync(blocked.x11, '');
const notLinked = blocked.run({ DISPLAY: '' });
t('DS-1541 a link that cannot be made exits 6 with the command that makes it', `${notLinked.status} ${notLinked.stderr.trim().split('\n').length} ${notLinked.stderr.includes(`Fix: sudo ln -sfn ${join(blocked.at, 'win/wslg/.X11-unix')} ${blocked.x11}`)}`, '6 1 true');

// No display at all: one line, no stack trace, no browser.
const off = await wsl('g', { conf: 'win' });
const offRun = off.run({ DISPLAY: '' });
t('DS-1541 AC2 no WSLg: exits 6 with one line naming WSLg and the fix', `${offRun.status} ${offRun.stderr.trim().split('\n').length} ${offRun.stderr.includes(`WSLg is not running (no X0 socket in ${join(off.at, 'win/wslg/.X11-unix')})`)} ${offRun.stderr.includes('Fix: run wsl --shutdown')}`, '6 1 true true');
t('DS-1541 AC2 and opens no browser', off.display(), null);
t('DS-1541 AC2 a DISPLAY set with no WSLg and nothing answering: the same one line', off.run({ FAKE_ERROR: 'launch: Missing X server or $DISPLAY\n  at stack' }).stderr, offRun.stderr);
t('DS-1541 a DISPLAY answered over TCP, with no socket file, still opens', `${off.run().status} ${off.display()}`, '0 :0');
const bare = { DESK_PLAYWRIGHT: fake, DISPLAY: '', WAYLAND_DISPLAY: '', DESK_X11_DIR: join(dir, 'none') };
const noX = signin(bare);
t('DS-1541 AC2 Linux with no DISPLAY: exits 6 with one line naming it', `${noX.status} ${noX.stderr.trim()}`, "6 [signin] no X display for the browser window: DISPLAY is not set. Fix: open a terminal on a computer with a screen (not over SSH) and run the sign-in there");
const dead = signin({ DESK_PLAYWRIGHT: fake, DISPLAY: ':7', FAKE_ERROR: 'launch: Missing X server or $DISPLAY\n  at stack' });
t('DS-1541 AC2 a DISPLAY nothing answers on: one line, no stack trace', `${dead.status} ${dead.stderr.trim().split('\n').length} ${dead.stderr.includes('nothing answers on DISPLAY :7')}`, '6 1 true');
t('DS-1541 another launch failure is still told as it is', signin({ DESK_PLAYWRIGHT: fake, FAKE_ERROR: 'no browser build' }).stderr.includes('no browser build'), true);

// A pass runs with no DISPLAY of its own, so a running X server is enough for it.
await socket(join(dir, 'xorg'));
const pass = { ...bare, DESK_PLATFORM: 'linux', DESK_WSL: '0' };
t('DS-1541 AC3 a pass on a Linux desktop finds the X server its own DISPLAY does not name', `${findDisplay({ background: true, env: { ...pass, DESK_X11_DIR: join(dir, 'xorg') } }).ok} ${findDisplay({ background: true, env: pass }).ok}`, 'true false');
t('DS-1541 macOS needs no X display', findDisplay({ env: { DESK_PLATFORM: 'darwin' } }).ok, true);
for (const s of servers) s.close();

for (const r of [repo, desk, none, dir]) rmSync(r, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
