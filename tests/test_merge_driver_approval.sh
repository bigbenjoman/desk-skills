#!/usr/bin/env bash
# suite: merge driver: merge approval, Done moves and review threads (offline, fake gh)
# layer: L3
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
check "DS-203 AC3: declined, the pass reports a green PR as ready to merge" 'js ".waiting[]" | grep -qF "T-21: READY TO MERGE — PR #121 is out of draft and green, and no merge driver merges it ($ASKED, and merging was declined for this batch at Stage 3): merge it yourself once no review thread is left unresolved"'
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
q set T-21 merge_after=null
# issue-1981 AC1/AC4: an enrolled cloud PR whose shadow review is not logged is shown held, and gets no merge line.
SHADOW_F=$(DESK_CONFIG="$T/config-ask.md" node "$B/shadow-review.mjs" file)
mkdir -p "$(dirname "$SHADOW_F")"
printf '{"v":1,"items":{"T-21#121":{"ticket":"T-21","pr":121,"head":"%s","key":"shadow.T-21","state":"running","round":1,"session":"sid-shadow","started_at":"%s","tries":0,"cloud":{"p0":0,"p1":0,"p2":0,"findings":[]}}}}\n' "$SHA21" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$SHADOW_F"
mpj "$T/config-ask.md"
check "issue-1981 AC4: an enrolled, unlogged cloud PR is shown as held by shadow review, with no merge line" 'js ".waiting[]" | grep -qF "T-21: MERGE HELD — PR #121 is out of draft and green, but held by shadow review (not logged yet): do not merge it yet" && ! js ".waiting[]" | grep -q "T-21: READY TO MERGE" && ! js ".waiting[]" | grep -q "gh pr merge 121"'
# Its finding quotes a {code:bash} tag, which Jira wiki markup would read as a block nothing closes.
# issue-1981: a cloud PR merged with a P0 its shadow review found has a follow-up filed only where §3
# gh-issue-create is yes; otherwise it is put to the person once with the issue's text, and nothing is filed.
SHADOW_DUE=$(printf '{"v":1,"items":{"T-21#121":{"ticket":"T-21","pr":121,"head":"%s","key":"shadow.T-21","state":"logged","round":1,"tries":0,"first":{"head":"%s"},"missed":[{"sev":"P0","at":"src/a.ts:3","text":"src/a.ts:3 drops the write under {code:bash}"}],"hold":{"active":false,"missed":true,"head":"%s","findings":[{"sev":"P0","at":"src/a.ts:3"}],"follow_up_due":{"head":"%s"}},"cloud":{"p0":0,"p1":0,"p2":0,"findings":[]}}}}' "$SHA21" "$SHA21" "$SHA21" "$SHA21")
printf '%s\n' "$SHADOW_DUE" > "$SHADOW_F"
: > "$T/gh.log"
mpj "$T/config-ask.md"
check "issue-1981: with §3 gh-issue-create not yes, the follow-up is put to the person and no issue is filed" 'js ".waiting[]" | grep -qF "T-21: FOLLOW-UP TO FILE — PR #121 merged with 1 P0/P1 its shadow review found" && js ".waiting[]" | grep -qF "P0 src/a.ts:3: \`src/a.ts:3 drops the write under (code:bash)\`" && ! grep -q "^issue create" "$T/gh.log"'
mpj "$T/config-ask.md"
check "issue-1981: and put to the person once, not on every pass" '! js ".waiting[]" | grep -q "FOLLOW-UP TO FILE" && ! grep -q "^issue create" "$T/gh.log"'
sed 's/^| `pr-ready` | Undraft | `yes` | `yes` |$/&\n| `gh-issue-create` | Open a GitHub issue | `ask` | `yes` |/' "$T/config-ask.md" > "$T/config-issue.md"
printf '%s\n' "$SHADOW_DUE" > "$SHADOW_F"
mpj "$T/config-issue.md"
check "issue-1981: with §3 gh-issue-create yes, the follow-up issue is filed once, linked to the merged PR" '[ "$(grep -c "^issue create --repo acme/widgets --title T-21: follow-up to #121" "$T/gh.log")" = 1 ] && ! js ".waiting[]" | grep -q "FOLLOW-UP TO FILE" && grep -q "issues/900" "$SHADOW_F"'
mpj "$T/config-issue.md"
check "issue-1981: and not filed again on the next pass" '[ "$(grep -c "^issue create" "$T/gh.log")" = 1 ]'
# issue-1981: on a Jira-tracked repo the follow-up goes to Jira, under §3 jira-create, never to a GitHub
# issue: put to the person while jira-create is not yes, filed once with desk-jira create where it is.
# The fake desk-jira's create lints the body as the real one does before it files anything: the body
# file through desk-jira's own markdown-to-wiki conversion, then ticket-lint.mjs, refused on a blocking finding.
awk '/^md_to_wiki\(\) \{/,/^}$/' "$SRC/bin/desk-jira" > "$T/md-to-wiki.sh"
cat > "$T/stub/desk-jira" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$T/jira-create.log"
case "\$1" in
  create)
    . "$T/md-to-wiki.sh"
    wiki=\$(md_to_wiki < "\$4") || { echo "desk-jira: could not convert \$4" >&2; exit 2; }
    findings=\$(jq -n --arg t "\$2" --arg text "\$wiki" '{key: "the new ticket", type: \$t, text: \$text, wiki: true, blocks: [], parent: null, siblings: [], facts: []}' | node "$B/ticket-lint.mjs") \
      || { printf 'desk-jira: not created: the ticket has blocking findings (ticket-template.md):\n%s\n' "\$findings" >&2; exit 1; }
    echo "created T-900" ;;
  search) echo '{"issues": []}' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/desk-jira"; : > "$T/jira-create.log"
