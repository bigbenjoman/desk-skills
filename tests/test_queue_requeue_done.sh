#!/usr/bin/env bash
# suite: queue requeue of a done ticket whose PR is still open (issue-1832)
# layer: L2
# queue.mjs requeue on a done ticket with its own PR open refuses, naming the fix-try and review-try
# commands for that PR, and changes nothing; with --fresh it requeues as before and says the ticket
# restarts from Stage 0. A fix try queued on the ticket (needs-you's fix or resume set `fix`, then
# requeue), a merged or closed PR, and a done ticket with no PR are requeued as before.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(mktemp -d)"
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
check "AC1: it names the fix-try command for that PR"                     '[[ "$out" == *"fix try on PR #1732"*"needs-you.mjs record <repo> D-1 resume"* ]]'
check "AC1: it names the review-try command"                              '[[ "$out" == *"review try"*"needs-you.mjs record <repo> D-1 fix"* ]]'
check "AC1: it names --fresh for a restart"                               '[[ "$out" == *"queue.mjs requeue D-1 --fresh"* ]]'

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
done_on D-5 1902 'pr_status={"pr":1902,"state":"MERGED"}' merged_at=2026-11-29T01:00:00Z
q requeue D-5
check "a done ticket whose PR merged is requeued"                         '[ $rc -eq 0 ] && [ "$(f D-5 state)" = "\"triaged\"" ]'
q add D-6; q set D-6 state=triaged lane=A; q set D-6 state=done stage=9/9
q requeue D-6
check "a done ticket with no PR is requeued"                              '[ $rc -eq 0 ] && [ "$(f D-6 state)" = "\"triaged\"" ]'

q requeue --fresh
check "requeue with only --fresh asks for the ticket"                     '[ $rc -ne 0 ] && [[ "$out" == *"usage: queue.mjs requeue <TICKET> [--fresh]"* ]]'

rm -rf "$T"
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
