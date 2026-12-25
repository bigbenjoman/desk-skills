#!/usr/bin/env bash
# Runs every desk-skills regression test. Each test uses a throwaway HOME and git repos; nothing
# touches your real ~/.claude, ~/.config/desk, ~/.desk-autopilot, repos, Jira or GitHub. Every suite
# starts with a HOME of the run's own (below), so one that sets none still cannot reach the live desk
# state. Written for bash 3.2 (stock
# macOS /bin/bash) as well as 4+/5.
#   tests/run.sh                          every suite
#   tests/run.sh test_jira.sh test_ci.mjs only those suites (file names or paths under tests/), plus
#                                         the attribution hook self-test; an unknown name is an error
#   tests/run.sh --no-hook-test <suite>...  without the hook self-test (every CI shard but the first)
#   tests/run.sh -j 3 [<suite>...]        up to 3 suites at once, the longest recorded in
#                                         suite_durations.json first; each suite's report is printed in
#                                         one piece, in name order, after a `done <suite> <secs>s` line each
#                                         suite prints the moment it finishes. -j 1 runs them one after another in
#                                         name order. Without -j: `desk-env get test-cap`, else a quarter
#                                         of the cores (at least 1).
# With -j above 1, a run that prints nothing for DESK_STILL_RUNNING_AFTER seconds (300 unset) prints a `still running <suite>
# <secs>s` line for each suite still going, and again after each such quiet spell, so a suite that hangs is
# named long before a CI job's timeout cancels it.
# Every suite's TMPDIR is a symlink to a real temporary directory of its own, on Linux as on a Mac.
# A merge-driver.sh still running with its HOME, log or script under it once the suite ends fails the
# suite, with no retry, and is stopped (tests/lib/stray_drivers.sh).
# With the machine profile's job-tokens row on, each suite holds one job token from the machine's
# budget of test-lock-slots x test-cap while it runs, waiting in order for one (desk/bin/job-token.mjs).
# A suite that fails is run once more: passing then, the run passes and names it under `flaked:`;
# failing again, the run fails and prints both runs. test_compare_pass*.sh is never retried.
# Each report gives the suite's user plus system CPU seconds, and a run that finishes appends one line
# to ~/.desk-autopilot/test-runs.jsonl ($TEST_RUNS_LOG): its date, suites, job count, wall and CPU
# seconds, the one-minute load average at its start, its scope (full or changed) and why, the worktree
# it ran in, the lock it ran under and the seconds it waited for it (null for each without one), and
# how many L3 suites related.sh left for CI (null for a run it did not start).
# related.sh gives the scope, its reason and that count (DESK_RUN_SCOPE, DESK_RUN_REASON,
# DESK_RUN_LEFT_FOR_CI); a run it did not start is
# full with no suite named and changed with some. with-lock.sh gives the lock (DESK_LOCK_CLASS,
# DESK_LOCK_WAITED).
# CI's CPU budgets: with DESK_SUITE_BUDGETS=warn, a suite whose last run took more CPU seconds than its
# budget prints a ::warning:: naming it and the summary lists it under `over budget:`; with `enforce`
# the same until BUDGETS_FAIL_FROM, and from that date (DESK_SUITE_BUDGETS_TODAY, YYYY-MM-DD, stands in
# for today) it fails the run. A suite's budget is the N of a `# budget: N <ticket>` line (`//` in .mjs)
# in its first ten lines, else 30 for a .mjs suite and 150 for any other; a line reading
# `# budget: N (main M) <ticket>` gives M instead unless GITHUB_EVENT_NAME is pull_request (suite_env.sh's
# budget_of). DESK_SUITE_CPU gives suites' recorded CPU, `<suite>=<milliseconds> ...` (plan_shards.mjs's
# matrix): where the run's other suites together used at least a tenth more than theirs, the runner is
# slow by that share, and a suite over its budget by no more than it only warns (runner_slack). One over
# twice its budget always fails, and with no recorded CPU every budget holds as written. A run that
# failed on budgets alone says so first, `::error::only CPU budgets failed: <suite> ...`, which desk
# reads to re-run it (failure-class.mjs budgetsOnly). DESK_SUITE_DURATIONS names a
# file the run writes { seconds, cpu } to, each keyed by suite file, for tests/plan_shards.mjs --merge.
set -u
BUDGETS_FAIL_FROM=2026-12-22
quiet=${DESK_STILL_RUNNING_AFTER:-300}; case "$quiet" in ''|*[!0-9]*|0) quiet=300 ;; esac
budgets=${DESK_SUITE_BUDGETS:-}; today=${DESK_SUITE_BUDGETS_TODAY:-$(date -u +%Y-%m-%d)}; durations_out=${DESK_SUITE_DURATIONS:-}; recorded=${DESK_SUITE_CPU:-}
case "$budgets" in
  '') ;;
  warn|enforce) case "$today" in [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;; *) echo "DESK_SUITE_BUDGETS_TODAY wants YYYY-MM-DD, not $today"; exit 2 ;; esac
    [ "$budgets" = enforce ] && [ "${today//-/}" -ge "${BUDGETS_FAIL_FROM//-/}" ] && budgets=fail ;;
  *) echo "DESK_SUITE_BUDGETS wants warn or enforce, not $budgets"; exit 2 ;;
