// suite: desk-q plain output (levers, --json, listings, leases and the narrow Queue, in-process)
// layer: L2
// budget: 65 DS-1470 (part 2 took 27 CPU s locally, and a PR run's p90 was about twice a local run before the split, so ~54 s, x 1.2)
// Part 2 of the desk-q interactive checks: desk/bin/desk-q.mjs imported in-process against the fixture
// worlds of tests/desk_q_interactive_setup.mjs and tests/desk_q_setup.mjs, and run from the shell where a
// check needs its command line: home's Levers line and `desk-q levers`, --json, one listing's reads, the
// triaging note, leases, the narrow Queue, base-fix notes and held tickets. Part 1, the screen and its
// keys, the views, colours and the home notes, is test_desk_q_interactive.mjs.
import { mkdirSync, writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { get as httpGet } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  BIN,
  NOW,
  greyIn,
  lines,
  minsAgo,
  notesIn,
  put,
  qPath,
  quick,
  rowOf,
  unclocked,
  world,
} from './desk_q_setup.mjs';
import {
  ANSI,
  FIXED,
  I,
  Q,
  QUEUE_COLS,
  W,
  banned1049,
  cellOf,
  dated,
  dense,
  esc,
  finish,
  lastFrame,
  noteBlock,
  put1064,
  putActa,
  queueHeadOf,
  ready,
  rm1064,
  screen,
  sleep,
  t,
} from './desk_q_interactive_setup.mjs';

// DS-1064 AC2 below reads acta beside pua, as part 1's DS-1049 leaves it.
putActa();

// ---- DS-654: home's Levers line, and v, a click and `desk-q levers` opening the page ---------------
// The page's files under the screen's HOME: view.json holding `line`, built `age` minutes before NOW,
// index.html unless `page` is false, and build.json with `failed` where given.
const LV = join(I.env.HOME, '.desk-autopilot', 'levers');
const WHERE = 'studia-web lever-evals.jsonl line 214';
const FAILED654 = { at: minsAgo(1), error: { file: '/x/acme__studia-web/lever-evals.jsonl', line: 214, message: 'Unexpected token' }, where: WHERE };
function levers654({ line = null, age = 5, page = true, pageAge = null, failed = null, panels = undefined } = {}) {
  rmSync(LV, { recursive: true, force: true });
  mkdirSync(LV, { recursive: true });
  if (line) writeFileSync(join(LV, 'view.json'), JSON.stringify({ v: 1, generated_at: minsAgo(age), repos: [], line, ...(panels ? { panels } : {}) }));
  if (page) writeFileSync(join(LV, 'index.html'), '<!doctype html>');
  if (page && pageAge != null) utimesSync(join(LV, 'index.html'), new Date(minsAgo(pageAge)), new Date(minsAgo(pageAge)));
  writeFileSync(join(LV, 'build.json'), JSON.stringify({ v: 1, attempted_at: minsAgo(failed ? 1 : age), ...(failed ? { failed } : {}) }));
}
const TODAY654 = { state: 'today', on_auto: 0, repos: 4, pinned: [{ lever: 'preflight', repo: 'desk-skills' }], needs_you: 0 };
const CHEAPER654 = { repo: 'desk-skills', state: 'ready', ratio: 0.959, lo90: 0.93, hi90: 0.99 };
const HEAD654 = '▼ Levers 4% cheaper per ticket (90%: 7% to 1% cheaper)';
const WORKING654 = { state: 'working', on_auto: 1, repos: 4, pinned: [], compared: CHEAPER654, kept: 3, testing: 2, needs_you: 0 };
const at654 = (m) => new Date(NOW - m * 60000).toTimeString().slice(0, 5);
// The origin a stubbed serveLevers gives, as desk-q's does once it listens (DS-1492 AC6).
const AT1492 = 'http://127.0.0.1:4567/';
const served1492 = async () => ({ server: null, origin: AT1492 });
// Home's Levers line, drawn with the pages served: as plain text, and as written with its SGR codes.
async function leversLine654(opts) {
  levers654(opts);
  const s = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { leversServe: served1492 });
  await sleep(20);
  s.ui.finish(0);
  const raw = lastFrame(s).find((l) => /^[○●▼▲] Levers /.test(l.replace(ANSI, ''))) ?? '';
  return { text: raw.replace(ANSI, ''), raw, under: lines(lastFrame(s).map((l) => l.replace(ANSI, '')).join('\n')) };
}
let L654 = await leversLine654({ line: TODAY654 });
t('DS-654 AC5 today: the line under the workers line', `${L654.text} | ${/^● \d+ workers? running/.test(L654.under[L654.under.indexOf(L654.text) - 1] ?? '')}`,
  '○ Levers not running yet │ repos on auto 0 of 4 · preflight pinned in desk-skills │ Open Levers ↗ | true');
L654 = await leversLine654({ line: { state: 'early', on_auto: 1, repos: 4, pinned: [], testing: 2, smaller_arm: { n: 18, min: 30 } } });
t('DS-654 AC6 too early', L654.text, '○ Levers too early to say │ testing 2 · smaller arm 18 of 30 tickets │ Open Levers ↗');
L654 = await leversLine654({ line: WORKING654 });
t('DS-654 AC7 working: the headline in the workers line\'s running colour', `${L654.text} | ${L654.raw.startsWith('\x1b[38;5;108m▼ Levers 4% cheaper per ticket\x1b[39m')}`,
  `${HEAD654} │ kept 3 · testing 2 │ Open Levers ↗ | true`);
// DS-1445 AC8: the week's share of cloud sessions whose usage was never collected, once there were any.
L654 = await leversLine654({ line: WORKING654, panels: { data_quality: { cloud_capture: { sessions: 4, missing: 1, missing_share: 0.25 } } } });
t('DS-1445 AC8 the Levers line shows the share of the week\'s cloud sessions missing their usage', L654.text,
  `${HEAD654} │ kept 3 · testing 2 · cloud usage missing 25% of 4 this week │ Open Levers ↗`);
L654 = await leversLine654({ line: WORKING654, panels: { data_quality: { cloud_capture: { sessions: 0, missing: 0, missing_share: null } } } });
t('DS-1445 AC8 with no cloud session this week it says nothing of them', L654.text, `${HEAD654} │ kept 3 · testing 2 │ Open Levers ↗`);
L654 = await leversLine654({ line: WORKING654 });
t('DS-654 AC11 the link is underlined, and the underline ends with it', `${L654.raw.endsWith('\x1b[4mOpen Levers ↗\x1b[24m\x1b]8;;\x07')} ${L654.raw.split('\x1b[4m').length}`, 'true 2');
// DS-1422 AC1: Open Levers is an OSC 8 hyperlink, so a terminal that does not pass a click through
// (VS Code's) opens it on ctrl+click or cmd+click. DS-1492 AC6: to the page's http URL, which VS Code
// hands to the browser, not its file URL, which VS Code opens as source.
t('DS-1492 AC6 Open Levers is an OSC 8 link to the served page\'s http URL, around the underlined run only',
  `${L654.raw.endsWith(`\x1b]8;;${AT1492}index.html\x07\x1b[4mOpen Levers ↗\x1b[24m\x1b]8;;\x07`)} ${L654.raw.split('\x1b]8;;').length}`, 'true 3');
L654 = await leversLine654({ line: { ...WORKING654, state: 'needs_you', needs_you: 1 } });
t('DS-654 AC8 one lever needs you, in the needs-you magenta', `${L654.text} | ${L654.raw.includes('\x1b[1;38;5;176m1 needs you\x1b[22;39m')}`,
  `${HEAD654} │ 1 needs you · kept 3 · testing 2 │ Open Levers ↗ | true`);
L654 = await leversLine654({ line: WORKING654, age: 180 });
t('DS-654 AC9 a page built 3 hours ago, the headline in the warning colour', `${L654.text} | ${L654.raw.startsWith('\x1b[38;5;180m● Levers page built 3h ago\x1b[39m')}`,
  '● Levers page built 3h ago │ the supervisor may be stopped │ Rebuild and open ↗ | true');
t('DS-654 AC11 every state\'s link ends its underline', L654.raw.endsWith('\x1b[4mRebuild and open ↗\x1b[24m'), true);
t('DS-1422 AC1 a link that rebuilds first is no hyperlink: only v rebuilds', L654.raw.includes('\x1b]8;;'), false);
// DS-1064 AC2: beside a repo person-use holds, whose passes run, a stale page names no supervisor.
{
  put1064();
  const levers = (names) => lines(Q.overview(Q.loadRepos(NOW).filter((r) => names.includes(r.repo)), { now: NOW, avail: 30 })).find((l) => /Levers page built/.test(l))?.trim();
  t('DS-1064 AC2 with a repo held by person-use, a stale Levers page does not say the supervisor may be stopped; without one it still does',
    [levers(['pua']), levers(['acta'])].join(' / '), '● Levers page built 3h ago │ Rebuild and open ↗ / ● Levers page built 3h ago │ the supervisor may be stopped │ Rebuild and open ↗');
  const leversJ = (names) => Q.homeJson(Q.loadRepos(NOW).filter((r) => names.includes(r.repo)), { now: NOW, avail: 30 }).levers.text;
  t('DS-1064 AC2 home --json\'s levers.text says the same as the line home shows',
    [leversJ(['pua']), leversJ(['acta'])].join(' / '), '● Levers page built 3h ago │ Rebuild and open / ● Levers page built 3h ago │ the supervisor may be stopped │ Rebuild and open');
  rm1064();
}
L654 = await leversLine654({ line: WORKING654, age: 180, failed: FAILED654 });
t('DS-654 AC10 a last build that failed, the headline in red', `${L654.text} | ${L654.raw.startsWith('\x1b[38;5;210m● Levers couldn\'t update\x1b[39m')}`,
  `● Levers couldn't update │ ${WHERE} │ Open the last good page ↗ | true`);
t('DS-1422 AC1 the last good page is a hyperlink to it, though v tries the build again first',
  L654.raw.includes(`\x1b]8;;${AT1492}index.html\x07`), true);
const compared2034 = (o, more = {}) => leversLine654({ line: { ...WORKING654, ...more, compared: o && { ...CHEAPER654, ...o } } });
L654 = await compared2034({ ratio: 1.14, lo90: 1.02, hi90: 1.33 });
t('DS-654 AC19 dearer than before levers, the headline in the warning colour', `${L654.text} | ${L654.raw.startsWith('\x1b[38;5;180m▲ Levers 14% dearer per ticket\x1b[39m')}`,
  '▲ Levers 14% dearer per ticket (90%: 2% to 33% dearer) │ kept 3 · testing 2 │ Open Levers ↗ | true');
L654 = await compared2034({ ratio: 1.14, lo90: 0.98, hi90: 1.33 }, { compared_named: true });
t('DS-2034 an interval reaching both sides is in neither colour, and the repo compared is named where the view says so', `${L654.text} | ${/^\x1b\[38;5;(108|180)m/.test(L654.raw)}`,
  '○ Levers 14% dearer per ticket in desk-skills (90%: 2% cheaper to 33% dearer) │ kept 3 · testing 2 │ Open Levers ↗ | false');
t('DS-2034 AC7 7.8 times gives the number', (await compared2034({ ratio: 7.8, lo90: 6, hi90: 9.4 })).text.split(' │ ')[0], '▲ Levers cost 7.8 times as much per ticket (90%: 6.0 to 9.4 times)');
t('DS-2034 AC2, AC4 no percentage while it is maturing, has too few tickets, or has nothing to compare',
  [await compared2034({ state: 'maturing', ratio: null }), await compared2034({ state: 'too_few', ratio: null }), await compared2034(null)].map((x) => x.text.split(' │ ')[0]).join(' / '),
  '○ Levers cost comparison maturing / ○ Levers too few tickets to compare cost / ○ Levers no cost comparison yet');
const early2034 = async (o) => (await leversLine654({ line: { state: 'early', on_auto: 1, repos: 4, pinned: [], compared: { ...CHEAPER654, ...o }, testing: 2, smaller_arm: { n: 18, min: 30 } } })).text;
t('DS-2034 while every trial is early, the line still gives the comparison, or why there is none',
  [await early2034({}), await early2034({ state: 'too_few', ratio: null })].join(' / '),
  `${HEAD654} │ testing 2 · smaller arm 18 of 30 tickets │ Open Levers ↗ / ○ Levers too few tickets to compare cost │ testing 2 · smaller arm 18 of 30 tickets │ Open Levers ↗`);
