#!/usr/bin/env bash
# suite: merge driver: Dependabot PRs (offline, fake gh)
# layer: L3
# budget: 300 DS-1816 (188 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08, before its 7-day cases added a quarter more loops)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh: an open
# Dependabot PR into main merges when §4 Dependabot merge admits its bump (read from its title's
# "from X to Y") and it is green and clean-reviewed at its head, outside §4 Merge holds. `patch` admits
# patch bumps only, `minor` patch and minor; a major bump, a grouped update or a title with no plain
# versions never merges; and where §4 Main deploys production is not `no` it is held behind one
# needs-you ask, merge or leave, and merges once the person chooses merge.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# ---- the title's bump, through the CLI the driver calls ----
lvl(){ node "$B/dependabot.mjs" admits minor "$1" 2>/dev/null; }
check "DS-1155: a third-part change is a patch bump" '[ "$(lvl "Bump lodash from 4.17.20 to 4.17.21")" = patch ]'
check "DS-1155: a second-part change is a minor bump" '[ "$(lvl "Bump express from 4.17.1 to 4.18.0")" = minor ]'
check "DS-1155: a first-part change is a major bump" '[ "$(lvl "Bump react from 17.0.2 to 18.0.0")" = major ]'
check "DS-1155: a scoped, prefixed title with v-versions reads too" '[ "$(lvl "chore(deps): bump @types/node from v20.1.0 to v20.1.4 in /web")" = patch ]'
check "DS-1155: under 0.x a second-part change is major and a third-part one minor" '[ "$(lvl "Bump vite from 0.3.1 to 0.4.0")" = major ] && [ "$(lvl "Bump vite from 0.3.1 to 0.3.2")" = minor ]'
check "DS-1155: under 0.0.x any change is major" '[ "$(lvl "Bump x from 0.0.3 to 0.0.4")" = major ]'
check "DS-1155: a grouped update, with no single from/to, is major" '[ "$(lvl "Bump the npm group across 1 directory with 3 updates")" = major ]'
check "DS-1155: a pre-release, a down-bump or no change is major" '[ "$(lvl "Bump a from 1.2.3 to 1.2.4-beta.1")" = major ] && [ "$(lvl "Bump a from 1.2.4 to 1.2.3")" = major ] && [ "$(lvl "Bump a from 1.2.3 to 1.2.3")" = major ]'
check "DS-1155: two from/to pairs in one title are major" '[ "$(lvl "Bump a from 1.0.0 to 1.0.1 and b from 2.0.0 to 2.0.1")" = major ]'
check "DS-1155: patch admits patch and not minor; minor admits both; none admits nothing" \
  'node "$B/dependabot.mjs" admits patch "Bump a from 1.0.0 to 1.0.1" >/dev/null && ! node "$B/dependabot.mjs" admits patch "Bump a from 1.0.0 to 1.1.0" >/dev/null && node "$B/dependabot.mjs" admits minor "Bump a from 1.0.0 to 1.0.1" >/dev/null && ! node "$B/dependabot.mjs" admits none "Bump a from 1.0.0 to 1.0.1" >/dev/null'

