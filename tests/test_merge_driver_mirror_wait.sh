#!/usr/bin/env bash
# suite: merge driver: waits on the GitHub mirror and confirms live before each write (DS-1266)
# layer: L2
# merge-driver-lib.sh's waits and write guards, sourced on their own, with a stub mirror in place of
# mirror/reads.mjs and mirror/mirror.mjs (its `look` answers a scripted mode and sequence number, each `wait`
# the next line of a script: the number passing, a timeout, or the mirror going down), a fake clock that each timed slice
# advances, and a gh on PATH that logs every call and answers `pr view` from a JSON file. With mirror reads
# on, an idle wait sends GitHub nothing and has no timer until the mirror records a change; a busy wait
# ends on one; a mirror down falls back to the timed pause, logged mirror-degraded; reads off is as before.
# Every write the guards cover reads the PR live first, and each made is told to the mirror.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$(cd "$S/.." && pwd)/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/mirror-wait.XXXXXX")"; T="$(cd "$T" && pwd -P)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/home"
export HOME="$T/home" T B
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

# The counting gh: each call in gh.log; `pr view` prints pr.json, or fails with gh.fail present.
cat > "$T/bin/gh" <<'EOF'
#!/bin/sh
echo "$*" >> "$T/gh.log"
[ ! -e "$T/gh.fail" ] || { echo 'HTTP 502: Bad Gateway' >&2; exit 1; }
case "$1 $2" in 'pr view') cat "$T/pr.json" ;; *) exit 0 ;; esac
EOF
# The stub mirror: every call in mirror.log. `look` gives $T/mode, $T/seq and $T/why; each `wait` takes
# the next line of $T/waits: `change <n>` (the number passes to <n>), `down` (the mirror's heartbeat goes
# stale: its mode turns degraded, and the wait times out), else a timeout; with none left, a timeout.
# The lib runs it as `node "$MIRROR_READS" …` and `node "$MIRROR_CLI" …`, as it does reads.mjs and
# mirror.mjs, so it is a node script.
cat > "$T/reads.mjs" <<'EOF'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const T = process.env.T, f = (n) => `${T}/${n}`;
const rd = (n) => { try { return readFileSync(f(n), 'utf8').replace(/\n$/, ''); } catch { return ''; } };
const a = process.argv.slice(2);
appendFileSync(f('mirror.log'), `${a.join(' ')}\n`);
if (a[0] === 'look') console.log(`${rd('mode')}\t${rd('seq')}\t${rd('why')}`);
else if (a[0] === 'wait') {
  const [line = '', ...rest] = rd('waits').split('\n');
  writeFileSync(f('waits'), rest.join('\n'));
  if (line.startsWith('change ')) { writeFileSync(f('seq'), `${line.slice(7)}\n`); process.exitCode = 0; }
  else if (line === 'down') {
    writeFileSync(f('mode'), 'degraded\n');
    writeFileSync(f('why'), "the mirror's last heartbeat was 2026-12-13T09:00:00Z, over 10 minutes ago\n");
    process.exitCode = 1;
  } else process.exitCode = 1;
}
EOF
chmod +x "$T/bin/gh"

