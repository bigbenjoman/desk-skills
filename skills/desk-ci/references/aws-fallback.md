# desk-ci: aws-fallback

Read before `aws-fallback status` or `off`, or when an `AWS fallback on for` issue the watchdog opened comes
up, or for desk-skills' CI overflow onto AWS (*Overflow*, below), and no other step's file with it. The overview, the placement rule and the red flags every
command shares are in `../SKILL.md`, already loaded.

## aws-fallback

A repo whose CI runs on its own AWS runners reads the repo variable `DESK_AWS_FALLBACK` in every AWS
job's `runs-on`: at `on`, those jobs run on GitHub-hosted runners instead. When the AWS runners stop
taking jobs (a broken stack, a quota, an AWS outage), the watchdog turns it on, and only the user
turns it off.

**The watchdog** runs every 10 minutes in `Sophos-Education/studia-ops`, whose
`.github/workflows/aws-fallback-watch.yml` calls desk-skills' workflow of that name (below).
desk-skills no longer runs it on a schedule, only when dispatched by hand. For
each repo in the home's variable `DESK_AWS_WATCHED_REPOS` (comma-separated `owner/name`) it reads
the AWS runner labels the repo's `.github/desk-ci.yml` declares (*A repo's AWS runners*, in
`../SKILL.md`) at its default branch, then:

| The repo | The watchdog |
|---|---|
| a job queued on a declared label for over 15 minutes | sets `DESK_AWS_FALLBACK` to `on`, opens an issue `AWS fallback on for <repo>` in the repo running the watch naming the repo, the time and the oldest queued job, then cancels every run with a job queued on a declared label and re-runs its cancelled jobs (only those, so a job that passed does not run twice); a comment on the issue names any run not re-run, to cancel and re-run by hand |
| every job on a declared label started within 15 minutes | changes nothing |
| its fallback already on | leaves it on and opens no second issue; it opens one only when none was opened since the fallback went on (the first failed to open, or someone turned it on by hand) |
| declares no AWS runner labels | changes nothing |
| its `.github/desk-ci.yml` cannot be read (no file, or an API error) | changes nothing, names the repo and the error in the run's log, and fails the run once every repo is checked |
| a run's jobs cannot be read because GitHub answered a 5xx or cut the reply short, three tries running | changes nothing, logs the repo `unchecked` naming the run, and does not fail the run on that account |

Every read of a watched repo that GitHub answers with a 5xx, or with a reply that is not JSON, is
tried twice more, 2 and then 4 seconds later, before it counts as failed.

It reads each watched repo with an installation token of the read-only `desk-mirror-reader` GitHub
App (secrets `DESK_GH_APP_ID` and `DESK_GH_APP_PRIVATE_KEY`), which the workflow mints in
one step per owner. All its secrets are those of the repo running it: studia-ops' on the schedule,
desk-skills' on a hand dispatch there. A repo whose owner has no such step, or whose token could not be minted (the App
is not installed there, or the secrets are wrong), is logged as unchecked and fails the run once every
other repo is checked. It writes (the fallback variable, the cancels and re-runs) only with the
secret `DESK_AWS_FALLBACK_TOKEN`, a fine-grained token with Variables and Actions write on
each watched repo. With no such secret the run fails and changes nothing. Watching a repo of a new
owner means installing the App there and adding that owner's step to the workflow.

### Running it from the watched org's own repo

The watch runs from a repo in the org it watches, on that org's runners, so it takes no
desk-skills runner slots: `Sophos-Education/studia-ops` is that repo today. A home needs:

- **A caller workflow named `.github/workflows/aws-fallback-watch.yml`**, the name `status` reads
  for the watchdog's last run:

  ```yaml
  name: aws fallback watch
  on:
    schedule:
      - cron: '*/10 * * * *'
    workflow_dispatch:
  permissions:
    contents: read
  jobs:
    watch:
      permissions:
        contents: read
        issues: write
      uses: bigbenjoman/desk-skills/.github/workflows/aws-fallback-watch.yml@main
      with:
        watched-repos: ${{ vars.DESK_AWS_WATCHED_REPOS }}
      secrets:
        DESK_GH_APP_ID: ${{ secrets.DESK_GH_APP_ID }}
        DESK_GH_APP_PRIVATE_KEY: ${{ secrets.DESK_GH_APP_PRIVATE_KEY }}
        DESK_AWS_FALLBACK_TOKEN: ${{ secrets.DESK_AWS_FALLBACK_TOKEN }}
  ```

  The called workflow checks out desk-skills' default branch and runs its `aws-fallback.mjs`. The
  org's Actions policy must allow workflows from `bigbenjoman/desk-skills`.
- **Three secrets**, the same as desk-skills': `DESK_GH_APP_ID` and `DESK_GH_APP_PRIVATE_KEY` for
  the `desk-mirror-reader` App (installed on the watched org), and `DESK_AWS_FALLBACK_TOKEN`, the
  fine-grained token with Variables and Actions write on each watched repo.
- **The variable `DESK_AWS_WATCHED_REPOS`**, comma-separated `owner/name`, which the caller passes
  as the `watched-repos` input.

The issue `AWS fallback on for <repo>` then opens in the calling repo, with `issues: write` from the
caller's job. Watching a repo of an owner the called workflow has no token step for still means
adding that step in desk-skills.

