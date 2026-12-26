#!/usr/bin/env bash
# suite: pass: spawns (cloud tracker steps, merged-PR tails, fix tries on a moved head, per-file budgets, conflicts)
# layer: L3
# budget: 445 DS-1858 (367 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs deciding what starts, its fourth part: a cloud ticket's tracker steps made by the pass,
# DS-573's parked tickets whose PR merged before their Jira tail, fix tries on a PR merged, closed or
# moved since, per-file collision budgets and their places, other batches' running tickets and
# handoffs, handoffs keeping their places, front tickets ahead of a handoff, and merge-time conflicts.
# The fourth of five parts of the old tests/test_pass_spawns.sh, which keeps the opening sections;
# cloud workers are tests/test_pass_spawns_cloud.sh, recoveries tests/test_pass_spawns_recovery.sh and
# screenshot uploads tests/test_pass_spawns_screenshots.sh. Runs the real pass.mjs, queue.mjs,
# harvest.mjs, batch-state.mjs and briefing.mjs with stub claude, gh, desk-jira, lsof, setup-worktree
# and spawn-worker (tests/pass_setup.sh, via tests/pass_spawns_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"
# Where the earlier sections leave this part: X-1's batch with X-9 running, the cloud workers' stub
# claude and a login that trusts the checkout, X-3's and X-2's batches, and a stub gh that says nothing.
# This repo's origin is DS-397's bare repo, whose main another clone moved on with x.txt, then pointed
# by DS-431 at an acme/widgets URL that holds no repo: DS-573 below points it back.
spawns_after_opening
spawns_cloud_stubs
spawns_trust_checkout
git init -q --bare -b main "$T/rc-origin.git"
git -C "$T/repo" remote add origin "$T/rc-origin.git"; git -C "$T/repo" push -q origin main:main 2>/dev/null
git clone -q -b main "$T/rc-origin.git" "$T/rc-other" 2>/dev/null
echo x > "$T/rc-other/x.txt"; git -C "$T/rc-other" add x.txt; git -C "$T/rc-other" commit -q -m "fix(x): D-1 add x, again"; git -C "$T/rc-other" push -q origin HEAD:main 2>/dev/null
git -C "$T/repo" fetch -q origin
git -C "$T/repo" remote set-url origin "file://$T/remotes/acme/widgets.git"
spawns_rc_grants
export DESK_QUEUE="$T/queue-rr.json" DESK_AUTOPILOT_STATE="$T/state-rr"; mkdir -p "$T/state-rr/logs" "$T/state-rr/tickets" "$T/state-rr/handoffs"
spawns_x3_batch
spawns_x2_batch
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"

# ---- a cloud ticket's tracker steps: made by the pass, since the session has no tracker access ------
# The fake desk-jira logs each call: C-1 and C-2 are In Progress with a transition to In Review, C-3 is
# already In Review. C-2's config does not grant jira-transition.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/cj-calls"
case "\$1" in
  comments) [ -f "$T/cj-said-\$2" ] && cat "$T/cj-said-\$2"; exit 0 ;;
  comment) echo "\$3" > "$T/cj-said-\$2" ;;
  get) [ "\$2" = C-3 ] && s="In Review" || s="In Progress"; printf '{"key":"%s","fields":{"status":{"name":"%s"}}}\n' "\$2" "\$s" ;;
  transitions) printf '21\tStart review\t-> In Review\n31\tClose\t-> Done\n' ;;
  transition) echo "\$2 -> In Review" ;;
