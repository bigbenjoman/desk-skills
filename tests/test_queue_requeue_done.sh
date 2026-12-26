#!/usr/bin/env bash
# suite: queue requeue of a done ticket whose PR is still open
# layer: L2
# queue.mjs requeue on a done ticket with its own PR open refuses, naming the fix-try and review-try
# commands for that PR, and changes nothing; with --fresh it requeues as before and says the ticket
# restarts from Stage 0. The refusal names needs-you's fix for a PR stuck on its review's findings, and
# otherwise says the pass sends its conflict or check fix try. A ticket merged once and reworked onto a new
# open PR is refused too. A fix try queued on the ticket (needs-you's fix or resume set `fix`, then
# requeue), a merged or closed PR, and a done ticket with no PR are requeued as before. A ticket whose
# last triage did not finish is refused in any state (DS-1864), but for a try on its open PR.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-requeue-done.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME" "$T/state/logs"
unset CLAUDE_CONFIG_DIR
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }
cat > "$T/config.md" <<'EOF'
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | `acme/widgets` |
| Default branch | `main` |
EOF
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue.json" DESK_REPO_DIR="$T/repo" DESK_AUTOPILOT_STATE="$T/state"
git init -q "$T/repo"

q(){ out=$(node "$B/queue.mjs" "$@" 2>&1); rc=$?; }
f(){ node -e 'let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; for (const p of process.argv[3].split(".")) v = v?.[p]; console.log(JSON.stringify(v));' "$DESK_QUEUE" "$1" "$2"; }
sum(){ cksum < "$DESK_QUEUE"; }
# done <KEY> <PR> [<field=value>...]: a lane A ticket recorded done on that PR.
done_on(){ local k=$1 pr=$2; shift 2; q add "$k"; q set "$k" state=triaged lane=A; q set "$k" state=done stage=9/9 "result.pr=$pr" "$@"; }

q init t

# AC1: done, its PR open as the pass last read it.
done_on D-1 1732 'pr_status={"pr":1732,"state":"OPEN","head":"00b4cb6"}'
before=$(sum); q requeue D-1
check "AC1: a done ticket with its PR open is refused"                    '[ $rc -ne 0 ] && [[ "$out" == *"D-1 is done on PR #1732, which is still open"* ]] && [[ "$out" == *"nothing was requeued"* ]]'
check "AC1: and nothing is changed"                                       '[ "$(sum)" = "$before" ] && [ "$(f D-1 state)" = "\"done\"" ]'
check "AC1: a PR not stuck on its review: the pass sends its fix try"     '[[ "$out" == *"the next pass sends it its conflict or check fix try itself while it has tries left"* ]] && [[ "$out" != *"needs-you.mjs record"* ]]'
check "AC1: it names --fresh for a restart"                               '[[ "$out" == *"queue.mjs requeue D-1 --fresh"* ]]'

# A PR stuck on its review's findings at its head: the review try is needs-you's fix.
WHY='review not clean after 2 fix tries (2 review): 1 P0 — P0: src/a.mjs:4 the guard is inverted'
done_on D-7 1733 'pr_status={"pr":1733,"state":"OPEN","head":"abc123"}'
q set D-7 "stuck={\"why\":\"$WHY\",\"pr\":1733,\"head\":\"abc123\"}"
before=$(sum); q requeue D-7
check "AC1: a PR stuck on its review's findings names the review-try command" '[ $rc -ne 0 ] && [[ "$out" == *"PR #1733 is stuck on its review'"'"'s findings"*"needs-you.mjs record <repo> D-7 fix"* ]] && [ "$(sum)" = "$before" ]'
check "AC1: and names --fresh"                                            '[[ "$out" == *"queue.mjs requeue D-7 --fresh"* ]]'
# Recorded at another head, the stuck reason no longer holds: the pass's own try.
q set D-7 'pr_status={"pr":1733,"state":"OPEN","head":"def456"}'
q requeue D-7
check "a review stuck record at an older head is the pass's fix try"      '[ $rc -ne 0 ] && [[ "$out" == *"the next pass sends it its conflict or check fix try"* ]]'
# A checks stuck record (one with checks) is not the review's.
done_on D-8 1734 'pr_status={"pr":1734,"state":"OPEN","head":"abc"}' 'stuck={"why":"checks failed","pr":1734,"head":"abc","checks":[{"name":"ci"}]}'
q requeue D-8
check "a PR stuck on checks is the pass's fix try"                        '[ $rc -ne 0 ] && [[ "$out" == *"the next pass sends it its conflict or check fix try"* ]]'

