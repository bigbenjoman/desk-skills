#!/usr/bin/env bash
# suite: merge driver: a ready PR naming a ticket whose queue entry records another branch or no PR (DS-1468)
# layer: L3
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

SHA1=1111111111111111111111111111111111111111; SHA2=2222222222222222222222222222222222222222; SHA3=3333333333333333333333333333333333333333; SHA4=4444444444444444444444444444444444444444; SHA5=5555555555555555555555555555555555555555; SHA6=6666666666666666666666666666666666666666
# T-1: done, its branch recorded as fix/T-1 and no PR, while its cloud PR's head is another branch and
# only its title names it. T-2: its PR recorded only under cloud.pr, on a head naming no ticket.
# T-4: its own branch, and a title that also names T-1, so it stays T-4's. #109 is T-9's, a ticket in no
# batch here, though its title names T-1 too: never T-1's.
cat > "$T/prs.json" <<EOF
{
  "101": { "head": "claude/fix-widget-x1", "title": "fix(T-1): the widget", "base": "main", "sha": "$SHA1", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "102": { "head": "claude/abc", "title": "a change", "base": "main", "sha": "$SHA2", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "104": { "head": "fix/T-4", "title": "fix(T-4): follows T-1", "base": "main", "sha": "$SHA3", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "109": { "head": "claude/other-x", "title": "fix(T-9): follows T-1", "base": "main", "sha": "$SHA4", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "105": { "head": "claude/t-five", "title": "fix(T-5): again", "base": "main", "sha": "$SHA5", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "106": { "head": "claude/issue-fix", "title": "fix the login (#42)", "base": "main", "sha": "$SHA6", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
q init merge-driver
q add T-1 Task A; q set T-1 branch=fix/T-1 state=done
q add T-2 Task A; q set T-2 branch=fix/T-2 state=running 'cloud={"pr":102}'
q add T-4 Task A; q set T-4 branch=fix/T-4 state=done result.pr=104
# T-5 records an earlier round's PR, #99, no longer open; issue-42 records a branch its PR is not on.
q add T-5 Task A; q set T-5 branch=fix/T-5 state=done result.pr=99
q add issue-42 Task A; q set issue-42 branch=fix/issue-42 state=done
dl(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2 T-4 T-5 issue-42" 2>&1); rc=$?; }

dl
check "AC1: a ready PR whose title names a ticket recording another branch is considered" 'echo "$out" | grep -q "#101 green at 111111111"'
check "AC1: a ready PR recorded only under cloud.pr is considered" 'echo "$out" | grep -q "#102 green at 222222222"'
check "AC1: a ready PR naming a ticket whose recorded PR is no longer open is considered" 'echo "$out" | grep -q "#105 green at 555555555"'
check "AC1: a ready PR whose title names an issue ticket as #<n> is considered" 'echo "$out" | grep -q "#106 green at 666666666"'
check "a PR whose title names another ticket of the family first is never this batch's" '! echo "$out" | grep -q "#109"'
check "AC1: no loop says there are no ready batch PRs" '! echo "$out" | grep -q "no ready batch PRs"'
dl; dl; dl; dl; dl
check "AC1: each is merged once green, under its own ticket" '[ "$(merged)" = "101 102 104 105 106" ] && echo "$out" | grep -q "#106 MERGED (issue-42)"'
check "AC1: the merge of a ticket whose recorded PR was not open is recorded on it" '[ "$(qf T-5 .merged_at)" != null ]'
check "AC1: the merges are recorded on T-1 and T-2" '[ "$(qf T-1 .merged_at)" != null ] && [ "$(qf T-2 .merged_at)" != null ]'
check "AC2: T-2 recorded done with its PR only under cloud.pr reads it in result.pr" 'q set T-2 state=done; [ "$(qf T-2 .result.pr)" = 102 ]'

finish named
