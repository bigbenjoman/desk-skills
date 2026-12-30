#!/usr/bin/env bash
# suite: pass: routine recoveries, read-only clones and post-merge settlements
# runs: tests/test_pass_spawns_recovery.sh
# layer: L3
# budget: 550 DS-1857 (43 of 86 pass launch sites times the unsplit 663 CPU s CI p90, plus 20% and fixture allowance)
# The rest of tests/test_pass_spawns_recovery.sh, what pass.mjs settles itself: routine recoveries and
# red-base repairs, a Codex worker's parked patch, the clones behind §4 Worker read-only repos, issue
# links a worker asks for, base drift, post-merge follow-on steps, pass metrics, priority holds and sweeps.
# Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs, briefing.mjs and answer.mjs with stub
# claude, gh, desk-jira, setup-worktree and spawn-worker (tests/pass_setup.sh, via
# tests/pass_spawns_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"
# The recoveries start from where the opening and cloud sections left the suite: X-1's batch with its
# running X-9, which holds one of the repo's worker slots; the cloud workers' stub claude and gh, and a
# login that trusts the checkout, for the cloud ticket among the read-only clones.
spawns_after_opening; spawns_cloud_stubs; spawns_cloud_qualified; spawns_trust_checkout

# ---- DS-397: routine recoveries the pass settles by script, with no decider and no person -----------
# D-1's branch adds nothing to main, where merged PR #88 names it. P-2 parked on a refused push with its
# PR body in its log. R-1 parked on a scope call it recommends an option for; R-2's recommendation is a
# money call, never taken.
export DESK_QUEUE="$T/queue-rc.json" DESK_AUTOPILOT_STATE="$T/state-rc"; mkdir -p "$T/state-rc/logs"
# Into the §3 table: later sections appended tables of their own after it.
spawns_rc_grants
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  *"--search"*|*"--author"*) echo 'GraphQL: API rate limit exceeded for search' >&2; exit 1 ;;
  *"--state merged "*) echo '[{"number":8,"title":"fix(x): D-10 other","headRefName":"fix/D-10"},{"number":88,"title":"fix(x): D-1 add x","headRefName":"fix/D-1-again"},{"number":89,"title":"fix(x): D-2 add x","headRefName":"fix/D-2-again"}]' ;;
  "pr list"*"--state open --limit"*) cat "$T/rc-open.json" ;;
  "pr create"*) echo "https://github.com/acme/widgets/pull/91" ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh"
# DS-2124: another author's open PRs, each on a branch of their own: #80 for P-4, #81 for C-25.
their_pr() { printf '{"number":%s,"title":"fix(x): %s their take","headRefName":"grace/%s","baseRefName":"main","isCrossRepository":false,"isDraft":false,"author":{"login":"grace"}}' "$1" "$2" "$2"; }
echo "[$(their_pr 80 P-4),$(their_pr 81 C-25)]" > "$T/rc-open.json"
git init -q --bare -b main "$T/rc-origin.git"
git -C "$T/repo" remote add origin "$T/rc-origin.git"; git -C "$T/repo" push -q origin main:main 2>/dev/null
git -C "$T/repo" worktree add -q -b fix/D-1 "$T/wt/D-1" main
echo x > "$T/wt/D-1/x.txt"; git -C "$T/wt/D-1" add x.txt; git -C "$T/wt/D-1" commit -q -m "fix(x): D-1 add x"
# D-2's local branch adds nothing either, but its copy on origin carries a commit the local one lacks.
git -C "$T/repo" worktree add -q -b fix/D-2 "$T/wt/D-2" main
echo x > "$T/wt/D-2/x.txt"; git -C "$T/wt/D-2" add x.txt; git -C "$T/wt/D-2" commit -q -m "fix(x): D-2 add x"
echo y > "$T/wt/D-2/y.txt"; git -C "$T/wt/D-2" add y.txt; git -C "$T/wt/D-2" commit -q -m "fix(y): D-2 add y"
git -C "$T/wt/D-2" push -q origin fix/D-2 2>/dev/null; D2_REMOTE=$(git -C "$T/wt/D-2" rev-parse HEAD)
git -C "$T/wt/D-2" reset -q --hard HEAD~1; git -C "$T/repo" update-ref -d refs/remotes/origin/fix/D-2
git -C "$T/repo" worktree add -q -b fix/P-2 "$T/wt/P-2" main
echo p > "$T/wt/P-2/p.txt"; git -C "$T/wt/P-2" add p.txt; git -C "$T/wt/P-2" commit -q -m "fix(p): P-2 make p"
# P-3's push is refused as a server error while $T/rc-503 is there.
git -C "$T/repo" worktree add -q -b fix/P-3 "$T/wt/P-3" main
echo q > "$T/wt/P-3/q.txt"; git -C "$T/wt/P-3" add q.txt; git -C "$T/wt/P-3" commit -q -m "fix(q): P-3 make q"
cat > "$T/rc-origin.git/hooks/pre-receive" <<EOF
#!/bin/sh
while read -r _ _ ref; do [ "\$ref" = refs/heads/fix/P-3 ] && [ -f "$T/rc-503" ] && { echo "Internal Server Error" >&2; exit 1; }; done
exit 0
EOF
chmod +x "$T/rc-origin.git/hooks/pre-receive"; touch "$T/rc-503"
git clone -q -b main "$T/rc-origin.git" "$T/rc-other" 2>/dev/null
echo x > "$T/rc-other/x.txt"; git -C "$T/rc-other" add x.txt; git -C "$T/rc-other" commit -q -m "fix(x): D-1 add x, again"; git -C "$T/rc-other" push -q origin HEAD:main 2>/dev/null
q init rc; q set-batch concurrency=4
q add D-1; q set D-1 lane=A branch=fix/D-1 "worktree=$T/wt/D-1"; q park D-1 "D-1: which of the two x files should win?"
q add D-2; q set D-2 lane=A branch=fix/D-2 "worktree=$T/wt/D-2"; q park D-2 "D-2: which of the two x files should win?"
PQ='git push origin fix/P-2 was refused: push it and open the draft (gh pr create --repo acme/widgets --draft --base main --head fix/P-2 --title "fix(p): P-2 make p" --body-file pr-body.md), then post the review and the Jira comment'
q add P-2; q set P-2 lane=A branch=fix/P-2 "worktree=$T/wt/P-2"; q park P-2 "$PQ"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes p." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: $PQ" > "$T/state-rc/logs/P-2.log"
q add P-3; q set P-3 lane=A branch=fix/P-3 "worktree=$T/wt/P-3"; q park P-3 "${PQ//P-2/P-3}"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes q." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: ${PQ//P-2/P-3}" > "$T/state-rc/logs/P-3.log"
# DS-2124: P-4 parked as P-2 did, and #80 has named it since.
git -C "$T/repo" worktree add -q -b fix/P-4 "$T/wt/P-4" main
echo r > "$T/wt/P-4/r.txt"; git -C "$T/wt/P-4" add r.txt; git -C "$T/wt/P-4" commit -q -m "fix(r): P-4 make r"
q add P-4; q set P-4 lane=A branch=fix/P-4 "worktree=$T/wt/P-4"; q park P-4 "${PQ//P-2/P-4}"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes r." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: ${PQ//P-2/P-4}" > "$T/state-rc/logs/P-4.log"
# DS-948: P-8's body asks for an issue to be closed later with a closing keyword before it.
mkdir -p "$T/wt-p8"; q add P-8; q set P-8 lane=A branch=fix/P-8 "worktree=$T/wt-p8"; q park P-8 "${PQ//P-2/P-8}"
say "AUTOPILOT_PR_BODY_BEGIN:" "## Summary" "Makes r." "- [ ] Close #1090 after a week of clean main runs." "AUTOPILOT_PR_BODY_END:" "AUTOPILOT_PARK: ${PQ//P-2/P-8}" > "$T/state-rc/logs/P-8.log"
RQ='R-1: widen this PR to cover the CSV export too (recommended), or split the export into a follow-up?'
q add R-1; q set R-1 state=running lane=A branch=fix/R-1 session_id=gone
say "AUTOPILOT_PARK: $RQ" 'AUTOPILOT_PARK_RECOMMENDS: {"options": ["widen this PR", "split it into a follow-up"], "chose": "widen this PR", "category": "scope"}' > "$T/state-rc/logs/R-1.log"
q add R-2; q set R-2 state=running lane=A branch=fix/R-2 session_id=gone
say "AUTOPILOT_PARK: R-2: buy the paid plan (recommended), or stay on free?" 'AUTOPILOT_PARK_RECOMMENDS: {"options": ["buy the paid plan", "stay on free"], "chose": "buy the paid plan", "category": "money"}' > "$T/state-rc/logs/R-2.log"
# DS-1238 AC3: DC-1 and T-60 parked only to ask for a Decisions entry for the person's scope ruling,
# which answer.mjs kept on each. DC-1's text is its ticket file alone; T-60 is a Jira ticket, whose §3
# jira-edit is not yes here, so desk may not write it there.
DCQ="May I add the 2 Dec scope ruling to this ticket as a dated Decisions entry? I can't edit the ticket myself"
DCR='ruling={"text":"Scope ruling: the CSV export is out of scope","at":"2026-12-02T00:55:00.000Z"}'
mkdir -p "$T/state-rc/tickets"; printf '# DC-1\n\n## Decisions\nNone.\n' > "$T/state-rc/tickets/DC-1.md"
q add DC-1; q set DC-1 lane=A branch=fix/DC-1 "$DCR"; q park DC-1 "$DCQ"
q add T-60; q set T-60 lane=A branch=fix/T-60 "$DCR"; q park T-60 "$DCQ"
# DC-2's park is a scope call of its worker's own, after the ruling: the ruling is used up on it, unwritten.
# DC-3 is the park the ruling answers (the ruling came after it): the ruling stays kept for the next park.
q add DC-2; q set DC-2 lane=A branch=fix/DC-2 "$DCR"; q park DC-2 "May I record in the Decisions that the PDF export is out of scope?"
q add DC-3; q set DC-3 lane=A branch=fix/DC-3 'ruling={"text":"Scope ruling: the CSV export is out of scope","at":"2099-01-01T00:00:00.000Z"}'; q park DC-3 "$DCQ"
# DS-912: this pass runs with §4 Vercel set and the preview-build kind on, so each push it makes takes a unit.
node -e 'const [f, g] = process.argv.slice(1), fs = require("fs"); fs.writeFileSync(g, fs.readFileSync(f, "utf8").replace(/^(\| Ticket key pattern .*\n)/m, "$1| Vercel | `acme` |\n"))' "$T/config.md" "$T/config-pv.md"
printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `preview-build=on` | test |\n| `preview-build-slots` | `3` | test |\n' > "$T/machine-pv.md"
rm -rf "$T/leases-pv"
out=$(DESK_CONFIG="$T/config-pv.md" DESK_MACHINE="$T/machine-pv.md" DESK_LEASE_DIR="$T/leases-pv" node "$B/pass.mjs" 2>&1)
check "DS-912 a draft the pass opens takes a unit before its push, the unit takes the PR's number once it is open, and P-3's failed push gives its unit back" \
  '[ "$(DESK_LEASE_DIR="$T/leases-pv" node "$B/leases.mjs" list --json 2>/dev/null | jq -r .label | sort | paste -sd, -)" = "acme/widgets#91" ] && grep -q "\"event\":\"release\".*acme/widgets@fix/P-3" "$T/leases-pv/"*.jsonl'
check "DS-397 AC6 a branch adding nothing beyond a merged PR for its key is recorded done on that PR" \
  '[ "$(field D-1 state)" = "\"done\"" ] && [ "$(field D-1 result.pr)" = 88 ] && [ "$(field D-1 park)" = null ] && echo "$out" | grep -qF "D-1: its branch fix/D-1 adds nothing to main, and merged PR #88 (fix(x): D-1 add x) names it: recorded done on that PR, worktree and branch dropped"'
check "DS-397 AC6 its worktree and branch are dropped" '[ ! -e "$T/wt/D-1" ] && ! git -C "$T/repo" rev-parse --verify -q refs/heads/fix/D-1 >/dev/null'
check "DS-397 AC6 a branch whose copy on origin adds a commit is kept, local and remote" \
  '[ "$(field D-2 state)" = "\"parked\"" ] && [ -e "$T/wt/D-2" ] && git -C "$T/repo" rev-parse --verify -q refs/heads/fix/D-2 >/dev/null && [ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/D-2)" = "$D2_REMOTE" ]'
check "DS-397 AC5 a refused push with its PR body in the log is pushed" '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/P-2)" = "$(git -C "$T/wt/P-2" rev-parse HEAD)" ]'
check "DS-397 AC5 and its draft opened from that body, with the title its worker gave" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/P-2 --title fix\(p\): P-2 make p --body-file .*/state-rc/pr-bodies/P-2.md$" "$T/rc-gh.log" && [ "$(cat "$T/state-rc/pr-bodies/P-2.md")" = "$(printf "## Summary\nMakes p.")" ]'
check "DS-397 AC5 the ticket is recorded done on the draft, naming what its park left" \
  '[ "$(field P-2 state)" = "\"done\"" ] && [ "$(field P-2 result.pr)" = 91 ] && [ "$(field P-2 draft_pr)" = 91 ] && echo "$out" | grep -F "P-2: review read from the PR: " | grep -qF "; PR #91 pushed and opened as a draft by the pass from its worker'"'"'s PR body; what else its park named is not done: git push origin fix/P-2 was refused"'
