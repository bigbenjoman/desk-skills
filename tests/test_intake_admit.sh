#!/usr/bin/env bash
# suite: intake, part admit (/desk-admit: what an admit by hand takes, refuses, writes into the ticket and says)
# layer: L2
# runs: tests/test_intake.sh
# budget: 95 DS-1992 (its share of the unsplit suite's 188 CPU s on a slow CI runner, 71, at three quarters of the budget)
# test_intake.sh's cases for intake.mjs admit, with its fakes and helpers: that file runs as three suites
# so that none carries the whole of its CPU.
S="$(cd "$(dirname "$0")" && pwd)"
INTAKE_PART=admit exec bash "$S/test_intake.sh"
