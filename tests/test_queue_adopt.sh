#!/usr/bin/env bash
# suite: queue adopt (a PR opened in the batch with no ticket)
# layer: L2
# queue.mjs adopt takes an open PR into the batch's base in as a done ticket on that PR, by its branch,
# so the merge driver merges it and the pass and desk-q list it; it refuses a key the driver would not
# take, a PR that is not open, one on another base, and a branch another ticket already has. One adopted
# with its ticket takes fix tries on its branch; one with none is never requeued. queue.mjs takeover
# takes over a PR by another author: its head goes to <branch>-takeover, a draft PR opens from it with the
# same title and body, that PR is adopted, and needs-you asks the person to close the original; a PR by
# the handle is adopted as adopt does.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-queue-adopt.XXXXXX")"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME" "$T/bin"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }
cat > "$T/config.md" <<'EOF'
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | `acme/widgets` |
| Default branch | `main` |

## 4. Project
| Field | Value |
|---|---|
| Tracker | `none` |
| Ticket key pattern | `ABC-[0-9]+` |
EOF
# gh pr view <n>: the PR's JSON from $T/pr-<n>.json, or exit 1 naming it.
# gh api and gh pr create (takeover) are logged to $T/gh.log; pr create prints a PR URL numbered from
# $T/next-pr, and fails where $T/create-fails exists.
cat > "$T/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = api ]; then printf 'api' >> "$GH_DIR/gh.log"; printf ' %s' "${@:2}" >> "$GH_DIR/gh.log"; echo >> "$GH_DIR/gh.log"; exit 0; fi
if [ "$1 $2" = "pr create" ]; then
  [ -f "$GH_DIR/create-fails" ] && { echo "pull request create failed: GraphQL: no commits" >&2; exit 1; }
  printf 'create' >> "$GH_DIR/gh.log"; for a in "${@:3}"; do printf ' [%s]' "$a" >> "$GH_DIR/gh.log"; done; echo >> "$GH_DIR/gh.log"
  n=$(cat "$GH_DIR/next-pr"); echo $((n + 1)) > "$GH_DIR/next-pr"; echo "https://github.com/acme/widgets/pull/$n"; exit 0
fi
[ "$1 $2" = "pr view" ] || exit 2
f="$GH_DIR/pr-$3.json"; [ -f "$f" ] || { echo "no pull requests found for #$3" >&2; exit 1; }
[ -f "$GH_DIR/slow" ] && sleep 1   # a slow GitHub, so two adopts overlap
cat "$f"
EOF
chmod +x "$T/bin/gh"
export DESK_GITHUB_HANDLE=me PATH="$T/bin:$PATH" GH_DIR="$T" DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue.json" DESK_REPO_DIR="$T/repo"
git init -q "$T/repo"; mkdir -p "$T/repo/.claude"
q(){ out=$(node "$B/queue.mjs" "$@" 2>&1); rc=$?; }
f(){ node -e 'let v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; for (const p of process.argv[3].split(".")) v = v?.[p]; console.log(JSON.stringify(v));' "$DESK_QUEUE" "$1" "$2"; }
pr(){ printf '{"number":%s,"state":"%s","headRefName":"%s","baseRefName":"%s","title":"%s","author":{"login":"%s"},"body":"%s","headRefOid":"%s"}\n' "$1" "$2" "$3" "$4" "$5" "${6:-me}" "${7:-}" "${8:-0123456789abcdef0123456789abcdef01234567}" > "$T/pr-$1.json"; }

q init t; q add fix-a
q set fix-a branch=fix/a
pr 51 OPEN fix/flaky-spec main "Fix the flaky spec"
q adopt flaky-spec 51
check "#807 an open PR into the base is adopted, naming its PR and branch" '[ $rc -eq 0 ] && [[ "$out" == "flaky-spec adopted PR #51 (fix/flaky-spec into main): the merge driver merges it"* ]]'
check "#807 it is a done ticket on that PR, by its branch" '[ "$(f flaky-spec state)" = "\"done\"" ] && [ "$(f flaky-spec result.pr)" = "\"51\"" ] && [ "$(f flaky-spec branch)" = "\"fix/flaky-spec\"" ] && [ "$(f flaky-spec adopted)" = true ]'
q render
check "#807 the status table lists it" '[ $rc -eq 0 ] && grep -q "flaky-spec .*PR #51" <<< "$out"'

