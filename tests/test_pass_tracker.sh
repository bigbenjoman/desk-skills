#!/usr/bin/env bash
# suite: pass: tracker (preflight cost, the test lock, PR status and merges, close-outs, outside holds)
# layer: L3
# budget: 311 DS-1425 (est. 559 CPU s p90 × 70 of 151 pass.mjs runs)
# pass.mjs with Jira as the tracker, part 1: each spawn's preflight cost, a worker quiet under the test
# lock, a done ticket's PR status and merge, a ticket closed out from a session, and blockers outside the
# batch up to links closed as Won't Do; test_pass_tracker_merge.sh runs the rest. Runs the real pass.mjs,
# queue.mjs, harvest.mjs, batch-state.mjs, briefing.mjs and ticket-facts.mjs with stub claude, gh,
# desk-jira, setup-worktree and spawn-worker (pass_setup.sh, pass_tracker_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
# shellcheck source=pass_tracker_setup.sh
. "$S/pass_tracker_setup.sh"
pick_up

# ---- DS-158: each spawn's preflight cost is logged and shown; a log that grows only when a message ends
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue-p.json" DESK_AUTOPILOT_STATE="$T/state-p"
mkdir -p "$T/state-p/logs"
cat > "$T/desk/bin/spawn-worker.sh" <<'EOF'
if [ "$3" = preflight ] && [ "$1" = P-2 ]; then printf '[preflight] %s\n[preflight] cost=0.05 turns=2\n  W_IN   BLOCKED  FAIL (wanted OK)\n' "$1"; exit 1; fi
if [ "$3" = preflight ]; then printf '[preflight] %s\n[preflight] cost=0.4321 turns=9\n[preflight] pass\n' "$1"; exit 0; fi
echo "[spawn] ticket=$1"
EOF
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}]'" > "$T/stub/claude"
q init p
q add P-1; q set P-1 state=triaged lane=A branch=fix/P-1
q add P-2; q set P-2 state=triaged lane=A branch=fix/P-2
out=$(node "$B/pass.mjs" 2>&1)
check "DS-158 AC1 the spawn line shows the preflight's cost and turns" 'echo "$out" | grep -q "^spawned: P-1 port=.*; preflight \$0.43, 9 turn(s)"'
check "DS-158 AC1 and the ticket's log holds them" 'grep -q "\"type\":\"desk_preflight\",\"total_cost_usd\":0.4321,\"num_turns\":9" "$T/state-p/logs/P-1.log"'
check "DS-158 a failed preflight's cost is in the failure and the ticket's log too" '[ "$(field P-2 state)" = "\"failed\"" ] && echo "$out" | grep -q "preflight \$0.05, 2 turn(s)" && grep -q "\"type\":\"desk_preflight\",\"total_cost_usd\":0.05,\"num_turns\":2" "$T/state-p/logs/P-2.log"'
# A skipped preflight spends nothing, so a fresh ticket with no log yet spawns with none.
preflight_worker
q add P-4; q set P-4 state=triaged lane=A branch=fix/P-4
out=$(node "$B/pass.mjs" 2>&1)
check "DS-451 AC1 the spawn line says the preflight was skipped on a matching fingerprint" 'echo "$out" | grep -q "^spawned: P-4 port=.*; preflight skipped on a matching fingerprint"'
check "DS-451 AC1 and no preflight line reaches the log, so nothing reads as an unknown cost" '[ "$(field P-4 state)" = "\"running\"" ] && [ "$(field P-4 log_bytes)" = 0 ] && ! grep -qs desk_preflight "$T/state-p/logs/P-4.log"'
q set P-4 state=done
# P-1's worker is in long model turns: with no partial messages its log grows only when a message
# ends, here once every five passes. Today's threshold, six quiet passes, still applies.
q set P-1 session_id=live-1 idle_passes=0 "log_bytes=$(wc -c < "$T/state-p/logs/P-1.log" | tr -d ' ')"
for _ in 1 2; do
  for _ in 1 2 3 4 5; do out=$(node "$B/pass.mjs" 2>&1); done
  say "AUTOPILOT_STAGE: 3/9 implement" >> "$T/state-p/logs/P-1.log"
done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-158 AC5 a log that grows once a message, five passes apart, is never parked as wedged" '[ "$(field P-1 state)" = "\"running\"" ] && [ "$(field P-1 idle_passes)" = 0 ]'
for _ in 1 2 3 4 5; do out=$(node "$B/pass.mjs" 2>&1); done
check "DS-158 AC5 five quiet passes are not yet a stall" '[ "$(field P-1 state)" = "\"running\"" ] && [ "$(field P-1 idle_passes)" = 5 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-158 AC5 the sixth parks it as wedged, as before" '[ "$(field P-1 state)" = "\"parked\"" ] && field P-1 park | grep -q wedged'

# ---- DS-109: a worker quiet only because its suite runs under the test lock, or waits for it, is not wedged
export DESK_QUEUE="$T/queue-w.json" DESK_AUTOPILOT_STATE="$T/state-w" DESK_LOCK_DIR="$T/locks"
mkdir -p "$T/state-w/logs" "$T/locks/desk-test.lock.d" "$T/locks/desk-test.lock.2.d" "$T/elsewhere"
# W-1 holds a mkdir slot (wrapper and suite); W-2's wrapper waits, polling with sleep; W-3's worktree
# runs only a dev server and its worker, whose prompt quotes the lock commands, while another
# session's suite holds slot 2; W-4's suite holds a flock slot.
cat > "$T/ps.out" <<'EOF'
 4101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh
 4102  4101 bash tests/run.sh
 4201     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck
 4202  4201 sleep 2
 4301     1 node server.js
 4302     1 claude -p Your ticket is W-3. Run ~/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh, and flock /tmp/desk-test.lock is refused
 4401     1 bash tests/run.sh
 4501     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test -- bash tests/run.sh
