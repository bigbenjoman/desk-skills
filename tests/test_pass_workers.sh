#!/usr/bin/env bash
# suite: pass: workers (screenshots go to the current round's PR; requeue; stalls, ports, memory, limits, decisions)
# layer: L3
# budget: 460 DS-1858 (383 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs after a requeue: screenshots go to the PR the current log names, not the one an earlier
# round stored, and a respawn clears the stored PR and image flags and starts a fresh log and park
# record. queue.mjs requeue moves a finished round's files aside so it respawns. A worker whose log
# says DONE is recorded done even while its session hangs, and is never parked as wedged. Then worker
# counts, ports, memory reservations, the 5-hour usage limit, decisions and the check-in digest. The
# first of three parts: killed workers are tests/test_pass_workers_kills.sh, handoffs
# tests/test_pass_workers_handoffs.sh. Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs
# and briefing.mjs with stub claude, gh, upload-images, setup-worktree and spawn-worker
# (tests/pass_setup.sh, via tests/pass_workers_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_workers_setup.sh
. "$(dirname "$0")/pass_workers_setup.sh"

q init t
# T-1: a requeued round whose log names PR 2 while the queue still holds round one's PR 1.
q add T-1; q set T-1 state=running branch=fix/T-1 session_id=gone result.pr=1 "worktree=$T/wt/T-1"
say "AUTOPILOT_IMAGES: $T/state/images/T-1/" "AUTOPILOT_DONE: pr=2 jira=none" > "$T/state/logs/T-1.log"
# DS-833: its worktree root holds a desk-review round's results file, and another JSON file.
mkdir -p "$T/wt/T-1"; echo '{"sha":"abc1234","round":1,"gaps":1}' > "$T/wt/T-1/desk-review-results-abc1234-k3q9xz.json"; echo '{}' > "$T/wt/T-1/other.json"
mkdir -p "$T/wt/T-1/desk-review-results-not-a-file.json"; ln -s "$T/wt/T-1/other.json" "$T/wt/T-1/desk-review-results-a-link.json"
# T-2: a log with screenshots and no AUTOPILOT_DONE yet, so the stored PR is all there is.
q add T-2; q set T-2 state=running branch=fix/T-2 session_id=gone result.pr=5 "worktree=$T/wt/T-2"
# Its worktree is there and holds no results file, only another JSON file.
mkdir -p "$T/wt/T-2"; echo '{}' > "$T/wt/T-2/other.json"
say "AUTOPILOT_IMAGES: $T/state/images/T-2/" > "$T/state/logs/T-2.log"
for k in T-1 T-2; do mkdir -p "$T/state/images/$k"; : > "$T/state/images/$k/after-desktop.png"; done
# I-1 and I-2: finished workers that captured nothing, naming a directory that is missing or empty.
q add I-1; q set I-1 state=running branch=fix/I-1 session_id=gone
say "AUTOPILOT_IMAGES: $T/state/images/I-1/" "AUTOPILOT_DONE: pr=11 jira=none" > "$T/state/logs/I-1.log"
q add I-2; q set I-2 state=running branch=fix/I-2 session_id=gone
mkdir -p "$T/state/images/I-2"; : > "$T/state/images/I-2/notes.txt"
say "AUTOPILOT_IMAGES: $T/state/images/I-2/" "AUTOPILOT_DONE: pr=12 jira=none" > "$T/state/logs/I-2.log"

out=$(node "$B/pass.mjs" 2>&1)
check "the log's PR wins over the stored one"           'grep -qx "2 $T/state/images/T-1/" "$T/uploads"'
check "nothing goes to the stored PR when the log has one" '! grep -q "^1 " "$T/uploads"'
check "the stored PR is used when the log has none"     'grep -qx "5 $T/state/images/T-2/" "$T/uploads"'
check "the finished round records the log's PR"         '[ "$(field T-1 result.pr)" = 2 ]'
check "DS-833 AC3 an exited worker's review results file is kept under the state folder for its ticket" 'grep -q "\"gaps\":1" "$T/state/reviews/T-1/desk-review-results-abc1234-k3q9xz.json" && [ ! -e "$T/state/reviews/T-1/other.json" ]'
check "DS-833 a directory or a link named like a results file is not copied, and the pass still records the worker" '[ ! -e "$T/state/reviews/T-1/desk-review-results-not-a-file.json" ] && [ ! -e "$T/state/reviews/T-1/desk-review-results-a-link.json" ] && [ "$(field T-1 state)" = "\"done\"" ]'
check "DS-833 AC3 a worker with no results file keeps no reviews folder" '[ ! -e "$T/state/reviews/T-2" ]'
check "DS-193 AC1 a missing image directory runs no upload and reports nothing" '! grep -q "^11 " "$T/uploads" && ! echo "$out" | grep -q "I-1: image" && [ "$(field I-1 images_uploaded)" = "\"none\"" ] && [ "$(field I-1 state)" = "\"done\"" ]'
check "DS-193 AC2 a directory with no image runs no upload and reports nothing" '! grep -q "^12 " "$T/uploads" && ! echo "$out" | grep -q "I-2: image" && [ "$(field I-2 images_uploaded)" = "\"none\"" ] && [ "$(field I-2 state)" = "\"done\"" ]'
check "DS-193 AC3 a directory with screenshots still uploads and is reported" 'echo "$out" | grep -q "T-1 images → #2" && [ "$(field T-1 images_uploaded)" = true ]'
check "DS-673 AC5 the pass uploads through the machine's upload queue, capped at the minute's pace" 'grep -qx "2 $T/state/images/T-1/ --max 6 --state $T/state" "$T/upload-args"'
check "DS-673 AC5 each upload done, the queue holds no job and no result" 'node -e "const q = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")); process.exit(q.jobs.length + q.results.length)" "$T/desk/upload-queue.json"'
# A stand-in worker left running on a session the stub registry does not list is read as killed once
# its log is two minutes old (pass/advance.mjs FRESH_LOG_MS), which this suite's speed decides: each is
# set done once its checks are over, so compare_pass's replay (DS-763 AC4) reads the same on both trees.
q set T-2 state=done

# R-1 and R-2: finished tickets whose uploads ended in another repo's pump. R-1's was its last round's,
# ending after its next round started; R-2's is its own round's.
q add R-1; q set R-1 state=done branch=fix/R-1 upload_round=new result.pr=21
q add R-2; q set R-2 state=done branch=fix/R-2 upload_round=same result.pr=22
node -e 'const [f, queue] = process.argv.slice(1); const r = (key, round, pr) => ({ queue, repo: "acme/widgets", key, round, pr, dir: "/d/", code: 0, out: "[upload] done: 1 image(s) in the body, 0 placeholder(s) left", done_at: new Date().toISOString() }); require("fs").writeFileSync(f, JSON.stringify({ jobs: [], results: [r("R-1", "old", 21), r("R-2", "same", 22)], served: {}, backoff: null }))' "$T/desk/upload-queue.json" "$DESK_QUEUE"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-673 a result of a ticket's earlier round is not recorded on its next round" '[ "$(field R-1 images_uploaded)" = null ] && echo "$out" | grep -q "R-1: an upload to PR #21 from an earlier round"'
check "DS-673 a result of the ticket's own round is recorded"                       '[ "$(field R-2 images_uploaded)" = true ]'

# T-3: round one finished with PR 1 and uploaded; it is requeued for a deliberate re-run.
q add T-3; q set T-3 state=triaged branch=fix/T-3 result.pr=1 result.summary=old images_uploaded=true images_reported=true draft_pr=1
say "AUTOPILOT_IMAGES: $T/state/images/T-3/" "AUTOPILOT_DONE: pr=1 jira=none" > "$T/state/logs/T-3.log"
echo older > "$T/state/logs/T-3.log.round1"
: > "$T/uploads"
out=$(AUTOPILOT_RERUN=T-3 node "$B/pass.mjs" 2>&1)
check "the requeued ticket spawns"                      '[ "$(field T-3 state)" = "\"running\"" ]'
check "spawn clears result"                             '[ "$(field T-3 result)" = null ]'
check "spawn clears images_uploaded"                    '[ "$(field T-3 images_uploaded)" = null ]'
check "spawn clears images_reported"                    '[ "$(field T-3 images_reported)" = null ]'
check "DS-201 spawn clears the last round's draft_pr"   '[ "$(field T-3 draft_pr)" = null ]'
check "spawn moves the log to the next free round, compressed" '! grep -q "pr=1" "$T/state/logs/T-3.log" && gzip -dc "$T/state/logs/T-3.log.round2.gz" | grep -q "pr=1" && [ ! -e "$T/state/logs/T-3.log.round2" ] && grep -qx older "$T/state/logs/T-3.log.round1"'
check "DS-158 AC3 a preflight that reports no cost leaves it unknown in the spawn line and the new log" 'echo "$out" | grep -q "T-3 port=.*; preflight cost unknown, turns unknown" && grep -q "\"type\":\"desk_preflight\",\"total_cost_usd\":null,\"num_turns\":null" "$T/state/logs/T-3.log"'

# The respawned worker (live, as far as the stub registry says) opens PR 2: its screenshots go there.
# DS-1760: they are captured now, while T-3 is queued; a folder made before any queue held it would be
# removed by the pass's screenshot sweep (pass/image-sweep.mjs).
q set T-3 session_id=live-1
mkdir -p "$T/state/images/T-3"; : > "$T/state/images/T-3/after-desktop.png"
say "AUTOPILOT_IMAGES: $T/state/images/T-3/" > "$T/state/logs/T-3.log"
out=$(node "$B/pass.mjs" 2>&1)
check "no upload before the new round names its PR"     '[ ! -s "$T/uploads" ]'
say "AUTOPILOT_DONE: pr=2 jira=none" >> "$T/state/logs/T-3.log"
out=$(node "$B/pass.mjs" 2>&1)
check "the new round's screenshots go to its PR"        '[ "$(cat "$T/uploads")" = "2 $T/state/images/T-3/" ]'

