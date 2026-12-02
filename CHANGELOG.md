# Changelog

One line for each pull request that adds or changes a behaviour setting in `desk/bin/behaviours.mjs`
(README, "Shipping changes"), newest first: the day, the setting and what it does.

- 2026-12-01 `lock-durable-requests` (machine, off by default) (#2056): a lock request marked resumable keeps its place in the queue when its worker exits, and a slot that frees for it is held for its resume for `lock-handoff-min` minutes, so the resume the pass starts does not queue again from the back.
- 2026-12-01 `pushed-cloud` (off when unset): with no local slot free and a cloud session free, a handoff or fix try of an `auto` ticket whose branch is pushed with nothing unpushed runs in a new cloud session from that branch (#1964).
- 2026-12-01 `shadow-review` (repo, on: a fix): every cloud PR is also reviewed locally with the codex cross-check before it merges, not only the first 10, and is held until that review is logged; `off` enrolls no new cloud PR.
- 2026-12-01 `cloud-auto-mode`: cloud sessions start with `--permission-mode auto`, so they run in Auto rather than Accept edits; on by default as a fix, and §3b "Cloud sessions start in Auto" `off` starts them in the default mode (#1976).
- 2026-12-01 `handoff-requeue`, `paused-login-move`, `home-pinned-login-lines`: each reads as off when unset, the behaviour before it shipped (#1929): an unstarted handoff is put to you rather than requeued, a worker paused at a usage limit waits on its own login, and desk-q's home has no line per pinned login.
- 2026-11-30 `release-channel`: a machine on the `early` channel reads every new behaviour setting as on; the registry starts with the existing on/off settings, none of them new, so `desk-env diff` lists any that differ from their default.
