#!/usr/bin/env bash
# suite: pass: a refused PR status read stops the pass's reads (offline, fake gh)
# layer: L3
# The real pass.mjs, run through desk's gh wrapper onto the fake gh of merge_driver_setup.sh, which refuses
# PR status reads from the third on as a spent GitHub counter does: the wrapper writes the refusal hold,
# and the pass reads no more PR statuses that pass, leaving the rest unread, not failed.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- DS-1394 AC4: the third read is refused, so the pass asks for no more -------------------------
SHA=c111111111111111111111111111111111111111
printf '{' > "$T/prs.json"
for i in 1 2 3 4 5 6; do
  [ "$i" = 1 ] || printf ',' >> "$T/prs.json"
  printf '"19%s": { "head": "fix/T-9%s", "base": "main", "sha": "%s", "state": "open", "draft": true, "checks": [["test", "SUCCESS"]] }' "$i" "$i" "$SHA" >> "$T/prs.json"
done
printf '}\n' >> "$T/prs.json"
q init pr-refused
for i in 1 2 3 4 5 6; do q add "T-9$i" Task A; q set "T-9$i" "branch=fix/T-9$i" state=done "result.pr=19$i"; done
: > "$T/gh.log"; echo 3 > "$T/gh.refuse-from"
# The hold's end is pinned (DESK_GH_REFUSAL_RESET, no jitter): with gh's refusal carrying no reset, it is
# otherwise the next :05 plus up to a minute's random jitter, which the same-tree replay (DS-763 AC4)
# reads as a difference between two runs of identical code.
out=$(DESK_MIRROR_DIR="$T/mirror" DESK_GH_REFUSAL_RESET=4102444800 AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" 2>&1); rc=$?
rm -f "$T/gh.refuse-from"
reads=$(grep -c '^pr view 19[1-6] .*--json state,url,' "$T/gh.log")
check "DS-1394 AC4: the third PR status read is refused, and the pass asks GitHub for no more" '[ "$reads" = 3 ]'
check "DS-1394 AC1: the refusal the pass met wrote the machine's hold, through the gh wrapper" '[ -s "$T/mirror/budget-hold.json" ] && jq -e "[.[] | .until > (now * 1000)] | all and length == 1" "$T/mirror/budget-hold.json" >/dev/null'
check "the hold ends at the pinned reset, with no jitter, so two runs print the same end" 'jq -e "[.[] | .until == 4102444800000] | all" "$T/mirror/budget-hold.json" >/dev/null'
check "DS-1394 AC4: the refused PR and the three after it are unread, not failed, and the report says why" 'echo "$out" | grep -q "no more PRs were read this pass: 4 left unread, not failed"'
check "DS-1394 AC4: the two read before it keep their status" '[ "$(qf T-91 .pr_status.pr)" = 191 ] && [ "$(qf T-92 .pr_status.pr)" = 192 ] && [ "$(qf T-93 .pr_status)" = null ]'

finish pr-refused