L654 = await leversLine654({ line: null, page: false });
t('DS-654 no page built yet', L654.text, '○ Levers page not built yet │ Build and open ↗');
// A page just past the 10-minute rebuild, waiting for the next supervisor tick, is no fault.
L654 = await leversLine654({ line: WORKING654, age: 15 });
t('DS-654 a page 15 minutes old reads as current, not as a stopped supervisor', L654.text, `${HEAD654} │ kept 3 · testing 2 │ Open Levers ↗`);
t('DS-1422 AC1 a page 15 minutes old is still a hyperlink, though v rebuilds it first', L654.raw.includes(`\x1b]8;;${AT1492}`), true);
// Home at 60, 80 and 120 columns keeps the Levers line whole where it fits, and cuts a
// longer one after a whole field with " …", never inside one or after a separator.
{
  const NEEDS1485 = `${HEAD654} │ 1 needs you · kept 3 · testing 2 │ Open Levers ↗`;
  const at1485 = async (columns) => {
    levers654({ line: { ...WORKING654, state: 'needs_you', needs_you: 1 } });
    const s = screen({ kind: 'overview', all: false }, columns, () => NOW);
    await sleep(20);
    s.ui.finish(0);
    return lastFrame(s).map((l) => l.replace(ANSI, '')).find((l) => /^[○●▼▲] Levers /.test(l)) ?? '';
  };
  const want1485 = { 60: `${HEAD654} …`, 80: `${HEAD654} │ 1 needs you · kept 3 …`, 120: NEEDS1485 };
  for (const columns of [60, 80, 120]) t(`issue-1485 AC2: home's Levers line at ${columns} columns`, await at1485(columns), want1485[columns]);
}

// v, a click, and the rebuild when the page is due. `rebuilt` is what the stub rebuild leaves. The stub
// finishes only once the screen has been read while it rebuilds, never on a timer: a draw of home's whole
// fixture world on a loaded machine can outlast any fixed wait.
async function press654(opts, { rebuilt = null, how = 'v' } = {}) {
  levers654(opts);
  const calls = [];
  let finish = null;
  const s = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { leversWith: (done) => { calls.push(1); finish = () => { if (rebuilt) levers654(rebuilt); done(); }; } });
  await sleep(20);
  const keys = s.frame().some((l) => /(^|· )v levers( ·|$)/.test(l));
  if (how === 'v') await s.press('v');
  else await s.click(10, s.frame().findIndex((l) => /^[○●▼▲] Levers /.test(l)) + 1);
  const during = s.frame().some((l) => l === 'Updating Levers…');
  finish?.();
  await sleep(rebuilt ? 200 : 20);
  const said = s.frame().filter((l) => /Levers|last good page|press v again/.test(l) && !/^[○●▼▲] Levers /.test(l)).join(' ');
  const codes = s.codes.length;
  s.ui.finish(0);
  return { keys, during, said, opened: s.opened, calls: calls.length, codes };
}
let P654 = await press654({ line: WORKING654 });
t('DS-654 AC12 home\'s key hint includes v levers', P654.keys, true);
t('DS-654 AC13 v on a page built 5 minutes ago opens it, no rebuild, desk-q stays open', `${P654.said} | ${P654.opened.join()} ${P654.calls} ${P654.codes}`,
  `Opened Levers in your browser. Built ${at654(5)}. | ${join(LV, 'index.html')} 0 0`);
P654 = await press654({ line: WORKING654 }, { how: 'click' });
t('DS-654 AC14 a click on the Levers line opens it as v does', `${P654.said} | ${P654.opened.join()} ${P654.calls}`, `Opened Levers in your browser. Built ${at654(5)}. | ${join(LV, 'index.html')} 0`);
P654 = await press654({ line: WORKING654, age: 180 }, { rebuilt: { line: WORKING654, age: 0 } });
t('DS-654 AC15 a page 3 hours old: Updating Levers… while it rebuilds, then the rebuilt page opens', `${P654.during} ${P654.calls} | ${P654.said} | ${P654.opened.length}`,
  'true 1 | Opened Levers in your browser. Built just now. | 1');
P654 = await press654({ line: WORKING654, age: 180 }, { rebuilt: { line: WORKING654, age: 180, failed: FAILED654 } });
t('DS-654 AC16 a rebuild that fails opens the last good page and says so', `${P654.said} | ${P654.opened.length}`,
  `Couldn't update Levers: ${WHERE}. Opened the last good page, built ${at654(180)}. | 1`);
// levers-view build rewrites view.json but not the page: a page older than its view is that old, and is rebuilt first.
P654 = await press654({ line: WORKING654, age: 1, pageAge: 180 }, { rebuilt: { line: WORKING654, age: 0 } });
t('DS-709 a fresh view.json over a 3-hour-old page: v rebuilds it before opening', `${P654.calls} | ${P654.said}`, '1 | Opened Levers in your browser. Built just now.');
P654 = await press654({ line: null, page: false }, { rebuilt: { line: null, page: false, failed: FAILED654 } });
t('DS-654 AC20 no page ever built and the build fails: no browser, and what to do', `${P654.said} | ${P654.opened.length}`,
  `Couldn't build Levers: ${WHERE}. There's no earlier page to open. Fix that line, then press v again. | 0`);

// `desk-q levers` in a terminal, and with --plain.
const run654 = (argv, opts, rebuilt = null) => {
  levers654(opts);
  const opened = [], said = [];
  const out = Q.run(argv, { now: NOW, opener: (u) => opened.push(u), rebuild: () => { if (rebuilt) levers654(rebuilt); }, say: (x) => said.push(x) });
  return `${[...said, out].join(' ')} | ${opened.length}`;
};
t('DS-654 AC17 desk-q levers opens the page as v does and prints the same message', run654(['levers'], { line: WORKING654 }), `Opened Levers in your browser. Built ${at654(5)}. | 1`);
t('DS-654 AC17 and rebuilds an old page first, saying so', run654(['levers'], { line: WORKING654, age: 180 }, { line: WORKING654, age: 0 }), 'Updating Levers… Opened Levers in your browser. Built just now. | 1');
t('DS-654 AC17 a page over 10 minutes old is rebuilt first too', run654(['levers'], { line: WORKING654, age: 15 }, { line: WORKING654, age: 0 }), 'Updating Levers… Opened Levers in your browser. Built just now. | 1');
t('DS-654 AC18 desk-q levers --plain prints the line without its arrow, then the page\'s path', run654(['levers', '--plain'], { line: WORKING654 }),
  `${HEAD654} │ kept 3 · testing 2 │ Open Levers\n${join(LV, 'index.html')} | 0`);