q adopt flaky-spec 51
check "#807 a key already in the queue is refused" '[ $rc -eq 11 ] && [[ "$out" == *"flaky-spec is already in the queue (done)"* ]]'
q adopt 'Bad Key' 51
check "#807 a key the merge driver would not take is refused" '[ $rc -eq 11 ] && [[ "$out" == *"is not usable as a ticket id"* ]]'
q adopt other 51x
check "#807 a PR that is not a number is refused, with the usage" '[ $rc -eq 11 ] && [[ "$out" == *"usage: queue.mjs adopt <TICKET> <PR number>"* ]]'
pr 52 MERGED fix/b main "Done already"
q adopt merged-one 52
check "#807 a PR that is not open is refused" '[ $rc -eq 11 ] && [[ "$out" == *"PR #52 is merged, not open: nothing adopted"* ]] && [ "$(f merged-one state)" = undefined ]'
pr 53 OPEN fix/c release "Elsewhere"
q adopt other-base 53
check "#807 a PR on another base is refused, naming both" '[ $rc -eq 11 ] && [[ "$out" == *"PR #53 is on release, not this batch'"'"'s base main"* ]]'
pr 54 OPEN fix/a main "A ticket's own"
q adopt dup-branch 54
check "#807 a PR whose branch a ticket already has is refused" '[ $rc -eq 11 ] && [[ "$out" == *"branch fix/a is already fix-a'"'"'s"* ]]'
pr 55 OPEN fix/d main "Someone else's" them
q adopt their-pr 55
check "#807 a PR by another author than §1 GitHub handle is refused, since the driver would not merge it" '[ $rc -eq 11 ] && [[ "$out" == *"PR #55 is by them, and the merge driver merges only PRs by me"* ]]'
check "DS-1316 adopt's refusal names the takeover that takes it in" '[[ "$out" == *"queue.mjs takeover their-pr 55 takes it over on a branch and draft PR of me'"'"'s"* ]]'
pr 56 OPEN fix/e main "Tracker"
q adopt ABC-12 56
check "#807 a tracker key is refused without --filed: the driver would move that ticket to Done" '[ $rc -eq 11 ] && [[ "$out" == *"ABC-12 is a tracker key, and the merge driver moves that ticket to Done when PR #56 merges"* ]] && [ "$(f ABC-12 state)" = undefined ]'
q adopt ABC-12 56 --filed
check "#807 with --filed, the ticket filed for the PR is adopted" '[ $rc -eq 0 ] && [ "$(f ABC-12 result.pr)" = "\"56\"" ]'
check "issue-1945 a PR adopted with its ticket is recorded so, and says it gets fix and review tries" '[ "$(f ABC-12 adopted_ticket)" = true ] && [[ "$out" == *"the pass sends it fix and review tries on fix/e as it does any batch PR"* ]]'
check "issue-1945 one adopted with no ticket is not" '[ "$(f flaky-spec adopted_ticket)" = undefined ]'
q requeue flaky-spec
check "#807 an adopted PR with no ticket is never requeued for a worker, saying what settles it" '[ $rc -eq 11 ] && [[ "$out" == *"flaky-spec is PR #51, adopted with no ticket, so no worker takes it"* ]] && [ "$(f flaky-spec state)" = "\"done\"" ]'
q requeue ABC-12
check "issue-1945 one adopted with its ticket is not restarted by a bare requeue: the pass sends its tries" '[ $rc -eq 11 ] && [[ "$out" == *"ABC-12 is done on PR #56, which is still open"* ]] && [ "$(f ABC-12 state)" = "\"done\"" ]'
q set ABC-12 'fix={"try":1,"of":2,"pr":56,"head":"abc","kind":"review","what":"review not clean: 1 P2"}'
q requeue ABC-12
check "issue-1945 AC1 its review fix try is requeued for a worker on the PR's own branch" '[ $rc -eq 0 ] && [ "$(f ABC-12 state)" = "\"triaged\"" ] && [ "$(f ABC-12 branch)" = "\"fix/e\"" ] && [ "$(f ABC-12 fix.kind)" = "\"review\"" ]'
q set flaky-spec 'fix={"try":1,"of":2,"pr":51,"head":"abc","kind":"review","what":"x"}'
q requeue flaky-spec
check "issue-1945 AC2 a ticketless one with a try written is still refused" '[ $rc -eq 11 ] && [[ "$out" == *"adopted with no ticket"* ]]'
# An issue-<n> key (§4 Tracker none) is a ticket of its own, --filed or not.
pr 61 OPEN fix/issue-7 main "Issue seven"
q adopt issue-7 61
check "issue-1945 an issue-<n> key is adopted with its ticket" '[ $rc -eq 0 ] && [ "$(f issue-7 adopted_ticket)" = true ]'
# A tracker key adopted before adopt recorded --filed (it needed --filed all the same) counts as filed.
pr 62 OPEN fix/h main "Filed before"
q adopt ABC-15 62 --filed; q set ABC-15 adopted_ticket=null
q set ABC-15 'fix={"try":1,"of":2,"pr":62,"head":"abc","kind":"review","what":"x"}'
q requeue ABC-15
check "issue-1945 a tracker key adopted before adopted_ticket was recorded still gets its try" '[ $rc -eq 0 ] && [ "$(f ABC-15 adopted_ticket)" = null ] && [ "$(f ABC-15 state)" = "\"triaged\"" ]'
# A PR is reviewed once per head; an adopted PR gets one review-only try at a head.
pr 63 OPEN fix/i main "Reviewed once"
q adopt ABC-16 63 --filed
q set ABC-16 'fix={"try":1,"of":1,"pr":63,"head":"abc","kind":"rereview","what":"review its head: x"}' 'verdict_heads=[{"pr":63,"head":"abc"}]'
q requeue ABC-16
check "DS-1122 AC1 a review-only try at a head with a verdict posted is refused: that verdict stands" '[ $rc -eq 11 ] && [[ "$out" == *"ABC-16'"'"'s review-only try is refused: a review verdict is posted at PR #63'"'"'s head abc, and a head is reviewed once, so no review runs there again"* ]] && [ "$(f ABC-16 state)" = "\"done\"" ]'
q set ABC-16 'verdict_heads=[{"pr":63,"head":"older"}]'
q requeue ABC-16
check "DS-1122 AC2 a verdict at an older head is not reused: the try is requeued" '[ $rc -eq 0 ] && [ "$(f ABC-16 state)" = "\"triaged\"" ] && [ "$(f ABC-16 fix.kind)" = "\"rereview\"" ]'
pr 64 OPEN fix/j main "Tried once"
q adopt ABC-17 64 --filed
q set ABC-17 'fix={"try":1,"of":1,"pr":64,"head":"abc","kind":"rereview","what":"review its head: x","at":"T1"}' 'fix_tries=[{"try":1,"head":"abc","kind":"rereview","at":"T0"}]'
q requeue ABC-17
check "DS-1122 AC5 an adopted PR whose review-only try already ran at this head is refused" '[ $rc -eq 11 ] && [[ "$out" == *"adopted PR #64 already had its review-only try at its head abc"* ]] && [ "$(f ABC-17 state)" = "\"done\"" ]'
q set ABC-17 'fix_tries=[{"try":1,"head":"abc","kind":"rereview","at":"T1"}]'
q requeue ABC-17
check "DS-1122 AC5 the same try requeued again, as a paused or failed worker's is, is not refused" '[ $rc -eq 0 ] && [ "$(f ABC-17 state)" = "\"triaged\"" ]'
# Two adopts at once both land: each holds the queue lock from read to save.
pr 57 OPEN fix/f main "One"; pr 58 OPEN fix/g main "Two"
touch "$T/slow"
node "$B/queue.mjs" adopt para-one 57 >/dev/null 2>&1 & node "$B/queue.mjs" adopt para-two 58 >/dev/null 2>&1 & wait
rm -f "$T/slow"
out=""
check "#807 adopts made at once both land" '[ "$(f para-one result.pr)" = "\"57\"" ] && [ "$(f para-two result.pr)" = "\"58\"" ]'
q adopt missing 99
check "#807 a PR gh cannot read is refused, saying why" '[ $rc -eq 11 ] && [[ "$out" == *"gh could not read PR #99 on acme/widgets (no pull requests found for #99)"* ]]'
# #1532 AC5: a done red-base repair gives its branch up to the fix PR adopted from it; a live one does not.
q add base-red-main-20261126175511; q set base-red-main-20261126175511 branch=fix/base-red-main-20261126175511 state=done
pr 59 OPEN fix/base-red-main-20261126175511 main "Guard subscription-access-ending-soon"
q adopt ABC-13 59 --filed
check "#1532 AC5 a done repair's branch is taken over by the adopted fix PR, saying so" '[ $rc -eq 0 ] && [[ "$out" == *"base-red-main-20261126175511 is a done red-base repair, so it gave up its branch fix/base-red-main-20261126175511"* ]] && [ "$(f ABC-13 branch)" = "\"fix/base-red-main-20261126175511\"" ] && [ "$(f base-red-main-20261126175511 branch)" = null ]'
q add base-red-main-20261126190000; q set base-red-main-20261126190000 branch=fix/base-red-live state=parked
pr 60 OPEN fix/base-red-live main "Still the repair's"
q adopt ABC-14 60 --filed
check "#1532 AC5 a repair that is not done keeps its branch: refused as before" '[ $rc -eq 11 ] && [[ "$out" == *"branch fix/base-red-live is already base-red-main-20261126190000'"'"'s: nothing adopted"* ]]'

