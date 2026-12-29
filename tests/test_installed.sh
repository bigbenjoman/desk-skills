#!/usr/bin/env bash
# suite: installed version and restart (install.sh moves running autopilot onto new code)
# layer: L3
# installed.mjs with fake merge drivers (detached, as a supervisor tick leaves them) and a fake
# launchctl and systemctl: `record` writes the commit installed from, `restart` restarts a driver waiting between
# loops with the same tickets, leaves one mid-loop, rewrites and reloads each loaded supervisor agent
# with this node, and says so in one line when nothing runs. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-installed.XXXXXX")" && pwd -P)"
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
# Every fake driver this started, or installed.mjs restart started, holding a lock or not.
cleanup(){ stop_drivers "$T"; rm -rf "$T"; }
trap cleanup EXIT
mkdir -p "$T/home" "$T/bin" "$T/fakes" "$T/repo" "$T/desk"
export HOME="$T/home"
unset DESK_CONFIG DESK_REPO_DIR DESK_REPO_ROOT DESK_SLUG DESK_STATE DESK_QUEUE DESK_AUTOPILOT_STATE DESK_DEFAULT_BRANCH DESK_GH_REPO DESK_BATCH
export DESK_CONFIG_ROOT="$T/cfg" DESK_REPO_OVERRIDE=acme/widgets DESK_HOME="$T/desk" DESK_RESTART_WAIT_MS=5000 DESK_PLATFORM=darwin
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

mkdir -p "$T/cfg/repos/acme__widgets"
cat > "$T/cfg/repos/acme__widgets/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |
EOF

# installed.mjs beside the real supervisor and the modules it imports, and a fake merge driver that
# behaves as the real one does at rest: it holds the lock, sleeps between loops, and on TERM drops the
# lock once its sleep returns. With $T/busy it is mid-loop instead (its child is not `sleep`). With
# $T/mirror.args its child is `mirror.mjs` with those arguments, a stub that only waits. With no state
# folder named, its lock is the standing batch's, and with --all-batches it is the repo's.
# shellcheck source=link_bin.sh
. "$S/link_bin.sh"
cp "$B/installed.mjs" "$B/is-main.mjs" "$T/bin/"
link_bin "$B" "$T/bin"
cat > "$T/bin/merge-driver.sh" <<EOF
#!/usr/bin/env bash
echo "\$(pwd) \$*" >> "$T/driver.calls"
echo "\$DESK_AUTOPILOT_STATE|\${DESK_QUEUE:-}|\${DESK_BATCH:-}" >> "$T/driver.env"
env | grep '^DESK_' | sort > "$T/driver.fullenv"
D="\${DESK_AUTOPILOT_STATE:-$HOME/.desk-autopilot/acme__widgets}/merge-driver.lock.d"
case "\$*" in *--all-batches*) D="\${D%/merge-driver.lock.d}/merge-driver/repo.lock.d" ;; esac
mkdir -p "\$D"; echo \$\$ > "\$D/pid"
trap 'rm -rf "\$D"; exit 143' TERM
while true; do if [ -f "$T/busy" ]; then tail -f /dev/null; elif [ -f "$T/mirror.args" ]; then node "$T/mirror/mirror.mjs" \$(cat "$T/mirror.args"); else sleep 30; fi; done
EOF
mkdir -p "$T/mirror"; echo 'setTimeout(() => {}, 30000);' > "$T/mirror/mirror.mjs"
# With $T/linger.n holding N, a bootout returns while the job is still torn down: the next N prints
# still find it, and a bootstrap before it has gone fails. With $T/bsfail holding N, the next N
# bootstraps fail as launchd's generic I/O error does.
cat > "$T/fakes/launchctl" <<EOF
#!/bin/sh
echo "\$@" >> "$T/launchctl.calls"
fail(){ printf 'Bootstrap failed: 5: Input/output error\nTry re-running the command as root for richer errors.\n' >&2; exit 5; }
case "\$1" in
  print) [ -f "$T/loaded" ] || exit 1
    [ -f "$T/linger" ] || exit 0
    n=\$(cat "$T/linger")
    if [ "\$n" -gt 0 ]; then echo \$((n - 1)) > "$T/linger"; else rm -f "$T/linger" "$T/loaded"; exit 1; fi ;;
  bootstrap) [ -f "$T/linger" ] && fail
    n=\$(cat "$T/bsfail" 2>/dev/null || echo 0)
    if [ "\$n" -gt 0 ]; then echo \$((n - 1)) > "$T/bsfail"; fail; fi
    touch "$T/loaded" ;;
  bootout) if [ -f "$T/linger.n" ]; then mv "$T/linger.n" "$T/linger"; else rm -f "$T/loaded"; fi ;;
esac
EOF
chmod +x "$T/bin/merge-driver.sh" "$T/fakes/launchctl"
export PATH="$T/fakes:$PATH"

