// The new-comment composer on a GitHub PR page: the textarea GitHub writes an uploaded file's tag
// into, and the route a file reaches it by. upload-images.mjs uploads through it; nothing submits it.
//
// Found by role and placeholder, never by id: the React PR page's textarea id is a useId that
// changes on every load. The classic page's textarea#new_comment_field is the fallback, for an
// account still served that page: its hidden file input sits in the <file-attachment> around it.
//   - Review-thread reply boxes are the same kind of textbox and sit above the composer, so the
//     composer is the last match.
//   - The React page renders the file input only once the box is focused, so it is looked for after
//     the click, in the composer's nearest ancestor that holds one and no other textarea (the
//     classic page's is its form): a reply box's input, mounted first, is never the composer's.
//   - The React page can also mount no file input at all: its composer has an add-files button that
//     opens a file chooser, known by its text, its label or its paperclip icon. Found in the same
//     nearest ancestor, it is used when there is no input.
//   - With neither, the files are dropped on the textarea, else pasted into it, as a person would.
//     A route is kept only once the textarea's value changes after it (GitHub writes "Uploading
//     <file>" at once); one that changes nothing is a page change, never a stall to wait out.
//   - A textarea a click cannot reach (another element covers it) is focused directly; its file
//     input is used if it has one, else a drop or paste, as the add-files button needs a click too.
//     An add-files chooser that does not open in time is a page change.
//   - GitHub re-renders the composer as the page settles, so the textarea can be replaced while it is
//     scrolled to or clicked: the fresh one is tried again, no new try starting after the focus wait.
//   - Every selector looked for, and what it found, is kept in the result's `tried`, which
//     saveSnapshot writes beside the page when the page has changed.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { UploadStop, mimeOf } from './upload-batches.mjs';

// Shared with the throttle exit: the run stops and nothing is uploaded, so the queue holds every
// repo's uploads rather than spending the PR's tries.
export const EXIT_PAGE_CHANGED = 7;
export const NO_COMPOSER = "GitHub's PR page changed: no comment composer found by role, placeholder or legacy id";
export const NO_FOCUS = "GitHub's PR page changed: the comment composer could not be focused by a click or directly";
export const NO_FILE_ROUTE = "GitHub's PR page changed: the comment composer took no file by its file input, add-files button, drop or paste";

// How long a page that loaded signed in gets to show a composer, and the focused one its file input:
// together inside the 30s a missing composer must be said within.
const COMPOSER_WAIT_MS = 15000;
const FILE_INPUT_WAIT_MS = 5000;

const isTimeout = (e) => e?.name === 'TimeoutError';
// Playwright's error for an element taken out of the page while it was being acted on.
const isReplaced = (e) => /Element is not attached to the DOM/.test(String(e?.message ?? ''));
const REPLACED_PAUSE_MS = 100;

// The React composer's add-files button: by its text ("Paste, drop, or click to add files"), an
// aria-label or title naming files or attaching, or the paperclip icon it carries.
const lower = (x) => `translate(${x}, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")`;
const names = (x) => ['add files', 'attach', 'upload'].map((w) => `contains(${lower(x)}, "${w}")`).join(' or ');
const ADD_FILES = `${names('normalize-space(.)')} or ${names('@aria-label')} or ${names('@title')} or .//*[contains(@class, "octicon-paperclip")]`;

// In the order they are preferred; the first that matches anything gives the composer. The classic
// page's id comes before the placeholder: there "Leave a comment" is the placeholder of the PR
// description's edit box (in a form.js-comment-update, hidden until Edit is pressed, so it takes no
// focus), while the composer, #new_comment_field, has none. An edit form's textarea is never the composer.
const COMPOSER_SELECTORS = ['role=textbox[name="Markdown value"]', 'textarea#new_comment_field', 'textarea[placeholder="Leave a comment"]:not(form.js-comment-update textarea)'];
const composerLocators = (page) => [
  page.getByRole('textbox', { name: 'Markdown value', exact: true }),
  page.locator(COMPOSER_SELECTORS[1]),
  page.locator(COMPOSER_SELECTORS[2]),
];
const INPUT_XPATH = 'ancestor::*[count(.//textarea)=1][.//input[@type="file"]][1]//input[@type="file"]';
const BUTTON_XPATH = `ancestor::*[count(.//textarea)=1][.//button[${ADD_FILES}]][1]//button[${ADD_FILES}]`;

