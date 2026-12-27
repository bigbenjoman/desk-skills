// suite: the 41 approved Dispatch boards in the built desk app (labels, names, keyboard focus, the comparison, an update)
// layer: L3
// budget: 220 DS-1891 (102 CPU s on an M5 Mac, about twice that allowed for a CI runner)
// covers-file: tests/desk_ui_app.covers
// Builds desk/ui with install.sh's own command into a throwaway home and draws it in desk's Chromium from made-up data
// (approved-data.mjs). The approved renders are private and never here: the comparison is held to stand-ins it is
// given, and tests/compare_approved_boards.mjs runs it against the real ones. Skipped where desk's Playwright is not
// installed, unless DESK_REQUIRE_PLAYWRIGHT=1. Nothing touches your real ~/.claude, ~/.config/desk, Desk.app or state.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPlaywright, importPlaywright } from '../desk/bin/find-playwright.mjs';
import { exchange } from '../desk/shell/app.mjs';
import { BOARDS, CASES, openCatalogue, OPENED, openReference, SIZES, THEMES, V4 as V4_VIEWS } from './approved-boards.mjs';
import { checkBoard, faultText, openBoard, serveApp, shoot, throwaway } from './approved-run.mjs';
import { compareAll, lineOf, outcome, plan } from './compare_approved_boards.mjs';
import { freePort } from './local-http.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = scratch('approved-boards-');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const refusal = (fn) => { try { fn(); return 'accepted'; } catch (e) { return e.code === 'reference' ? e.message : `threw ${e.stack}`; } };

// ---- the cases, and a reference that is not the approved one ---------------------------------------------
t('AC1 41 boards at 3 sizes in 2 themes are 246 cases, each its own', [BOARDS.length, SIZES.map((s) => s.width), THEMES, CASES.length, new Set(CASES.map((c) => Object.values(c).join('-'))).size], [41, [1440, 1280, 900], ['light', 'dark'], 246, 246]);

const V3 = join(T, 'v3');
mkdirSync(join(V3, 'renders-v3'), { recursive: true });
const names = CASES.map((c) => `${c.board}-${c.width}-${c.theme}`);
for (const n of names) writeFileSync(join(V3, 'renders-v3', `${n}.png`), `render of ${n}`);
const SUMS = `${names.map((n) => `${sha(`render of ${n}`)}  renders-v3/${n}.png`).join('\n')}\n`;
writeFileSync(join(V3, 'SHA256SUMS'), SUMS);
const manifest = sha(SUMS);
const renders = openReference(V3, { manifest });
t('AC1 each case has its own render', names.every((n) => readFileSync(renders.get(n), 'utf8') === `render of ${n}`), true);
t('a folder with no manifest is refused', refusal(() => openReference(T)), `no approved reference in ${T}: it has no SHA256SUMS`);
t('a manifest that is not the approved one is refused', refusal(() => openReference(V3)), `its SHA256SUMS is not the approved one (its hash is ${manifest})`);
writeFileSync(join(V3, 'renders-v3', 'workers-900-dark.png'), 'drawn again');
t('a render that was changed is refused by name', refusal(() => openReference(V3, { manifest })), 'workers-900-dark.png is not the approved render');

// A PNG as far as its size: all that is read of one before it is compared.
const header = (width) => { const b = Buffer.alloc(24); b.writeUInt32BE(0x89504e47, 0); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(width, 16); b.writeUInt32BE(800, 20); return b; };
const V4 = join(T, 'v4', 'renders');
mkdirSync(V4, { recursive: true });
for (const view of ['ranked', 'efforts', 'local']) for (const w of [1280, 900]) for (const theme of THEMES) writeFileSync(join(V4, `${view}-${w}-${theme}.png`), header(w));
for (const state of ['stale', 'loading']) writeFileSync(join(V4, `${state}-1280-light.png`), header(1280));
t('a catalogue-v4 short of a render is refused, naming it', refusal(() => openCatalogue(join(T, 'v4'))), 'catalogue-v4 has one render of each view, but found no-scores: 0');
writeFileSync(join(V4, 'NoScores.png'), header(2560));
const v4Sums = () => sha(readdirSync(V4).sort().map((f) => `${sha(readFileSync(join(V4, f)))}  ${f}\n`).join(''));
const pinned = v4Sums();
t('catalogue-v4 renders that are not the approved ones are refused', refusal(() => openCatalogue(join(T, 'v4'))), `catalogue-v4's renders are not the approved ones (their hash is ${pinned})`);
const whole = plan(renders, openCatalogue(join(T, 'v4'), { manifest: pinned }));
writeFileSync(join(V4, 'local-900-dark.png'), Buffer.concat([header(900), Buffer.from('drawn again')]));
t('one changed since it was approved is refused', refusal(() => openCatalogue(join(T, 'v4'), { manifest: pinned })), `catalogue-v4's renders are not the approved ones (their hash is ${v4Sums()})`);
const of = (list, board) => list.filter((c) => c.board === board);
t('AC1 the catalogue is held to catalogue-v4 at the sizes it has, and never to its approved-v3 board', of(whole, 'catalogue').map((c) => [c.width, c.theme, c.reference?.replace(V4, 'v4') ?? c.none]),
  [[1280, 'dark', 'v4/ranked-1280-dark.png'], [1280, 'light', 'v4/ranked-1280-light.png'], [900, 'dark', 'v4/ranked-900-dark.png'], [900, 'light', 'v4/ranked-900-light.png'], ...THEMES.map((theme) => [1440, theme, 'catalogue-v4 has no render at 1440'])]);
