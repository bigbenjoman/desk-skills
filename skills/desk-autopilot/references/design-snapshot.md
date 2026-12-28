# desk-autopilot: a design in Claude Design

Part of desk-autopilot, read at Stage 1 when `desk-design.mjs check` finds a ticket that links a
Claude Design artifact. It binds exactly as the core `SKILL.md` does. Where it says "above" or
"below" of something this file does not hold, or cites a section in *italics* it does not hold, that
is in the core or in the file the core's reference table names.

### A design in Claude Design

Workers have no Artifact tool, so a ticket whose design is a Claude Design artifact gets a
snapshot **at Stage 1, before its triage**, taken by you. Find them with
`node ~/.claude/desk/bin/desk-design.mjs check <KEY>` per ticket (a `blocking` line: no copy is published
on a design ref or tracked on the base yet). List the artifact's files (`Artifact action:list scope:files`), then read
`project/canvas.json`, every `project/*.dc.html`, and the `support.js`, stylesheets and fonts they <!-- prose-ok: a design artifact's file, not desk's -->
load, with `paths` and `out_dir: <state>/designs/<TICKET>/` (they land under
`<state>/designs/<TICKET>/project/`; triage and workers can read `<state>`, and a named batch's
workers the repo's own `designs/`, read only). Read too what the
published files leave out: each `/_blob/<id>` asset a board names, in its attributes, script or a stylesheet asset it loads, one
`read` with `path: "/_blob/<id>"` apiece (a `paths` read refuses asset ids), and
`artifact-type/dc-runtime.js` when a board loads a `support.js` the artifact does not publish <!-- prose-ok: a design artifact's files, not desk's -->
(desk-ticket `design-canvas.md` has why). The saves need no
approval: `/desk-setup` grants this session the state folder (`orchestrator-tools`), so a prompt per
file means the repo was set up before that, and re-running `/desk-setup` fixes it. Then record where it
came from, naming **every** ticket in the batch that uses this canvas, so the workers who save it
write identical files:

```bash
node ~/.claude/desk/bin/desk-design.mjs write <state>/designs/<TICKET> --url <artifact URL> \
  --version <its version> --epic <EPIC, or the first ticket> --key <KEY> [--boards '<a>,<b>'] --key <KEY2> …
```

`--boards` takes board titles, commas and all, or file names (`Main.dc.html`); a name matching no
board exits 2, writing nothing, and lists the canvas's boards.

The design reaches its ref, `refs/desk/designs/<EPIC or KEY>` on origin, once per artifact, and is
never committed to a branch. Each worker's worktree unpacks it into `<§2 Design canvases
directory>/<EPIC or KEY>/`, which git ignores, and renders each board at its drawn width before the
worker starts (`desk-design.mjs prepare`). A design not yet published is saved and published from its
snapshot (desk-ticket `design-canvas.md`, "A Claude Design canvas is saved and published to its
design ref"). `canvas.json` names each board and its width; each board holds
the exact copy, colours and sizes. For a ticket whose canvas is already saved (`check` prints `ok`
or an `advisory`), read the artifact's current version (`Artifact action:list`) and run
`desk-design.mjs status <URL> --version <v>`, after `desk-design.mjs fetch <FOLDER>` where this
checkout has no copy yet (`status` reads only the folder on disk). Exit 3 means it has moved on: re-saving is a Stage 3
question, and on a yes you snapshot it as above.
**A claude.ai artifact a ticket links outside its Design section** (a spec or notes page) is found
by the same `check` and snapshotted the same way, as a page. One made outside the user's
organisation asks, on its first read, whether Claude may read it for the rest of this conversation:
read every such artifact the batch links here, in one go, so the user answers while they are here.
Workers then read each copy (`desk-design.mjs copies <KEY>`), never the link.
An artifact that still returns a summary, not the files, or one that will not
read, is asked at Stage 1, before any ticket is spawned, never left for Stage 3: name the artifact
and ask the user for its HTML export by path (Recommended), or to share it with this subscription.
`desk-design.mjs import <path> --url <URL> --epic <EPIC, or the first ticket> --key <KEY> …` takes
the export as a single-page snapshot, its sha256 and modified time recorded as the version, and
refuses (exit 4) one that loads any file from elsewhere. A worker never builds from a summary or a
guess.

**The snapshot reaches its design ref at admission.** `/desk-admit` publishes it
(`desk-design.mjs publish`, its step 1a), so origin holds the design's source even if the ticket that
would have used it is dropped. There is no branch and no PR. In a public repo it stays on this
machine, in `<state>/designs/`, and workers read it from there.

**A single-page artifact** (no `project/canvas.json`, no boards) is snapshotted the same way: its
page (`project/index.html` or whatever HTML it publishes) and every file and `/_blob/<id>` asset the
page loads. `desk-design.mjs save` copies a page with no canvas.json, and `render` shoots it at the
`--widths` given, else at 1280.

**A Slides deck** (`project/deck.json`, with each slide its `order` lists at
`project/slides/<id>.html`) is snapshotted the same way: `deck.json`, every slide, and each
`/_blob/<id>` image the slides name. `save` copies them and writes an `index.html` beside them that
shows every slide in order offline; `render` does not draw a deck. `write` and `save` record the
kind (`canvas`, `deck` or `page`) in `source.json`. A link published to a design ref does not block, whatever
its kind; for one only snapshotted, `check` reads the kind from the snapshot: a page is advisory,
never blocking, and a link with neither a saved copy nor a snapshot is blocking, its kind unknown.

**Every way into a batch takes the snapshot first.** `/desk-admit` snapshots in its own session
before it admits (its step 0), from the same list as above. Where no session can (standing intake, a
feature batch started headless, a ticket plan-batch seeds with no snapshot), the ticket is parked on
`design not snapshotted: <URL>` rather than admitted runnable, and plan-batch lists it under
`PARKED ON DESIGN`. `/desk-needs-you` lists every ticket of the repo parked so as one item, naming
each artifact and the tickets it holds, so one session reads them all (`/desk-admit` for those tickets). A snapshot in the repo's own state
folder is found from a feature batch's too.