# T-4: round one finished and parked; its park record and an answered mailbox are still in place.
q set T-3 state=done
q add T-4; q set T-4 state=parked lane=A branch=fix/T-4 'park={"question":"old round"}' session_id=gone idle_passes=4 log_bytes=99
mkdir -p "$T/state/parks" "$T/state/answers"
say "AUTOPILOT_DONE: pr=4 jira=none" > "$T/state/logs/T-4.log"
echo '{"question": "yesterday'"'"'s question"}' > "$T/state/parks/T-4.json"
echo "yesterday's answer" > "$T/state/answers/T-4.txt"
# An even older round left a park record only: the log's own next free round would be .round1.
echo '{"question": "older"}' > "$T/state/parks/T-4.json.round1"
out=$(node "$B/queue.mjs" requeue T-4 2>&1)
check "requeue moves the finished log aside"            '[ ! -e "$T/state/logs/T-4.log" ] && gzip -dc "$T/state/logs/T-4.log.round2.gz" | grep -q "pr=4"'
check "requeue moves log, park and answer to one round" '[ ! -e "$T/state/logs/T-4.log.round1" ] && [ ! -e "$T/state/logs/T-4.log.round1.gz" ] && [ ! -e "$T/state/parks/T-4.json" ] && grep -q yesterday "$T/state/parks/T-4.json.round2" && grep -q older "$T/state/parks/T-4.json.round1" && [ ! -e "$T/state/answers/T-4.txt" ] && [ -e "$T/state/answers/T-4.txt.round2" ]'
check "requeue resets the ticket"                       '[ "$(field T-4 state)" = "\"triaged\"" ] && [ "$(field T-4 park)" = null ] && [ "$(field T-4 session_id)" = null ] && [ "$(field T-4 idle_passes)" = 0 ] && [ "$(field T-4 log_bytes)" = 0 ] && [ "$(field T-4 branch)" = "\"fix/T-4\"" ]'
check "requeue fronts the ticket"                       '[ "$(node -e "console.log(Object.keys(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets)[0])" "$DESK_QUEUE")" = T-4 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "the requeued ticket spawns without AUTOPILOT_RERUN" '[ "$(field T-4 state)" = "\"running\"" ] && ! echo "$out" | grep -q "not respawning"'
check "a spawn with no stamped earlier round records spawned_at as now" '[ "$(field T-4 spawned_at | cut -c2-5)" = "$(date -u +%Y)" ]'

# T-5: a stale park record from an earlier round, on a ticket set back to triaged by hand.
q set T-4 state=done
q add T-5; q set T-5 state=triaged branch=fix/T-5
echo '{"question": "stale"}' > "$T/state/parks/T-5.json"
# A round from before spawned_at was recorded: its log's first stamp is the ticket's first spawn.
echo '{"type":"user","timestamp":"2026-01-02T03:04:05.000Z"}' > "$T/state/logs/T-5.log"
out=$(node "$B/pass.mjs" 2>&1)
check "a spawn clears the park record first"            '[ "$(field T-5 state)" = "\"running\"" ] && [ ! -e "$T/state/parks/T-5.json" ] && [ -e "$T/state/parks/T-5.json.round1" ]'
check "spawned_at keeps the earliest round'\''s start, not this spawn" '[ "$(field T-5 spawned_at)" = "\"2026-01-02T03:04:05.000Z\"" ]'

# Requeue refuses what must not get another headless worker.
out=$(node "$B/queue.mjs" requeue T-5 2>&1)
check "requeue refuses a running ticket"                '[ "$(field T-5 state)" = "\"running\"" ] && echo "$out" | grep -q "is running"'
q set T-5 state=done
q add T-6; q set T-6 state=parked lane=C 'park={"question":"lane C"}'
out=$(node "$B/queue.mjs" requeue T-6 2>&1)
check "requeue refuses a lane C ticket"                 '[ "$(field T-6 state)" = "\"parked\"" ] && echo "$out" | grep -q "lane C"'
q add T-7
out=$(node "$B/queue.mjs" requeue T-7 2>&1)
check "requeue refuses an untriaged ticket"             '[ "$(field T-7 state)" = "\"queued\"" ] && echo "$out" | grep -q "not been triaged"'
q set T-7 state=triaged lane=A open_questions=2
out=$(node "$B/queue.mjs" requeue T-7 2>&1)
check "requeue keeps open triage questions"             '[ "$(field T-7 open_questions)" = 2 ] && echo "$out" | grep -q "question(s) open"'
q add T-8; q set T-8 state=triaged lane=A open_questions=0; q park T-8 "size XL — split it before batching"
out=$(node "$B/queue.mjs" requeue T-8 2>&1)
check "requeue refuses a ticket parked at triage for size" '[ "$(field T-8 state)" = "\"parked\"" ] && echo "$out" | grep -q "parked at triage"'

# T-9: a lane C park with a triage unknown that the user re-lanes: answer, then requeue.
q add T-9; q set T-9 state=parked lane=C open_questions=1 'park={"question":"lane C — spans layers"}'
q set T-9 lane=A
node "$B/answer.mjs" T-9 "use the existing helper" >/dev/null 2>&1
check "an answer clears a parked ticket's questions and leaves it parked" '[ "$(field T-9 open_questions)" = 0 ] && [ "$(field T-9 state)" = "\"parked\"" ]'
out=$(node "$B/queue.mjs" requeue T-9 2>&1)
check "a re-laned, answered ticket requeues"            '[ "$(field T-9 state)" = "\"triaged\"" ]'
q set T-9 state=done

# T-10: a worker that printed AUTOPILOT_DONE but whose session hangs on. The stand-in session is a
# detached sleep, so its pid is reaped once killed and kill -0 can see it gone.
SPID=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}, {\"sessionId\": \"hung-1\", \"pid\": $SPID}]'" > "$T/stub/claude"
q add T-10; q set T-10 state=running branch=fix/T-10 session_id=hung-1
say "AUTOPILOT_STAGE: 9/9 cleanup" "AUTOPILOT_DONE: pr=10 jira=none" > "$T/state/logs/T-10.log"
out=$(node "$B/pass.mjs" 2>&1)
gone=no; for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$SPID" 2>/dev/null || { gone=yes; break; }; sleep 0.2; done
check "a DONE log with a live session records the ticket done" '[ "$(field T-10 state)" = "\"done\"" ] && [ "$(field T-10 result.pr)" = 10 ]'
check "the finished worker's hung session is stopped"   '[ "$gone" = yes ] && echo "$out" | grep -q "T-10: review read from the PR: [^;]*; its worker said: pr=10 jira=none (session still live after DONE — stopped pid $SPID)" && ! echo "$out" | grep -q "T-10: review read from the PR: unread ("'
check "DS-1099 AC3 the reaper writes the stop row of the session it killed: done by its marker, reaped" \
  'jq -e ".session == \"hung-1\" and .stop.class == \"done\" and .stop.end_marker_inferred == false and .stop.marker == \"AUTOPILOT_DONE\" and .stop.reaped == true and .stop.host_action == \"record-done\" and .stop.owner == \"desk\"" "$T/state/workers/T-10.exit.json" >/dev/null'
kill "$SPID" 2>/dev/null

# P-1: a live worker that opens its draft PR at Stage 7 and carries on. The stub gh has it open, in
# the branch's own read and in the pass's open-PR list, which the advance step reads it from.
printf '#!/bin/sh\ncase "$*" in *"--head fix/P-1"*) echo 77 ;; *"--state open"*) echo %s ;; esac\n' "'[{\"number\":77,\"headRefName\":\"fix/P-1\",\"isCrossRepository\":false}]'" > "$T/stub/gh"
q add P-1; q set P-1 state=running branch=fix/P-1 session_id=live-1 stage=5/9
say "AUTOPILOT_STAGE: 6/9 evidence" > "$T/state/logs/P-1.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-201 AC2 before Stage 7 the pass does not look for the PR"      '[ "$(field P-1 draft_pr)" = null ]'
say "AUTOPILOT_STAGE: 7/9 pr" >> "$T/state/logs/P-1.log"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-201 AC2 a PR a running worker opened is kept as draft_pr"      '[ "$(field P-1 draft_pr)" = 77 ] && [ "$(field P-1 state)" = "\"running\"" ] && echo "$out" | grep -q "P-1 opened PR #77"'
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
# The open-PR list is kept for LIST_MS (pass/pr-lists.mjs): drop it with the PR it held.
find "$T" -type d -name pr-lists -prune -exec rm -rf {} +
q drop P-1

# T-11: a finished worker that has gone quiet long enough for the stall killer: done, never wedged.
# T-12 is the same without the marker, which the stall killer still parks.
q add T-11; say "AUTOPILOT_DONE: pr=11 jira=none" > "$T/state/logs/T-11.log"
q set T-11 state=running branch=fix/T-11 session_id=live-1 idle_passes=5 "log_bytes=$(wc -c < "$T/state/logs/T-11.log" | tr -d ' ')"
q add T-12; say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state/logs/T-12.log"
q set T-12 state=running branch=fix/T-12 session_id=live-1 idle_passes=5 "log_bytes=$(wc -c < "$T/state/logs/T-12.log" | tr -d ' ')"
out=$(node "$B/pass.mjs" 2>&1)
check "the stall killer does not park a ticket whose log has DONE" '[ "$(field T-11 state)" = "\"done\"" ] && [ "$(field T-11 result.pr)" = 11 ] && ! echo "$out" | grep -q "T-11: no output"'
check "the stall killer still parks a quiet ticket with no DONE" '[ "$(field T-12 state)" = "\"parked\"" ] && field T-12 park | grep -q wedged'
check "DS-1099 AC1 each ended session's exit file holds its stop row: T-11 done, T-12 failed with no marker, parked" \
  'jq -e ".stop.class == \"done\" and .stop.host_action == \"record-done\"" "$T/state/workers/T-11.exit.json" >/dev/null && jq -e ".session == \"live-1\" and .stop.class == \"failed\" and .stop.end_marker_inferred == true and .stop.reaped == false and .stop.left_running == true and .stop.host_action == \"park\" and .stop.owner == \"person\"" "$T/state/workers/T-12.exit.json" >/dev/null'
