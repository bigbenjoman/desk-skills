#!/usr/bin/env bash
# suite: pass: spawns (refused spawn writes, the lock queue, person use, kept worktrees, recoveries, read-only clones, links, post-merge steps)
# layer: L3
# budget: 800 DS-1858 (663 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs deciding what starts and what it settles itself: a spawn whose state=running write the queue
# refuses, a deep test lock queue and the person using this computer (DS-662, issue-1587), one queue write
# a pass (DS-757), a kept worktree in use and the last worker's unpushed commits, DS-397's routine
# recoveries and red-base repairs, DS-431's read-only repo clones, issue links, base drift, post-merge
# follow-on steps, pass metrics, priority holds and sweeps. The third of five parts of the old
# tests/test_pass_spawns.sh, which keeps the opening sections; the others are
# tests/test_pass_spawns_cloud.sh, tests/test_pass_spawns_files.sh and tests/test_pass_spawns_screenshots.sh.
# Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs, briefing.mjs and answer.mjs with stub
# claude, gh, desk-jira, setup-worktree and spawn-worker (tests/pass_setup.sh, via
# tests/pass_spawns_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"
# The recoveries start from where the opening and cloud sections left the suite: X-1's batch with its
# running X-9, which the person-use checks read through x1field; the cloud workers' stub claude and gh,
# which RR-4's and RR-6's cloud starts run with; and a login that trusts the checkout, so those go to the cloud.
spawns_after_opening; spawns_cloud_stubs; spawns_trust_checkout
# Offline cloud lifecycle uses the same qualified stub as the dedicated cloud suite.
export DESK_TEST_CLOUD_STUB="$T/stub/claude"
export NODE_OPTIONS="${NODE_OPTIONS:-} --import=$S/cloud-fixture-hook.mjs"

# ---- A spawn whose state=running write the queue refuses starts nothing, and the next pass starts it.
# queue.mjs refuses `set <KEY> state=running` while $T/refuse-running-<KEY> exists, as a queue locked
# past its wait does; every other write goes through. Each path runs alone: refused, then writable.
export DESK_QUEUE="$T/queue-rr.json" DESK_AUTOPILOT_STATE="$T/state-rr"; mkdir -p "$T/state-rr/logs" "$T/state-rr/tickets" "$T/state-rr/handoffs"
rm "$T/desk/bin/queue.mjs"
cat > "$T/desk/bin/queue.mjs" <<EOF
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const a = process.argv.slice(2);
if (a[0] === 'set' && a.includes('state=running') && existsSync('$T/refuse-running-' + a[1])) { console.error('queue.json is locked by pid 1, past its 200ms wait'); process.exit(1); }
process.exit(spawnSync(process.execPath, ['$B/queue.mjs', ...a], { stdio: 'inherit' }).status ?? 1);
EOF
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1 resume=\${AUTOPILOT_RESUME:+yes} stage=\${AUTOPILOT_START_STAGE:-}" >> "$T/rr-spawns"; echo "[spawn] ticket=\$1"
[ -n "\${AUTOPILOT_TASK:-}" ] && echo "\$1" >> "$T/rr-tasks"; exit 0
EOF
: > "$T/rr-spawns"; : > "$T/rr-tasks"; rm -f "$T/cloud-prompt" "$T/cloud-fail"
spawns_of(){ grep -c "^$1 " "$T/rr-spawns"; }
refused_pass(){ touch "$T/refuse-running-$1"; out=$(node "$B/pass.mjs" 2>&1); rm -f "$T/refuse-running-$1"; }
q init rr
q add RR-1; q set RR-1 state=triaged lane=A branch=fix/RR-1
refused_pass RR-1
check "DS-752 AC1 a refused state=running write starts no worker, and the failed line names the ticket and says so" \
  '[ "$(spawns_of RR-1)" = 0 ] && [ "$(field RR-1 state)" = "\"triaged\"" ] && [ "$(field RR-1 session_id)" = null ] && [ "$(field RR-1 spawn_failed)" = null ] && echo "$out" | grep -q "RR-1: queue write refused, not recorded, so no worker was started — set state=running" && ! echo "$out" | grep -q "spawned: RR-1"'
check "issue-1587 a local start refused after its worktree is set up records no place at start, so a cloud-able ticket stays cloud-able" '[ "$(field RR-1 start_place)" = null ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 AC2 with the queue writable again, the next pass starts exactly one worker" '[ "$(spawns_of RR-1)" = 1 ] && [ "$(field RR-1 state)" = "\"running\"" ]'
check "issue-1587 and once its worker runs, its place at start is recorded" '[ "$(field RR-1 start_place.where)" = "\"local\"" ]'
check "DS-752 AC6 a recorded write spawns, and the report reads as before" 'echo "$out" | grep -q "spawned: RR-1 port=[0-9]* db=none" && ! echo "$out" | grep -q "queue write refused"'
q set RR-1 state=done session_id=null
git -C "$T/repo" worktree add -q -b fix/RR-2 "$T/wt/RR-2"
q add RR-2; q set RR-2 state=triaged lane=A branch=fix/RR-2 "worktree=$T/wt/RR-2" session_id=sess-rr2 resume=pending resume_why=x
refused_pass RR-2
check "DS-752 AC3 a killed worker whose state=running write is refused is not resumed, and still waits to resume" \
  '[ "$(spawns_of RR-2)" = 0 ] && [ "$(field RR-2 state)" = "\"triaged\"" ] && [ "$(field RR-2 resume)" = "\"pending\"" ] && [ "$(field RR-2 resumes)" = null ] && echo "$out" | grep -q "RR-2: queue write refused, not recorded, so no worker was resumed"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 AC3 the next pass resumes it once" 'grep -qx "RR-2 resume=yes stage=" "$T/rr-spawns" && [ "$(spawns_of RR-2)" = 1 ] && [ "$(field RR-2 state)" = "\"running\"" ]'
q set RR-2 state=done session_id=null
git -C "$T/repo" worktree add -q -b fix/RR-3 "$T/wt/RR-3"
q add RR-3; q set RR-3 state=triaged lane=A branch=fix/RR-3 "worktree=$T/wt/RR-3" handoff=pending handoff_stage=4b; hfile RR-3 4b "typecheck: pass"
refused_pass RR-3
check "DS-752 AC4 a handoff whose state=running write is refused starts no session, and the handoff is still pending" \
  '[ "$(spawns_of RR-3)" = 0 ] && [ "$(field RR-3 state)" = "\"triaged\"" ] && [ "$(field RR-3 handoff)" = "\"pending\"" ] && [ "$(field RR-3 spawn_failed)" = null ] && echo "$out" | grep -q "RR-3: queue write refused, not recorded, so no Stage 4b session was started"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 AC4 the next pass starts its Stage 4b session once" 'grep -qx "RR-3 resume= stage=4b" "$T/rr-spawns" && [ "$(spawns_of RR-3)" = 1 ] && [ "$(field RR-3 state)" = "\"running\"" ]'
q set RR-3 state=done session_id=null
q add RR-4; q set RR-4 state=triaged lane=A branch=feat/RR-4 location=cloud
printf '# RR-4\n\nSource: the user, in this conversation\n\nMake the widget save. AC1: it saves.\n' > "$T/state-rr/tickets/RR-4.md"
refused_pass RR-4
check "DS-752 AC5 a cloud ticket whose state=running write is refused starts no cloud session" \
  '[ ! -e "$T/cloud-prompt" ] && [ "$(field RR-4 state)" = "\"triaged\"" ] && [ "$(field RR-4 cloud)" = null ] && echo "$out" | grep -q "RR-4: queue write refused, not recorded, so no cloud session was started"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 AC6 with the write recorded, the cloud session starts and is recorded running" \
  '[ -e "$T/cloud-prompt" ] && [ "$(field RR-4 state)" = "\"running\"" ] && [ "$(field RR-4 stage)" = "\"cloud\"" ] && [ "$(field RR-4 cloud.session)" = "\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"" ] && echo "$out" | grep -qE "RR-4 in a cloud session on login [a-z]* on #[0-9]+ Claude[^:]*: https://claude.ai/code/"'
q set RR-4 state=done
# The running write is recorded but the session's, after it started, is refused: the ticket keeps the
# time it started, so later passes still watch for its PR rather than skip a running ticket with no log.
q add RR-6; q set RR-6 state=triaged lane=A branch=feat/RR-6 location=cloud
printf '# RR-6\n\nSource: the user, in this conversation\n\nMake the widget save. AC1: it saves.\n' > "$T/state-rr/tickets/RR-6.md"
touch "$T/lock-after-cloud"; out=$(DESK_QUEUE_LOCK_WAIT_MS=200 node "$B/pass.mjs" 2>&1); rm -f "$T/lock-after-cloud"; rm -rf "$DESK_QUEUE.lock"
check "DS-752 a cloud session whose details are refused after it started stays running with its start time" \
  '[ "$(field RR-6 state)" = "\"running\"" ] && [ "$(field RR-6 cloud.started)" != null ] && [ "$(field RR-6 cloud.session)" = null ] && echo "$out" | grep -q "RR-6: queue write refused, not recorded — set cloud="'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 and the next pass watches it for its PR, saying its URL was not recorded" \
  '[ "$(field RR-6 state)" = "\"running\"" ] && echo "$out" | grep -qF "RR-6: cloud session (its session URL was not recorded), no PR yet"'
q set RR-6 state=done
# A round ruled out of resuming by a resume file on another branch keeps that file while its spawn is
# refused, so the next pass still starts it at Stage 0 rather than resuming the round.
git -C "$T/repo" worktree add -q -b fix/RR-5 "$T/wt/RR-5"
q add RR-5; q set RR-5 state=triaged lane=A branch=fix/RR-5 "worktree=$T/wt/RR-5" 'last_round={"stage":"4/9","question":"which border?"}'
mkdir -p "$T/state-rr/resume"; printf '{"ticket":"RR-5","branch":"fix/RR-5-old"}' > "$T/state-rr/resume/RR-5.json"
refused_pass RR-5
check "DS-752 a refused spawn keeps the resume file that rules out resuming the round" \
  '[ "$(spawns_of RR-5)" = 0 ] && [ -f "$T/state-rr/resume/RR-5.json" ] && [ ! -e "$T/state-rr/resume/RR-5.json.old" ] && [ "$(field RR-5 last_round.stage)" = "\"4/9\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-752 and the next pass starts it at Stage 0, moving the file aside then" \
  'grep -qx "RR-5 resume= stage=" "$T/rr-spawns" && [ "$(spawns_of RR-5)" = 1 ] && [ -f "$T/state-rr/resume/RR-5.json.old" ]'
q set RR-5 state=done session_id=null

# ---- DS-662: a deep test lock queue holds new workers and resumes into Stage 4 ------------------------
# The ps stub prints $T/ps.out: two wrappers wait on the test lock with no profile (1 slot x 2), one
# from another repo; a third holds it. Every other suite runs its passes with the gate off (run.sh).
q set-batch concurrency=9
cat > "$T/ps.out" <<'EOF'
 9101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh
 9102  9101 bash tests/run.sh
 9201     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck
 9301     1 bash /other/repo/desk/bin/with-lock.sh test -- pnpm test
EOF
mkdir -p "$T/locks-lq/desk-test.lock.d"; echo "9101 9102" > "$T/locks-lq/desk-test.lock.d/pid"
printf ' 9101  10:05\n 9102  10:04\n 9201  00:30\n 9301  00:20\n' > "$T/ps-ages.out"
# The holder and the tsc waiter work in this repo's main checkout, the other waiter in another repo's.
printf 'p9101\ncbash\nfcwd\nn%s/repo\np9201\ncbash\nfcwd\nn%s/repo\np9301\ncbash\nfcwd\nn/other/repo\n' "$T" "$T" > "$T/lsof.out"
lq_pass(){ out=$(AUTOPILOT_LOCK_QUEUE=on DESK_LOCK_DIR="$T/locks-lq" node "$B/pass.mjs" 2>&1); }
for k in LQ-2 LQ-3 LQ-4 LQ-5; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"; done
q add LQ-1; q set LQ-1 state=triaged lane=A branch=fix/LQ-1
q add LQ-2; q set LQ-2 state=triaged lane=A branch=fix/LQ-2 "worktree=$T/wt/LQ-2" session_id=sess-lq2 stage=4/9 resume=pending resume_why=x
q add LQ-3; q set LQ-3 state=triaged lane=A branch=fix/LQ-3 "worktree=$T/wt/LQ-3" handoff=pending handoff_stage=4b; hfile LQ-3 4b "typecheck: pass"
lq_pass
check "DS-662 AC1 with the queue at slots x factor, a ticket ready to start gets no worker, and the report names the depth" \
  '[ "$(spawns_of LQ-1)" = 0 ] && [ "$(field LQ-1 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "test lock queue: 2 worker(s) waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2; workers by repo: widgets 2, other 1; this repo'"'"'s share ceil(2 / 2) = 1, 2 its own; held by $T/repo: /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.…, held 0m: holding new workers and resumes into Stage 4 (" && echo "$out" | grep -q "Stage 4 (.*LQ-1"'
check "DS-662 AC1 the pass record names the lock queue as what held its spawns" 'node -e "const p = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).pass; process.exit(/^test lock queue: 2 worker.*\(LQ-2, LQ-3, LQ-1\)/.test(p?.held ?? \"\") ? 0 : 1)" "$DESK_QUEUE"'
check "DS-662 AC2 a killed worker last at Stage 4 and a handoff to 4b are held, still queued, and named" \
  '[ "$(spawns_of LQ-2)" = 0 ] && [ "$(field LQ-2 resume)" = "\"pending\"" ] && [ "$(spawns_of LQ-3)" = 0 ] && [ "$(field LQ-3 handoff)" = "\"pending\"" ] && echo "$out" | grep -q "holding new workers and resumes into Stage 4 (LQ-2, LQ-3, LQ-1)"'
q add LQ-4; q set LQ-4 state=triaged lane=A branch=fix/LQ-4 "worktree=$T/wt/LQ-4" session_id=sess-lq4 stage=3/9 resume=pending resume_why=x
q add LQ-5; q set LQ-5 state=triaged lane=A branch=fix/LQ-5 "worktree=$T/wt/LQ-5" handoff=pending handoff_stage=7; hfile LQ-5 7 "typecheck: pass"
lq_pass
check "DS-662 AC4 a resume at Stage 3 and a handoff to Stage 7 start as today, while the held ones stay held" \
  'grep -qx "LQ-4 resume=yes stage=" "$T/rr-spawns" && [ "$(field LQ-4 state)" = "\"running\"" ] && grep -qx "LQ-5 resume= stage=7" "$T/rr-spawns" && [ "$(field LQ-5 state)" = "\"running\"" ] && [ "$(spawns_of LQ-2)" = 0 ] && [ "$(spawns_of LQ-3)" = 0 ]'
q set LQ-4 state=done session_id=null; q set LQ-5 state=done session_id=null
git -C "$T/repo" worktree add -q -b fix/LQ-7 "$T/wt/LQ-7"
q add LQ-7; q set LQ-7 state=triaged lane=A branch=fix/LQ-7 "worktree=$T/wt/LQ-7" 'last_round={"stage":"7/9","question":"which title?"}'
lq_pass
check "DS-662 AC4 a requeue resuming its last round at Stage 7 starts as today, while the held ones stay held" \
  'grep -qx "LQ-7 resume= stage=7" "$T/rr-spawns" && [ "$(field LQ-7 state)" = "\"running\"" ] && [ "$(spawns_of LQ-2)" = 0 ] && [ "$(spawns_of LQ-3)" = 0 ] && ! echo "$out" | grep -q "Stage 4 (.*LQ-7"'
q set LQ-7 state=done session_id=null
# A fix try whose last worker parked at Stage 7 starts again on its fix task, which runs suites, so the
# deep queue holds it as it would a start at Stage 0.
git -C "$T/repo" worktree add -q -b fix/LQ-8 "$T/wt/LQ-8"
q add LQ-8; q set LQ-8 state=triaged lane=A branch=fix/LQ-8 "worktree=$T/wt/LQ-8" 'last_round={"stage":"7/9","question":"which?"}' 'fix={"kind":"review","try":1,"of":2,"pr":8,"head":"x","what":"review not clean"}'
lq_pass
check "a fix try last parked at Stage 7 is held by the deep queue, as its task runs suites" '[ "$(spawns_of LQ-8)" = 0 ] && echo "$out" | grep -q "Stage 4 (.*LQ-8"'
q set LQ-8 state=done session_id=null
# One waiter drains: below the hold at 2 with 1 waiting, each pass starts at most 2 - 1 = 1 of the held
# suite-bound two (the listing stays as it is, so each pass has the same room). The fresh LQ-1 takes no
# room (#1544): its first suite is a stage away, so it starts on the first pass beside one of them.
printf ' 9101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh\n 9102  9101 bash tests/run.sh\n 9201     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck\n' > "$T/ps.out"
# Each one started is marked done before the next pass, so the repo's worker cap never holds the others.
lq_started(){ echo $(( $(spawns_of LQ-1) + $(spawns_of LQ-2) + $(spawns_of LQ-3) )); }
lq_retire(){ for k in LQ-1 LQ-2 LQ-3; do [ "$(field "$k" state)" = '"running"' ] && q set "$k" state=done session_id=null; done; :; }
lq_pass
check "DoD5 below the hold, a pass starts at most the hold less those waiting: one of the suite-bound two, the other held past a room of 1" \
  '[ $(( $(spawns_of LQ-2) + $(spawns_of LQ-3) )) = 1 ] && echo "$out" | grep -qF "under the hold at 1 x 2 = 2" && echo "$out" | grep -qF "past the 1 this pass had room for"'
check "#1544 AC1 below the hold, the fresh Stage 0 start takes no lock-queue room and starts on the first pass" \
  '[ "$(spawns_of LQ-1)" = 1 ] && ! echo "$out" | grep -q "Stage 4 (.*LQ-1"'
lq_retire; lq_pass
check "DoD5 the next pass starts one more" '[ "$(lq_started)" = 3 ]'
lq_retire; lq_pass
check "DS-662 AC3 below the hold, the held resume, handoff and new ticket all start in time, and then nothing names the lock queue" \
  'grep -qx "LQ-2 resume=yes stage=" "$T/rr-spawns" && grep -qx "LQ-3 resume= stage=4b" "$T/rr-spawns" && [ "$(spawns_of LQ-1)" = 1 ] && ! echo "$out" | grep -q "test lock queue"'
lq_retire
# A fix try whose last worker reached Stage 3 and parked starts again on its fix task, at its try's stage,
# never as a desk-ticket round resumed from Stage 3.
git -C "$T/repo" worktree add -q -b fix/LQ-9 "$T/wt/LQ-9"
q add LQ-9; q set LQ-9 state=triaged lane=A branch=fix/LQ-9 "worktree=$T/wt/LQ-9" 'last_round={"stage":"3/9","question":"which?"}' 'fix={"kind":"review","try":1,"of":2,"pr":9,"head":"x","what":"review not clean"}'
lq_pass
check "an unfinished fix try is spawned on its fix task, not resumed from its last round's stage" \
  'grep -qx "LQ-9 resume= stage=" "$T/rr-spawns" && grep -qx LQ-9 "$T/rr-tasks" && [ "$(field LQ-9 stage)" = "\"3/9\"" ]'
q set LQ-9 state=done session_id=null
q add LQ-6; q set LQ-6 state=triaged lane=A branch=fix/LQ-6
touch "$T/ps.fail"; lq_pass; rm -f "$T/ps.fail"
check "DS-662 AC5 with ps unreadable, a ticket starts as today and the pass says the lock queue was not read" \
  '[ "$(spawns_of LQ-6)" = 1 ] && echo "$out" | grep -q "test lock queue: not read (ps could not be read), so workers start as they would without it"'
q set LQ-6 state=done session_id=null
# One worker's five queued suites are one waiting worker, under the hold at 2, so a ticket starts;
# a second worker waiting too brings it to the hold, and the next ticket is held on it.
lq_ps(){ { printf ' 9101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh\n 9102  9101 bash tests/run.sh\n'
  for p in "$@"; do echo " $p     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- pnpm test"; done; } > "$T/ps.out"; }
{ printf 'p9101\ncbash\nfcwd\nn/other/repo\n'; for p in 9401 9402 9403 9404 9405; do printf 'p%s\ncbash\nfcwd\nn%s/wt/LQ-2\n' "$p" "$T"; done
  printf 'p9501\ncbash\nfcwd\nn%s/wt/LQ-3/apps\n' "$T"; } > "$T/lsof.out"
lq_ps 9401 9402 9403 9404 9405
q add LQ-20; q set LQ-20 state=triaged lane=A branch=fix/LQ-20
lq_pass
check "DS-1618 AC4 five runs of one worker waiting do not hold a ready ticket" '[ "$(spawns_of LQ-20)" = 1 ]'
q set LQ-20 state=done session_id=null
lq_ps 9401 9402 9403 9404 9405 9501
q add LQ-21; q set LQ-21 state=triaged lane=A branch=fix/LQ-21
lq_pass
check "DS-1618 AC5 at the hold in waiting workers, the ticket is held and the pass names the queue" \
  '[ "$(spawns_of LQ-21)" = 0 ] && echo "$out" | grep -qF "test lock queue: 2 worker(s), with 6 run(s), waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2; workers by repo: widgets 2, other 1"'
check "DS-1618 AC7 and its metrics line says a run was waiting on it" 'tail -1 "$T/state-rr/passes.jsonl" | grep -q "\"test_lock\":\[\"LQ-21\"\],\"test_lock_waiting\":true"'
q set LQ-21 state=done session_id=null
# A deep queue shared by three repos: another configured repo (api) holds the lock and has 3 waiters,
# 3 more wait outside any configured repo, and this repo has none. A hold at 1 x 6 = 6 gives each of the
# three a share of ceil(6 / 3) = 2, so of three ready tickets here exactly two start.
mkdir -p "$T/cfg-lq/repos/acme__api"
printf '## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | `/other/api` |\n' > "$T/cfg-lq/repos/acme__api/config.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `test-lock-queue-factor` | `6` | test |\n' > "$T/machine-lq.md"
{ echo ' 9101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh'
  echo ' 9102  9101 bash tests/run.sh'
  for p in 9201 9202 9203 9301 9302 9303; do echo " $p     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck"; done; } > "$T/ps.out"
{ printf 'p9101\ncbash\nfcwd\nn/other/api-worktrees/K-1\n'
  for p in 9201 9202 9203; do printf 'p%s\ncbash\nfcwd\nn/other/api\n' "$p"; done
  for p in 9301 9302 9303; do printf 'p%s\ncbash\nfcwd\nn/elsewhere\n' "$p"; done; } > "$T/lsof.out"
# A worker cap of 8 leaves the lock gate as the only limit.
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `8 / 8` |\n'; } > "$T/config-lq.md"
# The three are handoffs to 4b, whose next step is a suite; two fresh Stage 0 starts beside them take no
# lock-queue room (#1544), so both start whatever the share.
for k in LQ-10 LQ-11 LQ-12; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"; q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k" "worktree=$T/wt/$k" handoff=pending handoff_stage=4b; hfile "$k" 4b "typecheck: pass"; done
for k in LQ-16 LQ-17; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
out=$(AUTOPILOT_LOCK_QUEUE=on DESK_LOCK_DIR="$T/locks-lq" DESK_CONFIG="$T/config-lq.md" DESK_CONFIG_ROOT="$T/cfg-lq" DESK_MACHINE="$T/machine-lq.md" node "$B/pass.mjs" 2>&1)
check "DoD1 with the queue deep and three repos on it, this repo with no run starts its share of 2 of 3 ready tickets" \
  '[ $(( $(spawns_of LQ-10) + $(spawns_of LQ-11) + $(spawns_of LQ-12) )) = 2 ]'
