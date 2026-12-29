# shellcheck shell=bash
# Fixture state is consumed by the suites sourcing this file.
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
# A §4 row today's readers refuse.
EVIDENCE_BAD='| Evidence workflow | `none` `pr-evidence.yml` |'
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
// tries: each pass of the batch it names records a fix try no worker has started, and wakes that batch as the real one does.
if (existsSync('$T/tries') && readFileSync('$T/tries', 'utf8').trim() === (process.env.DESK_BATCH ?? 'standing')) E.wakeBatch('acme__widgets', 'X1', 'fix-try', E.batchName());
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
// pass.hangs: the pass never ends, for as many passes as the file has lines, having kept its progress as a
// real one does: 100 ms in its liveness step, then into its spawn loop.
if (existsSync('$T/pass.hangs')) {
  const left = readFileSync('$T/pass.hangs', 'utf8').split('\\n').filter(Boolean).slice(1), now = Date.now();
  if (left.length) writeFileSync('$T/pass.hangs', left.join('\\n')); else rmSync('$T/pass.hangs');
  writeFileSync(\`\${E.stateDir()}/pass-progress.json\`, JSON.stringify({ at: new Date(now - 100).toISOString(), pid: process.pid, phases: { liveness: 100 }, step: 'spawn loop', since: now }));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
}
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
# The unblock pass (DS-1130, DS-1810): `push`, which an idle tick runs, gives whatever $T/unblock.json holds,
# else nothing to push; `step`, which every tick runs, whatever $T/unblock-step.json holds, else no line. Each
# step's arguments go in unblock-step.calls. `starting`, run before the merge driver starts, gives whatever
# $T/unblock-starting.json holds, else no line, and its arguments go in unblock-starting.calls after how many
# drivers had started by then. The tick each names goes in unblock-tick.calls instead, after the command.
cat > "$T/bin/unblock-pass.mjs" <<EOF
import { appendFileSync, readFileSync } from 'node:fs';
const [cmd, ...args] = process.argv.slice(2), push = cmd === 'push', starting = cmd === 'starting';
const rest = args.filter((a) => !a.startsWith('--tick='));
let calls = 0;
try { calls = readFileSync('$T/driver.batches', 'utf8').trim().split('\\n').length; } catch {}
if (starting) appendFileSync('$T/unblock-starting.calls', \`\${calls} \${rest.join(' ')}\\n\`);
else if (!push) appendFileSync('$T/unblock-step.calls', \`\${[cmd, ...rest].join(' ')}\\n\`);
if (!push) appendFileSync('$T/unblock-tick.calls', \`\${cmd} \${args.find((a) => a.startsWith('--tick='))}\\n\`);
let d = push ? { push: null } : { lines: [] };
try { d = JSON.parse(readFileSync(push ? '$T/unblock.json' : starting ? '$T/unblock-starting.json' : '$T/unblock-step.json', 'utf8')); } catch {}
console.log(JSON.stringify(d));
EOF
# The unblock map's refresh each tick runs: nothing to build. test_supervisor_batches.sh links the real one.
echo "console.log(JSON.stringify({ ran: false, why: 'up_to_date' }));" > "$T/bin/unblock-refresh.mjs"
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
  # sleeps between loops (or, with $T/busy, is mid-loop: its child is not sleep; or, with $T/mirror.args,
  # runs a stub mirror.mjs with those arguments, which only waits), and on TERM drops the lock.
  loop) D="\${DESK_AUTOPILOT_STATE:-$HOME/.desk-autopilot/acme__widgets}/merge-driver.lock.d"
        case "\$*" in *--all-batches*) D="\${D%/merge-driver.lock.d}/merge-driver/repo.lock.d" ;; esac
        mkdir -p "\$D"; echo \$\$ > "\$D/pid"
        node "\$(dirname "\$0")/installed.mjs" running > "\$D/version"
        echo "\$@" >> "$T/driver.calls"
        trap 'rm -rf "\$D"; exit 143' TERM
        while true; do if [ -f "$T/busy" ]; then tail -f /dev/null; elif [ -f "$T/mirror.args" ]; then node "$T/mirror/mirror.mjs" \$(cat "$T/mirror.args"); else sleep 30; fi; done ;;
esac
echo "00:00:01Z merge driver exited 0"; echo "\$@" >> "$T/driver.calls"
EOF
mkdir -p "$T/mirror"; echo 'setTimeout(() => {}, 30000);' > "$T/mirror/mirror.mjs"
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

soon(){ node -e 'console.log(new Date(Date.now() + Number(process.argv[1]) * 1000).toISOString())' "$1"; }
timed(){ printf '{"U1":{"key":"U1","state":"parked","park":{"question":"a timer","clears_when":{"kind":"after","at":"%s"}}}}' "$1"; }
ticked(){ node -e 'try { console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).held)); } catch { console.log("none"); }' "${1:-$T/state}/supervisor.ticked"; }
ticked_age(){ node -e 'console.log(Math.round((Date.now() - Date.parse(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).at)) / 1000))' "${1:-$T/state}/supervisor.ticked"; }
ticked_next(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Math.round((Date.parse(t.next) - Date.parse(t.at)) / 1000))' "${1:-$T/state}/supervisor.ticked"; }
tick_record(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").at(-1)); console.log(t[process.argv[2]])' "${1:-$T/state}/supervisor.ticks.jsonl" "$2"; }
drv(){ node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).driver ?? {}; console.log(s[process.argv[2]])' "$T/state/supervisor.json" "$1"; }
backdate(){ node -e 'const fs = require("fs"), f = process.argv[1], s = JSON.parse(fs.readFileSync(f, "utf8")); s.idle_at = new Date(Date.parse(s.idle_at) - Number(process.argv[2]) * 1000).toISOString(); fs.writeFileSync(f, JSON.stringify(s))' "$T/state/supervisor.json" "$1"; }
PL="$HOME/Library/LaunchAgents/com.desk-skills.supervisor.acme__widgets.plist"
G="git -C $T/repo -c user.name=t -c user.email=t@example.com"
# The older release old0, which a driver on old code runs from.
OLDREL="$DESK_HOME/releases/old0"
old_release(){ mkdir -p "$OLDREL/bin"; printf '{"commit":"old0","release":"old0"}\n' > "$OLDREL/release.json"
  cp "$T/bin/merge-driver.sh" "$T/bin/installed.mjs" "$OLDREL/bin/"; link_bin "$T/bin" "$OLDREL/bin"; }