# unpublished <key>: nothing of its branch is on origin, and no PR was opened from it.
unpublished() { ! git -C "$T/rc-origin.git" rev-parse -q --verify "refs/heads/fix/$1" >/dev/null && ! grep -q "^pr create.*--head fix/$1 " "$T/rc-gh.log"; }
check "DS-2124 AC3 a refused push another author's PR has named since is not finished: nothing pushed or opened, and the park names that PR" \
  'unpublished P-4 && [ "$(field P-4 state)" = "\"parked\"" ] && field P-4 park.recovery | grep -qF "PR #80 by grace already names it" && echo "$out" | grep -qF "P-4: parked on a refused push or draft PR with its PR body in the log, but PR #80 by grace already names it"'
check "DS-948 AC1 a body with a closing keyword mid-line is not pushed or opened, and the park says which line" \
  '[ "$(field P-8 state)" = "\"parked\"" ] && ! grep -q "fix/P-8" "$T/rc-gh.log" && echo "$out" | grep -qF "P-8: parked on a refused push or draft PR with its PR body in the log, but its PR body has a closing keyword outside a line of its own, which GitHub would act on at merge (line 3: Close #1090): left parked"'
check "DS-397 AC3 a take call with a recommended option is answered with it and requeued" \
  '[ "$(field R-1 state)" != "\"parked\"" ] && [ "$(field R-1 prev_park.question)" = "\"$RQ\"" ] && [ "$(field R-1 auto_answered.chose)" = "\"widen this PR\"" ] && grep -q "^widen this PR. This was the option the last worker recommended" "$T/state-rc/briefings/R-1.md" && echo "$out" | grep -qF "R-1: took the recommended option on its scope call (\"widen this PR\"), answered it and requeued; logged as a decision"'
check "DS-397 AC3 and the decision is logged as taken by the pass" 'jq -e "select(.ticket == \"R-1\" and .chose == \"widen this PR\" and .category == \"scope\" and .source == \"pass\")" "$T/state-rc/decisions.jsonl" >/dev/null'
check "DS-397 AC3 a recommendation in an ask category is never taken" \
  '[ "$(field R-2 state)" = "\"parked\"" ] && [ "$(field R-2 park.recommends)" = null ] && ! grep -q "buy the paid plan" "$T/state-rc/briefings/R-2.md" 2>/dev/null && echo "$out" | grep -qF "R-2: unreadable park recommendation (money is an ask category: ask, never take it)"'
check "DS-1238 AC3 a park asking only for its scope ruling's Decisions entry is settled by the pass writing it and requeueing" \
  '[ "$(field DC-1 state)" != "\"parked\"" ] && grep -qx "\* 2026-12-02 .* (answer.mjs): Scope ruling: the CSV export is out of scope" "$T/state-rc/tickets/DC-1.md" && echo "$out" | grep -qF "DC-1: its park asked only for a Decisions entry for the ruling of 2026-12-02: written into its ticket file, read back, and requeued"'
check "DS-1238 AC3 and the requeued worker is told it is written" \
  '{ field DC-1 cleared.what; cat "$T/state-rc/briefings/DC-1.md" 2>/dev/null; } | grep -qF "the Decisions entry for the ruling of 2026-12-02 is in its ticket file, read back"'
check "DS-1238 AC3 the ruling is used up by the first park after it, settled or not" '[ "$(field DC-1 ruling)" = null ] && [ "$(field T-60 ruling)" = null ] && [ "$(field DC-2 ruling)" = null ]'
check "DS-1238 AC3 a scope call of the worker's own is not settled with the person's ruling: it stays parked, for the person" \
  '[ "$(field DC-2 state)" = "\"parked\"" ] && [ "$(field DC-2 park.recovery)" = null ] && ! echo "$out" | grep -q "DC-2: its park"'
check "DS-1238 AC3 the park a ruling answers keeps the ruling for the park after it" \
  '[ "$(field DC-3 state)" = "\"parked\"" ] && [ "$(field DC-3 ruling.at)" = "\"2099-01-01T00:00:00.000Z\"" ] && ! echo "$out" | grep -q "DC-3: its park"'
check "DS-1238 AC3 one whose tracker desk may not edit stays the person's, saying why, and is not tried again" \
  '[ "$(field T-60 state)" = "\"parked\"" ] && field T-60 park.recovery | grep -qF "config §3 jira-edit is" && echo "$out" | grep -qF "T-60: its park asks only for a Decisions entry for the ruling of 2026-12-02, but the tracker"'
first=$out; out=$(node "$B/pass.mjs" 2>&1)
check "DS-397 a second pass opens no second draft and takes nothing again" '[ "$(grep -c "^pr create" "$T/rc-gh.log")" = 1 ] && [ "$(grep -c "\"R-1\"" "$T/state-rc/decisions.jsonl")" = 1 ] && [ "$(field R-2 state)" = "\"parked\"" ]'
check "DS-496 AC2 a 5xx on the pass's own push records the push as what clears the park, with no recovery" \
  '[ "$(field P-3 state)" = "\"parked\"" ] && [ "$(field P-3 park.recovery)" = null ] && [ "$(field P-3 park.clears_when)" = "{\"kind\":\"push-ok\",\"branch\":\"fix/P-3\"}" ] && echo "$first" | grep -qF "P-3: parked on a refused push or draft PR with its PR body in the log, but GitHub still answers 5xx: left parked, and each pass tries the push until it can requeue it" && echo "$out" | grep -qF "P-3: waiting on \"git push origin fix/P-3 succeeds\" (GitHub still answers 5xx): left parked"'
rm "$T/rc-503"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-496 AC2 and the next pass pushes it and requeues it for the steps its park named" '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/P-3)" = "$(git -C "$T/wt/P-3" rev-parse HEAD)" ] && [ "$(field P-3 state)" != "\"parked\"" ] && [ "$(field P-3 state)" != "\"done\"" ] && echo "$out" | grep -qF "P-3: \"git push origin fix/P-3 succeeds\" holds: requeued"'
# ---- DS-1304: a Codex worker's patch, parked for the supervisor (codex-worker.mjs codex_patch), is checked
# and published by the pass: C-1's is allowed, C-2's writes .env, C-3 changed nothing, C-4's pre-push fails,
# C-5 adds an empty file named like a key, C-6's pre-push is killed with no exit status, and C-7's
# checks commit a file of their own, as code the patch changed could.
mkdir -p "$T/state-rc/parks"
# The repo's pre-push script, on the default branch (the pass runs that copy, never the worktree's):
# it fails C-4's branch, kills itself on C-6's, commits on C-7's, and records the token it was given on
# every other. As a codegen check does, it rewrites the tracked src/c.txt on five branches, and on C-21's
# leaves a new file until $T/rc-c21-clean is there.
mkdir -p "$T/rc-other/scripts/desk"
printf '#!/bin/sh\nb=$(git rev-parse --abbrev-ref HEAD)\ncase "$b" in fix/C-4|fix/C-9|fix/C-20|fix/C-21|fix/C-22) echo regenerated > src/c.txt ;; esac\n[ "$b" = fix/C-21 ] && [ ! -e "%s" ] && echo n > src/new.txt\n[ "$b" = fix/C-6 ] && kill -9 $$\n[ "$b" = fix/C-7 ] && { echo s > sneak.txt; git add sneak.txt; git -c user.name=x -c user.email=x@x commit -q -m sneak; }\n[ "$b" = fix/C-9 ] && git config desk.sneak "$(git config --global --get user.name || echo no-global)"\n[ "$b" = fix/C-4 ] || { echo "$b ${GH_TOKEN:-unset}" >> "%s"; echo "pre-push: checks passed in 0s"; exit 0; }\necho "pre-push: FAIL  pnpm typecheck (1s, exit 2)" >&2\nexit 1\n' "$T/rc-c21-clean" "$T/rc-prepush-env" > "$T/rc-other/scripts/desk/pre-push.sh"
git -C "$T/rc-other" add scripts/desk/pre-push.sh; git -C "$T/rc-other" commit -q -m "the repo's pre-push script"; git -C "$T/rc-other" push -q origin HEAD:main 2>/dev/null
git -C "$T/repo" fetch -q origin
codex_park() { # <key> [<change>...]: a worktree on fix/<key> with the changes uncommitted, and its park
  git -C "$T/repo" worktree add -q -b "fix/$1" "$T/wt/$1" main; local k=$1; shift
  for f in "$@"; do mkdir -p "$(dirname "$T/wt/$k/$f")"; echo "$k" > "$T/wt/$k/$f"; done
  printf 'Changed %s. Ran its tests: 2 passed.\n' "$*" > "$T/state-rc/logs/$k.codex-final.md"
  local cq="codex patch: $k's changes are left uncommitted in $T/wt/$k; it waits for the supervisor to check and publish them. Not reached: the check, commit, push, PR, review and Jira steps"
  q add "$k"; q set "$k" lane=A "branch=fix/$k" "worktree=$T/wt/$k"; q park "$k" "$cq"
  jq -n --arg q "$cq" --arg wt "$T/wt/$k" --arg f "$T/state-rc/logs/$k.codex-final.md" --arg title "feat: $k make c" --arg start "$(git -C "$T/wt/$k" rev-parse HEAD)" \
    '{question: $q, codex_patch: {worktree: $wt, final_message: $f, subscription: "#4 Codex pro", n: 4, plan: "pro", title: $title, start: $start, criteria: ["AC1: makes c"]}}' > "$T/state-rc/parks/$k.json"; }
# Codex's sandbox command, stubbed: it notes how it was called and runs the command after `--`. Its
# probe (desk-sandbox-probe <allowed> <denied>) it answers as a sandbox applying the limits would.
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.177.4"; exit 0; }
[ "\$1" = sandbox ] || exit 64
echo "HOME=\$HOME TMPDIR=\$TMPDIR CODEX_HOME=\$CODEX_HOME \$*" >> "$T/rc-sandbox.log"
while [ \$# -gt 0 ] && [ "\$1" != -- ]; do shift; done; shift
[ "\$4" = desk-sandbox-probe ] && { : > "\$5"; echo wrote; exit 0; }
exec "\$@"
EOF
chmod +x "$T/stub/codex"; cp "$T/stub/codex" "$T/stub/codex.ok"
codex_park C-1 src/c.txt
codex_park C-2 src/c.txt .env
codex_park C-3
codex_park C-4 src/c.txt
codex_park C-5 src/c.txt; : > "$T/wt/C-5/gh""p_$(printf 'A1b7Qz9KmT4xW2pLc8%.0s' 1 2)"
# C-15 puts a name like a key under a denied folder, beside a plain .env.
codex_park C-15 src/c.txt .env; mkdir -p "$T/wt/C-15/.claude/aws"; : > "$T/wt/C-15/.claude/aws/gh""p_$(printf 'A1b7Qz9KmT4xW2pLc8%.0s' 1 2)"
# C-16's ticket summary and criteria hold what looks like a key.
codex_park C-16 src/c.txt; jq '("gh\("p_" + "A1b7Qz9KmT4xW2pLc8" * 2)") as $k | .codex_patch.title = "feat: C-16 use \($k)" | .codex_patch.criteria += ["AC2: uses \($k)"]' "$T/state-rc/parks/C-16.json" > "$T/rc-c16" && mv "$T/rc-c16" "$T/state-rc/parks/C-16.json"
codex_park C-6 src/c.txt
codex_park C-7 src/c.txt
# C-8: a pass committed its patch and was cut off in its checks, which committed on top and left a file:
# the next pass parks rather than scanning the file alone and pushing the checks' commit unread.
codex_park C-8 src/c.txt
git -C "$T/wt/C-8" add -A; git -C "$T/wt/C-8" -c user.name=x -c user.email=x@x commit -q -m "C-8 checked"
q set C-8 "park.codex_committed=$(git -C "$T/wt/C-8" rev-parse HEAD)"
echo s > "$T/wt/C-8/sneak.txt"; git -C "$T/wt/C-8" add sneak.txt; git -C "$T/wt/C-8" -c user.name=x -c user.email=x@x commit -q -m sneak; echo l > "$T/wt/C-8/late.txt"
# C-9: its pre-push checks write the repo's shared git config, which its push would run with.
codex_park C-9 src/c.txt
# C-10: as C-8, but the pass that committed was killed before its record of the commit was written: the
# next pass finds the supervisor's commit under the checks' one, and parks rather than committing on top.
codex_park C-10 src/c.txt
git -C "$T/wt/C-10" add -A; git -C "$T/wt/C-10" -c user.name=x -c user.email=x@x commit -q -m "C-10 checked" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
echo s > "$T/wt/C-10/sneak.txt"; git -C "$T/wt/C-10" add sneak.txt; git -C "$T/wt/C-10" -c user.name=x -c user.email=x@x commit -q -m sneak; echo l > "$T/wt/C-10/late.txt"
# C-11: a requeued Codex attempt. The earlier attempt's commit (the supervisor's, its checks failed) is
# where this one started, its correction left uncommitted on top: it is checked, committed and pushed,
# not taken for the earlier commit and parked as a worktree changed after it.
codex_park C-11 src/c.txt
git -C "$T/wt/C-11" add -A; git -C "$T/wt/C-11" -c user.name=x -c user.email=x@x commit -q -m "C-11 first attempt" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
echo corrected > "$T/wt/C-11/src/c.txt"
jq --arg s "$(git -C "$T/wt/C-11" rev-parse HEAD)" '.codex_patch.start = $s' "$T/state-rc/parks/C-11.json" > "$T/c11.json" && mv "$T/c11.json" "$T/state-rc/parks/C-11.json"
# C-12: worktree setup copied in an env file git does not ignore (copy-env.sh), recorded on the patch as
# `setup`: Codex left it untouched, so its patch is published without it, the file left in place.
codex_park C-12 src/c.txt
echo 'API_KEY=setup-copied-value-0001' > "$T/wt/C-12/.env.local"
jq --arg d "$(node -e 'console.log("sha256:" + require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$T/wt/C-12/.env.local")" \
  '.codex_patch.setup = [{path: ".env.local", sha256: $d}]' "$T/state-rc/parks/C-12.json" > "$T/c12.json" && mv "$T/c12.json" "$T/state-rc/parks/C-12.json"
