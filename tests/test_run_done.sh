#!/usr/bin/env bash
# suite: run.sh prints a done line as each suite finishes, before the reports in name order
# layer: L2
# DS-1338. A copy of run.sh in a scratch repo runs fixture suites: a slow one first in name order and
# fast ones after it, so a done line for a later suite must come before the slow one's report. A run
# killed part way still shows a done line for every suite that finished.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-run-done.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME"; export TEST_RUNS_LOG=
PASS=0; FAIL=0
check(){ if [ -n "${2:-}" ] && eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

R="$T/repo/tests"; mkdir -p "$R/lib" "$T/repo/desk/bin"
for f in run.sh suite_env.sh plan_shards.mjs scope_sections.mjs; do cat "$S/$f" > "$R/$f"; done
for f in stray_drivers.sh automount_path.sh; do cat "$S/lib/$f" > "$R/lib/$f"; done
for f in quantile.mjs untracked.mjs import-closure.mjs; do cat "$S/../desk/bin/$f" > "$T/repo/desk/bin/$f"; done
printf 'sleep 2; echo "ok slow"\n' > "$R/test_a_slow.sh"
printf 'echo "ok quick"\n' > "$R/test_b_quick.sh"
printf 'echo "ok quicker"\n' > "$R/test_c_quicker.sh"
printf ': > "$STARTED"; exec sleep 30\n' > "$R/test_d_hang.sh"
printf 'sleep 5; echo "ok slower"\n' > "$R/test_e_slower.sh"

for J in 1 2; do
  out=$(bash "$R/run.sh" --no-hook-test -j "$J" test_a_slow.sh test_b_quick.sh test_c_quicker.sh 2>&1); rc=$?
  lines=$(printf '%s\n' "$out" | grep -nE '^(done |== )' | cut -d: -f2- | sed -E 's/ [0-9]+s$/ Ns/' | tr '\n' '|')
  check "AC1 -j $J each suite prints 'done <suite> <secs>s'" \
    '[ $rc -eq 0 ] && [ "$(printf "%s\n" "$out" | grep -cE "^done test_(a_slow|b_quick|c_quicker)\.sh [0-9]+s$")" = 3 ]'
  check "AC4 -j $J the reports are the same blocks in name order" \
    '[ "$(printf "%s\n" "$out" | grep "^== " | tr "\n" " ")" = "== test_a_slow.sh == test_b_quick.sh == test_c_quicker.sh " ] && printf "%s\n" "$out" | grep -qx "all passed: 3 checks"'
  if [ "$J" -eq 2 ]; then
    check "AC1 -j 2 a quick suite's done line comes before the slow suite's report, first in name order" \
      'case "$lines" in *"done test_b_quick.sh Ns|"*"== test_a_slow.sh|"*) true ;; *) false ;; esac'
  fi
done

# AC2: a run killed while test_d_hang.sh runs: the suites that finished show done, the hung one does not.
export STARTED="$T/started"; rm -f "$STARTED"
bash "$R/run.sh" --no-hook-test -j 3 test_b_quick.sh test_c_quicker.sh test_d_hang.sh >"$T/killed.out" 2>&1 & bg=$!
i=0; while [ ! -e "$STARTED" ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i + 1)); done
i=0; while [ "$(grep -cE '^done test_(b_quick|c_quicker)\.sh ' "$T/killed.out")" -lt 2 ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
kill -TERM "$bg" 2>/dev/null; wait "$bg" 2>/dev/null
out=$(cat "$T/killed.out")
check "AC2 a run killed part way: every suite that finished has a done line, the hung one has none" \
  '[ -e "$STARTED" ] && printf "%s\n" "$out" | grep -qE "^done test_b_quick.sh [0-9]+s$" && printf "%s\n" "$out" | grep -qE "^done test_c_quicker.sh [0-9]+s$" && ! printf "%s\n" "$out" | grep -q "^done test_d_hang.sh"'

# AC5 (DS-1457): a suite still going after DESK_STILL_RUNNING_AFTER quiet seconds is named by a
# `still running` line before the run ends, and a suite is not once its done line is out.
out=$(DESK_STILL_RUNNING_AFTER=1 bash "$R/run.sh" --no-hook-test -j 2 test_b_quick.sh test_e_slower.sh 2>&1); rc=$?
check "AC5 a suite running past the quiet limit gets 'still running <suite> <secs>s' before its done line" \
  '[ $rc -eq 0 ] && case "$(printf "%s\n" "$out" | grep -E "^(still running|done) " | tr "\n" "|")" in *"still running test_e_slower.sh "[0-9]*"s|"*"done test_e_slower.sh "*) true ;; *) false ;; esac'
check "AC5 a suite is never named as still running after its done line" \
  '! printf "%s\n" "$out" | sed -n "/^done test_b_quick.sh /,\$p" | grep -q "^still running test_b_quick.sh"'

echo "run done: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
