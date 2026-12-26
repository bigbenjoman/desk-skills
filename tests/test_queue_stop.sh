#!/usr/bin/env bash
# suite: queue.mjs stop ends one running worker, commits its work and holds its ticket
# layer: L3
# A running ticket's worker processes (found by the session id on their command line) are ended, what
# its worktree holds is committed on its branch, and the ticket is held behind no blocker, which only
# the person's start releases. A ticket with no running worker exits 11, a key the queue does not hold
# exits 2, and both change nothing. A worker paused at a usage limit whose process is gone is requeued
# instead, its worktree committed first and pushed where its branch is on origin.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-queue-stop.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME" "$T/state/logs"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }
cat > "$T/config.md" <<'EOF'
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | `acme/widgets` |
| Default branch | `main` |
EOF
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue.json" DESK_REPO_DIR="$T/repo" DESK_AUTOPILOT_STATE="$T/state" DESK_STOP_GRACE_MS=400
git init -q -b main "$T/repo"
git -C "$T/repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m base
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

q(){ out=$(node "$B/queue.mjs" "$@" 2>&1); rc=$?; }
f(){ node -e 'let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; for (const p of process.argv[3].split(".")) v = v?.[p]; console.log(JSON.stringify(v));' "$DESK_QUEUE" "$1" "$2"; }
sum(){ cksum < "$DESK_QUEUE"; }
says(){ node -e 'console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: process.argv[1] }] } }))' "$1"; }
spawnline(){ printf '{"type":"desk_spawn","session":"%s","stage":"0","model":"default","effort":"none","at":"2026-11-11T10:00:00.000Z"}\n' "$1"; }
# running <KEY>: a ticket recorded running in its own worktree on fix/<KEY>, session s-<KEY>.
running(){
  git -C "$T/repo" worktree add -q -b "fix/$1" "$T/wt/$1"
  q add "$1"; q set "$1" state=triaged lane=A; q set "$1" state=running stage=4/9 "session_id=s-$1" "branch=fix/$1" "worktree=$T/wt/$1"
  { spawnline "s-$1"; says "AUTOPILOT_STAGE: 6/9 hygiene"; } > "$T/state/logs/$1.log"
}
# worker <KEY> [<shell prefix>]: its worker as spawn-worker.sh starts it, a session leader (setsid) whose
# command line names the session, with a child; WPID is the leader, WCHILD its child.
worker(){
  perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c "${2:-}"'sleep 300 & echo $! > "$0.child"; wait' "$T/$1" claude -p x --session-id "s-$1" &
  WPID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/$1.child" ] && break; sleep 0.2; done
  WCHILD=$(cat "$T/$1.child")
}
gone(){ ! kill -0 "$1" 2>/dev/null || ps -o stat= -p "$1" | grep -q '^Z'; }
heads(){ git -C "$T/wt/$1" rev-list --count HEAD; }

q init t

# AC1, AC8: a running worker with uncommitted changes, a new file among them.
running S-1; worker S-1
echo "new" > "$T/wt/S-1/widget.txt"
q stop S-1; wait "$WPID" 2>/dev/null
sha=$(git -C "$T/wt/S-1" rev-parse HEAD)
check "AC1: its worker's processes end, its child too"                   '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD"'
check "AC1: the changes are committed on its branch"                      '[ "$(git -C "$T/wt/S-1" rev-parse --abbrev-ref HEAD)" = fix/S-1 ] && [ -z "$(git -C "$T/wt/S-1" status --porcelain)" ] && git -C "$T/wt/S-1" show --stat HEAD | grep -q widget.txt'
check "AC1: the ticket is held, behind no blocker, not failed"            '[ "$(f S-1 state)" = "\"parked\"" ] && [[ "$(f S-1 park.question)" == "\"held by orchestrator: stopped by queue.mjs stop"* ]] && [ "$(f S-1 held_by)" = null ]'
check "DS-895 AC2: the hold records its park kind, stopped"                '[ "$(f S-1 park.kind)" = "\"stopped\"" ]'
check "AC1: its session is cleared and its stage kept for the next worker" '[ "$(f S-1 session_id)" = null ] && [ "$(f S-1 last_round.stage)" = "\"6/9\"" ]'
check "AC8: the output names the ticket, the commit and the hold"         '[[ "$out" == *"S-1 stopped"* ]] && [[ "$out" == *"committed as ${sha:0:12} on fix/S-1"* ]] && [[ "$out" == *"S-1 is held"* ]]'
check "DS-1099 the stopped session leaves a killed stop row, in its exit file and its history" \
  'jq -e ".session == \"s-S-1\" and .stop.class == \"killed\" and .stop.reaped == true and .stop.host_action == \"park\" and .stop.owner == \"person\"" "$T/state/workers/S-1.exit.json" >/dev/null && jq -se "length == 1 and .[0].session == \"s-S-1\"" "$T/state/workers/S-1.stops.jsonl" >/dev/null'

# AC4: a clean worktree makes no commit; desk's own .claude files are not work.
running S-2; worker S-2
mkdir -p "$T/wt/S-2/.claude"; echo '{}' > "$T/wt/S-2/.claude/settings.local.json.desk-disabled"
before=$(heads S-2); q stop S-2; wait "$WPID" 2>/dev/null
check "AC4: a clean worktree gets no commit, and the ticket is held"      '[ $rc -eq 0 ] && [ "$(heads S-2)" = "$before" ] && [ "$(f S-2 state)" = "\"parked\"" ] && [[ "$out" == *"nothing to commit"* ]] && [[ "$out" == *"S-2 is held"* ]]'

# A worker that ignores SIGTERM is killed.
running S-3; worker S-3 'trap "" TERM; '
q stop S-3; wait "$WPID" 2>/dev/null
check "a worker that ignores SIGTERM is ended with SIGKILL"              '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD" && [ "$(f S-3 state)" = "\"parked\"" ]'

# A worker that is no session leader (no setsid) is ended with its children, and the shell that
# started it is not.
running S-4
bash -c 'sleep 300 & echo $! > "$0.child"; wait' "$T/S-4" claude -p x --session-id s-S-4 &
WPID=$!; for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/S-4.child" ] && break; sleep 0.2; done; WCHILD=$(cat "$T/S-4.child")
q stop S-4; wait "$WPID" 2>/dev/null
check "a worker sharing its spawner's group is ended alone, children too" '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD" && kill -0 $$'

