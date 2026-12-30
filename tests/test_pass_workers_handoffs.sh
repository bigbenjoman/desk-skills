#!/usr/bin/env bash
# suite: pass: workers (handoffs to a fresh session, resumed rounds, decision restarts, issue refreshes, stops, epics)
# layer: L3
# budget: 396 DS-1425 (est. 887 CPU s p90 × 90 of 242 pass.mjs runs)
# pass.mjs when a worker hands off at a stage boundary or partway through a stage: the fresh session
# from its briefing, the runs of handoffs that raise its threshold or park it, and review tries in place
# of Stage 7 or 4b sessions. Then a requeue after a park that resumes its round, or restarts at Stage 3
# when the ticket's Decisions or its GitHub issue changed; a ticket queue.mjs stop held; and the epic a
# pass reads for an older triage record. The third of three parts, after tests/test_pass_workers.sh and
# tests/test_pass_workers_kills.sh. Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs and
# briefing.mjs with stub claude, gh, desk-jira, setup-worktree and spawn-worker (tests/pass_setup.sh,
# via tests/pass_workers_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_workers_setup.sh
. "$(dirname "$0")/pass_workers_setup.sh"
# The handoff cases start from where the killed workers' sections left the suite.
workers_pick_up five_hour

# ---- DS-155: a session that hands off at the end of Stage 4 or 6 is followed by a fresh one --------
# Real git worktrees, since the pass checks the worktree and branch. The stub spawn-worker records the
# stage each spawn starts at and the briefing it was given.
export DESK_QUEUE="$T/queue-h.json" DESK_AUTOPILOT_STATE="$T/state-h"
mkdir -p "$T/state-h/logs" "$T/state-h/answers" "$T/state-h/handoffs"; : > "$T/spawns"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1 \$3 stage=\${AUTOPILOT_START_STAGE:-} branch=\${AUTOPILOT_BRANCH:-} brief=\${4:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"
[ -z "\${DESK_HANDOFF_PCT:-}" ] || echo "\$1 \$DESK_HANDOFF_PCT" >> "$T/pcts"
EOF
hlog(){ say "$2" > "$T/state-h/logs/$1.log"; result_event >> "$T/state-h/logs/$1.log"; }
handing(){ git -C "$T/repo" worktree add -q -b "fix/$1" "$T/wt/$1"; q add "$1"; q set "$1" state=running lane=A "branch=fix/$1" "worktree=$T/wt/$1" "session_id=old-$1" stage=4/9; }
brief(){ cat "$T/state-h/briefings/$1.md"; }
q init h
printf '# Batch notes\n\nSIBLING-NOTE about a helper\n' > "$T/state-h/batch-notes.md"
handing H-1; hfile H-1 4b "typecheck: pass"; echo "use the blue widget" > "$T/state-h/answers/H-1.txt"
mkdir -p "$T/state-h/triage"
printf '%s\n' '{"ticket":"H-1","lane":"A","unknowns":[],"decided":[{"question":"which retry backoff?","options":["fixed","exponential"],"chose":"exponential","category":"engineering"},{"question":"name the flag?","options":["on","enabled"],"chose":"enabled","category":"wording"}],"verify_only":true,"already_met":["AC1: src/a.js:12"],"existing_coverage":[{"path":"apps/vera/e2e","target":"routes already scanned by its journeys","covered":3,"total":20}]}' > "$T/state-h/triage/H-1.json"
printf '%s\n' '{"id":"f1","ticket":"H-1","question":"name the flag?","options":["on","enabled"],"chose":"enabled","category":"wording"}' \
  '{"id":"o1","override_of":"f1","ticket":"H-1","question":"name the flag?","was":"enabled","chose":"on","by":"ben"}' >> "$T/state-h/decisions.jsonl"
hlog H-1 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-394 AC2/AC4 the briefing carries the calls triage took and the verify-only task" 'brief H-1 | grep -qxF -- "- which retry backoff?: \"exponential\" (engineering; the other options: fixed)" && brief H-1 | grep -qF "## Verify-only" && brief H-1 | grep -qxF -- "- AC1: src/a.js:12" && brief H-1 | grep -qF "Prove each criterion with a test"'
check "issue-1771 AC2 the briefing lists the existing coverage triage found, to extend rather than duplicate" 'brief H-1 | grep -qxF "## Existing coverage" && brief H-1 | grep -qxF -- "- apps/vera/e2e: 3 of 20 routes already scanned by its journeys" && brief H-1 | grep -qF "rather than adding a second harness"'
check "DS-394 AC2 a call the person overrode since admission is briefed with their choice" 'brief H-1 | grep -qxF -- "- name the flag?: \"on\" (the person overrode triage'"'"'s \"enabled\") (wording; the other options: enabled)"'
check "DS-155 AC1 a session that prints AUTOPILOT_HANDOFF: 4b is not done, parked or failed, and the report says it handed off" 'echo "$out" | grep -q "H-1 handed off at the end of Stage 4: queued for a fresh session from Stage 4b"'
check "DS-155 AC2 the pass spawns a new session for the ticket, on its branch, starting at Stage 4b" 'spawned_for H-1 | grep -q "^H-1 [0-9a-f-]* stage=4b branch=fix/H-1 brief=$T/state-h/briefings/H-1.md$" && [ "$(field H-1 state)" = "\"running\"" ] && [ "$(field H-1 stage)" = "\"4b\"" ] && echo "$out" | grep -q "spawned: H-1 fresh session from Stage 4b (handed off)"'
check "DS-155 AC2 with a new session id, the same worktree, and the handed-off session's log kept as its own round" '[ "$(field H-1 session_id)" != "\"old-H-1\"" ] && [ "$(field H-1 worktree)" = "\"$T/wt/H-1\"" ] && gzip -dc "$T/state-h/logs/H-1.log.round1.gz" | grep -q "AUTOPILOT_HANDOFF: 4b" && ! grep -q "AUTOPILOT_HANDOFF" "$T/state-h/logs/H-1.log"'
check "DS-553 AC2 a ticket with no fixtures folder has nothing copied, and its briefing does not mention fixtures" \
  '[ ! -e "$T/wt/H-1/.desk-fixtures" ] && ! brief H-1 | grep -qi "fixture"'
h1=$(node "$B/harvest.mjs" "$T/state-h/logs/H-1.log.round1.gz" 2>&1)
check "DS-158 AC6 harvest reads a compressed round's markers and result" 'grep -q "AUTOPILOT_HANDOFF: 4b" <<< "$h1" && grep -qF "result: error=false turns=3 notional=\$0.50" <<< "$h1"'
check "DS-155 AC4 the briefing holds the key, criteria, branch, lane, verification, findings so far and evidence" 'b=$(brief H-1); for s in "## Handoff: this session starts at Stage 4b" "### Ticket" "AC1: the widget saves" "\`fix/H-1\` in $T/wt/H-1" "### Lane" "typecheck: pass" "### Self-review findings so far" "### Evidence captured"; do grep -qF -- "$s" <<< "$b" || exit 1; done'
check "DS-155 AC4 and nothing else: no field the briefing does not hold, and no sibling notes" '! brief H-1 | grep -q "SCRATCH-FIELD" && ! brief H-1 | grep -q "SIBLING-NOTE"'
check "DS-155 the handoff session's briefing still carries the binding answer" 'brief H-1 | grep -q "use the blue widget"'

# A session killed just after it printed its handoff leaves a process in its wrapper's group:
# no new session starts on the branch, and the ticket keeps its handoff and old session, until it has ended.
handing H-90; hfile H-90 4b "typecheck: pass"; mkdir -p "$T/state-h/workers"
hlog H-90 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c 'sleep 300 & echo $! > "$0"; wait' "$T/H-90.child" & W90=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/H-90.child" ] && break; sleep 0.2; done
C90=$(cat "$T/H-90.child"); echo "$W90 old-H-90" > "$T/state-h/workers/H-90.pid"; kill -9 "$W90"; wait "$W90" 2>/dev/null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1870 AC1 a handoff waits while a process of the session that handed off is left" '! spawned_for H-90 && [ "$(field H-90 handoff)" = "\"pending\"" ] && [ "$(field H-90 session_id)" = "\"old-H-90\"" ] && echo "$out" | grep -qF "H-90: WORKTREE IN USE — its last session may still write to its branch fix/H-90: pid $C90 is left in process group $W90, which session old-H-90 ran in"'
q set H-90 handoff=null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1870 AC1 so does any other new session on its branch, as a review try in place of the handoff" '! spawned_for H-90 && [ "$(field H-90 state)" = "\"triaged\"" ]'
q set H-90 handoff=pending
kill -9 "$C90"; for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$C90" 2>/dev/null || break; sleep 0.1; done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1870 once it has ended the handoff's session starts" '[ "$(spawned_for H-90 | grep -o "stage=[^ ]*")" = stage=4b ] && [ "$(field H-90 worktree_busy)" = null ]'
q set H-90 state=done

# AC3: the Stage 4b session finishes Stage 6 and hands off to Stage 7.
hfile H-1 7 "typecheck: pass" "P2 src/a.js:3 fixed in abc1234 (round 1 at 1111111)"
hlog H-1 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC3 a session that hands off after Stage 6 is followed by one starting at Stage 7" 'echo "$out" | grep -q "H-1 handed off at the end of Stage 6: queued for a fresh session from Stage 7" && [ "$(spawned_for H-1 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ]'
check "DS-155 AC4 the Stage 7 briefing carries the self-review findings so far" 'brief H-1 | grep -q "## Handoff: this session starts at Stage 7" && brief H-1 | grep -qF "P2 src/a.js:3 fixed in abc1234"'

