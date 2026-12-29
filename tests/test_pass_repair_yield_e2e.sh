#!/usr/bin/env bash
# suite: pass: a red base's repair waits while another account's repair PR for the same red is open (DS-2108)
# layer: L3
# covers: desk/bin/pass/repair-yield.mjs desk/bin/pass/repair-reads.mjs desk/bin/pass/start-local.mjs
# Two red spells through the real pass.mjs: another desk's PR open before a repair starts here, then one that
# appears while a repair runs. The rules themselves are in tests/test_pass_repair_yield.mjs. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
export DESK_QUEUE="$T/queue-y.json" DESK_AUTOPILOT_STATE="$T/state-y"; mkdir -p "$T/state-y/logs"
ago(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 1000).toISOString())' "$1"; }
MS=$(git -C "$T/repo" rev-parse main); HEAD2=2222222222222222222222222222222222222222; MERGE=3333333333333333333333333333333333333333
# This computer read main red 30 minutes ago, inside the red's deadline whenever this runs, and the other desk
# 207 seconds before it.
stamp(){ echo "$1" | tr -dc 0-9 | cut -c1-14; }
SINCE=$(ago 1800); EARLIER=$(ago 2007); K=base-red-main-$(stamp "$SINCE"); THEIRS=fix/base-red-main-$(stamp "$EARLIER")
red(){ printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"%s","since":"%s","at":"%s"}\n' "$MS" "$MS" "$K" "$SINCE" "$(ago 0)" > "$T/state-y/base-red.json"; }
# GitHub: main's head failed the check, the open PRs are $T/open.json, PR 3215 on its own is $T/pr.json, and
# $T/compare is how any commit compares with another.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "api repos/acme/widgets/commits/$MS/check-runs"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"total_count":1,"check_runs":[{"name":"tests","status":"completed","conclusion":"failure","details_url":null}]}\n' ;;
  "api repos/acme/widgets/commits/main"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"sha":"$MS","parents":[]}\n' ;;
  "api repos/acme/widgets/compare/"*) cat "$T/compare" ;;
  "pr list "*"--state open"*) cat "$T/open.json" ;;
  "pr list "*) echo '[]' ;;
  "pr view 3215 "*) cat "$T/pr.json" ;;
esac
exit 0
EOF
# theirs <body>: the second account's PR, open.   ended <state> [merge commit]: the same PR, no longer open.
theirs(){ jq -n --arg at "$SINCE" --arg b "$THEIRS" --arg h "$HEAD2" --arg body "$1" '[{number: 3215, title: "fix(ci): repair main", state: "OPEN", isDraft: true, headRefName: $b, baseRefName: "main", headRefOid: $h, body: $body, url: "https://github.com/acme/widgets/pull/3215", author: {login: "second-account"}, statusCheckRollup: [], createdAt: $at, isCrossRepository: false}]' > "$T/open.json"; jq '.[0]' "$T/open.json" > "$T/pr.json"; }
ended(){ echo '[]' > "$T/open.json"; jq -n --arg s "$1" --arg m "${2:-}" --arg at "$(ago 0)" '{state: $s, mergedAt: (if $s == "MERGED" then $at else null end), mergeCommit: (if $m == "" then null else {oid: $m} end)}' > "$T/pr.json"; }
pass(){ red; out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 node "$B/pass.mjs" 2>&1); }
q init y; q set-batch concurrency=1

theirs "Repairs main."; echo ahead > "$T/compare"
pass
check "DS-2108 AC1 AC4 with a second account's repair PR open on a head holding the red commit, no repair is admitted" \
  '[ "$(field "$K" state)" = null ] && ! echo "$out" | grep -q "$K port="'
check "DS-2108 AC1 and the red record names the PR it waits on, as the batch's line does" \
  '[ "$(bfield base_red.waits_on | jq -c "[.pr, .branch, .author]")" = "[3215,\"$THEIRS\",\"second-account\"]" ] && echo "$out" | grep -A1 "^RED BASE:" | grep -qF "No repair starts here while PR #3215 ($THEIRS, by second-account) already repairs the red main: https://github.com/acme/widgets/pull/3215"'