# AC5: a ticket that is ready but not running.
q add S-5; q set S-5 state=triaged lane=A
before=$(sum); q stop S-5
check "AC5: no running worker exits 11 and changes nothing"               '[ $rc -eq 11 ] && [[ "$out" == *"S-5 has no running worker"* ]] && [ "$(sum)" = "$before" ]'
# Recorded running, but no process runs its session.
running S-6
before=$(sum); q stop S-6
check "AC5: recorded running with no process for its session exits 11"   '[ $rc -eq 11 ] && [[ "$out" == *"S-6 has no running worker"* ]] && [ "$(sum)" = "$before" ]'

# AC6: a key the queue does not hold.
before=$(sum); q stop NOPE-1
check "AC6: an unknown key exits 2, names it and changes nothing"         '[ $rc -eq 2 ] && [[ "$out" == *"NOPE-1"* ]] && [ "$(sum)" = "$before" ]'

# AC7: a pass holds its lock for a moment. The releaser notes whether the worker was still alive as it
# let go, so the check fails if stop ended the worker without waiting.
running S-7; worker S-7
sleep 30 & pass=$!
printf '{"pid":%s,"since":"now"}\n' "$pass" > "$T/state/orchestrator.lock"
( sleep 1; if kill -0 "$WPID" 2>/dev/null; then echo alive; else echo ended; fi > "$T/S-7.at-release"; rm -f "$T/state/orchestrator.lock"; kill "$pass" ) &
releaser=$!
q stop S-7; wait "$WPID" 2>/dev/null; wait "$releaser" 2>/dev/null
check "AC7: it waits for the pass's lock, then stops the worker, exit 0" '[ $rc -eq 0 ] && [ "$(cat "$T/S-7.at-release")" = alive ] && gone "$WPID" && [ "$(f S-7 state)" = "\"parked\"" ]'
# Another writer holds the queue lock as stop comes to write the hold: the write waits for it.
running S-11; worker S-11 'trap "" TERM; '
sleep 30 & holder=$!
mkdir "$DESK_QUEUE.lock"; echo "$holder" > "$DESK_QUEUE.lock/pid"
( sleep 2; date +%s > "$T/S-11.released"; rm -rf "${DESK_QUEUE:?}.lock"; kill "$holder" ) &
releaser=$!
q stop S-11; done_at=$(date +%s); wait "$WPID" 2>/dev/null; wait "$releaser" 2>/dev/null
check "the hold is written once the queue lock frees, not over it"        '[ $rc -eq 0 ] && [ -s "$T/S-11.released" ] && [ "$done_at" -ge "$(cat "$T/S-11.released")" ] && [ "$(f S-11 state)" = "\"parked\"" ]'

# While it stops a worker it holds the pass's lock, so no pass starts and resumes the ticket over the
# hold; it lets go once done.
running S-12; worker S-12 'trap "" TERM; '
node "$B/queue.mjs" stop S-12 > "$T/S-12.out" 2>&1 & stopper=$!
held=no; for _ in $(seq 1 30); do grep -q 'queue.mjs stop S-12' "$T/state/orchestrator.lock" 2>/dev/null && { held=yes; break; }; sleep 0.05; done
wait "$stopper"; rc=$?; out=$(cat "$T/S-12.out"); wait "$WPID" 2>/dev/null
check "it holds the pass lock while it stops, and frees it after"         '[ $rc -eq 0 ] && [ $held = yes ] && [ ! -e "$T/state/orchestrator.lock" ]'

# A worker's descendant that left its group (a detached child, setsid) is ended too.
running S-10
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c 'perl -MPOSIX -e "POSIX::setsid(); exec @ARGV" sleep 300 & echo $! > "$0.child"; wait' "$T/S-10" claude -p x --session-id s-S-10 &
WPID=$!; for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/S-10.child" ] && break; sleep 0.2; done; WCHILD=$(cat "$T/S-10.child")
q stop S-10; wait "$WPID" 2>/dev/null
check "a descendant in its own process group is ended with the worker"   '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD" && [ "$(ps -o pgid= -p "$WCHILD" 2>/dev/null | tr -d " ")" != "$WPID" ]'

# A pass running now is waited for, and one that does not finish refuses with nothing changed.
running S-8; worker S-8
sleep 30 & pass=$!
printf '{"pid":%s,"since":"now"}\n' "$pass" > "$T/state/orchestrator.lock"
before=$(sum); out=$(DESK_STOP_PASS_WAIT_MS=600 node "$B/queue.mjs" stop S-8 2>&1); rc=$?
check "a pass that does not finish in the wait: exit 11, nothing changed" '[ $rc -eq 11 ] && [[ "$out" == *"a pass is running"* ]] && [ "$(sum)" = "$before" ] && kill -0 "$WPID" && grep -q "\"pid\":$pass" "$T/state/orchestrator.lock"'
kill "$pass"; wait "$pass" 2>/dev/null; rm -f "$T/state/orchestrator.lock"
q stop S-8; wait "$WPID" 2>/dev/null
check "once the pass is gone, the same stop goes ahead"                   '[ $rc -eq 0 ] && [ "$(f S-8 state)" = "\"parked\"" ]'

# A worker that already printed DONE is the pass's to record.
running S-9; worker S-9
says "AUTOPILOT_DONE: pr=4 jira=Review" >> "$T/state/logs/S-9.log"
before=$(sum); q stop S-9
check "a worker that printed AUTOPILOT_DONE is left to the pass"          '[ $rc -eq 11 ] && [[ "$out" == *"AUTOPILOT_DONE"* ]] && [ "$(sum)" = "$before" ] && kill -0 "$WPID"'
kill -9 -- "-$WPID" 2>/dev/null; wait "$WPID" 2>/dev/null

# The pass lock is taken exclusively, by a pass and a stop alike: six takers racing over a dead holder's
# lock leave exactly one holding it, and a pass refuses while a stop holds it.
sleep 0.1 & dead=$!; wait "$dead"
printf '{"pid":%s,"since":"then"}\n' "$dead" > "$T/state/orchestrator.lock"
for i in 1 2 3 4 5 6; do
  node --input-type=module -e "import { tryLockFile, sleepSync } from '$B/dir-lock.mjs'; const got = tryLockFile(process.argv[1]); console.log(got === true ? 'took' : 'held'); if (got === true) sleepSync(1500);" "$T/state/orchestrator.lock" > "$T/taker.$i" &
