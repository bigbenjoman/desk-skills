#!/usr/bin/env bash
# suite: merge driver: one driver for all of a repo's batches (offline, fake gh)
# layer: L3
# The real merge-driver.sh --all-batches (merge-driver-repo.sh) over the standing batch and two named
# batches on bases of their own, set up by merge_driver_setup.sh with the repo's own paths in place of
# an explicit queue and state: one pid holds or points every batch's lock, a green PR in each batch
# merges onto that batch's base, a red base holds only its own batch, one `gh pr list` serves a sweep,
# a sweep's lines are not said again on the next, and TERM lets every lock go.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# The repo's own batch paths, under a scratch desk home whose bin is this checkout's.
mkdir -p "$T/desk"; ln -s "$B" "$T/desk/bin"
unset DESK_AUTOPILOT_STATE DESK_QUEUE
export DESK_HOME="$T/desk"
SLUG=$(node --input-type=module -e "const E = await import('$B/desk-env.mjs'); console.log(E.repoSlug())")
SQ="$T/desk/repos/$SLUG/queue.json"; SS="$HOME/.desk-autopilot/$SLUG"
XQ="$T/desk/repos/$SLUG/batches/X-1/queue.json"; XS="$SS/batches/X-1"
YQ="$T/desk/repos/$SLUG/batches/Y-1/queue.json"; YS="$SS/batches/Y-1"
# bq <queue file> <batch> <ticket> <base, or - for none>: a handed-over batch of one running ticket.
bq(){ mkdir -p "$(dirname "$1")"; b=""; [ "$4" = - ] || b="\"base\":\"$4\","
  printf '{"version":1,"batch":"%s","supervised":true,%s"approved":{},"tickets":{"%s":{"key":"%s","state":"running","branch":"fix/%s"}}}\n' "$2" "$b" "$3" "$3" "$3" > "$1"; }
bq "$SQ" s1 T-1 -; bq "$XQ" X-1 T-2 feat/x; bq "$YQ" Y-1 T-3 feat/y

