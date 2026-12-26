#!/usr/bin/env bash
# suite: pass: tracker (late blocker links, merge gates, person steps, undraft, outside admits, evidence, Done)
# layer: L3
# budget: 420 DS-1858 (347 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs with Jira as the tracker, part 2 (test_pass_tracker.sh is part 1): blocker links Jira gains or
# loses after admission, merge gates and person steps, the pass record's error count, a done ticket's
# draft leaving draft or held by a person, a supervised batch admitting a held ticket's blocker, evidence
# runs that fail the same way, and a merged ticket moved to Done. Runs the real pass.mjs, queue.mjs and
# ticket-facts.mjs with stub claude, gh, desk-jira, intake, setup-worktree and spawn-worker. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
# shellcheck source=pass_tracker_setup.sh
. "$S/pass_tracker_setup.sh"
pick_up

# ---- DS-221 (continued): the J- batch as part 1's outside blocker cases leave it
# Part 1 ran these cases after its own, in the same run: the preflight that reports its cost, Jira as
# the tracker answering from $T/jira, and the gh that reads a blocker's PRs, with X-7's PR merged to main
# as part 1's last outside hold left it. The tickets part 1 queued in this batch hold nothing these
# cases read, so the batch starts empty.
preflight_worker
tracker_j
blocker_gh
printf '[{"number":70,"state":"MERGED","title":"fix(x): X-7 a thing","headRefName":"fix/X-7-thing","baseRefName":"main","mergeCommit":null}]\n' > "$T/prs-x7.json"
q init j
# A Blocks link added in Jira after a ticket was admitted is read by the next pass, before it
# spawns, and held as intake would have held it; a started ticket only has the late link said.
no_links(){ printf '%s\n' '{"epic":null,"blockers":[]}' > "$T/state-j/triage/$1.json"; }
q add J-61; q set J-61 state=parked 'park={"question":"which colour should it be?"}' outside_blockers_read=2099-01-01T00:00:00.000Z
q add J-60; q set J-60 state=triaged; no_links J-60; links J-60 J-61 new Open
out=$(node "$B/pass.mjs" 2>&1)
check "DS-656 AC1 a link to an open ticket in the batch added after admission holds the queued ticket behind it, and it is not spawned" \
  '[ "$(field J-60 held_by)" = "\"J-61\"" ] && [ "$(field J-60 state)" = "\"parked\"" ] && [ "$(field J-60 held_outside)" = null ] && echo "$out" | grep -q "blocker link: J-60: newly linked as blocked by J-61: HELD behind J-61" || { echo "     J-60: $(field J-60 state) $(field J-60 held_by); $(echo "$out" | grep "J-60")"; false; }'
q drop J-60
q add J-62; q set J-62 state=triaged; no_links J-62; links J-62 X-62 new Open
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC2 a link to an open ticket in no batch holds it in held_by and held_outside, and the report names the hold" \
  '[ "$(field J-62 held_by)" = "\"X-62\"" ] && [ "$(field J-62 held_outside)" = "\"X-62\"" ] && echo "$out" | grep -q "blocker link: J-62: newly linked as blocked by X-62 (X-62 in no batch, lifted once Done and on main): HELD behind X-62"'
q drop J-62
q add J-63; q set J-63 state=parked worktree="$T/wt-j63" 'park={"question":"which size should it be?"}'; no_links J-63; links J-63 J-61 new Open
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC3 a link added once the worker started leaves held_by as it was and says it arrived late" \
  '[ "$(field J-63 held_by)" = null ] && [ "$(field J-63 park.question)" = "\"which size should it be?\"" ] && echo "$out" | grep -q "blocker link: J-63: linked as blocked by J-61 after its worker started: no hold added"'
q drop J-63
q add J-64; q set J-64 state=triaged; no_links J-64; links J-64 X-64 'done' Done; resolved X-64 Done
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC4 a link to a blocker already Done and on the base adds no hold" \
  '[ "$(field J-64 held_by)" = null ] && [ "$(field J-64 state)" = "\"triaged\"" ] && ! echo "$out" | grep -q "blocker link: J-64"'
q drop J-64; rm -f "$T/jira/X-64.json"
q add J-65; q set J-65 state=triaged; no_links J-65
q add J-66; q set J-66 state=parked held_by=J-65 'park={"question":"held by orchestrator: blocked by J-65 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-65","category":"new"}]}' > "$T/state-j/triage/J-66.json"
links J-66 J-65 new Open; links J-65 J-66 new Open
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC5 a link that would hold a ticket behind one already held behind it adds no hold, and the report names the cycle" \
  '[ "$(field J-65 held_by)" = null ] && [ "$(field J-65 state)" = "\"triaged\"" ] && echo "$out" | grep -q "blocker link: J-65: linked as blocked by J-66, which waits behind it: not held, as that is a cycle"'
check "DS-656 AC5 the ticket already held keeps its hold, its link unchanged" '[ "$(field J-66 held_by)" = "\"J-65\"" ] && ! echo "$out" | grep -q "blocker link: J-66"'
q drop J-65; q drop J-66
# A ticket that merges after J-68 (merge_order) waits on it too: holding J-68 from starting behind it would never release.
q add J-68; q set J-68 state=triaged; no_links J-68
q add J-69; q set J-69 state=triaged merge_order=J-68; no_links J-69
links J-68 J-69 new Open
out=$(AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-1031 a late link that would hold a ticket behind one merge-ordered behind it adds no hold, and the report names the cycle" \
  '[ "$(field J-68 held_by)" = null ] && [ "$(field J-68 state)" = "\"triaged\"" ] && echo "$out" | grep -q "blocker link: J-68: linked as blocked by J-69, which waits behind it: not held, as that is a cycle"'
check "DS-1031 that cycle stays raised after the pass, so the ticket does not start while it stands" '[ "$(field J-68 cycle_link)" = "\"J-69\"" ]'
q drop J-68; q drop J-69
q add J-67; q set J-67 state=parked held_by=J-61 'park={"question":"held by orchestrator: blocked by J-61 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-61","category":"new"}]}' > "$T/state-j/triage/J-67.json"
links J-67
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC6 a link removed from an in-batch hold keeps the hold and says the link went" \
  '[ "$(field J-67 held_by)" = "\"J-61\"" ] && [ "$(field J-67 state)" = "\"parked\"" ] && echo "$out" | grep -q "blocker link: J-67: no longer linked as blocked by J-61, and still held behind it"'
q drop J-67
q add J-69; q set J-69 state=triaged 'links_seen=[]'; links J-69 J-61 new Open
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-61","category":"new"}]}' > "$T/state-j/triage/J-69.json"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 a link a cut-off read already wrote into the triage record still holds the queued ticket, and is recorded as seen" \
  '[ "$(field J-69 held_by)" = "\"J-61\"" ] && [ "$(field J-69 links_seen | jq -c .)" = "[\"J-61\"]" ] && echo "$out" | grep -q "blocker link: J-69: newly linked as blocked by J-61: HELD behind J-61"'
q drop J-69
q add J-70; q set J-70 state=triaged; links J-70 J-61 new Open
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-61","category":"new"}]}' > "$T/state-j/triage/J-70.json"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 a ticket released by hand from a hold its record still links is not held again on its first read" \
  '[ "$(field J-70 held_by)" = null ] && [ "$(field J-70 links_seen | jq -c .)" = "[\"J-61\"]" ] && ! echo "$out" | grep -q "blocker link: J-70"'
q drop J-70
q add J-68; q set J-68 state=triaged; no_links J-68; links J-68 J-61 new Open; touch "$T/jira-down"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-656 AC7 a blockers read that fails leaves held_by as it was and says when it is tried again" \
  '[ "$(field J-68 held_by)" = null ] && [ "$(field J-68 state)" = "\"triaged\"" ] && echo "$out" | grep -q "blocker links: J-68 not read, holds kept as they were and tried again in [0-9]* minutes"'
rm -f "$T/jira-down"; q drop J-68; q drop J-61
# Every due ticket's links are read in one Jira search, a lane C park gains a hold beside its
# park, and a link no hold settles (a dropped sibling, one closed as Won't Do, a cycle) is raised once.
batch718="J-100 J-101 J-102 J-103 J-104 J-105 J-106 J-107 J-108 J-109 J-110 J-111 J-112 J-113"
for k in $batch718; do q add "$k"; q set "$k" state=triaged; no_links "$k"; links "$k"; done
: > "$T/jira-calls"; out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC1 a pass reads the links of 14 queued tickets in one Jira search" \
  '[ "$(grep -c -- "--fields=issuelinks" "$T/jira-calls")" = 1 ] && ! grep -q "^get " "$T/jira-calls" && [ "$(for k in $batch718; do grep -q "^search key in (.*$k[,)].*--fields=issuelinks" "$T/jira-calls" || echo "$k"; done)" = "" ] || { echo "     calls: $(tr "\n" "," < "$T/jira-calls")"; false; }'
for k in $batch718; do q drop "$k"; done
q add J-81; q set J-81 state=triaged outside_blockers_read=2099-01-01T00:00:00.000Z
q add J-80; q set J-80 state=parked lane=C 'park={"question":"lane C — the plan needs agreeing"}'; no_links J-80; links J-80 J-81 new Open
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC2 a lane C park with no holds newly linked as blocked by an open sibling is held behind it, its park unchanged" \
  '[ "$(field J-80 held_by)" = "\"J-81\"" ] && [ "$(field J-80 state)" = "\"parked\"" ] && [ "$(field J-80 park.question)" = "\"lane C — the plan needs agreeing\"" ] && echo "$out" | grep -q "blocker link: J-80: newly linked as blocked by J-81: held behind J-81, and it stays parked: lane C" || { echo "     J-80: $(field J-80 state) $(field J-80 held_by); $(echo "$out" | grep "J-80")"; false; }'
q drop J-80
q add J-82; q set J-82 state=parked held_by=J-83 'park={"question":"held by orchestrator: blocked by J-83 — starts once their PRs merge"}' outside_blockers_read=2099-01-01T00:00:00.000Z
q add J-83; q drop J-83
out=$(node "$B/pass.mjs" 2>&1)
check "DS-718 AC3 a ticket held behind a sibling dropped from the batch raises one triage item asking whether the link is still right" \
  '[ "$(echo "$out" | grep -c "triage: J-82 is held behind J-83, no longer in this batch, so nothing releases it: is the link still right?")" = 1 ] && [ "$(field J-82 dropped_link)" = "\"J-83\"" ] && [ "$(field J-82 state)" = "\"parked\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-718 AC4 the next pass raises no second item for that link" '! echo "$out" | grep -q "triage: J-82" && [ "$(field J-82 dropped_link)" = "\"J-83\"" ]'
