#!/usr/bin/env bash
# suite: related tests (tests/related.sh runs the suites scope_sections.mjs picks, else every suite)
# layer: L2
# tests/related.sh in a scratch repo holding copies of it, tests/run.sh and tests/scope_sections.mjs
# (with the desk/bin/untracked.mjs it imports), a toy desk/bin/desk-env.mjs, and four toy suites: test_a.sh, test_b.sh and test_c.sh name lib/a.sh,
# lib/b.sh and lib/c.sh (test_c.sh also an export desk-env.mjs gains), test_lint.sh always runs; later
# main gains test_e2e.sh, an L3 suite reaching lib/a.sh only through lib/top.sh.
# Scratch HOME and repo only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# The real path: scope_sections.mjs runs its CLI only when argv[1] is its resolved path (macOS's /var is a link).
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-related.XXXXXX")" && pwd -P)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/bin"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
# desk-env answers the default-branch lookup, run.sh's test-cap one (its default -j) and related.sh's
# related-large-runs one ($LARGE, else the default).
printf '#!/usr/bin/env bash\ncase "$2" in test-cap) echo 3 ;; related-large-runs) echo "${LARGE:-local}" ;; *) echo main ;; esac\n' > "$T/bin/desk-env"; chmod +x "$T/bin/desk-env"
export PATH="$T/bin:$PATH"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

R="$T/repo"; mkdir -p "$R/tests" "$R/lib" "$R/hooks" "$R/desk/bin"
cp "$S/related.sh" "$S/run.sh" "$S/suite_env.sh" "$S/scope_sections.mjs" "$S/related_pick.mjs" "$S/plan_shards.mjs" "$R/tests/"
mkdir -p "$R/tests/lib"; cp "$S/lib/stray_drivers.sh" "$S/lib/automount_path.sh" "$R/tests/lib/"
cp "$S/../desk/bin/untracked.mjs" "$S/../desk/bin/import-closure.mjs" "$S/../desk/bin/quantile.mjs" "$R/desk/bin/"
printf 'print("ok attribution hook stub")\n' > "$R/hooks/deny-ai-attribution.py"
for n in a b c; do
  printf 'echo %s\n' "$n" > "$R/lib/$n.sh"
  printf '# runs lib/%s.sh\necho "ok suite %s"\n' "$n" "$n" > "$R/tests/test_$n.sh"
done
# test_c.sh also uses an export desk-env.mjs does not have yet.
printf '# and calls newThing from desk-env.mjs\n' >> "$R/tests/test_c.sh"
printf 'export const one = 1;\n\nexport function two() {\n  return 2;\n}\n' > "$R/desk/bin/desk-env.mjs"
printf '# covers: lib/a.sh\necho "ok suite lint"\n' > "$R/tests/test_lint.sh"
# Recorded seconds: test_a.sh, test_b.sh and test_lint.sh total 300, a small run; test_e2e.sh (added
# later) takes them to 301; test_c.sh has no record.
printf '{ "seconds": { "test_a.sh": 100, "test_b.sh": 100, "test_lint.sh": 100, "test_e2e.sh": 1 } }\n' > "$R/tests/suite_durations.json"
git -C "$R" init -q -b main; git -C "$R" add -A; git -C "$R" commit -q -m init
git -C "$R" update-ref refs/remotes/origin/main HEAD
git -C "$R" checkout -q -b fix/x
printf 'echo a2\n' > "$R/lib/a.sh"; git -C "$R" commit -q -am 'change a'
related(){ out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?; }
ran(){ [[ "$out" == *"== test_$1.sh"* ]]; }
# Field $1 of the last run's record in test-runs.jsonl, null printed as null. A run.sh this suite runs
# under exports TEST_RUNS_LOG empty, which would keep run.sh here from recording.
unset TEST_RUNS_LOG
RUNS="$HOME/.desk-autopilot/test-runs.jsonl"
rec(){ node -e 'const l = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").at(-1); const v = JSON.parse(l)[process.argv[2]]; console.log(v === null ? "null" : v)' "$RUNS" "$1" 2>/dev/null; }

related
check "AC2 a change to one suite's file runs that suite"     '[ $rc -eq 0 ] && ran a'
check "DS-975 AC5 the run's record carries scope changed, why, the worktree, and no lock or wait with no wrapper" \
  '[ "$(rec scope)" = changed ] && [ "$(rec reason)" = "1 changed file(s) reach 2 of 4 suites" ] && [ "$(rec worktree)" = "$R" ] && [ "$(rec lock)" = null ] && [ "$(rec wait_s)" = null ]'