# ---- the driver ----
write_rv_config
# db_config <name> <dependabot row or -> <main-deploys-prod row or -> [<merge holds>]
db_config(){
  local f="$T/config-db-$1.md"
  if [ -n "${4:-}" ]; then sed "s#| Merge holds | \`none\` |#| Merge holds | \`$4\` |#" "$T/config-rv.md" > "$f"; else cp "$T/config-rv.md" "$f"; fi
  [ "$2" = - ] || echo "| Dependabot merge | \`$2\` |" >> "$f"
  [ "$3" = - ] || echo "| Main deploys production | \`$3\` |" >> "$f"
  RV_CONFIG="$f"
}
SHA401=d401111111111111111111111111111111111111; SHA402=d402222222222222222222222222222222222222; SHA403=d403333333333333333333333333333333333333
PATCH_T="Bump lodash from 4.17.20 to 4.17.21"; MINOR_T="Bump express from 4.17.1 to 4.18.0"; MAJOR_T="Bump react from 17.0.2 to 18.0.0"
# db_prs <name> "<n>|<sha>|<draft>|<check conclusion>|<title>"...: a batch with one ticket of its own (T-1,
# whose PR is merged) and these open Dependabot PRs into main.
db_prs(){
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-* "$SD"/dependabot-ask-* "$SD/pr-files.json" "$T/state/asks.json"; echo '{}' > "$T/prs.json"
  q init "db-$1"; shift
  q add T-1 Story A; q set T-1 branch=feat/T-1 state=done result.pr=1
  local row n sha draft concl title
  for row in "$@"; do
    IFS='|' read -r n sha draft concl title <<EOF_ROW
$row
EOF_ROW
    vp "$n" "$sha" "$CLEAN"
    jq --arg n "$n" --arg sha "$sha" --argjson d "$draft" --arg c "$concl" --arg t "$title" --arg pl "$T/vp-$n.json" \
      '.[$n] = { head: "dependabot/npm_and_yarn/x-\($n)", base: "main", sha: $sha, state: "open", draft: $d, title: $t, author: "app/dependabot", feedback: "", payload: $pl, checks: [["test", $c]] }' \
      "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
  done
  RV_TICKETS="T-1"
}
asks(){ jq -r '[.asks[] | select(.text | contains("PR #'"$1"'"))] | length' "$T/state/asks.json" 2>/dev/null || echo 0; }
ask_id(){ jq -r '[.asks[] | select(.text | contains("PR #'"$1"'"))][0].id' "$T/state/asks.json"; }
answer(){ node --input-type=module -e 'import { answerAsk } from "'"$B"'/asks.mjs"; answerAsk(process.argv[1], Number(process.argv[2]), { chose: process.argv[3] });' "$T/state" "$1" "$2"; }

db_prs ac1 "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config ac1 patch no; rvloop; rvloop
check "DS-1155 AC1: a green, clean-reviewed patch PR outside the holds merges at patch, pinned to its head" 'grep -qx "401 main $SHA401" "$T/merges.log"'
check "DS-1155 AC1: its merge is logged as a Dependabot PR, with no ticket recorded" 'echo "$out" | grep -q "#401 MERGED (a Dependabot PR)" && [ "$(qf T-1 .merge_blocked)" = null ]'

db_prs ac2 "402|$SHA402|false|SUCCESS|$MINOR_T"
db_config ac2 patch no; rvloop; rvloop
check "DS-1155 AC2: a minor PR is not merged at patch" '[ -z "$(merged)" ] && echo "$out" | grep -q "#402 a Dependabot minor bump: §4 Dependabot merge is patch, so desk does not merge it"'

db_prs minor "401|$SHA401|false|SUCCESS|$PATCH_T" "402|$SHA402|false|SUCCESS|$MINOR_T"
db_config minor minor no; rvloop; rvloop; rvloop
check "DS-1155: minor admits patch and minor, one merge per loop" '[ "$(merged)" = "401 402" ]'

db_prs ac3 "403|$SHA403|false|SUCCESS|$MAJOR_T" "402|$SHA402|false|SUCCESS|Bump the npm group across 1 directory with 3 updates"
db_config ac3 minor no; rvloop; rvloop
check "DS-1155 AC3: a major bump is never merged, even at minor" '[ -z "$(merged)" ] && echo "$out" | grep -q "#403 a Dependabot major bump, or a title with no single plain \"from X to Y\": desk never merges it"'
check "DS-1155 AC3: nor a grouped update" 'echo "$out" | grep -q "#402 a Dependabot major bump, or a title with no single plain"'

# Retitled to a major bump after the list read it as a patch: the title at the gate decides.
db_prs retitle "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config retitle patch no; rvloop
check "DS-1155 AC3: setup — listed as a patch bump and gated, green at its head" '[ -z "$(merged)" ] && [ -f "$SD/green-401" ]'
echo "jq '.[\"401\"].title = \"$MAJOR_T\"' '$T/prs.json' > '$T/prs.tmp' && mv '$T/prs.tmp' '$T/prs.json'" > "$T/gh.afterdependabot"
rvloop
rm -f "$T/gh.afterdependabot"
check "DS-1155 AC3: the title read at the gate decides, so one retitled to a major bump is not merged" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 a Dependabot major bump at d40111111: §4 Dependabot merge does not admit it"'

