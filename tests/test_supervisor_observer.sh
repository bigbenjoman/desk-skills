#!/usr/bin/env bash
# suite: supervisor and the shadow observer (one detached run once passes have ended)
# layer: L2
# budget: 125 DS-2082 (41 CPU s measured on an M5 Pro, times three for a CI runner)
# covers: desk/bin/supervisor.mjs desk/bin/model-router-observer-run.mjs desk/bin/model-router-observe.mjs
# supervisor.mjs over one batch (supervisor_setup.sh), its pass a fake that records its decisions as a real one does.
# The observer it runs is a stand-in that logs each run to $T/observe.calls and then, by $T/observe.mode, answers,
# hangs, crashes, or is the real one over this suite's state. Scratch HOME only; no network, no model call.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(cd "$(dirname "$0")" && pwd)/supervisor_setup.sh"
export DESK_USAGE_DIR="$T/usage" DESK_WAKE_GAP_MS=0
RUN="$T/state/model-router-observer.json"; LOCK="$T/state/model-router-observer.lock"
mkdir -p "$T/usage"
echo "appendFileSync(E.stateDir() + '/pass-decisions.jsonl', '{}\\n');" >> "$T/bin/pass.mjs"
rm "$T/bin/model-router-observe.mjs" "$T/bin/model-router-observer-run.mjs"
cp "$B/model-router-observer-run.mjs" "$T/bin/"
cat > "$T/bin/model-router-observe.mjs" <<EOF
import { appendFileSync, readFileSync } from 'node:fs';
import { observe } from '$B/model-router-observe.mjs';
import { isMain } from './is-main.mjs';
export * from '$B/model-router-observe.mjs';
if (isMain(import.meta.url, process.argv[1])) {
  appendFileSync('$T/observe.calls', \`\${process.env.DESK_BATCH ?? '-'}\\n\`);
  const mode = readFileSync('$T/observe.mode', 'utf8').trim();
  if (mode === 'hang') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
  if (mode === 'crash') throw new Error('no such module');
  const r = mode === 'real' ? await observe() : { observed: 0 };
  console.log(JSON.stringify(r));
  process.exit(r.error ? 1 : 0);
}
EOF
mode(){ echo "$1" > "$T/observe.mode"; }
# observing <observe block>: the observer's settings, or none of them with no block.
observing(){ printf '{"observe":%s}\n' "${1:-null}" > "$T/usage/model-router.json"; }
ON='{"activated_at":"2026-12-01T00:00:00Z","retention_days":30}'
runs(){ count "$T/observe.calls"; }
passes(){ count "$T/pass.calls"; }
field(){ jq -r "$1" "$RUN" 2>/dev/null; }
# ended: waits (at most 20s) until no run is going and the last one has said it ended.
ended(){ local i=0; until { [ ! -e "$LOCK" ] && [ "$(field .ended_at)" != null ]; } || [ $i -ge 200 ]; do sleep 0.1; i=$((i + 1)); done; }
queue true '{}' "$RUNNING"; verdict "$NOTHING"; mode ok

# ---- AC2: off, whichever way it is off
out=$(tick); observing; out="$out$(tick)"
observing '{"activated_at":"2026-12-01T00:00:00Z","until":"2026-12-02T00:00:00Z","retention_days":30}'; out="$out$(tick)"
observing '{"activated_at":"soon"}'; out="$out$(tick)"
sleep 1
check "AC2: with no settings, no observe block, its window over or settings it cannot use, passes end and no run starts" '[ "$(passes)" = 4 ] && [ "$(runs)" = 0 ] && [ ! -e "$RUN" ]'

# ---- AC1: on
observing "$ON"; out=$(tick); waitlines "$T/observe.calls" 1; ended
check "AC1: with it on, a pass that ended is followed by one run, with no person in it" '[ "$(passes)" = 5 ] && [ "$(runs)" = 1 ] && [ "$(field .error)" = null ]'
# A batch its session runs: this tick runs no pass of its own.
queue null '{}' "$RUNNING"; out=$(tick); sleep 1; none=$(runs)
echo '{}' >> "$T/state/pass-decisions.jsonl"; out=$(tick); waitlines "$T/observe.calls" 2; ended
check "AC1: a pass a session ran is followed by one too, and a tick with no pass since the last run by none" '[ "$(passes)" = 5 ] && [ "$none $(runs)" = "1 2" ]'
queue true '{}' "$RUNNING"
XQ="$DESK_HOME/repos/acme__widgets/batches/X-1/queue.json"; mkdir -p "$(dirname "$XQ")"; echo '{"version":1,"batch":"X-1","tickets":{}}' > "$XQ"
: > "$T/observe.calls"
out=$(cd "$T/repo" && env -u DESK_AUTOPILOT_STATE -u DESK_QUEUE node "$T/bin/model-router-observer-run.mjs" 2>&1)
check "AC1: a run observes every batch of the repo, each as itself" '[ "$(tr "\n" " " < "$T/observe.calls")" = "- X-1 " ]'

# ---- AC3, AC4: slow
: > "$T/observe.calls"; mode hang; before=$(passes)
out=$(DESK_OBSERVER_LIMIT_MS=15000 tick); waitlines "$T/observe.calls" 1; going=$([ -e "$LOCK" ] && echo yes)
out=$(tick); out="$out$(tick)"
check "AC3: a run that hangs holds up no tick: the next passes run while it is still going" '[ "$going" = yes ] && [ -e "$LOCK" ] && [ "$(passes)" = $((before + 3)) ]'
check "AC4: and no second run starts for the repo while it does" '[ "$(runs)" = 1 ]'
ended
check "AC3: it is stopped at its limit, and says so" '[ ! -e "$LOCK" ] && [ "$(field .error)" = "the observer was stopped after 15 seconds" ]'
mode ok; out=$(tick); waitlines "$T/observe.calls" 2; ended
check "AC4: once it is over, the next pass is followed by a run again" '[ "$(runs)" = 2 ]'

# ---- AC3: failing
mode crash; before=$(passes); out=$(tick); rc=$?; waitlines "$T/observe.calls" 3; ended
check "AC3: one that crashes changes no tick, and leaves its error" '[ $rc = 0 ] && [ "$(passes)" = $((before + 1)) ] && [ "$(field .error)" = "the observer ended with exit 1: Error: no such module" ]'
mode real; : > "$T/usage/model-router-observer"; before=$(passes); out=$(tick); rc=$?; waitlines "$T/observe.calls" 4; ended
check "AC3: nor does one that cannot write its store" '[ $rc = 0 ] && [ "$(passes)" = $((before + 1)) ] && field .error | grep -q "^the observer store cannot be made: "'
rm "$T/usage/model-router-observer"; was=$(field .error_at); out=$(tick); waitlines "$T/observe.calls" 5; ended
check "a run that goes well keeps the last error, with the time it was met" '[ -d "$T/usage/model-router-observer" ] && [ "$(field .error_at)" = "$was" ]'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