ST="$HOME/.desk-autopilot/acme__widgets"; mkdir -p "$ST"
# The batch state directory the next driver() uses: the standing batch's unless DST names another.
DST=""
count(){ if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
held(){ cat "${DST:-$ST}/merge-driver.lock.d/pid" 2>/dev/null; }
# A driver started as a tick leaves it: detached, so it is no child of this shell. Waits for its lock.
driver(){
  rm -rf "${DST:-$ST}/merge-driver.lock.d"
  (cd "$T/repo" && DESK_AUTOPILOT_STATE="${DST:-$ST}" "$T/bin/merge-driver.sh" "$@" </dev/null >/dev/null 2>&1 &)
  i=0; while [ -z "$(held)" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
  # and for it to reach its sleep (or, busy, its tail)
  i=0; while ! pgrep -P "$(held)" >/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
}
restart(){ node "$T/bin/installed.mjs" restart 2>&1; }

# ---- AC4: the installed version -----------------------------------------------------------------
G="$T/checkout"; git init -q "$G"; git -C "$G" -c user.name=t -c user.email=t@t commit -q --allow-empty -m one
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1); rc=$?
head_sha="$(git -C "$G" rev-parse HEAD)"
check "AC4: record exits 0 and prints the commit" '[ $rc -eq 0 ] && [ "$out" = "$head_sha" ]'
check "AC4: installed.json under DESK_HOME holds the commit it was installed from" 'grep -q "\"commit\": \"$head_sha\"" "$T/desk/installed.json" && grep -q "\"from\": \"$G\"" "$T/desk/installed.json"'
out=$(node "$T/bin/installed.mjs" version)
check "AC4: version prints it back" '[ "$out" = "$head_sha" ]'
out=$(node "$T/bin/installed.mjs" record "$T/repo" 2>&1); rc=$?
check "AC4: a directory that is not a checkout replaces the commit with a version of its own, and says so" '[ $rc -eq 0 ] && grep -q "^unversioned-.* (not a git checkout)$" <<< "$out" && ! grep -q "$head_sha" "$T/desk/installed.json" && grep -q "\"commit\": \"unversioned-" "$T/desk/installed.json"'
check "AC4: so what started at the commit before it reads as old code" 'node --input-type=module -e "import { oldCode } from \"$T/bin/installed.mjs\"; process.exit(oldCode(\"$head_sha\") ? 0 : 1)"'
# ---- issue-1455: an install that moves the commit is recorded for the release watch ---------------
RJ="$HOME/.desk-autopilot/maintenance/releases.jsonl"
check "issue-1455: a first install, and one from a source with no commit, record no release" '[ ! -f "$RJ" ]'
node "$T/bin/installed.mjs" record "$G" >/dev/null 2>&1
check "issue-1455: nor does a move from an unversioned install, whose from is no commit" '[ ! -f "$RJ" ]'
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1)
check "issue-1455 AC2: reinstalling the same commit adds no row" '[ "$out" = "$head_sha" ] && [ ! -f "$RJ" ]'
git -C "$G" -c user.name=t -c user.email=t@t commit -q --allow-empty -m two
git -C "$G" -c user.name=t -c user.email=t@t commit -q --allow-empty -m three
new_sha="$(git -C "$G" rev-parse HEAD)"
git -C "$G" update-ref refs/remotes/origin/main "$new_sha"
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1); rc=$?
check "issue-1455 AC1: a move from A to B adds one row: from A, to B, its time and the merges between them" '[ $rc -eq 0 ] && [ "$out" = "$new_sha" ] && [ "$(count "$RJ")" = 1 ] && jq -e --arg a "$head_sha" --arg b "$new_sha" "select(.from == \$a and .to == \$b and .merges == 2 and (.at | test(\"^[0-9]{4}-\")))" "$RJ" >/dev/null'
check "issue-1455 AC4: the release it replaced is held from pruning until the watch judges it" 'grep -qx "$head_sha" "$T/desk/releases/.held"'
node "$T/bin/installed.mjs" record "$G" >/dev/null 2>&1
check "issue-1455 AC2: a second install with nothing new adds none" '[ "$(count "$RJ")" = 1 ]'
# Only a clean move forward along origin/main is a release: a trip pins `from` and reverts main's merges
# between the two, so a move off main, back, or with uncommitted changes is said and not recorded.
echo f > "$G/f"; git -C "$G" add f; git -C "$G" -c user.name=t -c user.email=t@t commit -q -m four
four_sha="$(git -C "$G" rev-parse HEAD)"
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1); rc=$?
check "issue-1455: a move to a commit not on origin/main adds no row, and says so" '[ $rc -eq 0 ] && [ "$(count "$RJ")" = 1 ] && grep -q "is not recorded for the release watch: it is not on origin/main" <<< "$out"'
br="$(git -C "$G" branch --show-current)"; git -C "$G" checkout -q --detach "$new_sha"
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1); rc=$?
check "issue-1455: a move back to an older commit adds no row, and says so" '[ $rc -eq 0 ] && [ "$(count "$RJ")" = 1 ] && grep -q "is not an ancestor of it" <<< "$out"'
git -C "$G" checkout -q "$br"; git -C "$G" update-ref refs/remotes/origin/main "$four_sha"; echo changed > "$G/f"
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1); rc=$?
check "issue-1455: a move from a checkout with uncommitted changes adds no row, and says so" '[ $rc -eq 0 ] && [ "$(count "$RJ")" = 1 ] && grep -q "the checkout has uncommitted changes" <<< "$out"'
git -C "$G" checkout -q -- f
head_sha="$four_sha"
# ---- DS-2028: whether the installed release holds a merge -----------------------------------------
holds(){ node --input-type=module -e "import { releaseHolds } from '$T/bin/installed.mjs'; console.log(JSON.stringify(releaseHolds(JSON.parse(process.argv[1]), process.argv[2])));" "$1" "${2:-acme/desk}" 2>&1; }
git -C "$G" remote add origin https://github.com/Acme/desk.git
git -C "$G" checkout -q --detach "$new_sha"; node "$T/bin/installed.mjs" record "$G" >/dev/null 2>&1
out="$(holds "[\"$new_sha\"]") $(holds "[\"$four_sha\"]") $(holds "[\"$four_sha\",\"$new_sha\"]")"
check "DS-2028 AC11: the release holds its own commit, not one after it, and a merge that landed under either name" '[ "$out" = "{\"holds\":true} {\"holds\":false,\"note\":\"installed: ${new_sha:0:12}\"} {\"holds\":true}" ]'
out="$(holds "[\"$(printf 'b%.0s' $(seq 40))\"]") $(holds '[null]')"
check "DS-2028 AC11: a merge not fetched, or not recorded yet, is in no release" '[ "$out" = "{\"holds\":false,\"note\":\"installed: ${new_sha:0:12}\"} {\"holds\":false,\"note\":\"its merge commit is not recorded yet\"}" ]'
out="$(holds "[\"$four_sha\"]" acme/widgets)"
check "DS-2028 AC11: another repo's merge waits for no release" '[ "$out" = "{\"holds\":true}" ]'
git -C "$G" remote remove origin
out="$(holds "[\"$new_sha\"]")"
check "DS-2028 AC11: a checkout that names no repo is an error, not an answer" 'grep -q "^{\"error\":\".*names no GitHub repo\"}$" <<< "$out"'
git -C "$G" checkout -q "$br"; node "$T/bin/installed.mjs" record "$G" >/dev/null 2>&1
rm -f "$RJ"
# ---- DS-810: a driver records the version of the release it runs from ----------------------------
# Two release folders under a desk home of their own: relA (commit aaa1), relB (bbb2, installed), and
# relC with no release.json. `current` links to relB, as install.sh leaves it.
RH="$T/relhome"
for r in relA relB relC; do
  mkdir -p "$RH/releases/$r/bin"; cp "$B/installed.mjs" "$B/is-main.mjs" "$RH/releases/$r/bin/"
  link_bin "$B" "$RH/releases/$r/bin"
done
printf '{"commit":"aaa1","release":"relA"}\n' > "$RH/releases/relA/release.json"
printf '{"commit":"bbb2","release":"relB"}\n' > "$RH/releases/relB/release.json"
printf '{"commit":"bbb2","release":"relB"}\n' > "$RH/installed.json"
ln -s releases/relB "$RH/current"
running(){ DESK_HOME="$RH" node "$1/installed.mjs" running; }
# old_lock <version>: whether a driver lock holding <version> reads as old code, as desk-q and the
# supervisor read it (oldCode of lockVersion).
old_lock(){ mkdir -p "$T/lk/merge-driver.lock.d"; printf '%s\n' "$1" > "$T/lk/merge-driver.lock.d/version"
  DESK_HOME="$RH" node --input-type=module -e "import { oldCode, lockVersion } from \"$RH/releases/relB/bin/installed.mjs\"; console.log(oldCode(lockVersion(\"$T/lk\")))"; }