q set J-82 held_by=null state=triaged park=null; out=$(node "$B/pass.mjs" 2>&1)
check "DS-718 once nothing holds it behind the dropped sibling, the marker clears" '[ "$(field J-82 dropped_link)" = null ]'
q drop J-82
q add J-85; q set J-85 state=triaged outside_blockers_read=2099-01-01T00:00:00.000Z
q add J-84; q set J-84 state=parked held_by=J-85 'park={"question":"held by orchestrator: blocked by J-85 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-85","category":"new"}]}' > "$T/state-j/triage/J-84.json"
resolved J-85 "Won't Do"; links J-84 J-85 'done' "Won't Do"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC5 a sibling in the batch closed as Won't Do with its PR unmerged raises one triage item, and the hold stays" \
  '[ "$(echo "$out" | grep -c "triage: J-84 is blocked by J-85, closed without landing (Won'"'"'t Do): is the link still right?")" = 1 ] && [ "$(field J-84 wont_do_link)" = "\"J-85\"" ] && [ "$(field J-84 held_by)" = "\"J-85\"" ] || { echo "     J-84: $(field J-84 held_by) $(field J-84 wont_do_link); $(echo "$out" | grep "J-84")"; false; }'
links J-84 J-85 'done' "Won't Do"; out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC5 the next pass raises it no second time" '! echo "$out" | grep -q "triage: J-84" && [ "$(field J-84 wont_do_link)" = "\"J-85\"" ]'
q drop J-84; q drop J-85; rm -f "$T/jira/J-85.json"
q add J-86; q set J-86 state=triaged; no_links J-86
q add J-87; q set J-87 state=triaged; no_links J-87
links J-86 J-87 new Open; links J-87 J-86 new Open
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC6 two queued tickets now linked as blocking each other keep DS-656's line and raise one triage item naming the cycle" \
  '[ "$(echo "$out" | grep -c "blocker link: J-87: linked as blocked by J-86, which waits behind it: not held, as that is a cycle")" = 1 ] && [ "$(echo "$out" | grep -c "^triage: .*J-8[67] ↔ J-8[67] block each other in Jira, so neither is released")" = 1 ] && [ "$(field J-87 cycle_link)" = "\"J-86\"" ] && [ "$(field J-86 cycle_link)" = null ] || { echo "     $(echo "$out" | grep "J-8[67]")"; false; }'
check "DS-718 AC6 neither ticket is released: the one held stays held, the other is not held" \
  '[ "$(field J-86 held_by)" = "\"J-87\"" ] && [ "$(field J-86 state)" = "\"parked\"" ] && [ "$(field J-87 held_by)" = null ]'
check "DS-718 AC6 neither ticket is released: the one not held does not spawn while the cycle stands" \
  'echo "$out" | grep -q "not spawning J-87 (linked in Jira as blocked by J-86, which is held behind it): which comes first is asked in needs-you"'
# links_seen emptied, so the next read sees J-86 as newly linked again and only cycle_link stops a second item.
links J-86 J-87 new Open; links J-87 J-86 new Open; q set J-87 'links_seen=[]'; out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC6 the next pass raises no second item for the cycle" 'echo "$out" | grep -q "blocker link: J-87: linked as blocked by J-86, which waits behind it" && ! echo "$out" | grep -q "block each other" && [ "$(field J-87 cycle_link)" = "\"J-86\"" ]'
links J-87; out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC6 once the link is gone the cycle clears" '[ "$(field J-87 cycle_link)" = null ]'
q drop J-86; q drop J-87
q add J-88; q set J-88 state=parked held_by=J-81 'park={"question":"held by orchestrator: blocked by J-81 — starts once their PRs merge"}'
printf '%s\n' '{"epic":null,"blockers":[{"key":"J-81","category":"new"}]}' > "$T/state-j/triage/J-88.json"
q add J-89; q set J-89 state=parked lane=D 'park={"question":"lane D — the design needs a canvas"}'; no_links J-89
links J-88; links J-89 J-81 new Open; touch "$T/jira-down"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC7 a search that fails keeps every hold and says when it is tried again" \
  '[ "$(field J-88 held_by)" = "\"J-81\"" ] && [ "$(field J-88 state)" = "\"parked\"" ] && [ "$(field J-89 held_by)" = null ] && echo "$out" | grep -q "blocker links: .*J-88.* not read, holds kept as they were and tried again in [0-9]* minutes" && echo "$out" | grep -q "blocker links: .*J-89.* not read"'
rm -f "$T/jira-down"; touch "$T/jira-blockers-down"; q set J-88 outside_blockers_read=null; q set J-89 outside_blockers_read=null
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-718 AC7 the blockers' search failing keeps every hold the same way" \
  '[ "$(field J-89 held_by)" = null ] && echo "$out" | grep -q "blocker links: .*J-89.* not read, holds kept as they were and tried again in [0-9]* minutes: .*blockers. search failed" || { echo "     $(echo "$out" | grep "J-89")"; false; }'
rm -f "$T/jira-blockers-down"; q drop J-88; q drop J-89; q drop J-81
# A done ticket whose PR waits on the person's step (merge_after) is read from Jira again, and the step
# is lifted once Jira has it Done.
ops1(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"OPS-1","fields":{"summary":"Apply the migration","issuetype":{"name":"Task"},"status":{"statusCategory":{"key":"%s"}}}}}]}}\n' "$1" > "$T/jira/J-8.json"
  q set J-8 outside_blockers_read=null; }
q add J-8; q set J-8 state=done result.pr=600 merge_after=OPS-1
printf '%s\n' '{"epic":null,"blockers":[{"key":"OPS-1","category":"new","type":"Task","summary":"Apply the migration"}]}' > "$T/state-j/triage/J-8.json"
ops1 new; out=$(node "$B/pass.mjs" 2>&1)
check "DS-407 AC2 while the person's step is open, the done ticket's merge stays held" '[ "$(field J-8 merge_after)" = "\"OPS-1\"" ] && ! echo "$out" | grep -q "merge hold: J-8"'
ops1 'done'; out=$(node "$B/pass.mjs" 2>&1)
check "DS-407 AC3 once Jira has the step Done, the next pass lifts the hold with no answer" '[ "$(field J-8 merge_after)" = null ] && echo "$out" | grep -q "merge hold: J-8: OPS-1 Done; free to merge"'
# A step admitted to this batch since is still read from Jira through the ticket waiting on it.
q set J-8 merge_after=OPS-1; q add OPS-1
ops1 new; out=$(node "$B/pass.mjs" 2>&1)
check "DS-407 a step that joined the batch still holds the merge while it is open" '[ "$(field J-8 merge_after)" = "\"OPS-1\"" ]'
ops1 'done'; out=$(node "$B/pass.mjs" 2>&1)
check "DS-407 a step that joined the batch is lifted once Jira has it Done" '[ "$(field J-8 merge_after)" = null ] && echo "$out" | grep -q "merge hold: J-8: OPS-1 Done; free to merge"'
q drop OPS-1; q drop J-8
# A blocker triage called needed only to merge is another ticket's code, not a step: Done in Jira lifts
# its merge gate only once its PR is on the base, as an outside hold is lifted.
x7gate(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"X-7","fields":{"summary":"Ship the flag","issuetype":{"name":"Story"},"status":{"statusCategory":{"key":"%s"}}}}}]}}\n' "$1" > "$T/jira/J-12.json"
  printf '[{"number":70,"state":"%s","title":"fix(x): X-7 a thing","headRefName":"fix/X-7-thing","baseRefName":"main","mergeCommit":null}]\n' "$2" > "$T/prs-x7.json"
  q set J-12 outside_blockers_read=null; }
q add J-12; q set J-12 state=done result.pr=612 merge_after=X-7
printf '%s\n' '{"epic":null,"blockers":[{"key":"X-7","category":"new","type":"Story","summary":"Ship the flag"}],"blocker_needs":{"X-7":{"needs":"merge","why":"lands the flag it ships behind"}}}' > "$T/state-j/triage/J-12.json"
x7gate 'done' OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-687 a triage merge gate Done in Jira whose PR has not merged to the base still holds the merge" '[ "$(field J-12 merge_after)" = "\"X-7\"" ] && ! echo "$out" | grep -q "merge hold: J-12"'
q add X-7; x7gate 'done' OPEN; out=$(node "$B/pass.mjs" 2>&1)
check "DS-687 one that joined the batch since still holds the merge until its PR is on the base" '[ "$(field J-12 merge_after)" = "\"X-7\"" ] && ! echo "$out" | grep -q "merge hold: J-12"'
q drop X-7
x7gate 'done' MERGED; out=$(node "$B/pass.mjs" 2>&1)
check "DS-687 once it is Done and its PR merged to the base, the pass lifts the gate" '[ "$(field J-12 merge_after)" = null ] && echo "$out" | grep -q "merge hold: J-12: X-7 Done; free to merge"'
# A merge gate closed as Won't Do with no PR never lands: it holds, raised once, until its link goes.
q set J-12 merge_after=X-7; resolved X-7 "Won't Do"; x7gate 'done' OPEN; printf '[]\n' > "$T/prs-x7.json"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 a triage merge gate closed as Won't Do with no PR still holds the merge, and is raised once" \
  '[ "$(field J-12 merge_after)" = "\"X-7\"" ] && ! echo "$out" | grep -q "merge hold: J-12" && [ "$(echo "$out" | grep -c "triage: J-12 is blocked by X-7, closed without landing")" = 1 ]'
links J-12; out=$(node "$B/pass.mjs" 2>&1)
check "DS-717 once its link is removed, the gate lifts and the item clears" \
  '[ "$(field J-12 merge_after)" = null ] && [ "$(field J-12 wont_do_link)" = null ] && echo "$out" | grep -q "merge hold: J-12: X-7 no longer linked as a blocker; free to merge"'
q drop J-12; rm -f "$T/jira/X-7.json"
# DS-683: every pass reads a full hold on a blocker in no batch again. J-13 is the KAN-529 shape:
# admitted fully held on OPS-3 on triage's 'build' call, a step no row named yet, then the label row set.
# The step decides, so the call does not keep it held.
cat "$T/config-j.md" > "$T/config-jl.md"
printf '| Person-step labels | `ben-step` |\n| Person-input labels | `ben-input` |\n' >> "$T/config-jl.md"
# step <TICKET> <BLOCKER> <label>: the ticket's Jira links, its triage record, and the blocker's labels.
step(){ printf '{"fields":{"issuelinks":[{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"%s","fields":{"summary":"Set up the account","issuetype":{"name":"Task"},"status":{"statusCategory":{"key":"new"}}}}}]}}\n' "$2" > "$T/jira/$1.json"
  printf '{"fields":{"labels":["%s"]}}\n' "$3" > "$T/jira/$2.json"
  printf '{"epic":null,"blockers":[{"key":"%s","category":"new","type":"Task","summary":"Set up the account","labels":["%s"]}],"blocker_needs":{"%s":{"needs":"build","why":"the account it reads"}}}\n' "$2" "$3" "$2" > "$T/state-j/triage/$1.json"; }