# DS-1316: takeover of a PR by another author.
echo 900 > "$T/next-pr"; : > "$T/gh.log"
pr 70 OPEN fix/sv-4449 main "Fix the export" mousedown "Closes the export bug." 1111111111111111111111111111111111111111
q takeover ABC-20 70 --filed
check "DS-1316 AC1 takeover of another author's PR makes the branch at its head commit" '[ $rc -eq 0 ] && grep -qx "api -X POST repos/acme/widgets/git/refs -f ref=refs/heads/fix/sv-4449-takeover -f sha=1111111111111111111111111111111111111111" "$T/gh.log"'
check "DS-1316 AC1 and opens a draft PR from it into the base, with the same title and body and a line naming the original" 'grep -qF "create [--repo] [acme/widgets] [--base] [main] [--head] [fix/sv-4449-takeover] [--draft] [--title] [Fix the export] [--body] [Closes the export bug." "$T/gh.log" && grep -qxF "Takes over #70 (by mousedown).]" "$T/gh.log"'
check "DS-1316 AC1 the ticket is adopted onto the new PR and branch" '[ "$(f ABC-20 result.pr)" = "\"900\"" ] && [ "$(f ABC-20 branch)" = "\"fix/sv-4449-takeover\"" ] && [ "$(f ABC-20 state)" = "\"done\"" ] && [ "$(f ABC-20 adopted_ticket)" = true ] && [ "$(f ABC-20 took_over)" = "\"70\"" ] && [[ "$out" == *"ABC-20 took over PR #70 by mousedown"* ]] && [[ "$out" == *"ABC-20 adopted PR #900 (fix/sv-4449-takeover into main)"* ]]'
asks(){ node -e 'try { const a = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).asks; console.log(JSON.stringify(a)); } catch { console.log("[]"); }' "$HOME/.desk-autopilot/$(ls "$HOME/.desk-autopilot" | head -1)/asks.json"; }
check "DS-1316 AC2 needs-you holds one ask to close the original, naming both PRs" '[ "$(asks | node -e "const a = JSON.parse(require(\"fs\").readFileSync(0, \"utf8\")); console.log(a.length, a.filter((x) => /Close PR #70 by mousedown/.test(x.text) && /#900/.test(x.text) && /gh pr close 70 --repo acme\/widgets --comment \"Taken over by #900\.\"/.test(x.recommendation)).length)")" = "1 1" ]'
: > "$T/gh.log"
pr 71 OPEN fix/mine main "My own" me
q takeover ABC-21 71 --filed
check "DS-1316 AC3 takeover of a PR by the handle adopts it as adopt does, with no new branch or PR" '[ $rc -eq 0 ] && [ "$(f ABC-21 result.pr)" = "\"71\"" ] && [ "$(f ABC-21 branch)" = "\"fix/mine\"" ] && [ "$(f ABC-21 took_over)" = undefined ] && [ ! -s "$T/gh.log" ] && [[ "$out" == *"ABC-21 adopted PR #71 (fix/mine into main)"* ]]'
check "DS-1316 AC3 and asks nothing of needs-you" '[ "$(asks | node -e "console.log(JSON.parse(require(\"fs\").readFileSync(0, \"utf8\")).length)")" = 1 ]'
pr 72 OPEN fix/closed main "Gone" mousedown; sed -i.bak 's/"OPEN"/"CLOSED"/' "$T/pr-72.json"
q takeover ABC-22 72 --filed
check "DS-1316 a closed PR is not taken over" '[ $rc -eq 11 ] && [[ "$out" == *"PR #72 is closed, not open: nothing taken over"* ]] && [ "$(f ABC-22 state)" = undefined ]'
q takeover ABC-23 70 --filed
check "DS-1316 a second takeover onto a branch a ticket already has is refused before anything is made" '[ $rc -eq 11 ] && [[ "$out" == *"branch fix/sv-4449-takeover is already ABC-20'"'"'s: nothing taken over"* ]]'
: > "$T/gh.log"; touch "$T/create-fails"
pr 73 OPEN fix/sv-4427 main "Fix the import" mousedown
q takeover ABC-24 73 --filed
rm -f "$T/create-fails"
check "DS-1316 a draft gh cannot open is refused, its new branch deleted again, nothing adopted" '[ $rc -eq 11 ] && [[ "$out" == *"gh could not open a draft PR from fix/sv-4427-takeover on acme/widgets (pull request create failed: GraphQL: no commits), and branch fix/sv-4427-takeover was deleted again: nothing taken over"* ]] && grep -qx "api -X DELETE repos/acme/widgets/git/refs/heads/fix/sv-4427-takeover" "$T/gh.log" && [ "$(f ABC-24 state)" = undefined ]'
q takeover ABC-25 70
check "DS-1316 a tracker key still needs --filed" '[ $rc -eq 11 ] && [[ "$out" == *"ABC-25 is a tracker key"* ]]'

rm -rf "$T"
echo "queue adopt: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
