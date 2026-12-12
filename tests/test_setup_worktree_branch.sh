#!/usr/bin/env bash
# suite: setup-worktree branch held by another worktree
# layer: L2
# A ticket's branch checked out in another worktree that is clean, level with origin and used by no
# process is detached there, so setup-worktree.sh can check the branch out for the ticket. Anything
# that could be lost or disturbed there fails setup, naming the folder and why. Scratch HOME and repos.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-setup-wt-branch.XXXXXX")" && pwd -P)"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME"
: > "$GIT_CONFIG_GLOBAL"; git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_PG_CONTAINER
PASS=0; FAIL=0
check(){ if [ -n "${2:-}" ] && eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

git init -q --bare "$T/origin.git"
git init -q -b main "$T/repo"
printf 'one\n' > "$T/repo/a.txt"
# DS-1027: two Next.js apps, one found by its next.config, one by its package.json.
mkdir -p "$T/repo/apps/portal/apps/web" "$T/repo/apps/site" "$T/repo/apps/api" "$T/repo/apps/café"
printf 'export default {}\n' > "$T/repo/apps/café/next.config.js" # a name git would quote
printf 'export default {}\n' > "$T/repo/apps/portal/apps/web/next.config.mjs"
printf '{"dependencies": {"next": "16.0.0"}}\n' > "$T/repo/apps/site/package.json"
printf '{"dependencies": {}}\n' > "$T/repo/apps/api/package.json"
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
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue.json"
cd "$T/repo" || exit 1

# held <n>: branch fix/T-<n> pushed to origin and checked out, clean, in the other worktree $T/other-<n>.
held() {
  git -C "$T/repo" branch -q "fix/T-$1" main
  git -C "$T/repo" push -q origin "fix/T-$1"
  git -C "$T/repo" worktree add -q "$T/other-$1" "fix/T-$1"
}
on_branch() { [ "$(git -C "$1" branch --show-current)" = "$2" ]; }

# AC1: clean, level with origin, no process in it: detached at the same commit, the ticket's worktree made.
held 1; H="$T/other-1"; sha=$(git -C "$H" rev-parse HEAD)
printf '/scratch-no-newline' >> "$T/repo/.git/info/exclude" # DS-833: a last rule with no newline
out=$(bash "$B/setup-worktree.sh" --for-worker T-1 fix/T-1 2>&1); rc=$?
check "AC1 setup succeeds"                                      '[ $rc -eq 0 ] && [[ "$out" == *"worktree=$T/wt/T-1"* ]]'
check "AC1 the other worktree is detached at the same commit"   '! git -C "$H" symbolic-ref -q HEAD >/dev/null && [ "$(git -C "$H" rev-parse HEAD)" = "$sha" ]'
check "AC1 the other worktree and its files stay"               '[ -f "$H/a.txt" ] && git -C "$T/repo" worktree list | grep -qF "$H "'
check "AC1 the ticket worktree is on the branch"                'on_branch "$T/wt/T-1" fix/T-1'
check "AC1 the output names the folder it detached"             '[[ "$out" == *"checked out in $H"*"detached that worktree"* ]]'
echo '{}' > "$T/wt/T-1/desk-review-results-abc1234-k3q9xz.json"
excl="$(git -C "$T/wt/T-1" rev-parse --git-common-dir)/info/exclude"
check "DS-833 the exclude file ends each pattern on a line of its own" '[ -z "$(tail -c 1 "$excl")" ] && grep -qxF "/desk-review-results-*.json" "$excl" && grep -qxF /scratch-no-newline "$excl"'
check "DS-833 a desk-review results file left at the worktree root keeps git status clean" '[ -z "$(git -C "$T/wt/T-1" status --porcelain)" ]'

# DS-1027: AGENTS.md and CLAUDE.md a dev server writes untracked into an app directory stay out of a commit.
W="$T/wt/T-1"; WEB=apps/portal/apps/web
for f in "$WEB/AGENTS.md" "$WEB/CLAUDE.md" apps/site/AGENTS.md apps/site/CLAUDE.md "apps/café/AGENTS.md"; do printf 'generated\n' > "$W/$f"; done
printf 'change\n' > "$W/b.txt"; git -C "$W" add -A; git -C "$W" commit -q -m change
check "DS-1027 AC1 untracked AGENTS.md and CLAUDE.md in a Next.js app directory are not in the commit" '[ "$(git -C "$W" diff-tree --no-commit-id --name-only -r HEAD)" = b.txt ] && [ -z "$(git -C "$W" status --porcelain)" ]'
printf 'ours\n' > "$W/$WEB/CLAUDE.md"; git -C "$W" add -f "$WEB/CLAUDE.md"; git -C "$W" commit -q -m 'tracked app CLAUDE.md'
printf 'edited\n' > "$W/$WEB/CLAUDE.md"; git -C "$W" add -A; git -C "$W" commit -q -m edit
check "DS-1027 AC2 an edit to a tracked CLAUDE.md in that app directory is committed" '[ "$(git -C "$W" diff-tree --no-commit-id --name-only -r HEAD)" = "$WEB/CLAUDE.md" ] && [ "$(git -C "$W" show "HEAD:$WEB/CLAUDE.md")" = edited ]'
mkdir -p "$W/vendor/skill" "$W/.claude"
for f in CLAUDE.md AGENTS.md apps/api/CLAUDE.md vendor/skill/AGENTS.md .claude/CLAUDE.md; do printf 'new\n' > "$W/$f"; done
check "DS-1027 a new AGENTS.md or CLAUDE.md outside a Next.js app still shows as untracked" '[ "$(git -C "$W" status --porcelain -uall)" = "$(printf "?? .claude/CLAUDE.md\n?? AGENTS.md\n?? CLAUDE.md\n?? apps/api/CLAUDE.md\n?? vendor/skill/AGENTS.md")" ]'
git -C "$W" clean -qfd -- CLAUDE.md AGENTS.md apps/api/CLAUDE.md vendor .claude

# AC2: uncommitted changes there.
held 2; H="$T/other-2"; printf 'two\n' > "$H/a.txt"
out=$(bash "$B/setup-worktree.sh" --for-worker T-2 fix/T-2 2>&1); rc=$?
check "AC2 setup fails"                                         '[ $rc -ne 0 ] && [ ! -e "$T/wt/T-2" ]'
check "AC2 names the folder and its changes"                    '[[ "$out" == *"$H"*"uncommitted changes"*"a.txt"* ]]'
check "AC2 the other worktree keeps the branch and the change"  'on_branch "$H" fix/T-2 && grep -qx two "$H/a.txt"'

# AC3: untracked files there, found even where the person's git config hides them from status.
held 3; H="$T/other-3"; : > "$H/new.txt"
git config --global status.showUntrackedFiles no
out=$(bash "$B/setup-worktree.sh" --for-worker T-3 fix/T-3 2>&1); rc=$?
git config --global --unset status.showUntrackedFiles
check "AC3 setup fails"                                         '[ $rc -ne 0 ] && [ ! -e "$T/wt/T-3" ]'
check "AC3 names the folder and its untracked files"            '[[ "$out" == *"$H"*"untracked files"*"new.txt"* ]]'
check "AC3 the other worktree keeps the branch"                 'on_branch "$H" fix/T-3'

# AC4: a commit there not pushed to origin.
held 4; H="$T/other-4"; printf 'four\n' > "$H/a.txt"; git -C "$H" commit -q -am local
out=$(bash "$B/setup-worktree.sh" --for-worker T-4 fix/T-4 2>&1); rc=$?
check "AC4 setup fails"                                         '[ $rc -ne 0 ] && [ ! -e "$T/wt/T-4" ]'
check "AC4 says the commits are not pushed"                     '[[ "$out" == *"$H"*"1 commit(s) not pushed to origin/fix/T-4"* ]]'
check "AC4 the other worktree keeps the branch"                 'on_branch "$H" fix/T-4'

# AC5: a running process works in it.
held 5; H="$T/other-5"
( cd "$H" && exec sleep 60 ) & P=$!
sleep 1
out=$(bash "$B/setup-worktree.sh" --for-worker T-5 fix/T-5 2>&1); rc=$?
kill "$P" 2>/dev/null; wait "$P" 2>/dev/null
check "AC5 setup fails"                                         '[ $rc -ne 0 ] && [ ! -e "$T/wt/T-5" ]'
check "AC5 names the folder and the process"                    '[[ "$out" == *"$H"*"working directory of"*"pid $P"* ]]'
check "AC5 the other worktree keeps the branch"                 'on_branch "$H" fix/T-5'

# A stash made on the branch is work the person may come back to: it fails too.
held 6; H="$T/other-6"; printf 'six\n' > "$H/a.txt"; git -C "$H" stash -q
out=$(bash "$B/setup-worktree.sh" --for-worker T-6 fix/T-6 2>&1); rc=$?
check "a stash on the branch fails setup and names it"          '[ $rc -ne 0 ] && [[ "$out" == *"$H"*"stashed work"* ]] && on_branch "$H" fix/T-6'

# #1003: a branch only origin has (a cloud worker's) is checked out from origin with DESK_BRANCH_FROM_ORIGIN,
# and cut afresh from the base without it.
remote_only() { # remote_only <branch>: a commit on <branch> pushed to origin, with no local branch left.
  git -C "$T/repo" checkout -q -b "$1" main; printf 'cloud\n' > "$T/repo/c.txt"; git -C "$T/repo" add c.txt
  git -C "$T/repo" commit -q -m cloud; git -C "$T/repo" push -q origin "$1"; git -C "$T/repo" checkout -q main; git -C "$T/repo" branch -q -D "$1"
}
remote_only claude/t-31; tip=$(git -C "$T/repo" rev-parse origin/claude/t-31)
out=$(DESK_BRANCH_FROM_ORIGIN=1 bash "$B/setup-worktree.sh" --for-worker T-31 claude/t-31 2>&1); rc=$?
check "#1003 with DESK_BRANCH_FROM_ORIGIN, a branch only origin has is checked out as origin has it" '[ $rc -eq 0 ] && on_branch "$T/wt/T-31" claude/t-31 && [ "$(git -C "$T/wt/T-31" rev-parse HEAD)" = "$tip" ] && [[ "$out" == *"on origin only"* ]]'
remote_only claude/t-32
out=$(bash "$B/setup-worktree.sh" --for-worker T-32 claude/t-32 2>&1); rc=$?
check "#1003 without it, such a branch is cut from the base as before" '[ $rc -eq 0 ] && [ "$(git -C "$T/wt/T-32" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ]'

# A second review try at a later head: the kept worktree, or a local branch left behind, is brought to
# origin's tip with DESK_BRANCH_FROM_ORIGIN, and work there that origin does not have fails setup.
git clone -q "$T/origin.git" "$T/cloud"
advance() { # advance <branch>: the cloud session pushes one more commit to <branch>.
  git -C "$T/cloud" fetch -q origin; git -C "$T/cloud" checkout -q -B "$1" "origin/$1"
  printf '%s\n' "$RANDOM" >> "$T/cloud/c.txt"; git -C "$T/cloud" commit -q -am more; git -C "$T/cloud" push -q origin "$1"
  git -C "$T/cloud" rev-parse HEAD
}
tip=$(advance claude/t-31)
out=$(DESK_BRANCH_FROM_ORIGIN=1 bash "$B/setup-worktree.sh" --for-worker T-31 claude/t-31 2>&1); rc=$?
check "#1003 a kept worktree is brought to origin's tip for the next review try" '[ $rc -eq 0 ] && [ "$(git -C "$T/wt/T-31" rev-parse HEAD)" = "$tip" ]'
printf 'mine\n' > "$T/wt/T-31/m.txt"; git -C "$T/wt/T-31" add m.txt; git -C "$T/wt/T-31" commit -q -m mine; mine=$(git -C "$T/wt/T-31" rev-parse HEAD)
advance claude/t-31 >/dev/null
out=$(DESK_BRANCH_FROM_ORIGIN=1 bash "$B/setup-worktree.sh" --for-worker T-31 claude/t-31 2>&1); rc=$?
check "#1003 one with commits origin does not have fails setup, left as it was" '[ $rc -ne 0 ] && [[ "$out" == *"cannot fast-forward"* ]] && [ "$(git -C "$T/wt/T-31" rev-parse HEAD)" = "$mine" ]'
# A setup killed before it finished is completed at origin's tip too.
: > "$T/wt/T-31/.desk-setup-incomplete"; git -C "$T/wt/T-31" reset -q --hard "$tip"
tip=$(advance claude/t-31)
out=$(DESK_BRANCH_FROM_ORIGIN=1 bash "$B/setup-worktree.sh" --for-worker T-31 claude/t-31 2>&1); rc=$?
check "#1003 a setup left unfinished is completed at origin's tip" '[ $rc -eq 0 ] && [ "$(git -C "$T/wt/T-31" rev-parse HEAD)" = "$tip" ]'
remote_only claude/t-33; git -C "$T/repo" fetch -q origin; git -C "$T/repo" branch -q claude/t-33 origin/claude/t-33
tip=$(advance claude/t-33)
out=$(DESK_BRANCH_FROM_ORIGIN=1 bash "$B/setup-worktree.sh" --for-worker T-33 claude/t-33 2>&1); rc=$?
check "#1003 a local branch behind origin is checked out at origin's tip" '[ $rc -eq 0 ] && on_branch "$T/wt/T-33" claude/t-33 && [ "$(git -C "$T/wt/T-33" rev-parse HEAD)" = "$tip" ]'

# DS-1318: a kept worktree on the original branch, clean and at the commit an adopted -takeover branch is
# at, is switched to the -takeover branch; one with changes, or at another commit, still fails.
takeover() { # takeover <n>: T-<n>'s kept worktree on fix/T-<n>, with fix/T-<n>-takeover cut at its head.
  git -C "$T/repo" branch -q "fix/T-$1" main; git -C "$T/repo" push -q origin "fix/T-$1"
  bash "$B/setup-worktree.sh" --for-worker "T-$1" "fix/T-$1" >/dev/null 2>&1
  git -C "$T/repo" branch -q "fix/T-$1-takeover" "fix/T-$1"; git -C "$T/repo" push -q origin "fix/T-$1-takeover"
}
takeover 41; W="$T/wt/T-41"; sha=$(git -C "$W" rev-parse HEAD)
out=$(bash "$B/setup-worktree.sh" --for-worker T-41 fix/T-41-takeover 2>&1); rc=$?
check "DS-1318 AC2 a clean worktree at the takeover branch's commit is switched to it" '[ $rc -eq 0 ] && on_branch "$W" fix/T-41-takeover && [ "$(git -C "$W" rev-parse HEAD)" = "$sha" ] && [[ "$out" == *"switched it to fix/T-41-takeover"* ]] && [[ "$out" == *"branch=fix/T-41-takeover"* ]]'
check "DS-1318 AC2 the original branch is left where it was" '[ "$(git -C "$T/repo" rev-parse fix/T-41)" = "$sha" ]'
takeover 42; W="$T/wt/T-42"; git -C "$T/repo" branch -q -D fix/T-42-takeover; git -C "$T/repo" fetch -q origin
out=$(bash "$B/setup-worktree.sh" --for-worker T-42 fix/T-42-takeover 2>&1); rc=$?
check "DS-1318 a takeover branch only origin has is checked out tracking origin" '[ $rc -eq 0 ] && on_branch "$W" fix/T-42-takeover && [ "$(git -C "$W" rev-parse --abbrev-ref "@{u}")" = origin/fix/T-42-takeover ]'
takeover 43; W="$T/wt/T-43"; printf 'dirty\n' > "$W/a.txt"
out=$(bash "$B/setup-worktree.sh" --for-worker T-43 fix/T-43-takeover 2>&1); rc=$?
check "DS-1318 one with changes still fails, left on its branch" '[ $rc -ne 0 ] && [[ "$out" == *"is on branch '"'"'fix/T-43'"'"', not fix/T-43-takeover"*"changes"*"a.txt"* ]] && on_branch "$W" fix/T-43 && grep -qx dirty "$W/a.txt"'
takeover 44; W="$T/wt/T-44"; : > "$W/new.txt"
out=$(bash "$B/setup-worktree.sh" --for-worker T-44 fix/T-44-takeover 2>&1); rc=$?
check "DS-1318 one with untracked files still fails" '[ $rc -ne 0 ] && [[ "$out" == *"new.txt"* ]] && on_branch "$W" fix/T-44'
takeover 45; W="$T/wt/T-45"; printf 'more\n' > "$W/a.txt"; git -C "$W" commit -q -am more
out=$(bash "$B/setup-worktree.sh" --for-worker T-45 fix/T-45-takeover 2>&1); rc=$?
check "DS-1318 one at another commit still fails, naming both" '[ $rc -ne 0 ] && [[ "$out" == *"refusing to hand it out"*"fix/T-45-takeover at"* ]] && on_branch "$W" fix/T-45'
takeover 46; W="$T/wt/T-46"
out=$(bash "$B/setup-worktree.sh" --for-worker T-46 fix/T-46-gone 2>&1); rc=$?
check "DS-1318 a branch that exists nowhere still fails" '[ $rc -ne 0 ] && [[ "$out" == *"neither a local branch nor on origin"* ]] && on_branch "$W" fix/T-46'

echo "setup-worktree branch: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
