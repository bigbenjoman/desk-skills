#!/usr/bin/env bash
# suite: worker location (config §3b row, the batch plan's workers line, desk-setup's question)
# layer: L2
# plan-batch on fixture triage records under three configs: no Worker location row, `cloud`, and a
# typo. At cloud, each ticket is placed in the cloud or locally with its reason, and the queue records
# it. Scratch HOME, state and queue only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-worker-loc.XXXXXX")"; mkdir -p "$T/home" "$T/state/triage"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_JIRA_NAME AUTOPILOT_WRITE_QUEUE AUTOPILOT_BUDGET_USD
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     rc=${rc:-} out: ${out:-}"; fi; }
trap 'rm -rf "$T"' EXIT

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
# A fake claude whose --help lists --environment (DS-1480), or none with FAKE_CLAUDE=old.
mkdir -p "$T/bin"
printf '#!/bin/sh\n[ "$1" = --help ] || exit 1\necho "Options:"\n[ "${FAKE_CLAUDE:-}" = old ] || echo "  --environment <environment_id>  Create a cloud session in this environment"\n' > "$T/bin/claude"
chmod +x "$T/bin/claude"; export PATH="$T/bin:$PATH"; unset FAKE_CLAUDE
# config [<Worker location value>] [<Cloud environment value>]: no value leaves the row out. At cloud the
# environment (`cloud local=<n>%` too) defaults to one with an id of its own (DS-1480); `-` leaves that row out.
config(){ local row="" env="${2:-widgets (env_01Widgets)}"; [ -n "${1:-}" ] && row="| Worker location | \`local\` | \`$1\` |"
  case "${1:-}" in cloud|'cloud '*) [ "$env" != - ] && row="$row
