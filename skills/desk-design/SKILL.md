---
name: desk-design
description: >-
  Use when a Claude Design canvas or Slides deck that a ticket's Design section links must be saved
  into the repo, checked or compared on its own, outside a /desk-ticket or /desk-admit run: "save
  this design", "snapshot the canvas for ABC-123", "is the saved design still current?", "the
  designer updated the canvas", "render the boards", "screens of the design", "compare the build
  with the design", a design's self-contained HTML export to import, "migrate my repos' designs to
  refs", or `/desk-design <TICKET>`. Not
  for implementing the design (muriel-design-engineer) or designing one.
---

# desk-design

## Overview

A shared Claude Design artifact is viewable from another account but not editable, and a headless
worker cannot read one at all. So a canvas a ticket links is copied into the repo (§2 Design canvases
directory, `desk-env get design-dir`, default `docs/design/`) and every reader works from that copy.
`desk/bin/desk-design.mjs` does the copying; it never talks to claude.ai. **You** read the artifact,
with the Artifact tool, and hand it the files.

**Core principle: read the artifact once, completely, then work only from the saved copy.**

Resolve this repo's config first:

```bash
desk-env where        # SLUG=, GH_REPO=, CONFIG=, CREDS=, EXISTS=yes|no
```

`EXISTS=no`: run `/desk-setup` first; the design directory and Storybook rows come from the config.

Every design belongs to a ticket: `--key` is required, and the copy lands under the ticket's epic,
or the ticket itself (`check` names the folder). With no ticket named, ask for one; never invent a key.

