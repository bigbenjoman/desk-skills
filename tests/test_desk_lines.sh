#!/usr/bin/env bash
# suite: wrappers and meter levers (desk-env lines, the worker hints hook)
# layer: L2
# covers: desk/bin/desk-lines.mjs hooks/desk-worker-hints.py desk/bin/worker-settings.mjs desk/bin/meter-cost.mjs
# With config §3b Phase 0 levers naming `wrappers`: `desk-env lines <file> A,B` prints what
# `sed -n A,Bp <file>` prints (AC1) and refuses what a worker's reading tools are refused (AC2);
# hooks/desk-worker-hints.py refuses a command the allow-list refuses anyway naming what to run
# instead, and is silent on anything that would run (AC3); with the lever off, `desk-env lines`
# refuses naming the lever and a worker's settings are exactly as before (AC4). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-lines.XXXXXX")"; trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; mkdir -p "$HOME"; : > "$GIT_CONFIG_GLOBAL"
unset DESK_CONFIG DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_DEFAULT_BRANCH DESK_SKILLS_DIR \
  DESK_AUTOPILOT_WORKER DESK_WORKER_SETTINGS DESK_CONFIG_ROOT
# The lock directory is one a worker may read (/tmp by default), so it is kept apart from $T here.
export DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_STATE="$T/state" DESK_QUEUE="$T/queue.json" DESK_LOCK_DIR="$T/locks"
mkdir -p "$T/state" "$T/locks"
PASS=0; FAIL=0; out=""; rc=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

