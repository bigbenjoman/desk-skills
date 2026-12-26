#!/usr/bin/env bash
# suite: pass: spawns (refused spawn writes, the lock queue, person use, kept worktrees)
# layer: L3
# budget: 550 DS-1857 (43 of 86 pass launch sites times the unsplit 663 CPU s CI p90, plus 20% and fixture allowance)
# pass.mjs deciding what starts and what it settles itself: a spawn whose state=running write the queue
# refuses, a deep test lock queue and the person using this computer (DS-662, issue-1587), one queue write
# a pass (DS-757), and a kept worktree in use and the last worker's unpushed commits. What a pass settles
# itself is in tests/test_pass_spawns_settlements.sh. A part of the old tests/test_pass_spawns.sh, which
# keeps the opening sections; the others are tests/test_pass_spawns_cloud.sh,
# tests/test_pass_spawns_files.sh and tests/test_pass_spawns_screenshots.sh.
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
spawns_after_opening; spawns_cloud_stubs; spawns_cloud_qualified; spawns_trust_checkout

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
# While $T/lock-at-setup exists, setup fails and the queue is locked from then on.
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
if [ -e "$T/lock-at-setup" ]; then mkdir -p "\$DESK_QUEUE.lock"; echo $$ > "\$DESK_QUEUE.lock/pid"; echo "FAIL: no such branch"; exit 1; fi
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
check "DS-1965 AC5 the why-idle line gives the refused write as that ticket's reason" \
  'echo "$out" | grep -q "why idle: .*RR-1: its queue write was refused, so no worker was started: queue.json is locked by pid 1" && ! echo "$out" | grep -q "no reason recorded"'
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
check "DS-1965 AC5 and so for a cloud start's refused write" \
  'echo "$out" | grep -q "why idle: .*RR-4: its queue write was refused, so no cloud session was started: queue.json is locked by pid 1"'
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
# A park the spawn loop makes is written as the pass ends: refused then, its ticket still waits.
q add RR-7; q set RR-7 state=triaged lane=A branch=fix/RR-7
touch "$T/lock-at-setup"; out=$(DESK_QUEUE_LOCK_WAIT_MS=200 node "$B/pass.mjs" 2>&1); rm -f "$T/lock-at-setup"; rm -rf "$DESK_QUEUE.lock"
check "DS-1965 AC5 a park refused as the pass ends is that ticket's reason on the why-idle line" \
  '[ "$(field RR-7 state)" = "\"triaged\"" ] && echo "$out" | grep -q "RR-7: queue write refused, not recorded — park" && echo "$out" | grep -q "why idle: .*RR-7: its queue write was refused, so its park was not recorded: the queue is locked by pid" && ! echo "$out" | grep -q "no reason recorded"'
q set RR-7 state=done

