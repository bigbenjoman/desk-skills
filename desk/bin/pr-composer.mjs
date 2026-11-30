// The new-comment composer on a GitHub PR page: the textarea GitHub writes an uploaded file's tag
// into, and the route a file reaches it by. upload-images.mjs uploads through it; nothing submits it.
//
// Found by role and placeholder, never by id: the React PR page's textarea id is a useId that
// changes on every load. The classic page's textarea#new_comment_field is the fallback, for an
// account still served that page.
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

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { UploadStop, mimeOf } from './upload-batches.mjs';

// Shared with the throttle exit: the run stops and nothing is uploaded, so the queue holds every
// repo's uploads rather than spending the PR's tries.
export const EXIT_PAGE_CHANGED = 7;
export const NO_COMPOSER = "GitHub's PR page changed: no comment composer found by role, placeholder or legacy id";
export const NO_FILE_INPUT = "GitHub's PR page changed: the comment composer has no file input or add-files button once focused";
export const NO_FILE_ROUTE = "GitHub's PR page changed: the comment composer took no file by its file input, add-files button, drop or paste";

// How long a page that loaded signed in gets to show a composer, and the focused one its file input:
// together inside the 30s a missing composer must be said within.
const COMPOSER_WAIT_MS = 15000;
const FILE_INPUT_WAIT_MS = 5000;

const isTimeout = (e) => e?.name === 'TimeoutError';

// The React composer's add-files button: by its text ("Paste, drop, or click to add files"), an
// aria-label or title naming files or attaching, or the paperclip icon it carries.
const lower = (x) => `translate(${x}, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")`;
const names = (x) => ['add files', 'attach', 'upload'].map((w) => `contains(${lower(x)}, "${w}")`).join(' or ');
const ADD_FILES = `${names('normalize-space(.)')} or ${names('@aria-label')} or ${names('@title')} or .//*[contains(@class, "octicon-paperclip")]`;

// The routes findComposer can give, as its `route` says: the file input, the add-files button's file
// chooser, or a drop or paste on the textarea (`drop` names both, tried in that order).
export const ROUTES = ['input', 'chooser', 'drop'];

// In the order they are preferred; the first that matches anything gives the composer.
const composerLocators = (page) => [
  page.getByRole('textbox', { name: 'Markdown value', exact: true }),
  page.locator('textarea[placeholder="Leave a comment"]'),
  page.locator('textarea#new_comment_field'),
];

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
// first that the textarea answers kept for every later call. Neither answering stops the run.
function dropOrPaste(textarea, wait) {
  let kept = null;
  return async (files) => {
    for (const how of kept ? [kept] : ['drop', 'paste']) {
      if (await handOver(textarea, files, how, wait)) { kept = how; return; }
    }
    throw new UploadStop(EXIT_PAGE_CHANGED, NO_FILE_ROUTE);
  };
}

// -> null (no composer), { textarea, input: null, setFiles: null, route: null } (one, but it could not
// be focused), or { textarea, input, setFiles, route }: the composer's textarea, its hidden file input
// (null when there is none), setFiles(files), which uploads through `route` (ROUTES).
export async function findComposer(page, { wait = COMPOSER_WAIT_MS, focus = FILE_INPUT_WAIT_MS } = {}) {
  const found = composerLocators(page);
  try {
    await found.reduce((a, b) => a.or(b)).first().waitFor({ state: 'attached', timeout: wait });
  } catch (e) {
    if (isTimeout(e)) return null;
    throw e;
  }
  let textarea = null;
  for (const l of found) {
    if (await l.count()) { textarea = l.last(); break; }
  }
  if (!textarea) return null;
  try {
    await textarea.scrollIntoViewIfNeeded({ timeout: focus });
    await textarea.click({ timeout: focus });   // no file input, and no upload POST, until it is focused
  } catch (e) {
    if (isTimeout(e)) return { textarea, input: null, setFiles: null, route: null };
    throw e;
  }
  const input = textarea.locator('xpath=ancestor::*[count(.//textarea)=1][.//input[@type="file"]][1]').locator('input[type="file"]').first();
  const button = textarea.locator(`xpath=ancestor::*[count(.//textarea)=1][.//button[${ADD_FILES}]][1]`).locator(`xpath=.//button[${ADD_FILES}]`).first();
  try {
    await input.or(button).first().waitFor({ state: 'attached', timeout: focus });
  } catch (e) {
    if (!isTimeout(e)) throw e;
    return { textarea, input: null, setFiles: dropOrPaste(textarea, focus), route: 'drop' };
  }
  if (await input.count()) return { textarea, input, setFiles: (paths) => input.setInputFiles(paths), route: 'input' };
  const setFiles = async (paths) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: focus }), button.click({ timeout: focus })]);
    await chooser.setFiles(paths);
  };
  return { textarea, input: null, setFiles, route: 'chooser' };
}
