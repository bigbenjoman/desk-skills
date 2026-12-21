#!/usr/bin/env bash
# suite: harness-rules
# layer: L2
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-harness.XXXXXX")"; mkdir -p "$T/home" "$T/xdg"
trap 'rm -rf "$T"' EXIT
H="$S/../"skills/desk-setup/bin/harness-rules.py
export HOME="$T/home" XDG_CONFIG_HOME="$T/xdg" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1
: > "$GIT_CONFIG_GLOBAL"; git config --global user.email t@example.com; git config --global user.name t
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }
run(){ out=$(python3 "$H" "$@" 2>&1); rc=$?; }
L="$T/ledger.json"
cat > "$T/allow.json" <<'J'
{"add":[{"list":"allow","rule":"Bash(gh pr ready *)","rows":["pr-ready"]},{"list":"ask","rule":"Bash(gh pr merge *)","rows":["pr-ready"]}]}
J
cat > "$T/guard.json" <<'J'
{"remove_guards":[{"list":"ask","rule":"Bash(gh pr merge *--auto*)","rows":["pr-auto-merge"]}]}
J
cat > "$T/deny.json" <<'J'
{"add":[{"list":"deny","rule":"Bash(git push --force *)","rows":["never"]},{"list":"ask","rule":"Bash(rm -rf *)","rows":["x"]}]}
J
mkrepo(){ git init -q "$T/$1"; mkdir -p "$T/$1/.claude"; }

# user level
run --ledger "$L" add "$T/allow.json"
check "allow plan to default ~/.claude/settings.json refused" '[ $rc -eq 2 ] && [[ "$out" == *"user-level"* ]] && [ ! -e "$HOME/.claude/settings.json" ]'
run --ledger "$L" add "$T/guard.json"
check "remove_guards to user level refused" '[ $rc -eq 2 ]'
run --ledger "$L" --settings "$T/loose/settings.json" add "$T/allow.json"
check "allow plan to a path outside any repo refused" '[ $rc -eq 2 ] && [ ! -e "$T/loose/settings.json" ]'
run --ledger "$L" add "$T/deny.json"
check "deny/ask plan to user level allowed" '[ $rc -eq 0 ] && grep -q "git push --force" "$HOME/.claude/settings.json"'
run --ledger "$L" baseline
check "baseline to user level allowed" '[ $rc -eq 0 ] && grep -q "gh pr merge" "$HOME/.claude/settings.json"'
git init -q "$HOME"; mkdir -p "$HOME/.claude"
run --ledger "$L" --settings "$HOME/.claude/settings.local.json" add "$T/allow.json"
# A check name, not a path.
# shellcheck disable=SC2088
check "~/.claude is user-level even when HOME is a git repo" '[ $rc -eq 2 ] && [[ "$out" == *"user-level"* ]]'
rm -rf "$HOME/.git"

# repo level
mkrepo own; printf '.claude/settings.local.json\n' > "$T/own/.gitignore"
run --ledger "$T/own.json" --settings "$T/own/.claude/settings.local.json" add "$T/allow.json"
check "repo .gitignore covers it: written, source named" '[ $rc -eq 0 ] && [[ "$out" == *"ignored by the repo'"'"'s .gitignore"* ]] && grep -q "gh pr ready" "$T/own/.claude/settings.local.json"'
mkrepo glob; printf '.claude/settings.local.json\n' > "$T/xdg-ignore"; git config --global core.excludesFile "$T/xdg-ignore"
run --ledger "$T/glob.json" --settings "$T/glob/.claude/settings.local.json" add "$T/allow.json"
check "only global excludes: written, recommendation given" '[ $rc -eq 0 ] && [[ "$out" == *"global excludes"* ]] && [[ "$out" == *"recommend adding"* ]]'
git config --global --unset core.excludesFile
mkrepo info; printf '.claude/settings.local.json\n' >> "$T/info/.git/info/exclude"
run --ledger "$T/info.json" --settings "$T/info/.claude/settings.local.json" add "$T/allow.json"
check "only .git/info/exclude: written, recommendation given" '[ $rc -eq 0 ] && [[ "$out" == *"info/exclude"* ]] && [[ "$out" == *"recommend adding"* ]]'
mkrepo bare
run --ledger "$T/bare.json" --settings "$T/bare/.claude/settings.local.json" add "$T/allow.json"
check "not ignored: refused, nothing written" '[ $rc -eq 2 ] && [[ "$out" == *"does not ignore"* ]] && [ ! -e "$T/bare/.claude/settings.local.json" ]'
mkrepo tracked; printf '{}\n' > "$T/tracked/.claude/settings.local.json"; git -C "$T/tracked" add -f .claude/settings.local.json
printf '.claude/settings.local.json\n' > "$T/tracked/.gitignore"
run --ledger "$T/tr.json" --settings "$T/tracked/.claude/settings.local.json" add "$T/allow.json"
check "tracked file refused even though .gitignore names it" '[ $rc -eq 2 ] && [[ "$out" == *"tracked"* ]] && [ "$(cat "$T/tracked/.claude/settings.local.json")" = "{}" ]'
run --ledger "$T/sj.json" --settings "$T/own/.claude/settings.json" add "$T/allow.json"
check "repo .claude/settings.json (not ignored) refused" '[ $rc -eq 2 ]'
mkdir -p "$T/own/sub/.claude"
run --ledger "$T/sub.json" --settings "$T/own/sub/.claude/settings.local.json" add "$T/allow.json"
check "a .claude/ that is not at a repo root is not repo-level" '[ $rc -eq 2 ] && [[ "$out" == *"user-level"* ]]'

# remove
run --ledger "$T/own.json" --settings "$T/own/.claude/settings.local.json" remove pr-ready
check "remove after add says REMOVED" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  allow Bash(gh pr ready *)"* ]] && ! grep -q "gh pr ready" "$T/own/.claude/settings.local.json"'
run --ledger "$T/none.json" --settings "$T/own/.claude/never.json" remove pr-ready
check "remove on a never-existing file claims nothing" '[ $rc -eq 0 ] && [[ "$out" == *"nothing to remove"* ]] && [[ "$out" == *"does not exist"* ]] && [[ "$out" != *REMOVED* ]] && [ ! -e "$T/own/.claude/never.json" ]'
cp "$T/glob.json" "$T/glob2.json"
run --ledger "$T/glob2.json" --settings "$T/glob/.claude/gone.json" remove pr-ready
check "remove with ledger records but missing file: no REMOVED, no file created" '[ $rc -eq 0 ] && [[ "$out" == *"absent"* ]] && [[ "$out" != *REMOVED* ]] && [ ! -e "$T/glob/.claude/gone.json" ]'
run --ledger "$T/own.json" --settings "$T/own/.claude/settings.local.json" remove nobody
check "remove of an unowned row says nothing to remove" '[ $rc -eq 0 ] && [[ "$out" == *"nothing to remove"* ]]'

