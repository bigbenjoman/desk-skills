// suite: desk-app-check (the installed Desk app measured: layout shift per pane, open times, the service's memory, the app's figures)
// layer: L3
// budget: 120 DS-2028 (one build of desk/ui, then about 30 app loads in one browser)
// covers: desk/bin/desk-app-check.mjs desk/shell/app.mjs
// Builds desk/ui into a throwaway home and measures its page in desk's Chromium, answered from made-up data
// (approved-data.mjs), then runs the command itself where no Desk.app is, or one too old. The hidden copy's
// own rules (no focus, no icon, every change refused) are held in test_desk_shell.mjs. The browser part is
// skipped where desk's Playwright is not installed, unless DESK_REQUIRE_PLAYWRIGHT=1. No Desk.app is opened,
// and nothing touches your real ~/.claude, ~/.config/desk or state.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../desk/bin/desk-app-check.mjs';
import { findPlaywright, importPlaywright } from '../desk/bin/find-playwright.mjs';
import { MEASURE, MEASURE_SIZE } from '../desk/shell/app.mjs';
import { HANG } from './approved-data.mjs';
import { serveApp, throwaway } from './approved-run.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-app-check.mjs');
const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const quiet = () => [2, 10];
const run = async (argv, deps = {}) => {
  const lines = [];
  const code = await main(argv, { loads: quiet, now: () => NOW, out: (s) => lines.push(s), open: () => { throw new Error('the app was opened'); }, ...deps });
  return { code, lines, line: (start) => lines.find((l) => l.trim().startsWith(start))?.trim() ?? null };
};

// ---- the service's memory
const MB = 1024 * 1024;
const up = (rss, s) => ({ service: async () => ({ rss: rss * MB, up: s }) });
const hour = await run(['--memory'], up(312, 3 * 3600 + 12 * 60));
t('AC4 up over an hour, it prints the memory and how long it has been up', [hour.code, hour.line('service memory')], [0, 'service memory: 312 MB, within its 600 MB budget, up 3h 12m']);
t('AC4 and says when it is over its budget', (await run(['--memory'], up(700, 3600))).line('service memory'), 'service memory: 700 MB, over its 600 MB budget, up 1h 0m');
const early = await run(['--memory'], up(700, 12 * 60));
t('AC5 up for less, it says when to ask again, with no figure and no verdict', [early.code, early.line('service memory')],
  [0, 'service memory: not judged yet, the service has been up 12m. Ask again after 2026-12-28T12:48:00.000Z, once it has been up an hour']);
t('with no service running nothing is measured', await run(['--memory'], { service: async () => null }).then((r) => [r.code, r.line('service memory')]), [1, 'service memory: not measured (no Desk service is running)']);
t('each run ends with the load and the cores', hour.lines.at(-1), 'load average 2.0 on 10 cores');
t('a load above the cores says a missed time limit is no failure', (await run(['--memory'], { ...up(1, 9999), loads: () => [14.24, 10] })).lines.at(-1),
  'load average 14.2 on 10 cores, more than it has: a time limit missed now is no failure, so ask again once it is lower');
t('an argument it does not take is refused', await run(['--app']).then((r) => [r.code, r.lines]), [2, []]);

// ---- the command itself, against a home with no Desk.app, then one with an old one
const T = scratch('desk-app-check-');
const service = createServer((_req, res) => res.end());
await new Promise((r) => { service.listen(0, '127.0.0.1', r); });
const env = { ...process.env, HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_UI_TEST_PORT: String(service.address().port) };
mkdirSync(env.HOME, { recursive: true });
const cli = (...a) => new Promise((resolve) => {
  let out = '';
  const p = spawn(process.execPath, [BIN, ...a], { env, cwd: T });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('exit', (code) => resolve({ code, out }));
});
const none = await cli('--shift', '--memory');
t('with no Desk.app the layout shift is not measured, saying so', /^layout shift: not measured \(no Desk\.app at .*\/Applications\/Desk\.app; run install\.sh\)$/m.test(none.out), true);
t('AC5 and the real service\'s process is read, here one just started', [none.code, /^service memory: not judged yet, the service has been up \d+m\. Ask again after /m.test(none.out)], [0, true]);
const packed = join(env.HOME, 'Applications', 'Desk.app', 'Contents', 'Resources');
mkdirSync(packed, { recursive: true });
writeFileSync(join(packed, 'app.asar'), 'an app with no measuring');
const old = await cli('--figures');
t('AC7 a Desk.app that cannot be opened hidden is never opened', [old.code, /^figures: not measured \(the installed Desk\.app cannot be opened hidden: it is older than this command\. Run install\.sh\)$/m.test(old.out)], [1, true]);
writeFileSync(join(packed, 'app.asar'), `x${MEASURE}x`);
t('one that can be is known by the shell\'s own argument', /older than this command/.test((await cli('--figures')).out), false);
service.close();