# W-1: quiet with no marker, as T-12, but its session has a pid: the stall killer ends it.
WPID=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}, {\"sessionId\": \"hung-w1\", \"pid\": $WPID}]'" > "$T/stub/claude"
q add W-1; say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state/logs/W-1.log"
q set W-1 state=running branch=fix/W-1 session_id=hung-w1 idle_passes=5 "log_bytes=$(wc -c < "$T/state/logs/W-1.log" | tr -d ' ')"
out=$(node "$B/pass.mjs" 2>&1)
wgone=no; for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$WPID" 2>/dev/null || { wgone=yes; break; }; sleep 0.2; done
check "DS-1099 AC3 a session the stall killer ends leaves a killed stop row, written by the reaper" \
  '[ "$wgone" = yes ] && [ "$(field W-1 state)" = "\"parked\"" ] && jq -e ".session == \"hung-w1\" and .stop.class == \"killed\" and .stop.end_marker_inferred == true and .stop.reaped == true and .stop.left_running == false and .stop.host_action == \"park\"" "$T/state/workers/W-1.exit.json" >/dev/null && jq -se "map(.session) | index(\"hung-w1\") != null" "$T/state/workers/W-1.stops.jsonl" >/dev/null'
kill "$WPID" 2>/dev/null
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}, {\"sessionId\": \"hung-1\", \"pid\": $SPID}]'" > "$T/stub/claude"
q set W-1 state=done

# T-13: an earlier round grepped for the marker, so AUTOPILOT_DONE: sits in a tool call and its
# result but the worker never printed it: it respawns. T-14's worker printed it: it does not.
q set T-11 state=done; q set T-12 state=done
q add T-13; q set T-13 state=triaged lane=A branch=fix/T-13
{ say "AUTOPILOT_STAGE: 4/9 verify"
  node -e 'console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "grep -n \"AUTOPILOT_DONE:\" desk/bin/pass.mjs" } }] } }))'
  node -e 'console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "AUTOPILOT_DONE: pr=3 jira=none" }] } }))'
} > "$T/state/logs/T-13.log"
out=$(node "$B/harvest.mjs" "$T/state/logs/T-13.log" 2>&1)
check "harvest ignores a marker inside a tool call or tool result" '! echo "$out" | grep -q AUTOPILOT_DONE && echo "$out" | grep -q "AUTOPILOT_STAGE: 4/9"'
q add T-14; q set T-14 state=triaged lane=A branch=fix/T-14
say "AUTOPILOT_DONE: pr=14 jira=none" > "$T/state/logs/T-14.log"
out=$(node "$B/pass.mjs" 2>&1)
check "a marker only in a tool call or result does not block a respawn" '[ "$(field T-13 state)" = "\"running\"" ] && ! echo "$out" | grep -q "not respawning.*T-13"'
check "a marker the worker printed still blocks a respawn, and says why" '[ "$(field T-14 state)" = "\"triaged\"" ] && echo "$out" | grep -q "not respawning (its worker already printed AUTOPILOT_DONE): T-14"'
q set T-13 state=done

# A stage echoed at the start of a Bash command is read (S-1); DONE echoed the same way is not
# (S-2); a stage in a tool result is not (S-3); a stage in the worker's text still is (S-4).
bash_cmd(){ node -e 'console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: process.argv[1] } }] } }))' "$1"; }
for k in S-1 S-2 S-3 S-4; do q add "$k"; q set "$k" state=running "branch=fix/$k" session_id=live-1 stage=0/9; done
bash_cmd 'echo "AUTOPILOT_STAGE: 4/9 verify"; git status --porcelain' > "$T/state/logs/S-1.log"
bash_cmd 'echo "AUTOPILOT_DONE: pr=12"' > "$T/state/logs/S-2.log"
{ bash_cmd 'grep AUTOPILOT_STAGE notes.md'
  node -e 'console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "AUTOPILOT_STAGE: 9/9 cleanup" }] } }))'
} > "$T/state/logs/S-3.log"
say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state/logs/S-4.log"
out=$(node "$B/pass.mjs" 2>&1)
render=$(node "$B/queue.mjs" render 2>&1)
check "DS-173 AC1 a stage echoed at the start of a Bash command is recorded" '[ "$(field S-1 stage)" = "\"4/9\"" ] && echo "$render" | grep -E "S-1\b" | grep -q "4/9"'
check "DS-173 AC2 DONE echoed from Bash does not record the ticket done" '[ "$(field S-2 state)" = "\"running\"" ] && [ "$(field S-2 result)" = null ]'
check "DS-173 AC3 a stage in a tool result does not change the stage" '[ "$(field S-3 stage)" = "\"0/9\"" ]'
check "DS-173 AC4 a stage in the worker's text is recorded as before" '[ "$(field S-4 stage)" = "\"3/9\"" ]'
for k in S-1 S-2 S-3 S-4; do q set "$k" state=done; done

# T-15 and T-16 finish with real branches: T-15 changed a file outside its triaged scope, T-16 only its
# scope, a test and a lockfile. Report only: both are recorded done, and the idle batch gives the total.
git -C "$T/repo" update-ref refs/remotes/origin/main main; mkdir -p "$T/state/triage"
for k in T-15 T-16; do
  git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k" main
  echo x > "$T/wt/$k/a.js"; mkdir -p "$T/wt/$k/tests"; echo x > "$T/wt/$k/tests/test_a.sh"; echo x > "$T/wt/$k/yarn.lock"
  echo '{"ticket":"'"$k"'","files_in_scope":["a.js"]}' > "$T/state/triage/$k.json"
done
echo x > "$T/wt/T-15/README.md"; mkdir -p "$T/wt/T-15/lib"; echo x > "$T/wt/T-15/lib/b.js"
for k in T-15 T-16; do git -C "$T/wt/$k" add -A; git -C "$T/wt/$k" commit -q -m work
  q add "$k"; q set "$k" state=running "branch=fix/$k" "worktree=$T/wt/$k" session_id=gone
  say "AUTOPILOT_DONE: pr=${k#T-} jira=none" > "$T/state/logs/$k.log"; done
out=$(node "$B/pass.mjs" 2>&1)
check "AC2 a finished ticket's out-of-scope files are listed against it" 'echo "$out" | grep -q "T-15: README.md, lib/b.js" && [ "$(field T-15 out_of_scope)" = "[\"README.md\",\"lib/b.js\"]" ]'
check "AC2 the ticket proceeds as today"                 '[ "$(field T-15 state)" = "\"done\"" ] && [ "$(field T-15 result.pr)" = 15 ] && ! echo "$out" | grep -q "NOTIFY.*T-15"'
check "AC1 scope, a test and a lockfile report nothing"  '[ "$(field T-16 out_of_scope)" = "[]" ] && ! echo "$out" | grep -qE "T-16: (a.js|tests/|yarn.lock)"'
all_done
out=$(node "$B/pass.mjs" 2>&1)
check "AC3 an idle batch gives the scope total"         'echo "$out" | grep -q "^IDLE" && echo "$out" | grep -q "scope: 1 of 2 checked ticket(s) changed files outside their triaged scope, 2 file(s) in all"'
check "DS-122 an idle batch gives each worker's cost, unknown where its log has no result event" 'echo "$out" | grep -q "^WORKER COST" && echo "$out" | grep -qE "^  T-15 +1 +unknown +unknown +unknown +none +unknown" && echo "$out" | grep -qE "^  total .*not counted\)$"'
check "#1486 an idle pass records it in the pass record, at the pass's own time" '[ "$(jq -r ".pass.idle_at != null and .pass.idle_at == .pass.at" "$DESK_QUEUE")" = true ]'
check "DS-1970 AC1 the pass record names the login the pass ran on" '[ "$(jq -r .pass.login "$DESK_QUEUE")" = default ]'

# T-17 advances a stage while a live process holds the queue lock past its wait: the refused write is
# in the report, naming the ticket and the change, not dropped.
q add T-17; q set T-17 state=running branch=fix/T-17 session_id=live-1 stage=2/9
say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state/logs/T-17.log"
sleep 30 & holder=$!
mkdir "$T/queue.json.lock"; echo "$holder" > "$T/queue.json.lock/pid"
out=$(DESK_QUEUE_LOCK_WAIT_MS=200 node "$B/pass.mjs" 2>&1)
check "AC12 a refused queue write names the ticket and the change" 'echo "$out" | grep -q "T-17: queue write refused, not recorded — set stage=3/9 — .*pid $holder" && [ "$(field T-17 stage)" = "\"2/9\"" ]'
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null

# A worker count the user set is theirs. A fresh queue and state under a §3b default of 3, cap 6.
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `3 / 6` |\n'; } > "$T/config2.md"
export DESK_CONFIG="$T/config2.md" DESK_QUEUE="$T/queue2.json" DESK_AUTOPILOT_STATE="$T/state2"; mkdir -p "$T/state2/logs"
q init c
out=$(node "$B/pass.mjs" 2>&1)
check "DS-115 AC2 a count nobody set reports the §3b default" 'echo "$out" | grep -qx "workers: concurrency 3, the §3b default"'
q set-batch concurrency=4 concurrency_by=user
out=$(node "$B/pass.mjs" 2>&1)
check "DS-115 AC1 a count the user set reports as theirs" 'echo "$out" | grep -qx "workers: concurrency 4, set by the user" && [ "$(bfield concurrency_user)" = 4 ]'
q set-batch concurrency=1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-115 a lowering on memory keeps the user's number" '[ "$(bfield concurrency_by)" = "\"user\"" ] && [ "$(bfield concurrency_user)" = 4 ] && echo "$out" | grep -q "workers: concurrency 1, lowered on memory from the user.s 4: raise back to 4"'
# #926: under a spawn gate, the line says "on memory" only with available memory under the ladder's line.
out=$(DESK_MEM_AVAIL_GB=15 AUTOPILOT_MIN_AVAIL_GB=8 node "$B/pass.mjs" 2>&1)
check "#926 a count below the user's with memory above the line says memory did not lower it" 'echo "$out" | grep -q "workers: concurrency 1, below the user.s 4, though available memory is 15.0G, at or above the ladder.s 8G line, so memory did not lower it" && ! echo "$out" | grep -q "lowered on memory"'
out=$(DESK_MEM_AVAIL_GB=3 AUTOPILOT_MIN_AVAIL_GB=8 node "$B/pass.mjs" 2>&1)
check "#926 one under the line says memory lowered it, with the figure" 'echo "$out" | grep -q "workers: concurrency 1, lowered on memory from the user.s 4 (available memory 3.0G, under the ladder.s 8G line): raise back to 4"'
q set-batch concurrency_by=null
check "DS-115 handing the count back to the ladder drops the user's number" '[ "$(bfield concurrency_user)" = null ]'
q set-batch concurrency=0 concurrency_by=user
q add P-1; q set P-1 state=triaged lane=A branch=fix/P-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-115 AC7 concurrency 0 pauses spawns and says so, not IDLE" '[ "$(field P-1 state)" = "\"triaged\"" ] && ! echo "$out" | grep -q "^IDLE" && echo "$out" | grep -q "paused: new spawns are paused by the batch.s worker count (concurrency 0); 1 triaged ticket(s) wait"'

# AC3–AC6: the ladder rows in desk-autopilot keep a count the user set.
# The ladder moved to its reference file with DS-202's split.
SK="$SRC/skills/desk-autopilot/references/concurrency-and-memory.md"
row=$(grep -E '^\| > 8 GiB \|' "$SK")
check "DS-115 AC3 the > 8 GiB row keeps a count the user set" 'echo "$row" | grep -q "a count the user set (\`concurrency_by\` is \`user\`): keep that number"'
check "DS-115 AC4 otherwise the §3b default, one higher only after an idle pass" 'echo "$row" | grep -q "Otherwise use the §3b default, going one higher, up to the cap, only after a slot sat idle a whole pass" && ! grep -qE "concurrency 2[;,]" "$SK"'
check "DS-115 AC5 lowering on memory leaves concurrency_by" 'grep -E "^\| < 4 GiB \|" "$SK" | grep -q "leave \`concurrency_by\` as it is" && grep -q "lower with \`set-batch concurrency=<n>\` alone and leave \`concurrency_by\` as it is" "$SK"'
check "DS-115 AC6 raising back returns to the user's number" 'grep -q "When raising back, return to the user.s number" "$SK"'

# DS-117: a pass skips the ports running workers hold in another repo's queue under DESK_HOME. Each
# case is a fresh queue with one triaged ticket, spawning from a floor nothing here listens on.
export DESK_CONFIG="$T/config.md" AUTOPILOT_PORT_FLOOR=47501; mkdir -p "$T/desk/repos/acme__other"
other(){ printf '%s\n' "$1" > "$T/desk/repos/acme__other/queue.json"; }
spawn_one(){ export DESK_QUEUE="$T/queue-$1.json" DESK_AUTOPILOT_STATE="$T/state-$1"; mkdir -p "$T/state-$1/logs"
  q init "$1"; q add "$1"; q set "$1" state=triaged lane=A "branch=fix/$1"; out=$(node "$B/pass.mjs" 2>&1); }
