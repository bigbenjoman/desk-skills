#!/usr/bin/env bash
# suite: base lints under the memory budget (the pass's baseline and the base gate, run through)
# layer: L3
# covers: desk/bin/base-gate.mjs desk/bin/mem-lease.mjs
# The real pass.mjs and base-gate.mjs on a scratch base, with a sleeping process holding most of the
# machine's memory ceiling as a worker does. lint.sh stands in for both §4 Lint and §4 Related lint: it
# notes how it was called in lint.log and finds nothing. Set up by base_sync_setup.sh.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=base_sync_setup.sh
. "$S/base_sync_setup.sh"
mkdir -p "$T/lock"; ln -s "$B/with-lock.sh" "$T/desk/bin/with-lock.sh"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `memory-ceiling-gb` | `10` | test |\n| `autopilot-concurrency` | `1 / 1` | test |\n| `lease-kinds` | `mem=on slot=off port=off` | test |\n' > "$T/machine.md"
export DESK_LOCK_DIR="$T/lock" DESK_MACHINE="$T/machine.md" DESK_LEASE_DIR="$T/leases" AUTOPILOT_LINT_WAIT_S=1
HOLDER=""
trap '[ -z "$HOLDER" ] || kill "$HOLDER" 2>/dev/null; rm -rf "$T"' EXIT
LOG="$T/lint.log"
# hold: a process reserves 6G of the 10G, which leaves room for a worker of 1G and none for a lint.
hold(){ sleep 300 & HOLDER=$!; node "$B/desk-env-cli.mjs" lease acquire mem 'worker T-9' --units 6 --ttl 3600 --pid "$HOLDER" --label 'acme/shop standing T-9' >/dev/null; }
let_go(){ command kill "$HOLDER"; wait "$HOLDER" 2>/dev/null; HOLDER=""; }
ready(){ node "$B/queue.mjs" set "$1" state=done >/dev/null; node "$B/queue.mjs" add "$2" >/dev/null; node "$B/queue.mjs" set "$2" state=triaged >/dev/null; }
# change <file>: a commit to that file on origin's feat/x.
change(){ git -C "$C/seed" pull -q --no-rebase origin feat/x; mkdir -p "$(dirname "$C/seed/$1")"; echo "$1" >> "$C/seed/$1"; git -C "$C/seed" add .; git -C "$C/seed" commit -q -m "$1"; git -C "$C/seed" push -q origin feat/x; }

fresh lint
{ printf '\n## 3b. Autopilot\n| Field | Value |\n|---|---|\n| Worker memory weight (GB) | `1` |\n'
  printf '\n## 4. Tools\n| Field | Value |\n|---|---|\n| Install | `none` |\n| Typecheck | `none` |\n| Lint | `sh %s/lint.sh full` |\n| Related lint | `sh %s/lint.sh related` |\n| Baseline checks | `on` |\n' "$T" "$T"; } >> "$C/config.md"
printf 'echo "$*" >> "%s"\n' "$LOG" > "$T/lint.sh"; : > "$LOG"
git clone -q "$C/origin.git" "$C/seed"; git -C "$C/seed" switch -q feat/x; change src/a.ts

pass
check "the first baseline has no record to build on, so it lints in full" '[ "$(command cat "$LOG")" = full ] && [[ "$out" == *"baseline: recorded feat/x at "* ]]'
check "and gives its memory back itself, not by exiting" '[ "$(jq -r "select(.label == \"acme/widgets baseline lint on feat/x\") | .event" "$T/leases/leases.log.jsonl" | tr "\n" " ")" = "grant release " ]'

hold; change src/b.ts; ready T-1 T-2; : > "$LOG"; pass
check "AC1 a baseline lint with no room for it does not run" '[ ! -s "$LOG" ]'
check "AC1 the pass says it waits, naming who holds the budget" '[[ "$out" == *"baseline: acme/widgets baseline lint on feat/x waits for 10G of the 10G memory ceiling: "*"acme/shop standing T-9 (pid $HOLDER, "* ]]'
check "AC1 and puts the record off to a later pass" '[[ "$out" == *"baseline: deferred for feat/x at "*"; a later pass records it"* ]]'
check "AC1 with the ticket still spawned, briefed on no baseline" '[[ "$out" == *"spawned: T-2"* ]] && ! grep -q "## Baseline checks" "$C/state/briefings/T-2.md"'

let_go; ready T-2 T-3; : > "$LOG"; pass
check "AC2 once there is room, a later pass lints only what changed" '[ "$(command cat "$LOG")" = "related src/b.ts" ] && [[ "$out" == *"baseline: recorded feat/x at "*"linted again only where files changed since"* ]]'

hold; : > "$LOG"
node "$B/base-gate.mjs" > "$T/gate.log" 2>&1 & GATE=$!
for _ in $(seq 100); do grep -q "waits for" "$T/gate.log" && break; sleep 0.2; done
check "AC1 the base gate's lint waits too, its log naming who holds the budget" 'grep -q "acme/widgets base lint on feat/x waits for 10G of the 10G memory ceiling: .*acme/shop standing T-9 (pid $HOLDER, " "$T/gate.log" && [ ! -s "$LOG" ]'
let_go; wait "$GATE"; out=$(command cat "$T/gate.log")
check "AC2 and then lints the files the batch changed" '[ "$(command cat "$LOG")" = "related src/a.ts src/b.ts" ]'
check "with no lint failure" '[ "$(jq -r ".gate.failures[]" "$DESK_QUEUE" | grep -c -i lint)" = 0 ] && [ "$(jq -r .gate.sha "$DESK_QUEUE")" != null ]'

change package-lock.json; : > "$LOG"; out=$(node "$B/base-gate.mjs" 2>&1)
check "AC4 a lockfile the batch changed lints in full" '[ "$(command cat "$LOG")" = full ] && [[ "$out" == *"package-lock.json is a lockfile"* ]]'
grep -v '^| Related lint' "$C/config.md" > "$C/c"; command cat "$C/c" > "$C/config.md"; : > "$LOG"; out=$(node "$B/base-gate.mjs" 2>&1)
check "AC3 with Related lint unset the gate lints in full" '[ "$(command cat "$LOG")" = full ] && [[ "$out" == *"Related lint is none or unset"* ]]'

finish "lint"
