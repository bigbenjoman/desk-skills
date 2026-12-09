#!/usr/bin/env bash
# suite: merge driver: repaired PRs first and the merged-tree check (offline, fake gh)
# layer: L3
# budget: 365 DS-1418 (300 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: a
# repaired PR merges before a ready PR changing the same file, and §4 Merged-tree check holds a PR (or
# an epic PR) whose merge would break the tree (base-sync.mjs's prTreeCheck, and pass.mjs's fix try).
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- a repaired PR merges before a ready PR changing the same file; the hold ends itself ------------
SHAR=abcabcabcabcabcabcabcabcabcabcabcabcabc1; SHAP=abcabcabcabcabcabcabcabcabcabcabcabcabc2
HEADR=dddddddddddddddddddddddddddddddddddddddd
rploop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-401 T-402" 2>&1); rc=$?; }
# rp_setup <repaired draft> <repaired check> <finished ms ago> <ready PR files> [<repaired head recorded>]
rp_setup(){
  local at; at=$("$NODE" -p "new Date(Date.now()-$3).toISOString()")
  : > "$T/merges.log"
  # pr-files.json too: each scenario gives #411 other files at the same head SHA (DS-989 keeps them by head).
  find "$T/state" \( -name 'green-41*' -o -name 'dirty-41*' -o -name 'repaired-41*' -o -name 'pr-files.json' \) -delete
  q init repaired
  cat > "$T/prs.json" <<EOF
{
  "411": { "head": "fix/T-401", "base": "main", "sha": "$SHAP", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "files": $4 },
  "412": { "head": "fix/T-402", "base": "main", "sha": "$SHAR", "state": "open", "draft": $1, "checks": [["test", "$2"]], "files": ["src/shared.txt"] }
}
EOF
  q add T-401 Task A; q set T-401 branch=fix/T-401 state=done result.pr=411
  q add T-402 Task A; q set T-402 branch=fix/T-402 state=done result.pr=412
  q set T-402 "fix_tries=[{\"try\":1,\"head\":\"${5:-$HEADR}\",\"kind\":\"conflict\",\"at\":\"$at\",\"finished\":\"$at\"}]"
}
SHARED='["src/shared.txt"]'
rp_setup false SUCCESS 0 "$SHARED"; rploop; rploop
check "AC1 two ready PRs sharing a file: the repaired one, with the higher number, merges first" '[ "$(merged)" = 412 ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412 (T-402) does"'
rp_setup true SUCCESS 0 "$SHARED"; rploop; rploop
check "AC2 a ready PR behind a repaired PR not yet ready is not merged and names it" '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412"'
# Held on the first loop, its verdict is reused; once the hold ends it is read afresh, and merges the loop after.
rp_setup true SUCCESS 7200000 "$SHARED"; rploop; rploop; rploop
check "AC3 past 60 minutes the hold ends, logged, and the ready PR merges" '[ "$(merged)" = 411 ] && echo "$out" | grep -q "#411 hold behind repaired #412 (T-402) ended: 60 minutes since its repair"'
rp_setup false FAILURE 0 "$SHARED"; rploop; rploop
check "AC4 behind a red repaired PR the ready PR merges" '[ "$(merged)" = 411 ] && echo "$out" | grep -q "ended: it is red"'
rp_setup true SUCCESS 0 "$SHARED"; q set T-402 state=parked; rploop; rploop
check "AC4 behind a parked repaired PR the ready PR merges" '[ "$(merged)" = 411 ] && echo "$out" | grep -q "ended: it is parked or stuck"'
rp_setup false SUCCESS 0 '["src/other.txt"]'; rploop; rploop
check "AC5 sharing no file, the ready PR merges in its usual order" '[ "$(merged)" = 411 ] && ! echo "$out" | grep -q "HELD"'
rp_setup true SUCCESS 0 "$SHARED" "$SHAR"; rploop; rploop
check "a repair that never moved the head holds nothing" '[ "$(merged)" = 411 ]'
rp_setup true SUCCESS 0 "$SHARED"; jq '."412".mergeState = "DIRTY"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rploop; rploop
check "AC2 a repaired PR back in conflict is not ready, so the ready PR still waits for it" '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412"'
AT0=$("$NODE" -p "new Date().toISOString()")
rp_setup true SUCCESS 0 "$SHARED"; q set T-402 "fix_tries=[{\"try\":1,\"head\":\"$HEADR\",\"kind\":\"conflict\",\"at\":\"$AT0\",\"finished\":\"$AT0\"},{\"try\":2,\"head\":\"$SHAR\",\"kind\":\"conflict\",\"at\":\"$AT0\"}]"; rploop; rploop
check "AC2 while a second repair runs, the first finished one still holds the ready PR" '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412"'
# The driver reads #412 DIRTY at the old head, then a person pushes the repair.
pr412(){ jq --arg s "$1" --arg m "${2:-}" '."412".sha = $s | if $m == "DIRTY" then ."412".mergeState = "DIRTY" else del(."412".mergeState) end' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
hand_repair(){ pr412 "$HEADR" DIRTY; rploop; pr412 "$SHAR"; }
rp_setup false SUCCESS 7200000 "$SHARED"; hand_repair; rploop; rploop
check "AC1 a hand repair long after desk's last try: the repaired PR merges first" '[ "$(merged)" = 412 ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412"'
rp_setup true SUCCESS 0 "$SHARED"; q set T-402 'fix_tries=[]'; hand_repair; rploop; rploop
check "AC2 a hand repair with no desk try holds the ready PR" '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412"'
rp_setup true SUCCESS 7200000 "$SHARED"; q set T-402 "stuck={\"why\":\"still in conflict\",\"head\":\"$HEADR\"}"; hand_repair; rploop; rploop
check "AC2 a stuck record of the head that was in conflict does not end a hand repair's hold" '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD"'
rp_setup true SUCCESS 7200000 "$SHARED"; q set T-402 "stuck={\"why\":\"red\",\"head\":\"$SHAR\"}"; hand_repair; rploop; rploop
check "AC4 stuck again at the repaired head, the hold ends" '[ "$(merged)" = 411 ] && echo "$out" | grep -q "ended: it is parked or stuck"'
rp_setup true SUCCESS 7200000 "$SHARED"; hand_repair; rploop; printf '%s\t%s\n' "$(( $(date +%s) - 7200 ))" "$HEADR" > "$(find "$T/state" -name repaired-412)"; rploop; rploop
check "AC3 a hand repair's hold ends 60 minutes after it was seen" '[ "$(merged)" = 411 ] && echo "$out" | grep -q "ended: 60 minutes since its repair"'
rp_setup true SUCCESS 0 "$SHARED" "$SHAR"; q set T-402 'fix_tries=[]'; pr412 "$SHAR" DIRTY; rploop; pr412 "$SHAR"; rploop; rploop
check "out of DIRTY with no new push (the base moved): no repair, no hold" '[ "$(merged)" = 411 ]'

# ---- §4 Merged-tree check: two green PRs that each add the next migration revision ------------------
# Each adds a migration numbered 131 on top of main's 130, under its own filename: git merges both
# cleanly and GitHub says neither is BEHIND, so only the check sees the second leaves two heads.
write_rv_config
git init -q --bare "$T/tc-origin.git"
git -C "$T/repo" remote add origin "$T/tc-origin.git" 2>/dev/null || git -C "$T/repo" remote set-url origin "$T/tc-origin.git"
WT_BEFORE=$(git -C "$T/repo" worktree list | wc -l | tr -d ' ')
mkdir -p "$T/repo/migrations"; echo base > "$T/repo/migrations/130_base.py"
git -C "$T/repo" add migrations; git -C "$T/repo" commit -q -m m130; git -C "$T/repo" push -q origin main
TCMAIN=$(git -C "$T/repo" rev-parse HEAD)
tc_branch(){ # tc_branch <branch> <file> -> its head sha
  git -C "$T/repo" switch -q -c "$1" "$TCMAIN"; echo x > "$T/repo/migrations/$2"
  git -C "$T/repo" add migrations; git -C "$T/repo" commit -q -m "$2"; git -C "$T/repo" push -q origin "$1"
  git -C "$T/repo" rev-parse HEAD; git -C "$T/repo" switch -q main
}
SHA501=$(tc_branch fix/T-501 131_add_ai_model_data.py); SHA502=$(tc_branch fix/T-502 131_add_waitlist_invitations.py)
printf 'echo run >> %s\n' "$T/tc-runs" > "$T/tc-check.sh"
cat >> "$T/tc-check.sh" <<'EOF'
d=$(ls migrations 2>/dev/null | cut -d_ -f1 | sort | uniq -d)
[ -z "$d" ] && exit 0
touch stray.tmp; echo "Multiple head revisions are present: $d"; exit 1
EOF
HOLDS_ROW='| Merge holds | `none` |'; READY_ROW='| `pr-ready` | Undraft | `yes` | `yes` |'
conflict_rows(){ printf '%s\n| `pr-conflict-unreviewed` | Conflicts | `yes` | `%s` |\n| `pr-conflict-reviewed` | Conflicts | `yes` | `%s` |' "$READY_ROW" "$1" "$1"; }
TC=$(cat "$T/config.md"); TC=${TC/"$HOLDS_ROW"/"$HOLDS_ROW"$'\n'"| Merged-tree check | \`sh $T/tc-check.sh\` |"}
printf '%s\n' "$TC" > "$T/config-tc.md"
ROWS=$(conflict_rows yes); TCF=${TC/"$READY_ROW"/$ROWS}; printf '%s\n' "$TCF" > "$T/config-tc-fix.md"
ROWS=$(conflict_rows no); TCF=${TC/"$READY_ROW"/$ROWS}; printf '%s\n' "$TCF" > "$T/config-tc-no.md"
tcloop(){ out=$(DESK_CONFIG="${TC_CONFIG:-$T/config-tc.md}" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-501 T-502" 2>&1); rc=$?; }
: > "$T/merges.log"; q init tree-check
cat > "$T/prs.json" <<EOF
{
  "501": { "head": "fix/T-501", "base": "main", "sha": "$SHA501", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "502": { "head": "fix/T-502", "base": "main", "sha": "$SHA502", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
for k in T-501 T-502; do q add "$k" Task A; q set "$k" "branch=fix/$k" state=done "result.pr=50${k#T-50}"; done
tcloop; tcloop
check "DS-552: the first PR merges once its merged tree passes the check, which it says" '[ "$(merged)" = 501 ] && echo "$out" | grep -q "#501 merged into main at ${TCMAIN:0:9}, it passes §4 Merged-tree check"'
# GitHub's merge of #501 lands on origin's main.
git -C "$T/repo" push -q origin "$SHA501:refs/heads/main"
tcloop
check "DS-552 AC1: the second PR is not merged, and the log names the failed merged-tree check" \
  '[ "$(merged)" = 501 ] && echo "$out" | grep -q "#502 HELD: merged into main at ${SHA501:0:9}, it fails the merged-tree check \`sh $T/tc-check.sh\`: Multiple head revisions are present: 131 — not merging"'
check "DS-552 AC1: the hold is on the ticket for the pass, with the head and the check's output, not as merge_blocked" \
  '[ "$(qf T-502 .tree_check.head)" = "$SHA502" ] && [ "$(qf T-502 .tree_check.output)" = "Multiple head revisions are present: 131" ] && [ "$(qf T-502 .tree_check.base_sha)" = "$SHA501" ] && [ "$(qf T-502 .merge_blocked)" = null ]'
check "DS-552: the throwaway checkout is gone and the repo's worktrees are as they were" \
  '[ -z "$(find "$T/state" -name "tree-502-checkout")" ] && [ "$(git -C "$T/repo" worktree list | wc -l | tr -d " ")" = "$WT_BEFORE" ] && [ -z "$(git -C "$T/repo" status --porcelain)" ]'
: > "$T/tc-runs"; tcloop
check "DS-552: held at the same head and base, the next loop reads its kept result, runs no check and still does not merge" \
  '[ "$(merged)" = 501 ] && echo "$out" | grep -q "#502 HELD: merged into main" && [ ! -s "$T/tc-runs" ] && [ "$(find "$T/state" -name "tree-502-$SHA502-$SHA501-*.json" | wc -l | tr -d " ")" = 1 ]'
# A changed §4 row is not answered from the old row's kept result.
TCR=$(cat "$T/config.md"); TCR=${TCR/"$HOLDS_ROW"/"$HOLDS_ROW"$'\n'"| Merged-tree check | \`sh $T/tc-check.sh again\` |"}
printf '%s\n' "$TCR" > "$T/config-tc-row.md"
TC_CONFIG="$T/config-tc-row.md" tcloop
check "DS-552: a changed §4 Merged-tree check row runs the check again" '[ -s "$T/tc-runs" ] && echo "$out" | grep -q "#502 HELD: merged into main"'
# A check that timed out or never started says nothing about the tree: held this loop, not kept, not on the ticket.
q set T-502 tree_check=null
KEPT=$(find "$T/state" -name "tree-502-*.json" | wc -l | tr -d ' ')
STOP=$(DESK_CONFIG="$T/config-tc.md" node --input-type=module -e "
import { prTreeCheck } from '$B/base-sync.mjs';
const check = () => ({ command: 'sh slow.sh', output: 'it did not finish in 300s', stopped: true }); check.row = 'sh slow.sh';
console.log(JSON.stringify(prTreeCheck({ repo: '$T/repo', cache: '$T/state', dir: '$T/tc-stop-checkout', base: 'main', pr: 502, head: '$SHA502', check })));")
check "DS-552: a check that did not finish is an error, never a failure, and is not kept" \
  '[ "$(printf "%s" "$STOP" | jq -r .result)" = error ] && printf "%s" "$STOP" | jq -r .why | grep -q "did not finish" && [ "$(find "$T/state" -name "tree-502-*.json" | wc -l | tr -d " ")" = "$KEPT" ] && [ ! -e "$T/tc-stop-checkout" ]'
tcloop

# The pass: the held PR goes to a fix worker as a conflict does, with the check's output, and not to the person.
tcpass(){ out=$(DESK_CONFIG="$1" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?; }
cp "$DESK_QUEUE" "$T/tc-queue.json"
tcpass "$T/config-tc-fix.md"
check "DS-552 AC2: the next pass requeues the held PR for a merged-tree fix try" \
  'js .message | grep -q "fix try 1 of 2: T-502 requeued for PR #502 — fails §4 Merged-tree check merged into main" && [ "$(qf T-502 .fix.kind)" = conflict ] && [ "$(qf T-502 .fix.check.output)" = "Multiple head revisions are present: 131" ]'
check "DS-552 AC2: and it is not shown to the person" '! js ".waiting[], .stuck[]?" | grep -q "T-502"'
cp "$T/tc-queue.json" "$DESK_QUEUE"
tcpass "$T/config-tc-no.md"
check "DS-552: where §3 forbids a conflict worker, the person is told, naming the check" \
  'js ".waiting[]" | grep -q "^T-502: CONFLICT — PR #502 is out of draft and merged into main, fails §4 Merged-tree check \`sh $T/tc-check.sh\`, and config §3 pr-conflict-" && [ "$(qf T-502 .fix)" = null ]'
cp "$T/tc-queue.json" "$DESK_QUEUE"

# The fix worker renumbers its migration after main's and pushes: the new head passes, merges and clears the hold.
git -C "$T/repo" switch -q fix/T-502; git -C "$T/repo" merge -q --no-edit "$SHA501"
git -C "$T/repo" mv migrations/131_add_waitlist_invitations.py migrations/132_add_waitlist_invitations.py
git -C "$T/repo" commit -q -m renumber; SHA502B=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" push -q origin fix/T-502; git -C "$T/repo" switch -q main
jq --arg s "$SHA502B" '."502".sha = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
tcloop; tcloop
check "DS-552: renumbered, the PR merges and its hold is cleared" '[ "$(merged)" = "501 502" ] && [ "$(qf T-502 .tree_check)" = null ]'

# The epic PR too: main gained #501's migration since its base feat/TC last synced, so its merge is held.
git -C "$T/repo" switch -q -c feat/TC "$TCMAIN"; echo x > "$T/repo/migrations/131_epic_child.py"
git -C "$T/repo" add migrations; git -C "$T/repo" commit -q -m epic-child; git -C "$T/repo" push -q origin feat/TC
SHAEP=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" switch -q main
RVTC=$(cat "$T/config-rv.md"); RVTC=${RVTC/"$HOLDS_ROW"/"$HOLDS_ROW"$'\n'"| Merged-tree check | \`sh $T/tc-check.sh\` |"}
printf '%s\n' "$RVTC" > "$T/config-rv-tc.md"
vp 601 "$SHAEP" "$CLEAN"
: > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-*; q init tree-check-epic
q set-batch base=feat/TC epic=T-600 feature=false 'promotion={"pr":601}'
q add T-61 Story A; q set T-61 branch=fix/T-61 state=done result.pr=610 merged_at=2026-11-06T10:00:00Z
jq -n --arg s "$SHAEP" --arg pl "$T/vp-601.json" \
  '{ "601": { head: "feat/TC", base: "main", sha: $s, state: "open", draft: false, title: "T-600: promote feat/TC to main", payload: $pl, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
RV_TICKETS="T-61"; RV_CONFIG="$T/config-rv-tc.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-552: an epic PR whose merge into main fails the merged-tree check is held" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#601 HELD: merged into main at ${SHA501:0:9}, it fails the merged-tree check \`sh $T/tc-check.sh\`: Multiple head revisions are present: 131 — not merging; noted on the batch'"'"'s promotion for the person"'
check "DS-552: and the hold is noted on the queue's promotion, which the pass reports, not left in the log alone" \
  '[ "$(jq -r .promotion.merge_blocked "$DESK_QUEUE")" = "merged-tree check: merged into main at ${SHA501:0:9}, it fails the merged-tree check \`sh $T/tc-check.sh\`: Multiple head revisions are present: 131" ]'
# The base renumbers its migration after main's: the epic PR passes, its note is cleared and it merges.
git -C "$T/repo" switch -q feat/TC; git -C "$T/repo" merge -q --no-edit "$SHA501"
git -C "$T/repo" mv migrations/131_epic_child.py migrations/132_epic_child.py; git -C "$T/repo" commit -q -m renumber
SHAEP=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" push -q origin feat/TC; git -C "$T/repo" switch -q main
vp 601 "$SHAEP" "$CLEAN"; jq --arg s "$SHAEP" '."601".sha = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-tc.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-552: renumbered, the epic PR passes, its note is cleared and it merges" '[ "$(merged)" = 601 ] && [ "$(jq -r .promotion.merge_blocked "$DESK_QUEUE")" = null ]'

# DS-1151: a feature batch's open promotion PR gets one owner record, the driver's, and once green with the
# base gate passed at its head the driver takes it out of draft under §3b Promotion owner on; in shadow it
# only records and says what it would do.
SHAFT=$(git -C "$T/repo" rev-parse origin/feat/TC)
vp 701 "$SHAFT" "$CLEAN"
: > "$T/merges.log"; rm -f "$SD"/green-* "$SD/promotion-owner-at"; q init promotion-owner
q set-batch base=feat/TC feature=true 'promotion={"pr":701}' "gate={\"state\":\"passed\",\"sha\":\"$SHAFT\"}"
q add T-71 Story A; q set T-71 branch=fix/T-71 state=done result.pr=710 merged_at=2026-11-06T10:00:00Z
jq -n --arg s "$SHAFT" --arg pl "$T/vp-701.json" \
  '{ "701": { head: "feat/TC", base: "main", sha: $s, state: "open", draft: true, title: "Feature: promote feat/TC to main", payload: $pl, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
{ cat "$T/config-rv.md"; printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `%s` |\n' shadow; } > "$T/config-po.md"
RV_TICKETS="T-71"; RV_CONFIG="$T/config-po.md"; MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1151 AC1/AC2: the feature's promotion PR has one owner record, the driver's, with its next step and since" \
  '[ "$(jq -r ".promotion.owner | \"\(.pr) \(.owner) \(.next) \(.mode)\"" "$DESK_QUEUE")" = "701 driver undraft it shadow" ] && [ "$(jq -r .promotion.owner.since "$DESK_QUEUE")" != null ]'
check "DS-1151 shadow: it says it would undraft it, and leaves it in draft" \
  'echo "$out" | grep -q "#701 promotion PR (shadow): would undraft it" && [ "$(jq -r ".\"701\".draft" "$T/prs.json")" = true ]'
{ cat "$T/config-rv.md"; printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `%s` |\n' on; } > "$T/config-po.md"
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1151 AC5: on, green with the base gate passed at its head, the driver takes it out of draft" \
  'echo "$out" | grep -q "#701 promotion PR: green with the base gate passed at its head, so it is out of draft" && [ "$(jq -r ".\"701\".draft" "$T/prs.json")" = false ]'
check "DS-1151 AC5: and the gate's record says it is ready, as when the base gate undrafts it" \
  '[ "$(jq -r .gate.ready "$DESK_QUEUE")" = true ] && [ "$(jq -r .gate.note "$DESK_QUEUE")" = null ]'
# Merged as feature mode records it (promotion.merged), the record goes, so needs-you raises nothing from it.
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
q set-batch 'promotion.merged=[{"pr":701}]'
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1151 AC6: a promotion recorded merged has its owner record cleared" \
  '[ "$(jq -r .promotion.owner "$DESK_QUEUE")" = null ] && echo "$out" | grep -q "#701 promotion PR: owner record cleared (#701 merged)"'
# Turned off, a record left from before is cleared too.
q set-batch 'promotion.merged=[]' 'promotion.owner={"pr":701,"owner":"driver","next":"a person merges it","owned":true,"since":"2026-11-01T00:00:00Z","mode":"on"}'
{ cat "$T/config-rv.md"; printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `%s` |\n' off; } > "$T/config-po.md"
MERGE_DRIVER_PROMOTION_SECS=0 rvloop; RV_CONFIG=""
check "DS-1151 off: an owner record left from before is cleared" \
  '[ "$(jq -r .promotion.owner "$DESK_QUEUE")" = null ] && echo "$out" | grep -q "owner record cleared (config §3b Promotion owner is off)"'

# DS-1152: the driver merges the feature's green promotion PR pinned to its head, on §3b Promotion merge
# yes alone where main does not deploy prod, else only on an approval recorded at its head and target.
OLDFT=f00df00df00df00df00df00df00df00df00df00d
# po_merge <Promotion merge row or -> <Main deploys production row or ->: config-po.md, Promotion owner on.
po_merge(){
  { cat "$T/config-rv.md"; [ "$2" = - ] || echo "| Main deploys production | \`$2\` |"
    printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `on` |\n'
    [ "$1" = - ] || echo "| Promotion merge | \`$1\` |"; } > "$T/config-po.md"
}
# po_ready: the batch's promotion PR #701 open, out of draft and green at $SHAFT, into main.
po_ready(){
  : > "$T/merges.log"; rm -f "$SD"/green-* "$SD/promotion-owner-at"; q init promotion-merge
  q set-batch base=feat/TC feature=true 'promotion={"pr":701}' "gate={\"state\":\"passed\",\"sha\":\"$SHAFT\"}"
  q add T-71 Story A; q set T-71 branch=fix/T-71 state=done result.pr=710 merged_at=2026-11-06T10:00:00Z
  # mergedAt: the time the fake gh gives once it is merged (read only after a merge).
  jq -n --arg s "$SHAFT" --arg pl "$T/vp-701.json" \
    '{ "701": { head: "feat/TC", base: "main", sha: $s, state: "open", draft: false, title: "Feature: promote feat/TC to main", payload: $pl, checks: [["test", "SUCCESS"]], mergedAt: "2026-12-06T09:00:00Z" } }' > "$T/prs.json"
}
promoloop(){ RV_TICKETS="T-71"; RV_CONFIG="$T/config-po.md"; MERGE_DRIVER_PROMOTION_SECS=0 rvloop; RV_CONFIG=""; }
merged_at(){ grep "^$1 " "$T/merges.log" | cut -d' ' -f3; }
approve(){ out=$(DESK_CONFIG="$T/config-po.md" node "$B/promotion-owner.mjs" approve "$@" 2>&1); rc=$?; }

# Two loops: the merge path confirms a green head on one loop and merges it on the next.
promo2(){ promoloop; promoloop; }
po_merge - no; po_ready; promo2
check "DS-1152 AC6: Promotion merge unset, the green promotion PR is left to a person, as today" \
  '[ -z "$(merged)" ] && [ "$(jq -r .promotion.owner.next "$DESK_QUEUE")" = "a person merges it" ]'
po_merge no no; po_ready; promo2
check "DS-1152 AC6: Promotion merge no, the same" '[ -z "$(merged)" ]'
po_merge yes no; po_ready; promo2
check "DS-1152 AC1: Promotion merge yes, main deploys prod no: merged on the merge path, pinned to its head" \
  '[ "$(merged)" = 701 ] && [ "$(merged_at 701)" = "$SHAFT" ] && echo "$out" | grep -q "#701 promotion PR at ${SHAFT:0:9} into main: merging on §3b Promotion merge yes, with §4 Main deploys production no" && echo "$out" | grep -q "#701 gate GREEN at ${SHAFT:0:9}"'
check "DS-1152 AC1: as a merge commit, never squashed" 'grep -q "^pr merge 701 --repo acme/widgets --merge --match-head-commit $SHAFT" "$T/gh.log"'
check "DS-1152 AC1: its merge is recorded on the queue's promotion" '[ "$(jq -r ".promotion.merged_at // empty" "$DESK_QUEUE")" = 2026-12-06T09:00:00Z ] && echo "$out" | grep -q "#701 epic PR merged: recorded on the queue"'
po_merge yes no; po_ready
printf '%s' "node '$B/queue.mjs' set-batch 'promotion={\"pr\":702}'" > "$T/gh.aftermerge"
promo2
check "DS-1152 C2: the pass replaced the promotion with the next PR after the merge: #701's merge is not written onto #702's record" \
  '[ ! -e "$T/gh.aftermerge" ] && [ "$(merged)" = 701 ] && [ "$(jq -r ".promotion | \"\(.pr) \(.merged_at // \"-\")\"" "$DESK_QUEUE")" = "702 -" ] && echo "$out" | grep -q "#701 epic PR merge not recorded on the queue"'
rm -f "$T/gh.aftermerge"
po_merge yes no; po_ready; q set T-71 'promotion_hold=infra — infra/**'; promo2
check "DS-1152 C3: a promotion whose children carried §4 Merge holds is left to a person, on the row too" \
  '[ -z "$(merged)" ] && [ "$(jq -r .promotion.owner.next "$DESK_QUEUE")" = "a person merges it: its children carried §4 Merge holds into feat/TC" ]'
po_merge yes yes; po_ready; promo2
check "DS-1152 AC5: main deploys prod yes, no approval: nothing merges, and the step waits on the person's approval" \
  '[ -z "$(merged)" ] && [ "$(jq -r ".promotion.owner | \"\(.gate) \(.target) \(.next)\"" "$DESK_QUEUE")" = "prod main a person approves merging it at its head" ]'
po_merge yes -; po_ready; promo2
check "DS-1152 AC5: main deploys prod unset reads as yes" '[ -z "$(merged)" ] && [ "$(jq -r .promotion.owner.gate "$DESK_QUEUE")" = prod ]'
approve 701 "$OLDFT" main
check "DS-1152 AC2 negative: an approval of a head the PR has moved from is refused, and nothing is recorded" \
  '[ "$rc" = 1 ] && echo "$out" | grep -q "PR #701 is now at ${SHAFT:0:12} into main, not ${OLDFT:0:12} into main as you approved" && [ "$(jq -r .promotion_approval "$DESK_QUEUE")" = null ]'
approve 701 "$SHAFT" release
check "DS-1152 AC2 negative: so is one of a target it is not into" '[ "$rc" = 1 ] && [ "$(jq -r .promotion_approval "$DESK_QUEUE")" = null ]'
approve 701
check "DS-1152 AC2 negative: the head and target shown are required" '[ "$rc" = 2 ] && echo "$out" | grep -q "usage: promotion-owner.mjs approve <pr> <head sha, 40 hex> <target branch>"'
approve 701 "$SHAFT" main
check "DS-1152 AC2: approve records the PR, the head and the target shown, while the PR is still there" \
  '[ "$rc" = 0 ] && [ "$(jq -r ".promotion_approval | \"\(.pr) \(.head) \(.target)\"" "$DESK_QUEUE")" = "701 $SHAFT main" ] && echo "$out" | grep -q "recorded your approval of promotion PR #701 at ${SHAFT:0:12} into main"'
approve 702 "$SHAFT" main
check "DS-1152 AC2 negative: a PR that is not the batch's promotion is refused, and nothing changes" \
  '[ "$rc" = 1 ] && echo "$out" | grep -q "PR #702 is not the open promotion PR" && [ "$(jq -r .promotion_approval.pr "$DESK_QUEUE")" = 701 ]'
promo2
check "DS-1152 AC3: the approval matches the head and target: merged on the merge path, pinned to it" \
  '[ "$(merged)" = 701 ] && [ "$(merged_at 701)" = "$SHAFT" ] && echo "$out" | grep -q "#701 promotion PR at ${SHAFT:0:9} into main: merging on your approval of ${SHAFT:0:9} into main"'
po_ready; q set-batch "promotion_approval={\"pr\":701,\"head\":\"$SHAFT\",\"target\":\"release\"}"; promo2
check "DS-1152 AC3: an approval of another target is refused" '[ -z "$(merged)" ] && [ "$(jq -r .promotion.owner.gate "$DESK_QUEUE")" = prod ]'
po_ready; q set-batch "promotion_approval={\"pr\":701,\"head\":\"$OLDFT\",\"target\":\"main\"}"; promoloop
check "DS-1152 AC4: the head moved since the approval: nothing merges and the approval is void" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#701 promotion PR: the approval at ${OLDFT:0:9} into main is void: the PR is now at ${SHAFT:0:9} into main, so it is not merged on it"'
check "DS-1152 AC4: and the step asks the person again" '[ "$(jq -r .promotion.owner.gate "$DESK_QUEUE")" = prod ]'
check "DS-1152 C5: the approval on the queue is left as it was, never rewritten by the driver" '[ "$(jq -r .promotion_approval.head "$DESK_QUEUE")" = "$OLDFT" ]'
promoloop
check "DS-1152 AC4: a void approval still merges nothing on the next loop" '[ -z "$(merged)" ]'
# AC3 on the merge path itself: the owner record said merge, but the approval no longer covers the head.
po_ready; q set-batch "promotion_approval={\"pr\":701,\"head\":\"$OLDFT\",\"target\":\"main\"}" \
  "promotion.owner={\"pr\":701,\"owner\":\"driver\",\"next\":\"the merge driver merges it at the head you approved\",\"owned\":true,\"head\":\"$OLDFT\",\"since\":\"2026-11-06T10:00:00Z\",\"mode\":\"on\",\"merge\":\"approval\"}"
# The owner's look is not due, so only the merge path reads the PR.
date +%s > "$SD/promotion-owner-at"; RV_TICKETS="T-71"; RV_CONFIG="$T/config-po.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-1152 AC3: the merge path reads the grant again, and refuses a head the approval does not cover" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#701 promotion PR at ${SHAFT:0:9}, HELD: your approval at ${OLDFT:0:9} into main is void"'
# The owner record said merge on the row, but a child joined the batch since and is not merged into the
# base: the merge path reads the children afresh (promotionReadiness), not the record.
po_merge yes no; po_ready; q add T-72 Story B
q set-batch "promotion.owner={\"pr\":701,\"owner\":\"driver\",\"next\":\"the merge driver merges it\",\"owned\":true,\"head\":\"$SHAFT\",\"since\":\"2026-11-06T10:00:00Z\",\"mode\":\"on\",\"merge\":\"standing\"}"
date +%s > "$SD/promotion-owner-at"; RV_TICKETS="T-71 T-72"; RV_CONFIG="$T/config-po.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-1152 the merge path refuses a promotion PR whose children are not all merged, whatever the owner record says" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#701 promotion PR at ${SHAFT:0:9}, HELD: child(ren) T-72 not yet merged into feat/TC"'

finish tree
