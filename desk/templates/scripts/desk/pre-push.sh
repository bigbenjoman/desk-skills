#!/usr/bin/env bash
# Runs the repo's desk config §4 "Pre-push checks", in order, on the commit being pushed. Called by
# .githooks/pre-push with git's arguments (<remote> <url>) and stdin (one
# "<local ref> <local sha> <remote ref> <remote sha>" line per ref).
#
# - No desk install, no repo config, or the row unset, TODO or `none`: pushes as if there were no hook.
# - Tags, deletes, and refs with no commit outside the remote-tracking refs are never checked. Any
#   other ref must be HEAD with a clean tracked tree, because the checks run on the working tree.
# - An item equal to a §4 Typecheck, Lint or Unit tests item, a Lint item with arguments added, or
#   any item naming `typecheck` (a filtered typecheck is as heavy as the full one), takes the
#   box-wide test lock (with-lock.sh, the
#   memory guard), waiting at most the machine profile's pre-push-lock-timeout-s (60 without one);
#   past that it is skipped with a warning, since CI runs it anyway. Run inside that lock already
#   (`with-lock.sh tsc -- bash scripts/desk/pre-push.sh --head`), it runs every item in place.
# - A failing check stops the push with its command and output. `git push --no-verify` skips the
#   hook; CI stays the control.
# - `--head` checks HEAD without a push (desk-pr runs it before pushing, hook or no hook). A run where
#   every check passed records HEAD, so the hook on the push that follows does not run them twice.
set -uo pipefail
DESK_HOME="${DESK_HOME:-$HOME/.claude/desk}"
ENV_MJS="$DESK_HOME/bin/desk-env-cli.mjs"
# A release from before desk-env-cli.mjs (current after a rollback) has the command line in desk-env.mjs.
[ -f "$ENV_MJS" ] || ENV_MJS="$DESK_HOME/bin/desk-env.mjs"
WITH_LOCK="$DESK_HOME/bin/with-lock.sh"
say() { echo "pre-push: $*" >&2; }

refs=""
if [ "${1:-}" = --head ]; then
  refs="HEAD=$(git rev-parse HEAD)" || exit 1
else
  while read -r lref lsha _; do
    [ -n "${lsha:-}" ] || continue
    case "$lsha" in *[!0]*) ;; *) continue ;; esac   # all zeros: a delete
    case "$lref" in refs/tags/*) continue ;; esac
    # Nothing outside the remote-tracking refs: the remote already has every commit, so nothing to check.
    new="$(git rev-list -n1 "$lsha" --not --remotes 2>/dev/null)" || new=unknown
    [ -n "$new" ] || continue
    refs="$refs $lref=$lsha"
  done
fi
[ -n "$refs" ] || exit 0

command -v node >/dev/null 2>&1 && [ -f "$ENV_MJS" ] || exit 0
top="$(git rev-parse --show-toplevel)" || exit 0
cd "$top" || exit 0
checks="$(node "$ENV_MJS" cmds pre-push-checks 2>/dev/null)"; rc=$?
case "$rc" in
  0) [ -n "$checks" ] || exit 0 ;;   # none
  3) exit 0 ;;                       # unset, TODO, or no repo config
  *) say "could not read config §4 Pre-push checks (desk-env exit $rc); pushing unchecked"; exit 0 ;;
esac

head="$(git rev-parse HEAD)"
for pair in $refs; do
  sha="${pair##*=}"
  [ "$sha" = "$head" ] && continue
  say "${pair%=*} is at ${sha:0:12}, not HEAD (${head:0:12}). The checks run on the working tree, so"
  say "check it out and push from there, or push with --no-verify."
  exit 1
done
if ! git diff --quiet HEAD --; then
  say "tracked files differ from HEAD, so the checks would not be checking the pushed commit."
  say "Commit or set the changes aside, or push with --no-verify."
  exit 1
fi

# The commit and the row a full pass ran on. A changed row, or any new commit, runs them again.
stamp="$(git rev-parse --git-path desk-pre-push-passed)"
key="$head $(printf '%s' "$checks" | git hash-object --stdin)"
if [ "$(cat "$stamp" 2>/dev/null)" = "$key" ]; then
  say "checks already passed on ${head:0:12}; not running them again"
  exit 0
fi

typecheck="$(node "$ENV_MJS" cmds typecheck-cmd 2>/dev/null)"
lint="$(node "$ENV_MJS" cmds lint-cmd 2>/dev/null)"
unit="$(node "$ENV_MJS" cmds test-cmd 2>/dev/null)"
wait_s="$(node "$ENV_MJS" machine get pre-push-lock-timeout-s 2>/dev/null)"
case "$wait_s" in ''|*[!0-9]*) wait_s=60 ;; esac
# A Lint item with arguments added (`pnpm lint --max-warnings 0`), or one such an item extends, in the
# same directory: a targeted lint is as heavy as the whole row.
near_lint() {
  local l
  while IFS= read -r l; do
    [ -n "$l" ] || continue
    case "$1" in "$l "*) return 0 ;; esac
    case "$l" in "$1 "*) return 0 ;; esac
  done <<< "$lint"
  return 1
}
lock_for() {
  if grep -qxF -- "$1" <<< "$typecheck"$'\n'"$lint"; then echo tsc
  elif grep -qxF -- "$1" <<< "$unit"; then echo test
  elif near_lint "$1"; then echo tsc
  else case "${1#*$'\t'}" in *typecheck*) echo tsc ;; *) echo nolock ;; esac; fi
}

out="$(mktemp "${TMPDIR:-/tmp}/desk-pre-push.XXXXXX")" || exit 1
trap 'rm -f "$out"' EXIT
began=$(date +%s)
skipped=0
while IFS=$'\t' read -r dir cmd <&3; do
  [ -n "${cmd:-}" ] || continue
  lock="$(lock_for "$dir"$'\t'"$cmd")"
  # Run under `with-lock.sh tsc` (or test), the script already holds the slot its items would wait for.
  case "${DESK_LOCK_HELD:-}" in tsc|test) lock=nolock ;; esac
  where=""; [ "$dir" = . ] || where=" (in $dir)"
  start=$(date +%s)
  if [ "$lock" = nolock ]; then
    (cd "$dir" && bash -c "$cmd") >"$out" 2>&1 </dev/null; rc=$?
  elif [ -f "$WITH_LOCK" ]; then
    bash "$WITH_LOCK" "$lock" --timeout "$wait_s" --cwd "$dir" -- bash -c "$cmd" >"$out" 2>&1 </dev/null; rc=$?
  else
    say "skip  $cmd$where: with-lock.sh is not installed, so it cannot take the test lock; CI will run it"
    skipped=1; continue
  fi
  secs=$(( $(date +%s) - start ))
  if [ "$rc" = 75 ] && [ "$lock" != nolock ] && grep -q '^with-lock.sh: gave up waiting' "$out"; then
    say "skip  $cmd$where: the box-wide test lock stayed busy for ${wait_s}s; CI will run it"
    skipped=1; continue
  fi
  if [ "$rc" -ne 0 ]; then
    say "FAIL  $cmd$where (${secs}s, exit $rc)"
    cat "$out" >&2
    say "push stopped. Fix it and push again, or push with --no-verify (CI still runs every check)."
    exit 1
  fi
  say "ok    $cmd$where (${secs}s)"
done 3<<< "$checks"
say "checks passed in $(( $(date +%s) - began ))s"
[ "$skipped" = 0 ] && { printf '%s\n' "$key" > "$stamp"; } 2>/dev/null
exit 0
