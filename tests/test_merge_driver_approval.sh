#!/usr/bin/env bash
# suite: merge driver: merge approval, Done moves and review threads (offline, fake gh)
# layer: L3
# budget: 325 DS-1418 (270 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: merging
# asked once per batch where §3 says ask (and pass.mjs and decider.mjs on a PR left to the person),
# a merged ticket moved to §4 Done state, and desk-review threads a clean verdict settles.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- DS-203: merging asked once per batch at Stage 3, where §3 says ask --------------------------
sed -e 's/| `autopilot-merge` | Merge batch PRs | `no` | `yes` |/| `autopilot-merge` | Merge batch PRs | `no` | `ask` |/' \
  -e 's/| `pr-merge-green` | Merge on green | `no` | `yes` |/| `pr-merge-green` | Merge on green | `no` | `ask` |/' "$T/config.md" > "$T/config-ask.md"
sed -e 's/| `autopilot-merge` | Merge batch PRs | `no` | `yes` |/| `autopilot-merge` | Merge batch PRs | `no` | `no` |/' \
  -e 's/| `pr-merge-green` | Merge on green | `no` | `yes` |/| `pr-merge-green` | Merge on green | `no` | `ask` |/' "$T/config.md" > "$T/config-no.md"
SHA21=b111111111111111111111111111111111111111; SHA22=b222222222222222222222222222222222222222; SHA23=b333333333333333333333333333333333333333
cat > "$T/prs.json" <<EOF
{
  "121": { "head": "fix/T-21", "base": "main", "sha": "$SHA21", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "122": { "head": "fix/T-22", "base": "main", "sha": "$SHA22", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "feedback": "CHANGES_REQUESTED 0" },
  "123": { "head": "fix/T-23", "base": "main", "sha": "$SHA23", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "feedback": "APPROVED 1" }
}
EOF
q init merge-ask
for k in T-21 T-22 T-23; do q add "$k" Task A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; rm -f "$T/state/batch-notes.md"
mloop(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-21 T-22 T-23" 2>&1); rc=$?; }
mpj(){ out=$(DESK_CONFIG="$1" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?; }
ASKED='config §3 autopilot-merge is "ask" and pr-merge-green is "ask"'

mloop "$T/config-ask.md"
check "DS-203: with merging at ask and never asked, the driver refuses to start" '[ $rc -eq 1 ] && echo "$out" | grep -qF "FAIL: $ASKED with no batch approval" && ! echo "$out" | grep -q "merge driver up"'
q set-batch approved.merge=false
mloop "$T/config-ask.md"
check "DS-203 AC3: declined at Stage 3, the driver refuses to start and merges nothing" '[ $rc -eq 1 ] && echo "$out" | grep -qF "FAIL: $ASKED, and merging was declined for this batch at Stage 3" && [ ! -s "$T/merges.log" ]'
mpj "$T/config-ask.md"
check "DS-203 AC3: declined, the pass reports a green PR as ready to merge" 'js ".waiting[]" | grep -qF "T-21: READY TO MERGE — PR #121 is out of draft and green, and no merge driver merges it ($ASKED, and merging was declined for this batch at Stage 3): merge it yourself once no review thread is left unresolved, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 121 --merge --repo "'
check "DS-203 AC3: a green PR with changes requested is put as feedback to work, never as ready to merge" 'js ".waiting[]" | grep -qF "T-22: CHANGES REQUESTED — PR #122 is out of draft and green, but changes are requested on it" && ! js ".waiting[]" | grep -q "T-22: READY TO MERGE"'
js '{waiting: [.waiting[] | select(startswith("T-21: READY TO MERGE"))]}' > "$T/ready.json"
hand=$(node --input-type=module -e "
import { readFileSync } from 'node:fs';
import { deciderItems, presort } from '$B/decider.mjs';
const { hand } = presort(deciderItems(JSON.parse(readFileSync('$T/ready.json', 'utf8')), JSON.parse(readFileSync('$DESK_QUEUE', 'utf8'))));
console.log(hand.map((h) => h.item.ticket + ' ' + h.why).join('\n'));")
check "DS-203 AC8: under a supervisor that line goes to the check-in digest without a decider session" '[ "$hand" = "T-21 needs config §3 autopilot-merge, which is \"ask\"" ]'
q set T-21 merge_after=OPS-9
mpj "$T/config-ask.md"
check "DS-407 AC1: with no merge driver, a green PR waiting on the person's step is held, never put to them to merge" 'js ".waiting[]" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but it merges only after your step OPS-9 is Done in Jira: do not merge it yet" && ! js ".waiting[]" | grep -q "T-21: READY TO MERGE"'
# DS-1221 AC1: a merge_after key that is a ticket of the batch is merge order, not the person's step.
q set T-21 merge_after=T-22
mpj "$T/config-ask.md"
check "DS-1221 AC1: a green PR merging after a ticket of its batch is held as merge order, never as your step" 'js ".message" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but it merges only after T-22 (merge order: another ticket'"'"'s code): do not merge it yet" && ! js ".message, .waiting[]" | grep -q "T-21: MERGE HELD.*your step"'
# DS-1221 AC2: a code ticket in no batch the triage record lists is to admit, not the person's step.
mkdir -p "$T/state/triage"
printf '{"ticket":"T-21","blockers":[{"key":"OPS-77","category":"new","type":"Story","summary":"Add the export endpoint"}]}\n' > "$T/state/triage/T-21.json"
q set T-21 merge_after=OPS-77
mpj "$T/config-ask.md"
check "DS-1221 AC2: a green PR merging after a code ticket in no batch is held, asking for it to be admitted" 'js ".waiting[]" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but it merges only after OPS-77, in no batch, so nothing builds it: admit it with /desk-admit OPS-77" && ! js ".message, .waiting[]" | grep -q "T-21: MERGE HELD.*your step"'
# DS-1861 AC2: a step assigned to someone else holds the PR as theirs, and is not put to the person.
sed -e 's/^| Name | `Tester` |$/&\n| Jira display name | `Avery Dev` |/' "$T/config-ask.md" > "$T/config-ask-name.md"
# Whose step it is comes from the repo's config by slug, which reads the config root and never DESK_CONFIG.
SLUG=$(node --input-type=module -e "console.log((await import('$B/desk-env.mjs')).repoSlug());")
mkdir -p "$T/cfg-name/repos/$SLUG"; cp "$T/config-ask-name.md" "$T/cfg-name/repos/$SLUG/config.md"
printf '{"ticket":"T-21","blockers":[{"key":"OPS-9","category":"new","type":"Task","summary":"Add the agent to the help desk","assignee":"Chris Anthony"}]}\n' > "$T/state/triage/T-21.json"
q set T-21 merge_after=OPS-9
DESK_CONFIG_ROOT="$T/cfg-name" mpj "$T/config-ask-name.md"
check "DS-1861 AC2: a green PR waiting on someone else's step is held naming them, and is not waiting on the person" 'js ".message" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but it merges only after Chris Anthony'"'"'s step OPS-9 is Done in Jira: do not merge it yet" && ! js ".waiting[]" | grep -q "^T-21:"'
q set T-21 merge_after=null
# DS-1861 AC2: the lines for a ready PR and a spine park on someone else's ticket name them, and are not put to the person.
for k in T-21 T-22 T-23; do printf '{"ticket":"%s","assignee":"Chris Anthony","blockers":[]}\n' "$k" > "$T/state/triage/$k.json"; done
theirs(){ DESK_CONFIG_ROOT="$T/cfg-name" mpj "$T/config-ask-name.md"; }
# The passes above sent T-22 back to a worker, so it is put back to its open PR for this one, and the queue after,
# its feedback try made: only its reviewer clears changes requested then, so no try goes out.
cp "$DESK_QUEUE" "$T/queue-before.json"
q set T-22 state=done result.pr=122 fix=null 'fix_tries=[{"try":1,"head":"d1ffffffffffffffffffffffffffffffffffffff","kind":"feedback","what":"w","at":"2026-11-30T00:00:00Z"}]'
BY='pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 122 --merge --repo '
theirs
check "DS-1861 AC2: a green PR on someone else's ticket is theirs to merge, naming them, and is not waiting on the person" 'js ".message" | grep "T-21: READY TO MERGE" | grep -qF "Chris Anthony merges it once no review thread is left unresolved" && js ".message" | grep "T-21: READY TO MERGE" | grep -qF "(Chris Anthony'"'"'s step, not yours)" && ! js ".waiting[]" | grep -q "^T-21:"'
check "DS-1861 AC2: and so are changes requested on one" 'js ".message" | grep "T-22: CHANGES REQUESTED" | grep -F "work the feedback first, then Chris Anthony merges it, $BY" | grep -qF "(Chris Anthony'"'"'s step, not yours)" && ! js ".waiting[]" | grep -q "^T-22:"'
q set T-23 state=parked 'park={"question":"spine awaiting approval: PR #123 has its specs"}'; q set T-21 merge_order=T-22
theirs
check "DS-1861 AC2: a hold on a PR of theirs says it is put to them to merge once lifted" 'js ".message" | grep "T-21: MERGE HELD" | grep -qF "lifts the hold and puts it to Chris Anthony to merge"'
check "DS-1861 AC2: a spine's approval on someone else's ticket is theirs" 'js ".message" | grep "T-23: SPINE APPROVAL" | grep -qF "(Chris Anthony'"'"'s step, not yours)" && ! js ".waiting[]" | grep -q "^T-23:"'
q set T-23 'park={"question":"spine specs incomplete: AC2 has no spec"}'
theirs
check "DS-1861 AC2: and so are its incomplete specs" 'js ".message" | grep "T-23: SPINE SPECS" | grep -qF "(Chris Anthony'"'"'s step, not yours)" && ! js ".waiting[]" | grep -q "^T-23:"'
rm -f "$T"/state/triage/T-2[123].json
theirs
check "DS-1861 AC2: the same spine park with no assignee read stays the person's" 'js ".waiting[]" | grep -q "^T-23: SPINE SPECS"'
check "DS-2107 AC2: the merge of a PR with changes requested is by the command that refuses until Codex has read its head" 'js ".waiting[]" | grep "^T-22: CHANGES REQUESTED" | grep -qF "work the feedback first, then merge it yourself, $BY"'
mv "$T/queue-before.json" "$DESK_QUEUE"
# issue-1981 AC1/AC4: an enrolled cloud PR whose shadow review is not logged is shown held, and gets no merge line.
SHADOW_F=$(DESK_CONFIG="$T/config-ask.md" node "$B/shadow-review.mjs" file)
mkdir -p "$(dirname "$SHADOW_F")"
printf '{"v":1,"items":{"T-21#121":{"ticket":"T-21","pr":121,"head":"%s","key":"shadow.T-21","state":"running","round":1,"session":"sid-shadow","started_at":"%s","tries":0,"cloud":{"p0":0,"p1":0,"p2":0,"findings":[]}}}}\n' "$SHA21" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$SHADOW_F"
mpj "$T/config-ask.md"
check "issue-1981 AC4: an enrolled, unlogged cloud PR is shown as held by shadow review, with no merge line" 'js ".message" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but held by shadow review (not logged yet): do not merge it yet" && ! js ".message, .waiting[]" | grep -q "T-21: READY TO MERGE" && ! js ".message, .waiting[]" | grep -q "gh pr merge 121"'
rm -f "$SHADOW_F"
# DS-1307 AC1: with no merge driver, a PR green on its required checks but with a §4 Merge extra check
# queued after the draft's skip is held naming the check, never put to the person to merge.
awk '{ print } /^\| Required checks \|/ { print "| Merge extra checks | `mac` |" }' "$T/config-ask.md" > "$T/config-ask-extra.md"
jq '.["121"].checks = [["test", "SUCCESS"], ["mac", "SKIPPED", 9210], ["mac", "QUEUED", 9211]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mpj "$T/config-ask-extra.md"
check "DS-1307 AC1: with no merge driver, a pending Merge extra check holds the PR, naming it, with no merge line" 'js ".message, .waiting[]" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and its required checks are green, but merge extra check \"mac\" is queued (§4 Merge extra checks)" && ! js ".message, .waiting[]" | grep -q "T-21: READY TO MERGE"'
# The required check skipped and the only success a passed extra check: still held by name.
awk '{ print } /^\| Required checks \|/ { print "| Merge extra checks | `mac` `lin` |" }' "$T/config-ask.md" > "$T/config-ask-extra2.md"
jq '.["121"].checks = [["test", "SKIPPED"], ["mac", "SUCCESS", 9211], ["lin", "QUEUED", 9212]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mpj "$T/config-ask-extra2.md"
check "DS-1307 AC1: the required check skipped and the only success an extra check, a queued extra check still holds the PR by name" 'js ".message, .waiting[]" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and its required checks are green, but merge extra check \"lin\" is queued (§4 Merge extra checks)" && ! js ".message, .waiting[]" | grep -q "T-21: READY TO MERGE"'
jq '.["121"].checks = [["test", "SUCCESS"], ["mac", "SKIPPED", 9210], ["mac", "SUCCESS", 9211]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mpj "$T/config-ask-extra.md"
check "DS-1307 AC3: once it passed, the PR is put to the person to merge as today" 'js ".waiting[]" | grep -qF "T-21: READY TO MERGE — PR #121 is out of draft and green"'
jq '.["121"].checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"

q set-batch approved.merge=true
mloop "$T/config-no.md"
check "DS-203 AC4: a batch approval never outranks a §3 no" '[ $rc -eq 1 ] && echo "$out" | grep -qF "FAIL: config §3 autopilot-merge is \"no\"" && [ ! -s "$T/merges.log" ]'
out=$(DESK_CONFIG="$T/config-no.md" node "$B/desk-env-cli.mjs" merge-grant); rc=$?
check "DS-203 AC4: at no nothing merges, and the reason names the row at no" '[ $rc -eq 1 ] && [ "$out" = "$(printf "none\tconfig §3 autopilot-merge is \"no\"")" ]'
mpj "$T/config-ask.md"
check "DS-203 AC2: approved, the pass leaves green PRs to the merge driver" '! js ".waiting[]" | grep -q "READY TO MERGE"'
mloop "$T/config-ask.md"
check "DS-203 AC2: approved at Stage 3, the driver starts though both rows are ask" '[ $rc -eq 0 ] && echo "$out" | grep -q "merge-by=batch" && echo "$out" | grep -q "#121 green at b11111111 — confirming"'
mloop "$T/config-ask.md"
# DS-1158: that approval named no head, so the green PR is held for one tap showing its head and target.
check "DS-1158 decision: approved.merge=true from before approves no head, so the green PR is held for the batch's tap" '[ -z "$(merged)" ] && echo "$out" | grep -qF "#121 green at b11111111, HELD for your one tap on this batch'"'"'s merges: merging was approved for this batch before approvals kept the heads shown" && [ "$(jq -r ".merge_tap.target, .merge_tap.heads[\"121\"]" "$DESK_QUEUE" | paste -sd" " -)" = "main $SHA21" ]'
out=$(DESK_CONFIG="$T/config-ask.md" node "$B/queue.mjs" approve-batch --shown "main:121@$SHA21,122@$SHA22" 2>&1); rc=$?
check "DS-1158 AC3: a tap on PRs other than those waiting is refused, and approves nothing" '[ $rc -ne 0 ] && echo "$out" | grep -qF "changed since they were shown" && [ "$(jq -r ".approved.merge" "$DESK_QUEUE")" = true ]'
q approve-batch --shown "main:121@$SHA21"
check "DS-1158 AC3: the tap stores the batch, the PR's head and the target" '[ "$(jq -r ".approved.merge | [.batch, .target, (.heads | keys | join(\",\")), .heads[\"121\"]] | join(\" \")" "$DESK_QUEUE")" = "merge-ask main 121 $SHA21" ]'
SHA21B=b111111111111111111111111111111111111112
jq --arg s "$SHA21B" '."121".sha = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mloop "$T/config-ask.md"; mloop "$T/config-ask.md"
check "DS-1158 AC4: a PR whose head moved after the tap is not merged on it" '[ -z "$(merged)" ] && echo "$out" | grep -qF "#121'"'"'s head moved from b11111111, the head approved, to b11111111"'
check "DS-1158 AC4: and one item asks again, at the new head" '[ "$(jq -r ".merge_tap.heads[\"121\"]" "$DESK_QUEUE")" = "$SHA21B" ]'
q approve-batch --shown "main:121@$SHA21B"
# Its verdict was reused while the tap held it, so the tap's loop reads it afresh and the next one merges.
mloop "$T/config-ask.md"; mloop "$T/config-ask.md"
check "DS-203 AC2: once tapped, the green PR merges with no further question, pinned to its head" '[ "$(merged)" = 121 ] && grep -qx "121 main $SHA21B" "$T/merges.log"'
check "DS-203 AC2: the merge is noted in batch-notes.md" 'grep -qxF -- "- [T-21] merged #121 at $SHA21B: $ASKED, and merging was approved for this batch (each PR at the head and into the target the batch'"'"'s tap approved)" "$T/state/batch-notes.md"'
mloop "$T/config-ask.md"
check "DS-203 AC5: changes requested or an unresolved thread still hold a PR under the approval" '[ "$(merged)" = 121 ] && echo "$out" | grep -q "#122 has outstanding review feedback (CHANGES_REQUESTED, 0 unresolved)" && echo "$out" | grep -q "#123 has outstanding review feedback (APPROVED, 1 unresolved)"'
q init merge-ask-2
q add T-21 Task A; q set T-21 branch=fix/T-21 state=done result.pr=121
jq '."121".state = "open"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mloop "$T/config-ask.md"
check "DS-203 AC6: a new batch carries no approval, so it is asked again" '[ $rc -eq 1 ] && echo "$out" | grep -qF "with no batch approval" && [ "$(merged)" = 121 ]'

# ---- the grant is read again before each merge, so revoking it stops a running driver --------------
SHA24=b444444444444444444444444444444444444444
printf '{ "124": { "head": "fix/T-24", "base": "main", "sha": "%s", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] } }\n' "$SHA24" > "$T/prs.json"
q init merge-revoke
q add T-24 Task A; q set T-24 branch=fix/T-24 state=done result.pr=124
cp "$T/config.md" "$T/config-live.md"; : > "$T/merges.log"
mloop "$T/config-live.md"
printf '%s' "cp '$T/config-no.md' '$T/config-live.md'" > "$T/gh.midloop"
mloop "$T/config-live.md"
check "DS-791 AC2: the grant revoked while the driver runs stops it before the merge" '[ $rc -eq 1 ] && [ ! -e "$T/gh.midloop" ] && [ ! -s "$T/merges.log" ] && echo "$out" | grep -qF "FAIL: config §3 autopilot-merge is \"no\" — not merging #124; stopping"'

# ---- DS-336: a ticket whose last open PR the driver merges goes to §4 Done state -------------------
sed -e 's/| Tracker | `none` |/| Tracker | `jira` |/' "$T/config.md" \
  | awk '{ print } /^\| `pr-ready`/ { print "| `jira-close-own-merged` | Close own merged | `yes` | `yes` |"; print "| `gh-close-linked-issue` | Close linked issue | `yes` | `yes` |" } /^\| Tracker/ { print "| Done state | `Done` |"; print "| Jira project | `T` |" }' > "$T/config-close.md"
sed -e 's/| `jira-close-own-merged` | Close own merged | `yes` | `yes` |/| `jira-close-own-merged` | Close own merged | `yes` | `ask` |/' "$T/config-close.md" > "$T/config-noclose.md"
stub_jira_close
printf '[{"object": {"url": "https://github.com/acme/widgets/issues/7"}}, {"object": {"url": "https://github.com/other/repo/issues/8"}}]' > "$T/jira-links/T-31"
SHA31=c111111111111111111111111111111111111111; SHA32=c222222222222222222222222222222222222222
SHA33=c333333333333333333333333333333333333333; SHA34=c444444444444444444444444444444444444444
cat > "$T/prs.json" <<EOF
{
  "131": { "head": "fix/T-31", "base": "main", "sha": "$SHA31", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "132": { "head": "fix/T-32", "base": "main", "sha": "$SHA32", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "133": { "head": "fix/T-32-more", "base": "release", "author": "colleague", "sha": "$SHA33", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
q init merge-close
for k in T-31 T-32 T-34; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
q add T-33 Bug A; q set T-33 state=done
: > "$T/merges.log"; : > "$T/jira-close.log"
cloop(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-31" 2>&1); rc=$?; }
cloop "$T/config-close.md"; cloop "$T/config-close.md"
check "DS-336 AC1: the merged ticket is moved to Done and read back"  '[ "$(merged)" = 131 ] && grep -qx "transition T-31 31" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-31")" = Done ] && echo "$out" | grep -q "#131 T-31 moved to Done (read back; §3 jira-close-own-merged)"'
check "DS-336 AC1: the status is read again after the transition"     '[ "$(grep -c "^get T-31 --json" "$T/jira-close.log")" = 2 ]'
check "DS-502 AC1: once Done, the issue the ticket links is closed naming it and its PR" 'grep -qxF "issue close 7 --repo acme/widgets --comment Closed by desk: every ticket filed for this issue is done: T-31 (#131)." "$T/gh.log" && echo "$out" | grep -qF "#131 T-31 acme/widgets#7 closed: "'
check "DS-502 AC4: the issue it links in another repo is not touched" '! grep -qE "issue (view|close) 8" "$T/gh.log"'
cloop "$T/config-close.md"
check "DS-336 AC2: another PR open on the key, by anyone and on any base, leaves the ticket as it is" '[ "$(merged)" = "131 132" ] && ! grep -q "transition T-32" "$T/jira-close.log" && echo "$out" | grep -q "#132 T-32 left as it is: #133 still open on the key"'
jq --arg s "$SHA34" '. + { "134": { head: "fix/T-34", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
cloop "$T/config-noclose.md"; cloop "$T/config-noclose.md"
check "DS-336 AC3: with jira-close-own-merged not yes, a merge moves nothing" '[ "$(merged)" = "131 132 134" ] && ! grep -q "T-34" "$T/jira-close.log" && echo "$out" | grep -q "#134 T-34 left as it is: config §3 jira-close-own-merged is ask"'
mpj "$T/config-close.md"
check "DS-336 AC4: a ticket done with no PR merged (a triage already-fixed) is never closed" '! grep -q "T-33" "$T/jira-close.log"'
check "DS-1216 a ticket the driver already moved is read Done by the pass, and not moved again" 'echo "$out" | grep -qF "T-31: PR #131 merged, already Done" && [ "$(grep -c "^transition T-31" "$T/jira-close.log")" = 1 ]'
check "DS-1216 one the driver merged and left as it is, under a row since granted, is moved by the next pass" 'grep -qx "transition T-34 31" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-34")" = Done ]'

# ---- DS-1166: §4 Done when decides whether the merge or a production deployment makes a ticket Done ----
awk '{ print } /^\| `pr-ready`/ { print "| `jira-transition` | Transition | `yes` | `yes` |" } /^\| Tracker/ { print "| Review state | `In Review` |"; print "| Done when | `production` |"; print "| Production | `https://example.com` |" }' "$T/config-close.md" > "$T/config-prod.md"
grep -v '^| Production |' "$T/config-prod.md" > "$T/config-prod-unset.md"
awk '{ print } /^\| Tracker/ { print "| Done when | `merge` |" }' "$T/config-close.md" > "$T/config-merge.md"
SHA61=c611111111111111111111111111111111111111; SHA62=c622222222222222222222222222222222222222
SHA63=c633333333333333333333333333333333333333; SHA65=c655555555555555555555555555555555555555
dloop(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$2" 2>&1); rc=$?; }
dcase(){ # dcase <n> <key> <sha> <base>: a queue holding one done ticket whose green PR #n is open on <base>
  printf '{ "%s": { "head": "fix/%s", "base": "%s", "sha": "%s", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] } }\n' "$1" "$2" "$4" "$3" > "$T/prs.json"
  q init "merge-done-when-$2"
  [ "$4" = main ] || { jq --arg b "$4" '.base = $b' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"; }
  q add "$2" Story A; q set "$2" "branch=fix/$2" state=done "result.pr=$1"
  : > "$T/merges.log"; : > "$T/jira-close.log"
}
dcase 162 T-62 "$SHA62" main
dloop "$T/config-merge.md" T-62; dloop "$T/config-merge.md" T-62
check "DS-1166 AC1: with Done when at merge, the merged ticket is moved to Done as before" '[ "$(merged)" = 162 ] && grep -qx "transition T-62 31" "$T/jira-close.log" && echo "$out" | grep -q "#162 T-62 moved to Done (read back; §3 jira-close-own-merged)" && [ "$(qf T-62 .done_when)" = null ]'
dcase 161 T-61 "$SHA61" main
dloop "$T/config-prod.md" T-61; dloop "$T/config-prod.md" T-61
check "DS-1166 AC2: with Done when at production, the merge moves the ticket to Review state, read back" '[ "$(merged)" = 161 ] && grep -qx "transition T-61 In Review" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-61")" = "In Review" ] && echo "$out" | grep -q "#161 T-61 moved to In Review (read back; §4 Done when is production)"'
check "DS-1166 AC2: and never to Done, the pass's move recorded as owed on the queue" '! grep -q "transition T-61 Done" "$T/jira-close.log" && [ "$(qf T-61 .done_when)" = due ] && echo "$out" | grep -q "#161 T-61 not moved to Done: config §4 Done when is production"'
mpj "$T/config-prod.md"
check "DS-1166 AC2: the pass's tracker Done step leaves it to the Done when step, which waits for production" '! grep -q "transition T-61 Done" "$T/jira-close.log" && [ "$(qf T-61 .done_when)" = due ] && [ "$(qf T-61 .tracker_done)" = none ] && [ "$(cat "$T/jira-status/T-61")" = "In Review" ]'
dcase 163 T-63 "$SHA63" main
dloop "$T/config-prod-unset.md" T-63; dloop "$T/config-prod-unset.md" T-63
check "DS-1166: Done when at production with no §4 Production to read a deployment from reads as merge" '[ "$(merged)" = 163 ] && grep -qx "transition T-63 31" "$T/jira-close.log" && [ "$(qf T-63 .done_when)" = null ]'
dcase 165 T-65 "$SHA65" feat/epics
dloop "$T/config-merge.md" T-65; dloop "$T/config-merge.md" T-65
check "DS-1166 AC5: a child merged into its epic's base is not moved to Done before the promotion" 'grep -qx "165 feat/epics $SHA65" "$T/merges.log" && ! grep -q "^transition T-65" "$T/jira-close.log" && [ "$(qf T-65 .done_when)" = due ] && echo "$out" | grep -q "#165 T-65 not moved to Done: it merged into feat/epics, so it is Done once the promotion PR takes it to the default branch"'
# A workflow whose actions are not named after the states they lead to: each move goes by its transition's id.
printf '21\tSend for review\t-> In Review\n31\tClose it\t-> Done\n' > "$T/jira-transitions"
SHA66=c666666666666666666666666666666666666666; SHA67=c677777777777777777777777777777777777777
dcase 166 T-66 "$SHA66" main
dloop "$T/config-merge.md" T-66; dloop "$T/config-merge.md" T-66
check "DS-1166: the Done move goes by the transition that leads to Done state, not a transition named Done" 'grep -qx "transition T-66 31" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-66")" = Done ] && echo "$out" | grep -q "#166 T-66 moved to Done (read back"'
dcase 167 T-67 "$SHA67" main
dloop "$T/config-prod.md" T-67; dloop "$T/config-prod.md" T-67
check "DS-1166: and so does the Review move" 'grep -qx "transition T-67 21" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-67")" = "In Review" ]'
rm -f "$T/jira-transitions"

# ---- DS-1320: an adopted PR's ticket goes to §4 Review state once the driver merges it ---------------
# A worker's own PR moved its ticket at its Stage 8; an adopted one never had a worker, so the driver does.
awk '{ print } /^\| `pr-ready`/ { print "| `jira-transition` | Move tickets | `yes` | `yes` |" } /^\| Done state/ { print "| In-progress state | `In Progress` |"; print "| Review state | `Review/QA` |" }' "$T/config-noclose.md" > "$T/config-adopt.md"
sed -e 's/| `jira-transition` | Move tickets | `yes` | `yes` |/| `jira-transition` | Move tickets | `yes` | `ask` |/' "$T/config-adopt.md" > "$T/config-adopt-ask.md"
SHA35=c555555555555555555555555555555555555555; SHA36=c666666666666666666666666666666666666666; SHA37=c777777777777777777777777777777777777777
cat > "$T/prs.json" <<EOF
{
  "135": { "head": "fix/T-35", "base": "main", "sha": "$SHA35", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "136": { "head": "fix/T-36", "base": "main", "sha": "$SHA36", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "137": { "head": "fix/T-37", "base": "main", "sha": "$SHA37", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
q init merge-adopt
# Queue tickets join the batch, so T-36 is queued only for the loops whose jira-transition is ask.
for k in T-35 T-37; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
q set T-35 adopted=true adopted_ticket=true
printf 'To Do' > "$T/jira-status/T-35"; printf 'To Do' > "$T/jira-status/T-36"; rm -f "$T/jira-status/T-37" "$T/state/asks.json"
: > "$T/merges.log"; : > "$T/jira-close.log"
aloop(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$2" 2>&1); rc=$?; }
aloop "$T/config-adopt.md" T-35; aloop "$T/config-adopt.md" T-35
check "DS-1320 AC1: an adopted PR's To Do ticket is moved to Review/QA by its transition, read back and logged" '[ "$(merged)" = 135 ] && grep -qx "transition T-35 32" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-35")" = Review/QA ] && echo "$out" | grep -qF "#135 T-35 adopted, moved from To Do to Review/QA (read back; §3 jira-transition)"'
aloop "$T/config-adopt.md" T-37; aloop "$T/config-adopt.md" T-37
check "DS-1320: a worker's own PR is not moved by the driver (its Stage 8 moved it)" '[ "$(merged)" = "135 137" ] && ! grep -q "transition T-37" "$T/jira-close.log" && ! echo "$out" | grep -q "T-37 adopted"'
q add T-36 Bug A; q set T-36 branch=fix/T-36 state=done result.pr=136 adopted=true adopted_ticket=true
aloop "$T/config-adopt-ask.md" T-36; aloop "$T/config-adopt-ask.md" T-36
check "DS-1320 AC2: with jira-transition not yes, nothing is moved and needs-you lists the move" '[ "$(merged)" = "135 137 136" ] && ! grep -q "transition T-36" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-36")" = "To Do" ] && jq -e ".asks[] | select(.text | contains(\"T-36 (an adopted PR\") and contains(\"is still To Do\") and contains(\"desk-jira transition T-36\"))" "$T/state/asks.json" >/dev/null && echo "$out" | grep -qF "#136 T-36 adopted, left in To Do: config §3 jira-transition is \"ask\", so the move to Review/QA is on needs-you"'

# ---- #1709: with Tracker none, a merged issue-<n> ticket's issue closes where its keyword did not ----
awk '{ print } /^\| `pr-ready`/ { print "| `gh-issue-close` | Close a merged ticket issue | `yes` | `yes` |" }' "$T/config.md" > "$T/config-issue.md"
SHA41=d111111111111111111111111111111111111111; SHA42=d222222222222222222222222222222222222222
cat > "$T/prs.json" <<EOF
{
  "141": { "head": "fix/issue-41", "base": "main", "sha": "$SHA41", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "142": { "head": "fix/issue-42", "base": "main", "sha": "$SHA42", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "closes": [42] }
}
EOF
printf '{"42": "CLOSED"}' > "$T/issues.json"
q init merge-issue
for k in issue-41 issue-42; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#issue-}"; done
q set issue-41 'follow_on=[{"step":"check the export on staging","row":1}]'
: > "$T/merges.log"; : > "$T/gh.log"
iloop(){ out=$(DESK_CONFIG="$T/config-issue.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "issue-41 issue-42" 2>&1); rc=$?; }
iloop; iloop
check "#1709 AC2: a merged PR whose keyword did not close its issue has it closed with a Merged in comment" 'grep -qx "141 main $SHA41" "$T/merges.log" && grep -qxF "issue close 41 --repo acme/widgets --comment Merged in #141." "$T/gh.log" && echo "$out" | grep -qF "#141 issue-41 acme/widgets#41 closed: Merged in #141."'
check "#1709 AC3: the follow step it left does not hold the issue open, and stays on the ticket" '[ "$(qf issue-41 ".follow_on | length")" = 1 ] && [ "$(jq -r ".[\"41\"]" "$T/issues.json")" = CLOSED ]'
iloop; o1=$out; iloop; out="$o1
$out"
check "#1709 AC4: where the keyword closed the issue at merge, nothing is closed or commented" 'grep -qx "142 main $SHA42" "$T/merges.log" && ! grep -q "issue close 42" "$T/gh.log" && echo "$out" | grep -qF "#142 issue-42 acme/widgets#42 already closed"'
rm -f "$T/issues.json"

# ---- DS-347: a clean desk-review verdict at the head settles the desk-review threads before it -----
# The payloads are #282 and #271's real GraphQL responses (review-threads.mjs query): a round-4 P0
# thread, fixed, with clean verdicts since. They were recorded after the threads were resolved by
# hand on 2026-10-30, so this copy reads them unresolved, as they stood when the merges stuck.
sed -e 's/| GitHub handle | `tester` |/| GitHub handle | `bigbenjoman` |/' "$T/config.md" > "$T/config-threads.md"
echo '| Clean review verdict | `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0` |' >> "$T/config-threads.md"
FX="$T/fixtures"; H282=3cdbb0d2756940c6579c70f60fea68b36f8d19a7; H271=1088c7a85aa3ec1c8ed4ce97114412c4e57168bd
mkdir -p "$FX"
jq '.data.repository.pullRequest.reviewThreads.nodes[].isResolved = false' "$S/fixtures/review-threads-282.json" > "$FX/review-threads-282.json"
jq '.data.repository.pullRequest.reviewThreads.nodes[].isResolved = false' "$S/fixtures/review-threads-271.json" > "$FX/review-threads-271.json"
SHA43=d333333333333333333333333333333333333333
cat > "$T/prs.json" <<EOF
{
  "141": { "head": "fix/T-41", "base": "main", "author": "bigbenjoman", "sha": "$H282", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "payload": "$FX/review-threads-282.json" },
  "142": { "head": "fix/T-42", "base": "main", "author": "bigbenjoman", "sha": "$H271", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "payload": "$FX/review-threads-271.json",
           "extra": [{ "id": "human", "isResolved": false, "isOutdated": false, "path": "desk/bin/pass.mjs", "line": 970,
                       "comments": { "nodes": [{ "author": { "login": "colleague" }, "body": "Why does this hold not show in desk-q?\nIt reads as merging.", "pullRequestReview": { "id": "PRR_colleague" } }] } }] },
  "143": { "head": "fix/T-43", "base": "main", "author": "bigbenjoman", "sha": "$SHA43", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "payload": "$FX/review-threads-282.json" }
}
EOF
q init merge-threads
for k in T-41 T-42 T-43; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; : > "$T/gh.log"; rm -f "$T/resolved.log"
tloop(){ out=$(DESK_CONFIG="$T/config-threads.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-41 T-42 T-43" 2>&1); rc=$?; }
tloop
check "DS-347 AC1: #282's fixed P0 thread is resolved once the clean verdict is at its head" 'grep -qx "141-PRRT_kwDOUtzuUs6xubre" "$T/resolved.log" && echo "$out" | grep -qF "#141 resolved desk-review thread desk/bin/desk-q.mjs:1227 \"**P0** This reads the raw cache." && echo "$out" | grep -q "settles it$"'
check "DS-347 AC1: with it resolved, the driver counts nothing unresolved and holds #282 as green" '! echo "$out" | grep -q "#141 has outstanding review feedback" && echo "$out" | grep -q "#141 green at 3cdbb0d27 — confirming"'
check "DS-347 AC1: #271's outdated P0 thread is resolved too"         'grep -qx "142-PRRT_kwDOUtzuUs6xoZmC" "$T/resolved.log" && echo "$out" | grep -qF "#142 resolved desk-review thread desk/bin/pass.mjs:968"'
check "DS-347 AC2: a thread a colleague opened stays unresolved and still holds the PR" '! grep -q "142-human" "$T/resolved.log" && echo "$out" | grep -q "#142 has outstanding review feedback (NONE, 1 unresolved)"'
check "DS-347: a clean verdict for an older head settles nothing"     '! grep -q "^143-" "$T/resolved.log" && echo "$out" | grep -q "#143 has outstanding review feedback (NONE, 1 unresolved)"'
check "DS-347 AC3: one refusal is not yet the person'\''s"            '[ "$(qf T-42 .merge_blocked)" = null ]'
tloop
check "DS-347 AC1: #282 merges, and its thread is not resolved twice" '[ "$(merged)" = 141 ] && [ "$(grep -c "resolveReviewThread" "$T/gh.log")" = 2 ]'
tloop
check "DS-347 AC3: refused on two loops while green, the PR is recorded for the person with the thread" '[ "$(qf T-42 .merge_blocked)" = "review feedback: 1 unresolved thread on a green PR, first desk/bin/pass.mjs:970 \"Why does this hold not show in desk-q?\"" ]'
echo "142-human" >> "$T/resolved.log"
tloop
check "DS-347 AC3: once the thread is resolved, the record is cleared and the PR goes on to merge" '[ "$(qf T-42 .merge_blocked)" = null ] && echo "$out" | grep -q "#142 green at 1088c7a85 — confirming"'
# A thread GitHub refuses to resolve still holds the PR, and says so.
jq '."143".sha = "'"$H282"'" | ."143".extra = [{ id: "REFUSED", isResolved: false, path: "src/b.ts", line: 2, comments: { nodes: [{ author: { login: "bigbenjoman" }, body: "**P1**: x", pullRequestReview: { id: "PRR_kwDOUtzuUs8AAAABU_uh9Q" } }] } }]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
tloop; tloop   # the first merges #142, so only the second reaches #143
check "DS-347: a thread GitHub refuses to resolve still holds the PR"  'echo "$out" | grep -qF "#143 could not resolve desk-review thread src/b.ts:2" && echo "$out" | grep -q "#143 has outstanding review feedback (NONE, 1 unresolved)"'

finish approval