# AC8: the Stage 7 session parks; requeued, it starts at Stage 7 again, not at Stage 0.
hlog H-1 "AUTOPILOT_PARK: which reviewer handle goes in the PR body?"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC8 a handoff session that parks is parked" '[ "$(field H-1 state)" = "\"parked\"" ]'
out=$(node "$B/queue.mjs" requeue H-1 2>&1)
check "DS-155 AC8 a requeue says it starts again where the handoff named" 'echo "$out" | grep -q "it starts again at Stage 7, where its last session was handed off" && [ "$(field H-1 handoff)" = "\"pending\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC8 and the respawn starts at Stage 7 in its worktree, not at Stage 0" '[ "$(spawned_for H-1 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-1 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ] && [ "$(field H-1 stage)" = 7 ]'

# AC7: the last session finishes. Each of the four sessions' result events says $0.50.
hlog H-1 "AUTOPILOT_DONE: pr=55 jira=none"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC7 the ticket's cost adds the sessions that handed off to the one that finished" '[ "$(field H-1 state)" = "\"done\"" ] && [ "$(field H-1 cost)" = "\"1.50\"" ]'

# DS-349 AC8: a park waiting on an Actions run is requeued once the run finishes, and the session that
# follows is told the run's conclusion.
handing H-7; hfile H-7 7 "typecheck: pass"; printf '%s\n' '{"ticket":"H-7","lane":"A","unknowns":[],"existing_coverage":[]}' > "$T/state-h/triage/H-7.json";q set H-7 handoff_stage=7; q park H-7 "waiting on e2e run 4104"; q clears-when H-7 "run 4104 completed"
printf '#!/bin/sh\ncase "$1 $2" in "run view") echo "{\\"status\\":\\"completed\\",\\"conclusion\\":\\"success\\"}" ;; esac\nexit 0\n' > "$T/stub/gh"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "DS-349 AC8 the finished run requeues it with no person, and its next session spawns" 'echo "$out" | grep -q "H-7: \"Actions run 4104 completed, conclusion success\" holds: requeued" && [ "$(field H-7 state)" = "\"running\"" ]'
check "DS-349 AC8 its briefing names the park and the run's conclusion" 'brief H-7 | grep -qF "## What cleared your last park" && brief H-7 | grep -qF "The last round parked on: waiting on e2e run 4104" && brief H-7 | grep -qF "A pass found it settled: Actions run 4104 completed, conclusion success."'
check "issue-1771 AC2/AC4 a triage record with no existing coverage briefs no such section" '! brief H-7 | grep -qF "## Existing coverage"'
check "DS-349 the note is cleared once a session has it" '[ "$(field H-7 cleared)" = null ]'
q set H-7 state=done

# AC6: the worktree, or the branch, is gone by the time the pass reads the handoff.
q add H-2; q set H-2 state=running lane=A branch=fix/H-2 "worktree=$T/wt/H-2-gone" session_id=old-H-2; hfile H-2 4b x
hlog H-2 "AUTOPILOT_HANDOFF: 4b"
git -C "$T/repo" worktree add -q -b fix/H-3 "$T/wt/H-3"; q add H-3; q set H-3 state=running lane=A branch=fix/H-3-gone "worktree=$T/wt/H-3" session_id=old-H-3; hfile H-3 4b x
hlog H-3 "AUTOPILOT_HANDOFF: 4b"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC6 a handoff whose worktree is gone parks naming the worktree, and spawns nothing" '[ "$(field H-2 state)" = "\"parked\"" ] && field H-2 park.question | grep -qF "handoff to Stage 4b: its worktree $T/wt/H-2-gone no longer exists, so no session was spawned" && ! spawned_for H-2'
check "DS-155 AC6 a handoff whose branch is gone parks naming the branch, and spawns nothing" '[ "$(field H-3 state)" = "\"parked\"" ] && field H-3 park.question | grep -qF "its branch fix/H-3-gone no longer exists" && ! spawned_for H-3'
# A stage no session starts at, and a handoff with no briefing written.
handing H-5; hlog H-5 "AUTOPILOT_HANDOFF: 2"
handing H-6; hlog H-6 "AUTOPILOT_HANDOFF: 4b"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 a handoff to a stage no session starts at parks, naming it" '[ "$(field H-5 state)" = "\"parked\"" ] && field H-5 park.question | grep -qE "2\\\\\", which no session starts at \(only Stage 3, 4, 4b, 5, 6, 7, 8, 9\), so no session was spawned" && ! spawned_for H-5'
check "DS-155 a handoff with no briefing written parks, naming the file" '[ "$(field H-6 state)" = "\"parked\"" ] && field H-6 park.question | grep -qF "its handoff briefing $T/state-h/handoffs/H-6.json does not exist" && ! spawned_for H-6'

# DS-1037 AC3: a worker that handed off partway through Stage 5 on context is followed by a fresh one
# starting at Stage 5 from the briefing; a third such handoff in a row at that stage parks.
midfile(){ node -e 'const [k, s = "5"] = process.argv.slice(1); require("fs").writeFileSync(`${process.env.DESK_AUTOPILOT_STATE}/handoffs/${k}.json`, JSON.stringify({ ticket: k, stage: s, criteria: ["AC1: the widget saves"], lane: "A", verification: ["tests: pass"], review: [], evidence: [], left: ["capture the after screenshot", "then Stage 6"], context: 31, threshold: "30" }))' "$@"; }
# Its threshold was already raised once (#1539 AC2), so its stageless sessions park rather than raise.
handing H-10; q set H-10 handoff_pct=55; midfile H-10; hlog H-10 "$(printf 'AUTOPILOT_STAGE: 5/9 evidence\nAUTOPILOT_HANDOFF: 5')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1037 AC3 a mid-stage handoff at Stage 5 is followed by a fresh session at Stage 5" 'echo "$out" | grep -qF "H-10 handed off partway through Stage 5 on context (31% used; handoff-threshold 30): queued for a fresh session from Stage 5" && [ "$(spawned_for H-10 | tail -1 | grep -o "stage=[^ ]*")" = stage=5 ] && [ "$(field H-10 state)" = "\"running\"" ]'
check "DS-1037 AC3 its briefing says so and lists what is left of the stage" 'b=$(brief H-10); grep -qF "## Handoff: this session starts at Stage 5" <<< "$b" && grep -qF "handed off partway through Stage 5" <<< "$b" && grep -qF "handoff-threshold 30" <<< "$b" && grep -qF "### Left of Stage 5" <<< "$b" && grep -qxF -- "- capture the after screenshot" <<< "$b"'
midfile H-10; hlog H-10 "$(printf 'AUTOPILOT_STAGE: 5/9 evidence\nAUTOPILOT_HANDOFF: 5')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1037 a second mid-stage handoff at the same stage still spawns" '[ "$(spawned_for H-10 | wc -l | tr -d " ")" = 2 ] && [ "$(field H-10 handoff_repeats)" = 1 ]'
check "DS-1037 each handoff that queues a fresh session is counted on the ticket" '[ "$(field H-10 handoffs)" = 2 ]'
midfile H-10; hlog H-10 "$(printf 'AUTOPILOT_STAGE: 5/9 evidence\nAUTOPILOT_HANDOFF: 5')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1037 the third in a row at one stage parks, spawning nothing" '[ "$(field H-10 state)" = "\"parked\"" ] && field H-10 park.question | grep -qF "handed off partway through Stage 5 3 times in a row on context" && [ "$(spawned_for H-10 | wc -l | tr -d " ")" = 2 ]'
check "#1951 AC2 a park after a raise names resuming at the stage with a higher handoff_pct first, and Stage 0 second" 'p=$(field H-10 park.question); grep -qF "Recommended: resume it at Stage 5 with a higher handoff threshold: queue.mjs set H-10 handoff_pct=80, then queue.mjs requeue H-10. Or start it again from Stage 0, which discards the work on its branch and open PR: queue.mjs set H-10 handoff_stage=null" <<< "$p"'
check "DS-1037 and the parked one is not counted as a handoff" '[ "$(field H-10 handoffs)" = 2 ]'
q set H-10 state=done
# The streak counts one stage only: a mid-stage handoff at the next stage starts it again, and a
# stage-boundary handoff ends it.
handing H-11; midfile H-11 5; hlog H-11 "$(printf 'AUTOPILOT_STAGE: 5/9 evidence\nAUTOPILOT_HANDOFF: 5')"
out=$(node "$B/pass.mjs" 2>&1)
midfile H-11 6; hlog H-11 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 6')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1037 a mid-stage handoff at another stage starts the streak again, and spawns" '[ "$(spawned_for H-11 | tail -1 | grep -o "stage=[^ ]*")" = stage=6 ] && [ "$(field H-11 handoff_repeats)" = 0 ] && [ "$(field H-11 handoff_mid)" = 6 ]'
hfile H-11 7 "typecheck: pass"; hlog H-11 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1037 a stage-boundary handoff ends the streak" '[ "$(spawned_for H-11 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ] && [ "$(field H-11 handoff_mid)" = null ] && [ "$(field H-11 handoff_repeats)" = null ]'
q set H-11 state=done

