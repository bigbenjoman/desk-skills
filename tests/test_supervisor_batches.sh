#!/usr/bin/env bash
# suite: supervisor: repo rounds, feature batches and service lifecycle
# runs: tests/test_supervisor.sh
# layer: L2
# budget: 600 DS-1857 (115 of 308 tick launch sites, weighted for up to three batches per tick, times the unsplit 774 CPU s CI p90 plus 20%)
# The rest of test_supervisor.sh, on the same fakes (supervisor_setup.sh): a tick runs every batch in the
# repo, a worker's exit wakes only its own batch, a finished feature batch is archived, the log rotates,
# the Mac is kept awake while work runs, and uninstall removes the agent; then a fake systemctl and
# notify-send, as on Linux, and the checks a tick makes beside its passes. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(dirname "$0")/supervisor_setup.sh"
# The opening part leaves a 300-second agent on the installed release.
mkdir -p "$DESK_HOME"; printf '{"commit":"new1"}\n' > "$DESK_HOME/installed.json"
out=$(sup install --interval 300)
old_release
verdict "$NOTHING"
# ---- DS-309: a tick runs every batch in the repo, each on its own base ---------------------------
# No explicit queue or state here: the repo's own paths, the standing batch and batches/<name>/ under it.
SQ="$DESK_HOME/repos/acme__widgets/queue.json"; SS="$HOME/.desk-autopilot/acme__widgets"
XQ="$DESK_HOME/repos/acme__widgets/batches/X-1/queue.json"; XS="$SS/batches/X-1"
YQ="$DESK_HOME/repos/acme__widgets/batches/Y-1/queue.json"; YS="$SS/batches/Y-1"
mtick(){ (unset DESK_QUEUE DESK_AUTOPILOT_STATE; tick); }
XRUN='{"X1":{"key":"X1","state":"running"}}'
# bq <queue file> <batch> <supervised> <tickets json> [base]
bq(){ mkdir -p "$(dirname "$1")"; b=""; [ -n "${5:-}" ] && b="\"base\":\"$5\","
  printf '{"version":1,"batch":"%s","supervised":%s,%s"approved":{},"tickets":%s}\n' "$2" "$3" "$b" "$4" > "$1"; }