Then set this repo's §4 AWS fallback watch home (`desk-env get aws-watch-home`) to the calling repo,
so `status` reads its `DESK_AWS_WATCHED_REPOS` and its watchdog's runs. Unset, `status` reads
desk-skills, which has no scheduled runs, and says so. A hand dispatch in desk-skills watches desk-skills'
own `DESK_AWS_WATCHED_REPOS`: a repo both watch gets a second issue from an outage it finds.

**Status and off** run from the user's machine with their own `gh` login:

```bash
node ~/.claude/desk/bin/desk-ci.mjs aws-fallback status [--repo owner/name]
node ~/.claude/desk/bin/desk-ci.mjs aws-fallback off --repo owner/name
```

`status` prints, for the named repo or every repo the watchdog watches, whether its fallback is on and
since when (the variable's last update), then when the watchdog last ran in its home (§4 AWS
fallback watch home, else desk-skills) and how it ended. `off`
deletes the repo's `DESK_AWS_FALLBACK` and reads it back, so its next runs queue for its AWS runners
again; if they still do not start, the watchdog turns it on again and opens a new issue.

Run `off` only when the user says to: whether the AWS runners work again is theirs to say. Nothing
moves a repo back to AWS on its own.

## Overflow: desk-skills' own CI onto AWS while hosted jobs queue

The other way round, for desk-skills alone. Its GitHub-hosted runners are free (a public repo) but
capped by the plan's concurrent jobs, so when they queue, `tests.yml` and `base-tests.yml` run on the
AWS label its `.github/desk-ci.yml` declares (`studia-linux-arm64-4cpu`, 4 vCPU like the hosted
runner its shards are tuned on). Every job of both has the same `runs-on` expression: the AWS label
while the repo variable `DESK_CI_OVERFLOW` is `on` or the pull request is labelled `ci:aws`, and
GitHub-hosted otherwise. A pull request from a fork, a Dependabot run (as actor or as the PR's author)
and any run while `DESK_AWS_FALLBACK` is on stay hosted. Job names do not change, so the required
`tests` check is the same on either runner. The label is read from the pull request's event, so a
`ci:aws` added after the last push takes effect on the next one. A fork can edit the workflow, so the
expression is not the guard: the AWS runners' provider refuses a fork's or Dependabot's job itself.

**The overflow check** is `.github/workflows/ci-overflow.yml`, every 10 minutes, running
`node desk/bin/aws-fallback.mjs overflow` on the AWS label itself, outside the hosted pool it
measures:

| desk-skills | The check |
|---|---|
| overflow off, a job queued on a GitHub-hosted `ubuntu-*` label for over 10 minutes, and at least 6 such jobs queued | sets `DESK_CI_OVERFLOW` to `on`, then cancels each `tests.yml` or `base-tests.yml` run with a hosted job queued and no job started, and re-runs its cancelled jobs, so they pick the AWS label. A run with a job already going is left: cancelling it would lose that job's work. Every run it cancels is saved before the first cancel, and it waits at most 5 minutes in all for the cancels to finish, so a check its job's 10-minute timeout ends loses none. A run still finishing its cancel after a minute (its `tests` job runs `always()`), or once those 5 minutes are spent, stays saved, and each later check re-runs it once it has finished, unless a newer run on its branch has replaced it |
| overflow on, and no job on any label queued over 3 minutes (an AWS runner takes a minute or two to boot) | records when that began, and turns overflow off once it has lasted 30 minutes |
| overflow on, and the day's AWS minutes (UTC) over the cap | turns overflow off and opens an issue `CI overflow off for <repo>: over the daily AWS cap on <day>` |
| overflow off and over the cap | leaves it off, whatever queues, until the next UTC day |
| `DESK_AWS_FALLBACK` on | runs on a GitHub-hosted runner, since the AWS label is not serving, and only re-runs the runs an earlier check saved; nothing else changes |

macOS jobs queue on their own 5-job limit, which AWS does not relieve, so they never trigger it. The
cap is the repo variable `DESK_CI_OVERFLOW_CAP` in minutes a day (default 10,000, about $37 on
m7g.xlarge). The minutes are the AWS jobs' run time in the runs of `tests.yml`, `base-tests.yml` and
`ci-overflow.yml` created since the day before, each job counted once and only within the day; a
completed run is read once per attempt, and the repo variable `DESK_CI_OVERFLOW_STATE` keeps those
counts, when the queue drained and the cancelled runs still to re-run (losing it costs a re-read, and
any such run is left to re-run by hand). Job time is not the
instance's: boot and idle time are on the AWS bill but not in the count. A `ci:aws` pull request still
runs on AWS over the cap.

It runs only while the repo variable `DESK_CI_OVERFLOW_WATCH` is `on`. Before that it would queue on
a label no runner takes. Setting it up:

1. The AWS label exists for desk-skills, and its runners refuse forks and Dependabot (studia-web's
   `packages/ci-runners`), with the runner App installed on `bigbenjoman`.
2. desk-skills' fork pull request approval is `all_external_contributors`.
3. The secret `DESK_CI_OVERFLOW_TOKEN`: a fine-grained token with Variables and Actions write on
   desk-skills alone. The check reads runs and opens its issue with the workflow's own token.
4. desk-skills is in `DESK_AWS_WATCHED_REPOS`, so the watchdog above turns its fallback on if the AWS
   label stops taking jobs, which also stops the check and sends overflow back to hosted runners.
5. A pull request labelled `ci:aws` passes on the AWS label, then `DESK_CI_OVERFLOW_WATCH` is set to `on`.