out=$(running "$RH/releases/relA/bin")
check "DS-810 AC1: a script run from an older release prints that release's commit, not the installed one" '[ "$out" = aaa1 ]'
check "DS-810 AC2/AC3: so the lock it writes reads as old code" '[ "$(old_lock "$out")" = true ]'
out=$(running "$RH/releases/relB/bin")
check "DS-810 AC4: a script run from the installed release prints the installed commit" '[ "$out" = bbb2 ] && [ "$(old_lock "$out")" = false ]'
out=$(running "$RH/current/bin")
check "DS-810 AC4: and run through the current link it reads the release the link resolves to" '[ "$out" = bbb2 ]'
out=$(running "$RH/releases/relC/bin")
check "DS-810: a release with no release.json prints release-<name>, as rollback records it" '[ "$out" = release-relC ] && [ "$(old_lock "$out")" = true ]'
out=$(running "$T/bin")
check "DS-810: outside a release folder it prints the installed commit" '[ "$out" = bbb2 ]'

node "$T/bin/installed.mjs" record "$G" >/dev/null
check "DS-760: a clean checkout records dirty false" 'grep -q "\"dirty\": false" "$T/desk/installed.json"'
mkdir -p "$G/.playwright-mcp"; echo x > "$G/.playwright-mcp/log"; echo x > "$G/scratch.txt"
out=$(node "$T/bin/installed.mjs" record "$G" 2>&1)
check "DS-760 AC1: a checkout whose only changes are untracked files records dirty false" '[ "$out" = "$head_sha" ] && grep -q "\"dirty\": false" "$T/desk/installed.json"'
echo one > "$G/tracked.txt"; gc0(){ git -C "$G" -c user.name=t -c user.email=t@t "$@"; }
gc0 add tracked.txt; gc0 commit -q -m two; head_sha="$(git -C "$G" rev-parse HEAD)"; echo two > "$G/tracked.txt"
# stdout only: the release watch's note that a dirty move is not recorded goes to stderr (issue-1455)
out=$(node "$T/bin/installed.mjs" record "$G" 2>/dev/null)
check "DS-760 AC2: a checkout with a modified tracked file records dirty true" '[ "$out" = "$head_sha (with uncommitted changes)" ] && grep -q "\"dirty\": true" "$T/desk/installed.json"'
git -C "$G" checkout -q -- tracked.txt
node "$T/bin/installed.mjs" record "$G" >/dev/null

# ---- AC6: nothing running ------------------------------------------------------------------------
out=$(restart); rc=$?
check "AC6: with nothing running, nothing restarts and one line says so" '[ $rc -eq 0 ] && [ "$out" = "nothing to restart: no merge driver or supervisor agent is running" ] && [ "$(count "$T/launchctl.calls")" = 0 ]'

# ---- AC1: a driver between loops is restarted with the same tickets -----------------------------
driver --tickets "A B" --deps "B:A,C D:A" --log
old="$(held)"
out=$(restart); rc=$?
new="$(held)"
check "AC1: restart exits 0" '[ $rc -eq 0 ]'
check "AC1: the old driver is stopped" '! kill -0 "$old" 2>/dev/null'
check "AC1: a new driver holds the lock" '[ -n "$new" ] && [ "$new" != "$old" ] && kill -0 "$new"'
check "AC1: it is started from the repo root with the same tickets and deps, logging" '[ "$(tail -1 "$T/driver.calls")" = "$T/repo --tickets A B --deps B:A,C D:A --log" ]'
check "AC1: the line names it as restarted on the new code" 'grep -q "^merge driver for acme__widgets: restarted on the new code (pid $old -> $new) for A B$" <<< "$out"'
check "DS-306 AC5: the standing batch's driver gets its state folder and no queue or batch of its own, as before" '[ "$(tail -1 "$T/driver.env")" = "$ST||" ]'

kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done

# ---- DS-313 AC1: an update run from another repo's shell passes none of its per-repo values on ----
driver --tickets "A" --log
old="$(held)"
out=$(DESK_DEFAULT_BRANCH=feat/other-repo DESK_BATCH=OTHER-1 DESK_GH_REPO=other/repo DESK_QUEUE=/x/queue.json DESK_REPO_ROOT=/x/other restart)
new="$(held)"
check "DS-313 AC1: the driver is restarted" '[ -n "$new" ] && [ "$new" != "$old" ] && grep -q "restarted on the new code (pid $old -> $new)" <<< "$out"'
check "DS-313 AC1: its environment carries no inherited base, batch, repo or queue" '! grep -qE "^DESK_(DEFAULT_BRANCH|BATCH|GH_REPO|QUEUE|REPO_ROOT)=" "$T/driver.fullenv"'
check "DS-313 AC1: it keeps its own repo root and state" 'grep -qx "DESK_REPO_DIR=$T/repo" "$T/driver.fullenv" && grep -qx "DESK_AUTOPILOT_STATE=$ST" "$T/driver.fullenv" && grep -qx "DESK_HOME=$T/desk" "$T/driver.fullenv"'
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done

# ---- a restart run from an older release starts the driver from the installed one ----
# A tick loaded from release relOld while `current` names relNew (an install landed mid-tick): the
# driver it starts again runs relNew's merge-driver.sh, for a batch's driver and for the repo's one.
for r in relOld relNew; do
  mkdir -p "$T/desk/releases/$r/bin"; cp "$T/bin/installed.mjs" "$T/bin/merge-driver.sh" "$T/desk/releases/$r/bin/"
  link_bin "$T/bin" "$T/desk/releases/$r/bin"
