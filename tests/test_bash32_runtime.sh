#!/usr/bin/env bash
# suite: bash 3.2 at run time (a script using a bash 4 feature fails under bash 3.2, naming itself)
# layer: L2
# tests/fixtures/bash32-runtime.sh, which parses under bash 3.2 but declares an associative array, run
# by the bash running this suite: under bash 4+ it runs, so the fixture is sound; under 3.2 (tests.yml's
# bash 3.2 shards, macOS's /bin/bash) it fails, and its error names the script.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }
fx="$S/fixtures/bash32-runtime.sh"
echo "bash $BASH_VERSION ($BASH)"
out=$("$BASH" -n "$fx" 2>&1); rc=$?
check "the fixture parses" '[ $rc -eq 0 ]'
out=$("$BASH" "$fx" 2>&1); rc=$?
if [ "${BASH_VERSINFO[0]}" -ge 4 ]; then
  check "bash ${BASH_VERSINFO[0]}: the fixture runs" '[ $rc -eq 0 ] && [ "$out" = "ran: 1" ]'
else
  check "bash 3.2: the fixture fails at its bash 4 line, naming the script" \
    '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "bash32-runtime.sh: line 4: declare: -A: invalid option" && ! printf "%s\n" "$out" | grep -q "^ran:"'
fi
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
