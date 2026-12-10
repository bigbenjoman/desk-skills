# desk-ticket: a Claude Design canvas

Read at Stage 0 when the ticket links a claude.ai artifact (its Design section a Claude Design one,
or anywhere else a spec or notes page); it covers that
stage's check and Stage 1's save. A session that reached Stage 1 without reading it at Stage 0
(one resumed from the resume file) reads it at Stage 1.

**A Claude Design canvas is saved into the repo (Stages 0–1).** A shared artifact is viewable from
another account but not editable, and a headless worker cannot read one at all, so whenever a
ticket's Design section links a Claude Design artifact, the canvas goes into the repo and every
reader works from there. At Stage 0, check it (it also says where the copy belongs: under the
ticket's epic, or the ticket itself):

```bash
node ~/.claude/desk/bin/desk-design.mjs check <TICKET>    # blocking: … names the URL and the path; exit 1
```

**An `advisory` that says `it is snapshotted at <path>`** means `/desk-admit` or the orchestrator has
already saved every file the design needs. Save from that path (`desk-design.mjs save <path> --key
<TICKET>`, below; its `source.json` carries the URL and version) and build from the saved copy, with
no Artifact read: the snapshot stands in for the artifact even once it can no longer be read, so a
headless worker never parks asking for the design. A single-page artifact (a page with no
`canvas.json`) is saved and read the same way.

**A Slides deck is saved the same way.** Its snapshot holds `project/deck.json` and each slide at
`project/slides/<id>.html`; `save` copies them with their `/_blob/<id>` images and writes an
`index.html` beside them: open it to read every slide in order, offline. A deck has no boards and is
not rendered (slides are a fixed 1920×1080). An `advisory` that says `a single page rather than a
canvas or deck` needs nothing saved before the build.

**Two kinds of file a board needs are not among the published files.** Its images are `/_blob/<id>`
asset ids, in its attributes or in strings in its script: read each by its id, one `read` with
`path: "/_blob/<id>"` apiece (a `paths` read refuses asset ids), into the same `out_dir` as the files
below. And the `./support.js` a board loads is the type's runtime, which the artifact serves rather <!-- prose-ok: a design artifact's file, not desk's -->
than publishes: read `artifact-type/dc-runtime.js` instead. The save finds an asset by its id as the <!-- prose-ok: a design artifact's file, not desk's -->
file name, saves it as `assets/<id>.<ext>` and points the boards at it, and saves `dc-runtime.js` as the <!-- prose-ok: a design artifact's file, not desk's -->
`support.js` they load. `missing: asset <id>` is an asset still to read. <!-- prose-ok: a design artifact's file, not desk's -->

**An `advisory` that says `uses no board from it`** means the Design section links a canvas (often
its epic's) but says no board applies to this ticket: nothing needs saving, and the ticket builds
without it.

**A claude.ai artifact the ticket's description links outside its Design section** (a spec or notes
page) is checked and saved the same way, as a page: `check` names it in its own `blocking` or
`advisory` line. `check` reads only the description, so one linked only in a comment is moved into
the description first.

**Before you list or read any file of the artifact a `blocking` line names (a canvas, a deck or a
page), check who owns it**: list the artifact itself with the Artifact tool (`action:list` with no `scope:files`,
which lists no file). One created outside the user's organisation asks, on the first read, whether
Claude may read it for the rest of this conversation: in an interactive session the user answers it
once and you carry on as below. A session that cannot answer it (headless, or a worker) reads none:
it parks naming the artifact. A read that still returns a summary, not the files, is asked as below.

**A worker never reads the link.** It reads the copy instead, wherever it is:

```bash
node ~/.claude/desk/bin/desk-design.mjs copies <TICKET>   # <url> TAB <saved folder, snapshot, or -> per artifact
```

A `-` (exit 1) is an artifact with no copy: park naming it, never fetch it.

A `blocking` line means no copy is saved yet. With the Artifact tool, list the artifact's files
(`action:list scope:files`) and read `project/canvas.json`, every board's `project/*.dc.html`, and
the `support.js`, stylesheets and fonts they load, with `paths` and `out_dir: $DESK_STATE/designs/<TICKET>/`. <!-- prose-ok: support.js is a design artifact's file, not desk's -->
Then, on the branch after Stage 1:

```bash
node ~/.claude/desk/bin/desk-design.mjs save $DESK_STATE/designs/<TICKET> --key <TICKET> \
  [--boards '<board>,<board>'] [--epic <EPIC>] --url <artifact URL> --version <its version>
```

`--boards` names a board by its title, commas and all, or its file name (`Main.dc.html`). A name
that matches no board exits 2, saving nothing, and lists the boards the canvas has.

In a batch the orchestrator's snapshot already records the URL and version, so `--url` and
`--version` are left off. It copies those files into `<§2 Design canvases directory>/<EPIC or KEY>/`, or into the folder
already holding the same artifact, so a canvas several tickets share is saved once and each ticket is
added to it. It writes `source.json` (URL, version, fetched-at, the tickets using it) and a README
with the ticket-to-board table, and refuses, saving nothing, when a board references a file the
snapshot lacks (`missing:`): read that file too. A `remote:` line is a file loaded from the network,
which will not render offline; say so. Then render every board at every breakpoint, under the
browser lock:

```bash
~/.claude/desk/bin/with-lock.sh browser node ~/.claude/desk/bin/desk-design.mjs render <saved folder>
```

It writes `screens/<board>@<width>.png` for each width in §5 Breakpoints and each board's own width,
and lists them in the README, each width labelled `drawn` or `interpolated` (no board was drawn at
it). Exit 4 names a board and the file it could not load, and writes no image: save that file too.
Commit the folder, screens included, on the ticket's branch. `save` writes a `.gitignore` there
listing each binary file it copied (fonts, images and other media, wherever they sit), with an
`untracked:` line apiece, so `git add` leaves them out: some repos' CI refuses binary files outside
their asset folders. Everything else goes in: `canvas.json`, the boards, stylesheets, scripts,
`source.json`, the README, the `.gitignore` and the `screens/` images. Another checkout of the
committed folder lacks those binaries, so `render` and `compare` first copy them back from the
artifact's snapshot under `$DESK_STATE/designs/` when it holds the saved version, and exit 4 naming
them when none does: snapshot the artifact again and save it in that checkout. A binary an earlier
save committed stays tracked until you `git rm --cached` it. Then make the
ticket's Design section carry both the artifact URL and the repo path (the `design:` line it prints),
via `desk-jira edit` under §3 `jira-edit`.

**The groom states the PR's upload count and time.** Once a canvas is saved, either here or already
(`check` prints `ok`, or an `advisory` naming the path), estimate what the PR's images will cost:

```bash
node ~/.claude/desk/bin/desk-design.mjs estimate <saved folder> --key <TICKET>
```

It prints `uploads: <n> (<boards> × <themes>), about <time> at 6 a minute and 300 an hour`. That is
one stitched image per board the ticket names, for each theme in §5 Themes (`desk-env list themes`;
one when the row is unset or `none`). A board drawn as another's dark theme ("Order summary dark")
stitches into that board's dark image, so it counts as that board, and its theme as one of the
themes. A `note:` line means `source.json` does not list the ticket
yet (a canvas saved for another ticket), so every board is counted: say so beside the count. Put
the `uploads:` line, and any `flag:` line, in the ticket's Design section beside the `design:` line,
via `desk-jira edit` under §3 `jira-edit`, and give the user the same lines in the update for the
stage you ran it at (Stage 0's triage for a copy already saved, Stage 1's for one saved there). A `flag:` line
means the uploads take over an hour: say so and suggest splitting the ticket by board, with at most
the number of boards per ticket that the line names. Never split the ticket yourself: that is the
user's call.

An artifact the user does not own reads as a summary, not the files: ask for access or an export
rather than saving that. **When a copy is already saved** (`check` prints `ok`, or an `advisory`
naming the path), still read the artifact's current version (`action:list scope:files`) and run
`node ~/.claude/desk/bin/desk-design.mjs status <saved folder> --version <v>`. Exit 3 means the
artifact has moved on: say so, and re-save as above on the user's confirmation (in a batch the
orchestrator asks and snapshots it).

