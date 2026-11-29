// Desk.app's main process, with Electron passed in so the tests drive it with stubs. It opens one
// window on the desk-ui server and signs it in itself: it reads the token file, posts it to
// /api/auth/exchange, and keeps the session cookie only in the window's own session store. The
// per-load token is added to the window's requests to the server here, so the page never holds it.
// A refusal signs in again once; a refusal straight after that shows the not-signed-in card until the
// token file changes or the server restarts. A server that does not answer shows the unreachable card
// and is tried again every few seconds.
// The window is sandboxed with no Node, never leaves the server, opens no other window, and the page
// can ask only for the preload's badge, notify, openExternal, onDeepLink, startServer and the app's
// own preferences (prefs, setPref). Closing it hides it; quitting closes it.
// The menu-bar icon and ⌃⌥D open the glance (screen-spec §12): a popover window on the same server
// page at /?view=tray, as sandboxed, which may ask only for trayOpen (Desk's window to the front, on
// an Inbox route), trayStart (start the server's job) and trayClose, and read the preferences. The
// Dock badge shows the count the page sends while Show dock badge is on; Open at login is a login item
// that starts Desk with its window hidden.
import { request } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'http://127.0.0.1:4823';
export const PARTITION = 'persist:desk';
export const RETRY_MS = 5000;
export const UI_JOB = 'com.desk-skills.ui';
// The glance (screen-spec §12): the popover's size, its page, and the global hotkey.
export const HOTKEY = 'Control+Alt+D';
export const POPOVER = { width: 320, height: 360 };
export const TRAY_PAGE = '/?view=tray';
// The screens the popover may open Desk's window on: the Inbox, or one of its items.
const TRAY_ROUTE = /^\/inbox(\/[^\s/]+)?$/;
const COOKIE = 'desk_ui';
const LOAD_HEADER = 'X-Desk-Load';

// Where the server keeps its files. install.sh writes the config root and desk home it installed the
// server with into the bundle (desk-paths.json), because Finder and the Dock start Desk.app without
// install.sh's environment; the environment and the defaults are for a run from source.
const expandHome = (p) => p.replace(/^~(?=\/|$)/, homedir());
export function deskPaths(file, env = process.env) {
  let baked = {};
  try { if (file) baked = JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { /* none written */ }
  const pick = (...xs) => expandHome(xs.find((x) => typeof x === 'string' && x));
  return {
    configRoot: pick(baked.configRoot, env.DESK_CONFIG_ROOT, join(homedir(), '.config', 'desk')),
    deskHome: pick(baked.deskHome, env.DESK_HOME, join(homedir(), '.claude', 'desk')),
  };
}
export const tokenFile = (paths = deskPaths()) => join(paths.configRoot, 'ui-token');
export function readToken(file = tokenFile()) {
  try { return readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}
// The checkout install.sh last ran from, for the not-signed-in card's command.
export function checkout(paths = deskPaths()) {
  try {
    const from = JSON.parse(readFileSync(join(paths.deskHome, 'installed.json'), 'utf8')).from;
    return typeof from === 'string' && from ? from.replace(homedir(), '~') : null;
  } catch { return null; }
}

// `desk_ui=<id>; HttpOnly; ...; Max-Age=<s>` -> { value, maxAge }, or null for any other cookie.
export function parseCookie(header) {
  const [pair, ...attrs] = String(header).split(';').map((s) => s.trim());
  const i = pair.indexOf('=');
  if (i < 1 || pair.slice(0, i) !== COOKIE) return null;
  const age = attrs.map((a) => /^max-age=(\d+)$/i.exec(a)).find(Boolean);
  return { value: pair.slice(i + 1), maxAge: age ? Number(age[1]) : null };
}

// The run of the server that answered: its X-Desk-Boot header, '' from a server that names none.
// Node's headers are lower-cased; Electron's keep the server's case and come as arrays.
export function bootIn(headers = {}) {
  const k = Object.keys(headers ?? {}).find((h) => h.toLowerCase() === 'x-desk-boot');
  return String([].concat(k ? headers[k] : [])[0] ?? '');
}

// The sign-in exchange -> { status, cookie, loadToken, boot }; status 0 when nothing answers.
export function exchange(origin, token, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ token });
    const req = request(`${origin}/api/auth/exchange`, {
      method: 'POST', timeout: timeoutMs,
      headers: { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let loadToken = null;
        try { loadToken = JSON.parse(Buffer.concat(chunks).toString('utf8')).loadToken ?? null; } catch { /* not JSON */ }
        const cookie = [].concat(res.headers['set-cookie'] ?? []).map(parseCookie).find(Boolean) ?? null;
        resolve({ status: res.statusCode, cookie, loadToken, boot: bootIn(res.headers) });
      });
      res.on('error', () => resolve({ status: 0 }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0 }));
    req.end(body);
  });
}