| Cloud environment | \`none\` | \`$env\` |" ;; esac
  cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 1. Who you are
| Field | Value |
|---|---|
| GitHub handle | \`me\` |
| Jira display name | \`Me\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
$row

## 4. Tracker, tools and team
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Ticket key pattern | \`KAN-[0-9]+\` |
| Local database | \`none\` |
EOF
}
export DESK_CONFIG="$T/config.md" DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json"
cd "$T/repo" || exit 1
printf '{"ticket": "KAN-1", "type": "Task", "lane": "A", "size": "S", "summary": "s", "branch": "feat/KAN-1", "change_kind": "surface", "files_in_scope": ["a.js"], "unknowns": [], "blockers": []}\n' \
  > "$T/state/triage/KAN-1.json"
plan(){ node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-1 2>&1); rc=$?; }

config; plan
check "AC1 with no Worker location row, the plan says workers run locally"  '[ "$rc" = 0 ] && echo "$out" | grep -qx "workers: local"'
check "AC1 and does not mention cloud"                                       '! echo "$out" | grep -qi cloud'
check "AC1 desk-env reads the unset row as local"                           '[ "$(node --input-type=module -e "import { workerLocation } from \"$B/desk-env.mjs\"; console.log(workerLocation())")" = local ]'

config cloud; plan
check "AC2 at cloud, the ticket is still admitted to run"                   '[ "$rc" = 0 ] && echo "$out" | grep -q "^KAN-1  lane A  size S  ADMIT$"'
check "DS-124 AC3 a record from before needs_local runs locally, and says why" 'echo "$out" | grep -q "^  runs: local — its triage record does not say whether it needs this computer"'

# KAN-2 needs nothing on this computer; KAN-3 renders, so its screenshots need the browser lock.
printf '{"ticket": "KAN-2", "type": "Task", "lane": "A", "size": "S", "summary": "s", "branch": "feat/KAN-2", "change_kind": "surface", "files_in_scope": ["b.js"], "unknowns": [], "blockers": [], "renders": false, "needs_db": false, "needs_local": null}\n' \
  > "$T/state/triage/KAN-2.json"
printf '{"ticket": "KAN-3", "type": "Task", "lane": "A", "size": "S", "summary": "s", "branch": "feat/KAN-3", "change_kind": "surface", "files_in_scope": ["c.js"], "unknowns": [], "blockers": [], "renders": true, "needs_db": false, "needs_local": null}\n' \
  > "$T/state/triage/KAN-3.json"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" KAN-1 KAN-2 KAN-3 2>&1); rc=$?
check "DS-124 AC1 the plan states the location before any worker starts"   '[ "$rc" = 0 ] && echo "$out" | grep -q "^workers: cloud — 1 of 3 admitted ticket(s) can run in a cloud session, placed when each starts; the rest local"'
check "DS-124 AC1 and the per-worker budget"                                'echo "$out" | grep -q "^budget: \$25 per local worker (config §3b \"Autopilot per-worker budget (USD)\"); a cloud session takes no budget"'
check "DS-124 AC3 a ticket that needs nothing here runs in the cloud"       'echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: cloud"'
check "DS-124 AC3 one that renders runs locally, and the plan says why"     'echo "$out" | grep -A3 "^KAN-3 " | grep -q "^  runs: local — it renders, and cloud environment widgets provides no browser (config §3b \"Cloud environment\")$"'
# issue-1587: admission records only whether a ticket can run in the cloud; the pass places it when it starts.
check "DS-124 AC2 issue-1587 AC1 the queue marks the cloud ticket cloud-able, and only it, placing none yet" '[ "$(node -e "const q = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")); console.log([\"KAN-1\", \"KAN-2\", \"KAN-3\"].map((k) => \`\${q.tickets[k].cloud_ok ?? \"\"}/\${q.tickets[k].location ?? \"\"}\`).join())" "$DESK_QUEUE")" = "/,true/,/" ]'
check "DS-124 AC1 a malformed budget refuses the plan at cloud"             'out=$(AUTOPILOT_BUDGET_USD="25 USD" node "$B/plan-batch.mjs" KAN-2 2>&1); [ $? != 0 ] && echo "$out" | grep -q "per-worker budget"'

# DS-1480: a cloud session runs only in the repo's own environment, named by its id.
config cloud -; node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC2 with no Cloud environment row, a ticket that needs nothing here stays local, saying the repo has no environment of its own" \
  '[ "$rc" = 0 ] && echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: local — the repo has no cloud environment of its own: config §3b \"Cloud environment\" names no environment id" && [ "$(node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets[\"KAN-2\"].cloud_ok ? \"cloud\" : \"local\")" "$DESK_QUEUE")" = local ]'
config cloud widgets; node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC2 so does one whose row names an environment but no id"     '[ "$rc" = 0 ] && echo "$out" | grep -A3 "^KAN-2 " | grep -q "^  runs: local — the repo has no cloud environment of its own"'
config cloud; node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(FAKE_CLAUDE=old node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC5 a CLI whose --help lists no --environment keeps it local, saying the CLI cannot name an environment" \
  '[ "$rc" = 0 ] && echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: local — the installed Claude Code CLI cannot name an environment: \`claude --help\` lists no --environment"'
mkdir -p "$T/home/.config/desk/repos/acme__api"
printf '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/api` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Worker location | `local` | `%s` |\n| Cloud environment | `none` | `api (env_01Widgets)` |\n' cloud > "$T/home/.config/desk/repos/acme__api/config.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC3 two repos at cloud naming one environment id refuse the plan, naming both repos and the id" \
  '[ "$rc" != 0 ] && echo "$out" | grep -q "acme/widgets and acme/api both name environment env_01Widgets"'
printf '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/api` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Worker location | `local` | `%s` |\n| Cloud environment | `none` | `api (env_01ApiOther, env_01Widgets)` |\n' cloud > "$T/home/.config/desk/repos/acme__api/config.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "a repo at cloud whose row lists this repo's id among its per-login ids refuses the plan too" \
  '[ "$rc" != 0 ] && echo "$out" | grep -q "acme/widgets and acme/api both name environment env_01Widgets"'
