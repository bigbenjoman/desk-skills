#!/usr/bin/env bash
# suite: condition hold (queue.mjs hold --until holds a ticket on purpose until a condition is met)
# layer: L3
# #1940: queue.mjs hold <T> --until "<condition>" --reason "<why>" holds a triaged ticket without parking
# it for the person, and the real pass.mjs releases it once another repo has N running across its live
# batches, or once a time has passed. Runs the real pass.mjs with stub claude, gh, setup-worktree and
# spawn-worker. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-hold-until.XXXXXX")"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/state/logs" "$T/state/triage" "$T/desk/bin" "$T/stub" "$T/wt"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  CLAUDE_CODE_SESSION_ID AUTOPILOT_DRY_RUN AUTOPILOT_RERUN AUTOPILOT_PORT_FLOOR AUTOPILOT_BATCH_BUDGET_USD \
  AUTOPILOT_START_STAGE DESK_GITHUB_HANDLE CLAUDE_CONFIG_DIR CODEX_HOME DESK_AUTOPILOT_WORKER
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |
| Worktrees directory | \`$T/wt\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
EOF
# shellcheck source=link_bin.sh
. "$S/link_bin.sh"; link_bin "$B" "$T/desk/bin"
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<'EOF'
if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1"; fi
EOF
printf '#!/bin/sh\necho %s\n' "'[]'" > "$T/stub/claude"
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
printf '#!/bin/sh\nexit 0\n' > "$T/stub/lsof"
chmod +x "$T/stub/claude" "$T/stub/gh" "$T/stub/lsof"
export PATH="$T/stub:$PATH" DESK_CONFIG="$T/config.md" DESK_HOME="$T/desk" DESK_AUTOPILOT_STATE="$T/state" \
  DESK_QUEUE="$T/queue.json" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off AUTOPILOT_ORCHESTRATOR=test
cd "$T/repo" || exit 1
q(){ node "$B/queue.mjs" "$@" >/dev/null 2>&1; }
field(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; console.log(JSON.stringify(process.argv[3].split(".").reduce((o, k) => o?.[k], t) ?? null))' "$DESK_QUEUE" "$1" "$2"; }
# An ISO time this many minutes from now.
at(){ node -e 'console.log(new Date(Date.now() + Number(process.argv[1]) * 60000).toISOString())' -- "$1"; }
# Another repo's standing batch, acme/web, with $1 tickets running; with $2 = live, its orchestrator's beat is fresh.
web(){
  mkdir -p "$DESK_HOME/repos/acme__web" "$HOME/.desk-autopilot/acme__web/orchestrators"
  node -e 'const [f, n] = process.argv.slice(1); const tickets = {}; for (let i = 1; i <= Number(n); i++) tickets[`W-${i}`] = { key: `W-${i}`, state: "running" }; tickets["W-9"] = { key: "W-9", state: "triaged" }; require("fs").writeFileSync(f, JSON.stringify({ version: 1, batch: "w", concurrency: 2, tickets }))' "$DESK_HOME/repos/acme__web/queue.json" "$1"
  if [ "$2" = live ]; then
    node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ queue: process.argv[2], batch: null, pid: 1, at: new Date().toISOString() }))' "$HOME/.desk-autopilot/acme__web/orchestrators/q.json" "$DESK_HOME/repos/acme__web/queue.json"
  else
    rm -f "$HOME/.desk-autopilot/acme__web/orchestrators/q.json"
  fi
}

q init t
q set-batch concurrency=3
for k in U-1 U-2 U-3 U-5 U-6; do q add "$k"; q set "$k" state=triaged lane=A; done
q add U-4
LATER=$(at 600); EARLIER=$(at -1)
mkdir -p "$DESK_HOME/repos/acme__web"

out=$(node "$B/queue.mjs" hold U-1 --until "acme/web has 2 running" --reason "held for web: Avi's priority" 2>&1); rc=$?
check "#1940 AC1 hold --until holds a triaged ticket, and says it needs nobody" '[ $rc = 0 ] && grep -q "U-1 held: held for web: Avi.s priority; it starts by itself once acme/web has 2 running, and needs nobody" <<< "$out"'
check "#1940 AC1 it is held, not parked for the person: a condition park, its reason and condition recorded" '[ "$(field U-1 state)" = "\"parked\"" ] && [ "$(field U-1 park.kind)" = "\"until\"" ] && [ "$(field U-1 held_until)" = "\"acme/web has 2 running\"" ] && [ "$(field U-1 held_reason)" = "\"held for web: Avi'"'"'s priority\"" ]'
q hold U-2 --until "after $LATER" --reason "after the release freeze"
q hold U-3 --until "after $EARLIER" --reason "after the deploy"
check "#1940 AC1 a time is a condition too" '[ "$(field U-2 park.kind)" = "\"until\"" ] && [ "$(field U-3 park.kind)" = "\"until\"" ]'

out=$(node "$B/queue.mjs" hold U-5 --until "whenever" --reason "x" 2>&1); rc=$?
check "#1940 a condition desk cannot read is refused, naming the forms, and nothing changes" '[ $rc != 0 ] && grep -q "<owner/name> has <N> running" <<< "$out" && [ "$(field U-5 state)" = "\"triaged\"" ]'
out=$(node "$B/queue.mjs" hold U-5 --until "acme/web has 1 running" 2>&1); rc=$?
check "#1940 a hold with no reason is refused" '[ $rc != 0 ] && grep -q "usage: queue.mjs hold <TICKET> --until" <<< "$out" && [ "$(field U-5 state)" = "\"triaged\"" ]'
out=$(node "$B/queue.mjs" hold U-4 --until "acme/web has 1 running" --reason x 2>&1); rc=$?
check "#1940 a ticket not yet triaged is refused" '[ $rc != 0 ] && grep -q "has not been triaged" <<< "$out" && [ "$(field U-4 state)" = "\"queued\"" ]'
out=$(node "$B/queue.mjs" hold U-5 --until "acme/nowhere has 1 running" --reason x 2>&1); rc=$?
check "#1940 a repo that never ran a batch here is refused, as it could never be counted" '[ $rc != 0 ] && grep -q "acme/nowhere has never run a batch on this computer" <<< "$out" && [ "$(field U-5 state)" = "\"triaged\"" ]'
# A blocked-until label a date hold left behind, and a repo named in another case.
q set U-6 held_label=blocked-until-2020-01-01
out=$(node "$B/queue.mjs" hold U-6 --until "Acme/Web has 1 running" --reason "after web starts" 2>&1); rc=$?
check "#1940 a repo named in another case is held on, and a leftover date label is dropped" '[ $rc = 0 ] && [ "$(field U-6 park.kind)" = "\"until\"" ] && [ "$(field U-6 held_label)" = null ]'
out=$(node "$B/queue.mjs" hold U-1 U-5 2>&1); rc=$?
check "#1940 a ticket held on a condition is not put behind a blocker over it" '[ $rc != 0 ] && [ "$(field U-1 park.kind)" = "\"until\"" ] && [ "$(field U-1 held_by)" = null ]'
q set U-5 state=done

# Another repo has 2 running, but its batch is not live: the hold stays.
web 2 stale
out=$(node "$B/pass.mjs" 2>&1)
check "#1940 AC1 a time that has passed releases its ticket at the next pass, which starts it" '[ "$(field U-3 state)" = "\"running\"" ] && [ "$(field U-3 held_until)" = null ] && grep -q "until hold: U-3: .* has passed; RELEASED" <<< "$out"'
check "#1940 AC1 a time still ahead keeps it held" '[ "$(field U-2 state)" = "\"parked\"" ] && [ "$(field U-2 session_id)" = null ]'
check "#1940 AC1 running tickets in a batch that is not live do not count" '[ "$(field U-1 state)" = "\"parked\"" ]'
check "#1940 AC2 the pass shows it HELD with its reason, never stuck or waiting on a merge" 'grep -q "^HELD: .*U-1 (held: held for web: Avi.s priority · starts once acme/web has 2 running)" <<< "$out" && ! grep -qE "U-1: STUCK|WAITING ON MERGE: .*U-1" <<< "$out"'
check "#1940 AC2 the batch table shows it HELD, held: <reason>, not STUCK" 'grep -qE "HELD +U-2 +held: after the release freeze" <<< "$out" && ! grep -q STUCK <<< "$out"'

# Its batch goes live with only 1 running: still held. Then 2: released.
web 1 live
node "$B/pass.mjs" >/dev/null 2>&1
check "#1940 AC1 fewer than N running in that repo keeps it held" '[ "$(field U-1 state)" = "\"parked\"" ]'
check "#1940 a hold on the repo named in another case is released once it has its N running" '[ "$(field U-6 state)" = "\"running\"" ]'
web 2 live
out=$(node "$B/pass.mjs" 2>&1)
check "#1940 AC1 once that repo has N running across its live batches, the pass releases it and starts it" '[ "$(field U-1 state)" = "\"running\"" ] && [ "$(field U-1 held_until)" = null ] && [ "$(field U-1 held_reason)" = null ] && grep -q "until hold: U-1: acme/web has 2 running; RELEASED" <<< "$out"'
check "#1940 the other hold is untouched" '[ "$(field U-2 state)" = "\"parked\"" ]'

# Held again on a new condition, a held ticket takes it.
q hold U-2 --until "acme/web has 3 running" --reason "after web's three"
check "#1940 a ticket already held on a condition is held again on the new one" '[ "$(field U-2 held_until)" = "\"acme/web has 3 running\"" ] && [ "$(field U-2 held_reason)" = "\"after web'"'"'s three\"" ]'

# DS-2019: a PR the person put back to draft, held until another PR merges.
for k in H-1 H-2 H-3; do q add "$k"; done
draft(){ q set "$1" state=done "result.pr=$2" "pr_status={\"pr\":$2,\"state\":\"OPEN\",\"isDraft\":true}" "$3"; }
draft H-1 21 'undraft={"call":"held","why":"it was put back to draft by ben","pr":21}'
draft H-2 22 'undraft={"call":"held","why":"it was put back to draft by ben","pr":22}'
draft H-3 23 'undraft={"call":"wait","why":"checks still running","pr":23}'
mkdir -p "$HOME/.config/desk/repos/acme__web"; sed 's/acme\/widgets/Acme\/web/' "$T/config.md" > "$HOME/.config/desk/repos/acme__web/config.md"
holds(){ out=$(node "$B/queue.mjs" hold "$1" --until "$2" --reason "web ships first" 2>&1); rc=$?; }
holds H-1 "acme/web#9 merged"
check "DS-2019 AC1 a held draft is held until another configured repo's PR merges, and stays done" '[ $rc = 0 ] && [ "$(field H-1 draft_hold.repo)" = "\"Acme/web\"" ] && [ "$(field H-1 draft_hold.n)" = 9 ] && [ "$(field H-1 draft_hold.pr)" = 21 ] && [ "$(field H-1 state)" = "\"done\"" ] && [ "$(field H-1 park)" = null ]'
check "DS-2019 AC3 with standing-undraft not yes, it says the PR comes back to the person" 'grep -q "H-1: PR #21 held in draft until Acme/web#9 merges: web ships first. It then comes back to you to undraft" <<< "$out"'
holds H-2 "acme/widgets#21 merged"
check "DS-2019 AC1 a PR of this repo is taken too" '[ $rc = 0 ] && [ "$(field H-2 draft_hold.repo)" = "\"acme/widgets\"" ]'
holds H-1 "acme/widgets#22 merged"
check "DS-2019 a hold that would wait on itself through another is refused, and the one there kept" '[ $rc != 0 ] && grep -q "neither would ever be released" <<< "$out" && [ "$(field H-1 draft_hold.n)" = 9 ]'
holds H-1 "acme/widgets#21 merged"
check "DS-2019 so is one on its own PR" '[ $rc != 0 ] && [ "$(field H-1 draft_hold.n)" = 9 ]'
holds H-1 "acme/nowhere#3 merged"
check "DS-2019 a repo with no desk config is refused" '[ $rc != 0 ] && grep -q "acme/nowhere has no desk config on this computer" <<< "$out" && [ "$(field H-1 draft_hold.n)" = 9 ]'
holds H-3 "acme/web#9 merged"
check "DS-2019 a draft the person did not put back takes no such hold" '[ $rc != 0 ] && grep -q "holds only a PR you put back to draft" <<< "$out" && [ "$(field H-3 draft_hold)" = null ]'
holds U-2 "acme/web#9 merged"
check "DS-2019 nor does a ticket with no PR" '[ $rc != 0 ] && [ "$(field U-2 draft_hold)" = null ]'

echo "$PASS checks passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
