#!/usr/bin/env bash
# suite: merge driver: clean review verdicts and epic PRs (offline, fake gh)
# layer: L3
# budget: 555 DS-1418 (461 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: a PR
# merges on a clean desk-review verdict at its head (carried across a clean base merge, by the review
# account, under the review-reuse lever), and an epic batch's PR into main (and pass.mjs on its hold).
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- DS-433: every PR merges on a clean desk-review at its head, whatever its title, with no approval --
write_rv_config
# rv_prs "<n> <branch> <sha> <title> [<feedback>]"...: open, ready, green PRs read from vp-<n>.json, each a ticket T-<n>.
rv_prs(){
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-*; echo '{}' > "$T/prs.json"; q init "merge-rv-$1"; shift; RV_TICKETS=""
  local row n br sha title fb
  for row in "$@"; do
    IFS='|' read -r n br sha title fb <<EOF_ROW
$row
EOF_ROW
    jq --arg n "$n" --arg br "$br" --arg sha "$sha" --arg t "$title" --arg fb "$fb" --arg pl "$T/vp-$n.json" \
      '.[$n] = { head: $br, base: "main", sha: $sha, state: "open", draft: false, title: $t, feedback: $fb, payload: $pl, checks: [["test", "SUCCESS"]] }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
    q add "T-$n" Story A; q set "T-$n" "branch=$br" state=done "result.pr=$n"
    RV_TICKETS="$RV_TICKETS T-$n"
  done
}
SHA201=d201111111111111111111111111111111111111; SHA202=d202222222222222222222222222222222222222; SHA203=d203333333333333333333333333333333333333

vp 201 "$SHA201" "$CLEAN"
rv_prs ac1 "201|feat/T-201|$SHA201|feat(rail): T-201 live classes|"
rvloop; rvloop
check "DS-433 AC1: a green feat PR with a clean verdict at its head and no approval merges, pinned to that head" '[ "$(merged)" = 201 ] && grep -qx "201 main $SHA201" "$T/merges.log"'
check "DS-433 AC1: and nothing is left for needs-you" '[ "$(qf T-201 .merge_blocked)" = null ]'

vp 201 "$SHA202" "$CLEAN"
rv_prs ac2 "201|feat/T-201|$SHA201|feat(rail): T-201 live classes|"
rvloop; rvloop
check "DS-433 AC2: a clean verdict for an older head does not merge it, and it is held for the review" '[ -z "$(merged)" ] && echo "$out" | grep -q "#201 green at d20111111, HELD with no clean review at its head: its review verdict is for d20222222, not the head d20111111" && [ ! -e "$SD/green-201" ]'
vp 201 "$SHA201" "$CLEAN"
rvloop; rvloop
check "DS-433 AC2: once a clean verdict is posted at the head, it merges with no other answer" '[ "$(merged)" = 201 ] && grep -qx "201 main $SHA201" "$T/merges.log"'