done
wait
took=$(cat "$T"/taker.* | grep -c took)
check "of six racing takers of a stale pass lock exactly one holds it"   '[ "$took" = 1 ] && [ ! -e "$T/state/orchestrator.lock" ]'
# The stop's grace outlasts any pass's start (a slow runner loads pass.mjs's imports for over a second),
# and the worker is ended only once the pass has refused, so the stop holds the lock throughout.
running S-13; worker S-13 'trap "" TERM; '
DESK_STOP_GRACE_MS=120000 node "$B/queue.mjs" stop S-13 > /dev/null 2>&1 & stopper=$!
for _ in $(seq 1 30); do grep -q 'queue.mjs stop S-13' "$T/state/orchestrator.lock" 2>/dev/null && break; sleep 0.05; done
out=$(DESK_REPO_ROOT="$T/repo" node "$B/pass.mjs" 2>&1); prc=$?
kill -9 -- "-$WPID" 2>/dev/null
wait "$stopper"; wait "$WPID" 2>/dev/null
check "a pass started while a stop holds the lock refuses, naming it"    '[ $prc -ne 0 ] && [[ "$out" == *"queue.mjs stop S-13"* ]] && [ "$(f S-13 state)" = "\"parked\"" ]'

# The same refusal of a pass another pass holds the lock against, as the supervisor reads it.
sleep 60 & HOLDER=$!
printf '{"pid":%s,"since":"%s"}\n' "$HOLDER" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$T/state/orchestrator.lock"
out=$(DESK_REPO_ROOT="$T/repo" node "$B/pass.mjs" --json 2>/dev/null)
check "DS-1828 AC3: a pass refused on the lock names the running pass and its age in its verdict" 'jq -e --argjson pid "$HOLDER" ".status == \"error\" and .held.outcome == \"pass_running\" and .held.pid == \$pid and .held.age_ms >= 0" <<< "$out" >/dev/null'
kill "$HOLDER"; wait "$HOLDER" 2>/dev/null; rm -f "$T/state/orchestrator.lock"

# issue-1553 comment 2: a ticket worked in a cloud session has no process here. stop records its session
# abandoned and hands it to needs-you's archive list, holding the ticket; requeue refuses it running, and
# after the stop sends it back with no session, so the pass starts a new one.
q add C-1; q set C-1 state=triaged lane=A location=cloud branch=feat/C-1
q set C-1 state=running stage=cloud 'cloud={"session":"session_01abc","url":"https://claude.ai/code/session_01abc","name":"widgets-ticket-C-1","started":"2026-11-27T02:29:00Z"}'
before=$(sum); q requeue C-1
check "issue-1553 a running cloud ticket is not requeued, and is told to stop first" '[ $rc -ne 0 ] && [[ "$out" == *"running in a cloud session: queue.mjs stop C-1 first"* ]] && [ "$(sum)" = "$before" ]'
q stop C-1
check "issue-1553 stop finds a cloud worker: its session is recorded abandoned" '[ $rc -eq 0 ] && [[ "$out" == *"its cloud session https://claude.ai/code/session_01abc is recorded abandoned"* ]] && [ "$(f C-1 cloud.abandoned_at)" != null ]'
check "issue-1553 the cloud ticket is held as a stopped worker is"          '[ "$(f C-1 state)" = "\"parked\"" ] && [ "$(f C-1 park.kind)" = "\"stopped\"" ] && [[ "$(f C-1 park.question)" == *"recorded abandoned"* ]]'
check "issue-1553 the abandoned session goes on needs-you's archive list"     '[[ "$out" == *"needs-you asks you to archive it"* ]] && node -e "import(process.argv[1]).then((m) => process.exit(m.readPending(process.argv[2]).some((d) => d.session === \"session_01abc\" && d.key === \"C-1\") ? 0 : 1))" "$B/cloud-worker.mjs" "$T/state"'
q requeue C-1
check "issue-1553 after the stop, requeue works with no local worker"         '[ $rc -eq 0 ] && [ "$(f C-1 state)" = "\"triaged\"" ] && [ "$(f C-1 location)" = "\"cloud\"" ] && [ "$(f C-1 cloud)" = null ]'
# issue-1689: a ticket running in a cloud session is not pinned local while it runs there (no pass would
# read its PR again, and stop and requeue would both refuse it): it is stopped first, then pinned, then
# requeued to a local worker.
q add C-2; q set C-2 state=triaged lane=A location=cloud branch=feat/C-2
q set C-2 state=running stage=cloud 'cloud={"session":"session_02abc","url":"https://claude.ai/code/session_02abc","name":"widgets-ticket-C-2","started":"2026-11-27T02:29:00Z"}'
before=$(sum); q local C-2
check "issue-1689 queue.mjs local refuses a ticket running in a cloud session, naming stop, and writes nothing" '[ $rc -ne 0 ] && [[ "$out" == *"running in a cloud session"* ]] && [[ "$out" == *"queue.mjs stop C-2 first"* ]] && [ "$(sum)" = "$before" ]'
q set C-2 location=local
check "issue-1689 and so does set location=local"                            '[ $rc -ne 0 ] && [[ "$out" == *"queue.mjs stop C-2 first"* ]] && [ "$(sum)" = "$before" ]'
q set C-2 location=auto
check "issue-1689 and so does set location=auto, which would clear its cloud location as surely" '[ $rc -ne 0 ] && [[ "$out" == *"location=auto"* ]] && [[ "$out" == *"queue.mjs stop C-2 first"* ]] && [ "$(sum)" = "$before" ]'
q set C-2 location=cloud location=auto
check "issue-1689 the last location in one set is the one checked, as it is the one written" '[ $rc -ne 0 ] && [[ "$out" == *"queue.mjs stop C-2 first"* ]] && [ "$(sum)" = "$before" ]'
q stop C-2; q local C-2
check "issue-1689 once stopped it is pinned local"                           '[ $rc -eq 0 ] && [ "$(f C-2 location)" = "\"local\"" ]'
q requeue C-2
check "issue-1689 and requeue sends the stopped, pinned ticket to a local worker" '[ $rc -eq 0 ] && [ "$(f C-2 state)" = "\"triaged\"" ] && [ "$(f C-2 location)" = "\"local\"" ]'
check "issue-1689 keeping its stopped cloud session, which still reads as one that ran for it (its cost row)" '[ "$(f C-2 cloud.session)" = "\"session_02abc\"" ] && node -e "import(process.argv[1]).then((m) => import(\"node:fs\").then((fs) => process.exit(m.ranInCloud(JSON.parse(fs.readFileSync(process.argv[2], \"utf8\")).tickets[\"C-2\"]) ? 0 : 1)))" "$B/cloud-worker.mjs" "$DESK_QUEUE"'
q add C-3; q set C-3 state=triaged lane=A location=cloud branch=feat/C-3
q set C-3 state=running stage=cloud 'cloud={"session":"session_03abc","url":"https://claude.ai/code/session_03abc","name":"widgets-ticket-C-3","started":"2026-11-27T02:29:00Z"}'
q stop C-3; q set C-3 location=auto; q requeue C-3
check "issue-1689 a stopped cloud ticket unpinned (location=auto) is requeued too, placement at start deciding" '[ $rc -eq 0 ] && [ "$(f C-3 state)" = "\"triaged\"" ] && [ "$(f C-3 location)" = null ] && [ "$(f C-3 cloud.session)" = "\"session_03abc\"" ]'

