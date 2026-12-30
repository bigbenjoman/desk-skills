#!/usr/bin/env bash
# suite: pass: workers (killed workers resumed, exits at the usage limit, preflights held, the next pass)
# layer: L3
# budget: 251 DS-1425 (est. 887 CPU s p90 × 57 of 242 pass.mjs runs)
# pass.mjs with a worker killed mid-run: resumed in its own session up to the row's limit, or failed
# when it ended normally with no marker. Then a stop at the per-worker budget, a planned reboot, an exit
# at the 5-hour or weekly usage limit with or without an open PR, a paused worker held on its original
# login, a preflight refused at the limit, and the next pass a pass records in its heartbeat. The second
# of three parts, after tests/test_pass_workers.sh; handoffs are tests/test_pass_workers_handoffs.sh.
# Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs and briefing.mjs with stub claude, gh,
# upload-images, setup-worktree and spawn-worker (tests/pass_setup.sh, via tests/pass_workers_setup.sh).
# Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_workers_setup.sh
. "$(dirname "$0")/pass_workers_setup.sh"
# The killed workers' cases start from where the decisions and check-in sections left the suite.
workers_pick_up

# DS-145: a worker killed mid-run (its log ends without a result event, no marker, no open PR) is
# resumed in its own session. The stub spawn-worker records each call and whether it was a resume.
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue-k.json" DESK_AUTOPILOT_STATE="$T/state-k" AUTOPILOT_PORT_FLOOR=47701
mkdir -p "$T/state-k/logs"; : > "$T/spawns"
# A ticket named in $T/limit-preflight has its preflight refused at the usage limit, and one in
# $T/bad-preflight fails it for another reason. Every preflight is recorded in $T/preflights.
: > "$T/limit-preflight"; : > "$T/bad-preflight"; : > "$T/preflights"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then
  echo "\$1" >> "$T/preflights"
  if grep -qx "\$1" "$T/limit-preflight"; then echo "[preflight] \$1"; echo "[preflight] cost=0.01 turns=1"; echo "[preflight] usage-limit: the account is at its usage limit (You've hit your weekly limit)"; exit 1; fi
  if grep -qx "\$1" "$T/bad-preflight"; then echo "[preflight] \$1"; echo "  W_IN   ?        FAIL (wanted OK)"; exit 1; fi
  echo "[preflight] pass"; exit 0
