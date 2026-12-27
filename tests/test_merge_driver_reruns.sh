#!/usr/bin/env bash
# suite: merge driver: red checks, reruns and waivers (offline, fake gh)
# layer: L3
# budget: 450 DS-1857 (22 of 85 loop launch sites times the unsplit 559 CPU s CI p90, plus 20% and fixture allowance)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: §4 Known
# flaky checks waived, a signed-out gh, why a red PR is not merged, §4 State checks never rerun, and
# an approval check rerun once for an approval its run never saw. Preview leases and BEHIND updates are in
# test_merge_driver_updates.sh.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- DS-141: the written waiver for §4 Known flaky checks -----------------------------------------
q init merge-flaky
write_flaky_config config-flaky.md "$FLAKY"; write_flaky_config config-bad.md '`e2e: e2e/**` `lint`'
cat > "$T/stub/desk-jira" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$T/jira.log"; cp "\$4" "$T/jira-body.md"; echo "created DS-999  https://example.atlassian.net/browse/DS-999"
EOF
chmod +x "$T/stub/desk-jira"
SHA11=a111111111111111111111111111111111111111; SHA12=a222222222222222222222222222222222222222
SHA13=a333333333333333333333333333333333333333; SHA14=a444444444444444444444444444444444444444
SHA15=a555555555555555555555555555555555555555; SHA16=a666666666666666666666666666666666666666
SHA17=a777777777777777777777777777777777777777
cat > "$T/prs.json" <<EOF
{
  "111": { "head": "fix/T-11", "base": "main", "sha": "$SHA11", "state": "open", "draft": false, "files": ["src/x.ts"],
           "checks": [["test", "SUCCESS", 9001], ["e2e", "FAILURE", 9111]] },
  "112": { "head": "fix/T-12", "base": "main", "sha": "$SHA12", "state": "open", "draft": false, "files": ["src/y.ts", "e2e/login.spec.ts"],
           "checks": [["test", "SUCCESS", 9002], ["e2e", "FAILURE", 9112]] },
  "113": { "head": "fix/T-13", "base": "main", "sha": "$SHA13", "state": "open", "draft": false, "files": ["docs/readme.md"],
           "checks": [["test", "FAILURE", 9113], ["e2e", "SUCCESS", 9003]] },
  "114": { "head": "fix/T-14", "base": "main", "sha": "$SHA14", "state": "open", "draft": false, "files": ["src/z.ts"],
           "checks": [["test", "SUCCESS", 9004], ["lint", "FAILURE", 9114]] },
  "115": { "head": "fix/T-15", "base": "main", "sha": "$SHA15", "state": "open", "draft": false, "files": ["src/w.ts"],
           "checks": [["test", "SUCCESS", 9005], ["e2e", "FAILURE", 9115]] },
  "116": { "head": "fix/T-16", "base": "main", "sha": "$SHA16", "state": "open", "draft": false, "files": ["src/v.ts"],
           "checks": [["test", "SUCCESS", 9006], ["e2e", "FAILURE", 9116]] },
  "117": { "head": "fix/T-17", "base": "main", "sha": "$SHA17", "state": "open", "draft": false, "files": ["src/u.ts"],
           "checks": [["test", "SUCCESS", 9007], ["smoke", "FAILURE", 9117], ["e2e", "FAILURE", 9116]] }
}
EOF
for k in T-11 T-12 T-13 T-14 T-15 T-16 T-17; do q add "$k" Task A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
mkdir -p "$SD"
# The driver's two reruns already spent and accepted at these heads (12 minutes apart for real).
for f in reruns reruns-ok; do
  printf 'e2e\ne2e\n' > "$SD/$f-111-$SHA11"; printf 'e2e\ne2e\n' > "$SD/$f-112-$SHA12"
  printf 'test\ntest\n' > "$SD/$f-113-$SHA13"; printf 'lint\nlint\n' > "$SD/$f-114-$SHA14"
  printf 'e2e\n' > "$SD/$f-115-$SHA15"
done
printf 'e2e\n' > "$SD/reruns-116-$SHA16"   # one rerun tried and refused: none accepted
: > "$T/merges.log"
DESK_CONFIG="$T/config-flaky.md" loop
check "AC4: the driver starts with the flaky row read"                 '[ $rc -eq 0 ] && echo "$out" | grep -q "flaky=\[e2e,test,smoke\]"'
check "AC4: a waivable head is held a loop like a green one, not merged yet" '[ -z "$(merged)" ] && echo "$out" | grep -q "#111 green but for WAIVED \"e2e\" at a11111111 — confirming on the next loop"'
check "AC6: a diff touching the check'\''s paths is not waived, and says so" 'echo "$out" | grep -q "#112 the waiver for \"e2e\" does not apply: the diff touches e2e/login.spec.ts (e2e/\*\*, for \"e2e\")"'
check "AC7: a required check is never waived, and the PR is reported"   'echo "$out" | grep -q "#113 \"test\" is in §4 Known flaky checks but is a §4 Required check" && [ "$(qf T-13 .merge_blocked)" != null ]'
check "a red required check's note reads as failing checks" 'note_is checks T-13'
check "AC8: an unlisted red check waives nothing and reads red as today" 'echo "$out" | grep -q "#114 red at a44444444: \"lint\" failure" && ! echo "$out" | grep -q "#114.*waive"'
check "AC4: one rerun is not enough to waive"                          'echo "$out" | grep -q "#115 \"e2e\" is a known flaky check: waived only once still red after 2 accepted reruns at a55555555 (1 so far)"'
check "AC4: a refused rerun counts toward the cap but never toward the waiver" 'echo "$out" | grep -q "#116 \"e2e\" is a known flaky check: waived only once still red after 2 accepted reruns at a66666666 (0 so far)" && echo "$out" | grep -q "#116 rerun of 9116 refused" && [ "$(wc -l < "$SD/reruns-116-$SHA16" | tr -d " ")" = 2 ] && [ ! -e "$SD/reruns-ok-116-$SHA16" ]'
check "AC4: an accepted rerun counts toward the waiver"                '[ "$(wc -l < "$SD/reruns-ok-115-$SHA15" | tr -d " ")" = 2 ]'
check "AC4: an accepted run credits only its own checks, not one whose run was refused" '[ "$(cat "$SD/reruns-ok-117-$SHA17")" = smoke ] && [ "$(wc -l < "$SD/reruns-117-$SHA17" | tr -d " ")" = 2 ]'
DESK_CONFIG="$T/config-flaky.md" loop
check "AC4: the waived PR merges pinned to its head and logs WAIVED"   '[ "$(merged)" = 111 ] && grep -qx "111 main $SHA11" "$T/merges.log" && echo "$out" | grep -q "#111 WAIVED \"e2e\" at a11111111"'
check "AC5: a ticket is filed naming the check, PR, head SHA and failing run" 'grep -q "^create Bug Flaky check \"e2e\" waived to merge PR #111 " "$T/jira.log" && grep -q "\`e2e\`" "$T/jira-body.md" && grep -q "https://github.com/acme/widgets/pull/111" "$T/jira-body.md" && grep -q "$SHA11" "$T/jira-body.md" && grep -q "https://github.com/acme/widgets/actions/runs/9111" "$T/jira-body.md" && echo "$out" | grep -q "#111 WAIVED: filed DS-999"'
# A third loop reaches every other PR with #111 gone: none of them may merge.
DESK_CONFIG="$T/config-flaky.md" loop
check "AC4: two accepted reruns still wait out the last one's cooldown" 'echo "$out" | grep -q "#115 \"e2e\" is a known flaky check: waiting out the last rerun'\''s cooldown"'
check "AC6-8: nothing else merged once the others were all tried"      '[ "$(merged)" = 111 ] && echo "$out" | grep -q "#116 "'
# The same PR and head merging again (reopened) files no second ticket.
jq '."111".state = "open"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
DESK_CONFIG="$T/config-flaky.md" loop; DESK_CONFIG="$T/config-flaky.md" loop
check "AC5: the ticket is filed once per PR and head"                  '[ "$(merged)" = "111 111" ] && [ "$(wc -l < "$T/jira.log" | tr -d " ")" = 1 ]'

