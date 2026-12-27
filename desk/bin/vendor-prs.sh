#!/usr/bin/env bash
# desk-update's vendor PRs. Every run upgrades the skills the user picks from origin/main's pins, so a
# new vendor PR supersedes an older open one when every pin the older one moves is either upgraded by
# this run (upstream's newest, so the same or newer) or already pinned on main at exactly the older
# one's pin. One moving a pin this run left alone and main has elsewhere, or not at all, stays open.
#   vendor-prs.sh free <checkout> <owner/name> <branch>
#       exit 0: <branch> is neither in the checkout nor on origin, so it can be cut; 1: it exists,
#       named with where and any open PR from it; 2: origin could not be read
#   vendor-prs.sh same <checkout> <branch>
#       exit 0: <branch>'s vendor/ equals origin/main's, so there is nothing to open; 1: it differs
#   vendor-prs.sh open <checkout> <owner/name> <branch> <title> <body>
#       opens the PR from <branch> into main, then closes each other open chore/vendor-* PR from this
#       repo that it supersedes, with a comment naming it, and deletes its branch; prints `kept #<n>`
#       for one it does not. Exits 3, opening nothing, when `same` holds; 1 when the PR does not
#       open, closing nothing; 4 when an older PR could not be read or closed.
set -uo pipefail
PREFIX=chore/vendor-

same(){ git -C "$1" diff --quiet origin/main "$2" -- vendor/; }
usage(){ echo "usage: vendor-prs.sh free <checkout> <owner/name> <branch> | same <checkout> <branch> | open <checkout> <owner/name> <branch> <title> <body>" >&2; exit 2; }

# Each run_<word> below is a subcommand, given the whole command line (the end of this file runs it).
run_free(){
    [ "$#" = 4 ] || { echo "usage: vendor-prs.sh free <checkout> <owner/name> <branch>" >&2; exit 2; }
    D="$2"; REPO="$3"; BRANCH="$4"; where=""
    git -C "$D" show-ref --verify --quiet "refs/heads/$BRANCH" && where="in the checkout"
    git -C "$D" ls-remote --exit-code --heads origin "refs/heads/$BRANCH" >/dev/null </dev/null; rc=$?
    case "$rc" in
      0) where="${where:+$where and }on origin" ;;
      2) ;;
      *) echo "vendor-prs.sh: could not read origin's branches in $D" >&2; exit 2 ;;
    esac
    [ -n "$where" ] || exit 0
    if prs=$(gh pr list --repo "$REPO" --state open --limit 200 --json number,headRefName,isCrossRepository </dev/null \
      | jq -r --arg b "$BRANCH" '[.[] | select(.headRefName == $b and (.isCrossRepository | not)) | "#\(.number)"] | join(", ")'); then
      pr="open PR: ${prs:-none}"
    else pr="its open PRs could not be read"; fi
    echo "$BRANCH exists $where ($pr): upgrade nothing until it is merged, closed or deleted"
    exit 1
}
run_same(){
    [ "$#" = 3 ] || { echo "usage: vendor-prs.sh same <checkout> <branch>" >&2; exit 2; }
    same "$2" "$3"; rc=$?
    [ "$rc" -le 1 ] || { echo "vendor-prs.sh: could not compare $3 with origin/main in $2" >&2; exit 2; }
    exit "$rc"
}
run_open(){
[ "$#" = 6 ] || { echo "usage: vendor-prs.sh open <checkout> <owner/name> <branch> <title> <body>" >&2; exit 2; }
command -v jq >/dev/null 2>&1 || { echo "vendor-prs.sh: jq is required" >&2; exit 1; }
D="$2"; REPO="$3"; BRANCH="$4"
case "$BRANCH" in "$PREFIX"*) ;; *) echo "vendor-prs.sh: $BRANCH is not a $PREFIX* branch" >&2; exit 2 ;; esac
cd "$D" || exit 1