// Files as the page takes them: a path, or { name, mimeType, buffer } (the bytes upload-batches.mjs
// read once), each as base64 for the page to build a File from.
const filePayload = (files) => files.map((f) => {
  const file = typeof f === 'string' ? { name: basename(f), mimeType: mimeOf(f), buffer: readFileSync(f) } : f;
  return { name: file.name, type: file.mimeType, b64: Buffer.from(file.buffer).toString('base64') };
});

// Puts files on the textarea as a drop (`drop`) or a paste (`paste`), then waits for its value to
// change: true where it did within `wait`.
async function handOver(textarea, files, how, wait) {
  const was = await textarea.inputValue();
  await textarea.evaluate((el, { files: fs, how: kind }) => {
    const dt = new DataTransfer();
    for (const f of fs) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    const init = { bubbles: true, cancelable: true, composed: true };
    if (kind === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { ...init, clipboardData: dt }));
    else for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { ...init, dataTransfer: dt }));
  }, { files: filePayload(files), how });
  try {
    await textarea.page().waitForFunction(({ el, before }) => el.value !== before, { el: await textarea.elementHandle(), before: was }, { timeout: wait });
    return true;
  } catch (e) {
    if (isTimeout(e)) return false;
    throw e;
  }
}

// setFiles for a composer with neither a file input nor an add-files button: drop, else paste, the
// first that the textarea answers kept for every later call, -> which one. Neither answering stops the run.
function dropOrPaste(textarea, held, wait, tried) {
  let kept = null;
  return async (files) => {
    for (const how of kept ? [kept] : ['drop', 'paste']) {
      const took = await handOver(textarea, files, how, wait);
      if (!kept) tried.push({ looked: `a ${how} on the textarea`, found: took ? 'taken' : 'the textarea did not change' });
      if (took) { kept = how; return how; }
    }
    throw await noFileRoute(held, textarea);
  };
}

// How long a check on the held textarea may take: it only reads elements already on the page, and a
// renderer that stalls must not hold the upload past the focus wait.
const PROBE_MS = 1000;
// The same for the last check, once neither a click nor a direct focus took: a page stalled past
// PROBE_MS gets time to answer, as no answer there is read as a page change.
const LAST_PROBE_MS = 5000;
const NO_ANSWER = Symbol('no answer');
// -> what `p` gives within `ms`, or NO_ANSWER where it fails or takes longer.
async function within(p, ms) {
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(NO_ANSWER), ms); });
  try { return await Promise.race([p.catch(() => NO_ANSWER), late]); } finally { clearTimeout(timer); }
}

// A try that timed out with the element it started on gone from the page and a fresh one in its
// place: Playwright re-finds a replaced element inside its own retries, so its timeout can name no
// replacement. -> the timeout as a replacement error, else e unchanged (a composer removed with none
// in its place, or a page gone, stays a timeout, so it still reads as a page change).
async function replacedDuring(e, held, textarea) {
  if (!isTimeout(e) || !await wasReplaced(held, textarea, PROBE_MS)) return e;
  return new Error(`Element is not attached to the DOM: the textarea was replaced during a try that timed out\n${e.message}`);
}

// -> whether `held` is gone from the page with a fresh textarea in its place, each read given `ms`;
// false where the page does not answer.
async function wasReplaced(held, textarea, ms) {
  if (!held || await within(held.evaluate((el) => el.isConnected), ms) !== false) return false;
  const fresh = await within(textarea.count(), ms);
  return fresh !== NO_ANSWER && fresh >= 1;
}

// -> the stop for a composer that took no file: a page change, or, where the textarea that was focused
// (`held`) has been replaced since, a failure of this one upload, which a later pass tries again. That one
// is an UploadStop too, as any other error from setFiles is logged as GitHub's throttle.
async function noFileRoute(held, textarea) {
  if (await wasReplaced(held, textarea, LAST_PROBE_MS)) return new UploadStop(1, 'Element is not attached to the DOM: the textarea was replaced after it was focused');
  return new UploadStop(EXIT_PAGE_CHANGED, NO_FILE_ROUTE);
}

