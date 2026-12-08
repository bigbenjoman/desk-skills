#!/usr/bin/env bash
# suite: intake, part 2 (blockers landed through feature bases, admit --base, epics' plans and spines, the triage pool, push and rules)
# layer: L2
# budget: 325 DS-1418 (the unsplit suite ran 451 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08; each part runs about half its intake, admit and tick runs, 115 and 121, and is budgeted for up to 60% of it)
# test_intake.sh's cases from DS-351's checkout on, with its fakes and helpers: that file runs as two
# suites so that neither carries the whole of its CPU.
S="$(cd "$(dirname "$0")" && pwd)"
INTAKE_PART=2 exec bash "$S/test_intake.sh"