check "DoD4 the held note names the runs of each active repo, and this repo share, and the third ticket" \
  'echo "$out" | grep -q "Stage 4 (LQ-1[012]), past the 2" && echo "$out" | grep -qF "6 worker(s) waiting on its 1 slot(s), at or over the hold at 1 x 6 = 6; workers by repo: api 4, other 3; this repo'"'"'s share ceil(6 / 3) = 2, 0 its own" && echo "$out" | grep -qF "past the 2 this pass had room for"'
check "#1544 AC2 with this repo waiting on no lock and free slots, every fresh start begins and only the suite-bound handoff past the room is held" \
  '[ "$(spawns_of LQ-16)" = 1 ] && [ "$(spawns_of LQ-17)" = 1 ] && ! echo "$out" | grep -q "Stage 4 (.*LQ-1[67]"'
for k in LQ-10 LQ-11 LQ-12 LQ-16 LQ-17; do q set "$k" state=done session_id=null; done
# Two configured repos of one name under different owners are two repos, each named owner/name as
# desk-q names them: the three runs in /elsewhere are now beta/api's, not merged into acme's api.
mkdir -p "$T/cfg-lq/repos/beta__api"
printf '## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | `/elsewhere` |\n' > "$T/cfg-lq/repos/beta__api/config.md"
for k in LQ-13 LQ-14 LQ-15; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"; q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k" "worktree=$T/wt/$k" handoff=pending handoff_stage=4b; hfile "$k" 4b "typecheck: pass"; done
out=$(AUTOPILOT_LOCK_QUEUE=on DESK_LOCK_DIR="$T/locks-lq" DESK_CONFIG="$T/config-lq.md" DESK_CONFIG_ROOT="$T/cfg-lq" DESK_MACHINE="$T/machine-lq.md" node "$B/pass.mjs" 2>&1)
check "DS-958 two repos named api under different owners keep separate counts, named owner/name" \
  'echo "$out" | grep -qF "workers by repo: acme/api 4, beta/api 3; this repo'"'"'s share ceil(6 / 3) = 2, 0 its own" && [ $(( $(spawns_of LQ-13) + $(spawns_of LQ-14) + $(spawns_of LQ-15) )) = 2 ]'
for k in LQ-13 LQ-14 LQ-15; do q set "$k" state=done session_id=null; done
# A light repo whose light queue is deep (one run holds its 1 slot, two wait) and whose test
# lock is idle starts a new ticket, which begins at triage, and holds a resume into Stage 4.
{ echo ' 9101     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh light --cwd . -- bash tests/run.sh'
  echo ' 9102  9101 bash tests/run.sh'
  for p in 9201 9202; do echo " $p     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh light --cwd . -- bash tests/run.sh"; done; } > "$T/ps.out"
printf ' 9101  10:05\n 9102  10:04\n 9201  00:30\n 9202  00:20\n' > "$T/ps-ages.out"
printf 'p9101\ncbash\nfcwd\nn%s/repo\np9201\ncbash\nfcwd\nn%s/repo\np9202\ncbash\nfcwd\nn%s/repo\n' "$T" "$T" "$T" > "$T/lsof.out"
mkdir -p "$T/locks-ll/desk-light.lock.d"; echo "9101 9102" > "$T/locks-ll/desk-light.lock.d/pid"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `8 / 8` |\n| Light lock slots | `2` | `1` |\n'
  printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Suite weight | `light` |\n'; } > "$T/config-ll.md"
git -C "$T/repo" worktree add -q -b fix/LL-2 "$T/wt/LL-2"
q add LL-1; q set LL-1 state=triaged lane=A branch=fix/LL-1
q add LL-2; q set LL-2 state=triaged lane=A branch=fix/LL-2 "worktree=$T/wt/LL-2" session_id=sess-ll2 stage=4/9 resume=pending resume_why=x
for k in LL-3 LL-4; do
  git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"
  q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k" "worktree=$T/wt/$k" 'fix={"kind":"sync","format":true,"try":1,"of":2,"pr":8,"head":"x","what":"behind main"}' 'base_sync={"head":"x","next":false}'
done
q set LL-3 base_sync.next=true
out=$(AUTOPILOT_LOCK_QUEUE=on DESK_LOCK_DIR="$T/locks-ll" DESK_CONFIG="$T/config-ll.md" DESK_MACHINE="$T/no-machine.md" node "$B/pass.mjs" 2>&1)
check "DS-1555 AC1 with only the light queue full, the sync try of the PR next to merge starts as a new ticket does, and another sync try is held" \
  '[ "$(spawns_of LL-3)" = 1 ] && [ "$(spawns_of LL-4)" = 0 ]'
check "#1458 AC2 with only the light queue full, a new ticket starts and a resume into Stage 4 is held, naming the light lock queue" \
  '[ "$(spawns_of LL-1)" = 1 ] && [ "$(spawns_of LL-2)" = 0 ] && [ "$(field LL-2 resume)" = "\"pending\"" ] && echo "$out" | grep -qF "light lock queue: 2 worker(s) waiting on its 1 slot(s), at or over the hold at 1 x 2 = 2" && echo "$out" | grep -q "Stage 4 (LL-4, LL-2)"'
for k in LL-1 LL-2 LL-3 LL-4; do q set "$k" state=done session_id=null; done
# issue-1587: while the person uses this computer (processes not desk's over the machine profile's
# baseline by its threshold), the local cap is person-use-floor; the cap comes back once their use has
# stayed under it for person-use-calm-min. A desk worker's own tree never counts.
pu_prev=$DESK_QUEUE; export DESK_QUEUE="$T/queue-pu.json"
q init pu; q set-batch concurrency=3
for k in PU-1 PU-2 PU-3; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
# pu_machine <calm-min> [<person-use row value>, default on; - for no row] [<floor>, default 2]
pu_machine(){
  local mode=${2:-on} row=''
  [ "$mode" = - ] || row="| \`person-use\` | \`$mode\` | test |\n"
  printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n%b| `person-baseline-gb` | `1` | test |\n| `person-use-gb` | `2` | test |\n| `person-baseline-cpu` | `1` | test |\n| `person-use-cpu` | `8` | test |\n| `person-use-floor` | `%s` | test |\n| `person-use-calm-min` | `%s` | test |\n' "$row" "${3:-2}" "$1" > "$T/machine-pu.md"
}
pu_machine 10
printf '  100     1 4194304 10.0 /Applications/IDE.app/ide\n  200     1 8388608 90.0 bash -c x desk-worker claude -p go\n' > "$T/ps-pu.out"
# No input idle time reads here, so memory and CPU decide (the fallback) until a check sets one.
echo none > "$T/idle-pu.txt"
# A repo cap of 8, so the sibling batch's worker and audit leave the repo room and only the floor binds.
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `3 / 8` |\n'; } > "$T/config-pu.md"
pu_pass(){ out=$(AUTOPILOT_PERSON_USE=on AUTOPILOT_PERSON_USE_PS="$T/ps-pu.out" AUTOPILOT_PERSON_IDLE="$T/idle-pu.txt" DESK_MACHINE="$T/machine-pu.md" DESK_CONFIG="$T/config-pu.md" node "$B/pass.mjs" 2>&1); }
# pu_audit <state folder>: the repo has one blind audit running, spawned into that batch's state folder.
PU_AQ="$HOME/.desk-autopilot/acme__widgets/audit-queue.json"
pu_audit(){ printf '{"v":1,"trials":{},"items":{"PA-1":{"ticket":"PA-1","key":"audit.PA-1","state":"running","session":"s-pa1","state_dir":"%s","started_at":"%s","merged_at":"%s"}}}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$PU_AQ"; }
mkdir -p "$(dirname "$PU_AQ")"; pu_audit "$X1S"
pu_pass
# The floor is each batch's own: batch X-1's running worker (X-9) and the audit X-1 started do not hold it.
check "DS-1060 setup: the sibling batch X-1 has a local worker running" '[ "$(x1field X-9 state)" = "\"running\"" ]'
check "issue-1587 AC3 DS-1060 AC1 with the person using the computer, two local workers start of three ready: the floor of 2, which the sibling batch's running one does not hold" \
  '[ $(( $(spawns_of PU-1) + $(spawns_of PU-2) + $(spawns_of PU-3) )) = 2 ]'
check "issue-1587 AC3 AC4 the pass says the mode and why (the IDE counts, the desk worker does not), and records it for desk-q; DS-1064 AC3 with no cloud-able ticket, not cloud first" \
  'echo "$out" | grep -qF "you'"'"'re using this computer: local cap 2 — no input idle time on this computer, so memory and CPU decide: other processes hold 4 GB, 3 over the 1 GB baseline" && [ "$(bfield person_use.on)" = true ]'
check "DS-1060 AC3 the line names only this batch's workers as holding the floor, not the sibling batch's" \
  'echo "$out" | grep -qF "this batch'"'"'s 0 local worker(s) hold it"'
pu_audit "$DESK_AUTOPILOT_STATE"
pu_pass
check "DS-1060 AC2 with this batch's own two running at the floor of 2, the next pass starts no other local worker, and says they and the audit it started hold it" \
  '[ $(( $(spawns_of PU-1) + $(spawns_of PU-2) + $(spawns_of PU-3) )) = 2 ] && echo "$out" | grep -qF "this batch'"'"'s 3 local worker(s) hold it"'
# DS-1191: that audit has ended, having read a key committed in the repo. The next pass scans its log before
# it removes its worktree, where alone the file shows the key committed.
PA_WT="$T/wt/audit.PA-1"; PA_KEY="sk-Q7w2E9r4T1y6""U3i8O5p0A2s7"
git -C "$T/repo" worktree add -q -b fix/PA-1 "$PA_WT"
echo "KEY=$PA_KEY" > "$PA_WT/fixture.txt"; git -C "$PA_WT" add fixture.txt; git -C "$PA_WT" -c user.name=t -c user.email=t@t commit -qm fixture
mkdir -p "$DESK_AUTOPILOT_STATE/workers" "$DESK_AUTOPILOT_STATE/logs"
printf '{"session":"s-pa1","at":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DESK_AUTOPILOT_STATE/workers/audit.PA-1.exit.json"
{ printf '{"type":"system","subtype":"init","session_id":"s-pa1","cwd":"%s","written_at":"%s"}\n' "$PA_WT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '{"type":"assistant","session_id":"s-pa1","message":{"content":[{"type":"tool_use","id":"r1","name":"Read","input":{"file_path":"%s/fixture.txt"}}]}}\n' "$PA_WT"
  printf '{"type":"user","session_id":"s-pa1","message":{"content":[{"type":"tool_result","tool_use_id":"r1","content":"KEY=%s"}]}}\n' "$PA_KEY"; } > "$DESK_AUTOPILOT_STATE/logs/audit.PA-1.log"
jq --arg wt "$PA_WT" '.items["PA-1"] += {worktree: $wt, pr: 7, sha: "abc1234", lever: "codex", arm: "on", arms: {}, trial_id: "t"}' "$PU_AQ" > "$PU_AQ.new" && mv "$PU_AQ.new" "$PU_AQ"
check "issue-1587 AC4 the started ticket records its place at start, and why" \
  '[ "$(jq -r "[.tickets[] | select(.start_place.where == \"local\") | .start_place.why] | unique | join(\",\")" "$DESK_QUEUE")" = "it must run on this computer" ]'
printf '  100     1 102400 1.0 /Applications/IDE.app/ide\n' > "$T/ps-pu.out"
pu_pass
check "DS-1191 an ended audit's transcript is scanned before its worktree is removed, so a committed key it read is logged as committed" \
  '[ ! -d "$PA_WT" ] && [ "$(jq -r "select(.session == \"s-pa1\") | \"\(.key) \(.committed)\"" "$DESK_AUTOPILOT_STATE/key-exposures.jsonl")" = "audit.PA-1 true" ]'
printf '{"v":1,"trials":{},"items":{}}\n' > "$PU_AQ"
check "issue-1587 AC3 back under the threshold, the mode stays on until it has stayed under for person-use-calm-min" \
  '[ "$(bfield person_use.on)" = true ] && [ "$(bfield person_use.calm_since)" != null ] && [ $(( $(spawns_of PU-1) + $(spawns_of PU-2) + $(spawns_of PU-3) )) = 2 ]'
pu_machine 0; pu_pass
check "issue-1587 AC3 once it has, the mode switches off and the pass says the local cap is back" \
  '[ "$(bfield person_use.on)" = false ] && echo "$out" | grep -qF "person in use: off, no input idle time on this computer, so memory and CPU decide: under the threshold for 0 min; the local cap is back"'
for k in PU-1 PU-2 PU-3; do q set "$k" state=done session_id=null; done
# The mode is opt-in per machine. With no person-use row, or `off`, the pass reads nothing,
# keeps no person_use record (clearing one an earlier pass left) and says nothing of it.
printf '  100     1 4194304 10.0 /Applications/IDE.app/ide\n' > "$T/ps-pu.out"
pu_off(){ # pu_off <row value, or - for none> <ticket prefix>
  pu_machine 10 "$1"
  for k in "$2-1" "$2-2" "$2-3"; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
  q set-batch 'person_use={"on":true,"since":"2026-11-28T00:00:00.000Z","calm_since":null,"gb":4,"cpu":0.1,"floor":2}'
  pu_pass
}
pu_off - PN
check "DS-1058 AC1 with no person-use row and the IDE over the threshold, the local cap is not lowered: more than the floor's one start" \
  '[ $(( $(spawns_of PN-1) + $(spawns_of PN-2) + $(spawns_of PN-3) )) -gt 1 ]'
check "DS-1058 AC1 AC2 and the pass says nothing of it and clears the record desk-q reads" \
  '! echo "$out" | grep -qiE "using this computer|person in use" && [ "$(bfield person_use)" = null ]'
for k in PN-1 PN-2 PN-3; do q set "$k" state=done session_id=null; done
pu_off off PF
check "DS-1058 AC4 with person-use=off, the mode is off and nothing about it is shown" \
  '[ $(( $(spawns_of PF-1) + $(spawns_of PF-2) + $(spawns_of PF-3) )) -gt 1 ] && ! echo "$out" | grep -qiE "using this computer|person in use" && [ "$(bfield person_use)" = null ]'
for k in PF-1 PF-2 PF-3; do q set "$k" state=done session_id=null; done
# issue-1593: with worker-cap-adjust on, swap use over worker-cap-swap-gb lowers the machine profile's
# cap by one, logged with its figures; running workers are left running. Off, the profile is untouched.
mkdir -p "$T/wc"
wc_machine(){ printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `2 / 4` | test |\n| `worker-cap-adjust` | `%s` | test |\n| `worker-cap-floor` | `2` | test |\n| `worker-cap-swap-gb` | `1` | test |\n' "$1" > "$T/wc/machine.md"; }
printf 'MemTotal: 16777216 kB\nMemFree: 524288 kB\nMemAvailable: 8388608 kB\nSwapTotal: 8388608 kB\nSwapFree: 2097152 kB\n' > "$T/wc/meminfo"
q add WC-1; q set WC-1 state=triaged lane=A branch=fix/WC-1
wc_pass(){ out=$(AUTOPILOT_WORKER_CAP=on AUTOPILOT_WORKER_CAP_MEMINFO="$T/wc/meminfo" DESK_MACHINE="$T/wc/machine.md" node "$B/pass.mjs" 2>&1); }
wc_machine off; wc_pass
check "issue-1593 AC1 with worker-cap-adjust off, the cap is not touched and nothing is logged" \
  'grep -qF "| \`autopilot-concurrency\` | \`2 / 4\` |" "$T/wc/machine.md" && [ ! -e "$T/wc/worker-cap.log" ] && ! echo "$out" | grep -qF "worker cap:"'
wc_machine on; wc_pass
check "issue-1593 AC3 with it on and 6 GB of swap in use over 1 GB, the cap is lowered by one, logged with its figures and said" \
  'grep -qF "| \`autopilot-concurrency\` | \`2 / 3\` | override: worker-cap-adjust lowered it 4 → 3" "$T/wc/machine.md" && [ "$(jq -r "[.from, .to] | join(\" \")" "$T/wc/worker-cap.log")" = "4 3" ] && echo "$out" | grep -qF "worker cap: lowered 4 → 3, 6 GB of swap in use, over 1 GB (" && [ "$(jq -r .last.to "$T/wc/worker-cap.json")" = 3 ]'
q set WC-1 state=done session_id=null
# Where input idle time reads, it alone decides: the IDE over the memory threshold does not count.
pu_machine 10; q set-batch person_use=null
for k in PI-1 PI-2 PI-3; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
echo 600 > "$T/idle-pu.txt"; pu_pass
check "DS-1059 AC1 no input for 10 min, past person-idle-min 5, with the IDE over the memory threshold: the cap is not lowered and nothing is said" \
  '[ $(( $(spawns_of PI-1) + $(spawns_of PI-2) + $(spawns_of PI-3) )) -gt 1 ] && ! echo "$out" | grep -qiE "using this computer" && [ "$(bfield person_use.on)" != true ]'
echo 30 > "$T/idle-pu.txt"; pu_pass
check "DS-1059 AC2 input 30 s ago: the mode is on and its line names input as the reason" \
  'echo "$out" | grep -qF "you'"'"'re using this computer: local cap 2 — keyboard or mouse input 30 s ago, within person-idle-min 5" && [ "$(bfield person_use.on)" = true ]'
for k in PI-1 PI-2 PI-3; do q set "$k" state=done session_id=null; done
# DS-1063: on for longer than person-use-max-h (2 unset), the mode stays on from its since but is
# lifted: the local cap returns, and the record says so for needs-you.
for k in PM-1 PM-2 PM-3; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
pm_since=$(node -e 'console.log(new Date(Date.now() - 3 * 3600000).toISOString())')
q set-batch "person_use={\"on\":true,\"since\":\"$pm_since\",\"calm_since\":null,\"gb\":4,\"cpu\":0.1,\"floor\":2}"
echo 30 > "$T/idle-pu.txt"; pu_pass
check "DS-1063 AC1 on for 3 h, past person-use-max-h 2: all three start, over the floor of 2, and the pass says the cap is back" \
  '[ $(( $(spawns_of PM-1) + $(spawns_of PM-2) + $(spawns_of PM-3) )) = 3 ] && echo "$out" | grep -qF "past person-use-max-h 2, so the local cap is back" && ! echo "$out" | grep -qF "local cap 2, cloud first"'
check "DS-1063 AC1 the record stays on from the same since, lifted, with the reason and max" \
  '[ "$(bfield person_use.on)" = true ] && [ "$(bfield person_use.since)" = "\"$pm_since\"" ] && [ "$(bfield person_use.lifted)" = true ] && [ "$(bfield person_use.max_h)" = 2 ]'
for k in PM-1 PM-2 PM-3; do q set "$k" state=done session_id=null; done
q set-batch person_use=null
# DS-1061: the floor holds no near-done work. With it full (a floor of 0), a resume and a handoff
# still start, and a new ticket still waits for it. A worker cap of 8 leaves the batch's 3 as the only
# other limit, so the floor alone can hold the third start. Input 30 s ago keeps the mode on.
pu_machine 10 on 0; echo 30 > "$T/idle-pu.txt"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `8 / 8` |\n'; } > "$T/config-ph.md"
for k in PH-2 PH-3; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k"; done
q add PH-1; q set PH-1 state=triaged lane=A branch=fix/PH-1
q add PH-2; q set PH-2 state=triaged lane=A branch=fix/PH-2 "worktree=$T/wt/PH-2" session_id=sess-ph2 resume=pending resume_why=x
q add PH-3; q set PH-3 state=triaged lane=A branch=fix/PH-3 "worktree=$T/wt/PH-3" handoff=pending handoff_stage=7; hfile PH-3 7 "typecheck: pass"
out=$(AUTOPILOT_PERSON_USE=on AUTOPILOT_PERSON_USE_PS="$T/ps-pu.out" AUTOPILOT_PERSON_IDLE="$T/idle-pu.txt" DESK_MACHINE="$T/machine-pu.md" DESK_CONFIG="$T/config-ph.md" node "$B/pass.mjs" 2>&1)
check "DS-1061 AC1 with person-use on and its floor full, a pending handoff starts its session" \
  '[ "$(spawns_of PH-3)" = 1 ] && [ "$(field PH-3 state)" = "\"running\"" ] && echo "$out" | grep -qF "local cap 0"'
check "DS-1061 AC2 and a pending resume starts its session" '[ "$(spawns_of PH-2)" = 1 ] && [ "$(field PH-2 state)" = "\"running\"" ]'
check "DS-1061 AC4 while a new ticket still waits for the floor" '[ "$(spawns_of PH-1)" = 0 ] && [ "$(field PH-1 state)" = "\"triaged\"" ]'
for k in PH-1 PH-2 PH-3; do q set "$k" state=done session_id=null; done
# DS-1062: with person-use on and the baseline rows unset, the baseline is the formula, said once a batch.
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `person-use` | `on` | test |\n| `person-use-floor` | `2` | test |\n' > "$T/machine-pu.md"
q add PB-1; q set PB-1 state=triaged lane=A branch=fix/PB-1; q set-batch person_use=null
pu_pass
check "DS-1062 AC3 the pass says the baseline is a formula and names desk-env machine calibrate" \
  'echo "$out" | grep -qF "person in use: person-baseline-gb and person-baseline-cpu are unset, so the baseline" && echo "$out" | grep -qF "not measured: desk-env machine calibrate measures it" && [ "$(bfield person_baseline_told)" != null ]'
pu_pass
check "DS-1062 AC3 and says it once: the next pass does not" '! echo "$out" | grep -qF "desk-env machine calibrate"'
q set PB-1 state=done session_id=null
# DS-1504: light use with memory to spare loses no worker the computer still fits: of 64 GB less the
# 1 GB baseline, the IDE's 3 GB over it leaves room for all 8 of the repo's cap, so the batch's 3 start,
# not the floor's 1; and the record follows a floor changed mid-episode.
pl_machine(){ printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `person-use` | `on` | test |\n| `memory-gb` | `64` | test |\n| `cpu-cores` | `16` | test |\n| `person-baseline-gb` | `1` | test |\n| `person-baseline-cpu` | `1` | test |\n| `person-use-floor` | `%s` | test |\n' "$1" > "$T/machine-pu.md"; }
pl_machine 1; echo 30 > "$T/idle-pu.txt"; printf '  100     1 4194304 10.0 /Applications/IDE.app/ide\n' > "$T/ps-pu.out"
for k in PL-1 PL-2 PL-3; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
q set-batch person_use=null; pu_pass
check "DS-1504 AC1 AC4 light use with memory to spare: all three start, not the floor's one, and the line gives the figures" \
  '[ $(( $(spawns_of PL-1) + $(spawns_of PL-2) + $(spawns_of PL-3) )) = 3 ] && echo "$out" | grep -qF "you'"'"'re using this computer: local cap 8 — keyboard or mouse input 30 s ago" && echo "$out" | grep -qF "this computer fits 8 of its 8 worker(s) beside your use (3 GB of use" && [ "$(bfield person_use.fit)" = 8 ]'
pl_machine 2; pu_pass
check "DS-1504 AC5 person-use-floor changed mid-episode is written to the record desk-q reads" '[ "$(bfield person_use.floor)" = 2 ] && [ "$(bfield person_use.on)" = true ]'
for k in PL-1 PL-2 PL-3; do q set "$k" state=done session_id=null; done
# With a machine cap the floor is the computer's: under heavy use (the IDE holds all 16 GB, so nothing
# fits) the sibling batch's running X-9 holds one of the floor's 2, so this batch starts one, not two.
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `person-use` | `on` | test |\n| `autopilot-concurrency` | `8 / 8` | test |\n| `memory-gb` | `16` | test |\n| `cpu-cores` | `16` | test |\n| `person-baseline-gb` | `1` | test |\n| `person-baseline-cpu` | `1` | test |\n| `person-use-floor` | `2` | test |\n' > "$T/machine-pu.md"
printf '  100     1 16777216 10.0 /Applications/IDE.app/ide\n' > "$T/ps-pu.out"
for k in PK-1 PK-2 PK-3; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
q set-batch person_use=null; pu_pass
check "DS-1504 AC1 with a machine cap the floors of two batches do not add up: the sibling's running worker holds one of the floor's 2" \
  '[ "$(x1field X-9 state)" = "\"running\"" ] && [ $(( $(spawns_of PK-1) + $(spawns_of PK-2) + $(spawns_of PK-3) )) = 1 ] && [ "$(bfield person_use.fit)" = 0 ]'
for k in PK-1 PK-2 PK-3; do q set "$k" state=done session_id=null; done
export DESK_QUEUE="$pu_prev"
rm -f "$T/ps.out" "$T/lsof.out"
rm "$T/desk/bin/queue.mjs"; ln -s "$B/queue.mjs" "$T/desk/bin/queue.mjs"

# ---- DS-757: a pass records its queue changes in one write, one version higher; a spawn's running
# write is in the file before its worker starts. The stub spawn-worker.sh notes what the queue says then.
export DESK_QUEUE="$T/queue-vw.json" DESK_AUTOPILOT_STATE="$T/state-vw"; mkdir -p "$T/state-vw/logs"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1 \$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]].state)' "\$DESK_QUEUE" "\$1")" >> "$T/vw-spawns"; echo "[spawn] ticket=\$1"
EOF
: > "$T/vw-spawns"
q init vw
for k in VW-1 VW-2; do q add "$k"; q set "$k" state=running lane=A "branch=fix/$k" session_id=live-1 stage=1/9; done
say "AUTOPILOT_STAGE: 2/9 understand" > "$T/state-vw/logs/VW-1.log"; say "AUTOPILOT_STAGE: 3/9 implement" > "$T/state-vw/logs/VW-2.log"
v=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$DESK_QUEUE")
out=$(node "$B/pass.mjs" 2>&1)
check "DS-757 AC1 a pass that changes several tickets records them in one write, one version higher" \
  '[ "$(field VW-1 stage)" = "\"2/9\"" ] && [ "$(field VW-2 stage)" = "\"3/9\"" ] && [ "$(bfield version)" = "$((v + 1))" ] && [ "$(bfield pass.at)" != null ]'
