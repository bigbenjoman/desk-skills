#!/usr/bin/env bash
# suite: merge driver: merge holds and the person's steps (offline, fake gh)
# layer: L3
# budget: 470 DS-1418 (391 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: §4 Merge
# holds (code owners and hold checks too), a green PR held on the person's step or instruction, and
# a green feature merged with no GitHub approval.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"
# confirmed <pr> [<dir>]: the PR already seen green at its head on an earlier loop (merge-driver.sh's
# green-<n> record, dated 0, in <dir>, by default $SD), so one loop does what a confirming loop and then
# the merging one did: each merge-driver.sh loop is several CPU seconds.
confirmed(){ local d="${2:-$SD}"; mkdir -p "$d"; printf '%s 0\n' "$(jq -r --arg n "$1" '.[$n].sha' "$T/prs.json")" > "$d/green-$1"; }

# ---- DS-377: a §4 Merge holds path holds a PR into the default branch, never one into a feature base --
sed -e 's/| Merge holds | `none` |/| Merge holds | `infra\/**: deploys the infrastructure on merge` |/' "$T/config.md" > "$T/config-holds.md"
SHA51=e111111111111111111111111111111111111111; SHA52=e222222222222222222222222222222222222222
cat > "$T/prs.json" <<EOF
{
  "151": { "head": "fix/T-51", "base": "feat/epics", "sha": "$SHA51", "state": "open", "draft": false, "files": ["infra/main.tf"], "checks": [["test", "SUCCESS"]] },
  "152": { "head": "fix/T-52", "base": "main", "sha": "$SHA52", "state": "open", "draft": false, "files": ["infra/main.tf", "src/a.ts"], "checks": [["test", "SUCCESS"]] }
}
EOF
held_on(){ DESK_CONFIG="$T/config-holds.md" node "$B/gate.mjs" held 151 --repo acme/widgets "$@" | jq -r '[.holds[].glob] | join(",")'; }
check "DS-2018 gate.mjs held reads no hold on a PR into a feature base, and with --any-base, as for a PR no ticket owns, it does" \
  '[ -z "$(held_on)" ] && [ "$(held_on --any-base)" = "infra/**" ]'