# #1539 AC2: the second session in a row that starts at a stage and hands off partway through it with
# no commit raises the ticket's threshold, from the one its hook stamped, for the sessions after it.
# stamp <key> <pct>: the hook's state for the ticket's running session, with the threshold it ran on.
stamp(){ mkdir -p "$T/desk/handoff"; printf '{"arm":{"pct":%s,"window":200000}}' "$2" > "$T/desk/handoff/$(field "$1" session_id | tr -d '"').json"; }
midhand(){ midfile "$1" "$2"; hlog "$1" "$(printf 'AUTOPILOT_STAGE: %s/9 x\nAUTOPILOT_HANDOFF: %s' "$2" "$2")"; out=$(node "$B/pass.mjs" 2>&1); }
handing H-12; midhand H-12 3
check "#1539 AC2 a fresh session's handoff moved stages, so it is not stageless" '[ "$(field H-12 handoff_stuck)" = 0 ] && [ "$(field H-12 handoff_pct)" = null ]'
stamp H-12 20; midhand H-12 3
check "#1539 AC2 the first stageless session counts one, and raises nothing" '[ "$(field H-12 handoff_stuck)" = 1 ] && [ "$(field H-12 handoff_pct)" = null ] && ! grep -q "^H-12 " "$T/pcts" 2>/dev/null'
stamp H-12 20; midhand H-12 3
check "#1539 AC2 the second raises its threshold from the 20 it ran on to 45, logged, and spawns rather than parks" 'echo "$out" | grep -qF "its last 2 sessions handed off partway through Stage 3 without moving a stage or adding a commit, so its handoff threshold is raised from 20% to 45% for the sessions after this" && [ "$(field H-12 handoff_pct)" = 45 ] && [ "$(field H-12 state)" = "\"running\"" ]'
check "#1539 AC2 the next session runs at 45" '[ "$(grep "^H-12 " "$T/pcts" | tail -1)" = "H-12 45" ]'
check "#1951 AC3 stageless handoffs keep their own raise and line, not the mid-stage run's" '! echo "$out" | grep -qF "would have parked it" && [ "$(field H-12 handoff_repeats)" = 0 ]'
q set H-12 state=done
# AC4: sessions that move a stage, or add a commit, before they hand off change nothing.
handing H-13; midhand H-13 3
midhand H-13 4
check "#1539 AC4 a session that moved a stage, with no commit, is not stageless" '[ "$(field H-13 handoff_stuck)" = 0 ]'
git -C "$T/wt/H-13" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m wip
midhand H-13 4
check "#1539 AC4 a session that moved a stage, then one that added a commit, raise nothing" '[ "$(field H-13 handoff_stuck)" = 0 ] && [ "$(field H-13 handoff_pct)" = null ] && ! grep -q "^H-13 " "$T/pcts" 2>/dev/null && ! echo "$out" | grep -q "threshold is raised"'
q set H-13 state=done
# A mid-stage handoff whose session added a commit of its own starts the streak again; one whose only
# change to the branch is a base fast-forward still counts as a repeat.
handing H-14; midhand H-14 3; midhand H-14 3
git -C "$T/wt/H-14" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m wip
midhand H-14 3
check "DS-1087 AC1 a third Stage 3 handoff after a commit of its own spawns a fresh Stage 3 session rather than parking" '[ "$(field H-14 state)" = "\"running\"" ] && [ "$(field H-14 handoff_repeats)" = 0 ] && [ "$(spawned_for H-14 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-14 | tail -1 | grep -o "stage=[^ ]*")" = stage=3 ]'
q set H-14 state=done
# Its threshold was already raised once (#1951), so the repeat parks rather than raises.
handing H-15; q set H-15 handoff_pct=55; midhand H-15 3; midhand H-15 3
base=$(git -C "$T/repo" -c user.name=t -c user.email=t@example.com commit-tree -p main -m "base moved" "main^{tree}")
git -C "$T/repo" update-ref refs/heads/main "$base"; git -C "$T/repo" update-ref refs/remotes/origin/main "$base"
git -C "$T/wt/H-15" merge -q --ff-only main
midhand H-15 3
check "DS-1087 AC3 a third Stage 3 handoff whose only change is a base fast-forward parks as a repeat" '[ "$(field H-15 state)" = "\"parked\"" ] && field H-15 park.question | grep -qF "handed off partway through Stage 3 3 times in a row on context" && [ "$(spawned_for H-15 | wc -l | tr -d " ")" = 2 ]'
q set H-15 state=done
# Sessions that each commit their work in progress and hand off are bounded too: the sixth mid-stage
# handoff in a row at one stage parks, commits or none.
handing H-16; midhand H-16 3
for n in 2 3 4 5; do git -C "$T/wt/H-16" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "wip $n"; midhand H-16 3; done
check "DS-1087 a fifth Stage 3 handoff in a row, each after a commit of its own, still spawns" '[ "$(field H-16 state)" = "\"running\"" ] && [ "$(field H-16 handoff_repeats)" = 0 ] && [ "$(field H-16 handoff_mid_runs)" = 5 ] && [ "$(spawned_for H-16 | wc -l | tr -d " ")" = 5 ]'
git -C "$T/wt/H-16" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "wip 6"; midhand H-16 3
check "#1951 AC1 the sixth in a row, though committed, raises its threshold once from 30 to 55 and resumes at the stage" '[ "$(field H-16 state)" = "\"running\"" ] && [ "$(field H-16 handoff_pct)" = 55 ] && [ "$(field H-16 handoff_mid_runs)" = 1 ] && [ "$(spawned_for H-16 | tail -1 | grep -o "stage=[^ ]*")" = stage=3 ] && echo "$out" | grep -qF "would have parked it, so its handoff threshold is raised once, from 30% to 55%, and Stage 3 resumes instead"'
for n in 7 8 9 10 11; do git -C "$T/wt/H-16" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "wip $n"; midhand H-16 3; done
check "DS-1087 the sixth in a row after the raise parks though its session committed, spawning nothing" '[ "$(field H-16 state)" = "\"parked\"" ] && field H-16 park.question | grep -qF "handed off partway through Stage 3 6 times in a row on context" && field H-16 park.question | grep -qF "its sessions add commits but do not finish Stage 3" && [ "$(spawned_for H-16 | wc -l | tr -d " ")" = 10 ] && [ "$(field H-16 handoff_mid_runs)" = null ] && [ "$(field H-16 handoff_pct)" = 55 ]'
check "#1951 AC2 the ceiling park names resuming at Stage 3 with handoff_pct 80 before Stage 0" 'p=$(field H-16 park.question); grep -qF "Recommended: resume it at Stage 3 with a higher handoff threshold: queue.mjs set H-16 handoff_pct=80" <<< "$p" && [ "$(grep -bo "Recommended" <<< "$p" | cut -d: -f1)" -lt "$(grep -bo "from Stage 0" <<< "$p" | cut -d: -f1)" ]'
q set H-16 state=done
# #1951 AC3: three mid-stage handoffs at Stage 4b, each after commits landed on its branch that are not
# its sessions' own, raise the threshold once and resume at 4b; the same run after the raise parks,
# naming resume-at-stage first.
base4b(){ local b; b=$(git -C "$T/repo" -c user.name=t -c user.email=t@example.com commit-tree -p main -m "base $1" "main^{tree}"); git -C "$T/repo" update-ref refs/heads/main "$b"; git -C "$T/repo" update-ref refs/remotes/origin/main "$b"; git -C "$T/wt/H-17" merge -q --ff-only main; }
handing H-17; midhand H-17 4b; base4b 1; midhand H-17 4b; base4b 2; midhand H-17 4b
check "#1951 AC3 three mid-stage handoffs with commits at 4b raise once from 30 to 55, then resume at 4b" '[ "$(field H-17 state)" = "\"running\"" ] && [ "$(field H-17 handoff_pct)" = 55 ] && [ "$(field H-17 handoff_repeats)" = 0 ] && [ "$(spawned_for H-17 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-17 | tail -1 | grep -o "stage=[^ ]*")" = stage=4b ] && echo "$out" | grep -qF "H-17 handed off partway through Stage 4b on context (31% used; handoff-threshold 30): queued for a fresh session from Stage 4b; its run of handoffs partway through Stage 4b would have parked it, so its handoff threshold is raised once, from 30% to 55%, and Stage 4b resumes instead"'
check "#1951 AC3 the next session runs at 55" '[ "$(grep "^H-17 " "$T/pcts" | tail -1)" = "H-17 55" ]'
base4b 3; midhand H-17 4b; base4b 4; midhand H-17 4b
check "#1951 AC3 the same run after the raise parks, resume-at-stage first and Stage 0 second" '[ "$(field H-17 state)" = "\"parked\"" ] && [ "$(spawned_for H-17 | wc -l | tr -d " ")" = 4 ] && p=$(field H-17 park.question) && grep -qF "handed off partway through Stage 4b 3 times in a row on context" <<< "$p" && grep -qF "Recommended: resume it at Stage 4b with a higher handoff threshold: queue.mjs set H-17 handoff_pct=80, then queue.mjs requeue H-17. Or start it again from Stage 0, which discards the work on its branch and open PR" <<< "$p"'
q set H-17 state=done
# A ticket already at the raise cap parks naming the cap, with an interactive session recommended.
handing H-18; q set H-18 handoff_pct=80; midhand H-18 3; midhand H-18 3; midhand H-18 3
check "#1951 a ticket already at the cap parks saying so, recommending an interactive session before Stage 0" '[ "$(field H-18 state)" = "\"parked\"" ] && field H-18 park.question | grep -qF "Its handoff threshold is already at the cap (80%), so a higher one cannot help. Recommended: carry Stage 3 on in an interactive session in its worktree $T/wt/H-18. Or start it again from Stage 0"'
q set H-18 state=done

# #1680: a Stage 7 session is told to push and open its draft PR before any review round; after two
# Stage 7 handoffs with no new commit and no review verdict posted, the PR's head goes to a review try
# rather than a third Stage 7 session, and once that try finishes a Stage 8 session follows it.
handing H-20; hfile H-20 7 "typecheck: pass"; hlog H-20 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
out=$(node "$B/pass.mjs" 2>&1)
check "#1680 AC1 the Stage 7 briefing says to push and open the draft PR before any review round" 'brief H-20 | grep -qF "### Before any review round" && brief H-20 | grep -qF "open the draft PR (desk-pr) before you run any review round"'
h20=$(git -C "$T/wt/H-20" rev-parse HEAD)
printf '#!/bin/sh\ncase "$*" in *"pr view 77 "*) echo "{\\"state\\":\\"OPEN\\",\\"headRefOid\\":\\"%s\\",\\"headRefName\\":\\"fix/H-20\\",\\"reviews\\":[]}" ;; esac\nexit 0\n' "$h20" > "$T/stub/gh"
q set H-20 draft_pr=77
midhand H-20 7
check "#1680 AC3 the first empty Stage 7 handoff resumes Stage 7, its briefing naming the open PR" '[ "$(field H-20 handoff_stuck)" = 1 ] && [ "$(spawned_for H-20 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ] && brief H-20 | grep -qF "Your PR #77 is open on this branch"'
c20=$(field H-20 handoff_cost | tr -d '"')
midhand H-20 7
check "#1680 AC3 the review try keeps the ticket's cost so far, the handing-off session's included, through its spawn" 'awk -v a="$c20" -v b="$(field H-20 handoff_cost | tr -d "\"")" "BEGIN { exit !(a > 0 && b - a > 0.49 && b - a < 0.51) }"'
c20=$(field H-20 handoff_cost | tr -d '"')
check "#1680 AC3 the second sends PR #77's head to a review try, not a third Stage 7 session" 'echo "$out" | grep -qF "H-20 sent for PR #77 — review its head: its last 2 Stage 7 sessions handed off partway through on context" && [ "$(field H-20 fix.kind)" = "\"rereview\"" ] && [ "$(field H-20 handoff)" = null ] && [ "$(spawned_for H-20 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-20 | tail -1 | grep -o "stage=[^ ]*")" = stage= ]'
q set H-20 fix.then=8
hlog H-20 "AUTOPILOT_DONE: pr=77 jira=none"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "#1680 AC3 once the review try finishes, a Stage 8 session follows it rather than the ticket being done" 'echo "$out" | grep -qF "its review try on PR #77 is finished, and a fresh session from Stage 8 is queued for the tracker step" && [ "$(spawned_for H-20 | tail -1 | grep -o "stage=[^ ]*")" = stage=8 ] && [ "$(field H-20 fix.finished)" != null ] && [ "$(field H-20 result.pr)" = 77 ]'
check "#1680 AC3 its briefing starts it at Stage 8, with nothing left over from Stage 7" 'brief H-20 | grep -qF "## Handoff: this session starts at Stage 8" && ! brief H-20 | grep -qF "Left of Stage" && ! brief H-20 | grep -qF "### Before any review round"'
check "#1680 AC3 and the try's cost adds to the ticket's, not in place of it" 'awk -v a="$c20" -v b="$(field H-20 handoff_cost | tr -d "\"")" "BEGIN { exit !(b - a > 0.49 && b - a < 0.51) }"'
q set H-20 state=done
# With no PR to review, two empty Stage 7 handoffs stop Stage 7 all the same: a park, not a third session.
handing H-21; hfile H-21 7 "typecheck: pass"; hlog H-21 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
out=$(node "$B/pass.mjs" 2>&1)
midhand H-21 7; midhand H-21 7
check "#1680 AC3 two empty Stage 7 handoffs with no PR park, naming why, and spawn no third session" '[ "$(field H-21 state)" = "\"parked\"" ] && field H-21 park.question | grep -qF "handed off partway through Stage 7 2 times in a row with no new commit and no review verdict posted, and it has no open PR" && [ "$(spawned_for H-21 | wc -l | tr -d " ")" = 2 ]'
q set H-21 state=done
# A PR that could not be read is not one with no PR: Stage 7 resumes, rather than parking as if none.
handing H-22; hfile H-22 7 "typecheck: pass"; hlog H-22 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\ncase "$*" in *"pr view 78 "*) echo "HTTP 502: Bad Gateway" >&2; exit 1 ;; esac\nexit 0\n' > "$T/stub/gh"
q set H-22 draft_pr=78
midhand H-22 7; midhand H-22 7
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "#1680 AC3 two empty Stage 7 handoffs whose PR could not be read resume Stage 7, saying so, and do not park as if it had none" '[ "$(field H-22 state)" != "\"parked\"" ] && echo "$out" | grep -qF "but PR #78 could not be read" && [ "$(spawned_for H-22 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-22 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ]'
q set H-22 state=done
# #1762: a Stage 4b session with committed work is told to push and open its draft PR before any review
# seat; after two Stage 4b handoffs with no new commit, the PR it opened (found on its branch, not yet
# recorded on the ticket) goes to a review try, and once that try finishes a Stage 5 session carries on
# from its verdict.
handing H-23; git -C "$T/wt/H-23" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "feat: H-23"
hfile H-23 4b "typecheck: pass"; hlog H-23 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
out=$(node "$B/pass.mjs" 2>&1)
check "#1762 AC1 the Stage 4b briefing of a branch with commits says to push and open the draft PR before any review seat" 'brief H-23 | grep -qF "### Before any review round" && brief H-23 | grep -qF "open the draft PR (desk-pr) before you run any review seat" && [ "$(spawned_for H-23 | tail -1 | grep -o "stage=[^ ]*")" = stage=4b ]'
check "#1762 AC1 and that comes before the findings so far" 'b=$(brief H-23); [ "$(grep -n "### Before any review round" <<< "$b" | cut -d: -f1)" -lt "$(grep -n "### Self-review findings so far" <<< "$b" | cut -d: -f1)" ]'
h23=$(git -C "$T/wt/H-23" rev-parse HEAD)
printf '#!/bin/sh\ncase "$*" in *"pr list"*) echo "[{\\"number\\":79,\\"headRefName\\":\\"fix/H-23\\",\\"title\\":\\"fix: H-23 the widget\\",\\"isCrossRepository\\":false}]" ;; *"pr view 79 "*) echo "{\\"number\\":79,\\"state\\":\\"OPEN\\",\\"headRefOid\\":\\"%s\\",\\"headRefName\\":\\"fix/H-23\\",\\"isCrossRepository\\":false,\\"reviews\\":[]}" ;; esac\nexit 0\n' "$h23" > "$T/stub/gh"
midhand H-23 4b
check "#1762 AC3 the first empty Stage 4b handoff resumes Stage 4b, its briefing naming the PR to push to" '[ "$(field H-23 handoff_stuck)" = 1 ] && [ "$(spawned_for H-23 | tail -1 | grep -o "stage=[^ ]*")" = stage=4b ] && brief H-23 | grep -qF "Your PR #79 is open on this branch" && ! brief H-23 | grep -qF "no PR yet"'
midhand H-23 4b
check "#1762 AC3 the second sends the head of the PR on its branch to a review try, not a third Stage 4b session" 'echo "$out" | grep -qF "H-23 sent for PR #79 — review its head: its last 2 Stage 4b sessions handed off partway through on context" && [ "$(field H-23 fix.kind)" = "\"rereview\"" ] && [ "$(field H-23 fix.then)" = "\"5\"" ] && [ "$(field H-23 fix.replaces)" = "\"4b\"" ] && [ "$(field H-23 handoff)" = null ] && [ "$(spawned_for H-23 | wc -l | tr -d " ")" = 3 ] && [ "$(spawned_for H-23 | tail -1 | grep -o "stage=[^ ]*")" = stage= ]'
hlog H-23 "AUTOPILOT_DONE: pr=79 jira=none"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "#1762 AC3 once the review try finishes, a Stage 5 session carries on from its verdict rather than the ticket being done" 'echo "$out" | grep -qF "its review try on PR #79 is finished, and a fresh session from Stage 5 is queued to carry on from its verdict" && [ "$(spawned_for H-23 | tail -1 | grep -o "stage=[^ ]*")" = stage=5 ] && [ "$(field H-23 state)" != "\"done\"" ] && [ "$(field H-23 result.pr)" = 79 ]'
check "#1762 AC3 its briefing starts it at Stage 5 with the try's verdict among the findings, and nothing left over from Stage 4b" 'b=$(brief H-23); grep -qF "## Handoff: this session starts at Stage 5" <<< "$b" && grep -qF "review try on PR #79, in place of Stage 4b: " <<< "$b" && grep -qF "Carry on from this verdict" <<< "$b" && ! grep -qF "Left of Stage" <<< "$b" && ! grep -qF "### Before any review round" <<< "$b"'
q set H-23 state=done
# DS-2124: another author's PR for the ticket, on a branch of its own, opened while the worker built: the
# pass finds it at the handoff, and the next session is told of it by number and not to push.
handing H-24; git -C "$T/wt/H-24" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "feat: H-24"
hfile H-24 4b "typecheck: pass"; hlog H-24 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
printf '#!/bin/sh\ncase "$*" in *"pr list"*) echo "[{\\"number\\":80,\\"headRefName\\":\\"grace/widget\\",\\"title\\":\\"fix: H-24 the widget\\",\\"isCrossRepository\\":false,\\"author\\":{\\"login\\":\\"grace\\",\\"is_bot\\":false}}]" ;; esac\nexit 0\n' > "$T/stub/gh"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2124 AC1/AC3 the Stage 4b briefing names another author's PR found at the handoff, and says not to push" '[ "$(spawned_for H-24 | tail -1 | grep -o "stage=[^ ]*")" = stage=4b ] && brief H-24 | grep -qF "PR #80 by grace is open and names H-24. Do not push, and do not open a PR." && ! brief H-24 | grep -qF "### Before any review round"'
# A search GitHub does not answer is briefed as failed, never as no PR.
hfile H-24 7 "typecheck: pass"; hlog H-24 "$(printf 'AUTOPILOT_STAGE: 6/9 hygiene\nAUTOPILOT_HANDOFF: 7')"
printf '#!/bin/sh\ncase "$*" in *"pr list"*) echo "HTTP 502: Bad Gateway" >&2; exit 1 ;; esac\nexit 0\n' > "$T/stub/gh"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "DS-2124 AC6 the Stage 7 briefing says the search failed, and that it is no proof there is none" '[ "$(spawned_for H-24 | tail -1 | grep -o "stage=[^ ]*")" = stage=7 ] && brief H-24 | grep -qF "The pass could not search the open PRs for H-24" && brief H-24 | grep -qF "That is not proof there is none."'
q set H-24 state=done