sed 's/^| Tracker | `none` |$/| Tracker | `jira` |/' "$T/config-issue.md" > "$T/config-jira-ask.md"
sed 's/^| `pr-ready` | Undraft | `yes` | `yes` |$/&\n| `jira-create` | Create Jira tickets | `ask` | `yes` |/' "$T/config-jira-ask.md" > "$T/config-jira.md"
printf '%s\n' "$SHADOW_DUE" > "$SHADOW_F"; : > "$T/gh.log"
mpj "$T/config-jira-ask.md"
check "issue-1981: Jira-tracked, with §3 jira-create not yes, the follow-up is put to the person, naming jira-create, and nothing is filed" 'js ".waiting[]" | grep -qF "T-21: FOLLOW-UP TO FILE — PR #121 merged with 1 P0/P1 its shadow review found, and config §3 jira-create is" && js ".waiting[]" | grep -qF "so desk files no Jira ticket" && ! grep -q "^create" "$T/jira-create.log" && ! grep -q "^issue create" "$T/gh.log"'
printf '%s\n' "$SHADOW_DUE" > "$SHADOW_F"
mpj "$T/config-jira.md"
check "issue-1981: Jira-tracked, with §3 jira-create yes, the follow-up is filed once in Jira, never as a GitHub issue, even with gh-issue-create yes" '[ "$(grep -c "^create Bug T-21: follow-up to #121" "$T/jira-create.log")" = 1 ] && ! grep -q "^issue create" "$T/gh.log" && ! js ".waiting[]" | grep -q "FOLLOW-UP TO FILE" && grep -q "\"follow_up\": *\"T-900\"" "$SHADOW_F"'
mpj "$T/config-jira.md"
check "issue-1981: and not filed again in Jira on the next pass" '[ "$(grep -c "^create" "$T/jira-create.log")" = 1 ]'
rm -f "$T/stub/desk-jira"
rm -f "$SHADOW_F"

q set-batch approved.merge=true
mloop "$T/config-no.md"
check "DS-203 AC4: a batch approval never outranks a §3 no" '[ $rc -eq 1 ] && echo "$out" | grep -qF "FAIL: config §3 autopilot-merge is \"no\"" && [ ! -s "$T/merges.log" ]'
out=$(DESK_CONFIG="$T/config-no.md" node "$B/desk-env.mjs" merge-grant); rc=$?
check "DS-203 AC4: at no nothing merges, and the reason names the row at no" '[ $rc -eq 1 ] && [ "$out" = "$(printf "none\tconfig §3 autopilot-merge is \"no\"")" ]'
mpj "$T/config-ask.md"
check "DS-203 AC2: approved, the pass leaves green PRs to the merge driver" '! js ".waiting[]" | grep -q "READY TO MERGE"'
mloop "$T/config-ask.md"
check "DS-203 AC2: approved at Stage 3, the driver starts though both rows are ask" '[ $rc -eq 0 ] && echo "$out" | grep -q "merge-by=batch" && echo "$out" | grep -q "#121 green at b11111111 — confirming"'
mloop "$T/config-ask.md"
check "DS-203 AC2: the green PR merges with no further question, pinned to its head" '[ "$(merged)" = 121 ] && grep -qx "121 main $SHA21" "$T/merges.log"'
check "DS-203 AC2: the merge is noted in batch-notes.md" 'grep -qxF -- "- [T-21] merged #121 at $SHA21: $ASKED, and merging was approved for this batch at Stage 3" "$T/state/batch-notes.md"'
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
check "DS-336 AC1: the merged ticket is moved to Done and read back"  '[ "$(merged)" = 131 ] && grep -qx "transition T-31 Done" "$T/jira-close.log" && [ "$(cat "$T/jira-status/T-31")" = Done ] && echo "$out" | grep -q "#131 T-31 moved to Done (read back; §3 jira-close-own-merged)"'
check "DS-336 AC1: the status is read again after the transition"     '[ "$(grep -c "^get T-31 --json" "$T/jira-close.log")" = 2 ]'
check "DS-502 AC1: once Done, the issue the ticket links is closed naming it and its PR" 'grep -qxF "issue close 7 --repo acme/widgets --comment Closed by desk: every ticket filed for this issue is done: T-31 (#131)." "$T/gh.log" && echo "$out" | grep -qF "#131 T-31 acme/widgets#7 closed: "'
check "DS-502 AC4: the issue it links in another repo is not touched" '! grep -qE "issue (view|close) 8" "$T/gh.log"'
cloop "$T/config-close.md"
check "DS-336 AC2: another PR open on the key, by anyone and on any base, leaves the ticket as it is" '[ "$(merged)" = "131 132" ] && ! grep -q "transition T-32" "$T/jira-close.log" && echo "$out" | grep -q "#132 T-32 left as it is: #133 still open on the key"'
jq --arg s "$SHA34" '. + { "134": { head: "fix/T-34", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
cloop "$T/config-noclose.md"; cloop "$T/config-noclose.md"
check "DS-336 AC3: with jira-close-own-merged not yes, a merge moves nothing" '[ "$(merged)" = "131 132 134" ] && ! grep -q "T-34" "$T/jira-close.log" && echo "$out" | grep -q "#134 T-34 left as it is: config §3 jira-close-own-merged is ask"'
mpj "$T/config-close.md"
check "DS-336 AC4: a ticket done with no PR merged (a triage already-fixed) is never closed" '! grep -q "T-33" "$T/jira-close.log" && [ "$(grep -c "^transition" "$T/jira-close.log")" = 1 ]'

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