# ---- DS-1247: a PR's review threads are read once in a loop, and afresh on the next -----------------
# threads_reads <n>: how many times gh.log sent PR #n's review-threads query.
threads_reads(){ grep -cF -- "-F n=$1 -f query=" "$T/gh.log"; }
vp 201 "$SHA202" "$CLEAN"
rv_prs reads "201|feat/T-201|$SHA201|feat(rail): T-201 live classes|"
rvloop
check "DS-1247 AC1: a green PR's feedback and verdict reads send its review-threads query once in the loop" '[ "$(threads_reads 201)" = 1 ] && echo "$out" | grep -q "#201 green at d20111111, HELD with no clean review at its head: its review verdict is for d20222222"'
# One driver process loops three times: the thread holding it in loop 1 is gone by loop 2, so loop 2 reads
# it afresh, marks the PR green on its clean verdict, and loop 3 merges it. A read kept from loop 1 would hold it.
vp 201 "$SHA201" "$CLEAN"
jq --arg n 201 '.[$n].extra = [{ id: "X", isResolved: false, path: "src/a.txt", line: 1, comments: { nodes: [{ author: { login: "someone" }, body: "a comment", pullRequestReview: null }] } }]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
printf '#!/bin/sh\njq %s "%s/prs.json" > "%s/prs.tmp" && mv "%s/prs.tmp" "%s/prs.json"\n' "'del(.[\"201\"].extra)'" "$T" "$T" "$T" "$T" >"$T/between.1"; chmod +x "$T/between.1"
: > "$T/gh.log"; rm -f "$T/sleeps"
out=$(PATH="$T/loopstub:$PATH" FAKE_LOOPS=3 FAKE_BETWEEN="$T/between" DESK_CONFIG="$T/config-rv.md" MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$RV_TICKETS" 2>&1)
rm -f "$T/between.1" "$T/sleeps"
check "DS-1247 AC2: in one driver, a thread open in loop 1 holds it" 'echo "$out" | grep -q "#201 has outstanding review feedback (.*, 1 unresolved)"'
check "DS-1247 AC2: loop 2 reads the threads afresh, so once the thread is gone it merges, with one threads read a loop" '[ "$(merged)" = 201 ] && grep -qx "201 main $SHA201" "$T/merges.log" && [ "$(threads_reads 201)" = 3 ]'

vp 201 "$SHA201" -
vp 202 "$SHA202" 'p0=0 p1=0 p2=1 deferred=0 gaps=0 unrefuted=0 partial=0'
vp 203 "$SHA203" 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0' '<!-- desk-review:carried v=1 p2=2 since=d200000000000000000000000000000000000000 -->'
rv_prs p2 "201|fix/T-201|$SHA201|fix: T-201 no review|" "202|fix/T-202|$SHA202|fix: T-202 an open P2|" "203|fix/T-203|$SHA203|fix: T-203 carried P2s|"
rvloop; rvloop
check "DS-433: a PR with no verdict at all is held" 'echo "$out" | grep -q "#201 green at d20111111, HELD with no clean review at its head: no desk-review verdict is posted on it"'
check "DS-433: an uncarried P2 at the head holds it" 'echo "$out" | grep -q "#202 green at d20222222, HELD with no clean review at its head: its review verdict at d20222222 is not clean (p2=1)"'
check "DS-433: P2s carried on the carried line do not hold it, and only it merges" '[ "$(merged)" = 203 ] && grep -qx "203 main $SHA203" "$T/merges.log"'

vp 201 "$SHA201" "$CLEAN"
rv_prs ac3 "201|feat/T-201|$SHA201|feat(rail): T-201 live classes|REVIEW_REQUIRED 0"
rvloop; rvloop
check "DS-433 AC3: where GitHub requires an approving review, a green cleanly reviewed feat PR stays held and needs-you asks" '[ -z "$(merged)" ] && [ "$(qf T-201 .merge_blocked)" = "approval: an approving review is required at d20111111: a person approves it before desk merges it" ]'
check "a required review's note reads as an approval" 'note_is approve T-201'

sed 's/| `autopilot-merge` | Merge batch PRs | `no` | `yes` |/| `autopilot-merge` | Merge batch PRs | `no` | `no` |/' "$T/config-rv.md" > "$T/config-rv-no.md"
vp 201 "$SHA201" "$CLEAN"
rv_prs ac4 "201|feat/T-201|$SHA201|feat(rail): T-201 live classes|"
RV_CONFIG="$T/config-rv-no.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-433 AC4: under §3 autopilot-merge no, a green cleanly reviewed feat PR is not merged" '[ -z "$(merged)" ] && [ $rc -eq 1 ] && echo "$out" | grep -q "the driver merges nothing"'

# DS-1133 AC4: with no merge grant, a ready PR's review fix try pushes CI-first, so its green head
# gets a review try, and the pass does not put that head to the person to merge meanwhile. A red check's
# fix try after it posts no verdict either, so the head it leaves is still owed the review.
SHA200=d200000000000000000000000000000000000000
vp 201 "$SHA201" -
rv_prs owed "201|fix/T-201|$SHA201|fix: T-201 a bug|"
q set T-201 "fix={\"try\":1,\"of\":2,\"pr\":201,\"head\":\"$SHA200\",\"kind\":\"checks\",\"what\":\"w\",\"at\":\"2026-12-01T00:00:00Z\",\"finished\":\"2026-12-01T01:00:00Z\"}" \
  "fix_tries=[{\"try\":1,\"head\":\"d1ffffffffffffffffffffffffffffffffffffff\",\"kind\":\"review\",\"ready\":true,\"what\":\"w\",\"at\":\"2026-11-30T00:00:00Z\"},{\"try\":1,\"head\":\"$SHA200\",\"kind\":\"checks\",\"what\":\"w\",\"at\":\"2026-12-01T00:00:00Z\"}]"
out=$(DESK_CONFIG="$T/config-rv-no.md" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?
check "DS-1133 AC4: with no merge grant, the green head a CI-first try left gets a review try, marked owed" '[ "$(qf T-201 .fix.kind)" = rereview ] && [ "$(qf T-201 .fix.owed)" = true ] && [ "$(qf T-201 .fix.head)" = "$SHA201" ] && [ "$(qf T-201 ".fix_tries[-1].ready")" = true ]'
check "DS-1133 AC4: and it is held, as nothing for the person to do, not put to them to merge" 'echo "$out" | jq -r ".message" | grep -qF "T-201: MERGE HELD — PR #201 is out of draft and green, but this pass sent it a review try" && ! echo "$out" | jq -r ".waiting[]" | grep -q "T-201:"'
# The same owed head with changes requested on it: whatever route the fix tries step takes, the person is
# never told to merge it, and the line still says it waits (DS-203's CHANGES REQUESTED keeps its hold).
vp 201 "$SHA201" -
rv_prs owedcr "201|fix/T-201|$SHA201|fix: T-201 a bug|CHANGES_REQUESTED 0"
q set T-201 "fix={\"try\":1,\"of\":2,\"pr\":201,\"head\":\"$SHA200\",\"kind\":\"checks\",\"what\":\"w\",\"at\":\"2026-12-01T00:00:00Z\",\"finished\":\"2026-12-01T01:00:00Z\"}" \
  "fix_tries=[{\"try\":1,\"head\":\"d1ffffffffffffffffffffffffffffffffffffff\",\"kind\":\"review\",\"ready\":true,\"what\":\"w\",\"at\":\"2026-11-30T00:00:00Z\"},{\"try\":1,\"head\":\"$SHA200\",\"kind\":\"checks\",\"what\":\"w\",\"at\":\"2026-12-01T00:00:00Z\"}]"
out=$(DESK_CONFIG="$T/config-rv-no.md" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?
check "DS-1133 AC4: with changes requested on an owed head, the person is never told to merge it" 'echo "$out" | jq -r ".message" | grep -q "^ *T-201: .*do not merge it" && ! echo "$out" | jq -r ".message" | grep "T-201:" | grep -q "merge it yourself"'

vp 201 "$SHA201" "$CLEAN"; vp 202 "$SHA202" "$CLEAN"
rv_prs ac5 "201|fix/T-201|$SHA201|fix: T-201 a bug|" "202|feat/T-202|$SHA202|feat: T-202 a feature|"
rvloop
check "DS-433 AC5: a fix PR and a feat PR both green and clean are confirmed the same way" 'echo "$out" | grep -q "#201 green at d20111111 — confirming" && echo "$out" | grep -q "#202 green at d20222222 — confirming"'
rvloop; rvloop
check "DS-433 AC5: and both merge, pinned to their heads, with nothing left for a person" '[ "$(merged)" = "201 202" ] && grep -qx "201 main $SHA201" "$T/merges.log" && grep -qx "202 main $SHA202" "$T/merges.log" && [ "$(qf T-201 .merge_blocked)" = null ] && [ "$(qf T-202 .merge_blocked)" = null ]'
vp 201 "$SHA201" -; vp 202 "$SHA202" -
rv_prs ac5b "201|fix/T-201|$SHA201|fix: T-201 a bug|" "202|feat/T-202|$SHA202|feat: T-202 a feature|"
rvloop; rvloop
check "DS-433 AC5: and neither merges with no review" '[ -z "$(merged)" ] && echo "$out" | grep -q "#201 green at d20111111, HELD" && echo "$out" | grep -q "#202 green at d20222222, HELD"'

# The hold reads the row: `none` waits on nothing, and a plain-text row and §3 merge-feedback-first no still hold.
sed 's/| Local review command | `\/desk-review` |/| Local review command | `none` |/' "$T/config-rv.md" > "$T/config-rv-none.md"
vp 201 "$SHA201" -
rv_prs none "201|fix/T-201|$SHA201|fix: T-201 a bug|"
RV_CONFIG="$T/config-rv-none.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-433: §4 Local review command none waits on no verdict" '[ "$(merged)" = 201 ]'
sed 's/^| `pr-ready` .*/&\n| `merge-feedback-first` | Feedback first | `yes` | `no` |/' "$T/config-rv.md" > "$T/config-rv-fb.md"
rv_prs fbno "201|fix/T-201|$SHA201|fix: T-201 a bug|"
RV_CONFIG="$T/config-rv-fb.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-433: §3 merge-feedback-first no skips the threads, not the verdict" '[ -z "$(merged)" ] && echo "$out" | grep -q "#201 green at d20111111, HELD"'
sed 's/| Clean review verdict | .*/| Clean review verdict | `no findings` |/' "$T/config-rv.md" > "$T/config-rv-plain.md"
node -e 'const sha = process.argv[2]; require("fs").writeFileSync(process.argv[1], JSON.stringify({ data: { repository: { pullRequest: { reviewDecision: null, reviews: { nodes: [{ id: "PRR_1", author: { login: "tester" }, commit: { oid: sha }, body: "No findings.\nNothing deferred or carried." }] }, reviewThreads: { nodes: [] } } } } }));' "$T/vp-201.json" "$SHA201"
rv_prs plain "201|fix/T-201|$SHA201|fix: T-201 a bug|"
RV_CONFIG="$T/config-rv-plain.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-433: under a plain-text row, a review stating it at the head reads as clean, so it merges" '[ "$(merged)" = 201 ]'

# DS-576: a clean verdict posted by §4 Review account is read as desk's own; one by another login is not.
cp "$T/config-rv.md" "$T/config-rv-acct.md"; mkdir -p "$T/gh-agent-pullbot"
echo "| Review account | \`agent-pullbot: $T/gh-agent-pullbot\` |" >> "$T/config-rv-acct.md"
vp_by(){ node -e 'const [f, sha, counts, login] = process.argv.slice(1);
  const reviews = [{ id: "PRR_1", author: { login }, commit: { oid: sha }, body: ["<!-- desk-review:local -->", `<!-- desk-review:verdict v=1 sha=${sha} ${counts} vendor=codex round=1 -->`].join("\n") }];
  require("fs").writeFileSync(f, JSON.stringify({ data: { repository: { pullRequest: { reviewDecision: null, reviews: { nodes: reviews }, reviewThreads: { nodes: [] } } } } }));' "$T/vp-$1.json" "$2" "$3" "$4"; }
vp_by 201 "$SHA201" "$CLEAN" agent-pullbot
rv_prs acct "201|fix/T-201|$SHA201|fix: T-201 a bug|"
RV_CONFIG="$T/config-rv-acct.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-576 AC6: a ready PR whose only clean verdict at its head is the review account's merges" '[ "$(merged)" = 201 ] && grep -qx "201 main $SHA201" "$T/merges.log"'
vp_by 201 "$SHA201" "$CLEAN" mallory
rv_prs acct7 "201|fix/T-201|$SHA201|fix: T-201 a bug|"
RV_CONFIG="$T/config-rv-acct.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-576 AC7: a clean verdict by neither the handle nor the review account holds it" '[ -z "$(merged)" ] && echo "$out" | grep -q "#201 green at d20111111, HELD with no clean review at its head"'

# A verdict carried across a clean merge of the base holds at the head; commits of its own do not. Real commits, fetched.
git init -q --bare -b main "$T/origin.git"; git -C "$T/repo" remote add origin "file://$T/origin.git"
cmt(){ echo "$1" > "$T/repo/$1"; git -C "$T/repo" add "$1"; git -C "$T/repo" commit -q -m "$1"; }
git -C "$T/repo" checkout -q main; cmt base.txt; git -C "$T/repo" push -q origin main
git -C "$T/repo" checkout -q -b fix/T-211; cmt own.txt; RA=$(git -C "$T/repo" rev-parse HEAD)
git -C "$T/repo" checkout -q main; cmt moved.txt
git -C "$T/repo" checkout -q fix/T-211; git -C "$T/repo" merge -q --no-edit main; RB=$(git -C "$T/repo" rev-parse HEAD)
git -C "$T/repo" checkout -q -b fix/T-212 "$RA"; cmt other.txt; git -C "$T/repo" merge -q --no-edit main; RC=$(git -C "$T/repo" rev-parse HEAD)
git -C "$T/repo" checkout -q main; git -C "$T/repo" push -q origin main "$RB:refs/pull/211/head" "$RC:refs/pull/212/head"
vp 211 "$RA" "$CLEAN"; vp 212 "$RA" "$CLEAN"
rv_prs carry "211|fix/T-211|$RB|fix: T-211 base merged|" "212|fix/T-212|$RC|fix: T-212 own commit|"
rvloop; rvloop
check "DS-433: a clean verdict carried across a clean merge of the base merges, with no new review" '[ "$(merged)" = 211 ] && grep -qx "211 main $RB" "$T/merges.log" && echo "$out" | grep -q "#211 its clean review at ${RA:0:9} holds at ${RB:0:9}: only clean merges of main and empty commits came since"'
rvloop
check "DS-433: one its own commits moved past is held for a review" '! grep -q "^212 " "$T/merges.log" && echo "$out" | grep -q "#212 green at ${RC:0:9}, HELD with no clean review at its head: its review verdict is for ${RA:0:9}"'

# With the review-reuse lever on, the same clean merge carries only while the base moved none
# of the files the review rests on, and the PR says so once. moved.txt is what the base changed.
{ cat "$T/config-rv.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `review-reuse` |\n'; } > "$T/config-rv-reuse.md"
# The merge driver reads the lever from the ticket's pin: T-211 is pinned with it.
PIN_RV='levers={"set":["review-reuse"],"at":"2026-11-14T00:00:00Z"}'
vp 211 "$RA" "$CLEAN" '<!-- desk-review:rests-on v=1 files=["own.txt"] -->'
rv_prs reuse "211|fix/T-211|$RB|fix: T-211 base merged|"; q set T-211 "$PIN_RV"
RV_CONFIG="$T/config-rv-reuse.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-448 AC2: lever on, a base merge over unrelated files carries the review, and the PR names the range" '[ "$(merged)" = 211 ] && echo "$out" | grep -q "#211 its clean review at ${RA:0:9} is carried to ${RB:0:9}, not reviewed there" && [ "$(grep -c "pr comment 211" "$T/gh.log")" = 1 ] && grep "pr comment 211" "$T/gh.log" | grep -q "which no review has read"'
vp 211 "$RA" "$CLEAN" '<!-- desk-review:rests-on v=1 files=["moved.txt","own.txt"] -->'
rv_prs reuse2 "211|fix/T-211|$RB|fix: T-211 base merged|"; q set T-211 "$PIN_RV"
RV_CONFIG="$T/config-rv-reuse.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-448 AC8: lever on, a clean merge over a recorded file is held for a review" '[ -z "$(merged)" ] && echo "$out" | grep -q "#211 green at ${RB:0:9}, HELD with no clean review at its head"'
# The row reads review-reuse, and T-211 is pinned without it: the merge driver reads the lever
# off for it, so the clean merge of main carries the review as with the lever off.
vp 211 "$RA" "$CLEAN" '<!-- desk-review:rests-on v=1 files=["moved.txt","own.txt"] -->'
rv_prs reuse4 "211|fix/T-211|$RB|fix: T-211 base merged|"; q set T-211 'levers={"set":[],"at":"2026-11-14T00:00:00Z"}'
RV_CONFIG="$T/config-rv-reuse.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-639 the merge driver reads a ticket pinned without the lever as off, whatever the row" '[ "$(merged)" = 211 ] && echo "$out" | grep -q "#211 its clean review at ${RA:0:9} holds at ${RB:0:9}: only clean merges of main and empty commits came since"'
vp 211 "$RA" "$CLEAN"
rv_prs reuse3 "211|fix/T-211|$RB|fix: T-211 base merged|"; q set T-211 "$PIN_RV"
RV_CONFIG="$T/config-rv-reuse.md"; rvloop; rvloop; RV_CONFIG=""
check "DS-448: lever on, a review that records no files is held for a review" '[ -z "$(merged)" ] && echo "$out" | grep -q "#211 green at ${RB:0:9}, HELD"'

# ---- DS-508: an epic batch not in feature mode lands its base through its epic PR into main ---------
# ep_q <case> <draft>: batch base feat/E for epic T-300, its one child merged, and epic PR #301
# (feat/E → main), green, recorded as the queue's promotion.
SHA301=e301111111111111111111111111111111111111
git -C "$T/repo" push -q origin main:feat/E
ep_q(){
  # pr-files.json too: a scenario may give #301 other files at the same head SHA (DS-989 keeps them by head).
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-* "$SD/pr-files.json"; q init "merge-epic-$1"
  q set-batch base=feat/E epic=T-300 feature=false 'promotion={"pr":301}'
  q add T-31 Story A; q set T-31 branch=fix/T-31 state=done result.pr=310 merged_at=2026-11-06T10:00:00Z
  jq -n --arg s "$SHA301" --arg pl "$T/vp-301.json" --argjson d "$2" \
    '{ "301": { head: "feat/E", base: "main", sha: $s, state: "open", draft: $d, title: "T-300: promote feat/E to main", payload: $pl, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
  RV_TICKETS="T-31"
}
vp 301 "$SHA301" "$CLEAN"
ep_q ready false; MC301=f301111111111111111111111111111111111111
jq --arg c "$MC301" '."301" += { mergedAt: "2026-11-06T11:00:00Z", mergeCommit: $c }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop; rvloop
check "DS-1165: the epic PR's merge is recorded at GitHub's merge time, not this clock's, with its merge commit" '[ "$(jq -r .promotion.merged_at "$DESK_QUEUE")" = 2026-11-06T11:00:00Z ] && [ "$(jq -r .promotion.merge_commit "$DESK_QUEUE")" = "$MC301" ]'
check "DS-508 AC2: a ready epic PR into main, green with a clean review at its head, is merged by the driver, pinned to its head" '[ "$(merged)" = 301 ] && grep -qx "301 main $SHA301" "$T/merges.log" && echo "$out" | grep -q "#301 MERGED (T-300)"'
check "DS-508 AC2: and its merge is recorded on the queue's promotion, not as a ticket" '[ "$(jq -r .promotion.merged_at "$DESK_QUEUE")" != null ] && [ "$(jq -r ".tickets[\"T-300\"]" "$DESK_QUEUE")" = null ]'
# GitHub shown as open again, so only the queue's promotion.merged_at can keep the driver off it.
: > "$T/merges.log"; jq '."301".state = "open"' "$T/prs.json" > "$T/prs.json.new" && mv "$T/prs.json.new" "$T/prs.json"
rvloop
check "DS-508 AC2: a merged epic PR is not tried again" '[ -z "$(merged)" ] && ! echo "$out" | grep -q "#301"'
# GitHub gives no merge time (none, then gh's unset one): a local stamp could postdate a child merged just
# after, so nothing is recorded and the next pass reads the merge from GitHub.
ep_q notime false; rvloop; rvloop
check "DS-1165: with no merge time from GitHub, the driver records none and leaves it to the pass" '[ "$(merged)" = 301 ] && [ "$(jq -r .promotion.merged_at "$DESK_QUEUE")" = null ] && echo "$out" | grep -q "#301 epic PR merge not recorded on the queue"'
ep_q zerotime false; jq '."301".mergedAt = "0001-01-01T00:00:00Z"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop; rvloop
check "DS-1165: nor is gh's unset time recorded" '[ "$(merged)" = 301 ] && [ "$(jq -r .promotion.merged_at "$DESK_QUEUE")" = null ]'
ep_q draft true; rvloop; rvloop
check "DS-508 AC2: a draft epic PR is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "epic PR #301 draft (still reviewing)"'
ep_q other false; jq '."301".author = "teammate"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop; rvloop
check "DS-1156 AC3: an epic PR by another author is not merged, nor touched by any write" '[ -z "$(merged)" ] && [ ! -s "$T/merges.log" ] && ! grep -Eq "^(pr (merge|update-branch|ready|edit|comment|review|close)|run rerun)" "$T/gh.log" && echo "$out" | grep -q "epic PR #301 is not by tester"'
vp 301 "$SHA301" -
ep_q noreview false; rvloop; rvloop
check "DS-508 AC2: one with no clean review at its head is held for one" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 green at e30111111, HELD with no clean review at its head"'
vp 301 "$SHA301" "$CLEAN"
ep_q carried false; q set T-31 'promotion_hold=deploys the stack — infra/**'; rvloop; rvloop
check "DS-508 AC3: §4 Merge holds its children carried into the base leave the epic PR to a person" '[ -z "$(merged)" ] && echo "$out" | grep -q "epic PR #301 HELD: its children carried §4 Merge holds into feat/E"'
check "DS-1157 AC4: out of draft and green, the epic PR held by carried holds records its head for one push" '[ "$(jq -r .promotion.hold_green.head "$DESK_QUEUE")" = "$SHA301" ] && [ "$(jq -r .promotion.hold_green.pr "$DESK_QUEUE")" = 301 ]'
ep_q carrieddraft true; q set T-31 'promotion_hold=deploys the stack — infra/**'; rvloop; rvloop
check "DS-1157 AC4: green but still in draft, it records no head, so no push goes out before it is the person's to merge" '[ -z "$(merged)" ] && [ "$(jq -r .promotion.hold_green "$DESK_QUEUE")" = null ] && echo "$out" | grep -q "epic PR #301 HELD: its children carried"'
jq '."301".draft = false' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop
check "DS-1157 AC4: once out of draft at the same head, that head is recorded for its one push" '[ -z "$(merged)" ] && [ "$(jq -r .promotion.hold_green.head "$DESK_QUEUE")" = "$SHA301" ]'
AT301=$(jq -r .promotion.hold_green.at "$DESK_QUEUE")
jq '."301".draft = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop
check "DS-1157 AC4: back in draft, the pushed head'\''s record is kept, so the supervisor does not forget it was sent" '[ "$(jq -r .promotion.hold_green.head "$DESK_QUEUE")" = "$SHA301" ]'
jq '."301".draft = false' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop
check "DS-1157 AC4: out of draft again at that head, the record is unchanged, so it is no second push" '[ "$(jq -r .promotion.hold_green.at "$DESK_QUEUE")" = "$AT301" ]'
jq '."301".state = "closed"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rvloop
check "DS-1157 AC4: a closed epic PR clears its record" '[ "$(jq -r .promotion.hold_green "$DESK_QUEUE")" = null ]'
ep_q open false; q add T-32 Story B; q set T-32 branch=fix/T-32 state=running; q add T-33 Story C; q set T-33 branch=fix/T-33 state=done result.pr=330; rvloop; rvloop
check "DS-1103 AC4: a child not yet closed out holds the epic PR's merge, named" '[ -z "$(merged)" ] && echo "$out" | grep -q "epic PR #301 HELD: child(ren) T-32, T-33 not yet closed out (merged into feat/E, or dropped from the batch)"'
ep_q reworked false; q set T-31 result.pr=311 merged_pr=310; rvloop; rvloop
check "DS-1103 AC4: a child requeued since its first merge, done again on a PR still open, holds it too" '[ -z "$(merged)" ] && echo "$out" | grep -q "epic PR #301 HELD: child(ren) T-31 not yet closed out"'
sed 's/| Merge holds | `none` |/| Merge holds | `infra\/**: deploys the stack` |/' "$T/config-rv.md" > "$T/config-rv-hold.md"
ep_q hold false; jq '."301".files = ["infra/x.tf"]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-hold.md"; rvloop; rvloop
check "DS-508 AC3: a §4 Merge hold the epic PR touches holds it, noted on the queue's promotion" '[ -z "$(merged)" ] && jq -r .promotion.merge_blocked "$DESK_QUEUE" | grep -q "^merge hold: deploys the stack — infra/\*\*, 1 file(s)"'
out=$(DESK_CONFIG="$T/config-rv-hold.md" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?; RV_CONFIG=""
check "DS-508 AC3: and the pass puts it to the person, naming the hold, exit 11" '[ $rc -eq 11 ] && js ".waiting[]" | grep -q "^EPIC PR: #301 is out of draft, but the merge driver holds it: merge hold: deploys the stack"'

# An outside reviewer's gate (§4 State checks kind external) that passed at the head is the head's review:
# the driver wants no desk verdict there as well. Red, or another check, it still does.
cp "$T/config-rv.md" "$T/config-rv-ext.md"
echo '| State checks | `🔐 Review gate: external agent-pullbot` |' >> "$T/config-rv-ext.md"
SHA211=d211111111111111111111111111111111111111
vp 211 "$SHA211" -
rv_prs ext "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
jq '.["211"].checks = [["test", "SUCCESS"], ["🔐 Review gate", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "#991 an external gate that passed at the head merges it with no desk verdict there" '[ "$(merged)" = 211 ] && grep -qx "211 main $SHA211" "$T/merges.log" && echo "$out" | grep -qF "#211 its review at d21111111 is the outside reviewer'"'"'s: 🔐 Review gate (agent-pullbot) passed there, so no desk verdict is needed at that head"'
rv_prs ext2 "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "#991 with that check not at the head, the desk verdict is still wanted" '[ -z "$(merged)" ] && echo "$out" | grep -q "#211 green at d21111111, HELD with no clean review at its head"'

# issue-1557 AC3: a PR in the shadow trial of cloud verdicts is held from the moment its local review is
# queued until it is logged, and one with a missed P1 until a later head's is clean: an external gate
# that passed at the head does not lift it, nor does a clean desk verdict.
SHADOW_JSON="$(node "$B/shadow-review.mjs" file)"; mkdir -p "$(dirname "$SHADOW_JSON")"
shadow_item(){ jq -n --arg s "$SHA211" --arg st "$1" --argjson hold "$2" --argjson first "$3" '{ v: 1, items: { "T-211#211": ({ ticket: "T-211", pr: 211, head: $s, state: $st, round: 1 } + (if $hold then { hold: $hold } else {} end) + (if $first then { first: $first } else {} end)) } }' > "$SHADOW_JSON"; }
shadow_item queued null null
rv_prs shq "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
jq '.["211"].checks = [["test", "SUCCESS"], ["🔐 Review gate", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "issue-1557 AC3 a queued shadow review holds a green PR, before the external gate's pass is read" '[ -z "$(merged)" ] && echo "$out" | grep -qF "#211 green at d21111111, HELD by the shadow trial of cloud verdicts: its shadow review (T-211: desk'"'"'s local review beside its cloud verdict at d21111111111) is not logged yet" && ! echo "$out" | grep -q "outside reviewer"'
shadow_item logged '{"active":true,"posted":true,"head":"'"$SHA211"'","findings":[{"sev":"P1","at":"src/a.ts:3"}]}' '{"head":"'"$SHA211"'"}'
vp 211 "$SHA211" "$CLEAN"
rv_prs shh "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
jq '.["211"].checks = [["test", "SUCCESS"], ["🔐 Review gate", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "issue-1557 AC3 a logged missed P1 keeps it held, a clean verdict and the external gate notwithstanding" '[ -z "$(merged)" ] && echo "$out" | grep -qF "HELD by the shadow trial of cloud verdicts: desk'"'"'s local review at d21111111111 found a P0/P1 the cloud review missed (src/a.ts:3 P1)"'
printf '{ not json' > "$SHADOW_JSON"
rv_prs shbad "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
jq '.["211"].checks = [["test", "SUCCESS"], ["🔐 Review gate", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "issue-1557 a shadow file that cannot be read holds the merge this loop" '[ -z "$(merged)" ] && echo "$out" | grep -q "#211 could not read the shadow trial'"'"'s holds"'
shadow_item logged '{"active":false,"lifted":{"head":"'"$SHA211"'"}}' '{"head":"'"$SHA211"'"}'
rv_prs shok "211|fix/T-211|$SHA211|fix: T-211 reviewed outside|"
jq '.["211"].checks = [["test", "SUCCESS"], ["🔐 Review gate", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-rv-ext.md"; rvloop; rvloop; RV_CONFIG=""
check "issue-1557 once the hold is lifted it merges" '[ "$(merged)" = 211 ]'
rm -f "$SHADOW_JSON"

# #752: a ready PR GitHub has no mergeability answer for is aged per head; past the limit the queue asks
# the person for a new commit, and any answer clears that.
SHA221=d221111111111111111111111111111111111111
vp 221 "$SHA221" -
rv_prs unk "221|fix/T-221|$SHA221|fix: T-221 wedged|"
jq '.["221"].mergeState = "UNKNOWN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "#752 the first loop with no answer records when it was first seen, and asks nobody yet" '[ "$(cut -d" " -f1 "$SD/unknown-221")" = "$SHA221" ] && [ "$(qf T-221 .merge_blocked)" = null ]'
check "the first loop with no answer and no stamp yet prints no shell error, and stamps it now" '! echo "$out" | grep -q "No such file" && [ $(( $(date +%s) - $(cut -d" " -f2 "$SD/unknown-221") )) -lt 60 ]'
# The age grows from that first stamp: one first seen two minutes ago reads as two minutes.
printf '%s %s\n' "$SHA221" "$(( $(date +%s) - 125 ))" > "$SD/unknown-221"
out=$(DESK_CONFIG="$T/config-rv.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 MERGE_DRIVER_UNKNOWN_SECS=0 bash "$B/merge-driver.sh" --tickets "$RV_TICKETS" 2>&1)
check "DS-856 AC5: past the limit with §3 pr-update-branch not yes, no repair is tried and the queue asks the person, saying none was permitted" '! grep -q "pr update-branch 221" "$T/gh.log" && [ "$(qf T-221 .merge_blocked)" = "merge ref: GitHub has not worked out whether #221 conflicts with its base at d22111111 for 2 minutes, and starts no run for that head; no repair was permitted, as §3 pr-update-branch is no: push a new commit (an empty one will do) for a fresh merge ref, or open a new PR from its branch" ] && echo "$out" | grep -q "#221 at d22111111 has had no mergeability answer from GitHub for 2 minutes"'
check "a merge ref note reads as a commit to push" 'note_is push T-221'
check "DS-1861 AC2: the driver's line says it waits for a commit, not that the person pushes it" 'echo "$out" | grep "#221 at d22111111 has had no mergeability answer" | grep -q "it waits for a new commit$" && ! echo "$out" | grep -q "#221 .*the person"'
jq '.["221"].mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "#752 once GitHub answers, the note and the record are cleared" '[ "$(qf T-221 .merge_blocked)" = null ] && [ ! -e "$SD/unknown-221" ]'

# DS-856: where §3 pr-update-branch is yes, past the limit the driver updates the branch once, logging
# the PR and how long it has had no answer; past it again, the queue asks the person, naming that repair.
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-rv.md" > "$T/config-rv-up.md"
SHA222=d222111111111111111111111111111111111111
vp 222 "$SHA222" -
rv_prs unkup "222|fix/T-222|$SHA222|fix: T-222 wedged|"
jq '.["222"].mergeState = "UNKNOWN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
unkloop(){ out=$(DESK_CONFIG="$T/config-rv-up.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 MERGE_DRIVER_UNKNOWN_SECS="$1" bash "$B/merge-driver.sh" --tickets "$RV_TICKETS" 2>&1); }
unkloop 3600; unkloop 3600
check "DS-856 AC3: within the limit it waits, with no repair and no note" '! grep -q "pr update-branch 222" "$T/gh.log" && [ "$(qf T-222 .merge_blocked)" = null ]'
unkloop 0
check "DS-856 AC1/AC6: past the limit the branch is updated once, and the log names the PR and how long it has had no answer" 'grep -q "pr update-branch 222 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#222 at d22211111 has had no mergeability answer from GitHub for 0 minutes — its merge ref looks wedged; gh pr update-branch once" && [ "$(qf T-222 .merge_blocked)" = null ]'
unkloop 0
check "DS-856 AC2: still no answer past the limit after that repair, the queue asks the person, naming it, and no second update is made" '[ "$(grep -c "pr update-branch 222" "$T/gh.log")" = 1 ] && [ "$(qf T-222 .merge_blocked)" = "merge ref: GitHub has not worked out whether #222 conflicts with its base at d22211111 for 0 minutes, and starts no run for that head; desk already updated its branch from its base once, and GitHub still has no answer: push a new commit (an empty one will do) for a fresh merge ref, or open a new PR from its branch" ]'
jq '.["222"].mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
unkloop 0
check "DS-856 AC4: once GitHub answers, the record and the repair are cleared, so a later spell starts afresh" '[ "$(qf T-222 .merge_blocked)" = null ] && [ ! -e "$SD/unknown-222" ] && [ ! -e "$SD/unknown-repair-222" ]'

# A PR a worker still holds for the person's instruction is never updated under it, however long it has had no answer.
SHA223=d223111111111111111111111111111111111111
vp 223 "$SHA223" -
rv_prs unkheld "223|fix/T-223|$SHA223|fix: T-223 wedged and held|"
q set T-223 'fix={"try":1,"of":1,"kind":"instruction","pr":223,"head":null,"ready":true,"what":"your instruction","answer":"rename it"}'
jq '.["223"].mergeState = "UNKNOWN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
unkloop 0; unkloop 0; unkloop 0
check "DS-856: a PR held for a worker's instruction gets no update-branch past the limit" '! grep -q "pr update-branch 223" "$T/gh.log" && echo "$out" | grep -q "#223 HELD: a worker has still to carry out"'

finish review
