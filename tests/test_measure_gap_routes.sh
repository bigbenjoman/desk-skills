#!/usr/bin/env bash
# suite: answer routes for a review gap on a ticket done on an open PR
# layer: L2
# A ticket done on an open draft PR held on a PERSON'S CALL · MEASURE gap (gaps=1) has one route that
# records an answer and moves the PR on: needs-you.mjs record <repo> <KEY> answer "<text>", which posts it
# on the PR and requeues a worker on it. Each other route an orchestrator tries names that one instead of
# dead-ending: answer.mjs, with or without --decision, records nothing and names it (needs-you's own
# answer, which comes through answer.mjs, is still recorded); accept-gaps.mjs measure records the
# criterion met through it given evidence (a run URL, figures), and names it without; queue.mjs requeue's
# refusal names it, with the repo filled in. Gaps that all recommend accepting take the person's own
# comment instead, and both refusals name it. A done ticket on an open PR with no gaps, or one stuck at an
# older head, still takes an answer.mjs note.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-measure-gap.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME" "$T/state/logs"
unset CLAUDE_CONFIG_DIR DESK_ANSWER_VIA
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
a(){ out=$(node "$B/answer.mjs" "$@" 2>&1); rc=$?; }
f(){ node -e 'let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; for (const p of process.argv[3].split(".")) v = v?.[p]; console.log(JSON.stringify(v));' "$DESK_QUEUE" "$1" "$2"; }
sum(){ cksum < "$DESK_QUEUE"; }
brief(){ cat "$T/state/briefings/$1.md" 2>/dev/null; }
ROUTE='needs-you.mjs record acme/widgets M-1 answer'

q init t
# The fixture: M-1 done on open draft PR #3943, its review at the head not clean on one MEASURE gap.
GAP="PERSON'S CALL · MEASURE: AC3 \\\"the export finishes under 2s\\\" — measured by an E2E run: MEASURE: \`npm run e2e -- export\`"
q add M-1; q set M-1 state=triaged lane=A
q set M-1 state=done stage=9/9 result.pr=3943 'pr_status={"pr":3943,"state":"OPEN","isDraft":true,"head":"abc1234"}' \
  'undraft={"why":"its review verdict at abc1234 is not clean (gaps=1)"}' "stuck={\"why\":\"review gaps only you can settle: $GAP\",\"pr\":3943,\"head\":\"abc1234\"}"
check "fixture: M-1 is done on open draft PR #3943 held on gaps=1"         '[ "$(f M-1 state)" = "\"done\"" ] && [ "$(f M-1 pr_status.isDraft)" = "true" ]'

# Route 2: answer.mjs without --decision.
before=$(sum); a M-1 "AC3: 1.4s in run https://ci.example/runs/7"
check "answer.mjs is refused on it"                                       '[ $rc -eq 11 ] && [[ "$out" == *"M-1 is done on PR #3943, which is still open and held on review gaps"* ]] && [[ "$out" == *"nothing was recorded"* ]]'
check "answer.mjs names the needs-you answer route, with the answer"      '[[ "$out" == *"$ROUTE \"AC3: 1.4s in run https://ci.example/runs/7\""* ]]'
check "answer.mjs records nothing: no briefing, the queue unchanged"      '[ -z "$(brief M-1)" ] && [ "$(sum)" = "$before" ]'

# Route 3: answer.mjs --decision.
a M-1 --decision 'AC3: "met" at $1.4s'
check "answer.mjs --decision is refused on it too"                        '[ $rc -eq 11 ] && [[ "$out" == *"--decision or not"* ]] && [[ "$out" != *"keeps no ticket file"* ]]'
check "answer.mjs --decision names the route, its answer shell-quoted"    '[[ "$out" == *"$ROUTE \"AC3: \\\"met\\\" at \\\$1.4s\""* ]] && [ -z "$(brief M-1)" ]'

# needs-you's own answer comes through answer.mjs (digest.mjs answer) and is recorded.
out=$(DESK_ANSWER_VIA=needs-you node "$B/answer.mjs" M-1 --all --decision "AC3: 1.4s" 2>&1); rc=$?
check "needs-you's answer through answer.mjs is recorded"                 '[ $rc -eq 0 ] && [[ "$(brief M-1)" == *"AC3: 1.4s"* ]]'

