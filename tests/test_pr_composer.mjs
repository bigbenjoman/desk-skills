// suite: pr-composer (finding a PR page's new-comment composer, React and classic)
// layer: L2
// findComposer against saved DOM fixtures (tests/fixtures/github-pr/) in desk's own headless
// Chromium, skipped where that is not installed: each route a file takes (file input, add-files
// chooser, a drop or paste on the textarea) and markup with none. Then upload-images.mjs end to end
// on a signed-in page with no composer, one with no route, and a signed-out one, and its --selftest:
// against a fake Playwright, and, with desk's Playwright, against the fixtures served in a real
// browser. No network, no real profile or GitHub.
// DESK_COMPOSER_SMOKE=<owner/repo>#<pr> opts in to a run against that live PR in the signed-in
// profile: it finds the composer and its file input or add-files button, and uploads nothing. Under
// tests/run.sh that profile is the caller's (DESK_COMPOSER_HOME), and one with no saved login fails
// the smoke before any page opens.
// DESK_COMPOSER_CAPTURE=<file> with it saves that page, focused and stripped of its tokens, to build
// a fixture from.
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findComposer, pageHtml, NO_COMPOSER, NO_FILE_ROUTE } from '../desk/bin/pr-composer.mjs';
import { uploadSandbox } from './upload_harness.mjs';
import { findPlaywright, importPlaywright, loadSessionCookies, loginState } from '../desk/bin/find-playwright.mjs';
import { browserProfile, psRows } from '../desk/bin/desk-env.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = typeof got === 'string' ? got : JSON.stringify(got); const w = typeof want === 'string' ? want : JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const j = (x) => JSON.stringify(x);
const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, 'fixtures', 'github-pr');
const fixture = (name) => join(FIX, `${name}.html`);
const T = scratch('desk-pr-composer-');

// ---- upload-images.mjs on a stub gh, a scratch config and a saved login ------------------------
const { images, fakes, deskHome, upload } = uploadSandbox(T, { user: 'octocat' });
writeFileSync(join(images, 'after-desktop.png'), 'png');
writeFileSync(join(fakes, 'gh'), '#!/bin/sh\necho "| _drag after-desktop.png_ |"\n');
chmodSync(join(fakes, 'gh'), 0o755);
const SIGN_IN = 'the saved GitHub login has expired';
const noTrace = (out) => !/TimeoutError|locator\.|waitFor|^\s+at /m.test(out);
// What the smoke test prints of the composer findComposer gave: 'none' where it found no textarea,
// as on a signed-out page, which has no composer.
const describeComposer = async (c) => (c?.textarea
  ? `${await c.textarea.evaluate((el) => `${el.id} placeholder="${el.placeholder}" aria-label="${el.getAttribute('aria-label')}"`)}; files go in by ${c.route ?? 'nothing'}`
  : 'none');

// A fake Playwright whose page is signed in as FAKE_LOGIN (signed out when empty) and never shows a
// composer: every wait times out at once, as Playwright's does once its timeout passes.
writeFileSync(join(T, 'fake-pw.mjs'), `
const timeout = () => { const e = new Error('Timeout exceeded'); e.name = 'TimeoutError'; return e; };
const loc = { or: () => loc, first: () => loc, last: () => loc, locator: () => loc, count: async () => 0,
  waitFor: async () => { throw timeout(); } };
const page = { goto: async () => {}, evaluate: async () => process.env.FAKE_LOGIN, locator: () => loc, getByRole: () => loc };
const ctx = { addCookies: async () => {}, pages: () => [page], newPage: async () => page, cookies: async () => [], close: async () => {} };
export const chromium = { launchPersistentContext: async () => ctx };
`);
let r = upload({ DESK_PLAYWRIGHT: join(T, 'fake-pw.mjs'), FAKE_LOGIN: 'octocat' });
t('AC4 (fake): signed in with no composer exits 7', `${r.status}`, '7');
t('AC4 (fake): it says GitHub\'s PR page changed', r.stderr.includes(`[upload] ${NO_COMPOSER}`), true);
t('AC4 (fake): with no Playwright timeout trace', noTrace(r.out), true);
r = upload({ DESK_PLAYWRIGHT: join(T, 'fake-pw.mjs'), FAKE_LOGIN: '' });
t('AC5 (fake): signed out still exits 6', `${r.status}`, '6');
t('AC5 (fake): with the sign-in message', r.stderr.includes(SIGN_IN) && r.stderr.includes('github-signin.mjs'), true);