EOF
echo "4101 4102" > "$T/locks/desk-test.lock.d/pid"; echo "4501" > "$T/locks/desk-test.lock.2.d/pid"; echo 4401 > "$T/locks/desk-test.lock.3.pid"
for p in 4101:W-1 4102:W-1 4201:W-2 4202:W-2 4301:W-3 4302:W-3 4401:W-4; do mkdir -p "$T/wt/${p#*:}"; printf 'p%s\ncbash\nn%s\n' "${p%%:*}" "$T/wt/${p#*:}"; done > "$T/lsof.out"
printf 'p4501\ncbash\nn%s\n' "$T/elsewhere" >> "$T/lsof.out"
q init w
for k in W-1 W-2 W-3 W-4; do
  q add "$k"; say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-w/logs/$k.log"
  q set "$k" state=running lane=A "branch=feat/$k" session_id=live-1 "worktree=$T/wt/$k" idle_passes=5 "log_bytes=$(wc -c < "$T/state-w/logs/$k.log" | tr -d ' ')"
done
q set W-4 "suite_wait_since=$(( ($(date +%s) - 31 * 60) * 1000 ))"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-109 AC1 a quiet worker running its own suite is not stopped, and is quiet running its suite" '[ "$(field W-1 state)" = "\"running\"" ] && echo "$out" | grep -q "W-1: quiet for 6 passes, running its suite" && field W-1 suite_wait_since | grep -qE "^[0-9]+$"'
check "DS-109 AC2 a quiet worker waiting on the test lock is not stopped, and says so" '[ "$(field W-2 state)" = "\"running\"" ] && echo "$out" | grep -q "W-2: quiet for 6 passes, waiting on the test lock"'
check "DS-109 AC3 a quiet worker with no suite and no wait of its own is stopped as wedged" '[ "$(field W-3 state)" = "\"parked\"" ] && field W-3 park | grep -q "wedged — no output for 6 passes, worker stopped"'
check "DS-109 AC4 one exempted past the ceiling is stopped as wedged, naming the ceiling" '[ "$(field W-4 state)" = "\"parked\"" ] && field W-4 park | grep -q "wedged — no output for 6 passes, running its suite for over the 30-minute ceiling"'
# With ps unreadable, a quiet worker is held as one running its suite would be, and the pass says why.
q add W-5; say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-w/logs/W-5.log"; mkdir -p "$T/wt/W-5"
q set W-5 state=running lane=A branch=feat/W-5 session_id=live-1 "worktree=$T/wt/W-5" idle_passes=5 "log_bytes=$(wc -c < "$T/state-w/logs/W-5.log" | tr -d ' ')"
touch "$T/ps.fail"
out=$(node "$B/pass.mjs" 2>&1)
check "a quiet worker is not stopped while ps cannot be read, and the pass says ps could not be read" '[ "$(field W-5 state)" = "\"running\"" ] && echo "$out" | grep -q "W-5: quiet for 6 passes, ps could not be read, so whether it is running its suite is unknown"'
rm -f "$T/ps.fail" "$T/ps.out" "$T/lsof.out"; export DESK_LOCK_DIR="$T/lockdir"

# ---- DS-194: each done ticket's PR state and checks are recorded as pr_status, until it merges or closes
export DESK_QUEUE="$T/queue-g.json" DESK_AUTOPILOT_STATE="$T/state-g"
mkdir -p "$T/state-g/logs"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 300 "*) echo '{"state":"OPEN","url":"https://github.com/acme/widgets/pull/300","statusCheckRollup":[{"__typename":"CheckRun","name":"tests (ubuntu-latest)","workflowName":"ci","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-10-23T10:00:00Z","completedAt":"2026-10-23T10:07:35Z","detailsUrl":"https://github.com/acme/widgets/actions/runs/1/job/2"},{"__typename":"CheckRun","name":"tests (macos-latest)","workflowName":"ci","status":"QUEUED","conclusion":"","startedAt":"2026-10-23T10:00:00Z","completedAt":"0001-01-01T00:00:00Z","detailsUrl":"https://github.com/acme/widgets/actions/runs/1/job/3"}]}' ;;
  "pr view 301 "*) echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/301","statusCheckRollup":[]}' ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
q init g
q add G-1; q set G-1 state=done result.pr=300
q add G-2; q set G-2 state=done result.pr=301
q add G-3; q set G-3 state=done
: > "$T/gh-calls"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-194 AC1 an open PR's state, and each check's name, status, conclusion, start and runner, are recorded with the read time" \
  '[ "$(field G-1 pr_status | jq -c "[.pr, .state, .url, [.checks[] | [.name, .status, .conclusion, .started, .runner]], (.at | test(\"^[0-9]{4}-\"))]")" = "[300,\"OPEN\",\"https://github.com/acme/widgets/pull/300\",[[\"tests (ubuntu-latest)\",\"completed\",\"success\",\"2026-10-23T10:00:00Z\",true],[\"tests (macos-latest)\",\"queued\",null,\"2026-10-23T10:00:00Z\",false]],true]" ]'
check "DS-194 AC2 a merged PR is recorded merged" '[ "$(field G-2 pr_status.state)" = "\"MERGED\"" ]'
check "DS-194 one gh call per done ticket with a PR, none for one without" '[ "$(grep -c "^pr view" "$T/gh-calls")" = 2 ] && [ "$(field G-3 pr_status)" = null ]'
# The open-PR list is kept for LIST_MS (pass/pr-lists.mjs): this pass comes after it, so reads it again.
find "$T" -type d -name pr-lists -prune -exec rm -rf {} +
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-194 AC2 the next pass reads the open PR again and makes no call for the merged one" '[ "$(grep "^pr view" "$T/gh-calls" | cut -d" " -f1-3)" = "pr view 300" ]'
# G-3, done with no PR recorded, has the open-PR list read for one of its own (DS-1515), and nothing else is called.
check "DS-1515 the only other call is the one open-PR list" '[ "$(grep -v "^pr view" "$T/gh-calls" | cut -d" " -f1-2 | tr "\n" ,)" = "pr list," ]'

