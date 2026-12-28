#!/usr/bin/env bash
# suite: merge driver: desk PRs no ticket owns (offline, fake gh)
# layer: L3
# budget: 300 DS-2018 (242 CPU s on a slow CI runner, 2026-12-27, with its housekeeping loops, plus two more loops and 20%)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: a PR the
# pass recorded on the queue's ticketless_prs, with desk's fence or without it (DS-1460), merges when it is green and
# clean-reviewed at its head, outside §4 Merge holds; red or with open
# review findings, or with no review command to read one, it is not merged; and into main where §4 Main deploys production is yes, or unset, it
# is held with one needs-you item.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

write_rv_config
prod_config(){ cp "$T/config-rv.md" "$T/config-prod-$1.md"; echo "| Main deploys production | \`$1\` |" >> "$T/config-prod-$1.md"; }
prod_config no; prod_config yes
SHA301=e301111111111111111111111111111111111111; SHA302=e302222222222222222222222222222222222222
# tl_prs <name> "<n>|<sha>|<fence yes|no>|<draft>|<check conclusion>[|<feedback>]"...: a batch with one ticket of
# its own (T-1, whose PR is merged) and these open PRs, each recorded as ticketless by the pass.
tl_prs(){
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-* "$SD"/prod-gate-* "$T/state/asks.json"; echo '{}' > "$T/prs.json"
  q init "tl-$1"; shift
  q add T-1 Story A; q set T-1 branch=feat/T-1 state=done result.pr=1
  local row n sha fence draft concl fb rec="[]"
  for row in "$@"; do
    IFS='|' read -r n sha fence draft concl fb <<EOF_ROW
$row
EOF_ROW
    jq --arg n "$n" --arg sha "$sha" --argjson d "$draft" --arg c "$concl" --arg fb "$fb" --arg pl "$T/vp-$n.json" \
      '.[$n] = { head: "fix/stray-\($n)", base: "main", sha: $sha, state: "open", draft: $d, title: "fix: stray \($n)", feedback: $fb, payload: (if $fb == "" then $pl else null end), checks: [["test", $c]] }' \
      "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
    rec=$(jq -c --argjson n "$n" --arg f "$fence" '. + [{ pr: $n, title: "fix: stray \($n)", branch: "fix/stray-\($n)", since: "2026-11-29T10:00:00Z" } + (if $f == "no" then { fence: false } else {} end)]' <<<"$rec")
  done
  node "$B/queue.mjs" set-batch "ticketless_prs=$rec" >/dev/null 2>&1
  RV_TICKETS="T-1"
}
asks(){ jq -r '[.asks[] | select(.text | contains("PR #'"$1"'"))] | length' "$T/state/asks.json" 2>/dev/null || echo 0; }

vp 301 "$SHA301" "$CLEAN"; vp 302 "$SHA302" "$CLEAN"
tl_prs ac1 "301|$SHA301|yes|false|SUCCESS" "302|$SHA302|no|false|SUCCESS"
RV_CONFIG="$T/config-prod-no.md"; rvloop; rvloop
check "DS-1121 AC1: a fenced desk PR no ticket owns, green and clean-reviewed, merges pinned to its head" 'grep -qx "301 main $SHA301" "$T/merges.log"'
check "DS-1121 AC1: its merge is logged as a PR no ticket owns, and no ticket is recorded" 'echo "$out" | grep -q "#301 MERGED (a desk PR no ticket owns)"'
# One merge a loop: the fence-less one is the next loop's.
rvloop
check "DS-1460 AC2: one without the desk fence, green and clean-reviewed, is adopted and merges pinned to its head too" 'grep -qx "302 main $SHA302" "$T/merges.log" && echo "$out" | grep -q "#302 MERGED (a desk PR no ticket owns)"'

tl_prs draft "301|$SHA301|yes|true|SUCCESS"
rvloop; rvloop
check "DS-1121: a fenced one still in draft is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 draft (still reviewing), a desk PR no ticket owns"'

tl_prs red "301|$SHA301|yes|false|FAILURE"
rvloop; rvloop
check "DS-1121 AC4: a red check keeps it from merging" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 red at e30111111"'