t('AC1 its other views and states stand beside it, and the 240 other cases are untouched', [whole.length, ['efforts', 'local', 'out-of-date', 'loading', 'no-scores'].map((v) => of(whole, `catalogue-${v}`).length), whole.filter((c) => c.held).length], [257, [4, 4, 1, 1, 1], 0]);
t('AC1 with no catalogue-v4 its cases are held, not passed', plan(renders).filter((c) => c.held).map(lineOf), [[1280, 'light'], [1280, 'dark'], [900, 'light'], [900, 'dark']].map(([w, theme]) => `catalogue · ${w} · ${theme}: held, no catalogue-v4 reference was given`));
const run = (list) => list.map((c) => (c.held || c.none ? c : { ...c, share: 0 }));
t('a run with every reference is verified', outcome(run(whole)), { held: 0, compared: 255, verified: true, status: 0 });
t('rolled back to before catalogue-v4, the same run is held and not verified', outcome(run(plan(renders))), { held: 4, compared: 240, verified: false, status: 3 });
t('one board alone never verifies them all', outcome(run(of(whole, 'repos')), true), { held: 0, compared: 6, verified: false, status: 0 });

const cli = (...a) => spawnSync(process.execPath, [join(ROOT, 'tests', 'compare_approved_boards.mjs'), ...a], { encoding: 'utf8' });
t('the command with no reference is a usage error', cli().status, 2);
const OUT = join(T, 'out');
mkdirSync(OUT);
writeFileSync(join(OUT, 'report.json'), '{"verified":true}');
const refused = cli(V3, '--out', OUT);
t('a refused run compares nothing, and takes an earlier report away with it', [refused.status, /^refused: .*Nothing was compared\.$/m.test(refused.stderr), refused.stdout, existsSync(join(OUT, 'report.json'))], [2, true, '', false]);

