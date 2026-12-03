// The skill splits whose survival check (split_check.mjs checkSplit) the static stage runs
// (tests/static_checks.mjs, its `split` check): each old SKILL.md, frozen under tests/fixtures/, must
// keep every heading, table row and paragraph in exactly one file of the split. The rest of each split's
// checks stay in its suite, tests/test_<skill>_split.mjs (desk-cleanup and desk-clearance share
// test_cleanup_clearance_split.mjs).
//
// A case is { skill, suite, label, headings, minRows, rewritten, files(core, refs) }: `files` gets the
// core's text and the file names under references/ and returns the files the split's text went into.
// `rewritten` names, by text only it holds, a heading, table row or paragraph a later ticket rewrote
// (`split_check.mjs`'s `rewritten`).
const allRefs = (core, refs) => refs;
// The [step, file] rows of the core's step table (desk-cleanup's and desk-clearance's), and the
// reference files they name, for a skill whose other reference files predate the split.
export const stepTableRows = (core) => [...core.matchAll(/^\| (\d+|—) \| [^|]+ \| `references\/([\w-]+\.md)` \|$/gm)].map((m) => [m[1], m[2]]);
const tableRefs = (core) => stepTableRows(core).map(([, f]) => f);
// desk-setup's reference files that hold no text the split moved. permission-rows.md is the
// interview's row reference, checked by its own suites; mode-costs.md and step-1-cloud-env.md were
// written after the split.
export const SETUP_NOT_MOVED = ['permission-rows.md', 'mode-costs.md', 'step-1-cloud-env.md'];