# DS-593: a hand-written briefing with a raw TAB in a string, and one that is not JSON at all.
handing H-8; printf '{"ticket":"H-8","criteria":["AC1: the widget saves"],"lane":"A","verification":["typecheck:\tpass"]}' > "$T/state-h/handoffs/H-8.json"
hlog H-8 "AUTOPILOT_HANDOFF: 7"
handing H-9; printf '{"ticket": "H-9", criteria: [' > "$T/state-h/handoffs/H-9.json"
hlog H-9 "AUTOPILOT_HANDOFF: 7"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-593 AC1 a briefing with a raw tab spawns the Stage 7 session, parking nothing" 'spawned_for H-8 | grep -q "stage=7 " && [ "$(field H-8 state)" = "\"running\"" ]'
check "DS-593 AC1 and its briefing holds the verification line" 'brief H-8 | grep -qF -- "- typecheck:$(printf "\t")pass"'
check "DS-593 AC2 a briefing that is not JSON spawns the next stage, parking nothing" 'spawned_for H-9 | grep -q "stage=7 " && [ "$(field H-9 state)" = "\"running\"" ]'
check "DS-593 AC2 its briefing tells the session to read the criteria from the ticket" 'brief H-9 | grep -qF "read them from H-9 at the start of Stage 7"'
check "DS-593 AC2 the report names the unreadable file, kept aside" 'echo "$out" | grep -qF "H-9: its handoff briefing $T/state-h/handoffs/H-9.json is not JSON" && echo "$out" | grep -qF "kept as $T/state-h/handoffs/H-9.json.unreadable" && [ -f "$T/state-h/handoffs/H-9.json.unreadable" ]'
q set H-8 state=done; q set H-9 state=done

