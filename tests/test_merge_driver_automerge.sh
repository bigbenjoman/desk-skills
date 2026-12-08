#!/usr/bin/env bash
# suite: merge driver: an auto-merge armed on an unfinished epic or promotion PR (offline, fake gh)
# layer: L3
# The real merge-driver.sh, promotion-owner.mjs and gate.mjs, one loop at a time, set up by
# merge_driver_setup.sh. The driver turns off an auto-merge armed on the batch's promotion or epic PR
# while it is not ready (batch-state.mjs promotionReadiness). A feature's promotion PR is disarmed under §3b
# "Promotion owner" shadow and on, and left under off; an epic PR, the driver's to merge, is disarmed
# whatever that row says, as every PR it holds is. Nothing is touched once the children are through, or
# with nothing armed.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# An origin holding main and the two batch bases, so queue.mjs can set each batch's base.
git init -q --bare "$T/origin.git"; git -C "$T/repo" remote add origin "$T/origin.git"
git -C "$T/repo" push -q origin main main:feat/TC main:feat/TE
SHAP=f701f701f701f701f701f701f701f701f701f701
SHAE=e601e601e601e601e601e601e601e601e601e601
# po_config <mode>: the base config with §3b Promotion owner at <mode>.
po_config(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `%s` |\n' "$1"; } > "$T/config-po.md"; }
aloop(){ out=$(DESK_CONFIG="$T/config-po.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 MERGE_DRIVER_PROMOTION_SECS="${PSECS:-0}" \
  bash "$B/merge-driver.sh" --tickets "$ATICKETS" 2>&1); rc=$?; }
armed(){ jq -r ".\"$1\".autoMerge" "$T/prs.json"; }
disarmed_calls(){ grep -c "^pr merge $1 --repo acme/widgets --disable-auto" "$T/gh.log" 2>/dev/null; }
# A feature batch on feat/TC: promotion PR #701 open, out of draft, auto-merge armed; child T-71
# as given (feature_setup <name> <T-71 fields>…), T-72 merged into the base.
feature_setup(){
  local name="$1"; shift
  : > "$T/gh.log"; : > "$T/merges.log"; rm -f "$SD"/promotion-owner-at "$SD"/epic-armed-*; q init "automerge-$name"
  q set-batch base=feat/TC feature=true 'promotion={"pr":701}'
  q add T-71 Story A; q set T-71 "$@"
  q add T-72 Story A; q set T-72 branch=fix/T-72 state=done result.pr=720 merged_at=2026-12-06T10:00:00Z
  jq -n --arg s "$SHAP" '{ "701": { head: "feat/TC", base: "main", sha: $s, state: "open", draft: false, autoMerge: true,
    title: "Feature: promote feat/TC to main", checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
  ATICKETS="T-71 T-72"
}

# ---- a feature's promotion PR: §3b Promotion owner on and shadow disarm, off, done or unarmed is left --
po_config on; feature_setup on state=running; aloop
check "promotion PR, children open, owner on: its armed auto-merge is turned off" \
  '[ "$(disarmed_calls 701)" = 1 ] && [ "$(armed 701)" = false ]'
check "and one line says why, naming the open child and the base" \
  'echo "$out" | grep -qF "#701 auto-merge disarmed: promotion PR, child(ren) T-71 not yet merged into feat/TC"'
check "and the disarm is recorded in the merge log, as every disarm is" \
  'grep "\"pr\":\"701\"" "$HOME/.desk-autopilot/merges.jsonl" | grep -q "\"event\":\"disarmed\""'
check "and the promotion PR is not merged" '[ ! -s "$T/merges.log" ]'

po_config shadow; feature_setup shadow state=running; aloop
check "promotion PR, children open, owner shadow: its armed auto-merge is turned off too" \
  '[ "$(disarmed_calls 701)" = 1 ] && [ "$(armed 701)" = false ] && echo "$out" | grep -qF "#701 auto-merge disarmed: promotion PR, child(ren) T-71 not yet merged into feat/TC"'
check "and the steps shadow only logs still are not taken: it stays in its owner record's shadow mode" \
  '[ "$(jq -r .promotion.owner.mode "$DESK_QUEUE")" = shadow ] && [ ! -s "$T/merges.log" ]'

po_config off; feature_setup off state=running; aloop
check "promotion PR, children open, owner off: nothing read, nothing disarmed" \
  '[ "$(disarmed_calls 701)" = 0 ] && [ "$(armed 701)" = true ] && ! echo "$out" | grep -q "disarm"'

po_config on; feature_setup through "branch=fix/T-71" "state=done" "result.pr=710" "merged_at=2026-12-06T11:00:00Z"; aloop
check "promotion PR, every child merged into the base: an armed auto-merge is left alone" \
  '[ "$(disarmed_calls 701)" = 0 ] && [ "$(armed 701)" = true ] && ! echo "$out" | grep -q "disarm"'

po_config on; feature_setup unarmed state=running
jq '."701".autoMerge = false' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; aloop
check "promotion PR, children open, nothing armed: nothing to disarm, nothing said" \
  '[ "$(disarmed_calls 701)" = 0 ] && ! echo "$out" | grep -q "disarm"'

# ---- an epic PR: held for its children, it is disarmed whatever §3b says, and read only when due -----
# epic_setup <name> [<T-61 fields>…]: epic T-600 on feat/TE, epic PR #601 open and armed; T-61 as given.
epic_setup(){
  local name="$1"; shift
  : > "$T/gh.log"; : > "$T/merges.log"; rm -f "$SD"/promotion-owner-at "$SD"/epic-armed-*; q init "automerge-$name"
  q set-batch base=feat/TE epic=T-600 feature=false 'promotion={"pr":601}'
  q add T-61 Story A; q set T-61 "$@"
  jq -n --arg s "$SHAE" '{ "601": { head: "feat/TE", base: "main", sha: $s, state: "open", draft: false, autoMerge: true,
    title: "T-600: promote feat/TE to main", checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
  ATICKETS="T-61"
}
po_config shadow; epic_setup open state=running; aloop
check "epic PR, a child not through, owner shadow: still held, and its armed auto-merge is turned off" \
  'echo "$out" | grep -qF "epic PR #601 HELD: child(ren) T-61 not yet closed out" && [ "$(disarmed_calls 601)" = 1 ] && [ "$(armed 601)" = false ]'
check "and one line says why, naming the open child" \
  'echo "$out" | grep -qF "#601 auto-merge disarmed: epic PR, child(ren) T-61 not yet closed out (merged into feat/TE, or dropped from the batch)"'
# Armed again within PROMOTION_OWNER_SECS: the held epic PR is not read again until it is due.
jq '."601".autoMerge = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
PSECS=300; aloop; PSECS=0
check "epic PR held: read for its auto-merge at most once every PROMOTION_OWNER_SECS, so no call every loop" \
  '[ "$(grep -c "^pr view 601 .*--json state,headRefOid,autoMergeRequest$" "$T/gh.log")" = 1 ] && [ "$(disarmed_calls 601)" = 1 ] && [ "$(armed 601)" = true ]'
aloop
check "and once due it is read, and disarmed, again" '[ "$(disarmed_calls 601)" = 2 ] && [ "$(armed 601)" = false ]'

po_config off; epic_setup off state=running; aloop
check "epic PR, a child not through, owner off: disarmed all the same, as every PR the driver holds" \
  '[ "$(disarmed_calls 601)" = 1 ] && [ "$(armed 601)" = false ]'

po_config on; epic_setup carried branch=fix/T-61 state=done result.pr=610 merged_at=2026-12-06T10:00:00Z "promotion_hold=infra/**: deploys"; aloop
check "epic PR, its children carried §4 Merge holds into the base: held for the person, and disarmed" \
  'echo "$out" | grep -qF "epic PR #601 HELD: its children carried §4 Merge holds into feat/TE" && [ "$(disarmed_calls 601)" = 1 ] && [ "$(armed 601)" = false ]'

po_config on; epic_setup through branch=fix/T-61 state=done result.pr=610 merged_at=2026-12-06T10:00:00Z; aloop
check "epic PR, every child through: an armed auto-merge is left alone" \
  '[ "$(disarmed_calls 601)" = 0 ] && ! echo "$out" | grep -q "#601 auto-merge disarmed"'

finish automerge