// The system opener, with the computer it runs on stubbed: which command opens a page, and what desk-q says when none does.
{
  const CMD = '/mnt/c/Windows/System32/cmd.exe', WIN = '\\\\wsl.localhost\\Ubuntu\\home\\a\\index.html';
  const wsl1492 = { plat: 'linux', wsl: true, env: { DESK_WSL_CONF: '/nonexistent' }, has: () => false, winTool: (n) => (n === 'cmd.exe' ? CMD : null), winPathOf: () => WIN };
  const tries = (target, o = {}) => JSON.stringify(Q.openPlan(target, { ...wsl1492, ...o }).tries.map(([c, a]) => [c, a]));
  t('DS-1492 AC1 on WSL with no wslview a file opens through cmd.exe under the automount root, given its Windows path', tries('/home/a/index.html'), JSON.stringify([[CMD, ['/c', 'start', '', WIN]]]));
  t('DS-1492 AC1 wslview goes first where installed, cmd.exe after it', tries('/home/a/index.html', { has: (n) => n === 'wslview' }), JSON.stringify([['wslview', ['/home/a/index.html']], [CMD, ['/c', 'start', '', WIN]]]));
  t('DS-1492 AC1 a URL keeps its address, its & escaped for cmd.exe', tries('https://x.test/a?b=1&c=2'), JSON.stringify([[CMD, ['/c', 'start', '', 'https://x.test/a?b=1^&c=2']]]));
  // desk's one WSL test (notify.mjs isWsl) decides, which reads the kernel only on Linux.
  const shownOn = (env) => Q.openPlan('/home/a/index.html', { ...wsl1492, wsl: undefined, env: { DESK_WSL_CONF: '/nonexistent', ...env } }).shown;
  if (process.platform === 'linux') t('DS-1492 AC1 WSL_DISTRO_NAME alone reads as WSL', shownOn({ WSL_DISTRO_NAME: 'Ubuntu' }), WIN);
  t('DS-1492 AC1 DESK_WSL=0 still says not WSL, though WSL_DISTRO_NAME is set', shownOn({ WSL_DISTRO_NAME: 'Ubuntu', DESK_WSL: '0' }), '/home/a/index.html');
  const said = (o, run) => { try { Q.systemOpener('/home/a/index.html', { ...wsl1492, ...o, run }); return 'opened'; } catch (e) { return Q.couldNotOpen('/home/a/index.html', e); } };
  t('DS-1492 AC1 cmd.exe exiting 0 is opened', said({}, () => ({ status: 0 })), 'opened');
  t('DS-1492 AC2 an opener still running when the wait ends has opened it, as xdg-open waits on a browser it started',
    said({ wsl: false, has: (n) => n === 'xdg-open' }, () => ({ error: Object.assign(new Error('spawnSync xdg-open ETIMEDOUT'), { code: 'ETIMEDOUT' }), status: null, signal: 'SIGTERM' })), 'opened');
  t('DS-1492 AC2 cmd.exe exiting non-zero says it could not open, with the Windows path', said({}, () => ({ status: 1 })), `Could not open ${WIN}: cmd.exe exited 1`);
  t('DS-1492 AC2 an opener that cannot start says so too', said({ has: (n) => n === 'wslview' }, () => ({ error: Object.assign(new Error('spawn'), { code: 'ENOENT' }), status: null })), `Could not open ${WIN}: wslview ENOENT; cmd.exe ENOENT`);
  t('DS-1492 AC2 neither wslview nor cmd.exe found', said({ winTool: () => null }, () => ({ status: 0 })), `Could not open ${WIN}: neither wslview nor cmd.exe is on PATH or under /mnt/c/`);
  t('DS-1492 AC3 Linux with no xdg-open says the same, with the path', said({ wsl: false }, () => ({ status: 0 })), 'Could not open /home/a/index.html: xdg-open is not on PATH, and nothing else here opens it');
  levers654({ line: WORKING654 });
  const out = Q.run(['levers'], { now: NOW, opener: (u) => Q.systemOpener(u, { ...wsl1492, run: () => ({ status: 1 }) }), rebuild: () => {}, say: () => {} });
  t('DS-1492 AC2 desk-q levers never says Opened when the page did not open', out, `Could not open ${WIN}: cmd.exe exited 1`);

  // AC4: the check desk-q runs as it starts and in its audit, and Home's red line naming the keys.
  const NO_XDG = 'xdg-open is not on PATH, and nothing else here opens it';
  const linux = { plat: 'linux', wsl: false, has: () => false };
  t('DS-1492 AC4 with no opener the check says why', Q.openerBroken(linux), NO_XDG);
  t('DS-1492 AC4 xdg-open on PATH, cmd.exe under the automount root, or macOS: nothing to say',
    JSON.stringify([Q.openerBroken({ ...linux, has: (n) => n === 'xdg-open' }), Q.openerBroken(wsl1492), Q.openerBroken({ plat: 'darwin' })]), '[null,null,null]');
  t('DS-1492 AC4 on WSL with neither wslview nor cmd.exe it says so', Q.openerBroken({ ...wsl1492, winTool: () => null }), 'neither wslview nor cmd.exe is on PATH or under /mnt/c/');
  // The clipboard writer y runs: clip.exe first on WSL, and why none can run.
  const NO_COPY = 'neither wl-copy nor xclip is on PATH';
  const CLIP = '/mnt/c/Windows/System32/clip.exe';
  const wslClip = { ...wsl1492, winTool: (n) => (n === 'clip.exe' ? CLIP : null) };
  t('DS-1492 AC4 on WSL y tries clip.exe first, then wl-copy and xclip', JSON.stringify(Q.copyPlan(wslClip).tries.map(([c]) => c)), JSON.stringify([CLIP, 'wl-copy', 'xclip']));
  const { windowsPath } = await import(pathToFileURL(join(dirname(BIN), 'wsl-tools.mjs')).href);
  // An automount root of the suite's own, never the real /mnt/ (DS-1497's guard fails a suite that finds one there).
  const conf1492 = join(I.T, 'wsl-1492.conf'), ownClip = join(I.T, 'automount-1492', 'c', 'Windows', 'System32', 'clip.exe');
  writeFileSync(conf1492, `[automount]\nroot = ${join(I.T, 'automount-1492')}/\n`);
  const realClip = (n) => windowsPath(n, { env: { DESK_WSL_CONF: conf1492 }, has: () => false, exists: (f) => f === ownClip });
  t('DS-1492 AC4 with clip.exe off PATH, y still finds it under the automount root', Q.copyPlan({ ...wsl1492, winTool: realClip }).tries[0]?.[0], ownClip);
  const ran1492 = [];
  Q.systemCopier('claude', null, { ...wslClip, run: (bin, args, o) => ran1492.push(`${bin} ${o.input}`) });
  t('DS-1492 AC4 on WSL y copies through clip.exe', ran1492.join(' | '), `${CLIP} claude`);
  t('DS-1492 AC4 with no clipboard command the check says why', Q.copierBroken(linux), NO_COPY);
  t('DS-1492 AC4 on WSL with no clip.exe either it says so', Q.copierBroken({ ...wsl1492, winTool: () => null }), `${NO_COPY}, nor clip.exe on PATH or under /mnt/c/`);
  t('DS-1492 AC4 xclip on PATH, clip.exe under the automount root, or macOS: nothing to say',
    JSON.stringify([Q.copierBroken({ ...linux, has: (n) => n === 'xclip' }), Q.copierBroken(wslClip), Q.copierBroken({ plat: 'darwin' })]), '[null,null,null]');
  t('DS-1492 AC4 DESK_PLATFORM stands in for the platform, as everywhere in desk: darwin has nothing to say on any host',
    JSON.stringify(Q.keysBroken({ env: { DESK_PLATFORM: 'darwin' }, has: () => false })), '[]');
  const raw1492 = Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30, width: 200, broken: Q.keysBroken(linux) });
  t('DS-1492 AC4 Home shows each program that cannot run on a line naming the keys it breaks',
    lines(raw1492).filter((l) => l.includes('✕ keys')).map((l) => l.replace(/^note +/, '').replace(/\s+/g, ' ').trim()).join(' / '),
    `✕ keys v, o and g open nothing here: the page opener cannot run (${NO_XDG}). / ✕ keys y may copy nothing here: no clipboard command can run (${NO_COPY}), so it relies on the terminal taking OSC 52.`);
  // As desk-q starts with the system's opener: the check runs once, and Home's lines are red, tag and text.
  let checks1492 = 0;
  const H = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { opener: Q.systemOpener, keysCheck: () => { checks1492++; return Q.keysBroken(linux); } });
  await sleep(20);
  const h1492 = H.output.buf.split('\x1b[H').at(-1);
  H.ui.finish(0);
  t('DS-1492 AC4 desk-q checks the keys\' programs as it starts, and Home shows each in red, tag and text',
    `${checks1492} ${h1492.split('\x1b[38;5;210m✕ keys').length - 1} ${h1492.includes('\x1b[38;5;210mv, o and g open nothing') && h1492.includes('\x1b[38;5;210my may copy nothing')}`, '1 2 true');
  t('DS-1492 AC4 with the opener working, Home has no such line', lines(Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30, width: 200 })).some((l) => l.includes('✕ keys')), false);

  // AC5: each key that opens a page, with no opener installed, says it could not open and gives the path.
  const noOpener = (u) => Q.systemOpener(u, linux);
  levers654({ line: WORKING654 });
  const V = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { opener: noOpener });
  await sleep(20);
  await V.press('v');
  t('DS-1492 AC5 v with no opener says Levers could not open, with its path', V.frame().join(' ').replace(/\s+/g, ' ').includes(`Could not open ${join(LV, 'index.html')}: ${NO_XDG}`), true);
  V.ui.finish(0);
  const O = screen({ kind: 'ticket', slug: 'acme__voicepa', key: 'VPL-3' }, 200, () => NOW, Q, { opener: noOpener });
  await sleep(20);
  await O.press('o');
  t('DS-1492 AC5 o on a ticket with no opener says the Jira page could not open, with its address', O.frame().find((l) => l.startsWith('Could not open')),
    `Could not open https://acme.atlassian.net/browse/VPL-3: ${NO_XDG}`);
  O.ui.finish(0);

  // AC6: from VS Code's terminal, the link and v open the page over http, never as a file:// link.
  levers654({ line: WORKING654 });
  const U = screen({ kind: 'overview', all: false }, 200, () => NOW);
  await sleep(20);
  t('DS-1492 AC6 outside VS Code nothing is served, and Open Levers stays the page\'s file URL (DS-1422)',
    U.output.buf.includes(`\x1b]8;;${pathToFileURL(join(LV, 'index.html')).href}\x07`), true);
  U.ui.finish(0);
  const P = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { leversServe: () => new Promise(() => {}) });
  await sleep(20);
  t('DS-1492 AC6 while the pages are still to be served, Open Levers is no link at all, never a file:// one', P.output.buf.includes('\x1b]8;;'), false);
  P.ui.finish(0);
  const linkIn = async (term) => {
    if (term) process.env.TERM_PROGRAM = term; else delete process.env.TERM_PROGRAM;
    const s = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { opener: Q.systemOpener, keysCheck: () => [] });
    await sleep(100);
    s.ui.finish(0);
    return /\x1b\]8;;(\w+):/.exec(s.output.buf.split('\x1b[H').at(-1))?.[1] ?? 'none';
  };
  const was1492 = process.env.TERM_PROGRAM;
  t('DS-1492 AC6 desk-q serves the pages itself in VS Code\'s terminal only: an http link there, a file link elsewhere',
    `${await linkIn('vscode')} ${await linkIn('iTerm.app')} ${await linkIn(null)}`, 'http file file');
  if (was1492 === undefined) delete process.env.TERM_PROGRAM; else process.env.TERM_PROGRAM = was1492;
  const S = screen({ kind: 'overview', all: false }, 200, () => NOW, Q, { leversServe: served1492 });
  await sleep(20);
  await S.press('v');
  t('DS-1492 AC6 v opens the served page at its http URL', S.opened.join(' '), `${AT1492}index.html`);
  S.ui.finish(0);
  const { serveLevers } = await import(pathToFileURL(join(dirname(BIN), 'levers-refresh.mjs')).href);
  const { server, origin } = await serveLevers(LV);
  writeFileSync(join(LV, 'index.html'), '<!doctype html><title>Levers</title>');
  const get = (path, host) => new Promise((ok, fail) => {
    httpGet({ host: '127.0.0.1', port: new URL(origin).port, path, headers: host ? { host } : {} }, (r) => {
      let b = '';
      r.on('data', (c) => { b += c; });
      r.on('end', () => ok(`${r.statusCode}${r.statusCode === 200 ? ` ${r.headers['content-type']} ${b}` : ''}`));
    }).on('error', fail);
  });
  t('DS-1492 AC6 serveLevers listens on a loopback port', /^http:\/\/127\.0\.0\.1:\d+\/$/.test(origin), true);
  t('DS-1492 AC6 it serves the page as html', await get('/index.html'), '200 text/html; charset=utf-8 <!doctype html><title>Levers</title>');
  t('DS-1492 AC6 it serves a page by its forwarded name too (VS Code forwards the port to localhost)', (await get('/index.html', 'localhost:9123')).slice(0, 3), '200');
  t('DS-1492 AC6 it serves nothing but the page files: view.json, a path out of the folder, and another host are each a 404',
    [await get('/view.json'), await get('/..%2F..%2F.bashrc'), await get('/index.html', `rebound.example:${new URL(origin).port}`)].join(' '), '404 404 404');
  await new Promise((ok) => server.close(ok));
  const again = await serveLevers(LV);
  t('DS-1492 AC6 the next desk-q listens on the same port, so a Levers tab left open works again', again.origin, origin);
  again.server.close();
}

