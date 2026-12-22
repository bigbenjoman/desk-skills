#!/usr/bin/env bash
# suite: merge driver: feature bases and repo list failures (offline, fake gh)
# runs: tests/test_merge_driver_repo.sh
# layer: L3
# budget: 550 DS-1857 (30 of 59 sweep launch sites times the unsplit 724 CPU s CI p90, plus 20% and fixture allowance)
# The real merge-driver.sh --all-batches (merge-driver-repo.sh) over the standing batch and two named
# batches on bases of their own, set up by merge_driver_setup.sh with the repo's own paths in place of
# an explicit queue and state: one pid holds or points every batch's lock, a green PR in each batch
# merges onto that batch's base, a red base holds only its own batch, one PR list (a page at a time) serves a sweep,
# a sweep's lines are not said again on the next, and TERM lets every lock go. A desk PR no ticket owns
# into a live batch's base merges in that batch's loop; into a base no live batch owns, in a light loop
# under the standing grant, which lists a PR without desk's fence and leaves a production branch alone.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=merge_driver_repo_setup.sh
. "$(dirname "$0")/merge_driver_repo_setup.sh"
# Rebuild the opening part's merged PRs and remaining pending ticket.
SHA4=4444444444444444444444444444444444444444
node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p["204"] = { head: "fix/T-4", base: "feat/x", sha: process.argv[2], state: "open", draft: false, checks: [["test", "PENDING"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$SHA4"
DESK_BATCH=X-1 node "$B/queue.mjs" add T-4 Task A >/dev/null 2>&1; DESK_BATCH=X-1 node "$B/queue.mjs" set T-4 branch=fix/T-4 state=running >/dev/null 2>&1
jq '."201".state = "merged" | ."202".state = "merged" | ."203".state = "merged"' "$T/prs.json" > "$T/prs.tmp"; mv "$T/prs.tmp" "$T/prs.json"

# ---- desk PRs into a feature base: its live batch's loop, else a light loop -------------------------
# Under a config that reads a clean desk-review verdict, as a desk PR no ticket owns needs to merge.
write_rv_config
rvsweep(){ DESK_CONFIG="${RV_CONFIG:-$T/config-rv.md}" sweep; }
FENCE='<!-- desk-pr: body -->'
SHA5=5555555555555555555555555555555555555555; SHA6=6666666666666666666666666666666666666666
SHA7=7777777777777777777777777777777777777777; SHA8=8888888888888888888888888888888888888888
# addpr <n> <head> <base> <sha> <body>: an open, green PR with a clean desk-review verdict at its head.
addpr(){
  vp "$1" "$4" "$CLEAN"
  node -e 'const [f, n, head, base, sha, body, pl] = process.argv.slice(1); const p = JSON.parse(require("fs").readFileSync(f, "utf8"));
    p[n] = { head, base, sha, body, state: "open", draft: false, payload: pl, checks: [["test", "SUCCESS"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' \
    "$T/prs.json" "$1" "$2" "$3" "$4" "$5" "$T/vp-$1.json"
}
checks204 SUCCESS
addpr 205 fix/stray-205 feat/x "$SHA5" "$FENCE"
addpr 206 fix/stray-206 feat/z "$SHA6" "$FENCE"
addpr 207 fix/hand-207 feat/z "$SHA7" "a PR opened by hand"
# DS-1460: desk adopts it all the same, so it is gated as a fenced one is; its review here has a P1, so
# it is held, and feat/z keeps a PR for its light loop below.
vp 207 "$SHA7" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
addpr 208 main release "$SHA8" "$FENCE"
# The pass records #205 on X-1's queue as a desk PR no ticket owns.
cp "$XQ" "$T/xq.json"; jq '.ticketless_prs = [{ pr: 205, title: "t", branch: "fix/stray-205", since: "2026-11-29T10:00:00Z" }]' "$T/xq.json" > "$XQ"
# Under §3's ask, a Stage 3 approval (here X-1's and the standing batch's) is no grant for a PR no
# ticket owns, so no light loop runs.
ask_config(){ node -e 'const fs = require("fs"); fs.writeFileSync(process.argv[2], fs.readFileSync(process.argv[1], "utf8").replace("| Merge batch PRs | `no` | `yes` |", "| Merge batch PRs | `no` | `ask` |"))' "$T/config-rv.md" "$T/config-ask.md"; }
ask_config; cp "$XQ" "$T/xq.json"; jq '.approved.merge = true' "$T/xq.json" > "$XQ"
cp "$SQ" "$T/sq.json"; jq '.approved.merge = true' "$T/sq.json" > "$SQ"
RV_CONFIG="$T/config-ask.md" rvsweep; RV_CONFIG="$T/config-ask.md" rvsweep
check "DS-1154 AC2: with only a Stage 3 approval, no light loop runs for a base no live batch owns" '! echo "$out" | grep -q "base=feat/z" && ! grep -q "^206 " "$T/merges.log" && [ ! -s "$SS/merge-driver/light-bases" ]'
cp "$T/xq.json" "$XQ"; cp "$T/sq.json" "$SQ"
# Both sweeps' lines: a head confirmed green on the sweeps above merges on the first of them.
rvsweep; first="$out"; rvsweep; out="$first
$out"
check "DS-1154 AC1: a desk PR into a live batch's base merges in that batch's loop, onto that base" 'grep -qx "205 feat/x $SHA5" "$T/merges.log" && echo "$out" | grep -q "#205 MERGED (a desk PR no ticket owns)"'
check "DS-1154 AC2: a desk PR into a base no live batch owns merges in a light loop under the standing grant" 'grep -qx "206 feat/z $SHA6" "$T/merges.log" && echo "$out" | grep -q "merge driver up: .*base=feat/z .*light loop"'
check "DS-1154 AC2: the sweep names the bases its light loops run, and none for a live batch's base or main" 'echo "$out" | grep -q "bases no live batch owns, each run by a light loop: feat/z$" && ! echo "$out" | grep -q "base=feat/x .*light loop"'
check "DS-1460 AC2: a PR into that base without desk's fence is adopted: gated as a desk PR, held here on its review" '! grep -q "^207 " "$T/merges.log" && ! echo "$out" | grep -q "#207 listed only" && echo "$out" | grep -q "#207 green at 777777777, HELD with no clean review at its head"'
check "DS-1154: a production branch gets no light loop, whatever its PR carries" '! grep -q "^208 " "$T/merges.log" && ! echo "$out" | grep -q "base=release"'
check "DS-1154: the light loop's merges are logged under its base, so the standing base's red-base diagnosis never names them" 'jq -e -s "(map(select(.event == \"merged\" and (.pr | tostring) == \"206\"))[-1].by | endswith(\" base=feat/z\")) and (map(select(.event == \"merged\" and (.pr | tostring) == \"205\"))[-1].by | contains(\"base=\") | not)" "$HOME/.desk-autopilot/merges.jsonl" >/dev/null'
check "DS-1154: the light loop keeps its records apart from the standing batch's" '[ "$(jq -r .branch "$SS/merge-driver/bases/feat~z/base-green.json")" = feat/z ] && [ "$(jq -r .branch "$SS/base-green.json" 2>/dev/null)" != feat/z ]'
check "DS-1154: the sweep keeps the bases its light loops wait on, for the supervisor to start it after a reboot" '[ "$(cat "$SS/merge-driver/light-bases")" = feat/z ]'
check "DS-1154: the light loop runs under the standing batch's lock, which the sweep lets go" '[ "$(locks)" = "- - - -" ]'
# Every author's PRs fill an open list at its limit, so the author's older PRs, and their bases, may be
# past its end: the bases recorded last sweep are kept, beside those the list still shows.
printf 'feat/z\nfeat/q' > "$SS/merge-driver/light-bases"
: > "$T/gh.log"; rm -f "$T/sleeps"; out=$(DESK_CONFIG="$T/config-rv.md" MERGE_DRIVER_LIST_LIMIT=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1)
check "DS-1332: an open list at its limit keeps the light loops' bases last recorded" 'grep -qx feat/q "$SS/merge-driver/light-bases" && grep -qx feat/z "$SS/merge-driver/light-bases" && echo "$out" | grep -q "bases last recorded are kept"'
# With no batch handed over, the PRs are still read, and a base no live batch owns still gets its loop;
# a batch with tickets keeps its own base, handed over or not, so its PRs are never a light loop's.
SHA9=9999999999999999999999999999999999999999
addpr 209 fix/stray-209 feat/w "$SHA9" "$FENCE"
SHA10=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
addpr 210 fix/stray-210 feat/x "$SHA10" "$FENCE"
for q in "$SQ" "$XQ" "$YQ"; do cp "$q" "$q.kept"; jq '.supervised = false' "$q.kept" > "$q"; done
rvsweep; rvsweep
check "DS-1154 AC2: with no batch to cover, a desk PR into a base no live batch owns still merges" 'grep -qx "209 feat/w $SHA9" "$T/merges.log" && ! echo "$out" | grep -q "no batch has tickets to merge"'
check "DS-1154: a batch with tickets not handed over keeps its base from the light loop" '! grep -q "^210 " "$T/merges.log" && ! echo "$out" | grep -q "base=feat/x .*light loop"'
for q in "$SQ" "$XQ" "$YQ"; do mv "$q.kept" "$q"; done
# A batch's queue that cannot be read hides which PRs its tickets own, so the light loop judges none unowned.
SHA11=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
addpr 211 fix/stray-211 feat/v "$SHA11" "$FENCE"
cp "$YQ" "$YQ.kept"; printf '{ not json' > "$YQ"
rvsweep; rvsweep
check "DS-1154: an unreadable batch queue keeps the light loop from merging, saying why" '! grep -q "^211 " "$T/merges.log" && echo "$out" | grep -q "cannot be read, so which PRs its tickets own is unknown"'
mv "$YQ.kept" "$YQ"; cp "$T/prs.json" "$T/prs.211"; jq '.["211"].state = "closed"' "$T/prs.211" > "$T/prs.json"
# A light loop keeps only the offline-runner runs of loops the sweep still runs: with no standing batch
# loop, a base whose last PR closed (feat/gone) and the standing batch's own run are not kept fresh.
printf '%s\n' '{"at":"X","runners":[{"labels":"self-hosted, vera","since":"2026-12-01T01:10:00.000Z","runs":[{"pr":998,"check":"c","runId":"1","since":"2026-12-01T01:10:00.000Z"},{"pr":999,"check":"c","runId":"2","since":"2026-12-01T01:10:00.000Z","base":"feat/gone"}]}]}' > "$SS/offline-runners.json"
for q in "$SQ" "$XQ" "$YQ"; do cp "$q" "$q.kept"; jq '.supervised = false' "$q.kept" > "$q"; done
rvsweep
check "DS-1154: with no standing loop, a light loop drops a gone base's offline runs and the standing batch's" 'echo "$out" | grep -q "merge driver up: .*base=feat/z .*light loop" && { [ ! -s "$SS/offline-runners.json" ] || ! grep -q -e "feat/gone" -e "\"pr\":998" "$SS/offline-runners.json"; }'
for q in "$SQ" "$XQ" "$YQ"; do mv "$q.kept" "$q"; done; rm -f "$SS/offline-runners.json"
# DS-1228: an empty standing batch on a feature base runs its own loop, and that base, owned by no batch
# with tickets, a light loop too. The PR its queue records is its own loop's alone, so one still pending
# is said red once a sweep, not once in each loop. A loop that tries it logs its reason once
# ("#303 red at <sha>: <reason>") and may follow it with what it did about it, so only the reason is counted.
SHA303=f303333333333333333333333333333333333333
cp "$SQ" "$SQ.kept"
jq '.tickets = {} | .base = "feat/s" | .ticketless_prs = [{ pr: 303, title: "t", branch: "fix/stray-303", since: "2026-11-29T10:00:00Z" }]' "$SQ.kept" > "$SQ"
addpr 303 fix/stray-303 feat/s "$SHA303" "$FENCE"
cp "$T/prs.json" "$T/prs.303"; jq '.["303"].checks = [["test", "PENDING"]]' "$T/prs.303" > "$T/prs.json"
rvsweep
check "DS-1228: a PR an empty standing batch's queue records on its feature base is its own loop's, never the light loop's too" 'echo "$out" | grep -q "merge driver up: .*base=feat/s .*light loop" && [ "$(echo "$out" | grep -c "#303 red at [0-9a-f]*: ")" = 1 ]'
mv "$SQ.kept" "$SQ"; cp "$T/prs.json" "$T/prs.303"; jq '.["303"].state = "closed"' "$T/prs.303" > "$T/prs.json"
# DS-1564: a named batch with no tickets keeps no base, so its own feature base gets a light loop, as
# batches.mjs lightLooped, which needs-you reads, says; with a ticket it keeps its base.
EQ="$T/desk/repos/$SLUG/batches/E-1/queue.json"
SHA304=f304444444444444444444444444444444444444
addpr 304 fix/stray-304 feat/e "$SHA304" "$FENCE"
looped(){ node --input-type=module -e "const { lightLooped, listBatches } = await import('$B/batches.mjs'); console.log(lightLooped('feat/e', listBatches('$SLUG'), 'main'))"; }
bq "$EQ" E-1 T-5 feat/e
check "DS-1564: lightLooped says a named batch with a ticket keeps its feature base" '[ "$(looped)" = false ]'
jq '.tickets = {}' "$EQ" > "$EQ.new" && mv "$EQ.new" "$EQ"; rvsweep
check "DS-1564: with no tickets its feature base gets a light loop, and lightLooped says so" 'echo "$out" | grep -q "merge driver up: .*base=feat/e .*light loop" && [ "$(looped)" = true ]'
rm -rf "$(dirname "$EQ")" "$SS/batches/E-1"
cp "$T/prs.json" "$T/prs.304"; jq '.["304"].state = "closed"' "$T/prs.304" > "$T/prs.json"

# ---- a repo of many open PRs: the one list reads no checks; only the author's are read for theirs -
# The fake gh times out a list asking every PR's checks past 30 PRs, as GitHub's GraphQL did on
# studia-web's 118 (HTTP 504), which kept every batch from merging for two days.
SHA406=4060000000000000000000000000000000000000
DESK_BATCH=X-1 node "$B/queue.mjs" add T-6 Task A >/dev/null 2>&1; DESK_BATCH=X-1 node "$B/queue.mjs" set T-6 branch=fix/T-6 state=running >/dev/null 2>&1
# A loop merges one PR a sweep, so feat/x's other open PRs are closed first: the next to merge there is #406.
node -e 'const [f, sha] = process.argv.slice(1); const p = JSON.parse(require("fs").readFileSync(f, "utf8"));
  for (const v of Object.values(p)) if (v.base === "feat/x" && v.state === "open") v.state = "closed";
  for (let i = 0; i < 70; i++) p[1000 + i] = { head: "other/" + i, base: "main", sha: "e".repeat(40), state: "open", draft: false, author: "someone", checks: [["test", "SUCCESS"]] };
  for (let i = 0; i < 23; i++) p[2000 + i] = { head: "mine/" + i, base: "feat/q", sha: "d".repeat(40), state: "open", draft: true, checks: [["test", "SUCCESS"]] };
  p[406] = { head: "fix/T-6", base: "feat/x", sha, state: "open", draft: false, checks: [["test", "SUCCESS"]] };
  require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$SHA406"
mine=$(jq '[.[] | select(.state == "open" and (.author // "tester") == "tester")] | length' "$T/prs.json")
pages(){ grep "query PrStates" "$T/gh.log" | awk '{ n = gsub(/:pullRequest\(/, "&"); print n }'; }
sweep
check "many open PRs: the sweep's list of every base asks for no checks, and nothing says it could not list" '[ "$(grep "^pr list" "$T/gh.log" | grep -v -- --base | grep -c statusCheckRollup)" = 0 ] && ! echo "$out" | grep -q "could not list" && echo "$out" | grep -q "#406 green at 406000000"'
check "many open PRs: only the author's open PRs are read for their checks, 20 or fewer to a query" '[ "$(jq length "$SS/merge-driver/open-prs.json")" = "$mine" ] && [ "$(jq "[.[] | select(.statusCheckRollup | type == \"array\")] | length" "$SS/merge-driver/open-prs.json")" = "$mine" ] && [ "$(pages | awk "\$1 > 20" | wc -l | tr -d " ")" = 0 ] && [ "$(pages | head -$(( (mine + 19) / 20 )) | awk "{ s += \$1 } END { print s }")" = "$mine" ]'
check "many open PRs: no list any loop makes asks for every PR's checks either" '[ "$(grep "^pr list" "$T/gh.log" | grep -c statusCheckRollup)" = 0 ]'
sweep
check "many open PRs: a batch's green PR merges" 'grep -qx "406 feat/x $SHA406" "$T/merges.log"'

# ---- the sweep's list failing: logged with gh's error and its run, batches list their own ------------
SHA407=4070000000000000000000000000000000000000
DESK_BATCH=X-1 node "$B/queue.mjs" add T-7 Task A >/dev/null 2>&1; DESK_BATCH=X-1 node "$B/queue.mjs" set T-7 branch=fix/T-7 state=running >/dev/null 2>&1
node -e 'const [f, sha] = process.argv.slice(1); const p = JSON.parse(require("fs").readFileSync(f, "utf8"));
  p[407] = { head: "fix/T-7", base: "feat/x", sha, state: "open", draft: false, checks: [["test", "SUCCESS"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$SHA407"
LREC="$SS/merge-list-failing.json"
# A clock the test moves (the date stub reads it for `date +%s`), so the list's backoff can be stepped through.
printf '#!/usr/bin/env bash\nif [ "$*" = "+%%s" ] && [ -f "%s/clock" ]; then cat "%s/clock"; else exec /bin/date "$@"; fi\n' "$T" "$T" > "$T/stub/date"; chmod +x "$T/stub/date"
C0=$(/bin/date +%s); at(){ echo $((C0 + $1)) > "$T/clock"; }
# Whether this sweep asked for its list: every ask logs either a failure or nothing, and a sweep that
# waits logs that it does instead (gh.log cannot tell, as a batch loop's own lists look the same there).
asked(){ echo "$out" | grep -q "could not list the open PRs"; }
echo "HTTP 504: We couldn't respond to your request in time. (https://api.github.com/graphql)" > "$T/gh.listbroken"
at 0; sweep
check "a failed list is logged with gh's error and its count, not a bare line" 'echo "$out" | grep -q "could not list the open PRs (1 in a row since .*; gh: HTTP 504: We couldn.t respond" && ! echo "$out" | grep -q "could not list PRs$"'
check "a failed list is recorded for the health check, with its count and error" '[ "$(jq -r ".failures, .repo" "$LREC" | paste -sd" " -)" = "1 acme/widgets" ] && jq -r .error "$LREC" | grep -q "HTTP 504"'
check "with the sweep's list failed, each batch lists its own PRs on its own base, and its PR is still gated" '[ "$(grep -c "^pr list.*--base" "$T/gh.log")" -ge 3 ] && echo "$out" | grep -q "#407 green at 407000000"'
check "AC3: the first failed list is tried again in 120s, kept in the record" 'echo "$out" | grep -q "tried again in 120s" && [ "$(jq -r .next "$LREC")" = $((C0 + 120)) ]'
at 60; sweep
check "AC3: before its wait ends the list is not asked for, and each batch lists its own" '! asked && echo "$out" | grep -q "not tried again for 60s more, after 1 failure(s) in a row" && [ "$(grep -c "^pr list.*--base" "$T/gh.log")" -ge 1 ] && [ "$(jq -r .failures "$LREC")" = 1 ]'
at 120; sweep
check "a failed list merges a batch's green PR all the same, and says each failure, counting on" 'grep -qx "407 feat/x $SHA407" "$T/merges.log" && echo "$out" | grep -q "could not list the open PRs (2 in a row since"'
check "the run of failures carries over a restart of the driver" '[ "$(jq -r .failures "$LREC")" = 2 ]'
check "AC3: the second failure in a row waits 240s" 'echo "$out" | grep -q "(2 in a row since .*tried again in 240s"'
at 359; sweep
check "AC3: one second short of 240s, still not asked for" '! asked && echo "$out" | grep -q "not tried again for 1s more, after 2 failure(s) in a row" && [ "$(jq -r .failures "$LREC")" = 2 ]'
waits=""; for s in 360 840 1440; do at "$s"; sweep; waits="$waits $(echo "$out" | grep -o "tried again in [0-9]*s" | grep -o "[0-9]*")"; done
check "AC3: the waits grow 480s, then 600s, and stay at 600s" '[ "$waits" = " 480 600 600" ] && [ "$(jq -r .failures "$LREC")" = 5 ] && [ "$(jq -r .next "$LREC")" = $((C0 + 2040)) ]'
# Back to the run of two the health checks below read.
jq '.failures = 2' "$LREC" > "$LREC.t" && mv "$LREC.t" "$LREC"
# The health item: none before 30 minutes in a row, one after, none from a record no running driver keeps.
hitem(){ node --input-type=module -e "const H = await import('$B/health.mjs'); const r = H.mergeListItem('$SLUG', '$XS', { now: Date.parse('$1') }); console.log(r ? r.push.key + ' ' + r.push.text : 'none')"; }
jq '.since = "2026-12-04T08:14:00Z" | .at = "2026-12-04T08:40:00Z"' "$LREC" > "$LREC.t" && mv "$LREC.t" "$LREC"
check "health: a list failing under 30 minutes is no item" '[ "$(hitem 2026-12-04T08:40:00Z)" = none ]'
h=$(hitem 2026-12-04T08:50:00Z)
check "health: a list failing 30 minutes or more is one item naming the repo, the error and the count" 'echo "$h" | grep -q "^health:$SLUG:merge-list " && echo "$h" | grep -q "acme/widgets" && echo "$h" | grep -q "HTTP 504" && echo "$h" | grep -q "2 times in a row since 2026-12-04T08:14:00Z"'
check "health: a record no driver has written in 15 minutes is no item" '[ "$(hitem 2026-12-04T09:10:00Z)" = none ]'
# A record written within 15 minutes carries its run over a restart; an older one is a run that ended.
jq --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '.at = $at' "$LREC" > "$LREC.t" && mv "$LREC.t" "$LREC"
# GitHub's rate limit spent: no narrower list would answer either, so none is tried.
echo "GraphQL: API rate limit already exceeded for user ID 1." > "$T/gh.listbroken"
at 2040; sweep
check "a list refused for the rate limit tries no batch's own list and pauses 120s" '[ "$(grep -c "^pr list.*--base" "$T/gh.log")" = 0 ] && [ "$(cat "$T/sleeps")" = 120 ] && echo "$out" | grep -q "gh: GraphQL: API rate limit already exceeded"'
check "AC3: a list refused for the rate limit sets no backoff: the next sweep asks for it again" '[ "$(jq -r .next "$LREC")" = 0 ] && ! echo "$out" | grep -q "tried again in"'
rm -f "$T/gh.listbroken"
at 2100; sweep
check "the first list that answers clears the record and says the run is over" '[ ! -e "$LREC" ] && echo "$out" | grep -q "the open PR list answered again, after 3 failure(s) in a row since 2026-12-04T08:14:00Z"'
echo "HTTP 504: We couldn't respond to your request in time." > "$T/gh.listbroken"
at 3000; sweep
check "AC3: the first list that answers starts the wait over: the next failure waits 120s" 'echo "$out" | grep -q "could not list the open PRs (1 in a row since .*tried again in 120s"'
printf '{"repo":"acme/widgets","since":"2026-12-01T00:00:00Z","failures":9,"error":"old","at":"2026-12-01T00:30:00Z"}' > "$LREC"
echo "HTTP 504: We couldn't respond to your request in time." > "$T/gh.listbroken"
at 4000; sweep; rm -f "$T/gh.listbroken"
check "a record no driver has written in 15 minutes is dropped at start: one failure then is the first of a new run" 'echo "$out" | grep -q "could not list the open PRs (1 in a row since 20" && ! echo "$out" | grep -q "since 2026-12-01" && [ "$(jq -r .failures "$LREC")" = 1 ]'
at 4120; sweep
# The checks read failing: the PRs are listed without them, said with gh's error, and gated afresh.
touch "$T/gh.statesbroken"
sweep
check "checks that cannot be read are said with gh's error, and the list keeps the PRs without them" 'echo "$out" | grep -q "could not read the checks of every one of the author.s open PRs (gh: HTTP 502" && [ "$(jq "[.[] | select(has(\"statusCheckRollup\"))] | length" "$SS/merge-driver/open-prs.json")" = 0 ] && [ "$(jq length "$SS/merge-driver/open-prs.json")" -gt 0 ]'
rm -f "$T/gh.statesbroken" "$T/clock" "$T/stub/date"
cp "$T/prs.json" "$T/prs.many"; jq 'with_entries(select((.key | tonumber) < 1000 or (.key | tonumber) >= 3000))' "$T/prs.many" > "$T/prs.json"

# ---- signed out, the one PR list stops the driver -----------------------------------------------
touch "$T/gh.signedout"
sweep
check "a signed-out gh stops the driver, saying so" '[ $rc -eq 1 ] && echo "$out" | grep -q "FAIL: gh is signed out" && [ "$(locks)" = "- - - -" ]'
rm -f "$T/gh.signedout"

# ---- DS-1394 AC5: a PR list held for the GitHub budget waits until the hold ends, not 120s ------
touch "$T/gh.held"; hold_for 1800
: > "$T/gh.log"; rm -f "$T/sleeps"; out=$(DESK_MIRROR_DIR="$T/mirror" MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?
rm -f "$T/gh.held" "$T/mirror/budget-hold.json"; slept=$(head -n 1 "$T/sleeps" 2>/dev/null)
check "DS-1394 AC5: the sweep's list that exits 75 under a hold waits until the hold ends before listing again" '[ "${slept:-0}" -gt 1700 ] && [ "$slept" -le 1800 ] && echo "$out" | grep -q "listing again in ${slept}s, when the hold ends" && ! echo "$out" | grep -q "could not list PRs"'

# ---- another author's PRs: no write call on any of them -----------------------------------------
# Approved and clean, or in conflict, green, and on the very branches the batches' tickets own.
cat > "$T/prs.json" <<EOF
{
  "301": { "author": "teammate", "head": "fix/T-1", "base": "main",   "sha": "$SHA1", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "reviewDecision": "APPROVED", "mergeState": "CLEAN" },
  "302": { "author": "teammate", "head": "fix/T-2", "base": "feat/x", "sha": "$SHA2", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "mergeState": "DIRTY" },
  "303": { "author": "teammate", "head": "fix/T-3", "base": "feat/y", "sha": "$SHA3", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]], "reviewDecision": "APPROVED", "mergeState": "BEHIND" }
}
EOF
bq "$SQ" s1 T-1 -; bq "$XQ" X-1 T-2 feat/x; bq "$YQ" Y-1 T-3 feat/y
rm -f "$T/merges.log"; : > "$T/all.log"; others=""
# The shared list, then each batch's own list (the shared one at its limit), two sweeps of each.
for limit in 1000 1000 0 0; do
  : > "$T/gh.log"; rm -f "$T/sleeps"; out=$(MERGE_DRIVER_LIST_LIMIT=$limit MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?
  cat "$T/gh.log" >> "$T/all.log"; others="$others$out"
done
out="$others"
# The author filter is applied locally (by_author: gh's --author is a search), so a list that is not
# filtered by --author must at least read each PR's author; the Dependabot list names its own author.
check "DS-1156 AC3: no PR list the driver reads is without its author filter" 'grep -q "^pr list" "$T/all.log" && ! grep "^pr list" "$T/all.log" | grep -Ev -- "--author |--json ([^ ]*,)?author(,| |$)" | grep -q .'
check "DS-1156 AC3: another author's PR gets no merge, auto-merge, branch update or other write" '[ ! -s "$T/merges.log" ] && ! grep -Eq "^(pr (merge|update-branch|ready|edit|comment|review|close)|run rerun)|mutation" "$T/all.log"'
check "DS-1156 AC3: the driver reads and names none of them, so it pushes and rebases nothing of theirs" '! grep -Eq "^pr [a-z-]+ 30[123]( |$)" "$T/all.log" && ! echo "$out" | grep -Eq "#30[123]"'

finish repo