# Merged once and reworked: merged_at stays set, the merged PR is kept as merged_pr, its new PR is open.
done_on D-9 1950 'pr_status={"pr":1950,"state":"OPEN"}' merged_at=2026-11-20T01:00:00Z 'merged_pr=[1700]'
before=$(sum); q requeue D-9
check "a ticket merged once, done on a new open PR, is refused"           '[ $rc -ne 0 ] && [[ "$out" == *"D-9 is done on PR #1950, which is still open"* ]] && [ "$(sum)" = "$before" ]'
done_on D-10 1960 merged_at=2026-11-20T01:00:00Z 'merged_pr=[1960]'
q requeue D-10
check "a ticket whose PR is the one it kept as merged is requeued"        '[ $rc -eq 0 ] && [ "$(f D-10 state)" = "\"triaged\"" ]'

# A PR the pass has not read yet counts as open.
done_on D-2 1800
before=$(sum); q requeue D-2
check "a done ticket whose PR was never read is refused too"              '[ $rc -ne 0 ] && [[ "$out" == *"D-2 is done on PR #1800"* ]] && [ "$(sum)" = "$before" ]'

# AC2: --fresh behaves as before and says it restarts from Stage 0.
q requeue D-1 --fresh
check "AC2: --fresh requeues it"                                          '[ $rc -eq 0 ] && [[ "$out" == "D-1 requeued:"* ]] && [ "$(f D-1 state)" = "\"triaged\"" ]'
check "AC2: and says it restarts from Stage 0"                            '[[ "$out" == *"--fresh restarts it from Stage 0 with a new worker"* ]]'
q requeue --fresh D-2
check "AC2: --fresh may come before the ticket"                           '[ $rc -eq 0 ] && [ "$(f D-2 state)" = "\"triaged\"" ] && [[ "$out" == *"from Stage 0"* ]]'

# A fix try queued on the ticket is the try being sent, not a restart.
done_on D-3 1900 'pr_status={"pr":1900,"state":"OPEN"}' 'fix={"try":1,"of":2,"pr":1900,"kind":"instruction","what":"your instruction"}'
q requeue D-3
check "a done ticket with a fix try queued is requeued for it"            '[ $rc -eq 0 ] && [ "$(f D-3 state)" = "\"triaged\"" ] && [[ "$out" != *"Stage 0"* ]]'

# A closed or merged PR, and no PR, are out of this: requeued as before.
done_on D-4 1901 'pr_status={"pr":1901,"state":"CLOSED"}'
q requeue D-4
check "a done ticket whose PR closed is requeued"                         '[ $rc -eq 0 ] && [ "$(f D-4 state)" = "\"triaged\"" ]'
# Each way a PR reads as merged, alone: its status read MERGED (no merged_at yet), merged_at with no
# merged_pr beside it (no status read), and a kept merged_pr of this repo.
done_on D-5 1902 'pr_status={"pr":1902,"state":"MERGED"}'
q requeue D-5
check "a done ticket whose PR status reads MERGED is requeued"            '[ $rc -eq 0 ] && [ "$(f D-5 state)" = "\"triaged\"" ]'
done_on D-11 1903 merged_at=2026-11-29T01:00:00Z
q requeue D-11
check "a done ticket merged on its PR, with no status read, is requeued"  '[ $rc -eq 0 ] && [ "$(f D-11 state)" = "\"triaged\"" ]'
# A kept merged PR of another repo with the same number (needs-you's elsewhereDone) is not this repo's.
done_on D-12 1970 'pr_status={"pr":1970,"state":"OPEN","url":"https://github.com/acme/widgets/pull/1970"}' merged_at=2026-11-20T01:00:00Z 'merged_pr=[{"pr":1970,"url":"https://github.com/acme/other/pull/1970"}]'
before=$(sum); q requeue D-12
check "another repo's merged PR of the same number does not hide an open one" '[ $rc -ne 0 ] && [[ "$out" == *"D-12 is done on PR #1970, which is still open"* ]] && [ "$(sum)" = "$before" ]'
done_on D-13 1971 'pr_status={"pr":1971,"state":"OPEN","url":"https://github.com/acme/widgets/pull/1971"}' merged_at=2026-11-20T01:00:00Z 'merged_pr=[{"pr":1971,"url":"https://github.com/acme/widgets/pull/1971"}]'
q requeue D-13
check "this repo's kept merged PR of that number is merged"               '[ $rc -eq 0 ] && [ "$(f D-13 state)" = "\"triaged\"" ]'
q add D-6; q set D-6 state=triaged lane=A; q set D-6 state=done stage=9/9
q requeue D-6
check "a done ticket with no PR is requeued"                              '[ $rc -eq 0 ] && [ "$(f D-6 state)" = "\"triaged\"" ]'

q requeue --fresh
check "requeue with only --fresh asks for the ticket"                     '[ $rc -ne 0 ] && [[ "$out" == *"usage: queue.mjs requeue <TICKET> [--fresh]"* ]]'