fi
echo "\$1 \$3 port=\${AUTOPILOT_PORT:-} resume=\${AUTOPILOT_RESUME:+yes}\${AUTOPILOT_BUDGET_USD:+ budget=\$AUTOPILOT_BUDGET_USD}" >> "$T/spawns"; printf '%s\n' "\${AUTOPILOT_RESUME:-}" > "$T/resume-prompt-\$1"; echo "[spawn] ticket=\$1"
[ -z "\${DESK_HANDOFF_PCT:-}" ] || echo "\$1 \$DESK_HANDOFF_PCT" >> "$T/pcts"
EOF
stub_claude '[{"sessionId": "live-1"}]'
# The probe answers until a case sets its own. With no answer the stub prints nothing, so a pass a
# minute after the last waits out the 120 s it gives a shared probe (usage-probe.mjs probeShared).
probe_says ok
killed(){ mkdir -p "$T/wt/$1"; q add "$1"; q set "$1" state=running lane=A "branch=fix/$1" "worktree=$T/wt/$1" "session_id=$2" port=47750 stage=4/9
  say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-k/logs/$1.log"; touch -t 202601010000 "$T/state-k/logs/$1.log"; }
q init k
killed K-1 sess-k1
out=$(DESK_BOOT_TIME=2026-06-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-145 AC1 a worker killed by a reboot is resumed in its own session, and the pass says so" 'echo "$out" | grep -q "K-1 resumed after it was killed (1 of 2) — the computer restarted after its last log write" && spawned_for K-1 | grep -q "^K-1 sess-k1 port=47750 resume=yes$"'
check "DS-145 AC1 it keeps its session, branch and worktree, and counts the resume" '[ "$(field K-1 state)" = "\"running\"" ] && [ "$(field K-1 session_id)" = "\"sess-k1\"" ] && [ "$(field K-1 branch)" = "\"fix/K-1\"" ] && [ "$(field K-1 worktree)" = "\"$T/wt/K-1\"" ] && [ "$(field K-1 resumes)" = 1 ] && [ "$(field K-1 resume)" = null ] && grep -q "4/9 verify" "$T/state-k/logs/K-1.log"'
# K-1's resumed worker counts as live while K-2 is killed.
q set K-1 session_id=live-1
killed K-2 sess-k2
# Its threshold was raised by a stageless handoff (#1539 AC2) before it was killed.
q set K-2 handoff_pct=45
# A fixture saved for K-2 while it was down, after its briefing was written.
mkdir -p "$T/state-k/fixtures/K-2"; printf '{"k":2}' > "$T/state-k/fixtures/K-2/post.json"
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-553 AC1 a killed worker's fixtures are copied into its worktree on resume, and its resume prompt names the path" \
  '[ "$(cat "$T/wt/K-2/.desk-fixtures/K-2/post.json")" = "{\"k\":2}" ] && grep -qF "copied into your worktree at $T/wt/K-2/.desk-fixtures/K-2/ (untracked, and kept out of git status): post.json." "$T/resume-prompt-K-2"'
check "DS-145 AC2 a worker whose process died with the computer up is resumed, and the report says so" 'echo "$out" | grep -q "K-2 resumed after it was killed (1 of 2) — its process died while the computer stayed up" && spawned_for K-2 | grep -q "resume=yes" && ! echo "$out" | grep -q "K-1 resumed"'
check "#1539 AC2 a resumed session keeps the ticket's raised threshold" '[ "$(grep "^K-2 " "$T/pcts" | tail -1)" = "K-2 45" ] && ! grep -q "^K-1 " "$T/pcts"'
q set K-2 state=done
# K-1's resumed worker is killed again, once it has had both resumes the row allows. Its log was last
# written by the resume's preflight line: set it back, or it reads as a worker the registry has not listed yet.
q set K-1 session_id=sess-k1 resumes=2; touch -t 202601010000 "$T/state-k/logs/K-1.log"
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-145 AC3 a ticket resumed as often as the row allows is parked, naming the limit and the session" '[ "$(field K-1 state)" = "\"parked\"" ] && field K-1 park.question | grep -q "after 2 resume(s), the most config §3b ..Resume a killed worker (times).. allows (2), so it is not resumed. Session sess-k1" && [ "$(spawned_for K-1 | wc -l | tr -d " ")" = 1 ]'
# K-4 ended normally: its log's last event is the result.
killed K-4 sess-k4; result_event >> "$T/state-k/logs/K-4.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC4 a session that ended normally with no marker is marked failed, not resumed" '[ "$(field K-4 state)" = "\"failed\"" ] && echo "$out" | grep -q "K-4: exited with no marker and no open PR on fix/K-4" && ! spawned_for K-4'
# K-4b ended normally too, and the CLI wrote a command_lifecycle event after its result, as real logs show.
killed K-4b sess-k4b; { result_event; echo '{"type":"command_lifecycle","state":"completed","session_id":"sess-k4b"}'; } >> "$T/state-k/logs/K-4b.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC4 bookkeeping after the result still reads as a normal end" '[ "$(field K-4b state)" = "\"failed\"" ] && ! spawned_for K-4b'
# B-1's session ended on the per-worker budget with its change uncommitted.
budget_event(){ node -e 'console.log(JSON.stringify({ type: "result", subtype: process.argv[1], is_error: true, num_turns: 90, total_cost_usd: 25.02, result: "" }))' "${1:-error_max_budget_usd}"; }
killed B-1 sess-b1; budget_event >> "$T/state-k/logs/B-1.log"; echo change > "$T/wt/B-1/new.txt"; git -C "$T/wt/B-1" init -q
out=$(AUTOPILOT_BUDGET_USD=25 node "$B/pass.mjs" 2>&1)
check "DS-849 AC1 a worker stopped at the per-worker budget is resumed once in its own session, not failed" \
  'spawned_for B-1 | grep -q "^B-1 sess-b1 .*resume=yes budget=5$" && [ "$(field B-1 state)" = "\"running\"" ] && [ "$(field B-1 budget_resumed)" = "\"sess-b1\"" ] && [ "$(field B-1 resumes)" = 0 ] && echo "$out" | grep -q "B-1 resumed once after it stopped at the per-worker budget, with \$5 more to commit, push and finish its stage"'
check "DS-849 AC1 with \$5 more, told to commit, push and finish its stage" \
  'grep -q "spend it on committing your work, pushing it and finishing the stage you were in" "$T/resume-prompt-B-1"'
# Its resumed session ends on the budget too.
budget_event >> "$T/state-k/logs/B-1.log"; touch -t 202601010000 "$T/state-k/logs/B-1.log"
out=$(AUTOPILOT_BUDGET_USD=25 node "$B/pass.mjs" 2>&1)
check "DS-849 AC2 a second budget stop parks, naming the budget and the uncommitted work" \
  '[ "$(field B-1 state)" = "\"parked\"" ] && field B-1 park.question | grep -q "stopped at the per-worker budget (\$25, config §3b ..Autopilot per-worker budget (USD)..) again after its one resume with \$5 more, and its worktree $T/wt/B-1 holds uncommitted work (1 changed file(s))" && [ "$(spawned_for B-1 | wc -l | tr -d " ")" = 1 ]'
# B-3's session ended in another error; B-4's on the budget subtype, with no per-worker budget set.
killed B-3 sess-b3; budget_event error_during_execution >> "$T/state-k/logs/B-3.log"
killed B-4 sess-b4; budget_event >> "$T/state-k/logs/B-4.log"
out=$(AUTOPILOT_BUDGET_USD=none node "$B/pass.mjs" 2>&1)
check "DS-849 AC3 another error is marked failed as before" '[ "$(field B-3 state)" = "\"failed\"" ] && ! spawned_for B-3'
check "DS-849 AC4 with the per-worker budget none, a budget-stop subtype is any other error" '[ "$(field B-4 state)" = "\"failed\"" ] && ! spawned_for B-4 && [ "$(field B-4 resume)" = null ]'
h=$(AUTOPILOT_BUDGET_USD=25 node "$B/harvest.mjs" "$T/state-k/logs/B-4.log" 2>&1)
h3=$(AUTOPILOT_BUDGET_USD=25 node "$B/harvest.mjs" "$T/state-k/logs/B-3.log" 2>&1)
hn=$(AUTOPILOT_BUDGET_USD=none node "$B/harvest.mjs" "$T/state-k/logs/B-4.log" 2>&1)
check "DS-849 harvest names a budget stop, and any other error, or one with no budget, as failed" \
  'echo "$h" | grep -qx "state:  BUDGET STOP" && echo "$h3" | grep -qx "state:  FAILED" && echo "$hn" | grep -qx "state:  FAILED"'
# K-9's log was written seconds ago: before a boot a minute from now it was a reboot, so resumed at
# once; with the computer up it may be a worker the registry has not listed yet, so it is left.
killed K-9 sess-k9; touch "$T/state-k/logs/K-9.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 a log written in the last 2 minutes with the computer up is left running" '[ "$(field K-9 state)" = "\"running\"" ] && ! spawned_for K-9 && echo "$out" | grep -q "K-9: not in the session registry, but its log was written in the last 2 minutes"'
out=$(DESK_BOOT_TIME=$(( $(date +%s) + 60 )) node "$B/pass.mjs" 2>&1)
check "DS-145 AC1 a log written just before a reboot is resumed on the first pass" 'spawned_for K-9 | grep -q "resume=yes" && echo "$out" | grep -q "K-9 resumed after it was killed (1 of 2) — the computer restarted"'
q set K-9 state=done
# K-5 is stopped as wedged this pass (its session gone from the registry), then a pass runs again.
killed K-5 sess-k5; q set K-5 idle_passes=5 "log_bytes=$(wc -c < "$T/state-k/logs/K-5.log" | tr -d ' ')"
out=$(node "$B/pass.mjs" 2>&1); out=$out$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC5 a worker stopped as wedged is not resumed" '! spawned_for K-5 && ! echo "$out" | grep -q "K-5 resumed"'
q set K-5 state=done
# K-6: the row is 0.
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Resume a killed worker (times) | `2` | `0` |\n'; } > "$T/config-k0.md"
killed K-6 sess-k6
out=$(DESK_CONFIG="$T/config-k0.md" node "$B/pass.mjs" 2>&1)
check "DS-145 AC6 with the row at 0 a killed worker is marked failed, and the report says resuming is off" '[ "$(field K-6 state)" = "\"failed\"" ] && echo "$out" | grep -q "K-6: killed before it finished .*Resuming is off (config §3b \"Resume a killed worker (times)\" is 0)" && ! spawned_for K-6'
# DS-554: K-11's log holds only the preflight's cost line, as FW-87's did, and the line spawn-worker.sh
# writes as it launches a session (with none, it is a start that never came up: test_pass_never_started.sh),
# and spawn-worker.sh recorded its session's exit code. K-12's exit file is an earlier session's.
mkdir -p "$T/state-k/workers"
preflight_only(){ killed "$1" "$2"; printf '{"type":"desk_preflight","total_cost_usd":0.1,"num_turns":3}\n{"type":"desk_spawn","session":"%s"}\n' "$2" > "$T/state-k/logs/$1.log"; touch -t 202601010000 "$T/state-k/logs/$1.log"; }
preflight_only K-11 sess-k11; printf '{"session":"sess-k11","code":1,"at":"2026-11-04T09:10:00Z"}\n' > "$T/state-k/workers/K-11.exit.json"
preflight_only K-12 sess-k12; printf '{"session":"sess-old","code":0,"at":"2026-11-04T09:10:00Z"}\n' > "$T/state-k/workers/K-12.exit.json"
out=$(DESK_CONFIG="$T/config-k0.md" node "$B/pass.mjs" 2>&1)
check "DS-554 AC1 a worker that ended after its preflight is failed naming that and its exit code" \
  '[ "$(field K-11 state)" = "\"failed\"" ] && field K-11 failed.why | grep -q "ended after its preflight with no output, exit code 1" && echo "$out" | grep -q "K-11: killed before it finished .*ended after its preflight with no output, exit code 1).* — check "'
check "DS-554 AC1 the status table gives the reason" 'node "$B/queue.mjs" render | grep "K-11" | grep -q "FAILED .*ended after its preflight with no output, exit code 1"'
check "DS-554 an exit code another session recorded is not quoted" 'field K-12 failed.why | grep -q "ended after its preflight with no output, exit code not recorded"'
check "DS-1099 AC2 a session that died with no marker leaves an inferred killed row, its exit code kept" \
  'jq -e ".session == \"sess-k11\" and .code == 1 and .stop.class == \"killed\" and .stop.end_marker_inferred == true and .stop.host_action == \"mark-failed\" and .stop.owner == \"person\"" "$T/state-k/workers/K-11.exit.json" >/dev/null'
check "DS-1099 an earlier session's exit record is replaced by this session's stop row" \
  'jq -e ".session == \"sess-k12\" and (has(\"code\") | not) and .stop.class == \"killed\"" "$T/state-k/workers/K-12.exit.json" >/dev/null'
out=$(DESK_CONFIG="$T/config-k0.md" node "$B/pass.mjs" 2>&1)
check "DS-554 AC3 a later pass's waiting line quotes the recorded reason" 'echo "$out" | grep -q "K-11: FAILED (killed before it finished .*ended after its preflight with no output, exit code 1"'
q set K-11 state=done; q set K-12 state=done
# K-13's session ended with its DONE marker after other words on its result's line, as VPL-768's did,
# once it had reached Stage 7: a DONE short of it on an open PR is sent back (DS-1641).
killed K-13 sess-k13; say "AUTOPILOT_STAGE: 7/9 pr" >> "$T/state-k/logs/K-13.log"; node -e 'console.log(JSON.stringify({ type: "result", is_error: false, num_turns: 9, total_cost_usd: 1, result: "All stages finished. AUTOPILOT_DONE: pr=93 jira=Review" }))' >> "$T/state-k/logs/K-13.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-554 AC2 a DONE marker mid-line in the last result is recorded done, not failed" '[ "$(field K-13 state)" = "\"done\"" ] && [ "$(field K-13 result.pr)" = 93 ] && [ "$(field K-13 failed)" = null ]'
q set K-13 state=done
# K-14 and K-15 only mention the marker, mid-sentence and quoted, so neither finished.
killed K-14 sess-k14; node -e 'console.log(JSON.stringify({ type: "result", is_error: false, num_turns: 9, total_cost_usd: 1, result: "Tests are red, so I did not print AUTOPILOT_DONE: pr=12" }))' >> "$T/state-k/logs/K-14.log"
killed K-15 sess-k15; node -e 'console.log(JSON.stringify({ type: "result", is_error: false, num_turns: 9, total_cost_usd: 1, result: "Tests are red. I will print `AUTOPILOT_DONE: pr=12` once they pass." }))' >> "$T/state-k/logs/K-15.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-554 AC2 a DONE marker only mentioned in the result is not read as done" '[ "$(field K-14 state)" = "\"failed\"" ] && [ "$(field K-15 state)" = "\"failed\"" ] && [ "$(field K-14 result)" = null ]'
q set K-14 state=done; q set K-15 state=done
# K-3 was queued to resume, then the row went to 0 before a slot freed.
killed K-3 sess-k3; q set K-3 state=triaged resume=pending "resume_why=its process died while the computer stayed up"
out=$(DESK_CONFIG="$T/config-k0.md" node "$B/pass.mjs" 2>&1)
check "DS-145 AC6 a resume still waiting when the row goes to 0 is marked failed, not resumed" '[ "$(field K-3 state)" = "\"failed\"" ] && ! spawned_for K-3 && echo "$out" | grep -q "K-3: killed before it finished, and could not be resumed: Resuming is off"'
# K-7 is killed while the batch's one slot is held by a live worker; N-1 is a new ticket behind it.
q set-batch concurrency=1 concurrency_by=user
q add L-1; q set L-1 state=running lane=A branch=fix/L-1 session_id=live-1; say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state-k/logs/L-1.log"
q add N-1; q set N-1 state=triaged lane=A branch=fix/N-1
killed K-7 sess-k7
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC7 with no free slot the killed worker waits to resume, and the report says so" '[ "$(field K-7 state)" = "\"triaged\"" ] && [ "$(field K-7 resume)" = "\"pending\"" ] && [ "$(field K-7 session_id)" = "\"sess-k7\"" ] && echo "$out" | grep -q "waiting to resume (killed; resumed ahead of new tickets when a slot frees): K-7" && ! spawned_for K-7'
q set L-1 state=done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC7 when a slot frees it is resumed ahead of a new ticket" 'spawned_for K-7 | grep -q "^K-7 sess-k7 .*resume=yes$" && [ "$(field N-1 state)" = "\"triaged\"" ]'
say "AUTOPILOT_STAGE: 7/9 pr" "AUTOPILOT_DONE: pr=77 jira=none" >> "$T/state-k/logs/K-7.log"
q set N-1 state=done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC8 a resumed worker that prints DONE is recorded done, keeping its resume count" '[ "$(field K-7 state)" = "\"done\"" ] && [ "$(field K-7 result.pr)" = 77 ] && [ "$(field K-7 resumes)" = 1 ]'
all_done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-145 AC8 the batch report lists the resumes" 'echo "$out" | grep -q "^resumed after a kill: .*K-7 1 time(s) (done)"'
q set K-1 state=triaged resume=pending resume_why=x
out=$(node "$B/queue.mjs" requeue K-1 2>&1)
check "DS-145 a requeue clears a pending resume" '[ "$(field K-1 resume)" = null ] && [ "$(field K-1 resume_why)" = null ] && [ "$(field K-1 session_id)" = null ]'
q set K-11 state=failed; out=$(node "$B/queue.mjs" requeue K-11 2>&1)
check "DS-554 a requeue clears the recorded failure" '[ "$(field K-11 failed)" = null ]'
q set K-11 state=done
check "DS-145 the config template has the row, recommended 2" 'grep -qE "^\| Resume a killed worker \(times\) \| \`2\` \| \`TODO\`" "$SRC/desk-config.md"'