esac
hook=1; jobs=; jset=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-hook-test) hook=0; shift ;;
    -j) jobs=${2:-}; jset=1; shift; [ $# -gt 0 ] && shift ;;
    -j*) jobs=${1#-j}; jset=1; shift ;;
    *) break ;;
  esac
done
if [ $jset = 0 ]; then
  jobs=$(desk-env get test-cap 2>/dev/null); jobs=${jobs//[[:space:]]/}
  case "$jobs" in ''|*[!0-9]*|0) cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)
    case "$cores" in ''|*[!0-9]*) cores=4 ;; esac
    jobs=$((cores / 4)); [ "$jobs" -ge 1 ] || jobs=1 ;;
  esac
fi
case "$jobs" in ''|*[!0-9]*) jobs=0 ;; *) jobs=$((10#$jobs)) ;; esac
[ "$jobs" -ge 1 ] || { echo "-j wants how many suites run at once, a whole number from 1"; exit 2; }
T="$(cd "$(dirname "$0")" && pwd)"
# The run's scope and slot, for its record, read before suite_env.sh clears every DESK_* variable.
rec_scope=${DESK_RUN_SCOPE:-}; rec_reason=${DESK_RUN_REASON:-}; rec_lock=${DESK_LOCK_CLASS:-}; rec_waited=${DESK_LOCK_WAITED:-}; rec_left=${DESK_RUN_LEFT_FOR_CI:-}
if [ -z "$rec_scope" ]; then
  if [ $# -gt 0 ]; then rec_scope=changed; rec_reason="suites named on the command line"
  else rec_scope=full; rec_reason="no suite named"; fi
fi
case "$rec_waited" in ''|*[!0-9]*) rec_waited=null ;; esac
case "$rec_left" in ''|*[!0-9]*) rec_left=null ;; esac
rec_tree=$(cd "$T/.." && pwd -P)
# Job tokens (desk/bin/job-token.mjs), with the machine profile's job-tokens row on: each suite holds
# one from the machine's job pool, test-lock-slots x test-cap, for as long as it runs, waiting its turn
# for one when every token is held. The helper runs with the DESK_* variables it reads saved here, as
# suite_env.sh clears them. A run.sh that a suite starts takes none: that suite holds one already.
jt=; jt_bin="$T/../desk/bin/job-token.mjs"; jt_env=
if [ "${TEST_JOB_TOKENS:-}" != held ] && [ -f "$jt_bin" ] && [ "$(node "$jt_bin" lever 2>/dev/null)" = on ]; then
  jt=on
  for v in DESK_LEASE_DIR DESK_MACHINE DESK_CONFIG_ROOT DESK_TEST_LOCK_SLOTS DESK_LOCK_DIR; do
    eval "jv=\${$v-}"; [ -z "$jv" ] || jt_env="$jt_env export $v=$(printf %q "$jv");"
  done
  # And the caller's HOME, which the suites do not get (below): the machine's job pool is under it.
  jt_env="$jt_env export HOME=$(printf %q "$HOME");"
fi
export TEST_JOB_TOKENS=held
# shellcheck source=suite_env.sh
. "$T/suite_env.sh"
# Where the run's record goes ($TEST_RUNS_LOG, set empty for none). A run.sh a suite starts records
# nothing: only the outer run is a run.
runs_log=${TEST_RUNS_LOG-$HOME/.desk-autopilot/test-runs.jsonl}; export TEST_RUNS_LOG=
# A Mac's TMPDIR ends in a slash; without it here, every suite's paths would carry a // that the paths
# a program prints back (normalised) do not.
tmp_root=${TMPDIR:-/tmp}; tmp_root=${tmp_root%/}
OUT="$(mktemp -d "$tmp_root/desk-test.XXXXXX")" || exit 1
OUTR="$(cd "$OUT" && pwd -P)" || exit 1
# Every suite's TMPDIR is a symlink to the real temporary directory, as a Mac's /var/folders is (under
# /var, itself a link to /private/var), so a test that confuses a path with its resolved form fails
# on Linux too. Each suite gets its own, a real directory in the run's (job's $OUT/tmp.<i>), so what
# it leaves running can be told from its neighbours' (stray_drivers.sh).
ln -s "$(cd "${TMPDIR:-/tmp}" && pwd -P)" "$OUT/tmp" || exit 1
export TMPDIR="$OUT/tmp"
# Where the system's mktemp makes up a name outside TMPDIR (macOS 27), suites get lib/tmpdir_mktemp's
# first on PATH, which passes it -p "$TMPDIR": what a suite leaves running is then found in its own.
mt=$(TMPDIR="$OUTR" mktemp -d) && case "$mt" in "$OUTR"/*) ;; *) export PATH="$T/lib/tmpdir_mktemp:$PATH" ;; esac # bare-mktemp: probe, a template would pick the directory and hide the answer
rm -rf "$mt"
# DS-1497: no suite starts a real Windows program on WSL (isolate_windows). A Windows tool desk still
# finds under the real automount root is not started, and the suite fails: it is named in the suite's
# DESK_WINDOWS_GUARD file (job, below), never retried.
# shellcheck source=lib/automount_path.sh
. "$T/lib/automount_path.sh"; isolate_windows "$OUT" "$T/../desk/bin/wsl-tools.mjs" || exit 1
# Every suite starts with a HOME of the run's own, not the caller's. Desk's scripts find the live state
# (~/.desk-autopilot/<slug>, the queue under ~/.claude/desk) from HOME once no DESK_* variable names it,
# and a worker's checkout resolves to the live repo's slug: a suite that spawns one without setting its
# own HOME would read and write the person's real register (DS-1110, twice on 30 Nov and once on 1 Dec).
# Only what suites need from the caller's HOME is linked in: git's identity, and desk's pinned Playwright
# with its browsers (install.sh's ~/.claude/desk/playwright, where CI installs it too).
suite_home="$OUT/home"; mkdir -p "$suite_home" || exit 1
for p in .gitconfig .claude/desk/playwright Library/Caches/ms-playwright .cache/ms-playwright; do
  [ -e "$HOME/$p" ] || continue
  mkdir -p "$(dirname "$suite_home/$p")" && ln -s "$HOME/$p" "$suite_home/$p"
done
# Bar one: the live composer smoke (DESK_COMPOSER_SMOKE, test_pr_composer.mjs) opens the caller's
# signed-in browser profile, which the run's own HOME has not got, so that run alone is told the
# caller's HOME (DESK_COMPOSER_HOME) to resolve the profile under. Without it the smoke opens an empty
# profile and reads as signed out however valid the saved login is.
if [ -n "${DESK_COMPOSER_SMOKE:-}" ]; then export DESK_COMPOSER_HOME="$HOME"; fi
export HOME="$suite_home"
unset XDG_CONFIG_HOME XDG_STATE_HOME XDG_DATA_HOME
# shellcheck source=lib/stray_drivers.sh
. "$T/lib/stray_drivers.sh"
# The run's template repos (tests/lib/repo_template.sh): built once, shared by every suite in it. Not
# a DESK_* name: suites see no DESK_* variable but the ones suite_env.sh keeps (test_run_env.sh).
export REPO_TPL_ROOT="$OUT/tpl"
# Every node process the run's suites start shares one V8 compile cache, so each of desk's modules
# compiles once per run rather than once per process. A suite or script that sets its own keeps it.
export NODE_COMPILE_CACHE="$OUT/node-compile-cache"
pids=""
# A stopped run stops its suites first: each job passes the TERM on to its suite and waits for it, and
# this waits for every job, so a lock held around run.sh is not released while a suite still runs.
stop_jobs() { for p in $pids; do kill "$p" 2>/dev/null; done; wait; stop_drivers "$OUT" "$OUTR"; rm -rf "$OUT"; }
trap stop_jobs EXIT
trap 'exit 130' INT; trap 'exit 143' TERM
echo "bash $BASH_VERSION ($SH); scripts with #!/usr/bin/env bash get $(command -v bash)"
[ "$jobs" -eq 1 ] || echo "up to $jobs suites at once"
fail=0; total=0; failed=""; flaked=""; slow=""; overs=""; used=""; dsec=""; dcpu=""; cpu_all=0; ran=""; start=$SECONDS
# The one-minute load average now: Linux's /proc/loadavg, else macOS's `{ 1.23 1.45 1.67 }`.
if [ -r /proc/loadavg ]; then read -r load _ </proc/loadavg; else load=$(sysctl -n vm.loadavg 2>/dev/null); load=${load#\{ }; load=${load%% *}; fi
case "$load" in ''|*[!0-9.]*) load=null ;; esac
# The run's suites, by index: label, how it runs (hook, sh or mjs), its file, the name a failure gives
# and its CPU budget in seconds.
n=0
add() { lab[n]=$1; kind[n]=$2; file[n]=$3; name[n]=$4; bud[n]=$5; n=$((n + 1)); }
# Milliseconds in a `times` figure such as 1m2.345s (1m2,345s where the locale's decimal point is a
# comma), into $ms.
to_ms() { local m=${1%%m*} w=${1#*m} f; w=${w%s}; w=${w/,/.}; f=${w#*.}; [ "$f" = "$w" ] && f=0; f="${f}000"
  ms=$(( (10#$m * 60 + 10#${w%%.*}) * 1000 + 10#${f:0:3} )); }
# The checks output $1 shows passing: its ok lines, else the first `<n> checks passed`; into $c.
checks_in() { c=$(grep -c "^ok" "$1")
  [ "$c" -gt 0 ] || c=$(grep -oE '[0-9]+ checks passed' "$1" | grep -oE '^[0-9]+' | head -n 1); c=${c:-0}; }
# Why output $1 with exit $2 failed, one reason a line, into $why; empty when it passed. A suite fails
# on a FAIL line, a non-zero exit, a bash error, or no checks at all.
why_failed() { why=; checks_in "$1"
  grep -qE 'FAIL|too many arguments|unbound variable|bad substitution|syntax error' "$1" && why="failed"
  [ "$2" -eq 0 ] || why="${why:+$why
}exit $2"
  [ "$c" -gt 0 ] || why="${why:+$why
}no checks ran"; }
# The CPU milliseconds suite $1's job has waited for so far, into $cpu: the second line of `times`,
# written to a file because $(times) would be a new process.
cpu_now() { times >"$OUT/$1.times"; { read -r _; read -r cu cs; } <"$OUT/$1.times"
  to_ms "$cu"; cpu=$ms; to_ms "$cs"; cpu=$((cpu + ms)); }
# The guard after each run of suite $1: a merge-driver.sh still alive with its HOME, its log or its
# script under the suite's temporary directory fails the suite, one FAIL line each in its output, and is
# stopped, its process group with it. It returns 1 then, and the suite is not retried: a leak is never a
# flake.
strays() { local left p
  # The suite's TMPDIR as it was given (the link) and as resolved: a path made from either is its.
  left=$(stray_drivers "$OUT/tmp.$1" "$OUTR/s.$1"); [ -n "$left" ] || return 0
  for p in $left; do
    echo "FAIL a merge-driver.sh the suite started outlived it: pid $p, $(ps -o args= -p "$p" 2>/dev/null); stopped. Stop it in an EXIT trap (tests/lib/stray_drivers.sh stop_drivers)"
  done >>"$OUT/$1.out"
  stop_drivers "$OUT/tmp.$1" "$OUTR/s.$1"; return 1; }
# The DS-1497 guard after each run of suite $1: a Windows tool desk found under the real automount root
# (named in its DESK_WINDOWS_GUARD file) fails the suite, one FAIL line each, with no retry.
windows() { windows_reached "$OUT/$1.windows" "the suite" >>"$OUT/$1.out"; }
# Runs suite $1 into its own output file, then writes "<exit> <seconds> <CPU ms> <runs> <first exit>
# <last run's CPU ms>" to its done file, last, so a done file means the output is complete. A suite that
# fails runs once more, its first output kept as $1.out1, so one flake costs a suite's time rather than a
# CI rerun; test_compare_pass*.sh never does, as it is there to find nondeterminism. The suite replaces
# its subshell (exec), so with -j above 1 the pid this job waits on and passes a TERM to is the suite's
# own. The CPU is both runs'. With job tokens on, the job takes its suite's token first, owned by the
# job's own process (the pid of the sh it execs, whose parent it is), and gives it back once the suite
# has exited, before its done file; a job killed first leaves it to lapse. Without one, the suite runs.
# The suite's seconds and CPU start once it has its token, so neither counts the wait or the helper.
job() { c=; runs=0; rc1=0; cpu1=0; cpu0=0; tok=; me=
  if [ -n "$jt" ]; then me=$(exec sh -c 'echo "$PPID"')
    tok=$(eval "$jt_env"; exec node "$jt_bin" take --pid "$me" --worktree "$rec_tree" -- "${name[$1]}")
    cpu_now "$1"; cpu0=$cpu; fi
  s=$SECONDS
  mkdir -p "$OUTR/s.$1" && ln -sfn "$OUTR/s.$1" "$OUT/tmp.$1"
  suite() { export TMPDIR="$OUT/tmp.$1" DESK_WINDOWS_GUARD="$OUT/$1.windows"
    case "${kind[$1]}" in
      hook) exec python3 "${file[$1]}" --self-test ;;
      sh) exec "$SH" "${file[$1]}" ;;
      *) exec node "${file[$1]}" ;;
    esac; }
  [ "$jobs" -eq 1 ] || trap '[ -z "$c" ] || { kill "$c" 2>/dev/null; wait "$c"; }; exit 143' TERM
  while :; do
    runs=$((runs + 1))
    if [ "$jobs" -eq 1 ]; then (suite "$1") >"$OUT/$1.out" 2>&1; rc=$?
    else (suite "$1") >"$OUT/$1.out" 2>&1 & c=$!; wait "$c"; rc=$?; c=
    fi
    strays "$1" || break
    windows "$1" || break
    case "${name[$1]}" in test_compare_pass*.sh) break ;; esac; [ $runs -eq 1 ] || break
    why_failed "$OUT/$1.out" "$rc"; [ -n "$why" ] || break
    mv "$OUT/$1.out" "$OUT/$1.out1"; rc1=$rc; cpu_now "$1"; cpu1=$((cpu - cpu0))
  done
  cpu_now "$1"; cpu=$((cpu - cpu0))
  [ -z "$tok" ] || (eval "$jt_env"; exec node "$jt_bin" release "$tok" --pid "$me") >/dev/null
  echo "$rc $((SECONDS - s)) $cpu $runs $rc1 $((cpu - cpu1))" >"$OUT/$1.tmp" && mv "$OUT/$1.tmp" "$OUT/$1.done"; }
# Whole and thousandths of a second for $1 milliseconds.
secs() { printf '%d.%03d' $(($1 / 1000)) $(($1 % 1000)); }
# Output $1's failure, exit $2: why, then the whole output but its ok lines, so whatever the suite said
# about the failure is in the log.
show_failure() { why_failed "$1" "$2"; printf '%s\n' "$why" | grep -v '^failed$'
  grep -vE '^ok|checks passed|^SKIP' "$1"; }
# A failed suite fails the run. One that failed and passed on its retry is named as flaked, with its
# first run's failure printed so it can be fixed; one that failed both runs prints both.
# `took: <s> s` is the suite's own time, both runs when it ran twice, which tests/plan_shards.mjs
# --record reads. A budget is checked against the last run's CPU, so a retry does not double it.
report() { o="$OUT/$1.out"; read -r rc took cpu runs rc1 last <"$OUT/$1.done"
  printf '\n== %s\n' "${lab[$1]}"
  grep -E "checks passed|^SKIP|^warning: " "$o"; checks_in "$o"
  total=$((total + c)); echo "ok: $c"; echo "took: $took s"; echo "cpu: $(secs "$cpu") s"
  cpu_all=$((cpu_all + cpu)); ran="$ran${ran:+,}\"${name[$1]}\""
  [ "${kind[$1]}" = hook ] || { dsec="$dsec${dsec:+,}\"${name[$1]}\":$took"; dcpu="$dcpu${dcpu:+,}\"${name[$1]}\":$(secs "$cpu")"; }
  # A suite with a `(main M)` budget does other work on main, where its CPU was recorded, so it says
  # nothing of the runner's speed.
  [ -n "$(budget_main_of "${file[$1]}")" ] || used="$used ${name[$1]}=$last"
  if [ -n "$budgets" ] && [ "$last" -gt $((bud[$1] * 1000)) ]; then overs="$overs $1=$last"; fi
  why_failed "$o" "$rc"; bad=$why
  if [ "${runs:-1}" -gt 1 ]; then
    if [ -z "$bad" ]; then echo "retried: failed its first run, passed its retry"; flaked="$flaked ${name[$1]}"; fi
    echo "-- first run"; show_failure "$o"1 "$rc1"
    [ -z "$bad" ] || echo "-- retry"
  fi
  [ -z "$bad" ] || show_failure "$o" "$rc"
  if [ -n "$bad" ]; then fail=1; failed="$failed ${name[$1]}"; fi; }
# Each suite over its budget (overs, `<index>=<CPU ms>`), judged once every suite has run, as the
# runner's speed is read from all of them. GitHub keeps a step's first 10 error lines, so the line that
# says only budgets failed comes before each suite's own.
judge_budgets() { local x i last over slack=0 errors="" blown=""
  for x in $overs; do
    i=${x%%=*}; last=${x#*=}
    runner_slack "${name[$i]}" "$used" "$recorded"
    over="${name[$i]} used $(secs "$last") CPU seconds, over its budget of ${bud[$i]}"
    slow="$slow ${name[$i]}=$(secs "$last")/${bud[$i]}"
    [ "$slack" -eq 0 ] || over="$over, on a runner $((slack / 10))% slower than recorded"
    case "$budgets" in
      fail)
        if within_slack "$last" "${bud[$i]}" "$slack"; then echo "::warning::$over: no further over than that, so not a failure"; continue; fi
        errors="$errors::error::$over
"
        case " $failed " in *" ${name[$i]} "*) ;; *) blown="$blown ${name[$i]}" ;; esac ;;
      enforce) echo "::warning::$over (a failure from $BUDGETS_FAIL_FROM)" ;;
      *) echo "::warning::$over" ;;
    esac
  done
  [ "$fail" = 1 ] || [ -z "$blown" ] || echo "::error::only CPU budgets failed:$blown"
  printf '%s' "$errors"
  [ -z "$blown" ] || { fail=1; failed="$failed$blown"; }; }
# Every tests/test_*.sh and tests/test_*.mjs is a suite, run in name order, so adding one needs no
# edit here. Its label is the first `# suite: <label>` (`// suite: <label>` in .mjs) line in its
# first ten lines, or the file name without one. Its CPU budget is the N of its first `# budget: N`
# line there, else BUDGET_MJS or BUDGET_ANY.
BUDGET_MJS=30; BUDGET_ANY=150
suites=$(printf '%s\n' "$T"/test_*.sh "$T"/test_*.mjs | LC_ALL=C sort)
# A filter keeps the named suites only. A name that is no suite fails the run rather than running less.
if [ $# -gt 0 ]; then
  want=""
  for a in "$@"; do
    a=${a##*/}
    case "$a" in test_*.sh|test_*.mjs) ;; *) echo "not a suite: $a (want tests/test_*.sh or tests/test_*.mjs)"; exit 2 ;; esac
    [ -f "$T/$a" ] || { echo "no such suite: tests/$a"; exit 2; }
    want="$want$T/$a
