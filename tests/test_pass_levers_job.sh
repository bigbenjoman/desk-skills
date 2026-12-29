#!/usr/bin/env bash
# suite: pass: the levers' daily evaluation, started by one pass and printed by a later one
# layer: L3
# covers: desk/bin/levers-evaluate-job.mjs
# The real pass.mjs and levers-evaluate-job.mjs. The gh the evaluation asks does not answer while $T/block is
# there, nor to the TERM its time limit sends, so the evaluation outlasts the passes. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"

# A zone where it is about midday, so no run crosses into another day.
ahead=$((12 - 10#$(date -u +%H)))
if [ "$ahead" -lt 0 ]; then export TZ="Etc/GMT+${ahead#-}"; else export TZ="Etc/GMT-$ahead"; fi
export DESK_CONFIG_ROOT="$T/config-root"
mkdir -p "$DESK_CONFIG_ROOT/repos/acme__widgets" "$DESK_HOME/repos/acme__widgets"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n'; } > "$DESK_CONFIG_ROOT/repos/acme__widgets/config.md"
node -e 'const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
  require("fs").writeFileSync(process.argv[1], JSON.stringify({ version: 1, tickets: { "W-1": { key: "W-1", state: "done", added_at: ago(9), merged_at: ago(5), branch: "fix/W-1",
    levers: { set: ["wrappers"], arms: { wrappers: "on" }, trial_ids: { wrappers: "acme__widgets/wrappers/initial" } } } } }))' "$DESK_HOME/repos/acme__widgets/queue.json"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
trap '' TERM
case "\$*" in "run list "*"--status failure"*) echo x >> "$T/asked"; while [ -e "$T/block" ]; do sleep 0.1; done; echo '[]' ;; esac
exit 0
EOF
L="$HOME/.desk-autopilot/levers"
q init a; : > "$T/block"

out=$(node "$B/pass.mjs" 2>&1)
for _ in $(seq 1 600); do [ -e "$T/asked" ] && break; sleep 0.1; done
check "DS-2093 AC1 a pass on the day the evaluation is due starts it and ends without waiting for it" \
  '[ -e "$T/asked" ] && [ ! -e "$L/evaluate-job.result.json" ] && grep -qF "levers evaluate: started, in a process of its own" <<< "$out" && [ "$(wc -l < "$T/state/passes.jsonl" | tr -d " ")" = 1 ]'
id=$(jq -r .id "$L/evaluate-job.json")
out=$(node "$B/pass.mjs" --json 2>&1)
check "DS-2093 AC2 a pass while it is out starts no second one" \
  '[ "$(jq -r .id "$L/evaluate-job.json")" = "$id" ] && grep -qF "levers evaluate: running in a process of its own" <<< "$out" && ! grep -qF "levers evaluate: started" <<< "$out"'
check "DS-2093 AC3 and its verdict names when a pass is next needed" 'grep -qF "\"next_at\":\"2" <<< "$out"'
rm -f "$T/block"
for _ in $(seq 1 600); do [ -e "$L/evaluate-job.result.json" ] && break; sleep 0.1; done
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2093 AC3 the next pass prints its lines" '[ "$(grep -c "levers evaluate: [0-9]* lever row(s) across 1 repo(s)" <<< "$out")" = 1 ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2093 AC3 the one after prints nothing of it and starts no other that day" \
  '! grep -qF "levers evaluate:" <<< "$out" && [ "$(jq -r .id "$L/evaluate-job.json")" = "$id" ]'

echo "pass levers job:$PASS passed, $FAIL failed"; cd /; rm -rf "$T"; [ "$FAIL" -eq 0 ]