vp 301 "$SHA301" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
tl_prs findings "301|$SHA301|yes|false|SUCCESS"
rvloop; rvloop
check "DS-1121 AC4: open review findings at its head keep it from merging" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 green at e30111111, HELD with no clean review at its head: .* no ticket owns it, so it waits for a clean review a person runs"'
vp 301 "$SHA301" "$CLEAN"
vp 302 "$SHA302" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
tl_prs bare_findings "302|$SHA302|no|false|SUCCESS"
rvloop; rvloop
check "DS-1460 AC2: an adopted one with no fence is held the same way while its review at its head is not clean" '[ -z "$(merged)" ] && echo "$out" | grep -q "#302 green at e30222222, HELD with no clean review at its head"'
tl_prs bare_red "302|$SHA302|no|false|FAILURE"
rvloop; rvloop
check "DS-1460 AC2: nor while a required check is red" '[ -z "$(merged)" ] && echo "$out" | grep -q "#302 red at e30222222"'
vp 302 "$SHA302" "$CLEAN"

tl_prs threads "301|$SHA301|yes|false|SUCCESS|NONE 1"
RV_CONFIG="$T/config-prod-no.md"; rvloop; rvloop
check "DS-1121 AC4: an unresolved review thread keeps it from merging, with nothing noted on a ticket" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 has outstanding review feedback" && [ "$(qf T-1 .merge_blocked)" = null ]'

tl_prs flaky "301|$SHA301|yes|false|SUCCESS"
jq --arg s "$SHA301" '.["301"].checks += [["e2e", "FAILURE", 9301]] | .["301"].files = ["src/x.ts"]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
for f in reruns reruns-ok; do printf 'e2e\ne2e\n' > "$SD/$f-301-$SHA301"; done
# Reruns allowed, so without the ticketless guard the two spent reruns would let the waiver through.
sed 's/| `ci-rerun` | Rerun CI | `yes` | `no` |/| `ci-rerun` | Rerun CI | `yes` | `yes` |/' "$T/config-prod-no.md" > "$T/config-flaky.md"
grep -q '| `ci-rerun` | Rerun CI | `yes` | `yes` |' "$T/config-flaky.md" || echo "setup: ci-rerun was not turned on in config-flaky.md" >&2
echo '| Known flaky checks | `e2e: e2e/**` |' >> "$T/config-flaky.md"
RV_CONFIG="$T/config-flaky.md"; rvloop; rvloop
check "DS-1121 AC4: a check red only on a known flake, its reruns spent, is not waived for it" '[ -z "$(merged)" ] && ! echo "$out" | grep -q "#301.*WAIVED" && echo "$out" | grep -q "#301 red at e30111111"'
rm -f "$SD"/reruns-301-* "$SD"/reruns-ok-301-*

tl_prs batchgrant "301|$SHA301|yes|false|SUCCESS"
sed -e 's/^| `autopilot-merge` \(.*\)| `yes` |$/| `autopilot-merge` \1| `ask` |/' -e 's/^| `pr-merge-green` \(.*\)| `yes` |$/| `pr-merge-green` \1| `ask` |/' "$T/config-prod-no.md" > "$T/config-ask.md"
q set-batch approved.merge=true
RV_CONFIG="$T/config-ask.md"; rvloop; rvloop
check "DS-1121: merging allowed only by the batch's Stage 3 approval does not cover it" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 green at e30111111, HELD: no ticket owns it, and desk may merge it only by the batch'"'"'s Stage 3 approval"'

tl_prs noreview "301|$SHA301|yes|false|SUCCESS"
cp "$T/config.md" "$T/config-noreview.md"; echo '| Main deploys production | `no` |' >> "$T/config-noreview.md"
RV_CONFIG="$T/config-noreview.md"; rvloop; rvloop
check "DS-1121 AC1: with no §4 Local review command there is no review to read, so it is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 green at e30111111, HELD: no review can be read at its head"'

tl_prs prod "301|$SHA301|yes|false|SUCCESS"
RV_CONFIG="$T/config-prod-yes.md"; rvloop; rvloop
check "DS-1121 AC3: with main-deploys-prod yes it is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 green and clean-reviewed at e30111111, HELD: merging it into main deploys production (§4 Main deploys production is yes) — needs-you lists it for a person to merge"'
check "DS-1121 AC3: the driver raises no ask of its own beside the PR's needs-you item" '[ "$(asks 301)" = 0 ]'

