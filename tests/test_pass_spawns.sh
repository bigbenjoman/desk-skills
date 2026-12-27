#!/usr/bin/env bash
# suite: pass: spawns (the memory ladder, the soft deadline, placeholder branches, Test sign-in, --batch)
# layer: L3
# budget: 107 DS-1965 (81 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22, est. 86 with DS-1965's one pass more)
# pass.mjs deciding what starts: the memory ladder, a pass past its soft deadline, an environment outage,
# a branch with a placeholder left in, a ticket that renders with §4 Test sign-in unset, and --batch. The first of five
# parts: cloud workers are tests/test_pass_spawns_cloud.sh; refused spawn writes, the test lock queue,
# kept worktrees, recoveries, read-only clones and links tests/test_pass_spawns_recovery.sh; tracker
# steps, per-file budgets and conflicts tests/test_pass_spawns_files.sh; screenshots, follow steps,
# the ledger and the worker model tests/test_pass_spawns_screenshots.sh. Runs the real pass.mjs,
# queue.mjs, harvest.mjs, batch-state.mjs and briefing.mjs with stub claude, gh, desk-jira,
# setup-worktree and spawn-worker (tests/pass_setup.sh, via tests/pass_spawns_setup.sh). Scratch HOME
# only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"

# ---- DS-271: no CI runner shares the memory ladder
# A waiting marker an older desk left behind holds nothing, and the pass writes none of its own.
export DESK_CONFIG="$T/config.md" DESK_QUEUE="$T/queue-mt.json" DESK_AUTOPILOT_STATE="$T/state-mt"
mkdir -p "$T/state-mt/logs"; MT="$DESK_HOME/memory-turns"; mkdir -p "$MT"
q init mt; q set-batch concurrency=2
q add M-1; q set M-1 state=running branch=fix/M-1 session_id=live-1
q add M-2; q set M-2 state=triaged
printf '{"side":"ci","since":%s,"at":%s,"why":"12.0G available","pid":%s}\n' "$(( ($(date +%s) - 300) * 1000 ))" "$(( ($(date +%s) - 60) * 1000 ))" "$$" > "$MT/ci.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-271 AC3 an old CI waiting marker holds nothing: the worker spawns" '[ "$(field M-2 state)" = "\"running\"" ] && ! echo "$out" | grep -q "CI is waiting"'
check "DS-271 AC3 the memory line has no runner segment" 'echo "$out" | grep -qE "memory: vmmem=[0-9.]+G avail=[0-9.]+G$"'
q add M-3; q set M-3 state=triaged; q set-batch concurrency=3
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-271 AC3 held for memory, the pass writes no waiting marker" '[ "$(field M-3 state)" = "\"triaged\"" ] && [ "$(ls "$MT")" = ci.json ]'

# ---- the soft deadline: a pass the supervisor gives a limit (DESK_PASS_LIMIT_MS) starts no worker past
# 80% of it, and still prints its verdict and writes its metrics line. A 1 ms limit is past at once.
export DESK_QUEUE="$T/queue-sd.json" DESK_AUTOPILOT_STATE="$T/state-sd"
mkdir -p "$T/state-sd/logs"
q init sd; q set-batch concurrency=2
q add SD-1; q set SD-1 state=triaged branch=fix/SD-1
jout=$(DESK_PASS_LIMIT_MS=1 node "$B/pass.mjs" --json 2>/dev/null)
check "pass soft deadline: past it, the triaged ticket is not started and stays queued for the next pass" \
  '[ "$(field SD-1 state)" = "\"triaged\"" ] && [ "$(field SD-1 session_id)" = null ]'
check "pass soft deadline: the pass still prints its JSON verdict, naming the deferred start" \
  'echo "$jout" | jq -e "(.status | type == \"string\") and .status != \"error\" and (.message | test(\"deferred: past soft deadline — starting workers\"))" >/dev/null'
check "pass soft deadline: the pass still writes its metrics line, recording what it deferred: the starts, then the merged-PR reads, the design ref sweep (DS-1294) and the daily levers evaluation" \
  '[ "$(wc -l < "$T/state-sd/passes.jsonl")" -eq 1 ] && tail -n 1 "$T/state-sd/passes.jsonl" | jq -e ".spawned == 0 and .deferred == [\"starting workers: the tickets not yet started stay queued\", \"merge stages and review misses: the merged PRs not yet read stay due\", \"the design ref sweep: it stays due\", \"the daily levers evaluation: it stays due\"]" >/dev/null'
