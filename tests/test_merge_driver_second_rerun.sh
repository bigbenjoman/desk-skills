#!/usr/bin/env bash
# suite: merge driver: a second rerun that would only repeat the first (offline, fake gh)
# layer: L3
# covers: desk/bin/rerun.sh desk/bin/second-rerun.mjs
# The real merge-driver.sh, rerun.sh and second-rerun.mjs, one loop at a time, set up by merge_driver_setup.sh:
# config §3b "Skip a second rerun that would repeat" at on, report and off, and the report's CLI. The rule
# itself is tested in test_second_rerun.mjs, and every other rerun in test_merge_driver_reruns.sh.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# Each PR's run <n>0 has two finished attempts, jobs <n>1 and <n>2, and one accepted rerun. 2061 failed the same
# way twice; 2062 differently; 2063's rerun was cancelled; 2064's was killed by its runner; 2065 is a known flaky
# check; 2066's first attempt gave no line. The jobs are as `gh api … --jq` prints them, one a line. A third
# attempt begins as it is written, after the rerun the driver asked for.
sha(){ printf 'f%s%s' "$1" 00000000000000000000000000000000000; }   # sha <four digits>: that PR's head
PRS="2061 2062 2063 2064 2065 2066"
jq -n --arg z 00000000000000000000000000000000000 '[range(2061; 2067) | tostring | { (.): { head: ("fix/T-" + .), base: "main", sha: ("f" + . + $z), state: "open", draft: false,
  checks: [["test", "SUCCESS", 9001], [(if . == "2065" then "smoke" else "build" end), "FAILURE", (. + "0" | tonumber)]] } }] | add' > "$T/prs.json"
# runs [<attempt 3's result>]: api-out.json's jobs of every PR's run, with a third attempt where one is given.
runs(){
  jq -n --arg third "${1:-}" '[range(2061; 2067) | tostring | . as $n | (if $n == "2065" then "smoke" else "build" end) as $c
    | def job($a; $r): { id: ($n + ($a | tostring) | tonumber), name: $c, attempt: $a, status: "completed", conclusion: $r, started: (if $a == 3 then (now | floor | todate) else "2026-12-27T1\($a):00:00Z" end), steps: [{ name: "Run", status: "completed", conclusion: $r }] };
      { ("repos/acme/widgets/actions/runs/" + $n + "0/jobs?filter=all&per_page=100"): ([job(1; "failure"), job(2; if $n == "2063" then "cancelled" else "failure" end)] + (if $third == "" then [] else [job(3; $third)] end) | map(tojson) | join("\n")) }] | add' > "$T/api-out.json"
}
runs
jq -n '[{ annotation_level: "failure", path: ".github", message: "Process completed with exit code 1." }] as $exit
  | def says($m): $exit + [{ annotation_level: "failure", path: "src/a.test.ts", title: "adds", message: $m }];
  { "20611": says("expected 2 to be 3 (12ms)"), "20612": says("expected 2 to be 3 (19ms)"), "20621": says("expected 2 to be 3"), "20622": says("connect ECONNREFUSED"), "20631": says("x failed"),
    "20641": says("x failed"), "20642": [{ annotation_level: "failure", message: "The runner has received a shutdown signal." }], "20651": says("x failed"), "20652": says("x failed"), "20661": $exit, "20662": says("x failed") }' > "$T/annotations.json"