# DS-551: a worker asked to stop for a planned reboot ends with AUTOPILOT_REBOOT and exits normally.
# R-1 stopped just now: it waits for the boot, then resumes. R-2 stopped long ago with no boot since.
q set K-1 state=done
rebooted(){ killed "$1" "$2"; { say "AUTOPILOT_REBOOT: voicepa-83 asked at 07:31Z"; result_event; } >> "$T/state-k/logs/$1.log"; touch -t 202601010000 "$T/state-k/logs/$1.log"; }
rebooted R-1 sess-r1; touch "$T/state-k/logs/R-1.log"
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-551 AC1 a worker stopped for a reboot is queued to resume, not parked or failed" \
  '[ "$(field R-1 state)" = "\"triaged\"" ] && [ "$(field R-1 resume)" = "\"reboot\"" ] && [ "$(field R-1 park)" = null ] && [ "$(field R-1 session_id)" = "\"sess-r1\"" ] && ! echo "$out" | grep -q "R-1: exited with no marker"'
check "DS-551 AC1 before the computer restarts it waits, and the pass says what for" \
  '! spawned_for R-1 && echo "$out" | grep -qF "waiting for the reboot: R-1 (stopped for a planned reboot (voicepa-83 asked at 07:31Z), resumed after the computer restarts, or at "'