# ---- A failed check keeps the error its job gave, read once per job, and the PR who approved its head
export DESK_QUEUE="$T/queue-ga.json" DESK_AUTOPILOT_STATE="$T/state-ga"
mkdir -p "$T/state-ga/logs"
FIX="$S/fixtures/review-gate-annotations.json"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 310 "*) echo '{"state":"OPEN","headRefOid":"abc","reviews":[{"state":"APPROVED","author":{"login":"old"},"commit":{"oid":"zzz"}},{"state":"APPROVED","author":{"login":"mousedown"},"commit":{"oid":"abc"}},{"state":"COMMENTED","author":{"login":"me"},"commit":{"oid":"abc"}}],"statusCheckRollup":[{"__typename":"CheckRun","name":"Review gate","workflowName":"gate","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-10-23T10:00:00Z","detailsUrl":"https://github.com/acme/widgets/actions/runs/7/job/70"},{"__typename":"CheckRun","name":"tests","workflowName":"ci","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-10-23T10:00:00Z","detailsUrl":"https://github.com/acme/widgets/actions/runs/8/job/80"},{"__typename":"CheckRun","name":"Lint","workflowName":"ci","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-10-23T10:00:00Z","detailsUrl":"https://github.com/acme/widgets/actions/runs/8/job/81"}]}' ;;
  "api repos/"*"/check-runs/70/annotations?per_page=100") jq -c '.protected' "$FIX" ;;
  "api repos/"*"/check-runs/81/annotations?per_page=100") if [ -f "$T/annotations-ok" ]; then echo '[]'; else exit 1; fi ;;
  "run view 8 "*"--job 81 --log-failed") printf 'Lint\tRun\t2026-10-23T10:00:00.000Z ReferenceError: React is not defined\n' ;;
  "run view 7 "*"--job 70 --log-failed") printf 'Review gate\tRun\t2026-10-23T10:00:00.000Z ##[group]Run bash scripts/gate.sh\nReview gate\tRun\t2026-10-23T10:00:00.000Z ##[endgroup]\nReview gate\tRun\t2026-10-23T10:00:01.000Z ##[error]Error: approval required for .github/workflows/ci.yml\n' ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
q init ga
q add GA-1; q set GA-1 state=done result.pr=310
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-499 AC1 a failed check keeps its gate's error line, not GitHub's exit code line" 'field GA-1 pr_status | jq -r ".checks[] | select(.name == \"Review gate\") | .error" | grep -q "^Approval required — 2 protected file(s): "'
check "#831 the error lines keep each failure annotation's path and title beside them, exit-code lines aside" '[ "$(field GA-1 pr_status | jq -c "[.checks[] | select(.name == \"Review gate\") | .error_notes[] | [.path, .title, (.message | startswith(\"Approval required\"))]]")" = "[[\".github\",\"\",true]]" ]'
check "DS-499 a passing check is not read, and one whose annotations could not be read keeps no error" '[ "$(field GA-1 pr_status | jq -c "[.checks[] | select(.name != \"Review gate\") | has(\"error\")]")" = "[false,false]" ] && ! grep -q "check-runs/80" "$T/gh-calls"'
check "DS-499 AC2 who approved the head is recorded, and an approval of an older commit is not" '[ "$(field GA-1 pr_status.approvals | jq -c .)" = "[\"mousedown\"]" ]'
touch "$T/annotations-ok"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-499 the next pass keeps a job's error without reading it again, and reads one it could not" '! grep -q "check-runs/70" "$T/gh-calls" && grep -q "check-runs/81" "$T/gh-calls" && field GA-1 pr_status | jq -r ".checks[] | select(.name == \"Review gate\") | .error" | grep -q "^Approval required"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-499 a job with no error line is not read again" '! grep -q "check-runs/" "$T/gh-calls"'
check "DS-494 AC1 a job with no annotated error keeps what its failed log names" 'field GA-1 pr_status | jq -r ".checks[] | select(.name == \"Lint\") | .log_errors[0]" | grep -q "^ReferenceError: React is not defined$"'
check "DS-494 and its log is not read again" '! grep -q "log-failed" "$T/gh-calls"'
check "#1640 a failed job with annotated errors keeps every path its log names too, less the echoed step script" '[ "$(field GA-1 pr_status | jq -c ".checks[] | select(.name == \"Review gate\") | [.log_paths, .log_fail_paths, has(\"log_errors\")]")" = "[[\".github/workflows/ci.yml\"],[\".github/workflows/ci.yml\"],true]" ]'

# ---- DS-175: a merge is recorded however the PR was merged, and a missing eta history is built once
ago(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 3600e3).toISOString())' "$1"; }
SPAWNED=$(ago 5); MERGED=$(ago 2)
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 400 "*) echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/400","mergedAt":"$MERGED","statusCheckRollup":[]}' ;;
  "pr view 402 "*) echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/402","mergedAt":"$MERGED","headRefName":"feat/co-4-renamed","statusCheckRollup":[]}' ;;
  "pr view 501 "*) if [ -f "$T/n-merged" ]; then echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/501","mergedAt":"$MERGED","statusCheckRollup":[]}'
                   else echo '{"state":"OPEN","url":"https://github.com/acme/widgets/pull/501","mergedAt":"0001-01-01T00:00:00Z","statusCheckRollup":[]}'; fi ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
lines(){ wc -l < "$DESK_AUTOPILOT_STATE/eta-history.jsonl" | tr -d ' '; }
keyed(){ grep -c "\"key\":\"$1\"" "$DESK_AUTOPILOT_STATE/eta-history.jsonl"; }

# AC1: a done ticket whose PR was merged by hand, in a repo that already has a history.
export DESK_QUEUE="$T/queue-m.json" DESK_AUTOPILOT_STATE="$T/state-m"
mkdir -p "$T/state-m/logs"
printf '%s\n' '{"key":"OLD-1","size":"S","spawned_at":"2026-10-01T00:00:00Z","merged_at":"2026-10-01T03:00:00Z","hours":3}' > "$T/state-m/eta-history.jsonl"
q init m
q add M-1; q set M-1 state=done result.pr=400 "spawned_at=$SPAWNED"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC1 a hand-merged PR gives the ticket GitHub's merge time" "[ \"\$(field M-1 merged_at)\" = '\"$MERGED\"' ]"
check "DS-175 AC1 and the history gains exactly one line for it" '[ "$(lines)" = 2 ] && [ "$(keyed M-1)" = 1 ] && echo "$out" | grep -q "merge recorded: M-1 (PR #400)"'
check "#1396 AC1 a hand-merged PR with no merge log is recorded as the merge's PR, at its merge time" \
  "[ \"\$(field M-1 merge.pr)\" = 400 ] && [ \"\$(field M-1 merge.at)\" = '\"$MERGED\"' ] && ! echo \"\$out\" | grep -q 'PR missing'"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC1 the next pass records nothing again and reads no PR" '[ "$(lines)" = 2 ] && [ ! -s "$T/gh-calls" ] && ! echo "$out" | grep -q "merge recorded"'