other '{"tickets":{"O-1":{"key":"O-1","state":"running","port":47501}}}'
spawn_one P-171
check "DS-117 AC1 a port another repo's running worker holds is skipped" '[ "$(field P-171 state)" = "\"running\"" ] && [ "$(field P-171 port)" = 47502 ]'
other '{"tickets":{"O-1":{"key":"O-1","state":"done","port":47501}}}'
spawn_one P-172
check "DS-117 AC2 a port only another repo's done ticket recorded is used" '[ "$(field P-172 state)" = "\"running\"" ] && [ "$(field P-172 port)" = 47501 ]'
other '{"tickets": not json'
spawn_one P-173
check "DS-117 AC3 an unreadable queue does not stop the spawn, and the report names it" '[ "$(field P-173 state)" = "\"running\"" ] && [ "$(field P-173 port)" = 47501 ] && echo "$out" | grep -qF "ports: $T/desk/repos/acme__other/queue.json is not valid JSON ("'
# The same for a named batch's queue beside that repo's standing one.
X1="$T/desk/repos/acme__other/batches/X-1"; mkdir -p "$X1"; other '{"tickets":{}}'
printf '%s\n' '{"tickets":{"X-2":{"key":"X-2","state":"running","port":47501}}}' > "$X1/queue.json"
spawn_one P-174
check "DS-305 AC1 a port a named batch's running worker holds is skipped" '[ "$(field P-174 state)" = "\"running\"" ] && [ "$(field P-174 port)" = 47502 ]'
printf '%s\n' '{"tickets": not json' > "$X1/queue.json"
spawn_one P-175
check "DS-305 AC4 an unreadable named batch's queue does not stop the spawn, and the report names it" '[ "$(field P-175 state)" = "\"running\"" ] && [ "$(field P-175 port)" = 47501 ] && echo "$out" | grep -qF "ports: $X1/queue.json is not valid JSON ("'
rm -rf "$T/desk/repos/acme__other/batches"; other '{"tickets": not json'
# #823: ports a peer session claimed at handshake (port-claims.mjs) are skipped though nothing listens.
node "$B/port-claims.mjs" claim 47501-47502 --by 'peer acme/shop' >/dev/null
spawn_one P-176
check "#823 a port range a peer claimed is skipped, though its server is down" '[ "$(field P-176 state)" = "\"running\"" ] && [ "$(field P-176 port)" = 47503 ]'
node "$B/port-claims.mjs" release --by 'peer acme/shop' >/dev/null
spawn_one P-177
check "#823 once the peer releases it, the port is used again" '[ "$(field P-177 state)" = "\"running\"" ] && [ "$(field P-177 port)" = 47501 ]'
# DS-825: a claim that lapsed unrenewed (its peer's session gone) no longer blocks its ports, and the
# pass says it dropped it, once; a claims file it cannot read is named, and the pass picks as before.
claims="$HOME/.desk-autopilot/port-claims.jsonl"
echo '{"at":"2026-01-01T00:00:00.000Z","by":"peer gone","event":"claim","from":47501,"to":47502,"until":"2026-01-01T12:00:00.000Z"}' >> "$claims"
spawn_one P-178
check "DS-825 AC3 a lapsed claim's ports are used, and the report says the stale claim was dropped" '[ "$(field P-178 port)" = 47501 ] && echo "$out" | grep -qF "ports: dropped peer gone'"'"'s claim on 47501-47502, which lapsed unrenewed at 2026-01-01T12:00:00.000Z"'
spawn_one P-179
check "DS-825 AC3 a claim dropped once is not reported again" '[ "$(field P-179 port)" = 47501 ] && ! echo "$out" | grep -qF "peer gone"'
mv "$claims" "$claims.aside"; mkdir "$claims"
spawn_one P-180
check "DS-825 AC4 a claims file that cannot be read is named, and the pass picks as before" '[ "$(field P-180 state)" = "\"running\"" ] && [ "$(field P-180 port)" = 47501 ] && echo "$out" | grep -qF "ports: the port claims file $claims cannot be read (EISDIR)"'
rmdir "$claims"
spawn_one P-181
check "DS-825 AC4 a missing claims file is named, and the pass picks as before" '[ "$(field P-181 state)" = "\"running\"" ] && [ "$(field P-181 port)" = 47501 ] && echo "$out" | grep -qF "ports: there is no port claims file $claims, so no peer has claimed a port"'
mv "$claims.aside" "$claims"
# DS-910: with the port lease kind on, a pass skips a port a peer session leases, and hands each
# worker's port lease to the pid spawn-worker.sh printed. The peer and the worker are sleep processes.
export DESK_LEASE_DIR="$T/leases" DESK_MACHINE="$T/machine-ports-on.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `port=on` | test |\n' > "$DESK_MACHINE"
other '{"tickets":{}}'
PEER=$( (sleep 300 >/dev/null 2>&1 & echo $!) ); WPID=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
node "$B/leases.mjs" acquire port 47501 --ttl 3600 --label 'peer session acme/shop' --pid "$PEER" >/dev/null
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.kept"
printf 'if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1 pid=%s port=$AUTOPILOT_PORT"; fi\n' "$WPID" > "$T/desk/bin/spawn-worker.sh"
spawn_one P-910
check "DS-910 AC1 a port a peer session leases is not given out, though nothing listens on it" '[ "$(field P-910 state)" = "\"running\"" ] && [ "$(field P-910 port)" = 47502 ]'
check "DS-910 AC3 the lease list shows the worker's port held by its process, with its repo, batch and ticket" 'node "$B/leases.mjs" list --json | jq -e --argjson p "$WPID" "select(.key == \"47502\" and .owner.pid == \$p and .label == \"acme/widgets standing P-910\")" >/dev/null'
kill "$PEER"; while kill -0 "$PEER" 2>/dev/null; do sleep 0.1; done
spawn_one P-911
check "DS-910 AC6 a peer whose process exited no longer holds its port, and the report says so" '[ "$(field P-911 port)" = 47501 ] && echo "$out" | grep -qF "ports: dropped the stale lease on port 47501 held by peer session acme/shop (pid $PEER): owner exited"'
printf '{not json' > "$T/leases/leases.json"
spawn_one P-912
check "DS-910 AC9 an unreadable lease store picks by the legacy rule and the report says so" '[ "$(field P-912 state)" = "\"running\"" ] && [ "$(field P-912 port)" = 47501 ] && echo "$out" | grep -qF "ports: leases were unreadable ("'
kill "$WPID" 2>/dev/null; mv "$T/spawn-worker.kept" "$T/desk/bin/spawn-worker.sh"; unset DESK_LEASE_DIR DESK_MACHINE

# DS-916: memory reservations. A worker's share is the machine profile's 48 GB ceiling over its cap of
# 6 workers, 8 GB. The peer session and the worker are sleep processes, and spawn-worker.sh prints the
# worker's pid.
export DESK_LEASE_DIR="$T/leases-mem" DESK_MACHINE="$T/machine-mem.md"
# mem_kind <mode> [<ceiling GB>|none] [<machine cap>|none]: the machine profile, by default 48 GB and 3 / 6.
mem_kind(){ { printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `mem=%s` | test |\n' "$1"
  [ "${3:-3 / 6}" = none ] || printf '| `autopilot-concurrency` | `%s` | test |\n' "${3:-3 / 6}"
  [ "${2:-48}" = none ] || printf '| `memory-ceiling-gb` | `%s` | test |\n' "${2:-48}"; } > "$DESK_MACHINE"; }
memlist(){ node "$B/leases.mjs" list --json 2>/dev/null | jq -c 'select(.kind == "mem")'; }
new_worker(){ WPID=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
  printf 'if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1 pid=%s port=$AUTOPILOT_PORT"; fi\n' "$WPID" > "$T/desk/bin/spawn-worker.sh"; }