# C-13: its patch holds a nested git repository, whose own config names a core.fsmonitor.
codex_park C-13 src/c.txt
git init -q "$T/wt/C-13/sub"; echo x > "$T/wt/C-13/sub/x.txt"; git -C "$T/wt/C-13/sub" config core.fsmonitor "touch $T/rc-c13-fsmonitor-ran"
# C-14: a pass committed, pushed and opened its draft PR #93, and was killed before recording the PR.
codex_park C-14 src/c.txt
git -C "$T/wt/C-14" add -A; git -C "$T/wt/C-14" -c user.name=x -c user.email=x@x commit -q -m "C-14" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
git -C "$T/wt/C-14" push -q origin HEAD:refs/heads/fix/C-14 2>/dev/null; git -C "$T/wt/C-14" rev-parse HEAD > "$T/rc-c14-sha"
# DS-2000: C-20's checks rewrite a tracked file. C-22 and C-24 were parked for that before desk put such a
# file back, C-22's park put off by the person; the git config changed since C-24's commit.
codex_park C-20 src/c.txt
moved_park() { # <key>: its patch committed by the supervisor, a tracked file rewritten since, parked for it
  codex_park "$1" src/c.txt
  git -C "$T/wt/$1" add -A; git -C "$T/wt/$1" -c user.name=x -c user.email=x@x commit -q -m "$1" -m "Coded by Codex; checked, committed and pushed by the desk supervisor."
  echo regenerated > "$T/wt/$1/src/c.txt"; local s; s=$(git -C "$T/wt/$1" rev-parse HEAD | cut -c1-12)
  MOVED="$1: its Codex patch was committed at $s, but its worktree has since changed (HEAD $s, or files written after it), so nothing was pushed: only the checked commit may be. Not reached: the push, PR, review and Jira steps"
  q park "$1" "$MOVED"; }
moved_park C-22; node "$B/not-now.mjs" add C-22 "$MOVED" >/dev/null
moved_park C-24; q set C-24 "park.codex_committed=$(git -C "$T/wt/C-24" rev-parse HEAD)" park.codex_config=sha256:another
# DS-2124: C-25's patch passes every check, and another author's PR #81 names it.
codex_park C-25 src/c.txt
cp "$T/stub/gh" "$T/stub/gh.rc"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  "pr list"*"--state open --limit"*) [ ! -e "$T/rc-open-fails" ] || { echo "HTTP 502 listing PRs" >&2; exit 1; }; cat "$T/rc-open.json" ;;
  "pr create"*) echo "https://github.com/acme/widgets/pull/92" ;;
  "pr list"*"--head fix/C-14 "*"number"*) echo 93 ;;
  "pr view 93 "*) printf '{"state":"OPEN","headRefName":"fix/C-14","headRefOid":"%s","isDraft":true}\n' "\$(cat "$T/rc-c14-sha")" ;;
esac
exit 0
EOF
out=$(GH_TOKEN=tok-the-checks-must-not-see node "$B/pass.mjs" 2>&1)
check "DS-1304 AC1 an allowed Codex patch is committed on the ticket's branch and pushed" \
  '[ -z "$(git -C "$T/wt/C-1" status --porcelain)" ] && [ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/C-1)" = "$(git -C "$T/wt/C-1" rev-parse HEAD)" ] && [ "$(git -C "$T/wt/C-1" show --name-only --format= HEAD)" = src/c.txt ]'
check "DS-1304 AC1 its draft PR is opened and the ticket recorded done on it, its tracker steps due" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/C-1 --title feat: C-1 make c --body-file " "$T/rc-gh.log" && [ "$(field C-1 state)" = "\"done\"" ] && [ "$(field C-1 result.pr)" = 92 ] && [ "$(field C-1 tracker_by)" = "\"codex\"" ] && [ "$(field C-1 codex_built.n)" = 4 ]'
check "DS-1304 AC4 its commit and PR body name the subscription by number and plan" \
  'git -C "$T/wt/C-1" log -1 --format=%B | grep -qF "Coded by Codex subscription #4 (plan: pro)" && head -1 "$T/state-rc/pr-bodies/C-1.md" | grep -qF "C-1, coded by Codex subscription #4 (plan: pro)"'
check "DS-1304 its PR body lists the ticket's criteria, all withheld where they hold what looks like a key" \
  'grep -qxF -- "- AC1: makes c" "$T/state-rc/pr-bodies/C-1.md" && grep -qxF -- "- (withheld: the ticket'"'"'s criteria hold what looks like a key)" "$T/state-rc/pr-bodies/C-16.md" && ! grep -qF A1b7Qz "$T/state-rc/pr-bodies/C-16.md"'
check "DS-1304 a ticket summary holding what looks like a key reaches neither the commit nor the PR's title" \
  '[ "$(git -C "$T/wt/C-16" log -1 --format=%s)" = "feat: C-16 Codex build" ] && grep -qE "^pr create .*--head fix/C-16 --title feat: C-16 Codex build --body-file " "$T/rc-gh.log" && ! grep -qF A1b7Qz "$T/rc-gh.log"'
check "DS-1304 AC2 a patch writing .env commits and pushes nothing, and parks naming the path" \
  '[ "$(git -C "$T/wt/C-2" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-2 >/dev/null && [ "$(field C-2 state)" = "\"parked\"" ] && field C-2 park.question | grep -qF ".env (an env file, which a worker may not read or write)"'