esac
EOF
chmod +x "$T/stub/desk-jira"
for v in y:yes a:ask; do sed -e "s#^\(| \`pr-images\` .*\)\$#\1\\
| \`jira-comment\` | Comment | \`yes\` | \`yes\` |\\
| \`jira-transition\` | Move | \`yes\` | \`${v#*:}\` |#" "$T/config.md" > "$T/config-cj${v%%:*}.md"
  printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `C-[0-9]+` |\n| Review state | `In Review` |\n| Done state | `Done` |\n' >> "$T/config-cj${v%%:*}.md"; done
export DESK_QUEUE="$T/queue-cj.json" DESK_AUTOPILOT_STATE="$T/state-cj"; mkdir -p "$T/state-cj/logs"; q init cj
for k in C-1 C-3; do q add "$k"; q set "$k" state=done location=cloud "result.pr=5${k#C-}" tracker_steps=due; done
out=$(DESK_CONFIG="$T/config-cjy.md" node "$B/pass.mjs" 2>&1)
check "a cloud ticket's PR-link comment and its move to §4 Review state are made by the pass" \
  'grep -qx "comment C-1 PR #51, opened by a cloud session: https://github.com/acme/widgets/pull/51 (C-1/desk-autopilot cloud PR)" "$T/cj-calls" && grep -qx "transition C-1 21" "$T/cj-calls" && echo "$out" | grep -qF "C-1 cloud PR #51 → tracker: commented the link to PR #51, and moved it from In Progress to In Review" && [ "$(field C-1 tracker_steps)" != "\"due\"" ]'
check "one already in §4 Review state is commented on, never moved" '! grep -q "^transition C-3" "$T/cj-calls" && grep -q "^comment C-3 " "$T/cj-calls"'
: > "$T/cj-calls"; q set C-1 tracker_steps=due; out=$(DESK_CONFIG="$T/config-cjy.md" node "$B/pass.mjs" 2>&1)
check "a comment already on the ticket is not posted again" '! grep -q "^comment C-1" "$T/cj-calls"'
q add C-2; q set C-2 state=done location=cloud result.pr=52 tracker_steps=due
out=$(DESK_CONFIG="$T/config-cja.md" node "$B/pass.mjs" 2>&1)
check "a step whose §3 row is not yes is the person's, with its command" \
  '! grep -q "^transition C-2" "$T/cj-calls" && echo "$out" | grep -qF "C-2: cloud PR #52'"'"'s tracker step is to be made by hand: config §3 jira-transition is \"ask\": move it to In Review with desk-jira transition C-2"'

# ---- DS-573: a parked ticket whose own PR merged before its Jira tail was done goes back to a worker
# for its after-merge steps only. PR 701, 703 and 704 merged, 702 is open; MT-3 is done in Jira. GitHub's
# list of merged PRs holds 701 and 704 from the tickets' own branches, which the spawn's shipped-elsewhere
# check must not read as shipped.
export DESK_QUEUE="$T/queue-mt.json" DESK_AUTOPILOT_STATE="$T/state-mt"; mkdir -p "$T/state-mt/logs"
{ cat "$T/config.md"; printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `MT-[0-9]+` |\n'; } > "$T/config-mt.md"
cat > "$T/stub/gh" <<'EOF'
#!/bin/sh
case "$*" in
  "pr view 701 "*|"pr view 703 "*|"pr view 704 "*|"pr view 705 "*) echo '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-12T09:01:00Z"}' ;;
  "pr view 702 "*) echo '{"state":"OPEN","isDraft":true,"mergedAt":null}' ;;
  *"--search"*|*"--author"*) echo 'GraphQL: API rate limit exceeded for search' >&2; exit 1 ;;
  "pr list --repo "*" --state merged --limit "*" --json number,title,headRefName,mergedAt,url,createdAt") echo '[{"number":701,"title":"fix(x): MT-1 add x","headRefName":"fix/MT-1","mergedAt":"2099-01-01T09:01:00Z"},{"number":704,"title":"fix(x): MT-4 add x","headRefName":"fix/MT-4","mergedAt":"2099-01-01T09:01:00Z"},{"number":705,"title":"fix(x): MT-5 add x","headRefName":"fix/MT-5","mergedAt":"2099-01-01T09:01:00Z"}]' ;;
  "pr list"*) echo '[]' ;;
esac
exit 0
EOF
cat > "$T/stub/desk-jira" <<'EOF'
#!/bin/sh
[ "$1" = get ] || exit 0
[ "$2" = MT-5 ] && { echo "desk-jira: 503 from Jira" >&2; exit 1; }
c=indeterminate; [ "$2" = MT-3 ] && c=done
printf '{"key":"%s","fields":{"status":{"statusCategory":{"key":"%s"}}}}\n' "$2" "$c"
EOF
chmod +x "$T/stub/gh" "$T/stub/desk-jira"
export DESK_CONFIG="$T/config-mt.md"
q init mt; q set-batch concurrency=4
MQ="MT-1: PR #701's unit tests are red: which fixture should win?"
q add MT-1; q set MT-1 lane=A branch=fix/MT-1 draft_pr=701 handoff_stage=7; q park MT-1 "$MQ"
q add MT-2; q set MT-2 lane=A branch=fix/MT-2 draft_pr=702; q park MT-2 "MT-2: which fixture should win?"
q add MT-3; q set MT-3 lane=A draft_pr=703; q park MT-3 "MT-3: which fixture should win?"
q add MT-4; q set MT-4 state=parked lane=A branch=fix/MT-4 draft_pr=704 'park={"question":"MT-4: waiting on PR #704 to merge","clears_when":{"kind":"pr-merged","pr":704}}'
# MT-5's branch adds nothing to main (origin's main already holds x.txt) and merged PR #705 names it,
# but its Jira read fails: it is left parked, never dropped as a duplicate with its tail unread. Origin
# goes back to DS-397's, whose main holds x.txt, so dropDuplicate would drop it were it reached.
git -C "$T/repo" remote set-url origin "$T/rc-origin.git"
git -C "$T/repo" worktree add -q -b fix/MT-5 "$T/wt/MT-5" main
echo x > "$T/wt/MT-5/x.txt"; git -C "$T/wt/MT-5" add x.txt; git -C "$T/wt/MT-5" commit -q -m "fix(x): MT-5 add x"
q add MT-5; q set MT-5 lane=A branch=fix/MT-5 "worktree=$T/wt/MT-5" draft_pr=705; q park MT-5 "MT-5: which fixture should win?"
out=$(node "$B/pass.mjs" 2>&1)
MTB="$T/state-mt/briefings/MT-1.md"
check "DS-573 AC1 a parked ticket whose PR merged, not done in Jira, is requeued and spawned, with no question left" \
  '[ "$(field MT-1 state)" = "\"running\"" ] && [ "$(field MT-1 park)" = null ] && [ "$(field MT-1 merged_tail)" = 701 ] && [ "$(field MT-1 prev_park.question)" = "\"$MQ\"" ] && echo "$out" | grep -qF "MT-1: its PR #701 merged while it was parked, and it is not done in Jira: requeued for its after-merge steps only, with no push"'
check "DS-573 AC1 its briefing names the merge" \
  'grep -qF "## Your PR has merged: run only the steps after the merge" "$MTB" && grep -qF "A pass found PR #701 merged at 2026-11-12 09:01 UTC, and MT-1 is not done in Jira yet." "$MTB" && grep -qF "The last round parked on: $MQ" "$MTB"'
check "DS-573 AC2 its briefing says to run only the after-merge steps and not to push, starting from Stage 0, not its handoff" \
  'grep -qF "this round does not push, rebase, merge any branch, open or edit a PR, or change code" "$MTB" && grep -qF "Run only the steps left after a merge: desk-ticket Stage 8" "$MTB" && grep -qF "AUTOPILOT_DONE: pr=701" "$MTB" && ! grep -qF "## What cleared your last park" "$MTB" && [ "$(field MT-1 handoff_stage)" = null ]'
check "DS-573 AC3 a parked ticket whose PR is still open is left as it was" \
  '[ "$(field MT-2 state)" = "\"parked\"" ] && [ "$(field MT-2 park.question)" = "\"MT-2: which fixture should win?\"" ] && [ "$(field MT-2 merged_tail)" = null ] && ! echo "$out" | grep -q "MT-2: its PR"'
check "DS-573 a ticket already done in Jira is not requeued for a tail" \
  '[ "$(field MT-3 state)" = "\"parked\"" ] && [ "$(field MT-3 merged_tail)" = null ]'
check "DS-573 AC1 a park whose recorded condition holds, its PR merged and not done in Jira, is requeued for its tail, not recorded done" \
  '[ "$(field MT-4 state)" = "\"running\"" ] && [ "$(field MT-4 merged_tail)" = 704 ] && grep -qF "A pass found PR #704 merged at 2026-11-12 09:01 UTC" "$T/state-mt/briefings/MT-4.md" && echo "$out" | grep -qF "MT-4: its PR #704 merged while it was parked"'
check "DS-573 a merged PR whose Jira read fails is left parked, its branch and worktree kept, not recorded done as a duplicate" \
  '[ "$(field MT-5 state)" = "\"parked\"" ] && [ "$(field MT-5 park.question)" = "\"MT-5: which fixture should win?\"" ] && [ "$(field MT-5 merged_tail)" = null ] && [ -e "$T/wt/MT-5" ] && git -C "$T/repo" rev-parse --verify -q refs/heads/fix/MT-5 >/dev/null && echo "$out" | grep -qF "MT-5: whether its PR #705 merged, or its ticket is done, could not be read" && ! echo "$out" | grep -qF "MT-5: its branch fix/MT-5 adds nothing"'
# The tail worker parks in its turn: that park is the person's, never requeued again on the same PR.
# Its branch adds nothing to main once squash-merged, and merged PR #701 names it: still never dropped.
git -C "$T/repo" worktree add -q -B fix/MT-1 "$T/wt/MT-1-tail" main
echo x > "$T/wt/MT-1-tail/x.txt"; git -C "$T/wt/MT-1-tail" add x.txt; git -C "$T/wt/MT-1-tail" commit -q -m "fix(x): MT-1 add x"
q set MT-1 "worktree=$T/wt/MT-1-tail"
q park MT-1 "MT-1: jira-close-own-merged is ask: may I move it to Done?"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-573 a park of the tail worker's own stays parked for the person, its branch kept, not recorded done as a duplicate" \
  '[ "$(field MT-1 state)" = "\"parked\"" ] && [ "$(field MT-1 park.question)" = "\"MT-1: jira-close-own-merged is ask: may I move it to Done?\"" ] && [ -e "$T/wt/MT-1-tail" ] && git -C "$T/repo" rev-parse --verify -q refs/heads/fix/MT-1 >/dev/null && ! echo "$out" | grep -qF "MT-1: its PR #701 merged" && ! echo "$out" | grep -qF "MT-1: its branch fix/MT-1 adds nothing"'

# A fix try queued against its PR is spawned only once the PR is read again and is still open at the
# try's head. FT-1's PR merged since, FT-2's was closed, FT-3's head moved, FT-4's is as it was, and
# FT-5's cannot be read.
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue-ft.json" DESK_AUTOPILOT_STATE="$T/state-ft"; mkdir -p "$T/state-ft/logs"; : > "$T/ft-spawns"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1" >> "$T/ft-spawns"; echo "[spawn] ticket=\$1"
EOF
cat > "$T/stub/gh" <<'EOF'
#!/bin/sh
case "$*" in
  "pr view 901 "*|"pr view 911 "*) echo '{"state":"MERGED","mergedAt":"2026-11-12T15:38:26Z","headRefOid":"h1","statusCheckRollup":[]}' ;;
  "pr view 902 "*) echo '{"state":"CLOSED","mergedAt":null,"headRefOid":"h1","statusCheckRollup":[]}' ;;
  "pr view 903 "*) echo '{"state":"OPEN","mergedAt":null,"headRefOid":"h2","statusCheckRollup":[]}' ;;
  "pr view 904 "*) echo '{"state":"OPEN","mergedAt":null,"headRefOid":"h1","statusCheckRollup":[]}' ;;
  "pr view 905 "*) echo 'HTTP 502: Bad Gateway' >&2; exit 1 ;;
  "pr view 906 "*|"pr view 907 "*|"pr view 909 "*) echo '{"state":"OPEN","mergedAt":null,"headRefOid":"h2","statusCheckRollup":[]}' ;;
  "pr view 908 "*) echo '{"state":"CLOSED","mergedAt":null,"headRefOid":"h2","statusCheckRollup":[]}' ;;
  "pr list "*) echo '[]' ;;
esac
exit 0
EOF
q init ft; q set-batch concurrency=5
for k in 1 2 3 4 5; do
  q add "FT-$k"; q set "FT-$k" state=triaged lane=A "branch=fix/FT-$k" "result.pr=90$k" \
    'fix={"try":2,"of":2,"pr":90'"$k"',"head":"h1","kind":"checks","what":"red: Lint","checks":[{"name":"Lint","url":null}],"at":"2026-11-12T15:28:05Z"}' \
    'fix_tries=[{"try":1,"head":"h0","kind":"checks","what":"red: Lint","at":"2026-11-12T12:00:00Z"},{"try":2,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}]'
done
# FT-6's feedback try and FT-7's instruction from the person both meet a moved head; FT-8 is a killed
# worker's session waiting to resume, whose PR was closed since.
q add FT-6; q set FT-6 state=triaged lane=A branch=fix/FT-6 result.pr=906 \
  'fix={"try":1,"of":2,"pr":906,"head":"h1","kind":"feedback","what":"review feedback: 1 unresolved thread","threads":[{"id":"PRRT_1","text":"a thread"}],"at":"2026-11-12T15:28:05Z"}' \
  'fix_tries=[{"try":1,"head":"h1","kind":"feedback","what":"review feedback: 1 unresolved thread","at":"2026-11-12T15:28:05Z"}]'
q add FT-7; q set FT-7 state=triaged lane=A branch=fix/FT-7 result.pr=907 \
  'fix={"try":1,"of":1,"pr":907,"head":"h1","kind":"instruction","ready":true,"what":"your instruction","answer":"rename the flag"}'
# Its spawn cleared result, so FT-8 has no result.pr of its own.
q add FT-8; q set FT-8 state=triaged lane=A branch=fix/FT-8 resume=pending \
  'fix={"try":1,"of":2,"pr":908,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}' \
  'fix_tries=[{"try":1,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}]'
out=$(node "$B/pass.mjs" 2>&1)
check "#1396 a fix try whose PR merged since records the merge naming that PR" '[ "$(field FT-1 merge.pr)" = 901 ]'
check "DS-605 AC1 a fix try whose PR merged since spawns no worker, is finished, and the ticket is recorded merged" \
  '! grep -qx FT-1 "$T/ft-spawns" && [ "$(field FT-1 state)" = "\"done\"" ] && [ "$(field FT-1 fix.finished)" != null ] && [ "$(field FT-1 merged_at)" = "\"2026-11-12T15:38:26.000Z\"" ] && echo "$out" | grep -qF "FT-1: its fix try 2 of 2 on PR #901 was not spawned, PR #901 merged at 2026-11-12T15:38:26Z: the try is finished and the ticket done on its PR again, recorded merged"'
check "DS-605 AC2 a fix try whose PR was closed unmerged spawns no worker and is finished" \
  '! grep -qx FT-2 "$T/ft-spawns" && [ "$(field FT-2 state)" = "\"done\"" ] && [ "$(field FT-2 fix.finished)" != null ] && [ "$(field FT-2 fix.ended)" = "\"PR #902 was closed unmerged\"" ] && [ "$(field FT-2 merged_at)" = null ]'
check "DS-605 AC3 a fix try whose PR head moved past the try's spawns no worker and is finished with head moved" \
  '! grep -qx FT-3 "$T/ft-spawns" && [ "$(field FT-3 state)" = "\"done\"" ] && [ "$(field FT-3 fix.finished)" != null ] && field FT-3 fix.ended | grep -q "^\"head moved: PR #903 is at h2, past h1"'
check "DS-605 a try that ended with no worker is taken out of fix_tries, so it spends none of the PR's tries" \
  '[ "$(field FT-3 fix_tries | jq -c "[.[].try]")" = "[1]" ] && [ "$(field FT-4 fix_tries | jq -c "[.[].try]")" = "[1,2]" ]'
check "DS-605 AC4 a fix try whose PR is open at the try's head spawns, as before" \
  'grep -qx FT-4 "$T/ft-spawns" && [ "$(field FT-4 state)" = "\"running\"" ] && [ "$(field FT-4 fix.finished)" = null ]'
check "DS-605 AC5 a fix try whose PR cannot be read is not spawned this pass, and the report says why" \
  '! grep -qx FT-5 "$T/ft-spawns" && [ "$(field FT-5 state)" = "\"triaged\"" ] && [ "$(field FT-5 fix.finished)" = null ] && echo "$out" | grep -qF "FT-5: its fix try 2 of 2 on PR #905 was not spawned: the PR could not be read"'
check "DS-1942 AC3 and keeps why on the ticket, which needs-you lists after an hour; a try whose PR was read keeps nothing" \
  '[ "$(field FT-5 pr_unread.pr)" = 905 ] && field FT-5 pr_unread.why | grep -qF "HTTP 502: Bad Gateway" && [ "$(field FT-3 pr_unread)" = null ]'
check "DS-605 a try ended before any worker ran it is marked so, and its threads are not replied on or resolved as worked" \
  '! grep -qx FT-6 "$T/ft-spawns" && [ "$(field FT-6 fix.no_worker)" = true ] && [ "$(field FT-3 fix.no_worker)" = true ] && [ "$(field FT-6 fix.resolved)" = null ] && ! echo "$out" | grep -q "FT-6.*resolved"'
check "DS-605 the person's instruction is not ended by a moved head: its worker carries it out at the new head" \
  'grep -qx FT-7 "$T/ft-spawns" && [ "$(field FT-7 fix.finished)" = null ]'
check "DS-605 a session waiting to resume on a PR closed since is not resumed, and keeps its try as made" \
  '! grep -qx FT-8 "$T/ft-spawns" && [ "$(field FT-8 state)" = "\"done\"" ] && [ "$(field FT-8 resume)" = null ] && [ "$(field FT-8 fix.no_worker)" = null ] && [ "$(field FT-8 fix_tries | jq length)" = 1 ] && [ "$(field FT-8 result.pr)" = 908 ] && echo "$out" | grep -qF "FT-8: its fix try 1 of 2 on PR #908 was not resumed, PR #908 was closed unmerged"'
# A review try is spawned only while no verdict is posted at its head. FT-20's has one, not clean, FT-21's
# only one for an older head, FT-22's one by a login that does not count, FT-23's worker started before,
# FT-24's is a checks try, and FT-25's stands in for a Stage 7 session.
export DESK_CONFIG="$T/config-ftr.md" DESK_QUEUE="$T/queue-ftr.json" DESK_AUTOPILOT_STATE="$T/state-ftr"; mkdir -p "$T/state-ftr/logs" "$T/state-ftr/handoffs"
{ cat "$T/config.md"; printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `ben` |\n'; } > "$T/config-ftr.md"
FTH=$(printf 'a%.0s' $(seq 40)); FTO=$(printf 'b%.0s' $(seq 40))
ftrev(){ printf '{"state":"OPEN","mergedAt":null,"headRefOid":"%s","statusCheckRollup":[],"reviews":[{"author":{"login":"%s"},"body":"<!-- desk-review:local -->\\n<!-- desk-review:verdict v=1 sha=%s p0=1 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->\\nx"}]}\n' "$FTH" "$2" "$3" > "$T/ftr-$1.json"; }
ftrev 920 ben "$FTH"; ftrev 921 ben "$FTO"; ftrev 922 stranger "$FTH"; ftrev 923 ben "$FTH"; ftrev 924 ben "$FTH"; ftrev 925 ben "$FTH"
cp "$T/stub/gh" "$T/stub-gh.kept"
printf '#!/bin/sh\ncase "$*" in "pr view "*) cat "%s/ftr-$3.json" ;; "pr list "*) echo "[]" ;; esac\nexit 0\n' "$T" > "$T/stub/gh"
q init ftr; q set-batch concurrency=6
ftr(){ q add "FT-$1"; q set "FT-$1" state=triaged lane=A "branch=fix/FT-$1" "result.pr=9$1" \
  'fix={"try":1,"of":2,"pr":9'"$1"',"head":"'"$FTH"'","kind":"'"$2"'","what":"review its head: no desk-review verdict is posted on it","at":"2026-11-12T15:28:05Z"'"${3:-}"'}' \
  'fix_tries=[{"try":1,"head":"'"$FTH"'","kind":"'"$2"'","at":"2026-11-12T15:28:05Z"}]'; }
ftr 20 rereview; ftr 21 rereview; ftr 22 rereview; ftr 23 rereview ',"started":"2026-11-12T15:30:00Z"'; ftr 24 checks ',"checks":[{"name":"Lint","url":null}]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1905 AC1 a review try whose head got a verdict while it was queued spawns no worker, writes no briefing, and counts as no try made" \
  '! grep -qx FT-20 "$T/ft-spawns" && [ ! -e "$T/state-ftr/briefings/FT-20.md" ] && [ "$(field FT-20 state)" = "\"done\"" ] && [ "$(field FT-20 result.pr)" = 920 ] && [ "$(field FT-20 fix.no_worker)" = true ] && [ "$(field FT-20 fix_tries | jq length)" = 0 ] && echo "$out" | grep -qF "on PR #920 was not spawned, a review verdict is posted at PR #920'"'"'s head aaaaaaaaa since the try was queued: the try is finished and the ticket done on its PR again"'
check "DS-1905 a verdict for an older head, or by a login that does not count, leaves the review try to spawn" \
  'grep -qx FT-21 "$T/ft-spawns" && grep -qx FT-22 "$T/ft-spawns" && [ "$(field FT-21 fix.finished)" = null ] && [ "$(field FT-22 fix.finished)" = null ]'
# A pass starts two workers at once here, so FT-23 and FT-24 are read by the next one.
q set FT-21 state=done; q set FT-22 state=done; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1905 AC1 a review try whose worker started, and was requeued with a verdict at its head, is not spawned again, and stays a try made" \
  '! grep -qx FT-23 "$T/ft-spawns" && [ ! -e "$T/state-ftr/briefings/FT-23.md" ] && [ "$(field FT-23 state)" = "\"done\"" ] && [ "$(field FT-23 fix.finished)" != null ] && [ "$(field FT-23 fix.no_worker)" = null ] && [ "$(field FT-23 fix_tries | jq length)" = 1 ] && echo "$out" | grep -qF "on PR #923 was not spawned again, a review verdict is posted at PR #923"'
check "DS-1905 a try of another kind is not ended by a verdict at the head" \
  'grep -qx FT-24 "$T/ft-spawns" && [ "$(field FT-24 fix.finished)" = null ]'
q set-batch concurrency=1; for k in 21 22 23 24; do q set "FT-$k" state=done; done
git -C "$T/repo" worktree add -q -b fix/FT-25 "$T/wt/FT-25" main
hfile FT-25 7 "typecheck: pass"; ftr 25 rereview ',"replaces":"7","then":"8"'; q set FT-25 "worktree=$T/wt/FT-25"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1905 a review try standing in for Stage 7 is ended by the verdict too, and the stage after it still follows" \
  'echo "$out" | grep -qF "its review try on PR #925 is finished, and a fresh session from Stage 8 is queued" && [ "$(field FT-25 state)" != "\"done\"" ] && [ "$(field FT-25 handoff_stage)" = 8 ] && [ "$(field FT-25 fix.no_worker)" = true ] && field FT-25 fix.ended | grep -qF "a review verdict is posted at PR #925"'
check "DS-1950 a ticket whose fix try the spawn loop ended, queued again in the same pass, has its reason in why idle, and no desk finding" \
  'echo "$out" | grep -qF "why idle: 1 eligible ticket(s) spawned nothing — FT-25: passed over this pass, as its fix try ended with no worker, and the next pass looks again" && ! grep -qF "no reason recorded" "$T/state-ftr/findings.jsonl"'
mv "$T/stub-gh.kept" "$T/stub/gh"; export DESK_CONFIG="$T/config.md"
# FT-9's migration renames try holds the merge as an instruction does; a pass of its own, so it has a slot.
export DESK_QUEUE="$T/queue-ft9.json" DESK_AUTOPILOT_STATE="$T/state-ft9"; mkdir -p "$T/state-ft9/logs"
q init ft9; q set-batch concurrency=1
q add FT-9; q set FT-9 state=triaged lane=A branch=fix/FT-9 result.pr=909 \
  'fix={"try":1,"of":2,"extra":true,"pr":909,"head":"h1","kind":"renames","base":"main","renames":[{"from":"a","to":"b","old":"001_a","new":"002_a","files":["src/a.test.ts"]}],"what":"its files name a migration main renamed"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-605 a migration renames try, which holds the merge, is not ended by a moved head either" \
  'grep -qx FT-9 "$T/ft-spawns" && [ "$(field FT-9 fix.finished)" = null ]'
# FT-11's PR merged since too, and the merge driver already recorded who merged it; a pass of its own.
export DESK_QUEUE="$T/queue-ft11.json" DESK_AUTOPILOT_STATE="$T/state-ft11"; mkdir -p "$T/state-ft11/logs"
q init ft11; q set-batch concurrency=1
q add FT-11; q set FT-11 state=triaged lane=A branch=fix/FT-11 result.pr=911 \
  'merge={"by":"merge driver","pr":911,"head_sha":"0123456789abcdef0123456789abcdef01234567","base":"main","at":"2026-11-12T15:38:26.000Z"}' \
  'fix={"try":1,"of":2,"pr":911,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}' \
  'fix_tries=[{"try":1,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}]'
out=$(node "$B/pass.mjs" 2>&1)
check "#1396 a fix try ending on a merge already recorded with its PR and merger keeps that record" \
  '! grep -qx FT-11 "$T/ft-spawns" && [ "$(field FT-11 fix.finished)" != null ] && [ "$(field FT-11 merge.by)" = "\"merge driver\"" ] && [ "$(field FT-11 merge.pr)" = 911 ] && [ "$(field FT-11 merge.base)" = "\"main\"" ]'
# FT-10's fix try worker parked, and its PR #901 merged since: tailAfterMerge sent it back for
# its after-merge steps (merged_tail, cleared.tail). That tail spawns; its merged PR does not end it.
export DESK_QUEUE="$T/queue-ft10.json" DESK_AUTOPILOT_STATE="$T/state-ft10"; mkdir -p "$T/state-ft10/logs"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1 task=\${AUTOPILOT_TASK:-}" >> "$T/ft-spawns"; echo "[spawn] ticket=\$1"
EOF
q init ft10; q set-batch concurrency=1
q add FT-10; q set FT-10 state=triaged lane=A branch=fix/FT-10 result.pr=901 merged_tail=901 \
  'cleared={"what":"PR #901 merged at 2026-11-12 15:38 UTC, and FT-10 is not done in Jira yet","tail":{"pr":901,"merged_at":"2026-11-12T15:38:26Z"}}' \
  'fix={"try":1,"of":2,"pr":901,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}' \
  'fix_tries=[{"try":1,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-605 a ticket sent back for its after-merge steps spawns for them: its merged PR does not end it, and its fix try is finished, kept as made" \
  'grep -qx "FT-10 task=" "$T/ft-spawns" && [ "$(field FT-10 state)" = "\"running\"" ] && [ "$(field FT-10 fix.finished)" != null ] && [ "$(field FT-10 fix.no_worker)" = null ] && [ "$(field FT-10 fix_tries | jq length)" = 1 ] && grep -qF "## Your PR has merged: run only the steps after the merge" "$T/state-ft10/briefings/FT-10.md" && ! grep -qF "## Fix try" "$T/state-ft10/briefings/FT-10.md" && ! echo "$out" | grep -qF "FT-10: its fix try"'
# FT-11 and FT-12's fix try workers started (fix.started), parked, and were requeued once answered:
# FT-11's worker pushed its PR #903 to h2 itself, and FT-12's PR #902 was closed since.
export DESK_QUEUE="$T/queue-ft11.json" DESK_AUTOPILOT_STATE="$T/state-ft11"; mkdir -p "$T/state-ft11/logs"
q init ft11; q set-batch concurrency=2
for k in 11 12; do
  pr=903; [ "$k" = 12 ] && pr=902
  q add "FT-$k"; q set "FT-$k" state=triaged lane=A "branch=fix/FT-$k" \
    'fix={"try":1,"of":2,"pr":'"$pr"',"head":"h1","kind":"checks","what":"red: Lint","checks":[{"name":"Lint","url":null}],"at":"2026-11-12T15:28:05Z","started":"2026-11-12T15:30:00Z"}' \
    'fix_tries=[{"try":1,"head":"h1","kind":"checks","what":"red: Lint","at":"2026-11-12T15:28:05Z"}]'
done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-605 a started try requeued after its park is not ended by a head its own worker moved: it spawns again" \
  'grep -q "^FT-11 task=" "$T/ft-spawns" && [ "$(field FT-11 state)" = "\"running\"" ] && [ "$(field FT-11 fix.finished)" = null ] && [ "$(field FT-11 fix.no_worker)" = null ]'
check "DS-605 a started try whose PR was closed since ends, kept as a try made, not marked no_worker" \
  '! grep -q "^FT-12 " "$T/ft-spawns" && [ "$(field FT-12 state)" = "\"done\"" ] && [ "$(field FT-12 fix.no_worker)" = null ] && [ "$(field FT-12 fix_tries | jq length)" = 1 ] && echo "$out" | grep -qF "FT-12: its fix try 1 of 2 on PR #902 was not spawned again, PR #902 was closed unmerged"'
check "DS-605 the spawn that starts a fix try marks it started" \
  '[ "$(DESK_QUEUE="$T/queue-ft.json" field FT-4 fix.started)" != null ] && [ "$(DESK_QUEUE="$T/queue-ft.json" field FT-1 fix.started)" = null ]'
# FT-13's spawn is refused by spawn-worker.sh: no worker ran, so its try is not marked started.
export DESK_QUEUE="$T/queue-ft13.json" DESK_AUTOPILOT_STATE="$T/state-ft13"; mkdir -p "$T/state-ft13/logs"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "[spawn-worker] refused: a stage file is missing"; exit 1
EOF
q init ft13; q set-batch concurrency=1
q add FT-13; q set FT-13 state=triaged lane=A branch=fix/FT-13 result.pr=904 \
  'fix={"try":1,"of":2,"pr":904,"head":"h1","kind":"checks","what":"red: Lint","checks":[{"name":"Lint","url":null}],"at":"2026-11-12T15:28:05Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-605 a fix try whose spawn was refused is not marked started, so it is still a try no worker ran" \
  '[ "$(field FT-13 state)" = "\"failed\"" ] && [ "$(field FT-13 spawn_failed)" = true ] && [ "$(field FT-13 fix.started)" = null ]'
# FT-14's spawn copies the queue file as it starts: what desk-q reads before the worker is up.
export DESK_QUEUE="$T/queue-ft14.json" DESK_AUTOPILOT_STATE="$T/state-ft14"; mkdir -p "$T/state-ft14/logs"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
cp "$T/queue-ft14.json" "$T/ft-at-spawn.json"; echo "[spawn] ticket=\$1"
EOF
q init ft14; q set-batch concurrency=1
q add FT-14; q set FT-14 state=triaged lane=A branch=fix/FT-14 result.pr=904 \
  'fix={"try":1,"of":2,"pr":904,"head":"h1","kind":"checks","what":"red: Lint","checks":[{"name":"Lint","url":null}],"at":"2026-11-12T15:28:05Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1583 the queue says a fix try started whenever it says its ticket is running, its worker's start included" \
  '[ "$(jq -r .tickets[\"FT-14\"].state "$T/ft-at-spawn.json")" = running ] && jq -e ".tickets[\"FT-14\"].fix.started != null" "$T/ft-at-spawn.json" >/dev/null'

# ---- DS-755: tickets naming one file start up to its per-file budget. On main, src/big.ts and
# src/hot.ts are 1,200 lines and src/edge.ts 1,000. Each case is a queue of its own, cap 8.
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1" >> "$T/fb-spawns"; echo "[spawn] ticket=\$1"
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}, {\"sessionId\": \"live-2\"}, {\"sessionId\": \"live-3\"}]'" > "$T/stub/claude"
git -C "$T/repo" checkout -q main
mkdir -p "$T/repo/src"; seq 1 1200 > "$T/repo/src/big.ts"; seq 1 1000 > "$T/repo/src/edge.ts"; seq 1 1200 > "$T/repo/src/hot.ts"
git -C "$T/repo" add src; git -C "$T/repo" commit -q -m "budget fixtures"
fbconf(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `8 / 8` |\n'; case "$1" in '') ;; *'`'*) printf '| Per-file collision budget | x | %s |\n' "$1" ;; *) printf '| Per-file collision budget | x | `%s` |\n' "$1" ;; esac; } > "$T/config-fb.md"; }
# fbq <name> <row>: a fresh queue under that row; fbt <KEY> <state> <files...>: a ticket and its triage record.
fbq(){ fbconf "$2"; export DESK_CONFIG="$T/config-fb.md" DESK_QUEUE="$T/queue-$1.json" DESK_AUTOPILOT_STATE="$T/state-$1"; mkdir -p "$T/state-$1/logs" "$T/state-$1/triage"; : > "$T/fb-spawns"; q init "$1"; q set-batch concurrency=8 concurrency_by=user; }
fbt(){ k=$1 st=$2; shift 2; jq -nc '{files_in_scope: $ARGS.positional}' --args "$@" > "$DESK_AUTOPILOT_STATE/triage/$k.json"; q add "$k"; q set "$k" "state=$st" "branch=fix/$k"; }
spawned(){ grep -qx "$1" "$T/fb-spawns"; }

