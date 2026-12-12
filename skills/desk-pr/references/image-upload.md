# Uploading PR images by hand-driven browser

Read this when `~/.claude/desk/bin/upload-images.mjs` is not installed, or when it fails and you
have to work out why. Every rule below cost at least one failed run. The `pr-images` gate in
`screenshots.md` (*Upload the images automatically*) applies unchanged, and each re-run is a fresh use of it — get the wait right first time.

## Setup

Do not use the Playwright MCP for this. Drive the signed-in profile directly:

```js
import { readFileSync } from 'node:fs';
process.env.PLAYWRIGHT_BROWSERS_PATH = '<home>/.claude/desk/playwright/browsers';
const { chromium } = await import('<home>/.claude/desk/playwright/node_modules/playwright/index.mjs');
const PROFILE = '<config §2 "Signed-in browser profile", or ~/.cache/ms-playwright-mcp/desk-profile when unset>';
const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, viewport: { width: 1400, height: 1200 } });
await ctx.addCookies(JSON.parse(readFileSync(`${PROFILE}.github-session.json`, 'utf8')).cookies);
```

The profile drops GitHub's login (a session cookie) when it closes, so the login lives in
`<profile>.github-session.json`, which `github-signin.mjs` writes and Claude's Playwright MCP also
loads. No such file, or GitHub shows you signed out: the login has expired; run
`node ~/.claude/desk/bin/github-signin.mjs` where there is a screen.

Use desk's own Playwright (installed by `install.sh`), never the repo's, so the profile is always
opened by the same Chromium build: an older build crashes on a profile a newer one wrote. Import it by **absolute path**, after setting the browsers path:
Playwright reads `PLAYWRIGHT_BROWSERS_PATH` once, on first import.

## Steps

0. **Check nothing else holds the profile.** A live Chromium on it owns a `SingletonLock`, so a
   second launch dies with "Failed to create a ProcessSingleton" — or has its page closed under it
   mid-upload.

   ```bash
   pgrep -af "[u]ser-data-dir=<profile dir>"
   ```

   The bracket stops `pgrep` matching its own command line. The usual holder is another upload, or a
   Playwright MCP still configured on the profile by an older install (`install.sh` now runs it
   `--isolated`, off the profile). **Do not kill it**; it may belong to another session. Say the profile is busy and let the user free
   it. Copying the profile is not a workaround: it is a directory of live session cookies, and the
   classifier refuses it, correctly.
1. **Check the session.** `meta[name="user-login"]` must match config §1 GitHub handle. Signed out, or
   someone else: stop, use the placeholder table, never attempt a login.
2. **Upload into the new-comment box, never submit it.** Assets persist either way, so the
   description is never left half-edited. Open the PR with `waitUntil: 'domcontentloaded'` —
   **never `networkidle`**, GitHub long-polls and the goto times out.
3. **Find the new-comment composer by role or placeholder, and focus it first.** GitHub's React PR
   page has no stable id: take the **last** `getByRole('textbox', { name: 'Markdown value' })`, else
   `textarea#new_comment_field`, the classic page's composer, and only then the last
   `textarea[placeholder="Leave a comment"]` outside a `form.js-comment-update` (review-thread reply
   boxes are the same kind of textbox, above the composer). On the classic page that placeholder is
   the PR description's hidden edit box, which takes no focus: never upload there.
   Never select by the React id (`_r_24_`): it changes on every load. Then `scrollIntoViewIfNeeded()`
   → `click()`, and where the click cannot reach it (another element covers it), `focus()`. A
   composer focused that way takes files by its file input, else a drop or paste, never the
   add-files button, which needs a click too.
   GitHub can replace the composer while the page settles, which fails either with "Element is not
   attached to the DOM": find it again and retry, starting no new try once the focus wait has passed. One
   that never settles is a failed upload to run again, not a page change.
   Without the focus there is no file input on the React page and no POST to
   `/upload/policies/assets` on either. Signed in with none of the three found means GitHub changed
   its page: stop and say so (`upload-images.mjs` exits 7 with "GitHub's PR page changed"), never
   retry. On any page change it saves the selectors it tried and the page, stripped of its tokens, to
   `upload-page/` in the batch's state folder and names the record in that line: build the fix's
   fixture from it.