// ---- in a real browser: desk's own Playwright, skipped where it is not installed --------------
const pw = findPlaywright();
if (!pw.entry) {
  console.log(`SKIP composer fixtures in a browser: no desk Playwright (tried ${pw.tried.join(', ')})`);
} else {
  const { chromium } = await importPlaywright(pw);
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const open = async (name) => { await page.setContent(readFileSync(fixture(name), 'utf8')); };
  const which = (l) => l.evaluate((el) => el.closest('[data-composer]')?.dataset.composer ?? 'none');
  const opts = { wait: 3000, focus: 2000 };

  await open('react');
  t('AC1: the React page has no textarea#new_comment_field, so the old selector finds nothing', await page.locator('textarea#new_comment_field').count(), 0);
  let c = await findComposer(page, opts);
  t('AC1: the React composer\'s textarea is found', c ? `${await c.textarea.getAttribute('id')} ${await which(c.textarea)}` : 'null', '_r_24_ new');
  t('AC1: and its file input, rendered once the box is focused', c?.input ? `${await c.input.getAttribute('type')} ${await which(c.input)}` : 'null', 'file new');

  await open('classic');
  c = await findComposer(page, opts);
  t('AC2: the classic page gives textarea#new_comment_field', c ? await c.textarea.getAttribute('id') : 'null', 'new_comment_field');
  t('AC2: and its form\'s file input', c?.input ? await c.input.evaluate((el) => el.closest('form')?.querySelector('textarea')?.id ?? 'none') : 'null', 'new_comment_field');
  // Without the placeholder only the legacy id can find it: the fallback itself, not the placeholder.
  await page.evaluate(() => document.querySelector('#new_comment_field').removeAttribute('placeholder'));
  c = await findComposer(page, opts);
  t('AC2: by the legacy id alone, with no role or placeholder to match', c ? await c.textarea.getAttribute('id') : 'null', 'new_comment_field');
  t('AC2: and still its form\'s file input', c?.input ? await which(c.input) : 'null', 'new');
  // Without the id only the placeholder can find it: that selector, with its edit-form exclusion, still matches.
  await open('classic');
  await page.evaluate(() => document.querySelector('#new_comment_field').removeAttribute('id'));
  c = await findComposer(page, opts);
  t('DS-1491: by the placeholder alone, outside an edit form, the composer is still found', c?.textarea ? `${await which(c.textarea)} ${c.tried[2]?.found}` : 'null', 'new 1 match(es)');

  // GitHub's page as the live smoke met it on 10 Dec (live-2026-12-10-focused-no-file-control.html,
  // saved focused, tokens redacted): the classic composer, textarea#new_comment_field with no
  // placeholder, whose hidden file input is the one its <file-attachment> names. "Leave a comment" is
  // the placeholder of the PR description's edit box, which GitHub hides until Edit is pressed.
  const LIVE = 'live-2026-12-10-focused-no-file-control';
  const DESCRIPTION = '#issue-6903661695-body';
  await open(LIVE);
  t('DS-1491 live page: the "Leave a comment" placeholder is on the PR description\'s edit box, not the composer', await page.locator('textarea[placeholder="Leave a comment"]').last().getAttribute('id'), DESCRIPTION.slice(1));
  // As GitHub's own styles show it: the description's edit form is hidden while it is not being edited.
  await page.evaluate((sel) => { document.querySelector(sel).closest('form').style.display = 'none'; }, DESCRIPTION);
  c = await findComposer(page, opts);
  t('DS-1491 live page: the composer found is textarea#new_comment_field, not the hidden description box', c?.textarea ? await c.textarea.getAttribute('id') : 'null', 'new_comment_field');
  t('DS-1491 live page: once focused it takes files by its hidden file input, the one its <file-attachment> names', c?.input ? `${c.route} ${await c.input.getAttribute('id')} ${await c.input.evaluate((el) => el.closest('file-attachment')?.getAttribute('input'))}` : `${c?.route ?? 'null'}`, 'input fc-new_comment_field fc-new_comment_field');
  if (c?.setFiles) {
    const png = join(T, 'live.png'); writeFileSync(png, 'png');
    await c.setFiles([png]);
    t('DS-1491 live page: setFiles puts the file on that input, and none on the description\'s', `${await c.input.evaluate((el) => [...el.files].map((f) => f.name).join(','))} | ${await page.locator('#fc-issue-6903661695-body').evaluate((el) => el.files.length)}`, 'live.png | 0');
  }
  // Shown as the fixture holds it, with no styles to hide the description's edit form, it is still never taken.
  await open(LIVE);
  c = await findComposer(page, opts);
  t('DS-1491 live page: with the description\'s edit box shown too, the composer is still #new_comment_field', c?.textarea ? `${await c.textarea.getAttribute('id')} ${c.route}` : 'null', 'new_comment_field input');
  await page.evaluate(() => document.querySelector('#new_comment_field').remove());
  c = await findComposer(page, opts);
  t('DS-1491 live page: and with no composer at all, a textarea in an edit form is never taken for one', c?.textarea ?? null, null);

  await open('react-threads');
  c = await findComposer(page, opts);
  t('AC3: with review threads, the bottom new-comment composer is found, not a reply box', c ? `${await c.textarea.getAttribute('id')} ${await which(c.textarea)}` : 'null', '_r_24_ new');
  t('AC3: and the file input is the composer\'s own', c?.input ? await which(c.input) : 'null', 'new');
  // A reply box already focused has its file input; a composer that never mounts one must not take it.
  await open('react-threads');
  await page.focus('#_r_9_');
  await page.evaluate(() => { const ta = document.querySelector('#_r_24_'); ta.replaceWith(ta.cloneNode()); });
  c = await findComposer(page, opts);
  t('AC3: a reply box\'s mounted file input is never taken for the composer\'s', c ? `${await which(c.textarea)} ${c.input ? await which(c.input) : 'no input'}` : 'null', 'new no input');

  // A React page that mounts no file input: its add-files button opens a chooser.
  await open('react-add-files');
  c = await findComposer(page, opts);
  t('add-files: with no file input, the composer is still found', c ? `${await c.textarea.getAttribute('id')} ${await which(c.textarea)}` : 'null', '_r_24_ new');
  t('add-files: with no input, and a setFiles through the add-files button', c ? `${c.input} ${typeof c.setFiles}` : 'null', 'null function');
  if (c?.setFiles) {
    const png = join(T, 'shot.png'); writeFileSync(png, 'png');
    await c.setFiles([png]);
    t('add-files: setFiles uploads into the composer, not the reply box', `${await c.textarea.inputValue()} | ${await page.locator('#_r_9_').inputValue()}`, '<img alt="shot.png" src="https://github.com/user-attachments/assets/new-shot.png" /> | ');
  }
  t('add-files: the React page with an input still uses it', (await (async () => { await open('react'); const r = await findComposer(page, opts); return r?.input ? typeof r.setFiles : 'no input'; })()), 'function');

  // GitHub's page as served now (react-current.html, cut from a capture of a live PR) has no file
  // input anywhere, only the add-files button.
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  t('current page: its mounted composer has no input[type=file]', await page.locator('input[type="file"]').count(), 0);
  c = await findComposer(page, opts);
  t('current page: nor once findComposer has focused it', await page.locator('input[type="file"]').count(), 0);
  t('current page: its composer\'s textarea is found', c ? `${await c.textarea.getAttribute('id')} ${await which(c.textarea)}` : 'null', '_r_24_ new');
  t('current page: it takes files through the add-files button\'s chooser', c ? `${c.input} ${typeof c.setFiles}` : 'null', 'null function');
  writeFileSync(join(T, 'one.png'), 'png'); writeFileSync(join(T, 'two.png'), 'png'); writeFileSync(join(T, 'three.png'), 'png');
  await c?.setFiles?.([join(T, 'one.png'), join(T, 'two.png')]);
  await c?.setFiles?.([join(T, 'three.png')]);
  const tags = c ? await c.textarea.inputValue() : '';
  t('current page: files set reach the composer as GitHub\'s image tags, each call a new chooser', `${(tags.match(/alt="(one|two|three)"/g) ?? []).join(' ')} ${await page.evaluate(() => window.chosen ?? 0)}`, 'alt="one" alt="two" alt="three" 2');
  // The add-files button known by its label, or by its paperclip alone, once its text is gone.
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => { const b = document.querySelector('.container__Sx9cv_ button'); window.clip = b.querySelector('.octicon-paperclip'); b.querySelector('[data-component=text]').remove(); window.clip.remove(); b.setAttribute('aria-label', 'Attach files'); });
  c = await findComposer(page, opts);
  t('#1982 AC1: an add-files button known only by its label still opens the chooser', c?.route ?? 'null', 'chooser');
  await page.evaluate(() => document.querySelector('.container__Sx9cv_ button').removeAttribute('aria-label'));
  c = await findComposer(page, opts);
  t('#1982 AC1: negative control: with neither its label nor its icon it is not taken for one', c?.route ?? 'null', 'drop');
  await page.evaluate(() => document.querySelector('.container__Sx9cv_ button').append(window.clip));
  c = await findComposer(page, opts);
  t('#1982 AC1: and one known only by its paperclip icon', c?.route ?? 'null', 'chooser');

  // A focused composer with no file input and no add-files button falls back to a drop on its
  // textarea; one that takes neither a drop nor a paste stops the run as a page change.
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => document.querySelector('.container__Sx9cv_').remove());
  c = await findComposer(page, opts);
  t('#1982 AC4: old markup with neither a file input nor the add-files button gives the drop route', c ? `${await which(c.textarea)} ${c.route}` : 'null', 'new drop');
  let stop = null;
  try { await c?.setFiles?.([join(T, 'one.png')]); } catch (e) { stop = e; }
  t('#1982 AC4: a textarea that takes neither a drop nor a paste stops as GitHub\'s page changing, not a stall', stop ? `${stop.code} ${stop.message}` : 'no stop', `7 ${NO_FILE_ROUTE}`);

  // The page as the uploader met it once it broke (react-drop.html): no input and no button, and a
  // textarea that takes files dropped or pasted on it.
  await open('react-drop');
  await page.waitForSelector('#_r_24_');
  c = await findComposer(page, opts);
  t('#1982 AC1/AC4: on the new markup the composer is found, with the drop route', c ? `${await which(c.textarea)} ${c.input} ${c.route}` : 'null', 'new null drop');
  await c?.setFiles?.([join(T, 'one.png'), { name: 'two.png', mimeType: 'image/png', buffer: Buffer.from('png2') }]);
  await page.waitForFunction(() => (window.taken ?? []).length >= 2, null, { timeout: 3000 }).catch(() => {});
  t('#1982 AC1: the files dropped reach the composer, not the reply box, with their bytes', `${await page.evaluate(() => (window.taken ?? []).join(', '))} | ${await page.locator('#_r_9_').inputValue()}`, 'drop one.png 3, drop two.png 4 | ');
  t('#1982 AC1: as the image tags GitHub writes', ((c ? await c.textarea.inputValue() : '').match(/alt="(one|two)"/g) ?? []).join(' '), 'alt="one" alt="two"');
  // A textarea that takes a paste but not a drop: the drop changes nothing, the paste goes in, and
  // the paste is kept for the next batch.
  await open('react-drop');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => { const ta = document.querySelector('#_r_24_'); const fresh = ta.cloneNode(); ta.replaceWith(fresh); fresh.addEventListener('paste', window.takes(fresh, 'paste')); window.taken = []; });
  c = await findComposer(page, opts);
  await c?.setFiles?.([join(T, 'one.png')]);
  const t1 = Date.now();
  await c?.setFiles?.([join(T, 'two.png')]);
  const quick = Date.now() - t1 < opts.focus;
  await page.waitForFunction(() => (window.taken ?? []).length >= 2, null, { timeout: 3000 }).catch(() => {});
  t('#1982 AC1: with no drop taken, the files are pasted, and the next batch goes straight to the paste', `${await page.evaluate(() => (window.taken ?? []).join(', '))} ${quick}`, 'paste one.png 3, paste two.png 3 true');

  // A textarea a click cannot reach (another element covers it) is focused directly, and takes files
  // by a drop or paste, as the cover blocks the add-files button's click too; one that cannot be
  // focused at all says so.
  const cover = () => page.evaluate(() => { const d = document.createElement('div'); d.id = 'cover'; d.style.cssText = 'position:fixed;inset:0;z-index:9999;background:transparent'; document.body.append(d); });
  await open('react-drop');
  await page.waitForSelector('#_r_24_');
  await cover();
  c = await findComposer(page, opts);
  t('DS-1491 AC1: a covered textarea is focused directly and given the drop route', c ? `${await which(c.textarea)} ${c.route} ${await c.textarea.evaluate((el) => document.activeElement === el)}` : 'null', 'new drop true');
  t('DS-1491 AC2: and what was tried says the click timed out and the direct focus took', j((c?.tried ?? []).filter((x) => /textarea$/.test(x.looked)).map((x) => `${x.looked}: ${x.found.split(':')[0]}`)), j(['a click on the textarea: timed out', 'a direct focus on the textarea: focused']));
  await c?.setFiles?.([join(T, 'one.png')]);
  await page.waitForFunction(() => document.querySelector('#_r_24_').value.includes('alt="one"'), null, { timeout: 3000 }).catch(() => {});
  t('DS-1491 AC1: and the file dropped past the cover reaches the composer', ((c ? await c.textarea.inputValue() : '').match(/alt="one"/g) ?? []).join(' '), 'alt="one"');
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  await cover();
  c = await findComposer(page, opts);
  t('DS-1491 AC1: a covered composer with only the add-files button skips the button its click cannot reach', c ? `${c.route} ${(c.tried ?? []).some((x) => x.looked === 'the add-files button by a click')}` : 'null', 'drop true');
  stop = null;
  try { await c?.setFiles?.([join(T, 'one.png')]); } catch (e) { stop = e; }
  t('DS-1491 AC2: and one that takes no drop or paste either stops as a page change', stop ? `${stop.code} ${stop.message}` : 'no stop', `7 ${NO_FILE_ROUTE}`);
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  c = await findComposer(page, opts);
  await cover();
  stop = null;
  try { await c?.setFiles?.([join(T, 'one.png')]); } catch (e) { stop = e; }
  t('DS-1491 AC2: an add-files button covered after the composer was found stops as a page change, not a timeout', `${c?.route} ${stop ? `${stop.code} ${stop.message}` : 'no stop'}`, `chooser 7 ${NO_FILE_ROUTE}`);
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  await cover();
  await page.evaluate(() => { const ta = document.querySelector('#_r_24_'); ta.blur(); ta.addEventListener('focus', () => ta.blur()); });
  c = await findComposer(page, opts);
  t('DS-1491 AC1: one that takes no focus by either gives no route', c ? `${await which(c.textarea)} ${c.setFiles} ${c.route}` : 'null', 'new null null');

  // GitHub re-renders the composer while the page settles: the textarea being scrolled to is moving, then
  // replaced by a fresh one. remounts(n) does that n times, every 150 ms, from the composer's first mount.
  const remounts = (times) => page.evaluate((n) => {
    const root = document.querySelector('#composer-root');
    const style = document.createElement('style');
    style.textContent = '@keyframes slide { from { margin-top: 0 } to { margin-top: 400px } } .moving { animation: slide 1s linear infinite alternate }';
    document.head.append(style);
    const box = root.querySelector('[data-composer]');
    window.swaps = 0;
    const swap = () => {
      const old = root.querySelector('textarea');
      const fresh = old.cloneNode();
      old.replaceWith(fresh);
      window.swaps += 1;
      if (window.swaps < n) { setTimeout(swap, 150); return; }
      box.classList.remove('moving');
      fresh.addEventListener('focus', () => {
        if (box.querySelector('input[type=file]')) return;
        const input = document.createElement('input');
        input.type = 'file'; input.multiple = true; input.hidden = true;
        box.append(input);
      });
    };
    box.classList.add('moving');
    setTimeout(swap, 150);
  }, times);
  await open('react');
  await page.waitForSelector('#_r_24_');
  await remounts(3);
  let thrown = null;
  c = null;
  try { c = await findComposer(page, opts); } catch (e) { thrown = e; }
  t('DS-1603: a composer replaced while it is scrolled to is focused once it settles, not a crash', thrown ? `threw ${String(thrown.message).split('\n')[0]}` : `${await which(c.textarea)} ${c.route} ${await page.evaluate(() => window.swaps)}`, 'new input 3');
  // Replaced past the focus wait, and taking no direct focus either: the upload's own failure, with
  // Playwright's error, never the "no route" that pauses every repo's uploads as a page change.
  await open('react');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => document.querySelector('#composer-root').addEventListener('focusin', (e) => e.target.blur()));
  await remounts(100);
  thrown = null;
  c = null;
  try { c = await findComposer(page, opts); } catch (e) { thrown = e; }
  t('DS-1603: one that never settles throws its replacement, not a page change', thrown ? `${/Element is not attached to the DOM/.test(thrown.message)} ${thrown.code ?? 'no code'}` : `gave route ${c?.route}`, 'true no code');
  // Replaced by the very click that lands on it: the fresh one was never focused, so the click does not count.
  await open('react');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => document.querySelector('#composer-root').addEventListener('focusin', (e) => { e.target.blur(); e.target.replaceWith(e.target.cloneNode()); }));
  thrown = null;
  c = null;
  try { c = await findComposer(page, opts); } catch (e) { thrown = e; }
  t('DS-1722: one replaced as each click lands throws its replacement, not a route', thrown ? `${/Element is not attached to the DOM/.test(thrown.message)} ${thrown.code ?? 'no code'}` : `gave route ${c?.route}`, 'true no code');
  // Replaced after it was found focused, by either route that then takes no file: this one upload's
  // failure (exit 1), never the page change that pauses every repo's uploads.
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  await page.evaluate(() => {
    document.querySelector('.container__Sx9cv_').remove();
    document.querySelector('#_r_24_').addEventListener('focus', (e) => setTimeout(() => e.target.replaceWith(e.target.cloneNode()), 500), { once: true });
  });
  c = await findComposer(page, opts);
  stop = null;
  try { await c?.setFiles?.([join(T, 'one.png')]); } catch (e) { stop = e; }
  t('DS-1722: one replaced once focused, then taking no drop or paste, stops as its replacement', `${c?.route} ${stop ? `${stop.code} ${/Element is not attached to the DOM/.test(stop.message)}` : 'no stop'}`, 'drop 1 true');
  await open('react-current');
  await page.waitForSelector('#_r_24_');
  c = await findComposer(page, opts);
  await cover();
  await page.evaluate(() => { const ta = document.querySelector('#_r_24_'); ta.replaceWith(ta.cloneNode()); });
  stop = null;
  try { await c?.setFiles?.([join(T, 'one.png')]); } catch (e) { stop = e; }
  t('DS-1722: and so does one replaced before its add-files button opens no chooser', `${c?.route} ${stop ? `${stop.code} ${/Element is not attached to the DOM/.test(stop.message)}` : 'no stop'}`, 'chooser 1 true');
  // Replaced once while a covered click waits on it, the page then stalled past the check that follows
  // the click's timeout, as a loaded CI runner does, and the fresh one holding no focus: still a replacement.
  await open('react');
  await page.waitForSelector('#_r_24_');
  await cover();
  await page.evaluate(() => {
    const root = document.querySelector('#composer-root');
    root.addEventListener('focusin', (e) => e.target.blur());
    setTimeout(() => { const ta = root.querySelector('textarea'); ta.replaceWith(ta.cloneNode()); }, 600);
    setTimeout(() => { const end = performance.now() + 2500; while (performance.now() < end); }, 1600);
  });
  thrown = null;
  c = null;
  try { c = await findComposer(page, opts); } catch (e) { thrown = e; }
  t('DS-1840: one replaced on a page too stalled to say so at once throws its replacement, not a page change', thrown ? `${/Element is not attached to the DOM/.test(thrown.message)} ${thrown.code ?? 'no code'}` : `gave route ${c?.route}`, 'true no code');
  // Taken off the page while a covered click waits on it, with none in its place: no replacement to
  // blame, so the click's timeout stays one and reads as a page change.
  await open('react');
  await page.waitForSelector('#_r_24_');
  await cover();
  await page.evaluate(() => { setTimeout(() => document.querySelector('#composer-root textarea').remove(), 600); });
  thrown = null;
  c = null;
  try { c = await findComposer(page, opts); } catch (e) { thrown = e; }
  t('one removed mid-click with none in its place gives no route, not a replacement', thrown ? `threw ${String(thrown.message).split('\n')[0]}` : `gave route ${c?.route}`, 'gave route null');
  await open('no-composer');
  const t0 = Date.now();
  c = await findComposer(page, opts);
  t('no composer by role, placeholder or legacy id gives no textarea', c?.textarea ?? null, null);
  t('DS-1491 AC2: and lists each selector it looked for', j((c?.tried ?? []).map((x) => x.looked)), j(['role=textbox[name="Markdown value"]', 'textarea#new_comment_field', 'textarea[placeholder="Leave a comment"]:not(form.js-comment-update textarea)']));
  t('and is said once the wait passes, not later', Date.now() - t0 < opts.wait + 2000, true);
  // A public PR signed out renders, with an empty user-login and a sign-up prompt where the composer
  // was: no composer, and the smoke test says so rather than crash on the textarea it has not got.
  await open('signed-out-public');
  c = await findComposer(page, opts);
  let described = null;
  try { described = await describeComposer(c); } catch (e) { described = `threw ${e.message.split('\n')[0]}`; }
  t('DS-1491: a signed-out public PR has no composer, and the smoke test describes it as none', `${c?.textarea ?? null} ${described}`, 'null none');
  await page.setContent('<html><head><meta name="csrf-token" content="tok-meta"><script>var s = "tok-script";</script></head><body><form><input type="hidden" name="authenticity_token" value="tok-input"><textarea></textarea></form></body></html>');
  const saved = await pageHtml(page);
  t('DS-1491 AC2: the saved page keeps its markup and drops scripts, meta content and hidden input values', `${saved.includes('name="authenticity_token"')} ${saved.includes('name="csrf-token"')} ${/tok-/.test(saved)}`, 'true true false');
  await browser.close();

  // upload-images.mjs end to end in a real browser, its PR page served from a fixture.
  writeFileSync(join(T, 'served-pw.mjs'), `
import { readFileSync } from 'node:fs';
const real = await import(${JSON.stringify(pw.entry)});
export const chromium = { launchPersistentContext: async (_profile, opts) => {
  const browser = await real.chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: opts?.viewport });
  await ctx.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(process.env.FIXTURE, 'utf8') }));
  const close = ctx.close.bind(ctx);
  ctx.close = async () => { await close(); await browser.close(); };
  return ctx;
} };
`);
  const served = (name, argv) => upload({ DESK_PLAYWRIGHT: join(T, 'served-pw.mjs'), PLAYWRIGHT_BROWSERS_PATH: pw.browsers ?? process.env.PLAYWRIGHT_BROWSERS_PATH ?? '', FIXTURE: name.includes('/') ? name : fixture(name) }, [], argv);
  r = served('no-composer');
  t('AC4: a signed-in page with no composer exits 7', `${r.status}`, '7');
  t('AC4: within 30 seconds', r.ms < 30000, true);
  t('AC4: printing that GitHub\'s PR page changed', r.stderr.includes(`[upload] ${NO_COMPOSER}`), true);
  t('AC4: with no Playwright timeout trace', noTrace(r.out), true);
  const said = /selectors tried and a page snapshot: (\S+\.json)\)/.exec(r.stderr)?.[1];
  let snap = null; try { snap = JSON.parse(readFileSync(said, 'utf8')); } catch { /* not saved */ }
  t('DS-1491 AC2: it names the record it saved in the state folder', said?.startsWith(join(T, 'state', 'upload-page')) ?? false, true);
  t('DS-1491 AC2: which lists the selectors tried and the page saved, with no scripts', snap ? `${snap.tried.length} ${snap.why === NO_COMPOSER} ${!/<script/i.test(readFileSync(snap.page, 'utf8'))}` : 'none', '3 true true');
  r = served('signed-out');
  t('AC5: a signed-out page still exits 6', `${r.status}`, '6');
  t('AC5: with the sign-in message', r.stderr.includes(SIGN_IN), true);
  r = served('signed-out-public');
  t('DS-1491: a signed-out public PR exits 6 as a sign-out, not 7 as a page change', `${r.status} ${r.stderr.includes(SIGN_IN)} ${r.stderr.includes("GitHub's PR page changed")}`, '6 true false');

  // The self-test: the route on each page, nothing uploaded, and a page change said as one.
  const SELFTEST = ['--selftest', '7'];
  r = served('react-current', SELFTEST);
  t('#1982 AC3: the self-test on the current page exits 0 naming the add-files chooser', `${r.status} ${/selftest: acme\/widgets #7 .*add-files button's file chooser; nothing was uploaded/.test(r.stdout)}`, '0 true');
  r = served('react-drop', SELFTEST);
  t('#1982 AC3: on the new markup it names the drop route, proven by a probe image', `${r.status} ${/selftest: .*a drop on the textarea, .*a one-pixel probe image proved it; nothing was posted/.test(r.stdout)}`, '0 true');
  // The live page saved its user-login meta with no content; served signed in as octocat.
  const liveSignedIn = join(T, 'live-signed-in.html');
  writeFileSync(liveSignedIn, readFileSync(fixture('live-2026-12-10-focused-no-file-control'), 'utf8').replace('<meta name="user-login">', '<meta name="user-login" content="octocat">'));
  r = served(liveSignedIn, SELFTEST);
  t('DS-1491: the self-test on the live page exits 0 naming the composer\'s file input', `${r.status} ${/selftest: acme\/widgets #7 .*the composer's file input; nothing was uploaded/.test(r.stdout)}`, '0 true');
  if (r.status) console.log(r.out);
  r = served('no-composer', SELFTEST);
  t('#1982 AC3: with no composer it exits 7 saying GitHub\'s PR page changed', `${r.status} ${r.stderr.includes(`[upload] ${NO_COMPOSER}`)}`, '7 true');
  r = upload({}, [], ['--selftest', '7', 'extra']);
  t('#1982 AC3: the self-test takes a PR and nothing else', `${r.status} ${r.stderr.includes('--selftest <pr-number>')}`, '1 true');

  // A page with no route at all: the run stops as a page change, with nothing logged as throttled.
  const noRoute = join(T, 'no-route.html');
  writeFileSync(noRoute, readFileSync(fixture('react-drop'), 'utf8').replace("document.querySelectorAll('textarea').forEach(wire);", ''));
  r = served(noRoute);
  t('#1982 AC4: markup that takes no file by any route exits 7 saying GitHub\'s PR page changed', `${r.status} ${r.stderr.includes(`[upload] ${NO_FILE_ROUTE}`)}`, '7 true');
  r = served(noRoute, SELFTEST);
  t('#1982 AC3: the self-test on markup that takes no probe by drop or paste exits 7 saying so', `${r.status} ${r.stderr.includes(`[upload] ${NO_FILE_ROUTE}`)} ${/selftest:/.test(r.stdout)}`, '7 true false');
  let logged = ''; try { logged = readFileSync(join(deskHome, 'upload-log.jsonl'), 'utf8'); } catch { /* none written */ }
  t('#1982 AC4: and it is not logged as GitHub\'s rate limit', /throttled/.test(logged), false);

  // End to end: on the current page one image is uploaded and its tag reaches the body.
  // This gh keeps the body it is given, so the run reads back what it wrote. Last: the run leaves
  // its tags file beside the images.
  const bodyOut = join(T, 'edited-body.md');
  writeFileSync(join(fakes, 'gh'), '#!/bin/sh\nif [ "$2" = edit ]; then cat > "$GH_BODY_OUT"; elif [ -f "$GH_BODY_OUT" ]; then cat "$GH_BODY_OUT"; else echo "| _drag after-desktop.png_ |"; fi\n');
  r = upload({ DESK_PLAYWRIGHT: join(T, 'served-pw.mjs'), PLAYWRIGHT_BROWSERS_PATH: pw.browsers ?? process.env.PLAYWRIGHT_BROWSERS_PATH ?? '', FIXTURE: fixture('react-current'), GH_BODY_OUT: bodyOut });
  t('current page: an upload exits 0', `${r.status}`, '0');
  if (r.status) console.log(r.out);
  let edited = ''; try { edited = readFileSync(bodyOut, 'utf8'); } catch { /* not written */ }
  t('current page: and the PR body gets the image in place of its placeholder', edited.includes('https://github.com/user-attachments/assets/after-desktop-0001') && !edited.includes('_drag after-desktop.png_') ? 'replaced' : edited, 'replaced');
}

