#!/usr/bin/env bash
# suite: pass: a ticket left queued beside its triage record
# layer: L3
# The real pass.mjs and queue.mjs: a ticket `queued` with lane "?" beside a triage record older than a
# pass interval is admitted from that record in place; one whose admit is refused (a blocker that failed
# in the batch) is said once, naming queue.mjs admit, and not again on the next pass. A ticket whose last
# triage did not finish is not started (DS-1864). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up

export DESK_QUEUE="$T/queue-qt.json" DESK_AUTOPILOT_STATE="$T/state-qt"
mkdir -p "$T/state-qt/logs" "$T/state-qt/triage"
tri(){ printf '{"ticket": "%s", "type": "Bug", "lane": "A", "size": "M", "summary": "s", "branch": "fix/%s", "files_in_scope": [], "unknowns": [], "blockers": %s, "labels": []}\n' "$1" "$1" "$2" > "$T/state-qt/triage/$1.json"; }
old=2026-11-27T08:00:00Z
q init qt; q add F-1; q set F-1 state=failed lane=A
q add K-1; q add K-2; q add K-3
for k in K-1 K-2 K-3; do q set "$k" added_at=$old; done
tri K-1 '[]'; tri K-2 '[{"key": "F-1", "category": "new", "type": "Bug"}]'
touch -t 202611270800 "$T/state-qt/triage/K-1.json" "$T/state-qt/triage/K-2.json"

out=$(node "$B/pass.mjs" 2>&1)
check "DS-1407 AC2 a pass admits a ticket queued beside an old triage record, from that record" \
  '[ "$(field K-1 state)" != "\"queued\"" ] && [ "$(field K-1 lane)" = "\"A\"" ] && echo "$out" | grep -qF "K-1: queued beside its triage record and never admitted: admitted K-1 by pass in place of its queued entry"'
check "DS-1407 AC2 one whose admit is refused is said, naming queue.mjs admit" \
  '[ "$(field K-2 state)" = "\"queued\"" ] && echo "$out" | grep -F "K-2: queued beside its triage record and never admitted, and the admit was refused" | grep -qF "queue.mjs admit K-2"'
check "DS-1407 a queued ticket with no triage record is left as it is" '[ "$(field K-3 state)" = "\"queued\"" ] && ! echo "$out" | grep -q "K-3: queued beside"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1407 AC2 the refusal is not said again on the next pass" '[ "$(field K-2 state)" = "\"queued\"" ] && ! echo "$out" | grep -qF "K-2: queued beside"'

# DS-1864 AC3: no ticket starts on a triage that did not finish (its record set aside), whether it was
# triaged already (N-1) or a hold on it ends (N-2, behind N-0, merged). N-3 starts beside them, and N-1
# does once a triage of it finishes.
export DESK_QUEUE="$T/queue-un.json" DESK_AUTOPILOT_STATE="$T/state-un"; mkdir -p "$T/state-un/logs" "$T/state-un/triage"
q init un; q set-batch concurrency=5 concurrency_by=user
q add N-0; q add N-1; q add N-2; q add N-3
for k in N-1 N-2 N-3; do q set "$k" state=triaged lane=A "branch=fix/$k"; done
for k in N-1 N-2; do printf '{"ticket":"%s"}\n' "$k" > "$T/state-un/triage/$k.earlier.json"; done
q set N-0 state=done 'result={"pr":90}' merged_at=2026-11-27T08:00:00Z 'pr_status={"pr":90,"state":"MERGED","merged_at":"2026-11-27T08:00:00Z","checks":[]}'
q hold N-2 N-0
held=$(field N-2 state)
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1; DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1864 AC3 a triaged ticket whose re-triage failed does not start, and the pass says why" \
  '[ "$(field N-1 state)" = "\"triaged\"" ] && echo "$out" | grep -q "not spawning N-1.*: the last triage of each did not finish"'
check "DS-1864 AC3 nor does one whose hold has ended" \
  '[ "$held" = "\"parked\"" ] && [ "$(field N-2 state)" = "\"triaged\"" ] && echo "$out" | grep -q "not spawning N-2, N-1: the last triage of each did not finish"'
check "DS-1864 AC3 a ticket beside them starts" '[ "$(field N-3 state)" = "\"running\"" ]'
rm "$T/state-un/triage/N-1.earlier.json"
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1864 AC3 and it starts once a triage of it finishes" '[ "$(field N-1 state)" = "\"running\"" ] && [ "$(field N-2 state)" = "\"triaged\"" ]'

echo "pass queued triaged:$PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