tl_prs unset "301|$SHA301|yes|false|SUCCESS"
RV_CONFIG="$T/config-rv.md"; rvloop; rvloop
check "DS-1121 AC3: with the row unset it is held the same way" '[ -z "$(merged)" ] && echo "$out" | grep -q "HELD: merging it into main deploys production (§4 Main deploys production is unset)"'

# DS-1503: where §4 Format names a command, a ticket's BEHIND PR waits for a worker's sync try. A PR no
# ticket owns has no worker and no ticket to record the ask on, so the driver still updates it itself.
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-prod-no.md" > "$T/config-format.md"
echo '| Format | `node fmt.mjs --fix` |' >> "$T/config-format.md"
tl_prs behind_format "301|$SHA301|yes|false|SUCCESS" "302|$SHA302|no|false|SUCCESS"
jq '.["301"].mergeState = "BEHIND" | .["302"].mergeState = "BEHIND"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rm -f "$SD"/updated-30* "$SD"/update-count-30* "$SD"/format-sync-30*
RV_CONFIG="$T/config-format.md"; rvloop
check "DS-1503: with §4 Format set, a BEHIND PR no ticket owns is still updated with gh pr update-branch, and the log says so" \
  '[ "$(grep -c "^pr update-branch 301 --repo acme/widgets" "$T/gh.log")" = 1 ] && [ -e "$SD/updated-301-$SHA301" ] && echo "$out" | grep -qF "#301 BEHIND -> gh pr update-branch (new head and fresh checks follow)"'
check "DS-1503: no sync try is asked for it, and nothing is noted on a ticket" '! ls "$SD"/format-sync-301-* >/dev/null 2>&1 && [ "$(qf T-1 .base_sync)" = null ] && ! echo "$out" | grep -q "sync try"'
check "DS-1503: its update counts toward the day's cap, and it holds the turn only for this loop" \
  '[ "$(cut -d" " -f2 "$SD/update-count-301")" = 1 ] && echo "$out" | grep -qF "#302 BEHIND at e30222222, but not next in order (#301 is first) — not updated this loop"'
echo "$(date -u +%Y-%m-%d) 3" > "$SD/update-count-301"; date -u +%Y-%m-%d > "$SD/update-lift-301"; rm -f "$SD/updated-301-$SHA301"; : > "$T/gh.log"
rvloop
check "DS-1503: at the day's cap (its one lift spent) it gives its turn to the next PR, which is updated" \
  '! grep -q "^pr update-branch 301 " "$T/gh.log" && grep -q "^pr update-branch 302 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#301 BEHIND at e30111111, but not next in order (gh pr update-branch already ran 3 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, and its one update past the cap today was used) — not updated this loop"'
rm -f "$SD"/updated-30* "$SD"/update-count-30* "$SD"/update-lift-30*

# Desk's own housekeeping PRs, which the person approves at a head (housekeeping.mjs), under §3
# standing-merge `tap` and with no clean review at that head (vp-301 holds one with a P1).
awk '{ print } /^\| `pr-ready`/ { print "| `standing-merge` | Merge | `ask` | `tap` |" }' "$T/config-prod-no.md" > "$T/config-tap.md"
sed 's/| Main deploys production | `no` |/| Main deploys production | `yes` |/' "$T/config-tap.md" > "$T/config-tap-prod.md"
HK="$T/state/housekeeping.json"
hk_ok(){ jq -n --arg h "$1" '{ approved: { "301": { head: $h, target: "main", at: "2026-01-01T00:00:00Z" } } }' > "$HK"; }
is_draft(){ jq -r '.["301"].draft' "$T/prs.json"; }
vp 301 "$SHA301" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
RV_CONFIG="$T/config-tap.md"

tl_prs hk_none "301|$SHA301|no|true|SUCCESS"; rm -f "$HK"
rvloop; rvloop
check "DS-2018 one not approved stays a draft and is not merged" '[ -z "$(merged)" ] && [ "$(is_draft)" = true ]'