# DS-1807: a red required check's note, and one that the PR is behind, end with what they say.
t13(){ jq "$1" "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; out=$(DESK_CONFIG="$T/config-flaky.md" MERGE_DRIVER_ONE_LOOP=1 bash "$B/merge-driver.sh" --tickets "T-13" 2>&1); }
check "DS-1807: a required check still red keeps its note over later loops" 'qf T-13 .merge_blocked | grep -q "^red on required check \"test\", listed as flaky: "'
t13 '."113".checks[0][1] = "QUEUED"'
check "DS-1807: once that check runs again, the driver clears its note" '[ "$(qf T-13 .merge_blocked)" = null ]'
t13 '."113".mergeState = "BEHIND"'
check "DS-1807: a PR behind a base only a person updates it from is noted" 'qf T-13 .merge_blocked | grep -q "^behind main; "'
check "a behind note reads as a branch to update" 'note_is update T-13'
t13 '."113".mergeState = "UNKNOWN"'
check "DS-1807: no answer from GitHub leaves that note" 'qf T-13 .merge_blocked | grep -q "^behind main; "'
t13 '."113".mergeState = "BLOCKED"'
check "DS-1807: once it is no longer behind, the driver clears it" '[ "$(qf T-13 .merge_blocked)" = null ]'

out=$(DESK_CONFIG="$T/config-bad.md" MERGE_DRIVER_ONE_LOOP=1 bash "$B/merge-driver.sh" --tickets "T-11" 2>&1); rc=$?
check "AC9: a row that does not parse stops the driver, naming the row" '[ $rc -eq 1 ] && echo "$out" | grep -q "FAIL: config §4 Known flaky checks does not parse: \`lint\`" && ! echo "$out" | grep -q "merge driver up"'

# ---- #831: a §4 Known flaky checks item naming one test inside a check ------------------------------
sed '/^| Known flaky checks /d' "$T/config-flaky.md" > "$T/config-test.md"
echo '| Known flaky checks | `Integration: tests/orders.test.ts > retries a timed-out order` |' >> "$T/config-test.md"
SHA21=b111111111111111111111111111111111111111; SHA22=b222222222222222222222222222222222222222
SHA23=b333333333333333333333333333333333333333; SHA24=b444444444444444444444444444444444444444
cat > "$T/prs.json" <<EOF
{
  "121": { "head": "fix/T-21", "base": "main", "sha": "$SHA21", "state": "open", "draft": false, "files": ["src/x.ts"],
           "checks": [["test", "SUCCESS", 9001], ["Integration", "FAILURE", 9121]] },
  "122": { "head": "fix/T-22", "base": "main", "sha": "$SHA22", "state": "open", "draft": false, "files": ["src/y.ts"],
           "checks": [["test", "SUCCESS", 9002], ["Integration", "FAILURE", 9122]] },
  "123": { "head": "fix/T-23", "base": "main", "sha": "$SHA23", "state": "open", "draft": false, "files": ["src/z.ts", "tests/orders.test.ts"],
           "checks": [["test", "SUCCESS", 9003], ["Integration", "FAILURE", 9123]] },
  "124": { "head": "fix/T-24", "base": "main", "sha": "$SHA24", "state": "open", "draft": false, "files": ["src/w.ts"],
           "checks": [["test", "SUCCESS", 9004], ["Integration", "FAILURE", 9124]] }
}
EOF
LISTED='{ "annotation_level": "failure", "path": "tests/orders.test.ts", "title": "tests/orders.test.ts > retries a timed-out order", "message": "AssertionError: expected 200 to be 504" }'
EXITED='{ "annotation_level": "failure", "message": "Process completed with exit code 1." }'
cat > "$T/annotations.json" <<EOF
{ "9121": [$LISTED, $EXITED],
  "9122": [$LISTED, { "annotation_level": "failure", "path": "tests/orders.test.ts", "title": "tests/orders.test.ts > totals an order", "message": "AssertionError: expected 3 to be 4" }],
  "9123": [$LISTED],
  "9124": [$EXITED] }
EOF
q init merge-flaky-test
for k in T-21 T-22 T-23 T-24; do q add "$k" Task A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
for p in "121:$SHA21" "122:$SHA22" "123:$SHA23" "124:$SHA24"; do for f in reruns reruns-ok; do printf 'Integration\nIntegration\n' > "$SD/$f-${p%%:*}-${p#*:}"; done; done
: > "$T/merges.log"
tloop(){ out=$(DESK_CONFIG="$T/config-test.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-21 T-22 T-23 T-24" 2>&1); rc=$?; }
tloop
check "#831: a check red only on its listed test, after two reruns, is waived" '[ $rc -eq 0 ] && echo "$out" | grep -qF "#121 green but for WAIVED \"Integration\" (test \"tests/orders.test.ts > retries a timed-out order\") at b11111111"'
check "#831: a listed test beside a failure in another test of that check is not waived, naming that test" 'echo "$out" | grep -qF "#122 the waiver for \"Integration\" does not apply: it failed in a test §4 Known flaky checks does not list (tests/orders.test.ts > totals an order: AssertionError: expected 3 to be 4)"'
check "#831: a PR changing the listed test'\''s file is not waived" 'echo "$out" | grep -qF "#123 the waiver for \"Integration\" does not apply: the diff touches tests/orders.test.ts (tests/orders.test.ts, for \"Integration\")"'
check "#831: a check whose failures name no test is never waived" 'echo "$out" | grep -qF "#124 the waiver for \"Integration\" does not apply: it failed in a test §4 Known flaky checks does not list, or its failures name no test"'
tloop
check "#831: the waived PR merges pinned to its head, and only it" '[ "$(merged)" = 121 ] && grep -qx "121 main $SHA21" "$T/merges.log"'
check "DS-820 AC1: the WAIVED log names the check and the test" 'echo "$out" | grep -qF "#121 WAIVED \"Integration\" (test \"tests/orders.test.ts > retries a timed-out order\") at b11111111"'
check "DS-820 AC7: the waiver ticket names the test" 'grep -qF "create Bug Flaky check \"Integration\" (test \"tests/orders.test.ts > retries a timed-out order\") waived to merge PR #121 " "$T/jira.log" && grep -qF -- "- Test: \`tests/orders.test.ts > retries a timed-out order\` in \`Integration\`" "$T/jira-body.md"'

# A long listed test name: the summary is cut to Jira's 255 characters (the body keeps the name whole),
# and when Jira refuses the ticket, the command to file it by hand pastes as written, `>` and quotes too.
LONGNAME="retries a timed-out order$(printf ' and then retries it again%.0s' 1 2 3 4 5 6 7 8)"
sed '/^| Known flaky checks /d' "$T/config-flaky.md" > "$T/config-long.md"
echo "| Known flaky checks | \`Integration: tests/orders.test.ts > $LONGNAME\` |" >> "$T/config-long.md"
SHA25=b555555555555555555555555555555555555555
jq --arg sha "$SHA25" '."121".state = "open" | ."121".sha = $sha | ."121".checks[1][2] = 9125' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
jq --arg t "tests/orders.test.ts > $LONGNAME" '."9125" = [.["9121"][0] | .title = $t]' "$T/annotations.json" > "$T/annotations.tmp" && mv "$T/annotations.tmp" "$T/annotations.json"
for f in reruns reruns-ok; do printf 'Integration\nIntegration\n' > "$SD/$f-121-$SHA25"; done
cat > "$T/stub/desk-jira" <<EOF
#!/usr/bin/env bash
echo "error: Jira refused the ticket"; exit 1
EOF
mkdir -p "$T/paste" "$T/paste-stub"
cat > "$T/paste-stub/desk-jira" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$#" "\$3" "\$4" > "$T/paste.args"
EOF
chmod +x "$T/stub/desk-jira" "$T/paste-stub/desk-jira"
for _ in 1 2; do out=$(DESK_CONFIG="$T/config-long.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-21" 2>&1); rc=$?; done
by_hand=$(printf '%s\n' "$out" | grep -o 'file it by hand: desk-jira create .*' | head -1); by_hand=${by_hand#file it by hand: }
(cd "$T/paste" && PATH="$T/paste-stub:$PATH" && eval "$by_hand")
check "DS-820: a refused waiver ticket logs a command to file it by hand" '[ -n "$by_hand" ] && echo "$out" | grep -qF "#121 WAIVED: the ticket was not filed (error: Jira refused the ticket)"'
check "DS-820: that command pastes as one summary and the body, with no stray file" '[ "$(sed -n 1p "$T/paste.args")" = 4 ] && [ "$(sed -n 3p "$T/paste.args")" = "$SD/flaky-121-$SHA25.md" ] && [ -z "$(ls -A "$T/paste")" ]'
check "DS-820: a summary past 255 characters is cut to 255, and the body names the whole test" 's=$(sed -n 2p "$T/paste.args"); [ ${#s} -eq 255 ] && case "$s" in "Flaky check \"Integration\" (test \"tests/orders.test.ts > retries a timed-out order"*...) true;; *) false;; esac && grep -qF -- "- Test: \`tests/orders.test.ts > $LONGNAME\` in \`Integration\`" "$SD/flaky-121-$SHA25.md"'

# ---- DS-225 AC2: gh signed out stops the driver, saying so -------------------------------------
: > "$FAKE_SLEEPS"; touch "$T/gh.signedout"
loop; rm -f "$T/gh.signedout"
check "DS-225 AC2: a signed-out gh is logged as signed out and the driver exits non-zero" '[ $rc -eq 1 ] && echo "$out" | grep -q "FAIL: gh is signed out (To get started with GitHub CLI, please run:  gh auth login)" && echo "$out" | tail -1 | grep -q "merge driver exited 1$"'
check "DS-225 AC2: the refused list is not read as empty, and the driver does not wait to retry" '! echo "$out" | grep -q "no ready batch PRs" && [ ! -s "$FAKE_SLEEPS" ]'
touch "$T/gh.broken"; loop; rm -f "$T/gh.broken"
check "DS-225 AC2: any other gh failure is retried as before" '! echo "$out" | grep -q "signed out" && echo "$out" | grep -q "could not list PRs" && [ $rc -eq 1 ]'

# ---- DS-1394 AC5: a PR list held for the GitHub budget waits until the hold ends, not 120s ------
# The driver runs on (no one-loop) with the sleep that records its seconds and stops it after one.
hloop(){ : > "$FAKE_SLEEPS"; out=$(PATH="$T/loopstub:$PATH" FAKE_LOOPS=1 DESK_MIRROR_DIR="$T/mirror" MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2 T-4 T-5" 2>&1); rc=$?; slept=$(head -n 1 "$FAKE_SLEEPS"); }
touch "$T/gh.held"; hold_for 1800
hloop
check "DS-1394 AC5: a list that exits 75 under a hold waits until the hold ends before listing again" '[ "${slept:-0}" -gt 1700 ] && [ "$slept" -le 1800 ] && echo "$out" | grep -q "listing again in ${slept}s, when the hold ends" && ! echo "$out" | grep -q "could not list PRs"'
rm -f "$T/mirror/budget-hold.json"
hloop; rm -f "$T/gh.held"
check "DS-1394 AC5: with no hold, a list that exits 75 is retried after 120s as before" '[ "$slept" = 120 ] && echo "$out" | grep -q "could not list PRs"'

# The sections below run with Jira's tracker in the config: the fake desk-jira moves tickets.
stub_jira_close

# ---- DS-420: why the driver is not merging a red PR is recorded too: its review threads, or an approval --
SHA81=b811111111111111111111111111111111111111; SHA82=b822222222222222222222222222222222222222
SHA83=b833333333333333333333333333333333333333; SHA84=b844444444444444444444444444444444444444
cat > "$T/prs.json" <<EOF
{ "181": { "head": "fix/T-81", "base": "main", "sha": "$SHA81", "state": "open", "draft": false, "feedback": "NONE 1", "checks": [["test", "SUCCESS", 9081], ["build", "FAILURE", 9181]] },
  "182": { "head": "fix/T-82", "base": "main", "sha": "$SHA82", "state": "open", "draft": false, "feedback": "REVIEW_REQUIRED 0", "checks": [["test", "SUCCESS", 9082], ["build", "FAILURE", 9182]] },
  "183": { "head": "fix/T-83", "base": "main", "sha": "$SHA83", "state": "open", "draft": false, "feedback": "REVIEW_REQUIRED 0", "checks": [["test", "SUCCESS", 9083]] },
  "184": { "head": "fix/T-84", "base": "main", "sha": "$SHA84", "state": "open", "draft": false, "feedback": "REVIEW_REQUIRED 0", "checks": [["test", "FAILURE", 9084]] } }
EOF
q init merge-declines
for k in T-81 T-82 T-83 T-84; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; : > "$T/gh.log"
dloop(){ out=$(DESK_CONFIG="$T/config-flaky.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-81 T-82 T-83 T-84" 2>&1); rc=$?; }
dloop
check "DS-420 AC1: one refusal of a red PR for its thread is not yet recorded" '[ "$(qf T-81 .merge_blocked)" = null ] && echo "$out" | grep -q "#181 has outstanding review feedback (NONE, 1 unresolved)"'
dloop
check "DS-420 AC1: held a second loop, a red PR's thread is recorded as why, and it is not rerun" 'qf T-81 .merge_blocked | grep -q "^review feedback: 1 unresolved thread on a red PR, first " && ! grep -q "run rerun 9181" "$T/gh.log"'
check "a thread's note reads as review feedback" 'note_is feedback T-81'
check "DS-420 AC2: a red PR that needs an approving review is recorded for the person, and still rerun so its fix tries come" '[ "$(qf T-82 .merge_blocked)" = "approval: an approving review is required at b82222222: a person approves it before desk merges it" ] && grep -q "run rerun 9182" "$T/gh.log" && echo "$out" | grep -q "#182 at b82222222 needs an approving review (review decision REVIEW_REQUIRED) — not merging"'
check "DS-420 AC2: a red required check listed as flaky does not replace the approval request" '[ "$(qf T-84 .merge_blocked)" = "approval: an approving review is required at b84444444: a person approves it before desk merges it" ] && ! echo "$out" | grep -q "#184 \"test\" is in §4 Known flaky checks"'
check "DS-420 AC2: so is a green one, and it is not merged" '[ "$(qf T-83 .merge_blocked)" = "approval: an approving review is required at b83333333: a person approves it before desk merges it" ] && [ -z "$(merged)" ]'
jq '."182".feedback = "APPROVED 0" | ."183".feedback = "APPROVED 0"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
dloop
check "DS-420 AC2: once approved, the request is cleared: the red one reads red, the green one is confirmed" '[ "$(qf T-82 .merge_blocked)" = null ] && [ "$(qf T-83 .merge_blocked)" = null ] && echo "$out" | grep -q "#182 red at b82222222" && echo "$out" | grep -q "#183 green at b83333333 — confirming"'

# ---- DS-422: a red §4 State check reads the PR's state, so it is never rerun ------------------------
cp "$T/config-flaky.md" "$T/config-state.md"
echo '| State checks | `🌿 Local Adversarial Code Review: verdict` `🔐 Review gate: approval` `🏁 CI gate` |' >> "$T/config-state.md"
cp "$T/config-flaky.md" "$T/config-state-bad.md"
echo '| State checks | `🔐 Review gate: approve` |' >> "$T/config-state-bad.md"
SHA91=c911111111111111111111111111111111111111; SHA92=c922222222222222222222222222222222222222; SHA93=c933333333333333333333333333333333333333; SHA94=c944444444444444444444444444444444444444
cat > "$T/prs.json" <<EOF
{ "191": { "head": "fix/T-91", "base": "main", "sha": "$SHA91", "state": "open", "draft": false,
           "checks": [["test", "SUCCESS", 9090], ["🌿 Local Adversarial Code Review", "FAILURE", 9191], ["🔐 Review gate", "FAILURE", 9192], ["🏁 CI gate", "FAILURE", 9195]] },
  "192": { "head": "fix/T-92", "base": "main", "sha": "$SHA92", "state": "open", "draft": false,
           "checks": [["test", "SUCCESS", 9090], ["build", "FAILURE", 9193], ["🏁 CI gate", "FAILURE", 9194]] },
  "193": { "head": "fix/T-93", "base": "main", "sha": "$SHA93", "state": "open", "draft": false,
           "checks": [["test", "SUCCESS", 9090], ["build", "FAILURE", 9196, 96001], ["🌿 Local Adversarial Code Review", "FAILURE", 9196, 96002]] },
  "194": { "head": "fix/T-94", "base": "main", "sha": "$SHA94", "state": "open", "draft": false,
           "checks": [["test", "SUCCESS", 9090], ["build", "FAILURE", 9197, 97001], ["lint", "FAILURE", 9197, 97002], ["🌿 Local Adversarial Code Review", "FAILURE", 9197, 97003]] } }
EOF
cat > "$T/annotations.json" <<'EOF'
{ "9191": "The review at 135ce1536 is not in the current form: it claims cross-provider but its providers line does not say codex read the diff.",
  "9192": "Approval required — a feat(portal): title, and only fix, docs, chore merge without an approval." }
EOF
q init merge-state
for k in T-91 T-92 T-93 T-94; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; : > "$T/gh.log"
stloop(){ out=$(DESK_CONFIG="$T/config-state.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-91 T-92 T-93 T-94" 2>&1); rc=$?; }
stloop
check "DS-422: the driver starts with the state row read" '[ $rc -eq 0 ] && echo "$out" | grep -q "state=\[🌿 Local Adversarial Code Review,🔐 Review gate,🏁 CI gate\]"'
check "DS-422 AC1: red only on state checks, none is rerun" '! grep -q "run rerun 919[125]" "$T/gh.log" && [ ! -e "$SD/reruns-191-$SHA91" ]'
check "DS-422 AC1: each is logged with the gate and why" 'echo "$out" | grep -qF "#191 \"🌿 Local Adversarial Code Review\" failed (verdict state): The review at 135ce1536 is not in the current form" && echo "$out" | grep -qF "#191 \"🔐 Review gate\" failed (approval state): Approval required — a feat(portal): title" && echo "$out" | grep -qF "#191 \"🏁 CI gate\" failed (state) — a state check: a rerun reads the same PR state, so it is not rerun"'
check "DS-422 AC4: a red approval check puts the PR to the person, with no rerun and no cooldown" '[ "$(qf T-91 .merge_blocked)" = "approval: \"🔐 Review gate\" needs approval from a human reviewer at c91111111: a person approves it before desk merges it" ] && [ ! -e "$SD/cooldown-191" ] && ! echo "$out" | grep -q "#191 red, cooling down"'
check "an approval check's note reads as an approval" 'note_is approve T-91'
check "DS-422 AC2: a red build beside a state check is rerun as today, and only it is counted" 'grep -q "run rerun 9193 --repo acme/widgets --failed" "$T/gh.log" && ! grep -q "run rerun 9194" "$T/gh.log" && [ "$(cat "$SD/reruns-192-$SHA92")" = build ] && [ -e "$SD/cooldown-192" ]'
check "DS-422 AC1: a red build sharing a run with a red state check is rerun by its job, not the run, so the state check is not" 'grep -q "run rerun --job 96001 --repo acme/widgets" "$T/gh.log" && ! grep -q "run rerun 9196" "$T/gh.log" && ! grep -q "96002 --repo" "$T/gh.log" && [ "$(cat "$SD/reruns-193-$SHA93")" = build ] && [ "$(cat "$SD/reruns-ok-193-$SHA93")" = build ]'
check "DS-422 AC2: two red checks sharing a run with a state check rerun the run, and the log says the state check goes with it" 'grep -q "run rerun 9197 --repo acme/widgets --failed" "$T/gh.log" && ! grep -q "run rerun --job 9700" "$T/gh.log" && echo "$out" | grep -qF "#194 \"🌿 Local Adversarial Code Review\" failed (verdict state) — a state check: a rerun reads the same PR state, so it is not rerun for itself, though rerunning run 9197 for the check beside it reruns it too"'
stloop
check "DS-422 AC1: a later loop reruns no state check either" '! grep -q "run rerun 919[12]" "$T/gh.log" && ! echo "$out" | grep -q "#191 red, cooling down"'
out=$(DESK_CONFIG="$T/config-state-bad.md" MERGE_DRIVER_ONE_LOOP=1 bash "$B/merge-driver.sh" --tickets "T-91" 2>&1); rc=$?
check "DS-422: a state row that does not parse stops the driver, naming the row" '[ $rc -eq 1 ] && echo "$out" | grep -qF "FAIL: config §4 State checks does not parse: \`🔐 Review gate: approve\`" && ! echo "$out" | grep -q "merge driver up"'

# ---- DS-561: a red approval check whose run started before the head's approval is rerun once -----
# Each red "🔐 Review gate" run started at RAN; an approval or clean verdict newer than RAN is one it never saw.
CLEAN_561='p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
cp "$T/config-state.md" "$T/config-stale.md"; echo "| Clean review verdict | \`$CLEAN_561\` |" >> "$T/config-stale.md"
cp "$T/config-state.md" "$T/config-stale-plain.md"; echo '| Clean review verdict | `no findings` |' >> "$T/config-stale-plain.md"
SHA94=c944444444444444444444444444444444444444; SHA95=c955555555555555555555555555555555555555; SHA96=c966666666666666666666666666666666666666; SHA97=c977777777777777777777777777777777777777
SHA98=c988888888888888888888888888888888888888; SHA99=c999999999999999999999999999999999999999
RAN='2026-11-10T22:02:10Z'
# ap <n> <sha> <review>...: PR #n's GraphQL read, each review `<login>|<state>|<submittedAt>|<commit>[|verdict|plain]`.
ap(){
  node -e 'const [f, clean, ...rows] = process.argv.slice(1);
    const reviews = rows.map((x, i) => { const [login, state, at, oid, v] = x.split("|");
      return { id: "PRR_" + i, author: { login }, state, submittedAt: at, commit: { oid },
        body: v === "plain" ? "No findings. Nothing deferred or carried."
          : v ? ["<!-- desk-review:local -->", `<!-- desk-review:verdict v=1 sha=${oid} ${clean} vendor=codex round=1 -->`].join("\n") : "LGTM" }; });
    require("fs").writeFileSync(f, JSON.stringify({ data: { repository: { pullRequest: { reviewDecision: null, reviews: { nodes: reviews }, reviewThreads: { nodes: [] } } } } }));' "$T/ap-$1.json" "$CLEAN_561" "${@:2}"
}
ap 195 "ben|APPROVED|2026-11-10T22:02:50Z|$SHA95"
ap 196 "ben|APPROVED|2026-11-10T22:01:30Z|$SHA96"
ap 197 "ben|COMMENTED|2026-11-10T22:02:50Z|$SHA97" "ben|APPROVED|2026-11-10T22:02:50Z|c900000000000000000000000000000000000000"
ap 198 "ben|APPROVED|2026-11-10T22:02:50Z|$SHA98"
ap 199 "tester|COMMENTED|2026-11-10T22:02:33Z|$SHA99|verdict"
ap 194 "tester|COMMENTED|2026-11-10T22:01:00Z|c900000000000000000000000000000000000000|verdict" "tester|COMMENTED|2026-11-10T22:02:33Z|$SHA94|plain"
gate_pr(){ printf '"%s": { "head": "fix/T-%s", "base": "main", "sha": "%s", "state": "open", "draft": false, "payload": "%s", "checks": [["test", "SUCCESS", 9090], ["%s", "FAILURE", %s, %s, "%s"]] }' "$1" "${1#1}" "$2" "$T/ap-$1.json" "$3" "$4" "$5" "$RAN"; }
printf '{ %s, %s, %s, %s, %s, %s }\n' "$(gate_pr 194 "$SHA94" '🔐 Review gate' 9241 94101)" "$(gate_pr 195 "$SHA95" '🔐 Review gate' 9251 95001)" "$(gate_pr 196 "$SHA96" '🔐 Review gate' 9261 96101)" \
  "$(gate_pr 197 "$SHA97" '🔐 Review gate' 9271 97101)" "$(gate_pr 198 "$SHA98" '🌿 Local Adversarial Code Review' 9281 98101)" \
  "$(gate_pr 199 "$SHA99" '🔐 Review gate' 9291 99101)" > "$T/prs.json"
echo '{ "95001": "No PullBot review at c95555555 yet" }' > "$T/annotations.json"
q init merge-stale
for k in T-94 T-95 T-96 T-97 T-98 T-99; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/merges.log"; : > "$T/gh.log"
saloop(){ out=$(DESK_CONFIG="$T/config-stale.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-95 T-96 T-97 T-98 T-99" 2>&1); rc=$?; }
saloop
check "DS-561 AC1: an APPROVED review of the head newer than the red approval check's run reruns that check's job once, and says why" 'grep -q "run rerun --job 95001 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#195 \"🔐 Review gate\" failed in a run started $RAN, before an APPROVED review by ben at c95555555 (2026-11-10T22:02:50Z): rerunning it once at this head" && [ "$(cat "$SD/approval-rerun-195-$SHA95")" = "🔐 Review gate" ]'
check "DS-1247 AC1: a red PR's feedback and approval reads send its review-threads query once in the loop" '[ "$(grep -cF -- "-F n=195 -f query=" "$T/gh.log")" = 1 ]'
check "DS-561 AC1: it is not put to the person while that rerun runs" '[ "$(qf T-95 .merge_blocked)" = null ] && ! echo "$out" | grep -q "#195 at c95555555 waits on an approval"'
check "DS-561: a clean verdict at the head newer than the run reruns it too" 'grep -q "run rerun --job 99101 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#199 \"🔐 Review gate\" failed in a run started $RAN, before a clean review verdict at c99999999"'
check "DS-561 AC3: an approval older than the run reruns nothing, and waits on a person as today" '! grep -q "run rerun.*\(9261\|96101\)" "$T/gh.log" &&[ "$(qf T-96 .merge_blocked)" = "approval: \"🔐 Review gate\" needs approval from a human reviewer at c96666666: a person approves it before desk merges it" ]'
check "DS-561 AC3: no approval at the head (only a comment, and one approving another commit) reruns nothing" '! grep -q "run rerun.*\(9271\|97101\)" "$T/gh.log" &&[ "$(qf T-97 .merge_blocked)" = "approval: \"🔐 Review gate\" needs approval from a human reviewer at c97777777: a person approves it before desk merges it" ]'
check "DS-561 AC4: a red verdict check is not rerun for an approval, as DS-422 has it" '! grep -q "run rerun.*\(9281\|98101\)" "$T/gh.log" &&echo "$out" | grep -qF "#198 \"🌿 Local Adversarial Code Review\" failed (verdict state)" && [ ! -e "$SD/approval-rerun-198-$SHA98" ]'
: > "$T/gh.log"
saloop
check "DS-561 AC2: still red at that head after its rerun, it is not rerun again" '! grep -q "run rerun" "$T/gh.log" && echo "$out" | grep -qF "#195 \"🔐 Review gate\" was rerun once at c95555555 for the review its run started before, and is red again — not rerunning it a second time"'
check "DS-583 AC1: its line says no PullBot review is at the head, so it takes the verdict route, not a person's approval" '[ "$(qf T-95 .merge_blocked)" = null ] && ! echo "$out" | grep -q "#195 at c95555555 waits on an approval" && echo "$out" | grep -qF "#195 \"🔐 Review gate\" failed (verdict state): No PullBot review at c95555555 yet"'
check "DS-561 AC2: a check with no such line, red again after its rerun, waits on a person as today" '[ "$(qf T-99 .merge_blocked)" = "approval: \"🔐 Review gate\" needs approval from a human reviewer at c99999999: a person approves it before desk merges it" ]'
: > "$T/gh.log"
out=$(DESK_CONFIG="$T/config-stale-plain.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-94" 2>&1)
check "DS-561: under a plain-text clean row, a clean plain review at the head newer than the run reruns it, not an older marker review" 'grep -q "run rerun --job 94101 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#194 \"🔐 Review gate\" failed in a run started $RAN, before a clean review verdict at c94444444 (2026-11-10T22:02:33Z)"'

# ---- DS-583: a gate listed as approval that failed its verdict step takes the verdict route ---------
SHA583=d583000000000000000000000000000000000000; SHA584=d584000000000000000000000000000000000000; SHA585=d585000000000000000000000000000000000000
ap 1583 "agent-pullbot|COMMENTED|2026-11-10T22:02:40Z|$SHA583|verdict"
ap 1584 "tester|COMMENTED|2026-11-10T22:01:00Z|$SHA584"
ap 1585 "tester|COMMENTED|2026-11-10T22:01:00Z|$SHA585"
printf '{ %s, %s, %s }\n' "$(gate_pr 1583 "$SHA583" '🔐 Review gate' 9583 58301)" "$(gate_pr 1584 "$SHA584" '🔐 Review gate' 9584 58401)" "$(gate_pr 1585 "$SHA585" '🔐 Review gate' 9585 58501)" > "$T/prs.json"
# 58501 is studia-web's line when the review must come from one account.
echo '{ "58301": "No PullBot review at d58300000 yet", "58401": "No PullBot review at d58400000 yet", "58501": "No PullBot review from agent-pullbot at d58500000 yet. The Mac mini posts one by itself, or run /pullbot 1585 signed in as that account; a verdict posted from any other account does not count. This check re-runs when it lands." }' > "$T/annotations.json"
q init merge-verdict-step
for k in T-583 T-584 T-585; do q add "$k" Bug A; q set "$k" "branch=fix/$k" state=done "result.pr=1${k#T-}"; done
: > "$T/gh.log"
vsloop(){ out=$(DESK_CONFIG="$T/config-stale.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-583 T-584 T-585" 2>&1); rc=$?; }
vsloop
check "DS-583 AC1: a ready PR red only on its verdict step records no approval note, and its log names the verdict step" '[ "$(qf T-584 .merge_blocked)" = null ] && ! echo "$out" | grep -q "#1584 at d58400000 waits on an approval" && echo "$out" | grep -qF "#1584 \"🔐 Review gate\" failed (verdict state): No PullBot review at d58400000 yet" && ! grep -q "run rerun.*\(9584\|58401\)" "$T/gh.log"'
check "DS-1205 AC2/AC3: one whose line says no review from an account is at the head is not put to a person as an approval either" '[ "$(qf T-585 .merge_blocked)" = null ] && ! echo "$out" | grep -q "#1585 at d58500000 waits on an approval" && echo "$out" | grep -qF "#1585 \"🔐 Review gate\" failed (verdict state): No PullBot review from agent-pullbot at d58500000 yet" && ! grep -q "run rerun.*\(9585\|58501\)" "$T/gh.log"'
check "DS-583 AC5: a clean verdict another account posted at the head after the run started reruns that check's job once" 'grep -q "run rerun --job 58301 --repo acme/widgets" "$T/gh.log" && echo "$out" | grep -qF "#1583 \"🔐 Review gate\" failed in a run started $RAN, before a clean review verdict at d58300000 (2026-11-10T22:02:40Z): rerunning it once at this head"'
: > "$T/gh.log"
vsloop
check "DS-583 AC6: red again after its one rerun at that head, it is not rerun a second time" '! grep -q "run rerun" "$T/gh.log" && echo "$out" | grep -qF "#1583 \"🔐 Review gate\" was rerun once at d58300000 for the review its run started before, and is red again — not rerunning it a second time" && [ "$(qf T-583 .merge_blocked)" = null ]'

# ---- DS-1934: a red no rerun can change is not rerun ------------------------------------------------
# The jobs are those of PR #2982's failed run (51587452330), as GitHub gave them on 24 December 2026, less the steps
# that say nothing here; the workflow and the list of steps are this repo's own, the list read at origin/main.
sed -e 's/| `ci-rerun` | Rerun CI | `yes` | `no` |/| `ci-rerun` | Rerun CI | `yes` | `yes` |/' -e 's/| Required checks | `test` |/| Required checks | `tests` |/' "$T/config.md" > "$T/config-fixed.md"
mkdir -p "$T/repo/.github"; cp "$SRC/.github/desk-ci.yml" "$T/repo/.github/desk-ci.yml"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m ci; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
JOBS="$S/fixtures/ds-1934-run-jobs.json"
sha1934(){ printf 'e%s%s' "$1" 00000000000000000000000000000000000; }   # sha1934 <four digits>: that PR's head
jq -n --arg a "$(sha1934 2934)" --arg b "$(sha1934 2935)" --arg c "$(sha1934 2936)" --arg d "$(sha1934 2937)" --arg e "$(sha1934 2938)" '
  def pr($n; $s; $red): { ($n): { head: ("fix/T-" + $n), base: "main", sha: $s, state: "open", draft: false, checks: [$red[] | [., "FAILURE", ($n + "0" | tonumber)]] } };
  pr("2934"; $a; ["plan", "tests"]) + pr("2935"; $b; ["plan", "tests"]) + pr("2936"; $c; ["plan", "types", "tests"]) + pr("2937"; $d; ["plan", "tests"]) + pr("2938"; $e; ["plan", "tests"])' > "$T/prs.json"
# 2934 as recorded; 2935 failed at checkout; 2936 with the type check red too; 2937 killed by the runner in the listed
# step; 2938 a shard cancelled. "-H" is the fake gh's name for a raw file read: the one workflow file listed.
jq -n --slurpfile j "$JOBS" --rawfile wf "$SRC/.github/workflows/tests.yml" --arg a "$(sha1934 2934)" '
  def jobs($n): "repos/acme/widgets/actions/runs/" + $n + "0/jobs?filter=latest&per_page=100";
  def step($name; $c): (.jobs[] | select(.name == "plan") | .steps[] | select(.name == $name) | .conclusion) = $c;
  $j[0] as $r | {
    (jobs("2934")): $r,
    (jobs("2935")): ($r | step("Run actions/checkout@v4"; "failure") | step("The script line counts do not rise"; "skipped")),
    (jobs("2936")): ($r | (.jobs[] | select(.name == "types")) |= (.conclusion = "failure" | .steps[1].conclusion = "failure")),
    (jobs("2937")): ($r | (.jobs[] | select(.name == "plan") | .id) = 29370001),
    (jobs("2938")): ($r | (.jobs[] | select(.name | startswith("shard")) | .conclusion) = "cancelled"),
    "-H": $wf }
  + ([["2934","2935","2936","2937","2938"][] | { ("repos/acme/widgets/contents/.github/workflows?ref=e" + . + $a[5:]): "1111111111111111111111111111111111111111 .github/workflows/tests.yml" }] | add)' > "$T/api-out.json"
echo '{ "29370001": "Process completed with exit code 137." }' > "$T/annotations.json"
q init merge-fixed-red
for n in 2934 2935 2936 2937 2938; do q add "T-$n" Bug A; q set "T-$n" "branch=fix/T-$n" state=done "result.pr=$n"; done
frloop(){ out=$(DESK_CONFIG="$T/config-fixed.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$1" 2>&1); rc=$?; }
: > "$T/gh.log"; frloop "T-2934 T-2935 T-2936 T-2937 T-2938"
check "DS-1934 AC3: a PR red only on a listed plan step and the tests job reporting it is not rerun, and starts no cooldown" \
  '[ $rc -eq 0 ] && ! grep -q "run rerun.*29340" "$T/gh.log" && [ ! -e "$SD/cooldown-2934" ] && [ ! -e "$SD/reruns-2934-$(sha1934 2934)" ]'
check "DS-1934 AC3: it is recorded on its ticket at that head, for the pass to send its fix try" \
  '[ "$(qf T-2934 .no_rerun | jq -c .)" = "{\"head\":\"$(sha1934 2934)\",\"checks\":[\"tests\",\"plan\"]}" ]'
check "DS-1934 AC3: and the log says why" \
  'echo "$out" | grep -qF "#2934 red at e29340000 on what a rerun cannot change: \"tests\" reports plan, \"plan\" failed at \"The script line counts do not rise\" — not rerunning; the next pass sends it to a fix worker, or reports it stuck"'
check "DS-1934 AC4: a plan job that failed at checkout is rerun as before" 'grep -q "run rerun 29350 --repo acme/widgets --failed" "$T/gh.log" && [ "$(qf T-2935 .no_rerun)" = null ]'
check "DS-1934: with another job red beside it, it is rerun as before" 'grep -q "run rerun 29360 --repo acme/widgets --failed" "$T/gh.log" && [ "$(qf T-2936 .no_rerun)" = null ]'
check "DS-1934: a listed step the runner killed (exit 137) is rerun" 'grep -q "run rerun 29370 --repo acme/widgets --failed" "$T/gh.log" && [ "$(qf T-2937 .no_rerun)" = null ]'
check "DS-1934: with a job of the run cancelled, it is rerun" 'grep -q "run rerun 29380 --repo acme/widgets --failed" "$T/gh.log"'
: > "$T/gh.log"; frloop T-2934
check "DS-1934: a loop later it is still not rerun, and its run's jobs are not asked for again" '! grep -q "run rerun\|actions/runs/29340/jobs" "$T/gh.log" && [ "$(qf T-2934 .no_rerun.head)" = "$(sha1934 2934)" ]'
# The same head run again by hand, and failing at checkout this time.
jq '."2934".checks |= map(.[2] = 29350)' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
: > "$T/gh.log"; frloop T-2934
check "DS-1934: red another way at the same head, the record is cleared and it is rerun" 'grep -q "run rerun 29350 --repo acme/widgets --failed" "$T/gh.log" && [ "$(qf T-2934 .no_rerun)" = null ]'
# A base whose desk-ci.yml lists no step, and one with no such file.
jq '."2934".checks |= map(.[2] = 29340)' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rm -f "$SD/cooldown-2934"
git -C "$T/repo" rm -q .github/desk-ci.yml; git -C "$T/repo" commit -q -m none; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
: > "$T/gh.log"; frloop T-2934
check "DS-1934: a repo that lists no step is rerun as before, with no read of its jobs" 'grep -q "run rerun 29340 --repo acme/widgets --failed" "$T/gh.log" && ! grep -q "actions/runs/29340/jobs" "$T/gh.log"'
rm -f "$T/api-out.json" "$T/annotations.json"

# ---- DS-2059: a second rerun that would only repeat the first --------------------------------------
# Each PR's run <n>0 has two finished attempts, jobs <n>1 and <n>2, and one accepted rerun. 2061 failed the same
# way twice; 2062 differently; 2063's rerun was cancelled; 2064's was killed by its runner; 2065 is a known flaky
# check; 2066's first attempt gave no line. The jobs are as `gh api … --jq` prints them, one a line.
sha2059(){ printf 'f%s%s' "$1" 00000000000000000000000000000000000; }   # sha2059 <four digits>: that PR's head
P2059="2061 2062 2063 2064 2065 2066"
jq -n --arg z 00000000000000000000000000000000000 '[range(2061; 2067) | tostring | { (.): { head: ("fix/T-" + .), base: "main", sha: ("f" + . + $z), state: "open", draft: false,
  checks: [["test", "SUCCESS", 9001], [(if . == "2065" then "smoke" else "build" end), "FAILURE", (. + "0" | tonumber)]] } }] | add' > "$T/prs.json"
# runs2059 [<attempt 3's result>]: api-out.json's jobs of every PR's run, with a third attempt where one is given.
runs2059(){
  jq -n --arg third "${1:-}" '[range(2061; 2067) | tostring | . as $n | (if $n == "2065" then "smoke" else "build" end) as $c
    | def job($a; $r): { id: ($n + ($a | tostring) | tonumber), name: $c, attempt: $a, status: "completed", conclusion: $r, started: "2026-12-27T1\($a):00:00Z", steps: [{ name: "Run", status: "completed", conclusion: $r }] };
      { ("repos/acme/widgets/actions/runs/" + $n + "0/jobs?filter=all&per_page=100"): ([job(1; "failure"), job(2; if $n == "2063" then "cancelled" else "failure" end)] + (if $third == "" then [] else [job(3; $third)] end) | map(tojson) | join("\n")) }] | add' > "$T/api-out.json"
}
runs2059
jq -n '[{ annotation_level: "failure", path: ".github", message: "Process completed with exit code 1." }] as $exit
  | def says($m): $exit + [{ annotation_level: "failure", path: "src/a.test.ts", title: "adds", message: $m }];
  { "20611": says("expected 2 to be 3 (12ms)"), "20612": says("expected 2 to be 3 (19ms)"), "20621": says("expected 2 to be 3"), "20622": says("connect ECONNREFUSED"), "20631": says("x failed"),
    "20641": says("x failed"), "20642": [{ annotation_level: "failure", message: "The runner has received a shutdown signal." }], "20651": says("x failed"), "20652": says("x failed"), "20661": $exit, "20662": says("x failed") }' > "$T/annotations.json"
