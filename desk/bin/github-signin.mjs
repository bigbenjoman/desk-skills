// Sign this machine in to GitHub once, for upload-images.mjs and Claude's Playwright MCP in every
// repo and worktree. Run it in a terminal on the machine with a screen, from anywhere:
//
//   node ~/.claude/desk/bin/github-signin.mjs
//   node ~/.claude/desk/bin/github-signin.mjs --help    prints this, and opens no browser
//
// It opens a visible Chromium at github.com/login on the browser profile (the machine one,
// ~/.cache/ms-playwright-mcp/desk-profile, unless config §2 "Signed-in browser profile" overrides
// it for this repo) and waits (up to 20 minutes) for the page to show a signed-in user, then saves
// GitHub's login cookies as a storage-state file, <profile>.github-session.json (owner-only), and
// closes the browser itself. Run it again when GitHub expires the session.
//
// Why the file: GitHub sets its login as session cookies, and Chromium drops session cookies on
// exit, so the profile alone reads as signed out on the uploader's next launch. Cookies added
// with addCookies are not persisted by the profile either. The MCP loads the same file into each
// session's isolated browser (install.sh registers it with --storage-state), so no session needs
// the profile, or its lock. The file is a live GitHub session until GitHub expires it: delete it
// to sign out.
//
// Exit codes: 0 signed in and saved (or --help) · 1 no sign-in within the wait · 2 an unknown argument ·
// 6 setup or config, or no X display to open the window on
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserProfile, DeskConfigError } from './desk-env.mjs';
import { findPlaywright, importPlaywright, githubCookies, saveSession } from './find-playwright.mjs';
import { displayLine, ensureDisplay, noDisplay } from './x-display.mjs';

// -h/--help prints the header above, its usage and exit codes; any other argument is refused. Either
// way no browser opens, so reading the usage never waits on a sign-in.
const args = process.argv.slice(2);
if (args.some((a) => a === '-h' || a === '--help')) {
  const head = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  console.log(head.slice(0, head.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
if (args.length) {
  console.error(`github-signin: unknown argument "${args[0]}" (try --help)`);
  process.exit(2);
}

let PROFILE;
try {
  PROFILE = browserProfile();
} catch (e) {
  if (!(e instanceof DeskConfigError)) throw e;
  console.error(e.message);
  process.exit(6);
}
if (!existsSync(PROFILE)) mkdirSync(PROFILE, { recursive: true });

const playwright = findPlaywright();
if (!playwright.entry) {
  console.error(`[signin] playwright not found (tried: ${playwright.tried.join(', ')}). Re-run desk-skills' ./install.sh ` +
    '(or /desk-update), which installs desk\'s own, or point DESK_PLAYWRIGHT at an installed playwright/index.mjs.');
  process.exit(6);
}
const noWindow = (d) => { console.error(`[signin] ${displayLine(d)}`); process.exit(6); };
const display = ensureDisplay();
// A DISPLAY with no socket file may still answer over TCP, as a Windows X server does.
if (!display.ok && !process.env.DISPLAY) noWindow(display);
const { chromium } = await importPlaywright(playwright);

let ctx;
try {
  ctx = await chromium.launchPersistentContext(PROFILE, { headless: false, viewport: null });
} catch (e) {
  if (!noDisplay(e)) throw e;
  noWindow(!display.ok ? display : { why: `nothing answers on ${process.env.DISPLAY ? `DISPLAY ${process.env.DISPLAY}` : 'this terminal'}`, fix: "start this computer's X server (on WSL, WSLg), then run the sign-in in a terminal on its own screen" });
}
const page = ctx.pages()[0] ?? await ctx.newPage();
await page.goto('https://github.com/login');
console.log(`[signin] sign in to GitHub in the window that opened (profile ${PROFILE}).`);

let user = '';
for (let i = 0; i < 600 && !user; i++) {
  await page.waitForTimeout(2000);
  user = await page.evaluate(() => document.querySelector('meta[name="user-login"]')?.content || '').catch(() => '');
}
if (!user) {
  console.error('[signin] no sign-in within 20 minutes; nothing saved.');
  await ctx.close();
  process.exit(1);
}

const cookies = await githubCookies(ctx);
const file = saveSession(PROFILE, user, cookies);
console.log(`[signin] signed in as ${user}; saved ${cookies.length} GitHub cookie(s) to ${file}. Closing the window.`);
console.log('[signin] Claude\'s browser loads it when it starts: restart any session whose browser is already open.');
await page.waitForTimeout(1500);
await ctx.close();
