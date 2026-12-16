#!/usr/bin/env bash
# suite: merged tickets and the holds behind them (plan-batch keeps a done record, merged records done, release ends a merged hold, a person-merged spine releases)
# layer: L2
# covers: desk/bin/queue.mjs desk/bin/plan-batch.mjs desk/bin/merge-driver.sh
# A ticket whose PR merged into the batch base is done, and what waits on it is released: a plan seeded
# over a done ticket keeps it done, `queue.mjs merged --pr` records done a ticket left waiting for a
# worker on its own merged PR, `queue.mjs release` ends a dependency hold whose blockers have all
# merged, and the merge driver's release_chain releases what a spine the person merged by hand held.
# Scratch HOME, state, queue and a fake gh only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-merged-holds.XXXXXX")"; mkdir -p "$T/home" "$T/state/triage" "$T/fakebin"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_JIRA_NAME AUTOPILOT_WRITE_QUEUE
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     rc=${rc:-} out: ${out:-}"; fi; }
trap 'rm -rf "$T"' EXIT

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 1. Who you are
| Field | Value |
|---|---|
| GitHub handle | \`me\` |
| Jira display name | \`Me\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-merge\` | merge | \`no\` | \`yes\` |
| \`pr-merge-green\` | merge | \`no\` | \`yes\` |

## 4. Tracker, tools and team
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Ticket key pattern | \`KAN-[0-9]+\` |
| Local database | \`none\` |
| Merge method | \`squash\` |
| Required checks | \`none\` |
| Merge holds | \`none\` |
EOF
export DESK_CONFIG="$T/config.md" DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json"
cd "$T/repo" || exit 1

# GitHub lists no merged PR: every merge the driver reads here is the one the queue records.
cat > "$T/fakebin/gh" <<'GH'
#!/usr/bin/env bash
if [ "$1 $2" = "pr list" ]; then echo '[]'; exit 0; fi
echo '{}'
GH
chmod +x "$T/fakebin/gh"
q(){ node "$B/queue.mjs" "$@" >/dev/null 2>&1; }
qg(){ jq -r ".tickets[\"$1\"]$2" "$DESK_QUEUE"; }
first(){ jq -r '.tickets | keys_unsorted | .[0]' "$DESK_QUEUE"; }
md(){ out=$(PATH="$T/fakebin:$PATH" MERGE_DRIVER_RELEASE_ONLY=1 bash "$B/merge-driver.sh" --tickets "$*" 2>&1); rc=$?; }
hold(){ q set "$1" "held_by=$2"; q park "$1" "held by orchestrator: blocked by ${2//|/, } (Jira link) — starts once their PRs merge"; }
# done_merged <KEY> <PR>: done on its PR, merged into the base, as the pass records it.
done_merged(){ q add "$1" Task A; q set "$1" "branch=feat/$1" state=done "result.pr=$2" "pr_status={\"pr\":$2,\"state\":\"MERGED\"}"; q merged "$1" 2026-12-15T13:02:28.000Z --pr "$2"; }
rec(){ printf '{"ticket": "%s", "type": "Task", "lane": "A", "size": "S", "summary": "s", "branch": "feat/%s", "files_in_scope": ["src/%s"], "unknowns": [], "blockers": %s}\n' \
  "$1" "$1" "$1" "${2:-[]}" > "$T/state/triage/$1.json"; }

# ---- a plan seeded over a ticket already done and merged keeps it done ----------------------------
q init seed
done_merged KAN-1 11
rec KAN-1; rec KAN-2 '[{"key": "KAN-1", "category": "new"}]'
out=$(AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" KAN-1 KAN-2 2>&1); rc=$?
check "plan-batch seeds the batch"                                    '[ $rc -eq 0 ] && [ "$(qg KAN-2 .state)" != null ]'
check "a ticket done and merged before the seed stays done, its PR and merge kept" \
  '[ "$(qg KAN-1 .state)" = done ] && [ "$(qg KAN-1 .result.pr)" = 11 ] && [ "$(qg KAN-1 .merged_at)" != null ] && [ "$(qg KAN-1 .park)" = null ]'
check "and the seed says it kept it"                                  '[[ "$out" == *"KAN-1 is done in the queue already: kept as it is"* ]]'

# ---- merged --pr on a ticket the queue left waiting for a worker on its own merged PR ---------------
q init revived
q add KAN-3 Task A; q set KAN-3 branch=feat/KAN-3 state=triaged result.pr=13 'pr_status={"pr":13,"state":"MERGED"}' merged_at=2026-12-15T13:02:28.000Z
q add KAN-4 Task A; q set KAN-4 branch=feat/KAN-4 state=triaged; hold KAN-4 KAN-3
md KAN-3 KAN-4
check "before: triaged on a merged PR reads as gone round again, so the driver holds what waits on it" '[ $rc -eq 0 ] && [ "$(qg KAN-4 .state)" = parked ]'
out=$(node "$B/queue.mjs" merged KAN-3 --pr 13 2>&1); rc=$?
check "merged --pr on its own PR records it done, its park and handoff cleared" \
  '[ $rc -eq 0 ] && [ "$(qg KAN-3 .state)" = done ] && [ "$(qg KAN-3 .park)" = null ] && [[ "$out" == *"KAN-3 was triaged with its PR #13 merged: recorded done"* ]]'
check "and names what waits on it, for the merge driver to release"   '[[ "$out" == *"held behind it: KAN-4; every blocker of KAN-4 has merged"* ]]'
md KAN-3 KAN-4
check "the merge driver then releases the ticket held behind it, to the front" \
  '[ "$(qg KAN-4 .state)" = triaged ] && [ "$(qg KAN-4 .held_by)" = null ] && [ "$(first)" = KAN-4 ] && [[ "$out" == *"RELEASED KAN-4"* ]]'
# A rework a requeue sent on keeps the merged PR as merged_pr: merged on that PR again changes nothing.
q add KAN-5 Task A; q set KAN-5 branch=feat/KAN-5 state=triaged result.pr=15 merged_pr=15 merged_at=2026-12-15T13:02:28.000Z
out=$(node "$B/queue.mjs" merged KAN-5 --pr 15 2>&1); rc=$?
check "a rework requeued after its PR merged stays triaged"           '[ $rc -eq 0 ] && [ "$(qg KAN-5 .state)" = triaged ] && [[ "$out" != *"recorded done"* ]]'
# Another PR merging (one that shipped it from another ticket's branch) is not its own: its state stays.
q add KAN-6 Task A; q set KAN-6 branch=feat/KAN-6 state=triaged result.pr=16
q merged KAN-6 --pr 99
check "a PR that is not its own leaves its state"                     '[ "$(qg KAN-6 .state)" = triaged ]'

# ---- release ends a dependency hold whose blockers have all merged -----------------------------------
q init release
done_merged KAN-7 17
q add KAN-8 Task A; q set KAN-8 branch=feat/KAN-8 state=triaged result.pr=18 'pr_status={"pr":18,"state":"OPEN"}'
q add KAN-9 Task A; q set KAN-9 branch=feat/KAN-9 state=triaged freed_from=KAN-20; hold KAN-9 'KAN-7|KAN-8'
out=$(node "$B/queue.mjs" release KAN-9 2>&1); rc=$?
check "release refuses a hold with a blocker not merged, naming it, and writes nothing" \
  '[ $rc -ne 0 ] && [[ "$out" == *"KAN-9 is held behind KAN-8, which has not merged"* ]] && [ "$(qg KAN-9 .state)" = parked ] && [ "$(qg KAN-9 .held_by)" = "KAN-7|KAN-8" ]'
out=$(node "$B/queue.mjs" requeue KAN-9 2>&1); rc=$?
check "requeue still sends a held ticket to release"                  '[ $rc -ne 0 ] && [[ "$out" == *"release it rather than requeue it"* ]]'
q set KAN-8 state=done 'pr_status={"pr":18,"state":"MERGED"}'; q merged KAN-8 --pr 18
out=$(node "$B/queue.mjs" release KAN-9 2>&1); rc=$?
check "every blocker merged, release ends the hold: triaged, held_by and freed_from cleared, at the front" \
  '[ $rc -eq 0 ] && [ "$(qg KAN-9 .state)" = triaged ] && [ "$(qg KAN-9 .park)" = null ] && [ "$(qg KAN-9 .held_by)" = null ] && [ "$(qg KAN-9 .freed_from)" = null ] && [ "$(first)" = KAN-9 ] && [[ "$out" == *"KAN-9 released: every blocker merged (KAN-7, KAN-8)"* ]]'
# A blocker in no batch (held_outside) is pass.mjs's to lift once it is Done on the base.
q add KAN-10 Task A; q set KAN-10 branch=feat/KAN-10 state=triaged held_outside=OUT-1; hold KAN-10 KAN-7
q set KAN-10 held_outside=OUT-1
out=$(node "$B/queue.mjs" release KAN-10 2>&1); rc=$?
check "a hold with a blocker in no batch is refused, naming it"       '[ $rc -ne 0 ] && [[ "$out" == *"KAN-10 is held behind OUT-1"* ]] && [ "$(qg KAN-10 .state)" = parked ]'
q add KAN-11 Task A; q set KAN-11 state=triaged; q park KAN-11 "which copy?"
out=$(node "$B/queue.mjs" release KAN-11 2>&1); rc=$?
check "a park that is not a hold is not released"                     '[ $rc -ne 0 ] && [[ "$out" == *"nothing to release"* ]] && [ "$(qg KAN-11 .state)" = parked ]'

# ---- a feature spine the person merged by hand releases what it holds ----------------------------
q init spine
done_merged KAN-12 22
q add KAN-13 Task A; q set KAN-13 branch=feat/KAN-13 state=done result.pr=23 'pr_status={"pr":23,"state":"MERGED"}'; q merged KAN-13 --pr 23
q add KAN-14 Task A; q set KAN-14 branch=feat/KAN-14 state=triaged; hold KAN-14 'KAN-13|KAN-12'
q set-batch feature=true spine=KAN-12
md KAN-12 KAN-13 KAN-14
check "a spine done with its merge recorded and never approved releases what it holds" \
  '[ "$(qg KAN-12 .approved)" = null ] && [ "$(qg KAN-14 .state)" = triaged ] && [[ "$out" == *"RELEASED KAN-14"* ]]'
# One still parked for approval holds, whatever GitHub says of its PR.
q add KAN-15 Task A; q set KAN-15 branch=feat/KAN-15 state=done result.pr=25 'spine_check={"ok":true,"problems":[]}'
q park KAN-15 "spine awaiting approval: PR #25"
q add KAN-16 Task A; q set KAN-16 branch=feat/KAN-16 state=triaged; hold KAN-16 KAN-15
q set-batch spine=KAN-15
md KAN-15 KAN-16
check "a spine still parked for approval releases nothing"            '[ $rc -eq 0 ] && [ "$(qg KAN-16 .state)" = parked ] && [[ "$out" != *"RELEASED KAN-16"* ]]'

echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