ended CLOSED; pass
check "DS-2108 AC1 once that PR closes unmerged, the repair is admitted and starts, waiting on nothing" \
  '[ "$(field "$K" state)" = "\"running\"" ] && [ "$(bfield base_red.waits_on)" = null ]'

# The repair's worker, a real process on its session, which the registry lists.
SID="yield-1-$SID_SUFFIX"
WPID=$( (sh -c 'sleep 300; :' worker --session-id "$SID" >/dev/null 2>&1 & echo $!) )
stub_claude "[{\"sessionId\": \"$SID\", \"pid\": $WPID}]"
q set "$K" "session_id=$SID" "worktree=$T/wt/$K"; mkdir -p "$T/wt/$K"
say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state-y/logs/$K.log"
q add T-1; q set T-1 state=triaged lane=A branch=fix/T-1
theirs "main is red at $(echo "$MS" | cut -c1-9)."; echo diverged > "$T/compare"
pass
gone=no; for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$WPID" 2>/dev/null || { gone=yes; break; }; sleep 0.2; done
check "DS-2108 AC2 a repair PR naming the red commit appears while the repair runs: its worker is stopped and the repair parked on that PR" \
  '[ "$gone" = yes ] && [ "$(field "$K" state)" = "\"parked\"" ] && [ "$(field "$K" park.kind)" = "\"until\"" ] && [ "$(field "$K" wait_pr.pr)" = 3215 ] && [ "$(field "$K" session_id)" = "\"$SID\"" ]'
check "DS-2108 AC2 its slot is free: the ticket waiting behind it starts in the same pass" \
  '[ "$(field T-1 state)" = "\"running\"" ] && echo "$out" | grep -q "T-1 port="'
check "DS-2108 AC2 nothing of it is put to the person, and its stop row leaves the next step to desk" \
  '! printf "%s\n" "$out" | sed -n "/^WAITING ON YOU:/,/^[^ ]/p" | grep -qF "$K" && [ "$(jq -r .stop.owner "$T/state-y/workers/$K.exit.json")" = desk ]'
stub_claude '[{"sessionId": "live-1"}]'; q set T-1 state=done session_id=null

ended MERGED "$MERGE"; echo behind > "$T/compare"; pass
check "DS-2108 AC2 that PR merged, and main's red run is from before the merge: the repair stays parked" \
  '[ "$(field "$K" state)" = "\"parked\"" ] && [ "$(bfield base_red.waits_on.pr)" = 3215 ] && ! echo "$out" | grep -q "$K-2"'
cp "$DESK_QUEUE" "$T/queue-merged.json"
echo ahead > "$T/compare"; pass
check "DS-2108 AC2 main failed again on a run that includes the merge: the repair goes on in its own session" \
  '[ "$(field "$K" state)" = "\"running\"" ] && [ "$(field "$K" session_id)" = "\"$SID\"" ] && [ "$(field "$K" wait_pr)" = null ] && [ "$(field "$K" held_until)" = null ] && [ "$(field "$K" resumes)" = 0 ]'

# The other ending of the same wait: the driver reads main green after the merge.
cp "$T/queue-merged.json" "$DESK_QUEUE"; rm -f "$T/state-y/base-red.json"
printf '{"branch":"main","at":"%s","sha":"%s"}\n' "$(node -e 'console.log(new Date(Date.now() + 1000).toISOString())')" "$MERGE" > "$T/state-y/base-green.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2108 AC2 main green once that PR merged: the repair is done by it, and no worker starts" \
  '[ "$(field "$K" state)" = "\"done\"" ] && [ "$(field "$K" done_by.pr)" = 3215 ] && [ "$(field "$K" wait_pr)" = null ] && ! echo "$out" | grep -q "$K port="'

kill "$WPID" 2>/dev/null
echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
