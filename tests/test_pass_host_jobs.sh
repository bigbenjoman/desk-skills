#!/usr/bin/env bash
# suite: pass: a host action run as a job the pass starts and a later pass collects
# layer: L3
# The real pass.mjs, queue.mjs, host-jobs.mjs and with-lock.sh: tickets that ended asking for compare-pass
# while the one test lock slot is held, one whose comparison cannot run, one that has waited two hours, and
# a pass stopped while a comparison runs. The repo's own compare_pass.sh is a stand-in. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"

export DESK_LEASE_DIR="$T/lockdir" DESK_TEST_LOCK_SLOTS=1
git init -q --bare -b main "$T/h-origin.git"
git init -q -b main "$T/hrepo"; git -C "$T/hrepo" remote add origin "$T/h-origin.git"; mkdir -p "$T/hrepo/tests"
printf 'echo ran >> "%s/ran"\nexit 0\n' "$T" > "$T/hrepo/tests/compare_pass.sh"
git -C "$T/hrepo" add -A; git -C "$T/hrepo" commit -q -m main; git -C "$T/hrepo" push -q origin main 2>/dev/null; git -C "$T/hrepo" fetch -q origin
sed -e "s#| Primary repo root | \`$T/repo\` |#| Primary repo root | \`$T/hrepo\` |#" "$T/config.md" > "$T/config-h.md"
printf '\n## 4. Repo facts\n| Field | Value |\n|---|---|\n| Host actions | `compare-pass` |\n' >> "$T/config-h.md"
export DESK_CONFIG="$T/config-h.md" DESK_QUEUE="$T/queue-h.json" DESK_AUTOPILOT_STATE="$T/state-h"
mkdir -p "$T/state-h/logs"; HD="$T/state-h/host-actions"; cd "$T/hrepo" || exit 1
q init h; q set-batch concurrency=5
ask(){ q add "$1"; q set "$1" state=running lane=A "branch=fix/$1" "worktree=$T/wt/$1" "session_id=run-$1"
  say "AUTOPILOT_PARK: host action compare-pass {}. Not reached: recording the AC3 result in PR #3169's body and on the ticket, the review at the new head" > "$T/state-h/logs/$1.log"; }
tree(){ git -C "$T/hrepo" worktree add -q -b "fix/$1" "$T/wt/$1" main 2>/dev/null; git -C "$T/wt/$1" commit -q --allow-empty -m "$1"; }
head_of(){ git -C "$T/wt/$1" rev-parse HEAD; }
job(){ jq -r "$2" "$HD/jobs/$1-$(head_of "$1")-compare-pass.job.json" 2>/dev/null; }
finished(){ for _ in $(seq 1 600); do [ -f "$HD/jobs/$1-$(head_of "$1")-compare-pass.result.json" ] && return 0; sleep 0.1; done; return 1; }
hold(){ : > "$T/hold"; bash "$B/with-lock.sh" test -- sh -c ": > '$T/held'; while [ -e '$T/hold' ]; do sleep 0.1; done; rm -f '$T/held'" >/dev/null 2>&1 & holder=$!
  for _ in $(seq 1 600); do [ -e "$T/held" ] && return 0; sleep 0.1; done; return 1; }
release(){ rm -f "$T/hold"; wait "$holder"; }

tree H-1; ask H-1
# H-2's branch shares no history with main, so there is nothing to compare it with.
tree H-2; git -C "$T/wt/H-2" checkout -q --orphan lone; git -C "$T/wt/H-2" commit -q --allow-empty -m lone; ask H-2
hold
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2080 AC1 with the slot held, the pass starts the comparison and finishes without waiting for it" \
  '[ -e "$T/held" ] && [ ! -e "$T/ran" ] && grep -qF "H-1: host action compare-pass started, in a process of its own: left parked" <<< "$out"'
check "DS-2080 AC2 the ticket still waits on its request, and is not put to the person" \
  '[ "$(field H-1 state)" = "\"parked\"" ] && [ "$(field H-1 park.clears_when.kind)" = "\"host-action\"" ] && ! grep -q "NOTIFY:.*H-1" <<< "$out"'
pid1=$(job H-1 .pid)
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2080 AC3 the next pass starts no second comparison for the same commit" \
  '[ "$(job H-1 .pid)" = "$pid1" ] && [ "$(job H-1 .attempt)" = 1 ] && grep -qF "H-1: host action compare-pass waits for a test lock slot" <<< "$out"'
release; finished H-1; finished H-2
out=$(node "$B/pass.mjs" 2>&1); H1=$(head_of H-1)
check "DS-2080 AC4 once it has finished, the ticket is requeued with the result" \
  '[ "$(field H-1 state)" != "\"parked\"" ] && [ "$(jq -r .verdict "$T/state-h/fixtures/H-1/host-compare-pass-$H1.json")" = same ] && [ "$(wc -l < "$T/ran" | tr -d " ")" = 1 ] && grep -qF "H-1: host action compare-pass ran on this computer" <<< "$out"'
