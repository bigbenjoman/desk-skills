// Draws the approved boards in the built desk app, in desk's own Chromium: a server on a free port that answers from
// approved-data.mjs alone, a page per board, and what is read of each: its pixels against a reference, and the labels
// that are cut off, the controls with no name and the places keyboard focus is lost. Nothing is fetched from anywhere
// else, and nothing outside the scratch folders is written.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_HEADERS, TYPES } from '../desk/bin/desk-ui.mjs';
import { caseName, SIZES, THEMES } from './approved-boards.mjs';
import { answer, events, HANG, NOW } from './approved-data.mjs';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- the package ---------------------------------------------------------------------------------------
// A throwaway home that install.sh's own command puts the app in: { env, dist, src, install() }. `src` is a copy of
// desk/ui a test can change before it installs again.
export function throwaway() {
  const T = scratch('approved-app-'), home = join(T, 'home'), src = join(T, 'ui');
  const env = { ...process.env, HOME: home, DESK_HOME: join(home, '.claude', 'desk'), DESK_CONFIG_ROOT: join(home, '.config', 'desk'), DESK_MACHINE: join(T, 'machine.md'), npm_config_cache: join(T, 'npm') };
  mkdirSync(env.DESK_CONFIG_ROOT, { recursive: true });
  cpSync(join(ROOT, 'desk', 'ui'), src, { recursive: true, filter: (p) => !/\/(node_modules|dist)(\/|$)/.test(p) });
  const install = () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'desk-app.mjs'), 'install-ui', '--src', src], { env, encoding: 'utf8' });
    if (r.status === 0) return r.stdout;
    const log = join(home, '.desk-autopilot', 'ui', 'desk-ui-build.log');
    throw new Error(`${r.stderr}${existsSync(log) ? readFileSync(log, 'utf8').slice(-2000) : ''}`);
  };
  return { T, env, src, dist: join(env.DESK_HOME, 'ui', 'dist'), install };
}

// ---- the server ----------------------------------------------------------------------------------------
// Serves the build in `dist`. `play(state)` starts a board: `unknown` then lists each read these fixtures have no answer
// for, `fail(path)` stops answering one, and `quiet(ms)` waits until none has been asked for or answered for that long.
export async function serveApp(dist) {
  let state = {}, failing = new Set(), unknown = [], open = 0, last = Date.now();
  const app = createServer((req, res) => {
    const path = new URL(req.url, 'http://desk').pathname;
    const send = (status, type, body) => { res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': type }); res.end(body); };
    if (path === '/api/events') {
      res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream' });
      res.write(`: open\n\n${events(req.url).map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')}`);
      return undefined;
    }
    last = Date.now();
    if (!path.startsWith('/api/')) {
      const file = join(dist, normalize(path));
      if (path !== '/' && existsSync(file)) return send(200, TYPES[extname(path)] ?? 'application/octet-stream', readFileSync(file));
      return extname(path) ? send(404, TYPES['.txt'], 'not found') : send(200, TYPES['.html'], readFileSync(join(dist, 'index.html')));
    }
    if (failing.has(path)) return req.destroy();
    const body = req.method === 'GET' ? answer(req.url, state) : undefined;
    if (body === HANG) return undefined;
    if (body === undefined) { if (!req.headers['x-desk-preload']) unknown.push(`${req.method} ${req.url}`); return send(404, 'application/json', '{"error":{"code":"not_found","message":"No such route."}}'); }
    open += 1;
    res.on('close', () => { open -= 1; last = Date.now(); });
    return send(200, 'application/json', JSON.stringify(body));
  });
  await new Promise((resolve) => { app.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `http://127.0.0.1:${app.address().port}`,
    play(next = {}) { state = next; failing = new Set(); unknown = []; last = Date.now(); },
    fail: (path) => failing.add(path),
    unknown: () => unknown,
    async quiet(ms = 100) { while (open > 0 || Date.now() - last < ms) await new Promise((r) => { setTimeout(r, 20); }); },
    close() { app.closeAllConnections(); app.close(); },
  };
}

// ---- a board ---------------------------------------------------------------------------------------------
// Opens `board` in a window of its own: { page, set({ width, height, theme }), close() }. A board whose words never
// show, that reads something the fixtures lack or another server, or that throws, is an error naming it, when it opens
// and after each `set`, which can lay it out anew.
export async function openBoard(browser, server, board) {
  const context = await browser.newContext({ viewport: SIZES[1], colorScheme: 'light', reducedMotion: 'reduce', locale: 'en-GB', timezoneId: 'UTC', serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(server.origin)) errors.push(`it asked for ${r.url()}`); });
  const shows = (timeout) => page.getByText(board.shows).filter({ visible: true }).first().waitFor({ timeout }).catch(() => errors.push(`“${board.shows}” is not on the screen`));
  const sound = async () => {
    await settle(page);
    if (!errors.length) await shows(2000);
    if (server.unknown().length) errors.push(`no answer for ${server.unknown().join(', ')}`);
    if (errors.length) throw new Error(errors.join('; '));
  };
  try {
    await page.clock.setFixedTime(board.state?.now ?? NOW);
    await page.addInitScript((path) => { sessionStorage.setItem('desk:kept:path', JSON.stringify(path)); }, board.at);
    server.play(board.state);
    await page.goto(server.origin);
    await board.act?.(page, server);
    await shows(10_000);
    await server.quiet();
    await sound();
  } catch (e) {
    await context.close();
    throw new Error(`${board.id}: ${e.message}`);
  }
  return { page, close: () => context.close(),
    async set({ width, height, theme }) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height });
      await server.quiet(40);
      await sound().catch((e) => { throw new Error(`${caseName({ board: board.id, width, theme })}: ${e.message}`); });
    } };
}
// Waits until the page has its fonts and has drawn 5 frames running with nothing in it changing.
const settle = (page) => page.evaluate(async () => {
  await document.fonts.ready;
  let still = 0;
  const watch = new MutationObserver(() => { still = 0; });
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let i = 0; still < 5 && i < 300; i += 1) { still += 1; await new Promise((r) => { requestAnimationFrame(r); }); }
  watch.disconnect();
});
export const shoot = (page) => page.screenshot({ animations: 'disabled', caret: 'hide' });