# The skills and tools whose pin in vendor/sources.json differs between <from> and <to>, one
# `skills/<name>` or `tools/<name>` per line. Fails when either side cannot be read.
changed(){
  local a b
  a=$(git show "$1:vendor/sources.json") && b=$(git show "$2:vendor/sources.json") || return 1
  jq -rn --argjson a "$a" --argjson b "$b" \
    '["skills","tools"][] as $s | ($b[$s] // {}) | to_entries[]
     | select(.value.pin != (($a[$s] // {})[.key].pin)) | "\($s)/\(.key)"'
}
# The skills and tools pinned, and pinned the same, in both <a> and <b>.
same_pins(){
  local a b
  a=$(git show "$1:vendor/sources.json") && b=$(git show "$2:vendor/sources.json") || return 1
  jq -rn --argjson a "$a" --argjson b "$b" \
    '["skills","tools"][] as $s | ($b[$s] // {}) | to_entries[]
     | select(.value.pin != null and .value.pin == (($a[$s] // {})[.key].pin)) | "\($s)/\(.key)"'
}

same "$D" "$BRANCH"; rc=$?
if [ "$rc" = 0 ]; then echo "main is already current: $BRANCH changes nothing under vendor/, so no PR opened"; exit 3; fi
[ "$rc" = 1 ] || { echo "vendor-prs.sh: could not compare $BRANCH with origin/main" >&2; exit 1; }

url=$(gh pr create --repo "$REPO" --base main --head "$BRANCH" --title "$5" --body "$6") \
  || { echo "vendor-prs.sh: the PR from $BRANCH did not open; no older vendor PR was closed" >&2; exit 1; }
new=${url##*/}
case "$new" in ''|*[!0-9]*) echo "vendor-prs.sh: gh pr create printed no PR URL ($url); no older vendor PR was closed" >&2; exit 1 ;; esac
echo "opened $url"

list=$(gh pr list --repo "$REPO" --state open --limit 200 --json number,headRefName,isCrossRepository) \
  || { echo "vendor-prs.sh: could not list open PRs, so no older vendor PR was closed" >&2; exit 4; }
old=$(printf '%s' "$list" | jq -r --arg p "$PREFIX" --argjson n "$new" \
  '.[] | select((.headRefName | startswith($p)) and (.isCrossRepository | not) and .number != $n) | "\(.number):\(.headRefName)"')
rc=0
# The pins this run moved: each is upstream's newest now, so the same as or newer than any older PR's.
mine=$(changed origin/main "$BRANCH") \
  || { echo "vendor-prs.sh: could not read $BRANCH's pins, so no older vendor PR was closed" >&2; exit 4; }
for pr in $old; do
  n=${pr%%:*}; head=${pr#*:}
  # Each pin this PR moves, from where it left main, must have moved on <branch> too (held), and be
  # either this run's upgrade or, where main moved it instead, exactly this PR's pin.
  if ! git fetch -q origin "refs/heads/$head" </dev/null || ! base=$(git merge-base origin/main FETCH_HEAD) \
    || ! theirs=$(changed "$base" FETCH_HEAD) || ! held=$(changed "$base" "$BRANCH"); then
    echo "vendor-prs.sh: could not read #$n's pins from $head, so it was left open" >&2; rc=4; continue
  fi
  missing=""
  # A pin main moved is held only at exactly this PR's pin: an older vendor PR merged after this one
  # can set main's pin behind it, and nothing here can tell which of two different pins is newer.
  if ! equal=$(same_pins FETCH_HEAD "$BRANCH"); then
    echo "vendor-prs.sh: could not read #$n's pins from $head, so it was left open" >&2; rc=4; continue
  fi
  moved=""
  for s in $theirs; do
    if ! grep -qxF -- "$s" <<< "$held"; then missing="$missing ${s#*/}"
    elif ! grep -qxF -- "$s" <<< "$mine"$'\n'"$equal"; then moved="$moved ${s#*/}"; fi
  done
  if [ -z "$theirs" ]; then echo "kept #$n: it changes no pin, so #$new cannot be shown to hold it"; continue; fi
  if [ -n "$missing" ]; then echo "kept #$n: it upgrades$missing, which #$new does not"; continue; fi
  if [ -n "$moved" ]; then echo "kept #$n: main moved$moved to a different pin than it has, so #$new cannot be shown to hold it"; continue; fi
  if gh pr close "$n" --repo "$REPO" --delete-branch --comment "Superseded by #$new: with it merged, main pins every skill and tool this PR upgrades at the same or a newer commit." </dev/null >/dev/null; then
    echo "closed #$n: superseded by #$new"
  else echo "vendor-prs.sh: could not close #$n" >&2; rc=4; fi
done
exit "$rc"
}

# The words of the run_ functions, which --subcommands prints a line each: any other word is refused.
SUBCOMMANDS=$(declare -F | sed -n 's/^declare -f run_//p')
[ "${1:-}" != --subcommands ] || { printf '%s\n' "$SUBCOMMANDS"; exit 0; }
grep -qxF -- "${1:-}" <<< "$SUBCOMMANDS" || usage
"run_$1" "$@"
