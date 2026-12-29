// Desk.app's main process, with Electron passed in so the tests drive it with stubs. It opens one
// window on the desk-ui server and signs it in itself: it reads the token file, posts it to
// /api/auth/exchange, and keeps the session cookie only in the window's own session store. The
// per-load token is added to the window's requests to the server here, so the page never holds it.
// A refusal signs in again once; a refusal straight after that shows the not-signed-in card until the
// token file changes or the server restarts. A server that does not answer shows the unreachable card
// and is tried again every few seconds.
// The window is sandboxed with no Node, never leaves the server, opens no other window, and the page
// can ask only for the preload's badge, notify, openExternal, onDeepLink, startServer, memory, restart,
// firstFrame and the app's own preferences (prefs, setPref). Closing it hides it; quitting closes it.
// It is made hidden, and comes on screen once its page or card is drawn, or at SHOW_MS if neither is.
// Health's Restart Desk asks the server to restart, then calls restart: once the server has gone, this
// app quits and opens again with RESTARTED among its arguments. That copy opens on Health, and says Desk
// is restarting, in place of the unreachable card, until the server answers or RESTARTING_MS pass.
// A desk:// link opens the window on its route, whether Desk was running or not: the route waits here
// until the server's page asks for it, so a link that arrives while the window starts or signs in is kept.
// The menu-bar icon and ⌃⌥D open the glance (screen-spec §12): a popover window on the same server
// page at /?view=tray, as sandboxed, which may ask only for trayOpen (Desk's window to the front, on
// an Inbox route), trayStart (start the server's job) and trayClose, and read the preferences. The
// Dock badge shows the count the page sends while Show dock badge is on; Open at login is a login item
// that starts Desk with its window hidden. Accessibility support is on from the start, so macOS
// accessibility clients read both windows' controls without VoiceOver running.
import { request } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, statSync, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ORIGIN = 'http://127.0.0.1:4823';
export const PARTITION = 'persist:desk';
export const RETRY_MS = 5000;
export const UI_JOB = 'com.desk-skills.ui';
export const RESTARTED = '--desk-restarted';
export const RESTARTING_MS = 30 * 1000;
// Desk opened to be measured (desk/bin/desk-app-check.mjs), `--desk-measure=<its own data folder>`: one
// hidden window of MEASURE_SIZE, drawn as if on screen. It has no menu-bar icon, hotkey, notifier or Dock
// icon, takes no focus, and refuses whatever would change something, so a Desk already open is untouched.
export const MEASURE = '--desk-measure';
export const MEASURE_SIZE = { width: 1440, height: 900 };
const MEASURE_MS = 60 * 60 * 1000;
// The data folder among a launch's arguments: null without the argument, '' for one that names no absolute path.
const measureDir = (argv) => {
  const arg = [].concat(argv ?? []).find((a) => a === MEASURE || String(a).startsWith(`${MEASURE}=`));
  if (arg == null) return null;
  const dir = arg.slice(MEASURE.length + 1);
  return isAbsolute(dir) ? dir : '';
};
// Whether a request to the server may change something: any but a read, and the Inbox read that also
// records what has shipped (desk/bin/desk-ui.mjs GET /api/inbox?settle=1).
export function changes({ method, url }) {
  if (!['GET', 'HEAD'].includes(String(method).toUpperCase())) return true;
  try { const u = new URL(url); return u.pathname === '/api/inbox' && u.searchParams.get('settle') === '1'; } catch { return true; }
}
// While it says Desk is restarting, how often the window tries the server.
const RESTARTING_RETRY_MS = 1000;
// How long Restart Desk waits for the server it asked to restart to go, and how often it looks. A server
// building a model can take seconds to answer, so only PROBE_MS of silence reads as gone.
const GONE_MS = 10 * 1000, GONE_EVERY_MS = 250, PROBE_MS = 5000;
// How long an opened window may stay off screen waiting for its first frame. A server that has not answered
// the sign-in by CARD_MS gets the unreachable card, so that is what the window shows by SHOW_MS.
export const CARD_MS = 600, SHOW_MS = 900;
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

