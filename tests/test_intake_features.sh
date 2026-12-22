#!/usr/bin/env bash
# suite: intake, part 2 (blockers landed through feature bases, admit --base, epics' plans and spines, the triage pool, push and rules)
# layer: L2
# runs: tests/test_intake.sh
# budget: 585 DS-1858 (487 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# test_intake.sh's cases from DS-351's checkout on, with its fakes and helpers: that file runs as two
# suites so that neither carries the whole of its CPU.
S="$(cd "$(dirname "$0")" && pwd)"
INTAKE_PART=2 exec bash "$S/test_intake.sh"