# Route 1: accept-gaps.mjs measure.
out=$(node "$B/accept-gaps.mjs" measure widgets M-1 AC3 2>&1); rc=$?
check "accept-gaps measure with no evidence names the route"              '[ $rc -eq 11 ] && [[ "$out" == *"no evidence for AC3"* ]] && [[ "$out" == *"needs-you.mjs record widgets M-1 answer \"AC3: met. Measured: <run URL>, <figures>\""* ]]'
out=$(node "$B/accept-gaps.mjs" measure widgets M-1 AC3 "it passed" 2>&1); rc=$?
check "words with no run URL or figure are not evidence"                  '[ $rc -eq 11 ] && [[ "$out" == *"no evidence for AC3"* ]]'
out=$(AG="$B/accept-gaps.mjs" node --input-type=module -e '
  const { measureCommand } = await import(process.env.AG);
  const r = measureCommand(["widgets", "M-1", "AC3", "https://ci.example/runs/7", "p95 1.4s"], (args) => ({ status: 0, args }));
  console.log(JSON.stringify(r));' 2>&1); rc=$?
check "accept-gaps measure with evidence records it through needs-you answer" '[ $rc -eq 0 ] && [[ "$out" == *"\"args\":[\"record\",\"widgets\",\"M-1\",\"answer\",\"AC3: met. Measured: https://ci.example/runs/7 p95 1.4s."* ]]'
check "and its answer asks the worker to record AC3 as met"               '[[ "$out" == *"Record AC3 as met in the review"* ]]'
out=$(node "$B/accept-gaps.mjs" measure widgets M-1 AC3 "https://ci.example/runs/7" 2>&1); rc=$?
check "the CLI with evidence runs needs-you.mjs record (refused here: no such repo)" '[ $rc -ne 0 ] && [[ "$out" == *"No repo \"widgets\""* ]] && [[ "$out" != *"no evidence"* ]]'

# Route 5: queue.mjs requeue.
before=$(sum); q requeue M-1
check "queue.mjs requeue is refused"                                      '[ $rc -ne 0 ] && [[ "$out" == *"M-1 is done on PR #3943, which is still open"* ]] && [ "$(sum)" = "$before" ]'
check "queue.mjs requeue names the needs-you answer route"               '[[ "$out" == *"held on review gaps only the person settles"* ]] && [[ "$out" == *"$ROUTE \"<answer>\""* ]]'
check "and not the pass's own fix try"                                    '[[ "$out" != *"the next pass sends it its conflict or check fix try"* ]]'

# A ready PR stuck on a tagged gap is held on it the same way.
q add M-2; q set M-2 state=triaged lane=A
q set M-2 state=done stage=9/9 result.pr=3944 'pr_status={"pr":3944,"state":"OPEN","isDraft":false,"head":"def5678"}' "stuck={\"why\":\"review gaps only you can settle: $GAP\",\"pr\":3944,\"head\":\"def5678\"}"
a M-2 "AC3: 1.4s"
check "a ready PR stuck on a MEASURE gap: answer.mjs names the route"     '[ $rc -eq 11 ] && [[ "$out" == *"needs-you.mjs record acme/widgets M-2 answer"* ]]'
# Stuck at an older head, the record no longer holds the PR (needs-you offers no answer then either).
q set M-2 'pr_status={"pr":3944,"state":"OPEN","isDraft":false,"head":"9f9f9f9"}'
a M-2 "AC3: 1.4s"
check "a stuck record at an older head holds nothing: answer.mjs records" '[ $rc -eq 0 ] && [[ "$(brief M-2)" == *"AC3: 1.4s"* ]]'

# Gaps that all recommend accepting take the person's own comment, which needs-you gives, not its answer.
ACC="PERSON'S CALL · AC4: \\\"the job finishes within a minute\\\" — takes 90s. Recommended: accept it as it stands"
q add M-5; q set M-5 state=triaged lane=A
q set M-5 state=done stage=9/9 result.pr=3947 'pr_status={"pr":3947,"state":"OPEN","isDraft":false,"head":"5e5e5e5"}' "stuck={\"why\":\"review gaps only you can settle: $ACC\",\"pr\":3947,\"head\":\"5e5e5e5\"}"
a M-5 "accept AC4"
check "accept-only gaps: answer.mjs names the ready comment, not answer"  '[ $rc -eq 11 ] && [[ "$out" == *"gh pr comment 3947 --repo acme/widgets --body"*"I accept this requirement gap"* ]] && [[ "$out" != *"record acme/widgets M-5 answer"* ]] && [ -z "$(brief M-5)" ]'
q requeue M-5
check "accept-only gaps: requeue names the ready comment too"            '[ $rc -ne 0 ] && [[ "$out" == *"gh pr comment 3947"* ]] && [[ "$out" != *"M-5 answer"* ]]'

# Out of this: a done ticket on an open PR with no gaps keeps answer.mjs for a fix try's note; a merged one too.
q add M-3; q set M-3 state=triaged lane=A
q set M-3 state=done stage=9/9 result.pr=3945 'pr_status={"pr":3945,"state":"OPEN","isDraft":true,"head":"0a1b2c3"}'
a M-3 "rebase on main first"
check "an open PR with no gaps still takes an answer.mjs note"            '[ $rc -eq 0 ] && [[ "$(brief M-3)" == *"rebase on main first"* ]]'
q add M-4; q set M-4 state=triaged lane=A
q set M-4 state=done stage=9/9 result.pr=3946 'pr_status={"pr":3946,"state":"MERGED","isDraft":true,"head":"0a1b2c3"}' 'undraft={"why":"its review verdict at 0a1b2c3 is not clean (gaps=1)"}'
a M-4 "AC3: 1.4s"
check "a merged PR is not held on its gaps: answer.mjs records"           '[ $rc -eq 0 ] && [[ "$(brief M-4)" == *"AC3: 1.4s"* ]]'

# #1996: a ticket moved to PR B (#3949) whose pr_status is still its old PR A's (#3948, a draft held on
# gaps), with a gap on B: A's status says nothing of B, so neither refusal routes the person to B on it.
q add M-6; q set M-6 state=triaged lane=A
q set M-6 state=done stage=9/9 result.pr=3949 'pr_status={"pr":3948,"state":"OPEN","isDraft":true,"head":"a0a0a0a"}' \
  'undraft={"why":"its review verdict at a0a0a0a is not clean (gaps=1)"}' "stuck={\"why\":\"review gaps only you can settle: $GAP\",\"pr\":3949,\"head\":\"b0b0b0b\"}"
before=$(sum); a M-6 "AC3: 1.2s on PR B"
check "#1996 a status for the old PR A: answer.mjs records the answer for B" '[ $rc -eq 0 ] && [[ "$(brief M-6)" == *"AC3: 1.2s on PR B"* ]] && [[ "$out" != *"held on review gaps"* ]]'
q requeue M-6
check "#1996 and requeue does not route PR B to gaps on A's status"     '[ $rc -ne 0 ] && [[ "$out" == *"M-6 is done on PR #3949"* ]] && [[ "$out" != *"held on review gaps"* ]]'

rm -rf "$T"
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