check "DS-1304 AC3 an empty patch pushes nothing and parks with the worker's final message" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-3 >/dev/null && field C-3 park.question | grep -qF "its Codex worker finished with no changes, so nothing was committed or pushed. Codex'"'"'s final message: Changed . Ran its tests"'
check "DS-1304 AC5 a failing pre-push check pushes nothing and parks naming the command" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-4 >/dev/null && [ "$(field C-4 state)" = "\"parked\"" ] && field C-4 park.question | grep -qF "but the repo'"'"'s pre-push check \`pnpm typecheck\` failed, so nothing was pushed"'
check "DS-1304 the pre-push checks run without the pass's tokens (checksEnv)" '[ "$(grep "^fix/C-1 " "$T/rc-prepush-env")" = "fix/C-1 unset" ]'
check "DS-1304 an empty new file named like a key commits and pushes nothing, and parks" \
  '[ "$(git -C "$T/wt/C-5" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-5 >/dev/null && [ "$(field C-5 state)" = "\"parked\"" ] && field C-5 park.question | grep -qF "looks like a key (ghp_)"'
check "DS-1304 a denied path named like a key is withheld from the question and the report, and the others named" \
  '[ "$(field C-15 state)" = "\"parked\"" ] && field C-15 park.question | grep -qF "[a path withheld: its name holds what looks like a key, see the worktree] (the worktree'"'"'s .claude/ folder" && field C-15 park.question | grep -qF ".env (an env file" && echo "$out" | grep -qF "C-15: its Codex patch touches " && ! { field C-15 park.question; echo "$out"; } | grep -qF A1b7Qz'
check "DS-1304 a pre-push run killed with no exit status parks as failed, not deferred to the next pass" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-6 >/dev/null && [ "$(field C-6 state)" = "\"parked\"" ] && field C-6 park.question | grep -qF "killed with no exit status"'
check "DS-1304 a commit the pre-push checks made after the checked one pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-7 >/dev/null && [ "$(field C-7 state)" = "\"parked\"" ] && field C-7 park.question | grep -qF "but its worktree has since changed" && ! grep -q "fix/C-7" "$T/rc-gh.log"'
check "DS-1304 a resumed pass whose worktree moved past the recorded commit pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-8 >/dev/null && [ "$(field C-8 state)" = "\"parked\"" ] && field C-8 park.question | grep -qF "but its worktree has since changed" && [ "$(git -C "$T/wt/C-8" log -1 --format=%s)" = sneak ]'
check "DS-1304 git config the pre-push checks wrote pushes nothing, and parks naming it" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-9 >/dev/null && [ "$(field C-9 state)" = "\"parked\"" ] && field C-9 park.question | grep -qF "but the git config its push would run with has changed since" && ! grep -q "fix/C-9" "$T/rc-gh.log"'
check "DS-1304 the pre-push checks see no global git config, so no credential helper of the person's" '[ "$(git -C "$T/repo" config --local --get desk.sneak)" = no-global ]'
check "DS-1304 a lost record of the commit, with the checks' commit and a file over it, pushes nothing, and parks" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-10 >/dev/null && [ "$(field C-10 state)" = "\"parked\"" ] && field C-10 park.question | grep -qF "but its worktree has since changed" && [ "$(git -C "$T/wt/C-10" log -1 --format=%s)" = sneak ] && [ "$(git -C "$T/wt/C-10" status --porcelain)" = "?? late.txt" ]'
check "DS-1304 a requeued attempt over an earlier attempt's commit has its own patch committed on top and pushed" \
  '[ "$(git -C "$T/rc-origin.git" rev-parse refs/heads/fix/C-11)" = "$(git -C "$T/wt/C-11" rev-parse HEAD)" ] && [ "$(git -C "$T/wt/C-11" log -1 --format=%s HEAD^)" = "C-11 first attempt" ] && [ "$(git -C "$T/wt/C-11" show HEAD:src/c.txt)" = corrected ] && [ "$(field C-11 state)" = "\"done\"" ]'
check "DS-1304 the pre-push checks run inside Codex's sandbox, with no network and a throwaway HOME" \
  'grep -F "/C-1.pre-push.sh" "$T/rc-sandbox.log" | grep -q "^HOME=[^ ]*/codex-checks/C-1.run/home TMPDIR=[^ ]*/codex-checks/C-1.run/tmp CODEX_HOME=[^ ]*/codex-checks/C-1.codex-home sandbox -P desk-checks -C $T/wt/C-1 -- bash " && ! grep -q "HOME=$HOME " "$T/rc-sandbox.log"'
check "DS-1718 AC1 a probe runs in the same sandbox before the checks, and its profile writes the run folder, with no network" \
  'grep -F "/C-1.run/home/probe-allowed" "$T/rc-sandbox.log" | grep -q "sandbox -P desk-checks -C $T/wt/C-1 -- /bin/sh -c .* desk-sandbox-probe " && [ ! -e "$T/state-rc/codex-checks/C-1.run/home/probe-allowed" ] && grep -qF "extends = \":workspace\"" "$T/state-rc/codex-checks/C-1.codex-home/config.toml" && grep -q "^\"[^\"]*/codex-checks/C-1\.run\" = \"write\"$" "$T/state-rc/codex-checks/C-1.codex-home/config.toml" && grep -qx "enabled = false" "$T/state-rc/codex-checks/C-1.codex-home/config.toml"'
check "DS-1304 an untouched env file worktree setup copied in, unignored, is left out of the patch, which is published" \
  '[ "$(field C-12 state)" = "\"done\"" ] && [ "$(git -C "$T/wt/C-12" show --name-only --format= HEAD)" = src/c.txt ] && [ "$(git -C "$T/wt/C-12" status --porcelain)" = "?? .env.local" ]'
check "DS-1304 a nested git repository in the patch commits and pushes nothing, parks naming it, and its fsmonitor never runs" \
  '[ "$(git -C "$T/wt/C-13" rev-parse HEAD)" = "$(git -C "$T/repo" rev-parse main)" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-13 >/dev/null && [ "$(field C-13 state)" = "\"parked\"" ] && field C-13 park.question | grep -qF "sub/ (a nested git repository" && [ ! -e "$T/rc-c13-fsmonitor-ran" ]'
check "DS-1304 a draft opened at this commit by a pass killed before recording it is adopted, not parked" \
  '[ "$(field C-14 state)" = "\"done\"" ] && [ "$(field C-14 result.pr)" = 93 ] && [ "$(field C-14 tracker_by)" = "\"codex\"" ] && [ "$(field C-14 codex_built.n)" = 4 ] && ! grep -q "^pr create.*fix/C-14" "$T/rc-gh.log"'
# put_back <key>: its checked commit is pushed and open as its PR, without what its checks wrote to src/c.txt.
put_back() { [ "$(git -C "$T/rc-origin.git" rev-parse "refs/heads/fix/$1")" = "$(git -C "$T/wt/$1" rev-parse HEAD)" ] && [ "$(git -C "$T/rc-origin.git" show "fix/$1:src/c.txt")" = "$1" ] && [ -z "$(git -C "$T/wt/$1" status --porcelain)" ] && [ "$(field "$1" state)" = '"done"' ] && [ "$(field "$1" result.pr)" = 92 ]; }
check "DS-2000 AC1 AC2 a tracked file the checks rewrote is put back, the checked commit pushed, and its PR names the file" \
  'put_back C-20 && grep -A3 "rewrote these tracked files" "$T/state-rc/pr-bodies/C-20.md" | grep -qxF -- "- \`src/c.txt\`" && ! grep -q "rewrote these tracked files" "$T/state-rc/pr-bodies/C-1.md"'
check "DS-2000 AC7 a ticket already parked for it, put off or not, has its checks run again and its commit published" \
  'put_back C-22 && grep -q "^fix/C-22 " "$T/rc-prepush-env" && grep -qF "rewrote these tracked files" "$T/state-rc/pr-bodies/C-22.md"'
check "DS-2000 AC5 with the git config changed, nothing is put back or pushed, on a first publish or a parked ticket's" \
  '[ "$(cat "$T/wt/C-9/src/c.txt")" = regenerated ] && [ "$(cat "$T/wt/C-24/src/c.txt")" = regenerated ] && [ "$(field C-24 state)" = "\"parked\"" ] && field C-24 park.recovery | grep -qF "its git config changed after its commit" && ! grep -q "^fix/C-24 " "$T/rc-prepush-env" && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-24 >/dev/null'
check "DS-2124 AC3 a Codex patch whose ticket another author's PR names is not pushed or opened, and the park names that PR" \
  'unpublished C-25 && [ "$(field C-25 state)" = "\"parked\"" ] && field C-25 park.recovery | grep -qF "PR #81 by grace already names it" && echo "$out" | grep -qF "C-25: its Codex patch was not published, as PR #81 by grace already names it"'
git -C "$T/repo" config --local --unset desk.sneak
codex_park C-21 src/c.txt; C7_SINCE=$(field C-7 park.since)
# DS-2124: C-23's patch passes its checks on a pass that cannot list the open PRs.
codex_park C-23 src/c.txt; : > "$T/rc-open-fails"
out=$(node "$B/pass.mjs" 2>&1); rm "$T/rc-open-fails"
check "DS-2124 AC6 with the open PRs unread nothing is pushed or opened, and the report says so" \
  'unpublished C-23 && [ "$(field C-23 state)" = "\"parked\"" ] && echo "$out" | grep -F "C-23: its Codex patch is committed, but its PRs could not be listed (the open PRs naming C-23: " | grep -qF "HTTP 502 listing PRs"'
check "DS-2000 AC4 a new file the checks left pushes nothing, and parks naming it" \
  '! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-21 >/dev/null && [ "$(field C-21 state)" = "\"parked\"" ] && field C-21 park.question | grep -qF "but its worktree has since changed" && field C-21 park.question | grep -qF "files that are not as it has them: src/new.txt)"'
check "DS-2000 AC3 a ticket parked on a commit its checks made stays on that park, not parked afresh each pass" '[ -n "$C7_SINCE" ] && [ "$(field C-7 park.since)" = "$C7_SINCE" ] && ! grep -q "C-7: its Codex patch.s worktree changed" <<<"$out"'
check "DS-1304 a second pass publishes nothing again" '[ "$(grep -c "^pr create.*fix/C-" "$T/rc-gh.log")" = 6 ]&& [ "$(field C-2 state)" = "\"parked\"" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-7 >/dev/null'
# DS-1718 AC4: a codex whose sandbox command cannot apply the profile runs nothing unsandboxed: it parks
# naming its version and what it could not apply, and pushes nothing. C-17's codex rejects -P; C-18's
# sandbox lets the probe's write outside the run's folders through.
for k in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 23 24 25; do q set "C-$k" state=done; done
codex_park C-17 src/c.txt
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.99.0"; exit 0; }
echo "\$*" >> "$T/rc-sandbox-old.log"
echo "error: unexpected argument '-P' found" >&2; exit 2
EOF
: > "$T/rc-prepush-env"
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 AC4 a codex that will not run the profile parks naming its version and the error, running no check and pushing nothing" \
  '[ "$(field C-17 state)" = "\"parked\"" ] && field C-17 park.question | grep -qF "but codex-cli 0.99.0 cannot run the repo" && field C-17 park.question | grep -qF "pre-push checks in its sandbox: its sandbox command would not run with the desk-checks profile (error: unexpected argument" &&! grep -q "pre-push.sh" "$T/rc-sandbox-old.log" && [ ! -s "$T/rc-prepush-env" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-17 >/dev/null'
q set C-17 state=done
codex_park C-18 src/c.txt
cat > "$T/stub/codex" <<EOF
#!/bin/sh
[ "\$1" = --version ] && { echo "codex-cli 0.177.4"; exit 0; }
while [ \$# -gt 0 ] && [ "\$1" != -- ]; do shift; done; shift
[ "\$4" = desk-sandbox-probe ] || { echo "\$*" >> "$T/rc-sandbox-open.log"; exit 0; }
exec "\$@"
EOF
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 AC4 a sandbox that lets a write outside the run folders through parks, running no check and pushing nothing" \
  '[ "$(field C-18 state)" = "\"parked\"" ] && field C-18 park.question | grep -qF "but codex-cli 0.177.4 cannot run the repo" && field C-18 park.question | grep -qF "pre-push checks in its sandbox: its sandbox let a write outside the worktree" &&[ ! -e "$T/rc-sandbox-open.log" ] && [ ! -s "$T/rc-prepush-env" ] && [ ! -e "$T/state-rc/codex-checks/C-18.probe-escaped" ] && ! git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-18 >/dev/null'
q set C-18 state=done
# A pass with under eleven minutes left gives its checks a fractional time left, which Node refuses as a
# timeout: they run for whole milliseconds, and the patch is pushed.
codex_park C-19 src/c.txt; cp "$T/stub/codex.ok" "$T/stub/codex"
# C-21's new file is gone, and its checks leave none now: its park, waiting since, is tried again.
rm "$T/wt/C-21/src/new.txt"; : > "$T/rc-c21-clean"
DESK_PASS_LIMIT_MS=540000 node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1718 a pass with under eleven minutes left runs the checks and pushes" \
  'grep -F "/C-19.pre-push.sh" "$T/rc-sandbox.log" | grep -q "sandbox -P desk-checks" && git -C "$T/rc-origin.git" rev-parse -q --verify refs/heads/fix/C-19 >/dev/null && [ "$(field C-19 state)" != "\"parked\"" ]'
check "DS-2000 AC7 a ticket parked on a new file is published once that file is gone" 'put_back C-21'
q set C-19 state=done; mv "$T/stub/gh.rc" "$T/stub/gh"; rm -f "$T/stub/codex" "$T/stub/codex.ok"
# #1532 AC4: the live red spell's repair, its worker failed with the fix committed and not pushed while main
# is still red, has its branch pushed and its draft opened by the pass (pushRepairFix), not asked about.
RK="base-red-main-20261126175511"; MS=$(git -C "$T/repo" rev-parse main)
git -C "$T/repo" worktree add -q -b "fix/$RK" "$T/wt/$RK" main
echo g > "$T/wt/$RK/guard.txt"; git -C "$T/wt/$RK" add guard.txt; git -C "$T/wt/$RK" commit -q -m "fix(guards): $RK add the missing guard"
red_rec "$RK" 2026-11-26T17:55:11Z
q add "$RK"; q set "$RK" state=failed lane=A "branch=fix/$RK" "worktree=$T/wt/$RK"
: > "$T/rc-gh.log"; out=$(node "$B/pass.mjs" 2>&1)
check "#1532 AC4 a red spell's repair left with an unpushed fix is pushed and opened as its draft, titled by its commit" \
  '[ "$(git -C "$T/rc-origin.git" rev-parse "refs/heads/fix/$RK")" = "$(git -C "$T/wt/$RK" rev-parse HEAD)" ] && grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/$RK --title fix\(guards\): $RK add the missing guard --body-file .*/state-rc/pr-bodies/$RK.md$" "$T/rc-gh.log" && grep -qF "Repairs the red main: \"tests\" failed on its latest run there." "$T/state-rc/pr-bodies/$RK.md"'
check "#1532 AC4 and it is recorded done on that draft, and the pass says so" \
  '[ "$(field "$RK" state)" = "\"done\"" ] && [ "$(field "$RK" result.pr)" = 91 ] && [ "$(field "$RK" draft_pr)" = 91 ] && echo "$out" | grep -qF "$RK: its worker left an unpushed fix while main is still red: pushed fix/$RK and opened draft PR #91"'
# DS-1212 AC4: with §4 Ticketless PR label set and §3 pr-edit yes, the next spell's repair opens its draft
# carrying the label from gh pr create, titled in §5 PR title's conventional form with no key.
RK2="base-red-main-20261127090000"
git -C "$T/repo" worktree add -q -b "fix/$RK2" "$T/wt/$RK2" main
echo h > "$T/wt/$RK2/clock.txt"; git -C "$T/wt/$RK2" add clock.txt; git -C "$T/wt/$RK2" commit -q -m "pin the clock in the date spec"
red_rec "$RK2" 2026-11-27T09:00:00Z
q add "$RK2"; q set "$RK2" state=failed lane=A "branch=fix/$RK2" "worktree=$T/wt/$RK2"
node -e 'const [f, g] = process.argv.slice(1), fs = require("fs"); fs.writeFileSync(g, fs.readFileSync(f, "utf8").replace(/^(\| `pr-open` .*\n)/m, "$1| `pr-edit` | Edit PRs | `yes` | `yes` |\n") + "\n## 4. Labels\n| Field | Value |\n|---|---|\n| Ticketless PR label | `no-jira` |\n\n## 5. Conventions\n| Field | Value |\n|---|---|\n| PR title | `type(scope): <TICKET> description` |\n")' "$T/config.md" "$T/config-tl.md"
: > "$T/rc-gh.log"; out=$(DESK_CONFIG="$T/config-tl.md" node "$B/pass.mjs" 2>&1)
check "DS-1212 AC4 a red-base repair in a repo with the row set opens its draft with the ticketless label, in conventional form" \
  'grep -qE "^pr create --repo acme/widgets --draft --base main --head fix/$RK2 --title fix: pin the clock in the date spec --body-file .*/state-rc/pr-bodies/$RK2.md --label no-jira$" "$T/rc-gh.log" && [ "$(field "$RK2" result.pr)" = 91 ]'
# A repair whose push origin refuses for good (its branch there moved on) keeps the head refused, so the
# stall check stops counting on that push and the red can go to a fixing PR or a second repair.
RK3="base-red-main-20261126180000"
git -C "$T/repo" worktree add -q -b "fix/$RK3" "$T/wt/$RK3" main
echo h > "$T/wt/$RK3/guard.txt"; git -C "$T/wt/$RK3" add guard.txt; git -C "$T/wt/$RK3" commit -q -m "fix(guards): $RK3 one"
git -C "$T/wt/$RK3" push -q origin "fix/$RK3" 2>/dev/null
git -C "$T/wt/$RK3" commit -q --amend -m "fix(guards): $RK3 two"
red_rec "$RK3" 2026-11-26T18:00:00Z
q add "$RK3"; q set "$RK3" state=failed lane=A "branch=fix/$RK3" "worktree=$T/wt/$RK3"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1125 a repair push origin refuses is said, and the head it refused is kept on the repair" \
  '[ "$(field "$RK3" push_refused)" = "\"$(git -C "$T/wt/$RK3" rev-parse HEAD)\"" ] && echo "$out" | grep -qF "$RK3: its worker left a fix while main is still red, but the pass did not push it: git push origin fix/$RK3 was refused"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1125 and the next pass does not try that head again" \
  'echo "$out" | grep -qF "$RK3: its worker left a fix while main is still red, but the pass did not push it: its push was refused at $(git -C "$T/wt/$RK3" rev-parse HEAD | cut -c1-12), so it is not tried again until a new commit lands"'
rm -f "$T/state-rc/base-red.json"

# DS-1214 AC3: the driver's red record is live and the batch has escalated it, but main's required
# gate has passed on the tip since the driver's last loop. The pass reads the base itself: no RED BASE
# line, the batch's base_red cleared, and a line saying so.
{ cat "$T/config.md"; printf '\n## 4. Checks\n| Field | Value |\n|---|---|\n| Required checks | `tests` |\n'; } > "$T/config-rb.md"
red_rec base-red-main-20261201002434 2026-12-01T00:24:34Z
q set-batch 'base_red={"branch":"main","check":"tests","checks":["tests"],"since":"2026-12-01T00:24:34Z","deadline":"2026-12-01T01:24:34Z","merges":[],"escalated":"2026-12-01T01:25:00Z"}'
cp "$T/stub/gh" "$T/stub/gh.rc"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  "api repos/acme/widgets/commits/$MS/check-runs"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"check_runs":[{"name":"tests","status":"completed","conclusion":"success","details_url":null}]}\n' ;;
  "api repos/acme/widgets/commits/"*" -i"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"sha":"$MS","parents":[]}\n' ;;
esac
exit 0
EOF
check "DS-1214 setup: the batch holds the red base" '[ "$(bfield base_red.check)" = "\"tests\"" ]'
out=$(DESK_CONFIG="$T/config-rb.md" node "$B/pass.mjs" 2>&1)
check "DS-1214 AC3 a required gate that turns green between the driver's red read and the pass shows no RED BASE line" \
  '! echo "$out" | grep -qE "RED BASE —|main is red:" && echo "$out" | grep -qF "main: RED BASE cleared — it reads green on the latest completed runs of its required checks"'
check "DS-1214 AC1 and the batch's base_red is cleared in that same pass" '[ "$(bfield base_red)" = null ]'

# DS-1943 AC1: a resting batch has no merge driver, so its red record is an hour old when the recheck pass
# runs for a repair whose push is owed. The pass reads main itself: still red, the fix is pushed; green on a
# rerun of the same commit, the repair is kept as flaky and pushed. $T/rc-main is what main's check reads.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/rc-gh.log"
case "\$*" in
  "api repos/acme/widgets/commits/$MS/check-runs"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"check_runs":[{"name":"tests","status":"completed","conclusion":"%s","details_url":null}]}\n' "\$(cat "$T/rc-main")" ;;
  "api repos/acme/widgets/commits/"*" -i"*) printf 'HTTP/2.0 200 OK\r\n\r\n{"sha":"$MS","parents":[]}\n' ;;
  "run view 900 "*"--attempt 1 "*) echo '{"jobs":[{"name":"tests","conclusion":"failure"}]}' ;;
  "run view 900 "*"--attempt 2 "*) echo '{"jobs":[{"name":"tests","conclusion":"success"}]}' ;;
  "run view 900 "*) echo '{"attempt":2,"headSha":"$MS","url":"https://github.com/acme/widgets/actions/runs/900"}' ;;
  "pr create"*) echo "https://github.com/acme/widgets/pull/94" ;;
esac
exit 0
EOF
# owed_repair <key> <since>: a repair done with its fix unpushed and owed, its red record an hour old.
owed_repair(){
  git -C "$T/repo" worktree add -q -b "fix/$1" "$T/wt/$1" main
  echo "$1" > "$T/wt/$1/owed.txt"; git -C "$T/wt/$1" add owed.txt; git -C "$T/wt/$1" commit -q -m "fix(guards): $1 owed"
  red_rec "$1" "$2" "$(ago 3600)"
  q add "$1"; q set "$1" state=done lane=A "branch=fix/$1" "worktree=$T/wt/$1" push_owed=yes 'red_sig=["tests||"]' 'red_runs=["900"]'; }
RK4="base-red-main-20261203080000"; echo failure > "$T/rc-main"
owed_repair "$RK4" 2026-12-03T08:00:00Z
out=$(DESK_CONFIG="$T/config-rb.md" node "$B/pass.mjs" 2>&1)
check "DS-1943 AC1 an owed push whose red record went stale with no driver is pushed once the pass reads main still red" \
  '[ "$(field "$RK4" result.pr)" = 94 ] && [ "$(field "$RK4" push_owed)" = null ] && echo "$out" | grep -qF "$RK4: its worker left an unpushed fix while main is still red: pushed fix/$RK4 and opened draft PR #94"'
RK5="base-red-main-20261204080000"; echo success > "$T/rc-main"; rm -rf "$T/state-rc/merge-driver/base-runs.json"
owed_repair "$RK5" 2026-12-04T08:00:00Z
out=$(DESK_CONFIG="$T/config-rb.md" node "$B/pass.mjs" 2>&1)
check "DS-1943 AC1 and with main green only on a rerun, it is kept as flaky and pushed, the stale red record gone" \
  '[ "$(field "$RK5" flaky.check)" = "\"tests\"" ] && [ "$(field "$RK5" result.pr)" = 94 ] && [ "$(field "$RK5" push_owed)" = null ] && [ ! -e "$T/state-rc/base-red.json" ] && echo "$out" | grep -qF "$RK5: main went green on a rerun, not on a fix"'
mv "$T/stub/gh.rc" "$T/stub/gh"; rm -f "$T/state-rc/base-red.json" "$T/state-rc/base-green.json"

# ---- DS-431: the clones behind §4 Worker read-only repos ------------------------------------------
# acme/web's default branch is not main, and this repo's origin says where its neighbours are. Each
# worker started is a line in $T/spawns.
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; else echo "\$1 \${AUTOPILOT_TASK:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"; fi
EOF
mkdir -p "$T/remotes/acme"; git init -q --bare -b trunk "$T/remotes/acme/web.git"
git clone -q "$T/remotes/acme/web.git" "$T/web-src" 2>/dev/null
git -C "$T/web-src" checkout -q -b trunk
echo one > "$T/web-src/f.txt"; git -C "$T/web-src" add f.txt; git -C "$T/web-src" commit -q -m one; git -C "$T/web-src" push -q origin trunk 2>/dev/null
git -C "$T/repo" remote set-url origin "file://$T/remotes/acme/widgets.git"
REF="$HOME/.desk-autopilot/acme__widgets/ref"
listed(){ { cat "$T/config.md"; printf '\n## 4. Tracker, tools and team\n| Field | Value |\n|---|---|\n| Worker read-only repos | %s |\n' "$1"; } > "$T/config-rr.md"; }
ready(){ q add "$1"; q set "$1" state=triaged lane=A "branch=fix/$1"; }
finish(){ q set "$1" state=done session_id=null; }
export DESK_CONFIG="$T/config-rr.md" DESK_QUEUE="$T/queue-rr.json" DESK_AUTOPILOT_STATE="$T/state-rr"
q init rr; q set-batch concurrency=5
: > "$T/spawns"

listed '`acme/web`'; mkdir -p "$REF/acme__old"; ready R-1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC1 a listed repo is cloned at its default branch's head before the worker spawns" \
  '[ "$(field R-1 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = one ] && [ "$(git -C "$REF/acme__web" rev-parse HEAD)" = "$(git -C "$T/web-src" rev-parse HEAD)" ]'
check "DS-431 a clone has no remote, so a worker that cds in has nowhere to push" '[ -z "$(git -C "$REF/acme__web" remote)" ] && ! git -C "$REF/acme__web" push origin HEAD 2>/dev/null'
check "DS-431 AC3 a clone no longer listed is deleted, and nothing unlisted is made" '[ "$(ls "$REF")" = acme__web ]'
finish R-1

echo two > "$T/web-src/f.txt"; git -C "$T/web-src" commit -q -am two; git -C "$T/web-src" push -q origin trunk 2>/dev/null
echo junk > "$REF/acme__web/stray.txt"
ready R-2; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC1 the next spawn moves the clone to the new head, and drops anything else in it" \
  '[ "$(field R-2 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = two ] && [ "$(git -C "$REF/acme__web" rev-parse HEAD)" = "$(git -C "$T/web-src" rev-parse HEAD)" ] && [ ! -e "$REF/acme__web/stray.txt" ]'
finish R-2

rm "$REF/acme__web/.git/HEAD"; ready R-3; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a clone killed part way is made again" '[ "$(field R-3 state)" = "\"running\"" ] && [ "$(cat "$REF/acme__web/f.txt")" = two ]'
finish R-3

mv "$T/remotes/acme/web.git" "$T/remotes/acme/gone.git"
mkdir -p "$T/state-rr/tickets"; echo text > "$T/state-rr/tickets/c-ticket.md"
q add c-ticket; q set c-ticket state=triaged lane=A branch=fix/c-ticket location=cloud
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a cloud ticket does not wait on a refresh" '! echo "$out" | grep -q "c-ticket: read-only repo" && ! field c-ticket park.question | grep -q "read-only repo"'
q drop c-ticket
ready R-4; ready R-5; q set R-5 handoff=pending handoff_stage=4b worktree="$T/wt/R-5"; : > "$T/spawns"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC5 a repo that cannot be refreshed parks the ticket, naming the repo and the failure" \
  '[ "$(field R-4 state)" = "\"parked\"" ] && field R-4 park.question | grep -q "read-only repo could not be refreshed.*acme/web: fatal: " && echo "$out" | grep -q "R-4: read-only repo could not be refreshed"'
check "DS-431 AC5 no worker is spawned to read the stale copy, whichever way it would have started" \
  '[ ! -s "$T/spawns" ] && [ "$(field R-5 state)" = "\"parked\"" ] && field R-5 park.question | grep -q "read-only repo could not be refreshed" && [ "$(field R-5 handoff)" = null ] && [ "$(field R-5 handoff_stage)" = "\"4b\"" ]'
q drop R-4; q drop R-5
q set-batch concurrency=1; ready R-8; ready R-9; ready R-10; q set R-8 resume=pending resume_why=x
out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 a killed worker waits with its session kept, and parks take the slots a worker would have" \
  '[ ! -s "$T/spawns" ] && [ "$(field R-8 state)" = "\"triaged\"" ] && [ "$(field R-8 resume)" = "\"pending\"" ] && echo "$out" | grep -q "R-8: read-only repo could not be refreshed.*session is kept" && [ "$(field R-9 state)" = "\"parked\"" ] && [ "$(field R-10 state)" = "\"triaged\"" ]'
q drop R-8; q drop R-9; q drop R-10; q set-batch concurrency=5
mv "$T/remotes/acme/gone.git" "$T/remotes/acme/web.git"

# Every fetch hangs. It writes its arguments, and when it ends, how many whole seconds it ran before
# the pass stopped it, or "answered" if the pass waited the hang out.
mkdir -p "$T/hung-git"; cat > "$T/hung-git/git" <<EOF
#!/bin/sh
case "\$*" in *fetch*)
  s=\$(date +%s); trap 'echo "stopped after \$(( \$(date +%s) - s ))s" >> "$T/hung-ends"; kill \$! 2>/dev/null; exit 143' TERM
  echo "\$*" >> "$T/hung-fetches"
  sleep 30 </dev/null >/dev/null 2>&1 & wait \$!
  echo answered >> "$T/hung-ends"; exit 0;;
esac
exec "$(command -v git)" "\$@"
EOF
chmod +x "$T/hung-git/git"
ready R-11; : > "$T/hung-fetches"; : > "$T/hung-ends"; out=$(PATH="$T/hung-git:$PATH" DESK_READ_REPO_REFRESH_MS=1000 node "$B/pass.mjs" 2>&1)
check "DS-431 a hung remote parks within the refresh's own limit" '[ "$(field R-11 state)" = "\"parked\"" ] && field R-11 park.question | grep -q "acme/web: the refresh ran past its 1 seconds"'
check "DS-779 a hung remote holds the pass for the refresh limit, not for as long as git hangs" \
  '[ -s "$T/hung-ends" ] && [ "$(wc -l < "$T/hung-ends")" = "$(wc -l < "$T/hung-fetches")" ] && ! grep -qv "^stopped after [0-3]s$" "$T/hung-ends"'
check "DS-779 once one remote call runs out, the pass tries no more: the refresh's fetch and one of its own" '[ "$(wc -l < "$T/hung-fetches")" -le 2 ]'
q drop R-11

listed '`none`'; [ -d "$REF/acme__web" ] && had_clone=1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC3 the row set back to none deletes the clone on a pass with nothing to spawn" '[ "$had_clone" = 1 ] && [ -z "$(ls "$REF")" ]'

listed '`not a repo`'; ready R-6; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 an item that is not owner/name parks rather than dropping out" '[ "$(field R-6 state)" = "\"parked\"" ] && field R-6 park.question | grep -q "not a repo: it is not owner/name"'
q drop R-6

listed '`none`'; ready R-7; out=$(node "$B/pass.mjs" 2>&1)
check "DS-431 AC4 at none a spawn makes no clone" '[ "$(field R-7 state)" = "\"running\"" ] && [ -z "$(ls "$REF")" ]'

url(){ node --input-type=module -e "import { cloneUrl } from '$B/read-repos.mjs'; console.log(cloneUrl(process.argv[1], 'acme/web'))" "$1"; }
check "DS-431 a clone is addressed by this repo's own transport and host" \
  '[ "$(url git@github.com:me/own.git)" = git@github.com:acme/web.git ] && [ "$(url https://github.com/me/own)" = https://github.com/acme/web ] && [ "$(url ssh://git@ghe.example/me/own.git)" = ssh://git@ghe.example/acme/web.git ] && [ "$(url "")" = https://github.com/acme/web.git ]'

# A migrate that failed in setup reaches the worker's briefing, and one that did not says nothing.
spawns_x3_batch
X70B=$(find "$T" -path '*briefings/X-70.md' | head -n 1)
check "a clean setup's briefing says nothing about the database" '[ -n "$X70B" ] && ! grep -q "Your database did not migrate" "$X70B"'
spawns_x2_batch
X8B=$(find "$T" -path '*briefings/X-8.md' | head -n 1)
check "a failed migrate is in the worker's briefing, naming the database and the log" \
  '[ -n "$X8B" ] && grep -q "Setup could not apply migrations to widgets_x_8" "$X8B" && grep -q ".desk-migrate.log" "$X8B"'

# ---- issue links a worker asks for: AUTOPILOT_LINK, made by the pass under §3 jira-edit
# The fake desk-jira logs each call and links anything but L-404, which does not exist. Its get --json
# reads an issue's links from jira-links-<KEY>.json, none when there is no such file.
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira-calls"
case "\$1" in
  link) [ "\$4" = L-404 ] && { echo "desk-jira: Issue Does Not Exist (404)" >&2; exit 1; }; echo "linked: \$2 relates to \$4 (read back)" ;;
  get) printf '{"key":"%s","fields":{"issuelinks":' "\$2"; if [ -f "$T/jira-links-\$2.json" ]; then cat "$T/jira-links-\$2.json"; else printf '[]'; fi; echo '}}' ;;
  *) exit 0 ;;
esac
EOF
chmod +x "$T/stub/desk-jira"
for v in y:yes a:ask; do sed -e "s#^\(| \`pr-images\` .*\)\$#\1\\
| \`jira-edit\` | Edit tickets | \`yes\` | \`${v#*:}\` |#" "$T/config.md" > "$T/config-l${v%%:*}.md"
  printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `L-[0-9]+` |\n' >> "$T/config-l${v%%:*}.md"; done
lrun(){ local k=$1; shift; q add "$k"; q set "$k" state=running "branch=fix/$k" "session_id=gone-$k"; say "$@" > "$T/state-l/logs/$k.log"; }
export DESK_CONFIG="$T/config-ly.md" DESK_QUEUE="$T/queue-l.json" DESK_AUTOPILOT_STATE="$T/state-l"
mkdir -p "$T/state-l/logs"; q init l
lrun L-1 "AUTOPILOT_LINK: L-1 relates-to L-2" "AUTOPILOT_DONE: pr=41 jira=In Review"
lrun L-3 "AUTOPILOT_LINK: L-3 relates-to OT-9" "AUTOPILOT_DONE: pr=43 jira=In Review"
lrun L-4 "AUTOPILOT_LINK: L-4 relates-to L-404" "AUTOPILOT_DONE: pr=44 jira=In Review"
lrun L-5 "AUTOPILOT_LINK: L-5 blocked-by L-2" "AUTOPILOT_DONE: pr=45 jira=In Review"
lrun L-6 "AUTOPILOT_LINK: L-6 relates-to L-2" "AUTOPILOT_PARK: Which empty state copy?"
lrun L-10 "AUTOPILOT_LINK: L-10 relates-to" "AUTOPILOT_DONE: pr=50 jira=In Review"
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
# A finished ticket with a link not made parks naming why and the command, on its PR, and clears back
# to done once each link is read on Jira.
kept(){ [ "$(field "$1" state)" = '"parked"' ] && field "$1" park.question | grep -qF "Issue links not made: $2" && [ "$(field "$1" park.clears_when.kind)" = '"links-made"' ] && [ "$(field "$1" follow_on)" = null ]; }
check "DS-557 AC1 with §3 jira-edit yes, the pass makes the link, read back, and the ticket is done, not parked" \
  'grep -qx "link L-1 relates-to L-2" "$T/jira-calls" && [ "$(field L-1 state)" = "\"done\"" ] && [ "$(field L-1 park)" = null ] && [ "$(field L-1 follow_on)" = null ] && echo "$out" | grep -qF "L-1 link: linked: L-1 relates to L-2 (read back)"'
check "DS-557 AC1 a worker that parks has its link made too, and its question is its own" \
  'grep -qx "link L-6 relates-to L-2" "$T/jira-calls" && [ "$(field L-6 state)" = "\"parked\"" ] && [ "$(field L-6 park.question)" = "\"Which empty state copy?\"" ] && [ "$(field L-6 follow_on)" = null ]'
check "DS-557 AC3 a link to another project is not made: the ticket parks on its PR with why and the command" \
  '! grep -q "^link L-3" "$T/jira-calls" && kept L-3 "OT-9 is not in L-3'"'"'s project L, so the pass does not link it: desk-jira link L-3 relates-to OT-9" && [ "$(field L-3 result.pr)" = 43 ] && [ "$(field L-3 park.clears_when.pr)" = 43 ] && echo "$out" | grep -qF "L-3: Issue links not made: OT-9" && echo "$out" | grep -qF "records L-3 done again on PR #43 once it reads them on Jira" && ! echo "$out" | grep -qF "its worker said: pr=43 jira=In Review"'
check "DS-557 AC3 a link to a ticket that does not exist keeps desk-jira's reason" \
  'kept L-4 "desk-jira refused it (desk-jira: Issue Does Not Exist (404)): desk-jira link L-4 relates-to L-404"'
check "DS-557 a Blocks link is never made by the pass, and is kept for the person" \
  '! grep -q "^link L-5" "$T/jira-calls" && kept L-5 "a Blocks link changes the order tickets spawn in, so a person makes it: desk-jira link L-5 blocked-by L-2"'
check "DS-557 AC3 a request that does not read parks with the reason, waiting for an answer" \
  '[ "$(field L-10 state)" = "\"parked\"" ] && field L-10 park.question | grep -qF "Issue links not made: the request does not read" && [ "$(field L-10 park.clears_when.kind)" = "\"none\"" ]'
export DESK_CONFIG="$T/config-la.md"
lrun L-7 "AUTOPILOT_LINK: L-7 relates-to L-2" "AUTOPILOT_DONE: pr=47 jira=In Review"
lrun L-8 "AUTOPILOT_LINK: L-8 relates-to L-2" "AUTOPILOT_PARK: Which empty state copy?"
# A later round's DONE with follow-ons of its own keeps the link step an earlier round left.
lrun L-9 "AUTOPILOT_DONE: pr=49 jira=In Review follow_on=[{\"step\":\"post the note\",\"row\":\"jira-comment\"}]"
q set L-9 'follow_on=[{"step":"Issue link not made: earlier","row":"jira-edit"}]'
: > "$T/jira-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-557 AC2 with §3 jira-edit ask, nothing is linked and the ticket parks with the exact command" \
  '! grep -q "^link" "$T/jira-calls" && kept L-7 "config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-7 relates-to L-2" && [ "$(field L-7 result.pr)" = 47 ]'
check "its park carries the links act code" '[ "$(field L-7 park.act)" = "\"links\"" ]'
# The person runs the command: the next pass reads the link on Jira and L-7 is done again on its PR.
echo '[{"type":{"name":"Relates","inward":"relates to","outward":"relates to"},"outwardIssue":{"key":"L-2"}}]' > "$T/jira-links-L-7.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-557 AC2 once the person has made the link, the parked ticket goes back to done on its PR" \
  '[ "$(field L-7 state)" = "\"done\"" ] && [ "$(field L-7 park)" = null ] && [ "$(field L-7 result.pr)" = 47 ] && echo "$out" | grep -F "L-7: review read from the PR: " | grep -qF "; issue links L-7 relates-to L-2 made, each read on Jira: recorded done again on PR #47" && [ "$(field L-3 state)" = "\"parked\"" ]'
check "DS-557 AC2 a worker's own park carries the command in its question, and keeps it past the park" \
  '[ "$(field L-8 state)" = "\"parked\"" ] && field L-8 park.question | grep -qF "Which empty state copy?. Issue links not made: config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-8 relates-to L-2" && field L-8 follow_on | grep -qF "Issue link not made: config §3 jira-edit is \\\"ask\\\", so the pass did not make it: desk-jira link L-8 relates-to L-2"'
# linkThere on five links, in order. A function, as bash brace-expands the object literals in a check's eval.
there(){ node --input-type=module -e "import { linkThere } from '$B/link-requests.mjs'; const dup = { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' }; const rel = { name: 'Relates', inward: 'relates to', outward: 'relates to' }; const l = (type) => ({ key: 'L-1', type, other: 'L-2' }); console.log([linkThere([{ type: dup, inwardIssue: { key: 'L-2' } }], l('duplicates')), linkThere([{ type: dup, outwardIssue: { key: 'L-2' } }], l('duplicates')), linkThere([{ type: dup, inwardIssue: { key: 'L-2' } }], l('is-duplicated-by')), linkThere([{ type: rel, inwardIssue: { key: 'L-2' } }], l('relates-to')), linkThere([{ type: rel, outwardIssue: { key: 'L-3' } }], l('relates-to'))].join());"; }
check "DS-557 a links-made park reads direction as desk-jira link does: duplicates is not met by is duplicated by" '[ "$(there)" = "false,true,true,true,false" ]'
check "DS-557 a later round's follow-ons keep the link step an earlier round left" \
  '[ "$(field L-9 follow_on)" = "[{\"step\":\"Issue link not made: earlier\",\"row\":\"jira-edit\"},{\"step\":\"post the note\",\"row\":\"jira-comment\"}]" ]'

# DS-689 AC6: a §4 Append-only paths row that is not a list of path globs is named in the pass report;
# a row of globs is not.
export DESK_QUEUE="$T/queue-ao.json" DESK_AUTOPILOT_STATE="$T/state-ao"; mkdir -p "$T/state-ao/logs"
q init ao
{ cat "$T/config.md"; printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Append-only paths | messages and the locales |\n'; } > "$T/config-ao-bad.md"
{ cat "$T/config.md"; printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Append-only paths | `messages/*.json` |\n'; } > "$T/config-ao.md"
out=$(DESK_CONFIG="$T/config-ao-bad.md" node "$B/pass.mjs" 2>&1)
check "DS-689 AC6 a malformed Append-only paths row is named in the pass report, read as none" \
  'echo "$out" | grep -qF "collisions: config §4 \"Append-only paths\" is not a list of path globs (messages and the locales) — read as none"'
out=$(DESK_CONFIG="$T/config-ao.md" node "$B/pass.mjs" 2>&1)
check "DS-689 AC6 a row of globs is not named" '! echo "$out" | grep -qF "Append-only paths"'

# DS-759: base drift names the tickets still being worked whose worktree is behind main, not done ones.
export DESK_QUEUE="$T/queue-bd.json" DESK_AUTOPILOT_STATE="$T/state-bd"; mkdir -p "$T/state-bd/logs"
q init bd
for k in D-1 D-2; do git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k" refs/remotes/origin/main; done
git -C "$T/repo" update-ref refs/remotes/origin/main "$(git -C "$T/repo" commit-tree -p refs/remotes/origin/main -m ahead 'refs/remotes/origin/main^{tree}')"
q add D-1; q set D-1 state=done lane=A branch=fix/D-1 "worktree=$T/wt/D-1" result.pr=901
q add D-2; q set D-2 state=running lane=A branch=fix/D-2 "worktree=$T/wt/D-2" session_id=live-1
out=$(node "$B/pass.mjs" 2>&1)
check "DS-759 AC8 a running ticket whose worktree is behind main is listed as base drift" 'echo "$out" | grep "^base drift: " | grep -qE "D-2 is [1-9][0-9]* behind main"'
check "DS-759 AC7 a done ticket whose worktree is behind main is not" '! echo "$out" | grep "^base drift: " | grep -qF "D-1"'

# DS-570 AC2: once a PR merges, each criterion its last desk-review (by the §1 handle) left for after the
# merge is a follow-on step on the ticket, which needs-you lists; the steps it had are kept, a review by
# anyone else adds none, and a PR whose review left none gains none.
export DESK_QUEUE="$T/queue-pm.json" DESK_AUTOPILOT_STATE="$T/state-pm" DESK_CONFIG="$T/config-pm.md"; mkdir -p "$T/state-pm/logs"
{ cat "$T/config.md"; printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `ben` |\n'; } > "$T/config-pm.md"
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { render, postMergeSection } from '$B/../../skills/desk-review/bin/verdict.mjs';
const sha = 'a'.repeat(40), seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }];
const results = (o) => ({ sha, round: 1, gaps: 0, skipped_files: 0, seats, findings: [], ...o });
const later = results({ post_merge: [{ gap: 'AC7', needs: 'production', step: 'fill in the switch date at the production relay run' }, { gap: 'AC8', needs: 'staging', step: 'place a test call on staging' }] });
const body = (r) => [render(r), '', postMergeSection(r)].join('\n');
const other = results({ post_merge: [{ gap: 'AC9', needs: 'device', step: 'someone else says so' }] });
const pr = (n, reviews) => JSON.stringify({ state: 'MERGED', url: 'https://github.com/acme/widgets/pull/' + n, mergedAt: '2026-11-10T09:00:00Z', headRefOid: sha, mergeCommit: { oid: 'b'.repeat(40) }, statusCheckRollup: [], reviews });
writeFileSync('$T/pm-702.json', pr(702, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(results({ gaps: 2 })) }, { author: { login: 'ben' }, state: 'COMMENTED', body: body(later) }, { author: { login: 'mallory' }, state: 'COMMENTED', body: body(other) }]));
writeFileSync('$T/pm-703.json', pr(703, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(results({})) }]));
writeFileSync('$T/pm-704.json', pr(704, [{ author: { login: 'mallory' }, state: 'COMMENTED', body: body(other) }]));
// DS-787: a review whose post-merge criteria word the worker's two follow steps differently.
const reworded =results({ post_merge: [{ gap: 'AC5', needs: 'production', step: 'manual production run: open Osteopaths in the production portal' }, { gap: 'AC6', needs: 'staging', step: 'staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project' }] });
writeFileSync('$T/pm-711.json', pr(711, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-712.json', pr(712, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-713.json', pr(713, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
writeFileSync('$T/pm-714.json', pr(714, [{ author: { login: 'ben' }, state: 'COMMENTED', body: body(reworded) }]));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 702 "*) cat "$T/pm-702.json" ;;
  "pr view 703 "*) cat "$T/pm-703.json" ;;
  "pr view 704 "*) cat "$T/pm-704.json" ;;
  "pr view 711 "*) cat "$T/pm-711.json" ;;
  "pr view 712 "*) cat "$T/pm-712.json" ;;
  "pr view 713 "*) cat "$T/pm-713.json" ;;
  "pr view 714 "*) cat "$T/pm-714.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/gh"
q init pm
q add PM-1; q set PM-1 state=done result.pr=702
q add PM-2; q set PM-2 state=done result.pr=703
q add PM-3; q set PM-3 state=done result.pr=704
q add PM-10; q set PM-10 state=done result.pr=711 \
  'follow_on=[{"step":"after the promotion, open Osteopaths in the production portal","row":null},{"step":"after the promotion, delete AUTOMATED_TESTS_ENABLED from the staging portal Vercel project","row":null}]'
q add PM-11; q set PM-11 state=done result.pr=712 'follow_on=[{"step":"Issue link not made: PM-11 blocks PM-12","row":"jira-edit"}]'
q add PM-13; q set PM-13 state=done result.pr=713 post_merge_read=709 \
  'follow_on=[{"step":"Check after the merge: AC2 (needs device): play the clip on a phone","row":null}]'
# DS-788: an earlier PR's unrun criteria worded as the new PR's: the same words under another gate are another step.
q add PM-14; q set PM-14 state=done result.pr=714 post_merge_read=710 \
  'follow_on=[{"step":"manual production run: open Osteopaths in the production portal","row":null,"from":"review","after":"main"},{"step":"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project","row":null,"from":"review","after":"main"}]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
pending(){ node --input-type=module -e "import { readFileSync } from 'node:fs'; import { followOnPending } from '$B/harvest.mjs'; console.log(followOnPending(JSON.parse(readFileSync('$DESK_QUEUE', 'utf8')).tickets['$1']))"; }
check "DS-570 AC2 DS-785 AC2 DS-787 AC2 a merged PR whose worker declared no follow step lists its post-merge criteria, naming no §3 row, gated on production or main as each needs" \
  '[ "$(field PM-1 follow_on | jq -c "[.[] | [.step, .row]]")" = "[[\"fill in the switch date at the production relay run\",null],[\"place a test call on staging\",null]]" ] && [ "$(field PM-1 follow_on | jq -c "[.[] | .after]")" = "[\"production\",\"main\"]" ] && echo "$out" | grep -qF "merge recorded: PM-1 (PR #702): 2 criteria its review left for after the merge, now follow-on steps"'
check "DS-788 AC5 a post-merge criterion is stored as its step alone, with no review prefix, marked as the review's" \
  '! field PM-1 follow_on | grep -qE "Check after the merge|Verification:|\(needs " && [ "$(field PM-1 follow_on | jq -c "[.[] | .from]")" = "[\"review\",\"review\"]" ]'
check "DS-787 AC1 a merged PR whose worker declared follow steps keeps only those, adding none of its review's post-merge criteria" \
  '[ "$(field PM-10 follow_on | jq -c "[.[].step]")" = "[\"after the promotion, open Osteopaths in the production portal\",\"after the promotion, delete AUTOMATED_TESTS_ENABLED from the staging portal Vercel project\"]" ] && [ "$(field PM-10 post_merge_read)" = 711 ] && ! echo "$out" | grep -qF "merge recorded: PM-10 (PR #711): 2 criteria"'
check "DS-787 AC3 a ticket whose only follow steps are link steps gains the post-merge criteria after them" \
  '[ "$(field PM-11 follow_on | jq -c "[.[].step]")" = "[\"Issue link not made: PM-11 blocks PM-12\",\"manual production run: open Osteopaths in the production portal\",\"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project\"]" ]'
check "DS-787 a requeued ticket whose only kept steps are an earlier PR's unrun criteria gains the new PR's criteria after them" \
  '[ "$(field PM-13 follow_on | jq -c "[.[].step]")" = "[\"Check after the merge: AC2 (needs device): play the clip on a phone\",\"manual production run: open Osteopaths in the production portal\",\"staging variable removed: AUTOMATED_TESTS_ENABLED gone from the staging portal Vercel project\"]" ] && [ "$(field PM-13 post_merge_read)" = 713 ]'
check "DS-788 a kept criterion worded as a new one is that one only under the same gate: a production criterion is added beside a main one worded the same" \
  '[ "$(field PM-14 follow_on | jq -c "[.[] | .after]")" = "[\"main\",\"main\",\"production\"]" ] && [ "$(field PM-14 follow_on | jq -r ".[2].step")" = "manual production run: open Osteopaths in the production portal" ]'
check "DS-570 AC2 so needs-you lists them as the ticket's follow item" '[ "$(pending PM-1)" = true ]'
check "DS-785 the pass keeps the merged PR's merge commit, which needs-you judges a gated step by" \
  '[ "$(field PM-1 pr_status.merge_commit)" = "\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"" ]'
check "DS-570 a review that left none, or one by anyone but the §1 handle, adds no follow-on step" \
  '[ "$(field PM-2 merged_at)" != null ] && [ "$(field PM-2 follow_on)" = null ] && [ "$(field PM-3 follow_on)" = null ] && [ "$(pending PM-3)" = false ]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
# The one call a settled pass still makes is the pass's one open-PR list (DS-1334 AC5), which the
# ticketless PRs step filters: it reads no merged PR again.
# A merged PR's stage read (merge-stages.mjs) is the next of the backlog each pass, never one read before.
check "DS-570 the next pass reads no PR again and adds no step twice" '! grep -v "^pr list .* --state open --limit [0-9]* --json number,title,url," "$T/gh-calls" | grep -v "mergedAt timelineItems" | grep -q . &&[ "$(field PM-1 follow_on.length)" = 2 ] && [ "$(field PM-10 follow_on.length)" = 2 ] && [ "$(field PM-11 follow_on.length)" = 3 ] && [ "$(field PM-13 follow_on.length)" = 3 ] && [ "$(field PM-14 follow_on.length)" = 3 ]'
# A merge recorded before the pass read it still gains its steps: the merge driver's (merged_at set, its
# kept status still open), and needs-you's done or a hand-shipped ticket's (the kept status set merged,
# carrying the criteria an earlier read of the open PR kept).
node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('$T/pm-705.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/705'));
writeFileSync('$T/pm-710.json', JSON.stringify({ ...JSON.parse(readFileSync('$T/pm-702.json', 'utf8')), reviews: [], url: 'https://github.com/acme/widgets/pull/710' }));
const open = JSON.parse(readFileSync('$T/pm-702.json', 'utf8'));
writeFileSync('$T/pm-709.json', JSON.stringify({ ...open, state: 'OPEN', mergedAt: '0001-01-01T00:00:00Z', url: open.url.replace('/pull/702', '/pull/709') }));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 705 "*) cat "$T/pm-705.json" ;;
  "pr view 709 "*) cat "$T/pm-709.json" ;;
  "pr view 710 "*) cat "$T/pm-710.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
kept='[{"step":"Check after the merge: AC7 (needs production): fill in the switch date","row":null}]'
q add PM-4; q set PM-4 state=done result.pr=705 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":705,"state":"OPEN","checks":[]}'
q add PM-5; q set PM-5 state=done result.pr=706 "pr_status={\"pr\":706,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-6; q set PM-6 state=done result.pr=707 merged_at=2026-11-10T09:00:00Z "pr_status={\"pr\":707,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-7; q set PM-7 state=done result.pr=708 merged_at=2026-11-01T09:00:00Z follow_on_done=2026-11-02T09:00:00Z \
  'follow_on=[{"step":"run the backfill","row":"jira-comment"}]' \
  "pr_status={\"pr\":708,\"state\":\"MERGED\",\"merged_at\":\"2026-11-10T09:00:00Z\",\"checks\":[],\"post_merge\":$kept}"
q add PM-8; q set PM-8 state=done result.pr=709
# A merge needs-you's done recorded carries no merge commit: a step gated on production has its PR read
# again for one, and a step with no gate does not (PM-6 above).
q add PM-9; q set PM-9 state=done result.pr=710 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":710,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","checks":[]}' \
  'follow_on=[{"step":"open the portal","row":null,"after":"production"}]'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-785 a merge recorded with no merge commit, owing a gated follow step, has its PR read again for the commit" \
  'grep -qE "pr view 710 " "$T/gh-calls" && [ "$(field PM-9 pr_status.merge_commit)" = "\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"" ] && [ "$(field PM-9 follow_on.length)" = 1 ]'
check "DS-570 an open PR's kept status carries its post-merge criteria, and they are no follow-on step before the merge" \
  '[ "$(field PM-8 pr_status.post_merge.length)" = 2 ] && [ "$(field PM-8 follow_on)" = null ]'
check "DS-570 AC2 a requeued ticket whose earlier follow-on item was run lists its new PR's post-merge steps alone" \
  '[ "$(field PM-7 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date\"]" ] && [ "$(field PM-7 follow_on_done)" = null ] && [ "$(pending PM-7)" = true ]'
check "DS-570 AC2 a PR the merge driver merged and recorded first still gains its post-merge steps" \
  '[ "$(field PM-4 follow_on.length)" = 2 ] && [ "$(field PM-4 merged_at)" = "\"2026-11-10T09:00:00Z\"" ] && [ "$(pending PM-4)" = true ]'
check "DS-570 AC2 a merge needs-you or a hand-ship recorded gains the steps its kept status names, reading no PR" \
  '[ "$(field PM-5 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date\"]" ] && [ "$(field PM-5 merged_at)" != null ] && [ "$(field PM-6 follow_on.length)" = 1 ] && ! grep -qE "pr view 70[67] " "$T/gh-calls"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-570 and once they are follow-on steps, no pass reads those PRs or adds them again" \
  '! grep -qE "pr view (70[4-8]|710) " "$T/gh-calls" && [ "$(field PM-4 follow_on.length)" = 2 ] && [ "$(field PM-5 follow_on.length)" = 1 ] && [ "$(field PM-6 follow_on.length)" = 1 ] && [ "$(field PM-7 follow_on.length)" = 1 ]'
# DS-796: one PR recorded on two tickets, by the pass's shippedElsewhere on PM-15 (queued first) and by
# the merge driver's shipped_pr on PM-16. Both get its status from one read, so neither owes it for good.
node --input-type=module -e "
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('$T/pm-715.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/715'));
writeFileSync('$T/pm-716.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/716'));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 715 "*) cat "$T/pm-715.json" ;;
  "pr view 716 "*) cat "$T/pm-716.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
q add PM-15; q set PM-15 state=done result.pr=715
q add PM-16; q set PM-16 state=done result.pr=715 shipped_pr=715 merged_at=2026-11-10T09:00:00Z
# PR 716's criteria were already taken by PM-19 (its follow item since run): PM-18, recorded on it later
# with a lower key, takes none.
q add PM-18; q set PM-18 state=done result.pr=716 shipped_pr=716 merged_at=2026-11-10T09:00:00Z
q add PM-19; q set PM-19 state=done result.pr=716 merged_at=2026-11-10T09:00:00Z post_merge_read=716
unmade(){ node --input-type=module -e "import { readFileSync } from 'node:fs'; import { postMergeUnmade } from '$B/harvest.mjs'; console.log(postMergeUnmade(JSON.parse(readFileSync('$DESK_QUEUE', 'utf8')).tickets['$1']))"; }
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 a PR recorded on two tickets is read once, and each keeps its status, so the merge driver's owes its review no longer" \
  '[ "$(grep -c "pr view 715 " "$T/gh-calls")" = 1 ] && [ "$(field PM-15 pr_status.pr)" = 715 ] && [ "$(field PM-16 pr_status.pr)" = 715 ] && [ "$(field PM-16 post_merge_read)" = 715 ] && [ "$(unmade PM-16)" = false ] && [ "$(unmade PM-15)" = false ]'
check "DS-796 and its review's post-merge criteria go to one of the two tickets, so the person is not asked for each twice" \
  '[ "$(field PM-15 follow_on.length)" = 2 ] && [ "$(field PM-16 follow_on)" = null ] && [ "$(field PM-16 post_merge_by)" = "\"PM-15\"" ] && [ "$(field PM-15 post_merge_by)" = null ]'
check "DS-796 a ticket recorded on a PR whose criteria another ticket already took takes none, whatever its key" \
  '[ "$(field PM-18 follow_on)" = null ] && [ "$(field PM-18 post_merge_read)" = 716 ] && [ "$(field PM-18 post_merge_by)" = "\"PM-19\"" ] && [ "$(unmade PM-18)" = false ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 nor on a later pass" '[ "$(field PM-15 follow_on.length)" = 2 ] && [ "$(field PM-16 follow_on)" = null ]'
# PR 717 is also recorded on PM-20, archived and never given its criteria (a requeued ticket re-shipped
# on it): an archived ticket is never written, so the live PM-21 takes them, whatever the keys.
# PR 718's lower key PM-22 keeps a merged status naming no criteria (needs-you's done), so the pass skips
# it, and PM-23, which reads the PR, writes PM-22's share before stamping itself.
# PR 719's lower key PM-24 was recorded done on another repo's PR #719 (needs-you's elsewhereDone), and
# PR 720's lower key PM-26 is archived on it and readmitted, queued: neither takes the criteria.
node --input-type=module -e "
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
for (const n of [717, 718, 719, 720, 721]) writeFileSync('$T/pm-' + n + '.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('/pull/702', '/pull/' + n));
// PR 722 as GitHub names it after the repo was renamed: the remote still says acme/widgets.
writeFileSync('$T/pm-722.json', readFileSync('$T/pm-702.json', 'utf8').replaceAll('acme/widgets/pull/702', 'acme/renamed/pull/722'));
const f = '${DESK_QUEUE%.json}.archive.json';
const a = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { tickets: {} };
const gone = (key, pr) => ({ key, type: 'Task', lane: 'A', state: 'done', park: null, result: { pr }, merged_at: '2026-11-10T09:00:00Z',
  pr_status: { pr, state: 'MERGED', merged_at: '2026-11-10T09:00:00Z', checks: [] }, archived_at: '2026-11-10T10:00:00Z' });
a.tickets['PM-20'] = gone('PM-20', 717);
a.tickets['PM-26'] = gone('PM-26', 720);
writeFileSync(f, JSON.stringify(a));
"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr view 717 "*) cat "$T/pm-717.json" ;;
  "pr view 718 "*) cat "$T/pm-718.json" ;;
  "pr view 719 "*) cat "$T/pm-719.json" ;;
  "pr view 720 "*) cat "$T/pm-720.json" ;;
  "pr view 721 "*) cat "$T/pm-721.json" ;;
  "pr view 722 "*) cat "$T/pm-722.json" ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
# PR 721's PM-29, reached first, keeps criteria from before the last review; its owner PM-28 has no status.
q add PM-29; q set PM-29 state=done result.pr=721 merged_at=2026-11-10T09:00:00Z \
  'pr_status={"pr":721,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","url":"https://github.com/acme/widgets/pull/721","checks":[],"post_merge":[{"step":"a criterion the last review dropped"}]}'
q add PM-28; q set PM-28 state=done result.pr=721 merged_at=2026-11-10T09:00:00Z
q add PM-30; q set PM-30 state=done result.pr=722
q add PM-21; q set PM-21 state=done result.pr=717 merged_at=2026-11-10T09:00:00Z
q add PM-22; q set PM-22 state=done result.pr=718 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":718,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","merge_commit":"c","checks":[]}'
q add PM-23; q set PM-23 state=done result.pr=718 shipped_pr=718 merged_at=2026-11-10T09:00:00Z
q add PM-24; q set PM-24 state=done result.pr=719 merged_at=2026-11-10T09:00:00Z 'pr_status={"pr":719,"state":"MERGED","merged_at":"2026-11-10T09:00:00Z","url":"https://github.com/acme/elsewhere/pull/719"}'
q add PM-25; q set PM-25 state=done result.pr=719 merged_at=2026-11-10T09:00:00Z
q add PM-26; q set PM-26 state=queued result.pr=720
q add PM-27; q set PM-27 state=done result.pr=720 merged_at=2026-11-10T09:00:00Z
out=$(node "$B/pass.mjs" 2>&1)
check "DS-796 an archived ticket on the PR that never took its criteria is not their owner: the live ticket takes them" \
  '[ "$(field PM-21 follow_on.length)" = 2 ] && [ "$(field PM-21 post_merge_by)" = null ] && [ "$(field PM-21 post_merge_read)" = 717 ] && [ "$(field PM-20 follow_on)" = null ]'
check "DS-796 a ticket done on a PR of the same number in another repo is not their owner either: the ticket on this repo takes them" \
  '[ "$(field PM-25 follow_on.length)" = 2 ] && [ "$(field PM-25 post_merge_by)" = null ] && [ "$(field PM-24 follow_on)" = null ] && [ "$(field PM-24 post_merge_read)" = null ]'
check "DS-796 a shared PR gives its owner the criteria of a read this pass, not those another ticket kept from before the last review" \
  '[ "$(field PM-28 follow_on | jq -c "[.[].step]")" = "[\"fill in the switch date at the production relay run\",\"place a test call on staging\"]" ] && [ "$(field PM-29 post_merge_by)" = "\"PM-28\"" ] && [ "$(field PM-29 follow_on)" = null ] && [ "$(grep -c "pr view 721 " "$T/gh-calls")" = 1 ]'
check "DS-796 a PR GitHub names under the renamed repo still gives its ticket the criteria" \
  '[ "$(field PM-30 follow_on.length)" = 2 ] && [ "$(field PM-30 post_merge_read)" = 722 ]'
check "DS-796 nor is a readmitted ticket, by its archived entry: the done ticket takes them and the queued one is left alone" \
  '[ "$(field PM-27 follow_on.length)" = 2 ] && [ "$(field PM-27 post_merge_by)" = null ] && [ "$(field PM-26 follow_on)" = null ] && [ "$(field PM-26 post_merge_read)" = null ] && [ "$(field PM-26 state)" = "\"queued\"" ]'
check "DS-796 an owner the pass does not read for itself is given its criteria by the ticket that reads the PR, before that one names it" \
  '[ "$(field PM-22 follow_on.length)" = 2 ] && [ "$(field PM-22 post_merge_read)" = 718 ] && [ "$(field PM-23 follow_on)" = null ] && [ "$(field PM-23 post_merge_by)" = "\"PM-22\"" ] && [ "$(grep -c "merge recorded: PM-22 (PR #718): 2 criteria" <<<"$out")" = 1 ]'

# Pass metrics: MX-2 collides with the running MX-1 on src/a.ts, and MX-3 is eligible while the memory
# gate holds every spawn.
printf '#!/bin/sh\nexit 0\n' > "$T/stub/gh"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `5 / 8` |\n| Per-file collision budget | x | `1` |\n'; } > "$T/config-mx.md"
export DESK_CONFIG="$T/config-mx.md" DESK_QUEUE="$T/queue-mx.json" DESK_AUTOPILOT_STATE="$T/state-mx"; mkdir -p "$T/state-mx/logs" "$T/state-mx/triage"
printf '{"files_in_scope":["src/a.ts","src/b.ts"]}\n' > "$T/state-mx/triage/MX-1.json"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-mx/triage/MX-2.json"
printf '{"files_in_scope":["src/c.ts"]}\n' > "$T/state-mx/triage/MX-3.json"
q init mx; q set-batch concurrency=5 concurrency_by=user pass.collision_streak=9 pass.collision_warned=false
q add MX-1; q set MX-1 state=running branch=fix/MX-1 session_id=live-1
q add MX-2; q set MX-2 state=triaged branch=fix/MX-2 collides_with=MX-1
q add MX-3; q set MX-3 state=triaged branch=fix/MX-3
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
ml=$(tail -n 1 "$T/state-mx/passes.jsonl" 2>/dev/null)
check "DS-758 AC1 a pass appends one metrics line with its time, repo, batch, counts, spawns, duration and queue-write failures" \
  '[ "$(wc -l < "$T/state-mx/passes.jsonl")" -eq 1 ] && echo "$ml" | jq -e ".at and (.repo | type == \"string\") and has(\"batch\") and .running == 1 and .workers == [\"MX-1\"] and .eligible == 1 and .spawned == 0 and (.duration_ms | type == \"number\") and .queue_write_failures == 0 and (.held | keys) == [\"collision\",\"lock\",\"memory\",\"preview-build\",\"priority\",\"usage\",\"worktree\"]" >/dev/null'
check "DS-758 AC2 a ticket held for memory counts under memory, not collision" \
  'echo "$ml" | jq -e ".held.memory == 1 and .held.collision == 1" >/dev/null'
check "DS-758 the line names the held ticket, the running one holding it and the file" \
  'echo "$ml" | jq -e ".collisions == [{\"key\":\"MX-2\",\"with\":[\"MX-1\"],\"files\":[\"src/a.ts\"],\"holds\":[{\"file\":\"src/a.ts\",\"k\":1,\"with\":[\"MX-1\"]}]}]" >/dev/null'
check "the pass opens a stuck interval for each ticket a hold kept waiting, with its cause, from the pass's time" \
  '[ "$(jq -sc "map(select(.end == null) | [.key, .cause, .start == .recorded]) | sort" "$T/state-mx/stuck-intervals.jsonl")" = "[[\"MX-2\",\"collision\",true],[\"MX-3\",\"memory: low available\",true]]" ]'
check "DS-758 AC4 after nine such passes, this 10th one (1 of 5 running) carries the warning, stamped when written" \
  'echo "$ml" | jq -e ".concurrency == 5 and (.warning | test(\"^10 passes in a row .*MX-2 \\\\(behind MX-1 on src/a.ts\\\\)\")) and .warned_at >= .at" >/dev/null && echo "$out" | grep -q "^collision warning (sent to the check-in digest): 10 passes"'
check "DS-758 the queue's pass record carries the streak and the warning on to the next pass" \
  '[ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[10,true]" ]'
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-758 AC1 the next pass appends a second line" '[ "$(wc -l < "$T/state-mx/passes.jsonl")" -eq 2 ]'
check "DS-758 AC5 the 11th pass in a row gives no second warning" \
  '! tail -n 1 "$T/state-mx/passes.jsonl" | jq -e "has(\"warning\")" >/dev/null && [ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[11,true]" ]'
q set-batch concurrency=4 concurrency_by=user
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-758 AC6 a pass where it clears (1 of 4 running is 25%) resets the streak and the warning" \
  '[ "$(jq -c "[.pass.collision_streak, .pass.collision_warned]" "$DESK_QUEUE")" = "[0,false]" ]'
rm -f "$T/state-mx/passes.jsonl"; mkdir -p "$T/state-mx/passes.jsonl"
out=$(DESK_MEM_AVAIL_GB=12 AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1); code=$?
check "DS-758 AC3 a metrics file that cannot be written: the pass completes and its report says so" \
  'echo "$out" | grep -q "metrics: this pass.s metrics line was not written to $T/state-mx/passes.jsonl" && echo "$out" | grep -q "^memory: vmmem=" && [ "$code" -ne 1 ] && [ "$(jq -r .pass.at "$DESK_QUEUE")" != null ]'

# DS-1181: at strict priority, PR-3 (low) is held behind PR-2 (high), which cannot start as it collides
# with the running PR-1. The hold waits on PR-2, not on the person.
{ cat "$T/config-mx.md"; printf '| Queue order: priority | x | `strict` |\n'; } > "$T/config-pr.md"
export DESK_CONFIG="$T/config-pr.md" DESK_QUEUE="$T/queue-pr.json" DESK_AUTOPILOT_STATE="$T/state-pr"; mkdir -p "$T/state-pr/logs" "$T/state-pr/triage"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-pr/triage/PR-1.json"
printf '{"files_in_scope":["src/a.ts"],"priority":"high"}\n' > "$T/state-pr/triage/PR-2.json"
printf '{"files_in_scope":["src/c.ts"],"priority":"low"}\n' > "$T/state-pr/triage/PR-3.json"
q init pr; q set-batch concurrency=5 concurrency_by=user
q add PR-1; q set PR-1 state=running branch=fix/PR-1 session_id=live-1
q add PR-2; q set PR-2 state=triaged branch=fix/PR-2 collides_with=PR-1
q add PR-3; q set PR-3 state=triaged branch=fix/PR-3
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
ml=$(tail -n 1 "$T/state-pr/passes.jsonl" 2>/dev/null)
check "DS-1181 AC1 the pass lists a priority hold under waiting with nothing for you to do, not WAITING ON YOU" \
  'echo "$out" | grep -A5 "^waiting, nothing for you to do:" | grep -q "^  PR-3: waits for PR-2, a higher priority" && ! echo "$out" | grep -A5 "^WAITING ON YOU:" | grep -q "PR-3"'
check "DS-1181 AC2 and prints no NOTIFY for it" '! echo "$out" | grep -q "NOTIFY"'
check "DS-1181 AC4 passes.jsonl records it as priority in held_by and held, with the higher key" \
  'echo "$ml" | jq -e ".held_by[\"PR-3\"] == \"priority\" and .held.priority == 1 and .priority == {\"PR-3\":\"PR-2\"}" >/dev/null'
check "DS-1181 AC5 the pass stamps the held ticket waiting, from this pass's holds" '[ "$(field PR-3 group.g)" = "\"waiting\"" ]'

# DS-1193: at one place a file and sweeps over 2 files, the running sweep SW-1 fills no place on src/a.ts,
# so SA-2 starts; SW-3 (labelled a sweep) waits while SR-1 runs on src/c.ts, until its wait passes 6 h.
{ cat "$T/config-mx.md"; printf '| Sweep: files in scope | x | `2` |\n| Sweep: wait limit (hours) | x | `6` |\n'; } > "$T/config-sw.md"
export DESK_CONFIG="$T/config-sw.md" DESK_QUEUE="$T/queue-sw.json" DESK_AUTOPILOT_STATE="$T/state-sw"; mkdir -p "$T/state-sw/logs" "$T/state-sw/triage"
printf '{"files_in_scope":["src/a.ts","src/b.ts","src/x.ts"]}\n' > "$T/state-sw/triage/SW-1.json"
printf '{"files_in_scope":["src/c.ts"]}\n' > "$T/state-sw/triage/SR-1.json"
printf '{"files_in_scope":["src/a.ts"]}\n' > "$T/state-sw/triage/SA-2.json"
printf '{"files_in_scope":["src/c.ts","src/d.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SW-3.json"
q init sw; q set-batch concurrency=5 concurrency_by=user
q add SW-1; q set SW-1 state=running branch=fix/SW-1 session_id=live-1
q add SR-1; q set SR-1 state=running branch=fix/SR-1 session_id=live-2 "running_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
q add SA-2; q set SA-2 state=triaged branch=fix/SA-2
q add SW-3; q set SW-3 state=triaged branch=fix/SW-3
# SW-4, a sweep requeued after a start, keeps its first spawned_at and waits as a new one does. SH-5, a
# sweep handed off between sessions and held by SR-1 on src/c.ts, keeps src/h.ts from SN-6.
printf '{"files_in_scope":["src/c.ts","src/e.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SW-4.json"
printf '{"files_in_scope":["src/c.ts","src/h.ts"],"labels":["sweep"]}\n' > "$T/state-sw/triage/SH-5.json"
printf '{"files_in_scope":["src/h.ts"]}\n' > "$T/state-sw/triage/SN-6.json"
mkdir -p "$T/state-sw/handoffs"; git -C "$T/repo" worktree add -q -b fix/SH-5 "$T/wt/SH-5"
q add SW-4; q set SW-4 state=triaged branch=fix/SW-4 spawned_at=2026-11-01T10:00:00Z
q add SH-5; q set SH-5 state=triaged lane=A branch=fix/SH-5 "worktree=$T/wt/SH-5" handoff=pending handoff_stage=4b; hfile SH-5 4b "typecheck: pass"
q add SN-6; q set SN-6 state=triaged branch=fix/SN-6
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1193 AC3 a running sweep's files fill no place: SA-2 starts on src/a.ts beside it" '[ "$(field SA-2 state)" = "\"running\"" ]'
check "DS-1193 AC1 AC4 the labelled sweep is marked one, and waits while SR-1 runs on its src/c.ts, its wait recorded" \
  '[ "$(field SW-3 state)" = "\"triaged\"" ] && [ "$(field SW-3 sweep)" = true ] && [ "$(field SW-3 sweep_wait.since)" != null ]'
check "DS-1193 AC1 a running sweep is marked one too" '[ "$(field SW-1 sweep)" = true ]'
check "DS-1193 AC4 AC5 a requeued sweep, with its first spawned_at, waits with its wait recorded" \
  '[ "$(field SW-4 state)" = "\"triaged\"" ] && [ "$(field SW-4 sweep_wait.since)" != null ]'
check "DS-1193 a handed-off sweep keeps its places: SN-6 waits on src/h.ts" \
  '[ "$(field SH-5 handoff)" = "\"pending\"" ] && [ "$(field SN-6 state)" = "\"triaged\"" ]'
q set SW-3 "sweep_wait={\"since\":\"$(node -e 'console.log(new Date(Date.now() - 7 * 3600e3).toISOString())')\"}"
out=$(DESK_MEM_AVAIL_GB=64 node "$B/pass.mjs" 2>&1)
check "DS-1193 AC5 past the wait limit it starts, and the pass says once what it waited for, the handed-off SH-5 too" \
  '[ "$(field SW-3 state)" = "\"running\"" ] && [ "$(grep -c "SW-3: sweep stops waiting for SR-1, SH-5 to finish with its files: waited 7.0 h" <<<"$out")" = 1 ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