// ---- the pixels ------------------------------------------------------------------------------------------
// How two PNGs differ, as `browser` decodes them: { share, box, size } is the share of pixels unlike by more than
// `TOLERANCE` in any channel, the box holding them all as [x, y, width, height] (null for none), and the reference's
// size where it is not the capture's, whose pixels outside either count as different. A reference drawn at twice
// `width` is read at its own size on the page.
const TOLERANCE = 16;
export async function makeDiffer(browser) {
  const page = await (await browser.newContext()).newPage();
  const diff = (reference, capture, width) => page.evaluate(async ([a, b, wide, tolerance]) => {
    const read = async (data) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [want, got] = [await read(a), await read(b)];
    const scale = want.width === 2 * wide ? 2 : 1;
    const size = [want.width / scale, Math.round(want.height / scale)];
    const [w, h] = [Math.max(size[0], got.width), Math.max(size[1], got.height)];
    const pixels = (image, iw, ih) => { const c = new OffscreenCanvas(w, h).getContext('2d'); c.drawImage(image, 0, 0, iw, ih); return c.getImageData(0, 0, w, h).data; };
    const [p, q] = [pixels(want, ...size), pixels(got, got.width, got.height)];
    let n = 0, left = w, top = h, right = -1, bottom = -1;
    for (let i = 0; i < p.length; i += 4) {
      if ([0, 1, 2, 3].every((k) => Math.abs(p[i + k] - q[i + k]) <= tolerance)) continue;
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      n += 1; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = y;
    }
    return { share: n / (w * h), box: n ? [left, top, right - left + 1, bottom - top + 1] : null, size: size[0] === got.width && size[1] === got.height ? null : size };
  }, [reference.toString('base64'), capture.toString('base64'), width, TOLERANCE]);
  return { diff, close: () => page.context().close() };
}

