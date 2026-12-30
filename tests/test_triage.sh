#!/usr/bin/env bash
# suite: triage (Codex receives every flag; records, lanes and rules)
# layer: L2
# budget: 455 DS-1864 (379 CPU s in a local run, plus 20%: each Codex call is checked and probed first)
# The fake Codex adapter records argv and returns JSON through its last-message file. The first
# pass and lane challenge are checked for their fixed read-only flags, records, usage refusals,
# lane rules (DS-242, DS-374), blocker calls, deterministic rules (DS-1136) and merge holds.
# Set up by triage_setup.sh; tests/test_triage_inputs.sh holds the rest.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=triage_setup.sh
. "$S/triage_setup.sh"

out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "lane A: triage succeeds with valid Codex output" '[ $rc -eq 0 ]'
check "lane A: one Codex call, no challenge"                           '[ -f "$STUB_LOG.0" ] && [ ! -f "$STUB_LOG.1" ]'
check "first pass receives every flag"                                  'flags_ok 0 3'
check "DS-505 AC1: first pass output is kept in the triage log, not printed" '[ -f "$STUB_LOG.0" ] && [[ "$out" != *STUB-* ]] && grep -q STUB-STDOUT "$TLOG" && grep -q STUB-STDERR "$TLOG"'
check "DS-505 AC1: a triage that succeeds keeps its record as written"   '[ "$(jq -r .lane "$T/state/triage/fix-thing.json")" = A ] && [ "$(jq -r .branch "$T/state/triage/fix-thing.json")" = fix/fix-thing ]'
RUNS="$T/state/triage/runs.jsonl"
check "DS-1657: a run that called the model is a row of runs.jsonl, with its calls and lane" \
  '[ "$(tail -n1 "$RUNS" | jq -r "[.ticket, .calls, .verdict.lane] | @tsv")" = "$(printf "fix-thing\t1\tA")" ]'