# A worker paused at a usage limit whose process is gone: stop finds nothing to end and the pass waits
# for its own login's limit, so requeue sends it to a new worker, its worktree committed first.
PAUSED='usage_paused={"type":"seven_day","resets_at":1796104800}'
running U-1; q set U-1 "$PAUSED"
echo "half done" > "$T/wt/U-1/half.txt"
sleep 30 & pass=$!
printf '{"pid":%s,"since":"now"}\n' "$pass" > "$T/state/orchestrator.lock"
before=$(sum); q requeue U-1
check "a usage-paused gone worker is not requeued while a pass runs"     '[ $rc -ne 0 ] && [[ "$out" == *"a pass is running now"* ]] && [ "$(sum)" = "$before" ] && [ -n "$(git -C "$T/wt/U-1" status --porcelain)" ]'
kill "$pass"; wait "$pass" 2>/dev/null; rm -f "$T/state/orchestrator.lock"
q requeue U-1
sha=$(git -C "$T/wt/U-1" rev-parse HEAD)
check "DS-1056 AC1: a usage-paused ticket whose worker is gone is requeued"            '[ $rc -eq 0 ] && [[ "$out" == *"U-1 requeued"* ]] && [ "$(f U-1 state)" = "\"triaged\"" ] && [ "$(f U-1 usage_paused)" = null ] && [ "$(f U-1 session_id)" = null ]'
check "DS-1056 AC1: its worktree work is committed on its branch first"                '[ -z "$(git -C "$T/wt/U-1" status --porcelain)" ] && git -C "$T/wt/U-1" show --stat HEAD | grep -q half.txt && [ "$(git -C "$T/wt/U-1" rev-parse --abbrev-ref HEAD)" = fix/U-1 ] && [[ "$out" == *"committed as ${sha:0:12} on fix/U-1"* ]]'
check "DS-1099 its gone session leaves a killed stop row, not reaped, its ticket requeued" \
  'jq -e ".session == \"s-U-1\" and .stop.class == \"killed\" and .stop.end_marker_inferred == true and .stop.reaped == false and .stop.host_action == \"requeue\" and .stop.cause == \"usage_limit\" and .stop.owner == \"desk\"" "$T/state/workers/U-1.exit.json" >/dev/null'
# DS-1056 AC4: nothing on it resumes or hands off its old session, so the next pass starts it fresh
# (pass.mjs startsFresh) on the login that pass picks (repoLogin), not the limited one.
fresh_u1=$(node --input-type=module -e 'import { toResume, toHandoff } from "'"$B"'/pass/shared.mjs"; import { readFileSync } from "node:fs"; const t = JSON.parse(readFileSync(process.argv[1], "utf8")).tickets["U-1"]; console.log(JSON.stringify([toResume(t), !!toHandoff(t), t.session_id, t.login_move ?? null, t.resume]))' "$DESK_QUEUE")
check "DS-1056 AC4: the next pass starts it fresh, on the login it picks" '[ "$fresh_u1" = "[false,false,null,null,null]" ]'
# It holds the pass lock from before the commit until it has saved, so a pass started meanwhile refuses
# rather than resuming the old session over the requeue. A git that waits at the commit gives the pass
# its moment; the lock is let go once the requeue is done.
running U-4; q set U-4 "$PAUSED"; echo "wip" > "$T/wt/U-4/w.txt"
mkdir -p "$T/slowgit"; real_git=$(command -v git)
printf '#!/bin/sh\nfor a in "$@"; do [ "$a" = commit ] && { : > "%s/slowgit/at-commit"; sleep 2; }; done\nexec "%s" "$@"\n' "$T" "$real_git" > "$T/slowgit/git"; chmod +x "$T/slowgit/git"
PATH="$T/slowgit:$PATH" node "$B/queue.mjs" requeue U-4 > "$T/U-4.out" 2>&1 & requeuer=$!
for _ in $(seq 1 60); do [ -e "$T/slowgit/at-commit" ] && break; sleep 0.05; done
held=no; grep -q 'queue.mjs requeue U-4' "$T/state/orchestrator.lock" 2>/dev/null && held=yes
pout=$(DESK_REPO_ROOT="$T/repo" node "$B/pass.mjs" 2>&1); prc=$?
wait "$requeuer"; rc=$?; out=$(cat "$T/U-4.out")
check "DS-1056 a pass started while it commits refuses, naming the requeue" '[ $held = yes ] && [ $prc -ne 0 ] && [[ "$pout" == *"queue.mjs requeue U-4"* ]]'
check "DS-1056 and the requeue lands, then lets the pass lock go"         '[ $rc -eq 0 ] && [ "$(f U-4 state)" = "\"triaged\"" ] && [ "$(f U-4 resume)" = null ] && [ ! -e "$T/state/orchestrator.lock" ]'
# Paused at a limit but its process still runs: refused as any live worker is.
running U-2; q set U-2 "$PAUSED"; worker U-2
echo "x" > "$T/wt/U-2/x.txt"
before=$(sum); heads0=$(heads U-2); q requeue U-2
check "DS-1056 AC2: a usage-paused ticket whose worker still runs is refused"         '[ $rc -ne 0 ] && [[ "$out" == *"U-2 is paused at a usage limit, but its worker is still live"* ]] && [ "$(sum)" = "$before" ] && [ "$(heads U-2)" = "$heads0" ] && kill -0 "$WPID"'
kill -9 -- "-$WPID" 2>/dev/null; wait "$WPID" 2>/dev/null
# --end-paused (the pass's move off a login that is not the repo's subscription): a paused worker whose
# process still runs has it ended as stop ends one, then is requeued with its worktree committed.
running U-5; q set U-5 "$PAUSED"; worker U-5
echo "x" > "$T/wt/U-5/x.txt"
q requeue U-5 --end-paused; wait "$WPID" 2>/dev/null
check "--end-paused ends a paused worker's live process, then requeues it with its work committed" '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD" && [ "$(f U-5 state)" = "\"triaged\"" ] && [ "$(f U-5 session_id)" = null ] && [ -z "$(git -C "$T/wt/U-5" status --porcelain)" ] && git -C "$T/wt/U-5" show --stat HEAD | grep -q x.txt'
check "and records the stop for the memory watch"                                       'grep -q "\"U-5\"" "$T/state/worker-stops.json"'
check "DS-1099 and leaves a reaped killed stop row for the session it ended" \
  'jq -e ".session == \"s-U-5\" and .stop.class == \"killed\" and .stop.reaped == true and .stop.host_action == \"requeue\" and .stop.cause == \"usage_limit\"" "$T/state/workers/U-5.exit.json" >/dev/null'