| The user wants | Run | Detail |
|---|---|---|
| to know whether a ticket's design is saved | `check` | step 1 |
| a canvas or deck saved into the repo | Artifact reads, then `save` (on the ticket's branch) or `write` + `propose` (no branch yet) | step 2 |
| a design's HTML export saved | `import` | step 3 |
| to know whether the saved copy is current | `status` | step 4 |
| where each claude.ai artifact the ticket links is saved (what a worker reads instead of the link) | `copies <TICKET>` | `design-canvas.md` |
| screenshots of every board (at the width it was drawn for), on the ticket too | `render`, then `attach` | step 5 |
| the built UI set beside each board | `compare` | step 6 |
| how many uploads the ticket's PR needs, and how long | `estimate` | step 7 |
| the design folders their repos track moved onto design refs ("migrate my repos") | `migrate --all` | step 8 |

The script is `node ~/.claude/desk/bin/desk-design.mjs <command> …`; its header lists every flag.

## 1. Check

```bash
node ~/.claude/desk/bin/desk-design.mjs check <TICKET>
```

- `ok: no unsaved Claude Design canvas`: every artifact the ticket links has a copy on the base (or
  it links none). Step 4 if the user asked whether it is current.
- `advisory … it is snapshotted at <path>`: a snapshot exists but is not in the repo yet: step 2's
  `save` or `propose` from that path, with no Artifact read. A single page snapshotted this way does
  not block a build.
- `advisory … but not its saved copy <path>`: saved, but the Design section lacks the repo path:
  add it beside the link (end of step 2).
- `advisory … uses no board from it`: the Design section links a canvas but says no board applies to
  the ticket, so nothing needs saving.
- `blocking` (exit 1): no copy is saved on the base. It names the URL and the folder: step 2.

## 2. Save a canvas or deck

First check who owns the artifact, before listing or reading any file (`design-canvas.md`'s
`blocking` step): one created outside the user's organisation asks once whether Claude may read it
for the rest of this conversation, which the user answers here; a session that cannot ask reads none.
A spec or notes page the ticket links outside its Design section is saved the same way, as a page.
Then read every file the design needs, with the Artifact tool, into `$DESK_STATE/designs/<TICKET>/`
(`desk-env paths` prints `DESK_STATE`). **Read `desk-ticket/references/design-canvas.md` first**: it
lists the files (`project/canvas.json`, every `project/*.dc.html`, what they load), and the two kinds
a board needs that are not among the published files (each `/_blob/<id>` asset, one `read` apiece;
`artifact-type/dc-runtime.js` for `support.js`). A deck is `project/deck.json` and <!-- prose-ok: a design artifact's files, not desk's -->
`project/slides/<id>.html`. Note the artifact's version from the files listing, and its sharing
setting from the Artifact tool: `yes` when it is shared with the user's organisation, `no` when it
is not, `unknown` when the tool does not say or there was no Artifact read. The ticket is how a
design reaches another developer, and they can open the link only when it is shared.

**An artifact that returns a summary or an error, not its files,** is not one this account can read.
Never save a summary. Ask, in one `AskUserQuestion`: the design's HTML export by its path
(Recommended: it needs no sharing), or share the artifact with this account. An export goes to step 3.

Then, **on the ticket's branch** (a `/desk-ticket` run, or a branch the user has open for it):

```bash
node ~/.claude/desk/bin/desk-design.mjs save $DESK_STATE/designs/<TICKET> --key <TICKET> \
  [--epic <EPIC>] [--boards '<board>,<board>'] --url <artifact URL> --version <v> --shared <yes|no|unknown>
```

then step 5, and commit the folder on that branch: its HTML, assets and `source.json`, never
screenshots (`render` writes them into a `screens/` that git ignores). An `unshared:` line means
the artifact is not shared with the organisation, and a `check:` line means its sharing could not be
read: tell the user, with the way to share it that the line names.

**With no branch for it** (the user only wants the design in the repo), record the snapshot and let
`propose` cut the branch, from the main checkout:

```bash
node ~/.claude/desk/bin/desk-design.mjs write $DESK_STATE/designs/<TICKET> --url <artifact URL> \
  --version <v> --key <TICKET> [--epic <EPIC>]
node ~/.claude/desk/bin/desk-design.mjs propose $DESK_STATE/designs/<TICKET> --shared <yes|no|unknown>
```

`saved: <path> … no PR needed` means the base already holds it: run step 5 (`render`, then
`attach`) on that folder in the main checkout. `committed: <path> on <branch> in <worktree>`, or
`unchanged: <branch> in <worktree>` (an earlier run committed it, and may have stopped before
rendering): render it there (step 5, `attach` included; the screens stay out of git), and open the PR with `desk-pr`
if it is not open yet, titled `docs(design): <FOLDER> design canvas`. It goes through the normal
review. An `unshared:` or
`check:` line is told to the user as above.

`save` refuses, saving nothing, on `missing: <file>` (read that file too; `missing: asset <id>` is a
`/_blob/<id>` still to read). It keeps every file the snapshot holds and every image a board
loads, at any size, but no rendered screenshot: a png, jpg or webp a `source.json` lists as
rendered, or one under a `screens/`, `png/` or `screenshots/` folder that no text file names, is
left out, each printed as a `dropped:` line. A `remote:` line is a file loaded from the network that will not render
offline: tell the user. Once saved, make the ticket's Design section carry both the artifact URL and
the repo path (the `design:` line `save` prints) with `desk-jira`, under §3 `jira-edit`.

## 3. Import an HTML export

```bash
node ~/.claude/desk/bin/desk-design.mjs import <path> --url <artifact URL> --key <TICKET> [--key <T2>] [--epic <FOLDER>]
```

Only the path the user gave; never search their folders for it. Exit 4 names the first file the page
loads from elsewhere: it is not self-contained, so ask for one that is. Then `propose` as in step 2.

## 4. Is the saved copy current?

List the artifact's files (`Artifact action:list scope:files`) for its current version, then:

```bash
node ~/.claude/desk/bin/desk-design.mjs status <saved folder> --version <v>
```

Exit 0: current. Exit 3: the artifact has moved on. Say so, and re-save (step 2) only on the user's
confirmation: a re-save replaces the boards a build was checked against.

## 5. Render

```bash
~/.claude/desk/bin/with-lock.sh browser node ~/.claude/desk/bin/desk-design.mjs render <saved folder> [--widths <w,w>]
```

Screenshots are never saved with a design: `render` draws them on demand. It renders each board
once, at the width it was drawn for, into `screens/<board>@<width>.png` beside a `screens.json`
listing them, in a `screens/` that git ignores, and leaves `source.json` and the README as saved.
A width the user or ticket asks for besides goes in `--widths`, and every board not drawn at it is
labelled `not drawn by the designer`; config §5 Breakpoints adds no widths. A board-less single page
renders at those widths, or at 1280 with none. A second render replaces the first, and the same
design renders the same bytes on the same machine. Exit 4 names a board and the file it could not
load (save that file, step 2); exit 6 means there is no browser to render with (Playwright or its
Chromium missing: re-run `./install.sh`), and names the Claude Design link. A deck is not rendered
(slides are a fixed 1920×1080): open its `index.html`.

Then put the ticket's screens on its Jira ticket, where a developer picking it up reads the design:

```bash
node ~/.claude/desk/bin/desk-design.mjs attach <saved folder> --key <TICKET>
```

It attaches one screen per board of the ticket's, at the width the board was drawn for (its widest
where none is recorded), as `design-<folder>@<board>@<width>.png`, and deletes the ones an earlier
`attach` of the same folder left, so a re-save replaces them rather than adding
to them, and another saved design's screens on the ticket stay. `not attached:` names why nothing
went: config §3 `jira-edit` is not `yes` or there is no config (tell the user, and where the
screens are), or nothing is rendered from the saved version yet (render it first).