q set VW-1 state=done session_id=null; q set VW-2 state=done session_id=null
q add VW-3; q set VW-3 state=triaged lane=A branch=fix/VW-3
out=$(node "$B/pass.mjs" 2>&1)
check "DS-757 AC4 a spawn's running write is in the queue file before its worker starts" 'grep -qx "VW-3 running" "$T/vw-spawns" && echo "$out" | grep -q "spawned: VW-3"'

# ---- A pass holds a ticket whose kept worktree is in use, and spawns it once that clears.
# W-1's worktree is another process's working directory. W-2 and W-3 are fix tries: W-2's worktree
# has an uncommitted change, W-3's branch a commit origin does not have. W-4 is a fix try with only an
# untracked file, which setup-worktree.sh can leave itself: it spawns.
export DESK_QUEUE="$T/queue-wb.json" DESK_AUTOPILOT_STATE="$T/state-wb"; mkdir -p "$T/state-wb/logs" "$T/wt/W-1/src"; : > "$T/wb-spawns"
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1" >> "$T/wb-spawns"; echo "[spawn] ticket=\$1"
EOF
git init -q --bare "$T/wb-origin.git"
for k in 2 3 4; do
  git clone -q "$T/wb-origin.git" "$T/wt/W-$k" 2>/dev/null; git -C "$T/wt/W-$k" checkout -q -b "fix/W-$k"
  echo a > "$T/wt/W-$k/a.txt"; git -C "$T/wt/W-$k" add a.txt; git -C "$T/wt/W-$k" commit -q -m a; git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
done
echo b >> "$T/wt/W-2/a.txt"; git -C "$T/wt/W-3" commit -q --allow-empty -m "not pushed"; : > "$T/wt/W-4/settings.local.json.desk-disabled"
printf 'p4242\ncclaude\nfcwd\nn%s/wt/W-1/src\n' "$T" > "$T/lsof.out"
q init wb; q set-batch concurrency=4
q add W-1; q set W-1 state=triaged lane=A branch=fix/W-1
for k in 2 3 4; do q add "W-$k"; q set "W-$k" state=triaged lane=A "branch=fix/W-$k" 'fix={"try":1,"of":2,"pr":5'"$k"',"kind":"review","what":"a P1 review finding"}'; done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-348 AC1 a worktree another process works in is held, naming the pid" \
  '[ "$(field W-1 state)" = "\"triaged\"" ] && ! grep -qx W-1 "$T/wb-spawns" && echo "$out" | grep -qF "W-1: WORKTREE IN USE — its worktree $T/wt/W-1 is the working directory of pid 4242 (claude), which the pass did not start"'
check "DS-348 AC2 a fix try whose worktree has an uncommitted change is held, saying so" \
  '[ "$(field W-2 state)" = "\"triaged\"" ] && ! grep -qx W-2 "$T/wb-spawns" && echo "$out" | grep -qF "W-2: WORKTREE IN USE — its worktree $T/wt/W-2 has uncommitted changes (a.txt)"'
check "DS-348 AC2 a fix try whose branch is ahead of origin is held, saying so" \
  '[ "$(field W-3 state)" = "\"triaged\"" ] && ! grep -qx W-3 "$T/wb-spawns" && echo "$out" | grep -qF "W-3: WORKTREE IN USE — its branch fix/W-3 is 1 commit(s) ahead of origin/fix/W-3, not pushed"'
check "DS-348 an untracked file alone does not hold a fix try" '[ "$(field W-4 state)" = "\"running\"" ] && grep -qx W-4 "$T/wb-spawns"'
check "a held worktree is kept on its ticket, with why, so desk-q and needs-you show it as needing you" \
  'field W-2 worktree_busy.why | grep -qF "its worktree $T/wt/W-2 has uncommitted changes (a.txt)" && field W-1 worktree_busy.why | grep -qF "pid 4242" && field W-3 worktree_busy.why | grep -qF "its branch fix/W-3 is 1 commit(s) ahead of origin/fix/W-3, not pushed" && [ "$(field W-4 worktree_busy)" = null ]'
# desk-q's own rule, read from a script file: desk-q.mjs takes an -e script's arguments for its own.
cat > "$T/shown.mjs" <<'EOF'
const { shownState } = await import(process.argv[2]);
const { readFileSync } = await import('node:fs');
const q = JSON.parse(readFileSync(process.argv[3], 'utf8'));
console.log(shownState(q, q.tickets[process.argv[4]]));
EOF
shown(){ node "$T/shown.mjs" "$B/desk-q.mjs" "$DESK_QUEUE" "$1"; }
check "desk-q groups it as needing you, not ready" '[ "$(shown W-2)" = needs ] && [ "$(shown W-3)" = needs ]'
: > "$T/lsof.out"; git -C "$T/wt/W-2" checkout -q -- a.txt; git -C "$T/wt/W-3" push -q origin fix/W-3 2>/dev/null
# The repo's shared cap leaves this batch one slot a pass here: each spawned worker is finished before the next.
held=""; left=""; stale=""
for k in 1 2 3; do
  for w in W-1 W-2 W-3 W-4; do [ "$(field "$w" state)" = "\"running\"" ] && q set "$w" state=done session_id=null; done
  out=$(node "$B/pass.mjs" 2>&1); echo "$out" | grep -q "WORKTREE IN USE" && held=yes
  # The first pass spawns one of them: the record is dropped from the others, still triaged, because
  # their worktrees are clean now, and they read as ready again.
  if [ "$k" = 1 ]; then
    stale=""
    for w in W-1 W-2 W-3; do
      [ "$(field "$w" state)" = "\"triaged\"" ] || continue
      [ "$(field "$w" worktree_busy)" = null ] && [ "$(shown "$w")" = ready ] || stale="$stale $w"
      left=yes
    done
  fi
done
check "a pass drops the record from a ticket still triaged once its worktree is clean, and it reads as ready" '[ -n "${left:-}" ] && [ -z "$stale" ]'
check "DS-348 AC3 once each cause clears, the next pass spawns the worker" \
  '[ "$(grep -cxE "W-[123]" "$T/wb-spawns")" = 3 ] && [ -z "$held" ]'
check "and the record is dropped from each ticket once its worktree is clean" \
  '[ "$(field W-1 worktree_busy)$(field W-2 worktree_busy)$(field W-3 worktree_busy)" = nullnullnull ]'

# ---- DS-1686: a fix try whose only unpushed commit is a merge of the base holds nothing of its own: the
# pass drops the merge (its branch back to origin's) and spawns it, where W-3's own commit held it.
for w in W-1 W-2 W-3 W-4; do q set "$w" state=done session_id=null; done
: > "$T/wb-spawns"
git clone -q "$T/wb-origin.git" "$T/wt/W-5" 2>/dev/null
w5(){ git -C "$T/wt/W-5" "$@"; }
w5 checkout -q -b main; echo a > "$T/wt/W-5/a.txt"; w5 add a.txt; w5 commit -q -m a; w5 push -q origin main 2>/dev/null
w5 checkout -q -b fix/W-5; w5 commit -q --allow-empty -m fix; w5 push -q origin fix/W-5 2>/dev/null
w5 checkout -q main; w5 commit -q --allow-empty -m "main moves on"; w5 push -q origin main 2>/dev/null
w5 checkout -q fix/W-5; w5 merge -q --no-edit main; w5 fetch -q origin
pushed5=$(w5 rev-parse origin/fix/W-5)
merged5=$(w5 rev-parse HEAD)
# A review try merges no base: its worktree's unpushed merge is kept and held for the person.
q add W-5; q set W-5 state=triaged lane=A branch=fix/W-5 'fix={"try":1,"of":2,"pr":55,"kind":"review","what":"a P1 review finding"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1686 a review try whose only unpushed commit is a base merge is still held: only a sync try drops it" \
  '[ "$(field W-5 state)" != "\"running\"" ] && ! grep -qx W-5 "$T/wb-spawns" && [ "$(w5 rev-parse HEAD)" = "$merged5" ] && echo "$out" | grep -q "W-5: WORKTREE IN USE" && ! echo "$out" | grep -qF "W-5: dropped"'
q set W-5 worktree_busy=null 'fix={"kind":"sync","try":1,"of":2,"pr":55,"head":"x","what":"behind main"}' 'base_sync={"head":"x","next":true}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1686 AC1 a sync try whose only unpushed commit is a base merge is not held: the merge is dropped and it spawns" \
  '[ "$(field W-5 state)" = "\"running\"" ] && grep -qx W-5 "$T/wb-spawns" && [ "$(w5 rev-parse HEAD)" = "$pushed5" ] && [ "$(field W-5 worktree_busy)" = null ] && echo "$out" | grep -qF "W-5: dropped fix/W-5'"'"'s unpushed merge(s) of main (" && ! echo "$out" | grep -q "W-5: WORKTREE IN USE"'
q set W-5 state=done session_id=null
# DS-1686 AC2, a whole pass: the slots are full (W-7's live worker in the one slot) and the sync try of the
# PR next to merge, asked an hour ago, is held by its worktree's uncommitted change, which no pass drops.
# The stall line the pass prints names the worktree as the cause, not W-7 in the slot.
git clone -q "$T/wb-origin.git" "$T/wt/W-6" 2>/dev/null
git -C "$T/wt/W-6" checkout -q -b fix/W-6; echo a > "$T/wt/W-6/a.txt"; git -C "$T/wt/W-6" add a.txt; git -C "$T/wt/W-6" commit -q -m a
git -C "$T/wt/W-6" push -q origin fix/W-6 2>/dev/null; echo b >> "$T/wt/W-6/a.txt"
asked6=$(node -e 'console.log(new Date(Date.now() - 3600e3).toISOString())')
q set-batch concurrency=1
q add W-7; q set W-7 state=running lane=A branch=fix/W-7 session_id=live-1 stage=3/9
q add W-6; q set W-6 state=triaged lane=A branch=fix/W-6 'fix={"kind":"sync","format":true,"try":1,"of":2,"pr":56,"head":"y","what":"behind main"}' "base_sync={\"head\":\"y\",\"next\":true,\"at\":\"$asked6\"}"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1686 AC2 a whole pass with the slots full names a sync try's busy worktree as the cause of its wait, and not the tickets in the slots" \
  '[ "$(field W-6 state)" = "\"triaged\"" ] && ! grep -qx W-6 "$T/wb-spawns" && echo "$out" | grep -qF "merge stall: PR #56 (W-6) is next to merge, and its sync try has waited 60 minutes to start: its worktree is in use (its worktree $T/wt/W-6 has uncommitted changes (a.txt))" && ! echo "$out" | grep -E "merge stall: PR #56 " | grep -qE "W-7|hold the slots|takes the next one free"'
q set W-6 state=done worktree_busy=null; q set W-7 state=done session_id=null; q set-batch concurrency=4

# ---- DS-744: a Desk conversation whose child runs in a ticket's worktree (desk-ui's registry) holds that
# ticket's spawn until it ends. CV-1's child is this shell, alive; CV-2's has exited.
for w in W-1 W-2 W-3 W-4; do q set "$w" state=done session_id=null; done
mkdir -p "$T/wt/CV-1" "$T/wt/CV-2" "$HOME/.desk-autopilot/ui"; : > "$T/wb-spawns"
sh -c 'exit 0' & gone=$!; wait "$gone"
talks(){ printf '{"v":1,"items":[{"id":"c1","ticket":"CV-1","state":"%s","cwd":"%s/wt/CV-1","pid":%s},{"id":"c2","ticket":"CV-2","state":"waiting","cwd":"%s/wt/CV-2","pid":%s}]}\n' "$1" "$T" "$$" "$T" "$gone" > "$HOME/.desk-autopilot/ui/sessions.json"; }
for k in CV-1 CV-2; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
talks waiting
out=$(node "$B/pass.mjs" 2>&1)
check "DS-744 AC1 a conversation running in a ticket's worktree holds its spawn" \
  '[ "$(field CV-1 state)" = "\"triaged\"" ] && ! grep -qx CV-1 "$T/wb-spawns" && echo "$out" | grep -qF "CV-1: WORKTREE IN USE — a conversation in Desk holds its worktree $T/wt/CV-1 (pid $$), so no worker was spawned"'
check "DS-744 AC3 a claim whose conversation's process is gone holds nothing" '[ "$(field CV-2 state)" = "\"running\"" ] && grep -qx CV-2 "$T/wb-spawns"'
cat > "$T/busy-text.mjs" <<'EOF'
const M = await import(process.argv[2]);
const { readFileSync } = await import('node:fs');
const q = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const t = q.tickets[process.argv[4]];
console.log(`${M.shownState(q, t)}|${M.worktreeBusyText(M.worktreeBusy(t))}`);
EOF
check "DS-744 AC5 desk-q shows that a conversation in Desk holds its worktree" \
  '[ "$(node "$T/busy-text.mjs" "$B/desk-q.mjs" "$DESK_QUEUE" CV-1)" = "needs|a conversation in Desk holds its worktree $T/wt/CV-1 (pid $$) · its worker starts once that conversation ends" ]'
talks ended; q set CV-2 state=done session_id=null
out=$(node "$B/pass.mjs" 2>&1)
check "DS-744 AC2 once the conversation has ended, the next pass spawns the worker and drops the hold" \
  '[ "$(field CV-1 state)" = "\"running\"" ] && grep -qx CV-1 "$T/wb-spawns" && [ "$(field CV-1 worktree_busy)" = null ]'
for k in CV-1 CV-2; do q set "$k" state=done session_id=null; done
rm -f "$HOME/.desk-autopilot/ui/sessions.json"
# CV-3's worktree is left half set up, which setup removes if it fails again, and its claim lock is held
# (by this shell, as desk-ui would while it puts a conversation there): setup does not run, and it waits.
mkdir -p "$T/wt/CV-3"; : > "$T/wt/CV-3/.desk-setup-incomplete"; : > "$T/setup-ran"
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
echo "\$2" >> "$T/setup-ran"; mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
CV3_LOCK=$(node --input-type=module -e "import { claimLock } from '$B/desk-ui-sessions.mjs'; console.log(claimLock(process.env.HOME, process.argv[1]))" "$T/wt/CV-3")
mkdir -p "$CV3_LOCK"; echo "$$" > "$CV3_LOCK/pid"
q add CV-3; q set CV-3 state=triaged lane=A branch=fix/CV-3
out=$(node "$B/pass.mjs" 2>&1)
check "DS-744 a half-set-up worktree whose claim lock is held is not set up again, and its ticket waits" \
  '[ "$(field CV-3 state)" = "\"triaged\"" ] && ! grep -qx CV-3 "$T/setup-ran" && [ -f "$T/wt/CV-3/.desk-setup-incomplete" ] && echo "$out" | grep -qF "CV-3: WORKTREE IN USE — a conversation in Desk holds its worktree $T/wt/CV-3, or may: its claim lock is held"'
rm -rf "$CV3_LOCK"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-744 once the claim lock is free, the next pass sets it up and spawns its worker" \
  '[ "$(field CV-3 state)" = "\"running\"" ] && grep -qx CV-3 "$T/setup-ran" && grep -qx CV-3 "$T/wb-spawns"'
q set CV-3 state=done session_id=null
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF

# W-5 is a fix try on its open PR whose worker was killed mid-edit, leaving an uncommitted change: its
# own session is resumed, not held. W-6 is a fix try requeued for a fresh worker, with an uncommitted change no worker
# of its own is resuming: still held.
for w in W-1 W-2 W-3 W-4; do q set "$w" state=done; done
: > "$T/wb-spawns"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; exit 0; fi
echo "\$1 \$3 resume=\${AUTOPILOT_RESUME:+yes}" >> "$T/wb-spawns"; echo "[spawn] ticket=\$1"
EOF
for k in 5 6; do
  git clone -q "$T/wb-origin.git" "$T/wt/W-$k" 2>/dev/null; git -C "$T/wt/W-$k" checkout -q -b "fix/W-$k"
  echo a > "$T/wt/W-$k/a.txt"; git -C "$T/wt/W-$k" add a.txt; git -C "$T/wt/W-$k" commit -q -m a; git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
  echo b >> "$T/wt/W-$k/a.txt"; q add "W-$k"
done
q set W-5 state=running lane=A branch=fix/W-5 "worktree=$T/wt/W-5" session_id=sess-w5 port=47760 stage=4/9 'fix={"try":1,"of":2,"pr":55,"kind":"review","what":"a P1 review finding"}'
say "AUTOPILOT_STAGE: 4/9 verify" > "$T/state-wb/logs/W-5.log"; touch -t 202601010000 "$T/state-wb/logs/W-5.log"
q set W-6 state=triaged lane=A branch=fix/W-6 'fix={"try":1,"of":2,"pr":56,"kind":"review","what":"a P1 review finding"}'
printf '#!/bin/sh\ncase "$*" in *"--head fix/W-5"*) echo 55 ;; esac\n' > "$T/stub/gh"
out=$(node "$B/pass.mjs" 2>&1)
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
check "DS-388 AC3 a fix try whose own worker was killed with its worktree dirty is not held, and that session resumes" \
  'grep -qx "W-5 sess-w5 resume=yes" "$T/wb-spawns" && [ "$(field W-5 state)" = "\"running\"" ] && [ "$(field W-5 worktree_busy)" = null ] && ! echo "$out" | grep -q "W-5: WORKTREE IN USE" && echo "$out" | grep -q "W-5 resumed after it was killed" && ! echo "$out" | grep -q "W-5: PR #55"'
check "DS-388 AC4 a fix try whose worktree holds changes no worker of its own is resuming is still held" \
  '[ "$(field W-6 state)" = "\"triaged\"" ] && ! grep -q "^W-6 " "$T/wb-spawns" && echo "$out" | grep -qF "W-6: WORKTREE IN USE — its worktree $T/wt/W-6 has uncommitted changes (a.txt)" && [ "$(field W-6 resume)" = null ]'
# DS-551 AC3: a fix try stopped for a planned reboot with a verified commit not pushed resumes its own
# session after the restart, never held as WORKTREE IN USE.
q set W-5 state=done; q set W-6 state=done
git clone -q "$T/wb-origin.git" "$T/wt/W-8" 2>/dev/null; git -C "$T/wt/W-8" checkout -q -b fix/W-8
echo a > "$T/wt/W-8/a.txt"; git -C "$T/wt/W-8" add a.txt; git -C "$T/wt/W-8" commit -q -m a; git -C "$T/wt/W-8" push -q origin fix/W-8 2>/dev/null
git -C "$T/wt/W-8" commit -q --allow-empty -m "verified, not pushed"; q add W-8
q set W-8 state=running lane=A branch=fix/W-8 "worktree=$T/wt/W-8" session_id=sess-w8 port=47761 stage=7/9 'fix={"try":1,"of":2,"pr":58,"kind":"review","what":"a P1 review finding"}'
{ say "AUTOPILOT_STAGE: 7/9 pr" "AUTOPILOT_REBOOT: voicepa-83 asked at 07:31Z"; result_event; } > "$T/state-wb/logs/W-8.log"
out=$(DESK_BOOT_TIME=$(( $(date +%s) + 60 )) node "$B/pass.mjs" 2>&1)
check "DS-551 AC3 a reboot stop with unpushed commits resumes its own session, not held as worktree in use" \
  'grep -qx "W-8 sess-w8 resume=yes" "$T/wb-spawns" && ! echo "$out" | grep -q "W-8: WORKTREE IN USE" && [ "$(field W-8 worktree_busy)" = null ] && [ "$(field W-8 park)" = null ]'
q set W-8 state=done

# W-7 parked with a commit origin lacks, on a branch origin has never seen; the note goes once it is pushed.
git clone -q "$T/wb-origin.git" "$T/wt/W-7" 2>/dev/null; git -C "$T/wt/W-7" checkout -q -b fix/W-7
git -C "$T/wt/W-7" commit -q --allow-empty -m "not pushed"
q add W-7; q set W-7 lane=A branch=fix/W-7 "worktree=$T/wt/W-7"; q park W-7 "git push was refused: remote rejected"
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-497 a pass keeps what a parked ticket's worktree holds that origin does not on its park" \
  '[ "$(field W-7 park.unpushed)" = "\"its worktree $T/wt/W-7 has 1 commit(s) not on origin\"" ]'
git -C "$T/wt/W-7" push -q origin fix/W-7 2>/dev/null
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-497 and drops it once they are pushed" '[ "$(field W-7 park.unpushed)" = null ] && [ "$(field W-7 state)" = "\"parked\"" ]'

# Commits up to the head the ticket's own last worker left are pushed by the fix try's pass,
# not held. W-9's worker parks with a commit it did not push, and the pass records that head.
wb_clone(){ git clone -q "$T/wb-origin.git" "$T/wt/$1" 2>/dev/null; git -C "$T/wt/$1" checkout -q -b "fix/$1"
  echo a > "$T/wt/$1/a.txt"; git -C "$T/wt/$1" add a.txt; git -C "$T/wt/$1" commit -q -m a; git -C "$T/wt/$1" push -q origin "fix/$1" 2>/dev/null; }
wb_fix(){ q set "$1" state=triaged park=null lane=A "branch=fix/$1" 'fix={"try":1,"of":2,"pr":6'"${1#W-}"',"kind":"review","what":"a P1 review finding"}'; }
wb_clone W-9; git -C "$T/wt/W-9" commit -q --allow-empty -m "merge of main, not pushed"; W9_HEAD=$(git -C "$T/wt/W-9" rev-parse HEAD)
q add W-9; q set W-9 state=running lane=A branch=fix/W-9 "worktree=$T/wt/W-9" session_id=sess-w9 port=47762 stage=7/9
{ say "AUTOPILOT_STAGE: 7/9 pr" "AUTOPILOT_PARK: which colour should the widget be?"; result_event; } > "$T/state-wb/logs/W-9.log"
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-606 a pass that finds a worker exited records the head its worktree was left at" \
  '[ "$(field W-9 state)" = "\"parked\"" ] && [ "$(field W-9 worker_head.sha)" = "\"$W9_HEAD\"" ]'