// The sign-in exchange -> { status, cookie, loadToken, boot }; status 0 when nothing answers. `measure`
// says the app was opened to be measured, so the server signs no other window out for it.
export function exchange(origin, token, { measure = false, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ token, ...(measure ? { measure } : {}) });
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
// The sites the Models screen credits with a link (desk/ui/src/models-catalogue.js CREDIT_SITES). A source's
// address is imported data, so a site opens by being named here and never by being in a snapshot.
export const CREDIT_SITES = ['arena.ai', 'artificialanalysis.ai', 'huggingface.co', 'llamaperf.com'];
// The URL the page may open in the Mac's browser: https on github.com, a credited site or a configured Jira
// site, with no credentials in it. Anything else is null.
export async function externalUrl(raw, sites = async () => []) {
  if (typeof raw !== 'string') return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (u.host === 'github.com' || CREDIT_SITES.includes(u.host)) return u.href;
  return (await sites()).includes(u.host) ? u.href : null;
}
// The app's own display preferences (screen-spec §9.2), in Electron's userData folder: outside desk's
// state, and written by no desk command. The window owns the choices and their defaults
// (desk/ui/src/color-scheme.js): this file keeps a known key's one-word value, and a missing or
// unreadable file reads as nothing, which the window shows as the defaults, with no error.
// Settings · Notifications is kept the same way, as the window sends it: an object, whose fields its
// readers (the window, and the supervisor's desk/bin/notify-sender.mjs) check for themselves.
export const PREF_KEYS = ['theme', 'density', 'openAtLogin', 'dockBadge', 'conversations', 'notifications'];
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

// ---- desk:// links ------------------------------------------------------------------------------
// A link is desk:// followed by one of the app's routes (desktop-architecture.md §10). Anything else,
// or a ticket key that is not shaped like one, opens the Inbox and nothing else.
const SCHEME = 'desk';
const LINK = new RegExp(`^${SCHEME}://([^?#]*)`, 'i');
const INBOX = '/inbox';
// A repo, or a ticket key as the server's ticket page reads one: any id a queue admits (a tracker key,
// a work id, audit.DS-676, a slug), with no `..`.
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const id = (s) => ID.test(s) && !s.includes('..');
const KIND = /^[a-z][a-z0-9-]{0,39}$/;
const kind = (s) => KIND.test(s);
const oneOf = (...xs) => (s) => xs.includes(s);
// Each screen's segments after its name, as [test per segment] alternatives; [] is the screen alone.
const ROUTE_TABLE = {
  inbox: [[], [id, id, kind]],
  repos: [[], [id], [id, oneOf('queue', 'timeline', 'decisions', 'settings')]],
  t: [[id, id], [id, id, oneOf('overview', 'live', 'pr', 'jira', 'cost', 'history')]],
  workers: [[], [id, id]],
  usage: [[]], levers: [[]], health: [[]], decisions: [[]],
  conversations: [[], [id]],
  models: [[], [oneOf('efforts', 'local', 'compare', 'routing', 'performance', 'sources')]],
  // Settings' sections (desk/ui/src/settings.jsx sectionOf).
  settings: [[], [oneOf('app', 'behaviour', 'subscriptions', 'install')], [oneOf('repos'), id]],
};
// desk://<route> -> the route it opens.
export function deepLinkRoute(url) {
  const m = LINK.exec(typeof url === 'string' ? url : '');
  const [name, ...rest] = (m?.[1] ?? '').replace(/\/+$/, '').split('/');
  const shapes = Object.hasOwn(ROUTE_TABLE, name) ? ROUTE_TABLE[name] : [];
  const fits = shapes.some((s) => s.length === rest.length && s.every((ok, i) => ok(rest[i])));
  return fits ? `/${[name, ...rest].join('/')}` : INBOX;
}
// The desk:// link among a launch's arguments, or null: how a link reaches Desk off macOS.
const linkIn = (argv) => [].concat(argv ?? []).find((a) => typeof a === 'string' && LINK.test(a)) ?? null;

const quiet = (p) => { Promise.resolve(p).catch(() => {}); }; // a load another one replaced; did-fail-load reports real failures