check "AC2 and the always-run suite"                         'ran lint'
check "AC2 and no other"                                     '! ran b'
check "AC2 it says which scope it ran"                       '[[ "$out" == *"related: scope some against origin/main: test_a.sh test_lint.sh"* ]]'

printf 'echo "FAIL suite a"\n' >> "$R/tests/test_a.sh"; git -C "$R" commit -q -am 'break a'
related
check "a failing suite fails the run"                        '[ $rc -ne 0 ] && ran a && ! ran b'
git -C "$R" reset -q --hard HEAD~1

printf 'x\n' > "$R/.gitignore"; git -C "$R" add .gitignore; git -C "$R" commit -q -m 'root file'
related
check "a full scope runs every suite"                        '[ $rc -eq 0 ] && ran a && ran b && ran lint && [[ "$out" == *"scope full against origin/main (.gitignore is a root file), so every suite runs"* ]]'
check "DS-975 AC5 a full scope's record says full, and why" '[ "$(rec scope)" = full ] && [ "$(rec reason)" = ".gitignore is a root file" ]'
git -C "$R" reset -q --hard HEAD~1

printf 'echo b2\n' > "$R/lib/b.sh"
related
check "an uncommitted edit counts: its suite runs too"       '[ $rc -eq 0 ] && ran a && ran b && [[ "$out" == *"scope some against origin/main: test_a.sh test_b.sh test_lint.sh"* ]]'
git -C "$R" checkout -q -- lib/b.sh

git -C "$R" rm -q lib/b.sh
related
check "an uncommitted deletion runs the suites that claimed the file, not every suite" '[ $rc -eq 0 ] && ran a && ran b && ! ran c && [[ "$out" == *"scope some against origin/main: test_a.sh test_b.sh test_lint.sh"* ]]'
git -C "$R" reset -q --hard HEAD

# DS-818 AC1: as many at once as run.sh's default (here its test-cap of 3), or DESK_TEST_JOBS.
related
check "DS-818 AC1 by default as many run at once as run.sh's default" '[ $rc -eq 0 ] && ran a && [[ "$out" == *"up to 3 suites at once"* ]]'
out=$(cd "$R" && DESK_TEST_JOBS=2 bash tests/related.sh 2>&1); rc=$?
check "DS-818 AC1 DESK_TEST_JOBS sets how many run at once"  '[ $rc -eq 0 ] && ran a && ran lint && [[ "$out" == *"up to 2 suites at once"* ]]'
out=$(cd "$R" && DESK_TEST_JOBS=1 bash tests/related.sh 2>&1); rc=$?
check "DS-818 AC1 DESK_TEST_JOBS=1 runs them one at a time"  '[ $rc -eq 0 ] && ran a && [[ "$out" != *"suites at once"* ]]'
printf 'x\n' > "$R/.gitignore"; git -C "$R" add .gitignore; git -C "$R" commit -q -m 'root file'
out=$(cd "$R" && DESK_TEST_JOBS=2 bash tests/related.sh 2>&1); rc=$?
check "DS-818 AC1 and so does a run of every suite"          '[ $rc -eq 0 ] && ran b && [[ "$out" == *"up to 2 suites at once"* ]]'
git -C "$R" reset -q --hard HEAD~1

