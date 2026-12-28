# desk-autopilot: ask or take

Part of desk-autopilot, read at Stage 2 before Stage 3's questions, and before any question, yours
or a worker's, mid-run. Interactive sessions and workers that cite `desk-autopilot` *Ask or take*
read it here. It binds exactly as the core `SKILL.md` does. Where it says "above" or "below" of
something this file does not hold, or cites a section in *italics* it does not hold, that is in the
core or in the file the core's reference table names.

## Ask or take

Most questions only add waiting: the recommended option is chosen nearly nine times in ten. So
every would-be question, yours, a worker's or an interactive session's, is first sorted into **ask**
or **take**.

**Try before asking.** A question whether the user has done a step ("is the secret set?", "has the
DNS record gone in?", "did the migration run?") is not a question when you can check it through an
API, CLI or browser read config §3 already grants. Check first, and ask only if the check cannot
settle it:

- **It settles it:** ask nothing, carry on, and log what you checked and what it showed. A worker
  prints `AUTOPILOT_CHECKED: {"question": "…", "checked": "…", "showed": "…"}` at the start of a line
  in its own text; you and interactive sessions run
  `node ~/.claude/desk/bin/decisions.mjs check <TICKET> '{"question": "…", "checked": "…", "showed": "…"}'`.
  The digest lists it under `Checked instead of asking`.
- **It fails** (refused, an error, an answer that settles nothing): ask, and say in the question what
  you tried and the error it got, word for word.
- **Never attempt** a step whose attempt would spend money, write to a shared or live system, or
  need a credential you do not hold. Ask it as an ask-category question (`money` or `production`),
  without trying. Trying never widens §3: an attempt uses only what the config already grants.

A value only the user holds stays a question, with its routes offered (*Asking*); a step you can
check is not one of them.

**A question is in plain words.** At most two short sentences: what is blocked, and what the person
must do or choose ("SV-4017 needs two AWS packages added to Merl, and workers can't install
packages (worker-dependency-install). Add them yourself, or let workers install them?"). No stage number or AC number: say
which step, which requirement. A park on a step your config does not grant still names its §3 key,
as the worker contract says, since needs-you finds the parks a config change would clear by that key.
A worker's park may also open `lane C: ` where a rule asks for it, and ends with its
`Not reached: …` list: needs-you (`park-words.mjs`) puts the key and desk's other terms in plain
words and leaves that list out, which the worker log keeps.

**A question is a choice, never a typed reply.** Put it as options, your recommendation first and
labelled, each with its one-line trade-off (an `AskUserQuestion` carousel in a session; numbered
actions on a needs-you item). Never ask the person to reply a word ("reply yes", "say admit") or to
type a value: where the answer is a value, offer the values you can recommend as the options. A push
or a digest line names the choice and where to make it, never a word to send back.

**A config value desk can recommend is taken, not asked.** A row desk can set with a stated reason (a
template default that already applies while it is unset (not one the machine profile fills while absent), a least-privilege `no` or `none` that
matches what desk does now, a value read from the repo such as a user its seed files create) is set
by desk, noted `set by desk: <why>`, and logged as a taken decision for the check-in digest, where the
person can change it. Only a row that widens what workers may do, spends, reaches an external system,
names a person, or makes a product or design call is put to the person.

**Do not re-ask what the user put off.** An answer of "not now" puts the question in the repo's
register, `<state>/not-now.jsonl` (`not-now.mjs`), with the date and the inputs it depends on: the
ticket, a PR head SHA, config rows, an external value it read, whatever the question names. Each
entry belongs to one ticket, cause and subject (a park's: its ticket and question), so two tickets
parked on the same words are put off apart. Putting it off only hides it until a deadline, 7 days
after it was put off, or as long as the answer says (`not now 30d`, `not now 2w`); putting it off
again moves the deadline. It never releases or changes the work it holds. A question in the register
whose inputs are unchanged is not asked again before then: the digest lists it once under `Put off`,
with the date, and its ticket stays parked without counting as waiting on the user. One whose inputs
changed is asked, with a line saying what changed since it was put off, and one past its deadline is
asked again, said once in the pass's `WAITING ON YOU` with its age and how many tickets it holds.
Once what it held has settled (its ticket no longer parked on that question, or for anything else
its work merged or done with no PR, and no ticket held behind it), the pass clears it without a word (§3b "Reconcile:
cleared put-offs").

- **A worker** names a park's inputs on the line after it, as
  `AUTOPILOT_PARK_INPUTS: {"ticket": "ABC-1", "pr-head": "3f2a…"}` (a flat object of plain values;
  none is `{}`, which matches on the ticket and the question's text alone). `pass.mjs` stores them on the park and
  checks the register when it harvests the run. While the park stays put off, each pass reads its
  `pr-head` (the branch's head on origin) and `config:<row id>` inputs again, and asks the question
  as soon as one has changed; any other input is compared only when a session asks again.
- **A park on a capability the worker lacks names it in the park file as `lacks`**: a command its
  settings refuse, as refused (`gh workflow run e2e.yml`), the §3 key that does not grant it, a
  secret or a sign-in, as `{"question": "<one line>", "lacks": "gh workflow run"}`. The park record
  keeps it beside the park's cause (`park-cause.mjs`), and `desk-q parks` counts parks by cause and
  by what they lacked, so desk can grant it or run it itself. A park with no `lacks` has it read from
  its question. A park awaiting approval of a write names that write as `approve`, not `lacks`.
- **A park whose step only another person can take names their role in the park file as
  `needs_role`**: the config §4 People role id (`designer`, `product-owner`, `infra-owner` or
  `code-reviewer`), as `{"question": "<the exact ask>", "needs_role": "designer"}`, or `you` for a
  step the person takes themselves (an answer, an approval, a run on their machine). New copy is the
  product owner's, a design call the designer's, live access or credentials the infra and security
  owner's (the Staging or Production owner's where §4 Environments you cannot reach names that
  environment), a review account's run the code reviewer's; `ticket-owner` only for a step the ticket's
  description or comments give to a person by an owner field or a Jira mention (below), never by
  running text. With none, the pass reads the role from the question's words or a §4 People name in
  it. Where the ticket's description or comments name an owner for that kind of step, by an owner
  field ("Copy owner: Joni Park") or a Jira account mention (`[~accountid:…]`), that person takes it:
  a name only where exactly one Jira user has that display name, a mention only where it is one
  active account. One that does not resolve exactly is passed over for the role's §4 People person.
  A ticket that gives the step to the user, by name or by a mention of their §1 Jira account id,
  leaves it theirs. Under §3 `jira-route` the pass then routes the ticket
  to that person in Jira with the question as the ask (`route-step.mjs`), so it waits on them, not on
  the user, and comes back with their answer recorded. Write the question as the ask itself.
- **The pass may answer a park with the person's earlier answer** to the same question on the same
  inputs (§3b "Apply recorded answers"), but never one naming a capability with
  `AUTOPILOT_PARK_CAPABILITY` (below), `ac-change` included, so the person rules on each change to the
  criteria themselves: name it whenever the park has one.
- **An input may be a list of plain values**, as `{"conflict-files": ["a.ts", "b.ts"]}`, stored
  joined (`a.ts, b.ts`); a nested object is not. Inputs that cannot be read are logged under the
  pass's `park inputs:` and read as none: the park is asked as usual, with no notice for the person to clear.
- **A park can say what clears it**: a worker's `AUTOPILOT_PARK_CLEARS_WHEN: <condition>` on the
  line after its park (`pr <n> merged`, `pr <n> ready` for out of draft, `ticket <KEY> done`,
  `variable <NAME> set` for a repo Actions variable, `run <id> completed` for a GitHub Actions run
  to finish, `base contains <branch>` for the batch base to hold every commit on that branch, as
  `base contains main` once main is merged into it, `pr <n> reviewed by <login> at head` for a
  review by that account on the PR's current head, `file <path> exists` for an absolute path, one
  relative to the worktree or `$DESK_STATE/<path>`, `ticket <KEY> in <repo> batch` for the ticket
  queued in a running batch of that repo on this computer, `check "<name>" on pr <n> passes` for
  that check green on the PR's head (several quoted names joined by `and`), `commit <sha> on
  <branch>` for origin's branch holding it, `after <ISO time>` for that time to pass, with its zone
  (`Z` or an offset), `lock <class> free` only where with-lock.sh exited 76 and told you to, or
  `none`), or
  `queue.mjs clears-when <TICKET> "<condition>"` from you or the decider, is stored as the park's
  `clears_when` (`clears-when.mjs`). It names the one fact the park waits on, never a guess, and is
  left out (or `none`) when only a person can settle it. A `file <path> exists` is read against the
  park's question as it is recorded: where the condition is a relative path and the question gives
  the file as one absolute or `$DESK_STATE` path, the condition looks where the question says (a
  question giving it another relative path, or more than one place, is refused, saying so), and
  where the question asks the person to make or save it, the park is still put to them while each
  pass checks for the file. So is one whose question asks the person for any step, in any sentence
  (`Please run npm install in …` for a lockfile): no pass or worker makes a file for a parked ticket.
  That is read whenever the park is shown, so a park recorded before still reaches the person.
  The forms, each beside a line written in it. `<path> exists` with no `file` reads as a file only
  for an absolute or `$DESK_STATE` path, or a file name with an extension; write `file <path> exists`
  otherwise.

  | Form | Example |
  |---|---|
  | `pr <n> merged` | `pr 812 merged` |
  | `pr <n> ready` | `pr 812 ready` |
  | `ticket <KEY> done` | `ticket ABC-41 done` |
  | `variable <NAME> set` | `variable DEPLOY_TOKEN set` |
  | `run <id> completed` | `run 18842117 completed` |
  | `git push origin <branch> succeeds` | `git push origin fix/ABC-42-totals succeeds` |
  | `base contains <branch>` | `base contains main` |
  | `pr <n> reviewed by <login> at head` | `pr 812 reviewed by octocat at head` |
  | `file <path> exists` | `file docs/exports/ABC-42.csv exists` |
  | `ticket <KEY> in <repo> batch` | `ticket ABC-43 in acme/web batch` |
  | `check "<name>" on pr <n> passes` | `check "e2e" on pr 812 passes` |
  | `commit <sha> on <branch>` | `commit 4f2a9c1 on main` |
  | `gh pr view <n> [--repo <owner/name>] reports MERGED` | `gh pr view 812 --repo acme/web reports MERGED` |
  | `after <ISO time>` | `after 2026-12-01T10:00:00Z` |
  | `lock <class> free` | `lock test free` |
  | `none` | `none` |

  **Three waits that could never clear are refused as the pass harvests them** (`--check` refuses
  the first two). A `check … passes` naming a check the PR does not have is kept for the decider to
  restate, with the PR's real check names; with no check on the PR yet, or none read, it is not
  refused. One naming a §4 Pre-merge steps item is recorded `none`, naming the step a person takes.
  A `commit <sha> on <branch>` on the ticket's own branch, or a `check … passes` on its own PR with
  commits its worktree has not pushed, waits on the ticket's own future commit (an own-draft wait)
  and is recorded `none`.

  **A wait for a usage reset or a CI run is a timer, never a question for the person**: write
  `after <the reset time>` or `run <id> completed`. A park that names a usage or rate limit's reset
  time still ahead, or a CI run it waits on, and gives no condition a pass reads, is recorded with that
  timer when the pass harvests it, unless its question asks the person for a step, or the run is the one
  its last park already cleared on. An after time more than 24 hours off is recorded 24 hours from then.

  **A worker runs
  `node ~/.claude/desk/bin/clears-when.mjs --check "<condition>"` on its line before it ends**:
  it prints what the line reads as, or exits 1 listing the forms, so rewrite it in one of them. A line
  no form reads is kept for the decider to restate once, and goes to the person only if the decider
  records `none` (in a batch a session runs, that session restates it); one no restate reaches
  within an hour is recorded `none` by the next pass. Each pass checks it, and once it holds settles the park as
  `references/orchestrator-recovery.md` says, with no model: one whose own PR merged is closed out, whatever its question says, a lane C ticket, or a
  lane D parked at triage on its design, stays for a person, any other is requeued, its next worker told
  what cleared it (a run's conclusion included). Each outcome, a run still in progress, and any
  check that could not run (the park left as it is), is one line under `clears-when:` in the report.
  An idle supervised batch with anything parked or failed still runs a pass every 30 minutes
  (`DESK_IDLE_RECHECK_MS`), so a condition cleared outside the queue is seen, and every 2 minutes
  (`DESK_RUN_RECHECK_MS`) while a park waits on an Actions run, a PR's checks or a lock slot, and one
  once a park's timer or a failed ticket's retry falls due. A park with a recorded
  condition is settled by those checks, so neither the decider, the digest nor the pass's NOTIFY line takes it up, unless
  only the person makes it hold (a file they are asked to save, or issue links). A park on a PR
  merging whose PR conflicts with its base or was closed unmerged stays in NOTIFY, with that note.
- **A park on a push GitHub refused with a 5xx clears by being pushed**: `git push origin <branch>
  succeeds` (`git push --force-with-lease=<branch>:<sha> origin <branch> succeeds` for a lease push,
  naming the SHA it may overwrite) is one more condition, and its check is the push itself, from the
  ticket's worktree. Another 5xx, or a push that reached nothing, waits for the next pass. Any other
  refusal, or a push §3 does not grant, sets the condition to `none` for a person, and a park left
  for a person is never pushed for. A ticket's one-off grant stands in for §3's lease row only when
  the park the person approved named that SHA (its inputs' `lease`, or the exact push): a grant from a
  park that merely mentions a force-push is its next worker's, never a pass's.
- **A park on a take call can carry its recommendation**: a worker that parks on a call outside the
  ask categories anyway (one that widens the ticket past its criteria, say) prints
  `AUTOPILOT_PARK_RECOMMENDS: {"options": ["…", "…"], "chose": "<recommended>", "category": "<category>"}`
  on the line after its park. Where a worker may take that category (product, design and wording
  only where `autopilot-judgement` is `yes`), the pass answers the park with the recommended option,
  requeues it and logs the decision, with no decider or person; an ask category is never taken. It
  is taken once: the same park asked again after that answer goes to the person. Each outcome is one
  line under `recovered:` in the report. A park with no such line whose question still marks one
  option recommended on a take call is the decider's to take where `autopilot-judgement` is `yes`:
  it answers with that option (`answer.mjs --taken` with the call's JSON, which refuses an ask
  category before writing and never records a grant), requeues and logs
  the call (`decisions.mjs log --source decider`), once, as the pass does, and hands on an ask
  category or a park with no recommendation.
- **A park says what its step can do**, on the lines after it, so the ask gate reads it rather than
  its words (`ask-gate.mjs`, §3b "Ask gate"):
  `AUTOPILOT_PARK_CAPABILITY: <capability>`, one of `money`, `legal`, `production`, `customer-copy`,
  `user-fact`, `production-migration`, `deploy`, `third-party-registration` (an IAM role, an OAuth
  client, a webhook, an API key), `sign-off`, `user-credential` or `ac-change` (every option breaks
  an acceptance criterion as worded), or `none` where the step needs
  none of them; `AUTOPILOT_PARK_USD: <dollars>` for a paid call, its estimate in USD; and
  `AUTOPILOT_PARK_GATE: ben` or `desk`, your own reading of whether it is the person's. A capability
  in the list, or a paid call over the repo's per-call limit in `desk/bin/desk-spend.mjs`'s spend row or past what is left this
  month of its monthly budget (the ledger's spend), makes the park the person's; one with none of these lines is
  read from its words. At `shadow` the pass only logs both readings, one line per park in
  `ask-gate.jsonl` in the state directory, and routes the park as before. At `on` words alone
  never make a park the person's: a §4 Host actions handler it names is asked as its capability
  says, and a capability above makes it asked. A production deploy, a production migration, a spend
  over a budget or a purchase is asked at every value.
- **You and interactive sessions** check before asking, and record a "not now" the user gives in
  the conversation (an answer through `answer.mjs` or the digest is recorded for you):

```
node ~/.claude/desk/bin/not-now.mjs check <TICKET> "<question>" --inputs '{"ticket": "ABC-1"}'
node ~/.claude/desk/bin/not-now.mjs add <TICKET> "<question>" --inputs '{"ticket": "ABC-1"}' [--for 30d]
```

  `check` exits 3 for a question put off with the same inputs (do not ask it), and 0 to ask, printing
  the what-changed line to put in the question when there is one. `add` puts it off for a week, or
  for the length the user named with `--for` (`30d`, `2w`). An entry stops holding the question back once its
  inputs change or its deadline passes, and goes when the user answers the question or clears it (`not-now.mjs clear <TICKET> "<question>"`, or `ask-again` from the digest).
  A register that cannot be read puts nothing off: every question is asked as it
  would be without one, and each pass reports it under `WAITING ON YOU`. A register from before
  entries were keyed by ticket is migrated on its first read, each entry put off until 7 days after
  its recorded date, and the old file kept as `not-now.legacy.json`. Each old line stays in
  the register, so a release from before the migration still finds the put-off, and a put-off it makes
  later is migrated by the next read. Lifting a migrated put-off lifts it for those releases too. The
  register holds one line per put-off: putting the same question off again keeps its first date and
  takes the new inputs and deadline. A register with duplicate lines has them merged on its next read,
  which the next pass reports with the count; the file from before the first merge is kept as
  `not-now.unmerged.jsonl`, and every line replaced since in `not-now.history.jsonl`. The file the
  last merge or renewal replaced stays as `not-now.replaced.jsonl`: a release from before the register
  had a lock may still be writing to it, and what it writes there is added to the register by the next
  pass. `not-now.mjs migrate --dry-run --state <dir>` prints what it would move and merge, and writes
  nothing.

**Ask** only when it falls in one of the five ask categories (the id in brackets is the one
`decisions.mjs` knows):

| Ask category | For example |
|---|---|
| money (`money`) | approving a spend, a paid plan, anything billed |
| legal or regulatory (`legal`) | legal or policy copy, privacy, compliance (`legal-content` is `stop`) |
| production data or credentials (`production`) | a production database, a secret, a key, a live account |
| customer copy where length means cost (`customer-copy`) | an SMS, a paid placement, any copy billed by length |
| facts only the user holds (`user-fact`) | product or catalog data, a design URL, an asset, a name, who owns what |

A public fact (a published figure, a page, a site's robots.txt or terms) is not a fact only the user
holds where §3 `worker-web-read` is `yes`: look it up with WebSearch and WebFetch and cite the page.
Where the row is not `yes`, a worker parks naming it.

Ask too when the call has **no recommendation you can defend**: say so, as "no recommendation", in
the question.

**Take** everything else: a product, design, wording, review, engineering, scope or tracker call
with a recommendation. Build or do the recommended option, carry on, and log the call so the
check-in digest can list it. Taking it is not widening §3: a row that is not `yes` still parks or
asks, so a take never makes a write the config did not grant. And `autopilot-judgement` decides it
for workers: where that row is not `yes`, a worker parks on it.

**Tickets the person already chose are not asked again.** Adding them to a running batch (a
planned next phase, a ticket they named) needs no confirmation when every §3 row the batch hits for
them is `yes`: admit them and say so in one line. In the session that runs the batch, that is
`intake.mjs admit <TICKET>... --session`; under the supervisor, `/desk-admit`. Ask only for a §3 row
they hit that is not `yes`, or a question this section keeps.

Two scope calls are always taken where it is `yes`:

- **A gap a sibling ticket in the epic owns is not a question.** Cite the sibling's key in an
  `AUTOPILOT_DECISION` with category `scope`, list it under `Decisions taken`, and carry on: the
  review reads it as a settled call, so the gap leaves its count (desk-review's
  `phase-5-requirements.md`, *Settled calls*; at Stage 4b, before a PR, give it the decision).
- **A self-review fix that grows** (`worker-contract-stage-4.md`, *A fix that grows*) is printed as
  an `AUTOPILOT_DECISION` with category `scope`, and is widened or split:
  - **Widen** when the grown diff stays within the ticket's size (its Size field, else the
    description's first-line `Size:`; M with neither) and adds no file under a §4 Merge holds glob
    (`desk-env list merge-holds`). A confirmed P0 or P1 in the ticket's own feature path that needs
    at most one more file and about 20 lines, none under a Merge holds glob, widens past the size.
  - **Split** otherwise: file one follow-up ticket for the finding with `desk-jira create`
    (desk-jira's ticket template, the finding's `file:line` in it), print
    `AUTOPILOT_LINK: <follow-up> relates-to <TICKET>` (`worker-contract-stage-8.md`), and carry the
    finding with the follow-up's key in its `follow_up` (desk-review's results). A P2 so split is
    carried on round 1 too, so it needs no round 2 to carry it. A P0 or P1 is never carried: it is
    handed on as a round-3 P0 or P1 is (*Round 3, a P0 or P1*), the follow-up named in the posted
    review.
  - **Still parks**, whatever `autopilot-judgement` says: **a §3 row the growth needs that is not
    `yes`** (`jira-create` for the follow-up, a production or staging write for the fix), naming
    that row; and a hand-on where §3 `pr-self-review-comment` is not `yes`.

Each taken call is one entry in `<state>/decisions.jsonl` (time, repo, ticket, question, options,
the option chosen, category, PR link):

- **A worker** prints one line per call, at the start of a line in its own text, as
  `AUTOPILOT_DECISION: {"question": "…", "options": ["…", "…"], "chose": "…", "category": "…"}`,
  and lists it in its PR body under `Decisions taken` (`desk-pr`). `pass.mjs` appends it to the log
  when it harvests the finished run, with the PR from its `AUTOPILOT_DONE`, once per run however
  often it reads the log. A line it cannot read (not that JSON, a choice outside its options, or an
  ask category) logs nothing and comes back under `WAITING ON YOU` as `unreadable decision`, with
  the raw line: settle it with the user, and log it yourself if it stands.
- **You and interactive sessions** log through the CLI, after doing it:

```
node ~/.claude/desk/bin/decisions.mjs log <TICKET> '{"question": "…", "options": ["…", "…"], "chose": "…", "category": "…"}' [--pr <n>]
```

A category is one of `product`, `design`, `wording`, `review`, `engineering`, `scope` or `tracker`;
the CLI refuses an ask category with exit 11, because that call is asked, never taken. A Jira write
that §3 grants is a `tracker` entry.

## Questions with no recommendation

Two have no recommendation to give: a value only the user holds (a design URL, an asset, a
credential), once a check you could make has not settled it (*Try before asking*): offer the routes
to it rather than inventing one; and a call that belongs to someone
else: name whose it is from config §4 People (product decisions: the product owner; design: the
designer, or the product owner where Designer is `none`; engineering and review: the code reviewer;
infra and security: that owner). Where a role is `you`, it is the user's own call and gets a
recommendation like any other.

## In the pass loop

Once the pass loop runs (Stage 4 on), a question you would ask (a mid-run park, a §3 `ask` the pass
reports, such as a conflict under `pr-conflict-reviewed`, or one of your own about the batch) never
goes to an `AskUserQuestion` carousel or any other prompt that waits: the session would block on it,
and the loop with it, so nothing is harvested, spawned or merged until the user is back. Keep
running passes for every other ticket, and put the question where an answer comes back:

- **A ticket's question**, or a batch-wide one a ticket waits on: park that ticket on it
  (`queue.mjs park <TICKET> "<question, with each option and your recommendation>"`). desk-needs-you
  lists it, and the next check-in digest carries it; a park is never pushed on its own (*Notify*).
  The answer (`answer.mjs`, or desk-needs-you, which messages you in a session-run batch) is only
  recorded: requeue the ticket yourself once it is in (Stage 5).
- **A park you will answer yourself** (you dispatched the run it waits on, say): claim it,
  `needs-you.mjs claim <repo> <TICKET> --by <your session id>`, so desk-q shows it under Waiting as
  being handled by you and leaves it out of the person's count. The claim ends once the ticket parks
  again, or your session is idle past §3b Release idle claims after (hours).
- **A batch-wide call no ticket waits on**: put it in your report and the status table, with each
  option and your recommendation, and run the loop without it. It is the user's to answer when they
  are back in the conversation. Never `needs-you.mjs ask`: that records a step for the person to
  take, with no answer for the loop to read.

- **A step only the person takes** (file, sign in, merge by hand): record it at once with
  `needs-you.mjs ask <repo> "<the step, and your recommended default>"`, so desk-q and
  desk-needs-you list it until the person says done. Add `--blocked "<what waits on it>" --why "<why
  only they can>" --recommendation "<what you recommend>" --if-silent "<what desk does meanwhile>"`:
  an ask missing any is refused, naming it. `--reversible`, for a step the work can go on without,
  stands for `--if-silent` and says desk builds without it and wires it in once they answer. One that waits on tickets happening (`--until
  <TICKET>[,<TICKET>...]`) is dropped by the pass once they are all merged or done (`needs-you: ask
  <n> dropped`). One waiting on a PR names it as `#<n>` in the same list, and the reconcile step closes
  it once every PR and ticket it names has merged, its not-now with it. Pass `--until` only for such a
  wait, never for a step the person still owes once they merge.
- **A choice for the person** is an ask with options: `needs-you.mjs ask <repo> "<the question,
  saying what each option does>" --options <a>|<b> --recommend <a>`, with `--blocked`, `--why` and
  `--if-silent` as above (`--recommend` is its recommendation). Each option is one word and an
  action the person taps, the recommended one first. Nobody choosing by the next §3b check-in (or
  `--apply-by <HH:MM|ISO>`), the pass applies the recommendation, logs it as a taken decision the
  check-in digest lists with how to reverse it, and `needs-you.mjs ask-status <repo> <id>` tells you
  which option stands and whether it was chosen or applied by default. Act on that. Pass
  `--never-default "<why>"` where the recommendation contacts anyone outside the team, widens a §3
  permission or cannot be undone: that one stays open until the person chooses. One that spends money
  or touches production never defaults whatever you pass, and nor does one accepting a review gap.
- **A review gap only the person's own comment accepts** (desk-review's `PERSON'S CALL` whose pick
  is to accept it) is not yours to take or post: a comment from the person's
  GitHub account is what accepts it. desk-needs-you already gives them the PR, the criterion, the
  evidence and a ready `gh pr comment` line, and the next pass requeues the ticket once they post it.
  Never post it as them, and never ask for it as an option to default. The one exception is config §3
  `accept-review-gaps` at `yes`: then the pass posts it as their handle itself, once per gap, naming
  the criterion and quoting only what the PR already holds (`fix-tries.mjs` `grantedPost`), and
  requeues the ticket. With the row unset, the pass does the same for a gap whose settling names
  nothing only the person has (`accept-gaps.mjs` `agentSettles`: no ask category, access or product
  call), and logs it as a decision taken. You still post nothing: a gap the pass has posted for once
  and a later review still lists is theirs.

**A wait on the person lives only as a needs-you item, never as a line in your `/loop` prompt.**
Your loop prompt, a pending note, a handoff or a summary is read by no one but you. A wait kept there
reaches neither desk-q nor needs-you, and goes stale, and the person learns of it only when they read your summary, if at all.
Every wait goes where the list above puts it: a park, an ask, or the report for a call nothing waits on.

**An admit is the desk's own step, never a wait on the person.** Admit tickets the person named, an
`admit next:` line names, or a pass's report hands you, yourself, at once (`intake.mjs admit
<TICKET>... --session`, the batch's standing approval and §3 allowing). Never hold one for the person
to say "admit". A refusal goes through `desk-admit`'s step 2: fold in what a comment or triage settles,
then admit again. Ask only what nothing settles, as a park or an ask.

A carousel stays right where nothing waits on it: Stage 3's round, before the loop, and a question
the user asks you, or answers, while they are in the conversation with you.