export function createShell(electron, {
  origin = ORIGIN, preload, page, paths = deskPaths(), token = () => readToken(tokenFile(paths)), signIn = exchange,
  install = () => checkout(paths), probe = serverBoot, jira = () => jiraSites(paths), kick = startJob,
  watch = (fn) => watchFile(tokenFile(paths), { interval: 2000 }, (cur, prev) => { if (cur.mtimeMs !== prev.mtimeMs) fn(); }),
  retryMs = RETRY_MS, setTimer = setTimeout, clearTimer = clearTimeout,
  prefsFile = () => join(electron.app.getPath('userData'), 'preferences.json'),
  notifierDir = null, every = setInterval, now = Date.now, pid = process.pid, isAlive = processAlive,
  restarted = false, args = process.argv.slice(1), pause = (ms) => new Promise((r) => setTimeout(r, ms)), measure = false,
} = {}) {
  const { BrowserWindow, session, app, Notification } = electron;
  const ses = session.fromPartition(PARTITION);
  // What the page may ask of this app. Measured, it keeps only what reads or counts.
  const MEASURED = new Set(['desk:badge', 'desk:prefs-get', 'desk:first-frame', 'desk:deep-link', 'desk:memory']);
  const ipcMain = { handle: (name, fn) => electron.ipcMain.handle(name, measure && !MEASURED.has(name) ? () => false : fn) };
  if (measure) {
    const urls = [`${origin}/*`, `${origin.replace(/^http/, 'ws')}/*`];
    ses.webRequest.onBeforeRequest({ urls }, (d, done) => done({ cancel: /^ws/i.test(d.url) || changes(d) }));
  }
  let win = null, view = null, load = null, timer = null, attempt = 0;
  let pop = null;          // the menu-bar popover's window, once opened
  let popWaiting = false;  // the popover is on a card, not the server's page: it reads again once the server answers
  let popPage = false;     // the popover holds the server's tray page, which reads again itself each time it is shown
  let count = null;        // the Inbox count the page last sent, for the Dock badge
  let quitting = false;    // closing the window hides it, until the app quits
  let refusedToken = null; // the token the server refused at sign-in: not tried again until it changes
  let cardBoot = null;     // the run of the server the not-signed-in card is for: a new run gets one more try
  let signedBoot = null;   // the run of the server the window signed in to
  let fresh = false;       // signed in, and nothing from the server has succeeded since
  let route = null;        // the route a desk:// link opens, until the server's page takes it
  let listening = false;   // the page now in the window has asked for deep links
  let restarting = false;  // Restart Desk is waiting for the server to go, or this app is quitting for it
  let drawn = false;       // the window has a page or a card drawn, so it can be shown at once
  let wanted = false;      // the window was opened, and is shown once drawn
  let showTimer = null;    // the limit on that wait
  let backBy = restarted ? now() + RESTARTING_MS : 0; // until then, a server that does not answer is restarting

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
  // The server's page has drawn its first frame. ready-to-show cannot say so: it fires on the page's empty
  // root, before the saved copy and the fonts it waits for are in.
  ipcMain.handle('desk:first-frame', (e) => {
    if (!fromPage(e) || view !== 'app') return false;
    reveal();
    return true;
  });
  // The server's page asks for deep links once it can open a route: it takes the one waiting, if any,
  // and later links are sent to it.
  ipcMain.handle('desk:deep-link', (e) => {
    if (!fromPage(e) || view !== 'app') return null;
    listening = true;
    const r = route; route = null;
    return r;
  });
  function deliver() {
    if (!route || !listening || view !== 'app' || !win) return;
    win.webContents.send('desk:deep-link', route);
    route = null;
  }
  // The unreachable card's Try now: start the server's job if it is down, and connect at once.
  ipcMain.handle('desk:start-server', async (e) => {
    if (!ours(e) || view !== 'unreachable') return false;
    await kick();
    connect();
    return true;
  });
  // What this app's processes hold in memory together, in MB. Electron counts each one's in KB.
  ipcMain.handle('desk:memory', (e) => {
    if (!fromPage(e)) return null;
    try { return Math.round(app.getAppMetrics().reduce((kb, p) => kb + p.memory.workingSetSize, 0) / 1024); } catch { return null; }
  });
  // Restart Desk, once the server has accepted its own restart: this app opens again only after that run
  // of the server has gone, so a restart launchd refused leaves the window up, and answers false. It
  // quits rather than exits, so the window closes and the notifier's last heartbeat is written; Electron
  // starts the new copy once this one has exited, when the single-instance lock is free.
  ipcMain.handle('desk:restart', async (e) => {
    if (!fromPage(e) || view !== 'app' || restarting) return false;
    restarting = true;
    const was = signedBoot;
    for (let waited = 0; waited < GONE_MS; waited += GONE_EVERY_MS) {
      if (await probe(origin, PROBE_MS) !== was) {
        app.relaunch({ args: [...args.filter((a) => a !== RESTARTED && !LINK.test(a)), RESTARTED] });
        app.quit();
        return true;
      }
      await pause(GONE_EVERY_MS);
    }
    restarting = false;
    return false;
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
    view = state; listening = false;
    if (win) quiet(win.loadFile(page, { query: { state, ...extra } }));
  }
  // A clicked notification opens its route as the desk:// link to it does: checked by the same table,
  // so one that is not an app route opens the Inbox.
  const routeOf = (to) => deepLinkRoute(`${SCHEME}://${String(to ?? '').replace(/^\/+/, '')}`);
  const goTo = (to) => navigate(routeOf(to));
  const kept = new Set(); // a notification is held until clicked or closed, or its click is lost
  function showNative(e) {
    const title = text(e?.title, 120);
    if (!title || !Notification?.isSupported?.()) return;
    const n = new Notification({ title, body: text(e.body, 500) ?? '' });
    kept.add(n);
    n.on?.('click', () => { kept.delete(n); goTo(e.route); });
    n.on?.('close', () => kept.delete(n));
    n.show();
    preloadRoute(e.route);
  }
  // A window alive on the server's page is told the route a notification shown names, checked as its
  // click is, so it can preload that screen before the click (desk/ui/src/preload.js).
  function preloadRoute(to) {
    if (!listening || view !== 'app' || !win) return;
    const r = routeOf(to);
    if (r) win.webContents.send('desk:preload', r);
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
  const showUnreachable = (n) => show('unreachable', { attempt: String(n), retry: String(Math.round(retryMs / 1000)) });
  function unreachable() {
    refusedToken = null; // the server that comes back is a new one: its refusal is worth one more try
    const left = backBy - now();
    if (left > 0) {
      if (view !== 'restarting') show('restarting');
      clearTimer(timer);
      timer = setTimer(connect, Math.min(left, RESTARTING_RETRY_MS));
      return;
    }
    attempt += 1;
    showUnreachable(attempt);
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
  // Opened before the window has signed in (its sign-in still running), it waits too: the sign-in's end
  // reads it again, onto the tray page or the not-signed-in card, rather than leaving it on that 401.
  function popLoad(p) {
    if (view === 'signed-out') { popWaiting = true; popPage = false; quiet(p.loadFile(page, { query: { state: 'tray-signed-out' } })); return; }
    if (view !== 'app') popWaiting = true;
    popPage = true;
    quiet(p.loadURL(`${origin}${TRAY_PAGE}`));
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
  // Every connect ends in a new page or a card, so a link from now on waits for that page to ask.
  function connect() {
    clearTimer(timer); timer = null; listening = false;
    busy ??= (async () => {
      const t = token();
      if (!t || t === refusedToken) {
        // Nothing to sign in with: which card depends on whether the server answers.
        const boot = await probe(origin);
        if (!win) return;
        return boot === null ? unreachable() : signedOut(boot);
      }
      const r = await signIn(origin, t, { measure });
      if (!win) return;
      if (r.status === 0) return unreachable();
      if (r.status !== 200 || !r.cookie || !r.loadToken) { refusedToken = t; return signedOut(r.boot ?? ''); }
      const cookie = { url: origin, name: COOKIE, value: r.cookie.value, path: '/', httpOnly: true, sameSite: 'strict' };
      if (r.cookie.maxAge) cookie.expirationDate = Date.now() / 1000 + r.cookie.maxAge;
      await ses.cookies.set(cookie);
      if (!win) return;
      backBy = 0;
      load = r.loadToken; signedBoot = r.boot ?? ''; attempt = 0; fresh = true; view = 'app';
      quiet(win.loadURL(`${origin}/`));
      popReads();
    })().catch(() => { if (win) unreachable(); }).finally(() => { busy = null; });
    return busy;
  }

  // Every answer from the server to this window: a refusal signs in again, once. A refusal before
  // anything succeeded is the same server refusing the new session, unless the server restarted since.
  ses.webRequest.onCompleted({ urls: [`${origin}/*`] }, (d) => {
    if (view !== 'app' || restarting) return;
    if (d.statusCode === 401) {
      const boot = bootIn(d.responseHeaders);
      if (fresh && boot === signedBoot) { refusedToken = token(); load = null; signedOut(boot); } else connect();
    } else if (d.statusCode < 400) fresh = false;
  });
  watch(() => { if (view === 'signed-out') connect(); });

  // A hidden window is throttled and draws no frames unless it is told not to be.
  const webPreferences = { partition: PARTITION, preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, ...(measure ? { backgroundThrottling: false } : {}) };
  // A page never leaves the server and opens no window; the sites externalUrl allows go through openExternal.
  function harden(w) {
    const stay = (e, url) => { if (!fromServer(e?.url ?? url)) e.preventDefault(); };
    w.webContents.on('will-navigate', stay);
    w.webContents.on('will-redirect', stay);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  function toFront() {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  // The window has something drawn, or the wait for it is up: on screen, if it was opened.
  function reveal() {
    clearTimer(showTimer); showTimer = null;
    drawn = true;
    if (!wanted) return;
    wanted = false;
    toFront();
  }
  function showOnceDrawn() {
    wanted = true;
    showTimer ??= setTimer(() => {
      if (!view) showUnreachable(attempt + 1); // the sign-in goes on: it loads the page, or counts this attempt
      showTimer = setTimer(reveal, SHOW_MS - CARD_MS);
    }, CARD_MS);
  }

  // `hidden`: opened at login, the window stays hidden behind the menu-bar icon (Settings · App).
  function open({ hidden = false } = {}) {
    if (win) { if (drawn) toFront(); else showOnceDrawn(); return win; }
    win = new BrowserWindow({
      width: 1280, height: 820, minWidth: 900, minHeight: 600, title: 'Desk', backgroundColor: '#09090b', show: false,
      // The page draws the 40 px title bar; the traffic lights sit in its left end.
      titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 },
      ...(measure ? { ...MEASURE_SIZE, useContentSize: true, enableLargerThanScreen: true } : {}),
      webPreferences,
    });
    harden(win);
    drawn = false;
    if (!hidden) showOnceDrawn();
    // A card is drawn as soon as it is laid out; the server's page says so itself (desk:first-frame).
    win.on('ready-to-show', () => { if (view && view !== 'app') reveal(); });
    // A new document from the server (a reload included) has not asked for links yet: one arriving now
    // waits for it. A navigation elsewhere is cancelled by `harden`, so the page stays and listens.
    win.webContents.on('did-start-navigation', (d, url, inPlace, isMain) => {
      if ((d?.isMainFrame ?? isMain) && !(d?.isSameDocument ?? inPlace) && fromServer(d?.url ?? url)) listening = false;
    });
    // -3 is a load that another navigation replaced, not a failure.
    win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => { if (isMain && code !== -3 && fromServer(url)) unreachable(); });
    // Closing the window hides it, so it stays signed in and keeps the Dock badge and the popover
    // current; Open Desk brings it back where it was. Quitting closes it.
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
    win.on('closed', () => { win = null; view = null; listening = false; wanted = false; clearTimer(timer); timer = null; clearTimer(showTimer); showTimer = null; });
    if (backBy > now()) show('restarting'); // said from the window's first frame, not once a sign-in fails
    connect();
    return win;
  }
  app?.on?.('before-quit', () => { quitting = true; });
  // A desk:// link, or the popover's row: the window comes to the front, and opens the route once the
  // server's page is up.
  function navigate(to) {
    route = to;
    open();
    deliver();
    return win;
  }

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
      if (isMain && code !== -3 && fromServer(url)) { popWaiting = true; popPage = false; quiet(pop?.loadFile(page, { query: { state: 'tray-down' } })); }
    });
    pop.on('blur', () => { hiddenAt = Date.now(); pop?.hide(); });
    pop.on('closed', () => { pop = null; popPage = false; });
    return pop;
  }
  // Under the menu-bar icon, or where the screen puts it when the icon has no place (the hotkey alone).
  function place(p, bounds) {
    if (!bounds?.width) { p.center?.(); return; }
    p.setPosition(Math.round(bounds.x + bounds.width / 2 - POPOVER.width / 2), Math.round(bounds.y + bounds.height + 4));
  }
  // The tray page is loaded once and kept: shown again, it draws what it holds at once and reads the
  // snapshot and the list again itself. A card in its place, or a page loaded before the sign-in ended,
  // is loaded again.
  function showPopover() {
    const p = popover();
    if (!popPage || popWaiting) popLoad(p);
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
    if (route) navigate(route); else open();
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

  // The menu-bar icon and ⌃⌥D both open the popover. macOS colours the template for the menu bar.
  let tray = null;
  if (!measure && electron.Tray && electron.nativeImage) {
    const image = electron.nativeImage.createFromPath(fileURLToPath(new URL('./brand/DeskTemplate.png', import.meta.url)));
    image.setTemplateImage(true);
    tray = new electron.Tray(image);
    tray.setToolTip?.('Desk');
    tray.on('click', togglePopover);
  }
  const hotkey = (!measure && electron.globalShortcut?.register?.(HOTKEY, togglePopover)) || false;
  app?.on?.('will-quit', () => electron.globalShortcut?.unregisterAll?.());

  return { open, connect, navigate, get view() { return view; }, get hotkey() { return hotkey; }, get popover() { return pop; } };
}

// One copy only: a second launch hands over to the first, whose window comes to the front. A desk://
// link reaches the running copy as open-url on macOS (from before the app is ready when it starts
// Desk), or as the second launch's arguments elsewhere.
export function run(electron, opts, argv = process.argv) {
  const { app } = electron;
  const measure = measureDir(argv);
  // With no folder of its own it would share the open Desk's, and bring that window to the front.
  if (measure === '') { app.quit(); return null; }
  if (measure) {
    app.setPath('userData', measure);
    app.setActivationPolicy?.('accessory');
    if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
    let shell = null;
    app.whenReady().then(() => {
      // Nothing on screen says it is open, so one whose command died quits by itself.
      setTimeout(() => app.quit(), MEASURE_MS).unref();
      app.setAccessibilitySupportEnabled(true); // as below, so it draws what the open app draws
      shell = createShell(electron, { ...opts, notifierDir: null, measure: true });
      shell.open({ hidden: true });
    });
    return { get shell() { return shell; } };
  }
  if (!app.requestSingleInstanceLock()) { app.quit(); return null; }
  // Opened again by Restart Desk: on Health, where it was asked for.
  const restarted = argv.includes(RESTARTED);
  let shell = null, pending = linkIn(argv) ? deepLinkRoute(linkIn(argv)) : restarted ? '/health' : null;
  const open = () => shell?.open();
  const link = (url) => { const to = deepLinkRoute(url); if (shell) shell.navigate(to); else pending = to; };
  app.on('open-url', (e, url) => { e?.preventDefault?.(); link(url); });
  app.on('second-instance', (_e, args) => { const url = linkIn(args); if (url) link(url); else open(); });
  app.on('activate', open);
  // Started at login (Settings · App's Open at login): the window starts hidden, the menu-bar icon shown.
  // A desk:// link that started Desk opens the window whatever the login item says.
  const atLogin = () => { try { const s = app.getLoginItemSettings?.(); return !!(s?.wasOpenedAtLogin || s?.wasOpenedAsHidden); } catch { return false; } };
  app.whenReady().then(() => {
    // Chromium builds a window's accessibility tree only once an assistive client such as
    // VoiceOver asks for it, so without this macOS accessibility clients (computer use among them) see
    // no elements in Desk's window or the popover. It is app-wide: every window gets its tree.
    app.setAccessibilitySupportEnabled(true);
    if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
    shell = createShell(electron, { args: argv.slice(1), ...opts, restarted });
    if (pending) shell.navigate(pending); else shell.open({ hidden: atLogin() });
    pending = null;
  });
  return { get shell() { return shell; } };
}