done
ln -sfn releases/relNew "$T/desk/current"
args_of(){ ps -o args= -p "$1" 2>/dev/null; }
rm -rf "$ST/merge-driver.lock.d"
(cd "$T/repo" && DESK_AUTOPILOT_STATE="$ST" "$T/desk/releases/relOld/bin/merge-driver.sh" --tickets "A" --log </dev/null >/dev/null 2>&1 &)
i=0; while { [ -z "$(held)" ] || ! pgrep -P "$(held)" >/dev/null; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
old="$(held)"
out=$(node "$T/desk/releases/relOld/bin/installed.mjs" restart 2>&1); new="$(held)"
check "issue-1727 AC1: the batch driver a restart from release A starts runs release B's merge-driver.sh" '[ -n "$new" ] && [ "$new" != "$old" ] && grep -q "/releases/relNew/bin/merge-driver.sh --tickets A --log" <<< "$(args_of "$new")"'
check "issue-1727 AC3: and the line that says it restarted on the new code names that driver" 'grep -q "restarted on the new code (pid $old -> $new)" <<< "$out"'
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
RLK="$ST/merge-driver/repo.lock.d"; rheld(){ cat "$RLK/pid" 2>/dev/null; }
rm -rf "$RLK"
(cd "$T/repo" && DESK_AUTOPILOT_STATE="$ST" "$T/desk/releases/relOld/bin/merge-driver.sh" --all-batches --log </dev/null >/dev/null 2>&1 &)
i=0; while { [ -z "$(rheld)" ] || ! pgrep -P "$(rheld)" >/dev/null; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
old="$(rheld)"
out=$(node "$T/desk/releases/relOld/bin/installed.mjs" restart 2>&1); new="$(rheld)"
check "issue-1727 AC1: the repo's one driver (restartRepo) is started again from release B too" '[ -n "$new" ] && [ "$new" != "$old" ] && grep -q "/releases/relNew/bin/merge-driver.sh --all-batches --log" <<< "$(args_of "$new")" && grep -q "restarted on the new code (pid $old -> $new), as the repo.s one driver" <<< "$out"'
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(rheld)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -rf "$RLK" "$T/desk/current" "$T/desk/releases/relOld" "$T/desk/releases/relNew"

# ---- DS-670: a process list over Node's 1 MB default cap, and ps failing --------------------------
# A stub ps prints over 2 MB of rows (a dozen workers' prompts) ahead of the real list, or fails.
REALPS="$(command -v ps)"
node -e 'let s = ""; for (let i = 0; i < 2200; i++) s += `${9000000 + i} 1 node ${"x".repeat(1000)}\n`; process.stdout.write(s)' > "$T/ps.pad"
cat > "$T/fakes/ps" <<EOF
#!/bin/sh
[ -f "$T/ps.fail" ] && { echo "ps: cannot read the process table" >&2; exit 1; }
[ -f "$T/ps.big" ] && cat "$T/ps.pad"
exec "$REALPS" "\$@"
EOF
chmod +x "$T/fakes/ps"
touch "$T/ps.big"
driver --tickets "A" --log
old="$(held)"
out=$(restart)
new="$(held)"
check "DS-670 AC1: with over 1 MB of ps rows ahead of it, the idle driver is restarted" '[ -n "$new" ] && [ "$new" != "$old" ] && grep -q "^merge driver for acme__widgets: restarted on the new code (pid $old -> $new) for A$" <<< "$out"'
touch "$T/ps.fail"
out=$(restart)
check "DS-670 AC4: when ps fails, the driver is left running and the line says ps could not be read" '[ "$(held)" = "$new" ] && grep -q "^merge driver for acme__widgets (pid $new): left running on the old code, ps could not be read (ps: cannot read the process table)$" <<< "$out"'
rm -f "$T/ps.fail" "$T/ps.big"
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done

# ---- AC2: a driver mid-loop is left running ------------------------------------------------------
touch "$T/busy"; driver --tickets "A" --log; rm -f "$T/busy"
busy="$(held)"; n=$(count "$T/driver.calls")
out=$(restart)
check "AC2: a driver mid-loop is left running" 'kill -0 "$busy" && [ "$(held)" = "$busy" ] && [ "$(count "$T/driver.calls")" = "$n" ]'
check "AC2: the line names it and says when it moves to the new code" 'grep -q "^merge driver for acme__widgets (pid $busy): left running on the old code, it is mid-loop and may be merging; a supervisor tick moves it to the new code once it waits between loops$" <<< "$out"'
kill "$busy" 2>/dev/null; pkill -P "$busy"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -rf "$ST/merge-driver.lock.d"

# ---- DS-2088: a driver waiting on the GitHub mirror is between loops; on any other node command it is not ----
echo "wait acme/widgets --since 1 --timeout 60" > "$T/mirror.args"; driver --tickets "A" --log; old="$(held)"
# The wait's own arguments, in ps, before the restart reads them.
i=0; while ! pgrep -P "$old" -f 'mirror\.mjs wait' >/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
kid="$(pgrep -P "$old")"
out=$(restart); new="$(held)"
check "DS-2088 AC1: a driver whose only child is mirror.mjs wait is restarted on the new code" '[ -n "$old" ] && [ -n "$new" ] && [ "$new" != "$old" ] && ! kill -0 "$old" 2>/dev/null && grep -q "^merge driver for acme__widgets: restarted on the new code (pid $old -> $new) for A$" <<< "$out"'
check "DS-2088 AC1: and its mirror wait is stopped with it" '[ -n "$kid" ] && ! kill -0 "$kid" 2>/dev/null'
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
echo "touch acme/widgets 7" > "$T/mirror.args"; driver --tickets "A" --log; rm -f "$T/mirror.args"
busy="$(held)"; n=$(count "$T/driver.calls")
i=0; while ! pgrep -P "$busy" -f 'mirror\.mjs touch' >/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
out=$(restart)
check "DS-2088 AC3: one whose child is another node command is left running, as mid-loop" 'kill -0 "$busy" && [ "$(held)" = "$busy" ] && [ "$(count "$T/driver.calls")" = "$n" ] && grep -q "^merge driver for acme__widgets (pid $busy): left running on the old code, it is mid-loop" <<< "$out"'
kill "$busy" 2>/dev/null; pkill -P "$busy"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -rf "$ST/merge-driver.lock.d"

# ---- DS-306 AC3: a named batch's driver is restarted on that batch's queue and state folder ------
DST="$ST/batches/X-1"; mkdir -p "$DST" "$ST/batches/.done"
driver --tickets "X-2 X-3" --log
old="$(held)"
out=$(restart); rc=$?
new="$(held)"
check "DS-306 AC3: the named batch's driver is stopped and a new one holds its lock" '[ $rc -eq 0 ] && ! kill -0 "$old" 2>/dev/null && [ -n "$new" ] && [ "$new" != "$old" ] && kill -0 "$new"'
check "DS-306 AC3: it acts on X-1's state folder and queue, as batch X-1" '[ "$(tail -1 "$T/driver.env")" = "$DST|$T/desk/repos/acme__widgets/batches/X-1/queue.json|X-1" ]'
check "DS-306 AC3: with the same tickets, from the repo root" '[ "$(tail -1 "$T/driver.calls")" = "$T/repo --tickets X-2 X-3 --log" ]'
check "DS-306 AC3: the line names the batch" 'grep -q "^merge driver for acme__widgets batch X-1: restarted on the new code (pid $old -> $new) for X-2 X-3$" <<< "$out"'
check "DS-306 AC3: and it is the only driver restarted" '[ "$(grep -c "^merge driver" <<< "$out")" = 1 ]'
kill "$new" 2>/dev/null; pkill -P "$new"
i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -rf "$DST/merge-driver.lock.d"; DST=""

# ---- DS-972: a repo's per-batch drivers restart as its one driver for all its batches -----------
for q in "$T/desk/repos/acme__widgets/queue.json" "$T/desk/repos/acme__widgets/batches/X-1/queue.json"; do
  mkdir -p "$(dirname "$q")"; printf '{"version":1,"batch":"b","supervised":true,"approved":{},"tickets":{}}\n' > "$q"
done
driver --tickets "A" --log; olds="$(held)"
DST="$ST/batches/X-1"; driver --tickets "X-2" --log; oldx="$(held)"; DST=""
n=$(count "$T/driver.calls")
out=$(restart); rc=$?
RL="$ST/merge-driver/repo.lock.d"; rheld(){ cat "$RL/pid" 2>/dev/null; }
new="$(rheld)"
check "DS-972: the standing batch's and X-1's drivers are both stopped" '[ $rc -eq 0 ] && ! kill -0 "$olds" 2>/dev/null && ! kill -0 "$oldx" 2>/dev/null'
check "DS-972: one driver for all the batches takes their place, from the repo root, naming no state, queue or batch" '[ "$(count "$T/driver.calls")" = $((n + 1)) ] && [ "$(tail -1 "$T/driver.calls")" = "$T/repo --all-batches --log" ] && [ "$(tail -1 "$T/driver.env")" = "||" ] && [ -n "$new" ] && kill -0 "$new"'
check "DS-972: the lines say the standing one restarted as the repo's one driver, and X-1's left to it" 'grep -q "^merge driver for acme__widgets: restarted on the new code (pid $olds -> $new), as the repo.s one driver for all its batches$" <<< "$out" && grep -q "^merge driver for acme__widgets batch X-1 (pid $oldx): stopped, and the repo.s one driver (pid $new) merges for its batch from its next sweep$" <<< "$out"'
# The release report (maintenance.mjs restartedDrivers) reads a restart by this pattern.
read_restart=$(node -e 'process.exit(/^\s*merge driver for (.+?): restarted on the new code \(pid (\d+) -> (\d+)\)/.test(process.argv[1]) ? 0 : 1)' "$(grep "restarted on the new code" <<< "$out")" && echo yes)
check "DS-972: the release report reads the repo's one driver's restart line" '[ "$read_restart" = yes ]'
# The one driver points X-1's lock too: it is listed, and restarted, once.
mkdir -p "$ST/batches/X-1/merge-driver.lock.d"; echo "$new" > "$ST/batches/X-1/merge-driver.lock.d/pid"
i=0; while ! pgrep -P "$new" >/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
out=$(restart)
new2="$(rheld)"
check "DS-972: the repo's one driver, pointing X-1's lock, restarts once as the one driver" '[ "$(grep -c "^merge driver" <<< "$out")" = 1 ] && grep -q "(pid $new -> $new2), as the repo.s one driver" <<< "$out" && [ "$(tail -1 "$T/driver.calls")" = "$T/repo --all-batches --log" ]'
kill "$new2" 2>/dev/null; pkill -P "$new2"
i=0; while [ -n "$(rheld)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -rf "$RL" "$ST/merge-driver.lock.d" "$ST/batches/X-1/merge-driver.lock.d" "$T/desk/repos/acme__widgets"

# ---- AC3: a loaded supervisor agent is rewritten with this node and reloaded --------------------
AG="$HOME/Library/LaunchAgents"; PL="$AG/com.desk-skills.supervisor.acme__widgets.plist"; mkdir -p "$AG"
cat > "$PL" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>com.desk-skills.supervisor.acme__widgets</string>
	<key>ProgramArguments</key>
	<array>
		<string>/gone/node</string>
		<string>$T/bin/supervisor.mjs</string>
		<string>tick</string>
	</array>
	<key>WorkingDirectory</key>
	<string>$T/repo</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>/usr/bin:/bin</string>
		<key>DESK_REPO_DIR</key>
		<string>$T/repo</string>
		<key>DESK_HOME</key>
		<string>$T/desk</string>
	</dict>
	<key>StartInterval</key>
	<integer>240</integer>
</dict>
</plist>
EOF
out=$(restart)
check "AC3: an agent that is not loaded is left alone" '[ "$out" = "nothing to restart: no merge driver or supervisor agent is running" ] && grep -q "/gone/node" "$PL"'
touch "$T/loaded"
out=$(restart); rc=$?
NODE="$(node -p process.execPath)"
check "AC3: restart exits 0 and says the agent was reloaded" '[ $rc -eq 0 ] && grep -q "^supervisor com.desk-skills.supervisor.acme__widgets: rewritten with node $NODE and reloaded$" <<< "$out"'
check "AC3: the plist names this node, not the stale one" 'grep -q "<string>$NODE</string>" "$PL" && ! grep -q "/gone/node" "$PL"'
check "AC3: the agent keeps its interval and working directory" 'grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>240</integer>" && grep -A1 "<key>WorkingDirectory</key>" "$PL" | grep -q "$T/repo"'
check "AC3: the agent is booted out and bootstrapped again" 'grep -q "^bootout gui/[0-9]*/com.desk-skills.supervisor.acme__widgets$" "$T/launchctl.calls" && grep -q "^bootstrap gui/[0-9]* $PL$" "$T/launchctl.calls"'
check "AC5: the plist records the installed version the agent was loaded at" 'grep -A1 "<key>DESK_AGENT_VERSION</key>" "$PL" | grep -q "<string>$head_sha</string>"'
n=$(grep -c "^bootstrap" "$T/launchctl.calls")
out=$(restart)
check "AC3: an unchanged agent is still reloaded" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = $((n + 1)) ]'

# ---- DS-1353: a reload racing the bootout of a running agent ----------------------------------------
export DESK_BOOTSTRAP_BACKOFF_MS=20
echo 2 > "$T/linger.n"; echo 1 > "$T/bsfail"; : > "$T/launchctl.calls"
out=$(restart); rc=$?
seq="$(grep -A5 "^bootout " "$T/launchctl.calls" | cut -d" " -f1 | tr "\n" " ")"
check "DS-1353 AC1: after bootout it waits until the label is no longer loaded before it bootstraps" \
  '[ "$seq" = "bootout print print print bootstrap bootstrap " ]'
check "DS-1353 AC2: a bootstrap that fails once is retried, and the agent is reloaded and loaded" \
  '[ $rc -eq 0 ] && grep -q "^supervisor com.desk-skills.supervisor.acme__widgets: rewritten with node $NODE and reloaded$" <<< "$out" && [ -f "$T/loaded" ]'
# install.sh's restart step, which counts each agent left unreloaded in the install's warnings.
fn="$(sed -n '/^restart_running() {/,/^}/p' "$S/../install.sh")"
check "DS-1353: restart_running is found in install.sh" '[ -n "$fn" ]'
eval "$fn"
WARNINGS=0; RUNNING=""; DESKDIR="$T"
warn(){ printf '  WARN  %s\n' "$1"; WARNINGS=$((WARNINGS + 1)); }
show_err(){ printf '%s\n' "$1"; }
echo 9 > "$T/bsfail"; : > "$T/launchctl.calls"
restart_running > "$T/rr.out"
out="$(cat "$T/rr.out")"
check "DS-1353 AC2: a bootstrap that keeps failing is tried four times" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = 4 ] && [ ! -f "$T/loaded" ]'
check "DS-1353 AC3: an agent left unloaded is in the install's warning count, with launchd's error on one line" \
  '[ "$WARNINGS" = 1 ] && [[ "$out" == *"  WARN  supervisor com.desk-skills.supervisor.acme__widgets: could not be reloaded: supervisor: "*" failed 4 times: Bootstrap failed: 5: Input/output error Try re-running the command as root for richer errors"* ]]'
check "DS-1353 AC3: its line says it is off and how to turn it back on" \
  '[[ "$out" == *"richer errors. It is off now, so no passes run. Turn it back on: desk-q widgets supervisor on"* ]]'
# With another configured repo also named widgets, desk-q knows this one as acme/widgets.
mkdir -p "$T/cfg/repos/other__widgets"; : > "$T/cfg/repos/other__widgets/config.md"
touch "$T/loaded"; echo 9 > "$T/bsfail"
out=$(restart)
check "DS-1353 AC3: where two repos share its name, the line names it as desk-q does, owner/name" \
  '[[ "$out" == *"Turn it back on: desk-q acme/widgets supervisor on"* ]]'
rm -rf "$T/cfg/repos/other__widgets"
# Another repo's config that cannot be read still gives the line: configuredRepos reads that repo by
# its slug (ghRepoOfSlug), so the name desk-q shows for this one is unchanged.
mkdir -p "$T/cfg/repos/broken__repo/config.md"
touch "$T/loaded"; echo 9 > "$T/bsfail"
out=$(restart); rc=$?
check "DS-1353 AC3: an unreadable config elsewhere still gives the line, naming the repo as desk-q does" \
  '[ $rc -eq 0 ] && [[ "$out" == *"Turn it back on: desk-q widgets supervisor on"* ]]'
rm -rf "$T/bsfail" "$T/cfg/repos/broken__repo"

# ---- #735: a loaded systemd supervisor is rewritten with this node and restarted, as on Linux -----
cat > "$T/fakes/systemctl" <<EOF
#!/bin/sh
echo "\$@" >> "$T/systemctl.calls"
case "\$2" in
  is-active) [ -f "$T/active" ] ;;
  enable) touch "$T/active" ;;
  disable) rm -f "$T/active" ;;
  restart) [ -f "$T/active" ] ;;