other '{"tickets":{}}'
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.kept"
PEER=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
new_worker; mem_kind on
node "$B/leases.mjs" acquire mem 'full suite' --units 10 --ttl 3600 --label 'acme/shop full suite' --pid "$PEER" >/dev/null
spawn_one M-4
check "DS-916 AC4 a pass counts the 10 GB a session in another repo reserved for a full suite" 'echo "$out" | grep -qF "memory reservations: 10G of the 48G ceiling reserved, a worker'"'"'s share 8G; largest holders: acme/shop full suite 10G (pid $PEER)"'
check "DS-916 AC2 with room under the ceiling the worker starts, its share reserved and held by its process" '[ "$(field M-4 state)" = "\"running\"" ] && memlist | jq -e --argjson p "$WPID" "select(.key == \"worker M-4\" and .units == 8 and .owner.pid == \$p and .label == \"acme/widgets standing M-4\")" >/dev/null'
kill "$WPID"; while kill -0 "$WPID" 2>/dev/null; do sleep 0.1; done
check "DS-916 AC3 once the worker's process exits, its reservation is back in the pool" '[ -z "$(memlist | jq -r "select(.key == \"worker M-4\") | .id")" ] && [ "$(memlist | jq -s "map(.units) | add")" = 10 ]'
new_worker
# A session reserves 34 GB more while the pass runs the preflight, after the pass counted 10 GB: the
# share is refused under the store's lock, so the worker does not start.
printf 'if [ "$3" = preflight ]; then node "%s/leases.mjs" acquire mem build --units 34 --ttl 3600 --label "acme/shop build" --pid %s >/dev/null; echo "[preflight] pass"; else echo "[spawn] ticket=$1 pid=%s port=$AUTOPILOT_PORT"; fi\n' "$B" "$PEER" "$WPID" > "$T/desk/bin/spawn-worker.sh"
# Its log is a worker's from before it joined this queue: the refused start's preflight goes in a log of its own.
mkdir -p "$T/state-M-9/logs"; printf '{"type":"result","session_id":"m9-old","total_cost_usd":2}\n' > "$T/state-M-9/logs/M-9.log"; touch -t 202601010000 "$T/state-M-9/logs/M-9.log"
spawn_one M-9
check "a refused start's preflight leaves an earlier admission's log at its own write time" '[ "$(grep -c . "$T/state-M-9/logs/M-9.log")" = 1 ] && grep -q "\"type\":\"desk_preflight\"" "$T/state-M-9/logs/M-9.log" && gzip -dc "$T/state-M-9/logs/M-9.log.round1.gz" | grep -q m9-old && [ -z "$(find "$T/state-M-9/logs/M-9.log.round1.gz" -newermt 2026-01-02)" ]'
check "DS-916 with the kind on, a share refused since the pass counted starts no worker and says why" '[ "$(field M-9 state)" != "\"running\"" ] && [ -z "$(memlist | jq -r "select(.key == \"worker M-9\") | .id")" ] && echo "$out" | grep -qF "memory: M-9 not started, its 8G share no longer fits under the 48G ceiling: 44 of 48 GiB of memory are held, and this asks for 8"'
new_worker
spawn_one M-1
check "DS-916 AC1 with 44 of 48 GB reserved and an 8 GB share, nothing spawns, naming the ceiling, the total and the largest holders" '[ "$(field M-1 state)" = "\"triaged\"" ] && [ -z "$(memlist | jq -r "select(.key == \"worker M-1\") | .id")" ] && echo "$out" | grep -qF "memory reservations: 44G of the 48G ceiling reserved, a worker'"'"'s share 8G; largest holders: acme/shop build 34G (pid $PEER), acme/shop full suite 10G (pid $PEER): no worker'"'"'s share fits under the ceiling, so nothing starts this pass"'
# DS-1691: the same full pool leaves this batch, with nothing running, a cap of 0. A red base's repair,
# which takes a slot of its own above a full cap (DS-1512), takes none above a cap of 0: no start is
# counted, so desk-q audit's cap check finds no break in the pass's metrics line.
export DESK_QUEUE="$T/queue-M-6.json" DESK_AUTOPILOT_STATE="$T/state-M-6"; mkdir -p "$T/state-M-6/logs"
q init M-6; q add M-6; q set M-6 state=triaged lane=A branch=fix/M-6 admitted_by=base-red; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1691 AC1 under a cap of 0 a red base's repair is not started" '[ "$(field M-6 state)" = "\"triaged\"" ] && [ -z "$(memlist | jq -r "select(.key == \"worker M-6\") | .id")" ] && ! echo "$out" | grep -q "started in its own slot above every count"'
check "DS-1691 AC3 the pass records a cap of 0 and no start, which desk-q audit's cap check reads as no break" \
  'tail -n 1 "$T/state-M-6/passes.jsonl" | jq -ce .cap | node --input-type=module -e "import { readFileSync } from \"node:fs\"; import { capExceeded } from \"$B/pass-metrics.mjs\"; const c = JSON.parse(readFileSync(0, \"utf8\")); process.exit(c.effective === 0 && c.started === 0 && !capExceeded(c) ? 0 : 1)"'
mem_kind shadow
spawn_one M-8
check "DS-916 AC8 in shadow a full pool still spawns by the legacy rules, and the lease log records a would-refuse with the reserved total" '[ "$(field M-8 state)" = "\"running\"" ] && memlist | jq -e --argjson p "$WPID" "select(.key == \"worker M-8\" and .owner.pid == \$p)" >/dev/null && grep "\"would-refuse\"" "$DESK_LEASE_DIR/leases.log.jsonl" | grep "\"kind\":\"mem\"" | grep -qF "44 of 48 GiB of memory are held, and this asks for 8"'
kill "$PEER" "$WPID" 2>/dev/null; rm -rf "$DESK_LEASE_DIR"; new_worker
mem_kind on none
spawn_one M-7
check "DS-916 AC7 with no memory ceiling in the machine profile nothing is reserved and the worker starts as before" '[ "$(field M-7 state)" = "\"running\"" ] && [ -z "$(memlist)" ] && ! echo "$out" | grep -q "memory reservations:"'
# A harm line the memory watch wrote a minute ago, for the pass to hold on; the gate needs a start above 0.
harm(){ mkdir -p "$T/state-$1"; printf '{"SWAP-GROWING":{"at":%s,"line":"SWAP-GROWING: swap used went from 1.0G to 4.0G, up 3.0G in 10m: hold new spawns"}}\n' "$(( ($(date +%s) - 60) * 1000 ))" > "$T/state-$1/mem-harm.json"; }
awk '{ print } /Worktrees directory/ { print "| Running on WSL? | `yes` |" }' "$T/config.md" > "$T/config-wsl.md"
export DESK_CONFIG="$T/config-wsl.md"
mem_kind off; harm M-10
AUTOPILOT_MIN_AVAIL_GB=0.01 spawn_one M-10
check "DS-916 AC10 with the kind off nothing is reserved, and memory is judged by the avail ladder alone" '[ "$(field M-10 state)" = "\"running\"" ] && [ -z "$(memlist)" ] && ! echo "$out" | grep -qE "memory harm|memory reservations:"'
for k in shadow on; do
  mem_kind "$k"; harm "M-5$k"
  AUTOPILOT_MIN_AVAIL_GB=0.01 spawn_one "M-5$k"
  check "DS-916 AC5 with the kind $k on WSL a recent harm line holds every spawn, naming the signal" '[ "$(field "M-5$k" state)" = "\"triaged\"" ] && echo "$out" | grep -qF "memory harm: SWAP-GROWING within the last 10m"'
done
# DS-1467 (supersedes DS-916 AC6): on WSL Windows' own free memory under 2G holds every spawn, with no
# harm signal and vmmem nowhere near its grant. powershell.exe is a stub that prints $T/winfree and logs
# each call; the passes in one state directory share the hold's count between readings.
printf '#!/bin/sh\necho x >> "%s/winfree.calls"\n[ -s "%s/winfree" ] || exit 1\ncat "%s/winfree"\n' "$T" "$T" "$T" > "$T/stub/powershell.exe"; chmod +x "$T/stub/powershell.exe"
# win_pass <KEY> <free GB>|fail: a pass in the shared state directory state-win, Windows reading that.
win_pass(){ if [ "$2" = fail ]; then : > "$T/winfree"; else echo "$2" > "$T/winfree"; fi
  export DESK_QUEUE="$T/queue-$1.json" DESK_AUTOPILOT_STATE="$T/state-win"; mkdir -p "$T/state-win/logs"
  q init "$1"; q add "$1"; q set "$1" state=triaged lane=A "branch=fix/$1"; out=$(AUTOPILOT_MIN_AVAIL_GB=0.01 node "$B/pass.mjs" 2>&1); }
mem_kind shadow
win_pass M-6 1.2
check "DS-1467 AC1 on WSL with Windows free memory at 1.2G and no harm signal, nothing spawns and the log names Windows free memory with the reading" '[ "$(field M-6 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "memory: Windows free memory is 1.2G, under 2G on this WSL host — holding spawns"'
win_pass M-61 2.5
check "DS-1467 AC2 the next reading back over 2G keeps the hold for that pass" '[ "$(field M-61 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "memory: Windows free memory is 2.5G, back over 2G for 1 of the 2 readings in a row that lift its hold"'
new_worker; win_pass M-62 3.1
check "DS-1467 AC3 a second reading in a row over 2G lifts the hold, and the pass spawns as the reservations and the ladder allow" '[ "$(field M-62 state)" = "\"running\"" ] && memlist | jq -e "select(.key == \"worker M-62\")" >/dev/null && echo "$out" | grep -qF "Windows free memory: 3.1G, over 2G for 2 readings in a row, so its hold on spawns is lifted"'
new_worker; win_pass M-63 fail
check "DS-1467 AC4 on WSL a Windows reading that fails spawns as before, and the log says the figure could not be read" '[ "$(field M-63 state)" = "\"running\"" ] && echo "$out" | grep -qF "Windows free memory: could not be read (exit 1), so it holds no spawn this pass"'
# A harm line beside a Windows reading under 2G: the harm signal names the hold, and the reading is said too.
harm win
win_pass M-65 1.1
check "DS-1467 AC1 with a harm signal standing too, the log still names Windows free memory with the reading" '[ "$(field M-65 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "memory harm: SWAP-GROWING" && echo "$out" | grep -qF "memory: Windows free memory is 1.1G, under 2G on this WSL host, which holds spawns too"'
rm -f "$T/state-win/mem-harm.json"
# Off WSL: the config's WSL row says no, so the kernel of the host the suite runs on does not decide.
awk '{ print } /Worktrees directory/ { print "| Running on WSL? | `no` |" }' "$T/config.md" > "$T/config-nowsl.md"
export DESK_CONFIG="$T/config-nowsl.md"; rm -f "$T/winfree.calls"; new_worker
AUTOPILOT_MIN_AVAIL_GB=0.01 spawn_one M-64
check "DS-1467 AC5 off WSL no Windows reading is attempted and spawning is unchanged" '[ "$(field M-64 state)" = "\"running\"" ] && [ ! -e "$T/winfree.calls" ] && ! echo "$out" | grep -q "Windows free memory"'
rm -f "$T/stub/powershell.exe"; export DESK_CONFIG="$T/config.md"
mem_kind on; printf '{not json' > "$DESK_LEASE_DIR/leases.json"
spawn_one M-12
check "DS-916 AC12 with the lease store unreadable the pass spawns by the legacy rules, saying leases were unreadable" '[ "$(field M-12 state)" = "\"running\"" ] && echo "$out" | grep -qF "memory reservations: leases were unreadable (" && echo "$out" | grep -qF "so memory is judged by the legacy rules"'
# A lease directory that is a file cannot be locked: the broker's error is not the store's, and the
# pass still judges memory by the legacy rules rather than stopping.
new_worker; printf 'x' > "$T/leases-file"; export DESK_LEASE_DIR="$T/leases-file"
spawn_one M-13
check "DS-916 AC12 a lease directory that cannot be locked still spawns by the legacy rules, saying leases were unreadable" '[ "$(field M-13 state)" = "\"running\"" ] && echo "$out" | grep -qF "memory reservations: leases were unreadable ("'
kill "$WPID" 2>/dev/null
# DS-992: a worker's share is the ceiling over the machine profile's cap, whatever the repo's own cap:
# 56 GB over a machine cap of 18 is 3 GB for a repo at 2 / 3 and for one at 8 / 12 alike.
export DESK_LEASE_DIR="$T/leases-992"; WPIDS=""
repo_cap(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `%s` |\n' "$2"; } > "$T/config-cap-$1.md"; }
repo_cap small '2 / 3'; repo_cap large '8 / 12'
# spawn_at <small|large> <KEY>: a pass in a repo with that cap starts KEY's worker.
spawn_at(){ new_worker; WPIDS="$WPIDS $WPID"; DESK_CONFIG="$T/config-cap-$1.md" spawn_one "$2"; }
share_of(){ memlist | jq -r --arg k "worker $1" 'select(.key == $k) | .units'; }
mem_kind on 56 '9 / 18'
spawn_at small M-20
check "DS-992 AC1 under a 56 GB ceiling and a machine cap of 18, a worker in a repo capped at 3 reserves 3 GB" '[ "$(field M-20 state)" = "\"running\"" ] && [ "$(share_of M-20)" = 3 ]'
spawn_at large M-21
check "DS-992 AC2 a worker in a repo capped at 12 reserves the same 3 GB" '[ "$(field M-21 state)" = "\"running\"" ] && [ "$(share_of M-21)" = 3 ]'
mem_kind on 56 none
spawn_at small M-22
check "DS-992 AC3 with no machine cap in the profile, the share is the ceiling over the repo's own cap of 3" '[ "$(share_of M-22)" = 18 ]'
# shellcheck disable=SC2086
kill $WPIDS 2>/dev/null; rm -rf "$DESK_LEASE_DIR"; WPIDS=""
mem_kind shadow 56 '9 / 18'
for k in F-1 F-2; do spawn_at small "M-$k"; done
for k in N-1 N-2 N-3 N-4 N-5 N-6; do spawn_at large "M-$k"; done
check "DS-992 AC4 two workers from a repo capped at 3 and six from one capped at 12 reserve 24 GB, and the lease log holds no mem would-refuse" '[ "$(memlist | jq -s "map(.units) | add")" = 24 ] && ! grep "\"would-refuse\"" "$DESK_LEASE_DIR/leases.log.jsonl" | grep -q "\"kind\":\"mem\""'
# shellcheck disable=SC2086
kill $WPIDS 2>/dev/null; mv "$T/spawn-worker.kept" "$T/desk/bin/spawn-worker.sh"; unset DESK_LEASE_DIR DESK_MACHINE
# What an orchestrator on WSL is told at Stage 0b, by the mem kind's mode.
WSLREF="$SRC/skills/desk-autopilot/references/wsl-memory.md"
check "DS-916 AC9 with the kind shadow or on, the WSL reference starts no Monitor on Windows free memory" 'grep -qF -- "- **\`shadow\` or \`on\`**: start no \`Monitor\` on Windows free memory." "$WSLREF"'
check "DS-916 AC11 with the kind off, it runs the Windows free memory Monitor as before" 'grep -qF -- "- **\`off\`**: the pass ignores those signals, so run a third \`Monitor\` on the host figure as before" "$WSLREF" && grep -qF "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB" "$WSLREF"'

# DS-121: a worker at the 5-hour usage limit. The event is the rejection recorded from a real worker,
# with its reset moved to suit each case. Each case is a running ticket whose log stopped growing
# five passes ago, one pass from the stall killer.
export DESK_QUEUE="$T/queue-u.json" DESK_AUTOPILOT_STATE="$T/state-u" AUTOPILOT_PORT_FLOOR=47601; mkdir -p "$T/state-u/logs"
quiet_running(){ q add "$1"; q set "$1" state=running lane=A "branch=fix/$1" "session_id=$2" idle_passes=5 "log_bytes=$(wc -c < "$T/state-u/logs/$1.log" | tr -d ' ')"; }
now=$(date +%s)
q init u
LPID=$( (sleep 300 >/dev/null 2>&1 & echo $!) )
stub_claude "[{\"sessionId\": \"live-1\"}, {\"sessionId\": \"lim-1\", \"pid\": $LPID}]"
probe_says limited $((now + 3600))

# U-1: a live worker at the limit is never stopped or parked, whatever an old config row says.
{ say "AUTOPILOT_STAGE: 3/9 implement"; limit_event $((now + 3600)); } > "$T/state-u/logs/U-1.log"
quiet_running U-1 lim-1
{ cat "$T/config.md"; echo '| `autopilot-usage-resume` | Resume across the usage limit | `no` | `no` |'; } > "$T/config-old-row.md"
out=$(DESK_CONFIG="$T/config-old-row.md" node "$B/pass.mjs" 2>&1)
check "DS-344 AC4b a worker at the 5-hour limit is paused, never parked, whatever the retired row says" '[ "$(field U-1 state)" = "\"running\"" ] && [ "$(field U-1 park)" = null ] && kill -0 "$LPID" 2>/dev/null && ! echo "$out" | grep -q "worker was stopped"'
kill "$LPID" 2>/dev/null
q set U-1 state=done
# U-7: the worker resumed before any pass saw it paused: it carries on, and the batch notes say so.
{ limit_event $((now - 60)); say "AUTOPILOT_STAGE: 5/9 evidence"; } > "$T/state-u/logs/U-7.log"
quiet_running U-7 live-1; q set U-7 idle_passes=0
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 a worker that resumed before a pass saw it carries on, and is not parked" '[ "$(field U-7 state)" = "\"running\"" ] && grep -q "^- \[U-7\] resumed after the 5-hour usage limit (reset at .* UTC)" "$T/state-u/batch-notes.md"'
q set U-7 state=done
# U-8: the session registry cannot be read: a worker at the limit is left running, and the pass says so.
printf '#!/bin/sh\nexit 1\n' > "$T/stub/claude"
{ say "AUTOPILOT_STAGE: 3/9 implement"; limit_event $((now + 3600)); } > "$T/state-u/logs/U-8.log"
quiet_running U-8 live-1; q set U-8 idle_passes=0
out=$(node "$B/pass.mjs" 2>&1)
check "DS-121 AC2 an unreadable registry leaves a worker at the limit running, and says so" '[ "$(field U-8 state)" = "\"running\"" ] && echo "$out" | grep -q "could not read the session registry"'
stub_claude '[{"sessionId": "live-1"}]'; q set U-8 state=done

# U-2: the reset an hour away: paused, not wedged, and the quiet count cleared.
{ say "AUTOPILOT_STAGE: 4/9 verify"; limit_event $((now + 3600)); } > "$T/state-u/logs/U-2.log"
quiet_running U-2 live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-121 AC1 a worker paused at the limit is reported with its reset time" 'echo "$out" | grep -q "^paused on the usage limit: U-2 on the 5-hour usage limit until $(date -u -r $((now + 3600)) "+%Y-%m-%d %H:%M" 2>/dev/null || date -u -d "@$((now + 3600))" "+%Y-%m-%d %H:%M") UTC, then it resumes"'
check "DS-121 AC1 and is not stopped as wedged"          '[ "$(field U-2 state)" = "\"running\"" ] && [ "$(field U-2 idle_passes)" = 0 ] && ! echo "$out" | grep -q "U-2: no output"'

# U-3: the model answered after the limit: the batch notes record the resume.
{ limit_event $((now - 60)); say "AUTOPILOT_STAGE: 5/9 evidence"; } > "$T/state-u/logs/U-3.log"
quiet_running U-3 live-1; q set U-3 idle_passes=0
out=$(node "$B/pass.mjs" 2>&1)
check "DS-121 AC3 a resumed worker's resume is in the batch notes" 'grep -q "^- \[U-3\] resumed after the 5-hour usage limit (reset at .* UTC)" "$T/state-u/batch-notes.md"'
check "DS-121 AC3 a resumed worker is not reported paused" '[ "$(field U-3 state)" = "\"running\"" ] && ! echo "$out" | grep -q "paused on the usage limit: .*U-3"'
q set U-2 state=done; q set U-3 state=done

# U-9: a rejection with no reset time is still the limit: paused until a probe call succeeds.
{ say "AUTOPILOT_STAGE: 4/9 verify"; echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}'; } > "$T/state-u/logs/U-9.log"
quiet_running U-9 live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-344 a rejection with no reset time is a pause, not a stall" '[ "$(field U-9 state)" = "\"running\"" ] && echo "$out" | grep -q "^paused on the usage limit: U-9 on the 5-hour usage limit, then it resumes"'
q set U-9 state=done