# DS-1870 AC1: a process an interrupted worker left in its group, its wrapper gone, holds the branch: no
# requeue sends it to a new worker until that process has ended.
running U-12; q set U-12 "$PAUSED"; worker U-12; mkdir -p "$T/state/workers"; echo "$WPID s-U-12" > "$T/state/workers/U-12.pid"
echo "x" > "$T/wt/U-12/x.txt"; kill -9 "$WPID"; wait "$WPID" 2>/dev/null
before=$(sum); heads0=$(heads U-12); q requeue U-12
check "DS-1870 AC1 a paused worker's leftover process refuses the requeue, naming it, and nothing changes" '[ $rc -ne 0 ] && [[ "$out" == *"U-12'"'"'s last session is not known to have ended: pid $WCHILD is left in process group $WPID"* ]] && [ "$(sum)" = "$before" ] && [ "$(heads U-12)" = "$heads0" ]'
q set U-12 state=failed usage_paused=null; q requeue U-12
check "DS-1870 AC1 so does a failed worker's" '[ $rc -ne 0 ] && [ "$(f U-12 state)" = "\"failed\"" ] && [ "$(f U-12 session_id)" = "\"s-U-12\"" ]'
q set U-12 state=parked; printf '{"session":"s-U-12","code":137,"at":"x"}\n' > "$T/state/workers/U-12.exit.json"; q requeue U-12
check "DS-1870 AC1 and one the pass parked after it was killed" '[ $rc -ne 0 ] && [[ "$out" == *"is left in process group $WPID"* ]] && [ "$(f U-12 state)" = "\"parked\"" ]'
q set U-12 state=failed; kill -9 "$WCHILD"; for _ in 1 2 3 4 5 6 7 8 9 10; do gone "$WCHILD" && break; sleep 0.1; done
q requeue U-12
check "DS-1870 once it has ended the requeue goes ahead" '[ $rc -eq 0 ] && [ "$(f U-12 state)" = "\"triaged\"" ] && [ "$(f U-12 session_id)" = null ]'
# A worker killed just after it printed its park, before a pass recorded it: its ticket still reads running,
# and its requeue checks its processes too. The agent registry is a fake that lists no session.
mkdir -p "$T/fakes"; printf '#!/bin/sh\necho "[]"\n' > "$T/fakes/claude"; chmod +x "$T/fakes/claude"
qp(){ out=$(PATH="$T/fakes:$PATH" node "$B/queue.mjs" "$@" 2>&1); rc=$?; }
# parkedgone <KEY>: a running ticket whose log ends on a park, its wrapper killed and its child left.
parkedgone(){
  running "$1"; says "AUTOPILOT_PARK: which colour?" >> "$T/state/logs/$1.log"
  worker "$1"; echo "$WPID s-$1" > "$T/state/workers/$1.pid"; kill -9 "$WPID"; wait "$WPID" 2>/dev/null
}
parkedgone U-13; before=$(sum); qp requeue U-13
check "DS-1870 AC1 a worker killed on a park no pass recorded is refused while its leftover process runs, and nothing changes" '[ $rc -ne 0 ] && [[ "$out" == *"U-13'"'"'s last session is not known to have ended: pid $WCHILD is left in process group $WPID"* ]] && [ "$(sum)" = "$before" ] && [ -f "$T/state/logs/U-13.log" ]'
printf '{"session":"s-U-13","code":137,"at":"x"}\n' > "$T/state/workers/U-13.exit.json"; qp requeue U-13
check "DS-1870 AC1 so is one whose wrapper recorded the kill" '[ $rc -ne 0 ] && [[ "$out" == *"is left in process group $WPID"* ]] && [ "$(sum)" = "$before" ]'
kill -9 "$WCHILD"; for _ in 1 2 3 4 5 6 7 8 9 10; do gone "$WCHILD" && break; sleep 0.1; done
qp requeue U-13
check "DS-1870 once that process has ended it is requeued on its park" '[ $rc -eq 0 ] && [ "$(f U-13 state)" = "\"triaged\"" ] && [ "$(f U-13 prev_park.question)" = "\"which colour?\"" ]'
parkedgone U-14; printf '{"session":"s-U-14","code":0,"at":"x"}\n' > "$T/state/workers/U-14.exit.json"; qp requeue U-14
check "DS-1870 one that exited by itself on a park no pass recorded is requeued unchecked" '[ $rc -eq 0 ] && [ "$(f U-14 state)" = "\"triaged\"" ]'
kill -9 "$WCHILD" 2>/dev/null
# A stop ends the session's own processes, not one orphaned in its dead wrapper's group, and clears the
# session from the ticket: the requeue still finds that process, through the wrapper's pid file.
cat > "$T/orphaning.sh" <<'EOF'
sleep 300 & echo $! > "$1.orphan"
bash -c 'sleep 300; :' claude --session-id "$2" & echo $! > "$1.session"
wait
EOF
running U-15; perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash "$T/orphaning.sh" "$T/U-15" s-U-15 & WPID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$T/U-15.session" ] && break; sleep 0.2; done
ORPHAN=$(cat "$T/U-15.orphan"); echo "$WPID s-U-15" > "$T/state/workers/U-15.pid"; kill -9 "$WPID"; wait "$WPID" 2>/dev/null
q stop U-15; stopped=$rc; before=$(sum); q requeue U-15
check "DS-1870 AC1 a stopped worker's orphan refuses the requeue, though the stop cleared its session" '[ $stopped -eq 0 ] && gone "$(cat "$T/U-15.session")" && ! gone "$ORPHAN" && [ "$(f U-15 session_id)" = null ] && [ $rc -ne 0 ] && [[ "$out" == *"pid $ORPHAN is left in process group $WPID, which session s-U-15 ran in"* ]] && [ "$(sum)" = "$before" ]'
# So does a handoff whose new session could not start, which clears the session that handed off.
q set U-15 state=failed handoff=null spawn_failed=true; before=$(sum); q requeue U-15
check "DS-1870 AC1 so does the orphan of a session whose handoff failed to start" '[ $rc -ne 0 ] && [[ "$out" == *"pid $ORPHAN is left in process group $WPID"* ]] && [ "$(sum)" = "$before" ]'
kill -9 "$ORPHAN"; for _ in 1 2 3 4 5 6 7 8 9 10; do gone "$ORPHAN" && break; sleep 0.1; done; q requeue U-15
check "DS-1870 and once the orphan has ended it is requeued" '[ $rc -eq 0 ] && [ "$(f U-15 state)" = "\"triaged\"" ]'
# DS-1646: --end-paused builds the fresh session's handoff from the stopped session's transcript, read
# from its login's projects folder, so it starts again at the stage it stopped in.
LOGIN="$T/login"; mkdir -p "$LOGIN/projects/-wt-U-10"
running U-10; q set U-10 "$PAUSED"; worker U-10
echo "x" > "$T/wt/U-10/x.txt"
says "Running the spec next." > "$LOGIN/projects/-wt-U-10/s-U-10.jsonl"
out=$(CLAUDE_CONFIG_DIR="$LOGIN" node "$B/queue.mjs" requeue U-10 --end-paused 2>&1); rc=$?; wait "$WPID" 2>/dev/null
sha=$(git -C "$T/wt/U-10" rev-parse HEAD)
check "DS-1646 AC1 a move starts again at the stage it stopped in, from a handoff built from its transcript" \
  '[ $rc -eq 0 ] && [ "$(f U-10 handoff)" = "\"pending\"" ] && [ "$(f U-10 handoff_stage)" = "\"6\"" ] && [ "$(f U-10 login_moved.handoff)" = true ] && jq -e ".moved.wip.sha == \"$sha\" and .stage == \"6\"" "$T/state/handoffs/U-10.json" >/dev/null'