SHA1=1111111111111111111111111111111111111111; SHA2=2222222222222222222222222222222222222222
SHA3=3333333333333333333333333333333333333333
cat > "$T/prs.json" <<EOF
{
  "201": { "head": "fix/T-1", "base": "main",   "sha": "$SHA1", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "202": { "head": "fix/T-2", "base": "feat/x", "sha": "$SHA2", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "203": { "head": "fix/T-3", "base": "feat/y", "sha": "$SHA3", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
# feat/y's newest run of the required check failed; main and feat/x pass.
G=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; R=cccccccccccccccccccccccccccccccccccccccc
printf '{"tip":"%s","tips":{"feat/y":"%s"},"commits":{"%s":{"parent":null,"runs":[["test","completed","success"]]},"%s":{"parent":null,"runs":[["test","completed","failure","https://github.com/acme/widgets/actions/runs/870"]]}}}\n' \
  "$G" "$R" "$G" "$R" > "$T/base.json"

# The fake sleep: with sleep.pass holding n, the next n sleeps return at once; with sleep.real, it
# sleeps; otherwise it records the call and stops the driver, as merge_driver_setup.sh's does.
cat > "$T/stub/sleep" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "\$FAKE_SLEEPS"
# What the repo's lock says as the driver waits: its pid, and its idle mark at each wait in idle.log.
cat "$SS/merge-driver/repo.lock.d/pid" > "$T/pid.seen" 2>/dev/null
{ cat "$SS/merge-driver/repo.lock.d/idle" 2>/dev/null || echo none; } >> "$T/idle.log"
# sleep.hook runs once, at the next wait.
if [ -f "$T/sleep.hook" ]; then bash "$T/sleep.hook"; rm -f "$T/sleep.hook"; fi
if [ -f "$T/sleep.real" ]; then exec /bin/sleep "\$@"; fi
n=\$(cat "$T/sleep.pass" 2>/dev/null || echo 0)
if [ "\$n" -gt 0 ]; then echo \$((n - 1)) > "$T/sleep.pass"; exit 0; fi
kill -TERM "\$PPID"
EOF
chmod +x "$T/stub/sleep"
sweep(){ : > "$T/gh.log"; rm -f "$T/sleeps"; out=$(MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?; }
lists(){ grep -c "^pr list" "$T/gh.log"; }
# The repo's lock, then the standing batch's, X-1's and Y-1's: each lock's pid, or - with none.
RL="$SS/merge-driver/repo.lock.d"
locks(){ for d in "$RL" "$SS/merge-driver.lock.d" "$XS/merge-driver.lock.d" "$YS/merge-driver.lock.d"; do cat "$d/pid" 2>/dev/null || echo -; done | paste -sd' ' -; }

# ---- AC1: one driver, one pid on every batch's lock ---------------------------------------------
# At the PR list, every batch's lock is read: the sweep's driver holds or points each one by then.
atlist(){ echo "for d in '$RL' '$SS/merge-driver.lock.d' '$XS/merge-driver.lock.d' '$YS/merge-driver.lock.d'; do cat \"\$d/pid\" 2>/dev/null || echo -; done | paste -sd' ' - > '$T/locks.seen'; cp '$RL/version' '$T/version.seen' 2>/dev/null; cp '$XS/merge-driver.lock.d/version' '$T/xversion.seen' 2>/dev/null" > "$T/gh.atlist"; }
atlist
sweep
seen=$(cat "$T/locks.seen" 2>/dev/null)
check "AC1: one pid holds the repo's lock and points the standing batch's and both named batches' locks" '[ -n "$seen" ] && [ "$(echo "$seen" | tr " " "\n" | sort -u | wc -l | tr -d " ")" = 1 ] && [ "${seen%% *}" != - ]'
check "AC1: a batch's lock carries the driver's version, as the repo's does" '[ -f "$T/version.seen" ] && cmp -s "$T/version.seen" "$T/xversion.seen"'
check "AC1: the driver says it is up once, for every batch, and each batch's loop says its own base" 'echo "$out" | grep -q "merge driver up for every batch: repo=acme/widgets" && echo "$out" | grep -q "merge driver up: .*base=main" && echo "$out" | grep -q "merge driver up: .*base=feat/x" && echo "$out" | grep -q "merge driver up: .*base=feat/y"'
check "one gh pr list serves the whole sweep" '[ "$(lists)" = 1 ]'
check "a first sweep confirms the green heads and merges nothing" '[ ! -s "$T/merges.log" ] && echo "$out" | grep -q "#201 green at 111111111" && echo "$out" | grep -q "#202 green at 222222222"'
check "AC3: feat/y's red base holds its own PR, naming the check" 'echo "$out" | grep -q "HOLDING on red feat/y" || echo "$out" | grep -q "red .*feat/y"'
check "with green heads confirming, the sweep pauses only until the soonest hold ends: the 1s floor at a 0s hold" '[ "$(cat "$T/sleeps")" = 1 ]'
check "the driver's exit lets every lock go, and it writes the one exit line" '[ "$(locks)" = "- - - -" ] && [ "$(echo "$out" | grep -c "merge driver exited")" = 1 ] && echo "$out" | tail -1 | grep -q "merge driver exited 143$"'

# ---- AC2 and AC3: each green PR merges onto its own base; the red base holds only its own -------
sweep
check "AC3: the PRs into main and feat/x merge, each onto its own base, while feat/y is red" 'grep -qx "201 main $SHA1" "$T/merges.log" && grep -qx "202 feat/x $SHA2" "$T/merges.log" && ! grep -q "^203 " "$T/merges.log"'
check "AC2: a merge in any batch pauses 30s" '[ "$(cat "$T/sleeps")" = 30 ]'
check "one gh pr list in that sweep too" '[ "$(lists)" = 1 ]'
check "a merge is recorded in its own batch's queue" '[ "$(jq -r ".tickets[\"T-2\"].merged_at" "$XQ")" != null ] && [ "$(jq -r ".tickets[\"T-1\"].merged_at" "$SQ")" != null ]'
printf '{"tip":"%s","commits":{"%s":{"parent":null,"runs":[["test","completed","success"]]}}}\n' "$G" "$G" > "$T/base.json"
sweep; sweep
check "AC2: once feat/y is green, its PR merges onto feat/y" 'grep -qx "203 feat/y $SHA3" "$T/merges.log"'

# ---- a sweep's lines are said once across sweeps, and every sweep reads the PRs once ------------
SHA4=4444444444444444444444444444444444444444
node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p["204"] = { head: "fix/T-4", base: "feat/x", sha: process.argv[2], state: "open", draft: false, checks: [["test", "PENDING"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$SHA4"
DESK_BATCH=X-1 node "$B/queue.mjs" add T-4 Task A >/dev/null 2>&1; DESK_BATCH=X-1 node "$B/queue.mjs" set T-4 branch=fix/T-4 state=running >/dev/null 2>&1
echo 1 > "$T/sleep.pass"
sweep
check "two sweeps in one run read the PRs once each" '[ "$(lists)" = 2 ] && [ "$(wc -l < "$T/sleeps" | tr -d " ")" = 2 ]'
check "a PR's unchanged state is logged once across sweeps" '[ "$(echo "$out" | grep -c "#204 red at 444444444: required check")" = 1 ]'
check "each batch's loop says it is up only on the first sweep" '[ "$(echo "$out" | grep -c "merge driver up: .*base=feat/x")" = 1 ]'

# ---- a PR left confirming is looked at again as its hold ends, not after 120s -------------------
checks204(){ node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p["204"].checks = [["test", process.argv[2]]]; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$1"; }
checks204 SUCCESS; rm -f "$XS/merge-driver/green-204"
: > "$T/gh.log"; rm -f "$T/sleeps"; out=$(MERGE_DRIVER_GREEN_SECS=60 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?
s=$(cat "$T/sleeps")
check "a sweep that leaves a PR first seen green pauses until its 60s hold ends, not 120s" '! grep -q "^204 " "$T/merges.log" && echo "$out" | grep -q "#204 green at 444444444" && [ "$s" -ge 50 ] && [ "$s" -le 60 ]'
checks204 PENDING; rm -f "$XS/merge-driver/green-204"
: > "$T/gh.log"; rm -f "$T/sleeps" "$T/idle.log"; out=$(MERGE_DRIVER_GREEN_SECS=60 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?
check "a sweep with ready PRs and none confirming still pauses 120s" '[ "$(cat "$T/sleeps")" = 120 ]'
check "watching ready PRs, the driver waits with no idle mark, so it still counts as work" '[ "$(tail -1 "$T/idle.log")" = none ]'

# ---- TERM between sweeps lets every lock go -----------------------------------------------------
touch "$T/sleep.real"; rm -f "$T/sleep.pass" "$T/sleeps"
(MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches --log </dev/null >/dev/null 2>&1 &)
i=0; while ! grep -q "^120$" "$T/sleeps" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.1; i=$((i + 1)); done
pid=$(cat "$RL/pid" 2>/dev/null)
check "a running driver holds the repo's lock and points every batch's" '[ -n "$pid" ] && [ "$(locks)" = "$pid $pid $pid $pid" ]'
kill -TERM "$pid" 2>/dev/null
i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
check "TERM stops it and lets the repo's lock and every pointer go" '! kill -0 "$pid" 2>/dev/null && [ "$(locks)" = "- - - -" ] && tail -1 "$SS/merge-driver.log" | grep -q "merge driver exited 143$"'
check "--log writes each batch's loop into that batch's own log" 'grep -q "#204" "$XS/merge-driver.log" && ! grep -q "#204" "$SS/merge-driver.log"'
rm -f "$T/sleep.real"

# ---- a batch with a driver of its own is left to it, the standing batch too ---------------------
/bin/sleep 30 & OWN=$!
mkdir -p "$SS/merge-driver.lock.d"; echo "$OWN" > "$SS/merge-driver.lock.d/pid"
atlist; sweep; seen=$(cat "$T/locks.seen" 2>/dev/null)
check "a session's driver on the standing batch does not stop the repo's driver, which leaves that batch to it" 'echo "$out" | grep -q "batch standing: its own merge driver (pid $OWN) runs it, so this one leaves it" && [ "$(cat "$SS/merge-driver.lock.d/pid")" = "$OWN" ] && echo "$out" | grep -q "merge driver up: .*base=feat/x" && ! echo "$out" | grep -q "merge driver up: .*base=main"'
check "the repo's driver holds its own lock, not the standing batch's" '[ "${seen%% *}" != - ] && [ "${seen%% *}" != "$OWN" ] && [ "$(echo "$seen" | cut -d" " -f2)" = "$OWN" ]'
kill "$OWN" 2>/dev/null; wait "$OWN" 2>/dev/null; rm -rf "$SS/merge-driver.lock.d"

# ---- a standing batch it does not cover keeps its lock free --------------------------------------
cp "$SQ" "$T/sq.json"; jq '.supervised = false' "$T/sq.json" > "$SQ"
atlist; sweep; seen=$(cat "$T/locks.seen" 2>/dev/null)
check "a standing batch not handed over gets no pointer, while the named batches do" '[ "$(echo "$seen" | cut -d" " -f2)" = - ] && [ "${seen%% *}" != - ] && [ "$(echo "$seen" | cut -d" " -f3)" = "${seen%% *}" ]'
cp "$T/sq.json" "$SQ"

# ---- a list as long as its limit falls back to each batch's own --------------------------------
: > "$T/gh.log"; out=$(MERGE_DRIVER_LIST_LIMIT=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?
check "a PR list at its limit is said once, and each batch lists its own PRs that sweep" 'echo "$out" | grep -q "the open PR list reached its limit of 1, so each batch lists its own this sweep" && [ "$(grep -c "^pr list.*--base" "$T/gh.log")" -ge 3 ]'

# ---- waiting with nothing to merge, the driver marks its lock idle; merging, it does not -----------
idles(){ paste -sd' ' - < "$T/idle.log" 2>/dev/null; }
cp "$T/prs.json" "$T/prs.kept"; echo '{}' > "$T/prs.json"
for q in "$SQ" "$XQ" "$YQ"; do cp "$q" "$q.kept"; jq '.supervised = false' "$q.kept" > "$q"; done
rm -f "$T/idle.log"; sweep
check "with no batch to merge, the driver waits with its own pid in its lock's idle mark, which goes with the lock" 'echo "$out" | grep -q "no batch has tickets to merge" && [ -s "$T/pid.seen" ] && [ "$(idles)" = "$(cat "$T/pid.seen")" ] && [ ! -e "$RL" ]'
# One driver going from idle to covering batches: the mark is gone by the sweep's PR list.
echo "{ cat '$RL/idle' 2>/dev/null || echo none; } > '$T/idle.atlist'" > "$T/gh.atlist"
echo "for q in '$SQ' '$XQ' '$YQ'; do mv \"\$q.kept\" \"\$q\"; done" > "$T/sleep.hook"
echo 1 > "$T/sleep.pass"; rm -f "$T/idle.log" "$T/idle.atlist"; sweep; rm -f "$T/gh.atlist" "$T/sleep.pass"
check "once it covers a batch, the same driver drops its idle mark as the sweep begins" '[ "$(head -1 "$T/idle.log")" = "$(cat "$T/pid.seen")" ] && [ "$(cat "$T/idle.atlist" 2>/dev/null)" = none ]'
check "covering batches with no PR to merge or watch, it waits marked idle again" '[ "$(tail -1 "$T/idle.log")" = "$(cat "$T/pid.seen")" ]'
# A batch left to a merge driver of its own may be merging, so the repo's driver is not idle.
/bin/sleep 30 & OWN=$!
mkdir -p "$SS/merge-driver.lock.d"; echo "$OWN" > "$SS/merge-driver.lock.d/pid"
for q in "$XQ" "$YQ"; do cp "$q" "$q.kept"; jq '.supervised = false' "$q.kept" > "$q"; done
rm -f "$T/idle.log"; sweep
check "with every batch left to a driver of its own, it waits with no idle mark" 'echo "$out" | grep -q "its own merge driver (pid $OWN) runs it" && [ "$(idles)" = none ]'
kill "$OWN" 2>/dev/null; wait "$OWN" 2>/dev/null; rm -rf "$SS/merge-driver.lock.d"
for q in "$XQ" "$YQ"; do mv "$q.kept" "$q"; done; mv "$T/prs.kept" "$T/prs.json"

# ---- DS-1228: an empty standing queue is still swept; an empty named batch is not ------------------
# The standing queue has no ticket, only a fenced desk PR no ticket owns, and an open Dependabot patch PR
# that §4 Dependabot merge `patch` admits, each green and clean-reviewed; both named batches have no
# ticket either. Three sweeps: the first confirms the green heads, and each after merges one, since a
# loop that merges waits for the base to move before the next.
write_rv_config; printf '| Main deploys production | `no` |\n| Dependabot merge | `patch` |\n' >> "$T/config-rv.md"
SHA301=e301111111111111111111111111111111111111; SHA302=e302222222222222222222222222222222222222
cp "$T/prs.json" "$T/prs.kept"; for q in "$SQ" "$XQ" "$YQ"; do cp "$q" "$q.kept"; done
jq '.tickets = {} | .ticketless_prs = [{ pr: 301, title: "fix: stray 301", branch: "fix/stray-301", since: "2026-11-29T10:00:00Z" }]' "$SQ.kept" > "$SQ"
for q in "$XQ" "$YQ"; do jq '.tickets = {}' "$q.kept" > "$q"; done
vp 301 "$SHA301" "$CLEAN"; vp 302 "$SHA302" "$CLEAN"
jq -n --arg sha "$SHA301" --arg pl "$T/vp-301.json" --arg sha2 "$SHA302" --arg pl2 "$T/vp-302.json" \
  '{ "301": { head: "fix/stray-301", base: "main", sha: $sha, state: "open", draft: false, title: "fix: stray 301", payload: $pl, checks: [["test", "SUCCESS"]] },
     "302": { head: "dependabot/npm_and_yarn/lodash-4.17.21", base: "main", sha: $sha2, state: "open", draft: false, title: "Bump lodash from 4.17.20 to 4.17.21", author: "app/dependabot", feedback: "", payload: $pl2, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
: > "$T/merges.log"; rm -f "$SS/merge-driver"/green-*; echo 2 > "$T/sleep.pass"
DESK_CONFIG="$T/config-rv.md" sweep; rm -f "$T/sleep.pass"
check "DS-1228 AC1: an empty standing queue is swept, and a Dependabot patch PR §4 Dependabot merge admits, green and clean-reviewed, merges pinned to its head" 'grep -qx "302 main $SHA302" "$T/merges.log" && echo "$out" | grep -q "#302 MERGED (a Dependabot PR)"'
check "DS-1228 AC2: an empty standing queue is swept, and a desk PR no ticket owns, green and clean-reviewed, merges pinned to its head" 'grep -qx "301 main $SHA301" "$T/merges.log" && echo "$out" | grep -q "#301 MERGED (a desk PR no ticket owns)" && echo "$out" | grep -q "merge driver up: .*base=main .*tickets=\[\]"'
check "DS-1228 AC3: a named batch with an empty queue is still skipped" '! echo "$out" | grep -q "merge driver up: .*base=feat/x" && ! echo "$out" | grep -q "merge driver up: .*base=feat/y" && echo "$out" | grep -q "batches: standing$"'
# Outside a sweep, and for a named batch inside one, a driver still needs a ticket.
out=$(bash "$B/merge-driver.sh" --tickets "" 2>&1); rc=$?
check "DS-1228: outside a sweep, --tickets still must name a ticket" '[ $rc -eq 2 ] && echo "$out" | grep -q "must name at least one ticket"'
out=$(MERGE_DRIVER_SWEEP=1 MERGE_DRIVER_ONE_LOOP=1 bash "$B/merge-driver.sh" --batch X-1 --tickets "" 2>&1); rc=$?
check "DS-1228: a named batch's loop in a sweep still must name a ticket" '[ $rc -eq 2 ] && echo "$out" | grep -q "must name at least one ticket"'
for q in "$SQ" "$XQ" "$YQ"; do mv "$q.kept" "$q"; done; mv "$T/prs.kept" "$T/prs.json"

# ---- DS-1321 AC2: a feature batch made before the driver starts, or while it runs, is watched ----
# fb <batch> <ticket> <base> <pr> <sha>: a handed-over feature batch (an epic's, on its own base) whose
# one ticket's PR is open and ready, its check still running.
fb(){ mkdir -p "$T/desk/repos/$SLUG/batches/$1"
  printf '{"version":1,"batch":"%s","epic":"%s","supervised":true,"base":"%s","started_at":"2026-12-02T17:45:00Z","approved":{},"tickets":{"%s":{"key":"%s","state":"done","branch":"fix/%s","result":{"pr":%s}}}}\n' \
    "$1" "$1" "$3" "$2" "$2" "$2" "$4" > "$T/desk/repos/$SLUG/batches/$1/queue.json"
  node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p[process.argv[2]] = { head: process.argv[3], base: process.argv[4], sha: process.argv[5], state: "open", draft: false, checks: [["test", "PENDING"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' \
    "$T/prs.json" "$4" "fix/$2" "$3" "$5"; }
fb F-1 T-5 feat/f 205 5555555555555555555555555555555555555555
# H-1 is not handed over: it is said, not covered.
mkdir -p "$T/desk/repos/$SLUG/batches/H-1"; printf '{"version":1,"batch":"H-1","epic":"H-1","base":"feat/h","approved":{},"tickets":{"T-8":{"key":"T-8","state":"running","branch":"fix/T-8"}}}\n' > "$T/desk/repos/$SLUG/batches/H-1/queue.json"
# G-1 is made at the first sweep's pause, while the driver runs.
echo "$(declare -f fb); SLUG='$SLUG' T='$T'; fb G-1 T-6 feat/g 206 6666666666666666666666666666666666666666" > "$T/sleep.hook"
echo 1 > "$T/sleep.pass"; sweep; rm -f "$T/sleep.pass"
check "DS-1321 AC2: a feature batch made before the driver started is covered, its PR logged on the first sweep" 'echo "$out" | grep -q "merge driver up: .*base=feat/f" && echo "$out" | grep -q "#205 red at 555555555: required check \"test\" is pending"'
check "DS-1321 AC2: a feature batch made while the driver runs is covered from the next sweep, its PR logged" '[ "$(echo "$out" | grep -c "^[0-9:]*Z batches: ")" = 2 ] && echo "$out" | grep -q "batches: standing F-1 G-1 X-1 Y-1" && echo "$out" | grep -q "merge driver up: .*base=feat/g" && echo "$out" | grep -q "#206 red at 666666666: required check \"test\" is pending"'
check "DS-1321: a named batch left out is said once, with why" '[ "$(echo "$out" | grep -c "batch H-1: not covered, not handed over")" = 1 ] && ! echo "$out" | grep -q "base=feat/h"'
out=$(DESK_BATCH=F-1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1)
check "DS-1321: a driver pinned to one batch says so, and watches only that one" 'echo "$out" | grep -q "pinned by DESK_BATCH=F-1: only that batch is watched" && echo "$out" | grep -q "base=feat/f" && ! echo "$out" | grep -q "base=feat/x"'
rm -rf "$T/desk/repos/$SLUG/batches/F-1" "$T/desk/repos/$SLUG/batches/G-1" "$T/desk/repos/$SLUG/batches/H-1" "$SS/batches/F-1" "$SS/batches/G-1" "$SS/batches/H-1"

# ---- signed out, the one PR list stops the driver -----------------------------------------------
touch "$T/gh.signedout"
sweep
check "a signed-out gh stops the driver, saying so" '[ $rc -eq 1 ] && echo "$out" | grep -q "FAIL: gh is signed out" && [ "$(locks)" = "- - - -" ]'
rm -f "$T/gh.signedout"

finish repo