# The gap line is printed once per merge, and M-1 is archived by now, so its output alone proves
# nothing: the merge the next pass reads must still name its PR (the line reads merge.pr == null).
check "#1396 AC2 and reports no merge recorded with the PR missing, its merge still naming the PR" \
  '! echo "$out" | grep -q "recorded with the PR missing" && [ "$(field M-1 merge.pr)" = 400 ]'
q set M-1 merged_at=null; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC1 a merged PR status kept from before is recorded from it, with no gh call and no second line" \
  "[ \"\$(field M-1 merged_at)\" = '\"$MERGED\"' ] && [ ! -s \"\$T/gh-calls\" ] && [ \"\$(keyed M-1)\" = 1 ]"

# AC2: a repo with no history file: the pass builds it once, and later passes only append.
export DESK_QUEUE="$T/queue-n.json" DESK_AUTOPILOT_STATE="$T/state-n"
mkdir -p "$T/state-n/logs"
q init n
q add N-1; q set N-1 state=done result.pr=500 "spawned_at=$SPAWNED" "merged_at=$MERGED" \
  "pr_status={\"pr\":500,\"state\":\"MERGED\",\"merged_at\":\"$MERGED\",\"checks\":[]}"
q add N-2; q set N-2 state=done result.pr=501 "spawned_at=$SPAWNED"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC2 a missing history is built from the queue, the same as desk-q-eta.mjs build" \
  '[ "$(lines)" = 1 ] && [ "$(keyed N-1)" = 1 ] && echo "$out" | grep -q "eta history built: eta history: 1 line(s) added"'
touch "$T/n-merged"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC2 the next pass only appends the new merge: no rebuild and no merged-PR listing" \
  '[ "$(lines)" = 2 ] && [ "$(keyed N-1)" = 1 ] && [ "$(keyed N-2)" = 1 ] && ! echo "$out" | grep -q "eta history built" && ! grep -q "^pr list" "$T/gh-calls"'
export DESK_QUEUE="$T/queue-e.json" DESK_AUTOPILOT_STATE="$T/state-e"
mkdir -p "$T/state-e/logs"; q init e
out=$(node "$B/pass.mjs" 2>&1)
check "DS-175 AC2 a build with nothing to add still leaves the file, so it is built once" '[ -f "$T/state-e/eta-history.jsonl" ] && [ "$(lines)" = 0 ]'

# ---- DS-180: a ticket closed out from an interactive session is recorded done by the next pass
export DESK_QUEUE="$T/queue-co.json" DESK_AUTOPILOT_STATE="$T/state-co"
mkdir -p "$T/state-co/logs"; q init co
q add CO-1; q park CO-1 "which copy?"
q add CO-2; q park CO-2 "which tier?"
q add CO-3; q park CO-3 "which plan?"; node "$B/closeout.mjs" CO-3 >/dev/null; q set CO-3 added_at=2099-01-01T00:00:00.000Z
q add CO-4; q set CO-4 branch=feat/co-4; q park CO-4 "which flow?"; node "$B/closeout.mjs" CO-4 --pr 402 >/dev/null
out=$(node "$B/closeout.mjs" CO-1 --pr 400 2>&1)
check "DS-180 AC8 closing out a parked ticket leaves a note for the batch and says so" '[ -f "$T/state-co/closed-out/CO-1.json" ] && echo "$out" | grep -q "^CO-1 is parked in batch co: noted for its orchestrator"'
out=$(node "$B/closeout.mjs" NOPE-1 --how "done" 2>&1)
check "DS-180 AC10 closing out a ticket in no batch writes nothing and says nothing" '[ -z "$out" ] && [ ! -f "$T/state-co/closed-out/NOPE-1.json" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-180 AC9 the next pass records it done with its PR, and clears the note" \
  '[ "$(field CO-1 state)" = "\"done\"" ] && [ "$(field CO-1 result.pr)" = 400 ] && [ "$(field CO-1 park)" = null ] && [ ! -f "$T/state-co/closed-out/CO-1.json" ] && echo "$out" | grep -q "CO-1: closed out from an interactive session (merged, PR #400)"'
check "#1396 a merge closed out with --pr is recorded naming that PR" '[ "$(field CO-1 merge.pr)" = 400 ] && ! echo "$out" | grep -q "PR missing"'
check "DS-180 AC9 a ticket nobody closed out stays parked" '[ "$(field CO-2 state)" = "\"parked\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "a merge closed out with its PR stays done though the PR was opened from another branch" \
  '[ "$(field CO-4 state)" = "\"done\"" ] && [ "$(field CO-4 shipped_pr)" = 402 ] && [ "$(field CO-4 park)" = null ] && ! echo "$out" | grep -q "CO-4.*not its own"'
check "DS-180 a note older than the ticket's place in the queue is stale: dropped, and the ticket stays parked" '[ "$(field CO-3 state)" = "\"parked\"" ] && [ ! -f "$T/state-co/closed-out/CO-3.json" ]'
# DS-757: a close-out whose write is refused (the queue locked past its wait) keeps its note, and the
# next pass records it.
node "$B/closeout.mjs" CO-2 --pr 401 >/dev/null
sleep 30 & holder=$!
mkdir "$DESK_QUEUE.lock"; echo "$holder" > "$DESK_QUEUE.lock/pid"
out=$(DESK_QUEUE_LOCK_WAIT_MS=200 node "$B/pass.mjs" 2>&1)
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null; rm -rf "$DESK_QUEUE.lock"
check "DS-757 a close-out the queue refused keeps its note and is not reported done" \
  '[ "$(field CO-2 state)" = "\"parked\"" ] && [ -f "$T/state-co/closed-out/CO-2.json" ] && echo "$out" | grep -q "CO-2: queue write refused, not recorded" && ! echo "$out" | grep -q "CO-2: closed out from"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-757 and the next pass records it done and clears the note" \
  '[ "$(field CO-2 state)" = "\"done\"" ] && [ "$(field CO-2 result.pr)" = 401 ] && [ ! -f "$T/state-co/closed-out/CO-2.json" ]'

# ---- DS-221: PR draft, review and mergeable state, outside blockers, and the pass record
tracker_j
cat > "$T/stub/gh" <<EOF
#!/bin/sh
[ -f "$T/gh-down" ] && exit 1
case "\$*" in
  "pr view 600 "*) echo '{"state":"OPEN","url":"https://github.com/acme/widgets/pull/600","isDraft":true,"reviewDecision":"REVIEW_REQUIRED","mergeable":"MERGEABLE","statusCheckRollup":[]}' ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/gh"