check "DS-1646 AC3 its line names the stage, the WIP commit and the handoff carried" '[[ "$out" == *"U-10 requeued: at Stage 6, WIP ${sha:0:12}, handoff carried from its transcript; "* ]]'
running U-11; q set U-11 "$PAUSED"; worker U-11; echo "x" > "$T/wt/U-11/x.txt"
out=$(CLAUDE_CONFIG_DIR="$LOGIN" node "$B/queue.mjs" requeue U-11 --end-paused 2>&1); rc=$?; wait "$WPID" 2>/dev/null
check "DS-1646 AC4 with no transcript to read it falls back to the WIP-only requeue and says so" \
  '[ $rc -eq 0 ] && [ "$(f U-11 handoff)" = null ] && [ "$(f U-11 login_moved.handoff)" = false ] && [ ! -e "$T/state/handoffs/U-11.json" ] && [[ "$out" == *"no handoff carried (no transcript of its session s-U-11 under $LOGIN/projects)"* ]]'
# A worker that exited at a limit and waits to resume its own session (resume=usage) is sent to a
# fresh one the same way, its worktree committed first.
q add U-6; q set U-6 state=triaged lane=A branch=fix/U-6 "worktree=$T/wt/U-6" session_id=s-u6 resume=usage 'resume_why=exited at a limit'
git -C "$T/repo" worktree add -q -b fix/U-6 "$T/wt/U-6"; echo "y" > "$T/wt/U-6/y.txt"
q requeue U-6
check "a ticket waiting to resume after a usage limit is requeued with its work committed" '[ $rc -eq 0 ] && [ "$(f U-6 resume)" = null ] && [ "$(f U-6 session_id)" = null ] && [ -z "$(git -C "$T/wt/U-6" status --porcelain)" ] && [[ "$out" == *"waiting to resume after a usage limit: its work so far is committed as"* ]]'
# An unfinished fix try's paused worker leaves its changes uncommitted, at the head that worker left,
# so the try spawns over them rather than being held on a commit no worker of it made.
running U-7; q set U-7 "$PAUSED" 'fix={"try":1,"of":2,"kind":"review","pr":88}'; echo "z" > "$T/wt/U-7/z.txt"; heads0=$(heads U-7)
q requeue U-7
check "a paused fix try's worktree is left uncommitted for the try" '[ $rc -eq 0 ] && [ "$(f U-7 state)" = "\"triaged\"" ] && [ "$(heads U-7)" = "$heads0" ] && [ -n "$(git -C "$T/wt/U-7" status --porcelain)" ] && [[ "$out" == *"left uncommitted for its fix try"* ]] && [[ "$(f U-7 worker_head)" =~ ^(null|undefined)$ ]]'
# One ended live by --end-paused may have committed since the pass last recorded its head: that head is
# recorded as its worker's, so the try is not held on the commit. One already gone (U-7) keeps the pass's record.
running U-9; q set U-9 "$PAUSED" 'fix={"try":1,"of":2,"kind":"review","pr":88}'; worker U-9
echo "w" > "$T/wt/U-9/w.txt"; git -C "$T/wt/U-9" add w.txt; git -C "$T/wt/U-9" commit -q -m "its own commit"
q requeue U-9 --end-paused; wait "$WPID" 2>/dev/null
check "a live paused fix try ended by --end-paused has its head recorded as its worker's" '[ $rc -eq 0 ] && gone "$WPID" && [ "$(f U-9 worker_head.sha)" = "\"$(git -C "$T/wt/U-9" rev-parse HEAD)\"" ]'
# A local worker on a cloud-origin PR (location=cloud, its PR from the cloud, no cloud fix out) is a
# local session: its paused worktree is committed like any other.
running U-8; q set U-8 "$PAUSED" location=cloud 'cloud={"session":"session_08","pr_at":"2026-11-27T00:00:00Z"}' result.pr=90; echo "c" > "$T/wt/U-8/c.txt"
q requeue U-8
check "a paused local worker on a cloud-origin PR is requeued with its work committed" '[ $rc -eq 0 ] && [ "$(f U-8 state)" = "\"triaged\"" ] && [ -z "$(git -C "$T/wt/U-8" status --porcelain)" ]'
# The commit a requeue makes of a paused worker's worktree is pushed (a branch already on origin, config
# §3 git-push yes), so the next spawn does not hold the worktree as unpushed work and stall the ticket.
git init -q --bare -b main "$T/origin.git"; git -C "$T/repo" remote add origin "$T/origin.git"; git -C "$T/repo" push -q origin main
origin_has(){ git --git-dir="$T/origin.git" rev-parse --verify -q "refs/heads/$1" 2>/dev/null; }
onorigin(){ running "$1"; git -C "$T/wt/$1" push -q -u origin "fix/$1"; q set "$1" "$PAUSED"; echo "$1" > "$T/wt/$1/$1.txt"; }
onorigin P-0
q requeue P-0
check "a paused worker's commit is not pushed while config §3 git-push is not yes, and says so" '[ $rc -eq 0 ] && [ "$(f P-0 state)" = "\"triaged\"" ] && [ "$(origin_has fix/P-0)" != "$(git -C "$T/wt/P-0" rev-parse HEAD)" ] && [[ "$out" == *"not pushed, as config §3 git-push is \"no\""* ]]'
printf '\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `git-push` | Push the ticket'"'"'s branch | `yes` | `yes` |\n' >> "$T/config.md"
onorigin P-1
q requeue P-1
check "a usage-paused gone worker's committed work is pushed to origin by the requeue" '[ $rc -eq 0 ] && [ "$(f P-1 state)" = "\"triaged\"" ] && [ "$(origin_has fix/P-1)" = "$(git -C "$T/wt/P-1" rev-parse HEAD)" ] && git --git-dir="$T/origin.git" log -1 --format=%s fix/P-1 | grep -q "^wip(P-1)" && [[ "$out" == *"on fix/P-1 and pushed to origin"* ]]'
check "so its branch is level with origin: no unpushed-work hold for the next spawn" '[ "$(git -C "$T/wt/P-1" rev-list --count origin/fix/P-1..HEAD)" = 0 ]'
onorigin P-2; worker P-2
q requeue P-2 --end-paused; wait "$WPID" 2>/dev/null
check "--end-paused's requeue pushes the ended worker's committed work to origin" '[ $rc -eq 0 ] && gone "$WPID" && [ "$(origin_has fix/P-2)" = "$(git -C "$T/wt/P-2" rev-parse HEAD)" ] && [[ "$out" == *"and pushed to origin"* ]]'
# Origin moved past the worktree's head (its branch rewritten elsewhere): the push is never forced, the
# requeue still lands, and the refusal is in its output for the person; the pass's worktree check holds it.
onorigin P-3
git clone -q "$T/origin.git" "$T/other" && git -C "$T/other" checkout -q fix/P-3 && git -C "$T/other" commit -q --allow-empty -m elsewhere && git -C "$T/other" push -q origin fix/P-3
before_p3=$(origin_has fix/P-3)
q requeue P-3
check "a push origin refuses leaves the commit local, says so, and the requeue still lands" '[ $rc -eq 0 ] && [ "$(f P-3 state)" = "\"triaged\"" ] && [ "$(origin_has fix/P-3)" = "$before_p3" ] && [ -z "$(git -C "$T/wt/P-3" status --porcelain)" ] && [[ "$out" == *"not pushed: git push origin fix/P-3 was refused"* ]]'
# A branch never pushed is left to its next worker: nothing holds it back, and no branch is made on origin.
running P-4; q set P-4 "$PAUSED"; echo x > "$T/wt/P-4/x.txt"
q requeue P-4
check "a branch not on origin yet is committed, not pushed" '[ $rc -eq 0 ] && [ -z "$(origin_has fix/P-4)" ] && [[ "$out" == *"not pushed, as fix/P-4 is not on origin yet"* ]]'
# A worktree switched off the ticket's branch: its commit is never pushed to the branch it is on, which
# its worker's push grant does not name.
onorigin P-5; git -C "$T/wt/P-5" checkout -q -b other-P-5; git -C "$T/wt/P-5" push -q origin other-P-5
before_p5=$(origin_has fix/P-5)
q requeue P-5
check "a worktree on another branch than its ticket's is committed there, not pushed" '[ $rc -eq 0 ] && [ "$(origin_has fix/P-5)" = "$before_p5" ] && [ "$(origin_has other-P-5)" != "$(git -C "$T/wt/P-5" rev-parse HEAD)" ] && [[ "$out" == *"not pushed, as it is on other-P-5, not the ticket"* ]]'
# Earlier commits its worker made and never pushed are the worker's: the requeue publishes none of them.
onorigin P-6; git -C "$T/wt/P-6" add -A; git -C "$T/wt/P-6" commit -q -m "its worker's own"; echo more > "$T/wt/P-6/more.txt"
before_p6=$(origin_has fix/P-6)
q requeue P-6
check "a branch with earlier unpushed commits of its worker's is committed, not pushed" '[ $rc -eq 0 ] && [ "$(origin_has fix/P-6)" = "$before_p6" ] && [[ "$out" == *"not pushed, as origin/fix/P-6 is not its parent"* ]]'
# A branch deleted on origin since the last fetch (its tracking ref stale) is never recreated.
onorigin P-7; git --git-dir="$T/origin.git" update-ref -d refs/heads/fix/P-7
q requeue P-7
check "a branch origin deleted since the last fetch is not recreated by the push" '[ $rc -eq 0 ] && [ -z "$(origin_has fix/P-7)" ] && [[ "$out" == *"not pushed: git push origin fix/P-7 was refused"* ]]'
# A commit touching a config §4 Env files path (copied in from the primary checkout, possibly holding
# credentials) stays local, naming the path.
printf '\n## 4. Desk\n| Field | Value |\n|---|---|\n| Env files | `.env.local` |\n' >> "$T/config.md"
onorigin P-8; echo SECRET=1 > "$T/wt/P-8/.env.local"
before_p8=$(origin_has fix/P-8)
q requeue P-8
check "a commit changing a config §4 Env files path is not pushed, and says which" '[ $rc -eq 0 ] && [ "$(origin_has fix/P-8)" = "$before_p8" ] && [[ "$out" == *"not pushed, as it changes .env.local, named in config §4 Env files"* ]]'
# Running and not paused: refused, its worker live or not (the pass records how a gone one ended).
running U-3; worker U-3
before=$(sum); q requeue U-3
check "DS-1056 AC3: a plain running ticket with a live worker is refused"             '[ $rc -ne 0 ] && [[ "$out" == *"U-3 is running: stop its worker first"* ]] && [ "$(sum)" = "$before" ] && kill -0 "$WPID"'
kill -9 -- "-$WPID" 2>/dev/null; wait "$WPID" 2>/dev/null
q requeue U-3
check "a plain running ticket with no worker is still the pass's"        '[ $rc -ne 0 ] && [[ "$out" == *"U-3 is running: stop its worker first"* ]] && [ "$(sum)" = "$before" ]'