# DS-1864 AC3: a ticket whose last triage did not finish (its record set aside) is never requeued onto a
# worker, but for a try on the open PR it already has.
aside(){ mkdir -p "$T/state/triage"; echo '{}' > "$T/state/triage/$1.earlier.json"; }
q add U-1; q set U-1 state=triaged lane=A; q park U-1 "which copy ships?"; aside U-1
before=$(sum); q requeue U-1
check "DS-1864 AC3: a ticket parked on its own question, its later triage unfinished, is refused" \
  '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"*"run triage.sh U-1 until it finishes, then requeue it"* ]] && [ "$(sum)" = "$before" ]'
rm "$T/state/triage/U-1.earlier.json"; q requeue U-1
check "DS-1864 AC3: and requeued once one finishes"                       '[ $rc -eq 0 ] && [ "$(f U-1 state)" = "\"triaged\"" ]'
done_on U-2 1980 'pr_status={"pr":1980,"state":"OPEN"}' 'fix={"try":1,"of":2,"pr":1980,"kind":"instruction","what":"your instruction"}'; aside U-2
q requeue U-2
check "DS-1864 AC3: a try on the ticket's open PR still goes"             '[ $rc -eq 0 ] && [ "$(f U-2 state)" = "\"triaged\"" ]'
done_on U-3 1981 'pr_status={"pr":1981,"state":"OPEN"}'; aside U-3; q requeue U-3 --fresh
check "DS-1864 AC3: a restart of it does not"                             '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"* ]] && [ "$(f U-3 state)" = "\"done\"" ]'
# Sent back with --fresh, then a later triage fails: a plain requeue is refused.
done_on U-6 1983 'pr_status={"pr":1983,"state":"OPEN"}'; q requeue U-6 --fresh; aside U-6
before=$(sum); q requeue U-6
check "DS-1864 AC3: nor a plain requeue of a restart not yet started"     '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"* ]] && [ "$(sum)" = "$before" ] && [ "$(f U-6 requeued_fresh)" = true ]'
q set U-6 state=failed spawn_failed=true; q requeue U-6
check "DS-1864 AC3: nor of one whose start failed"                        '[ $rc -ne 0 ] && [ "$(f U-6 state)" = "\"failed\"" ]'
q set U-6 state=triaged spawn_failed=null; q park U-6 "worktree setup failed"; q requeue U-6
check "DS-1864 AC3: nor of one parked before it started"                  '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"* ]] && [ "$(f U-6 requeued_fresh)" = true ]'
q set U-6 running_at=2026-12-01T01:00:00Z; q requeue U-6
check "DS-1864 AC3: one whose worker ran, then parked, still goes"        '[ $rc -eq 0 ] && [ "$(f U-6 state)" = "\"triaged\"" ]'
done_on U-7 1984 'pr_status={"pr":1984,"state":"OPEN"}' requeued_fresh=true 'fix={"try":1,"of":2,"pr":1984,"kind":"checks","what":"a red check"}'; aside U-7
q requeue U-7
check "DS-1864 AC3: and so does a try on the PR it finished on"           '[ $rc -eq 0 ] && [ "$(f U-7 state)" = "\"triaged\"" ]'
# The plain requeue comes first, while its triage is finished: it keeps the mark, so the later failure holds it.
done_on U-8 1985 'pr_status={"pr":1985,"state":"OPEN"}'; q requeue U-8 --fresh; q park U-8 "worktree setup failed"; q requeue U-8
check "DS-1864 AC3: a parked restart requeued before a triage fails keeps its mark" '[ $rc -eq 0 ] && [ "$(f U-8 state)" = "\"triaged\"" ] && [ "$(f U-8 requeued_fresh)" = true ]'
aside U-8; before=$(sum); q requeue U-8
check "DS-1864 AC3: so the later failure holds it"                        '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"* ]] && [ "$(sum)" = "$before" ]'
rm "$T/state/triage/U-8.earlier.json"; q set U-8 running_at=2026-12-01T01:00:00Z; q park U-8 "which copy ships?"; q requeue U-8
check "DS-1864 AC3: and a requeue once its worker has run clears the mark" '[ $rc -eq 0 ] && [ "$(f U-8 requeued_fresh)" = null ]'
done_on U-4 1982 'pr_status={"pr":1982,"state":"CLOSED"}'; aside U-4; q requeue U-4
check "DS-1864 AC3: nor a ticket whose PR closed"                         '[ $rc -ne 0 ] && [ "$(f U-4 state)" = "\"done\"" ]'
# plan-batch's park (batch-state.mjs unfinishedParkText) keeps its place beside a hold, so no release frees it.
q add U-5; q set U-5 state=triaged lane=A
q park U-5 "$(node --input-type=module -e 'console.log((await import(process.argv[1])).unfinishedParkText("U-5"))' "$B/batch-state.mjs")"
q hold U-5 U-1
check "DS-1864 AC3: a hold waits beside that park rather than replacing it" '[ $rc -eq 0 ] && [[ "$out" == *"beside its own park (its last triage did not finish"* ]] && [[ "$(f U-5 park.question)" == "\"its last triage did not finish"* ]]'

rm -rf "$T"
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