# ---- One slot, and a ticket that holds without starting: the slot goes to the next ticket --------------
# SL-1's killed session left a process in its group, working outside its worktree; SL-3's handoff waits for a
# run on its branch that holds a claim. Neither takes the batch's one slot from a fresh ticket.
SLQ="$DESK_QUEUE" SLS="$DESK_AUTOPILOT_STATE"
export DESK_QUEUE="$T/queue-sl.json" DESK_AUTOPILOT_STATE="$T/state-sl"; mkdir -p "$T/state-sl/logs" "$T/state-sl/tickets" "$T/state-sl/handoffs" "$T/state-sl/workers"
: > "$T/rr-spawns"; q init sl; q set-batch concurrency=1
sl_config(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `%s` |\n| Independent activity during a hold | `off` | `on` |\n' "$1"; } > "$T/config-sl.md"; }
sl_config '1 / 3'
sl_pass(){ out=$(DESK_CONFIG="$T/config-sl.md" node "$B/pass.mjs" 2>&1); }
# sl_claim <state> <branch>: the claims this computer holds, one, of a run in this repo.
sl_claim(){ mkdir -p "$HOME/.desk-autopilot/machine/claims"; node -e 'const [f, state, branch, dir] = process.argv.slice(1); const at = (ms) => new Date(Date.now() + ms).toISOString();
  require("fs").writeFileSync(f, JSON.stringify({ v: 1, epoch: 1, claims: [{ id: "C-1", epoch: 1, repo: "acme/widgets", repo_dir: dir, branch, ticket: "SL-9", activity: "review", head: "a".repeat(40), revision: "7", pr: null, session: "sid-claim",
    worktree: "/", runs: "/none", pool: null, debit: {}, slots: { process: 1, test: 0 }, read_only: true, state, owner: { pid: 1, start: "x" }, group: null, reserved_at: at(-1000), expires_at: at(3600000), acked_at: at(-1000), why: null,
    ...(state === "ended" ? { ended_at: at(0), outcome: "done", spend: {} } : {}) }] }))' "$HOME/.desk-autopilot/machine/claims/claims.json" "$1" "$2" "$T/desk/repos/acme__widgets"; }
git -C "$T/repo" worktree add -q -b fix/SL-1 "$T/wt/SL-1"
( cd / && perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' bash -c 'sleep 300 >/dev/null 2>&1 & echo "$$ $!" > "$0"' "$T/sl-left" )
read -r SLGROUP SLCHILD < "$T/sl-left"; echo "$SLGROUP sess-sl1" > "$T/state-sl/workers/SL-1.pid"
q add SL-1; q set SL-1 state=triaged lane=A branch=fix/SL-1 "worktree=$T/wt/SL-1" session_id=sess-sl1 resume=pending resume_why=x
q add SL-2; q set SL-2 state=triaged lane=A branch=fix/SL-2
sl_pass
check "a resume held for its last session's leftover process takes no slot: the fresh ticket after it starts" \
  '[ "$(spawns_of SL-1)" = 0 ] && [ "$(field SL-1 resume)" = "\"pending\"" ] && [ "$(spawns_of SL-2)" = 1 ] && [ "$(field SL-2 state)" = "\"running\"" ]'
check "and the pass names the process that holds it" 'echo "$out" | grep -qF "SL-1: WORKTREE IN USE" && echo "$out" | grep -qF "pid $SLCHILD is left in process group $SLGROUP"'
kill "$SLCHILD"; q set SL-2 state=done session_id=null
sl_pass
check "with that process gone it resumes, and its worktree hold is dropped" 'grep -qx "SL-1 resume=yes stage=" "$T/rr-spawns" && [ "$(field SL-1 worktree_busy)" = null ]'
q set SL-1 state=done session_id=null
git -C "$T/repo" worktree add -q -b fix/SL-3 "$T/wt/SL-3"
q add SL-3; q set SL-3 state=triaged lane=A branch=fix/SL-3 "worktree=$T/wt/SL-3" handoff=pending handoff_stage=4b; hfile SL-3 4b "typecheck: pass"
q add SL-4; q set SL-4 state=triaged lane=A branch=fix/SL-4
sl_claim running fix/SL-3; sl_pass
check "a handoff held as it starts gives its slot back: the fresh ticket after it starts" \
  'echo "$out" | grep -qF "SL-3: its independent review at" && [ "$(spawns_of SL-3)" = 0 ] && [ "$(field SL-3 handoff)" = "\"pending\"" ] && [ "$(spawns_of SL-4)" = 1 ]'
q set SL-4 state=done session_id=null; sl_pass
check "with nothing else to start, the why-idle line gives that handoff its reason" 'echo "$out" | grep -q "why idle: .*SL-3: " && ! echo "$out" | grep -q "no reason recorded"'
q set SL-3 state=done
# A claimed run fills one of the repo's workers: with it and batch X-1's one, a cap of two leaves no room.
sl_config '1 / 2'; q add SL-5; q set SL-5 state=triaged lane=A branch=fix/SL-5
sl_claim running fix/SL-9; sl_pass
check "a claimed run counts against the worker cap" '[ "$(spawns_of SL-5)" = 0 ] && [ "$(field SL-5 state)" = "\"triaged\"" ]'
sl_claim ended fix/SL-9; sl_pass
check "and once its claim ends the ticket starts" '[ "$(spawns_of SL-5)" = 1 ]'
rm -rf "$HOME/.desk-autopilot/machine/claims"
export DESK_QUEUE="$SLQ" DESK_AUTOPILOT_STATE="$SLS"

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
# DS-1914: with a load limit set and the last two samples over it, the sibling batch's running X-9 keeps
# every local start back, a pending handoff's included; one new sample under it lets the next pass start.
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `8 / 8` | test |\n| `load-limit-per-core` | `2` | test |\n' > "$T/machine-ld.md"
mkdir -p "$T/leases-ld"
ld_sample(){ node -e 'const [f, min, load] = process.argv.slice(1); require("fs").appendFileSync(f, `${JSON.stringify({ at: new Date(Date.now() - min * 60e3).toISOString(), load_1m: +load, cores: 18 })}\n`)' "$T/leases-ld/load.jsonl" "$1" "$2"; }
ld_pass(){ out=$(AUTOPILOT_MACHINE_LOAD=on DESK_LEASE_DIR="$T/leases-ld" DESK_MACHINE="$T/machine-ld.md" node "$B/pass.mjs" 2>&1); }
git -C "$T/repo" worktree add -q -b fix/LD-2 "$T/wt/LD-2"
q add LD-1; q set LD-1 state=triaged lane=A branch=fix/LD-1
q add LD-2; q set LD-2 state=triaged lane=A branch=fix/LD-2 "worktree=$T/wt/LD-2" handoff=pending handoff_stage=7; hfile LD-2 7 "typecheck: pass"
ld_sample 7 60; ld_sample 2 73; ld_pass
check "DS-1914 AC1 AC6 over the limit twice, neither a new ticket nor a handoff starts, and the running worker is left" \
  '[ $(( $(spawns_of LD-1) + $(spawns_of LD-2) )) = 0 ] && [ "$(x1field X-9 state)" = "\"running\"" ]'
check "DS-1914 AC2 the report and the record desk-q reads give the load, the cores and the limit" \
  'echo "$out" | grep -qF "load 73 on 18 cores (4.1 a core), over the limit of 2 a core" && [ "$(bfield pass.hold.cause)" = "\"load\"" ]'
ld_sample 0 20; ld_pass
check "DS-1914 AC4 a new sample under the limit: the next pass starts both" '[ "$(spawns_of LD-1)" = 1 ] && [ "$(spawns_of LD-2)" = 1 ]'
for k in LD-1 LD-2; do q set "$k" state=done session_id=null; done
# With host-reserve-gb set, a computer whose memory, swap or disk cannot be read, or whose swap
# grows, starts nothing and leaves the sibling batch's X-9 running; once clear it starts one worker, not
# both. An account the profile gives another computer starts nothing here either.
hp_machine(){ printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `8 / 8` | test |\n%s\n' "$1" > "$T/machine-hp.md"; }
hp_machine '| `host-reserve-gb` | `8` | test |'
mkdir -p "$T/leases-hp"
hp_samples(){ node -e 'const [f, ...swap] = process.argv.slice(1); require("fs").writeFileSync(f, swap.map((s, i) => `${JSON.stringify({ at: new Date(Date.now() - (swap.length - i) * 4 * 60e3).toISOString(), load_1m: 1, cores: 18, mem_avail_gb: 60, swap_used_gb: +s, disk_free_gb: 500, workers: 1, trees_gb: [1] })}\n`).join(""))' "$T/leases-hp/load.jsonl" "$@"; }
hp_pass(){ out=$(AUTOPILOT_MACHINE_LOAD=on DESK_LEASE_DIR="$T/leases-hp" DESK_MACHINE="$T/machine-hp.md" node "$B/pass.mjs" 2>&1); }
hp_spawns(){ echo $(( $(spawns_of HP-1) + $(spawns_of HP-2) )); }
for k in HP-1 HP-2; do q add "$k"; q set "$k" state=triaged lane=A "branch=fix/$k"; done
hp_pass
check "DS-1894 AC2 with no reading of the computer, nothing starts and the running worker is left" \
  '[ "$(hp_spawns)" = 0 ] && [ "$(x1field X-9 state)" = "\"running\"" ] && echo "$out" | grep -qF "host pressure: unknown, no sample in the last 15 minutes: no new local worker starts" && [ "$(bfield pass.hold.cause)" = "\"pressure\"" ]'
hp_samples 1 4; hp_pass
check "DS-1894 AC2 swap grew 3 GB: nothing starts, the budget drops under the one running, and it is left running" \
  '[ "$(hp_spawns)" = 0 ] && [ "$(x1field X-9 state)" = "\"running\"" ] && [ "$(jq .budget "$T/leases-hp/host-pressure.json")" = 0 ] && echo "$out" | grep -qF "swap in use grew 3 GB to 4 GB"'
hp_samples 4 4; hp_pass
check "DS-1894 AC3 one clear reading gives no slot back" '[ "$(hp_spawns)" = 0 ] && [ "$(jq .budget "$T/leases-hp/host-pressure.json")" = 0 ]'
node -e 'const fs = require("fs"), f = process.argv[1]; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), budget: 1, clear_since: new Date(Date.now() - 16 * 60e3).toISOString() }))' "$T/leases-hp/host-pressure.json"
hp_pass
check "DS-1894 AC3 after 15 clear minutes one slot is back: one of the two starts, beside the one running" \
  '[ "$(hp_spawns)" = 1 ] && [ "$(jq .budget "$T/leases-hp/host-pressure.json")" = 2 ]'
for k in HP-1 HP-2; do q set "$k" state=done session_id=null; done
q add HP-3; q set HP-3 state=triaged lane=A branch=fix/HP-3
hp_machine '| `shared-accounts` | `pool@example.test until soon owner elsewhere` | test |'; hp_pass
check "DS-1894 AC1 a shared account rule that does not show this computer owns the account starts nothing" \
  '[ "$(spawns_of HP-3)" = 0 ] && echo "$out" | grep -qF "the shared account rule holds every spawn on this computer" && [ "$(bfield pass.hold.cause)" = "\"pool\"" ]'
hp_machine '| `host-reserve-gb` | `8` | test |
| `shared-accounts` | `pool@example.test` | test |'; hp_samples 4 4; hp_pass
check "DS-1894 AC1 with capacity measured, a shared account with no owner named starts nothing until one is" \
  '[ "$(spawns_of HP-3)" = 0 ] && [ "$(bfield pass.hold.cause)" = "\"pool\"" ]'
# Rolling both rows back gives a waiting ticket its start again, but not one held for its own reason.
q add HP-4; q set HP-4 state=triaged lane=A branch=fix/HP-4; q park HP-4 "its result is not verified"
hp_machine ''; hp_pass
check "DS-1894 with both rows off again, it starts as before" '[ "$(spawns_of HP-3)" = 1 ]'
check "DS-1894 and unverified work stays held" '[ "$(spawns_of HP-4)" = 0 ] && [ "$(field HP-4 state)" = "\"parked\"" ]'
q set HP-4 state=done session_id=null
q set HP-3 state=done session_id=null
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


echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