// ---- in a real browser -----------------------------------------------------------------------------------
const pw = findPlaywright();
if (!pw.entry) {
  const why = `no desk Playwright (tried ${pw.tried.join(', ')})`;
  if (process.env.DESK_REQUIRE_PLAYWRIGHT === '1') t('the boards in a browser: DESK_REQUIRE_PLAYWRIGHT=1 needs desk Playwright', why, 'installed');
  else console.log(`SKIP the boards in a browser: ${why}`);
} else {
  const { chromium } = await importPlaywright(pw);
  const browser = await chromium.launch();
  const app = throwaway();
  app.install();
  const server = await serveApp(app.dist);
  const byId = (id) => BOARDS.find((b) => b.id === id);

  // ---- AC1: a difference is measured where it is
  const shots = join(T, 'shots');
  mkdirSync(shots);
  const repos = await openBoard(browser, server, byId('repos'));
  await repos.set({ width: 900, height: 800, theme: 'dark' });
  writeFileSync(join(shots, 'same.png'), await shoot(repos.page));
  await repos.page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;left:100px;top:200px;width:40px;height:30px;background:#f0f;z-index:99'; document.body.append(d); });
  writeFileSync(join(shots, 'moved.png'), await shoot(repos.page));
  await repos.close();
  const at = (theme, file) => ({ board: 'repos', width: 900, theme, reference: join(shots, file) });
  const lines = (await compareAll([at('dark', 'same.png'), at('dark', 'moved.png'), { board: 'repos', width: 900, theme: 'light', held: 'no reference' }], { browser, dist: app.dist, out: shots })).map(lineOf);
  t('AC1 a case says how much of its render differs and where, and nothing when it does not', lines, ['repos · 900 · light: held, no reference', 'repos · 900 · dark: no difference', 'repos · 900 · dark: 0.2% differs within 40x30 at 100,200']);
  t('AC1 each pair is kept under the names stitch-boards.mjs reads', ['canvas', 'after'].every((r) => existsSync(join(shots, `${r}-repos-900-dark.png`))), true);

  // ---- AC2: every board, at every size, in both themes, and the catalogue-v4 views and opened decisions that are no
  // board of the 41
  const views = [...V4_VIEWS.filter((v) => v.board).map((v) => ({ id: `catalogue-${v.id}`, ...v.board })), OPENED];
  for (const board of [...BOARDS, ...views]) {
    let found;
    try { found = (await checkBoard(browser, server, board)).map(faultText); } catch (e) { found = [`could not be drawn: ${e.message}`]; }
    t(`AC2 ${board.id}: no label is cut off, no control is without a name and Tab loses no one`, found, []);
  }
  // Each kind of fault, put on one board and shown in one of its states only: the report names that board and state.
  const only = { sizes: [SIZES[2]], themes: ['dark'] };
  const planted = async (id, plant, more = only) => (await checkBoard(browser, server, byId(id), { ...more, plant })).map(faultText);
  const css = (text) => (page) => page.evaluate((rule) => { const s = new CSSStyleSheet(); s.replaceSync(rule); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }, text);
  t('AC2 a label cut off in one size and theme is named with its board and that state',
    await planted('repos', css('@media (max-width: 1000px) { :root[data-theme="dark"] [data-callout-ready] button { width: 30px; overflow: hidden; white-space: nowrap; } }'), {}), ['repos · 900 · dark: clipped label: <button> "Inspect holds →"']);
  t('AC2 a control with no name is named by what it is and where', await planted('health', (page) => page.evaluate(() => { const b = document.createElement('button'); b.dataset.planted = ''; document.querySelector('main').append(b); b.style.cssText = 'width:20px;height:20px'; })),
    ['health · 900 · dark: no accessible name: button <button data-planted> in Health']);
  t('AC2 so are a disclosure and a meter with none', (await planted('health', (page) => page.evaluate(() => { document.querySelector('main').insertAdjacentHTML('beforeend', '<details><summary data-planted></summary></details><div data-planted role="meter" aria-valuenow="1" style="width:20px;height:20px"></div>'); }))).sort(),
    ['health · 900 · dark: no accessible name: DisclosureTriangle <summary data-planted> in Health', 'health · 900 · dark: no accessible name: meter <div data-planted> in Health']);
  t('AC2 focus with nothing to show for it is lost', await planted('missing', css('[data-place="refresh"] { outline: none !important; box-shadow: none !important; }')), ['missing · 900 · dark: lost focus: <button data-place> "Refresh" in header shows no focus']);
  t('AC2 focus dropped on the way is lost there', await planted('missing', (page) => page.evaluate(() => { const b = document.querySelector('[data-place="refresh"]'); b.addEventListener('focus', () => b.blur()); })),
    ['missing · 900 · dark: lost focus: <button data-place> "Refresh" in header is never reached']);
  t('AC2 focus that only one theme does not show is lost in that theme', await planted('missing', css(':root[data-theme="dark"] [data-place="refresh"] { outline: none !important; box-shadow: none !important; }'), { sizes: [SIZES[2]] }),
    ['missing · 900 · dark: lost focus: <button data-place> "Refresh" in header shows no focus']);
  // A board that breaks only once it is laid out for a narrower window: gone blank, then with an error.
  const broken = (error) => planted('repos', (page) => page.evaluate((why) => { addEventListener('resize', () => { if (innerWidth > 1000) return; if (why) throw new Error(why); document.body.replaceChildren(); }); }, error), { themes: ['dark'] }).then(() => 'passed', (e) => e.message);
  t('AC2 a board that goes blank at one size is named with that size', await broken(null), 'repos · 900 · dark: “14 ready across 2 queues” is not on the screen');
  t('AC2 so is one that throws there', await broken('no room'), 'repos · 900 · dark: no room');

  // ---- AC3: the package, opened, then updated under an open window
  await smoke(browser, app);
  server.close();
  await browser.close();
}