check "pass soft deadline: the why-idle line gives the deadline as the reason, so no desk finding says the ticket has none" \
  'echo "$jout" | grep -q "the pass was past its soft deadline, so it started none" && ! echo "$jout" | grep -q "no reason recorded"'
check "DS-1827 AC1/AC2 the pass's decision record holds the ticket it did not start on the soft deadline, with the rooms and the binding limit" \
  'tail -n 1 "$T/state-sd/pass-decisions.jsonl" | jq -e "(.candidates | map(select(.key == \"SD-1\") | del(.pool)) == [{\"key\":\"SD-1\",\"kind\":\"new\",\"verdict\":\"held\",\"reason\":\"soft-deadline\",\"stage\":\"0\"}]) and .binding == \"soft-deadline\" and (.rooms | has(\"machine\") and has(\"repo\") and has(\"memory\"))" >/dev/null'
check "DS-1867 AC3 that record names the ticket's pool and the pass's next check, at no set time as a session ran it" \
  'tail -n 1 "$T/state-sd/pass-decisions.jsonl" | jq -e "(.candidates[] | select(.key == \"SD-1\") | .pool.vendor == \"claude\") and .next_check == {\"event\":\"next-pass\",\"at\":null} and (has(\"next_pass_at\") | not)" >/dev/null'
# The control: under a limit not yet near, the same ticket starts, and nothing is deferred.
out=$(DESK_PASS_LIMIT_MS=1200000 node "$B/pass.mjs" 2>&1)
check "pass soft deadline: before it, the same ticket starts and nothing is said deferred" \
  '[ "$(field SD-1 state)" = "\"running\"" ] && ! echo "$out" | grep -q "deferred: past soft deadline" && ! tail -n 1 "$T/state-sd/passes.jsonl" | jq -e "has(\"deferred\")" >/dev/null'
check "DS-1827 AC1 the next pass's decision record has SD-1 started, and no rooms on a pass that started one" \
  '[ "$(wc -l < "$T/state-sd/pass-decisions.jsonl")" -eq 2 ] && tail -n 1 "$T/state-sd/pass-decisions.jsonl" | jq -e "(.candidates | map(select(.key == \"SD-1\")) | .[0].verdict == \"started\") and (has(\"rooms\") | not)" >/dev/null'
check "pass soft deadline: its heartbeat records when the supervisor kills it, about the limit after the pass, so its batch reads live until then" \
  'node -e "const b = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")); const d = Date.parse(b.until) - Date.parse(b.pass); process.exit(d > 1100e3 && d <= 1200e3 ? 0 : 1)" "$T"/state-sd/orchestrators/*.json'

