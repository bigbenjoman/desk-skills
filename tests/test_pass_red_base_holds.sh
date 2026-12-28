#!/usr/bin/env bash
# suite: pass: what held a red base's repair, and its time at a usage limit, on the spell's record (DS-2074)
# layer: L3
# covers: desk/bin/pass/repair-holds.mjs desk/bin/base-red-spells.mjs
# One red spell through the real pass.mjs, from its first pass to its green: no grant for a repair, the
# repair's start held at the account's usage limit, its start, its PR held by the merge driver, then the
# spell's line. The rules themselves are in tests/test_pass_base_gate.mjs. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
export DESK_QUEUE="$T/queue-h.json" DESK_AUTOPILOT_STATE="$T/state-h"; mkdir -p "$T/state-h/logs" "$T/state-h/merge-driver/said.1"
ago(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 1000).toISOString())' "$1"; }
MS=$(git -C "$T/repo" rev-parse main); SINCE=$(ago 600); K=base-red-main-20261228090000
# The merge driver's record of main, rewritten each loop, so a pass reads it as live.
red(){ printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"%s","since":"%s","at":"%s"}\n' "$MS" "$MS" "$K" "$SINCE" "$(ago 0)" > "$T/state-h/base-red.json"; }
pass(){ red; out=$(AUTOPILOT_BASE_PUSH_APPROVED="${1:-}" node "$B/pass.mjs" 2>&1); }
# Each hold on the batch's red record: its step, whether it still stands, and why.
holds(){ jq -r '.base_red.holds // [] | .[] | "\(.step) \(if .to then "over" else "on" end): \(.why)"' "$DESK_QUEUE"; }
q init h; q set-batch concurrency=2

pass
check "DS-2074 AC1 with no grant for a repair, the red record names that as what holds its start" \
  '[ "$(holds | wc -l | tr -d " ")" = 1 ] && holds | grep -q "^start on: config §3 batch-base-push is "'

q add "$K"; q set "$K" state=triaged lane=A "branch=fix/$K" admitted_by=base-red
q set-batch "usage_hold={\"since\":\"$(ago 60)\",\"type\":\"five_hour\",\"resets_at\":$(( $(date +%s) + 3600 )),\"preflight\":\"$K\",\"paused\":[]}"
pass 1
check "DS-2074 AC1 a repair waiting at a usage limit has its start held by it, the hold before it over" \
  '[ "$(field "$K" state)" = "\"triaged\"" ] && [ "$(holds | wc -l | tr -d " ")" = 2 ] && holds | head -1 | grep -q "^start over: " && holds | tail -1 | grep -q "^start on: .*5-hour usage limit"'
check "DS-2074 AC3 and the red record opens a pause, from the limit's start to its reset" \
  '[ "$(jq -c ".base_red.pauses | map([.from != null, .to, .until != null])" "$DESK_QUEUE")" = "[[true,null,true]]" ]'

q set-batch usage_hold=null
pass 1
check "DS-2074 AC1 AC3 once the limit lifts the repair starts, no hold stands and the pause has ended" \
  '[ "$(field "$K" state)" = "\"running\"" ] && ! holds | grep -q " on: " && [ "$(jq -c ".base_red.pauses | map(.to != null)" "$DESK_QUEUE")" = "[true]" ]'

# Its PR is ready and green, and the driver's last word on it, in this loop, is that merges are paused.
printf '#!/bin/sh\ncase "$*" in "pr view 91 "*) cat "%s/pr91.json" ;; esac\nexit 0\n' "$T" > "$T/stub/gh"
printf '{"state":"OPEN","number":91,"url":"https://github.com/acme/widgets/pull/91","isDraft":false,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","headRefOid":"%s","statusCheckRollup":[],"commits":[],"reviews":[],"comments":[]}\n' "$MS" > "$T/pr91.json"
q set "$K" state=done session_id=null result.pr=91
printf '%s\n' 7 '#91 not merging it this loop: merges are paused: no runner' > "$T/state-h/merge-driver/said.1/91"
pass 1; out="$(holds)"
check "DS-2074 AC2 a green repair PR the driver did not merge is held by the driver's own word on it" \
  'holds | tail -1 | grep -qF "merge on: the merge driver: #91 not merging it this loop: merges are paused: no runner"'

# The driver reads main green: the record goes, and the spell's line keeps what the passes read.
rm "$T/state-h/base-red.json"; out=$(node "$B/pass.mjs" 2>&1)
SPELL="$T/state-h/base-red-spells.jsonl"
check "DS-2074 AC1 AC2 the spell's line names each hold, every one ended" \
  '[ "$(bfield base_red)" = null ] && [ "$(jq -c "[.holds[] | [.step, .to != null]]" "$SPELL")" = "[[\"start\",true],[\"start\",true],[\"merge\",true]]" ]'
check "DS-2074 AC3 and its minutes at a usage limit" 'jq -e "(.pauses | length) == 1 and .paused_minutes > 0" "$SPELL" >/dev/null'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
