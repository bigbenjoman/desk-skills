#!/usr/bin/env bash
# suite: setup-worktree Git LFS
# layer: L2
# A repo that keeps files in Git LFS is checked out with pointer files, and the real ones are pulled only
# for a ticket whose triage record says it renders, needs a database or local services, or with --lfs.
# The output says which. git-lfs is a stub on PATH that logs each call. Scratch HOME and repos.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-setup-wt-lfs.XXXXXX")" && pwd -P)"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME"
: > "$GIT_CONFIG_GLOBAL"; git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_PG_CONTAINER GIT_LFS_SKIP_SMUDGE
PASS=0; FAIL=0
check(){ if [ -n "${2:-}" ] && eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

mkdir -p "$T/bin"
cat > "$T/bin/git-lfs" <<'EOF'
#!/usr/bin/env bash
printf '%s SKIP=%s\n' "$1" "${GIT_LFS_SKIP_SMUDGE-unset}" >> "$LFS_LOG"
case "$1" in
  version) [ -z "${LFS_MISSING:-}" ] ;;
  pull) [ -z "${LFS_PULL_FAILS:-}" ] ;;
  smudge) cat ;;
esac
EOF
chmod +x "$T/bin/git-lfs"
export PATH="$T/bin:$PATH" LFS_LOG="$T/lfs.log"

git init -q --bare "$T/origin.git"
git init -q -b main "$T/repo"
printf 'one\n' > "$T/repo/a.txt"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m init
git -C "$T/repo" remote add origin "$T/origin.git"; git -C "$T/repo" push -q origin main
cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |
| Worktrees directory | \`$T/wt\` |

## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Ticket key pattern | \`T-[0-9]+\` |
| Command prefix | \`none\` |
| Install | \`none\` |
| Project subagents sync | \`none\` |
| Env files | \`none\` |
| Local database | \`none\` |
| Database URL variable | \`none\` |
| Database migrate | \`none\` |
EOF
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue.json" DESK_AUTOPILOT_STATE="$T/state"
mkdir -p "$T/state/triage"
cd "$T/repo" || exit 1
setup(){ : > "$LFS_LOG"; out=$(bash "$B/setup-worktree.sh" --for-worker "$@" 2>&1); rc=$?; }
triage(){ printf '%s\n' "$2" > "$T/state/triage/$1.json"; }

# A repo with no LFS: nothing said, git-lfs never asked.
setup T-1 fix/T-1
check "a repo without LFS sets up and says nothing about it"   '[ $rc -eq 0 ] && [[ "$out" != *"LFS"* ]] && [ ! -s "$LFS_LOG" ]'

# The repo moves a file to LFS, and the person's git runs the LFS smudge filter on checkout.
printf '*.png filter=lfs diff=lfs merge=lfs -text\n' > "$T/repo/.gitattributes"
printf 'version https://git-lfs.github.com/spec/v1\noid sha256:%064d\nsize 3\n' 0 > "$T/repo/logo.png"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m lfs; git -C "$T/repo" push -q origin main
git config --global filter.lfs.smudge 'git-lfs smudge -- %f'

# AC2: a ticket whose build and tests need no LFS file keeps pointers.
triage T-2 '{"renders": false, "needs_db": false, "needs_services": []}'
setup T-2 fix/T-2
check "AC2 a ticket needing no LFS file sets up"                '[ $rc -eq 0 ] && [ -f "$T/wt/T-2/logo.png" ]'
check "AC2 the log says it kept pointers"                       '[[ "$out" == *"LFS: skipped (pointers only)"* ]]'
check "AC2 nothing is pulled"                                   '! grep -q "^pull" "$LFS_LOG"'
check "AC2 the checkout ran the smudge filter with skip set"    'grep -q "^smudge SKIP=1$" "$LFS_LOG" && ! grep -q "^smudge SKIP=unset" "$LFS_LOG"'
setup T-3 fix/T-3
check "AC2 a ticket with no triage record keeps pointers"       '[ $rc -eq 0 ] && [[ "$out" == *"LFS: skipped (pointers only)"* ]] && ! grep -q "^pull" "$LFS_LOG"'

# AC2: one that renders, needs a database or local services pulls, outside the skip.
triage T-4 '{"renders": true}'
setup T-4 fix/T-4
check "AC2 a ticket that renders pulls the LFS files"           '[ $rc -eq 0 ] && grep -qx "pull SKIP=unset" "$LFS_LOG"'
check "AC2 the log says it pulled, and why"                     '[[ "$out" == *"LFS: pulled (triage says it renders)"* ]]'
triage T-5 '{"needs_db": true}'
setup T-5 fix/T-5
check "AC2 a ticket needing a database pulls"                   '[ $rc -eq 0 ] && [[ "$out" == *"LFS: pulled (triage says it needs a database)"* ]]'
triage T-6 '{"needs_services": ["search"]}'
setup T-6 fix/T-6
check "AC2 a ticket needing local services pulls"               '[ $rc -eq 0 ] && [[ "$out" == *"LFS: pulled (triage says it needs local services)"* ]]'
setup --lfs T-7 fix/T-7
check "AC2 --lfs pulls whatever triage says"                    '[ $rc -eq 0 ] && [[ "$out" == *"LFS: pulled (--lfs)"* ]] && grep -q "^pull" "$LFS_LOG"'
setup T-4 fix/T-4
check "AC2 a kept worktree is pulled again"                     '[ $rc -eq 0 ] && [[ "$out" == *"LFS: pulled"* ]]'

# A ticket that needs the files cannot get them: setup fails, naming why, and leaves no worktree.
triage T-8 '{"renders": true}'
out=$(: > "$LFS_LOG"; LFS_MISSING=1 bash "$B/setup-worktree.sh" --for-worker T-8 fix/T-8 2>&1); rc=$?
check "git-lfs missing fails a ticket that needs the files"     '[ $rc -ne 0 ] && [[ "$out" == *"git-lfs is not installed"*"brew install git-lfs"* ]] && [ ! -e "$T/wt/T-8" ]'
triage T-9 '{"renders": true}'
out=$(: > "$LFS_LOG"; LFS_PULL_FAILS=1 bash "$B/setup-worktree.sh" --for-worker T-9 fix/T-9 2>&1); rc=$?
check "a failed pull fails setup"                               '[ $rc -ne 0 ] && [[ "$out" == *"git lfs pull exited"* ]] && [ ! -e "$T/wt/T-9" ]'
out=$(: > "$LFS_LOG"; LFS_MISSING=1 bash "$B/setup-worktree.sh" --for-worker T-10 fix/T-10 2>&1); rc=$?
check "git-lfs missing does not stop a ticket keeping pointers" '[ $rc -eq 0 ] && [[ "$out" == *"LFS: skipped (pointers only)"* ]]'

echo "setup-worktree lfs: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