# W-11 is ahead with a head no worker of its own left; W-12's push is refused by origin; W-13 has an
# uncommitted change on its last worker's head. W-10's origin ref is stale, its head already pushed.
for k in 11 12 13 14 15 16 17 18 19 20; do wb_clone "W-$k"; q add "W-$k"; done
q set W-11 "worker_head={\"sha\":\"$(git -C "$T/wt/W-11" rev-parse HEAD)\"}"; git -C "$T/wt/W-11" commit -q --allow-empty -m "by hand"
git -C "$T/wt/W-12" commit -q --allow-empty -m "worker's"; q set W-12 "worker_head={\"sha\":\"$(git -C "$T/wt/W-12" rev-parse HEAD)\"}"
q set W-13 "worker_head={\"sha\":\"$(git -C "$T/wt/W-13" rev-parse HEAD)\"}"; echo b >> "$T/wt/W-13/a.txt"
wb_clone W-10; git -C "$T/wt/W-10" commit -q --allow-empty -m b; git -C "$T/wt/W-10" push -q origin fix/W-10 2>/dev/null
git -C "$T/wt/W-10" update-ref refs/remotes/origin/fix/W-10 HEAD~1; q add W-10
# W-14's and W-15's last worker rebased its branch: origin has c, the head has its own d before it. W-14's
# head holds c again by its patch; W-15's dropped it. W-16's holds c, but origin also merged a side branch
# (m) after it, a merge git cherry never lists.
for k in 14 15 16; do
  echo c > "$T/wt/W-$k/c.txt"; git -C "$T/wt/W-$k" add c.txt; git -C "$T/wt/W-$k" commit -q -m c
  base=$(git -C "$T/wt/W-$k" rev-parse HEAD); C=$base
  if [ "$k" = 16 ]; then
    git -C "$T/wt/W-$k" checkout -q -b side HEAD~1; echo m > "$T/wt/W-$k/m.txt"; git -C "$T/wt/W-$k" add m.txt; git -C "$T/wt/W-$k" commit -q -m m
    git -C "$T/wt/W-$k" checkout -q "fix/W-$k"; git -C "$T/wt/W-$k" merge -q --no-ff --no-edit side; git -C "$T/wt/W-$k" branch -q -D side
  fi
  git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
  git -C "$T/wt/W-$k" reset -q --hard "$base~1"
  echo d > "$T/wt/W-$k/d.txt"; git -C "$T/wt/W-$k" add d.txt; git -C "$T/wt/W-$k" commit -q -m d
  [ "$k" != 15 ] && git -C "$T/wt/W-$k" cherry-pick "$C" >/dev/null
  q set "W-$k" "worker_head={\"sha\":\"$(git -C "$T/wt/W-$k" rev-parse HEAD)\"}"
done
# W-17's worker folded its fix into origin's c with an amend, so c's patch changed; W-18's re-made c by
# hand after a reset, with its fix in another file, so the head still holds c's change. W-19's rebased c,
# then reset away from it and committed e: c is in neither its head nor its tree. W-20's c was amended on
# origin by someone else, author, date and subject kept, after the worker pushed it.
for k in 17 18 19 20; do
  echo c > "$T/wt/W-$k/c.txt"; git -C "$T/wt/W-$k" add c.txt; git -C "$T/wt/W-$k" commit -q -m c
  git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
done
echo fix >> "$T/wt/W-17/c.txt"; git -C "$T/wt/W-17" commit -q -a --amend --no-edit
git -C "$T/wt/W-18" reset -q --hard HEAD~1; echo c > "$T/wt/W-18/c.txt"; echo fix > "$T/wt/W-18/e.txt"
git -C "$T/wt/W-18" add c.txt e.txt; git -C "$T/wt/W-18" commit -q -m "c, with its fix"
git -C "$T/wt/W-19" commit -q --amend --no-edit --date=now; git -C "$T/wt/W-19" reset -q --hard HEAD~1
echo e > "$T/wt/W-19/e.txt"; git -C "$T/wt/W-19" add e.txt; git -C "$T/wt/W-19" commit -q -m e
W19_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-19)
git clone -q -b fix/W-20 "$T/wb-origin.git" "$T/other-W-20"; echo humanfix >> "$T/other-W-20/c.txt"
git -C "$T/other-W-20" commit -q -a --amend --no-edit; git -C "$T/other-W-20" push -q -f origin fix/W-20 2>/dev/null
echo w > "$T/wt/W-20/w.txt"; git -C "$T/wt/W-20" add w.txt; git -C "$T/wt/W-20" commit -q -m w
W20_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-20)
for k in 17 18 19 20; do q set "W-$k" "worker_head={\"sha\":\"$(git -C "$T/wt/W-$k" rev-parse HEAD)\"}"; done
W17_HEAD=$(git -C "$T/wt/W-17" rev-parse HEAD); W18_HEAD=$(git -C "$T/wt/W-18" rev-parse HEAD)
W14_HEAD=$(git -C "$T/wt/W-14" rev-parse HEAD); W15_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-15)
W16_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-16)
for k in 11 12 13 14 15 16 17 18 19 20 9; do wb_fix "W-$k"; done
printf '#!/bin/sh\nwhile read o n r; do [ "$r" = refs/heads/fix/W-12 ] && { echo "W-12 is protected" >&2; exit 1; }; done; exit 0\n' > "$T/wb-origin.git/hooks/pre-receive"
chmod +x "$T/wb-origin.git/hooks/pre-receive"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-606 with config §3 git-push not yes, its last worker's commits are held, naming the row" \
  '[ "$(field W-9 state)" = "\"triaged\"" ] && ! grep -q "^W-9 " "$T/wb-spawns" && echo "$out" | grep -qF "W-9: WORKTREE IN USE — its branch fix/W-9 is 1 commit(s) ahead of origin/fix/W-9, not pushed: they are its last worker'"'"'s, but config §3 git-push is"'
check "uncommitted changes on its last worker's head are its interrupted worker's: its fix try spawns over them, naming them" \
  '[ "$(field W-13 state)" = "\"running\"" ] && grep -q "^W-13 " "$T/wb-spawns" && [ "$(field W-13 fix.left_dirty)" = "[\"a.txt\"]" ] && ! echo "$out" | grep -q "W-13: WORKTREE IN USE"'
q set W-13 state=done
node -e 'const f = process.argv[1], fs = require("fs"); fs.writeFileSync(process.argv[2], fs.readFileSync(f, "utf8").replace(/^(\| `autopilot-workers` .*\n)/m, "$1| `git-push` | Push | `yes` | `yes` |\n"))' "$T/config.md" "$T/config-gp.md"
out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "DS-606 AC1 a fix try ahead of origin at its last worker's head is pushed, and its worker spawns" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-9)" = "$W9_HEAD" ] && grep -q "^W-9 " "$T/wb-spawns" && [ "$(field W-9 state)" = "\"running\"" ] && [ "$(field W-9 worktree_busy)" = null ] && ! echo "$out" | grep -q "W-9: WORKTREE IN USE"'
check "DS-606 AC3 a fix try ahead with a head no worker of its own left is held, as before" \
  '[ "$(field W-11 state)" = "\"triaged\"" ] && ! grep -q "^W-11 " "$T/wb-spawns" && echo "$out" | grep -qF "W-11: WORKTREE IN USE — its branch fix/W-11 is 1 commit(s) ahead of origin/fix/W-11, not pushed, so no worker was spawned. The next pass looks again"'
check "DS-606 AC4 a refused push of its last worker's head holds it, quoting the push's error" \
  '[ "$(field W-12 state)" = "\"triaged\"" ] && ! grep -q "^W-12 " "$T/wb-spawns" && field W-12 worktree_busy.why | grep -qF "its branch fix/W-12 is 1 commit(s) ahead of origin/fix/W-12, not pushed: they are its last worker'"'"'s, and the pass'"'"'s git push origin fix/W-12 was refused (" && field W-12 worktree_busy.why | grep -qF "W-12 is protected"'
check "a branch its last worker rebased is pushed with a lease on origin's tip when origin's commits are in it by their patch" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-14)" = "$W14_HEAD" ] && grep -q "^W-14 " "$T/wb-spawns" && echo "$out" | grep -qF "W-14: pushed fix/W-14 to ${W14_HEAD:0:9}, the head its last worker rebased it to, with --force-with-lease=fix/W-14:"'
q set W-14 state=done; out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "one that dropped a commit origin has is not overwritten: held, naming the exact lease push" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-15)" = "$W15_ORIGIN" ] && ! grep -q "^W-15 " "$T/wb-spawns" && field W-15 worktree_busy.why | grep -qF "but origin/fix/W-15 has 1 commit(s) the head does not hold by their patch, so the pass does not overwrite them. Check them, then push with git push --force-with-lease=fix/W-15:$W15_ORIGIN origin fix/W-15"'
check "nor one whose origin holds a merge git cherry cannot compare: held, naming it" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-16)" = "$W16_ORIGIN" ] && ! grep -q "^W-16 " "$T/wb-spawns" && field W-16 worktree_busy.why | grep -qF "but origin/fix/W-16 has 1 merge commit(s) the head does not hold, whose resolutions git cherry cannot compare, so the pass does not overwrite them"'
check "a branch whose worker amended its fix into origin's commit is lease-pushed: the commit keeps its author, date and subject" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-17)" = "$W17_HEAD" ] && echo "$out" | grep -qF "W-17: pushed fix/W-17 to ${W17_HEAD:0:9}" && echo "$out" | grep -qF "each is rewritten in it: a commit there keeps its author, author date and subject"'
q set W-17 state=done; out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "and one whose head holds origin's change by its tree, after a reset, is lease-pushed" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-18)" = "$W18_HEAD" ] && echo "$out" | grep -qF "W-18: pushed fix/W-18 to ${W18_HEAD:0:9}" && echo "$out" | grep -qF "the head holds their change"'
q set W-18 state=done; out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "one rewritten, then reset away from origin's commit, is not overwritten: held" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-19)" = "$W19_ORIGIN" ] && field W-19 worktree_busy.why | grep -qF "but origin/fix/W-19 has 1 commit(s) the head does not hold by their patch"'
check "nor one whose commit someone amended on origin, author, date and subject kept: held" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-20)" = "$W20_ORIGIN" ] && field W-20 worktree_busy.why | grep -qF "but origin/fix/W-20 has 1 commit(s) the head does not hold by their patch"'
# DS-1428: W-25's, W-26's and W-27's origin branch merged its base (x) in; its last worker then rebased
# onto that base and committed d, so origin's merge is the one commit the head lacks. W-25's and W-27's
# merge is automatic; W-26's carries an edit of its own, as a hand resolution does, which its head also
# holds, so only the remerge-diff tells them apart. W-27's pass runs a git with no --remerge-diff.
for k in 25 26 27; do
  wb_clone "W-$k"; q add "W-$k"
  git -C "$T/wt/W-$k" checkout -q -b "base-W-$k"; echo x > "$T/wt/W-$k/x.txt"; git -C "$T/wt/W-$k" add x.txt; git -C "$T/wt/W-$k" commit -q -m x
  git -C "$T/wt/W-$k" checkout -q "fix/W-$k"
  if [ "$k" = 26 ]; then
    git -C "$T/wt/W-$k" merge -q --no-ff --no-commit "base-W-$k" >/dev/null; echo e > "$T/wt/W-$k/e.txt"; git -C "$T/wt/W-$k" add e.txt; git -C "$T/wt/W-$k" commit -q --no-edit
  else
    git -C "$T/wt/W-$k" merge -q --no-ff --no-edit "base-W-$k"
  fi
  git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
  git -C "$T/wt/W-$k" reset -q --hard "base-W-$k"; echo d > "$T/wt/W-$k/d.txt"; git -C "$T/wt/W-$k" add d.txt; git -C "$T/wt/W-$k" commit -q -m d
  if [ "$k" = 26 ]; then echo e > "$T/wt/W-$k/e.txt"; git -C "$T/wt/W-$k" add e.txt; git -C "$T/wt/W-$k" commit -q -m e; fi
  q set "W-$k" "worker_head={\"sha\":\"$(git -C "$T/wt/W-$k" rev-parse HEAD)\"}"
done
W25_HEAD=$(git -C "$T/wt/W-25" rev-parse HEAD); W25_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-25)
W26_HEAD=$(git -C "$T/wt/W-26" rev-parse HEAD); W26_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-26)
W27_HEAD=$(git -C "$T/wt/W-27" rev-parse HEAD); W27_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-27)
# W-28's origin has p, then an automatic merge of its base; its last worker rebased p onto that base and
# then reverted it, so merging origin in would bring p back.
wb_clone W-28; q add W-28
git -C "$T/wt/W-28" checkout -q -b base-W-28; echo x > "$T/wt/W-28/x.txt"; git -C "$T/wt/W-28" add x.txt; git -C "$T/wt/W-28" commit -q -m x
git -C "$T/wt/W-28" checkout -q fix/W-28; echo p > "$T/wt/W-28/p.txt"; git -C "$T/wt/W-28" add p.txt; git -C "$T/wt/W-28" commit -q -m p
P28=$(git -C "$T/wt/W-28" rev-parse HEAD); git -C "$T/wt/W-28" merge -q --no-ff --no-edit base-W-28; git -C "$T/wt/W-28" push -q origin fix/W-28 2>/dev/null
git -C "$T/wt/W-28" reset -q --hard base-W-28; git -C "$T/wt/W-28" cherry-pick "$P28" >/dev/null; git -C "$T/wt/W-28" revert --no-edit HEAD >/dev/null
q set W-28 "worker_head={\"sha\":\"$(git -C "$T/wt/W-28" rev-parse HEAD)\"}"
W28_HEAD=$(git -C "$T/wt/W-28" rev-parse HEAD); W28_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-28)
mkdir -p "$T/old-git"; cat > "$T/old-git/git" <<EOF
#!/bin/sh
case "\$*" in *--remerge-diff*) echo "fatal: unrecognized argument: --remerge-diff" >&2; exit 128;; esac
exec "$(command -v git)" "\$@"
EOF
chmod +x "$T/old-git/git"
wb_fix W-27; out=$(PATH="$T/old-git:$PATH" DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "DS-1428 AC3 with a git that has no --remerge-diff, an origin merge the head lacks is held as before" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-27)" = "$W27_ORIGIN" ] && [ "$(git -C "$T/wt/W-27" rev-parse HEAD)" = "$W27_HEAD" ] && ! grep -q "^W-27 " "$T/wb-spawns" && field W-27 worktree_busy.why | grep -qF "but origin/fix/W-27 has 1 merge commit(s) the head does not hold, whose resolutions git cherry cannot compare, so the pass does not overwrite them"'
# W-26 and W-28 are held in a pass of their own: W-25's spawn would take the pass's one start.
q set W-27 state=done; wb_fix W-26; wb_fix W-28; DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1428 AC2 an origin merge with a hand resolution is held as before, the head untouched" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-26)" = "$W26_ORIGIN" ] && [ "$(git -C "$T/wt/W-26" rev-parse HEAD)" = "$W26_HEAD" ] && ! grep -q "^W-26 " "$T/wb-spawns" && field W-26 worktree_busy.why | grep -qF "but origin/fix/W-26 has 1 merge commit(s) the head does not hold, whose resolutions git cherry cannot compare, so the pass does not overwrite them"'
check "DS-1428 an automatic origin merge whose merge into the head would change its tree (a change its worker reverted) is held, the head untouched" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-28)" = "$W28_ORIGIN" ] && [ "$(git -C "$T/wt/W-28" rev-parse HEAD)" = "$W28_HEAD" ] && [ ! -e "$T/wt/W-28/p.txt" ] && ! grep -q "^W-28 " "$T/wb-spawns" && field W-28 worktree_busy.why | grep -qF "but origin/fix/W-28 has 1 merge commit(s) the head does not hold, whose resolutions git cherry cannot compare, so the pass does not overwrite them"'
q set W-26 state=done; q set W-28 state=done; wb_fix W-25; out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "DS-1428 AC1 origin's automatic merges are merged into the rebased head, pushed without force, and named in one line" \
  'h=$(git -C "$T/wt/W-25" rev-parse HEAD) && [ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-25)" = "$h" ] && [ "$(git -C "$T/wt/W-25" rev-parse HEAD^1 HEAD^2 | tr "\n" " ")" = "$W25_HEAD $W25_ORIGIN " ] && [ -z "$(git -C "$T/wt/W-25" diff "$W25_HEAD" HEAD)" ] && grep -q "^W-25 " "$T/wb-spawns" && [ "$(echo "$out" | grep -cF "W-25: merged origin/fix/W-25 into ${W25_HEAD:0:9}, the head its last worker rebased it to, and pushed fix/W-25 to ${h:0:9}, no force: origin'"'"'s only commits the head lacked are automatic merges, ${W25_ORIGIN:0:9}, each with an empty remerge-diff")" = 1 ]'
q set W-25 state=done
# W-21's last worker left a commit unpushed while another push's preview build holds §4 Vercel's
# preview-build slot: the pass leaves its push for a later pass, then pushes once the slot is free.
wb_clone W-21; q add W-21; git -C "$T/wt/W-21" commit -q --allow-empty -m "worker's"
q set W-21 "worker_head={\"sha\":\"$(git -C "$T/wt/W-21" rev-parse HEAD)\"}"; wb_fix W-21; W21_HEAD=$(git -C "$T/wt/W-21" rev-parse HEAD)
sed 's/^| Ticket key pattern | `T-\[0-9\]+` |$/&\n| Vercel | `acme` `web: prj_1` |/' "$T/config-gp.md" > "$T/config-gpv.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `preview-build=on` | test |\n' > "$T/machine-pv.md"
pv(){ DESK_CONFIG="$T/config-gpv.md" DESK_MACHINE="$T/machine-pv.md" DESK_LEASE_DIR="$T/leases-pv" "$@"; }
pv node "$B/desk-env-cli.mjs" lease acquire preview-build acme --ttl 600 --no-owner --label "another PR's push" >/dev/null
out=$(pv node "$B/pass.mjs" 2>&1)
check "a push the preview-build slot is taken for waits for a later pass, naming it" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-21)" != "$W21_HEAD" ] && ! grep -q "^W-21 " "$T/wb-spawns" && field W-21 worktree_busy.why | grep -qF "the pass'"'"'s push of them waits on the preview build for acme: the preview-build slot for acme is held by another PR'"'"'s push"'
rm -rf "$T/leases-pv"; out=$(pv node "$B/pass.mjs" 2>&1)
check "once the slot is free the pass pushes, keeping the slot for that push's build under its PR's or branch's label" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-21)" = "$W21_HEAD" ] && grep -q "^W-21 " "$T/wb-spawns" && jq -e "(.leases[0].label | test(\"(@fix/W-21|#[0-9]+)\$\")) and .leases[0].ttl == 1200" "$T/leases-pv/leases.json" >/dev/null'
q set W-21 state=done
# issue-1610: each last worker left c, with a trailer, pushed; c was then rewritten on origin with its
# message and author only (same tree). W-22's worker did nothing more. W-23's and W-24's branches were
# cleaned by the pass's own attribution rewrite, which recorded the rules it enforced; their next worker
# started from that clean head and rebased it under a commit d of its own (trees differ): W-23's d
# carries a trailer, W-24's does not. Real lost work, trees differing, is still lease-pushed (W-14 above).
for k in 22 23 24; do
  wb_clone "W-$k"; q add "W-$k"
  echo c > "$T/wt/W-$k/c.txt"; git -C "$T/wt/W-$k" add c.txt; git -C "$T/wt/W-$k" commit -q -m c -m 'Co-Authored-By: Claude <noreply@anthropic.com>'
  git -C "$T/wt/W-$k" push -q origin "fix/W-$k" 2>/dev/null
  git clone -q -b "fix/W-$k" "$T/wb-origin.git" "$T/other-W-$k"
  GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com git -C "$T/other-W-$k" commit -q --amend --reset-author -m c
  git -C "$T/other-W-$k" push -q -f origin "fix/W-$k" 2>/dev/null
done
# W-24's base, base-W-24, then gained m, someone else's commit with a trailer, and its worker rebased onto it.
git -C "$T/wt/W-24" fetch -q origin fix/W-24; git -C "$T/wt/W-24" reset -q --hard FETCH_HEAD~1
echo m > "$T/wt/W-24/m.txt"; git -C "$T/wt/W-24" add m.txt
GIT_AUTHOR_NAME=o GIT_AUTHOR_EMAIL=o@example.com git -C "$T/wt/W-24" commit -q -m m -m 'Co-Authored-By: Claude <noreply@anthropic.com>'
git -C "$T/wt/W-24" push -q origin HEAD:refs/heads/base-W-24 2>/dev/null
for k in 23 24; do
  git -C "$T/wt/W-$k" fetch -q origin "fix/W-$k"; [ "$k" = 23 ] && git -C "$T/wt/W-$k" reset -q --hard FETCH_HEAD~1
  echo d > "$T/wt/W-$k/d.txt"; git -C "$T/wt/W-$k" add d.txt
  trailer=(); [ "$k" = 23 ] && trailer=(-m 'Co-Authored-By: Claude <noreply@anthropic.com>')
  GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com git -C "$T/wt/W-$k" commit -q -m d ${trailer[@]+"${trailer[@]}"}
  GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com git -C "$T/wt/W-$k" cherry-pick FETCH_HEAD >/dev/null
  q set "W-$k" "pass_rewrite={\"sha\":\"$(git --git-dir="$T/wb-origin.git" rev-parse "refs/heads/fix/W-$k")\",\"branch\":\"fix/W-$k\",\"base\":\"base-W-$k\",\"author\":{\"name\":\"t\",\"email\":\"t@example.com\"},\"strip\":true}"
done
W22_HEAD=$(git -C "$T/wt/W-22" rev-parse HEAD); W22_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-22)
W23_ORIGIN=$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-23); W24_HEAD=$(git -C "$T/wt/W-24" rev-parse HEAD)
for k in 22 23 24; do q set "W-$k" "worker_head={\"sha\":\"$(git -C "$T/wt/W-$k" rev-parse HEAD)\"}"; wb_fix "W-$k"; done
out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "issue-1610 AC1 an origin head with the worker's tree is adopted as the ticket's head, not pushed over, and said" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-22)" = "$W22_ORIGIN" ] && [ "$(git -C "$T/wt/W-22" rev-parse HEAD)" = "$W22_ORIGIN" ] && [ "$(field W-22 worker_head.sha)" = "\"$W22_ORIGIN\"" ] && grep -q "^W-22 " "$T/wb-spawns" && echo "$out" | grep -qF "W-22: adopted origin'"'"'s fix/W-22 at ${W22_ORIGIN:0:9} as its head, not pushing ${W22_HEAD:0:9}"'
check "issue-1610 AC2 a push that would put back what the pass's own attribution rewrite removed is never made: held, naming it" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-23)" = "$W23_ORIGIN" ] && ! grep -q "^W-23 " "$T/wb-spawns" && field W-23 worktree_busy.why | grep -qF "a push would put back what the pass'"'"'s own attribution rewrite of fix/W-23 removed (a Co-Authored-By trailer naming Claude or Anthropic in commit"'
check "issue-1610 AC2 a worker's rebase of the pass's rewritten commits that keeps to its rules is still lease-pushed, whoever wrote its moved base" \
  '[ "$(git --git-dir="$T/wb-origin.git" rev-parse refs/heads/fix/W-24)" = "$W24_HEAD" ] && grep -q "^W-24 " "$T/wb-spawns" && echo "$out" | grep -qF "W-24: pushed fix/W-24 to ${W24_HEAD:0:9}, the head its last worker rebased it to"'
