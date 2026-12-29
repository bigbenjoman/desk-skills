#!/usr/bin/env bash
# DS-763 AC4, one part of it: the real pass shell suites replayed against the same tree list nothing,
# as whatever differs between two runs of one tree is noise. tests/test_compare_pass_full_<k>.sh runs
# part k of the n parts here: the whole replay takes over 6000 CPU seconds on main's 4-CPU runners,
# past one shard's 40 minutes, so each part has a shard of its own (tests.yml --alone). Alone there, a part
# has no other suite for run.sh to judge the runner's speed by, so its main budget holds a slow runner's CPU.
#   bash tests/compare_pass_full.sh <k> <n>
# The suites are split by size, largest first, each into the part with the least so far, so the parts
# take about as long as each other and every suite is in exactly one, which every run checks.
# Like the smoke replay in test_compare_pass.sh, the whole replay runs only on a main push (a push,
# schedule or workflow_dispatch event in GitHub Actions), or where PASS_CMP_FULL=1 opts in. A pull
# request, a local run, and a run PASS_CMP_FULL=0 opts out (the macOS lane) say SKIP and pass.
# Written for bash 3.2 as well as 4+.
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"
k=${1:-}; n=${2:-}
case "$k$n" in ''|*[!0-9]*) echo "usage: bash tests/compare_pass_full.sh <part> <parts>" >&2; exit 2 ;; esac
[ "$k" -ge 1 ] && [ "$k" -le "$n" ] || { echo "compare_pass_full: part $k is not one of 1..$n" >&2; exit 2; }
# part <k>: the suites of part k, one a line.
part(){ for f in "$SRC"/tests/test_pass*.sh; do [ -f "$f" ] && printf '%s %s\n' "$(wc -c < "$f" | tr -d ' ')" "${f##*/}"; done \
    | sort -k1,1nr -k2,2 | awk -v k="$1" -v n="$n" '
      { m = 1; for (i = 2; i <= n; i++) if (load[i] < load[m]) m = i; load[m] += $1; if (m == k) print $2 }'; }
# Every run, skipped or not: the n parts together hold every pass suite once, and this part holds one.
every=$(for f in "$SRC"/tests/test_pass*.sh; do [ -f "$f" ] && echo "${f##*/}"; done | sort)
parted=$(i=1; while [ "$i" -le "$n" ]; do part "$i"; i=$((i + 1)); done | sort)
mine=()
while IFS= read -r s; do [ -n "$s" ] && mine+=("$s"); done < <(part "$k")
if [ -n "$every" ] && [ "$parted" = "$every" ] && [ ${#mine[@]} -gt 0 ]; then
  echo "ok   the $n parts hold every pass suite once, and part $k holds ${#mine[@]}: ${mine[*]}"; P=1; F=0
else
  echo "FAIL the $n parts hold every pass suite once, and part $k holds one"; echo "0 checks passed, 1 failed"; exit 1
fi
full=
if [ "${PASS_CMP_FULL:-}" = 1 ]; then full=1
elif [ "${PASS_CMP_FULL:-}" = 0 ]; then full=
elif [ -n "${GITHUB_ACTIONS:-}" ]; then case "${GITHUB_EVENT_NAME:-}" in push|schedule|workflow_dispatch) full=1 ;; esac; fi
if [ -z "$full" ]; then
  if [ "${PASS_CMP_FULL:-}" = 0 ]; then why="PASS_CMP_FULL=0 opts this run out"
  elif [ -n "${GITHUB_ACTIONS:-}" ]; then why="this run is a pull request"; else why="this is a local run"; fi
  echo "SKIP DS-763 AC4 the pass shell suites of part $k of $n against the same tree: $why (Linux main pushes replay them; PASS_CMP_FULL=1 opts a run in)"
  echo "$P checks passed, $F failed"
  exit 0
fi
T="$(mktemp -d "${TMPDIR:-/tmp}/test-compare-full.XXXXXX")"; trap 'rm -rf "$T"' EXIT
# The replay never touches the real cache: the trees are directories, which are never cached.
export XDG_CACHE_HOME="$T/cache"
args=(); for s in "${mine[@]}"; do args+=(--suite "$s"); done
# At most half as many replays again as CPUs at once: with every suite at once each run stretches several
# times over, its wall-clock windows fall differently on the two trees, and each suite that then differs is
# replayed again on both, which can double the part's CPU.
if [ -z "${PASS_CMP_JOBS:-}" ]; then
  cpus=$(getconf _NPROCESSORS_ONLN 2>/dev/null); case "$cpus" in ''|*[!0-9]*|0) cpus=4 ;; esac
  export PASS_CMP_JOBS=$(((cpus * 3 + 1) / 2))
fi
out=$(bash "$S/compare_pass.sh" "${args[@]}" "$SRC" "$SRC" 2>"$T/err"); rc=$?
if [ $rc = 0 ] && echo "$out" | grep -qE "^compare_pass: [0-9]{3,} pass run\(s\) compared, 0 differ, 0 not compared(, [0-9]+ flaked .*)?$"; then
  echo "ok   DS-763 AC4 the pass shell suites of part $k of $n against the same tree list nothing"
  # What flaked is printed in the suite's own output, so a passing run still shows it. Its lines quote
  # the pass's own output (`FAILED   S-5`), and tests/run.sh fails a suite whose output holds FAIL
  # anywhere, so each FAIL in them is printed as `fail`.
  # tests/run.sh prints only a passing suite's `warning: ` lines, so one names the suites replayed again.
  sed -n 's/^compare_pass: \(.*\) listed differences, so replaying them once more on both trees$/warning: replayed again, as the first replay differed: \1/p' "$T/err"
  if echo "$out" | grep -q "^flaked "; then echo "$out" | grep -A 40 "^flaked " | sed 's/FAIL/fail/g; s/^/     flaked: /'; fi
  echo "$((P + 1)) checks passed, $F failed"
else
  echo "FAIL DS-763 AC4 the pass shell suites of part $k of $n against the same tree list nothing"
  echo "     out: $out"
  echo "$P checks passed, $((F + 1)) failed"
  exit 1
fi
