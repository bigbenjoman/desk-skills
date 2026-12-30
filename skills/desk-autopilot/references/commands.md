# desk-autopilot: commands

Part of desk-autopilot, read whenever you need a command's exact form. It binds exactly as the core
`SKILL.md` does. Where it cites a section this file does not hold, that is in the core or in the file
the core's reference table names.

## Commands

```bash
# Written exactly as the harness rules name them (permission-rows.md), so they match without a
# prompt: `node ~/.claude/desk/bin/<x>.mjs`, `~/.claude/desk/bin/<x>.sh`, `desk-env`. Never via a
# shell variable such as $B: no allow rule matches a variable path. <state> is DESK_STATE from
# `desk-env paths`, written out in full.
node ~/.claude/desk/bin/batch.mjs start ABC-900 feat/ABC-900-<slug> --batch ABC-900   # an epic's own feature batch beside the standing one; refused while another is live on its branch
node ~/.claude/desk/bin/batch.mjs discard ABC-900 --batch ABC-900    # its plan declined: removes the batch, and its branch when main has all of it
node ~/.claude/desk/bin/expand-parent.mjs ABC-900 --batch ABC-900     # an epic -> its batch keys (stdout), drops on stderr
~/.claude/desk/bin/triage.sh ABC-123                                  # read-only, no worktree; inputs unchanged since its last triage: record kept, no pass
~/.claude/desk/bin/triage.sh --force ABC-123                          # triage anyway, for a change its inputs hash misses (a canvas saved, a config row)
AUTOPILOT_WRITE_QUEUE=1 node ~/.claude/desk/bin/plan-batch.mjs --json ABC-GATE ABC-123 ABC-124   # prints SPAWN ORDER under its rule (order-and-holds.md)
# Seeding assigns each unassigned ticket to you first (§3 jira-assign-self; a GitHub issue: gh-issue-edit), never one someone
# else has. At ask, needs_person carries one question per unassigned ticket, all the same text: ask it once at Stage 3, then
# seed with --assign yes (or --assign no to seed them unassigned); a seed without the answer is refused and seeds nothing.
node ~/.claude/desk/bin/answer.mjs ABC-123 "<answer>"                # settles one open question (the first, or triage question n with --question <n>); --all before the answer settles every one
node ~/.claude/desk/bin/answer.mjs ABC-123 --decision "<ruling>"     # a note naming a criterion (AC3) goes into the ticket file's Decisions only when it answers a parked or triage question, accepts a gap by its label ("I accept AC2 as built"), or carries --decision; a fix or conflict try's hint goes without it, so it stays in the briefing
node ~/.claude/desk/bin/pass.mjs --json                               # one pass; drive with /loop unless the supervisor runs passes; exit 0 go on, 10 nothing yet, 11 show the person
node ~/.claude/desk/bin/pass.mjs --json --cloud-idle session_01AbC   # at Worker location cloud: name the cloud sessions ListAgents shows idle (id, else name), so one with nothing pushed is nudged, then parked as a stuck cloud start (stalls-and-spend.md)
node ~/.claude/desk/bin/queue.mjs next-pass +1500                     # after scheduling the next pass: when it runs (here 25 minutes), so desk-q counts the batch live until then
node ~/.claude/desk/bin/loop-tick.mjs pace                          # after a /loop pass: {seconds, changed}, the next tick's delay: 60 after a change, doubling while none, at most 270
node ~/.claude/desk/bin/loop-tick.mjs could-not "<why>"             # told to re-arm a lost loop and cannot: needs-you's stalled item says why
desk-q delta <repo>                                                   # what changed since this session's last call, one line each (parked, new needs-you item, PR red or green, batch idle); nothing when nothing did
node ~/.claude/desk/bin/supervisor.mjs install                        # passes and the merge driver from launchd or systemd, at login and every 3 minutes
node ~/.claude/desk/bin/supervisor.mjs status                         # exit 0 while installed and loaded; uninstall removes it
node ~/.claude/desk/bin/run-by.mjs stage4                             # Stage 4: who runs the batch (§3b Batches run by); installs the supervisor at supervisor, or unset where it can run; exit 11 an install failed
node ~/.claude/desk/bin/queue.mjs set-batch supervised=true approved.workers=true   # Stage 4 with the supervisor: only the approvals the user gave
node ~/.claude/desk/bin/queue.mjs set-batch approved.undraft=true     # Stage 3: §3 pr-ready is ask and the user approved undrafting this batch's clean PRs
node ~/.claude/desk/bin/queue.mjs set-batch approved.merge=true       # Stage 3: §3 autopilot-merge / pr-merge-green are ask and the user approved merging this batch's green PRs (=false when declined)
node ~/.claude/desk/bin/queue.mjs approve-batch --shown <target>:<pr>@<sha>,…   # the person's one tap on the batch's approve-batch item (needs-you records it): pins each head shown and the target
node ~/.claude/desk/bin/desk-env-cli.mjs merge-grant                  # config, batch or none, and why: whether the merge driver may merge this batch
node ~/.claude/desk/bin/queue.mjs render                              # status
node ~/.claude/desk/bin/queue.mjs rebuild ABC-120                     # ledger lever: the batch's queue rebuilt from the log, written to queue.rebuilt.json beside queue.json, and each field that differs (`standing`, or none: this batch)
node ~/.claude/desk/bin/ask-ledger.mjs                                # ledger lever: every ask the repo's ledger holds (raised, presented, answered, acted), one JSON line each
node ~/.claude/desk/bin/queue.mjs front ABC-123                       # move a released ticket to the front of the spawn order (one the user placed stays put); with --placed, marks it placed, as /desk-admit --front does
node ~/.claude/desk/bin/queue.mjs move ABC-123 2                      # the user's order: position among unfinished tickets, or `last`; marks it placed
node ~/.claude/desk/bin/queue.mjs hold ABC-124 ABC-123               # hold a ticket behind a blocker (recorded; released on its merge)
node ~/.claude/desk/bin/queue.mjs hold ABC-126 --until "acme/web has 2 running" --reason "held for web"   # hold it on purpose until another repo has N running, or `after <ISO time>`: the pass releases it, nobody is asked
node ~/.claude/desk/bin/queue.mjs hold ABC-127 --until "acme/web#812 merged" --reason "web's change ships first"   # a PR the person put back to draft: held until that PR merges, in this repo or another configured one, then released by the pass
node ~/.claude/desk/bin/queue.mjs hold ABC-125 --for "<why, and until when>"   # hold a queued or triaged ticket back to free capacity for other work, released only by hand: listed as held, never as the person's; run again to update the reason
node ~/.claude/desk/bin/queue.mjs release ABC-125                     # end that capacity hold: back to the state it was held from, so the next pass starts it
node ~/.claude/desk/bin/queue.mjs backfill-holds --dry-run           # once, by hand: lane, size and design parks with no held_by gain their blockers' holds (drop --dry-run to write)
node ~/.claude/desk/bin/queue.mjs admit ABC-125                      # add one triaged ticket mid-batch (never re-run plan-batch to do it)
node ~/.claude/desk/bin/queue.mjs adopt flaky-spec-fix 512           # a PR you opened in the batch with no ticket (a flaky-test fix), keyed by a §4 work id or slug: taken in as done on that PR, so the merge driver merges it and the pass and desk-q list it (--filed for the tracker ticket filed for it)
node ~/.claude/desk/bin/queue.mjs takeover ABC-130 3478 --filed     # a teammate's PR to finish: its head goes to <branch>-takeover, a draft PR of yours opens from it (same title and body, "Takes over #3478"), that PR is adopted, and needs-you asks you to close the original; a PR of yours is adopted as adopt does
node ~/.claude/desk/bin/intake.mjs run --force                        # standing intake now (§3b Intake query); the supervisor runs it every 15 minutes
node ~/.claude/desk/bin/intake.mjs admit ABC-128 --by ben --front     # /desk-admit: intake's checks on named tickets, into the supervisor's batch; exit 11 refused
node ~/.claude/desk/bin/intake.mjs admit ABC-129 --session            # the same, into the batch this session runs (not handed to the supervisor)
node ~/.claude/desk/bin/intake.mjs admit ABC-131 --until-release      # the same, held whatever its blockers do until queue.mjs release ABC-131: nothing starts
node ~/.claude/desk/bin/intake.mjs admit ABC-132 --by ben --approved-lane-c   # a lane C ticket whose Decisions hold the person's dated approval, for a debugging worker with a $40 cap
node ~/.claude/desk/bin/intake.mjs forget ABC-127                     # a ticket intake handed to the digest, once fixed: the next intake tries it again
node ~/.claude/desk/bin/spine-review.mjs brief ABC-126                # the read-only reviewer's prompt for a spine awaiting approval
node ~/.claude/desk/bin/spine-review.mjs questions ABC-126 <reply>    # one approval question per spec, with the review's findings
node ~/.claude/desk/bin/queue.mjs approve ABC-126                     # the person approved a feature spine's specs: done, undrafted, merges
node ~/.claude/desk/bin/queue.mjs reject ABC-126 "<note>"             # the person sent the spine's specs back: requeued with the note
node ~/.claude/desk/bin/harvest.mjs <state>/logs/ABC-123.log
AUTOPILOT_DRY_RUN=1 …                                                 # no push, no PR, no review post, no Jira writes
AUTOPILOT_USER_APPROVED=1 node ~/.claude/desk/bin/pass.mjs            # only when §3 autopilot-workers is `ask` and the user confirmed this batch
AUTOPILOT_BASE_PUSH_APPROVED=1 node ~/.claude/desk/bin/pass.mjs       # only when §3 batch-base-push is `ask`/unset and the user approved syncing this batch's base
AUTOPILOT_ALLOW_NO_CODEX=1 node ~/.claude/desk/bin/pass.mjs           # codex-review is yes but codex is not installed: accept same-vendor reviews knowingly
nohup ~/.claude/desk/bin/merge-driver.sh --tickets "ABC-1 ABC-2" --deps "ABC-2:ABC-1" --log &   # output to <state>/merge-driver.log; not for a batch handed to the supervisor, whose one driver (merge-driver.sh --all-batches --log) merges every handed-over batch of the repo

AUTOPILOT_DEFAULT_TOOLS=1 node ~/.claude/desk/bin/pass.mjs            # workers and preflights get Claude Code's default tool list, not worker-tools.mjs's

# config
desk-env where                   # which repo, which config, does it exist
desk-env ids                     # every §3 key and config row the scripts read, and its value
desk-env perm codex-review       # one permission: yes|ask|no|never|stop (missing/TODO -> no)
desk-env budget worker           # 25 | none; exit 4 if malformed

# resource management
desk-env mem status              # vmmem= avail= rss=
desk-env heavy                   # suites, typechecks, dev servers actually running (never pgrep -f)
~/.claude/desk/bin/with-lock.sh test true   # probe the lock once
# no `## MEMORY` heading in <state>/batch-notes.md: Read references/batch-notes-header.md and add it
# to the end of batch-notes.md with the Edit tool (the Write tool if the file is missing), never a
# shell redirect, which writes outside the working directory and prompts every time

