# Changelog

One line for each pull request that adds or changes a behaviour setting in `desk/bin/behaviours.mjs`
(README, "Shipping changes"), newest first: the day, the setting and what it does.

- 2026-12-03 `github-mirror` (machine, off when unset): `desk-env machine set github-mirror=on` has the one GitHub mirror service per computer, installed when desk ensures a repo's supervisor, keep every configured repo's open PRs, their checks and reviews under `~/.claude/desk/state/github/`, polling GitHub cheaply; a process reads a PR or waits for a change with `mirror.mjs read` and `wait`. In shadow: nothing reads it yet. Off, the service stays idle and makes no GitHub call.
- 2026-12-02 `gh-call-log` (machine, off when unset): `desk-env machine set gh-call-log=on` sends every gh a supervisor tick, pass, merge driver or worker runs through a wrapper that adds a line to the machine's GitHub call log (caller, role, token identity, REST or GraphQL), read with `desk-gh calls`; off runs the real gh directly.
- 2026-12-01 `pushed-cloud` (off when unset): with no local slot free and a cloud session free, a handoff or fix try of an `auto` ticket whose branch is pushed with nothing unpushed runs in a new cloud session from that branch (#1964).
- 2026-12-01 `shadow-review` (repo, on: a fix): every cloud PR is also reviewed locally with the codex cross-check before it merges, not only the first 10, and is held until that review is logged; `off` enrolls no new cloud PR.
- 2026-12-01 `cloud-auto-mode`: cloud sessions start with `--permission-mode auto`, so they run in Auto rather than Accept edits; on by default as a fix, and §3b "Cloud sessions start in Auto" `off` starts them in the default mode (#1976).
- 2026-12-01 `promotion-standing-item`: one standing production promotion item per repo while main is ahead of the Promotion ref and green; a go records the SHA, target, who and when, and runs §4 Promotion command for exactly that SHA, refused if it is no longer on main or green. Ships off.
- 2026-12-01 `handoff-requeue`, `paused-login-move`, `home-pinned-login-lines`: each reads as off when unset, the behaviour before it shipped (#1929): an unstarted handoff is put to you rather than requeued, a worker paused at a usage limit waits on its own login, and desk-q's home has no line per pinned login.
- 2026-11-30 `release-channel`: a machine on the `early` channel reads every new behaviour setting as on; the registry starts with the existing on/off settings, none of them new, so `desk-env diff` lists any that differ from their default.