blocked(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"X-9","fields":{"status":{"statusCategory":{"key":"%s"}}}}},{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"J-2","fields":{"status":{"statusCategory":{"key":"new"}}}}}]}}\n' "$1" > "$T/jira/J-1.json"; }
q init j
q add J-1; q set J-1 state=triaged open_questions=1
q add J-2; q set J-2 state=triaged open_questions=1
q add J-4; q set J-4 state=done result.pr=600
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-9","category":"new"},{"key":"J-2","category":"new"}]}' > "$T/state-j/triage/J-1.json"
printf '%s\n' '{"epic":null,"blockers":[]}' > "$T/state-j/triage/J-2.json"
blocked indeterminate
printf '%s\n' '{"fields":{"assignee":null,"updated":"2026-11-03T00:00:00.000+0000"}}' > "$T/jira/X-9.json"
printf '%s\n' '{"fields":{"issuelinks":[]}}' > "$T/jira/J-2.json"
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC1 a draft PR records isDraft, reviewDecision and mergeable as GitHub reports them" \
  '[ "$(field J-4 pr_status | jq -c "[.isDraft, .reviewDecision, .mergeable]")" = "[true,\"REVIEW_REQUIRED\",\"MERGEABLE\"]" ]'
check "DS-221 AC2 (DS-599) an open blocker outside the batch is recorded with its status category and assignee, read again from Jira; one inside the batch is not" \
  '[ "$(field J-1 outside_blockers | jq -c .)" = "[{\"key\":\"X-9\",\"category\":\"indeterminate\",\"assignee\":null}]" ] && [ "$(cat "$T/jira-calls")" = "$(printf "search key in (J-1, J-2) 2 --fields=issuelinks,parent --json\nsearch key in (X-9, J-2) 2 --fields=resolution,resolutiondate,updated --json")" ] || { echo "     calls: $(tr "\n" "," < "$T/jira-calls")"; false; }'
check "DS-1114 AC2 the read of an open blocker records its Jira updated time on the triage record" \
  '[ "$(jq -r ".blockers[] | select(.key == \"X-9\") | .updated" "$T/state-j/triage/J-1.json")" = "2026-11-03T00:00:00.000+0000" ]'
check "DS-221 a ticket with no outside blockers records none" '[ "$(field J-2 outside_blockers)" = "[]" ]'
check "DS-221 AC4 a pass a session ran names session" '[ "$(pass_rec by)" = "\"session\"" ] && [ "$(pass_rec errors)" = 0 ]'
STATUS_AT=$(field J-4 pr_status.at); SESSION_AT=$(pass_rec at)
check "DS-219 a pass a session ran records its time as the last session pass" '[ "$(pass_rec session_at)" = "$SESSION_AT" ]'
: > "$T/jira-calls"; touch "$T/gh-down"; out=$(node "$B/pass.mjs" --by supervisor 2>&1)
check "DS-221 outside blockers are not read from Jira again within the intake interval" '[ ! -s "$T/jira-calls" ]'
check "DS-221 AC4 a pass the supervisor ran names supervisor" '[ "$(pass_rec by)" = "\"supervisor\"" ]'
check "DS-219 a pass the supervisor ran keeps the last session pass" '[ "$(pass_rec session_at)" = "$SESSION_AT" ] && [ "$(pass_rec at)" != "$SESSION_AT" ]'
check "DS-221 AC8 a GitHub read that fails keeps the PR status as it was" '[ "$(field J-4 pr_status.at)" = "$STATUS_AT" ] && [ "$(field J-4 pr_status.isDraft)" = true ]'
rm -f "$T/gh-down"
blocked "done"; touch "$T/jira-down"; q set J-1 outside_blockers_read=null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC8 a Jira read that fails keeps the outside blockers as they were, and says so" \
  '[ "$(field J-1 outside_blockers | jq -c "[.[].key]")" = "[\"X-9\"]" ] && echo "$out" | grep -q "blocker links: J-1 not read, holds kept as they were"'
rm -f "$T/jira-down"; q set J-1 outside_blockers_read=null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC3 a blocker now Done is no longer among the outside blockers" '[ "$(field J-1 outside_blockers)" = "[]" ]'
: > "$T/jira-calls"; q set J-1 outside_blockers_read=null; out=$(node "$B/pass.mjs" 2>&1)
check "DS-656 a queued ticket left with no outside blockers is still read from Jira, for links added since" 'grep -q "^search key in (.*J-1[,)]" "$T/jira-calls"'
# AC5 and AC6: a ticket that could spawn, held by memory, then spawned.
q add J-5; q set J-5 state=triaged
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-221 AC5 a pass memory held records why it spawned nothing" '[ "$(field J-5 state)" = "\"triaged\"" ] && pass_rec held | grep -q "^\"memory: "'
check "DS-221 AC6 a pass that started, merged and released nothing records no progress" '[ "$(pass_rec progress_at)" = null ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC6 a pass that started a ticket records its own time as the last progress" \
  '[ "$(field J-5 state)" = "\"running\"" ] && [ "$(pass_rec progress_at)" = "$(pass_rec at)" ] && [ "$(pass_rec held)" = null ]'
PROGRESS=$(pass_rec progress_at)
q set J-5 state=done; out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC6 the next pass that does none of those leaves the last progress unchanged" '[ "$(pass_rec progress_at)" = "$PROGRESS" ] && [ "$(pass_rec at)" != "$PROGRESS" ]'
q set J-2 open_questions=0; q hold J-2 J-1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 the pass record lists the tickets it found held" '[ "$(pass_rec held_tickets | jq -c .)" = "[\"J-2\"]" ]'
q set J-2 state=triaged park=null held_by=null open_questions=1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC6 a ticket released since the last pass is progress" '[ "$(pass_rec progress_at)" = "$(pass_rec at)" ] && [ "$(pass_rec held_tickets)" = "[]" ]'
# A merge recorded with a time later than the pass that found it (it merged mid-pass) counts once.
q set J-4 merged_at=2099-01-01T00:00:00.000Z; out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC6 a ticket merged since the last pass is progress" '[ "$(pass_rec progress_at)" = "$(pass_rec at)" ] && [ "$(pass_rec merged_tickets | jq -c .)" = "[\"J-4\"]" ]'
PROGRESS=$(pass_rec progress_at); out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC6 a merge already counted is not progress again, however late its merge time" '[ "$(pass_rec progress_at)" = "$PROGRESS" ] && [ "$(pass_rec at)" != "$PROGRESS" ]'
# A ticket admitted behind a blocker in no batch is lifted only once the blocker is Done and its PR has
# merged to the base, or once its link is removed.
blocker_gh
x7(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"X-7","fields":{"status":{"statusCategory":{"key":"%s"}}}}}]}}\n' "$1" > "$T/jira/J-7.json"
  printf '[{"number":70,"state":"%s","title":"fix(x): X-7 a thing","headRefName":"fix/X-7-thing","baseRefName":"%s","mergeCommit":null}]\n' "$2" "${3:-main}" > "$T/prs-x7.json"
  q set J-7 outside_blockers_read=null outside_read=null; }