// ---- the regressions -------------------------------------------------------------------------------------
// Names an element as a person would find it: its tag, its name or text, and its place in the page.
const DESCRIBE = `(el) => {
  const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const mark = [...el.attributes].find((a) => a.name.startsWith('data-'));
  const place = el.closest('nav, header, footer, aside, main, [role=dialog]');
  return '<' + el.tagName.toLowerCase() + (mark ? ' ' + mark.name : '') + '>' + (text ? ' "' + text + '"' : '') + (place && place !== el ? ' in ' + (place.getAttribute('aria-label') ?? place.tagName.toLowerCase()) : '');
}`;

// The labels (of controls, headings, column heads and tabs) with text cut off by something that does not scroll, or by
// the window. A label cut short on purpose gives the whole of it in its title, or in one over it.
const CLIPPED = `() => {
  const describe = ${DESCRIBE};
  const LABELS = 'button, a[href], summary, label, th, h1, h2, h3, dt, [role=tab], [role=button], [role=link]';
  const out = new Set();
  for (const el of document.querySelectorAll(LABELS)) {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || el.closest('[inert]')) continue;
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      if (!node.data.trim() || !node.parentElement.checkVisibility({ visibilityProperty: true })) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const own = node.data.trim();
      let whole = false, cut = false;
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      let up = node.parentElement, scrolls = false;
      for (; up && up !== document.documentElement; up = up.parentElement) {
        const style = getComputedStyle(up), box = up.getBoundingClientRect();
        const hides = (v) => v === 'hidden' || v === 'clip';
        if (up.title.includes(own)) whole = true;
        // Text kept for a screen reader alone is a pixel wide on purpose.
        if (hides(style.overflowX) && box.width <= 1) { whole = true; break; }
        if (!scrolls && hides(style.overflowX) && rects.some((r) => r.right > box.right + 1 || r.left < box.left - 1)) cut = true;
        if (!scrolls && hides(style.overflowY) && rects.some((r) => r.bottom > box.bottom + 4 || r.top < box.top - 4)) cut = true;
        if (/auto|scroll/.test(style.overflowX + style.overflowY)) scrolls = true;
      }
      if (!scrolls && rects.some((r) => r.right > innerWidth + 1 || r.left < -1)) cut = true;
      if (cut && !whole) out.add(describe(el));
    }
  }
  return [...out];
}`;

