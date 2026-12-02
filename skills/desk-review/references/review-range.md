# desk-review: the range a round from round 2 reads

Read on round 2 and above, before Phase 3 dispatches the finders. The config, the bar, every seat's
prompt, the round rules and the verdict are in `../SKILL.md`, already loaded.

**`since` comes from `bin/review-range.mjs`, never worked out by hand**, run in the checkout holding
`HEAD` (a PR's detached worktree) after `git fetch --quiet origin <base>`:

```bash
node ~/.agents/skills/desk-review/bin/review-range.mjs <previous round's reviewed SHA> --base origin/<base> [--partial]
```

`$DESK_SKILLS_DIR` goes in place of `~/.agents/skills` where set. It prints
`{"since": …, "kind": …, "why": …}`. `since` goes in the results file as it is, and `{"kind", "why"}`
as `range`, which the heading and a `Range read:` line under it name, so a reader tells a narrowed
round from a full one. Pass `--partial` when the previous verdict was partial (`partial` non-zero: a
file the oversized cap skipped or a seat that died): a fix range never reads what that round missed,
so this round reads the whole branch. The kinds:

- **`fix`**: the branch only grew since the previous head, so `since` is that head.
- **`rebase`**: the branch was rebased, and its first commits are the same patches (`git patch-id
  --verbatim`, whitespace included), in the same order, as the reviewed branch's. `since` is the last
  of them, so every modified patch (what `git range-diff` shows as changed) and every new commit is
  read, as one range. Every line the unmatched reviewed commits added or removed, and every mode
  change, file added or deleted, or binary change they made (none has a `@@` hunk, as a chmod or an
  empty file), must still be in that range, in the same file; otherwise a dropped or trimmed reviewed
  change could hide there, and the round reads the whole branch.
- **`merge`**: only clean merges of the base (no conflict resolved, checked with `git merge-tree`)
  sit straight after the previous head, so `since` is the last of them and the fixes after it are
  read, never the base commits the merge brought in.
- **`whole`**: anything else (the previous head cannot be found even after a fetch, the rebase changed
  the first commit or dropped reviewed ones, a fix sits before a base merge, a merge resolved
  conflicts, or the previous round was partial): `since` is the merge base and `why` says what forced it.
- **`empty`**: nothing of the branch's own changed (a rebase with every patch unchanged, or only base
  merges). A stated stop, as an empty diff is, never a clean review. A base change under an unchanged
  diff is the targeted round's (`targeted.md`), not this one's.

A targeted round (`targeted.md`) does not run this: its `since` is the clean review it carries, and
its results carry `targeted`, not `range`.