hold_j7(){ q set J-7 state=parked held_by=X-7 held_outside=X-7 'park={"question":"held by orchestrator: blocked by X-7 — starts once their PRs merge"}'; }
q add J-7; hold_j7
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"new"}]}' > "$T/state-j/triage/J-7.json"
x7 new MERGED feat/other; out=$(node "$B/pass.mjs" 2>&1)
check "DS-391 AC1 a blocker in no batch whose PR merged only into another branch and is not Done keeps the ticket held, and not STUCK" \
  '[ "$(field J-7 state)" = "\"parked\"" ] && [ "$(field J-7 held_outside)" = "\"X-7\"" ] && ! echo "$out" | grep -q "J-7: STUCK"'
# Git is the test, Jira only a hint: a blocker whose PR merged into the base lifts the hold though not Done.
x7 new MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1107 AC1 a blocker in no batch not Done in Jira whose PR merged into the base releases the ticket" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 merged and on main, though not Done in Jira; RELEASED"'
hold_j7
x7 'done' OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-391 AC4 a blocker Done in Jira whose PR has not merged to the base keeps the ticket held" \
  '[ "$(field J-7 state)" = "\"parked\"" ] && [ "$(field J-7 held_by)" = "\"X-7\"" ] && ! echo "$out" | grep -q "J-7: STUCK"'
x7 'done' MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-391 AC1 once the blocker is Done and its PR merged to the base, the pass releases the ticket" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_by)" = null ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 Done and on main; RELEASED"'
q set J-7 state=parked held_by=X-8 held_outside=X-8 'park={"question":"held by orchestrator: blocked by X-8 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[]}' > "$T/state-j/triage/J-7.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-391 AC1 a blocker in no batch whose link was removed no longer holds the ticket" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-8 no longer linked as a blocker; RELEASED"'
# A ticket plan-batch held behind a blocker in no batch that triage found it needs is
# released the same way, once the blocker is Done and on the base.
{ cat "$T/config.md"; printf '\n## 1. Who you are\n| Field | Value |\n|---|---|\n| Jira display name | `Me` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `[A-Z]+-[0-9]+` |\n'; } > "$T/config-pb.md"
printf '%s\n' '{"ticket":"J-7","type":"Task","lane":"A","size":"S","summary":"s","branch":"feat/J-7","change_kind":"surface","files_in_scope":["src/j7"],"unknowns":[],"epic":null,"blockers":[{"key":"X-7","category":"indeterminate"}],"blocker_needs":{"X-7":{"needs":true,"why":"builds what it calls"}}}' > "$T/state-j/triage/J-7.json"
x7 indeterminate OPEN; out=$(AUTOPILOT_WRITE_QUEUE=1 DESK_CONFIG="$T/config-pb.md" node "$B/plan-batch.mjs" J-7 2>&1); rc=$?
check "DS-598 AC3: plan-batch holds a ticket behind a needed blocker in no batch, with no question" \
  '[ $rc -eq 0 ] && [ "$(field J-7 state)" = "\"parked\"" ] && [ "$(field J-7 held_outside)" = "\"X-7\"" ] && [ "$(field J-7 open_questions)" = 0 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-598 AC5: while the blocker is in progress the ticket stays held, and not STUCK" '[ "$(field J-7 state)" = "\"parked\"" ] && ! echo "$out" | grep -q "J-7: STUCK"'
x7 'done' MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-598 AC5: once the blocker is Done and on the base, the pass releases it and it can start" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 Done and on main; RELEASED"'
# A person's step in no batch has no PR: the first pass that reads it Done in Jira releases the ticket held behind it.
q set J-7 state=parked held_by=X-7 held_outside=X-7 'park={"question":"held by orchestrator: blocked by X-7 — starts once X-7 is Done in Jira"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"done","labels":["ben-input"]}]}' > "$T/state-j/triage/J-7.json"
printf '[]\n' > "$T/prs-x7.json"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-685 AC4: a person's step in no batch read Done releases the ticket waiting to start on it" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 Done and on main; RELEASED"'
# A blocker whose Jira Repository is another configured repo lands there, never on this base: the first
# pass that reads it Done in Jira releases the ticket, with no PR of its on main here.
mkdir -p "$HOME/.config/desk/repos/acme__web"; git init -q -b main "$T/web"; git -C "$T/web" commit -q --allow-empty -m init
printf '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/web` |\n| Default branch | `main` |\n\n## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | `%s` |\n' "$T/web" > "$HOME/.config/desk/repos/acme__web/config.md"
printf '%s\n' '{"ticket":"X-7","repository":"web"}' > "$T/state-j/triage/X-7.json"
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"indeterminate"}]}' > "$T/state-j/triage/J-7.json"
q set J-7 state=parked held_by=X-7 held_outside=X-7 'park={"question":"held by orchestrator: blocked by X-7 — starts once X-7 is Done in Jira"}'
x7 indeterminate OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-591 AC3: a blocker in another repo that is not Done keeps the ticket held" '[ "$(field J-7 state)" = "\"parked\"" ] && [ "$(field J-7 held_outside)" = "\"X-7\"" ] || { echo "     J-7: $(field J-7 state) $(field J-7 held_outside) $(jq -c .blockers "$T/state-j/triage/J-7.json")"; false; }'
x7 'done' OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-591 AC3: once the pass reads that blocker Done in Jira it releases the ticket, though nothing landed on main" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 held_outside)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 Done in Jira, in another repo; RELEASED"'
rm -rf "$HOME/.config/desk/repos/acme__web" "$T/web" "$T/state-j/triage/X-7.json"
q drop J-7
# A link to the ticket's own epic, the batch's or its Jira parent, never holds it: an epic is Done only
# once its children are. The record here predates ticket-facts.mjs leaving such a link out.
blocked_by(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"%s","fields":{"status":{"statusCategory":{"key":"indeterminate"}}}}}]}}\n' "$2" > "$T/jira/$1.json"; }
q set-batch epic=E-1
q add J-9; q set J-9 state=parked open_questions=1 held_by=E-1 held_outside=E-1 'park={"question":"held by orchestrator: blocked by E-1 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"E-1","category":"indeterminate"}]}' > "$T/state-j/triage/J-9.json"
blocked_by J-9 E-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-541 AC1 a ticket linked as blocked by its batch's epic is not held, and its outside blockers do not list the epic" \
  '[ "$(field J-9 held_by)" = null ] && [ "$(field J-9 held_outside)" = null ] && [ "$(field J-9 park)" = null ] && [ "$(field J-9 outside_blockers)" = "[]" ] && echo "$out" | grep -q "outside hold: J-9: E-1 its own epic, so its link is ignored; RELEASED"'
