# A `follow` item: try it before asking

**Items under the `For a session:` line** (always last, after any `Nothing needs you…`) are checks
every step of which a session can run or read: they are not the user's, and never asked as they
stand. Run each as below, claim first, and `record` it `done` when every step ran clean. Only one
whose step failed, or that you could not run, is asked, saying what you saw.

An `ask:<n>` item under that line is one of desk's own flows that stopped: a fault in desk for a
session to look into, never asked of the user. Claim it as below, find why the flow left no evidence,
and file or fix that. Leave it listed: the hourly check clears it once the flow runs again.

A `follow` item's need gives one `Check:` per step a merged PR left, naming the §3 row a step needs
and that row's value; a step with none names no row. Settle each step yourself where you can, before it reaches the user. This is the one
read beyond the script:

- **The PR already covers it**: where the merged PR's Testing or its checks show the step working,
  it is covered. Name the test or check. The `done` action names the PR (`PR #<n>'s own checks`):
  read it with `gh pr view <n> --repo <owner/name> --json body,statusCheckRollup`. Where it names no
  PR number, no step is covered by the PR.
- **You can run it**: where its row is `yes`, or it names no row and the step only reads (a page
  loads, a record exists), past desk's own setup for the read (installing a desk release, starting a
  session or a pass), run it with the tools this session has (the signed-in browser, `gh`, the
  repo's own scripts) and note what it showed.
- **Anything else stays the user's**: a row short of `yes` is never run, and a step that failed when
  you ran it is theirs too, with what you saw.

A step that only reads CI, desk's logs or desk's state is run after the merge by desk's follow-step
checker, and reaches this list only when it failed: its `Check:` then says what the checker found and
its evidence (a run URL or a file). Read that evidence before running it again; a failure the evidence
confirms is the user's. Where §3 `jira-create` is `yes`, a first failure waits off this list on the open
ticket that already names the check, or on a Bug the pass files, and is checked again once that ticket is
Done. So one listed then failed again after its fix, and gives both results, or got no ticket, and says why. A checker that could not read a step's evidence says "could not check", with
what it tried, never failed; the next pass runs it once more, and only a second "could not check" lists
it here, naming what was tried. One no checker passed or failed within two hours of its code going out (the run
it reads was still going, or no pass started a checker) is listed too, its note saying so: run it as any
other step. Each checker step is an item of its own (`follow:<KEY>:checked:<id>`, after any gate), as
is a step that waits a set time after the merge (`follow:<KEY>:later:<id>`), so `done` on one item never
settles a step another holds.

A step its worker marked as needing a desk session is run by one desk session on throwaway copies, where
the computer has a sandbox for it, and is listed the same way when it failed or could not be checked twice,
or found no free worker slot within a day. One whose `Check:` says a desk session changed nothing would touch
live work: it is the user's, never yours to run.

A step naming a config §4 Live reads entry has a pass run that command and a checker judge its output, once a
day until it shows what the step waits for. It is listed when it failed (a first failure waiting on its fix as
above, and on production running that fix where the step waits on production), when 14 days have not shown it (its
note says what was read and when), or when the entry is missing from config or is a paid call. It is always the
user's, never yours to run: the fix for a missing entry is theirs, in `/desk-setup`.

Before you start running steps, take the item on, so desk-q shows it as `checking (<session>)` and
leaves it out of the user's count meanwhile: `node ~/.claude/desk/bin/needs-you.mjs claim <repo>
<item> --by <your session id>`. The claim ends with `done`, or once your session has been idle past
§3b Release idle claims after (hours). On a check the batch's archive waits on, it also ends once it
has held that wait for those hours, however active your session is. Any claim still not `done` after 7
days lapses at the next pass: the check goes to the user's own list, whoever could run it, saying the
claim lapsed unrun. To read what you claimed, run `needs-you.mjs claimed [<repo>] --by <your session
id>`, which gives each check's whole text and age, oldest first, or `needs-you.mjs list --item <item>`
for one. Your own `needs-you.mjs list`
shows such a claim first, under `Claimed by you, holding <what waits>`, with how long it has waited.
Claim only an item you are about to run: while the claim lasts it is off the user's list, so a step
you then leave to them is asked in this session.

When every step ran clean, `record` the item `done` without asking, and say what each run showed.
Otherwise ask, and say in the question which steps you settled and how. Where the PR's evidence
covers every step you did not run clean, offer `done` as recommended, naming the test or check: the
user closes it on that evidence, never you.