esac
EOF
printf '#!/bin/sh\necho Linger=yes\n' > "$T/fakes/loginctl"
chmod +x "$T/fakes/systemctl" "$T/fakes/loginctl"
# The launchd agent above goes, so nothing below can read it.
rm -f "$PL" "$T/loaded"
export DESK_PLATFORM=linux XDG_CONFIG_HOME="$T/xdg"
UD="$T/xdg/systemd/user"; SV="$UD/com.desk-skills.supervisor.acme__widgets.service"; TM="$UD/com.desk-skills.supervisor.acme__widgets.timer"
mkdir -p "$UD"
cat > "$SV" <<EOF
[Unit]
Description=desk-skills supervisor for acme__widgets

[Service]
Type=oneshot
ExecStart="/gone/node" "$T/bin/supervisor.mjs" tick
WorkingDirectory=$T/repo
Environment="PATH=/usr/bin:/bin"
Environment="DESK_REPO_DIR=$T/repo"
Environment="DESK_HOME=$T/desk"
KillMode=process
EOF
printf '[Unit]\nDescription=x\n\n[Timer]\nOnActiveSec=0\nOnUnitActiveSec=240s\nAccuracySec=1s\n\n[Install]\nWantedBy=timers.target\n' > "$TM"
rm -f "$T/active"
out=$(restart)
check "#735: a timer that is not active is left alone" '[ "$out" = "nothing to restart: no merge driver or supervisor agent is running" ] && grep -q "/gone/node" "$SV"'
touch "$T/active"
out=$(restart); rc=$?
check "#735: restart exits 0 and says the unit was reloaded" '[ $rc -eq 0 ] && grep -q "^supervisor com.desk-skills.supervisor.acme__widgets: rewritten with node $NODE and reloaded$" <<< "$out"'
check "#735: the service names this node, not the stale one, and keeps its working directory" 'grep -qF "ExecStart=\"$NODE\"" "$SV" && ! grep -q "/gone/node" "$SV" && grep -qxF "WorkingDirectory=$T/repo" "$SV"'
check "#735: the timer keeps its interval and is restarted" 'grep -qx "OnUnitActiveSec=240s" "$TM" && grep -qx -- "--user restart com.desk-skills.supervisor.acme__widgets.timer com.desk-skills.supervisor.acme__widgets.path" "$T/systemctl.calls"'
check "DS-695: a timer installed before the exit watch gets its path unit as it is reloaded" 'grep -q "^PathChanged=.*/exits$" "$UD/com.desk-skills.supervisor.acme__widgets.path"'
out=$(node --input-type=module -e "import { agentVersion } from '$T/bin/installed.mjs'; console.log(agentVersion('acme__widgets'))")
check "#735 AC5: the service records the installed version the timer was loaded at" '[ "$out" = "$head_sha" ]'
unset XDG_CONFIG_HOME; export DESK_PLATFORM=darwin