tl_prs hk "301|$SHA301|no|true|SUCCESS"; hk_ok "$SHA301"
rvloop
check "DS-2018 AC4 one approved is taken out of draft" '[ "$(is_draft)" = false ] && echo "$out" | grep -qF "#301 out of draft: desk'"'"'s own housekeeping, approved at e30111111 into main by the person"'
rvloop; rvloop
check "DS-2018 AC4 and merges once green, pinned to the head approved, with no clean review there" \
  '[ "$(cat "$T/merges.log")" = "301 main $SHA301" ] && echo "$out" | grep -q "#301 MERGED (a desk PR no ticket owns)"'

tl_prs hk_moved "301|$SHA301|no|false|SUCCESS"; hk_ok "$SHA302"
rvloop; rvloop
check "DS-2018 AC5 one whose head moved after the approval is not merged" \
  '[ -z "$(merged)" ] && echo "$out" | grep -qF "#301 desk'"'"'s own housekeeping at e30111111, HELD: #301'"'"'s head moved from e30222222, the head approved, to e30111111 — needs-you asks for it again"'
vp 301 "$SHA301" "$CLEAN"; RV_CONFIG="$T/config-prod-no.md"
tl_prs hk_moved_yes "301|$SHA301|no|false|SUCCESS"; rvloop; rvloop
check "DS-2018 AC5 nor under §3's own grant with a clean review at its new head" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 .*HELD: #301.s head moved"'
RV_CONFIG="$T/config-tap.md"
tl_prs hk_moved_draft "301|$SHA301|no|true|SUCCESS"; rvloop
check "DS-2018 AC5 and a draft whose head moved is not taken out of draft" '[ "$(is_draft)" = true ] && echo "$out" | grep -q "#301 draft, HELD: #301.s head moved"'

tl_prs hk_red "301|$SHA301|no|true|FAILURE"; hk_ok "$SHA301"
rvloop; rvloop
check "DS-2018 AC6 one approved with a required check red stays a draft, the check named, and is not merged" \
  '[ -z "$(merged)" ] && [ "$(is_draft)" = true ] && echo "$out" | grep -qF "HELD red on \"test\" failure"'
tl_prs hk_red_ready "301|$SHA301|no|false|FAILURE"; rvloop; rvloop
check "DS-2018 AC6 nor is one already out of draft" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 red at e30111111"'

tl_prs hk_prod "301|$SHA301|no|false|SUCCESS"
RV_CONFIG="$T/config-tap-prod.md"; rvloop; rvloop
check "DS-2018 the approval does not cover a merge that deploys production" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 .*HELD: merging it into main deploys production"'

echo 'not json' > "$HK"; RV_CONFIG="$T/config-tap.md"
tl_prs hk_unread "301|$SHA301|no|false|SUCCESS"; rvloop; rvloop
check "DS-2018 approvals that cannot be read merge nothing" '[ -z "$(merged)" ] && echo "$out" | grep -q "#301 desk.s own housekeeping at e30111111, HELD: housekeeping: "'

# Last, as it gives the scratch repo an origin: a clean update of #301's branch from main, as gh pr update-branch makes.
git init -q --bare "$T/origin.git"; git clone -q "$T/repo" "$T/pr"
g(){ git -C "$T/pr" "$@"; }
g checkout -q -b pr; echo x > "$T/pr/x"; g add x; g commit -q -m x; SHOWN=$(g rev-parse HEAD)
g checkout -q main; g commit -q --allow-empty -m next; g checkout -q pr; g merge -q --no-edit main; UPDATED=$(g rev-parse HEAD)
g push -q "$T/origin.git" main pr:refs/pull/301/head; git -C "$T/repo" remote add origin "$T/origin.git"
vp 301 "$UPDATED" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
tl_prs hk_updated "301|$UPDATED|no|false|SUCCESS"; hk_ok "$SHOWN"
rvloop; rvloop
check "DS-2018 AC5 one only a clean update from main moved since the approval merges at its new head, with no second approval" \
  '[ "$(cat "$T/merges.log")" = "301 main $UPDATED" ] && echo "$out" | grep -qF "approved at ${SHOWN:0:9}, before only clean updates from main, into main by the person"'
rm -f "$HK"
RV_CONFIG=""

finish ticketless