hloop(){ out=$(DESK_CONFIG="$T/config-holds.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$1" 2>&1); rc=$?; }
# set-batch asks origin for the base, and this repo has none, so the base is written as set-batch would.
q init merge-holds-feature; jq '.base = "feat/epics"' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
q add T-51 Bug A; q set T-51 branch=fix/T-51 state=done result.pr=151
: > "$T/merges.log"
confirmed 151; hloop T-51
check "DS-377 AC1: a held path into a feature base merges, pinned to its head" '[ "$(merged)" = 151 ] && grep -qx "151 feat/epics $SHA51" "$T/merges.log"'
check "DS-377 AC1: the log says the hold falls on the base'\''s own PR, and nothing is left for the person" 'echo "$out" | grep -q "#151 touches §4 Merge holds (deploys the infrastructure on merge — infra/\*\*, 1 file(s), e.g. infra/main.tf), but its base feat/epics is not main, so merging it deploys nothing" && [ "$(qf T-51 .merge_blocked)" = null ]'
check "DS-377 the hold it merged past goes with the ticket, for the base'\''s own PR into main" '[ "$(qf T-51 .promotion_hold)" = "deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf" ] && echo "$out" | grep -q "#151 §4 Merge holds recorded for feat/epics'\''s own PR"'
q init merge-holds-main
q add T-52 Bug A; q set T-52 branch=fix/T-52 state=done result.pr=152
confirmed 152; hloop T-52
check "DS-377 AC2: a held path into the default branch is still held for a person" '[ "$(merged)" = 151 ] && echo "$out" | grep -q "#152 HELD by §4 Merge holds — a person merges it"'
check "DS-377 AC2: the record leads with the hold'\''s reason from the row" '[ "$(qf T-52 .merge_blocked)" = "merge hold: deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf" ]'
check "a merge hold's note reads as a hold" 'note_is hold T-52'
# A merge hold stops only the merge: a held PR that is red still has its red check rerun, under §3
# ci-rerun and rerun.sh's cap, so an intermittent failure reaches the person green, and a red in its own
# code spends the reruns the pass's fix tries wait on.
sed -e 's/^| `ci-rerun` .*$/| `ci-rerun` | Rerun CI | `yes` | `yes` |/' "$T/config-holds.md" > "$T/config-holds-rr.md"
SHA53=e333333333333333333333333333333333333333
jq --arg s "$SHA53" '. + { "153": { "head": "fix/T-53", "base": "main", "sha": $s, "state": "open", "draft": false, "files": ["infra/main.tf"], "checks": [["test", "FAILURE", 9531]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-holds-rerun
q add T-53 Bug A; q set T-53 branch=fix/T-53 state=done result.pr=153
: > "$T/gh.log"
out=$(DESK_CONFIG="$T/config-holds-rr.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
check "a held PR whose required check failed is still rerun once, with --failed, and stays held" '[ "$(grep -c "run rerun 9531 --repo acme/widgets --failed" "$T/gh.log")" = 1 ] && echo "$out" | grep -q "#153 HELD by §4 Merge holds — a person merges it" && echo "$out" | grep -q "#153 red at e33333333 under its merge hold" && [ "$(grep -cx test "$SD/reruns-153-$SHA53")" = 1 ]'
out=$(DESK_CONFIG="$T/config-holds-rr.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
check "the next loop, inside the rerun cooldown, does not rerun it again" '[ "$(grep -c "run rerun 9531" "$T/gh.log")" = 1 ]'
printf 'test\ntest\n' > "$SD/reruns-153-$SHA53"
out=$(DESK_CONFIG="$T/config-holds-rr.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
check "with its reruns spent at the head, it is not rerun again" '[ "$(grep -c "run rerun 9531" "$T/gh.log")" = 1 ]'
jq '.["153"].checks = [["test", "SUCCESS", 9532]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
: > "$T/gh.log"
out=$(DESK_CONFIG="$T/config-holds-rr.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
check "a held PR that is green is not rerun, and stays held" '! grep -q "run rerun" "$T/gh.log" && echo "$out" | grep -q "#153 HELD by §4 Merge holds — a person merges it"'

# DS-657: a PR under two holds with no routine: the record quotes the first and counts the other, so
# needs-you never reads the first one's step as the last.
sed -e 's/| Merge holds | `none` |/| Merge holds | `infra\/**: deploys the infrastructure on merge` `src\/**: Ben signs off in docs\/signoff.md` |/' "$T/config.md" > "$T/config-holds2.md"
q init merge-holds-two
q add T-53 Bug A; q set T-53 branch=fix/T-52 state=done result.pr=152
out=$(DESK_CONFIG="$T/config-holds2.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
out=$(DESK_CONFIG="$T/config-holds2.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1)
check "DS-657 a PR under two holds with no routine: the record quotes the first and counts the other" '[ "$(qf T-53 .merge_blocked)" = "merge hold: deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf (and 1 more merge hold(s))" ]'
# DS-1861: whether every hold it counted wants only an approval is recorded with the note, afresh on each loop,
# so a §4 Merge holds row edited with no push is read too.
tworow(){ sed -e "s/| Merge holds | \`none\` |/| Merge holds | \`infra\/**: a code owner must approve it\` \`src\/**: $1\` |/" "$T/config.md" > "$T/config-holds3.md"
  out=$(DESK_CONFIG="$T/config-holds3.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-53 2>&1); }
COUNTS="merge hold: a code owner must approve it (no CODEOWNERS on main, so held) — infra/**, 1 file(s), e.g. infra/main.tf (and 1 more merge hold(s))"
tworow "needs an approving review"
check "DS-1861 AC1 two holds that each want an approval are recorded as wanting only that" '[ "$(qf T-53 .merge_blocked)" = "$COUNTS" ] && [ "$(qf T-53 .merge_blocked_approval)" = true ]'
check "DS-1938 AC1 with the commit it was read at" '[ "$(qf T-53 .merge_blocked_head)" = "$SHA52" ]'
tworow "workflow change"
check "DS-1861 AC1 the same note at the same commit, counting a hold that wants more, is recorded as not" '[ "$(qf T-53 .merge_blocked)" = "$COUNTS" ] && [ "$(qf T-53 .merge_blocked_approval)" = false ]'
printf '%s' "echo 'edited' >> '$T/config-holds3.md'" > "$T/gh.atlist"
tworow "needs an approving review"
check "DS-1938 AC2 with the config edited since the loop began, no commit is recorded, so a pass's read under the edited row still counts" '[ ! -e "$T/gh.atlist" ] && [ "$(tail -1 "$T/config-holds3.md")" = edited ] && [ "$(qf T-53 .merge_blocked_approval)" = true ] && [ "$(qf T-53 .merge_blocked_head)" = null ]'

# DS-1097 AC3: a file list neither gh (after its retries) nor git can give leaves the PR unmerged and
# unevaluated, with no hold and nothing for the person, and its armed auto-merge disarmed.
SHA54=e444444444444444444444444444444444444444
jq --arg s "$SHA54" '. + { "154": { "head": "fix/T-54", "base": "main", "sha": $s, "state": "open", "draft": false, "autoMerge": true, "files": "unreadable", "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-holds-unread
q add T-54 Bug A; q set T-54 branch=fix/T-54 state=done result.pr=154
: > "$T/merges.log"; : > "$T/gh.log"
hloop T-54
check "DS-1097 AC3: gh and git both failing, the PR is not merged and is logged as not evaluated, with no HELD line" \
  '[ ! -s "$T/merges.log" ] && echo "$out" | grep -q "#154 could not be evaluated: PR #154'\''s files could not be read from gh or git" && ! echo "$out" | grep -q "#154 HELD"'
check "DS-1097 AC3: and no person item is raised" '[ "$(qf T-54 .merge_blocked)" = null ]'
check "DS-1097 AC3: its armed auto-merge is disarmed, as a hold would have it" 'grep -q "^pr merge 154 --repo acme/widgets --disable-auto" "$T/gh.log"'

# DS-1307: GitHub's auto-merge waits only for required checks, so one armed while §4 Merge extra checks
# names a check is turned off, and the driver holds the merge until that check passes on the head.
awk '{ print } /^\| Required checks \|/ { print "| Merge extra checks | `mac` |" }' "$T/config.md" > "$T/config-extra.md"
SHA55=e555555555555555555555555555555555555555
jq --arg s "$SHA55" '. + { "155": { "head": "fix/T-55", "base": "main", "sha": $s, "state": "open", "draft": false, "autoMerge": true, "files": ["src/a.ts"], "checks": [["test", "SUCCESS"], ["mac", "SKIPPED", 9550], ["mac", "QUEUED", 9551]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-extra-armed
q add T-55 Bug A; q set T-55 branch=fix/T-55 state=done result.pr=155
xloop(){ out=$(DESK_CONFIG="$T/config-extra.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-55 2>&1); }
: > "$T/merges.log"; : > "$T/gh.log"
# GitHub refusing to turn it off: the PR is still armed, said so, and not merged by the driver.
jq '.["155"].refuseDisarm = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
xloop
check "DS-1307 AC1: a disarm GitHub refuses is logged as still armed, never as disarmed" \
  'echo "$out" | grep -qF "#155 auto-merge is still armed: GitHub refused to turn it off" && ! echo "$out" | grep -q "#155 auto-merge disarmed" && [ "$(jq -r '"'"'.["155"].autoMerge'"'"' "$T/prs.json")" = true ] && [ ! -s "$T/merges.log" ]'
jq '.["155"].refuseDisarm = false' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
xloop; first="$out"; xloop
check "DS-1307 AC1: an armed auto-merge with a Merge extra check named is disarmed, naming the check" \
  'grep -q "^pr merge 155 --repo acme/widgets --disable-auto" "$T/gh.log" && echo "$first" | grep -qF "#155 auto-merge disarmed: §4 Merge extra checks names \"mac\"" && [ "$(jq -r '"'"'.["155"].autoMerge'"'"' "$T/prs.json")" = false ]'
check "DS-1307 AC1: and the disarm is recorded in the merge log" \
  'grep "\"pr\":\"155\"" "$HOME/.desk-autopilot/merges.jsonl" | grep -q "\"event\":\"disarmed\""'
check "DS-1307 AC1: with the extra check queued after the draft'\''s skip, the driver holds the merge and names it" \
  '[ ! -s "$T/merges.log" ] && echo "$out" | grep -qF "#155 not green yet (pending): merge extra check \"mac\" is queued"'
jq '.["155"].checks = [["test", "SUCCESS"], ["mac", "SKIPPED", 9550], ["mac", "SUCCESS", 9551]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
: > "$T/gh.log"
confirmed 155; xloop
check "DS-1307 AC3: once the extra check passed, the driver merges it as today, pinned to its head" \
  '[ "$(merged)" = 155 ] && grep -qx "155 main $SHA55" "$T/merges.log" && ! grep -q "disable-auto" "$T/gh.log"'

# ---- a code-owner hold whose every owner is the merging account holds nothing --------------------
sed -e 's/| Merge holds | `none` |/| Merge holds | `frontend\/**: CODEOWNERS path, needs your code-owner approval` |/' "$T/config.md" > "$T/config-co.md"
mkdir -p "$T/contents/.github"; printf '* @Tester\nfrontend/b/ @tester @alice\n' > "$T/contents/.github/CODEOWNERS"
SHA71=a711111111111111111111111111111111111111; SHA72=a722222222222222222222222222222222222222
cat > "$T/prs.json" <<EOF
{
  "171": { "head": "fix/T-71", "base": "main", "sha": "$SHA71", "state": "open", "draft": false, "files": ["frontend/a.ts", "frontend/c/d.ts"], "checks": [["test", "SUCCESS"]] },
  "172": { "head": "fix/T-72", "base": "main", "sha": "$SHA72", "state": "open", "draft": false, "files": ["frontend/b/x.ts"], "checks": [["test", "SUCCESS"]] }
}
EOF
coloop(){ out=$(DESK_CONFIG="$T/config-co.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$1" 2>&1); rc=$?; }
q init merge-holds-codeowners
q add T-72 Bug A; q set T-72 branch=fix/T-72 state=done result.pr=172
: > "$T/merges.log"
confirmed 172; coloop T-72
check "DS-413 AC2: a code-owner hold another person owns stays held" '[ -z "$(merged)" ] && echo "$out" | grep -q "#172 HELD by §4 Merge holds — a person merges it"'
check "DS-413 AC2: the record names that owner'\''s approval" '[ "$(qf T-72 .merge_blocked)" = "merge hold: CODEOWNERS path, needs your code-owner approval (code-owner approval from @alice) — frontend/**, 1 file(s), e.g. frontend/b/x.ts" ]'
q add T-71 Bug A; q set T-71 branch=fix/T-71 state=done result.pr=171 "merge_blocked=merge hold: CODEOWNERS path, needs your code-owner approval — frontend/**, 2 file(s), e.g. frontend/a.ts"
coloop T-71
check "DS-413 AC1: a code-owner hold the merging account alone owns is met, and says so" 'echo "$out" | grep -q "#171 §4 Merge holds met with no person: CODEOWNERS path, needs your code-owner approval (every code owner is @tester, the merging account) — frontend/\*\*" && ! echo "$out" | grep -q "#171 HELD"'
check "DS-413 AC1: its old merge-hold record is cleared, so needs-you lists nothing" '[ "$(qf T-71 .merge_blocked)" = null ]'
coloop T-71
check "DS-413 AC1: it merges pinned to its head" '[ "$(merged)" = 171 ] && grep -qx "171 main $SHA71" "$T/merges.log"'
check "DS-413 AC1: CODEOWNERS is read from the PR'\''s base" 'grep -q "contents/.github/CODEOWNERS?ref=main" "$T/gh.log"'
SHA73=a733333333333333333333333333333333333333
cat > "$T/prs.json" <<EOF
{ "173": { "head": "fix/T-73", "base": "feat/epics", "sha": "$SHA73", "state": "open", "draft": false, "files": ["frontend/a.ts"], "checks": [["test", "SUCCESS"]] } }
EOF
q init merge-holds-codeowners-feature; jq '.base = "feat/epics"' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
q add T-73 Bug A; q set T-73 branch=fix/T-73 state=done result.pr=173
: > "$T/gh.log"
confirmed 173; coloop T-73
check "DS-413 a code-owner hold into a batch base is carried whole for the base'\''s own PR, never met against the batch base" '[ "$(qf T-73 .promotion_hold)" = "CODEOWNERS path, needs your code-owner approval — frontend/**, 1 file(s), e.g. frontend/a.ts" ] && ! grep -q "contents/.github/CODEOWNERS" "$T/gh.log"'

# ---- DS-1157: a hold that names a hold check desk ships is run by the driver, then merged pinned to the head --
# Stub handlers stand in for desk's registry (host-actions.mjs DESK_HOST_ACTIONS_REGISTRY): plan-read
# records what it was given and fails for PR 192, as a check that finds a problem.
cat > "$T/stub-handlers.mjs" <<EOF
export const handlers = [{
  id: 'plan-read', capability: 'read', hold: true, bins: ['sh'],
  params: { repo: { type: 'string' }, pr: { type: 'integer' }, head: { type: 'string' } },
  run: (p) => ({ bin: 'sh', args: ['-c', 'echo "\$1 \$2 \$3 \$(pwd)" >> "\$0"; echo reading the plan; [ "\$2" = 192 ] && { echo "staging refused the migration" >&2; exit 3; }; echo plan clean', '$T/check.ran', p.repo, String(p.pr), p.head] }),
}];
EOF
SHA91=d911111111111111111111111111111111111111; SHA92=d922222222222222222222222222222222222222; SHA93=d933333333333333333333333333333333333333
sed -e "s#| Merge holds | \`none\` |#| Merge holds | \`db/**: apply the migration to staging and production first; desk checks: plan-read\` \`infra/**: deploys the infrastructure on merge\` \`ops/**: run it first; desk runs: touch $T/command.ran\` |#" "$T/config.md" > "$T/config-routine-off.md"
sed -e '/^| `pr-ready` |/a\
| `merge-hold-routine` | Run hold checks | `no` | `yes` |
' "$T/config-routine-off.md" > "$T/config-routine.md"
cat > "$T/prs.json" <<EOF
{ "191": { "head": "fix/T-91", "base": "main", "sha": "$SHA91", "state": "open", "draft": false, "files": ["db/up.sql"], "checks": [["test", "SUCCESS"]] },
  "192": { "head": "fix/T-92", "base": "main", "sha": "$SHA92", "state": "open", "draft": false, "files": ["db/down.sql"], "checks": [["test", "SUCCESS"]] },
  "193": { "head": "fix/T-93", "base": "main", "sha": "$SHA93", "state": "open", "draft": false, "files": ["db/up.sql", "infra/main.tf"], "checks": [["test", "SUCCESS"]] },
  "195": { "head": "fix/T-95", "base": "main", "sha": "$SHA93", "state": "open", "draft": false, "files": ["ops/run.sh"], "checks": [["test", "SUCCESS"]] } }
EOF
rloop(){ out=$(DESK_HOST_ACTIONS_REGISTRY="$T/stub-handlers.mjs" DESK_CONFIG="$T/$1" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$2" 2>&1); rc=$?; }
q init merge-hold-check
for k in T-91 T-92 T-93 T-95; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; rm -f "$T/check.ran"
rloop config-routine-off.md T-91; rloop config-routine-off.md T-91
check "DS-1157: with §3 merge-hold-routine unset, the check is not run and the PR is not merged" '[ -z "$(merged)" ] && [ ! -f "$T/check.ran" ] && echo "$out" | grep -q "#191 HELD by §4 Merge holds — its check is not run, §3 merge-hold-routine is no"'
check "DS-1157: the record names the hold'\''s step and its check" '[ "$(qf T-91 .merge_blocked)" = "merge hold: apply the migration to staging and production first — db/**, 1 file(s), e.g. db/up.sql; check \`plan-read\` not run: §3 merge-hold-routine is no" ]'
check "so does one whose check was not run" 'note_is hold T-91'
check "DS-1157 AC4: held for a person and green, the ticket records the head for one push" '[ "$(qf T-91 .hold_green.head)" = "$SHA91" ] && [ "$(qf T-91 .hold_green.pr)" = 191 ]'
rloop config-routine.md T-91
check "DS-1157 AC1: green and held a first loop, the check waits for the head to be confirmed, and the push record goes" '[ -z "$(merged)" ] && [ ! -f "$T/check.ran" ] && [ "$(qf T-91 .merge_blocked)" = null ] && [ "$(qf T-91 .hold_green)" = null ] && echo "$out" | grep -q "#191 green at .* — confirming on the next loop"'
rloop config-routine.md T-91
check "DS-1157 AC1: the check runs once, given the repo, the PR and the head, from a folder the driver owns" '[ "$(cut -d" " -f1-3 "$T/check.ran")" = "acme/widgets 191 $SHA91" ] && [ "$(cut -d" " -f4 "$T/check.ran")" = "$(cd "$SD" && pwd -P)/hold-check-191-$SHA91-plan-read" ]'
check "DS-1157 AC1: its pass lets the PR merge, pinned to that head, with nothing left for the person" '[ "$(merged)" = 191 ] && grep -qx "191 main $SHA91" "$T/merges.log" && [ "$(qf T-91 .merge_blocked)" = null ] && echo "$out" | grep -q "#191 check plan-read passed at ${SHA91:0:9}"'
rloop config-routine.md T-92; o1=$out; rloop config-routine.md T-92; out="$o1
$out"
check "DS-1157 AC3: a check that fails leaves the PR unmerged" '[ "$(merged)" = 191 ] && echo "$out" | grep -q "#192 its §4 Merge holds check plan-read FAILED at ${SHA92:0:9}: handler plan-read exited 3: staging refused the migration"'
check "DS-1157 AC3: it is held for a person as today, the record naming the check and why" '[ "$(qf T-92 .merge_blocked)" = "merge hold: apply the migration to staging and production first — db/**, 1 file(s), e.g. db/down.sql; check \`plan-read\` failed at ${SHA92:0:9}: handler plan-read exited 3: staging refused the migration" ] && [ "$(qf T-92 .hold_green.head)" = "$SHA92" ]'
check "and one whose check failed" 'note_is hold T-92'
rloop config-routine.md T-92
check "DS-1157 AC3: a check that failed is not run again at the same head" '[ "$(grep -c " 192 " "$T/check.ran")" = 1 ] && [ "$(merged)" = 191 ] && qf T-92 .merge_blocked | grep -q "failed at ${SHA92:0:9}:"'
rloop config-routine.md T-93; rloop config-routine.md T-93
check "DS-1157: a PR that also touches a hold with no check is the person'\''s, and no check runs" '! grep -q " 193 " "$T/check.ran" && [ "$(merged)" = 191 ] && echo "$out" | grep -q "#193 HELD by §4 Merge holds — a person merges it, after its step: apply the migration"'
check "DS-1157: its record still leads with the check hold'\''s step, and names the hold with no check" '[ "$(qf T-93 .merge_blocked)" = "merge hold: apply the migration to staging and production first — db/**, 1 file(s), e.g. db/up.sql; check \`plan-read\` not run: it also touches a hold no check clears: deploys the infrastructure on merge — infra/**, 1 file(s), e.g. infra/main.tf" ]'
check "DS-1157 AC4: and, green, its head is recorded once for the push" '[ "$(qf T-93 .hold_green.head)" = "$SHA93" ]'
confirmed 195; rloop config-routine.md T-95
check "DS-1157 AC2: a hold carrying command text runs nothing and holds the PR for a person" '[ ! -e "$T/command.ran" ] && [ "$(merged)" = 191 ] && echo "$out" | grep -q "#195 HELD by §4 Merge holds — a person merges it, after its step: run it first — ops/\*\*"'
# A held PR that goes red at the same head keeps its record, so green there again is no second push.
at93=$(qf T-93 .hold_green.at)
jq '.["193"].checks = [["test", "FAILURE", 1931]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rloop config-routine.md T-93
check "DS-1157 AC4: a held PR red at the head it was pushed for keeps its push record, marked not green" '[ "$(qf T-93 .hold_green.head)" = "$SHA93" ] && [ "$(qf T-93 .hold_green.at)" = "$at93" ] && [ "$(qf T-93 ".hold_green.green | type")" = boolean ] && [ "$(qf T-93 .hold_green.green)" = false ]'
jq '.["193"].checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rloop config-routine.md T-93
check "DS-1157 AC4: green again at that head, the record is the one already pushed, green again, not a new one" '[ "$(qf T-93 .hold_green.head)" = "$SHA93" ] && [ "$(qf T-93 .hold_green.at)" = "$at93" ] && [ "$(qf T-93 .hold_green.green)" = true ]'
# A new head that is not green is a different change: its record goes.
jq '.["193"].sha = "d939999999999999999999999999999999999999" | .["193"].checks = [["test", "FAILURE", 1932]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rloop config-routine.md T-93
check "DS-1157 AC4: a held PR not green at a new head clears its push record" '[ "$(qf T-93 .hold_green)" = null ]'
jq --arg s "$SHA93" '.["193"].sha = $s | .["193"].checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
# The row is read when the PR is about to merge, not from the config as the driver started.
jq --arg s "$SHA92" '. + { "194": { head: "fix/T-94", base: "main", sha: $s, state: "open", draft: false, files: ["db/up.sql"], checks: [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-94 Bug A; q set T-94 branch=fix/T-94 state=done result.pr=194
cp "$T/config-routine.md" "$T/config-routine-live.md"
rloop config-routine-live.md T-94
printf '%s' "cp '$T/config-routine-off.md' '$T/config-routine-live.md'" > "$T/gh.midloop"
rloop config-routine-live.md T-94
check "DS-791 AC2: merge-hold-routine revoked while the driver runs, the check is not run and the PR not merged" '[ ! -e "$T/gh.midloop" ] && [ "$(merged)" = 191 ] && ! grep -q " 194 " "$T/check.ran" && echo "$out" | grep -q "#194 HELD by §4 Merge holds — its check is not run, §3 merge-hold-routine is now no"'
# AC5: a red-main repair PR under a check hold has its check run, and merges on its pass.
RKEY=base-red-main-20261201120000; SHA96=d966666666666666666666666666666666666666
# #194, held above only by the revoked row, would merge first under config-routine.md and take this loop's merge.
jq --arg s "$SHA96" '."194".state = "closed" | . + { "196": { head: "fix/base-red-main-20261201120000", base: "main", sha: $s, state: "open", draft: false, files: ["db/fix.sql"], checks: [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add "$RKEY" Bug A; q set "$RKEY" "branch=fix/$RKEY" state=done result.pr=196
confirmed 196; rloop config-routine.md "$RKEY"
check "DS-1157 AC5: a red-main repair PR under a check hold has its check run, and merges on its pass" 'grep -q "acme/widgets 196 $SHA96" "$T/check.ran" && grep -qx "196 main $SHA96" "$T/merges.log"'

# ---- DS-407: the person's step in no batch holds a green PR's merge, and lifting it lets it merge --
SHA61=f111111111111111111111111111111111111111
cat > "$T/prs.json" <<EOF
{ "161": { "head": "fix/T-61", "base": "main", "sha": "$SHA61", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] } }
EOF
q init merge-after-step
q add T-61 Story A; q set T-61 branch=fix/T-61 state=done result.pr=161 merge_after=KAN-729
: > "$T/merges.log"
sloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-61 2>&1); rc=$?; }
confirmed 161; sloop
check "DS-407 AC2: a clean, green PR whose ticket waits on the person's step is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#161 green at f11111111, HELD until step KAN-729 is Done in Jira"'
check "DS-1861 AC2: and neither that line nor its turn says whose step it is, which the driver has not read" '! echo "$out" | grep "#161 " | grep -qE "the person|your "'
check "DS-407 AC2: and it is not left for a person to merge by hand"     '[ "$(qf T-61 .merge_blocked)" = null ]'
# DS-1221 AC1: a merge_after key that is a ticket of the batch still holds the merge, worded as merge order.
q add T-60 Story A; q set T-61 merge_after=T-60
confirmed 161; sloop
check "DS-1221 AC1: a green PR merging after a ticket of its batch is held as merge order, not the person's step" '[ -z "$(merged)" ] && echo "$out" | grep -qF "#161 green at f11111111, HELD until T-60 is done (merge order: another ticket'"'"'s code)" && ! echo "$out" | grep -q "step T-60"'
q set T-61 merge_after=null
confirmed 161; sloop
check "DS-407 AC3: once the step is lifted, it merges with no other answer, pinned to its head" '[ "$(merged)" = 161 ] && grep -qx "161 main $SHA61" "$T/merges.log"'

# ---- DS-1031 AC2: a merge-order hold on another ticket's unmerged PR holds a green PR's merge -------
# The block above merged #161, so it is open and green again here.
cat > "$T/prs.json" <<EOF
{ "161": { "head": "fix/T-61", "base": "main", "sha": "$SHA61", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] } }
EOF
q init merge-order
q add T-61 Story A; q set T-61 branch=fix/T-61 state=done result.pr=161 merge_order=T-60
: > "$T/merges.log"
confirmed 161; sloop
check "DS-1031 AC2: a green PR merge-ordered behind another ticket's unmerged PR is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#161 green at f11111111, HELD until the PR of T-60 merges (merge order)"'
q set T-61 merge_order=null
confirmed 161; sloop
check "DS-1031 AC2: once the pass lifts the hold, it merges" '[ "$(merged)" = 161 ] && grep -qx "161 main $SHA61" "$T/merges.log"'

# ---- The person's instruction on a ready PR holds its merge until a worker has carried it out --------
SHA62=a611111111111111111111111111111111111111; SHA63=a622222222222222222222222222222222222222
SHA64=a633333333333333333333333333333333333333; SHA65=a644444444444444444444444444444444444444
green_pr(){ # green_pr <n> <sha>: the one PR, ready and green, on fix/T-<n - 100>
  printf '{ "%s": { "head": "fix/T-%s", "base": "main", "sha": "%s", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] } }\n' "$1" "$(($1 - 100))" "$2" > "$T/prs.json"
}
instruction(){ printf '{"try":1,"of":1,"kind":"instruction","pr":%s,"head":null,"ready":true,"what":"your instruction","answer":"rename it"}' "$1"; }
iloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$1" 2>&1); rc=$?; }
green_pr 162 $SHA62
q init merge-instruction
q add T-62 Story A; q set T-62 branch=fix/T-62 state=queued result.pr=162 "fix=$(instruction 162)"
: > "$T/merges.log"
iloop T-62; iloop T-62
check "a green PR is not merged while the person's instruction waits for a worker" '[ -z "$(merged)" ] && echo "$out" | grep -q "#162 HELD: a worker has still to carry out the person.s instruction"'
check "and it is held before the green confirmation, so that starts again once the hold lifts" '! echo "$out" | grep -q "#162 green" && [ ! -f "$T/state/merge-driver/green-162" ]'
q set T-62 state=parked
iloop T-62; iloop T-62
check "a worker that parked on it has not carried it out, so the PR is still held" '[ -z "$(merged)" ] && echo "$out" | grep -q "#162 HELD: a worker"'
q set T-62 state=done fix.finished=2026-11-07T00:00:00Z
confirmed 162; iloop T-62
check "once its fix is finished, it merges pinned to its head" '[ "$(merged)" = 162 ] && grep -qx "162 main $SHA62" "$T/merges.log"'

green_pr 163 $SHA63
q init merge-instruction-other-fix
q add T-63 Story A; q set T-63 branch=fix/T-63 state=done result.pr=163 'fix={"try":1,"of":3,"kind":"conflict","pr":163,"what":"a conflict"}'
: > "$T/merges.log"
confirmed 163; iloop T-63
check "another kind of unfinished fix is not held by this" '[ "$(merged)" = 163 ] && ! echo "$out" | grep -q "HELD: a worker"'

green_pr 166 $SHA62
q init merge-renames-held
q add T-66 Story A; q set T-66 branch=fix/T-66 state=queued result.pr=166 'fix={"try":0,"of":2,"extra":true,"kind":"renames","pr":166,"what":"names a renamed migration"}'
: > "$T/merges.log"
iloop T-66; iloop T-66
check "a green PR is not merged while its migration rename worker runs" '[ -z "$(merged)" ] && echo "$out" | grep -q "#166 HELD: a worker has still to update the migrations"'
q set T-66 state=done fix.finished=2026-11-07T00:00:00Z
confirmed 166; iloop T-66
check "once the rename try is finished, it merges" '[ "$(merged)" = 166 ]'

green_pr 164 $SHA64
q init merge-instruction-race
q add T-64 Story A; q set T-64 branch=fix/T-64 state=done result.pr=164
: > "$T/merges.log"
iloop T-64
printf '%s' "node '$B/queue.mjs' set T-64 'fix=$(instruction 164)'" > "$T/gh.midloop"
iloop T-64
check "an instruction recorded after the PR's gate read still stops the merge" '[ -z "$(merged)" ] && [ ! -e "$T/gh.midloop" ] && echo "$out" | grep -q "#164 HELD: a worker" && ! echo "$out" | grep -q "#164 gate GREEN"'

green_pr 165 $SHA65
q init merge-instruction-unreadable
q add T-65 Story A; q set T-65 branch=fix/T-65 state=done result.pr=165
: > "$T/merges.log"
printf '%s' "printf '{' > '$DESK_QUEUE'" > "$T/gh.atlist"
iloop T-65
check "a queue that cannot be read holds the merge" '[ -z "$(merged)" ] && echo "$out" | grep -q "#165 could not read the queue for the person.s instruction"'

# ---- DS-419 / DS-433: a green feature merges with no GitHub approval; review feedback goes to a worker --
SHA71=a711111111111111111111111111111111111111; SHA72=a722222222222222222222222222222222222222
cat > "$T/prs.json" <<EOF
{ "171": { "head": "feat/T-71", "base": "main", "sha": "$SHA71", "state": "open", "draft": false, "title": "feat(rail): T-71 live classes", "checks": [["test", "SUCCESS"]] },
  "172": { "head": "feat/T-72", "base": "main", "sha": "$SHA72", "state": "open", "draft": false, "title": "feat: T-72 sign-in", "feedback": "NONE 1", "checks": [["test", "SUCCESS"]] } }
EOF
q init merge-approval
q add T-71 Story A; q set T-71 branch=feat/T-71 state=done result.pr=171
q add T-72 Story A; q set T-72 branch=feat/T-72 state=done result.pr=172 "merge_blocked=approval: stale"
: > "$T/merges.log"
aloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-71 T-72" 2>&1); rc=$?; }
aloop
check "DS-419 AC10: a feat PR with an unresolved thread is held for the feedback, and its approval request is cleared" 'echo "$out" | grep -q "#172 has outstanding review feedback (NONE, 1 unresolved)" && ! echo "$out" | grep -q "#172 .*a feature with no approval" && [ "$(qf T-72 .merge_blocked)" = null ]'
# Loop 2 holds the confirm window open, so #171 (confirming, not held) is still open while #172 is read.
out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=3600 bash "$B/merge-driver.sh" --tickets "T-71 T-72" 2>&1); rc=$?
check "DS-433: a green feat PR with no thread open and no GitHub approval is not held for one" '! echo "$out" | grep -q "a feature with no approval" && echo "$out" | grep -q "#171 green at a71111111 — confirming" && [ "$(qf T-71 .merge_blocked)" = null ]'
check "DS-419 AC10: held a second loop, its feedback is recorded for the fix worker, with no approval asked" '! echo "$out" | grep -q "#172 .*a feature with no approval" && qf T-72 .merge_blocked | grep -q "^review feedback: 1 unresolved thread on a green PR, first "'
aloop
check "DS-433: confirmed green on the next loop, it merges, pinned to its head, with no approval asked" '[ "$(merged)" = 171 ] && grep -qx "171 main $SHA71" "$T/merges.log" && [ "$(qf T-71 .merge_blocked)" = null ]'

# ---- DS-1293: a PR adding or changing a file under §2 Design canvases directory is not merged --------
SHA81=a811111111111111111111111111111111111111; SHA82=a822222222222222222222222222222222222222
SHA83=a833333333333333333333333333333333333333; SHA84=a844444444444444444444444444444444444444
cat > "$T/prs.json" <<EOF
{ "181": { "head": "feat/T-81", "base": "feat/epics", "sha": "$SHA81", "state": "open", "draft": false, "autoMerge": true, "checks": [["test", "SUCCESS"]],
           "changes": [["added", "docs/design/T-81/board.html"], ["modified", "docs/design/T-80/source.json"], ["modified", "src/a.ts"]] },
  "182": { "head": "feat/T-82", "base": "feat/epics", "sha": "$SHA82", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "changes": [["renamed", "docs/design/T-82/board.html", "notes/board.html"]] },
  "183": { "head": "chore/T-83", "base": "feat/epics", "sha": "$SHA83", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "changes": [["removed", "docs/design/T-70/board.html"], ["renamed", "archive/board.html", "docs/design/T-71/board.html"], ["modified", "docs/designs.md"]] },
  "184": { "head": "feat/T-84", "base": "feat/epics", "sha": "$SHA84", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "changes": [["added", "docs/design/T-84/board.html"]] } }
EOF
q init merge-design; jq '.base = "feat/epics"' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
q add T-81 Story A; q set T-81 branch=feat/T-81 state=done result.pr=181
q add T-82 Story A; q set T-82 branch=feat/T-82 state=done result.pr=182
q add T-83 Task A; q set T-83 branch=chore/T-83 state=done result.pr=183
: > "$T/merges.log"; : > "$T/gh.log"
dloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$1" 2>&1); rc=$?; }
dloop "T-81 T-82"; dloop "T-81 T-82"
R81='adds or changes 2 file(s) under docs/design/, where design canvases are not committed (they live on refs/desk/designs): docs/design/T-80/source.json, docs/design/T-81/board.html. Fix: for docs/design/T-80/, committed on the branch, run `desk-design publish docs/design/T-80` then `git rm -r --cached docs/design/T-80` (a worker runs only the git rm: admission publishes the design); for docs/design/T-81/, committed on the branch, run `desk-design publish docs/design/T-81` then `git rm -r --cached docs/design/T-81` (a worker runs only the git rm: admission publishes the design)'
check "DS-1293 AC3: a PR adding and changing design files on a feature base is not merged, and the log names each file and the fix" \
  '! grep -q "^18[12] " "$T/merges.log" && echo "$out" | grep -qF "#181 HELD: $R81 — not merging"'
check "DS-1293 AC3: the files and the fix are recorded as why it is blocked, and its armed auto-merge is disarmed" \
  '[ "$(qf T-81 .merge_blocked)" = "design files: $R81" ] && grep -q "^pr merge 181 --repo acme/widgets --disable-auto" "$T/gh.log"'
check "a design files note reads as files to take out" 'note_is designs T-81'
check "DS-1293 AC3: a file renamed into the design directory is refused too" \
  'echo "$out" | grep -qF "#182 HELD: adds or changes 1 file(s) under docs/design/, where design canvases are not committed (they live on refs/desk/designs): docs/design/T-82/board.html. Fix:"'
dloop T-83; dloop T-83
check "DS-1293 AC4: a PR that only deletes design files (or renames one out) merges" '[ "$(merged)" = 183 ] && [ "$(qf T-83 .merge_blocked)" = null ] && ! grep -q "^18[12] " "$T/merges.log"'
# Changes neither gh nor git can give, on a feature base: not merged, and its armed auto-merge disarmed,
# since design files hold the merge on every base.
SHA85=a855555555555555555555555555555555555555
jq --arg s "$SHA85" '. + { "185": { "head": "feat/T-85", "base": "feat/epics", "sha": $s, "state": "open", "draft": false, "autoMerge": true, "files": "unreadable", "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-85 Story A; q set T-85 branch=feat/T-85 state=done result.pr=185
: > "$T/gh.log"; dloop T-85
check "DS-1293 AC3: unreadable changes on a feature base are not merged, and the armed auto-merge is disarmed" \
  'echo "$out" | grep -q "#185 could not be evaluated: .*design files under docs/design/ were not checked" && ! grep -q "^185 " "$T/merges.log" && grep -q "^pr merge 185 --repo acme/widgets --disable-auto" "$T/gh.log"'
# §2 Design canvases directory `none`: the repo saves no canvases, so nothing is refused.
sed -e '/^| Primary repo root |/a\
| Design canvases directory | `none` |' "$T/config.md" > "$T/config-nodesign.md"
q init merge-design-none; jq '.base = "feat/epics"' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
q add T-84 Story A; q set T-84 branch=feat/T-84 state=done result.pr=184
out=$(DESK_CONFIG="$T/config-nodesign.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-84 2>&1)
out=$(DESK_CONFIG="$T/config-nodesign.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-84 2>&1)
check "DS-1293 with the design directory none, a file under docs/design/ is not refused" '[ "$(merged)" = "183 184" ]'
# AC5/AC6: a folder the default branch still tracks (migrate left it) is legacy: a PR changing only such
# folders, an epic PR into main included, is not held by its design files; one adding a new folder is.
mkdir -p "$T/contents/docs/design/T-60"; : > "$T/contents/docs/design/T-60/board.html"
SHA86=a866666666666666666666666666666666666666; SHA87=a877777777777777777777777777777777777777
cat > "$T/prs.json" <<EOF
{ "186": { "head": "feat/T-86", "base": "feat/epics", "sha": "$SHA86", "state": "open", "draft": false, "autoMerge": true, "checks": [["test", "SUCCESS"]],
           "changes": [["modified", "docs/design/T-60/board.html"], ["added", "docs/design/T-60/notes.md"]] },
  "187": { "head": "feat/T-87", "base": "feat/epics", "sha": "$SHA87", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]],
           "changes": [["modified", "docs/design/T-60/board.html"], ["added", "docs/design/T-87/board.html"]] } }
EOF
q init merge-design-legacy; jq '.base = "feat/epics"' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
# T-86 joins the queue only after T-87's loops: the driver merges every queue ticket with the rest.
q add T-87 Story A; q set T-87 branch=feat/T-87 state=done result.pr=187
: > "$T/merges.log"; : > "$T/gh.log"
dloop T-87; dloop T-87
check "DS-1293 AC2/AC3: a PR adding a new folder beside a legacy one is held naming only the new folder's file, and its fix" \
  '[ -z "$(merged)" ] && [ "$(qf T-87 .merge_blocked)" = "design files: adds or changes 1 file(s) under docs/design/, where design canvases are not committed (they live on refs/desk/designs): docs/design/T-87/board.html. Fix: for docs/design/T-87/, committed on the branch, run \`desk-design publish docs/design/T-87\` then \`git rm -r --cached docs/design/T-87\` (a worker runs only the git rm: admission publishes the design)" ]'
check "DS-1293 the tracked folders are read from the default branch" 'grep -q "contents/docs/design?ref=main" "$T/gh.log"'
q add T-86 Story A; q set T-86 branch=feat/T-86 state=done result.pr=186
dloop T-86; dloop T-86
check "DS-1293 AC6: a PR changing only a legacy folder the default branch tracks is not held by it, and merges" \
  '[ "$(merged)" = 186 ] && [ "$(qf T-86 .merge_blocked)" = null ] && ! grep -q "^pr merge 186 --repo acme/widgets --disable-auto" "$T/gh.log" && ! echo "$out" | grep -q "#186 HELD"'
check "DS-1293 AC5: the driver names the legacy folder" 'echo "$out" | grep -qF "#186 changes legacy design folder(s) main still tracks, which do not hold it: docs/design/T-60/"'
rm -rf "$T/contents/docs"

# ---- DS-1129: a missing self-hosted runner the health check recorded pauses every merge -----------
SHA81=e811111111111111111111111111111111111111
jq --arg s "$SHA81" '. + { "181": { "head": "fix/T-81", "base": "main", "sha": $s, "state": "open", "draft": false, "files": ["src/a.ts"], "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q init merge-runner-missing
q add T-81 Bug A; q set T-81 branch=fix/T-81 state=done result.pr=181
: > "$T/merges.log"
# runner_rec <ok> <minutes since its last good read>: the repo's runner.json as health.mjs writes it.
runner_rec(){ printf '{"at":"%s","ok":%s,"checked":"%s","why":"job \\"test\\" has waited 40 min for a self-hosted runner labelled self-hosted, linux, and none is online: ci-1 (offline)"}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1" "$(node -e 'console.log(new Date(Date.now() - process.argv[1] * 60000).toISOString())' "$2")" > "$T/state/runner.json"; }
runner_rec false 2
rloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-81 2>&1); }
confirmed 181; rloop
check "DS-1129 AC1: a green PR does not merge while the health check records a missing runner" '[ ! -s "$T/merges.log" ] && echo "$out" | grep -qF "merges paused: job \"test\" has waited 40 min for a self-hosted runner labelled self-hosted, linux, and none is online: ci-1 (offline)"'
runner_rec true 0
confirmed 181; rloop
check "DS-1129 AC2: once a check finds the runner online, merges resume" '[ "$(merged)" = 181 ] && ! echo "$out" | grep -q "merges paused"'
SHA82=e822222222222222222222222222222222222222
jq --arg s "$SHA82" '. + { "182": { "head": "fix/T-82", "base": "main", "sha": $s, "state": "open", "draft": false, "files": ["src/b.ts"], "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-82 Bug B; q set T-82 branch=fix/T-82 state=done result.pr=182
: > "$T/merges.log"; runner_rec false 31
confirmed 182
out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-82 2>&1)
check "DS-1129 a missing runner whose last good read is 31 minutes old no longer pauses merges" '[ "$(merged)" = 182 ] && ! echo "$out" | grep -q "merges paused"'
# A missing runner no required check needs, as health records it where GitHub refuses the runner list.
SHA84=e844444444444444444444444444444444444444
jq --arg s "$SHA84" '. + { "184": { "head": "fix/T-84", "base": "main", "sha": $s, "state": "open", "draft": false, "files": ["src/d.ts"], "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-84 Bug D; q set T-84 branch=fix/T-84 state=done result.pr=184
: > "$T/merges.log"; runner_rec false 2
jq '.pauses = false' "$T/state/runner.json" > "$T/runner.tmp" && mv "$T/runner.tmp" "$T/state/runner.json"
confirmed 184
out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-84 2>&1)
check "DS-2117 a failing runner check that pauses nothing leaves a green PR to merge" '[ "$(merged)" = 184 ] && ! echo "$out" | grep -q "merges paused"'
rm -f "$T/state/runner.json"
# A state folder override with a batches directory higher up its path: health.mjs writes runner.json in
# that folder itself (repoStateOf strips only a trailing batches/<name>), and the driver reads it there.
SHA83=e833333333333333333333333333333333333333
jq --arg s "$SHA83" '. + { "183": { "head": "fix/T-83", "base": "main", "sha": $s, "state": "open", "draft": false, "files": ["src/c.ts"], "checks": [["test", "SUCCESS"]] } }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-83 Bug C; q set T-83 branch=fix/T-83 state=done result.pr=183
NESTED="$T/batches/team/run-1"; mkdir -p "$NESTED"
: > "$T/merges.log"; runner_rec false 2; mv "$T/state/runner.json" "$NESTED/runner.json"
confirmed 183 "$NESTED/merge-driver"
out=$(DESK_AUTOPILOT_STATE="$NESTED" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets T-83 2>&1)
check "DS-1129 a state folder under a batches directory reads the runner.json health writes there" '[ ! -s "$T/merges.log" ] && echo "$out" | grep -q "merges paused"'
rm -f "$NESTED/runner.json"

finish holds
