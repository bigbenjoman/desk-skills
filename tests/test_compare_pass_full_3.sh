#!/usr/bin/env bash
# suite: compare_pass full replay, part 3 of 3 (the pass shell suites against the same tree list nothing)
# budget: 30 (main 4070) DS-1858 a main push's replay, split three ways: 3391 CPU s at p90 over 24 main pushes, 2026-12-20 to 12-22
# layer: L3
# DS-763 AC4 for part 3 of the 3 tests/compare_pass_full.sh splits the pass shell suites into, so each
# part has a CI shard to itself (tests.yml --alone). Skips on a pull request, locally and on macOS.
# covers: tests/test_pass*.sh
exec bash "$(cd "$(dirname "$0")" && pwd)/compare_pass_full.sh" 3 3