// The package as install.sh leaves it, in the real desk-ui server on a throwaway home, signed in to as Desk.app signs
// in. An update is a change to its source, installed again by the same command while the window is open.
async function smoke(browser, app) {
  const TOKEN = `tok${'a1'.repeat(30)}`, port = await freePort(), origin = `http://127.0.0.1:${port}`;
  const env = { ...app.env, DESK_UI_TEST_PORT: String(port) };
  writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
  // What the server takes for an installed desk: its command and its scripts. Neither is run.
  for (const f of [join(env.HOME, '.local', 'bin', 'desk-env'), join(env.DESK_HOME, 'bin', 'desk-env.mjs')]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ''); }
  mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__alpha'), { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', 'acme__alpha', 'config.md'), '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
  mkdirSync(join(env.DESK_HOME, 'repos', 'acme__alpha'), { recursive: true });
  writeFileSync(join(env.DESK_HOME, 'repos', 'acme__alpha', 'queue.json'), JSON.stringify({ version: 1, batch: 'one', concurrency: 2, tickets: { 'AL-1': { key: 'AL-1', state: 'parked', park: { question: 'which copy?' } } } }));
  writeFileSync(join(env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: 'c0ffee1234567890', dirty: false, at: new Date().toISOString() }));
  let logged = '';
  const srv = spawn(process.execPath, [join(ROOT, 'desk', 'bin', 'desk-ui.mjs'), 'serve'], { env, cwd: app.T });
  srv.stdout.on('data', (d) => { logged += d; });
  srv.stderr.on('data', (d) => { logged += d; });
  process.on('exit', () => srv.kill());
  for (let i = 0; i < 300 && !logged.includes('listening'); i++) await new Promise((r) => { setTimeout(r, 50); });
  const { cookie, loadToken } = await exchange(origin, TOKEN);
  const context = await browser.newContext({ viewport: SIZES[1], extraHTTPHeaders: { 'X-Desk-Load': loadToken, Origin: origin } });
  await context.addCookies([{ name: 'desk_ui', value: cookie.value, url: origin }]);
  const page = await context.newPage();
  const bad = [], got = new Set();
  page.on('response', (r) => { const { pathname } = new URL(r.url()); if (pathname.startsWith('/api/')) return; if (r.status() === 200) got.add(pathname); else bad.push(`${r.status()} ${pathname}`); });
  page.on('pageerror', (e) => bad.push(e.message));
  const nav = page.getByRole('navigation', { name: 'Desk', exact: true });
  const title = () => page.locator('[data-page-title]').textContent();
  // Opens every screen the sidebar lists, and gives what each says it is.
  const tour = async () => {
    const out = [];
    for (const id of await nav.locator('button[data-nav]').evaluateAll((all) => all.map((b) => b.dataset.nav))) { await nav.locator(`button[data-nav="${id}"]`).click(); out.push(await title()); }
    return out;
  };
  const assets = () => readdirSync(join(app.dist, 'assets')).filter((f) => /\.(js|css)$/.test(f)).sort();
  const loaded = () => [...got].filter((p) => /^\/assets\/.*\.(js|css)$/.test(p)).map((p) => p.slice('/assets/'.length));
  try {
    await page.goto(origin);
    await nav.waitFor();
    const SCREENS = ['Inbox', 'Repos', 'Workers', 'Conversations', 'Usage & costs', 'Models', 'Levers', 'Health', 'Decisions', 'Settings'];
    t('AC3 a clean package opens, and every screen in its sidebar does', await tour(), SCREENS);
    const first = assets();
    t('AC3 its script, styles and fonts load from the package', [loaded().length > 0 && loaded().every((f) => first.includes(f)), ['.js', '.css', '.woff2'].every((x) => [...got].some((p) => p.endsWith(x))), bad], [true, true, []]);

    // The update fixture: one label changed in the source, so its script is a new file under a new name.
    const at = join(app.src, 'src', 'routes.js');
    const before = readFileSync(at, 'utf8');
    writeFileSync(at, before.replace("label: 'Health'", "label: 'Health checks'"));
    await nav.locator('button[data-nav="levers"]').click();
    t('AC3 an update is installed by the same command', /desk app: rebuilt/.test(app.install()), true);
    t('AC3 its script replaces the one the window has', first.some((f) => !assets().includes(f)), true);
    await page.locator('[data-banner="app-updated"]').waitFor({ timeout: 60_000 });
    t('AC3 the open window still opens every screen until it reloads', [await tour(), bad], [SCREENS, []]);
    await nav.locator('button[data-nav="levers"]').click();
    got.clear();
    await page.getByRole('button', { name: /^Reload/ }).click();
    await nav.getByText('Health checks').waitFor();
    t('AC3 reloaded, it is on the screen it was on, with the new files', [await title(), loaded().length > 0 && loaded().every((f) => assets().includes(f))], ['Levers', true]);
    t('AC3 and every screen opens in the new version', [await tour(), bad], [SCREENS.map((s) => (s === 'Health' ? 'Health checks' : s)), []]);

    // Rolled back: the source as it was, installed the same way under the same window.
    writeFileSync(at, before);
    app.install();
    await page.locator('[data-banner="app-updated"]').waitFor({ timeout: 60_000 });
    await page.getByRole('button', { name: /^Reload/ }).click();
    await nav.getByText('Health', { exact: true }).waitFor();
    t('AC3 rolled back, it has the first version’s files and opens every screen again', [assets(), await tour(), bad], [first, SCREENS, []]);
    t('AC3 no Desk.app or launchd job was installed for it', ['Applications', join('Library', 'LaunchAgents')].filter((d) => existsSync(join(app.env.HOME, d))), []);
  } catch (e) {
    t('AC3 the smoke test ran to its end', `${e.message}\n${bad.join('\n')}\n${logged.slice(-1000)}`, 'ran');
  } finally { await context.close(); srv.kill(); }
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