out=$(DESK_BOOT_TIME=$(( $(date +%s) + 60 )) node "$B/pass.mjs" 2>&1)
check "DS-551 AC2 after the restart its own session resumes, naming the reboot, uncounted" \
  'spawned_for R-1 | grep -q "^R-1 sess-r1 .*resume=yes$" && echo "$out" | grep -q "R-1 resumed after its stop for a planned reboot — the computer restarted at .* after it stopped for a planned reboot (voicepa-83 asked at 07:31Z)" && [ "$(field R-1 resumes)" = 0 ] && grep -q "the computer restarted at" "$T/resume-prompt-R-1"'
# The resumed session is then killed: its spent REBOOT marker does not queue it as a reboot stop again.
say "AUTOPILOT_STAGE: 7/9 pr" >> "$T/state-k/logs/R-1.log"; touch -t 202601010000 "$T/state-k/logs/R-1.log"
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-551 a resumed session killed later is resumed as a kill, not as another reboot stop" 'echo "$out" | grep -q "R-1 resumed after it was killed (1 of 2)"'
q set R-1 state=done
rebooted R-2 sess-r2
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-551 AC4 with no reboot within the drain limit it resumes anyway, saying no reboot was seen" \
  'spawned_for R-2 | grep -q "^R-2 sess-r2 .*resume=yes$" && echo "$out" | grep -qF "R-2 resumed after its stop for a planned reboot — no reboot was seen within 60 min (config §3b \"Maintenance drain limit (minutes)\") of when it stopped for a planned reboot"'
q set R-2 state=done
# R-3 has had every kill resume the row allows: a reboot stop is not a kill, so it still resumes, uncounted.
rebooted R-3 sess-r3; q set R-3 resumes=2
out=$(DESK_BOOT_TIME=$(( $(date +%s) + 60 )) node "$B/pass.mjs" 2>&1)
check "DS-551 AC2 a reboot stop resumes past the kill-resume limit, leaving the count" \
  'spawned_for R-3 | grep -q "^R-3 sess-r3 .*resume=yes$" && [ "$(field R-3 resumes)" = 2 ] && [ "$(field R-3 park)" = null ]'
q set R-3 state=done
# R-4 printed DONE, then REBOOT in a later turn of the same session: it is recorded done, not resumed.
killed R-4 sess-r4; say "AUTOPILOT_STAGE: 7/9 pr" "AUTOPILOT_DONE: pr=79 jira=none" "AUTOPILOT_REBOOT: voicepa-83 asked at 07:31Z" >> "$T/state-k/logs/R-4.log"; result_event >> "$T/state-k/logs/R-4.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-551 a REBOOT after DONE leaves the ticket done" '[ "$(field R-4 state)" = "\"done\"" ] && [ "$(field R-4 result.pr)" = 79 ] && ! spawned_for R-4'

# DS-197: a headless worker exits at the 5-hour limit rather than waiting for the reset. Its log ends
# as VPL-443's did: the rate_limit_event at the limit, then a result with api_error_status 429.
# usage_exit <KEY> <resetsAt> [type]
usage_exit(){ say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-k/logs/$1.log"; limit_event "$2" "${3:-}" >> "$T/state-k/logs/$1.log"
  node -e 'console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: 429, api_error: "usage_limit_reached", num_turns: 40, total_cost_usd: 3.1, result: "usage limit reached" }))' >> "$T/state-k/logs/$1.log"; }
q set K-1 state=done
probe_says limited $(( $(date +%s) + 3600 ))
killed Y-1 sess-y1; q set Y-1 model_tier=standard model=sonnet resumes=1; usage_exit Y-1 $(( $(date +%s) + 3600 ))
out=$(node "$B/pass.mjs" 2>&1)
check "DS-197 AC1 a worker that exited at the limit before the reset is not failed, and is reported paused until it" '[ "$(field Y-1 state)" = "\"running\"" ] && echo "$out" | grep -q "^paused on the usage limit: Y-1 on the 5-hour usage limit until .* UTC" && ! echo "$out" | grep -q "Y-1: exited with no marker" && ! spawned_for Y-1'
usage_exit Y-1 $(( $(date +%s) - 60 ))
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC4b after a 5-hour reset it is queued and resumed in its own session, on the same model tier, with no park" 'echo "$out" | grep -q "Y-1 exited at the 5-hour usage limit, which lifted (its reset at .* UTC passed): queued to resume in its own session" && echo "$out" | grep -q "Y-1 resumed after the usage limit lifted" && spawned_for Y-1 | grep -q "^Y-1 sess-y1 .*resume=yes$" && [ "$(field Y-1 model_tier)" = "\"standard\"" ] && [ "$(field Y-1 model)" = "\"sonnet\"" ] && [ "$(field Y-1 resumes)" = 1 ] && [ "$(field Y-1 park)" = null ] && ! echo "$out" | grep -q "paused on the usage limit: .*Y-1"'
# The resumed session ends before the model answers, so the same limit is still last in its log.
out=$(node "$B/pass.mjs" 2>&1)
check "DS-197 a resume that ends at the same limit is not resumed again" '[ "$(spawned_for Y-1 | wc -l | tr -d " ")" = 1 ] && [ "$(field Y-1 state)" = "\"failed\"" ] && echo "$out" | grep -q "Y-1: exited with no marker and no open PR on fix/Y-1, last seen at the 5-hour usage limit"'
q set Y-1 state=done
# A resumed session that reaches the limit again records a new rejection: it is paused and resumed again.
killed Y-5 sess-y5; usage_exit Y-5 $(( $(date +%s) - 60 ))
out=$(node "$B/pass.mjs" 2>&1)
usage_exit Y-5 $(( $(date +%s) - 120 )); usage_exit Y-5x $(( $(date +%s) - 60 )); cat "$T/state-k/logs/Y-5x.log" >> "$T/state-k/logs/Y-5.log"; q set Y-5 session_id=sess-y5
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 a resume that reaches the limit again is resumed again, not failed" '[ "$(spawned_for Y-5 | wc -l | tr -d " ")" = 2 ] && [ "$(field Y-5 state)" = "\"running\"" ]'
q set Y-5 state=done
killed Y-4 sess-y4; result_event >> "$T/state-k/logs/Y-4.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-197 AC4 an exit with no marker and no limit is marked failed as before" '[ "$(field Y-4 state)" = "\"failed\"" ] && echo "$out" | grep -q "Y-4: exited with no marker and no open PR on fix/Y-4 (.*) — check" && ! spawned_for Y-4'