check "first pass: names git commands, and no git -C or fetch"          'prompt_git 0 | grep -q "^git show" && ! prompt_git 0 | grep -qE "^git (-C|fetch)"'
check "AC1: the prompt asks for one of the four change kinds"           'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "\"change_kind\": \"relocate|schema|shared|surface\""'
# A git older than 2.42 knows no --exclude: the other folders of remote branches are named instead.
for r in main fix/DS-9-x desk-usage/0123456789abcdef/fix/DS-9-x/20261209101112345; do git -C "$T/repo" update-ref "refs/remotes/origin/$r" HEAD; done
check "DS-2098 AC6: the branches triage lists leave out a cloud session's usage branches" 'prompt_git 0 | grep "^git for-each-ref" | grep -q -- "--exclude=refs/remotes/origin/desk-usage "'
printf '#!/usr/bin/env bash\nfor a in "$@"; do case "$a" in --exclude=*) exit 129 ;; esac; done\nexec "%s" "$@"\n' "$(command -v git)" > "$T/stub/git"; chmod +x "$T/stub/git"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$T/stub/git"; hash -r
listed="$(prompt_git 0 | grep "^git for-each-ref")"
check "DS-2098 AC6: so do they on a git that knows no --exclude" '[ $rc -eq 0 ] && [[ "$listed" == *" refs/heads refs/remotes/origin/fix refs/remotes/origin/main" ]]'
for r in main fix/DS-9-x desk-usage/0123456789abcdef/fix/DS-9-x/20261209101112345; do git -C "$T/repo" update-ref -d "refs/remotes/origin/$r"; done
for k in '' 'move'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(LC_STUB_KIND="$k" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "AC1: a record whose change kind is '$k' is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
# DS-346: a branch with the convention's placeholder left in (DS-345's own triage output) is refused
# and not recorded; one git accepts is kept as written. The prompt names every placeholder.
for br in 'fix/DS-345-<slug>' 'feat/DS-177-<kebab-slug>' 'fix/DS-345 two words' 'fix/DS-345..x'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(LC_STUB_BRANCH="$br" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-346 AC1: a record whose branch is '$br' is refused and not kept" \
    '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]] && [ ! -f "$T/state/triage/fix-thing.json" ]'
done
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_BRANCH='fix/DS-345-triage-branch-placeholder' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-346 AC2: a branch git accepts is kept as written" \
  '[ $rc -eq 0 ] && [ "$(jq -r .branch "$T/state/triage/fix-thing.json")" = fix/DS-345-triage-branch-placeholder ]'
check "DS-346: the prompt asks for every <...> placeholder to be filled" \
  'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "every other <...> placeholder filled in"'
cat >> "$T/config.md" <<'EOF'

## 5. Conventions
| Field | Value |
|---|---|
| Branch names | `<type>/<slug>` |
EOF
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-346: §5 Branch names reaches the prompt with its <slug> kept, not the repo slug" \
  'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "this repo'"'"'s branch convention, <type>/<slug>, with"'

rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
export LC_STUB_LANE=C
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "lane C: triage succeeds and challenges"                          '[ $rc -eq 0 ] && [ -f "$STUB_LOG.1" ]'
check "challenge receives every flag"                                   'flags_ok 1 2'
check "DS-505 AC1: challenge output is appended to the same log, not printed" '[ -f "$STUB_LOG.1" ] && [[ "$out" != *STUB-* ]] && [ "$(grep -c STUB-STDOUT "$TLOG")" = 2 ]'
check "challenge: names git commands, and no git -C or fetch"           'prompt_git 1 | grep -q "^git show" && ! prompt_git 1 | grep -qE "^git (-C|fetch)"'
check "challenge: a CONFIRM with no failed reads stays CONFIRM"           '[ "$(jq -r .lane_challenge.verdict "$T/state/triage/fix-thing.json")" = CONFIRM ]'

# A challenge whose code reads failed is INCONCLUSIVE, with the reads; a CONFIRM that lists failed
# reads is too, and neither changes the lane. lc, which reads the record, is in triage_setup.sh.
for chal in '{"verdict":"INCONCLUSIVE","lane":"C","reason":"could not read","failed_reads":["git show main:a.ts: denied"]}' \
            '{"verdict":"CONFIRM","lane":"C","reason":"rests on the first pass","failed_reads":["git show main:a.ts: denied"]}'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(LC_STUB_CHAL="$chal" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "challenge $(printf '%s' "$chal" | jq -r .verdict) with failed reads: INCONCLUSIVE, reads kept, lane kept" \
    '[ $rc -eq 0 ] && [ "$(lc .lane_challenge.verdict)" = INCONCLUSIVE ] && [ "$(lc ".lane_challenge.failed_reads[0]")" = "git show main:a.ts: denied" ] && [ "$(lc .lane)" = C ] && [ "$(lc .lane_original)" = null ]'
done
check "challenge prompt asks for INCONCLUSIVE and failed_reads" \
  'node -e "const a=require(\"fs\").readFileSync(process.argv[1],\"utf8\").split(\"\\0\"); const p=a[a.length-2]; process.exit(/INCONCLUSIVE/.test(p) && /failed_reads/.test(p) ? 0 : 1)" "$STUB_LOG.1"'

# A pass Codex refuses at a usage limit exits 3, naming the login and the limit's reset; any other failure
# is as before. A first pass that writes nothing starts with an earlier triage's record on disk, which must
# not read as this pass's.
stale(){ printf '{"ticket":"fix-thing","lane":"A","branch":"fix/fix-thing","change_kind":"surface"}' > "$T/state/triage/fix-thing.json"; }
FULL="$T/home/.codex/sessions/rollout-full.jsonl"
RESET=$(( $(date +%s) + 3600 ))
RESET_AT=$(node --input-type=module -e 'console.log((await import(process.argv[1])).resetText(Number(process.argv[2])))' "$B/usage-limit.mjs" "$RESET")
rm -f "$STUB_LOG".* "$TLOG"; stale
out=$(LC_STUB_LANE=A LC_STUB_LIMIT=0 LC_STUB_RESET="$RESET" bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-505 AC2: a first pass refused at the usage limit exits 3, naming its login and reset, and the earlier record on disk is set aside" \
  '[ $rc -eq 3 ] && grep -qxF "USAGE LIMIT: fix-thing triage stopped at the usage limit on login default, which resets at $RESET_AT (log: $TLOG)" <<< "$out" && [[ "$out" != *"produced no triage record"* ]] && [ ! -f "$T/state/triage/fix-thing.json" ] && [ -f "$T/state/triage/fix-thing.earlier.json" ]'
check "DS-505 AC1: the refused pass's output is kept in the log" 'grep -q "You have hit your usage limit" "$TLOG"'
rm -f "$STUB_LOG".* "$FULL" "$TLOG"
out=$(LC_STUB_LANE=A LC_STUB_LIMIT=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC2: a limit that gives no reset time exits 3 naming the limit alone" \
  '[ $rc -eq 3 ] && grep -qxF "USAGE LIMIT: fix-thing triage stopped at the usage limit on login default (log: $TLOG)" <<< "$out"'
rm -f "$STUB_LOG".* "$TLOG"
out=$(LC_STUB_LANE=C LC_STUB_LIMIT=1 LC_STUB_RESET="$RESET" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC2: a challenge refused at the limit exits 3, and its record goes so the ticket is triaged again" \
  '[ $rc -eq 3 ] && grep -qF "USAGE LIMIT: fix-thing triage stopped at the usage limit on login default, which resets at $RESET_AT" <<< "$out" && [ ! -f "$T/state/triage/fix-thing.json" ] && [ "$(grep -c STUB-STDOUT "$TLOG")" = 1 ]'
rm -f "$STUB_LOG".*
"$T/stub/full-session" "$RESET"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864: the selected subscription already at its limit calls no model" \
  '[ $rc -eq 3 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(cat "$T/state/triage/fix-thing.calls")" = 0 ] && [[ "$out" == *"which resets at"* ]]'
# DS-1864: what desk-q reads from the log (desk-q-model.mjs), a ticket in no queue: running, waiting or neither.
seen(){ node --input-type=module -e '
  const [bin, state] = process.argv.slice(1);
  const { triagingKeys, triageWaits } = await import(`${bin}/desk-q-model.mjs`);
  const waits = triageWaits(state, null);
  console.log(JSON.stringify([triagingKeys(state, null), waits.map((w) => w.key), waits.some((w) => w.resetsAt * 1000 > Date.now())]));' "$B" "$T/state"; }
check "DS-1864: desk-q shows a triage a limit stopped before any call as waiting, with its reset" '[ "$(seen)" = "[[],[\"fix-thing\"],true]" ]'
rm -f "$TLOG"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1)
check "DS-1864: and with no log from before" '[ "$(seen)" = "[[],[\"fix-thing\"],true]" ]'
rm -f "$FULL" "$STUB_LOG".* "$TLOG"
out=$(LC_STUB_LANE=A LC_STUB_LIMIT=0 bash "$B/triage.sh" --force fix-thing 2>&1)
check "DS-1864: desk-q shows a triage a limit stopped during a call as waiting, though codex gave no reset" '[ "$(seen)" = "[[],[\"fix-thing\"],false]" ]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1)
check "DS-1864: desk-q shows a triage that finished as neither running nor waiting" '[ "$(seen)" = "[[],[],false]" ]'
grep -v desk_triage_end "$TLOG" > "$T/running.log"; mv "$T/running.log" "$TLOG"
check "DS-1864: and one with no end written as running" '[ "$(seen)" = "[[\"fix-thing\"],[],false]" ]'
touch -t 202601010000 "$TLOG"
DESK_TRIAGE_LOG="$TLOG" node --input-type=module -e 'const { keepFresh } = await import(`${process.argv[1]}/triage-log.mjs`); const stop = keepFresh(20); setTimeout(stop, 200);' "$B"
check "DS-1864: a call keeps its log fresh while it runs, so a long one still shows" '[ "$(seen)" = "[[\"fix-thing\"],[],false]" ]'
rm -f "$STUB_LOG".* "$TLOG"; stale
out=$(LC_STUB_LANE=A LC_STUB_NOREC=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864: desk-q shows a triage that failed as ended at once" '[ $rc -eq 1 ] && [ "$(seen)" = "[[],[],false]" ]'
check "DS-505 AC3: any other run that writes no record fails as before, though an earlier record was on disk" \
  '[ $rc -eq 1 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && grep -qF "FAIL: fix-thing produced no triage record at $T/state/triage/fix-thing.json" <<< "$out" && [[ "$out" != *"USAGE LIMIT"* ]]'
check "DS-1657: a run that wrote no record is a row of runs.jsonl too, with no verdict" \
  '[ "$(tail -n1 "$RUNS" | jq -c "[.calls, .verdict]")" = "[1,null]" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(LC_STUB_LANE=A LC_STUB_TIMEOUT=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-814 AC2: a first pass exiting 124 is held and names the exit" \
  '[ $rc -eq 1 ] && grep -qF "codex exited 124" <<< "$out"'
USAGE="$HOME/.desk-autopilot/costs/usage.jsonl"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG" "$USAGE"
out=$(LC_STUB_LANE=A LC_STUB_NOREC=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1623 AC2: a triage call, one that failed too, has a usage line with its ticket and the caller triage" \
  '[ "$(jq -c "select(.caller) | [.ticket, .caller, .runner, .login, .model, .usd, .why, .tokens]" "$USAGE")" = "[\"fix-thing\",\"triage\",\"codex\",\"default\",\"gpt-6.1-sol\",null,\"a Codex call reports no dollars\",{\"input\":1000,\"output\":50,\"cache_read\":200,\"cache_write\":0}]" ] && [ "$(jq -r "select(.caller) | .session" "$USAGE")" = "$(tail -n1 "$RUNS" | jq -r ".sessions[0]")" ]'
rm -f "$STUB_LOG".* "$TLOG" "$USAGE"
out=$(LC_STUB_LANE=A LC_STUB_NO_IDENTITY=1 bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: a call that left no Codex session has a usage line too, its tokens and dollars unknown" \
  '[ $rc -eq 1 ] && [ "$(jq -c "select(.caller) | [.ticket, .session, .tokens, .usd]" "$USAGE")" = "[\"fix-thing\",null,null,null]" ]'
# The ticket is dropped and added again while its triage runs.
entry(){ printf '{"version":1,"tickets":{"fix-thing":{"key":"fix-thing","state":"parked","added_at":"%s"}}}' "$1"; }
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG" "$HOME/.desk-autopilot/costs/usage.jsonl"; entry 2026-01-01T00:00:00.000Z > "$DESK_QUEUE"
out=$(LC_STUB_QUEUE="$(entry 2026-01-02T00:00:00.000Z)" LC_STUB_NOREC=0 bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "AC4: a triage names the admission it started in, not one made while it ran" \
  '[ "$(jq -r .tickets[].added_at "$DESK_QUEUE")" = 2026-01-02T00:00:00.000Z ] && [ "$(jq -r "select(.caller) | .admitted_at" "$HOME/.desk-autopilot/costs/usage.jsonl")" = 2026-01-01T00:00:00.000Z ]'
rm -f "$DESK_QUEUE"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(LC_STUB_LANE=C LC_STUB_NOREC=1 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC3: a challenge that returns nothing leaves no finished triage" \
  '[ $rc -ne 0 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && [ -f "$T/state/triage/fix-thing.earlier.json" ]'

# DS-1864 AC3: neither an otherwise valid JSON response from a failed call nor a malformed
# challenge is publishable. The last finished record remains available as evidence.
mkdir -p "$T/state/triage"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.earlier.json"; stale
cp "$T/state/triage/fix-thing.json" "$T/old-triage.json"
out=$(LC_STUB_LANE=A LC_STUB_FAIL_AFTER=0 bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: refusal with valid output preserves the earlier record and publishes nothing" \
  '[ $rc -ne 0 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && cmp -s "$T/old-triage.json" "$T/state/triage/fix-thing.earlier.json"'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=C LC_STUB_CHAL='{"verdict":"DOWNGRADE","lane":"Z","reason":"bad"}' bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: malformed challenge preserves the earlier evidence and publishes nothing" \
  '[ $rc -ne 0 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && cmp -s "$T/old-triage.json" "$T/state/triage/fix-thing.earlier.json"'
for extra in ',"lane":["A"]' ',"branch":42' ',"unknowns":{}' ',"files_in_scope":"a.js"'; do
  rm -f "$STUB_LOG".*
  out=$(LC_STUB_LANE=A LC_STUB_EXTRA="$extra" bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
  check "DS-1864: malformed record field $extra holds and preserves evidence" \
    '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]] && [ ! -f "$T/state/triage/fix-thing.json" ] && cmp -s "$T/old-triage.json" "$T/state/triage/fix-thing.earlier.json"'
done
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=C LC_STUB_CHAL='{"verdict":"DOWNGRADE","lane":"A","reason":"bad reads","failed_reads":"denied"}' bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: malformed failed reads cannot downgrade a lane into runnable work" \
  '[ $rc -ne 0 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && cmp -s "$T/old-triage.json" "$T/state/triage/fix-thing.earlier.json"'
rm -f "$T/state/triage/fix-thing.earlier.json"

# DS-242: lane C only when a person must agree first. The lanes are the model's call, so the prompts
# carry the rules, and the record and the merge are checked against fixture outputs. P0 and P1, which
# print the two calls' prompts, are in triage_setup.sh.
lc_ok(){ [ "$(lc .lane)" = "$1" ]; }
STEPS='"ben_steps":[{"step":"a cdk deploy","blocker":"deploy the stack, unblocking fix-thing"}]'
pkgs='"lane_reason":"two packages: apps/web, packages/ui"'

rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",$pkgs,$STEPS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC1: the first pass is told multi-package work at M or smaller is A or B, packages named" \
  'P0 | grep -qF "Spanning more than one app or package is not lane C at size M or smaller" && P0 | grep -qF "name the packages in \`lane_reason\`"'
check "DS-242 AC2: the first pass is told unmerged blockers hold the ticket and never change its lane" \
  'P0 | grep -qF "Unmerged blockers do not make a ticket L or XL" && P0 | grep -qF "never change its lane" && ! P0 | grep -qF "and \`unknowns\` (which base to use)"'
check "DS-430 AC3: with no Size, the first pass sizes the remaining work against the L and XL meanings" \
  'P0 | grep -qF "size the remaining work" && P0 | grep -qF "L: spans layers, or needs a decision first." && P0 | grep -qF "XL: not one thing - split it." && ! P0 | grep -qF "more than one sitting"'
check "DS-430: with no Size, the first pass does not read spanning packages as spanning layers" \
  'P0 | grep -qF "spanning packages alone is not spanning layers" && P0 | grep -qF "The L to expect is UI, API and schema." && P0 | grep -qF "A slice through UI and API with its decision clear is M." && ! P0 | grep -qF "crosses layers"'
check "DS-242 AC4: the first pass asks for ben_steps from the routing file list, the lane unchanged" \
  'P0 | grep -qF "\"ben_steps\": [{\"step\"" && P0 | grep -qF "Steps only the user can take" && P0 | grep -qF "rest of the ticket keeps the lane it would otherwise get"'
check "DS-242 AC1/AC4: a lane A record naming its packages and a person-only step is kept as written, no challenge" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.1" ] && lc_ok A && [ "$(lc .lane_reason)" = "two packages: apps/web, packages/ui" ] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'
for bad in '"ben_steps":"a cdk deploy"' '"ben_steps":[{"step":"a cdk deploy"}]' '"ben_steps":[{"step":"","blocker":"x"}]'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",$bad" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-242 AC4: ben_steps $bad is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
check "DS-598: the first pass asks for blocker_needs on each open blocker" \
  'P0 | grep -qF "\"blocker_needs\": {\"<KEY of an open blocker>\": {\"needs\"" && P0 | grep -qF "Judge each open \"is blocked by\" link in \`blocker_needs\`"'
check "DS-687: the first pass asks for one of three calls on every open blocker" \
  'P0 | grep -qF "{\"needs\": \"build|merge|none\", \"why\"" && P0 | grep -qF "open blocker needs a call, and a record missing one is refused"'
for bad in '"blocker_needs":[]' '"blocker_needs":{"X-1":true}' '"blocker_needs":{"X-1":{"needs":"yes","why":"w"}}' '"blocker_needs":{"X-1":{"why":"w"}}' \
  '"blocker_needs":{"X-1":{"needs":true,"why":"w"}}' '"blocker_needs":{"X-1":{"needs":false,"why":"w"}}' '"blocker_needs":{"X-1":{"needs":"later","why":"w"}}'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",$bad" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-687 AC8: blocker_needs $bad, not one of the three calls, is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=',"blocker_needs":{"X-1":{"needs":"none","why":"touches none of its files"},"X-2":{"needs":"build","why":"builds the runner it calls"},"X-3":{"needs":"merge","why":"lands the flag it ships behind"}}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-687 AC8: a blocker_needs of the three calls is kept" \
  '[ $rc -eq 0 ] && [ "$(lc -c "[.blocker_needs[].needs]")" = "[\"none\",\"build\",\"merge\"]" ]'

# AC1: on a tracker key, once ticket-facts.mjs has listed the open blockers, each needs a call. FIX-1 is
# blocked by X-1 and X-2, both open, and by X-3, Done.
sed -e 's/| Tracker | `none` |/| Tracker | `jira` |/' -e 's/| Ticket key pattern | `none` |/| Ticket key pattern | `FIX-[0-9]+` |/' "$T/config.md" > "$T/config-jira.md"
mkdir -p "$T/jirastub"
link(){ printf '{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"%s","fields":{"summary":"s","issuetype":{"name":"Story"},"status":{"statusCategory":{"key":"%s"}}}}}' "$1" "$2"; }
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[],"issuelinks":[%s,%s,%s]}}\n' "$(link X-1 new)" "$(link X-2 indeterminate)" "$(link X-3 'done')" > "$T/fix-1.json"
cat > "$T/jirastub/desk-jira" <<EOF
#!/bin/sh
case "\$1" in
  get) [ "\$2" = FIX-1 ] && cat "$T/fix-1.json" || printf '{"key":"%s","fields":{"labels":[]}}\n' "\$2" ;;
  lint) echo '[]' ;;
  fill-defaults) echo "\$* model-ran=\$([ -f "\$STUB_LOG.0" ] && echo yes || echo no)" >> "$T/fill.calls"; echo "filled \$2 from §4 Field defaults - read back:" ;;
  *) echo '[]' ;;
esac
EOF
chmod +x "$T/jirastub/desk-jira"
jtriage(){ rm -f "$STUB_LOG".* "$T/state/triage/FIX-1.json"; out=$(DESK_CONFIG="$T/config-jira.md" PATH="$T/jirastub:$PATH" LC_STUB_TICKET=FIX-1 LC_STUB_LANE=A LC_STUB_BRANCH=fix/FIX-1-it LC_STUB_EXTRA="$1" bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
jtriage ',"blocker_needs":{"X-1":{"needs":"build","why":"builds what it calls"}}'
check "DS-687 AC1: a record with a call for only one of two open blockers is refused, naming the one with none" \
  '[ $rc -ne 0 ] && [[ "$out" == *"FIX-1 triage record is malformed: blocker_needs has no call for open blocker X-2."* ]] && [ ! -f "$T/state/triage/FIX-1.json" ]'
jtriage ''
check "DS-687 AC1: a record with no blocker_needs at all names every open blocker, never a Done one" \
  '[ $rc -ne 0 ] && [[ "$out" == *"no call for open blockers X-1, X-2."* ]]'
jtriage ',"blocker_needs":{"X-1":{"needs":"build","why":"builds what it calls"},"X-2":{"needs":"merge","why":"lands first"}}'
check "DS-687 AC1: a call for every open blocker is kept, with its blockers listed" \
  '[ $rc -eq 0 ] && [ "$(jq -c "[.blockers[].key]" "$T/state/triage/FIX-1.json")" = "[\"X-1\",\"X-2\",\"X-3\"]" ]'

# A ticket carrying a pending priority proposal: its label, by §4 Priority proposal labels, is on the record.
awk '{ print } /^\| Ticket key pattern \|/ { print "| Priority proposal labels | `lp-proposed-(p[0-9])` |" }' "$T/config-jira.md" > "$T/config-jira.tmp" && mv "$T/config-jira.tmp" "$T/config-jira.md"
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":["lp-proposed-p1"],"description":"Promote to P1, or reject within one working day.","issuelinks":[]}}\n' > "$T/fix-1.json"
jtriage ''
check "issue-1222: triage records a pending priority proposal the ticket's label carries" \
  '[ $rc -eq 0 ] && [ "$(jq -c .priority_proposal "$T/state/triage/FIX-1.json")" = "{\"label\":\"lp-proposed-p1\",\"to\":\"P1\",\"line\":\"Promote to P1, or reject within one working day.\"}" ]'

# DS-1136: the rules run before the model (triage-rules.mjs), by config §3b "Triage rules first"
# (rules_row, in triage_setup.sh).
{ cat "$T/config-jira.md"; rules_row on; } > "$T/config-jira-on.md"
{ cat "$T/config-jira.md"; rules_row shadow; } > "$T/config-jira-shadow.md"
FX="$T/state/triage/FIX-1.json"; FXR="$T/state/triage/FIX-1.rules.json"
jrules(){ rm -f "$STUB_LOG".* "$FX" "$FXR"; out=$(DESK_CONFIG="$T/config-jira-$1.md" PATH="$T/jirastub:$PATH" LC_STUB_TICKET=FIX-1 LC_STUB_LANE="${2:-A}" LC_STUB_BRANCH=fix/FIX-1-it LC_STUB_EXTRA="${3:-}" bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
# AC6: FIX-1 still carries its pending priority proposal, a hard lane rule.
jrules on A
check "DS-1136 AC6: at on, a pending priority proposal sets lane C in code and the lane challenge does not run" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ ! -f "$STUB_LOG.1" ] && [ "$(jq -r .lane "$FX")" = C ] && [ "$(jq -r .lane_before_rule "$FX")" = A ] && [ "$(jq -r .lane_challenge.verdict "$FX")" = CONFIRM ] && [[ "$(jq -r .lane_reason "$FX")" == "rule: a pending priority proposal (to P1)"* ]]'
check "DS-1136 AC7: the record and the log say it made one model call" \
  '[ "$(jq -r .model_calls "$FX")" = 1 ] && [[ "$out" == *"[triage] FIX-1  model calls: 1"* ]] && [ "$(jq -r .rules.hard_lane.lane "$FX")" = C ]'
# Kept (inputs unchanged), the rule's lane stands while the rule still sets it; with the row at shadow the
# model's own lane is triaged again.
krules(){ rm -f "$STUB_LOG".*; out=$(DESK_CONFIG="$T/config-jira-$1.md" PATH="$T/jirastub:$PATH" LC_STUB_TICKET=FIX-1 LC_STUB_LANE=A LC_STUB_BRANCH=fix/FIX-1-it bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
krules on
check "DS-1136 AC6: a kept record keeps the rule's lane while the rule sets it, with no model call" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged since its triage"* ]] && [ "$(jq -r .lane "$FX")" = C ] && [ "$(jq -r .model_calls "$FX")" = 0 ]'
krules shadow
check "DS-1136 AC6: a rule's lane is not kept once the row is at shadow: the model triages it again" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged, but its lane was set by a rule that no longer sets it: triaging again"* ]] && [ "$(jq -r .lane "$FX")" = A ] && [ "$(jq -r .lane_before_rule "$FX")" = null ]'
jrules shadow C
check "DS-1136 AC6: at shadow the hard lane is recorded beside the model's, which is challenged as before" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.1" ] && [ "$(jq -r .rules.mode "$FX")" = shadow ] && [ "$(jq -r .rules.hard_lane.lane "$FX")" = C ] && [ "$(jq -r .lane_before_rule "$FX")" = null ] && [ "$(jq -r .model_calls "$FX")" = 2 ]'
# DS-1922: FIX-1 was filed for a promise finding acme__other raised, its marker escaped as Jira's wiki markup
# has it. The record says so at every mode, and at on an admission is refused with no model call.
printf '%s\n' '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[],"description":"It stopped.\n\n<!\\-\\- desk-raised-in:acme__other \\-\\->","issuelinks":[]}}' > "$T/fix-1.json"
{ cat "$T/config-jira.md"; rules_row off; } > "$T/config-jira-off.md"
for m in shadow off; do
  jrules "$m"
  check "DS-1922 AC1: at $m, the triage record names the repo that raised its promise finding, for intake to refuse" \
    '[ $rc -eq 0 ] && [ "$(jq -c .raised_in "$FX")" = "[\"acme__other\"]" ]'
done
rm -f "$STUB_LOG".* "$FX" "$FXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-jira-on.md" PATH="$T/jirastub:$PATH" bash "$B/triage.sh" FIX-1 2>&1); rc=$?
check "DS-1922 AC1: at on, an admission of a promise finding another repo raised is refused with no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FX" ] && [ "$(jq -r .verdict "$FXR")" = refuse ] && [[ "$(jq -r .why "$FXR")" == "its promise finding was raised in acme__other, not in acme__widgets, "* ]]'
# AC5: FIX-1 blocked by X-1, open and in no batch.
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[],"issuelinks":[%s]}}\n' "$(link X-1 new)" > "$T/fix-1.json"
rm -f "$STUB_LOG".* "$FX" "$FXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-jira-on.md" PATH="$T/jirastub:$PATH" bash "$B/triage.sh" FIX-1 2>&1); rc=$?
check "DS-1136 AC5: at on, an admission blocked by a ticket not landed is held on it with no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FX" ] && [ "$(jq -r .verdict "$FXR")" = hold ] && [ "$(jq -c .until "$FXR")" = "[\"X-1\"]" ] && [ "$(jq -r .model_calls "$FXR")" = 0 ] && [[ "$out" == *"SETTLED BY RULE: FIX-1 (hold): blocked by X-1"* ]]'
# Joining a named batch's base (admit --into: DESK_TRIAGE_BASE without DESK_TRIAGE_FREE_ON_BASE), the
# open blocker still holds, on that base, with no model call.
rm -f "$STUB_LOG".* "$FX" "$FXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_BASE=feat/x DESK_CONFIG="$T/config-jira-on.md" PATH="$T/jirastub:$PATH" bash "$B/triage.sh" FIX-1 2>&1); rc=$?
check "DS-1136 AC5: at on, an admission into a named batch's base is held on an open blocker there, with no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(jq -r .verdict "$FXR")" = hold ] && [ "$(jq -r .base "$FXR")" = feat/x ] && [ "$(jq -r .model_calls "$FXR")" = 0 ]'
# Onto a base admit --base names (ontoBase), an open blocker is freed only where its code is already on
# that base with no PR of it left open (holdsFor's freeOnBase): one not there is held with no model call,
# one whose reading fails settles nothing, and an epic is never read so.
rv(){ node -e '
import(process.argv[2]).then(({ rulesVerdict }) => {
  const [type, on] = process.argv.slice(3); const asked = [];
  const v = rulesVerdict({ blockers: [{ key: "X-1", category: "new", type }] }, { ontoBase: true, onBase: (k) => { asked.push(k); return JSON.parse(on); } });
  console.log(`${v?.verdict ?? "none"} ${(v?.until ?? []).join(",")} asked=${asked.join(",")}`);
});' rv "$B/triage-rules.mjs" "$1" "$2"; }
check "DS-1136 AC5: onto a named base, an open blocker not on it is held by the rule, no model needed" '[ "$(rv Task false)" = "hold X-1 asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open blocker whose code is already on it holds nothing" '[ "$(rv Task true)" = "none  asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open blocker whose landing cannot be read settles nothing" '[ "$(rv Task null)" = "none  asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open epic blocker is held without reading its code, as holdsFor does" '[ "$(rv Epic true)" = "hold X-1 asked=" ]'
# AC3: §4 Field defaults are filled before the model reads the ticket: written at on where §3 jira-edit
# is yes, a dry run otherwise.
defaults_cfg(){ awk -v edit="$2" '{print} /^\| `autopilot-workers` \|/ && edit {print "| `jira-edit` | Edit tickets | `yes` | `yes` |"} /^\| Other work id patterns \|/{print "| Field defaults | `customfield_10209 = Tech Debt` |"}' "$T/config-jira-$1.md"; }
defaults_cfg on 1 > "$T/config-jira-defaults.md"; defaults_cfg on '' > "$T/config-jira-defaults-noedit.md"
rm -f "$T/fill.calls"
# FIX-1 is still blocked by X-1 (AC5 above), so the model's record carries its call.
X1_CALL=',"blocker_needs":{"X-1":{"needs":"build","why":"builds on it"}}'
jrules defaults A "$X1_CALL"
check "DS-1136 AC3: at on with jira-edit yes, a blank required field is filled from §4 Field defaults before the model is called" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(cat "$T/fill.calls")" = "fill-defaults FIX-1 model-ran=no" ] && [[ "$out" == *"[rules] FIX-1 filled FIX-1 from §4 Field defaults"* ]]'
rm -f "$T/fill.calls"
jrules defaults-noedit A "$X1_CALL"
check "DS-1136 AC3: without jira-edit it is a dry run, said, and nothing is written" \
  '[ $rc -eq 0 ] && [ "$(cat "$T/fill.calls")" = "fill-defaults FIX-1 --dry-run model-ran=no" ]'
rm -f "$T/fill.calls" "$T/config-jira-defaults.md" "$T/config-jira-defaults-noedit.md"
jrules on A "$X1_CALL"
check "DS-1136: at on, outside an admission, the model triages it and the rule's verdict is recorded" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r .rules.verdict "$FX")" = hold ] && [ "$(jq -r .model_calls "$FX")" = 1 ]'
# AC4 on a ticket file: a line leaving a decision open is a blocking finding /desk-admit does not fill.
printf '# lint-thing\n\nSource: the user\n\n## Outcome\n\nWhich store it reads is TBD.\n' > "$T/state/tickets/lint-thing.md"
{ cat "$T/config.md"; rules_row on; } > "$T/config-on.md"
{ cat "$T/config.md"; rules_row shadow; } > "$T/config-shadow.md"
LX="$T/state/triage/lint-thing.json"; LXR="$T/state/triage/lint-thing.rules.json"
rm -f "$STUB_LOG".* "$LX" "$LXR"
# A by-hand admission (DESK_TRIAGE_FILLS), which fills the missing criteria and design, so only the open
# decision refuses it.
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-on.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC4: at on, an admission with a blocking lint finding is refused with its line and no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$LX" ] && [ "$(jq -r .verdict "$LXR")" = refuse ] && [[ "$(jq -r .why "$LXR")" == "lint (blocking): line "*"TBD"* ]] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse): lint (blocking): line "* ]]'
rm -f "$STUB_LOG".* "$LX" "$LXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-shadow.md" LC_STUB_TICKET=lint-thing LC_STUB_LANE=A LC_STUB_BRANCH=fix/lint-thing bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136: at shadow the model triages it, its record carrying the rules' refuse and one model call" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r .rules.verdict "$LX")" = refuse ] && [ "$(jq -r .model_calls "$LX")" = 1 ] && [[ "$out" == *"[rules] lint-thing shadow: rule refuse"* ]]'
rm -f "$STUB_LOG".* "$LX" "$LXR"
{ cat "$T/config.md"; rules_row off; } > "$T/config-off.md"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-off.md" LC_STUB_TICKET=lint-thing LC_STUB_LANE=A LC_STUB_BRANCH=fix/lint-thing bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136: at off no rules record is written, and the model calls are still counted" \
  '[ $rc -eq 0 ] && [ ! -f "$LXR" ] && [ "$(jq -r .rules "$LX")" = null ] && [ "$(jq -r .model_calls "$LX")" = 1 ]'
# A kept record (inputs unchanged, DS-1137) runs the rules too: its run made no model call, and at on an
# admission they settle is settled though the record would have been kept.
rm -f "$STUB_LOG".*
out=$(DESK_CONFIG="$T/config-shadow.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC7: a kept record's run records no model call, and the rules' verdict beside it" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged since its triage"* ]] && [ "$(jq -r .model_calls "$LX")" = 0 ] && [ "$(jq -r .rules.verdict "$LX")" = refuse ]'
rm -f "$STUB_LOG".*
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-on.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC4: at on, an admission a rule settles is settled before a kept record is reused" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" != *"inputs unchanged"* ]] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse): lint (blocking): line "* ]] && [ -f "$LX" ]'
rm -f "$STUB_LOG".* "$LX" "$LXR" "$T/state/tickets/lint-thing.md"

# The challenge (AC5) on a lane C fixture: its prompt carries AC1 to AC3, a DOWNGRADE moves the ticket
# to A or B and keeps its ben_steps, and a CONFIRM on an L-sized ticket keeps C (AC3).
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=",$STEPS" LC_STUB_CHAL='{"verdict":"DOWNGRADE","lane":"A","reason":"size M, only signal is two packages: apps/web, packages/ui"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC5: the challenge prompt applies AC1 to AC3" \
  'P1 | grep -qF "Spanning more than one app or package read as lane C" && P1 | grep -qF "Unmerged blockers read as L or XL" && P1 | grep -qF "A ticket sized L or" && P1 | grep -qF "downgrade it to A or B"'
check "DS-430 AC4: with no Size, the challenge sizes the remaining work against the same L and XL meanings" \
  'P1 | tr "\n" " " | grep -qF "size the remaining work, judged from the code" && P1 | grep -qF "L: spans layers, or needs a decision first." && P1 | grep -qF "XL: not one thing - split it." && ! P1 | grep -qF "more than one sitting" && P1 | grep -qF "The L to expect is UI, API and schema." && P1 | grep -qF "A slice through UI and API with its decision clear is M." && ! P1 | grep -qF "crosses layers"'
check "DS-242 AC5: a lane C ticket failing AC1 is downgraded to A, ben_steps kept" \
  '[ $rc -eq 0 ] && lc_ok A && [ "$(lc .lane_original)" = C ] && [[ "$(lc .lane_reason)" == "downgraded from C at challenge: size M, only signal is two packages"* ]] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=",$STEPS" LC_STUB_CHAL='{"verdict":"DOWNGRADE","lane":"B","reason":"only signal is a deploy","ben_steps":[{"step":"a cdk deploy","blocker":"again"},{"step":"create the IAM role","blocker":"create the role, unblocking fix-thing"},{"step":"x"}]}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC4/AC5: a step the challenge finds joins ben_steps on a downgrade, a repeat or malformed one does not" \
  '[ $rc -eq 0 ] && P1 | grep -qF "\"ben_steps\": [{\"step\"" && lc_ok B && [ "$(lc ".ben_steps | length")" = 2 ] && [ "$(lc ".ben_steps[0].blocker")" = "deploy the stack, unblocking fix-thing" ] && [ "$(lc ".ben_steps[1].step")" = "create the IAM role" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=',"lane_reason":"size L feature: split into three stages"' LC_STUB_CHAL='{"verdict":"CONFIRM","lane":"C","reason":"size L"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC3: a confirmed L-sized lane C ticket stays C with the split it proposes" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_reason)" = "size L feature: split into three stages" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(AUTOPILOT_SKIP_CHALLENGE=1 LC_STUB_LANE=C LC_STUB_EXTRA=",$STEPS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242: with AUTOPILOT_SKIP_CHALLENGE set, no challenge runs and the record is kept as written" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.1" ] && lc_ok C && [ "$(lc .lane_challenge)" = null ] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'

# AC6: the routing table's lane C row, its Lane C section and Stage 2 carry the same signals.
RT="$SRC/skills/desk-ticket/references/desk-ticket-routing.md"; S2="$SRC/skills/desk-ticket/references/stage-2-understand.md"
check "DS-242 AC6: lane C's row names L or XL, intermittent and wrong behaviour, and no package signal" \
  'row=$(grep "^| \*\*C\*\* |" "$RT") && [[ "$row" == *"sized L or XL"* ]] && [[ "$row" == *intermittent* ]] && [[ "$row" == *"looks wrong"* ]] && [[ "$row" != *package* ]]'
check "DS-430 AC5: with no size, lane C's row uses the same L and XL meanings, not sittings" \
  'row=$(grep "^| \*\*C\*\* |" "$RT") && [[ "$row" == *"remaining work"* ]] && [[ "$row" == *"spans layers, or needs a decision first"* ]] && [[ "$row" == *"not one thing - split it"* ]] && ! grep -q "one sitting" "$RT"'
check "DS-242 AC6: the routing file lists the person-only steps and what is not lane C" \
  'grep -qF "### Steps only the user can take" "$RT" && grep -qF "a \`cdk deploy\`" "$RT" && grep -qF "**Blockers that have not merged.**" "$RT" && ! grep -qF "one spanning more than one app or package" "$RT"'
check "DS-242 AC6: Stage 2 commits lane C on the same signals" \
  'grep -qF "Commit lane C only on its own signals" "$S2" && grep -qF "M or smaller that spans several packages is lane A or B" "$S2"'

# DS-374: a change writing under .claude/ is lane C, whatever either pass said, since no grant lets a
# worker write there.
WP='the harness write-protects .claude/ for workers'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["CLAUDE.md",".claude/rules/api.md",".claude/rules/web.md"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: the first pass is told a change under .claude/ is lane C, and why" \
  'P0 | grep -qF "A change that adds or edits any file under \`.claude/\` is lane C" && P0 | grep -qF "start \`lane_reason\` with \"$WP\""'
check "DS-374 AC1: a lane A record writing .claude/rules/ becomes lane C, its reason naming the write-protect" \
  '[ $rc -eq 0 ] && lc_ok C && [[ "$(lc .lane_reason)" == "$WP, so only an interactive desk-ticket session can write .claude/rules/api.md, .claude/rules/web.md; lane A before this rule" ]] && [ "$(lc .lane_original)" = null ]'
check "DS-374 AC1: a lane C lifted by the rule reads as confirmed, not as an unreviewed park" \
  '[ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_challenge.reason)" = "$WP: lane C set by rule, not by the challenge" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=',"lane_reason":"size L","files_in_scope":["apps/web/.claude/settings.json"]' LC_STUB_CHAL='{"verdict":"DOWNGRADE","lane":"A","reason":"size M"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: the challenge is told a change under .claude/ stays C" \
  'P1 | grep -qF "A change that adds or edits any file under \`.claude/\` stays C whatever its size"'
check "DS-374 AC1: a challenge downgrade of a .claude/ change is undone, with no lane_original left" \
  '[ $rc -eq 0 ] && lc_ok C && [[ "$(lc .lane_reason)" == "$WP, so only an interactive desk-ticket session can write apps/web/.claude/settings.json; lane A before this rule" ]] && [ "$(lc .lane_original)" = null ]'
check "DS-374 AC1: the undone downgrade leaves no DOWNGRADE challenge for plan-batch to read as unreviewed" \
  '[ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_challenge.reason)" = "$WP: lane C set by rule, not by the challenge" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=",\"lane_reason\":\"$WP: .claude/rules/a.md\",\"files_in_scope\":[\".claude/rules/a.md\"]" LC_STUB_CHAL='{"verdict":"INCONCLUSIVE","lane":"C","reason":"could not read","failed_reads":["x"]}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: an inconclusive challenge on a .claude/ change leaves the lane confirmed by the rule, not unchecked" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_reason)" = "$WP: .claude/rules/a.md" ] && [ "$(lc .lane_challenge.verdict)" = CONFIRM ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=C LC_STUB_EXTRA=",\"lane_reason\":\"$WP: .claude/rules/a.md\",\"files_in_scope\":[\".claude/rules/a.md\"]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: a lane C record already giving the reason is kept as written" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_reason)" = "$WP: .claude/rules/a.md" ] && [ "$(lc .lane_challenge.reason)" = stub ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=B LC_STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["docs/claude/rules.md","skills/x/.claude-plugin/plugin.json"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: a path that only looks like .claude/ keeps its lane" \
  '[ $rc -eq 0 ] && lc_ok B && [ "$(lc .lane_reason)" = "size S" ]'

# issue-1530: a planned file under a §4 Merge holds path puts merge_holds on the record, read from the
# config rather than judged by the model, so the plan says the PR needs the person's merge.
sed 's/^| Other work id patterns | `none` |$/&\n| Merge holds | `.github\/**: workflow change` |/' "$T/config.md" > "$T/config-holds.md"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" LC_STUB_LANE=B LC_STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["src/a.js",".github/workflows/ci.yml"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC1: a planned file under a merge hold puts merge_holds on the record, naming the path and why" \
  '[ $rc -eq 0 ] && [ "$(lc -c .merge_holds)" = "[{\"glob\":\".github/**\",\"why\":\"workflow change\",\"files\":[\".github/workflows/ci.yml\"]}]" ]'
check "issue-1530 AC1: triage says the PR will need the person's merge" \
  '[[ "$out" == *"[triage] fix-thing  needs a person'\''s merge: .github/workflows/ci.yml"* ]]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" LC_STUB_LANE=B LC_STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["widgets: .github/workflows/ci.yml","otherrepo: .github/workflows/x.yml"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC1: an entry prefixed with this repo's name is matched without it, and another repo's is not matched" \
  '[ $rc -eq 0 ] && [ "$(lc -c ".merge_holds[].files")" = "[\".github/workflows/ci.yml\"]" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" LC_STUB_LANE=B LC_STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["src/a.js"],"merge_holds":[{"glob":"x","why":"y","files":["x"]}]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC4: a plan touching no held path has no merge_holds, even one the model wrote" \
  '[ $rc -eq 0 ] && [ "$(lc .merge_holds)" = null ] && [[ "$out" != *"needs a person'\''s merge"* ]]'

# The triage-model lever set to sonnet changes nothing on a Codex route.
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n'; } > "$T/config-lever.md"
node --input-type=module -e 'const { append } = await import(process.argv[1]);
  append("acme__widgets", { kind: "override", lever: "triage-model", actor: "ben", reason_code: "ben_override", reason: "x", from: "off", to: "overridden", value: "sonnet" });' "$B/lever-log.mjs"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-lever.md" DESK_REPO_OVERRIDE=acme/widgets LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-2061 AC8: on a Codex route the lever changes nothing: one Codex call, no Claude one" \
  '[ $rc -eq 0 ] && [ "$(lc -c "[has(\"lane_model\"), .model_calls]")" = "[false,1]" ] && flags_ok 0 && [ ! -f "$T/claude-called" ]'

echo "triage: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