fbq fba ''
# FB-1 to FB-4 name one file each, so the pass's re-sort (equal gates, then fewer files) keeps
# them in queue order and the budget, not the sort, decides which start.
fbt FB-1 triaged src/big.ts; fbt FB-2 triaged src/big.ts; fbt FB-3 triaged src/big.ts
fbt FB-4 triaged src/big.ts; fbt FB-5 triaged src/edge.ts; fbt FB-6 triaged src/edge.ts; fbt FB-9 triaged src/edge.ts
fbt FB-7 triaged src/new.ts src/big.ts; fbt FB-8 triaged src/solo.ts; q set FB-8 collides_with=FB-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC1 with no budget row, three ready tickets naming a file over 1,000 lines on the base all start" \
  'spawned FB-1 && spawned FB-2 && spawned FB-3'
check "DS-755 AC2 a fourth naming it does not start, and the report names the file and the three running" \
  '! spawned FB-4 && [ "$(field FB-4 state)" = "\"triaged\"" ] && echo "$out" | grep "^held back by a collision:" | grep -qF "FB-4 (src/big.ts has 3 running of its 3: FB-1, FB-2, FB-3)"'
check "DS-755 AC3 AC9 DS-1032 AC3 of three naming a 1,000-line file, the first two in queue order start and the third waits" \
  'spawned FB-5 && spawned FB-6 && ! spawned FB-9 && echo "$out" | grep -qF "FB-9 (src/edge.ts has 2 running of its 2: FB-5, FB-6)"'