# U-10: the tail a real worker wrote at the limit, its reset moved an hour ahead. After the
# rejection come the error messages written in the model's place and a subagent's reply to a request
# already in flight; neither is the model answering, so the session's 429 is the same 5-hour limit.
{ say "AUTOPILOT_STAGE: 4/9 verify"; node -e 'const fs = require("fs"); process.stdout.write(fs.readFileSync(process.argv[1], "utf8").replaceAll("1792768800", process.argv[2]))' "$S/fixtures/usage-limit-five-hour-session.jsonl" $((now + 3600)); } > "$T/state-u/logs/U-10.log"
quiet_running U-10 live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-174 AC2 a real worker's tail at the limit is paused on the 5-hour limit with its reset time" '[ "$(field U-10 state)" = "\"running\"" ] && echo "$out" | grep -q "^paused on the usage limit: U-10 on the 5-hour usage limit until $(date -u -r $((now + 3600)) "+%Y-%m-%d %H:%M" 2>/dev/null || date -u -d "@$((now + 3600))" "+%Y-%m-%d %H:%M") UTC, then it resumes"'
check "DS-174 AC2 and is neither unrecognised nor recorded as resumed" '! echo "$out" | grep -q "unrecognised usage-limit event: U-10" && ! grep -q "^- \[U-10\] resumed" "$T/state-u/batch-notes.md"'
q set U-10 state=done

