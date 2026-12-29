// suite: Desk.app's main process (sign-in, re-sign-in, the unreachable card, one copy only, the menu-bar popover, ⌃⌥D, the Dock badge, open at login)
// layer: L2
// covers: desk/shell/** desk/shell/app.mjs desk/shell/main.mjs desk/shell/preload.cjs desk/shell/status.html desk/shell/status.js desk/shell/package.json desk/bin/desk-ui.mjs
// desk/shell/app.mjs driven with a stubbed Electron (BrowserWindow, session, ipcMain, app) against the
// real desk-ui server on a throwaway HOME and a test-only port. Nothing touches your real ~/.claude,
// ~/.config/desk, state, or a server on 4823.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';
import { homedir } from 'node:os';
import { createShell, deepLinkRoute, deskPaths, exchange, externalUrl, jiraSites, parseCookie, run, tokenFile, PARTITION } from '../desk/shell/app.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-ui.mjs');
const SHELL = join(ROOT, 'desk', 'shell');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// All raster sizes are checked in, including the 1x and 2x native templates.
const brand = (name) => readFileSync(join(SHELL, 'brand', name));
const pngSize = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
for (const size of [16, 18, 24, 32, 36, 64, 128, 256, 512, 1024]) {
  t(`DS-1878 Dispatch PNG at ${size}px`, pngSize(brand(`dispatch-${size}.png`)), [size, size]);
}
for (const [name, size] of [['template-16', 16], ['DeskTemplate', 18], ['template-32', 32], ['DeskTemplate@2x', 36]]) {
  t(`DS-1878 ${name} PNG`, pngSize(brand(`${name}.png`)), [size, size]);
}
const icns = brand('Desk.icns');
t('DS-1878 the Dock asset is an ICNS file', [icns.toString('ascii', 0, 4), icns.readUInt32BE(4)], ['icns', icns.length]);
const iconSizes = {};
for (let offset = 8; offset < icns.length; ) {
  const length = icns.readUInt32BE(offset + 4);
  if (length < 32 || offset + length > icns.length) throw new Error('Invalid ICNS chunk');
  iconSizes[icns.toString('ascii', offset, offset + 4)] = pngSize(icns.subarray(offset + 8, offset + length))[0];
  offset += length;
}
t('DS-1878 the Dock ICNS has the standard 1x and 2x icon sizes', iconSizes,
  { icp4: 16, ic11: 32, icp5: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 });