"
  done
  suites=$(printf '%s' "$want" | LC_ALL=C sort -u)
fi
# Suites that are not a tests/test_* file.
[ $hook = 0 ] || add "attribution hook self-test" hook "$T/../hooks/deny-ai-attribution.py" hooks/deny-ai-attribution.py $BUDGET_ANY
while IFS= read -r f; do
  [ -f "$f" ] || continue  # a glob that matched nothing
  label=$(head -n 10 "$f" | grep -m 1 -E '^(#|//) suite: '); label=${label#* suite: }
  [ -n "$label" ] || label=${f##*/}
  b=$(budget_of "$f")
  case "$f" in
    *.sh) add "$label" sh "$f" "${f##*/}" "$((10#${b:-$BUDGET_ANY}))" ;;
    *) add "$label" mjs "$f" "${f##*/}" "$((10#${b:-$BUDGET_MJS}))" ;;
  esac
done <<EOF
$suites
EOF
# The order suites start in, ord[]: name order with -j 1, otherwise the order plan_shards.mjs plans
# CI's shards in (the longest recorded in suite_durations.json first), or name order if it cannot say.
# It is named by its physical path: it runs its CLI only when argv[1] is its own resolved path.
name_order() { i=0; while [ $i -lt $n ]; do ord[i]=$i; i=$((i + 1)); done; }
name_order
if [ "$jobs" -gt 1 ] && [ $n -gt 1 ]; then
  k=0; TP=$(cd "$T" && pwd -P)
  while IFS= read -r s; do
    i=0; while [ $i -lt $n ] && [ "${name[$i]}" != "$s" ]; do i=$((i + 1)); done
    [ $i -lt $n ] && { ord[k]=$i; k=$((k + 1)); }
  done <<EOF