# ---- DS-2052: starts overlap, with their checks made as they are one at a time, and stop in time for
# the later steps. The stub says when each preflight and spawn began and ended, and OV-2's preflight lasts
# until OV-4's begins, for up to 60 seconds, so a slow machine never reads as one start at a time.
export DESK_QUEUE="$T/queue-ov.json" DESK_AUTOPILOT_STATE="$T/state-ov"
mkdir -p "$T/state-ov/logs" "$T/state-ov/triage"
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.saved"
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
w=spawn; [ "\$3" = preflight ] && w=preflight
echo "\$1 \$w begins \${AUTOPILOT_PORT:-}" >> "$T/ov-calls"; sleep 2
n=0; while [ "\$1 \$w" = "OV-2 preflight" ] && [ \$n -lt 60 ] && ! grep -q "^OV-4 preflight begins" "$T/ov-calls"; do sleep 1; n=\$((n+1)); done
echo "\$1 \$w ends" >> "$T/ov-calls"
if [ \$w = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=\$1"; fi
EOF
q init ov; q set-batch concurrency=3
for k in OV-1 OV-2 OV-3 OV-4; do q add $k; q set $k state=triaged branch=fix/$k; done
# OV-3 names a file OV-1 does, and a file has one place. It is read second, so the loop waits for OV-1's
# start before it, and OV-2 and OV-4 are the starts that overlap.
for k in OV-1 OV-3; do printf '{"ticket":"%s","summary":"s","files_in_scope":["src/pay.ts"]}' $k > "$T/state-ov/triage/$k.json"; done
cp "$T/config.md" "$T/config-ov.md"; printf '\n## 3b. Budgets\n| Field | Recommended | Your setting |\n|---|---|---|\n| Per-file collision budget | `2` | `1` |\n' >> "$T/config-ov.md"
: > "$T/ov-calls"; out=$(DESK_CONFIG="$T/config-ov.md" node "$B/pass.mjs" 2>&1)
before(){ [ "$(grep -n -m1 "^$1" "$T/ov-calls" | cut -d: -f1)" -lt "$(grep -n -m1 "^$2" "$T/ov-calls" | cut -d: -f1)" ]; }
check "DS-2052 AC3 the waits of two starts overlap: the second's preflight begins before the first's ends" 'before "OV-4 preflight begins" "OV-2 preflight ends"'
check "DS-2052 AC3 the worker cap holds as one at a time: 3 slots start 3 tickets, less the one its file holds" \
  '[ "$(field OV-1 state)$(field OV-2 state)$(field OV-4 state)" = "\"running\"\"running\"\"running\"" ] && [ "$(tail -n 1 "$T/state-ov/passes.jsonl" | jq -c ".cap.started")" = 3 ]'
check "DS-2052 AC3 the collision check holds: a ticket on a file of one still starting is held, not started beside it" \
  '[ "$(field OV-3 state)" = "\"triaged\"" ] && ! grep -q "^OV-3 " "$T/ov-calls"'
check "DS-2052 AC3 each start has a port of its own" '[ "$(grep -E "spawn begins" "$T/ov-calls" | cut -d" " -f4 | sort -u | grep -c .)" = 3 ]'
check "DS-2052 AC1 the metrics line times each start" 'tail -n 1 "$T/state-ov/passes.jsonl" | jq -e "[.starts[].key] == [\"OV-1\",\"OV-2\",\"OV-4\"] and ([.starts[].ms] | min) >= 4000" >/dev/null'
# The recent passes took 15 of the 20 minutes after their spawn loop, and 6 for a start: none is begun.
export DESK_QUEUE="$T/queue-tl.json" DESK_AUTOPILOT_STATE="$T/state-tl"
mkdir -p "$T/state-tl/logs"; q init tl; q set-batch concurrency=3
for k in TL-1 TL-2; do q add $k; q set $k state=triaged branch=fix/$k; done
printf '{"at":"2026-12-27T10:00:00.000Z","spawned":1,"starts":[{"key":"X","ms":360000}],"phases":{"setup":1,"spawn loop":360000,"held tickets and releases":900000}}\n' > "$T/state-tl/passes.jsonl"
jout=$(DESK_PASS_LIMIT_MS=1200000 node "$B/pass.mjs" --json 2>/dev/null)
check "DS-2052 AC1 a pass whose time left would not cover one more start and the later steps starts none, says how many wait, and goes on to its later steps" \
  'echo "$jout" | jq -e ".message | test(\"deferred: too little time left — starting workers: one more start \\\\(6m 0s\\\\) and the later steps \\\\(15m 0s\\\\).*; 2 tickets wait for the next pass\")" >/dev/null && [ "$(wc -l < "$T/state-tl/passes.jsonl")" -eq 2 ]'
check "DS-2052 AC2 the tickets left over are ready for the next pass, with no try used" \
  '[ "$(field TL-1 state)$(field TL-2 state)" = "\"triaged\"\"triaged\"" ] && [ "$(field TL-1 session_id)$(field TL-2 session_id)" = nullnull ]'
cp "$T/spawn-worker.saved" "$T/desk/bin/spawn-worker.sh"
check "DS-2052 AC4 a pass keeps the step it is in as it goes, for one killed before its line" 'jq -e ".pid and .since and .phases.liveness != null and (.step | type) == \"string\"" "$T/state-tl/pass-progress.json" >/dev/null'

# ---- An environment outage (every preflight check unanswered, and a probe start failing too)
# stops the spawn loop at the first ticket, and is the reason given for it and for the one never reached.
export DESK_QUEUE="$T/queue-eo.json" DESK_AUTOPILOT_STATE="$T/state-eo"
mkdir -p "$T/state-eo/logs"
q init eo; q set-batch concurrency=2
q add EO-1; q set EO-1 state=triaged branch=fix/EO-1
q add EO-2; q set EO-2 state=triaged branch=fix/EO-2
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.saved"; cp "$T/stub/claude" "$T/claude.saved"
cat > "$T/desk/bin/spawn-worker.sh" <<'SPAWN'
echo "  W_IN   ?        FAIL (wanted OK)"; echo "  DENY   ?        FAIL (wanted BLOCKED)"
echo "[preflight] FAILED — refusing to spawn $1" >&2; exit 1
SPAWN
printf '#!/bin/sh\n[ "$1" = -p ] && { echo "EIO: i/o error, read" >&2; exit 1; }\necho "[]"\n' > "$T/stub/claude"
age_probes; out=$(node "$B/pass.mjs" 2>&1)
cp "$T/spawn-worker.saved" "$T/desk/bin/spawn-worker.sh"; cp "$T/claude.saved" "$T/stub/claude"; age_probes
check "DS-1965 AC1 a spawn loop stopped by an environment outage gives it as the reason for every ticket left waiting" \
  '[ "$(field EO-1 state)" = "\"triaged\"" ] && [ "$(field EO-2 state)" = "\"triaged\"" ] && echo "$out" | grep -qE "why idle: 2 eligible ticket\(s\) spawned nothing — claude cannot start on this computer since .*EIO: i/o error, read.*, an environment outage" && ! echo "$out" | grep -q "no reason recorded"'

# ---- DS-346: a queued branch with a convention placeholder left in, and no worktree yet, is
# rebuilt from the key and the triage summary before the worktree is set up. A kept worktree's is not.
export DESK_QUEUE="$T/queue-br.json" DESK_AUTOPILOT_STATE="$T/state-br"
mkdir -p "$T/state-br/logs" "$T/state-br/triage" "$T/wt/B-2"
q init br; q set-batch concurrency=3
q add B-1; q set B-1 state=triaged 'branch=fix/B-1-<slug>'
printf '{"ticket":"B-1","summary":"Triage keeps the <slug> placeholder in"}' > "$T/state-br/triage/B-1.json"
q add B-2; q set B-2 state=triaged 'branch=fix/B-2-<slug>'
q add B-3; q set B-3 state=triaged branch=fix/B-3-already-fine
out=$(node "$B/pass.mjs" 2>&1)
check "DS-346 AC3 the placeholder branch is rebuilt from key and summary, and the worker spawns on it" \
  '[ "$(field B-1 branch)" = "\"fix/B-1-triage-keeps-the-slug-placeholder-in\"" ] && [ "$(field B-1 state)" = "\"running\"" ] && echo "$out" | grep -qF "branch fix/B-1-<slug> was unusable"'
check "DS-346 AC3 a ticket whose worktree is kept keeps its branch" '[ "$(field B-2 branch)" = "\"fix/B-2-<slug>\"" ]'
check "DS-346 AC3 a usable branch is left as it is" '[ "$(field B-3 branch)" = "\"fix/B-3-already-fine\"" ]'
# The convention's other placeholder, <kebab-slug>, is rebuilt the same way, keeping its prefix.
export DESK_QUEUE="$T/queue-kb.json" DESK_AUTOPILOT_STATE="$T/state-kb"
mkdir -p "$T/state-kb/logs" "$T/state-kb/triage"
q init kb; q set-batch concurrency=3
q add B-4; q set B-4 state=triaged 'branch=feat/B-4-<kebab-slug>'
printf '{"ticket":"B-4","summary":"Branch keeps the <kebab-slug> placeholder"}' > "$T/state-kb/triage/B-4.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-177 AC1 a <kebab-slug> branch is rebuilt from the title, keeping its prefix, with no < or >" \
  '[ "$(field B-4 branch)" = "\"feat/B-4-branch-keeps-the-kebab-slug-placeholder\"" ] && [ "$(field B-4 state)" = "\"running\"" ] && echo "$out" | grep -qF "branch feat/B-4-<kebab-slug> was unusable"'

# ---- #1361: a ticket that renders, with an app to run and §4 Test sign-in unset, is asked for the row
# at spawn, not after its PR opens; with the row set it spawns.
export DESK_QUEUE="$T/queue-sg.json" DESK_AUTOPILOT_STATE="$T/state-sg" DESK_CONFIG="$T/config-sg.md"
cp "$T/config.md" "$DESK_CONFIG"; mkdir -p "$T/state-sg/logs" "$T/state-sg/triage"
printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Dev server | `npm run dev` |\n' >> "$DESK_CONFIG"
q init sg; q set-batch concurrency=3
q add SG-1; q set SG-1 state=triaged branch=feat/SG-1 lane=A
printf '{"ticket":"SG-1","summary":"A new page","renders":true}' > "$T/state-sg/triage/SG-1.json"
q add SG-2; q set SG-2 state=triaged branch=fix/SG-2
printf '{"ticket":"SG-2","summary":"A query fix","renders":false}' > "$T/state-sg/triage/SG-2.json"
out=$(node "$B/pass.mjs" 2>&1)
check "#1361 a ticket that renders is parked at spawn on the unset Test sign-in row, with no worker" \
  '[ "$(field SG-1 state)" = "\"parked\"" ] && [ "$(field SG-1 session_id)" = null ] && jq -r ".tickets[\"SG-1\"].park.question" "$DESK_QUEUE" | grep -q "^NEEDS ROW — SG-1 renders, .* §4 Test sign-in is unset, so no worker was spawned" && [ "$(jq -r ".tickets[\"SG-1\"].park.kind" "$DESK_QUEUE")" = question ]'
check "#1361 one that renders nothing spawns" '[ "$(field SG-2 state)" = "\"running\"" ]'
printf '| Test sign-in | `dev-user@example.test` |\n' >> "$DESK_CONFIG"
q requeue SG-1 >/dev/null 2>&1
out=$(node "$B/pass.mjs" 2>&1)
check "#1361 with the row set, it spawns" '[ "$(field SG-1 state)" = "\"running\"" ]'
# #1363: with a user the repo's seed files create, desk sets the row itself, logs it, and the ticket spawns.
cp "$T/config.md" "$DESK_CONFIG"; printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Dev server | `npm run dev` |\n' >> "$DESK_CONFIG"
mkdir -p "$T/repo/prisma"; printf "await db.user.create({ data: { email: 'maya.dev@acme.test' } });\n" > "$T/repo/prisma/seed.ts"
q add SG-3; q set SG-3 state=triaged branch=feat/SG-3 lane=A
printf '{"ticket":"SG-3","summary":"Another page","renders":true}' > "$T/state-sg/triage/SG-3.json"
out=$(node "$B/pass.mjs" 2>&1)
rm -rf "$T/repo/prisma"
check "#1363 a seeded user is taken for Test sign-in at spawn: the row is written noted as desk's, and the ticket spawns" \
  '[ "$(field SG-3 state)" = "\"running\"" ] && grep -qF "| Test sign-in | \`maya.dev@acme.test\` (set by desk: a development user prisma/seed.ts creates;" "$DESK_CONFIG" && echo "$out" | grep -qF "SG-3: desk set config §4 \"Test sign-in\" = maya.dev@acme.test"'
check "#1363 and it is a taken decision for the check-in digest" 'jq -e "select(.chose == \"maya.dev@acme.test\" and .ticket == \"config\")" "$T/state-sg/decisions.jsonl" >/dev/null'
# A decision log that cannot be written is said, not claimed to be in the digest.
cp "$T/config.md" "$DESK_CONFIG"; printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Dev server | `npm run dev` |\n' >> "$DESK_CONFIG"
mkdir -p "$T/repo/prisma"; printf "await db.user.create({ data: { email: 'omar.dev@acme.test' } });\n" > "$T/repo/prisma/seed.ts"
chmod a-w "$T/state-sg/decisions.jsonl"
for k in SG-1 SG-2 SG-3; do q set "$k" state=done; done; q add SG-4; q set SG-4 state=triaged branch=feat/SG-4 lane=A
printf '{"ticket":"SG-4","summary":"A third page","renders":true}' > "$T/state-sg/triage/SG-4.json"
out=$(node "$B/pass.mjs" 2>&1)
rm -rf "$T/repo/prisma"; chmod u+w "$T/state-sg/decisions.jsonl"
check "#1363 with the decision log unwritable, the line says the digest does not list it, and the ticket still spawns" \
  '[ "$(field SG-4 state)" = "\"running\"" ] && echo "$out" | grep -q "SG-4: desk set config §4 \"Test sign-in\" = omar.dev@acme.test .*the decision log could not be written (.*), so the check-in digest does not list it" && ! echo "$out" | grep -q "SG-4: .*; in the check-in digest$"'
export DESK_CONFIG="$T/config.md"

# ---- DS-1441: a preflight whose checks fell back from Haiku to the worker's model says so, and the
# start records it on the ticket; a preflight with no fallback records none.
export DESK_QUEUE="$T/queue-hf.json" DESK_AUTOPILOT_STATE="$T/state-hf"
mkdir -p "$T/state-hf/logs"
q init hf; q set-batch concurrency=3
q add HF-1; q set HF-1 state=triaged branch=fix/HF-1
q add HF-2; q set HF-2 state=triaged branch=fix/HF-2
q add HF-3; q set HF-3 state=triaged branch=fix/HF-3
cp "$T/desk/bin/spawn-worker.sh" "$T/spawn-worker.saved"
cat > "$T/desk/bin/spawn-worker.sh" <<'SPAWN'
if [ "$3" != preflight ]; then echo "[spawn] ticket=$1"; exit 0; fi
echo "[preflight] $1"
echo "[preflight] cost=0.2 turns=6"
if [ "$1" = HF-3 ]; then echo "[preflight] haiku-fallback: the session on haiku gave no reply; the checks ran again on opus"
  echo "  DENY   OK       FAIL (wanted BLOCKED)"; echo "[preflight] FAILED — refusing to spawn $1" >&2; exit 1; fi
if [ "$1" = HF-1 ]; then echo "[preflight] haiku-fallback: the session on haiku answered no check (the model was refused); the checks ran again on opus"
else echo "[preflight] checks on haiku, the start check on opus"; fi
echo "  MODEL  opus     ok"
echo "[preflight] pass"
SPAWN
out=$(node "$B/pass.mjs" 2>&1)
cp "$T/spawn-worker.saved" "$T/desk/bin/spawn-worker.sh"
check "DS-1441 AC3 a preflight whose checks fell back from haiku records the fallback on the ticket, and the ticket starts" \
  '[ "$(field HF-1 state)" = "\"running\"" ] && [ "$(field HF-1 preflight_fallback)" = "\"haiku\"" ]'
check "DS-1441 AC3 the spawn line says why its checks fell back" \
  'echo "$out" | grep -qF "(its preflight checks fell back from haiku: the session on haiku answered no check (the model was refused); the checks ran again on opus)"'
check "DS-1441 AC3 a preflight that fails after its checks fell back from haiku records the fallback on the failed ticket, and its reason says so" \
  '[ "$(field HF-3 state)" = "\"failed\"" ] && [ "$(field HF-3 preflight_fallback)" = "\"haiku\"" ] && field HF-3 failed | grep -qF "haiku-fallback: the session on haiku gave no reply"'
check "DS-1441 AC1 a preflight whose checks ran on haiku and whose start check passed records no fallback" \
  '[ "$(field HF-2 state)" = "\"running\"" ] && [ "$(field HF-2 preflight_fallback)" = null ] && ! echo "$out" | grep -q "HF-2 .*fell back from haiku"'

# ---- DS-1551: the text-model lever's draw reaches a ticket's Stage 7 start alone, at high effort, and
# one the CLI cannot start on it falls back to the row's model.
export DESK_QUEUE="$T/queue-tm.json" DESK_AUTOPILOT_STATE="$T/state-tm"
mkdir -p "$T/state-tm/logs" "$T/state-tm/handoffs"
q init tm; q set-batch concurrency=4
tm_pin(){ printf '{"set":[%s],"arms":{"text-model":"%s"},"trial_ids":{},"values":{"text-model":"%s"},"at":"2026-01-01T00:00:00.000Z"}' "$([ "$1" = config ] || printf '"text-model"')" "$1" "$1"; }
for k in TM-1:sonnet TM-2:config TM-3:sonnet; do
  n=${k%:*}; git -C "$T/repo" worktree add -q -b "fix/$n" "$T/wt/$n" 2>/dev/null
  q add "$n"; q set "$n" state=triaged lane=A "branch=fix/$n" "worktree=$T/wt/$n" handoff=pending handoff_stage=7 "levers=$(tm_pin "${k#*:}")"
  hfile "$n" 7 "typecheck: pass"
done
cat > "$T/desk/bin/spawn-worker.sh" <<SPAWN
if [ "\$3" != preflight ]; then echo "\$1 stage=\${AUTOPILOT_START_STAGE:-} textstep=\${AUTOPILOT_TEXT_STEP:-} model=\${AUTOPILOT_MODEL:-} effort=\${AUTOPILOT_EFFORT:-} fallback=\${AUTOPILOT_MODEL_FALLBACK:-}" >> "$T/tm-starts"; echo "[spawn] ticket=\$1"; exit 0; fi
echo "[preflight] \$1"
if [ "\$1" = TM-3 ] && [ "\${AUTOPILOT_MODEL:-}" = sonnet ]; then echo "  MODEL  FAIL    sonnet: no such model"; echo "[preflight] FAILED — refusing to spawn \$1" >&2; exit 1; fi
echo "  MODEL  \${AUTOPILOT_MODEL:-default}     ok"
echo "[preflight] pass"
SPAWN
out=$(node "$B/pass.mjs" 2>&1)
# The §3b cap here is 3, so the fresh start has a pass of its own.
tm3=$(field TM-3 model_fallback)
for n in TM-1 TM-2 TM-3; do q set "$n" state=done; done
q add TM-4; q set TM-4 state=triaged branch=fix/TM-4 "levers=$(tm_pin sonnet)"
# A pin of a repo on `auto` that never enrolled text-model: its baseline is there, with no arm.
git -C "$T/repo" worktree add -q -b fix/TM-5 "$T/wt/TM-5" 2>/dev/null
q add TM-5; q set TM-5 state=triaged lane=A branch=fix/TM-5 "worktree=$T/wt/TM-5" handoff=pending handoff_stage=7 'levers={"set":["worker-model"],"arms":{"worker-model":"sonnet"},"trial_ids":{},"values":{"text-model":"config","worker-model":"sonnet"},"at":"2026-01-01T00:00:00.000Z"}'
hfile TM-5 7 "typecheck: pass"
# A round that parked at Stage 7 with no handoff behind it, on a ticket that drew both levers.
git -C "$T/repo" worktree add -q -b fix/TM-6 "$T/wt/TM-6" 2>/dev/null
q add TM-6; q set TM-6 state=triaged lane=A branch=fix/TM-6 "worktree=$T/wt/TM-6" 'last_round={"stage":"7/9","question":"which title?"}' 'levers={"set":["worker-model","text-model"],"arms":{"worker-model":"sonnet","text-model":"sonnet"},"trial_ids":{},"values":{"text-model":"sonnet","worker-model":"sonnet"},"at":"2026-01-01T00:00:00.000Z"}'
out=$(node "$B/pass.mjs" 2>&1)
cp "$T/spawn-worker.saved" "$T/desk/bin/spawn-worker.sh"
check "DS-1551 AC1 a ticket on the sonnet arm starts Stage 7 on sonnet at high effort" 'grep -qE "^TM-1 .*model=sonnet effort=high fallback=$" "$T/tm-starts"'
check "DS-1551 AC1 one on the config arm starts Stage 7 as before" 'grep -q "^TM-2 " "$T/tm-starts" && ! grep -qE "^TM-2 .*model=sonnet" "$T/tm-starts" && ! grep -qE "^TM-2 .*effort=high" "$T/tm-starts"'
check "DS-1551 AC1 a ticket on the sonnet arm starts from Stage 0 as before" 'grep -q "^TM-4 " "$T/tm-starts" && ! grep -qE "^TM-4 .*(model=sonnet|effort=high)" "$T/tm-starts"'
check "DS-1551 AC4 a ticket that drew no text-model arm starts Stage 7 on the model worker-model drew, its effort the row's" 'grep -qE "^TM-5 .*model=sonnet effort= fallback=$" "$T/tm-starts"'
check "DS-1634 a round resumed at Stage 7 on the text model says so, as a handoff's start does, and a Stage 0 start does not" \
  'grep -qE "^TM-6 stage=7 textstep=1 model=sonnet effort=high " "$T/tm-starts" && grep -qE "^TM-1 stage=7 textstep=1 " "$T/tm-starts" && grep -qE "^TM-4 stage= textstep= " "$T/tm-starts"'
check "DS-1551 AC2 where the CLI cannot start on sonnet, Stage 7 runs on the row's model and records the fallback" \
  'grep -qE "^TM-3 .*fallback=sonnet$" "$T/tm-starts" && ! grep -qE "^TM-3 .*(model=sonnet|effort=high)" "$T/tm-starts" && [ "$tm3" = "\"sonnet\"" ]'

# ---- DS-1512: a red base's repair is the next pass's first spawn. With every slot of a full batch busy,
# at the §3b cap (3 here), it starts in one slot of its own above it; with one slot free it takes it
# ahead of a ticket queued before it.
export DESK_QUEUE="$T/queue-rr.json" DESK_AUTOPILOT_STATE="$T/state-rr"
mkdir -p "$T/state-rr/logs"
q init rr; q set-batch concurrency=3
for k in RR-1 RR-2 RR-3; do q add "$k"; q set "$k" state=running "branch=fix/$k" "session_id=live-$k" "running_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"; done
q add RR-4; q set RR-4 state=triaged branch=fix/RR-4
q add RR-9; q set RR-9 state=triaged branch=fix/RR-9 admitted_by=base-red
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1512 AC4 a full batch at its cap: the newly queued repair starts in its own slot, and no other ticket takes it" \
  '[ "$(field RR-9 state)" = "\"running\"" ] && [ "$(field RR-4 state)" = "\"triaged\"" ] && echo "$out" | grep -q "RR-9: a red base.s repair, started in its own slot above every count"'
# DS-1691 AC2/AC3: the pass records that start as the repair's, and desk-q audit's cap check reads one
# slot above a full cap of 3 as the repair's own, not a break.
check "DS-1691 the repair's slot above a full cap is recorded on the cap line, and desk-q audit finds no cap break" \
  'tail -n 1 "$T/state-rr/passes.jsonl" | jq -ce .cap | node --input-type=module -e "import { readFileSync } from \"node:fs\"; import { capExceeded } from \"$B/pass-metrics.mjs\"; const c = JSON.parse(readFileSync(0, \"utf8\")); process.exit(c.effective === 3 && c.running === 3 && c.started === 1 && c.repair === 1 && !capExceeded(c) ? 0 : 1)"'
export DESK_QUEUE="$T/queue-rf.json" DESK_AUTOPILOT_STATE="$T/state-rf"
mkdir -p "$T/state-rf/logs"
q init rf; q set-batch concurrency=2
q add RF-1; q set RF-1 state=running branch=fix/RF-1 session_id=live-1
q add RF-2; q set RF-2 state=triaged branch=fix/RF-2
q add RF-9; q set RF-9 state=triaged branch=fix/RF-9 admitted_by=base-red
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1512 AC1 one slot free: the repair takes it ahead of the ticket queued before it" \
  '[ "$(field RF-9 state)" = "\"running\"" ] && [ "$(field RF-2 state)" = "\"triaged\"" ]'