## 6. Compare the build with each board

Needs §4 Storybook (`desk-env cmds storybook-cmd`); with it unset, say there is nothing to compare
against. Build it and compare, both under the browser lock, exactly as
`desk-ticket/references/design-canvas.md` "Comparing the build with each board" says, then remove the
build folder. Report each pair `PASS` or `FAIL` with what differs, and each `not compared: <board>`
with its reason.

## 7. Estimate the PR's uploads

```bash
node ~/.claude/desk/bin/desk-design.mjs estimate <saved folder> --key <TICKET>
```

It prints the ticket's boards × §5 Themes (`desk-env list themes`) as an upload count, and the time
those uploads take at desk's upload pace, as `desk-ticket/references/design-canvas.md` "The groom
states the PR's upload count and time" describes. A `flag:` line means that time is over an hour:
suggest splitting the ticket by board, and never split it yourself.

## 8. Migrate the repos' design folders to refs

When the user asks to migrate their repos' designs (or a repo's), migrate every repo desk is
configured for on this machine, whichever checkout you are in:

```bash
~/.claude/desk/bin/with-lock.sh browser node ~/.claude/desk/bin/desk-design.mjs migrate --all
```

Each repo runs in its own §2 Primary repo root with its own config, so its design directory and Jira
site are its own. Each folder a repo's branches track is published to its design ref (the keep rule
leaves off rendered screenshots, each printed as `dropped:` with their total) or retired, rendered
offline from the ref, and a draft PR per branch deletes the confirmed ones.

Report the `summary:` block as printed: per repo, the folders published, those left tracked with each
reason, and those deleted with their PR, or `nothing to migrate`, or why it was not migrated. Then:

- **Exit 6**: no browser can render, and no repo was touched: give the install command it names.
- **Exit 3**: a repo was not migrated (an unreadable config, no repo root, a missing one, a root
  holding another repo's checkout, or its migrate failed), or left a delete PR unopened: name each
  with its reason. The others were migrated.
- **Never merge a delete PR yourself.** Each says which desk release must be on every machine whose
  desk runs on the repo, through `/desk-update`, before it merges.

## Red flags — stop

- About to save, or build from, an Artifact `read` that returned a summary
- About to invent a ticket key for `--key`
- About to re-save over an existing copy the user has not confirmed
- About to run `render` or `compare` without `with-lock.sh browser`
- About to commit a saved folder on the main checkout's default branch instead of the ticket's branch or `propose`'s
- About to hand-copy files into the design directory instead of `save`, `import` or `propose`