# remove reaches worktree copies: a matching copy is synced (after a backup), a differing one named
RT="$(cd "$T" && pwd -P)"  # git worktree list prints real paths (/private/var on macOS)
mkrepo wt; printf '.claude/settings.local.json\n' > "$T/wt/.gitignore"
git -C "$T/wt" add .gitignore; git -C "$T/wt" commit -qm init
printf '{"permissions":{"allow":["Bash(ls)"]}}\n' > "$T/wt/.claude/settings.local.json"  # the user's own: the file outlives the revoke
run --ledger "$T/wt.json" --settings "$T/wt/.claude/settings.local.json" add "$T/allow.json"
git -C "$T/wt" worktree add -q "$T/wt-same" -b same; git -C "$T/wt" worktree add -q "$T/wt-own" -b own
git -C "$T/wt" worktree add -q "$T/wt-none" -b none
mkdir -p "$T/wt-same/.claude" "$T/wt-own/.claude"
cp "$T/wt/.claude/settings.local.json" "$T/wt-same/.claude/settings.local.json"
printf '{"permissions":{"allow":["Bash(gh pr ready *)","Bash(ls)"]}}\n' > "$T/wt-own/.claude/settings.local.json"
run --ledger "$T/wt.json" --settings "$T/wt/.claude/settings.local.json" remove pr-ready
check "remove syncs a worktree copy that matched" '[ $rc -eq 0 ] && [[ "$out" == *"synced   $RT/wt-same/.claude/settings.local.json"* ]] && ! grep -q "gh pr ready" "$T/wt-same/.claude/settings.local.json" && cmp -s "$T/wt/.claude/settings.local.json" "$T/wt-same/.claude/settings.local.json"'
check "the synced copy is backed up first" 'grep -q "gh pr ready" "$T"/wt-same/.claude/settings.local.json.bak-desk-*'
check "a differing copy is left alone and named" '[[ "$out" == *"differs  $RT/wt-own/.claude/settings.local.json"* ]] && grep -q "gh pr ready" "$T/wt-own/.claude/settings.local.json" && ! ls "$T"/wt-own/.claude/settings.local.json.bak-desk-* >/dev/null 2>&1'
check "a worktree with no copy gets none" '[ ! -e "$T/wt-none/.claude/settings.local.json" ]'
run --ledger "$T/wt.json" --settings "$T/wt/.claude/settings.local.json" remove pr-ready
check "a second remove touches no copy" '[ $rc -eq 0 ] && [[ "$out" == *"nothing to remove"* ]] && [[ "$out" != *synced* ]] && [[ "$out" != *differs* ]]'
mkrepo wt2; printf '.claude/settings.local.json\n' > "$T/wt2/.gitignore"
git -C "$T/wt2" add .gitignore; git -C "$T/wt2" commit -qm init
run --ledger "$T/wt2.json" --settings "$T/wt2/.claude/settings.local.json" add "$T/allow.json"
git -C "$T/wt2" worktree add -q "$T/wt2-same" -b same; mkdir -p "$T/wt2-same/.claude"
cp "$T/wt2/.claude/settings.local.json" "$T/wt2-same/.claude/settings.local.json"
run --ledger "$T/wt2.json" --settings "$T/wt2/.claude/settings.local.json" remove pr-ready orchestrator-tools
check "a copy of a file setup created and now removed goes too, backed up" '[ $rc -eq 0 ] && [ ! -e "$T/wt2/.claude/settings.local.json" ] && [ ! -e "$T/wt2-same/.claude/settings.local.json" ] && ls "$T"/wt2-same/.claude/settings.local.json.bak-desk-* >/dev/null 2>&1'
mkrepo wt3; printf '.claude/settings.local.json\n' > "$T/wt3/.gitignore"
git -C "$T/wt3" add .gitignore; git -C "$T/wt3" commit -qm init
printf '{"permissions":{"allow":["Bash(ls)"]}}\n' > "$T/wt3/.claude/settings.local.json"
run --ledger "$T/wt3.json" --settings "$T/wt3/.claude/settings.local.json" add "$T/allow.json"
for w in a b; do
  git -C "$T/wt3" worktree add -q "$T/wt3-$w" -b "$w"; mkdir -p "$T/wt3-$w/.claude"
  cp "$T/wt3/.claude/settings.local.json" "$T/wt3-$w/.claude/settings.local.json"
done
chmod 000 "$T/wt3-a/.claude/settings.local.json"
run --ledger "$T/wt3.json" --settings "$T/wt3/.claude/settings.local.json" remove pr-ready
chmod 644 "$T/wt3-a/.claude/settings.local.json"
check "an unreadable copy is named, exit 1, and the next copy is still synced" '[ $rc -eq 1 ] && [[ "$out" == *"FAILED   $RT/wt3-a/.claude/settings.local.json"* ]] && [[ "$out" == *"REMOVED  allow"* ]] && [[ "$out" == *"synced   $RT/wt3-b/.claude/settings.local.json"* ]] && [[ "$out" != *Traceback* ]]'

run --ledger "$L" --settings "$HOME/.claude/settings.json" baseline --check
check "baseline --check still passes at user level" '[ $rc -eq 0 ]'

# unset-default-mode: only dontAsk goes, backed up, the rest of the file kept
mkrepo dm
printf '{"permissions":{"defaultMode":"dontAsk","allow":["Bash(ls)"]},"model":"x"}\n' > "$T/dm/.claude/settings.local.json"
run --settings "$T/dm/.claude/settings.local.json" unset-default-mode
check "unset-default-mode removes dontAsk" '[ $rc -eq 0 ] && [[ "$out" == *"removed  permissions.defaultMode"* ]] && ! grep -q defaultMode "$T/dm/.claude/settings.local.json"'
check "unset-default-mode keeps the rest" 'grep -q "Bash(ls)" "$T/dm/.claude/settings.local.json" && grep -q "\"model\"" "$T/dm/.claude/settings.local.json"'
check "unset-default-mode backs up first" 'grep -q dontAsk "$T"/dm/.claude/settings.local.json.bak-desk-*'
printf '{"permissions":{"defaultMode":"acceptEdits"}}\n' > "$T/dm/.claude/settings.json"
run --settings "$T/dm/.claude/settings.json" unset-default-mode
check "unset-default-mode leaves another mode alone" '[ $rc -eq 0 ] && [[ "$out" == *"nothing to change"* ]] && grep -q acceptEdits "$T/dm/.claude/settings.json"'

# every merge allow a row grants is pinned to a head commit, whatever the merge method
ROWS="$S/../skills/desk-setup/references/permission-rows.md"
merge_allows=$(grep -E '^\| `[a-z-]+` \|' "$ROWS" | grep -oE '`Bash\(gh pr merge [^`]*`')
out=$merge_allows
check "the rows grant merge allows" '[ "$(printf "%s\n" "$merge_allows" | grep -c .)" -ge 3 ]'
check "every merge allow in the rows requires --match-head-commit" '! printf "%s\n" "$merge_allows" | grep -v -- "--match-head-commit \*)\`$"'
for g in '"' "'" '#' '<' '>(' '$' '`' '--match-head-commit='; do
  check "the merge row prompts on $g" 'grep -qF "ask: Bash(gh pr merge *$g*)" "$ROWS"'
done
for m in --squash --merge --rebase; do
  out=$(printf '%s\n' "$merge_allows" | while IFS= read -r r; do printf '%s\n' "${r//<merge>/$m}"; done)
  check "rows rendered with $m stay pinned" '[[ "$out" == *"$m --match-head-commit *)"* ]] && ! printf "%s\n" "$out" | grep -qE -- "$m( --auto)?\)\`$"'
done