const T = scratch('desk-shell-');
const PORT = await freePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TOKEN = `tok${'c3'.repeat(30)}`;
const WRONG = `wrong${'d4'.repeat(29)}`;
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_UI_TEST_PORT: String(PORT), PATH: process.env.PATH };
mkdirSync(env.HOME, { recursive: true });
mkdirSync(env.DESK_HOME, { recursive: true });
mkdirSync(env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
writeFileSync(join(env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

let srv = null;
async function startServer() {
  let out = '';
  srv = spawn('node', [BIN, 'serve'], { env, cwd: T });
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 300 && !out.includes('listening'); i++) await sleep(50);
  return out.includes('listening');
}
async function stopServer() {
  if (!srv) return;
  const done = new Promise((r) => srv.once('exit', r));
  srv.kill(); await done; srv = null;
}
process.on('exit', () => srv?.kill());

// A GET to the server; status 0 when nothing answers.
const call = (path, headers = {}) => callPort(PORT, 'GET', path, { headers }).catch(() => ({ status: 0 }));

// ---- a stubbed Electron ------------------------------------------------------------------------
let fakes = 0;
// `draws`: each load draws itself a moment later, a card by ready-to-show and the server's page by its own call.
function fakeElectron({ lock = true, atLogin = false, taken = false, draws = true } = {}) {
  const ipc = {}, appEvents = {}, windows = [], cookies = [], opened = [], notes = [], badges = [], natives = [], trays = [], shortcuts = {}, loginItems = [];
  const own = []; // what the app sets for itself before it is ready: its data folder, its place in the Dock
  let asking = null, completed = null, sending = null, ready = null, quit = 0, permRequest = null, permCheck = null;
  const userData = join(T, `userdata-${++fakes}`); // the app's own folder: each fake Electron its own
  class BrowserWindow {
    constructor(opts) {
      this.opts = opts; this.loads = []; this.events = {}; this.sent = []; this.minimized = false; this.focused = 0; this.visible = opts.show !== false; this.hides = 0;
      this.webContents = { id: 40 + windows.length, on: (ev, fn) => { this.events[ev] = fn; }, once: (ev, fn) => { this.events[ev] = fn; },
        setWindowOpenHandler: (fn) => { this.openHandler = fn; }, send: (ch, ...a) => { this.sent.push([ch, ...a]); } };
      windows.push(this);
    }
    loadURL(u) { this.loads.push(u); if (draws) setTimeout(() => ipc['desk:first-frame'](from(this)), 0); }
    loadFile(p, { query } = {}) { this.loads.push(`card:${query.state}`); this.page = p; this.query = query; if (draws) setTimeout(() => this.events['ready-to-show']?.(), 0); }
    isMinimized() { return this.minimized; }
    isVisible() { return this.visible; }
    restore() { this.minimized = false; }
    show() { this.visible = true; }
    hide() { this.visible = false; this.hides += 1; }
    focus() { this.focused += 1; }
    center() { this.position = 'center'; }
    setPosition(x, y) { this.position = [x, y]; }
    on(ev, fn) { this.events[ev] = fn; }
  }
  class Tray {
    constructor(image) { this.image = image; this.events = {}; trays.push(this); }
    setTitle(s) { this.title = s; }
    setToolTip(s) { this.tip = s; }
    getBounds() { return { x: 1000, y: 0, width: 24, height: 24 }; }
    on(ev, fn) { this.events[ev] = fn; }
  }
  const ses = {
    partition: null, cookies: { set: async (c) => { cookies.push(c); } },
    webRequest: { onBeforeRequest: (filter, fn) => { asking = { filter, fn }; }, onCompleted: (filter, fn) => { completed = { filter, fn }; }, onBeforeSendHeaders: (filter, fn) => { sending = { filter, fn }; } },
    setPermissionRequestHandler: (fn) => { permRequest = fn; }, setPermissionCheckHandler: (fn) => { permCheck = fn; },
  };
  class Notification {
    static isSupported() { return true; }
    constructor(o) { this.o = o; this.events = {}; natives.push(this); }
    on(ev, fn) { this.events[ev] = fn; }
    show() { notes.push(this.o); }
  }
  const electron = {
    BrowserWindow, Notification, Tray,
    nativeImage: { createFromPath: (path) => ({ path, template: false, setTemplateImage(value) { this.template = value; } }) },
    globalShortcut: { register: (k, fn) => { if (taken) return false; shortcuts[k] = fn; return true; }, unregisterAll: () => { for (const k of Object.keys(shortcuts)) delete shortcuts[k]; } },
    shell: { openExternal: async (u) => { opened.push(u); } },
    session: { fromPartition: (p) => { ses.partition = p; return ses; } },
    ipcMain: { handle: (name, fn) => { ipc[name] = fn; } },
    app: {
      requestSingleInstanceLock: () => { own.push('lock'); return lock; },
      setPath: (name, dir) => { own.push([name, dir]); }, setActivationPolicy: (p) => { own.push(p); },
      isPackaged: true, schemes: [],
      setAsDefaultProtocolClient(s) { this.schemes.push(s); return true; },
      quit: () => { quit += 1; },
      // Every listener runs, as Electron's do: the notifier and the hotkey both listen for will-quit.
      on: (ev, fn) => { const prev = appEvents[ev]; appEvents[ev] = prev ? (...a) => { prev(...a); return fn(...a); } : fn; },
      whenReady: () => new Promise((r) => { ready = r; }),
      dock: { setBadge: (s) => { badges.push(s); } },
      setLoginItemSettings: (s) => { loginItems.push(s); },
      getLoginItemSettings: () => ({ wasOpenedAtLogin: atLogin }),
      getPath: () => userData,
      a11y: [],
      setAccessibilitySupportEnabled(on) { this.a11y.push(on); },
    },
  };
  return { electron, own, asking: () => asking, ipc, appEvents, windows, cookies, ses, opened, notes, badges, natives, trays, shortcuts, loginItems, completed: () => completed, sending: () => sending,
    permRequest: () => permRequest, permCheck: () => permCheck, ready: () => ready?.(), quits: () => quit };
}
// What the preload's call looks like to the main process: from this window, on this frame's URL.
const from = (w, url = `${ORIGIN}/`) => ({ sender: w.webContents, senderFrame: { url } });
// The headers the window's request to the server goes out with, after the session's listener.
function sentHeaders(f, w, { url = `${ORIGIN}/api/snapshot`, frame = `${ORIGIN}/`, headers = {} } = {}) {
  let out = null;
  f.sending().fn({ url, webContentsId: w.webContents.id, frame: frame === null ? null : { url: frame }, requestHeaders: headers }, (r) => { out = r.requestHeaders; });
  return out;
}

// What the window does when it loads a server URL: the request with the cookie its store holds, then
// the response handed to the session's webRequest listener, as Chromium does.
async function windowLoads(f, path = '/') {
  const c = f.cookies.at(-1);
  const r = await call(path, sentHeaders(f, f.windows.at(-1), { url: `${ORIGIN}${path}`, headers: c ? { Cookie: `${c.name}=${c.value}` } : {} }));
  f.completed()?.fn({ url: `${ORIGIN}${path}`, statusCode: r.status, resourceType: 'mainFrame', responseHeaders: { 'X-Desk-Boot': [r.headers?.['x-desk-boot']] } });
  return r;
}
// The shell's last sign-in to the server: a slow runner can take longer than the sleep to answer it, so
// settling waits for it too, then for the window load that follows.
let signing = Promise.resolve();
const settle = async () => { await sleep(150); await signing.catch(() => {}); await sleep(20); };
// A sign-in is a round trip to the server, which a loaded CI runner can hold past settle(): wait for
// what it ends in, up to a bound, then settle. Never true leaves the check that follows to fail.
const until = async (done, ms = 5000) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(25); await settle(); };

t('the desk-ui server starts on the test port', await startServer(), true);

// ---- helpers ----------------------------------------------------------------------------------
t('parseCookie reads desk_ui and its Max-Age', parseCookie('desk_ui=abc; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400'), { value: 'abc', maxAge: 86400 });
t('parseCookie ignores another cookie', parseCookie('other=1; Path=/'), null);
const refusedX = await exchange(ORIGIN, WRONG);
t('exchange with the wrong token: 401, no cookie, and the server run that refused it', [refusedX.status, refusedX.cookie, refusedX.loadToken, /^[0-9a-f]{16}$/.test(refusedX.boot)], [401, null, null, true]);

// Finder and the Dock start Desk.app with none of install.sh's environment: the paths written into the
// bundle win, with a leading ~ read as the home directory.
const pathsFile = join(T, 'desk-paths.json');
writeFileSync(pathsFile, JSON.stringify({ configRoot: '~/custom/desk', deskHome: join(T, 'deskhome') }));
const baked = deskPaths(pathsFile, { DESK_CONFIG_ROOT: '/elsewhere' });
t('the bundle\'s paths win over the environment', [baked.configRoot, baked.deskHome, tokenFile(baked)], [join(homedir(), 'custom', 'desk'), join(T, 'deskhome'), join(homedir(), 'custom', 'desk', 'ui-token')]);
t('with none written, the environment, then the defaults', [deskPaths(join(T, 'none.json'), { DESK_CONFIG_ROOT: '/cfg' }).configRoot, deskPaths(null, {}).configRoot],
  ['/cfg', join(homedir(), '.config', 'desk')]);

// ---- AC1: the window opens on the server, signed in --------------------------------------------
let shellToken = TOKEN;
let exchanges = 0;
const timers = [];
let notListening = 0; // the next sign-ins that find nothing listening yet, as a job that has just started
let signedAs = null; // what the last sign-in said of itself
const signIn = (o, tok, as) => { exchanges += 1; signedAs = as; if (notListening > 0) { notListening -= 1; return Promise.resolve({ status: 0 }); } return (signing = exchange(o, tok, as)); };
const opts = (more = {}) => ({ origin: ORIGIN, preload: join(SHELL, 'preload.cjs'), page: join(SHELL, 'status.html'), token: () => shellToken, signIn,
  install: () => '~/src/desk-skills', watch: (fn) => { watchers.push(fn); }, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {},
  jira: async () => ['acme.atlassian.net'], kick: async () => { kicks += 1; }, ...more });
const watchers = [];
let kicks = 0;
const f = fakeElectron();
const shell = createShell(f.electron, opts());
const win = shell.open();
await settle();
const prefs = win.opts.webPreferences;
t('the window is sandboxed, isolated and has no Node', [prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration, prefs.partition], [true, true, false, PARTITION]);
t('the page draws the title bar, with the traffic lights inset in it', win.opts.titleBarStyle, 'hiddenInset');
t('the session cookie goes into the window\'s own store, HttpOnly and SameSite=Strict',
  [f.ses.partition, f.cookies.length, f.cookies[0]?.name, f.cookies[0]?.httpOnly, f.cookies[0]?.sameSite, f.cookies[0]?.url], [PARTITION, 1, 'desk_ui', true, 'strict', ORIGIN]);
t('the window loads the server, not a card', [win.loads, shell.view], [[`${ORIGIN}/`], 'app']);
const page = await windowLoads(f);
t('the window\'s request to the server is signed in', page.status, 200);

// The per-load token goes on the window's own requests to the server, from the server's page only.
const sent = sentHeaders(f, win, { headers: { 'x-desk-load': 'from-the-page' } });
const load = sent['X-Desk-Load'];
const meta = await call('/api/meta', { Cookie: `desk_ui=${f.cookies[0].value}`, 'X-Desk-Load': load ?? '' });
t('the load token is added to the window\'s requests and works on /api, over any the page set', [typeof load, load?.length, meta.status, 'x-desk-load' in sent], ['string', 64, 200, false]);
t('the load token is not added for another frame, another window, or a request the page could not make',
  [sentHeaders(f, win, { frame: 'https://example.com/' })['X-Desk-Load'], sentHeaders(f, win, { frame: 'file:///x/status.html' })['X-Desk-Load'],
    sentHeaders(f, { webContents: { id: 999 } })['X-Desk-Load']], [undefined, undefined, undefined]);
t('the load token is only for the server', f.sending().filter.urls, [`${ORIGIN}/*`]);
// The change stream wants the app's Origin, which a same-origin GET does not carry: the window's own
// stream request gets it, over any the page set, and no other request or frame does.
const streamSent = sentHeaders(f, win, { url: `${ORIGIN}/api/events`, headers: { origin: 'null' } });
const opened = await new Promise((resolve) => {
  const req = request({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: { Host: `127.0.0.1:${PORT}`, Cookie: `desk_ui=${f.cookies[0].value}`, ...streamSent } },
    (res) => { resolve(res.statusCode); req.destroy(); });
  req.on('error', () => resolve(null));
  req.end(); // a request is only sent once ended: without this the server drops the idle socket
});
t('the window\'s stream request carries the app\'s Origin and opens', [streamSent.Origin, 'origin' in streamSent, opened], [ORIGIN, false, 200]);
t('no other request, nor another frame\'s stream, gets an Origin added',
  [sentHeaders(f, win).Origin, sentHeaders(f, win, { url: `${ORIGIN}/api/events`, frame: 'https://example.com/' }).Origin], [undefined, undefined]);
t('the token never reaches a window load', win.loads.some((u) => u.includes(TOKEN)), false);

// ---- AC2: the sign-in is Desk's alone -----------------------------------------------------------
t('a browser or curl, with no cookie, is refused the snapshot', (await call('/api/snapshot')).status, 401);
t('the cookie alone, without the per-load token, is refused', (await call('/api/snapshot', { Cookie: `desk_ui=${f.cookies[0].value}` })).status, 401);
t('the window\'s cookie and load token get the snapshot', (await call('/api/snapshot', { Cookie: `desk_ui=${f.cookies[0].value}`, 'X-Desk-Load': load })).status, 200);

// ---- AC3: a refusal signs in again once ---------------------------------------------------------
await stopServer();
t('the server restarts', await startServer(), true);
exchanges = 0;
const before = win.loads.length;
const old = await windowLoads(f); // the restarted server has no sessions: the old cookie is refused
await until(() => win.loads.length > before);
t('the old session is refused after the restart', old.status, 401);
t('the refusal signs in again once and reloads the server page, with no card',
  [exchanges, f.cookies.length, win.loads.slice(before), shell.view], [1, 2, [`${ORIGIN}/`], 'app']);
t('the new session works', (await windowLoads(f)).status, 200);

// Refused again: the token file now holds a token the server does not know.
shellToken = WRONG;
exchanges = 0;
f.completed().fn({ url: `${ORIGIN}/api/snapshot`, statusCode: 401 });
await until(() => shell.view === 'signed-out');
t('a sign-in the server refuses shows the not-signed-in card, once', [exchanges, win.loads.at(-1), shell.view, win.query?.checkout], [1, 'card:signed-out', 'signed-out', '~/src/desk-skills']);
const cards = win.loads.length; // the refused token is not tried, but the server is probed: the card loads again
watchers.forEach((w) => w());
await until(() => win.loads.length > cards);
t('the same refused token is not tried again', exchanges, 1);
shellToken = TOKEN; // install.sh wrote the token again
watchers.forEach((w) => w());
await until(() => shell.view === 'app');
t('a changed token file signs in again', [exchanges, win.loads.at(-1), shell.view], [2, `${ORIGIN}/`, 'app']);

// A refusal straight after signing in, before anything succeeded, does not loop.
exchanges = 0;
// The server refuses the new session (here, a load token it did not issue).
const refusedFresh = await call('/api/snapshot', { Cookie: `desk_ui=${f.cookies.at(-1).value}`, 'X-Desk-Load': 'f'.repeat(64) });
f.completed().fn({ url: `${ORIGIN}/api/snapshot`, statusCode: refusedFresh.status, responseHeaders: { 'X-Desk-Boot': [refusedFresh.headers?.['x-desk-boot']] } });
await settle();
t('a refusal straight after signing in shows the card rather than signing in again', [refusedFresh.status, exchanges, shell.view], [401, 0, 'signed-out']);
// Unless the server restarted between the sign-in and the refusal: that is a new server, so sign in again.
await stopServer();
await startServer();
await timers.at(-1).fn(); // the card sees a new run of the server: one more sign-in, which it accepts
await settle();
t('the card signs in to a restarted server', shell.view, 'app');
await stopServer();
await startServer();
exchanges = 0;
const reloads = win.loads.length;
await windowLoads(f);
await until(() => win.loads.length > reloads);
t('a refusal straight after signing in, from a restarted server, signs in again with no card', [exchanges, shell.view, win.loads.at(-1)], [1, 'app', `${ORIGIN}/`]);
exchanges = 0;
shellToken = null;
await shell.connect();
await settle();
t('no token file: the not-signed-in card, no exchange', [exchanges, shell.view], [0, 'signed-out']);
shellToken = TOKEN;

// ---- AC5: the server not answering ---------------------------------------------------------------
// The not-signed-in card watches the server: still answering, it stays.
await timers.at(-1).fn();
t('the not-signed-in card stays while the server answers', [shell.view, exchanges], ['signed-out', 0]);
await stopServer();
timers.length = 0;
win.events['did-fail-load']({}, -102, 'ERR_CONNECTION_REFUSED', `${ORIGIN}/`, true);
await settle();
t('a server that does not answer shows the unreachable card, never a blank window',
  [win.loads.at(-1), shell.view, win.query?.attempt, win.query?.retry, timers.at(-1)?.ms], ['card:unreachable', 'unreachable', '1', '5', 5000]);
win.events['did-fail-load']({}, -3, 'ERR_ABORTED', `${ORIGIN}/`, true);
t('a load another navigation replaced is not a failure', win.query?.attempt, '1');
await timers.at(-1).fn();
await settle();
t('each retry counts its attempt', [shell.view, win.query?.attempt], ['unreachable', '2']);
t('Try now on the unreachable card starts the server\'s job and tries at once', [await f.ipc['desk:start-server'](from(win, 'file:///x/status.html')), kicks], [true, 1]);
await settle();
t('Try now from another window does nothing', [await f.ipc['desk:start-server']({ sender: {}, senderFrame: { url: 'file:///x/status.html' } }), kicks], [false, 1]);
t('the server starts again', await startServer(), true);
await timers.at(-1).fn();
await settle();
t('once the server answers, the window signs in and loads it', [shell.view, win.loads.at(-1)], ['app', `${ORIGIN}/`]);
// A server that comes back after a refusal is tried once more, though the token did not change.
shellToken = WRONG;
await shell.connect();
await settle();
t('a refused token shows the not-signed-in card', shell.view, 'signed-out');
await stopServer();
await timers.at(-1).fn();
await settle();
t('the card notices the server stop', shell.view, 'unreachable');
await startServer();
exchanges = 0;
await timers.at(-1).fn();
await settle();
t('after a server restart a refused token is tried once more', [exchanges, shell.view], [1, 'signed-out']);
// A restart the card never saw down (launchctl kickstart -k is back within a second) is a new server too.
await stopServer();
await startServer();
exchanges = 0;
await timers.at(-1).fn();
await settle();
t('a restart between two looks is noticed, and the refused token is tried once more', [exchanges, shell.view], [1, 'signed-out']);
await timers.at(-1).fn();
await settle();
t('the same server is not asked again', [exchanges, shell.view], [1, 'signed-out']);
shellToken = TOKEN;

// A window opened while the server is down shows the card straight away.
await stopServer();
const cold = fakeElectron();
const coldShell = createShell(cold.electron, opts());
const coldWin = coldShell.open();
await settle();
t('Desk.app opened on a stopped server shows the unreachable card', [coldWin.loads, coldShell.view], [['card:unreachable'], 'unreachable']);
// With no token file either, it is still the unreachable card, and it stays on it.
const bare = fakeElectron();
const bareShell = createShell(bare.electron, opts({ token: () => null }));
const bareWin = bareShell.open();
await settle();
await timers.at(-1).fn();
await settle();
t('no token and a stopped server: the unreachable card, retry after retry', [bareWin.loads, bareShell.view], [['card:unreachable', 'card:unreachable'], 'unreachable']);
await startServer();

// The cards themselves, as the window shows them: status.html with status.js run against its markup.
const html = readFileSync(join(SHELL, 'status.html'), 'utf8');
// cardPage returns every element by id, each with the handlers status.js gave it (`on.click()` runs
// one), with `desk` as the preload's window.desk; card returns the shown ones' text.
function cardPage(query, desk = {}) {
  const els = {};
  for (const m of html.matchAll(/<(\w+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const from = m.index + m[0].length;
    const text = html.slice(from, html.indexOf(`</${m[1]}>`, from)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const el = { hidden: /\shidden\b/.test(m[2]), disabled: false, textContent: text, on: {} };
    el.addEventListener = (ev, fn) => { el.on[ev] = fn; };
    els[m[3]] = el;
  }
  runInNewContext(readFileSync(join(SHELL, 'status.js'), 'utf8'), {
    location: { search: `?${new URLSearchParams(query)}` }, URLSearchParams,
    document: { getElementById: (id) => els[id] ?? null, querySelectorAll: () => [] },
    setInterval: () => 0, setTimeout: () => 0, navigator: {}, window: { desk },
  });
  return els;
}
const card = (query) => Object.fromEntries(Object.entries(cardPage(query)).filter(([, e]) => !e.hidden).map(([id, e]) => [id, e.textContent]));
const shown = card({ state: 'unreachable', attempt: '2', retry: '5' });
t('the unreachable card is the one shown, with the spec\'s copy and command', [shown.unreachable?.includes("Desk can't reach its local server"),
  shown.unreachable?.includes("The desk-ui server on 127.0.0.1:4823 isn't answering. Your queues are safe: workers and the supervisor keep running without it."),
  shown.unreachable?.includes('launchctl kickstart -k gui/$(id -u)/com.desk-skills.ui'), shown.countdown, 'signed-out' in shown],
  [true, true, true, 'Trying again in 5 s… (attempt 2)', false]);
const out = card({ state: 'signed-out', checkout: '~/src/desk-skills' });
t('the not-signed-in card is the one shown, with the spec\'s copy and the checkout\'s command', [out['signed-out']?.includes("This window isn't signed in to Desk"),
  out['signed-out']?.includes("Re-run install.sh in Terminal. It writes Desk's sign-in again, and this window signs in by itself."), out['install-cmd'], 'unreachable' in out],
  [true, true, 'cd ~/src/desk-skills && ./install.sh', false]);
kicks = 0;
t('Try now only acts on the unreachable card', [await f.ipc['desk:start-server'](from(win, 'file:///x/status.html')), kicks, shell.view], [false, 0, 'signed-out']);

// ---- the hardened window -----------------------------------------------------------------------
// AC1: the page reaches no Node, and only the preload's five calls.
const exposed = {}, invoked = [], listeners = {};
runInNewContext(readFileSync(join(SHELL, 'preload.cjs'), 'utf8'), {
  require: (m) => (m === 'electron' ? {
    contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } },
    ipcRenderer: { invoke: (ch, ...a) => { invoked.push([ch, ...a]); return null; }, on: (ch, fn) => { listeners[ch] = fn; } },
  } : null),
});
t('the preload exposes desk.badge, notify, openExternal, onDeepLink, onPreload, firstFrame, startServer, memory, restart, prefs, setPref and the popover\'s three only',
  Object.fromEntries(Object.entries(exposed).map(([k, v]) => [k, Object.keys(v)])), { desk: ['badge', 'notify', 'openExternal', 'onDeepLink', 'onPreload', 'firstFrame', 'startServer', 'memory', 'restart', 'prefs', 'setPref', 'trayOpen', 'trayStart', 'trayClose'] });
exposed.desk.badge(3); exposed.desk.notify({ title: 'T', body: 'B', extra: 1 }); exposed.desk.openExternal('https://github.com/x'); exposed.desk.firstFrame('x'); exposed.desk.startServer();
exposed.desk.memory(); exposed.desk.restart('x'); exposed.desk.prefs(); exposed.desk.setPref('theme', 'dark');
exposed.desk.trayOpen('/inbox/x'); exposed.desk.trayOpen({ route: '/inbox' }); exposed.desk.trayStart(); exposed.desk.trayClose();
t('each call goes to its own channel, passing only plain values', invoked,
  [['desk:badge', 3], ['desk:notify', { title: 'T', body: 'B' }], ['desk:open-external', 'https://github.com/x'], ['desk:first-frame'], ['desk:start-server'], ['desk:memory'], ['desk:restart'], ['desk:prefs-get'], ['desk:prefs-set', { theme: 'dark' }],
    ['desk:tray-open', '/inbox/x'], ['desk:tray-open', null], ['desk:tray-start'], ['desk:tray-close']]);
const routes = [];
invoked.length = 0;
exposed.desk.onDeepLink((...a) => routes.push(a));
await settle();
listeners['desk:deep-link']({ sender: 'the IPC event' }, '/inbox/x');
t('a deep link reaches the page as its route alone, never the IPC event', routes, [['/inbox/x']]);
t('listening for deep links asks for the one waiting', invoked, [['desk:deep-link']]);
// A notification's route, to preload, reaches the page as the route alone, and asks for nothing.
const preloads = [];
invoked.length = 0;
exposed.desk.onPreload((...a) => preloads.push(a));
listeners['desk:preload']({ sender: 'the IPC event' }, '/inbox/acme/DS-1/parked');
listeners['desk:preload']({ sender: 'the IPC event' }, { route: '/inbox' });
t('DS-1734 a notification\'s route reaches the page as its route alone, and only a string', [preloads, invoked], [[['/inbox/acme/DS-1/parked']], []]);
t('the main process answers only those channels', Object.keys(f.ipc).sort(),
  ['desk:badge', 'desk:deep-link', 'desk:first-frame', 'desk:memory', 'desk:notify', 'desk:open-external', 'desk:prefs-get', 'desk:prefs-set', 'desk:restart', 'desk:start-server', 'desk:tray-close', 'desk:tray-open', 'desk:tray-start']);
t('no webview tag', prefs.webviewTag, false);

// AC2: the page cannot leave the server or open a window.
const nav = (ev, url) => { let blocked = false; win.events[ev]({ url, preventDefault: () => { blocked = true; } }, url); return blocked; };
t('navigating to another site, a file, or another port is blocked',
  ['https://evil.example/', 'file:///etc/passwd', 'http://127.0.0.1:1/', 'http://localhost:4823/', 'javascript:alert(1)'].map((u) => nav('will-navigate', u)), [true, true, true, true, true]);
t('a redirect away from the server is blocked', nav('will-redirect', 'https://evil.example/'), true);
t('navigating within the server is not', [nav('will-navigate', `${ORIGIN}/inbox`), nav('will-redirect', `${ORIGIN}/`)], [false, false]);
t('no new window opens, for any URL', ['https://github.com/a', `${ORIGIN}/`, 'about:blank'].map((url) => win.openHandler({ url }).action), ['deny', 'deny', 'deny']);
t('no camera, microphone, location or web notifications; the Copy buttons may write the clipboard',
  [['media', 'geolocation', 'notifications', 'openExternal', 'clipboard-read', 'clipboard-sanitized-write'].map((p) => { let r = null; f.permRequest()(null, p, (x) => { r = x; }); return r; }),
    f.permCheck()(null, 'media'), f.permCheck()(null, 'clipboard-sanitized-write')],
  [[false, false, false, false, false, true], false, true]);

// AC3 and AC4: openExternal opens GitHub, the sites Models credits and the configured Jira sites, and nothing else.
await shell.connect();
await settle();
const ext = async (url, frame = `${ORIGIN}/`) => [await f.ipc['desk:open-external'](from(win, frame), url), f.opened.at(-1) === url];
f.opened.length = 0;
t('a GitHub link opens in the browser', await ext('https://github.com/bigbenjoman/desk-skills/pull/1'), [true, true]);
t('a configured Jira site\'s link opens in the browser', await ext('https://acme.atlassian.net/browse/DS-721'), [true, true]);
t('DS-1885 a source the Models screen credits opens in the browser', await ext('https://artificialanalysis.ai/'), [true, true]);
const refused = ['file:///etc/passwd', 'https://evil.example/', 'https://artificialanalysis.ai.evil.example/', 'http://artificialanalysis.ai/', 'http://github.com/x', 'https://github.com.evil.example/', 'https://github.com@evil.example/',
  'https://user:pw@github.com/', 'https://gist.github.com/x', 'https://other.atlassian.net/browse/X', 'javascript:alert(1)', 'not a url', 42, { href: 'https://github.com/' }];
const before2 = f.opened.length;
t('any other URL opens nothing', [await Promise.all(refused.map((u) => f.ipc['desk:open-external'](from(win), u))), f.opened.length - before2], [refused.map(() => false), 0]);
t('a page that is not the server\'s cannot open even a GitHub link',
  [await f.ipc['desk:open-external'](from(win, 'file:///x/status.html'), 'https://github.com/'), await f.ipc['desk:open-external']({ sender: {}, senderFrame: { url: `${ORIGIN}/` } }, 'https://github.com/'), f.opened.length - before2], [false, false, 0]);

// The badge and notifications, from the server's page only, with plain values only.
t('the badge shows a count, and clears at 0', [await f.ipc['desk:badge'](from(win), 25), await f.ipc['desk:badge'](from(win), 0), f.badges], [true, true, ['25', '']]);
t('the badge refuses anything but a count, or another page', [await f.ipc['desk:badge'](from(win), -1), await f.ipc['desk:badge'](from(win), '9'), await f.ipc['desk:badge'](from(win, 'https://evil.example/'), 9), f.badges.length], [false, false, false, 2]);
t('a notification shows its title and body', [await f.ipc['desk:notify'](from(win), { title: ' Parked ', body: 'DS-1 needs you' }), f.notes], [true, [{ title: 'Parked', body: 'DS-1 needs you' }]]);
t('a notification with no title, or from another page, shows nothing', [await f.ipc['desk:notify'](from(win), { body: 'x' }), await f.ipc['desk:notify'](from(win, 'file:///x'), { title: 'x' }), f.notes.length], [false, false, 1]);
t('a long notification is cut short', (await f.ipc['desk:notify'](from(win), { title: 'x'.repeat(500), body: 'y'.repeat(5000) }), [f.notes.at(-1).title.length, f.notes.at(-1).body.length]), [120, 500]);

// The Jira sites come from each configured repo's config, through desk-env.
const cfgRoot = join(T, 'jira-config');
for (const [slug, site] of [['acme__a', 'acme.atlassian.net'], ['acme__b', 'https://Other.Example.com/'], ['acme__c', 'none']]) {
  mkdirSync(join(cfgRoot, 'repos', slug), { recursive: true });
  writeFileSync(join(cfgRoot, 'repos', slug, 'config.md'), `## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Jira site | \`${site}\` |\n`);
}
t('each configured repo\'s Jira site, from desk-env', await jiraSites({ configRoot: cfgRoot, deskHome: T }, join(ROOT, 'desk', 'bin', 'desk-env.mjs')), ['acme.atlassian.net', 'other.example.com']);
t('no desk-env to read: no Jira site', await jiraSites({ configRoot: cfgRoot, deskHome: join(T, 'nowhere') }), []);
t('externalUrl matches a Jira site by its whole host', [await externalUrl('https://acme.atlassian.net/x', async () => ['acme.atlassian.net']), await externalUrl('https://acme.atlassian.net.evil.example/x', async () => ['acme.atlassian.net'])],
  ['https://acme.atlassian.net/x', null]);

// ---- the glance: the menu-bar popover, ⌃⌥D, the Dock badge and Open at login (DS-734) ------------
kicks = 0;
const g = fakeElectron();
const gShell = createShell(g.electron, opts());
const gWin = gShell.open();
await settle();
t('DS-1878 the menu-bar icon uses the native Dispatch template, and ⌃⌥D is registered',
  [g.trays.length, g.trays[0]?.image.path, g.trays[0]?.image.template, g.trays[0]?.tip, Object.keys(g.shortcuts), gShell.hotkey],
  [1, join(SHELL, 'brand', 'DeskTemplate.png'), true, 'Desk', ['Control+Alt+D'], true]);
t('no popover exists until it is asked for', [gShell.popover, g.windows.length], [null, 1]);
const opened0 = Date.now();
g.trays[0].events.click();
const pop = gShell.popover;
t('AC1 a click on the icon opens the 320 x 360 popover on the app\'s tray page, under the icon, at once',
  [pop?.opts.width, pop?.opts.height, pop?.opts.frame, pop?.opts.skipTaskbar, pop?.loads.at(-1), pop?.visible, pop?.position, Date.now() - opened0 < 2000],
  [320, 360, false, true, `${ORIGIN}/?view=tray`, true, [852, 28], true]);
t('the popover is as sandboxed as the window, in the same session', [pop.opts.webPreferences.sandbox, pop.opts.webPreferences.nodeIntegration, pop.opts.webPreferences.partition], [true, false, PARTITION]);
const popSent = sentHeaders(g, pop, { url: `${ORIGIN}/api/snapshot`, frame: `${ORIGIN}/?view=tray` });
const popSnap = await call('/api/snapshot', { Cookie: `desk_ui=${g.cookies.at(-1).value}`, 'X-Desk-Load': popSent['X-Desk-Load'] ?? '' });
t('the popover\'s requests to the server are signed in, so it reads the snapshot', [typeof popSent['X-Desk-Load'], popSnap.status], ['string', 200]);
t('the popover cannot leave the server or open a window', [(() => { let b = false; pop.events['will-navigate']({ url: 'https://evil.example/', preventDefault: () => { b = true; } }); return b; })(), pop.openHandler({ url: 'https://github.com/' }).action], [true, 'deny']);
g.trays[0].events.click();
t('a second click closes it', pop.visible, false);
g.trays[0].events.click();
pop.events.blur();
g.trays[0].events.click();
t('clicking away closes it, and the click on the icon that did so does not reopen it', pop.visible, false);
await sleep(350);
const loads0 = pop.loads.length;
const viaKey = Date.now();
g.shortcuts['Control+Alt+D']();
t('AC2 ⌃⌥D from any app opens the same popover, at once, on the tray page it already holds rather than loading it again',
  [pop.visible, pop.loads.length - loads0, pop.loads.at(-1), g.windows.length, Date.now() - viaKey < 2000], [true, 0, `${ORIGIN}/?view=tray`, 2, true]);

// AC7-AC9: the popover brings Desk's window to the front, hidden or not.
let prevented = false;
gWin.events.close({ preventDefault: () => { prevented = true; } });
t('closing the window hides it, so it stays signed in behind the menu-bar icon', [prevented, gWin.visible, gShell.view], [true, false, 'app']);
const focus0 = gWin.focused;
// The window's page listens for links (DS-735), so the popover's route reaches it as a desk:// link does.
await g.ipc['desk:deep-link'](from(gWin));
t('AC7 a row opens Desk\'s window on that Inbox item', [await g.ipc['desk:tray-open'](from(pop, `${ORIGIN}/?view=tray`), '/inbox/studia-web%20SV-3844'), pop.visible, gWin.visible, gWin.focused - focus0, gWin.sent.at(-1)],
  [true, false, true, 1, ['desk:deep-link', '/inbox/studia-web%20SV-3844']]);
t('AC8 Answer next opens it on the first item', [await g.ipc['desk:tray-open'](from(pop), '/inbox/studia-web%20SV-4001'), gWin.sent.at(-1)], [true, ['desk:deep-link', '/inbox/studia-web%20SV-4001']]);
const sent0 = gWin.sent.length;
gWin.visible = false;
t('AC9 Open Desk brings the window back where it was, with no route', [await g.ipc['desk:tray-open'](from(pop), null), gWin.visible, gWin.sent.length - sent0], [true, true, 0]);
t('the popover may open only the Inbox, and only the popover may ask',
  [await g.ipc['desk:tray-open'](from(pop), '/settings'), await g.ipc['desk:tray-open'](from(pop), 'https://evil.example/'), await g.ipc['desk:tray-open'](from(pop), '/inbox/a/b'),
    await g.ipc['desk:tray-open'](from(gWin), '/inbox'), await g.ipc['desk:tray-close'](from(gWin))], [false, false, false, false, false]);
g.shortcuts['Control+Alt+D']();
t('Esc closes the popover', [await g.ipc['desk:tray-close'](from(pop)), pop.visible], [true, false]);
t('DS-745 AC10 Default place for conversations is kept in the app\'s own preferences file, and only as one word',
  [(await g.ipc['desk:prefs-set'](from(gWin), { conversations: 'terminal' }))?.conversations, await g.ipc['desk:prefs-set'](from(gWin), { conversations: 'Terminal; rm' })], ['terminal', false]);
await g.ipc['desk:prefs-set'](from(gWin), { theme: 'dark' });
t('the popover reads the app\'s preferences for its theme, and no other page may',
  [(await g.ipc['desk:prefs-get'](from(pop, `${ORIGIN}/?view=tray`)))?.theme, await g.ipc['desk:prefs-get'](from(pop, 'https://evil.example/')),
    await g.ipc['desk:prefs-get']({ sender: { id: 999 }, senderFrame: { url: `${ORIGIN}/` } })], ['dark', null, null]);

// AC4, AC5: with nothing kept to show, the shell's own card; Start it starts the job and reads again.
g.shortcuts['Control+Alt+D']();
pop.events['did-fail-load']({}, -102, 'ERR_CONNECTION_REFUSED', `${ORIGIN}/?view=tray`, true);
t('AC4 a popover that cannot load the server shows the server-down card', [pop.loads.at(-1), pop.query?.state], ['card:tray-down', 'tray-down']);
const down = card({ state: 'tray-down' });
t('AC4 the card reads Desk\'s server isn\'t running. with Start it, and nothing else', [down['tray-down']?.includes("Desk's server isn't running."), down['tray-down']?.includes('Start it'), 'unreachable' in down, 'signed-out' in down],
  [true, true, false, false]);
const pressed = [];
const downPage = cardPage({ state: 'tray-down' }, { trayStart: () => { pressed.push(1); } });
downPage.start.on.click();
t('AC5 pressing Start it on the card calls the shell once, and the button says it is starting', [pressed.length, downPage.start.textContent, downPage.start.disabled], [1, 'Starting…', true]);
exchanges = 0;
t('AC5 Start it kickstarts the server\'s job, signs in, and the popover reads again', [await g.ipc['desk:tray-start'](from(pop, 'file:///x/status.html')), kicks, exchanges, pop.loads.at(-1), gShell.view],
  [true, 1, 1, `${ORIGIN}/?view=tray`, 'app']);
t('Start it from the window does nothing', [await g.ipc['desk:tray-start'](from(gWin)), kicks], [false, 1]);
// The job takes a moment to listen: the first sign-in finds nothing, and the retry's sign-in reloads the popover.
pop.events['did-fail-load']({}, -102, 'ERR_CONNECTION_REFUSED', `${ORIGIN}/?view=tray`, true);
notListening = 1;
const timers0 = timers.length;
await g.ipc['desk:tray-start'](from(pop, 'file:///x/status.html'));
t('AC5 a job not yet listening leaves the popover on its card, with a retry queued', [kicks, gShell.view, pop.loads.at(-1), timers.length > timers0], [2, 'unreachable', 'card:tray-down', true]);
await timers.at(-1).fn();
await settle();
t('AC5 once the retry signs in, the popover reads the server again', [gShell.view, pop.loads.at(-1)], ['app', `${ORIGIN}/?view=tray`]);
// A server that answers but refuses the sign-in: the popover still reads again, and its page says so.
pop.events['did-fail-load']({}, -102, 'ERR_CONNECTION_REFUSED', `${ORIGIN}/?view=tray`, true);
shellToken = WRONG;
await g.ipc['desk:tray-start'](from(pop, 'file:///x/status.html'));
t('AC5 a refused sign-in after Start it moves the popover off the server-down card, onto its not-signed-in card',
  [gShell.view, pop.loads.at(-1), pop.query?.state], ['signed-out', 'card:tray-signed-out', 'tray-signed-out']);
pop.visible = false;
g.shortcuts['Control+Alt+D']();
t('signed out, opening the popover shows that card, never the server\'s 401', [pop.visible, pop.loads.at(-1)], [true, 'card:tray-signed-out']);
const outPop = card({ state: 'tray-signed-out' });
t('the popover\'s not-signed-in card reads Desk isn\'t signed in. with Open Desk, and nothing else',
  [outPop['tray-signed-out']?.includes("Desk isn't signed in."), outPop['open-desk'], 'tray-down' in outPop, 'signed-out' in outPop], [true, 'Open Desk', false, false]);
const trayOpened = [];
cardPage({ state: 'tray-signed-out' }, { trayOpen: (r) => { trayOpened.push(r ?? null); } })['open-desk'].on.click();
t('its Open Desk brings Desk\'s window to the front, with no route', trayOpened, [null]);
shellToken = TOKEN;
await g.ipc['desk:tray-start'](from(pop, 'file:///x/status.html'));
t('signed in again once the token is right', gShell.view, 'app');
// Opened while the window's first sign-in is still running, and that sign-in refused: the popover moves
// onto its not-signed-in card, not left on the server's plain-text 401.
const early = fakeElectron();
const earlyShell = createShell(early.electron, opts());
shellToken = WRONG;
earlyShell.open();
early.trays[0].events.click();
const earlyPop = earlyShell.popover;
const earlyFirst = earlyPop?.loads.at(-1);
await settle();
t('a popover opened before the sign-in ends follows it onto the not-signed-in card when it is refused',
  [earlyFirst, earlyShell.view, earlyPop?.visible, earlyPop?.loads.at(-1)], [`${ORIGIN}/?view=tray`, 'signed-out', true, 'card:tray-signed-out']);
shellToken = TOKEN;
const early2 = fakeElectron();
const early2Shell = createShell(early2.electron, opts());
early2Shell.open();
early2.trays[0].events.click();
const early2Loads = early2Shell.popover.loads.length;
await settle();
t('and onto the tray page, read again signed in, when it succeeds',
  [early2Shell.view, early2Shell.popover.loads.length - early2Loads, early2Shell.popover.loads.at(-1)], ['app', 1, `${ORIGIN}/?view=tray`]);

// AC10, AC11: the badge follows the count the page sends while Show dock badge is on.
g.badges.length = 0;
await g.ipc['desk:badge'](from(gWin), 25);
await g.ipc['desk:badge'](from(gWin), 24);
t('AC10 the Dock badge reads each new count', g.badges, ['25', '24']);
await g.ipc['desk:badge'](from(gWin), 0);
t('AC10 and no badge at 0', g.badges.at(-1), '');
await g.ipc['desk:badge'](from(gWin), 25);
const off = await g.ipc['desk:prefs-set'](from(gWin), { dockBadge: 'off' });
await g.ipc['desk:badge'](from(gWin), 26);
t('AC11 with Show dock badge off, the badge goes and stays gone as the count changes', [off.dockBadge, g.badges.slice(-2)], ['off', ['', '']]);
await g.ipc['desk:prefs-set'](from(gWin), { dockBadge: 'on' });
t('turned on again, it shows the count now', g.badges.at(-1), '26');
t('the popover cannot set the badge or a preference', [await g.ipc['desk:badge'](from(pop), 3), await g.ipc['desk:prefs-set'](from(pop), { dockBadge: 'off' })], [false, false]);

// AC12: Open at login is a login item that starts Desk hidden behind the menu-bar icon.
await g.ipc['desk:prefs-set'](from(gWin), { openAtLogin: 'on' });
t('AC12 Open at login on makes Desk a login item that opens hidden', g.loginItems.at(-1), { openAtLogin: true, openAsHidden: true });
await g.ipc['desk:prefs-set'](from(gWin), { openAtLogin: 'off' });
t('and off removes it', g.loginItems.at(-1).openAtLogin, false);
t('a value that is not on or off is refused', [await g.ipc['desk:prefs-set'](from(gWin), { openAtLogin: 'yes please' }), g.loginItems.length], [false, 2]);
const login = fakeElectron({ atLogin: true });
const atLoginRun = run(login.electron, opts());
login.ready();
await settle();
// DS-1787 AC4: the app turns its accessibility tree on once it is ready, before any window opens, so
// macOS accessibility clients (computer use) read Desk's controls with no VoiceOver running.
t('DS-1787 AC4 accessibility support is turned on once, when the app is ready', login.electron.app.a11y, [true]);
t('AC12 started at login, the window starts hidden and the menu-bar icon shows', [login.windows[0]?.opts.show, login.windows[0]?.visible, login.trays.length, atLoginRun.shell.view], [false, false, 1, 'app']);
const taken = fakeElectron({ taken: true });
t('a hotkey another app holds leaves the popover on the icon alone', createShell(taken.electron, opts()).hotkey, false);
login.appEvents['before-quit']();
let quitPrevented = false;
login.windows[0].events.close({ preventDefault: () => { quitPrevented = true; } });
t('quitting closes the window rather than hiding it', quitPrevented, false);

// ---- DS-736: Desk as the notifier ----------------------------------------------------------------
// The heartbeat, the outbox the supervisor writes, a native notification, and its click opening the
// window on the item once the server's page has loaded.
const ND = join(T, 'notifier');
mkdirSync(ND, { recursive: true });
const NOW = Date.parse('2026-11-28T10:00:00Z');
const OUTBOX = join(ND, 'notify-outbox.jsonl');
const line = (o) => `${JSON.stringify({ key: 'urgent:studia__studia-web:SV-4021', title: 'desk: studia__studia-web', body: 'SV-4021: PRODUCTION BROKEN', route: '/inbox/studia__studia-web/SV-4021/parked', at: new Date(NOW).toISOString(), ...o })}\n`;
writeFileSync(OUTBOX, line({ body: 'from before Desk started' }));
const heartbeat = () => JSON.parse(readFileSync(join(ND, 'notifier.json'), 'utf8'));
const ticks = [];
const nf = fakeElectron();
const nShell = createShell(nf.electron, opts({ notifierDir: ND, every: (fn, ms) => { ticks.push({ fn, ms }); }, now: () => NOW, pid: 4242, isAlive: (p) => p === 5150 }));
const poll = () => ticks.filter((x) => x.ms === 2000).forEach((x) => x.fn());
t('DS-736 Desk writes its heartbeat at once, past what the outbox held before it started',
  [heartbeat(), ticks.map((x) => x.ms).sort((a, b) => a - b), nf.notes.length], [{ pid: 4242, at: new Date(NOW).toISOString(), read: readFileSync(OUTBOX).length }, [2000, 30000], 0]);
const nWin = nShell.open();
await settle();
writeFileSync(OUTBOX, `${readFileSync(OUTBOX, 'utf8')}${line()}{"half":`);
poll();
t('DS-736 AC1: a line the supervisor added shows as one native notification; a half-written line does not yet',
  nf.notes, [{ title: 'desk: studia__studia-web', body: 'SV-4021: PRODUCTION BROKEN' }]);
t('DS-736 the heartbeat records how far it has shown, the half line not yet', heartbeat().read, readFileSync(OUTBOX).length - '{"half":'.length);
poll();
t('DS-736 the next poll shows nothing again', nf.notes.length, 1);
nWin.minimized = true;
const nFocusedBefore = nWin.focused;
nf.natives[0].events.click();
t('DS-736 AC2: clicking it brings the window to the front, and waits for the page before opening the item',
  [nWin.minimized, nWin.focused - nFocusedBefore, nWin.sent.filter(([ch]) => ch === 'desk:deep-link')], [false, 1, []]);
t('DS-736 AC2: once the page asks for deep links, it opens on SV-4021\'s Inbox item', await nf.ipc['desk:deep-link'](from(nWin)), '/inbox/studia__studia-web/SV-4021/parked');
// The half line ends as a record with no title, which shows nothing.
writeFileSync(OUTBOX, `${readFileSync(OUTBOX, 'utf8')}"x"}\n${line({ route: 'https://evil.example/' })}`);
poll();
t('DS-736 the finished half line shows nothing, the line after it shows', nf.notes.length, 2);
t('DS-1734 AC4 a notification shown to a page that listens is sent to it to preload, its route checked as a click\'s is',
  nWin.sent.filter(([ch]) => ch === 'desk:preload'), [['desk:preload', '/inbox']]);
nf.natives.at(-1).events.click();
t('DS-736 a route that is not one of the app\'s opens the Inbox instead, straight away on a loaded page', nWin.sent.at(-1), ['desk:deep-link', '/inbox']);
nf.natives.at(-2).events.click();
t('DS-736 a route the desk:// table takes is sent as it is', nWin.sent.at(-1), ['desk:deep-link', '/inbox/studia__studia-web/SV-4021/parked']);
writeFileSync(OUTBOX, `${readFileSync(OUTBOX, 'utf8')}${line({ body: 'the supervisor showed this while Desk was away' })}`);
writeFileSync(join(ND, 'outbox-taken.json'), JSON.stringify({ end: readFileSync(OUTBOX).length }));
poll();
t('DS-736 Desk starts past what the supervisor showed while its heartbeat was stale', nf.notes.length, 2);
mkdirSync(join(ND, 'outbox-taken.lock'));
writeFileSync(OUTBOX, `${readFileSync(OUTBOX, 'utf8')}${line({ body: 'old, and unread', at: new Date(NOW - 60 * 60 * 1000).toISOString() })}`);
poll();
t('DS-736 while the supervisor holds the outbox, Desk reads nothing', nf.notes.length, 2);
rmSync(join(ND, 'outbox-taken.lock'), { recursive: true });
poll();
t('DS-736 once it lets go, an unread line shows however old it is', nf.notes.at(-1).body, 'old, and unread');
mkdirSync(join(ND, 'outbox-taken.lock'));
writeFileSync(join(ND, 'outbox-taken.lock', 'pid'), '5150\n');
writeFileSync(OUTBOX, `${readFileSync(OUTBOX, 'utf8')}${line({ body: 'while a live supervisor takes it' })}`);
poll();
t('DS-736 a lock whose supervisor is running holds Desk back', nf.notes.at(-1).body, 'old, and unread');
writeFileSync(join(ND, 'outbox-taken.lock', 'pid'), '5151\n');
poll();
t('DS-736 a lock a dead supervisor left does not stop Desk reading', nf.notes.at(-1).body, 'while a live supervisor takes it');
rmSync(join(ND, 'outbox-taken.lock'), { recursive: true });
nf.appEvents['will-quit']();
t('DS-736 on quit the heartbeat says so, and the supervisor shows the next one', heartbeat().quit, true);

// ---- AC4: one copy only ------------------------------------------------------------------------
const second = fakeElectron({ lock: false });
t('a second launch quits and opens no window', [run(second.electron, opts()), second.quits(), second.windows.length], [null, 1, 0]);
const first = fakeElectron();
const running = run(first.electron, opts());
first.ready();
await settle();
first.windows[0].minimized = true;
const firstFocused = first.windows[0].focused;
first.appEvents['second-instance']();
first.appEvents.activate();
t('opening it again brings the one window to the front', [first.windows.length, first.windows[0].minimized, first.windows[0].focused - firstFocused, running.shell.view], [1, false, 2, 'app']);

// ---- DS-735: a desk:// link opens Desk on that ticket or the Inbox --------------------------------
t('DS-735 a link is desk:// followed by one of the app\'s routes', [
  'desk://t/desk-skills/DS-676', 'desk://t/desk-skills/DS-676/pr', 'desk://t/desk-skills/BUG-119-5', 'desk://t/desk-skills/issue-81/', 'desk://inbox',
  'desk://inbox/desk-skills/DS-676/pr', 'desk://repos/desk-skills/queue', 'desk://usage', 'desk://t/desk-skills/DS-676?from=slack#x',
  'desk://t/desk-skills/audit.DS-676', 'desk://t/widgets/cleanup', 'desk://t/desk-skills/base-red-release-1.2',
  'desk://settings', 'desk://settings/behaviour', 'desk://settings/install', 'desk://settings/repos/bigbenjoman__desk-skills', 'desk://models', 'desk://models/local', 'desk://models/compare', 'desk://models/routing', 'desk://models/performance', 'desk://models/sources'].map(deepLinkRoute),
['/t/desk-skills/DS-676', '/t/desk-skills/DS-676/pr', '/t/desk-skills/BUG-119-5', '/t/desk-skills/issue-81', '/inbox',
  '/inbox/desk-skills/DS-676/pr', '/repos/desk-skills/queue', '/usage', '/t/desk-skills/DS-676',
  '/t/desk-skills/audit.DS-676', '/t/widgets/cleanup', '/t/desk-skills/base-red-release-1.2',
  '/settings', '/settings/behaviour', '/settings/install', '/settings/repos/bigbenjoman__desk-skills', '/models', '/models/local', '/models/compare', '/models/routing', '/models/performance', '/models/sources']);
t('DS-735 AC4 a path that is not a route, or a key not shaped like a ticket key, opens the Inbox', [
  'desk://nowhere', 'desk://', 'desk://t/desk-skills', 'desk://t/desk-skills/-DS-676', 'desk://t/desk-skills/../../etc', 'desk://t/desk-skills/DS%2D676',
  'desk://t/desk-skills/DS-676/bogus', 'desk://t/desk-skills/DS-676/pr/x', 'desk://constructor', 'desk://__proto__', 'desk://usage/x', 'https://desk/t/a/DS-1', 42, null,
  'desk://settings/unknown', 'desk://settings/repos', 'desk://settings/app/x'].map(deepLinkRoute),
Array(17).fill('/inbox'));

// AC1: Desk not running. macOS starts it and sends the link as open-url before the app is ready; the
// route waits until the server's page asks for it.
const cold2 = fakeElectron();
const coldRun = run(cold2.electron, opts(), ['/Applications/Desk.app/Contents/MacOS/Desk']);
cold2.appEvents['open-url']({ preventDefault: () => {} }, 'desk://t/desk-skills/DS-676');
cold2.ready();
await settle();
const cw = cold2.windows[0];
t('DS-735 AC1 a link that starts Desk opens one window, signed in, and claims the desk scheme',
  [cold2.windows.length, coldRun.shell.view, cw.loads, cold2.electron.app.schemes], [1, 'app', [`${ORIGIN}/`], ['desk']]);
t('DS-735 AC1 only the server\'s page can take the waiting route', await cold2.ipc['desk:deep-link'](from(cw, 'file:///x/status.html')), null);
t('DS-735 AC1 the server\'s page takes the route, once', [await cold2.ipc['desk:deep-link'](from(cw)), await cold2.ipc['desk:deep-link'](from(cw))], ['/t/desk-skills/DS-676', null]);

// AC2: Desk running. The same link reaches it as open-url: no second window, the one window comes to
// the front and is sent the route.
cw.minimized = true;
const focusedBefore = cw.focused;
cold2.appEvents['open-url']({ preventDefault: () => {} }, 'desk://t/desk-skills/DS-676');
t('DS-735 AC2 a link to a running Desk brings its one window to the front on the ticket',
  [cold2.windows.length, cw.minimized, cw.focused - focusedBefore, cw.sent.at(-1)], [1, false, 1, ['desk:deep-link', '/t/desk-skills/DS-676']]);
// Off macOS a link comes as the second launch's arguments.
cold2.appEvents['second-instance']({}, ['/usr/bin/desk', 'desk://t/desk-skills/DS-677'], '/');
t('DS-735 AC2 a link in a second launch\'s arguments goes to the running window', [cold2.windows.length, cw.sent.at(-1)], [1, ['desk:deep-link', '/t/desk-skills/DS-677']]);

// AC3 and AC4: the Inbox.
cold2.appEvents['open-url']({ preventDefault: () => {} }, 'desk://inbox');
t('DS-735 AC3 desk://inbox brings Desk to the front on the Inbox', cw.sent.at(-1), ['desk:deep-link', '/inbox']);
const sentBefore = cw.sent.length;
cold2.appEvents['open-url']({ preventDefault: () => {} }, 'desk://t/desk-skills/rm -rf');
t('DS-735 AC4 a link with no ticket key opens the Inbox and nothing else', [cw.sent.length - sentBefore, cw.sent.at(-1), cold2.windows.length], [1, ['desk:deep-link', '/inbox'], 1]);

// A link that arrives while the window is still signing in again (a 401's connect) waits for the new
// page to ask, rather than going to the page that is about to be replaced.
let release = null, signIns = 0;
const held = async (o, tok) => { signIns += 1; if (signIns > 1) await new Promise((r) => { release = r; }); return signIn(o, tok); };
const re = fakeElectron();
const reRun = run(re.electron, opts({ signIn: held }), []);
re.ready();
await settle();
const rw = re.windows[0];
await re.ipc['desk:deep-link'](from(rw));
const reSign = reRun.shell.connect();
const sentMid = rw.sent.length;
re.appEvents['open-url']({ preventDefault: () => {} }, 'desk://t/desk-skills/DS-678');
t('DS-735 a link while the window signs in again is not sent to the page that is going', [release !== null, rw.sent.length - sentMid], [true, 0]);
release();
await reSign;
t('DS-735 the signed-in page takes it', [rw.loads, await re.ipc['desk:deep-link'](from(rw))], [[`${ORIGIN}/`, `${ORIGIN}/`], '/t/desk-skills/DS-678']);
// A reload (the App updated banner's Reload) replaces the page: a link that arrives before the new
// page asks waits for it. A same-document navigation, a subframe's, or one to another site (which
// will-navigate then blocks, so the page stays) leaves the page listening.
const reSent = rw.sent.length;
rw.events['did-start-navigation']({ url: `${ORIGIN}/`, isMainFrame: true, isSameDocument: true });
rw.events['did-start-navigation']({ url: `${ORIGIN}/x`, isMainFrame: false, isSameDocument: false });
rw.events['did-start-navigation']({ url: 'https://github.com/x', isMainFrame: true, isSameDocument: false });
rw.events['will-navigate']({ url: 'https://github.com/x', preventDefault: () => {} }, 'https://github.com/x');
re.appEvents['open-url']({ preventDefault: () => {} }, 'desk://inbox');
t('DS-735 a same-document, subframe or blocked navigation keeps the page listening', [rw.sent.length - reSent, rw.sent.at(-1)], [1, ['desk:deep-link', '/inbox']]);
rw.events['did-start-navigation']({ url: `${ORIGIN}/`, isMainFrame: true, isSameDocument: false });
re.appEvents['open-url']({ preventDefault: () => {} }, 'desk://t/desk-skills/DS-680');
t('DS-735 a link during a reload is not sent to the page that is going', rw.sent.length - reSent, 1);
t('DS-735 the reloaded page takes it', await re.ipc['desk:deep-link'](from(rw)), '/t/desk-skills/DS-680');
// A closed window: the link opens a new one on the route.
cw.events.closed();
cold2.appEvents['open-url']({ preventDefault: () => {} }, 'desk://inbox');
await settle();
t('DS-735 a link with the window closed opens a new one, which takes the route', [cold2.windows.length, await cold2.ipc['desk:deep-link'](from(cold2.windows[1]))], [2, '/inbox']);

// Off macOS a link that starts Desk is in its own arguments. Run from source, Desk claims no scheme.
const argvRun = fakeElectron();
argvRun.electron.app.isPackaged = false;
run(argvRun.electron, opts(), ['electron', '.', 'desk://t/desk-skills/DS-679']);
argvRun.ready();
await settle();
t('DS-735 a link in the first launch\'s arguments opens its route; run from source, no scheme is claimed',
  [await argvRun.ipc['desk:deep-link'](from(argvRun.windows[0])), argvRun.electron.app.schemes], ['/t/desk-skills/DS-679', []]);
// A second launch with no link only brings the window forward.
const plainBefore = argvRun.windows[0].sent.length;
argvRun.appEvents['second-instance']({}, ['electron', '.'], '/');
t('DS-735 a second launch with no link sends no route', [argvRun.windows.length, argvRun.windows[0].sent.length - plainBefore], [1, 0]);

// ---- DS-1983: Restart Desk ------------------------------------------------------------------------
// `boots` is what each probe of the server answers in turn, the last one from then on.
async function restartable(boots, argv = ['/Applications/Desk.app/Contents/MacOS/Desk']) {
  const e = fakeElectron();
  const did = [];
  Object.assign(e.electron.app, { relaunch: (o) => { did.push(['relaunch', o.args]); }, quit: () => { did.push(['quit']); },
    getAppMetrics: () => [{ memory: { workingSetSize: 400 * 1024 } }, { memory: { workingSetSize: 255 * 1024 } }] });
  const r = run(e.electron, opts({ pause: async () => {}, signIn: async () => ({ status: 200, cookie: { value: 'c', maxAge: 60 }, loadToken: 'l', boot: 'one' }),
    probe: async () => (boots.length > 1 ? boots.shift() : boots[0]) }), argv);
  e.ready();
  await settle();
  return { e, did, w: e.windows[0], shell: r.shell };
}
const AGAIN = [['relaunch', ['--desk-restarted']], ['quit']];
let rs = await restartable(['one', 'one', null]);
t('DS-1983 AC1 the app\'s memory is its processes\' together, in MB, for Desk\'s own page only',
  [await rs.e.ipc['desk:memory'](from(rs.w)), await rs.e.ipc['desk:memory'](from(rs.w, 'https://evil.example/'))], [655, null]);
t('DS-1983 AC10 a card, another site\'s frame or another window restarts nothing', [await rs.e.ipc['desk:restart'](from(rs.w, 'file:///x/status.html')),
  await rs.e.ipc['desk:restart'](from(rs.w, 'https://evil.example/')), await rs.e.ipc['desk:restart']({ sender: {}, senderFrame: { url: `${ORIGIN}/` } }), rs.did], [false, false, false, []]);
t('DS-1983 AC2 once the server has gone, the app opens again and quits, never exits', [await rs.e.ipc['desk:restart'](from(rs.w)), rs.did], [true, AGAIN]);
t('DS-1983 a second ask while it quits does nothing', [await rs.e.ipc['desk:restart'](from(rs.w)), rs.did.length], [false, 2]);
rs = await restartable(['one', 'two'], ['electron', '.', '--desk-restarted', 'desk://inbox']);
t('DS-1983 AC2 a server already back as a new run counts as gone; the arguments keep no old link or mark',
  [await rs.e.ipc['desk:restart'](from(rs.w)), rs.did[0]], [true, ['relaunch', ['.', '--desk-restarted']]]);
rs = await restartable(['one']);
t('DS-1983 AC8 while the same server still answers, the app stays open and says so', [await rs.e.ipc['desk:restart'](from(rs.w)), rs.did, rs.shell.view], [false, [], 'app']);

// Opened again: the server not answering yet, then answering.
const RE_ARGV = ['/Applications/Desk.app/Contents/MacOS/Desk', '--desk-restarted'];
let reNow = 0;
const reopen = async (up) => {
  const e = fakeElectron({ atLogin: true });
  timers.length = 0;
  const r = run(e.electron, opts({ now: () => reNow, signIn: async (o, tok) => (up() ? signIn(o, tok) : { status: 0 }) }), RE_ARGV);
  e.ready();
  await settle();
  return { e, w: e.windows[0], shell: r.shell };
};
let isUp = false;
let back = await reopen(() => isUp);
t('DS-1983 AC4 opened again before the server answers, the window shows and says Desk is restarting', [back.w.visible, back.w.loads, back.shell.view], [true, ['card:restarting'], 'restarting']);
reNow = 29_000;
await timers.at(-1).fn(); await settle();
t('DS-1983 AC4 it still does at 29 s, its card drawn once, trying again at 30 s', [back.w.loads, timers.at(-1).ms], [['card:restarting'], 1000]);
isUp = true;
await timers.at(-1).fn(); await until(() => back.shell.view === 'app');
t('DS-1983 AC3 the server back, the window signs in by itself and opens Health', [back.w.loads.at(-1), await back.e.ipc['desk:deep-link'](from(back.w))], [`${ORIGIN}/`, '/health']);
isUp = false;
back.w.events['did-fail-load']({}, -102, 'ERR_CONNECTION_REFUSED', `${ORIGIN}/`, true);
t('DS-1983 a later outage is the unreachable card, though the 30 s are not up', back.w.loads.at(-1), 'card:unreachable');
reNow = 0;
back = await reopen(() => false);
reNow = 30_000;
await timers.at(-1).fn(); await settle();
t('DS-1983 AC4 after 30 s with no answer, the unreachable card', [back.w.loads, back.w.query.attempt], [['card:restarting', 'card:unreachable'], '1']);
const reCard = card({ state: 'restarting' });
t('DS-1983 AC4 the card says Desk is restarting, and not that it can\'t reach its server', [reCard.restarting?.includes('Desk is restarting'), 'unreachable' in reCard], [true, false]);

// ---- DS-1995: the window comes on screen with something drawn in it ---------------------------------
// Loads draw nothing by themselves here, and each shell's timers are its own.
async function opening({ answer = 'yes', hidden = false } = {}) {
  const e = fakeElectron({ draws: false });
  const waits = [];
  const signs = { yes: async () => ({ status: 200, cookie: { value: 'c', maxAge: 60 }, loadToken: 'l', boot: 'one' }), refused: async () => ({ status: 0 }), never: () => new Promise(() => {}) };
  const s = createShell(e.electron, opts({ signIn: signs[answer],
    setTimer: (fn, ms) => { const w = { fn, ms, on: true }; waits.push(w); return w; }, clearTimer: (w) => { if (w) w.on = false; } }));
  const w = s.open({ hidden });
  await settle();
  const pass = (ms) => { const x = waits.find((y) => y.on && y.ms === ms); if (x) { x.on = false; x.fn(); } return !!x; };
  return { e, w, shell: s, pass, frame: () => e.ipc['desk:first-frame'](from(w)) };
}
let o = await opening();
t('DS-1995 AC1 the window is made hidden, and stays so while its page loads', [o.w.opts.show, o.w.visible, o.w.loads], [false, false, [`${ORIGIN}/`]]);
o.w.events['ready-to-show']();
t('DS-1995 AC1 ready-to-show on the server\'s page, its root still empty, does not show it', o.w.visible, false);
o.shell.open();
t('DS-1995 AC1 nor does opening it again meanwhile, as macOS does on a launch', o.w.visible, false);
t('DS-1995 only the window\'s own page can say it is drawn', [await o.e.ipc['desk:first-frame'](from(o.w, 'https://evil.example/')), await o.e.ipc['desk:first-frame']({ sender: {}, senderFrame: { url: `${ORIGIN}/` } }), o.w.visible], [false, false, false]);
t('DS-1995 AC1 the page\'s first frame shows it, in front, and ends the wait', [await o.frame(), o.w.visible, o.w.focused, o.pass(600)], [true, true, 1, false]);
o.w.events.close({ preventDefault: () => {} });
await o.frame();
t('DS-1995 a frame drawn after the window was closed does not bring it back', o.w.visible, false);
o.shell.open();
t('DS-1995 AC4 opened again from the Dock, it shows at once, its page already drawn', [o.w.visible, o.w.loads.length], [true, 1]);
o.w.events.closed();
const o2 = o.shell.open();
t('DS-1995 AC4 a new window after one that is gone waits for its own first frame', [o2 === o.w, o2.visible], [false, false]);

o = await opening({ answer: 'refused' });
t('DS-1995 AC2 with nothing listening, the unreachable card loads', [o.w.loads, o.w.visible], [['card:unreachable'], false]);
o.w.events['ready-to-show']();
t('DS-1995 AC2 and shows the window once it is drawn', o.w.visible, true);
o = await opening({ answer: 'never' });
t('DS-1995 AC2 a server that takes the sign-in and never answers has loaded nothing', o.w.loads, []);
t('DS-1995 AC2 at 600 ms it gets the unreachable card', [o.pass(600), o.w.loads, o.w.query?.attempt], [true, ['card:unreachable'], '1']);
t('DS-1995 AC2 and by 900 ms the window shows, drawn or not', [o.w.visible, o.pass(300), o.w.visible], [false, true, true]);
o = await opening();
t('DS-1995 AC2 a page that is late keeps loading, with no card, and shows at 900 ms', [o.pass(600), o.pass(300), o.w.loads, o.w.visible], [true, true, [`${ORIGIN}/`], true]);

o = await opening({ hidden: true });
await o.frame();
t('DS-1995 AC3 opened hidden at login, its first frame does not show it, and no limit runs', [o.w.visible, o.pass(600)], [false, false]);
o.shell.open();
t('DS-1995 AC3 until it is opened, which shows it at once', o.w.visible, true);
o = await opening({ hidden: true });
o.shell.open();
t('DS-1995 AC3 opened before that frame is drawn, it waits for it', [o.w.visible, await o.frame(), o.w.visible], [false, true, true]);

// ---- DS-2028: opened hidden, to be measured (desk/bin/desk-app-check.mjs) ----------------------------
const M_DATA = join(T, 'measured'), M_ND = join(T, 'measured-notifier');
const me = fakeElectron();
const meRun = run(me.electron, opts({ notifierDir: M_ND }), ['/Applications/Desk.app/Contents/MacOS/Desk', `--desk-measure=${M_DATA}`]);
t('DS-2028 AC7 it takes a data folder of its own, and no place in the Dock, before it asks whether Desk is open', me.own, [['userData', M_DATA], 'accessory', 'lock']);
me.ready();
await until(() => meRun.shell?.view === 'app');
const mw = me.windows[0];
t('DS-2028 AC7 it signs in as a copy being measured', signedAs, { measure: true });
t('DS-2028 AC7 its window signs in and draws, and never shows or takes focus', [mw.loads, mw.visible, mw.focused, me.windows.length], [[`${ORIGIN}/`], false, 0, 1]);
t('DS-2028 AC1 at 1440x900, drawn as if on screen', [mw.opts.width, mw.opts.height, mw.opts.useContentSize, mw.opts.webPreferences.backgroundThrottling], [1440, 900, true, false]);
t('DS-2028 AC7 no menu-bar icon, no hotkey, no claim on desk:// links, no notifier, and nothing that brings it forward',
  [me.trays.length, Object.keys(me.shortcuts), me.electron.app.schemes, existsSync(M_ND), ['activate', 'open-url', 'second-instance'].filter((e) => me.appEvents[e])], [0, [], [], false, []]);
const asks = (method, path, scheme = ORIGIN) => { let out = null; me.asking().fn({ method, url: `${scheme}${path}` }, (r) => { out = r.cancel; }); return out; };
t('DS-2028 AC8 every request but a read is refused, on the server\'s http and socket addresses', [me.asking().filter.urls, ['POST', 'PUT', 'PATCH', 'DELETE'].map((m) => asks(m, '/api/asks')), asks('GET', '/api/terminals', ORIGIN.replace('http', 'ws'))],
  [[`${ORIGIN}/*`, `${ORIGIN.replace('http', 'ws')}/*`], [true, true, true, true], true]);
t('DS-2028 AC8 so is the Inbox read that records what has shipped, and no other read is', [asks('GET', '/api/inbox?settle=1'), asks('GET', '/api/inbox?settle=0'), asks('GET', '/api/snapshot'), asks('HEAD', '/')], [true, false, false, false]);
t('DS-2028 AC8 nor does the app itself do anything the page asks that would change something',
  [await me.ipc['desk:prefs-set'](from(mw), { openAtLogin: 'on' }), await me.ipc['desk:restart'](from(mw)), await me.ipc['desk:notify'](from(mw), { title: 'x' }), await me.ipc['desk:open-external'](from(mw), 'https://github.com/x'), me.loginItems, me.notes, me.opened], [false, false, false, false, [], [], []]);
me.ipc['desk:badge'](from(mw), 3);
t('DS-2028 AC6 the Dock badge is still set, so it can be read', me.badges.at(-1), '3');
const meNone = ['--desk-measure', '--desk-measure=', '--desk-measure=here'].map((a) => { const e = fakeElectron(); return [run(e.electron, opts(), ['Desk', a]), e.quits(), e.own, e.windows.length]; });
t('DS-2028 AC7 with no folder of its own it quits, before it can reach the open Desk', meNone, Array(3).fill([null, 1, [], 0]));
t('DS-2028 opened as ever, Desk refuses no request', f.asking(), null);

// ---- the package Desk.app is built from ----------------------------------------------------------
const pkg = JSON.parse(readFileSync(join(SHELL, 'package.json'), 'utf8'));
t('the bundle identifier and name are fixed', [pkg.build.appId, pkg.build.productName, pkg.main], ['com.desk-skills.desk', 'Desk', 'main.mjs']);
t('every file the app loads is packaged', ['main.mjs', 'app.mjs', 'preload.cjs', 'status.html', 'status.js'].every((x) => pkg.build.files.includes(x)), true);
t('DS-1878 the package includes the templates and specifies the Dock icon',
  [pkg.build.files.includes('brand/*.png'), pkg.build.mac.icon], [true, 'brand/Desk.icns']);
t('the Electron major is pinned', /^\^\d+\.\d+\.\d+$/.test(pkg.devDependencies.electron), true);
t('DS-735 AC5 the package declares the desk scheme, which electron-builder writes into Info.plist', pkg.build.protocols?.flatMap((p) => p.schemes), ['desk']);

await stopServer();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