# DS-818 AC2: a change that only adds exports to desk-env.mjs runs the suites that use them.
printf '\n// The second thing.\nexport function newThing() {\n  return 3;\n}\n' >> "$R/desk/bin/desk-env.mjs"; git -C "$R" commit -q -am 'add newThing'
related
check "DS-818 AC2 a new desk-env.mjs export runs the suites using it, with the branch's other suites" '[ $rc -eq 0 ] && [[ "$out" == *"scope some against origin/main: test_a.sh test_c.sh test_lint.sh"* ]] && ! ran b'
# DS-999: changing an existing export runs the suites reaching it, and the scope line names it; CI,
# without --by-name, still runs every suite. Removing one runs every suite.
printf 'export const one = 9;\n\nexport function two() {\n  return 2;\n}\n' > "$R/desk/bin/desk-env.mjs"
related
check "DS-999 AC1 a changed desk-env.mjs export runs the suites reaching it, not every suite" '[ $rc -eq 0 ] && ran a && ! ran b'
check "DS-999 AC6 the scope line names the changed names it narrowed on" '[[ "$out" == *"related: scope some against origin/main: test_a.sh test_lint.sh (narrowed on the changed names in desk/bin/desk-env.mjs: one)"* ]]'
: > "$T/gh_ci"
(cd "$R" && GITHUB_OUTPUT="$T/gh_ci" node tests/scope_sections.mjs --base origin/main --worktree --l3-direct --github-output >/dev/null)
check "DS-999 AC4 without --by-name, as CI runs it, the same change runs every suite" 'grep -qx "scope=full" "$T/gh_ci"'
printf 'export function two() {\n  return 2;\n}\n' > "$R/desk/bin/desk-env.mjs"
related
check "DS-818 AC3 a removed desk-env.mjs export runs every suite" '[ $rc -eq 0 ] && ran b && [[ "$out" == *"(desk/bin/desk-env.mjs is shared by every suite, and the change is not narrowed by name: one was removed or renamed), so every suite runs"* ]]'
git -C "$R" reset -q --hard HEAD~1

# DS-818 AC8: related.sh and CI's pull request plan choose the same suites for one branch. main moves
# on (lib/c.sh) and is merged into the branch, which also has an uncommitted edit; CI then sees the
# pull request's merge commit with that edit committed.
git -C "$R" checkout -q main; printf 'echo c2\n' > "$R/lib/c.sh"; git -C "$R" commit -q -am 'main moves'
git -C "$R" update-ref refs/remotes/origin/main HEAD; git -C "$R" checkout -q fix/x
git -C "$R" merge -q --no-edit origin/main
printf 'echo b2\n' > "$R/lib/b.sh"
related
local_suites=$(printf '%s\n' "$out" | grep -m 1 '^related: scope some' | grep -oE 'test_[a-z]+\.sh' | tr '\n' ' ')
git -C "$R" commit -q -am 'the edit'; git -C "$R" checkout -q --detach origin/main; git -C "$R" merge -q --no-ff --no-edit fix/x
: > "$T/gh_out"
(cd "$R" && GITHUB_OUTPUT="$T/gh_out" node tests/scope_sections.mjs --base HEAD^1 --head HEAD --github-output >/dev/null)
ci_suites=$(grep -m 1 '^suites=' "$T/gh_out" | grep -oE 'test_[a-z]+\.sh' | tr '\n' ' ')
out="local: $local_suites ci: $ci_suites"
check "DS-818 AC8 related.sh and CI choose the same suites"  '[ "$local_suites" = "test_a.sh test_b.sh test_lint.sh " ] && [ "$ci_suites" = "$local_suites" ]'
git -C "$R" checkout -q fix/x

# DS-986: main gains an end-to-end suite, test_e2e.sh (L3), naming lib/top.sh, which sources lib/a.sh. The
# branch's change to lib/a.sh reaches it only through that: it is left for CI, and the record counts it.
git -C "$R" checkout -q main
printf '. "$ROOT/lib/a.sh"\n' > "$R/lib/top.sh"
printf '# layer: L3\n# runs lib/top.sh\necho "ok suite e2e"\n' > "$R/tests/test_e2e.sh"
git -C "$R" add -A; git -C "$R" commit -q -m 'an e2e suite'
git -C "$R" update-ref refs/remotes/origin/main HEAD; git -C "$R" checkout -q fix/x; git -C "$R" merge -q --no-edit origin/main
related
check "DS-986 AC1 an L3 suite the change reaches only through imports does not run, and is named as left for CI" \
  '[ $rc -eq 0 ] && ran a && ! ran e2e && [[ "$out" == *"related: left for CI, as the change reaches these L3 suites only through imports: test_e2e.sh"* ]]'
check "DS-986 AC6 the run's record counts the suites left for CI" '[ "$(rec left_for_ci)" = 1 ] && [ "$(rec scope)" = changed ]'
(cd "$R" && GITHUB_OUTPUT="$T/gh_e2e" node tests/scope_sections.mjs --base origin/main --head HEAD --github-output >/dev/null)
check "DS-986 AC5 CI's call on the same branch still selects it" 'grep -q "^suites=.*test_e2e.sh" "$T/gh_e2e" && ! grep -q "^ci=" "$T/gh_e2e"'
printf '. "$ROOT/lib/a.sh"\necho top\n' > "$R/lib/top.sh"
related
check "DS-986 AC2 a change to a file it claims directly runs it, with none left for CI" \
  '[ $rc -eq 0 ] && ran e2e && [[ "$out" != *"left for CI"* ]] && [ "$(rec left_for_ci)" = 0 ]'