# retire: unpinned merge allows an earlier setup recorded are dropped, backed up, and reported
cat > "$T/old.json" <<'J'
{"add":[{"list":"allow","rule":"Bash(gh pr merge * --merge)","rows":["pr-merge-green"]},{"list":"allow","rule":"Bash(gh pr merge * --auto --merge)","rows":["pr-auto-merge","pr-merge-green"]}]}
J
cat > "$T/pinned.json" <<'J'
{"add":[{"list":"allow","rule":"Bash(gh pr merge * --merge --match-head-commit *)","rows":["pr-merge-green"]}]}
J
mkrepo rt; printf '.claude/settings.local.json\n' > "$T/rt/.gitignore"
git -C "$T/rt" add .gitignore; git -C "$T/rt" commit -qm init
printf '{"permissions":{"allow":["Bash(gh pr merge * --squash)"]}}\n' > "$T/rt/.claude/settings.local.json"
run --ledger "$T/rt.json" --settings "$T/rt/.claude/settings.local.json" add "$T/old.json"
git -C "$T/rt" worktree add -q "$T/rt-same" -b same; mkdir -p "$T/rt-same/.claude"
cp "$T/rt/.claude/settings.local.json" "$T/rt-same/.claude/settings.local.json"
run --ledger "$T/rt.json" --settings "$T/rt/.claude/settings.local.json" retire
check "retire drops the unpinned merge allows setup recorded" '[ $rc -eq 0 ] && [[ "$out" == *"RETIRED  allow Bash(gh pr merge * --merge)"* ]] && [[ "$out" == *"RETIRED  allow Bash(gh pr merge * --auto --merge)"* ]] && ! grep -q -- "--merge)" "$T/rt/.claude/settings.local.json" && ! grep -q "gh pr merge" "$T/rt.json"'
check "retire backs the settings file up first" 'grep -q -- "--auto --merge)" "$T"/rt/.claude/settings.local.json.bak-desk-*'
check "retire reports an unpinned allow the user added and leaves it" '[[ "$out" == *"retired  allow Bash(gh pr merge * --squash)  (yours"* ]] && grep -q -- "--squash)" "$T/rt/.claude/settings.local.json"'
check "retire syncs a worktree copy that matched" '[[ "$out" == *"synced   $RT/rt-same/.claude/settings.local.json"* ]] && cmp -s "$T/rt/.claude/settings.local.json" "$T/rt-same/.claude/settings.local.json"'
run --ledger "$T/rt.json" --settings "$T/rt/.claude/settings.local.json" retire
check "a second retire changes nothing" '[ $rc -eq 0 ] && [[ "$out" != *RETIRED* ]] && [[ "$out" != *backup* ]]'
mkrepo ra; printf '.claude/settings.local.json\n' > "$T/ra/.gitignore"
run --ledger "$T/ra.json" --settings "$T/ra/.claude/settings.local.json" add "$T/old.json"
run --ledger "$T/ra.json" --settings "$T/ra/.claude/settings.local.json" add "$T/pinned.json"
check "add retires the unpinned allows and writes the pinned one" '[ $rc -eq 0 ] && [[ "$out" == *"RETIRED  allow Bash(gh pr merge * --merge)"* ]] && [[ "$out" == *"NEW      allow Bash(gh pr merge * --merge --match-head-commit *)"* ]] && ! grep -q -- "--merge)\"" "$T/ra/.claude/settings.local.json"'
mkdir -p "$T/legacy"
printf '{"permissions":{"allow":["Bash(gh pr merge * --squash)"]}}\n' > "$T/legacy/settings.json"
printf '{"rules":[{"list":"allow","rule":"Bash(gh pr merge * --squash)","rows":["pr-merge-green"],"added":"2026-01-01"}]}\n' > "$T/legacy.json"
run --ledger "$T/legacy.json" --settings "$T/legacy/settings.json" baseline --check
check "baseline --check flags a retired allow setup recorded" '[ $rc -eq 1 ] && [[ "$out" == *"retired  allow Bash(gh pr merge * --squash)"* ]]'
run --ledger "$T/legacy.json" --settings "$T/legacy/settings.json" baseline
check "baseline drops it, backed up" '[ $rc -eq 0 ] && [[ "$out" == *"RETIRED  allow Bash(gh pr merge * --squash)"* ]] && ! grep -q -- "--squash)" "$T/legacy/settings.json" && grep -q -- "--squash)" "$T"/legacy/settings.json.bak-desk-*'
run --ledger "$T/legacy.json" --settings "$T/legacy/settings.json" baseline --check
check "baseline --check passes once it is gone" '[ $rc -eq 0 ]'

# orchestrator tools: written with every repo plan, owner orchestrator-tools
RR="$(cd "$T" && pwd -P)"; MEM="Edit(~/.claude/projects/${RR//[^A-Za-z0-9]/-}-ot/memory/**)"
mkrepo ot; printf '.claude/settings.local.json\n' > "$T/ot/.gitignore"
run --ledger "$T/ot.json" --settings "$T/ot/.claude/settings.local.json" add "$T/allow.json"
ot_ok=1
for r in Monitor 'mcp__claude-in-chrome__*' ArtifactComments ArtifactData 'Bash(node ~/.claude/desk/bin/desk-design.mjs check *)' 'Bash(node ~/.claude/desk/bin/desk-design.mjs status *)' 'Bash(node ~/.claude/desk/bin/desk-design.mjs save *)' 'Bash(node ~/.claude/desk/bin/desk-design.mjs import *)' 'Bash(node ~/.claude/desk/bin/desk-design.mjs propose *)' "$MEM"; do
  jq -e --arg r "$r" '.permissions.allow | index($r)' "$T/ot/.claude/settings.local.json" >/dev/null || ot_ok=0
  jq -e --arg r "$r" '.rules[] | select(.rule == $r and .list == "allow" and .rows == ["orchestrator-tools"])' "$T/ot.json" >/dev/null || ot_ok=0
done
check "AC1: an ignored settings.local.json gets the orchestrator tools, in the file and the ledger" '[ $rc -eq 0 ] && [ $ot_ok = 1 ] && [[ "$out" == *"NEW      allow Monitor  (orchestrator-tools)"* ]]'
dd_bad(){ jq -e '[.permissions.allow[] | select(. == "Bash(node ~/.claude/desk/bin/desk-design.mjs *)" or startswith("Bash(node ~/.claude/desk/bin/desk-design.mjs write") or startswith("Bash(node ~/.claude/desk/bin/desk-design.mjs render") or startswith("Bash(node ~/.claude/desk/bin/desk-design.mjs compare"))] | length > 0' "$1" >/dev/null; }
check "  … desk-design.mjs only for the commands whose reach the row states: never write, render or compare, never a blanket rule" '! dd_bad "$T/ot/.claude/settings.local.json"'
cat > "$T/jira.json" <<'J'
{"add":[{"list":"ask","rule":"Bash(desk-jira create *--route*)","rows":["jira-create"]}]}
J
mkrepo otr; printf '{}\n' > "$T/otr/.claude/settings.local.json"; git -C "$T/otr" add -f .claude/settings.local.json
run --ledger "$T/otr.json" --settings "$T/otr/.claude/settings.local.json" add "$T/jira.json"
check "AC2: a tracked settings.local.json is refused by name, even for an ask-only plan" '[ $rc -eq 2 ] && [[ "$out" == *"$T/otr/.claude/settings.local.json is tracked"* ]] && [ "$(cat "$T/otr/.claude/settings.local.json")" = "{}" ] && [ ! -e "$T/otr.json" ]'
mkrepo otn
run --ledger "$T/otn.json" --settings "$T/otn/.claude/settings.local.json" add "$T/jira.json"
check "AC2: a settings.local.json git does not ignore is refused by name" '[ $rc -eq 2 ] && [[ "$out" == *"does not ignore .claude/settings.local.json in $T/otn"* ]] && [ ! -e "$T/otn/.claude/settings.local.json" ]'
cp "$T/ot/.claude/settings.local.json" "$T/ot-before.json"; cp "$T/ot.json" "$T/ot-ledger-before.json"
run --ledger "$T/ot.json" --settings "$T/ot/.claude/settings.local.json" add "$T/allow.json"
check "AC7: every rule already there is reported present, with no backup and no change" '[ $rc -eq 0 ] && [[ "$out" == *"present  allow Monitor  (recorded for orchestrator-tools)"* ]] && [[ "$out" == *"present  allow Bash(gh pr ready *)"* ]] && [[ "$out" != *NEW* ]] && [[ "$out" != *backup* ]] && cmp -s "$T/ot/.claude/settings.local.json" "$T/ot-before.json" && cmp -s "$T/ot.json" "$T/ot-ledger-before.json" && [ "$(ls "$T"/ot/.claude/ | grep -c bak-desk)" = 0 ]'
mkrepo oty; printf '.claude/settings.local.json\n' > "$T/oty/.gitignore"
DESK_ALLOW='["Read(~/.desk-autopilot/**)","Read(~/.claude/desk/**)","Read(~/.config/desk/repos/*/config.md)","Read(~/.config/desk/machine.md)","Edit(~/.desk-autopilot/**)"]'
DESK_DIRS="[\"$HOME/.desk-autopilot\",\"$HOME/.claude/desk\"]"
jq -n --arg m "${MEM//-ot\//-oty/}" --argjson da "$DESK_ALLOW" --argjson dd "$DESK_DIRS" '{permissions:{allow:(["Bash(gh pr ready *)","Monitor","mcp__claude-in-chrome__*","ArtifactComments","ArtifactData","Bash(node ~/.claude/desk/bin/desk-design.mjs check *)","Bash(node ~/.claude/desk/bin/desk-design.mjs status *)","Bash(node ~/.claude/desk/bin/desk-design.mjs save *)","Bash(node ~/.claude/desk/bin/desk-design.mjs import *)","Bash(node ~/.claude/desk/bin/desk-design.mjs propose *)",$m] + $da),ask:["Bash(gh pr merge *)","Edit(~/.config/desk/**)","Edit(~/.claude/desk/**)"],additionalDirectories:$dd}}' > "$T/oty/.claude/settings.local.json"
cp "$T/oty/.claude/settings.local.json" "$T/oty-before.json"
run --ledger "$T/oty.json" --settings "$T/oty/.claude/settings.local.json" add "$T/allow.json"
check "AC7: rules the user already holds are reported present, with no backup and no change" '[ $rc -eq 0 ] && [[ "$out" == *"present  allow Monitor  (yours"* ]] && [[ "$out" == *"present  allow ${MEM//-ot\//-oty/}  (yours"* ]] && [[ "$out" != *NEW* ]] && [[ "$out" != *backup* ]] && cmp -s "$T/oty/.claude/settings.local.json" "$T/oty-before.json" && [ "$(ls "$T"/oty/.claude/ | grep -c bak-desk)" = 0 ]'

