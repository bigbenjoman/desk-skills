#!/usr/bin/env bash
# suite: compare_pass (a fixture comparison lists what a head's pass.mjs does differently from its base's)
# budget: 330 DS-1858 (274 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# layer: L3
# tests/compare_pass.sh over scratch trees whose stand-in pass.mjs writes one queue field and prints one
# line: a head that matches lists nothing; one that writes a field or prints a line differently lists
# it; one whose pass crashes is not compared; one that moved a shell case into a unit suite still runs
# the base's case; a base commit's recording is cached and reused only while nothing it depends on
# changed. Then the real test_pass_other_repo.sh against itself lists nothing; the whole pass suite
# against itself is tests/test_compare_pass_full_<k>.sh's, in parts. Scratch dirs only.
# covers: tests/test_pass*.sh
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-compare.XXXXXX")"; trap 'rm -rf "$T"' EXIT
# compare_pass.sh caches a base commit's recording here, never in the real cache.
export XDG_CACHE_HOME="$T/cache"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }
cmp(){ out=$(bash "$S/compare_pass.sh" "$@" 2>/dev/null); rc=$?; }

# A tree whose pass.mjs sets A-1's state to $2 and prints "A-1 is $3", with the time, its own path and
# a fresh id in both, as a real pass's output and queue carry them, and a deadline $4 hours on (1 by
# default), as a pass works one out from now.
mktree(){ mkdir -p "$T/$1/desk/bin" "$T/$1/tests"
  cat > "$T/$1/desk/bin/pass.mjs" <<EOF
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const f = process.env.DESK_QUEUE, q = JSON.parse(readFileSync(f, 'utf8'));
q.tickets['A-1'] = { ...q.tickets['A-1'], state: '$2', at: new Date().toISOString(), id: randomUUID(), by: import.meta.url,
  due: new Date(Date.now() + ${4:-1} * 3600e3).toISOString() };
writeFileSync(f, JSON.stringify(q));
console.log('A-1 is $3 at ' + new Date().toISOString() + ' from ' + import.meta.url + '${5:-}');
EOF
  cat > "$T/$1/tests/test_pass.sh" <<'EOF'
#!/usr/bin/env bash
SRC="$(cd "$(dirname "$0")/.." && pwd)"; B="$SRC/desk/bin"; D="$(mktemp -d "${TMPDIR:-/tmp}/test-compare.XXXXXX")"
export DESK_QUEUE="$D/queue.json"
echo '{"tickets":{"A-1":{"state":"triaged","added_at":"2026-01-02T03:04:05Z"}}}' > "$DESK_QUEUE"
out=$(node "$B/pass.mjs" 2>&1)
if grep -q '"state":"running"' "$DESK_QUEUE"; then echo "ok   the first pass"; else echo "FAIL the first pass"; fi
node -e 'process.exit(0)'; echo "ok   a node run that is no pass"
out=$(node "$B/pass.mjs" 2>&1); echo "ok   the second pass"
rm -rf "$D"
EOF
}
mktree base running running
mktree same running running
mktree field parked running
mktree line running working
mktree crash running running
# The crash tree's pass imports a phase module it does not have, so it never runs.
{ echo 'import "./missing-phase.mjs";'; cat "$T/base/desk/bin/pass.mjs"; } > "$T/crash/desk/bin/pass.mjs"

cmp "$T/base" "$T/same"
check "DS-763 AC1 a head that matches its base lists nothing" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
check "DS-763 AC4 times, ids and paths that differ between the trees are not reported" '[ $rc = 0 ] && ! echo "$out" | grep -q "<TIME>\|<TREE>\|<UUID>"'

cmp "$T/base" "$T/field"
check "DS-763 AC2 a queue field written differently lists the ticket, the field and both values" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 state: base \"running\", head \"parked\""'
check "DS-763 AC2 the difference names the run and the check after it" 'echo "$out" | grep -qxF "test_pass.sh run 1 (before: the first pass):" && echo "$out" | grep -qxF "test_pass.sh run 2 (before: the second pass):"'
check "DS-763 AC2 only that field differs" '[ "$(echo "$out" | grep -c "^  ")" = 2 ]'
check "DS-763 a check of the base's that fails on the head only is listed" 'echo "$out" | grep -qxF "test_pass.sh: a check fails on the head only: the first pass"'

cmp "$T/base" "$T/line"
check "DS-763 AC3 a report line printed differently lists both lines" '[ $rc = 1 ] && echo "$out" | grep -qxF "  output base: A-1 is running at <TIME> from file://<TREE>/desk/bin/pass.mjs" && echo "$out" | grep -qxF "  output head: A-1 is working at <TIME> from file://<TREE>/desk/bin/pass.mjs" && ! echo "$out" | grep -q "queue"'

mktree due running running 2
cmp "$T/base" "$T/due"
check "DS-763 AC2 a deadline worked out from now differently lists both times" '[ $rc = 1 ] && echo "$out" | grep -qE "^  queue A-1 due: base \"20[0-9-]+T[0-9:.]+Z\", head \"20[0-9-]+T[0-9:.]+Z\"$" && [ "$(echo "$out" | grep -c "^  ")" = 2 ]'

# An elapsed wall time two runs print a second apart is noise; one minutes apart is a difference.
mktree wall0 running running 1 ' (0m 00s since it started)'
mktree wall1 running running 1 ' (0m 01s since it started)'
mktree wall5 running running 1 ' (5m 00s since it started)'
cmp "$T/wall0" "$T/wall1"
check "#917 an elapsed wall time a second apart on the two trees is not reported" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
cmp "$T/wall0" "$T/wall5"
check "#917 one minutes apart is listed, with both times" '[ $rc = 1 ] && echo "$out" | grep -qF "(0m 00s since it started)" && echo "$out" | grep -qF "(5m 00s since it started)"'