$(node "$TP/plan_shards.mjs" --order "${name[@]}" 2>/dev/null)
EOF
  [ $k -eq $n ] || name_order
fi
# Up to $jobs suites run at once, each in its own temporary HOME and directories (the suites' own
# mktemp), and each is reported once it and every suite before it in name order have finished. With
# -j 1 each runs in the foreground, one after another. $live holds the started suites not yet done.
started=0; shown=0; live=""; said=" "
heard=$SECONDS
# A one-line mark `done <suite> <seconds>s` for each suite as it finishes, whatever its place in name
# order, so a run cut off part way still shows which suites finished. The reports follow in name order.
say_done() { for k in $live; do
    [ -f "$OUT/$k.done" ] || continue
    case "$said" in *" $k "*) continue ;; esac
    said="$said$k "; read -r _ dsecs _ <"$OUT/$k.done"; echo "done ${name[$k]} ${dsecs}s"; heard=$SECONDS
  done; }
# After $quiet seconds with no line printed, a `still running <suite> <secs>s` line for each suite in
# $live without a done file, its seconds counted from its start.
say_still() { [ $((SECONDS - heard)) -ge "$quiet" ] || return 0; heard=$SECONDS
  for k in $live; do [ -f "$OUT/$k.done" ] || echo "still running ${name[$k]} $((SECONDS - began[k]))s"; done; }