4. **The file input is hidden.** It is the `input[type=file]` in the composer's nearest ancestor that
   holds one and no other textarea (the classic page's form), so a reply box's input is never taken
   for it, and on the React page appears only after step 3's focus.
   Wait for it with `{ state: 'attached' }` — the default `visible` times out with the element right there.
   **GitHub's current PR page has no file input at all**: its "Paste, drop, or click to add files"
   button, in the same ancestor as the composer's textarea, makes one off the page and clicks it.
   There, click that button inside `page.waitForEvent('filechooser')` and `setFiles` on the
   chooser, one click per batch (`pr-composer.mjs`'s `setFiles` does this). The button is known by
   its text, an `aria-label` or `title` naming files, or its paperclip icon. **With neither an input
   nor that button once focused**, drop the files on the textarea (a `DataTransfer` holding them, in
   `dragenter`, `dragover` and `drop` events), else paste them (a `paste` event carrying it), and
   keep the route only once the textarea's value changes, which GitHub's "Uploading <file>" does at
   once. A textarea that changes for neither is a page change (exit 7), never a stall.
   `upload-images.mjs --selftest <pr>` says which route a PR's page gives, submitting nothing: a file
   input or add-files button uploads nothing, and a drop or paste route is proved by a one-pixel probe
   image (one unreferenced asset), the textarea then put back. Either way it is `multiple`; setting up to 15 files in one `setInputFiles` works **provided the wait in
   step 5 is per file**. Set only the files the cells name, 15 at a time, and record each batch's
   links before the next. `input.files.length` reads 0 afterwards because GitHub consumes it.
5. **Wait per file, on that file's own finished tag.** GitHub inserts an HTML `<img>` into the
   textarea's value, not `![alt](url)` markdown, and the **alt drops the extension**
   (`before-mobile.png` → `alt="before-mobile"`). It also inserts `Uploading <file>…` the instant a
   file is set, so a wait on "filename present and some `user-attachments` URL present" passes
   immediately from the previous file's URL — such a loop can print six successes while GitHub
   keeps one asset.

   ```js
   const base = file.replace(/\.[^.]+$/, '');
   const ta = await composer.elementHandle();   // step 3's textarea
   await page.waitForFunction(([ta, base, file]) => {
     const t = ta.value;
     return new RegExp(`<img[^>]*alt="${base}"[^>]*src="https://github.com/user-attachments/assets/`).test(t)
       && !t.includes(`Uploading ${file}`);
   }, [ta, base, file], { timeout: 180000 });
   ```

6. **Capture the tags before clearing the textarea**, then clear it. There is no API to list
   `user-attachments` assets afterwards; the only recovery is re-uploading. Map tags to cells **by
   alt**, never by upload order.
7. **Set the body with `gh pr edit <n> --repo <§0 GitHub repo> --body-file`**, not the browser
   editor — the file on disk is your undo. Write that file from the **live** body
   (`gh pr view <n> --repo <§0 GitHub repo> --json body --jq .body`) fetched just before the edit, never from your local draft, so whatever CI or a bot added since
   the PR opened survives; swap only the `_drag <file>_` cells (`opening.md`, "Editing the body
   later"). `<img alt="…" src="…" width="400">` in the cells keeps a multi-row table readable.
8. **Verify.** Reload with `domcontentloaded`, `window.scrollTo(0, 400)`, wait a few seconds so the
   description images load, then select images **by alt** and read `naturalWidth`. On a private repo
   the rendered src is rewritten to `private-user-images.githubusercontent.com`, so
   `img[src*="user-attachments"]` finds nothing and looks like a failure. A shot captured at viewport
   783 reports 783 — or **double with `deviceScaleFactor: 2`**, which is the proof, not a mismatch.
   `naturalWidth` also catches a harness that rendered at the wrong size (a 262px
   "before"). Confirm no `_drag ` cells remain and the PR is in the state you left it.
9. Delete `.playwright-mcp/` — it is not gitignored. Confirm `git status`.

## When it appears to hang

Log requests to `/upload/` and dump the textarea value before suspecting permissions or the session.

| Symptom | Cause |
|---|---|
| No POST to `/upload/policies/assets` | The form was never focused (step 3) |
| 201 from the upload, wait still times out | The wait condition is wrong: markdown regex, or alt with the extension (step 5) |
| A batch that worked earlier in the day fills nothing for minutes | GitHub's rate limit (about 80 uploads a minute, 500 an hour). Stop; never retry sooner than 15 minutes |
| "We don't support that file type" / "Attaching documents requires write permission" in the DOM | Pre-rendered error templates, always present. Not a real failure |