printf '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/api` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Worker location | `local` | `%s` |\n| Cloud environment | `none` | `api (env_01Widgets)` |\n' local > "$T/home/.config/desk/repos/acme__api/config.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC3 a repo at local naming the same id does not"               '[ "$rc" = 0 ] && echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: cloud"'
rm -rf "$T/home/.config/desk/repos/acme__api"
# This repo's own config, its GitHub repo spelled in another case, is this repo, not a second one sharing the id.
mkdir -p "$T/home/.config/desk/repos/acme__widgets"
printf '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `Acme/Widgets` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Worker location | `local` | `cloud` |\n| Cloud environment | `none` | `widgets (env_01Widgets)` |\n' > "$T/home/.config/desk/repos/acme__widgets/config.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-1480 AC3 this repo's own config in another case is not read as a second repo naming its id" '[ "$rc" = 0 ] && echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: cloud"'
rm -rf "$T/home/.config/desk/repos/acme__widgets"

# DS-450: with the effort lever on, the ticket that would run in the cloud stays local, and the queue agrees.
config cloud
{ cat "$T/config.md"; printf '\n## 3b. Levers\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `effort` |\n'; } > "$T/config-lever.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-lever.md" AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-450 AC1 the plan puts no ticket in the cloud with the effort lever on" '[ "$rc" = 0 ] && echo "$out" | grep -q "^workers: cloud — 0 of 1 admitted"'
check "DS-450 AC1 and says why on its runs line"                            'echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: local — the effort lever is on, and a cloud session cannot be given an effort"'
check "DS-450 AC1 and the queue runs it here"                               '[ "$(node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets[\"KAN-2\"].cloud_ok ? \"cloud\" : \"local\")" "$DESK_QUEUE")" = local ]'
# A ticket already in the queue is planned on its pin, not the row: pinned without the effort
# lever, it is planned as with the lever off, and goes to the cloud.
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; node "$B/queue.mjs" add KAN-2 Task A >/dev/null
node "$B/queue.mjs" set KAN-2 'levers={"set":[],"at":"2026-11-14T00:00:00Z"}' >/dev/null
out=$(DESK_CONFIG="$T/config-lever.md" node "$B/plan-batch.mjs" KAN-2 2>&1); rc=$?
check "DS-639 AC5 with the row reading effort, a ticket pinned without it is planned as with the lever off" \
  '[ "$rc" = 0 ] && echo "$out" | grep -q "^workers: cloud — 1 of 1 admitted" && echo "$out" | grep -A3 "^KAN-2 " | grep -qx "  runs: cloud"'

# #876: a ticket admitted mid-batch (queue.mjs admit, as intake and /desk-admit add one) is placed as
# plan-batch places one it seeds.
# Where it can run: cloud where the admit marks it cloud-able (issue-1587: the pass places it when it starts).
loc(){ node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets[process.argv[2]]?.cloud_ok ? \"cloud\" : \"local\")" "$DESK_QUEUE" "$1"; }
config cloud
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/queue.mjs" admit KAN-2 2>&1); rc=$?
check "#876 at cloud, a ticket admitted mid-batch that needs nothing here runs in the cloud" '[ "$rc" = 0 ] && [ "$(loc KAN-2)" = cloud ]'
check "#876 and the admit says so"                                           'echo "$out" | grep -q "; runs: cloud$"'
out=$(node "$B/queue.mjs" admit KAN-3 2>&1); rc=$?
check "#876 one admitted mid-batch that renders runs locally, and the admit says why" '[ "$rc" = 0 ] && [ "$(loc KAN-3)" = local ] && echo "$out" | grep -q "; runs: local — it renders, and cloud environment widgets provides no browser (config §3b \"Cloud environment\")$"'
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-lever.md" node "$B/queue.mjs" admit KAN-2 2>&1); rc=$?
check "#876 with the effort lever on, a mid-batch admit stays local"         '[ "$rc" = 0 ] && [ "$(loc KAN-2)" = local ] && echo "$out" | grep -q "runs: local — the effort lever is on"'
node "$B/queue.mjs" init "t$RANDOM" >/dev/null
node -e 'const f = process.argv[1], fs = require("fs"); const q = JSON.parse(fs.readFileSync(f, "utf8")); Object.assign(q, { feature: true, spine: "KAN-9", owners: { "AC1": "KAN-2" } }); fs.writeFileSync(f, JSON.stringify(q))' "$DESK_QUEUE"
out=$(node "$B/queue.mjs" admit KAN-2 2>&1); rc=$?
check "#876 in a feature batch, a child admitted mid-batch that owns specs stays local, and says why" '[ "$rc" = 0 ] && [ "$(loc KAN-2)" = local ] && echo "$out" | grep -q "runs: local — it owns acceptance specs"'
config local
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/queue.mjs" admit KAN-2 2>&1); rc=$?
check "#876 at local, a mid-batch admit runs locally and says nothing of where" '[ "$rc" = 0 ] && [ "$(loc KAN-2)" = local ] && ! echo "$out" | grep -q "runs:"'