check "DS-2080 AC5 one that could not run parks its ticket with the reason" \
  '[ "$(field H-2 state)" = "\"parked\"" ] && [ "$(field H-2 park.clears_when.kind)" = "\"none\"" ] && field H-2 park.question | grep -qF "no merge base of"'

# H-3's job gave up on the lock, two hours and five minutes after it was asked for.
tree H-3; ask H-3; H3=$(head_of H-3)
node -e 'const [d, state, head, code] = process.argv.slice(1), fs = require("fs"), at = new Date(Date.now() - 125 * 60000).toISOString(), stem = `${d}/jobs/H-3-${head}-compare-pass`;
  fs.writeFileSync(`${stem}.job.json`, JSON.stringify({ key: "H-3", head, handler: "compare-pass", params: {}, opts: {}, state, asked: at, started: at, attempt: 1, deaths: 0, code, pid: 0 }));
  fs.writeFileSync(`${stem}.result.json`, JSON.stringify({ ok: false, busy: true, handler: "compare-pass", attempt: 1 }));' "$HD" "$T/state-h" "$H3" "$B/host-jobs.mjs"
# The sweep comes before the wait on it, so the park is recorded first, as an earlier pass would have.
q set H-3 state=parked "park={\"question\":\"host action compare-pass {}. Not reached: the PR\",\"clears_when\":{\"kind\":\"host-action\",\"handler\":\"compare-pass\",\"params\":{},\"head\":\"$H3\"}}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2080 AC6 a request that has waited two hours for a slot parks its ticket, saying how long" \
  '[ "$(field H-3 park.clears_when.kind)" = "\"none\"" ] && field H-3 park.question | grep -qF "host action compare-pass waited 2h 5m for a test lock slot and got none, so nothing ran"'

# The pass is stopped once it has started H-4's comparison. The job outlives it, and a later pass collects it.
tree H-4; ask H-4; hold
node "$B/pass.mjs" >/dev/null 2>&1 & pass=$!
for _ in $(seq 1 600); do [ -n "$(job H-4 '.pid // empty')" ] && break; sleep 0.05; done
kill -TERM "$pass" 2>/dev/null; wait "$pass" 2>/dev/null
pid4=$(job H-4 .pid)
check "DS-2080 AC7 a comparison outlives the pass that started it" '[ -n "$pid4" ] && kill -0 "$pid4"'
release; finished H-4
out=$(node "$B/pass.mjs" 2>&1; node "$B/pass.mjs" 2>&1); H4=$(head_of H-4)
check "DS-2080 AC7 the next pass collects its result, and it ran once" \
  '[ "$(field H-4 state)" != "\"parked\"" ] && [ -f "$T/state-h/fixtures/H-4/host-compare-pass-$H4.json" ] && [ "$(wc -l < "$T/ran" | tr -d " ")" = 2 ]'
check "DS-2080 AC7 no exported tree is left behind" '[ -z "$(ls "$HD/run" 2>/dev/null)" ]'

# H-5 was parked by a release that did not read its list, and the decider left it on the file only the run writes.
tree H-5; H5=$(head_of H-5); q add H-5; H5F="$T/state-h/fixtures/H-5/host-compare-pass-$H5.json"
q set H-5 state=parked lane=A branch=fix/H-5 "worktree=$T/wt/H-5" "park={\"question\":\"host action compare-pass {}. Not reached: recording the AC3 result in PR #3169's body and on the ticket, the review at the new head\",\"clears_when\":{\"kind\":\"none\"}}"
out=$(node "$B/queue.mjs" clears-when H-5 "file $H5F exists" 2>&1); rc=$?
check "DS-2148 AC4 the decider's command refuses a wait on a host action's result file, and records nothing" \
  '[ $rc -ne 0 ] && grep -qF "is the result of host action compare-pass, which only a pass running that action writes" <<< "$out" && [ "$(field H-5 park.clears_when.kind)" = "\"none\"" ]'
q set H-5 "park.clears_when={\"kind\":\"file-exists\",\"path\":\"$H5F\",\"root\":\"abs\"}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2148 AC5 a ticket already waiting on that file has its comparison started" \
  '[ -n "$(job H-5 .pid)" ] && [ "$(field H-5 park.clears_when.kind)" = "\"host-action\"" ] && grep -qF "H-5: host action compare-pass started, in a process of its own: left parked" <<< "$out"'
finished H-5
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2148 AC5 and a later pass requeues it with the result" '[ "$(field H-5 state)" != "\"parked\"" ] && [ -f "$H5F" ]'

echo "pass host jobs:$PASS passed, $FAIL failed"; cd /; rm -rf "$T"; [ "$FAIL" -eq 0 ]