check "DS-755 AC5 a ticket naming two files, one at its budget, does not start" '! spawned FB-7 && [ "$(field FB-7 state)" = "\"triaged\"" ]'
check "DS-755 AC7 an admission-time collides_with naming a running ticket that shares no file in the triage records holds nothing" 'spawned FB-8'
check "DS-755 the metrics line names each held ticket's files at their budget and the running tickets filling them" \
  'tail -n 1 "$T/state-fba/passes.jsonl" | jq -e ".held.collision == 3 and (.collisions | map(select(.key == \"FB-7\")) == [{\"key\":\"FB-7\",\"with\":[\"FB-1\",\"FB-2\",\"FB-3\"],\"files\":[\"src/big.ts\"],\"holds\":[{\"file\":\"src/big.ts\",\"k\":3,\"with\":[\"FB-1\",\"FB-2\",\"FB-3\"]}]}])" >/dev/null'

fbq fbb ''
fbt FB-11 running src/big.ts; fbt FB-12 running src/big.ts; fbt FB-13 running src/big.ts
q set FB-11 session_id=live-1; q set FB-12 session_id=live-2; q set FB-13 session_id=live-3
fbt FB-14 triaged src/big.ts
fbt FB-15 "done" src/edge.ts; fbt FB-16 triaged src/edge.ts; q set FB-16 collides_with=FB-15
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC2 with three already running that name the file, a fourth does not start, and the report names them" \
  '! spawned FB-14 && echo "$out" | grep -qF "FB-14 (src/big.ts has 3 running of its 3: FB-11, FB-12, FB-13)"'
