#!/usr/bin/env bash
# suite: compare_pass full replay, part 2 of 3 (the pass shell suites against the same tree list nothing)
# budget: 30 (main 3000) GH-2380 a main push's whole replay ran 6000-6900 CPU s, split three ways
# layer: L3
# DS-763 AC4 for part 2 of the 3 tests/compare_pass_full.sh splits the pass shell suites into, so each
# part has a CI shard to itself (tests.yml --alone). Skips on a pull request, locally and on macOS.
# covers: tests/test_pass*.sh
exec bash "$(cd "$(dirname "$0")" && pwd)/compare_pass_full.sh" 2 3