q init merge-second-rerun
for n in $P2059; do q add "T-$n" Bug A; q set "T-$n" "branch=fix/T-$n" state=done "result.pr=$n"; done
for m in report on off; do { cat "$T/config-flaky.md"; printf '\n## 3b. Cost and autonomy\n\n| Field | Value |\n|---|---|\n| Skip a second rerun that would repeat | `%s` |\n' "$m"; } > "$T/config-second-$m.md"; done
# once2059: each PR as it stands with its first rerun accepted and finished, and that rerun's cooldown over.
once2059(){
  rm -f "$SD"/rerun-attempts.jsonl "$SD"/cooldown-20* "$SD"/rerun-*-20* "$SD"/reruns-20* "$SD"/reruns-ok-20*; : > "$T/gh.log"
  for n in $P2059; do c=build; [ "$n" != 2065 ] || c=smoke; for f in reruns reruns-ok; do echo "$c" > "$SD/$f-$n-$(sha2059 "$n")"; done; done
}
seloop(){ out=$(DESK_CONFIG="$T/config-second-$1.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$(printf 'T-%s ' $P2059)" 2>&1); rc=$?; }
reran(){ grep -o "run rerun 20[0-9]*" "$T/gh.log" | grep -o "20[0-9]*" | paste -sd ' ' -; }
rec(){ jq -rs --argjson n "$1" "[.[] | select(.pr == \$n)] | $2" "$SD/rerun-attempts.jsonl"; }
once2059; seloop on
check "DS-2059 AC5: at on, a check that failed the same way in both attempts gets no second rerun, and every other does (AC3)" '[ $rc -eq 0 ] && [ "$(reran)" = "20620 20630 20640 20650 20660" ]'
check "DS-2059 AC5: the reason is recorded, and logged" '[ "$(rec 2061 "map(select(.event == \"weighed\")) | .[0] | .answer + \" \" + .mode")" = "skip on" ] && rec 2061 ".[-1].why" | grep -q "failed the same way in all 2 attempts" && echo "$out" | grep -q "#2061 red at f20610000 on what its first rerun repeated: \"build\" failed the same way"'
check "DS-2059 AC5: the skip is listed for the pass at that head, and starts no cooldown" '[ "$(cat "$SD/rerun-skips-2061-$(sha2059 2061)")" = build ] && [ ! -e "$SD/cooldown-2061" ]'
check "DS-2059 AC6: the skip is counted as no rerun, tried or accepted" '[ "$(cat "$SD/reruns-2061-$(sha2059 2061)")" = build ] && [ "$(cat "$SD/reruns-ok-2061-$(sha2059 2061)")" = build ]'
check "DS-2059 AC1: each attempt is recorded with its PR, head, check, number, result and error lines" '[ "$(rec 2061 "map(select(.event == \"attempt\")) | map([.head, .check, .attempt, .result, .lines[0]] | join(\"|\")) | join(\" \")")" = "$(sha2059 2061)|build|1|failure|src/a.test.ts: adds: expected 2 to be 3 (12ms) $(sha2059 2061)|build|2|failure|src/a.test.ts: adds: expected 2 to be 3 (19ms)" ]'
check "DS-2059 AC3: the log says what kept each rerun" 'echo "$out" | grep -q "#2062 .*goes ahead: \"build\" failed differently on attempt 2" && echo "$out" | grep -q "#2063 .*goes ahead: \"build\" ended cancelled on attempt 2" && echo "$out" | grep -q "#2064 .*goes ahead: \"build\" was not failed by its code on attempt 2: the runner received a shutdown signal" && echo "$out" | grep -q "#2065 .*goes ahead: \"smoke\" is a known flaky check" && echo "$out" | grep -q "#2066 .*goes ahead: \"build\" gave no error line that could be read on attempt 1"'
: > "$T/gh.log"; seloop on
check "DS-2059 AC5: a loop later the skipped one is still not rerun, and its run is not read again" '[ -z "$(reran)" ] && ! grep -q "runs/20610/" "$T/gh.log" && echo "$out" | grep -q "#2061 red at f20610000 on what its first rerun repeated — no rerun"'
once2059; seloop report
check "DS-2059 AC4: at report the same check is still rerun, and the log says it would be skipped" '[ "$(reran)" = "20610 20620 20630 20640 20650 20660" ] && echo "$out" | grep -q "#2061 .*would be skipped with the config row on" && [ ! -e "$SD/rerun-skips-2061-$(sha2059 2061)" ]'
check "DS-2059 AC1: the accepted rerun is watched until it finishes" 'f=$(ls "$SD"/rerun-watch-2061-*); [ "$(cat "$f")" = "$(printf "20610\t3\tbuild")" ]'
runs2059 success; jq '."2061".checks[1][1] = "SUCCESS"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; seloop report
check "DS-2059 AC4: its result at that head is recorded beside the rule'\''s answer, and it is watched no more" '[ "$(rec 2061 "map(select(.attempt == 3)) | map([.result, .rule] | join(\" \")) | join(\",\")")" = "success skip" ] && ! ls "$SD"/rerun-watch-2061-* >/dev/null 2>&1'
out=$(DESK_CONFIG="$T/config-second-report.md" node "$B/second-rerun.mjs" report 2>&1)
check "DS-2059 AC7: the report counts the skip whose rerun went green as wrong" 'echo "$out" | grep -q "^skips: 1$" && echo "$out" | grep -q "^wrong skips: 1 of 1 with a result (100%)$" && echo "$out" | grep -q "^unknown results: 0$" && echo "$out" | grep -q "wrong: #2061 at f20610000, \"build\" went green when rerun"'
once2059; runs2059; jq '."2061".checks[1][1] = "FAILURE"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; seloop off
check "DS-2059: at off nothing is weighed, every check is rerun, and the attempts are still recorded" '[ "$(reran)" = "20610 20620 20630 20640 20650 20660" ] && [ "$(rec 2061 "map(.event) | join(\" \")")" = "attempt attempt" ]'
rm -f "$T/api-out.json" "$T/annotations.json"

finish merge_driver_reruns
