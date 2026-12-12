#!/usr/bin/env bash
# suite: merge driver: one driver for all of a repo's batches (offline, fake gh)
# layer: L3
# budget: 580 DS-1418 (481 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh --all-batches (merge-driver-repo.sh) over the standing batch and two named
# batches on bases of their own, set up by merge_driver_setup.sh with the repo's own paths in place of
# an explicit queue and state: one pid holds or points every batch's lock, a green PR in each batch
# merges onto that batch's base, a red base holds only its own batch, one PR list (a page at a time) serves a sweep,
# a sweep's lines are not said again on the next, and TERM lets every lock go. A desk PR no ticket owns
# into a live batch's base merges in that batch's loop; into a base no live batch owns, in a light loop
# under the standing grant, which lists a PR without desk's fence and leaves a production branch alone.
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
# sleep.hook runs once, at the next wait; sleep.hook.<k> once, at the run's k-th wait.
if [ -f "$T/sleep.hook" ]; then bash "$T/sleep.hook"; rm -f "$T/sleep.hook"; fi
k=\$(wc -l < "\$FAKE_SLEEPS" | tr -d ' ')
if [ -f "$T/sleep.hook.\$k" ]; then bash "$T/sleep.hook.\$k"; rm -f "$T/sleep.hook.\$k"; fi
# With clock holding an epoch, each sleep moves it on by its seconds; with exits.every, each lands a worker's exit.
if [ -f "$T/clock" ]; then echo \$(( \$(cat "$T/clock") + \$1 )) > "$T/clock"; fi
if [ -f "$T/exits.every" ]; then mkdir -p "$SS/exits"; touch "$SS/exits/T-9.\$(wc -l < "\$FAKE_SLEEPS" | tr -d ' ').json"; fi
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
echo 1 > "$T/sleep.pass"; rm -f "$T/idle.log" "$T/idle.atlist" "$SS/merge-driver/idle-run"; sweep; rm -f "$T/gh.atlist" "$T/sleep.pass"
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

# ---- DS-1254: idle sweeps back off across restarts, drafts are idle, and wakes come at most every 2 minutes ----
# Every batch's PR in draft. 15 one-minute slices are the 60, 120, 240 and 480s pauses; the 16th stops it.
cp "$T/prs.json" "$T/prs.kept"
node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); for (const k in p) p[k].draft = true; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json"
IR="$SS/merge-driver/idle-run"; rm -f "$IR"
idles1254(){ echo "$out" | grep -o "idle sweep [0-9]* in a row: next look in [0-9]*s" | grep -o "[0-9]*" | paste -sd" " -; }
echo 15 > "$T/sleep.pass"; sweep
check "DS-1254 AC2: a batch whose only PRs are drafts is idle" 'echo "$out" | grep -q "draft (still reviewing): #204" &&echo "$out" | grep -q "no ready batch PRs"'
check "DS-1254 AC1: idle sweeps reach a 600s pause within 15 minutes, saying idle sweep N in a row" \
  '[ "$(idles1254)" = "2 120 3 240 4 480 5 600" ] && [ "$(wc -l < "$T/sleeps" | tr -d " ")" = 16 ] && [ "$(sort -u "$T/sleeps")" = 60 ]'
sweep
check "DS-1254 AC1: a restarted driver carries on its idle run from the batch state" '[ "$(idles1254)" = "6 600" ] && [ "$(cut -d" " -f1 "$IR")" = 6 ]'
echo "5 $(( $(date +%s) - 1201 ))" > "$IR"; sweep
check "DS-1254: an idle run saved more than two longest pauses ago starts again at a minute" '[ -z "$(idles1254)" ] && [ "$(cat "$T/sleeps")" = 60 ] && [ "$(cut -d" " -f1 "$IR")" = 1 ]'
# A worker exits in every one-minute slice, on a clock the sleeps move: a pause is cut short once per
# 120s, so 8 slices give 4 wakes, not 7, and the 600s pause ends 2 minutes after the last wake.
printf '#!/usr/bin/env bash\nif [ "$*" = "+%%s" ] && [ -f "%s/clock" ]; then cat "%s/clock"; else exec /bin/date "$@"; fi\n' "$T" "$T" > "$T/stub/date"; chmod +x "$T/stub/date"
rm -f "$IR"; echo 1000000 > "$T/clock"; touch "$T/exits.every"; echo 8 > "$T/sleep.pass"; sweep
check "DS-1254 AC3: workers exiting every slice cut the idle pause short at most once every 2 minutes" \
  '[ "$(echo "$out" | grep -c "woken: a worker exited")" = 4 ] && [ "$(wc -l < "$T/sleeps" | tr -d " ")" = 9 ] && [ "$(cat "$T/clock")" = 1000540 ]'
