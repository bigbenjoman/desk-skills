#!/usr/bin/env bash
# suite: supervisor (launchd and systemd passes, the merge driver, notifications)
# layer: L2
# budget: 600 DS-1857 (193 of 308 tick launch sites times the unsplit 774 CPU s CI p90, plus 20% and fixture allowance)
# supervisor.mjs with a fake pass.mjs, a fake merge driver, a fake launchctl and a fake osascript, as
# on macOS (DESK_PLATFORM=darwin), over one batch (supervisor_setup.sh):
# install writes a RunAtLoad agent with the interval, a tick runs one pass for a handed-over batch and
# logs its report, starts one merge driver while tickets are still to merge, skips while a pass runs,
# notifies once per new set of items, passes on only the approvals recorded with the batch, and runs
# nothing for an idle batch until it changes. Rounds over several batches, uninstall and systemd are in
# test_supervisor_batches.sh. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(dirname "$0")/supervisor_setup.sh"
# ---- install (AC2) -----------------------------------------------------------------------------
out=$(sup install); rc=$?
check "install exits 0" '[ $rc -eq 0 ]'
check "install writes the agent" '[ -f "$PL" ]'
check "the agent runs at load (login)" 'grep -A1 "<key>RunAtLoad</key>" "$PL" | grep -q "<true/>"'
check "the agent runs every 180s by default" 'grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>180</integer>"'
check "the agent runs a tick of this supervisor" 'grep -q "<string>$T/bin/supervisor.mjs</string>" "$PL" && grep -q "<string>tick</string>" "$PL"'
check "the agent works in the repo root" 'grep -A1 "<key>WorkingDirectory</key>" "$PL" | grep -q "$T/repo"'
check "the agent leaves the merge driver running" 'grep -A1 "<key>AbandonProcessGroup</key>" "$PL" | grep -q "<true/>"'
check "install bootstraps the agent" 'grep -q "^bootstrap gui/[0-9]* $PL$" "$T/launchctl.calls"'
EX="$T/state/exits"
check "DS-695: install makes the exits folder, and the agent ticks when it changes, at most every 20s" '[ -d "$EX" ] && grep -A2 "<key>WatchPaths</key>" "$PL" | grep -qF "<string>$EX</string>" && grep -A1 "<key>ThrottleInterval</key>" "$PL" | grep -q "<integer>20</integer>"'
out=$(sup install)
check "an unchanged install does not reload" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = 1 ] && grep -q "unchanged" <<< "$out"'
out=$(sup install --interval 300)
check "a new interval reloads the agent" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = 2 ] && grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>300</integer>"'
out=$(sup install --interval 5); rc=$?
check "an interval under a minute is refused" '[ $rc -eq 2 ]'
out=$(sup status); rc=$?
check "status names the agent as loaded" '[ $rc -eq 0 ] && grep -q "installed (every 300s), loaded" <<< "$out"'
out=$(DESK_CONFIG_PREFLIGHT=off sup install --interval 300)
check "DS-872 AC7: DESK_CONFIG_PREFLIGHT=off at install is carried into the launchd agent's environment" 'grep -A1 "<key>DESK_CONFIG_PREFLIGHT</key>" "$PL" | grep -q "<string>off</string>"'
out=$(sup install --interval 300)
check "DS-872: an install without it leaves it out" '! grep -q "DESK_CONFIG_PREFLIGHT" "$PL"'

# ---- a batch not handed over -------------------------------------------------------------------
queue false '{}' "$RUNNING"; verdict "$NOTHING"
out=$(tick); out=$(tick)
check "no pass for a batch not handed over at Stage 4" '[ "$(count "$T/pass.calls")" = 0 ]'
check "the log says so, once" '[ "$(grep -c "batch b1 is not handed over" "$LOG")" = 1 ]'

# ---- AC1 and AC3: a pass runs, its report is logged, the merge driver starts -------------------
queue true '{}' "$RUNNING"
out=$(tick); rc=$?
check "a tick exits 0" '[ $rc -eq 0 ]'
check "AC1: a pass runs" '[ "$(count "$T/pass.calls")" = 1 ]'
check "AC1: its report is appended to the supervisor log" 'grep -q "pass: exit 10 (nothing_yet)" "$LOG" && grep -q "^no change this pass$" "$LOG"'
check "DS-185 AC6 and DS-221 AC4: the pass is named the supervisor's, and records the next tick, one interval away, as its next pass" 'grep -qx -- "--json --by supervisor --next +300" "$T/pass.args"'
check "pass soft deadline: the supervisor gives the pass the 20-minute limit it kills it at, in DESK_PASS_LIMIT_MS" '[ "$(tail -1 "$T/pass.limit")" = 1200000 ]'
waitlines "$T/driver.calls" 1
check "AC3: the merge driver starts, the repo's one driver for all its batches" '[ "$(started)" = 1 ] && grep -qx -- "--all-batches --log" "$T/driver.calls"'

# ---- AC2 by launchd's own path: a plain tick returns at once and the work lands -----------------
out=$(sup tick); rc=$?
waitlines "$T/pass.calls" 2
check "a plain tick (what launchd runs) still runs a pass" '[ $rc -eq 0 ] && [ "$(count "$T/pass.calls")" = 2 ]'
i=0; while { [ "$(started)" -lt 2 ] || [ -f "$T/state/supervisor.lock" ]; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
check "the detached run finishes and releases its lock" '[ "$(started)" = 2 ] && [ ! -f "$T/state/supervisor.lock" ]'
waitlines "$T/driver.calls" 2

# ---- AC4: a driver holding the lock means no second one -----------------------------------------
sleep 30 & HOLDER=$!
RL="$T/state/merge-driver/repo.lock.d"
mkdir -p "$RL"; echo "$HOLDER" > "$RL/pid"
n=$(started)
out=$(tick)
check "AC4: no second merge driver while one holds the repo's lock" '[ "$(started)" = "$n" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
out=$(tick)
check "a dead driver's lock does not stop a new one" '[ "$(started)" = $((n + 1)) ]'
rm -rf "$RL"
waitlines "$T/driver.calls" "$(started)"
waitlines "$T/driver.calls" "$(started)"
check "DS-225: a driver that exits 0 is logged as stopped, not failed, and notifies nothing" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, exit 0): it wrote nothing to its log$" "$LOG" && [ "$(count "$T/notify.calls")" = 0 ]'

# ---- DS-225: why a merge driver stopped, and a notification after 2 failed starts ---------------
echo fail > "$T/driver.mode"
out=$(tick); waitlines "$T/driver.calls" "$(started)"      # logs the last exit 0, starts one that fails
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC1: the next tick logs the reason from the driver's log, not started" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, exit 1): FAIL: gh is signed out (HTTP 401: Bad credentials)" "$LOG"'
check "DS-225 AC1: the supervisor's record keeps the reason" 'drv reason | grep -q "^FAIL: gh is signed out" && [ "$(drv failures)" = 1 ]'
check "DS-225: one failed start notifies nothing yet" '[ "$(count "$T/notify.calls")" = 0 ]'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC3: 2 failed starts in a row send one notification naming the repo and the reason" '[ "$(count "$T/notify.calls")" = 1 ] && grep -q "|desk: acme__widgets|The merge driver failed 2 starts in a row: FAIL: gh is signed out (HTTP 401: Bad credentials)" "$T/notify.calls" && grep -q "^notification: sent for the merge driver (2 failed starts in a row)$" "$LOG"'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC3: a third failed start sends no second notification" '[ "$(count "$T/notify.calls")" = 1 ] && [ "$(drv failures)" = 3 ]'
echo hang > "$T/driver.mode"
out=$(tick)
i=0; while [ ! -s "$RL/pid" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
before=$(grep -c "merge driver" "$LOG")
out=$(tick); out=$(tick)
check "DS-225 AC4: a driver running normally gets nothing new in the log" '[ "$(grep -c "merge driver" "$LOG")" = "$before" ] && grep -q "pass: exit 10" "$LOG"'
check "DS-225 AC4: a running driver ends the run of failures" '[ "$(drv failures)" = 0 ] && [ "$(drv notified)" = false ]'
kill "$(cat "$RL/pid")" 2>/dev/null; rm -rf "$RL" "$T/driver.mode"
out=$(tick)
check "DS-225: a running driver that is killed is logged with no exit code" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, no exit code logged)" "$LOG"'
waitlines "$T/driver.calls" "$(started)"

