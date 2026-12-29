#!/usr/bin/env bash
# suite: supervisor (what a pass, an unblock run or an idle step stopped at its limit had started)
# layer: L2
# supervisor.mjs over one batch (supervisor_setup.sh), each of the three stopped at a shortened limit
# while it waits on a child that has started more: all of it ends too, by force where it ignores the
# first signal, but for a job started detached, in a session of its own. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(dirname "$0")/supervisor_setup.sh"
export DESK_PASS_TIMEOUT_MS=9000 DESK_STOP_GRACE_MS=1000

# tree.sh <who>: a child that starts a job of its own (as spawn-worker.sh starts a worker, and still there
# itself), a lock holder, a holder deaf to TERM and one more deaf under desk_timeout, which puts it in a
# process group of its own. Each writes its pid to <who>.job, .lock, .deaf or .timed, and the child its
# own to <who>.child, then it waits on them.
cat > "$T/tree.sh" <<EOF
. "$B/desk-env.sh"
echo \$\$ > "$T/\$1.child"
desk_detach sh -c 'echo \$\$ > "\$0"; exec sleep 120' "$T/\$1.job" >/dev/null 2>&1 &
sh -c 'echo \$\$ > "\$0"; exec sleep 120' "$T/\$1.lock" &
sh -c 'trap "" TERM; echo \$\$ > "\$0"; exec sleep 120' "$T/\$1.deaf" &
desk_timeout 120 sh -c 'trap "" TERM; echo \$\$ > "\$0"; exec sleep 120' "$T/\$1.timed" &
wait
EOF
# up and ended <who> <name>: whether that process runs, or ran and has ended. With no pid neither holds.
up(){ [ -s "$T/$1.$2" ] && kill -0 "$(cat "$T/$1.$2")" 2>/dev/null; }
ended(){ [ -s "$T/$1.$2" ] && ! kill -0 "$(cat "$T/$1.$2")" 2>/dev/null; }
reap(){ local f; for f in "$T"/*.child "$T"/*.job "$T"/*.lock "$T"/*.deaf "$T"/*.timed; do [ -s "$f" ] && kill -9 "$(cat "$f")" 2>/dev/null; done; }
trap 'reap; stop_drivers "$T"; rm -rf "$T"' EXIT

# A pass that waits on tree.sh in its spawn loop, once, having kept its progress as a real one does.
cat > "$T/bin/pass.mjs" <<EOF
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
if (existsSync('$T/pass.hangs')) {
  rmSync('$T/pass.hangs');
  const now = Date.now();
  writeFileSync('$T/state/pass-progress.json', JSON.stringify({ at: new Date(now - 100).toISOString(), pid: process.pid, phases: { liveness: 100 }, step: 'spawn loop', since: now }));
  spawnSync('bash', ['$T/tree.sh', 'pass']);
}
const v = JSON.parse(readFileSync('$T/verdict.json', 'utf8'));
console.log(JSON.stringify(v));
process.exitCode = v.code;
EOF

queue true '{}' "$RUNNING"; verdict "$NOTHING"
touch "$T/pass.hangs"; out=$(tick)
check "DS-2094 AC1: a pass stopped at its limit ends its child and the lock holder that child started" 'ended pass child && ended pass lock'
check "DS-2094 AC2: one deaf to the first signal is stopped by force" 'ended pass deaf'
check "DS-2094 AC1, AC2: so is one that desk_timeout put in a process group of its own" 'ended pass timed'
check "DS-2094 AC3: a job started detached goes on" 'up pass job'
check "DS-2094 AC4: the log names the step the pass was in" 'grep -qF "pass.mjs timed out after 0.15 minutes, in its \"spawn loop\" step" "$LOG"'
check "DS-2094 AC6: the pass after it, which ends in time, has its exit code and report read" 'grep -q "pass: exit 10 (nothing_yet)" "$LOG" && grep -q "^no change this pass$" "$LOG"'

# The unblock pass's step, which every tick runs.
cp "$T/bin/unblock-pass.mjs" "$T/unblock-pass.saved"
cat > "$T/bin/unblock-pass.mjs" <<EOF
import { spawnSync } from 'node:child_process';
if (process.argv[2] === 'step') spawnSync('bash', ['$T/tree.sh', 'unblock']);
console.log(JSON.stringify({ lines: [] }));
EOF
out=$(tick)
check "DS-2094 AC5: an unblock run stopped at its limit ends what it started, but for its own job" 'ended unblock child && ended unblock lock && ended unblock deaf && ended unblock timed && up unblock job'
mv "$T/unblock-pass.saved" "$T/bin/unblock-pass.mjs"

# The maintenance step of an idle batch.
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":7}}}'
verdict '{"status":"idle","code":11,"message":"IDLE","waiting":[],"parked":[],"notify":false,"push":[]}'
out=$(tick)
check "the batch is idle" 'grep -q "batch b1 is idle" "$LOG"'
echo "import { spawnSync } from 'node:child_process'; spawnSync('bash', ['$T/tree.sh', 'idle']);" > "$T/bin/maintenance.mjs"
out=$(tick)
check "DS-2094 AC5: an idle step stopped at its limit ends what it started, but for its own job" 'ended idle child && ended idle lock && ended idle deaf && ended idle timed && up idle job'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