# The same exits with the ticket's PR open. Y-7 is killed mid-run and Y-8 ends normally with no
# marker, having reached Stage 7 (short of it, its open PR sends it back, DS-1641); then Y-6 exits at
# the limit, its log ending as usage_exit's does.
# The stub gh has PR #88 open from each of those branches, in the branch's own read and in the pass's
# open-PR list, which the advance step reads it from.
y88=''; for y in 6 7 8 61 62 63 64; do y88="$y88${y88:+,}{\"number\":88,\"headRefName\":\"fix/Y-$y\",\"isCrossRepository\":false}"; done
printf '#!/bin/sh\ncase "$*" in *"--head fix/Y-"[678]*) echo 88 ;; *"--state open"*) echo %s ;; esac\n' "'[$y88]'" > "$T/stub/gh"
killed Y-7 sess-y7
killed Y-8 sess-y8; { say "AUTOPILOT_STAGE: 7/9 pr"; result_event; } >> "$T/state-k/logs/Y-8.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-388 a worker with an open PR killed mid-run is resumed in its own session, not done" 'spawned_for Y-7 | grep -q "^Y-7 sess-y7 .*resume=yes$" && [ "$(field Y-7 result)" = null ] && ! echo "$out" | grep -q "Y-7: .*PR #88"'
check "DS-388 AC5 a worker with an open PR that ended normally with no marker is done as before" '[ "$(field Y-8 state)" = "\"done\"" ] && [ "$(field Y-8 result.pr)" = 88 ] && echo "$out" | grep -q "Y-8: review read from the PR: .*; PR #88 (no marker printed"'
q set Y-7 state=done
# The same exits on the person's instruction: an open PR does not show it was carried out, and a ticket
# recorded done has its fix closed in that pass, which frees the merge.
instruction_fix='fix={"try":1,"of":1,"kind":"instruction","pr":88,"head":null,"ready":true,"what":"your instruction","answer":"rename it"}'
killed Y-61 sess-y61; q set Y-61 "$instruction_fix"; result_event >> "$T/state-k/logs/Y-61.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-501 a worker on the person's instruction that ended with no marker parks, its fix left open" '[ "$(field Y-61 state)" = "\"parked\"" ] && [ "$(field Y-61 fix.finished)" = null ] && [ "$(field Y-61 result)" = null ] && field Y-61 park.question | grep -q "your instruction on PR #88 may not be carried out" && ! echo "$out" | grep -q "Y-61: .*PR #88 (no marker printed"'
q requeue Y-61
check "DS-501 a requeue of that park keeps the instruction for its next worker" '[ "$(field Y-61 state)" = "\"triaged\"" ] && [ "$(field Y-61 fix.answer)" = "\"rename it\"" ] && [ "$(field Y-61 fix.finished)" = null ]'
q set Y-61 state=done
killed Y-62 sess-y62; q set Y-62 "$instruction_fix" resumes=2
out=$(DESK_BOOT_TIME=2020-01-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "DS-501 so does a worker on the instruction killed past its resumes" '[ "$(field Y-62 state)" = "\"parked\"" ] && [ "$(field Y-62 fix.finished)" = null ] && field Y-62 park.question | grep -q "your instruction on PR #88"'
q set Y-62 state=done
# DS-493: a migration rename try holds the merge the same way, and done would spend its one try.
killed Y-64 sess-y64; q set Y-64 'fix={"try":1,"of":2,"extra":true,"kind":"renames","pr":88,"head":null,"renames":[{"old":"0007_a.sql","new":"0008_a.sql","to":"main","files":["src/x.ts"]}]}'; result_event >> "$T/state-k/logs/Y-64.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-493 a worker on a rename try that ended with no marker parks, its fix left open" '[ "$(field Y-64 state)" = "\"parked\"" ] && [ "$(field Y-64 fix.finished)" = null ] && [ "$(field Y-64 result)" = null ] && field Y-64 park.question | grep -q "the migrations PR #88 names may not be updated to their base.s new names (0007_a.sql → 0008_a.sql)" && ! echo "$out" | grep -q "Y-64: .*PR #88 (no marker printed"'
q set Y-64 state=done
killed Y-63 sess-y63; q set Y-63 "$instruction_fix" fix.finished=2026-01-01T00:00:00Z; { say "AUTOPILOT_STAGE: 7/9 pr"; result_event; } >> "$T/state-k/logs/Y-63.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-501 a finished instruction fix does not park a later worker on the ticket" '[ "$(field Y-63 state)" = "\"done\"" ] && echo "$out" | grep -q "Y-63: .*PR #88 (no marker printed"'
probe_says limited $(( $(date +%s) + 3600 ))
killed Y-6 sess-y6; usage_exit Y-6 $(( $(date +%s) + 3600 ))
out=$(node "$B/pass.mjs" 2>&1)
check "DS-388 AC1 a worker with an open PR that exited at the limit stays running, paused, not done" '[ "$(field Y-6 state)" = "\"running\"" ] && [ "$(field Y-6 result)" = null ] && echo "$out" | grep -q "^paused on the usage limit: Y-6 on the 5-hour usage limit until" && ! echo "$out" | grep -q "Y-6: PR #88" && ! spawned_for Y-6'
usage_exit Y-6 $(( $(date +%s) - 60 ))
out=$(node "$B/pass.mjs" 2>&1)
check "DS-388 AC2 once the limit lifts, its own session is resumed in its worktree" 'echo "$out" | grep -q "Y-6 exited at the 5-hour usage limit, which lifted" && spawned_for Y-6 | grep -q "^Y-6 sess-y6 .*resume=yes$" && [ "$(field Y-6 worktree)" = "\"$T/wt/Y-6\"" ] && [ "$(field Y-6 result)" = null ]'
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
# The open-PR list is kept for LIST_MS (pass/pr-lists.mjs): drop it with the PRs it held.
find "$T" -type d -name pr-lists -prune -exec rm -rf {} +
q set Y-6 state=done

# DS-344: the weekly limit, as DS-333's log ended: a seven_day rejection, then the 429 result. W-1
# exits there while the probe still gets 429, and W-2 is a new ticket behind it.
q set-batch concurrency=2 concurrency_by=user
wreset=$(( $(date +%s) + 3 * 86400 ))
probe_says limited "$wreset" seven_day; : > "$T/probes"
killed W-1 sess-w1; q set W-1 model_tier=standard model=sonnet progress_at=2026-01-01T00:00:00.000Z; usage_exit W-1 "$wreset" seven_day
q add W-2; q set W-2 state=triaged lane=A branch=fix/W-2
out=$(node "$B/pass.mjs" 2>&1)
check "a worker paused at the limit is not reported not progressing, however old its last progress" '! echo "$out" | grep -q "W-1: NOT PROGRESSING" && [ "$(field W-1 waits)" = null ]'
check "DS-344 AC1 a worker that exited at the weekly limit is not failed, and is paused with the reset time" '[ "$(field W-1 state)" = "\"running\"" ] && [ "$(field W-1 usage_paused.type)" = "\"seven_day\"" ] && [ "$(field W-1 usage_paused.resets_at)" = "$wreset" ] && echo "$out" | grep -q "^paused on the usage limit: W-1 on the weekly usage limit until .* UTC" && ! spawned_for W-1'
check "DS-344 AC1 the batch holds every spawn on it, with no probe made before its known reset (DS-1127 AC1)" '[ "$(field W-2 state)" = "\"triaged\"" ] && ! grep -qx W-2 "$T/preflights" && echo "$out" | grep -q "the weekly usage limit until .* holds every spawn and resume" && [ ! -s "$T/probes" ] && [ "$(bfield usage_hold.type)" = "\"seven_day\"" ]'
# DS-1127 AC1: a probe that would succeed is still not made before the known reset, so nothing lifts.
probe_says ok
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1127 AC1 a limit with a known reset is not probed before it, and the worker stays paused" '[ ! -s "$T/probes" ] && [ "$(field W-1 usage_paused.type)" = "\"seven_day\"" ] && ! spawned_for W-1 && [ "$(field W-2 state)" = "\"triaged\"" ]'
# AC3: the same limit naming no reset time lifts once a probe succeeds. The earlier cases' probes were
# rejected at limits with resets still ahead, so this stands for a pass after them.
resets_passed; usage_exit W-1 0 seven_day
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC3 once a probe succeeds on a limit with no reset time, the paused worker resumes in its own session on its model" 'echo "$out" | grep -q "W-1 exited at the weekly usage limit, which lifted (a probe call succeeded): queued to resume in its own session" && spawned_for W-1 | grep -q "^W-1 sess-w1 .*resume=yes$" && [ "$(field W-1 model_tier)" = "\"standard\"" ] && [ "$(field W-1 model)" = "\"sonnet\"" ] && [ "$(field W-1 usage_paused)" = null ]'
check "its resumed session starts its progress clock again: no earlier progress time, and nothing reported not progressing" '[ "$(field W-1 progress_at)" = null ] && ! echo "$out" | grep -q "W-1: NOT PROGRESSING"'
check "DS-344 AC3 and the held ticket spawns as normal, with no requeue" '[ "$(field W-2 state)" = "\"running\"" ] && [ "$(bfield usage_hold)" = null ]'
q set W-1 state=done; q set W-2 state=done