// ---- DS-1808: the Unblock line on Home and a repo's Queue, and w and a click opening a repo's map
{
  const UB = join(I.env.HOME, '.desk-autopilot', 'unblock'), page = join(UB, 'pages', 'acme__voicepa.html');
  const built = (age) => {
    mkdirSync(join(UB, 'pages'), { recursive: true });
    writeFileSync(page, '<!doctype html><title>Map</title>');
    writeFileSync(join(UB, 'pages.json'), JSON.stringify({ v: 1, at: minsAgo(age), attempted_at: minsAgo(age), failed: null, repos: { acme__voicepa: { name: 'voicepa', built_at: minsAgo(age), failed: null, lost: [],
      line: { roots: 5, held: 52, needs_you: 3, unexplained: 0, top: { label: 'epic #40', frees: 30, holds_worker: true, who: 'desk' } } } } }));
  };
  const LINE = 'Unblock: 5 roots hold 52 · top: epic #40 frees 30 (desk) · 3 need you │ Open the map ↗';
  const at = (start, opts) => screen(start, 200, () => NOW, Q, opts), url = pathToFileURL(page).href, repo = { kind: 'repo', slug: 'acme__voicepa' };
  built(5);
  const home = at({ kind: 'overview', all: false }), row = home.frame().findIndex((l) => l.startsWith('Unblock: '));
  t('DS-1808 AC4 Home has the line, under the Levers line', `${home.frame()[row]} | ${/ Levers /.test(home.frame()[row - 1])}`, `${LINE} | true`);
  await home.click(3, row + 1);
  t('DS-1808 AC4 a click on it opens the map in the browser', home.opened.join(), url);
  home.ui.finish(0);
  const calls = [], q = at(repo, { unblockWith: (done) => { calls.push(1); built(0); done(); } });
  t('DS-1808 AC4 a repo\'s Queue has it, and AC6 the keys name w', `${q.frame().includes(LINE)} ${q.frame().join(' ').includes('w why nothing is running')}`, 'true true');
  await q.press('w');
  t('DS-1808 AC6 w opens that repo\'s map, and the Queue stays', `${q.opened.join()} | ${q.tabOn()} | ${calls.length}`, `${url} | 1 Queue | 0`);
  built(20);
  await q.press('w');
  t('DS-1808 AC6 an old map is rebuilt first', `${q.opened.length} ${calls.length} ${q.frame().some((l) => l.startsWith('Opened the unblock map of voicepa in your browser. Built just now.'))}`, '2 1 true');
  q.output.rows = 200; // tall enough for the whole list
  await q.press('?');
  t('DS-1808 AC6 the key list names w', q.frame().some((l) => /^ *w +on a repo's own screen, see why nothing is running/.test(l)), true);
  q.ui.finish(0);
  const { serveLevers } = await import(pathToFileURL(join(dirname(BIN), 'levers-refresh.mjs')).href);
  const { server, origin } = await serveLevers(LV, join(UB, 'pages'));
  const status = (path) => new Promise((ok, fail) => { httpGet(`${origin}${path}`, (r) => { r.resume(); ok(r.statusCode); }).on('error', fail); });
  t('DS-1808 AC4 in VS Code the map is served, and nothing beside the maps is', (await Promise.all(['unblock/acme__voicepa.html', 'unblock/..%2Fpages.json', 'unblock/x.json'].map(status))).join(' '), '200 404 404');
  await new Promise((ok) => server.close(ok));
  rmSync(UB, { recursive: true, force: true });
}

// ---- DS-701: desk-q --json, the same views as data
// Home's JSON and its plain screen for this process's fixture world, read at one clock and one
// free-memory figure, so the two differ only if the JSON counts differently.
const home701 = (opts = {}) => ({ json: Q.homeJson(Q.loadRepos(NOW), { now: NOW, avail: 30, ...opts }), plain: Q.overview(Q.loadRepos(NOW), { now: NOW, avail: 30, ...opts }) });
// Every repo row's counts, the header's needs-you count and the machine line, as the JSON has them,
// against the screen: each mismatch named, or '' when they agree.
function disagrees701({ json, plain }) {
  const L = lines(plain), bad = [];
  for (const r of json.repos.filter((x) => !x.error)) {
    const row = L.find((l) => l.startsWith(`  ${r.name} `)) ?? '';
    // WAIT's test-lock mark (DS-1048) is the screen's, not a count.
    const rest = row.slice(row.indexOf(r.last_pass) + r.last_pass.length).replace(/⧗/g, ' ').trim().replace(/\s+/g, ' ');
    const want = [r.running, r.ready, r.merging, r.waiting, `${r.needs_you}${r.put_off ? ` (+${r.put_off} put off)` : ''}`, r.done].join(' ');
    if (!row.includes(r.last_pass) || !rest.startsWith(`${want} `)) bad.push(`${r.name} row "${rest}" vs ${want}`);
    // The cap the last pass ran under, and why (issue-1747 passCap), or unknown.
    const { cap: set, cap_now: ran, cap_why: why } = r.workers;
    const cap = ran === set ? `${set}` : `${ran ?? 'unknown'} (set ${set}${why ? `; ${why}` : ''})`;
    if (!row.includes(`${r.workers.running} of ${r.workers.allowed} · cap ${cap}`)) bad.push(`${r.name} workers`);
  }
  const n = json.needs_you.count;
  if (!L.some((l) => l.startsWith(n ? `◆ ${n} ticket${n === 1 ? ' needs' : 's need'} you` : '◆ nothing needs you'))) bad.push(`needs you ${n}`);
  const m = json.machine;
  // The merge-driver count beside the workers is not one of the JSON's machine figures.
  if (!L.map((l) => l.replace(/ · ▸ \d+ merge drivers? running/, '')).includes(`● ${m.running} worker${m.running === 1 ? '' : 's'} running │ machine cap ${m.cap} · room for ${m.room} more │ ${m.avail_gib.toFixed(1)} GiB free`)) bad.push('machine line');
  const named = json.repos.map((r) => r.name).sort().join(), shown = L.filter((l) => /^ {2}\S/.test(l) && json.repos.some((r) => l.startsWith(`  ${r.name} `))).length;
  if (shown !== json.repos.length) bad.push(`rows ${named}`);
  return bad.join('; ');
}
levers654({ line: WORKING654 });
const H701 = home701(), A701 = home701({ all: true });
t('DS-701 AC1 home JSON counts equal the screen', `${disagrees701(H701)} | ${H701.json.repos.length > 0}`, ' | true');
t('DS-701 AC1 and with --all', `${disagrees701(A701)} | ${A701.json.repos.length >= H701.json.repos.length}`, ' | true');
t('DS-701 AC1 every repo row of the screen is in the JSON', lines(H701.plain).filter((l) => /^ {2}\S+ +(●|▲|■|✕|queue unreadable)/.test(l)).length, H701.json.repos.length);
t('DS-701 the plain lines are the screen, byte for byte', [...H701.json.lines.head, ...H701.json.lines.rows.map((r) => r.line), ...H701.json.lines.foot].join('\n'), H701.plain);
t('DS-701 every input carries its age', `${H701.json.v} ${H701.json.view} ${H701.json.inputs.queues.every((x) => typeof x.age_s === 'number' && x.as_of)} ${H701.json.inputs.levers.age_s}`, `1 home true ${5 * 60}`);
// The Levers block reads the same view.json the line does, in each of its states.
const leversAgree701 = (line) => {
  levers654({ line });
  const { json, plain } = home701();
  const shown = lines(plain).find((l) => /^[○●▼▲] Levers /.test(l));
  return `${json.levers.state} | ${shown === `${json.levers.text} ↗`} | ${JSON.stringify(json.levers.figures) === JSON.stringify(line)}`;
};
t('DS-701 AC4 working: the levers block is the Levers line and its figures', leversAgree701(WORKING654), 'working | true | true');
t('DS-701 AC4 the figures are the line\'s', (({ levers: l }) => `${l.text} | ${l.figures.compared.ratio} ${l.figures.kept} ${l.figures.testing}`)(home701().json),
  `${HEAD654} │ kept 3 · testing 2 │ Open Levers | 0.959 3 2`);
t('DS-701 AC4 today', leversAgree701(TODAY654), 'today | true | true');
t('DS-701 AC4 too early', leversAgree701({ state: 'early', on_auto: 1, repos: 4, pinned: [], testing: 2, smaller_arm: { n: 18, min: 30 } }), 'early | true | true');
levers654({ line: WORKING654, age: 180 });
t('DS-701 AC4 a stale page says so, with its age', (({ levers: l }) => `${l.state} ${l.built.age_s} ${l.figures.kept}`)(home701().json), `stale ${180 * 60} 3`);
rmSync(LV, { recursive: true, force: true });
t('DS-701 AC4 with no page, no figures', (({ levers: l }) => `${l.state} ${l.page} ${l.figures}`)(home701().json), 'unbuilt null null');

// The command line: each view parses, and a wrong one refuses saying which views there are.
const J701 = (...args) => { const r = W.run('--json', ...args); try { return { code: r.code, j: JSON.parse(r.out) }; } catch { return { code: r.code, err: r.err.trim(), out: r.out }; } };
const repo701 = J701('repo', 'voicepa');
t('DS-701 desk-q --json repo: each ticket under its group, in spawn order', `${repo701.code} ${repo701.j?.tickets.map((x) => `${x.key}:${x.group}:${x.pos}`).join()}`, '0 VPL-1:running:1,VPL-2:running:2,VPL-3:waiting:3');
t('DS-701 desk-q --json repo: the repo\'s home figures', `${repo701.j?.repo.running} ${repo701.j?.repo.waiting} ${repo701.j?.repo.done}`, '2 1 3');
const tk701 = J701('ticket', 'vo', 'VPL-3');
t('DS-701 desk-q --json ticket', `${tk701.code} ${tk701.j?.ticket.key} ${tk701.j?.ticket.group} ${tk701.j?.lines.head.length > 0}`, '0 VPL-3 waiting true');
t('DS-701 desk-q --json home from the command line', (({ code, j }) => `${code} ${j?.view} ${Array.isArray(j?.repos)} ${j?.no_batch.length >= 0}`)(J701('home')), '0 home true true');
t('DS-701 desk-q --json usage and costs parse', ['usage', 'costs'].map((v) => (({ code, j }) => `${code} ${j?.view}`)(J701(v))).join(), '0 usage,0 costs');
t('DS-701 an unknown view refuses, naming the views', (({ code, err }) => `${code} ${err}`)(J701('levers')), '1 Which view? desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>] | unblock <repo>.');
t('DS-701 a ticket not in the queue refuses as show does', (({ code, err }) => `${code} ${err}`)(J701('ticket', 'voicepa', 'VPL-99')), "1 VPL-99 isn't in voicepa's queue.");

// DS-792: `desk-q voicepa` in a terminal draws voicepa beside pr-ninja's dense held chain without
// walking it, and reads every repo once it goes home.
{
  const pn = qPath(I, 'pr-ninja'), vp = qPath(I, 'voicepa');
  const was = readFileSync(pn, 'utf8'), vpWas = readFileSync(vp, 'utf8');
  // voicepa's own ticket, written here: earlier checks rewrite its queue.
  writeFileSync(vp, JSON.stringify({ version: 1, batch: 'vp', concurrency: 3, tickets: { 'VPL-792': { key: 'VPL-792', state: 'triaged', open_questions: 0 } } }));
  // 1000 tickets, not 4000: this screen runs in-process with no timeout, so a full load must still end.
  const chain = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`PN-${i + 1}`, i ? { key: `PN-${i + 1}`, state: 'parked', held_by: `PN-${i}`, park: { question: `held by orchestrator: blocked by PN-${i}` } } : { key: 'PN-1', state: 'running', stage: '3/9' }]));
  // The same screen beside a 3-ticket chain first, as the baseline on this runner.
  writeFileSync(pn, JSON.stringify({ version: 1, batch: 'pn', concurrency: 2, tickets: Object.fromEntries(Object.entries(chain).slice(0, 3)) }));
  const at0 = Date.now();
  const S0 = screen({ kind: 'repo', slug: 'acme__voicepa' }, 120, Date.now, Q, 'voicepa');
  const ms0 = Date.now() - at0;
  S0.ui.finish(0);
  writeFileSync(pn, JSON.stringify({ version: 1, batch: 'pn', concurrency: 2, tickets: chain }));
  const at = Date.now();
  const S = screen({ kind: 'repo', slug: 'acme__voicepa' }, 120, Date.now, Q, { word: 'voicepa' });
  const ms = Date.now() - at;
  await sleep(20);
  t('DS-792 AC1 desk-q <repo> in a terminal draws the named repo beside a dense batch, as quickly as beside a small one',
    `${S.crumbs().includes('voicepa')} ${S.frame().some((l) => l.includes('VPL-792'))} ${quick(ms, ms0)}`, 'true true true');
  // Home reads every repo: pr-ninja's queue, small again, is listed there. The terminal is tall enough
  // to show every repo this world has set up by now.
  writeFileSync(pn, was);
  writeFileSync(vp, vpWas);
  S.output.rows = 300;
  await S.press('\x1b');
  t('DS-792 AC3 Esc to home from a scoped start lists every repo', `${S.crumbs()} ${S.frame().some((l) => l.includes('pr-ninja'))}`, 'desk-q true');
  S.ui.finish(0);
  // A screen opened on a named batch keeps rereading once that batch is archived, and says it is gone.
  const named = join(dirname(qPath(I, 'voicepa')), 'batches', 'x792');
  mkdirSync(named, { recursive: true });
  writeFileSync(join(named, 'queue.json'), JSON.stringify({ version: 1, batch: 'x792', concurrency: 1, tickets: { 'VPL-79': { key: 'VPL-79', state: 'triaged', open_questions: 0 } } }));
  const N = screen({ kind: 'repo', slug: 'acme__voicepa:x792', refreshMs: 50 }, 120, Date.now, Q, { word: 'voicepa:x792' });
  await sleep(20);
  const before = N.frame().some((l) => l.includes('VPL-79'));
  rmSync(named, { recursive: true, force: true });
  await sleep(200);
  t('DS-792 a scoped screen on a named batch says so once the batch is archived',
    `${before} ${N.frame().some((l) => l.includes('That repo is no longer set up here.'))}`, 'true true');
  N.ui.finish(0);
}

// ---- One listing walks each hold pair once: a second reading of the same queue object reuses every
// walk, and a fresh copy of the queue (the next listing) walks them again.
const ticketGets = (q) => {
  let n = 0;
  const tickets = new Proxy(q.tickets, { get: (o, k) => { n++; return o[k]; } });
  return { q: { ...q, tickets }, n: () => n };
};
const once = ticketGets(dense);
Object.values(dense.tickets).forEach((x) => Q.shownState(once.q, x));
const firstGets = once.n();
Object.values(dense.tickets).forEach((x) => Q.shownState(once.q, x));
const again = ticketGets(structuredClone(dense));
Object.values(dense.tickets).forEach((x) => Q.shownState(again.q, x));
t('DS-795 AC2 asked again within one listing, holdsReach reuses its answer', once.n() - firstGets < firstGets, true);
t('DS-795 AC2 a new listing walks the holds again', again.n(), firstGets);

// ---- One listing reads each triage record from disk once (AC1), and the next listing reads it afresh
// (AC3). Each held ticket in a 30-ticket batch waits on a step outside it that its triage record names.
const { createRequire, syncBuiltinESMExports } = await import('node:module');
const fsCjs = createRequire(import.meta.url)('node:fs');
const realReadFileSync = fsCjs.readFileSync;
const triageReads = new Map();
fsCjs.readFileSync = function (p, ...rest) {
  const s = String(p);
  if (s.includes(join('acme__big', 'triage'))) triageReads.set(s, (triageReads.get(s) ?? 0) + 1);
  return realReadFileSync.call(this, p, ...rest);
};
syncBuiltinESMExports();
const bigTickets = { 'B-1': { state: 'running', stage: '3/9' } };
const bigTriage = { 'B-1': { summary: 'big ticket 1', lane: 'A' } };
for (let i = 2; i <= 30; i++) {
  bigTickets[`B-${i}`] = { state: 'parked', held_by: `B-${i - 1}|OUT-${i}`, held_outside: `OUT-${i}`, lane: 'A',
    park: { question: `held by orchestrator: blocked by B-${i - 1}, OUT-${i} — starts once their PRs merge` } };
  bigTriage[`B-${i}`] = { summary: `big ticket ${i}`, lane: 'A', blockers: [{ key: `OUT-${i}`, category: 'indeterminate', summary: `outside ${i}` }] };
}
put(I.T, I.env, 'big', { port: 3700, conc: '2 / 3', beat: 4, queue: { batch: 'big', concurrency: 2, tickets: bigTickets }, triage: bigTriage });
try {
  Q.run(['--plain', 'big']);
  const counts = [...triageReads.values()];
  t('DS-795 AC1 one listing of a 30-ticket batch reads all 30 triage records', triageReads.size, 30);
  t('DS-795 AC1 and reads each from disk once', Math.max(...counts), 1);
  writeFileSync(join(I.env.HOME, '.desk-autopilot', 'acme__big', 'triage', 'B-5.json'), JSON.stringify({ ticket: 'B-5', epic: null, summary: 'rewritten by another process' }));
  const next = Q.run(['--plain', 'big']);
  t('DS-795 AC3 the next listing reads the rewritten record', next.includes('rewritten by another process'), true);
  t('DS-795 AC3 and reads each record once more', Math.max(...triageReads.values()), 2);
} finally {
  fsCjs.readFileSync = realReadFileSync;
  syncBuiltinESMExports();
}

