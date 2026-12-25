#!/usr/bin/env bash
# suite: supervisor capacity checks (a held pool looked at again with no worker running)
# layer: L2
# budget: 140 DS-1868 (46 CPU s measured on an M5 Pro, times three for a CI runner)
# supervisor.mjs over one batch (supervisor_setup.sh) whose one ticket waits for OpenCode Go. The fake pass
# reads the pool through the real start gate (go-usage.mjs goStartGate) with $T/go.json as OpenCode's
# answer, writes the real decision line, and starts work only where the gate lets it: $T/events holds each
# read and each start in order. A tick that ends with a check due soon stays, waiting for it, so each runs
# in the background and is ended by hand. Scratch HOME only; no network, no model call.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(cd "$(dirname "$0")" && pwd)/supervisor_setup.sh"
export DESK_USAGE_DIR="$T/usage" DESK_WAKE_GAP_MS=0
CHECK="$T/state/supervisor.check.json"; WAIT="$T/state/supervisor.check.wait"; EX="$T/state/exits"
mkdir -p "$EX" "$T/usage"
cat > "$T/bin/pass.mjs" <<EOF
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { goStartGate } from './go-usage.mjs';
import { appendPassDecisions, passRecord } from './pass-decisions.mjs';
const say = (w) => appendFileSync('$T/events', \`\${w}\\n\`);
say('pass');
while (existsSync('$T/pass.waits')) await new Promise((r) => setTimeout(r, 100));
if (existsSync('$T/pass.dies')) process.exit(1);
const sub = { tool: 'opencode-go', name: 'main', dir: '$T/main.key', model: 'opencode-go/kimi-k3' };
const check = async () => { say('read'); return { at: Date.now(), ...JSON.parse(readFileSync('$T/go.json', 'utf8')) }; };
const g = await goStartGate(sub, { subs: [sub], ledger: '$T/ledger.jsonl', rows: [], check });
say(g.why ? 'held' : 'work');
const pool = { login: 'main', vendor: 'go' };
appendPassDecisions('$T/state', passRecord({ at: new Date().toISOString(), repo: 'acme__widgets', everyMs: 180000,
  candidates: [g.why ? { key: 'A', kind: 'new', verdict: 'held', reason: 'no-login', stage: '0', pool } : { key: 'A', kind: 'new', verdict: 'started', reason: 'started', ...pool }],
  usageHold: g.why ? { vendor: 'go', login: { name: 'main' }, type: g.window, resetsAt: g.resetsAt, reading: g.claude } : null }));
console.log('$NOTHING');
process.exitCode = 10;
EOF
answer(){ node -e 'const [f, limited, secs] = process.argv.slice(1); const w = { used: limited === "full" ? 100 : 5, limited: limited === "full", status: "ok", resetsAt: Math.ceil(Date.now() / 1000) + Number(secs) };
  require("fs").writeFileSync(f, JSON.stringify(limited === "down" ? { state: "error", why: "OpenCode answered HTTP 503" } : { state: "accepted", usage: { five_hour: w, seven_day: null, monthly: null } }))' "$T/go.json" "$1" "${2:-3600}"; }
events(){ tr '\n' ' ' < "$T/events"; }
n_of(){ grep -c "^$1\$" "$T/events"; }
field(){ jq -r "$1" "$CHECK" 2>/dev/null; }
# due <seconds>: the kept check falls due that many seconds from now, as if set a minute ago.
due(){ node -e 'const fs = require("fs"), [f, s] = process.argv.slice(1), c = JSON.parse(fs.readFileSync(f, "utf8")); c.due_at = new Date(Date.now() + s * 1000).toISOString(); fs.writeFileSync(f, JSON.stringify(c))' "$CHECK" "$1"; }
# past: the hold's reset is an hour ago by this clock, with no answer since.
past(){ node -e 'const fs = require("fs"), d = process.argv[1], f = d + "/" + fs.readdirSync(d).find((x) => x.startsWith("go-hold.")), h = JSON.parse(fs.readFileSync(f, "utf8")); h.resetsAt = Math.floor(Date.now() / 1000) - 3600; h.tried_at = h.retry_at = null; fs.writeFileSync(f, JSON.stringify(h))' "$T/usage"; }
until_true(){ local i=0; until eval "$1" || [ $i -ge 600 ]; do sleep 0.1; i=$((i + 1)); done; }
bg(){ (tick >/dev/null 2>&1) & J=$!; }
# held_tick: a tick that ends waiting for its check, left waiting.
held_tick(){ rm -f "$WAIT"; bg; until_true '[ -s "$WAIT" ]'; }
end_wait(){ kill -9 "$(jq -r .pid "$WAIT")" 2>/dev/null; wait "$J" 2>/dev/null; }
# answered: the waiting tick has ended, and the one it started has run its round and let the tick lock go.
answered(){ wait "$J"; until_true '[ ! -e "$CHECK" ] && [ ! -e "$T/state/supervisor.tick.lock" ]'; }
# left: the seconds until the kept check is due.
left(){ node -e 'console.log(Math.round((Date.parse(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).due_at) - Date.now()) / 1000))' "$CHECK"; }
: > "$T/events"
queue true '{}' '{"A":{"key":"A","state":"triaged"}}'

# ---- AC1: no worker, and the reset comes due between two intervals
answer full 60
held_tick
check "AC1: a pass the pool's limit holds keeps its reset as the batch's next check" '[ "$(events)" = "pass read held " ] && [ "$(field .event)" = reset ] && [ "$(field .pool.login)" = main ] && [ -n "$(field .due_at)" ]'
answer free; due 0; answered
check "AC1: the timer wakes one pass, which reads that pool before it starts anything" '[ "$(events)" = "pass read held pass read work " ]'
check "AC1: the log names the check, and nothing is left to wake for" 'grep -q "capacity check due (reset): go main, reset " "$LOG" && [ ! -e "$CHECK" ] && [ ! -e "$WAIT" ]'

# ---- AC2: the waiting process dies, workers exit in a burst, and two ticks start at once
: > "$T/events"; answer full 60; held_tick
end_wait; answer free; due -1
for i in 1 2 3 4 5; do printf '{}\n' > "$EX/A.$i.json"; done
bg; J1=$J; bg; wait "$J1" "$J"
check "AC2: after a restart a burst of exits and the due check get one pass between them" '[ "$(events)" = "pass read held pass read work " ]'
check "AC2: every exit is consumed and the check answered" '[ -z "$(ls -A "$EX")" ] && [ ! -e "$CHECK" ]'
# An interval's tick runs nothing for a minute after exits were consumed, unless a check is due by then.
quiet="$(cat "$T/state/supervisor.wake")"; : > "$T/events"; answer full 60; rm -f "$T/state/supervisor.wake"
held_tick; end_wait; printf '%s\n' "$quiet" > "$T/state/supervisor.wake"
held_tick; end_wait; n=$(n_of pass)
answer free; due -1; out=$(tick)
check "AC2: the quiet minute after a burst never swallows a due check" '[ "$n" = 1 ] && [ "$(events)" = "pass read held pass read work " ]'
rm -f "$T/state/supervisor.wake"
# The pass a due check wakes dies: the check is kept and tried again.
: > "$T/events"; answer full 60; held_tick; end_wait; due -1; touch "$T/pass.dies"
held_tick
check "AC2: a due check whose pass died is put off, not lost" '[ "$(n_of pass)" = 2 ] && [ "$(field .event)" = retry ] && [ "$(field .tries)" = 1 ] && [ "$(field .pool.login)" = main ]'
rm -f "$T/pass.dies"; answer free; due 0; answered
check "AC2: the next one answers it" '[ "$(events)" = "pass read held pass pass read work " ] && [ ! -e "$CHECK" ]'

# ---- AC3: the clock is past the reset and OpenCode does not answer
: > "$T/events"; answer full 60; held_tick; end_wait
past; answer down; held_tick; end_wait
check "AC3: past the reset with no answer, the pool stays held and is retried" '[ "$(events)" = "pass read held pass read held " ] && [ "$(field .event)" = retry ]'
held_tick; end_wait
check "AC3: an interval's pass inside the wait reads nothing and stays held" '[ "$(events)" = "pass read held pass read held pass held " ]'
# ---- rollback: with the wake's record gone, unverified work is still held
out=$(sup install); rm -f "$CHECK"; past; held_tick
check "rollback: with no check kept, the hold still stands on a failed read" '[ "$(n_of work)" = 0 ] && [ "$(tail -1 "$T/events")" = held ]'
# A tick that starts another ends only once its check is due, so one ended well before then starts none.
calls=$(n_of pass); due 60; out=$(sup uninstall); wait "$J"
check "rollback: an uninstall ends the wait long before its check is due, and no pass follows" '[ "$(left)" -gt 20 ] && [ "$(n_of pass)" = "$calls" ] && [ ! -e "$WAIT" ]'
out=$(sup install); rm -f "$CHECK" "$T"/usage/go-hold.*; answer full 60; touch "$T/pass.waits"; bg
until_true '[ "$(n_of pass)" -gt "$calls" ]'; out=$(sup uninstall); rm -f "$T/pass.waits"; wait "$J"
check "rollback: an uninstall while a pass runs leaves its tick waiting for no check" '[ "$(field .event)" = reset ] && [ "$(left)" -gt 20 ] && [ "$(n_of pass)" = $((calls + 1)) ] && [ ! -e "$WAIT" ]'
queue false '{}' '{"A":{"key":"A","state":"triaged"}}'; out=$(tick)
check "a batch taken back from the supervisor leaves no check to wake for" '[ ! -e "$CHECK" ]'

# ---- a merge wakes a tick for what it unblocks
mkdir -p "$HOME/.desk-autopilot/acme__widgets"
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":5}},"B":{"key":"B","state":"parked","held_by":"A","park":{"kind":"hold","question":"held by orchestrator: blocked by A"}}}'
out=$(cd "$T/repo" && node "$B/queue.mjs" merged A --pr 5 2>&1)
check "a merge recorded for a blocker wakes the batch of the ticket held behind it" 'ls "$HOME/.desk-autopilot/acme__widgets/exits" | grep -Eq "^B\.[0-9]+w\.json$" && grep -q unblocked "$HOME"/.desk-autopilot/acme__widgets/exits/B.*w.json'
queue true '{}' '{"A":{"key":"A","state":"done","result":{"pr":5}},"C":{"key":"C","state":"done","done_by":{"pr":5}},"D":{"key":"D","state":"parked","held_by":"C","park":{"kind":"hold","question":"held by orchestrator: blocked by C"}}}'
out=$(cd "$T/repo" && node "$B/queue.mjs" merged A --pr 5 2>&1)
check "and so does one for a ticket held behind another that PR finished" 'ls "$HOME/.desk-autopilot/acme__widgets/exits" | grep -Eq "^D\.[0-9]+w\.json$"'
XQ="$DESK_HOME/repos/acme__widgets/batches/X-1/queue.json"; mkdir -p "$(dirname "$XQ")"
behind(){ printf '{"key":"%s","state":"parked","held_by":"%s","held_outside":"%s","outside_read":"2026-12-24T00:00:00.000Z","park":{"kind":"hold","question":"held by orchestrator: blocked by %s"}}' "$1" "$2" "$2" "$2"; }
printf '{"version":1,"batch":"X-1","supervised":true,"tickets":{"E":%s,"F":%s,"G":%s}}\n' "$(behind E A)" "$(behind F EP-1)" "$(behind G Z)" > "$XQ"
printf '{"version":1,"batch":"EP-1","epic":"EP-1","feature":true,"supervised":true,"promotion":{"pr":9},"tickets":{"A":{"key":"A","state":"done","result":{"pr":5}}}}\n' > "$DESK_QUEUE"
out=$(cd "$T/repo" && node "$B/queue.mjs" merged A --pr 5 2>&1); first=$(ls "$HOME/.desk-autopilot/acme__widgets/exits" | cut -d. -f1 | tr '\n' ' ')
out=$(cd "$T/repo" && node "$B/queue.mjs" set-batch "promotion.merged_at=2026-12-24T01:00:00Z" 2>&1); both=$(ls "$HOME/.desk-autopilot/acme__widgets/exits" | cut -d. -f1 | tr '\n' ' ')
check "a merge wakes another batch of the repo for the ticket it holds behind it, and an epic PR's merge for one behind the epic" '[ "$first" = "B D E " ] && [ "$both" = "B D E F " ]'
# The merge driver records the epic PR's merge through the same command: its child lands with it, so what waits on the child is woken again.
rm -f "$HOME"/.desk-autopilot/acme__widgets/exits/*
printf '{"version":1,"batch":"EP-1","epic":"EP-1","base":"feat/ep-1","supervised":true,"promotion":{"pr":9},"tickets":{"A":{"key":"A","state":"done","result":{"pr":5},"merged_at":"2026-12-24T00:30:00Z"},"Z":{"key":"Z","state":"done","result":{"pr":6},"merged_at":"2026-12-24T02:00:00Z"}}}\n' > "$DESK_QUEUE"
out=$(cd "$T/repo" && node "$B/queue.mjs" set-batch --if-promotion-pr 9 "promotion.merged_at=2026-12-24T01:00:00Z" 2>&1); got=$(ls "$HOME/.desk-autopilot/acme__widgets/exits" | cut -d. -f1 | tr '\n' ' ')
check "an epic PR's merge wakes what waits on the epic and on the child it carried, not on one merged after it" '[ "$got" = "E F " ]'
# An idle batch runs its pass on that wake, though nothing in its own queue changed.
: > "$T/events"; rm -f "$CHECK" "$T"/usage/go-hold.* "$T/state/supervisor.wake"; answer free
queue true '{}' "{\"B\":$(behind B Z)}"
out=$(tick); n=$(n_of pass); out=$(tick); idle=$(n_of pass)
printf '{"wake":"unblocked","ticket":"B"}\n' > "$EX/B.1w.json"; out=$(tick)
check "an idle batch passes for a ticket a merge may have unblocked, and asks about its blocker again" '[ "$n $idle $(n_of pass)" = "1 1 2" ] && [ "$(jq -r .tickets.B.outside_read "$DESK_QUEUE")" = null ]'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