# A tree whose pass sets A-1 running with the fields $2 (JavaScript, `now` being the time it runs) and
# prints $3: what two runs of one tree write differently without behaving differently.
fieldtree(){ mkdir -p "$T/$1/desk/bin" "$T/$1/tests"; cp "$T/base/tests/test_pass.sh" "$T/$1/tests/"
  cat > "$T/$1/desk/bin/pass.mjs" <<EOF
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.env.DESK_QUEUE, q = JSON.parse(readFileSync(f, 'utf8')), now = Date.now();
q.tickets['A-1'] = { ...q.tickets['A-1'], state: 'running', $2 };
writeFileSync(f, JSON.stringify(q));
console.log(\`$3\`);
EOF
}
same0='[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'

fieldtree port1 'port: 47704, cloud: { port: 47704 }' 'spawned: A-1 port=47704 model=default\n  RUNNING  A-1  stage 4b  port 47704  on localhost:47704'
fieldtree port2 'port: 47705, cloud: { port: 47705 }' 'spawned: A-1 port=47705 model=default\n  RUNNING  A-1  stage 4b  port 47705  on localhost:47705'
cmp "$T/port1" "$T/port2"
check "DS-819 AC1 a port that differs in a queue field and a report line is not reported" "$same0"
fieldtree port3 'port: 47704, cloud: { port: 47705 }' 'spawned: A-1 port=47704 model=default\n  RUNNING  A-1  stage 4b  port 47704  on localhost:47704'
cmp "$T/port1" "$T/port3"
check "DS-819 AC1 two ports where the base had one is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 port: base port <PORT1>, head port <PORT2>"'

# A suite's own session ids end in what tests/pass_setup.sh draws afresh each run (SID_SUFFIX).
fieldtree sid1 'session_id: "never-2-passsetupq6x772"' 'A-1: no process for session never-1-passsetupq6x772): queued'
fieldtree sid2 'session_id: "never-2-passsetupDAPBBt"' 'A-1: no process for session never-1-passsetupDAPBBt): queued'
cmp "$T/sid1" "$T/sid2"
check "session ids that differ only in the run's own suffix are not reported" "$same0"
fieldtree sid3 'session_id: "never-3-passsetupDAPBBt"' 'A-1: no process for session never-1-passsetupDAPBBt): queued'
cmp "$T/sid1" "$T/sid3"
check "a session id that differs before that suffix is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 session_id: base \"never-2-<SID>\", head \"never-3-<SID>\""'

# A process left running is named by its pid and its process group, both new each run.
fieldtree group1 'why: "pid 11911 is left in process group 11904, which session s-1 ran in"' 'A-1: pid 11911 is left in process group 11904, which session s-1 ran in'
fieldtree group2 'why: "pid 12042 is left in process group 12035, which session s-1 ran in"' 'A-1: pid 12042 is left in process group 12035, which session s-1 ran in'
cmp "$T/group1" "$T/group2"
check "a pid and process group that differ in a queue field and a report line are not reported" "$same0"

# A pass drops the stale leases an earlier pass left, on ports that pass picked from what was free then,
# and picks this run's ports from what is free now, so which stale port a ticket
# of this run shares differs between replays.
stale(){ printf 'ports: dropped the stale lease on port %s held by o/r standing %s (pid 4242): its owner exited' "$1" "$2"; }
fieldtree lease1 'port: 47704' "$(stale 47704 FB-1)\n$(stale 47705 FB-2)\nspawned: A-1 port=47704 model=default"
fieldtree lease2 'port: 47705' "$(stale 47704 FB-1)\n$(stale 47705 FB-2)\nspawned: A-1 port=47705 model=default"
cmp "$T/lease1" "$T/lease2"
check "DS-946 AC1 stale leases on the ports this run's ticket did and did not get are not reported" "$same0"
fieldtree lease9 'port: 47704' "$(stale 47705 FB-1)\n$(stale 47704 FB-2)\nspawned: A-1 port=47704 model=default"
cmp "$T/lease1" "$T/lease9"
check "DS-946 AC1 two stale-lease tickets with their ports swapped between the replays are not reported" "$same0"
fieldtree lease3 'port: 47704, cloud: { port: 47705 }' "$(stale 47704 FB-16)"
fieldtree lease4 'port: 47704, cloud: { port: 47705 }' "$(stale 47705 FB-16)"
cmp "$T/lease3" "$T/lease4"
check "DS-946 AC1 a stale lease on another of this run's ports than on the base is not reported" "$same0"
fieldtree lease5 'port: 47705' "$(stale 47704 FB-1)\n$(stale 47704 FB-2)\nspawned: A-1 port=47705 model=default"
cmp "$T/lease1" "$T/lease5"
check "DS-946 AC2 two stale leases on one port where the base had two ports is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "  output base: ports: dropped the stale lease on port <LEASE2> held by o/r standing FB-2 " && echo "$out" | grep -qF "  output head: ports: dropped the stale lease on port <LEASE1> held by o/r standing FB-2 " && ! echo "$out" | grep "^  " | grep -qv "standing FB-2 "'
fieldtree lease6 'port: 47705' "$(stale 47704 FB-1)\n$(stale 47705 FB-2)\nspawned: A-1 port=47705 model=default\nspawned: A-2 port=47705 model=default"
fieldtree lease7 'port: 47704' "$(stale 47704 FB-1)\n$(stale 47705 FB-2)\nspawned: A-1 port=47704 model=default\nspawned: A-2 port=47706 model=default"
cmp "$T/lease7" "$T/lease6"
check "DS-946 AC2 two tickets this run gave one port where the base gave two is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  output head: spawned: A-2 port=<PORT1> model=default"'
fieldtree lease8 'port: null' "$(stale 47704 FB-1)\n$(stale 47705 FB-2)\nspawned: A-1 model=default"
cmp "$T/lease1" "$T/lease8"
check "DS-946 AC2 a ticket given a port on the base and none on the head is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 port: base port <PORT1>, head null"'

for form in '15d 12h|15d 13h' '2h 05m|2h 06m' '2h 5m|2h 6m' '0m 05s|0m 09s' '0m|1m' '487 minutes|488 minutes' '1 minute|2 minutes'; do
  fieldtree span1 '' "A-1 in_progress for ${form%|*}"; fieldtree span2 '' "A-1 in_progress for ${form#*|}"
  cmp "$T/span1" "$T/span2"
  check "DS-819 AC2 an elapsed time ${form%|*} against ${form#*|} is not reported" "$same0"
done
fieldtree span1 '' 'A-1 in_progress for 15d 12h'; fieldtree span2 '' 'A-1 in_progress for 17d 12h'
cmp "$T/span1" "$T/span2"
check "DS-819 AC2 an elapsed time in days two days apart is listed" '[ $rc = 1 ] && echo "$out" | grep -qF "for 15d 12h" && echo "$out" | grep -qF "for 17d 12h"'
fieldtree span1 '' 'A-1 in_progress for 3m'; fieldtree span2 '' 'A-1 in_progress for 9m'
cmp "$T/span1" "$T/span2"
check "an elapsed time in bare minutes six minutes apart is listed" '[ $rc = 1 ] && echo "$out" | grep -qF "for 3m" && echo "$out" | grep -qF "for 9m"'
fieldtree span1 '' 'A-1 in_progress for 60 minutes'; fieldtree span2 '' 'A-1 in_progress for 120 minutes'
cmp "$T/span1" "$T/span2"
check "an elapsed time in worded minutes an hour apart is listed" '[ $rc = 1 ] && echo "$out" | grep -qF "for 60 minutes" && echo "$out" | grep -qF "for 120 minutes"'

# An error the pass cuts at a length, at a different place on each tree as a port before the cut is
# longer on one, carrying each tree's own path and SHA: cut on both trees in the queue, and on one only
# in the report line.
cut='set state=running worktree=${import.meta.url} port=4770 idle_pas… — fetching ${process.env.SHA} failed'
fieldtree cut1 "why: \`$cut\`" "failed: $cut"
fieldtree cut2 "why: \`set state=running worktree=\${import.meta.url} port=47705 idle_passes=0 lo… — fetching \${process.env.SHA} failed\`" 'failed: set state=running worktree=${import.meta.url} port=47705 idle_passes=0 log_bytes=97 — fetching ${process.env.SHA} failed'
printf '#!/usr/bin/env bash\nD="$(mktemp -d "${TMPDIR:-/tmp}/cut.XXXXXX")"; export DESK_QUEUE="$D/queue.json"\necho %s > "$DESK_QUEUE"\n' "'{\"tickets\":{}}'" > "$T/cut1/tests/test_pass.sh"
printf 'case "$PWD" in */base) export SHA=4a1f0c2e9 ;; *) export SHA=8b2e1d3f7 ;; esac\nnode desk/bin/pass.mjs; echo "ok   the pass"\n' >> "$T/cut1/tests/test_pass.sh"
cp "$T/cut1/tests/test_pass.sh" "$T/cut2/tests/test_pass.sh"
cmp "$T/cut1" "$T/cut2"
check "DS-819 AC3 error text alike up to where one side is cut, past masked paths and SHAs, is not reported" '[ $rc = 0 ] && [ "$out" = "compare_pass: 1 pass run(s) compared, 0 differ, 0 not compared" ]'
fieldtree cut2 "why: \`set state=parked worktree=\${import.meta.url} port=47705 idle_passes=0 lo… — fetching \${process.env.SHA} failed\`" 'failed: set state=parked worktree=${import.meta.url} port=47705 idle_passes=0 log_bytes=97 — fetching ${process.env.SHA} failed'
cp "$T/cut1/tests/test_pass.sh" "$T/cut2/tests/test_pass.sh"
cmp "$T/cut1" "$T/cut2"
check "DS-819 AC4 error text that differs before the cut is listed" '[ $rc = 1 ] && echo "$out" | grep -qF "queue A-1 why: base" && echo "$out" | grep -qF "output head: failed: set state=parked"'
fieldtree word1 'why: "set A-1 state=runn… — fetching failed"' 'failed: set A-1 state=runn… — fetching failed'
fieldtree word2 'why: "set A-1 state=park… — fetching failed"' 'failed: set A-1 state=park… — fetching failed'
cmp "$T/word1" "$T/word2"
check "DS-819 AC4 a difference inside the word the cut falls in, before the cut, is listed" '[ $rc = 1 ] && echo "$out" | grep -qF "queue A-1 why: base" && echo "$out" | grep -qF "output head: failed: set A-1 state=park…"'
# A port the cut falls just after on one tree and whole on the other: the next port has one name on both.
fieldtree cutport1 '' 'failed: set A-1 port=47704… — fetching failed\n  RUNNING  A-2  on localhost:47801'
fieldtree cutport2 '' 'failed: set A-1 port=47705 idl… — fetching failed\n  RUNNING  A-2  on localhost:47802'
cmp "$T/cutport1" "$T/cutport2"
check "DS-819 AC1 a port cut short on one tree does not shift the names of the ports after it" "$same0"
fieldtree cutport3 '' 'failed: set A-1 port=4… — fetching failed\n  RUNNING  A-2  on localhost:47801\n  RUNNING  A-3  on localhost:47802'
fieldtree cutport4 '' 'failed: set A-1 port=47705 idl… — fetching failed\n  RUNNING  A-2  on localhost:47802\n  RUNNING  A-3  on localhost:47803'
cmp "$T/cutport3" "$T/cutport4"
check "DS-819 AC1 a port cut to its first digit does not give its name to the ports after it" "$same0"
fieldtree cutport5 '' 'failed: set A-1 port=47… — fetching failed\n  RUNNING  A-2  on localhost:47704\n  RUNNING  A-3  on localhost:47704'
fieldtree cutport6 '' 'failed: set A-1 port=47… — fetching failed\n  RUNNING  A-2  on localhost:47705\n  RUNNING  A-3  on localhost:47706'
cmp "$T/cutport5" "$T/cutport6"
check "DS-819 AC1 after a cut port, two tickets on one port where the base had two ports is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "output head:   RUNNING  A-3  on localhost:<PORT2>"'
# A port and a SHA in a line cut on one tree only, then whole ones after it: they stand one for one,
# and one port on the head where the base had two is still listed.
fieldtree cutline1 '' 'failed: set A-1 port=47704 ref 4a1f0c2e9 idle_pas… — fetching failed\n  RUNNING  A-2  on localhost:47801 at 5f6a7b8c9\n  RUNNING  A-3  on localhost:47802'
fieldtree cutline2 '' 'failed: set A-1 port=47705 ref 8b2e1d3f7 idle_passes=0 port=47999 ref 0c1d2e3f4 log_bytes=97 — fetching failed\n  RUNNING  A-2  on localhost:47901 at 1b2c3d4e5\n  RUNNING  A-3  on localhost:47902'
cmp "$T/cutline1" "$T/cutline2"
check "DS-819 AC3 a port and SHA in a line cut on one tree only do not shift the ports and SHAs after it" "$same0"
fieldtree cutline3 '' 'failed: set A-1 port=47705 ref 8b2e1d3f7 idle_passes=0 port=47999 ref 0c1d2e3f4 log_bytes=97 — fetching failed\n  RUNNING  A-2  on localhost:47901 at 1b2c3d4e5\n  RUNNING  A-3  on localhost:47901'
cmp "$T/cutline1" "$T/cutline3"
check "DS-819 AC1 after a line cut on one tree only, one port where the base had two is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "output head:   RUNNING  A-3  on localhost:<PORT"'
# A SHA cut short, all digits on one tree and not on the other: the next SHA has one name on both.
fieldtree cutsha1 '' 'failed: set A-1 ref 332065893… — fetching failed\nhead at 1b2c3d4e5'
fieldtree cutsha2 '' 'failed: set A-1 ref 4a1f0c2e9… — fetching failed\nhead at 5f6a7b8c9'
cmp "$T/cutsha1" "$T/cutsha2"
check "DS-819 AC3 a SHA cut short, all digits on one tree, does not shift the names of the SHAs after it" "$same0"

fieldtree git1 'why: "fetching the head failed: fatal: remote error: upload-pack: not our ref 4a1f0c2e9"' 'fetching the head failed: fatal: remote error: upload-pack: not our ref 4a1f0c2e9'
fieldtree git2 'why: "fetching the head failed: fatal: git upload-pack: not our ref 4a1f0c2e9"' 'fetching the head failed: fatal: git upload-pack: not our ref 4a1f0c2e9'
cmp "$T/git1" "$T/git2"
check "DS-819 AC3 git's two wordings of one refused fetch are not reported" "$same0"

# DS-1072 AC6 a stack frame in the tree's pass.mjs at another line, as a head that only moved lines prints
# it, is the same frame; an error whose text differs at the same frame is still listed.
fieldtree frame1 'why: `boom at ${import.meta.url}:4909:40`' 'Error: boom\n    at main (${import.meta.url}:4909:40)\n    at run (${import.meta.url.slice(7)}:242:24)'
fieldtree frame2 'why: `boom at ${import.meta.url}:5710:40`' 'Error: boom\n    at main (${import.meta.url}:5710:40)\n    at run (${import.meta.url.slice(7)}:1043:24)'
cmp "$T/frame1" "$T/frame2"
check "DS-1072 AC6 a stack frame whose line number alone differs between the trees is not reported" "$same0"
fieldtree frame3 'why: `bang at ${import.meta.url}:5710:40`' 'Error: bang\n    at main (${import.meta.url}:5710:40)\n    at run (${import.meta.url.slice(7)}:1043:24)'
cmp "$T/frame1" "$T/frame3"
check "DS-1072 AC6 an error whose text differs at a stack frame is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  output base: Error: boom" && echo "$out" | grep -qxF "  output head: Error: bang" && echo "$out" | grep -qF "queue A-1 why: base \"boom at file://<TREE>/desk/bin/pass.mjs:<LINE>\""'

# A GitHub budget hold's end carries up to two minutes of jitter (gh-budget.mjs REFUSAL_JITTER_MS and
# HOLD_JITTER_MS), so two replays print it that far apart; five minutes apart is still listed.
held='GitHub reads are held for the budget until ${new Date(Date.parse("2030-01-02T06:05:00Z") + %s).toISOString()} (a refusal, or an empty bucket)'  # fixture-date-ok: compared as text between two replays; no clock reads it
fieldtree hold1 '' "PR status: $(printf "$held" 40767)"
fieldtree hold2 '' "PR status: $(printf "$held" 5772)"
fieldtree hold3 '' "PR status: $(printf "$held" 119000)"
fieldtree hold5 '' "PR status: $(printf "$held" 300000)"
cmp "$T/hold1" "$T/hold2"
check "a budget hold's end that differs by its jitter is not reported" "$same0"
cmp "$T/hold2" "$T/hold3"
check "a budget hold's end that differs by its whole jitter is not reported" "$same0"
cmp "$T/hold1" "$T/hold5"
check "a budget hold's end five minutes apart is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "held for the budget until 2030-01-02T06:05:40.767Z" && echo "$out" | grep -qF "held for the budget until 2030-01-02T06:10:00.000Z"'  # fixture-date-ok: compared as text between two replays; no clock reads it
fieldtree hold6 '' 'A-1 runs until ${new Date(Date.parse("2030-01-02T06:05:00Z") + 40767).toISOString()}'  # fixture-date-ok: compared as text between two replays; no clock reads it
fieldtree hold7 '' 'A-1 runs until ${new Date(Date.parse("2030-01-02T06:05:00Z") + 5772).toISOString()}'  # fixture-date-ok: compared as text between two replays; no clock reads it
cmp "$T/hold6" "$T/hold7"
check "a time 35 s apart that is no budget hold's end is still listed" '[ $rc = 1 ]'
check "the jitter the comparison allows a budget hold's end is gh-budget.mjs's" \
  '[ "$(node --input-type=module -e "import { HOLD_JITTER_MS, REFUSAL_JITTER_MS } from \"$SRC/desk/bin/gh-budget.mjs\"; console.log(Math.max(HOLD_JITTER_MS, REFUSAL_JITTER_MS))")" = "$(sed -n "s/^const HOLD_JITTER_MS = \([0-9_]*\);$/\1/p" "$S/compare_pass.mjs" | tr -d _)" ]'

# A pass that prints differently on the head's first replay only, as one a busy machine slows past a
# wall-clock window does: the suite is replayed once more on both trees, and the difference the second
# replay does not list is printed as flaked and fails nothing. One both replays list still fails.
fieldtree flaky '' 'A-1 is ${import.meta.url.includes("/head/") && !(await import("node:fs")).existsSync(process.env.CMP_FLAKE) ? ((await import("node:fs")).writeFileSync(process.env.CMP_FLAKE, ""), "working") : "running"}'
out=$(CMP_FLAKE="$T/flaked-once" bash "$S/compare_pass.sh" "$T/flaky" "$T/flaky" 2>"$T/err"); rc=$?
check "a difference one replay of two lists is printed as flaked, and fails nothing" \
  '[ $rc = 0 ] && echo "$out" | grep -qxF "flaked (on the first replay only): test_pass.sh run 1 (before: the first pass):" && echo "$out" | grep -qxF "  output head: A-1 is working" && echo "$out" | tail -n 1 | grep -qxF "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared, 1 flaked (listed by one replay of two only)"'
check "the suite that listed it is replayed once more on both trees, and said so" \
  'grep -qF "compare_pass: test_pass.sh listed differences, so replaying them once more on both trees" "$T/err" && grep -qxF "compare_pass: test_pass.sh on the head again" "$T/err" && grep -qxF "compare_pass: test_pass.sh on the base again" "$T/err"'
out=$(bash "$S/compare_pass.sh" "$T/base" "$T/line" 2>"$T/err"); rc=$?
check "a difference both replays list fails, printed as the first listed it, with nothing flaked" \
  '[ $rc = 1 ] && grep -qF "so replaying them once more on both trees" "$T/err" && ! echo "$out" | grep -q flaked && echo "$out" | tail -n 1 | grep -qxF "compare_pass: 2 pass run(s) compared, 2 differ, 0 not compared"'
out=$(PASS_CMP_RETRY=0 CMP_FLAKE="$T/flaked-twice" bash "$S/compare_pass.sh" "$T/flaky" "$T/flaky" 2>"$T/err"); rc=$?
check "PASS_CMP_RETRY=0 replays nothing again and lists the difference" \
  '[ $rc = 1 ] && ! grep -qF "once more" "$T/err" && echo "$out" | grep -qxF "  output head: A-1 is working"'

# A queue stamp an hour apart on the two trees, as one written late under load is; and one set on the head only.
fieldtree stamp1 'updated_at: new Date(now).toISOString(), spawned_at: now, last_start: new Date(now).toISOString(), cloud: { started: new Date(now).toISOString() }' 'A-1 running'
fieldtree stamp2 'updated_at: new Date(now + 3600e3).toISOString(), spawned_at: now + 3600e3, last_start: new Date(now + 3600e3).toISOString(), cloud: { started: new Date(now + 3600e3).toISOString() }' 'A-1 running'
cmp "$T/stamp1" "$T/stamp2"
check "DS-819 AC5 queue stamps that differ only in value are not reported" "$same0"
fieldtree stamp0 'updated_at: new Date(now).toISOString(), spawned_at: null, last_start: new Date(now).toISOString(), cloud: { started: new Date(now).toISOString() }' 'A-1 running'
cmp "$T/stamp0" "$T/stamp1"
check "DS-819 AC6 a queue stamp the head sets and the base leaves unset is listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 spawned_at: base null, head <STAMP:number>" && [ "$(echo "$out" | grep -c "^  ")" = 2 ]'
fieldtree stamp3 'updated_at: new Date(now).toISOString(), spawned_at: new Date(now).toISOString(), last_start: new Date(now).toISOString(), cloud: { started: new Date(now).toISOString() }' 'A-1 running'
cmp "$T/stamp1" "$T/stamp3"
check "DS-819 AC6 a queue stamp written as a string where the base wrote a number is listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 spawned_at: base <STAMP:number>, head <STAMP:string>"'

# #1567 the memory a held pass read (its hold's numbers.availGB) is the machine's, which no two runs share.
fieldtree mem1 'hold: { cause: "memory", numbers: { availGB: 2.9478759765625, minAvailGB: 4 } }' 'A-1 running'
fieldtree mem2 'hold: { cause: "memory", numbers: { availGB: 2.910675048828125, minAvailGB: 4 } }' 'A-1 running'
cmp "$T/mem1" "$T/mem2"
check "#1567 a held pass's availGB that differs between runs is not reported" "$same0"
fieldtree mem3 'hold: { cause: "memory", numbers: { availGB: 2.9478759765625, minAvailGB: 6 } }' 'A-1 running'
cmp "$T/mem1" "$T/mem3"
check "#1567 its spawn gate (minAvailGB) is still compared" '[ $rc = 1 ] && echo "$out" | grep -qF "minAvailGB: base 4, head 6"'

# A test-lock hold whose holder had held the lock a second longer on one tree, as a pass reads its age
# under load; and one whose holder's age the head could not read.
fieldtree held1 'hold: { cause: "test-lock", holders: [{ cmd: "bash tests/run.sh", heldS: 8 }], numbers: { queues: [{ holders: [{ heldS: 8 }] }] } }' 'A-1 running'
fieldtree held2 'hold: { cause: "test-lock", holders: [{ cmd: "bash tests/run.sh", heldS: 9 }], numbers: { queues: [{ holders: [{ heldS: 9 }] }] } }' 'A-1 running'
cmp "$T/held1" "$T/held2"
check "issue-1598 a test-lock holder's age that differs between runs is not reported" "$same0"
fieldtree held3 'hold: { cause: "test-lock", holders: [{ cmd: "bash tests/run.sh", heldS: null }], numbers: { queues: [{ holders: [{ heldS: 9 }] }] } }' 'A-1 running'
cmp "$T/held1" "$T/held3"
check "issue-1598 a test-lock holder's age read on one tree only is listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 hold.holders.0.heldS: base <STAMP:number>, head null"'

# A shared usage probe's age in seconds alone, a second older on one tree, as a pass reads it under load;
# and one a hundred seconds older.
probeage(){ fieldtree "$1" "why: \"the shared probe, started $2s ago, gave no answer\"" "usage: the shared probe, started $2s ago, gave no answer"; }
probeage age1 154; probeage age2 155; probeage age3 254
cmp "$T/age1" "$T/age2"
check "base-red DS-1287 an age in seconds a second apart between the trees is not reported" "$same0"
cmp "$T/age1" "$T/age3"
check "base-red DS-1287 an age in seconds a hundred seconds apart is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "output head: usage: the shared probe, started 254s ago"'

# A usage reading's time, which is its log's mtime: epoch ms with a fraction, or whole where the file
# system gives it so; and one an hour older on the head.
readingat(){ fieldtree "$1" "reading: { at: Date.now() - $2 }" 'A-1 running'; }
readingat mtime1 0.75; readingat mtime2 0.5; readingat mtime3 0; readingat mtime4 3600000.5
cmp "$T/mtime1" "$T/mtime2"
check "base-red DS-1829 a file time with a fraction of a ms that differs between the trees is not reported" "$same0"
cmp "$T/mtime1" "$T/mtime3"
check "base-red DS-1829 nor is one that is whole on one tree" "$same0"
cmp "$T/mtime1" "$T/mtime4"
check "base-red DS-1829 a file time with a fraction an hour apart is still listed" '[ $rc = 1 ] && echo "$out" | grep -qE "^  queue A-1 reading.at: base [0-9]{13}\.[0-9]+, head [0-9]{13}\.[0-9]+$"'

# A hold worked out from now as a pass does it, half an hour on, reached 16 seconds into the run on a
# head slowed as a loaded machine slows it (Atomics.wait sleeps without spending CPU); and one worked
# out an hour on there.
slowhold(){ fieldtree "$1" "held: (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, $2), new Date(Date.now() + $3 * 60e3).toISOString())" "held until \${q.tickets['A-1'].held}"; }
slowhold hold1 0 30; slowhold hold2 16000 30; slowhold hold3 16000 60
cmp "$T/hold1" "$T/hold2"
check "base-red DS-1287 a time worked out from now later in a run that took longer on one tree is not reported" "$same0"
cmp "$T/hold1" "$T/hold3"
check "base-red DS-1287 a time worked out differently in that slower run is still listed" '[ $rc = 1 ] && echo "$out" | grep -qF "output head: held until "'

# Each tree's commit abbreviated as the pass prints it: one of them all digits, as one in about 70 is.
mktree shabase running running 1 ' at origin/main 332065893'
mktree shahead running running 1 ' at origin/main 4a1f0c2e9'
cmp "$T/shabase" "$T/shahead"
check "DS-763 AC4 an abbreviated SHA that is all digits matches the other tree's" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
# Each tree's random lease id as the pass prints it: one of them all digits, as one in about 110 is.
mktree leasebase running running 1 ' (lease L-5496517265, 34 units)'
mktree leasehead running running 1 ' (lease L-3a9f0c2e17, 34 units)'
cmp "$T/leasebase" "$T/leasehead"
check "DS-763 AC4 a lease id that is all digits matches the other tree's" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'

# Two parks' git config digests, which hash each tree's scratch paths: one shared digest on both trees,
# then one on the base where the head has two.
digests(){ fieldtree "$1" "park: { codex_config: \"sha256:$(printf "%064d" 0 | tr 0 "$2")\" }, other: { codex_config: \"sha256:$(printf "%064d" 0 | tr 0 "$3")\" }" 'A-1 running'; }
digests digest1 a a; digests digest2 7 7; digests digest3 b c
cmp "$T/digest1" "$T/digest2"
check "a sha256 digest that differs between the trees is not reported" "$same0"
cmp "$T/digest1" "$T/digest3"
check "two sha256 digests where the base had one are still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 park.codex_config: base \"sha256:<SHA1>\", head \"sha256:<SHA2>\""'

# A tree whose suite leaves the usage probe start stamp in its own usage dir ($CMP_PROBE_USAGE when
# set) ten minutes old before its first pass and 90 seconds old before its second, and whose pass
# prints how old it reads that stamp as: the base's prints what a suite run in under five minutes
# sees, the head's reads it.
probetree(){ mktree "$1" running running
  cat >> "$T/$1/desk/bin/pass.mjs" <<EOF
const age = Date.now() - Number(readFileSync(process.env.DESK_USAGE_DIR + '/probe.at', 'utf8'));
console.log($2);
EOF
  cat > "$T/$1/tests/test_pass.sh" <<'EOF'
#!/usr/bin/env bash
SRC="$(cd "$(dirname "$0")/.." && pwd)"; B="$SRC/desk/bin"; D="$(mktemp -d "${TMPDIR:-/tmp}/test-compare.XXXXXX")"
export DESK_QUEUE="$D/queue.json" DESK_USAGE_DIR="${CMP_PROBE_USAGE:-$D/usage}"; mkdir -p "$DESK_USAGE_DIR"
echo '{"tickets":{"A-1":{"state":"triaged"}}}' > "$DESK_QUEUE"
echo $(( $(date +%s) * 1000 - 600000 )) > "$DESK_USAGE_DIR/probe.at"
out=$(node "$B/pass.mjs" 2>&1); echo "ok   the first pass"
echo $(( $(date +%s) * 1000 - 90000 )) > "$DESK_USAGE_DIR/probe.at"
out=$(node "$B/pass.mjs" 2>&1); echo "ok   the second pass"
rm -rf "$D"
EOF
}
probetree probebase "'past the gap'"
probetree probehead "age > 300e3 ? 'probe due' : age > 60e3 ? 'past the gap' : 'in the gap'"
cmp "$T/probebase" "$T/probehead"
check "a probe stamp a suite left over five minutes old reads as under it, and one past the minute stays past it" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
# The same suite with the machine's usage dir as its own: its stamp is left ten minutes old.
out=$(env -u DESK_USAGE_DIR HOME="$T/live" CMP_PROBE_USAGE="$T/live/.desk-autopilot/usage" bash "$S/compare_pass.sh" "$T/probebase" "$T/probehead" 2>/dev/null); rc=$?
check "a usage dir that is the machine's own keeps its probe stamps as the suite left them" '[ $rc = 1 ] && echo "$out" | grep -qxF "  output head: probe due"'

# An evidence fix keyed by the id each tree's pass hashed from its own start time, one of them all
# digits, filed between two tickets so the key sorts differently on each tree, and its key printed.
fixtree(){ mkdir -p "$T/$1/desk/bin" "$T/$1/tests"; cp "$T/base/tests/test_pass.sh" "$T/$1/tests/"
  cat > "$T/$1/desk/bin/pass.mjs" <<EOF
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.env.DESK_QUEUE, q = JSON.parse(readFileSync(f, 'utf8'));
q.tickets['A-1'] = { ...q.tickets['A-1'], state: 'running' };
q.tickets['evidence-fix-$2'] = { state: '${3:-queued}', file: 'fix-$2.md' };
q.tickets['Z-1'] = { state: 'queued' };
writeFileSync(f, JSON.stringify(q));
console.log('filed evidence-fix-$2');
EOF
}
fixtree fixbase 12345678
fixtree fixhead f0a1b2c3
cmp "$T/fixbase" "$T/fixhead"
check "DS-763 AC4 an evidence fix keyed by an id hashed from the pass's start time is the same ticket on both trees" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
fixtree fixother f0a1b2c3 parked
cmp "$T/fixbase" "$T/fixother"
check "DS-763 AC2 a field of that evidence fix written differently is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue evidence-fix-<SHA1> state: base \"queued\", head \"parked\""'
# A base repair keyed by a red spell its suite worked out from the clock, a few seconds apart on each
# tree, beside an earlier repair keyed by a fixed spell, and both keys printed.
redtree(){ mkdir -p "$T/$1/desk/bin" "$T/$1/tests"; cp "$T/base/tests/test_pass.sh" "$T/$1/tests/"
  cat > "$T/$1/desk/bin/pass.mjs" <<EOF
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.env.DESK_QUEUE, q = JSON.parse(readFileSync(f, 'utf8'));
q.tickets['A-1'] = { ...q.tickets['A-1'], state: 'running' };
q.tickets['base-red-main-20261201000000'] = { state: 'done', branch: 'fix/base-red-main-20261201000000' };
q.tickets['base-red-main-$2'] = { state: '${3:-running}', branch: 'fix/base-red-main-$2' };
writeFileSync(f, JSON.stringify(q));
console.log('2 repairs of main (base-red-main-20261201000000 (PR #950), base-red-main-$2 (PR #951))');
EOF
}
redtree redbase 20261202155415
redtree redhead 20261202155421
cmp "$T/redbase" "$T/redhead"
check "DS-1223 a base repair keyed by a red spell each tree's suite read from the clock is the same ticket on both trees" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
redtree redother 20261202155421 parked
cmp "$T/redbase" "$T/redother"
check "DS-1223 a field of that repair written differently is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue base-red-main-<SHA2> state: base \"running\", head \"parked\""'

# A suite that makes the same empty commit in two clones, a second apart on the head tree only, and a
# pass that prints both SHAs: one SHA on a tree that made them in the same second, two on one that did not.
mkdir -p "$T/commits/desk/bin" "$T/commits/tests"
echo "console.log('heads ' + process.env.C1 + ' ' + process.env.C2);" > "$T/commits/desk/bin/pass.mjs"
cat > "$T/commits/tests/test_pass.sh" <<'EOF'
#!/usr/bin/env bash
SRC="$(cd "$(dirname "$0")/.." && pwd)"; D="$(mktemp -d "${TMPDIR:-/tmp}/test-compare.XXXXXX")"
c(){ git init -q "$D/$1" && git -C "$D/$1" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m same && git -C "$D/$1" rev-parse HEAD; }
C1=$(c one); case "$SRC" in */head) sleep 1 ;; esac; C2=$(c two)
C1=$C1 C2=$C2 node "$SRC/desk/bin/pass.mjs" >/dev/null; echo "ok   the commits"
rm -rf "$D"
EOF
cmp "$T/commits" "$T/commits"
check "DS-763 AC4 the same commit made in different seconds on the two trees has one SHA on both" '[ $rc = 0 ] && [ "$out" = "compare_pass: 1 pass run(s) compared, 0 differ, 0 not compared" ]'

cmp "$T/base" "$T/crash"
check "DS-763 AC5 a pass that fails to run on one tree is reported not compared, and the run exits non-zero" '[ $rc = 2 ] && echo "$out" | grep -qF "test_pass.sh run 1 (before: the first pass): not compared: the pass failed to run on the head: Error [ERR_MODULE_NOT_FOUND]" && echo "$out" | grep -qE "^compare_pass: 0 pass run\(s\) compared, [0-9]+ differ, 2 not compared$"'
cmp "$T/crash" "$T/base"
check "DS-763 AC5 a crash on the base is not compared either" '[ $rc = 2 ] && echo "$out" | grep -qF "not compared: the pass failed to run on the base"'

# A recording $1 of one run that parks A-1 for $2, naming scratch dirs mktemp made in the TMPDIR $3
# ("$3/pass-setup.XXXXXX", so a TMPDIR ending in a slash, as a Mac's does, gives a //) with the random
# name $4, in its output and its queue.
mkrec(){ mkdir -p "$T/$1/test_pass_x.sh"
  cat > "$T/$1/test_pass_x.sh/1.json" <<EOF
{"run":1,"started":1000,"ended":2000,"at_line":0,"exit":0,"signal":null,"archive":null,
 "out":"parked A-1: $2\nlog in $3/pass-setup.$4/state/logs/A-1.log\n",
 "queue":{"tickets":{"A-1":{"state":"parked","why":"$2","wt":"$3/test-pass-other.$4/wt/A-1"}}}}
EOF
}
mkdir -p "$T/own-tmp"
mkrec mk-base 'no CI' "$T/own-tmp/" AbC123; mkrec mk-same 'no CI' "$T/own-tmp/" xY9z8Q; mkrec mk-why 'red CI' "$T/own-tmp/" xY9z8Q
dcmp(){ out=$(TMPDIR=$1 node "$S/compare_pass.mjs" diff "$T/$2" "$T/$3"); rc=$?; }
dcmp "$T/own-tmp/" mk-base mk-same
check "DS-1414 AC1 runs that differ only in a mktemp dir's name under a TMPDIR ending in a slash are the same" '[ $rc = 0 ] && [ "$out" = "compare_pass: 1 pass run(s) compared, 0 differ, 0 not compared" ]'
mkrec mk-base2 'no CI' "$T/own-tmp/sub" AbC123; mkrec mk-same2 'no CI' "$T/own-tmp/sub" xY9z8Q
dcmp "$T/own-tmp/sub" mk-base2 mk-same2
check "DS-1414 AC1 and under any other TMPDIR" '[ $rc = 0 ] && [ "$out" = "compare_pass: 1 pass run(s) compared, 0 differ, 0 not compared" ]'
dcmp "$T/own-tmp/" mk-base mk-why
check "DS-1414 AC2 runs that also differ in a park reason are still listed as differing" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 why: base \"no CI\", head \"red CI\"" && echo "$out" | grep -qxF "  output head: parked A-1: red CI" && ! echo "$out" | grep -q "pass-setup\|test-pass-other"'

# A recording $1 of one run whose output names the file $3 in the scratch dir $2, each part of its path as
# the pass prints it: hidden as … or shown, by how mktemp's letters read.
mkhid(){ mkdir -p "$T/$1/test_pass_x.sh"
  cat > "$T/$1/test_pass_x.sh/1.json" <<EOF
{"run":1,"started":1000,"ended":2000,"at_line":0,"exit":0,"signal":null,"archive":null,"queue":null,
 "out":"Printed by: the output of Read \`$2/wt/$3\`\n"}
EOF
}
# Under tests/run.sh's run dir, in /tmp and elsewhere, and in the TMPDIR of a host action's run.
HOSTRUN="/srv/state/run/DS-1-0123456789abcdef0123456789abcdef01234567-compare-pass"
for d in /tmp /srv/ci; do for r in … desk-test.fTyohw; do for m in … pass-setup.fTyohw; do echo "/other $d/$r/tmp.0/$m"; done; done; done > "$T/hid-forms"
for d in "$HOSTRUN" /srv/state/run/…; do for m in … pass-setup.fTyohw; do echo "$HOSTRUN/scratch $d/scratch/$m"; done; done >> "$T/hid-forms"
printf '%s\n' "$HOSTRUN /srv/state/run/…" "$HOSTRUN /srv/state/run/…/pass-setup.fTyohw" >> "$T/hid-forms"
mkhid hid-base /tmp/…/tmp.0/… a.txt
bad=; while read -r tmp path; do
  mkhid hid-form "$path" a.txt; dcmp "$tmp" hid-base hid-form
  [ $rc = 0 ] && [ "$out" = "compare_pass: 1 pass run(s) compared, 0 differ, 0 not compared" ] || bad="$bad $tmp:$path"
done < "$T/hid-forms"
check "a scratch dir is the same dir whichever parts of its path the pass hid:${bad:- all}" '[ "$(wc -l < "$T/hid-forms")" -eq 14 ] && [ -z "$bad" ]'
mkhid hid-file /tmp/…/tmp.0/… b.txt; dcmp /other hid-base hid-file
check "a different file under a hidden scratch dir is still listed as differing" '[ $rc = 1 ] && echo "$out" | grep -qF "a.txt" && echo "$out" | grep -qF "b.txt"'

# PASS_CMP_KEEP=1 ($1 is 1 or empty), each run in its own scratch TMPDIR $2: the list on stdout, the
# directory it kept (if it says so) and the command it prints to list them again.
keep(){ mkdir -p "$T/$2"
  err=$(PASS_CMP_KEEP=$1 TMPDIR="$T/$2" bash "$S/compare_pass.sh" "$3" "$4" 2>&1 >"$T/$2.out"); rc=$?
  out=$(cat "$T/$2.out"); kept=; redo=$(echo "$err" | grep '^  node ')
  case "$err" in *"kept the recordings and both trees in "*) kept=${err#*kept the recordings and both trees in }; kept=${kept%%; list them again*} ;; esac; }
keep 1 keepfield "$T/base" "$T/field"
check "DS-962 AC1 with the keep switch, a run that differs keeps its recordings and both trees and prints where" '[ $rc = 1 ] && [ -n "$kept" ] && [ -d "$kept/rec/base/test_pass.sh" ] && [ -d "$kept/rec/head/test_pass.sh" ] && [ -f "$kept/base/desk/bin/pass.mjs" ] && [ -f "$kept/head/desk/bin/pass.mjs" ]'
first=$out; out=$(eval "$redo" 2>/dev/null); rc=$?
check "DS-962 AC4 the printed diff on the kept directory lists the same differences again" '[ $rc = 1 ] && [ -n "$out" ] && [ "$out" = "$first" ]'
keep 1 keepsame "$T/base" "$T/same"
check "DS-962 AC2 with the keep switch, a run that lists nothing removes its scratch directory" '[ $rc = 0 ] && [ -z "$kept" ] && [ -z "$(ls -A "$T/keepsame")" ]'
keep '' keepoff "$T/base" "$T/field"
check "DS-962 AC3 without the keep switch, a run that differs removes its scratch directory" '[ $rc = 1 ] && [ -z "$kept" ] && [ -z "$(ls -A "$T/keepoff")" ]'
keep 1 keepcrash "$T/base" "$T/crash"
check "DS-962 AC5 with the keep switch, a run not compared keeps its recordings too" '[ $rc = 2 ] && [ -n "$kept" ] && [ -d "$kept/rec/head/test_pass.sh" ] && [ -f "$kept/head/desk/bin/pass.mjs" ]'

# The head moved its second case into a unit suite: the base's two cases still run against it.
mktree moved running running
printf '#!/usr/bin/env bash\nSRC="$(cd "$(dirname "$0")/.." && pwd)"; B="$SRC/desk/bin"\nnode -e 1; echo "ok   the first pass, all that is left"\n' > "$T/moved/tests/test_pass.sh"
printf '%s\n' '// suite: the second pass, now a unit test' 'console.log("ok   the second pass");' > "$T/moved/tests/test_pass_unit.mjs"
cmp "$T/base" "$T/moved"
check "DS-763 AC6 a head that moved a case into a unit suite runs the base's cases and lists nothing" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'

# A base and head given as commits of a repo, as a later child compares its branch with main.
git init -q -b main "$T/repo"; cp -R "$T/base/." "$T/repo/"
git -C "$T/repo" add -A; git -C "$T/repo" -c user.name=t -c user.email=t@example.com commit -qm base
cp "$T/field/desk/bin/pass.mjs" "$T/repo/desk/bin/pass.mjs"
git -C "$T/repo" -c user.name=t -c user.email=t@example.com commit -qam head
mkdir -p "$T/repo/tests/lib"; cp "$S/lib/automount_path.sh" "$T/repo/tests/lib/"; cp "$S/compare_pass.sh" "$S/compare_pass.mjs" "$S/suite_env.sh" "$T/repo/tests/"; cp "$SRC/desk/bin/dir-lock.mjs" "$SRC/desk/bin/ps-rows.mjs" "$SRC/desk/bin/queue-fields.mjs" "$T/repo/desk/bin/"
out=$(bash "$T/repo/tests/compare_pass.sh" HEAD~1 HEAD 2>/dev/null); rc=$?
check "DS-763 base and head given as commits compare those commits" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue A-1 state: base \"running\", head \"parked\""'
cmp --suite test_nope.sh "$T/base" "$T/same"
check "DS-763 a suite the base lacks is refused" '[ $rc = 2 ]'

# The base's recording cached by commit, in a repo whose base has two suites. ccmp keeps stderr, which
# names each suite as it replays on each tree, and says whether the base was cached and if not why.
CD="$T/cache/desk-skills/compare-pass"; rm -rf "$CD"
git init -q -b main "$T/crepo"; cp -R "$T/base/." "$T/crepo/"; cp "$T/crepo/tests/test_pass.sh" "$T/crepo/tests/test_pass_b.sh"
commit(){ git -C "$T/crepo" add -A; git -C "$T/crepo" -c user.name=t -c user.email=t@example.com commit -qm "$1"; }
commit base; cp "$T/line/desk/bin/pass.mjs" "$T/crepo/desk/bin/pass.mjs"; commit head
mkdir "$T/crepo/tests/lib"; cp "$S/lib/automount_path.sh" "$T/crepo/tests/lib/"; cp "$S/compare_pass.sh" "$S/compare_pass.mjs" "$S/suite_env.sh" "$T/crepo/tests/"; cp "$SRC/desk/bin/dir-lock.mjs" "$SRC/desk/bin/ps-rows.mjs" "$SRC/desk/bin/queue-fields.mjs" "$T/crepo/desk/bin/"
ccmp(){ out=$(bash "$T/crepo/tests/compare_pass.sh" "$@" 2>"$T/err"); rc=$?; }
replayed(){ grep -q " on the base$" "$T/err"; }
entries(){ find "$CD" -name '*.tar' 2>/dev/null | wc -l | tr -d ' '; }
ccmp HEAD~1 HEAD; first=$out; firstrc=$rc
check "DS-963 a base commit's first comparison replays it and caches its recording" '[ $rc = 1 ] && replayed && [ "$(entries)" = 1 ] && grep -q "^compare_pass: cached the base.s recording as $CD/[0-9a-f]*\.tar$" "$T/err"'
ccmp HEAD~1 HEAD
check "DS-963 AC1 a cached base is not replayed, the head is, and the result is the uncached one" '! replayed && grep -q " on the head$" "$T/err" && [ $rc = "$firstrc" ] && [ "$out" = "$first" ] && [ "$(entries)" = 1 ]'
mkdir -p "$T/keepc"; PASS_CMP_KEEP=1 TMPDIR="$T/keepc" ccmp HEAD~1 HEAD; redo=$(grep '^  node ' "$T/err")
check "DS-963 with the keep switch, a comparison against a cached base prints a command that lists it again" '! replayed && [ -n "$redo" ] && [ "$(eval "$redo" 2>/dev/null)" = "$first" ]'
PASS_CMP_CACHE=0 ccmp HEAD~1 HEAD
check "DS-963 AC7 with the cache off both trees are replayed" 'replayed && [ "$out" = "$first" ]'
ccmp HEAD HEAD
check "DS-963 AC2 another base commit is replayed" 'replayed && [ "$(entries)" = 2 ]'
ccmp --suite test_pass.sh HEAD~1 HEAD
check "DS-963 AC2 another set of suites replays the base" 'replayed && [ "$(entries)" = 3 ]'
mkdir -p "$T/fake"
for tool in node git; do
  printf '#!/bin/sh\n[ "$1" = --version ] && { echo "%s version 0.0.0"; exit 0; }\nexec %s "$@"\n' "$tool" "$(command -v $tool)" > "$T/fake/$tool"; chmod +x "$T/fake/$tool"
  PATH="$T/fake:$PATH" ccmp HEAD~1 HEAD
  check "DS-963 AC2 another $tool version replays the base" 'replayed && [ "$out" = "$first" ]'
  rm "$T/fake/$tool"
done
for f in compare_pass.sh compare_pass.mjs suite_env.sh lib/automount_path.sh; do
  cp "$T/crepo/tests/$f" "$T/${f##*/}.orig"; echo '' >> "$T/crepo/tests/$f"
  ccmp HEAD~1 HEAD
  check "DS-963 AC3 a changed $f replays the base" 'replayed && [ "$out" = "$first" ]'
  cp "$T/${f##*/}.orig" "$T/crepo/tests/$f"
done
# The usage probe the recorder holds stamps by, which the fixture checkout lacked until now.
printf 'export const PROBE_EVERY_MS = 300000, PROBE_GAP_MS = 60000;\nexport const usageDir = () => process.env.DESK_USAGE_DIR || "%s";\n' "$T/nousage" > "$T/crepo/desk/bin/usage-probe.mjs"
ccmp HEAD~1 HEAD
check "DS-963 AC3 a changed usage-probe.mjs, whose timings the recorder holds probe stamps by, replays the base" 'replayed && [ "$out" = "$first" ]'
rm "$T/crepo/desk/bin/usage-probe.mjs"
touch "$T/mark"; ccmp "$T/base" "$T/same"; ccmp "$T/base" "$T/same"
check "DS-963 AC4 a base given as a directory is replayed every time and never cached" 'replayed && [ $rc = 0 ] && ! find "$CD" -newer "$T/mark" -name "*.tar" | grep -q .'
# A base whose pass crashes, and one whose suite is stopped by a signal, as Ctrl-C stops one.
cp "$T/crash/desk/bin/pass.mjs" "$T/crepo/desk/bin/pass.mjs"; commit crash
ccmp HEAD HEAD~1; ccmp HEAD HEAD~1
check "DS-963 AC5 a base replay in which a pass crashed is not cached, and says which suite kept it out" '[ $rc = 2 ] && replayed && grep -q "^compare_pass: the base.s recording is not cached: test_pass" "$T/err"'
cp "$T/field/desk/bin/pass.mjs" "$T/crepo/desk/bin/pass.mjs"; echo 'kill -TERM $$' >> "$T/crepo/tests/test_pass.sh"; commit stopped
ccmp HEAD HEAD~2; ccmp HEAD HEAD~2
check "DS-963 AC5 a base replay that was stopped is not cached, and says so" 'replayed && grep -q "^compare_pass: the base.s recording is not cached: .*test_pass\.sh" "$T/err"'
# A base suite that fails a check, as one does on a machine that lacks a tool it uses.
cp "$T/base/desk/bin/pass.mjs" "$T/crepo/desk/bin/pass.mjs"
cp "$T/base/tests/test_pass.sh" "$T/crepo/tests/test_pass.sh"; echo 'echo "FAIL a tool this machine lacks"' >> "$T/crepo/tests/test_pass.sh"; commit failing
ccmp HEAD HEAD~3
check "DS-963 a base suite that failed a check is left out of the entry, which names the check" 'grep -qE "^compare_pass: cached the base.s recording as $CD/[0-9a-f]+\.tar, but for test_pass\.sh: FAIL a tool this machine lacks$" "$T/err"'
ccmp HEAD HEAD~3
check "DS-963 only the base suite the entry lacks is replayed on the base again" 'grep -q "^compare_pass: the base.s recording is cached but for test_pass.sh, so only those are replayed" "$T/err" && grep -q "test_pass.sh on the base$" "$T/err" && ! grep -q "test_pass_b.sh on the base$" "$T/err"'
rm -rf "$CD"; mkdir -p "$CD"
for i in 1 2 3 4 5; do touch -t "20200101000$i" "$CD/old$i.tar"; done
ccmp HEAD~4 HEAD~3
check "DS-963 AC8 a sixth entry removes the oldest, keeping 5" '[ "$(entries)" = 5 ] && [ ! -e "$CD/old1.tar" ] && [ -e "$CD/old2.tar" ]'
ccmp HEAD~4 HEAD~3
check "DS-963 AC8 the entry just written is the one kept" '! replayed'
# A cached base's run an hour and 5 seconds before the head's: a deadline worked out 2 hours on, where
# the head works out 1, reads 5 seconds apart, and is still a difference; a time the run made, a fixed
# one and an elapsed time a few seconds apart are not.
farrec(){ mkdir -p "$T/far/$1/test_pass.sh"; node -e '
const [f, start, due, span] = process.argv.slice(1), s = Number(start), iso = (t) => new Date(t).toISOString();
require("fs").writeFileSync(f, JSON.stringify({ run: 1, started: s, at_line: 0, exit: 0, signal: null,
  out: `A-1 in_progress for ${span}\n`, archive: null, queue: { tickets: { "A-1": { at: iso(s + 1000),
  due: iso(s + due * 3600e3), added_at: "2026-01-02T03:04:05Z" } } } }));' "$T/far/$1/test_pass.sh/1.json" "$2" "$3" "$4"; }
farrec base 1780000000000 2 '0m 05s'; farrec head 1780003605000 1 '0m 09s'
out=$(node "$S/compare_pass.mjs" diff --base-cached "$T/far/base" "$T/far/head" "$T/far"); rc=$?
check "DS-963 AC1 against a cached base a deadline worked out differently is listed though it reads seconds apart" '[ $rc = 1 ] && echo "$out" | grep -qE "^  queue A-1 due: base \"[0-9TZ:.-]+\", head \"[0-9TZ:.-]+\"$" && [ "$(echo "$out" | grep -c "^  ")" = 1 ]'
# When only some base suites came from the cache, the rest were replayed beside the head and are
# matched as in a run without the cache.
fresh=$(node "$S/compare_pass.mjs" diff "$T/far/base" "$T/far/head" "$T/far"); frc=$?
out=$(node "$S/compare_pass.mjs" diff --base-cached=test_other.sh "$T/far/base" "$T/far/head" "$T/far"); rc=$?
check "DS-963 AC1 a base suite replayed in this run is matched as without the cache, though another came from it" '[ $rc = "$frc" ] && [ "$out" = "$fresh" ]'
out=$(node "$S/compare_pass.mjs" diff --base-cached=test_other.sh,test_pass.sh "$T/far/base" "$T/far/head" "$T/far"); rc=$?
check "DS-963 AC1 a base suite named as cached is matched by run only" '[ $rc = 1 ] && echo "$out" | grep -q "^  queue A-1 due: "'
# Records as the recorder saves them, of one suite whose two runs park P-1: run 1 ran from $2 to $3 ms
# after an epoch of its tree's own ($7), parking at $4 ms with question $5; run 2 started at $6 ms and
# holds the park, as run 1 does once it was written. What a loaded machine makes of one park: written further into its run on one tree.
recs(){ mkdir -p "$T/recs/$1/s.sh"; node -e '
  const [dir, epoch, s, e, at, question, s2] = process.argv.slice(1), t = (ms) => Number(epoch) + Number(ms);
  const park = { question, since: new Date(t(at)).toISOString() };
  const rec = (run, started, ended) => JSON.stringify({ run, started: t(started), ended: t(ended), at_line: 0, exit: 0, signal: null, out: "",
    queue: { tickets: t(ended) < t(at) && t(at) < t(s2) ? {} : { "P-1": { state: "parked", park } } }, archive: null });
  require("fs").writeFileSync(dir + "/1.json", rec(1, s, e));
  require("fs").writeFileSync(dir + "/2.json", rec(2, s2, Number(s2) + 1000));
' "$T/recs/$1/s.sh" "$7" "$2" "$3" "$4" "$5" "$6"; }
pdiff(){ out=$(node "$S/compare_pass.mjs" diff "$T/recs/$1" "$T/recs/$2" "$T/recs/$1" "$T/recs/$2"); rc=$?; }
recs pb 0 2000 1250 'repo could not be refreshed' 3000 1795273210286
recs ph 0 31000 30280 'repo could not be refreshed' 32000 1795273672907
pdiff pb ph
check "DS-945 AC1 a park written 29 s further into the same run on one tree is not listed" '[ $rc = 0 ] && [ "$out" = "compare_pass: 2 pass run(s) compared, 0 differ, 0 not compared" ]'
recs pq 0 31000 30280 'which colour?' 32000 1795273672907
pdiff pb pq
check "DS-945 AC2 a park asking something else in the same run is still listed" '[ $rc = 1 ] && echo "$out" | grep -qxF "  queue P-1 park.question: base \"repo could not be refreshed\", head \"which colour?\""'
recs pl 0 31000 3630280 'repo could not be refreshed' 32000 1795273672907
pdiff pb pl
check "DS-945 a park dated an hour past its run on one tree is still listed" '[ $rc = 1 ] && echo "$out" | grep -qE "^  queue P-1 park.since: base \"[0-9T:.-]+Z\", head \"[0-9T:.-]+Z\"$"'
recs gb 0 1000 1500 'stopped by hand' 2000 1795273210286
recs gh 0 20000 21000 'stopped by hand' 41000 1795273672907
pdiff gb gh
check "DS-945 a park the suite wrote between the same two runs on both trees is not listed" '[ $rc = 0 ]'

# A pass stopped by a signal: the recorder in its place ends with the same status, and records it.
echo "process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000);" > "$T/stopped.mjs"
PASS_CMP_NODE="$(command -v node)" PASS_CMP_OUT="$T/stopped" node "$S/compare_pass.mjs" record "$T/stopped.mjs"; rc=$?
check "DS-763 a pass stopped by a signal ends the recorder with its status" '[ $rc = 143 ] && [ "$(jq -r .signal "$T/stopped/1.json")" = SIGTERM ]'

# DS-1566: no replayed suite starts a real Windows program on WSL. TEST_REAL_WSL_CONF stands in for
# /etc/wsl.conf: its automount root holds a powershell.exe in a PATH directory and a Docker Desktop.exe,
# each of which records being run. One pass spawns a bare powershell.exe, as desk-env.mjs windowsFreeGiB does;
# another asks windowsPath for Docker Desktop.exe under the real root, as health.mjs does.
REAL="$T/realwin"; PSD="$REAL/c/Windows/System32/WindowsPowerShell/v1.0"; DD="$REAL/c/Program Files/Docker/Docker/Docker Desktop.exe"
mkdir -p "$PSD" "$(dirname "$DD")"
for x in "$PSD/powershell.exe" "$DD"; do printf '#!/bin/sh\necho ran >> "%s/win.ran"\n' "$T" > "$x"; chmod +x "$x"; done
printf '[automount]\nroot = %s\n' "$REAL" > "$T/real-wsl.conf"
mktree winpath running running; mktree winguard running running
{ echo 'import { spawnSync } from "node:child_process"; spawnSync("powershell.exe");'; cat "$T/base/desk/bin/pass.mjs"; } > "$T/winpath/desk/bin/pass.mjs"
cat > "$T/winguard/desk/bin/pass.mjs" <<EOF
import { spawnSync } from 'node:child_process';
import { windowsPath } from '$SRC/desk/bin/wsl-tools.mjs';
const exe = windowsPath('Docker Desktop.exe', { env: { DESK_WSL_CONF: '$T/real-wsl.conf' } });
if (exe) spawnSync(exe);
console.log('DESK_WSL=' + process.env.DESK_WSL);
EOF
wcmp(){ rm -f "$T/win.ran"; out=$(TEST_REAL_WSL_CONF="$T/real-wsl.conf" PATH="$PSD:$PATH" bash "$S/compare_pass.sh" "$@" 2>"$T/err"); rc=$?; }
# One pass run a suite, and no failing check, which alone would keep a base out of the cache.
for x in winpath winguard; do printf '%s\n' '#!/usr/bin/env bash' 'export DESK_QUEUE="$0.queue.json"; echo "{\"tickets\":{}}" > "$DESK_QUEUE"' \
  'node desk/bin/pass.mjs >/dev/null; echo "ok   ran"' > "$T/$x/tests/test_pass.sh"; done
wcmp "$T/winpath" "$T/winpath"
check "DS-1566 AC1 a replayed suite whose pass spawns a bare powershell.exe does not start the real one" '[ ! -e "$T/win.ran" ] && [ $rc = 0 ]'
PASS_CMP_KEEP=1 TMPDIR="$T" wcmp "$T/winguard" "$T/winguard"
check "DS-1566 AC1 a replayed suite that reaches a program under the real automount root does not start it" '[ ! -e "$T/win.ran" ]'
check "DS-1566 AC1 and fails the comparison, naming the suite, the tree and the program" \
  '[ $rc = 2 ] && [ "$(echo "$out" | grep -cE "^FAIL test_pass.sh on the (base|head) reached a real Windows program under the automount root $REAL/: $DD ")" = 2 ]'
check "DS-1566 AC1 every replayed suite runs as off WSL" 'grep -qF "DESK_WSL=0" "$T"/compare-pass.*/rec/head/test_pass.sh/1.json'
PASS_CMP_RETRY=0 wcmp "$T/base" "$T/winguard"
check "DS-1566 AC1 a suite that reaches one on the head alone fails the comparison too" '[ $rc = 2 ] && echo "$out" | grep -qF "FAIL test_pass.sh on the head reached" && ! echo "$out" | grep -qF "FAIL test_pass.sh on the base reached"'
# A base commit whose suite reached one is never cached, so a later comparison still fails.
git init -q -b main "$T/wrepo"; cp -R "$T/winguard/." "$T/wrepo/"; cp -R "$T/crepo/tests/lib" "$S/compare_pass.sh" "$S/compare_pass.mjs" "$S/suite_env.sh" "$T/wrepo/tests/"
cp "$SRC/desk/bin/dir-lock.mjs" "$SRC/desk/bin/ps-rows.mjs" "$SRC/desk/bin/queue-fields.mjs" "$SRC/desk/bin/wsl-tools.mjs" "$SRC/desk/bin/usage-files.mjs" "$SRC/desk/bin/endpoint-subscriptions.mjs" "$T/wrepo/desk/bin/"
git -C "$T/wrepo" add -A; git -C "$T/wrepo" -c user.name=t -c user.email=t@example.com commit -qm base
rm -rf "$CD"
out=$(TEST_REAL_WSL_CONF="$T/real-wsl.conf" bash "$T/wrepo/tests/compare_pass.sh" HEAD HEAD 2>"$T/err"); rc=$?
check "DS-1566 AC1 a base suite that reached one is not cached, and says why" '[ $rc = 2 ] && replayed && [ "$(entries)" = 0 ] && grep -qF "is not cached: test_pass.sh reached a real Windows program" "$T/err"'

# Two suites on each tree, each noting in one file when it starts and when it ends, waiting up to 3 s
# for all four to start, then running one pass: side by side every one starts before the first ends;
# one after the other each ends before the next starts. Only a base whose tests/pass_setup.sh mints
# SID_SUFFIX runs side by side.
mkdir -p "$T/order/desk/bin" "$T/order/tests"; echo 'SID_SUFFIX=x' > "$T/order/tests/pass_setup.sh"
echo "console.log('ran');" > "$T/order/desk/bin/pass.mjs"
for s in test_pass.sh test_pass_b.sh; do cat > "$T/order/tests/$s" <<'EOF'
#!/usr/bin/env bash
echo start >> "$CMP_ORDER"
for _ in $(seq 30); do [ "$(grep -c start "$CMP_ORDER")" -ge 4 ] && break; sleep 0.1; done
node desk/bin/pass.mjs >/dev/null; echo "ok   ran"
echo end >> "$CMP_ORDER"
EOF
done
cp -R "$T/order" "$T/order-old"; rm "$T/order-old/tests/pass_setup.sh"
order(){ CMP_ORDER="$T/$1.order" PASS_CMP_SERIAL=$2 bash "$S/compare_pass.sh" "$3" "$3" >/dev/null 2>&1; rc=$?; out=$(tr '\n' ' ' < "$T/$1.order"); }
order side '' "$T/order"
check "DS-960 AC2 with no suite option, every suite of both trees starts before the first one ends" '[ $rc = 0 ] && [ "$out" = "start start start start end end end end " ]'
order serial 1 "$T/order"
check "DS-960 AC4 with PASS_CMP_SERIAL=1 the trees and suites run one after the other" '[ $rc = 0 ] && [ "$out" = "start end start end start end start end " ]'
order old '' "$T/order-old"
check "DS-960 a base whose suites mint no SID_SUFFIX runs one after the other" '[ $rc = 0 ] && [ "$out" = "start end start end start end start end " ]'
# Most at once: never more suite replays running than PASS_CMP_JOBS, so a busy runner does not stretch
# every suite many times over.
: > "$T/jobs.order"; CMP_ORDER="$T/jobs.order" PASS_CMP_JOBS=2 bash "$S/compare_pass.sh" "$T/order" "$T/order" >/dev/null 2>&1; rc=$?
most=$(awk '/start/ { n++; if (n > m) m = n } /end/ { n-- } END { print m }' "$T/jobs.order")
check "with PASS_CMP_JOBS=2 at most two suite replays run at once, and all four run" '[ $rc = 0 ] && [ "$most" = 2 ] && [ "$(grep -c start "$T/jobs.order")" = 4 ]'

# The real pass suites against themselves: whatever differs between two runs of one tree is noise. Here
# only test_pass_other_repo.sh, one small suite; the whole replay takes over 6000 CPU seconds, so on a
# main push tests/test_compare_pass_full_<k>.sh replay it in parts, each on a CI shard of its own.
# The trees are directories, so the replay never touches the cache.
touch "$T/mark"
out=$(bash "$S/compare_pass.sh" --suite test_pass_other_repo.sh "$SRC" "$SRC" 2>"$T/err"); rc=$?
check "DS-920 AC1 test_pass_other_repo.sh against the same tree lists nothing" '[ $rc = 0 ] && echo "$out" | grep -qE "^compare_pass: [1-9][0-9]* pass run\(s\) compared, 0 differ, 0 not compared(, [0-9]+ flaked .*)?$"'
# The whole replay's parts (test_compare_pass_full_<k>.sh): skipped, each still checks that the parts
# hold every pass suite once, so tests/run.sh, which fails a suite that ran no check, passes it.
for k in 1 2 3; do
  out=$(PASS_CMP_FULL=0 bash "$S/test_compare_pass_full_$k.sh" 2>&1); rc=$?
  check "a skipped part $k of the whole replay passes with one check, the parts holding every pass suite once" \
    '[ $rc = 0 ] && echo "$out" | grep -q "^ok   the 3 parts hold every pass suite once, and part $k holds [1-9]" && echo "$out" | grep -q "^SKIP DS-763 AC4 the pass shell suites of part $k of 3" && echo "$out" | grep -qx "1 checks passed, 0 failed"'
done
check "DS-963 AC6 the same-tree replay replays the base and caches nothing" 'replayed && ! find "$CD" -newer "$T/mark" -name "*.tar" | grep -q .'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" = 0 ]