R="$T/repo"; git init -q -b main "$R"; git -C "$R" -c user.email=t@e -c user.name=t commit -q --allow-empty -m init
git -C "$R" remote add origin https://github.com/acme/widgets.git
CREDS="$HOME/.config/desk/repos/acme__widgets"; mkdir -p "$CREDS"
# config <levers row> -> the repo's config, in its credentials directory as desk-setup writes it
config(){ cat > "$CREDS/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$R\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`$1\` |

## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Package manager | \`none\` |
| Command prefix | \`none\` |
| Install | \`none\` |
| Unit tests | \`bash tests/run.sh\` |
| Env files | \`.env\` \`config/app.secrets\` |
EOF
}
# lines <args...> -> $out (stdout), $err, $rc, run in the repo as a worker runs it
lines(){ out=$(cd "$R" && node "$B/desk-env-cli.mjs" lines "$@" 2>"$T/err"); rc=$?; err=$(cat "$T/err"); }
F="$R/notes.txt"; printf 'one\ntwo\nthree\nfour\nfive\n' > "$F"
printf 'a\nb' > "$R/nonl.txt"
printf 'token=secret\n' > "$CREDS/jira-token"

# ---- AC4: the lever off --------------------------------------------------------------------------
config none
lines notes.txt 2,3
check "AC4 lever off: desk-env lines refuses, naming the lever, and prints nothing" \
  '[ $rc -eq 3 ] && [ -z "$out" ] && [[ "$err" == *"wrappers lever is off"* ]] && [[ "$err" == *"Phase 0 levers"* ]]'

# ---- AC1: the same lines as sed -n ---------------------------------------------------------------
config wrappers
for spec in 2,3 1,5 4,9 5 3,'$' 6,8 4,2; do
  lines notes.txt "$spec"; want=$(cd "$R" && sed -n "${spec}p" notes.txt)
  check "AC1 desk-env lines notes.txt $spec prints what sed -n ${spec}p does" '[ $rc -eq 0 ] && [ "$out" = "$want" ]'
done
lines notes.txt 2,3
check "AC1 line endings are kept"                     '[ "$(cd "$R" && node "$B/desk-env-cli.mjs" lines notes.txt 2,3 | od -c)" = "$(cd "$R" && sed -n 2,3p notes.txt | od -c)" ]'
lines nonl.txt 2
check "AC1 a last line with no newline prints as it is" '[ $rc -eq 0 ] && [ "$out" = b ]'
lines "$F" 1,1
check "AC1 an absolute path in the worktree reads"    '[ $rc -eq 0 ] && [ "$out" = one ]'
for bad in '' 0,2 a,b 2- '1,2p' '1;2'; do
  lines notes.txt "$bad"
  check "a range that is no sed line range is a usage error: '$bad'" '[ $rc -eq 2 ] && [ -z "$out" ] && [[ "$err" == usage:* ]]'
done
lines missing.txt 1,2
check "a missing file says so, as sed does"           '[ $rc -eq 1 ] && [[ "$err" == *"missing.txt: No such file or directory"* ]]'

# ---- AC2: what a worker's reading tools are refused, desk-env lines refuses ----------------------
lines "$CREDS/jira-token" 1
check "AC2 the credentials directory is refused, outside a worker too" \
  '[ $rc -eq 1 ] && [ -z "$out" ] && [[ "$err" == *"refused: "*"credentials directory"* ]]'
lines "$CREDS/config.md" 1,3
check "AC2 the config beside the credentials is refused, as cat of it is" '[ $rc -eq 1 ] && [ -z "$out" ]'
ln -s "$CREDS/jira-token" "$R/link"
lines link 1
check "AC2 a symlink into the credentials directory is refused" '[ $rc -eq 1 ] && [ -z "$out" ] && [[ "$err" == *"credentials directory"* ]]'
rm "$R/link"

# A worker: what it may read comes from the sidecar worker-settings writes beside its settings.
mkdir -p "$HOME/.claude/hooks" "$T/skills" "$T/outside"; cp "$SRC/hooks/desk-worker-hints.py" "$SRC/hooks/desk-handoff.py" "$HOME/.claude/hooks/"
: > "$HOME/.claude/hooks/deny-ai-attribution.py"
printf 'x\n' > "$T/outside/f.txt"; printf 's1\ns2\n' > "$T/state/skill.md"
ws(){ out=$(cd "$R" && node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$R" --branch fix/fix-thing --out "$T/ws.json" 2>&1); rc=$?; }
ws
check "worker settings written with the lever on, sidecar beside them" '[ $rc -eq 0 ] && [ -f "$T/ws.wrappers.json" ]'
W=(DESK_AUTOPILOT_WORKER=1 "DESK_WORKER_SETTINGS=$T/ws.json")
wlines(){ out=$(cd "$R" && env "${W[@]}" node "$B/desk-env-cli.mjs" lines "$@" 2>"$T/err"); rc=$?; err=$(cat "$T/err"); }
wlines notes.txt 2,3
check "AC1 in a worker, its worktree reads"           '[ $rc -eq 0 ] && [ "$out" = "$(printf "two\nthree")" ]'
wlines "$T/state/skill.md" 2
check "AC1 in a worker, a granted directory reads"    '[ $rc -eq 0 ] && [ "$out" = s2 ]'
wlines "$T/outside/f.txt" 1
check "AC2 in a worker, a file outside its directories is refused" \
  '[ $rc -eq 1 ] && [ -z "$out" ] && [[ "$err" == *"outside your worktree and the directories your settings let you read"* ]]'
wlines "../outside/f.txt" 1
check "AC2 in a worker, a .. path out of the worktree is refused" '[ $rc -eq 1 ] && [ -z "$out" ]'
ln -s "$T/outside/f.txt" "$R/out-link"
wlines out-link 1
check "AC2 in a worker, a symlink out of its directories is refused" '[ $rc -eq 1 ] && [ -z "$out" ]'
rm "$R/out-link"
wlines "$CREDS/jira-token" 1
check "AC2 in a worker, the credentials directory is refused" '[ $rc -eq 1 ] && [[ "$err" == *"credentials directory"* ]]'
mkdir -p "$R/config"; for f in .env .env.production config/app.secrets .env.example; do printf 'K=v\n' > "$R/$f"; done
for f in .env .env.production config/app.secrets; do
  wlines "$f" 1
  check "DS-1179 AC2 in a worker, desk-env lines refuses the env file $f" '[ $rc -eq 1 ] && [ -z "$out" ] && [[ "$err" == *"is an env file"* ]]'
done
wlines .env.example 1
check "DS-1179 AC2 in a worker, an example env file still reads" '[ $rc -eq 0 ] && [ "$out" = K=v ]'
rm -f "$R/.env" "$R/.env.production" "$R/config/app.secrets" "$R/.env.example"
out=$(cd "$R" && env DESK_AUTOPILOT_WORKER=1 node "$B/desk-env-cli.mjs" lines notes.txt 1 2>&1); rc=$?
check "AC2 a worker with no settings named reads nothing"  '[ $rc -eq 1 ] && [[ "$out" == *"refused: DESK_WORKER_SETTINGS is not set"* ]]'
out=$(cd "$R" && env DESK_AUTOPILOT_WORKER=1 DESK_WORKER_SETTINGS="$T/none.json" node "$B/desk-env-cli.mjs" lines notes.txt 1 2>&1); rc=$?
check "AC2 a worker whose sidecar is missing reads nothing" '[ $rc -eq 1 ] && [[ "$out" == *"refused: cannot read"* ]]'

# ---- AC4 and the settings diff: the lever adds the hook and no allow or deny rule ----------------
cp "$T/ws.json" "$T/ws-on.json"
config none; rm -f "$T/ws.wrappers.json"; ws; cp "$T/ws.json" "$T/ws-off.json"
check "AC4 lever off: no sidecar is written"           '[ $rc -eq 0 ] && [ ! -e "$T/ws.wrappers.json" ]'
check "AC4 lever off: the hints hook is not registered" '! grep -q desk-worker-hints "$T/ws-off.json"'
check "the lever adds no allow rule, no deny rule and no directory" \
  '[ "$(jq -S .permissions "$T/ws-on.json")" = "$(jq -S .permissions "$T/ws-off.json")" ]'
check "the lever adds exactly one hook: the hints hook on Bash, given the settings file and its sidecar" \
  '[ "$(jq -c "[.hooks.PreToolUse[] | select(.matcher == \"Bash\")] | length" "$T/ws-on.json")" = 2 ] \
   && [ "$(jq -r ".hooks.PreToolUse[-1].hooks[0].command" "$T/ws-on.json")" = "python3 \"$HOME/.claude/hooks/desk-worker-hints.py\" '"'"'$T/ws.json'"'"' '"'"'$T/ws.wrappers.json'"'"'" ] \
   && [ "$(jq -S "del(.hooks.PreToolUse[-1])" "$T/ws-on.json")" = "$(jq -S . "$T/ws-off.json")" ]'
check "desk-env lines is already allowed by name and command line, so no rule is needed for it" \
  'jq -e ".permissions.allow | index(\"Bash(desk-env:*)\") and index(\"Bash(node $B/desk-env-cli.mjs:*)\")" "$T/ws-on.json" >/dev/null'

# ---- AC3: the hook ---------------------------------------------------------------------------------
config wrappers; ws
HOOK="$HOME/.claude/hooks/desk-worker-hints.py"
# hook <command> [cwd] [sidecar] -> $out, $rc
hook(){ out=$(jq -nc --arg c "$1" --arg d "${2:-$R}" '{hook_event_name:"PreToolUse",tool_name:"Bash",tool_input:{command:$c},cwd:$d}' | python3 "$HOOK" "$T/ws.json" "${3:-$T/ws.wrappers.json}" 2>&1); rc=$?; }
reason(){ printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecisionReason' 2>/dev/null; }
denied(){ [ "$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision' 2>/dev/null)" = deny ]; }
silent(){ [ "$rc" -eq 0 ] && [ -z "$out" ]; }
LOCK="$(jq -r .lock "$T/ws.wrappers.json")"

hook "cd $R && node tests/test_x.mjs 2>&1 | tail -5"
check "AC3 cd into its own worktree before a refused step: refused" '[ $rc -eq 0 ] && denied'
check "AC3 the refusal names the command without the cd, and says it still holds the refused step" \
  '[[ "$(reason)" == *"The \`cd $R\` does nothing"*"Without it the command is \`node tests/test_x.mjs 2>&1 | tail -5\`, which still holds the refused step."* ]]'
check "the cd hint never tells the worker to run the rest" '[[ "$(reason)" != *"Run the rest"* ]]'
check "AC3 and names the one test file through §4 Unit tests" '[[ "$(reason)" == *"\`$LOCK test -- bash tests/run.sh tests/test_x.mjs\`"* ]]'
check "AC3 and names the step that was refused"         '[[ "$(reason)" == *"\`node tests/test_x.mjs 2>&1\` is not allowed on its own"* ]]'
hook "bash tests/test_worker_settings.sh | tail -3"
check "AC3 one .sh test file run directly: refused naming bash tests/run.sh with it" \
  'denied && [[ "$(reason)" == *"-- bash tests/run.sh tests/test_worker_settings.sh\`"* ]]'
hook "node tests/test_desk_env.mjs"
check "AC3 one test file run directly, unchained: refused with the hint" 'denied && [[ "$(reason)" == *"bash tests/run.sh tests/test_desk_env.mjs"* ]]'
hook "sed -n 10,20p desk/bin/pass.mjs; perl -ne print x"
check "AC3 a sed line range beside a refused step: refused naming desk-env lines" \
  'denied && [[ "$(reason)" == *"\`desk-env lines desk/bin/pass.mjs 10,20\` prints what \`sed -n 10,20p desk/bin/pass.mjs\` does"* ]] && [[ "$(reason)" == *"\`perl -ne print x\` is not allowed"* ]]'

# Silent wherever the command could run, or no hint fits: the harness decides as it does today.
for c in "cd $R && git status" "sed -n 1,5p notes.txt" "sed -n 1,5p notes.txt | head -2" "git log --oneline -3 && git status" \
  "bash tests/run.sh tests/test_x.mjs" "$LOCK test -- bash tests/run.sh test_x.mjs" "desk-env lines notes.txt 1,2" \
  "perl -ne print x" "cd /tmp && perl -ne print x" "awk '{print}' x" "git stash list" "for f in a b; do node tests/test_\$f.mjs; done" \
  "node tests/test_\$(echo x).mjs" "node tests/x.mjs" "cat <<EOF > a\nx\nEOF" "echo 'unbalanced"; do
  hook "$c"
  check "AC3 no opinion: $c" 'silent'
done
hook "cd $R/tests && node test_x.mjs"
check "AC3 cd into a directory inside the worktree is not called a no-op" 'denied && [[ "$(reason)" != *"does nothing"* ]]'
out=$(printf 'not json' | python3 "$HOOK" "$T/ws.json" "$T/ws.wrappers.json" 2>&1); rc=$?
check "bad input: no opinion, no error"                 'silent'
out=$(jq -nc '{tool_input:{command:"node tests/test_x.mjs"},cwd:"/"}' | python3 "$HOOK" "$T/missing.json" "$T/ws.wrappers.json" 2>&1); rc=$?
check "settings it cannot read: no opinion, no error"   'silent'
hook "node tests/test_x.mjs" "$R" "$T/missing.wrappers.json"
check "a sidecar it cannot read: no opinion, no error"  'silent'

# The test hint takes the §4 Unit tests item whose directory holds the file, and the path from there.
jq '.tests = [{dir: ".", cmd: "bash tests/run.sh"}, {dir: "apps/web", cmd: "pnpm vitest run"}]' "$T/ws.wrappers.json" > "$T/multi.wrappers.json"
hook "node apps/web/tests/test_x.mjs" "$R" "$T/multi.wrappers.json"
check "a test file under a directory item: that item, with --cwd and the path from its directory" \
  'denied && [[ "$(reason)" == *"\`$LOCK test --cwd apps/web -- pnpm vitest run tests/test_x.mjs\`"* ]] && [[ "$(reason)" != *"bash tests/run.sh"* ]]'
hook "node tests/test_y.mjs" "$R" "$T/multi.wrappers.json"
check "a test file under no directory item: the root item" 'denied && [[ "$(reason)" == *"\`$LOCK test -- bash tests/run.sh tests/test_y.mjs\`"* ]]'
jq '.tests = [{dir: "apps/web", cmd: "pnpm vitest run"}]' "$T/ws.wrappers.json" > "$T/web.wrappers.json"
hook "node tests/test_y.mjs" "$R" "$T/web.wrappers.json"
check "a test file under no item's directory: no hint, so no opinion" 'silent'
hook "node $T/outside/test_z.mjs" "$R" "$T/multi.wrappers.json"
check "a test file outside the worktree: no hint, so no opinion" 'silent'

# ---- DS-1601: the meter lever ----------------------------------------------------------------------
config meter; rm -f "$T/ws.wrappers.json"; ws
check "DS-1601 AC1 the meter lever alone adds one hook, after every tool, and no wrappers sidecar" \
  '[ $rc -eq 0 ] && [ ! -e "$T/ws.wrappers.json" ] && [ "$(jq -r ".hooks.PostToolUse[-1].matcher" "$T/ws.json")" = null ] \
   && [ "$(jq -S "del(.hooks.PostToolUse[-1]) | if .hooks.PostToolUse == [] then del(.hooks.PostToolUse) else . end" "$T/ws.json")" = "$(jq -S . "$T/ws-off.json")" ]'
check "DS-1601 AC2 lever off, or wrappers alone: no meter is registered" '! grep -q -e --meter "$T/ws-off.json" "$T/ws-on.json"'
METER="$(jq -r '.hooks.PostToolUse[-1].hooks[0].command' "$T/ws.json")"
# meter <transcript> [agent id] -> $out, $rc, $line: the hook as registered, after a tool call
meter(){ out=$(jq -nc --arg t "$1" --arg a "${2:-}" '{hook_event_name:"PostToolUse",tool_name:"Read",transcript_path:$t} + (if $a == "" then {} else {agent_id:$a} end)' | bash -c "$METER" 2>&1); rc=$?
  line=$(printf '%s' "$out" | jq -r 'select(.hookSpecificOutput.hookEventName == "PostToolUse") | .hookSpecificOutput.additionalContext' 2>/dev/null); }
# req <request id> <model> <output tokens> <cache read tokens> [sidechain] -> one assistant line
req(){ jq -nc --arg id "$1" --arg m "$2" --argjson o "$3" --argjson r "$4" --argjson s "${5:-false}" \
  '{type:"assistant",requestId:$id,isSidechain:$s,timestamp:"2026-01-01T00:00:01Z",message:{id:$id,model:$m,usage:{input_tokens:0,cache_creation_input_tokens:0,cache_read_input_tokens:$r,output_tokens:$o}}}'; }
S1="$T/s1.jsonl"; mkdir -p "$T/s1/subagents"
START="$(python3 -c 'from datetime import datetime, timedelta, timezone; print((datetime.now(timezone.utc) - timedelta(minutes=64)).isoformat().replace("+00:00", "Z"))')"
# One request on two lines (its output so far, then all of it), a second, and a subagent's in its own file:
# $1.00 + $0.02 of cache reads, $0.20 of cache reads, $1.00.
{ jq -nc --arg at "$START" '{type:"user",timestamp:$at,message:{role:"user",content:"go"}}'
  req a claude-opus-5-5 10 100000; req a claude-opus-5-5 50000 100000; req b claude-opus-5-5 0 1000000; } > "$S1"
req c claude-sonnet-5-5 100000 0 true > "$T/s1/subagents/agent-1.jsonl"
meter "$S1"
check "DS-1601 AC1 one line: turns, context, cost with each request counted once and subagents in, elapsed" \
  '[ $rc -eq 0 ] && [[ "$line" =~ ^"Meter: turn 2, context 1,000,000 tokens, cost so far \$2.22 (API-equivalent), elapsed 1h 0"[4-5]m$ ]]'
meter "$S1" agent-1
check "DS-1601 a subagent's tool call gets no line" 'silent'
cp "$S1" "$T/s2.jsonl"; req d some-new-model 5 2000 >> "$T/s2.jsonl"
meter "$T/s2.jsonl"
check "DS-1601 AC3 a request on a model with no price: cost unknown, the other fields shown" \
  '[[ "$line" == "Meter: turn 3, context 2,000 tokens, cost so far unknown, elapsed 1h 0"* ]]'
cp "$S1" "$T/s3.jsonl"; echo '{torn' >> "$T/s3.jsonl"
meter "$T/s3.jsonl"
check "DS-1601 AC3 a line that cannot be read: cost unknown, the other fields shown" \
  '[[ "$line" == "Meter: turn 2, context 1,000,000 tokens, cost so far unknown, elapsed 1h 0"* ]]'
cp "$S1" "$T/s5.jsonl"; mkdir "$T/s5"; : > "$T/s5/subagents"
meter "$T/s5.jsonl"
check "DS-1601 AC3 a subagents folder that cannot be listed: cost unknown, never the rest of it as the whole" \
  '[[ "$line" == "Meter: turn 2, context 1,000,000 tokens, cost so far unknown, elapsed 1h 0"* ]]'
cp "$S1" "$T/s4.jsonl"; echo '{"type":"system","subtype":"compact_boundary"}' >> "$T/s4.jsonl"
meter "$T/s4.jsonl"
check "DS-1601 the context from before a compaction is not shown as the current one" '[[ "$line" == "Meter: turn 2, context unknown, cost so far \$"* ]]'
meter "$T/none.jsonl"
check "DS-1601 AC3 no transcript: every field unknown, never zero" \
  '[ $rc -eq 0 ] && [ "$line" = "Meter: turn unknown, context unknown, cost so far unknown, elapsed unknown" ]'
out=$(printf 'not json' | bash -c "$METER" 2>&1); rc=$?
check "DS-1601 input it cannot read: no line, no error" 'silent'

echo "wrappers and meter levers: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