// ---- AC6: the live smoke test, only when asked for --------------------------------------------
const smoke = process.env.DESK_COMPOSER_SMOKE ?? '';
if (!smoke) {
  console.log('SKIP live composer smoke test: set DESK_COMPOSER_SMOKE=<owner/repo>#<pr> to run it (it uses the network and the signed-in profile)');
} else if (!pw.entry) {
  t('smoke: needs desk Playwright', 'not installed', 'installed');
} else {
  const [, repo, pr] = /^([^#\s]+\/[^#\s]+)#(\d+)$/.exec(smoke) ?? [];
  // tests/run.sh gives every suite a HOME of its own, where the machine's profile resolves to an empty
  // one with no saved login: a page opened on it is signed out however valid the real login is. The
  // run passes the caller's HOME as DESK_COMPOSER_HOME, and the profile is resolved under it.
  const callerHome = process.env.DESK_COMPOSER_HOME;
  const deskEnv = pathToFileURL(join(HERE, '..', 'desk', 'bin', 'desk-env.mjs')).href;
  const profile = callerHome
    ? spawnSync(process.execPath, ['--input-type=module', '-e', `console.log((await import(${JSON.stringify(deskEnv)})).browserProfile())`], { env: { ...process.env, HOME: callerHome }, encoding: 'utf8' }).stdout?.trim() ?? ''
    : browserProfile();
  const login = profile ? loginState(profile) : { status: 'unresolved', file: `no profile under ${callerHome}` };
  const held = profile && psRows('pid=,args=').some((p) => p.args.includes(`user-data-dir=${profile}`));
  if (!repo) t('smoke: DESK_COMPOSER_SMOKE is <owner/repo>#<pr>', smoke, '<owner/repo>#<pr>');
  else if (login.status !== 'ok') t(`smoke: the profile ${profile || '(none)'} has a saved GitHub login`, `${login.status}: ${login.file}`, 'ok');
  else if (held) t('smoke: the shared profile is free', 'in use', 'free');
  else {
    const { chromium } = await importPlaywright(pw);
    const ctx = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1400, height: 1200 } });
    try {
      await ctx.addCookies(loadSessionCookies(profile));
      const page = ctx.pages()[0] ?? await ctx.newPage();
      await page.goto(`https://github.com/${repo}/pull/${pr}`, { waitUntil: 'domcontentloaded' });
      const user = await page.evaluate(() => document.querySelector('meta[name="user-login"]')?.content || '');
      t(`smoke: ${repo}#${pr} is signed in`, user ? 'signed in' : 'signed out', 'signed in');
      const c = await findComposer(page);
      console.log(`smoke: composer textarea: ${await describeComposer(c)}`);
      t(`smoke: ${repo}#${pr} has a composer`, !!c?.textarea, true);
      t(`smoke: ${repo}#${pr}'s composer has a way to add files once focused (nothing is uploaded)`, !!c?.setFiles, true);
      // DESK_COMPOSER_CAPTURE=<file> also saves the page as it stands once the composer is focused, to
      // build a fixture from: no scripts, styles or svg paths, and no hidden input's value or meta
      // content, which hold the session's tokens. Nothing is uploaded.
      if (process.env.DESK_COMPOSER_CAPTURE) {
        const html = await pageHtml(page);
        writeFileSync(process.env.DESK_COMPOSER_CAPTURE, html);
        console.log(`smoke: saved the focused page to ${process.env.DESK_COMPOSER_CAPTURE} (${html.length} chars)`);
      }
    } finally { await ctx.close(); }
  }
}

rmSync(T, { recursive: true, force: true });
console.log(`${fails ? 'FAIL ' : ''}${fails} failed`);
process.exit(fails ? 1 : 0);