// Which run of the server answers on its address (a string), or null when nothing answers.
export function serverBoot(origin, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const req = request(`${origin}/`, { method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(bootIn(res.headers));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));
    req.end();
  });
}

// A Jira site row (`acme.atlassian.net`, or with a scheme) -> its host, or null for none.
export function siteHost(site) {
  const s = String(site ?? '').trim();
  if (!s || /^none$/i.test(s)) return null;
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).host || null; } catch { return null; }
}
// The Jira site of every configured repo, read by the desk-env the server was installed with.
export async function jiraSites(paths = deskPaths(), envFile = join(paths.deskHome, 'bin', 'desk-env.mjs')) {
  try {
    const env = await import(pathToFileURL(envFile).href);
    return env.configuredRepos(paths.configRoot).map((r) => siteHost(env.repoConfigValue(r.slug, 'jira-site', paths.configRoot))).filter(Boolean);
  } catch { return []; }
}
// The URL the page may open in the Mac's browser: https on github.com or a configured Jira site, with
// no credentials in it. Anything else is null.
export async function externalUrl(raw, sites = async () => []) {
  if (typeof raw !== 'string') return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (u.host === 'github.com') return u.href;
  return (await sites()).includes(u.host) ? u.href : null;
}
// The app's own display preferences (screen-spec §9.2), in Electron's userData folder: outside desk's
// state, and written by no desk command. The window owns the choices and their defaults
// (desk/ui/src/color-scheme.js): this file keeps a known key's one-word value, and a missing or
// unreadable file reads as nothing, which the window shows as the defaults, with no error.
export const PREF_KEYS = ['theme', 'density', 'openAtLogin', 'dockBadge'];
const word = (v) => typeof v === 'string' && /^[a-z][a-z-]{0,31}$/.test(v);
const pick = (raw) => Object.fromEntries(PREF_KEYS.filter((k) => word(raw?.[k])).map((k) => [k, raw[k]]));
export function readPrefs(file) {
  try { return pick(JSON.parse(readFileSync(file, 'utf8'))); } catch { return {}; }
}
// One choice changed -> the preferences as saved, or null for a key it does not keep or a value that is not a word.
export function writePrefs(file, change) {
  const keys = change && typeof change === 'object' && !Array.isArray(change) ? Object.keys(change) : [];
  if (!keys.length || keys.some((k) => !PREF_KEYS.includes(k) || !word(change[k]))) return null;
  const next = { ...readPrefs(file), ...Object.fromEntries(keys.map((k) => [k, change[k]])) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return next;
}

// Starts the desk-ui server's launchd job if it is not running; a running one is left alone.
export const startJob = () => new Promise((resolve) => {
  execFile('launchctl', ['kickstart', `gui/${process.getuid()}/${UI_JOB}`], { timeout: 5000 }, () => resolve());
});
const text = (s, max) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, max) : null);

const quiet = (p) => { Promise.resolve(p).catch(() => {}); }; // a load another one replaced; did-fail-load reports real failures

