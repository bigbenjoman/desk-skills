// suite: notify: which notifier the supervisor uses on each computer
// layer: L1
// notify.mjs's notifiers() with a fake platform and a fake PATH lookup: osascript on macOS; on Linux
// notify-send where it is there, then a Windows toast through powershell.exe (WSL); else none. Runs nothing.
// windowsTool finds a Windows tool under WSL's automount root when PATH does not have it (DS-1462 AC4).
import { mkdirSync, writeFileSync } from 'node:fs';
import { scratch } from './scratch.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const { automountRoot, notifiers, windowsTool } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'notify.mjs'));
const { windowsPath } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'wsl-tools.mjs'));
const has = (...cmds) => (c) => cmds.includes(c);
const TITLE = "desk: acme__widgets";
const BODY = "Check-in 09:00: it's 1 question; $(rm -rf ~) `x`";

let n = notifiers(TITLE, BODY, { plat: 'darwin', has: has() })[0];
t('macOS uses osascript, title and body as arguments', `${n[0]} ${n[1].slice(-2).join('|')}`, `osascript ${TITLE}|${BODY}`);
const both = notifiers(TITLE, BODY, { plat: 'linux', has: has('notify-send', 'powershell.exe') });
t('Linux tries notify-send first, then the WSL toast', both.map((x) => x[0]).join(' '), 'notify-send powershell.exe');
n = both[0];
t('notify-send gets title and body as arguments', `${n[0]} ${n[1].slice(-2).join('|')}`, `notify-send ${TITLE}|${BODY}`);
n = notifiers(TITLE, BODY, { plat: 'linux', has: has('powershell.exe') })[0];
t('WSL without notify-send uses powershell.exe with an encoded command', `${n[0]} ${n[1][2]}`, 'powershell.exe -EncodedCommand');
const script = Buffer.from(n[1][3], 'base64').toString('utf16le');
t('the toast carries the title as a PowerShell string', script.includes(`CreateTextNode('${TITLE}')`), true);
t('the body is one PowerShell string, its quote doubled and nothing else read', script.includes("CreateTextNode('Check-in 09:00: it''s 1 question; $(rm -rf ~) `x`')"), true);
t('Linux with neither has no notifier', notifiers(TITLE, BODY, { plat: 'linux', has: has(), ps: null }).length, 0);
t('Windows itself has no notifier', notifiers(TITLE, BODY, { plat: 'win32', has: has('powershell.exe') }).length, 0);

// DS-1462 AC4: wsl.conf moved the automount root to /win/, and the supervisor's PATH still names /mnt/c.
const T = scratch('test-notify-');
{
  const conf = join(T, 'wsl.conf');
  writeFileSync(conf, '[boot]\nsystemd=true\nroot = /nope/\n\n[automount]\nenabled = true\nroot = /win  # moved\n');
  t('the automount root is read from wsl.conf [automount], ending in a slash', automountRoot({ DESK_WSL_CONF: conf }), '/win/');
  t('a wsl.conf without one is /mnt/', automountRoot({ DESK_WSL_CONF: join(T, 'none.conf') }), '/mnt/');
  writeFileSync(conf, `[automount]\nroot = ${T}/win/\n`);
  const ps = join(T, 'win', 'c', 'Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  mkdirSync(dirname(ps), { recursive: true });
  writeFileSync(ps, '');
  const env = { DESK_WSL: '1', DESK_WSL_CONF: conf };
  t('AC4: on WSL with powershell.exe off PATH, it is found under the moved root', windowsTool('powershell.exe', { env, has: has() }), ps);
  t('AC4: on PATH, its name is used', windowsTool('powershell.exe', { env, has: has('powershell.exe') }), 'powershell.exe');
  t('AC4: neither on PATH nor under the root: none', windowsTool('Docker Desktop.exe', { env, has: has() }), null);
  t('AC4: off WSL, none', windowsTool('powershell.exe', { env: { ...env, DESK_WSL: '0' }, has: has('powershell.exe') }), null);
  t('AC4: the toast goes through the powershell.exe found there', notifiers(TITLE, BODY, { plat: 'linux', has: has(), ps: windowsTool('powershell.exe', { env, has: has() }) })[0]?.[0], ps);
  const wslExe = join(T, 'win', 'c', 'Windows', 'System32', 'wsl.exe');
  writeFileSync(wslExe, '');
  t('AC4: another Windows tool (wsl.exe, for the memory reclaim) is found there too', windowsPath('wsl.exe', { env, has: has() }), wslExe);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