# AC5: a handoff briefing over the cap is cut to it with the note, and the answer after it survives.
handing H-4; hfile H-4 4b "$(node -e 'process.stdout.write("v".repeat(70000))')"; echo "keep the H-4 answer" > "$T/state-h/answers/H-4.txt"
hlog H-4 "AUTOPILOT_HANDOFF: 4b"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC5 an oversized handoff briefing is cut to the cap with a note saying so" 'spawned_for H-4 | grep -q "stage=4b" && [ "$(brief H-4 | wc -c | tr -d " ")" -le 60100 ] && brief H-4 | grep -qF "[briefing truncated to stay under the argv limit]"'
check "DS-155 AC5 and the cut never drops the binding answer" 'brief H-4 | grep -q "keep the H-4 answer"'

# AC7: the batch report's row adds every session's tokens and cost.
all_done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-155 AC7 the batch report's row for a ticket whose sessions handed off counts every session's run and cost" 'echo "$out" | grep -qE "^  H-1 +4 .* \\\$2\.00 "'

# ---- DS-156: a requeue after a park at Stage 3 or later resumes that round ------------------------
# Each ticket parks in a real worktree on its branch; the requeue's spawn is read one ticket at a time.
git -C "$T/repo" update-ref refs/remotes/origin/main main
parking(){ handing "$1"; q set "$1" stage=0/9; hlog "$1" "$(printf 'AUTOPILOT_STAGE: %s\nAUTOPILOT_PARK: %s' "$2" "$3")"; }
resumefile(){ mkdir -p "$T/wt/$1/.claude"; printf '{"ticket":"%s","branch":"%s"}' "$1" "$2" > "$T/wt/$1/.claude/desk-ticket-$1.json"; }
stateresume(){ mkdir -p "$DESK_AUTOPILOT_STATE/resume"; printf '{"ticket":"%s","branch":"%s"}' "$1" "$2" > "$DESK_AUTOPILOT_STATE/resume/$1.json"; }
respawn(){ q requeue "$1"; out=$(node "$B/pass.mjs" 2>&1); }
parking R-1 "4/9 verify" "which colour does the badge take?"
git -C "$T/wt/R-1" commit -q --allow-empty -m "feat: R-1 the badge"; resumefile R-1 fix/R-1
parking R-2 "2/9 understand" "is the badge in scope?"
parking R-3 "5/9 evidence" "which page shows it?"; resumefile R-3 fix/R-3-old
parking R-4 "4/9 verify" "which size?"
parking R-5 "6/9 hygiene" "which reviewer?"
parking R-6 "4/9 verify" "which border?"; stateresume R-6 fix/R-6-old
# issue-1955: R-7's and R-8's sessions started at their handoffs to Stage 4b, finished it, and parked at
# Stage 5. R-8's resume file is for another branch, so its round cannot be resumed.
parking R-7 "5/9 evidence" "which test sign-in does the portal app use?"; q set R-7 handoff_stage=4b handoff_cost=1.25
parking R-8 "5/9 evidence" "which page shows the badge?"; q set R-8 handoff_stage=4b; resumefile R-8 fix/R-8-old
out=$(node "$B/pass.mjs" 2>&1)
check "DS-156 a worker's park records the stage its round reached and its question" '[ "$(field R-1 state)" = "\"parked\"" ] && [ "$(field R-1 last_round.stage)" = "\"4/9\"" ] && [ "$(field R-1 last_round.question)" = "\"which colour does the badge take?\"" ]'
node "$B/answer.mjs" R-1 "green, as on the cards" >/dev/null 2>&1
respawn R-1
check "DS-156 AC1 the respawn's briefing holds the last round: the stage, the park question and its answer, the branch and its commits" 'b=$(brief R-1); for s in "## Last round: this session resumes at Stage 4" "which colour does the badge take?" "- green, as on the cards" "\`fix/R-1\` in $T/wt/R-1" "feat: R-1 the badge"; do grep -qF -- "$s" <<< "$b" || exit 1; done'
check "DS-156 AC2 with a resume file on its branch, the worker starts at the stage the summary names" 'spawned_for R-1 | grep -q "^R-1 [0-9a-f-]* stage=4 branch=fix/R-1 " && [ "$(field R-1 stage)" = 4 ] && [ "$(field R-1 last_round)" = null ] && echo "$out" | grep -q "R-1 .*resumed at Stage 4, where its last round parked"'
check "DS-156 a resumed round keeps the sibling notes" 'brief R-1 | grep -q "SIBLING-NOTE"'
check "DS-339 the resumed round names the resume file it checked" 'brief R-1 | grep -qF "read your resume file $T/wt/R-1/.claude/desk-ticket-R-1.json where there is one"'
q set R-1 state=done
respawn R-5
check "DS-156 AC2 a worktree on its branch with no resume file resumes too" 'spawned_for R-5 | grep -q "stage=6 " && brief R-5 | grep -qF "## Last round: this session resumes at Stage 6"'
check "DS-339 with no resume file, the resumed round names the worker's in the state dir" 'brief R-5 | grep -qF "read your resume file $DESK_AUTOPILOT_STATE/resume/R-5.json where there is one"'
q set R-5 state=done
# R-2's round carries notes far over the cap, and an answer.
cp "$T/state-h/batch-notes.md" "$T/notes.keep"
node -e 'let s = "# Batch notes\n\n## MEMORY — mandatory\n\nHEADER-RULE cap the runner\n\n"; for (let i = 1; i <= 600; i++) s += `- [X-${i}] NOTE-${i} a helper a sibling found, padded to a realistic length\n`; process.stdout.write(s)' > "$T/state-h/batch-notes.md"
node "$B/answer.mjs" R-2 "the badge is in scope" >/dev/null 2>&1
respawn R-2
check "DS-156 AC3 a round that parked before Stage 3 starts at Stage 0 with no last-round summary" 'spawned_for R-2 | grep -q "stage= " && [ "$(field R-2 stage)" = "\"0/9\"" ] && ! brief R-2 | grep -q "## Last round"'
notes_block(){ brief "$1" | sed -n '/^## What sibling workers/,$p'; }
check "DS-362 AC1 notes over the cap: the briefing's sibling-notes block is within it" '[ "$(notes_block R-2 | wc -c | tr -d " ")" -le 16000 ]'
check "DS-362 AC2 the cut block keeps the header and the newest note, drops the oldest, and names the full file" 'b=$(notes_block R-2); grep -q "^## MEMORY" <<< "$b" && grep -q "HEADER-RULE" <<< "$b" && grep -q "NOTE-600 " <<< "$b" && ! grep -q "NOTE-1 " <<< "$b" && grep -qF "every note is in batch-notes.md in the batch" <<< "$b" && grep -qF "(desk-env paths prints it as DESK_STATE): grep it" <<< "$b"'
check "DS-362 AC4 the cut keeps the binding answer" 'brief R-2 | grep -q "the badge is in scope"'
# The same round again, with the state directory under a 200-character TMPDIR.
L="$T/$(printf '%*s' $((199 - ${#T})) '' | tr ' ' d)"; mkdir -p "$L"; ln -s "$T/state-h" "$L/state-h"
export DESK_AUTOPILOT_STATE="$L/state-h"; respawn R-2; export DESK_AUTOPILOT_STATE="$T/state-h"
check "issue-1833 AC2 DS-362 AC1 and AC2 hold with the state directory under a 200-character TMPDIR" '[ "${#L}" -eq 200 ] && [ "$(notes_block R-2 | wc -c | tr -d " ")" -le 16000 ] && b=$(notes_block R-2) && grep -q "NOTE-600 " <<< "$b" && ! grep -q "NOTE-1 " <<< "$b" && grep -qF "(desk-env paths prints it as DESK_STATE): grep it" <<< "$b"'
cp "$T/notes.keep" "$T/state-h/batch-notes.md"
q set R-2 state=done
respawn R-3
check "DS-156 AC4 a resume file on another branch starts at Stage 0, and the first stage line it is given says why" 'spawned_for R-3 | grep -q "stage= " && brief R-3 | grep -qF "AUTOPILOT_STAGE: 0/9 triage (not resumed from Stage 5: its resume file is for branch fix/R-3-old, not the queue'"'"'s fix/R-3)" && echo "$out" | grep -q "R-3 .*from Stage 0 (not resumed from Stage 5"'
q set R-3 state=done
git -C "$T/repo" worktree remove --force "$T/wt/R-4"
respawn R-4
check "DS-156 AC5 a requeue that removed the worktree has no last-round summary, and starts at Stage 0" 'spawned_for R-4 | grep -q "stage= " && ! brief R-4 | grep -q "## Last round"'
q set R-4 state=done
respawn R-6
check "DS-339 AC2 a worker's resume file in the state dir on another branch starts at Stage 0, saying why" 'spawned_for R-6 | grep -q "stage= " && brief R-6 | grep -qF "its resume file is for branch fix/R-6-old, not the queue'"'"'s fix/R-6"'
check "DS-339 the not-resumed briefing names the state-dir file it rejected" 'brief R-6 | grep -qF "do not resume from its resume file $DESK_AUTOPILOT_STATE/resume/R-6.json"'
check "DS-339 a round started at Stage 0 moves the stale state-dir resume file aside" '[ ! -e "$DESK_AUTOPILOT_STATE/resume/R-6.json" ] && [ -f "$DESK_AUTOPILOT_STATE/resume/R-6.json.old" ]'
q set R-6 state=done
check "issue-1955 AC1 a park at Stage 5 after a handoff to 4b records Stage 5 on the ticket" '[ "$(field R-7 state)" = "\"parked\"" ] && [ "$(field R-7 last_round.stage)" = "\"5/9\"" ]'
handoff1955(){ printf '{"ticket":"%s","criteria":["AC1: the badge shows"],"lane":"A","verification":["tests: pass"]}' "$1" > "$T/state-h/handoffs/$1.json"; }
handoff1955 R-7; rq=$(node "$B/queue.mjs" requeue R-7 2>&1); out=$(node "$B/pass.mjs" 2>&1)
check "issue-1955 AC3 a ticket handed off at 4b and parked at 5 resumes at 5 on a plain requeue, not at 4b" \
  'echo "$rq" | grep -qF "it resumes at Stage 5, where its last round parked, not at Stage 4b, where its handoff began" && spawned_for R-7 | grep -q "^R-7 [0-9a-f-]* stage=5 branch=fix/R-7 " && echo "$out" | grep -qF "R-7 fresh session from Stage 5 (handed off at Stage 4b; resumed at Stage 5, where its last round parked)"'