export function createShell(electron, {
  origin = ORIGIN, preload, page, paths = deskPaths(), token = () => readToken(tokenFile(paths)), signIn = exchange,
  install = () => checkout(paths), probe = serverBoot, jira = () => jiraSites(paths), kick = startJob,
  watch = (fn) => watchFile(tokenFile(paths), { interval: 2000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) fn(); }),
  retryMs = RETRY_MS, setTimer = setTimeout, clearTimer = clearTimeout,
  prefsFile = () => join(electron.app.getPath('userData'), 'preferences.json'),
} = {}) {
  const { BrowserWindow, session, ipcMain, app, Notification } = electron;
  const ses = session.fromPartition(PARTITION);
  let win = null, view = null, load = null, timer = null, attempt = 0;
  let pop = null;          // the menu-bar popover's window, once opened
  let popWaiting = false;  // the popover is on a card, not the server's page: it reads again once the server answers
  let count = null;        // the needs-you count the page last sent, for the Dock badge
  let quitting = false;    // closing the window hides it, until the app quits
  let refusedToken = null; // the token the server refused at sign-in: not tried again until it changes
  let cardBoot = null;     // the run of the server the not-signed-in card is for: a new run gets one more try
  let signedBoot = null;   // the run of the server the window signed in to
  let fresh = false;       // signed in, and nothing from the server has succeeded since

  const fromServer = (url) => { try { return new URL(url).origin === origin; } catch { return false; } };
  const ours = (e) => !!win && e?.sender === win.webContents;
  const fromPage = (e) => ours(e) && fromServer(e.senderFrame?.url);
  const fromPop = (e) => !!pop && e?.sender === pop.webContents;
  const prefs = () => readPrefs(prefsFile());
  // The Dock badge: the count, or none at 0 or while Settings · App's Show dock badge is off.
  const showBadge = () => app?.dock?.setBadge(count && prefs().dockBadge !== 'off' ? String(count) : '');
  ipcMain.handle('desk:badge', (e, n) => {
    if (!fromPage(e) || !Number.isSafeInteger(n) || n < 0) return false;
    count = n;
    showBadge();
    return true;
  });
  ipcMain.handle('desk:notify', (e, note) => {
    const title = text(note?.title, 120);
    if (!fromPage(e) || !title || !Notification?.isSupported?.()) return false;
    new Notification({ title, body: text(note?.body, 500) ?? '' }).show();
    return true;
  });
  ipcMain.handle('desk:open-external', async (e, url) => {
    const to = fromPage(e) ? await externalUrl(url, jira) : null;
    if (!to) return false;
    await electron.shell.openExternal(to);
    return true;
  });
  // Settings · App: read and change the app's own preferences. A file that can't be written is false.
  // The popover reads them too, for its theme. Open at login and Show dock badge take effect at once.
  ipcMain.handle('desk:prefs-get', (e) => (fromPage(e) || (fromPop(e) && fromServer(e.senderFrame?.url)) ? prefs() : null));
  ipcMain.handle('desk:prefs-set', (e, change) => {
    if (!fromPage(e)) return false;
    let next;
    try { next = writePrefs(prefsFile(), change); } catch { return false; }
    if (!next) return false;
    if ('dockBadge' in change) showBadge();
    if ('openAtLogin' in change) app?.setLoginItemSettings?.({ openAtLogin: next.openAtLogin === 'on', openAsHidden: true });
    return next;
  });
  // The unreachable card's Try now: start the server's job if it is down, and connect at once.
  ipcMain.handle('desk:start-server', async (e) => {
    if (!ours(e) || view !== 'unreachable') return false;
    await kick();
    connect();
    return true;
  });

  // The per-load token goes on the window's own requests to the server while it shows the server's page.
  // A frame already gone throws on .url, and counts as not the server's. The change stream also gets
  // the app's Origin, which the server requires there and a same-origin GET does not carry.
  const frameOk = (d) => { try { return !d.frame || fromServer(d.frame.url); } catch { return false; } };
  const isStream = (url) => { try { return new URL(url).pathname === '/api/events'; } catch { return false; } };
  ses.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (d, done) => {
    const requestHeaders = Object.fromEntries(Object.entries(d.requestHeaders ?? {}).filter(([k]) => k.toLowerCase() !== LOAD_HEADER.toLowerCase()));
    const mine = (w) => !!w && d.webContentsId === w.webContents.id;
    if (load && view === 'app' && (mine(win) || mine(pop)) && frameOk(d)) {
      requestHeaders[LOAD_HEADER] = load;
      if (isStream(d.url)) {
        for (const k of Object.keys(requestHeaders)) if (k.toLowerCase() === 'origin') delete requestHeaders[k];
        requestHeaders.Origin = origin;
      }
    }
    done({ requestHeaders });
  });
  // No camera, microphone, location or web notifications: only the cards' Copy buttons' clipboard write.
  const allowed = (perm) => perm === 'clipboard-sanitized-write';
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => allowed(perm));

  function show(state, extra = {}) {
    view = state;
    if (win) quiet(win.loadFile(page, { query: { state, ...extra } }));
  }
  function unreachable() {
    refusedToken = null; // the server that comes back is a new one: its refusal is worth one more try
    attempt += 1;
    show('unreachable', { attempt: String(attempt), retry: String(Math.round(retryMs / 1000)) });
    clearTimer(timer);
    timer = setTimer(connect, retryMs);
  }
  // The not-signed-in card watches the server: one that stops answering gets the unreachable card, and
  // one that restarted (a new X-Desk-Boot) gets one more sign-in.
  function signedOut(boot) {
    cardBoot = boot;
    const from = install();
    show('signed-out', from ? { checkout: from } : {});
    clearTimer(timer);
    timer = setTimer(watchServer, retryMs);
    popReads();
  }
  // A popover waiting on the server reads again once the server answers, signed in or not, rather than
  // the server-down card staying up with Start it spent.
  function popReads() {
    if (popWaiting && pop?.isVisible()) { popWaiting = false; popLoad(pop); }
  }
  // The server's tray page, signed in. Signed out, the server answers its pages with a plain-text 401,
  // so the popover shows the shell's own card, with Open Desk, and reads the server once the window signs in.
  function popLoad(p) {
    if (view === 'signed-out') { popWaiting = true; quiet(p.loadFile(page, { query: { state: 'tray-signed-out' } })); }
    else quiet(p.loadURL(`${origin}${TRAY_PAGE}`));
  }
  async function watchServer() {
    timer = null;
    if (view !== 'signed-out') return;
    const boot = await probe(origin);
    if (view !== 'signed-out' || timer) return;
    if (boot === null) return unreachable();
    if (boot !== cardBoot) { refusedToken = null; return connect(); }
    timer = setTimer(watchServer, retryMs);
  }

  let busy = null;
  function connect() {
    clearTimer(timer); timer = null;
    busy ??= (async () => {
      const t = token();
      if (!t || t === refusedToken) {
        // Nothing to sign in with: which card depends on whether the server answers.
        const boot = await probe(origin);
        if (!win) return;
        return boot === null ? unreachable() : signedOut(boot);
      }
      const r = await signIn(origin, t);
      if (!win) return;
      if (r.status === 0) return unreachable();
      if (r.status !== 200 || !r.cookie || !r.loadToken) { refusedToken = t; return signedOut(r.boot ?? ''); }
      const cookie = { url: origin, name: COOKIE, value: r.cookie.value, path: '/', httpOnly: true, sameSite: 'strict' };
      if (r.cookie.maxAge) cookie.expirationDate = Date.now() / 1000 + r.cookie.maxAge;
      await ses.cookies.set(cookie);
      if (!win) return;
      load = r.loadToken; signedBoot = r.boot ?? ''; attempt = 0; fresh = true; view = 'app';
      quiet(win.loadURL(`${origin}/`));
      popReads();
    })().catch(() => { if (win) unreachable(); }).finally(() => { busy = null; });
    return busy;
  }

  // Every answer from the server to this window: a refusal signs in again, once. A refusal before
  // anything succeeded is the same server refusing the new session, unless the server restarted since.
  ses.webRequest.onCompleted({ urls: [`${origin}/*`] }, (d) => {
    if (view !== 'app') return;
    if (d.statusCode === 401) {
      const boot = bootIn(d.responseHeaders);
      if (fresh && boot === signedBoot) { refusedToken = token(); load = null; signedOut(boot); } else connect();
    } else if (d.statusCode < 400) fresh = false;
  });
  watch(() => { if (view === 'signed-out') connect(); });

  const webPreferences = { partition: PARTITION, preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false };
  // A page never leaves the server and opens no window; GitHub and Jira go through openExternal.
  function harden(w) {
    const stay = (e, url) => { if (!fromServer(e?.url ?? url)) e.preventDefault(); };
    w.webContents.on('will-navigate', stay);
    w.webContents.on('will-redirect', stay);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  // `hidden`: opened at login, the window starts hidden behind the menu-bar icon (Settings · App).
  function open({ hidden = false } = {}) {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return win; }
    win = new BrowserWindow({
      width: 1280, height: 820, minWidth: 900, minHeight: 600, title: 'Desk', backgroundColor: '#09090b', show: !hidden,
      // The page draws the 40 px title bar; the traffic lights sit in its left end.
      titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 },
      webPreferences,
    });
    harden(win);
    // -3 is a load that another navigation replaced, not a failure.
    win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => { if (isMain && code !== -3 && fromServer(url)) unreachable(); });
    // Closing the window hides it, so it stays signed in and keeps the Dock badge and the popover
    // current; Open Desk brings it back where it was. Quitting closes it.
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
    win.on('closed', () => { win = null; view = null; clearTimer(timer); timer = null; });
    connect();
    return win;
  }
  app?.on?.('before-quit', () => { quitting = true; });

  // ---- the glance: the menu-bar popover (screen-spec §12) --------------------------------------
  let hiddenAt = 0; // a click on the icon that also blurred the open popover closes it, not reopens it
  function popover() {
    if (pop) return pop;
    pop = new BrowserWindow({
      ...POPOVER, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Desk', backgroundColor: '#09090b', webPreferences,
    });
    harden(pop);
    // Nothing kept to show with the server down: the shell's own card says so, with Start it.
    pop.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
      if (isMain && code !== -3 && fromServer(url)) { popWaiting = true; quiet(pop?.loadFile(page, { query: { state: 'tray-down' } })); }
    });
    pop.on('blur', () => { hiddenAt = Date.now(); pop?.hide(); });
    pop.on('closed', () => { pop = null; });
    return pop;
  }
  // Under the menu-bar icon, or where the screen puts it when the icon has no place (the hotkey alone).
  function place(p, bounds) {
    if (!bounds?.width) { p.center?.(); return; }
    p.setPosition(Math.round(bounds.x + bounds.width / 2 - POPOVER.width / 2), Math.round(bounds.y + bounds.height + 4));
  }
  // Each time it opens it reads afresh: the page asks the server for the snapshot and the list.
  function showPopover() {
    const p = popover();
    popLoad(p);
    place(p, tray?.getBounds?.());
    p.show();
    p.focus();
    return p;
  }
  function togglePopover() {
    if (pop?.isVisible()) { pop.hide(); return null; }
    if (Date.now() - hiddenAt < 300) return null;
    return showPopover();
  }
  // A row, Answer next and Open Desk: the window to the front, on `route` where one is named.
  ipcMain.handle('desk:tray-open', (e, route) => {
    if (!fromPop(e) || (route != null && (typeof route !== 'string' || !TRAY_ROUTE.test(route)))) return false;
    pop.hide();
    const fresh = !win;
    const w = open();
    if (route) {
      const send = () => w.webContents.send('desk:deep-link', route);
      if (fresh) w.webContents.once?.('did-finish-load', send); else send();
    }
    return true;
  });
  // Start it: the server's job, then a sign-in. The job takes a moment to listen, so the window's
  // sign-in retries until it answers, and the popover reads again once it has.
  ipcMain.handle('desk:tray-start', async (e) => {
    if (!fromPop(e)) return false;
    popWaiting = true;
    await kick();
    if (!win) open({ hidden: true }); else await connect();
    return true;
  });
  ipcMain.handle('desk:tray-close', (e) => { if (!fromPop(e)) return false; pop.hide(); return true; });

  // The menu-bar icon and ⌃⌥D both open the popover. The icon is the needs-you glyph, drawn as text.
  let tray = null;
  if (electron.Tray && electron.nativeImage) {
    tray = new electron.Tray(electron.nativeImage.createEmpty());
    tray.setTitle?.('◆');
    tray.setToolTip?.('Desk');
    tray.on('click', togglePopover);
  }
  const hotkey = electron.globalShortcut?.register?.(HOTKEY, togglePopover) ?? false;
  app?.on?.('will-quit', () => electron.globalShortcut?.unregisterAll?.());

  return { open, connect, get view() { return view; }, get hotkey() { return hotkey; }, get popover() { return pop; } };
}

// One copy only: a second launch hands over to the first, whose window comes to the front.
export function run(electron, opts) {
  const { app } = electron;
  if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
  let shell = null;
  const open = () => shell?.open();
  app.on('second-instance', open);
  app.on('activate', open);
  // Started at login (Settings · App's Open at login): the window starts hidden, the menu-bar icon shown.
  const atLogin = () => { try { const s = app.getLoginItemSettings?.(); return !!(s?.wasOpenedAtLogin || s?.wasOpenedAsHidden); } catch { return false; } };
  app.whenReady().then(() => { shell = createShell(electron, opts); shell.open({ hidden: atLogin() }); });
  return { get shell() { return shell; } };
}
