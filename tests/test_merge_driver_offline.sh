#!/usr/bin/env bash
# suite: merge driver: a check queued on an offline self-hosted runner holds no red base's repair (offline, fake gh)
# layer: L3
# DS-1213. The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh:
# a check §4 does not require, queued on a self-hosted runner past gate.mjs OFFLINE_RUNNER_MS, lets a
# red main's repair merge on its green required checks, and still holds an ordinary PR, under the
# offline-runner reason, unless §4 Advisory checks names it.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

ago(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 60000).toISOString())' "$1"; }
VERA='VERA walks the preview'
OLD=$(ago 45); NEW=$(ago 5)
OLD_MIN=$(node -e 'console.log(process.argv[1].slice(0, 16).replace("T", " ") + "Z")' "$OLD")
# The Actions jobs gate.mjs reads for a queued check: 9302 and 9322 on the vera runner for 45 minutes, 9312 for 5.
job(){ printf '"repos/acme/widgets/actions/jobs/%s":{"status":"queued","labels":["self-hosted","vera"],"created_at":"%s"}' "$1" "$2"; }
printf '{%s,%s,%s}\n' "$(job 9302 "$OLD")" "$(job 9312 "$NEW")" "$(job 9322 "$OLD")" > "$T/api-out.json"
SHAR=1301130113011301130113011301130113011301; SHAN=1302130213021302130213021302130213021302
R0=c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0; R1=c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1
red_main(){
  printf '{"branch":"main","checks":[],"since":"2026-11-21T09:00:00.000Z","at":"2026-11-21T09:00:00.000Z"}\n' > "$T/state/base-red.json"
  printf '{"tip":"%s","commits":{"%s":{"parent":null,"runs":[["test","completed","failure","https://github.com/acme/widgets/actions/runs/1300"]]}}}\n' "$R0" "$R0" > "$T/base.json"
}
green_main(){ printf '{"tip":"%s","commits":{"%s":{"parent":null,"runs":[["test","completed","success"]]}}}\n' "$R1" "$R1" > "$T/base.json"; }
# pr_with <n> <branch> <sha> <job id>: PR #n alone, `test` green, the VERA check queued as that job.
pr_with(){
  jq -n --arg n "$1" --arg h "$2" --arg s "$3" --arg v "$VERA" --argjson j "$4" \
    '{($n): {head: $h, base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS", 9300, 9300], [$v, "QUEUED", ($j - 1), $j]]}}' > "$T/prs.json"
}
TICKETS="T-1302 base-red-main-20261121090000"
dloop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$TICKETS" 2>&1); rc=$?; }

# ---- AC1/AC3: the red main's repair, its required check green, one other check queued on vera ------
# Queued 5 minutes: not yet offline, so it holds the repair as any queued check does.
pr_with 1301 fix/base-red-main-20261121090000 "$SHAR" 9312
red_main; : > "$T/merges.log"
dloop; all="$out"; dloop; all="$all$out"
check "DS-1213 AC1: a check queued 5 minutes on a self-hosted runner still holds the repair, as queued" \
  '[ -z "$(merged)" ] && echo "$all" | grep -qF "#1301 not green yet (pending): \"$VERA\" is queued" && ! echo "$all" | grep -q "offline runner"'
# Queued 45 minutes: its runner is offline, and the repair merges on its green required check.
pr_with 1301 fix/base-red-main-20261121090000 "$SHAR" 9302
dloop; all="$out"
check "DS-1213 AC2: a red base's loop, reading its repair alone, records the repair's run on the offline runner" \
  'jq -e --arg v "$VERA" ".runners | length == 1 and .[0].labels == \"self-hosted, vera\" and .[0].runs == [{pr: 1301, check: \$v, runId: \"9301\", since: \"$OLD\"}]" "$T/state/offline-runners.json" >/dev/null'
dloop; all="$all$out"
check "DS-1213 AC3: the red main's repair, required checks green, merges past a check queued on an offline runner" \
  '[ "$(merged)" = 1301 ] && echo "$all" | grep -qF "#1301 is the red base'"'"'s repair and its required checks are green at 130113011; not held by \"$VERA\" queued on an offline runner since $OLD_MIN"'