held_on(){ q add "$1"; q set "$1" state=parked held_by="$2" held_outside="$2" "park={\"question\":\"held by orchestrator: blocked by $2 — starts once $2 is Done in Jira\"}"; }
held_on J-13 OPS-3; step J-13 OPS-3 ben-step
out=$(node "$B/pass.mjs" 2>&1)
check "DS-683 AC4 a full hold on a blocker that is no person's step stays as it is" \
  '[ "$(field J-13 state)" = "\"parked\"" ] && [ "$(field J-13 held_outside)" = "\"OPS-3\"" ] && [ "$(field J-13 merge_after)" = null ] && ! echo "$out" | grep -q "RECLASSIFIED J-13"'
# With no label row, that pass's blocker re-read kept no labels: a re-read with the row set reads them.
step J-13 OPS-3 ben-step; out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC1 once its label row is set, the full hold becomes a merge-only gate, logged" \
  '[ "$(field J-13 held_outside)" = null ] && [ "$(field J-13 held_by)" = null ] && [ "$(field J-13 merge_after)" = "\"OPS-3\"" ] && [ "$(echo "$out" | grep -c "RECLASSIFIED J-13: OPS-3 is a person step: build now, merge after")" = 1 ]'
check "DS-683 AC2 its last full hold gone, it is released and spawned in the same pass" \
  '[ "$(field J-13 state)" = "\"running\"" ] && [ "$(field J-13 park)" = null ] && echo "$out" | grep -q "person-step hold: J-13: RELEASED"'
out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC5 the next pass changes nothing and logs nothing again" \
  '[ "$(field J-13 merge_after)" = "\"OPS-3\"" ] && ! echo "$out" | grep -q "J-13: OPS-3\|person-step hold: J-13"'
step J-13 OPS-3 ben-input; out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 a ticket already started keeps its merge-only gate when the step gains an input label" \
  '[ "$(field J-13 merge_after)" = "\"OPS-3\"" ] && [ "$(field J-13 held_outside)" = null ] && ! echo "$out" | grep -q "person-step hold: J-13"'
q drop J-13
held_on J-14 OPS-4; step J-14 OPS-4 ben-input
out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC3 a full hold on a Person-input blocker stays as it is, with nothing logged" \
  '[ "$(field J-14 state)" = "\"parked\"" ] && [ "$(field J-14 held_outside)" = "\"OPS-4\"" ] && [ "$(field J-14 merge_after)" = null ] && ! echo "$out" | grep -q "RECLASSIFIED J-14\|person-step hold: J-14"'
q drop J-14
q add J-15; q set J-15 state=triaged merge_after=OPS-5; step J-15 OPS-5 ben-input
q add J-16; q set J-16 state=triaged merge_after=OPS-6; step J-16 OPS-6 ben-step
out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC6 a not-yet-started gate whose blocker gained an input label is a full hold again, logged once" \
  '[ "$(field J-15 state)" = "\"parked\"" ] && [ "$(field J-15 held_outside)" = "\"OPS-5\"" ] && [ "$(field J-15 held_by)" = "\"OPS-5\"" ] && [ "$(field J-15 merge_after)" = null ] && [ "$(echo "$out" | grep -c "person-step hold: J-15: OPS-5 now labelled as a person.s input")" = 1 ] && field J-15 park.question | grep -q "^\"held by orchestrator: blocked by OPS-5"'
check "DS-683 AC7 a merge-only gate on a blocker with no input label is never moved back" \
  '[ "$(field J-16 merge_after)" = "\"OPS-6\"" ] && [ "$(field J-16 held_outside)" = null ] && ! echo "$out" | grep -q "person-step hold: J-16"'
out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC6 the next pass leaves it held and says nothing more" '[ "$(field J-15 state)" = "\"parked\"" ] && [ "$(field J-15 held_outside)" = "\"OPS-5\"" ] && ! echo "$out" | grep -q "RECLASSIFIED J-15\|person-step hold: J-15"'
q drop J-15; q drop J-16
held_on J-17 OPS-7; step J-17 OPS-7 ben-step
out=$(AUTOPILOT_DRY_RUN=1 DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 AC9 a dry run reports the change and writes nothing" \
  '[ "$(field J-17 state)" = "\"parked\"" ] && [ "$(field J-17 held_outside)" = "\"OPS-7\"" ] && [ "$(field J-17 merge_after)" = null ] && echo "$out" | grep -q "RECLASSIFIED J-17: OPS-7 is a person step: build now, merge after (dry run)"'
q drop J-17
# A person's release (held_by=null) leaves held_outside behind. Date-held since, the stale key is no hold
# to lift, so the date hold stands.
q add J-18; q set J-18 state=parked held_outside=OPS-8 held_label=blocked-until-2099-01-01 'park={"question":"held by orchestrator: blocked until 2099-01-01 (label blocked-until-2099-01-01) — starts on that date by itself"}'
step J-18 OPS-8 ben-step
printf '{"epic":null,"labels":["blocked-until-2099-01-01"],"blockers":[{"key":"OPS-8","category":"new","type":"Task","summary":"Set up the account","labels":["ben-step"]}]}\n' > "$T/state-j/triage/J-18.json"
out=$(DESK_CONFIG="$T/config-jl.md" node "$B/pass.mjs" 2>&1)
check "DS-683 a held_outside key a release left behind does not lift a date hold" \
  '[ "$(field J-18 state)" = "\"parked\"" ] && [ "$(field J-18 held_label)" = "\"blocked-until-2099-01-01\"" ] && [ "$(field J-18 merge_after)" = null ] && ! echo "$out" | grep -q "RECLASSIFIED J-18\|person-step hold: J-18"'
q drop J-18
# AC7: a pass that errors (here: no repo config to read its permissions from), twice, then one that succeeds.
out=$(DESK_CONFIG="$T/no-such-config.md" DESK_REPO_ROOT="$T/repo" DESK_WORKTREES_DIR="$T/wt" DESK_GH_REPO=acme/widgets node "$B/pass.mjs" 2>&1)
check "DS-221 AC7 a pass that errors counts one error and holds its first line" '[ "$(pass_rec errors)" = 1 ] && pass_rec error | grep -q "no repo config found"'
out=$(DESK_CONFIG="$T/no-such-config.md" DESK_REPO_ROOT="$T/repo" DESK_WORKTREES_DIR="$T/wt" DESK_GH_REPO=acme/widgets node "$B/pass.mjs" 2>&1)
check "DS-221 AC7 a second error in a row counts two" '[ "$(pass_rec errors)" = 2 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-221 AC7 the next pass that succeeds sets the count to 0" '[ "$(pass_rec errors)" = 0 ] && [ "$(pass_rec error)" = null ]'