# --why: the process-tree watchdog's stop says why in the park needs-you shows; a bare --why is refused.
running W-1; worker W-1
before=$(sum); q stop W-1 --why
check "a --why with no text is refused, changing nothing"                '[ $rc -ne 0 ] && [[ "$out" == *"usage: queue.mjs stop <TICKET> [--why"* ]] && [ "$(sum)" = "$before" ] && kill -0 "$WPID"'
q stop W-1 --why "ended by the process-tree watchdog: 400 processes, over worker-tree-max-procs 300"; wait "$WPID" 2>/dev/null
check "the stop's park names why, still read as stopped"                 '[ $rc -eq 0 ] && gone "$WPID" && [[ "$(f W-1 park.question)" == "\"held by orchestrator: stopped by queue.mjs stop at "*", ended by the process-tree watchdog: 400 processes, over worker-tree-max-procs 300; its work so far is "* ]] && [ "$(f W-1 park.kind)" = "\"stopped\"" ]'

running W-3; worker W-3
before=$(sum); q stop W-3 --session s-other
check "a --session the ticket no longer runs is refused, changing nothing"  '[ $rc -ne 0 ] && [[ "$out" == *"W-3 runs session s-W-3 now, not s-other"* ]] && [ "$(sum)" = "$before" ] && kill -0 "$WPID"'
q stop W-3 --why "ended" --session s-W-3; wait "$WPID" 2>/dev/null
check "a --session it still runs stops it"                              '[ $rc -eq 0 ] && gone "$WPID" && [ "$(f W-3 state)" = "\"parked\"" ]'
# A stop whose worktree cannot be committed (mid-merge) still ends and holds the worker: exit 11, and
# the watchdog's tick reads it as a stop, not a refusal.
running W-7; worker W-7; echo "$WPID s-W-7" > "$T/state/workers/W-7.pid"
: > "$T/wt/W-7/MERGE_HEAD_BLOCK"; git -C "$T/wt/W-7" rev-parse HEAD > "$(git -C "$T/wt/W-7" rev-parse --git-dir)/MERGE_HEAD"
out=$(PT="$B/proc-tree.mjs" node --input-type=module -e '
  const { treeTick } = await import(process.env.PT);
  const rows = { "worker-tree-max-procs": "1" };
  console.log(JSON.stringify(treeTick([{ name: null, state: process.argv[2], queue: process.argv[3] }], { get: (k) => rows[k] ?? null, standing: process.argv[2] })));' - "$T/state" "$DESK_QUEUE" 2>&1); rc=$?; wait "$WPID" 2>/dev/null
check "a stop that holds the ticket but cannot commit its work is still counted ended"  '[ $rc -eq 0 ] && gone "$WPID" && [[ "$out" == *"\"ended\":[\"W-7\"]"* ]] && [ "$(f W-7 state)" = "\"parked\"" ]'
rm -f "$(git -C "$T/wt/W-7" rev-parse --git-dir)/MERGE_HEAD"
running W-4; q set W-4 location=cloud session_id=null 'cloud={"session":"session_04"}'
before=$(sum); q stop W-4 --session s-W-4
check "a --session against a ticket now in a cloud session is refused before the cloud stop" '[ $rc -ne 0 ] && [[ "$out" == *"W-4 runs no local session now, not s-W-4"* ]] && [ "$(sum)" = "$before" ]'
# The process-tree watchdog's tick (proc-tree.mjs treeTick), as the supervisor runs it: a running worker
# whose tree is over worker-tree-max-procs is ended through queue.mjs stop and held, the counts in its
# park and a desk_tree_kill line in its log.
running W-2; worker W-2; mkdir -p "$T/state/workers"; echo "$WPID s-W-2" > "$T/state/workers/W-2.pid"
out=$(PT="$B/proc-tree.mjs" node --input-type=module -e '
  const { treeTick } = await import(process.env.PT);
  const rows = { "worker-tree-max-procs": "1" };
  const w = treeTick([{ name: null, state: process.argv[2], queue: process.argv[3] }], { get: (k) => rows[k] ?? null, standing: process.argv[2] });
  console.log(JSON.stringify(w));' - "$T/state" "$DESK_QUEUE" 2>&1); rc=$?; wait "$WPID" 2>/dev/null
check "the watchdog ends an over-limit tree and holds its ticket, naming the counts"  '[ $rc -eq 0 ] && gone "$WPID" && gone "$WCHILD" && [[ "$out" == *"\"ended\":[\"W-2\"]"* ]] && [[ "$(f W-2 park.question)" == *"ended by the process-tree watchdog: 2 processes, over worker-tree-max-procs 1"*"top commands: "* ]] && grep -q "\"type\":\"desk_tree_kill\"" "$T/state/logs/W-2.log"'

rm -rf "${T:?}"
echo "queue stop: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