# A started worker paused at a limit on a login that is not the repo's subscription is never
# moved to another Claude login, whatever the machine profile's removed paused-login-move row says: it
# waits on its own login, keeping its session and WIP. One paused on the default itself stays paused at
# the default's limit. The repo's subscription is `own` (~/.claude), with login b beside it.
mkdir -p "$HOME/.claude" "$HOME/.claude-logins/b"
# shellcheck disable=SC2088
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `own` | `~/.claude` | `default` |\n| `claude` | `b` | `~/.claude-logins/b` | `unused` |\n' > "$T/subs-move.md"
probe_says limited "$wreset" seven_day
# Both logins signed in, as a fresh session needs its login to be: the registry stub, answering auth too.
cp "$T/stub/claude" "$T/claude.saved"
{ head -n 1 "$T/claude.saved"; printf '[ "$1" = auth ] && { printf "{\\"loggedIn\\":true,\\"email\\":\\"t@example.com\\"}"; exit 0; }\n'; tail -n +2 "$T/claude.saved"; } > "$T/stub/claude"
paused_on(){ killed "$1" "$2"; git init -q -b "fix/$1" "$T/wt/$1"; git -C "$T/wt/$1" config user.name t; git -C "$T/wt/$1" config user.email t@example.com; git -C "$T/wt/$1" commit -q --allow-empty -m start; q set "$1" "login={\"name\":\"$3\",\"config_dir\":\"$4\"}"; usage_exit "$1" "$wreset" seven_day; echo wip > "$T/wt/$1/wip.txt"; }
paused_on M-0 sess-m0 b "$HOME/.claude-logins/b"; q set M-0 handoff_stage=5
out=$(DESK_SUBSCRIPTIONS="$T/subs-move.md" node "$B/pass.mjs" 2>&1)
check "#1929 AC3 a paused worker on a non-default login stays paused on its own login" \
  '[ "$(field M-0 state)" = "\"running\"" ] && [ "$(field M-0 session_id)" = "\"sess-m0\"" ] && [ "$(field M-0 usage_paused.type)" = "\"seven_day\"" ] && ! echo "$out" | grep -q "M-0: .*moved to a fresh session" && [ -n "$(git -C "$T/wt/M-0" status --porcelain)" ]'