// ---- the app's page, in the headless browser
const pw = findPlaywright();
if (!pw.entry) {
  const why = `no desk Playwright (tried ${pw.tried.join(', ')})`;
  if (process.env.DESK_REQUIRE_PLAYWRIGHT === '1') t('the page in a browser: DESK_REQUIRE_PLAYWRIGHT=1 needs desk Playwright', why, 'installed');
  else console.log(`SKIP the page in a browser: ${why}`);
} else {
  const { chromium } = await importPlaywright(pw);
  const browser = await chromium.launch();
  const app = throwaway();
  app.install();
  // Stands in for the hidden copy: the page in a window of the same size, with the shell's badge call kept.
  const open = (server, size = MEASURE_SIZE, plant = null) => async () => {
    const context = await browser.newContext({ viewport: size });
    const page = await context.newPage();
    await page.addInitScript(() => { window.desk = { badge: (n) => { window.badgeSaid = n; } }; });
    if (plant) await page.addInitScript(plant);
    await page.goto(server.origin);
    return { page, origin: server.origin, badge: async () => { const n = await page.evaluate(() => window.badgeSaid); return n ? String(n) : ''; }, close: () => context.close() };
  };
  const times = { load: 15_000, quiet: 400, draw: 15_000 };
  const PANES = ['Inbox', 'Repos', 'Workers', 'Conversations', 'Usage & costs', 'Models', 'Levers', 'Health', 'Decisions', 'Settings'];

  // Decisions pushed down once it has drawn, and Models' scores never answered.
  const push = () => {
    const look = setInterval(() => {
      const main = document.querySelector('[data-page-title]')?.textContent === 'Decisions' && !document.querySelector('[aria-busy="true"]') && document.querySelector('main');
      if (!main) return;
      clearInterval(look);
      setTimeout(() => { const d = document.createElement('div'); d.style.height = '200px'; main.prepend(d); }, 150);
    }, 20);
  };
  // Never finishes loading, whichever pane it is on.
  const stuck = () => { document.addEventListener('DOMContentLoaded', () => document.documentElement.setAttribute('aria-busy', 'true')); };
  // Each part has a server of its own, so they run side by side.
  const [hung, whole, broken] = await Promise.all([1, 2, 3].map(() => serveApp(app.dist)));
  hung.play({ models: HANG });
  whole.play();
  broken.play();
  broken.fail('/api/costs');
  const [shift, both, unread, small, never] = await Promise.all([
    run(['--shift'], { open: open(hung, MEASURE_SIZE, push), times: { ...times, load: 6000 } }),
    run(['--opens', '--figures'], { open: open(whole), times }),
    run(['--figures'], { open: open(broken), times }),
    run(['--shift'], { open: open(whole, { width: 1280, height: 800 }), times }),
    run(['--shift'], { open: open(whole, MEASURE_SIZE, stuck), times: { ...times, load: 1000 } }),
  ]);
  t('AC2 with no pane measured the command says so by its exit too', [never.code, never.lines.filter((l) => /cold not measured \(.*warm not measured \(/.test(l)).length], [1, PANES.length]);
  console.log([...shift.lines, ...both.lines].join('\n'));
  const scores = PANES.map((p) => shift.line(`${p} `)?.slice(p.length).trim() ?? null);
  t('AC1 every pane is opened cold and warm, each with its score', [shift.code, scores.filter((s, i) => PANES[i] !== 'Models' && !/^cold \d\.\d{3} · warm \d\.\d{3}$/.test(s ?? ''))], [0, []]);
  t('AC1 a pane pushed down after it drew scores above zero, both times', /^cold 0\.(?!000)\d+ · warm 0\.(?!000)\d+$/.test(scores[PANES.indexOf('Decisions')]), true);
  t('AC2 a pane that did not finish loading reads as not measured, never as zero', scores[PANES.indexOf('Models')], 'cold not measured (still reading /api/models after 6 s) · warm not measured (still reading /api/models after 6 s)');

  const TOOK = /median \d+ ms · 95th percentile \d+ ms · slowest \d+ ms$/;
  t('AC3 each of the three is timed over 20 opens, and all drew', [both.line('open times'), ...['Inbox detail', "Repos row's page", "Queue row's page"].map((n) => TOOK.test(both.line(n) ?? ''))],
    ['open times, 20 opens each, from the click to the page drawn', true, true, true]);
  t('AC3 with the computer\'s load', both.lines.at(-1), 'load average 2.0 on 10 cores');
  t('AC6 the 7-day totals, the sidebar\'s Inbox count and the Dock badge, as the page holds them', [both.line('Usage & costs, 7 days'), both.line("sidebar's Inbox count"), both.line('Dock badge')],
    ['Usage & costs, 7 days: Tokens 12.0M · Notional $27.60 · 11 rounds', "sidebar's Inbox count: 2", 'Dock badge: 2']);

  t('AC6 totals the page could not read are not measured', unread.line('Usage & costs, 7 days'), 'Usage & costs, 7 days: not measured (/api/costs did not answer)');
  t('a window of another size is not measured', [small.code, small.line('layout shift')], [1, 'layout shift: not measured (its window is 1280x800, not 1440x900)']);
  for (const s of [hung, whole, broken]) s.close();
  await browser.close();
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