q set W-22 state=done; q set W-23 state=done; q set W-24 state=done
q set W-9 state=done; wb_fix W-10
out=$(DESK_CONFIG="$T/config-gp.md" node "$B/pass.mjs" 2>&1)
check "DS-606 AC2 a stale origin ref is fetched first, so a head already on origin is not held" \
  'grep -q "^W-10 " "$T/wb-spawns" && [ "$(field W-10 worktree_busy)" = null ] && ! echo "$out" | grep -q "W-10: WORKTREE IN USE"'
for k in 10 11 12 13 14 15 16 17 18 19 20; do q set "W-$k" state=done; done; rm -f "$T/wb-origin.git/hooks/pre-receive"

# ---- DS-397: routine recoveries the pass settles by script, with no decider and no person -----------
# D-1's branch adds nothing to main, where merged PR #88 names it. P-2 parked on a refused push with its
# PR body in its log. R-1 parked on a scope call it recommends an option for; R-2's recommendation is a
# money call, never taken.
export DESK_QUEUE="$T/queue-rc.json" DESK_AUTOPILOT_STATE="$T/state-rc"; mkdir -p "$T/state-rc/logs"
# Into the §3 table: later sections appended tables of their own after it.
spawns_rc_grants
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  *"--search"*|*"--author"*) echo 'GraphQL: API rate limit exceeded for search' >&2; exit 1 ;;
  *"--state merged "*) echo '[{"number":8,"title":"fix(x): D-10 other","headRefName":"fix/D-10"},{"number":88,"title":"fix(x): D-1 add x","headRefName":"fix/D-1-again"},{"number":89,"title":"fix(x): D-2 add x","headRefName":"fix/D-2-again"}]' ;;
  "pr create"*) echo "https://github.com/acme/widgets/pull/91" ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh"
git init -q --bare -b main "$T/rc-origin.git"
git -C "$T/repo" remote add origin "$T/rc-origin.git"; git -C "$T/repo" push -q origin main:main 2>/dev/null
git -C "$T/repo" worktree add -q -b fix/D-1 "$T/wt/D-1" main
echo x > "$T/wt/D-1/x.txt"; git -C "$T/wt/D-1" add x.txt; git -C "$T/wt/D-1" commit -q -m "fix(x): D-1 add x"
# D-2's local branch adds nothing either, but its copy on origin carries a commit the local one lacks.
git -C "$T/repo" worktree add -q -b fix/D-2 "$T/wt/D-2" main
echo x > "$T/wt/D-2/x.txt"; git -C "$T/wt/D-2" add x.txt; git -C "$T/wt/D-2" commit -q -m "fix(x): D-2 add x"
echo y > "$T/wt/D-2/y.txt"; git -C "$T/wt/D-2" add y.txt; git -C "$T/wt/D-2" commit -q -m "fix(y): D-2 add y"
git -C "$T/wt/D-2" push -q origin fix/D-2 2>/dev/null; D2_REMOTE=$(git -C "$T/wt/D-2" rev-parse HEAD)
git -C "$T/wt/D-2" reset -q --hard HEAD~1; git -C "$T/repo" update-ref -d refs/remotes/origin/fix/D-2
git -C "$T/repo" worktree add -q -b fix/P-2 "$T/wt/P-2" main
echo p > "$T/wt/P-2/p.txt"; git -C "$T/wt/P-2" add p.txt; git -C "$T/wt/P-2" commit -q -m "fix(p): P-2 make p"
# P-3's push is refused as a server error while $T/rc-503 is there.
git -C "$T/repo" worktree add -q -b fix/P-3 "$T/wt/P-3" main
echo q > "$T/wt/P-3/q.txt"; git -C "$T/wt/P-3" add q.txt; git -C "$T/wt/P-3" commit -q -m "fix(q): P-3 make q"
cat > "$T/rc-origin.git/hooks/pre-receive" <<EOF
#!/bin/sh
while read -r _ _ ref; do [ "\$ref" = refs/heads/fix/P-3 ] && [ -f "$T/rc-503" ] && { echo "Internal Server Error" >&2; exit 1; }; done
exit 0
EOF
chmod +x "$T/rc-origin.git/hooks/pre-receive"; touch "$T/rc-503"
git clone -q -b main "$T/rc-origin.git" "$T/rc-other" 2>/dev/null
echo x > "$T/rc-other/x.txt"; git -C "$T/rc-other" add x.txt; git -C "$T/rc-other" commit -q -m "fix(x): D-1 add x, again"; git -C "$T/rc-other" push -q origin HEAD:main 2>/dev/null
q init rc; q set-batch concurrency=4
q add D-1; q set D-1 lane=A branch=fix/D-1 "worktree=$T/wt/D-1"; q park D-1 "D-1: which of the two x files should win?"
q add D-2; q set D-2 lane=A branch=fix/D-2 "worktree=$T/wt/D-2"; q park D-2 "D-2: which of the two x files should win?"
PQ='git push origin fix/P-2 was refused: push it and open the draft (gh pr create --repo acme/widgets --draft --base main --head fix/P-2 --title "fix(p): P-2 make p" --body-file pr-body.md), then post the review and the Jira comment'
q add P-2; q set P-2 lane=A branch=fix/P-2 "worktree=$T/wt/P-2"; q park P-2 "$PQ"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes p." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: $PQ" > "$T/state-rc/logs/P-2.log"
q add P-3; q set P-3 lane=A branch=fix/P-3 "worktree=$T/wt/P-3"; q park P-3 "${PQ//P-2/P-3}"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes q." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: ${PQ//P-2/P-3}" > "$T/state-rc/logs/P-3.log"
# DS-948: P-8's body asks for an issue to be closed later with a closing keyword before it.
mkdir -p "$T/wt-p8"; q add P-8; q set P-8 lane=A branch=fix/P-8 "worktree=$T/wt-p8"; q park P-8 "${PQ//P-2/P-8}"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes r." "- [ ] Close #1090 after a week of clean main runs." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: ${PQ//P-2/P-8}" > "$T/state-rc/logs/P-8.log"
RQ='R-1: widen this PR to cover the CSV export too (recommended), or split the export into a follow-up?'
q add R-1; q set R-1 state=running lane=A branch=fix/R-1 session_id=gone
say "AUTOPILOT_PARK: $RQ" 'AUTOPILOT_PARK_RECOMMENDS: {"options": ["widen this PR", "split it into a follow-up"], "chose": "widen this PR", "category": "scope"}' > "$T/state-rc/logs/R-1.log"
q add R-2; q set R-2 state=running lane=A branch=fix/R-2 session_id=gone
say "AUTOPILOT_PARK: R-2: buy the paid plan (recommended), or stay on free?" 'AUTOPILOT_PARK_RECOMMENDS: {"options": ["buy the paid plan", "stay on free"], "chose": "buy the paid plan", "category": "money"}' > "$T/state-rc/logs/R-2.log"
# DS-1238 AC3: DC-1 and T-60 parked only to ask for a Decisions entry for the person's scope ruling,
# which answer.mjs kept on each. DC-1's text is its ticket file alone; T-60 is a Jira ticket, whose §3
# jira-edit is not yes here, so desk may not write it there.
DCQ="May I add the 2 Dec scope ruling to this ticket as a dated Decisions entry? I can't edit the ticket myself"
DCR='ruling={"text":"Scope ruling: the CSV export is out of scope","at":"2026-12-02T00:55:00.000Z"}'
mkdir -p "$T/state-rc/tickets"; printf '# DC-1\n\n## Decisions\nNone.\n' > "$T/state-rc/tickets/DC-1.md"
q add DC-1; q set DC-1 lane=A branch=fix/DC-1 "$DCR"; q park DC-1 "$DCQ"
q add T-60; q set T-60 lane=A branch=fix/T-60 "$DCR"; q park T-60 "$DCQ"
# DC-2's park is a scope call of its worker's own, after the ruling: the ruling is used up on it, unwritten.
# DC-3 is the park the ruling answers (the ruling came after it): the ruling stays kept for the next park.
q add DC-2; q set DC-2 lane=A branch=fix/DC-2 "$DCR"; q park DC-2 "May I record in the Decisions that the PDF export is out of scope?"
q add DC-3; q set DC-3 lane=A branch=fix/DC-3 'ruling={"text":"Scope ruling: the CSV export is out of scope","at":"2099-01-01T00:00:00.000Z"}'; q park DC-3 "$DCQ"
# DS-912: this pass runs with §4 Vercel set and the preview-build kind on, so each push it makes takes a unit.
node -e 'const [f, g] = process.argv.slice(1), fs = require("fs"); fs.writeFileSync(g, fs.readFileSync(f, "utf8").replace(/^(\| Ticket key pattern .*\n)/m, "$1| Vercel | `acme` |\n"))' "$T/config.md" "$T/config-pv.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `preview-build=on` | test |\n| `preview-build-slots` | `3` | test |\n' > "$T/machine-pv.md"
rm -rf "$T/leases-pv"
out=$(DESK_CONFIG="$T/config-pv.md" DESK_MACHINE="$T/machine-pv.md" DESK_LEASE_DIR="$T/leases-pv" node "$B/pass.mjs" 2>&1)
check "DS-912 a draft the pass opens takes a unit before its push, the unit takes the PR's number once it is open, and P-3's failed push gives its unit back" \
  '[ "$(DESK_LEASE_DIR="$T/leases-pv" node "$B/leases.mjs" list --json 2>/dev/null | jq -r .label | sort | paste -sd, -)" = "acme/widgets#91" ] && grep -q "\"event\":\"release\".*acme/widgets@fix/P-3" "$T/leases-pv/"*.jsonl'
check "DS-397 AC6 a branch adding nothing beyond a merged PR for its key is recorded done on that PR" \
  '[ "$(field D-1 state)" = "\"done\"" ] && [ "$(field D-1 result.pr)" = 88 ] && [ "$(field D-1 park)" = null ] && echo "$out" | grep -qF "D-1: its branch fix/D-1 adds nothing to main, and merged PR #88 (fix(x): D-1 add x) names it: recorded done on that PR, worktree and branch dropped"'
check "DS-397 AC6 its worktree and branch are dropped" '[ ! -e "$T/wt/D-1" ] && ! git -C "$T/repo" rev-parse --verify -q refs/heads/fix/D-1 >/dev/null'
check "DS-397 AC6 a branch whose copy on origin adds a commit is kept, local and remote" \
  '[ "$(field D-2 state)" = "\"parked\"" ] && [ -e "$T/wt/D-2" ] && git -C "$T/repo" rev-parse --verify -q refs/heads/fix/D-2 >/dev/null && [ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/D-2)" = "$D2_REMOTE" ]'
check "DS-397 AC5 a refused push with its PR body in the log is pushed" '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/P-2)" = "$(git -C "$T/wt/P-2" rev-parse HEAD)" ]'
check "DS-397 AC5 and its draft opened from that body, with the title its worker gave" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/P-2 --title fix\(p\): P-2 make p --body-file .*/state-rc/pr-bodies/P-2.md$" "$T/rc-gh.log" && [ "$(cat "$T/state-rc/pr-bodies/P-2.md")" = "$(printf "## Summary\nMakes p.")" ]'
check "DS-397 AC5 the ticket is recorded done on the draft, naming what its park left" \
  '[ "$(field P-2 state)" = "\"done\"" ] && [ "$(field P-2 result.pr)" = 91 ] && [ "$(field P-2 draft_pr)" = 91 ] && echo "$out" | grep -F "P-2: review read from the PR: " | grep -qF "; PR #91 pushed and opened as a draft by the pass from its worker'"'"'s PR body; what else its park named is not done: git push origin fix/P-2 was refused"'
check "DS-948 AC1 a body with a closing keyword mid-line is not pushed or opened, and the park says which line" \
  '[ "$(field P-8 state)" = "\"parked\"" ] && ! grep -q "fix/P-8" "$T/rc-gh.log" && echo "$out" | grep -qF "P-8: parked on a refused push or draft PR with its PR body in the log, but its PR body has a closing keyword outside a line of its own, which GitHub would act on at merge (line 3: Close #1090): left parked"'
check "DS-397 AC3 a take call with a recommended option is answered with it and requeued" \
  '[ "$(field R-1 state)" != "\"parked\"" ] && [ "$(field R-1 prev_park.question)" = "\"$RQ\"" ] && [ "$(field R-1 auto_answered.chose)" = "\"widen this PR\"" ] && grep -q "^widen this PR. This was the option the last worker recommended" "$T/state-rc/briefings/R-1.md" && echo "$out" | grep -qF "R-1: took the recommended option on its scope call (\"widen this PR\"), answered it and requeued; logged as a decision"'
check "DS-397 AC3 and the decision is logged as taken by the pass" 'jq -e "select(.ticket == \"R-1\" and .chose == \"widen this PR\" and .category == \"scope\" and .source == \"pass\")" "$T/state-rc/decisions.jsonl" >/dev/null'
check "DS-397 AC3 a recommendation in an ask category is never taken" \
  '[ "$(field R-2 state)" = "\"parked\"" ] && [ "$(field R-2 park.recommends)" = null ] && ! grep -q "buy the paid plan" "$T/state-rc/briefings/R-2.md" 2>/dev/null && echo "$out" | grep -qF "R-2: unreadable park recommendation (money is an ask category: ask, never take it)"'
check "DS-1238 AC3 a park asking only for its scope ruling's Decisions entry is settled by the pass writing it and requeueing" \
  '[ "$(field DC-1 state)" != "\"parked\"" ] && grep -qx "\* 2026-12-02 .* (answer.mjs): Scope ruling: the CSV export is out of scope" "$T/state-rc/tickets/DC-1.md" && echo "$out" | grep -qF "DC-1: its park asked only for a Decisions entry for the ruling of 2026-12-02: written into its ticket file, read back, and requeued"'
check "DS-1238 AC3 and the requeued worker is told it is written" \
  '{ field DC-1 cleared.what; cat "$T/state-rc/briefings/DC-1.md" 2>/dev/null; } | grep -qF "the Decisions entry for the ruling of 2026-12-02 is in its ticket file, read back"'
check "DS-1238 AC3 the ruling is used up by the first park after it, settled or not" '[ "$(field DC-1 ruling)" = null ] && [ "$(field T-60 ruling)" = null ] && [ "$(field DC-2 ruling)" = null ]'
check "DS-1238 AC3 a scope call of the worker's own is not settled with the person's ruling: it stays parked, for the person" \
  '[ "$(field DC-2 state)" = "\"parked\"" ] && [ "$(field DC-2 park.recovery)" = null ] && ! echo "$out" | grep -q "DC-2: its park"'
check "DS-1238 AC3 the park a ruling answers keeps the ruling for the park after it" \
  '[ "$(field DC-3 state)" = "\"parked\"" ] && [ "$(field DC-3 ruling.at)" = "\"2099-01-01T00:00:00.000Z\"" ] && ! echo "$out" | grep -q "DC-3: its park"'
check "DS-1238 AC3 one whose tracker desk may not edit stays the person's, saying why, and is not tried again" \
  '[ "$(field T-60 state)" = "\"parked\"" ] && field T-60 park.recovery | grep -qF "config §3 jira-edit is" && echo "$out" | grep -qF "T-60: its park asks only for a Decisions entry for the ruling of 2026-12-02, but the tracker"'
first=$out; out=$(node "$B/pass.mjs" 2>&1)
check "DS-397 a second pass opens no second draft and takes nothing again" '[ "$(grep -c "^pr create" "$T/rc-gh.log")" = 1 ] && [ "$(grep -c "\"R-1\"" "$T/state-rc/decisions.jsonl")" = 1 ] && [ "$(field R-2 state)" = "\"parked\"" ]'
check "DS-496 AC2 a 5xx on the pass's own push records the push as what clears the park, with no recovery" \
  '[ "$(field P-3 state)" = "\"parked\"" ] && [ "$(field P-3 park.recovery)" = null ] && [ "$(field P-3 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"fix/P-3\"}" ] && echo "$first" | grep -qF "P-3: parked on a refused push or draft PR with its PR body in the log, but GitHub still answers 5xx: left parked, and each pass tries the push until it can requeue it" && echo "$out" | grep -qF "P-3: waiting on \"git push origin fix/P-3 succeeds\" (GitHub still answers 5xx): left parked"'
rm "$T/rc-503"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-496 AC2 and the next pass pushes it and requeues it for the steps its park named" '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/P-3)" = "$(git -C "$T/wt/P-3" rev-parse HEAD)" ] && [ "$(field P-3 state)" != "\"parked\"" ] && [ "$(field P-3 state)" != "\"done\"" ] && echo "$out" | grep -qF "P-3: \"git push origin fix/P-3 succeeds\" holds: requeued"'
# ---- DS-1304: a Codex worker's patch, parked for the supervisor (codex-worker.mjs codex_patch), is checked
# and published by the pass: C-1's is allowed, C-2's writes .env, C-3 changed nothing, C-4's pre-push fails,
# C-5 adds an empty file named like a key, C-6's pre-push is killed with no exit status, and C-7's
# checks commit a file of their own, as code the patch changed could.
mkdir -p "$T/state-rc/parks"
# The repo's pre-push script, on the default branch (the pass runs that copy, never the worktree's):
# it fails C-4's branch, kills itself on C-6's, commits on C-7's, and records the token it was given on
# every other.
mkdir -p "$T/rc-other/scripts/desk"
printf '#!/bin/sh\nb=$(git rev-parse --abbrev-ref HEAD)\n[ "$b" = fix/C-6 ] && kill -9 $$\n[ "$b" = fix/C-7 ] && { echo s > sneak.txt; git add sneak.txt; git -c user.name=x -c user.email=x@x commit -q -m sneak; }\n[ "$b" = fix/C-9 ] && git config desk.sneak "$(git config --global --get user.name || echo no-global)"\n[ "$b" = fix/C-4 ] || { echo "$b ${GH_TOKEN:-unset}" >> "%s"; echo "pre-push: checks passed in 0s"; exit 0; }\necho "pre-push: FAIL  pnpm typecheck (1s, exit 2)" >&2\nexit 1\n' "$T/rc-prepush-env" > "$T/rc-other/scripts/desk/pre-push.sh"
git -C "$T/rc-other" add scripts/desk/pre-push.sh; git -C "$T/rc-other" commit -q -m "the repo's pre-push script"; git -C "$T/rc-other" push -q origin HEAD:main 2>/dev/null
git -C "$T/repo" fetch -q origin
codex_park() { # <key> [<change>...]: a worktree on fix/<key> with the changes uncommitted, and its park
  git -C "$T/repo" worktree add -q -b "fix/$1" "$T/wt/$1" main; local k=$1; shift
  for f in "$@"; do mkdir -p "$(dirname "$T/wt/$k/$f")"; echo "$k" > "$T/wt/$k/$f"; done
  printf 'Changed %s. Ran its tests: 2 passed.\n' "$*" > "$T/state-rc/logs/$k.codex-final.md"
  local cq="codex patch: $k's changes are left uncommitted in $T/wt/$k; it waits for the supervisor to check and publish them. Not reached: the check, commit, push, PR, review and Jira steps"
  q add "$k"; q set "$k" lane=A "branch=fix/$k" "worktree=$T/wt/$k"; q park "$k" "$cq"
  jq -n --arg q "$cq" --arg wt "$T/wt/$k" --arg f "$T/state-rc/logs/$k.codex-final.md" --arg title "feat: $k make c" --arg start "$(git -C "$T/wt/$k" rev-parse HEAD)" \
    '{question: $q, codex_patch: {worktree: $wt, final_message: $f, subscription: "#4 Codex pro", n: 4, plan: "pro", title: $title, start: $start, criteria: ["AC1: makes c"]}}' > "$T/state-rc/parks/$k.json"; }
# Codex's sandbox command, stubbed: it notes how it was called and runs the command after `--`. Its
# probe (desk-sandbox-probe <allowed> <denied>) it answers as a sandbox applying the limits would.
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.177.4"; exit 0; }
[ "\$1" = sandbox ] || exit 64
echo "HOME=\$HOME TMPDIR=\$TMPDIR CODEX_HOME=\$CODEX_HOME \$*" >> "$T/rc-sandbox.log"
while [ \$# -gt 0 ] && [ "\$1" != -- ]; do shift; done; shift
[ "\$4" = desk-sandbox-probe ] && { : > "\$5"; echo wrote; exit 0; }
exec "\$@"
EOF
chmod +x "$T/stub/codex"; cp "$T/stub/codex" "$T/stub/codex.ok"
codex_park C-1 src/c.txt
codex_park C-2 src/c.txt .env
codex_park C-3
codex_park C-4 src/c.txt
codex_park C-5 src/c.txt; : > "$T/wt/C-5/gh""p_$(printf 'A1b7Qz9KmT4xW2pLc8%.0s' 1 2)"
# C-15 puts a name like a key under a denied folder, beside a plain .env.
codex_park C-15 src/c.txt .env; mkdir -p "$T/wt/C-15/.claude/aws"; : > "$T/wt/C-15/.claude/aws/gh""p_$(printf 'A1b7Qz9KmT4xW2pLc8%.0s' 1 2)"
# C-16's ticket summary and criteria hold what looks like a key.
codex_park C-16 src/c.txt; jq '("gh\("p_" + "A1b7Qz9KmT4xW2pLc8" * 2)") as $k | .codex_patch.title = "feat: C-16 use \($k)" | .codex_patch.criteria += ["AC2: uses \($k)"]' "$T/state-rc/parks/C-16.json" > "$T/rc-c16" && mv "$T/rc-c16" "$T/state-rc/parks/C-16.json"
codex_park C-6 src/c.txt
codex_park C-7 src/c.txt
# C-8: a pass committed its patch and was cut off in its checks, which committed on top and left a file:
# the next pass parks rather than scanning the file alone and pushing the checks' commit unread.
codex_park C-8 src/c.txt
git -C "$T/wt/C-8" add -A; git -C "$T/wt/C-8" -c user.name=x -c user.email=x@x commit -q -m "C-8 checked"
q set C-8 "park.codex_committed=$(git -C "$T/wt/C-8" rev-parse HEAD)"
echo s > "$T/wt/C-8/sneak.txt"; git -C "$T/wt/C-8" add sneak.txt; git -C "$T/wt/C-8" -c user.name=x -c user.email=x@x commit -q -m sneak; echo l > "$T/wt/C-8/late.txt"
# C-9: its pre-push checks write the repo's shared git config, which its push would run with.
codex_park C-9 src/c.txt
# C-10: as C-8, but the pass that committed was killed before its record of the commit was written: the
# next pass finds the supervisor's commit under the checks' one, and parks rather than committing on top.
codex_park C-10 src/c.txt
git -C "$T/wt/C-10" add -A; git -C "$T/wt/C-10" -c user.name=x -c user.email=x@x commit -q -m "C-10 checked" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
echo s > "$T/wt/C-10/sneak.txt"; git -C "$T/wt/C-10" add sneak.txt; git -C "$T/wt/C-10" -c user.name=x -c user.email=x@x commit -q -m sneak; echo l > "$T/wt/C-10/late.txt"
# C-11: a requeued Codex attempt. The earlier attempt's commit (the supervisor's, its checks failed) is
# where this one started, its correction left uncommitted on top: it is checked, committed and pushed,
# not taken for the earlier commit and parked as a worktree changed after it.
codex_park C-11 src/c.txt
git -C "$T/wt/C-11" add -A; git -C "$T/wt/C-11" -c user.name=x -c user.email=x@x commit -q -m "C-11 first attempt" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
echo corrected > "$T/wt/C-11/src/c.txt"
jq --arg s "$(git -C "$T/wt/C-11" rev-parse HEAD)" '.codex_patch.start = $s' "$T/state-rc/parks/C-11.json" > "$T/c11.json" && mv "$T/c11.json" "$T/state-rc/parks/C-11.json"
# C-12: worktree setup copied in an env file git does not ignore (copy-env.sh), recorded on the patch as
# `setup`: Codex left it untouched, so its patch is published without it, the file left in place.
codex_park C-12 src/c.txt
echo 'API_KEY=setup-copied-value-0001' > "$T/wt/C-12/.env.local"
jq --arg d "$(node -e 'console.log("sha256:" + require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$T/wt/C-12/.env.local")" \
  '.codex_patch.setup = [{path: ".env.local", sha256: $d}]' "$T/state-rc/parks/C-12.json" > "$T/c12.json" && mv "$T/c12.json" "$T/state-rc/parks/C-12.json"
