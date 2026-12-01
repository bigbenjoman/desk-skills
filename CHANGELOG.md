# Changelog

One line for each pull request that adds or changes a behaviour setting in `desk/bin/behaviours.mjs`
(README, "Shipping changes"), newest first: the day, the setting and what it does.

- 2026-12-01 `shadow-review` (repo, on: a fix): every cloud PR is also reviewed locally with the codex cross-check before it merges, not only the first 10, and is held until that review is logged; `off` enrolls no new cloud PR.
- 2026-11-30 `release-channel`: a machine on the `early` channel reads every new behaviour setting as on; the registry starts with the existing on/off settings, none of them new, so `desk-env diff` lists any that differ from their default.