q set M-0 state=done
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `paused-login-move` | `on` | test |\n' > "$T/machine-move.md"
paused_on M-1 sess-m1 b "$HOME/.claude-logins/b"; q set M-1 handoff_stage=5
mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"; hfile M-1 5/9 "the suite passes"
out=$(DESK_MACHINE="$T/machine-move.md" DESK_SUBSCRIPTIONS="$T/subs-move.md" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 AC3 DS-1856 a paused worker on another login keeps its session, handoff and WIP even with the old move setting on" \
  '[ "$(field M-1 state)" = "\"running\"" ] && [ "$(field M-1 session_id)" = "\"sess-m1\"" ] && [ "$(field M-1 usage_paused.type)" = "\"seven_day\"" ] && [ "$(field M-1 login.name)" = "\"b\"" ] && [ "$(field M-1 handoff_stage)" = 5 ] && [ -n "$(git -C "$T/wt/M-1" status --porcelain)" ] && [ "$(cat "$T/wt/M-1/wip.txt")" = wip ] && ! spawned_for M-1 && ! echo "$out" | grep -q "M-1: .*moved to a fresh session" && echo "$out" | grep -q "^paused on the usage limit: M-1"'
q set M-1 state=done
paused_on M-2 sess-m2 own "$HOME/.claude"
out=$(DESK_MACHINE="$T/machine-move.md" DESK_SUBSCRIPTIONS="$T/subs-move.md" node "$B/pass.mjs" 2>&1)
check "a paused worker already on the default stays paused at the default's limit" \
  '[ "$(field M-2 state)" = "\"running\"" ] && [ "$(field M-2 session_id)" = "\"sess-m2\"" ] && [ "$(field M-2 usage_paused.type)" = "\"seven_day\"" ] && echo "$out" | grep -q "^paused on the usage limit: M-2 on the weekly usage limit" && ! echo "$out" | grep -q "M-2: .*moved to a fresh session" && [ -n "$(git -C "$T/wt/M-2" status --porcelain)" ]'
q set M-2 state=done
cp "$T/claude.saved" "$T/stub/claude"

# AC2: P-1's preflight is refused at the limit. It is not failed, P-2, whose preflight overlaps it, is
# dropped with nothing spawned, and the batch holds until a probe succeeds; then both spawn. AC4: P-3's preflight fails for another reason.
# The probe's limit names no reset time, so the hold lifts on a probe (DS-1127: a known reset is not
# probed before it).
resets_passed; probe_says limited 0 seven_day; : > "$T/preflights"
echo P-1 > "$T/limit-preflight"
for k in P-1 P-2; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC2 a preflight refused at the limit leaves its ticket as it was, not failed" '[ "$(field P-1 state)" = "\"triaged\"" ] && [ "$(field P-1 spawn_failed)" = null ] && ! echo "$out" | grep -q "P-1: preflight failed"'
check "DS-344 AC2 nothing is spawned that pass, a start overlapping the refused one included, and the batch is held on the limit" '[ "$(sort "$T/preflights" | tr "\n" " ")" = "P-1 P-2 " ] && [ "$(field P-2 state)" = "\"triaged\"" ] && [ "$(field P-2 spawn_failed)" = null ] && ! spawned_for P-1 && ! spawned_for P-2 && [ "$(bfield usage_hold.preflight)" = "\"P-1\"" ] && [ "$(bfield usage_hold.type)" = "\"seven_day\"" ] && echo "$out" | grep -q "P-1: its preflight was refused at the weekly usage limit"'
check "DS-1259 AC1 an attempt refused at the limit records the route its preflight ran on" \
  '[ "$(jq -c "[.outcome, .routes.preflight, .session]" "$DESK_AUTOPILOT_STATE/workers/P-1.launch.jsonl")" = "[\"usage_limit\",\"opus\",null]" ]'
