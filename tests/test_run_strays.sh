#!/usr/bin/env bash
# suite: run.sh fails a suite that leaves a merge driver running, and stop_drivers stops one
# layer: L2
# run.sh's guard fails a suite that leaves a merge-driver.sh alive with its script, HOME or log under the
# suite's temporary directory, and stops it; a suite whose EXIT trap runs stop_drivers passes. A copy of
# run.sh in a scratch repo runs probe suites that start a fake driver (a loop) each way.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-run-strays.XXXXXX")" && pwd -P)"
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
cleanup(){ local f; stop_drivers "$T"; for f in "$T"/*.pid; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null; done; rm -rf "$T"; }
trap cleanup EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME" "$T/bin"
: > "$GIT_CONFIG_GLOBAL"
PASS=0; FAIL=0
check(){ if [ -n "${2:-}" ] && eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }
alive(){ [ -f "$T/$1.pid" ] && kill -0 "$(cat "$T/$1.pid")" 2>/dev/null; }

# A fake driver: a loop, as the real one waits between loops, until it is stopped. It is a node script,
# not bash: macOS hides the environment of its SIP-protected /bin/bash processes from `ps -E`, which
# the guard reads a driver's HOME with.
printf '#!/usr/bin/env node\nsetInterval(function () {}, 1000);\n' > "$T/bin/merge-driver.sh"; chmod +x "$T/bin/merge-driver.sh"

R="$T/repo"; mkdir -p "$R/tests/lib" "$R/hooks"
cat "$S/run.sh" > "$R/tests/run.sh"; cat "$S/suite_env.sh" > "$R/tests/suite_env.sh"
cat "$S/lib/stray_drivers.sh" > "$R/tests/lib/stray_drivers.sh"
printf 'print("ok stub hook")\n' > "$R/hooks/deny-ai-attribution.py"
# probe <name> <how>: a suite that starts the fake driver detached, its pid in $PROBE/<name>.pid, and
# passes. <how> is script (a copy of it in the suite's temp dir), home (its HOME there) or log (its
# output to a log there); with `tidy` after it, its EXIT trap runs stop_drivers on that dir; with `once`,
# it leaks only on its first run, and its retry would pass.
probe(){ cat > "$R/tests/test_$1.sh" <<EOF
#!/usr/bin/env bash
d=\$(mktemp -d "\${TMPDIR:-/tmp}/probe.XXXXXX"); D="\$PROBE/bin/merge-driver.sh"; H="\$PROBE/home"; O=/dev/null
case "$2" in script) cp "\$D" "\$d/merge-driver.sh"; D="\$d/merge-driver.sh" ;; home) H="\$d/home" ;; log) O="\$d/merge-driver.log" ;; esac
if [ "${3:-}" = tidy ]; then . "\$(dirname "\$0")/lib/stray_drivers.sh"; trap 'stop_drivers "\$d"' EXIT; fi
if [ "${3:-}" = once ]; then echo run >> "\$PROBE/$1.runs"; [ "\$(wc -l < "\$PROBE/$1.runs")" -eq 1 ] || { echo "ok probe $1 retry"; exit 0; }; fi
( HOME="\$H" "\$D" </dev/null >"\$O" 2>&1 & echo \$! > "\$PROBE/$1.pid" )
i=0; while [ \$i -lt 50 ] && ! ps -o args= -p "\$(cat "\$PROBE/$1.pid")" | grep -q merge-driver.sh; do sleep 0.1; i=\$((i + 1)); done
echo "ok probe $1"
EOF
}
probe leak_script script; probe leak_home home; probe leak_log log; probe tidy script tidy; probe leak_once home once
git init -q -b main "$R"; git -C "$R" add -A; git -C "$R" -c user.email=t@example.com -c user.name=t commit -q -m init
export PROBE="$T"

# The two HOME checks need the guard to read a driver's HOME. Where it cannot (a macOS host whose ps -E
# hides the fake driver's environment), they skip; on a host with /proc a failed read is a failure.
( HOME="$T/homeprobe" "$T/bin/merge-driver.sh" </dev/null >/dev/null 2>&1 & echo $! > "$T/homeprobe.pid" )
HOME_VISIBLE=; i=0
while [ $i -lt 50 ] && [ -z "$HOME_VISIBLE" ]; do
  [ "$(_sd_home "$(cat "$T/homeprobe.pid")")" = "$T/homeprobe" ] && HOME_VISIBLE=1 || { sleep 0.1; i=$((i + 1)); }
done
kill "$(cat "$T/homeprobe.pid")" 2>/dev/null
HOME_SKIP="this host's ps -E cannot read the fake driver's environment"
[ -n "$HOME_VISIBLE" ] || ! [ -d /proc/$$ ] || check "AC2: the guard can read a fake driver's HOME on a host with /proc" ''

out=$(bash "$R/tests/run.sh" -j 1 test_tidy.sh 2>&1); rc=$?
check "AC1: a suite whose EXIT trap runs stop_drivers passes, and its driver is gone" '[ $rc -eq 0 ] && ! alive tidy'

out=$(bash "$R/tests/run.sh" -j 1 test_leak_script.sh 2>&1); rc=$?
check "AC2: a driver left running from a script in the suite's temp dir fails the run" \
  '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "FAIL a merge-driver.sh the suite started outlived it" && printf "%s\n" "$out" | grep -q "failed suites: test_leak_script.sh"'
check "AC2: and the guard stopped it" '! alive leak_script'

if [ -n "$HOME_VISIBLE" ]; then
out=$(bash "$R/tests/run.sh" -j 1 test_leak_home.sh 2>&1); rc=$?
check "AC2: a driver left running with its HOME in the suite's temp dir fails the run, and is stopped" \
  '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "outlived it" && ! alive leak_home'
else echo "SKIP AC2: a driver left running with its HOME in the suite's temp dir ($HOME_SKIP)"; fi

out=$(bash "$R/tests/run.sh" -j 1 test_leak_log.sh 2>&1); rc=$?
check "AC2: a driver left running with its log in the suite's temp dir fails the run, and is stopped" \
  '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "outlived it" && ! alive leak_log'

if [ -n "$HOME_VISIBLE" ]; then
out=$(bash "$R/tests/run.sh" -j 1 test_leak_once.sh 2>&1); rc=$?
check "AC2: a suite that leaks on its first run only is not retried as a flake: the run fails" \
  '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "failed suites: test_leak_once.sh" && ! printf "%s\n" "$out" | grep -q "^flaked" && [ "$(wc -l < "$T/leak_once.runs")" -eq 1 ] && ! alive leak_once'
else echo "SKIP AC2: a suite that leaks on its first run only ($HOME_SKIP)"; fi

# A driver nothing ties to a suite's temp dir is not that suite's, so the guard leaves it running.
( HOME="$T/home" "$T/bin/merge-driver.sh" </dev/null >/dev/null 2>&1 & echo $! > "$T/other.pid" )
out=$(bash "$R/tests/run.sh" -j 1 test_tidy.sh 2>&1); rc=$?
check "a driver with its script, HOME and log elsewhere is left to its owner" '[ $rc -eq 0 ] && alive other'
stop_drivers "$T"
check "stop_drivers stops a driver by its script's dir" '! alive other'

echo "run strays: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
