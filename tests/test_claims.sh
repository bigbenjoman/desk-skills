#!/usr/bin/env bash
# suite: claims (a ticket an idle interactive session claimed goes back to the workers)
# layer: L3
# queue.mjs park --claimed-by records the session and the claim time. Each pass reads how long the
# session's transcript under ~/.claude/projects has been still: past config §3b "Release idle claims
# after (hours)", a ticket whose worktree is clean is requeued with its branch kept and pushed once,
# and one with uncommitted changes stays claimed and says so once. A live session changes nothing, and
# the row at 0 never releases. A check after merge the batch's archive waits on is released past the
# hours however active its session (DS-1552), and any claim on one lapses after 7 days (DS-1862). Runs the real pass.mjs with stub claude and gh. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-claims.XXXXXX")"; mkdir -p "$T/home/.claude/projects/-work-repo" "$T/state/logs" "$T/desk/bin" "$T/stub" "$T/wt"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  CLAUDE_CODE_SESSION_ID AUTOPILOT_DRY_RUN AUTOPILOT_RERUN AUTOPILOT_PORT_FLOOR DESK_UPLOAD_APPROVED AUTOPILOT_BATCH_BUDGET_USD \
  AUTOPILOT_START_STAGE DESK_GITHUB_HANDLE
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
# config [<Release idle claims after (hours)>]: the row is left out when no value is given.
config(){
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
  [ $# -eq 0 ] || cat >> "$T/config.md" <<EOF

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Release idle claims after (hours) | \`12\` | \`$1\` |
EOF
}
config

# shellcheck source=link_bin.sh
. "$S/link_bin.sh"; link_bin "$B" "$T/desk/bin"
printf 'echo "[spawn] ticket=$1"\n' > "$T/desk/bin/spawn-worker.sh"
printf '#!/bin/sh\necho "[]"\n' > "$T/stub/claude"
# Every PR reads as open and out of draft, so a park that clears when one is ready holds.
printf '#!/bin/sh\n[ "$1 $2" = "pr view" ] && echo %s\nexit 0\n' "'{\"state\":\"OPEN\",\"isDraft\":false}'" > "$T/stub/gh"
chmod +x "$T/stub/claude" "$T/stub/gh"

export PATH="$T/stub:$PATH" DESK_CONFIG="$T/config.md" DESK_HOME="$T/desk" DESK_AUTOPILOT_STATE="$T/state" \
  DESK_QUEUE="$T/queue.json" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off AUTOPILOT_ORCHESTRATOR=test
cd "$T/repo" || exit 1
q(){ node "$B/queue.mjs" "$@" >/dev/null 2>&1; }
field(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; console.log(JSON.stringify(process.argv[3].split(".").reduce((o, k) => o?.[k], t) ?? null))' "$DESK_QUEUE" "$1" "$2"; }
# session <id> old|now: a transcript last written on 1 Jan 2026, or just now.
session(){ : > "$T/home/.claude/projects/-work-repo/$1.jsonl"; [ "$2" = now ] || touch -t 202601010000 "$T/home/.claude/projects/-work-repo/$1.jsonl"; }
# claimed <KEY> <session>: lane A, its branch recorded, claimed by the session on 1 Jan 2026.
claimed(){ q add "$1" Story A; q set "$1" state=triaged "branch=feat/$1"; q park "$1" --claimed-by "$2"; q set "$1" park.claim.at=2026-01-01T00:00:00Z; }
# worktree <KEY> [<uncommitted file>]
worktree(){ git init -q -b "feat/$1" "$T/wt/$1"; git -C "$T/wt/$1" commit -q --allow-empty -m work; [ $# -lt 2 ] || echo x > "$T/wt/$1/$2"; }

# Nothing spawns, so a released ticket stays where the pass put it.
q init claims; q set-batch concurrency=0

# ---- AC1: the claim records the session and its time -------------------------------------------------
session sid-idle old; session sid-dirty old; session sid-live now; session sid-gone old
q add K-0 Story A; q set K-0 state=triaged
out=$(node "$B/queue.mjs" park K-0 --claimed-by voicepa-84 2>&1); rc=$?
check "DS-244 AC1 a claim by a session with no transcript here is refused, naming --claimed-by" '[ $rc -ne 0 ] && [ "$(field K-0 state)" = "\"triaged\"" ] && grep -q "no transcript for session voicepa-84" <<< "$out"'
out=$(node "$B/queue.mjs" park K-0 --claimed-by sid-live 2>&1)
check "DS-244 AC1 park --claimed-by records the session and the claim time" '[ "$(field K-0 state)" = "\"parked\"" ] && [ "$(field K-0 park.claim.session)" = "\"sid-live\"" ] && [ "$(field K-0 park.claim.at | cut -c2-5)" = "$(date -u +%Y)" ] && grep -q "K-0 parked, claimed by session sid-live" <<< "$out"'
check "DS-244 AC1 with no question given, the park says who claimed it" '[ "$(field K-0 park.question)" = "\"claimed by session sid-live: worked there, not by a worker\"" ]'

claimed K-1 sid-idle; worktree K-1
claimed K-2 sid-dirty; worktree K-2 notes.txt
claimed K-3 sid-live; worktree K-3
claimed K-4 sid-gone; worktree K-4; rm "$T/home/.claude/projects/-work-repo/sid-gone.jsonl"

# A park the ticket already had stays its question under a claim, so the requeue guards still read it.
q add K-5 Story D; q set K-5 state=triaged "branch=feat/K-5"; q park K-5 "lane D — its canvas is not on main: save it there"
q park K-5 --claimed-by sid-idle; q set K-5 park.claim.at=2026-01-01T00:00:00Z; worktree K-5
q add K-6 Story A; q set K-6 state=triaged "branch=feat/K-6"; q park K-6 "size XL: split it before a worker takes it"
q park K-6 --claimed-by sid-dirty; q set K-6 park.claim.at=2026-01-01T00:00:00Z; worktree K-6 draft.md
check "DS-244 claiming a parked ticket keeps its park's question and adds the claim" '[ "$(field K-5 park.question)" = "\"lane D — its canvas is not on main: save it there\"" ] && [ "$(field K-5 park.claim.session)" = "\"sid-idle\"" ]'
out=$(node "$B/queue.mjs" park K-5 --claimed-by sid-idle "new words" 2>&1); rc=$?
check "DS-244 a question given while claiming a parked ticket is refused, keeping its own" '[ $rc -ne 0 ] && grep -q "claim it with no question" <<< "$out" && [ "$(field K-5 park.question)" = "\"lane D — its canvas is not on main: save it there\"" ]'
q add K-7 Story A; q set K-7 state=parked "park.question=held by orchestrator behind K-1"
out=$(node "$B/queue.mjs" park K-7 --claimed-by sid-idle 2>&1); rc=$?
q add K-8 Story A; q set K-8 state=triaged "branch=feat/K-8"; q park K-8 "waiting on PR #7"; q clears-when K-8 pr 7 ready
q park K-8 --claimed-by sid-live; worktree K-8
# Plan-first work (a lane C parked at triage), claimed by an idle session and by a live one.
for k in K-9 K-10; do q add "$k" Story C; q set "$k" state=triaged; q park "$k" "lane C — spans layers"; done
q park K-9 --claimed-by sid-idle; q set K-9 park.claim.at=2026-01-01T00:00:00Z; worktree K-9 plan.md
q park K-10 --claimed-by sid-live
# A lane A claim whose session leaves uncommitted work, then comes back.
session sid-back old; claimed K-11 sid-back; worktree K-11 wip.txt
# One noted before the note kept the question it was appended to (no park.claim.was), then comes back.
session sid-old-note old; q add K-12 Story A; q set K-12 state=triaged "branch=feat/K-12"; q park K-12 "size XL: split it before a worker takes it"
q park K-12 --claimed-by sid-old-note; q set K-12 park.claim.at=2026-01-01T00:00:00Z park.claim.dirty_at=2026-01-02T00:00:00Z \
  "park.question=size XL: split it before a worker takes it; claimed by session sid-old-note, which has been idle past 12h, but its worktree x has uncommitted changes (a.txt): commit or discard them, or say who carries on"
check "DS-244 a held ticket cannot be claimed" '[ $rc -ne 0 ] && grep -q "cannot be claimed" <<< "$out" && [ "$(field K-7 park.claim)" = null ]'

# ---- AC5: the row at 0 never releases -----------------------------------------------------------------
config 0
out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 AC5 at 0, an idle session's clean claim stays parked" '[ "$(field K-1 state)" = "\"parked\"" ] && ! grep -q "K-1 went back" <<< "$out"'
check "DS-244 AC5 at 0, nothing is noted on a dirty claim either" '[ "$(field K-2 park.claim.dirty_at)" = null ]'
config soon
out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 a row that does not read releases nothing and is named" '[ "$(field K-1 state)" = "\"parked\"" ] && grep -q "Release idle claims after (hours)\" is \"soon\"" <<< "$out"'

# ---- AC2, AC3, AC4: unset is 12 hours ---------------------------------------------------------------
config
out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 AC2 an idle session and a clean worktree: back to the queue, branch kept" '[ "$(field K-1 state)" = "\"triaged\"" ] && [ "$(field K-1 park)" = null ] && [ "$(field K-1 branch)" = "\"feat/K-1\"" ]'
check "DS-244 AC2 one push names the ticket and the session" '[ "$(grep -c "^PUSH: .*K-1 went back to the workers, since session sid-idle" <<< "$out")" = 1 ]'
check "DS-244 AC2 the report says why, under clears-when" 'grep -q "K-1: session sid-idle has been idle since .*, and its worktree is clean: back to the workers, branch feat/K-1 kept" <<< "$out"'
check "DS-244 AC3 uncommitted changes keep the claim, and the park names the files" '[ "$(field K-2 state)" = "\"parked\"" ] && [ "$(field K-2 park.claim.session)" = "\"sid-dirty\"" ] && grep -q "uncommitted changes (notes.txt)" <<< "$(field K-2 park.question)" && [ "$(field K-2 park.claim.dirty_at)" != null ]'
check "DS-244 AC3 it is reported as a park" 'grep -q "K-2: claimed by session sid-dirty, which has been idle past 12h, but its worktree $T/wt/K-2 has uncommitted changes (notes.txt)" <<< "$out"'
check "DS-244 AC4 a live session's claim is left as it was" '[ "$(field K-3 state)" = "\"parked\"" ] && [ "$(field K-3 park.claim.dirty_at)" = null ] && ! grep -q "K-3: \|K-3 went" <<< "$out"'
check "issue-1384 a claim whose transcript is gone is dropped, its park kept for the person, and named" '[ "$(field K-4 state)" = "\"parked\"" ] && [ "$(field K-4 park.claim)" = null ] && grep -q "K-4: session sid-gone.s transcript is gone, so its claim is dropped: its park stays and it needs you again" <<< "$out"'
check "DS-244 a claimed park whose clears-when holds stays with its live session" '[ "$(field K-8 state)" = "\"parked\"" ] && [ "$(field K-8 park.claim.session)" = "\"sid-live\"" ] && ! grep -q "K-8: " <<< "$out"'
check "DS-244 a lane D parked on its design never goes back to the workers however idle the session" '[ "$(field K-5 state)" = "\"parked\"" ] && [ "$(field K-5 park.question)" = "\"lane D — its canvas is not on main: save it there\"" ] && ! grep -q "K-5 went back" <<< "$out"'
check "issue-1384 AC3 an idle session loses its claim on a lane D park, which needs the person again" '[ "$(field K-5 park.claim)" = null ] && grep -q "K-5: session sid-idle has been idle since .*, so its claim is dropped: only a session takes it on, so its park stays and it needs you again" <<< "$out"'
check "DS-244 a dirty claim on a ticket parked for its size keeps that question in front" 'grep -q "^\"size XL: split it before a worker takes it; claimed by session sid-dirty, .*uncommitted changes (draft.md)" <<< "$(field K-6 park.question)"'
check "issue-1384 AC3 an idle session's claim on plan-first work is dropped, its park kept, uncommitted work or not" '[ "$(field K-9 state)" = "\"parked\"" ] && [ "$(field K-9 park.claim)" = null ] && [ "$(field K-9 park.question)" = "\"lane C — spans layers\"" ] && ! grep -q "K-9 went back" <<< "$out"'
check "issue-1384 AC3 the report says the claim was dropped and it waits for a session again" 'grep -q "K-9: session sid-idle has been idle since .*, so its claim is dropped: plan-first work, it waits for a session again" <<< "$out"'
check "issue-1384 AC1 a live session keeps its claim on plan-first work" '[ "$(field K-10 park.claim.session)" = "\"sid-live\"" ] && ! grep -q "K-10: " <<< "$out"'
since=$(field K-2 park.since)

out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 AC3 the dirty claim goes to the digest once: not reported or changed again" '! grep -q "K-2: claimed" <<< "$out" && [ "$(field K-2 park.since)" = "$since" ]'
check "DS-244 AC2 a released ticket is not pushed again" '! grep -q "K-1 went back" <<< "$out"'

check "issue-1384 an idle session's uncommitted work is noted on its claim" '[ "$(field K-11 park.claim.dirty_at)" != null ] && grep -q "uncommitted changes (wip.txt)" <<< "$(field K-11 park.question)"'
session sid-back now; session sid-old-note now
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1384 a note written before its question was kept is cut off that question, so the size guard still reads it" '[ "$(field K-12 park.question)" = "\"size XL: split it before a worker takes it\"" ] && [ "$(field K-12 park.claim.dirty_at)" = null ] && [ "$(field K-12 park.claim.session)" = "\"sid-old-note\"" ]'
check "issue-1384 once that session is active again, it is the session's claim again, with its own question back" '[ "$(field K-11 state)" = "\"parked\"" ] && [ "$(field K-11 park.claim.session)" = "\"sid-back\"" ] && [ "$(field K-11 park.claim.dirty_at)" = null ] && [ "$(field K-11 park.question)" = "\"claimed by session sid-back: worked there, not by a worker\"" ] && grep -q "K-11: session sid-back is active again" <<< "$out"'

git -C "$T/wt/K-2" clean -qf
out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 a dirty claim made clean goes back to the workers" '[ "$(field K-2 state)" = "\"triaged\"" ] && grep -q "^PUSH: .*K-2 went back to the workers" <<< "$out"'
git -C "$T/wt/K-6" clean -qf
out=$(node "$B/pass.mjs" 2>&1)
check "DS-244 a claim on a ticket parked for its size is never released to a worker, made clean or not" '[ "$(field K-6 state)" = "\"parked\"" ] && ! grep -q "K-6 went back" <<< "$out"'

# ---- DS-1552 AC2: a check after merge the batch's archive waits on (its ticket stamped promoted_at) goes
# back to the person once a claim has held that wait past the hours, however active the claiming session.
session sid-orch now
node -e '
const fs = require("fs"); const p = process.argv[1]; const q = JSON.parse(fs.readFileSync(p, "utf8"));
const at = "2026-01-01T00:00:00Z";
const merged = (key, pr) => ({ key, story: "Story", lane: "A", state: "done", added_at: at, result: { pr }, merged_at: at, promoted_at: at,
  pr_status: { pr, state: "MERGED", merged_at: at }, follow_on: [{ step: "check the invoice totals look right", row: null }] });
q.tickets["K-13"] = merged("K-13", 13); q.tickets["K-14"] = merged("K-14", 14); q.tickets["K-15"] = merged("K-15", 15);
fs.writeFileSync(p, JSON.stringify(q));' "$DESK_QUEUE"
# K-15's ticket is assigned to someone else (DS-1861), read against the person's name in the repo's own config.
own="$HOME/.config/desk/repos/$(node --input-type=module -e 'console.log((await import(process.argv[1])).repoSlug())' "$B/desk-env.mjs")"
mkdir -p "$T/state/triage" "$own"; echo '{"ticket":"K-15","assignee":"Chris Anthony"}' > "$T/state/triage/K-15.json"
{ cat "$T/config.md"; printf '\n## 1. Who you are\n| Field | Value |\n|---|---|\n| Jira display name | `Avery Dev` |\n'; } > "$own/config.md"
# K-16 is theirs too: a question whose claim ends in this pass, its session's transcript gone.
session sid-left old; q add K-16 Story A; q set K-16 state=triaged "branch=feat/K-16"; q park K-16 "Which plan name goes on the invoice?"
q park K-16 --claimed-by sid-left; rm "$T/home/.claude/projects/-work-repo/sid-left.jsonl"; echo '{"ticket":"K-16","assignee":"Chris Anthony"}' > "$T/state/triage/K-16.json"
node --input-type=module -e '
const { addClaim } = await import(process.argv[1]);
addClaim({ item: "follow:K-13", session: "sid-orch", ticket: "K-13", at: new Date(Date.now() - 48 * 3600e3).toISOString() }, process.argv[2]);
addClaim({ item: "follow:K-15", session: "sid-orch", ticket: "K-15", at: new Date(Date.now() - 48 * 3600e3).toISOString() }, process.argv[2]);
addClaim({ item: "follow:K-14", session: "sid-orch", ticket: "K-14" }, process.argv[2]);' "$B/not-now.mjs" "$T/state"
claim_of(){ node --input-type=module -e 'const N = await import(process.argv[1]); console.log(N.claimOf(N.readRegister(process.argv[2]), process.argv[3])?.session ?? "none")' "$B/not-now.mjs" "$T/state" "$1"; }
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1552 AC2 a claim holding the archive past 12h is released though its session is active, the reason stated" '[ "$(claim_of follow:K-13)" = none ] && grep -q "follow:K-13: released session sid-orch.s claim: it has held batch claims.s archive past 12h (§3b Release idle claims after (hours)), so needs-you lists the check for you again" <<< "$out"'
check "DS-1552 AC2 the person is told once, with the reason" '[ "$(grep -c "^PUSH: .*follow:K-13 is yours again: session sid-orch.s claim has held batch claims.s archive past 12h" <<< "$out")" = 1 ]'
check "DS-1861 AC2 one on someone else's ticket is released as theirs again, and not pushed to the person" '[ "$(claim_of follow:K-15)" = none ] && grep -q "follow:K-15: released .*, so needs-you lists the check as Chris Anthony.s again" <<< "$out" && ! grep -q "^PUSH: .*follow:K-15" <<< "$out"'
check "DS-1861 AC2 a claim dropped from someone else's ticket says its park needs them again, not the person" '[ "$(field K-16 park.claim)" = null ] && grep -q "K-16: session sid-left.s transcript is gone, so its claim is dropped: its park stays and it needs Chris Anthony again" <<< "$out"'
check "DS-1552 AC2 a claim made since the wait began, inside the hours, stays" '[ "$(claim_of follow:K-14)" = sid-orch ] && ! grep -q "follow:K-14: " <<< "$out"'

# ---- DS-1862 AC2: a claim on a check after merge lapses 7 days after it was made, though its session is
# active, nothing waits on the check and the row is 0; needs-you then lists the check, saying so.
# K-19's and K-20's tickets are assigned to someone else (DS-1861), and a session can run K-20's check.
node -e '
const fs = require("fs"); const p = process.argv[1]; const q = JSON.parse(fs.readFileSync(p, "utf8"));
const at = "2026-01-01T00:00:00Z";
for (const [key, pr] of [["K-17", 17], ["K-18", 18], ["K-19", 19], ["K-20", 20]]) q.tickets[key] = { key, story: "Story", lane: "A", state: "done", added_at: at, result: { pr }, merged_at: at,
  pr_status: { pr, state: "MERGED", merged_at: at }, follow_on: [{ step: `check the refund totals of ${key} look right`, row: null }] };
q.tickets["K-20"].follow_on = [{ step: "read the refund totals with `git log`", row: null }];
fs.writeFileSync(p, JSON.stringify(q));' "$DESK_QUEUE"
for k in K-19 K-20; do echo "{\"ticket\":\"$k\",\"assignee\":\"Chris Anthony\"}" > "$T/state/triage/$k.json"; done
node --input-type=module -e '
const { addClaim } = await import(process.argv[1]);
const ago = (d) => new Date(Date.now() - d * 24 * 3600e3).toISOString();
addClaim({ item: "follow:K-17", session: "sid-orch", ticket: "K-17", at: ago(8) }, process.argv[2]);
addClaim({ item: "follow:K-18", session: "sid-orch", ticket: "K-18", at: ago(6) }, process.argv[2]);
addClaim({ item: "follow:K-19", session: "sid-orch", ticket: "K-19", at: ago(8) }, process.argv[2]);
addClaim({ item: "follow:K-20", session: "sid-orch", ticket: "K-20", at: ago(8) }, process.argv[2]);' "$B/not-now.mjs" "$T/state"
config 0
out=$(AUTOPILOT_DRY_RUN=1 node "$B/pass.mjs" 2>&1)
check "DS-1862 AC2 a dry run says which claim would lapse, and lapses none" '[ "$(claim_of follow:K-17)" = sid-orch ] && grep -q "follow:K-17: would release session sid-orch.s claim: it lapsed unrun after 7 days" <<< "$out"'
theirs='[ "$(grep -c "follow:K-\(19\|20\): .* lapsed unrun after 7 days, so needs-you lists the check as Chris Anthony.s again" <<< "$out")" = 2 ]'
check "DS-1861 AC2 a dry run names the owner the lapse would leave each check with, one a session can run too" "$theirs"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1861 AC2 and the pass that lapses them names the same" "$theirs"
check "DS-1862 AC2 a claim over 7 days old lapses, its session active and the row 0" '[ "$(claim_of follow:K-17)" = none ] && grep -q "follow:K-17: released session sid-orch.s claim: it lapsed unrun after 7 days, so needs-you lists the check for you again" <<< "$out"'
check "DS-1862 AC2 the person is told" 'grep -q "^PUSH: .*follow:K-17 is yours again: its claim lapsed unrun after 7 days" <<< "$out"'
check "DS-1861 AC2 one that lapsed on someone else's ticket is theirs again, and not pushed to the person" '[ "$(claim_of follow:K-19)" = none ] && grep -q "follow:K-19: released .* lapsed unrun after 7 days, so needs-you lists the check as Chris Anthony.s again" <<< "$out" && ! grep -q "^PUSH: .*follow:K-19" <<< "$out"'
check "DS-1862 AC2 a claim under 7 days old stays" '[ "$(claim_of follow:K-18)" = sid-orch ] && ! grep -q "follow:K-18" <<< "$out"'
# item_of <KEY> need|rawNeed: that field of the ticket's check after merge.
item_of(){ node --input-type=module -e '
const { followChecks } = await import(process.argv[1]); const { readFileSync } = await import("node:fs");
console.log(followChecks({ slug: process.argv[6], stateDir: process.argv[2], q: JSON.parse(readFileSync(process.argv[3], "utf8")) }).find((f) => f.t.key === `follow:${process.argv[4]}`).item[process.argv[5]]);' "$B/needs-you.mjs" "$T/state" "$DESK_QUEUE" "$1" "$2" "$(basename "$own")"; }
item=$(item_of K-17 need)
check "DS-1862 AC2 its item gives the check's text and says the claim lapsed unrun" 'grep -q "Check: check the refund totals of K-17 look right\. Session sid-orch claimed it on .*, and the claim lapsed unrun after 7 days\. Then say done\." <<< "$item"'
item=$(item_of K-19 need)
check "DS-1861 AC2 on someone else's ticket its item says the claim lapsed, then whose step it is" 'grep -q "the claim lapsed unrun after 7 days\. Then say done\. This is Chris Anthony.s step, not yours" <<< "$item"'
item=$(item_of K-19 rawNeed)
check "DS-1861 AC2 what that item is put off by names neither the lapse nor its owner" 'grep -q "Then say done\.$" <<< "$item" && ! grep -q "lapsed\|Chris" <<< "$item"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1862 AC2 a lapse is said once" '! grep -q "follow:K-17" <<< "$out"'

echo "claims: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
