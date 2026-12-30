#!/usr/bin/env bash
# suite: pass: spawns (cloud workers: trust, starts, stuck and idle sessions, fix tries, attribution, logins, slots)
# layer: L3
# budget: 531 DS-1425 (est. 1397 CPU s p90 × 88 of 278 pass.mjs runs)
# pass.mjs starting and watching cloud workers: the folder-trust gate and its pins, a cloud start and its
# PR, stuck, idle and errored sessions, fix and conflict tries sent to a session or a new one, abandoned
# sessions and their late pushes, AI attribution read and removed, screenshots on a side ref, Closes
# lines and stale desk commits, ended sessions, logins and fallbacks, cloud slots, and unfinished PRs.
# The second of five parts of the old tests/test_pass_spawns.sh, which keeps the opening sections; the
# others are tests/test_pass_spawns_recovery.sh, tests/test_pass_spawns_files.sh and
# tests/test_pass_spawns_screenshots.sh. Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs
# and briefing.mjs with stub claude, gh, upload-images, setup-worktree and spawn-worker
# (tests/pass_setup.sh, via tests/pass_spawns_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"
# The cloud workers' cases start from where the opening sections left the suite: X-1's batch, a sibling
# whose queue a cloud start reads, with X-9 running.
spawns_after_opening

# ---- DS-124: cloud workers
# A ticket plan-batch placed in the cloud starts as one `claude --cloud` session, run through script
# since the pass has no terminal, is done once GitHub shows its PR, and parks when the start fails.
export DESK_QUEUE="$T/queue-cl.json" DESK_AUTOPILOT_STATE="$T/state-cl"
mkdir -p "$T/state-cl/logs" "$T/state-cl/tickets"
spawns_cloud_stubs
spawns_cloud_qualified
cloud_ticket(){ q add "$1"; q set "$1" state=triaged lane=A "branch=feat/$1" location=cloud
  printf '# %s\n\nSource: the user, in this conversation\n\nMake the widget save. AC1: it saves.\n' "$1" > "$T/state-cl/tickets/$1.md"; }
q init cl; q set-batch concurrency=2
# issue-1642, issue-1780: while the cloud's login has not trusted the checkout, no cloud session starts
# and the ticket is routed to this computer rather than parked, the pass naming the folder-trust dialog
# and the command to answer it from the checkout; once trusted, the cloud start goes ahead.
CL_MAIN=$(node --input-type=module -e "import { repoRoot } from '$B/desk-env.mjs'; console.log(repoRoot())")
printf '{"projects":{"/elsewhere":{"hasTrustDialogAccepted":true}}}' > "$HOME/.claude.json"
cloud_ticket CW-0
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1780 AC2 an untrusted checkout starts no cloud session and parks nothing" '[ "$(field CW-0 state)" != "\"parked\"" ] && [ ! -e "$T/cloud-prompt" ]'
check "issue-1780 AC2 the pass names the trust dialog and the command from the checkout" 'echo "$out" | grep -F "cloud sessions: none starts this pass, claude default has not answered the folder-trust dialog" | grep -F "cd $CL_MAIN && claude, then choose" | grep -qF "Yes, I trust this folder"'
check "issue-1780 AC2 the ticket is placed on this computer instead" '[ "$(field CW-0 start_place.where)" = "\"local\"" ]'
check "issue-1642 AC2 the check writes nothing to the login .claude.json" '[ "$(cat "$HOME/.claude.json")" = "{\"projects\":{\"/elsewhere\":{\"hasTrustDialogAccepted\":true}}}" ]'
q set CW-0 state=done session_id=null
# A pin made for the trust gap says so (pinned=login-trust:<login>) and is cleared once the
# login trusts the checkout, on a ticket that has not started; a pin with no reason, another reason, or
# on a started ticket is left. Its own queue, so the cloud start it lets go ahead holds no slot below.
export DESK_QUEUE="$T/queue-tp.json"
q init tp; q set-batch concurrency=0
cloud_ticket TP-1; node "$B/queue.mjs" local TP-1 --reason login-trust:default >/dev/null
cloud_ticket TP-2; node "$B/queue.mjs" local TP-2 >/dev/null
cloud_ticket TP-3; node "$B/queue.mjs" local TP-3 --reason render >/dev/null
cloud_ticket TP-4; node "$B/queue.mjs" local TP-4 --reason login-trust:default >/dev/null
q park TP-4 "which colour?"; q set TP-4 session_id=sess-tp4 'start_place={"where":"local","why":"untrusted"}'
check "issue-1840 AC1 a trust-gap pin records its reason on the ticket" '[ "$(field TP-1 location)" = "\"local\"" ] && [ "$(field TP-1 pinned)" = "\"login-trust:default\"" ] && [ "$(field TP-2 pinned)" = null ]'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1840 while the login has not trusted the checkout, the trust-gap pin stays" '[ "$(field TP-1 location)" = "\"local\"" ] && [ "$(field TP-1 pinned)" = "\"login-trust:default\"" ] && ! echo "$out" | grep -q "cloud trust:"'
spawns_trust_checkout
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1840 AC2 once the login trusts the checkout, the trust-gap pin on an unstarted ticket is cleared, so placement at start may send it to the cloud" '[ "$(field TP-1 location)" != "\"local\"" ] && [ "$(field TP-1 pinned)" = null ]'
check "issue-1840 AC2 the pass says so in one line" '[ "$(echo "$out" | grep -c "cloud trust: claude default now trusts this checkout, so cleared the local pin it made on TP-1;")" -eq 1 ]'
check "issue-1840 AC3 a pin with no reason, or another reason, is left" '[ "$(field TP-2 location)" = "\"local\"" ] && [ "$(field TP-3 location)" = "\"local\"" ] && [ "$(field TP-3 pinned)" = "\"render\"" ]'
check "issue-1840 AC4 a started ticket keeps its location and its pin" '[ "$(field TP-4 location)" = "\"local\"" ] && [ "$(field TP-4 pinned)" = "\"login-trust:default\"" ] && [ "$(field TP-4 state)" = "\"parked\"" ]'
node "$B/queue.mjs" set TP-2 location=auto >/dev/null; node "$B/queue.mjs" local TP-3 >/dev/null
check "issue-1840 a location written without a reason drops the old one" '[ "$(field TP-3 pinned)" = null ] && [ "$(field TP-3 location)" = "\"local\"" ]'
export DESK_QUEUE="$T/queue-cl.json"
cloud_ticket CW-1
# The default branch is on origin and has no .claude/settings.json, so the start reads self-review as off.
git -C "$CL_MAIN" update-ref refs/remotes/origin/main HEAD
out=$(node "$B/pass.mjs" 2>&1)
git -C "$CL_MAIN" update-ref -d refs/remotes/origin/main
check "issue-1895 AC1 AC2 with no .claude/settings.json on the default branch, the pass prints no git error and the session is not asked to self-review" '[ -e "$T/cloud-prompt" ] && ! grep -qF "review it with desk-review" "$T/cloud-prompt" && ! echo "$out" | grep -qF "does not exist in" && ! echo "$out" | grep -q "^fatal:"'
check "DS-124 AC2 a cloud ticket starts as a cloud session, recorded running" '[ "$(field CW-1 state)" = "\"running\"" ] && [ "$(field CW-1 cloud.session)" = "\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"" ]'
check "the cloud session is named <repo>-ticket-<KEY>, and the name is kept with it" '[ "$(cat "$T/cloud-name")" = "--name|widgets-ticket-CW-1" ] && [ "$(field CW-1 cloud.name)" = "\"widgets-ticket-CW-1\"" ]'
check "DS-124 AC2 its prompt carries the ticket's text and its branch" 'grep -q "AC1: it saves" "$T/cloud-prompt" && grep -q "feat/CW-1" "$T/cloud-prompt"'
check "DS-124 AC2 no worktree or local worker is made for it" '[ ! -e "$T/wt/CW-1" ] && [ "$(field CW-1 session_id)" = null ] && echo "$out" | grep -qE "CW-1 in a cloud session on login [a-z]* on #[0-9]+ Claude[^:]*: https://claude.ai/code/"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-124 AC2 with no PR yet it stays running, and the pass says so" '[ "$(field CW-1 state)" = "\"running\"" ] && echo "$out" | grep -q "CW-1: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj.from=cli&m=0, no PR yet"'
# issue-1553 AC2: a session with no PR and no push past its start plus its ETA (its saved first
# estimate's 3h span) plus half that is reported possibly stuck, with its session URL; a push inside the margin keeps it quiet.
cl_was=$(field CW-1 cloud)
q set CW-1 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.started = new Date(Date.now() - 6 * 3600e3).toISOString(); console.log(JSON.stringify(c))' "$cl_was")"
node -e 'const h = 3600e3, n = Date.now(), i = (t) => new Date(t).toISOString(); console.log(JSON.stringify({ key: "CW-1", at: i(n - 6 * h), starts: i(n - 6 * h), ships: i(n - 3 * h), could_run_to: i(n - 2 * h), model: 2 }))' > "$T/state-cl/eta.jsonl"
# DS-1246 AC5: past its ETA, a held read (exit 75) is unread: neither "no PR" nor "nothing pushed".
: > "$T/cloud-held-prs"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1246 AC5 a held PR list is unread: the session is neither sent a retry nor flagged, and the pass says why" '[ ! -e "$T/cloud-sent" ] && [ "$(field CW-1 cloud.retried_at)" = null ] && ! echo "$out" | grep -q "CW-1: .*possibly stuck" && echo "$out" | grep -q "CW-1: cloud session .*: GitHub.s read of its PRs failed, so it is neither nudged nor flagged this pass"'
rm -f "$T/cloud-held-prs"; : > "$T/cloud-held-branch"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1246 AC5 a held branch read is never nothing pushed: no retry, no flag" '[ ! -e "$T/cloud-sent" ] && [ "$(field CW-1 cloud.retried_at)" = null ] && ! echo "$out" | grep -q "CW-1: .*possibly stuck" && echo "$out" | grep -q "CW-1: cloud session .*, no PR yet"'
rm -f "$T/cloud-held-branch"
out=$(node "$B/pass.mjs" 2>&1)
# issue-1553 comment 1: an errored session looks as quiet as a stuck one, so it is sent one retry follow-up before it is flagged.
check "issue-1553 a quiet or errored session past its ETA is sent one retry follow-up, not flagged yet" 'echo "$out" | grep -F "CW-1: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" | grep -qF "sent it one retry follow-up, in case it stopped on an error" && ! echo "$out" | grep -q "CW-1: .*possibly stuck" && [ "$(cat "$T/cloud-sent")" = "session_01Vy49H7Z4T3CSgAhSxsuhqj|--model|opus|--output-format|json" ] && [ "$(field CW-1 cloud.retried_at)" != null ]'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1553 within the margin of its retry it is sent no second one, nor flagged" '[ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && ! echo "$out" | grep -q "CW-1: .*possibly stuck"'
q set CW-1 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.retried_at = new Date(Date.now() - 2 * 3600e3).toISOString(); console.log(JSON.stringify(c))' "$(field CW-1 cloud)")"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1553 AC2 no push past its ETA plus margin, nor since its retry: reported possibly stuck, with its session URL" 'echo "$out" | grep -F "CW-1: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" | grep -F "possibly stuck (quiet, stopped on an error, stopped as started outside cloud environment widgets (it ends \"wrong cloud environment\"), or stopped as it could not build desk release dddddddddddd (it ends \"desk release not built\"))" | grep -F "nothing pushed to feat/CW-1, past its ETA of " | grep -F " from its start (its saved estimate) plus " | grep -qF "nothing since the one retry follow-up sent at " && [ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && [ "$(field CW-1 state)" = "\"running\"" ]'
check "issue-1553 the stuck line says to stop it before the requeue" 'echo "$out" | grep "CW-1: .*possibly stuck" | grep -qF "queue.mjs stop CW-1 (records the session abandoned), then queue.mjs requeue CW-1"'
node -e 'console.log(new Date(Date.now() - 30 * 60e3).toISOString())' > "$T/cloud-push"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1553 AC2 a push to its branch inside the margin keeps it from possibly stuck" '! echo "$out" | grep -q "CW-1: .*possibly stuck" && echo "$out" | grep -q "CW-1: cloud session .*, no PR yet"'
rm -f "$T/cloud-push"; : > "$T/cloud-send-fail"; q set CW-1 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); delete c.retried_at; console.log(JSON.stringify(c))' "$(field CW-1 cloud)")"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1553 a retry follow-up that cannot be sent flags it at once, with why" 'echo "$out" | grep "CW-1: .*possibly stuck" | grep -qF "its retry follow-up could not be sent (Error: --cloud <session_id> does not support" && [ "$(field CW-1 cloud.retried_at)" = null ]'
check "issue-1965 AC3 a retry follow-up that cannot be sent names the login it was tried on" 'echo "$out" | grep "CW-1: .*possibly stuck" | grep -q "its retry follow-up could not be sent (.*); tried on login [a-z]"'
rm -f "$T/cloud-send-fail" "$T/cloud-sent" "$T/state-cl/eta.jsonl"; q set CW-1 "cloud=$cl_was"
# issue-1974: a session the orchestrator's session list shows idle (--cloud-idle), with no branch on
# origin, is nudged once past §3b "Nudge an idle cloud session after (minutes)" (unset is 20), then parked
# for the person as a stuck cloud start a window after the nudge; a running one is left alone.
q set CW-1 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.started = new Date(Date.now() - 25 * 60e3).toISOString(); console.log(JSON.stringify(c))' "$cl_was")"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1974 AC4 a running session (not named idle) is left alone" '[ ! -e "$T/cloud-sent" ] && [ "$(field CW-1 cloud.nudged_at)" = null ] && [ "$(field CW-1 state)" = "\"running\"" ]'
out=$(node "$B/pass.mjs" --cloud-idle widgets-ticket-CW-1 2>&1)
check "issue-1974 AC1 AC4 an idle session with no push past the window gets one nudge, and the pass line records it" '[ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && grep -qF "desk sees this session idle with nothing pushed" "$T/cloud-sent-msg" && [ "$(field CW-1 cloud.nudged_at)" != null ] && echo "$out" | grep -F "CW-1: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" | grep -qF "idle with nothing pushed to feat/CW-1 for over 20 min: sent it one nudge"'
out=$(node "$B/pass.mjs" --cloud-idle widgets-ticket-CW-1 2>&1)
check "issue-1974 AC4 it gets exactly one nudge inside the next window" '[ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && [ "$(field CW-1 state)" = "\"running\"" ] && echo "$out" | grep -qF "CW-1: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" '
q set CW-1 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.nudged_at = new Date(Date.now() - 21 * 60e3).toISOString(); console.log(JSON.stringify(c))' "$(field CW-1 cloud)")"
: > "$T/cloud-push-fail"
out=$(node "$B/pass.mjs" --cloud-idle session_01Vy49H7Z4T3CSgAhSxsuhqj 2>&1)
check "issue-1974 a failed read of its branch (a GitHub outage) neither parks nor abandons it" '[ "$(field CW-1 state)" = "\"running\"" ] && [ "$(field CW-1 cloud.abandoned_at)" = null ] && [ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && echo "$out" | grep -qF "GitHub'"'"'s read of feat/CW-1 failed, so it is neither nudged nor parked this pass"'
check "the pass's metrics line counts that cloud session apart from the workers here" 'tail -n 1 "$T/state-cl/passes.jsonl" | jq -e ".running == 0 and .cloud_running == 1" >/dev/null'
rm -f "$T/cloud-push-fail"
out=$(node "$B/pass.mjs" --cloud-idle session_01Vy49H7Z4T3CSgAhSxsuhqj 2>&1)
check "issue-1974 AC2 AC4 a second idle window with no push parks it for needs-you as a stuck cloud start, with its session link" '[ "$(field CW-1 state)" = "\"parked\"" ] && [ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && field CW-1 park.question | grep -F "stuck cloud start: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" | grep -qF "queue.mjs requeue CW-1"'
check "its park carries the requeue act code" '[ "$(field CW-1 park.act)" = "\"requeue\"" ]'
check "issue-1974 the stuck session is recorded abandoned and listed for archiving, as queue.mjs stop does" '[ "$(field CW-1 cloud.abandoned_at)" != null ] && grep -qF "session_01Vy49H7Z4T3CSgAhSxsuhqj" "$T/state-cl/cloud-archived.json"'
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/state-cl/cloud-archived.json"; q set CW-1 state=running park=null "cloud=$cl_was"
# The session opens its PR 40 minutes after it started, on a branch of its own.
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 31, title: "feat(w): CW-1 save", url: "u", headRefName: "claude/cw-1-abc", createdAt: new Date(s + 2400e3).toISOString() }]))' "$(field CW-1 cloud.started)" > "$T/cloud-prs.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-124 AC2 its PR is its result, on the PR's own branch" '[ "$(field CW-1 state)" = "\"done\"" ] && [ "$(field CW-1 result.pr)" = 31 ] && [ "$(field CW-1 branch)" = "\"claude/cw-1-abc\"" ]'
check "DS-124 AC2 the pass gives its session URL and its wall time to the PR" 'echo "$out" | grep -q "CW-1: review read from the PR: .*; PR #31 from cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj.from=cli&m=0 in 40m 00s"'
check "issue-1857 AC3 a first cloud PR whose verdict is unread gets no self-review reason (a verdict unread is not one missing)" 'echo "$out" | grep -F "CW-1: review read from the PR: unread" | grep -qF "; PR #31 from cloud session" && ! echo "$out" | grep -qF "cloud self-review is off"'
check "its tracker steps are the pass's to make, and with no tracker there are none" 'echo "$out" | grep -F "CW-1: review read from the PR: " | grep -qF "; PR #31 from cloud session" &&echo "$out" | grep -qF "its tracker steps are made by the pass" && [ "$(field CW-1 tracker_steps)" = "\"none\"" ]'
all_done; out=$(node "$B/pass.mjs" 2>&1)
check "DS-124 AC2 issue-1553 AC1 the batch report shows its cost as cost unknown (cloud), never \$0" 'echo "$out" | grep -E "^  CW-1 " | grep -qF "cost unknown (cloud)" && ! echo "$out" | grep -E "^  CW-1 " | grep -q "\$0\.00" && echo "$out" | grep -q "cloud session: https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj"'
cloud_ticket CW-2; : > "$T/cloud-fail"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-124 AC4 a cloud worker that fails to start parks with the error" '[ "$(field CW-2 state)" = "\"parked\"" ] && field CW-2 park.question | grep -q "cloud worker did not start — Error: --cloud cannot be combined with --print."'
check "DS-124 AC4 and is not run locally" '[ ! -e "$T/wt/CW-2" ] && ! echo "$out" | grep -q "CW-2 port="'
check "DS-752 a cloud start that fails keeps no start time for a session that never began" '[ "$(field CW-2 cloud)" = null ]'
# issue-1552: requeued for a fix try on the PR its session opened. The try is sent to that session as a
# follow-up, and the ticket runs in the cloud until the PR's head moves past the one the try was made for.
rm -f "$T/cloud-fail" "$T/cloud-prompt" "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-fixpr.json"; cloud_ticket CW-3
# Its head is "x", the head pass_setup.sh's stub gives a fix try's last read before it starts.
cw3_fix='fix={"try":1,"of":2,"pr":40,"kind":"checks","what":"red: Lint","head":"x","checks":[{"name":"Lint","runId":"7"}]}'
cw3_cloud='cloud={"session":"session_01Vy49H7Z4T3CSgAhSxsuhqj","url":"https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj","pr_at":"2026-11-20T10:00:00Z"}'
q set CW-3 result.pr=40 "$cw3_fix" "$cw3_cloud"
# Its head unreadable: nothing is sent, since a push is told from it, and the ticket stays queued.
echo '{}' > "$T/cloud-head.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 AC3 with the PR's head unreadable the try is not sent, and the ticket stays queued" '[ ! -e "$T/cloud-sent" ] && [ "$(field CW-3 state)" = "\"triaged\"" ] && [ "$(field CW-3 cloud.fix)" = null ] && echo "$out" | grep -qF "CW-3: its fix try 1 of 2 was not sent to cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj, since PR #40'"'"'s head could not be read (no head in its reply)"'
check "DS-1942 AC3 and the ticket keeps why, for needs-you to list after an hour" '[ "$(field CW-3 pr_unread.pr)" = 40 ] && [ "$(field CW-3 pr_unread.why)" = "\"no head in its reply\"" ]'
# A push lands after the try's last read and before the send: the send is told from the head read just
# before it, "y", so that push is not taken for the session's.
echo '{"headRefOid":"y"}' > "$T/cloud-head.json"
# issue-1779 (comment): an answer recorded for the ticket (answer.mjs, in its briefing) and a batch note on
# it reach the session in the fix try's message.
mkdir -p "$T/state-cl/briefings"
printf '# Briefing for CW-3\n\n## Answer from the user (2026-11-29T01:00:00.000Z)\n\nKeep the wrapper design.\n' >> "$T/state-cl/briefings/CW-3.md"
printf -- '- [CW-3] the helper lives in lib/save.mjs\n' >> "$T/state-cl/batch-notes.md"
out=$(node "$B/pass.mjs" 2>&1)
rm -f "$T/cloud-head.json"
check "issue-1779 a fix try sent to a cloud session relays the answers and notes recorded for its ticket" 'grep -qF "## Recorded for this ticket since desk last wrote to you" "$T/cloud-sent-msg" && grep -qF "Keep the wrapper design." "$T/cloud-sent-msg" && grep -qF -- "- [CW-3] the helper lives in lib/save.mjs" "$T/cloud-sent-msg" && [ "$(field CW-3 cloud.relayed.at)" != null ] && echo "$out" | grep -F "CW-3: fix try 1 of 2 on PR #40 sent to its cloud session" | grep -qF "with 1 answer(s) and 1 note(s) recorded for it"'
check "DS-1942 AC3 the head read that answers drops that" '[ "$(field CW-3 pr_unread)" = null ]'
check "issue-1552 AC1 a cloud ticket back for a fix try on its PR has the try sent to its session" '[ "$(cut -d"|" -f1 "$T/cloud-sent")" = "session_01Vy49H7Z4T3CSgAhSxsuhqj" ] && grep -qF "desk has a fix try for PR #40" "$T/cloud-sent-msg" && grep -qF "Lint" "$T/cloud-sent-msg"'
check "issue-1552 AC1 the send is recorded: running at stage cloud, the try out to the session at the head read as it was sent, not the drafted one" '[ "$(field CW-3 state)" = "\"running\"" ] && [ "$(field CW-3 stage)" = "\"cloud\"" ] && [ "$(field CW-3 cloud.fix.try)" = 1 ] && [ "$(field CW-3 cloud.fix.head)" = "\"y\"" ] && echo "$out" | grep -qF "CW-3: fix try 1 of 2 on PR #40 sent to its cloud session"'
check "issue-1552 AC1 no local worker and no new cloud session start for it" '[ ! -e "$T/cloud-prompt" ] && [ ! -e "$T/wt/CW-3" ] && ! echo "$out" | grep -q "CW-3 port="'
echo '{"number":40,"state":"OPEN","headRefOid":"y","headRefName":"feat/CW-3","title":"feat: CW-3","url":"u","createdAt":"2026-11-20T10:00:00Z"}' > "$T/cloud-fixpr.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 AC3 with the head unmoved the next pass waits on the session" '[ "$(field CW-3 state)" = "\"running\"" ] && echo "$out" | grep -qF "CW-3: its fix try 1 of 2 is out to cloud session" && echo "$out" | grep -qF "no push to PR #40 yet" && [ "$(wc -l < "$T/cloud-sent")" -eq 1 ]'
echo '{"number":40,"state":"OPEN","headRefOid":"bbbb2222","headRefName":"feat/CW-3","title":"feat: CW-3","url":"u","createdAt":"2026-11-20T10:00:00Z"}' > "$T/cloud-fixpr.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 AC3 once its push lands the pass reads the new head and the ticket is done on its PR again" '[ "$(field CW-3 state)" = "\"done\"" ] && [ "$(field CW-3 result.pr)" = 40 ] && field CW-3 result.summary | grep -qF "pushed its fix try 1 of 2" && [ "$(field CW-3 cloud.fix)" = null ] && [ "$(field CW-3 cloud.pr_at)" = "\"2026-11-20T10:00:00Z\"" ]'
check "issue-1857 AC3 the fix-push done line goes through the same reason, and an unread verdict gets none" 'echo "$out" | grep -F "CW-3: review read from the PR: unread" | grep -qF "; cloud session" && ! echo "$out" | grep -qF "cloud self-review is off"'
check "issue-1552 AC4 the try is the one it was, of the same count" '[ "$(field CW-3 fix.try)" = 1 ] && [ "$(field CW-3 fix.of)" = 2 ]'
# issue-1923 AC1: a review try out to a cloud session disputes a finding in a PR comment, which the pass
# records on the ticket once the session's push lands, as it does a local worker's marker.
q set CW-3 state=running stage=cloud 'fix={"try":1,"of":2,"pr":40,"kind":"review","head":"bbbb2222","findings":[{"sev":"P1","text":"src/a.ts:12 the loop never ends"}]}' \
  'cloud={"session":"session_01Vy49H7Z4T3CSgAhSxsuhqj","url":"https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj","pr_at":"2026-11-20T10:00:00Z","opener":"cw-bot","fix":{"try":1,"of":2,"kind":"review","pr":40,"head":"bbbb2222","sent_at":"2026-11-30T10:00:00Z"}}'
