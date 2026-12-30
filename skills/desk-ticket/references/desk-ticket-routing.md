# Lane routing

Pick a lane at Stage 0, **commit it at the end of Stage 2**. The lane sets how much machinery
the ticket gets and how much autonomy you have.

## Why the lane is provisional until Stage 2

Lane A requires "cause is obvious"; lane B is "cause unknown". That distinction is not knowable
before reading the code, so a Stage-0 choice is a guess. The mis-routing is asymmetric:

- **A when it was really B** is the expensive direction. Lane A proceeds without asking, so a
  symptom patch lands *plus a guarding spec that codifies the wrong behaviour*, and it is only
  caught when the human tests it, if then.
- **B when it was really A** costs ten minutes of unnecessary care.

So default toward the cheaper lane for *cost*, and toward the more careful lane for *certainty*.
When Stage 2 contradicts the Stage-0 guess, say so and re-state the lane before continuing.

## The lanes

| Lane | Predicate — all must hold | Path | Subagents |
|---|---|---|---|
| **A** | the change is mechanical once the cause is known · no product or design decision · repro reproduced or the change is cosmetic | direct minimal change | 0 |
| **B** | the ticket is a bug (Jira type Bug, or with no tracker the type Stage 0 settled) · repro confirmed · cause not identified after reading the code | `superpowers:systematic-debugging`, then `superpowers:test-driven-development` | 0–1 |
| **C** | a person must agree something before code exists: a feature sized L or XL, or with no size one whose remaining work, judged from the code, reads as L (spans layers, or needs a decision first) or XL (not one thing - split it) · or the bug is intermittent · or the ticket's stated behaviour looks wrong rather than the code | **agree first**: a plan or the evidence at the end of Stage 2, then wait (below) | the area experts' design consults |
| **D** | the deliverable is a screen, section or component built from a design (a Figma frame, a Claude Design artifact, or similar) | the project's design-build agent builds it, following whatever design-to-code skill the repo provides; Stages 4–9 stay here (below) | 1 |
| **E** | data, catalog or staging-DB work · little or no application code · deliverable may be a one-off script rather than a PR | staging-write runbook (`desk-dev`, §3 `staging-write`) | 1 reviewer |

Ties break toward the cheaper lane, then state the doubt.

**Not lane C on their own.** Each of these has been read as lane C and parked work a worker could do:

- **Spanning more than one app or package of a monorepo**, at size M or smaller. With no size,
  spanning packages alone is not spanning layers. The L to expect is UI, API and schema, and a slice
  through UI and API with its decision clear is M: lane A or B, with the packages named in the lane
  reason.
- **Blockers that have not merged.** They hold the ticket until they merge (in a batch, plan-batch
  holds it behind a linked blocker it runs, and asks about one it does not); they do not make it L or XL and do not change its lane.
- **A step only the user can take** (the list below). It becomes its own blocker ticket, and the rest
  of the ticket keeps the lane it would otherwise get.

### Steps only the user can take

A ticket that needs one of these names it as a separate step for the user, with a proposed blocker
ticket for it, rather than parking the whole ticket:

- applying a migration to production
- a `cdk deploy`, or any other deploy to a live environment
- creating an IAM role, or registering a third-party app (an OAuth client, a webhook, an API key)
- a sign-off: legal, compliance, or the product owner's
- a credential only the user holds

**A design on its own is not lane D** (a Figma frame or a Claude Design artifact). In a repo whose UI tickets routinely link one, most
tickets carry a frame. A change to an existing screen that happens to carry a frame is lane A: load
the repo's design-to-code skill (if it has one) for the token mapping and build it here. D is for
when the design is the specification for something new.

**Legal or compliance content is none of these.** It goes findings-first (gate 8): a ticket comment
with the recommended change (with no tracker, findings to the user), and a follow-up that waits for
team sign-off.

## Demotion triggers — re-state the lane and re-gate

Leaving lane A silently is the failure this exists to prevent. Any one of these means stop,
say which trigger fired, give the new lane and its cost, and wait:

- the first minimal change does not make the repro go away
- the change stops being mechanical: you are learning something new about the cause with each
  edit, rather than applying a cause you already understood. A wide diff is not itself a trigger:
  fifteen files each getting the same known one-line change is still lane A; three files that keep
  surprising you is not
- a product, design, or catalog question surfaces
- the ticket's own description is contradicted by the code
- the fix depends on the shape of an external API's payload: a webhook body, a third-party
  response. A guessed contract is how one fix turns into five, so the fix carries three
  obligations: parse the response with a runtime schema validator (the one the repo already uses);
  build the spec fixture from a recorded real payload and name its source in the PR's Testing; and
  verify a runtime or hydration fix on a preview before merge (with no preview deployments, on
  §4 Staging, `desk-env list staging`, or say which verification could not run)