# the two Monitors, started once at Stage 0b (change-only; the second fires on sustained only)
node ~/.claude/desk/bin/queue.mjs watch   # table + memory line at start, then only on a state or question change, not a stage step (--stages adds them; quiet: one line per changed ticket); every 90s, or --interval <s>
desk-env mem watch               # SUSTAINED-HIGH: avail=<x>G below <band>G for 5m with nothing heavy running
                                  # also WORKER-OOM; on Linux and macOS SWAP-GROWING; on Linux OOM-KILL, TMPFS-HIGH; on WSL VMMEM-HIGH;
                                  # each held by the pass for 10m, TMPFS-HIGH only while /tmp is over (concurrency-and-memory.md)

# waiting on one PR, under Monitor: one line, then exit (never a loop around gh pr checks / gh pr view)
node ~/.claude/desk/bin/pr-watch.mjs checks 123          # every check done: "none failed", or each failed check named
node ~/.claude/desk/bin/pr-watch.mjs head 123 <sha>      # the head moved off <sha>: the new sha
node ~/.claude/desk/bin/pr-watch.mjs merged 123          # merged or closed; waits on the mirror with mirror reads on, else every 60s, or --interval <s>

# apply the ladder — top-level field (a lowering leaves concurrency_by as it is)
node ~/.claude/desk/bin/queue.mjs set-batch concurrency=1
# a count the user asked for (0 pauses new spawns)
node ~/.claude/desk/bin/queue.mjs set-batch concurrency=4 concurrency_by=user
```

The keys above can be any of the three kinds: a tracker key, an §4 Other work id patterns id, or (Tracker `none`) `issue-<n>` or the slug stated at Stage 2.

With Tracker `jira`, an `issue-<n>` or slug from before the row changed is still one (`desk-env ticket-kind` says so): one this repo's batches hold, or an issue still open.

For an epic's batch, every command above takes `--batch <EPIC>` (*An epic as a batch*); without it
a command acts on the standing batch.

`pass.mjs` re-reads `concurrency` from the queue on every pass, so the ladder is applied by editing
that one field between passes: never by hand-spawning, and never by holding tickets out of the batch.

`node ~/.claude/desk/bin/usage-probe.mjs readings` prints each Claude login by name, with its 5-hour
and 7-day use and reset times, then any other window its reading carries (a model's own, the overage
one) under its own key.

On a computer with a Codex login, the same command then prints a Codex section: each Codex login by
name with its plan as its logs record it, its 5-hour use and reset (or that its plan has none), its
7-day use and reset, and when that reading was logged. It is read from the session logs in the
login's own folder (`codex-usage.mjs`), at no token cost, so a login with no recent call shows its
last reading; a window past its reset shows no reading.

`node ~/.claude/desk/bin/quota-calib.mjs run --login <name> --arm <name>=<model> [--arm …]` measures
how much of that login's weekly allowance each token type costs on each model, and writes the weights
to `quota-weights.json` in the usage dir. Only a person starts it, on a login nothing else is using,
within the bench cap (`docs/guide/benchmarks.md`, "Calibrating quota weights"). A pass, the
supervisor or a schedule never runs it, and it refuses to start inside one.

`node ~/.claude/desk/bin/go-usage.mjs readings` prints each OpenCode Go subscription by number and
name, with its account, plan and model, whether OpenCode refused its key, its 5-hour, 7-day and
monthly use and reset times, and why desk would start nothing on it, where it would not. The use is the allowance ledger's (`bench-quota.mjs`), the bench's and
live workers' own spend on the subscription's model against that model's monthly limit, so use of
the subscription outside desk is not counted; a subscription no run has spent shows no data.