db_prs none "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config none - no; rvloop; rvloop
check "DS-1155: with §4 Dependabot merge unset nothing is merged, nor listed" '[ -z "$(merged)" ] && ! echo "$out" | grep -q "#401"'

db_prs draft "401|$SHA401|true|SUCCESS|$PATCH_T"
db_config draft patch no; rvloop; rvloop
check "DS-1155: one in draft is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 draft, a Dependabot patch bump"'

db_prs red "401|$SHA401|false|FAILURE|$PATCH_T"
db_config red patch no; rvloop; rvloop
check "DS-1155 AC1: a red check keeps it from merging" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 red at d40111111"'

db_prs findings "401|$SHA401|false|SUCCESS|$PATCH_T"
vp 401 "$SHA401" 'p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
db_config findings patch no; rvloop; rvloop
check "DS-1155 AC1: open review findings at its head keep it from merging" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 green at d40111111, HELD with no clean review at its head"'

db_prs holds "401|$SHA401|false|SUCCESS|$PATCH_T"
jq '.["401"].files = ["infra/main.tf"]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
db_config holds patch no 'infra/**: deploys the infrastructure on merge'
rvloop; rvloop
check "DS-1155 AC1: one touching §4 Merge holds is held for a person" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 HELD by §4 Merge holds — a person merges it"'
check "DS-1157 AC4: held and green, it records its head under dependabot_hold_green, not the desk PRs' ticketless map" \
  '[ "$(jq -r ".dependabot_hold_green[\"401\"].head" "$DESK_QUEUE")" = "$SHA401" ] && [ "$(jq -r ".ticketless_hold_green[\"401\"] // empty" "$DESK_QUEUE")" = "" ]'