node -e 'console.log(JSON.stringify({ number: 40, state: "OPEN", headRefOid: "cccc3333", headRefName: "feat/CW-3", title: "feat: CW-3", url: "u", createdAt: "2026-11-20T10:00:00Z", reviews: [],
  comments: [{ author: { login: "cw-bot" }, createdAt: "2026-11-30T10:30:00Z", body: "Fixed the rest.\nAUTOPILOT_DISPUTE: {\"finding\": \"P1: src/a.ts:12 the loop never ends\", \"reasoning\": \"it breaks at src/a.ts:15\"}" },
    { author: { login: "someone" }, createdAt: "2026-11-30T10:31:00Z", body: "AUTOPILOT_DISPUTE: {\"finding\": \"P1: other\", \"reasoning\": \"r\"}" }] }))' > "$T/cloud-fixpr.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1923 AC1 a cloud review try's dispute in its PR comment is recorded on the ticket once its push lands" '[ "$(field CW-3 disputes | jq -c "map([.try, .finding, .reasoning])")" = "[[1,\"P1: src/a.ts:12 the loop never ends\",\"it breaks at src/a.ts:15\"]]" ] && echo "$out" | grep -qF "CW-3: fix try 1 disputed 1 review finding(s)"'
q set CW-3 disputes=null
# issue-1743 AC2: a send whose error does not say the session has ended (here the CLI's refusal; a
# timeout is the same) may have reached a live session, so it is not recorded abandoned: the try stays
# queued, unsent, and the next pass sends it again.
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-fixpr.json"; : > "$T/cloud-send-fail"
q set CW-3 state=triaged stage=null result.pr=40 "$cw3_fix" "$cw3_cloud"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 a send that fails without saying the session ended keeps the session live and the try queued to send again" '[ "$(field CW-3 state)" = "\"triaged\"" ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && [ "$(field CW-3 cloud.fix)" = null ] && [ "$(field CW-3 cloud.send_failed_at)" != null ] && field CW-3 cloud.send_error | grep -q "does not support" && echo "$out" | grep -F "CW-3: its fix try 1 of 2 on PR #40 could not be sent to its cloud session" | grep -qF "which does not say the session has ended. It stays queued and is sent again next pass" && [ ! -e "$T/state-cl/cloud-archived.json" ]'
check "issue-1965 AC3 a fix try that cannot be sent names the login it was tried on" 'echo "$out" | grep -F "CW-3: its fix try 1 of 2 on PR #40 could not be sent to its cloud session" | grep -q "could not be sent to its cloud session [^ ]* on login [a-z]"'
cw3_failed_at=$(field CW-3 cloud.send_failed_at)
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 the next pass sends it again, timing the failures from the first" '[ "$(wc -l < "$T/cloud-sent")" -eq 2 ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && [ "$(field CW-3 cloud.send_failed_at)" = "$cw3_failed_at" ]'
# A send that says the session has ended: the session is recorded abandoned and the ticket stays
# queued, and the next pass starts the try in a new cloud session on the PR's branch.
echo 'Error: session session_01Vy49H7Z4T3CSgAhSxsuhqj not found' > "$T/cloud-send-fail"
# The archive list cannot be read as the send fails, so the session is not put on it yet.
echo 'not json' > "$T/state-cl/cloud-archived.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 AC2 a send that says the session has ended records it abandoned and keeps the ticket queued" '[ "$(field CW-3 state)" = "\"triaged\"" ] && [ "$(field CW-3 cloud.abandoned_at)" != null ] && [ "$(field CW-3 cloud.fix)" = null ] && field CW-3 cloud.send_error | grep -q "not found" && echo "$out" | grep -qF "CW-3: its fix try 1 of 2 on PR #40 could not be sent to its cloud session"'
check "issue-1552 comment AC an archive list that cannot be read is named, not taken for the session being on it" 'echo "$out" | grep -F "CW-3: its fix try 1 of 2 on PR #40 could not be sent" | grep -qF "could not be put on needs-you'"'"'s archive list"'
rm -f "$T/cloud-send-fail" "$T/cloud-sent" "$T/state-cl/cloud-archived.json"
# Comment AC: the old session may still push, so the new one waits, taking no slot, for it to be archived;
# the wait puts the session on needs-you's archive list, which the failed hand-over left it off.
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 comment AC a new session for the try waits until the abandoned one is archived" '[ "$(field CW-3 state)" = "\"triaged\"" ] && [ ! -e "$T/cloud-prompt" ] && echo "$out" | grep -F "CW-3: its fix try on PR #40 writes to the PR" | grep -qF "cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj may still push to: its cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj is recorded abandoned, and needs-you asks you to archive it. It starts once that session is archived"'
check "issue-1552 comment AC the waiting pass puts the abandoned session on needs-you's archive list once it can" 'jq -e ".pending | map(.session) == [\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"]" "$T/state-cl/cloud-archived.json" >/dev/null'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 comment AC a later waiting pass lists it once, not again" 'jq -e ".pending | length == 1" "$T/state-cl/cloud-archived.json" >/dev/null && [ "$(field CW-3 state)" = "\"triaged\"" ]'
echo '{"sessions":["session_01Vy49H7Z4T3CSgAhSxsuhqj"]}' > "$T/state-cl/cloud-archived.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1552 AC2 once archived, the next pass starts the try in a new cloud session on the PR's branch" '[ "$(field CW-3 state)" = "\"running\"" ] && grep -qF "Work a fix try on PR #40 of ticket CW-3" "$T/cloud-prompt" && grep -qF "feat/CW-3" "$T/cloud-prompt" && [ "$(field CW-3 cloud.fix.pr)" = 40 ] && [ "$(field CW-3 cloud.pr_at)" = "\"2026-11-20T10:00:00Z\"" ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && [ ! -e "$T/cloud-sent" ]'
check "issue-1779 a new session for the try is given every answer and note on the ticket" 'grep -qF "Keep the wrapper design." "$T/cloud-prompt" && grep -qF -- "- [CW-3] the helper lives in lib/save.mjs" "$T/cloud-prompt" && [ "$(field CW-3 cloud.relayed.at)" != null ]'
q set CW-3 state=done; rm -f "$T/cloud-prompt"
# DS-1220 AC4: a fix try on a cloud PR whose new session the CLI refuses Auto on is not parked, nor
# started again without the mode: it is pinned to this computer, so a local worker takes the try from the
# PR's branch.
cloud_ticket CW-77; : > "$T/cloud-mode-fail"
q set CW-77 result.pr=49 'fix={"try":1,"of":2,"pr":49,"kind":"checks","what":"red: Lint","head":"x","checks":[{"name":"Lint","runId":"7"}]}' 'cloud={"pr_at":"2026-11-20T10:00:00Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1220 AC4 a fix try whose new session is refused Auto is tried once in the cloud" '[ -e "$T/cloud-prompt" ] && grep -qF "Work a fix try on PR #49 of ticket CW-77" "$T/cloud-prompt"'
check "DS-1220 AC4 it is not parked, and is pinned to this computer with its try and PR kept" '[ "$(field CW-77 state)" = "\"triaged\"" ] && [ "$(field CW-77 park)" = null ] && [ "$(field CW-77 location)" = "\"local\"" ] && [ "$(field CW-77 start_place.where)" = "\"local\"" ] && [ "$(field CW-77 cloud.pr_at)" = "\"2026-11-20T10:00:00Z\"" ] && [ "$(field CW-77 fix.pr)" = 49 ]'
check "DS-1220 AC4 its line names the refused flag and the PR the try works from" 'echo "$out" | grep -F "CW-77: its fix try" | grep -F "on PR #49 not started in the cloud: claude --cloud refused --permission-mode auto" | grep -qF "Pinned to this computer"'
rm -f "$T/cloud-mode-fail" "$T/cloud-prompt"; q set CW-77 state=done
# DS-1220 AC4 (Ben, 2026-12-04): a handoff sent to a new cloud session from its pushed branch (§3b "Cloud
# for pushed handoffs and fix tries" on, no local slot free) whose start the CLI refuses Auto on is not
# parked: it waits as a handoff pinned to this computer, its handoff_stage kept, and the next pass starts a
# local worker at that stage in its worktree, never Stage 0 and never a session in Accept edits. Its
# worktree is a clone of its own origin, so it holds nothing origin lacks.
git init -q --bare "$T/ch-origin.git"; git clone -q "$T/ch-origin.git" "$T/wt/CH-1" 2>/dev/null
git -C "$T/wt/CH-1" checkout -q -b feat/CH-1; git -C "$T/wt/CH-1" -c user.name=t -c user.email=t@e commit -q --allow-empty -m wip
git -C "$T/wt/CH-1" push -q origin feat/CH-1 2>/dev/null
awk '{ print } /^\| Cloud environment \|/ { print "| Cloud for pushed handoffs and fix tries | `off` | `on` |" }' "$T/config.md" > "$T/config-ph.md"
mkdir -p "$T/state-cl/handoffs"; cloud_ticket CH-1; q set CH-1 location=auto cloud_ok=true "worktree=$T/wt/CH-1" handoff=pending handoff_stage=4b "images_dir=$T/shots-CH-1"; hfile CH-1 4b "typecheck: pass"
: > "$T/cloud-mode-fail"; q set-batch concurrency=0
out=$(DESK_CONFIG="$T/config-ph.md" node "$B/pass.mjs" 2>&1)
check "DS-1220 AC4 a pushed handoff with no local slot free is tried once in a cloud session" '[ -e "$T/cloud-prompt" ] && echo "$out" | grep -F "CH-1: its handoff not started in the cloud" | grep -qF "claude --cloud refused --permission-mode auto"'
check "DS-1220 AC4 refused Auto, it is not parked: it waits as a handoff pinned here, its stage kept" '[ "$(field CH-1 state)" = "\"triaged\"" ] && [ "$(field CH-1 park)" = null ] && [ "$(field CH-1 handoff)" = "\"pending\"" ] && [ "$(field CH-1 handoff_stage)" = "\"4b\"" ] && [ "$(field CH-1 location)" = "\"local\"" ]'
check "DS-1220 AC4 the screenshot directory its handoff saved is kept for the local worker's PR" '[ "$(field CH-1 images_dir)" = "\"$T/shots-CH-1\"" ]'
rm -f "$T/cloud-mode-fail" "$T/cloud-prompt"; q set-batch concurrency=2
out=$(DESK_CONFIG="$T/config-ph.md" node "$B/pass.mjs" 2>&1)
check "DS-1220 AC4 the next pass starts it on this computer at its handoff stage, in no cloud session" '[ "$(field CH-1 state)" = "\"running\"" ] && [ "$(field CH-1 stage)" = "\"4b\"" ] && [ ! -e "$T/cloud-prompt" ] && echo "$out" | grep -qF "CH-1 fresh session from Stage 4b (handed off"'
q set CH-1 state=done session_id=null
# DS-450: a ticket placed in the cloud before the effort lever went on. Nothing gives a cloud session
# an effort, so it parks rather than run at the session default, and a malformed row names its value.
# Placed before pins too, so the pass reads the row for it.
effort_cfg(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `effort` |\n| Worker effort | `none` | `%s` |\n' "$1"; } > "$T/config-ef.md"; }
effort_cfg 0=low; cloud_ticket CW-4; q set CW-4 levers=null
out=$(DESK_CONFIG="$T/config-ef.md" node "$B/pass.mjs" 2>&1)
check "DS-450 AC1 with the effort lever on, a cloud ticket parks and says why" '[ "$(field CW-4 state)" = "\"parked\"" ] && field CW-4 park.question | grep -q "the effort lever is on, and a cloud session cannot be given an effort"'
check "DS-450 AC1 and no session starts for it, here or in the cloud" '[ ! -e "$T/cloud-prompt" ] && [ ! -e "$T/wt/CW-4" ] && ! echo "$out" | grep -q "CW-4 port="'
effort_cfg 0=turbo; cloud_ticket CW-5; q set CW-5 levers=null
out=$(DESK_CONFIG="$T/config-ef.md" node "$B/pass.mjs" 2>&1)
check "DS-450 AC4 a malformed Worker effort row refuses a cloud start, naming the value" '[ "$(field CW-5 state)" = "\"parked\"" ] && field CW-5 park.question | grep -q "unknown effort .turbo." && [ ! -e "$T/cloud-prompt" ]'
# issue-1552 AC2 and its comment: with the effort lever on, no cloud session can take a fix try, so a
# local worker does, and the ticket's session is recorded abandoned first, and archived by the person
# before the local worker starts, so the two never both push.
effort_cfg 0=low; rm -f "$T/cloud-sent" "$T/cloud-prompt" "$T/state-cl/cloud-archived.json"
q set CW-3 state=triaged stage=null levers=null result.pr=40 "$cw3_fix" "$cw3_cloud"
out=$(DESK_CONFIG="$T/config-ef.md" node "$B/pass.mjs" 2>&1)
check "issue-1552 comment AC with the effort lever on, its live session is recorded abandoned and the local try waits for it to be archived" '[ "$(field CW-3 state)" = "\"triaged\"" ] && [ "$(field CW-3 cloud.abandoned_at)" != null ] && [ ! -e "$T/wt/CW-3" ] && echo "$out" | grep -F "CW-3: its fix try on PR #40 writes to the PR" | grep -qF "cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj may still push to: its cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj is recorded abandoned, and needs-you asks you to archive it"'
check "issue-1552 comment AC and it is on needs-you's archive list" 'jq -e ".pending | map(.session) | index(\"session_01Vy49H7Z4T3CSgAhSxsuhqj\") != null" "$T/state-cl/cloud-archived.json" >/dev/null'
echo '{"sessions":["session_01Vy49H7Z4T3CSgAhSxsuhqj"]}' > "$T/state-cl/cloud-archived.json"
out=$(DESK_CONFIG="$T/config-ef.md" node "$B/pass.mjs" 2>&1)
check "issue-1552 AC2 once archived, with the effort lever on a fix try on a cloud PR runs as a local worker" '[ "$(field CW-3 state)" = "\"running\"" ] && echo "$out" | grep -q "CW-3 port=.*(fix try 1 of 2 on PR #40)" && [ ! -e "$T/cloud-sent" ] && [ ! -e "$T/cloud-prompt" ]'
q set CW-3 state=done
# issue-1743 AC2: sends that keep failing without saying the session ended count it gone once they have
# failed for the window a sent fix is given (2h with no ETA), from the first failure.
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-prompt" "$T/state-cl/cloud-archived.json"; : > "$T/cloud-send-fail"
q set CW-3 state=triaged stage=null levers=null result.pr=40 "$cw3_fix" "cloud=$(node -e 'const c = JSON.parse(process.argv[1].slice(6)); c.send_failed_at = new Date(Date.now() - 3 * 3600e3).toISOString(); console.log(JSON.stringify(c))' "$cw3_cloud")"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 sends failing past the window from the first failure record the session abandoned" '[ "$(field CW-3 state)" = "\"triaged\"" ] && [ "$(field CW-3 cloud.abandoned_at)" != null ] && field CW-3 cloud.send_error | grep -qF "past the 2h" && echo "$out" | grep -F "CW-3: its fix try 1 of 2 on PR #40 could not be sent to its cloud session" | grep -qF "sends have failed for 3h"'
rm -f "$T/cloud-send-fail"; q set CW-3 state=done
# issue-1743: a conflict try on a cloud PR goes to its live session as a follow-up first. Only a session
# with no push within the stall window is recorded abandoned and put on needs-you's archive list, and
# the try then starts in a new cloud session at once, with that archive item still open.
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-prompt" "$T/cloud-fixpr.json" "$T/state-cl/cloud-archived.json"
cw3_conflict='fix={"try":1,"of":2,"pr":40,"kind":"conflict","what":"conflicts with main","base":"main","files":["src/save.mjs"],"head":"x"}'
q set CW-3 state=triaged stage=null levers=null result.pr=40 "$cw3_conflict" "$cw3_cloud"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC1 a conflict try on a cloud PR is sent to its live session, not held for an archive" '[ "$(cut -d"|" -f1 "$T/cloud-sent")" = "session_01Vy49H7Z4T3CSgAhSxsuhqj" ] && grep -qF "It conflicts with \`main\`" "$T/cloud-sent-msg" && grep -qF "src/save.mjs" "$T/cloud-sent-msg" && [ "$(field CW-3 state)" = "\"running\"" ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && [ ! -e "$T/state-cl/cloud-archived.json" ] && ! echo "$out" | grep -qF "It starts once that session is archived"'
check "issue-1743 AC1 no local worker and no new cloud session start for it" '[ ! -e "$T/cloud-prompt" ] && ! echo "$out" | grep -q "CW-3 port=" && echo "$out" | grep -qF "CW-3: fix try 1 of 2 on PR #40 sent to its cloud session"'
echo '{"number":40,"state":"OPEN","headRefOid":"x","headRefName":"feat/CW-3","title":"feat: CW-3","url":"u","createdAt":"2026-11-20T10:00:00Z"}' > "$T/cloud-fixpr.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 inside the stall window a live session is waited on, not recorded abandoned" '[ "$(field CW-3 state)" = "\"running\"" ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && echo "$out" | grep -qF "no push to PR #40 yet"'
# Past the stall window from the send (3h, past the 2h a ticket with no ETA is given), but the session
# replied on the PR half an hour ago: a reply counts as an answer, and the window runs from it.
q set CW-3 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.fix.sent_at = new Date(Date.now() - 3 * 3600e3).toISOString(); c.opener = "cw-bot"; console.log(JSON.stringify(c))' "$(field CW-3 cloud)")"
node -e 'const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString(); console.log(JSON.stringify({ number: 40, state: "OPEN", headRefOid: "x", headRefName: "feat/CW-3", title: "feat: CW-3", url: "u", createdAt: "2026-11-20T10:00:00Z",
  comments: [{ author: { login: "cw-bot" }, body: "<!-- desk-review:verdict -->", createdAt: ago(0.2) }, { author: { login: "cw-bot" }, body: "Merging main now", createdAt: ago(0.5) }] }))' > "$T/cloud-fixpr.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 a session that replied on the PR within the window is still waited on, not recorded abandoned" '[ "$(field CW-3 state)" = "\"running\"" ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && echo "$out" | grep -F "no push to PR #40 yet" | grep -qF "its last reply at"'
# The stall window passes with no push and no reply since the send: the session is recorded abandoned
# and put on needs-you. Meanwhile it pushes once more, late, before the new session starts.
echo '{"number":40,"state":"OPEN","headRefOid":"x","headRefName":"feat/CW-3","title":"feat: CW-3","url":"u","createdAt":"2026-11-20T10:00:00Z","comments":[]}' > "$T/cloud-fixpr.json"
echo '{"headRefOid":"late1234abcd"}' > "$T/cloud-head.json"
# Its first replacement fails to start.
: > "$T/cloud-fail"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 AC2 a session with no push and no reply in the stall window is recorded abandoned and put on needs-you's archive list" 'echo "$out" | grep -F "CW-3: its fix try 1 of 2 out to cloud session" | grep -F "no push to PR #40 and no reply in" | grep -qF "is recorded abandoned" && echo "$out" | grep -F "CW-3: its fix try 1 of 2 out to cloud session" | grep -qF "needs-you asks you to archive it" && jq -e ".pending | map(.session) == [\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"]" "$T/state-cl/cloud-archived.json" >/dev/null'
# A replacement whose start fails keeps the head the session was given up at, so its late push is still
# seen when the next writer does start.
[ -e "$T/cloud-prompt" ] || out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 a failed replacement start keeps the head the session was given up at, and reads no late push yet" '[ -e "$T/cloud-prompt" ] && [ "$(field CW-3 state)" = "\"parked\"" ] && [ "$(field CW-3 cloud.abandoned_head)" = "\"x\"" ] && [ "$(field CW-3 cloud.abandoned_at)" != null ] && ! echo "$out" | grep -qF "after desk recorded it abandoned" && ! jq -e ".ended" "$T/state-cl/cloud-archived.json" >/dev/null'
rm -f "$T/cloud-fail" "$T/cloud-prompt"; q set CW-3 state=triaged park=null; out=''
# The same pass, or the next, starts it in a new cloud session while the archive item is still open
# (a new session's start resets the ticket's cloud record, abandoned_at with it).
out2=''; [ -e "$T/cloud-prompt" ] || out2=$(node "$B/pass.mjs" 2>&1); out="$out$out2"
check "issue-1743 AC3 the try starts in a new cloud session on the PR's branch with the archive item still open" '[ "$(field CW-3 state)" = "\"running\"" ] && grep -qF "Work a fix try on PR #40 of ticket CW-3" "$T/cloud-prompt" && grep -qF "It conflicts with \`main\`" "$T/cloud-prompt" && [ "$(field CW-3 cloud.fix.pr)" = 40 ] && [ "$(field CW-3 cloud.abandoned_at)" = null ] && jq -e "(.pending | map(.session) == [\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"]) and ((.sessions // []) | length == 0)" "$T/state-cl/cloud-archived.json" >/dev/null && ! echo "$out" | grep -qF "It starts once that session is archived"'
check "issue-1743 AC3 the old session is sent nothing more" '[ "$(wc -l < "$T/cloud-sent")" -eq 1 ]'
check "issue-1743 the new session leases every push against the head it starts from" 'grep -qF "git push --force-with-lease=feat/CW-3:<sha> origin feat/CW-3" "$T/cloud-prompt" && grep -qF "where <sha> is late1234abcd, the head you start from" "$T/cloud-prompt" && [ "$(field CW-3 cloud.fix.head)" = "\"late1234abcd\"" ]'
check "#1778 the new session claims its pushes naming the id recorded on its cloud record" 'id=$(field CW-3 cloud.claim | tr -d "\""); [[ "$id" =~ ^w-[0-9a-f]{12}$ ]] && grep -qF "desk:pushed <the full SHA you pushed> $id" "$T/cloud-prompt"'
check "issue-1743 the old session's push after it was recorded abandoned is reported, and recorded for needs-you" 'echo "$out" | grep -qF "CW-3: cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj pushed feat/CW-3 to late123 after desk recorded it abandoned" && jq -e "(.ended | map(select(.session == \"session_01Vy49H7Z4T3CSgAhSxsuhqj\"))[0] | .via == \"abandoned\" and .head == \"x\" and .pushed_head == \"late1234abcd\" and (.pushed_at != null))" "$T/state-cl/cloud-archived.json" >/dev/null'
q set CW-3 state=done; rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-prompt" "$T/cloud-fixpr.json" "$T/cloud-head.json" "$T/state-cl/cloud-archived.json"
# issue-1569: where §5 forbids AI attribution, the session is told so, and its PR is read for it before
# the ticket is done: found, the pass removes it where config §3 lets it, and otherwise parks naming it
# and the row, on the PR's branch.
{ cat "$T/config.md"; printf '\n## 5. Conventions\n| Field | Value |\n|---|---|\n| AI attribution | `forbidden` |\n\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n'; } > "$T/config-ai.md"
cloud_ticket CW-6
out=$(DESK_CONFIG="$T/config-ai.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 AC1 with attribution forbidden, the cloud prompt rules it out" '[ "$(field CW-6 state)" = "\"running\"" ] && grep -q "No AI attribution anywhere" "$T/cloud-prompt" && grep -q "Co-Authored-By" "$T/cloud-prompt"'
check "issue-1569 AC5 with no §1 Git author, the prompt names the repo's git user.name and user.email" 'grep -qF "Author every commit as \`t <t@example.com>\`" "$T/cloud-prompt" && grep -qF "git config user.email \"t@example.com\"" "$T/cloud-prompt"'
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 61, title: "feat(w): CW-6 save", url: "u", headRefName: "claude/cw-6-abc", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-6 cloud.started)" > "$T/cloud-prs.json"
echo 'not json' > "$T/cloud-view.json"
out=$(DESK_CONFIG="$T/config-ai.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 AC2 a PR whose commits cannot be read leaves the ticket running, said quietly" '[ "$(field CW-6 state)" = "\"running\"" ] && echo "$out" | grep -q "CW-6: cloud session .* opened PR #61, whose commits, body and comments could not be read"'
: > "$T/gh-calls"
printf '%s\n' '{"author":{"login":"me"},"body":"Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)","commits":[{"oid":"abcdef1234","messageHeadline":"feat: CW-6 save","messageBody":"Co-Authored-By: Claude <noreply@anthropic.com>","authors":[{"name":"t","email":"t@example.com"}]}],"comments":[]}' > "$T/cloud-view.json"
out=$(DESK_CONFIG="$T/config-ai.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 AC2 a cloud PR carrying attribution the pass may not remove parks the ticket, naming what was found" '[ "$(field CW-6 state)" = "\"parked\"" ] && field CW-6 park.question | grep -q "cloud PR #61 breaks this repo.s commit and PR rules" && field CW-6 park.question | grep -q "Co-Authored-By trailer naming Claude or Anthropic in commit abcdef1" && field CW-6 park.question | grep -q "Generated with Claude Code.* footer in the PR body" && ! field CW-6 park.question | grep -q "authored as"'
check "issue-1569 AC2 and naming each config §3 row that keeps the pass from removing it" 'field CW-6 park.question | jq -r . | grep -q "The pass may not remove it: config §3 git-force-with-lease is \"[a-z]*\" and pr-edit is \"[a-z]*\"" && ! grep -qE "pr edit 61 |-X DELETE |-f body=" "$T/gh-calls"'
check "issue-1569 AC2 it is not recorded done, and a requeue works its PR's branch locally" '[ "$(field CW-6 result)" = null ] && [ "$(field CW-6 branch)" = "\"claude/cw-6-abc\"" ] && [ "$(field CW-6 cloud.pr_at)" != null ]'
# With git-force-with-lease and pr-edit granted, the pass removes it itself: a real branch on a bare
# origin, two commits authored as Claude with its trailers, and a body and two comments carrying it.
node -e 'const fs = require("fs"); const [i, o] = process.argv.slice(1); fs.writeFileSync(o, fs.readFileSync(i, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `git-force-with-lease` | Force-push with a lease | `ask` | `yes` |\n| `pr-edit` | Edit PRs | `ask` | `yes` |"))' "$T/config-ai.md" "$T/config-ai-ok.md"
git init -q --bare "$T/origin.git"; git -C "$T/repo" remote add origin "$T/origin.git"; git -C "$T/repo" push -q origin main
git clone -q -b main "$T/origin.git" "$T/cw8"; git -C "$T/cw8" checkout -q -b claude/cw-8-abc
echo one > "$T/cw8/one.txt"; git -C "$T/cw8" add one.txt
GIT_AUTHOR_NAME=Claude GIT_AUTHOR_EMAIL=noreply@anthropic.com git -C "$T/cw8" commit -q -m 'feat: CW-8 one' -m 'Why it is.' -m 'Co-Authored-By: Claude <noreply@anthropic.com>'
echo two > "$T/cw8/two.txt"; git -C "$T/cw8" add two.txt
GIT_AUTHOR_NAME=Claude GIT_AUTHOR_EMAIL=noreply@anthropic.com git -C "$T/cw8" commit -q -m 'feat: CW-8 two' -m 'Claude-Session: https://claude.ai/code/session_01X'
git -C "$T/cw8" push -q origin claude/cw-8-abc; CW8_OLD=$(git -C "$T/cw8" rev-parse HEAD); CW8_TREE=$(git -C "$T/cw8" rev-parse 'HEAD^{tree}')
rm -f "$T/cloud-prompt"; cloud_ticket CW-8
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 63, title: "feat(w): CW-8 save", url: "u", headRefName: "claude/cw-8-abc", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-8 cloud.started)" > "$T/cloud-prs.json"
printf '%s\n' '{"baseRefName":"main","headRefName":"claude/cw-8-abc","author":{"login":"me"},"body":"Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)","commits":[{"oid":"aaaaaaa111","messageHeadline":"feat: CW-8 one","messageBody":"Why it is.\n\nCo-Authored-By: Claude <noreply@anthropic.com>","authors":[{"name":"Claude","email":"noreply@anthropic.com"}]}],"comments":[{"url":"https://github.com/acme/widgets/pull/63#issuecomment-77","body":"Fixed it.\n\nGenerated with Claude Code","author":{"login":"t"}},{"url":"https://github.com/acme/widgets/pull/63#issuecomment-78","body":"https://claude.ai/code/session_01X","author":{"login":"t"}}]}' > "$T/cloud-view.json"
# By the time the body is edited, CI has added a section to it, which the edit keeps.
jq -c '.body = "Done.\n\nPreview: https://preview.example/63\n\n🤖 Generated with [Claude Code](https://claude.ai/code)"' "$T/cloud-view.json" > "$T/cloud-live.json"
: > "$T/gh-calls"
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
rm -f "$T/cloud-live.json"
CW8_NEW=$(git -C "$T/origin.git" rev-parse claude/cw-8-abc)
check "issue-1569 AC2 the pass rewrites the cloud commits on origin, with the same tree, and does not park" '[ "$(field CW-8 state)" = "\"running\"" ] && [ "$CW8_NEW" != "$CW8_OLD" ] && [ "$(git -C "$T/origin.git" rev-parse "claude/cw-8-abc^{tree}")" = "$CW8_TREE" ] && [ "$(git -C "$T/origin.git" rev-parse "claude/cw-8-abc~2")" = "$(git -C "$T/origin.git" rev-parse main)" ]'
check "issue-1569 AC2 each rewritten commit is the repo identity's, its trailers gone and the rest kept" '[ "$(git -C "$T/origin.git" log --format="%an <%ae>|%cn <%ce>" main..claude/cw-8-abc | grep -cvx "t <t@example.com>|t <t@example.com>")" = 0 ] && ! git -C "$T/origin.git" log --format=%B main..claude/cw-8-abc | grep -qiE "co-authored-by|claude-session" && git -C "$T/origin.git" log --format=%B main..claude/cw-8-abc | grep -qx "Why it is."'
check "issue-1569 AC2 it strips the footer from the PR body as it reads after the push, keeping what CI added since" 'grep -qx "pr view 63 --repo acme/widgets --json body,comments" "$T/gh-calls" && grep -qF "pr edit 63 --repo acme/widgets --body-file " "$T/gh-calls" && [ "$(cat "$T/state-cl/cloud/CW-8-pr-63-body.md")" = "$(printf "Done.\n\nPreview: https://preview.example/63")" ]'
check "issue-1569 AC2 it edits a comment down to what is left, and deletes one that was nothing but attribution" 'grep -qx "api -X PATCH repos/acme/widgets/issues/comments/77 -f body=Fixed it." "$T/gh-calls" && grep -qx "api -X DELETE repos/acme/widgets/issues/comments/78" "$T/gh-calls"'
check "issue-1569 AC2 it says what it did, records the one scrub, and leaves no fetch refs behind" 'echo "$out" | grep -q "CW-8: cloud PR #63 broke this repo.s commit and PR rules .*: the pass rewrote its 2 commit(s) as t <t@example.com> with the same tree" && [ "$(field CW-8 cloud.scrubbed)" = 1 ] && [ "$(field CW-8 cloud.pr_at)" = null ] && [ -z "$(git -C "$T/repo" for-each-ref refs/desk/cloud)" ]'
check "issue-1610 AC2 the pass records the head its rewrite produced and the rules it enforced, for recovery to keep" '[ "$(field CW-8 pass_rewrite.sha)" = "\"$CW8_NEW\"" ] && [ "$(field CW-8 pass_rewrite.branch)" = "\"claude/cw-8-abc\"" ] && [ "$(field CW-8 pass_rewrite.author.email)" = "\"t@example.com\"" ] && [ "$(field CW-8 pass_rewrite.strip)" = true ] && [ "$(field CW-8 pass_rewrite.base)" = "\"main\"" ]'
printf '%s\n' '{"baseRefName":"main","headRefName":"claude/cw-8-abc","body":"Done.","commits":[{"oid":"bbbbbbb222","messageHeadline":"feat: CW-8 one","messageBody":"Why it is.","authors":[{"name":"t","email":"t@example.com"}]}],"comments":[]}' > "$T/cloud-view.json"
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 AC2 once the PR reads clean, the next pass records the ticket done" '[ "$(field CW-8 state)" = "\"done\"" ] && [ "$(field CW-8 result.pr)" = 63 ]'
# A PR that still carries it after the pass removed it once parks, never scrubbed again.
cloud_ticket CW-9
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
q set CW-9 "cloud=$(field CW-9 cloud | jq -c '.scrubbed = 1')"
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 64, title: "feat(w): CW-9 save", url: "u", headRefName: "claude/cw-9-abc", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-9 cloud.started)" > "$T/cloud-prs.json"
printf '%s\n' '{"body":"Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)","commits":[],"comments":[]}' > "$T/cloud-view.json"
: > "$T/gh-calls"
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 AC2 a PR that still carries it after one scrub parks, and is not edited again" '[ "$(field CW-9 state)" = "\"parked\"" ] && field CW-9 park.question | grep -q "It still does after the pass removed what it found once" && ! grep -q "pr edit" "$T/gh-calls"'
# A cloud session pushes its screenshots to desk-shots/<branch> on origin. Once its PR
# is found, the pass copies the screenshots at that ref's root into images/<KEY>/ for the undraft upload,
# and deletes the ref on origin only where config §3 branch-delete is yes.
node -e 'const fs = require("fs"); const [i, o] = process.argv.slice(1); fs.writeFileSync(o, fs.readFileSync(i, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `branch-delete` | Delete branches | `ask` | `yes` |"))' "$T/config.md" "$T/config-bd.md"
shots_ticket(){ # <key> <pr number> <config>
  rm -f "$T/cloud-prompt" "$T/cloud-view.json"; cloud_ticket "$1"
  DESK_CONFIG="$3" node "$B/pass.mjs" > /dev/null 2>&1
  q set "$1" "cloud=$(field "$1" cloud | jq -c --arg r "desk-shots/feat/$1" '.shots = $r')"
  git clone -q "$T/origin.git" "$T/sh-$1"; git -C "$T/sh-$1" checkout -q --orphan "desk-shots/feat/$1"; git -C "$T/sh-$1" rm -rqf --ignore-unmatch .
  printf png > "$T/sh-$1/after-save.png"; echo notes > "$T/sh-$1/notes.txt"; git -C "$T/sh-$1" add after-save.png notes.txt
  git -C "$T/sh-$1" commit -q -m shots; git -C "$T/sh-$1" push -q origin "desk-shots/feat/$1"
  node -e 'const [k, n, st] = process.argv.slice(1); console.log(JSON.stringify([{ number: +n, title: `feat(w): ${k} save`, url: "u", headRefName: `feat/${k}`, createdAt: new Date(Date.parse(JSON.parse(st)) + 600e3).toISOString() }]))' "$1" "$2" "$(field "$1" cloud.started)" > "$T/cloud-prs.json"
  out=$(DESK_CONFIG="$3" node "$B/pass.mjs" 2>&1); }
shots_ticket CW-20 66 "$T/config.md"
check "issue-1550 AC4 a cloud PR's screenshots on its side ref are copied into its screenshot directory, and nothing else" '[ "$(field CW-20 state)" = "\"done\"" ] && [ "$(cat "$T/state-cl/images/CW-20/after-save.png")" = png ] && [ ! -e "$T/state-cl/images/CW-20/notes.txt" ] && echo "$out" | grep -qF "CW-20: 1 screenshot(s) from desk-shots/feat/CW-20 copied into $T/state-cl/images/CW-20, for the undraft step to upload into PR #66"'
check "issue-1550 with branch-delete not yes, the side ref is left on origin and said, and no fetched ref is kept" 'git -C "$T/origin.git" rev-parse -q --verify refs/heads/desk-shots/feat/CW-20 > /dev/null && echo "$out" | grep -qF "desk-shots/feat/CW-20 on origin is left, since config §3 branch-delete is \"no\"" && [ -z "$(git -C "$T/repo" for-each-ref refs/desk-shots)" ]'
check "issue-1550 AC4 with pr-images yes, nothing is asked: the undraft step uploads them" '[ "$(field CW-20 images_reported)" != true ] && ! echo "$out" | grep -qF "CW-20: screenshots for PR #66 are in"'
node -e 'const fs = require("fs"); const [i, o] = process.argv.slice(1); fs.writeFileSync(o, fs.readFileSync(i, "utf8").replace(/^\| `pr-images` .*$/m, "| `pr-images` | Upload PR screenshots | `ask` | `ask` |"))' "$T/config.md" "$T/config-pi.md"
shots_ticket CW-22 90 "$T/config-pi.md"
check "issue-1550 AC4 with pr-images not yes, the upload is asked as a local worker's, and the undraft step holds on it" '[ "$(field CW-22 state)" = "\"done\"" ] && [ "$(field CW-22 images_reported)" = true ] && echo "$out" | grep -qF "CW-22: screenshots for PR #90 are in $T/state-cl/images/CW-22 — config §3 pr-images is \"ask\". Ask, then: DESK_UPLOAD_APPROVED=1 node "'
shots_ticket CW-21 67 "$T/config-bd.md"
check "issue-1550 with branch-delete yes, the side ref is deleted on origin once copied" '[ "$(field CW-21 state)" = "\"done\"" ] && [ -e "$T/state-cl/images/CW-21/after-save.png" ] && ! git -C "$T/origin.git" rev-parse -q --verify refs/heads/desk-shots/feat/CW-21 > /dev/null && ! echo "$out" | grep -q "desk-shots/feat/CW-21 on origin is left"'
# A PR found only by the key in its title, off the session's branch and opened by someone else, may be a
# teammate's: it parks, and nothing of it is rewritten or edited.
cloud_ticket CW-10
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 65, title: "feat(w): CW-10 save", url: "u", headRefName: "pat/cw-10", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-10 cloud.started)" > "$T/cloud-prs.json"
printf '%s\n' '{"baseRefName":"main","headRefName":"pat/cw-10","author":{"login":"pat"},"body":"Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)","commits":[{"oid":"ccccccc333","messageHeadline":"feat: CW-10","messageBody":"","authors":[{"name":"Pat","email":"pat@example.com"}]}],"comments":[]}' > "$T/cloud-view.json"
: > "$T/gh-calls"
out=$(DESK_CONFIG="$T/config-ai-ok.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 a title-matched PR on another branch, opened by someone else, parks and is neither rewritten nor edited" '[ "$(field CW-10 state)" = "\"parked\"" ] && field CW-10 park.question | grep -q "The pass will not rewrite or edit it: it is on pat/cw-10, not feat/CW-10, and was opened by pat, not me" && ! grep -qE "pr edit 65 |-X DELETE |-f body=" "$T/gh-calls"'
check "issue-1569 and the ticket keeps its own branch, so a requeue never works the other PR's" '[ "$(field CW-10 branch)" = "\"feat/CW-10\"" ] && field CW-10 park.question | grep -q "a requeue of CW-10 works feat/CW-10 locally"'
# The same where config §3 would not let the pass remove it anyway: whose PR it is is read first.
cloud_ticket CW-11
out=$(DESK_CONFIG="$T/config-ai.md" node "$B/pass.mjs" 2>&1)
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 66, title: "feat(w): CW-11 save", url: "u", headRefName: "pat/cw-11", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-11 cloud.started)" > "$T/cloud-prs.json"
printf '%s\n' '{"baseRefName":"main","headRefName":"pat/cw-11","author":{"login":"pat"},"body":"Done.\n\n🤖 Generated with [Claude Code](https://claude.ai/code)","commits":[],"comments":[]}' > "$T/cloud-view.json"
out=$(DESK_CONFIG="$T/config-ai.md" node "$B/pass.mjs" 2>&1)
check "issue-1569 a teammate's PR keeps the ticket on its own branch where config §3 grants neither row too" '[ "$(field CW-11 state)" = "\"parked\"" ] && [ "$(field CW-11 branch)" = "\"feat/CW-11\"" ] && field CW-11 park.question | grep -q "The pass will not rewrite or edit it: it is on pat/cw-11" && ! field CW-11 park.question | grep -q "may not remove it"'
# issue-1779: with §4 Tracker none, a GitHub-issue ticket's cloud PR closes its issue at merge: the session
# is asked for the line, and the pass adds it where the body lacks it, under config §3 pr-edit, else on
# needs-you. The session also names the desk commit it ran, and one older than the installed release is
# logged as a desk finding.
node -e 'const fs = require("fs"); const [i, o] = process.argv.slice(1); fs.writeFileSync(o, fs.readFileSync(i, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `pr-edit` | Edit PRs | `ask` | `yes` |"))' "$T/config.md" "$T/config-ck.md"
cp "$T/config.md" "$T/config-ck-ask.md"
for c in "$T/config-ck.md" "$T/config-ck-ask.md"; do printf '\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n' >> "$c"; done
# cloud_issue <n> <pr number> <config> <body>: a cloud ticket issue-<n> started, its PR opened with that body, and a pass reading it.
cloud_issue(){ rm -f "$T/cloud-prompt" "$T/cloud-live.json"; cloud_ticket "issue-$1"
  DESK_CONFIG="$3" node "$B/pass.mjs" > /dev/null 2>&1; cloud_issue_pr "$@"; }
# cloud_issue_pr <the same>: that started ticket's PR opened, and a pass reading it.
cloud_issue_pr(){ node -e 'const [n, pr, st] = process.argv.slice(1); console.log(JSON.stringify([{ number: +pr, title: `fix(w): issue-${n} save`, url: "u", headRefName: `feat/issue-${n}`, createdAt: new Date(Date.parse(JSON.parse(st)) + 600e3).toISOString() }]))' "$1" "$2" "$(field "issue-$1" cloud.started)" > "$T/cloud-prs.json"
  jq -cn --arg b "$4" '{ body: $b, commits: [], comments: [] }' > "$T/cloud-view.json"; jq -cn --arg b "$4" '{ body: $b }' > "$T/cloud-body.json"
  : > "$T/gh-calls"; out=$(DESK_CONFIG="$3" node "$B/pass.mjs" 2>&1); }
cloud_issue 901 91 "$T/config-ck.md" "$(printf 'Done.\n\n<!-- desk-commit: none -->')"
check "issue-1779 AC1 an issue ticket's cloud brief asks for its Closes line" 'grep -qF "the line \`Closes #901\` on its own" "$T/cloud-prompt"'
check "issue-1779 AC1 AC3 a cloud PR body without Closes #901 has it added, read just before the edit" '[ "$(field issue-901 state)" = "\"done\"" ] && grep -qx "pr view 91 --repo acme/widgets --json body" "$T/gh-calls" && grep -qx "pr edit 91 --repo acme/widgets --body-file $T/state-cl/pr-bodies/issue-901-closes.md" "$T/gh-calls" && [ "$(cat "$T/state-cl/pr-bodies/issue-901-closes.md")" = "$(printf "Done.\n\n<!-- desk-commit: none -->\n\nCloses #901")" ]'
check "issue-1779 AC1 and the pass says so" 'echo "$out" | grep -qF "issue-901: PR #91'"'"'s body had no \"Closes #901\" line: the pass added it, so GitHub closes #901 at merge"'
cloud_issue 902 92 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #902')"
check "issue-1779 AC3 a cloud PR body with Closes #902 is left alone" '[ "$(field issue-902 state)" = "\"done\"" ] && ! grep -q "pr edit 92 " "$T/gh-calls" && ! grep -q "pr view 92 --repo acme/widgets --json body$" "$T/gh-calls" && [ ! -e "$T/state-cl/pr-bodies/issue-902-closes.md" ]'
cloud_issue 903 93 "$T/config-ck-ask.md" 'Done.'
check "issue-1779 AC1 with pr-edit not yes, it is not edited but put on needs-you" '[ "$(field issue-903 state)" = "\"done\"" ] && ! grep -q "pr edit 93 " "$T/gh-calls" && echo "$out" | grep -F "issue-903: add \"Closes #903\" on a line of its own to PR #93'"'"'s body (issue-903)" | grep -qF "config §3 pr-edit is" && jq -e "[.asks[] | select(.text | contains(\"Closes #903\"))] | length == 1" "$T/state-cl/asks.json" >/dev/null'
# The desk a session ran, older than the installed release: the release's checkout is a repo of two commits.
git init -q "$T/deskrel"; git -C "$T/deskrel" commit -q --allow-empty -m one; git -C "$T/deskrel" commit -q --allow-empty -m two
REL_OLD=$(git -C "$T/deskrel" rev-parse --short=12 HEAD~1); REL_NEW=$(git -C "$T/deskrel" rev-parse HEAD)
git -C "$T/deskrel" update-ref refs/remotes/origin/main "$REL_NEW"
jq -cn --arg c "$REL_NEW" --arg f "$T/deskrel" '{ commit: $c, dirty: false, at: "2026-11-28T10:00:00Z", from: $f }' > "$DESK_HOME/installed.json"
cloud_issue 904 94 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #904\n\n<!-- desk-commit: 0.0.0-%s -->' "$REL_OLD")"
check "issue-1779 AC2 AC3 a cloud session on an older desk commit is logged as a desk finding from the pass" 'jq -e --arg o "$REL_OLD" --arg n "${REL_NEW:0:12}" "select(.ticket == \"issue-904\" and .source == \"pass\" and (.what | contains(\"older than the installed release \" + \$n)) and (.what | contains(\"ran desk \" + \$o)))" "$T/state-cl/findings.jsonl" >/dev/null && echo "$out" | grep -qF "issue-904: cloud sessions ran a desk older than the installed release ${REL_NEW:0:12} (first seen: the session for issue-904 ran desk $REL_OLD)"'
# DS-1372 AC3: another cloud PR on a desk older than the same release adds no second finding and no second report.
cloud_issue 907 97 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #907\n\n<!-- desk-commit: %s -->' "$REL_OLD")"
check "DS-1372 AC3 a second stale cloud PR on the same release is not reported again" '[ "$(field issue-907 state)" = "\"done\"" ] && [ "$(grep -c "older than the installed release" "$T/state-cl/findings.jsonl")" = 1 ] && ! echo "$out" | grep -q "older than the installed release"'
cloud_issue 905 95 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #905\n\n<!-- desk-commit: %s -->' "${REL_NEW:0:12}")"
check "issue-1779 AC2 one on the installed release is no finding" '[ "$(field issue-905 state)" = "\"done\"" ] && ! grep -q "issue-905" "$T/state-cl/findings.jsonl"'
cloud_issue 906 96 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #906\n\n<!-- desk-commit: none -->')"
check "issue-1779 AC2 a session that ran no desk plugin is no finding, with a release installed" '[ "$(field issue-906 state)" = "\"done\"" ] && [ -s "$T/state-cl/findings.jsonl" ] && ! grep -q "issue-906" "$T/state-cl/findings.jsonl"'
# A session brought to a release that ran it is no finding, whatever was installed while it worked.
REL_MID=$REL_NEW; git -C "$T/deskrel" commit -q --allow-empty -m three; REL_LATE=$(git -C "$T/deskrel" rev-parse HEAD)
git -C "$T/deskrel" update-ref refs/remotes/origin/main "$REL_LATE"
rm -f "$T/cloud-prompt"; cloud_ticket issue-908; DESK_CONFIG="$T/config-ck.md" node "$B/pass.mjs" > /dev/null 2>&1
jq -cn --arg c "$REL_LATE" --arg f "$T/deskrel" '{ commit: $c, dirty: false, at: "2026-11-28T11:00:00Z", from: $f }' > "$DESK_HOME/installed.json"
cloud_issue_pr 908 98 "$T/config-ck.md" "$(printf 'Done.\n\nCloses #908\n\n<!-- desk-commit: %s -->' "${REL_MID:0:12}")"
check "DS-1586 AC4 a session on the release installed when it started is no finding after a later one" '[ "$(field issue-908 state)" = "\"done\"" ] && [ "$(field issue-908 cloud.desk)" = "\"$REL_MID\"" ] && ! grep -q "issue-908" "$T/state-cl/findings.jsonl"'
check "DS-1586 AC2 a cloud session is recorded with the release its brief brings it to" '[ "$(field issue-906 cloud.desk)" = "\"$REL_NEW\"" ] && grep -qF "bring the desk plugin to the installed desk release \`${REL_NEW:0:12}\`" "$T/cloud-prompt"'
# With no full commit installed, no session could be brought to the release.
printf '{ "commit": "release-2026-11" }\n' > "$DESK_HOME/installed.json"
rm -f "$T/cloud-prompt"; cloud_ticket CW-86
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1586 AC3 with no full commit installed no cloud session starts, the ticket is placed here, and the pass says why" '[ ! -e "$T/cloud-prompt" ] && [ "$(field CW-86 start_place.where)" = "\"local\"" ] && echo "$out" | grep -qF "cloud sessions: none starts this pass, the installed desk release (release-2026-11) is no full commit"'
q set CW-86 state=done session_id=null
spawns_installed; rm -f "$T/cloud-body.json" "$T/cloud-view.json"
# issue-1621: once a cloud ticket's PR merges, the pass records its session ended with its branch's head
# on origin; a push past that head is recorded. issue-1965: with no archive command it sends the session
# no message, as one with nothing left to do needs no stop, and a message would run on its old login.
# The sessions recorded archived above are set aside, as this session id is among them, and put back after.
CW_ARCH=$(cat "$T/state-cl/cloud-archived.json" 2>/dev/null || echo '{}')
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-send-fail" "$T/state-cl/cloud-archived.json"
git clone -q "$T/origin.git" "$T/cw30"; git -C "$T/cw30" checkout -q -b feat/CW-30
git -C "$T/cw30" commit -q --allow-empty -m one; git -C "$T/cw30" push -q origin feat/CW-30; CW30_HEAD=$(git -C "$T/cw30" rev-parse HEAD)
CW_MERGED=$(node -e 'console.log(new Date(Date.now() - 3600e3).toISOString())')
q add CW-30; q set CW-30 state=done location=cloud branch=feat/CW-30 result.pr=70 "merged_at=$CW_MERGED" \
  'cloud={"session":"session_01Vy49H7Z4T3CSgAhSxsuhqj","url":"https://claude.ai/code/session_cw30","name":"widgets-ticket-CW-30","started":"2026-11-20T09:00:00Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1965 AC1 AC4 a merged ticket's cloud session is sent no message, and the pass says so" '[ ! -e "$T/cloud-sent" ] && [ ! -e "$T/cloud-sent-msg" ] && echo "$out" | grep -qF "CW-30: cloud session https://claude.ai/code/session_cw30 is finished: sent no message, as a session with nothing left to do needs no stop; a push to feat/CW-30 after it goes on needs-you"'
check "issue-1621 AC1 and recorded ended, with its branch's head on origin then" 'jq -e --arg h "$CW30_HEAD" ".ended | map(select(.key == \"CW-30\")) | length == 1 and .[0].head == \$h and .[0].via == \"none\" and .[0].branch == \"feat/CW-30\" and (.[0] | has(\"error\") | not)" "$T/state-cl/cloud-archived.json" >/dev/null'
check "issue-1928 AC1 the ended record holds the session's token use, each figure and the model null with the reason" 'jq -e ".ended | map(select(.key == \"CW-30\"))[0].usage | .input == null and .output == null and .cache_read == null and .cache_write == null and .model == null and (.why | test(\"no tokens\"))" "$T/state-cl/cloud-archived.json" >/dev/null'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1621 a later pass with nothing pushed sends nothing and records no push" '[ ! -e "$T/cloud-sent" ] && jq -e ".ended[0] | has(\"pushed_at\") | not" "$T/state-cl/cloud-archived.json" >/dev/null && ! echo "$out" | grep -q "CW-30: .*after desk read it finished"'
git -C "$T/cw30" commit -q --allow-empty -m two; git -C "$T/cw30" push -q origin feat/CW-30; CW30_NEW=$(git -C "$T/cw30" rev-parse HEAD)
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1621 AC4 a session that pushes after it is finished is recorded, and said" 'jq -e --arg h "$CW30_NEW" ".ended | map(select(.key == \"CW-30\")) | .[0].pushed_head == \$h and .[0].pushed_at != null" "$T/state-cl/cloud-archived.json" >/dev/null && echo "$out" | grep -qF "CW-30: cloud session https://claude.ai/code/session_cw30 pushed feat/CW-30 to ${CW30_NEW:0:7} after desk read it finished" && [ ! -e "$T/cloud-sent" ]'
: > "$T/cloud-send-fail"
q add CW-31; q set CW-31 state=done location=cloud branch=feat/CW-31 result.pr=71 "merged_at=$CW_MERGED" \
  'cloud={"session":"session_cw31","url":"https://claude.ai/code/session_cw31","started":"2026-11-20T09:00:00Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1965 AC1 a merged ticket's session is sent nothing even where a send would fail, so no end fails" '[ ! -e "$T/cloud-sent" ] && jq -e ".ended | map(select(.key == \"CW-31\")) | .[0].via == \"none\" and (.[0] | has(\"error\") | not)" "$T/state-cl/cloud-archived.json" >/dev/null && ! echo "$out" | grep -qF "CW-31: cloud session https://claude.ai/code/session_cw31 could not be ended"'
rm -f "$T/cloud-send-fail"
# issue-1743: a session recorded abandoned stays watched after its fix try's new writer starts. A move of
# its branch that is the new writer's is not reported; one that is not the writer's is, for needs-you.
# A new cloud session's move is its own unless it says its leased push was refused; a local worker's is
# its own only where its worktree made every commit the branch gained.
git clone -q "$T/origin.git" "$T/cw32"; git -C "$T/cw32" checkout -q -b feat/CW-32; git -C "$T/cw32" commit -q --allow-empty -m start; git -C "$T/cw32" push -q origin feat/CW-32
git clone -q "$T/origin.git" "$T/cw33"; git -C "$T/cw33" checkout -q -b feat/CW-33; git -C "$T/cw33" commit -q --allow-empty -m start; git -C "$T/cw33" push -q origin feat/CW-33
CW32_H0=$(git -C "$T/cw32" rev-parse HEAD); CW33_H0=$(git -C "$T/cw33" rev-parse HEAD)
q add CW-32; q set CW-32 state=done branch=feat/CW-32; q add CW-33; q set CW-33 state=done branch=feat/CW-33
W_START=$(node -e 'console.log(new Date(Date.now() - 3600e3).toISOString())')
node -e 'const fs = require("fs"); const [file, h32, h33, wt, at] = process.argv.slice(1); const f = JSON.parse(fs.readFileSync(file, "utf8"));
  f.ended = [...(f.ended ?? []),
    { key: "CW-32", session: "session_cw32", url: "https://claude.ai/code/session_cw32", branch: "feat/CW-32", head: h32, at: "2026-11-28T10:00:00Z", via: "abandoned", claim: "w-cccccccccccc", writer: { kind: "cloud", session: "session_new32", pr: 72, started: at } },
    { key: "CW-33", session: "session_cw33", url: "https://claude.ai/code/session_cw33", branch: "feat/CW-33", head: h33, at: "2026-11-28T10:00:00Z", via: "abandoned", writer: { kind: "local", worktree: wt, started: at } }];
  fs.writeFileSync(file, JSON.stringify(f))' "$T/state-cl/cloud-archived.json" "$CW32_H0" "$CW33_H0" "$T/cw33" "$W_START"
# CW-34's local writer took over with no late push, and its PR has merged: its session, still the
# ticket's, is ended as any done one is, and the end replaces the watch.
q add CW-34; q set CW-34 state=done location=cloud branch=feat/CW-34 result.pr=74 "merged_at=$CW_MERGED" \
  'cloud={"session":"session_cw34","url":"https://claude.ai/code/session_cw34","started":"2026-11-20T09:00:00Z","abandoned_at":"2026-11-28T10:00:00Z"}'
node -e 'const fs = require("fs"); const [file, at] = process.argv.slice(1); const f = JSON.parse(fs.readFileSync(file, "utf8"));
  f.ended = [...(f.ended ?? []), { key: "CW-34", session: "session_cw34", url: "https://claude.ai/code/session_cw34", branch: "feat/CW-34", head: "h34", at: "2026-11-28T10:00:00Z", via: "abandoned", writer: { kind: "local", worktree: "/nonexistent", started: at } }];
  fs.writeFileSync(file, JSON.stringify(f))' "$T/state-cl/cloud-archived.json" "$W_START"
# Each branch moves: CW-32's by a push its new cloud session has not yet claimed, CW-33's by its local writer's own commit.
git -C "$T/cw32" commit -q --allow-empty -m mine; git -C "$T/cw32" push -q origin feat/CW-32; CW32_H1=$(git -C "$T/cw32" rev-parse HEAD)
git -C "$T/cw33" commit -q --allow-empty -m mine; git -C "$T/cw33" push -q origin feat/CW-33; CW33_H1=$(git -C "$T/cw33" rev-parse HEAD)
rm -f "$T/cloud-comments.json" "$T/cloud-sent"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 a move the new cloud session has not yet claimed is held as unclaimed, not reported" '! echo "$out" | grep -qF "CW-32: cloud session https://claude.ai/code/session_cw32 pushed" && jq -e --arg h "$CW32_H1" "(.ended | map(select(.key == \"CW-32\"))[0] | (has(\"pushed_at\") | not) and .unclaimed.head == \$h and .head != \$h)" "$T/state-cl/cloud-archived.json" >/dev/null && grep -qx "pr view 72 --repo acme/widgets --json comments" "$T/gh-calls"'
check "issue-1743 a local writer's own push is not reported, and the watch moves to it" '! echo "$out" | grep -qF "CW-33: cloud session https://claude.ai/code/session_cw33 pushed" && jq -e --arg h "$CW33_H1" "(.ended | map(select(.key == \"CW-33\"))[0] | (has(\"pushed_at\") | not) and .head == \$h)" "$T/state-cl/cloud-archived.json" >/dev/null'
check "issue-1743 a merged ticket's session on watch with no push is ended, sent nothing, and its end replaces the watch" '! grep -q "^session_cw34|" "$T/cloud-sent" 2>/dev/null && jq -e "(.ended | map(select(.key == \"CW-34\"))[0] | .via == \"none\" and .writer == null)" "$T/state-cl/cloud-archived.json" >/dev/null'
# The new cloud session claims its push: the watch moves to it.
node -e 'console.log(JSON.stringify({ comments: [{ author: { login: "cw-bot" }, body: "desk:pushed " + process.argv[1] + " w-0123456789ab", createdAt: new Date().toISOString() }] }))' "$CW32_H1" > "$T/cloud-comments.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 a move the new cloud session claims is its own: not reported, and the watch moves to it" '! echo "$out" | grep -qF "CW-32: cloud session https://claude.ai/code/session_cw32 pushed" && jq -e --arg h "$CW32_H1" "(.ended | map(select(.key == \"CW-32\"))[0] | (has(\"pushed_at\") | not) and .head == \$h and .unclaimed == null)" "$T/state-cl/cloud-archived.json" >/dev/null'
# Each abandoned session then pushes on top of its writer's last push, which no refused lease marks.
git -C "$T/cw32" commit -q --allow-empty -m late; git -C "$T/cw32" push -q origin feat/CW-32; CW32_H2=$(git -C "$T/cw32" rev-parse HEAD)
git clone -q -b feat/CW-33 "$T/origin.git" "$T/cw33-old"; git -C "$T/cw33-old" commit -q --allow-empty -m late; git -C "$T/cw33-old" push -q origin feat/CW-33; CW33_H2=$(git -C "$T/cw33-old" rev-parse HEAD)
# #1778: CW-32's abandoned session had been told to claim its pushes itself, and claims its late one, then
# says a lease was refused: both lines name its own id, posted after it was given up on, so neither counts.
node -e 'const now = new Date().toISOString(); console.log(JSON.stringify({ comments: [{ author: { login: "cw-bot" }, body: "desk:pushed " + process.argv[1] + " w-0123456789ab", createdAt: now },
  { author: { login: "cw-bot" }, body: "desk:pushed " + process.argv[2] + " w-cccccccccccc", createdAt: now }, { author: { login: "cw-bot" }, body: "desk:lease-refused " + process.argv[2] + " w-cccccccccccc", createdAt: now }] }))' "$CW32_H1" "$CW32_H2" > "$T/cloud-comments.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 a move no writer made or claimed (#1778: the abandoned session's own claim and refusal are no writer's) is held for its grace, not reported at once" '! echo "$out" | grep -qE "CW-3[23]: cloud session https://claude.ai/code/session_cw3[23] pushed" && jq -e --arg a "$CW32_H2" --arg b "$CW33_H2" "(.ended | map(select(.key == \"CW-32\"))[0] | .unclaimed.head == \$a) and (.ended | map(select(.key == \"CW-33\"))[0] | .unclaimed.head == \$b)" "$T/state-cl/cloud-archived.json" >/dev/null'
# Still unclaimed past the grace: each is the abandoned session's push.
node -e 'const fs = require("fs"); const file = process.argv[1]; const f = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const e of f.ended) if (e.key === "CW-32" || e.key === "CW-33") e.unclaimed.at = new Date(Date.now() - 3600e3).toISOString();
  fs.writeFileSync(file, JSON.stringify(f))' "$T/state-cl/cloud-archived.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1743 a move the new cloud session never claims is reported as the abandoned session's push and recorded for needs-you" 'echo "$out" | grep -qF "CW-32: cloud session https://claude.ai/code/session_cw32 pushed feat/CW-32 to ${CW32_H2:0:7} after desk recorded it abandoned at 2026-11-28T10:00:00Z, while its new writer worked the PR: needs-you asks you to archive it" && jq -e --arg h "$CW32_H2" "(.ended | map(select(.key == \"CW-32\"))[0] | .pushed_head == \$h and .pushed_at != null)" "$T/state-cl/cloud-archived.json" >/dev/null'
check "issue-1743 a push the local writer did not make is reported as the abandoned session's and recorded for needs-you" 'echo "$out" | grep -qF "CW-33: cloud session https://claude.ai/code/session_cw33 pushed feat/CW-33 to ${CW33_H2:0:7} after desk recorded it abandoned" && jq -e --arg h "$CW33_H2" "(.ended | map(select(.key == \"CW-33\"))[0] | .pushed_head == \$h and .pushed_at != null)" "$T/state-cl/cloud-archived.json" >/dev/null'
q set CW-34 merged_at=null; rm -rf "$T/cw32" "$T/cw33" "$T/cw33-old"; rm -f "$T/cloud-comments.json"
# Both are taken off the finished list for what follows: recorded archived, as the person's done would.
q set CW-30 merged_at=null; q set CW-31 merged_at=null; rm -f "$T/cloud-sent" "$T/cloud-sent-msg"; rm -rf "$T/cw30"
echo "$CW_ARCH" | jq -c '.sessions = ((.sessions // []) + ["session_01Vy49H7Z4T3CSgAhSxsuhqj", "session_cw31"] | unique)' > "$T/state-cl/cloud-archived.json"
git -C "$T/repo" remote remove origin; rm -rf "$T/cw8" "$T/origin.git"
# AC5: whatever §5 says, a commit authored as anyone but the repo's author parks the ticket, naming it.
rm -f "$T/cloud-prompt"; cloud_ticket CW-7
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1569 AC5 with attribution allowed, the prompt still names the author, and no attribution rule" 'grep -qF "Author every commit as \`t <t@example.com>\`" "$T/cloud-prompt" && ! grep -q "No AI attribution" "$T/cloud-prompt"'
node -e 'const s = Date.parse(JSON.parse(process.argv[1])); console.log(JSON.stringify([{ number: 62, title: "feat(w): CW-7 save", url: "u", headRefName: "claude/cw-7-abc", createdAt: new Date(s + 600e3).toISOString() }]))' "$(field CW-7 cloud.started)" > "$T/cloud-prs.json"
printf '%s\n' '{"body":"Done.","commits":[{"oid":"1234567abc","messageHeadline":"feat: CW-7 save","messageBody":"","authors":[{"name":"claude[bot]","email":"bot@users.noreply.github.com"}]}],"comments":[]}' > "$T/cloud-view.json"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1569 AC5 a cloud PR with a commit by another author parks the ticket, naming the commit and its author" '[ "$(field CW-7 state)" = "\"parked\"" ] && [ "$(field CW-7 result)" = null ] && field CW-7 park.question | grep -qF "commit 1234567 authored as claude[bot] <bot@users.noreply.github.com>, not t <t@example.com>"'
rm -f "$T/cloud-view.json" "$T/cloud-prs.json"
# #1581: the repo's subscription is login b, not the pass's own ~/.claude: the cloud session starts on b,
# as a local worker would, and the spawn line and the ticket's cloud record name it.
mkdir -p "$HOME/.claude-logins/b"; cp "$HOME/.claude.json" "$HOME/.claude-logins/b/.claude.json"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `unused` |\n| `claude` | `b` | `~/.claude-logins/b` | `default` |\n' > "$T/subs-cl.md"
cloud_ticket CW-12; rm -f "$T/cloud-login"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-cl.md" node "$B/pass.mjs" 2>&1)
check "#1581 AC1 AC4 a cloud ticket starts under the repo's subscription's folder, not the pass's login" '[ "$(cat "$T/cloud-login" 2>/dev/null)" = "$HOME/.claude-logins/b" ] && [ "$(field CW-12 state)" = "\"running\"" ]'
check "#1581 AC2 the spawn line names the account, and the ticket keeps it for desk-q" 'echo "$out" | grep -qE "CW-12 in a cloud session on b@example\.com \(login b\) on #[0-9]+ Claude[^:]*: https://claude\.ai/code/" && [ "$(field CW-12 cloud.login.email)" = "\"b@example.com\"" ]'
# issue-1553: its retry follow-up goes from the login the session started on, which owns it.
q set CW-12 "cloud=$(node -e 'const c = JSON.parse(process.argv[1]); c.started = new Date(Date.now() - 6 * 3600e3).toISOString(); console.log(JSON.stringify(c))' "$(field CW-12 cloud)")"
node -e 'const h = 3600e3, n = Date.now(), i = (t) => new Date(t).toISOString(); console.log(JSON.stringify({ key: "CW-12", at: i(n - 6 * h), starts: i(n - 6 * h), ships: i(n - 3 * h), could_run_to: i(n - 2 * h), model: 2 }))' > "$T/state-cl/eta.jsonl"
rm -f "$T/cloud-sent" "$T/cloud-send-login"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-cl.md" node "$B/pass.mjs" 2>&1)
check "issue-1553 a cloud session's retry follow-up is sent on the login it started on" '[ "$(field CW-12 cloud.retried_at)" != null ] && [ "$(cat "$T/cloud-send-login" 2>/dev/null)" = "$HOME/.claude-logins/b" ]'
rm -f "$T/cloud-sent" "$T/cloud-send-login" "$T/state-cl/eta.jsonl"
q set CW-12 state=done
# DS-1724: b, the default, is at its limit and c is a row an older desk stored as `fallback`. Desk never
# moves work to a second Claude login, so no cloud session starts on c, and the pass says once that c is
# no longer a fallback.
mkdir -p "$HOME/.claude-logins/c" "$T/usage-fb"; cp "$HOME/.claude.json" "$HOME/.claude-logins/c/.claude.json"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `unused` |\n| `claude` | `b` | `~/.claude-logins/b` | `default` |\n| `claude` | `c` | `~/.claude-logins/c` | `fallback` |\n' > "$T/subs-fb.md"
node -e 'const r = Math.round(Date.now() / 1000); console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: {
  five_hour: { utilization: 1, resetsAt: r + 3600 }, seven_day: { utilization: 0.1, resetsAt: r + 86400 } } } }))' > "$T/usage-fb/probe.b.log"
cloud_ticket CW-40; rm -f "$T/cloud-login"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1724 no cloud session starts on a retired fallback login" '[ "$(cat "$T/cloud-login" 2>/dev/null)" != "$HOME/.claude-logins/c" ] && ! echo "$out" | grep -qE "fallback login c|login=c \(fallback\)"'
check "DS-1724 the pass says c is no longer a fallback" 'echo "$out" | grep -qF "login: c is no longer a fallback: desk never moves work to a second Claude login"'
q set CW-40 state=done
# The subscription moved from b to c: b, at its limit, is no longer the login new work starts on.
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `unused` |\n| `claude` | `b` | `~/.claude-logins/b` | `unused` |\n| `claude` | `c` | `~/.claude-logins/c` | `default` |\n' > "$T/subs-fb.md"
# issue-1965 AC2: CW-41's session started on b, now at its limit while new work runs on c. Its fix try is
# not sent there, nor moved to a new writer on c: it stays queued for that session until b's limit lifts.
# AC3: CW-42's session is on c, where new work runs: its try is sent, and the line names that login. Its
# id is the one the stub CLI answers a send for.
cw4x_fix(){ printf 'fix={"try":1,"of":2,"pr":%s,"kind":"checks","what":"red: Lint","head":"x","checks":[{"name":"Lint","runId":"7"}]}' "$1"; }
cw4x_cloud(){ printf 'cloud={"session":"%s","url":"https://claude.ai/code/session_cw%s","pr_at":"2026-11-20T10:00:00Z","login":{"name":"%s","email":"%s@example.com","config_dir":"%s"}}' "$3" "$1" "$2" "$2" "$HOME/.claude-logins/$2"; }
cloud_ticket CW-41; q set CW-41 result.pr=81 "$(cw4x_fix 81)" "$(cw4x_cloud 41 b session_cw41)"
cloud_ticket CW-42; q set CW-42 result.pr=82 "$(cw4x_fix 82)" "$(cw4x_cloud 42 c session_01Vy49H7Z4T3CSgAhSxsuhqj)"
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-send-login" "$T/cloud-prompt"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "issue-1965 AC2 AC4 a fix try for a session whose login is over its limit doesn't go to that session" '! grep -q "^session_cw41|" "$T/cloud-sent" 2>/dev/null && [ "$(wc -l < "$T/cloud-sent")" -eq 1 ] && [ "$(field CW-41 state)" = "\"triaged\"" ] && [ "$(field CW-41 cloud.abandoned_at)" = null ] && [ "$(field CW-41 fix.try)" = 1 ]'
check "DS-1838 AC1 the pass line says why, and that the try waits for that session's login" 'echo "$out" | grep -F "CW-41: its fix try 1 of 2 on PR #81 was not sent to its cloud session https://claude.ai/code/session_cw41, since its login b is " | grep -qF "It stays queued for that session until the limit lifts" && ! jq -e ".pending | map(.session) | index(\"session_cw41\") != null" "$T/state-cl/cloud-archived.json" >/dev/null 2>&1'
check "issue-1965 AC3 a fix try sent to a session names the login it went on" 'grep -q "^session_01Vy49H7Z4T3CSgAhSxsuhqj|" "$T/cloud-sent" && [ "$(cat "$T/cloud-send-login")" = "$HOME/.claude-logins/c" ] && echo "$out" | grep -qF "CW-42: fix try 1 of 2 on PR #82 sent to its cloud session https://claude.ai/code/session_cw42 on login c (c@example.com)"'
q set CW-41 state=done; q set CW-42 state=done; rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-send-login"
# CW-44's session is one an older desk started on b as a `fallback`, and b is under its limit:
# its try is sent to it, on b, not given to a new writer on c.
b_usage(){ node -e 'const r = Math.round(Date.now() / 1000); console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: {
  five_hour: { utilization: +process.argv[1], resetsAt: r + 3600 }, seven_day: { utilization: 0.1, resetsAt: r + 86400 } } } }))' "$1" > "$T/usage-fb/probe.b.log"; }
# b's log, as a login new work has left keeps it: last written seven hours ago.
b_old(){ node -e 'const t = Date.now() / 1000 - 7 * 3600; require("fs").utimesSync(process.argv[1], t, t)' "$T/usage-fb/probe.b.log"; }
cloud_ticket CW-44; q set CW-44 result.pr=84 "$(cw4x_fix 84)" "$(cw4x_cloud 44 b session_01Vy49H7Z4T3CSgAhSxsuhqj)"
q set CW-44 "cloud=$(field CW-44 cloud | jq -c '.login.fallback = true')"
b_usage 1; b_old
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 a full reading over six hours old, its reset ahead, still keeps a fix try from its session" '[ ! -e "$T/cloud-sent" ] && [ "$(field CW-44 state)" = "\"triaged\"" ] && echo "$out" | grep -F "CW-44: its fix try 1 of 2 on PR #84 was not sent" | grep -qF "It stays queued for that session until the limit lifts"'
b_usage 0.1
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC2 a fix try for a session on a retired fallback login is sent to it, on that login" '[ "$(cat "$T/cloud-send-login" 2>/dev/null)" = "$HOME/.claude-logins/b" ] && [ "$(field CW-44 cloud.abandoned_at)" = null ] && echo "$out" | grep -qF "CW-44: fix try 1 of 2 on PR #84 sent to its cloud session https://claude.ai/code/session_cw44 on login b (b@example.com)"'
q set CW-44 state=done; b_usage 1; rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-send-login"
# CW-43's fix try went to its session on b, which has been quiet past the window a sent fix is
# given while b is at its limit. It waits for b's reset: it is not recorded abandoned for a new writer on c.
cloud_ticket CW-43
cw43_cloud=$(node -e 'console.log(JSON.stringify({ session: "session_cw43", url: "https://claude.ai/code/session_cw43", pr_at: "2026-11-20T10:00:00Z",
  login: { name: "b", email: "b@example.com", config_dir: process.argv[1] },
  fix: { try: 1, of: 2, pr: 83, kind: "checks", what: "red: Lint", head: "x", sent_at: new Date(Date.now() - 3 * 3600e3).toISOString() } }))' "$HOME/.claude-logins/b")
q set CW-43 state=running stage=cloud result.pr=83 "cloud=$cw43_cloud"
echo '{"number":83,"state":"OPEN","headRefOid":"x","headRefName":"feat/CW-43","title":"feat: CW-43","url":"u","createdAt":"2026-11-20T10:00:00Z","comments":[]}' > "$T/cloud-fixpr.json"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 a quiet session at its login's limit waits for that reset, not for a new writer" '[ "$(field CW-43 state)" = "\"running\"" ] && [ "$(field CW-43 cloud.abandoned_at)" = null ] && echo "$out" | grep -F "CW-43: its fix try 1 of 2 out to cloud session" | grep -F "but its login b is " | grep -qF "so it waits for that reset rather than going to a new writer"'
check "DS-1838 AC1 the reset it waits for is kept on the try" '[ "$(field CW-43 cloud.fix.held_until | tr -d "\"" | cut -c1-2)" = 20 ]'
# b's limit has lifted. The window a sent fix is given runs from that reset, not from the send, so the
# first pass after it does not hand the try to a new writer on c; a full window on from the reset does.
cw43_held(){ q set CW-43 "cloud=$(field CW-43 cloud | jq -c --argjson ago "$1" '.fix.held_until = (now - $ago | todate)')"; }
b_usage 0.1; cw43_held 600
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 the first pass after that reset still waits on the session: its window runs from the reset" '[ "$(field CW-43 state)" = "\"running\"" ] && [ "$(field CW-43 cloud.abandoned_at)" = null ] && [ "$(field CW-43 cloud.fix.try)" = 1 ] && echo "$out" | grep -F "CW-43: its fix try 1 of 2 is out to cloud session" | grep -qF "its window runs from there"'
cw43_held 10800
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 quiet for a full window after the reset, it is counted gone" '[ "$(field CW-43 cloud.abandoned_at)" != null ] && echo "$out" | grep -F "CW-43: its fix try 1 of 2 out to cloud session" | grep -qF "since its login'"'"'s limit lifted"'
q set CW-43 state=done; rm -f "$T/cloud-fixpr.json"
rm -rf "$HOME/.claude-logins/b" "$HOME/.claude-logins/c" "$T/usage-fb"
# #1564: a cloud session takes none of the batch's local slots, only one of §3b "Cloud sessions at once".
# The whole pass, so its loop goes on past a local ticket with no slot to the cloud one behind it.
export DESK_QUEUE="$T/queue-cs.json"
rm -f "$T/cloud-prompt" "$T/cloud-prs.json"
q init cs; q set-batch concurrency=1
q add LS-1; q set LS-1 state=running branch=fix/LS-1 session_id=live-1
q add LS-2; q set LS-2 state=triaged branch=fix/LS-2
cloud_ticket CS-1
out=$(node "$B/pass.mjs" 2>&1)
check "#1564 AC5 with the local slots full, a ready cloud ticket still starts in a cloud session" '[ "$(field CS-1 state)" = "\"running\"" ] && [ "$(field CS-1 cloud.session)" = "\"session_01Vy49H7Z4T3CSgAhSxsuhqj\"" ]'
check "#1564 AC1 and the local ticket ahead of it still waits for the one local slot" '[ "$(field LS-2 state)" = "\"triaged\"" ] && [ ! -e "$T/wt/LS-2" ]'
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Cloud sessions at once | `4` | `1` |\n'; } > "$T/config-cs.md"
cloud_ticket CS-2; rm -f "$T/cloud-prompt"
out=$(DESK_CONFIG="$T/config-cs.md" node "$B/pass.mjs" 2>&1)
check "#1564 AC5 at the cloud limit a ready cloud ticket does not start, and the pass names the limit" \
  '[ "$(field CS-2 state)" = "\"triaged\"" ] && [ ! -e "$T/cloud-prompt" ] && echo "$out" | grep -qF "CS-2: waits for a cloud session (1 of 1 running"'
check "DS-2115 AC1 the full batch's metrics line lists the cloud ticket with the local one as refused a slot" \
  'tail -n 1 "$T/state-cl/passes.jsonl" | jq -e ".held_by == {\"LS-2\":\"slots\",\"CS-2\":\"slots\"} and .slots_full == {scope: \"batch\", stuck: [], waits: [\"LS-2\",\"CS-2\"]}" >/dev/null'
# A sibling batch whose queue does not read may be running cloud sessions the count cannot see.
cp "$X1Q" "$T/x1q.bak"; echo 'not json' > "$X1Q"
out=$(node "$B/pass.mjs" 2>&1)
cp "$T/x1q.bak" "$X1Q"
check "#1564 AC2 a sibling batch whose queue does not read holds cloud starts under the limit, and the pass says why" \
  '[ "$(field CS-2 state)" = "\"triaged\"" ] && [ ! -e "$T/cloud-prompt" ] && echo "$out" | grep -qF "cloud sessions: none starts this pass, a sibling batch" && echo "$out" | grep -qF "queue does not read ("'
# issue-1587 AC2: with the cloud full (CS-1 at the limit of 1) and a local slot free, the cloud-able CS-2
# is counted in the local demand, so the slot shows free under a sibling batch's shared cap too: the
# pass records local_free_at, and the next pass starts CS-2 on that slot.
q set LS-2 state=done; q set-batch concurrency=2 local_free_at=null
out=$(DESK_CONFIG="$T/config-cs.md" node "$B/pass.mjs" 2>&1)
check "issue-1587 AC2 a local slot the cloud-able ticket could take stays free a pass, with a sibling batch: local_free_at is recorded" \
  '[ "$(field CS-2 state)" = "\"triaged\"" ] && [ "$(bfield local_free_at)" != null ]'
out=$(DESK_CONFIG="$T/config-cs.md" node "$B/pass.mjs" 2>&1)
check "issue-1587 AC2 and the next pass starts it on that local slot" \
  '[ "$(field CS-2 state)" = "\"running\"" ] && [ "$(field CS-2 start_place.where)" = "\"local\"" ] && [ ! -e "$T/cloud-prompt" ]'
q set CS-1 state=done; q set LS-1 state=done session_id=null; q set LS-2 state=done; q set CS-2 state=done
# issue-1689 AC1: with a cloud session free, a cloud-able ticket pinned to this computer still starts
# here, and the pin stays.
cloud_ticket CS-3; q set CS-3 cloud_ok=true location=local; rm -f "$T/cloud-prompt"
out=$(DESK_CONFIG="$T/config-cs.md" node "$B/pass.mjs" 2>&1)
check "issue-1689 AC1 a pin to local overrides runs: cloud: it starts on this computer, and stays pinned" \
  '[ "$(field CS-3 state)" = "\"running\"" ] && [ "$(field CS-3 start_place.where)" = "\"local\"" ] && [ "$(field CS-3 location)" = "\"local\"" ] && [ ! -e "$T/cloud-prompt" ]'
q set CS-3 state=done
# issue-1570: a cloud PR its session marked unfinished keeps the ticket running on its session. Once CI
# on its head finishes the session is sent the results; after 2 follow-ups with no push it parks.
cl_view(){ node -e 'const [title, body, status, conclusion] = process.argv.slice(1); console.log(JSON.stringify({ title, body, headRefOid: "aaaaaaa111", author: { login: "me" }, comments: [],
  commits: [{ oid: "aaaaaaa111", committedDate: new Date(Date.now() - 600e3).toISOString(), messageHeadline: "feat: save", messageBody: "", authors: [{ name: "t", email: "t@example.com" }] }],
  statusCheckRollup: [{ __typename: "CheckRun", name: "Lint", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "CheckRun", name: "Tests", status, conclusion: conclusion || null }] }))' "$@" > "$T/cloud-view.json"; }
cl_pr(){ node -e 'const [k, n, title] = process.argv.slice(1); const s = Date.parse(process.argv[4]); console.log(JSON.stringify([{ number: +n, title, url: "u", headRefName: `claude/${k.toLowerCase()}-abc`, createdAt: new Date(s + 600e3).toISOString() }]))' "$1" "$2" "$3" "$(field "$1" cloud.started | tr -d '"')" > "$T/cloud-prs.json"; }
cl_quiet(){ q set "$1" "cloud=$(field "$1" cloud | jq -c '.unfinished.sent_at = (now - 7200 | todate)')"; }
cloud_ticket CW-13
out=$(node "$B/pass.mjs" 2>&1)
cl_pr CW-13 67 "WIP: feat(w): CW-13 save"
cl_view "WIP: feat(w): CW-13 save" "Placeholder selectors.\n\n## What is left\n- the real selectors" IN_PROGRESS
rm -f "$T/cloud-sent" "$T/cloud-sent-msg"
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC1 AC4 a cloud PR marked unfinished is not recorded done: running at stage cloud, waiting on its session" '[ "$(field CW-13 state)" = "\"running\"" ] && [ "$(field CW-13 stage)" = "\"cloud\"" ] && [ "$(field CW-13 result)" = null ] && [ "$(field CW-13 cloud.pr_at)" = null ] && [ "$(field CW-13 cloud.unfinished.pr)" = 67 ] && echo "$out" | grep -qF "CW-13: cloud PR #67 unfinished (WIP), waiting on its session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj"'
check "issue-1570 AC2 while CI runs on its head the session is sent nothing" '[ ! -e "$T/cloud-sent" ]'
cl_view "WIP: feat(w): CW-13 save" "Placeholder selectors." COMPLETED FAILURE
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC2 AC4 once CI on its head finishes, the session is sent a follow-up with the check results" '[ "$(cat "$T/cloud-sent" 2>/dev/null)" = "session_01Vy49H7Z4T3CSgAhSxsuhqj|--model|opus|--output-format|json" ] && grep -qF "CI on aaaaaaa has finished: Tests failure; 1 of 2 passed." "$T/cloud-sent-msg" && [ "$(field CW-13 cloud.unfinished.sent)" = 1 ] && echo "$out" | grep -qF "sent follow-up 1 of 2 with the check results" && [ "$(field CW-13 state)" = "\"running\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC2 the next pass, within the wait, sends no second follow-up" '[ "$(wc -l < "$T/cloud-sent")" -eq 1 ]'
cl_quiet CW-13; out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC2 an hour on with no push, it is sent a second" '[ "$(wc -l < "$T/cloud-sent")" -eq 2 ] && [ "$(field CW-13 cloud.unfinished.sent)" = 2 ]'
# Its follow-ups run out while its login b is at its limit and new work runs on c. It waits
# for b's reset rather than moving to this computer, and once the limit lifts its last follow-up is sent
# again, so it has the full wait on its own login.
cw13_login=$(field CW-13 cloud.login)
mkdir -p "$HOME/.claude-logins/b" "$HOME/.claude-logins/c" "$T/usage-fb"; cp "$HOME/.claude.json" "$HOME/.claude-logins/b/.claude.json"; cp "$HOME/.claude.json" "$HOME/.claude-logins/c/.claude.json"
cl_quiet CW-13; b_usage 1
q set CW-13 "cloud=$(field CW-13 cloud | jq -c --arg d "$HOME/.claude-logins/b" '.login = { name: "b", email: "b@example.com", config_dir: $d }')"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 an idle unfinished session at its login's limit waits for that reset, not moved to this computer" '[ "$(field CW-13 state)" = "\"running\"" ] && [ "$(field CW-13 location)" != "\"local\"" ] && [ "$(field CW-13 cloud.unfinished.sent)" = 2 ] && [ "$(field CW-13 cloud.unfinished.held_until)" != null ] && [ "$(wc -l < "$T/cloud-sent")" -eq 2 ] && echo "$out" | grep -F "CW-13: cloud session" | grep -F "but its login b is " | grep -qF "so it waits for that reset rather than moving to this computer"'
b_usage 0.1
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 once that limit lifts its last follow-up is sent again, and it is not moved" '[ "$(field CW-13 state)" = "\"running\"" ] && [ "$(field CW-13 location)" != "\"local\"" ] && [ "$(wc -l < "$T/cloud-sent")" -eq 3 ] && [ "$(field CW-13 cloud.unfinished.sent)" = 2 ] && [ "$(field CW-13 cloud.unfinished.held_until)" = null ] && echo "$out" | grep -qF "sent follow-up 2 of 2 with the check results"'
# The limit comes and goes within the last follow-up's wait: the pass that sees it keeps the reset, so the
# session is not moved once that wait is up.
b_usage 1
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 a limit seen within the last follow-up's wait is kept, and nothing is sent" '[ "$(field CW-13 cloud.unfinished.held_until)" != null ] && [ "$(wc -l < "$T/cloud-sent")" -eq 3 ]'
# New work has left b, so its log ages past six hours and then goes: neither reads as the limit lifted
# while the reset is ahead, so the session is sent nothing and is not moved.
cw13_waits='[ "$(field CW-13 state)" = "\"running\"" ] && [ "$(field CW-13 location)" != "\"local\"" ] && [ "$(field CW-13 cloud.unfinished.held_until)" != null ] && [ "$(field CW-13 cloud.unfinished.sent)" = 2 ] && [ "$(wc -l < "$T/cloud-sent")" -eq 3 ] && echo "$out" | grep -F "CW-13: cloud session" | grep -qF "so it waits for that reset rather than moving to this computer"'
cl_quiet CW-13; b_old
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 a full reading over six hours old, its reset ahead, still holds an unfinished session" "$cw13_waits"
rm -f "$T/usage-fb/probe.b.log"
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 and with no reading left, the reset kept on its record holds it" "$cw13_waits"
b_usage 0.1; cl_quiet CW-13
out=$(env -u CLAUDE_CONFIG_DIR DESK_SUBSCRIPTIONS="$T/subs-fb.md" DESK_USAGE_DIR="$T/usage-fb" node "$B/pass.mjs" 2>&1)
check "DS-1838 AC1 lifted before that hour was up, its last follow-up is still sent again, and it is not moved" '[ "$(field CW-13 state)" = "\"running\"" ] && [ "$(field CW-13 location)" != "\"local\"" ] && [ "$(wc -l < "$T/cloud-sent")" -eq 4 ] && [ "$(field CW-13 cloud.unfinished.held_until)" = null ]'
q set CW-13 "cloud=$(field CW-13 cloud | jq -c --argjson l "$cw13_login" '.login = $l')"
head -2 "$T/cloud-sent" > "$T/cloud-sent.2"; mv "$T/cloud-sent.2" "$T/cloud-sent"
rm -rf "$HOME/.claude-logins/b" "$HOME/.claude-logins/c" "$T/usage-fb"
cl_quiet CW-13; rm -f "$T/cloud-prompt"; out=$(node "$B/pass.mjs" 2>&1)
# issue-1689 AC3: after its follow-ups run out it is moved to this computer, pinned local, rather than
# parked or started in another cloud session, and a local worker goes on from the PR's branch.
check "issue-1689 AC3 after 2 idle follow-ups it is moved local, pinned, on the PR's branch, naming the session" '[ "$(field CW-13 state)" != "\"parked\"" ] && [ "$(field CW-13 location)" = "\"local\"" ] && [ "$(field CW-13 park)" = null ] && echo "$out" | grep -qF "cloud session https://claude.ai/code/session_01Vy49H7Z4T3CSgAhSxsuhqj" && echo "$out" | grep -qF "left PR #67 unfinished (WIP)" && echo "$out" | grep -qF "after 2 follow-ups, so it was moved to this computer: pinned local" && [ "$(field CW-13 branch)" = "\"claude/cw-13-abc\"" ] && [ "$(field CW-13 cloud.unfinished)" = null ] && [ "$(field CW-13 cloud.pr_at)" != null ] && [ "$(wc -l < "$T/cloud-sent")" -eq 2 ] && [ "$(field CW-13 start_place.where)" = "\"local\"" ] && [ ! -e "$T/cloud-prompt" ]'
rm -f "$T/cloud-prompt"; out=$(node "$B/pass.mjs" 2>&1)
check "issue-1689 AC3 no pass starts another cloud session for it: a local worker runs it, still pinned" '[ ! -e "$T/cloud-prompt" ] && [ "$(field CW-13 location)" = "\"local\"" ] && [ "$(field CW-13 start_place.where)" = "\"local\"" ]'
q set CW-13 state=done
# Once its session finishes the PR (WIP and what is left taken out), the ticket is recorded done.
cloud_ticket CW-14
out=$(node "$B/pass.mjs" 2>&1)
cl_pr CW-14 68 "feat(w): CW-14 save"
cl_view "feat(w): CW-14 save" "I could not finish the a11y run." IN_PROGRESS
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC1 the prompt's step 5 wording keeps it running too" '[ "$(field CW-14 state)" = "\"running\"" ] && echo "$out" | grep -qF "CW-14: cloud PR #68 unfinished (could not finish)"'
cl_view "feat(w): CW-14 save" "Saves the widget.\n\n### Testing\nbash tests/run.sh" COMPLETED SUCCESS
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1570 AC4 once the PR reads finished it is recorded done, its unfinished record dropped" '[ "$(field CW-14 state)" = "\"done\"" ] && [ "$(field CW-14 result.pr)" = 68 ] && [ "$(field CW-14 cloud.unfinished)" = null ] && [ "$(field CW-14 cloud.pr_at)" != null ]'
check "issue-1556 AC1 it keeps the PR and who opened it, whose verdict then counts on that PR" '[ "$(field CW-14 cloud.pr)" = 68 ] && [ "$(field CW-14 cloud.opener)" = "\"me\"" ] && [ "$(field CW-14 cloud.head)" = "\"aaaaaaa111\"" ]'
rm -f "$T/cloud-sent" "$T/cloud-sent-msg" "$T/cloud-view.json" "$T/cloud-prs.json"

# ---- Local starts overlap, but a cloud session can't be taken back once started: it waits for the local
# start ahead of it, whose preflight may yet meet the usage limit. The first batch's preflight passes, which
# shows its second ticket does go to the cloud. The second batch's is refused a few seconds in. X-1's batch
# goes first: its running X-9 leaves this pass one local slot, and with that taken the loop waits anyway.
rm "$X1Q"
cat > "$T/desk/bin/spawn-worker.sh" <<'EOF'
if [ "$3" = preflight ]; then
  sleep 3
  [ "$1" = CL-3 ] && { echo "[preflight] CL-3"; echo "[preflight] cost=0.01 turns=1"; echo "[preflight] usage-limit: the account is at its usage limit (You've hit your weekly limit)"; exit 1; }
  echo "[preflight] pass"; exit 0
fi
echo "[spawn] ticket=$1"
EOF
cloud_behind(){ export DESK_QUEUE="$T/queue-$1.json"; q init "$1"; q set-batch concurrency=2
  cloud_ticket "$2"; q set "$2" location=local; cloud_ticket "$3"; rm -f "$T/cloud-prompt"; out=$(node "$B/pass.mjs" 2>&1); }
cloud_behind cb CL-1 CL-2
check "DS-2052 AC3 a cloud ticket behind a local start goes to the cloud once that start's preflight passes" \
  '[ "$(field CL-1 state)$(field CL-2 state)" = "\"running\"\"running\"" ] && [ "$(field CL-2 cloud.session)" != null ] && [ -e "$T/cloud-prompt" ]'
cloud_behind cr CL-3 CL-4
check "DS-2052 AC3 with that preflight refused at the usage limit, no cloud session starts and both tickets stay ready" \
  '[ ! -e "$T/cloud-prompt" ] && [ "$(field CL-3 state)$(field CL-4 state)" = "\"triaged\"\"triaged\"" ] && [ "$(field CL-4 cloud)" = null ] && echo "$out" | grep -q "CL-3: its preflight was refused at"'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