check "DS-1254 AC4: a long idle pause still ends within 2 minutes of a worker's exit" \
  'echo "$out" | grep -A3 "idle sweep 5 in a row: next look in 600s" | grep -q "woken: a worker exited" && [ "$(idles1254)" = "2 120 3 240 4 480 5 600 6 600" ]'
rm -f "$T/clock" "$T/exits.every" "$T/stub/date" "$IR" "$T/sleep.pass"; mv "$T/prs.kept" "$T/prs.json"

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

# ---- DS-1330: an unchanged PR reuses its verdict, and the busy pause backs off while none changes ----
# #204 waits on its pending check through every sweep. Its gate reads (`pr view` with its checks, and
# `run list`) are counted across one run of sweeps: 120s, then 240s, 480s and 600s in 60s slices.
# The feature batches' PRs above are closed, so no light loop reads them.
cp "$T/prs.json" "$T/prs.1330"; jq '.["205"].state = "closed" | .["206"].state = "closed"' "$T/prs.1330" > "$T/prs.json"
gates(){ grep -c "^pr view 204 .*statusCheckRollup" "$T/gh.log"; }
runs(){ grep -c "^run list .*--commit $SHA4" "$T/gh.log"; }
checks204 PENDING; rm -f "$XS/merge-driver/green-204" "$XS/merge-driver/verdict-204.json"
echo 13 > "$T/sleep.pass"; sweep; rm -f "$T/sleep.pass"
check "DS-1330 AC1: a PR whose head and checks match its last verdict is gated once across four sweeps, with no gate reads after" '[ "$(gates)" = 1 ] && [ "$(runs)" = 1 ] && [ "$(lists)" = 4 ]'
check "DS-1330 AC4: the log says the verdict was reused, not re-read, naming its head and when it was read" 'echo "$out" | grep -Eq "#204 verdict reused at 444444444, read at [0-9]{2}:[0-9]{2}Z: its head, checks and merge state are unchanged — no gate reads"'
check "DS-1330 AC2: with no PR changed, the pause grows from 120s to 240s, 480s, then holds at 600s" \
  '[ "$(head -1 "$T/sleeps")" = 120 ] && echo "$out" | grep -q "no ready PR changed for 1 loop(s) in a row: next look in 240s" && echo "$out" | grep -q "no ready PR changed for 2 loop(s) in a row: next look in 480s" && echo "$out" | grep -q "no ready PR changed for 3 loop(s) in a row: next look in 600s" && [ "$(sed -n 2p "$T/sleeps")" = 60 ]'
# A new run reuses the kept verdict from its first sweep; during its 480s wait (the run's 6th), #204's
# check completes red.
echo "$(declare -f checks204); T='$T'; checks204 FAILURE" > "$T/sleep.hook.6"
echo 13 > "$T/sleep.pass"; sweep; rm -f "$T/sleep.pass" "$T/sleep.hook.6"
check "DS-1330 AC3: a check completing is gated afresh on the next sweep, and only then" '[ "$(gates)" = 1 ] && [ "$(runs)" = 1 ] && echo "$out" | grep -q "#204 red at 444444444: required check \"test\" is failure"'
check "DS-1330 AC3: and the pause after that sweep is back to 120s" 'echo "$out" | grep -q "next look in 480s" && [ "$(sed -n 14p "$T/sleeps")" = 120 ] && ! echo "$out" | grep -q "next look in 600s"'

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
