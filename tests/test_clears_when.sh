#!/usr/bin/env bash
# suite: clears-when (a park says what clears it, and a pass settles it without a model)
# layer: L3
# budget: 280 DS-1418 (232 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# A worker's AUTOPILOT_PARK_CLEARS_WHEN is stored on its park, and queue.mjs clears-when sets one. Each
# pass checks every recorded condition: one whose own PR merged is recorded done, a lane C or D park
# stays for a person, any other is requeued, and a check that cannot run leaves the park as it is. The
# decider may record one, and gets an answer to a park it was never handed. Runs the real pass.mjs
# with stub claude, gh and desk-jira. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-clears.XXXXXX")"; mkdir -p "$T/home" "$T/state/logs" "$T/desk/bin" "$T/stub" "$T/wt" "$T/gh" "$T/jira"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  CLAUDE_CODE_SESSION_ID AUTOPILOT_DRY_RUN AUTOPILOT_RERUN AUTOPILOT_PORT_FLOOR DESK_UPLOAD_APPROVED AUTOPILOT_BATCH_BUDGET_USD \
  AUTOPILOT_START_STAGE DESK_GITHUB_HANDLE
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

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
| \`git-push\` | Push the ticket's branch | \`yes\` | \`yes\` |
| \`git-force-with-lease\` | Force-push with a lease | \`ask\` | \`ask\` |
| \`jira-comment\` | Comment on your own ticket | \`yes\` | \`yes\` |

## 4. Tooling
| Field | Value |
|---|---|
| Pre-merge steps | \`Schema mirror: apply the PR's migrations to staging first\` |
EOF

# shellcheck source=link_bin.sh
. "$S/link_bin.sh"; link_bin "$B" "$T/desk/bin"
printf 'echo "[spawn] ticket=$1"\n' > "$T/desk/bin/spawn-worker.sh"
printf '#!/bin/sh\necho "[]"\n' > "$T/stub/claude"
# gh: a PR is $T/gh/pr-<n>.json (none is a failed read), a branch's merged PR $T/gh/merged-<branch with
# / as _>, the repo's variables $T/gh/vars.json ($T/gh/vars.fail fails the read), an Actions run
# $T/gh/run-<id>.json (none is a failed read), a job's run attempt $T/gh/attempt-<job id>. Anything
# else answers nothing.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$1 \$2" in
  "pr view") if [ "\$7" = headRefOid,statusCheckRollup ]; then [ -f "$T/gh/checks-\$3.json" ] && { cat "$T/gh/checks-\$3.json"; exit 0; }; echo "gh: HTTP 502 reading checks of PR \$3" >&2; exit 1; fi
    if [ "\$7" = headRefOid,reviews ]; then [ -f "$T/gh/reviews-\$3.json" ] && { cat "$T/gh/reviews-\$3.json"; exit 0; }; echo "gh: HTTP 502 reading reviews of PR \$3" >&2; exit 1; fi
    n="\$3"; jq=""; while [ \$# -gt 0 ]; do [ "\$1" = -q ] && jq="\$2"; shift; done
    [ -f "$T/gh/pr-\$n.json" ] || { echo "gh: HTTP 502 for PR \$n" >&2; exit 1; }
    if [ -n "\$jq" ]; then jq -r "\$jq" "$T/gh/pr-\$n.json"; else cat "$T/gh/pr-\$n.json"; fi; exit 0 ;;
  "pr list") h=""; jq=""; st=""; while [ \$# -gt 0 ]; do [ "\$1" = --head ] && h="\$2"; [ "\$1" = -q ] && jq="\$2"; [ "\$1" = --state ] && st="\$2"; shift; done
    # The open PRs: $T/gh/open.json ($T/gh/open.fail fails the read).
    [ -n "\$h" ] || { [ "\$st" = open ] && [ -f "$T/gh/open.fail" ] && { echo "gh: HTTP 502 listing PRs" >&2; exit 1; }
      [ "\$st" = open ] && [ -f "$T/gh/open.json" ] && { cat "$T/gh/open.json"; exit 0; }; echo "[]"; exit 0; }
    # A file holding a PR as JSON is the list's one entry, read through the caller's -q as gh would.
    f="$T/gh/merged-\$(echo "\$h" | tr / _)"; [ -f "\$f" ] || exit 0
    case "\$(head -c1 "\$f")" in "{") jq -c "[.] | \$jq" "\$f" ;; *) cat "\$f" ;; esac; exit 0 ;;
  "variable list") [ -f "$T/gh/vars.fail" ] && { echo "gh: HTTP 401: Bad credentials" >&2; exit 1; }
    cat "$T/gh/vars.json" 2>/dev/null || echo "[]"; exit 0 ;;
  "api --paginate") n=\$(echo "\$3" | sed -n 's#.*/pulls/\([0-9]*\)/files.*#\1#p')
    [ -n "\$n" ] && [ -f "$T/gh/files-\$n.txt" ] && cat "$T/gh/files-\$n.txt"; exit 0 ;;
  "run view") [ -f "$T/gh/run-\$3.json" ] && { cat "$T/gh/run-\$3.json"; exit 0; }; echo "gh: HTTP 404: run \$3 not found" >&2; exit 1 ;;
  # The core rate limit's reset, as epoch seconds: $T/gh/rate-reset.
  "api rate_limit") [ -f "$T/gh/rate-reset" ] && cat "$T/gh/rate-reset"; exit 0 ;;
  # A job's run attempt: $T/gh/attempt-<job id> (none is a failed read).
  "api repos/"*"/actions/jobs/"*) j=\${2##*/}; [ -f "$T/gh/attempt-\$j" ] && { cat "$T/gh/attempt-\$j"; exit 0; }; echo "gh: HTTP 404" >&2; exit 1 ;;
esac
exit 0
EOF
# desk-jira get <KEY> --json: $T/jira/<KEY>.json, or unreachable.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira-calls"
[ -f "$T/jira/\$2.json" ] && { cat "$T/jira/\$2.json"; exit 0; }; echo "desk-jira: unreachable" >&2; exit 1
EOF
chmod +x "$T/stub/claude" "$T/stub/gh" "$T/stub/desk-jira"
pr(){ printf '{"state":"%s","isDraft":%s,"statusCheckRollup":[]}\n' "$2" "$3" > "$T/gh/pr-$1.json"; }
run(){ printf '{"status":"%s","conclusion":"%s"}\n' "$2" "$3" > "$T/gh/run-$1.json"; }
jira(){ printf '{"key":"%s","fields":{"status":{"name":"%s","statusCategory":{"key":"%s"}}}}\n' "$1" "$2" "$3" > "$T/jira/$1.json"; }

export PATH="$T/stub:$PATH" DESK_CONFIG="$T/config.md" DESK_HOME="$T/desk" DESK_AUTOPILOT_STATE="$T/state" \
  DESK_QUEUE="$T/queue.json" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off AUTOPILOT_ORCHESTRATOR=test
cd "$T/repo" || exit 1
q(){ node "$B/queue.mjs" "$@" >/dev/null 2>&1; }
# A ticket the pass moved to the archive beside the queue (queue-store.mjs) is found as a queue read finds it.
field(){ node -e 'const fs = require("fs"); const [, f, key] = process.argv; const live = JSON.parse(fs.readFileSync(f, "utf8")).tickets;
  let a = {}; try { a = JSON.parse(fs.readFileSync(f.replace(/\.json$/, "") + ".archive.json", "utf8")).tickets; } catch {}
  const t = Object.hasOwn(live, key) ? live[key] : a[key]; console.log(JSON.stringify(process.argv[3].split(".").reduce((o, k) => o?.[k], t) ?? null))' "$DESK_QUEUE" "$1" "$2"; }
say(){ node -e 'console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: process.argv.slice(1).join("\n") }] } }))' "$@"; }
# parked <KEY> <lane> <question> [<clears-when>]
parked(){ q add "$1" Story "$2"; q park "$1" "$3"; q set "$1" "branch=feat/$1"; [ $# -lt 4 ] || q clears-when "$1" "$4"; }

# Nothing spawns, so a requeued ticket stays where the pass put it.
q init cw; q set-batch concurrency=0

# ---- AC2: a worker's park records what clears it --------------------------------------------------
q add C-1 Story A; q set C-1 state=running branch=feat/C-1 session_id=gone
say "AUTOPILOT_PARK: waiting on PR #41, the shared helper" "AUTOPILOT_PARK_CLEARS_WHEN: pr 41 merged" > "$T/state/logs/C-1.log"
q add C-2 Story A; q set C-2 state=running branch=feat/C-2 session_id=gone
say "AUTOPILOT_PARK: waiting on the weather" "AUTOPILOT_PARK_CLEARS_WHEN: when it rains" > "$T/state/logs/C-2.log"
q add C-3 Story A; q set C-3 state=running branch=feat/C-3 session_id=gone
say "AUTOPILOT_PARK_CLEARS_WHEN: pr 3 merged" "AUTOPILOT_PARK: which copy?" > "$T/state/logs/C-3.log"
pr 41 OPEN true
# DS-563: KAN-976's command, a check on a PR's head, and prose no form reads.
q add C-6 Story A; q set C-6 state=running branch=feat/C-6 session_id=gone
say "AUTOPILOT_PARK: waiting on PR 991" "AUTOPILOT_PARK_CLEARS_WHEN: gh pr view 991 --repo acme/widgets --json state reports MERGED" > "$T/state/logs/C-6.log"
q add C-7 Story A; q set C-7 state=running branch=feat/C-7 session_id=gone
say "AUTOPILOT_PARK: waiting on the Flows image build" 'AUTOPILOT_PARK_CLEARS_WHEN: check "Flows image" on pr 874 passes' > "$T/state/logs/C-7.log"
printf '{"headRefOid":"%s","statusCheckRollup":[{"name":"Flows image","status":"IN_PROGRESS","conclusion":""}]}\n' "$(printf d%.0s {1..40})" > "$T/gh/checks-874.json"
q add C-8 Story A; q set C-8 state=running branch=feat/C-8 session_id=gone
say "AUTOPILOT_PARK: waiting on KAN-1086" "AUTOPILOT_PARK_CLEARS_WHEN: KAN-1086's fix PR is merged to main" > "$T/state/logs/C-8.log"

out=$(node "$B/queue.mjs" clears-when C-1 "pr 41 merged" 2>&1); rc=$?
check "queue.mjs clears-when refuses a ticket that is not parked" '[ $rc -ne 0 ] && grep -q "is not parked" <<< "$out"'

# ---- AC4: lane C or D stays; AC6: a failed check or none leaves the park; AC7: VPL-555's case -------
parked D-1 C "which of two layouts?" "ticket ABC-9 done"; jira ABC-9 Done "done"
parked E-1 A "waiting on PR 77" "pr 77 merged"
parked E-2 A "a product call" "none"
parked E-3 A "waiting on ABC-404" "ticket ABC-404 done"
parked E-4 A "waiting on ABC-10" "ticket ABC-10 done"; jira ABC-10 "In Progress" indeterminate
parked V-1 A "set DESK_DEPLOY_ON=local" "variable DESK_DEPLOY_ON set"; q set V-1 draft_pr=699
pr 699 MERGED false; echo '[{"name":"DESK_DEPLOY_ON"}]' > "$T/gh/vars.json"
# DS-349: a park that waits on an Actions run
parked R-1 A "waiting on e2e run 41048026730" "run 41048026730 completed"; run 41048026730 completed failure
parked R-2 A "waiting on e2e run 41048026731" "run 41048026731 completed"; run 41048026731 in_progress ""
parked R-3 A "waiting on e2e run 41048026732" "run 41048026732 completed"
parked W-1 B "waiting on review of #706" "pr 706 ready"; pr 706 OPEN false; echo '{"number":707,"author":{"login":"me"}}' > "$T/gh/merged-feat_W-1"; pr 707 MERGED false
# Tickets whose own PR merged: parked on a step routed to someone else, held for capacity, with
# another PR of its own open, and with a PR that cannot be read.
STEP="Only the code reviewer can post the --full round: lane C"
parked M-1 A "$STEP" "run 41048026730 completed"; q set M-1 result.pr=7001; pr 7001 MERGED false; jira M-1 "In Review" indeterminate
q set M-1 'park.routed={"to":"Joni Park","role":"code-reviewer","account":"acc-joni","at":"2026-12-12T00:00:00.000Z","ask":"post it"}'
q add M-2 Story A; q set M-2 state=triaged branch=feat/M-2 result.pr=7002; pr 7002 MERGED false; q hold M-2 --for "the release goes first"
parked M-3 A "$STEP" "run 41048026730 completed"; q set M-3 result.pr=7003 draft_pr=7004; pr 7003 MERGED false; pr 7004 OPEN true
parked M-4 A "$STEP" "run 41048026730 completed"; q set M-4 result.pr=7005
q add M-5 Story A; q set M-5 state=triaged branch=feat/M-5 result.pr=7005; q hold M-5 --for "the release goes first"
# DS-496: a park on a refused push. A real origin, whose pre-receive hook prints $T/gh/refuse-<branch
# with / as _> and refuses, so git reports it as a worker's push would see it.
git init -q --bare "$T/origin.git"; git -C "$T/repo" remote add origin "$T/origin.git"
cat > "$T/origin.git/hooks/pre-receive" <<EOF
#!/bin/sh
while read -r _ _ ref; do
  f="$T/gh/refuse-\$(echo "\${ref#refs/heads/}" | tr / _)"
  [ -f "\$f" ] && { cat "\$f" >&2; exit 1; }
done
exit 0
EOF
chmod +x "$T/origin.git/hooks/pre-receive"
on_origin(){ git -C "$T/origin.git" rev-parse --verify -q "refs/heads/feat/$1" >/dev/null; }
# pushpark <KEY> <lane> [<clears-when>]
pushpark(){ parked "$1" "$2" "GitHub refused the push of feat/$1 with a 5xx" "${3:-git push origin feat/$1 succeeds}"; git -C "$T/repo" branch "feat/$1"; q set "$1" "worktree=$T/repo"; }
pushpark P-1 A
pushpark P-2 A; echo "Internal Server Error" > "$T/gh/refuse-feat_P-2"
pushpark P-3 A; echo "branch is protected" > "$T/gh/refuse-feat_P-3"
PIN=$(printf a%.0s {1..40})
pushpark P-4 A "git push --force-with-lease=feat/P-4:$PIN origin feat/P-4 succeeds"
pushpark P-5 C
pushpark P-6 A "git push origin feat/other succeeds"
# DS-2124: another author opened a PR for P-12, on a branch of their own, since its push was refused.
pushpark P-12 A
echo '[{"number":1980,"title":"fix(x): P-12 their take","headRefName":"grace/P-12","baseRefName":"main","isCrossRepository":false,"isDraft":false,"author":{"login":"grace"}}]' > "$T/gh/open.json"
# P-8: a ticket's one-off grant for this branch and SHA, with §3's lease row at ask.
HELD=$(git -C "$T/repo" rev-parse HEAD); REWRITTEN=$(git -C "$T/repo" commit-tree "$HELD^{tree}" -m rewritten)
git -C "$T/repo" push -q origin "$HELD:refs/heads/feat/P-8"
pushpark P-8 A "git push --force-with-lease=feat/P-8:$HELD origin feat/P-8 succeeds"; git -C "$T/repo" branch -f feat/P-8 "$REWRITTEN"
q set P-8 "grant={\"step\":\"force-push\",\"branch\":\"feat/P-8\",\"lease\":\"$HELD\",\"at\":\"2026-11-01T00:00:00Z\"}"
# P-9: the same, with a pinned grant (the approved park named the SHA), and P-10 pinned to another SHA.
git -C "$T/repo" push -q origin "$HELD:refs/heads/feat/P-9"
pushpark P-9 A "git push --force-with-lease=feat/P-9:$HELD origin feat/P-9 succeeds"; git -C "$T/repo" branch -f feat/P-9 "$REWRITTEN"
q set P-9 "grant={\"step\":\"force-push\",\"branch\":\"feat/P-9\",\"lease\":\"$HELD\",\"pinned\":true,\"at\":\"2026-11-01T00:00:00Z\"}"
git -C "$T/repo" push -q origin "$HELD:refs/heads/feat/P-10"
pushpark P-10 A "git push --force-with-lease=feat/P-10:$HELD origin feat/P-10 succeeds"; git -C "$T/repo" branch -f feat/P-10 "$REWRITTEN"
# A not-its-own park whose worktree holds a commit of its own draft: O-5's changes only ci.yml, which
# #886 changed too, so #886 covers it; O-6's also changes notes.txt, which #887 did not, so it is its own.
git -C "$T/repo" push -q origin HEAD:refs/heads/main; git -C "$T/repo" fetch -q origin
draft(){ local w="$T/wt-$1"; git -C "$T/repo" worktree add -q -b "feat/$1" "$w" origin/main; shift
  for f in "$@"; do echo "$f draft" > "$w/$f"; done; git -C "$w" add -A; git -C "$w" -c user.email=t@t -c user.name=t commit -qm draft; }
for k in 5 6; do
  if [ "$k" = 6 ]; then draft "O-$k" ci.yml notes.txt; else draft "O-$k" ci.yml; fi
  parked "O-$k" A "its PR #88$((k + 1)) is not its own: PR #88$((k + 1)) is on branch fix/other-88$((k + 1)), not O-$k's branch feat/O-$k. desk takes as a ticket's result only a PR on the branch its worker made"
  q set "O-$k" "worktree=$T/wt-O-$k" "result.pr=88$((k + 1))"
  printf '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-23T12:00:00Z","headRefName":"fix/other-88%s","author":{"login":"someone-else"}}\n' "$((k + 1))" > "$T/gh/pr-88$((k + 1)).json"
  # The PR's files as the paginated API lists them: ci.yml after the first 100, past what gh pr view returns.
  { seq 1 120 | sed 's/^/src\/f/'; echo ci.yml; } > "$T/gh/files-88$((k + 1)).txt"
done
q set P-10 "grant={\"step\":\"force-push\",\"branch\":\"feat/P-10\",\"lease\":\"$PIN\",\"pinned\":true,\"at\":\"2026-11-01T00:00:00Z\"}"
q add C-4 Story A; q set C-4 state=running branch=feat/C-4 session_id=gone
say "AUTOPILOT_PARK: GitHub refused the push of feat/C-4 with a 5xx" "AUTOPILOT_PARK_CLEARS_WHEN: git push -u origin feat/C-4 succeeds" > "$T/state/logs/C-4.log"
# C-5: a force-push park whose question names no SHA, only its clears-when does.
q add C-5 Story A; q set C-5 state=running branch=feat/C-5 session_id=gone
say "AUTOPILOT_PARK: GitHub refused the force-push of feat/C-5 with a 5xx" 'AUTOPILOT_PARK_INPUTS: {"step": "push"}' \
  "AUTOPILOT_PARK_CLEARS_WHEN: git push --force-with-lease=feat/C-5:$PIN origin feat/C-5 succeeds" > "$T/state/logs/C-5.log"
# F-1 asks for a force-push naming no SHA; F-2 has already been refused once; F-3 names the SHA;
# F-4 only mentions one; F-5 is lane C.
for k in F-1 F-2 F-3 F-4 F-5; do l=A; [ "$k" = F-5 ] && l=C; q add "$k" Story "$l"; q set "$k" state=running "branch=feat/$k" session_id=gone; done
q set F-2 'lease_refused={"question":"an earlier park"}'
say "AUTOPILOT_PARK: needs a force-push of feat/F-1, which my settings deny. Approve?" > "$T/state/logs/F-1.log"
say "AUTOPILOT_PARK: needs a force-push of feat/F-2, which my settings deny. Approve?" > "$T/state/logs/F-2.log"
say "AUTOPILOT_PARK: needs a force-push of feat/F-3. Approve?" "AUTOPILOT_PARK_INPUTS: {\"lease\": \"$PIN\"}" > "$T/state/logs/F-3.log"
say "AUTOPILOT_PARK: should I merge rather than force-push?" > "$T/state/logs/F-4.log"
say "AUTOPILOT_PARK: needs a force-push of feat/F-5, which my settings deny. Approve?" > "$T/state/logs/F-5.log"
out=$(node "$B/queue.mjs" clears-when E-2 "when it rains" 2>&1); rc=$?
check "queue.mjs clears-when refuses a condition it cannot read, naming the forms" '[ $rc -ne 0 ] && grep -q "pr <n> merged, pr <n> ready, ticket <KEY> done, variable <NAME> set, run <id> completed, git push origin <branch> succeeds, base contains <branch>, pr <n> reviewed by <login> at head, file <path> exists, ticket <KEY> in <repo> batch, check \"<name>\" on pr <n> passes, commit <sha> on <branch>, gh pr view <n> \[--repo <owner/name>\] reports MERGED, after <ISO time>, lock <class> free, or none" <<< "$out"'
# DS-563 AC4: a worker checks its line before it ends, through queue.mjs or the clears-when.mjs its settings allow.
out=$(node "$B/queue.mjs" clears-when --check "when the fix PR is merged to main" 2>&1); rc=$?
check "DS-563 AC4 queue.mjs clears-when --check on an unreadable line exits non-zero and prints the forms, one a line" \
  '[ $rc -ne 0 ] && grep -q "\"when the fix PR is merged to main\" is not a form a pass reads. The forms:" <<< "$out" && grep -qx "  pr <n> merged" <<< "$out" && grep -qx "  check \"<name>\" on pr <n> passes" <<< "$out" && grep -qx "  none" <<< "$out"'
out=$(node "$B/clears-when.mjs" --check "when the fix PR is merged to main" 2>&1); rc=$?
check "DS-563 AC4 and so does clears-when.mjs --check, which a worker may run" '[ $rc -eq 1 ] && grep -qx "  commit <sha> on <branch>" <<< "$out"'
out=$(node "$B/queue.mjs" clears-when --check "gh pr view 991 --repo acme/widgets --json state reports MERGED" 2>&1); rc=$?
check "DS-563 AC4 a line that reads exits 0, naming what it reads as" '[ $rc -eq 0 ] && [ "$out" = "reads as: PR #991 merged" ]'
out=$(node "$B/clears-when.mjs" --check 'check "Flows image" on pr 874 passes' 2>&1); rc=$?
check "DS-563 AC4 clears-when.mjs --check reads the check form" '[ $rc -eq 0 ] && [ "$out" = "reads as: \"Flows image\" passing on PR #874'"'"'s head" ]'
r=$(node --input-type=module -e "
import { parseClearsWhen, checkCond } from '$B/clears-when.mjs';
import { normaliseRollup, latestPerCheck } from '$B/gate.mjs';
const p = (s, here) => JSON.stringify(parseClearsWhen(s, { here }).cond ?? null);
// As pass.mjs reads them: the latest run of each check on the head.
const roll = (rows, attempts) => ({ checks: () => ({ headRefOid: 'abcdef1234567', checks: latestPerCheck(normaliseRollup(rows)) }), ...(attempts ? { attempt: (job) => attempts[job] ?? null } : {}) });
const run = (id, at, conclusion, job = 1) => ({ name: 'Flows image', workflowName: 'images', status: 'COMPLETED', conclusion, startedAt: at, detailsUrl: 'https://github.com/o/r/actions/runs/' + id + '/job/' + job });
const ok = { __typename: 'CheckRun', name: 'Flows image', status: 'COMPLETED', conclusion: 'SUCCESS', workflowName: 'images' };
const c = { kind: 'checks-pass', pr: 874, checks: ['Flows image', 'Grader image'] };
console.log([
  p('gh pr view 991 --repo o/r --json state reports MERGED'), p('gh pr view 991 --repo o/r --json state reports MERGED', 'O/R'),
  p('gh pr view 991 … reports MERGED'), p('gh pr view 991 --json state -q .state returns \"MERGED\"'),
  p('check \"Flows image\" on pr 874 passes'), p('checks \"Flows image\" and \"Grader image\" on PR #909 pass at its head'),
  p('commit 68d6155aa is an ancestor of origin/feat/bug-1253-press-kit-key-messages'), p('commit 68D6155AA on main'),
  p('KAN-1086s fix PR is merged to main'), p('gh pr view 991 reports OPEN'), p('check Flows image on pr 874 passes'),
  JSON.stringify(checkCond(c, roll([ok, { name: 'Grader image', status: 'COMPLETED', conclusion: 'SUCCESS' }]))),
  JSON.stringify(checkCond(c, roll([ok, { name: 'Grader image', status: 'IN_PROGRESS', conclusion: '' }]))),
  JSON.stringify(checkCond(c, roll([ok]))),
  JSON.stringify(checkCond({ ...c, checks: ['images / Flows image', 'ci/legacy'] }, roll([ok, { __typename: 'StatusContext', context: 'ci/legacy', state: 'FAILURE' }]))),
  JSON.stringify(checkCond(c, { checks: () => { throw new Error('gh pr view 874: HTTP 502'); } })),
  JSON.stringify(checkCond({ kind: 'pr-merged', pr: 991, repo: 'o/r' }, { pr: (n, repo) => ({ state: repo === 'o/r' ? 'MERGED' : 'OPEN' }) })),
  JSON.stringify(checkCond({ ...c, checks: ['Flows image'] }, roll([run(1, '2026-11-01T10:00:00Z', 'FAILURE'), run(2, '2026-11-01T11:00:00Z', 'SUCCESS')]))),
  JSON.stringify(checkCond({ ...c, checks: ['Flows image'] }, roll([run(2, '2026-11-01T11:00:00Z', 'SUCCESS'), run(3, '2026-11-01T12:00:00Z', 'FAILURE')]))),
  JSON.stringify(checkCond({ ...c, checks: ['Flows image'] }, roll([run(46494184344, '2026-11-30T09:00:00Z', 'FAILURE', 11), run(46498092772, '2026-11-30T10:00:00Z', 'SUCCESS', 22), run(46494184344, '2026-11-30T11:00:00Z', 'FAILURE', 33)], { 11: 1, 22: 1, 33: 2 }))),
  p('gh pr view 991 --repo github.com/o/r --json state reports MERGED'), p('gh pr view 991 -R github.com/O/R reports MERGED', 'o/r'),
  JSON.stringify(checkCond(c, roll([ok, { name: 'Grader image', status: 'COMPLETED', conclusion: 'SKIPPED' }]))),
].join('|'));
")
check "DS-563 AC1 a gh pr view command reporting MERGED reads as that PR merged, in the repo it names" \
  '[ "$(cut -d"|" -f1,2 <<< "$r")" = "{\"kind\":\"pr-merged\",\"pr\":991,\"repo\":\"o/r\"}|{\"kind\":\"pr-merged\",\"pr\":991}" ]'
check "DS-563 AC1 with no --repo, or other flags, it is this repo's PR" \
  '[ "$(cut -d"|" -f3,4 <<< "$r")" = "{\"kind\":\"pr-merged\",\"pr\":991}|{\"kind\":\"pr-merged\",\"pr\":991}" ]'
check "DS-563 AC2 the check form reads one quoted name, or several joined by and" \
  '[ "$(cut -d"|" -f5,6 <<< "$r")" = "{\"kind\":\"checks-pass\",\"pr\":874,\"checks\":[\"Flows image\"]}|{\"kind\":\"checks-pass\",\"pr\":909,\"checks\":[\"Flows image\",\"Grader image\"]}" ]'
check "DS-563 a commit on a branch reads, origin/ dropped and the SHA lower-cased" \
  '[ "$(cut -d"|" -f7,8 <<< "$r")" = "{\"kind\":\"commit-on\",\"sha\":\"68d6155aa\",\"branch\":\"feat/bug-1253-press-kit-key-messages\"}|{\"kind\":\"commit-on\",\"sha\":\"68d6155aa\",\"branch\":\"main\"}" ]'
check "DS-563 prose, a state other than MERGED and an unquoted check name read as no form" '[ "$(cut -d"|" -f9,10,11 <<< "$r")" = "null|null|null" ]'
check "DS-563 AC2 every named check green at the head holds" '[ "$(cut -d"|" -f12 <<< "$r")" = "{\"holds\":true,\"note\":\"at abcdef123\"}" ]'
check "DS-563 AC2 one still running, or not run, does not, saying which" \
  '[ "$(cut -d"|" -f13,14 <<< "$r")" = "{\"holds\":false,\"note\":\"\\\"Grader image\\\" is in_progress at abcdef123\"}|{\"holds\":false,\"note\":\"\\\"Grader image\\\" has not run at abcdef123\"}" ]'
check "DS-563 a check named as workflow / job matches, and a failed commit status does not hold" \
  '[ "$(cut -d"|" -f15 <<< "$r")" = "{\"holds\":false,\"note\":\"\\\"ci/legacy\\\" is failure at abcdef123\"}" ]'
check "DS-563 a failed checks read is an error, not holding" '[ "$(cut -d"|" -f16 <<< "$r")" = "{\"error\":\"gh pr view 874: HTTP 502\"}" ]'
check "DS-563 another repo's PR is read in that repo" '[ "$(cut -d"|" -f17 <<< "$r")" = "{\"holds\":true}" ]'
check "DS-563 AC2 only a check's latest run counts, and with no attempt read the pass names the run alone: a failure a later run passed holds, a pass a later run failed does not" \
  '[ "$(cut -d"|" -f18,19 <<< "$r")" = "{\"holds\":true,\"note\":\"at abcdef123, by \\\"Flows image\\\" run 2\"}|{\"holds\":false,\"note\":\"\\\"Flows image\\\" is failure at abcdef123\"}" ]'
check "issue-1966 AC1-3 a re-run attempt of an older run that fails after a newer run passed does not outrank it, and the pass names the run and attempt it judged by" \
  '[ "$(cut -d"|" -f20 <<< "$r")" = "{\"holds\":true,\"note\":\"at abcdef123, by \\\"Flows image\\\" run 46498092772 attempt 1\"}" ]'
check "DS-563 AC1 a --repo with its host is the last two parts, and this repo's stores none" \
  '[ "$(cut -d"|" -f21,22 <<< "$r")" = "{\"kind\":\"pr-merged\",\"pr\":991,\"repo\":\"o/r\"}|{\"kind\":\"pr-merged\",\"pr\":991}" ]'
check "DS-1651 a named check skipped at the head, as CI does on a draft, can never hold, so the park goes to the person" \
  '[ "$(cut -d"|" -f23 <<< "$r")" = "{\"holds\":false,\"never\":\"\\\"Grader image\\\" skipped at abcdef123, as CI does on a draft: it runs only once the PR is undrafted or pushed to\"}" ]'
# DS-1171: a checks-pass on a check the PR does not have, or on a §4 Pre-merge step, and a commit-on or
# checks-pass waiting on the ticket's own commit not yet on origin.
r=$(node --input-type=module -e "
import { checkLine, ownDraftWhy } from '$B/clears-when.mjs';
const checks = [{ name: 'Flows image', workflow: 'images' }, { name: 'tests', workflow: 'tests' }];
const preMerge = [{ name: 'Schema mirror', command: 'apply the PR\'s migrations to staging first' }];
const line = (s, o) => JSON.stringify(checkLine(s, o));
const t = { key: 'K-1', branch: 'feat/K-1', draft_pr: 9 };
const no = () => { throw new Error('git ls-remote: unreachable'); };
console.log([
  line('check \"Nope\" on pr 874 passes', { checks }), line('checks \"Nope\" and \"Also not\" on pr 874 pass', { checks }),
  line('check \"schema mirror\" on pr 874 passes', { checks, preMerge }),
  line('check \"Nope\" on pr 874 passes', { checks: null }), line('check \"Nope\" on pr 874 passes', { checks: [] }),
  line('checks \"images / Flows image\" and \"tests\" on pr 874 pass', { checks, preMerge }),
  ownDraftWhy({ kind: 'commit-on', sha: 'abc1234', branch: 'feat/K-1' }, t, { commitOn: () => ({ holds: false }) }),
  ownDraftWhy({ kind: 'commit-on', sha: 'abc1234', branch: 'feat/K-1' }, t, { commitOn: () => ({ holds: true }) }),
  ownDraftWhy({ kind: 'commit-on', sha: 'abc1234', branch: 'main' }, t, { commitOn: () => ({ holds: false }) }),
  ownDraftWhy({ kind: 'commit-on', sha: 'abc1234', branch: 'feat/K-1' }, t, { commitOn: no }),
  ownDraftWhy({ kind: 'checks-pass', pr: 9, checks: ['tests'] }, t, { unpushed: () => 2 }),
  ownDraftWhy({ kind: 'checks-pass', pr: 9, checks: ['tests'] }, t, { unpushed: () => 0 }),
  ownDraftWhy({ kind: 'checks-pass', pr: 10, checks: ['tests'] }, t, { unpushed: () => 2 }),
  ownDraftWhy({ kind: 'commit-on', sha: 'abc1234', branch: 'feat/K-1' }, t),
  line('check \"db / Schema mirror\" on pr 874 passes', { preMerge }),
  line('check \"ci / Lint / Schema mirror\" on pr 874 passes', { checks: [{ name: 'Lint / Schema mirror', workflow: 'ci' }], preMerge }),
].join('|'));
")
check "DS-1171 AC1 checkLine refuses a check the PR does not have, naming the PR's real checks" \
  '[ "$(cut -d"|" -f1 <<< "$r")" = "{\"ok\":false,\"text\":\"\\\"Nope\\\" is not a check on PR #874: its checks are \\\"Flows image\\\", \\\"tests\\\". Name one of those\"}" ] && grep -qF "\\\"Nope\\\", \\\"Also not\\\" are not checks on PR #874" <<< "$(cut -d"|" -f2 <<< "$r")"'
check "DS-1171 AC2 checkLine refuses a §4 Pre-merge step, naming its host action, case aside" \
  'grep -qF "\"ok\":false" <<< "$(cut -d"|" -f3 <<< "$r")" && grep -qF "Schema mirror\\\" is a §4 Pre-merge step: it goes green only once a person does its host action, apply the PR'"'"'s migrations to staging first" <<< "$(cut -d"|" -f3 <<< "$r")"'
check "DS-1171 AC2 and a pre-merge step written as workflow / name" 'grep -qF "is a §4 Pre-merge step" <<< "$(cut -d"|" -f15 <<< "$r")"'
check "DS-1171 AC2 but not another job whose own name ends that way" 'grep -qF "\"ok\":true" <<< "$(cut -d"|" -f16 <<< "$r")"'
check "DS-1171 AC1 with the checks unread, or none on the PR yet, nothing is refused; a workflow / name and a real name read" \
  '[ "$(cut -d"|" -f4,5 <<< "$r")" = "{\"ok\":true,\"text\":\"reads as: \\\"Nope\\\" passing on PR #874'"'"'s head\"}|{\"ok\":true,\"text\":\"reads as: \\\"Nope\\\" passing on PR #874'"'"'s head\"}" ] && grep -qF "\"ok\":true" <<< "$(cut -d"|" -f6 <<< "$r")"'
check "DS-1171 AC3 a commit on the ticket's own branch not on origin is an own-draft wait" \
  'grep -qF "it waits on K-1'"'"'s own future commit (an own-draft wait): abc1234 is not on origin/feat/K-1, K-1'"'"'s own branch" <<< "$(cut -d"|" -f7 <<< "$r")"'
check "DS-1171 AC3 one already there, one on another branch, or one that cannot be read is left as written" '[ "$(cut -d"|" -f8,9,10 <<< "$r")" = "||" ]'
check "DS-1171 AC3 checks on its own PR with commits its worktree has not pushed are an own-draft wait" \
  'grep -qF "it waits on K-1'"'"'s own future commit (an own-draft wait): PR #9 is K-1'"'"'s own, and its worktree holds 2 commit(s) not pushed" <<< "$(cut -d"|" -f11 <<< "$r")"'
check "DS-1171 AC3 nothing unpushed, another PR, or no facts given is left as written" '[ "$(cut -d"|" -f12,13,14 <<< "$r")" = "||" ]'
out=$(node "$B/clears-when.mjs" --check 'check "Nope" on pr 874 passes' 2>&1); rc=$?
check "DS-1171 AC1 clears-when.mjs --check reads the PR's checks and refuses an unknown one" '[ $rc -eq 1 ] && grep -qF "\"Nope\" is not a check on PR #874: its checks are \"Flows image\"" <<< "$out"'
out=$(node "$B/clears-when.mjs" --check 'check "Schema mirror" on pr 874 passes' 2>&1); rc=$?
check "DS-1171 AC2 and refuses a §4 Pre-merge step from the config" '[ $rc -eq 1 ] && grep -qF "is a §4 Pre-merge step" <<< "$out"'
# DS-542 AC5: a park waiting on main being merged into the batch base.
parked B-1 A "requeue me once main has been merged into the base"
out=$(node "$B/queue.mjs" clears-when B-1 "base contains main" 2>&1); rc=$?
check "DS-542 AC5 queue.mjs clears-when records base contains main on the park" \
  '[ $rc -eq 0 ] && [ "$(field B-1 park.clears_when)" = "{\"kind\":\"base-contains\",\"branch\":\"main\"}" ] && grep -q "B-1: its park clears when the batch base contains main" <<< "$out"'
out=$(node "$B/queue.mjs" clears-when B-1 "base contains main and the hotfix" 2>&1); rc=$?
check "DS-542 AC5 an unknown form is still refused, listing the forms" '[ $rc -ne 0 ] && grep -q "is not one of: .*base contains <branch>, .*or none" <<< "$out"'
q drop B-1
check "DS-496 queue.mjs clears-when stores a push" '[ "$(field P-1 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-1\"}" ]'
check "DS-496 and a lease push, with the SHA it may overwrite" '[ "$(field P-4 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-4\",\"lease\":\"$PIN\"}" ]'
out=$(node "$B/queue.mjs" clears-when E-2 "git push --force-with-lease origin feat/P-4 succeeds" 2>&1); rc=$?
check "DS-496 a lease naming no SHA is refused: a pass would overwrite whatever the tracking ref says" '[ $rc -ne 0 ]'
out=$(node "$B/queue.mjs" clears-when E-2 "git push --force-with-lease=feat/other:$PIN origin feat/P-4 succeeds" 2>&1); rc=$?
check "DS-496 and one whose lease names another branch" '[ $rc -ne 0 ]'
out=$(node "$B/queue.mjs" clears-when E-2 "run abc completed" 2>&1); rc=$?
check "DS-349 AC10 a run id that is not a number is refused, naming the forms" '[ $rc -ne 0 ] && grep -q "\"run abc completed\" is not one of: .*run <id> completed, .*or none" <<< "$out"'
# DS-581: a review by a named account at the PR's head, a file appearing, a ticket queued in another repo's batch.
HEAD_SHA=$(printf b%.0s {1..40}); OLD_SHA=$(printf c%.0s {1..40})
reviews(){ printf '{"headRefOid":"%s","reviews":[{"author":{"login":"%s"},"state":"COMMENTED","commit":{"oid":"%s"}}]}\n' "$HEAD_SHA" "$2" "$3" > "$T/gh/reviews-$1.json"; }
parked RV-1 A "waiting on pullbot's verdict on #3063" "pr 3063 reviewed by agent-pullbot at head"; reviews 3063 agent-pullbot "$HEAD_SHA"
parked RV-2 A "waiting on pullbot's verdict on #3064" "pr 3064 reviewed by agent-pullbot at head"; reviews 3064 agent-pullbot "$OLD_SHA"
parked RV-3 A "waiting on pullbot's verdict on #3065" "pr 3065 reviewed by agent-pullbot at head"
mkdir -p "$T/files/AA-48-recall-capture"; : > "$T/files/AA-48-recall-capture/meet.json"
parked FE-1 A "waiting on the recall capture" "file $T/files/AA-48-recall-capture/meet.json exists"
parked FE-2 A "waiting on the second capture" "file $T/files/AA-48-recall-capture/later.json exists"
mkdir -p "$T/desk/repos/acme__studia-web"; echo '{"tickets":{"SV-3994":{"key":"SV-3994","state":"triaged"}}}' > "$T/desk/repos/acme__studia-web/queue.json"
node --input-type=module -e "import { writeBeat } from '$B/borrow.mjs'; writeBeat('$T/home/.desk-autopilot/acme__studia-web', '$T/desk/repos/acme__studia-web/queue.json');"
parked TQ-1 A "SV-3994 belongs in a studia-web batch" "ticket SV-3994 in studia-web batch"
parked TQ-2 A "SV-3995 belongs in a studia-zendesk batch" "ticket SV-3995 in studia-zendesk batch"
out=$(node "$B/queue.mjs" clears-when E-2 "file ../elsewhere/meet.json exists" 2>&1); rc=$?
check "DS-581 AC5 a relative file path outside the worktree and \$DESK_STATE is refused, naming the paths allowed" \
  '[ $rc -ne 0 ] && grep -q "is outside the ticket.s worktree and \$DESK_STATE: name an absolute path, a path relative to the ticket.s worktree, or \$DESK_STATE/<path>" <<< "$out"'
check "DS-581 AC1 queue.mjs clears-when records a review at the head" '[ "$(field RV-1 park.clears_when)" = "{\"kind\":\"pr-reviewed\",\"pr\":3063,\"login\":\"agent-pullbot\"}" ]'
r=$(node --input-type=module -e "
import { parseClearsWhen, checkCond, condPath, queuedIn } from '$B/clears-when.mjs';
const p = (s) => JSON.stringify(parseClearsWhen(s).cond ?? parseClearsWhen(s).why);
const rv = { reviews: () => ({ headRefOid: 'h1', reviews: [{ author: { login: 'agent-pullbot[bot]' }, commit: { oid: 'h1' } }] }) };
const web = (batch, tickets) => ({ slug: 'acme__studia-web', batch, path: '/q/' + batch, q: { tickets } });
const qi = (queues, live = () => true) => JSON.stringify(checkCond({ kind: 'ticket-queued', ticket: 'SV-1', repo: 'studia-web' }, { queued: (k, r) => queuedIn(k, r, queues, live) }));
console.log([
  p('pr #3063 reviewed by agent-pullbot at head'),
  p('file \$DESK_STATE/fixtures/AA-48/meet.json exists'), p('file out/meet.json exists'), p('file ~/meet.json exists'), p('file \$DESK_STATE/../x exists'),
  p('SV-3994 is queued in a studia-web batch'), p('ticket SV-3994 in acme/studia-web batch'),
  JSON.stringify(checkCond({ kind: 'pr-reviewed', pr: 1, login: 'agent-pullbot' }, rv)),
  JSON.stringify(checkCond({ kind: 'pr-reviewed', pr: 1, login: 'agent-pullbot' }, { reviews: () => { throw new Error('gh pr view 1: HTTP 502'); } })),
  condPath({ kind: 'file-exists', path: 'a/b', root: 'state' }, { worktree: '/w', state: '/s' }), condPath({ kind: 'file-exists', path: 'a/b', root: 'worktree' }, { worktree: '/w', state: '/s' }),
  qi([web('a', {}), web('b', { 'SV-1': {} })]), qi([web('b', { 'SV-1': {} })], () => false), qi([{ slug: 'acme__studia-zendesk', q: { tickets: { 'SV-1': {} } } }]),
  qi([web('a', {}), { slug: 'acme__studia-web', batch: 'c', error: 'torn' }]), qi([web('b', { 'SV-1': {} }), { slug: 'acme__studia-web', batch: 'c', error: 'torn' }]),
  qi([{ slug: 'acme__x__studia-web', q: { tickets: { 'SV-1': {} } } }]),
  JSON.stringify(queuedIn('SV-1', 'acme/studia-web', [{ slug: 'other__acme__studia-web', q: { tickets: { 'SV-1': {} } } }], () => true)),
  JSON.stringify(queuedIn('SV-1', 'ACME/Studia-Web', [web('b', { 'SV-1': {} })], () => true)),
  JSON.stringify(queuedIn('SV-1', 'foo__web', [{ slug: 'acme__foo__web', q: { tickets: { 'SV-1': {} } } }], () => true)),
  JSON.stringify(queuedIn('SV-1', 'acme__studia-web', [web('b', { 'SV-1': {} })], () => true)),
].join('|'));
")
check "DS-581 a bare name that holds __ is still the whole name, and the owner__name slug matches itself" \
  '[[ "$(cut -d"|" -f20 <<< "$r")" == "{\"holds\":true"* ]] && [[ "$(cut -d"|" -f21 <<< "$r")" == "{\"holds\":true"* ]]'
check "DS-581 a repo named by its name is not another whose name only ends the same, nor owner/name one under another owner" \
  '[ "$(cut -d"|" -f17,18 <<< "$r")" = "{\"holds\":false,\"note\":\"no studia-web queue was found on this computer\"}|{\"holds\":false,\"note\":\"no acme/studia-web queue was found on this computer\"}" ]'
check "DS-581 owner/name matches its slug, case aside" '[[ "$(cut -d"|" -f19 <<< "$r")" == "{\"holds\":true"* ]]'
check "DS-581 AC6 a ticket in a running batch of the repo holds" '[ "$(cut -d"|" -f12 <<< "$r")" = "{\"holds\":true,\"note\":\"in acme__studia-web batch b\"}" ]'
check "DS-581 in a batch whose orchestrator is not running, it does not" '[ "$(cut -d"|" -f13 <<< "$r")" = "{\"holds\":false,\"note\":\"in acme__studia-web batch b, whose orchestrator is not running\"}" ]'
check "DS-581 AC7 with no queue of the repo, it does not hold, saying so" '[ "$(cut -d"|" -f14 <<< "$r")" = "{\"holds\":false,\"note\":\"no studia-web queue was found on this computer\"}" ]'
check "DS-581 an unreadable queue of the repo is an error, unless another running batch holds it" \
  '[ "$(cut -d"|" -f15 <<< "$r")" = "{\"error\":\"acme__studia-web batch c'"'"'s queue cannot be read (torn)\"}" ] && [[ "$(cut -d"|" -f16 <<< "$r")" == "{\"holds\":true"* ]]'
check "DS-581 AC1 the review form reads, # optional" '[ "$(cut -d"|" -f1 <<< "$r")" = "{\"kind\":\"pr-reviewed\",\"pr\":3063,\"login\":\"agent-pullbot\"}" ]'
check "DS-581 file paths under \$DESK_STATE and the worktree read, and ~ or a climb out of \$DESK_STATE is refused" \
  '[ "$(cut -d"|" -f2,3 <<< "$r")" = "{\"kind\":\"file-exists\",\"path\":\"fixtures/AA-48/meet.json\",\"root\":\"state\"}|{\"kind\":\"file-exists\",\"path\":\"out/meet.json\",\"root\":\"worktree\"}" ] && [[ "$(cut -d"|" -f4,5 <<< "$r")" == *"is outside the ticket"*"is outside the ticket"* ]]'
check "DS-581 the queued form reads as SV-3994 wrote it, and as owner/name" \
  '[ "$(cut -d"|" -f6,7 <<< "$r")" = "{\"kind\":\"ticket-queued\",\"ticket\":\"SV-3994\",\"repo\":\"studia-web\"}|{\"kind\":\"ticket-queued\",\"ticket\":\"SV-3994\",\"repo\":\"acme/studia-web\"}" ]'
check "DS-581 an app's review, written with its [bot] suffix, counts at the head" '[ "$(cut -d"|" -f8 <<< "$r")" = "{\"holds\":true}" ]'
check "DS-581 AC8 a failed reviews read is an error, not holding" '[ "$(cut -d"|" -f9 <<< "$r")" = "{\"error\":\"gh pr view 1: HTTP 502\"}" ]'
check "DS-581 a file path is read under \$DESK_STATE or the worktree" '[ "$(cut -d"|" -f10,11 <<< "$r")" = "/s/a/b|/w/a/b" ]'
# A file condition read against its park's question.
r=$(node --input-type=module -e "
import { withQuestion } from '$B/clears-when.mjs';
const w = (cond, q) => JSON.stringify(withQuestion(cond, q, { state: '/h/.desk-autopilot/acme__w', home: '/h' }));
const rel = { kind: 'file-exists', path: 'fixtures/DS-776/compare-pass.txt', root: 'worktree' };
console.log([
  w(rel, 'Please run compare_pass.sh on the host and save its output to ~/.desk-autopilot/acme__w/fixtures/DS-776/compare-pass.txt.'),
  w(rel, 'Waiting on the evidence run, which writes /elsewhere/DS-776/compare-pass.txt'),
  w(rel, 'Waiting on the evidence run to write fixtures/DS-776/compare-pass.txt'),
  w(rel, 'Which copy should the heading use?'),
  w({ kind: 'pr-merged', pr: 5 }, 'Please save it to out/x.txt'),
  w({ kind: 'file-exists', path: '/h/.desk-autopilot/acme__w/fixtures/a.json', root: 'abs' }, 'Could you save it as \`\$DESK_STATE/fixtures/a.json\`?'),
  w({ kind: 'file-exists', path: 'fixtures/meet.json', root: 'worktree' }, 'Please save the capture to out/meet.json'),
].join('|'));
")
check "DS-807 AC4 a relative clears-when looks where the question's ~/ path under the state directory says, and is the person's where it asks them" \
  '[ "$(cut -d"|" -f1 <<< "$r")" = "{\"ok\":true,\"cond\":{\"kind\":\"file-exists\",\"path\":\"fixtures/DS-776/compare-pass.txt\",\"root\":\"state\",\"person\":true}}" ]'
check "DS-807 AC4 AC3 an absolute path a script writes is looked at there, and is not the person's" \
  '[ "$(cut -d"|" -f2 <<< "$r")" = "{\"ok\":true,\"cond\":{\"kind\":\"file-exists\",\"path\":\"/elsewhere/DS-776/compare-pass.txt\",\"root\":\"abs\"}}" ]'
check "DS-807 AC3 the same path a script writes, a question naming no file, and any other condition are kept as given" \
  '[ "$(cut -d"|" -f3,4,5 <<< "$r")" = "{\"ok\":true,\"cond\":{\"kind\":\"file-exists\",\"path\":\"fixtures/DS-776/compare-pass.txt\",\"root\":\"worktree\"}}|{\"ok\":true,\"cond\":{\"kind\":\"file-exists\",\"path\":\"fixtures/DS-776/compare-pass.txt\",\"root\":\"worktree\"}}|{\"ok\":true,\"cond\":{\"kind\":\"pr-merged\",\"pr\":5}}" ]'
check "DS-807 an absolute path under the state directory is the question's \$DESK_STATE one" \
  '[ "$(cut -d"|" -f6 <<< "$r")" = "{\"ok\":true,\"cond\":{\"kind\":\"file-exists\",\"path\":\"/h/.desk-autopilot/acme__w/fixtures/a.json\",\"root\":\"abs\",\"person\":true}}" ]'
check "DS-807 AC4 a relative path the question contradicts with another relative one is refused, saying the two paths differ" \
  '[[ "$(cut -d"|" -f7 <<< "$r")" == "{\"ok\":false,\"why\":\"the question names \\\"out/meet.json\\\" and the clears-when \\\"fixtures/meet.json\\\": the two paths differ"* ]]'
r=$(node --input-type=module -e "
import { withQuestion } from '$B/clears-when.mjs';
const w = (cond, q) => { const r = withQuestion(cond, q, { state: '/h/.desk-autopilot/acme__w', home: '/h' }); return r.ok ? [r.cond.root, r.cond.path, !!r.cond.person].join(' ') : r.why; };
const rel = { kind: 'file-exists', path: 'fixtures/DS-776/compare-pass.txt', root: 'worktree' };
const mov = { kind: 'file-exists', path: 'fixtures/Screen Recording.mov', root: 'worktree' };
console.log([
  w(rel, 'Please copy /tmp/DS-776/compare-pass.txt to \$DESK_STATE/fixtures/DS-776/compare-pass.txt'),
  w({ kind: 'file-exists', path: 'fixtures/X/out.txt', root: 'state' }, 'Please save it to ~/.desk-autopilot/<slug>/fixtures/X/out.txt'),
  w(mov, 'Please save the recording to \"\$DESK_STATE/fixtures/Screen Recording.mov\".'),
  w(mov, 'Please save it to ~/.desk-autopilot/acme__w/fixtures/Screen\\\\ Recording.mov'),
  w(rel, 'The nightly job needs it to write \$DESK_STATE/fixtures/DS-776/compare-pass.txt'),
  w(rel, 'Waiting on CI: run 991 writes \$DESK_STATE/fixtures/DS-776/compare-pass.txt'),
  w(rel, 'Please run the check once the worker saves \$DESK_STATE/fixtures/DS-776/compare-pass.txt'),
  w(rel, 'Waiting on runs that write /a/compare-pass.txt and /b/compare-pass.txt'),
  w(rel, 'This needs Ben to save its output to \$DESK_STATE/fixtures/DS-776/compare-pass.txt. Then the check reruns.'),
  w(rel, 'Please run the export and, after it finishes, save the output to \$DESK_STATE/fixtures/DS-776/compare-pass.txt'),
  w(rel, 'Please copy the export to /tmp/delivery/compare-pass.txt from \$DESK_STATE/staging/compare-pass.txt'),
  w(rel, 'Please save the export to \\\${DESK_STATE}/fixtures/DS-776/compare-pass.txt'),
].join('|'));
")
check "DS-807 AC1 a further step of the same request after a timing clause is still the person's" '[ "$(cut -d"|" -f10 <<< "$r")" = "state fixtures/DS-776/compare-pass.txt true" ]'
check "DS-807 AC4 a copy's destination is looked at, never the path it copies from" '[ "$(cut -d"|" -f11 <<< "$r")" = "abs /tmp/delivery/compare-pass.txt true" ]'
check "DS-807 AC4 a \${DESK_STATE} path is a place, not a placeholder" '[ "$(cut -d"|" -f12 <<< "$r")" = "state fixtures/DS-776/compare-pass.txt true" ]'
check "DS-807 AC4 a copy request looks at the \$DESK_STATE copy, not its source" '[ "$(cut -d"|" -f1 <<< "$r")" = "state fixtures/DS-776/compare-pass.txt true" ]'
check "DS-807 AC4 an absolute or \$DESK_STATE clears-when is kept when the question's path is a placeholder, and is still the person's" \
  '[ "$(cut -d"|" -f2 <<< "$r")" = "state fixtures/X/out.txt true" ]'
check "DS-807 AC1 a quoted or escaped path with a space is the question's file" \
  '[ "$(cut -d"|" -f3,4 <<< "$r")" = "state fixtures/Screen Recording.mov true|state fixtures/Screen Recording.mov true" ]'
check "DS-807 AC3 a file a job, a run or the worker makes is not the person's" \
  '[ "$(cut -d"|" -f5,6,7 <<< "$r")" = "state fixtures/DS-776/compare-pass.txt false|state fixtures/DS-776/compare-pass.txt false|state fixtures/DS-776/compare-pass.txt false" ]'
check "DS-807 AC4 a question naming two places for the file is refused, naming both" \
  '[[ "$(cut -d"|" -f8 <<< "$r")" == "the question names \"/a/compare-pass.txt\", \"/b/compare-pass.txt\" and the clears-when \"fixtures/DS-776/compare-pass.txt\": it names more than one place"* ]]'
check "DS-807 AC1 a question asking the person by name is theirs" '[ "$(cut -d"|" -f9 <<< "$r")" = "state fixtures/DS-776/compare-pass.txt true" ]'
# A park waiting on its answer file, whose question asks for no step.
r=$(node --input-type=module -e "
import { personClears, withQuestion } from '$B/clears-when.mjs';
const w = (cond, q) => { const r = withQuestion(cond, q, { state: '/h/.desk-autopilot/acme__w', home: '/h' }); return r.ok ? [r.cond.root, r.cond.path, !!r.cond.person].join(' ') : r.why; };
const q = 'Which SLA tier should the escalation macro use, gold or platinum?';
console.log([
  personClears({ kind: 'file-exists', path: 'answers/SV-2295.txt', root: 'state' }, q),
  personClears({ kind: 'file-exists', path: 'fixtures/SV-2295/out.txt', root: 'state' }, q),
  personClears({ kind: 'file-exists', path: 'answers/SV-2295.txt', root: 'worktree' }, q),
  w({ kind: 'file-exists', path: '/h/.desk-autopilot/acme__w/answers/SV-2295.txt', root: 'abs' }, q),
  w({ kind: 'file-exists', path: 'answers/SV-2295.txt', root: 'state' }, 'Waiting on the answer in \$DESK_STATE/answers/SV-2295.txt'),
  w({ kind: 'file-exists', path: 'fixtures/SV-2295/out.txt', root: 'state' }, q),
].join('|'));
")
check "DS-1095 AC1 a file under the state directory's answers/ is the person's, whatever the question says" '[ "$(cut -d"|" -f1 <<< "$r")" = "true" ]'
check "DS-1095 AC1 another state file, or an answers/ folder in the worktree, is not" '[ "$(cut -d"|" -f2,3 <<< "$r")" = "false|false" ]'
check "DS-1095 AC1 an answer file is recorded the person's, by an absolute path too" \
  '[ "$(cut -d"|" -f4,5 <<< "$r")" = "abs /h/.desk-autopilot/acme__w/answers/SV-2295.txt true|state answers/SV-2295.txt true" ]'
check "DS-1095 a state file a question asks no step for is still recorded the pass's" '[ "$(cut -d"|" -f6 <<< "$r")" = "state fixtures/SV-2295/out.txt false" ]'
check "DS-349 queue.mjs clears-when stores a run" '[ "$(field R-1 park.clears_when)" = "{\"kind\":\"run-completed\",\"run\":41048026730}" ]'
check "queue.mjs clears-when stores the condition on the park" '[ "$(field D-1 park.clears_when)" = "{\"kind\":\"ticket-done\",\"ticket\":\"ABC-9\"}" ]'
# A condition only the parked ticket's own draft leaving draft or merging makes hold is refused.
draft(){ q set "$1" "pr_status={\"pr\":$2,\"state\":\"OPEN\",\"isDraft\":$3}"; }
parked DR-1 A "the Review gate is red on #3085"; draft DR-1 3085 true
out=$(node "$B/queue.mjs" clears-when DR-1 "pr 3085 ready" 2>&1); rc=$?
check "DS-582 AC1 its own draft PR leaving draft is refused, saying the park keeps it in draft, and nothing is recorded" \
  '[ $rc -ne 0 ] && grep -q "PR #3085 is DR-1.s own draft, and the park itself keeps it in draft" <<< "$out" && grep -q "Nothing was recorded" <<< "$out" && [ "$(field DR-1 park.clears_when)" = null ]'
out=$(node "$B/queue.mjs" clears-when DR-1 "pr 3085 merged" 2>&1); rc=$?
check "DS-582 AC2 and so is it merging" '[ $rc -ne 0 ] && grep -q "PR #3085 is DR-1.s own draft, and the park itself keeps it in draft" <<< "$out" && [ "$(field DR-1 park.clears_when)" = null ]'
out=$(node "$B/queue.mjs" clears-when DR-1 "pr 3090 ready" 2>&1); rc=$?
check "DS-582 AC4 another ticket's draft PR is accepted" '[ $rc -eq 0 ] && [ "$(field DR-1 park.clears_when)" = "{\"kind\":\"pr-ready\",\"pr\":3090}" ]'
parked DR-2 A "waiting on a merge of #3086"; draft DR-2 3086 false
out=$(node "$B/queue.mjs" clears-when DR-2 "pr 3086 merged" 2>&1); rc=$?
check "DS-582 AC5 its own PR out of draft merging is accepted" '[ $rc -eq 0 ] && [ "$(field DR-2 park.clears_when)" = "{\"kind\":\"pr-merged\",\"pr\":3086}" ]'
parked DR-3 A "waiting on #3087"
out=$(node "$B/queue.mjs" clears-when DR-3 "pr 3087 ready" 2>&1); rc=$?
check "DS-582 AC6 with no recorded PR it is accepted" '[ $rc -eq 0 ] && [ "$(field DR-3 park.clears_when)" = "{\"kind\":\"pr-ready\",\"pr\":3087}" ]'
q drop DR-1; q drop DR-2; q drop DR-3
q add C-10 Story A; q set C-10 state=running branch=feat/C-10 session_id=gone; draft C-10 3085 true
say "AUTOPILOT_PARK: the Review gate is red on #3085" "AUTOPILOT_PARK_CLEARS_WHEN: PR #3085 out of draft" > "$T/state/logs/C-10.log"
# DS-1171: CK-1 waits on a check PR #874 does not have, CK-2 on a §4 Pre-merge step; CK-3 on a commit of
# its own branch not on origin, CK-4 on checks of its own PR #875 with a commit its worktree has not
# pushed, and CK-5 on its own PR #876 with nothing unpushed, which is recorded as written.
for k in 1 2 3 4 5; do q add "CK-$k" Story A; q set "CK-$k" state=running "branch=feat/CK-$k" session_id=gone; done
say "AUTOPILOT_PARK: waiting on the Nope build" 'AUTOPILOT_PARK_CLEARS_WHEN: check "Nope" on pr 874 passes' > "$T/state/logs/CK-1.log"
say "AUTOPILOT_PARK: waiting on the schema mirror" 'AUTOPILOT_PARK_CLEARS_WHEN: check "Schema mirror" on pr 874 passes' > "$T/state/logs/CK-2.log"
MAIN_SHA=$(git -C "$T/repo" rev-parse origin/main)
for k in 3 4 5; do git -C "$T/repo" worktree add -q -b "feat/CK-$k" "$T/wt-CK-$k" origin/main; q set "CK-$k" "worktree=$T/wt-CK-$k"; done
for k in 3 4; do git -C "$T/wt-CK-$k" commit -q --allow-empty -m unpushed; done
say "AUTOPILOT_PARK: waiting on my fix to land" "AUTOPILOT_PARK_CLEARS_WHEN: commit $(git -C "$T/wt-CK-3" rev-parse --short HEAD) on feat/CK-3" > "$T/state/logs/CK-3.log"
for k in 4 5; do q set "CK-$k" "draft_pr=87$((k + 1))"
  say "AUTOPILOT_PARK: waiting on CI" "AUTOPILOT_PARK_CLEARS_WHEN: check \"tests\" on pr 87$((k + 1)) passes" > "$T/state/logs/CK-$k.log"
  printf '{"headRefOid":"%s","statusCheckRollup":[{"name":"tests","status":"IN_PROGRESS","conclusion":""}]}\n' "$MAIN_SHA" > "$T/gh/checks-87$((k + 1)).json"; done
# A park asking the person to save a file, recorded by queue.mjs and by a worker's lines.
parked FP-1 A "Please run compare_pass.sh on the host and save its output to \$DESK_STATE/fixtures/FP-1/compare-pass.txt" "file fixtures/FP-1/compare-pass.txt exists"
parked FP-2 A "Please save the capture to out/meet.json"
out=$(node "$B/queue.mjs" clears-when FP-2 "file fixtures/meet.json exists" 2>&1); rc=$?
check "DS-807 AC4 queue.mjs clears-when refuses a path the question contradicts, saying the two paths differ, and records nothing" \
  '[ $rc -ne 0 ] && grep -q "the two paths differ" <<< "$out" && grep -q "Nothing was recorded" <<< "$out" && [ "$(field FP-2 park.clears_when)" = null ]'
check "DS-807 AC4 queue.mjs clears-when looks where the question's \$DESK_STATE path says, marked the person's" \
  '[ "$(field FP-1 park.clears_when)" = "{\"kind\":\"file-exists\",\"path\":\"fixtures/FP-1/compare-pass.txt\",\"root\":\"state\",\"person\":true}" ]'
parked FP-3 A "Please save the export to \$DESK_STATE/fixtures/FP-3/export.csv"
out=$(node "$B/queue.mjs" clears-when FP-3 "file fixtures/FP-3/export.csv exists" 2>&1)
check "DS-807 AC4 queue.mjs clears-when says the path it recorded, and that the person makes it" \
  'grep -qF "FP-3: its park clears when file \$DESK_STATE/fixtures/FP-3/export.csv exists, which the person makes" <<< "$out"'
q drop FP-3
q add C-11 Story A; q set C-11 state=running branch=feat/C-11 session_id=gone
say "AUTOPILOT_PARK: Please save the export to $T/state/fixtures/C-11/export.csv" "AUTOPILOT_PARK_CLEARS_WHEN: file fixtures/C-11/export.csv exists" > "$T/state/logs/C-11.log"
q add C-12 Story A; q set C-12 state=running branch=feat/C-12 session_id=gone
say "AUTOPILOT_PARK: Please save the export to out/export.csv" "AUTOPILOT_PARK_CLEARS_WHEN: file fixtures/export.csv exists" > "$T/state/logs/C-12.log"

# #1290: a park on another author's PR on another branch merging, with no work of its own, is done by it;
# one on its own branch's PR is requeued as before.
parked O-1 A "PR #880 fixes the same thing" "pr 880 merged"
printf '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-23T10:00:00Z","headRefName":"fix/other-880","author":{"login":"someone-else"}}\n' > "$T/gh/pr-880.json"
# #1294: H-1 held behind O-1 is released once O-1 is done by #880; O-4, parked as not its own before
# such a park was settled, is done by its PR once that merged.
q add H-1 Story A; q set H-1 state=triaged; q hold H-1 O-1
# H-2 is held behind R-9, requeued after an earlier round merged (its merged_at kept) and done again on a
# PR still open: that earlier merge does not release H-2.
q add R-9 Story A; q set R-9 state=done result.pr=884 merged_at=2026-01-01T00:00:00Z; pr 884 OPEN false
q add H-2 Story A; q set H-2 state=triaged; q hold H-2 R-9
# H-3 is held behind R-8, once done by #880 and then done again on its own PR #885, still open: its old
# done_by does not release H-3.
q add R-8 Story A; q set R-8 state=done result.pr=885 merged_at=2026-01-01T00:00:00Z 'done_by={"pr":880,"why":"x"}'; pr 885 OPEN false
q add H-3 Story A; q set H-3 state=triaged; q hold H-3 R-8
parked O-4 A "its PR #883 is not its own: PR #883 is on branch fix/other-883, not O-4's branch feat/O-4. desk takes as a ticket's result only a PR on the branch its worker made"; q set O-4 result.pr=883
# A step still owed after its merge keeps O-4 out of the archive, so it can be requeued below.
q set O-4 'follow_on=[{"step":"tell the team it shipped","row":null}]'
printf '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-23T11:00:00Z","headRefName":"fix/other-883","author":{"login":"someone-else"}}\n' > "$T/gh/pr-883.json"
parked O-2 A "waiting on my PR #881" "pr 881 merged"
printf '{"state":"MERGED","isDraft":false,"headRefName":"feat/O-2","author":{"login":"someone-else"}}\n' > "$T/gh/pr-881.json"
# DS-1967: O-7 and O-8 wait on merged PRs of O-9's. #889 names O-9 alone; #890 names O-8 too, in its body.
other_pr(){ printf '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-23T13:00:00Z","headRefName":"fix/O-9-%s","title":"fix(x): O-9 a helper","body":"%s","author":{"login":"me"}}\n' "$1" "$2" > "$T/gh/pr-$1.json"; }
parked O-7 A "waiting for O-9's PR #889, which this builds on" "pr 889 merged"; other_pr 889 "Adds the helper."
parked O-8 A "waiting for O-9's PR #890" "pr 890 merged"; other_pr 890 "Adds the helper, and does O-8."
# DS-1093: after a time. TA-1 waits on one two days off, TA-2 on one gone. Each transient park a worker
# names with no condition is harvested as a timer: TW-1 a usage reset in 3 hours, TW-2 a CI run, TW-3 a
# reset as resetText prints it three days off, TW-4 its own after line three days off, TW-5 the run its
# last park cleared on, TW-6 a reset it asks the person to wait out by running a command.
at(){ node -e 'console.log(new Date(Date.now() + Number(process.argv[1]) * 3600e3).toISOString().slice(0, Number(process.argv[2] || 24)))' "$@"; }
parked TA-1 A "waiting for the usage reset" "after $(at 48 19)Z"
parked TA-2 A "waiting for the usage reset" "after 2020-01-01T00:00:00Z"
for k in TW-1 TW-2 TW-3 TW-4 TW-5 TW-6; do q add "$k" Story A; q set "$k" state=running "branch=feat/$k" session_id=gone; done
RESET=$(at 3 19)Z; FAR=$(at 72 16); FAR=${FAR/T/ }
say "AUTOPILOT_PARK: codex is out of usage: its usage limit resets at $RESET. Not reached: the review, the PR" > "$T/state/logs/TW-1.log"
say "AUTOPILOT_PARK: waiting for CI run 41048026799 to finish before the Stage 4b review. Not reached: the PR" "AUTOPILOT_PARK_CLEARS_WHEN: none" > "$T/state/logs/TW-2.log"
say "AUTOPILOT_PARK: stopped at the weekly usage limit, which resets at $FAR UTC" > "$T/state/logs/TW-3.log"
say "AUTOPILOT_PARK: waiting for the usage reset" "AUTOPILOT_PARK_CLEARS_WHEN: after $(at 72 19)Z" > "$T/state/logs/TW-4.log"
q set TW-5 'prev_park={"question":"waiting on run 41048026798","clears_when":{"kind":"run-completed","run":41048026798}}'
say "AUTOPILOT_PARK: waiting on run 41048026798 again: it passed but the evidence is missing" > "$T/state/logs/TW-5.log"
say "AUTOPILOT_PARK: the rate limit resets at $RESET; please run desk-env mem status first" > "$T/state/logs/TW-6.log"
# DS-1094: a gh rate limit named with no reset waits out the one gh api rate_limit reads, two hours off.
q add TW-7 Story A; q set TW-7 state=running branch=feat/TW-7 session_id=gone
say "AUTOPILOT_PARK: gh pr create failed: HTTP 403: API rate limit exceeded for user ID 111733264. Not reached: the PR, the Jira comment" > "$T/state/logs/TW-7.log"
# DS-1344: TW-8 SV-4166's wording of a GitHub limit; TW-9 a GitHub 502, its first backoff; TW-10 a
# 502 again after one backoff, its second, though two answered parks came first (round 3); TW-11 a limit
# again after three timers in a row, for the person; TW-12 a 502 after a usage-limit timer and two
# answered parks, its first backoff.
for k in TW-8 TW-9 TW-10 TW-11 TW-12; do q add "$k" Story A; q set "$k" state=running "branch=feat/$k" session_id=gone; done
say "AUTOPILOT_PARK: GitHub's API rate limit blocked updating PR #4021's description and posting its self-review. Re-run both from pr-body.md and pullbot-review.md in the worktree once the limit resets. Not reached: the Jira comment" > "$T/state/logs/TW-8.log"
say "AUTOPILOT_PARK: GitHub returned HTTP 502 on gh pr edit; re-run it once GitHub recovers. Not reached: the Jira comment" > "$T/state/logs/TW-9.log"
q set TW-10 'prev_park={"question":"GitHub returned HTTP 502 on gh pr edit","round":3,"clears_when":{"kind":"after","at":"2026-12-01T08:05:00.000Z","github_wait":1}}'
say "AUTOPILOT_PARK: GitHub returned HTTP 503 on gh pr edit again. Not reached: the Jira comment" > "$T/state/logs/TW-10.log"
q set TW-11 'prev_park={"question":"GitHub'"'"'s API rate limit blocked gh pr create","round":3,"clears_when":{"kind":"after","at":"2026-12-01T08:45:00.000Z","github_wait":3}}'
say "AUTOPILOT_PARK: GitHub's API rate limit blocked gh pr create again. Not reached: the PR" "AUTOPILOT_PARK_CLEARS_WHEN: when GitHub feels better" > "$T/state/logs/TW-11.log"
q set TW-12 'prev_park={"question":"Codex usage limit; it resets at 2026-12-01 08:00 UTC","round":3,"clears_when":{"kind":"after","at":"2026-12-01T08:00:00.000Z"}}'
say "AUTOPILOT_PARK: GitHub returned HTTP 502 on gh pr edit. Not reached: the Jira comment" > "$T/state/logs/TW-12.log"
GH_RESET=$(( $(date +%s) + 7200 )); echo "$GH_RESET" > "$T/gh/rate-reset"
GH_RESET_ISO=$(node -e 'console.log(new Date(Number(process.argv[1]) * 1000).toISOString())' "$GH_RESET")
BEFORE=$(node -e 'console.log(Date.now())')
out=$(node "$B/pass.mjs" 2>&1)
AFTER=$(node -e 'console.log(Date.now())')
check "#1290 a park on another branch's PR merging is done by it, with no requeue and no result PR" \
  '[ "$(field O-1 state)" = "\"done\"" ] && [ "$(field O-1 done_by.pr)" = 880 ] && [ "$(field O-1 result.pr)" = null ] && [ "$(field O-1 park)" = null ] && grep -qF "O-1: \"PR #880 merged\" holds, and #880 is not its own (PR #880 is on branch fix/other-880, not O-1'"'"'s branch feat/O-1) with no work of its own beside it: recorded done by #880, no worker spawned" <<< "$out" && ! grep -q "\[spawn\] ticket=O-1" <<< "$out"'
check "#1294 a ticket held behind one done by another's PR is released" \
  '[ "$(field O-1 merged_at)" = "\"2026-11-23T10:00:00Z\"" ] && [ "$(field H-1 state)" = "\"triaged\"" ] && [ "$(field H-1 held_by)" = null ] && grep -q "released: H-1, every blocker merged (O-1)" <<< "$out"'
check "#1294 an earlier round's merged_at does not release what is held behind a ticket whose PR is still open" '[ "$(field H-2 state)" = "\"parked\"" ] && [ "$(field H-2 held_by)" = "\"R-9\"" ] && ! grep -q "released: H-2" <<< "$out"'
check "#1294 an old done_by does not release what is held behind a ticket done again on its own PR, still open" '[ "$(field H-3 state)" = "\"parked\"" ] && ! grep -q "released: H-3" <<< "$out"'
check "#1294 a not-its-own park whose PR merged is done by it, its foreign result PR cleared" \
  '[ "$(field O-4 state)" = "\"done\"" ] && [ "$(field O-4 done_by.pr)" = 883 ] && [ "$(field O-4 result.pr)" = null ] && [ "$(field O-4 merged_at)" = "\"2026-11-23T11:00:00Z\"" ] && grep -qF "O-4: \"PR #883 merged\" holds, and #883 is not its own" <<< "$out"'
check "a not-its-own park whose commits change only files its merged PR changed is done by it, its worktree kept" \
  '[ "$(field O-5 state)" = "\"done\"" ] && [ "$(field O-5 done_by.pr)" = 886 ] && [ -d "$T/wt-O-5" ] && grep -qF "O-5: \"PR #886 merged\" holds, and #886 is not its own (PR #886 is on branch fix/other-886, not O-5'"'"'s branch feat/O-5), and its 1 commit(s) past main change only files #886 changed (ci.yml): recorded done by #886, no worker spawned; its worktree was left" <<< "$out"'
check "one whose commits change a file its merged PR did not is its own work: left parked" '[ "$(field O-6 state)" = "\"parked\"" ] && [ "$(field O-6 done_by)" = null ]'
check "DS-1967 AC1 a park on a PR that names another ticket and not this one is requeued once it merges, not recorded done" \
  '[ "$(field O-7 state)" = "\"triaged\"" ] && [ "$(field O-7 done_by)" = null ] && [ "$(field O-7 merged_at)" = null ] && grep -qF "O-7: \"PR #889 merged\" holds, and #889 names O-9 and not O-7, so its own work is still to do: requeued" <<< "$out"'
check "DS-1967 AC2 one whose merged PR names this ticket too is recorded done by it" '[ "$(field O-8 state)" = "\"done\"" ] && [ "$(field O-8 done_by.pr)" = 890 ]'
check "#1290 a park on its own branch's PR merging is requeued as before" '[ "$(field O-2 state)" = "\"triaged\"" ] && grep -qF "O-2: \"PR #881 merged\" holds: requeued" <<< "$out"'
check "DS-269 AC2 a worker's park records its condition" '[ "$(field C-1 state)" = "\"parked\"" ] && [ "$(field C-1 park.clears_when)" = "{\"kind\":\"pr-merged\",\"pr\":41}" ]'
check "DS-563 AC3 an unreadable condition is kept for the decider to restate, and reported" \
  '[ "$(field C-2 park.clears_when.kind)" = "\"unreadable\"" ] && [ "$(field C-2 park.clears_when.text)" = "\"when it rains\"" ] && grep -q "C-2: unreadable clears-when (\"when it rains\" is not one of.*), kept for the decider to restate" <<< "$out"'
check "DS-563 AC1 KAN-976's gh pr view command is recorded as PR 991 merged" '[ "$(field C-6 park.clears_when)" = "{\"kind\":\"pr-merged\",\"pr\":991}" ]'
check "DS-563 AC2 a check line is recorded as that check passing, and waits while it runs" \
  '[ "$(field C-7 park.clears_when)" = "{\"kind\":\"checks-pass\",\"pr\":874,\"checks\":[\"Flows image\"]}" ] && [ "$(field C-7 state)" = "\"parked\"" ] && grep -q "C-7: waiting on ..Flows image. passing on PR #874.s head. (.Flows image. is in_progress at ddddddddd): left parked" <<< "$out"'
check "DS-563 AC3 prose is kept for the decider, not checked and not none" '[ "$(field C-8 park.clears_when.kind)" = "\"unreadable\"" ] && [ "$(field C-8 state)" = "\"parked\"" ]'
check "DS-582 AC3 a worker's line on its own draft leaving draft is recorded none, and the report names why" \
  '[ "$(field C-10 state)" = "\"parked\"" ] && [ "$(field C-10 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -q "C-10: clears-when \"PR #3085 out of draft\" recorded as none, to wait for an answer: PR #3085 is C-10.s own draft, and the park itself keeps it in draft" <<< "$out"'
check "DS-1171 AC1 a worker's check the PR does not have is kept for the decider to restate, naming the PR's checks" \
  '[ "$(field CK-1 park.clears_when.kind)" = "\"unreadable\"" ] && grep -qF "CK-1: unreadable clears-when (\"Nope\" is not a check on PR #874: its checks are \"Flows image\". Name one of those), kept for the decider to restate" <<< "$out"'
check "DS-1171 AC2 a worker's check on a §4 Pre-merge step is recorded none, for the person, naming the host action" \
  '[ "$(field CK-2 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -qF "CK-2: clears-when \"check \"Schema mirror\" on pr 874 passes\" recorded as none, to wait for an answer: \"Schema mirror\" is a §4 Pre-merge step: it goes green only once a person does its host action, apply the PR'"'"'s migrations to staging first" <<< "$out"'
check "DS-1171 AC3 a commit of its own branch not on origin is recorded none, as an own-draft wait" \
  '[ "$(field CK-3 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -qF "CK-3: clears-when \"commit" <<< "$out" && grep -qF "recorded as none, to wait for an answer: it waits on CK-3'"'"'s own future commit (an own-draft wait)" <<< "$out"'
check "DS-1171 AC3 checks on its own PR with an unpushed commit are recorded none, as an own-draft wait" \
  '[ "$(field CK-4 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -qF "CK-4: clears-when \"check \"tests\" on pr 875 passes\" recorded as none, to wait for an answer: it waits on CK-4'"'"'s own future commit (an own-draft wait): PR #875 is CK-4'"'"'s own, and its worktree holds 1 commit(s) not pushed" <<< "$out"'
check "DS-1171 AC3 checks on its own PR with nothing unpushed are recorded as written" \
  '[ "$(field CK-5 park.clears_when)" = "{\"kind\":\"checks-pass\",\"pr\":876,\"checks\":[\"tests\"]}" ]'
r=$(node --input-type=module -e "
import { settlesByScript } from '$B/batch-state.mjs';
const q = JSON.parse((await import('node:fs')).readFileSync('$DESK_QUEUE', 'utf8'));
console.log([settlesByScript(q.tickets['C-8']), settlesByScript(q.tickets['E-2'])].join('|'));
")
check "DS-563 AC3 a park waiting on its restate is not yet the person's (digest and needs-you leave it out), and one recorded none is" '[ "$r" = "true|false" ]'
check "DS-807 AC4 a worker's relative clears-when is recorded where its question's path says, marked the person's" \
  '[ "$(field C-11 park.clears_when)" = "{\"kind\":\"file-exists\",\"path\":\"fixtures/C-11/export.csv\",\"root\":\"state\",\"person\":true}" ] && grep -qF "C-11: clears-when \"file fixtures/C-11/export.csv exists\" recorded as file \$DESK_STATE/fixtures/C-11/export.csv exists, where its question says" <<< "$out"'
check "DS-807 AC4 one its question contradicts is kept for the decider to restate, naming why" \
  '[ "$(field C-12 park.clears_when.kind)" = "\"unreadable\"" ] && grep -q "C-12: unreadable clears-when (the question names \"out/export.csv\" and the clears-when \"fixtures/export.csv\": the two paths differ" <<< "$out"'
r=$(node --input-type=module -e "
import { settlesByScript } from '$B/batch-state.mjs';
import { personClears } from '$B/clears-when.mjs';
const q = JSON.parse((await import('node:fs')).readFileSync('$DESK_QUEUE', 'utf8'));
console.log([settlesByScript(q.tickets['FP-1']), personClears(q.tickets['FP-1'].park.clears_when), settlesByScript(q.tickets['FE-2']), personClears(q.tickets['FE-2'].park.clears_when)].join('|'));
")
check "DS-807 AC1 AC2 a park on a file the person is asked to make is theirs, so the digest and needs-you list it" '[ "$(cut -d"|" -f1,2 <<< "$r")" = "false|true" ]'
check "DS-807 AC3 a park on a file a script makes still settles by script" '[ "$(cut -d"|" -f3,4 <<< "$r")" = "true|false" ]'
r=$(node --input-type=module -e "
import { personClears } from '$B/clears-when.mjs';
const c = { kind: 'checks-pass', pr: 1098, checks: ['Verify script sign-off'] };
console.log(process.argv.slice(1).map((q) => personClears(c, q)).join('|'));
" "Waiting on Ben's v37 call-script sign-off: the Verify script sign-off check stays red until he approves the script" \
  "Awaiting approval of the script" "The check stays red until the PR is approved" "This needs to be approved by Ben" \
  "Waits until the script is signed off" \
  "PR #995 is approved; waiting for it to merge" "No approval needed: waiting on the check to pass" \
  "Waits on a run, then needs no sign-off" "Waiting on PR #995, which is approved" \
  "Waiting on the approved PR #995 to merge" "Waiting for the signed-off PR to merge" \
  "Waits until the approved PR merges" "Waits until the PR that was approved merges" \
  "Once approved, it merges" "Waiting to be signed off" \
  "Waiting for PR #995 to be approved" "Requires the script to be signed off" \
  "Waiting on the PR being approved" "Waits until Ben has approved it" "Waits until it has been signed off" \
  "Parked until it's approved." "Waiting until they've signed off" "Waiting until Ben signs it off" \
  "Waiting for Ben to sign the script off" "Waits until Ben has signed it off" \
  "Waiting until the PR that's approved merges" "Waits until Ben's approved PR merges" \
  "Parked until approved PR #995 merges." "Retry once signed-off builds are published." \
  "Waiting until that's approved." "Waits until approved by Ben" \
  "Parked until it is reviewed and approved." "Waiting for the PR to be reviewed and approved." \
  "Needs to be reviewed and signed off by Ben." "Waiting until Ben signs the revised script off." \
  "Parked until reviewed and approved builds ship." "Waits until we sign up and kick off the run" \
  "Retry once approved and tested builds are published." "Once approved and merged, it ships" \
  "Waiting on Ben approving PR #995 before it merges." \
  "Parked pending the owner's sign-off." "Blocked pending approval of the script" "Blocked on Ben's sign-off" \
  "Ben's sign-off is still pending" \
  "PR #995 is pending; no sign-off needed" "No approval pending: waiting on the check" \
  "Blocked pending the approved PR #995 to merge" "The merge is pending without a sign-off pending")
check "#1540 a park waiting on a sign-off or approval is the person's, whatever check it waits on" '[ "$(cut -d"|" -f1-5 <<< "$r")" = "true|true|true|true|true" ] && [ "$(cut -d"|" -f14-25 <<< "$r")" = "true|true|true|true|true|true|true|true|true|true|true|true" ]'
check "#1540 a contraction onto a relative or a possessive is not a wait on an approval" '[ "$(cut -d"|" -f26,27 <<< "$r")" = "false|false" ]'
check "#1540 a bare participle straight after until or once is a wait only where it ends its clause" '[ "$(cut -d"|" -f28-31 <<< "$r")" = "false|false|true|true" ] && [ "$(cut -d"|" -f36-39 <<< "$r")" = "false|false|false|true" ]'
check "#1540 a participle joined to another, or a sign-off around a longer object, is still a wait on the person" '[ "$(cut -d"|" -f32-35 <<< "$r")" = "true|true|true|true" ]'
check "#1540 a wait on someone approving it is the person's" '[ "$(cut -d"|" -f40 <<< "$r")" = "true" ]'
check "#1540 a sign-off pending, or one a park is blocked on, is the person's" '[ "$(cut -d"|" -f41-44 <<< "$r")" = "true|true|true|true" ]'
check "#1540 pending beside a sign-off none is needed for, or an approved PR, still settles by script" '[ "$(cut -d"|" -f45-48 <<< "$r")" = "false|false|false|false" ]'
check "#1540 a park that only mentions an approval, or says none is needed, still settles by script" '[ "$(cut -d"|" -f6-9 <<< "$r")" = "false|false|false|false" ]'
check "#1540 approved or signed off as an adjective after a waits-on word does not make the park the person's" '[ "$(cut -d"|" -f10-13 <<< "$r")" = "false|false|false|false" ]'
check "DS-807 the pass still checks the person's file, and leaves the park while it is not there" '[ "$(field FP-1 state)" = "\"parked\"" ]'
check "DS-269 AC2 a condition printed before the last park is not that park's" '[ "$(field C-3 park.clears_when)" = "{\"kind\":\"none\"}" ]'
check "DS-269 a condition that does not hold yet says nothing and leaves the park" '! grep -q "C-1: \"" <<< "$out" && ! grep -q "E-4: \"\|E-4: could not" <<< "$out" && [ "$(field E-4 state)" = "\"parked\"" ]'
check "DS-269 AC4 a lane C park whose condition holds stays, and the report says so" '[ "$(field D-1 state)" = "\"parked\"" ] && grep -q "D-1: \"ABC-9 done\" holds, but it is lane C: left parked for a person" <<< "$out"'
check "DS-269 AC6 a failed gh check leaves the park and is named" '[ "$(field E-1 state)" = "\"parked\"" ] && grep -q "E-1: could not check \"PR #77 merged\" (gh pr view 77: gh: HTTP 502 for PR 77): left parked" <<< "$out"'
check "DS-269 AC6 a failed Jira check leaves the park and is named" '[ "$(field E-3 state)" = "\"parked\"" ] && grep -q "E-3: could not check \"ABC-404 done\" (desk-jira get ABC-404: desk-jira: unreachable): left parked" <<< "$out"'
check "DS-269 AC6 a park with none is left alone and not reported" '[ "$(field E-2 state)" = "\"parked\"" ] && ! grep -q "E-2: \"\|E-2: could not" <<< "$out"'
check "DS-269 AC7 a variable set and its own PR merged: recorded done, no person" '[ "$(field V-1 state)" = "\"done\"" ] && [ "$(field V-1 result.pr)" = 699 ] && [ "$(field V-1 park)" = null ] && grep -q "V-1: \"repo variable DESK_DEPLOY_ON set\" holds and its PR #699 merged: recorded done" <<< "$out"'
check "DS-269 AC3 an own PR found merged from the branch closes it out" '[ "$(field W-1 state)" = "\"done\"" ] && [ "$(field W-1 result.pr)" = 707 ] && grep -q "W-1: \"PR #706 out of draft\" holds and its PR #707 merged: recorded done" <<< "$out"'
check "DS-2017 AC1 AC2 a merged ticket parked on someone else's step is recorded done, assigned back, and they are told once" \
  '[ "$(field M-1 state)" = "\"done\"" ] && [ "$(field M-1 park)" = null ] && [ "$(field M-1 result.pr)" = 7001 ] && grep -q "^assign M-1 " "$T/jira-calls" && [ "$(grep -c "^comment M-1 Joni Park, the step desk asked you for on M-1 is no longer needed: its PR #7001 has merged" "$T/jira-calls")" = 1 ] && grep -qF "M-1: \"Actions run 41048026730 completed, conclusion failure\" holds and its PR #7001 merged: recorded done; Joni Park is told on the ticket" <<< "$out"'
check "DS-2017 AC4 a ticket held for capacity whose own PR merged is no longer held, and recorded done" \
  '[ "$(field M-2 state)" = "\"done\"" ] && [ "$(field M-2 park)" = null ] && grep -qF "M-2: its PR #7002 merged while it was held for capacity: hold ended, recorded done" <<< "$out"'
check "DS-2017 AC5 one with another open PR of its own stays parked, and the report names it" \
  '[ "$(field M-3 state)" = "\"parked\"" ] && grep -qF "its PR #7003 merged, but its PR #7004 is still open: left parked" <<< "$out"'
check "DS-2017 AC6 one whose PR cannot be read stays parked or held, and the report says so" \
  '[ "$(field M-4 state)" = "\"parked\"" ] && [ "$(field M-5 park.kind)" = "\"capacity\"" ] && grep -q "M-4: .*whether its own PR merged could not be read (gh pr view 7005.*): left parked" <<< "$out" && grep -q "M-5: held for capacity, and whether its own PR merged could not be read (.*): left held" <<< "$out"'
check "DS-349 AC8 a finished run: requeued with no person, and the report names its conclusion" \
  '[ "$(field R-1 state)" = "\"triaged\"" ] && grep -q "R-1: \"Actions run 41048026730 completed, conclusion failure\" holds: requeued" <<< "$out"'
check "DS-349 AC8 the next worker is told the run's conclusion" \
  '[ "$(field R-1 cleared.what)" = "\"Actions run 41048026730 completed, conclusion failure\"" ] && [ "$(field R-1 prev_park.question)" = "\"waiting on e2e run 41048026730\"" ]'
check "DS-1093 the requeue keeps the run the park cleared on, which the next harvest reads" '[ "$(field R-1 prev_park.clears_when.run)" = 41048026730 ]'
check "DS-349 AC9 a run in progress: the park stays, and the report shows it waiting" \
  '[ "$(field R-2 state)" = "\"parked\"" ] && grep -q "R-2: waiting on \"Actions run 41048026731 completed\" (still in_progress): left parked" <<< "$out"'
check "DS-349 a run that cannot be read leaves the park and is named" \
  '[ "$(field R-3 state)" = "\"parked\"" ] && grep -q "R-3: could not check \"Actions run 41048026732 completed\" (gh run view 41048026732: gh: HTTP 404: run 41048026732 not found): left parked" <<< "$out"'
check "DS-269 the report groups them under clears-when" 'grep -q "^clears-when:$" <<< "$out"'
r=$(node --input-type=module -e "
import { settlesByScript } from '$B/batch-state.mjs';
const q = JSON.parse((await import('node:fs')).readFileSync('$DESK_QUEUE', 'utf8'));
console.log([settlesByScript(q.tickets['TA-1']), settlesByScript(q.tickets['TW-1']), settlesByScript(q.tickets['TW-2'])].join('|'));
")
check "DS-1093 AC1 a park after a time still ahead stays, and settles by script, so nothing reaches the person" \
  '[ "$(field TA-1 state)" = "\"parked\"" ] && ! grep -q "TA-1: " <<< "$out" && [ "$r" = "true|true|true" ]'
check "DS-1093 AC2 one whose time has passed is requeued" '[ "$(field TA-2 state)" = "\"triaged\"" ] && grep -qF "TA-2: \"2020-01-01T00:00:00.000Z passed\" holds: requeued" <<< "$out"'
check "DS-1093 AC3 a park naming a usage reset is recorded after that time, and says so" \
  '[ "$(field TW-1 park.clears_when)" = "{\"kind\":\"after\",\"at\":\"${RESET%Z}.000Z\"}" ] && [ "$(field TW-1 state)" = "\"parked\"" ] && grep -qF "TW-1: its park waits only on ${RESET%Z}.000Z passed: recorded as its clears-when" <<< "$out"'
check "DS-1093 AC4 a park waiting for CI run N is recorded as run N completed, over a none line" \
  '[ "$(field TW-2 park.clears_when)" = "{\"kind\":\"run-completed\",\"run\":41048026799}" ]'
capped(){ node -e 'const [, at, b, a] = process.argv; const d = Date.parse(JSON.parse(at)) - 864e5; console.log(d >= Number(b) && d <= Number(a))' "$(field "$1" park.clears_when.at)" "$BEFORE" "$AFTER"; }
check "DS-1093 AC5 a reset more than 24 hours off is recorded 24 hours from the pass" '[ "$(field TW-3 park.clears_when.kind)" = "\"after\"" ] && [ "$(capped TW-3)" = true ]'
check "DS-1093 AC5 and so is a worker's own after line, which the report names" \
  '[ "$(capped TW-4)" = true ] && grep -q "TW-4: clears-when \"after .*\" is more than a day away: recorded as .* passed" <<< "$out"'
check "DS-1093 the run its last park cleared on, parked on again, stays the person's" '[ "$(field TW-5 park.clears_when)" = "{\"kind\":\"none\"}" ]'
check "DS-1093 a reset whose park asks the person for a step stays theirs" '[ "$(field TW-6 park.clears_when)" = "{\"kind\":\"none\"}" ]'
check "DS-1094 AC1 a gh rate limit naming no reset is recorded after the reset gh api rate_limit gives" \
  '[ "$(field TW-7 park.clears_when)" = "{\"kind\":\"after\",\"at\":\"$GH_RESET_ISO\",\"github_wait\":1}" ] && [ "$(field TW-7 state)" = "\"parked\"" ] && grep -qF "TW-7: its park waits only on $GH_RESET_ISO passed" <<< "$out"'
r=$(node --input-type=module -e "
import { settlesByScript } from '$B/batch-state.mjs';
import { verdictOf } from '$B/pass/report.mjs';
const q = JSON.parse((await import('node:fs')).readFileSync('$DESK_QUEUE', 'utf8'));
const tickets = Object.fromEntries(['TW-7', 'E-2'].map((k) => [k, q.tickets[k]]));
const v = verdictOf({ queue: { tickets }, report: { failed: [], waiting: [], personStalls: [] }, blocked: [], putOff: new Set(), parkNotes: new Map(), prStates: {} });
console.log([settlesByScript(q.tickets['TW-7']), v.needsYou.join(',')].join('|'));
const ds1344 = Object.fromEntries(['TW-8', 'TW-9', 'TW-10', 'TW-11'].map((k) => [k, q.tickets[k]]));
const w = verdictOf({ queue: { tickets: ds1344 }, report: { failed: [], waiting: [], personStalls: [] }, blocked: [], putOff: new Set(), parkNotes: new Map(), prStates: {} });
console.log(['TW-8', 'TW-9', 'TW-10', 'TW-11'].map((k) => settlesByScript(q.tickets[k])).join(',') + '|' + w.needsYou.join(','));
")
check "DS-1094 AC3 a park waiting on a timer is not counted among the items that need a person" '[ "$(head -1 <<< "$r")" = "true|E-2" ]'
mins(){ node -e 'const [, at, b, a] = process.argv; const d = (Date.parse(JSON.parse(at)) - Number(b)) / 60e3; console.log(d >= Number(process.argv[4]) && d <= Number(process.argv[4]) + (Number(a) - Number(b)) / 60e3)' "$(field "$1" park.clears_when.at)" "$BEFORE" "$AFTER" "$2"; }
check "DS-1344 AC1 a GitHub limit worded as blocking a call is recorded after the reset gh api rate_limit gives" \
  '[ "$(field TW-8 park.clears_when)" = "{\"kind\":\"after\",\"at\":\"$GH_RESET_ISO\",\"github_wait\":1}" ] && [ "$(field TW-8 state)" = "\"parked\"" ] && grep -qF "TW-8: its park waits only on $GH_RESET_ISO passed: recorded as its clears-when" <<< "$out"'
check "DS-1344 AC3 a GitHub 502 backs off 5 minutes, and the clears line says why no reset was used" \
  '[ "$(mins TW-9 5)" = true ] && grep -qF "so a pass settles it; no reset used (a GitHub server error names no reset), so it backs off 5 minutes, step 1 of 3" <<< "$(grep -F "TW-9: " <<< "$out")"'
check "DS-1344 AC6 one more after a GitHub timer backs off the next step, 15 minutes, whatever parks came before it" \
  '[ "$(mins TW-10 15)" = true ] && [ "$(field TW-10 park.clears_when.github_wait)" = 2 ] && grep -qF "it backs off 15 minutes, step 2 of 3" <<< "$(grep -F "TW-10: " <<< "$out")"'
check "DS-1344 AC6 a GitHub park after another kind of timer starts the backoffs at the first step" \
  '[ "$(mins TW-12 5)" = true ] && [ "$(field TW-12 park.clears_when.github_wait)" = 1 ] && grep -qF "step 1 of 3" <<< "$(grep -F "TW-12: " <<< "$out")"'
check "DS-1344 AC6 once the backoffs are spent it is the person's, an unreadable clears-when too, and the report says so" \
  '[ "$(field TW-11 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -qF "TW-11: its park waits only on GitHub again, after 3 timers in a row on it: the 3 backoffs are spent, so it waits for an answer" <<< "$out" && ! grep -q "TW-11: unreadable clears-when" <<< "$out"'
check "DS-1344 AC4 the timer parks settle by script, so none reaches NOTIFY, needs-you or the decider; the spent one does" \
  '[ "$(tail -1 <<< "$r")" = "true,true,true,false|TW-11" ] && ! grep -E "NOTIFY:.*TW-(8|9|10)\b" <<< "$out"'
check "DS-496 AC2 the pass makes the push, requeues, and tells the next worker" \
  'on_origin P-1 && [ "$(field P-1 state)" = "\"triaged\"" ] && [ "$(field P-1 branch)" = "\"feat/P-1\"" ] && [ "$(field P-1 cleared.what)" = "\"git push origin feat/P-1 succeeds\"" ] && grep -q "P-1: \"git push origin feat/P-1 succeeds\" holds: requeued" <<< "$out"'
check "DS-496 AC2 another 5xx: the park stays, its condition kept for the next pass" \
  '! on_origin P-2 && [ "$(field P-2 state)" = "\"parked\"" ] && [ "$(field P-2 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-2\"}" ] && grep -q "P-2: waiting on \"git push origin feat/P-2 succeeds\" (GitHub still answers 5xx): left parked" <<< "$out"'
check "DS-496 AC3 any other refusal ends the tries and goes to a person" \
  '! on_origin P-3 && [ "$(field P-3 state)" = "\"parked\"" ] && [ "$(field P-3 park.clears_when)" = "{\"kind\":\"none\"}" ] && [[ "$(field P-3 park.recovery)" == *"git refused it"* ]] && grep -q "P-3: could not check \"git push origin feat/P-3 succeeds\"" <<< "$out"'
check "DS-2124 AC3 a refused push is not tried once another author's PR names the ticket: it goes to a person, naming that PR" \
  '! on_origin P-12 && [ "$(field P-12 state)" = "\"parked\"" ] && [ "$(field P-12 park.clears_when)" = "{\"kind\":\"none\"}" ] && [[ "$(field P-12 park.recovery)" == *"PR #1980 by grace already names it"* ]] && grep -q "P-12: could not check .*PR #1980 by grace already names it" <<< "$out"'
check "DS-496 a lease push §3 does not grant is not made, and says so" \
  '! on_origin P-4 && [ "$(field P-4 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -q "P-4: could not check \"git push --force-with-lease=feat/P-4:$PIN origin feat/P-4 succeeds\" (config §3 git-force-with-lease is \"ask\"): left parked" <<< "$out"'
check "DS-496 AC2 a pinned one-off grant for that branch and SHA: the pass makes the lease push and requeues" \
  '[ "$(git -C "$T/origin.git" rev-parse refs/heads/feat/P-9)" = "$REWRITTEN" ] && [ "$(field P-9 state)" = "\"triaged\"" ] && grep -q "P-9: \"git push --force-with-lease=feat/P-9:$HELD origin feat/P-9 succeeds\" holds: requeued" <<< "$out"'
check "DS-496 a pinned grant for another SHA does not: it goes to a person" \
  '[ "$(git -C "$T/origin.git" rev-parse refs/heads/feat/P-10)" = "$HELD" ] && [ "$(field P-10 state)" = "\"parked\"" ] && grep -q "P-10: could not check .*(config §3 git-force-with-lease is \"ask\"): left parked" <<< "$out"'
check "DS-496 an unpinned one-off grant does not let a pass make the lease push: it goes to a person" \
  '[ "$(git -C "$T/origin.git" rev-parse refs/heads/feat/P-8)" = "$HELD" ] && [ "$(field P-8 state)" = "\"parked\"" ] && [ "$(field P-8 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -q "P-8: could not check .*(config §3 git-force-with-lease is \"ask\"): left parked" <<< "$out"'
check "DS-496 a lane C park is not pushed for" \
  '! on_origin P-5 && [ "$(field P-5 state)" = "\"parked\"" ] && grep -q "P-5: \"git push origin feat/P-5 succeeds\" not tried, since it is lane C: left parked for a person" <<< "$out"'
check "DS-496 a condition naming another branch is not pushed" \
  '[ "$(field P-6 state)" = "\"parked\"" ] && ! git -C "$T/origin.git" rev-parse --verify -q refs/heads/feat/other >/dev/null && grep -q "P-6: could not check .*it names feat/other, and the ticket.s branch is feat/P-6" <<< "$out"'
check "DS-496 a worker's park line records a push, -u dropped, and with no worktree it goes to a person" \
  '[ "$(field C-4 state)" = "\"parked\"" ] && [ "$(field C-4 park.clears_when)" = "{\"kind\":\"none\"}" ] && grep -q "C-4: could not check \"git push origin feat/C-4 succeeds\" (it has no worktree to push from): left parked" <<< "$out"'
check "DS-496 AC2 a lease park's clears-when SHA goes on its inputs, so a yes to it is a pinned grant after the condition is cleared" \
  '[ "$(field C-5 park.clears_when)" = "{\"kind\":\"none\"}" ] && [ "$(field C-5 park.inputs)" = "{\"step\":\"push\",\"lease\":\"$PIN\"}" ]'
check "DS-514 AC1 a force-push park naming no SHA is refused back to a worker, with the reason on the ticket" \
  '[ "$(field F-1 state)" = "\"triaged\"" ] && [ "$(field F-1 park)" = null ] && [ "$(field F-1 lease_refused.question)" = "$(field F-1 prev_park.question)" ] && [[ "$(field F-1 lease_refused.question)" == *"force-push of feat/F-1"* ]] && [ "$(field F-1 grant)" = null ] && grep -q "F-1: its park asked for a force-push naming no lease SHA: refused back" <<< "$out"'
check "DS-514 AC1 a second one stays parked, saying no answer can grant it" \
  '[ "$(field F-2 state)" = "\"parked\"" ] && [[ "$(field F-2 park.recovery)" == *"no answer can grant it"* ]]'
check "DS-514 AC1 and it becomes the refused park, so a requeue tells the next worker why" \
  '[ "$(field F-2 lease_refused.question)" = "$(field F-2 park.question)" ] && [[ "$(field F-2 lease_refused.question)" == *"force-push of feat/F-2"* ]]'
check "DS-514 AC2 a force-push park naming the SHA is recorded, with its lease" \
  '[ "$(field F-3 state)" = "\"parked\"" ] && [ "$(field F-3 park.inputs)" = "{\"lease\":\"$PIN\"}" ] && [ "$(field F-3 park.recovery)" = null ]'
check "DS-514 AC3 a park that only mentions a force-push is recorded and not refused" \
  '[ "$(field F-4 state)" = "\"parked\"" ] && [ "$(field F-4 lease_refused)" = null ]'
check "DS-514 a lane C park is left for a person, not sent to a worker" \
  '[ "$(field F-5 state)" = "\"parked\"" ] && [ "$(field F-5 lease_refused)" = null ]'
check "DS-581 AC2 a review by that account on the head settles the park" \
  '[ "$(field RV-1 state)" = "\"triaged\"" ] && grep -q "RV-1: \"PR #3063 reviewed by agent-pullbot at its head\" holds: requeued" <<< "$out"'
check "DS-581 AC3 a review only on an older commit does not hold" \
  '[ "$(field RV-2 state)" = "\"parked\"" ] && grep -q "RV-2: waiting on \"PR #3064 reviewed by agent-pullbot at its head\" (agent-pullbot.s review is on an older commit than the head bbbbbbbbb): left parked" <<< "$out"'
check "DS-581 AC8 a failed reviews read leaves the park and is named" \
  '[ "$(field RV-3 state)" = "\"parked\"" ] && grep -q "RV-3: could not check \"PR #3065 reviewed by agent-pullbot at its head\" (gh pr view 3065: gh: HTTP 502 reading reviews of PR 3065): left parked" <<< "$out"'
check "DS-581 AC4 a file that is there settles the park, one not there yet leaves it" \
  '[ "$(field FE-1 state)" = "\"triaged\"" ] && grep -q "FE-1: \"file $T/files/AA-48-recall-capture/meet.json exists\" holds: requeued" <<< "$out" && [ "$(field FE-2 state)" = "\"parked\"" ]'
check "DS-581 AC6 a ticket in a running studia-web batch settles the park" \
  '[ "$(field TQ-1 state)" = "\"triaged\"" ] && grep -q "TQ-1: \"SV-3994 in a running studia-web batch, in acme__studia-web\" holds: requeued" <<< "$out"'
check "DS-581 AC7 with no studia-zendesk queue it does not hold, and the report says the queue was not found" \
  '[ "$(field TQ-2 state)" = "\"parked\"" ] && grep -q "TQ-2: waiting on \"SV-3995 in a running studia-zendesk batch\" (no studia-zendesk queue was found on this computer): left parked" <<< "$out"'

# ---- AC3: a lane A ticket waiting on something else is requeued ------------------------------------
pr 41 MERGED false
# Its first run failed and a later one passed: only the latest run counts.
fl='{"name":"Flows image","workflowName":"images","status":"COMPLETED","conclusion":"%s","startedAt":"%s","detailsUrl":"https://github.com/acme/widgets/actions/runs/%s/job/1"}'
printf "{\"headRefOid\":\"%s\",\"statusCheckRollup\":[$fl,$fl]}\n" "$(printf d%.0s {1..40})" FAILURE 2026-11-01T10:00:00Z 1 SUCCESS 2026-11-01T11:00:00Z 2 > "$T/gh/checks-874.json"; echo 3 > "$T/gh/attempt-1"
q add V-2 Story A; q park V-2 "set FOO"; q clears-when V-2 "variable FOO set"; touch "$T/gh/vars.fail"
rm "$T/gh/refuse-feat_P-2" "$T/gh/refuse-feat_P-3"
mkdir -p "$T/state/fixtures/FP-1"; : > "$T/state/fixtures/FP-1/compare-pass.txt"
# C-8 waited past the restate window with no restate (no decider came, or a session left it); C-2 has
# just parked.
q set C-8 'park.clears_when={"kind":"unreadable","text":"KAN-1086s fix PR is merged to main","why":"x","at":"2026-01-01T00:00:00Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "#1290 the next pass leaves it done: no re-park" '[ "$(field O-1 state)" = "\"done\"" ] && [ "$(field O-1 park)" = null ]'
check "#1294 the next pass leaves O-4 done: no re-park as not its own" '[ "$(field O-4 state)" = "\"done\"" ] && [ "$(field O-4 park)" = null ]'
node "$B/queue.mjs" requeue O-4 >/dev/null 2>&1
check "#1294 a requeue sends it back for work of its own: no longer done by its PR, nor merged by it" '[ "$(field O-4 done_by)" = null ] && [ "$(field O-4 merged_at)" = null ] && [ "$(field O-4 state)" = "\"triaged\"" ]'
# #1290: with the §1 handle set, a merged PR a collaborator opened from the ticket's own branch is not its
# own: done by it, not recorded as its result (which the PR status step would park as not its own).
cp "$T/config.md" "$T/config-h.md"; printf '\n## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n' >> "$T/config-h.md"
parked O-3 A "a collaborator is finishing this on my branch" "pr 882 merged"
printf '{"state":"MERGED","isDraft":false,"headRefName":"feat/O-3","author":{"login":"someone-else"}}\n' > "$T/gh/pr-882.json"
echo '{"number":882,"author":{"login":"someone-else"}}' > "$T/gh/merged-feat_O-3"
out3=$(DESK_CONFIG="$T/config-h.md" node "$B/pass.mjs" 2>&1)
check "#1290 a collaborator's merged PR on its own branch is done by it, with no result PR" \
  '[ "$(field O-3 state)" = "\"done\"" ] && [ "$(field O-3 done_by.pr)" = 882 ] && [ "$(field O-3 result.pr)" = null ] && grep -qF "O-3: \"PR #882 merged\" holds, and #882 is not its own (PR #882 was opened by someone-else, not by me)" <<< "$out3"'
check "DS-563 a park no restate reached within the window is recorded none, so the digest lists it" \
  '[ "$(field C-8 park.clears_when)" = "{\"kind\":\"none\"}" ] && [ "$(field C-8 state)" = "\"parked\"" ] && grep -q "C-8: unreadable clears-when \"KAN-1086s fix PR is merged to main\" not restated within 60 minutes: recorded as none, to wait for an answer" <<< "$out"'
check "DS-807 AC5 the file saved where the question says: the next pass clears the park and requeues it" \
  '[ "$(field FP-1 state)" = "\"triaged\"" ] && grep -q "FP-1: \"file \$DESK_STATE/fixtures/FP-1/compare-pass.txt exists\" holds: requeued" <<< "$out"'
check "DS-563 one still inside the window keeps waiting on its restate" '[ "$(field C-2 park.clears_when.kind)" = "\"unreadable\"" ] && ! grep -q "C-2: unreadable" <<< "$out"'
check "DS-496 AC2 the 5xx over: the next pass pushes and requeues" 'on_origin P-2 && [ "$(field P-2 state)" = "\"triaged\"" ]'
check "DS-496 AC3 a refusal is not tried again" '! on_origin P-3 && [ "$(field P-3 state)" = "\"parked\"" ]'
check "DS-269 AC3 C-1's PR merged: requeued, with one line naming the condition" '[ "$(field C-1 state)" = "\"triaged\"" ] && [ "$(grep -c "C-1: \"PR #41 merged\" holds: requeued" <<< "$out")" = 1 ]'
check "DS-563 AC2 the check green at the PR's head: the pass settles the park" \
  '[ "$(field C-7 state)" = "\"triaged\"" ] && grep -q "C-7: ..Flows image. passing on PR #874.s head, at ddddddddd, by .Flows image. run 2 attempt 3. holds: requeued" <<< "$out"'
check "DS-269 AC6 a failed variable read leaves the park and is named" '[ "$(field V-2 state)" = "\"parked\"" ] && grep -q "V-2: could not check \"repo variable FOO set\" (gh variable list: gh: HTTP 401: Bad credentials): left parked" <<< "$out"'
check "DS-269 AC4 still lane C: never requeued" '[ "$(field D-1 state)" = "\"parked\"" ]'
pushpark P-7 A; out=$(AUTOPILOT_DRY_RUN=1 node "$B/pass.mjs" 2>&1)
check "DS-496 a dry run pushes nothing" '! on_origin P-7 && [ "$(field P-7 state)" = "\"parked\"" ]'
git -C "$T/repo" remote set-url origin https://127.0.0.1:1/nothing.git; out=$(node "$B/pass.mjs" 2>&1); git -C "$T/repo" remote set-url origin "$T/origin.git"
check "DS-496 a push that reached nothing keeps the park and its condition" \
  '[ "$(field P-7 state)" = "\"parked\"" ] && [ "$(field P-7 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-7\"}" ] && [ "$(field P-7 park.recovery)" = null ] && grep -q "P-7: could not check \"git push origin feat/P-7 succeeds\"" <<< "$out"'
mkdir -p "$T/hung-push"; printf '#!/bin/sh\ncase " $* " in *" push "*) exec sleep 30;; esac\nexec "%s" "$@"\n' "$(command -v git)" > "$T/hung-push/git"; chmod +x "$T/hung-push/git"
out=$(PATH="$T/hung-push:$PATH" DESK_READ_REPO_REFRESH_MS=1000 node "$B/pass.mjs" 2>&1)
check "DS-779 a push that hangs past its limit keeps the park and its condition" \
  '! on_origin P-7 && [ "$(field P-7 state)" = "\"parked\"" ] && [ "$(field P-7 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-7\"}" ] && [ "$(field P-7 park.recovery)" = null ] && grep -q "P-7: could not check \"git push origin feat/P-7 succeeds\" (git push ran past its 1 seconds)" <<< "$out"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-496 and the next pass that reaches origin pushes it" 'on_origin P-7 && [ "$(field P-7 state)" = "\"triaged\"" ]'
# DS-912: the pass's push starts a preview build, so with §4 Vercel set it takes the team's
# preview-build unit first, and leaves the push for a later pass while every unit is held.
cp "$T/config.md" "$T/config-vercel.md"; printf '\n## 4. Tracker, tools and team\n| Field | Value |\n|---|---|\n| Vercel | `acme` |\n' >> "$T/config-vercel.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `preview-build=on` | test |\n' > "$T/machine-pv.md"
LD="$T/leases"; pvl(){ DESK_LEASE_DIR="$LD" node "$B/leases.mjs" list --json 2>/dev/null | jq -r .label | paste -sd',' -; }
DESK_LEASE_DIR="$LD" DESK_MACHINE="$T/machine-pv.md" node "$B/leases.mjs" acquire preview-build acme --ttl 1200 --no-owner --label acme/site#7 >/dev/null 2>&1
pushpark P-11 A; q set P-11 result.pr=1911; pr 1911 OPEN true
# DS-2124: P-13 has no PR of its own, and the open PRs cannot be listed on this pass.
pushpark P-13 A; : > "$T/gh/open.fail"
out=$(DESK_CONFIG="$T/config-vercel.md" DESK_MACHINE="$T/machine-pv.md" DESK_LEASE_DIR="$LD" node "$B/pass.mjs" 2>&1)
rm "$T/gh/open.fail"
check "DS-2124 AC6 with the open PRs unread, a refused push is not tried, keeps its condition, and says why" \
  '! on_origin P-13 && [ "$(field P-13 state)" = "\"parked\"" ] && [ "$(field P-13 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-13\"}" ] && [ "$(field P-13 park.recovery)" = null ] && grep -q "P-13: could not check .*the open PRs naming P-13 could not be listed: .*HTTP 502 listing PRs" <<< "$out"'
q set P-13 state=done
check "DS-912 with the team's one unit held, the pass does not push, keeps the park, and says it waits on the preview build" \
  '! on_origin P-11 && [ "$(field P-11 state)" = "\"parked\"" ] && [ "$(field P-11 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"feat/P-11\"}" ] && grep -q "P-11: waiting on \"git push origin feat/P-11 succeeds\" (it waits on the preview build for acme: the preview-build slot for acme is held by acme/site#7" <<< "$out"'
rm -rf "$LD"
# The label is the branch's open PR as GitHub lists it (the stub answers `pr list --head` from this file).
echo 1911 > "$T/gh/merged-feat_P-11"
out=$(DESK_CONFIG="$T/config-vercel.md" DESK_MACHINE="$T/machine-pv.md" DESK_LEASE_DIR="$LD" node "$B/pass.mjs" 2>&1)
rm -f "$T/gh/merged-feat_P-11"
check "DS-912 once a unit is free the pass takes it, labelled with the PR, pushes and requeues" 'on_origin P-11 && [ "$(field P-11 state)" = "\"triaged\"" ] && [ "$(pvl)" = "acme/widgets#1911" ]'
# While the batch is on a usage hold no decider starts, so a line past the window is not lapsed to none.
q add C-9 Story A; q park C-9 "waiting on KAN-1087"
q set C-9 'park.clears_when={"kind":"unreadable","text":"KAN-1087s fix PR is merged to main","why":"x","at":"2026-01-01T00:00:00Z"}'
q set-batch 'usage_hold={"since":"2026-01-01T00:00:00Z","type":"seven_day","paused":[]}'
# Merged tickets whose follow steps wait on a ticket (in the step's words) and on a PR (clears_when).
follows(){ q add "$1" Story A; q set "$1" state=done "branch=feat/$1" "result.pr=$2" "merged_at=$(node -p 'new Date(Date.now() - 6e5).toISOString()')" "follow_on=$3"
  printf '{"number":%s,"state":"MERGED","isDraft":false,"headRefName":"feat/%s","mergedAt":"2026-11-23T12:00:00Z","statusCheckRollup":[]}\n' "$2" "$1" > "$T/gh/pr-$2.json"; }
follows FW-1 1920 '[{"step":"Once ABC-20 is on main, run the migration","row":null}]'; jira ABC-20 "In Progress" indeterminate
follows FW-2 1921 '[{"step":"check the export opens","row":null,"clears_when":{"kind":"pr-merged","pr":1922}}]'; pr 1922 OPEN false
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2025 AC3 a pass records that a follow step's ticket is not done, and its PR not merged" \
  '[ "$(field FW-1 follow_waits.0.result)" = "\"waiting\"" ] && [ "$(field FW-1 follow_waits.0.cond)" = "{\"kind\":\"ticket-done\",\"ticket\":\"ABC-20\"}" ] && [ "$(field FW-2 follow_waits.0.result)" = "\"waiting\"" ] && grep -qF "FW-1 follow steps: ABC-20 done does not hold yet, so the step waits" <<< "$out"'
jira ABC-20 Done "done"; pr 1922 CLOSED false
check "DS-563 AC3 on a usage hold, a line past the window keeps waiting for a decider" \
  '[ "$(field C-9 park.clears_when.kind)" = "\"unreadable\"" ] && ! grep -q "C-9: unreadable" <<< "$out"'
node -e 'const f = process.argv[1]; const fs = require("fs"); const q = JSON.parse(fs.readFileSync(f, "utf8")); delete q.usage_hold; fs.writeFileSync(f, JSON.stringify(q, null, 2))' "$DESK_QUEUE"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-563 AC3 once the hold lifts it lapses as before" '[ "$(field C-9 park.clears_when)" = "{\"kind\":\"none\"}" ]'
check "DS-2025 AC4 the ticket done, the next pass makes the step due" \
  '[ "$(field FW-1 follow_waits.0.result)" = "\"met\"" ] && grep -qF "FW-1 follow steps: ABC-20 done holds, so the step is due" <<< "$out"'
check "DS-2025 AC5 the PR closed unmerged, the next pass says the step can no longer wait on it" \
  '[ "$(field FW-2 follow_waits.0.result)" = "\"never\"" ] && field FW-2 follow_waits.0.note | grep -qF "PR #1922 closed without merging"'

# ---- the decider records a condition, and gets an answer to a park it was never handed --------------
node "$B/answer.mjs" E-2 "go with the second option" >/dev/null 2>&1
since=$(field E-2 park.since | tr -d '"')
r=$(node --input-type=module -e "
import { deciderSettings, deciderPrompt, freshItems, deciderItems } from '$B/decider.mjs';
const allow = deciderSettings({ bin: '/b', state: '/s' }).permissions.allow;
const prompt = deciderPrompt({ slug: 's', report: '', items: [], rules: '', bin: '/b' });
const items = deciderItems({ parked: [{ key: 'E-2', question: 'a product call' }] }, { tickets: { 'E-2': { lane: 'A', park: { since: '$since' } } } });
const later = deciderItems({ parked: [{ key: 'E-2', question: 'a product call' }] }, { tickets: { 'E-2': { lane: 'A', park: { since: '2999-01-01T00:00:00Z' } } } });
console.log([allow.includes('Bash(node /b/queue.mjs clears-when:*)'), prompt.includes('/b/queue.mjs clears-when <TICKET>'),
  freshItems('$T/state', items, {})[0].answers?.[0]?.text, freshItems('$T/state', later, {})[0].answers === undefined].join('|'));
")
check "DS-269 AC2 the decider may record a condition, and its prompt says how" '[ "$(cut -d"|" -f1,2 <<< "$r")" = "true|true" ]'
check "DS-269 AC5 an answer since a park never handed on goes to the decider with it" '[ "$(cut -d"|" -f3 <<< "$r")" = "go with the second option" ]'
check "DS-269 AC5 an answer from before the park does not" '[ "$(cut -d"|" -f4 <<< "$r")" = true ]'

# ---- DS-2148 AC4: a park on a host action no pass started never waits on that action's result file ----
r=$(node --input-type=module -e "
import { deciderPrompt } from '$B/decider.mjs';
import { parseClearsWhen } from '$B/clears-when.mjs';
const of = (text, clears = null) => deciderPrompt({ slug: 's', report: '', items: [{ id: 'p', kind: 'parked', lane: 'A', ticket: 'H-1', text, clears }], rules: '', bin: '/b' }).includes('its result file');
const ask = 'host action compare-pass {}. Which fee?', sha = 'a'.repeat(40);
console.log([of(ask), of(ask, JSON.stringify({ kind: 'host-action', handler: 'compare-pass' })), of('Which fee?'),
  ...['file \$DESK_STATE/fixtures/H-1/host-compare-pass-' + sha + '.json exists', '/s/fixtures/H-1/host-compare-pass-aaaaaaaaa.json exists', 'file \$DESK_STATE/fixtures/H-1/host-list.json exists'].map((x) => parseClearsWhen(x).ok)].join('|'));
")
check "DS-2148 AC4 the decider's prompt forbids that wait where a host action did not start, and only there" '[ "$(cut -d"|" -f1,2,3 <<< "$r")" = "true|false|false" ]'
check "DS-2148 AC4 the file is refused as a condition by any path to it; another fixture is not" '[ "$(cut -d"|" -f4,5,6 <<< "$r")" = "false|false|true" ]'
r=$(node --input-type=module -e "
import { parseClearsWhen } from '$B/clears-when.mjs';
const sha = 'a'.repeat(40), f = 'host-compare-pass-' + sha + '.json', run = '\$DESK_STATE/host-actions/';
const ok = (x) => parseClearsWhen('file ' + x + ' exists').ok;
console.log([['.desk-fixtures/H-1/' + f, './.desk-fixtures/H-1/' + f, '/w/.desk-fixtures/H-1/' + f, f, 'docs/' + f, '\$DESK_STATE/fixtures/H-1/host-compare-pass-<head>.json',
  run + 'H-1-' + sha + '-compare-pass.json', run + 'jobs/H-1-' + sha + '-compare-pass.result.json', run + 'run/H-1-' + sha + '-compare-pass/stdout'].some(ok),
  ['.desk-fixtures/H-1/gateway-models.json', 'tests/host-list.json', 'desk/bin/host-actions.mjs'].every(ok)].join('|'));
")
check "DS-2148 AC4 so are its worktree copy, a copy anywhere else and what its run leaves; no other file is" '[ "$r" = "false|true" ]'

# ---- DS-563 AC3: an unreadable clears-when goes to the decider to restate, and to the person only as none ----
r=$(node --input-type=module -e "
import { deciderItems, presort, deciderPrompt, outcome, restateKeys } from '$B/decider.mjs';
const un = { kind: 'unreadable', text: 'KAN-1086s fix PR is merged to main', why: 'x' };
const tickets = { 'U-1': { lane: 'A', state: 'parked', park: { question: 'waiting on KAN-1086', clears_when: un } },
  'U-2': { lane: 'C', state: 'parked', park: { question: 'which layout?', clears_when: un } } };
const items = deciderItems({ parked: [{ key: 'U-1', question: 'waiting on KAN-1086' }, { key: 'U-2', question: 'which layout?' }] }, { tickets });
const s = presort(items);
const prompt = deciderPrompt({ slug: 's', report: '', items: s.ask, rules: '', bin: '/b' });
const plain = deciderPrompt({ slug: 's', report: '', items: [], rules: '', bin: '/b' });
const rec = { items: s.ask };
const restated = { tickets: { 'U-1': { ...tickets['U-1'], park: { ...tickets['U-1'].park, clears_when: { kind: 'pr-merged', pr: 5 } } } } };
const none = { tickets: { 'U-1': { ...tickets['U-1'], park: { ...tickets['U-1'].park, clears_when: { kind: 'none' } } } } };
console.log([
  items[0].restate, items[0].clears, s.ask.map((i) => i.ticket).join(','), s.hand.map((h) => h.item.ticket).join(','), s.waits.length,
  prompt.includes('  - clears-when to restate: KAN-1086s fix PR is merged to main'), prompt.includes('/b/queue.mjs clears-when <TICKET> none'), plain.includes('to restate'),
  outcome(rec, { settled: {}, handed: {} }, restated).settled[0]?.did, outcome(rec, { settled: {}, handed: { [s.ask[0].id]: 'only a person' } }, none).handed[0]?.why,
  restateKeys(items).join(','), restateKeys(items, { tickets: { ...tickets, 'U-2': none.tickets['U-1'] } }).join(','),
].join('|'));
")
check "DS-563 AC3 the decider's item carries the line to restate, and no recorded condition" '[ "$(cut -d"|" -f1,2 <<< "$r")" = "KAN-1086s fix PR is merged to main|" ]'
check "DS-563 AC3 it goes to the decider session, not the digest or the waits; a lane C one is still handed on" '[ "$(cut -d"|" -f3,4,5 <<< "$r")" = "U-1|U-2|0" ]'
check "DS-563 AC3 the prompt asks it restated as a form, or recorded none; a prompt without one is unchanged" '[ "$(cut -d"|" -f6,7,8 <<< "$r")" = "true|true|false" ]'
check "DS-563 AC3 restated as a form: settled, waiting on it" '[ "$(cut -d"|" -f9 <<< "$r")" = "recorded clears-when \"PR #5 merged\", which a later pass checks" ]'
check "DS-563 AC3 recorded none: handed to the person" '[ "$(cut -d"|" -f10 <<< "$r")" = "only a person" ]'
check "DS-563 AC3 restateKeys names the tickets whose line is still to restate, against the queue as it stands" '[ "$(cut -d"|" -f11,12 <<< "$r")" = "U-1,U-2|U-1" ]'

# A park written `<path> exists`, with no `file`: read as the file where the path can only be one, and
# refused otherwise, saying to write `file <path> exists`, with the forms.
parked X-1 A "waiting on the export"
out=$(node "$B/queue.mjs" clears-when X-1 "docs/out.json exists" 2>&1); rc=$?
check "a park clearing on '<path> exists' is stored as that file existing" '[ $rc -eq 0 ] && [ "$(field X-1 park.clears_when)" = "{\"kind\":\"file-exists\",\"path\":\"docs/out.json\",\"root\":\"worktree\"}" ]'
out=$(node "$B/clears-when.mjs" --check '$DESK_STATE/approvals/X-2.json exists' 2>&1); rc=$?
check "so is a \$DESK_STATE path" '[ $rc -eq 0 ] && [ "$out" = "reads as: file \$DESK_STATE/approvals/X-2.json exists" ]'
out=$(node "$B/clears-when.mjs" --check 'fix/X-3 exists' 2>&1); rc=$?
check "a path that could be a branch is refused, saying to write the file form, and listing the forms" \
  '[ $rc -eq 1 ] && grep -q "\"fix/X-3 exists\" is not a form a pass reads (for a file, write \"file fix/X-3 exists\"). The forms:" <<< "$out" && grep -qx "  file <path> exists" <<< "$out"'
# DS-864: commit <sha> on <branch>, read in a fixture clone of a fixture origin, as pass.mjs reads it.
F="$T/ds864"; mkdir -p "$F"; git init -q --bare -b main "$F/origin.git"; git clone -q "$F/origin.git" "$F/c" 2>/dev/null
g(){ git -C "$F/c" "$@"; }
g commit -q --allow-empty -m init; g push -q origin main
g checkout -q -b fix/Y; g commit -q --allow-empty -m y1; g push -q origin fix/Y
landed=$(g rev-parse HEAD)
g commit -q --allow-empty -m fix; ahead=$(g rev-parse HEAD)   # the fix, one past origin/fix/Y
g checkout -q main; g commit -q --allow-empty -m main2; g push -q origin main
g checkout -q -b moved "$landed"; g merge -q --no-edit main; g push -q origin moved:fix/Y   # fix/Y moved by a merge that leaves the fix out
moved=$(g rev-parse --short=9 HEAD); g fetch -q origin
# cob <js expression>: prints it, with `git` (the fixture clone), `at(sha, branch)` (checkCond's answer) and
# commitOnBranch in scope.
cob(){ node --input-type=module -e "
import { execFileSync } from 'node:child_process';
import { checkCond, commitOnBranch } from '$B/clears-when.mjs';
const git = (args) => { try { return { ok: true, out: execFileSync('git', ['-C', '$F/c', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { ok: false, code: e.status, out: String(e.stderr) }; } };
const read = { commitOn: (sha, branch) => commitOnBranch(git, sha, branch) };
const at = (sha, branch) => JSON.stringify(checkCond({ kind: 'commit-on', sha, branch }, read));
console.log($1);
"; }
r=$(cob "[at('${ahead:0:9}', 'fix/Y'), at('${landed:0:9}', 'fix/Y'), at('0123456789', 'fix/Y'),
  JSON.stringify(commitOnBranch(git, '${ahead:0:9}', 'main', { merges: true }))].join('|')")
check "DS-864 AC1 a commit its branch has moved past, by a merge that leaves it out, can never hold, naming the branch's new head" \
  '[ "$(cut -d"|" -f1 <<< "$r")" = "{\"holds\":false,\"never\":\"the branch origin/fix/Y has moved to $moved, which ${ahead:0:9} does not build on, so ${ahead:0:9} can no longer land there: the push it waits on is stale\"}" ]'
g push -q origin "$ahead:refs/heads/fix/Y" --force; g fetch -q origin
r2=$(cob "JSON.stringify(commitOnBranch(git, '${ahead:0:9}', 'fix/Y'))")
g push -q origin "$landed:refs/heads/fix/Y" --force; g fetch -q origin
r3=$(cob "JSON.stringify(commitOnBranch(git, '${ahead:0:9}', 'fix/Y'))")
r4=$(cob "at('${ahead:0:9}', 'gone/Z')")
check "DS-864 AC2 a commit its branch head is still an ancestor of waits as before" \
  '[ "$r3" = "{\"holds\":false,\"note\":\"${ahead:0:9} is not on origin/fix/Y yet\"}" ]'
check "DS-864 AC3 a commit on its branch holds as before" '[ "$r2" = "{\"holds\":true}" ] && [ "$(cut -d"|" -f2 <<< "$r")" = "{\"holds\":true}" ]'
check "DS-864 a branch origin does not have could not be checked, so the park is left as it is" '[[ "$r4" == "{\"error\":\"git rev-parse origin/gone/Z: "* ]]'
check "DS-864 a commit this clone lacks waits as before" '[ "$(cut -d"|" -f3 <<< "$r")" = "{\"holds\":false,\"note\":\"0123456789 is not on origin/fix/Y yet\"}" ]'
check "DS-864 the default branch or a batch base moving on is how a PR's commit arrives, so it waits as before" \
  '[ "$(cut -d"|" -f4 <<< "$r")" = "{\"holds\":false,\"note\":\"${ahead:0:9} is not on origin/main yet\"}" ]'

# DS-1400: base contains <branch>, where the branch was deleted from origin, read in a fixture clone
# with a fake list of merged PRs, as pass.mjs reads it.
F="$T/ds1400"; mkdir -p "$F"; git init -q --bare -b main "$F/origin.git"; git clone -q "$F/origin.git" "$F/c" 2>/dev/null
h(){ git -C "$F/c" "$@"; }
h commit -q --allow-empty -m init; h push -q origin main
h checkout -q -b feat/base; h push -q origin feat/base
mk(){ h checkout -q -b "$1" feat/base; h commit -q --allow-empty -m "$1"; h push -q origin "$1"; h checkout -q feat/base; }
mk fix/gone; h merge -q --no-ff --no-edit fix/gone; merge=$(h rev-parse HEAD)
h checkout -q -b fix/squash feat/base; echo s > "$F/c/s.txt"; h add s.txt; h commit -q -m squash; h push -q origin fix/squash
squashhead=$(h rev-parse HEAD); h checkout -q feat/base; h merge -q --squash fix/squash; h commit -q -m "squash (#3)"; squash=$(h rev-parse HEAD)
mk fix/live; h merge -q --no-ff --no-edit fix/live
h push -q origin feat/base
mk fix/never
h checkout -q -b fix/elsewhere main; h commit -q --allow-empty -m elsewhere; h push -q origin fix/elsewhere
h checkout -q main; h merge -q --no-ff --no-edit fix/elsewhere; elsewhere=$(h rev-parse HEAD); h push -q origin main
for b in fix/gone fix/squash fix/never fix/elsewhere; do h push -q origin --delete "$b"; done
r=$(node --input-type=module -e "
import { execFileSync } from 'node:child_process';
import { checkCond, baseHasBranch } from '$B/clears-when.mjs';
const git = (args) => { try { return { ok: true, out: execFileSync('git', ['-C', '$F/c', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch (e) { return { ok: false, code: e.status, out: String(e.stderr) }; } };
const prs = { 'fix/gone': [{ number: 2, mergeCommit: { oid: '$merge' }, headRefOid: 'x' }],
  'fix/squash': [{ number: 3, mergeCommit: { oid: '$squash' }, headRefOid: '$squashhead' }],
  'fix/elsewhere': [{ number: 4, mergeCommit: { oid: '$elsewhere' }, headRefOid: '$elsewhere' }] };
let asked = 0;
const merged = (b) => { asked++; if (b === 'fix/unread') throw new Error('gh pr list --head fix/unread: HTTP 502'); return prs[b] ?? []; };
const at = (branch, base = 'feat/base') => JSON.stringify(checkCond({ kind: 'base-contains', branch }, { baseContains: (b) => baseHasBranch(git, base, b, { merged }) }));
const live = at('fix/live'); const liveAsked = asked;
console.log([at('fix/gone'), at('fix/squash'), at('fix/never'), at('fix/elsewhere'), live, liveAsked, at('fix/unread'), at('fix/live', 'feat/missing')].join('|'));
")
f(){ cut -d"|" -f"$1" <<< "$r"; }
check "DS-1400 AC1 a branch merged into the base and then deleted holds, through its PR's merge commit" \
  '[ "$(f 1)" = "{\"holds\":true,\"note\":\"fix/gone is gone from origin, and feat/base has its merged PR #2 (${merge:0:9})\"}" ]'
check "DS-1400 AC1 so does one squash-merged into the base and then deleted" \
  '[ "$(f 2)" = "{\"holds\":true,\"note\":\"fix/squash is gone from origin, and feat/base has its merged PR #3 (${squash:0:9})\"}" ]'
check "DS-1400 AC2 a branch never merged whose ref is gone stays parked, saying it could not be found" \
  '[ "$(f 3)" = "{\"holds\":false,\"note\":\"fix/never could not be found on origin, and no PR from it merged\"}" ]'
check "DS-1400 a deleted branch whose PR merged somewhere the base has not taken stays parked, naming the PR" \
  '[ "$(f 4)" = "{\"holds\":false,\"note\":\"fix/elsewhere could not be found on origin, and feat/base has none of its merged PRs (#4)\"}" ]'
check "DS-1400 a branch still on origin is read from origin as before, without asking GitHub for its PRs" '[ "$(f 5)" = "{\"holds\":true}" ] && [ "$(f 6)" = 0 ]'
check "DS-1400 a merged-PR list that cannot be read is an error, so the park is left as it is" '[ "$(f 7)" = "{\"error\":\"gh pr list --head fix/unread: HTTP 502\"}" ]'
check "DS-1400 a base missing from origin is an error, not a deleted branch" '[[ "$(f 8)" == "{\"error\":\"git fetch feat/missing: "* ]]'

# Ask or take, where the worker contract sends a parking worker, gives every form with a line written in it, and each reads as its form.
contract="$S/../skills/desk-autopilot/references/ask-or-take.md"
rows=$(CW="$B/clears-when.mjs" node -e '
  import(process.env.CW).then(({ CLEARS_WHEN_EXAMPLES: ex, parseClearsWhen }) => {
    const bad = ex.filter(([, e]) => !parseClearsWhen(e).ok).map(([, e]) => e);
    console.log(JSON.stringify({ bad }));
    for (const [f, e] of ex) console.log("| `" + f + "` | `" + e + "` |");
  });')
check "each form's example reads" '[ "$(head -1 <<< "$rows")" = "{\"bad\":[]}" ]'
r=$(node --input-type=module -e "
import { parseClearsWhen, checkCond, transientTimer } from '$B/clears-when.mjs';
const transientClear = (q, now, o) => transientTimer(q, now, o)?.cond ?? null;
const p = (s) => JSON.stringify(parseClearsWhen(s));
const c = parseClearsWhen('after 2026-12-01T10:00:00Z').cond;
const at = (iso) => JSON.stringify(checkCond(c, { now: () => Date.parse(iso) }));
const now = Date.parse('2026-12-01T08:00:00Z');
console.log([p('after 2026-12-01T11:00:00+01:00'), at('2026-12-01T09:59:59Z'), at('2026-12-01T10:00:00Z'),
  p('after 2026-12-01 10:00').includes('\"ok\":false'), p('after 2026-13-01T10:00:00Z').includes('is not a real time'),
  JSON.stringify(transientClear('Codex usage limit; it resets at 2026-12-01 10:00 UTC', now)),
  JSON.stringify(transientClear('the rate limit resets at 2026-12-01T07:00:00Z', now)),
  JSON.stringify(transientClear('waiting on the GitHub Actions run #41048026799', now)),
  JSON.stringify(transientClear('it resets at 2026-12-01T10:00:00Z', now))].join('|'));
console.log([transientClear('Waiting on CI run 991; then Ben needs to run npm install and push', now),
  transientClear('Waiting for CI run 41048026799, awaiting approval', now),
  transientClear('the usage limit resets at 2026-02-30T10:00:00Z', Date.parse('2026-02-01T00:00:00Z')),
  p('after 2026-02-30T10:00:00Z').includes('is not a real time')].map((x) => JSON.stringify(x)).join('|'));
")
r2=$(tail -1 <<< "$r"); r=$(head -1 <<< "$r")
check "DS-1093 a run wait with a later step for the person, or awaiting approval, is not a timer" '[ "$(cut -d"|" -f1,2 <<< "$r2")" = "null|null" ]'
check "DS-1093 a date no calendar has is neither an after nor a reset" '[ "$(cut -d"|" -f3,4 <<< "$r2")" = "null|true" ]'
check "DS-1093 after reads its zone, and holds from that instant" \
  '[ "$(cut -d"|" -f1-3 <<< "$r")" = "{\"ok\":true,\"cond\":{\"kind\":\"after\",\"at\":\"2026-12-01T10:00:00.000Z\"}}|{\"holds\":false}|{\"holds\":true}" ]'
check "DS-1093 an after with no zone, or not a real time, is refused" '[ "$(cut -d"|" -f4,5 <<< "$r")" = "true|true" ]'
check "DS-1093 a reset as resetText prints it reads; one passed, or with no limit named, is not a timer; a run with its # is" \
  '[ "$(cut -d"|" -f6- <<< "$r")" = "{\"kind\":\"after\",\"at\":\"2026-12-01T10:00:00.000Z\"}|null|{\"kind\":\"run-completed\",\"run\":41048026799}|null" ]'
r=$(node --input-type=module -e "
import { transientTimer } from '$B/clears-when.mjs';
const transientClear = (q, n, o) => transientTimer(q, n, o)?.cond ?? null;
const now = Date.parse('2026-12-01T08:00:00Z');
let reads = 0;
const ghReset = (iso) => () => { reads++; return iso; };
console.log([transientClear('gh: API rate limit exceeded for user ID 1', now, { ghReset: ghReset('2026-12-01T09:00:00.000Z') }),
  transientClear('gh: API rate limit exceeded for user ID 1', now, { ghReset: ghReset('2026-12-01T07:00:00.000Z') }),
  transientClear('gh: API rate limit exceeded for user ID 1', now, { ghReset: ghReset(null) }),
  transientClear('the GitHub rate limit resets at 2026-12-01T10:00:00Z', now, { ghReset: ghReset('2026-12-01T09:00:00.000Z') }),
  transientClear('Claude rate limit hit', now, { ghReset: ghReset('2026-12-01T09:00:00.000Z') }),
  transientClear('Should our GitHub rate limit be 100 or 200 requests per minute?', now, { ghReset: ghReset('2026-12-01T09:00:00.000Z') }),
  transientClear('gh pr create hit the GraphQL rate limit', now, { ghReset: ghReset('2026-12-01T09:30:00.000Z') }),
  transientClear('Jira rejected the comment because it exceeded a rate limit. Should we skip the Jira comment and open the PR?', now, { ghReset: ghReset('2026-12-01T09:00:00.000Z') })].map((x) => JSON.stringify(x)).join('|') + '|' + reads);
")
check "DS-1094 AC1 a gh rate limit hit with no reset reads gh's; one passed or unread is no timer; a named reset, another rate limit or a question about one does not read it" \
  '[ "$r" = "{\"kind\":\"after\",\"at\":\"2026-12-01T09:00:00.000Z\"}|null|null|{\"kind\":\"after\",\"at\":\"2026-12-01T10:00:00.000Z\"}|null|null|{\"kind\":\"after\",\"at\":\"2026-12-01T09:30:00.000Z\"}|null|4" ]'
r=$(node --input-type=module -e "
import { transientTimer } from '$B/clears-when.mjs';
const transientClear = (q, n, o) => transientTimer(q, n, o)?.cond ?? null;
const now = Date.parse('2026-12-01T08:00:00Z');
const at = { ghReset: () => '2026-12-01T09:00:00.000Z' };
console.log(['gh pr create failed because the GitHub API rate limit is used up',
  'gh pr view failed: GraphQL: API rate limit already exceeded for user ID 111733264.',
  'gh pr create failed: You have exceeded a secondary rate limit'].map((q) => transientClear(q, now, at)?.at ?? null).join('|'));
")
check "DS-1094 AC1 gh's own wordings of a limit hit, primary, GraphQL and secondary, each read gh's reset" \
  '[ "$r" = "2026-12-01T09:00:00.000Z|2026-12-01T09:00:00.000Z|2026-12-01T09:00:00.000Z" ]'
r=$(node --input-type=module -e "
import { transientTimer, githubWait } from '$B/clears-when.mjs';
const transientClear = (q, n, o) => transientTimer(q, n, o)?.cond ?? null;
const now = Date.parse('2026-12-02T06:02:40Z');
const sv4166 = \"GitHub's API rate limit blocked updating PR #4021's description and posting its self-review. Re-run both from pr-body.md and pullbot-review.md in the worktree once the limit resets.\";
const sv4921 = \"GitHub's API rate limit for the gh account blocked opening the SV-4921 draft PR; retry after the limit resets\";
let reads = 0;
const gh = (iso) => ({ ghReset: () => { reads++; return iso; }, backoffMs: 15 * 60e3 });
const at = (q, o) => transientClear(q, now, o)?.at ?? null;
console.log([at(sv4166, gh('2026-12-02T07:00:00.000Z')), at(sv4921, gh('2026-12-02T07:00:00.000Z')),
  at('gh pr edit was stopped by the GitHub GraphQL rate limit', gh('2026-12-02T07:00:00.000Z')), reads].join('|'));
console.log([transientTimer(sv4166, now, gh(null)), transientTimer(sv4166, now, gh('2026-12-02T06:00:00.000Z'))].map((x) => JSON.stringify(x)).join('|'));
console.log(['GitHub returned HTTP 502 on gh pr edit; re-run it once GitHub recovers.',
  'gh pr create failed: 503 Service Unavailable', 'GitHub answered HTTP 500 on gh pr view 12'].map((q) => JSON.stringify(transientTimer(q, now, { backoffMs: 5 * 60e3 }))).join('|'));
reads = 0;
console.log([at(\"GitHub's API rate limit blocked updating PR #4021. Should we switch accounts or wait?\", gh('2026-12-02T07:00:00.000Z')),
  at('GitHub returned HTTP 502 on gh pr edit. Should we retry now?', gh(null)),
  at('GitHub returned HTTP 502 on gh pr edit', { ghReset: () => null }),
  at('Claude rate limit blocked the review', gh(null)), at('The e2e job got HTTP 500 from the app on GitHub Actions', gh(null)),
  githubWait(sv4166), githubWait('GitHub returned HTTP 502'), githubWait('Codex usage limit; it resets at 2026-12-01 10:00 UTC'), reads].join('|'));
console.log(['gh pr edit failed with HTTP 504', 'gh: HTTP 502 Bad Gateway', 'HTTP 503 from api.github.com on gh pr view 9',
  'GitHub returned a server error on gh pr edit', 'the GraphQL API answered status 500', 'gh pr ready failed (HTTP 500)'].map(githubWait).join(',') + '|' +
  ['GitHub PR is ready, but Jira returned HTTP 503 on the closing transition', 'gh run view 991 --log shows the smoke step getting HTTP 503 from staging',
  'The e2e check on GitHub failed: the app answered HTTP 500', 'GitHub returned HTTP 501 on gh pr edit', 'HTTP 500 from GitHub Actions smoke tests'].map(githubWait).join(',') + '|' +
  (at('GitHub returned HTTP 503. Ben must merge the PR manually', gh(null)) ?? ''));
")
check "DS-1344 AC1 a GitHub rate limit worded as blocking or stopping a call reads gh's reset" \
  '[ "$(sed -n 1p <<< "$r")" = "2026-12-02T07:00:00.000Z|2026-12-02T07:00:00.000Z|2026-12-02T07:00:00.000Z|3" ]'
check "DS-1344 AC2 with gh's reset unread or passed, it backs off from now and says why" \
  '[ "$(sed -n 2p <<< "$r")" = "{\"cond\":{\"kind\":\"after\",\"at\":\"2026-12-02T06:17:40.000Z\"},\"why\":\"gh api rate_limit gave no reset it could read\"}|{\"cond\":{\"kind\":\"after\",\"at\":\"2026-12-02T06:17:40.000Z\"},\"why\":\"the reset gh api rate_limit gave, 2026-12-02T06:00:00.000Z, is not after now\"}" ]'
check "DS-1344 AC3 a GitHub server error backs off from now" \
  'five="{\"cond\":{\"kind\":\"after\",\"at\":\"2026-12-02T06:07:40.000Z\"},\"why\":\"a GitHub server error names no reset\"}"; [ "$(sed -n 3p <<< "$r")" = "$five|$five|$five" ]'
check "DS-1344 AC5 one that asks the person stays theirs; no backoff given, another vendor or an app's 500 on Actions is no GitHub timer" \
  '[ "$(sed -n 4p <<< "$r")" = "|||||true|true|false|0" ]'
check "DS-1344 AC3 AC5 a 500, 502, 503 or 504 GitHub answered is a GitHub server error, another host's beside a GitHub mention is not, and a merge named for the person stays theirs" \
  '[ "$(sed -n 5p <<< "$r")" = "true,true,true,true,true,true|false,false,false,false,false|" ]'
r=$(node --input-type=module -e "
import { transientTimer } from '$B/clears-when.mjs';
const transientClear = (q, n, o) => transientTimer(q, n, o)?.cond ?? null;
const now = Date.parse('2026-12-01T08:00:00Z');
let reads = 0;
const at = { ghReset: () => { reads++; return '2026-12-01T09:00:00.000Z'; } };
console.log(['The GitHub API rate limit is used up. Should we switch accounts?',
  'gh pr create hit the GraphQL rate limit; do you want me to retry on the other login',
  'gh: API rate limit exceeded for user ID 1. Retry now or wait for the reset?',
  'Codex usage limit; it resets at 2026-12-01 10:00 UTC. Should we switch to the same-vendor refuter?',
  'Waiting on CI run 991. Shall I rerun it if it fails?',
  'The GitHub API rate limit is used up and resets at 2026-12-01 10:00 UTC. Please advise whether to switch accounts or wait for the reset.',
  'The GitHub API rate limit is used up and resets at 2026-12-01 10:00 UTC. My question is: \"Retry now or wait for the reset?\"',
  'The GitHub API rate limit is used up, so let me know whether to switch accounts or wait.',
  'Waiting on CI run 991; if it fails, let me know whether to rerun',
  'The GitHub API rate limit is used up and I need you to tell me whether to switch accounts',
  'The GitHub API rate limit is used up. Ben should probably tell me whether to switch accounts.',
  'The GitHub API rate limit is used up and resets at 2026-12-01 10:00 UTC. I need the repo owner to explicitly tell me which account to use.',
  'The GitHub API rate limit is used up. I need the repo owner to run \`gh auth status\` to tell me which account to use.',
  'The GitHub API rate limit is used up. I need the owner of the workflow \"release\" to tell me which account to use.',
  'The GitHub API rate limit is used up. The owner of the job \"release\" will tell me which account to use.',
  'The GitHub API rate limit is used up and resets at 2026-12-01 10:00 UTC. Whoever owns the step \"release\" will tell me which account to use.',
  'Waiting on CI run 991. The job \"smoke\" will tell me whether the fix works.',
  'The GitHub API rate limit is used up; let me know if you want me to switch accounts or wait for the reset.',
  'The GitHub API rate limit is used up and the other login is free. Please advise.',
  'The GitHub API rate limit is used up. My question is: \\u201cRetry now or wait for the reset?\\u201d',
  'The GitHub API rate limit is used up. I need the owner of the release workflow to tell me which account to use.',
  'The GitHub API rate limit is used up. I need the owner of run 991 to tell me which account to use.',
  'The GitHub API rate limit is used up. I need the maintainer of the nightly build to tell me which account to use.',
  \"Waiting on CI run 991. Open question for the next step 'Should we rerun using the other account?'\",
  'Waiting on CI run 991. I need the owner of the U.S. release workflow to tell me which account to use.',
  'The GitHub API rate limit is used up; let me know after you run \`gh auth switch --user other\` whether to retry.',
  'Waiting on CI run 991. Let me know after the smoke test ‘Does the homepage load quickly on mobile?’ whether I should rerun.',
  'Waiting on CI run 991. Let me know after the mobile smoke test ‘Does the homepage load quickly on mobile?’ whether I should rerun.',
  'Waiting on CI run 991. Let me know, once you have looked over the U.S. nightly build and the release notes for it, whether I should rerun.',
  'Waiting on CI run 991. Let me know after checking with Dr. Smith whether I should rerun.',
  'Waiting on CI run 991. Reply on GitHub to let me know whether I should rerun.',
  'Waiting on CI run 991. I need someone from GitHub to tell me whether to rerun.',
  'Waiting on CI run 991. Someone on GitHub will let me know whether I should rerun.'].map((q) => JSON.stringify(transientClear(q, now, at))).join('|') + '|' + reads);
console.log([transientClear('Waiting on CI run 991 for the smoke test \"Does the page load?\" to finish.', now, at),
  transientClear(\"Waiting on CI run 991 for the smoke test 'Does the page load?' to finish.\", now, at),
  transientClear(\"Waiting on CI run 991 for the smoke test 'Doesn't the page load?' to finish.\", now, at),
  transientClear('Waiting on CI run 991 for the smoke test ‘Does the page load?’ to finish.', now, at),
  transientClear('Waiting on CI run 991 to confirm the fix, which takes 20 minutes', now, at),
  transientClear('Waiting on CI run 991 to tell me whether the fix works.', now, at),
  transientClear('Waiting on CI run 991. Its results will automatically tell me whether the fix works.', now, at),
  transientClear('Waiting on CI run 991. Its results will tell me, once the mobile smoke test and the U.S. release checks finish, whether the fix works.', now, at),
  transientClear('Waiting on CI run 991. GitHub will let me know when it finishes. If all checks pass, I can continue.', now, at),
  transientClear('Waiting on CI run 991. GitHub Actions will let me know when it finishes. If all checks pass, I can continue.', now, at)].map((x) => JSON.stringify(x)).join('|'));
")
r2=$(tail -1 <<< "$r"); r=$(head -1 <<< "$r")
check "DS-1094 a limit hit or a run wait that also asks the person to choose, a quoted question too, is theirs, not a timer, and reads no reset; so is a tell me whether whose subject is not plainly a run" \
  '[ "$r" = "null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|null|0" ]'
check "DS-1094 a ? inside a quoted test name, or a which or whether that asks nothing, leaves a run wait a run wait" \
  '[ "$r2" = "{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}|{\"kind\":\"run-completed\",\"run\":991}" ]'
check "Ask or take carries each form beside its example" 'while IFS= read -r row; do grep -qxF "  $row" "$contract" || exit 1; done < <(tail -n +2 <<< "$rows")'
check "and the worker contract's core sends the worker to that table, and to --check" 'grep -qF "table of forms" "$S/../skills/desk-autopilot/references/autopilot-worker-contract.md" && grep -qF "shows, and run \`clears-when.mjs --check\` on it first." "$S/../skills/desk-autopilot/references/autopilot-worker-contract.md"'

# DS-1149: the park with-lock.sh tells a worker to end on under lock-exit-resume.
r=$(node --input-type=module -e "
import { parseClearsWhen, checkCond, describeCond } from '$B/clears-when.mjs';
import { lockFree } from '$B/pass/lock-requests.mjs';
const c = (s) => JSON.stringify(parseClearsWhen(s).cond ?? null);
const seen = [];
// The queue as the pass reads it: A's test request offered a slot, its light request still waiting.
const rows = [
  { repo: 'o__r', ticket: 'A', pool: 'slot:heavy', away: '2026-11-18T11:00:00.000Z', offered: '2026-11-18T11:55:00.000Z', passed: null, idle: null },
  { repo: 'o__r', ticket: 'A', pool: 'slot:light', away: '2026-11-18T11:00:00.000Z', offered: null, passed: null, idle: null },
];
const read = { lock: (pool) => { seen.push(pool); return { holds: lockFree(rows, { repo: 'o__r', ticket: 'A', pool }).holds }; } };
console.log([c('lock test free'), c('the light lock is free'), c('Lock TSC free'), c('lock browser free'),
  describeCond({ kind: 'lock', pool: 'test' }),
  JSON.stringify(checkCond({ kind: 'lock', pool: 'test' }, read)), JSON.stringify(checkCond({ kind: 'lock', pool: 'light' }, read)), seen.join(','),
  JSON.stringify(checkCond({ kind: 'lock', pool: 'test' }, { lock: (pool) => lockFree(null, { repo: 'o__r', ticket: 'A', pool }) }))].join('|'));
")
check "DS-1149 lock <class> free reads as a lock park on that pool, in either word order; a browser lock is no such form" \
  '[ "$(cut -d"|" -f1-4 <<< "$r")" = "{\"kind\":\"lock\",\"pool\":\"test\"}|{\"kind\":\"lock\",\"pool\":\"light\"}|{\"kind\":\"lock\",\"pool\":\"tsc\"}|null" ]'
check "DS-1149 it is described as the slot its request waits for" '[ "$(cut -d"|" -f5 <<< "$r")" = "a test lock slot free for its request" ]'
check "DS-1149 AC2 it holds once the queue offers that pool's request a slot, not while it waits, and an unread queue is a failed check, not a clear" \
  '[ "$(cut -d"|" -f6- <<< "$r")" = "{\"holds\":true}|{\"holds\":false}|test,light|{\"error\":\"the lease store could not be read\"}" ]'

echo "clears-when: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