while [ $shown -lt $n ]; do
  if [ -f "$OUT/$shown.done" ]; then say_done; report $shown; shown=$((shown + 1)); continue; fi
  say_done; still=""; running=0
  # A suite leaves $live once it is done and its line is printed: one that finished since say_done ran
  # stays for the next pass.
  for k in $live; do
    if [ ! -f "$OUT/$k.done" ]; then still="$still $k"; running=$((running + 1))
    else case "$said" in *" $k "*) ;; *) still="$still $k" ;; esac; fi
  done
  live=$still
  if [ $running -lt "$jobs" ] && [ $started -lt $n ]; then
    i=${ord[$started]}
    began[i]=$SECONDS
    if [ "$jobs" -eq 1 ]; then (job "$i"); else job "$i" & pids="$pids $!"; fi
    live="$live $i"; started=$((started + 1)); continue
  fi
  say_still; sleep 0.2
done
wait; pids=""
wall=$((SECONDS - start))
[ -z "$overs" ] || { echo; judge_budgets; }
# $1 as a JSON string, or null when it is empty.
jstr() { local s=$1; [ -n "$s" ] || { printf null; return; }; s=${s//\\/\\\\}; s=${s//\"/\\\"}; printf '"%s"' "$s"; }
[ -z "$runs_log" ] || ( mkdir -p "$(dirname "$runs_log")" && printf '{"date":"%s","suites":[%s],"jobs":%d,"wall_s":%d,"cpu_s":%s,"load":%s,"scope":%s,"reason":%s,"worktree":%s,"lock":%s,"wait_s":%s,"left_for_ci":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ran" "$jobs" "$wall" "$(secs "$cpu_all")" "$load" \
  "$(jstr "$rec_scope")" "$(jstr "$rec_reason")" "$(jstr "$rec_tree")" "$(jstr "$rec_lock")" "$rec_waited" "$rec_left" >>"$runs_log" ) 2>/dev/null
[ -z "$durations_out" ] || printf '{"seconds":{%s},"cpu":{%s}}\n' "$dsec" "$dcpu" >"$durations_out"
# The last lines name each suite that flaked (failed, then passed its retry), each over its CPU budget
# (as <suite>=<CPU seconds>/<budget>) and each that failed, by file, for the CI shard that ran them to
# report.
[ -z "$flaked" ] || { echo; echo "flaked:$flaked"; }
[ -z "$slow" ] || { echo; echo "over budget:$slow"; }
[ "$fail" = 0 ] && { echo; echo "all passed: $total checks"; } || { echo; echo "FAILURES above ($total checks passed)"; echo "failed suites:$failed"; }
exit $fail