// The roles that must have a name for a person using a screen reader to know what they are. DisclosureTriangle is
// Chromium's for a summary.
const NAMED = new Set(['DisclosureTriangle', 'meter','button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'menuitem', 'option', 'dialog', 'alertdialog', 'image', 'img', 'navigation', 'region']);
async function nameless(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const bad = nodes.filter((n) => !n.ignored && NAMED.has(n.role?.value) && !n.name?.value?.trim() && n.backendDOMNodeId);
    return await Promise.all(bad.map(async (n) => {
      const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: n.backendDOMNodeId });
      const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () { return (${DESCRIBE})(this); }` });
      return `${n.role.value} ${result.value}`;
    }));
  } finally { await cdp.detach(); }
}

// Every stop Tab should make, in the order of the page (a radio group is one), and how each looks unfocused.
const STOPS = `
  const describe = ${DESCRIBE};
  const dialog = [...document.querySelectorAll('[role=dialog]')].at(-1);
  const all = [...(dialog ?? document).querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')]
    .filter((el) => el.tabIndex >= 0 && !el.disabled && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }) && (!el.closest('details:not([open])') || el.tagName === 'SUMMARY'));
  const stops = all.filter((el) => el.type !== 'radio' || !el.name || el.checked || !all.some((o) => o !== el && o.name === el.name && o.type === 'radio' && o.checked));
  const look = (el) => [el, el.parentElement].map((e) => { const s = getComputedStyle(e); return [s.outlineStyle, s.outlineWidth, s.boxShadow, s.borderColor, s.backgroundColor].join(); }).join('|');
  // Focus put on the page itself is where the first Tab starts from, wherever the last click was.
  document.body.tabIndex = -1; document.body.focus(); document.body.removeAttribute('tabindex');
  const plain = new Map(stops.map((el) => [el, look(el)]));
`;
// The stops with nothing marking them when each is given focus in turn, which a theme can change. The keyboard was used
// last, so focus is shown as it is for Tab.
const UNMARKED = `() => { ${STOPS}
  return stops.filter((el) => { el.focus(); return document.activeElement === el && look(el) === plain.get(el); }).map(describe);
}`;
// Starts a walk with Tab, and notes where focus is as the next Tab is pressed. A dialog keeps focus inside it, so its
// walk starts from its last stop, which Tab has to leave for its first.
const START = `() => { ${STOPS}
  const at = () => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const box = el.getBoundingClientRect(), mid = (from, to, size) => (Math.max(from, 0) + Math.min(to, size)) / 2;
    const over = box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight
      && document.elementFromPoint(mid(box.left, box.right, innerWidth), mid(box.top, box.bottom, innerHeight));
    return { at: stops.indexOf(el), what: describe(el), seen: !!over && (over.contains(el) || el.parentElement.contains(over)), marked: look(el) !== plain.get(el) };
  };
  const walk = { stops, log: [], at, end: () => removeEventListener('keydown', note, true) };
  const note = (e) => { if (e.key === 'Tab') walk.log.push(at()); };
  addEventListener('keydown', note, true);
  if (dialog) stops.at(-1)?.focus();
  window.__walk = walk;
  return { stops: stops.length, dialog: !!dialog };
}`;
const WALKED = `() => { const w = window.__walk; w.end(); return { log: [...w.log.slice(1), w.at()], names: w.stops.map(${DESCRIBE}) }; }`;
// Tabs through the board: a stop never reached, reached out of the page's order, out of sight or with nothing marking
// it, is where a person using a keyboard loses their place.
async function lostFocus(page) {
  const { stops, dialog } = await page.evaluate(`(${START})()`);
  for (let i = 0; i < stops; i += 1) await page.keyboard.press('Tab');
  const { log, names } = await page.evaluate(`(${WALKED})()`);
  const lost = [], reached = new Set();
  let was = -1;
  for (const s of log) {
    if (!s || reached.has(s.at)) continue;
    if (s.at < 0) { lost.push(`${s.what} takes focus but is not a stop`); continue; }
    reached.add(s.at);
    if (s.at < was) lost.push(`${s.what} is out of order`);
    was = s.at;
    if (!s.seen) lost.push(`${s.what} is out of sight when focused`);
    else if (!s.marked) lost.push(`${s.what} shows no focus`);
  }
  lost.push(...names.filter((_, i) => !reached.has(i)).map((n) => `${n} is never reached`));
  // The palette, opened over the board and closed again, gives focus back to where it was. A board that is a dialog
  // already has its own way back, which its component tests hold.
  const held = log.at(-1);
  if (dialog || !held) return lost;
  await page.keyboard.press('Meta+k');
  await page.getByRole('dialog').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await settle(page);
  const now = await page.evaluate('window.__walk.at()');
  return now?.at === held.at ? lost : [...lost, `${held.what} does not get focus back from the palette`];
}

// What is wrong with `board` in each window size and theme: [{ board, width, theme, kind, what }]. The names are read
// and the keyboard walked once a size, in the first theme: a theme is colours alone, so in the others only what marks
// focus is looked at again. `plant(page)`, a test's own, breaks the board once it is drawn.
export async function checkBoard(browser, server, board, { sizes = SIZES, themes = THEMES, plant } = {}) {
  const { page, set, close } = await openBoard(browser, server, board);
  const found = [];
  try {
    await plant?.(page);
    for (const size of sizes) {
      for (const theme of themes) {
        await set({ ...size, theme });
        const say = (kind) => (what) => found.push({ board: board.id, width: size.width, theme, kind, what });
        (await page.evaluate(`(${CLIPPED})()`)).forEach(say('clipped label'));
        if (theme !== themes[0]) { (await page.evaluate(`(${UNMARKED})()`)).forEach((what) => say('lost focus')(`${what} shows no focus`)); continue; }
        (await nameless(page)).forEach(say('no accessible name'));
        (await lostFocus(page)).forEach(say('lost focus'));
      }
    }
  } finally { await close(); }
  return found;
}
export const faultText = (f) => `${f.board} · ${f.width} · ${f.theme}: ${f.kind}: ${f.what}`;