## Cost is stated, not silent

Before starting lanes C or D, say the lane, the specific signal that chose it, and the subagent
count, then wait for agreement. Lanes A, B and E proceed without asking, and so does lane D on an
autopilot worker, whose canvas is saved (Lane D below). How many subagents may run
without asking at all is config §3b "Subagents that may run without asking" (`desk-env get subagents-without-asking`).

Cost is the whole reason lanes exist. "Delete an empty video placeholder" is one line; routed to C
it would stop for a plan nobody needs. Escalation needs a named signal, never a
feeling that the ticket seems important.

## Lane C — agree before building

C is the work where building the wrong thing is the expensive outcome, so Stage 2 ends in something
the user can say yes to, not in code:

- **A feature sized L or XL:** a plan naming
  the files each part touches, the order, and where it splits into independently mergeable stages,
  each its own PR. Get each area's design from its expert (`stage-3-implement.md`, Stage 3) and put it in the
  plan. Look for prior art first: an existing pattern on `origin/<default>` usually shrinks the work
  to lane A.
- **An intermittent bug:** `superpowers:systematic-debugging` until the cause is evidenced, then the
  evidence and the proposed fix.
- **The ticket's behaviour looks wrong rather than the code:** that is a product question. Post the
  finding to the ticket through `desk-jira` (Tracker `none`: put it to the user) and wait for the
  product owner (config §4 People).

Write the resume file, then stop and wait. Once agreed, build in this session one stage at a time,
each through Stages 3–9 as its own PR.

**An autopilot worker whose briefing says its lane C ticket is approved has that agreement already**
(`/desk-admit`'s `--approved-lane-c`): it does not stop here. It reproduces the bug, finds the cause,
then fixes it, and parks only on a choice between fixes or evidence it cannot get.

## Lane D — design build

When a design is the specification:

1. At Stage 3, dispatch the project's design-build agent (a subagent in `.claude/agents/` whose
   description covers building from a design) with the design URL or node, the ticket, the files in
   scope from Stage 2, and an instruction to follow the repo's design-to-code skill: its tokens and
   components, its copy keys, any story or preview it keeps, and the screenshot diff against the
   frame. The brief also names `ux-designer`, `ui-designer` and `ux-copywriter` and §5 Design system,
   for the states, token mapping and wording the design leaves open (`stage-3-implement.md`, Stage 3). It commits
   nothing; ask for the changed files and the diff result. **A repo with no such agent** builds it
   here in this session, following the same skills and the same frame diff; D still stops for
   agreement first. **An autopilot worker does not stop**: `plan-batch` gives it a lane D ticket
   only when every Claude Design canvas the ticket links is published on a design ref, tracked on its
   base or snapshotted (step 5), so it builds from the saved boards and the agreement moves to the PR
   review, where the canvas table shows each board the ticket names beside the build at that board's
   width, with every difference the worker accepted listed (worker contract, Stage 3 file). A design
   only in Figma, or a canvas with no copy anywhere, still parks at triage, naming which.
2. Read what it changed before Stage 4, as you would a colleague's diff. Stages 4–9 run here.
3. Placeholder copy in the design does not block the build (working-style reference).
4. Reading the frame needs §3 `read-figma` (or the equivalent read for the design tool); without it,
   ask the user for the frame's content rather than guessing it.
5. **A Claude Design artifact** is read from its saved copy, `<§2 Design canvases
   directory>/<EPIC or KEY>/`, which git ignores, unpacked from its design ref
   `refs/desk/designs/<EPIC or KEY>` (`design-canvas.md`, "A Claude Design canvas is saved and
   published to its design ref"). The Artifact tool fills it (`action:list scope:files`, then the
   files under `project/`) and, in an autopilot batch, the worker's worktree is given it before the
   worker starts, or the worker saves it from the orchestrator's snapshot in
   `$DESK_STATE/designs/<TICKET>/`. `canvas.json` names each board and its width; each
   `project/*.dc.html` board states the exact copy, colours and sizes. An artifact the user does not
   own reads as a summary, not the files: ask for access or an export rather than building from it.
   Verify against it at **every board's drawn width and every width the ticket's Design section
   names**: capture the build at each, put it beside the board's `screens/<board>@<width>.png`
   (`desk-design render` draws each board at its drawn width; another width only with `--widths`,
   for the named ones, labelled `not drawn by the designer`; with §4
   Storybook (`desk-env cmds storybook-cmd`) set, `desk-design compare` shoots each board beside its story, `design-canvas.md`), and check
   every string, colour and size the board states (or its copy key). A width with no image, or a
   pair not actually compared, is `UNVERIFIABLE`, never `PASS`. The results fill desk-pr's canvas
   table. Figma frames keep the procedure above.

The build goes to that agent rather than being written here because a design node carries its own
specification, so little of the context a handoff usually loses is at risk.