// ---- #912: a triage running for a ticket in no queue yet is said on the row and the repo's screen
{
  const tw = world({ voicepa: null, 'desk-skills': null, 'pr-ninja': null, pranicuk: null, forewatt: null, 'yield-index': null, 'gygg-platform': null,
    sv: { port: 3100, conc: '2 / 3', beat: 1, queue: { batch: 'sv', concurrency: 2, tickets: { 'SV-0': { state: 'triaged', open_questions: 0 } } } } });
  const dir = join(tw.env.HOME, '.desk-autopilot', 'acme__sv', 'triage');
  mkdirSync(dir, { recursive: true });
  for (const k of ['SV-2', 'SV-1', 'SV-0', 'SV-9']) writeFileSync(join(dir, `${k}.log`), '{}\n');
  const old = (NOW - 10 * 60000) / 1000;
  utimesSync(join(dir, 'SV-9.log'), old, old);
  const row = rowOf(tw.run('--plain').out, 'sv') ?? '';
  t('#912 the row names the tickets triaging, not one already queued nor a triage that ended', row.endsWith(' · triaging SV-1, SV-2'), true);
  t('#912 the repo screen says so beside its workers', lines(tw.run('--plain', 'sv').out).some((l) => /workers 0 of 2 · cap \d+ .*· triaging SV-1, SV-2/.test(l)), true);
  const { triagingKeys } = await import('../desk/bin/desk-q.mjs');
  writeFileSync(join(tw.env.DESK_HOME, 'repos', 'acme__sv', 'queue.archive.json'), JSON.stringify({ version: 1, tickets: { 'SV-5': { key: 'SV-5', state: 'done', result: { pr: 3 } } } }));
  writeFileSync(join(dir, 'SV-5.log'), '{}\n');
  t('#912 a ticket archived from the queue and triaged again is triaging', rowOf(tw.run('--plain').out, 'sv')?.endsWith(' · triaging SV-1, SV-2, SV-5'), true);
  rmSync(join(dir, 'SV-5.log'));
  t('#912 more than three are cut to three and a count', (() => { for (const k of ['SV-3', 'SV-4']) writeFileSync(join(dir, `${k}.log`), '{}\n'); return rowOf(tw.run('--plain').out, 'sv')?.endsWith(' · triaging SV-1, SV-2, SV-3 +1'); })(), true);
  t('#912 a batch with no triage folder has none', triagingKeys(join(tw.T, 'nowhere'), null).length, 0);
  // A fresh log ending in a result line is a triage that ended, one whose challenge pass has started
  // after it is not, and one Claude refused at a usage limit waits for its reset, and says so.
  writeFileSync(join(dir, 'SV-4.log'), '{"type":"system"}\n{"type":"result","subtype":"success","is_error":false}\n');
  writeFileSync(join(dir, 'SV-6.log'), '{"type":"system"}\n{"type":"result","subtype":"success","is_error":false}\n{"type":"system"}\n{"type":"assistant"}\n');
  const reset1300 = Math.floor(NOW / 1000) + 3 * 3600;
  writeFileSync(join(dir, 'SV-3.log'), `{"type":"system"}\n{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":${reset1300},"rateLimitType":"seven_day"}}\n{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"You've hit your weekly limit"}\n`);
  const row1300 = rowOf(tw.run('--plain').out, 'sv') ?? '';
  t(`DS-1300 a triage that ended, or was refused at the usage limit, is not triaging, and the refused one waits for the reset (${row1300})`,
    / · triaging SV-1, SV-2, SV-6 · triage of SV-3 waits for the usage limit \(resets [^)]+\)$/.test(row1300), true);
  const { triageWaits } = await import('../desk/bin/desk-q-model.mjs');
  t('DS-1300 a usage-limit refusal past its reset no longer waits', triageWaits(join(tw.env.HOME, '.desk-autopilot', 'acme__sv'), null, (reset1300 + 60) * 1000).length, 0);
}

