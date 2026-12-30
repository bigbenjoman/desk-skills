// The skill splits whose survival check (split_check.mjs checkSplit) the static stage runs
// (tests/static_checks.mjs, its `split` check): each old SKILL.md, frozen under tests/fixtures/, must
// keep every heading, table row and paragraph in exactly one file of the split. The rest of each split's
// checks stay in its suite, tests/test_<skill>_split.mjs (desk-cleanup and desk-clearance share
// test_cleanup_clearance_split.mjs).
//
// A case is { skill, suite, label, headings, minRows, rewritten, files(core, refs), depth?, shared?,
// fixture? }: `files` gets the core's text and the file names under references/ and returns the files
// the split's text went into, besides SKILL.md. A case with a `fixture` (its old file under
// tests/fixtures/, else <skill>-before-split.md) split a reference file, so SKILL.md is not one of them. `rewritten` names, by text only it holds, a heading, table row or paragraph a later
// ticket rewrote (`split_check.mjs`'s `rewritten`); `depth` and `shared` are checkSplit's.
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
      ['DS-1294', 'Only two steps change anything on disk: the sweep (the tracker) and worktrees.', 1], // finished design refs on origin are a third (3b)
      ['DS-1294', 'CLEANUP PLAN — awaiting approval', 1], // the plan gained a design refs row
      ['PR-2857', 'removal always shows the list first, even at `yes`', 1], // worktree-remove yes removes SAFE rows once the agent's checks pass
      ['PR-2857', 'One table, everything proposed, then wait:', 1], // SAFE rows removed at yes stay in the table, marked [removed]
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
    // 46 headings to ###, and one ####.
    skill: 'desk-autopilot', suite: 'test_desk_autopilot_split.mjs', label: 'AC4', headings: 47, depth: 4, minRows: 100, files: allRefs,
    rewritten: [
      ['DS-1158', 'merges each green PR without asking, under the same holds', 1], // the batch's approval is one tap pinned to the heads and target shown
      ['#985', 'never as a numbered list in the report. One question per', 1], // a question in the pass loop goes to needs-you, never a carousel that blocks the loop
      ['#758', 'Run a third `Monitor` on the host figure', 1], // the watch reads the guest's harm signals, not Windows free memory
      ['#758', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB', 1], // the host-free command went with it
      ['#746', 'Read the `CONFIG` file it prints. **`EXISTS=no` means stop**', 1], // read through desk-env show: the rows, not the prose or the §3c ledger
      ['DS-361', 'the handoff briefing in its system prompt in place of the sibling notes', 1], // the briefing moved to the first message
      ['DS-397', '(under `waiting` too when no merge driver is running)', 1], // the pass releases a due hold itself
      ['DS-397', '(no merge grants), you release it:', 1],
      ['DS-1719', 'driver where §3 `autopilot-merge` and `pr-merge-green` are `yes` or the batch approved merging at', 1], // a spine the person merged by hand releases what it holds
      ['DS-385', 'and ask the user to share it with this subscription or give its files', 1], // an export is imported
      ['DS-419', 'naming the first), which `queue.mjs render` shows', 1], // held threads go to a fix worker first
      ['DS-419', 'marks the done row `merged`, so both wake you.', 1], // a done row with an open PR reads PR OPEN
      ['DS-411', 'a person merges: the driver and you never merge them', 1], // a hold's named routine is the driver's
      ['DS-433', 'pinned, the moment it is green (never a PR under a §4 Merge holds glob)', 1], // it also needs a clean review at its head
      ['DS-466', 'reports it as paused, holds every spawn and resume, and', 1], // with more than one login, only its login is benched
      ['DS-1864', '`$DESK_STATE/workers/<TICKET>.triage.settings.json`, read-only)', 1], // triage runs on Codex, with no settings file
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
      ['DS-1110', 'whatever the question names. A question in the register', 1], // a put-off belongs to one ticket, cause and subject, and lasts until a deadline
      ['DS-1110', 'none is `{}`, which matches on the question\'s text alone)', 1], // it matches on the ticket too
      ['DS-1110', 'not-now.mjs check "<question>" --inputs', 1], // check and clear take the ticket
      ['DS-1110', 'it never expires by age.', 1], // a put-off lapses at its deadline, and an old register is migrated
      ['DS-1164', 'the repo\'s own promotion steps are then the person\'s, since skills never', 1], // the standing promotion item runs a promotion itself
      ['DS-1157', 'the previous pass\'s `push` did not already list', 2], // a pass's push is checked against the remembered keys, and `push_keep` keeps a held PR's key
      ['DS-1157', '*The weekly maintenance window*). Empty otherwise', 1], // a held PR green at its recorded head is pushed
      // a saved design is published to its design ref and unpacked into each worktree, never committed
      ['DS-1292', '(a `blocking` line: no copy is saved in the repo yet)', 1],
      ['DS-1292', 'ticket\'s branch, once per artifact.', 1],
      ['DS-1292', 'only when its canvas is not saved on the base or snapshotted)', 1],
      ['DS-1292', 'or D without its canvas saved on the base, is worked', 1],
      ['DS-1292', 'A lane D ticket whose canvas is saved under §2 Design canvases directory on the base', 1],
      ['DS-1250', 'merged or closed; every 60s, or --interval <s>', 1], // pr-watch waits on the GitHub mirror with mirror reads on
      ['DS-1250', 'exits non-zero. Like the queue\'s watch, each is one plain', 1], // it polls only while the mirror is down
      ['DS-1856', 'no `--model` is passed and every worker runs on the session default', 1], // every worker's model is named, and a capped one falls through to the next
      ['DS-1679', 'capped at §3b\'s test cap), each under its lock. Its result', 1], // the base's lint is Related lint where it can be, and waits for memory
      // a PR put to the person comes with the merge command that refuses until Codex has read its head
      ['DS-2107', 'everything its batch merged into <base>. Merging it is the person\'s call."`', 1],
      ['DS-2107', '(the pass lists it as `READY TO MERGE`): the cost of holding PRs open', 1],
      ['DS-2107', 'PR link and its head SHA, and it stays there until', 1],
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
      // auto-merge is armed only through gate.mjs may-arm, never while a §4 Merge extra check is named
      ['DS-1307', "**Arm auto-merge only when GitHub's gate and ours coincide**", 1],
      // a saved canvas is rendered once per board at its drawn width; other widths only when the ticket names them
      ['DS-1301', '**Keep the table small.** Match the pairs to the change', 1],
      ['DS-1301', '### A ticket with a saved canvas: every breakpoint, canvas beside build', 1],
      ['DS-1301', "- **Rows**: one per width in §5 Breakpoints (`desk-env list breakpoints`; unset is desk-design's default", 1],
      // a saved design is published to its design ref, and a reviewer fetches it from there
      ['DS-1292', 'When the ticket builds from a Claude Design canvas saved in the repo', 1],
      // a later body edit goes through pr-body.mjs swap and write, which need no shell redirection
      ['DS-1548', 'Once the PR is open, the body on GitHub is no longer only yours', 1],
      ['DS-1548', 'Fetch the live body immediately before you edit', 1],
      ['DS-1548', "**Change only desk's section**", 1],
      ['DS-1548', 'edit the live body in place, changing only the lines', 1],
      ['DS-1548', 'A marker missing its partner, or either one appearing twice', 1],
      ['DS-1548', '**Run the PR-description checks** on the file (above)', 1],
      ['DS-1548', 'Fetch the live body once more, just before writing', 1],
      ['DS-1548', '**Write it back** with `gh pr edit', 1],
      ['DS-1548', '| `gh pr edit --body-file` from your local draft | It wipes', 1],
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
      ['DS-1293', 'It is relative to the repo root and committed, so', 1], // canvases live on refs/desk/designs, the directory git-ignored
    ],
  },
  {
    skill: 'desk-jira', suite: 'test_desk_jira_split.mjs', label: 'AC2', headings: 12, minRows: 41, files: allRefs,
    rewritten: [
      ['DS-460', 'your copy predates 2.0: re-run `install.sh`', 1], // every installed copy is past 2.0
      ['DS-824', 'park: no acceptance criteria; an open decision', 1], // preformatted criteria and a Figma URL anywhere count
      ['DS-875', 'Read the `CONFIG` file. `EXISTS=no` means stop', 1], // read by section through desk-env show, never whole
    ],
  },
  {
    // The old file's bare "Then:" is in the core, and also ends a Phase 7 paragraph.
    skill: 'desk-review', suite: 'test_desk_review_split.mjs', label: 'AC2', headings: 22, minRows: 51, shared: ['Then:'],
    files: (core, refs) => refs.filter((f) => /^phase-.*\.md$/.test(f)),
    rewritten: [
      ['DS-176', 'desk-review-codex-brief.txt', 3], // the codex brief's path is per run
      ['DS-176', 'desk-review-results.json', 3], // and so is the results file's
      ...[ // the fix range, and carrying P2s, start at round 2
        'from round 3, the SHA the previous round reviewed',
        '**From round 3, the fix range instead**',
        '### Round 3 and above: the fix range',
        'By round 3 the branch has been read whole twice',
        'never origin/<base>...HEAD from round 3',
        'verdict.mjs refuses a round-3 results file',
        '**From round 3 a P2 can be carried**',
        'and from round 3 a fourth, the carried line',
        '`carried: true` for a P2 carried from round 3',
        '`since`: from round 3 only',
        'lines (four from round 3)',
        'From round 3 a fourth line follows the heading',
        'except P2s carried from round 3',
      ].map((s) => ['DS-368', s, 1]),
      ['DS-369', 'first three lines are computed', 1], // the method line follows the heading
      ['DS-513', 'code_claim: yes | no', 1], // a gap says whether code or only the person can settle it
      ['DS-513', 'REQUIREMENT GAPS (2, 1 unverified)', 1], // and the report shows one the person settles
      // each §3b and §4 row a worker reads is named with its desk-env call
      ...[
        'Read the `CONFIG` file. `EXISTS=no` means stop', '§4 Tracker, Ticket key pattern, Other work id patterns',
        "Every other missing row follows the config's rule 7", '§4 Project subagents sync is set, run it once', 'or §4 Merge holds |',
        'told to invoke the skill §4 Review domain experts names', '§3b Subagents that may run without asking still applies',
        'Match §4 Ticket key pattern against', '| §4 Other work id patterns |', 'If one of §4 Required checks reads this verdict',
      ].map((s) => ['DS-405', s, 1]),
      ['DS-398', 'It exits 3: there is none', 1], // desk-env model prints `none` and exits 0
      ['DS-427', '```bash codex exec --sandbox read-only ', 3], // each codex command skips the trusted-directory check
      ['DS-456', 'Use when reviewing a branch, a PR or the open PR queue in this repo before a human', 1], // the description says when, not how
      ['DS-456', 'Fix it with `! codex login`, or say', 1], // the preflight question leads with its recommended option
      ['DS-584', 'She reads the ticket and the diff, not their output.', 1], // and the calls already taken on it
      ['DS-834', 'with two exceptions**, both for claims', 1], // a finder also traces a server-set value
      ['DS-833', 'different counts (above). `--paginate` is not optional', 1], // the landed check allows the accepted re-verdict
      ['DS-845', '"refuted_by": "codex", "deferred": false } ] }', 1], // the results example shows both refuter vendors
      // trimmed so the core holds the generated refuted_by region under its cap
      ...['and never one remembered from an earlier run', 'is the expected result for most changes and is not a failure',
        'goes in place of `~/.agents/skills` where it is set'].map((s) => ['DS-886', s, 1]),
      ['DS-888', '`git status --porcelain` must print nothing. The finders', 1], // Phase 0 runs desk-env tree-status
      // the lever-off refutation runs through codex-exec.mjs review, which takes `--cd` after `review` and no other codex flag
      ['DS-857', 'after `--sandbox read-only`, so codex reads the PR', 1],
      ['DS-857', '**No `-c`, `--config`, `-m` or `-p`.**', 1],
      // a desk script is reached through <desk bin>: CLAUDE_PLUGIN_ROOT's, else ~/.claude's (tests/test_plugin_root_paths.mjs)
      ['issue-1559', 'node ~/.claude/desk/bin/review-post.mjs <n>', 1],
      // trimmed so the core holds the plugin root line under its cap (references/plugin.md has the rest)
      ['issue-1561', 'heading from the results file, tested by', 1],
      // a seat the rereview-seats lever drops but samples in shadow is recorded `shadow`
      ['DS-1438', 'each `ran` or `died` (Phase 3).', 1],
      // the lever-off probe is codex-exec.mjs review, the finder's and refuter's own call, and it may exit 78
      ['DS-1935', '- The probe, as **one `codex`-prefixed command**', 1],
      ['DS-1935', 'Exit 0 with `CODEX_OK` is usable.', 1],
    ],
  },
  {
    skill: 'desk-ticket', suite: 'test_desk_ticket_split.mjs', label: 'AC3', headings: 15, minRows: 41,
    files: (core, refs) => [...refs.filter((f) => /^stage-.*\.md$/.test(f)), 'design-canvas.md'],
    rewritten: [
      ['#746', 'Read the `CONFIG` file it prints, before anything else.', 1], // read through desk-env show: the rows, not the prose or the §3c ledger
      ['#748', "when the ticket's Design section says anything other than `No UI`", 1], // the planned change decides; the section is a hint
      // round 2 reads the fix range and carries P2s, so the round-3 wording of these was rewritten
      ['DS-368', 'The third round reads only the fix range, the commits since round 2', 1],
      ['DS-368', '"Round 3 found only P2s, so I\'ll ask whether to fix them"', 1],
      ['DS-368', 'The branch has been read whole twice by round 3', 1],
      ['DS-368', '**A P0 or P1 still open**', 1],
      ['DS-368', '**Only P2s**: mark each', 1],
      ['DS-368', 'the P2s round 3 carried to the PR body', 1],
      ['DS-368', 'A round 3 that reads `origin/<default>...HEAD`', 1],
      ['DS-368', 'or a P2 before round 3', 1],
      // each §3b and §4 row a worker reads is named with its desk-env call
      ...[
        'e.g. "§4 Typecheck"', 'a key matching §4 Ticket key pattern (Tracker', 'an id matching §4 Other work id patterns (any tracker)',
        'A new worktree then runs §4 Project subagents sync', 'Transition to §4 In-progress state (Jira only)', '| 4 | Verify |', '| 4b | Self-review |',
        'Transition to §4 Review state (skip if it is `none`) by reading', 'linked into a worktree by §4 Project subagents sync', '(the cap is config §3b',
        'Memory ceiling for parallel work', '§4 E2E tests and §4 Local database', 'house bar (§4 What review here consistently asks for) in',
        'verdict off §4 Clean review verdict', '§4 Repo merge settings allow auto-merge, right after', 'A PR that touches a glob in §4 Merge',
        'move the ticket to §4 Done state via', "**Green is the config's one definition**", 'Where §4 Vercel is set and', '§4 Env files from the main checkout',
        'Env files go in before §4 Install', 'any way other than the §4 Done state', '**Any shared-state mutation stops first**', 'new ticket in <§4 Jira project>',
        'without having run §4 Project subagents sync: they are all', 'while the ticket sits in §4 Review state', 'is the ticket still in §4 In-progress state',
        'Assuming the §3b dev-server port is yours',
      ].map((s) => ['DS-405', s, 1]),
      ['DS-427', '```bash codex exec --sandbox read-only ', 1], // the probe skips the trusted-directory check
      ['DS-912', 'the Testing-bullet standard and the before/after image table. Ends with', 1], // desk-pr also owns the preview-build lease
      ['DS-888', '`git status --porcelain` after every round; a dirty tree is an aborted round', 1], // the round-end check runs desk-env tree-status
      ['DS-875', 'Where the review refutes its findings with `codex` (a cross-vendor pass), whether codex answers is', 1], // names the row's desk-env read
      // a session is named for its role, <repo>-ticket-<TICKET>, not <TICKET>-<type>
      ...['Sessions want naming for the ticket', '<TICKET>-<type> ABC-448-bug', '`<type>` is the literal Jira issue type', '`/rename ABC-612-bug`',
        "If the ticket type isn't obvious yet"].map((s) => ['#1308', s, 1]),
      ['#1771', '| 0 | Triage | Read the ticket fully', 1], // Stage 0 checks for existing coverage before the lane
      ['DS-1307', '```bash gh pr ready <n> && gh pr merge <n> --auto', 1], // armed only through gate.mjs may-arm
      // render draws each board once at its drawn width; other widths only when the ticket names them
      ['DS-1301', "In a batch the orchestrator's snapshot already records the URL and version", 1],
      ['DS-1301', '```bash ~/.claude/desk/bin/with-lock.sh browser node ~/.claude/desk/bin/desk-design.mjs render <saved folder> ```', 1],
      ['DS-1301', 'It writes `screens/<board>@<width>.png` for each width in §5 Breakpoints', 1],
      // a saved design is published to its design ref, never committed on the ticket's branch
      ['DS-1292', '**A Claude Design canvas is saved into the repo (Stages 0–1).**', 1],
      ['DS-1292', 'Then, on the branch after Stage 1:', 1],
      ['DS-1756', 'comments and search for it before posting', 1], // other desk comments carry the marker too, so the check matches the PR link
    ],
  },
  {
    // desk-autopilot's worker contract, split into a core and a file per stage. It had no tables.
    skill: 'desk-autopilot', fixture: 'worker-contract-before-split.md', suite: 'test_worker_contract.mjs', label: 'AC4 worker contract', headings: 14, minRows: 0,
    files: (core, refs) => ['autopilot-worker-contract.md', ...refs.filter((f) => /^worker-contract-stage-.*\.md$/.test(f)), 'worker-contract-task.md'],
    rewritten: [
      ['DS-368', 'P0, P1 or P2 on rounds 1 and 2', 1], // round 2 reads the fix range and carries P2s
      ['DS-368', 'round 3 reads **only the fix range**', 1],
      ['DS-368', '**Round 3, only P2s**', 1],
      ['DS-368', 'it exists only from round 3', 1],
      // each §3b and §4 row a worker reads is named with its desk-env call
      ...[
        'a tracker key (§4 Ticket key pattern)', 'The config file itself is readable', 'with §4 Command prefix in front unless', '§4 Priorities only you set.**',
        'With §4 Tracker `none` there are none', '§4 Review state (skip if it is `none`) works', 'with no preview deployments, §4 Staging)',
        'The cap is config §3b', 'Spawn gate (available memory)"; by default', 'where §4 Pre-push checks is set', 'runs §4 Related tests through',
        'in place of §4 Typecheck and Lint', '§4 Required checks (and Advisory checks) for what CI', '**Structural tests a new or changed entry point trips.**',
        '**Your database variables.**', 'Run §4 Local review command on your branch', 'runs §4 Project subagents sync and hard-fails',
        'reading as §4 Clean review verdict', '§4 Local database says how', 'it opens the PR and leaves the ticket', '§4 Codegen (e.g.',
        '**The package manager**: only', 'for a service §4 Local services names', 'a review from §4 Local review command, carrying',
      ].map((s) => ['DS-405', s, 1]),
      ['DS-398', 'takes the read subcommands only', 1], // `git -C <worktree>` takes the local writes too
      ['DS-398', '`ps`, `pgrep`. **Not** `sed`', 1], // echo, printf and true join the reading tools
      ['DS-427', '```bash codex exec --sandbox read-only ', 1], // the probe skips the trusted-directory check
      ['DS-458', 'wording calls park as before.', 1], // the rule as it stands, not against an earlier behaviour
      ['DS-458', 'Nobody is reading live, so drop the running commentary.', 1], // print a stage line, suppress nothing
      ['DS-511', 'check headroom, keep the cap, proceed', 1], // a refused with-lock.sh drops to the lower cap
      ['AA-184', '**Screenshot capture**, only where §3', 1], // the route covers any screenshot or image script
      ['DS-576', '```bash gh pr review <n> --repo <repo> --comment --body-file <report> ```', 1], // review-post.mjs posts it
      ['DS-576', '**Use the plain form above: never a `GH_TOKEN=… gh pr review …` prefix.**', 1], // as §4 Review account
      ['DS-564', '**A fix that grows parks**', 1], // under autopilot-judgement it is a scope call taken
      ['DS-564', 'the orchestrator routes it.', 1], // a gap a sibling ticket owns goes to ask-or-take
      // cut or shortened to fit the busy-lock rule in the Stage 4 file's cap; batch-notes-header keeps the why
      ['DS-587', 'A parallel test runner (Jest, Vitest and most others) sizes itself', 1],
      ['DS-587', 'For an item at the root (`<DIR>` `.`), `with-lock.sh test <CMD> …` works as well.', 1],
      ['DS-587', 'A brief spike is fine: sustained time up there is what hurts.', 1],
      // a park is its park file, with a gated write's exact text as `approve`, and never a message
      ['DS-839', '1. **Print the question**', 1],
      ['DS-839', '`SendMessage` the orchestrator with `notify_when_idle: true`', 1],
      ['DS-839', '3. If you are re-invoked, read the answer file', 1],
      ['DS-839', '4. Otherwise **end your turn**.', 1],
      ['DS-839', 'target, fields, the exact body), then `AUTOPILOT_PARK`.', 1],
      ['DS-839', 'record, `{"question": "<one line>"}`) and', 1],
      // shortened to fit the core's cap: the payload also goes in the park file as `approve` (Stage 8 file)
      ['#775', '(the exact Jira text, the PR body, the diff, whatever needs approving)', 1],
      ['#775', 'read-only to you apart from your park and image files', 1],
      // shortened to fit the push-nothing region in the Stage 4 file's cap; the briefing's batch notes assign the port
      ['DS-889', 'kill a server you did not start, it is likely another session\'s.', 1],
      ['DS-889', 'it posts at a head nothing has reviewed.', 1], // the verdict rule shortened; desk-review phase-7-post.md holds it whole
      // shortened to fit the Stage 3 file's cap: a hung call now ends at its timeout, and desk-review's Phase 4 holds UNREFUTED
      ['DS-857', 'heartbeating into your log so the orchestrator cannot see the stall', 1],
      // its last sentence repeated the paragraph's first; cut to fit the DESK_FINDING pointer in the core's cap
      ['issue-1592', 'so echoing one from Bash records', 1],
      // shortened to fit the Stage 3 file's cap with desk-codex exit 76, a review waiting for its subscription, which parks
      ['DS-1278', 'If codex is genuinely unusable after a correctly-shaped call', 1],
      ['DS-1503', '- **`gh`**: reads (`pr view`, `pr list`, `pr checks`, `pr diff`, `run view`, `run list`,', 1], // pr update-branch is refused where a base merge has fixes to run
      // cut or shortened to fit the Stage 4 file's cap with the push-before-its-round and new-loop rules
      ['DS-1531', 'because that file gets reset and this one does', 1],
      ['DS-1531', 'because those callers live outside the project those', 1],
      ['DS-1531', 'Everything it needs is inside your worktree', 1],
      ['DS-1531', 'that gate belongs to a session with a human in it', 1],
      ['DS-1531', 'The code reviewer (config §4 People) reads findings on the PR.', 1],
      ['DS-1588', '```bash desk-env test-scope # scope=related|full|none', 1], // test-scope also says full-ci
      ['DS-1644', 'The typecheck takes the same lock, so typecheck and tests never overlap.', 1], // shortened for lint-scope's pre-push line
      // the lever-off probe is codex-exec.mjs review, the finder's and refuter's own call, which never reads stdin
      ['DS-1935', '**Keep every codex call a single `codex`-prefixed command.**', 1],
      ['DS-1935', '- **No output at all**: the harness denied it', 1],
      ['DS-2104', 'C needs an agreed plan or a product answer, and D a canvas', 1], // the person's approval of a lane C ticket is that agreement
    ],
  },
];