check "issue-1955 the resumed round's briefing keeps its handoff, then the round it resumes" \
  'b=$(brief R-7); for s in "## Handoff: this session starts at Stage 5" "AC1: the badge shows" "## Last round: this session resumes at Stage 5" "which test sign-in does the portal app use?"; do grep -qF -- "$s" <<< "$b" || exit 1; done'
check "issue-1955 the resumed round keeps the cost of the sessions before its handoff" '[ "$(field R-7 handoff_cost | tr -d "\"")" = 1.25 ]'
q set R-7 state=done
handoff1955 R-8; rq=$(node "$B/queue.mjs" requeue R-8 2>&1); out=$(node "$B/pass.mjs" 2>&1)
check "issue-1955 a round past its handoff that cannot be resumed starts at the handoff's stage, saying why" \
  'spawned_for R-8 | grep -q "^R-8 [0-9a-f-]* stage=4b " && echo "$out" | grep -qF "R-8 fresh session from Stage 4b (handed off at Stage 4b; not resumed at Stage 5, where its last round parked: its resume file is for branch fix/R-8-old" && brief R-8 | grep -qF "## Handoff: this session starts at Stage 4b" && ! brief R-8 | grep -q "## Last round"'
q set R-8 state=done

# ---- a handoff starts one session, and another only on a recorded retry ---------------------------------
spawns_of(){ spawned_for "$1" | wc -l | tr -d " "; }
handing U-1; hfile U-1 4b "typecheck: pass"; hlog U-1 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2123 AC5 a new handoff with no DONE starts the next stage, and is recorded used by that session" \
  '[ "$(spawns_of U-1)" = 1 ] && [ "$(field U-1 state)" = "\"running\"" ] && [ "$(field U-1 handoff_used.stage)" = "\"4b\"" ] && [ "$(field U-1 handoff_used.session)" = "$(field U-1 session_id)" ]'
u1=$(field U-1 session_id | tr -d '"'); q set U-1 state=triaged handoff=pending session_id=null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2123 AC4 the same handoff pending again with no retry recorded starts nothing, and parks naming the session it started" \
  '[ -n "$u1" ] && [ "$(spawns_of U-1)" = 1 ] && [ "$(field U-1 state)" = "\"parked\"" ] && [ "$(field U-1 handoff)" = null ] && field U-1 park.question | grep -qF "handoff to Stage 4b: it already started session $u1 at "'
node "$B/queue.mjs" requeue U-1 >/dev/null 2>&1
check "DS-2123 AC4 a requeue records the retry and why" '[ "$(field U-1 handoff)" = "\"pending\"" ] && field U-1 handoff_retry.why | grep -qF "it already started session $u1"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2123 AC4 which starts one more session, and is spent by it" \
  '[ "$(spawns_of U-1)" = 2 ] && [ "$(field U-1 handoff_retry)" = null ] && [ "$(field U-1 handoff_used.session)" = "$(field U-1 session_id)" ] && [ "$(field U-1 session_id)" != "\"$u1\"" ]'
q set U-1 state=done

# U-2 started from its Stage 4 handoff and stopped short there, its PR open with no review.
handing U-2; hfile U-2 4 "typecheck: pass"; q set U-2 handoff_stage=4 'handoff_used={"stage":"4","session":"old-U-2","at":"2026-12-30T02:12:47Z"}'
printf '#!/bin/sh\ncase "$*" in *"pr view 4490 "*) echo "{\\"headRefName\\":\\"fix/U-2\\",\\"state\\":\\"OPEN\\",\\"isDraft\\":true}" ;; esac\nexit 0\n' > "$T/stub/gh"
hlog U-2 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_DONE: pr=4490 jira=In Progress')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2123 AC3 a DONE sent back for stopping short restarts Stage 4 once, its stop row a recorded retry and not done" \
  '[ "$(spawns_of U-2)" = 1 ] && jq -se "map(select(.session == \"old-U-2\")) | length == 1 and .[0].class == \"failed\" and .[0].marker == \"AUTOPILOT_DONE\" and .[0].host_action == \"start-stage-4\" and .[0].retry == \"stopped_short\"" "$T/state-h/workers/U-2.stops.jsonl" >/dev/null'
q set U-2 state=done

# A handoff partway through Stage 4, whose session finds the review already posted
# clean on its PR, finishes the stage and prints DONE.
DC=$DESK_CONFIG; config_r; fr_gh; export DESK_CONFIG="$T/config-r.md"
handing U-3; midfile U-3 4; hlog U-3 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4')"
out=$(node "$B/pass.mjs" 2>&1); u3=$(field U-3 session_id | tr -d '"'); before=$(spawns_of U-3)
uh=$(git -C "$T/wt/U-3" rev-parse HEAD); frx 3240 "$uh" "$uh" "p0=0 p1=0 p2=0"
hlog U-3 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_DONE: pr=3240 jira=In Progress')"
out=$(node "$B/pass.mjs" 2>&1; node "$B/pass.mjs" 2>&1)
check "DS-2123 AC2 AC6 DS-2114's sequence: the DONE clears the used handoff, the ticket is done, and no new session starts" \
  '[ "$before" = 1 ] && [ "$(spawns_of U-3)" = 1 ] && [ "$(field U-3 state)" = "\"done\"" ] && [ "$(for f in handoff handoff_stage handoff_used handoff_retry; do field U-3 $f; done | sort -u)" = null ]'
check "DS-2123 AC3 its stop row is done, and starts no stage" \
  'jq -se --arg s "$u3" "map(select(.session == \$s)) | length == 1 and .[0].class == \"done\" and .[0].host_action == \"record-done\"" "$T/state-h/workers/U-3.stops.jsonl" >/dev/null'
q set U-3 state=done
export DESK_CONFIG="$DC"; printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"

# ---- DS-1641: a worker that says DONE short of Stage 7, its PR open, goes back the same pass ---------
# D-1 is SV-5570's shape: its worker printed DONE at Stage 4 naming its draft PR #4489, open on GitHub.
printf '#!/bin/sh\ncase "$*" in *"pr view 4489 "*) echo "{\\"headRefName\\":\\"fix/D-1\\",\\"state\\":\\"OPEN\\",\\"isDraft\\":true}" ;; esac\nexit 0\n' > "$T/stub/gh"
stopshort(){ hlog D-1 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_DONE: pr=4489 jira=In Development')"; }
handing D-1; stopshort
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1641 AC1 AC3 a DONE at Stage 4 on its open draft PR is not recorded done: the same pass starts a worker resuming at Stage 4" \
  'spawned_for D-1 | grep -q "^D-1 [0-9a-f-]* stage=4 branch=fix/D-1 " && [ "$(field D-1 state)" = "\"running\"" ] && [ "$(field D-1 result)" = null ] && echo "$out" | grep -qF "D-1: STOPPED SHORT — its worker finished at Stage 4/9 with PR #4489 still open, before Stage 7" && echo "$out" | grep -qF "sent back to a worker that resumes at Stage 4"'
check "DS-1641 its briefing resumes the round at Stage 4 and says why" 'b=$(brief D-1); grep -qF "## Last round: this session resumes at Stage 4" <<< "$b" && grep -qF "STOPPED SHORT" <<< "$b" && grep -qF "finishing only once its PR'"'"'s review is posted" <<< "$b"'
stopshort; q set D-1 session_id=old-D-1b
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1641 AC1 a worker sent back that stops short at the same stage again is parked with the reason, not sent back twice" \
  '[ "$(field D-1 state)" = "\"parked\"" ] && field D-1 park.question | grep -qF "not sent back again, as the worker sent back to Stage 4 stopped short there too" && [ "$(spawned_for D-1 | wc -l | tr -d " ")" = 1 ]'
# What needs-you lists for this queue, its repo found under a scratch config root.
listed(){ local r="$T/desk/repos/acme__widgets" s="$HOME/.desk-autopilot/acme__widgets/orchestrators"; mkdir -p "$r" "$s" "$T/cfg/repos/acme__widgets"
  cp "$DESK_QUEUE" "$r/queue.json"; cp "$DESK_CONFIG" "$T/cfg/repos/acme__widgets/config.md"
  printf '{"queue":"%s","batch":"h","pid":1,"at":"%s"}\n' "$r/queue.json" "$(ago 0)" > "$s/q.json"
  env -u DESK_CONFIG -u DESK_QUEUE -u DESK_AUTOPILOT_STATE DESK_CONFIG_ROOT="$T/cfg" node "$B/needs-you.mjs" list 2>&1; }
check "DS-2118 needs-you lists a ticket parked as stopped short" 'listed | grep -q "D-1.*STOPPED SHORT"'
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
q set D-1 state=done

# ---- the same DONE with its PR's verdict clean at its head is finished: no session goes back ---
# D-2 started from its Stage 4 handoff, and its worker printed DONE naming PR #3240, which an earlier
# session's review found clean at the head its worktree is at, leaving that review's scratch file. D-3 is
# the same on PR #3241, which conflicts with main; neither ticket has a PR recorded.
DC=$DESK_CONFIG; config_r; fr_gh
node -e 'const [f, to] = process.argv.slice(1), fs = require("fs"); fs.writeFileSync(to, fs.readFileSync(f, "utf8").replace("| `pr-ready`", "| `pr-conflict-unreviewed` | Resolve an unreviewed conflict | `yes` | `yes` |\n| `pr-ready`"))' "$T/config-r.md" "$T/config-d.md"
export DESK_CONFIG="$T/config-d.md"
for k in 2 3; do
  handing "D-$k"; hfile "D-$k" 4 "typecheck: pass"; q set "D-$k" handoff_stage=4
  dh=$(git -C "$T/wt/D-$k" rev-parse HEAD); frx "$((3238 + k))" "$dh" "$dh" "p0=0 p1=0 p2=0"
  hlog "D-$k" "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_DONE: pr=%s jira=In Progress' "$((3238 + k))")"
