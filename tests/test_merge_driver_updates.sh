#!/usr/bin/env bash
# suite: merge driver: preview leases and branch updates (offline, fake gh)
# runs: tests/test_merge_driver_reruns.sh
# layer: L3
# budget: 550 DS-1857 (63 of 85 loop launch sites times the unsplit 559 CPU s CI p90, plus 20% and fixture allowance)
# The rest of test_merge_driver_reruns.sh, one loop at a time, set up by merge_driver_setup.sh: a preview
# check's rerun and a BEHIND update waiting on its Vercel team's preview-build lease, BEHIND updates made
# only for the next PR in order, at most 3 a UTC day, and a PR red only where its base was red.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

write_flaky_config config-flaky.md "$FLAKY"
stub_jira_close
# ---- DS-912: a preview check's rerun takes a unit of its Vercel team's preview-build lease first ----
cp "$T/config-flaky.md" "$T/config-vercel.md"; echo '| Vercel | `acme` `web: prj_1` |' >> "$T/config-vercel.md"
machine(){ printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `preview-build=on` | test |\n| `preview-build-slots` | `%s` | test |\n' "$2" > "$1"; }
machine "$T/machine-one.md" 1; machine "$T/machine-two.md" 2
LD="$T/leases"
hold(){ DESK_LEASE_DIR="$LD" DESK_MACHINE="$1" node "$B/leases.mjs" acquire preview-build acme --ttl 1200 --no-owner --label "$2" >/dev/null 2>&1; }
leases(){ DESK_LEASE_DIR="$LD" node "$B/leases.mjs" list --json 2>/dev/null | jq -r '"\(.label) \(.owner)"' | paste -sd',' -; }
SHA912=e912000000000000000000000000000000000000; SHA913=e913000000000000000000000000000000000000; SHA914=e914000000000000000000000000000000000000
SHA915=e915000000000000000000000000000000000000
cat > "$T/prs.json" <<EOF
{ "1912": { "head": "fix/T-912", "base": "main", "sha": "$SHA912", "state": "open", "draft": false, "checks": [["test", "SUCCESS", 9090], ["Vercel Preview", "FAILURE", 9912]] },
  "1913": { "head": "fix/T-913", "base": "main", "sha": "$SHA913", "state": "open", "draft": false, "checks": [["test", "SUCCESS", 9090], ["build", "FAILURE", 9913]] },
  "1914": { "head": "fix/T-914", "base": "main", "sha": "$SHA914", "state": "open", "draft": false, "checks": [["test", "SUCCESS", 9090], ["deploy-preview", "FAILURE", 9914]] },
  "1915": { "head": "fix/T-915", "base": "main", "sha": "$SHA915", "state": "open", "draft": false, "checks": [["test", "SUCCESS", 9090], ["Vercel", "FAILURE"], ["build", "FAILURE", 9915]] } }
EOF
q init merge-preview
for k in T-912 T-913 T-914 T-915; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; : > "$T/gh.log"
pvloop(){ out=$(DESK_CONFIG="$T/config-vercel.md" DESK_MACHINE="$1" DESK_LEASE_DIR="$LD" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$2" 2>&1); rc=$?; }
hold "$T/machine-one.md" "acme/site#7"
pvloop "$T/machine-one.md" "T-912 T-913 T-915"
check "DS-912 AC3: with the team's one unit held, a preview check is not rerun, and the log says it waits on the preview build" '! grep -q "run rerun 9912" "$T/gh.log" && echo "$out" | grep -qF "#1912 red + completed, but waits on the preview build before rerunning: the preview-build slot for acme is held by acme/site#7 (no owner" && [ ! -e "$SD/reruns-1912-$SHA912" ] && [ ! -e "$SD/cooldown-1912" ]'
check "DS-912 AC3: a red check that is no preview is rerun as before" 'grep -q "run rerun 9913 --repo acme/widgets --failed" "$T/gh.log" && [ "$(leases)" = "acme/site#7 null" ]'
check "DS-912 AC3: a red Vercel status with no run is not rerun, so the build beside it reruns without the lease" 'grep -q "run rerun 9915 --repo acme/widgets --failed" "$T/gh.log" && ! echo "$out" | grep -q "#1915 .*waits on the preview build"'
rm -rf "$LD"
pvloop "$T/machine-one.md" "T-912"
check "DS-912 AC3: once a unit is free the rerun takes it, labelled with the PR, and runs" 'grep -q "run rerun 9912 --repo acme/widgets --failed" "$T/gh.log" && [ "$(leases)" = "acme/widgets#1912 null" ]'
rm -rf "$LD"; hold "$T/machine-two.md" "acme/site#7"; hold "$T/machine-two.md" "acme/docs#8"
pvloop "$T/machine-two.md" "T-914"
check "DS-912 AC5: with preview-build-slots 2 and both held, the third build waits" '! grep -q "run rerun 9914" "$T/gh.log" && echo "$out" | grep -qF "#1914 red + completed, but waits on the preview build before rerunning: all 2 preview-build slots for acme are held"'
rm -rf "$LD"; : > "$T/gh.log"
pvloop "$T/machine-two.md" "T-914"
check "DS-912 AC5: and runs once a unit is free" 'grep -q "run rerun 9914 --repo acme/widgets --failed" "$T/gh.log" && [ "$(leases)" = "acme/widgets#1914 null" ]'
# A BEHIND PR's update-branch is a new head, so a new preview build: it takes the PR's unit first too.
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-vercel.md" > "$T/config-vercel-up.md"
SHA916=e916000000000000000000000000000000000000
jq --arg s "$SHA916" '. + { "1916": { head: "fix/T-916", base: "main", sha: $s, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-916 Bug A; q set T-916 branch=fix/T-916 state=done result.pr=1916
uploop(){ out=$(DESK_CONFIG="$T/config-vercel-up.md" DESK_MACHINE="$T/machine-one.md" DESK_LEASE_DIR="$LD" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-916 2>&1); rc=$?; }
rm -rf "$LD"; hold "$T/machine-one.md" "acme/site#7"; : > "$T/gh.log"
uploop
check "DS-912: with the team's one unit held, a BEHIND PR is not updated, and the log says it waits on the preview build" '! grep -q "pr update-branch 1916" "$T/gh.log" && echo "$out" | grep -qF "#1916 BEHIND, but waits on the preview build before updating the branch: the preview-build slot for acme is held by acme/site#7 (no owner" && [ ! -e "$SD/updated-1916-$SHA916" ]'
rm -rf "$LD"
uploop
check "DS-912: once a unit is free the update takes it, labelled with the PR, and runs" 'grep -q "pr update-branch 1916 --repo acme/widgets" "$T/gh.log" && [ "$(leases)" = "acme/widgets#1916 null" ] && [ -e "$SD/updated-1916-$SHA916" ]'

# ---- DS-1123: only the next PR in order is updated, and no PR more than 3 times a UTC day ---------
SHA917=e917000000000000000000000000000000000000; SHA918=e918000000000000000000000000000000000000; SHA919=e919000000000000000000000000000000000000
jq --arg a "$SHA917" --arg b "$SHA918" --arg c "$SHA919" '. + {
  "1917": { head: "fix/T-917", base: "main", sha: $a, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] },
  "1918": { head: "fix/T-918", base: "main", sha: $b, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] },
  "1919": { head: "fix/T-919", base: "main", sha: $c, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "FAILURE", 9919]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
# A queue of their own: every queue ticket joins the loop, and T-916 above would be first in order.
q init merge-next
for k in T-917 T-918 T-919; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config.md" > "$T/config-up.md"
nxloop(){ out=$(DESK_CONFIG="$T/config-up.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-917 T-918 T-919" 2>&1); rc=$?; }
ups(){ grep -c "^pr update-branch $1 " "$T/gh.log"; }
: > "$T/gh.log"
nxloop
check "DS-1123 AC3: the next PR in order behind main is updated" '[ "$(ups 1917)" = 1 ] && [ -e "$SD/updated-1917-$SHA917" ]'
check "DS-1123 AC1: a green PR behind main that is not next is not updated, and the log says which is" '[ "$(ups 1918)" = 0 ] && echo "$out" | grep -qF "#1918 BEHIND at e91800000, but not next in order (#1917 is first) — not updated this loop"'
check "DS-1123 AC1: a red PR behind main, red on more than its base, is not next and is not updated" '[ "$(ups 1919)" = 0 ] && echo "$out" | grep -qF "#1919 BEHIND at e91900000, but not next in order (it is red) — not updated this loop"'
# #1917 now merges after another ticket's PR: it is not next, so #1918 is.
q set T-917 merge_order=T-916; : > "$T/gh.log"
nxloop
check "DS-1123 AC1: a PR held by merge order is not next, and says so" '[ "$(ups 1917)" = 0 ] && echo "$out" | grep -qF "#1917 BEHIND at e91700000, but not next in order (it merges after the PR of T-916) — not updated this loop"'
check "DS-1123 AC3: the first PR with nothing holding it is next instead, and is updated" '[ "$(ups 1918)" = 1 ]'
# AC2: #1917 updated twice more today at new heads, reaching the cap of 3.
q set T-917 merge_order=null
setsha(){ jq --arg p "$1" --arg s "${2}00000000000000000000000000000000000" '.[$p].sha = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
for s in e917b e917c; do setsha 1917 "$s"; nxloop; done
check "DS-1123 AC2: a PR updated 3 times today has reached the cap" '[ "$(ups 1917)" = 2 ] && [ "$(cut -d" " -f2 "$SD/update-count-1917")" = 3 ]'
# DS-1597 AC2: at the cap, with a ready PR ahead of it in order, the cap holds and no lift is spent.
SHA915=e915000000000000000000000000000000000000
jq --arg s "$SHA915" '. + { "1915": { head: "fix/T-915", base: "main", sha: $s, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-915 Bug A; q set T-915 branch=fix/T-915 state=done result.pr=1915
setsha 1917 e917d; : > "$T/gh.log"
out=$(DESK_CONFIG="$T/config-up.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-915 T-917 T-918 T-919" 2>&1)
check "DS-1597 AC2: a PR at the cap with a ready PR ahead of it is not updated, and its lift is not spent" \
  '[ "$(ups 1917)" = 0 ] && [ "$(ups 1915)" = 1 ] && [ ! -e "$SD/update-lift-1917" ] && echo "$out" | grep -qF "#1917 BEHIND at e917d0000, but not next in order (#1915 is first) — not updated this loop"'
# #1915 merges, so nothing is ahead of #1917 any more.
jq 'del(."1915")' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; q set T-915 result.pr=null
# DS-1597 AC1: first in order with no ready PR ahead of it, it is updated once more, and the log says why.
: > "$T/gh.log"; nxloop
check "DS-1597 AC1: a PR at the cap, first in order with no ready PR ahead, is updated a fourth time" \
  '[ "$(ups 1917)" = 1 ] && [ "$(cut -d" " -f2 "$SD/update-count-1917")" = 4 ] && [ -e "$SD/updated-1917-e917d00000000000000000000000000000000000" ] && [ "$(cat "$SD/update-lift-1917")" = "$(date -u +%Y-%m-%d)" ]'
check "DS-1597 AC1: and the log says the cap was lifted and why" \
  'echo "$out" | grep -qF "#1917 BEHIND: gh pr update-branch already ran 3 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, but it is first in order with no ready PR ahead of it — the cap is lifted for one more update today"'
# While the lifted update's checks run, it keeps its turn: the PR after it is not updated past it.
setsha 1917 e917f; setsha 1918 e918f
jq '."1917".mergeState = "BLOCKED" | ."1917".checks = [["test", "QUEUED", 9090]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
: > "$T/gh.log"; nxloop
check "DS-1597 AC1: past its lift, a PR whose checks run keeps its turn, so the PR after it is not updated" \
  '[ "$(ups 1918)" = 0 ] && echo "$out" | grep -qF "#1918 BEHIND at e918f0000, but not next in order (#1917 is first) — not updated this loop"'
jq '."1917".mergeState = "BEHIND" | ."1917".checks = [["test", "SUCCESS", 9090]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
# One lift a day: at its next head it is held, so the PR after it is next and is updated in the same loop.
setsha 1917 e917e; setsha 1918 e918b; : > "$T/gh.log"
nxloop
check "DS-1123 AC2: past the day's one lift it is not updated again, and the log names the cap" \
  '[ "$(ups 1917)" = 0 ] && echo "$out" | grep -qF "#1917 BEHIND at e917e0000, but not next in order (gh pr update-branch already ran 4 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used) — not updated this loop"'
check "DS-1123: a PR at the day's cap gives the next-in-order slot to the PR after it" '[ "$(ups 1918)" = 1 ]'
echo "2000-01-01 3" > "$SD/update-count-1917"; : > "$T/gh.log"
nxloop
check "DS-1123 AC2: a new UTC day starts the count again" '[ "$(ups 1917)" = 1 ] && [ "$(cut -d" " -f2 "$SD/update-count-1917")" = 1 ]'
# A green PR not BEHIND, past every hold, is next in order and holds back the BEHIND PRs after it.
jq '."1917".mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
setsha 1918 e918c; : > "$T/gh.log"
nxloop
check "DS-1123: a green PR on its way to merge is next, so the BEHIND PR after it waits" '[ "$(ups 1918)" = 0 ] && echo "$out" | grep -qF "#1918 BEHIND at e918c0000, but not next in order (#1917 is first) — not updated this loop"'
# Held with no clean review at its head, it is not on its way to merge, so it holds nothing back.
cp "$T/config-up.md" "$T/config-up-rv.md"
echo '| Local review command | `/desk-review` |' >> "$T/config-up-rv.md"
echo "| Clean review verdict | \`$CLEAN\` |" >> "$T/config-up-rv.md"
rm -f "$SD/green-1917"; : > "$T/gh.log"
vp 1918 e918c00000000000000000000000000000000000 "$CLEAN"
jq --arg pl "$T/vp-1918.json" '."1918".payload = $pl' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
out=$(DESK_CONFIG="$T/config-up-rv.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-917 T-918 T-919" 2>&1)
check "DS-1123: a green PR held for its review is not next, so the BEHIND PR after it is updated" '[ "$(ups 1918)" = 1 ] && ! grep -q "^1917 " "$T/merges.log"'
# ---- DS-1557: a PR with no clean review at its head takes no turn, BEHIND or with its checks running ----
# turn_prs <A's merge state> <A's check> <A's check conclusion> <A's verdict> <B's merge state>: #1950 (A,
# first) and #1951 (B, clean-reviewed), in a queue of their own.
SHA950=e950000000000000000000000000000000000000; SHA951=e951000000000000000000000000000000000000
GAPS='p0=0 p1=0 p2=0 deferred=0 gaps=2 unrefuted=0 partial=0'
turn_prs(){
  vp 1950 "$SHA950" "$4"; vp 1951 "$SHA951" "$CLEAN"
  jq --arg a "$SHA950" --arg b "$SHA951" --arg ms "$1" --arg c "$2" --arg cc "$3" --arg bms "$5" --arg pa "$T/vp-1950.json" --arg pb "$T/vp-1951.json" '. + {
    "1950": { head: "fix/T-950", base: "main", sha: $a, state: "open", draft: false, mergeState: $ms, payload: $pa, checks: ([["test", "SUCCESS", 9090], [$c, $cc, 9950]] | unique_by(.[0])) },
    "1951": { head: "fix/T-951", base: "main", sha: $b, state: "open", draft: false, mergeState: $bms, payload: $pb, checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
  rm -f "$SD"/green-195* "$SD"/updated-195* "$SD"/update-count-195*; : > "$T/gh.log"; : > "$T/merges.log"
}
turn_loop(){ out=$(DESK_CONFIG="${1:-$T/config-up-rv.md}" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-950 T-951" 2>&1); rc=$?; }
q init merge-turn
for k in T-950 T-951; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
turn_prs BEHIND lint SUCCESS "$GAPS" BEHIND; turn_loop
check "DS-1557 AC1: a BEHIND PR whose verdict at its head is not clean takes no turn, and the log says why" '[ "$(ups 1950)" = 0 ] && echo "$out" | grep -qF "#1950 BEHIND at e95000000, but not next in order (it has no clean review at its head: its review verdict at e95000000 is not clean (gaps=2)) — not updated this loop"'
check "DS-1557 AC1: the clean PR after it takes the turn in the same loop" '[ "$(ups 1951)" = 1 ]'
turn_prs BLOCKED lint QUEUED "$GAPS" BEHIND; turn_loop
check "DS-1557 AC1: nor does one whose checks are running, so the clean PR after it takes the turn" '[ "$(ups 1951)" = 1 ] && echo "$out" | grep -q "#1950 not green yet (pending)"'
# A required check ("test") that never reported starts only at a new head, which no review comes before.
turn_prs BEHIND lint SUCCESS "$GAPS" BEHIND
jq '."1950".checks = [["lint", "SUCCESS", 9950]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; turn_loop
check "DS-1557: an unreviewed BEHIND PR a required check never reported on is updated, and gives its turn to the PR after it" '[ "$(ups 1950)" = 1 ] && [ "$(ups 1951)" = 1 ]'
# B was green a loop ago (green-1951), so this loop may merge it.
turn_prs BEHIND lint SUCCESS "$GAPS" CLEAN; echo "$SHA951 1" > "$SD/green-1951"; turn_loop
check "DS-1557 AC3: with the first PR's verdict not clean, the clean green PR after it merges in the same loop" '[ "$(merged)" = 1951 ] && echo "$out" | grep -q "#1950 BEHIND at e95000000, but not next in order" && echo "$out" | grep -q "#1951 MERGED"'
turn_prs CLEAN lint SUCCESS "$GAPS" CLEAN; echo "$SHA951 1" > "$SD/green-1951"; turn_loop
check "DS-1557 AC3: and when the first is green, HELD for that verdict" '[ "$(merged)" = 1951 ] && echo "$out" | grep -q "#1950 green at e95000000, HELD with no clean review at its head" && echo "$out" | grep -q "#1951 MERGED"'
turn_prs BEHIND lint SUCCESS "$CLEAN" BEHIND; turn_loop
check "DS-1557: one clean at its head still takes its turn, and the PR after it waits" '[ "$(ups 1950)" = 1 ] && [ "$(ups 1951)" = 0 ] && echo "$out" | grep -qF "#1951 BEHIND at e95100000, but not next in order (#1950 is first)"'
turn_prs BLOCKED lint QUEUED "$CLEAN" BEHIND; turn_loop
check "DS-1557: so does one clean at its head with its checks running" '[ "$(ups 1951)" = 0 ] && echo "$out" | grep -qF "#1951 BEHIND at e95100000, but not next in order (#1950 is first)"'
# An outside reviewer's check still running has given no verdict yet, so it keeps the turn.
cp "$T/config-up-rv.md" "$T/config-up-rv-ext.md"; echo '| State checks | `🔐 Review gate: external agent-pullbot` |' >> "$T/config-up-rv-ext.md"
turn_prs BLOCKED '🔐 Review gate' QUEUED - BEHIND; turn_loop "$T/config-up-rv-ext.md"
check "DS-1557: one whose outside reviewer's check is running keeps its turn" '[ "$(ups 1951)" = 0 ] && echo "$out" | grep -qF "#1951 BEHIND at e95100000, but not next in order (#1950 is first)"'

# DS-1557 AC2: from try_pr's first claim to its end, every `return 1` gives the turn back on its own line, or
# a `turn:` comment on that line or the one above says why it is kept. Prints each line with neither.
turn_kept(){
  awk '/^try_pr\(\)\{/ { f = 1 } f && /^}/ { exit }
    f && /next_in_order "\$n"/ { claimed = 1 }
    claimed && !/^[[:space:]]*#/ && /return 1([^0-9]|$)/ { n++; if ($0 !~ /next_release "\$n"/ && $0 !~ /# turn:/ && above !~ /# turn:/) print FNR ": " $0 }
    { above = $0 } END { if (n < 10) print "only " n + 0 " returns found after the claim" }' "$1"
}
DRIVER="$B/merge-driver.sh"
out=$(turn_kept "$DRIVER")
check "DS-1557 AC2: every return after the claim releases the turn or says why it keeps it" '[ -z "$out" ]'
sed '/HELD with no clean review at its head/,/return 1/s/next_release "\$n"; return 1/return 1/' "$DRIVER" > "$T/driver-held.sh"
out=$(turn_kept "$T/driver-held.sh")
check "DS-1557 AC2: that check fails on a return with neither" '[ "$(printf "%s\n" "$out" | grep -c "return 1")" = 1 ]'

# ---- DS-1822: a PR stuck first in order is passed over, and the PRs behind it still merge -------------
# #1950 is first, clean-reviewed and BEHIND, its update asked at its head and no new head coming: it keeps
# the turn, so #1951 waits behind it, until it has held the turn for MERGE_DRIVER_HEAD_TURN_SECS.
turn_prs BEHIND lint SUCCESS "$CLEAN" BEHIND; rm -f "$SD"/turn-195*; touch "$SD/updated-1950-$SHA950"; turn_loop
check "DS-1822 AC4 loop 1: the stuck first PR keeps its turn, and the PR behind it waits" \
  '[ "$(ups 1950)" = 0 ] && [ "$(ups 1951)" = 0 ] && echo "$out" | grep -qF "#1950 BEHIND; update already requested at e95000000 (" && echo "$out" | grep -qF "#1951 BEHIND at e95100000, but not next in order (#1950 is first)" && [ "$(cut -d" " -f1 "$SD/turn-1950")" = "$SHA950" ]'
echo "$SHA950 $(( $(date +%s) - 1801 ))" > "$SD/turn-1950"; : > "$T/gh.log"; turn_loop
check "DS-1822 AC1 loop 2: past MERGE_DRIVER_HEAD_TURN_SECS at one head, it is HELD as blocking, naming it" \
  'echo "$out" | grep -qF "#1950 HELD as blocking: it has been first in order at e95000000 since " && echo "$out" | grep -qF "past MERGE_DRIVER_HEAD_TURN_SECS=1800, so it is passed over until it gets one — the next ready PR takes its turn" && [ "$(cut -d" " -f3 "$SD/turn-1950")" = passed ]'
check "DS-1822 AC1 loop 2: and the next ready PR takes the turn and is updated" '[ "$(ups 1950)" = 0 ] && [ "$(ups 1951)" = 1 ] && ! echo "$out" | grep -qF "(#1950 is first)"'
check "DS-1903: passed over inside the bound, its pending update is still named as its hold" \
  'echo "$out" | grep -qE "#1950 BEHIND; update already requested at e95000000 \([0-9:]{5}Z\) — HELD for it to land"'
touch -t 202001010000 "$SD/updated-1950-$SHA950"; : > "$T/gh.log"; turn_loop
check "DS-1903: passed over past the bound, its update is asked once more while #1951 keeps the turn" \
  '[ "$(ups 1950)" = 1 ] && [ -f "$SD/update-reask-1950-$SHA950" ] && echo "$out" | grep -qF "#1950 BEHIND; the update requested at e95000000 is stale (no new head 45 minutes after it) — dropped, and updating again" && echo "$out" | grep -qF "#1951 BEHIND; update already requested at e95100000"'
touch -t 202001010000 "$SD/updated-1950-$SHA950"; : > "$T/gh.log"; turn_loop; turn_loop
check "DS-1903: that one stale too, it is HELD for a person and never asked a third time" \
  '[ "$(ups 1950)" = 0 ] && echo "$out" | grep -qF "#1950 BEHIND; gh pr update-branch was asked twice at e95000000 and GitHub gave no new head either time — HELD"'
# #1951's update gives it a new head, green, clean-reviewed and confirmed a loop ago; #1950 is still stuck.
SHA951B=e951b00000000000000000000000000000000000
vp 1951 "$SHA951B" "$CLEAN"; setsha 1951 e951b
jq '."1951".mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
echo "$SHA951B 1" > "$SD/green-1951"; : > "$T/gh.log"; turn_loop
check "DS-1822 AC4 loop 3: the PR behind the stuck one merges, two loops after the turn passed it" '[ "$(merged)" = 1951 ] && echo "$out" | grep -q "#1951 MERGED" && [ "$(cut -d" " -f3 "$SD/turn-1950")" = passed ]'
# A new head on #1950 starts its time again, and it takes the turn once more.
vp 1950 e950b00000000000000000000000000000000000 "$CLEAN"; setsha 1950 e950b
jq '."1951".draft = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; : > "$T/gh.log"; turn_loop
check "DS-1822 AC1: a new head on the passed PR takes the turn again, and it is updated" \
  '[ "$(ups 1950)" = 1 ] && [ "$(cut -d" " -f1 "$SD/turn-1950")" = e950b00000000000000000000000000000000000 ] && [ -z "$(cut -d" " -f3 "$SD/turn-1950")" ] && ! echo "$out" | grep -q "HELD as blocking"'
# Passed over with no other ready PR to take the turn, it gets the turn back on the next loop.
echo "e950b00000000000000000000000000000000000 $(( $(date +%s) - 1801 )) passed" > "$SD/turn-1950"; : > "$T/gh.log"; turn_loop
check "DS-1822: passed over with nothing else to take the turn, its record is dropped" 'echo "$out" | grep -qF "#1950 HELD as blocking" && [ ! -e "$SD/turn-1950" ]'
turn_loop
check "DS-1822: so on the next loop it holds the turn afresh" '! echo "$out" | grep -qF "HELD as blocking" && [ "$(cut -d" " -f1 "$SD/turn-1950")" = e950b00000000000000000000000000000000000 ] && [ $(( $(date +%s) - $(cut -d" " -f2 "$SD/turn-1950") )) -lt 1800 ] && [ -z "$(cut -d" " -f3 "$SD/turn-1950")" ]'

# Red only on a known flaky check the waiver covers (reruns spent), a BEHIND PR takes its turn as a green one.
SHA921=e921000000000000000000000000000000000000
jq --arg s "$SHA921" '. + { "1921": { head: "fix/T-921", base: "main", sha: $s, state: "open", draft: false, mergeState: "BEHIND", files: ["src/q.ts"],
  checks: [["test", "SUCCESS", 9090], ["e2e", "FAILURE", 9921]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-waived; q add T-921 Bug A; q set T-921 branch=fix/T-921 state=done result.pr=1921
for f in reruns reruns-ok; do printf 'e2e\ne2e\n' > "$SD/$f-1921-$SHA921"; done
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-flaky.md" > "$T/config-flaky-up.md"
: > "$T/gh.log"
out=$(DESK_CONFIG="$T/config-flaky-up.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-921 2>&1)
check "DS-1123: a BEHIND PR red only on a waived flaky check is next, and is updated" '[ "$(ups 1921)" = 1 ] && [ -e "$SD/updated-1921-$SHA921" ]'

# ---- a ready PR red only where its base was red, the base green since ----------------------------
# Where §3 pr-update-branch is yes, the driver updates its branch from the base rather than rerun its
# old merge commit (stale-base.mjs, the pass's own predicate), records it on the ticket, and waits for
# the new head; without the grant it reruns as before.
SHA930=f930000000000000000000000000000000000000; MB930=f93a000000000000000000000000000000000000; TIP930=f93b000000000000000000000000000000000000
jq --arg s "$SHA930" '. + { "1930": { head: "fix/T-930", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS", 9090], ["lint", "FAILURE", 9930]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-930 Bug A; q set T-930 branch=fix/T-930 state=done result.pr=1930
runs930(){ printf '{"status":"completed","conclusion":"%s"}' "$1"; }
jq -n --arg s "$SHA930" --arg mb "$MB930" --arg tip "$TIP930" --arg red "$(runs930 failure)" --arg green "$(runs930 success)" '{
  ("repos/acme/widgets/compare/main..." + $s): { base_commit: { sha: $tip }, merge_base_commit: { sha: $mb } },
  ("repos/acme/widgets/compare/" + $mb + "...main?per_page=100"): ($tip + "\t" + $mb),
  ("repos/acme/widgets/commits/" + $mb + "/check-runs?check_name=lint&filter=latest&per_page=100"): $red,
  ("repos/acme/widgets/commits/" + $tip + "/check-runs?check_name=lint&filter=latest&per_page=100"): $green }' > "$T/api-out.json"
sed -e 's/| `ci-rerun` | Rerun CI | `yes` | `no` |/| `ci-rerun` | Rerun CI | `yes` | `yes` |/' "$T/config.md" > "$T/config-930.md"
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-930.md" > "$T/config-930-up.md"
loop930(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-930 2>&1); rc=$?; }
: > "$T/gh.log"; loop930 "$T/config-930-up.md"
check "#1330 a ready PR red on a check red where its base was, green there since, has its branch updated and is not rerun" \
  'grep -q "^pr update-branch 1930 --repo acme/widgets" "$T/gh.log" && ! grep -q "run rerun 9930" "$T/gh.log" && [ "$(qf T-930 .base_refresh | jq -c "[.head, .ok, .checks]")" = "[\"$SHA930\",true,[\"lint\"]]" ]'
check "#1330 and the log says why" 'echo "$out" | grep -qF "#1930 red at f93000000 on lint, red on main too and green there since -> gh pr update-branch (a run on the green base follows), no rerun"'
: > "$T/gh.log"; loop930 "$T/config-930-up.md"
check "#1330 at the same head a loop later it waits for the new head: no second update and no rerun" \
  '! grep -q "pr update-branch 1930" "$T/gh.log" && ! grep -q "run rerun 9930" "$T/gh.log" && echo "$out" | grep -qF "it waits for the run at its new head, with no re-run and no fix try"'
q set T-930 base_refresh=null; : > "$T/gh.log"; loop930 "$T/config-930.md"
check "#1330 with §3 pr-update-branch not yes it is rerun as before" '! grep -q "pr update-branch 1930" "$T/gh.log" && grep -q "run rerun 9930 --repo acme/widgets --failed" "$T/gh.log"'

# A ready PR that branched while main was green, never classed base red, red on a check main
# went red on after it branched and has since repaired at a commit its head lacks: its branch is updated
# from main, not its failed job rerun on the old base, where it can only fail again.
SHA931=f931000000000000000000000000000000000000; MB931=f93c000000000000000000000000000000000000
BROKE931=f93d000000000000000000000000000000000000; FIX931=f93e000000000000000000000000000000000000
jq --arg s "$SHA931" '. + { "1931": { head: "fix/T-931", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS", 9090], ["verify", "FAILURE", 9931]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-931 Bug A; q set T-931 branch=fix/T-931 state=done result.pr=1931
jq -n --arg s "$SHA931" --arg mb "$MB931" --arg broke "$BROKE931" --arg fix "$FIX931" --arg red "$(runs930 failure)" --arg green "$(runs930 success)" '{
  ("repos/acme/widgets/compare/main..." + $s): { base_commit: { sha: $fix }, merge_base_commit: { sha: $mb } },
  ("repos/acme/widgets/compare/" + $mb + "...main?per_page=100"): ($fix + "\t" + $broke + "\n" + $broke + "\t" + $mb),
  ("repos/acme/widgets/commits/" + $mb + "/check-runs?check_name=verify&filter=latest&per_page=100"): $green,
  ("repos/acme/widgets/commits/" + $broke + "/check-runs?check_name=verify&filter=latest&per_page=100"): $red,
  ("repos/acme/widgets/commits/" + $fix + "/check-runs?check_name=verify&filter=latest&per_page=100"): $green }' > "$T/api-out.json"
loop931(){ out=$(DESK_CONFIG="$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-931 2>&1); rc=$?; }
: > "$T/gh.log"; loop931 "$T/config-930-up.md"
check "DS-1215 AC2/AC3 a PR never classed base red, red on a check main repaired since it branched, is updated, not rerun" \
  'grep -q "^pr update-branch 1931 --repo acme/widgets" "$T/gh.log" && ! grep -q "run rerun 9931" "$T/gh.log" && [ "$(qf T-931 .base_refresh | jq -c "[.head, .ok, .checks]")" = "[\"$SHA931\",true,[\"verify\"]]" ] && [ "$(qf T-931 .base_red)" = null ]'
jq --arg broke "$BROKE931" --arg green "$(runs930 success)" '.["repos/acme/widgets/commits/" + $broke + "/check-runs?check_name=verify&filter=latest&per_page=100"] = $green' "$T/api-out.json" > "$T/api.tmp" && mv "$T/api.tmp" "$T/api-out.json"
q set T-931 base_refresh=null; : > "$T/gh.log"; loop931 "$T/config-930-up.md"
check "DS-1215 a check main never failed since the PR branched is the PR's own: rerun as before, no update" '! grep -q "pr update-branch 1931" "$T/gh.log" && grep -q "run rerun 9931 --repo acme/widgets --failed" "$T/gh.log"'
rm -f "$T/api-out.json"

# ---- DS-1503 AC2: where §4 Format names a command, a ticket's BEHIND PR goes to a worker's sync try ----
# No gh pr update-branch: the ticket's base_sync asks the pass, once per head, and each ask counts toward
# the day's cap as an update does, so a PR at the cap gives its turn to the next in order.
SHA940=f940000000000000000000000000000000000000; SHA941=f941000000000000000000000000000000000000
jq --arg a "$SHA940" --arg b "$SHA941" '. + {
  "1940": { head: "fix/T-940", base: "main", sha: $a, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] },
  "1941": { head: "fix/T-941", base: "main", sha: $b, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-format
for k in T-940 T-941; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
cp "$T/config-up.md" "$T/config-format.md"; echo '| Format | `node fmt.mjs --fix` |' >> "$T/config-format.md"
fmloop(){ out=$(DESK_CONFIG="$T/config-format.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-940 T-941" 2>&1); rc=$?; }
: > "$T/gh.log"; fmloop
check "DS-1503 AC2: with §4 Format set, a ticket's BEHIND PR is not updated on GitHub: its base_sync asks the pass for a sync try" \
  '[ "$(ups 1940)" = 0 ] && [ "$(qf T-940 .base_sync | jq -c "[.head, .why]")" = "[\"$SHA940\",\"BEHIND\"]" ] && echo "$out" | grep -qF "#1940 BEHIND -> sync try asked of the pass at f94000000: a base merge has fixes to run"'
check "DS-1555 AC1: the ask says its PR is next in order" '[ "$(qf T-940 .base_sync.next)" = true ]'
check "DS-1503: the ask counts toward the day's cap, and the PR keeps its turn while it waits" \
  '[ "$(cut -d" " -f2 "$SD/update-count-1940")" = 1 ] && [ "$(qf T-941 .base_sync)" = null ] && echo "$out" | grep -qF "#1941 BEHIND at f94100000, but not next in order (#1940 is first) — not updated this loop"'
check "DS-1503: the ask is an update in flight at its head, as gh's is (try_pr keeps the turn on a re-check too), and is recorded as its re-check" \
  '[ -f "$SD/updated-1940-$SHA940" ] && [ "$(qf T-940 .recheck.head)" = "$SHA940" ]'
fmloop
check "DS-1503: a loop later at the same head no second ask is made, and the log says it waits" \
  '[ "$(cut -d" " -f2 "$SD/update-count-1940")" = 1 ] && echo "$out" | grep -qF "#1940 BEHIND; update already requested at f94000000 — waiting for it"'
q set T-940 base_sync.next=null; fmloop
check "DS-1555 AC1: an ask recorded before its PR was next in order is marked so at the same head" '[ "$(qf T-940 .base_sync.next)" = true ] && [ "$(qf T-940 .base_sync.head)" = "$SHA940" ]'
echo "$(date -u +%Y-%m-%d) 3" > "$SD/update-count-1940"; date -u +%Y-%m-%d > "$SD/update-lift-1940"; setsha 1940 f940b; fmloop
check "DS-1503: at the day's cap (its one lift spent) no sync try is asked at a new head, and the log names the cap, counting sync tries and gh updates" \
  '[ "$(qf T-940 .base_sync.head)" = "$SHA940" ] && echo "$out" | grep -qF "#1940 BEHIND at f940b0000, but not next in order (a sync try or gh pr update-branch was already asked for it 3 times today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used) — not updated this loop"'
check "DS-1503: and the next PR in order takes the turn it gave up" '[ "$(qf T-941 .base_sync.head)" = "$SHA941" ] && [ "$(ups 1941)" = 0 ]'
check "DS-1555 AC1: the ask of the PR that lost the turn is no longer next, and the one that took it is" \
  '[ "$(qf T-940 .base_sync.next)" = false ] && [ "$(qf T-941 .base_sync.next)" = true ]'
# A sync try that did not move its head (formatSyncFix: the ticket stuck there) brings no new head, so its
# ask, an update in flight, would otherwise hold the turn for good: the PR gives it to the next in order.
SHA940B=f940b00000000000000000000000000000000000
rm -f "$SD/update-count-1940"; touch "$SD/format-sync-1940-$SHA940B" "$SD/updated-1940-$SHA940B"
q set T-940 "stuck={\"why\":\"still behind main after a try at f940b0000 that did not move it\",\"pr\":1940,\"head\":\"$SHA940B\"}"; fmloop
check "DS-1503: a PR whose sync try is stuck at its head gives up its turn, and the next PR in order takes it" \
  'echo "$out" | grep -qF "#1940 BEHIND at f940b0000, but not next in order (the sync try asked at its head will not move it" && echo "$out" | grep -qF "#1941 BEHIND; update already requested at f94100000"'
# A base's light loop reads the standing batch's queue, whose PRs merge into another base.
SHA943=f943000000000000000000000000000000000000
jq --arg a "$SHA943" '. + { "1943": { head: "fix/stray-943", base: "feat/z", sha: $a, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
mkdir -p "$T/state/merge-driver.lock.d"; echo $$ > "$T/state/merge-driver.lock.d/pid"
: > "$T/gh.log"; out=$(DESK_CONFIG="$T/config-format.md" MERGE_DRIVER_SWEEP=$$ MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --base feat/z 2>&1)
rm -rf "$T/state/merge-driver.lock.d"
check "DS-1555: a PR that takes the turn in another base's light loop leaves the batch's own sync try next" \
  '[ "$(ups 1943)" = 1 ] && echo "$out" | grep -qF "#1943 BEHIND -> gh pr update-branch" && [ "$(qf T-941 .base_sync.next)" = true ]'
# A BEHIND PR no required check reported on takes the turn unreviewed and gives it back, and T-940
# is still stuck, so no PR ends the loop with the turn.
jq '."1941".checks = [["lint", "SUCCESS", 9950]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; fmloop
check "DS-1555: the ask of a PR that gave the turn back is not next, though no other PR took it" \
  'echo "$out" | grep -qF "#1941 BEHIND; update already requested at f94100000" && [ "$(qf T-941 .base_sync.head)" = "$SHA941" ] && [ "$(qf T-941 .base_sync.next)" = false ]'

# DS-1503 AC2, fix try 5: §4 Format unset, but §4 Codegen set and a check mapped to codegen under §4
# "Checks a format or codegen run fixes": the base merge has a fix to run, so the sync try route too.
# With Codegen set and no check mapped to it, nothing to run: gh pr update-branch as before.
SHA942=f942000000000000000000000000000000000000
jq --arg a "$SHA942" '. + { "1942": { head: "fix/T-942", base: "main", sha: $a, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-codegen; q add T-942 Bug A; q set T-942 branch=fix/T-942 state=done result.pr=1942
cp "$T/config-up.md" "$T/config-codegen.md"; echo '| Codegen | `node gen.mjs` |' >> "$T/config-codegen.md"
cp "$T/config-codegen.md" "$T/config-codegen-mapped.md"; echo '| Checks a format or codegen run fixes | `Static checks: codegen` |' >> "$T/config-codegen-mapped.md"
cgloop(){ out=$(DESK_CONFIG="$T/$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-942" 2>&1); rc=$?; }
: > "$T/gh.log"; cgloop config-codegen-mapped.md
check "DS-1503 AC2: §4 Format unset, §4 Codegen set and a check mapped to codegen: the BEHIND PR goes to a sync try, not update-branch" \
  '[ "$(ups 1942)" = 0 ] && [ "$(qf T-942 .base_sync.head)" = "$SHA942" ] && echo "$out" | grep -qF "#1942 BEHIND -> sync try asked of the pass at f94200000: a base merge has fixes to run"'
q set T-942 base_sync=null; rm -f "$SD/update-count-1942" "$SD"/format-sync-1942-* "$SD/updated-1942-$SHA942"; : > "$T/gh.log"; cgloop config-codegen.md
check "DS-1503: §4 Codegen set but no check mapped to codegen: nothing for a merge to run, so gh pr update-branch as before" \
  '[ "$(ups 1942)" = 1 ] && [ "$(qf T-942 .base_sync)" = null ]'
# Fix try 6: the driver asks mergeFixRows itself, so an item parseFixChecks rejects (`Check:codegen`, no
# space after the colon) maps nothing for the driver either, and it updates as the pass expects.
cp "$T/config-codegen.md" "$T/config-codegen-nospace.md"; echo '| Checks a format or codegen run fixes | `Check:codegen` |' >> "$T/config-codegen-nospace.md"
q set T-942 base_sync=null; rm -f "$SD/update-count-1942" "$SD"/format-sync-1942-* "$SD/updated-1942-$SHA942"; : > "$T/gh.log"; cgloop config-codegen-nospace.md
check "DS-1503: a fix-checks item mergeFixRows rejects (Check:codegen) is no codegen mapping for the driver either: gh pr update-branch, no base_sync" \
  '[ "$(ups 1942)" = 1 ] && [ "$(qf T-942 .base_sync)" = null ]'

# ---- DS-1593: an `updated-` marker no update will follow is dropped, and the branch updated again ----
SHA944=f944000000000000000000000000000000000000
jq --arg a "$SHA944" '. + { "1944": { head: "fix/T-944", base: "main", sha: $a, state: "open", draft: false, mergeState: "BEHIND", checks: [["test", "SUCCESS", 9090]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-stale; q add T-944 Bug A; q set T-944 branch=fix/T-944 state=done result.pr=1944
stloop(){ out=$(DESK_CONFIG="$T/$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-944 2>&1); rc=$?; }
marks944(){ rm -f "$SD/update-count-1944"; touch "$SD/format-sync-1944-$SHA944" "$SD/updated-1944-$SHA944"; [ -z "${1:-}" ] || touch -t 202001010000 "$SD/updated-1944-$SHA944"; : > "$T/gh.log"; }
: > "$T/gh.log"; stloop config-format.md
check "DS-1593: a done ticket's BEHIND PR under §4 Format gets a format-route ask, an update in flight" \
  '[ "$(ups 1944)" = 0 ] && [ -f "$SD/format-sync-1944-$SHA944" ] && [ -f "$SD/updated-1944-$SHA944" ]'
: > "$T/gh.log"; stloop config-up.md
check "DS-1593 AC1/AC3: with §4 Format then none, the next loop drops the marker and updates the branch" \
  '[ "$(ups 1944)" = 1 ] && [ ! -f "$SD/format-sync-1944-$SHA944" ] && echo "$out" | grep -qF "#1944 BEHIND; the update requested at f94400000 is stale (§4 Format is now none) — dropped, and updating again" && echo "$out" | grep -qF "#1944 BEHIND -> gh pr update-branch"'
marks944; stloop config-format.md
check "DS-1593 AC1: under §4 Format, a fresh ask its ticket still holds is waited for" \
  '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qF "#1944 BEHIND; update already requested at f94400000 — waiting for it"'
marks944; q set T-944 base_sync=null; stloop config-format.md
check "DS-1593 AC1: under §4 Format, an ask its ticket no longer holds, with no sync try, is dropped and the branch updated through gh" \
  '[ "$(ups 1944)" = 1 ] && [ "$(qf T-944 .base_sync)" = null ] && echo "$out" | grep -qF "is stale (no sync try at its head is queued or running (its ticket'\''s ask is gone))"'
marks944 old; q set T-944 "base_sync={\"head\":\"$SHA944\",\"why\":\"BEHIND\"}"; stloop config-format.md
check "DS-1593 AC2: an ask older than the bound with no sync try queued or running is dropped and the branch updated" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "is stale (no sync try at its head is queued or running, 45 minutes after the ask)"'
marks944 old; q set T-944 state=running "fix={\"kind\":\"sync\",\"format\":true,\"pr\":1944,\"head\":\"$SHA944\"}"; stloop config-format.md
check "DS-1593 AC2: an old ask whose sync try is running is logged stale and asked again, its ask kept and no gh update" \
  '[ "$(ups 1944)" = 0 ] && [ -f "$SD/format-sync-1944-$SHA944" ] && [ -f "$SD/updated-1944-$SHA944" ] && [ -z "$(find "$SD/updated-1944-$SHA944" -mmin +45)" ] && echo "$out" | grep -qF "is stale (its sync try has not moved the head 45 minutes after the ask)" && echo "$out" | grep -qF "#1944 BEHIND; its sync try was already asked of the pass at f94400000 — waiting for it"'
# DS-1685: a sync try its ticket queued (triaged) and the pass has not started is held for, and said so: asking
# again changes nothing, and a wait is no hold to pass/merge-stall.mjs.
marks944 old; q set T-944 state=triaged "base_sync={\"head\":\"$SHA944\",\"at\":\"2020-01-01T00:00:00Z\",\"why\":\"BEHIND\"}"; stloop config-format.md
check "DS-1685: a sync try queued and not started holds the PR: logged HELD, its old ask neither dropped nor made again" \
  '[ "$(ups 1944)" = 0 ] && [ -f "$SD/format-sync-1944-$SHA944" ] && [ -n "$(find "$SD/updated-1944-$SHA944" -mmin +45)" ] && ! echo "$out" | grep -qF "is stale" && echo "$out" | grep -qF "#1944 BEHIND; its sync try asked at f94400000 is queued on T-944 and has not started in " && echo "$out" | grep -qE "has not started in [0-9]+ minutes — HELD for the pass to start it$"'
marks944 old; q set T-944 open_questions=1; stloop config-format.md
check "DS-1685: the hold names what of the ticket keeps the try from starting" \
  '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qE "has not started in [0-9]+ minutes, and it waits on 1 open question\(s\) for the person — HELD for the pass to start it"'
marks944; q set T-944 open_questions=0 "base_sync={\"head\":\"$SHA944\",\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"why\":\"BEHIND\"}"; stloop config-format.md
check "DS-1685: one asked this minute is held from the first loop, before pass/merge-stall.mjs stops excusing the wait" \
  '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qE "#1944 BEHIND; its sync try asked at f94400000 is queued on T-944 and has not started in [01] minutes — HELD for the pass to start it$"'
marks944; q set T-944 state=running; stloop config-format.md
check "DS-1685: one already running is still waited for" \
  '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qF "#1944 BEHIND; update already requested at f94400000 — waiting for it"'
q set T-944 state=done fix=null base_sync=null; rm -f "$SD"/format-sync-1944-* "$SD/update-count-1944"; touch -t 202001010000 "$SD/updated-1944-$SHA944"; : > "$T/gh.log"; stloop config-up.md
check "DS-1593 AC2: a gh update older than the bound whose head has not moved is logged stale, dropped and asked again" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "#1944 BEHIND; the update requested at f94400000 is stale (no new head 45 minutes after it) — dropped, and updating again" && [ -f "$SD/update-reask-1944-$SHA944" ]'
# pass/merge-stall.mjs's stalls for #1944, ready an hour at head $1, on what the driver last said of it ($out).
stalls944(){ printf '%s\n' "$out" | node --input-type=module -e '
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const { mergeStalls } = await import(pathToFileURL(process.argv[1]).href);
const head = process.argv[2], now = Date.now();
const lines = readFileSync(0, "utf8").split("\n").map((l) => l.replace(/^\S+Z /, "")).filter((l) => l.startsWith("#1944 "));
const t = { key: "T-944", state: "done", result: { pr: 1944 }, pr_status: { pr: 1944, state: "OPEN", isDraft: false, mergeState: "CLEAN", head } };
console.log(mergeStalls({ tickets: [t], said: { 1944: { at: now, lines } }, seen: { 1944: { head, since: now - 3600000 } }, now, green: () => true }).stalls.length);' "$B/pass/merge-stall.mjs" "$1"; }
check "DS-1903: the loop that asks for the update holds the PR for it, and the stall check reads the hold" \
  'echo "$out" | grep -qF "#1944 BEHIND -> gh pr update-branch (new head and fresh checks follow) — HELD for them" && [ "$(stalls944 "$SHA944")" = 0 ]'
touch "$SD/updated-1944-$SHA944"; : > "$T/gh.log"; stloop config-up.md
check "DS-1903: a re-asked update inside the bound is HELD, naming its head and what follows, and is no stall" \
  '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qE "#1944 BEHIND; update already requested at f94400000 \([0-9:]{5}Z\) — HELD for it to land; with no new head 45 minutes after the request, a person updates its branch$" && [ "$(stalls944 "$SHA944")" = 0 ]'
touch -t 202001010000 "$SD/updated-1944-$SHA944"; : > "$T/gh.log"; stloop config-up.md
check "DS-1823 AC2/AC3: a re-asked gh update with no new head either is held naming the cause, not asked a third time" \
  '[ "$(ups 1944)" = 0 ] && [ ! -f "$SD/updated-1944-$SHA944" ] && [ -f "$SD/update-held-1944-$SHA944" ] && echo "$out" | grep -qF "#1944 BEHIND; the update asked again at f94400000 is stale too (no new head 45 minutes after it) — not asked a third time" && echo "$out" | grep -qF "#1944 BEHIND; gh pr update-branch was asked twice at f94400000 and GitHub gave no new head either time — HELD: the update never landed, so a person updates its branch"'
: > "$T/gh.log"; stloop config-up.md
check "DS-1823: the next loop logs the hold again and asks nothing" '[ "$(ups 1944)" = 0 ] && echo "$out" | grep -qF "#1944 BEHIND; gh pr update-branch was asked twice at f94400000 and GitHub gave no new head either time — HELD"'
SHA944N=f944e00000000000000000000000000000000000
jq --arg a "$SHA944N" '.["1944"].sha = $a' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rm -f "$SD/update-count-1944"; : > "$T/gh.log"; stloop config-up.md
check "DS-1823: a new head is not held: its branch is updated as usual" '[ "$(ups 1944)" = 1 ] && [ -f "$SD/updated-1944-$SHA944N" ] && ! echo "$out" | grep -qF "HELD: the update never landed"'
SHA944R=f944f00000000000000000000000000000000000
jq --arg a "$SHA944R" '.["1944"].sha = $a | .["1944"].update_refused = "GraphQL: merge conflict between base and head (updatePullRequestBranch)"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rm -f "$SD/update-count-1944"; : > "$T/gh.log"; stloop config-up.md
check "DS-1823 AC2: a refused update is logged with gh's cause and backed off" \
  '[ "$(ups 1944)" = 1 ] && [ ! -f "$SD/updated-1944-$SHA944R" ] && [ -f "$SD/backoff-1944" ] && echo "$out" | grep -qF "#1944 BEHIND and update-branch refused: GraphQL: merge conflict between base and head (updatePullRequestBranch) — backed off, and asked again after it" && [ "$(stalls944 "$SHA944R")" = 0 ]'
# DS-1903 AC4: refused again at the same head, until the day's cap and its one lift are used.
for _ in 2 3; do rm -f "$SD/backoff-1944"; stloop config-up.md; done
check "DS-1903 AC4: a refusal with a request still left today is not held yet" \
  '[ "$(ups 1944)" = 3 ] && echo "$out" | grep -qF "backed off, and asked again after it" && ! echo "$out" | grep -qF "HELD: gh pr update-branch"'
refused944="#1944 BEHIND; GitHub refused the update of its branch at ${SHA944R:0:9}: GraphQL: merge conflict between base and head (updatePullRequestBranch) — HELD: gh pr update-branch already ran 4 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used, so a person clears what GitHub refused or updates the branch, else it is asked again after 00:00 UTC"
rm -f "$SD/backoff-1944"; stloop config-up.md
check "DS-1903 AC4: the refusal that uses the last request is HELD, naming the head, the refusal and what is next" \
  '[ "$(ups 1944)" = 4 ] && echo "$out" | grep -qF "$refused944" && [ "$(stalls944 "$SHA944R")" = 0 ]'
rm -f "$SD/backoff-1944"; stloop config-up.md
check "DS-1903 AC4: the next loop asks nothing and logs the same hold, not that the PR is out of turn" \
  '[ "$(ups 1944)" = 4 ] && echo "$out" | grep -qF "$refused944" && ! echo "$out" | grep -qF "not next in order" && [ "$(stalls944 "$SHA944R")" = 0 ]'
echo "2000-01-01 4" > "$SD/update-count-1944"; stloop config-up.md
check "DS-1903 AC4: a new UTC day asks again" '[ "$(ups 1944)" = 5 ]'

head944(){ jq --arg a "$1" --arg m "$2" '.["1944"].sha = $a | .["1944"].mergeState = $m | del(.["1944"].update_refused)' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
# AC4: the request that reaches the cap (its lift used above) is accepted and never lands.
SHA944K=f944a00000000000000000000000000000000000
head944 "$SHA944K" BEHIND; rm -f "$SD/backoff-1944"; echo "$(date -u +%Y-%m-%d) 2" > "$SD/update-count-1944"; date -u +%Y-%m-%d > "$SD/update-lift-1944"; : > "$T/gh.log"; stloop config-up.md
touch -t 202001010000 "$SD/updated-1944-$SHA944K"; stloop config-up.md
lost944="#1944 BEHIND; the update of its branch asked for at ${SHA944K:0:9} never landed (no new head 45 minutes after it) — HELD: gh pr update-branch already ran 3 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used, so a person updates the branch, else it is asked again after 00:00 UTC"
check "DS-1903 AC4: an update lost with the cap used is HELD, naming the head, the lost update and what is next" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "$lost944" && [ "$(stalls944 "$SHA944K")" = 0 ]'
stloop config-up.md
check "DS-1903 AC4: the next loop asks nothing and logs the same hold" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "$lost944" && ! echo "$out" | grep -qF "not next in order" && [ "$(stalls944 "$SHA944K")" = 0 ]'
echo "2000-01-01 3" > "$SD/update-count-1944"; stloop config-up.md
check "DS-1903 AC4: a new UTC day asks for the lost update once more" '[ "$(ups 1944)" = 2 ] && [ -f "$SD/updated-1944-$SHA944K" ]'

# ---- DS-1903 AC4: the same two holds where §4 Format is set, once a lost sync try sent the update to gh ----
# lostsync944 <head>: one request below the day's cap, its lift used, and the sync try asked at the head gone.
lostsync944(){
  head944 "$1" BEHIND; q set T-944 state=done fix=null base_sync=null; rm -f "$SD/backoff-1944"
  echo "$(date -u +%Y-%m-%d) 2" > "$SD/update-count-1944"; date -u +%Y-%m-%d > "$SD/update-lift-1944"
  touch "$SD/format-sync-1944-$1" "$SD/updated-1944-$1"; : > "$T/gh.log"
}
capf944="HELD: a sync try or gh pr update-branch was already asked for it 3 times today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used, so a person"
SHA944F=f944b10000000000000000000000000000000000; SHA944G=f944b20000000000000000000000000000000000
lostsync944 "$SHA944F"
jq '.["1944"].update_refused = "GraphQL: the branch is locked"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; stloop config-format.md
refusedf944="#1944 BEHIND; GitHub refused the update of its branch at ${SHA944F:0:9}: GraphQL: the branch is locked — $capf944 clears what GitHub refused or updates the branch, else it is asked again after 00:00 UTC"
check "DS-1903 AC4: under §4 Format, the gh update refused on the last request is HELD with the refusal and what is next" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "$refusedf944" && ! echo "$out" | grep -qF "asked again after it" && [ "$(stalls944 "$SHA944F")" = 0 ]'
rm -f "$SD/backoff-1944"; stloop config-format.md
check "DS-1903 AC4: under §4 Format, the next loop asks nothing and logs the same hold" \
  '[ "$(ups 1944)" = 1 ] && [ ! -f "$SD/format-sync-1944-$SHA944F" ] && echo "$out" | grep -qF "$refusedf944" && ! echo "$out" | grep -qF "not next in order" && [ "$(stalls944 "$SHA944F")" = 0 ]'
echo "2000-01-01 3" > "$SD/update-count-1944"; rm -f "$SD/backoff-1944"; stloop config-format.md
check "DS-1903 AC4: under §4 Format, a new UTC day asks again, through a sync try" \
  '[ "$(ups 1944)" = 1 ] && [ -f "$SD/format-sync-1944-$SHA944F" ] && echo "$out" | grep -qF "#1944 BEHIND -> sync try asked of the pass at f944b1000"'
echo "$(date -u +%Y-%m-%d) 3" > "$SD/update-count-1944"; stloop config-format.md
check "DS-1903: a sync try asked since the refusal keeps its own wait, not the hold for GitHub's refusal" \
  '[ -f "$SD/format-sync-1944-$SHA944F" ] && ! echo "$out" | grep -qF "GitHub refused the update"'
lostsync944 "$SHA944G"; stloop config-format.md
check "DS-1903: under §4 Format, the gh update made on the last request is HELD for it to land" \
  '[ "$(ups 1944)" = 1 ] && [ -f "$SD/updated-1944-$SHA944G" ] && echo "$out" | grep -qF "#1944 BEHIND -> gh pr update-branch (new head and fresh checks follow) — HELD for them"'
touch -t 202001010000 "$SD/updated-1944-$SHA944G"; stloop config-format.md
lostf944="#1944 BEHIND; the update of its branch asked for at ${SHA944G:0:9} never landed (no new head 45 minutes after it) — $capf944 updates the branch, else it is asked again after 00:00 UTC"
check "DS-1903 AC4: under §4 Format, one that never landed with the cap used is HELD, naming the lost update and what is next" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qF "$lostf944" && ! echo "$out" | grep -qF "until tomorrow" && [ "$(stalls944 "$SHA944G")" = 0 ]'
stloop config-format.md
check "DS-1903 AC4: under §4 Format, the next loop asks nothing and logs that hold again" \
  '[ "$(ups 1944)" = 1 ] && [ ! -f "$SD/format-sync-1944-$SHA944G" ] && echo "$out" | grep -qF "$lostf944" && ! echo "$out" | grep -qF "not next in order" && [ "$(stalls944 "$SHA944G")" = 0 ]'

# ---- DS-1903: an update that lands in time (last: it merges #1944) -----------------------------------
SHA944L=f944a10000000000000000000000000000000000; SHA944M=f944a20000000000000000000000000000000000
head944 "$SHA944L" BEHIND; rm -f "$SD/update-count-1944" "$SD/backoff-1944"; : > "$T/gh.log"; stloop config-up.md; stloop config-up.md
check "DS-1903: a first request is made once, then HELD, saying it is asked once more past the bound" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -qE "#1944 BEHIND; update already requested at f944a1000 \([0-9:]{5}Z\) — HELD for it to land; with no new head 45 minutes after the request, it is asked once more$" && [ "$(stalls944 "$SHA944L")" = 0 ]'
head944 "$SHA944M" CLEAN; stloop config-up.md; stloop config-up.md
check "DS-1903: once the update lands, its new head is not held for it, and merges" \
  '[ "$(ups 1944)" = 1 ] && echo "$out" | grep -q "#1944 MERGED" && ! echo "$out" | grep -qF "update already requested"'

finish reruns