check "DS-755 AC3 AC7 once the first has stopped running, the other starts: a done ticket its collides_with names holds nothing" 'spawned FB-16'

# A test file takes no place, under a row of 1 too; a shared non-test file still holds.
fbq fbt '1'
fbt FB-61 triaged tests/test_prompts.py src/c.test.ts; fbt FB-62 triaged tests/test_prompts.py src/c.test.ts; fbt FB-63 triaged tests/test_prompts.py src/c.test.ts
fbt FB-64 triaged tests/test_prompts.py src/solo.ts; fbt FB-65 triaged tests/test_prompts.py src/solo.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1032 AC2 a test file takes no place: three ready tickets whose only shared files are test files all start" \
  'spawned FB-61 && spawned FB-62 && spawned FB-63 && ! echo "$out" | grep "^held back by a collision:" | grep -qE "FB-6[123] \("'
check "DS-1032 AC2 negative control: tickets also sharing a non-test file are held on that file alone" \
  'spawned FB-64 && ! spawned FB-65 && echo "$out" | grep "^held back by a collision:" | grep -qF "FB-65 (src/solo.ts has 1 running of its 1: FB-64)"'

fbq fbc '3 over 1000 lines, else 1; serial: src/hot.ts, docs/*.md'
fbt FB-21 triaged src/hot.ts; fbt FB-22 triaged src/hot.ts; fbt FB-23 triaged src/big.ts; fbt FB-24 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC4 of two ready tickets naming a file on the serial list, only one starts, whatever its length" \
  'spawned FB-21 && ! spawned FB-22 && spawned FB-23 && spawned FB-24'

fbq fbd '1'
fbt FB-31 triaged src/big.ts; fbt FB-32 triaged src/big.ts src/a.ts; fbt FB-33 triaged src/edge.ts; fbt FB-34 triaged src/edge.ts; fbt FB-35 triaged src/solo.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC6 a row of 1 starts and holds exactly the tickets one at a time does" \
  'spawned FB-31 && ! spawned FB-32 && spawned FB-33 && ! spawned FB-34 && spawned FB-35 && echo "$out" | grep -qF "held back by a collision: FB-32 (src/big.ts has 1 running of its 1: FB-31), FB-34 (src/edge.ts has 1 running of its 1: FB-33)"'

fbq fbe 'three, mostly'
fbt FB-41 triaged src/big.ts; fbt FB-42 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC10 a row the pass cannot read is 1 for every file, and the report says so" \
  'spawned FB-41 && ! spawned FB-42 && echo "$out" | grep -qF "collisions: config §3b \"Per-file collision budget\" reads \"three, mostly\"" && echo "$out" | grep -qF "read as 1 for every file"'
# A review try changes no file: running, it fills no place of a file; ready, it waits on none.
fbq fbf '1'
fbt FB-51 running src/big.ts; q set FB-51 session_id=live-51 'fix={"kind":"rereview","try":1,"of":2,"pr":51,"head":"aaa","what":"review its head","at":"T0","started":"T0"}'
fbt FB-52 triaged src/big.ts
fbt FB-53 running src/edge.ts; q set FB-53 session_id=live-53
fbt FB-54 triaged src/edge.ts; q set FB-54 'fix={"kind":"rereview","try":1,"of":2,"pr":54,"head":"bbb","what":"review its head","at":"T0"}' result.pr=54
out=$(node "$B/pass.mjs" 2>&1)
check "#1001 a running review try fills no place: a ticket naming the same file starts" 'spawned FB-52'
check "#1001 a ready review try is not held back behind a worker editing its files" '! echo "$out" | grep "^held back by a collision:" | grep -qF "FB-54"'
check "#1001 negative control: a ticket naming a file a running worker edits is still held" 'q set FB-52 state=triaged >/dev/null; fbt FB-55 triaged src/edge.ts; out=$(node "$B/pass.mjs" 2>&1); echo "$out" | grep "^held back by a collision:" | grep -qF "FB-55 (src/edge.ts has 1 running of its 1: FB-53)"'
# fbrow <row>: what desk-env reads the row as, "<big> <small> <serial globs joined by +> <bad>".
fbrow(){ node --input-type=module -e "import { fileBudget } from '$B/desk-env.mjs'; const b = fileBudget(process.argv[1]); console.log(b.big, b.small, b.serial.join('+'), b.bad != null)" "$1"; }
check "DS-755 AC10 a serial list with an empty or spaced entry does not read either, so it is 1 for every file" \
  '[ "$(fbrow "3 over 1000 lines, else 1; serial: ,")" = "1 1  true" ] && [ "$(fbrow "3 over 1000 lines, else 1; serial: a b")" = "1 1  true" ] && [ "$(fbrow "3 over 1000 lines, else 1; serial:")" = "1 1  true" ]'
check "DS-755 a serial list of globs and serial: none both read" \
  '[ "$(fbrow "3 over 1000 lines, else 1; serial: desk/bin/desk-env.mjs, docs/*.md")" = "3 1 desk/bin/desk-env.mjs+docs/*.md false" ] && [ "$(fbrow "3 over 1000 lines, else 1; serial: none")" = "3 1  false" ]'

# The budget in one span and the serial path in a second: read whole, it does not read, so the
# serial list is never dropped in silence.
fbq fbf '`3 over 1000 lines, else 1`; serial: `src/hot.ts`'
fbt FB-51 triaged src/big.ts; fbt FB-52 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-755 AC10 a row split over two code spans is 1 for every file, and the report says so" \
  'spawned FB-51 && ! spawned FB-52 && echo "$out" | grep -qF "collisions: config §3b \"Per-file collision budget\" holds more than one code span" && echo "$out" | grep -qF "read as 1 for every file"'

# ---- The tickets running in this repo's other batches fill places in the per-file budget too.
# Batch XB-1 of this repo (acme__widgets) and the standing batch of acme__third each run a ticket.
XBQ="$DESK_HOME/repos/acme__widgets/batches/XB-1"; XBS="$HOME/.desk-autopilot/acme__widgets/batches/XB-1"
X3Q="$DESK_HOME/repos/acme__third"; X3S="$HOME/.desk-autopilot/acme__third"
mkdir -p "$XBQ" "$XBS/triage" "$X3Q" "$X3S/triage"
# xb <state> [fix]: XB-1's queue, its one ticket XO-1 in that state (a review try with `fix`); XO-1's
# triage record names src/big.ts.
xb(){
  local fix=''
  if [ -n "${2:-}" ]; then fix=',"fix":{"kind":"rereview","try":1,"of":2,"pr":9,"head":"aaa","what":"review its head","at":"T0","started":"T0"}'; fi
  printf '{"tickets":{"XO-1":{"key":"XO-1","state":"%s"%s}}}\n' "$1" "$fix" > "$XBQ/queue.json"
}
printf '{"files_in_scope":["src/big.ts"]}\n' > "$XBS/triage/XO-1.json"
fbq xba '1'; xb running
fbt XA-1 triaged src/big.ts; fbt XA-2 triaged src/solo.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-664 AC1 a ticket naming a file at its budget once another batch's running ticket counts does not start, naming the batch, ticket and file" \
  '! spawned XA-1 && spawned XA-2 && [ "$(field XA-1 state)" = "\"triaged\"" ] && echo "$out" | grep "^held back by a collision:" | grep -qF "XA-1 (src/big.ts has 1 running of its 1: XO-1 in batch XB-1)"'
check "DS-664 the metrics line names the other batch's ticket among those filling the file" \
  'tail -n 1 "$T/state-xba/passes.jsonl" | jq -e "(.collisions | map(select(.key == \"XA-1\")) == [{\"key\":\"XA-1\",\"with\":[\"XO-1\"],\"files\":[\"src/big.ts\"],\"holds\":[{\"file\":\"src/big.ts\",\"k\":1,\"with\":[\"XO-1 in batch XB-1\"]}]}])" >/dev/null'
xb 'done'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-664 AC2 once the other batch's ticket stops running, the held ticket starts" 'spawned XA-1'
xb running fix; fbq xbr '1'; fbt XR-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "#1001 DS-664 a review try running in another batch fills no place either" 'spawned XR-1'
rm -f "$XBQ/queue.json"
printf '{"tickets":{"XT-1":{"key":"XT-1","state":"running"}}}\n' > "$X3Q/queue.json"
printf '{"files_in_scope":["src/big.ts"]}\n' > "$X3S/triage/XT-1.json"
# A decoy where this repo's standing batch keeps its records, so counting the other repo's ticket holds.
XWS="$HOME/.desk-autopilot/acme__widgets/triage"; mkdir -p "$XWS"
printf '{"files_in_scope":["src/big.ts"]}\n' > "$XWS/XT-1.json"
fbq xbc '1'; fbt XC-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-664 AC3 a file shared only with a ticket running in another repo's batch holds nothing" 'spawned XC-1 && ! echo "$out" | grep "^held back by a collision:" | grep -qF "XT-1"'
rm -f "$XWS/XT-1.json"
printf '{"tickets": not json\n' > "$XBQ/queue.json"
fbq xbd '1'; fbt XD-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
# AC4 as the person reworded it on PR #725: "Given another batch's queue that cannot be read, when
# the pass runs, then the per-file budget does not hold the ticket, and the report says that batch
# was not checked." DS-308's repo worker cap still counts an unreadable queue at the cap (borrow.mjs,
# unchanged), so nothing starts this pass on that account.
check "DS-664 AC4 another batch's queue that does not read holds no ticket on the per-file budget, and the report says that batch was not checked" \
  '! echo "$out" | grep "^held back by a collision:" | grep -qF "XD-1" && echo "$out" | grep -qF "collisions: $XBQ/queue.json is not valid JSON (" && echo "$out" | grep -qF "that batch'"'"'s running tickets were not counted toward the per-file budget" && echo "$out" | grep -qF "batch XB-1 unreadable ("'
xb running
fbq xbe ''; fbt XE-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-664 AC5 a file shared with another batch's running ticket, with room counting both batches, starts" 'spawned XE-1'
# XO-1 starts running in XB-1 while this pass waits for the borrow lock, which a live process holds:
# the pass counts it from the queues read under the lock, so XF-1 does not start beside it.
xb triaged; fbq xbf '1'; fbt XF-1 triaged src/big.ts
mkdir -p "$T/xlocks/desk-borrow.lock.d"; sleep 30 & holder=$!
echo "$holder" > "$T/xlocks/desk-borrow.lock.d/pid"
DESK_LOCK_DIR="$T/xlocks" node "$B/pass.mjs" > "$T/xbf.out" 2>&1 & passpid=$!
sleep 3; xb running; kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null; wait "$passpid"
out=$(cat "$T/xbf.out")
check "DS-664 a ticket another batch starts while the pass waits for the borrow lock holds the file" \
  '! spawned XF-1 && echo "$out" | grep "^held back by a collision:" | grep -qF "XF-1 (src/big.ts has 1 running of its 1: XO-1 in batch XB-1)"'
# DS-1771 AC2: a pass that cannot take the borrow lock says why on its passes.jsonl line, not only in why idle.
xb triaged; fbq xbk '1'; fbt XK-1 triaged src/big.ts
: > "$T/xlockfile"
out=$(DESK_LOCK_DIR="$T/xlockfile" node "$B/pass.mjs" 2>&1)
check "DS-1771 AC2 a pass that cannot take the borrow lock records why on its passes.jsonl line" \
  '! spawned XK-1 && tail -n 1 "$T/state-xbk/passes.jsonl" | jq -e ".borrow_lock | startswith(\"the borrow lock $T/xlockfile/desk-borrow-\")" >/dev/null'
# DS-1411 AC5: XO-1 handed off in XB-1 fills its place only while it could start there.
xh(){ printf '{%s"tickets":{"XO-1":{"key":"XO-1","state":"triaged","handoff":"pending"%s}}}\n' "${1:-}" "${2:-}" > "$XBQ/queue.json"; }
xh "\"usage_hold\":{\"type\":\"seven_day\",\"resets_at\":$(( $(date +%s) + 86400 ))},"; fbq xbg '1'; fbt XG-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC5 another batch's handoff held there by a usage limit fills no place: the ticket on its file starts" \
  'spawned XG-1 && ! echo "$out" | grep -qF "XO-1 in batch XB-1"'
xh "\"usage_hold\":{\"type\":\"seven_day\",\"login_dir\":\"$T/other-login\",\"resets_at\":$(( $(date +%s) + 86400 ))},"; fbq xbj '1'; fbt XJ-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC5 a usage hold left there on another login holds nothing: the handoff still fills its place" \
  '! spawned XJ-1 && echo "$out" | grep "^held back by a collision:" | grep -qF "XO-1 in batch XB-1"'
# A repo that codes on Go has no Claude login for new work: a usage hold there holds nothing, and the pass runs.
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `opencode-go` | `plus` | `%s` | `default` |\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| `plus` | `-` | `Go Plus` | `opencode-go/kimi-k3.1-pro` |\n' "$T/go-plus.key" > "$T/subs-xgo.md"
xh "\"usage_hold\":{\"type\":\"seven_day\",\"resets_at\":$(( $(date +%s) + 86400 ))},"; fbq xbk '1'; fbt XK-1 triaged src/big.ts
out=$(DESK_SUBSCRIPTIONS="$T/subs-xgo.md" DESK_OPENCODE_USAGE_URL=http://127.0.0.1:9/v1/usage node "$B/pass.mjs" 2>&1)
check "DS-1411 AC5 a Go repo with no Claude login reads another batch's usage hold without crashing: the handoff fills its place" \
  '! echo "$out" | grep -q TypeError && echo "$out" | grep "^held back by a collision:" | grep -qF "XO-1 in batch XB-1"'
xh '' ',"held_by":"XO-9"'; fbq xbh '1'; fbt XH-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC5 another batch's handoff behind an unmerged blocker fills no place either" 'spawned XH-1'
xh; fbq xbi '1'; fbt XI-1 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC5 AC6 another batch's handoff that could start fills its place, as before" \
  '! spawned XI-1 && echo "$out" | grep "^held back by a collision:" | grep -qF "XI-1 (src/big.ts has 1 running or handed off of its 1: XO-1 in batch XB-1"'
rm -rf "${XBQ:?}" "${XBS:?}" "${X3Q:?}" "${X3S:?}"

# ---- DS-575: admitted tickets naming one file start in queue order within its budget, and none is asked
# about. RK-182, RK-147 and RK-181 all name desk/bin/desk-q.mjs (budget 1), queued in that order, not
# key order; collides_with is each one's two others, both ways as admission records it. RK-90 and RK-91
# share no file with anything.
fbq rk '1'
fbt RK-182 triaged desk/bin/desk-q.mjs; fbt RK-147 triaged desk/bin/desk-q.mjs; fbt RK-181 triaged desk/bin/desk-q.mjs src/a.ts
q set RK-182 'collides_with=RK-147|RK-181'; q set RK-147 'collides_with=RK-182|RK-181'; q set RK-181 'collides_with=RK-182|RK-147'
fbt RK-90 triaged src/solo.ts; fbt RK-91 triaged src/other.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-575 AC1 of three naming one file with a budget of 1, only the first in queue order starts and the others wait, held by it" \
  'spawned RK-182 && ! spawned RK-147 && ! spawned RK-181 && [ "$(field RK-147 state)" = "\"triaged\"" ] && [ "$(field RK-181 state)" = "\"triaged\"" ] && echo "$out" | grep "^held back by a collision:" | grep -qF "RK-147 (desk/bin/desk-q.mjs has 1 running of its 1: RK-182), RK-181 (desk/bin/desk-q.mjs has 1 running of its 1: RK-182)"'
check "DS-575 AC2 two tickets with no file in common both start in the same pass" 'spawned RK-90 && spawned RK-91'
check "DS-575 AC3 overlapping tickets wait with no question: none parked, none with an open question, no order asked" \
  '[ "$(jq -c "[.tickets | to_entries[] | select(.key | startswith(\"RK-\")) | .value | select(.state == \"parked\" or (.open_questions // 0) > 0 or .held_by != null)] | length" "$DESK_QUEUE")" = 0 ] && ! echo "$out" | grep -qF "which comes first" && [ -z "$(ls "$DESK_AUTOPILOT_STATE/parks" 2>/dev/null)" ]'
q set RK-182 state=done; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-575 AC1 AC3 once the running one stops, the next in queue order starts and the last still waits" \
  'spawned RK-147 && ! spawned RK-181 && echo "$out" | grep "^held back by a collision:" | grep -qF "RK-181 (desk/bin/desk-q.mjs has 1 running of its 1: RK-147)"'
q set RK-147 state=done; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-575 AC1 the last starts once the second stops" 'spawned RK-181'

# ---- #1515: a ticket handed off between sessions keeps its files' places against new tickets, and
# a handoff a running ticket's files hold back is said as that collision, not a deadline stall.
# hot <KEY> <files...>: a ticket handed off to Stage 4b, with its worktree, branch and briefing.
hot(){ k=$1; shift; fbt "$k" triaged "$@"; git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"; q set "$k" lane=A "worktree=$T/wt/$k" handoff=pending handoff_stage=4b; hfile "$k" 4b "typecheck: pass"; }
fbq hoa '1'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"; q set-batch concurrency=1
fbt HO-0 running src/solo.ts; q set HO-0 session_id=live-1
hot HO-1 src/big.ts; fbt HO-2 triaged src/big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "#1515 AC1 AC2 a new ticket naming a file a handed-off ticket names does not start, and the report names the handoff holding it" \
  '! spawned HO-2 && [ "$(field HO-2 state)" = "\"triaged\"" ] && echo "$out" | grep "^held back by a collision:" | grep -qF "HO-2 (src/big.ts has 1 running or handed off of its 1: HO-1 (handed off))"'
check "#1515 the metrics line names the handoff among those filling the file" \
  'tail -n 1 "$T/state-hoa/passes.jsonl" | jq -e "(.collisions | map(select(.key == \"HO-2\")) == [{\"key\":\"HO-2\",\"with\":[\"HO-1\"],\"files\":[\"src/big.ts\"],\"holds\":[{\"file\":\"src/big.ts\",\"k\":1,\"with\":[\"HO-1\"]}]}])" >/dev/null'
q set HO-0 state=done; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "#1515 AC3 when the slot frees, the handed-off ticket takes it and the new ticket naming its file still waits" \
  'spawned HO-1 && ! spawned HO-2 && [ "$(field HO-1 state)" = "\"running\"" ] && echo "$out" | grep "^held back by a collision:" | grep -qF "HO-2 (src/big.ts has 1 running of its 1: HO-1)"'

fbq hob '1'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
fbt HO-5 running src/edge.ts; q set HO-5 session_id=live-2
hot HO-6 src/edge.ts
q set HO-6 'waits={"handoff":{"since":"2026-01-01T00:00:00.000Z","deadline":"2026-01-01T00:15:00.000Z","escalate_to":"requeue","stage":"4b"}}'
hot HO-7 src/hot.ts; hot HO-8 src/hot.ts
out=$(node "$B/pass.mjs" 2>&1)
check "#1515 AC4 a handoff a running ticket's files hold back past its deadline is said as held by that collision, not as a deadline stall" \
  '! spawned HO-6 && echo "$out" | grep -qF "HO-6: held by collision on src/edge.ts with HO-5 — its Stage 4b session starts once that ticket stops running" && ! echo "$out" | grep -qF "HO-6: HANDOFF NOT STARTED"'
check "#1515 AC4 its handoff wait records the collision and no deadline, for desk-q to read" \
  '[ "$(field HO-6 waits.handoff | jq -c "[.collision, .deadline, .escalated]")" = "[[{\"file\":\"src/edge.ts\",\"with\":[\"HO-5\"]}],null,null]" ]'
check "#1515 two handoffs naming one file do not hold each other: the first in queue order starts and the other waits behind it" \
  'spawned HO-7 && ! spawned HO-8 && echo "$out" | grep -qF "HO-8: held by collision on src/hot.ts with HO-7"'

# ---- DS-1411: a handoff that cannot start this pass fills no place for its files, here or in another
# batch: not with the batch held on a usage limit, a blocker unmerged or a question open. Once it can
# start it fills its place again, and a running worker fills its own whatever holds the batch.
# src/big.ts has 2 places: HO-21 runs on it, HO-22 is handed off on it, and HO-23 is new on it.
fbq hoc '2'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
fbt HO-21 running src/big.ts; q set HO-21 session_id=live-21
hot HO-22 src/big.ts; fbt HO-23 triaged src/big.ts
usage_hold(){ q set-batch "usage_hold={\"since\":\"2026-12-07T00:00:00Z\",\"type\":\"seven_day\",\"resets_at\":$(( $(date +%s) + 86400 )),\"preflight\":\"$1\",\"paused\":[]}"; }
usage_hold HO-22
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC1 a handoff held by a usage limit fills no place: the new ticket on its file is not held as a collision, and the handoff is named among no holders" \
  '! spawned HO-23 && ! echo "$out" | grep "^held back by a collision:" | grep -qF "HO-23" && ! echo "$out" | grep -qF "HO-22 (handed off)"'
check "DS-1411 AC8 the metrics line records no collision hold for the new ticket" \
  'tail -n 1 "$T/state-hoc/passes.jsonl" | jq -e "([(.collisions // [])[] | select(.key == \"HO-23\")] == []) and ((.held_by // {}) | to_entries | map(select(.key == \"HO-23\" and .value == \"collision\")) == [])" >/dev/null'
# Blocked as the pass leaves a ticket whose blockers are not merged: parked, kind hold, held_by set.
q set-batch usage_hold=null; q set HO-22 state=parked held_by=HO-21 'park={"question":"HELD: blocked by HO-21 — starts once their PRs merge","kind":"hold"}'; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC3 a handoff whose blocker has not merged fills no place: the new ticket on its file starts" \
  'spawned HO-23 && ! spawned HO-22 && ! echo "$out" | grep "^held back by a collision:" | grep -qF "HO-22 (handed off)"'
q set HO-23 state=triaged; q set HO-22 state=triaged park=null held_by=null open_questions=1; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC4 a handoff with a question open for the person fills no place: the new ticket on its file starts" \
  'spawned HO-23 && ! spawned HO-22'
q set HO-23 state=triaged; q set HO-22 open_questions=0; q set-batch concurrency=1; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC6 AC7 once its hold lifts the handoff fills its place again, beside the running worker: the new ticket is held by both" \
  '! spawned HO-23 && echo "$out" | grep "^held back by a collision:" | grep -qF "HO-23 (src/big.ts has 2 running or handed off of its 2: HO-21, HO-22 (handed off))"'
fbq hod '1'; fbt HO-25 running src/big.ts; q set HO-25 session_id=live-25 "running_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"; fbt HO-26 triaged src/big.ts; usage_hold HO-26
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1411 AC7 a running worker still fills its place with the batch held on a usage limit" \
  'echo "$out" | grep "^held back by a collision:" | grep -qF "HO-26 (src/big.ts has 1 running of its 1: HO-25)"'

# ---- DS-1533: a fix try on a cloud PR that waits for the person to archive its session, on a full file
# too, is recorded held on the collision, as any other ticket on that file is: another batch's pass keeps
# no worker slot for a ticket recorded so (borrow.mjs isReady), and desk-q names the file first.
fbq hoe '1'; fbt HO-27 running src/big.ts; q set HO-27 session_id=live-1
fbt HO-28 triaged src/big.ts; fbt HO-29 triaged src/big.ts
q set HO-28 location=cloud result.pr=40 'fix={"try":1,"of":2,"pr":40,"kind":"checks","what":"red: Lint","head":"x","checks":[{"name":"Lint","runId":"7"}]}' \
  "cloud={\"session\":\"session_ho28\",\"pr_at\":\"2026-11-20T10:00:00Z\",\"abandoned_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1533 AC1 AC3 a fix try waiting on its session's archive and on a full file is recorded held on the collision, as a ticket only on the file is" \
  'echo "$out" | grep "^held back by a collision:" | grep -qF "HO-28 (src/big.ts" && tail -n 1 "$T/state-hoe/passes.jsonl" | jq -e ".held_by | .[\"HO-28\"] == \"collision\" and .[\"HO-29\"] == \"collision\"" >/dev/null'

# ---- #1667: a ticket a person placed at the front (--front, or a move) above a pending handoff takes a
# serial file they both need ahead of it; the handoff waits with its briefing kept. Unplaced, a ticket
# moved to the front by the pass (a released chain head) does not beat the handoff.
fbq hof '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
hot HO-11 src/hot.ts; fbt HO-12 triaged src/hot.ts; q front HO-12 --placed >/dev/null
out=$(node "$B/pass.mjs" 2>&1)
check "#1667 AC1 a front ticket above a handoff resume takes the serial file: it starts and the handoff waits, still pending" \
  'spawned HO-12 && ! spawned HO-11 && [ "$(field HO-11 state)" = "\"triaged\"" ] && [ "$(field HO-11 handoff)" = "\"pending\"" ] && [ "$(field HO-11 handoff_stage)" = "\"4b\"" ]'
check "#1667 AC1 the handed-off ticket keeps its briefing" '[ -s "$DESK_AUTOPILOT_STATE/handoffs/HO-11.json" ]'
check "#1667 AC3 the pass says which ticket won the file and why" \
  'echo "$out" | grep -qF "src/hot.ts: HO-12 goes first for it, ahead of HO-11'"'"'s handoff to Stage 4b: placed at the front of the spawn order (--front, or a person'"'"'s move) above it, so HO-11 waits for the file with its handoff briefing kept, and its handoff deadline keeps running until that ticket starts"'
q set HO-12 state=done; : > "$T/fb-spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "#1667 AC1 once the front ticket stops running, the handoff starts from its briefing" 'spawned HO-11'

fbq hog '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
hot HO-13 src/hot.ts; fbt HO-14 triaged src/hot.ts; q front HO-14 >/dev/null
out=$(node "$B/pass.mjs" 2>&1)
check "#1667 AC2 AC4 an unplaced ticket ahead of a handoff resume does not beat it: the handoff takes the serial file" \
  'spawned HO-13 && ! spawned HO-14 && ! echo "$out" | grep -qF "takes it ahead of" && echo "$out" | grep "^held back by a collision:" | grep -qF "HO-14 (src/hot.ts has 1 running of its 1: HO-13)"'

fbq hoh '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
hot HO-16 src/hot.ts; fbt HO-15 triaged src/hot.ts; q move HO-15 last >/dev/null
out=$(node "$B/pass.mjs" 2>&1)
check "#1667 AC1 a placed ticket below the handoff does not beat it" 'spawned HO-16 && ! spawned HO-15'

# A placed ticket above the handoff that cannot start (its worker already printed AUTOPILOT_DONE, so
# eligibility drops it) holds nothing: the handoff starts.
fbq hoi '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
hot HO-17 src/hot.ts; fbt HO-18 triaged src/hot.ts; q front HO-18 --placed >/dev/null
say "AUTOPILOT_DONE: pr=18 jira=none" > "$DESK_AUTOPILOT_STATE/logs/HO-18.log"
out=$(node "$B/pass.mjs" 2>&1)
check "#1667 a front ticket that has already finished does not hold the handoff: it starts, and no line says the finished one goes first" \
  'spawned HO-17 && ! spawned HO-18 && ! echo "$out" | grep -qF "HO-18 goes first"'

# A front ticket the spawn loop skips (its worktree is another process's working directory) fills no
# place: the handoff waits behind it, but as no collision hold, so its deadline keeps running.
fbq hoj '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
hot HO-19 src/hot.ts; fbt HO-20 triaged src/hot.ts; q front HO-20 --placed >/dev/null
mkdir -p "$T/wt/HO-20"; printf 'p4243\ncclaude\nfcwd\nn%s/wt/HO-20\n' "$T" > "$T/lsof.out"
out=$(node "$B/pass.mjs" 2>&1)
: > "$T/lsof.out"
check "#1667 a front ticket that does not start holds the handoff with no collision hold: its handoff wait keeps a deadline" \
  '! spawned HO-20 && ! spawned HO-19 && echo "$out" | grep -qF "HO-20: WORKTREE IN USE" && [ "$(field HO-19 waits.handoff | jq -c "[.collision, (.deadline != null)]")" = "[null,true]" ] && ! echo "$out" | grep -qF "HO-19: held by collision"'

# #1624 with #1667: a front ticket goes first for a serial file ahead of a handoff, and a higher-priority
# ticket on that file waits behind the handoff. The higher one does not hold the front ticket by
# priority, or the three hold each other for good: the front ticket starts.
fbq hok '3 over 1000 lines, else 1; serial: src/hot.ts'; mkdir -p "$DESK_AUTOPILOT_STATE/handoffs"
printf '\n## 4. Ranking\n| Field | Value |\n|---|---|\n| Priority | `P1` `P2` |\n' >> "$T/config-fb.md"
hot HO-21 src/hot.ts; fbt HO-22 triaged src/hot.ts; fbt HO-23 triaged src/hot.ts; q front HO-22 --placed >/dev/null
for p in HO-22:P2 HO-23:P1; do f="$DESK_AUTOPILOT_STATE/triage/${p%%:*}.json"; jq -c --arg v "${p#*:}" '.priority = $v' "$f" > "$f.new" && mv "$f.new" "$f"; done
out=$(node "$B/pass.mjs" 2>&1)
check "#1624 a lower-priority front ticket ahead of a handoff starts, though a higher one waits behind that handoff on its file" \
  'spawned HO-22 && ! spawned HO-21 && ! spawned HO-23 && ! echo "$out" | grep -qF "HO-22: waits for HO-23"'

# ---- DS-756: each merge-time conflict is recorded per file in the repo's conflicts.jsonl, and a file
# with 3 in 7 days runs one place fewer. $T/cf is a real clone: fix/CF-1 and main both change b.txt and
# the first line of big.ts (1,200 lines, so 3 places unlowered). The fake gh answers PRs from $T/fx.
git init -q --bare -b main "$T/cf-origin.git"
git init -q -b main "$T/cf"; git -C "$T/cf" remote add origin "$T/cf-origin.git"
seq 1 1200 > "$T/cf/big.ts"; echo base > "$T/cf/b.txt"; echo base > "$T/cf/c.txt"
git -C "$T/cf" add -A; git -C "$T/cf" commit -q -m init
git -C "$T/cf" checkout -q -b fix/CF-1; { echo pr; seq 2 1200; } > "$T/cf/big.ts"; echo pr > "$T/cf/b.txt"; echo pr > "$T/cf/c.txt"
git -C "$T/cf" commit -q -am pr; CFH=$(git -C "$T/cf" rev-parse HEAD)
git -C "$T/cf" checkout -q main; { echo main; seq 2 1200; } > "$T/cf/big.ts"; echo main > "$T/cf/b.txt"
git -C "$T/cf" commit -q -am main; git -C "$T/cf" push -q origin main fix/CF-1
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/' + a[2] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else process.exit(1);
EOF
chmod +x "$T/stub/gh"
config_f
{ sed "s#$T/repo#$T/cf#" "$T/config-f.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `8 / 8` |\n'; } > "$T/config-cf.md"
# cfq <name>: a fresh queue and state on the clone. iso <days ago>: that time. cfrec <days ago> <head>: a recorded conflict on big.ts.
cfq(){ export DESK_CONFIG="$T/config-cf.md" DESK_QUEUE="$T/queue-$1.json" DESK_AUTOPILOT_STATE="$T/state-$1"; mkdir -p "$T/state-$1/logs" "$T/state-$1/triage"; : > "$T/fb-spawns"; q init "$1"; q set-batch concurrency=8 concurrency_by=user; }
iso(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 864e5).toISOString())' "$1"; }
cfrec(){ printf '{"file":"big.ts","ticket":"CF-9","pr":909,"head":"%s","at":"%s"}\n' "$2" "$(iso "$1")" >> "$DESK_AUTOPILOT_STATE/conflicts.jsonl"; }
cfn(){ jq -c "$1" "$T/state-cfa/conflicts.jsonl" 2>/dev/null; }

cfq cfa
q add CF-1; q set CF-1 state=done lane=A branch=fix/CF-1 result.pr=901; fx 901 "$CFH" CONFLICTING tests:SUCCESS
out=$(node "$B/pass.mjs" 2>&1)
check "DS-756 AC1 a ready PR in conflict with its base records one entry per conflicting file, naming the file, ticket, PR and time" \
  '[ "$(jq -sc "map(.file) | sort" "$T/state-cfa/conflicts.jsonl")" = "[\"b.txt\",\"big.ts\"]" ] && [ "$(jq -sc "map([.ticket, .pr, .head]) | unique" "$T/state-cfa/conflicts.jsonl")" = "[[\"CF-1\",901,\"$CFH\"]]" ] && [ "$(cfn ".at" | grep -cE "^\"20[0-9]{2}-[0-9]{2}-[0-9]{2}T")" = 2 ]'
check "DS-756 AC1 the conflict still goes to its fix try with the same files" \
  '[ "$(field CF-1 fix.kind)" = "\"conflict\"" ] && [ "$(field CF-1 fix.files | jq -c "sort")" = "[\"b.txt\",\"big.ts\"]" ]'
# The later pass below meets that conflict on a cloud PR whose session is recorded abandoned. Its
# try is queued after the pass chose what to start, and waits on the session's archive.
q set CF-1 state=done fix=null fix_tries=null location=cloud "cloud={\"session\":\"session_cf1\",\"pr_at\":\"2026-11-20T10:00:00Z\",\"abandoned_at\":\"$(iso 0)\"}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1578 a try queued late in the pass that waits on its session's archive is recorded held on it" \
  '[ "$(field CF-1 fix.kind)" = "\"conflict\"" ] && [ "$(field CF-1 state)" = "\"triaged\"" ] && tail -n 1 "$T/state-cfa/passes.jsonl" | jq -e ".held_by[\"CF-1\"] == \"archive\"" >/dev/null'
check "DS-756 AC1 the same conflict at the same head, met on a later pass, is not recorded again" '[ "$(grep -c . "$T/state-cfa/conflicts.jsonl")" = 2 ]'
echo '{"blockers":[{"key":"CF-2"}]}' > "$DESK_AUTOPILOT_STATE/triage/CF-1.json"
q add CF-2; q set CF-2 state=parked held_by=CF-1 park.kind=hold "park.question=Held by orchestrator: blocked by CF-1"
q set CF-1 cycle_link=CF-2
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1578 one in a blocker cycle, which starts nothing, is recorded held on that archive too" \
  '[ "$(field CF-1 cycle_link)" = "\"CF-2\"" ] && [ "$(field CF-1 state)" = "\"triaged\"" ] && tail -n 1 "$T/state-cfa/passes.jsonl" | jq -e ".held_by[\"CF-1\"] == \"archive\"" >/dev/null'

cfq cfb
cfrec 3 h1; cfrec 2 h2; cfrec 1 h3
fbt CF-11 triaged big.ts; fbt CF-12 triaged big.ts; fbt CF-13 triaged big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-756 AC2 a file with 3 conflicts in the last 7 days runs one place fewer than configured" \
  'spawned CF-11 && spawned CF-12 && ! spawned CF-13 && echo "$out" | grep -qF "CF-13 (big.ts has 2 running of its 2: CF-11, CF-12)"'
check "DS-756 AC2 the report names the file and its conflict count" \
  'echo "$out" | grep -qF "collisions: big.ts runs 2 of its configured 3, after 3 merge-time conflict(s) in the last 7 days"'

cfq cfc
cfrec 10 h1; cfrec 9 h2; cfrec 8 h3
fbt CF-21 triaged big.ts; fbt CF-22 triaged big.ts; fbt CF-23 triaged big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-756 AC3 lowered, then 7 days with no conflict: back up by one to its configured k" \
  'spawned CF-21 && spawned CF-22 && spawned CF-23 && ! echo "$out" | grep -qF "collisions: big.ts runs"'

cfq cfd
cfrec 3 h1; cfrec 2 h2; cfrec 1 h3; echo 'not json' >> "$DESK_AUTOPILOT_STATE/conflicts.jsonl"
fbt CF-31 triaged big.ts; fbt CF-32 triaged big.ts; fbt CF-33 triaged big.ts
out=$(node "$B/pass.mjs" 2>&1)
check "DS-756 AC5 a record the pass cannot read leaves every file at its configured k, and the report says so" \
  'spawned CF-31 && spawned CF-32 && spawned CF-33 && echo "$out" | grep -qF "collisions: the conflict record was not read ($T/state-cfd/conflicts.jsonl line 4 is not a conflict entry), so every file runs at its configured budget"'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