: > "$T/preflights"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC2 while the probe is refused, the next pass preflights nothing" '[ ! -s "$T/preflights" ] && [ "$(field P-1 state)" = "\"triaged\"" ]'
: > "$T/limit-preflight"; probe_says ok
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC3 once a probe succeeds, the held tickets spawn with no requeue" '[ "$(field P-1 state)" = "\"running\"" ] && [ "$(field P-2 state)" = "\"running\"" ] && [ "$(bfield usage_hold)" = null ] && echo "$out" | grep -q "the weekly usage limit lifted (a probe call succeeded)"'
q set P-1 state=done; q set P-2 state=done
# DS-1448 AC5: a preflight refused at a model-scoped limit; the hold the pass records keeps its type and
# model family. Its limit names no reset time, so a probe that succeeds then lifts it, as above.
resets_passed; probe_says limited 0 seven_day_opus
echo M-1 > "$T/limit-preflight"; q add M-1; q set M-1 state=triaged lane=A branch=fix/M-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1448 AC5 the hold the pass records keeps a model-scoped limit's type and model family" '[ "$(bfield usage_hold.type)" = "\"seven_day_opus\"" ] && [ "$(bfield usage_hold.model)" = "\"opus\"" ]'
: > "$T/limit-preflight"; probe_says ok
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1448 AC5 and a probe that succeeds lifts it" '[ "$(bfield usage_hold)" = null ]'
q set M-1 state=done
echo P-3 > "$T/bad-preflight"; q add P-3; q set P-3 state=triaged lane=A branch=fix/P-3
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC4 a preflight that fails for any other reason is marked failed as before" '[ "$(field P-3 state)" = "\"failed\"" ] && [ "$(field P-3 spawn_failed)" = true ] && echo "$out" | grep -q "P-3: preflight failed, not spawned" && [ "$(bfield usage_hold)" = null ]'
q set P-3 state=done; : > "$T/bad-preflight"
# AC4b: F-1's preflight is refused at the 5-hour limit. Its reset then passes while the probe is
# still refused: the first pass after it spawns F-1 with no requeue and no park.
probe_says limited $(( $(date +%s) + 3600 )) five_hour
echo F-1 > "$T/limit-preflight"; q add F-1; q set F-1 state=triaged lane=A branch=fix/F-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC4b a preflight refused at the 5-hour limit holds the batch, not failed" '[ "$(field F-1 state)" = "\"triaged\"" ] && [ "$(bfield usage_hold.type)" = "\"five_hour\"" ] && [ "$(bfield usage_hold.preflight)" = "\"F-1\"" ] && [ "$(bfield usage_hold.model)" = null ]'
: > "$T/limit-preflight"
q set-batch "usage_hold={\"since\":\"2026-10-29T00:00:00Z\",\"type\":\"five_hour\",\"resets_at\":$(( $(date +%s) - 60 )),\"preflight\":\"F-1\",\"paused\":[]}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 AC4b once its reset passes, with the probe still refused, it spawns with no requeue or park" '[ "$(field F-1 state)" = "\"running\"" ] && [ "$(field F-1 park)" = null ] && [ "$(bfield usage_hold)" = null ] && echo "$out" | grep -q "the 5-hour usage limit lifted (its reset at .* UTC passed)"'
q set F-1 state=done

# ---- DS-185 AC6: a pass records its next planned pass in its heartbeat, and queue.mjs next-pass sets it later
# The heartbeat's next pass, in whole seconds after its last pass, or "none".
nextin(){ node -e 'const fs = require("fs"), p = require("path"); const d = process.argv[1];
  const h = fs.readdirSync(d).map((x) => JSON.parse(fs.readFileSync(p.join(d, x), "utf8"))).find((x) => x.queue === process.argv[2]);
  console.log(h?.next ? Math.round((Date.parse(h.next) - Date.parse(h.at)) / 1000) : "none")' "$DESK_AUTOPILOT_STATE/orchestrators" "$DESK_QUEUE"; }
out=$(node "$B/pass.mjs" --next +600 2>&1)
check "DS-185 AC6 pass.mjs --next +600 records a next pass 600s after this one" '[ "$(nextin)" = 600 ]'
out=$(node "$B/queue.mjs" next-pass +1200 2>&1); rc=$?
check "DS-185 AC6 queue.mjs next-pass records the next pass the orchestrator scheduled" '[ $rc -eq 0 ] && [ "$(nextin)" -ge 1199 ] && [ "$(nextin)" -le 1260 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-185 AC6 a pass with no --next records none" '[ "$(nextin)" = none ]'
# #1420: it carries the loop's next pass, still to come, as the loop's tick, so it never reads as a stall
# The heartbeat's carried tick, or "none"; with "in", its seconds from now.
tickat(){ node -e 'const fs = require("fs"), p = require("path"); const d = process.argv[1];
  const h = fs.readdirSync(d).map((x) => JSON.parse(fs.readFileSync(p.join(d, x), "utf8"))).find((x) => x.queue === process.argv[2]);
  console.log(!h?.tick ? "none" : process.argv[3] === "in" ? Math.round((Date.parse(h.tick) - Date.now()) / 1000) : h.tick)' "$DESK_AUTOPILOT_STATE/orchestrators" "$DESK_QUEUE" "${1:-}"; }
tick1=$(tickat)
check "#1420 a pass with no --next carries the loop's tick still to come" '[ "$tick1" != none ] && [ "$(tickat in)" -ge 1100 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "#1420 and a second pass by hand carries it on" '[ "$(tickat)" = "$tick1" ] && [ "$(nextin)" = none ]'
out=$(node "$B/queue.mjs" next-pass +600 2>&1)
check "#1420 a next pass recorded replaces the carried tick" '[ "$(tickat)" = none ] && [ "$(nextin)" != none ]'
out=$(node "$B/pass.mjs" --next soon 2>&1); rc=$?
check "DS-185 AC6 a --next that is not a time is refused" '[ $rc -ne 0 ] && grep -q "\-\-next wants +<seconds> or an ISO time" <<< "$out"'

# ---- DS-2104 AC2, AC3: a fresh start of an approved lane C ticket has its own cap and a debugging brief;
# one beside it with no approval has neither, so spawn-worker.sh reads the configured cap.
export DESK_QUEUE="$T/queue-lc.json" DESK_AUTOPILOT_STATE="$T/state-lc"
mkdir -p "$T/state-lc/logs"; q init lc; q set-batch concurrency=2
q add LC-1; q set LC-1 state=triaged lane=B branch=fix/LC-1 'approved_lane_c={"by":"ben","at":"2026-12-29T00:00:00Z","line":"2026-12-29 Ben: Approved to run in the batch as lane C."}'
q add LC-2; q set LC-2 state=triaged lane=B branch=fix/LC-2
out=$(env -u AUTOPILOT_BUDGET_USD node "$B/pass.mjs" 2>&1)
check "DS-2104 AC3 an approved lane C ticket's worker starts with a 40 USD cap, and a lane B one's with none of its own" \
  'spawned_for LC-1 | grep -q " budget=40$" && spawned_for LC-2 | grep -q "^LC-2 " && ! spawned_for LC-2 | grep -q "budget="'
check "DS-2104 AC2 its briefing has it reproduce the bug, find the cause and only then fix it, and the other's does not" \
  'grep -q "^## This is an approved lane C ticket: find the cause before you fix it" "$T/state-lc/briefings/LC-1.md" && grep -q "^3. Only then fix it" "$T/state-lc/briefings/LC-1.md" && ! grep -q "approved lane C" "$T/state-lc/briefings/LC-2.md"'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
