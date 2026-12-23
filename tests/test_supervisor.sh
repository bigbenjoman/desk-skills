#!/usr/bin/env bash
# suite: supervisor (launchd and systemd passes, the merge driver, notifications)
# layer: L2
# budget: 930 DS-1858 (774 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# supervisor.mjs with a fake pass.mjs, a fake merge driver, a fake launchctl and a fake osascript, as
# on macOS (DESK_PLATFORM=darwin), then a fake systemctl and a fake notify-send, as on Linux:
# install writes a RunAtLoad agent with the interval, a tick runs one pass for a handed-over batch and
# logs its report, starts one merge driver while tickets are still to merge, skips while a pass runs,
# notifies once per new set of items, passes on only the approvals recorded with the batch, runs
# nothing for an idle batch until it changes, and uninstall removes the agent. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"
# Resolved, as node resolves the script's own path: macOS temp dirs sit behind /private.
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-supervisor.XXXXXX")" && pwd -P)"
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
# The fake drivers a tick starts, detached, run until stopped.
trap 'stop_drivers "$T"; rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/bin" "$T/fakes" "$T/repo" "$T/state"
export HOME="$T/home"
unset DESK_CONFIG DESK_REPO_DIR DESK_REPO_ROOT DESK_SLUG DESK_STATE DESK_DEFAULT_BRANCH DESK_GH_REPO \
  AUTOPILOT_DRY_RUN AUTOPILOT_BASE_PUSH_APPROVED DESK_AUTOPILOT_WORKER
export DESK_CONFIG_ROOT="$T/cfg" DESK_REPO_OVERRIDE=acme/widgets DESK_HOME="$T/desk" \
  DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json" DESK_SKILLS_DIR="$T/no-skills" DESK_PLATFORM=darwin
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