check "DS-541 AC1 the pass prints one line saying the ticket is linked as blocked by its own epic and the link is ignored" \
  '[ "$(echo "$out" | grep -c "lint: J-9 is linked as blocked by its own epic E-1, .*: the link is ignored")" = 1 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-541 AC1 the next pass does not say it again" '! echo "$out" | grep -q "J-9 is linked as blocked by its own epic"'
node "$B/ticket-facts.mjs" --blockers J-9 >/dev/null 2>&1
check "DS-541 a re-read of the ticket's blockers leaves its batch's epic out of them, kept as own_epic_blockers" \
  '[ "$(jq -c "[.blockers, .own_epic_blockers]" "$T/state-j/triage/J-9.json")" = "[[],[\"E-1\"]]" ]'
printf '%s\n' '{"fields":{"issuelinks":[],"priority":{"name":"P1"}}}' > "$T/jira/J-9.json"
node "$B/ticket-facts.mjs" --blockers J-9 >/dev/null 2>&1
check "#1624 a re-read of the ticket's blockers records its tracker priority as Jira has it now" '[ "$(jq -r .priority "$T/state-j/triage/J-9.json")" = P1 ]'
printf '%s\n' '{"fields":{"issuelinks":[]}}' > "$T/jira/J-9.json"
node "$B/ticket-facts.mjs" --blockers J-9 >/dev/null 2>&1
check "#1624 a search that returns no priority field leaves the recorded priority as it was" '[ "$(jq -r .priority "$T/state-j/triage/J-9.json")" = P1 ]'
q set-batch epic=null; q drop J-9
q add J-10; q set J-10 state=parked open_questions=1 held_by=E-2 held_outside=E-2 'park={"question":"held by orchestrator: blocked by E-2 — starts once their PRs merge"}'
printf '%s\n' '{"epic":{"key":"E-2","summary":"the epic"},"blockers":[{"key":"E-2","category":"indeterminate"}]}' > "$T/state-j/triage/J-10.json"
blocked_by J-10 E-2
q add J-11; q set J-11 state=parked open_questions=1 held_by=X-11 held_outside=X-11 'park={"question":"held by orchestrator: blocked by X-11 — starts once their PRs merge"}'
printf '%s\n' '{"epic":{"key":"E-2","summary":"the epic"},"blockers":[{"key":"X-11","category":"indeterminate"}]}' > "$T/state-j/triage/J-11.json"
blocked_by J-11 X-11
out=$(node "$B/pass.mjs" 2>&1)
check "DS-541 AC2 in the standing batch, a ticket linked as blocked by its Jira parent epic is not held behind it" \
  '[ "$(field J-10 held_outside)" = null ] && [ "$(field J-10 outside_blockers)" = "[]" ] && echo "$out" | grep -q "lint: J-10 is linked as blocked by its own epic E-2"'
check "DS-541 AC3 a ticket blocked by an open ticket outside the batch that is not its epic is still held behind it" \
  '[ "$(field J-11 state)" = "\"parked\"" ] && [ "$(field J-11 held_outside)" = "\"X-11\"" ] && [ "$(field J-11 outside_blockers | jq -c "[.[].key]")" = "[\"X-11\"]" ] && ! echo "$out" | grep -q "J-11 is linked as blocked by its own epic"'
q drop J-10; q drop J-11
# A blocker in no batch closed as Won't Do never lands, so its link is raised once as a triage
# item (wont_do_link) rather than held in silence; removing the link lifts the hold and clears it.
# links and resolved, which write the ticket's links and the blocker's resolution, are in pass_tracker_setup.sh.
q add J-13; q set J-13 state=parked held_by=X-13 held_outside=X-13 'park={"question":"held by orchestrator: blocked by X-13 — starts once X-13 is Done and on the base"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-13","category":"indeterminate"}]}' > "$T/state-j/triage/J-13.json"
resolved X-13 "Won't Do"; links J-13 X-13 'done' "Won't Do"
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC1 a blocker in no batch closed as Won't Do is raised once as a triage item naming both tickets, and the hold stays" \
  '[ "$(echo "$out" | grep -c "triage: J-13 is blocked by X-13, closed without landing (Won'"'"'t Do): is the link still right?")" = 1 ] && [ "$(field J-13 wont_do_link)" = "\"X-13\"" ] && [ "$(field J-13 held_outside)" = "\"X-13\"" ] && [ "$(field J-13 state)" = "\"parked\"" ]'
check "DS-717 AC1 the blocker record keeps the resolution read from it" \
  '[ "$(jq -c ".blockers[0].resolution" "$T/state-j/triage/J-13.json")" = "\"Won'"'"'t Do\"" ] && grep -q "^search key in (.*X-13[,)].* --fields=resolution" "$T/jira-calls"'
links J-13 X-13 'done' "Won't Do"; : > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC2 the next pass raises no second item for that link, and does not read the resolution again" \
  '! echo "$out" | grep -q "triage: J-13" && [ "$(field J-13 wont_do_link)" = "\"X-13\"" ] && grep -q "^search key in (.*J-13[,)]" "$T/jira-calls" && ! grep -q "X-13" "$T/jira-calls"'
