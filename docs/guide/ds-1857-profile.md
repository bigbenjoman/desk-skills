# DS-1857 profiling notes for PR #2919

## Comparison

Compare December 2 main (`000aa2a92ea7f7bed318fd9e7e800d5556c17ae0`)
with the unsplit December 22 branch (`d91c4ff2d`, before the review fix-up).
Archive each tree inside the worktree, then run its own tests against its own
implementation, using Node 24.22.3. Set `TMPDIR` inside the worktree and put
the installed Node binary ahead of mise's shims on `PATH`.

Run each suite serially with `/usr/bin/time -p bash -x tests/<suite>`;
CPU seconds are `user + sys`. The shell trace identifies driver launches.
These local runs are diagnostic, not CI p90 measurements.

## Local results (2026-12-22, macOS)

| Workload | December 2 CPU s | December 22 CPU s | Result |
| --- | ---: | ---: | --- |
| Full stale suite | 59.32 | 355.38 | 6 passed / 5 failed; 16 passed / 16 failed |
| Supervisor opening workload | 5.52 | 9.91 | Both exited 0 |

The supervisor sample is the original suite up to, but excluding, the
`AC2 by launchd` section: installation, two unhanded-batch ticks and one
foreground pass. It uses each snapshot's original setup and cleanup.
Its CPU rose 80% even for this comparable opening workload; extra test
cases alone therefore do not explain supervisor's growth. The December 22
supervisor also imports and runs newer notification, admission, design-ref,
graduation and promise machinery. The sample does not isolate their
individual CPU shares. Combined with the added multi-batch and wakeup
workloads below, this is evidence of both more work per launch and more
launches, rather than just a larger assertion count.

Stale's CPU rose about sixfold while explicit loop calls rose 2.8-fold.
The newer driver also adds per-loop permission/configuration reads and
review-thread handling; source inspection alone cannot assign the remaining
increase to any one of those operations.

The stale runs are **not clean profiling baselines**: the sandbox refuses
`ps`, causing `Error: ps could not be read (EPERM)` on merge paths. Both
runs completed with exit 1. The shared test lock also failed because its
lease and `/tmp/desk-test.lock` writes are outside the permitted worktree;
these runs were unlocked and serial. Mise initially failed under the fake
HOME; the table includes only reruns with the installed Node on PATH.
Repeat full profiling of both suites outside this sandbox before treating
AC4 as closed; in particular, the full supervisor suite was not profiled
here. No CI confirmation is available in this offline environment.

## Causes established from the comparison

`test_merge_driver_stale.sh` grew from 11 to 32 top-level assertions and
from 21 to 58 explicit `stloop` calls. DS-1527 added newer-base rechecks:
two PRs green against the same base, updating only the next PR, red checks
after updating, default and refused permissions, and scoped rechecks.
DS-1709 and DS-1790 added branch-protection cases for merging behind main.
Each loop runs the real merge driver and gate against fake GitHub and a
local Git origin; these additions repeat that work, rather than just
adding cheap assertions to an existing result.

`test_supervisor.sh` grew from 1,300 to 1,874 lines and from 253 to 371
top-level assertions. Added workloads include DS-736 notification routing
and acknowledgement, DS-1164/1406/1469/1642 idle wakeups, multi-batch rounds
and worker-exit wakeups, DS-1708 step timing, DS-1680/1710 resting-batch
handling, and DS-1463/1569 graduation and promise checks. These tests invoke
fresh supervisor processes, sometimes handling several batches per tick.
This explains why launch count and batch count matter to the split's
estimates. These source counts alone do not quantify how much slower an
individual tick became.

## Decisions taken

- Retain the settled AC1 estimate: unsplit CI p90 multiplied by each part's
  share of local CPU (or launches), plus 20%. Confirm with the PR's own CI
  runs; do not claim a new part already has a 20-run CI p90.
- Preserve the current split, coverage declarations and 600 cap. This
  fix-up supplies profiling evidence for AC4 only.

## Supervisor follow-up

Copy the causes and profiling results into PR #2919's body and the decisions
into its `Decisions taken` section; post the decisions on DS-1857. This
worker has no network and cannot edit either remotely. Undraft the PR when
ready and confirm its own CI runs against the estimates.