# config <autopilot-workers> <autopilot-merge> [<running on WSL?>, default no, so a WSL host reads as plain Linux]
# $SECTION3B and $SECTION4, where set, are a §3b and a §4 table's rows, written after §3.
SECTION3B=""; SECTION4=""
config(){ mkdir -p "$T/cfg/repos/acme__widgets"; cat > "$T/cfg/repos/acme__widgets/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |
| Running on WSL? | \`${3:-no}\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`$1\` |
| \`autopilot-merge\` | The merge driver merges | \`ask\` | \`$2\` |
| \`pr-merge-green\` | Merge on green | \`ask\` | \`yes\` |
EOF
if [ -n "$SECTION3B" ]; then printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n%s\n' "$SECTION3B" >> "$T/cfg/repos/acme__widgets/config.md"; fi
if [ -n "$SECTION4" ]; then printf '\n## 4. Tools\n| Field | Value |\n|---|---|\n%s\n' "$SECTION4" >> "$T/cfg/repos/acme__widgets/config.md"; fi
}
config yes yes

# The supervisor copied beside the fakes below and links to the real modules (link_bin, after them),
# so it runs the fakes next to it. installed.mjs is copied too: it restarts the merge driver beside it,
# which must be the fake.
# shellcheck source=link_bin.sh
. "$S/link_bin.sh"
cp "$B/supervisor.mjs" "$B/installed.mjs" "$T/bin/"
# The fake pass reads its batch's base as the real one does, so a base it inherited is refused here too.
# verdict.<batch>.json (standing for the standing batch), where it exists, is that batch's own verdict.
cat > "$T/bin/pass.mjs" <<EOF
import { appendFileSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { spawn } from 'node:child_process';
import * as E from './desk-env.mjs';
appendFileSync('$T/pass.calls', \`\${process.env.AUTOPILOT_USER_APPROVED ?? '-'} \${process.env.AUTOPILOT_BASE_PUSH_APPROVED ?? '-'}\\n\`);
// exit.during: a worker exits while this pass runs, once.
if (existsSync('$T/exit.during')) { rmSync('$T/exit.during'); mkdirSync(E.exitsDir(), { recursive: true }); writeFileSync(\`\${E.exitsDir()}/B.2.json\`, '{}\\n'); }
// exit.renamed: Y-1's worker's exit is renamed in while this pass runs, keeping the mtime of a file written long before, once.
if (existsSync('$T/exit.renamed')) { rmSync('$T/exit.renamed'); const f = \`\${E.exitsDir()}/Y1.9.json\`; writeFileSync(f, '{}\\n'); utimesSync(f, new Date('2020-01-01'), new Date('2020-01-01')); }
// exit.burst: ten workers exit over a second from now, the first while this pass runs, once.
if (existsSync('$T/exit.burst')) {
  rmSync('$T/exit.burst'); writeFileSync(\`\${E.exitsDir()}/A.b1.json\`, '{}\\n');
  const more = "const fs = require('fs'); let i = 1; const t = setInterval(() => { i += 1; fs.writeFileSync(process.argv[1] + '/A.b' + i + '.json', '{}'); if (i === 10) clearInterval(t); }, 100);";
  spawn(process.execPath, ['-e', more, E.exitsDir()], { detached: true, stdio: 'ignore' }).unref();
}
// pass.leaves: the pass leaves what a real one does, its heartbeat and the release check's record.
if (existsSync('$T/pass.leaves')) for (const f of [\`\${E.stateDir()}/orchestrators/beat.json\`, \`\${process.env.HOME}/.desk-autopilot/maintenance/release.json\`]) writeFileSync(f, '{}\\n');
appendFileSync('$T/pass.args', \`\${process.argv.slice(2).join(' ')}\\n\`);
// The hard limit the supervisor gives the pass, from which it works out its soft deadline.
appendFileSync('$T/pass.limit', \`\${process.env.DESK_PASS_LIMIT_MS ?? '-'}\\n\`);
// Whether the keep-awake was held as this pass began (DS-1202 AC4).
appendFileSync('$T/pass.awake', \`\${existsSync('$T/state/keep-awake.json') ? 'held' : 'none'}\\n\`);
appendFileSync('$T/pass.woken', \`\${process.env.DESK_BATCH ?? '-'} \${process.argv.includes('--woken')}\\n\`);
// pass.outlasts: the pass is still running as the time in it comes, once.
if (existsSync('$T/pass.outlasts')) {
  const at = Date.parse(readFileSync('$T/pass.outlasts', 'utf8')); rmSync('$T/pass.outlasts');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, at - Date.now()) + 50);
}
let base;
try { E.applyBatchBase(); base = E.defaultBranch(); } catch { base = 'REFUSED'; }
appendFileSync('$T/pass.batches', \`\${process.env.DESK_BATCH ?? '-'} \${base}\\n\`);
const own = \`$T/verdict.\${process.env.DESK_BATCH ?? 'standing'}.json\`;
const v = JSON.parse(readFileSync(existsSync(own) ? own : '$T/verdict.json', 'utf8'));
console.log(JSON.stringify(v));
process.exitCode = v.code;
EOF
# The check-in an idle tick runs: whatever $T/checkin.json holds.
cat > "$T/bin/digest.mjs" <<EOF
import { readFileSync, existsSync } from 'node:fs';
let d = { status: 'not_due', push: null };
// checkin.hangs: a check-in that never answers.
if (existsSync('$T/checkin.hangs')) await new Promise((r) => setTimeout(r, 60_000));
try { d = JSON.parse(readFileSync('$T/checkin.json', 'utf8')); } catch {}
console.log(JSON.stringify(d));
EOF
# The unblock step an idle tick runs (DS-1130): whatever $T/unblock.json holds, else nothing to push.
cat > "$T/bin/unblock-push.mjs" <<EOF
import { readFileSync } from 'node:fs';
let d = { push: null, lines: [] };
try { d = JSON.parse(readFileSync('$T/unblock.json', 'utf8')); } catch {}
console.log(JSON.stringify(d));
EOF
# The maintenance step an idle tick runs: no window.
echo "console.log(JSON.stringify({ hold: false, lines: [] }));" > "$T/bin/maintenance.mjs"
link_bin "$B" "$T/bin"
# The merge driver, whose output the supervisor sends to merge-driver.log. By default it ends as the
# real one does, with its exit line; driver.mode `fail` stops it at once as a signed-out gh does, and
# `hang` keeps it running, holding the lock. driver.calls is written last, once its log lines are out.
# Started with --all-batches, as the supervisor starts it, the lock it holds is the repo's.
cat > "$T/bin/merge-driver.sh" <<EOF
#!/bin/sh
echo "\${DESK_BATCH:--} \$*" >> "$T/driver.batches"
case "\$(cat "$T/driver.mode" 2>/dev/null)" in
  fail) echo "00:00:01Z FAIL: gh is signed out (HTTP 401: Bad credentials) — nothing can merge until \\\`gh auth login\\\`; stopping"
        echo "00:00:01Z merge driver exited 1"; echo "\$@" >> "$T/driver.calls"; exit 1 ;;
  hang) mkdir -p "$T/state/merge-driver/repo.lock.d"; echo \$\$ > "$T/state/merge-driver/repo.lock.d/pid"
        echo "\$@" >> "$T/driver.calls"; exec sleep 30 ;;
  # setup: still in the setup the real one runs before it takes the repo's lock.
  setup) echo "\$@" >> "$T/driver.calls"; exec sleep 30 ;;
  # loop: as the real one at rest, it records the version of the release it runs from in its lock,
  # sleeps between loops (or, with $T/busy, is mid-loop: its child is not sleep), and on TERM drops the lock.
  loop) D="\${DESK_AUTOPILOT_STATE:-$HOME/.desk-autopilot/acme__widgets}/merge-driver.lock.d"
        case "\$*" in *--all-batches*) D="\${D%/merge-driver.lock.d}/merge-driver/repo.lock.d" ;; esac
        mkdir -p "\$D"; echo \$\$ > "\$D/pid"
        node "\$(dirname "\$0")/installed.mjs" running > "\$D/version"
        echo "\$@" >> "$T/driver.calls"
        trap 'rm -rf "\$D"; exit 143' TERM
        while true; do if [ -f "$T/busy" ]; then tail -f /dev/null; else sleep 30; fi; done ;;
esac
echo "00:00:01Z merge driver exited 0"; echo "\$@" >> "$T/driver.calls"
EOF
cat > "$T/fakes/launchctl" <<EOF
#!/bin/sh
echo "\$@" >> "$T/launchctl.calls"
case "\$1" in
  print) [ -f "$T/loaded" ] ;;
  bootstrap) touch "$T/loaded" ;;
  bootout) rm -f "$T/loaded" ;;
esac
EOF
printf '#!/bin/sh\n[ -f "%s/notify.fails" ] && exit 1\nprintf "%%s|" "$@" >> "%s/notify.calls"; echo >> "%s/notify.calls"\n' "$T" "$T" "$T" > "$T/fakes/osascript"
printf '#!/bin/sh\necho OPEN\n' > "$T/fakes/gh"
# A fake caffeinate records its pid and arguments, and holds for a while as the real one does, named
# caffeinate by ps as the real one is, which keepAwake checks. macOS names a process by its argv[0], so
# there it is sleep run through a link named caffeinate (macOS kills a copied system binary). Linux names
# it by the file it ran, and a multi-call coreutils refuses to run as caffeinate, so there it is a script
# of that name that sleeps a second at a time.
mkdir -p "$T/fakes/held"
if [ "$(uname)" = Darwin ]; then ln -s "$(command -v sleep)" "$T/fakes/held/caffeinate"
else printf '#!/bin/bash\nend=$((SECONDS + ${1:-20}))\nwhile [ "$SECONDS" -lt "$end" ]; do sleep 1; done\n' > "$T/fakes/held/caffeinate"; chmod +x "$T/fakes/held/caffeinate"; fi
printf '#!/bin/bash\necho "$$ $*" >> "%s/caffeinate.calls"\nexec -a caffeinate "%s/fakes/held/caffeinate" 20\n' "$T" "$T" > "$T/fakes/caffeinate"
chmod +x "$T/bin/merge-driver.sh" "$T/fakes/launchctl" "$T/fakes/osascript" "$T/fakes/gh" "$T/fakes/caffeinate"
export PATH="$T/fakes:$PATH"

sup(){ (cd "$T/repo" && node "$T/bin/supervisor.mjs" "$@" 2>&1); }
tick(){ sup tick --foreground; }
# queue <supervised> <approved json> <tickets json> [batch]
queue(){ printf '{"version":1,"batch":"%s","supervised":%s,"approved":%s,"tickets":%s}\n' "${4:-b1}" "$1" "$2" "$3" > "$DESK_QUEUE"; }
verdict(){ printf '%s\n' "$1" > "$T/verdict.json"; }
count(){ if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
# The merge driver and a plain tick run detached, so their files land after the tick returns: wait
# (at most 10s) for <file> to reach <n> lines.
waitlines(){ i=0; while [ "$(count "$1")" -lt "$2" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done; }
started(){ grep -c "^merge driver: started" "$LOG"; }
LOG="$T/state/supervisor.log"
RUNNING='{"A":{"key":"A","state":"running"},"B":{"key":"B","state":"parked","held_by":"A","park":{"question":"held by orchestrator: blocked by A"}}}'
NOTHING='{"status":"nothing_yet","code":10,"message":"no change this pass","waiting":[],"parked":[],"notify":false}'

# ---- install (AC2) -----------------------------------------------------------------------------
PL="$HOME/Library/LaunchAgents/com.desk-skills.supervisor.acme__widgets.plist"
out=$(sup install); rc=$?
check "install exits 0" '[ $rc -eq 0 ]'
check "install writes the agent" '[ -f "$PL" ]'
check "the agent runs at load (login)" 'grep -A1 "<key>RunAtLoad</key>" "$PL" | grep -q "<true/>"'
check "the agent runs every 180s by default" 'grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>180</integer>"'
check "the agent runs a tick of this supervisor" 'grep -q "<string>$T/bin/supervisor.mjs</string>" "$PL" && grep -q "<string>tick</string>" "$PL"'
check "the agent works in the repo root" 'grep -A1 "<key>WorkingDirectory</key>" "$PL" | grep -q "$T/repo"'
check "the agent leaves the merge driver running" 'grep -A1 "<key>AbandonProcessGroup</key>" "$PL" | grep -q "<true/>"'
check "install bootstraps the agent" 'grep -q "^bootstrap gui/[0-9]* $PL$" "$T/launchctl.calls"'
EX="$T/state/exits"
check "DS-695: install makes the exits folder, and the agent ticks when it changes, at most every 20s" '[ -d "$EX" ] && grep -A2 "<key>WatchPaths</key>" "$PL" | grep -qF "<string>$EX</string>" && grep -A1 "<key>ThrottleInterval</key>" "$PL" | grep -q "<integer>20</integer>"'
out=$(sup install)
check "an unchanged install does not reload" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = 1 ] && grep -q "unchanged" <<< "$out"'
out=$(sup install --interval 300)
check "a new interval reloads the agent" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = 2 ] && grep -A1 "<key>StartInterval</key>" "$PL" | grep -q "<integer>300</integer>"'
out=$(sup install --interval 5); rc=$?
check "an interval under a minute is refused" '[ $rc -eq 2 ]'
out=$(sup status); rc=$?
check "status names the agent as loaded" '[ $rc -eq 0 ] && grep -q "installed (every 300s), loaded" <<< "$out"'
out=$(DESK_CONFIG_PREFLIGHT=off sup install --interval 300)
check "DS-872 AC7: DESK_CONFIG_PREFLIGHT=off at install is carried into the launchd agent's environment" 'grep -A1 "<key>DESK_CONFIG_PREFLIGHT</key>" "$PL" | grep -q "<string>off</string>"'
out=$(sup install --interval 300)
check "DS-872: an install without it leaves it out" '! grep -q "DESK_CONFIG_PREFLIGHT" "$PL"'

# ---- a batch not handed over -------------------------------------------------------------------
queue false '{}' "$RUNNING"; verdict "$NOTHING"
out=$(tick); out=$(tick)
check "no pass for a batch not handed over at Stage 4" '[ "$(count "$T/pass.calls")" = 0 ]'
check "the log says so, once" '[ "$(grep -c "batch b1 is not handed over" "$LOG")" = 1 ]'

# ---- AC1 and AC3: a pass runs, its report is logged, the merge driver starts -------------------
queue true '{}' "$RUNNING"
out=$(tick); rc=$?
check "a tick exits 0" '[ $rc -eq 0 ]'
check "AC1: a pass runs" '[ "$(count "$T/pass.calls")" = 1 ]'
check "AC1: its report is appended to the supervisor log" 'grep -q "pass: exit 10 (nothing_yet)" "$LOG" && grep -q "^no change this pass$" "$LOG"'
check "DS-185 AC6 and DS-221 AC4: the pass is named the supervisor's, and records the next tick, one interval away, as its next pass" 'grep -qx -- "--json --by supervisor --next +300" "$T/pass.args"'
check "pass soft deadline: the supervisor gives the pass the 20-minute limit it kills it at, in DESK_PASS_LIMIT_MS" '[ "$(tail -1 "$T/pass.limit")" = 1200000 ]'
waitlines "$T/driver.calls" 1
check "AC3: the merge driver starts, the repo's one driver for all its batches" '[ "$(started)" = 1 ] && grep -qx -- "--all-batches --log" "$T/driver.calls"'

# ---- AC2 by launchd's own path: a plain tick returns at once and the work lands -----------------
out=$(sup tick); rc=$?
waitlines "$T/pass.calls" 2
check "a plain tick (what launchd runs) still runs a pass" '[ $rc -eq 0 ] && [ "$(count "$T/pass.calls")" = 2 ]'
i=0; while { [ "$(started)" -lt 2 ] || [ -f "$T/state/supervisor.lock" ]; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
check "the detached run finishes and releases its lock" '[ "$(started)" = 2 ] && [ ! -f "$T/state/supervisor.lock" ]'
waitlines "$T/driver.calls" 2

# ---- AC4: a driver holding the lock means no second one -----------------------------------------
sleep 30 & HOLDER=$!
RL="$T/state/merge-driver/repo.lock.d"
mkdir -p "$RL"; echo "$HOLDER" > "$RL/pid"
n=$(started)
out=$(tick)
check "AC4: no second merge driver while one holds the repo's lock" '[ "$(started)" = "$n" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
out=$(tick)
check "a dead driver's lock does not stop a new one" '[ "$(started)" = $((n + 1)) ]'
rm -rf "$RL"
waitlines "$T/driver.calls" "$(started)"
waitlines "$T/driver.calls" "$(started)"
check "DS-225: a driver that exits 0 is logged as stopped, not failed, and notifies nothing" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, exit 0): it wrote nothing to its log$" "$LOG" && [ "$(count "$T/notify.calls")" = 0 ]'

# ---- DS-225: why a merge driver stopped, and a notification after 2 failed starts ---------------
drv(){ node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).driver ?? {}; console.log(s[process.argv[2]])' "$T/state/supervisor.json" "$1"; }
echo fail > "$T/driver.mode"
out=$(tick); waitlines "$T/driver.calls" "$(started)"      # logs the last exit 0, starts one that fails
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC1: the next tick logs the reason from the driver's log, not started" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, exit 1): FAIL: gh is signed out (HTTP 401: Bad credentials)" "$LOG"'
check "DS-225 AC1: the supervisor's record keeps the reason" 'drv reason | grep -q "^FAIL: gh is signed out" && [ "$(drv failures)" = 1 ]'
check "DS-225: one failed start notifies nothing yet" '[ "$(count "$T/notify.calls")" = 0 ]'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC3: 2 failed starts in a row send one notification naming the repo and the reason" '[ "$(count "$T/notify.calls")" = 1 ] && grep -q "|desk: acme__widgets|The merge driver failed 2 starts in a row: FAIL: gh is signed out (HTTP 401: Bad credentials)" "$T/notify.calls" && grep -q "^notification: sent for the merge driver (2 failed starts in a row)$" "$LOG"'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-225 AC3: a third failed start sends no second notification" '[ "$(count "$T/notify.calls")" = 1 ] && [ "$(drv failures)" = 3 ]'
echo hang > "$T/driver.mode"
out=$(tick)
i=0; while [ ! -s "$RL/pid" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
before=$(grep -c "merge driver" "$LOG")
out=$(tick); out=$(tick)
check "DS-225 AC4: a driver running normally gets nothing new in the log" '[ "$(grep -c "merge driver" "$LOG")" = "$before" ] && grep -q "pass: exit 10" "$LOG"'
check "DS-225 AC4: a running driver ends the run of failures" '[ "$(drv failures)" = 0 ] && [ "$(drv notified)" = false ]'
kill "$(cat "$RL/pid")" 2>/dev/null; rm -rf "$RL" "$T/driver.mode"
out=$(tick)
check "DS-225: a running driver that is killed is logged with no exit code" 'grep -q "^merge driver: stopped (pid [0-9]*, started .*, no exit code logged)" "$LOG"'
waitlines "$T/driver.calls" "$(started)"

# ---- DS-972 AC4: a driver that is stopped is started again, once, on the next tick -------------
echo hang > "$T/driver.mode"; n=$(started); calls=$(count "$T/driver.calls")
out=$(tick)
i=0; while [ ! -s "$RL/pid" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
p=$(cat "$RL/pid" 2>/dev/null); kill "$p" 2>/dev/null
i=0; while kill -0 "$p" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
out=$(tick); waitlines "$T/driver.calls" $((calls + 2))
check "DS-972 AC4: the next tick logs the stopped driver and starts the one driver again" '[ -n "$p" ] && [ "$(started)" = $((n + 2)) ] && grep -q "^merge driver: stopped (pid $p, " "$LOG" && [ "$(count "$T/driver.calls")" = $((calls + 2)) ] && [ "$(tail -1 "$T/driver.calls")" = "--all-batches --log" ]'
out=$(tick)
check "DS-972 AC4: and only once: a tick with it running starts no other" '[ "$(started)" = $((n + 2)) ]'
kill "$(cat "$RL/pid")" 2>/dev/null; rm -rf "$RL" "$T/driver.mode"
out=$(tick); waitlines "$T/driver.calls" "$(started)"
# The notification counts below start from none.
rm -f "$T/notify.calls"

# ---- the merge driver is not started without its grants ---------------------------------------
config yes ask; n=$(started)
out=$(tick)
check "no merge driver without autopilot-merge" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"ask\"" "$LOG"'
queue true '{"merge":true}' "$RUNNING"
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-203 AC7: a batch that approved merging at Stage 3 gets its merge driver, though autopilot-merge is ask" '[ "$(started)" = $((n + 1)) ]'
n=$(started); queue true '{"merge":false}' "$RUNNING"
out=$(tick)
check "DS-203 AC8: a batch that declined merging gets no merge driver, and the log says why" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"ask\", and merging was declined for this batch at Stage 3" "$LOG"'
config yes no; queue true '{"merge":true}' "$RUNNING"
out=$(tick)
check "DS-203: a batch approval never outranks a §3 no" '[ "$(started)" = "$n" ] && grep -q "merge driver: not started, since config §3 autopilot-merge is \"no\"" "$LOG"'
queue true '{}' "$RUNNING"
config yes yes

# ---- AC5: a pass still running, the supervisor's own or one run by hand ------------------------
# The tick record (DS-1462 AC5): what kept the last finished tick of a batch from running a pass, `null`
# where nothing did, and `none` with no record; ticked_age is how many seconds old it is.
ticked(){ node -e 'try { console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).held)); } catch { console.log("none"); }' "${1:-$T/state}/supervisor.ticked"; }
ticked_age(){ node -e 'console.log(Math.round((Date.now() - Date.parse(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).at)) / 1000))' "${1:-$T/state}/supervisor.ticked"; }
check "DS-1462 AC5: a tick that ran its pass records that it ticked, with nothing holding it" '[ "$(ticked)" = null ] && [ "$(ticked_age)" -lt 60 ]'
# ticked_next: seconds from the tick to the next tick it recorded as due (the installed interval).
ticked_next(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Math.round((Date.parse(t.next) - Date.parse(t.at)) / 1000))' "${1:-$T/state}/supervisor.ticked"; }
check "DS-1462 AC5: the tick record carries when its next tick is due, one interval on, so a long interval never reads as silent" '[ "$(ticked_next)" -ge 60 ]'
for lock in supervisor.lock orchestrator.lock; do
  sleep 30 & HOLDER=$!
  printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/$lock"
  before=$(count "$T/pass.calls")
  out=$(tick)
  check "AC5: no second pass while $lock is held" '[ "$(count "$T/pass.calls")" = "$before" ]'
  check "AC5: the log records the skip ($lock)" 'grep -q "skipped: a pass is still running (pid $HOLDER)" "$LOG"'
  check "DS-1462 AC5: the tick record names the run holding the lock ($lock)" '[ "$(ticked)" = "{\"by\":\"lock\",\"pid\":$HOLDER}" ]'
  kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
  out=$(tick)
  check "a dead holder's $lock does not stop the next pass" '[ "$(count "$T/pass.calls")" = $((before + 1)) ]'
  rm -f "$T/state/$lock"
done
check "a finished run releases its lock" '[ ! -f "$T/state/supervisor.lock" ]'

# ---- DS-695: a worker's exit file wakes a tick, which consumes it -----------------------------------
# old <file>: an exit file written before any round now starts. No gap between rounds here but where set.
old(){ printf '{}\n' > "$EX/$1"; touch -t 202001010000 "$EX/$1"; }
export DESK_WAKE_GAP_MS=0
WAKE="$T/state/supervisor.wake"; COUNTED="$T/state/supervisor.counted"
rm -f "$WAKE" "$COUNTED"
before=$(count "$T/pass.calls")
old A.1.json; printf '{}\n' > "$EX/.A.9.tmp"
out=$(tick)
check "DS-695 AC1: a tick runs a pass and deletes the exit file it saw, not one still being written" '[ "$(count "$T/pass.calls")" = $((before + 1)) ] && [ ! -e "$EX/A.1.json" ] && [ -e "$EX/.A.9.tmp" ]'
check "DS-695: the first pass in an interval counts a quiet pass" '[ "$(tail -1 "$T/pass.args" | grep -c -- "--woken")" = 0 ]'
rm -f "$EX/.A.9.tmp"
out=$(tick)
check "DS-695 AC2: the wake that deletion causes runs no pass" '[ "$(count "$T/pass.calls")" = $((before + 1)) ]'
# The tick intake push starts (DS-207) runs though it lands in that quiet window, and takes the push's lines.
printf 'intake: admitted ACME-9\n' > "$T/state/intake.pushed"
out=$(tick)
check "DS-695: a tick intake push starts runs inside the quiet window after a deletion" '[ "$(count "$T/pass.calls")" = $((before + 2)) ] && [ ! -e "$T/state/intake.pushed" ]'
before=$((before + 1))
# Ten exits over a second, from inside a pass that takes no time: the gap folds them into one round.
rm -f "$WAKE" "$COUNTED"; old A.10.json; touch "$T/exit.burst"
out=$(DESK_WAKE_GAP_MS=3000 tick)
check "DS-695 AC2: ten exits in a burst run at most two passes, and every file goes" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -z "$(ls -A "$EX")" ]'
check "DS-695: a pass an exit adds within the interval counts no quiet pass" '[ "$(tail -1 "$T/pass.args" | grep -c -- " --woken")" = 1 ]'
# Two more exits of the burst, each starting its own tick (as a systemd path unit does): the first waits
# out the gap from the burst's last round and passes both; the second then finds nothing left.
printf '{}\n' > "$EX/G.2.json"; (DESK_WAKE_GAP_MS=3000 tick >/dev/null) & T2=$!
sleep 0.5; printf '{}\n' > "$EX/G.3.json"; (DESK_WAKE_GAP_MS=3000 tick >/dev/null) & T3=$!
wait "$T2" "$T3"
check "DS-695 AC2: separate ticks within one burst run one more pass between them, no more" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ -z "$(ls -A "$EX")" ]'
rm -f "$WAKE"
# A tick holding the repo's tick lock: one woken meanwhile waits for it, then runs only for what it left.
HOLDER=$(sh -c 'sleep 4 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.11.json; ( sleep 2; rm -f "$EX/A.11.json" ) &
out=$(tick); wait
check "DS-695 AC2: a tick woken while another runs its rounds waits, and passes nothing that one consumed" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ ! -e "$T/state/supervisor.tick.lock" ]'
# One tick waits at a time. A worker exiting while one does starts a tick that ends at once,
# and the waiting tick passes that exit.
HOLDER=$(sh -c 'sleep 60 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.21.json; tick >/dev/null & WAITER=$!
i=0; while [ ! -e "$T/state/supervisor.tick.wait" ] && [ $i -lt 40 ]; do sleep 0.1; i=$((i + 1)); done
old A.22.json; out=$(tick)
check "DS-1618 AC3: a tick woken while another waits ends at once, leaving the exit to it" 'kill -0 "$HOLDER" 2>/dev/null && kill -0 "$WAITER" 2>/dev/null && [ -e "$EX/A.22.json" ] && [ "$(count "$T/pass.calls")" = $((before + 4)) ]'
kill "$HOLDER"; wait "$WAITER"
check "DS-1618 AC3: the waiting tick then handles both exits in one round" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ -z "$(ls -A "$EX")" ] && [ ! -e "$T/state/supervisor.tick.wait" ] && [ ! -e "$T/state/supervisor.tick.lock" ]'
before=$((before + 1)); rm -f "$WAKE"
# The same, with a push landing while it waits: the push's lines still get their pass.
HOLDER=$(sh -c 'sleep 4 >/dev/null 2>&1 & echo $!')
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.tick.lock"
old A.13.json; ( sleep 2; rm -f "$EX/A.13.json"; printf 'intake: admitted ACME-10\n' > "$T/state/intake.pushed" ) &
out=$(tick); wait
check "DS-695: a woken tick that waited still passes a push that landed meanwhile" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ ! -e "$T/state/intake.pushed" ]'
before=$((before + 1))
# An interval after the last counted pass, a pass counts whatever woke it: an exit file never stops it.
old A.12.json; printf '2020-01-01T00:00:00.000Z\n' > "$COUNTED"
out=$(tick)
check "DS-695: once an interval has passed, the pass counts a quiet pass though an exit woke it" '[ "$(count "$T/pass.calls")" = $((before + 5)) ] && [ "$(tail -1 "$T/pass.args" | grep -c -- "--woken")" = 0 ]'
before=$((before + 4))
old A.3.json; touch "$T/exit.during"
out=$(tick)
check "DS-695 AC2: an exit landing while the pass runs gets one more round, no more, and both files go" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -z "$(ls -A "$EX")" ]'
sleep 30 & HOLDER=$!
printf '{"pid":%s,"since":"x"}\n' "$HOLDER" > "$T/state/supervisor.lock"
old A.4.json
out=$(tick)
check "DS-695: a tick whose pass is skipped for a lock leaves the exit for the run holding it" '[ "$(count "$T/pass.calls")" = $((before + 3)) ] && [ -e "$EX/A.4.json" ]'
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -f "$T/state/supervisor.lock"
out=$(tick)
check "DS-695: the next tick passes and consumes it" '[ "$(count "$T/pass.calls")" = $((before + 4)) ] && [ ! -e "$EX/A.4.json" ]'
old A.5.json; chmod 555 "$EX"
out=$(tick); out=$(tick)
chmod 755 "$EX"
check "DS-695 AC3: an exits folder that cannot be written to still gets a pass every tick, one round each" '[ "$(count "$T/pass.calls")" = $((before + 6)) ] && [ -e "$EX/A.5.json" ]'
rm -f "$EX/A.5.json" "$WAKE" "$COUNTED"
unset DESK_WAKE_GAP_MS

# ---- AC6 and AC7: one notification per new push, and nothing else pushed ---------------------
check "no notification while nothing needs the person" '[ "$(count "$T/notify.calls")" = 0 ]'
verdict '{"status":"show_person","code":11,"message":"NOTIFY: 2 item(s) need you","waiting":["B: FAILED — requeue it"],"parked":[{"key":"A","question":"which copy?"}],"notify":true,"push":[]}'
out=$(tick)
check "DS-140 AC10: parks and failures between check-ins push nothing" '[ "$(count "$T/notify.calls")" = 0 ]'
DIG='{"key":"digest:2026-10-22T17:00","text":"Check-in 17:00: 1 question(s), 0 decision(s) across 1 repo(s). /p.md"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[{\"key\":\"A\",\"question\":\"which copy?\"}],\"notify\":true,\"push\":[$DIG]}"
out=$(tick)
check "AC6: the check-in digest is one notification" '[ "$(count "$T/notify.calls")" = 1 ]'
check "AC6: it names the repo and carries the push text" 'grep -q "|desk: acme__widgets|Check-in 17:00: 1 question(s), 0 decision(s) across 1 repo(s). /p.md|$" "$T/notify.calls"'
out=$(tick)
check "AC7: the same push sends no second notification" '[ "$(count "$T/notify.calls")" = 1 ] && grep -q "notification: not sent, the last one already named digest:2026-10-22T17:00" "$LOG"'
URG='{"key":"urgent:acme__widgets:C","text":"C: PRODUCTION BROKEN: checkout 500s"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$DIG,$URG]}"
touch "$T/notify.fails"; out=$(tick); rm -f "$T/notify.fails"
check "a notification that fails is logged" 'grep -q "notification: failed .* the next pass tries again" "$LOG"'
out=$(tick)
check "a failed notification is sent again, carrying only what is new" '[ "$(count "$T/notify.calls")" = 2 ] && tail -1 "$T/notify.calls" | grep -q "|C: PRODUCTION BROKEN: checkout 500s|$"'
verdict "$NOTHING"; out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$URG]}"
out=$(tick)
check "a push that went away and came back notifies again" '[ "$(count "$T/notify.calls")" = 3 ]'
# A held PR's green push, kept while it is red at that head, is not sent again once it is green there.
HG='{"key":"hold:acme__widgets:H:abc","text":"H: PR #4 is green at abc"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG]}"; out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[],\"push_keep\":[\"hold:acme__widgets:H:abc\"]}"; out=$(tick)
check "DS-1157 AC4: a kept push sends nothing, and its key stays among those sent" '[ "$(count "$T/notify.calls")" = 4 ] && grep -q "hold:acme__widgets:H:abc" "$T/state/supervisor.json"'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG]}"; out=$(tick)
check "DS-1157 AC4: green again at that head, it is not pushed a second time" '[ "$(count "$T/notify.calls")" = 4 ]'
HG2='{"key":"hold:acme__widgets:J:def","text":"J: PR #5 is green at def"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[],\"push_keep\":[\"hold:acme__widgets:J:def\"]}"; out=$(tick)
check "DS-1157 AC4: a kept push never sent is not sent, nor recorded as sent" '[ "$(count "$T/notify.calls")" = 4 ] && ! grep -q "hold:acme__widgets:J:def" "$T/state/supervisor.json"'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$HG2]}"; out=$(tick)
check "DS-1157 AC4: so green at that head is its one push" '[ "$(count "$T/notify.calls")" = 5 ] && tail -1 "$T/notify.calls" | grep -q "J: PR #5 is green at def"'
verdict "$NOTHING"; out=$(tick)

# ---- DS-209: an expedited ticket intake or a push hands to the digest is pushed at once ----------
# handed_reg <at>: intake's register with X-1 handed on expedited, with its summary, and N-1 handed on plain.
handed_reg(){ printf '{"last_run":null,"tickets":{"X-1":{"at":"%s","outcome":"handed","text":"lane C: needs a plan","expedited":true,"summary":"Checkout 500s on retry"},"N-1":{"at":"%s","outcome":"handed","text":"size XL: it needs splitting"}}}\n' "$1" "$1" > "$T/state/intake.json"; }
handed_reg 2026-12-04T09:00:00.000Z; out=$(tick)
check "DS-209 AC1: an expedited ticket handed on is one notification naming it, its summary and why" '[ "$(count "$T/notify.calls")" = 6 ] && tail -1 "$T/notify.calls" | grep -q "|desk: acme__widgets|X-1 \"Checkout 500s on retry\" is expedited but cannot run unattended, so it was handed to the digest: lane C: needs a plan|$" && grep -q "^intake: notification: sent for X-1$" "$LOG"'
check "DS-209 AC3: a ticket handed on that is not expedited sends nothing" '! grep -q "N-1" "$T/notify.calls"'
check "DS-209 AC1: the item is still in the register the digest lists" 'node --input-type=module -e "import { handedByIntake } from \"$B/intake.mjs\"; process.exit(handedByIntake(\"$T/state\").some((h) => h.ticket === \"X-1\" && h.expedited) ? 0 : 1)"'
out=$(tick)
handed_reg 2026-12-04T10:00:00.000Z; out=$(tick)
check "DS-209 AC2: the same ticket handed on again by a later run sends no second notification" '[ "$(count "$T/notify.calls")" = 6 ]'
rm -f "$T/state/intake.json"; verdict "$NOTHING"; out=$(tick)

# ---- DS-736: Desk.app shows them while it runs, and Settings · Notifications -------------------
# The heartbeat names this shell ($$), which is alive; Desk's preferences sit where Electron keeps them.
NDIR="$HOME/.desk-autopilot/ui"; OUTBOX="$NDIR/notify-outbox.jsonl"; PREFS="$HOME/Library/Application Support/Desk/preferences.json"
mkdir -p "$NDIR" "$(dirname "$PREFS")"
# Desk has read the whole outbox (read: its size), unless $2 says how far.
size(){ if [ -f "$OUTBOX" ]; then wc -c < "$OUTBOX" | tr -d ' '; else echo 0; fi; }
beat(){ printf '{"pid":%s,"at":"%s","read":%s%s}\n' "$$" "${1:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}" "${2:-$(size)}" "${3:-}" > "$NDIR/notifier.json"; }
urgent(){ verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"urgent:acme__widgets:$1\",\"text\":\"$1: PRODUCTION BROKEN: checkout 500s\"}]}"; }
notified=$(count "$T/notify.calls")
beat; urgent SV-4021; out=$(tick)
check "DS-736 AC1: with Desk running, a production break goes to Desk's outbox and no osascript banner shows" '[ "$(count "$T/notify.calls")" = "$notified" ] && [ "$(count "$OUTBOX")" = 1 ] && jq -e ".key == \"urgent:acme__widgets:SV-4021\" and .route == \"/inbox/acme__widgets/SV-4021/parked\" and .title == \"desk: acme__widgets\" and (.body | contains(\"PRODUCTION BROKEN\"))" "$OUTBOX" >/dev/null && grep -q "^notification: sent to Desk for urgent:acme__widgets:SV-4021$" "$LOG"'
beat; out=$(tick)
check "DS-736 AC4: the next tick sends it by neither sender" '[ "$(count "$T/notify.calls")" = "$notified" ] && [ "$(count "$OUTBOX")" = 1 ]'
beat 2026-01-01T10:00:00Z; urgent SV-4022; out=$(tick)
check "DS-736 AC3: with Desk's heartbeat stale (quit at 10:00), the supervisor sends an osascript banner" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "SV-4022: PRODUCTION BROKEN" && [ "$(count "$OUTBOX")" = 1 ]'
out=$(tick)
check "DS-736 AC4: an item the supervisor sent is not sent again by either" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(count "$OUTBOX")" = 1 ]'
beat; printf '{"notifications":{"off":[],"quiet":null,"muted":[],"sender":"supervisor"}}\n' > "$PREFS"; urgent SV-4023; out=$(tick)
check "DS-736 AC5: set to Always the supervisor, it sends an osascript banner and Desk gets none" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && tail -1 "$T/notify.calls" | grep -q "SV-4023" && [ "$(count "$OUTBOX")" = 1 ]'
printf '{"notifications":{"off":["refused"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
verdict '{"status":"error","code":2,"message":"REFUSED: DS-736 turned off"}'; out=$(tick)
check "DS-736 AC6: with A pass is refused unchecked, a refused pass sends nothing and the log says so" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$OUTBOX")" = 1 ] && grep -q "^notification: not shown for the pass refused or failed: REFUSED: DS-736 turned off (turned off)$" "$LOG"'
printf '{"notifications":{"off":[],"quiet":null,"muted":["acme__widgets"],"sender":"desk"}}\n' > "$PREFS"
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"health:gh\",\"text\":\"gh check failed\"}]}"; out=$(tick)
check "DS-736 AC10: a muted repo's item sends nothing" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$OUTBOX")" = 1 ] && grep -q "^notification: not shown for health:gh (muted)$" "$LOG"'
urgent SV-4024; out=$(tick)
check "DS-736 AC9 (mutes): a production break in a muted repo is still sent" '[ "$(count "$OUTBOX")" = 2 ] && tail -1 "$OUTBOX" | grep -q SV-4024'
# Desk quits before it reads a line the supervisor already counts as told: the next tick shows it.
before=$(size); beat; urgent SV-4025; out=$(tick)
beat "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$before" ',"quit":true'; sent=$(count "$T/notify.calls"); out=$(tick)
check "DS-736 a line Desk quit before showing goes out by osascript on the next tick" '[ "$(count "$T/notify.calls")" = $((sent + 1)) ] && tail -1 "$T/notify.calls" | grep -q SV-4025 && grep -q "notification: sent for 1 Desk had not shown before it went$" "$LOG" && jq -e ".end == $(size)" "$NDIR/outbox-taken.json" >/dev/null'
out=$(tick)
check "DS-736 and only once" '[ "$(count "$T/notify.calls")" = $((sent + 1)) ]'
# Something new needs me: off by default, so a park alone sends nothing; turned on, each new one is told once.
printf '{"notifications":{"off":["needs"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
park='{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[{"key":"DS-9","question":"which copy?"}],"notify":true,"push":[]}'
beat; n0=$(count "$OUTBOX"); verdict "$park"; out=$(tick)
check "DS-736 with Something new needs me off, a new park sends nothing" '[ "$(count "$OUTBOX")" = "$n0" ]'
printf '{"notifications":{"off":[],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
beat; out=$(tick)
check "DS-736 with it on, the park is told once, opening its item" '[ "$(count "$OUTBOX")" = $((n0 + 1)) ] && tail -1 "$OUTBOX" | jq -e ".key == \"needs:DS-9: which copy?\" and .route == \"/inbox/acme__widgets/DS-9/parked\"" >/dev/null'
beat; out=$(tick)
check "DS-736 and not again while it stands" '[ "$(count "$OUTBOX")" = $((n0 + 1)) ]'
rm -rf "$NDIR" "$HOME/Library/Application Support/Desk"

# ---- AC8: only the approvals recorded with the batch are passed on -----------------------------
config ask yes; verdict "$NOTHING"; : > "$T/pass.calls"
out=$(AUTOPILOT_USER_APPROVED=1 tick)
check "AC8: no approval recorded, none passed on, even one in the environment" '[ "$(cat "$T/pass.calls")" = "- -" ] && grep "approvals passed on:" "$LOG" | tail -1 | grep -q "approvals passed on: none$"'
queue true '{"workers":true,"base_push":true}' "$RUNNING"; : > "$T/pass.calls"
out=$(tick)
check "the recorded approvals are passed on" '[ "$(cat "$T/pass.calls")" = "1 1" ] && grep "approvals passed on:" "$LOG" | tail -1 | grep -q "approvals passed on: workers, base push$"'
config yes yes; queue true '{}' "$RUNNING"

# ---- DS-872: a config row today's readers refuse stops the tick before the pass ---------------------
EVIDENCE_BAD='| Evidence workflow | `none` `pr-evidence.yml` |'
SECTION4="$EVIDENCE_BAD"; config yes yes; verdict "$NOTHING"
calls=$(count "$T/pass.calls"); n=$(started); notified=$(count "$T/notify.calls")
out=$(tick); rc=$?
check "DS-872 AC1: a refused row runs no pass and starts no driver that tick" '[ $rc -eq 0 ] && [ "$(count "$T/pass.calls")" = "$calls" ] && [ "$(started)" = "$n" ] && grep -q "config check: no pass run, no worker spawned" "$LOG"'
check "DS-872 AC2: one push names the row, the items and the form expected" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -qF "config check: no pass runs until this row is fixed: INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" && tail -1 "$T/notify.calls" | grep -qF "\`none\` must stand alone"'
check "DS-872 AC2: the log records the same line" 'grep -qF "config check: no pass runs until this row is fixed: INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" "$LOG" && grep -q "^notification: sent for this row$" "$LOG"'
# DS-1462 AC5: such a tick writes no heartbeat, so its record says the supervisor ticked, which row kept
# it from a pass, and that the row's push was shown: a stall check then names the row, never a supervisor
# that stopped (test_repo_stall.mjs reads the same record).
check "DS-1462 AC5: a refused row's tick records that it ticked, the row, and that its push was shown" '[ "$(ticked_age)" -lt 60 ] && ticked | grep -qF "{\"by\":\"config\",\"rows\":[\"INVALID  §4 Evidence workflow mixes \`none\` with other items (none | pr-evidence.yml)" && ticked | grep -q "\"told\":true}$"'
out=$(tick)
check "DS-872 AC3: a second tick with the row unchanged sends no second push and still runs no pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(count "$T/pass.calls")" = "$calls" ] && grep -q "^notification: not sent, the last one already named this row$" "$LOG"'
check "DS-1462 AC5: that tick keeps the row told, its push not sent again" 'ticked | grep -q "\"by\":\"config\".*\"told\":true}$"'
out=$(DESK_CONFIG_PREFLIGHT=off tick)
check "DS-872 AC6: with DESK_CONFIG_PREFLIGHT=off the pass runs as today, and the log says the check is off" '[ "$(count "$T/pass.calls")" = $((calls + 1)) ] && grep -q "config check: off (DESK_CONFIG_PREFLIGHT=off)" "$LOG" && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
SECTION4='| Evidence workflow | `pr-evidence.yml` |'; config yes yes
out=$(tick)
check "DS-872 AC4: once the row is fixed the pass runs as normal" '[ "$(count "$T/pass.calls")" = $((calls + 2)) ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
check "DS-1462 AC5: and the tick record holds nothing" '[ "$(ticked)" = null ]'
SECTION4='| Local services | `Typesense on port 8108` |'; config yes yes
out=$(tick)
check "DS-872 AC5: a row that only warns today (Local services written in words) never blocks: the pass runs, nothing is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 3)) ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
SECTION4="$EVIDENCE_BAD"; config yes yes
out=$(tick)
check "DS-872: the row refused again after a fix is pushed again" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
# Two rows refused: one fixed while the other still blocks, then broken again, is pushed again.
CHECKS_BAD='| Required checks | `none` `ci` |'
SECTION4="$EVIDENCE_BAD"$'\n'"$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: a second refused row is pushed, the first is not again" '[ "$(count "$T/notify.calls")" = $((notified + 3)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Required checks" && ! tail -1 "$T/notify.calls" | grep -qF "§4 Evidence workflow" && grep -q "^notification: sent for this row$" "$LOG"'
SECTION4="$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: the row still refused is not pushed again while the other is fixed" '[ "$(count "$T/notify.calls")" = $((notified + 3)) ] && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
SECTION4="$EVIDENCE_BAD"$'\n'"$CHECKS_BAD"; config yes yes
out=$(tick)
check "DS-872: a row fixed while another still blocked is pushed again when it comes back" '[ "$(count "$T/notify.calls")" = $((notified + 4)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Evidence workflow" && [ "$(count "$T/pass.calls")" = $((calls + 3)) ]'
# `none` beside a note on a value row is read as `none` today, and the collision budget's reader catches
# the refusal and falls back: neither blocks.
SECTION4='| In-progress state | `none` `(no tracker)` |'; config yes yes
out=$(tick)
check "DS-872: a value row holding \`none\` beside a note never blocks: the pass runs, nothing is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 4)) ] && [ "$(count "$T/notify.calls")" = $((notified + 4)) ]'
SECTION4='| Package manager | `none` `pnpm` |'; config yes yes
out=$(tick)
check "DS-872: a value row a worker reads as a list (Package manager) holding \`none\` beside an item blocks and is pushed" '[ "$(count "$T/pass.calls")" = $((calls + 4)) ] && [ "$(count "$T/notify.calls")" = $((notified + 5)) ] && tail -1 "$T/notify.calls" | grep -qF "§4 Package manager"'
SECTION4=$'| Done state | `Done` |\n\n## 3b. Tuning\n| Field | Value |\n|---|---|\n| Per-file collision budget | `none` `2` |'; config yes yes
out=$(tick)
check "DS-872: a collision budget mixing \`none\`, which the pass reads past, never blocks" '[ "$(count "$T/pass.calls")" = $((calls + 5)) ] && [ "$(count "$T/notify.calls")" = $((notified + 5)) ]'
SECTION4=""; config yes yes
out=$(tick)

# ---- AC9: an idle batch runs nothing until it changes -------------------------------------------
DONE='{"A":{"key":"A","state":"done","result":{"pr":7}},"B":{"key":"B","state":"failed"}}'
queue true '{}' "$DONE"; : > "$T/pass.calls"; n=$(started)
notified=$(count "$T/notify.calls")
verdict "{\"status\":\"idle\",\"code\":11,\"message\":\"IDLE\",\"waiting\":[\"B: FAILED — requeue it\"],\"parked\":[],\"notify\":true,\"push\":[{\"key\":\"digest:2026-10-23T08:00\",\"text\":\"Check-in 08:00\"}]}"
touch "$T/notify.fails"; out=$(tick); rm -f "$T/notify.fails"
check "an idle batch whose notification failed is not recorded idle" '! grep -q "batch b1 is idle" "$LOG"'
out=$(tick)
check "the idle pass is logged and the batch recorded idle" '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "batch b1 is idle" "$LOG"'
check "DS-140: a finished batch pushes only its push entries" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Check-in 08:00|$"'
# The last pass's heartbeat, 20 minutes old, with the next tick it planned long past.
BEAT=$(node -e 'import(process.argv[1]).then((m) => console.log(m.beatFile(process.argv[2], process.argv[3])))' "$B/borrow.mjs" "$T/state" "$DESK_QUEUE")
mkdir -p "$T/state/orchestrators"
node -e 'const t = Date.now() - 20 * 60000; require("fs").writeFileSync(process.argv[1], JSON.stringify({ queue: process.argv[2], batch: "b1", pid: 1, at: new Date(t).toISOString(), next: new Date(t + 180000).toISOString() }))' "$BEAT" "$DESK_QUEUE"
t0=$(node -e 'console.log(Date.now())')
out=$(tick); out=$(tick)
check "AC9: no pass once the batch is idle" '[ "$(count "$T/pass.calls")" = 2 ]'
check "AC9: no merge driver once the batch is idle" '[ "$(started)" = "$n" ]'
# DS-396 AC2: the idle tick runs no pass, so it refreshes the heartbeat itself: `at` the tick's time,
# `next` the agent's next tick, and desk-q's liveBeat reads the batch as live again.
every=$(grep -A1 '<key>StartInterval</key>' "$PL" | grep -oE '[0-9]+')
check "DS-396 AC2: an idle tick's heartbeat is at the tick's time, its next one interval on, live, and keeps the last pass's time" \
  '[ "$(node -e "import(process.argv[1]).then((m) => { const b = JSON.parse(require(\"fs\").readFileSync(process.argv[2], \"utf8\")); const at = Date.parse(b.at), t0 = Number(process.argv[3]); const lb = m.lastBeat(process.argv[6], process.argv[5]); console.log([at >= t0 && at <= Date.now(), Date.parse(b.next) - at === Number(process.argv[4]) * 1000, b.queue === process.argv[5] && b.batch === \"b1\", m.liveBeat(lb), t0 - lb.pass >= 20 * 60000 && t0 - lb.pass < 21 * 60000].join(\" \")); })" "$B/borrow.mjs" "$BEAT" "$t0" "$every" "$DESK_QUEUE" "$T/state")" = "true true true true true" ]'
notified=$(count "$T/notify.calls")
echo '{"status":"sent","push":{"key":"digest:2026-10-23T17:00","text":"Check-in 17:00: 1 question(s)"}}' > "$T/checkin.json"
out=$(tick); out=$(tick)
check "DS-140: an idle batch still pushes the check-in, once, and runs no pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Check-in 17:00: 1 question(s)|$" && [ "$(count "$T/pass.calls")" = 2 ]'
# A check-in Settings · Notifications holds back still counts as told for the repo.
PREFS="$HOME/Library/Application Support/Desk/preferences.json"; mkdir -p "$(dirname "$PREFS")"
printf '{"notifications":{"off":["digest"],"quiet":null,"muted":[],"sender":"desk"}}\n' > "$PREFS"
notified=$(count "$T/notify.calls")
echo '{"status":"sent","push":{"key":"digest:2026-10-23T20:00","text":"Check-in 20:00"}}' > "$T/checkin.json"
out=$(tick)
check "DS-1356 AC3: a check-in held back by Settings · Notifications is recorded in once-pushed.json" '[ "$(count "$T/notify.calls")" = "$notified" ] && grep -q "idle check-in: notification not shown for digest:2026-10-23T20:00 (turned off)$" "$LOG" && grep -rqF "digest:2026-10-23T20:00" --include=once-pushed.json "$T"'
rm -rf "$HOME/Library/Application Support/Desk"
rm -f "$T/checkin.json"
touch "$T/checkin.hangs"; s0=$SECONDS
out=$(DESK_CHECKIN_TIMEOUT_MS=1000 tick); rc=$?
rm -f "$T/checkin.hangs"
check "DS-225 AC5: a check-in that hangs is killed at its timeout and the tick carries on" '[ $rc -eq 0 ] && [ $((SECONDS - s0)) -lt 30 ] && grep -q "idle check-in: timed out after 1s and was killed; the next tick tries again" "$LOG" && ! pgrep -f "$T/bin/digest.mjs" >/dev/null'
# A driver an earlier pass started that stops while the batch is idle is still reported, and notified.
DL="$T/state/merge-driver.log"; touch "$DL"
node -e 'const fs = require("fs"); const [f, from] = process.argv.slice(1); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.driver = { pid: 999999, started: "2026-10-23T09:00:00.000Z", from: Number(from), failures: 1, notified: false }; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$(wc -c < "$DL" | tr -d ' ')"
printf '00:00:02Z FAIL: gh is signed out while idle\n00:00:02Z merge driver exited 1\n' >> "$DL"
notified=$(count "$T/notify.calls"); n=$(started)
out=$(tick)
check "DS-225 AC1/AC3: an idle tick logs why the driver stopped and notifies, running no pass" 'grep -q "^merge driver: stopped (pid 999999, started .*, exit 1): FAIL: gh is signed out while idle$" "$LOG" && [ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "failed 2 starts in a row: FAIL: gh is signed out while idle|$" && [ "$(count "$T/pass.calls")" = 2 ] && [ "$(started)" = "$n" ]'
out=$(tick)
check "DS-225: the next idle tick logs nothing new about the driver" '[ "$(grep -c "999999" "$LOG")" = 1 ] && [ "$(count "$T/notify.calls")" = $((notified + 1)) ]'
# The auto-release's push from an idle tick's maintenance step goes out once.
echo "console.log(JSON.stringify({ hold: false, lines: ['release: red'], push: [{ key: 'release-failed-abc', text: 'main tests check failed on abc' }] }));" > "$T/bin/maintenance.mjs"
notified=$(count "$T/notify.calls")
out=$(tick); out=$(tick)
check "DS-276 AC3: an idle tick pushes the maintenance step's push, once" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|main tests check failed on abc|$" && grep -q "idle maintenance: notification sent for release-failed-abc" "$LOG"'
echo "console.log(JSON.stringify({ hold: false, lines: [] }));" > "$T/bin/maintenance.mjs"
out=$(sup status)
check "status says the batch is idle" 'grep -q "batch b1: idle" <<< "$out"'
mkdir -p "$T/state/closed-out"
printf '{"ticket":"B","how":"merged","pr":9,"at":"2026-10-23T09:00:00.000Z","queue":"%s"}\n' "$T/elsewhere.json" > "$T/state/closed-out/B.json"
out=$(tick)
check "DS-180 a close-out note for another queue leaves the batch idle" '[ "$(count "$T/pass.calls")" = 2 ]'
printf '{"ticket":"B","how":"merged","pr":9,"at":"2026-10-23T09:00:00.000Z","queue":"%s"}\n' "$DESK_QUEUE" > "$T/state/closed-out/B.json"
out=$(tick)
check "DS-180 an interactive close-out's note ends the idle, so a pass reads it" '[ "$(count "$T/pass.calls")" = 3 ]'
rm -f "$T/state/closed-out/B.json"
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"B":{"key":"B","state":"triaged"}}'
verdict "$NOTHING"
out=$(tick)
check "a ticket requeued into the batch runs passes again" '[ "$(count "$T/pass.calls")" = 4 ]'
queue true '{}' "$DONE" b2
out=$(tick)
check "a new batch runs passes again" '[ "$(count "$T/pass.calls")" = 5 ]'

# ---- DS-1130: with no worker running, an idle tick pushes the item that frees the most, once --------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
echo '{"push":{"key":"unblock:widgets:B:failed","text":"Nothing is running. Answer B first"},"lines":[]}' > "$T/unblock.json"
notified=$(count "$T/notify.calls")
out=$(tick); out=$(tick)
check "DS-1130 AC1: an idle tick with no worker running pushes the step's item" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "|Nothing is running. Answer B first|$" && grep -q "idle unblock: notification: sent for unblock:widgets:B:failed$" "$LOG"'
out=$(tick)
queue true '{}' "$DONE" b5
out=$(tick); out=$(tick)
check "DS-1130 AC2: the item pushed is not pushed again, by the next idle tick or after a pass" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && [ "$(grep -c "idle unblock:" "$LOG")" = 1 ] && grep -q "unblock:widgets:B:failed" "$T/state/unblock-pushed.json"'
queue true '{}' "$RUNNING" b6
echo '{"push":{"key":"unblock:widgets:C:parked","text":"Nothing is running. Answer C first"},"lines":[]}' > "$T/unblock.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: with a worker running, an idle tick pushes nothing" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
# A tick pinned to an idle batch still sees a worker running in another of the repo's batches.
queue true '{}' "$DONE" b7
SIB="$T/desk/repos/acme__widgets/batches/SIB-1"
mkdir -p "$SIB" && printf '{"version":1,"batch":"SIB-1","supervised":true,"approved":{},"tickets":%s}\n' "$RUNNING" > "$SIB/queue.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: a tick pinned to an idle batch pushes nothing while another batch runs a worker" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
# A base conflict fix is a worker too, recorded on its batch rather than as a running ticket.
printf '{"version":1,"batch":"SIB-1","supervised":true,"approved":{},"base_fix":{"running":"sid-bf"},"tickets":%s}\n' "$DONE" > "$SIB/queue.json"
out=$(tick); out=$(tick)
check "DS-1130 AC3: nor while another batch's base conflict fix runs, with no ticket running" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && ! grep -q "unblock:widgets:C:parked" "$LOG"'
rm -rf "$SIB"
out=$(tick); out=$(tick)
check "DS-1130 AC1: once that worker is gone, the same idle batch pushes" '[ "$(count "$T/notify.calls")" = $((notified + 2)) ] && grep -q "idle unblock: notification: sent for unblock:widgets:C:parked$" "$LOG"'
rm -f "$T/unblock.json"
queue true '{}' "$DONE" b2

# ---- DS-269: an idle batch rechecks on a timer, and any answer to a park wakes it -------------------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-269 an idle batch with a failed ticket runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
# backdate <seconds>: moves the recorded idle that far into the past, as if the batch had sat idle that
# long, so an interval passes without the test waiting it out. Each case below backdates 10 minutes
# and sets a 5-minute interval: a tick on a loaded machine never takes the difference.
backdate(){ node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); s.idle_at = new Date(Date.parse(s.idle_at) - Number(process.argv[2]) * 1000).toISOString(); fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$1"; }
# The first idle is 10 minutes old by the recheck, so a 5-minute interval runs a pass after it only if
# that pass did not record the idle again.
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-269 AC1 once the interval has passed, the next tick runs a pass anyway" '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "a park is answered, or 30 minutes pass with anything parked, failed or held behind a blocker in no batch" "$LOG"'
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-269 AC1 that pass starts the interval again" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}}}' b3
out=$(tick); out=$(DESK_IDLE_RECHECK_MS=1 tick)
check "DS-269 AC1 a batch with nothing parked or failed still runs none" '[ "$(count "$T/pass.calls")" = 3 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"P":{"key":"P","state":"parked","lane":"A","park":{"question":"which colour?","since":"2020-01-01T09:00:00.000Z"}}}' b4
mkdir -p "$T/state/briefings"
printf '# Briefing for P\n\n## Answer from the user (2020-01-01T09:30:00Z)\n\nan answer the last pass already had\n' > "$T/state/briefings/P.md"
out=$(tick); out=$(tick)
check "DS-269 AC5 an answer older than the idle wakes nothing" '[ "$(count "$T/pass.calls")" = 4 ]'
# The idle is 10 minutes old (inside the 30-minute recheck), so an answer stamped this second is after it.
backdate 600
printf '\n## Answer from the user (%s)\n\nblue\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$T/state/briefings/P.md"
out=$(tick)
check "DS-269 AC5 an answer to a park never handed on ends the idle: a pass runs" '[ "$(count "$T/pass.calls")" = 5 ]'
out=$(tick)
check "DS-269 AC5 once a pass has run, the same answer wakes it no more" '[ "$(count "$T/pass.calls")" = 5 ]'
queue true '{}' "$DONE" b5

# ---- DS-815: an idle batch held only behind blockers in no batch rechecks on the timer too ---------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
queue true '{}' '{"H":{"key":"H","state":"parked","held_by":"X-1","held_outside":"X-1","park":{"question":"held by orchestrator: blocked by X-1"}}}' b6
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-815 an idle batch held behind an outside blocker runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-815 AC1 once the interval has passed, a batch held only behind an outside blocker runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}},"H":{"key":"H","state":"parked","held_by":"A","held_outside":"X-9","park":{"question":"held by orchestrator: blocked by A"}}}' b7
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-815 AC2 a batch held only behind blockers inside it, an outside key a release left behind included, runs no extra pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'
queue true '{}' "$DONE" b8

# ---- DS-836: an idle batch recording a PR no ticket owns rechecks on the timer, so a pass drops it ---
# Every ticket done and nothing parked, failed or held, so only the recorded PR can make it recheck.
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
tl_queue(){ printf '{"version":1,"batch":"%s","supervised":true,"approved":{},%s"tickets":%s}\n' "$1" "$2" "$SETTLED" > "$DESK_QUEUE"; }
tl_queue b836 '"ticketless_prs":[{"pr":10,"title":"t","branch":"fix/x","since":null}],'
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-836 AC2 an idle batch recording a ticketless PR runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ] && grep -q "or a PR no ticket owns still recorded" "$LOG"'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-836 AC2 once the interval has passed, it runs a pass, which reads the PR merged or closed" '[ "$(count "$T/pass.calls")" = 2 ]'
tl_queue b836c ''
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-836 the same settled batch with no PR recorded runs no pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'

# ---- DS-1164: with the standing promotion item on, the idle standing batch rechecks on the timer ----
# Only a pass refreshes the item, and a merge or a check finishing on main changes nothing the
# fingerprint reads, so the same settled batch runs a pass once the interval has passed.
SECTION4=$'| Promotion ref | `origin/production` |\n| Promotion: standing item | `on` |'; config yes yes
tl_queue b1164 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1164 the idle standing batch with the item on runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ]'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1164 once the interval has passed, it runs a pass, which refreshes the standing promotion item" '[ "$(count "$T/pass.calls")" = 2 ]'
SECTION4=$'| Promotion ref | `origin/production` |\n| Promotion: standing item | `off` |'; config yes yes
tl_queue b1164b ''
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1164 with the item off, the same settled batch runs no pass on the interval" '[ "$(count "$T/pass.calls")" = 1 ]'
SECTION4=""; config yes yes

# ---- the free-slot rows end the standing batch's idle, and with Propose on it rechecks ------
# Every ticket done and nothing parked, so only the rows can make it pass. The candidates' interval is
# 30 minutes, so each case backdates the idle 1900 seconds. The pass pushes one item each time.
slot_rows(){ SECTION3B="| Propose candidates for a free slot | \`off\` | \`$1\` |
| Admit candidates for a free slot | \`off\` | \`$2\` |"; config yes yes; }
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[{"key":"slot:J-1","text":"J-1 is ready to admit"}]}'
slot_rows off off; tl_queue b1237 ''
: > "$T/pass.calls"; n1237=$(count "$T/notify.calls")
out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC3 with both rows off, an idle batch runs no pass once the candidates' interval has passed" \
  '[ "$(count "$T/pass.calls")" = 1 ] && ! grep -q "candidates for a free slot on" "$LOG"'
# Undo the backdate, so only the row change, not the interval, can end the idle at the next tick.
backdate -1900; slot_rows on off; out=$(tick)
check "DS-1237 AC4 turning Propose on ends the idle at the next tick, and the idle line names the timer" \
  '[ "$(count "$T/pass.calls")" = 2 ] && grep -q "or 30 minutes pass with candidates for a free slot on (config §3b)" "$LOG"'
out=$(tick)
check "DS-1237 AC2 with Propose on, no pass runs before the interval" '[ "$(count "$T/pass.calls")" = 2 ]'
backdate 1900; out=$(tick)
check "DS-1237 AC2 with Propose on and Admit off, a pass runs once the interval passes, pushing nothing already pushed" \
  '[ "$(count "$T/pass.calls")" = 3 ] && [ "$(count "$T/notify.calls")" = $((n1237 + 1)) ]'
slot_rows on on; out=$(tick)
check "DS-1237 AC4 turning Admit on ends the idle at the next tick" '[ "$(count "$T/pass.calls")" = 4 ]'
out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC1 with both on, the idle batch runs a pass once the interval has passed" '[ "$(count "$T/pass.calls")" = 5 ]'
slot_rows off off; out=$(tick); backdate 1900; out=$(tick)
check "DS-1237 AC4 turning both off ends the idle once more, and then the batch stays idle" '[ "$(count "$T/pass.calls")" = 6 ]'
node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); delete s.idle_slots; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json"
out=$(tick)
check "DS-1237 AC3 an idle recorded before the rows were kept, with both off, runs no pass" '[ "$(count "$T/pass.calls")" = 6 ]'
# DS-1406 AC4: with both rows off, the person's own tickets the last listing named wake a pass on the
# same interval, so it times their wait (candidates.mjs ownWaitLines); none named, none runs.
printf '{"at":"2026-01-01T00:00:00Z","own_only":true,"lines":[],"own":["J-1"]}\n' > "$T/state/candidates.json"
# Undo the earlier backdate, so only the interval passing can end the idle.
backdate -1900; out=$(tick)
check "DS-1406 AC4 with both rows off and the person's own ticket listed, no pass runs before the interval" '[ "$(count "$T/pass.calls")" = 6 ]'
backdate 1900; out=$(tick)
check "DS-1406 AC4 with both rows off and the person's own ticket listed, the idle batch runs a pass once the interval has passed" '[ "$(count "$T/pass.calls")" = 7 ]'
printf '{"at":"2026-01-01T00:00:00Z","own_only":true,"lines":[],"own":[]}\n' > "$T/state/candidates.json"
out=$(tick); backdate 1900; out=$(tick)
check "DS-1406 AC4 with none of theirs listed, it stays idle" '[ "$(count "$T/pass.calls")" = 7 ]'
rm -f "$T/state/candidates.json"
SECTION3B=""; config yes yes
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'

# ---- DS-1121: a batch idle on its tickets still starts the merge driver for a fenced PR no ticket owns
n=$(started); tl_queue b1121 '"ticketless_prs":[{"pr":11,"title":"t","branch":"fix/y","since":null}],'
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1121 AC1 an idle batch recording a fenced PR no ticket owns starts the merge driver for it" '[ "$(started)" = $((n + 1)) ] && grep -q "is idle: a merge driver only for #11, which no ticket owns" "$LOG"'
n=$(started); tl_queue b1121b '"ticketless_prs":[{"pr":12,"title":"t","branch":"fix/z","since":null,"fence":false}],'
out=$(tick)
waitlines "$T/driver.calls" "$(started)"
check "DS-1460 AC2 one with no desk fence starts the merge driver too: desk adopts it" '[ "$(started)" = $((n + 1)) ]'
config yes ask; n=$(started); tl_queue b1121c '"ticketless_prs":[{"pr":13,"title":"t","branch":"fix/w","since":null}],'
sed -i.bak 's/"approved":{}/"approved":{"merge":true}/' "$DESK_QUEUE"
out=$(tick)
check "DS-1121 nor one desk may merge only by the batch's Stage 3 approval" '[ "$(started)" = "$n" ]'
config yes yes

# ---- DS-1228: an empty standing queue still starts the merge driver, on a tick that runs no pass too --
# The fake driver exits at once, so each tick finds none holding the lock, as after a reboot.
SETTLED='{}'
n=$(started); : > "$T/pass.calls"; tl_queue b1228 '"ticketless_prs":[{"pr":14,"title":"t","branch":"fix/v","since":null}],'
out=$(tick); waitlines "$T/driver.calls" "$(started)"; out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1228 AC2 an empty standing queue recording a fenced PR no ticket owns starts the merge driver, on the idle tick too" \
  '[ "$(started)" = $((n + 2)) ] && [ "$(count "$T/pass.calls")" = 1 ]'
n=$(started); tl_queue b1228b ''
out=$(tick); out=$(tick)
check "DS-1228 an empty standing queue with nothing to merge and §4 Dependabot merge unset starts none" '[ "$(started)" = "$n" ]'
SECTION4='| Dependabot merge | `patch` |'; config yes yes
out=$(tick); waitlines "$T/driver.calls" "$(started)"
check "DS-1228 AC1 with §4 Dependabot merge admitting a bump, an empty standing queue starts the merge driver" '[ "$(started)" = $((n + 1)) ]'
n=$(started); config yes ask; out=$(tick)
check "DS-1228 nor does it under only a batch's Stage 3 approval" '[ "$(started)" = "$n" ]'
SECTION4=""; config yes yes
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b836b

# ---- DS-1216: an idle batch with a ticket still owed its tracker Done step rechecks on the timer -----
# Only a pass sees the last PR on its key merged and moves it, so the owed step makes the batch recheck.
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7},"tracker_done":"due"}}'
tl_queue b1216 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1216 an idle batch owing a tracker Done step runs no pass before the recheck interval" '[ "$(count "$T/pass.calls")" = 1 ] && grep -q "or a ticket still owed its move to Done" "$LOG"'
backdate 600
out=$(DESK_IDLE_RECHECK_MS=300000 tick)
check "DS-1216 once the interval has passed, it runs a pass, which makes the step" '[ "$(count "$T/pass.calls")" = 2 ]'
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b1216b

# ---- DS-1469: an idle batch owning a design ref wakes for the repo's daily design ref sweep ---------
# Only a pass sweeps, and its sweep deletes the ref on origin (design-refs.mjs). The repo's refs are read
# as last fetched; design-refs.jsonl's scan line says when the sweep last ran.
G="git -C $T/repo -c user.name=t -c user.email=t@example.com"
$G init -q
# design_ref <name> <ticket>: a design ref whose source.json lists that ticket.
design_ref(){
  local blob tree c
  blob=$(printf '{"url":"https://claude.ai/design/p/%s","tickets":["%s"]}\n' "$1" "$2" | $G hash-object -w --stdin)
  tree=$(printf '100644 blob %s\tsource.json\n' "$blob" | $G mktree)
  c=$($G commit-tree -m "design $1" "$tree"); $G update-ref "refs/desk/designs/$1" "$c"
}
scanned(){ printf '{"kind":"scan","at":"%s"}\n' "$1" > "$T/state/design-refs.jsonl"; }
design_ref d1469 A; scanned 2020-01-01T00:00:00.000Z
tl_queue b1469 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1469 AC1 an idle batch owning a design ref, with the sweep due, runs a pass for it" '[ "$(count "$T/pass.calls")" = 2 ]'
scanned "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
out=$(tick); out=$(tick)
check "DS-1469 AC2 once the sweep ran less than a day ago, the idle batch runs no pass for it" '[ "$(count "$T/pass.calls")" = 2 ]'
scanned 2020-01-01T00:00:00.000Z
SETTLED='{"Z":{"key":"Z","state":"done","result":{"pr":7}}}'
tl_queue b1469b ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1469 AC3 an idle batch owning no design ref runs no pass for a due sweep" '[ "$(count "$T/pass.calls")" = 1 ]'
rm -rf "$T/repo/.git" "$T/state/design-refs.jsonl"
SETTLED='{"A":{"key":"A","state":"done","result":{"pr":7}}}'
queue true '{}' "$DONE" b1469c

# ---- DS-783 AC2: an idle batch whose blind audit has exited runs a pass, which records it -----------
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
AQ=$(node -e 'import(process.argv[1]).then((m) => console.log(m.auditQueueFile("acme__widgets")))' "$B/levers-audit.mjs")
mkdir -p "$(dirname "$AQ")" "$T/state/workers"
printf '{"v":1,"trials":{},"items":{"A-1":{"ticket":"A-1","key":"audit.A-1","state":"running","session":"s-783","state_dir":"%s","started_at":"2026-10-23T09:00:00.000Z"}}}\n' "$T/state" > "$AQ"
tl_queue b783 ''
: > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-783 AC2 an idle batch whose audit is still running runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
printf '{"session":"s-783","at":"2026-10-23T09:30:00.000Z"}\n' > "$T/state/workers/audit.A-1.exit.json"
out=$(tick)
check "DS-783 AC2 once the audit's worker exits, the idle batch runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
rm -f "$AQ" "$T/state/workers/audit.A-1.exit.json"
queue true '{}' "$DONE" b783b

# ---- DS-852: an idle batch whose park waits on an Actions run rechecks on the shorter interval -----
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
queue true '{}' '{"R":{"key":"R","state":"parked","lane":"A","park":{"question":"wait for the run","clears_when":{"kind":"run-completed","run":44719886024}}}}' b9
: > "$T/pass.calls"
out=$(tick)
check "DS-852 the idle line names the shorter interval while a park waits on a run" 'grep -q "(2 minutes while a park waits on an Actions run, a PR.s checks or a lock slot)" "$LOG"'
backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC2 once the run interval has passed, an idle batch waiting on a run runs a pass, well inside the idle interval" '[ "$(count "$T/pass.calls")" = 2 ]'
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC2 that pass starts the run interval again" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' '{"P":{"key":"P","state":"parked","lane":"A","park":{"question":"which colour?","clears_when":{"kind":"none"}}}}' b10
# P's answer from the idle-recheck cases above is not this batch's: backdated past it, the idle would read it as new.
rm -f "$T/state/briefings/P.md"; : > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-852 AC6 an idle batch with no park on a run or checks keeps the idle interval" '[ "$(count "$T/pass.calls")" = 1 ]'
# DS-1149 AC2: a slot is held for a parked request only a few minutes, so a lock park rechecks as soon.
queue true '{}' '{"L":{"key":"L","state":"parked","lane":"A","park":{"question":"waiting for a test lock slot","clears_when":{"kind":"lock","pool":"test"}}}}' b1149
: > "$T/pass.calls"
out=$(tick); backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "DS-1149 AC2 an idle batch holding a park on the lock runs a pass on the shorter interval" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b11

# ---- #1681 AC2: an idle batch holding a hold with no blocker left rechecks on the shorter interval --
# Its held_by is not in the idle fingerprint, and only a pass releases it.
queue true '{}' '{"H":{"key":"H","state":"parked","lane":"A","held_by":null,"park":{"question":"held by orchestrator","kind":"hold"}}}' b1681
: > "$T/pass.calls"
out=$(tick)
check "#1681 AC2 the idle line names the shorter interval while a hold has no blocker left" 'grep -q "(2 minutes while a hold has no blocker left, which a pass releases)" "$LOG"'
backdate 600
out=$(DESK_RUN_RECHECK_MS=300000 tick)
check "#1681 AC2 once that interval has passed, the idle batch runs the pass that releases it" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b1681b

# ---- DS-1642: an idle batch's rest ends when a time it waits on comes, not at the next recheck ------
# soon <seconds>: the time that far ahead, as the queue writes one. A tick can run past a short one on a
# loaded machine, so each check that a batch rests uses an hour.
soon(){ node -e 'console.log(new Date(Date.now() + Number(process.argv[1]) * 1000).toISOString())' "$1"; }
# timed <time>: the tickets of a batch parked on that time.
timed(){ printf '{"U1":{"key":"U1","state":"parked","park":{"question":"a timer","clears_when":{"kind":"after","at":"%s"}}}}' "$1"; }
queue true '{}' "$(timed "$(soon 3600)")" b1642; : > "$T/pass.calls"
out=$(tick); out=$(tick)
check "DS-1642 AC3 an idle batch whose timer is still to come runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
queue true '{}' "$(timed "$(soon 5)")" b1642
sleep 6; out=$(tick)
check "DS-1642 AC1 the first tick after the timer runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
out=$(tick)
check "DS-1642 AC1 a timer that has passed wakes the batch once" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$(timed 2020-01-01T00:00:00.000Z)" b1642
out=$(tick); out=$(tick)
check "DS-1642 a timer moved to a time already past wakes the idle batch, once" '[ "$(count "$T/pass.calls")" = 3 ]'
# A pass checks each park once, so a timer that comes later in that pass is left for the next one.
at=$(soon 10); queue true '{}' "$(timed "$at")" b1642m; printf '%s' "$at" > "$T/pass.outlasts"; : > "$T/pass.calls"
out=$(tick); out=$(tick); out=$(tick)
check "DS-1642 a timer that comes while the pass runs wakes the batch at the next tick, once" '[ "$(count "$T/pass.calls")" = 2 ]'
# The failed ticket's retry time is in no queue field: only the pass's verdict gives it.
queue true '{}' '{"F":{"key":"F","state":"failed","lane":"A","failed":{"why":"x","at":"2020-01-01T09:00:00.000Z"}}}' b1642f
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[],"next_at":"'"$(soon 3600)"'"}'
: > "$T/pass.calls"; out=$(tick); out=$(tick)
check "DS-1642 AC3 an idle batch whose retry is still to come runs no pass" '[ "$(count "$T/pass.calls")" = 1 ]'
node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); if (s.idle_next) s.idle_next = "2020-01-01T00:00:00.000Z"; fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json"
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
check "DS-1642 AC2 once the retry time the verdict gave has come, the next tick runs a pass" '[ "$(count "$T/pass.calls")" = 2 ]'
queue true '{}' "$DONE" b1642z

# ---- a pass that gives no verdict -------------------------------------------------------------
printf 'not json\n' > "$T/verdict.json"
out=$(tick)
check "a pass with no verdict is logged as an error and notified" 'grep -q "(error)" "$LOG" && tail -1 "$T/notify.calls" | grep -q "the pass refused or failed"'

# ---- DS-276 AC3: a pass that refused or failed keeps the keys already sent ----------------------
REL='{"key":"release-failed-abc","text":"main tests check failed on abc"}'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick); notified=$(count "$T/notify.calls")
verdict '{"status":"error","code":2,"message":"REFUSED: something else"}'
out=$(tick)
check "DS-276 AC3: a refused pass is still notified" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && tail -1 "$T/notify.calls" | grep -q "the pass refused or failed: REFUSED: something else"'
check "DS-1462 AC5: a refused pass may write no heartbeat, so the tick record says why and that it was told" '[ "$(ticked)" = "{\"by\":\"pass\",\"why\":\"REFUSED: something else\",\"told\":true}" ]'
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick)
check "DS-276 AC3: the next pass does not push a key sent before the refused one again" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && grep -q "notification: not sent, the last one already named release-failed-abc" "$LOG"'
# DS-1126 AC4: main's failed release is sent once ever. A pass whose pushes drop it (main moved to a head
# still pending) and a later one that brings it back (that head failed too) do not send it again.
verdict '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$REL]}"
out=$(tick)
check "DS-1126 AC4: a not-installed push sent once is not sent again when it drops out and comes back" '[ "$(count "$T/notify.calls")" = $((notified + 1)) ] && grep -rqF "release-failed-abc" --include=once-pushed.json "$T"'

# DS-1517 AC4: the release watch's rollback push is sent once ever too: dropped and brought back, it is not sent again.
RB='{"key":"release-rollback-abc123def456","text":"desk release abc123def456 rolled back on fix-tries"}'
notified=$(count "$T/notify.calls")
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$RB]}"
out=$(tick)
verdict '{"status":"show_person","code":11,"message":"x","waiting":[],"parked":[],"notify":true,"push":[]}'
out=$(tick)
verdict "{\"status\":\"show_person\",\"code\":11,\"message\":\"x\",\"waiting\":[],\"parked\":[],\"notify\":true,\"push\":[$RB]}"
out=$(tick)
check "DS-1517 AC4: the rollback push is sent once, and not again when it drops out and comes back" '[ "$(grep -c "release abc123def456 rolled back" "$T/notify.calls")" = 1 ] && grep -rqF "release-rollback-abc123def456" --include=once-pushed.json "$T"'

# ---- DS-224: the agent's version, --reload, and what runs old code ------------------------------
mkdir -p "$DESK_HOME"; printf '{"commit":"new1"}\n' > "$DESK_HOME/installed.json"
n=$(grep -c "^bootstrap" "$T/launchctl.calls")
out=$(sup install --interval 300 --reload); out=$(sup install --interval 300 --reload)
check "DS-224 AC3: --reload reloads even an unchanged agent, and its plist names the installed version" '[ "$(grep -c "^bootstrap" "$T/launchctl.calls")" = $((n + 2)) ] && grep -A1 "<key>DESK_AGENT_VERSION</key>" "$PL" | grep -q "<string>new1</string>"'
code(){ node -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).code; console.log(`${c.installed} ${c.supervisor.version} ${c.supervisor.old_code} ${c.driver?.version} ${c.driver?.old_code}`)' "$T/state/supervisor.json"; }
sleep 30 & HOLDER=$!
mkdir -p "$T/state/merge-driver.lock.d"; echo "$HOLDER" > "$T/state/merge-driver.lock.d/pid"; echo old0 > "$T/state/merge-driver.lock.d/version"
out=$(DESK_AGENT_VERSION=old0 tick)
check "DS-224 AC5: an agent and a merge driver started at an older version are recorded as running old code" '[ "$(code)" = "new1 old0 true old0 true" ]'
echo new1 > "$T/state/merge-driver.lock.d/version"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-224 AC5: once both run the installed version, the record says neither runs old code" '[ "$(code)" = "new1 new1 false new1 false" ]'
mv "$DESK_QUEUE" "$T/queue.away"
out=$(DESK_AGENT_VERSION=old0 tick)
check "DS-224 AC5: a tick with no batch still records the agent as running old code" '[ "$(code)" = "new1 old0 true new1 false" ]'
printf 'not json\n' > "$DESK_QUEUE"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-224 AC5: so does a tick whose queue is unreadable" '[ "$(code)" = "new1 new1 false new1 false" ]'
mv "$T/queue.away" "$DESK_QUEUE"
kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null; rm -rf "$T/state/merge-driver.lock.d"

# ---- DS-666: a merge driver on old code moves to the installed code once it waits between loops ----
held(){ cat "$T/state/merge-driver.lock.d/pid" 2>/dev/null; }
# A driver an earlier tick left, detached, that runs from the older release old0 while installed.json
# names new1: it writes its lock's version itself. It waits for the driver's sleep (or, mid-loop,
# tail): the node writing its version has finished by then.
OLDREL="$DESK_HOME/releases/old0"; mkdir -p "$OLDREL/bin"; printf '{"commit":"old0","release":"old0"}\n' > "$OLDREL/release.json"
cp "$T/bin/merge-driver.sh" "$T/bin/installed.mjs" "$OLDREL/bin/"
link_bin "$T/bin" "$OLDREL/bin"
olddriver(){
  kid='sleep'; [ -f "$T/busy" ] && kid='tail'
  echo loop > "$T/driver.mode"; rm -rf "$T/state/merge-driver.lock.d"
  (cd "$T/repo" && "$OLDREL/bin/merge-driver.sh" --tickets "A B" --deps "B:A" --log </dev/null >/dev/null 2>&1 &)
  i=0; while { [ -z "$(held)" ] || ! pgrep -x -P "$(held)" "$kid" >/dev/null; } && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
}
# setdriver <pid> <from>: supervisor.json's record of the driver the supervisor itself started.
setdriver(){ node -e 'const f = process.argv[1]; const s = JSON.parse(require("fs").readFileSync(f, "utf8")); s.driver = { failures: 0, notified: false, pid: Number(process.argv[2]), started: "then", from: Number(process.argv[3]) }; require("fs").writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$1" "$2"; }
driverrec(){ node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).driver; console.log(`${d.pid} ${d.started === "then"} ${d.from}`)' "$T/state/supervisor.json"; }
stopdriver(){ p="$(held)"; [ -n "$p" ] && { kill "$p" 2>/dev/null; pkill -P "$p" 2>/dev/null; }; i=0; while [ -n "$(held)" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done; rm -rf "$T/state/merge-driver.lock.d"; }
# The repo's one driver, on the installed code, runs throughout: only the batch's own driver moves.
sleep 300 & REPOHOLD=$!; mkdir -p "$RL"; echo "$REPOHOLD" > "$RL/pid"; echo new1 > "$RL/version"
olddriver; old="$(held)"; n=$(count "$T/driver.calls")
check "DS-810: the supervisor's driver here, started from an older release, holds a lock naming that release (the real driver's write: test_merge_driver_loop.sh)" '[ "$(cat "$T/state/merge-driver.lock.d/version")" = old0 ]'
# A pass running holds supervisor.lock: the driver is not moved under it.
sleep 30 & PASSPID=$!; printf '{"pid":%s}\n' "$PASSPID" > "$T/state/supervisor.lock"
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC1: no driver is moved while a pass holds the lock" '[ "$(held)" = "$old" ] && [ "$(count "$T/driver.calls")" = "$n" ] && ! grep -q "restarted on the new code" "$LOG"'
kill "$PASSPID" 2>/dev/null; wait "$PASSPID" 2>/dev/null; rm -f "$T/state/supervisor.lock"
setdriver "$old" 0; from=0; [ -f "$T/state/merge-driver.log" ] && from=$(wc -c < "$T/state/merge-driver.log" | tr -d ' ')
out=$(DESK_AGENT_VERSION=new1 tick); new="$(held)"
check "DS-666 AC1: the supervisor's own driver is followed to its new pid, its stop read from the new one's output" '[ "$(driverrec)" = "$new false $from" ]'
check "DS-666 AC1: the tick stops a driver on old code that waits between loops" '[ -n "$old" ] && ! kill -0 "$old" 2>/dev/null'
check "DS-666 AC1: and starts it again with the same tickets and deps" '[ -n "$new" ] && [ "$new" != "$old" ] && kill -0 "$new" && [ "$(count "$T/driver.calls")" = $((n + 1)) ] && [ "$(tail -1 "$T/driver.calls")" = "--tickets A B --deps B:A --log" ]'
check "DS-666 AC1: its lock records the installed commit, and supervisor.json says it is current" '[ "$(cat "$T/state/merge-driver.lock.d/version")" = new1 ] && [ "$(code)" = "new1 new1 false new1 false" ]'
check "DS-666 AC1: the log says it was restarted on the new code" 'grep -q "merge driver for acme__widgets: restarted on the new code (pid $old -> $new) for A B$" "$LOG"'
out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC1: a driver on the installed code is left alone" '[ "$(held)" = "$new" ] && [ "$(grep -c "restarted on the new code" "$LOG")" = 1 ]'
stopdriver
touch "$T/busy"; olddriver; busy="$(held)"; n=$(count "$T/driver.calls")
out=$(DESK_AGENT_VERSION=new1 tick); out=$(DESK_AGENT_VERSION=new1 tick)
check "DS-666 AC2: a driver on old code that is mid-loop is left running" 'kill -0 "$busy" && [ "$(held)" = "$busy" ] && [ "$(count "$T/driver.calls")" = "$n" ]'
check "DS-666 AC2: the log says, once, it was left because it is mid-loop" '[ "$(grep -c "merge driver for acme__widgets (pid $busy): left running on the old code, it is mid-loop and may be merging" "$LOG")" = 1 ]'
rm -f "$T/busy"; stopdriver; rm -f "$T/driver.mode"
kill "$REPOHOLD" 2>/dev/null; wait "$REPOHOLD" 2>/dev/null; rm -rf "$RL"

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
export const pushWaiting = () => false;
export const coveredAnswers = () => [];
export const coveredDrops = () => [];
if (process.argv[2] === 'run') {
  appendFileSync('$T/intake.calls', 'run\n');
  // intake.slow: this run takes 1.5s.
  if (existsSync('$T/intake.slow')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  if (existsSync('$T/intake.admits') && process.env.DESK_QUEUE) renameSync('$T/intake.admits', process.env.DESK_QUEUE);
  console.log(JSON.stringify({ lines: ['intake: nothing new'] }));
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
out=$(mtick); late "$XS"; rm -f "$T/exit.kept"; waiting
check "a tick waiting behind a long round passes the overdue batch once, and no other" '[ "$(cat "$T/pass.batches")" = "X-1 feat/x" ]'
check "and leaves the exit file to that round" '[ -e "$T/exit.kept" ]'
check "and the batch it passed reads as ticked, its lock and the waiting tick's released" '[ "$(ticked_age "$XS")" -lt 60 ] && [ ! -e "$SS/supervisor.tick.wait" ] && [ ! -e "$XS/supervisor.lock" ]'
late "$XS"; sleep 30 & SIDE=$!; printf '{"pid":%s,"since":"x"}\n' "$SIDE" > "$SS/supervisor.tick.wait"; waiting
check "one waiting tick at a time passes overdue batches" '[ ! -s "$T/pass.batches" ]'
kill "$SIDE" 2>/dev/null; wait "$SIDE" 2>/dev/null; rm -f "$SS/supervisor.tick.wait" "$SS/supervisor.tick.lock"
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
slept(){ rm -rf "$W" "$HOME/.desk-autopilot/promises" "$GS/asks.json"; mkdir -p "$(dirname "$BEAT")" "$(dirname "$REL")"; touch -t 202001010000 "$BEAT" "$REL"; }
bq "$DESK_HOME/repos/acme__widgets/queue.json" p1 true "$RUNNING"; verdict "$NOTHING"
slept; touch "$T/pass.leaves"; out=$(tick; opened)
check "DS-1569 AC1: the first tick after the computer slept raises no flow its own pass refreshes" '[ -f "$W" ] && ! grep -qxE "supervisor-tick|release-check|supervisor-pass|supervisor-code" <<< "$out"'
rm -f "$T/pass.leaves"; slept; out=$(tick; opened)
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