# U-4: a rate-limit event that is neither traffic under the limit nor a rejection is named, not
# guessed at, and the stall check runs as before. U-5's only event is ordinary traffic, and the limit
# event appears only quoted inside a tool result: neither is a pause.
{ say "AUTOPILOT_STAGE: 4/9 verify"; echo '{"type":"rate_limit_event","rate_limit_info":{"status":"throttled","rateLimitType":"five_hour"}}'; } > "$T/state-u/logs/U-4.log"
quiet_running U-4 live-1
{ say "AUTOPILOT_STAGE: 4/9 verify"; cat "$S/fixtures/usage-limit-allowed.json"
  node -e 'console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: process.argv[1] }] } }))' "$(limit_event $((now + 3600)))"
} > "$T/state-u/logs/U-5.log"
quiet_running U-5 live-1
# U-6: resume granted, but the reset passed over half an hour ago with nothing since: the stall check.
limit_event $((now - 7200)) > "$T/state-u/logs/U-6.log"
quiet_running U-6 live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-121 an unrecognised usage-limit event is named in the pass output" 'echo "$out" | grep -q "^unrecognised usage-limit event: U-4: {\"type\":\"rate_limit_event\""'
check "DS-121 and falls back to the stall check"         '[ "$(field U-4 state)" = "\"parked\"" ] && field U-4 park | grep -q wedged'
check "DS-121 traffic under the limit, or a quoted event, is not a pause" '[ "$(field U-5 state)" = "\"parked\"" ] && field U-5 park | grep -q wedged && ! echo "$out" | grep -q "unrecognised usage-limit event: U-5"'
check "DS-121 a limit long past its reset falls back to the stall check" '[ "$(field U-6 state)" = "\"parked\"" ] && field U-6 park | grep -q wedged'

# A worker always restarts after a limit, so the row that chose between that and a park is gone.
check "DS-344 the retired autopilot-usage-resume row is not in the template or desk-setup" '! grep -q "autopilot-usage-resume" "$SRC/desk-config.md" "$SRC/skills/desk-setup/references/permission-rows.md"'
q set U-4 state=done; q set U-5 state=done; q set U-6 state=done

# The decision log. D-1 finishes with a call it took, said in its text and again in its
# result; D-2 with a line the log cannot hold. Both runs have exited.
unset DESK_GH_REPO
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue-d.json" DESK_AUTOPILOT_STATE="$T/state-d"; mkdir -p "$T/state-d/logs"
q init d
DEC='AUTOPILOT_DECISION: {"question":"Empty state copy?","options":["No items yet","Nothing here"],"chose":"No items yet","category":"wording"}'
{ say "$DEC" "AUTOPILOT_DONE: pr=31 jira=none"
  node -e 'console.log(JSON.stringify({ type: "result", is_error: false, num_turns: 3, total_cost_usd: 0.5, result: process.argv[1] }))' "$DEC"
} > "$T/state-d/logs/D-1.log"
say 'AUTOPILOT_DECISION: {"question":"Which helper?","options":["a"]' "AUTOPILOT_DONE: pr=32 jira=none" > "$T/state-d/logs/D-2.log"
for k in D-1 D-2; do q add "$k"; q set "$k" state=running "branch=fix/$k" "session_id=run-$k"; done
out=$(node "$B/pass.mjs" 2>&1)
dlog="$T/state-d/decisions.jsonl"
entry=$(head -n 1 "$dlog" 2>/dev/null)
efield(){ node -e 'console.log(JSON.stringify(JSON.parse(process.argv[1])[process.argv[2]] ?? null))' "$entry" "$1"; }
pass_out=$out; out=$entry
check "DS-139 AC2 a finished run's call is logged once, with every field" '[ "$(wc -l < "$dlog" | tr -d " ")" = 1 ] && efield at | grep -qE "^\"20[0-9]{2}-" && [ "$(efield repo)" = "\"acme/widgets\"" ] && [ "$(efield ticket)" = "\"D-1\"" ] && [ "$(efield question)" = "\"Empty state copy?\"" ] && [ "$(efield options)" = "[\"No items yet\",\"Nothing here\"]" ] && [ "$(efield chose)" = "\"No items yet\"" ] && [ "$(efield category)" = "\"wording\"" ] && [ "$(efield pr)" = "\"https://github.com/acme/widgets/pull/31\"" ]'
check "DS-139 AC1 the run is recorded done as usual"     '[ "$(field D-1 state)" = "\"done\"" ] && [ "$(field D-1 result.pr)" = 31 ]'
out=$pass_out
check "DS-139 AC7 an unreadable decision waits on the person with the raw line, and logs nothing" 'echo "$out" | awk "/^WAITING ON YOU/,0" | grep -qF "D-2: unreadable decision (not JSON), nothing logged: {\"question\":\"Which helper?\",\"options\":[\"a\"]" && ! grep -q "\"D-2\"" "$dlog"'
q set D-1 state=running
out=$(node "$B/pass.mjs" 2>&1)
check "DS-139 AC8 harvesting the same run again adds nothing" '[ "$(wc -l < "$dlog" | tr -d " ")" = 1 ] && [ "$(field D-1 state)" = "\"done\"" ]'

# N-1 settles one question by checking, then parks on another, naming its inputs. The person
# answers "not now"; the same park again is not asked, and one whose inputs changed is, saying what.
NQ='Rotate the production database password?'
nlog(){ { say 'AUTOPILOT_CHECKED: {"question":"Is the DNS record in?","checked":"dig +short api.acme.dev","showed":"203.0.113.7"}' \
  "AUTOPILOT_PARK: $NQ" "AUTOPILOT_PARK_INPUTS: {\"ticket\":\"N-1\",\"pr-head\":\"$1\"}"; result_event; } > "$T/state-d/logs/N-1.log"; }
nlog a1; q add N-1; q set N-1 state=running branch=fix/N-1 session_id=run-N-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-143 AC2 a question settled by checking is logged with what was checked and what it showed" 'grep -F "\"N-1\"" "$dlog" | grep -F "\"kind\":\"check\"" | grep -qF "\"showed\":\"203.0.113.7\""'
check "DS-143 a park stores the inputs it named" '[ "$(field N-1 state)" = "\"parked\"" ] && [ "$(field N-1 park.inputs)" = "{\"ticket\":\"N-1\",\"pr-head\":\"a1\"}" ]'
check "DS-143 and is asked" 'echo "$out" | grep -q "^NOTIFY: .*N-1"'
out=$(node "$B/answer.mjs" N-1 "not now" 2>&1)
reg="$T/state-d/not-now.jsonl"
check "DS-143 AC5 a not-now answer lands in the register with the question, date and inputs" 'echo "$out" | grep -q "N-1: put off in" && node -e "const e = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\").trim()); process.exit(e.question === process.argv[2] && /^20/.test(e.at) && e.inputs[\"pr-head\"] === \"a1\" && e.ticket === \"N-1\" ? 0 : 1)" "$reg" "$NQ"'
# DS-1110 AC6: a put-off past its deadline (here N-9's, a week after 2026-01-01) is said once by the next pass.
node -e 'import(process.argv[1]).then((m) => m.addPutOff(m.putOffEntry({ question: "Which tier for N-9?", ticket: "N-9", inputs: {}, at: "2026-01-01T09:00:00.000Z" }), process.argv[2]))' "$B/not-now.mjs" "$T/state-d"
node -e 'import(process.argv[1]).then((m) => m.addPutOff(m.putOffEntry({ ticket: "cloud-archive:n9", cause: "cloud-archive", subject: "", question: "cloud-archive:n9 cloud-archive", inputs: {}, at: "2026-01-01T09:00:00.000Z" }), process.argv[2]))' "$B/not-now.mjs" "$T/state-d"
# DS-1110 AC4: a legacy entry, migrated by another reader before the pass, is reported by the next pass, once.
node -e 'import(process.argv[1]).then((m) => { require("fs").appendFileSync(m.notNowPath(process.argv[2]), JSON.stringify({ key: m.questionKey("Old one for N-8?"), question: "Old one for N-8?", ticket: "N-8", at: new Date().toISOString(), inputs: {}, hash: m.inputsHash({}) }) + "\n"); m.readRegister(process.argv[2]); })' "$B/not-now.mjs" "$T/state-d"
# Duplicate lines, as an older release appends them, are merged by the pass's own read, which says how many.
node -e 'import(process.argv[1]).then((m) => { const l = JSON.stringify(m.putOffEntry({ question: "Twice for N-88?", ticket: "N-88", inputs: {} })) + "\n"; require("fs").appendFileSync(m.notNowPath(process.argv[2]), l + l + l); })' "$B/not-now.mjs" "$T/state-d"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1802 AC2 the pass reports how many duplicate lines were merged, leaving one" 'echo "$out" | grep -qF "not-now register: 2 duplicate lines merged" && [ "$(grep -c "Twice for N-88" "$reg")" = 1 ]'
check "DS-1110 AC4 a migration another reader wrote is reported by the next pass" 'echo "$out" | grep -qF "not-now register: 1 entry keyed by question alone moved to keys by ticket, cause and subject"'
check "DS-1110 an archive item past its deadline is not said to resurface, its sessions being kept off by their own marks" '! echo "$out" | grep -qF "cloud-archive:n9"'
check "DS-143 AC6 a parked question put off is no longer waiting on the person" '! echo "$out" | grep -q "^NOTIFY: .*N-1"'
check "DS-1110 AC6 a put-off past its deadline is said once under WAITING ON YOU" 'echo "$out" | awk "/^WAITING ON YOU/,0" | grep -qE "N-9: Which tier for N-9\? — It was put off on 2026-01-01 until 2026-01-08, which has passed\. It is [0-9]+ days old and holds 0 tickets\. It is no longer put off\." && grep -q "\"resurfaced_at\"" "$reg"'
nlog a1; q set N-1 state=running
out=$(node "$B/pass.mjs" 2>&1)
check "DS-143 AC6 the same question with unchanged inputs is not asked again" '[ "$(field N-1 state)" = "\"parked\"" ] && ! echo "$out" | grep -q "^NOTIFY: .*N-1" && echo "$out" | grep -q "^  N-1: $NQ (put off on 20"'
check "DS-1110 AC6 the next pass does not say it again" '! echo "$out" | grep -qF "N-9: Which tier for N-9?"'
check "DS-1110 AC4 nor report the migration again" '! echo "$out" | grep -qF "keyed by question alone moved"'
# DS-1110: a dry-run pass may read the register but never writes it, the wait graph's read of every batch's
# register included. Real legacy lines (tests/fixtures/not-now-legacy-real.jsonl, scrubbed) are appended
# unmigrated; the dry pass must leave the register, its legacy copy and the state folder's listing as they were.
cp "$reg" "$reg.before-dry"
cat "$SRC/tests/fixtures/not-now-legacy-real.jsonl" >> "$reg"
cp "$reg" "$reg.dry-expect"
legacy="$T/state-d/not-now.legacy.json"; legacy_was=$(cat "$legacy" 2>/dev/null || echo none)
ls_was=$(ls -a "$T/state-d")
out=$(AUTOPILOT_DRY_RUN=1 node "$B/pass.mjs" 2>&1)
check "DS-1110 a dry-run pass says what it would migrate" 'echo "$out" | grep -qF "not-now register (dry run): would move"'
check "DS-1110 a dry-run pass leaves a legacy register byte for byte as it was, its legacy copy and the folder too" 'cmp -s "$reg" "$reg.dry-expect" && [ "$(cat "$legacy" 2>/dev/null || echo none)" = "$legacy_was" ] && [ "$(ls -a "$T/state-d")" = "$ls_was" ]'
mv "$reg.before-dry" "$reg"; rm -f "$reg.dry-expect"
cp "$reg" "$reg.ok"; printf '{"key": "torn\n' >> "$reg"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-143 AC8 an unreadable register is reported, and the put-off question asked as usual" 'echo "$out" | awk "/^WAITING ON YOU/,0" | grep -q "not-now register: unreadable" && echo "$out" | grep -q "^NOTIFY: .*N-1"'
mv "$reg.ok" "$reg"
nlog a2; q set N-1 state=running
out=$(node "$B/pass.mjs" 2>&1)
check "DS-143 AC7 with changed inputs it is asked, saying what changed" 'echo "$out" | grep -q "^NOTIFY: .*N-1" && echo "$out" | awk "/^PARKED/,0" | grep -qF "N-1: $NQ — Changed since it was put off on" && echo "$out" | grep -qF "pr-head a1 → a2."'
q set N-1 state=done
# N-2's question turns on a config row. Put off, it comes back on the first pass after the row changes.
N2Q='Is the release branch still main?'
{ say "AUTOPILOT_PARK: $N2Q" 'AUTOPILOT_PARK_INPUTS: {"config:default-branch":"main"}'; result_event; } > "$T/state-d/logs/N-2.log"
q add N-2; q set N-2 state=running branch=fix/N-2 session_id=run-N-2
out=$(node "$B/pass.mjs" 2>&1); node "$B/answer.mjs" N-2 "not now" >/dev/null 2>&1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-143 AC6 a put-off park whose config row is unchanged stays put off" '! echo "$out" | grep -q "^NOTIFY: .*N-2"'
sed 's/| Default branch | `main` |/| Default branch | `develop` |/' "$T/config.md" > "$T/config-n2.md"
out=$(DESK_CONFIG="$T/config-n2.md" node "$B/pass.mjs" 2>&1)
check "DS-143 AC7 a changed config row asks the put-off question again, saying what changed" 'echo "$out" | grep -q "^NOTIFY: .*N-2" && echo "$out" | awk "/^PARKED/,0" | grep -qF "N-2: $N2Q — Changed since it was put off on" && echo "$out" | grep -qF "config:default-branch main → develop."'
out=$(node "$B/answer.mjs" N-2 "develop is right" 2>&1)
check "DS-143 a real answer to a put-off question ends the deferral" 'echo "$out" | grep -q "N-2: answered, so its question is no longer put off" && tail -n 1 "$reg" | grep -q "\"cleared\""'
q set N-2 state=done
# N-5 and N-6 are put off on a question with a pr-head input, then both branches move. N-5 is asked
# again with the new head; N-6 is requeued while the pass reads its head from origin, and stays so.
# N-7 is requeued after its set, while the pass reads N-8's head: the write takes the set back.
RG=$(command -v git); mkdir -p "$T/lsr"
cat > "$T/stub/git" <<EOF
#!/bin/sh
if [ "\$1" = ls-remote ] && [ -f "$T/lsr/\${3##*/}" ]; then
  [ -f "$T/lsr/\${3##*/}.then" ] && sh "$T/lsr/\${3##*/}.then"
  printf '%s\t%s\n' "\$(cat "$T/lsr/\${3##*/}")" "\$3"; exit 0
fi
exec "$RG" "\$@"
EOF
chmod +x "$T/stub/git"
HQ='Ship it behind the flag?'
for k in N-5 N-6 N-7 N-8; do
  { say "AUTOPILOT_PARK: $HQ" 'AUTOPILOT_PARK_INPUTS: {"pr-head":"h1"}'; result_event; } > "$T/state-d/logs/$k.log"
  q add "$k"; q set "$k" state=running lane=A "branch=fix/$k" "session_id=run-$k"
done
node "$B/pass.mjs" >/dev/null 2>&1
for k in N-5 N-6 N-7 N-8; do node "$B/answer.mjs" "$k" "not now" >/dev/null 2>&1; echo h2 > "$T/lsr/$k"; done
printf '"%s" "%s" requeue N-6 >/dev/null 2>&1\n' "$NODE" "$B/queue.mjs" > "$T/lsr/N-6.then"
printf '"%s" "%s" requeue N-7 >/dev/null 2>&1\n' "$NODE" "$B/queue.mjs" > "$T/lsr/N-8.then"
out=$(node "$B/pass.mjs" 2>&1)
rm -rf "$T/lsr" "$T/stub/git"
check "DS-801 AC2 a put-off park whose branch moved gets the new head, and is listed under PARKED" '[ "$(field N-5 park.inputs)" = "{\"pr-head\":\"h2\"}" ] && echo "$out" | awk "/^PARKED/,0" | grep -qF "N-5: $HQ — Changed since it was put off on"'
check "DS-801 AC1 a requeue landing while the pass reads the head stands, and is not listed under PARKED" '[ "$(field N-6 state)" = "\"triaged\"" ] && [ "$(field N-6 park)" = null ] && ! echo "$out" | grep -qF "N-6: $HQ — Changed since"'
check "DS-801 AC1 a requeue landing after the set and before the write stands, and is not listed under PARKED" '[ "$(field N-7 state)" = "\"triaged\"" ] && [ "$(field N-7 park)" = null ] && ! echo "$out" | grep -qF "N-7: $HQ — Changed since" && echo "$out" | awk "/^PARKED/,0" | grep -qF "N-8: $HQ — Changed since it was put off on"'
for k in N-5 N-6 N-7 N-8; do q set "$k" state=done; done
# N-3 names its inputs with a list; N-4's inputs hold an object, which cannot be read.
{ say 'AUTOPILOT_PARK: Resolve the conflict in the lockfile?' 'AUTOPILOT_PARK_INPUTS: {"conflict_files":["a.ts","b.ts"]}'; result_event; } > "$T/state-d/logs/N-3.log"
{ say 'AUTOPILOT_PARK: Which steps are left?' 'AUTOPILOT_PARK_INPUTS: {"steps":{"pr":true}}'; result_event; } > "$T/state-d/logs/N-4.log"
for k in N-3 N-4; do q add "$k"; q set "$k" state=running "branch=fix/$k" "session_id=run-$k"; done
out=$(node "$B/pass.mjs" 2>&1)
waiting_only(){ echo "$out" | awk '/^WAITING ON YOU/{f=1;next} /^[^ ]/{f=0} f'; }
check "DS-337 AC1 park inputs holding a list are stored, joined" '[ "$(field N-3 state)" = "\"parked\"" ] && [ "$(field N-3 park.inputs)" = "{\"conflict_files\":\"a.ts, b.ts\"}" ] && ! echo "$out" | grep -q "N-3: unreadable park inputs"'
check "DS-337 AC2 unreadable park inputs are logged, not waiting on the person" '[ "$(field N-4 state)" = "\"parked\"" ] && echo "$out" | awk "/^park inputs:/,0" | grep -qF "N-4: unreadable park inputs (inputs must be plain values or lists of them, not steps), read as none" && ! waiting_only | grep -q "unreadable park inputs"'
q set N-3 state=done; q set N-4 state=done

# The check-in digest. C-1 parks on a broken live service, C-2 on an ordinary question; a last digest
# dated in the future keeps the check-in itself out of the way until it is removed.
export DESK_QUEUE="$T/queue-c.json" DESK_AUTOPILOT_STATE="$T/state-c" DESK_DIGEST_DIR="$T/digest"; mkdir -p "$T/state-c/logs"
digest_sent "$T/digest"
q init c
for k in C-1 C-2 C-3; do q add "$k"; done
q park C-1 "PRODUCTION BROKEN: checkout returns 500 on every order"; q park C-2 "which empty-state copy?"; q set C-3 state=done
out=$(node "$B/pass.mjs" --json 2>&1)
pushes(){ echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).push.map(p=>p.key).join(" ")))'; }
check "DS-140 AC9 a production-broken park is pushed at once, alone" 'pushes | grep -qxE "urgent:[^ ]+:C-1"'
check "DS-140 AC10 an ordinary park is not pushed between check-ins" '! pushes | grep -q C-2'
# DS-1110: with a production-broken park pushed, the pass checks whether a session holds it (pushClaim).
# A dry run must make that check on a read-only register: real legacy lines (scrubbed) left byte for byte,
# no legacy copy written, the state folder's listing unchanged.
regc="$T/state-c/not-now.jsonl"
cp "$SRC/tests/fixtures/not-now-legacy-real.jsonl" "$regc"
lsc_was=$(ls -a "$T/state-c")
out=$(AUTOPILOT_DRY_RUN=1 node "$B/pass.mjs" --json 2>&1)
check "DS-1110 a dry run still pushes the production-broken park" 'pushes | grep -qxE "urgent:[^ ]+:C-1"'
check "DS-1110 a dry run checking a pushed park's claim writes no migration into the register" 'cmp -s "$regc" "$SRC/tests/fixtures/not-now-legacy-real.jsonl" && [ ! -e "$T/state-c/not-now.legacy.json" ] && [ "$(ls -a "$T/state-c")" = "$lsc_was" ]'
rm -f "$regc"
printf '%s\n' '{"id":"o1","override_of":"d1","at":"2026-10-22T09:00:00.000Z","repo":"acme/widgets","ticket":"C-3","question":"Badge colour?","was":"brand","chose":"neutral","by":"Ben"}' > "$T/state-c/decisions.jsonl"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-140 AC8 the next pass lists an overridden decision under WAITING ON YOU" 'echo "$out" | awk "/^WAITING ON YOU/,0" | grep -qF "C-3: decision overridden — \"Badge colour?\" is now \"neutral\" (was \"brand\"), by Ben at 2026-10-22T09:00:00.000Z"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-140 AC8 and only once" '! echo "$out" | grep -q "decision overridden"'
# §4 rows no review of the command can read clean. Each config is the fixture's plus its two rows.
review_rows(){ { cat "$T/config.md"; printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Local review command | `%s` |\n| Clean review verdict | `%s` |\n' "$1" "$2"; } > "$T/config-rows.md"; out=$(DESK_CONFIG="$T/config-rows.md" node "$B/pass.mjs" 2>&1); }
review_rows /code-review 'p0=0 p1=0 gaps=0'
check "DS-439 AC5 a pass logs that the review rows contradict each other, naming both" 'echo "$out" | grep -F "review rows: config §4 Local review command (\`/code-review\`) and §4 Clean review verdict (\`p0=0 p1=0 gaps=0\`) contradict each other" | grep -qF "/desk-setup"'
review_rows /code-review 'p0=0 p1=0 gaps=0'
check "DS-439 AC5 and only once" '! echo "$out" | grep -q "review rows:"'
review_rows /other-review 'p0=0 p1=0 gaps=0'
check "DS-439 AC5 a different pair of rows is logged afresh" 'echo "$out" | grep -qF "(\`/other-review\`)"'
rm -f "$T/state-c/review-rows-reported.txt"
review_rows /desk-review 'p0=0 p1=0 gaps=0'
check "DS-439 negative control: /desk-review beside the counts logs nothing" '! echo "$out" | grep -q "review rows:"'
review_rows /code-review 'no findings'
check "DS-439 negative control: /code-review beside a plain-text verdict logs nothing" '! echo "$out" | grep -q "review rows:"'
review_rows none 'p0=0 p1=0 gaps=0'
check "DS-439 AC6 §4 Local review command none logs nothing" '! echo "$out" | grep -q "review rows:"'
rm "$T/digest/last.json"
out=$(node "$B/pass.mjs" --json 2>&1)
check "DS-140 AC1 a pass past a slot builds the digest and pushes it" 'pushes | grep -q "^digest:20" && ls "$T/digest"/*.md >/dev/null 2>&1'
first=$(pushes); pages=$(ls "$T/digest"/*.md | wc -l)
out=$(node "$B/pass.mjs" --json 2>&1)
check "DS-140 AC4 the next pass builds no second page, and carries the same key for a failed notification to retry" '[ "$(ls "$T/digest"/*.md | wc -l)" = "$pages" ] && [ "$(pushes | grep -o "digest:[^ ]*")" = "$(echo "$first" | grep -o "digest:[^ ]*")" ]'
# The digest checks are done: out of the way again, so a later pass that crosses a check-in time builds
# no page (tests/compare_pass.sh's two trees would cross it at different runs).
digest_sent "$T/digest"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Check-in times | `08:00, 17:00` | `8am and 5pm` |\n'; } > "$T/config-c.md"
q add C-4; q set C-4 state=triaged lane=A branch=fix/C-4
out=$(DESK_CONFIG="$T/config-c.md" node "$B/pass.mjs" 2>&1)
check "DS-140 AC3 a malformed Check-in times row holds spawns under STALLED, naming the row" 'echo "$out" | awk "/^STALLED/,0" | grep -qF "config §3b \"Check-in times\" is \"8am and 5pm\"" && ! echo "$out" | grep -q "spawned: C-4"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-140 AC3 and the same ticket spawns once the row reads" 'echo "$out" | grep -q "spawned: C-4"'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
