#!/usr/bin/env bash
# suite: run.sh starts every suite without the caller's DESK_* environment, and with a symlinked TMPDIR
# layer: L2
# A desk worker runs tests/run.sh with its own DESK_* variables exported, which some suites read.
# run.sh clears every DESK_* variable but CI's DESK_REQUIRE_SHELLCHECK, DESK_REQUIRE_PLAYWRIGHT (both of
# which an autopilot worker's run, DESK_AUTOPILOT_WORKER=1, gets on) and DESK_REQUIRE_CFN_LINT, and DESK_COMPOSER_SMOKE
# (an opt-in), and DATABASE_URL and DIRECT_DATABASE_URL, and every AUTOPILOT_* variable
# (AUTOPILOT_TASK, ...) but the four it turns off, and the calling session's login and model variables
# (CLAUDE_CONFIG_DIR, CODEX_HOME, ...), before any suite runs; tests/related.sh runs through run.sh, so its suites get
# the same. Each suite's TMPDIR is a symlink to the real temporary directory, as on a Mac, even where
# the caller's is not. A copy of both runners in a scratch repo runs a probe suite that records its
# environment.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-run-env.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME"
: > "$GIT_CONFIG_GLOBAL"; git config --global user.email t@example.com; git config --global user.name t
PASS=0; FAIL=0
check(){ if [ -n "${2:-}" ] && eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

# The scratch repo: both runners, a stub attribution hook, and one probe suite.
R="$T/repo"; mkdir -p "$R/tests" "$R/hooks"
cat "$S/run.sh" > "$R/tests/run.sh"; cat "$S/suite_env.sh" > "$R/tests/suite_env.sh"; cat "$S/related.sh" > "$R/tests/related.sh"
mkdir -p "$R/tests/lib"; cat "$S/lib/stray_drivers.sh" > "$R/tests/lib/stray_drivers.sh"; cat "$S/lib/automount_path.sh" > "$R/tests/lib/automount_path.sh"
mkdir -p "$R/desk/bin"; cat "$S/../desk/bin/wsl-tools.mjs" > "$R/desk/bin/wsl-tools.mjs"; cat "$S/../desk/bin/usage-files.mjs" > "$R/desk/bin/usage-files.mjs"; cat "$S/../desk/bin/endpoint-subscriptions.mjs" > "$R/desk/bin/endpoint-subscriptions.mjs"
printf 'print("ok stub hook")\n' > "$R/hooks/deny-ai-attribution.py"
cat > "$R/tests/test_probe.sh" <<'EOF'
#!/usr/bin/env bash
env | grep -E '^(DESK_|DATABASE_URL=|DIRECT_DATABASE_URL=)' | grep -vE '^DESK_(WSL|WSL_CONF|WINDOWS_GUARD|WINDOWS_GUARD_ROOT)=' | sort > "$PROBE_OUT"
{ echo "wsl=${DESK_WSL-unset}"; echo "conf=${DESK_WSL_CONF-}"; echo "confroot=$(sed -n 's/^root = //p' "${DESK_WSL_CONF:-/dev/null}")"; echo "guard=${DESK_WINDOWS_GUARD-}"; echo "root=${DESK_WINDOWS_GUARD_ROOT-}"
  echo "path=$PATH"; } > "$PROBE_WSL"
env | grep -E '^AUTOPILOT_' | sort > "$PROBE_AP"
env | grep -E '^(CLAUDE|ANTHROPIC_|CODEX_|OPENAI_|DISABLE_COMPACT)' | cut -d= -f1 | sort > "$PROBE_SESSION"
t=${TMPDIR%/}; d=$(mktemp -d "${TMPDIR:-/tmp}/probe.XXXXXX")
{ [ -L "$t" ] && echo link; echo "real $(cd "$t" && pwd -P)"
  [ "$d" = "$(cd "$d" && pwd -P)" ] || echo "mktemp path is not its resolved form"; } > "$PROBE_TMP"
rmdir "$d"
echo "ok probe"
EOF
git init -q -b main "$R"; git -C "$R" add -A; git -C "$R" commit -q -m init
export PROBE_OUT="$T/probe.env" PROBE_TMP="$T/probe.tmp" PROBE_AP="$T/probe.ap" PROBE_WSL="$T/probe.wsl" PROBE_SESSION="$T/probe.session"
# A temporary directory with no symlink in its path, as Linux's /tmp is.
LIN="$(cd "$T" && pwd -P)/lintmp"; mkdir -p "$LIN"

export DESK_GH_REPO=bigbenjoman/desk-skills DESK_BATCH=DS-528 DESK_SLUG=x__y DESK_REQUIRE_SHELLCHECK=1 \
  DESK_REQUIRE_PLAYWRIGHT=1 DESK_REQUIRE_CFN_LINT=1 DATABASE_URL=postgresql://u@localhost/db DIRECT_DATABASE_URL=postgresql://u@localhost/db
# An autopilot worker's own variables, as a worker running the suites has them.
export AUTOPILOT_TASK="Follow the autopilot worker contract" AUTOPILOT_LOCK_QUEUE=on AUTOPILOT_WORKER_CAP=on
# And its session's, on a Claude or a Codex login.
export CLAUDE_CONFIG_DIR="$T/login" CLAUDE_CODE_SUBAGENT_MODEL=opus CLAUDECODE=1 ANTHROPIC_DEFAULT_FABLE_MODEL=none \
  CODEX_HOME="$T/codex" OPENAI_BASE_URL=http://127.0.0.1:9 DISABLE_COMPACT=1
echo stale > "$PROBE_SESSION"

# AC2: a suite sees no DESK_* it did not set, but CI's DESK_REQUIRE_* switches, and no database URL.
CI_ENV="DESK_REQUIRE_CFN_LINT=1
DESK_REQUIRE_PLAYWRIGHT=1
DESK_REQUIRE_SHELLCHECK=1"
: > "$PROBE_OUT"
out=$(bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "run.sh with the probe suite passes" '[ $rc -eq 0 ]'
out=$(cat "$PROBE_OUT")
check "the suite sees CI's three DESK_REQUIRE_* switches and nothing else" '[ "$out" = "$CI_ENV" ]'

# A suite sees none of the caller's AUTOPILOT_*, only suite_env.sh's four switches, off, and its
# every-pass base sync.
AP_ENV="AUTOPILOT_BASE_SYNC_HOURS=0
AUTOPILOT_LOCK_QUEUE=off
AUTOPILOT_MACHINE_LOAD=off
AUTOPILOT_PERSON_USE=off
AUTOPILOT_WORKER_CAP=off"
out=$(cat "$PROBE_AP")
check "the suite sees no AUTOPILOT_TASK, only suite_env.sh's AUTOPILOT_* switches" '[ "$out" = "$AP_ENV" ]'
out=$(cat "$PROBE_SESSION")
check "the suite sees none of the calling session's login, model or session variables" '[ -z "$out" ]'

# An autopilot worker's run (DESK_AUTOPILOT_WORKER=1) gets CI's two DESK_REQUIRE_* switches
# though it set neither, so test_lint.sh, test_stitch.mjs and test_design.mjs fail without shellcheck or
# desk's Playwright; a hand run sets neither, so they skip as before. Neither sees DESK_AUTOPILOT_WORKER.
# Neither gets DESK_REQUIRE_CFN_LINT: test_github_relay.mjs is never attested locally, so CI runs its cfn-lint.
WORKER_ENV="DESK_REQUIRE_PLAYWRIGHT=1
DESK_REQUIRE_SHELLCHECK=1"
: > "$PROBE_OUT"
out=$(env -u DESK_REQUIRE_SHELLCHECK -u DESK_REQUIRE_PLAYWRIGHT -u DESK_REQUIRE_CFN_LINT DESK_AUTOPILOT_WORKER=1 bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "DS-1363 a worker's run with the probe suite passes" '[ $rc -eq 0 ]'
out=$(cat "$PROBE_OUT")
check "DS-1363 a worker's suite sees both DESK_REQUIRE_* switches on, and no DESK_AUTOPILOT_WORKER" '[ "$out" = "$WORKER_ENV" ]'
: > "$PROBE_OUT"
out=$(cd "$R" && env -u DESK_REQUIRE_SHELLCHECK -u DESK_REQUIRE_PLAYWRIGHT -u DESK_REQUIRE_CFN_LINT DESK_AUTOPILOT_WORKER=1 bash tests/related.sh 2>&1); rc=$?
check "DS-1363 a worker's related run passes" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "== test_probe.sh"'
out=$(cat "$PROBE_OUT")
check "DS-1363 a suite a worker's related run reaches sees both DESK_REQUIRE_* switches on" '[ "$out" = "$WORKER_ENV" ]'
echo stale > "$PROBE_OUT"
out=$(env -u DESK_REQUIRE_SHELLCHECK -u DESK_REQUIRE_PLAYWRIGHT -u DESK_REQUIRE_CFN_LINT -u DESK_AUTOPILOT_WORKER bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "DS-1363 a hand run with the probe suite passes" '[ $rc -eq 0 ]'
out=$(cat "$PROBE_OUT")
check "DS-1363 a hand run's suite sees no DESK_REQUIRE_* switch" '[ -z "$out" ]'
echo stale > "$PROBE_OUT"
out=$(env -u DESK_REQUIRE_SHELLCHECK -u DESK_REQUIRE_PLAYWRIGHT -u DESK_REQUIRE_CFN_LINT DESK_AUTOPILOT_WORKER=0 bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
out=$(cat "$PROBE_OUT")
check "DS-1363 DESK_AUTOPILOT_WORKER other than 1 is a hand run" '[ $rc -eq 0 ] && [ -z "$out" ]'

# DS-1491: the live composer smoke opens the caller's signed-in profile, which the run's own HOME has
# not got: with DESK_COMPOSER_SMOKE set the suite is told the caller's HOME, and without it a
# DESK_COMPOSER_HOME the caller set is dropped like any DESK_* variable.
: > "$PROBE_OUT"
out=$(DESK_COMPOSER_SMOKE='acme/widgets#7' bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
out=$(cat "$PROBE_OUT")
check "DS-1491 with the composer smoke on, the suite gets the caller's HOME as DESK_COMPOSER_HOME" \
  '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -qx "DESK_COMPOSER_HOME=$HOME" && printf "%s\n" "$out" | grep -qx "DESK_COMPOSER_SMOKE=acme/widgets#7"'
: > "$PROBE_OUT"
out=$(DESK_COMPOSER_HOME=/elsewhere bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
out=$(cat "$PROBE_OUT")
check "DS-1491 without it, no suite sees a DESK_COMPOSER_HOME" '[ $rc -eq 0 ] && [ "$out" = "$CI_ENV" ]'

# AC3: tests/related.sh runs its suites through run.sh, so they see no DESK_GH_REPO. The scratch repo
# has no origin, so related.sh runs every suite there, which is the probe.
: > "$PROBE_OUT"
out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "related.sh with the probe suite passes" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "== test_probe.sh"'
out=$(cat "$PROBE_OUT")
check "a suite related.sh runs sees no DESK_GH_REPO" '[ "$out" = "$CI_ENV" ]'

# A suite's TMPDIR is a symlink to the caller's real temporary directory, even where that has no
# symlink in its path, so a path built from TMPDIR differs from its resolved form there too.
: > "$PROBE_TMP"
out=$(TMPDIR="$LIN" bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "run.sh with the probe suite and an unlinked TMPDIR passes" '[ $rc -eq 0 ]'
out=$(cat "$PROBE_TMP")
check "the suite's TMPDIR is a symlink to a real directory of its own in the real temporary directory" \
  'printf "%s\n" "$out" | grep -qx link && printf "%s\n" "$out" | grep -q "^real $LIN/."'
check "a path the suite makes with mktemp is not its resolved form" \
  'printf "%s\n" "$out" | grep -qx "mktemp path is not its resolved form"'

# DS-1110: a suite run inside a worker cannot write the live desk state. The worker's HOME holds a live
# register, and its environment points DESK_AUTOPILOT_STATE and DESK_STATE at it; the writer suite sets no
# HOME and writes where a desk script would find the state. Afterwards the live register is as it was,
# and nothing new is under the worker's ~/.desk-autopilot. The writer writes where a desk script would
# find the state: DESK_AUTOPILOT_STATE or DESK_STATE where set, else ~/.desk-autopilot/<slug>, from the
# shell and from node.
cat > "$R/tests/test_writer.sh" <<'EOF'
#!/usr/bin/env bash
echo "$HOME" > "$PROBE_HOME"
d=${DESK_AUTOPILOT_STATE:-${DESK_STATE:-$HOME/.desk-autopilot/acme__live}}
mkdir -p "$d" && echo probe >> "$d/not-now.jsonl"
node -e 'const fs = require("fs"), p = require("path"), d = p.join(require("os").homedir(), ".desk-autopilot", "acme__live"); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(p.join(d, "not-now.jsonl"), "node probe\n");'
echo "ok writer"
EOF
LIVE="$HOME/.desk-autopilot/acme__live"; mkdir -p "$LIVE"; echo '{"key":"abc","question":"Live?"}' > "$LIVE/not-now.jsonl"
live_before=$(cd "$HOME/.desk-autopilot" && find . | LC_ALL=C sort; cat "$LIVE/not-now.jsonl")
export PROBE_HOME="$T/probe.home"; : > "$PROBE_HOME"
out=$(TEST_RUNS_LOG='' DESK_AUTOPILOT_STATE="$LIVE" DESK_STATE="$LIVE" bash "$R/tests/run.sh" test_writer.sh 2>&1); rc=$?
check "DS-1110 run.sh with the writer suite passes" '[ $rc -eq 0 ]'
check "DS-1110 the suite's HOME is not the caller's" '[ -s "$PROBE_HOME" ] && [ "$(cat "$PROBE_HOME")" != "$HOME" ]'
live_after=$(cd "$HOME/.desk-autopilot" && find . | LC_ALL=C sort; cat "$LIVE/not-now.jsonl")
check "DS-1110 a suite run inside a worker writes nothing under the worker's ~/.desk-autopilot" '[ "$live_after" = "$live_before" ]'
# The caller's git identity reaches the suite, as its HOME's .gitconfig is linked in.
cat > "$R/tests/test_gitid.sh" <<'EOF'
#!/usr/bin/env bash
git config --global user.email > "$PROBE_HOME"
echo "ok gitid"
EOF
cp "$GIT_CONFIG_GLOBAL" "$HOME/.gitconfig"
out=$(env -u GIT_CONFIG_GLOBAL bash "$R/tests/run.sh" test_gitid.sh 2>&1); rc=$?
check "DS-1110 the caller's git identity still reaches the suite" '[ $rc -eq 0 ] && [ "$(cat "$PROBE_HOME")" = t@example.com ]'

# DS-1497 AC1: no suite starts a real Windows program on WSL. The "real" automount root here is a
# scratch one (TEST_REAL_WSL_CONF stands in for /etc/wsl.conf), holding a Docker Desktop.exe that records
# being run and a PATH directory. Every suite runs off WSL (DESK_WSL=0), with an automount root of the
# run's own and no PATH entry under the real one; a suite that reaches a tool under the real root all
# the same fails, and the tool is not started.
REAL="$T/realwin"; DD="$REAL/c/Program Files/Docker/Docker/Docker Desktop.exe"
mkdir -p "$(dirname "$DD")" "$REAL/c/Windows/System32"
printf '#!/bin/sh\necho ran >> "%s/desktop.ran"\n' "$T" > "$DD"; chmod +x "$DD"
printf '[automount]\nroot = %s\n' "$REAL" > "$T/real-wsl.conf"
: > "$PROBE_WSL"
out=$(TEST_REAL_WSL_CONF="$T/real-wsl.conf" PATH="$REAL/c/Windows/System32:$REAL/data/bin:$PATH" bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "DS-1497 run.sh with the probe suite passes" '[ $rc -eq 0 ]'
w=$(cat "$PROBE_WSL")
croot=$(printf '%s\n' "$w" | sed -n 's/^confroot=//p')
check "DS-1497 AC1 every suite runs as off WSL (DESK_WSL=0)" 'printf "%s\n" "$w" | grep -qx "wsl=0"'
check "DS-1497 AC1 its DESK_WSL_CONF names an automount root of the run's own, not the real one" \
  'case "$croot" in */automount/) ! printf "%s" "$croot" | grep -qF "$REAL" ;; *) false ;; esac'
check "DS-1497 AC1 its PATH has no entry on a Windows drive under the real automount root" '! printf "%s\n" "$w" | grep "^path=" | grep -qF "$REAL/c/"'
check "DS-1497 AC1 a PATH entry under the real root that is no drive (a Linux mount) is kept" 'printf "%s\n" "$w" | grep "^path=" | grep -qF "$REAL/data/bin"'
# An automount root of / (drives at /c/) still leaves the Linux PATH whole.
printf '[automount]\nroot = /\n' > "$T/root-wsl.conf"; : > "$PROBE_WSL"
out=$(TEST_REAL_WSL_CONF="$T/root-wsl.conf" bash "$R/tests/run.sh" test_probe.sh 2>&1); rc=$?
check "DS-1497 AC1 with the automount root at /, run.sh still runs its suites" '[ $rc -eq 0 ] && grep -q "^path=.*/usr/bin" "$PROBE_WSL"'
check "DS-1497 AC1 the guard is set: a file of the suite's own, and the real root" \
  'printf "%s\n" "$w" | grep -q "^guard=.*\.windows$" && printf "%s\n" "$w" | grep -qx "root=$REAL/"'
# A suite that points DESK_WSL_CONF back at the real root and asks for Docker Desktop, as health.mjs does.
cat > "$R/tests/test_realwin.mjs" <<'EOF'
(await import('node:fs')).appendFileSync(process.env.PROBE_RUNS, 'run\n');
const { windowsPath } = await import(new URL('../desk/bin/wsl-tools.mjs', import.meta.url));
const exe = windowsPath('Docker Desktop.exe', { env: { DESK_WSL_CONF: process.env.PROBE_REAL_CONF } });
if (exe) (await import('node:child_process')).spawnSync(exe);
console.log('ok asked for Docker Desktop');
EOF
rm -f "$T/desktop.ran" "$T/realwin.runs"
out=$(PROBE_RUNS="$T/realwin.runs" TEST_REAL_WSL_CONF="$T/real-wsl.conf" PROBE_REAL_CONF="$T/real-wsl.conf" bash "$R/tests/run.sh" test_realwin.mjs 2>&1); rc=$?
check "DS-1497 AC1 a suite reaching a program under the real automount root fails, naming it" \
  '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -qF "FAIL the suite reached a real Windows program under the automount root $REAL/: $DD"'
check "DS-1497 AC1 and the program is not started" '[ ! -e "$T/desktop.ran" ]'
check "DS-1497 AC1 a guard failure is not retried: the suite ran once" '[ "$(wc -l < "$T/realwin.runs" | tr -d " ")" = 1 ] && ! printf "%s\n" "$out" | grep -qx -- "-- first run"'
rm -f "$R/tests/test_realwin.mjs"

echo "run env: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