done
echo '{}' > "$T/wt/D-2/desk-review-results-1111111-a1.json"
jq -c '.mergeable = "CONFLICTING" | .mergeStateStatus = "DIRTY"' "$T/fr/3241.json" > "$T/fr/3241.new" && mv "$T/fr/3241.new" "$T/fr/3241.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2118 AC1 a DONE at Stage 4 on a PR clean at its head is recorded done at the PR stage, its handoff cleared, and no session starts" \
  '[ "$(field D-2 state)" = "\"done\"" ] && [ "$(field D-2 stage)" = "\"7/9\"" ] && [ "$(field D-2 handoff)" = null ] && [ "$(field D-2 handoff_stage)" = null ] && [ "$(field D-2 result.pr)" = 3240 ] && ! spawned_for D-2'
check "DS-2118 AC4 its stop row, class done from AUTOPILOT_DONE, says record-done, not start-stage-4" \
  'jq -e ".session == \"old-D-2\" and .stop.class == \"done\" and .stop.marker == \"AUTOPILOT_DONE\" and .stop.host_action == \"record-done\"" "$T/state-h/workers/D-2.exit.json" >/dev/null'
check "DS-2118 AC2 the pass and needs-you raise no stopped-short item for it" '! grep -q "STOPPED SHORT" <<< "$out" && l=$(listed) && [ -n "$l" ] && ! grep -q "STOPPED SHORT" <<< "$l"'
check "DS-2118 one in conflict with its base goes to a conflict fix try on the PR it named, though the ticket had none recorded" \
  '[ "$(field D-3 fix.kind)" = "\"conflict\"" ] && [ "$(field D-3 fix.pr)" = 3241 ] && [ "$(field D-3 park)" = null ] && [ "$(field D-3 fix_tries | jq length)" = 1 ]'
q set D-2 state=done; q set D-3 state=done
export DESK_CONFIG="$DC"; printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"

# ---- #1465: a requeue after the ticket file's Decisions change restarts at Stage 3 ---------------
# Each ticket has a PR, opened 2026-11-01 with no desk review, and a ticket file. Q-1 and Q-2 handed off
# to Stage 7 and parked there; Q-3 parked at Stage 5. Q-2's only entry predates the PR.
mkdir -p "$T/state-h/tickets"
decided(){ printf '# %s\n\n## Decisions\n* %s ben: %s\n' "$1" "$2" "$3" > "$T/state-h/tickets/$1.md"; }
printf '#!/bin/sh\ncase "$*" in *createdAt,reviews*) echo "{\\"createdAt\\":\\"2026-11-01T09:00:00Z\\",\\"reviews\\":[]}" ;; esac\nexit 0\n' > "$T/stub/gh"
for k in Q-1 Q-2; do handing "$k"; hfile "$k" 7 "typecheck: pass"; q set "$k" handoff_stage=7 result.pr=61; q park "$k" "which reviewer?"; done
decided Q-1 2026-11-24 "widen it to the list page"; decided Q-2 2026-10-20 "the badge is green"
respawn Q-1
check "#1465 AC1 a handed-off ticket whose Decisions gained an entry after its PR's last review restarts at Stage 3" 'spawned_for Q-1 | grep -q "stage=3 " && [ "$(field Q-1 stage)" = 3 ] && echo "$out" | grep -qF "Q-1 fresh session from Stage 3 (handed off at Stage 7; restarted at Stage 3: 1 Decisions entry dated after PR #61'"'"'s last review"'
check "#1465 AC1 its briefing lists the new entry ahead of the handoff, and says to start at Stage 3" 'b=$(brief Q-1); grep -qF "## New decisions since PR #61'"'"'s last review: this session starts at Stage 3" <<< "$b" && grep -qxF -- "- 2026-11-24 ben: widen it to the list page" <<< "$b" && grep -qF "## Handoff: this session starts at Stage 7" <<< "$b"'
check "#1465 AC2 the briefing has the worker check the branch first and name the commit that meets it" 'brief Q-1 | grep -qF "Where a commit on it already meets a decision, say so, naming that commit and the decision"'
check "#1465 the restart records when it was delivered" 'field Q-1 decisions_seen | grep -qE "^\"20[0-9]{2}-"'
hfile Q-1 4b "typecheck: pass"; hlog Q-1 "$(printf 'AUTOPILOT_STAGE: 4/9 verify\nAUTOPILOT_HANDOFF: 4b')"
out=$(node "$B/pass.mjs" 2>&1)
check "#1465 the restarted session's own handoff goes on to Stage 4b, not back to Stage 3" '[ "$(spawned_for Q-1 | tail -1 | grep -o "stage=[^ ]*")" = stage=4b ] && ! brief Q-1 | grep -q "## New decisions"'
q set Q-1 state=done
respawn Q-2
check "#1465 AC3 a requeue with no Decisions change resumes at the stage its handoff named" 'spawned_for Q-2 | grep -q "stage=7 " && ! brief Q-2 | grep -q "## New decisions"'
q set Q-2 state=done
parking Q-3 "5/9 evidence" "which page shows it?"
out=$(node "$B/pass.mjs" 2>&1)
q set Q-3 result.pr=63; decided Q-3 2026-11-24 "and the empty state"
respawn Q-3
check "#1465 AC1 a requeue resuming its last round restarts at Stage 3, keeping the round's summary" 'spawned_for Q-3 | grep -q "stage=3 " && brief Q-3 | grep -qF "## New decisions since PR #63" && brief Q-3 | grep -qF "## Last round: this session resumes at Stage 5" && echo "$out" | grep -q "Q-3 .*restarted at Stage 3"'
q set Q-3 state=done
parking Q-4 "5/9 evidence" "which page shows it?"
out=$(node "$B/pass.mjs" 2>&1)
q set Q-4 result.pr=64; decided Q-4 2026-11-24 "and the empty state"; stateresume Q-4 fix/Q-4-old
respawn Q-4
check "#1465 a restart whose resume file is for another branch starts at Stage 0 with the entries, and moves that file aside" 'spawned_for Q-4 | grep -q "stage= " && brief Q-4 | grep -qF "## New decisions since PR #64'"'"'s last review: this session starts at Stage 0" && brief Q-4 | grep -qF "do not resume from its resume file" && [ -f "$DESK_AUTOPILOT_STATE/resume/Q-4.json.old" ] && echo "$out" | grep -q "Q-4 .*restarted at Stage 0"'
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
for k in Q-1 Q-2 Q-3 Q-4; do q set "$k" state=done; done

# ---- #1483: a GitHub issue's ticket file is refreshed from the issue before its worker spawns -------
# With no tracker, issue-<n> is a GitHub issue. The gh stub answers each issue's updated time from
# $T/issue-<n>.updated and its text from $T/issue-<n>.json, and logs every call.
cp "$T/config.md" "$T/config.keep"
printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n' >> "$T/config.md"
GH_CALLS="$T/gh-calls"; : > "$GH_CALLS"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$GH_CALLS"
case "\$*" in
  "issue view "*" --json updatedAt --jq .updatedAt") cat "$T/issue-\$3.updated" ;;
  "issue view "*" --json title,body,comments,updatedAt") cat "$T/issue-\$3.json" ;;
  *createdAt,reviews*) echo '{"createdAt":"2026-11-01T09:00:00Z","reviews":[]}' ;;