# lib <mode> <seq> <waits, one per line> <bash run after sourcing>: a fresh lib, its out in $out. pause is
# the fake clock: it records each slice in sleeps and moves now_s on by it.
lib(){
  printf '%s\n' "$1" > "$T/mode"; printf '%s\n' "$2" > "$T/seq"; printf '%s' "$3" > "$T/waits"; rm -f "$T/why" "$T/seen.last"
  : > "$T/gh.log"; : > "$T/mirror.log"; : > "$T/sleeps"; echo 1000000 > "$T/clock"
  out=$(PATH="$T/bin:$PATH" bash -c '
    log(){ echo "LOG $*"; }; stop_if_asked(){ :; }; SLEEP_PID=""
    . "$B/merge-driver-lib.sh"
    pause(){ echo "$1" >> "$T/sleeps"; echo $(( $(cat "$T/clock") + $1 )) > "$T/clock"; }
    now_s(){ cat "$T/clock"; }
    MIRROR_READS="$T/reads.mjs"; MIRROR_CLI="$T/reads.mjs"; REPO=acme/widgets
    mkdir -p "$T/exits"; touch "$T/mark"
    mirror_look "$REPO"
    '"$4" 2>&1)
}
waits(){ grep -c '^wait ' "$T/mirror.log"; }
sleeps(){ paste -sd' ' - < "$T/sleeps"; }

# ---- AC1: no ready PR, mirror reads on: the wait blocks on the mirror, with no timer and no GitHub call -------
lib on 5 $'timeout\ntimeout\ntimeout\ntimeout\ntimeout\nchange 6\n' 'idle_pause "$T/mark" loop "$T/exits" "$T/wake"; echo "IDLE_RUN=$IDLE_RUN"'
check "DS-1266 AC1: an idle wait with mirror reads on sends GitHub nothing until the mirror records a change" '[ ! -s "$T/gh.log" ] && [ "$(waits)" = 6 ]'
check "DS-1266 AC1: it waits on the mirror from the loop's sequence number, past the 600s an idle pause used to end at" \
  '[ "$(grep -c "^wait acme/widgets --since 5 --timeout 60$" "$T/mirror.log")" = 6 ] && [ -z "$(sleeps)" ] && echo "$out" | grep -q "woken: the GitHub mirror recorded a change"'
check "DS-1266 AC1: and no idle backoff builds up while the mirror is up" 'echo "$out" | grep -qx "IDLE_RUN=0" && ! echo "$out" | grep -q "next look in"'
# A change the mirror recorded just after a slice timed out is still caught, by the look after it.
lib on 5 $'timeout\n' 'echo 7 > "$T/seq"; idle_pause "$T/mark" loop "$T/exits"'
check "DS-1266 AC1: a change landing just after a slice timed out ends the wait at the look after it" \
  'echo "$out" | grep -q "woken: the GitHub mirror recorded a change" && [ "$(waits)" = 1 ] && [ -z "$(sleeps)" ]'
# A red base is read again each loop, so its record stays current for the pass (base-red.mjs STALE_MS); the
# mirror records PRs, not the base's runs, so while the record is there the idle pause keeps its timer.
mkdir -p "$T/red" "$T/green"; : > "$T/red/base-red.json"
lib on 5 '' 'BASE_DIRS=("$T/green" "$T/red"); idle_pause "$T/mark" loop "$T/exits"; echo "IDLE_RUN=$IDLE_RUN"'
check "DS-1266 AC1: with the base red the idle pause is the timed 60s one, still ending early on a mirror change" \
  '[ "$(grep -c "^wait acme/widgets --since 5 --timeout 60$" "$T/mirror.log")" = 1 ] && echo "$out" | grep -qx "IDLE_RUN=1" && echo "$out" | grep -q "LOG idle loop: the base reads red or has no CI" && ! echo "$out" | grep -q "mirror-degraded"'
lib on 5 $'change 6\n' 'BASE_DIRS=("$T/green"); idle_pause "$T/mark" loop "$T/exits"; echo "IDLE_RUN=$IDLE_RUN"'
check "DS-1266 AC1: with no base record in its folders the idle pause waits on the mirror alone" \
  'echo "$out" | grep -qx "IDLE_RUN=0" && echo "$out" | grep -q "LOG idle loop: waiting for the GitHub mirror"'

# ---- AC2: a waiting driver acts within one mirror cycle of a PR's checks completing ---------------------------
: > "$T/seen"
lib on 9 $'change 10\n' 'echo "12 checks-running" > "$T/seen"; busy_pause "$T/seen" "$T/mark" "$T/exits"'
check "DS-1266 AC2: the first busy pause ends as soon as the mirror records the change, not after its 120s" \
  '[ "$(waits)" = 1 ] && [ -z "$(sleeps)" ] && echo "$out" | grep -q "woken: the GitHub mirror recorded a change" && [ ! -s "$T/gh.log" ]'
lib on 9 $'timeout\ntimeout\nchange 10\n' 'echo "12 a" > "$T/seen"; cp "$T/seen" "$T/seen.last"; BUSY_RUN=3; busy_pause "$T/seen" "$T/mark" "$T/exits"'
check "DS-1266 AC2: so does a backed-off busy pause, after the slices it waited" '[ "$(waits)" = 3 ] && echo "$out" | grep -q "woken: the GitHub mirror recorded a change"'
# A worker's exit still wakes an idle wait on the mirror.
lib on 5 '' 'sleep 1; touch "$T/exits"; idle_pause "$T/mark" loop "$T/exits"'
check "DS-1266 AC2: a worker exiting still ends an idle wait on the mirror" '[ "$(waits)" = 1 ] && echo "$out" | grep -q "woken: a worker exited"'

# ---- AC5: a mirror whose heartbeat is over 10 minutes old: today's timed pause, logged mirror-degraded ---------
lib degraded 5 '' 'idle_pause "$T/mark" loop "$T/exits"'
check "DS-1266 AC5: the mirror down, the idle pause is the timed one, 60s in a 60s slice, with no wait on the mirror" '[ "$(sleeps)" = 60 ] && [ "$(waits)" = 0 ]'
check "DS-1266 AC5: and it logs mirror-degraded" 'echo "$out" | grep -q "LOG mirror-degraded: .* — the idle loop pause, 60s, on a timer"'
lib on 5 $'timeout\ndown\n' 'idle_pause "$T/mark" loop "$T/exits"; echo "IDLE_RUN=$IDLE_RUN"'
check "DS-1266 AC5: a mirror that goes down mid-wait hands over to the timed pause, logged mirror-degraded with why" \
  '[ "$(waits)" = 2 ] && [ "$(sleeps)" = 60 ] && echo "$out" | grep -q "LOG mirror-degraded: the mirror.s last heartbeat was .*, over 10 minutes ago — the idle loop pause, 60s, on a timer" && echo "$out" | grep -qx "IDLE_RUN=1"'
lib on 5 $'down\n' 'echo "12 a" > "$T/seen"; busy_pause "$T/seen" "$T/mark" "$T/exits"'
check "DS-1266 AC5: and a busy pause the mirror leaves mid-wait finishes on the timer" \
  '[ "$(waits)" = 1 ] && [ "$(sleeps)" = 60 ] && echo "$out" | grep -q "LOG mirror-degraded: .* — the rest of this pause, 60s, on a timer"'

# ---- AC6: mirror reads off: the waits are as before, with nothing said of the mirror ---------------------------
lib off 0 '' 'idle_pause "$T/mark" loop "$T/exits"; IDLE_RUN=2; idle_pause "$T/mark" loop "$T/exits"'
check "DS-1266 AC6: reads off, the idle pause backs off on its timer as before (60s, then 240s in 60s slices)" \
  '[ "$(sleeps)" = "60 60 60 60 60" ] && [ "$(waits)" = 0 ] && echo "$out" | grep -q "idle loop 3 in a row: next look in 240s"'
check "DS-1266 AC6: and says nothing of the mirror" '! echo "$out" | grep -qi mirror'

# ---- AC4: a write decided on the mirror's copy reads the PR live first -----------------------------------------
SHA=abc1234abc1234abc1234abc1234abc1234abc12
pr(){ jq -n --arg sha "$SHA" --arg st "${1:-OPEN}" --argjson auto "${2:-true}" --arg concl "${3:-FAILURE}" \
  '{ state: $st, headRefOid: $sha, mergedBy: null, isDraft: false, reviewDecision: "", baseRefName: "main",
     autoMergeRequest: (if $auto then { enabledAt: "2026-12-13T09:00:00Z" } else null end),
     statusCheckRollup: [{ __typename: "CheckRun", name: "test", workflowName: "ci", status: "COMPLETED", conclusion: $concl,
       detailsUrl: "https://github.com/acme/widgets/actions/runs/5/job/6", startedAt: "2026-12-13T08:00:00Z" }] }' > "$T/pr.json"; }
pr OPEN true
lib on 5 '' 'write_confirm 12 disarm ""; echo "rc=$?"'
check "DS-1266 AC4: a turn-off with auto-merge still armed on GitHub goes ahead, after one live read" \
  'echo "$out" | grep -qx "rc=0" && [ "$(grep -c "^pr view 12 --repo acme/widgets --json state,headRefOid,mergedBy,isDraft,reviewDecision,statusCheckRollup,baseRefName,autoMergeRequest$" "$T/gh.log")" = 1 ] && [ "$(wc -l < "$T/gh.log" | tr -d " ")" = 1 ]'
pr OPEN false
lib on 5 '' 'write_confirm 12 disarm ""; echo "rc=$?"'
check "DS-1266 AC4: GitHub shows no auto-merge armed: the turn-off is skipped and logged" \
  'echo "$out" | grep -qx "rc=1" && echo "$out" | grep -q "LOG #12 auto-merge turn-off skipped: GitHub.s live read says no auto-merge is armed on it"'
pr OPEN true FAILURE
lib on 5 '' 'write_confirm 12 rerun "$SHA" test; echo "rc=$?"; write_confirm 12 rerun "$SHA" "ci / test"; echo "rc=$?"'
check "DS-1266 AC4: a rerun of a check still red at the head decided on goes ahead, by its bare or workflow name" '[ "$(echo "$out" | grep -c "^rc=0$")" = 2 ]'
pr OPEN true SUCCESS
lib on 5 '' 'write_confirm 12 rerun "$SHA" test; echo "rc=$?"'
check "DS-1266 AC4: a check GitHub now shows passed is not rerun" 'echo "$out" | grep -qx "rc=1" && echo "$out" | grep -q "LOG #12 rerun skipped: GitHub.s live read says \"test\" no longer failed"'
lib on 5 '' 'write_confirm 12 update fff1234fff1234fff1234fff1234fff1234fff12; echo "rc=$?"'
check "DS-1266 AC4: a branch update decided at a head GitHub has moved past is skipped" \
  'echo "$out" | grep -qx "rc=1" && echo "$out" | grep -q "LOG #12 branch update skipped: GitHub.s live read says it is open at $SHA, not fff1234"'
pr MERGED true
lib on 5 '' 'write_confirm 12 update "$SHA"; echo "rc=$?"'
check "DS-1266 AC4: a PR merged since the copy is not updated" 'echo "$out" | grep -qx "rc=1" && echo "$out" | grep -q "says it is merged"'
touch "$T/gh.fail"
lib on 5 '' 'write_confirm 12 update "$SHA"; echo "rc=$?"'
rm -f "$T/gh.fail"
check "DS-1266 AC4: a live read that fails holds the write for a later loop" 'echo "$out" | grep -qx "rc=2" && echo "$out" | grep -q "LOG #12 branch update not made: the live read before it failed"'
lib degraded 5 '' 'write_confirm 12 update "$SHA"; echo "rc=$?"'
check "DS-1266 AC4: with the mirror degraded the decision was read live already, so no second read is made" 'echo "$out" | grep -qx "rc=0" && [ ! -s "$T/gh.log" ]'

# ---- AC3: each write is told to the mirror; AC6: not with reads off -------------------------------------------
lib on 5 '' 'mirror_note 12'
check "DS-1266 AC3: a write is told to the mirror, which fetches the PR again" 'grep -qx "touch acme/widgets 12" "$T/mirror.log"'
lib off 0 '' 'write_confirm 12 update "$SHA"; echo "rc=$?"; mirror_note 12'
check "DS-1266 AC6: reads off, a write reads nothing first and tells the mirror nothing" \
  'echo "$out" | grep -qx "rc=0" && [ ! -s "$T/gh.log" ] && ! grep -q "^touch" "$T/mirror.log"'

echo "merge driver mirror wait: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