# ---- DS-972 AC4: a driver that is stopped is started again, once, on the next tick -------------
echo hang > "$T/driver.mode"; n=$(started); calls=$(count "$T/driver.calls")
out=$(tick)
i=0; while [ ! -s "$RL/pid" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
p=$(cat "$RL/pid" 2>/dev/null); kill "$p" 2>/dev/null
i=0; while kill -0 "$p" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
out=$(tick); waitlines "$T/driver.calls" $((calls + 2))
check "DS-972 AC4: the next tick logs the stopped driver and starts the one driver again" '[ -n "$p" ] && [ "$(started)" = $((n + 2)) ] && grep -q "^merge driver: stopped (pid $p, " "$LOG" && [ "$(count "$T/driver.calls")" = $((calls + 2)) ] && [ "$(tail -1 "$T/driver.calls")" = "--all-batches --log" ]'
out=$(tick)
check "DS-972 AC4: and only once: a tick with it running starts no other" '[ "$(started)" = $((n + 2)) ]'
kill "$(cat "$RL/pid")" 2>/dev/null; rm -rf "$RL" "$T/driver.mode"
out=$(tick); waitlines "$T/driver.calls" "$(started)"
# The notification counts below start from none.
rm -f "$T/notify.calls"

# ---- the merge driver is not started without its grants ---------------------------------------
config yes ask; n=$(started)
out=$(tick)
check "no merge driver without autopilot-merge" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"ask\"" "$LOG"'
queue true '{"merge":true}' "$RUNNING"
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-203 AC7: a batch that approved merging at Stage 3 gets its merge driver, though autopilot-merge is ask" '[ "$(started)" = $((n + 1)) ]'
n=$(started); queue true '{"merge":false}' "$RUNNING"
out=$(tick)
check "DS-203 AC8: a batch that declined merging gets no merge driver, and the log says why" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"ask\", and merging was declined for this batch at Stage 3" "$LOG"'
config yes no; queue true '{"merge":true}' "$RUNNING"
out=$(tick)
check "DS-203: a batch approval never outranks a §3 no" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"no\"" "$LOG"'
queue true '{}' "$RUNNING"
config yes yes

# ---- AC5: a pass still running, the supervisor's own or one run by hand ------------------------
# The tick record (DS-1462 AC5): what kept the last finished tick of a batch from running a pass, `null`
# where nothing did, and `none` with no record; ticked_age is how many seconds old it is.
check "DS-1462 AC5: a tick that ran its pass records that it ticked, with nothing holding it" '[ "$(ticked)" = null ] && [ "$(ticked_age)" -lt 60 ]'
# ticked_next: seconds from the tick to the next tick it recorded as due (the installed interval).
check "DS-1462 AC5: the tick record carries when its next tick is due, one interval on, so a long interval never reads as silent" '[ "$(ticked_next)" -ge 60 ]'
for lock in supervisor.lock orchestrator.lock; do
  sleep 30 & HOLDER=$!
  printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/$lock"
  before=$(count "$T/pass.calls")
  out=$(tick)
  check "AC5: no second pass while $lock is held" '[ "$(count "$T/pass.calls")" = "$before" ]'
  check "AC5: the log records the skip ($lock)" 'grep -q "skipped: a pass is still running (pid $HOLDER)" "$LOG"'
  check "DS-1462 AC5: the tick record names the run holding the lock ($lock)" '[ "$(ticked)" = "{\"by\":\"lock\",\"pid\":$HOLDER}" ]'
  expected=lock_held; [ "$lock" = orchestrator.lock ] && expected=pass_running
  check "DS-1828 AC2/3: the journal names the holder, outcome and age ($lock)" '[ "$(tick_record "$T/state" outcome)" = "$expected" ] && [ "$(tick_record "$T/state" pid)" = "$HOLDER" ] && [ "$(tick_record "$T/state" age_ms)" -ge 0 ]'
  kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
  out=$(tick)
  check "a dead holder's $lock does not stop the next pass" '[ "$(count "$T/pass.calls")" = $((before + 1)) ]'
  rm -f "$T/state/$lock"
done
check "a finished run releases its lock" '[ ! -f "$T/state/supervisor.lock" ]'

# ---- A pass killed at its limit is recorded, and its batch passes again before the pages refresh
# The refresh says how many passes had begun when it ran.
cp "$T/bin/unblock-refresh.mjs" "$T/unblock-refresh.saved"
cat > "$T/bin/unblock-refresh.mjs" <<EOF
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync('$T/refresh.at', \`\${readFileSync('$T/pass.calls', 'utf8').trim().split('\\n').length}\\n\`);
console.log(JSON.stringify({ ran: false, why: 'up_to_date' }));
EOF
before=$(count "$T/pass.calls"); rm -f "$T/state/passes.jsonl" "$T/refresh.at"; echo 1 > "$T/pass.hangs"
out=$(DESK_PASS_TIMEOUT_MS=9000 tick)
check "DS-2052 AC5: a new pass begins after a killed one, before the pages refresh" '[ "$(count "$T/pass.calls")" = $((before + 2)) ] && [ "$(cat "$T/refresh.at")" = $((before + 2)) ]'
check "DS-2052 AC4: the killed pass has its line in passes.jsonl, with the time each step took and the step it was in" \
  '[ "$(count "$T/state/passes.jsonl")" = 1 ] && jq -e ".killed and .killed_in == \"spawn loop\" and .phases.liveness == 100 and .phases[\"spawn loop\"] > 1000 and .repo == \"acme__widgets\" and ((.phases | add) - .duration_ms | fabs) < 50" "$T/state/passes.jsonl" >/dev/null'
check "DS-2052 AC4: the log says the step it was killed in" 'grep -qF "pass.mjs timed out after 0.15 minutes, in its \"spawn loop\" step" "$LOG"'
before=$(count "$T/pass.calls"); rm -f "$T/refresh.at"; printf '1\n2\n' > "$T/pass.hangs"
out=$(DESK_PASS_TIMEOUT_MS=9000 tick)
check "DS-2052 AC5: a batch killed twice in a round waits for the next one, and the pages refresh" '[ "$(count "$T/pass.calls")" = $((before + 2)) ] && [ -s "$T/refresh.at" ] && [ ! -e "$T/pass.hangs" ]'
mv "$T/unblock-refresh.saved" "$T/bin/unblock-refresh.mjs"; rm -f "$T/state/passes.jsonl" "$T/state/pass-progress.json"
out=$(tick); rm -f "$T/notify.calls"

# ---- DS-695: a worker's exit file wakes a tick, which consumes it -----------------------------------
# old <file>: an exit file written before any round now starts. No gap between rounds here but where set.
old(){ printf '{}\n' > "$EX/$1"; touch -t 202001010000 "$EX/$1"; }
export DESK_WAKE_GAP_MS=0
WAKE="$T/state/supervisor.wake"; COUNTED="$T/state/supervisor.counted"
rm -f "$WAKE" "$COUNTED"
before=$(count "$T/pass.calls")
old A.1.json; printf '{}\n' > "$EX/.A.9.tmp"
out=$(tick)
check "DS-695 AC1: a tick runs a pass and deletes the exit file it saw, not one still being written" '[ "$(count "$T/pass.calls")" = $((before + 1)) ] && [ ! -e "$EX/A.1.json" ] && [ -e "$EX/.A.9.tmp" ]'
check "DS-695: the first pass in an interval counts a quiet pass" '[ "$(tail -1 "$T/pass.args" | grep -c -- "--woken")" = 0 ]'
rm -f "$EX/.A.9.tmp"
out=$(tick)
check "DS-695 AC2: the wake that deletion causes runs no pass" '[ "$(count "$T/pass.calls")" = $((before + 1)) ]'
# The tick intake push starts (DS-207) runs though it lands in that quiet window, and takes the push's lines.
printf 'intake: admitted ACME-9\n' > "$T/state/intake.pushed"
out=$(tick)
check "DS-695: a tick intake push starts runs inside the quiet window after a deletion" '[ "$(count "$T/pass.calls")" = $((before + 2)) ] && [ ! -e "$T/state/intake.pushed" ]'
before=$((before + 1))
# Ten exits over a second, from inside a pass that takes no time: the gap folds them into one round.
rm -f "$WAKE" "$COUNTED"; old A.10.json; touch "$T/exit.burst"
out=$(DESK_WAKE_GAP_MS=3000 tick)
check "DS-695 AC2: ten exits in a burst run at most two passes, and every file goes" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -z "$(ls -A "$EX")" ]'
check "DS-695: a pass an exit adds within the interval counts no quiet pass" '[ "$(tail -1 "$T/pass.args" | grep -c -- " --woken")" = 1 ]'
# Two more exits of the burst, each starting its own tick (as a systemd path unit does): the first waits
# out the gap from the burst's last round and passes both; the second then finds nothing left.
printf '{}\n' > "$EX/G.2.json"; (DESK_WAKE_GAP_MS=3000 tick >/dev/null) & T2=$!
sleep 0.5; printf '{}\n' > "$EX/G.3.json"; (DESK_WAKE_GAP_MS=3000 tick >/dev/null) & T3=$!
wait "$T2" "$T3"
check "DS-695 AC2: separate ticks within one burst run one more pass between them, no more" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ -z "$(ls -A "$EX")" ]'
rm -f "$WAKE"
# A tick holding the repo's tick lock: one woken meanwhile waits for it, then runs only for what it left.
HOLDER=$(sh -c 'sleep 4 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.11.json; ( sleep 2; rm -f "$EX/A.11.json" ) &
out=$(tick); wait
check "DS-695 AC2: a tick woken while another runs its rounds waits, and passes nothing that one consumed" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ ! -e "$T/state/supervisor.tick.lock" ]'
# One tick waits at a time. A worker exiting while one does starts a tick that ends at once,
# and the waiting tick passes that exit.
HOLDER=$(sh -c 'sleep 60 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.21.json; tick >/dev/null & WAITER=$!
i=0; while [ ! -e "$T/state/supervisor.tick.wait" ] && [ $i -lt 40 ]; do sleep 0.1; i=$((i + 1)); done
old A.22.json; out=$(tick)
check "DS-1618 AC3: a tick woken while another waits ends at once, leaving the exit to it" 'kill -0 "$HOLDER" 2>/dev/null && kill -0 "$WAITER" 2>/dev/null && [ -e "$EX/A.22.json" ] && [ "$(count "$T/pass.calls")" = $((before + 4)) ]'
check "DS-1828 AC2/5: the refused wake records the tick lock holder and the exit left to the waiter" '[ "$(tick_record "$T/state" outcome)" = lock_held ] && [ "$(tick_record "$T/state" pid)" = "$HOLDER" ] && [ "$(tick_record "$T/state" wake_cause)" = exit ]'
kill "$HOLDER"; wait "$WAITER"
check "DS-1618 AC3: the waiting tick then handles both exits in one round" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ -z "$(ls -A "$EX")" ] && [ ! -e "$T/state/supervisor.tick.wait" ] && [ ! -e "$T/state/supervisor.tick.lock" ]'
before=$((before + 1)); rm -f "$WAKE"
# The same, with a push landing while it waits: the push's lines still get their pass.
HOLDER=$(sh -c 'sleep 4 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.13.json; ( sleep 2; rm -f "$EX/A.13.json"; printf 'intake: admitted ACME-10\n' > "$T/state/intake.pushed" ) &
out=$(tick); wait
check "DS-695: a woken tick that waited still passes a push that landed meanwhile" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ ! -e "$T/state/intake.pushed" ]'
before=$((before + 1))
# An interval after the last counted pass, a pass counts whatever woke it: an exit file never stops it.
old A.12.json; printf '2020-01-01T00:00:00.000Z\n' > "$COUNTED"
out=$(tick)
check "DS-695: once an interval has passed, the pass counts a quiet pass though an exit woke it" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ "$(tail -1 "$T/pass.args" | grep -c -- "--woken")" = 0 ]'
before=$((before + 4))
old A.3.json; touch "$T/exit.during"
out=$(tick)
check "DS-695 AC2: an exit landing while the pass runs gets one more round, no more, and both files go" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -z "$(ls -A "$EX")" ]'
sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.lock"
old A.4.json
out=$(tick)
check "DS-695: a tick whose pass is skipped for a lock leaves the exit for the run holding it" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -e "$EX/A.4.json" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$T/state/supervisor.lock"
out=$(tick)
check "DS-695: the next tick passes and consumes it" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ ! -e "$EX/A.4.json" ]'
old A.5.json; chmod 555 "$EX"
out=$(tick); out=$(tick)
chmod 755 "$EX"
check "DS-695 AC3: an exits folder that cannot be written to still gets a pass every tick, one round each" '[ "$(count "$T/pass.calls")" = $((before + 6)) ] && [ -e "$EX/A.5.json" ]'
rm -f "$EX/A.5.json" "$WAKE" "$COUNTED"
unset DESK_WAKE_GAP_MS

# ---- AC6 and AC7: one notification per new push, and nothing else pushed ---------------------
check "no notification while nothing needs the person" '[ "$(count "$T/notify.calls")" = 0 ]'
verdict '{"status":"show_person","code":11,"message":"NOTIFY: 2 item(s) need you","waiting":["B: FAILED — requeue it"],"parked":[{"key":"A","question":"which copy?"}],"notify":true,"push":[]}'
out=$(tick)
check "DS-140 AC10: parks and failures between check-ins push nothing" '[ "$(count "$T/notify.calls")" = 0 ]'
DIG='{"key":"digest:2026-10-22T17:00","text":"Check-in 17:00: 1 question(s), 0 decision(s) across 1 repo(s). /p.md"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[{\"key\":\"A\",\"question\":\"which copy?\"}],\"notify\":true,\"push\":[$DIG]}"
out=$(tick)
check "AC6: the check-in digest is one notification" '[ "$(count "$T/notify.calls")" = 1 ]'
check "AC6: it names the repo and carries the push text" 'grep -q "|desk: acme__widgets|Check-in 17:00: 1 question(s), 0 decision(s) across 1 repo(s). /p.md|$" "$T/notify.calls"'
out=$(tick)
check "AC7: the same push sends no second notification" '[ "$(count "$T/notify.calls")" = 1 ] && grep -q "notification: not sent, the last one already named digest:2026-10-22T17:00" "$LOG"'
URG='{"key":"urgent:acme__widgets:C","text":"C: PRODUCTION BROKEN: checkout 500s"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$DIG,$URG]}"
touch "$T/notify.fails"; out=$(tick); rm -f "$T/notify.fails"
check "a notification that fails is logged" 'grep -q "notification: failed .* the next pass tries again" "$LOG"'
out=$(tick)
check "a failed notification is sent again, carrying only what is new" '[ "$(count "$T/notify.calls")" = 2 ] && tail -1 "$T/notify.calls" | grep -q "|C: PRODUCTION BROKEN: checkout 500s|$"'
verdict "$NOTHING"; out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$URG]}"
out=$(tick)
check "a push that went away and came back notifies again" '[ "$(count "$T/notify.calls")" = 3 ]'
# A held PR's green push, kept while it is red at that head, is not sent again once it is green there.
HG='{"key":"hold:acme__widgets:H:abc","text":"H: PR #4 is green at abc"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG]}"; out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[],\"push_keep\":[\"hold:acme__widgets:H:abc\"]}"; out=$(tick)
check "DS-1157 AC4: a kept push sends nothing, and its key stays among those sent" '[ "$(count "$T/notify.calls")" = 4 ] && grep -q "hold:acme__widgets:H:abc" "$T/state/supervisor.json"'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG]}"; out=$(tick)
check "DS-1157 AC4: green again at that head, it is not pushed a second time" '[ "$(count "$T/notify.calls")" = 4 ]'
HG2='{"key":"hold:acme__widgets:J:def","text":"J: PR #5 is green at def"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[],\"push_keep\":[\"hold:acme__widgets:J:def\"]}"; out=$(tick)
check "DS-1157 AC4: a kept push never sent is not sent, nor recorded as sent" '[ "$(count "$T/notify.calls")" = 4 ] && ! grep -q "hold:acme__widgets:J:def" "$T/state/supervisor.json"'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG2]}"; out=$(tick)
check "DS-1157 AC4: so green at that head is its one push" '[ "$(count "$T/notify.calls")" = 5 ] && tail -1 "$T/notify.calls" | grep -q "J: PR #5 is green at def"'
verdict "$NOTHING"; out=$(tick)

# ---- DS-209: an expedited ticket intake or a push hands to the digest is pushed at once ----------
# handed_reg <at>: intake's register with X-1 handed on expedited, with its summary, and N-1 handed on plain.
handed_reg(){ printf '{"last_run":null,"tickets":{"X-1":{"at":"%s","outcome":"handed","text":"lane C: needs a plan","expedited":true,"summary":"Checkout 500s on retry"},"N-1":{"at":"%s","outcome":"handed","text":"size XL: it needs splitting"}}}\n' "$1" "$1" > "$T/state/intake.json"; }
handed_reg 2026-12-04T09:00:00.000Z; out=$(tick)
check "DS-209 AC1: an expedited ticket handed on is one notification naming it, its summary and why" '[ "$(count "$T/notify.calls")" = 6 ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|X-1 \"Checkout 500s on retry\" is expedited but cannot run unattended, so it was handed to the digest: lane C: needs a plan|$" && grep -q "^intake: notification: sent for X-1$" "$LOG"'
check "DS-209 AC3: a ticket handed on that is not expedited sends nothing" '! grep -q "N-1" "$T/notify.calls"'
check "DS-209 AC1: the item is still in the register the digest lists" 'node --input-type=module -e "import { handedByIntake } from \"$B/intake.mjs\"; process.exit(handedByIntake(\"$T/state\").some((h) => h.ticket === \"X-1\" && h.expedited) ? 0 : 1)"'
out=$(tick)
handed_reg 2026-12-04T10:00:00.000Z; out=$(tick)
check "DS-209 AC2: the same ticket handed on again by a later run sends no second notification" '[ "$(count "$T/notify.calls")" = 6 ]'
rm -f "$T/state/intake.json"; verdict "$NOTHING"; out=$(tick)

# ---- DS-2007: an investigation that started no work is pushed once, as the tick settles it -----------
# sreg <id>...: the watcher's register with an investigator started for each, long gone; sres <id> <json>: its result.
sreg(){ local i o=""; for i in "$@"; do o="$o\"$i\":{\"at\":\"2026-12-27T09:00:00.000Z\",\"outcome\":\"investigated\",\"started_at\":\"2026-12-27T09:00:00.000Z\",\"issue\":{\"short_id\":\"WEB-$i\",\"title\":\"Boom $i\",\"permalink\":\"https://acme.sentry.io/issues/$i/\"}},"; done
  printf '{"last_poll":null,"issues":{%s}}\n' "${o%,}" > "$T/state/sentry.json"; }
sres(){ mkdir -p "$T/state/investigators"; printf '%s\n' "$2" > "$T/state/investigators/$1.result.json"; }
NONE='{"done":true,"result":"no cause","reason":"a crawler","summary":"no actionable cause, nothing filed: a crawler","digest":"no actionable cause, nothing filed: a crawler","ended_at":"2026-12-27T09:05:00.000Z"}'
base=$(count "$T/notify.calls")
sreg 21; sres 21 "$NONE"
touch "$T/notify.fails"; out=$(tick); rm -f "$T/notify.fails"
check "DS-2007 AC4: a send that failed is logged and not recorded as sent" '[ "$(count "$T/notify.calls")" = "$base" ] && grep -q "^sentry: notification: failed .* for WEB-21; the next tick tries again" "$LOG"'
out=$(tick)
check "DS-2007 AC1: the next tick sends one notification naming the Sentry issue and why" '[ "$(count "$T/notify.calls")" = $((base + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|Sentry WEB-21 \"Boom 21\" was investigated and no work started: no actionable cause, nothing filed: a crawler|$"'
check "DS-2007 AC1: the digest still lists it" 'node --input-type=module -e "import { handedBySentry } from \"$B/sentry-watch.mjs\"; process.exit(handedBySentry(\"$T/state\").some((h) => h.ticket === \"WEB-21\") ? 0 : 1)"'
out=$(tick); out=$(tick)
check "DS-2007 AC4: later ticks send nothing more" '[ "$(count "$T/notify.calls")" = $((base + 1)) ]'
# unadmitted <ticket> <why>: the result of a Bug filed and not admitted.
unadmitted(){ printf '{"done":true,"result":"filed","ticket":"%s","admitted":false,"summary":"filed %s, but the push did not admit it: %s","digest":"d","ended_at":"2026-12-27T09:05:00.000Z"}' "$1" "$1" "$2"; }
# exped <ticket> <Sentry short id>: intake's register with the Bug handed on, carrying the expedite label.
exped(){ printf '{"last_run":null,"tickets":{"%s":{"at":"2026-12-27T09:04:00.000Z","outcome":"handed","text":"size XL","expedited":true,"summary":"Cart throws (Sentry %s)"}}}\n' "$1" "$2" > "$T/state/intake.json"; }
sreg 22; sres 22 "$(unadmitted DS-77 'size XL')"; out=$(tick); out=$(tick)
check "DS-2007 AC2: a Bug not admitted, in a repo with no expedite label, is one notification naming the issue, the ticket and why" '[ "$(count "$T/notify.calls")" = $((base + 2)) ] && tail -1 "$T/notify.calls" | grep -q "Sentry WEB-22 .*filed DS-77, but the push did not admit it: size XL|$"'
exped DS-77 WEB-22; out=$(tick)
check "DS-2007 AC3: that Bug handed on expedited afterwards sends no second notification" '[ "$(count "$T/notify.calls")" = $((base + 2)) ]'
sreg 23; sres 23 "$(unadmitted DS-78 'size XL')"; exped DS-78 WEB-23; out=$(tick); out=$(tick)
check "DS-2007 AC3: both paths seeing one Bug in the same tick send one notification, naming the issue, the ticket and why" '[ "$(count "$T/notify.calls")" = $((base + 3)) ] && tail -1 "$T/notify.calls" | grep -q "|DS-78 \"Cart throws (Sentry WEB-23)\" is expedited .*: size XL|$"'
rm -f "$T/state/intake.json"; out=$(tick)
check "DS-2007 AC3: nor once the expedited hand-off has left intake's register" '[ "$(count "$T/notify.calls")" = $((base + 3)) ]'
sreg 24 25; sres 24 '{"done":true,"result":"filed","ticket":"DS-79","admitted":true,"summary":"filed DS-79 at P2 and pushed it"}'; sres 25 '{"done":true,"result":"existing","ticket":"DS-5","summary":"already raised as DS-5"}'
node -e 'const fs = require("fs"), f = process.argv[1], r = JSON.parse(fs.readFileSync(f, "utf8")); r.issues["26"] = { at: "x", outcome: "capped", handed_at: "x", why: "cap", issue: { short_id: "WEB-26" } }; r.issues["27"] = { ...r.issues["25"], result: "no cause", digest: "d", ended_at: "x" }; fs.writeFileSync(f, JSON.stringify(r))' "$T/state/sentry.json"
out=$(tick)
check "DS-2007 AC5: an admitted Bug, an issue already ticketed, one capped, and one settled before this shipped send nothing" '[ "$(count "$T/notify.calls")" = $((base + 3)) ] && grep -q "WEB-24 investigated: filed DS-79" "$LOG" && grep -q "WEB-25 investigated: already raised" "$LOG"'
rm -rf "$T/state/sentry.json" "$T/state/sentry-pushed.json" "$T/state/investigators"; out=$(tick)

# ---- DS-736: Desk.app shows them while it runs, and Settings · Notifications -------------------
# The heartbeat names this shell ($$), which is alive; Desk's preferences sit where Electron keeps them.
NDIR="$HOME/.desk-autopilot/ui"; OUTBOX="$NDIR/notify-outbox.jsonl"; PREFS="$HOME/Library/Application Support/Desk/preferences.json"
mkdir -p "$NDIR" "$(dirname "$PREFS")"
# Desk has read the whole outbox (read: its size), unless $2 says how far.
size(){ if [ -f "$OUTBOX" ]; then wc -c < "$OUTBOX" | tr -d ' '; else echo 0; fi; }
beat(){ printf '{"pid":%s,"at":"%s","read":%s%s}\n' "$$" "${1:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}" "${2:-$(size)}" "${3:-}" > "$NDIR/notifier.json"; }
urgent(){ verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"urgent:acme__widgets:$1\",\"text\":\"$1: PRODUCTION BROKEN: checkout 500s\"}]}"; }
notified=$(count "$T/notify.calls")
beat; urgent SV-4021; out=$(tick)
check "DS-736 AC1: with Desk running, a production break goes to Desk's outbox and no osascript banner shows" '[ "$(count "$T/notify.calls")" = "$notified" ] && [ "$(count "$OUTBOX")" = 1 ] && jq -e ".key == \"urgent:acme__widgets:SV-4021\" and .route == \"/inbox/acme__widgets/SV-4021/parked\" and .title == \"desk: acme__widgets\" and (.body | contains(\"PRODUCTION BROKEN\"))" "$OUTBOX" >/dev/null && grep -q "^notification: sent to Desk for urgent:acme__widgets:SV-4021$" "$LOG"'
beat; out=$(tick)
check "DS-736 AC4: the next tick sends it by neither sender" '[ "$(count "$T/notify.calls")" = "$notified" ] && [ "$(count "$OUTBOX")" = 1 ]'
beat 2026-01-01T10:00:00Z; urgent SV-4022; out=$(tick)
check "DS-736 AC3: with Desk's heartbeat stale (quit at 10:00), the supervisor sends an osascript banner" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "SV-4022: PRODUCTION BROKEN" && [ "$(count "$OUTBOX")" = 1 ]'
out=$(tick)
check "DS-736 AC4: an item the supervisor sent is not sent again by either" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(count "$OUTBOX")" = 1 ]'
beat; printf '{"notifications":{"off":[],"quiet":null,"muted":[],"sender":"supervisor"}}\n' > "$PREFS"; urgent SV-4023; out=$(tick)
check "DS-736 AC5: set to Always the supervisor, it sends an osascript banner and Desk gets none" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && tail -1 "$T/notify.calls" | grep -q "SV-4023" && [ "$(count "$OUTBOX")" = 1 ]'
printf '{"notifications":{"off":["refused"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
verdict '{"status":"error","code":2,"message":"REFUSED: DS-736 turned off"}'; out=$(tick)
check "DS-736 AC6: with A pass is refused unchecked, a refused pass sends nothing and the log says so" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$OUTBOX")" = 1 ] && grep -q "^notification: not shown for the pass refused or failed: REFUSED: DS-736 turned off (turned off)$" "$LOG"'
printf '{"notifications":{"off":[],"quiet":null,"muted":["acme__widgets"],"sender":"desk"}}\n' > "$PREFS"
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"health:gh\",\"text\":\"gh check failed\"}]}"; out=$(tick)
check "DS-736 AC10: a muted repo's item sends nothing" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$OUTBOX")" = 1 ] && grep -q "^notification: not shown for health:gh (muted)$" "$LOG"'
urgent SV-4024; out=$(tick)
check "DS-736 AC9 (mutes): a production break in a muted repo is still sent" '[ "$(count "$OUTBOX")" = 2 ] && tail -1 "$OUTBOX" | grep -q SV-4024'
# Desk quits before it reads a line the supervisor already counts as told: the next tick shows it.
before=$(size); beat; urgent SV-4025; out=$(tick)
beat "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$before" ',"quit":true'; sent=$(count "$T/notify.calls"); out=$(tick)
check "DS-736 a line Desk quit before showing goes out by osascript on the next tick" '[ "$(count "$T/notify.calls")" = $((sent + 1)) ] && tail -1 "$T/notify.calls" | grep -q SV-4025 && grep -q "notification: sent for 1 Desk had not shown before it went$" "$LOG" && jq -e ".end == $(size)" "$NDIR/outbox-taken.json" >/dev/null'
out=$(tick)
check "DS-736 and only once" '[ "$(count "$T/notify.calls")" = $((sent + 1)) ]'
# Something new needs me: off by default, so a park alone sends nothing; turned on, each new one is told once.
printf '{"notifications":{"off":["needs"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
park='{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[{"key":"DS-9","question":"which copy?"}],"notify":true,"push":[]}'
beat; n0=$(count "$OUTBOX"); verdict "$park"; out=$(tick)
check "DS-736 with Something new needs me off, a new park sends nothing" '[ "$(count "$OUTBOX")" = "$n0" ]'
printf '{"notifications":{"off":[],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
beat; out=$(tick)
check "DS-736 with it on, the park is told once, opening its item" '[ "$(count "$OUTBOX")" = $((n0 + 1)) ] && tail -1 "$OUTBOX" | jq -e ".key == \"needs:DS-9: which copy?\" and .route == \"/inbox/acme__widgets/DS-9/parked\"" >/dev/null'
beat; out=$(tick)
check "DS-736 and not again while it stands" '[ "$(count "$OUTBOX")" = $((n0 + 1)) ]'
rm -rf "$NDIR" "$HOME/Library/Application Support/Desk"

# ---- A pass refused on the lock another took after the tick looked, and the exits it leaves ----
verdict '{"status":"error","code":2,"message":"another orchestrator holds the lock","held":{"outcome":"pass_running","lock":"orchestrator.lock","pid":4242,"age_ms":7000}}'
TICKS="$T/state/supervisor.ticks.jsonl"; rm -f "$WAKE" "$TICKS"; old A.30.json
out=$(DESK_WAKE_GAP_MS=0 tick)
check "DS-1828 AC3: a pass that refused on the lock is recorded with the running pass's pid and age" '[ "$(tick_record "$T/state" outcome)" = pass_running ] && [ "$(tick_record "$T/state" pid)" = 4242 ] && [ "$(tick_record "$T/state" age_ms)" = 7000 ]'
check "DS-1828 AC5: an exit the round has read is no wake" '[ "$(count "$TICKS")" = 1 ] && [ "$(tick_record "$T/state" wake_cause)" = timer ]'
rm -f "$WAKE" "$TICKS"; old A.31.json; touch "$T/exit.during"
out=$(DESK_WAKE_GAP_MS=0 tick)
check "DS-1828 AC5: an exit landing during the round is its record's next wake, and not the next round's" '[ "$(jq -r .wake_cause "$TICKS" | tr "\n" " ")" = "exit timer " ]'
rm -f "$WAKE" "$COUNTED" "$TICKS"

# ---- AC8: only the approvals recorded with the batch are passed on -----------------------------
config ask yes; verdict "$NOTHING"; : > "$T/pass.calls"
out=$(AUTOPILOT_USER_APPROVED=1 tick)
check "AC8: no approval recorded, none passed on, even one in the environment" '[ "$(cat "$T/pass.calls")" = "- -" ] && grep "approvals passed on:" "$LOG" | tail -1 | grep -q "approvals passed on: none$"'
queue true '{"workers":true,"base_push":true}' "$RUNNING"; : > "$T/pass.calls"
out=$(tick)
check "the recorded approvals are passed on" '[ "$(cat "$T/pass.calls")" = "1 1" ] && grep "approvals passed on:" "$LOG" | tail -1 | grep -q "approvals passed on: workers, base push$"'
config yes yes; queue true '{}' "$RUNNING"

# ---- DS-872: a config row today's readers refuse stops the tick before the pass ---------------------
SECTION4="$EVIDENCE_BAD"; config yes yes; verdict "$NOTHING"
calls=$(count "$T/pass.calls"); n=$(started); notified=$(count "$T/notify.calls")
out=$(tick); rc=$?
check "DS-872 AC1: a refused row runs no pass and starts no driver that tick" '[ $rc -eq 0 ] && [ "$(count "$T/pass.calls")" = "$calls" ] && [ "$(started)" = "$n" ] && grep -q "config check: no pass run, no worker spawned" "$LOG"'
check "DS-872 AC2: one push names the row, the items and the form expected" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -qF "config check: no pass runs until this row is fixed: INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" && tail -1 "$T/notify.calls" | grep -qF "\`none\` must stand alone"'
check "DS-872 AC2: the log records the same line" 'grep -qF "config check: no pass runs until this row is fixed: INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" "$LOG" && grep -q "^notification: sent for this row$" "$LOG"'
# DS-1462 AC5: such a tick writes no heartbeat, so its record says the supervisor ticked, which row kept
# it from a pass, and that the row's push was shown: a stall check then names the row, never a supervisor
# that stopped (test_repo_stall.mjs reads the same record).
check "DS-1462 AC5: a refused row's tick records that it ticked, the row, and that its push was shown" '[ "$(ticked_age)" -lt 60 ] && ticked | grep -qF "{\"by\":\"config\",\"rows\":[\"INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" && ticked | grep -q "\"told\":true}$"'
out=$(tick)
check "DS-872 AC3: a second tick with the row unchanged sends no second push and still runs no pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(count "$T/pass.calls")" = "$calls" ] && grep -q "^notification: not sent, the last one already named this row$" "$LOG"'
check "DS-1462 AC5: that tick keeps the row told, its push not sent again" 'ticked | grep -q "\"by\":\"config\".*\"told\":true}$"'
out=$(DESK_CONFIG_PREFLIGHT=off tick)
check "DS-872 AC6: with DESK_CONFIG_PREFLIGHT=off the pass runs as today, and the log says the check is off" '[ "$(count "$T/pass.calls")" = $((calls + 1)) ] && grep -q "config check: off (DESK_CONFIG_PREFLIGHT=off)" "$LOG" && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
SECTION4='| Evidence workflow | `pr-evidence.yml` |'; config yes yes
out=$(tick)
check "DS-872 AC4: once the row is fixed the pass runs as normal" '[ "$(count "$T/pass.calls")" = $((calls + 2)) ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
check "DS-1462 AC5: and the tick record holds nothing" '[ "$(ticked)" = null ]'
SECTION4='| Local services | `Typesense on port 8108` |'; config yes yes
out=$(tick)
check "DS-872 AC5: a row that only warns today (Local services written in words) never blocks: the pass runs, nothing is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 3)) ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
SECTION4="$EVIDENCE_BAD"; config yes yes
out=$(tick)
check "DS-872: the row refused again after a fix is pushed again" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
# Two rows refused: one fixed while the other still blocks, then broken again, is pushed again.
CHECKS_BAD='| Required checks | `none` `ci` |'
SECTION4="$EVIDENCE_BAD"$'\n'"$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: a second refused row is pushed, the first is not again" '[ "$(count "$T/notify.calls")" = $((notified + 3)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Required checks" && ! tail -1 "$T/notify.calls" | grep -qF "§4 Evidence workflow" && grep -q "^notification: sent for this row$" "$LOG"'
SECTION4="$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: the row still refused is not pushed again while the other is fixed" '[ "$(count "$T/notify.calls")" = $((notified + 3)) ] && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
SECTION4="$EVIDENCE_BAD"$'\n'"$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: a row fixed while another still blocked is pushed again when it comes back" '[ "$(count "$T/notify.calls")" = $((notified + 4)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Evidence workflow" && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
# `none` beside a note on a value row is read as `none` today, and the collision budget's reader catches
# the refusal and falls back: neither blocks.
SECTION4='| In-progress state | `none` `(no tracker)` |'; config yes yes
out=$(tick)
check "DS-872: a value row holding \`none\` beside a note never blocks: the pass runs, nothing is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 4)) ] && [ "$(count "$T/notify.calls")" = $((notified + 4)) ]'
SECTION4='| Package manager | `none` `pnpm` |'; config yes yes
out=$(tick)
check "DS-872: a value row a worker reads as a list (Package manager) holding \`none\` beside an item blocks and is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 4)) ] && [ "$(count "$T/notify.calls")" = $((notified + 5)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Package manager"'
SECTION4=$'| Done state | `Done` |\n\n## 3b. Tuning\n| Field | Value |\n|---|---|\n| Per-file collision budget | `none` `2` |'; config yes yes
out=$(tick)
check "DS-872: a collision budget mixing \`none\`, which the pass reads past, never blocks" '[ "$(count "$T/pass.calls")" = $((calls + 5)) ] && [ "$(count "$T/notify.calls")" = $((notified + 5)) ]'
SECTION4=""; config yes yes
out=$(tick)

# ---- AC9: an idle batch runs nothing until it changes -------------------------------------------
DONE='{"A":{"key":"A","state":"done","result":{"pr":7}},"B":{"key":"B","state":"failed"}}'
queue true '{}' "$DONE"; : > "$T/pass.calls"; n=$(started)
notified=$(count "$T/notify.calls")
verdict "{\"status\":\"idle\",\"code\":11,\"message\":\"IDLE\",\"waiting\":[\"B: FAILED — requeue it\"],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"digest:2026-10-23T08:00\",\"text\":\"Check-in 08:00\"}]}"
touch "$T/notify.fails"; out=$(tick); rm -f "$T/notify.fails"
check "an idle batch whose notification failed is not recorded idle" '! grep -q "batch b1 is idle" "$LOG"'
check "DS-1812 AC1: so the unblock pass's step is told, and asks for no driver there" '[ "$(tail -1 "$T/unblock-step.calls")" = "step --idle=standing" ]'
out=$(tick)
check "DS-1812 AC1: once it is recorded, the step reads it itself" '[ "$(tail -1 "$T/unblock-step.calls")" = step ]'
check "the idle pass is logged and the batch recorded idle" '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "batch b1 is idle" "$LOG"'
check "DS-140: a finished batch pushes only its push entries" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Check-in 08:00|$"'
# The last pass's heartbeat, 20 minutes old, with the next tick it planned long past.
BEAT=$(node -e 'import(process.argv[1]).then((m) => console.log(m.beatFile(process.argv[2], process.argv[3])))' "$B/borrow.mjs" "$T/state" "$DESK_QUEUE")
mkdir -p "$T/state/orchestrators"
node -e 'const t = Date.now() - 20 * 60000; require("fs").writeFileSync(process.argv[1], JSON.stringify({ queue: process.argv[2], batch: "b1", pid: 1, at: new Date(t).toISOString(), next: new Date(t + 180000).toISOString() }))' "$BEAT" "$DESK_QUEUE"
t0=$(node -e 'console.log(Date.now())')
out=$(tick); out=$(tick)
check "AC9: no pass once the batch is idle" '[ "$(count "$T/pass.calls")" = 2 ]'
check "AC9: no merge driver once the batch is idle" '[ "$(started)" = "$n" ]'
# DS-396 AC2: the idle tick runs no pass, so it refreshes the heartbeat itself: `at` the tick's time,
# `next` the agent's next tick, and desk-q's liveBeat reads the batch as live again.
every=$(grep -A1 '<key>StartInterval</key>' "$PL" | grep -oE '[0-9]+')
check "DS-396 AC2: an idle tick's heartbeat is at the tick's time, its next one interval on, live, and keeps the last pass's time" \
  '[ "$(node -e "import(process.argv[1]).then((m) => { const b = JSON.parse(require(\"fs\").readFileSync(process.argv[2], \"utf8\")); const at = Date.parse(b.at), t0 = Number(process.argv[3]); const lb = m.lastBeat(process.argv[6], process.argv[5]); console.log([at >= t0 && at <= Date.now(), Date.parse(b.next) - at === Number(process.argv[4]) * 1000, b.queue === process.argv[5] && b.batch === \"b1\", m.liveBeat(lb), t0 - lb.pass >= 20 * 60000 && t0 - lb.pass < 21 * 60000].join(\" \")); })" "$B/borrow.mjs" "$BEAT" "$t0" "$every" "$DESK_QUEUE" "$T/state")" = "true true true true true" ]'
notified=$(count "$T/notify.calls")
echo '{"status":"sent","push":{"key":"digest:2026-10-23T17:00","text":"Check-in 17:00: 1 question(s)"}}' > "$T/checkin.json"
out=$(tick); out=$(tick)
check "DS-140: an idle batch still pushes the check-in, once, and runs no pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Check-in 17:00: 1 question(s)|$" && [ "$(count "$T/pass.calls")" = 2 ]'
# A check-in Settings · Notifications holds back still counts as told for the repo.
PREFS="$HOME/Library/Application Support/Desk/preferences.json"; mkdir -p "$(dirname "$PREFS")"
printf '{"notifications":{"off":["digest"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
notified=$(count "$T/notify.calls")
echo '{"status":"sent","push":{"key":"digest:2026-10-23T20:00","text":"Check-in 20:00"}}' > "$T/checkin.json"
out=$(tick)
check "DS-1356 AC3: a check-in held back by Settings · Notifications is recorded in once-pushed.json" '[ "$(count "$T/notify.calls")" = "$notified" ] && grep -q "idle check-in: notification not shown for digest:2026-10-23T20:00 (turned off)$" "$LOG" && grep -rqF "digest:2026-10-23T20:00" --include=once-pushed.json "$T"'
rm -rf "$HOME/Library/Application Support/Desk"
rm -f "$T/checkin.json"
touch "$T/checkin.hangs"; s0=$SECONDS
out=$(DESK_CHECKIN_TIMEOUT_MS=1000 tick); rc=$?
rm -f "$T/checkin.hangs"
check "DS-225 AC5: a check-in that hangs is killed at its timeout and the tick carries on" '[ $rc -eq 0 ] && [ $((SECONDS - s0)) -lt 30 ] && grep -q "idle check-in: timed out after 1s and was killed; the next tick tries again" "$LOG" && ! pgrep -f "$T/bin/digest.mjs" >/dev/null'
# A driver an earlier pass started that stops while the batch is idle is still reported, and notified.
DL="$T/state/merge-driver.log"; touch "$DL"
node -e 'const fs = require("fs"); const [f, from] = process.argv.slice(1); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.driver = { pid: 999999, started: "2026-10-23T09:00:00.000Z", from: Number(from), failures: 1, notified: false }; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$(wc -c < "$DL" | tr -d ' ')"
printf '00:00:02Z FAIL: gh is signed out while idle\n00:00:02Z merge driver exited 1\n' >> "$DL"
notified=$(count "$T/notify.calls"); n=$(started)
out=$(tick)
check "DS-225 AC1/AC3: an idle tick logs why the driver stopped and notifies, running no pass" 'grep -q "^merge driver: stopped (pid 999999, started .*, exit 1): FAIL: gh is signed out while idle$" "$LOG" && [ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "failed 2 starts in a row: FAIL: gh is signed out while idle|$" && [ "$(count "$T/pass.calls")" = 2 ] && [ "$(started)" = "$n" ]'
out=$(tick)
check "DS-225: the next idle tick logs nothing new about the driver" '[ "$(grep -c "999999" "$LOG")" = 1 ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
# The auto-release's push from an idle tick's maintenance step goes out once.
echo "console.log(JSON.stringify({ hold: false, lines: ['release: red'], push: [{ key: 'release-failed-abc', text: 'main tests check failed on abc' }] }));" > "$T/bin/maintenance.mjs"
notified=$(count "$T/notify.calls")
out=$(tick); out=$(tick)
check "DS-276 AC3: an idle tick pushes the maintenance step's push, once" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|main tests check failed on abc|$" && grep -q "idle maintenance: notification sent for release-failed-abc" "$LOG"'
echo "console.log(JSON.stringify({ hold: false, lines: [] }));" > "$T/bin/maintenance.mjs"
out=$(sup status)
check "status says the batch is idle" 'grep -q "batch b1: idle" <<< "$out"'
mkdir -p "$T/state/closed-out"
printf '{"ticket":"B","how":"merged","pr":9,"at":"2026-10-23T09:00:00.000Z","queue":"%s"}\n' "$T/elsewhere.json" > "$T/state/closed-out/B.json"
out=$(tick)
check "DS-180 a close-out note for another queue leaves the batch idle" '[ "$(count "$T/pass.calls")" = 2 ]'
printf '{"ticket":"B","how":"merged","pr":9,"at":"2026-10-23T09:00:00.000Z","queue":"%s"}\n' "$DESK_QUEUE" > "$T/state/closed-out/B.json"
out=$(tick)
check "DS-180 an interactive close-out's note ends the idle, so a pass reads it" '[ "$(count "$T/pass.calls")" = 3 ]'
rm -f "$T/state/closed-out/B.json"
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"B":{"key":"B","state":"triaged"}}'
verdict "$NOTHING"
out=$(tick)
check "a ticket requeued into the batch runs passes again" '[ "$(count "$T/pass.calls")" = 4 ]'
queue true '{}' "$DONE" b2
out=$(tick)
check "a new batch runs passes again" '[ "$(count "$T/pass.calls")" = 5 ]'

# ---- DS-1130: with no worker running, an idle tick pushes the item that frees the most, once --------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
echo '{"push":{"key":"unblock:widgets:B:failed","text":"Nothing is running. Answer B first"},"lines":[]}' > "$T/unblock.json"
notified=$(count "$T/notify.calls")
out=$(tick); out=$(tick)
check "DS-1130 AC1: an idle tick with no worker running pushes the step's item" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Nothing is running. Answer B first|$" && grep -q "idle unblock: notification: sent for unblock:widgets:B:failed$" "$LOG"'
out=$(tick)
queue true '{}' "$DONE" b5
out=$(tick); out=$(tick)
check "DS-1130 AC2: the item pushed is not pushed again, by the next idle tick or after a pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(grep -c "idle unblock:" "$LOG")" = 1 ] && grep -q "unblock:widgets:B:failed" "$T/state/unblock-pushed.json"'
queue true '{}' "$RUNNING" b6
echo '{"push":{"key":"unblock:widgets:C:parked","text":"Nothing is running. Answer C first"},"lines":[]}' > "$T/unblock.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: with a worker running, an idle tick pushes nothing" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
# A tick pinned to an idle batch still sees a worker running in another of the repo's batches.
queue true '{}' "$DONE" b7
SIB="$T/desk/repos/acme__widgets/batches/SIB-1"
mkdir -p "$SIB" && printf '{"version":1,"batch":"SIB-1","supervised":true,"approved":{},"tickets":%s}\n' "$RUNNING" > "$SIB/queue.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: a tick pinned to an idle batch pushes nothing while another batch runs a worker" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
# A base conflict fix is a worker too, recorded on its batch rather than as a running ticket.
printf '{"version":1,"batch":"SIB-1","supervised":true,"approved":{},"base_fix":{"running":"sid-bf"},"tickets":%s}\n' "$DONE" > "$SIB/queue.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: nor while another batch's base conflict fix runs, with no ticket running" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
rm -rf "$SIB"
out=$(tick); out=$(tick)
check "DS-1130 AC1: once that worker is gone, the same idle batch pushes" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && grep -q "idle unblock: notification: sent for unblock:widgets:C:parked$" "$LOG"'
rm -f "$T/unblock.json"
# DS-1810: every tick runs the unblock pass's step, told whether a worker runs, and logs what it says.
queue true '{}' "$DONE" b7
echo '{"lines":["no worker for 2 pass(es), 1 ticket(s) blocked (report, nothing done)","would do: merge #7"]}' > "$T/unblock-step.json"
: > "$T/unblock-step.calls"
out=$(tick)
check "DS-1810 AC1: a tick with no worker running runs the step once and logs its lines, pushing nothing" '[ "$(cat "$T/unblock-step.calls")" = step ] && grep -q " unblock pass: no worker for 2 pass(es), 1 ticket(s) blocked (report, nothing done)$" "$LOG" && grep -q "^would do: merge #7$" "$LOG" && [ "$(count "$T/notify.calls")" = $((notified + 2)) ]'
rm -f "$T/unblock-step.json"
queue true '{}' "$RUNNING" b6
out=$(tick)
check "DS-1810 AC2: with a worker running the step still runs, told so" '[ "$(tail -1 "$T/unblock-step.calls")" = "step --busy" ] && [ "$(grep -c " unblock pass:" "$LOG")" = 1 ]'
# DS-1812: the step asks for the merge driver, which the same tick starts.
queue true '{}' "$DONE" b7
was=$(started); out=$(tick)
check "DS-1812 AC1 control: this tick starts no driver of its own accord" '[ "$(started)" = "$was" ]'
echo '{"lines":["asked for: restart the merge driver b7"],"driver":true}' > "$T/unblock-step.json"
out=$(tick)
check "DS-1812 AC1: a step that asks for the merge driver has the same tick start it, after its line" '[ "$(started)" = $((was + 1)) ] && [ "$(grep -n "unblock pass: asked for: restart the merge driver b7$" "$LOG" | tail -1 | cut -d: -f1)" -lt "$(grep -n "^merge driver: started" "$LOG" | tail -1 | cut -d: -f1)" ]'
check "DS-1812 AC1: and has the start recorded, for no batch by name, as no pass asked" 'tail -1 "$T/unblock-starting.calls" | grep -qE "^[0-9]+ --since=[0-9T:.Z-]+$"'
rm -f "$T/unblock-step.json"
# The pass itself leaves a ticket to merge, and the step asks for nothing.
queue true '{}' '{"A":{"key":"A","state":"triaged"}}' b8; verdict "$NOTHING"
: > "$T/unblock-starting.calls"; waitlines "$T/driver.batches" "$(started)"; was=$(started); before=$(count "$T/driver.batches"); out=$(tick)
check "DS-1812 AC1: a driver a pass asks for is recorded for that batch, before it starts" '[ "$(started)" = $((was + 1)) ] && [ "$(count "$T/unblock-starting.calls")" = 1 ] && grep -qE "^$before --since=[0-9T:.Z-]+ --wanted=standing$" "$T/unblock-starting.calls"'
check "DS-1812 AC4: the round's step was told that batch wants the driver, so its start is counted first" '[ "$(tail -1 "$T/unblock-step.calls")" = "step --wanted=standing" ]'
check "DS-1812 AC4: and the step and the start name the same tick, whose repairs are counted together" '[ "$(tail -2 "$T/unblock-tick.calls" | cut -d" " -f1 | tr "\n" " ")" = "step starting " ] && tail -1 "$T/unblock-tick.calls" | grep -qE " --tick=[0-9T:.Z-]+$" && [ "$(tail -2 "$T/unblock-tick.calls" | cut -d" " -f2 | sort -u | wc -l | tr -d " ")" = 1 ]'
# The tick has made its 3 repairs, so the start waits, and the next tick makes it though no pass asks again.
queue true '{}' '{"A":{"key":"A","state":"triaged"}}' b9; verdict "$NOTHING"
echo '{"lines":["the start waits for the next tick"],"hold":true}' > "$T/unblock-starting.json"
waitlines "$T/driver.batches" "$(started)"; was=$(started); out=$(tick)
check "DS-1812 AC4: a start the unblock pass holds is not made in that tick, and is logged" '[ "$(started)" = "$was" ] && grep -q "unblock pass: the start waits for the next tick$" "$LOG" && grep -q "driver_held" "$T/state/supervisor.json"'
rm -f "$T/unblock-starting.json"
queue true '{}' '{"B":{"key":"B","state":"failed"}}' b9
out=$(tick)
check "DS-1812 AC4: the next tick starts it, and no start is held any more" '[ "$(started)" = $((was + 1)) ] && ! grep -q "driver_held" "$T/state/supervisor.json"'
queue true '{}' "$DONE" b2

# ---- DS-269: an idle batch rechecks on a timer, and any answer to a park wakes it -------------------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-269 an idle batch with a failed ticket runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
# backdate <seconds>: moves the recorded idle that far into the past, as if the batch had sat idle that
# long, so an interval passes without the test waiting it out. Each case below backdates 10 minutes
# and sets a 5-minute interval: a tick on a loaded machine never takes the difference.
# The first idle is 10 minutes old by the recheck, so a 5-minute interval runs a pass after it only if
# that pass did not record the idle again.
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-269 AC1 once the interval has passed, the next tick runs a pass anyway" '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "a park is answered, or 30 minutes pass with anything parked, failed or held behind a blocker in no batch" "$LOG"'
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-269 AC1 that pass starts the interval again" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}}}' b3
out=$(tick); out=$(DESK_IDLE_RECHECK_MS=1 tick)
check "DS-269 AC1 a batch with nothing parked or failed still runs none" '[ "$(count "$T/pass.calls")" = 3 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"P":{"key":"P","state":"parked","lane":"A","park":{"question":"which colour?","since":"2020-01-01T09:00:00.000Z"}}}' b4
mkdir -p "$T/state/briefings"
printf '# Briefing for P\n\n## Answer from the user (2020-01-01T09:30:00Z)\n\nan answer the last pass already had\n' > "$T/state/briefings/P.md"
out=$(tick); out=$(tick)
check "DS-269 AC5 an answer older than the idle wakes nothing" '[ "$(count "$T/pass.calls")" = 4 ]'
# The idle is 10 minutes old (inside the 30-minute recheck), so an answer stamped this second is after it.
backdate 600
printf '\n## Answer from the user (%s)\n\nblue\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$T/state/briefings/P.md"
out=$(tick)
check "DS-269 AC5 an answer to a park never handed on ends the idle: a pass runs" '[ "$(count "$T/pass.calls")" = 5 ]'
out=$(tick)
check "DS-269 AC5 once a pass has run, the same answer wakes it no more" '[ "$(count "$T/pass.calls")" = 5 ]'
queue true '{}' "$DONE" b5

# ---- DS-815: an idle batch held only behind blockers in no batch rechecks on the timer too ---------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
queue true '{}' '{"H":{"key":"H","state":"parked","held_by":"X-1","held_outside":"X-1","park":{"question":"held by orchestrator: blocked by X-1"}}}' b6
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-815 an idle batch held behind an outside blocker runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-815 AC1 once the interval has passed, a batch held only behind an outside blocker runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"H":{"key":"H","state":"parked","held_by":"A","held_outside":"X-9","park":{"question":"held by orchestrator: blocked by A"}}}' b7
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-815 AC2 a batch held only behind blockers inside it, an outside key a release left behind included, runs no extra pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'
queue true '{}' "$DONE" b8

# ---- DS-836: an idle batch recording a PR no ticket owns rechecks on the timer, so a pass drops it ---
# Every ticket done and nothing parked, failed or held, so only the recorded PR can make it recheck.
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
tl_queue(){ printf '{"version":1,"batch":"%s","supervised":true,"approved":{},%s"tickets":%s}\n' "$1" "$2" "$SETTLED" > "$DESK_QUEUE"; }
tl_queue b836 '"ticketless_prs":[{"pr":10,"title":"t","branch":"fix/x","since":null}],'
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-836 AC2 an idle batch recording a ticketless PR runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ] && grep -q "or a PR no ticket owns still recorded" "$LOG"'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-836 AC2 once the interval has passed, it runs a pass, which reads the PR merged or closed" '[ "$(count "$T/pass.calls")" = 2 ]'
tl_queue b836c ''
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-836 the same settled batch with no PR recorded runs no pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'

# ---- DS-1164: with the standing promotion item on, the idle standing batch rechecks on the timer ----
# Only a pass refreshes the item, and a merge or a check finishing on main changes nothing the
# fingerprint reads, so the same settled batch runs a pass once the interval has passed.
SECTION4=$'| Promotion ref | `origin/production` |\n| Promotion: standing item | `on` |'; config yes yes
tl_queue b1164 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1164 the idle standing batch with the item on runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1164 once the interval has passed, it runs a pass, which refreshes the standing promotion item" '[ "$(count "$T/pass.calls")" = 2 ]'
SECTION4=$'| Promotion ref | `origin/production` |\n| Promotion: standing item | `off` |'; config yes yes
tl_queue b1164b ''
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1164 with the item off, the same settled batch runs no pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'
SECTION4=""; config yes yes

# ---- the free-slot rows end the standing batch's idle, and with Propose on it rechecks ------
# Every ticket done and nothing parked, so only the rows can make it pass. The candidates' interval is
# 30 minutes, so each case backdates the idle 1900 seconds. The pass pushes one item each time.
slot_rows(){ SECTION3B="| Propose candidates for a free slot | \`off\` | \`$1\` |
| Admit candidates for a free slot | \`off\` | \`$2\` |"; config yes yes; }
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[{"key":"slot:J-1","text":"J-1 is ready to admit"}]}'
slot_rows off off; tl_queue b1237 ''
: > "$T/pass.calls"; n1237=$(count "$T/notify.calls")
out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC3 with both rows off, an idle batch runs no pass once the candidates' interval has passed" \
  '[ "$(count "$T/pass.calls")" = 1 ] && ! grep -q "candidates for a free slot on" "$LOG"'
# Undo the backdate, so only the row change, not the interval, can end the idle at the next tick.
backdate -1900; slot_rows on off; out=$(tick)
check "DS-1237 AC4 turning Propose on ends the idle at the next tick, and the idle line names the timer" \
  '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "or 30 minutes pass with candidates for a free slot on (config §3b)" "$LOG"'
out=$(tick)
check "DS-1237 AC2 with Propose on, no pass runs before the interval" '[ "$(count "$T/pass.calls")" = 2 ]'
backdate 1900; out=$(tick)
check "DS-1237 AC2 with Propose on and Admit off, a pass runs once the interval passes, pushing nothing already pushed" \
  '[ "$(count "$T/pass.calls")" = 3 ] && [ "$(count "$T/notify.calls")" = $((n1237 + 1)) ]'
slot_rows on on; out=$(tick)
check "DS-1237 AC4 turning Admit on ends the idle at the next tick" '[ "$(count "$T/pass.calls")" = 4 ]'
out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC1 with both on, the idle batch runs a pass once the interval has passed" '[ "$(count "$T/pass.calls")" = 5 ]'
slot_rows off off; out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC4 turning both off ends the idle once more, and then the batch stays idle" '[ "$(count "$T/pass.calls")" = 6 ]'
node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); delete s.idle_slots; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json"
out=$(tick)
check "DS-1237 AC3 an idle recorded before the rows were kept, with both off, runs no pass" '[ "$(count "$T/pass.calls")" = 6 ]'
# DS-1406 AC4: with both rows off, the person's own tickets the last listing named wake a pass on the
# same interval, so it times their wait (candidates.mjs ownWaitLines); none named, none runs.
printf '{"at":"2026-01-01T00:00:00Z","own_only":true,"lines":[],"own":["J-1"]}\n' > "$T/state/candidates.json"
# Undo the earlier backdate, so only the interval passing can end the idle.
backdate -1900; out=$(tick)
check "DS-1406 AC4 with both rows off and the person's own ticket listed, no pass runs before the interval" '[ "$(count "$T/pass.calls")" = 6 ]'
backdate 1900; out=$(tick)
check "DS-1406 AC4 with both rows off and the person's own ticket listed, the idle batch runs a pass once the interval has passed" '[ "$(count "$T/pass.calls")" = 7 ]'
printf '{"at":"2026-01-01T00:00:00Z","own_only":true,"lines":[],"own":[]}\n' > "$T/state/candidates.json"
out=$(tick); backdate 1900; out=$(tick)
check "DS-1406 AC4 with none of theirs listed, it stays idle" '[ "$(count "$T/pass.calls")" = 7 ]'
rm -f "$T/state/candidates.json"
SECTION3B=""; config yes yes
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'

# ---- DS-1121: a batch idle on its tickets still starts the merge driver for a fenced PR no ticket owns
n=$(started); tl_queue b1121 '"ticketless_prs":[{"pr":11,"title":"t","branch":"fix/y","since":null}],'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1121 AC1 an idle batch recording a fenced PR no ticket owns starts the merge driver for it" '[ "$(started)" = $((n + 1)) ] && grep -q "is idle: a merge driver only for #11, which no ticket owns" "$LOG"'
n=$(started); tl_queue b1121b '"ticketless_prs":[{"pr":12,"title":"t","branch":"fix/z","since":null,"fence":false}],'
out=$(tick)
waitlines "$T/driver.calls" "$(started)"
check "DS-1460 AC2 one with no desk fence starts the merge driver too: desk adopts it" '[ "$(started)" = $((n + 1)) ]'
config yes ask; n=$(started); tl_queue b1121c '"ticketless_prs":[{"pr":13,"title":"t","branch":"fix/w","since":null}],'
sed -i.bak 's/"approved":{}/"approved":{"merge":true}/' "$DESK_QUEUE"
out=$(tick)
check "DS-1121 nor one desk may merge only by the batch's Stage 3 approval" '[ "$(started)" = "$n" ]'
# One of desk's own housekeeping PRs starts it there too once the person approved it at the head recorded.
hk_head=$(printf 'a%.0s' $(seq 40))
hk_queue(){ tl_queue "$1" '"ticketless_prs":[{"pr":15,"title":"t","branch":"desk-design-migrate/main","since":null,"head":"'"$hk_head"'"}],'; sed -i.bak 's/"approved":{}/"approved":{"merge":true}/' "$DESK_QUEUE"; }
n=$(started); hk_queue b2018; out=$(tick)
check "DS-2018 one of desk's housekeeping PRs not approved starts none there" '[ "$(started)" = "$n" ]'
printf '{"approved":{"15":{"head":"%s","target":"main","at":"2026-01-01T00:00:00Z"}}}\n' "$hk_head" > "$T/state/housekeeping.json"
hk_queue b2018b; out=$(tick); waitlines "$T/driver.calls" "$((n + 1))"
check "DS-2018 AC4 once approved at its head it starts the merge driver" '[ "$(started)" = $((n + 1)) ]'
printf '{"approved":{"15":{"head":"%s","target":"feat/other","at":"2026-01-01T00:00:00Z"}}}\n' "$hk_head" > "$T/state/housekeeping.json"
n=$(started); hk_queue b2018c; out=$(tick)
check "DS-2018 one approved into another base starts none there" '[ "$(started)" = "$n" ]'
rm -f "$T/state/housekeeping.json"
config yes yes

# ---- DS-1228: an empty standing queue still starts the merge driver, on a tick that runs no pass too --
# The fake driver exits at once, so each tick finds none holding the lock, as after a reboot.
SETTLED='{}'
n=$(started); : > "$T/pass.calls"; tl_queue b1228 '"ticketless_prs":[{"pr":14,"title":"t","branch":"fix/v","since":null}],'
out=$(tick); waitlines "$T/driver.calls" "$(started)"; out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1228 AC2 an empty standing queue recording a fenced PR no ticket owns starts the merge driver, on the idle tick too" \
  '[ "$(started)" = $((n + 2)) ] && [ "$(count "$T/pass.calls")" = 1 ]'
n=$(started); tl_queue b1228b ''
out=$(tick); out=$(tick)
check "DS-1228 an empty standing queue with nothing to merge and §4 Dependabot merge unset starts none" '[ "$(started)" = "$n" ]'
SECTION4='| Dependabot merge | `patch` |'; config yes yes
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1228 AC1 with §4 Dependabot merge admitting a bump, an empty standing queue starts the merge driver" '[ "$(started)" = $((n + 1)) ]'
n=$(started); SECTION4=""; SECTION3B=$'| Auto-unblock | `shadow` | `on` |\n| Unblock: untended Dependabot PRs | `shadow` | `on` |'; config yes yes
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1816 AC3 so does the rule for untended Dependabot PRs, with §4 Dependabot merge unset" '[ "$(started)" = $((n + 1)) ]'
SECTION3B=""; SECTION4='| Dependabot merge | `patch` |'
n=$(started); config yes ask; out=$(tick)
check "DS-1228 nor does it under only a batch's Stage 3 approval" '[ "$(started)" = "$n" ]'
SECTION4=""; config yes yes
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b836b

# ---- DS-1216: an idle batch with a ticket still owed its tracker Done step rechecks on the timer -----
# Only a pass sees the last PR on its key merged and moves it, so the owed step makes the batch recheck.
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7},"tracker_done":"due"}}'
tl_queue b1216 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1216 an idle batch owing a tracker Done step runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ] && grep -q "or a ticket still owed its move to Done" "$LOG"'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1216 once the interval has passed, it runs a pass, which makes the step" '[ "$(count "$T/pass.calls")" = 2 ]'
# DS-1943: so does a repair kept for a flaky check whose fix is not pushed yet.
SETTLED='{"base-red-main":{"key":"base-red-main","state":"done","result":{"pr":null},"push_owed":"yes"}}'
tl_queue b1943 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1943 AC1 an idle batch whose kept repair owes a push runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ] && grep -q "or a repair.s fix still to push" "$LOG"'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1943 AC1 once the interval has passed, it runs a pass, which tries the push again" '[ "$(count "$T/pass.calls")" = 2 ]'
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b1216b

# ---- DS-1469: an idle batch owning a design ref wakes for the repo's daily design ref sweep ---------
# Only a pass sweeps, and its sweep deletes the ref on origin (design-refs.mjs). The repo's refs are read
# as last fetched; design-refs.jsonl's scan line says when the sweep last ran.
$G init -q
# design_ref <name> <ticket>: a design ref whose source.json lists that ticket.
design_ref(){
  local blob tree c
  blob=$(printf '{"url":"https://claude.ai/design/p/%s","tickets":["%s"]}\n' "$1" "$2" | $G hash-object -w --stdin)
  tree=$(printf '100644 blob %s\tsource.json\n' "$blob" | $G mktree)
  c=$($G commit-tree -m "design $1" "$tree"); $G update-ref "refs/desk/designs/$1" "$c"
}
scanned(){ printf '{"kind":"scan","at":"%s"}\n' "$1" > "$T/state/design-refs.jsonl"; }
design_ref d1469 A; scanned 2020-01-01T00:00:00.000Z
tl_queue b1469 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1469 AC1 an idle batch owning a design ref, with the sweep due, runs a pass for it" '[ "$(count "$T/pass.calls")" = 2 ]'
scanned "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
out=$(tick); out=$(tick)
check "DS-1469 AC2 once the sweep ran less than a day ago, the idle batch runs no pass for it" '[ "$(count "$T/pass.calls")" = 2 ]'
scanned 2020-01-01T00:00:00.000Z
SETTLED='{"Z":{"key":"Z","state":"done","result":{"pr":7}}}'
tl_queue b1469b ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1469 AC3 an idle batch owning no design ref runs no pass for a due sweep" '[ "$(count "$T/pass.calls")" = 1 ]'
rm -rf "$T/repo/.git" "$T/state/design-refs.jsonl"
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b1469c

# ---- DS-783 AC2: an idle batch whose blind audit has exited runs a pass, which records it -----------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
AQ=$(node -e 'import(process.argv[1]).then((m) => console.log(m.auditQueueFile("acme__widgets")))' "$B/levers-audit.mjs")
mkdir -p "$(dirname "$AQ")" "$T/state/workers"
printf '{"v":1,"trials":{},"items":{"A-1":{"ticket":"A-1","key":"audit.A-1","state":"running","session":"s-783","state_dir":"%s","started_at":"2026-10-23T09:00:00.000Z"}}}\n' "$T/state" > "$AQ"
tl_queue b783 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-783 AC2 an idle batch whose audit is still running runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
printf '{"session":"s-783","at":"2026-10-23T09:30:00.000Z"}\n' > "$T/state/workers/audit.A-1.exit.json"
out=$(tick)
check "DS-783 AC2 once the audit's worker exits, the idle batch runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
rm -f "$AQ" "$T/state/workers/audit.A-1.exit.json"
queue true '{}' "$DONE" b783b

# ---- DS-852: an idle batch whose park waits on an Actions run rechecks on the shorter interval -----
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
queue true '{}' '{"R":{"key":"R","state":"parked","lane":"A","park":{"question":"wait for the run","clears_when":{"kind":"run-completed","run":44719886024}}}}' b9
: > "$T/pass.calls"
out=$(tick)
check "DS-852 the idle line names the shorter interval while a park waits on a run" 'grep -q "(2 minutes while a park waits on an Actions run, a PR.s checks or a lock slot)" "$LOG"'
backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC2 once the run interval has passed, an idle batch waiting on a run runs a pass, well inside the idle interval" '[ "$(count "$T/pass.calls")" = 2 ]'
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC2 that pass starts the run interval again" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"P":{"key":"P","state":"parked","lane":"A","park":{"question":"which colour?","clears_when":{"kind":"none"}}}}' b10
# P's answer from the idle-recheck cases above is not this batch's: backdated past it, the idle would read it as new.
rm -f "$T/state/briefings/P.md"; : > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC6 an idle batch with no park on a run or checks keeps the idle interval" '[ "$(count "$T/pass.calls")" = 1 ]'
# DS-1149 AC2: a slot is held for a parked request only a few minutes, so a lock park rechecks as soon.
queue true '{}' '{"L":{"key":"L","state":"parked","lane":"A","park":{"question":"waiting for a test lock slot","clears_when":{"kind":"lock","pool":"test"}}}}' b1149
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-1149 AC2 an idle batch holding a park on the lock runs a pass on the shorter interval" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b11

# ---- #1681 AC2: an idle batch holding a hold with no blocker left rechecks on the shorter interval --
# Its held_by is not in the idle fingerprint, and only a pass releases it.
queue true '{}' '{"H":{"key":"H","state":"parked","lane":"A","held_by":null,"park":{"question":"held by orchestrator","kind":"hold"}}}' b1681
: > "$T/pass.calls"
out=$(tick)
check "#1681 AC2 the idle line names the shorter interval while a hold has no blocker left" 'grep -q "(2 minutes while a hold has no blocker left, which a pass releases)" "$LOG"'
backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "#1681 AC2 once that interval has passed, the idle batch runs the pass that releases it" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b1681b

# ---- DS-1642: an idle batch's rest ends when a time it waits on comes, not at the next recheck ------
# soon <seconds>: the time that far ahead, as the queue writes one. A tick can run past a short one on a
# loaded machine, so each check that a batch rests uses an hour.
# timed <time>: the tickets of a batch parked on that time.
queue true '{}' "$(timed "$(soon 3600)")" b1642; : > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1642 AC3 an idle batch whose timer is still to come runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
queue true '{}' "$(timed "$(soon 5)")" b1642
sleep 6; out=$(tick)
check "DS-1642 AC1 the first tick after the timer runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
out=$(tick)
check "DS-1642 AC1 a timer that has passed wakes the batch once" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$(timed 2020-01-01T00:00:00.000Z)" b1642
out=$(tick); out=$(tick)
check "DS-1642 a timer moved to a time already past wakes the idle batch, once" '[ "$(count "$T/pass.calls")" = 3 ]'
# A pass checks each park once, so a timer that comes later in that pass is left for the next one.
at=$(soon 10); queue true '{}' "$(timed "$at")" b1642m; printf '%s' "$at" > "$T/pass.outlasts"; : > "$T/pass.calls"
out=$(tick); out=$(tick); out=$(tick)
check "DS-1642 a timer that comes while the pass runs wakes the batch at the next tick, once" '[ "$(count "$T/pass.calls")" = 2 ]'
# The failed ticket's retry time is in no queue field: only the pass's verdict gives it.
queue true '{}' '{"F":{"key":"F","state":"failed","lane":"A","failed":{"why":"x","at":"2020-01-01T09:00:00.000Z"}}}' b1642f
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[],"next_at":"'"$(soon 3600)"'"}'
: > "$T/pass.calls"; out=$(tick); out=$(tick)
check "DS-1642 AC3 an idle batch whose retry is still to come runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); if (s.idle_next) s.idle_next = "2020-01-01T00:00:00.000Z"; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json"
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
check "DS-1642 AC2 once the retry time the verdict gave has come, the next tick runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b1642z

# ---- a pass that gives no verdict -------------------------------------------------------------
printf 'not json\n' > "$T/verdict.json"
out=$(tick)
check "a pass with no verdict is logged as an error and notified" 'grep -q "(error)" "$LOG" && tail -1 "$T/notify.calls" | grep -q "the pass refused or failed"'

# ---- DS-276 AC3: a pass that refused or failed keeps the keys already sent ----------------------
REL='{"key":"release-failed-abc","text":"main tests check failed on abc"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick); notified=$(count "$T/notify.calls")
verdict '{"status":"error","code":2,"message":"REFUSED: something else"}'
out=$(tick)
check "DS-276 AC3: a refused pass is still notified" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "the pass refused or failed: REFUSED: something else"'
check "DS-1462 AC5: a refused pass may write no heartbeat, so the tick record says why and that it was told" '[ "$(ticked)" = "{\"by\":\"pass\",\"why\":\"REFUSED: something else\",\"told\":true}" ]'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick)
check "DS-276 AC3: the next pass does not push a key sent before the refused one again" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && grep -q "notification: not sent, the last one already named release-failed-abc" "$LOG"'
# DS-1126 AC4: main's failed release is sent once ever. A pass whose pushes drop it (main moved to a head
# still pending) and a later one that brings it back (that head failed too) do not send it again.
verdict '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick)
check "DS-1126 AC4: a not-installed push sent once is not sent again when it drops out and comes back" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && grep -rqF "release-failed-abc" --include=once-pushed.json "$T"'

# DS-1517 AC4: the release watch's rollback push is sent once ever too: dropped and brought back, it is not sent again.
RB='{"key":"release-rollback-abc123def456","text":"desk release abc123def456 rolled back on fix-tries"}'
notified=$(count "$T/notify.calls")
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$RB]}"
out=$(tick)
verdict '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$RB]}"
out=$(tick)
check "DS-1517 AC4: the rollback push is sent once, and not again when it drops out and comes back" '[ "$(grep -c "release abc123def456 rolled back" "$T/notify.calls")" = 1 ] && grep -rqF "release-rollback-abc123def456" --include=once-pushed.json "$T"'

# ---- DS-224: the agent's version, --reload, and what runs old code ------------------------------
mkdir -p "$DESK_HOME"; printf '{"commit":"new1"}\n' > "$DESK_HOME/installed.json"
n=$(grep -c "^bootstrap" "$T/launchctl.calls")
out=$(sup install --interval 300 --reload); out=$(sup install --interval 300 --reload)
check "DS-224 AC3: --reload reloads even an unchanged agent, and its plist names the installed version" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = $((n + 2)) ] && grep -A1 "<key>DESK_AGENT_VERSION</key>" "$PL" | grep -q "<string>new1</string>"'
code(){ node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).code; console.log(`${c.installed} ${c.supervisor.version} ${c.supervisor.old_code} ${c.driver?.version} ${c.driver?.old_code}`)' "$T/state/supervisor.json"; }
sleep 30 & HOLDER=$!
mkdir -p "$T/state/merge-driver.lock.d"; echo "$HOLDER" > "$T/state/merge-driver.lock.d/pid"; echo old0 > "$T/state/merge-driver.lock.d/version"
out=$(DESK_AGENT_VERSION=old0 tick)
check "DS-224 AC5: an agent and a merge driver started at an older version are recorded as running old code" '[ "$(code)" = "new1 old0 true old0 true" ]'
echo new1 > "$T/state/merge-driver.lock.d/version"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-224 AC5: once both run the installed version, the record says neither runs old code" '[ "$(code)" = "new1 new1 false new1 false" ]'
mv "$DESK_QUEUE" "$T/queue.away"
out=$(DESK_AGENT_VERSION=old0 tick)
check "DS-224 AC5: a tick with no batch still records the agent as running old code" '[ "$(code)" = "new1 old0 true new1 false" ]'
printf 'not json\n' > "$DESK_QUEUE"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-224 AC5: so does a tick whose queue is unreadable" '[ "$(code)" = "new1 new1 false new1 false" ]'
mv "$T/queue.away" "$DESK_QUEUE"
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -rf "$T/state/merge-driver.lock.d"

# ---- DS-666: a merge driver on old code moves to the installed code once it waits between loops ----
held(){ cat "$T/state/merge-driver.lock.d/pid" 2>/dev/null; }
# A driver an earlier tick left, detached, that runs from the older release old0 while installed.json
# names new1: it writes its lock's version itself. It waits for the driver's sleep (or, mid-loop,
# tail; or, with $T/mirror.args, mirror.mjs): the node writing its version has finished by then.
old_release
olddriver(){
  kid=(-x sleep); [ -f "$T/busy" ] && kid=(-x tail); [ -f "$T/mirror.args" ] && kid=(-f 'mirror/mirror\.mjs')
  echo loop > "$T/driver.mode"; rm -rf "$T/state/merge-driver.lock.d"
  (cd "$T/repo" && "$OLDREL/bin/merge-driver.sh" --tickets "A B" --deps "B:A" --log </dev/null >/dev/null 2>&1 &)
  i=0; while { [ -z "$(held)" ] || ! pgrep -P "$(held)" "${kid[@]}" >/dev/null; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
}
# setdriver <pid> <from>: supervisor.json's record of the driver the supervisor itself started.
setdriver(){ node -e 'const f = process.argv[1]; const s = JSON.parse(require("fs").readFileSync(f, "utf8")); s.driver = { failures: 0, notified: false, pid: Number(process.argv[2]), started: "then", from: Number(process.argv[3]) }; require("fs").writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$1" "$2"; }
driverrec(){ node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).driver; console.log(`${d.pid} ${d.started === "then"} ${d.from}`)' "$T/state/supervisor.json"; }
stopdriver(){ p="$(held)"; [ -n "$p" ] && { kill "$p" 2>/dev/null; pkill -P "$p" 2>/dev/null; }; i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done; rm -rf "$T/state/merge-driver.lock.d"; }
# The repo's one driver, on the installed code, runs throughout: only the batch's own driver moves.
sleep 300 & REPOHOLD=$!; mkdir -p "$RL"; echo "$REPOHOLD" > "$RL/pid"; echo new1 > "$RL/version"
olddriver; old="$(held)"; n=$(count "$T/driver.calls")
check "DS-810: the supervisor's driver here, started from an older release, holds a lock naming that release (the real driver's write: test_merge_driver_loop.sh)" '[ "$(cat "$T/state/merge-driver.lock.d/version")" = old0 ]'
# A pass running holds supervisor.lock: the driver is not moved under it.
sleep 30 & PASSPID=$!; printf '{"pid":%s}\n' "$PASSPID" > "$T/state/supervisor.lock"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC1: no driver is moved while a pass holds the lock" '[ "$(held)" = "$old" ] && [ "$(count "$T/driver.calls")" = "$n" ] && ! grep -q "restarted on the new code" "$LOG"'
kill "$PASSPID" 2>/dev/null; wait "$PASSPID" 2>/dev/null; rm -f "$T/state/supervisor.lock"
setdriver "$old" 0; from=0; [ -f "$T/state/merge-driver.log" ] && from=$(wc -c < "$T/state/merge-driver.log" | tr -d ' ')
out=$(DESK_AGENT_VERSION=new1 tick); new="$(held)"
check "DS-666 AC1: the supervisor's own driver is followed to its new pid, its stop read from the new one's output" '[ "$(driverrec)" = "$new false $from" ]'
check "DS-666 AC1: the tick stops a driver on old code that waits between loops" '[ -n "$old" ] && ! kill -0 "$old" 2>/dev/null'
check "DS-666 AC1: and starts it again with the same tickets and deps" '[ -n "$new" ] && [ "$new" != "$old" ] && kill -0 "$new" && [ "$(count "$T/driver.calls")" = $((n + 1)) ] && [ "$(tail -1 "$T/driver.calls")" = "--tickets A B --deps B:A --log" ]'
check "DS-666 AC1: its lock records the installed commit, and supervisor.json says it is current" '[ "$(cat "$T/state/merge-driver.lock.d/version")" = new1 ] && [ "$(code)" = "new1 new1 false new1 false" ]'
check "DS-666 AC1: the log says it was restarted on the new code" 'grep -q "merge driver for acme__widgets: restarted on the new code (pid $old -> $new) for A B$" "$LOG"'
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC1: a driver on the installed code is left alone" '[ "$(held)" = "$new" ] && [ "$(grep -c "restarted on the new code" "$LOG")" = 1 ]'
stopdriver
touch "$T/busy"; olddriver; busy="$(held)"; n=$(count "$T/driver.calls")
out=$(DESK_AGENT_VERSION=new1 tick); out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC2: a driver on old code that is mid-loop is left running" 'kill -0 "$busy" && [ "$(held)" = "$busy" ] && [ "$(count "$T/driver.calls")" = "$n" ]'
check "DS-666 AC2: the log says, once, it was left because it is mid-loop" '[ "$(grep -c "merge driver for acme__widgets (pid $busy): left running on the old code, it is mid-loop and may be merging" "$LOG")" = 1 ]'
rm -f "$T/busy"; stopdriver
# DS-2088: with mirror reads on, the pause between loops is `mirror.mjs wait`; its other commands run mid-loop.
echo "wait acme/widgets --since 1 --timeout 60" > "$T/mirror.args"; olddriver; old="$(held)"
out=$(DESK_AGENT_VERSION=new1 tick); new="$(held)"
check "DS-2088 AC1: the tick restarts a driver on old code whose only child is mirror.mjs wait" '[ -n "$old" ] && ! kill -0 "$old" 2>/dev/null && [ -n "$new" ] && [ "$new" != "$old" ] && [ "$(cat "$T/state/merge-driver.lock.d/version")" = new1 ] && grep -q "restarted on the new code (pid $old -> $new) for A B$" "$LOG"'
stopdriver
echo "touch acme/widgets 7" > "$T/mirror.args"; olddriver; busy="$(held)"; n=$(count "$T/driver.calls")
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-2088 AC3: one whose child is another node command is left running and logged as mid-loop" 'kill -0 "$busy" && [ "$(held)" = "$busy" ] && [ "$(count "$T/driver.calls")" = "$n" ] && grep -q "(pid $busy): left running on the old code, it is mid-loop and may be merging" "$LOG"'
rm -f "$T/mirror.args"; stopdriver; rm -f "$T/driver.mode"
kill "$REPOHOLD" 2>/dev/null; wait "$REPOHOLD" 2>/dev/null; rm -rf "$RL"

# Let any detached fake driver finish before the scratch directory goes.
waitlines "$T/driver.calls" "$(started)"
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