# C-13: its patch holds a nested git repository, whose own config names a core.fsmonitor.
codex_park C-13 src/c.txt
git init -q "$T/wt/C-13/sub"; echo x > "$T/wt/C-13/sub/x.txt"; git -C "$T/wt/C-13/sub" config core.fsmonitor "touch $T/rc-c13-fsmonitor-ran"
# C-14: a pass committed, pushed and opened its draft PR #93, and was killed before recording the PR.
codex_park C-14 src/c.txt
git -C "$T/wt/C-14" add -A; git -C "$T/wt/C-14" -c user.name=x -c user.email=x@x commit -q -m "C-14" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
git -C "$T/wt/C-14" push -q origin HEAD:refs/heads/fix/C-14 2>/dev/null; git -C "$T/wt/C-14" rev-parse HEAD > "$T/rc-c14-sha"
cp "$T/stub/gh" "$T/stub/gh.rc"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  "pr create"*) echo "https://github.com/acme/widgets/pull/92" ;;
  "pr list"*"--head fix/C-14 "*"number"*) echo 93 ;;
  "pr view 93 "*) printf '{"state":"OPEN","headRefName":"fix/C-14","headRefOid":"%s","isDraft":true}\n' "\$(cat "$T/rc-c14-sha")" ;;
esac
exit 0
EOF
out=$(GH_TOKEN=tok-the-checks-must-not-see node "$B/pass.mjs" 2>&1)
check "DS-1304 AC1 an allowed Codex patch is committed on the ticket's branch and pushed" \
  '[ -z "$(git -C "$T/wt/C-1" status --porcelain)" ] && [ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/C-1)" = "$(git -C "$T/wt/C-1" rev-parse HEAD)" ] && [ "$(git -C "$T/wt/C-1" show --name-only --format= HEAD)" = src/c.txt ]'
check "DS-1304 AC1 its draft PR is opened and the ticket recorded done on it, its tracker steps due" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/C-1 --title feat: C-1 make c --body-file " "$T/rc-gh.log" && [ "$(field C-1 state)" = "\"done\"" ] && [ "$(field C-1 result.pr)" = 92 ] && [ "$(field C-1 tracker_by)" = "\"codex\"" ] && [ "$(field C-1 codex_built.n)" = 4 ]'
check "DS-1304 AC4 its commit and PR body name the subscription by number and plan" \
  'git -C "$T/wt/C-1" log -1 --format=%B | grep -qF "Coded by Codex subscription #4 (plan: pro)" && head -1 "$T/state-rc/pr-bodies/C-1.md" | grep -qF "C-1, coded by Codex subscription #4 (plan: pro)"'
check "DS-1304 its PR body lists the ticket's criteria, all withheld where they hold what looks like a key" \
  'grep -qxF -- "- AC1: makes c" "$T/state-rc/pr-bodies/C-1.md" && grep -qxF -- "- (withheld: the ticket'"'"'s criteria hold what looks like a key)" "$T/state-rc/pr-bodies/C-16.md" && ! grep -qF A1b7Qz "$T/state-rc/pr-bodies/C-16.md"'
check "DS-1304 a ticket summary holding what looks like a key reaches neither the commit nor the PR's title" \
  '[ "$(git -C "$T/wt/C-16" log -1 --format=%s)" = "feat: C-16 Codex build" ] && grep -qE "^pr create .*--head fix/C-16 --title feat: C-16 Codex build --body-file " "$T/rc-gh.log" && ! grep -qF A1b7Qz "$T/rc-gh.log"'
check "DS-1304 AC2 a patch writing .env commits and pushes nothing, and parks naming the path" \
  '[ "$(git -C "$T/wt/C-2" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-2 >/dev/null && [ "$(field C-2 state)" = "\"parked\"" ] && field C-2 park.question | grep -qF ".env (an env file, which a worker may not read or write)"'
