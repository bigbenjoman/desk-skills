# What's new and graduation

Read from §2 of `desk-update`, on every run, inside a configured repo or not.

## What's new

```bash
node ~/.claude/desk/bin/desk-q.mjs whats-new     # the behaviour settings shipped since desk-q's What's new
                                                 # view was last opened, as a table: SETTING, WHAT IT DOES,
                                                 # SHIPPED and HERE (its value and where it comes from)
```

It is the same list desk-q's What's new view (7) shows above every setting, and printing it records
nothing, so the view still lists them. HERE reads a machine setting's value on this computer, as `on (machine profile)` or
`off (default)`, and a repo setting's in each configured repo, as `on in all repos (repo config)` or
`on in <repo> (repo config); off in <repo> (default)`, the same values `desk-env diff` prints in each
repo. Report each row as one `NEW` line in §2's table, with what it does and its HERE text:

```
NEW           <setting>  <what it does> (shipped <day>; here: <HERE>)
```

`Nothing new since you last looked, on <day>.` is one `ok` line: `ok  what's new: nothing since <day>`.

In §3's question, each `NEW` row that reads `off` here, in any repo, is one option, `Turn on <setting>`, never part
of "All outdated": it changes how desk behaves on this computer, so the user picks it on its own.
For each one chosen:

```bash
node ~/.claude/desk/bin/desk-q.mjs whats-new on <setting>
```

It writes the setting `on` in this computer's machine profile through `desk-env machine set`, which
keeps the previous file as `.bak`, reads the value back from the file and marks the setting seen.
Report the line it prints. A repo setting written there holds for every repo whose config leaves the
row unset; a repo that sets it keeps its own value. To turn one on in one repo only, the table's foot
names its row (`§3b Borrow idle workers`) to edit in that repo's config. A `Not turned on:` line is
reported as it is, never retried another way.

## Graduation

A new behaviour setting (`isNew: true`, shipped off) that has read on for 7 days on an early-channel
computer, with no desk-skills issue labelled `serious` whose body names it, is due to be on by
default. Run on every computer; only an early one records or lists anything:

```bash
git -C "$D" remote get-url origin                                        # its owner/name, as for vendor-prs
node ~/.claude/desk/bin/graduation.mjs check --repo <owner/name>         # records today's values, then lists
```

`check` records first, in `<desk home>/behaviour-on.json`, the day each new setting first read on
here and the day it last did; a setting read off loses its entry. The supervisor also records once a
day (`graduation.mjs daily`) and opens each due PR itself, so a `GRADUATE` line may already have its PR:
`open` then names it. Each `GRADUATE` line is due; each `HELD` line is on here but not due yet, and
says why. Exit 3 means the serious issues could not be
read: report its line, and offer nothing.

```
GRADUATE      <setting>  on since <day> (<n> days) on <host>; no serious issue names it
HELD          <setting>  <why>
```

In §3's question, each `GRADUATE` line is one option, `Open the PR making <setting> on by default`,
never part of "All outdated". Choosing it is the user's yes to the push. For each one chosen:

```bash
node ~/.claude/desk/bin/graduation.mjs open <setting> --root "$D" --repo <owner/name>
```

It cuts `feat/graduate-<setting>` from `origin/main` in a worktree of its own (the checkout's branch
and files are left alone), flips the registry row to `default: 'on'` and `isNew: false`, adds the
CHANGELOG line, commits, pushes that branch and opens the PR with the `behaviour-change` label and a
body naming the evidence. Report the PR URL. The branch an earlier open left here, with only its own
flip commit, is made again; one on origin with no PR gets its PR. A branch with a PR, one here holding
commits the open did not make, a setting no longer due, or a dirty checkout makes nothing: report its
line. A machine or repo that set the
setting where it lives keeps that value after the PR merges.
