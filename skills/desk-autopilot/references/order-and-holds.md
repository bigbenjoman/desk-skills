# desk-autopilot: merge order, holds and sizes

Part of desk-autopilot, read at Stage 2 for the merge order, Jira-linked holds and sizes, and
whenever a pass reports `RELEASE DUE` or `STUCK`. It binds exactly as the core `SKILL.md` does. Where
it says "above" or "below" of something this file does not hold, or cites a section in *italics* it
does not hold, that is in the core or in the file the core's reference table names.

## Order the batch by blast radius

`plan-batch` sets the merge order: triage records each ticket's `change_kind` (`relocate`, `schema`,
`shared` or `surface`), and the plan's `MERGE ORDER` section lists the admitted tickets largest blast
radius first, each with its kind and why. Two tickets that share files are chained, the larger blast
radius first (two of a kind: the smaller first, then the order named); tickets that share no files are
never chained. Config §3b "Overlap holds" (`desk-env get overlap-holds`) says what the chain holds. At
`merge` (unset reads as `merge`) both tickets start, and the later one carries a merge-order hold,
`merge_order`, naming the earlier one: the merge driver does not merge its PR, green or not, and the
first pass after the earlier PR merges lifts the hold (`MERGE-ORDER HOLDS` in the plan). The pass
lifts it after reading PR status, so a PR merged by hand frees its successor that same pass. An
earlier ticket done with no PR lands nothing, so that lifts it too; one done by another ticket's PR
waits for that PR to merge. desk-q's Merging row reads `merges after the PR of <X>` meanwhile. A
transfer of the earlier ticket to another batch (`queue.mjs transfer`) drops a file-overlap hold,
since the files are no longer shared on this base, but turns a Jira blocker's into `merge_after`, so
it still merges only once that blocker is Done and landed. Every cycle check that holds a ticket
later (a late Jira link, a triage park's missing holds) counts `merge_order` as well as `held_by`.
At `start`
the later one is held from starting instead, as holds in the queue and entries in the `--deps` it
prints. Each ticket in a chain waits on every earlier one it shares a file with, not only the one
just before it, so dropping or freeing that one by hand never lets it go ahead of the rest. Jira
Blocks links win over the kinds, and `CONTRADICTIONS` names each place they disagree. **Say the order in the Stage 2 report** and put it in the status table's Notes; a
contradiction is worth one line to the user, since the link may be stale.

**A file tickets only add to is not shared.** A path §4 Append-only paths (`desk-env list
append-only-paths`) covers is not counted, by `plan-batch` or by `queue.mjs admit`, so tickets that
each only add strings to one locale file run side by side. A row that is not a list of path globs
reads as `none`, and the pass report names it.

**Spawn order is not a merge chain**: `plan-batch` seeds the queue in spawn order and prints it as
SPAWN ORDER under the rule it applies:

<!-- facts: spawn-order -->
Blockers start first, then the tickets that gate the most others (directly or through any chain of holds), then the fewest planned files, then the order named.
With --keep-order, tickets start in the order named, blockers still first.
<!-- /facts -->

`pass.mjs` spawns in queue order. Tickets already queued (an epic's children, admitted before its
plan seeds them) are put in that order too (`queue.mjs order`), apart from one the user placed with
`queue.mjs move` or `/desk-admit --front`. A plan that keeps the order named places each seeded
ticket too (`queue.mjs order --placed`), so that order holds. **Every pass re-sorts the unstarted tickets nobody placed
by the same rule**, so the order keeps up as tickets merge, park and are admitted. There a ticket
gates every other unstarted ticket that shares a planned file with it, and every ticket blocked by it
or by one of those, through any chain. Cloud-able tickets and local-only ones are sorted as two lists,
each in the places its own kind holds, so a free cloud session takes the first ready cloud-able ticket
and a free local slot the first ready local-only one; gates and shared files still count across both. The pass report prints the new order only when it changed,
and desk-q marks each ticket the re-sort moved ahead with `^` and why (`gates 4`, `clears
desk-checkout chain`, `fills an idle slot`, `higher priority`). Config §3b "Queue order: priority"
bounds both the re-sort and which ticket starts by the tracker priority (each triage record's
`priority`, ranked by §4 Priority): at `strict` a lower priority never starts while a higher one waits
to start; at `soft` higher priorities sort first, and a lower one
starts first only into a slot that would otherwise sit idle, past a higher one held anyway (the test
lock, a busy worktree) that it shares no file with, or past one that cannot start soon (an unmerged
blocker, a park, an open question, a collision with a running ticket); a hold for a shared file is
recorded on the held ticket (`priority_holds`) and lapses once it has held without a break for §3b
"Queue order: priority hold limit (hours)" (unset 2, `0` never; a hold that ends, or a pass that leaves
the held ticket out of the spawn loop, restarts the clock), said once naming the higher ticket and the hours held, and that one holds
it no more until it starts or the held ticket is requeued; at `off` (unset or invalid reads as `off`) priority is not read. A
ticket that blocks a higher one is never held by it, nor is a ticket placed at the front that goes first
for a file ahead of a handoff by a higher one waiting behind that handoff. A ticket priority holds waits on
the higher one, not on you: the report lists it under "waiting, nothing for you to do", naming the higher
one, never under WAITING ON YOU, NOTIFY or the decider; passes.jsonl records it as `priority` in
`held_by` and `held`, with the higher key under `priority`; and desk-q shows it waiting for that key. Placed tickets stay put while config §3b "Queue order:
placed tickets" is `keep`. At `move-and-say` the pass also moves a placed ticket, one at a time in
queue order and only among the places of its own kind (cloud-able or local-only), when that brings the projected finish of the whole queue forward by more than §3b
"Queue order: move threshold" (minutes). The projection fills the batch's local slots and cloud sessions apart, in queue order,
blockers and shared files holding as they do at spawn (other batches' tickets included), with each ticket's slot time read from its
size: the repo's recent merge times (`desk-q-eta.mjs`) where it has enough, else a fixed time per
size. A placed ticket it lets go lands behind every higher priority, as an unplaced one does. A ticket it moves stays placed at its new place, so only another such move shifts it again. The pass report, the check-in digest ("Placed tickets
moved") and desk-q (`~`) each say what moved, from where to where, and the time saved, once the
move is written to the queue: a move another writer's change overruled is not said. If the user asks for a literal chain that would idle a gate,
say what that costs and ask. Sharing a file never holds a ticket at admission: `queue.mjs admit`
records `collides_with` for the plan and `desk-q` only, and the pass starts tickets that share a file
up to that file's per-file budget (`concurrency-and-memory.md`). A ticket added mid-batch is not
chained for you: hold it with `queue.mjs hold <SUCCESSOR> <TICKET>` where its merge must wait.

**A sweep holds no other ticket.** A ticket whose triage scope (`files_in_scope`) names more files
than §3b "Sweep: files in scope" (unset 25, `0` turns sweeps off), or that carries the label `sweep`,
is a sweep: a change across most of the repo, such as an import cleanup. desk-q marks it `sweep`. It
never holds another ticket by priority, its files fill no place in the per-file budget while it runs
(handed off between sessions it keeps them, as any ticket does), and the re-sort counts no shared file
for it, so it never sorts ahead for one. It starts only once no running or handed-off ticket, in any
batch of the repo, names one of its files. A ready sweep's wait is recorded on it (`sweep_wait`), and
kept through a pass that finds its files quiet but cannot start it; once it is older than §3b "Sweep:
wait limit (hours)" (unset 6, `0` never) the sweep stops waiting for the tickets still on its files and
starts at its next free slot, and the pass says so once, naming them and the hours waited. The stall
sentinel's release does not cut that wait short. A ticket it blocks still lends it its priority.

**Desk's own fixes, then PRs that only need finishing, go first.** In desk's own repo
(`bigbenjoman/desk-skills`), a ticket whose Jira components (the triage record's `components`) name
release, merge-driver or health, or a P0 or P1 whose summary names the release or merge path, starts
ahead of every other ready ticket in the repo, an expedited one included: the repo's slots shared among
its batches go first to a batch with one ready. Next, ahead of every resume, handoff and new start, an
expedited one or a start fronted for a free slot included, comes a ticket whose own open PR waits on a
fix try (a conflict, checks or review fix): its work is out and needs only finishing. An expedited
ticket's extra slot stays its own. Each of
those two kinds starts highest §4 Priority first, whatever "Queue order: priority" says, and a ticket in
neither never holds one in them by priority. Among those of one kind at one priority, an expedited
ticket, a fronted start held for a slot, then a resume or handoff still go ahead of a new start, so a
killed fix try waiting to resume is checked against its PR before a fix try not yet started takes the
slot. The re-sort lays them first too, and desk-q marks them
`unblocks desk` or `finishes its PR`. A ticket whose PR has been in conflict or failing checks for 2
hours while its fix try waits to start, or to carry on after its worker stopped, is named on desk-q's
home tab with that wait.

**The sync try of the PR next to merge goes ahead of all of those.** With §4 Format set the merge driver
asks the pass for a worker to bring the base into a PR (the ticket's `base_sync`, whose `next` is
whether the PR is next in merge order), and nothing merges until that worker runs. Such a try starts
ahead of every other ticket but a red base's repair, in the next free slot: it waits for no count of
passes held at the front, no priority hold, no file at its per-file budget and no shadow review short of
its hold limit, and takes a pending resume's slot under the person-use floor. desk-q marks it `next to
merge`. One that has waited 15 minutes to start is the pass's merge-stall line, naming the try and what
holds it: the workers in the slots, or a hold on every spawn. The mark goes when its PR loses the turn.

**A PR that stays ready and unmerged, with no hold from the merge driver, is settled, not only logged.**
The pass wakes the driver for it three times at one head, then reads the PR live. Where its base is
stale (GitHub reads it behind, the base changed a file it changes since its checks ran, or it lacks a
base commit 3 days old), a required check was skipped or no review stands at its head, a worker is
queued with that reason, twice at most for a PR. Where the PR is clean, Needs you lists it
(`merge-stall:<KEY>`) with the driver's own last word. A day after it first stalled, one still with
neither is listed too, saying why. A hold from the driver, or its worker ending, starts the count
again. A PR first in merge order that keeps others waiting is settled the
same way (`desk/bin/pass/merge-stall.mjs`).

**An expedited ticket goes first.** Where §3b "Expedite label" names a label, a ticket carrying it
when intake, `/desk-admit` or a push admits it (`queue.mjs admit`) is recorded `expedited` and laid
first among the unfinished tickets, ahead of one the user placed, behind only the tickets expedited
before it, so two keep the order they were admitted in. The pass's re-sort never moves it, and the
pass starts it ahead of every other candidate. With every slot of the batch's own number in use, the
pass may start it in one slot above that number, never above the §3b cap, and only where the memory
gate, the usage pace and every other hold on spawning leave room (`desk/bin/pass/eligibility.mjs shareOf`).
Nothing running is stopped for it. The report says it started in the extra slot, or names the gate
that held it. desk-q and the status table mark it `expedited`. `queue.mjs move` on it is the user's
own call: it becomes an ordinary placed ticket. A `front` or `move` of any other ticket lands
behind the expedited ones. One intake or a push hands to the digest instead, or one whose worker
parks on a step that is the person's, is pushed at once rather than left for the next check-in (*The
check-in digest*). Unset or
`none`, nothing is expedited.

**A red base's repair goes before everything.** The merge driver merges nothing into a red base until
its repair lands, so the pass admits the repair expedited whatever §3b "Expedite label" says, laid
ahead of every other ticket, the expedited and the placed ones included. The re-sort never moves it,
and the pass starts it first. With no slot left by the batch's own number, the §3b cap, the machine's
or the repo's budgets, a higher Batch priority's claim or the person-use floor, it takes one slot
above them all, its own alone; a cloud-able one goes to the cloud while a session is free and takes
that local slot when none is. The maintenance window, the memory gate, the usage pace and any other
hold on every spawn still hold it. While it waits to start, the pass keeps why on the batch's red
record (`base_red.repair_wait`); once it has waited past the pass interval, desk-q draws a red line
and needs-you lists an item at the top, each naming the repair, how long the base has been red and
why it has not started. The pass admits a repair only after reading the red checks on the base's
current head. A check that failed there gets a repair. A head that passed gets none, and one whose run
is still going, was cancelled or cannot be read is waited on: the RED BASE line says which. The older
failure stands, and the repair is admitted, where the head tested nothing: the check was skipped, its
pass ran no work, or 30 minutes after desk first read that head it has no result and no run going.

**One repair for each red, whichever desk opened it.** An open PR from any account, on a repair branch
of the same base, whose head holds the red commit or whose body names it, holds this batch's repair
back: none is admitted, and one waiting or running is parked on that PR, its worker stopped with its
session kept and its slot freed. desk-q's red-base line names the PR (`base_red.waits_on`). The repair
goes on by itself once that PR closes unmerged, or once the base fails again on a run that includes its
merge; a base that goes green after the merge closes it. Where both desks have a PR open, the
higher-numbered one yields.

### Dependencies from Jira links

`triage.sh` records each ticket's "is blocked by" (Blocks) links and size from Jira, and
`plan-batch` acts on them. Only Blocks is honoured; it reports any other link type it ignored.

| Blocker | What `plan-batch` does |
|---|---|
| in the batch, admitted or parked for its lane or size, and triage's `blocker_needs` calls it `merge`, with §3b "Overlap holds" `merge` | built now, its merge held: `merge_order` set, lifted by the pass once the blocker's PR merges (or it is done with no PR); a transfer of the blocker turns it into `merge_after` |
| in the batch otherwise (`build`, no call, or "Overlap holds" `start`) | holds the successor: parked `held by orchestrator: blocked by … (Jira link)`, `held_by` set, and an entry in the `--deps` it prints |
| outside the batch and done | nothing (noted) |
| outside the batch, not done, and triage's `blocker_needs` calls it `build` (needed to build) | holds the successor, `held_outside` set, with no question: the pass lifts the hold once the blocker is Done and on the base, or once git has its PR on the base with none still open, Done or not |
| outside the batch, not done, and `blocker_needs` calls it `merge` (needed only to merge) | built now, its merge held: `merge_after` set, lifted by the pass once the blocker is Done and on the base (Done alone where its Jira Repository is another configured repo) |
| outside the batch, not done, and `blocker_needs` calls it `none` (not needed), under §3 `autopilot-judgement` `yes` | nothing held: a plan note, and an engineering decision "start without it" logged when the queue is seeded |
| outside the batch and not done otherwise; in the batch but someone else's; or links that could not be read | a question on the successor, asked at Stage 3 like any unknown |
| on a cycle | parks every ticket on it: the links need fixing |
| outside the batch, not done, queued in another epic's live batch (a sibling epic), on the successor's own link, with §3b "Epic sibling sync" `yes` (`desk-env get epic-sibling-sync`), and not a `none` call starting without it | the successor joins that batch when the queue is seeded (`queue.mjs transfer <KEY> <epic> --sibling`), held there behind the blocker on that epic's base, and every ticket in the plan held behind it goes with it. One that cannot go (parked for its own reason, asked a question by the plan, a child of a batch in feature mode, blocked from two such batches, on a cycle, or held behind or merging only after a ticket that stays here, in the plan or queued outside it: either way each epic's promotion would wait on the other's; a merge after the person's step is not one, since it lifts once the step is Done in Jira, and goes with the ticket, unless the step is known only by its label and triage also called it `merge`: once Done its labels are no longer read, and that call gates it on landing) is held as the rows above say, the plan naming why it stayed; one whose move is refused as the queue is seeded is held so too, parked asking whether to move it by hand, and what was to go with it stays behind it. The moved ticket's row records `moved_from.sibling`, so its new batch plans it while its own epic's batch still runs |
| the same with "Epic sibling sync" `no` (the default) | held as the outside rows above say, the hold or question naming the row: the blocker reaches this base only through the default branch |

**A refactor planned into a batch on a base lands on the default branch first**, under §3b "Feature
main first" (`desk-env get feature-main-first`; unset is `off`). `plan-batch` reads it from the
triage record and scope alone (`desk/bin/main-first.mjs`): an admitted ticket other than the spine
that is a sweep (§3b "Sweep: files in scope"), carries one of §4 Refactor labels (unset is
`refactor`), or moves code out of a file an open standing-batch ticket also lists (its scope names a
file `origin/<default>` lacks beside one it has). At `on` it joins the standing batch when the queue
is seeded (`queue.mjs transfer <KEY> standing --main-first`, which a child of a running feature batch
may make; its row records `moved_from.main_first`), and nothing goes with it: a ticket in the plan
with a Jira link to it stays, held until it is Done and on the base, as an outside `build` blocker is,
and one with no link of its own is asked about. One that cannot move (parked, asked a question,
running, with a PR here, on a cycle, held behind a ticket that stays, owning a criterion's spec in
the feature plan, or with no standing batch running on the default branch to join) stays, held behind the spine
like any child, the plan naming why; a move refused at seeding parks it asking whether to move it by
hand. At `shadow` the plan says what would move and moves nothing.

Triage gives every open blocker one of the three calls, and refuses a record missing one. A record
written before the calls reads a boolean `needs` as `build` (true) or `none` (false). A blocker that is
also the person's step (a §4 Person-step or Person-input label) holds as whichever of the step and the
call holds more: a full hold over a merge-only gate, a merge-only gate over none, in the batch or out
of it, so a step in the batch that triage calls `build` holds the build, not only the merge. Standing intake and
`/desk-admit` act on the same call the same way (`batch-state.mjs` `blockerHold`). A ticket moved
(`queue.mjs transfer`) into a batch holding that blocker keeps the merge-only gate while Jira reads the
blocker Done, so the gate lifts only once the blocker's code is on the base.

A blocker in no batch whose code merged into another running batch's base, and not into this one,
is one the outside rows above would wait on until that base is promoted. With §3b "Auto-unblock" and
"Unblock: move to the blocker's base" both `on` (`desk-env get auto-unblock`, `unblock-base-move`),
the pass moves the waiting ticket into that batch (`desk/bin/pass/unblock.mjs`, through `queue.mjs transfer`),
where its hold lifts once that batch's pass reads the blocker landed. This covers a held ticket
(`held_outside`) and a built one whose open PR's merge waits on it (`merge_after`). The built one
moves with `--retarget`: it stays done, its PR is moved onto that base pinned to its recorded head,
its worktree is kept, and its blockers there hold its merge (`merge_order`, `merge_after`). Only a PR
desk opened moves; one adopted, on another branch or by another account is left alone, and the
report says so. A move the transfer refuses (a worktree holding work origin lacks, a hold that
cannot go, a PR whose head carries its feature base's own commits, with a note to rebase it first)
is listed under WAITING ON YOU every pass, with the exact `queue.mjs transfer` command.
The unstarted tickets held behind it, directly or through one another, go with it in the same write
(`--chain`), in their order and with every hold between them. The chain moves whole or not at all: one
that is running, has started, has a PR, holds unsaved work, is held by a person or has a blocker whose
code is on this base and not on the other keeps them all here, and the report names it and why. One that also waits on a ticket that stays is held in the new batch
until that ticket is Done and on its base.
A child of the feature batch's own epic stays in its epic's batch: the report names the move it
would have made, every pass, and makes none. Nothing moves a ticket under a `hold --until`
condition, or one whose blockers' code is split over two bases, which no single batch brings together:
two other bases, or another and this one, where a move would leave behind what is already here. It
stays in its batch, its hold naming each blocker still to come and the branch it has to reach
(`base_move.split`), and is released there once those branches reach this base, usually through the
default branch. At `shadow` the report lists each move it would make. A ticket's blockers are read from GitHub at
most once every 30 minutes (`base_move.read`).

A ticket parked for its lane (C, D), its size (L, XL) or its design is planned like any other: its
blockers go in `held_by` (and `held_outside`) **beside its park**, and the plan reads `HELD (blocked
by … , and parked: <its park>)`. The park wins and it is **never in `--deps`**, so a release can never
send one to a headless worker; `queue.mjs hold`, `admit` and `transfer` keep that park beside the hold. `plan-batch` seeds the queue
in spawn order (above), and its `--deps` already carries the start holds, the merge chain's too at
"Overlap holds" `start` (*Order the batch by blast radius*): pass it to the merge driver as it stands.

**A batch planned before those parks kept their blockers** has them with `held_by` empty. `queue.mjs
backfill-holds --dry-run` (with `--batch <name>` for a named batch) prints the hold each would gain from
its triage record, as intake holds a ticket it admits: its blockers in the batch not yet merged or
done, and those in no batch it holds (in `held_outside` too). A blocker that failed in the batch is
named, not held, as is one that would close a cycle. Read it, then run it without `--dry-run` to add
them. The park itself, and any park that already has a `held_by`, is left as it is, so a second run
changes nothing. It is run once, by hand: no pass runs it, and `plan.md` stays the record of plan time.

**A held ticket is in flight, not idle.** While every blocker is still on its way (running, waiting
to spawn, or done with an open PR), `pass.mjs` reports it under `WAITING ON MERGE` and never exits
with `status` `idle`: keep the loop going. Two states come to you as an exit 11, in `release_due` or
`stuck` and under `waiting`:

- **RELEASE DUE**: every blocker's PR has merged. The merge driver releases it on its next loop (it
  reads both `--deps` and the queue's `held_by`, so a blocker added mid-batch counts). Even with the
  driver live, the pass releases at once a hold the driver's plan excludes (`held_outside`), and releases any other still held on the next pass (its `release_due` stamp
  records when it fell due), so a driver whose plan names a predecessor it cannot see merged
  never leaves a ticket held. **Where the
  driver is not running** (no merge grants), the pass releases it itself, as the driver would, and
  says so under `released:`; it comes to you only when the queue refuses that release, and then you
  run `queue.mjs release <TICKET>`, which releases a hold once the queue records every blocker merged
  (and refuses, naming them, while one has not), back to triaged at the front of the spawn order.
  That is the one manual release, and only once GitHub shows every blocker merged: never because "it
  probably does not really depend on it". A blocker left waiting for a worker on its own merged PR
  (a plan seeded over it, say) is recorded done by `queue.mjs merged <BLOCKER> --pr <n>`, and what waits
  on it is then released as above.
- **STUCK**: a blocker can no longer merge on its own (it failed, is parked for its own reason,
  finished with no PR, or its PR was closed unmerged). The user decides: re-run or finish the
  blocker, release the ticket anyway, or drop it. Of those blockers, a failed or parked one is
  already that question, so what is held behind it is not STUCK (below): only a blocker that
  finished with no PR, closed its PR unmerged or is not in the batch comes to you as STUCK. Needs
  you asks about a blocker that finished with no PR once, as `nopr:<KEY>`, naming every ticket held
  behind it, and its start lifts that blocker alone: a ticket also held behind another stays held
  behind that one. Starting one ticket lifts only the blocker its hold names, too. A
  blocker in no batch that the ticket was admitted behind (`held_outside`) is not STUCK: the pass
  lifts it once it is Done in Jira and its PR has merged to the batch's base, or, Done or not, once
  git has a PR naming it on the batch's base and none still open (merged into it, or its merge
  commit reached or held there): a PR merged into the default branch the base has not synced is
  not on it. One Done in Jira whose PR is still open is raised once, as a desk-needs-you triage
  item naming the PR: merge it with the command the item gives, close it, or reopen the blocker. One Done in Jira for a
  day or more (its resolution date) whose PR merged into another branch no PR has promoted is raised
  once, as a desk-needs-you `held` item naming that branch and its promotion PR's state (none,
  draft, open or red), and desk-q shows that state in place of a date: the user promotes the branch
  or starts the ticket without it. In a batch the
  supervisor runs, the pass also admits such a blocker into the batch (`intake.mjs admit`, `--into`
  a named batch), once per held ticket at the blocker's Jira updated time (a triage a usage limit cut
  off does not count, and is tried again once it lifts) and at most three a pass, unless it is the
  person's step or is outside §4 Jira project. A held item put off with not-now still has its blocker
  admitted. A blocker intake refuses stays in desk-needs-you to admit by hand, and is tried again once
  it changes in Jira.

**A `blocked-until-YYYY-MM-DD` label holds a ticket until that day**, read on this machine's local
date from its triage record. The pass parks it `held by orchestrator: blocked until <date>`, shows
it under `HELD: <TICKET> (until <date>)`, and releases it on the first pass on or after that day, in
its usual order. Nothing goes to the user. Each pass reads the hold against the triage record's
labels, so a label moved, fixed or removed (then `triage.sh <TICKET>` again) moves the hold with it.
A label whose date cannot be read holds it too, and comes to the user under `waiting` (and in
desk-needs-you) naming the label: they fix it or let it start. A date-held ticket that `queue.mjs
hold` puts behind blockers waits on them first; once they release it, the pass reads its label again.
The merge driver never releases a date hold: only its day, or the person, does.

**A ticket whose last triage did not finish does not start.** `triage.sh` sets its earlier record aside
(`triage/<TICKET>.earlier.json`) until a triage of it finishes, and while it is aside no pass starts the
ticket, whatever released it: the pass says `not spawning <TICKET>: the last triage of each did not
finish`. Run `triage.sh <TICKET>` again. A resume, a handoff and a try on its own open PR still start,
as their work began on a triage that finished.

**To hold a ticket back on purpose, hold it on a condition, never park it.** `queue.mjs hold <TICKET>
--until "<condition>" --reason "<why>"` holds a triaged ticket until `<owner/name> has <N> running`
(that repo's running tickets across its live batches) or `after <ISO time with its zone>`. The pass
shows it under `HELD: <TICKET> (held: <why> · starts once <condition>)` and releases it, in its usual
order, on the first pass that finds the condition met. desk-q shows it waiting, `held: <why>`, and
never counts it as needing the person. A park, `queue.mjs park`, would put every such ticket on their
list. Holding it again replaces the condition and reason. To let it start, `queue.mjs set <TICKET>
state=triaged park=null held_until=null held_reason=null`: a ticket left triaged with its condition is
held on it again, as one is once a blocker hold that took it over (a blocker link) is released.

**A PR the person put back to draft can be held until another PR merges.** The same command on its
ticket, `queue.mjs hold <TICKET> --until "<owner/name>#<n> merged" --reason "<why>"`, takes a PR of this
repo or another configured one (`desk/bin/draft-hold.mjs`). It then leaves needs-you, desk-q shows it
waiting on that PR, and each pass reads that PR. Once it merges, the held one goes on as any draft does
(its checks, its review, then out of draft) where §3 `standing-undraft` is `yes`; at any other setting,
and where that PR closes without merging, it comes back to the person saying the hold is over. A PR that
cannot be read keeps it held, and the pass and desk-q say why. Only the person records this hold, never
a worker or the orchestrator on its own: where the held PR's body says not to merge before a PR it
names, needs-you recommends the hold with the command. Undrafting the PR ends the hold, and so does
`queue.mjs set <TICKET> draft_hold=null`, which puts it back on their list.

**With no condition desk can read, hold it for capacity.** `queue.mjs hold <TICKET> --for "<why, and
until when>" [--by <who>]` holds a queued or triaged ticket back to free capacity for other work. No
pass, blocker or other ticket's merge releases it: only `queue.mjs release <TICKET>`, which returns it to
the state it was held from (a handed-off ticket resumes at its handoff stage). Once its own PR has
merged, the next pass ends the hold and records it done. The pass shows it under
`HELD FOR CAPACITY`, desk-q lists it under Held by the orchestrator, and needs-you lists it apart,
never as the person's. Holding it again updates the reason. Never park a ticket only to free capacity
(`queue.mjs park … "held for …"`): a park is counted as needing the person.

**A ticket admitted with `--until-release` carries that hold from admission** (`intake.mjs admit`,
`queue.mjs admit`), over its blockers: they are kept in the hold, not in `held_by`, until
`queue.mjs release <TICKET>` puts back those still unmerged. A blocker merging never starts it. No
`queue.mjs set` or `park` ends a capacity hold, and `transfer` moves the ticket with it.

**A link to the ticket's own epic never holds it.** An epic is Done only once its children are, so a
ticket linked "is blocked by" its Jira parent epic, or by the epic its batch runs, would wait for ever.
Triage leaves that link out of the ticket's blockers, the pass lifts any hold already on it and prints
one `lint:` line saying the link is ignored, and `desk-jira lint` flags it. Nothing writes to Jira:
removing the link is the person's.

**A blocker in no batch that is a step only the person takes holds the merge, not the build.** A
Task whose summary says apply, confirm or sign off, or a blocker one of the ticket's triage
`ben_steps` names by key or quotes its whole summary, is recorded on the ticket at admission as `merge_after`, not as a hold:
the ticket is built and reviewed as any other, and the merge driver holds its PR until Jira has the
step Done, when the pass lifts it and the PRs merge in the batch's own order. Needs you lists the
step once, as `step:<KEY>`, naming every PR and ticket waiting on it. The worker's briefing says the
step holds only the merge, and a worker that parks on `ticket <KEY> done` for such a step anyway is
requeued by the next pass to build through to its PR, once: a second park on the same step stays
parked for the person (lane C and D parks excepted).

**A ticket carrying one of config §4 Person-step labels is the person's step itself.** It is admitted
parked on it (`a person's step: labelled …`) whatever its lane, so no worker spawns, and requeue
refuses it. A blocker carrying one, in the batch or out of it, is a person's step as above: the
ticket it blocks merges after it.

**A step whose output the build reads holds the build.** A ticket carrying one of config §4
Person-input labels (a fixture, a recorded response, a key to make) is parked as the person's step
just the same, but a ticket it blocks is held behind it, as `held_outside` when it is in no batch,
until it is Done. One in the batch holds it in `held_by`, never `merge_after`, a transfer included;
dropping the step (`queue.mjs drop`, once it is Done) moves the hold to `held_outside`, which the pass
lifts on Done. A blocker labelled both Person-step and Person-input is an input. Intake and
plan-batch read a blocker the same way (`batch-state.mjs` `personStep`).

**Every pass reads these again, before it spawns.** A ticket held outside on a blocker that has since
become the person's step (a label row set, a label added) has that hold moved to `merge_after`, logged
`RECLASSIFIED <TICKET>: <BLOCKER> is a person step: build now, merge after`, and starts in that pass
once no hold is left. Here the step decides, not triage's call: a ticket is held outside on a blocker
that is no input step only because triage called it `build`, so a call that outranked the step would
keep every such ticket held. A step the build reads carries a Person-input label, which keeps the
hold. The one way back is a ticket not yet started whose `merge_after` blocker gains a Person-input label: it is held again.

**The person's instruction on an open PR holds its merge too.** From needs-you `resume` until the pass
closes that fix, the merge driver leaves the PR alone, red or green, and a worker that parks or fails
on it keeps it held. One that ends with no marker is parked, not done, so it keeps it held too.

**Behind a failed or parked blocker, a held ticket is not a question of its own.** That blocker is
already in front of the person (its `FAILED` line, or its park), so what is held behind it, at any
depth, is listed once under `WAITING ON A PARK` and in `on_park`, never under `stuck` or `waiting`:
the answer to the blocker settles it.

**A Blocks link added after admission is held by the next pass that reads it.** Before it spawns, each
pass reads the blockers of every triaged ticket that is not done again from Jira, at most once every
intake interval, in one `key in (...)` search for them all (and one more for their blockers), never a
read per ticket. A blocker the read adds to a ticket not yet started (triaged, held, or parked on its
lane, size or design, no worktree) is
held as intake holds one: `held_by` in the batch, `held_by` and `held_outside` in no batch, the person's
step as `merge_after`, and the report says `blocker link: <TICKET>: newly linked as blocked by <B>`. A
lane, size or design park keeps its park, its holds beside it. No
hold is added for a blocker already Done and on the base, merged in the batch, failed in the batch
(said), or waiting behind the ticket (said as a cycle, and raised once as a needs-you `triage` item
naming both tickets, `cycle_link`; the ticket does not start while it stands, so neither of the two
does. The item says how to settle it either way: the ticket first, remove its link; the one held behind
it first, release that one and hold the ticket behind it, as its hold outlives its link). A hold on a ticket dropped from the batch (`dropped_link`), and a
blocker in the batch closed as Won't Do with its PR unmerged (`wont_do_link`, as for one in no batch),
are each raised once the same way. A ticket whose worker started keeps its holds, and
the report says the link arrived after it started. A link removed lifts a hold in no batch (*outside
holds*, above) but never one in the batch, which may be a shared file or the spine: the report says the
link went, and the release is yours. A read that fails, either search, keeps every hold and is tried
again next interval.
What a read adds is measured against the links the pass last acted on for the ticket (`links_seen`),
not the triage record, so a read cut off part-way is acted on by the next one. A ticket's first
`links_seen` is its record before its first read, so a hold you released by hand is not taken for a
new link.

Answering a held ticket's question (`answer.mjs`) keeps the hold.

**"Add the blocker to the batch"** as an answer: fetch as at Stage 1, `triage.sh <B>`, `queue.mjs admit <B>`,
`queue.mjs hold <S> <B>`. A running merge driver picks B up from the queue on its next loop and
merges B's PR; do not restart it. Never re-run `plan-batch` with `AUTOPILOT_WRITE_QUEUE` mid-batch: it resets every ticket's
state.

### Size

Every ticket should carry a size (desk-jira's scale: XS, S, M, L, XL), from the project's `Size`
field or a first description line `Size: M`. **L and XL park** (`size L — split it before
batching`): they are split into smaller tickets, not run. A ticket with no size is reported
`! no size` and runs on its lane.
