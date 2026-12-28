# desk-cleanup step 3: Branches

Read at the start of step 3. The two-signal gate it runs is step 2's, already read. The config,
ownership, the order, the precondition, what is never touched, the confirmation and the red flags every step shares are in
`../SKILL.md`, already loaded.

## 3. Local branches with no worktree — report, don't delete

**Reported and left alone.** Deleting them was tried and dropped; the reasoning is
here so it isn't relitigated every run.

Still run the two-signal gate and record each tip SHA — the report says which branches have fully
landed. Then stop.

Why not delete:

- **`git branch -d` refuses most of them.** Its "fully merged" test is ancestry against HEAD and the
  upstream, and a squash or rebase merge leaves no ancestry. Most honest reports read "PR MERGED,
  squash confirmed" or "PR MERGED, second signal unavailable".
- **The only route past that is `git branch -D`**, which overrides a git refusal. See Red flags.
- **There is nothing to reclaim.** A branch is a ref holding one SHA; the disk win is worktrees.
- **Leaving them is riskless and useful.** After a squash they are the only place the individual
  commits still exist.
- **They mislead nothing.** They follow §5 Branch names, and where §4 Repo merge settings has
  `delete_branch_on_merge` on, GitHub already deleted the remotes, so they never show in
  `git branch -r`.

If the user explicitly asks for them gone, that is their call **only if config §3 `branch-delete`
is `yes` or `ask`** — then `git branch -D <branch>`, with the tip SHAs already in the report
so `git branch <name> <sha>` restores any of them. `no` or `TODO` means say it is disabled and offer
`/desk-setup`.

## 3b. Design refs on origin — delete once finished

Design snapshots live on `refs/desk/designs/<FOLDER>` on origin, one ref per design. The autopilot
pass deletes the ones a batch's tickets use, but only at config §3 `branch-delete` `yes`. This step
takes the rest: refs whose `source.json` tickets are in no batch of this repo, archived ones included,
and, at `ask`, the ones a batch's tickets use too. Read them with

```bash
node ~/.claude/desk/bin/design-refs.mjs cleanup
```

It fetches origin's design refs and prints one TSV row per ref this step takes:
`<delete|keep> <ref> <final commit sha> <tickets> <why>`. A ref is `delete` once every ticket it lists
finished more than 14 days ago and Jira finds no open ticket in §4 Jira project linking its artifact. A
ticket a batch merged finished when its code reached the default branch, with no revert there since; any
other, when Jira shows it Done (merged, or closed without a merge). Anything else is `keep`, with the
ticket or the error that kept it. Each `delete` row goes in the plan under `design refs` with its final
commit sha.

Once the plan is approved, and **only if config §3 `branch-delete` is `yes` or `ask`**, run it again
with `--apply` and each approved row as `<ref>:<sha>`:

```bash
node ~/.claude/desk/bin/design-refs.mjs cleanup --apply refs/desk/designs/<FOLDER>:<sha> [...]
```

It deletes only those refs, each pinned to the sha the plan showed and only while it is still due, then
this clone's copy of the ref and each worktree's unpacked copy of the design. It prints
`deleted <ref> <sha> …` per ref (`left` with the reason where one could not go, such as a ref
republished since the plan, or one that became due since and is not in it), and logs each in the
repo's `design-refs.jsonl`. At any other value it deletes nothing and says so: put the rows under
`skipped`.
