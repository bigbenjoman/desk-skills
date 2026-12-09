# shellcheck shell=bash
# Sourced by tests/test_pass_workers.sh, tests/test_pass_workers_kills.sh and
# tests/test_pass_workers_handoffs.sh: the setup they share. It sources tests/pass_setup.sh's pass
# fixtures and adds what the parts after the first need, since each part runs in a scratch dir of its
# own. Not a suite: tests/run.sh runs only tests/test_*.
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
# spawned_for <KEY>: the lines the later parts' stub spawn-worker wrote to $T/spawns for KEY, one a spawn.
spawned_for(){ grep "^$1 " "$T/spawns"; }
# workers_pick_up: what the first part's sections had left in place when the suite was one file, and
# the later parts' checks were written against. The decision log's section unset DESK_GH_REPO; the
# check-in digest's left its digest dir with a digest sent, so no later pass builds one; the scope
# section set origin/main in the repo; and the killed workers' section set worker ports from 47701 and
# the session registry stub that also answers the probe call. The usage sections before each part
# left that probe rejected at a limit resetting in an hour, of the type given (none for the killed
# workers' part, five_hour for the handoffs'): with no answer at all, a pass's probe writes no log, so
# the next pass within a minute joins it and waits out its 120s, printing how long ago it started,
# which differs with the machine's speed (tests/compare_pass.sh). Nothing here is checked.
workers_pick_up(){
  unset DESK_GH_REPO
  export DESK_CONFIG="$T/config.md" DESK_DIGEST_DIR="$T/digest" AUTOPILOT_PORT_FLOOR=47701; digest_sent "$T/digest"
  git -C "$T/repo" update-ref refs/remotes/origin/main main
  stub_claude '[{"sessionId": "live-1"}]'
  probe_says limited "$(( $(date +%s) + 3600 ))" "${1:-}"
}