links J-13; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC3 once the blockers no longer list it, the hold lifts and the item clears" \
  '[ "$(field J-13 state)" = "\"triaged\"" ] && [ "$(field J-13 held_outside)" = null ] && [ "$(field J-13 wont_do_link)" = null ] && echo "$out" | grep -q "outside hold: J-13: X-13 no longer linked as a blocker; RELEASED"'
q drop J-13
q add J-7; q set J-7 state=parked held_by=X-7 held_outside=X-7 'park={"question":"held by orchestrator: blocked by X-7 — starts once X-7 is Done and on the base"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"indeterminate"}]}' > "$T/state-j/triage/J-7.json"
resolved X-7 Done; x7 'done' MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC4 a blocker in no batch Done as Done and on the base lifts the hold as before, and raises no item" \
  '[ "$(field J-7 state)" = "\"triaged\"" ] && [ "$(field J-7 wont_do_link)" = null ] && echo "$out" | grep -q "outside hold: J-7: X-7 Done and on main; RELEASED" && ! echo "$out" | grep -q "triage: J-7"'
q drop J-7
# A lane C park held behind a blocker in no batch loses only the hold once it is Done and on the base.
q add J-715; q set J-715 state=parked lane=C held_by=X-7 held_outside=X-7 'park={"question":"lane C — the plan needs agreeing"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"done","resolution":"Done"}]}' > "$T/state-j/triage/J-715.json"
links J-715 X-7 'done' Done; x7 'done' OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-715 AC4 a lane C park behind a blocker in no batch Done whose PR has not merged keeps the hold" \
  '[ "$(field J-715 held_by)" = "\"X-7\"" ] && [ "$(field J-715 held_outside)" = "\"X-7\"" ] && [ "$(field J-715 state)" = "\"parked\"" ] && ! echo "$out" | grep "outside hold: J-715" | grep -qv "still open"'
check "DS-1107 AC4 and its open PR is recorded and asked about once, naming the PR" \
  '[ "$(field J-715 open_blocker_pr | jq -c .)" = "{\"X-7\":[70]}" ] && [ "$(echo "$out" | grep -c "outside hold: J-715: X-7 is Done in Jira, but PR #70 naming it is still open")" = 1 ]'
links J-715 X-7 'done' Done; x7 'done' MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-715 AC6 once that blocker is Done and on the base, the hold leaves held_by and held_outside and the lane C park stays" \
  '[ "$(field J-715 held_by)" = null ] && [ "$(field J-715 held_outside)" = null ] && [ "$(field J-715 state)" = "\"parked\"" ] && [ "$(field J-715 park.question)" = "\"lane C — the plan needs agreeing\"" ] && echo "$out" | grep -q "outside hold: J-715: X-7 Done and on main; hold lifted, and it stays parked: lane C — the plan needs agreeing" || { echo "     J-715: $(field J-715 held_by) $(field J-715 held_outside) $(field J-715 state); $(echo "$out" | grep "J-715")"; false; }'
check "DS-715 AC6 and the ticket is not sent to a worker" '! echo "$out" | grep -q "J-715 port=" && ! echo "$out" | grep -q "J-715.*RELEASED"'
q drop J-715; rm -f "$T/jira/X-7.json"
q add J-15; q set J-15 state=parked lane=C 'park={"question":"lane C: the plan needs agreeing"}' 'outside_blockers=[{"key":"X-15","category":"indeterminate"}]'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-15","category":"indeterminate"}]}' > "$T/state-j/triage/J-15.json"
resolved X-15 Duplicate; links J-15 X-15 'done' Closed; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC5 a lane C park blocked by a ticket in no batch closed as Duplicate raises one item, and the park stays" \
  '[ "$(echo "$out" | grep -c "triage: J-15 is blocked by X-15, closed without landing (Duplicate)")" = 1 ] && [ "$(field J-15 wont_do_link)" = "\"X-15\"" ] && [ "$(field J-15 state)" = "\"parked\"" ] && [ "$(field J-15 park.question)" = "\"lane C: the plan needs agreeing\"" ]'
links J-15 X-15 'done' Closed; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 AC5 with no outside blocker left open, it is still read while the link stands, and not raised again" \
  '[ "$(field J-15 outside_blockers)" = "[]" ] && [ "$(field J-15 outside_blockers_read)" != null ] && ! echo "$out" | grep -q "triage: J-15"'
q drop J-15
# A record that read its blocker Done before resolutions were read has none: it is read again once.
q add J-16; q set J-16 state=parked held_by=X-16 held_outside=X-16 'outside_blockers=[]' 'park={"question":"held by orchestrator: blocked by X-16 — starts once X-16 is Done and on the base"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-16","category":"done"}]}' > "$T/state-j/triage/J-16.json"
resolved X-16 "Won't Do"; links J-16 X-16 'done' "Won't Do"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 a blocker read Done before its resolution was is read again, raised once, and the hold stays" \
  '[ "$(echo "$out" | grep -c "triage: J-16 is blocked by X-16, closed without landing")" = 1 ] && [ "$(field J-16 held_outside)" = "\"X-16\"" ] && [ "$(jq -c ".blockers[0].resolution" "$T/state-j/triage/J-16.json")" = "\"Won'"'"'t Do\"" ]'
check "DS-1861 AC2 its assignee is kept with its resolution, null where it has none" '[ "$(jq -c ".blockers[0] | has(\"assignee\")" "$T/state-j/triage/J-16.json")" = true ]'
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-16","category":"done","resolution":"Done","resolved":null}]}' > "$T/state-j/triage/J-16.json"
printf '%s\n' '{"fields":{"assignee":{"displayName":"Chris Anthony"},"resolution":{"name":"Done"}}}' > "$T/jira/X-16.json"
links J-16 X-16 'done' Done; node "$B/ticket-facts.mjs" --blockers J-16 >/dev/null 2>&1
check "DS-1861 AC2 a blocker read Done before its assignee was is read again, so a PR of it still open can go to them" '[ "$(jq -r ".blockers[0].assignee" "$T/state-j/triage/J-16.json")" = "Chris Anthony" ]'
q drop J-16
# Late blocker links, merge gates, person steps, the pass record's error count and everything after
# are in test_pass_tracker_merge.sh.

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