// ---- DS-959: leases reach the Queue view only as signals, read from a fixture lease directory
{
  const L = world({ pranicuk: null, forewatt: null, 'yield-index': null, 'gygg-platform': null });
  const LEASES = join(dirname(BIN), 'leases.mjs');
  const sleepers = [];
  const alive = () => { const c = spawn('sleep', ['300'], { stdio: 'ignore' }); sleepers.push(c); return c.pid; };
  let nd = 0;
  const dir = (name) => { const d = join(L.T, `leases-${name}-${nd++}`); mkdirSync(d, { recursive: true }); return d; };
  const take = (d, kind, key, ttl, label) => spawnSync('node', [LEASES, 'acquire', kind, key, '--ttl', String(ttl), '--label', label, '--pid', String(alive())],
    { encoding: 'utf8', env: { ...L.env, DESK_LEASE_DIR: d } }).stdout.trim();
  // Makes lease `id` taken `s` seconds ago, or, with `late`, past its expiry by `late` seconds.
  const age = (d, id, s, late = null) => {
    const p = join(d, 'leases.json'); const st = JSON.parse(readFileSync(p, 'utf8')); const l = st.leases.find((x) => x.id === id);
    const expires = late == null ? Date.now() - s * 1000 + l.ttl * 1000 : Date.now() - late * 1000;
    l.acquired = new Date(late == null ? Date.now() - s * 1000 : expires - l.ttl * 1000).toISOString(); l.expires = new Date(expires).toISOString();
    writeFileSync(p, JSON.stringify(st));
  };
  const LATE = 72 * 60 + 20; // stopped checking in 1h 12m ago
  const DAY = 86400;
  // One clock read for the clash log and the times the checks expect, so a minute boundary cannot split them.
  let T0 = Date.now();
  const refuse = (kind, key, h, label, holder) => JSON.stringify({ at: new Date(T0 - h * 3600_000).toISOString(), event: 'would-refuse', kind, key, units: 1, label,
    holders: [{ kind, key, units: 1, label: holder }] });
  const begun = (days) => JSON.stringify({ at: new Date(Date.now() - days * DAY * 1000).toISOString(), event: 'grant', kind: 'port' });
  const run = (d, more = {}) => spawnSync(process.execPath, [BIN, '--plain', ...(more.args ?? [])], { encoding: 'utf8', env: { ...L.env, DESK_LEASE_DIR: d, ...(more.env ?? {}) }, cwd: L.T }).stdout;
  const noteBlock = (out) => { const ls = lines(out); const i = ls.findIndex((l) => l.startsWith('note  ')); return i < 0 ? [] : ls.slice(i, ls.indexOf('', i) < 0 ? undefined : ls.indexOf('', i)); };
  // Free memory and the clock move between runs, so numbers are masked.
  const masked = (out) => unclocked(out).replace(/\d+(\.\d+)?/g, 'N');

  const none = dir('none');
  const healthy = dir('healthy');
  for (let i = 0; i < 15; i++) take(healthy, 'port', String(4200 + i), DAY, `acme/desk-skills standing DS-${700 + i}`);
  const one = dir('one');
  take(one, 'port', '4300', DAY, 'acme/desk-skills standing DS-700');
  const kept = readFileSync(join(healthy, 'leases.json'), 'utf8');
  const healthyOut = run(healthy);
  t('DS-959 AC1 15 live leases, none overdue and no clash: no Leases section and no lease line',
    `${/^Leases$/m.test(healthyOut)} ${/DS-70\d|42\d\d|lease/i.test(healthyOut)}`, 'false false');
  t('DS-959 AC1 the Queue view is the same with 0, 1 or 15 healthy leases',
    `${masked(run(none)) === masked(healthyOut)} ${masked(run(one)) === masked(healthyOut)}`, 'true true');
  t('DS-959 desk-q changes nothing in the store', readFileSync(join(healthy, 'leases.json'), 'utf8') === kept, true);

  const stuck = dir('stuck');
  const s796 = take(stuck, 'port', '3204', DAY, 'acme/desk-skills standing DS-796');
  age(stuck, s796, 0, LATE);
  const stuckNotes = noteBlock(run(stuck));
  const at796 = stuckNotes.findIndex((l) => /▲ desk-skills +DS-796/.test(l));
  t('DS-959 AC2 an overdue port lease is a ▲ note tagged with its repo, naming the ticket, the port and how long ago it stopped checking in',
    /^(note|    ) {2}▲ desk-skills +DS-796's worker holds port 3204 but stopped checking in 1h 12m ago\.$/.test(stuckNotes[at796] ?? ''), true);
  const col = (stuckNotes[at796] ?? '').indexOf("DS-796's");
  t('DS-959 AC2 the note ends with the force-release command on its own line, under its text',
    stuckNotes.slice(at796 + 1, at796 + 3).map((l) => `${l.indexOf(l.trim()) === col}|${l.trim()}`).join('\n'),
    `true|If it is stuck, free the port:\ntrue|desk-env lease force-release ${s796} --reason <why>`);
  // The ▲ notes come first in the notes list, the lease note with them.
  const firstPlain = stuckNotes.findIndex((l) => /^(note|    ) {2}[^▲ ]/.test(l) || /^(note|    ) {4}\S/.test(l));
  t('DS-959 AC2 the stuck note sorts with the other ▲ notes', at796 >= 0 && (firstPlain < 0 || at796 < firstPlain), true);

  // DS-968: a slot lease is never renewed, so one past its TTL with a live owner is not stuck.
  const slot = dir('slot');
  const s882 = take(slot, 'slot', 'light', 600, 'light ~/studia/acme-worktrees/DS-882: bash tests/related.sh');
  age(slot, s882, 0, 12 * 60);
  const p797 = take(slot, 'port', '3205', DAY, 'acme/desk-skills standing DS-797');
  age(slot, p797, 0, LATE);
  const slotNotes = noteBlock(run(slot));
  t('DS-968 AC1 a slot lease whose owner is alive, 12 minutes past its TTL, has no ▲ note',
    slotNotes.filter((l) => /DS-882|▲ leases/.test(l) || l.trim() === `desk-env lease force-release ${s882} --reason <why>`).length, 0);
  t('DS-968 AC2 a port lease whose owner is alive and past its expiry still has its ▲ note and force-release command',
    `${slotNotes.some((l) => /▲ desk-skills +DS-797's worker holds port 3205 but stopped checking in 1h 12m ago\.$/.test(l))} ${slotNotes.some((l) => l.trim() === `desk-env lease force-release ${p797} --reason <why>`)}`, 'true true');
  const gone = dir('gone');
  const s883 = take(gone, 'slot', 'light', 600, 'light ~/studia/acme-worktrees/DS-883: bash tests/related.sh');
  age(gone, s883, 0, 12 * 60);
  { // Its owner exits: the lease names a pid that has already been reaped.
    const p = join(gone, 'leases.json'); const st = JSON.parse(readFileSync(p, 'utf8'));
    st.leases.find((x) => x.id === s883).owner.pid = spawnSync('true').pid; writeFileSync(p, JSON.stringify(st));
  }
  t('DS-968 AC3 a slot lease whose owner has exited has no stuck note',
    noteBlock(run(gone)).filter((l) => /DS-883|stopped checking in|force-release/.test(l)).length, 0);

  const two = dir('two');
  const a1 = take(two, 'port', '3204', DAY, 'acme/desk-skills standing DS-796'), a2 = take(two, 'port', '3205', DAY, 'acme/desk-skills standing DS-797');
  age(two, a1, 0, LATE); age(two, a2, 0, LATE);
  const twoNotes = noteBlock(run(two));
  t('DS-959 AC4 two overdue leases in one repo are two ▲ notes, each with its own command',
    [a1, a2].map((id) => twoNotes.filter((l) => l.trim() === `desk-env lease force-release ${id} --reason <why>`).length).join() + ` ${twoNotes.filter((l) => /▲ desk-skills +DS-79[67]'s worker/.test(l)).length}`, '1,1 2');

  // Clashes: the log began 2 days ago, so the trial ends in 5; port and slot caught clashes today, mem only 30 hours ago.
  const clashLog = (d) => (T0 = Date.now()) && writeFileSync(join(d, 'leases.log.jsonl'), `${[begun(2),
    refuse('port', '3203', 5, 'acme/desk-skills standing DS-801', 'acme/desk-skills standing DS-790'),
    refuse('port', '3204', 2, 'acme/desk-skills standing DS-806', 'acme/desk-skills standing DS-796'),
    refuse('slot', 'test', 3, 'test ~/studia/acme-worktrees/DS-1: bash tests/run.sh', 'test ~/studia/acme-worktrees/DS-2: bash tests/run.sh'),
    refuse('mem', 'suite', 30, 'x', 'y'),
    JSON.stringify({ at: new Date().toISOString(), event: 'refuse', kind: 'port', key: '3206', units: 1 }),
  ].join('\n')}\n`);
  const clash = dir('clash'); clashLog(clash);
  // Every kind on trial: with no lease-kinds row every kind is on (DS-919), so the trial is a row.
  const allShadow = join(L.T, 'machine-all-shadow.md');
  writeFileSync(allShadow, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| lease-kinds | `port=shadow,slot=shadow,preview-build=shadow,merge=shadow,mem=shadow` | x |\n');
  const clashNotes = noteBlock(run(clash, { env: { DESK_MACHINE: allShadow } }));
  const hhmm = (h) => new Date(T0 - h * 3600_000).toTimeString().slice(0, 5);
  const ends = (() => { const d = new Date(Date.now() + 5 * DAY * 1000); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`; })();
  const leaseNote = (ls) => ls.flatMap((l, i) => (/^(note| {4}) {4}leases +/.test(l) ? [[l.replace(/^(note| {4}) {4}leases +/, ''), ls[i + 1].trim()].join(' / ')] : []));
  t('DS-959 AC5 one grey note per kind on trial with a clash today: the count, the latest clash, that it went through and when the trial ends',
    leaseNote(clashNotes).join('\n'),
    [`2 clashes today: DS-806 was given port 3204 while DS-796 held it, at ${hhmm(2)}. / Leases are on trial, so it went through. The trial ends ${ends}.`,
      `1 clash today: DS-1's test run was given a heavy slot while DS-2's test run held it, at ${hhmm(3)}. / Leases are on trial, so it went through. The trial ends ${ends}.`].join('\n'));
  const portOn = join(L.T, 'machine-port-on.md');
  writeFileSync(portOn, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| lease-kinds | `port=on,slot=shadow` | x |\n');
  t('DS-959 AC6 a kind that is on shows no note for its clashes or refusals, while a kind on trial still does',
    leaseNote(noteBlock(run(clash, { env: { DESK_MACHINE: portOn } }))).map((n) => n.split(' was given ')[1].split(' while ')[0]).join(), 'a heavy slot');

  const bad = dir('bad');
  writeFileSync(join(bad, 'leases.json'), '{ not json');
  const badOut = run(bad), badNotes = noteBlock(badOut);
  const why = (() => { try { JSON.parse('{ not json'); } catch (e) { return e.message; } })();
  const at = badNotes.findIndex((l) => l.includes('▲ leases'));
  t('DS-959 AC7 an unreadable store is a ▲ note tagged leases that says so and carries the reset command',
    [badNotes[at].replace(/^(note| {4}) {2}▲ leases +/, ''), ...badNotes.slice(at + 1, at + 3).map((l) => l.trim())].join('\n'),
    `The lease store ${join(bad, 'leases.json')} is unreadable: ${why}.\nMove it aside and start an empty one:\ndesk-env lease reset --reason <why>`);
  const without = (out) => masked(lines(out).filter((l, i, ls) => !/▲ leases|Move it aside|lease reset/.test(l)).join('\n').replace(/^ {4}(?= {2})/m, 'note'));
  t('DS-959 AC7 and the rest of desk-q renders as before', without(badOut) === masked(run(none)), true);

  // AC8: VPL-1's worker holds port 4101; VPL-2 holds none.
  const port = dir('port');
  const p1 = take(port, 'port', '4101', DAY, 'acme/voicepa vp-batch VPL-1');
  age(port, p1, 5 * 60);
  const ticket = (d, key) => lines(run(d, { args: ['voicepa', 'show', key] }));
  const shown = ticket(port, 'VPL-1');
  const portAt = shown.findIndex((l) => l.startsWith('Port '));
  const held = JSON.parse(readFileSync(join(port, 'leases.json'), 'utf8')).leases[0];
  t('DS-959 AC8 a ticket whose worker holds a port has a Port row after its timing rows',
    `${shown[portAt]} | ${/^(Starts|Ships|Based on| {10}\S)/.test(shown[portAt - 1] ?? '')}`, `Port      4101 · its dev server, held since ${new Date(held.acquired).toTimeString().slice(0, 5)} | true`);
  t('DS-959 AC8 a ticket with no port lease has no Port row', ticket(port, 'VPL-2').some((l) => l.startsWith('Port ')), false);
  age(port, p1, 0, LATE);
  const late = ticket(port, 'VPL-1');
  const lateAt = late.findIndex((l) => l.startsWith('Port '));
  t('DS-959 AC8 a stuck port lease: the row says it stopped checking in, with the force-release command',
    late.slice(lateAt, lateAt + 2).join('\n'), `Port      4101 · stopped checking in 1h 12m ago\n          desk-env lease force-release ${p1} --reason <why>`);

  // At 80 columns the stuck and clash notes wrap under the notes' text column, the command bold and whole.
  const both = dir('both');
  const b1 = take(both, 'port', '3204', DAY, 'acme/desk-skills standing DS-796');
  age(both, b1, 0, LATE); clashLog(both);
  // In this process too every kind is on trial (DS-919): its profile is read again for the overview.
  const EV = await import(pathToFileURL(join(dirname(BIN), 'desk-env.mjs')).href);
  const wasMachine = process.env.DESK_MACHINE;
  process.env.DESK_LEASE_DIR = both; process.env.DESK_MACHINE = allShadow; EV.forgetMachineProfile();
  const raw = Q.overview([], { now: Date.now(), avail: 30, width: 80 });
  delete process.env.DESK_LEASE_DIR;
  const narrow = lines(raw.replace(ANSI, ''));
  const first = narrow.findIndex((l) => l.startsWith('note  '));
  const lead = narrow[first].indexOf("DS-796's");
  const block = narrow.slice(first, narrow.indexOf('', first) < 0 ? undefined : narrow.indexOf('', first));
  t('DS-959 AC11 at 80 columns no note line is wider, and each further line starts under the text column',
    `${block.length > 6} ${block.filter((l) => [...l].length > 80).length} ${block.filter((l) => l.length - l.trimStart().length > 8).every((l) => l.length - l.trimStart().length === lead)}`, 'true 0 true');
  process.env.DESK_LEASE_DIR = both;
  const S959 = screen({ kind: 'overview', all: false }, 120, () => Date.now());
  S959.output.rows = 400; S959.output.resize();
  await sleep(20);
  t('DS-959 AC2 the command is bold', lastFrame(S959).some((l) => l.includes(`\x1b[1mdesk-env lease force-release ${b1} --reason <why>\x1b[22m`)), true);
  S959.ui.finish(0);
  delete process.env.DESK_LEASE_DIR;
  if (wasMachine == null) delete process.env.DESK_MACHINE; else process.env.DESK_MACHINE = wasMachine;
  EV.forgetMachineProfile();
  // The trial began 8 days ago with every kind in shadow: its day-7 question is counted once on the home screen.
  const due = dir('due');
  writeFileSync(join(due, 'leases.log.jsonl'), `${begun(8)}\n`);
  const youOf = (out) => Number(/^◆ (\d+) tickets? needs? you/m.exec(out)?.[1] ?? 0);
  t('DS-959 AC9 the end of the trial adds one to the needs-you count', youOf(run(due, { env: { DESK_MACHINE: allShadow } })) - youOf(run(none, { env: { DESK_MACHINE: allShadow } })), 1);
  for (const c of sleepers) c.kill();
}

// ---- DS-1046: a long base-repair key is cut rather than widening TICKET, and narrower than every
// column the Queue drops TITLE, then WAITING, then STARTS; an over-wide status line ends in … at the width.
{
  const KEY = 'base-red-main-20261126175442';
  put(I.T, I.env, 'q1046', { port: 5660, conc: '3 / 5', beat: 1, queue: { batch: 'q1046', concurrency: 3, tickets: {
    [KEY]: { state: 'running', stage: '3/9' },
    'Q-1': { state: 'triaged', open_questions: 0 },
    'Q-2': { state: 'parked', park: { question: 'which copy?' }, group: { g: 'needs', at: minsAgo(135) } },
  } } });
  const state = join(I.env.HOME, '.desk-autopilot', 'acme__q1046');
  mkdirSync(join(state, 'merge-driver.lock.d'), { recursive: true });
  writeFileSync(join(state, 'merge-driver.lock.d', 'pid'), `${process.pid}\n`);
  writeFileSync(join(state, 'merge-driver.log'), `17:54:42Z HOLDING on red main: required check tests failed on its latest run there, so no PR merges into it but its repair ${KEY}'s\n`);
  writeFileSync(join(state, 'merge-stages.jsonl'), `${JSON.stringify({ key: 'Q-0', pr: 9, desk: { minutes: 12 }, undraft: 3, merge: 4, external: { wait: 30, rereviews: 2 }, recorded: minsAgo(60) })}\n`);
  const r1046 = Q.loadRepos(NOW).find((r) => r.name === 'q1046');
  const at = (width) => lines(Q.repoScreen(r1046, { now: NOW, width }));
  const colsAt = (width) => QUEUE_COLS.filter((c) => new RegExp(`(^| )${c}( |$)`).test(queueHeadOf(at(width))));
  const keyRow = (ls) => ls.find((l) => /^ +(-|\d+) {2}base-red/.test(l)) ?? '';
  // One cell of the row whose TICKET cell starts with `lead`, trimmed, where the header puts its column.
  const leadRow = (ls, lead) => ls.find((l) => new RegExp(`^ +(-|\\*?\\d+) {2}${esc(lead)}`).test(l)) ?? '';
  const cell1046 = (ls, lead, name) => cellOf(ls, lead, name, leadRow) ?? '';
  const q88 = at(88), h88 = queueHeadOf(q88), leads = ['base-red', 'Q-1 ', 'Q-2 '];
  const cut88 = cell1046(q88, 'base-red', 'TICKET');
  t('DS-1046 AC1 at 88 columns every row keeps STATE, WHAT IT NEEDS (at least 36), STARTS and SHIPS, and the long key is cut with …',
    `${colsAt(88).join(',')} ${h88.indexOf('STARTS') - h88.indexOf('WHAT IT NEEDS') >= 36} ${cut88.endsWith('…') && KEY.startsWith(cut88.slice(0, -1)) && cut88.length < KEY.length} ${['STATE', 'WHAT IT NEEDS', 'STARTS', 'SHIPS'].every((c) => leads.every((k) => cell1046(q88, k, c)))}`,
    'TICKET,STATE,WHAT IT NEEDS,STARTS,SHIPS true true true');
  t('DS-1046 AC1 at 88 columns no line of the Queue is wider than the terminal', q88.filter((l) => [...l].length > 88).join(' | '), '');
  const q140 = at(140);
  t('DS-1046 AC2 at 140 columns the base-repair key shows in full and no column is dropped',
    `${colsAt(140).join(',')} ${keyRow(q140).includes(`${KEY} `)}`, `${QUEUE_COLS.join(',')} true`);
  // Narrowing a column at a time, each width's columns as a set; each change drops one column, in order.
  const seen = [];
  for (let w = 140; w >= 40; w--) { const c = colsAt(w).join(','); if (seen.at(-1) !== c) seen.push(c); }
  const dropped = seen.slice(1).map((c, i) => seen[i].split(',').filter((x) => !c.split(',').includes(x)).join('+'));
  t('DS-1046 AC3 narrower than every column at its minimum, TITLE goes first, then WAITING, then STARTS, and WHAT IT NEEDS and SHIPS last',
    dropped.join(' > '), 'TITLE > WAITING > STARTS > SHIPS > WHAT IT NEEDS');
  const countsAt = (ls) => ls.filter((l) => l.includes('merge driver up'));
  const stagesAt = (ls) => ls.filter((l) => l.startsWith('merge time by stage'));
  t('DS-1046 AC4 at 88 columns the merge driver\'s HOLDING line and the merge time by stage each end in … at the width, on one line',
    [...countsAt(q88), ...stagesAt(q88)].map((l) => `${[...l].length}${l.endsWith('…') ? '…' : ''}`).join(' '), '88… 88…');
  // Wide enough, the stages line is whole and the driver's last line keeps its 100-character cut.
  const q400 = at(400);
  t('DS-1046 AC4 wide enough, the merge time by stage is whole and the driver line is not cut at the width',
    `${stagesAt(q400).map((l) => l.endsWith('…')).join()} ${countsAt(q400).map((l) => l.endsWith(`last: ${readFileSync(join(state, 'merge-driver.log'), 'utf8').trim().slice(0, 99)}…`)).join()}`, 'false true');
  // A dated repo, whose STARTS and SHIPS read "today 21:30": at 88 columns a same-day time drops its
  // "today" so STARTS stays, and wide enough it keeps it.
  dated('q1046d', 5664, { hours: [2, 3, 4, 5, 2, 3, 4, 5, 2, 3, 4, 5], tickets: { [KEY]: { state: 'running', stage: '3/9' }, 'D-1': ready, 'D-2': ready } });
  const rd = Q.loadRepos(FIXED).find((r) => r.name === 'q1046d');
  const dAt = (width) => lines(Q.repoScreen(rd, { now: FIXED, width }));
  const d88 = dAt(88), d140 = dAt(140), dLeads = ['base-red', 'D-1 ', 'D-2 '];
  const dCells = (ls, c) => dLeads.map((k) => cellOf(ls, k, c, leadRow) ?? '');
  t('DS-1046 AC1 a dated repo at 88 columns: every row keeps STATE, WHAT IT NEEDS, STARTS and SHIPS, a same-day time without its "today"',
    `${QUEUE_COLS.filter((c) => queueHeadOf(d88).includes(c)).join(',')} ${['STATE', 'WHAT IT NEEDS', 'STARTS', 'SHIPS'].every((c) => dCells(d88, c).every(Boolean))} ${[...dCells(d88, 'STARTS'), ...dCells(d88, 'SHIPS')].some((s) => /^▲?\d\d:\d\d$/.test(s))} ${[...dCells(d88, 'STARTS'), ...dCells(d88, 'SHIPS')].every((s) => !s.includes('today ')) && dLeads.every((k) => [...leadRow(d88, k)].length <= 88)}`,
    'TICKET,STATE,WHAT IT NEEDS,STARTS,SHIPS true true true');
  t('DS-1046 AC2 a dated repo at 140 columns keeps every column and its "today"',
    `${QUEUE_COLS.filter((c) => queueHeadOf(d140).includes(c)).join(',')} ${[...dCells(d140, 'STARTS'), ...dCells(d140, 'SHIPS')].some((s) => /^▲?today \d\d:\d\d$/.test(s))}`,
    'TICKET,STATE,WHAT IT NEEDS,STARTS,SHIPS,TITLE true');
  // The same with a 10-character key beside the long one: it is never cut, and STARTS goes only where
  // the room WHAT IT NEEDS and the long key could give up is narrower than STARTS at its heading.
  dated('q1046k', 5666, { hours: [2, 3, 4, 5, 2, 3, 4, 5, 2, 3, 4, 5], tickets: { [KEY]: { state: 'running', stage: '3/9' }, 'issue-1485': ready, 'D-2': ready } });
  const rk = Q.loadRepos(FIXED).find((r) => r.name === 'q1046k');
  const kCut = [], kDropped = [];
  for (let w = 60; w <= 140; w++) {
    const ls = lines(Q.repoScreen(rk, { now: FIXED, width: w })), h = queueHeadOf(ls);
    if (!leadRow(ls, 'issue-1485 ')) kCut.push(w);
    const slack = (h.indexOf('SHIPS') - h.indexOf('WHAT IT NEEDS') - 36) + (h.indexOf('STATE') - h.indexOf('TICKET') - 11);
    if (!h.includes('STARTS') && h.includes('SHIPS') && slack >= 'STARTS'.length + 2) kDropped.push(w);
  }
  t('DS-1046 a 10-character key beside a long one is whole at every width, and STARTS goes only when it has no room at its heading',
    `cut at ${kCut.join() || 'none'}; STARTS dropped with room at ${kDropped.join() || 'none'}`, 'cut at none; STARTS dropped with room at none');
  // A slow repo late in December, whose dates fall in the next year ("6 Jan 2026"): at 88 columns a
  // date drops its year so STARTS stays, and wide enough it keeps it. Before the real clock, as FIXED
  // is, so its passes are live.
  const DEC = new Date(2025, 11, 28, 18, 0).getTime();
  dated('q1046y', 5665, { workers: 1, at: DEC, hours: [30, 40, 50, 60, 30, 40, 50, 60, 30, 40, 50, 60], tickets: { [KEY]: { state: 'running', stage: '3/9' }, 'Y-1': ready, 'Y-2': ready, 'Y-3': ready, 'Y-4': ready } });
  const ry = Q.loadRepos(DEC).find((r) => r.name === 'q1046y');
  const yAt = (width) => lines(Q.repoScreen(ry, { now: DEC, width }));
  const y88 = yAt(88), y140 = yAt(140), yLeads = ['base-red', 'Y-1 ', 'Y-2 ', 'Y-3 ', 'Y-4 '];
  const yCells = (ls, c) => yLeads.map((k) => cellOf(ls, k, c, leadRow) ?? '');
  t('DS-1046 AC1 a repo dated into next year at 88 columns: every row keeps STATE, WHAT IT NEEDS, STARTS and SHIPS, a date without its year',
    `${QUEUE_COLS.filter((c) => queueHeadOf(y88).includes(c)).join(',')} ${['STATE', 'WHAT IT NEEDS', 'STARTS', 'SHIPS'].every((c) => yCells(y88, c).every(Boolean))} ${[...yCells(y88, 'STARTS'), ...yCells(y88, 'SHIPS')].every((s) => !/ \d{4}$/.test(s)) && yLeads.every((k) => [...leadRow(y88, k)].length <= 88)}`,
    'TICKET,STATE,WHAT IT NEEDS,STARTS,SHIPS true true');
  t('DS-1046 AC2 a repo dated into next year at 140 columns keeps every column and the year',
    `${QUEUE_COLS.filter((c) => queueHeadOf(y140).includes(c)).join(',')} ${[...yCells(y140, 'STARTS'), ...yCells(y140, 'SHIPS')].some((s) => / 2026$/.test(s))}`,
    'TICKET,STATE,WHAT IT NEEDS,STARTS,SHIPS,TITLE true');
}

// ---- DS-1034 AC3: a base conflict fix that has not started for 3 passes in a row is a note on its
// batch, saying why; under 3, or with a fix worker running, there is none.
{
  const since = minsAgo(15), at = new Date(since).toTimeString().slice(0, 5);
  const fixOf = (passes, running = null, { why = 'repo workers: 1 of the §3b cap of 1 running', failed = 0 } = {}) =>
    ({ tries: [], running, port: null, start: { try: 1, files: ['a.txt'], since, passes, failed, why } });
  const tickets = { 'BF-1': { state: 'triaged', open_questions: 0 } };
  put(I.T, I.env, 'bfix3', { port: 5934, conc: '2 / 3', beat: 1, queue: { batch: 'bfix3', base: 'feat/x', concurrency: 2, base_fix: fixOf(3), tickets } });
  put(I.T, I.env, 'bfix2', { port: 5935, conc: '2 / 3', beat: 1, queue: { batch: 'bfix2', base: 'feat/x', concurrency: 2, base_fix: fixOf(2), tickets } });
  put(I.T, I.env, 'bfixr', { port: 5936, conc: '2 / 3', beat: 1, queue: { batch: 'bfixr', base: 'feat/x', concurrency: 2, base_fix: fixOf(5, 'sid-1'), tickets } });
  put(I.T, I.env, 'bfixf', { port: 5937, conc: '2 / 3', beat: 1, queue: { batch: 'bfixf', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'failed its preflight: preflight failed, not spawned', failed: 3 }), tickets } });
  put(I.T, I.env, 'bfixg', { port: 5940, conc: '2 / 3', beat: 1, queue: { batch: 'bfixg', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'failed its preflight: preflight failed, not spawned', failed: 1 }), tickets } });
  put(I.T, I.env, 'bfixl', { port: 5938, conc: '2 / 3', beat: 1, queue: { batch: 'bfixl', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'no Claude login this repo may start a worker on' }), tickets } });
  put(I.T, I.env, 'bfixm', { port: 5939, conc: '2 / 3', beat: 1, queue: { batch: 'bfixm', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'memory: BASE-FIX not started, its 6G share no longer fits under the 40G ceiling: 3G free' }), tickets } });
  put(I.T, I.env, 'bfixh', { port: 5941, conc: '2 / 3', beat: 1, queue: { batch: 'bfixh', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'memory harm: VMMEM-HIGH within the last 10m (vmmem 60G)' }), tickets } });
  const usageHold = { cause: 'usage', scope: 'batch', numbers: null, holders: [], tickets: [], action: null };
  put(I.T, I.env, 'bfixu', { port: 5942, conc: '2 / 3', beat: 1, queue: { batch: 'bfixu', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'usage: the 5-hour window is at its limit' }), tickets,
    pass: { at: minsAgo(1), by: 'session', held: 'held: usage', hold: usageHold, errors: 0, progress_at: minsAgo(185) } } });
  // No ticket ready to start: the pass records no structured hold, and the fix's reason is the batch's.
  const busy = { 'BF-1': { state: 'running', open_questions: 0 } };
  put(I.T, I.env, 'bfixb', { port: 5943, conc: '2 / 3', beat: 1, queue: { batch: 'bfixb', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'the batch budget holds every spawn' }), tickets: busy,
    pass: { at: minsAgo(1), by: 'session', held: null, hold: null, errors: 0, progress_at: minsAgo(185) } } });
  // voicepa VPL-489, 28 Nov: the repo's shared cap was full or kept for its other batches.
  put(I.T, I.env, 'bfixc', { port: 5944, conc: '2 / 3', beat: 1, queue: { batch: 'bfixc', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: 'repo workers: 6 of the §3b cap of 7 running — batch bfixc (this pass) 0, the standing batch 2; 1 kept for batch VPL-970, which has 1 ready and 0 running: nothing starts this pass' }), tickets } });
  // The no-lock hold (pass/eligibility.mjs) also opens "repo workers:", but it is not the cap.
  put(I.T, I.env, 'bfixk', { port: 5945, conc: '2 / 3', beat: 1, queue: { batch: 'bfixk', base: 'feat/x', concurrency: 2, base_fix: fixOf(3, null, { why: "repo workers: nothing starts this pass: the repo's batches share its §3b cap, and the borrow lock is held by pid 7 (waited 120s)" }), tickets } });
  // Its Token Pass credit used up: a fix waiting to start, one whose worker exited and waits to go on, and each
  // with a reset that is not known. No supervisor stop, so the pass's base hold is the batch's own note.
  const credit = (days) => ({ type: 'credit:vercel-token-pass', resets_at: days == null ? null : Math.floor(NOW / 1000) + days * 86_400 });
  const baseHeld = { at: minsAgo(1), by: 'session', held: 'held: the base', hold: { cause: 'base', scope: 'batch', numbers: null, holders: [], tickets: [], action: null }, errors: 0, progress_at: minsAgo(185) };
  const spent = 'Token Pass is at its credit limit (used up)';
  const failing = { base: 'feat/x', source: 'main', since, what: 'conflict fix', try: 1, of: 2, state: 'running', why: 'conflicts' };
  for (const [i, days] of [20, null].entries()) {
    const start = fixOf(3, null, { why: spent });
    put(I.T, I.env, `bfixp${i}`, { port: 5946 + 2 * i, conc: '2 / 3', beat: 1, queue: { batch: `bfixp${i}`, base: 'feat/x', concurrency: 2, base_fix: { ...start, start: { ...start.start, usage_paused: credit(days) } }, tickets } });
    put(I.T, I.env, `bfixe${i}`, { port: 5947 + 2 * i, conc: '2 / 3', beat: 1, queue: { batch: `bfixe${i}`, base: 'feat/x', concurrency: 2, base_sync_failing: failing,
      base_fix: { tries: [{ try: 1 }], running: 'sid-gone', port: null, usage_paused: credit(days) }, tickets, pass: baseHeld } });
  }
  put(I.T, I.env, 'bfixw', { port: 5950, conc: '2 / 3', beat: 1, queue: { batch: 'bfixw', base: 'feat/x', concurrency: 2, base_fix: { tries: [{ try: 1 }], running: 'sid-gone', port: null }, tickets, pass: baseHeld } });
  const bfix = ['bfixp0', 'bfixe0', 'bfixp1', 'bfixe1', 'bfixw', 'bfix3', 'bfix2', 'bfixr', 'bfixf', 'bfixg', 'bfixl', 'bfixm', 'bfixh', 'bfixu', 'bfixb', 'bfixc', 'bfixk'];
  const ov1034 = lines(Q.overview(Q.loadRepos(NOW).filter((r) => bfix.includes(r.repo)), { now: NOW, avail: 30 }));
  t('DS-1034 AC3 DS-1049 AC1 three passes waiting for a worker: a grey note says the conflict fix waits, why, and that nothing is to do', greyIn(ov1034, 'bfix3').join(' / '),
    `feat/x's conflict fix has waited to start since ${at}: this repo's worker cap was full or kept for its other batches at the last pass. Nothing to do: it starts once a slot is free.`);
  t('DS-1034 AC3 two passes, or a fix worker running: no note', `${notesIn(ov1034, 'bfix2').length + greyIn(ov1034, 'bfix2').length} ${notesIn(ov1034, 'bfixr').length + greyIn(ov1034, 'bfixr').length}`, '0 0');
  t('DS-1049 AC1 a base fix whose worker failed to start fewer times than the pass allows is grey: the next pass tries again',
    `${notesIn(ov1034, 'bfixg').length} ${greyIn(ov1034, 'bfixg').join(' / ')}`,
    `0 feat/x's conflict fix has waited to start since ${at}: its worker has failed to start. Nothing to do: the next pass tries again.`);
  t('DS-1049 AC2 a base fix whose worker failed to start as many times as the pass allows, or that no login may start, is amber and ends with its fix',
    `${notesIn(ov1034, 'bfixf').join(' / ')} // ${notesIn(ov1034, 'bfixl').join(' / ')}`,
    `feat/x's conflict fix has waited to start since ${at}: its worker failed to start. Run /desk-needs-you in a Claude session. // feat/x's conflict fix has waited to start since ${at}: no signed-in Claude login may start it. Press 6 to switch subscription.`);
  t('DS-1049 AC1 a base fix waiting on low memory or memory harm is grey', `${greyIn(ov1034, 'bfixm').join(' / ')} // ${greyIn(ov1034, 'bfixh').join(' / ')}`,
    `feat/x's conflict fix has waited to start since ${at}: the computer is low on memory. Nothing to do: it starts once memory frees up. // feat/x's conflict fix has waited to start since ${at}: the computer is low on memory. Nothing to do: it starts once memory frees up.`);
  t('DS-1049 AC2 a base fix held by the batch\'s usage hold is amber with the hold\'s key, never grey',
    `${notesIn(ov1034, 'bfixu').filter((l) => l.includes('conflict fix')).join(' / ')} // ${greyIn(ov1034, 'bfixu').filter((l) => l.includes('conflict fix')).length}`,
    `feat/x's conflict fix has waited to start since ${at}: the usage limit is reached. Press 6 to switch subscription. // 0`);
  t('DS-1049 AC2 a base fix a spent budget keeps waiting, with no ticket ready to start, is amber with where to raise the budget, never grey',
    `${notesIn(ov1034, 'bfixb').filter((l) => l.includes('conflict fix')).join(' / ')} // ${greyIn(ov1034, 'bfixb').filter((l) => l.includes('conflict fix')).length}`,
    `feat/x's conflict fix has waited to start since ${at}: the batch has spent its budget. Run /desk-autopilot in bfixb to raise the default batch's budget. // 0`);
  t('VPL-489 a base fix the repo\'s shared cap keeps waiting says so, grey, not that every worker is busy', greyIn(ov1034, 'bfixc').join(' / '),
    `feat/x's conflict fix has waited to start since ${at}: this repo's worker cap was full or kept for its other batches at the last pass. Nothing to do: it starts once a slot is free.`);
  t('VPL-489 a base fix the borrow lock held is not said to wait on the repo cap', greyIn(ov1034, 'bfixk').join(' / '),
    `feat/x's conflict fix has waited to start since ${at}: every worker it may use is busy. Nothing to do: it starts once one is free.`);
  const spentUntil = (days) => `the Token Pass credit limit is reached${days == null ? '' : ` and resets ${Q.resetsWhen(credit(days).resets_at)}`}.`;
  for (const [i, days] of [20, null].entries()) {
    const name = days == null ? 'with no known reset' : 'with its reset';
    t(`DS-1762 a base fix that waits for used-up credit to start is amber and names the credit limit, ${name}`, `${notesIn(ov1034, `bfixp${i}`).join(' / ')} // ${greyIn(ov1034, `bfixp${i}`).length}`,
      `feat/x's conflict fix has waited to start since ${at}: ${spentUntil(days)} Press 6 to switch subscription. // 0`);
    t(`DS-1762 a base fix whose worker exited at used-up credit is amber too, never said to be under way, ${name}`, `${notesIn(ov1034, `bfixe${i}`).join(' / ')} // ${greyIn(ov1034, `bfixe${i}`).length}`,
      `nothing started or merged for 3h 5m: the default batch's base needs fixing before new work can start from it, and ${spentUntil(days)} Press 6 to switch subscription. / feat/x has not synced with main since ${at}: conflict fix try 1 of 2 waits: ${spentUntil(days)} Press 6 to switch subscription. // 0`);
    const out = { key: 'BF-1', state: 'triaged', open_questions: 0, usage_paused: credit(days) };
    t(`DS-1762 a ready ticket out of credit says so, not that a worker is busy or the next pass starts it, ${name}`, Q.startWait({ live: true, q: { tickets: { 'BF-1': out } }, rows: [] }, out),
      `waits for the Token Pass credit limit${days == null ? '' : `, which resets ${Q.resetsWhen(credit(days).resets_at)}`}`);
  }
  const foot = Q.homeJson(Q.loadRepos(NOW).filter((r) => /^bfix[pe]/.test(r.repo)), { now: NOW, avail: 30 }).lines.foot.map((l) => (typeof l === 'string' ? l : l.text ?? ''));
  t('DS-1762 the Desk app and --json, which draw the same lines, mark each amber',
    ['bfixp0', 'bfixe0', 'bfixp1', 'bfixe1'].map((k) => foot.filter((l) => l.includes(k) && l.includes('credit limit')).map((l) => /^(note)?\s*▲/.test(l)).join()).join(' / '), 'true / true,true / true / true,true');
  t('DS-1762 a base fix a worker has is grey, with nothing to do', `${notesIn(ov1034, 'bfixw').length} ${greyIn(ov1034, 'bfixw').join(' / ')}`,
    "0 nothing started or merged for 3h 5m: the default batch's base needs fixing before new work can start from it. Nothing to do: a worker is fixing it.");
  t('DS-1049 AC5 no base-fix note shows the pass\'s own reason', noteBlock(ov1034).filter((l) => banned1049.test(l) || /preflight|ceiling|§3b/.test(l)).join(' // '), '');
}

