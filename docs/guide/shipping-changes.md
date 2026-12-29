# Shipping changes, and how desk improves itself

## How desk improves itself

desk records why each ticket stalls, parks or needs a person, and those records feed straight back
into desk-skills as issues. An orchestrator session runs alongside the batches and sweeps every few
minutes. It reads desk-q and the batches' state, checks what desk-q says against GitHub, Jira and the
queue, and files each mismatch, stall or wrong action as a desk-skills issue with a recurrence test.
It labels each one `serious` (a wrong merge, lost work, a stall, a check that passed when it
shouldn't) or `display` (desk-q showing something wrong while desk acts correctly), so the trend in
serious findings is visible. desk then works those issues through its own batch. Many of these jobs
are now desk features, such as filing its own findings, filling free slots and auditing desk-q every
pass. The aim is for the orchestrator to have nothing left to do.

## Shipping changes

desk-skills is developed and used by several people at once, each with their own computer, accounts
and limits, so a change must never quietly change how someone else's desk behaves.

- **Fixes ship on.** A change that corrects wrong behaviour applies to everyone: a wrong merge, a
  stall, a leak, a false number in desk-q.
- **New behaviour is opt-in.** A change to what runs on someone's computer is a setting whose unset
  default keeps the earlier behaviour. That covers worker caps, where tickets run, login switching,
  handoff thresholds and what desk-q's home shows. You turn it on in your own machine or repo config.
  Each such on/off setting has a row in the behaviour registry,
  [`desk/bin/behaviours.mjs`](../../desk/bin/behaviours.mjs): its name, one line on what it does and
  why, its label and short description in the Desk app's Settings (and, for a machine row, its group
  there), the day it shipped, its default (`off`) and `isNew: true`. A repo row also goes in the config
  schema, which takes its default from the registry; a machine row is set with `desk-env machine set`.
  An on/off setting left out of the registry fails the test suite. A row that ships off with
  `isNew: false` never reaches an early computer and never graduates, so the `behaviour change` check
  fails it unless the line above it gives a dated reason it stays opt-in:
  `// opt-in: YYYY-MM-DD <who>: <why>`.
- **Each computer picks a release channel.** `desk-env machine set release-channel=early` turns on
  every new behaviour that is not set in the repo config or machine profile where it lives;
  `stable`, and an unset channel, keeps each at its default.
- **Say what changed.** A PR that adds or changes a registry row carries the `behaviour-change`
  label and a one-line entry in [`CHANGELOG.md`](../../CHANGELOG.md), so anyone updating can see
  what's new and decide whether to opt in. The `behaviour change` check fails it without them.
- **See what's new, and turn it on.** desk-q's What's new tab, and `/desk-update`'s report, list the
  settings shipped since you last looked; the tab lists every setting below them. `o` (or
  `desk-q whats-new on <setting>`) sets one `on` in your machine profile, keeping the previous file as
  `.bak`. A repo setting set there holds for every repo whose config leaves it unset. In the tab, `o`
  switches the selected setting either way, and on a repo's row under a setting it sets that repo's
  config (`desk-env repo set <repo> <setting>=on|off`). The Desk app's Settings · Behaviour lists them
  all too: a repo setting's switch changes every repo's config, or one repo's, and a machine setting's
  this computer's machine profile.
- **Proven settings graduate.** A new setting that has been on for 7 days on an early computer, with
  no issue labelled `serious` naming it in its body, is due to be on by default. Once a day the
  supervisor of any configured repo runs `graduation.mjs daily`: on an early computer it records which
  new settings read on, and opens the PR that flips each one due, from desk's own checkout, labelled
  and with its CHANGELOG line. Each PR it opens is listed in the check-in digest, and merges like any
  other desk PR. `/desk-update` still lists what is due and can open the PR by hand. A computer or repo
  that set the setting itself keeps its value.

For example, a new `quiet-merges` setting ships as
`{ name: 'quiet-merges', where: 'repo', label: 'Quiet merges', short: '…', shipped: '2026-12-01', default: 'off', isNew: true, what: '…' }`
with an on/off row in the config template. On an early computer, `desk-env get quiet-merges` reads
`on`; on a stable one it reads as unset, which is off, until a repo sets it.

To see why two desks behave differently, run `desk-env diff` on each. It prints every setting whose
value differs from its default, and where that value came from:

```
release-channel  early  (default stable; from machine config)
quiet-merges     on     (default off; from early channel)
borrow-idle      on     (default off; from repo config)
```

Nothing personal or repo-specific goes in code: accounts, logins, caps and paths live in each
person's machine and repo config.