# ---- DS-222: a done ticket's draft PR leaves draft under Stage 7's rules
# The fake gh: every PR is an open draft with one green check until `pr ready` marks it ready
# (u/<n>.ready), or refuses while u/<n>.fail exists. Each carries a clean verdict from `ben` at
# HEAD_A; #704's head has moved on to HEAD_B since, #705 conflicts with its base, and GitHub has not
# worked out #708's mergeability yet.
HEAD_A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; HEAD_B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
mkdir -p "$T/u"
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
const n = a[2]; const has = (f) => fs.existsSync('$T/u/' + n + f);
const fields = a[a.indexOf('--json') + 1] ?? '';
const green = [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }];
// #712 is also red on "Review gate", which reads the PR's reviews rather than its code.
const checks = n === '712' ? [...green, { __typename: 'CheckRun', name: 'Review gate', status: 'COMPLETED', conclusion: 'FAILURE' }] : green;
const mergeable = n === '705' ? 'CONFLICTING' : n === '708' ? 'UNKNOWN' : 'MERGEABLE';
const verdict ='<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=$HEAD_A p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=1 -->\n**desk-review, round 1: clean at \`aaaaaaa\`**';
if (a[0] === 'pr' && a[1] === 'view' && fields.startsWith('state,')) {
  // The head and reviews too: a review try reads them live first (DS-1668, gh-confirm.mjs confirmPr).
  console.log(JSON.stringify({ state: 'OPEN', url: 'https://github.com/acme/widgets/pull/' + n, isDraft: !has('.ready'), mergeable,
    statusCheckRollup: checks, headRefOid: n === '704' ? '$HEAD_B' : '$HEAD_A', reviews: [{ author: { login: 'ben' }, body: verdict }] }));
} else if (a[0] === 'pr' && a[1] === 'view' && fields.startsWith('headRefOid,')) {
  console.log(JSON.stringify({ headRefOid: n === '704' ? '$HEAD_B' : '$HEAD_A', mergeable, mergeStateStatus: n === '705' ? 'DIRTY' : n === '708' ? 'UNKNOWN' : 'DRAFT', body: '## Summary',
    reviews: [{ author: { login: 'ben' }, body: verdict }], statusCheckRollup: checks }));
} else if (a[0] === 'pr' && a[1] === 'ready') {
  if (has('.fail')) { console.error('GraphQL: Something went wrong while executing your query.'); process.exit(1); }
  fs.writeFileSync('$T/u/' + n + '.ready', '');
} else if (a[0] === 'pr' && a[1] === 'comment') { /* recorded in gh-calls */ }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else if (a[0] === 'api' && /\/issues\/\d+\/events/.test(a[2])) {
  // A PR's convert_to_draft events, as REDRAFT_JQ prints them, from u/<n>.events; u/<n>.events-fail refuses.
  const f = '$T/u/' + a[2].match(/issues\/(\d+)\//)[1] + '.events';
  if (fs.existsSync(f + '-fail')) { console.error('HTTP 502: Bad Gateway'); process.exit(1); }
  if (fs.existsSync(f)) process.stdout.write(fs.readFileSync(f, 'utf8'));
}
else process.exit(1);
EOF
chmod +x "$T/stub/gh"
# The config with pr-ready set to $1, a GitHub handle, a review command and a clean verdict.
uconfig(){
  cat > "$T/config-u.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |
| Worktrees directory | \`$T/wt\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
| \`pr-ready\` | Undraft PRs | \`yes\` | \`$1\` |
EOF
  cat >> "$T/config-u.md" <<'EOF'

## 1. Identity
| Field | Value |
|---|---|
| GitHub handle | `ben` |

## 4. Checks
| Field | Value |
|---|---|
| Local review command | `/desk-review` |
| Clean review verdict | `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0` |
EOF
}
export DESK_CONFIG="$T/config-u.md" DESK_QUEUE="$T/queue-ud.json" DESK_AUTOPILOT_STATE="$T/state-ud"
mkdir -p "$T/state-ud/logs"
q init ud
for k in 1 4 5 6 7 8; do q add "U-$k"; q set "U-$k" state=done "result.pr=70$k"; done
q set-batch spine=U-6
touch "$T/u/707.fail"
readied(){ grep -c "^pr ready $1 --repo acme/widgets" "$T/gh-calls"; }

uconfig no; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-222 AC3 pr-ready no: a clean, green PR stays draft" '[ "$(readied 701)" = 0 ] && [ "$(field U-1 undraft.call)" = "\"person\"" ]'
check "DS-222 AC3 and the ticket needs the person, with undraft #<n> as the action" \
  '[ "$(field U-1 undraft.action)" = "\"undraft #701\"" ] && echo "$out" | grep -q "U-1: DRAFT — PR #701 stays draft: it is clean and green, and config §3 pr-ready is \"no\". Undraft #701"'
uconfig ask; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-222 AC3 pr-ready ask with no batch approval: it stays draft and needs the person" \
  '[ "$(readied 701)" = 0 ] && echo "$out" | grep -q "PR #701 stays draft: .*pr-ready is \"ask\" with no batch approval. Undraft #701"'
check "DS-222 AC4 a verdict for an older head leaves the PR draft" '[ "$(readied 704)" = 0 ] && field U-4 undraft.why | grep -q "not the head bbbbbbbbb"'
check "DS-222 AC5 a conflicted PR stays draft and needs the person, the conflict its reason" \
  '[ "$(readied 705)" = 0 ] && echo "$out" | grep -q "U-5: DRAFT — PR #705 stays draft: it has a merge conflict with its base"'
q set-batch approved.undraft=true; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-222 AC2 pr-ready ask with the batch approval: the PR is marked ready" '[ "$(readied 701)" = 1 ] && echo "$out" | grep -q "undrafted: PR #701 (U-1)"'
check "DS-222 AC2 and one batch-notes line names the ticket, the PR, the head and the approval" \
  '[ "$(grep -c "^- \[U-1\] undrafted #701 at $HEAD_A: §3 pr-ready is ask, batch approval given at Stage 3$" "$T/state-ud/batch-notes.md")" = 1 ]'
check "DS-222 AC4 AC5 a stale verdict and a conflict still stay draft under the approval" '[ "$(readied 704)" = 0 ] && [ "$(readied 705)" = 0 ]'
check "DS-222 AC5 a head GitHub has not checked for conflicts yet stays draft and waits for a later pass" \
  '[ "$(readied 708)" = 0 ] && [ "$(field U-8 undraft.call)" = "\"wait\"" ] && echo "$out" | grep -q "PR #708 (U-8) stays draft for now: GitHub has not yet worked out whether it conflicts with its base (UNKNOWN)"'
check "DS-222 AC6 a feature spine's PR is never undrafted by this step" '[ "$(readied 706)" = 0 ] && [ "$(field U-6 undraft)" = null ] && ! echo "$out" | grep -q "#706 stays draft"'
check "DS-222 AC7 a failed gh pr ready leaves it draft and the pass record holds the error" \
  '[ "$(field U-7 undraft.call)" = "\"failed\"" ] && pass_rec undraft_errors | grep -q "U-7: gh pr ready 707 failed: GraphQL: Something went wrong"'
# #701 goes back to a fresh draft: its record goes too, or the pass reads it as put back by a person.
rm -f "$T/u/707.fail" "$T/u/701.ready"; q set U-1 undraft=null; q set-batch approved.undraft=false
uconfig yes; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-222 AC7 the next pass tries again, and the error is gone from the record" '[ "$(readied 707)" = 1 ] && [ "$(pass_rec undraft_errors)" = "[]" ]'
check "DS-222 AC1 pr-ready yes: a clean, green draft at its head is marked ready, with no batch-notes line" \
  '[ "$(readied 701)" = 1 ] && [ "$(grep -c "undrafted #701" "$T/state-ud/batch-notes.md")" = 1 ]'
check "DS-278 AC1 the undrafted PR gets one comment: why it left draft, on its head" \
  '[ "$(grep -c "^pr comment 701 --repo acme/widgets --body Out of draft: the desk-review verdict posted on this head (.aaaaaaaaaaaa.) is clean" "$T/gh-calls")" = 1 ]'
check "DS-278 AC1 and the comment quotes the verdict" 'grep -q "^> .sha=$HEAD_A p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=1.$" "$T/gh-calls"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-222 a PR already ready is not undrafted again" '[ "$(grep -c "^pr ready" "$T/gh-calls")" = 0 ]'
check "DS-278 AC1 nor commented on again" '[ "$(grep -c "^pr comment" "$T/gh-calls")" = 0 ]'

# ---- DS-314: a PR a person put back to draft is theirs to hold
# The person runs gh pr ready 701 --undo on the PR the pass undrafted above.
rm -f "$T/u/701.ready"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-314 AC1 a PR the pass undrafted and a person put back to draft is not marked ready" \
  '[ "$(readied 701)" = 0 ] && [ "$(field U-1 undraft.call)" = "\"held\"" ] && [ "$(field U-1 undraft.pr)" = 701 ]'
check "DS-314 AC2 and it is put to the person as held, undrafting it the way to release it" \
  'echo "$out" | grep -q "U-1: HELD — PR #701 stays draft: it was put back to draft after the pass undrafted it. Undraft #701 to release it; the merge driver then merges it once it is green (gh pr ready 701 --repo acme/widgets)"'
# DS-1490: its events are read even so, for a reason posted with the redraft (a fix try's); with none it stays held.
check "DS-314 DS-1490 its events are read for a reason posted with the redraft, and with none the pass's own undraft record still holds it" 'grep -q "^api .*/issues/701/events" "$T/gh-calls" && [ "$(field U-1 undraft.call)" = "\"held\"" ]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-314 AC1 a later pass leaves it draft too" '[ "$(readied 701)" = 0 ] && [ "$(field U-1 undraft.call)" = "\"held\"" ]'
# The person undrafts it.
touch "$T/u/701.ready"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-314 AC3 the person's undraft releases the hold, and the pass leaves the PR to the driver" \
  '[ "$(field U-1 undraft.call)" = "\"ready\"" ] && echo "$out" | grep -q "released: PR #701 (U-1) was undrafted by a person" && [ "$(grep -c "^pr ready" "$T/gh-calls")" = 0 ]'
rm -f "$T/u/701.ready"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-314 AC1 put back to draft again, it is held again" '[ "$(field U-1 undraft.call)" = "\"held\"" ]'
# Drafts the pass never undrafted: #709 a person put back to draft (it was opened ready), #710 never
# left draft, and #711's events cannot be read.
for k in 9 10 11; do q add "U-$k"; done
q set U-9 state=done result.pr=709; q set U-10 state=done result.pr=710; q set U-11 state=done result.pr=711
printf '2026-10-28T06:32:27Z\tben\n' > "$T/u/709.events"; touch "$T/u/711.events-fail"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-314 AC1 a draft whose events hold a convert_to_draft is held, naming who and when" \
  '[ "$(readied 709)" = 0 ] && [ "$(field U-9 undraft.call)" = "\"held\"" ] && echo "$out" | grep -q "U-9: HELD — PR #709 stays draft: it was put back to draft by ben at 2026-10-28T06:32:27Z"'
check "DS-314 AC4 a worker's draft nobody put back is undrafted as before" '[ "$(readied 710)" = 1 ] && [ "$(field U-10 undraft.call)" = "\"ready\"" ]'
check "DS-314 a draft whose events cannot be read stays draft until a later pass reads them" \
  '[ "$(readied 711)" = 0 ] && echo "$out" | grep -q "PR #711 (U-11) stays draft for now: its events, which say whether a person put it back to draft, could not be read (HTTP 502: Bad Gateway)"'
# DS-578: #712 is clean and red only on "Review gate". Unlisted, it is a code check; listed in §4
# State checks, it reaches the undraft step, which undrafts the PR as it would a green one.
q add U-12; q set U-12 state=done result.pr=712
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-578 a red check §4 State checks does not name keeps the draft" '[ "$(readied 712)" = 0 ] && [ "$(field U-12 undraft.call)" = "\"checks\"" ]'
printf '| State checks | `Review gate: approval` |\n' >> "$T/config-u.md"
q set U-12 undraft=null; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-578 AC1 a clean draft red only on a §4 State check is undrafted" '[ "$(readied 712)" = 1 ] && [ "$(field U-12 undraft.call)" = "\"ready\"" ]'

# ---- DS-569: a supervised batch's pass admits a held ticket's open blocker in no batch into the batch
# intake.mjs is a fake that records each admit and adds the ticket to this queue, or refuses one
# $T/refuse-<key> names, or one $T/limit-<key> names as real intake does when that ticket's own triage
# stops at a usage limit, or one $T/failed-<key> names as real intake does when a service failed it. It answers --json as intake does. Each held ticket's blockers were read just
# now, so Jira is not read again.
{ cat "$T/config-j.md"; printf '| Jira project | `J` |\n| Person-input labels | `ben-input` |\n'; } > "$T/config-a.md"
CONFIG_WAS=$DESK_CONFIG; export DESK_CONFIG="$T/config-a.md" DESK_QUEUE="$T/queue-a.json" DESK_AUTOPILOT_STATE="$T/state-a"
mkdir -p "$T/state-a/logs" "$T/state-a/triage"; : > "$T/admits-a"
rm -f "$T/desk/bin/intake.mjs"
cat > "$T/desk/bin/intake.mjs" <<EOF
import { appendFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const key = process.argv[3];
const args = process.argv.slice(2).filter((a) => a !== '--json');
appendFileSync('$T/admits-a', args.join(' ') + '\n');
const say = (lines, r) => { console.log(process.argv.includes('--json') ? JSON.stringify({ ran: true, lines, admitted: [], refused: [], limited: [], ...r }) : lines.join('\n')); };
if (existsSync('$T/limit-' + key)) { say(['triage: done ' + key + ' no record (1s)', 'not admitted ' + key + ': triage stopped at the usage limit, which resets at 3pm: run /desk-admit ' + key + ' again once the limit lifts', 'summary: 0 of 1 admitted, 1 not admitted (1s)'], { refused: [key], limited: [key] }); process.exit(11); }
if (existsSync('$T/failed-' + key)) { say(['triage: done ' + key + ' no record (1s)', 'not admitted ' + key + ': triage failed: claude exited 1: fix it and run /desk-admit ' + key + ' again', 'summary: 0 of 1 admitted, 1 not admitted (1s)'], { refused: [key], failed: [key] }); process.exit(11); }
if (existsSync('$T/refuse-' + key)) { say(['triage: done ' + key + ' lane C (1s)', 'not admitted ' + key + ': lane C: needs a plan', 'summary: 0 of 1 admitted, 1 not admitted (1s)'], { refused: [key] }); process.exit(11); }
execFileSync('node', ['$B/queue.mjs', 'add', key], { stdio: 'ignore' });
say(['admitted ' + key + ' by pass into batch a (lane A, S)'], { admitted: [key] });
EOF
printf '#!/bin/sh\ncase "$*" in\n  "pr list "*) echo "[]" ;;\n  *) exit 1 ;;\nesac\n' > "$T/stub/gh"; chmod +x "$T/stub/gh"
q init a; q set-batch supervised=true
held_on(){ q add "$1"; q set "$1" state=parked held_by="$2" held_outside="$2" outside_blockers_read=2099-01-01T00:00:00.000Z "park={\"question\":\"held by orchestrator: blocked by $2 — starts once their PRs merge\"}"
  printf '{"epic":null,"blockers":[{"key":"%s","category":"%s"%s}]}\n' "$2" "$3" "${4:-}" > "$T/state-a/triage/$1.json"; }
held_on J-60 J-61 new
held_on J-64 J-65 new ',"labels":["ben-input"]'
held_on J-66 J-67 'done'
held_on J-68 X-69 indeterminate
held_on J-70 J-71 new
held_on J-72 J-73 new ',"updated":"2026-11-01T00:00:00.000+0000"'; touch "$T/refuse-J-73"
# J-70's held item is put off on the inputs needs-you keys it to now.
node -e 'import(process.argv[1]).then((m) => { const off = (t, b, cat) => console.log(JSON.stringify(m.putOffEntry({ question: `${t} held`, ticket: t, cause: "held", subject: "",
  inputs: { ticket: t, need: `held by ${b} (${cat}, in no batch), outside this batch`, blockers: `${b}:${cat === "to do" ? "new" : "indeterminate"}@none` } })));
  off("J-70", "J-71", "to do"); })' "$B/not-now.mjs" > "$T/state-a/not-now.jsonl"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-569 AC1 the held ticket's open blocker in no batch is admitted to its batch, and its hold is an ordinary one" \
  'grep -qx "admit J-61 --by pass --assign no" "$T/admits-a" && [ "$(field J-61 state)" != null ] && [ "$(field J-60 held_by)" = "\"J-61\"" ] && [ "$(field J-60 held_outside)" = null ] && [ "$(field J-60 outside_blockers)" = "[]" ] && echo "$out" | grep -q "outside blockers: J-61, holding J-60, admitted to this batch"'
check "DS-569 AC2 a blocker that is the person's step is not admitted, and its ticket stays held outside" \
  '! grep -q "J-65" "$T/admits-a" && [ "$(field J-65 state)" = null ] && [ "$(field J-64 held_outside)" = "\"J-65\"" ]'
check "DS-569 AC3 a Done blocker admits nothing, and the held ticket is released to start" \
  '! grep -q "J-67" "$T/admits-a" && [ "$(field J-66 state)" = "\"triaged\"" ] && [ "$(field J-66 held_by)" = null ]'
check "DS-569 a blocker in another Jira project is not admitted" '! grep -q "X-69" "$T/admits-a"'
check "DS-1114 AC1 a held ticket the person put off still has its outside blocker admitted" \
  'grep -qx "admit J-71 --by pass --assign no" "$T/admits-a" && [ "$(field J-70 held_outside)" = null ]'
check "DS-569 a blocker intake refuses is said with its reason, and the ticket stays held outside, tried at the blocker's updated time" \
  'grep -qx "admit J-73 --by pass --assign no" "$T/admits-a" && [ "$(field J-72 held_outside)" = "\"J-73\"" ] && [ "$(field J-72 outside_admit_tried | jq -c .)" = "{\"J-73\":\"2026-11-01T00:00:00.000+0000\"}" ] && echo "$out" | grep -qF "outside blockers: J-73, holding J-72, not admitted to this batch (not admitted J-73: lane C: needs a plan): admit it with /desk-admit J-73"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1114 AC3 a refused blocker unchanged in Jira is not tried again on the next pass" '[ "$(grep -c "J-73" "$T/admits-a")" = 1 ] && [ "$(wc -l < "$T/admits-a" | tr -d " ")" = 3 ]'
# The blocker changes in Jira: the read of J-72's blockers records J-73's new updated time.
printf '{"epic":null,"blockers":[{"key":"J-73","category":"new","updated":"2026-11-02T00:00:00.000+0000"}]}\n' > "$T/state-a/triage/J-72.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1114 AC2 a refused blocker whose Jira updated time changed is tried again" \
  '[ "$(grep -c "J-73" "$T/admits-a")" = 2 ] && [ "$(field J-72 outside_admit_tried | jq -c .)" = "{\"J-73\":\"2026-11-02T00:00:00.000+0000\"}" ]'
# A queue from before the field held times keeps it as a pipe list: tried once more, then spent.
q set J-72 outside_admit_tried=J-73
out=$(node "$B/pass.mjs" 2>&1); out=$(node "$B/pass.mjs" 2>&1)
check "DS-1114 a legacy pipe-list try is re-armed once, then recorded at the blocker's updated time" \
  '[ "$(grep -c "J-73" "$T/admits-a")" = 3 ] && [ "$(field J-72 outside_admit_tried | jq -c .)" = "{\"J-73\":\"2026-11-02T00:00:00.000+0000\"}" ]'
held_on J-74 J-75 new
out=$(DESK_BATCH=a node "$B/pass.mjs" 2>&1)
check "DS-569 in a named batch the blocker is admitted into that batch" 'grep -qx "admit J-75 --by pass --assign no --into a" "$T/admits-a" && [ "$(field J-74 held_outside)" = null ]'
held_on J-78 J-79 new; touch "$T/limit-J-79"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-569 a blocker whose triage a usage limit cut off is not counted as tried" '[ "$(field J-78 outside_admit_tried)" = null ] && [ "$(field J-79 state)" = null ]'
rm -f "$T/limit-J-79"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-569 once the limit lifts, the next pass admits it" '[ "$(grep -c "^admit J-79 " "$T/admits-a")" = 2 ] && [ "$(field J-79 state)" != null ]'
q set-batch supervised=false; held_on J-76 J-77 new
out=$(node "$B/pass.mjs" 2>&1)
check "DS-569 a batch the supervisor does not run admits nothing" '! grep -q "J-77" "$T/admits-a" && [ "$(field J-76 held_outside)" = "\"J-77\"" ]'

# ---- #1591: the free-slot admit (candidates.mjs admitRun) runs intake.mjs admit unattended, so it answers
# jira-assign-self's ask with --assign no. Its unassigned search finds J-95, which has both sections, no PR
# and no commit on origin/main; an empty supervised batch has the slot. The same fake intake records it.
{ cat "$T/config-a.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Propose candidates for a free slot | `off` | `on` |\n| Admit candidates for a free slot | `off` | `on` |\n'; } > "$T/config-fs.md"
export DESK_CONFIG="$T/config-fs.md" DESK_QUEUE="$T/queue-fs.json" DESK_AUTOPILOT_STATE="$T/state-fs"
mkdir -p "$T/state-fs/logs" "$T/jira-fs"; : > "$T/admits-a"; cp "$T/stub/desk-jira" "$T/desk-jira.was"
printf '{"key":"J-95","fields":{"summary":"Fix the widget total","issuetype":{"name":"Bug"},"status":{"statusCategory":{"key":"new"}},"issuelinks":[],"description":"## Acceptance criteria\\n1. The total is right.\\n\\n## Design\\nNo UI."}}\n' > "$T/jira-fs/J-95.json"
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
[ "\$1" = get ] && exec cat "$T/jira-fs/\$2.json"
case "\$2" in *"assignee is EMPTY"*) printf '{"issues":[%s]}\n' "\$(cat "$T/jira-fs/J-95.json")" ;; *) echo '{"issues":[]}' ;; esac
EOF
chmod +x "$T/stub/desk-jira"; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
q init fs; q set-batch supervised=true
AT=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
out=$(DESK_PASS_AT="$AT" node "$B/pass.mjs" 2>&1)
check "#1591 the free-slot admit of an unassigned candidate answers jira-assign-self with --assign no" \
  'grep -qx "admit J-95 --by pass --assign no" "$T/admits-a" && echo "$out" | grep -q "free slot: admitted J-95"'
# The supervisor's timer on an idle batch counts from the time it started the pass, so the reads are stamped with it.
check "DS-1237 the free-slot listing and admit are stamped with the time the supervisor started the pass" \
  '[ "$(jq -r .at "$T/state-fs/candidates.json")" = "$AT" ] && [ "$(jq -r .at "$T/state-fs/candidate-admit.json")" = "$AT" ]'
# DS-1704 AC3: an admit a service failed (intake's `failed`) stops the run and does not pass the ticket over.
export DESK_QUEUE="$T/queue-fs2.json" DESK_AUTOPILOT_STATE="$T/state-fs2"; mkdir -p "$T/state-fs2/logs"; touch "$T/failed-J-95"
q init fs2; q set-batch supervised=true
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1704 AC3 an admit a service failed stops the free-slot run and leaves the ticket to try again" \
  'echo "$out" | grep -q "free slot: admitted nothing: the admit of J-95 met a usage limit or a service error" && [ "$(jq -c .passed_over "$T/state-fs2/candidate-admit.json")" = "{}" ]'
rm -f "$T/failed-J-95"
git -C "$T/repo" update-ref -d refs/remotes/origin/main; mv "$T/desk-jira.was" "$T/stub/desk-jira"
export DESK_CONFIG="$CONFIG_WAS"

# ---- DS-415: evidence runs that failed the same way on three drafts start one fix, not three items
# The fake gh: #801-#803 are clean, green drafts with two screenshot cells and an evidence block. Each
# one's recorded run (9<n>) failed, and its log has the same error with its own run id, time and SHA.
# A run the pass starts again is 77<n>, still running. intake.mjs is a fake that records what it admits.
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
const fields = a[a.indexOf('--json') + 1] ?? '';
const green = [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const verdict = '<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=$HEAD_A p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=1 -->\n**clean**';
const body = 'Before | After\n_drag a-before.png_ | _drag a-after.png_\n\n\`\`\`evidence\na-before.png | before | /x | 1280\n\`\`\`\n';
if (a[0] === 'pr' && a[1] === 'view' && fields.startsWith('state,')) console.log(JSON.stringify({ state: 'OPEN', url: 'https://github.com/acme/widgets/pull/' + a[2], isDraft: true, mergeable: 'MERGEABLE', statusCheckRollup: green }));
else if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify({ headRefOid: '$HEAD_A', mergeable: 'MERGEABLE', mergeStateStatus: 'DRAFT', body, reviews: [{ author: { login: 'ben' }, body: verdict }], statusCheckRollup: green }));
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else if (a[0] === 'api') { /* no convert_to_draft events */ }
else if (a[0] === 'run' && a[1] === 'view' && a.includes('--log-failed')) {
  const id = a[2], sha = id + 'abcdef0';
  console.log(['evidence\tShoot\t2026-11-01T19:29:0' + id.slice(-1) + '.1Z node scripts/evidence.mjs', 'evidence\tShoot\t2026-11-01T19:29:1' + id.slice(-1) + '.1Z Error: did not set a _vercel_jwt cookie for the bypass secret (run ' + id + '00000, ' + sha + ')', 'evidence\tShoot\t2026-11-01T19:29:2' + id.slice(-1) + '.1Z ##[error]Process completed with exit code 1.'].join('\n'));
}
else if (a[0] === 'run' && a[1] === 'view') console.log(JSON.stringify(a[2].startsWith('77') ? { status: 'in_progress', conclusion: null } : { status: 'completed', conclusion: 'failure' }));
else if (a[0] === 'workflow' && a[1] === 'run' && fs.existsSync('$T/wf-refuse-' + a[a.length - 1].replace('pr=', ''))) { console.error('HTTP 502: Bad Gateway'); process.exit(1); }
else if (a[0] === 'workflow' && a[1] === 'run') console.log('https://github.com/acme/widgets/actions/runs/77' + a[a.length - 1].replace('pr=', ''));
else process.exit(1);
EOF
cat > "$T/desk/bin/intake.mjs" <<EOF
import { appendFileSync, existsSync } from 'node:fs';
appendFileSync('$T/admits', process.argv.slice(2).join(' ') + '\n');
if (existsSync('$T/admit-refuse')) { console.log('triage: done ' + process.argv[3] + ' lane A (1s)\nnot admitted ' + process.argv[3] + ': batch ev is run by a session, not the supervisor\nsummary: 0 of 1 admitted, 1 not admitted (1s)'); process.exit(1); }
console.log('admitted ' + process.argv[3]);
EOF
uconfig yes; printf '| Evidence workflow | `pr-evidence.yml` |\n' >> "$T/config-u.md"
export DESK_QUEUE="$T/queue-ev.json" DESK_AUTOPILOT_STATE="$T/state-ev"
mkdir -p "$T/state-ev/logs" "$T/state-ev/evidence-runs"; : > "$T/admits"
q init ev
for n in 801 802 803; do
  q add "E-$n"; q set "E-$n" state=done "result.pr=$n"
  printf '{"workflow":"pr-evidence.yml","runId":"9%s","url":"https://github.com/acme/widgets/actions/runs/9%s","at":"2026-11-01T19:28:00Z","cells":2}\n' "$n" "$n" > "$T/state-ev/evidence-runs/$n-$HEAD_A.json"
done
: > "$T/gh-calls"; touch "$T/admit-refuse"; out=$(node "$B/pass.mjs" 2>&1)
fixkey=$(node -e 'const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Object.values(f).map((r) => r.fix).join(" "))' "$T/state-ev/evidence-runs/fixes.json" 2>/dev/null)
check "DS-415 AC2 three drafts failing the same way file one fix and try to admit it" \
  '[ "$(echo "$fixkey" | wc -w | tr -d " ")" = 1 ] && [ "$(wc -l < "$T/admits" | tr -d " ")" = 1 ] && grep -q "^admit $fixkey --by evidence --assign no$" "$T/admits" && [ -f "$T/state-ev/tickets/$fixkey.md" ]'
check "DS-415 AC2 its ticket names the run and the error line" 'grep -q "Error: did not set a _vercel_jwt cookie for the bypass secret" "$T/state-ev/tickets/$fixkey.md" && grep -q "#801 (E-801), #802 (E-802), #803 (E-803)" "$T/state-ev/tickets/$fixkey.md"'
check "DS-415 a fix the batch refuses is one item, on the lowest PR, naming the others, not one per PR" \
  '[ "$(field E-801 undraft.call)" = "\"person\"" ] && [ "$(field E-802 undraft.call)" = "\"evidence-fix\"" ] && [ "$(field E-803 undraft.call)" = "\"evidence-fix\"" ] && [ "$(echo "$out" | grep -c "DRAFT — PR #80")" = 1 ] && echo "$out" | grep "DRAFT — PR #801" | grep -q "/desk-admit $fixkey. PR(s) #802, #803 fail the same way"'
check "a refused fix keeps the refusal's reason, not the summary line after it" \
  'echo "$out" | grep -q "but it was not admitted (not admitted $fixkey: batch ev is run by a session, not the supervisor)" && ! echo "$out" | grep -q "summary: 0 of 1"'
rm -f "$T/admit-refuse"; : > "$T/gh-calls"; : > "$T/admits"; out=$(node "$B/pass.mjs" 2>&1)
q add "$fixkey"
check "DS-415 AC1 AC2 once the fix is admitted, each PR waits on it, and none goes to the person" \
  'grep -q "^admit $fixkey --by evidence --assign no$" "$T/admits" && for n in 801 802 803; do [ "$(field E-$n undraft.call)" = "\"evidence-fix\"" ] || exit 1; done; ! echo "$out" | grep -q "DRAFT — PR #80"'
check "DS-415 AC1 the run's log was read once per run" '[ "$(grep -c "^run view 9801 .*--log-failed" "$T/gh-calls")" = 1 ]'
: > "$T/gh-calls"; : > "$T/admits"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-415 AC2 the next pass files no other fix, and the PRs still wait" \
  '[ ! -s "$T/admits" ] && [ "$(field E-801 undraft.call)" = "\"evidence-fix\"" ] && ! grep -q "^workflow run" "$T/gh-calls"'
q set "$fixkey" state=done result.pr=900 merged_at=2026-11-02T10:00:00Z
: > "$T/gh-calls"; touch "$T/wf-refuse-803"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-415 AC3 once the fix merged, the evidence workflow is started again on each waiting PR" \
  'for n in 801 802 803; do grep -q "^workflow run pr-evidence.yml --repo acme/widgets --ref main -f pr=$n$" "$T/gh-calls" || exit 1; done; for n in 801 802; do [ "$(field E-$n undraft.call)" = "\"evidence\"" ] || exit 1; done'
rm -f "$T/wf-refuse-803"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-415 AC3 and the next pass waits on those runs, starting none again" \
  '! grep -q "^workflow run pr-evidence.yml .* -f pr=80[12]$" "$T/gh-calls" && [ "$(field E-801 undraft.call)" = "\"wait\"" ]'
check "DS-415 a run GitHub refused to start again is started at the next pass, not read as failing after the fix" \
  'grep -q "^workflow run pr-evidence.yml --repo acme/widgets --ref main -f pr=803$" "$T/gh-calls" && [ "$(field E-803 undraft.call)" = "\"evidence\"" ]'

# ---- A batch on its own base: the evidence workflow runs from §0 Default branch, not the base --------
# The base goes straight onto the queue: set-batch asks origin for it, and this repo has no origin.
export DESK_QUEUE="$T/queue-eb.json" DESK_AUTOPILOT_STATE="$T/state-eb"
mkdir -p "$T/state-eb/logs" "$T/state-eb/evidence-runs"; : > "$T/admits"
q init eb; q add E-804; q set E-804 state=done result.pr=804
q add E-805; q set E-805 state=done result.pr=805
printf '{"workflow":"pr-evidence.yml","runId":"9805","url":"https://github.com/acme/widgets/actions/runs/9805","at":"2026-11-01T19:28:00Z","cells":2}\n' > "$T/state-eb/evidence-runs/805-$HEAD_A.json"
node -e 'const fs = require("fs"), f = process.argv[1], q = JSON.parse(fs.readFileSync(f, "utf8")); q.base = "feat/x"; fs.writeFileSync(f, JSON.stringify(q))' "$DESK_QUEUE"
: > "$T/gh-calls"; out=$(AUTOPILOT_DRY_RUN=1 node "$B/pass.mjs" 2>&1)
check "DS-373 AC1 a dry-run pass on a batch base prints the dispatch with --ref the default branch" \
  'echo "$out" | grep -q "would run \`gh workflow run pr-evidence.yml --repo acme/widgets --ref main -f pr=804\`" && ! grep -q "^workflow run" "$T/gh-calls"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-373 AC1 the pass starts it there too" \
  'grep -q "^workflow run pr-evidence.yml --repo acme/widgets --ref main -f pr=804$" "$T/gh-calls" && ! grep -q "^workflow run .*--ref feat/x" "$T/gh-calls"'
ebfix=$(node -e 'const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Object.values(f).map((r) => r.fix).join(" "))' "$T/state-eb/evidence-runs/fixes.json" 2>/dev/null)
check "DS-373 the fix ticket for a failed run reproduces it where the pass runs it" \
  'grep -qF -- "--ref main -f pr=805" "$T/state-eb/tickets/$ebfix.md" && ! grep -q "feat/x" "$T/state-eb/tickets/$ebfix.md"'

# ---- DS-854: with Jira, the fix ticket's body is sent from the batch state dir, which desk-jira accepts
# The fake desk-jira applies desk-jira's path check to the body, with $DESK_STATE as the only allowed
# root ($T is itself a temp dir, which the real check would also allow). $T/jira-refuse refuses it anyway,
# and $T/jira-lint refuses it as a lint block does, with findings above a last line naming no file.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira-calls"
[ "\$1" = create ] || exit 0
if [ -f "$T/jira-lint" ]; then printf 'desk-jira: not created: the ticket has blocking findings (ticket-template.md):\nERROR  Acceptance criteria: none found\nFix the body, or pass --no-lint to file it as it is\n' >&2; exit 1; fi
real=\$(cd "\$(dirname "\$4")" && pwd -P)/\$(basename "\$4")
st=\$(cd "\${DESK_STATE:-/nonexistent}" 2>/dev/null && pwd -P)
if [ ! -f "$T/jira-refuse" ] && [ -n "\$st" ]; then case "\$real" in "\$st"/*) echo "created J-900"; exit 0 ;; esac; fi
echo "desk-jira: refusing to send \$4 (\$real): a body, field=@file or attachment must be inside this repo's worktree (none here), \\\$DESK_STATE or a temp dir (\\\$TMPDIR, /tmp)" >&2; exit 1
EOF
chmod +x "$T/stub/desk-jira"
jconfig(){
  uconfig yes
  awk -v g="$1" '{ print } /^\| `pr-ready`/ { print "| `jira-create` | File tickets | `yes` | `" g "` |" }' "$T/config-u.md" > "$T/config-ej.md"
  printf '| Evidence workflow | `pr-evidence.yml` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `[A-Z]+-[0-9]+` |\n' >> "$T/config-ej.md"
}
export DESK_CONFIG="$T/config-ej.md" DESK_QUEUE="$T/queue-ej.json" DESK_AUTOPILOT_STATE="$T/state-ej"
mkdir -p "$T/state-ej/logs" "$T/state-ej/evidence-runs"; : > "$T/admits"; : > "$T/jira-calls"
q init ej; q add E-806; q set E-806 state=done result.pr=806
printf '{"workflow":"pr-evidence.yml","runId":"9806","url":"https://github.com/acme/widgets/actions/runs/9806","at":"2026-11-01T19:28:00Z","cells":2}\n' > "$T/state-ej/evidence-runs/806-$HEAD_A.json"
bodies(){ find "$T/state-ej/evidence-runs" -name 'fix-*.md' | wc -l | tr -d ' '; }
jconfig ask; out=$(node "$B/pass.mjs" 2>&1)
check "DS-854 AC2 jira-create ask: no ticket is created and the item names the setting" \
  '! grep -q "^create " "$T/jira-calls" && [ "$(field E-806 undraft.call)" = "\"person\"" ] && field E-806 undraft.why | grep -q "jira-create.* to be .*yes.* (it is .*ask"'
jconfig yes; touch "$T/jira-refuse"; out=$(node "$B/pass.mjs" 2>&1)
body=$(find "$T/state-ej/evidence-runs" -name 'fix-*.md')
check "DS-854 AC3 a refused create is quoted with the body file's real path, its id included" \
  '[ "$(bodies)" = 1 ] && echo "$out" | grep -qF "refusing to send $body" && field E-806 undraft.why | grep -qF "$(basename "$body")"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-854 AC4 the next refused try reuses the body file rather than leaving another" '[ "$(bodies)" = 1 ] && [ "$(grep -c "^create " "$T/jira-calls")" = 2 ]'
rm -f "$T/jira-refuse"; touch "$T/jira-lint"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-854 AC3 a refusal whose last line names no file still quotes its findings and the body file's path" \
  'field E-806 undraft.why | grep -qF "Acceptance criteria: none found" && field E-806 undraft.why | grep -qF "its body is $body"'
rm -f "$T/jira-lint"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-854 AC1 desk-jira accepts the body from the batch state dir and the fix is admitted" \
  'grep -q "^admit J-900 --by evidence --assign no$" "$T/admits" && echo "$out" | grep -q "evidence: filed J-900 .*admitted to the batch" && [ "$(field E-806 undraft.call)" = "\"evidence-fix\"" ] && ! echo "$out" | grep -q "DRAFT — PR #806"'
check "DS-854 AC4 and once filed, the body file is removed" '[ "$(bodies)" = 0 ]'

# ---- DS-1216: a tracker ticket whose PR merged outside the merge driver goes to Done on the next pass
# DD-1's PR was merged by hand: the pass reads it merged. DD-2's was merged by a session relaying the merge
# line, which recorded it (queue.mjs merged --by "session …"). DD-3's was the merge driver's, which has
# already moved it to Done (merge-driver.sh close_merged), so the step only reads it Done. DD-5 has another PR still open on its key, until it merges. The fake desk-jira
# logs each call: a ticket is In Progress until its transition to Done (id 31) is made.
MC=abcdef0123456789abcdef0123456789abcdef01
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$*" in
  "pr view 91"[0-9]" "*) n=\$(echo "\$*" | cut -d' ' -f3); echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/'"\$n"'","mergedAt":"2026-12-01T02:48:00Z","mergeCommit":{"oid":"$MC"},"statusCheckRollup":[]}' ;;
  "pr list "*"--search"*|"pr list "*"--author"*) echo 'GraphQL: API rate limit exceeded for search' >&2; exit 1 ;;
  "pr list "*"--state open --limit "*) echo "\$*" >> "$T/dd-open-lists"; tl='{"number":930,"title":"fix: tidy the docs","headRefName":"fix/tidy","baseRefName":"main","body":"<!-- desk-pr: body -->","createdAt":"2026-11-30T10:00:00Z","author":{"login":"ben"}}'
    if [ -f "$T/dd5-open" ]; then echo '[{"number":925,"title":"fix(x): DD-5 the rest","headRefName":"fix/DD-5-rest","baseRefName":"main","author":{"login":"ben"}},'"\$tl"']'; else echo '['"\$tl"']'; fi ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/dd-calls"
case "\$1" in
  comments) [ -f "$T/dd-said-\$2" ] && cat "$T/dd-said-\$2"; exit 0 ;;
  comment) echo "\$3" > "$T/dd-said-\$2" ;;
  get) [ -f "$T/dd-done-\$2" ] && s=Done || s="In Progress"; printf '{"key":"%s","fields":{"status":{"name":"%s"}}}\n' "\$2" "\$s" ;;
  transitions) printf '21\tStart review\t-> In Review\n31\tClose\t-> Done\n' ;;
  transition) touch "$T/dd-done-\$2"; echo "\$2 -> Done" ;;
  search) echo '{"issues":[]}' ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh" "$T/stub/desk-jira"
ddconfig(){
  sed -e '/^## 4\. Tracker/,$d' -e "s#^\(| \`pr-images\` .*\)\$#\1\\
| \`jira-comment\` | Comment | \`yes\` | \`yes\` |\\
| \`jira-close-own-merged\` | Done on merge | \`yes\` | \`$1\` |#" "$T/config.md" > "$T/config-dd.md"
  printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `DD-[0-9]+` |\n| Done state | `Done` |\n' >> "$T/config-dd.md"
  # A GitHub handle, so the ticketless step reads the open PRs in the same pass as the Done steps.
  printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `ben` |\n' >> "$T/config-dd.md"
}
ddconfig yes
export DESK_CONFIG="$T/config-dd.md" DESK_QUEUE="$T/queue-dd.json" DESK_AUTOPILOT_STATE="$T/state-dd"
mkdir -p "$T/state-dd/logs"; : > "$T/dd-calls"; : > "$T/dd-open-lists"; touch "$T/dd5-open"; q init dd
for k in 1 2 3 5; do q add "DD-$k"; q set "DD-$k" state=done "result.pr=91$k"; done
q merged DD-2 2026-12-01T02:48:00Z --pr 912 --by "session orchestrator"
q merged DD-3 2026-12-01T02:48:00Z --pr 913 --by "merge-driver acme__widgets"
touch "$T/dd-done-DD-3"
check "DS-1216 a merge a session records owes the Done step, and so does the merge driver's" '[ "$(field DD-2 tracker_done)" = "\"due\"" ] && [ "$(field DD-3 tracker_done)" = "\"due\"" ]'
# DD-6's first PR was the driver's, merged while its second was open; the second is merged by a session.
q add DD-6; q set DD-6 state=done result.pr=916
q merged DD-6 2026-12-01T02:40:00Z --pr 916 --by "merge-driver acme__widgets"
q merged DD-6 2026-12-01T03:10:00Z --pr 926 --by "session orchestrator"
check "DS-1216 a later merge outside the driver, after the driver merged the first PR, owes the Done step" '[ "$(field DD-6 tracker_done)" = "\"due\"" ] && [ "$(field DD-6 merge.pr)" = 926 ]'
# DD-7 was reworked after the driver merged its first PR (907): its later PR, 917, is merged by hand, which
# only the pass sees on GitHub. It keeps the first merged_at.
q add DD-7; q merged DD-7 2026-12-01T01:00:00Z --pr 907 --by "merge-driver acme__widgets"; q set DD-7 state=done result.pr=917
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1216 AC1/AC3 a hand-merged tracker ticket is moved to Done on the next pass, with a comment naming the PR and merge commit" \
  'grep -qx "transition DD-1 31" "$T/dd-calls" && grep -qF "PR #911 merged: https://github.com/acme/widgets/pull/911, merge commit $MC" "$T/dd-said-DD-1" && echo "$out" | grep -qF "DD-1 PR #911 merged → tracker: moved it from In Progress to Done, and commented the PR and merge commit (§3 jira-close-own-merged)" && [ "$(field DD-1 tracker_done)" != "\"due\"" ] || { echo "     calls: $(tr "\n" "," < "$T/dd-calls") said: $(cat "$T/dd-said-DD-1" 2>/dev/null)"; false; }'
check "DS-1216 AC1/AC3 so is one whose merge a session relayed" 'grep -qx "transition DD-2 31" "$T/dd-calls" && grep -qF "PR #912 merged" "$T/dd-said-DD-2"'
check "DS-1216 and so is one whose last PR a session merged after the driver merged its first" 'grep -qx "transition DD-6 31" "$T/dd-calls" && grep -qF "PR #926 merged" "$T/dd-said-DD-6"'
check "DS-1216 and one whose later PR was merged by hand after a rework, seen only by the pass" 'grep -qx "transition DD-7 31" "$T/dd-calls" && grep -qF "PR #917 merged: https://github.com/acme/widgets/pull/917, merge commit $MC" "$T/dd-said-DD-7" && [ "$(field DD-7 merged_at)" = "\"2026-12-01T01:00:00.000Z\"" ]'
check "DS-1216 the merge driver's merge, which it already moved, is read Done: no move and no comment" 'grep -q "^get DD-3" "$T/dd-calls" && ! grep -qE "^(transitions|transition|comment|comments) DD-3" "$T/dd-calls" && echo "$out" | grep -qF "DD-3: PR #913 merged, already Done" && [ "$(field DD-3 tracker_done)" != "\"due\"" ]'
check "DS-1216 a ticket with another PR open on its key is not moved, and stays due" '! grep -q "^transition DD-5" "$T/dd-calls" && echo "$out" | grep -qF "DD-5: PR #915 merged, left in In Progress: #925 still open on the key" && [ "$(field DD-5 tracker_done)" = "\"due\"" ]'
check "DS-1216 a moved ticket's linked GitHub issues are closed as the driver closes them" 'echo "$out" | grep -q "^DD-1 linked-issues"'
check "DS-1334 AC5 the tickets' Done steps and the ticketless step share one open-PR list, with no search" \
  '[ "$(wc -l < "$T/dd-open-lists" | tr -d " ")" = 1 ] && [ "$(bfield ticketless_prs.0.pr)" = 930 ] && [ "$(bfield ticketless_prs.length)" = 1 ] && ! grep -qE -- "--search|--author" "$T/dd-open-lists"'
# The open-PR list is kept for LIST_MS (pass/pr-lists.mjs): the next pass past it reads it again.
rm -f "$T/dd5-open"; find "$T" -type d -name pr-lists -prune -exec rm -rf {} +; : > "$T/dd-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1216 once no other PR is open on its key, the next pass moves it" 'grep -qx "transition DD-5 31" "$T/dd-calls" && [ "$(field DD-5 tracker_done)" != "\"due\"" ]'
check "DS-1216 and makes no Done step again for those already moved" '! grep -qE "^(transition|comment|transitions) DD-[12]" "$T/dd-calls" && [ "$(field DD-2 tracker_done)" != "\"due\"" ]'
# AC2: §3 jira-close-own-merged is not yes, so the move is the person's: one needs-you item naming it.
ddconfig ask; q add DD-4; q set DD-4 state=done result.pr=914; : > "$T/dd-calls"
# DD-8 was merged by the driver, which left it where it was under the same row (merge-driver.sh close_merged).
q add DD-8; q set DD-8 state=done result.pr=918; q merged DD-8 2026-12-01T02:48:00Z --pr 918 --by "merge-driver acme__widgets"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1216 AC2 a ticket the pass may not move goes to needs-you as one item naming the transition" \
  '! grep -q "^transition DD-4" "$T/dd-calls" && [ "$(jq "[.asks[] | select(.text | contains(\"desk-jira transition DD-4\"))] | length" "$T/state-dd/asks.json")" = 1 ] && echo "$out" | grep -qF "DD-4: PR #914 merged, and DD-4 is still In Progress: config §3 jira-close-own-merged is \"ask\": move it to Done with desk-jira transition DD-4"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1216 AC2 so does one the merge driver merged and left where it was" '! grep -q "^transition DD-8" "$T/dd-calls" && [ "$(jq "[.asks[] | select(.text | contains(\"desk-jira transition DD-8\"))] | length" "$T/state-dd/asks.json")" = 1 ]'
check "DS-1216 AC2 and it is asked once: the step is no longer due" '[ "$(field DD-4 tracker_done)" != "\"due\"" ] && [ "$(jq "[.asks[] | select(.text | contains(\"DD-4\"))] | length" "$T/state-dd/asks.json")" = 1 ]'

# ---- a ticket whose worker finished with no PR because the default branch already has the fix
# FX-1's DONE names no PR of its own, its ticket is To Do, and PR #3010, merged into main, has the fix.
# FX-2 names an open PR. FX-3 finished with no PR for another reason, and FX-4 parked.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$*" in
  "pr view 3010 "*) echo '{"state":"MERGED","url":"https://github.com/acme/widgets/pull/3010","baseRefName":"main","mergedAt":"2026-12-25T02:48:00Z","mergeCommit":{"oid":"$MC"},"statusCheckRollup":[]}' ;;
  "pr view 3011 "*) echo '{"state":"OPEN","url":"https://github.com/acme/widgets/pull/3011","baseRefName":"main","statusCheckRollup":[]}' ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/fx-calls"
case "\$1" in
  comment) echo "\$3" > "$T/fx-said-\$2" ;;
  get) [ -f "$T/fx-done-\$2" ] && s=Done || s="To Do"; printf '{"key":"%s","fields":{"status":{"name":"%s"}}}\n' "\$2" "\$s" ;;
  transitions) printf '11\tTo Do\t-> To Do\n31\tDone\t-> Done\n' ;;
  transition) touch "$T/fx-done-\$2" ;;
  search) echo '{"issues":[]}' ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh" "$T/stub/desk-jira"
fxconfig(){
  ddconfig no
  sed -e "s#^\(| \`jira-comment\` .*\)\$#\1\\
| \`jira-close\` | Close any other way | \`yes\` | \`$1\` |#" -e 's/DD-\[0-9\]/FX-[0-9]/' "$T/config-dd.md" > "$T/config-fx.md"
}
fxrun(){ q add "$1"; q set "$1" state=running session_id=gone lane=A "branch=fix/$1"; { say "$2"; result_event; } > "$T/state-fx/logs/$1.log"; }
fxconfig yes
export DESK_CONFIG="$T/config-fx.md" DESK_QUEUE="$T/queue-fx.json" DESK_AUTOPILOT_STATE="$T/state-fx"
mkdir -p "$T/state-fx/logs"; : > "$T/fx-calls"; q init fx
fxrun FX-1 "AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#3010"
fxrun FX-2 "AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#3011"
fxrun FX-3 "AUTOPILOT_DONE: pr=none jira=To Do"
fxrun FX-4 "AUTOPILOT_PARK: which colour?"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1976 AC1/AC2/AC5 the DS-1947 outcome is moved to Done under jira-close, with a comment naming the fixing PR" \
  '[ "$(field FX-1 state)" = "\"done\"" ] && grep -qx "transition FX-1 31" "$T/fx-calls" && grep -qF "Already fixed by PR #3010: https://github.com/acme/widgets/pull/3010, merge commit $MC" "$T/fx-said-FX-1" && echo "$out" | grep -qF "FX-1 already fixed by PR #3010 → tracker: moved it from To Do to Done, and commented what fixed it (§3 jira-close)" || { echo "     calls: $(tr "\n" "," < "$T/fx-calls")"; false; }'
check "DS-1976 one whose named PR has not merged is not moved, and is put to the person" \
  '! grep -qE "^(transition|comment) FX-2" "$T/fx-calls" && [ "$(jq "[.asks[] | select(.text | contains(\"already fixed by PR #3011, but PR #3011 is open, not merged\"))] | length" "$T/state-fx/asks.json")" = 1 ]'
check "DS-1976 AC4 a no-PR finish naming no fix, and a parked ticket, are not moved" '[ "$(field FX-3 state)" = "\"done\"" ] && [ "$(field FX-4 state)" = "\"parked\"" ] && ! grep -qE "^(transition|comment) FX-[34]" "$T/fx-calls"'
: > "$T/fx-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1976 and the next pass makes no step again" '! grep -qE "^(transition|comment) FX-" "$T/fx-calls"'
fxsha=$(git -C "$T/repo" rev-parse main); git clone -q --bare "$T/repo" "$T/fx-origin.git"; git -C "$T/repo" remote add origin "$T/fx-origin.git"
fxrun FX-6 "AUTOPILOT_DONE: pr=none jira=To Do already_fixed=$fxsha"; fxrun FX-7 "AUTOPILOT_DONE: pr=none jira=To Do already_fixed=$MC"
: > "$T/fx-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1976 AC2 a fix named by a commit on main closes its ticket, and one by a commit not there does not" \
  'grep -qx "transition FX-6 31" "$T/fx-calls" && grep -qF "https://github.com/acme/widgets/commit/$fxsha" "$T/fx-said-FX-6" && ! grep -qE "^(transition|comment) FX-7" "$T/fx-calls" && [ "$(jq "[.asks[] | select(.text | contains(\"FX-7\") and contains(\"is not on main\"))] | length" "$T/state-fx/asks.json")" = 1 ] || { echo "$out" | grep "FX-[67]"; false; }'
git -C "$T/repo" remote remove origin
fxconfig ask; fxrun FX-5 "AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#3010"; : > "$T/fx-calls"; out=$(node "$B/pass.mjs" 2>&1); out=$(node "$B/pass.mjs" 2>&1)
check "DS-1976 AC3 with jira-close not yes, one needs-you item names the ticket, the fixing PR and the move" \
  '! grep -qE "^(transition|comment) FX-5" "$T/fx-calls" && [ "$(jq "[.asks[] | select(.text | (contains(\"FX-5 was already fixed by PR #3010\") and contains(\"jira-close is\") and contains(\"desk-jira transition FX-5\")))] | length" "$T/state-fx/asks.json")" = 1 ]'
q requeue FX-2; check "DS-1976 a requeued ticket is no longer already fixed" '[ "$(field FX-2 already_fixed)" = null ] && [ "$(field FX-2 tracker_done)" = null ]'

# ---- DS-1458: a park the routed steps route to another person is theirs for the rest of the pass.
# RT-1 is the person's, parked on a design call with a recommended option the pass may take (§3
# autopilot-judgement yes). The routed steps run first and route it to the Designer (§3 jira-route yes);
# the parked-ticket loop later in the same pass must leave it to them: no take, no answer, no requeue.
sed -e '/^## 4\. Tracker/,$d' -e "s#^\(| \`pr-images\` .*\)\$#\1\\
| \`jira-route\` | Route a step to its owner | \`ask\` | \`yes\` |\\
| \`autopilot-judgement\` | Take calls | \`yes\` | \`yes\` |#" "$T/config.md" > "$T/config-rt.md"
printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| Name | `Avi Tester` |\n| Jira account id | `acc-me` |\n' >> "$T/config-rt.md"
printf '\n## 4. People\n| Field | Value |\n|---|---|\n| Designer | `Joni Park` |\n' >> "$T/config-rt.md"
printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `RT-[0-9]+` |\n' >> "$T/config-rt.md"
export DESK_CONFIG="$T/config-rt.md" DESK_QUEUE="$T/queue-rt.json" DESK_AUTOPILOT_STATE="$T/state-rt"
mkdir -p "$T/state-rt/logs"; : > "$T/rt-calls"; echo acc-me > "$T/rt-assignee"
# A desk-jira whose RT-1 is assigned to whoever $T/rt-assignee names, with no comments, and one user
# named Joni Park; an assign moves it.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rt-calls"
case "\$1" in
  get) printf '{"key":"%s","fields":{"summary":"Pricing card","description":"","status":{"name":"In Progress","statusCategory":{"key":"indeterminate"}},"assignee":{"accountId":"%s","displayName":"someone"}}}\n' "\$2" "\$(cat "$T/rt-assignee")" ;;
  comments) echo '[]' ;;
  users) printf 'acc-joni\tJoni Park\n' ;;
  assign) echo "\$3" > "$T/rt-assignee" ;;
esac
exit 0
EOF
chmod +x "$T/stub/desk-jira"
RTQ='RT-1: which layout should the pricing card use, the grid (recommended) or the list? This is a design call.'
q init rt; q add RT-1
q set RT-1 state=parked lane=A "park={\"kind\":\"question\",\"question\":\"$RTQ\",\"since\":\"2026-11-20T07:00:00Z\",\"recommends\":{\"question\":\"The grid or the list?\",\"options\":[\"the grid\",\"the list\"],\"chose\":\"the grid\",\"category\":\"design\"}}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1458 a park routed this pass is routed to the Designer, assigned to them in Jira" \
  '[ "$(field RT-1 park.routed.to)" = "\"Joni Park\"" ] && [ "$(cat "$T/rt-assignee")" = acc-joni ] || { echo "     calls: $(tr "\n" "," < "$T/rt-calls")"; false; }'
check "DS-1458 and the parked-ticket loop in the same pass leaves it parked and routed: its recommendation is not taken" \
  '[ "$(field RT-1 state)" = "\"parked\"" ] && [ "$(field RT-1 park.routed.answered)" = null ] && [ "$(field RT-1 auto_answered)" = null ] && ! echo "$out" | grep -qF "RT-1: took the recommended option"'
check "DS-1458 and its Jira assignee stays the Designer: one assign, none back to the person" \
  '[ "$(grep -c "^assign RT-1" "$T/rt-calls")" = 1 ] && [ "$(cat "$T/rt-assignee")" = acc-joni ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