jq '.["401"].state = "closed"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-1157 AC4: once it is no longer open, its held-green record goes" '[ "$(jq -r ".dependabot_hold_green[\"401\"]" "$DESK_QUEUE")" = null ]'

db_prs ac4 "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config ac4 patch yes; rvloop; rvloop
check "DS-1155 AC4: with main-deploys-prod yes it is not merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 green and clean-reviewed at d40111111, HELD: merging it into main deploys production (§4 Main deploys production is yes) — waiting on the person'"'"'s merge or leave"'
check "DS-1155 AC4: one tap item is raised, merge or leave, never applied by default, however many loops" '[ "$(asks 401)" = 1 ] && [ "$(jq -c "[.asks[0].options, .asks[0].recommended, (.asks[0].never_default != null)]" "$T/state/asks.json")" = "[[\"merge\",\"leave\"],\"merge\",true]" ]'
answer "$(ask_id 401)" merge
# Its verdict was reused while the tap held it, so the merge rests on a fresh read the loop after.
rvloop
check "DS-1248 AC3: once the person's answer lifts the hold, a verdict reused while held is read afresh before merging" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 green at d40111111: nothing holds it now, and its verdict was reused while it was held — read afresh before merging"'
rvloop
check "DS-1155 AC4: once the person chooses merge, it merges" '[ "$(merged)" = 401 ] && echo "$out" | grep -q "#401 the person chose merge on ask:"'

db_prs leave "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config leave patch - ; rvloop; rvloop
check "DS-1155 AC4: with the row unset it is held behind the same one ask" '[ -z "$(merged)" ] && [ "$(asks 401)" = 1 ] && echo "$out" | grep -q "(§4 Main deploys production is unset)"'
answer "$(ask_id 401)" leave
rvloop; rvloop
check "DS-1155 AC4: once the person chooses leave, it is never merged" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 green and clean-reviewed at d40111111, HELD: the person chose leave on ask:"'
# asks.json keeps only its last answers: the choice the driver saw still reads once this one ages out.
jq '.answered = []' "$T/state/asks.json" > "$T/asks.tmp" && mv "$T/asks.tmp" "$T/state/asks.json"
rvloop
check "DS-1155 AC4: a leave aged out of asks.json still holds it, as leave" '[ -z "$(merged)" ] && echo "$out" | grep -q "HELD: the person chose leave on ask:" && ! echo "$out" | grep -q "closed with no choice"'

# An answer covers the update it named: retitled within the row after merge, it asks again.
db_prs reask "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config reask patch yes; rvloop; rvloop
first=$(ask_id 401)
answer "$first" merge
jq '.["401"].title = "Bump lodash from 4.17.20 to 4.17.22"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-1155 AC4: a merge answered for one title does not merge the PR retitled to another patch bump" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 retitled since ask:$first named \"$PATCH_T\"" && [ "$(asks 401)" = 1 ] && [ "$(ask_id 401)" != "$first" ] && jq -e "[.asks[] | select(.text | contains(\"4.17.22\"))] | length == 1" "$T/state/asks.json" >/dev/null'

# At none no Dependabot PR is tried, so the asks the driver raised go.
db_prs offrow "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config offrow patch yes; rvloop; rvloop
check "DS-1155: setup — the ask is raised at patch" '[ "$(asks 401)" = 1 ] && [ -f "$SD/dependabot-ask-401" ]'
db_config offrow none yes; rvloop
check "DS-1155: with §4 Dependabot merge back to none, its open asks go" '[ "$(asks 401)" = 0 ] && [ ! -f "$SD/dependabot-ask-401" ]'

db_prs closed "401|$SHA401|false|SUCCESS|$PATCH_T"
db_config closed patch yes; rvloop; rvloop
check "DS-1155 AC4: setup — the ask is raised" '[ "$(asks 401)" = 1 ]'
jq '.["401"].state = "closed"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-1155 AC4: the ask goes once the PR is no longer open" '[ "$(asks 401)" = 0 ] && [ ! -f "$SD/dependabot-ask-401" ]'

# DS-1503: where §4 Format names a command, a ticket's BEHIND PR waits for a worker's sync try. A
# Dependabot PR has no ticket and no worker, so the driver still updates its branch itself.
db_prs behind_format "401|$SHA401|false|SUCCESS|$PATCH_T"
jq '.["401"].mergeState = "BEHIND"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
db_config behind_format patch no
awk '{ print } /^\| `pr-ready`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$RV_CONFIG" > "$T/config-db-format.md"
echo '| Format | `node fmt.mjs --fix` |' >> "$T/config-db-format.md"
RV_CONFIG="$T/config-db-format.md"; rvloop
check "DS-1503: with §4 Format set, a BEHIND Dependabot PR is still updated with gh pr update-branch, and the log says so" \
  '[ "$(grep -c "^pr update-branch 401 --repo acme/widgets" "$T/gh.log")" = 1 ] && [ -e "$SD/updated-401-$SHA401" ] && [ "$(cut -d" " -f2 "$SD/update-count-401")" = 1 ] && echo "$out" | grep -qF "#401 BEHIND -> gh pr update-branch (new head and fresh checks follow)"'
check "DS-1503: no sync try is asked for it" '! ls "$SD"/format-sync-401-* >/dev/null 2>&1 && [ "$(qf T-1 .base_sync)" = null ] && ! echo "$out" | grep -q "sync try"'

# ---- DS-1816: a patch or minor PR open for over 7 days, under §3b "Unblock: untended Dependabot PRs" ----
ago(){ node -p "new Date(Date.now() - $1 * 24 * 3600 * 1000).toISOString()"; }
# late_config <name> <dependabot row or -> <main-deploys-prod> <Auto-unblock> <the rule's row or ->
late_config(){
  db_config "$1" "$2" "$3"
  printf '\n## 3b. Cost and autonomy\n| Field | Your setting |\n|---|---|\n| Auto-unblock | `%s` |\n' "$4" >> "$RV_CONFIG"
  [ "$5" = - ] || printf '| Unblock: untended Dependabot PRs | `%s` |\n' "$5" >> "$RV_CONFIG"
}
# aged <n> <days>: PR #n was opened that many days ago.
aged(){ jq --arg n "$1" --arg at "$(ago "$2")" '.[$n].createdAt = $at' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }

db_prs late "402|$SHA402|false|SUCCESS|$MINOR_T"; aged 402 8
late_config late none no on on; rvloop; rvloop
check "DS-1816 AC3: at on, a green, clean-reviewed minor PR open over 7 days merges though §4 Dependabot merge is none" \
  '[ "$(merged)" = 402 ] && echo "$out" | grep -qF "a Dependabot minor bump, merged under §3b \"Unblock: untended Dependabot PRs\""'

db_prs young "402|$SHA402|false|SUCCESS|$MINOR_T" "403|$SHA403|false|SUCCESS|$MAJOR_T"; aged 402 6; aged 403 30
late_config young patch no on on; rvloop; rvloop
check "DS-1816 AC3: one open for 6 days is left to §4 Dependabot merge" '[ -z "$(merged)" ] && echo "$out" | grep -q "#402 a Dependabot minor bump: §4 Dependabot merge is patch, so desk does not merge it"'
check "DS-1816 AC4: a major bump is never merged, however long it has been open" '[ -z "$(merged)" ] && echo "$out" | grep -q "#403 a Dependabot major bump"'

db_prs lateshadow "402|$SHA402|false|SUCCESS|$MINOR_T"; aged 402 8
late_config lateshadow none no on -; rvloop; rvloop
check "DS-1816 AC3: with the row unset, the log names it and nothing merges" '[ -z "$(merged)" ] && echo "$out" | grep -qF "#402 a Dependabot minor bump open for over 7 days: §3b \"Unblock: untended Dependabot PRs\" is at shadow, so desk would try it and does not"'
late_config lateoff none no off on; rvloop
check "DS-1816 AC3: with Auto-unblock off, it is not read" '[ -z "$(merged)" ] && ! echo "$out" | grep -q "#402"'

db_prs lategate "401|$SHA401|false|FAILURE|$PATCH_T" "402|$SHA402|false|SUCCESS|$MINOR_T"; aged 401 8; aged 402 8
vp 402 "$SHA402" -
late_config lategate none no on on; rvloop; rvloop
check "DS-1816 AC3: the gate is the same: red, or with no clean review at its head, it is held" '[ -z "$(merged)" ] && echo "$out" | grep -q "#401 red at" && echo "$out" | grep -q "#402 green at d40222222, HELD with no clean review at its head"'
check "DS-1816 AC3: the green one's wait for a review is recorded with its head, for the check-in's list, and the red one's is not" '[ "$(cat "$SD/unreviewed-402")" = "$SHA402" ] && [ ! -e "$SD/unreviewed-401" ]'
vp 402 "$SHA402" "$CLEAN"; rvloop
check "DS-1816 AC3: once it is clean-reviewed there, that record goes" '[ ! -e "$SD/unreviewed-402" ] && echo "$out" | grep -q "#402 green at d40222222"'

db_prs latebehind "402|$SHA402|false|SUCCESS|$MINOR_T"; aged 402 8; vp 402 "$SHA402" -
jq '.["402"].mergeState = "BEHIND"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
late_config latebehind none no on on; rvloop
check "DS-1816 AC3: one BEHIND the base, which is not updated before its review, waits for that review too" '[ "$(cat "$SD/unreviewed-402")" = "$SHA402" ] && echo "$out" | grep -q "#402 BEHIND at"'
printf '7\t%s\tleave\n' "$MINOR_T" > "$SD/dependabot-ask-402"; rvloop
check "DS-1816 AC3: one the person chose leave on, at this title, waits for none" '[ ! -e "$SD/unreviewed-402" ] && echo "$out" | grep -q "#402 BEHIND at"'
jq '.["402"].mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; rm -f "$SD/dependabot-ask-402"
sed 's#| Local review command | `[^|]*` |#| Local review command | `none` |#' "$RV_CONFIG" > "$T/config-db-latehand.md"; RV_CONFIG="$T/config-db-latehand.md"; rvloop
check "DS-1816 AC3: with no local review command, it is recorded as the person's to merge" '[ "$(cat "$SD/unreviewed-402")" = "$SHA402 by-hand" ] && echo "$out" | grep -q "so a person reviews and merges it"'

db_prs lateprod "402|$SHA402|false|SUCCESS|$MINOR_T"; aged 402 8
late_config lateprod none yes on on; rvloop; rvloop
check "DS-1816 AC5: where merging deploys production, it waits on the person's merge or leave" '[ -z "$(merged)" ] && [ "$(asks 402)" = 1 ] && echo "$out" | grep -q "waiting on the person'"'"'s merge or leave"'
late_config lateprodoff patch yes on shadow; rvloop
check "DS-1816: back at shadow, its open ask goes, though §4 Dependabot merge still admits patch bumps" '[ "$(asks 402)" = 0 ] && [ ! -f "$SD/dependabot-ask-402" ]'
RV_CONFIG=""

finish dependabot