// -> { held, on }: the textarea as it stands, and whether it holds focus.
async function focusedNow(textarea, timeout) {
  const held = await textarea.elementHandle({ timeout });
  return { held, on: await held.evaluate((el) => document.activeElement === el) };
}

// Runs act() again while the textarea it acts on is replaced under it, starting no new try once `wait`
// has passed: the locator finds the fresh one each time. A try that times out after a replacement
// throws the replacement's error, as that is what kept the textarea from settling.
async function whileReplaced(act, wait, textarea) {
  const until = Date.now() + wait;
  let replaced = null;
  for (;;) {
    const handle = await within(textarea.elementHandle({ timeout: Math.max(1, Math.min(PROBE_MS, until - Date.now())) }), PROBE_MS);
    const held = handle === NO_ANSWER ? null : handle;
    try { return await act(); } catch (thrown) {
      const e = await replacedDuring(thrown, held, textarea);
      if (!isReplaced(e)) throw replaced && isTimeout(e) ? replaced : e;
      replaced = e;
      if (Date.now() + REPLACED_PAUSE_MS >= until) throw e;
      await new Promise((r) => { setTimeout(r, REPLACED_PAUSE_MS); });
    } finally {
      if (held) await within(held.dispose(), PROBE_MS);
    }
  }
}

// The textarea focused for an upload: a click, else (a click that cannot reach it) a direct focus.
// -> { how, held }, `how` 'click' or 'focus' and `held` the textarea it was left on, or null where
// neither took. Where neither took and it was being replaced, it throws Playwright's error: a crash of this one upload, which a later pass tries again, never a page
// change, which pauses every repo's uploads until desk is installed again. A try can miss the
// replacement (the page stalled past its check, or a direct focus met the fresh textarea and did not
// hold), so the first textarea is kept and checked once both have failed.
async function focusOn(textarea, focus, tried) {
  const handle = await within(textarea.elementHandle({ timeout: LAST_PROBE_MS }), LAST_PROBE_MS);
  const first = handle === NO_ANSWER ? null : handle;
  try { return await focusFrom(first, textarea, focus, tried); } finally {
    if (first) await within(first.dispose(), PROBE_MS);
  }
}

// focusOn's two tries, with `first` the textarea as it stood before them (null where the page did not
// give it).
async function focusFrom(first, textarea, focus, tried) {
  let replaced = null;
  try {
    const held = await whileReplaced(async () => {
      await textarea.scrollIntoViewIfNeeded({ timeout: focus });
      await textarea.click({ timeout: focus });   // no file input, and no upload POST, until it is focused
      // A click can land on a textarea that is replaced at once: the fresh one was never focused.
      const now = await focusedNow(textarea, focus);
      if (!now.on && await wasReplaced(first, textarea, LAST_PROBE_MS)) throw new Error('Element is not attached to the DOM: the textarea was replaced as the click focused it');
      return now.held;
    }, focus, textarea);
    tried.push({ looked: 'a click on the textarea', found: 'focused' });
    return { how: 'click', held };
  } catch (e) {
    if (isReplaced(e)) replaced = e;
    else if (!isTimeout(e)) throw e;
    tried.push({ looked: 'a click on the textarea', found: `${replaced ? 'kept being replaced' : 'timed out'}: ${String(e.message).split('\n')[0]}` });
  }
  try {
    const { held, on } = await whileReplaced(async () => {
      await textarea.focus({ timeout: focus });
      return focusedNow(textarea, focus);
    }, focus, textarea);
    tried.push({ looked: 'a direct focus on the textarea', found: on ? 'focused' : 'not focused' });
    if (on) return { how: 'focus', held };
  } catch (e) {
    if (isReplaced(e)) replaced = e;
    else if (!isTimeout(e)) throw e;
    tried.push({ looked: 'a direct focus on the textarea', found: isReplaced(e) ? 'kept being replaced' : 'timed out' });
  }
  if (!replaced && await wasReplaced(first, textarea, LAST_PROBE_MS)) replaced = new Error('Element is not attached to the DOM: the textarea was replaced while it was being focused');
  if (replaced) throw replaced;
  return null;
}