git -C "$R" checkout -q -- lib/top.sh
printf 'x\n' > "$R/.gitignore"
related
check "DS-986 AC4 a full scope runs every suite, L3 included" '[ $rc -eq 0 ] && ran e2e && ran b && [ "$(rec left_for_ci)" = 0 ]'
git -C "$R" clean -q -f .gitignore

# tests.yml's plan on a push, --push <ref>. The branch stands in for a feature base: its change
# from main is lib/a.sh and lib/b.sh, so a push to it runs test_a.sh, test_b.sh, test_e2e.sh (reaching
# lib/a.sh) and the always-run suite, never test_c.sh, saying from where.
push(){ : > "$T/gh_push"; out=$(cd "$R" && GITHUB_OUTPUT="$T/gh_push" node tests/scope_sections.mjs --push "$1" --github-output 2>&1); rc=$?; }
gh_line(){ sed -n "s/^$1=//p" "$T/gh_push"; }
push refs/heads/feat/x
check "DS-1364 AC1 a feature base push runs the suites its change from main reaches, and the always-run ones" \
  '[ $rc -eq 0 ] && [ "$(gh_line scope)" = some ] && [ "$(gh_line suites)" = "test_a.sh test_b.sh test_e2e.sh test_lint.sh" ]'
check "DS-1364 AC1 and its plan names the scope as the feature's change from main" \
  '[[ "$(gh_line reason)" == "feat/x'"'"'s change from main (since merge base "*"): 2 changed file(s) reach 4 of 5 suites" ]]'
push refs/heads/main
check "DS-1364 AC2 a push to main runs every suite, as before" '[ $rc -eq 0 ] && [ "$(gh_line scope)" = full ] && [ "$(gh_line reason)" = --full ]'
printf 'x\n' > "$R/.gitignore"; git -C "$R" add .gitignore; git -C "$R" commit -q -m 'a root file'
push refs/heads/feat/x
check "DS-1364 AC3 a feature base whose change from main has a file forcing every suite runs every suite" \
  '[ $rc -eq 0 ] && [ "$(gh_line scope)" = full ] && [[ "$(gh_line reason)" == "feat/x'"'"'s change from main"*".gitignore"* ]]'
git -C "$R" reset -q --hard HEAD~1
git -C "$R" update-ref -d refs/remotes/origin/main
push refs/heads/feat/x
check "DS-1364 AC4 a feature base whose merge base with main cannot be read runs every suite, saying why" \
  '[ $rc -eq 0 ] && [ "$(gh_line scope)" = full ] && [[ "$(gh_line reason)" == "the merge base of feat/x with origin/main cannot be read ("*"), so every suite runs" ]]'
git -C "$R" update-ref refs/remotes/origin/main main

# With §4 Large related runs at ci, a large run takes the always-run suites and the changed
# ones, then those claiming a changed file directly, then the rest, shortest first in each group, while
# its recorded seconds stay within 600; the others are left for CI. The branch changes lib/a.sh and
# lib/b.sh; with lib/c.sh edited too, test_c.sh claims a changed file, and test_e2e.sh none directly.
durations(){ printf '{ "seconds": { %s } }\n' "$1" > "$R/tests/suite_durations.json"; git -C "$R" update-index --assume-unchanged tests/suite_durations.json; }
durations '"test_a.sh": 100, "test_b.sh": 350, "test_c.sh": 300, "test_lint.sh": 100, "test_e2e.sh": 1'
printf 'echo c5\n' > "$R/lib/c.sh"
related
check "DS-1539 AC1 at local, the default, a large run takes every suite in scope" '[ $rc -eq 0 ] && ran a && ran b && ran c && ran lint && [ "$(rec left_for_ci)" = 1 ]'
export LARGE=ci
related
check "DS-1539 AC3 at ci a large run takes the always-run suite, then the direct ones, shortest first, within 600 s" '[ $rc -eq 0 ] && ran lint && ran a && ran c && ! ran b && ! ran e2e'
check "DS-1539 AC4 it names each suite left for CI, and the record counts them with the L3 ones" \
  '[[ "$out" == *"related: left for CI, as this run is large and stops at 600s of recorded suite time: test_b.sh"* ]] && [ "$(rec left_for_ci)" = 2 ] && [ "$(rec scope)" = changed ] && [[ "$(rec reason)" == *"1 left for CI as the run is large" ]]'