export const SPLITS = [
  {
    skill: 'desk-cleanup', suite: 'test_cleanup_clearance_split.mjs', label: 'AC2 desk-cleanup', headings: 19, minRows: 15, files: tableRefs,
    rewritten: [
      ['DS-460', 'the path with `/` turned into `-`', 1], // the folder name maps every non-alphanumeric character
      ['DS-875', 'Then **Read the `CONFIG` file**.', 1], // read by section through desk-env show, never whole
    ],
  },
  {
    skill: 'desk-clearance', suite: 'test_cleanup_clearance_split.mjs', label: 'AC2 desk-clearance', headings: 30, minRows: 15, files: tableRefs,
    rewritten: [
      ['DS-875', 'Then **Read the `CONFIG` file**.', 1], // read by section through desk-env show, never whole
      ['DS-915', '*enqueues* — poll `.merged`. Merge stacks bottom-up.', 1], // a stacked merge is one merge lease hold, merge-lease-hold.mjs
    ],
  },
  {
    skill: 'desk-autopilot', suite: 'test_desk_autopilot_split.mjs', label: 'AC4', headings: 46, minRows: 100, files: allRefs,
    rewritten: [
      ['#985', 'never as a numbered list in the report. One question per', 1], // a question in the pass loop goes to needs-you, never a carousel that blocks the loop
      ['#758', 'Run a third `Monitor` on the host figure', 1], // the watch reads the guest's harm signals, not Windows free memory
      ['#758', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB', 1], // the host-free command went with it
      ['#746', 'Read the `CONFIG` file it prints. **`EXISTS=no` means stop**', 1], // read through desk-env show: the rows, not the prose or the §3c ledger
      ['DS-361', 'the handoff briefing in its system prompt in place of the sibling notes', 1], // the briefing moved to the first message
      ['DS-397', '(under `waiting` too when no merge driver is running)', 1], // the pass releases a due hold itself
      ['DS-397', '(no merge grants), you release it:', 1],
      ['DS-385', 'and ask the user to share it with this subscription or give its files', 1], // an export is imported
      ['DS-419', 'naming the first), which `queue.mjs render` shows', 1], // held threads go to a fix worker first
      ['DS-419', 'marks the done row `merged`, so both wake you.', 1], // a done row with an open PR reads PR OPEN
      ['DS-411', 'a person merges: the driver and you never merge them', 1], // a hold's named routine is the driver's
      ['DS-433', 'pinned, the moment it is green (never a PR under a §4 Merge holds glob)', 1], // it also needs a clean review at its head
      ['DS-466', 'reports it as paused, holds every spawn and resume, and', 1], // with more than one login, only its login is benched
      ['DS-109', 'freeing its slot, unless its last marker is', 1], // a worker running its suite under the test lock, or waiting for it, is not stalled
      ['DS-435', 'and a head gets one try at most. After two tries', 1], // a conflict counts only conflict tries
      ['DS-429', 'Only none matched is reported under `WAITING ON YOU`. Only the body\'s', 1], // a crashed upload is tried again
      ['DS-542', 'and pushes it before a pass that spawns;', 1], // a base behind syncs on every pass
      ['DS-542', 'Before a pass that will spawn, and only then, it merges', 1],
      ['DS-542', 'Actions run to finish, or `none`), or', 1], // base contains <branch> is a clears-when form
      ['DS-565', 'needs more agent work) and hands the rest', 1], // under autopilot-judgement yes the decider takes a recommended call
      ['DS-598', 'outside the batch and not done; in the batch but parked', 1], // a blocker triage judged is held or started on
      ['DS-589', 'and the disk on the first', 1], // the local database is a health check
      ['DS-669', 'and each triaged ticket\'s unknowns)', 1], // a held ticket's triage unknowns are asked too
      ['DS-673', '`pass.mjs` serialises it *within* your batch;', 1], // every repo uploads through the machine's one queue
      ['DS-714', '| in the batch, admitted | holds the successor', 1], // a lane or size park holds what it blocks, and keeps its own blockers beside its park
      ['DS-714', 'is **never held and never in `--deps`**', 1],
      ['DS-719', '(recorded; released on its merge) node ~/.claude/desk/bin/queue.mjs admit ABC-125', 1], // backfill-holds is listed among the commands
      ['DS-754', 'A pending check, or a Stage 7 worker it names, makes it wait.', 1], // a head not yet green installs the newest green commit before it
      ['DS-755', 'say what that costs and ask. A released ticket\'s `collides_with` still', 1], // sharing a file holds nothing at admission: the per-file budget decides at spawn
      ['#735', '`supervisor.mjs` runs passes from launchd with no model in the loop', 1], // the supervisor runs from a systemd user timer on Linux too
      ['#735', '- sends one macOS notification, titled with the repo', 1], // notifications go out off macOS too (notify.mjs)
      ['#735', 'macOS the row reads as `session`, since the supervisor needs launchd.', 1],
      ['DS-793', 'never chained. Jira Blocks links win over the kinds', 1], // a chain holds each ticket behind every earlier one it shares a file with
      ['DS-815', 'or a ticket admitted or requeued into this one).', 1], // an idle batch is rechecked on an interval, held outside its batch included
      ['#775', 'a summary defeats the gate while looking like it honoured it', 1], // the exact body is also kept as the park's `approve`
      // the rule as it stands, not against an earlier behaviour
      ...[
        'deltas: where one and a skill disagree, the skill wins.', 'unset or `off`: workers check as before |',
        'and nothing else does. Never treat a triage', 'itself, as it always has.', 'runs on its lane as before.',
        'A clean check is done as today.', 'that owns nothing runs as before.', 'A parked or failed child no longer stops a slice',
        'the pre-push hook are unchanged.', 'red, as it always was.', 'reply in one line at most', 'Workers now run related tests',
        'the D6 baseline', 'a worker parks as before.', 'an alias such as `haiku`', 'start at Stage 0 as before.',
        'A worker quiet for 6+ passes: park it, do not wait',
      ].map((s) => ['DS-458', s, 1]),
      ['#823', 'treat a peer\'s as claimed, and never kill', 1], // a peer's claimed ports are recorded for the pass
      ['#823', 'holds or anything bound.', 1],
      ['#1018', 'A start that fails parks with the CLI\'s error and is never run locally without asking.', 1], // later work on its PR is a local worker's
      ['#755', 'Stagger PR creation and serialise every retrigger.', 1], // every push now takes the preview-build slot
      ['#831', 'flaky checks (`` `<check>: <glob> [<glob>…]` ``) is merged by the driver', 1], // an item may name one test inside a check
      ['DS-912', 'One preview build at a time, where PRs deploy previews (§4 Vercel set).', 1], // each build takes its team's preview-build lease
      ['DS-842', '`usage: no recent data` (no reading, or the newest one\'s window has reset)', 1], // the line names the login, and a blind guard is told
      ['DS-972', 'starts the merge driver for the queue\'s tickets (it reads their holds from the queue)', 1], // one driver runs for all of a repo's batches
      ['DS-972', 'it starts the driver for a handed-over batch and starts it again after a reboot', 1],
      ['DS-890', 'questions <SPINE> <state>/spine-review-<SPINE>.txt --batch <EPIC>`', 1], // the step names the file saved in step 2, so its script stays checked
      ['#1376', 'and on its own (the worker contract says when a worker may use it).', 1], // the question-handling lever pushes more between check-ins
      ['#1420', 'each time you schedule the next pass, record it', 1], // the next pass is scheduled before the pass's output is acted on
      ['DS-1103', 'and no spec under the acceptance directory is still marked expected-fail or skipped)', 1], // a pass also needs the promotion PR's required checks green, its review gates aside while a draft
      ['DS-1216', 'merge driver moves a ticket whose last open PR it merged, under §3', 1], // the pass moves one merged outside the driver
      ['#1938', 'then borrows what is left after each other live batch below its own', 1], // a borrowing batch borrows nothing while another live batch's first claim is open
      ['DS-1164', 'the repo\'s own promotion steps are then the person\'s, since skills never', 1], // the standing promotion item runs a promotion itself
    ],
  },
  {
    skill: 'desk-ci', suite: 'test_desk_ci_split.mjs', label: 'AC2', headings: 10, minRows: 26, files: allRefs,
    rewritten: [
      ['DS-259', '"Can resolve" means any value other than a GitHub-hosted image label', 1], // a repo's declared AWS runner labels resolve to its own cloud runner
      ['DS-261', 'and the protection writes below, each shown first', 1], // `aws-fallback off` is a write too
      ['DS-261', '--- name: desk-ci description: >-', 1], // the frontmatter names aws-fallback in its description and argument-hint
      ['DS-263', 'summed over every attempt. Runs whose jobs were not read are scaled in per stratum', 1], // billed minutes count against the included minutes
      ['DS-263', 'the same rounding with no multiplier and no cap', 1], // self-hosted minutes count to the second
    ],
  },
  {
    skill: 'desk-pr', suite: 'test_desk_pr_split.mjs', label: 'AC2', headings: 23, minRows: 35, files: allRefs,
    rewritten: [
      ['DS-368', 'only when round 3 of the self-review carried P2s', 1], // round 2 carries P2s too
      ['DS-368', 'the P2s a third self-review round carried', 1],
      // each §4 row a worker reads is named with its desk-env call
      ['DS-405', 'below is the key matched by §4 Ticket key pattern', 1],
      ['DS-405', 'DIFF REVIEW — <recorded', 1],
      ['DS-405', '**§4 What review here consistently asks for.**', 1],
      ['DS-405', 'Files that feed a docs generator', 1],
      ['DS-405', '**Self-review has run.**', 1],
      ['DS-405', '**Capturing.** Playwright at the chosen widths', 1],
      ['DS-405', 'letting CI judge the body', 1],
      ['DS-405', "Merging with `--squash` because it's the usual", 1],
      ['DS-460', 'see "Editing the body later" in §4). Keep', 1], // names opening.md, the file holding it
      ['DS-875', 'Read the `CONFIG` file. `EXISTS=no` means stop', 1], // read by section through desk-env show, never whole
      ['DS-611', 'committed here. Say so, push as before, and offer', 1], // the items run under their locks instead
      // the uploader takes only the cells' files, in batches, keeps a tags file and stops on a stall
      ['DS-672', 'It uploads every png/jpg in the directory', 1],
      ['DS-672', 'bad arguments, missing dir or no images, or an unexpected crash', 1],
      ['DS-672', 'uploaded, but no `_drag <file>_` placeholder matched', 1],
      ['DS-672', 'uploaded, but placeholders still left', 1],
      ['DS-672', 'On 3 or 4 fix the body by hand', 1],
      ['DS-672', '| 0 | every placeholder replaced |', 1],
      ['DS-672', '| Re-running the upload after exit 3 or 4 | The assets exist', 1],
      // a saved-canvas PR stitches each board's captures into one image per theme
      ['DS-676', 'so it uploads with the rest', 1],
      ['DS-676', '`built-<board>-<width>.png`, captured as below', 1],
      ['DS-676', '`PASS` with what was compared', 1],
      ['DS-676', 'One collapsed table per board the ticket uses', 1],
      ['DS-676', 'canvas vs build at 6 widths', 1],
      ['DS-676', '_drag canvas-order-summary-', 2],
      // header and separator rows are never counted items, so these two only exempt the rows
      ['DS-676', '| Width | Canvas | Built | Result |', 0],
      ['DS-676', '| --- | --- | --- | --- |', 0],
      ['DS-676', 'Leave a blank line after `<summary>` and before', 1],
      ['DS-676', 'the exception: every breakpoint, collapsed', 1],
      // a criterion typed (ops) or (person) is an unchecked item review leaves for after the merge
      ['DS-1159', 'under "Nothing to look at". A fix for a live production', 1],
    ],
  },
  {
    // The headings counted include the `# §0 this repo` comments of step 1's detection block.
    skill: 'desk-setup', suite: 'test_desk_setup_split.mjs', label: 'AC2', headings: 33, minRows: 40,
    files: (core, refs) => refs.filter((f) => !SETUP_NOT_MOVED.includes(f)),
    rewritten: [
      ['DS-368', 'P2s a third round carried are out of `p2`', 1], // round 2 carries P2s too
      ['DS-457', '**Then §3b** (five rounds)', 1], // every row of the template's §3b table is asked
      ['DS-457', 'runs unchecked, as it does today', 1], // stated as the rule now stands
      ['DS-457', 'backed up first; today the unpinned', 1],
      ['DS-511', 'Say that autopilot and clearance will never merge a PR', 1], // a hold's routine lets autopilot merge it
      ['DS-660', 'Any size they want different is a hand edit to that file afterwards', 1], // a size set by hand is an override now
      ['DS-660', 'says what changed since it was written. Nothing changed: say so and move on.', 1], // and lists the overrides apart
      ['#741', "the author this repo's commits use", 1], // the user's own commits across branches, GitHub's merges left out
      ['#827', 'and **§3 / §3b as the first option of each question**', 1], // a start from another repo is one table to confirm
      ['#827', 'Offer it as the starting point; ask the row.', 1],
      ['#827', 'Four per round, as many rounds as it takes. |', 1],
      ['#827', '**Before the autopilot round, say this plainly:**', 1],
      ['DS-890', 'git commit -m "<§5 PR title format>: add the desk', 2], // config's row is §5 PR title
      ['DS-890', '`vercel switch <§4 Vercel team>`', 1], // the team is §4 Vercel's first item
      ['handoff-1m-45', '- **Handoff at context % on a 1M window.** Propose `20`', 1], // proposes 45 on a 1M window too
      ['DS-1135', '**Then run `desk-env drift` and show its report', 1], // drift --rows, and its GRANT lines
      ['DS-1135', '`STALLS` or `DONTASK` line is offered as a change', 1], // a GRANT line is offered too
    ],
  },
];