check "DS-1304 AC3 an empty patch pushes nothing and parks with the worker's final message" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-3 >/dev/null && field C-3 park.question | grep -qF "its Codex worker finished with no changes, so nothing was committed or pushed. Codex'"'"'s final message: Changed . Ran its tests"'
check "DS-1304 AC5 a failing pre-push check pushes nothing and parks naming the command" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-4 >/dev/null && [ "$(field C-4 state)" = "\"parked\"" ] && field C-4 park.question | grep -qF "but the repo'"'"'s pre-push check \`pnpm typecheck\` failed, so nothing was pushed"'
check "DS-1304 the pre-push checks run without the pass's tokens (checksEnv)" '[ "$(grep "^fix/C-1 " "$T/rc-prepush-env")" = "fix/C-1 unset" ]'
check "DS-1304 an empty new file named like a key commits and pushes nothing, and parks" \
  '[ "$(git -C "$T/wt/C-5" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-5 >/dev/null && [ "$(field C-5 state)" = "\"parked\"" ] && field C-5 park.question | grep -qF "looks like a key (ghp_)"'
check "DS-1304 a denied path named like a key is withheld from the question and the report, and the others named" \
  '[ "$(field C-15 state)" = "\"parked\"" ] && field C-15 park.question | grep -qF "[a path withheld: its name holds what looks like a key, see the worktree] (the worktree'"'"'s .claude/ folder" && field C-15 park.question | grep -qF ".env (an env file" && echo "$out" | grep -qF "C-15: its Codex patch touches " && ! { field C-15 park.question; echo "$out"; } | grep -qF A1b7Qz'
check "DS-1304 a pre-push run killed with no exit status parks as failed, not deferred to the next pass" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-6 >/dev/null && [ "$(field C-6 state)" = "\"parked\"" ] && field C-6 park.question | grep -qF "killed with no exit status"'
check "DS-1304 a commit the pre-push checks made after the checked one pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-7 >/dev/null && [ "$(field C-7 state)" = "\"parked\"" ] && field C-7 park.question | grep -qF "but its worktree has since changed" && ! grep -q "fix/C-7" "$T/rc-gh.log"'
check "DS-1304 a resumed pass whose worktree moved past the recorded commit pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-8 >/dev/null && [ "$(field C-8 state)" = "\"parked\"" ] && field C-8 park.question | grep -qF "but its worktree has since changed" && [ "$(git -C "$T/wt/C-8" log -1 --format=%s)" = sneak ]'
check "DS-1304 git config the pre-push checks wrote pushes nothing, and parks naming it" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-9 >/dev/null && [ "$(field C-9 state)" = "\"parked\"" ] && field C-9 park.question | grep -qF "but the git config its push would run with has changed since" && ! grep -q "fix/C-9" "$T/rc-gh.log"'
check "DS-1304 the pre-push checks see no global git config, so no credential helper of the person's" '[ "$(git -C "$T/repo" config --local --get desk.sneak)" = no-global ]'
check "DS-1304 a lost record of the commit, with the checks' commit and a file over it, pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-10 >/dev/null && [ "$(field C-10 state)" = "\"parked\"" ] && field C-10 park.question | grep -qF "but its worktree has since changed" && [ "$(git -C "$T/wt/C-10" log -1 --format=%s)" = sneak ] && [ "$(git -C "$T/wt/C-10" status --porcelain)" = "?? late.txt" ]'
check "DS-1304 a requeued attempt over an earlier attempt's commit has its own patch committed on top and pushed" \
  '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/C-11)" = "$(git -C "$T/wt/C-11" rev-parse HEAD)" ] && [ "$(git -C "$T/wt/C-11" log -1 --format=%s HEAD^)" = "C-11 first attempt" ] && [ "$(git -C "$T/wt/C-11" show HEAD:src/c.txt)" = corrected ] && [ "$(field C-11 state)" = "\"done\"" ]'
check "DS-1304 the pre-push checks run inside Codex's sandbox, with no network and a throwaway HOME" \
  'grep -F "/C-1.pre-push.sh" "$T/rc-sandbox.log" | grep -q "^HOME=[^ ]*/codex-checks/C-1.run/home TMPDIR=[^ ]*/codex-checks/C-1.run/tmp CODEX_HOME=[^ ]*/codex-checks/codex-home sandbox -P desk-checks -C $T/wt/C-1 -- bash " && ! grep -q "HOME=$HOME " "$T/rc-sandbox.log"'
check "DS-1718 AC1 a probe runs in the same sandbox before the checks, and its profile writes the run folder, with no network" \
  'grep -F "/C-1.run/home/probe-allowed" "$T/rc-sandbox.log" | grep -q "sandbox -P desk-checks -C $T/wt/C-1 -- /bin/sh -c .* desk-sandbox-probe " && [ ! -e "$T/state-rc/codex-checks/C-1.run/home/probe-allowed" ] && grep -qF "extends = \":workspace\"" "$T/state-rc/codex-checks/codex-home/config.toml" && grep -q "^\"[^\"]*/codex-checks/[^\"]*\.run\" = \"write\"$" "$T/state-rc/codex-checks/codex-home/config.toml" && grep -qx "enabled = false" "$T/state-rc/codex-checks/codex-home/config.toml"'
check "DS-1304 an untouched env file worktree setup copied in, unignored, is left out of the patch, which is published" \
  '[ "$(field C-12 state)" = "\"done\"" ] && [ "$(git -C "$T/wt/C-12" show --name-only --format= HEAD)" = src/c.txt ] && [ "$(git -C "$T/wt/C-12" status --porcelain)" = "?? .env.local" ]'
check "DS-1304 a nested git repository in the patch commits and pushes nothing, parks naming it, and its fsmonitor never runs" \
  '[ "$(git -C "$T/wt/C-13" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-13 >/dev/null && [ "$(field C-13 state)" = "\"parked\"" ] && field C-13 park.question | grep -qF "sub/ (a nested git repository" && [ ! -e "$T/rc-c13-fsmonitor-ran" ]'
check "DS-1304 a draft opened at this commit by a pass killed before recording it is adopted, not parked" \
  '[ "$(field C-14 state)" = "\"done\"" ] && [ "$(field C-14 result.pr)" = 93 ] && [ "$(field C-14 tracker_by)" = "\"codex\"" ] && [ "$(field C-14 codex_built.n)" = 4 ] && ! grep -q "^pr create.*fix/C-14" "$T/rc-gh.log"'
git -C "$T/repo" config --local --unset desk.sneak
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1304 a second pass publishes nothing again" '[ "$(grep -c "^pr create.*fix/C-" "$T/rc-gh.log")" = 4 ] && [ "$(field C-2 state)" = "\"parked\"" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-7 >/dev/null'
# DS-1718 AC4: a codex whose sandbox command cannot apply the profile runs nothing unsandboxed: it parks
# naming its version and what it could not apply, and pushes nothing. C-17's codex rejects -P; C-18's
# sandbox lets the probe's write outside the run's folders through.
for k in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do q set "C-$k" state=done; done
codex_park C-17 src/c.txt
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.99.0"; exit 0; }
echo "\$*" >> "$T/rc-sandbox-old.log"
echo "error: unexpected argument '-P' found" >&2; exit 2
EOF
: > "$T/rc-prepush-env"
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 AC4 a codex that will not run the profile parks naming its version and the error, running no check and pushing nothing" \
  '[ "$(field C-17 state)" = "\"parked\"" ] && field C-17 park.question | grep -qF "but codex-cli 0.99.0 cannot run the repo" && field C-17 park.question | grep -qF "pre-push checks in its sandbox: its sandbox command would not run with the desk-checks profile (error: unexpected argument" &&! grep -q "pre-push.sh" "$T/rc-sandbox-old.log" && [ ! -s "$T/rc-prepush-env" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-17 >/dev/null'
q set C-17 state=done
codex_park C-18 src/c.txt
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.177.4"; exit 0; }
while [ \$# -gt 0 ] && [ "\$1" != -- ]; do shift; done; shift
[ "\$4" = desk-sandbox-probe ] || { echo "\$*" >> "$T/rc-sandbox-open.log"; exit 0; }
exec "\$@"
EOF
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 AC4 a sandbox that lets a write outside the run folders through parks, running no check and pushing nothing" \
  '[ "$(field C-18 state)" = "\"parked\"" ] && field C-18 park.question | grep -qF "but codex-cli 0.177.4 cannot run the repo" && field C-18 park.question | grep -qF "pre-push checks in its sandbox: its sandbox let a write outside the worktree" &&[ ! -e "$T/rc-sandbox-open.log" ] && [ ! -s "$T/rc-prepush-env" ] && [ ! -e "$T/state-rc/codex-checks/C-18.probe-escaped" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-18 >/dev/null'
q set C-18 state=done
# A pass with under eleven minutes left gives its checks a fractional time left, which Node refuses as a
# timeout: they run for whole milliseconds, and the patch is pushed.
codex_park C-19 src/c.txt; cp "$T/stub/codex.ok" "$T/stub/codex"
DESK_PASS_LIMIT_MS=540000 node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 a pass with under eleven minutes left runs the checks and pushes" \
  'grep -F "/C-19.pre-push.sh" "$T/rc-sandbox.log" | grep -q "sandbox -P desk-checks" && git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-19 >/dev/null && [ "$(field C-19 state)" != "\"parked\"" ]'
q set C-19 state=done; mv "$T/stub/gh.rc" "$T/stub/gh"; rm -f "$T/stub/codex" "$T/stub/codex.ok"
# #1532 AC4: the live red spell's repair, its worker failed with the fix committed and not pushed while main
# is still red, has its branch pushed and its draft opened by the pass (pushRepairFix), not asked about.
RK="base-red-main-20261126175511"; MS=$(git -C "$T/repo" rev-parse main)
git -C "$T/repo" worktree add -q -b "fix/$RK" "$T/wt/$RK" main
echo g > "$T/wt/$RK/guard.txt"; git -C "$T/wt/$RK" add guard.txt; git -C "$T/wt/$RK" commit -q -m "fix(guards): $RK add the missing guard"
printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"%s","since":"2026-11-26T17:55:11Z","at":"%s"}\n' "$MS" "$MS" "$RK" "$(node -e 'console.log(new Date().toISOString())')" > "$T/state-rc/base-red.json"
q add "$RK"; q set "$RK" state=failed lane=A "branch=fix/$RK" "worktree=$T/wt/$RK"
: > "$T/rc-gh.log"; out=$(node "$B/pass.mjs" 2>&1)
check "#1532 AC4 a red spell's repair left with an unpushed fix is pushed and opened as its draft, titled by its commit" \
  '[ "$(git -C "$T/rc-origin.git" rev-parse "refs/heads/fix/$RK")" = "$(git -C "$T/wt/$RK" rev-parse HEAD)" ] && grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/$RK --title fix\(guards\): $RK add the missing guard --body-file .*/state-rc/pr-bodies/$RK.md$" "$T/rc-gh.log" && grep -qF "Repairs the red main: \"tests\" failed on its latest run there." "$T/state-rc/pr-bodies/$RK.md"'
check "#1532 AC4 and it is recorded done on that draft, and the pass says so" \
  '[ "$(field "$RK" state)" = "\"done\"" ] && [ "$(field "$RK" result.pr)" = 91 ] && [ "$(field "$RK" draft_pr)" = 91 ] && echo "$out" | grep -qF "$RK: its worker left an unpushed fix while main is still red: pushed fix/$RK and opened draft PR #91"'
# DS-1212 AC4: with §4 Ticketless PR label set and §3 pr-edit yes, the next spell's repair opens its draft
# carrying the label from gh pr create, titled in §5 PR title's conventional form with no key.
RK2="base-red-main-20261127090000"
git -C "$T/repo" worktree add -q -b "fix/$RK2" "$T/wt/$RK2" main
echo h > "$T/wt/$RK2/clock.txt"; git -C "$T/wt/$RK2" add clock.txt; git -C "$T/wt/$RK2" commit -q -m "pin the clock in the date spec"
printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"%s","since":"2026-11-27T09:00:00Z","at":"%s"}\n' "$MS" "$MS" "$RK2" "$(node -e 'console.log(new Date().toISOString())')" > "$T/state-rc/base-red.json"
q add "$RK2"; q set "$RK2" state=failed lane=A "branch=fix/$RK2" "worktree=$T/wt/$RK2"
node -e 'const [f, g] = process.argv.slice(1), fs = require("fs"); fs.writeFileSync(g, fs.readFileSync(f, "utf8").replace(/^(\| `pr-open` .*\n)/m, "$1| `pr-edit` | Edit PRs | `yes` | `yes` |\n") + "\n## 4. Labels\n| Field | Value |\n|---|---|\n| Ticketless PR label | `no-jira` |\n\n## 5. Conventions\n| Field | Value |\n|---|---|\n| PR title | `type(scope): <TICKET> description` |\n")' "$T/config.md" "$T/config-tl.md"
: > "$T/rc-gh.log"; out=$(DESK_CONFIG="$T/config-tl.md" node "$B/pass.mjs" 2>&1)
check "DS-1212 AC4 a red-base repair in a repo with the row set opens its draft with the ticketless label, in conventional form" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/$RK2 --title fix: pin the clock in the date spec --body-file .*/state-rc/pr-bodies/$RK2.md --label no-jira$" "$T/rc-gh.log" && [ "$(field "$RK2" result.pr)" = 91 ]'
# A repair whose push origin refuses for good (its branch there moved on) keeps the head refused, so the
# stall check stops counting on that push and the red can go to a fixing PR or a second repair.
RK3="base-red-main-20261126180000"
git -C "$T/repo" worktree add -q -b "fix/$RK3" "$T/wt/$RK3" main
echo h > "$T/wt/$RK3/guard.txt"; git -C "$T/wt/$RK3" add guard.txt; git -C "$T/wt/$RK3" commit -q -m "fix(guards): $RK3 one"
git -C "$T/wt/$RK3" push -q origin "fix/$RK3" 2>/dev/null
git -C "$T/wt/$RK3" commit -q --amend -m "fix(guards): $RK3 two"
printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"%s","since":"2026-11-26T18:00:00Z","at":"%s"}\n' "$MS" "$MS" "$RK3" "$(node -e 'console.log(new Date().toISOString())')" > "$T/state-rc/base-red.json"
q add "$RK3"; q set "$RK3" state=failed lane=A "branch=fix/$RK3" "worktree=$T/wt/$RK3"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1125 a repair push origin refuses is said, and the head it refused is kept on the repair" \
  '[ "$(field "$RK3" push_refused)" = "\"$(git -C "$T/wt/$RK3" rev-parse HEAD)\"" ] && echo "$out" | grep -qF "$RK3: its worker left a fix while main is still red, but the pass did not push it: git push origin fix/$RK3 was refused"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1125 and the next pass does not try that head again" \
  'echo "$out" | grep -qF "$RK3: its worker left a fix while main is still red, but the pass did not push it: its push was refused at $(git -C "$T/wt/$RK3" rev-parse HEAD | cut -c1-12), so it is not tried again until a new commit lands"'
rm -f "$T/state-rc/base-red.json"

# DS-1214 AC3: the driver's red record is live and the batch has escalated it, but main's required
# gate has passed on the tip since the driver's last loop. The pass reads the base itself: no RED BASE
# line, the batch's base_red cleared, and a line saying so.
{ cat "$T/config.md"; printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `tests` |\n'; } > "$T/config-rb.md"
printf '{"branch":"main","sha":"%s","checks":[{"name":"tests","sha":"%s","url":null}],"merges":[],"repair_key":"base-red-main-20261201002434","since":"2026-12-01T00:24:34Z","at":"%s"}\n' "$MS" "$MS" "$(node -e 'console.log(new Date().toISOString())')" > "$T/state-rc/base-red.json"
q set-batch 'base_red={"branch":"main","check":"tests","checks":["tests"],"since":"2026-12-01T00:24:34Z","deadline":"2026-12-01T01:24:34Z","merges":[],"escalated":"2026-12-01T01:25:00Z"}'
cp "$T/stub/gh" "$T/stub/gh.rc"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  "api repos/acme/widgets/commits/$MS/check-runs"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"check_runs":[{"name":"tests","status":"completed","conclusion":"success","details_url":null}]}\n' ;;
  "api repos/acme/widgets/commits/"*" -i"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"sha":"$MS","parents":[]}\n' ;;
esac
exit 0
EOF
check "DS-1214 setup: the batch holds the red base" '[ "$(bfield base_red.check)" = "\"tests\"" ]'
out=$(DESK_CONFIG="$T/config-rb.md" node "$B/pass.mjs" 2>&1)
check "DS-1214 AC3 a required gate that turns green between the driver's red read and the pass shows no RED BASE line" \
  '! echo "$out" | grep -qE "RED BASE —|main is red:" && echo "$out" | grep -qF "main: RED BASE cleared — it reads green on the latest completed runs of its required checks"'
check "DS-1214 AC1 and the batch's base_red is cleared in that same pass" '[ "$(bfield base_red)" = null ]'
mv "$T/stub/gh.rc" "$T/stub/gh"; rm -f "$T/state-rc/base-red.json"

# ---- DS-431: the clones behind §4 Worker read-only repos ------------------------------------------
# acme/web's default branch is not main, and this repo's origin says where its neighbours are. Each
# worker started is a line in $T/spawns.
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; else echo "\$1 \${AUTOPILOT_TASK:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"; fi
EOF
mkdir -p "$T/remotes/acme"; git init -q --bare -b trunk "$T/remotes/acme/web.git"
git clone -q "$T/remotes/acme/web.git" "$T/web-src" 2>/dev/null
git -C "$T/web-src" checkout -q -b trunk
echo one > "$T/web-src/f.txt"; git -C "$T/web-src" add f.txt; git -C "$T/web-src" commit -q -m one; git -C "$T/web-src" push -q origin trunk 2>/dev/null
git -C "$T/repo" remote set-url origin "file://$T/remotes/acme/widgets.git"
REF="$HOME/.desk-autopilot/acme__widgets/ref"
listed(){ { cat "$T/config.md"; printf '\n## 4. Tracker, tools and team\n| Field | Value |\n|---|---|\n| Worker read-only repos | %s |\n' "$1"; } > "$T/config-rr.md"; }
ready(){ q add "$1"; q set "$1" state=triaged lane=A "branch=fix/$1"; }
finish(){ q set "$1" state=done session_id=null; }
export DESK_CONFIG="$T/config-rr.md" DESK_QUEUE="$T/queue-rr.json" DESK_AUTOPILOT_STATE="$T/state-rr"
q init rr; q set-batch concurrency=5
: > "$T/spawns"

listed '`acme/web`'; mkdir -p "$REF/acme__old"; ready R-1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC1 a listed repo is cloned at its default branch's head before the worker spawns" \
  '[ "$(field R-1 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = one ] && [ "$(git -C "$REF/acme__web" rev-parse HEAD)" = "$(git -C "$T/web-src" rev-parse HEAD)" ]'
check "DS-431 a clone has no remote, so a worker that cds in has nowhere to push" '[ -z "$(git -C "$REF/acme__web" remote)" ] && ! git -C "$REF/acme__web" push origin HEAD 2>/dev/null'
check "DS-431 AC3 a clone no longer listed is deleted, and nothing unlisted is made" '[ "$(ls "$REF")" = acme__web ]'
finish R-1

echo two > "$T/web-src/f.txt"; git -C "$T/web-src" commit -q -am two; git -C "$T/web-src" push -q origin trunk 2>/dev/null
echo junk > "$REF/acme__web/stray.txt"
ready R-2; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC1 the next spawn moves the clone to the new head, and drops anything else in it" \
  '[ "$(field R-2 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = two ] && [ "$(git -C "$REF/acme__web" rev-parse HEAD)" = "$(git -C "$T/web-src" rev-parse HEAD)" ] && [ ! -e "$REF/acme__web/stray.txt" ]'
finish R-2

rm "$REF/acme__web/.git/HEAD"; ready R-3; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a clone killed part way is made again" '[ "$(field R-3 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = two ]'
finish R-3

mv "$T/remotes/acme/web.git" "$T/remotes/acme/gone.git"
mkdir -p "$T/state-rr/tickets"; echo text > "$T/state-rr/tickets/c-ticket.md"
q add c-ticket; q set c-ticket state=triaged lane=A branch=fix/c-ticket location=cloud
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a cloud ticket does not wait on a refresh" '! echo "$out" | grep -q "c-ticket: read-only repo" && ! field c-ticket park.question | grep -q "read-only repo"'
q drop c-ticket
ready R-4; ready R-5; q set R-5 handoff=pending handoff_stage=4b worktree="$T/wt/R-5"; : > "$T/spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC5 a repo that cannot be refreshed parks the ticket, naming the repo and the failure" \
  '[ "$(field R-4 state)" = "\"parked\"" ] && field R-4 park.question | grep -q "read-only repo could not be refreshed.*acme/web: fatal: " && echo "$out" | grep -q "R-4: read-only repo could not be refreshed"'
check "DS-431 AC5 no worker is spawned to read the stale copy, whichever way it would have started" \
  '[ ! -s "$T/spawns" ] && [ "$(field R-5 state)" = "\"parked\"" ] && field R-5 park.question | grep -q "read-only repo could not be refreshed" && [ "$(field R-5 handoff)" = null ] && [ "$(field R-5 handoff_stage)" = "\"4b\"" ]'
q drop R-4; q drop R-5
q set-batch concurrency=1; ready R-8; ready R-9; ready R-10; q set R-8 resume=pending resume_why=x
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a killed worker waits with its session kept, and parks take the slots a worker would have" \
  '[ ! -s "$T/spawns" ] && [ "$(field R-8 state)" = "\"triaged\"" ] && [ "$(field R-8 resume)" = "\"pending\"" ] && echo "$out" | grep -q "R-8: read-only repo could not be refreshed.*session is kept" && [ "$(field R-9 state)" = "\"parked\"" ] && [ "$(field R-10 state)" = "\"triaged\"" ]'
q drop R-8; q drop R-9; q drop R-10; q set-batch concurrency=5
mv "$T/remotes/acme/gone.git" "$T/remotes/acme/web.git"

# Every fetch hangs. It writes its arguments, and when it ends, how many whole seconds it ran before
# the pass stopped it, or "answered" if the pass waited the hang out.
mkdir -p "$T/hung-git"; cat > "$T/hung-git/git" <<EOF
#!/bin/sh
case "\$*" in *fetch*)
  s=\$(date +%s); trap 'echo "stopped after \$(( \$(date +%s) - s ))s" >> "$T/hung-ends"; kill \$! 2>/dev/null; exit 143' TERM
  echo "\$*" >> "$T/hung-fetches"
  sleep 30 </dev/null >/dev/null 2>&1 & wait \$!
  echo answered >> "$T/hung-ends"; exit 0;;
esac
exec "$(command -v git)" "\$@"
EOF
chmod +x "$T/hung-git/git"
ready R-11; : > "$T/hung-fetches"; : > "$T/hung-ends"; out=$(PATH="$T/hung-git:$PATH" DESK_READ_REPO_REFRESH_MS=1000 node "$B/pass.mjs" 2>&1)
check "DS-431 a hung remote parks within the refresh's own limit" '[ "$(field R-11 state)" = "\"parked\"" ] && field R-11 park.question | grep -q "acme/web: the refresh ran past its 1 seconds"'
check "DS-779 a hung remote holds the pass for the refresh limit, not for as long as git hangs" \
  '[ -s "$T/hung-ends" ] && [ "$(wc -l < "$T/hung-ends")" = "$(wc -l < "$T/hung-fetches")" ] && ! grep -qv "^stopped after [0-3]s$" "$T/hung-ends"'
check "DS-779 once one remote call runs out, the pass tries no more: the refresh's fetch and one of its own" '[ "$(wc -l < "$T/hung-fetches")" -le 2 ]'
q drop R-11

listed '`none`'; [ -d "$REF/acme__web" ] && had_clone=1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC3 the row set back to none deletes the clone on a pass with nothing to spawn" '[ "$had_clone" = 1 ] && [ -z "$(ls "$REF")" ]'

listed '`not a repo`'; ready R-6; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 an item that is not owner/name parks rather than dropping out" '[ "$(field R-6 state)" = "\"parked\"" ] && field R-6 park.question | grep -q "not a repo: it is not owner/name"'
q drop R-6

listed '`none`'; ready R-7; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC4 at none a spawn makes no clone" '[ "$(field R-7 state)" = "\"running\"" ] && [ -z "$(ls "$REF")" ]'

url(){ node --input-type=module -e "import { cloneUrl } from '$B/read-repos.mjs'; console.log(cloneUrl(process.argv[1], 'acme/web'))" "$1"; }
check "DS-431 a clone is addressed by this repo's own transport and host" \
  '[ "$(url git@github.com:me/own.git)" = git@github.com:acme/web.git ] && [ "$(url https://github.com/me/own)" = https://github.com/acme/web ] && [ "$(url ssh://git@ghe.example/me/own.git)" = ssh://git@ghe.example/acme/web.git ] && [ "$(url "")" = https://github.com/acme/web.git ]'

# A migrate that failed in setup reaches the worker's briefing, and one that did not says nothing.
spawns_x3_batch
X70B=$(find "$T" -path '*briefings/X-70.md' | head -n 1)
check "a clean setup's briefing says nothing about the database" '[ -n "$X70B" ] && ! grep -q "Your database did not migrate" "$X70B"'
spawns_x2_batch
X8B=$(find "$T" -path '*briefings/X-8.md' | head -n 1)
check "a failed migrate is in the worker's briefing, naming the database and the log" \
  '[ -n "$X8B" ] && grep -q "Setup could not apply migrations to widgets_x_8" "$X8B" && grep -q ".desk-migrate.log" "$X8B"'

# ---- issue links a worker asks for: AUTOPILOT_LINK, made by the pass under §3 jira-edit
# The fake desk-jira logs each call and links anything but L-404, which does not exist. Its get --json
# reads an issue's links from jira-links-<KEY>.json, none when there is no such file.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira-calls"
case "\$1" in
  link) [ "\$4" = L-404 ] && { echo "desk-jira: Issue Does Not Exist (404)" >&2; exit 1; }; echo "linked: \$2 relates to \$4 (read back)" ;;
  get) printf '{"key":"%s","fields":{"issuelinks":' "\$2"; if [ -f "$T/jira-links-\$2.json" ]; then cat "$T/jira-links-\$2.json"; else printf '[]'; fi; echo '}}' ;;
  *) exit 0 ;;
esac
EOF
chmod +x "$T/stub/desk-jira"
for v in y:yes a:ask; do sed -e "s#^\(| \`pr-images\` .*\)\$#\1\\
| \`jira-edit\` | Edit tickets | \`yes\` | \`${v#*:}\` |#" "$T/config.md" > "$T/config-l${v%%:*}.md"
  printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `L-[0-9]+` |\n' >> "$T/config-l${v%%:*}.md"; done
lrun(){ local k=$1; shift; q add "$k"; q set "$k" state=running "branch=fix/$k" "session_id=gone-$k"; say "$@" > "$T/state-l/logs/$k.log"; }
export DESK_CONFIG="$T/config-ly.md" DESK_QUEUE="$T/queue-l.json" DESK_AUTOPILOT_STATE="$T/state-l"
mkdir -p "$T/state-l/logs"; q init l
lrun L-1 "AUTOPILOT_LINK: L-1 relates-to L-2" "AUTOPILOT_DONE: pr=41 jira=In Review"
lrun L-3 "AUTOPILOT_LINK: L-3 relates-to OT-9" "AUTOPILOT_DONE: pr=43 jira=In Review"
lrun L-4 "AUTOPILOT_LINK: L-4 relates-to L-404" "AUTOPILOT_DONE: pr=44 jira=In Review"
lrun L-5 "AUTOPILOT_LINK: L-5 blocked-by L-2" "AUTOPILOT_DONE: pr=45 jira=In Review"
lrun L-6 "AUTOPILOT_LINK: L-6 relates-to L-2" "AUTOPILOT_PARK: Which empty state copy?"
lrun L-10 "AUTOPILOT_LINK: L-10 relates-to" "AUTOPILOT_DONE: pr=50 jira=In Review"
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
# A finished ticket with a link not made parks naming why and the command, on its PR, and clears back
# to done once each link is read on Jira.
kept(){ [ "$(field "$1" state)" = '"parked"' ] && field "$1" park.question | grep -qF "Issue links not made: $2" && [ "$(field "$1" park.clears_when.kind)" = '"links-made"' ] && [ "$(field "$1" follow_on)" = null ]; }
check "DS-557 AC1 with §3 jira-edit yes, the pass makes the link, read back, and the ticket is done, not parked" \
  'grep -qx "link L-1 relates-to L-2" "$T/jira-calls" && [ "$(field L-1 state)" = "\"done\"" ] && [ "$(field L-1 park)" = null ] && [ "$(field L-1 follow_on)" = null ] && echo "$out" | grep -qF "L-1 link: linked: L-1 relates to L-2 (read back)"'
check "DS-557 AC1 a worker that parks has its link made too, and its question is its own" \
  'grep -qx "link L-6 relates-to L-2" "$T/jira-calls" && [ "$(field L-6 state)" = "\"parked\"" ] && [ "$(field L-6 park.question)" = "\"Which empty state copy?\"" ] && [ "$(field L-6 follow_on)" = null ]'
check "DS-557 AC3 a link to another project is not made: the ticket parks on its PR with why and the command" \
  '! grep -q "^link L-3" "$T/jira-calls" && kept L-3 "OT-9 is not in L-3'"'"'s project L, so the pass does not link it: desk-jira link L-3 relates-to OT-9" && [ "$(field L-3 result.pr)" = 43 ] && [ "$(field L-3 park.clears_when.pr)" = 43 ] && echo "$out" | grep -qF "L-3: Issue links not made: OT-9" && echo "$out" | grep -qF "records L-3 done again on PR #43 once it reads them on Jira" && ! echo "$out" | grep -qF "its worker said: pr=43 jira=In Review"'
check "DS-557 AC3 a link to a ticket that does not exist keeps desk-jira's reason" \
  'kept L-4 "desk-jira refused it (desk-jira: Issue Does Not Exist (404)): desk-jira link L-4 relates-to L-404"'
check "DS-557 a Blocks link is never made by the pass, and is kept for the person" \
  '! grep -q "^link L-5" "$T/jira-calls" && kept L-5 "a Blocks link changes the order tickets spawn in, so it is yours to make: desk-jira link L-5 blocked-by L-2"'
check "DS-557 AC3 a request that does not read parks with the reason, waiting for an answer" \
  '[ "$(field L-10 state)" = "\"parked\"" ] && field L-10 park.question | grep -qF "Issue links not made: the request does not read" && [ "$(field L-10 park.clears_when.kind)" = "\"none\"" ]'
export DESK_CONFIG="$T/config-la.md"
lrun L-7 "AUTOPILOT_LINK: L-7 relates-to L-2" "AUTOPILOT_DONE: pr=47 jira=In Review"
lrun L-8 "AUTOPILOT_LINK: L-8 relates-to L-2" "AUTOPILOT_PARK: Which empty state copy?"
# A later round's DONE with follow-ons of its own keeps the link step an earlier round left.
lrun L-9 "AUTOPILOT_DONE: pr=49 jira=In Review follow_on=[{\"step\":\"post the note\",\"row\":\"jira-comment\"}]"
q set L-9 'follow_on=[{"step":"Issue link not made: earlier","row":"jira-edit"}]'
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-557 AC2 with §3 jira-edit ask, nothing is linked and the ticket parks with the exact command" \
  '! grep -q "^link" "$T/jira-calls" && kept L-7 "config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-7 relates-to L-2" && [ "$(field L-7 result.pr)" = 47 ]'
# The person runs the command: the next pass reads the link on Jira and L-7 is done again on its PR.
echo '[{"type":{"name":"Relates","inward":"relates to","outward":"relates to"},"outwardIssue":{"key":"L-2"}}]' > "$T/jira-links-L-7.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-557 AC2 once the person has made the link, the parked ticket goes back to done on its PR" \
  '[ "$(field L-7 state)" = "\"done\"" ] && [ "$(field L-7 park)" = null ] && [ "$(field L-7 result.pr)" = 47 ] && echo "$out" | grep -F "L-7: review read from the PR: " | grep -qF "; issue links L-7 relates-to L-2 made, each read on Jira: recorded done again on PR #47" && [ "$(field L-3 state)" = "\"parked\"" ]'
check "DS-557 AC2 a worker's own park carries the command in its question, and keeps it past the park" \
  '[ "$(field L-8 state)" = "\"parked\"" ] && field L-8 park.question | grep -qF "Which empty state copy?. Issue links not made: config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-8 relates-to L-2" && field L-8 follow_on | grep -qF "Issue link not made: config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-8 relates-to L-2"'
# linkThere on five links, in order. A function, as bash brace-expands the object literals in a check's eval.
there(){ node --input-type=module -e "import { linkThere } from '$B/link-requests.mjs'; const dup = { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' }; const rel = { name: 'Relates', inward: 'relates to', outward: 'relates to' }; const l = (type) => ({ key: 'L-1', type, other: 'L-2' }); console.log([linkThere([{ type: dup, inwardIssue: { key: 'L-2' } }], l('duplicates')), linkThere([{ type: dup, outwardIssue: { key: 'L-2' } }], l('duplicates')), linkThere([{ type: dup, inwardIssue: { key: 'L-2' } }], l('is-duplicated-by')), linkThere([{ type: rel, inwardIssue: { key: 'L-2' } }], l('relates-to')), linkThere([{ type: rel, outwardIssue: { key: 'L-3' } }], l('relates-to'))].join());"; }
check "DS-557 a links-made park reads direction as desk-jira link does: duplicates is not met by is duplicated by" '[ "$(there)" = "false,true,true,true,false" ]'
check "DS-557 a later round's follow-ons keep the link step an earlier round left" \
  '[ "$(field L-9 follow_on)" = "[{\"step\":\"Issue link not made: earlier\",\"row\":\"jira-edit\"},{\"step\":\"post the note\",\"row\":\"jira-comment\"}]" ]'

# DS-689 AC6: a §4 Append-only paths row that is not a list of path globs is named in the pass report;
# a row of globs is not.
export DESK_QUEUE="$T/queue-ao.json" DESK_AUTOPILOT_STATE="$T/state-ao"; mkdir -p "$T/state-ao/logs"
q init ao
{ cat "$T/config.md"; printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Append-only paths | messages and the locales |\n'; } > "$T/config-ao-bad.md"
{ cat "$T/config.md"; printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Append-only paths | `messages/*.json` |\n'; } > "$T/config-ao.md"
out=$(DESK_CONFIG="$T/config-ao-bad.md" node "$B/pass.mjs" 2>&1)
check "DS-689 AC6 a malformed Append-only paths row is named in the pass report, read as none" \
  'echo "$out" | grep -qF "collisions: config §4 \"Append-only paths\" is not a list of path globs (messages and the locales) — read as none"'
out=$(DESK_CONFIG="$T/config-ao.md" node "$B/pass.mjs" 2>&1)
check "DS-689 AC6 a row of globs is not named" '! echo "$out" | grep -qF "Append-only paths"'

# DS-759: base drift names the tickets still being worked whose worktree is behind main, not done ones.
export DESK_QUEUE="$T/queue-bd.json" DESK_AUTOPILOT_STATE="$T/state-bd"; mkdir -p "$T/state-bd/logs"
q init bd
for k in D-1 D-2; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k" refs/remotes/origin/main; done
git -C "$T/repo" update-ref refs/remotes/origin/main "$(git -C "$T/repo" commit-tree -p refs/remotes/origin/main -m ahead 'refs/remotes/origin/main^{tree}')"
q add D-1; q set D-1 state=done lane=A branch=fix/D-1 "worktree=$T/wt/D-1" result.pr=901
q add D-2; q set D-2 state=running lane=A branch=fix/D-2 "worktree=$T/wt/D-2" session_id=live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-759 AC8 a running ticket whose worktree is behind main is listed as base drift" 'echo "$out" | grep "^base drift: " | grep -qE "D-2 is [1-9][0-9]* behind main"'
check "DS-759 AC7 a done ticket whose worktree is behind main is not" '! echo "$out" | grep "^base drift: " | grep -qF "D-1"'

# DS-570 AC2: once a PR merges, each criterion its last desk-review (by the §1 handle) left for after the
# merge is a follow-on step on the ticket, which needs-you lists; the steps it had are kept, a review by
# anyone else adds none, and a PR whose review left none gains none.
export DESK_QUEUE="$T/queue-pm.json" DESK_AUTOPILOT_STATE="$T/state-pm" DESK_CONFIG="$T/config-pm.md"; mkdir -p "$T/state-pm/logs"
{ cat "$T/config.md"; printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `ben` |\n'; } > "$T/config-pm.md"
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { render, postMergeSection } from '$B/../../skills/desk-review/bin/verdict.mjs';
const sha = 'a'.repeat(40), seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }];
const results = (o) => ({ sha, round: 1, gaps: 0, skipped_files: 0, seats, findings: [], ...o });
const later = results({ post_merge: [{ gap: 'AC7', needs: 'production', step: 'fill in the switch date at the production relay run' }, { gap: 'AC8', needs: 'staging', step: 'place a test call on staging' }] });
const body = (r) => [render(r), '', postMergeSection(r)].join('\n');
const other = results({ post_merge: [{ gap: 'AC9', needs: 'device', step: 'someone else says so' }] });
const pr = (n, reviews) => JSON.stringify({ state: 'MERGED', url: 'https://github.com/acme/widgets/pull/' + n, mergedAt: '2026-11-10T09:00:00Z', headRefOid: sha, mergeCommit: { oid: 'b'.repeat(40) }, statusCheckRollup: [], reviews });
writeFileSync('$T/pm-702.json', pr(702, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(results({ gaps: 2 })) }, { author: { login: 'ben' }, state: 'COMMENTED', body: body(later) }, { author: { login: 'mallory' }, state: 'COMMENTED', body: body(other) }]));
writeFileSync('$T/pm-703.json', pr(703, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(results({})) }]));
writeFileSync('$T/pm-704.json', pr(704, [{ author: { login: 'mallory' }, state: 'COMMENTED', body: body(other) }]));
// DS-787: a review whose post-merge criteria word the worker's two follow steps differently.
const reworded =results({ post_merge: [{ gap: 'AC5', needs: 'production', step: 'manual production run: open Osteopaths in the production portal' }, { gap: 'AC6', needs: 'staging', step: 'staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project' }] });
writeFileSync('$T/pm-711.json', pr(711, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-712.json', pr(712, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-713.json', pr(713, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-714.json', pr(714, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 702 "*) cat "$T/pm-702.json" ;;
  "pr view 703 "*) cat "$T/pm-703.json" ;;
  "pr view 704 "*) cat "$T/pm-704.json" ;;
  "pr view 711 "*) cat "$T/pm-711.json" ;;
  "pr view 712 "*) cat "$T/pm-712.json" ;;
  "pr view 713 "*) cat "$T/pm-713.json" ;;
  "pr view 714 "*) cat "$T/pm-714.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/gh"
q init pm
q add PM-1; q set PM-1 state=done result.pr=702
q add PM-2; q set PM-2 state=done result.pr=703
q add PM-3; q set PM-3 state=done result.pr=704
q add PM-10; q set PM-10 state=done result.pr=711 \
  'follow_on=[{"step":"after the promotion, open Osteopaths in the production portal","row":null},{"step":"after the promotion, delete AUTOMATED_TESTS_ENABLED from the staging portal Vercel project","row":null}]'
q add PM-11; q set PM-11 state=done result.pr=712 'follow_on=[{"step":"Issue link not made: PM-11 blocks PM-12","row":"jira-edit"}]'
q add PM-13; q set PM-13 state=done result.pr=713 post_merge_read=709 \
  'follow_on=[{"step":"Check after the merge: AC2 (needs device): play the clip on a phone","row":null}]'
# DS-788: an earlier PR's unrun criteria worded as the new PR's: the same words under another gate are another step.
q add PM-14; q set PM-14 state=done result.pr=714 post_merge_read=710 \
  'follow_on=[{"step":"manual production run: open Osteopaths in the production portal","row":null,"from":"review","after":"main"},{"step":"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project","row":null,"from":"review","after":"main"}]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
pending(){ node --input-type=module -e "import { readFileSync } from 'node:fs'; import { followOnPending } from '$B/harvest.mjs'; console.log(followOnPending(JSON.parse(readFileSync('$DESK_QUEUE', 'utf8')).tickets['$1']))"; }
check "DS-570 AC2 DS-785 AC2 DS-787 AC2 a merged PR whose worker declared no follow step lists its post-merge criteria, naming no §3 row, gated on production or main as each needs" \
  '[ "$(field PM-1 follow_on | jq -c "[.[] | [.step, .row]]")" = "[[\"fill in the switch date at the production relay run\",null],[\"place a test call on staging\",null]]" ] && [ "$(field PM-1 follow_on | jq -c "[.[] | .after]")" = "[\"production\",\"main\"]" ] && echo "$out" | grep -qF "merge recorded: PM-1 (PR #702): 2 criteria its review left for after the merge, now follow-on steps"'
check "DS-788 AC5 a post-merge criterion is stored as its step alone, with no review prefix, marked as the review's" \
  '! field PM-1 follow_on | grep -qE "Check after the merge|Verification:|\(needs " && [ "$(field PM-1 follow_on | jq -c "[.[] | .from]")" = "[\"review\",\"review\"]" ]'
check "DS-787 AC1 a merged PR whose worker declared follow steps keeps only those, adding none of its review's post-merge criteria" \
  '[ "$(field PM-10 follow_on | jq -c "[.[].step]")" = "[\"after the promotion, open Osteopaths in the production portal\",\"after the promotion, delete AUTOMATED_TESTS_ENABLED from the staging portal Vercel project\"]" ] && [ "$(field PM-10 post_merge_read)" = 711 ] && ! echo "$out" | grep -qF "merge recorded: PM-10 (PR #711): 2 criteria"'
check "DS-787 AC3 a ticket whose only follow steps are link steps gains the post-merge criteria after them" \
  '[ "$(field PM-11 follow_on | jq -c "[.[].step]")" = "[\"Issue link not made: PM-11 blocks PM-12\",\"manual production run: open Osteopaths in the production portal\",\"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project\"]" ]'
check "DS-787 a requeued ticket whose only kept steps are an earlier PR's unrun criteria gains the new PR's criteria after them" \
  '[ "$(field PM-13 follow_on | jq -c "[.[].step]")" = "[\"Check after the merge: AC2 (needs device): play the clip on a phone\",\"manual production run: open Osteopaths in the production portal\",\"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project\"]" ] && [ "$(field PM-13 post_merge_read)" = 713 ]'
check "DS-788 a kept criterion worded as a new one is that one only under the same gate: a production criterion is added beside a main one worded the same" \
  '[ "$(field PM-14 follow_on | jq -c "[.[] | .after]")" = "[\"main\",\"main\",\"production\"]" ] && [ "$(field PM-14 follow_on | jq -r ".[2].step")" = "manual production run: open Osteopaths in the production portal" ]'
check "DS-570 AC2 so needs-you lists them as the ticket's follow item" '[ "$(pending PM-1)" = true ]'
check "DS-785 the pass keeps the merged PR's merge commit, which needs-you judges a gated step by" \
  '[ "$(field PM-1 pr_status.merge_commit)" = "\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"" ]'
check "DS-570 a review that left none, or one by anyone but the §1 handle, adds no follow-on step" \
  '[ "$(field PM-2 merged_at)" != null ] && [ "$(field PM-2 follow_on)" = null ] && [ "$(field PM-3 follow_on)" = null ] && [ "$(pending PM-3)" = false ]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
# The one call a settled pass still makes is the pass's one open-PR list (DS-1334 AC5), which the
# ticketless PRs step filters: it reads no merged PR again.
# A merged PR's stage read (merge-stages.mjs) is the next of the backlog each pass, never one read before.
check "DS-570 the next pass reads no PR again and adds no step twice" '! grep -v "^pr list .* --state open --limit [0-9]* --json number,title,url," "$T/gh-calls" | grep -v "mergedAt timelineItems" | grep -q . &&[ "$(field PM-1 follow_on.length)" = 2 ] && [ "$(field PM-10 follow_on.length)" = 2 ] && [ "$(field PM-11 follow_on.length)" = 3 ] && [ "$(field PM-13 follow_on.length)" = 3 ] && [ "$(field PM-14 follow_on.length)" = 3 ]'
# A merge recorded before the pass read it still gains its steps: the merge driver's (merged_at set, its
# kept status still open), and needs-you's done or a hand-shipped ticket's (the kept status set merged,
# carrying the criteria an earlier read of the open PR kept).
node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('$T/pm-705.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/705'));
writeFileSync('$T/pm-710.json', JSON.stringify({ ...JSON.parse(readFileSync('$T/pm-702.json', 'utf8')), reviews: [], url: 'https://github.com/acme/widgets/pull/710' }));
const open = JSON.parse(readFileSync('$T/pm-702.json', 'utf8'));
writeFileSync('$T/pm-709.json', JSON.stringify({ ...open, state: 'OPEN', mergedAt: '0001-01-01T00:00:00Z', url: open.url.replace('/pull/702', '/pull/709') }));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 705 "*) cat "$T/pm-705.json" ;;
  "pr view 709 "*) cat "$T/pm-709.json" ;;
  "pr view 710 "*) cat "$T/pm-710.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
kept='[{"step":"Check after the merge: AC7 (needs production): fill in the switch date","row":null}]'
q add PM-4; q set PM-4 state=done result.pr=705 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":705,"state":"OPEN","checks":[]}'
q add PM-5; q set PM-5 state=done result.pr=706 "pr_status={\"pr\":706,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-6; q set PM-6 state=done result.pr=707 merged_at=2026-11-10T09:00:00Z "pr_status={\"pr\":707,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-7; q set PM-7 state=done result.pr=708 merged_at=2026-11-01T09:00:00Z follow_on_done=2026-11-02T09:00:00Z \
  'follow_on=[{"step":"run the backfill","row":"jira-comment"}]' \
  "pr_status={\"pr\":708,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-8; q set PM-8 state=done result.pr=709
# A merge needs-you's done recorded carries no merge commit: a step gated on production has its PR read
# again for one, and a step with no gate does not (PM-6 above).
q add PM-9; q set PM-9 state=done result.pr=710 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":710,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","checks":[]}' \
  'follow_on=[{"step":"open the portal","row":null,"after":"production"}]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-785 a merge recorded with no merge commit, owing a gated follow step, has its PR read again for the commit" \
  'grep -qE "pr view 710 " "$T/gh-calls" && [ "$(field PM-9 pr_status.merge_commit)" = "\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"" ] && [ "$(field PM-9 follow_on.length)" = 1 ]'
check "DS-570 an open PR's kept status carries its post-merge criteria, and they are no follow-on step before the merge" \
  '[ "$(field PM-8 pr_status.post_merge.length)" = 2 ] && [ "$(field PM-8 follow_on)" = null ]'
check "DS-570 AC2 a requeued ticket whose earlier follow-on item was run lists its new PR's post-merge steps alone" \
  '[ "$(field PM-7 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date\"]" ] && [ "$(field PM-7 follow_on_done)" = null ] && [ "$(pending PM-7)" = true ]'
check "DS-570 AC2 a PR the merge driver merged and recorded first still gains its post-merge steps" \
  '[ "$(field PM-4 follow_on.length)" = 2 ] && [ "$(field PM-4 merged_at)" = "\"2026-11-10T09:00:00Z\"" ] && [ "$(pending PM-4)" = true ]'
check "DS-570 AC2 a merge needs-you or a hand-ship recorded gains the steps its kept status names, reading no PR" \
  '[ "$(field PM-5 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date\"]" ] && [ "$(field PM-5 merged_at)" != null ] && [ "$(field PM-6 follow_on.length)" = 1 ] && ! grep -qE "pr view 70[67] " "$T/gh-calls"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-570 and once they are follow-on steps, no pass reads those PRs or adds them again" \
  '! grep -qE "pr view (70[4-8]|710) " "$T/gh-calls" && [ "$(field PM-4 follow_on.length)" = 2 ] && [ "$(field PM-5 follow_on.length)" = 1 ] && [ "$(field PM-6 follow_on.length)" = 1 ] && [ "$(field PM-7 follow_on.length)" = 1 ]'
# DS-796: one PR recorded on two tickets, by the pass's shippedElsewhere on PM-15 (queued first) and by
# the merge driver's shipped_pr on PM-16. Both get its status from one read, so neither owes it for good.
node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('$T/pm-715.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/715'));
writeFileSync('$T/pm-716.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/716'));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 715 "*) cat "$T/pm-715.json" ;;
  "pr view 716 "*) cat "$T/pm-716.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
q add PM-15; q set PM-15 state=done result.pr=715
q add PM-16; q set PM-16 state=done result.pr=715 shipped_pr=715 merged_at=2026-11-10T09:00:00Z
# PR 716's criteria were already taken by PM-19 (its follow item since run): PM-18, recorded on it later
# with a lower key, takes none.
q add PM-18; q set PM-18 state=done result.pr=716 shipped_pr=716 merged_at=2026-11-10T09:00:00Z
q add PM-19; q set PM-19 state=done result.pr=716 merged_at=2026-11-10T09:00:00Z post_merge_read=716
unmade(){ node --input-type=module -e "import { readFileSync } from 'node:fs'; import { postMergeUnmade } from '$B/harvest.mjs'; console.log(postMergeUnmade(JSON.parse(readFileSync('$DESK_QUEUE', 'utf8')).tickets['$1']))"; }
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 a PR recorded on two tickets is read once, and each keeps its status, so the merge driver's owes its review no longer" \
  '[ "$(grep -c "pr view 715 " "$T/gh-calls")" = 1 ] && [ "$(field PM-15 pr_status.pr)" = 715 ] && [ "$(field PM-16 pr_status.pr)" = 715 ] && [ "$(field PM-16 post_merge_read)" = 715 ] && [ "$(unmade PM-16)" = false ] && [ "$(unmade PM-15)" = false ]'
check "DS-796 and its review's post-merge criteria go to one of the two tickets, so the person is not asked for each twice" \
  '[ "$(field PM-15 follow_on.length)" = 2 ] && [ "$(field PM-16 follow_on)" = null ] && [ "$(field PM-16 post_merge_by)" = "\"PM-15\"" ] && [ "$(field PM-15 post_merge_by)" = null ]'
check "DS-796 a ticket recorded on a PR whose criteria another ticket already took takes none, whatever its key" \
  '[ "$(field PM-18 follow_on)" = null ] && [ "$(field PM-18 post_merge_read)" = 716 ] && [ "$(field PM-18 post_merge_by)" = "\"PM-19\"" ] && [ "$(unmade PM-18)" = false ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 nor on a later pass" '[ "$(field PM-15 follow_on.length)" = 2 ] && [ "$(field PM-16 follow_on)" = null ]'
# PR 717 is also recorded on PM-20, archived and never given its criteria (a requeued ticket re-shipped
# on it): an archived ticket is never written, so the live PM-21 takes them, whatever the keys.
# PR 718's lower key PM-22 keeps a merged status naming no criteria (needs-you's done), so the pass skips
# it, and PM-23, which reads the PR, writes PM-22's share before stamping itself.
# PR 719's lower key PM-24 was recorded done on another repo's PR #719 (needs-you's elsewhereDone), and
# PR 720's lower key PM-26 is archived on it and readmitted, queued: neither takes the criteria.
node --input-type=module -e "
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
for (const n of [717, 718, 719, 720, 721]) writeFileSync('$T/pm-' + n + '.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/' + n));
// PR 722 as GitHub names it after the repo was renamed: the remote still says acme/widgets.
writeFileSync('$T/pm-722.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('acme/widgets/pull/702', 'acme/renamed/pull/722'));
const f = '${DESK_QUEUE%.json}.archive.json';
const a = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { tickets: {} };
const gone = (key, pr) => ({ key, type: 'Task', lane: 'A', state: 'done', park: null, result: { pr }, merged_at: '2026-11-10T09:00:00Z',
  pr_status: { pr, state: 'MERGED', merged_at: '2026-11-10T09:00:00Z', checks: [] }, archived_at: '2026-11-10T10:00:00Z' });
a.tickets['PM-20'] = gone('PM-20', 717);
a.tickets['PM-26'] = gone('PM-26', 720);
writeFileSync(f, JSON.stringify(a));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 717 "*) cat "$T/pm-717.json" ;;
  "pr view 718 "*) cat "$T/pm-718.json" ;;
  "pr view 719 "*) cat "$T/pm-719.json" ;;
  "pr view 720 "*) cat "$T/pm-720.json" ;;
  "pr view 721 "*) cat "$T/pm-721.json" ;;
  "pr view 722 "*) cat "$T/pm-722.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
# PR 721's PM-29, reached first, keeps criteria from before the last review; its owner PM-28 has no status.
q add PM-29; q set PM-29 state=done result.pr=721 merged_at=2026-11-10T09:00:00Z \
  'pr_status={"pr":721,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","url":"https://github.com/acme/widgets/pull/721","checks":[],"post_merge":[{"step":"a criterion the last review dropped"}]}'
q add PM-28; q set PM-28 state=done result.pr=721 merged_at=2026-11-10T09:00:00Z
q add PM-30; q set PM-30 state=done result.pr=722
q add PM-21; q set PM-21 state=done result.pr=717 merged_at=2026-11-10T09:00:00Z
q add PM-22; q set PM-22 state=done result.pr=718 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":718,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","merge_commit":"c","checks":[]}'
q add PM-23; q set PM-23 state=done result.pr=718 shipped_pr=718 merged_at=2026-11-10T09:00:00Z
q add PM-24; q set PM-24 state=done result.pr=719 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":719,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","url":"https://github.com/acme/elsewhere/pull/719"}'
q add PM-25; q set PM-25 state=done result.pr=719 merged_at=2026-11-10T09:00:00Z
q add PM-26; q set PM-26 state=queued result.pr=720
q add PM-27; q set PM-27 state=done result.pr=720 merged_at=2026-11-10T09:00:00Z
out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 an archived ticket on the PR that never took its criteria is not their owner: the live ticket takes them" \
  '[ "$(field PM-21 follow_on.length)" = 2 ] && [ "$(field PM-21 post_merge_by)" = null ] && [ "$(field PM-21 post_merge_read)" = 717 ] && [ "$(field PM-20 follow_on)" = null ]'
check "DS-796 a ticket done on a PR of the same number in another repo is not their owner either: the ticket on this repo takes them" \
  '[ "$(field PM-25 follow_on.length)" = 2 ] && [ "$(field PM-25 post_merge_by)" = null ] && [ "$(field PM-24 follow_on)" = null ] && [ "$(field PM-24 post_merge_read)" = null ]'
check "DS-796 a shared PR gives its owner the criteria of a read this pass, not those another ticket kept from before the last review" \
  '[ "$(field PM-28 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date at the production relay run\",\"place a test call on staging\"]" ] && [ "$(field PM-29 post_merge_by)" = "\"PM-28\"" ] && [ "$(field PM-29 follow_on)" = null ] && [ "$(grep -c "pr view 721 " "$T/gh-calls")" = 1 ]'
check "DS-796 a PR GitHub names under the renamed repo still gives its ticket the criteria" \
  '[ "$(field PM-30 follow_on.length)" = 2 ] && [ "$(field PM-30 post_merge_read)" = 722 ]'
check "DS-796 nor is a readmitted ticket, by its archived entry: the done ticket takes them and the queued one is left alone" \
  '[ "$(field PM-27 follow_on.length)" = 2 ] && [ "$(field PM-27 post_merge_by)" = null ] && [ "$(field PM-26 follow_on)" = null ] && [ "$(field PM-26 post_merge_read)" = null ] && [ "$(field PM-26 state)" = "\"queued\"" ]'
check "DS-796 an owner the pass does not read for itself is given its criteria by the ticket that reads the PR, before that one names it" \
  '[ "$(field PM-22 follow_on.length)" = 2 ] && [ "$(field PM-22 post_merge_read)" = 718 ] && [ "$(field PM-23 follow_on)" = null ] && [ "$(field PM-23 post_merge_by)" = "\"PM-22\"" ] && [ "$(grep -c "merge recorded: PM-22 (PR #718): 2 criteria" <<<"$out")" = 1 ]'

# Pass metrics: MX-2 collides with the running MX-1 on src/a.ts, and MX-3 is eligible while the memory
# gate holds every spawn.
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `5 / 8` |\n| Per-file collision budget | x | `1` |\n'; } > "$T/config-mx.md"
export DESK_CONFIG="$T/config-mx.md" DESK_QUEUE="$T/queue-mx.json" DESK_AUTOPILOT_STATE="$T/state-mx"; mkdir -p "$T/state-mx/logs" "$T/state-mx/triage"
printf '{"files_in_scope":["src/a.ts","src/b.ts"]}\n' > "$T/state-mx/triage/MX-1.json"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-mx/triage/MX-2.json"
printf '{"files_in_scope":["src/c.ts"]}\n' > "$T/state-mx/triage/MX-3.json"
q init mx; q set-batch concurrency=5 concurrency_by=user pass.collision_streak=9 pass.collision_warned=false
q add MX-1; q set MX-1 state=running branch=fix/MX-1 session_id=live-1
q add MX-2; q set MX-2 state=triaged branch=fix/MX-2 collides_with=MX-1
q add MX-3; q set MX-3 state=triaged branch=fix/MX-3
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
ml=$(tail -n 1 "$T/state-mx/passes.jsonl" 2>/dev/null)
check "DS-758 AC1 a pass appends one metrics line with its time, repo, batch, counts, spawns, duration and queue-write failures" \
  '[ "$(wc -l < "$T/state-mx/passes.jsonl")" -eq 1 ] && echo "$ml" | jq -e ".at and (.repo | type == \"string\") and has(\"batch\") and .running == 1 and .workers == [\"MX-1\"] and .eligible == 1 and .spawned == 0 and (.duration_ms | type == \"number\") and .queue_write_failures == 0 and (.held | keys) == [\"collision\",\"lock\",\"memory\",\"preview-build\",\"priority\",\"usage\",\"worktree\"]" >/dev/null'
check "DS-758 AC2 a ticket held for memory counts under memory, not collision" \
  'echo "$ml" | jq -e ".held.memory == 1 and .held.collision == 1" >/dev/null'
check "DS-758 the line names the held ticket, the running one holding it and the file" \
  'echo "$ml" | jq -e ".collisions == [{\"key\":\"MX-2\",\"with\":[\"MX-1\"],\"files\":[\"src/a.ts\"],\"holds\":[{\"file\":\"src/a.ts\",\"k\":1,\"with\":[\"MX-1\"]}]}]" >/dev/null'
check "the pass opens a stuck interval for each ticket a hold kept waiting, with its cause, from the pass's time" \
  '[ "$(jq -sc "map(select(.end == null) | [.key, .cause, .start == .recorded]) | sort" "$T/state-mx/stuck-intervals.jsonl")" = "[[\"MX-2\",\"collision\",true],[\"MX-3\",\"memory: low available\",true]]" ]'
check "DS-758 AC4 after nine such passes, this 10th one (1 of 5 running) carries the warning, stamped when written" \
  'echo "$ml" | jq -e ".concurrency == 5 and (.warning | test(\"^10 passes in a row .*MX-2 \\\\(behind MX-1 on src/a.ts\\\\)\")) and .warned_at >= .at" >/dev/null && echo "$out" | grep -q "^collision warning (sent to the check-in digest): 10 passes"'
check "DS-758 the queue's pass record carries the streak and the warning on to the next pass" \
  '[ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[10,true]" ]'
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-758 AC1 the next pass appends a second line" '[ "$(wc -l < "$T/state-mx/passes.jsonl")" -eq 2 ]'
check "DS-758 AC5 the 11th pass in a row gives no second warning" \
  '! tail -n 1 "$T/state-mx/passes.jsonl" | jq -e "has(\"warning\")" >/dev/null && [ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[11,true]" ]'
q set-batch concurrency=4 concurrency_by=user
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-758 AC6 a pass where it clears (1 of 4 running is 25%) resets the streak and the warning" \
  '[ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[0,false]" ]'
rm -f "$T/state-mx/passes.jsonl"; mkdir -p "$T/state-mx/passes.jsonl"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1); code=$?
check "DS-758 AC3 a metrics file that cannot be written: the pass completes and its report says so" \
  'echo "$out" | grep -q "metrics: this pass.s metrics line was not written to $T/state-mx/passes.jsonl" && echo "$out" | grep -q "^memory: vmmem=" && [ "$code" -ne 1 ] && [ "$(jq -r .pass.at "$DESK_QUEUE")" != null ]'

# DS-1181: at strict priority, PR-3 (low) is held behind PR-2 (high), which cannot start as it collides
# with the running PR-1. The hold waits on PR-2, not on the person.
{ cat "$T/config-mx.md"; printf '| Queue order: priority | x | `strict` |\n'; } > "$T/config-pr.md"
export DESK_CONFIG="$T/config-pr.md" DESK_QUEUE="$T/queue-pr.json" DESK_AUTOPILOT_STATE="$T/state-pr"; mkdir -p "$T/state-pr/logs" "$T/state-pr/triage"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-pr/triage/PR-1.json"
printf '{"files_in_scope":["src/a.ts"],"priority":"high"}\n' > "$T/state-pr/triage/PR-2.json"
printf '{"files_in_scope":["src/c.ts"],"priority":"low"}\n' > "$T/state-pr/triage/PR-3.json"
q init pr; q set-batch concurrency=5 concurrency_by=user
q add PR-1; q set PR-1 state=running branch=fix/PR-1 session_id=live-1
q add PR-2; q set PR-2 state=triaged branch=fix/PR-2 collides_with=PR-1
q add PR-3; q set PR-3 state=triaged branch=fix/PR-3
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
ml=$(tail -n 1 "$T/state-pr/passes.jsonl" 2>/dev/null)
check "DS-1181 AC1 the pass lists a priority hold under waiting with nothing for you to do, not WAITING ON YOU" \
  'echo "$out" | grep -A5 "^waiting, nothing for you to do:" | grep -q "^  PR-3: waits for PR-2, a higher priority" && ! echo "$out" | grep -A5 "^WAITING ON YOU:" | grep -q "PR-3"'
check "DS-1181 AC2 and prints no NOTIFY for it" '! echo "$out" | grep -q "NOTIFY"'
check "DS-1181 AC4 passes.jsonl records it as priority in held_by and held, with the higher key" \
  'echo "$ml" | jq -e ".held_by[\"PR-3\"] == \"priority\" and .held.priority == 1 and .priority == {\"PR-3\":\"PR-2\"}" >/dev/null'
check "DS-1181 AC5 the pass stamps the held ticket waiting, from this pass's holds" '[ "$(field PR-3 group.g)" = "\"waiting\"" ]'

# DS-1193: at one place a file and sweeps over 2 files, the running sweep SW-1 fills no place on src/a.ts,
# so SA-2 starts; SW-3 (labelled a sweep) waits while SR-1 runs on src/c.ts, until its wait passes 6 h.
{ cat "$T/config-mx.md"; printf '| Sweep: files in scope | x | `2` |\n| Sweep: wait limit (hours) | x | `6` |\n'; } > "$T/config-sw.md"
export DESK_CONFIG="$T/config-sw.md" DESK_QUEUE="$T/queue-sw.json" DESK_AUTOPILOT_STATE="$T/state-sw"; mkdir -p "$T/state-sw/logs" "$T/state-sw/triage"
printf '{"files_in_scope":["src/a.ts","src/b.ts","src/x.ts"]}\n' > "$T/state-sw/triage/SW-1.json"
printf '{"files_in_scope":["src/c.ts"]}\n' > "$T/state-sw/triage/SR-1.json"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-sw/triage/SA-2.json"
printf '{"files_in_scope":["src/c.ts","src/d.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SW-3.json"
q init sw; q set-batch concurrency=5 concurrency_by=user
q add SW-1; q set SW-1 state=running branch=fix/SW-1 session_id=live-1
q add SR-1; q set SR-1 state=running branch=fix/SR-1 session_id=live-2 "running_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
q add SA-2; q set SA-2 state=triaged branch=fix/SA-2
q add SW-3; q set SW-3 state=triaged branch=fix/SW-3
# SW-4, a sweep requeued after a start, keeps its first spawned_at and waits as a new one does. SH-5, a
# sweep handed off between sessions and held by SR-1 on src/c.ts, keeps src/h.ts from SN-6.
printf '{"files_in_scope":["src/c.ts","src/e.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SW-4.json"
printf '{"files_in_scope":["src/c.ts","src/h.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SH-5.json"
printf '{"files_in_scope":["src/h.ts"]}\n' > "$T/state-sw/triage/SN-6.json"
mkdir -p "$T/state-sw/handoffs"; git -C "$T/repo" worktree add -q -b fix/SH-5 "$T/wt/SH-5"
q add SW-4; q set SW-4 state=triaged branch=fix/SW-4 spawned_at=2026-11-01T10:00:00Z
q add SH-5; q set SH-5 state=triaged lane=A branch=fix/SH-5 "worktree=$T/wt/SH-5" handoff=pending handoff_stage=4b; hfile SH-5 4b "typecheck: pass"
q add SN-6; q set SN-6 state=triaged branch=fix/SN-6
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1193 AC3 a running sweep's files fill no place: SA-2 starts on src/a.ts beside it" '[ "$(field SA-2 state)" = "\"running\"" ]'
check "DS-1193 AC1 AC4 the labelled sweep is marked one, and waits while SR-1 runs on its src/c.ts, its wait recorded" \
  '[ "$(field SW-3 state)" = "\"triaged\"" ] && [ "$(field SW-3 sweep)" = true ] && [ "$(field SW-3 sweep_wait.since)" != null ]'
check "DS-1193 AC1 a running sweep is marked one too" '[ "$(field SW-1 sweep)" = true ]'
check "DS-1193 AC4 AC5 a requeued sweep, with its first spawned_at, waits with its wait recorded" \
  '[ "$(field SW-4 state)" = "\"triaged\"" ] && [ "$(field SW-4 sweep_wait.since)" != null ]'
check "DS-1193 a handed-off sweep keeps its places: SN-6 waits on src/h.ts" \
  '[ "$(field SH-5 handoff)" = "\"pending\"" ] && [ "$(field SN-6 state)" = "\"triaged\"" ]'
q set SW-3 "sweep_wait={\"since\":\"$(node -e 'console.log(new Date(Date.now() - 7 * 3600e3).toISOString())')\"}"
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1193 AC5 past the wait limit it starts, and the pass says once what it waited for, the handed-off SH-5 too" \
  '[ "$(field SW-3 state)" = "\"running\"" ] && [ "$(grep -c "SW-3: sweep stops waiting for SR-1, SH-5 to finish with its files: waited 7.0 h" <<<"$out")" = 1 ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
