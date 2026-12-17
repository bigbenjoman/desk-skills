#!/usr/bin/env bash
# suite: pass releases due holds a live merge driver leaves behind (offline, fake gh)
# layer: L3
# shellcheck disable=SC2034
# shellcheck source=merge_driver_setup.sh
. "$(dirname "$0")/merge_driver_setup.sh"

cat > "$T/prs.json" <<'EOF'
{
  "101": { "head": "fix/T-1", "base": "main", "sha": "1111111111111111111111111111111111111111", "state": "merged", "draft": false, "checks": [] },
  "102": { "head": "fix/T-2", "base": "main", "sha": "2222222222222222222222222222222222222222", "state": "open", "draft": true, "checks": [] }
}
EOF
q init release-due
for k in T-1 T-2; do q add "$k" Task A; q set "$k" state=done "branch=fix/$k" "result.pr=10${k#T-}"; done
for k in T-3 T-4 T-5; do q add "$k" Task A; q set "$k" state=triaged "branch=fix/$k"; done
# An outside blocker already lifted from held_by still appears in the driver's exclusion field.
q hold T-3 T-1; q set T-3 held_outside=O-1
q hold T-4 T-1
q hold T-5 T-2; q set T-5 held_outside=O-1
# The shell owns the driver's lock but does not run a loop: a live driver that misses its release.
mkdir -p "$T/state/merge-driver.lock.d"; echo $$ > "$T/state/merge-driver.lock.d/pid"
AUTOPILOT_DRY_RUN=1 pj
check "DS-1716 dry run neither releases nor stamps a due hold" \
  '[ "$(qf T-3 .state)" = parked ] && [ "$(qf T-4 .release_due)" = null ] && js .message | grep -q "release due (dry run): T-3"'
pj
check "DS-1716 AC1 an excluded hold is released within this pass with a live driver" \
  '[ "$(qf T-3 .state)" = triaged ] && [ "$(qf T-3 .park)" = null ] && [ "$(qf T-3 .held_by)" = null ] && [ "$(qf T-3 .held_outside)" = null ] && js .message | grep -q "^released: T-3.*the merge driver excludes this hold"'
check "DS-1716 the release moves the ticket to the front" \
  '[ "$(jq -r ".tickets | keys_unsorted | .[0]" "$DESK_QUEUE")" = T-3 ]'
check "DS-1716 a planned hold gives the driver one pass and records when it fell due" \
  '[ "$(qf T-4 .state)" = parked ] && [ "$(qf T-4 .release_due.blockers[0])" = T-1 ] && [ "$(qf T-4 .release_due.at)" != null ] && [ "$(js ".release_due | join(\",\")")" = T-4 ]'
check "DS-1716 AC2 an open spine keeps its successor held" \
  '[ "$(qf T-5 .state)" = parked ] && [ "$(qf T-5 .release_due)" = null ]'
rm -rf "$T/state/merge-driver.lock.d"
out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" --deps "T-4:T-2" 2>&1)
check "DS-1716 a driver plan with an extra open predecessor misses the due release" \
  '[ "$(qf T-4 .state)" = parked ] && ! echo "$out" | grep -q "RELEASED T-4"'
mkdir -p "$T/state/merge-driver.lock.d"; echo $$ > "$T/state/merge-driver.lock.d/pid"
pj
check "DS-1716 a release still due on the next pass is made despite the live driver" \
  '[ "$(qf T-4 .state)" = triaged ] && [ "$(qf T-4 .held_by)" = null ] && [ "$(qf T-4 .release_due)" = null ] && [ "$(js ".release_due | length")" = 0 ] && js .message | grep -q "^released: T-4.*since the previous pass"'
check "DS-1716 AC2 a second pass still leaves the open spine hold" '[ "$(qf T-5 .state)" = parked ]'
# An old due read cannot override a blocker that is now open.
q hold T-4 T-2
q set T-4 'release_due={"at":"2026-12-15T12:00:00Z","blockers":["T-2"]}'
pj
check "DS-1716 AC2 a stale due read is cleared and cannot release an unmerged spine" \
  '[ "$(qf T-4 .state)" = parked ] && [ "$(qf T-4 .release_due)" = null ]'
rm -rf "$T/state/merge-driver.lock.d"
out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" --deps "T-4:T-2 T-5:T-2" 2>&1)
check "DS-1716 AC2 the driver also leaves an unmerged spine held" \
  '[ "$(qf T-4 .state)" = parked ] && [ "$(qf T-5 .state)" = parked ] && ! echo "$out" | grep -q "RELEASED T-[45]"'

finish release-due