git -C "$R" checkout -q -- lib/c.sh
durations '"test_a.sh": 100, "test_b.sh": 100, "test_lint.sh": 100, "test_c.sh": 400, "test_e2e.sh": 400'
related
check "DS-1539 AC6 at ci a small run takes what it takes at local" '[ $rc -eq 0 ] && ran a && ran b && ran lint && [[ "$out" == *"a small run"* ]] && [[ "$out" != *"this run is large"* ]]'
durations '"test_a.sh": 900, "test_b.sh": 100, "test_lint.sh": 100'
printf '\n' >> "$R/tests/test_a.sh"
related
check "DS-1539 AC3 a suite the branch changed runs however long it is" '[ $rc -eq 0 ] && ran a && ran lint && ! ran b'
git -C "$R" checkout -q -- tests/test_a.sh
durations '"test_a.sh": 100, "test_b.sh": 100, "test_c.sh": 400, "test_lint.sh": 100'
printf 'x\n' > "$R/.gitignore"
related
check "DS-1539 AC5 at ci a scope of every suite is limited the same way, an unrecorded suite counting as 30 s" \
  '[ $rc -eq 0 ] && ran a && ran b && ran lint && ran e2e && ! ran c && [[ "$out" == *"stops at 600s of recorded suite time: test_c.sh"* ]] && [ "$(rec scope)" = changed ]'
git -C "$R" clean -q -f .gitignore
printf 'echo "ok suite new"\n' > "$R/tests/test_new.sh"; rm "$R/tests/test_b.sh"
related
check "DS-1539 AC5 a new untracked suite runs, and one deleted but not staged does not stop the run" '[ $rc -eq 0 ] && ran new && ran a && ran lint && ! ran b && [[ "$out" != *"no such suite"* ]]'
rm "$R/tests/test_new.sh"; git -C "$R" checkout -q -- tests/test_b.sh
printf 'x\n' > "$R/.gitignore"; LARGE=CI
related
check "DS-1539 AC5 the row's value is read whatever its case, as desk-env checks it" '[ $rc -eq 0 ] && ! ran c && [[ "$out" == *"this run is large"* ]]'
LARGE=ci; printf 'not json\n' > "$R/tests/suite_durations.json"
related
check "DS-1539 AC5 with unreadable durations the limit still holds, each suite counting as 30 s" '[ $rc -eq 0 ] && ran c && ran e2e && [[ "$out" != *"related_pick.mjs failed"* ]]'
git -C "$R" clean -q -f .gitignore
git -C "$R" update-index --no-assume-unchanged tests/suite_durations.json; git -C "$R" checkout -q -- tests/suite_durations.json
(cd "$R" && GITHUB_OUTPUT="$T/gh_near" node tests/scope_sections.mjs --base origin/main --head HEAD --github-output >/dev/null)
check "DS-1539 AC8 CI's plan carries no changed or direct line" '! grep -qE "^(changed|direct)=" "$T/gh_near"'

# --plan: how far the change reaches, and the suites named by a covers: line or changed on the branch,
# running nothing. The branch changes lib/a.sh, which test_lint.sh's covers: line names, and lib/b.sh.
plan_of(){ out=$(cd "$R" && bash tests/related.sh --plan 2>/dev/null); rc=$?; }
printf 'echo new\n' > "$R/tests/test_new.sh"
plan_of
check "DS-1588 AC1 --plan names the changed suite and the one whose covers: line names a changed file, and runs none" \
  '[ $rc -eq 0 ] && [[ "$out" == *"local=test_new.sh test_lint.sh" ]] && ! ran a && ! ran lint'
rm "$R/tests/test_new.sh"
plan_of
check "DS-1588 AC1 --plan counts the suites reached, one left for CI included, of every suite" \
  '[ $rc -eq 0 ] && [[ "$out" == *$'"'"'reach=4\ntotal=5\n'"'"'* ]] && [[ "$out" == *"local=test_lint.sh" ]]'
printf 'x\n' > "$R/.gitignore"
plan_of
check "DS-1588 AC1 --plan on a scope of every suite reaches them all" '[ $rc -eq 0 ] && [[ "$out" == *$'"'"'reach=5\ntotal=5\nreason=.gitignore is a root file\nlocal=test_lint.sh'"'"' ]]'
git -C "$R" clean -q -f .gitignore