esac
exit 0
EOF
admitted(){ printf '# %s\n\nSource: GitHub issue acme/widgets#%s\n\nBadge on the card\n\n## Acceptance criteria\n- AC1: the badge shows on the card\n' "$1" "${1#issue-}" > "$T/state-h/tickets/$1.md"; touch -t 202611010000 "$T/state-h/tickets/$1.md"; }
gh_issue(){ echo "$2" > "$T/issue-$1.updated"; jq -cn --arg u "$2" --arg b "$3" --arg c "${4:-}" '{title: "Badge on the card", body: $b, updatedAt: $u, comments: (if $c == "" then [] else [{author: {login: "ben"}, createdAt: $u, body: $c}] end)}' > "$T/issue-$1.json"; }
same_body=$'## Acceptance criteria\n- AC1: the badge shows on the card'
admitted issue-71; gh_issue 71 2026-11-20T10:00:00Z "$same_body" "Also: AC2 the badge shows on the list page."
q add issue-71; q set issue-71 state=triaged lane=A branch=fix/issue-71
out=$(node "$B/pass.mjs" 2>&1)
check "#1483 AC1 a fresh spawn refreshes the ticket file from an issue changed since admission" 'spawned_for issue-71 >/dev/null && grep -qF "Also: AC2 the badge shows on the list page." "$T/state-h/tickets/issue-71.md" && grep -qF "## Comments" "$T/state-h/tickets/issue-71.md"'
check "#1483 AC1 the refresh is recorded on the queue and the spawn line" '[ "$(field issue-71 issue_read)" = "\"2026-11-20T10:00:00Z\"" ] && echo "$out" | grep -q "issue-71 .*ticket file refreshed from issue #71, updated 2026-11-20T10:00:00Z"'
check "#1483 with no PR open, the refresh writes no Decisions entry" '! grep -q "^## Decisions" "$T/state-h/tickets/issue-71.md"'
q set issue-71 state=done
printf '# issue-72\n\nSource: GitHub issue acme/widgets#72\n\nBadge on the card\n\n%s\n' "$same_body" > "$T/state-h/tickets/issue-72.md"
cp "$T/state-h/tickets/issue-72.md" "$T/issue-72.before"
gh_issue 72 2026-11-01T10:00:00Z "$same_body"
q add issue-72; q set issue-72 state=triaged lane=A branch=fix/issue-72
: > "$GH_CALLS"; out=$(node "$B/pass.mjs" 2>&1)
check "#1483 AC3 an issue unchanged since admission costs one updated-time read, and the file is left alone" 'spawned_for issue-72 >/dev/null && [ "$(grep -c "^issue view 72 " "$GH_CALLS")" = 1 ] && grep -q "^issue view 72 .*--json updatedAt --jq .updatedAt$" "$GH_CALLS" && diff -q "$T/issue-72.before" "$T/state-h/tickets/issue-72.md" >/dev/null && [ "$(field issue-72 issue_read)" = null ]'
q set issue-72 state=done
handing issue-73; hfile issue-73 7 "typecheck: pass"; q set issue-73 handoff_stage=7 result.pr=61; q park issue-73 "which reviewer?"
admitted issue-73; gh_issue 73 2026-11-20T10:00:00Z $'## Acceptance criteria\n- AC1: the badge shows on the card and the list'
respawn issue-73
check "#1483 AC2 a criterion changed with a PR open writes a dated Decisions entry naming it" 'grep -qF "desk pass: issue #73 changed after PR #61 was opened" "$T/state-h/tickets/issue-73.md" && grep -qF "the badge shows on the card and the list" "$T/state-h/tickets/issue-73.md"'
check "#1483 AC2 the handed-off worker restarts at Stage 3 to build and re-review it, not at Stage 7" 'spawned_for issue-73 | grep -q "stage=3 " && brief issue-73 | grep -qF "## New decisions since PR #61" && brief issue-73 | grep -qF "Build and re-review it before taking the PR as done" && echo "$out" | grep -q "issue-73 fresh session from Stage 3 .*refreshed from issue #73"'
q set issue-73 state=done
# A spawn that does not start after the refresh: the stub refuses a ticket named in $T/refuse-spawn,
# and records each resume prompt in $T/resume-prompt-<key>.
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.h"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
if grep -qx "\$1" "$T/refuse-spawn"; then echo "no slot for \$1"; exit 1; fi
printf '%s\n' "\${AUTOPILOT_RESUME:-}" > "$T/resume-prompt-\$1"
echo "\$1 \$3 stage=\${AUTOPILOT_START_STAGE:-} branch=\${AUTOPILOT_BRANCH:-} brief=\${4:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"
EOF
echo issue-74 > "$T/refuse-spawn"
admitted issue-74; gh_issue 74 2026-11-20T10:00:00Z "$same_body" "Also: AC2 the badge shows on the list page."
q add issue-74; q set issue-74 state=triaged lane=A branch=fix/issue-74
out=$(node "$B/pass.mjs" 2>&1)
check "#1483 a refresh whose spawn does not start keeps what it changed for the next spawn" '! spawned_for issue-74 && field issue-74 issue_refresh.what | grep -qF "new or edited comments: ben at 2026-11-20T10:00:00Z" && [ "$(field issue-74 issue_read)" = "\"2026-11-20T10:00:00Z\"" ]'
: > "$T/refuse-spawn"; q requeue issue-74; : > "$GH_CALLS"; out=$(node "$B/pass.mjs" 2>&1)
check "#1483 the next spawn, with the issue unchanged, delivers it and clears it" 'spawned_for issue-74 >/dev/null && [ "$(grep -c "^issue view 74 " "$GH_CALLS")" = 1 ] && echo "$out" | grep -q "issue-74 .*ticket file refreshed from issue #74 before a spawn that did not start: new or edited comments: ben" && [ "$(field issue-74 issue_refresh)" = null ]'
q set issue-74 state=done
# An unfinished fix try keeps its own task: its issue is not read, and the spawn line says so.
q add issue-75; q set issue-75 state=triaged lane=A branch=fix/issue-75 'fix={"try":1,"of":2,"pr":65,"kind":"review","what":"a P1 review finding"}'
admitted issue-75; gh_issue 75 2026-11-20T10:00:00Z $'## Acceptance criteria\n- AC1: the badge shows on the card and the list'
cp "$T/state-h/tickets/issue-75.md" "$T/issue-75.before"
: > "$GH_CALLS"; out=$(node "$B/pass.mjs" 2>&1)
check "#1483 an unfinished fix try does not read the issue, and the spawn line says the next spawn checks it" '! grep -q "^issue view 75 " "$GH_CALLS" && diff -q "$T/issue-75.before" "$T/state-h/tickets/issue-75.md" >/dev/null && echo "$out" | grep -q "issue-75 .*its ticket file was not checked against issue #75: an unfinished fix try keeps its own task, and the next spawn checks it"'
q set issue-75 state=done
# A killed worker with a PR open, resumed after a criterion changed: its prompt carries the change, and
# the delivery is recorded so its next handoff does not restart it at Stage 3 for that entry again.
handing issue-76; q set issue-76 session_id=sess-76 port=47760 draft_pr=66
say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-h/logs/issue-76.log"; touch -t 202601010000 "$T/state-h/logs/issue-76.log"
admitted issue-76; gh_issue 76 2026-11-20T10:00:00Z $'## Acceptance criteria\n- AC1: the badge shows on the card and the list'
out=$(DESK_BOOT_TIME=2026-06-01T00:00:00Z node "$B/pass.mjs" 2>&1)
check "#1483 a killed worker resumed after a criterion change is told of it in its resume prompt" 'echo "$out" | grep -q "issue-76 resumed after it was killed .*refreshed from issue #76" && grep -qF "was refreshed from its issue since you read it: acceptance criteria added or changed" "$T/resume-prompt-issue-76" && grep -qF "desk pass: issue #76 changed after PR #66 was opened" "$T/state-h/tickets/issue-76.md"'
check "#1483 the resume records the delivery as decisions_seen and clears what it kept" 'field issue-76 decisions_seen | grep -qE "^\"20[0-9]{2}-" && [ "$(field issue-76 issue_refresh)" = null ]'
q set issue-76 state=done
mv "$T/spawn-worker.h" "$T/desk/bin/spawn-worker.sh"
cp "$T/config.keep" "$T/config.md"
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"

# ---- DS-742: a worker queue.mjs stop ended stays held until the person lets it start -------------
all_done
handing S-1; hlog S-1 "AUTOPILOT_STAGE: 5/9 evidence"
# What an earlier release left on it: a label whose day has come, and a blocker in no batch.
q set S-1 held_label=blocked-until-2000-01-01 held_outside=GONE-9 "session_id=old-S-1-$SID_SUFFIX"
echo "half-written" > "$T/wt/S-1/widget.txt"
# The worker, as spawn-worker.sh starts it: a session leader whose command line names its session,
# started outside the suite's scratch dirs. Beside it, the same ticket's worker in another suite
# running at the same time, which only its session id tells apart.
(cd / && exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c 'sleep 300 & wait' desk-worker claude -p x --session-id "old-S-1-$SID_SUFFIX") &
sw=$!
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c 'sleep 300 & wait' desk-worker claude -p x --session-id "old-S-1-other$SID_SUFFIX" &
ow=$!
alive(){ /bin/ps -o stat= -p "$1" 2>/dev/null | grep -qv '^Z'; }
for _ in $(seq 50); do /bin/ps -o args= -p "$sw" "$ow" | grep -c -- "--session-id old-S-1-" | grep -qx 2 && break; sleep 0.1; done
node "$B/queue.mjs" stop S-1 >/dev/null 2>&1; stoprc=$?
check "DS-960 AC5 queue.mjs stop ends a real worker started outside the suite's dirs, found by its session id across the machine" '[ $stoprc = 0 ] && ! alive "$sw"'
check "DS-960 AC1 another suite's worker for a ticket of the same key is still running" 'alive "$ow"'
kill -TERM -- "-$sw" "-$ow" 2>/dev/null; wait "$sw" "$ow" 2>/dev/null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-742 AC2 a stopped ticket gets no worker from the next pass" '! spawned_for S-1 && [ "$(field S-1 state)" = "\"parked\"" ] && [ "$(field S-1 held_by)" = null ] && echo "$out" | grep -q "S-1: STOPPED — its worker was stopped by queue.mjs stop"'
check "DS-742 a stopped ticket is not released on the date label or outside blocker an earlier release left" '[ "$(field S-1 held_outside)" = null ] && ! echo "$out" | grep -qE "(date|outside) hold: S-1"'
# needs-you's start runs desk-env's releaseCommand: these two writes.
q set S-1 state=triaged park=null held_by=null; q front S-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-742 AC3 let start, it gets a worker in its worktree on its branch, at the stage it was stopped in" 'spawned_for S-1 | grep -q "^S-1 [0-9a-f-]* stage=5 branch=fix/S-1 " && brief S-1 | grep -qF "## Last round: this session resumes at Stage 5" && brief S-1 | grep -qF "work in progress when queue.mjs stop ended its worker"'
q set S-1 state=done

# ---- DS-191: a triage record from before epics were recorded gets its epic read by the next pass
tracker_on
for k in T-50 T-51 T-52 T-53 T-54; do q add $k; done
q set T-52 state=done; q set T-50 state=triaged; q set T-51 state=triaged; q set T-53 state=triaged; q set T-54 state=triaged
# Their blocker links count as read, so only the epic lookup reaches Jira here.
for k in T-50 T-51 T-53 T-54; do q set $k outside_blockers_read=2099-01-01T00:00:00.000Z; done
TR="$DESK_AUTOPILOT_STATE/triage"; mkdir -p "$TR"
printf '{"ticket":"T-50","lane":"A","size":"S"}' > "$TR/T-50.json"
printf '{"ticket":"T-51","lane":"A"}' > "$TR/T-51.json"
printf '{"ticket":"T-52","lane":"A"}' > "$TR/T-52.json"
printf '{"ticket":"T-53","lane":"A"}' > "$TR/T-53.json"
printf '{"ticket":"T-54","lane":"A","epic":null}' > "$TR/T-54.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-191 a record with no epic key gets its epic and children from Jira, the rest kept" \
  '[ "$(jq -c "[.epic.key, .epic.summary, [.epic.children[] | [.key, .done]], .lane, .size]" "$TR/T-50.json")" = "[\"T-9\",\"The epic\",[[\"T-50\",false],[\"T-49\",true]],\"A\",\"S\"]" ]'
check "DS-191 a ticket Jira shows with no epic parent records epic null" '[ "$(jq -c "[has(\"epic\"), .epic]" "$TR/T-51.json")" = "[true,null]" ]'
check "DS-191 a record already read (epic null) and a done ticket are not looked up" \
  '! grep -q "T-54\|T-52" "$JIRA_CALLS" && [ "$(jq -c . "$TR/T-54.json")" = "{\"ticket\":\"T-54\",\"lane\":\"A\",\"epic\":null}" ]'
check "DS-191 a read that fails leaves the record unread and the pass says so" \
  '[ "$(jq -c "has(\"epic\")" "$TR/T-53.json")" = false ] && grep -q "^epics: read for 2 of 3 triage record(s) written before epics were recorded — not read, tried again next pass: T-53  epic NOT READ: desk-jira: 404 for T-53" <<< "$out"'
: > "$JIRA_CALLS"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-191 the next pass reads only the record still unread" '[ "$(cut -d" " -f1-2 "$JIRA_CALLS")" = "get T-53" ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
