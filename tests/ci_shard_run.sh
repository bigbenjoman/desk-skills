#!/usr/bin/env bash
# One CI shard run and its report to the tests job, for tests.yml's Linux and bash 3.2 shards: runs
# tests/ci_shard.sh through a log, then writes $RUNNER_TEMP/result/<name>-$SHARD.txt (rc=, failed=,
# flaked=, slow=), which the tests job's "Every shard passed" step reads. The file is written only once
# run.sh has finished, so a shard cancelled or timed out leaves none. Exits with the run's status.
#   SHARD=1 OF=4 SUITES='test_a.sh' HOOK=false RUNNER_TEMP=/tmp/r bash tests/ci_shard_run.sh shard 3
set -u
name=${1:?usage: ci_shard_run.sh <result name> <suites at once>}
jobs=${2:?usage: ci_shard_run.sh <result name> <suites at once>}
cd "$(dirname "$0")/.." || exit 2
mkdir -p "$RUNNER_TEMP/result"
log="$RUNNER_TEMP/run.log"
bash tests/ci_shard.sh "$jobs" 2>&1 | tee "$log"
rc=${PIPESTATUS[0]}
failed=$(grep -m 1 '^failed suites:' "$log" | cut -d: -f2-)
flaked=$(grep -m 1 '^flaked:' "$log" | cut -d: -f2-)
slow=$(grep -m 1 '^over budget:' "$log" | cut -d: -f2-)
printf 'rc=%s\nfailed=%s\nflaked=%s\nslow=%s\n' "$rc" "${failed# }" "${flaked# }" "${slow# }" > "$RUNNER_TEMP/result/$name-$SHARD.txt"
exit "$rc"
