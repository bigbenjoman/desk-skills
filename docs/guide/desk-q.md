# desk-q

<img src="../images/desk-q-repo.png" alt="desk-q queue for one repo: tickets grouped as running, ready, merging, waiting and needs you, with start and ship times" width="900">

`desk-q` is a full-screen terminal view of every autopilot queue on the computer. It reads the queues
straight from their files and changes nothing unless you ask it to (reorder a ticket, change the worker
count, switch a supervisor, answer a needs-you item, requeue, park, drop or admit a ticket), so it is fast and safe to leave open.

Press `?` on any screen for every action desk-q takes and its key, grouped by what it acts on: a
ticket, a repo, this computer or a setting. `?` or `esc` closes the list.

On a Queue or a ticket's screen, `n` answers the selected needs-you item without leaving desk-q. It
shows the same options `/desk-needs-you` gives, numbered. An open question opens a line where you
type the answer, and `tab` switches between that line and the options. Your choice is recorded by
the same `needs-you.mjs record` the skill uses, logged as yours.

On a Queue or a ticket's screen, a key acts on the selected ticket through desk's own `queue.mjs`,
then shows what it printed and the ticket's new state:

| Key | Does |
|---|---|
| `r` | requeue it |
| `p` | park it, on the question you type |
| `u` | resume it: a capacity hold is released, a park requeued |
| `x` | drop it from its batch, after you confirm |
| `m` | move it to another batch of the repo, after you confirm |
| `e` | set its levers, priority or notes, and show the value read back |

On a repo's Queue, `i` admits tickets: type their keys, `tab` to put them at the front, and `enter`
runs `intake.mjs admit` in the background with its progress shown as it goes.

`k` on a check after merge starts the claim command after `:`. Type a session id or a person's name and
press Enter, and desk-q shows the claim it reads back. On a repo's Queue, `s` installs the repo's
supervisor and this computer's GitHub mirror where they are missing. If the install fails, desk-q shows
the error and the command to retry. On What's new, `e` starts the command that sets the selected
setting, for you to finish with its value. `desk-env` checks each value against its row's form before
it writes, and keeps the file's previous copy.

When work is stuck, the `Unblock` line on Home and on a repo's Queue says how many roots hold the
blocked tickets, which one to clear first and what that frees. Press `w` on a repo's own screen, or
click the line, to open that repo's map in the browser: the roots in the order to clear them, who acts
on each, what has cleared today, and every held ticket with the root that holds it. Each supervisor
tick rebuilds the maps when something has changed. If a build fails, the page keeps the last good map
and says so. On Home, `w` still shows the Timeline. In a Claude session, `/desk-unblock-map` opens the
same map and prints its headline and path.

| Tab | Shows |
|---|---|
| **Queue** | Each repo's unfinished tickets, grouped by state, in spawn order |
| **Timeline** | A bar per ticket from when it starts to when it should ship, with a bar per epic first |
| **By day** | Tickets grouped by the day they are forecast to ship |
| **Epics** | Each epic and the state of its children |
| **Costs** | This month's charges per repo and supplier (GitHub, Vercel, AWS…) |
| **Usage** | Every Claude and Codex login on the computer, its plan and how much is used |
| **What's new** | The behaviour settings shipped since you last looked, then every setting with its value in each repo and where it comes from; `o` switches the selected one on or off, in your machine profile or, on a repo's row, in that repo's config |

```bash
desk-q                          # every batch; arrow keys, Enter, Esc, 1-7 for tabs
desk-q whats-new                # What's new as plain text; `desk-q whats-new on <setting>` turns one on
desk-q storefront               # one repo, by any unique prefix of its name
desk-q storefront top ABC-763   # move a ticket to the front of the spawn order
desk-q storefront workers 4     # change the batch's worker count
desk-q resolve storefront ABC-770 resume "use the short copy"   # answer a needs-you item
desk-q storefront claim follow:ABC-761 avi   # claim a check after merge for a session or a person
desk-q storefront supervisor install         # install the supervisor and the GitHub mirror
desk-q storefront set merge-method squash    # change one row of the repo's config, keeping config.md.bak
desk-q machine set release-channel=early     # set a value in this computer's machine profile
desk-q --plain                  # plain text, for pipes
desk-q --json home              # the same figures as JSON, for scripts
desk-q --json unblock storefront   # what holds its blocked tickets, what each root frees, who acts, in what order
desk-q --profile home           # how long a view takes to build, and its slowest functions
```

desk-q opens on the screen it last showed, cut to fit if the terminal has changed size, then fills in.
The slow answers (git, the supervisor's state, the Claude session registry) are read in the background
and the screen redraws as they arrive, so a key press never waits on them. The files a screen reads
are read once each time the queues are reread, so changing view, tab or row draws from what desk-q
already holds, and a view you have seen draws at once. Started on one repo (`desk-q storefront`), it
holds only that repo: the first time you leave it (esc to home, or Costs, Usage or What's new) the
screen says `Reading the queues…` for a moment while it reads the rest. A change you make from the
screen (a subscription's default, a setting switched on) is read back before the screen says it is
saved. To make that possible it keeps one file,
`~/.desk-autopilot/machine/desk-q-start.json`, holding that last screen and the commands each view
asked. git's answers about fixed commits (the merge-base of two commits, whether a commit is fetched)
never change, so every desk process shares them in `~/.desk-autopilot/machine/git-answers.json` and
asks git each one once while it is among the newest 5000 kept. How each finished triage ended and the
listings of old log folders are kept the same way, in `seen-triage-ends.json` and
`seen-old-log-folders.json` beside it: a file is read again once it changes, an old log folder is
checked in full again after 10 minutes, and deleting either file only makes the next start slower. If a screen is slow, `desk-q --profile <view>` (`home`, a repo, `<repo> show <KEY>`, or
`--json home`) builds the view and lists the functions it spent the most time in.

## More screens

<img src="../images/desk-q-overview.png" alt="desk-q home screen: three repos with batches, tickets running, ready, merging and needing you, worker capacity, and Claude and Codex usage bars" width="900">

<img src="../images/desk-q-timeline.png" alt="desk-q Timeline: a bar per ticket from start to forecast ship time, with check-in markers" width="900">

<img src="../images/desk-q-usage.png" alt="desk-q Usage: each Claude and Codex login with its plan and 5-hour and 7-day use, and which login each repo runs on" width="760">
