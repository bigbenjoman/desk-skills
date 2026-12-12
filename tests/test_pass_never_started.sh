#!/usr/bin/env bash
# suite: pass and queue.mjs requeue: a running ticket whose start never came up
# layer: L3
# The real pass.mjs and queue.mjs (DS-1553): a ticket at state running with no pid, no worker log, no
# registry entry or process for its session, and a running write older than FRESH_LOG_MS is recorded as
# an environment start failure by the pass, which frees its slot and says why; queue.mjs requeue takes
# it rather than refusing. One written in the last two minutes, one whose session the registry lists, and
# one whose log holds worker output are left as before. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up

export DESK_QUEUE="$T/queue-ns.json" DESK_AUTOPILOT_STATE="$T/state-ns"
mkdir -p "$T/state-ns/logs"
old=2026-12-08T12:45:00.000Z
now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
# running <KEY> <session> [field=value...]: a ticket the pass's running write left, before any worker started.
running(){ local k=$1 s=$2; shift 2; q add "$k"; q set "$k" state=triaged lane=A; q set "$k" state=running stage=0/9 "session_id=$s" "branch=fix/$k" port=null "$@"; }
q init ns
running N-1 "never-1-$SID_SUFFIX" "running_at=$old"
running N-2 "never-2-$SID_SUFFIX" "running_at=$now"
running N-3 live-1 "running_at=$old"
# One from before running_at was written: none recorded.
running N-4 "never-4-$SID_SUFFIX"
# Its log holds only the preflight line the pass writes before a spawn.
running N-5 "never-5-$SID_SUFFIX" "running_at=$old" handoff_stage=4b
printf '{"type":"desk_preflight","total_cost_usd":0.01,"num_turns":1,"at":"%s"}\n' "$old" > "$T/state-ns/logs/N-5.log"

out=$(node "$B/pass.mjs" 2>&1)
check "DS-1553 AC1 a running ticket with no pid, log, process or registry entry is recorded as a start that never came up" \
  'echo "$out" | grep -F "N-1: its start never came up" | grep -qF "recorded as an environment start failure, its worker slot freed, and queued to start again"'
check "DS-1553 AC1 its never-started session no longer holds it" '[ "$(field N-1 session_id)" != "\"never-1-$SID_SUFFIX\"" ]'
check "DS-1553 AC1 one with no running_at, written before it was recorded, is reconciled too" \
  'echo "$out" | grep -qF "N-4: its start never came up" && [ "$(field N-4 session_id)" != "\"never-4-$SID_SUFFIX\"" ]'
check "DS-1553 AC1 a log holding only the preflight line is no worker log, and a handoff goes back to its stage" \
  'echo "$out" | grep -F "N-5: its start never came up" | grep -qF "queued to start again at Stage 4b" && [ "$(field N-5 session_id)" != "\"never-5-$SID_SUFFIX\"" ]'
check "DS-1553 a running write in the last two minutes is a start still under way, left running" \
  '[ "$(field N-2 state)" = "\"running\"" ] && [ "$(field N-2 session_id)" = "\"never-2-$SID_SUFFIX\"" ] && ! echo "$out" | grep -qF "N-2: its start never came up"'
check "DS-1553 a session the registry lists is left running" \
  '[ "$(field N-3 state)" = "\"running\"" ] && [ "$(field N-3 session_id)" = "\"live-1\"" ] && ! echo "$out" | grep -qF "N-3: its start never came up"'

# AC2: queue.mjs requeue takes one rather than refusing, with no pass running.
running R-1 "never-r1-$SID_SUFFIX" "running_at=$old"
out=$(node "$B/queue.mjs" requeue R-1 2>&1); rc=$?
check "DS-1553 AC2 requeue takes a running ticket whose start never came up" \
  '[ $rc -eq 0 ] && [ "$(field R-1 state)" = "\"triaged\"" ] && [ "$(field R-1 session_id)" = null ] && [ "$(field R-1 running_at)" = null ] && [[ "$out" == *"R-1 requeued"*"its start never came up"*"no worker to stop"* ]]'
running R-2 "never-r2-$SID_SUFFIX" "running_at=$now"
out=$(node "$B/queue.mjs" requeue R-2 2>&1); rc=$?
check "DS-1553 AC2 one written in the last two minutes is refused as before" '[ $rc -ne 0 ] && [[ "$out" == *"R-2 is running: stop its worker first"* ]] && [ "$(field R-2 state)" = "\"running\"" ]'
# A pass holding its lock may be starting it: refused, saying so, and taken once that pass has gone.
running R-3 "never-r3-$SID_SUFFIX" "running_at=$old"
sleep 60 & pass=$!
printf '{"pid":%s,"since":"now"}\n' "$pass" > "$T/state-ns/orchestrator.lock"
out=$(node "$B/queue.mjs" requeue R-3 2>&1); rc=$?
check "DS-1553 AC2 a pass running now refuses it, naming why" '[ $rc -ne 0 ] && [[ "$out" == *"R-3 is recorded running with no worker that ever started, but a pass is running now"* ]] && [ "$(field R-3 state)" = "\"running\"" ]'
kill "$pass"; wait "$pass" 2>/dev/null
out=$(node "$B/queue.mjs" requeue R-3 2>&1); rc=$?
check "DS-1553 AC2 once the pass is gone the same ticket requeues" '[ $rc -eq 0 ] && [ "$(field R-3 state)" = "\"triaged\"" ]'

# AC3: another repo's idle queue holding one takes no slot of the machine's.
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `3 / 6` | test |\n' > "$T/machine-ns.md"
mkdir -p "$T/desk/repos/acme__other"
other(){ printf '{"tickets":{"O-1":{"key":"O-1","state":"running","session_id":"%s","running_at":"%s"}}}\n' "$1" "$old" > "$T/desk/repos/acme__other/queue.json"; }
budget(){ node "$B/pass.mjs" 2>&1 | grep -oE "machine budget: [0-9]+ of" | grep -oE "[0-9]+"; }
export DESK_MACHINE="$T/machine-ns.md"
all_done
other "never-o1-$SID_SUFFIX"; gone=$(budget)
other live-1; live=$(budget)
out="never started: ${gone:-none}, live: ${live:-none}"
check "DS-1553 AC3 the machine's slots count another queue's live worker and not its start that never came up" '[ -n "$gone" ] && [ "$live" = "$((gone + 1))" ]'

echo "pass never started: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