**Comparing the build with each board (Stages 4–5).** Where §4 Storybook (`desk-env cmds
storybook-cmd`) is set, build it, then shoot each board beside its story, both under the browser lock:

```bash
~/.claude/desk/bin/with-lock.sh browser --cwd <DIR> -- <CMD>      # §4 Storybook, exactly as written
~/.claude/desk/bin/with-lock.sh browser node ~/.claude/desk/bin/desk-design.mjs compare <saved folder> \
  --storybook <DIR>/storybook-static --out <screenshot directory>/captures [--boards '<board>,<board>']
```

`--storybook` is the folder the build wrote (`storybook-static` beside its package unless the command
names another). `compare` serves the saved folder and the build itself,
with nothing fetched from claude.ai, and pairs a board with the story whose id, or title and name,
reads as the board's name, else a story whose title does (`Checkout/OrderSummary` for the board
`Order summary`). For each pair it writes `canvas-<board>-<width>.png` and `built-<board>-<width>.png`
at each §5 Breakpoint (as `render`; 390, 768 and 1440 are among the defaults) and the board's own
width: the canvas table's cells (desk-pr
`references/screenshots.md`), compared by eye, each result `PASS` or `FAIL` with what differs.
`not compared: <board>` is a board no story matches: the PR names it as not compared, with that
reason, and it parks nothing. A `note:` is a file the story could not load, worth a look before
calling the pair a `PASS`. Exit 4 names a board or story that failed, and writes nothing. Remove the
build folder afterwards (`git clean -fdx <DIR>/storybook-static`) so `git status` is clean.
