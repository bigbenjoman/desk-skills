#!/usr/bin/env bash
# suite: merge driver: §4 Stale-check paths update a green PR's branch before it merges (offline, fake gh)
# layer: L3
# budget: 420 DS-1858 (349 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh, against a
# scratch origin whose main changes a listed path, an unlisted path, or nothing since a PR branched.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

git init -q --bare "$T/st-origin.git"
git -C "$T/repo" remote add origin "$T/st-origin.git"
echo v1 > "$T/repo/pnpm-lock.yaml"; echo v1 > "$T/repo/README.md"
git -C "$T/repo" add pnpm-lock.yaml README.md; git -C "$T/repo" commit -q -m m0; git -C "$T/repo" push -q origin main
M0=$(git -C "$T/repo" rev-parse HEAD)
# st_branch <branch> [<from>] -> its head sha: one commit of its own on top of <from> (M0 by default)
st_branch(){
  git -C "$T/repo" switch -q -c "$1" "${2:-$M0}"; echo "$1" > "$T/repo/src-${1#fix/}.txt"
  git -C "$T/repo" add .; git -C "$T/repo" commit -q -m "$1"; git -C "$T/repo" push -q origin "$1"
  git -C "$T/repo" rev-parse HEAD; git -C "$T/repo" switch -q main
}
# main_change <file>: a commit on origin's main changing <file>
main_change(){ echo "$RANDOM" >> "$T/repo/$1"; git -C "$T/repo" commit -q -am "main $1"; git -C "$T/repo" push -q origin main; }

