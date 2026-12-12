# shellcheck shell=bash
# Sourced by suites that run pass.mjs. digest_sent <dir> records the check-in digest in <dir> as already
# sent, so no pass builds one when a run crosses a check-in time: its output would then turn on the wall
# clock, and compare_pass would read that as a difference between head and base.
digest_sent(){ mkdir -p "$1"; echo '{"slot":"9999-01-01T00:00","through":"9999-01-01T00:00:00.000Z"}' > "$1/last.json"; }
