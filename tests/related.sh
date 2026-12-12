#!/usr/bin/env bash
# Runs the tests/run.sh suites this branch's change reaches: tests/scope_sections.mjs decides them
# from the change against the merge base with origin/<default branch> (desk-env's, else main),
# committed, staged, unstaged and untracked, with the same rules CI's pull request plan uses. When it
# cannot decide, every suite runs. The suites run as many at once as run.sh runs without -j, or
# DESK_TEST_JOBS at once where that is set. One plain command, so a desk worker's allow-list can name
# it as §4 Related tests.
#   bash tests/related.sh
# It decides its scope, then takes a test slot before any suite runs (with-lock.sh test: the installed
# one, else this repo's), so it never runs beside the slots' holders: it runs this worktree's suites
# once it holds one, and while it waits the wrapper says on whom. A run whose suites' recorded seconds
# (suite_durations.json) total 300 or less asks as a small run (DESK_LIGHT_SMALL=1), which with-lock.sh
# light may put in its express lane. It waits up to DESK_RELATED_WAIT seconds (an hour by default), then
# exits with the wrapper's 75 having run nothing. A run already in a slot (with-lock.sh exports
# DESK_LOCK_HELD to its command) takes no second one. With no with-lock.sh to find, as in CI, it runs
# with no slot.
# An end-to-end (L3) suite the change reaches only through imports, not claiming a changed file
# directly, is not run here but named as left for CI, which runs it before merge (scope_sections.mjs
# --l3-direct). A change to a desk/bin/ .mjs module that only edits or adds named functions and
# constants runs the suites reaching those names, and the scope line names them (--by-name); CI does not
# narrow it. run.sh's record of the run carries the scope it chose (full or changed), why, and how
# many suites it left for CI.
# With config §4 Large related runs at `ci` (desk-env get related-large-runs; `local` when unset), a large
# run, every suite included, takes only what fits LARGE_S recorded seconds, the suites nearest the change
# first (tests/related_pick.mjs), and names the rest as left for CI. A scope that could not be decided
# still runs every suite.
#   bash tests/related.sh --plan
# runs no suite and takes no slot: it prints reach= (the suites the change reaches, the ones it would leave
# for CI included), total= (every suite), reason= and local= (the suites whose covers: line names a changed
# file, and the ones the branch changed). desk-env test-scope reads it. It exits 1 when it cannot decide.
set -u
plan=""
[ "${1:-}" != --plan ] || plan=1
T="$(cd "$(dirname "$0")" && pwd)"
SH="${BASH:-bash}"
root="$(cd "$T/.." && pwd -P)"
wl="${HOME:-}/.claude/desk/bin/with-lock.sh"
[ -f "$wl" ] || wl="$root/desk/bin/with-lock.sh"
# A run called through a with-lock.sh that does not export DESK_LOCK_HELD yet is still seen inside its
# slot (a holder file or lease names it, or a flock(1) on the lock runs it), so it does not wait behind
# itself. This repo's slot-lease.mjs asks, else the one beside the wrapper.
lease="$root/desk/bin/slot-lease.mjs"
[ -f "$lease" ] || lease="$(dirname "$wl")/slot-lease.mjs"
in_slot=""
{ [ -n "${DESK_LOCK_HELD:-}" ] || node "$lease" in-slot "$$" 2>/dev/null; } && in_slot=1
wait_s="${DESK_RELATED_WAIT:-3600}"
if [ -z "$in_slot" ] && [ -f "$wl" ]; then
  case "$wait_s" in ''|*[!0-9]*) echo "related: DESK_RELATED_WAIT wants a whole number of seconds, not '$wait_s'" >&2; exit 2 ;; esac
fi
jobs=()
[ -z "${DESK_TEST_JOBS:-}" ] || jobs=(-j "$DESK_TEST_JOBS")
base="origin/$(desk-env get default-branch 2>/dev/null || echo main)"
# The scope run.sh records for the run (full or changed), why, and how many suites it left for CI.
export DESK_RUN_SCOPE=full DESK_RUN_REASON='' DESK_RUN_LEFT_FOR_CI=0
# The scope is decided before any slot is taken, so the slot is asked for knowing the run's size.
# suites stays empty for a full scope: run.sh with no names runs every suite.
suites=""; picked=""; changed=""; direct=""
every(){ echo "related: $1, so every suite runs" >&2; DESK_RUN_REASON=$1; }
OUT="$(mktemp "${TMPDIR:-/tmp}/desk-related.XXXXXX")" || exit 1
trap 'rm -f "$OUT"' EXIT
if ! git merge-base "$base" HEAD >/dev/null 2>&1; then every "no merge base with $base"
elif ! GITHUB_OUTPUT="$OUT" node "$T/scope_sections.mjs" --base "$base" --worktree --l3-direct --by-name --github-output >/dev/null; then
  every "scope_sections.mjs failed against $base"