# DS-1456: `cloud local=<n>%` keeps a share of the cloud-able tickets here, each drawn by its key.
# KAN-2 and KAN-4..KAN-11 need nothing here; KAN-3 renders. Which side each key lands on is read
# from the draw itself, so the checks hold whatever the hash gives.
for i in 4 5 6 7 8 9 10 11; do
  printf '{"ticket": "KAN-%s", "type": "Task", "lane": "A", "size": "S", "summary": "s", "branch": "feat/KAN-%s", "change_kind": "surface", "files_in_scope": ["f%s.js"], "unknowns": [], "blockers": [], "renders": false, "needs_db": false, "needs_local": null}\n' \
    "$i" "$i" "$i" > "$T/state/triage/KAN-$i.json"
done
SHARE_KEYS="KAN-2 KAN-4 KAN-5 KAN-6 KAN-7 KAN-8 KAN-9 KAN-10 KAN-11"
side(){ node --input-type=module -e "import { inLocalShare } from \"$B/cloud-worker.mjs\"; console.log(inLocalShare(process.argv[1], 50) ? 'in' : 'out')" "$1"; }
IN=""; OUT=""; for k in $SHARE_KEYS; do if [ "$(side "$k")" = in ]; then IN="$IN $k"; else OUT="$OUT $k"; fi; done
NIN=$(echo $IN | wc -w | tr -d ' '); NOUT=$(echo $OUT | wc -w | tr -d ' ')
config 'cloud local=50%'
check "DS-1456 AC1 desk-env get prints the row as written"                  '[ "$(node "$B/desk-env-cli.mjs" get worker-location 2>&1)" = "cloud local=50%" ]'
check "DS-1456 AC12 desk-env levers reads the levers needing local workers eligible, local share only" \
  'node "$B/desk-env-cli.mjs" levers 2>&1 | grep -q "^eligible, local share only: .*effort.*handoff-threshold"'