// -> { textarea: null, tried } (no composer), { textarea, input: null, setFiles: null, route: null,
// tried } (one, but it could not be focused), or { textarea, input, setFiles, route, tried }: the
// composer's textarea, its hidden file input (null when there is none), setFiles(files), which uploads
// through `route`: `input`, `chooser` (the add-files button's file chooser) or `drop` (a drop, else a
// paste, on the textarea; its setFiles returns which the textarea took). `tried` lists each selector or
// route looked for and what it found, in order; a drop route adds its tries as setFiles makes them.
export async function findComposer(page, { wait = COMPOSER_WAIT_MS, focus = FILE_INPUT_WAIT_MS } = {}) {
  const tried = [];
  const found = composerLocators(page);
  try {
    await found.reduce((a, b) => a.or(b)).first().waitFor({ state: 'attached', timeout: wait });
  } catch (e) {
    if (!isTimeout(e)) throw e;
  }
  let textarea = null;
  for (const [i, l] of found.entries()) {
    const n = textarea ? null : await l.count();
    tried.push({ looked: COMPOSER_SELECTORS[i], found: n == null ? 'not looked for' : `${n} match(es)` });
    if (n) textarea = l.last();
  }
  if (!textarea) return { textarea: null, tried };
  const took = await focusOn(textarea, focus, tried);
  if (!took) return { textarea, input: null, setFiles: null, route: null, tried };
  const { how, held } = took;
  const input = textarea.locator(`xpath=${INPUT_XPATH}`).first();
  const button = textarea.locator(`xpath=${BUTTON_XPATH}`).first();
  try {
    await input.or(button).first().waitFor({ state: 'attached', timeout: focus });
  } catch (e) {
    if (!isTimeout(e)) throw e;
  }
  const inputs = await input.count(), buttons = await button.count();
  tried.push({ looked: `the file input: ${INPUT_XPATH}`, found: `${inputs} match(es)` }, { looked: `the add-files button: ${BUTTON_XPATH}`, found: `${buttons} match(es)` });
  if (inputs) return { textarea, input, setFiles: (paths) => input.setInputFiles(paths), route: 'input', tried };
  // The button needs a click, which whatever blocked the textarea's click blocks too.
  if (buttons && how === 'focus') tried.push({ looked: 'the add-files button by a click', found: 'skipped: a click cannot reach the composer' });
  if (!buttons || how === 'focus') return { textarea, input: null, setFiles: dropOrPaste(textarea, held, focus, tried), route: 'drop', tried };
  const setFiles = async (paths) => {
    try {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: focus }), button.click({ timeout: focus })]);
      await chooser.setFiles(paths);
    } catch (e) {
      if (isTimeout(e)) throw await noFileRoute(held, textarea);
      throw e;
    }
  };
  return { textarea, input: null, setFiles, route: 'chooser', tried };
}

// The page as it stands, for building the next fix from: no scripts, styles or svg paths, and no
// hidden input's value or meta content, which hold the session's tokens.
export const pageHtml = (page) => page.evaluate(() => {
  const doc = document.documentElement.cloneNode(true);
  doc.querySelectorAll('script, style, link, noscript, template, svg *').forEach((el) => el.remove());
  doc.querySelectorAll('input[type="hidden"]').forEach((el) => el.removeAttribute('value'));
  doc.querySelectorAll('meta').forEach((el) => el.removeAttribute('content'));
  return `<!doctype html>\n${doc.outerHTML}`;
});

// Saves the page (pageHtml) and what findComposer tried to <dir>/upload-page/<at>-pr<pr>.html and
// .json, the record naming the page's file. -> the record's path, or throws where neither could be written.
export async function saveSnapshot(page, { dir, pr, why, tried = [], at = new Date() }) {
  const base = join(dir, 'upload-page', `${at.toISOString().replace(/[:.]/g, '-')}-pr${pr}`);
  mkdirSync(join(dir, 'upload-page'), { recursive: true });
  let html = null, url = null, failed = null;
  try { url = page.url(); html = await pageHtml(page); } catch (e) { failed = String(e?.message ?? e).split('\n')[0]; }
  if (typeof html === 'string') writeFileSync(`${base}.html`, html);
  writeFileSync(`${base}.json`, `${JSON.stringify({ at: at.toISOString(), pr, url, why, tried, page: typeof html === 'string' ? `${base}.html` : null, ...(failed ? { page_not_saved: failed } : {}) }, null, 2)}\n`);
  return `${base}.json`;
}