cp "$R/tests/scope_sections.mjs" "$T/scope_sections.mjs"
printf 'process.exit(1);\n' > "$R/tests/scope_sections.mjs"
plan_of
check "DS-1588 --plan with no scope decided exits 1 and prints no plan" '[ $rc -eq 1 ] && [[ "$out" != *reach=* ]] && ! ran a'
related
check "AC3 scope_sections.mjs failing runs every suite"      '[ $rc -eq 0 ] && ran a && ran b && ran lint'
check "AC3 and says why"                                     '[[ "$out" == *"related: scope_sections.mjs failed against origin/main, so every suite runs"* ]]'
check "DS-1539 AC7 at ci an undecided scope still runs every suite" '[ "$(rec scope)" = full ] && ran c && ran e2e && [[ "$out" != *"this run is large"* ]]'
cp "$T/scope_sections.mjs" "$R/tests/scope_sections.mjs"

git -C "$R" update-ref -d refs/remotes/origin/main
related
check "no merge base with the default branch runs every suite" '[ $rc -eq 0 ] && ran a && ran b && ran lint && [[ "$out" == *"related: no merge base with origin/main, so every suite runs"* ]]'
check "DS-924 with no with-lock.sh to find it says so and runs with no slot" '[[ "$out" == *"related: no with-lock.sh found, so the suites run without a test slot"* ]]'
git -C "$R" update-ref refs/remotes/origin/main main
unset LARGE

# DS-924: related.sh takes a test slot first. A stub lock wrapper where the installed one goes records
# each call and the directory it ran in, then waits, gives up or runs its command as STUB says.
mkdir -p "$HOME/.claude/desk/bin"; WL="$HOME/.claude/desk/bin/with-lock.sh"; CALLS="$T/calls"
cat > "$WL" <<'EOF'
#!/usr/bin/env bash
printf '%s\ncwd %s\nsmall %s\n' "$*" "$(pwd -P)" "${DESK_LIGHT_SMALL:-}" >> "$STUB_CALLS"
name=$1; shift; t=""; [ "$1" = --timeout ] && { t=$2; shift 2; }; [ "$1" = -- ] && shift
case "${STUB:-run}" in
  wait) echo "with-lock.sh: waiting for $name lock (all 1 slots held): ~/other: bash tests/run.sh, held 2m" >&2 ;;
  timeout) echo "with-lock.sh: gave up waiting for the $name lock after ${t}s" >&2; exit 75 ;;