config cloud
check "DS-1456 AC11 at plain cloud desk-env levers names no local share"     '! node "$B/desk-env-cli.mjs" levers 2>&1 | grep -q "local share"'
config 'cloud local=50%'
check "DS-1456 the fixture keys land on both sides of the share"           '[ "$NIN" -gt 0 ] && [ "$NOUT" -gt 0 ]'
node "$B/queue.mjs" init "t$RANDOM" >/dev/null
# shellcheck disable=SC2086
out=$(AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" $SHARE_KEYS KAN-3 2>&1); rc=$?
check "DS-1456 AC9 the workers line names the local share"                  '[ "$rc" = 0 ] && echo "$out" | grep -q "^workers: cloud — $NOUT of 10 admitted ticket(s) can run in a cloud session, placed when each starts; $NIN in the local share of 50% of cloud-able tickets, pinned to this computer; the rest local"'
first_in=$(echo $IN | cut -d' ' -f1); first_out=$(echo $OUT | cut -d' ' -f1)
check "DS-1456 AC9 a ticket in the share runs locally, saying so"           'echo "$out" | grep -A3 "^$first_in " | grep -qx "  runs: local — in the local share (config §3b Worker location)"'
check "DS-1456 AC4 one out of the share runs in the cloud"                  'echo "$out" | grep -A3 "^$first_out " | grep -qx "  runs: cloud"'
check "DS-1456 AC8 one that renders stays local for its own reason"         'echo "$out" | grep -A3 "^KAN-3 " | grep -q "^  runs: local — it renders"'
pin(){ node -e "const t = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets[process.argv[2]]; console.log(\`\${t.location ?? \"\"}/\${t.pinned ?? \"\"}/\${t.cloud_ok ?? \"\"}\`)" "$DESK_QUEUE" "$1"; }
check "DS-1456 AC4 the seeded queue pins a share ticket here with reason local-share, still cloud-able once unpinned" '[ "$(pin "$first_in")" = "local/local-share/true" ]'
check "DS-1456 AC4 and leaves one out of it cloud-able and unpinned"        '[ "$(pin "$first_out")" = "//true" ]'
check "DS-1456 AC8 and the rendering ticket neither pinned nor cloud-able"  '[ "$(pin KAN-3)" = "//" ]'
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(node "$B/queue.mjs" admit "$first_in" 2>&1); rc=$?
check "DS-1456 AC4 a mid-batch admit pins a share ticket the same way"     '[ "$rc" = 0 ] && [ "$(pin "$first_in")" = "local/local-share/true" ] && echo "$out" | grep -q "; runs: local — in the local share (config §3b Worker location)$"'
node "$B/queue.mjs" drop "$first_in" >/dev/null 2>&1; out=$(node "$B/queue.mjs" admit "$first_in" 2>&1); rc=$?
check "DS-1456 AC6 dropped and admitted again, it lands on the same side"   '[ "$rc" = 0 ] && [ "$(pin "$first_in")" = "local/local-share/true" ]'
out=$(node "$B/queue.mjs" admit "$first_out" 2>&1); rc=$?
check "DS-1456 AC4 a mid-batch admit out of the share stays cloud-able"     '[ "$rc" = 0 ] && [ "$(pin "$first_out")" = "//true" ] && echo "$out" | grep -q "; runs: cloud$"'
# With the effort lever on, a share ticket is pinned here and not cloud-able once unpinned: no cloud
# session can be given an effort.
{ cat "$T/config.md"; printf '\n## 3b. Levers\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `effort` |\n'; } > "$T/config-lever.md"
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-lever.md" node "$B/queue.mjs" admit "$first_in" 2>&1); rc=$?
check "DS-1456 with the effort lever on, a share ticket admitted mid-batch is pinned here, not cloud-able" '[ "$rc" = 0 ] && [ "$(pin "$first_in")" = "local/local-share/" ]'
node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-lever.md" AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" "$first_in" 2>&1); rc=$?
check "DS-1456 and the seeded queue agrees"                                 '[ "$rc" = 0 ] && [ "$(pin "$first_in")" = "local/local-share/" ]'
for bad in 'cloud local=0%' 'cloud local=100%' 'cloud local=x' 'local local=25%'; do
  config "$bad"; plan
  check "DS-1456 AC2 \`$bad\` refuses the plan, naming the row and the accepted form" '[ "$rc" != 0 ] && echo "$out" | grep -q "Worker location\" is \"$bad\" — want \`local\`, \`cloud\`, or \`cloud local=<1 to 99>%\`"'
done

config local; plan
check "local reads as local"                                               '[ "$rc" = 0 ] && echo "$out" | grep -qx "workers: local"'

config clod; plan
check "a value that is neither local nor cloud refuses the plan, naming the row" '[ "$rc" != 0 ] && echo "$out" | grep -q "Worker location\" is \"clod\""'

check "AC5 the config template has the row, recommended local"              'grep -qE "^\| Worker location \| \`local\` \| \`TODO\` " "$SRC/desk-config.md"'
check "AC5 desk-setup asks it in the §3b rounds, recommending local"        'grep -q "every row the config template.s §3b table holds" "$SRC/skills/desk-setup/SKILL.md" && grep -q "For worker location,$" "$SRC/skills/desk-setup/SKILL.md" && grep -q "^Recommended is \`local\`" "$SRC/skills/desk-setup/SKILL.md"'

echo; [ "$FAIL" = 0 ] && echo "worker location: $PASS checks passed" || echo "worker location: $FAIL failed"
exit "$FAIL"