// #1940 AC2: a ticket held on purpose (queue.mjs hold --until) shows under WAIT with `held: <reason>`,
// never in NEEDS YOU, and is not counted in "n tickets need you". U-1 waits on another repo's running
// tickets, U-2 on a time; U-3 asks its own question, so it alone needs the person.
{
  const until1940 = (cond, reason) => ({ state: 'parked', held_until: cond, held_reason: reason,
    park: { kind: 'until', since: minsAgo(30), question: `held by orchestrator: held: ${reason} — starts by itself once ${cond}` } });
  put(I.T, I.env, 'until1940', { port: 6040, conc: '2 / 3', beat: 1, queue: { batch: 'until1940', concurrency: 2, tickets: {
    'U-1': until1940('acme/web has 2 running', "held for web: Avi's priority"),
    'U-2': until1940('after 2026-12-02T09:00:00Z', 'after the release freeze'),
    'U-3': { state: 'parked', park: { question: 'which colour?', since: minsAgo(30) } },
  } } });
  const r1940 = Q.loadRepos(NOW).find((r) => r.repo === 'until1940');
  const screen1940 = lines(Q.repoScreen(r1940, { now: NOW }));
  const ov1940 = lines(Q.overview([r1940], { now: NOW, avail: 30 }));
  for (const d of [join(I.env.DESK_CONFIG_ROOT, 'repos'), join(I.env.DESK_HOME, 'repos'), join(I.env.HOME, '.desk-autopilot')]) rmSync(join(d, 'acme__until1940'), { recursive: true, force: true });
  // The group heading each ticket's row sits under on the repo screen.
  const group1940 = (key) => { let g = null; for (const l of screen1940) { const h = l.match(/^ {2}(Needs you|Put off|Waiting|Ready|Running|Merging) · \d+$/); if (h) g = h[1]; else if (new RegExp(`^ +\\S+ {2}${key} `).test(l)) return g; } return null; };
  t('#1940 AC2 a ticket held until a condition is waiting, not needing the person', ['U-1', 'U-2', 'U-3'].map((k) => Q.shownState(r1940.q, r1940.q.tickets[k], r1940.ctx)).join(' '), 'waiting waiting needs');
  t('#1940 AC2 on the repo screen it sits under Waiting, and the park under Needs you', ['U-1', 'U-2', 'U-3'].map(group1940).join(' '), 'Waiting Waiting Needs you');
  t('#1940 AC2 its line says held: <reason>, and what releases it', Q.holdOf(r1940.q, r1940.q.tickets['U-1'], r1940.ctx).text,
    "held: held for web: Avi's priority · starts once acme/web has 2 running");
  t('#1940 AC2 its row on the screen carries held: <reason>', screen1940.some((l) => /U-2 .*held: after the release freeze/.test(l)), true);
  t('#1940 AC2 only the park counts toward n tickets need you', `${Q.needsRows(r1940).map((x) => x.t.key).join()} ${ov1940.find((l) => l.startsWith('◆ '))?.startsWith('◆ 1 ticket')}`, 'U-3 true');
  t('#1940 a condition desk cannot read needs the person, with the release command',
    Q.shownState({ tickets: {} }, { key: 'U-9', ...until1940('whenever', 'x') }, r1940.ctx), 'needs');
}

