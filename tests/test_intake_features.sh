#!/usr/bin/env bash
# suite: intake, part 2 (blockers landed through feature bases, admit --base, epics' plans and spines, the triage pool, push and rules)
# layer: L2
# runs: tests/test_intake.sh
# budget: 420 DS-1418 (the unsplit test_intake.sh ran 451 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08; this part ran 77% of its CPU locally, 242 of 314 s, so about 347 at p90)
# test_intake.sh's cases from DS-351's checkout on, with its fakes and helpers: that file runs as two
# suites so that neither carries the whole of its CPU.
S="$(cd "$(dirname "$0")" && pwd)"
INTAKE_PART=2 exec bash "$S/test_intake.sh"