check "DS-1213 AC2: once the repair merges, its run leaves the record" '[ ! -e "$T/state/offline-runners.json" ]'

# ---- AC1/AC3: the same check on an ordinary PR, main green, keeps the hold with the offline reason --
green_main; rm -f "$T/state/base-red.json"
pr_with 1302 fix/T-1302 "$SHAN" 9322
: > "$T/merges.log"
dloop; all="$out"; dloop; all="$all$out"
check "DS-1213 AC3: an ordinary PR with the same check queued on the offline runner is held, with the offline-runner reason" \
  '[ -z "$(merged)" ] && echo "$all" | grep -qF "#1302 not green yet (pending): \"$VERA\" queued on an offline runner since $OLD_MIN"'
check "DS-1213 AC2: the loop keeps the runner once, by its labels, with the run queued on it" \
  'jq -e --arg v "$VERA" --arg s "$OLD" ".runners | length == 1 and .[0].labels == \"self-hosted, vera\" and .[0].since == \$s and .[0].runs == [{pr: 1302, check: \$v, runId: \"9321\", since: \$s}]" "$T/state/offline-runners.json" >/dev/null'

# ---- DS-2012 AC1, AC2: the health check itself finds the vera runner offline, and no required check needs it --
# health.mjs runs on this suite's config with a gh of its own, and the driver reads the runner.json it
# writes: a second green PR with no job on that runner merges, and the one waiting on it alone is held.
mkdir -p "$T/health-gh"
cat > "$T/health-gh/gh" <<EOF
#!/bin/sh
case "\$*" in
  *runs/9321/jobs*) echo '{"jobs":[{"name":"$VERA","status":"queued","labels":["self-hosted","vera"],"created_at":"$OLD"}]}' ;;
  *status=queued*) echo '{"workflow_runs":[{"id":9321,"name":"CI","path":".github/workflows/ci.yml","head_sha":"$SHAN","pull_requests":[{"number":1302}],"created_at":"$OLD"}]}' ;;
  *actions/runs*) echo '{"workflow_runs":[]}' ;;
  *actions/runners*) echo '{"runners":[{"name":"vera-1","status":"offline","labels":[{"name":"self-hosted"},{"name":"vera"}]}]}' ;;
  *contents/.github/workflows/ci.yml*) printf 'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n  vera:\n    name: $VERA\n    runs-on: [self-hosted, vera]\n' ;;
  *contents/.github/workflows*) echo '89abcdef0123456789abcdef0123456789abcdef .github/workflows/ci.yml' ;;
  *) echo '{}' ;;
esac
EOF
# No other check of health's reaches a real program: each answers as signed out or not running.
for c in claude codex docker desk-jira osascript notify-send; do printf '#!/bin/sh\nexit 1\n' > "$T/health-gh/$c"; done
chmod +x "$T/health-gh/"*; rm -f "$T/state/runner.json"
PATH="$T/health-gh:$PATH" node --input-type=module -e 'const { health } = await import(process.argv[1]); await health();' "$B/health.mjs" > "$T/health.out" 2>&1
check "DS-2012 AC1: the health check records the runner, pausing nothing" 'jq -e ".ok == true and .offline[0].labels == \"self-hosted, vera\" and .offline[0].required == false" "$T/state/runner.json" >/dev/null'
cp "$T/prs.json" "$T/prs.one"; TICKETS="T-1302 T-1306 base-red-main-20261121090000"
jq '."1306" = {head: "fix/T-1306", base: "main", sha: "1306130613061306130613061306130613061306", state: "open", draft: false, checks: [["test", "SUCCESS", 9360, 9360]]}' "$T/prs.one" > "$T/prs.json"
: > "$T/merges.log"; dloop; all="$out"; dloop; all="$all$out"
check "DS-2012 AC1: a green PR with no job on a missing runner no required check needs merges" '[ "$(merged)" = 1306 ] && ! echo "$all" | grep -q "merges paused"'
check "DS-2012 AC2: the PR waiting on that runner alone is held" 'echo "$all" | grep -qF "#1302 not green yet (pending): \"$VERA\" queued on an offline runner since $OLD_MIN"'
mv "$T/prs.one" "$T/prs.json"; rm -f "$T/state/runner.json"; : > "$T/merges.log"; TICKETS="T-1302 base-red-main-20261121090000"
dloop