q init merge-second-rerun
for n in $PRS; do q add "T-$n" Bug A; q set "T-$n" "branch=fix/T-$n" state=done "result.pr=$n"; done
write_flaky_config config-flaky.md "$FLAKY"
for m in report on off; do { cat "$T/config-flaky.md"; printf '\n## 3b. Cost and autonomy\n\n| Field | Value |\n|---|---|\n| Skip a second rerun that would repeat | `%s` |\n' "$m"; } > "$T/config-$m.md"; done
mkdir -p "$SD"
# once: each PR as it stands with its first rerun accepted and finished, and that rerun's cooldown over.
once(){
  rm -f "$SD"/rerun-attempts.jsonl "$SD"/cooldown-20* "$SD"/rerun-*-20* "$SD"/reruns-20* "$SD"/reruns-ok-20*; : > "$T/gh.log"
  for n in $PRS; do c=build; [ "$n" != 2065 ] || c=smoke; for f in reruns reruns-ok; do echo "$c" > "$SD/$f-$n-$(sha "$n")"; done; done
}
seloop(){ out=$(DESK_CONFIG="$T/config-$1.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$(printf 'T-%s ' $PRS)" 2>&1); rc=$?; }
state2061(){ jq --arg s "$1" '."2061".checks[1][1] = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
reran(){ grep -o "run rerun 20[0-9]*" "$T/gh.log" | grep -o "20[0-9]*" | paste -sd ' ' -; }
rec(){ jq -rs --argjson n "$1" "[.[] | select(.pr == \$n)] | $2" "$SD/rerun-attempts.jsonl"; }
ALL="20610 20620 20630 20640 20650 20660"

once; seloop on
check "AC5: at on, a check that failed the same way in both attempts gets no second rerun, and every other does (AC3)" '[ $rc -eq 0 ] && [ "$(reran)" = "20620 20630 20640 20650 20660" ]'
check "AC5: the reason is recorded, and logged" '[ "$(rec 2061 "map(select(.event == \"weighed\")) | .[0] | .answer + \" \" + .mode")" = "skip on" ] && rec 2061 ".[-1].why" | grep -q "failed the same way in all 2 attempts" && echo "$out" | grep -q "#2061 red at f20610000 on what its first rerun repeated: \"build\" failed the same way"'
check "AC5: the skip is listed for the pass at that head, and starts no cooldown" '[ "$(cat "$SD/rerun-skips-2061-$(sha 2061)")" = build ] && [ ! -e "$SD/cooldown-2061" ]'
check "AC6: the skip is counted as no rerun, tried or accepted" '[ "$(cat "$SD/reruns-2061-$(sha 2061)")" = build ] && [ "$(cat "$SD/reruns-ok-2061-$(sha 2061)")" = build ]'
check "AC1: each attempt is recorded with its PR, head, check, number, result and error lines" '[ "$(rec 2061 "map(select(.event == \"attempt\")) | map([.head, .check, .attempt, .result, .lines[0]] | join(\"|\")) | join(\" \")")" = "$(sha 2061)|build|1|failure|src/a.test.ts: adds: expected 2 to be 3 (12ms) $(sha 2061)|build|2|failure|src/a.test.ts: adds: expected 2 to be 3 (19ms)" ]'
check "AC3: the log says what kept each rerun" 'echo "$out" | grep -q "#2062 .*goes ahead: \"build\" failed differently on attempt 2" && echo "$out" | grep -q "#2063 .*goes ahead: \"build\" ended cancelled on attempt 2" && echo "$out" | grep -q "#2064 .*goes ahead: \"build\" was not failed by its code on attempt 2: the runner received a shutdown signal" && echo "$out" | grep -q "#2065 .*goes ahead: \"smoke\" is a known flaky check" && echo "$out" | grep -q "#2066 .*goes ahead: \"build\" gave no error line that could be read on attempt 1"'
: > "$T/gh.log"; seloop on
check "AC5: a loop later the skipped one is still not rerun, and its run is not read again" '[ -z "$(reran)" ] && ! grep -q "runs/20610/" "$T/gh.log" && echo "$out" | grep -q "#2061 red at f20610000 on what its first rerun repeated — no rerun"'

once
out=$(printf 'build\t20620\nbuild\t20610\n' | DESK_CONFIG="$T/config-on.md" node "$B/second-rerun.mjs" weigh "$SD" acme/widgets 2061 "$(sha 2061)" 2>&1); rc=$?
check "AC3: one check name red in two runs keeps the rerun, though the run read last repeats itself" '[ $rc -eq 1 ] && echo "$out" | grep -q "\"build\" is red in more than one run" && [ ! -e "$SD/rerun-skips-2061-$(sha 2061)" ]'

once; seloop report
check "AC4: at report the same check is still rerun, and the log says it would be skipped" '[ "$(reran)" = "$ALL" ] && echo "$out" | grep -q "#2061 .*would be skipped with the config row on" && [ ! -e "$SD/rerun-skips-2061-$(sha 2061)" ]'
check "AC1: the accepted rerun is watched until it finishes" '[ "$(cat "$SD"/rerun-watch-2061-*)" = "$(printf "20610\tbuild")" ]'
runs success; state2061 SUCCESS; seloop report
check "AC4: its result at that head is recorded beside the rule'\''s answer, and it is watched no more" '[ "$(rec 2061 "map(select(.attempt == 3)) | map([.result, .rule] | join(\" \")) | join(\",\")")" = "success skip" ] && ! ls "$SD"/rerun-watch-2061-* >/dev/null 2>&1'
out=$(DESK_CONFIG="$T/config-report.md" node "$B/second-rerun.mjs" report 2>&1)
check "AC7: the report counts the skip whose rerun went green as wrong" 'echo "$out" | grep -q "^skips: 1$" && echo "$out" | grep -q "^wrong skips: 1 of 1 with a result (100%)$" && echo "$out" | grep -q "^unknown results: 0$" && echo "$out" | grep -q "wrong: #2061 at f20610000, \"build\" went green when rerun"'

once; runs; state2061 FAILURE; seloop off
check "at off nothing is weighed, every check is rerun, and the attempts are still recorded" '[ "$(reran)" = "$ALL" ] && [ "$(rec 2061 "map(.event) | join(\" \")")" = "attempt attempt" ]'

sed 's/| Merge holds | `none` |/| Merge holds | `src\/**: a person merges it` |/' "$T/config-report.md" > "$T/config-held.md"
once; seloop held
check "AC4: a PR under a merge hold is weighed and rerun as any other" 'echo "$out" | grep -q "#2061 HELD by §4 Merge holds" && [ "$(reran)" = "$ALL" ] && ls "$SD"/rerun-watch-2061-* >/dev/null 2>&1'
runs success; state2061 SUCCESS; seloop held
check "AC4: gone green, its rerun is recorded though the hold stops the driver there" 'echo "$out" | grep -q "#2061 HELD by §4 Merge holds" && [ "$(rec 2061 "map(select(.attempt == 3)) | map([.result, .rule] | join(\" \")) | join(\",\")")" = "success skip" ] && ! ls "$SD"/rerun-watch-2061-* >/dev/null 2>&1'

finish merge_driver_second_rerun