else
  scope=$(grep -m 1 '^scope=' "$OUT"); scope=${scope#scope=}
  reason=$(grep -m 1 '^reason=' "$OUT"); reason=${reason#reason=}
  picked=$(grep -m 1 '^suites=' "$OUT"); picked=${picked#suites=}
  ci=$(grep -m 1 '^ci=' "$OUT"); ci=${ci#ci=}
  narrowed=$(grep -m 1 '^narrowed=' "$OUT"); narrowed=${narrowed#narrowed=}
  unclaimed=$(grep -m 1 '^unclaimed=' "$OUT"); unclaimed=${unclaimed#unclaimed=}
  changed=$(grep -m 1 '^changed=' "$OUT"); changed=${changed#changed=}
  direct=$(grep -m 1 '^direct=' "$OUT"); direct=${direct#direct=}
  DESK_RUN_REASON=${reason:-no reason given}
  # A changed file no suite claims: only the always-run checks cover it, so it wants a suite of its own.
  [ -z "$unclaimed" ] || echo "related: no suite claims $unclaimed, so only the always-run checks cover it"
  if [ "$scope" = full ] || [ -z "$picked" ]; then
    echo "related: scope ${scope:-unknown} against $base (${reason:-no reason given}), so every suite runs"
  else
    DESK_RUN_SCOPE=changed suites=$picked
    echo "related: scope $scope against $base: $suites${narrowed:+ (narrowed on the changed names in $narrowed)}"
    # End-to-end (L3) suites the change reaches only through imports: CI runs them before merge, not this.
    if [ -n "$ci" ]; then
      # shellcheck disable=SC2086
      set -- $ci; DESK_RUN_LEFT_FOR_CI=$#
      echo "related: left for CI, as the change reaches these L3 suites only through imports: $ci"
    fi
  fi
fi
if [ -n "$plan" ]; then
  [ -n "$picked" ] || exit 1
  total=0
  for f in "$T"/test_*.sh "$T"/test_*.mjs; do [ ! -f "$f" ] || total=$((total + 1)); done
  covers=$(grep -m 1 '^covers=' "$OUT"); covers=${covers#covers=}
  near=""
  for s in $changed $covers; do
    case " $near " in *" $s "*) ;; *) [ ! -f "$T/$s" ] || near="${near:+$near }$s" ;; esac
  done
  # shellcheck disable=SC2086
  if [ "$scope" = full ]; then reach=$total; else set -- $picked $ci; reach=$#; fi
  printf 'reach=%s\ntotal=%s\nreason=%s\nlocal=%s\n' "$reach" "$total" "$DESK_RUN_REASON" "$near"
  exit 0
fi
# A run is small when its suites' seconds in suite_durations.json total SMALL_S or less. Every suite,
# or a suite with no recorded seconds, is large. A small run tells with-lock.sh so (DESK_LIGHT_SMALL),
# which lets it take the light lock's express lane where the machine profile turns that on.
SMALL_S=300
small=""
if [ -n "$suites" ]; then
  # shellcheck disable=SC2086
  size=$(node -e '
    let s = {};
    try { s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).seconds || {}; } catch { /* none recorded */ }
    const [max, ...names] = process.argv.slice(2), has = (n) => Number.isFinite(s[n]);
    const missing = names.find((n) => !has(n)), total = names.reduce((t, n) => t + (has(n) ? s[n] : 0), 0);
    console.log(missing ? `large ${missing} has no recorded duration` : `${total <= Number(max) ? "small" : "large"} ${total}s of recorded suite time`);
  ' "$T/suite_durations.json" "$SMALL_S" $suites 2>/dev/null) || size="large its suites could not be sized"
  [ -n "$size" ] || size="large its suites could not be sized"
  [ "${size%% *}" = small ] && small=1
  echo "related: a ${size%% *} run (${size#* }, small at ${SMALL_S}s or less)"
fi
LARGE_S=600
if [ -z "$small" ] && [ -n "$picked" ] && [ "$(desk-env get related-large-runs 2>/dev/null | tr '[:upper:]' '[:lower:]')" = ci ]; then
  # Every suite means those on disk, as run.sh finds them: git's list lacks a new untracked one and still
  # has one deleted but not staged.
  if [ -z "$suites" ]; then
    picked=""
    for f in "$T"/test_*.sh "$T"/test_*.mjs; do [ ! -f "$f" ] || picked="$picked ${f##*/}"; done
  fi
  # shellcheck disable=SC2086
  if fit=$(node "$T/related_pick.mjs" "$T/suite_durations.json" "$LARGE_S" --suites $picked --changed $changed --direct $direct); then
    left=${fit#*left=}; fit=${fit%%$'\n'*}; fit=${fit#run=}
    if [ -n "$fit" ] && [ -n "$left" ]; then
      # shellcheck disable=SC2086
      set -- $left
      DESK_RUN_SCOPE=changed suites=$fit; DESK_RUN_LEFT_FOR_CI=$((DESK_RUN_LEFT_FOR_CI + $#))
      DESK_RUN_REASON="$DESK_RUN_REASON; $# left for CI as the run is large"
      echo "related: running $suites"
      echo "related: left for CI, as this run is large and stops at ${LARGE_S}s of recorded suite time: $left"
    fi
  else echo "related: related_pick.mjs failed, so nothing more is left for CI" >&2
  fi
fi
# Suite names never hold spaces, so the word split is the list.
# shellcheck disable=SC2206
args=(${jobs[@]+"${jobs[@]}"} $suites)
if [ -z "$in_slot" ]; then
  if [ -f "$wl" ]; then
    echo "related: taking a test slot first, waiting up to ${wait_s}s for one"
    # DESK_LOCK_HELD set here too, so run.sh's own calls never wait behind this slot.
    (cd "$root" && DESK_LIGHT_SMALL="$small" "$SH" "$wl" test --timeout "$wait_s" -- env DESK_LOCK_HELD=test "$SH" "$T/run.sh" ${args[@]+"${args[@]}"})
    rc=$?
    # The suites' own runs exit 0, 1 or 2 (run.sh), so 75 is the wrapper giving up before any ran.
    [ "$rc" -eq 75 ] && echo "related: timed out after ${wait_s}s waiting for a test slot, so no suite ran"
    exit "$rc"
  fi
  echo "related: no with-lock.sh found, so the suites run without a test slot"
fi
"$SH" "$T/run.sh" ${args[@]+"${args[@]}"}