# A red main's loop reads its repair alone (red here, so it does not merge): the record of the
# ordinary PR's run on the offline runner is kept as it was, not rewritten from the repair.
jq --arg s 1304130413041304130413041304130413041304 '."1304" = {head: "fix/base-red-main-20261121090000", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "FAILURE", 9340, 9340]]}' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
red_main; dloop
check "DS-1213 AC2: a loop on a red base, reading only its repair, keeps the runner's record" \
  'echo "$out" | grep -q "#1304 red" && ! echo "$out" | grep "#1302 " | grep -qv "#1302 not merging it this loop: main is red" && jq -e ".runners[0].runs[0].pr == 1302" "$T/state/offline-runners.json" >/dev/null'
jq 'del(."1304")' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
# Red with no repair ready, the loop reads no PR: the record is kept, its time refreshed, so the
# needs-you item stays live (an older `at` would let base-red's 30-minute expiry drop it).
jq --arg a "$(ago 25)" '.at = $a' "$T/state/offline-runners.json" > "$T/rec.tmp" && mv "$T/rec.tmp" "$T/state/offline-runners.json"
was_at=$(jq -r .at "$T/state/offline-runners.json")
dloop
check "DS-1213 AC2: a red base with no repair ready keeps the record live, its runs and a fresh time" \
  '! echo "$out" | grep "#1302 " | grep -qv "#1302 not merging it this loop: main is red" && jq -e --arg w "$was_at" ".at > \$w and .runners[0].runs[0].pr == 1302" "$T/state/offline-runners.json" >/dev/null'
touch "$T/base.broken"; jq --arg a "$(ago 25)" '.at = $a' "$T/state/offline-runners.json" > "$T/rec.tmp" && mv "$T/rec.tmp" "$T/state/offline-runners.json"
was_at=$(jq -r .at "$T/state/offline-runners.json")
dloop; rm -f "$T/base.broken"
check "DS-1213 AC2: a base that cannot be read keeps the record live as well" \
  'echo "$out" | grep -q "base unreadable on main" && jq -e --arg w "$was_at" ".at > \$w and .runners[0].runs[0].pr == 1302" "$T/state/offline-runners.json" >/dev/null'
green_main; rm -f "$T/state/base-red.json"

# ---- AC1: §4 Advisory checks naming it, the ordinary PR merges ------------------------------------
cp "$T/config.md" "$T/config-adv.md"; echo "| Advisory checks | \`$VERA\` |" >> "$T/config-adv.md"
DESK_CONFIG="$T/config-adv.md" dloop; DESK_CONFIG="$T/config-adv.md" dloop
check "DS-1213 AC1: with §4 Advisory checks naming the check, the ordinary PR merges" '[ "$(merged)" = 1302 ]'
check "DS-1213 AC2: a loop with no check on an offline runner removes the record" '[ ! -e "$T/state/offline-runners.json" ]'

# ---- DS-1157 AC5: the repair held for a person by a §4 Merge hold, green but for the offline-runner check --
# Its state is settled before the holds, so it records its head for the person's one urgent push.
sed 's/| Merge holds | `none` |/| Merge holds | `db\/**: apply the migration first` |/' "$T/config.md" > "$T/config-hold.md"
SHAH=1305130513051305130513051305130513051305; RKEY=base-red-main-20261121090000
q init offline-hold; q add "$RKEY" Bug A; q set "$RKEY" "branch=fix/$RKEY" state=done result.pr=1305
pr_with 1305 "fix/$RKEY" "$SHAH" 9302
jq '."1305".files = ["db/up.sql"]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
red_main; : > "$T/merges.log"; TICKETS="$RKEY"
DESK_CONFIG="$T/config-hold.md" dloop; all="$out"; DESK_CONFIG="$T/config-hold.md" dloop; all="$all$out"
check "DS-1157 AC5: a repair held for a person, green but for a check on an offline runner, records its head for the push" \
  '[ -z "$(merged)" ] && echo "$all" | grep -q "#1305 HELD by §4 Merge holds" && [ "$(qf "$RKEY" .hold_green.head)" = "$SHAH" ]'

finish offline
