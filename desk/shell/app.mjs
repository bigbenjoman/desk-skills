// Desk.app's main process, with Electron passed in so the tests drive it with stubs. It opens one
// window on the desk-ui server and signs it in itself: it reads the token file, posts it to
// /api/auth/exchange, and keeps the session cookie only in the window's own session store. The
// per-load token is added to the window's requests to the server here, so the page never holds it.
// A refusal signs in again once; a refusal straight after that shows the not-signed-in card until the
// token file changes or the server restarts. A server that does not answer shows the unreachable card
// and is tried again every few seconds.
// The window is sandboxed with no Node, never leaves the server, opens no other window, and the page
// can ask only for the preload's badge, notify, openExternal, onDeepLink, startServer and the app's
// own preferences (prefs, setPref).
import { request } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, statSync, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'http://127.0.0.1:4823';
export const PARTITION = 'persist:desk';
export const RETRY_MS = 5000;
export const UI_JOB = 'com.desk-skills.ui';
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
// Settings · Notifications is kept the same way, as the window sends it: an object, whose fields its
// readers (the window, and the supervisor's desk/bin/notify-sender.mjs) check for themselves.
export const PREF_KEYS = ['theme', 'density', 'notifications'];
const word = (v) => typeof v === 'string' && /^[a-z][a-z-]{0,31}$/.test(v);
const NOTIFY_MAX = 16 * 1024;
// Settings · Notifications -> the value kept, or null for one that is not a small plain object.
function notifyPref(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  try { const s = JSON.stringify(v); return s.length <= NOTIFY_MAX ? JSON.parse(s) : null; } catch { return null; }
}
const valueOf = (k, v) => (k === 'notifications' ? notifyPref(v) : word(v) ? v : null);
const pick = (raw) => Object.fromEntries(PREF_KEYS.map((k) => [k, valueOf(k, raw?.[k])]).filter(([, v]) => v != null));
export function readPrefs(file) {
  try { return pick(JSON.parse(readFileSync(file, 'utf8'))); } catch { return {}; }
}
// One choice changed -> the preferences as saved, or null for a key it does not keep or a value not of its shape.
export function writePrefs(file, change) {
  const keys = change && typeof change === 'object' && !Array.isArray(change) ? Object.keys(change) : [];
  if (!keys.length || keys.some((k) => !PREF_KEYS.includes(k) || valueOf(k, change[k]) == null)) return null;
  const next = { ...readPrefs(file), ...Object.fromEntries(keys.map((k) => [k, valueOf(k, change[k])])) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return next;
}

// Desk as the notifier (desktop architecture §8): while it runs it writes notifier.json, { pid, at,
// read }, every BEAT_MS, and shows each line the supervisor appends to notify-outbox.jsonl, { key,
// title, body, route, at }, as a native notification whose click opens the window on `route`. `read` is
// how far into the outbox it has shown. On quit the heartbeat says so; then, or once a crashed Desk's
// heartbeat is stale, the supervisor shows what Desk had not read and the next ones itself, and records
// in outbox-taken.json how far it took the outbox, which Desk starts from when it is back.
export const BEAT_MS = 30 * 1000;
export const OUTBOX_POLL_MS = 2000;
export const ROUTE = /^\/[A-Za-z0-9/_.%:-]{0,300}$/;
// The whole lines of the outbox from byte `from` on -> { entries, end }; a shorter file starts again at 0.
export function readOutbox(dir, from = 0) {
  let buf;
  try { buf = readFileSync(join(dir, 'notify-outbox.jsonl')); } catch { return { entries: [], end: 0 }; }
  const start = from > buf.length ? 0 : from;
  const last = buf.lastIndexOf(0x0a);
  if (last < start) return { entries: [], end: start };
  const entries = buf.subarray(start, last).toString('utf8').split('\n').flatMap((l) => {
    try { const e = JSON.parse(l); return e && typeof e === 'object' ? [e] : []; } catch { return []; }
  });
  return { entries, end: last + 1 };
}
const outboxSize = (dir) => { try { return statSync(join(dir, 'notify-outbox.jsonl')).size; } catch { return 0; } };
const processAlive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Whether a supervisor is taking the outbox now: outbox-taken.lock exists and the pid in it is running,
// or it has no pid yet and was made under a minute ago (desk/bin/dir-lock.mjs's rule). A lock a dead
// supervisor left is not held: the next supervisor to take it clears it, and Desk reads meanwhile.
export function outboxTaken(dir, isAlive = processAlive, wallNow = Date.now()) {
  const lock = join(dir, 'outbox-taken.lock');
  let made;
  try { made = statSync(lock).mtimeMs; } catch { return false; }
  let pid = null;
  try { pid = Number(readFileSync(join(lock, 'pid'), 'utf8').trim()) || null; } catch { /* not written yet */ }
  return pid ? isAlive(pid) : wallNow - made < 60_000;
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
  notifierDir = null, every = setInterval, now = Date.now, pid = process.pid, isAlive = processAlive,
} = {}) {
  const { BrowserWindow, session, ipcMain, app, Notification } = electron;
  const ses = session.fromPartition(PARTITION);
  let win = null, view = null, load = null, timer = null, attempt = 0;
  let pageReady = false;   // the server's page has finished loading in the window
  let pending = null;      // the route a clicked notification opens once the page is ready
  let refusedToken = null; // the token the server refused at sign-in: not tried again until it changes
  let cardBoot = null;     // the run of the server the not-signed-in card is for: a new run gets one more try
  let signedBoot = null;   // the run of the server the window signed in to
  let fresh = false;       // signed in, and nothing from the server has succeeded since

  const fromServer = (url) => { try { return new URL(url).origin === origin; } catch { return false; } };
  const ours = (e) => !!win && e?.sender === win.webContents;
  const fromPage = (e) => ours(e) && fromServer(e.senderFrame?.url);
  ipcMain.handle('desk:badge', (e, n) => {
    if (!fromPage(e) || !Number.isSafeInteger(n) || n < 0) return false;
    app?.dock?.setBadge(n ? String(n) : '');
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
  ipcMain.handle('desk:prefs-get', (e) => (fromPage(e) ? readPrefs(prefsFile()) : null));
  ipcMain.handle('desk:prefs-set', (e, change) => {
    if (!fromPage(e)) return false;
    try { return writePrefs(prefsFile(), change) ?? false; } catch { return false; }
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
    if (load && view === 'app' && win && d.webContentsId === win.webContents.id && frameOk(d)) {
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
    pageReady = false;
    if (win) quiet(win.loadFile(page, { query: { state, ...extra } }));
  }
  // A clicked notification: the window to the front, then on its route once the app's page is showing.
  function deliver() {
    if (!pending || !win || view !== 'app' || !pageReady) return;
    win.webContents.send('desk:deep-link', pending);
    pending = null;
  }
  function goTo(route) {
    pending = ROUTE.test(route ?? '') ? route : '/inbox';
    open();
    deliver();
  }
  const kept = new Set(); // a notification is held until clicked or closed, or its click is lost
  function showNative(e) {
    const title = text(e?.title, 120);
    if (!title || !Notification?.isSupported?.()) return;
    const n = new Notification({ title, body: text(e.body, 500) ?? '' });
    kept.add(n);
    n.on?.('click', () => { kept.delete(n); goTo(e.route); });
    n.on?.('close', () => kept.delete(n));
    n.show();
  }
  if (notifierDir) {
    let read = null;
    try { const b = JSON.parse(readFileSync(join(notifierDir, 'notifier.json'), 'utf8')); if (Number.isSafeInteger(b?.read) && b.read >= 0) read = b.read; } catch { /* first run */ }
    read ??= outboxSize(notifierDir);
    let beatAt = -Infinity;
    const beat = (quit = false) => {
      beatAt = now();
      try {
        mkdirSync(notifierDir, { recursive: true });
        const file = join(notifierDir, 'notifier.json');
        writeFileSync(`${file}.tmp`, `${JSON.stringify({ pid, at: new Date(now()).toISOString(), read, ...(quit ? { quit: true } : {}) })}\n`);
        renameSync(`${file}.tmp`, file);
      } catch { /* the supervisor finds it stale and shows its own */ }
    };
    // How far the supervisor showed what Desk had not, while its heartbeat was stale (desk/bin/notify-sender.mjs flushUnread).
    const taken = () => { try { const n = JSON.parse(readFileSync(join(notifierDir, 'outbox-taken.json'), 'utf8'))?.end; return Number.isSafeInteger(n) ? n : 0; } catch { return 0; } };
    // A fresh heartbeat first, and nothing read while a live supervisor holds outbox-taken.lock: so the
    // supervisor either sees Desk is back or Desk waits for it, and one line is shown by one of them.
    // Every unread line shows, however old: one the supervisor has not taken is one nobody showed.
    const drain = () => {
      if (now() - beatAt >= BEAT_MS) beat();
      if (outboxTaken(notifierDir, isAlive)) return;
      const t = taken();
      if (t > read && t <= outboxSize(notifierDir)) read = t;
      const { entries, end } = readOutbox(notifierDir, read);
      if (end === read) return;
      read = end;
      for (const e of entries) showNative(e);
      beat();
    };
    beat();
    drain();
    every(beat, BEAT_MS);
    every(drain, OUTBOX_POLL_MS);
    app?.on?.('will-quit', () => beat(true));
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
      load = r.loadToken; signedBoot = r.boot ?? ''; attempt = 0; fresh = true; view = 'app'; pageReady = false;
      quiet(win.loadURL(`${origin}/`));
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

  function open() {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return win; }
    win = new BrowserWindow({
      width: 1280, height: 820, minWidth: 900, minHeight: 600, title: 'Desk', backgroundColor: '#09090b',
      // The page draws the 40 px title bar; the traffic lights sit in its left end.
      titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 },
      webPreferences: { partition: PARTITION, preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false },
    });
    // The page never leaves the server and opens no window; GitHub and Jira go through openExternal.
    const stay = (e, url) => { if (!fromServer(e?.url ?? url)) e.preventDefault(); };
    win.webContents.on('will-navigate', stay);
    win.webContents.on('will-redirect', stay);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // -3 is a load that another navigation replaced, not a failure.
    win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => { if (isMain && code !== -3 && fromServer(url)) unreachable(); });
    win.webContents.on('did-finish-load', () => { if (view === 'app') { pageReady = true; deliver(); } });
    win.on('closed', () => { win = null; view = null; pageReady = false; clearTimer(timer); timer = null; });
    connect();
    return win;
  }
  return { open, connect, goTo, get view() { return view; } };
}

// One copy only: a second launch hands over to the first, whose window comes to the front.
export function run(electron, opts) {
  const { app } = electron;
  if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
  let shell = null;
  const open = () => shell?.open();
  app.on('second-instance', open);
  app.on('activate', open);
  app.whenReady().then(() => { shell = createShell(electron, opts); shell.open(); });
  return { get shell() { return shell; } };
}