esac
export DESK_LOCK_HELD="$name"; exec "$@"
EOF
export STUB_CALLS="$CALLS"
: > "$CALLS"; out=$(cd "$R" && STUB='wait' bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC1 it takes a test slot through the wrapper, with an hour's deadline" '[[ "$(head -n 1 "$CALLS")" == "test --timeout 3600 -- env DESK_LOCK_HELD=test "*"bash $R/tests/run.sh test_a.sh test_b.sh test_lint.sh" ]]'
check "DS-980 AC1 it decides its scope before asking for the slot, and asks as a small run at 300 s" \
  '[ "$(sed -n 3p "$CALLS")" = "small 1" ] && [[ "$out" == *"related: scope some against origin/main: test_a.sh test_b.sh test_lint.sh"*"related: a small run (300s of recorded suite time, small at 300s or less)"*"related: taking a test slot first"* ]]'
check "DS-924 AC1 it says it waits, and on whom, and runs once it holds the slot" \
  '[ $rc -eq 0 ] && [[ "$out" == *"related: taking a test slot first, waiting up to 3600s for one"*"with-lock.sh: waiting for test lock (all 1 slots held): ~/other"* ]] && ran a && ! ran c'
check "DS-924 AC1 the wrapper is called once: the run inside the slot takes no second" '[ "$(grep -c -- --timeout "$CALLS")" -eq 1 ]'
printf '. "$ROOT/lib/a.sh"\necho top\n' > "$R/lib/top.sh"
: > "$CALLS"; out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "DS-980 AC1 past 300 s of recorded suite time it asks as a large run" \
  '[ $rc -eq 0 ] && ran e2e && [ "$(sed -n 3p "$CALLS")" = "small " ] && [[ "$out" == *"related: a large run (301s of recorded suite time, small at 300s or less)"* ]]'
git -C "$R" checkout -q -- lib/top.sh
printf 'echo c9\n' > "$R/lib/c.sh"
: > "$CALLS"; out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "DS-980 AC5 a selected suite with no recorded duration makes the run large" \
  '[ $rc -eq 0 ] && ran c && [ "$(sed -n 3p "$CALLS")" = "small " ] && [[ "$out" == *"related: a large run (test_c.sh has no recorded duration, small at 300s or less)"* ]]'
git -C "$R" checkout -q -- lib/c.sh
printf 'x\n' > "$R/.gitignore"
: > "$CALLS"; out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "DS-980 AC6 a full scope asks as a large run, with no size line" \
  '[ $rc -eq 0 ] && ran b && [ "$(sed -n 3p "$CALLS")" = "small " ] && [[ "$(head -n 1 "$CALLS")" == *"bash $R/tests/run.sh" ]] && [[ "$out" != *"a small run"* ]]'
git -C "$R" clean -q -f .gitignore
printf 'process.exit(1);\n' > "$R/tests/scope_sections.mjs"
: > "$CALLS"; out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "DS-980 AC6 scope_sections.mjs failing asks for the slot as a full, large run" \
  '[ $rc -eq 0 ] && ran b && [ "$(sed -n 3p "$CALLS")" = "small " ] && [[ "$out" == *"related: scope_sections.mjs failed against origin/main, so every suite runs"* ]]'
cp "$T/scope_sections.mjs" "$R/tests/scope_sections.mjs"
git -C "$R" update-ref -d refs/remotes/origin/main
: > "$CALLS"; out=$(cd "$R" && bash tests/related.sh 2>&1); rc=$?
check "DS-980 AC6 with no merge base it asks for the slot as a full, large run" \
  '[ $rc -eq 0 ] && ran b && [ "$(sed -n 3p "$CALLS")" = "small " ] && [[ "$out" == *"related: no merge base with origin/main, so every suite runs"* ]]'
git -C "$R" update-ref refs/remotes/origin/main main
: > "$CALLS"; out=$(cd "$R" && DESK_RELATED_WAIT=90 bash tests/related.sh 2>&1); rc=$?
check "DS-924 DESK_RELATED_WAIT sets the deadline in seconds" '[ $rc -eq 0 ] && [[ "$(head -n 1 "$CALLS")" == "test --timeout 90 -- "* ]]'
out=$(cd "$R" && DESK_RELATED_WAIT=1h bash tests/related.sh 2>&1); rc=$?
check "DS-924 a DESK_RELATED_WAIT that is not whole seconds is refused" '[ $rc -eq 2 ] && [[ "$out" == *"DESK_RELATED_WAIT wants a whole number of seconds, not '"'1h'"'"* ]] && ! ran a'

# AC2: from a sibling worktree of the same repo it runs that worktree's suites, in that worktree.
W="$T/wt2"; git -C "$R" worktree add -q -b fix/y "$W" fix/x
printf 'echo c3\n' > "$W/lib/c.sh"
: > "$CALLS"; out=$(cd "$W" && bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC2 from a sibling worktree its suites run under the slot, in that worktree" \
  '[ $rc -eq 0 ] && [ "$(sed -n 2p "$CALLS")" = "cwd $(cd "$W" && pwd -P)" ] && [[ "$out" == *"scope some against origin/main: test_a.sh test_b.sh test_c.sh test_lint.sh"* ]] && ran c'

# AC3: a run already inside a slot (called through the wrapper, which exports DESK_LOCK_HELD) takes none.
: > "$CALLS"; out=$(cd "$R" && DESK_LOCK_HELD='test' bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC3 a run already in a slot does not take a second" '[ $rc -eq 0 ] && ran a && [ ! -s "$CALLS" ] && [[ "$out" != *"taking a test slot"* ]]'

# AC4: the wait passes its deadline: the wrapper's 75, said, and no suite run.
out=$(cd "$R" && STUB=timeout DESK_RELATED_WAIT=5 bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC4 past the deadline it exits 75, says it timed out waiting for a slot, and runs nothing" \
  '[ $rc -eq 75 ] && [[ "$out" == *"related: timed out after 5s waiting for a test slot, so no suite ran"* ]] && ! ran a'

# The same through the real with-lock.sh, on a scratch lock and lease directory with one test slot.
rm -f "$WL"; rmdir "$HOME/.claude/desk/bin"; ln -s "$(cd "$S/../desk/bin" && pwd -P)" "$HOME/.claude/desk/bin"
mkdir -p "$T/locks" "$T/leases"
# The slot kind in shadow, so the wrapper waits on its lock files as these checks read it: with no
# lease-kinds row the kind is on (DS-919) and the run waits for a lease instead.
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `slot=shadow` | test |\n' > "$T/slot-shadow.md"
export DESK_LOCK_DIR="$T/locks" DESK_LEASE_DIR="$T/leases" DESK_TEST_LOCK_SLOTS=1 DESK_MACHINE="$T/slot-shadow.md" DESK_CONFIG="$T/no-config.md"
M="$T/held"
bash "$WL" test -- sh -c ": > '$M'; while [ ! -e '$M.go' ]; do sleep 0.1; done" & holder=$!
for _ in $(seq 1 100); do [ -e "$M" ] && break; sleep 0.1; done
(cd "$R" && DESK_RELATED_WAIT=60 bash tests/related.sh > "$T/rel.out" 2>&1; echo $? > "$T/rel.rc") &
for _ in $(seq 1 150); do grep -q 'waiting for test lock' "$T/rel.out" 2>/dev/null && break; sleep 0.1; done
out=$(cat "$T/rel.out")
check "DS-924 AC1 (real wrapper) a held slot makes it wait, saying on whom, before any suite runs" \
  '[[ "$out" == *"with-lock.sh: waiting for test lock (held by pid "*"): "*", held "* ]] && ! ran a'
: > "$M.go"; wait "$holder"
for _ in $(seq 1 300); do [ -s "$T/rel.rc" ] && break; sleep 0.1; done
out=$(cat "$T/rel.out")
check "DS-924 AC1 (real wrapper) it runs once the slot frees" '[ "$(cat "$T/rel.rc")" = 0 ] && ran a'
check "DS-975 AC5 (real wrapper) its record names the test lock and the seconds it waited for the slot" \
  '[ "$(rec lock)" = test ] && [[ "$(rec wait_s)" =~ ^[0-9]+$ ]] && [ "$(rec scope)" = changed ] && [ "$(rec worktree)" = "$R" ]'
out=$(cd "$R" && bash "$WL" test -- env DESK_RELATED_WAIT=5 bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC3 (real wrapper) called through with-lock.sh it runs in that slot and takes no second" '[ $rc -eq 0 ] && ran a && [[ "$out" != *"taking a test slot"* ]]'
# A with-lock.sh installed before DS-924 exports no DESK_LOCK_HELD: the holder file naming the run is enough.
out=$(cd "$R" && bash "$WL" test -- env -u DESK_LOCK_HELD DESK_RELATED_WAIT=5 bash tests/related.sh 2>&1); rc=$?
check "DS-924 AC3 (real wrapper) under a wrapper that exports no marker, the holder file keeps it in its slot" '[ $rc -eq 0 ] && ran a && [[ "$out" != *"taking a test slot"* ]]'
# That older wrapper's untimed one-slot path ran `flock <lock> <command>`, naming the run in no file: the
# flock(1) running it as its child is enough.
if command -v flock >/dev/null 2>&1; then
  out=$(cd "$R" && flock "$DESK_LOCK_DIR/desk-test.lock" env -u DESK_LOCK_HELD DESK_RELATED_WAIT=5 bash tests/related.sh 2>&1); rc=$?
  check "DS-924 AC3 run by flock(1) on the test lock, as an older wrapper did, it takes no second slot" '[ $rc -eq 0 ] && ran a && [[ "$out" != *"taking a test slot"* ]]'
else
  echo "skip DS-924 AC3 under flock(1): no flock here (test_gate.mjs checks inSlot's flock rule)"
fi
rm -f "$M" "$M.go"
bash "$WL" test -- sh -c ": > '$M'; while [ ! -e '$M.go' ]; do sleep 0.1; done" & holder=$!
for _ in $(seq 1 100); do [ -e "$M" ] && break; sleep 0.1; done
out=$(cd "$R" && DESK_RELATED_WAIT=1 bash tests/related.sh 2>&1); rc=$?
: > "$M.go"; wait "$holder"
check "DS-924 AC4 (real wrapper) past the deadline it exits 75 and says why" \
  '[ $rc -eq 75 ] && [[ "$out" == *"gave up waiting for the test lock after 1s"*"related: timed out after 1s waiting for a test slot, so no suite ran"* ]] && ! ran a'

echo "related: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