# the desk folders: the state and install folders as additional directories with Read, Edit on the
# state folder, Read on the config files only, Edit on the config on ask, owner orchestrator-tools
OTS="$T/ot/.claude/settings.local.json"
ot_dirs(){ jq -e --argjson dd "$DESK_DIRS" '.permissions.additionalDirectories as $a | all($dd[]; . as $d | $a | index($d))' "$1" >/dev/null; }
ot_rules(){ jq -e --argjson da "$DESK_ALLOW" '(.permissions.allow as $a | all($da[]; . as $r | $a | index($r))) and (.permissions.ask | index("Edit(~/.config/desk/**)")) and (.permissions.ask | index("Edit(~/.claude/desk/**)"))' "$1" >/dev/null; }
# the credentials beside a config (any name) are reachable through no allow and no directory
ot_creds(){ jq -e '[.permissions.allow[], .permissions.additionalDirectories[]] | all(test("config/desk(/\\*\\*)?\\)?$") | not)' "$1" >/dev/null; }
ot_ledger(){ jq -e --argjson dd "$DESK_DIRS" '[.rules[] | select(.rows == ["orchestrator-tools"]) | .list + " " + .rule] as $r | ($r | index("ask Edit(~/.config/desk/**)")) and ($r | index("allow Edit(~/.desk-autopilot/**)")) and all($dd[]; ("additionalDirectories " + .) as $d | $r | index($d))' "$1" >/dev/null; }
check "DS-192 AC1: the plan grants the state and install folders as additional directories, with Read on them and the config files" 'ot_dirs "$OTS" && ot_rules "$OTS"'
check "  … and never the config folder itself, where credentials sit beside each config" 'ot_creds "$OTS" && ! grep -qF "\"$HOME/.config/desk\"" "$OTS"'
check "DS-192 AC2: Edit is allowed under the state folder and on ask under the config, both recorded" 'jq -e ".permissions.allow | index(\"Edit(~/.desk-autopilot/**)\")" "$OTS" >/dev/null && ! jq -e ".permissions.allow | index(\"Edit(~/.config/desk/**)\")" "$OTS" >/dev/null && ot_ledger "$T/ot.json"'
mkrepo otd; printf '.claude/settings.local.json\n' > "$T/otd/.gitignore"
run --ledger "$T/otd-ledger.json" --settings "$T/otd/.claude/settings.local.json" add "$T/allow.json"
jq --arg d "$HOME/.claude/desk" '.permissions.additionalDirectories = [.permissions.additionalDirectories[] | select(. != $d)] + ["/srv/mine", $d] | .permissions.allow += ["Read(/srv/mine/**)"]' "$T/otd/.claude/settings.local.json" > "$T/otd-tmp.json"
cp "$T/otd-tmp.json" "$T/otd/.claude/settings.local.json"
jq --arg d "$HOME/.claude/desk" '.rules = [.rules[] | select(.rule != $d)]' "$T/otd-ledger.json" > "$T/otd-tmp.json"; cp "$T/otd-tmp.json" "$T/otd-ledger.json"
run --ledger "$T/otd-ledger.json" --settings "$T/otd/.claude/settings.local.json" remove orchestrator-tools
check "DS-192 AC3: revoking orchestrator-tools removes the folders and rules setup added" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  additionalDirectories $HOME/.desk-autopilot"* ]] && [[ "$out" == *"REMOVED  ask   Edit(~/.config/desk/**)"* ]] && ! grep -qF -e "$HOME/.desk-autopilot" -e "~/.desk-autopilot" "$T/otd/.claude/settings.local.json" && ! grep -qF ".config/desk" "$T/otd/.claude/settings.local.json" && ! grep -qF "orchestrator-tools" "$T/otd-ledger.json"'
check "  … and one the user added themselves is kept and reported" '[[ "$out" == *"kept     additionalDirectories $HOME/.claude/desk  (yours"* ]] && jq -e --arg d "$HOME/.claude/desk" ".permissions.additionalDirectories == [\"/srv/mine\", \$d]" "$T/otd/.claude/settings.local.json" >/dev/null && grep -qF "Read(/srv/mine/**)" "$T/otd/.claude/settings.local.json"'
mkrepo otp; printf '.claude/settings.local.json\n' > "$T/otp/.gitignore"
jq -n --arg m "${MEM//-ot\//-otp/}" '{permissions:{allow:["Monitor","mcp__claude-in-chrome__*","ArtifactComments","ArtifactData",$m]}}' > "$T/otp/.claude/settings.local.json"
jq -n --arg m "${MEM//-ot\//-otp/}" '{rules:[["Monitor","mcp__claude-in-chrome__*","ArtifactComments","ArtifactData",$m][] | {list:"allow",rule:.,rows:["orchestrator-tools"],added:"2026-10-01"}]}' > "$T/otp.json"
run --ledger "$T/otp.json" --settings "$T/otp/.claude/settings.local.json" add "$T/allow.json"
check "DS-192 AC4: a repo set up before this change gets the desk folders on the next run, logged NEW" '[ $rc -eq 0 ] && ot_dirs "$T/otp/.claude/settings.local.json" && ot_rules "$T/otp/.claude/settings.local.json" && ot_ledger "$T/otp.json" && [[ "$out" == *"NEW      additionalDirectories $HOME/.desk-autopilot  (orchestrator-tools)"* ]] && [[ "$out" == *"NEW      ask   Edit(~/.config/desk/**)  (orchestrator-tools)"* ]] && [[ "$out" == *"NEW      allow Read(~/.claude/desk/**)  (orchestrator-tools)"* ]] && [[ "$out" == *"present  allow Monitor  (recorded"* ]]'

# the desk-jira create assignee ask: retired; the --route ask moves to jira-create
ASG='Bash(desk-jira create *assignee*)'; RTE='Bash(desk-jira create *--route*)'
mkrepo asg; printf '.claude/settings.local.json\n' > "$T/asg/.gitignore"
jq -n --arg a "$ASG" --arg r "$RTE" '{permissions:{allow:["Bash(desk-jira create *)"],ask:[$a,$r]}}' > "$T/asg/.claude/settings.local.json"
jq -n --arg a "$ASG" --arg r "$RTE" '{rules:[{list:"allow",rule:"Bash(desk-jira create *)",rows:["jira-create"],added:"2026-01-01"},{list:"ask",rule:$a,rows:["jira-create"],added:"2026-01-01"},{list:"ask",rule:$r,rows:["jira-assign-self"],added:"2026-01-01"}]}' > "$T/asg.json"
run --ledger "$T/asg.json" --settings "$T/asg/.claude/settings.local.json" retire
check "AC3: retire drops the assignee ask setup recorded, from the file and the ledger" '[ $rc -eq 0 ] && [[ "$out" == *"RETIRED  ask   $ASG  (desk-jira create assigns only you"* ]] && ! grep -qF "*assignee*" "$T/asg/.claude/settings.local.json" && ! grep -qF "*assignee*" "$T/asg.json"'
check "retire moves the --route ask from jira-assign-self to jira-create" '[[ "$out" == *"REOWNED  ask   $RTE  (jira-assign-self -> jira-create)"* ]] && jq -e --arg r "$RTE" ".rules[] | select(.rule == \$r and .rows == [\"jira-create\"])" "$T/asg.json" >/dev/null'
run --ledger "$T/asg.json" --settings "$T/asg/.claude/settings.local.json" remove jira-assign-self
check "revoking jira-assign-self then leaves the --route ask in place" '[ $rc -eq 0 ] && grep -qF -- "*--route*" "$T/asg/.claude/settings.local.json"'
mkrepo asc; printf '.claude/settings.local.json\n' > "$T/asc/.gitignore"
jq -n --arg a "$ASG" '{permissions:{allow:["Bash(desk-jira create *)"],ask:[$a]}}' > "$T/asc/.claude/settings.local.json"
jq -n --arg a "$ASG" '{rules:[{list:"allow",rule:"Bash(desk-jira create *)",rows:["jira-create"],added:"2026-01-01"},{list:"ask",rule:$a,rows:["jira-create"],added:"2026-01-01"}]}' > "$T/asc.json"
run --ledger "$T/asc.json" --settings "$T/asc/.claude/settings.local.json" retire
check "retiring the assignee ask where no --route ask was written puts one in its place" '[ $rc -eq 0 ] && [[ "$out" == *"REPLACED ask   $RTE  (in place of $ASG; jira-create)"* ]] && jq -e --arg r "$RTE" ".permissions.ask | index(\$r)" "$T/asc/.claude/settings.local.json" >/dev/null && jq -e --arg r "$RTE" ".rules[] | select(.rule == \$r and .rows == [\"jira-create\"])" "$T/asc.json" >/dev/null && ! grep -qF "*assignee*" "$T/asc/.claude/settings.local.json"'
run --ledger "$T/asc.json" --settings "$T/asc/.claude/settings.local.json" retire
check "  … and a second retire changes nothing" '[ $rc -eq 0 ] && [[ "$out" == "nothing to change" ]]'
mkrepo asu; printf '.claude/settings.local.json\n' > "$T/asu/.gitignore"
jq -n --arg a "$ASG" '{permissions:{ask:[$a]}}' > "$T/asu/.claude/settings.local.json"
printf '{"rules":[]}\n' > "$T/asu.json"
run --ledger "$T/asu.json" --settings "$T/asu/.claude/settings.local.json" retire
check "AC4: an assignee ask the user added is left in place and named as theirs" '[ $rc -eq 0 ] && [[ "$out" == *"retired  ask   $ASG  (yours, left alone"* ]] && [[ "$out" != *RETIRED* ]] && grep -qF "*assignee*" "$T/asu/.claude/settings.local.json"'
mkrepo asr; printf '.claude/settings.local.json\n' > "$T/asr/.gitignore"
printf '{"permissions":{"allow":["Bash(desk-jira create *)"]}}\n' > "$T/asr/.claude/settings.local.json"
jq -n --arg a "$ASG" '{rules:[],removed_guards:[{list:"ask",rule:$a,rows:["jira-assign-self"],guard_rows:["jira-create"],removed:"2026-01-01"}]}' > "$T/asr.json"
run --ledger "$T/asr.json" --settings "$T/asr/.claude/settings.local.json" retire
check "retire forgets an assignee guard setup removed, so a revoke never puts it back" '[ $rc -eq 0 ] && [[ "$out" == *"RETIRED  ask   $ASG  (guard record dropped"* ]] && ! grep -qF "*assignee*" "$T/asr.json"'
run --ledger "$T/asr.json" --settings "$T/asr/.claude/settings.local.json" remove jira-assign-self
check "  … and revoking jira-assign-self adds no assignee ask" '[ $rc -eq 0 ] && ! grep -qF "*assignee*" "$T/asr/.claude/settings.local.json"'
JC=$(grep -E '^\| `jira-create` \|' "$ROWS"); JA=$(grep -E '^\| `jira-assign-self` \|' "$ROWS")
out="$JC"
check "AC5: with jira-create yes the plan holds no assignee ask" '[[ "$JC" == *"Bash(desk-jira create *)"* ]] && [[ "$JC" != *"ask: Bash(desk-jira create *assignee*)"* ]] && [[ "$JA" != *"ask: "* ]] && [[ "$JA" != *"unguard: "* ]]'
check "AC6: with jira-create yes the plan still holds the --route ask" '[[ "$JC" == *"ask: Bash(desk-jira create *--route*)"* ]]'

# DS-136 automode: classifier entries per repo in the user settings, recorded in each repo's ledger
U="$T/am-user.json"; DEPLOY='Bash(gh workflow run production-deploy*)'
ENV_PN='Trusted repo: bigbenjoman/pr-ninja and its Vercel previews'
jq -n --arg d "$DEPLOY" --arg e "$ENV_PN" '{permissions:{ask:[$d]},autoMode:{environment:[$e,"Ben works on a Mac"],allow:["$defaults","Routine dev work in the user'"'"'s own repos and worktrees"]}}' > "$U"
cat > "$T/am-pn.json" <<'J'
{"repo":"bigbenjoman/pr-ninja","granted":["pr-merge-green","pr-ready"],"merge":"--squash","migrate":"pnpm prisma migrate deploy","scope_environment":["Trusted repo: bigbenjoman/pr-ninja and its Vercel previews"]}
J
cat > "$T/am-vp.json" <<'J'
{"repo":"bigbenjoman/voicepa","granted":["pr-merge-green"],"merge":"--merge","migrate":null}
J
am(){ run --ledger "$T/am-$1-ledger.json" --user-settings "$U" "${@:2}"; }
allow_for(){ jq -r --arg p "In $1 only: " '.autoMode.allow[] | select(startswith($p))' "$U"; }
am pn automode "$T/am-pn.json"
pn_merge=$(allow_for bigbenjoman/pr-ninja | grep -F 'gh pr merge <n> --squash --match-head-commit <sha>')
check "DS-136 AC1: pr-merge-green yes writes a pinned merge entry naming the repo, merge driver included" '[ $rc -eq 0 ] && [[ "$pn_merge" == *"merge-driver.sh"* ]] && [[ "$pn_merge" == *"gh pr ready <n>"* ]] && jq -e ".automode[] | select(.repo == \"bigbenjoman/pr-ninja\" and .kind == \"merge\" and .rows == [\"pr-merge-green\"])" "$T/am-pn-ledger.json" >/dev/null'
check "DS-136 AC1: the user's own allow entries and \$defaults are kept" 'jq -e ".autoMode.allow | index(\"\$defaults\") and index(\"Routine dev work in the user'"'"'s own repos and worktrees\")" "$U" >/dev/null && ls "$T"/am-user.json.bak-desk-* >/dev/null 2>&1'
pn_mig=$(allow_for bigbenjoman/pr-ninja | grep -F 'pnpm prisma migrate deploy')
check "DS-136 AC2: a §4 migration runner writes a local/per-ticket migration entry naming the repo" '[[ "$pn_mig" == *"local database or a per-ticket database"* ]] && jq -e ".automode[] | select(.kind == \"migrate\" and .rows == [\"db-migrate\"])" "$T/am-pn-ledger.json" >/dev/null'
am vp automode "$T/am-vp.json"
check "  … a repo with no migration runner gets no migration entry" '[ $rc -eq 0 ] && [ "$(allow_for bigbenjoman/voicepa | grep -c .)" = 1 ] && ! allow_for bigbenjoman/voicepa | grep -q migrations'
cp "$U" "$T/am-before.json"
am pn automode "$T/am-pn.json"
check "  … a second run reports present and writes nothing" '[ $rc -eq 0 ] && [[ "$out" == *"present  autoMode.allow [bigbenjoman/pr-ninja] merge  (recorded"* ]] && [[ "$out" != *NEW* ]] && [[ "$out" != *backup* ]] && cmp -s "$U" "$T/am-before.json"'
am pn --settings "$T/am-none.json" remove pr-merge-green
check "DS-136 AC3: revoking pr-merge-green removes this repo's merge entry, not another repo's" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  autoMode.allow [bigbenjoman/pr-ninja] merge"* ]] && ! allow_for bigbenjoman/pr-ninja | grep -q "gh pr merge" && allow_for bigbenjoman/pr-ninja | grep -q "prisma migrate" && allow_for bigbenjoman/voicepa | grep -q "gh pr merge <n> --merge" && ! jq -e ".automode[] | select(.kind == \"merge\")" "$T/am-pn-ledger.json" >/dev/null'
jq '.migrate = null' "$T/am-pn.json" > "$T/am-pn2.json"
am pn automode "$T/am-pn2.json"
check "  … and a plan whose migration runner went drops that entry" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  autoMode.allow [bigbenjoman/pr-ninja] migrate"* ]] && ! allow_for bigbenjoman/pr-ninja | grep -q migrations && ! jq -e ".automode[] | select(.kind == \"migrate\")" "$T/am-pn-ledger.json" >/dev/null'
check "DS-136 AC4: the PR Ninja environment entry is scoped to bigbenjoman/pr-ninja, others untouched" 'jq -e --arg e "In bigbenjoman/pr-ninja only: $ENV_PN" ".autoMode.environment | index(\$e)" "$U" >/dev/null && jq -e ".autoMode.environment | index(\"Ben works on a Mac\")" "$U" >/dev/null && [ "$(jq ".autoMode.environment | length" "$U")" = 2 ]'
am pn automode "$T/am-pn.json"
check "  … and stays scoped once on a re-run" '[[ "$out" == *"scoped   autoMode.environment  (already names bigbenjoman/pr-ninja)"* ]] && [ "$(jq "[.autoMode.environment[] | select(startswith(\"In bigbenjoman/pr-ninja only: In \"))] | length" "$U")" = 0 ]'
check "DS-136 AC5: no entry allows a production deploy, and the production-deploy ask is still there" '! jq -r ".autoMode.allow[]" "$U" | grep -i "production" | grep -vqi "not covered" && jq -e --arg d "$DEPLOY" ".permissions.ask == [\$d]" "$U" >/dev/null'
jq '.autoMode.allow += ["In bigbenjoman/voicepa only: a rule Ben wrote himself"]' "$U" > "$T/am-tmp.json"; cp "$T/am-tmp.json" "$U"
VP_MERGE=$(allow_for bigbenjoman/voicepa | grep -F 'gh pr merge')
run --ledger "$T/am-vp2-ledger.json" --user-settings "$U" automode "$T/am-vp.json"
check "DS-136 AC6: an entry setup did not record is reported as yours and never recorded" '[ $rc -eq 0 ] && [[ "$out" == *"(yours: already there"* ]] && [[ "$out" != *NEW* ]] && ! grep -qs "voicepa" "$T/am-vp2-ledger.json"'
run --ledger "$T/am-vp2-ledger.json" --user-settings "$U" --settings "$T/am-none.json" remove --all
check "  … and a remove leaves it, and the user's own entry, in place" '[ $rc -eq 0 ] && jq -e --arg m "$VP_MERGE" ".autoMode.allow | index(\$m)" "$U" >/dev/null && allow_for bigbenjoman/voicepa | grep -q "a rule Ben wrote himself"'
printf '{"autoMode": {' > "$T/am-bad.json"; cp "$T/am-bad.json" "$T/am-bad-before.json"
run --ledger "$T/am-bad-ledger.json" --user-settings "$T/am-bad.json" automode "$T/am-pn.json"
check "DS-136 AC7: an unreadable user settings file: exit 2, says so, nothing written" '[ $rc -eq 2 ] && [[ "$out" == *"am-bad.json could not be read"* ]] && cmp -s "$T/am-bad.json" "$T/am-bad-before.json" && [ ! -e "$T/am-bad-ledger.json" ] && ! ls "$T"/am-bad.json.bak-desk-* >/dev/null 2>&1'
F="$T/am-fresh.json"
run --ledger "$T/am-fresh-ledger.json" --user-settings "$F" automode "$T/am-vp.json"
check "a fresh autoMode.allow starts with \$defaults" '[ $rc -eq 0 ] && [ "$(jq -r ".autoMode.allow[0]" "$F")" = "\$defaults" ]'
run --ledger "$T/am-fresh-ledger.json" --user-settings "$F" --settings "$T/am-none.json" remove pr-merge-green
check "  … and revoking its only entry drops the block setup created" '[ $rc -eq 0 ] && [ "$(jq -c . "$F")" = "{}" ]'
SF="$T/am-same.json"; printf '{"permissions":{"deny":["Bash(rm -rf *)"]}}\n' > "$SF"
run --ledger "$T/am-same-ledger.json" --settings "$SF" --user-settings "$SF" automode "$T/am-vp.json"
run --ledger "$T/am-same-ledger.json" --settings "$SF" --user-settings "$SF" remove pr-merge-green
check "remove with --settings and --user-settings on one file keeps the revoke" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  autoMode.allow"* ]] && ! grep -q "gh pr merge" "$SF" && grep -qF "rm -rf" "$SF"'
# #1434: accept-review-gaps yes writes the gap-acceptance entry for its repo, and revoking it drops it
AG="$T/am-ag.json"
printf '{"repo":"bigbenjoman/accepts","granted":["accept-review-gaps"],"merge":null,"migrate":null}\n' > "$T/am-ag-plan.json"
run --ledger "$T/am-ag-ledger.json" --user-settings "$AG" automode "$T/am-ag-plan.json"
AG_E=$(jq -r '.autoMode.allow[] | select(startswith("In bigbenjoman/accepts only: "))' "$AG")
check "#1434 accept-review-gaps yes writes a comment entry naming the repo, the row and what is not covered" '[ $rc -eq 0 ] && [[ "$AG_E" == *"gh pr comment <n> --repo bigbenjoman/accepts"* ]] && [[ "$AG_E" == *"accept-review-gaps"* ]] && [[ "$AG_E" == *"Approving a pull request"*"not covered"* ]] && jq -e ".automode[] | select(.kind == \"accept-gaps\" and .rows == [\"accept-review-gaps\"])" "$T/am-ag-ledger.json" >/dev/null'
printf '{"repo":"bigbenjoman/accepts","granted":["pr-ready"],"merge":null,"migrate":null}\n' > "$T/am-ag-plan2.json"
run --ledger "$T/am-ag-ledger2.json" --user-settings "$T/am-ag2.json" automode "$T/am-ag-plan2.json"
check "  … and without the row, no entry" '[ $rc -eq 0 ] && ! grep -qs "gh pr comment" "$T/am-ag2.json"'
run --ledger "$T/am-ag-ledger.json" --user-settings "$AG" --settings "$T/am-none.json" remove accept-review-gaps
check "  … and revoking the row removes it" '[ $rc -eq 0 ] && [[ "$out" == *"REMOVED  autoMode.allow [bigbenjoman/accepts] accept-gaps"* ]] && ! grep -q "gh pr comment" "$AG"'
mkrepo amr; printf '.claude/settings.local.json\n' > "$T/amr/.gitignore"
run --ledger "$T/amr-ledger.json" --settings "$T/amr/.claude/settings.local.json" add "$T/allow.json"
BADU="$T/am-badu.json"; printf '{}\n' > "$BADU"
run --ledger "$T/amr-ledger.json" --user-settings "$BADU" automode "$T/am-vp.json"
printf '{"autoMode": {' > "$BADU"
run --ledger "$T/amr-ledger.json" --user-settings "$BADU" --settings "$T/amr/.claude/settings.local.json" remove pr-merge-green pr-ready
check "an unreadable user settings file in remove: named as failed, exit 1, permission rules still revoked" '[ $rc -eq 1 ] && [[ "$out" == *"FAILED   autoMode.allow [bigbenjoman/voicepa] merge"* ]] && [[ "$out" == *"REMOVED  allow Bash(gh pr ready *)"* ]] && ! grep -q "gh pr ready" "$T/amr/.claude/settings.local.json" && jq -e ".automode[] | select(.kind == \"merge\")" "$T/amr-ledger.json" >/dev/null'

# orchestrator sweep: with more than one configured repo, each repo's pinned merge with its own merge
# method, desk's reinstall, needs-you and intake, and the issue and tracker commands per repo
CR="$HOME/.config/desk/repos"; SRC=/src/desk-skills
cfg(){ # <slug> <owner/name> <merge method> <pr-merge-green cell> [<§3 key> <cell>]...
  local slug=$1 repo=$2 method=$3 green=$4; shift 4; mkdir -p "$CR/$slug"
  { printf '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `%s` (`owner/name`) |\n\n' "$repo"
    printf '## 3. Permissions\n\n### Round\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n'
    printf '| `pr-merge-green` | merge | `yes` | %s |\n' "$green"
    while [ $# -gt 1 ]; do printf '| `%s` | x | `ask` | %s |\n' "$1" "$2"; shift 2; done
    printf '\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Merge method | `%s` (`squash`, `merge` or `rebase`) |\n' "$method"
  } > "$CR/$slug/config.md"
}
cfg acme__web acme/web squash '`yes`' gh-issue-create '`ask` (`yes` once filed)'
cfg acme__api acme/api merge '`yes`' gh-issue-create '`yes`' gh-issue-comment '`yes`' read-own-work '`yes`' read-others '`yes`' jira-comment '`yes`'
cfg acme__ops acme/ops Rebase '`yes` (no approval wait)' pr-auto-merge '`yes`'
cfg acme__off acme/off merge '`ask`'
mkdir -p "$HOME/.claude/desk"; printf '%s\n' "$SRC" > "$HOME/.claude/desk/source-checkout"
ln -s "$S/../desk/bin" "$HOME/.claude/desk/bin"  # the configs are read through desk-env.mjs
mkrepo sw; printf '.claude/settings.local.json\n' > "$T/sw/.gitignore"; SW="$T/sw/.claude/settings.local.json"
printf '{"add":[]}\n' > "$T/empty.json"
run --ledger "$T/sw.json" --settings "$SW" add "$T/empty.json"
merges=$(jq -r '.permissions.allow[] | select(startswith("Bash(gh pr merge"))' "$SW")
check "a repo's cross-repo merge rule takes its own merge method, never another's, whatever its case" '[ $rc -eq 0 ] && [[ "$merges" == *"--repo acme/api --merge --match-head-commit *)"* ]] && [[ "$merges" == *"--repo acme/ops --rebase --match-head-commit *)"* ]] && [[ "$merges" == *"--repo acme/web --squash --match-head-commit *)"* ]] && [ "$(printf "%s\n" "$merges" | grep -c .)" = 3 ]'
check "  … none for a repo whose pr-merge-green is not yes" '! grep -q -- "--repo acme/off" "$SW"'
check "  … every one pinned, with the pin guards beside them" '! printf "%s\n" "$merges" | grep -v -- "--match-head-commit \*)$" && jq -e ".permissions.ask | index(\"Bash(gh pr merge *--auto*)\") and index(\"Bash(gh pr merge *--match-head-commit=*)\") and index(\"Bash(gh pr merge *--repo*--repo*)\")" "$SW" >/dev/null'
check "a row that says yes only in a note grants nothing" '! grep -q "gh issue create --repo acme/web" "$SW" && grep -qF "Bash(gh issue create --repo acme/api *)" "$SW"'
# Claude Code's matching, as permission-rows.md's syntax table states it: deny, then ask, then allow;
# * is any text; a trailing " *" that is the rule's only wildcard also matches the bare command.
verdicts(){ python3 -c '
import json, re, sys
perm = json.load(open(sys.argv[1]))["permissions"]
def hit(rule, cmd):
    if not rule.startswith("Bash("):
        return False
    p = rule[5:-1]
    rx = re.escape(p[:-2]) + "( .*)?" if p.endswith(" *") and p.count("*") == 1 else re.escape(p).replace(r"\*", ".*")
    return re.fullmatch(rx, cmd, re.S) is not None
for cmd in sys.stdin.read().splitlines():
    print(next((l for l in ("deny", "ask", "allow") if any(hit(r, cmd) for r in perm.get(l, []))), "prompt") + "\t" + cmd)
' "$1"; }
out=$(verdicts "$SW" <<E | grep -v '^allow'
gh pr merge 41 --repo acme/api --merge --match-head-commit 0a1b2c3d
gh pr merge 7 --repo acme/ops --rebase --match-head-commit 0a1b2c3d
gh pr merge 9 --repo acme/web --squash --match-head-commit 0a1b2c3d
git -C $SRC branch --show-current
git -C $SRC status --short
git -C $SRC fetch -q
git -C $SRC log --oneline HEAD..origin/main
git -C $SRC pull --ff-only
$SRC/install.sh </dev/null
node ~/.claude/desk/bin/needs-you.mjs list
node ~/.claude/desk/bin/needs-you.mjs left api
node ~/.claude/desk/bin/needs-you.mjs record api ABC-12 resume "go ahead"
node ~/.claude/desk/bin/needs-you.mjs ask api "rotate the key"
node ~/.claude/desk/bin/needs-you.mjs ask-status api 3
node ~/.claude/desk/bin/intake.mjs run --force
node ~/.claude/desk/bin/intake.mjs admit ABC-12 --session
DESK_REPO_OVERRIDE=acme/api node ~/.claude/desk/bin/intake.mjs admit ABC-12 --by ben
gh issue create --repo acme/api --title Follow-up --body-file /tmp/f.md
gh issue comment 12 --repo acme/api --body-file /tmp/c.md
DESK_REPO_OVERRIDE=acme/api desk-jira search project=ABC
DESK_REPO_OVERRIDE=acme/api desk-jira get ABC-12
DESK_REPO_OVERRIDE=acme/api desk-jira comment ABC-12 /tmp/c.md
E
)
check "every routine command of an orchestrator sweep matches a written allow rule, so none prompts" '[ -z "$out" ]'
out=$(verdicts "$SW" <<E | grep -v '^ask\|^prompt'
gh pr merge 41 --repo acme/api --merge
gh pr merge 41 --repo acme/api --squash --match-head-commit 0a1b2c3d
gh pr merge 41 --repo acme/off --merge --match-head-commit 0a1b2c3d
gh pr merge 41 --repo acme/api --merge --match-head-commit 0a1b2c3d --repo acme/off
gh pr merge 41 --repo acme/api --merge --match-head-commit 0a1b2c3d -R acme/off
gh pr merge 41 --repo acme/api --merge --match-head-commit 0a1b2c3d --auto
gh pr merge 41 --repo acme/api --merge --match-head-commit=0a1b2c3d
gh pr merge https://github.com/acme/off/pull/5 --repo acme/api --merge --match-head-commit 0a1b2c3d
gh issue comment https://github.com/acme/off/issues/5 --repo acme/api --body-file /tmp/c.md
gh issue create --repo acme/web --title x
gh issue create --repo acme/api --title x --repo acme/off
DESK_REPO_OVERRIDE=acme/web desk-jira comment ABC-1 /tmp/c.md
desk-jira comment ABC-1 /tmp/c.md
git -C $SRC pull
git -C $SRC push
git -C /elsewhere pull --ff-only
$SRC/install.sh --any-branch
node ~/.claude/desk/bin/needs-you.mjs prune
E
)
check "  … while an unpinned merge, another method, an ungranted repo, a second repo, a URL and anything else still prompt" '[ -z "$out" ]'
# this repo's pr-auto-merge unguards *--auto*; a swept repo whose own pr-auto-merge is not yes keeps --auto prompting
mkrepo sa; printf '.claude/settings.local.json\n' > "$T/sa/.gitignore"; SA="$T/sa/.claude/settings.local.json"
cat > "$T/auto.json" <<'J'
{"add":[{"list":"allow","rule":"Bash(gh pr merge * --auto --squash --match-head-commit *)","rows":["pr-auto-merge","pr-merge-green"]}],"remove_guards":[{"list":"ask","rule":"Bash(gh pr merge *--auto*)","rows":["pr-auto-merge"]}]}
J
run --ledger "$T/sa.json" --settings "$SA" add "$T/empty.json"
run --ledger "$T/sa.json" --settings "$SA" add "$T/auto.json"
out=$(verdicts "$SA" <<E | grep -v '^ask'
gh pr merge 41 --repo acme/api --merge --match-head-commit 0a1b2c3d --auto
gh pr merge 41 --auto --repo acme/api --merge --match-head-commit 0a1b2c3d
gh pr merge 9 --repo acme/web --squash --match-head-commit 0a1b2c3d --auto
E
)
check "with this repo's *--auto* guard removed, --auto on a swept repo whose pr-auto-merge is not yes still prompts" '! jq -e ".permissions.ask | index(\"Bash(gh pr merge *--auto*)\")" "$SA" >/dev/null && [ -z "$out" ]'
check "  … and a swept repo that grants pr-auto-merge gets no such ask" '! grep -qF -- "--repo acme/ops*--auto" "$SA" && grep -qF -- "--repo acme/api*--auto*" "$SA"'
out=$(jq -r --arg src "$SRC" '[.rules[] | select(.rule | test("--repo acme/|needs-you|intake|install.sh|desk-jira") or contains($src))] | (length > 20) and (map(.rows == ["orchestrator-sweep"]) | all)' "$T/sw.json")
check "each sweep rule is recorded under orchestrator-sweep" '[ "$out" = true ]'
run --ledger "$T/sw.json" list --markdown
check "  … and the §3c table lists them under that row" '[[ "$out" == *"| \`Bash(gh pr merge * --repo acme/api --merge --match-head-commit *)\` | allow | \`orchestrator-sweep\` |"* ]] && [[ "$out" == *"| \`Bash(git -C $SRC pull --ff-only)\` | allow | \`orchestrator-sweep\` |"* ]]'
cfg acme__api acme/api merge '`no`'
run --ledger "$T/sw.json" --settings "$SW" add "$T/empty.json"
check "a repo whose pr-merge-green is revoked loses its cross-repo merge on the next add, and only that" '[ $rc -eq 0 ] && [[ "$out" == *"DROPPED  allow Bash(gh pr merge * --repo acme/api --merge --match-head-commit *)"* ]] && ! grep -q -- "--repo acme/api" "$SW" && ! grep -q -- "--repo acme/api" "$T/sw.json" && grep -qF -- "--repo acme/ops --rebase" "$SW"'
cat > "$T/green.json" <<'J'
{"add":[{"list":"allow","rule":"Bash(gh pr merge * --squash --match-head-commit *)","rows":["pr-merge-green"]},{"list":"ask","rule":"Bash(gh pr merge *--auto*)","rows":["pr-merge-green"]}]}
J
run --ledger "$T/sw.json" --settings "$SW" add "$T/green.json"
run --ledger "$T/sw.json" --settings "$SW" remove orchestrator-sweep
check "revoking orchestrator-sweep removes every sweep rule" '[ $rc -eq 0 ] && ! grep -qE -- "--repo acme/|needs-you|intake|install.sh|desk-jira" "$SW" && ! grep -qF -- "$SRC" "$SW" && ! grep -q orchestrator-sweep "$T/sw.json" && grep -q "Monitor" "$SW"'
check "  … but keeps a guard this repo's own merge rule still needs" 'jq -e ".permissions.ask | index(\"Bash(gh pr merge *--auto*)\")" "$SW" >/dev/null && jq -e ".rules[] | select(.rule == \"Bash(gh pr merge *--auto*)\" and .rows == [\"pr-merge-green\"])" "$T/sw.json" >/dev/null && ! jq -e ".permissions.ask | index(\"Bash(gh pr merge *--repo*--repo*)\")" "$SW" >/dev/null'
chmod 000 "$CR/acme__ops/config.md"
run --ledger "$T/sa.json" --settings "$SA" add "$T/empty.json"
check "a config desk-env cannot read is named, and its repo gets no sweep rules" '[ $rc -eq 0 ] && [[ "$out" == *"unread   $CR/acme__ops/config.md"* ]] && [[ "$out" == *"DROPPED  allow Bash(gh pr merge * --repo acme/ops --rebase"* ]] && ! grep -q -- "acme/ops" "$SA"'
chmod 644 "$CR/acme__ops/config.md"
# A rollback can make current a release from before desk-env-cli.mjs; the sweep then reads each
# repo's config through desk-env.mjs, the command line there, rather than naming every config unread.
rm "$HOME/.claude/desk/bin"; mkdir -p "$HOME/.claude/desk/bin"; ln -s "$S/../desk/bin/desk-env.mjs" "$HOME/.claude/desk/bin/desk-env.mjs"
mkrepo rb; printf '.claude/settings.local.json\n' > "$T/rb/.gitignore"; RB="$T/rb/.claude/settings.local.json"
run --ledger "$T/rb.json" --settings "$RB" add "$T/empty.json"
check "DS-1305: with only desk-env.mjs in the release, the sweep still reads each repo's config" '[ $rc -eq 0 ] && [[ "$out" != *unread* ]] && grep -qF -- "--repo acme/ops --rebase --match-head-commit" "$RB"'
rm -rf "$CR"

echo; echo "$PASS passed, $FAIL failed"; [ $FAIL = 0 ]