UPDATE_YES='| `pr-update-branch` | Update | `yes` | `yes` |'
UPDATE_NO='| `pr-update-branch` | Update | `yes` | `no` |'
HOLDS_ROW='| Merge holds | `none` |'
# st_config <name> <permission row> <stale-check row value, or "" for no row>
st_config(){
  local c; c=$(cat "$T/config.md")
  c=${c/'| `pr-ready` | Undraft | `yes` | `yes` |'/'| `pr-ready` | Undraft | `yes` | `yes` |'$'\n'"$2"}
  [ -n "$3" ] && c=${c/"$HOLDS_ROW"/"$HOLDS_ROW"$'\n'"| Stale-check paths | $3 |"}
  printf '%s\n' "$c" > "$T/config-$1.md"
}
st_config yes "$UPDATE_YES" '`pnpm-lock.yaml` `prisma/schema.prisma`'
st_config no "$UPDATE_NO" '`pnpm-lock.yaml` `prisma/schema.prisma`'
st_config none "$UPDATE_YES" '`none`'
st_config unset "$UPDATE_YES" ''
stloop(){ out=$(DESK_CONFIG="$T/config-$1.md" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$2" 2>&1); rc=$?; }
# st_pr <n> <key> <sha> [<conclusion>]: the one open PR, its ticket queued
st_pr(){
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-* "$SD"/updated-*
  jq -n --arg n "$1" --arg h "fix/$2" --arg s "$3" --arg c "${4:-SUCCESS}" \
    '{ ($n): { head: $h, base: "main", sha: $s, state: "open", draft: false, checks: [["test", $c]] } }' > "$T/prs.json"
  q add "$2" Task A; q set "$2" "branch=fix/$2" state=done "result.pr=$1"
}
updates(){ grep -c "^pr update-branch $1" "$T/gh.log"; }
q init stale

# Nothing changed on main since the PR branched: it merges as it stands.
S701=$(st_branch fix/T-701); st_pr 701 T-701 "$S701"
stloop yes T-701; stloop yes T-701
check "a green PR whose base has not moved merges with no update" '[ "$(merged)" = 701 ] && [ "$(updates 701)" = 0 ]'

# AC2: main changed only an unlisted path since the PR branched.
main_change README.md
S702=$(st_branch fix/T-702); st_pr 702 T-702 "$S702"
stloop yes T-702; stloop yes T-702
check "AC2 a green PR behind main where no listed path changed merges without updating the branch" \
  '[ "$(merged)" = 702 ] && [ "$(updates 702)" = 0 ] && ! echo "$out" | grep -q "stale"'

# AC1: main changed pnpm-lock.yaml since the PR branched.
main_change pnpm-lock.yaml
S703=$(st_branch fix/T-703); st_pr 703 T-703 "$S703"
stloop yes T-703; stloop yes T-703
check "AC1 a green PR whose base changed a listed path is not merged: its branch is updated" \
  '[ -z "$(merged)" ] && [ "$(updates 703)" = 1 ] && echo "$out" | grep -q "#703 green at ${S703:0:9}, but its checks are stale (main changed pnpm-lock.yaml since it branched at ${M0:0:9}) -> gh pr update-branch"'
stloop yes T-703
check "AC1 the update is asked once per head" '[ -z "$(merged)" ] && [ "$(updates 703)" = 1 ] && echo "$out" | grep -q "#703 green at ${S703:0:9}, but its checks are stale (main changed pnpm-lock.yaml since it branched at ${M0:0:9}); update already requested"'
# GitHub's update: main merged into the branch, a new head whose checks start red.
git -C "$T/repo" switch -q fix/T-703; git -C "$T/repo" merge -q --no-edit main; git -C "$T/repo" push -q origin fix/T-703
S703B=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" switch -q main
jq --arg s "$S703B" '."703".sha = $s | ."703".checks = [["test", "FAILURE"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
stloop yes T-703; stloop yes T-703
check "AC1 the new head does not merge before its required checks are green" '[ -z "$(merged)" ] && [ "$(updates 703)" = 1 ]'
jq '."703".checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
stloop yes T-703; stloop yes T-703
check "AC1 green at the new head, it merges pinned to that head with no second update" \
  '[ "$(cat "$T/merges.log")" = "703 main $S703B" ] && [ "$(updates 703)" = 1 ]'

# AC1, §3 pr-update-branch not yes: parked for a person, no update.
S704=$(st_branch fix/T-704); st_pr 704 T-704 "$S704"
stloop no T-704; stloop no T-704
check "AC1 where §3 pr-update-branch is not yes, the PR is parked for a person and not updated" \
  '[ -z "$(merged)" ] && [ "$(updates 704)" = 0 ] && qf T-704 .merge_blocked | grep -q "^stale checks: main changed pnpm-lock.yaml since #704 branched at ${M0:0:9}; §3 pr-update-branch is no"'
check "a stale checks note reads as a branch to update" 'note_is update T-704'

# AC3: the row `none`, or unset, merges a stale PR as it stands; the note goes.
stloop none T-704; stloop none T-704
check "AC3 with the row none, the PR merges with no update and its note is cleared" \
  '[ "$(merged)" = 704 ] && [ "$(updates 704)" = 0 ] && [ "$(qf T-704 .merge_blocked)" = null ]'
S705=$(st_branch fix/T-705); st_pr 705 T-705 "$S705"
stloop unset T-705; stloop unset T-705
check "AC3 with the row unset, the PR merges with no update" '[ "$(merged)" = 705 ] && [ "$(updates 705)" = 0 ]'

# A listed name with no slash matches at any depth, as the other §4 path rows do: a nested lockfile counts.
S707=$(st_branch fix/T-707 main); mkdir -p "$T/repo/apps/web"; echo v1 > "$T/repo/apps/web/pnpm-lock.yaml"
git -C "$T/repo" add apps; git -C "$T/repo" commit -q -m "nested lockfile"; git -C "$T/repo" push -q origin main
st_pr 707 T-707 "$S707"
stloop yes T-707; stloop yes T-707
check "a change to a nested pnpm-lock.yaml on main makes a green PR stale" \
  '[ -z "$(merged)" ] && [ "$(updates 707)" = 1 ] && echo "$out" | grep -q "main changed apps/web/pnpm-lock.yaml since it branched"'

# AC4: main's run red after a merge halts every merge, a current PR's included.
S706=$(st_branch fix/T-706 main); st_pr 706 T-706 "$S706"
R0=c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0
printf '{"tip":"%s","commits":{"%s":{"parent":null,"runs":[["test","completed","failure","https://github.com/acme/widgets/actions/runs/860"]]}}}\n' "$R0" "$R0" > "$T/base.json"
stloop yes T-706; stloop yes T-706
check "AC4 on a red main nothing merges, as before" \
  '[ -z "$(merged)" ] && echo "$out" | grep -qF "HOLDING on red main" && [ "$(updates 706)" = 0 ]'
rm -f "$T/base.json"

# DS-1527: §4 Re-check on a newer base. The suites above run with it `none` (merge_driver_setup.sh's row);
# these turn it on. A PR's head is committed an hour back, so its checks' merge commit took the base as
# it stood then, and a base commit made now is one they never saw.
# st_recheck <name> <from> <row value, or "" for no row>: config-<from>.md with the re-check row so
st_recheck(){
  local c; c=$(cat "$T/config-$2.md")
  if [ -n "$3" ]; then c=${c/'| Re-check on a newer base | `none` |'/"| Re-check on a newer base | $3 |"}
  else c=${c/$'\n''| Re-check on a newer base | `none` |'/}; fi
  printf '%s\n' "$c" > "$T/config-$1.md"
}
st_recheck any none '`any`'
st_recheck rdefault none ''
st_recheck rno no '`any`'
# The scope command: it says the base change reaches a suite unless it changed docs/ alone, or the tree
# it runs in has reads-docs (a suite reading docs/, as a PR may add).
cat > "$T/repo/scope.sh" <<'SH'
#!/bin/sh
if [ -e reads-docs ] || git diff --name-only "$2" "$4" | grep -qv '^docs/'; then echo '{"suites":["test_lint.sh","test_app.sh"],"always":["test_lint.sh"]}'
else echo '{"suites":["test_lint.sh"],"always":["test_lint.sh"]}'; fi
SH
git -C "$T/repo" add scope.sh; git -C "$T/repo" commit -q -m scope; git -C "$T/repo" push -q origin main
st_recheck scoped none '`sh scope.sh`'
OLD="@$(( $(date +%s) - 3600 )) +0000"
# old_branch <branch>: st_branch from main as it is now, its commit an hour old
old_branch(){ GIT_COMMITTER_DATE="$OLD" GIT_AUTHOR_DATE="$OLD" st_branch "$1" main; }
# GitHub's squash of PR $PR into main, made now: gh.onmerge runs it after each merge.
cat > "$T/onmerge.sh" <<SH
#!/bin/sh
b=\$(jq -r --arg n "\$PR" '.[\$n].head' "$T/prs.json")
git -C "$T/repo" switch -q main && git -C "$T/repo" merge -q --squash "\$b" && git -C "$T/repo" commit -q -m "squash #\$PR" && git -C "$T/repo" push -q origin main
SH
# st_prs <n> <key> <sha> …: these open PRs together, each green and its ticket queued
st_prs(){
  : > "$T/merges.log"; : > "$T/gh.log"; rm -f "$SD"/green-* "$SD"/updated-*; echo '{}' > "$T/prs.json"
  while [ $# -ge 3 ]; do
    jq --arg n "$1" --arg h "fix/$2" --arg s "$3" '.[$n] = { head: $h, base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS"]] }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
    q add "$2" Task A; q set "$2" "branch=fix/$2" state=done "result.pr=$1"; shift 3
  done
}

# AC2, AC4: two PRs green alone, both branched from the same main. A loop merges one; the second's checks
# never saw it, so the next loop updates it, and it merges only once green at the head that holds both.
S711=$(old_branch fix/T-711); S712=$(old_branch fix/T-712)
st_prs 711 T-711 "$S711" 712 T-712 "$S712"
echo "sh $T/onmerge.sh" > "$T/gh.onmerge"
stloop any "T-711 T-712"; stloop any "T-711 T-712"
check "DS-1527 AC2 of two PRs green against the same main, a loop merges one at a time" '[ "$(merged)" = 711 ] && [ "$(updates 712)" = 0 ]'
stloop any "T-711 T-712"
check "DS-1527 AC2 the second, green against the main before the first merged, is updated, not merged" \
  '[ "$(merged)" = 711 ] && [ "$(updates 711)" = 0 ] && [ "$(updates 712)" = 1 ] && echo "$out" | grep -q "#712 green at ${S712:0:9}, but main changed src-T-711.txt since its checks ran at .* -> gh pr update-branch"'
check "DS-1527 AC3 the update is recorded on its ticket as its re-check" '[ "$(qf T-712 .recheck.count)" = 1 ] && [ "$(qf T-712 .recheck.head)" = "$S712" ] && [ "$(qf T-712 .recheck.first)" != null ]'
# GitHub's update: main merged into the branch. Together the two fail.
git -C "$T/repo" switch -q fix/T-712; git -C "$T/repo" merge -q --no-edit origin/main; git -C "$T/repo" push -q origin fix/T-712
S712B=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" switch -q main
jq --arg s "$S712B" '."712".sha = $s | ."712".checks = [["test", "FAILURE"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
stloop any T-712; stloop any T-712
check "DS-1527 AC4 two PRs that pass alone and fail together: the second, re-checked, never merges red" '[ "$(merged)" = 711 ] && [ "$(updates 712)" = 1 ]'
jq '."712".checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
stloop any T-712; stloop any T-712
check "DS-1527 AC1 green at the head holding the newer main, it merges pinned to that head with no second update" \
  '[ "$(merged)" = "711 712" ] && grep -q "^712 main $S712B$" "$T/merges.log" && [ "$(updates 712)" = 1 ]'

# AC1 by default: with no row, a PR whose base moved since its checks ran is updated too.
S715=$(old_branch fix/T-715); st_prs 715 T-715 "$S715"; rm -f "$T/gh.onmerge"
main_change README.md
stloop rdefault T-715; stloop rdefault T-715
check "DS-1527 AC1 with the row unset, a base change since its checks ran updates the PR" '[ -z "$(merged)" ] && [ "$(updates 715)" = 1 ]'
# Under §3 pr-update-branch not yes: noted for a person, not updated.
S716=$(old_branch fix/T-716); st_prs 716 T-716 "$S716"; main_change README.md
stloop rno T-716; stloop rno T-716
check "DS-1527 AC1 where §3 pr-update-branch is not yes, the PR is noted for a person and not updated" \
  '[ -z "$(merged)" ] && [ "$(updates 716)" = 0 ] && qf T-716 .merge_blocked | grep -q "^stale checks: main changed README.md since #716'"'"'s checks ran at"'
check "so does one whose checks ran before the base changed" 'note_is update T-716'
# The base change came before the head was committed: the checks' merge commit had it, so no re-check.
# Seconds apart here, so with no slack.
main_change README.md; S717=$(st_branch fix/T-717 "$M0"); st_pr 717 T-717 "$S717"
MERGE_DRIVER_RECHECK_SLACK_SECS=0 stloop any T-717; MERGE_DRIVER_RECHECK_SLACK_SECS=0 stloop any T-717
check "DS-1527 AC1 a base change made before the head was committed is no re-check" '[ "$(merged)" = 717 ] && [ "$(updates 717)" = 0 ]'
# Two green PRs whose base moved: only the next in order is updated, as BEHIND is, so a merge does not
# restart every other PR's checks.
S721=$(old_branch fix/T-721); S722=$(old_branch fix/T-722); st_prs 721 T-721 "$S721" 722 T-722 "$S722"; main_change README.md
stloop any "T-721 T-722"; stloop any "T-721 T-722"
check "DS-1527 AC2 of two green PRs behind a newer base, only the next in order is updated" \
  '[ -z "$(merged)" ] && [ "$(updates 721)" = 1 ] && [ "$(updates 722)" = 0 ] && echo "$out" | grep -q "#722 green at ${S722:0:9}, but main changed README.md since its checks ran at .*, and it is not next in order (#721 is first) — HELD, not updated this loop"'
# A PR green but for a §4 Known flaky check, waived after its two reruns, takes its turn as a green one does.
c=$(cat "$T/config-any.md"); c=${c/'| `ci-rerun` | Rerun CI | `yes` | `no` |'/'| `ci-rerun` | Rerun CI | `yes` | `yes` |'}
printf '%s\n| Known flaky checks | `e2e: e2e/**` |\n' "$c" > "$T/config-flaky.md"
S723=$(old_branch fix/T-723); st_prs 723 T-723 "$S723"
jq '."723".checks = [["test", "SUCCESS", 9701], ["e2e", "FAILURE", 9723]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
for f in reruns reruns-ok; do printf 'e2e\ne2e\n' > "$SD/$f-723-$S723"; done
main_change README.md
stloop flaky T-723; stloop flaky T-723
check "DS-1527 AC2 a PR green but for a waived flaky check, behind a newer base, is updated in its turn" \
  '[ -z "$(merged)" ] && [ "$(updates 723)" = 1 ] && echo "$out" | grep -q "#723 green at ${S723:0:9}, but main changed README.md since its checks ran at .* -> gh pr update-branch"'

# AC1's exemption: the scope command says the base change reaches none of the suites.
S713=$(old_branch fix/T-713); st_prs 713 T-713 "$S713"
mkdir -p "$T/repo/docs"; echo note > "$T/repo/docs/guide.md"; git -C "$T/repo" add docs; git -C "$T/repo" commit -q -m docs; git -C "$T/repo" push -q origin main
stloop scoped T-713; stloop scoped T-713
check "DS-1527 AC1 a base change no suite reads, by the scope command, merges with no re-check" \
  '[ "$(merged)" = 713 ] && [ "$(updates 713)" = 0 ] && echo "$out" | grep -q "#713 main changed docs/guide.md since its checks ran at .*, which no suite of its reads"'
S714=$(old_branch fix/T-714); st_prs 714 T-714 "$S714"; main_change README.md
stloop scoped T-714; stloop scoped T-714
check "DS-1527 AC1 a base change the scope command says a suite reads is re-checked" '[ -z "$(merged)" ] && [ "$(updates 714)" = 1 ]'
# The scope command runs on the base with the PR merged in: a suite the PR adds that reads the base
# change re-checks it, though no suite on the base alone does.
git -C "$T/repo" switch -q -c fix/T-718 main; echo x > "$T/repo/reads-docs"; git -C "$T/repo" add reads-docs
GIT_COMMITTER_DATE="$OLD" GIT_AUTHOR_DATE="$OLD" git -C "$T/repo" commit -q -m T-718; git -C "$T/repo" push -q origin fix/T-718
S718=$(git -C "$T/repo" rev-parse HEAD); git -C "$T/repo" switch -q main; st_prs 718 T-718 "$S718"
echo more >> "$T/repo/docs/guide.md"; git -C "$T/repo" commit -q -am "docs again"; git -C "$T/repo" push -q origin main
stloop scoped T-718; stloop scoped T-718
check "DS-1527 AC1 a base change only a suite the PR adds reads is re-checked" '[ -z "$(merged)" ] && [ "$(updates 718)" = 1 ]'
# The row none: as before, it merges as it stands (AC4's control: unchecked, the pair above would have merged red).
st_pr 714 T-714 "$S714"
stloop none T-714; stloop none T-714
check "DS-1527 with the row none, a PR behind a newer base merges as it stands" '[ "$(merged)" = 714 ] && [ "$(updates 714)" = 0 ]'

# DS-1709: whether main's protection requires an up-to-date branch, as GitHub answers it (a ruleset's
# strict_required_status_checks_policy, then classic protection). Every case above reads no answer, so
# counts it required and re-checks as before.
# base_strict <true|false>: main's ruleset and classic protection both say so
base_strict(){
  jq -n --argjson s "$1" '{ "repos/acme/widgets/rules/branches/main?per_page=100": [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: $s } }],
    "repos/acme/widgets/branches/main/protection/required_status_checks": { strict: $s } }' > "$T/api-out.json"
}
# old_branch_edit <branch> <file>: old_branch, its commit changing <file> (one main has) rather than a file of its own
old_branch_edit(){
  git -C "$T/repo" switch -q -c "$1" main; echo "$1" >> "$T/repo/$2"; git -C "$T/repo" add "$2"
  GIT_COMMITTER_DATE="$OLD" GIT_AUTHOR_DATE="$OLD" git -C "$T/repo" commit -q -m "$1"; git -C "$T/repo" push -q origin "$1"
  git -C "$T/repo" rev-parse HEAD; git -C "$T/repo" switch -q main
}
# AC1: main need not be up to date, and moved since the PR's checks ran, on none of its files: it merges
# behind at the head its checks passed on, with no sync try.
base_strict false
S731=$(old_branch fix/T-731); st_prs 731 T-731 "$S731"; main_change README.md
stloop any T-731; stloop any T-731
check "DS-1709 AC1 where main need not be up to date, a green PR main moved past on none of its files merges behind with no sync try" \
  '[ "$(merged)" = 731 ] && grep -q "^731 main $S731$" "$T/merges.log" && [ "$(updates 731)" = 0 ] && [ "$(qf T-731 .recheck)" = null ] && echo "$out" | grep -q "#731 green at ${S731:0:9}; main changed README.md since its checks ran at .*, none of them a file it changes, and main need not be up to date to merge — merging it behind, no sync try"'
# AC3: the same, but main changed a file the PR changes too: one more sync try first.
S732=$(old_branch_edit fix/T-732 README.md); st_prs 732 T-732 "$S732"; main_change README.md
stloop any T-732; stloop any T-732
check "DS-1709 AC3 a PR whose files overlap what main changed since its checks ran gets one more sync try, not a merge behind" \
  '[ -z "$(merged)" ] && [ "$(updates 732)" = 1 ] && echo "$out" | grep -q "#732 green at ${S732:0:9}, but main changed README.md since its checks ran at .*; it changes README.md too, so it is not merged behind -> gh pr update-branch"'
# AC3 under a scope command that says the base change reaches no suite: the overlap still gets its sync try.
S735=$(old_branch_edit fix/T-735 docs/guide.md); st_prs 735 T-735 "$S735"; main_change docs/guide.md
stloop scoped T-735; stloop scoped T-735
check "DS-1709 AC3 an overlap gets its sync try even where the scope command exempts the base change" \
  '[ -z "$(merged)" ] && [ "$(updates 735)" = 1 ] && echo "$out" | grep -q "#735 green at ${S735:0:9}, but main changed docs/guide.md since its checks ran at .*; it changes docs/guide.md too"'
# AC2: main must be up to date: the same PR as AC1's is synced as before.
base_strict true
S733=$(old_branch fix/T-733); st_prs 733 T-733 "$S733"; main_change README.md
stloop any T-733; stloop any T-733
check "DS-1709 AC2 where main must be up to date, a green PR main moved past is synced as before" \
  '[ -z "$(merged)" ] && [ "$(updates 733)" = 1 ] && echo "$out" | grep -q "#733 green at ${S733:0:9}, but main changed README.md since its checks ran at .* -> gh pr update-branch"'
# §4 Re-check on a newer base `none` still merges as it stands, overlap or not.
base_strict false
S734=$(old_branch_edit fix/T-734 README.md); st_prs 734 T-734 "$S734"; main_change README.md
stloop none T-734; stloop none T-734
check "DS-1709 with the re-check row none, an overlapping PR still merges as it stands" '[ "$(merged)" = 734 ] && [ "$(updates 734)" = 0 ]'

# DS-1790: main's ruleset does not require an up-to-date branch and its classic protection cannot be read
# (a token without admin rights), but the branch shows classic protection off: not required, so a PR
# needing no sync merges while the PR first in order waits on its update.
jq -n '{ "repos/acme/widgets/rules/branches/main?per_page=100": [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: false } }],
  "repos/acme/widgets/branches/main/protection/required_status_checks": null,
  "repos/acme/widgets/branches/main": { protected: true, protection: { enabled: false, required_status_checks: { enforcement_level: "off", contexts: [], checks: [] } } } }' > "$T/api-out.json"
S741=$(old_branch_edit fix/T-741 README.md); S742=$(old_branch fix/T-742); st_prs 741 T-741 "$S741" 742 T-742 "$S742"; main_change README.md
stloop any "T-741 T-742"; stloop any "T-741 T-742"
check "DS-1790 AC1 AC3 while the PR first in order waits on its update, a ready PR main moved past on none of its files merges behind" \
  '[ "$(merged)" = 742 ] && grep -q "^742 main $S742$" "$T/merges.log" && [ "$(updates 742)" = 0 ] && [ "$(updates 741)" = 1 ] && echo "$out" | grep -q "#742 green at ${S742:0:9}; main changed README.md since its checks ran at .*, none of them a file it changes, and main need not be up to date to merge — merging it behind, no sync try"'
S743=$(old_branch_edit fix/T-743 README.md); S744=$(old_branch_edit fix/T-744 README.md); st_prs 743 T-743 "$S743" 744 T-744 "$S744"; main_change README.md
stloop any "T-743 T-744"; stloop any "T-743 T-744"
check "DS-1790 AC2 a ready PR whose files overlap main's change stays held behind the PR first in order, naming it" \
  '[ -z "$(merged)" ] && [ "$(updates 743)" = 1 ] && [ "$(updates 744)" = 0 ] && echo "$out" | grep -q "#744 green at ${S744:0:9}, but main changed README.md since its checks ran at .*, and it is not next in order (#743 is first) — HELD, not updated this loop"'
# #744's own update was asked for before #743 took the turn: it is still named, and asked again past the bound.
touch "$SD/updated-744-$S744"; stloop any "T-743 T-744"
check "DS-1903 a green PR out of turn with an update pending is held for that update" \
  '[ "$(updates 744)" = 0 ] && echo "$out" | grep -qE "#744 green at ${S744:0:9}, .*; update already requested at ${S744:0:9} \([0-9:]{5}Z\) — HELD for it to land"'
touch -t 202001010000 "$SD/updated-744-$S744"; stloop any "T-743 T-744"
check "DS-1903 and past the bound it is asked once more, out of turn" '[ "$(updates 744)" = 1 ] && [ -f "$SD/update-reask-744-$S744" ]'
# DS-1903 AC4: a green PR whose update GitHub refuses until the day's cap is held with the refusal, in turn or out of it.
S745=$(old_branch_edit fix/T-745 README.md); S746=$(old_branch_edit fix/T-746 README.md); st_prs 746 T-746 "$S746"; main_change README.md
jq '."746".update_refused = "GraphQL: the branch is locked"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
for _ in 1 2 3 4 5; do rm -f "$SD/backoff-746"; stloop any T-746; done
held746="#746 green at ${S746:0:9}, but main changed README.md since its checks ran at .*; GitHub refused the update of its branch at ${S746:0:9}: GraphQL: the branch is locked — HELD: gh pr update-branch already ran 4 times for it today .*, so a person clears what GitHub refused or updates the branch"
check "DS-1903 AC4 a green PR refused until the cap is held, naming its head, the refusal and what is next" \
  '[ -z "$(merged)" ] && [ "$(updates 746)" = 4 ] && echo "$out" | grep -q "$held746"'
# #745, before it in order, joins and takes the turn.
jq --arg s "$S745" '."745" = { head: "fix/T-745", base: "main", sha: $s, state: "open", draft: false, checks: [["test", "SUCCESS"]] }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
q add T-745 Task A; q set T-745 branch=fix/T-745 state=done result.pr=745
rm -f "$SD/backoff-746"; stloop any "T-745 T-746"; stloop any "T-745 T-746"
check "DS-1903 AC4 and is held the same way while another PR has the turn" \
  '[ "$(updates 745)" = 1 ] && [ "$(updates 746)" = 4 ] && echo "$out" | grep -q "$held746" && ! echo "$out" | grep -q "#746 .*not next in order"'
# A §4 Stale-check path changed: #748 is asked for whoever has the turn, so refusals reach the cap out of turn, its lift unused.
S747=$(old_branch fix/T-747); S748=$(old_branch fix/T-748); st_prs 747 T-747 "$S747" 748 T-748 "$S748"; main_change pnpm-lock.yaml
jq '."748".update_refused = "GraphQL: the branch is locked"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
for _ in 1 2 3 4 5; do rm -f "$SD/backoff-748"; stloop yes "T-747 T-748"; done
held748="#748 green at ${S748:0:9}, but its checks are stale (main changed pnpm-lock.yaml since it branched at $(git -C "$T/repo" merge-base main "$S748" | cut -c1-9)); GitHub refused the update of its branch at ${S748:0:9}: GraphQL: the branch is locked — HELD: gh pr update-branch already ran 3 times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=3, so a person clears what GitHub refused or updates the branch, else it is asked again once it is next in order, or after 00:00 UTC"
check "DS-1903 AC4 a stale PR refused until the cap out of turn is held, naming its head, the refusal and what is next" \
  '[ -z "$(merged)" ] && [ "$(updates 747)" = 1 ] && [ "$(updates 748)" = 3 ] && [ ! -e "$SD/update-lift-748" ] && echo "$out" | grep -qF "$held748"'
rm -f "$T/api-out.json"

finish stale