# ---- pass.mjs --batch X-1, with no queue or state exported, works X-1's queue, and the
# worktree setup and the worker it starts resolve X-1's queue and state too (spawns_x1_batch,
# tests/pass_spawns_setup.sh, which the later parts run to rebuild this batch).
spawns_x1_batch
want="DESK_STATE='$X1S'
DESK_QUEUE='$X1Q'"
check "DS-303 AC3 pass.mjs --batch X-1 spawns X-1's ticket" '[ "$(x1field X-9 state)" = "\"running\"" ] && [ ! -f "$STQ" ]'
check "DS-303 AC3 the worktree setup it starts acts on X-1" '[ "$(cat "$T/x1-setup" 2>/dev/null)" = "$want" ]'
check "DS-303 AC3 the worker it starts acts on X-1" '[ "$(cat "$T/x1-spawn" 2>/dev/null)" = "$want" ]'
check "DS-303 AC3 the pass keeps its own state in X-1's folder" '[ -d "$X1S/logs" ]'
check "DS-698 AC1 the pass's metrics line carries each setup step's duration for the ticket it spawned" \
  'tail -n 1 "$X1S/passes.jsonl" | jq -e ".setup | map(select(.key == \"X-9\")) == [{\"key\":\"X-9\",\"kept\":false,\"steps\":{\"config\":1,\"checkout\":2,\"install\":41}}]" >/dev/null'
check "DS-698 a worktree resumed from an unfinished setup is timed as a new one, not a kept one" \
  'tail -n 1 "$X1S/passes.jsonl" | jq -e ".setup | map(select(.key == \"X-11\")) | .[0].kept == false" >/dev/null'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