# Intake that is always due, counting its runs. With intake.admits, it admits by putting that queue in
# place of the standing batch's, once.
rm -f "$T/bin/intake.mjs"
cat > "$T/bin/intake.mjs" <<EOF
import { appendFileSync, existsSync, renameSync } from 'node:fs';
export const intakeQuery = () => 'project = ACME';
export const prOpen = () => true;
export const handedByIntake = () => [];
export const takePushed = () => [];
export const pushWaiting = (state) => existsSync(\`\${state}/intake.pushed\`);
export const coveredAnswers = () => [];
export const coveredDrops = () => [];
if (process.argv[2] === 'run') {
  appendFileSync('$T/intake.calls', 'run\n');
  // intake.slow: this run takes 1.5s.
  if (existsSync('$T/intake.slow')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  if (existsSync('$T/intake.admits') && process.env.DESK_QUEUE) renameSync('$T/intake.admits', process.env.DESK_QUEUE);
  // intake.quiet: not due, so it says nothing.
  console.log(JSON.stringify({ lines: existsSync('$T/intake.quiet') ? [] : ['intake: nothing new'] }));
}
EOF
# gh answers each PR's state from $T/gh/<n>, OPEN where there is none.
mkdir -p "$T/gh"
printf '#!/bin/sh\ncat "%s/gh/$3" 2>/dev/null || echo OPEN\n' "$T" > "$T/fakes/gh"
verdict "$NOTHING"; : > "$T/pass.batches"; : > "$T/driver.batches"
bq "$SQ" s1 true "$RUNNING"
out=$(mtick)
check "DS-309 AC8: with only the standing batch, a tick runs intake and one pass, as before" '[ "$(cat "$T/pass.batches")" = "- main" ] && [ "$(count "$T/intake.calls")" = 1 ] && grep -q "pass: exit 10 (nothing_yet)" "$SS/supervisor.log" && grep -q "^intake: nothing new$" "$SS/supervisor.log"'
waitlines "$T/driver.batches" 1
# Nothing running and its last promotion merged: a named batch so would be archived, the standing one never.
printf '{"version":1,"batch":"s1","supervised":true,"promotion":{"pr":9},"approved":{},"tickets":{}}\n' > "$SQ"
echo MERGED > "$T/gh/9"; out=$(mtick); rm -f "$T/gh/9"
check "DS-311 AC11: with only the standing batch, no archive check runs and nothing is moved" '[ -f "$SQ" ] && [ -d "$SS" ] && [ ! -e "$DESK_HOME/repos/.done" ] && [ ! -e "$HOME/.desk-autopilot/.done" ] && ! grep -q "archiv" "$SS/supervisor.log"'
bq "$SQ" s1 true "$RUNNING"
bq "$XQ" X-1 true "$XRUN" feat/x
: > "$T/pass.batches"; : > "$T/driver.batches"
out=$(DESK_DEFAULT_BRANCH=feat/x mtick)
check "DS-309 AC1: intake runs once and each batch gets one pass, the standing batch first" '[ "$(count "$T/intake.calls")" = 3 ] && [ "$(count "$T/pass.batches")" = 2 ]'
check "DS-309 AC1: each pass is logged in its own state folder" '[ "$(grep -c "pass: exit 10" "$XS/supervisor.log")" = 1 ] && [ "$(grep -c "pass: exit 10" "$SS/supervisor.log")" = 3 ] && ! grep -q "intake:" "$XS/supervisor.log"'
check "DS-309 AC2: the standing pass targets main and X-1 its own base, though feat/x was inherited" '[ "$(head -1 "$T/pass.batches")" = "- main" ] && [ "$(tail -1 "$T/pass.batches")" = "X-1 feat/x" ]'
waitlines "$T/driver.batches" 1
check "DS-972 AC1: the standing batch and X-1 get one merge driver for both, with no batch or base of its own" '[ "$(cat "$T/driver.batches")" = "- --all-batches --log" ] && grep -q "^merge driver: started" "$SS/supervisor.log" && ! grep -q "^merge driver: started" "$XS/supervisor.log"'
ZQ="$DESK_HOME/repos/acme__widgets/batches/Z-1/queue.json"; ZS="$SS/batches/Z-1"
bq "$ZQ" Z-1 true '{"Z1":{"key":"Z1","state":"running"}}' feat/z; : > "$T/driver.batches"
out=$(mtick); waitlines "$T/driver.batches" 1; sleep 0.5
check "DS-972 AC1: a standing batch and two named batches still get exactly one merge driver" '[ "$(cat "$T/driver.batches")" = "- --all-batches --log" ] && ! grep -q "^merge driver: started" "$ZS/supervisor.log"'
rm -rf "$(dirname "$ZQ")" "$ZS"
# A session's driver of the standing batch holds that batch's lock, not the repo's: the repo's one
# driver still starts for X-1, and leaves the standing batch to it.
sleep 30 & HOLDER=$!
mkdir -p "$SS/merge-driver.lock.d"; echo "$HOLDER" > "$SS/merge-driver.lock.d/pid"; : > "$T/driver.batches"
out=$(mtick); waitlines "$T/driver.batches" 1
check "DS-972: a session's driver on the standing batch does not stop the repo's one driver starting for X-1" '[ "$(cat "$T/driver.batches")" = "- --all-batches --log" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -rf "$SS/merge-driver.lock.d"
# ---- DS-1797 AC2: no driver running while a batch has PRs to merge starts one, whatever the passes asked --
# X-1's pass is held by a run still going, so it asks for no driver, and the standing batch has nothing to
# merge. With X-1's PR recorded merged nothing starts; with it open on X-1's record, the tick starts the
# repo's driver for it and says why.
mstarted(){ grep -c "^merge driver: started" "$SS/supervisor.log"; }
bq "$SQ" s1 true '{}'
bq "$XQ" X-1 true '{"X7":{"key":"X7","state":"done","result":{"pr":77},"merged_at":"2026-12-01T10:00:00Z","pr_status":{"pr":77,"state":"MERGED"}}}' feat/x
sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$XS/orchestrator.lock"
rm -f "$SS/supervisor.json" "$XS/supervisor.json"; n=$(mstarted)
out=$(mtick); sleep 0.5
check "DS-1797 AC2: a batch whose PR is recorded merged starts no driver while its pass is held" '[ "$(mstarted)" = "$n" ] && tail -3 "$XS/supervisor.log" | grep -q "skipped: a pass is still running (pid $HOLDER)"'
bq "$XQ" X-1 true '{"X7":{"key":"X7","state":"done","result":{"pr":77}}}' feat/x; : > "$T/driver.batches"
out=$(mtick); waitlines "$T/driver.batches" 1
check "DS-1797 AC2: one whose PR is open on its record starts the repo's driver for it, the log saying why" '[ "$(mstarted)" = $((n + 1)) ] && [ "$(cat "$T/driver.batches")" = "- --all-batches --log" ] && grep -q "^merge driver: started (pid [0-9]*) for the repo.s batches, since none ran while batch X-1 has #77 to merge; " "$SS/supervisor.log"'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$XS/orchestrator.lock"
# ---- A round passes what can start first, and skips a batch nothing changed in -------------
READY='{"R1":{"key":"R1","state":"triaged"}}'
HELD='{"H1":{"key":"H1","state":"parked","held_by":"H0","park":{"question":"held by orchestrator: blocked by H0"}}}'
order(){ cut -d" " -f1 "$T/pass.batches" | tr '\n' ' '; }
fresh(){ rm -f "$SS/supervisor.json" "$XS/supervisor.json" "$YS/supervisor.json" "$SS/supervisor.wake"; : > "$T/pass.batches"; }
fresh; bq "$SQ" s1 true "$READY"; bq "$XQ" X-1 true "$HELD" feat/x; bq "$YQ" Y-1 true "$HELD" feat/y
out=$(mtick)
check "DS-1618 AC1: the standing batch with a ready ticket passes before batches with nothing eligible" '[ "$(order)" = "- X-1 Y-1 " ]'
fresh; bq "$SQ" s1 true "$HELD"; bq "$YQ" Y-1 true "$READY" feat/y
out=$(mtick)
check "DS-1618 AC1: a named batch with a ready ticket passes before the standing one with none" '[ "$(order)" = "Y-1 - X-1 " ] && grep -q "^intake: nothing new" "$SS/supervisor.log" && ! grep -q "^intake:" "$YS/supervisor.log"'
: > "$T/pass.batches"; out=$(mtick)
check "DS-1618 AC2: the next round skips the unchanged batches, saying so, and passes the one with a ready ticket" '[ "$(order)" = "Y-1 " ] && tail -3 "$XS/supervisor.log" | grep -q "skipped as unchanged" && grep -q "skipped as unchanged" "$SS/supervisor.log" && ! grep -q "skipped as unchanged" "$YS/supervisor.log"'
check "DS-1828 AC1: the unchanged batch records the pass it relies on and the recheck deadline" '[ "$(tick_record "$XS" outcome)" = skipped_unchanged ] && node -e '\''const fs = require("fs"), dir = process.argv[1], s = JSON.parse(fs.readFileSync(dir + "/supervisor.json")), t = JSON.parse(fs.readFileSync(dir + "/supervisor.ticks.jsonl", "utf8").trim().split("\n").at(-1)); if (t.pass_at !== s.unchanged.at || Date.parse(t.pass_by) !== Date.parse(t.pass_at) + 1800000 || t.wake_cause !== "timer") process.exit(1)'\'' "$XS"'
python3 - "$XQ" <<'PY'
import json, sys
q = json.load(open(sys.argv[1])); q["version"] = 9; q["pass"] = {"at": "2026-12-12T10:00:00.000Z"}; json.dump(q, open(sys.argv[1], "w"))
PY
: > "$T/pass.batches"; out=$(mtick)
check "DS-1618 AC2: a queue whose version and pass record alone moved is still unchanged" '[ "$(order)" = "Y-1 " ]'
bq "$XQ" X-1 true '{"H1":{"key":"H1","state":"parked","held_by":"H0|H9","park":{"question":"held by orchestrator: blocked by H0"}}}' feat/x
: > "$T/pass.batches"; out=$(mtick)
check "DS-1618 AC2: a change to a ticket the state alone does not show ends the skip" '[ "$(order)" = "Y-1 X-1 " ]'
: > "$T/pass.batches"; out=$(DESK_IDLE_RECHECK_MS=1 mtick)
check "DS-1618: an unchanged batch still passes once the recheck interval is up" '[ "$(order)" = "Y-1 - X-1 " ]'
# A blocker another batch holds moves: the batch held behind it passes, its own queue untouched.
bq "$XQ" X-1 true '{"H1":{"key":"H1","state":"parked","held_by":"R1","park":{"question":"held by orchestrator: blocked by R1"}}}' feat/x
out=$(mtick); : > "$T/pass.batches"; out=$(mtick); was=$(order)
bq "$YQ" Y-1 true '{"R1":{"key":"R1","state":"done"}}' feat/y
: > "$T/pass.batches"; out=$(mtick)
check "DS-1618: a blocker moving in another batch ends the skip of the batch held behind it" '[ "$was" = "Y-1 " ] && order | grep -q "X-1"'
# A hold that ends by the clock or a condition, with nothing written anywhere as it does.
until_hold(){ printf '{"U1":{"key":"U1","state":"parked","held_until":"%s","held_reason":"why","park":{"kind":"until","question":"held"}}}' "$1"; }
fresh; bq "$SQ" s1 true "$HELD"; bq "$XQ" X-1 true "$(until_hold "after 2099-01-01T00:00:00Z")" feat/x; bq "$YQ" Y-1 true "$(until_hold "after 2020-01-01T00:00:00Z")" feat/y
out=$(mtick); : > "$T/pass.batches"; out=$(mtick)
check "DS-1618: a hold whose time has come is not skipped, and one still to come is" '[ "$(order)" = "Y-1 " ]'
day_hold(){ printf '{"U1":{"key":"U1","state":"parked","held_label":"blocked-until-%s","park":{"kind":"date","question":"held"}}}' "$1"; }
fresh; bq "$XQ" X-1 true "$(day_hold 2099-01-01)" feat/x; bq "$YQ" Y-1 true "$(day_hold 2020-01-01)" feat/y
out=$(mtick); : > "$T/pass.batches"; out=$(mtick)
check "DS-1618: a date hold whose day has come is not skipped, and one still to come is" '[ "$(order)" = "Y-1 " ]'
# Any other time the queue names ends the skip as it comes, or once it is moved, and so does the retry
# time a pass's verdict gives.
fresh; bq "$XQ" X-1 true "$(timed "$(soon 3600)")" feat/x; bq "$YQ" Y-1 true "$HELD" feat/y
out=$(mtick); bq "$XQ" X-1 true "$(timed "$(soon 12)")" feat/x; : > "$T/pass.batches"; out=$(mtick); moved=$(order)
: > "$T/pass.batches"; out=$(mtick); was=$(order); sleep 12; : > "$T/pass.batches"; out=$(mtick)
check "DS-1618: a timer moved, or come due, ends the skip of a batch parked on it" '[ "$moved" = "X-1 " ] && [ -z "$was" ] && [ "$(order)" = "X-1 " ]'
fresh
printf '{"status":"nothing_yet","code":10,"message":"x","next_at":"%s"}\n' "$(soon 3600)" > "$T/verdict.Y-1.json"
out=$(mtick); : > "$T/pass.batches"; out=$(mtick); was=$(order)
python3 -c 'import json,sys; f=sys.argv[1]; s=json.load(open(f)); assert s["unchanged"]["next"]; s["unchanged"]["next"]="2020-01-01T00:00:00.000Z"; json.dump(s,open(f,"w"))' "$YS/supervisor.json"
: > "$T/pass.batches"; out=$(mtick)
check "DS-1618: the retry time the last verdict names is kept, and ends the skip once it comes" '[ -z "$was" ] && [ "$(order)" = "Y-1 " ]'
rm -f "$T/verdict.Y-1.json"
# The batch's own epic or promotion PR, and a comment on a PR, which only updatedAt shows.
pr500(){ printf '{"data":{"repository":{"pr500":{"state":"OPEN","isDraft":true,"headRefOid":"%s","updatedAt":"%s","reviews":{"totalCount":0,"nodes":[]},"commits":{"nodes":[]}}}}}\n' "$1" "$2" > "$T/gh/-f"; }
fresh; rm -rf "$(dirname "$YQ")" "$YS"; pr500 h1 2026-12-12T10:00:00Z
printf '{"version":1,"batch":"X-1","supervised":true,"base":"feat/x","promotion":{"pr":500},"approved":{},"tickets":%s}\n' "$HELD" > "$XQ"
out=$(mtick); : > "$T/pass.batches"; out=$(mtick); was=$(order)
pr500 h2 2026-12-12T10:00:00Z; out=$(mtick); head=$(order); : > "$T/pass.batches"
out=$(mtick); same=$(order); pr500 h2 2026-12-12T10:05:00Z; out=$(mtick)
check "DS-1618: a batch is skipped while its promotion PR stands, and passed once its head or comments move" '[ -z "$was" ] && [ "$head" = "X-1 " ] && [ -z "$same" ] && [ "$(order)" = "X-1 " ]'
rm -f "$T/gh/-f"
# A push to a named batch's own base, such as a fix for its failed gate.
fresh; bq "$XQ" X-1 true "$HELD" feat/x; G="git -C $T/repo -c user.name=t -c user.email=t@example.com"
$G init -q; $G commit -q --allow-empty -m one; $G update-ref refs/remotes/origin/feat/x HEAD
out=$(mtick); : > "$T/pass.batches"; out=$(mtick); was=$(order)
$G commit -q --allow-empty -m two; $G update-ref refs/remotes/origin/feat/x HEAD; out=$(mtick)
check "DS-1618: a named batch's base moving at origin ends its skip" '[ -z "$was" ] && [ "$(order)" = "X-1 " ]'
rm -rf "$T/repo/.git"
# A cloud session takes no slot here, so a batch full of them still passes first with a ticket to start.
CLOUD='{"C1":{"key":"C1","state":"running","location":"cloud"},"C2":{"key":"C2","state":"running","location":"cloud"},"R2":{"key":"R2","state":"triaged"}}'
fresh; bq "$SQ" s1 true "$HELD"; bq "$XQ" X-1 true "$CLOUD" feat/x
python3 -c 'import json,sys; q=json.load(open(sys.argv[1])); q["concurrency"]=2; json.dump(q,open(sys.argv[1],"w"))' "$XQ"
out=$(mtick)
check "DS-1618: cloud sessions take no slot from a batch with a ready ticket, so it still passes first" '[ "$(order)" = "X-1 - " ]'
# Never skipped: a running worker, a pass that left unfinished work, or a pass that failed.
fresh; bq "$SQ" s1 true "$HELD"; bq "$XQ" X-1 true "$XRUN" feat/x; bq "$YQ" Y-1 true "$HELD" feat/y
printf '{"status":"nothing_yet","code":10,"message":"left some","unfinished":true}\n' > "$T/verdict.Y-1.json"; printf 'not json\n' > "$T/verdict.standing.json"
out=$(mtick); : > "$T/pass.batches"; out=$(mtick)
check "DS-1618: a batch with a worker running, whose pass left work to the next one, or whose pass failed, is passed every round" '[ "$(order)" = "- X-1 Y-1 " ]'
rm -f "$T/verdict.Y-1.json" "$T/verdict.standing.json"; rm -rf "$(dirname "$YQ")" "$YS"; fresh
bq "$SQ" s1 true "$RUNNING"; bq "$XQ" X-1 true "$XRUN" feat/x
# ---- DS-972: a tick moves a named batch's own driver on old code to the installed code -----------
sleep 300 & REPOHOLD=$!; mkdir -p "$SS/merge-driver/repo.lock.d"; echo "$REPOHOLD" > "$SS/merge-driver/repo.lock.d/pid"; echo new1 > "$SS/merge-driver/repo.lock.d/version"
echo loop > "$T/driver.mode"; rm -rf "$XS/merge-driver.lock.d"
(cd "$T/repo" && DESK_AUTOPILOT_STATE="$XS" DESK_BATCH=X-1 "$OLDREL/bin/merge-driver.sh" --tickets X1 --deps "X1:X0" --log </dev/null >/dev/null 2>&1 &)
xheld(){ cat "$XS/merge-driver.lock.d/pid" 2>/dev/null; }
i=0; while { [ -z "$(xheld)" ] || ! pgrep -x -P "$(xheld)" sleep >/dev/null; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
xold="$(xheld)"
out=$(DESK_AGENT_VERSION=new1 mtick); xnew="$(xheld)"
check "DS-972: a tick moves a named batch's own driver on old code to the installed code" '[ -n "$xold" ] && ! kill -0 "$xold" 2>/dev/null && [ -n "$xnew" ] && [ "$xnew" != "$xold" ] && grep -q "merge driver for acme__widgets batch X-1: restarted on the new code (pid $xold -> $xnew)" "$SS/supervisor.log"'
kill "$xnew" 2>/dev/null; pkill -P "$xnew" 2>/dev/null; kill "$REPOHOLD" 2>/dev/null; wait "$REPOHOLD" 2>/dev/null
rm -rf "$XS/merge-driver.lock.d" "$SS/merge-driver/repo.lock.d" "$T/driver.mode"
notified=$(count "$T/notify.calls")
printf '%s\n' '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[{"key":"urgent:acme__widgets:X1","text":"X1: PRODUCTION BROKEN: checkout 500s"}]}' > "$T/verdict.X-1.json"
out=$(mtick)
check "DS-309 AC5: a notification about X-1 names the repo and X-1" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets X-1|X1: PRODUCTION BROKEN: checkout 500s|$"'
rm -f "$T/verdict.X-1.json"
DIG2='{"key":"digest:2026-10-30T08:00","text":"Check-in 08:00"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$DIG2]}"
notified=$(count "$T/notify.calls")
out=$(mtick); out=$(mtick)
check "DS-309: the check-in digest both passes carry goes out once, titled with the repo" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|Check-in 08:00|$"'
# pv <push json>: a verdict that pushes it.
pv(){ printf '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[%s]}' "$1"; }
# A health key both batches sent: X-1 keeps it while the standing batch drops it, and when it comes
# back X-1's stored key is no reason to stay quiet.
HK='{"key":"health:acme__widgets:gh","text":"gh check failing"}'
verdict "$(pv "$HK")"; out=$(mtick)
pv "$HK" > "$T/verdict.X-1.json"; verdict "$NOTHING"; out=$(mtick)
verdict "$(pv "$HK")"; notified=$(count "$T/notify.calls")
out=$(mtick)
check "DS-309: a key another batch sent on an earlier tick is pushed again when it returns" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|gh check failing|$"'
# A digest the standing batch sent reaches X-1 only on a later tick of its slot: it is not sent twice.
DIG3='{"key":"digest:2026-10-30T17:00","text":"Check-in 17:00"}'
printf '%s\n' "$NOTHING" > "$T/verdict.X-1.json"; verdict "$(pv "$DIG3")"; notified=$(count "$T/notify.calls")
out=$(mtick)
pv "$DIG3" > "$T/verdict.X-1.json"; out=$(mtick)
check "DS-309: a digest another batch sent on an earlier tick goes out once" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|Check-in 17:00|$"'
# So does main's failed release, which names its commit.
RF='{"key":"release-failed-def","text":"main tests check failed on def"}'
printf '%s\n' "$NOTHING" > "$T/verdict.X-1.json"; verdict "$(pv "$RF")"; notified=$(count "$T/notify.calls")
out=$(mtick)
pv "$RF" > "$T/verdict.X-1.json"; out=$(mtick)
check "DS-309: a failed release another batch sent on an earlier tick goes out once" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|main tests check failed on def|$"'
# A failed release Settings · Notifications held back counts as told for the repo. The standing
# batch's pass pushes it while the repo is muted; on the next tick, unmuted, the standing batch has
# dropped it and X-1 pushes it: only once-pushed.json still knows it went.
RH='{"key":"release-failed-ghi","text":"main tests check failed on ghi"}'
PREFS="$HOME/Library/Application Support/Desk/preferences.json"; mkdir -p "$(dirname "$PREFS")"
printf '{"notifications":{"off":[],"quiet":null,"muted":["acme__widgets"],"sender":"desk"}}\n' > "$PREFS"
printf '%s\n' "$NOTHING" > "$T/verdict.X-1.json"; verdict "$(pv "$RH")"; notified=$(count "$T/notify.calls")
out=$(mtick)
check "DS-1356 AC1: a failed release held back by Settings · Notifications is recorded in once-pushed.json" '[ "$(count "$T/notify.calls")" = "$notified" ] && grep -q "^notification: not shown for release-failed-ghi (muted)$" "$SS/supervisor.log" && grep -rqF "release-failed-ghi" --include=once-pushed.json "$T"'
printf '{"notifications":{"off":[],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
verdict "$NOTHING"; pv "$RH" > "$T/verdict.X-1.json"
out=$(mtick)
check "DS-1356 AC2: once unmuted, another batch pushing that held-back failed release sends nothing" '[ "$(count "$T/notify.calls")" = "$notified" ] && ! jq -e ".notified | index(\"release-failed-ghi\")" "$SS/supervisor.json" >/dev/null &&grep -q "notification: not sent, the last one already named release-failed-ghi" "$XS/supervisor.log"'
rm -rf "$HOME/Library/Application Support/Desk"
rm -f "$T/verdict.X-1.json"
verdict "$NOTHING"; printf 'not json\n' > "$T/verdict.standing.json"; : > "$T/pass.batches"
out=$(mtick); rc=$?
check "DS-309 AC3: the standing pass crashing still leaves X-1 its pass" '[ $rc -eq 0 ] && [ "$(tail -1 "$T/pass.batches")" = "X-1 feat/x" ] && grep "pass: exit" "$SS/supervisor.log" | tail -1 | grep -q "(error)" && grep "pass: exit" "$XS/supervisor.log" | tail -1 | grep -q "pass: exit 10 (nothing_yet)"'
rm -f "$T/verdict.standing.json"
bq "$YQ" Y-1 false "$XRUN"; : > "$T/pass.batches"
out=$(mtick)
check "DS-309 AC7: a batch not handed over is not driven, and its own log says so" '! grep -q "^Y-1 " "$T/pass.batches" && [ "$(count "$T/pass.batches")" = 2 ] && grep -q "batch Y-1 is not handed over" "$YS/supervisor.log"'
out=$(unset DESK_QUEUE DESK_AUTOPILOT_STATE; sup status)
check "DS-309 AC6: status lists every batch with its state" 'grep -q "^batch s1: handed over$" <<< "$out" && grep -q "^X-1: batch X-1: handed over$" <<< "$out" && grep -q "^Y-1: batch Y-1: not handed over" <<< "$out"'
# DS-872: a refused config row is recorded for the repo, so Y-1, not run when it was pushed, does not
# push the same unchanged row again when it next runs.
SECTION4="$EVIDENCE_BAD"; config yes yes; notified=$(count "$T/notify.calls"); : > "$T/pass.batches"
out=$(mtick)
check "DS-872: a refused row is pushed once across the batches that tick" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ ! -s "$T/pass.batches" ] && grep -q "config check: no pass run" "$XS/supervisor.log"'
bq "$YQ" Y-1 true "$XRUN"
out=$(mtick)
check "DS-872: a batch not run when the row was pushed does not push it again when it runs" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ ! -s "$T/pass.batches" ] && grep -q "^notification: not sent, the last one already named this row$" "$YS/supervisor.log"'
check "DS-1462 AC5: each batch the row holds records its own tick, the row told for the repo" 'ticked "$XS" | grep -q "\"by\":\"config\".*\"told\":true}$" && ticked "$YS" | grep -q "\"by\":\"config\".*\"told\":true}$"'
SECTION4=""; config yes yes; bq "$YQ" Y-1 false "$XRUN"; out=$(mtick)
check "DS-872: a clean check forgets the repo's record of pushed rows" 'grep -q "\"keys\": \[\]" "$SS/config-pushed.json"'
# An exit landing during the standing batch's pass: the round it adds runs the standing batch again, though
# the round before it ended inside the last batch it entered. That exit (B) is the standing batch's, so
# X-1, which X1's exit passed in the first round, waits for its timer.
: > "$T/pass.batches"; mkdir -p "$SS/exits"; printf '{}\n' > "$SS/exits/X1.1.json"; touch -t 202001010000 "$SS/exits/X1.1.json"; touch "$T/exit.during"
out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-695: the round an exit adds passes the standing batch, and X-1 only for its own exit" '[ "$(grep -c "^- " "$T/pass.batches")" = 2 ] && [ "$(grep -c "^X-1 " "$T/pass.batches")" = 1 ] && [ -z "$(ls -A "$SS/exits")" ]'
# Each batch counts its own quiet pass, decided as its pass starts. One batch skipped for its pass lock
# leaves the round unconsumed, but X-1, which passed, has counted: the next woken round counts it no
# second time, while the standing batch, which passed nothing, counts.
rm -f "$SS/supervisor.wake" "$SS/supervisor.counted" "$XS/supervisor.counted"
sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$SS/supervisor.lock"
printf '{}\n' > "$SS/exits/X1.6.json"; touch -t 202001010000 "$SS/exits/X1.6.json"; : > "$T/pass.woken"
out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-695: a round with one batch skipped for its lock still counts the batch that passed" '[ "$(cat "$T/pass.woken")" = "X-1 false" ] && [ -e "$SS/exits/X1.6.json" ] && [ -s "$XS/supervisor.counted" ] && [ ! -e "$SS/supervisor.counted" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$SS/supervisor.lock"; : > "$T/pass.woken"
out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-695: the next woken round counts the skipped batch and not again the one that passed" '[ "$(grep -c "^- false$" "$T/pass.woken")" = 1 ] && [ "$(grep -c "^X-1 true$" "$T/pass.woken")" = 1 ] && [ -z "$(ls -A "$SS/exits")" ]'
# A batch whose quiet pass is due counts it though another batch in the same round is not due: the
# standing batch counted just now, X-1 an interval ago.
date -u +%Y-%m-%dT%H:%M:%SZ > "$SS/supervisor.counted"; printf '2020-01-01T00:00:00.000Z\n' > "$XS/supervisor.counted"
printf '{}\n' > "$SS/exits/X1.7.json"; touch -t 202001010000 "$SS/exits/X1.7.json"; : > "$T/pass.woken"
out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-695: each batch's count is decided by its own last counted pass" '[ "$(head -1 "$T/pass.woken")" = "- true" ] && [ "$(sed -n 2p "$T/pass.woken")" = "X-1 false" ]'
rm -f "$SS/supervisor.wake" "$SS/supervisor.counted" "$XS/supervisor.counted"
# ---- A worker's exit wakes only its own feature batch's pass ------------------------------------
# exit_at <name>: a worker's exit file, written before any round now starts.
exit_at(){ printf '{}\n' > "$SS/exits/$1.json"; touch -t 202001010000 "$SS/exits/$1.json"; }
bq "$YQ" Y-1 true '{"Y1":{"key":"Y1","state":"running"}}' feat/y
: > "$T/pass.batches"; out=$(mtick)
check "DS-1678 AC2: a round the timer starts passes every batch, and records that it did" '[ "$(order)" = "- X-1 Y-1 " ] && grep -q "\"full\"" "$SS/supervisor.wake"'
: > "$T/pass.batches"; exit_at X1.1; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678 AC1: an exit in X-1 passes the standing batch and X-1, and leaves Y-1 to its timer" '[ "$(order)" = "- X-1 " ] && [ -z "$(ls -A "$SS/exits")" ]'
mkdir -p "$YS/workers"; printf '{}\n' > "$YS/workers/FIX-1.exit.json"
: > "$T/pass.batches"; exit_at FIX-1.2; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678 AC1: an exit whose ticket no queue holds passes the batch holding its worker's exit record" '[ "$(order)" = "- Y-1 " ]'
rm -f "$YS/workers/FIX-1.exit.json"
: > "$T/pass.batches"; exit_at GONE-1.3; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678: an exit no batch holds passes every batch" '[ "$(order)" = "- X-1 Y-1 " ]'
printf '{"at":"2020-01-01T00:00:00.000Z","began":"2020-01-01T00:00:00.000Z","held":null}\n' > "$YS/supervisor.ticked"
: > "$T/pass.batches"; exit_at X1.4; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678 AC2: a woken round passes a feature batch whose last tick began an interval ago" '[ "$(order)" = "- X-1 Y-1 " ]'
printf '{"full":"2020-01-01T00:00:00.000Z"}\n' > "$SS/supervisor.wake"
: > "$T/pass.batches"; exit_at X1.5; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678 AC2: the first woken round an interval after the last full one passes every batch, and records it" '[ "$(order)" = "- X-1 Y-1 " ] && ! grep -q "2020-01-01" "$SS/supervisor.wake"'
# ---- Each round records how long its steps before the passes took ----------------------------------
ROUNDS="$SS/supervisor.rounds.jsonl"
# lastround <js expression of r>: evaluated on the newest round record.
lastround(){ node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").at(-1)); process.exit(eval(process.argv[2]) ? 0 : 1)' "$ROUNDS" "$1"; }
rm -f "$ROUNDS" "$SS/supervisor.wake"; touch "$T/intake.slow"; : > "$T/pass.batches"
out=$(DESK_ROUND_SLOW_MS=1000 mtick); rm -f "$T/intake.slow"
check "DS-1708 AC1: a round's record gives its start, each step's milliseconds before the passes, the first pass and its total" '[ "$(count "$ROUNDS")" = 1 ] && lastround "!isNaN(Date.parse(r.at)) && r.steps.intake >= 1500 && [\"gates\",\"readmit\",\"sentry\",\"template\",\"spend\",\"reclaim\",\"graduation\",\"pr_status\"].every((k) => Number.isInteger(r.steps[k])) && r.first_pass_ms >= r.steps.intake && r.total_ms >= r.first_pass_ms && !r.woken && r.exits.length === 0"'
check "DS-1708 AC2: a step over the slow limit gets one line naming it and its seconds" '[ "$(grep -c "round: intake took [0-9]*\.[0-9]s before the batch passes$" "$SS/supervisor.log")" = 1 ]'
: > "$T/pass.batches"; exit_at X1.6; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1708 AC3: a round woken by an exit says so and names the exiting ticket" '[ "$(count "$ROUNDS")" = 2 ] && lastround "r.woken && r.exits.join() === \"X1\" && r.offers.length === 0"'
: > "$T/pass.batches"; exit_at X1.7w; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1708 AC3: a round a lock offer woke names no worker exit, and names the offer" '[ "$(count "$ROUNDS")" = 3 ] && lastround "!r.woken && r.exits.length === 0 && r.offers.join() === \"X1\""'
: > "$T/pass.batches"; exit_at X1.8; touch "$T/exit.renamed"; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-1678 AC1: an exit renamed in during a round, with an older mtime, is not consumed unread: the next round passes its batch" '[ "$(order)" = "- X-1 - Y-1 " ] && [ -z "$(ls -A "$SS/exits")" ]'
# ---- DS-2054: a pass's wake for the fix tries it recorded ------------------------------------------
# X-1 and Y-1 both hold X1. try_wake <batch json> [<ms>]: the wake a pass of that batch leaves.
try_wake(){ printf '{"wake":"fix-try","ticket":"X1","batch":%s}\n' "$1" > "$SS/exits/X1.${2:-1}t.json"; }
bq "$YQ" Y-1 true '{"X1":{"key":"X1","state":"running"}}' feat/y; touch "$T/intake.quiet"
out=$(mtick); : > "$T/pass.batches"; try_wake '"X-1"'; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC1/4: a try's wake passes the batch it names, and no other holding the ticket nor the standing one" '[ "$(order)" = "X-1 " ] && [ -z "$(ls -A "$SS/exits")" ] && lastround "!r.woken && r.offers.join() === \"X1\"" && [ "$(tick_record "$SS" outcome)" = waiting_for_timer ]'
: > "$T/pass.batches"; try_wake null; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC4: the standing batch's passes it alone" '[ "$(order)" = "- " ]'
: > "$T/pass.batches"; try_wake '"X-1"'; exit_at Y1.9; mkdir -p "$YS/workers"; printf '{}\n' > "$YS/workers/Y1.exit.json"; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC6: a worker's exit beside it still passes that worker's batch and the standing one" '[ "$(order)" = "- X-1 Y-1 " ] && [ -z "$(ls -A "$SS/exits")" ]'
rm -f "$YS/workers/Y1.exit.json"; printf '{"at":"2020-01-01T00:00:00.000Z","held":null}\n' > "$YS/supervisor.ticked"
: > "$T/pass.batches"; try_wake '"X-1"'; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC6: and a batch whose timer is due passes in the round it woke" '[ "$(order)" = "X-1 Y-1 " ]'
echo X-1 > "$T/tries"; : > "$T/pass.batches"; : > "$T/pass.calls"; try_wake '"X-1"'; out=$(DESK_WAKE_GAP_MS=0 mtick); rounds=$(order)
rm -f "$T/tries"; : > "$T/pass.batches"; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC5: tries recorded in every round run three in a row, and the tick the last one woke runs none" '[ "$rounds" = "X-1 X-1 X-1 " ] && [ -z "$(order)" ] && [ -z "$(ls -A "$SS/exits")" ]'
check "DS-2054 AC7: a woken pass is given only the approvals its batch recorded" '[ "$(sort -u "$T/pass.calls")" = "- -" ]'
sleep 30 & HOLDER=$!; printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$XS/orchestrator.lock"
: > "$T/pass.batches"; try_wake '"X-1"'; out=$(DESK_WAKE_GAP_MS=0 mtick)
check "DS-2054 AC7: a pass holding the batch's lock keeps the woken one out, and the wake is kept" '[ -z "$(order)" ] && [ -e "$SS/exits/X1.1t.json" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$XS/orchestrator.lock" "$SS/exits/X1.1t.json" "$T/intake.quiet"
bq "$YQ" Y-1 true '{"Y1":{"key":"Y1","state":"running"}}' feat/y
printf '{"full":"2020-01-01T00:00:00.000Z","consumed":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$SS/supervisor.wake"
: > "$T/pass.batches"; out=$(mtick)
check "DS-1678 AC2: a timer tick just after a woken round consumed exits still runs, once a full round is due" '[ "$(order)" = "- X-1 Y-1 " ]'
bq "$YQ" Y-1 false "$XRUN"; rm -f "$SS/supervisor.wake"
# A long round holds the tick lock while a worker's exit wakes another tick: the waiting one passes the
# batch that round has left overdue, once, and leaves the rest and the exit file to the round.
# late <state>: no tick has finished that batch's step since 2020. waiting: a tick woken behind a 5s round.
late(){ printf '{"at":"2020-01-01T00:00:00.000Z","held":null}\n' > "$1/supervisor.ticked"; }
waiting(){ HOLDER=$(sh -c 'sleep 5 >/dev/null 2>&1 & echo $!')
  printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$SS/supervisor.tick.lock"
  printf '{}\n' > "$SS/exits/A.8.json"; touch -t 202001010000 "$SS/exits/A.8.json"; : > "$T/pass.batches"
  ( sleep 4; [ -e "$SS/exits/A.8.json" ] && touch "$T/exit.kept"; rm -f "$SS/exits/A.8.json" ) &
  out=$(DESK_WAKE_GAP_MS=0 mtick); wait; }
out=$(mtick); late "$XS"; rm -f "$T/exit.kept"; : > "$T/unblock-starting.calls"; : > "$T/unblock-step.calls"; waiting
check "DS-1812 AC1: a driver that tick starts for the batch it passed is recorded, though it ran no unblock step" '[ "$(count "$T/unblock-starting.calls")" = 1 ] && grep -q -- " --wanted=X-1$" "$T/unblock-starting.calls" && [ ! -s "$T/unblock-step.calls" ]'
check "a tick waiting behind a long round passes the overdue batch once, and no other" '[ "$(cat "$T/pass.batches")" = "X-1 feat/x" ]'
check "and leaves the exit file to that round" '[ -e "$T/exit.kept" ]'
check "and the batch it passed reads as ticked, its lock and the waiting tick's released" '[ "$(ticked_age "$XS")" -lt 60 ] && [ ! -e "$SS/supervisor.tick.wait" ] && [ ! -e "$XS/supervisor.lock" ]'
late "$XS"; sleep 30 & SIDE=$!; printf '{"pid":%s,"since":"x"}\n' "$SIDE" > "$SS/supervisor.tick.wait"; waiting
check "one waiting tick at a time passes overdue batches" '[ ! -s "$T/pass.batches" ]'
kill "$SIDE" 2>/dev/null; wait "$SIDE" 2>/dev/null; rm -f "$SS/supervisor.tick.wait" "$SS/supervisor.tick.lock"
# A waiting tick that gives up on the tick lock says so for every batch, the one it passed meanwhile too.
sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$SS/supervisor.tick.lock"
gave_up(){ [ "$(tick_record "$1" outcome)" = lock_held ] && [ "$(tick_record "$1" pid)" = "$HOLDER" ] && [ "$(tick_record "$1" wake_cause)" = exit ]; }
late "$XS"; exit_at A.9; : > "$T/pass.batches"
out=$(DESK_WAKE_GAP_MS=0 DESK_TICK_LOCK_WAIT_MS=1500 mtick)
check "DS-1828 AC2: giving up on the tick lock records its holder for each batch, one passed while waiting included" '[ "$(cat "$T/pass.batches")" = "X-1 feat/x" ] && gave_up "$SS" && gave_up "$XS"'
rm -f "$SS/supervisor.tick.lock" "$SS/exits/A.9.json"
# A feature batch's record sees a push waiting in the standing batch's folder, where the tick takes it.
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$XS/supervisor.lock"; : > "$SS/intake.pushed"
out=$(mtick)
check "DS-1828 AC5: a push waiting for the repo is the next wake of a feature batch's record" '[ "$(tick_record "$XS" outcome)" = lock_held ] && [ "$(tick_record "$XS" wake_cause)" = intake ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$XS/supervisor.lock" "$SS/intake.pushed"
# A tick lock a live process has held for hours while the standing batch went unticked: a tick says so in
# the standing batch's log, naming the lock file, its holder and how long. Held seconds, it says nothing.
# The lock carries no `since`, so its age is its mtime: a `since` that old would read as a pid the holder
# reused, since it started after it (dir-lock fileHolder).
check "DS-1713 AC3: a tick lock held for seconds puts no such line in the log" '! grep -q "tick lock stuck" "$SS/supervisor.log"'
sleep 30 & HOLDER=$!
printf '{"pid":%s}\n' "$HOLDER" > "$SS/supervisor.tick.lock"; touch -t 202001010000 "$SS/supervisor.tick.lock"; late "$SS"
out=$(mtick)
check "DS-1713 AC1: a tick lock held for hours names the lock file, its holder pid and how long in the standing batch's log" 'grep "tick lock stuck: " "$SS/supervisor.log" | grep -qF "tick lock $SS/supervisor.tick.lock has been held by pid $HOLDER for "'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$SS/supervisor.tick.lock"
# A batch a waiting tick began passing after the round started is not passed again in it. One whose pass
# began before is, though it ended after: a worker may have exited behind that pass's read of it.
printf '{"at":"2099-01-01T00:00:00.000Z","began":"2099-01-01T00:00:00.000Z","held":null}\n' > "$XS/supervisor.ticked"; : > "$T/pass.batches"
out=$(mtick)
check "a round skips a batch whose pass began after the round did" '[ "$(cat "$T/pass.batches")" = "- main" ]'
printf '{"at":"2099-01-01T00:00:00.000Z","began":"2020-01-01T00:00:00.000Z","held":null}\n' > "$XS/supervisor.ticked"; : > "$T/pass.batches"
out=$(mtick)
check "a round passes a batch whose pass began before the round, though it ended since" '[ "$(tail -1 "$T/pass.batches")" = "X-1 feat/x" ]'
# The waiting tick cannot start the merge driver while the round holds the standing batch's lock, so the
# round starts it where that tick's pass left tickets to merge. The standing batch has nothing to merge.
passed(){ printf '{"at":"2099-01-01T00:00:00.000Z","began":"2099-01-01T00:00:00.000Z",%s"held":null}\n' "$1" > "$XS/supervisor.ticked"; }
bq "$SQ" s1 true '{"A":{"key":"A","state":"done"}}'
passed ""; : > "$T/driver.batches"; out=$(mtick); sleep 1
check "a round that skips a batch with nothing to merge starts no merge driver for it" '[ ! -s "$T/driver.batches" ]'
passed '"driver":true,'; out=$(mtick); waitlines "$T/driver.batches" 1
check "a round that skips a batch whose pass left tickets to merge starts the driver" '[ "$(cat "$T/driver.batches")" = "- --all-batches --log" ]'
bq "$SQ" s1 true "$RUNNING"
rm -f "$XS/supervisor.ticked" "$SS/supervisor.wake" "$SS/supervisor.counted" "$XS/supervisor.counted" "$T/exit.kept"

# ---- DS-311: a feature batch whose promotion PR is merged or closed is archived -------------------
# xq <tickets json>: X-1 on feat/x, handed over, its promotion PR #9.
xq(){ printf '{"version":1,"batch":"X-1","supervised":true,"base":"feat/x","promotion":{"pr":9},"approved":{},"tickets":%s}\n' "$1" > "$XQ"; }
echo CLOSED > "$T/gh/9"
xq "$XRUN"; before=$(cat "$XQ"); : > "$T/pass.batches"
out=$(mtick)
check "DS-311 AC6: with a worker running, X-1 is not archived and is unchanged" '[ "$(cat "$XQ")" = "$before" ] && grep -q "^X-1 " "$T/pass.batches" && ! grep -q "archiv" "$XS/supervisor.log"'
xq '{"X1":{"key":"X1","state":"done","result":{"pr":21}},"X2":{"key":"X2","state":"done","result":{"pr":22}}}'
echo MERGED > "$T/gh/22"; : > "$T/pass.batches"
out=$(mtick)
check "DS-311 AC7: with a ticket PR still open, X-1 is not archived and still runs" '[ -f "$XQ" ] && grep -q "^X-1 " "$T/pass.batches"'
check "DS-311 AC7: the open PR is handed to the digest, and the log says so" 'grep -q "\"id\": \"archive:X-1:X1:21\"" "$XS/handed.json" && grep -q "\"kind\": \"archive\"" "$XS/handed.json" && ! grep -q "\"X2\"" "$XS/handed.json" && grep -q "archive: batch X-1 waits on X1 (PR #21), handed to the digest" "$XS/supervisor.log"'
echo CLOSED > "$T/gh/21"; : > "$T/pass.batches"
out=$(mtick)
DQ="$DESK_HOME/repos/acme__widgets/batches/.done/X-1/queue.json"
check "DS-311 AC5: X-1 is moved under batches/.done/" '[ ! -e "$XQ" ] && [ -f "$DQ" ] && [ ! -e "$XS" ] && [ -d "$SS/batches/.done/X-1" ]'
check "DS-311 AC5: the archive is logged in the standing batch's log" 'grep -q "batch X-1 archived: its promotion PR #9 is closed" "$SS/supervisor.log"'
check "DS-311 AC5: X-1 is not driven" '! grep -q "^X-1 " "$T/pass.batches" && grep -q "^- " "$T/pass.batches"'
out=$(unset DESK_QUEUE DESK_AUTOPILOT_STATE; sup status)
check "DS-311 AC5: X-1 is no longer listed" '! grep -q "^X-1:" <<< "$out" && grep -q "^Y-1:" <<< "$out"'

# ---- DS-759: supervisor.log rotates past its size limit, keeping three copies --------------------
SL="$SS/supervisor.log"
rm -f "$SL".[1-4]
printf 'old line %s\n' $(seq 1 100) > "$SL"; old=$(cat "$SL")
out=$(DESK_LOG_ROTATE_BYTES=1000 mtick)
check "DS-759 AC1: a log over the limit is kept as supervisor.log.1, and the tick writes a new one" '[ "$(cat "$SL.1")" = "$old" ] && ! grep -q "old line" "$SL" && grep -q "pass: exit" "$SL"'
check "DS-759 AC4: the new log, whose tail desk-q reads, ends with the tick's last line, not an empty file" '[ -s "$SL" ] && tail -1 "$SL" | grep -q . && ! tail -1 "$SL" | grep -q "old line"'
out=$(DESK_LOG_ROTATE_BYTES=1000 mtick)
check "DS-759: a log under the limit is appended to, not rotated" '[ "$(cat "$SL.1")" = "$old" ] && [ ! -e "$SL.2" ] && [ "$(grep -c "pass: exit" "$SL")" = 2 ]'
echo copy1 > "$SL.1"; echo copy2 > "$SL.2"; echo copy3 > "$SL.3"
printf 'old line %s\n' $(seq 1 100) > "$SL"
out=$(DESK_LOG_ROTATE_BYTES=1000 mtick)
check "DS-759 AC2: with three copies, the oldest is deleted and the others move up one" '[ "$(cat "$SL.3")" = copy2 ] && [ "$(cat "$SL.2")" = copy1 ] && [ "$(cat "$SL.1")" = "$old" ] && [ ! -e "$SL.4" ] && ! grep -q "old line" "$SL"'

# ---- DS-654: each tick ends by refreshing the machine-wide Levers page --------------------------
# The real levers-refresh.mjs is linked beside the supervisor (link_bin; node runs it from its own
# folder), so the ticks above may have built the page already: it starts here from no page.
ln -sf "$B/levers-refresh.mjs" "$T/bin/levers-refresh.mjs"
LV="$HOME/.desk-autopilot/levers"; rm -rf "$LV"; LS="$HOME/.desk-autopilot/acme__widgets"; mkdir -p "$LS"
built(){ grep -c "levers: built the page" "$LOG"; }
# Moves build.json's last attempt <n> minutes into the past, leaving its fingerprint.
attempted(){ node -e 'const f=process.argv[1],r=JSON.parse(require("fs").readFileSync(f,"utf8"));r.attempted_at=new Date(Date.now()-process.argv[2]*60000).toISOString();require("fs").writeFileSync(f,JSON.stringify(r))' "$LV/build.json" "$1"; }
b0=$(built); out=$(tick)
check "DS-654: a tick builds the page that is not there yet" '[ "$(built)" = $((b0 + 1)) ] && [ -s "$LV/index.html" ] && [ -s "$LV/view.json" ]'
mtime(){ node -e 'console.log(require("fs").statSync(process.argv[1]).mtimeMs)' "$1"; }
attempted 4; b0=$(built); m0=$(mtime "$LV/build.json"); out=$(tick)
check "DS-654 AC1: no input changed and the last build 4 minutes ago, the tick runs no build" '[ "$(built)" = "$b0" ] && [ "$(mtime "$LV/build.json")" = "$m0" ]'
attempted 11; b0=$(built); out=$(tick)
check "DS-654: no input changed but the last build 11 minutes ago, the tick builds" '[ "$(built)" = $((b0 + 1)) ]'
printf '{"at":"%s","kind":"transition","lever":"preflight","from":"trial","to":"adopted","actor":"evaluate","ticket":"WID-654"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$LS/levers.jsonl"
b0=$(built); out=$(tick)
check "DS-654 AC2: a new levers.jsonl line, the next tick builds, and the Changes page and its view model show it" '[ "$(built)" = $((b0 + 1)) ] && grep -q WID-654 "$LV/view.json" && grep -q WID-654 "$LV/changes.html"'
# A folder where view.json goes makes the build's write throw.
pageview(){ grep -o 'id="levers-view">[^<]*' "$LV/index.html" | cksum; }
page0=$(pageview); rm "$LV/view.json"; mkdir "$LV/view.json"; echo >> "$LS/levers.jsonl"
out=$(tick); rc=$?
check "DS-654 AC3: a build that throws leaves index.html on the last good build, build.json holds the error, and the tick succeeds" '[ $rc -eq 0 ] && [ "$(pageview)" = "$page0" ] && grep -q "\"failed\"" "$LV/build.json" && grep -q "view.json" "$LV/build.json" && grep -q "levers: couldn.t update the page" "$LOG"'
check "DS-1067 AC4: and every page names the failure" '[ "$(grep -l "Levers couldn.*t update at.*the build stopped with an error: " "$LV/index.html" "$LV/levers.html" "$LV/trends.html" "$LV/changes.html" | wc -l | tr -d " ")" = 4 ]'
rmdir "$LV/view.json"; echo >> "$LS/levers.jsonl"
b0=$(built)
for _ in 1 2 3 4; do tick > /dev/null & done; wait
check "DS-654 AC4: four ticks ending within a second run exactly one build" '[ "$(built)" = $((b0 + 1)) ] && ! grep -q "\"failed\"" "$LV/build.json"'

# ---- DS-1067: a build the time limit stops records its failure, and a dead lock is cleared --------
# A build that takes the build lock and hangs; its --stopped run is the real one.
rm -f "$T/bin/levers-refresh.mjs"
cat > "$T/bin/levers-refresh.mjs" <<EOF
import { spawnSync } from 'node:child_process';
import { lock } from '$B/dir-lock.mjs';
import { buildLock } from '$B/levers-view.mjs';
const args = process.argv.slice(2);
if (args[0] === '--stopped') spawnSync(process.execPath, ['$B/levers-refresh.mjs', ...args], { stdio: 'inherit' });
else { lock(buildLock()); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }
EOF
view0=$(cksum < "$LV/view.json"); good=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).generated_at)' "$LV/view.json")
# The page's file time is put back to the millisecond, so it compares within a few.
samemtime(){ node -e 'process.exit(Math.abs(require("fs").statSync(process.argv[1]).mtimeMs - Number(process.argv[2])) < 5 ? 0 : 1)' "$1" "$2"; }
pm0=$(mtime "$LV/index.html")
out=$(DESK_LEVERS_TIMEOUT_MS=1500 tick); rc=$?
field(){ node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(process.argv[2].split(".").reduce((o,k)=>o?.[k],r)??"")' "$LV/build.json" "$1"; }
check "DS-1067 AC2: a build stopped at the time limit records failed_at, the reason and the last good build's time" '[ $rc -eq 0 ] && [ -n "$(field failed_at)" ] && [ "$(field failed.reason)" = timeout ] && [ "$(field last_good_at)" = "$good" ]'
check "DS-1067 AC2: the last good build stays, its page marked with the failure" '[ "$(cksum < "$LV/view.json")" = "$view0" ] && grep -q "Levers couldn.*t update at" "$LV/index.html" && grep -q "the build ran out of time after" "$LV/index.html" && ! grep -q "id=\"levers-build\">null<" "$LV/index.html"'
check "DS-1067 AC2: the log names the timeout" 'grep -q "levers: couldn.t update the page: the build ran out of time after" "$LOG"'
check "DS-1067 AC2: the marked page keeps its file time, so it still reads as built when the last good build was" 'samemtime "$LV/index.html" "$pm0"'
check "DS-1067 AC3: the lock the stopped build left is cleared" '[ ! -e "$LV/build.lock" ]'
# A stopped build that another refresh has built after leaves nothing to record.
rec0=$(cksum < "$LV/build.json"); page1=$(cksum < "$LV/index.html")
res=$(node "$B/levers-refresh.mjs" --stopped timeout 1500 "$(node -e 'console.log(new Date(Date.now()-3600e3).toISOString())')")
check "DS-1067 AC2: a stopped build that a later refresh built after leaves build.json and the page alone" '[ "$res" = "{\"ran\":false,\"why\":\"superseded\"}" ] && [ "$(cksum < "$LV/build.json")" = "$rec0" ] && [ "$(cksum < "$LV/index.html")" = "$page1" ]'
# A levers-view build records when it built and no attempt.
node -e 'const f=process.argv[1],r=JSON.parse(require("fs").readFileSync(f,"utf8"));delete r.attempted_at;r.generated_at=new Date().toISOString();require("fs").writeFileSync(f,JSON.stringify(r))' "$LV/build.json"
rec0=$(cksum < "$LV/build.json")
res=$(node "$B/levers-refresh.mjs" --stopped timeout 1500 "$(node -e 'console.log(new Date(Date.now()-3600e3).toISOString())')")
check "DS-1067 AC2: and so does one that a levers-view build built after" '[ "$res" = "{\"ran\":false,\"why\":\"superseded\"}" ] && [ "$(cksum < "$LV/build.json")" = "$rec0" ]'
# A lock whose holder has exited, left as a stopped build leaves it.
ln -sf "$B/levers-refresh.mjs" "$T/bin/levers-refresh.mjs"
mkdir -p "$LV/build.lock"; sh -c 'echo $$' > "$LV/build.lock/pid"; echo >> "$LS/levers.jsonl"
b0=$(built); out=$(tick)
check "DS-1067 AC3: a lock whose owner is gone is cleared, and the next build runs" '[ "$(built)" = $((b0 + 1)) ] && [ ! -e "$LV/build.lock" ] && [ -z "$(field failed)" ] && grep -q "id=\"levers-build\">null<" "$LV/index.html"'
rm -f "$T/bin/levers-refresh.mjs"

# ---- DS-1808: each tick ends by refreshing the unblock map's pages -------------------------------
ln -sf "$B/unblock-refresh.mjs" "$T/bin/unblock-refresh.mjs"
UB="$HOME/.desk-autopilot/unblock"; rm -rf "$UB"; MAP="$UB/pages/acme__widgets.html"
mapped(){ grep -c "unblock map: built" "$LOG"; }
b0=$(mapped); out=$(tick)
check "DS-1808 AC2: a tick builds the map that is not there yet" '[ "$(mapped)" = $((b0 + 1)) ] && [ -s "$MAP" ] && [ -s "$UB/pages.json" ]'
mkdir -p "$LS/triage"; echo '{}' > "$LS/triage/WID-1808.json"
b0=$(mapped); out=$(tick)
check "DS-1808 AC2: once an input has changed, the next tick rebuilds it" '[ "$(mapped)" = $((b0 + 1)) ]'
rm -f "$T/bin/unblock-refresh.mjs"
cat > "$T/bin/unblock-refresh.mjs" <<EOF
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === '--stopped') spawnSync(process.execPath, ['$B/unblock-refresh.mjs', ...args], { stdio: 'inherit' });
else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
EOF
out=$(DESK_MAP_TIMEOUT_MS=1000 tick); rc=$?
check "DS-1808 AC3: a build stopped at its limit leaves the last good map with a note, and the tick succeeds" '[ $rc -eq 0 ] && grep -q "update failed because it ran out of time" "$MAP" && grep -q "unblock map: couldn.t update every page: it ran out of time" "$LOG"'
rm -f "$T/bin/unblock-refresh.mjs" "$LS/triage/WID-1808.json"

# ---- DS-1199: the Mac is kept awake while work runs, and let go once none does --------------------
KA="$T/state/keep-awake.json"
ka(){ node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]] ?? "") } catch { console.log("") }' "$KA" "$1"; }
# Lets the running caffeinate land in its calls file before it is read.
kawait(){ i=0; while ! grep -q "^$(ka pid) " "$T/caffeinate.calls" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done; }
rm -rf "$T/state/merge-driver/repo.lock.d"; rm -f "$KA"
queue true '{}' "$RUNNING"; verdict "$NOTHING"
out=$(tick); kawait; P1=$(ka pid)
check "DS-1199 AC1: with a worker running, the tick holds idle system sleep off with a caffeinate that lapses by itself" '[ -n "$P1" ] && kill -0 "$P1" 2>/dev/null && grep -q "^$P1 -i -t [0-9][0-9]*$" "$T/caffeinate.calls" && grep -q "keep-awake: holding idle system sleep off while work runs (caffeinate pid $P1)" "$LOG"'
check "DS-1199: it outlasts two intervals and a pass at its limit" '[ "$(grep "^$P1 " "$T/caffeinate.calls" | cut -d" " -f4)" -ge $((2 * 300 + 1200)) ]'
n=$(count "$T/caffeinate.calls"); out=$(tick)
check "DS-1199: a tick within the interval keeps the one it holds" '[ "$(ka pid)" = "$P1" ] && [ "$(count "$T/caffeinate.calls")" = "$n" ]'
# Its time moved to one interval from running out: the next tick starts its successor and stops it.
node -e 'const f=process.argv[1],r=JSON.parse(require("fs").readFileSync(f,"utf8"));r.until=new Date(Date.now()+200000).toISOString();require("fs").writeFileSync(f,JSON.stringify(r))' "$KA"
h=$(grep -c "keep-awake: holding" "$LOG"); out=$(tick); kawait; P2=$(ka pid)
i=0; while kill -0 "$P1" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
check "DS-1199: one near its end is renewed with no gap, and the old one stopped" '[ -n "$P2" ] && [ "$P2" != "$P1" ] && kill -0 "$P2" 2>/dev/null && ! kill -0 "$P1" 2>/dev/null && [ "$(grep -c "keep-awake: holding" "$LOG")" = "$h" ]'
queue true '{}' '{"A":{"key":"A","state":"done"}}'; verdict '{"status":"idle","code":0,"message":"batch b1 idle","waiting":[],"parked":[],"notify":false}'
out=$(tick)
i=0; while kill -0 "$P2" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
check "DS-1199 AC2: with no worker running and the batch idle, the tick holds no assertion" '[ ! -e "$KA" ] && ! kill -0 "$P2" 2>/dev/null && grep -q "keep-awake: released (caffeinate pid $P2)" "$LOG"'
queue false '{}' '{"A":{"key":"A","state":"done"}}'; n=$(count "$T/caffeinate.calls"); out=$(tick)
check "DS-1199 AC2: a batch not handed over, with nothing running, starts none" '[ ! -e "$KA" ] && [ "$(count "$T/caffeinate.calls")" = "$n" ]'
rm -f "$T/verdict.json"; verdict "$NOTHING"

# ---- DS-1202: an idle merge driver is not work, a stale record is never signalled, and the hold ----
# ---- comes before the passes start workers --------------------------------------------------------
IDLE='{"status":"idle","code":0,"message":"batch b1 idle","waiting":[],"parked":[],"notify":false}'
DONE1='{"A":{"key":"A","state":"done"}}'
RL="$T/state/merge-driver/repo.lock.d"
# The repo's merge driver, running as the real one at rest, holding the repo's lock.
echo loop > "$T/driver.mode"
"$T/bin/merge-driver.sh" --all-batches </dev/null >/dev/null 2>&1 & DRV=$!
i=0; while [ "$(cat "$RL/pid" 2>/dev/null)" != "$DRV" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
queue true '{}' "$RUNNING"; out=$(tick); kawait; P3=$(ka pid)
# Waiting with no batch to merge, it marks its lock idle with its pid, as merge-driver-repo.sh does.
echo "$DRV" > "$RL/idle"
queue true '{}' "$DONE1"; verdict "$IDLE"; out=$(tick)
i=0; while kill -0 "$P3" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
check "DS-1202 AC1: a merge driver idle with no batch to merge is not work: with nothing running and the batch idle, the tick releases the caffeinate" '[ -n "$P3" ] && kill -0 "$DRV" 2>/dev/null && [ ! -e "$KA" ] && ! kill -0 "$P3" 2>/dev/null && grep -q "keep-awake: released (caffeinate pid $P3)" "$LOG"'
n=$(count "$T/caffeinate.calls"); out=$(tick)
check "DS-1202 AC1: and the next tick starts none while it stays idle" '[ ! -e "$KA" ] && [ "$(count "$T/caffeinate.calls")" = "$n" ]'
# While the repo's driver waits idle, a batch's own merge driver (a session's) may be merging: work.
/bin/sleep 30 & OWN=$!
mkdir -p "$T/state/merge-driver.lock.d"; echo "$OWN" > "$T/state/merge-driver.lock.d/pid"; cp "$RL/version" "$T/state/merge-driver.lock.d/version" 2>/dev/null
out=$(tick); kawait
check "DS-1202 AC2: a batch's own merge driver counts as work while the repo's waits idle" '[ -n "$(ka pid)" ] && kill -0 "$(ka pid)" 2>/dev/null && kill -0 "$OWN" 2>/dev/null'
kill "$OWN" 2>/dev/null; wait "$OWN" 2>/dev/null; rm -rf "$T/state/merge-driver.lock.d"; out=$(tick)
# A pass another tick is running may start workers, so this tick does not let the hold go.
/bin/sleep 30 & PASSER=$!
printf '{"pid":%s}\n' "$PASSER" > "$T/state/supervisor.lock"; out=$(tick); kawait
check "DS-1202 AC4: a pass another tick is running counts as work, so a tick does not release the hold under it" '[ -n "$(ka pid)" ] && kill -0 "$(ka pid)" 2>/dev/null'
kill "$PASSER" 2>/dev/null; wait "$PASSER" 2>/dev/null; rm -f "$T/state/supervisor.lock"; out=$(tick)
check "DS-1202: once neither runs, the next tick lets it go" '[ ! -e "$KA" ]'
# Covering a batch, it drops the mark: merging or watching a PR is work.
rm -f "$RL/idle"; out=$(tick); kawait; P4=$(ka pid)
check "DS-1202 AC2: a merge driver merging or watching a PR still counts as work" '[ -n "$P4" ] && kill -0 "$P4" 2>/dev/null && grep -q "keep-awake: holding idle system sleep off while work runs (caffeinate pid $P4)" "$LOG"'
# A mark another pid left (a driver before this one) is not this driver's.
echo 1 > "$RL/idle"; out=$(tick)
check "DS-1202 AC2: an idle mark naming another pid does not make the running driver idle" '[ "$(ka pid)" = "$P4" ] && kill -0 "$P4" 2>/dev/null'
kill -TERM "$DRV" 2>/dev/null; wait "$DRV" 2>/dev/null; rm -f "$T/driver.mode"; rm -rf "$RL"
out=$(tick)
i=0; while kill -0 "$P4" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
check "DS-1202: with the driver gone and the batch idle, it is released" '[ ! -e "$KA" ] && ! kill -0 "$P4" 2>/dev/null'
# A record whose pid is now another process's, as after a reboot: never signalled.
karec(){ node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ pid: Number(process.argv[2]), started: process.argv[3], until: new Date(Date.now() + 3600e3).toISOString() }))' "$KA" "$1" "$2"; }
# A pid's start time as desk reads it (leases.mjs startTimes).
kastart(){ node --input-type=module -e "const { startTimes } = await import('$B/leases.mjs'); const { psRows } = await import('$B/ps-rows.mjs'); console.log(startTimes([Number(process.argv[1])], psRows).get(Number(process.argv[1])) ?? '')" "$1"; }
/bin/sleep 60 & OTHER=$!
"$T/fakes/held/caffeinate" 60 & OTHER2=$!
sleep 0.3
karec "$OTHER" "$(kastart "$OTHER")"
queue true '{}' "$RUNNING"; verdict "$NOTHING"; out=$(tick); kawait; P5=$(ka pid)
check "DS-1202 AC3: a recorded pid now running something other than caffeinate is not signalled; a fresh caffeinate is started" 'kill -0 "$OTHER" 2>/dev/null && [ -n "$P5" ] && [ "$P5" != "$OTHER" ] && kill -0 "$P5" 2>/dev/null'
check "DS-1202 AC3: the record names the caffeinate's start time, as desk reads it" '[ -n "$(ka started)" ] && [ "$(ka started)" = "$(kastart "$P5")" ]'
kill "$P5" 2>/dev/null
karec "$OTHER2" "Thu Jan  1 00:00:00 1970"
queue true '{}' "$DONE1"; verdict "$IDLE"; out=$(tick)
check "DS-1202 AC3: a caffeinate started at another time than recorded (not desk's) is not signalled; with no work the stale record is cleared without a word" 'kill -0 "$OTHER2" 2>/dev/null && [ ! -e "$KA" ] && ! grep -q "released (caffeinate pid $OTHER2)" "$LOG"'
kill "$OTHER" "$OTHER2" 2>/dev/null; wait "$OTHER" "$OTHER2" 2>/dev/null
# Intake hands the idle batch a ticket: its pass starts with the hold already taken.
out=$(tick); : > "$T/pass.awake"
printf '{"version":1,"batch":"b1","supervised":true,"approved":{},"tickets":{"A":{"key":"A","state":"done"},"C":{"key":"C","state":"triaged"}}}\n' > "$T/intake.admits"
verdict "$NOTHING"; out=$(tick)
check "DS-1202 AC4: when intake hands an idle batch tickets, the keep-awake is held before that batch's pass starts" '[ ! -e "$T/intake.admits" ] && [ "$(cat "$T/pass.awake")" = held ] && [ -n "$(ka pid)" ]'
kill "$(ka pid)" 2>/dev/null; rm -f "$KA"
# An idle batch whose recheck falls due runs a pass, which may start a worker: the hold comes first.
queue true '{}' '{"A":{"key":"A","state":"failed"}}'; verdict "$IDLE"; out=$(tick); out=$(tick)
: > "$T/pass.awake"; backdate 600; out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1202 AC4: an idle batch's recheck pass starts with the keep-awake held, and the idle round's end lets it go" '[ "$(cat "$T/pass.awake")" = held ] && [ ! -e "$KA" ]'
rm -f "$KA" "$T/pass.awake"
# ---- DS-1680: a batch resting as unchanged is not work, so its ticks let the hold go ---------------
# A pass with nothing to start leaves the batch unchanged: the pass holds sleep off, and its round's
# end lets it go.
HELD1='{"H1":{"key":"H1","state":"parked","held_by":"H0","park":{"question":"held by orchestrator: blocked by H0"}}}'
queue true '{}' "$HELD1"; verdict "$NOTHING"; : > "$T/pass.awake"; r=$(grep -c "keep-awake: released" "$LOG"); out=$(tick)
check "DS-1680 AC3: a pass that runs starts with the keep-awake held" '[ "$(cat "$T/pass.awake")" = held ]'
check "DS-1680 AC2: once its pass leaves the batch unchanged, the round's end releases the hold" '[ ! -e "$KA" ] && [ "$(grep -c "keep-awake: released" "$LOG")" = $((r + 1)) ]'
# A hold left from earlier work, and the next tick skips the batch as unchanged.
"$T/fakes/held/caffeinate" 60 & HELDCAF=$!
sleep 0.3; karec "$HELDCAF" "$(kastart "$HELDCAF")"
: > "$T/pass.awake"; n=$(count "$T/caffeinate.calls"); out=$(tick)
i=0; while kill -0 "$HELDCAF" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
check "DS-1680 AC2: a tick that skips an unchanged batch stops the held caffeinate, removes its record and says so" 'tail -5 "$LOG" | grep -q "skipped as unchanged" && ! kill -0 "$HELDCAF" 2>/dev/null && [ ! -e "$KA" ] && grep -q "keep-awake: released (caffeinate pid $HELDCAF)" "$LOG"'
out=$(tick)
check "DS-1680 AC1: and the next tick that skips it starts no caffeinate" '[ ! -s "$T/pass.awake" ] && [ ! -e "$KA" ] && [ "$(count "$T/caffeinate.calls")" = "$n" ]'
# DS-1710: supervisor.json as an hour-old tick left it, its `code` unmoved since; the resting tick rewrites it.
node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")), old = new Date(Date.now() - 3600e3); s.code.at = old.toISOString(); fs.writeFileSync(f, JSON.stringify(s, null, 2)); fs.utimesSync(f, old, old)' "$T/state/supervisor.json"
codeage(){ node -e 'const fs = require("fs"), f = process.argv[1]; console.log(Math.round((Date.now() - Math.min(Date.parse(JSON.parse(fs.readFileSync(f, "utf8")).code.at), fs.statSync(f).mtimeMs)) / 1000))' "$T/state/supervisor.json"; }
out=$(tick)
check "DS-1710 AC1: a tick that rests an unchanged batch, no worker running, still rewrites supervisor.json, its code timed at that tick" 'tail -5 "$LOG" | grep -q "skipped as unchanged" && [ ! -s "$T/pass.awake" ] && [ "$(codeage)" -lt 60 ]'
# DS-1710: with supervisor.lock or orchestrator.lock held by a live run (a pass, move-batch.mjs), the tick
# does not read-modify-write supervisor.json under it: the holder's content stays, and only its time moves.
codeat(){ node -e 'const fs = require("fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).code.at)' "$T/state/supervisor.json"; }
for lock in supervisor.lock orchestrator.lock; do
  sleep 30 & LOCKER=$!; printf '{"pid":%s}\n' "$LOCKER" > "$T/state/$lock"
  node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")), old = new Date(Date.now() - 3600e3); s.code.at = old.toISOString(); s.held_marker = "holder"; fs.writeFileSync(f, JSON.stringify(s, null, 2)); fs.utimesSync(f, old, old)' "$T/state/supervisor.json"
  was=$(codeat); out=$(tick)
  check "DS-1710: a tick that finds $lock held leaves the holder's supervisor.json content, and only moves its time" '[ "$(codeat)" = "$was" ] && grep -q "\"held_marker\": \"holder\"" "$T/state/supervisor.json" && [ $(( $(date +%s) - $(stat -c %Y "$T/state/supervisor.json" 2>/dev/null || stat -f %m "$T/state/supervisor.json") )) -lt 60 ]'
  kill "$LOCKER" 2>/dev/null; wait "$LOCKER" 2>/dev/null; rm -f "$T/state/$lock"
done
out=$(tick)
check "DS-1710: and once the lock is free the tick writes code again" '[ "$(codeage)" -lt 60 ]'
kill "$HELDCAF" 2>/dev/null; wait "$HELDCAF" 2>/dev/null
rm -f "$KA" "$T/pass.awake"
# A skipping tick still starts the merge driver for the held ticket, and the driver takes the repo's
# lock only after its setup: until then it is work, so the tick ends holding sleep off. (Its first
# keep-awake, before the round, rightly finds nothing running: the last tick's driver has exited.)
echo setup > "$T/driver.mode"
n=$(started); out=$(tick); kawait; SETUPCAF=$(ka pid)
check "DS-1680: a skipping tick that starts the merge driver holds sleep off while the driver has not taken its lock" 'tail -8 "$LOG" | grep -q "skipped as unchanged" && [ "$(started)" = $((n + 1)) ] && [ ! -e "$RL/pid" ] && [ -n "$SETUPCAF" ] && kill -0 "$SETUPCAF" 2>/dev/null && tail -1 "$LOG" | grep -q "keep-awake: holding"'
SETUPDRV=$(drv pid); kill "$SETUPDRV" "$SETUPCAF" 2>/dev/null
i=0; while kill -0 "$SETUPDRV" 2>/dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
rm -f "$KA" "$T/driver.mode"
rm -f "$T/verdict.json"; verdict "$NOTHING"

# ---- AC10: uninstall ----------------------------------------------------------------------------
out=$(sup uninstall); rc=$?
check "AC10: uninstall exits 0" '[ $rc -eq 0 ]'
check "AC10: the agent is booted out" 'grep -q "^bootout gui/[0-9]*/com.desk-skills.supervisor.acme__widgets$" "$T/launchctl.calls" && [ ! -f "$T/loaded" ]'
check "AC10: the agent's plist is removed" '[ ! -f "$PL" ]'
out=$(sup status); rc=$?
check "status says not installed" '[ $rc -eq 1 ] && grep -q "not installed" <<< "$out"'
# Desk's Turn off then Turn on is uninstall then an install naming no interval.
out=$(sup install --interval 600); out=$(sup uninstall); out=$(sup uninstall); out=$(sup install); rc=$?
check "DS-1843 AC1: turned off and on, the agent runs at the interval it ran at before, not the default" '[ $rc -eq 0 ] && grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>600</integer>"'
rm -f "$T/state/supervisor.interval"; out=$(sup install); rc=$?
check "DS-1843: an install naming no interval keeps the installed agent's, with none recorded" '[ $rc -eq 0 ] && grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>600</integer>"'
out=$(sup uninstall); rm -f "$T/state/supervisor.interval"; out=$(sup install); rc=$?
check "DS-1843 AC2: with no interval recorded, turning it on uses the default" '[ $rc -eq 0 ] && grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>180</integer>"'
out=$(sup uninstall); rm -f "$T/state/supervisor.interval"

# ---- #735: the systemd backend, as on Linux and WSL ---------------------------------------------
# A fake systemctl keeps the timer's state in $T/active and the service's last run in $T/result, and a
# fake loginctl says lingering is off. The batch gets its own state folder.
waitlines "$T/driver.calls" "$(started)"
export DESK_PLATFORM=linux XDG_CONFIG_HOME="$T/xdg" DESK_AUTOPILOT_STATE="$T/lstate" DESK_QUEUE="$T/lqueue.json"
cat > "$T/fakes/systemctl" <<EOF
#!/bin/sh
echo "\$@" >> "$T/systemctl.calls"
case "\$2" in
  is-active) case "\$4" in *.path) [ -f "$T/active" ] && [ ! -f "$T/path.failed" ] ;; *) [ -f "$T/active" ] ;; esac ;;
  enable) touch "$T/active" ;;
  disable) rm -f "$T/active" ;;
  restart) rm -f "$T/path.failed"; [ -f "$T/active" ] ;;
  show) r=\$(cat "$T/result" 2>/dev/null || echo success)
        printf 'ActiveState=inactive\nResult=%s\nExecMainStatus=%s\n' "\$r" "\$([ "\$r" = success ] && echo 0 || echo 3)" ;;
esac
EOF
printf '#!/bin/sh\necho Linger=no\n' > "$T/fakes/loginctl"
printf '#!/bin/sh\nprintf "%%s|" "$@" >> "%s/notify-send.calls"; echo >> "%s/notify-send.calls"\n' "$T" "$T" > "$T/fakes/notify-send"
# No real Windows toast: on WSL the next notifier after notify-send is powershell.exe.
printf '#!/bin/sh\nexit 1\n' > "$T/fakes/powershell.exe"
chmod +x "$T/fakes/systemctl" "$T/fakes/loginctl" "$T/fakes/notify-send" "$T/fakes/powershell.exe"
UD="$T/xdg/systemd/user"; SV="$UD/com.desk-skills.supervisor.acme__widgets.service"; TM="$UD/com.desk-skills.supervisor.acme__widgets.timer"
out=$(sup install); rc=$?
check "#735 AC1: install on Linux exits 0 and writes no launchd agent" '[ $rc -eq 0 ] && [ ! -f "$PL" ]'
check "#735 AC1: the service runs a tick of this supervisor in the repo root" 'grep -qxF "ExecStart=\"$(node -p process.execPath)\" \"$T/bin/supervisor.mjs\" tick" "$SV" && grep -qxF "WorkingDirectory=$T/repo" "$SV"'
check "#735 AC1: the service leaves the merge driver running and passes the repo on" 'grep -qx "KillMode=process" "$SV" && grep -qxF "Environment=\"DESK_REPO_DIR=$T/repo\"" "$SV"'
check "#735 AC1: the timer runs it at once and every 180s by default" 'grep -qx "OnActiveSec=0" "$TM" && grep -qx "OnUnitActiveSec=180s" "$TM" && grep -qx "WantedBy=timers.target" "$TM"'
check "#735 AC1: install reloads systemd and enables the timer now" 'grep -qx -- "--user daemon-reload" "$T/systemctl.calls" && grep -qx -- "--user enable --now com.desk-skills.supervisor.acme__widgets.timer com.desk-skills.supervisor.acme__widgets.path" "$T/systemctl.calls"'
PU="$UD/com.desk-skills.supervisor.acme__widgets.path"
check "DS-695: the path unit runs the service whenever the exits folder changes" '[ -d "$T/lstate/exits" ] && grep -qxF "PathChanged=$T/lstate/exits" "$PU" && grep -qx "Unit=com.desk-skills.supervisor.acme__widgets.service" "$PU" && grep -qx "WantedBy=paths.target" "$PU"'
check "#735 AC1: with lingering off, install says ticks stop at logout and how to keep them" 'grep -q "loginctl enable-linger" <<< "$out"'
check "DS-838 AC3: on plain Linux, install says nothing about WSL" '! grep -q "WSL" <<< "$out"'
out=$(sup install)
check "#735 AC1: an unchanged install enables nothing again" '[ "$(grep -c " enable " "$T/systemctl.calls")" = 1 ] && grep -q "unchanged" <<< "$out"'
check "DS-695: the service lifts systemd's start limit, so a burst of exits cannot fail it" 'grep -qx "StartLimitIntervalSec=0" "$SV"'
touch "$T/path.failed"; out=$(sup install)
check "DS-695: an install finding the path unit failed clears it and restarts it, not unchanged" '! grep -q "unchanged" <<< "$out" && grep -qx -- "--user reset-failed com.desk-skills.supervisor.acme__widgets.service com.desk-skills.supervisor.acme__widgets.timer com.desk-skills.supervisor.acme__widgets.path" "$T/systemctl.calls" && [ ! -f "$T/path.failed" ]'
out=$(sup install --interval 300)
check "#735 AC1: a new interval rewrites the timer and restarts it" 'grep -qx "OnUnitActiveSec=300s" "$TM" && grep -qx -- "--user restart com.desk-skills.supervisor.acme__widgets.timer com.desk-skills.supervisor.acme__widgets.path" "$T/systemctl.calls"'
out=$(sup status); rc=$?
check "#735 AC2: status names the timer as loaded, with its interval" '[ $rc -eq 0 ] && grep -q "installed (every 300s), loaded" <<< "$out"'
out=$(DESK_CONFIG_PREFLIGHT=off sup install --interval 300)
check "DS-872 AC7: DESK_CONFIG_PREFLIGHT=off at install is carried into the systemd service's environment" 'grep -qxF "Environment=\"DESK_CONFIG_PREFLIGHT=off\"" "$SV"'
out=$(PATH="$T/desk/releases/r1/bin/gh-shim:$T/desk/bin/gh-shim:$PATH" sup install --interval 300)
check "DS-1525 AC3: a release folder on PATH at install is written through ~/.claude/desk/bin, once" \
  'grep -q "^Environment=\"PATH=$T/desk/bin/gh-shim:" "$SV" && ! grep -qF "$T/desk/releases/" "$SV" && [ "$(grep -o "$T/desk/bin/gh-shim" "$SV" | wc -l | tr -d " ")" = 1 ]'
out=$(sup install --interval 300)
agent(){ node --input-type=module -e "import { supervisorAgent } from '$T/bin/run-by.mjs'; console.log(JSON.stringify(supervisorAgent('acme__widgets')))"; }
out=$(agent)
check "#735 AC2: a loaded timer whose last run succeeded reports no failed exit" '[ "$out" = "{\"loaded\":true,\"exit\":null}" ]'
echo exit-code > "$T/result"
out=$(agent)
check "#735 AC2: a failed last run is read as launchctl print is: its code and why" '[ "$out" = "{\"loaded\":true,\"exit\":{\"code\":3,\"why\":\"exit-code\"}}" ]'
rm -f "$T/result"

# ---- DS-838: on WSL, lingering does not keep the timer running --------------------------------------
config yes yes yes
out=$(sup install --interval 300 --reload)
check "DS-838 AC1: on WSL with lingering off, install keeps the lingering note" 'grep -q "loginctl enable-linger" <<< "$out"'
check "DS-838 AC1: and says ticks run only while WSL is up, naming both ways to keep it up" 'grep -q "On WSL, ticks run only while WSL is up" <<< "$out" && grep -q "Keep a terminal open" <<< "$out" && grep -qF "Windows Task Scheduler entry at logon that runs \`wsl.exe --exec sleep infinity\`" <<< "$out"'
check "DS-838 AC1: and says how to name a non-default distro and to lift the task's 3-day limit" 'grep -qF "\`-d <distro>\` if this is not your default distro" <<< "$out" && grep -qF "\"Stop the task if it runs longer than 3 days\" turned off" <<< "$out"'
printf '#!/bin/sh\necho Linger=yes\n' > "$T/fakes/loginctl"
out=$(sup install --interval 300 --reload)
check "DS-838 AC2: on WSL with lingering on, install still says ticks run only while WSL is up" '! grep -q "Lingering is off" <<< "$out" && grep -q "On WSL, ticks run only while WSL is up" <<< "$out" && grep -qF "wsl.exe --exec sleep infinity" <<< "$out"'
printf '#!/bin/sh\necho Linger=no\n' > "$T/fakes/loginctl"
config yes yes

# ---- #735 AC3: notifications off macOS ----------------------------------------------------------
rm -f "$T"/verdict.*.json "$T/driver.mode"
LLOG="$T/lstate/supervisor.log"
queue true '{}' "$RUNNING"
verdict '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[{"key":"digest:2026-11-18T09:00","text":"Check-in 09:00: 1 question(s)"}]}'
n=$(count "$T/notify.calls"); ka0=$(count "$T/caffeinate.calls")
out=$(tick)
check "DS-1199 AC3: on Linux a tick with a worker running changes nothing about sleep" '[ "$(count "$T/caffeinate.calls")" = "$ka0" ] && [ ! -e "$T/lstate/keep-awake.json" ] && ! grep -q "keep-awake" "$LLOG"'
check "#735 AC3: on Linux the push goes out through notify-send, naming the repo" 'grep -q "desk: acme__widgets|Check-in 09:00: 1 question(s)|$" "$T/notify-send.calls" && grep -q "^notification: sent for digest:2026-11-18T09:00$" "$LLOG"'
check "#735 AC3: and not through osascript" '[ "$(count "$T/notify.calls")" = "$n" ]'
# A notify-send that cannot show one (no notification daemon), and the fake powershell.exe failing too:
# nothing is shown. The batch can still go idle, but the push is not marked sent (DS-1462 AC3): each
# idle tick tries it again until a notifier shows it.
printf '#!/bin/sh\necho "Cannot autolaunch D-Bus without X11 \\$DISPLAY" >&2; exit 1\n' > "$T/fakes/notify-send"
NOPATH="$(printf %s "$PATH" | tr : '\n' | grep -v '^/mnt/' | paste -sd: -)"
verdict '{"status":"idle","code":0,"message":"idle","waiting":[],"parked":[],"notify":true,"push":[{"key":"digest:2026-11-18T20:00","text":"Check-in 20:00"}]}'
out=$(PATH="$NOPATH" tick)
check "#735 AC3: a notify-send that fails is logged as not shown, with its error, and the batch still goes idle" 'grep -q "^notification: none shown, no notifier here could show one (notify-send: Cannot autolaunch D-Bus.*); the next tick tries again for digest:2026-11-18T20:00$" "$LLOG" && grep -q "^supervisor: batch b1 is idle" "$LLOG"'
check "DS-1462 AC3: a push no notifier showed is not recorded as sent" '! node -e "process.exit(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).notified.includes(\"digest:2026-11-18T20:00\") ? 0 : 1)" "$T/lstate/supervisor.json"'
out=$(PATH="$NOPATH" tick)
check "DS-1462 AC3: the next (idle) tick tries it again" '[ "$(grep -c "idle retry: notification none shown, no notifier here could show one .* for digest:2026-11-18T20:00$" "$LLOG")" = 1 ]'
printf '#!/bin/sh\nprintf "%%s|" "$@" >> "%s/notify-send.calls"; echo >> "%s/notify-send.calls"\n' "$T" "$T" > "$T/fakes/notify-send"
out=$(PATH="$NOPATH" tick)
check "DS-1462 AC3: once a notifier shows it, it is sent and recorded" 'grep -q "idle retry: notification sent for digest:2026-11-18T20:00$" "$LLOG" && grep -q "desk: acme__widgets|Check-in 20:00|$" "$T/notify-send.calls" && node -e "process.exit(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).notified.includes(\"digest:2026-11-18T20:00\") ? 0 : 1)" "$T/lstate/supervisor.json"'
out=$(PATH="$NOPATH" tick)
check "DS-1462 AC3: and is not sent again" '[ "$(grep -c "Check-in 20:00" "$T/notify-send.calls")" = 1 ]'
# ---- DS-1462 AC5: another repo, its database check holding every spawn for 20 minutes, is pushed by this
# repo's tick, once, with the needs-you item's words; a key its own supervisor sent is not sent again.
mkdir -p "$DESK_HOME/repos/acme__other" "$HOME/.desk-autopilot/acme__other"
printf '{"supervised":true,"tickets":{"O-1":{"state":"triaged","lane":"A"}}}\n' > "$DESK_HOME/repos/acme__other/queue.json"
node -e 'const ago = (m) => new Date(Date.now() - m * 60000).toISOString(); require("fs").writeFileSync(process.argv[1], JSON.stringify({ at: ago(0), failing: ["database"], holding: ["database"], since: { database: ago(20) }, results: { database: { ok: false, why: "docker not found" } }, fixes: { database: "start Docker" } }))' "$HOME/.desk-autopilot/acme__other/health.json"
n0=$(grep -c "acme__other" "$T/notify-send.calls")
out=$(PATH="$NOPATH" tick)
check "DS-1462 AC5: another repo held on its health check is pushed by this tick" '[ "$(grep -c "acme__other: the local database health check has failed since .* (docker not found), so no new worker has started there for [0-9]*m.*Fix: start Docker" "$T/notify-send.calls")" = $((n0 + 1)) ] && grep -q "stalled repos: notification: sent for health:acme__other:database" "$LLOG"'
out=$(PATH="$NOPATH" tick)
check "DS-1462 AC5: and only once" '[ "$(grep -c "acme__other" "$T/notify-send.calls")" = $((n0 + 1)) ]'
rm -rf "$DESK_HOME/repos/acme__other" "$HOME/.desk-autopilot/acme__other"
waitlines "$T/driver.calls" "$(started)"

out=$(sup uninstall); rc=$?
check "#735 AC4: uninstall disables the timer and removes the units" '[ $rc -eq 0 ] && grep -qx -- "--user disable --now com.desk-skills.supervisor.acme__widgets.timer com.desk-skills.supervisor.acme__widgets.path" "$T/systemctl.calls" && [ ! -f "$SV" ] && [ ! -f "$TM" ] && [ ! -f "$PU" ] && [ ! -f "$T/active" ]'
out=$(sup status); rc=$?
check "#735 AC4: status then says not installed" '[ $rc -eq 1 ] && grep -q "not installed" <<< "$out"'
out=$(sup install); rc=$?
check "DS-1843 AC1: on systemd too, turned off and on, the timer runs at the interval it ran at before" '[ $rc -eq 0 ] && grep -qx "OnUnitActiveSec=300s" "$TM"'
out=$(sup uninstall); rm -f "$T/lstate/supervisor.interval"
unset XDG_CONFIG_HOME; export DESK_PLATFORM=darwin

# ---- a tick loaded from an older release starts the installed release's driver ----
# The tick runs from releases/sOld while `current` names sNew (an install landed mid-tick), on a batch
# of its own: the driver watchOrStart spawns is sNew's merge-driver.sh, which says which it is.
for r in sOld sNew; do
  mkdir -p "$DESK_HOME/releases/$r/bin"; cp "$T/bin/supervisor.mjs" "$DESK_HOME/releases/$r/bin/"; link_bin "$T/bin" "$DESK_HOME/releases/$r/bin"
  printf '#!/bin/sh\necho "%s $*" >> "%s/rel.calls"\necho "00:00:01Z merge driver exited 0"\n' "$r" "$T" > "$DESK_HOME/releases/$r/bin/merge-driver.sh"
  chmod +x "$DESK_HOME/releases/$r/bin/merge-driver.sh"
done
ln -sfn releases/sNew "$DESK_HOME/current"
(
  export DESK_AUTOPILOT_STATE="$T/s1727" DESK_QUEUE="$T/q1727.json"
  queue true '{}' "$RUNNING"; verdict "$NOTHING"
  cd "$T/repo" && node "$DESK_HOME/releases/sOld/bin/supervisor.mjs" tick --foreground >/dev/null 2>&1
)
waitlines "$T/rel.calls" 1
check "issue-1727 AC2: a tick from release A while current is B spawns B's merge-driver.sh" '[ "$(cat "$T/rel.calls" 2>/dev/null)" = "sNew --all-batches --log" ]'
rm -f "$DESK_HOME/current"

# ---- DS-1231: Batches run by supervisor takes over a batch its session stopped running ----------
# A session's own batch (`supervised` unset) in a repo whose §3b "Batches run by" is supervisor: left
# while its session ran a pass within two intervals (no agent is installed now, so 180s each), taken
# over (supervised=true, logged, and its pass run) once it has run none for longer.
(
  export DESK_AUTOPILOT_STATE="$T/s1231" DESK_QUEUE="$T/q1231.json"
  L="$T/s1231/supervisor.log"; f0=$FAIL
  config yes yes
  printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Batches run by | `supervisor` | `%s` |\n' supervisor >> "$T/cfg/repos/acme__widgets/config.md"
  queue null '{}' '{"A":{"key":"A","state":"ready"}}' d1; verdict "$NOTHING"
  supq(){ node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).supervised)' "$DESK_QUEUE"; }
  BF=$(node -e 'import(process.argv[1]).then((m) => console.log(m.beatFile(process.argv[2], process.argv[3])))' "$B/borrow.mjs" "$T/s1231" "$DESK_QUEUE")
  mkdir -p "$T/s1231/orchestrators"
  # beat <minutes ago>: the session's last pass then.
  # beat <minutes ago> [<loop interval in minutes>]: the session's last pass then, and the next pass its loop recorded.
  beat(){ node -e 'const p = Date.now() - Number(process.argv[3]) * 60000, t = new Date(p).toISOString(), n = process.argv[4]; require("fs").writeFileSync(process.argv[1], JSON.stringify({ queue: process.argv[2], batch: "d1", pid: 1, at: t, pass: t, session: "sess-1231", ...(n ? { next: new Date(p + Number(n) * 60000).toISOString() } : {}) }))' "$BF" "$DESK_QUEUE" "$1" "${2:-}"; }
  n=$(count "$T/pass.calls")
  # No pass yet: still being triaged or planned, so it is left as any batch not handed over is.
  tick >/dev/null
  check "DS-1231: a batch with no pass yet is not taken over" '[ "$(supq)" = null ] && [ "$(count "$T/pass.calls")" = "$n" ] && grep -q "batch d1 is not handed over: no pass until Stage 4" "$L"'
  beat 2; tick >/dev/null; tick >/dev/null
  check "DS-1231 AC2: a batch whose session ran a pass within two intervals is left alone, and the log says once which session and the command, after its no-pass line" \
    '[ "$(supq)" = null ] && [ "$(count "$T/pass.calls")" = "$n" ] && [ "$(grep -c "batch d1 is not handed over: Batches run by is supervisor, but session sess-1231 runs it" "$L")" = 1 ] && grep -q "once that session runs no pass for two intervals (360s); to hand it over now, run queue.mjs set-batch supervised=true" "$L"'
  beat 7 10; tick >/dev/null
  check "DS-1231: a session whose loop recorded a 10-minute interval is left while its last pass is within two of those" '[ "$(supq)" = null ] && [ "$(count "$T/pass.calls")" = "$n" ]'
  beat 7; tick >/dev/null
  check "DS-1231 AC1: once its session has run no pass for over two intervals, the supervisor takes it over, logs it and runs its pass" \
    '[ "$(supq)" = true ] && [ "$(count "$T/pass.calls")" = $((n + 1)) ] && grep -q "batch d1 taken over from its session: Batches run by is supervisor, and the session has run no pass since .*, over two intervals (360s)" "$L"'
  # Set to session, or taken back on purpose (supervised false): never taken over, however stale.
  queue null '{}' '{"A":{"key":"A","state":"ready"}}' d2; beat 60
  sed -i.bak 's/| `supervisor` | `supervisor` |/| `supervisor` | `session` |/' "$T/cfg/repos/acme__widgets/config.md"
  tick >/dev/null
  check "DS-1231: Batches run by session leaves a stale session batch alone" '[ "$(supq)" = null ] && [ "$(count "$T/pass.calls")" = $((n + 1)) ]'
  sed -i.bak 's/| `supervisor` | `session` |/| `supervisor` | `supervisor` |/' "$T/cfg/repos/acme__widgets/config.md"
  queue false '{}' '{"A":{"key":"A","state":"ready"}}' d3; beat 60; tick >/dev/null
  check "DS-1231: a batch taken back on purpose (supervised false) is not taken over" '[ "$(supq)" = false ] && [ "$(count "$T/pass.calls")" = $((n + 1)) ]'
  [ "$FAIL" -eq "$f0" ]
) || FAIL=$((FAIL + 1))
config yes yes

# ---- DS-1395 AC3/AC4: a tick reads no PR the queue records merged or closed, and still reads an open one ----
# A logging gh first on PATH. The tick runs the batch's pass (the fake) and then its merge-set check.
(
  export DESK_AUTOPILOT_STATE="$T/s1395" DESK_QUEUE="$T/q1395.json"
  mkdir -p "$T/gh1395"
  printf '#!/bin/sh\necho "$*" >> "%s/gh1395.calls"\necho OPEN\n' "$T" > "$T/gh1395/gh"; chmod +x "$T/gh1395/gh"
  export PATH="$T/gh1395:$PATH"
  f0=$FAIL
  DONE='"A":{"key":"A","state":"done","result":{"pr":20},"merged_at":"2026-10-30T11:00:00Z"},"B":{"key":"B","state":"done","result":{"pr":22},"pr_status":{"pr":22,"state":"CLOSED"}}'
  queue true '{}' "{$DONE}" e1; verdict "$NOTHING"
  tick >/dev/null
  check "DS-1395 AC3: a tick on a batch whose PRs are all recorded merged or closed makes no gh call" '[ ! -s "$T/gh1395.calls" ]'
  queue true '{}' "{$DONE,\"C\":{\"key\":\"C\",\"state\":\"done\",\"result\":{\"pr\":24},\"pr_status\":{\"pr\":24,\"state\":\"OPEN\"}}}" e2
  tick >/dev/null
  out=$(cat "$T/gh1395.calls" 2>/dev/null)
  check "DS-1395 AC4: a tick still reads the PR recorded open, and only that one" 'grep -q "^pr view 24 " <<< "$out" && ! grep -qE "^pr view (20|22) " <<< "$out"'
  [ "$FAIL" -eq "$f0" ]
) || FAIL=$((FAIL + 1))

# ---- DS-1463 AC3/AC4: a tick runs graduation's daily run, logs it, and puts each flip PR it opened in the
# decision log, which the check-in digest lists. A fake graduation.mjs stands in for the daily run.
rm -f "$T/bin/graduation.mjs"
cat > "$T/bin/graduation.mjs" <<EOF
import { existsSync, appendFileSync } from 'node:fs';
export const dailyDone = () => existsSync('$T/grad.done');
if (process.argv[2] === 'daily') {
  appendFileSync('$T/grad.calls', process.argv.slice(2).join(' ') + '\\n');
  console.log(JSON.stringify({ ran: true, day: '2026-12-08', channel: 'early', lines: ['1 new setting on here: job-tokens', 'GRADUATE job-tokens: opened https://github.com/acme/desk-skills/pull/42'],
    opened: [{ name: 'job-tokens', url: 'https://github.com/acme/desk-skills/pull/42', since: '2026-12-01', days: 7 }] }));
}
EOF
queue true '{}' '{}' g1; verdict "$NOTHING"
out=$(tick)
check "DS-1463 AC3: a tick runs graduation's daily run" '[ "$(cat "$T/grad.calls" 2>/dev/null)" = "daily --json" ]'
GS="$DESK_AUTOPILOT_STATE"
check "DS-1463 AC3: and logs its lines in the standing batch's log" 'grep -q "graduation:" "$GS/supervisor.log" && grep -q "GRADUATE job-tokens: opened https://github.com/acme/desk-skills/pull/42" "$GS/supervisor.log"'
check "DS-1463 AC4: the flip PR it opened is a taken call in the decision log, with its PR" 'grep -q "\"pr\":\"https://github.com/acme/desk-skills/pull/42\"" "$GS/decisions.jsonl" && grep -q "\"source\":\"graduation\"" "$GS/decisions.jsonl"'
touch "$T/grad.done"; out=$(tick)
check "DS-1463 AC3: once the day's run has gone, a tick does not run it again" '[ "$(count "$T/grad.calls")" = 1 ]'
rm -f "$T/bin/graduation.mjs"

# ---- DS-1979 AC9: a tick runs the Models routes' daily build and logs what it says. A fake stands in for it.
link_bin "$B" "$T/bin"
rm -f "$T/bin/models-routes.mjs"
echo "import { appendFileSync } from 'node:fs'; appendFileSync('$T/routes.calls', process.argv.slice(2).join(' ') + '\\n'); console.log('Claude one: 5 listed, 3 scored');" > "$T/bin/models-routes.mjs"
queue true '{}' '{}' g2; verdict "$NOTHING"
out=$(DESK_USAGE_DIR="$T/routes-usage" tick)
check "DS-1979 AC9: a tick on a computer with no Models data builds no routes" '[ ! -e "$T/routes.calls" ] && ! grep -q "ERR_" <<< "$out"'
mkdir -p "$T/routes-usage/models/v1/acme"; echo '{}' > "$T/routes-usage/models/v1/acme/current.json"
out=$(DESK_USAGE_DIR="$T/routes-usage" tick)
check "DS-1979 AC9: a tick runs the day's build of the Models routes" '[ "$(cat "$T/routes.calls" 2>/dev/null)" = run ]'
check "DS-1979 AC9: and logs its lines in the standing batch's log" 'grep -q "models routes:" "$DESK_AUTOPILOT_STATE/supervisor.log" && grep -q "Claude one: 5 listed, 3 scored" "$DESK_AUTOPILOT_STATE/supervisor.log"'
rm -f "$T/bin/models-routes.mjs"

# ---- DS-1982 AC12: a tick runs the week's look in the archive where one is due. A fake stands in for it.
link_bin "$B" "$T/bin"
rm -f "$T/bin/models-archive.mjs" "$T/bin/models-routes.mjs"
echo "import { appendFileSync } from 'node:fs'; appendFileSync('$T/archive.calls', process.argv.slice(2).join(' ') + '\\n'); console.log('The archive has no newer copy');" > "$T/bin/models-archive.mjs"
stamped(){ node -e 'const at = new Date(Date.now() - process.argv[2] * 864e5).toISOString(); require("fs").writeFileSync(process.argv[1], JSON.stringify({ v: 1, day: "2026-01-01", checked_at: at }))' "$T/routes-usage/models/v1/acme/archive.json" "$1"; }
queue true '{}' '{}' g3; verdict "$NOTHING"
stamped 6; out=$(DESK_USAGE_DIR="$T/routes-usage" tick)
check "DS-1982 AC12: a tick within a week of the last completed check leaves the archive alone" '[ ! -e "$T/archive.calls" ]'
stamped 8; out=$(DESK_USAGE_DIR="$T/routes-usage" tick)
check "DS-1982 AC12: once a week has passed a tick runs it, and logs what it says" '[ "$(cat "$T/archive.calls" 2>/dev/null)" = run ] && grep -q "The archive has no newer copy" "$DESK_AUTOPILOT_STATE/supervisor.log"'
rm -f "$T/bin/models-archive.mjs"

# ---- DS-1569: the hourly promises check reads what the tick's own passes leave -------------------
# Every flow's evidence is days old, as after the computer slept, until the pass ($T/pass.leaves) writes it.
# A home of its own, with no queue or state named: a tick pinned to one batch does not run the check.
link_bin "$B" "$T/bin"
SECTION3B='| Batches run by | `supervisor` | `supervisor` |'; config yes yes
OLD_HOME="$HOME"; OLD_DESK="$DESK_HOME"; OLD_STATE="$DESK_AUTOPILOT_STATE"; OLD_QUEUE="$DESK_QUEUE"
unset DESK_AUTOPILOT_STATE DESK_QUEUE
export HOME="$T/h1569" DESK_HOME="$T/d1569"
GS="$HOME/.desk-autopilot/acme__widgets"
W="$GS/promises-watch.json"; BEAT="$GS/orchestrators/beat.json"; REL="$HOME/.desk-autopilot/maintenance/release.json"
opened(){ node -e 'for (const f of process.argv.slice(1)) try { console.log(Object.keys(JSON.parse(require("fs").readFileSync(f, "utf8")).open).join("\n")); } catch { /* none */ }' "$W" "$HOME/.desk-autopilot/promises/promises-watch.json"; }
asked(){ node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).asks.map((a) => a.flow ?? "").join("\n")); } catch { /* none */ }' "$1/asks.json"; }
DREW="$HOME/.desk-autopilot/unblock/pages/acme__widgets.json"
slept(){ rm -rf "$W" "$HOME/.desk-autopilot/promises" "$GS/asks.json"; mkdir -p "$(dirname "$BEAT")" "$(dirname "$REL")" "$(dirname "$DREW")"; touch -t 202001010000 "$BEAT" "$REL" "$DREW"; }
bq "$DESK_HOME/repos/acme__widgets/queue.json" p1 true "$RUNNING"; verdict "$NOTHING"
slept; touch "$T/pass.leaves"; out=$(tick; opened)
check "DS-1569 AC1: the first tick after the computer slept raises no flow its own pass refreshes" '[ -f "$W" ] && ! grep -qxE "supervisor-tick|release-check|supervisor-pass|supervisor-code" <<< "$out"'
check "DS-1808: nor for the unblock map, which the tick rebuilds before the check" '[ -s "$DREW" ] && ! grep -qx unblock-map <<< "$out"'
# A refresh that builds nothing, in place of the real one.
rm -f "$T/bin/unblock-refresh.mjs"; echo "console.log(JSON.stringify({ ran: false, why: 'busy' }));" > "$T/bin/unblock-refresh.mjs"
rm -f "$T/pass.leaves"; slept; out=$(tick; opened)
check "DS-1808: a tick that rebuilds no map has the unblock-map flow raised" 'grep -qx unblock-map <<< "$out"'
check "DS-1569 AC1: one whose pass leaves nothing is still raised" 'grep -qx supervisor-tick <<< "$out" && grep -qx release-check <<< "$out"'
out="$(cd "$T/repo" && DESK_AUTOPILOT_STATE="$T/state2" node "$T/bin/desk-env.mjs" promises --watch 2>&1; asked "$T/state2")"
check "DS-1569 AC7: a second repo's check raises its own stopped flow, and none the first raised for the machine" 'asked "$GS" | grep -qx release-check && grep -qx supervisor-tick <<< "$out" && ! grep -qxE "release-check|checkin-digest" <<< "$out"'
slept; sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$GS/supervisor.lock"
out=$(tick)
check "DS-1569 AC1: a tick whose pass another run holds leaves the check to a later one" '[ ! -f "$W" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$GS/supervisor.lock"
out=$(tick)
check "DS-1569 AC1: which runs it" '[ -f "$W" ]'
SECTION3B=""; config yes yes
export HOME="$OLD_HOME" DESK_HOME="$OLD_DESK" DESK_AUTOPILOT_STATE="$OLD_STATE" DESK_QUEUE="$OLD_QUEUE"

# Let any detached fake driver finish before the scratch directory goes.
waitlines "$T/driver.calls" "$(started)"
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