// DS-1500 AC3: ? opens a screen listing every action with its key, under a heading for what it acts on;
// ↑↓ scroll it, ? or esc closes it, and the keys line offers it.
{
  const { ACTIONS, GROUPS } = await import(pathToFileURL(join(dirname(BIN), 'desk-q-actions.mjs')).href);
  const s = screen({ kind: 'overview', all: false }, 120, () => NOW);
  await sleep(20);
  t('DS-1500 AC3 the keys line offers ? help', s.frame().some((l) => / · \? help · q quit$/.test(l)), true);
  // Rows 24 cut the list, so it is read a screen at a time, scrolling to its end.
  const seen = new Set();
  await s.press('?');
  for (let i = 0; i < 80; i++) { s.frame().forEach((l) => seen.add(l.trimEnd())); await s.press('\x1b[B'); }
  s.frame().forEach((l) => seen.add(l.trimEnd()));
  const all = [...seen];
  t('DS-1500 AC3 each group has its heading', GROUPS.filter(([, label]) => !all.includes(label)).map(([, label]) => label).join(), '');
  t('DS-1500 AC3 every action is listed with its key',
    ACTIONS.filter((a) => !all.some((l) => l.startsWith(`  ${a.key}`) && (a.key.length > 14 || l.includes(a.does.split(' ').slice(0, 3).join(' '))))).map((a) => a.id).join(), '');
  t('DS-1500 AC3 the help screen names its own keys', s.frame().at(-1), '↑↓ scroll · ? or esc close · q quit');
  await s.press('?');
  t('DS-1500 AC3 ? again closes it, back on Home', s.frame().some((l) => / · \? help · q quit$/.test(l)), true);
  await s.press('?');
  await s.press('\x1b');
  t('DS-1500 AC3 esc closes it too', s.frame().some((l) => / · \? help · q quit$/.test(l)), true);
  // The row selected under the ? screen is still selected once it closes.
  const top = s.selected();
  await s.press('\x1b[B');
  const picked = s.selected();
  await s.press('?');
  await s.press('?');
  t('DS-1500 AC3 closing ? keeps the row selected under it', `${picked !== top} ${s.selected() === picked}`, 'true true');
  s.ui.finish(0);
}

finish();