# ---- the --tickets and --deps a driver's command line gives -------------------------------------
out=$(node --input-type=module -e "
import { driverArgs } from '$T/bin/installed.mjs';
console.log(JSON.stringify([
  driverArgs('/bin/bash /x/merge-driver.sh --tickets A,B C --log --deps D:A,B'),
  driverArgs('bash /x/merge-driver.sh --log'),
  driverArgs('node /x/other.mjs --tickets A'),
  driverArgs('/bin/bash /x/merge-driver.sh --all-batches --log'),
]));")
check "driverArgs reads comma or space separated tickets, keeps each deps entry, and needs tickets or --all-batches" '[ "$out" = "[{\"tickets\":[\"A\",\"B\",\"C\"],\"deps\":[\"D:A,B\"]},null,null,{\"tickets\":[],\"deps\":[],\"all\":true}]" ]'

# ---- install.sh installs only desk's release: the default branch, not behind origin ----------------
# A scratch origin and a checkout cloned from it. guard <dir> [args] runs install.sh's checkout guard,
# taken from install.sh, as that checkout's installer: it prints INSTALLING once the guard lets it on.
SRCSH="$S/../install.sh"
gc(){ git -C "$1" -c user.name=t -c user.email=t@t "${@:2}"; }
GUARD="$T/guard.sh"
{ echo 'set -euo pipefail; SRC="$1"; shift; WARNINGS=0'
  sed -n '/^YES=0$/,/^done$/p; /^has()  /p; /^warn()  /p' "$SRCSH"
  sed -n '/^# checkout_problem —/,/^# end checkout guard$/p' "$SRCSH"
  echo 'echo INSTALLING'; } > "$GUARD"
guard(){ "${BASH:-bash}" "$GUARD" "$@" 2>&1; }
O="$T/origin.git"; git init -q --bare -b main "$O"
C="$T/desk-src"; git init -q -b main "$C"; git -C "$C" remote add origin "$O"
gc "$C" commit -q --allow-empty -m one; gc "$C" push -q origin main
U="$T/upstream"; git clone -q "$O" "$U"
ahead(){ for _ in $(seq "$1"); do gc "$U" commit -q --allow-empty -m more; done; gc "$U" push -q origin main; }

out=$(guard "$C"); rc=$?
check "AC3: on the default branch level with origin, it installs as today, with no warning" '[ $rc -eq 0 ] && [ "$out" = INSTALLING ]'
gc "$C" switch -q -c docs/roadmap; ahead 2
out=$(guard "$C"); rc=$?
check "AC1: on another branch, it installs nothing and names the branch, the commits behind and the flag" \
  '[ $rc -eq 3 ] && ! grep -q INSTALLING <<< "$out" && grep -q "^Nothing installed: $C is on docs/roadmap, not main, and is 2 commit(s) behind origin/main\.$" <<< "$out" && grep -q "./install.sh --any-branch$" <<< "$out"'
out=$(guard "$C" --any-branch); rc=$?
check "AC4: with the flag, it installs and warns naming the branch and the commits behind" \
  '[ $rc -eq 0 ] && grep -q "WARN  installing anyway (--any-branch): $C is on docs/roadmap, not main, and is 2 commit(s) behind origin/main$" <<< "$out" && [ "$(tail -n 1 <<< "$out")" = INSTALLING ]'
gc "$C" checkout -q --detach main
out=$(guard "$C"); rc=$?
check "AC1: a detached HEAD is not the default branch" '[ $rc -eq 3 ] && grep -q "is on a detached HEAD, not main, and is 2 commit(s) behind" <<< "$out"'
gc "$C" switch -q main; ahead 1
out=$(guard "$C"); rc=$?
check "AC2: on the default branch but behind origin, it installs nothing and says how far behind" \
  '[ $rc -eq 3 ] && ! grep -q INSTALLING <<< "$out" && grep -q "^Nothing installed: $C is on main but 3 commit(s) behind origin/main\.$" <<< "$out"'
gc "$C" pull -q --ff-only origin main
out=$(guard "$C"); rc=$?
check "AC3: once pulled level, it installs" '[ $rc -eq 0 ] && [ "$out" = INSTALLING ]'
gc "$C" commit -q --allow-empty -m unpushed
out=$(guard "$C"); rc=$?
check "on the default branch ahead of origin (unpushed commits), it installs with no warning" '[ $rc -eq 0 ] && [ "$out" = INSTALLING ]'
gc "$C" remote set-url origin "$T/gone.git"
out=$(guard "$C"); rc=$?
check "AC5: with no origin to fetch, it says the check could not run and installs nothing" \
  '[ $rc -eq 3 ] && ! grep -q INSTALLING <<< "$out" && grep -q "^Nothing installed: could not fetch origin/main, so the branch check could not run\.$" <<< "$out"'
out=$(guard "$C" --any-branch); rc=$?
check "AC5: with the flag, it installs and warns that the check could not run" \
  '[ $rc -eq 0 ] && grep -q "WARN  installing anyway (--any-branch): could not fetch origin/main" <<< "$out" && [ "$(tail -n 1 <<< "$out")" = INSTALLING ]'
gc "$C" remote set-url origin "$O"
out=$(guard "$T/repo"); rc=$?
check "a directory that is not a git checkout is a check that could not run" '[ $rc -eq 3 ] && grep -q "$T/repo is not a git checkout, so the branch check could not run" <<< "$out"'
# The real installer, copied into the checkout on another branch: it stops before writing anything.
cp "$SRCSH" "$C/install.sh"; gc "$C" switch -q -c feat
out=$(HOME="$T/fresh-home" "${BASH:-bash}" "$C/install.sh" </dev/null 2>&1); rc=$?
check "AC1: install.sh itself exits 3 on another branch and writes nothing to HOME" \
  '[ $rc -eq 3 ] && grep -q "^Nothing installed: $C is on feat, not main, and is 0 commit(s) behind origin/main\.$" <<< "$out" && [ ! -e "$T/fresh-home" ] && ! grep -q "^== Dependencies" <<< "$out"'

# ---- install.sh installs from a clean clone, so uncommitted changes never reach the install ----------
# cc <dir> [args] runs install.sh's clean clone step, taken from install.sh, as that checkout's
# installer under the scratch HOME $T/cc-home: it prints IN PLACE where the step lets the checkout
# itself install. The checkout's committed install.sh is a stub that says where it ran and what it read.
CLONESH="$T/clone.sh"
{ echo 'set -euo pipefail; SRC="$1"; shift; DESKDIR="$HOME/.claude/desk"; WARNINGS=0'
  sed -n '/^YES=0$/,/^done$/p; /^has()  /p; /^warn()  /p; /^note()  /p; /^resolved() /p' "$SRCSH"
  sed -n '/^CLONE="\$DESKDIR\/src"$/,/^fi$/p' "$SRCSH"
  sed -n '/^# The clean clone: /,/^# end clean clone$/p' "$SRCSH"
  echo 'echo "IN PLACE checkout=$CHECKOUT"'; } > "$CLONESH"
cc(){ HOME="$T/cc-home" "${BASH:-bash}" "$CLONESH" "$@" 2>&1; }
CL="$T/cc-home/.claude/desk/src"
D="$T/dirty-src"; git clone -q "$O" "$D"
mkdir -p "$D/desk/bin"; echo v1 > "$D/desk/bin/x.txt"
printf '%s\n' '#!/usr/bin/env bash' 'h="$(cd "$(dirname "$0")" && pwd)"' 'echo "RAN $h checkout=${DESK_INSTALL_CHECKOUT:-} args=$* x=$(cat "$h/desk/bin/x.txt")"' > "$D/install.sh"
gc "$D" add -A; gc "$D" commit -q -m stub
echo v2 > "$D/desk/bin/x.txt"; echo "# edited" >> "$D/install.sh"
out=$(cc "$D" --yes); rc=$?
check "DS-1167 AC2: with uncommitted changes, it clones, re-runs from the clone with the same arguments, and the changes are not installed" \
  '[ $rc -eq 0 ] && [ "$(tail -n 1 <<< "$out")" = "RAN $CL checkout=$D args=--yes x=v1" ] && grep -q "$D has uncommitted changes; they are not installed" <<< "$out" && [ "$(git -C "$CL" rev-parse HEAD)" = "$(git -C "$D" rev-parse HEAD)" ] && [ -z "$(git -C "$CL" status --porcelain)" ]'
check "DS-1167 the clone is on the checkout's branch with the checkout's origin" \
  '[ "$(git -C "$CL" branch --show-current)" = main ] && [ "$(git -C "$CL" remote get-url origin)" = "$O" ] && [ "$(git -C "$CL" rev-parse refs/remotes/origin/main)" = "$(git -C "$D" rev-parse refs/remotes/origin/main)" ]'
gc "$D" commit -q -am v2
out=$(cc "$D"); rc=$?
check "DS-1167 once committed, the next install brings the existing clone to the new commit" \
  '[ $rc -eq 0 ] && [ "$(tail -n 1 <<< "$out")" = "RAN $CL checkout=$D args= x=v2" ] && ! grep -q "uncommitted" <<< "$out"'
mkdir -p "$T/cc-home/.claude/desk"; printf '%s\n' "$D" > "$T/cc-home/.claude/desk/source-checkout"
out=$(cc "$CL" --any-branch); rc=$?
check "DS-1167 the clone's own run (the auto-release) installs in place and keeps naming the person's checkout" \
  '[ $rc -eq 0 ] && [ "$out" = "IN PLACE checkout=$D" ]'
mv "$CL" "$T/cc-clone-kept"; mkdir -p "$CL"; echo mine > "$CL/notes.txt"
out=$(cc "$D"); rc=$?
check "DS-1167 a clone it cannot sync installs nothing, and names why and the flag" \
  '[ $rc -eq 3 ] && grep -q "^Nothing installed: $CL is not a git clone\.$" <<< "$out" && grep -q "./install.sh --any-branch$" <<< "$out" && ! grep -qE "IN PLACE|RAN" <<< "$out"'
out=$(cc "$D" --any-branch); rc=$?
check "DS-1167 with --any-branch it warns and installs the checkout as it stands" \
  '[ $rc -eq 0 ] && grep -q "WARN  installing this checkout as it stands (--any-branch): $CL is not a git clone" <<< "$out" && [ "$(tail -n 1 <<< "$out")" = "IN PLACE checkout=$D" ]'
# The real installer, left uncommitted over a committed stub in a checkout on main level with origin:
# its checkout guard passes, its clean clone step runs before any install section, and what runs is
# the clone's committed stub, which reads the committed file, not the edited one.
E2="$T/e2e-src"; git clone -q "$O" "$E2"
mkdir -p "$E2/desk/bin"; echo v1 > "$E2/desk/bin/x.txt"; cp "$D/install.sh" "$E2/install.sh"
gc "$E2" add -A; gc "$E2" commit -q -m stub; gc "$E2" push -q origin main
cp "$SRCSH" "$E2/install.sh"; echo v2 > "$E2/desk/bin/x.txt"
# The Dependencies section runs before the clone, so its required tools are here: claude, and gh signed in.
mkdir -p "$T/deps-bin" "$T/gh-out"
printf '#!/bin/sh\nexit 0\n' > "$T/deps-bin/claude"
printf '#!/bin/sh\nexit 0\n' > "$T/deps-bin/codex"
printf '#!/bin/sh\necho "  - Token scopes: '"'"'repo'"'"', '"'"'workflow'"'"'"\n' > "$T/deps-bin/gh"
printf '#!/bin/sh\necho "You are not logged into any GitHub hosts." >&2\nexit 1\n' > "$T/gh-out/gh"
chmod +x "$T/deps-bin/claude" "$T/deps-bin/codex" "$T/deps-bin/gh" "$T/gh-out/gh"
out=$(HOME="$T/e2e-home" PATH="$T/deps-bin:$PATH" "${BASH:-bash}" "$E2/install.sh" </dev/null 2>&1); rc=$?
check "DS-1167 AC2: install.sh itself, with uncommitted changes, installs the clean clone's commit before any install section runs" \
  '[ $rc -eq 0 ] && [ "$(tail -n 1 <<< "$out")" = "RAN $T/e2e-home/.claude/desk/src checkout=$E2 args= x=v1" ] && grep -q "$E2 has uncommitted changes; they are not installed" <<< "$out" && [ "$(grep "^== " <<< "$out")" = "== Dependencies" ]'
# A prompt skipped before the clone would be lost from the clone run's "Skipped (no terminal)" summary.
check "DS-1746 the codex-call prompt is left to the clone's run, not asked before the clone" \
  '! grep -q "Make one real codex call" <<< "$out"'
out=$(HOME="$T/deps-home" PATH="$T/gh-out:$T/deps-bin:$PATH" "${BASH:-bash}" "$E2/install.sh" </dev/null 2>&1); rc=$?
check "DS-1746 AC3: a failed dependency check exits 1 before the clean clone, so nothing is copied" \
  '[ $rc -eq 1 ] && grep -q "MISS  gh is not signed in" <<< "$out" && grep -q "required tool(s) missing.*nothing was changed\.$" <<< "$out" && [ ! -e "$T/deps-home/.claude/desk/src" ] && ! grep -q "^RAN" <<< "$out"'

# ---- DS-2008: an install by hand says when the macOS tests have not passed the commit ------------------
# The real installer again, with desk's real scripts, and the templates they import, beside it. macos.sh
# passes the commits in macos.passed.
cp -R "$B/." "$E2/desk/bin/"; cp -R "$B/../templates" "$E2/desk/"
printf '#!/bin/sh\ngrep -qx "$1" "%s/macos.passed" && echo success || echo none\n' "$T" > "$T/macos.sh"
hand(){ HOME="$T/e2e-home" PATH="$T/deps-bin:$PATH" DESK_RELEASE_MACOS_CMD="sh $T/macos.sh" "${BASH:-bash}" "$E2/install.sh" </dev/null 2>&1; }
ran(){ [ "$rc" -eq 0 ] && grep -q "^RAN $T/e2e-home/.claude/desk/src " <<< "$out"; }
e2=$(git -C "$E2" rev-parse HEAD); e1=$(git -C "$E2" rev-parse HEAD~1)
echo "$e1" > "$T/macos.passed"
out=$(hand); rc=$?
check "DS-2008 AC1: a commit the macOS tests have not passed gets one warning naming it and the newest they have, and installs" \
  'ran && [ "$(grep -c "macOS tests" <<< "$out")" = 1 ] && grep -qx "  WARN  the macOS tests have not passed ${e2:0:12}, which is installed anyway; the newest commit they have passed is ${e1:0:12}" <<< "$out"'
out=$(DESK_RELEASE_INSTALL=1 hand); rc=$?
check "DS-2008 AC4: desk's own release prints nothing about them" 'ran && ! grep -q "macOS tests" <<< "$out"'
echo "$e2" >> "$T/macos.passed"
out=$(hand); rc=$?
check "DS-2008 AC2: a commit they have passed prints nothing extra" 'ran && ! grep -q "macOS tests" <<< "$out"'
# With no stand-in, gh answers with something other than the lane's runs.
out=$(HOME="$T/e2e-home" PATH="$T/deps-bin:$PATH" "${BASH:-bash}" "$E2/install.sh" </dev/null 2>&1); rc=$?
check "DS-2008 AC3: with GitHub unreadable it says they could not be checked, and installs" \
  'ran && [ "$(grep -c "macOS tests" <<< "$out")" = 1 ] && grep -q "^  WARN  the macOS tests could not be checked on ${e2:0:12}, which is installed anyway: the macOS lane.s runs could not be read" <<< "$out"'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
