#!/usr/bin/env bash
# suite: pass: fixes (ready PRs red or in conflict to a fix worker; base red; pacing; draft review findings)
# layer: L3
# budget: 420 DS-1425 (est. 754 CPU s p90 × 58 of 125 pass.mjs runs)
# pass.mjs sending a PR back to a fix worker, its first part (tests/test_pass_fixes_drafts.sh has the
# rest): a ready PR red after the driver's reruns or with no driver to rerun it, in conflict, red on a
# Review gate or a PR-title gate; the driver's reruns recorded; a check red on the base held as base
# red, and a red main's repair; usage pacing and its probe; a draft whose review at its head found a P0
# or P1; a base that renumbers a migration. Runs the real pass.mjs, queue.mjs, harvest.mjs,
# batch-state.mjs, briefing.mjs and ticket-facts.mjs with stub claude, gh, desk-jira, upload-images,
# setup-worktree and spawn-worker (tests/pass_setup.sh, through tests/pass_fixes_setup.sh). Scratch
# HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_fixes_setup.sh
. "$(dirname "$0")/pass_fixes_setup.sh"

# ---- DS-278: a ready PR red after the driver's reruns, or in conflict, goes back to a fix worker twice
# The fake gh answers each PR from $T/fx/<n>.json. The driver's rerun record is written as the driver
# writes it: one line per check per rerun, in <state>/merge-driver/reruns-<n>-<head>.
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
if (a[0] === 'pr' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/' + a[2] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else process.exit(1);
EOF
chmod +x "$T/stub/gh"
config_f
# The rerun records below are the merge driver's, so a driver runs here: the grant covers it, §3 ci-rerun
# lets it rerun, and it holds its lock (this shell's pid). Without one, a try goes at once (issue-1747).
# §4 Required checks names the checks F-1 goes red on, so a second try on Lint is a fix try, not the
# config question an unlisted check a try did not clear goes to (DS-1777).
sed -e 's/^| `autopilot-workers` .*$/&\n| `ci-rerun` | Re-run CI | `yes` | `yes` |\n| `autopilot-merge` | Merge driver | `yes` | `yes` |\n| `pr-merge-green` | Merge green PRs | `yes` | `yes` |/' \
  -e 's/^| Required checks | .*$/| Required checks | `tests`, `Backend tests`, `Lint` |/' "$T/config-f.md" > "$T/config-fd.md"
export DESK_CONFIG="$T/config-fd.md" DESK_QUEUE="$T/queue-f.json" DESK_AUTOPILOT_STATE="$T/state-f"
mkdir -p "$T/state-f/logs" "$T/state-f/merge-driver" "$T/state-f/merge-driver.lock.d" "$T/fx"; echo $$ > "$T/state-f/merge-driver.lock.d/pid"
reran(){ printf '%s\n' "${@:3}" "${@:3}" > "$T/state-f/merge-driver/reruns-$1-$2"; }   # reran <n> <head> <check>...: two reruns each
q init f; q set-batch concurrency=5
for k in 1 2 3 4 5 6 7; do q add "F-$k"; q set "F-$k" state=done lane=A "branch=fix/F-$k"; done
# F-6 and F-7 conflict too. A person has commented on F-6, under §3 pr-conflict-reviewed (unset, so
# no); only the user's own handle and a bot have on F-7, so pr-conflict-unreviewed (yes) is read.
q set F-6 result.pr=705; fx 705 "$H1" CONFLICTING tests:SUCCESS
q set F-7 result.pr=706; fx 706 "$H1" CONFLICTING tests:SUCCESS
withComments(){ node -e 'const [f, ...logins] = process.argv.slice(1); const v = JSON.parse(require("fs").readFileSync(f, "utf8")); v.comments = logins.map((login) => ({ author: { login }, body: "x" })); require("fs").writeFileSync(f, JSON.stringify(v))' "$@"; }
withComments "$T/fx/705.json" reviewer; withComments "$T/fx/706.json" Me "vercel[bot]"
q set F-1 result.pr=697; fx 697 "$H1" MERGEABLE tests:SUCCESS "Backend tests:FAILURE:901" Lint:FAILURE:902; reran 697 "$H1" "Backend tests" Lint
q set F-2 result.pr=704; fx 704 "$H1" CONFLICTING tests:SUCCESS
q set F-3 result.pr=696; fx 696 "$H1" MERGEABLE tests:SUCCESS "Flows image missing:FAILURE:903"
q set F-4 result.pr=698; fx 698 "$H1" MERGEABLE tests:SUCCESS "Flows image missing:FAILURE:903" Lint:FAILURE:904; reran 698 "$H1" "Flows image missing" Lint
q set F-5 result.pr=699; fx 699 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:905; printf 'Lint\n' > "$T/state-f/merge-driver/reruns-699-$H1"
# #1341: an ask recorded for the person whose tickets are all merged or done waits on nothing: each pass drops it.
q add F-8; q set F-8 state=done lane=A branch=fix/F-8 result.pr=690 merged_at=2026-11-20T10:00:00Z
printf '{"state":"MERGED","isDraft":false,"mergedAt":"2026-11-20T10:00:00Z"}\n' > "$T/fx/689.json" # PR #689, which no ticket of the queue records
mkdir -p "$T/state-f"; node --input-type=module -e 'const { addPutOff, putOffEntry } = await import(process.argv[1]); addPutOff(putOffEntry({ ticket: "ask:8", cause: "ask", question: "ask:8 ask" }), process.argv[2]);' "$B/not-now.mjs" "$T/state-f"
printf '%s\n' '{"next":9,"asks":[{"id":8,"text":"F-9 was parked on \"which copy?\" when the pass recorded it done on its PR #689 for a fix try (red on \"tests\"), which cleared the park: answer it here if it still stands","at":"2026-11-20T09:00:00Z"},{"id":6,"text":"Merge PR #12 now, or hold it?","at":"2026-11-20T09:00:00Z","options":["merge","hold"],"recommended":"hold","apply_by":"2026-11-20T17:00:00Z"},{"id":7,"text":"Upgrade the plan?","at":"2026-11-20T09:00:00Z","options":["upgrade","stay"],"recommended":"upgrade","never_default":"a money call"},{"id":4,"text":"config drift: the GitHub repo row","at":"2026-11-20T09:00:00Z","settles":"drift","rows":["§0 \"GitHub repo\""]},{"id":5,"text":"config drift: Test sign-in","at":"2026-11-20T09:00:00Z","settles":"drift","rows":["§0 \"GitHub repo\"","§4 \"Test sign-in\""]},{"id":1,"text":"admit F-8 once the person says admit","at":"2026-11-20T09:00:00Z","until":["F-8"]},{"id":2,"text":"admit F-8 and X-9 once the person says admit","at":"2026-11-20T09:00:00Z","until":["F-8","X-9"]},{"id":3,"text":"run the backfill once F-8 merges","at":"2026-11-20T09:00:00Z"}]}' > "$T/state-f/asks.json"
: > "$T/spawns"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 AC2 red after the driver's two reruns: requeued once for a fix worker, try 1" \
  '[ "$(field F-1 state)" = "\"triaged\"" ] && [ "$(field F-1 fix.try)" = 1 ] && [ "$(field F-1 fix_tries | jq length)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: F-1 requeued for PR #697 — red: Backend tests, Lint"'
check "#1341 the pass drops an ask whose every ticket is merged, saying so" 'echo "$out" | grep -qF "needs-you: ask 1 dropped, as every ticket it names (F-8) is merged or done: \"admit F-8 once the person says admit\"" && [ "$(jq -c "[.asks[].id] | map(select(. < 4))" "$T/state-f/asks.json")" = "[2,3]" ]'
check "#1341 and keeps a wait on a ticket it does not know, and a step owed after F-8 merges that waits on nothing" '! echo "$out" | grep -q "needs-you: ask [23] dropped"'
check "DS-1999 AC2 the pass closes a kept park question whose PR merged, its ticket no longer in the queue and the reconcile rows unset" 'echo "$out" | grep -qF "ask:8: closed, as everything it waited on (#689) has merged: \"F-9 was parked" && ! jq -e ".asks[] | select(.id == 8)" "$T/state-f/asks.json" >/dev/null'
check "DS-1999 AC6 and lifts its not-now with it" 'echo "$out" | grep -qF "ask:8: its not-now \"ask:8 ask\" lifted with it"'
check "#1361 a config-drift ask whose rows the config now has is dropped, and one naming a row still missing stays" 'echo "$out" | grep -qF "needs-you: ask 4 dropped, as the config now has the rows it named (§0 \"GitHub repo\")" && [ "$(jq -c "[.asks[].id | select(. >= 4 and . < 6)]" "$T/state-f/asks.json")" = "[5]" ]'
check "#1366 a choice nobody answered by its deadline takes its recommendation, recorded as chosen by default" 'echo "$out" | grep -qF "needs-you: ask 6 applied hold by default, as nobody chose by 2026-11-20T17:00:00Z" && [ "$(jq -r ".answered[] | select(.id == 6) | \"\(.chose) \(.by)\"" "$T/state-f/asks.json")" = "hold default" ]'
check "#1366 and as a taken decision the check-in digest lists, saying how to reverse it" 'jq -e "select(.ticket == \"ask:6\" and .chose == \"hold\" and .source == \"default\" and (.question | test(\"To reverse it, override it here with merge: the session that asked reads the override\")))" "$T/state-f/decisions.jsonl" >/dev/null'
check "#1366 one that must never default stays open" 'jq -e ".asks[] | select(.id == 7)" "$T/state-f/asks.json" >/dev/null && ! jq -e ".answered[]? | select(.id == 7)" "$T/state-f/asks.json" >/dev/null'
check "DS-278 AC2 a check with one rerun so far is left to the driver" '[ "$(field F-5 state)" = "\"done\"" ] && [ "$(field F-5 fix)" = null ]'
check "DS-278 AC3 a DIRTY PR is requeued once for the conflict" '[ "$(field F-2 state)" = "\"triaged\"" ] && [ "$(field F-2 fix.kind)" = "\"conflict\"" ] && [ "$(field F-2 fix.what)" = "\"conflicts with main\"" ]'
check "DS-278 AC6 red only on a check no worker can fix: never requeued, stuck with its command" \
  '[ "$(field F-3 state)" = "\"done\"" ] && [ "$(field F-3 fix)" = null ] && [ "$(field F-3 stuck.why)" = "\"Flows image missing · build it: ensure-flows-image.sh\"" ]'
check "DS-278 AC6 and it is put to the person" 'echo "$out" | grep -q "F-3: STUCK — PR #696: Flows image missing · build it: ensure-flows-image.sh"'
check "DS-278 AC7 red on both: requeued for the fixable check only" '[ "$(field F-4 state)" = "\"triaged\"" ] && [ "$(field F-4 fix.what)" = "\"red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)\"" ] && [ "$(field F-4 fix.not_mine | jq -r ".[0].name")" = "Flows image missing" ]'
check "DS-320 AC5 a conflict a person commented on reads pr-conflict-reviewed: not requeued, put to the person" \
  '[ "$(field F-6 state)" = "\"done\"" ] && [ "$(field F-6 fix)" = null ] && echo "$out" | grep -q "F-6: CONFLICT — PR #705 is out of draft and conflicts with main, and config §3 pr-conflict-reviewed is \"no\", so no fix worker resolves it"'
check "DS-320 AC5 the user's own handle and a bot do not count as reviewed: pr-conflict-unreviewed requeues it" \
  '[ "$(field F-7 state)" = "\"triaged\"" ] && [ "$(field F-7 fix.kind)" = "\"conflict\"" ]'
# F-7 is done with: settled and green, so it takes none of the worker slots the checks below count.
q set F-7 state=done fix=null fix_tries=null; fx 706 "$H1" MERGEABLE tests:SUCCESS

# The next pass spawns the fix workers, each given the fix as its task and in its briefing.
out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 AC2 the fix worker's task is the fix try on the same PR" 'grep -q "^F-1 .*Your task is fix try 1 of 2 on PR #697" "$T/spawns"'
check "DS-278 AC2 its briefing names each failing check and its run URL" \
  'grep -qFx -e "- Backend tests (in §4 Required checks): https://github.com/acme/widgets/actions/runs/901" "$T/state-f/briefings/F-1.md" && grep -qFx -e "- Lint (in §4 Required checks): https://github.com/acme/widgets/actions/runs/902" "$T/state-f/briefings/F-1.md"'
check "DS-278 AC3 the conflict worker's briefing says it conflicts with the base" 'grep -q "it conflicts with main" "$T/state-f/briefings/F-2.md"'
check "DS-278 AC7 the briefing says the other check is not the worker's to fix" 'grep -q "^- Flows image missing is red too, and it is not yours to fix: build it: ensure-flows-image.sh" "$T/state-f/briefings/F-4.md"'
check "DS-278 AC4 a running fix worker's PR is not requeued again" '[ "$(field F-1 fix_tries | jq length)" = 1 ] && [ "$(grep -c "^F-1 " "$T/spawns")" = 1 ]'
# F-4 is done with too. Left running, each later pass reads its worker as live or killed by whether
# its log is under two minutes old, so a slow run differs from a fast one (compare_pass DS-763 AC4).
q set F-4 state=done session_id=null fix=null fix_tries=null; fx 698 "$H1" MERGEABLE tests:SUCCESS

# F-1's worker pushes a new head that is still red after its reruns: try 2. F-2's left its head where it was.
q set F-1 state=done session_id=null result.pr=697; fx 697 "$H2" MERGEABLE tests:SUCCESS Lint:FAILURE:906; reran 697 "$H2" Lint
q set F-2 state=done session_id=null result.pr=704
# F-4's worker is finished too. Left running, each later pass would read its log's age against the
# clock (two minutes fresh, else resumed), so a slow run reads it differently from a fast one.
q set F-4 state=done session_id=null result.pr=698
out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 AC2 a new head still red after its reruns gets try 2" '[ "$(field F-1 fix.try)" = 2 ] && [ "$(field F-1 fix_tries | jq length)" = 2 ] && [ "$(field F-1 fix_tries | jq -r ".[1].head")" = "$H2" ]'
check "DS-278 AC4 a try already made for this head is not made again: stuck" \
  '[ "$(field F-2 state)" = "\"done\"" ] && [ "$(field F-2 fix_tries | jq length)" = 1 ] && [ "$(field F-2 stuck.why)" = "\"still in conflict with main after 1 fix try\"" ]'
check "a finished conflict try records when its worker finished, for the merge driver's hold" '[ "$(field F-2 fix_tries | jq -r ".[0].finished")" != null ]'
q set F-1 state=done session_id=null result.pr=697; fx 697 "$H3" MERGEABLE tests:SUCCESS Lint:FAILURE:907; reran 697 "$H3" Lint
out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 AC5 after 2 fix tries it is not requeued again" '[ "$(field F-1 state)" = "\"done\"" ] && [ "$(field F-1 fix_tries | jq length)" = 2 ]'
check "DS-278 AC5 the ticket records it stuck, and it is put to the person" \
  '[ "$(field F-1 stuck.why)" = "\"still red after 2 fix tries: Lint\"" ] && echo "$out" | grep -q "F-1: STUCK — PR #697: still red after 2 fix tries: Lint"'
# The driver stops here: from now on nothing merges or reruns in batch f.
rm -rf "$T/state-f/merge-driver.lock.d"; export DESK_CONFIG="$T/config-f.md"

# ---- issue-1747: with no merge driver to rerun its checks, a red PR with a try left gets it at once.
# Its own queue, so F-5's single rerun above stays the driver's for DS-280 below.
wasnd="$DESK_CONFIG|$DESK_QUEUE|$DESK_AUTOPILOT_STATE"
export DESK_QUEUE="$T/queue-nd.json" DESK_AUTOPILOT_STATE="$T/state-nd"
mkdir -p "$T/state-nd/logs" "$T/state-nd/merge-driver"
q init nd; q set-batch concurrency=5
for k in 1 2 3; do q add "ND-$k"; q set "ND-$k" state=done lane=A "branch=fix/ND-$k"; done
q set ND-1 result.pr=720; fx 720 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:920
q set ND-2 result.pr=721; fx 721 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:921; printf 'Lint\n' > "$T/state-nd/merge-driver/reruns-721-$H1"
: > "$T/spawns"; out=$(node "$B/pass.mjs" 2>&1)
check "issue-1747 no merge driver: a red PR with no rerun and no tries gets fix try 1 at once" \
  '[ "$(field ND-1 state)" = "\"triaged\"" ] && [ "$(field ND-1 fix.try)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: ND-1 requeued for PR #720"'
check "issue-1747 no merge driver: one rerun so far does not hold the try either" \
  '[ "$(field ND-2 state)" = "\"triaged\"" ] && [ "$(field ND-2 fix.try)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: ND-2 requeued for PR #721"'
# The merge grant and §3 ci-rerun yes, but no driver holds its lock and nothing is supervised: nothing
# reruns, so the try goes at once.
export DESK_CONFIG="$T/config-fd.md"
q add ND-5; q set ND-5 state=done lane=A branch=fix/ND-5 result.pr=724; fx 724 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:924
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1747 granted and ci-rerun yes with no driver running: the try goes at once" \
  '[ ! -e "$T/state-nd/merge-driver.lock.d" ] && [ "$(jq -r ".supervised // false" "$DESK_QUEUE")" = false ] && [ "$(field ND-5 state)" = "\"triaged\"" ] && [ "$(field ND-5 fix.try)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: ND-5 requeued for PR #724"'
# The driver holds its lock under the merge grant, but §3 ci-rerun is not yes, so it reruns nothing.
sed -e 's/^| `ci-rerun` | Re-run CI | `yes` | `yes` |$/| `ci-rerun` | Re-run CI | `no` | `no` |/' "$T/config-fd.md" > "$T/config-fdn.md"
mkdir -p "$T/state-nd/merge-driver.lock.d"; echo $$ > "$T/state-nd/merge-driver.lock.d/pid"
# First the control: the same driver with ci-rerun yes leaves a red PR with no rerun yet to it.
export DESK_CONFIG="$T/config-fd.md"
q add ND-4; q set ND-4 state=done lane=A branch=fix/ND-4 result.pr=723; fx 723 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:923
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1747 control: a driver holding its lock with ci-rerun yes is left the rerun" '[ "$(field ND-4 state)" = "\"done\"" ] && [ "$(field ND-4 fix)" = null ]'
export DESK_CONFIG="$T/config-fdn.md"
q set ND-3 result.pr=722; fx 722 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:922
out=$(node "$B/pass.mjs" 2>&1)
check "issue-1747 a driver holding its lock without ci-rerun reruns nothing: the try goes at once" \
  'grep -q "^| \`ci-rerun\` | Re-run CI | \`no\` | \`no\` |$" "$DESK_CONFIG" && grep -q "^| \`autopilot-merge\` | Merge driver | \`yes\`" "$DESK_CONFIG" && [ "$(field ND-3 state)" = "\"triaged\"" ] && [ "$(field ND-3 fix.try)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: ND-3 requeued for PR #722"'
rm -rf "$T/state-nd/merge-driver.lock.d"
IFS='|' read -r DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE <<< "$wasnd"; export DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE

# ---- A Review gate failure a change on the branch may clear goes to a worker before the person. The
# fake gh also answers a job's annotations from $T/fx/notes-<job>.json; the lines are the recorded
# studia-web gate's, and desk's own review-gate.mjs's for the verdict.
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
const job = a[0] === 'api' && /check-runs\/(\d+)\/annotations(?:\?per_page=100)?$/.exec(a[1] ?? '');
if (a[0] === 'pr' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/' + a[2] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else if (job) { try { process.stdout.write(fs.readFileSync('$T/fx/notes-' + job[1] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'api' && a[1] === 'graphql' && a.some((x) => x.includes('reviewThreads'))) {
  // A PR's reviews and threads (THREADS_QUERY), from $T/fx/<n>.threads where threads500 wrote one.
  const n = (a.find((x) => /^n=[0-9]+$/.test(x)) ?? '').slice(2);
  try { process.stdout.write(fs.readFileSync('$T/fx/' + n + '.threads', 'utf8')); } catch { process.exit(1); }
}
else process.exit(1);
EOF
# §4 Clean review verdict is set, so a desk-review verdict at a PR's head is read as one (DS-1668).
sed -e 's/^| Checks workers can.t fix .*$/| State checks | `Review gate` |\n| Clean review verdict | `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0` |/' "$T/config-f.md" > "$T/config-g500.md"
was500="$DESK_CONFIG|$DESK_QUEUE|$DESK_AUTOPILOT_STATE"
export DESK_CONFIG="$T/config-g500.md" DESK_QUEUE="$T/queue-g500.json" DESK_AUTOPILOT_STATE="$T/state-g500"
mkdir -p "$T/state-g500/logs" "$T/state-g500/merge-driver"
# gate500 <n> <head> <job> <error line>...: PR #n open, out of draft, red only on Review gate, whose job gave those lines.
gate500(){
  node -e 'const [dir, n, head, job, ...lines] = process.argv.slice(1); const fs = require("fs");
    const checks = [{ __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "" },
      { __typename: "CheckRun", name: "Review gate", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: `https://github.com/acme/widgets/actions/runs/${job}/job/${job}` }];
    fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ state: "OPEN", url: `https://github.com/acme/widgets/pull/${n}`, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", headRefOid: head, statusCheckRollup: checks, commits: [{ oid: head, committedDate: "2025-10-20T09:00:00Z" }] }));
    fs.writeFileSync(`${dir}/notes-${job}.json`, JSON.stringify([{ annotation_level: "failure", message: "Process completed with exit code 1." }, ...lines.map((message) => ({ annotation_level: "failure", message }))]));' "$T/fx" "$@"
}
PKG500='Approval required — 1 protected file(s): `apps/portal/apps/web/package.json`.'
LIMIT500=$(jq -r '.["file-limit"][1].message' "$S/fixtures/review-gate-annotations.json")
STALE500="The latest desk-review verdict is at ${H1:0:9}, not the head ${H2:0:9}. Review this head."
q init g500; q set-batch concurrency=5
for k in 1 2 3; do q add "G5-$k"; q set "G5-$k" state=done lane=A "branch=fix/G5-$k"; done
q set G5-1 result.pr=950; gate500 950 "$H1" 95001 "$PKG500"
q set G5-2 result.pr=951; gate500 951 "$H2" 95002 "$LIMIT500" "$STALE500"
q set G5-3 result.pr=952; gate500 952 "$H1" 95003 "$PKG500"
q set G5-3 "fix_tries=[{\"try\":1,\"head\":\"$H1\",\"kind\":\"protected\",\"paths\":[\"apps/portal/apps/web/package.json\"]}]"
# threads500 <n> <head> [<login>]: PR #n's reviews as GitHub gives them now, read before a review try goes
# out (DS-1668): none, or with a login a clean desk-review verdict that login posted at the head.
threads500(){
  node -e 'const [dir, n, head, login] = process.argv.slice(1);
    const body = `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${head} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=1 -->\n**desk-review, round 1: clean**`;
    const reviews = login ? [{ id: `PRR_${n}`, author: { login }, authorAssociation: "OWNER", state: "COMMENTED", body, submittedAt: "2025-10-20T09:30:00Z", commit: { oid: head } }] : [];
    require("fs").writeFileSync(`${dir}/${n}.threads`, JSON.stringify({ data: { repository: { pullRequest: { headRefOid: head, reviewDecision: null, reviews: { nodes: reviews }, reviewThreads: { nodes: [] } } } } }));' "$T/fx" "$@"
}
threads500 951 "$H2"
# DS-1668: G5-4's gate ran before a clean verdict was posted at its head, so its error line is stale while
# the verdict is there: no review try goes to that head, and the red check is the person's on the next pass.
q add G5-4; q set G5-4 state=done lane=A branch=fix/G5-4 result.pr=953; gate500 953 "$H2" 95004 "$STALE500"; threads500 953 "$H2" me
: > "$T/spawns"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-500 AC1 a protected file in the gate's error goes to a protected-files try, not the person" \
  '[ "$(field G5-1 state)" = "\"triaged\"" ] && [ "$(field G5-1 fix | jq -c "[.kind, .ready, .paths]")" = "[\"protected\",true,[\"apps/portal/apps/web/package.json\"]]" ] && [ "$(field G5-1 stuck)" = null ] && echo "$out" | grep -q "protected files try 1 of 2: G5-1 requeued for PR #950" && ! echo "$out" | grep -q "G5-1: STUCK"'
check "DS-500 AC1 the try keeps the files it judged" '[ "$(field G5-1 fix_tries | jq -c ".[0].paths")" = "[\"apps/portal/apps/web/package.json\"]" ]'
check "DS-500 AC2 a stale verdict beside an approval is reviewed again at the head before any item" \
  '[ "$(field G5-2 state)" = "\"triaged\"" ] && [ "$(field G5-2 fix | jq -c "[.kind, .head, .ready]")" = "[\"rereview\",\"$H2\",true]" ] && ! echo "$out" | grep -q "G5-2: STUCK"'
check "DS-500 AC3 a file a try judged needed sends no worker: the approval goes to the person" \
  '[ "$(field G5-3 state)" = "\"done\"" ] && [ "$(field G5-3 fix_tries | jq length)" = 1 ] && echo "$out" | grep -q "G5-3: STUCK — PR #952: red on \"Review gate\", a §4 State check"'
check "DS-1668 AC1 a review try's reviews are read live first, and with no verdict at the head it goes out" 'grep -q "^api graphql .* n=951 " "$T/gh-calls"'
check "DS-1668 F1 a verdict read live at the head sends no review try and is recorded at that head" \
  '[ "$(field G5-4 state)" = "\"done\"" ] && [ "$(field G5-4 fix)" = null ] && [ "$(field G5-4 verdict_heads | jq -c .)" = "[{\"pr\":953,\"head\":\"$H2\"}]" ] && echo "$out" | grep -q "fix tries: PR #953 (G5-4) is out of draft: a review verdict is posted at its head ${H2:0:12}, read live, so no review try goes out" && ! echo "$out" | grep -q "G5-4: STUCK"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1668 F1 on the next pass, its check still red, it is put to the person and not left waiting" \
  '[ "$(field G5-4 state)" = "\"done\"" ] && [ "$(field G5-4 fix)" = null ] && [ "$(field G5-4 stuck.head)" = "\"$H2\"" ] && echo "$out" | grep -q "G5-4: STUCK — PR #953: a review verdict is posted at PR #953.s head ${H2:0:12}, and a head is reviewed once, so no review runs there again, yet its \"Review gate\" check says: The latest desk-review verdict is at ${H1:0:9}, not the head ${H2:0:9}" && ! echo "$out" | grep -q "PR #953 (G5-4) is out of draft"'
check "DS-500 AC1 its worker's task and briefing name the file and the criteria test" \
  'grep -q "^G5-1 .*Your task is protected files try 1 of 2 on PR #950" "$T/spawns" && grep -q "^- apps/portal/apps/web/package.json$" "$T/state-g500/briefings/G5-1.md" && grep -q "acceptance criteria" "$T/state-g500/briefings/G5-1.md"'
IFS='|' read -r DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE <<< "$was500"; export DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE

# ---- DS-1212: the pass's label backstop. A PR desk opened with no ticket key, red only on a PR-title gate
# that wants a key or the waiver label, gets §4 Ticketless PR label from the pass under §3 pr-edit, once per
# head; a ticketed key, or the same head again, is stuck as before.
cp "$T/stub/gh" "$T/stub/gh-before-1212"
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
const job = a[0] === 'api' && /check-runs\/(\d+)\/annotations(?:\?per_page=100)?$/.exec(a[1] ?? '');
if (a[0] === 'pr' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/' + a[2] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else if (a[0] === 'pr' && a[1] === 'edit') process.exit(0);
else if (job) { try { process.stdout.write(fs.readFileSync('$T/fx/notes-' + job[1] + '.json', 'utf8')); } catch { process.exit(1); } }
else process.exit(1);
EOF
node -e 'const fs = require("fs"); const [from, to] = process.argv.slice(1); fs.writeFileSync(to, fs.readFileSync(from, "utf8").replace(/^\| Checks workers can.t fix .*$/m, "| State checks | `PR title` |").replace(/^(\| `autopilot-workers` .*)$/m, "$1\n| `pr-edit` | Edit PRs | `yes` | `yes` |") + "\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `T-[0-9]+` |\n| Ticketless PR label | `no-jira` |\n")' "$T/config-f.md" "$T/config-wl.md"
was1212="$DESK_CONFIG|$DESK_QUEUE|$DESK_AUTOPILOT_STATE"
export DESK_CONFIG="$T/config-wl.md" DESK_QUEUE="$T/queue-wl.json" DESK_AUTOPILOT_STATE="$T/state-wl"
mkdir -p "$T/state-wl/logs" "$T/state-wl/merge-driver"
# titlegate <n> <head> <job>: PR #n open, out of draft, red only on PR title, whose job says no key was found.
titlegate(){
  node -e 'const [dir, n, head, job] = process.argv.slice(1); const fs = require("fs");
    const checks = [{ __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "" },
      { __typename: "CheckRun", name: "PR title", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: `https://github.com/acme/widgets/actions/runs/${job}/job/${job}` }];
    fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ state: "OPEN", url: `https://github.com/acme/widgets/pull/${n}`, isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", headRefOid: head, statusCheckRollup: checks, commits: [{ oid: head, committedDate: "2025-10-20T09:00:00Z" }] }));
    fs.writeFileSync(`${dir}/notes-${job}.json`, JSON.stringify([{ annotation_level: "failure", message: "No Jira key found. Add one, or apply the no-jira label" }]));' "$T/fx" "$@"
}
RKW="base-red-main-20261201090000"
q init wl; q set-batch concurrency=5
q add "$RKW"; q set "$RKW" state=done lane=A "branch=fix/$RKW" result.pr=960; titlegate 960 "$H1" 96001
q add T-77; q set T-77 state=done lane=A branch=fix/T-77 result.pr=961; titlegate 961 "$H1" 96101
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1212 AC2 a ticketless repair red on a title gate wanting a key gets the waiver label from the pass, under §3 pr-edit" \
  'grep -qx "pr edit 960 --repo acme/widgets --add-label no-jira" "$T/gh-calls" && [ "$(field "$RKW" waiver_label | jq -c "[.pr, .head, .label]")" = "[960,\"$H1\",\"no-jira\"]" ] && echo "$out" | grep -qF "$RKW: PR #960 was red on \"PR title\" for want of a ticket key: added §4 Ticketless PR label no-jira under §3 pr-edit" && ! echo "$out" | grep -q "$RKW: STUCK"'
check "DS-1212 AC2 a ticketed key gets no label and is stuck naming the cause, as before" \
  '! grep -q "pr edit 961" "$T/gh-calls" && echo "$out" | grep -qF "T-77: STUCK — PR #961: red on \"PR title\", a PR-title gate wanting a ticket key or a waiver label"'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1212 AC2 still red at the same head, the label is not added again: it is stuck naming the cause" \
  '! grep -q "pr edit" "$T/gh-calls" && echo "$out" | grep -qF "$RKW: STUCK — PR #960: red on \"PR title\", a PR-title gate wanting a ticket key or a waiver label, with §4 Ticketless PR label no-jira"'
IFS='|' read -r DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE <<< "$was1212"; export DESK_CONFIG DESK_QUEUE DESK_AUTOPILOT_STATE
cp "$T/stub/gh-before-1212" "$T/stub/gh"

# ---- DS-280: the pass records the driver's reruns and its last, when the PR last changed, and when each
# row entered its group. F-5's PR is red on Lint after one rerun with its fix tries spent; nothing merges
# or reruns here, so it needs you (with a try left, the try would go at once: issue-1747).
q set F-5 "fix_tries=[{\"try\":1,\"head\":\"$H2\",\"kind\":\"red\"},{\"try\":2,\"head\":\"$H3\",\"kind\":\"red\"}]"
out=$(node "$B/pass.mjs" 2>&1)
printf '1761650000\n' > "$T/state-f/merge-driver/cooldown-699"
F5_CHANGED=$(field F-5 pr_status.changed_at); F5_GROUP=$(field F-5 group)
out=$(node "$B/pass.mjs" 2>&1)
check "DS-280 AC1 the reruns the driver tried at this head, per check, and when it last reran one" \
  '[ "$(field F-5 pr_status | jq -c "[.reruns, .rerun_at]")" = "[{\"Lint\":1},\"2025-10-28T11:13:20.000Z\"]" ]'
check "DS-280 AC4 and AC5 each row's group is recorded with the pass that found it there" '[ "$(field F-5 group.g)" = "\"needs\"" ] && [ "$(field F-1 group.g)" = "\"needs\"" ]'
check "DS-280 AC7 with its head and checks unchanged, the last change and the group's start are kept" \
  '[ "$F5_CHANGED" != null ] && [ "$(field F-5 pr_status.changed_at)" = "$F5_CHANGED" ] && [ "$(field F-5 group)" = "$F5_GROUP" ]'
fx 699 "$H1" MERGEABLE tests:SUCCESS Lint:SUCCESS
out=$(node "$B/pass.mjs" 2>&1)
check "DS-280 AC7 a check result that changed moves the last change, and the group's start stays" \
  '[ "$(field F-5 pr_status.changed_at)" != "$F5_CHANGED" ] && [ "$(field F-5 pr_status.changed_at)" = "$(field F-5 pr_status.at)" ] && [ "$(field F-5 group)" = "$F5_GROUP" ]'
check "DS-421 the PR's head commit time is recorded, the head's and not an earlier commit's" '[ "$(field F-5 pr_status.head_at)" = "\"2025-10-20T09:00:00Z\"" ]'

# ---- DS-446: with the failure-class lever on, a red check is read against the base before a fix try
# is spent on it, each fix try records its class first, and one waiting on a blocker is not spawned.
# api <endpoint> <output>: what the fake gh prints for `gh api <endpoint>`, its --jq already applied.
api(){ node -e 'const [f, k, v] = process.argv.slice(1); let m = {}; try { m = JSON.parse(require("fs").readFileSync(f, "utf8")); } catch {} m[k] = v; require("fs").writeFileSync(f, JSON.stringify(m))' "$T/fx/api.json" "$@"; }
runs(){ api "repos/acme/widgets/commits/$1/check-runs?check_name=$2&filter=latest&per_page=100" "$3"; }
# stands <head> <base tip> <merge base>: where a head stands, as the compare's body gives it (the pass
# reads it with -i, read-cache.mjs condGet, so the fake gh prints it after a 200's head).
stands(){ api "repos/acme/widgets/compare/main...$1" "{\"base_commit\":{\"sha\":\"$2\"},\"merge_base_commit\":{\"sha\":\"$3\"}}"; }
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
let api = {};
try { api = JSON.parse(fs.readFileSync('$T/fx/api.json', 'utf8')); } catch {}
if (a[0] === 'pr' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/' + a[2] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else if (a[0] === 'api' && a[1] in api) console.log(a.includes('-i') ? 'HTTP/2.0 200 OK\r\n\r\n' + api[a[1]] : api[a[1]]);
else if (a[0] === 'run' && a[1] === 'view') { try { process.stdout.write(fs.readFileSync('$T/fx/run-' + a[2] + '-' + a[a.indexOf('--json') + 1] + '.json', 'utf8')); } catch { process.exit(1); } }
else if (a[0] === 'run' && a[1] === 'rerun') process.exit(0);
else if (a[0] === 'pr' && a[1] === 'update-branch') process.exit(0);
else process.exit(1);
EOF
{ cat "$T/config-f.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `failure-class` |\n'; } > "$T/config-fl.md"
export DESK_QUEUE="$T/queue-fb.json" DESK_AUTOPILOT_STATE="$T/state-fb"; mkdir -p "$T/state-fb/logs" "$T/state-fb/merge-driver"
fbran(){ printf '%s\n%s\n' "$3" "$3" > "$T/state-fb/merge-driver/reruns-$1-$2"; }
MB=4444444444444444444444444444444444444444; MB2=6666666666666666666666666666666666666666; MT=5555555555555555555555555555555555555555
H4=7777777777777777777777777777777777777777
stands "$H1" "$MT" "$MB"; stands "$H4" "$MT" "$MB"
stands "$H2" "$MT" "$MB2"; stands "$H3" "$MT" "$MB2"
runs "$MB" Lint '{"status":"completed","conclusion":"failure"}'; runs "$MB2" Lint ''
q init fb; q set-batch concurrency=5
# FB-4, with no levers set: red on Lint, which passed at its merge base MB4 but whose latest run
# on the base since, at MB5, failed: the base went red after the PR branched. Held as base red, no worker.
MB4=1111111111111111111111111111111111111111; MB5=2222222222222222222222222222222222222222
stands "$H4" "$MT" "$MB4"
api "repos/acme/widgets/compare/$MB4...main?per_page=100" "$MB5"$'\t'"$MB4"
runs "$MB4" Lint '{"status":"completed","conclusion":"success"}'; runs "$MB5" Lint '{"status":"completed","conclusion":"failure"}'
q add FB-4; q set FB-4 state=done lane=A branch=fix/FB-4 result.pr=813; fx 813 "$H4" MERGEABLE tests:SUCCESS Lint:FAILURE:914; fbran 813 "$H4" Lint
# FB-8: since its merge base MB8 the base gained one merge commit, MC8, of a branch commit BR8 whose own
# PR's run of Lint failed. MC8 has no run of Lint yet. BR8 is not the base's commit, so its run is not
# read as the base's, though the compare lists it last (its date is later): the base's tip is the
# commit no other names as a parent, its latest state is MB8's pass, and the fix try proceeds.
H8=8181818181818181818181818181818181818181; MB8=8282828282828282828282828282828282828282; BR8=8383838383838383838383838383838383838383; MC8=8484848484848484848484848484848484848484
stands "$H8" "$MC8" "$MB8"
api "repos/acme/widgets/compare/$MB8...main?per_page=100" "$MC8"$'\t'"$MB8,$BR8"$'\n'"$BR8"$'\t'"$MB8"
runs "$MB8" Lint '{"status":"completed","conclusion":"success"}'; runs "$BR8" Lint '{"status":"completed","conclusion":"failure"}'; runs "$MC8" Lint ''
q add FB-8; q set FB-8 state=done lane=A branch=fix/FB-8 result.pr=818; fx 818 "$H8" MERGEABLE tests:SUCCESS Lint:FAILURE:918; fbran 818 "$H8" Lint
# FB-11, with the lever off: red on Lint, green on the base (FB-8's base), held behind a blocker.
H11=1212121212121212121212121212121212121212
stands "$H11" "$MC8" "$MB8"
q add FB-11; q set FB-11 state=done lane=A branch=fix/FB-11 result.pr=821 held_by=X-9; fx 821 "$H11" MERGEABLE tests:SUCCESS Lint:FAILURE:921; fbran 821 "$H11" Lint
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-633 AC2 AC3 with the lever off, a try classed dependency wait still spawns, recorded with its class" \
  '[ "$(field FB-11 state)" = "\"triaged\"" ] && [ "$(field FB-11 fix | jq -c "[.class, (.class_rule | length > 0)]")" = "[\"dependency wait\",true]" ] && [ "$(field FB-11 fix_tries | jq -r ".[0].class")" = "dependency wait" ]'
check "DS-614 a merged branch's own commit is not read as the base: its red run holds nothing" \
  '[ "$(field FB-8 state)" = "\"triaged\"" ] && [ "$(field FB-8 fix.what)" = "\"red: Lint\"" ] && [ "$(field FB-8 base_red)" = null ]'
check "DS-614 AC4 with no levers set, a check red on the base's latest run since the merge base is held as base red, and no fix worker" \
  '[ "$(field FB-4 state)" = "\"done\"" ] && [ "$(field FB-4 fix)" = null ] && [ "$(field FB-4 fix_tries)" = null ] && [ "$(field FB-4 base_red | jq -c "[.class, .head, .merge_base, .checks, .latest]")" = "[\"base red\",\"$H4\",\"$MB4\",[\"Lint\"],[\"Lint\"]]" ] && ! grep -q "^FB-4" "$T/spawns"'
check "DS-614 AC4 and the item says so" 'echo "$out" | grep -qF "FB-4: BASE RED — PR #813: base red: Lint is red on main'"'"'s latest run of that job since the merge base 111111111111, so no fix try is spent on it"'
# DS-850: main as the merge driver records it red (base-red.mjs), after desk merged #801 and #802.
redrec(){ printf '%s\n' '{"branch":"main","sha":"'"$MB5"'","checks":[{"name":"Lint","sha":"'"$MB5"'","url":"https://github.com/acme/widgets/actions/runs/77"}],"merges":[{"pr":802,"ticket":"FB-0","sha":null,"at":null},{"pr":801,"ticket":null,"sha":null,"at":null}],"repair_key":"base-red-main","since":"'"$1"'","at":"'"$1"'"}' > "$T/state-fb/base-red.json"; }
isoago(){ node -e 'console.log(new Date(Date.now() - Number(process.argv[1]) * 1000).toISOString())' "$1"; }
# A record the driver last wrote two hours ago was left by a driver that stopped: it says nothing now.
redrec "$(isoago 7200)"
out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 a red base record no driver has rewritten for two hours is not reported, and no repair is admitted" \
  '! echo "$out" | grep -q "^RED BASE:" && [ "$(field base-red-main state)" = null ]'
redrec "$(isoago 60)"
out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "DS-850 AC2 a red main is one line for the batch, naming the check, its run and the last merges, in place of each PR's BASE RED line" \
  '! echo "$out" | grep -q "FB-4: BASE RED" && echo "$red" | grep -qF "main is red: \"Lint\" (run https://github.com/acme/widgets/actions/runs/77) failed" && echo "$red" | grep -qF "The last merges desk made: #802 (FB-0), #801." && echo "$red" | grep -qF "It holds #813 (FB-4)."'
check "DS-850 AC5 with no grant for a base worker, no repair is started, and the line says no ticket in the batch owns it, apart from WAITING ON YOU" \
  'echo "$red" | grep -qF "The repair is a change on main that no ticket in the batch owns, so it is not one of your own steps" && [ "$(field base-red-main state)" = null ] && ! printf "%s\n" "$out" | sed -n "/^WAITING ON YOU:/,\$p" | grep -q "main is red"'
# With the grant, the repair waits on main's current head: its run still going, or passed since the
# recorded failure, admits none. mainhead <check run>: what main's head HM has of Lint.
HM=2323232323232323232323232323232323232323
api "repos/acme/widgets/commits/main" '{"sha":"'"$HM"'","parents":[{"sha":"'"$MB5"'"}]}'
mainhead(){ api "repos/acme/widgets/commits/$HM/check-runs?filter=latest&per_page=100" '{"total_count":1,"check_runs":[{"name":"Lint",'"$1"',"details_url":null}]}'; }
mainhead '"status":"in_progress","conclusion":null'
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-1952 AC4 main's head has no completed run yet: no repair is admitted, and the pass logs that it waits" \
  '[ "$(field base-red-main state)" = null ] && printf "%s\n" "$out" | grep -A1 "^RED BASE:" | grep -qF "No repair ticket is admitted yet: main'"'"'s head ${HM:0:12} has no run of \"Lint\" that passed or failed yet, so desk waits for one"'
mainhead '"status":"completed","conclusion":"success"'
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-1952 AC2 AC5 an old failure followed by a newer pass on main's head admits no repair" \
  '[ "$(field base-red-main state)" = null ] && ! echo "$out" | grep -q "base-red-main port=" && [ "$(jq -r .base_red.repair "$DESK_QUEUE")" = "base-red-main waiting" ]'
mainhead '"status":"completed","conclusion":"failure"'
# An earlier red spell's repair left a finished log under the same key: it must not keep this one from starting.
mkdir -p "$T/state-fb/logs"; printf 'AUTOPILOT_DONE: pr=700 jira=none\n' > "$T/state-fb/logs/base-red-main.log"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 AC3 with the grant, one repair ticket is started, its ticket naming the failing run and the last merges, an earlier spell's log moved aside" \
  '{ [ -e "$T/state-fb/logs/base-red-main.log.round1.gz" ] || [ -e "$T/state-fb/logs/base-red-main.log.round1" ]; } && [ "$(field base-red-main state)" = "\"running\"" ] && [ "$(echo "$out" | grep -o "base-red-main port=" | wc -l | tr -d " ")" = 1 ] && grep -qF "run https://github.com/acme/widgets/actions/runs/77" "$T/state-fb/tickets/base-red-main.md" && grep -qF "PR #802 (FB-0)" "$T/state-fb/tickets/base-red-main.md"'
q set base-red-main session_id=live-1
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 AC4 with the repair running, no second one starts, and (DS-903 AC2) the same red spell sends no second notice" \
  '[ "$(field base-red-main state)" = "\"running\"" ] && ! echo "$out" | grep -q "base-red-main port=" && ! echo "$out" | grep -q "^RED BASE:" && [ "$(jq -r .base_red.check "$DESK_QUEUE")" = Lint ]'
# A second repair, for one that stalled, waits on main's head the same way.
q set base-red-main state=failed session_id=null; mainhead '"status":"in_progress","conclusion":null'
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-1952 AC4 main's head still going: no second repair is admitted for a stalled one" \
  '[ "$(jq "[.tickets | keys[] | select(startswith(\"base-red-main\"))] | length" "$DESK_QUEUE")" = 1 ] && echo "$out" | grep -qF "No repair ticket is admitted yet: base-red-main is failed, and main'"'"'s head ${HM:0:12} has no run of \"Lint\""'
mainhead '"status":"completed","conclusion":"failure"'
# This spell's repair, its PR closed unmerged and archived: done with, so the key is admitted again. Its
# reopening marker names an earlier PR (700), so owes #901 nothing.
q set base-red-main state=done session_id=null result.pr=901 'pr_status={"pr":901,"state":"CLOSED"}' reopening=700
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
[ "$(field base-red-main state)" = "\"running\"" ] || out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 AC3 a repair archived with its PR closed unmerged, a reopening marker left from an earlier PR, does not stop the base being repaired" \
  '[ "$(field base-red-main state)" = "\"running\"" ] && echo "$out" | grep -q "base-red-main port="'
# The repair merged in an earlier red spell and is still in the live queue, kept there by the follow-on
# step it owes: the base red again is a new spell under a key of its own, so its
# repair is admitted and started, and the earlier row is left as it is, its step and all.
q set base-red-main state=done session_id=null result.pr=900 merged_at="$(isoago 7200)" 'follow_on=[{"step":"check main is green","row":null}]'
redrec "$(isoago 60)"; jq '.repair_key = "base-red-main-20261121090000"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 AC3 a repair merged in an earlier red spell does not stop the next spell's repair, and keeps its own row and steps" \
  '[ "$(field base-red-main-20261121090000 state)" = "\"running\"" ] && echo "$out" | grep -q "base-red-main-20261121090000 port=" && [ "$(field base-red-main state)" = "\"done\"" ] && [ "$(field base-red-main merged_at)" != null ] && [ "$(field base-red-main follow_on | jq -r ".[0].step")" = "check main is green" ]'
q set base-red-main-20261121090000 state=done session_id=null; q drop base-red-main-20261121090000
# DS-1223: this spell's own repair merged (merge commit M0) with main still red. A failed run from before
# its merge waits; one on a commit holding it admits a repair keyed from its merge time; past two repairs
# merged in a day, no third starts and the person is asked once.
keyat(){ node -e 'console.log("base-red-main-" + new Date(process.argv[1]).toISOString().replace(/\D/g, "").slice(0, 14))' "$1"; }
M0=9090909090909090909090909090909090909090; M1=9191919191919191919191919191919191919191
K0=base-red-main-20261201000000; AT0=$(isoago 3600); K1=$(keyat "$AT0")
# The earlier spell's repair above merged more than a day ago here, so the cap counts only these.
q set base-red-main merged_at="$(isoago 90000)"
q add "$K0" Bug A; q set "$K0" state=done branch="fix/$K0" result.pr=950 merged_at="$AT0" "pr_status={\"pr\":950,\"state\":\"MERGED\",\"merge_commit\":\"$M0\"}" 'red_sig=["Lint||evidence.test.ts"]'
redrec "$(isoago 60)"; jq --arg k "$K0" '.repair_key = $k | .since = "2026-12-01T00:00:00Z" | .checks[0].url = null | .checks[0].files = ["evidence.test.ts"] | .checks[0].jobs = [] | .checks[0].lines = ["FAIL src/evidence.test.ts > fixture evidence is current"]' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
api "repos/acme/widgets/compare/$M0...$MB5" behind
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "DS-1223 AC2 a merged repair, main's newest failed run from before its merge: no repair is admitted, and the line says it waits for a run that includes it" \
  '[ "$(field "$K1" state)" = null ] && echo "$red" | grep -qF "Repair ticket $K0 (PR #950) merged at $AT0" && echo "$red" | grep -qF "waiting for a run that includes the repair"'
api "repos/acme/widgets/compare/$M0...$MB5" ahead
# The same spell as the pass before, so its line is said again only because the repair it is on changed.
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "DS-1223 AC1 a merged repair, main's newest failed run on a commit holding its merge: a repair with a new key is admitted, and the batch line names it" \
  '[ "$(field "$K1" state)" = "\"running\"" ] && echo "$out" | grep -q "$K1 port=" && echo "$red" | grep -qF "Repair ticket $K1 is admitted to start as a slot frees, after $K0 merged with main still red on a run that includes it" && grep -qF "An earlier repair of this red, $K0 (PR #950)" "$T/state-fb/tickets/$K1.md" && [ "$(field "$K0" state)" = "\"done\"" ]'
AT1=$(isoago 600)
q set "$K1" state=done session_id=null result.pr=951 merged_at="$AT1" "pr_status={\"pr\":951,\"state\":\"MERGED\",\"merge_commit\":\"$M1\"}"
api "repos/acme/widgets/compare/$M1...$MB5" ahead
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
out2=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-1223 AC3 two repairs merged within the day and main still red: no third is admitted, and needs-you holds one item naming the failing check and both repairs" \
  '[ "$(field "$(keyat "$AT1")" state)" = null ] && [ "$(jq --arg a "$K0 (PR #950), $K1 (PR #951)" "[.asks[] | select(.text | contains(\$a) and contains(\"still red on \\\"Lint\\\"\"))] | length" "$T/state-fb/asks.json")" = 1 ] && [ "$(field "$K1" cap_asked)" != null ] && printf "%s\n" "$out2" | sed -n "/^WAITING ON YOU:/,\$p" | grep -qF "main: RED BASE REPAIR — 2 repairs of main merged within 24 hours ($K0 (PR #950), $K1 (PR #951))"'
# DS-1518: the repair admitted keeps the failure it repairs, and the ask says what is blocked, the failing
# suite and line, both repairs' PRs, what to do and what desk does meanwhile.
ask=$(jq -r '[.asks[] | select(.text | contains("still red on"))][0].text' "$T/state-fb/asks.json")
check "DS-1518 AC1 the repair the pass admitted keeps its failure's signature" \
  '[ "$(field "$K1" red_sig | jq -c .)" = "[\"Lint||evidence.test.ts\"]" ]'
check "DS-1518 AC2 the cap's needs-you item names what is blocked, the failing suite and line, both repairs' PRs, a recommendation and what desk does meanwhile" \
  'has(){ printf "%s\n" "$ask" | grep -qF "$1"; }; has "blocked: every merge into main" && has "suite \"evidence.test.ts\", at \"FAIL src/evidence.test.ts > fixture evidence is current\"" && has "Recommended: read why PR #950 and PR #951 did not hold" && has "Meanwhile desk holds every PR into main, starts a repair for any different failure, and takes this item off once main reads green"'
# DS-1518 (review): a new failing run in the same red changes the ask's text (its FAIL line here), and the
# newest repair's mark is gone, as on a row archived before it could take it: the ask is found again by
# its repairs, so needs-you still holds one cap item.
q set "$K1" cap_asked=null cap_spell=null
ARC1="${DESK_QUEUE%.json}.archive.json"
if [ -f "$ARC1" ]; then jq --arg k "$K1" 'if .tickets[$k] then .tickets[$k].cap_asked = null | .tickets[$k].cap_spell = null else . end' "$ARC1" > "$ARC1.tmp" && mv "$ARC1.tmp" "$ARC1"; fi
jq '.at = (now | todate) | .checks[0].lines = ["FAIL src/evidence.test.ts > fixture evidence is current (rerun)"]' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out3=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-1518 a new failing run in the same red, its mark gone, adds no second cap item to needs-you" \
  '[ "$(field "$K1" cap_asked)" = null ] && [ "$(jq "[.asks[] | select(.text | startswith(\"main is still red on \"))] | length" "$T/state-fb/asks.json")" = 1 ] && printf "%s\n" "$out3" | grep -qF "main: RED BASE REPAIR — 2 repairs of main merged within 24 hours"'
# Dropped and archived rows are still read for the cap, so their merges are moved past the day for the
# cases below. The pass has archived both by now (done, PR merged), where `q set` refuses them, so the
# archive is re-dated in place too.
OLD=$(isoago 90000); ARC="${DESK_QUEUE%.json}.archive.json"
q set "$K0" merged_at="$OLD"; q set "$K1" merged_at="$OLD"
if [ -f "$ARC" ]; then
  jq --arg at "$OLD" --arg k0 "$K0" --arg k1 "$K1" 'reduce ($k0, $k1) as $k (.; if .tickets[$k] then .tickets[$k].merged_at = $at else . end)' "$ARC" > "$ARC.tmp" && mv "$ARC.tmp" "$ARC"
fi
q drop "$K0"; q drop "$K1"; q set-batch base_red=null
# A red main whose run failed only at an install step is the runner's: its failed run is re-run once
# and no repair admitted, nothing more while the rerun goes, and the repair once it fails again.
sed -e 's/^| `autopilot-workers` .*$/&\n| `ci-rerun` | Re-run CI | `yes` | `yes` |/' "$T/config-f.md" > "$T/config-frr.md"
printf '%s\n' '{"jobs":[{"name":"Install","steps":[{"name":"Set up job","conclusion":"success"},{"name":"Install browsers","conclusion":"failure"}]},{"name":"Lint","steps":[{"name":"Run tests","conclusion":"failure"}]}]}' > "$T/fx/run-78-jobs.json"
redrec "$(isoago 60)"; jq '.repair_key = "base-red-main-rr" | .checks[0].url = "https://github.com/acme/widgets/actions/runs/78/job/5"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
: > "$T/gh-calls"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "a red main failing only at an install step has its failed run re-run once, and no repair is admitted" \
  '[ "$(grep -c "^run rerun 78 --repo acme/widgets --failed$" "$T/gh-calls")" = 1 ] && [ "$(field base-red-main-rr state)" = null ] && echo "$red" | grep -qF "No repair ticket is admitted yet: its failed run 78 failed at a setup step (\"Install browsers\")" && echo "$red" | grep -qF "Repair ticket base-red-main-rr is admitted if it fails again"'
printf '%s\n' '{"status":"in_progress","conclusion":""}' > "$T/fx/run-78-status,conclusion.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "while the rerun goes, it is not re-run again and no repair is admitted" \
  '[ "$(grep -c "^run rerun 78" "$T/gh-calls")" = 1 ] && [ "$(field base-red-main-rr state)" = null ]'
printf '%s\n' '{"status":"completed","conclusion":"failure"}' > "$T/fx/run-78-status,conclusion.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "red again after the rerun, the repair is admitted and started, with no second rerun" \
  '[ "$(grep -c "^run rerun 78" "$T/gh-calls")" = 1 ] && [ "$(field base-red-main-rr state)" = "\"running\"" ] && echo "$out" | grep -q "base-red-main-rr port="'
q set base-red-main-rr state=done session_id=null; q drop base-red-main-rr
# The rerun needs §3 ci-rerun alone: with no push grant it is made all the same, and only the repair is not.
cp "$T/fx/run-78-jobs.json" "$T/fx/run-82-jobs.json"
redrec "$(isoago 60)"; jq '.repair_key = "base-red-main-np" | .checks[0].url = "https://github.com/acme/widgets/actions/runs/82/job/5"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out=$(DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "DS-1554 AC2 with no push grant, a red main failing only at an install step is still re-run once" \
  '[ "$(grep -c "^run rerun 82 --repo acme/widgets --failed$" "$T/gh-calls")" = 1 ] && [ "$(field base-red-main-np state)" = null ] && echo "$red" | grep -qF "No repair ticket is admitted: its failed run 82 failed at a setup step"'
# A red main whose only failure is a test step that ran out of time is the runner's as well: rerun
# once, nothing admitted.
printf '%s\n' '{"jobs":[{"name":"Lint","databaseId":7901,"conclusion":"failure","steps":[{"name":"Set up job","conclusion":"success"},{"name":"Run tests","conclusion":"failure"}]}]}' > "$T/fx/run-79-jobs.json"
api "repos/acme/widgets/check-runs/7901/annotations?per_page=100" '[{"annotation_level":"failure","message":"The action '"'"'Run tests'"'"' has timed out after 12 minutes."}]'
redrec "$(isoago 60)"; jq '.repair_key = "base-red-main-to" | .checks[0].url = "https://github.com/acme/widgets/actions/runs/79/job/7901"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
: > "$T/gh-calls"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1); red=$(printf '%s\n' "$out" | grep -A1 '^RED BASE:' | tail -1)
check "a red main failing only on a step timeout has its run re-run once, and nothing is admitted" \
  '[ "$(grep -c "^run rerun 79 --repo acme/widgets --failed$" "$T/gh-calls")" = 1 ] && [ "$(field base-red-main-to state)" = null ] && echo "$red" | grep -qF "failed at a timeout (\"Lint\")"'
check "the job re-run for a timeout is kept with when" '[ "$(jq -r ".timeouts[-1].job" "$T/state-fb/base-red-reran.json")" = Lint ]'
# #1281: the same job timing out on main again, on a new run within the day, is too slow for its limit,
# not unlucky: the repair is admitted rather than a second rerun.
cp "$T/fx/run-79-jobs.json" "$T/fx/run-80-jobs.json"
redrec "$(isoago 30)"; jq '.repair_key = "base-red-main-to2" | .checks[0].url = "https://github.com/acme/widgets/actions/runs/80/job/7901"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "#1281: the same job timing out on main again within a day admits the repair, with no second rerun" \
  '! grep -q "^run rerun 80" "$T/gh-calls" && [ "$(field base-red-main-to2 state)" = "\"running\"" ]'
q set base-red-main-to2 state=done session_id=null; q drop base-red-main-to2
# While an earlier spell's repair is still open and not stalled (done, its PR open), a new red admits no
# second repair: it is noted on the open one, on its row and in its ticket file. (A parked one has stalled,
# DS-1125, and is replaced instead: test_pass_base_repair_stalled.mjs.)
q add base-red-main-20261123000000 Bug A; q set base-red-main-20261123000000 state=done result.pr=950 branch=fix/base-red-main-20261123000000
redrec "$(isoago 60)"; jq '.repair_key = "base-red-main-20261123050000" | .since = "2026-11-23T05:00:00Z" | .checks[0].url = null' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "a second red while a repair ticket is open admits no second ticket, and is noted on the open one" \
  '[ "$(field base-red-main-20261123050000 state)" = null ] && [ "$(field base-red-main-20261123000000 red_again | jq -r .key)" = base-red-main-20261123050000 ] && grep -qF "went red again since this ticket was made: Lint" "$T/state-fb/tickets/base-red-main-20261123000000.md"'
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "a pass after it notes it no second time" '[ "$(grep -c "went red again" "$T/state-fb/tickets/base-red-main-20261123000000.md")" = 1 ] && [ "$(field base-red-main-20261123050000 state)" = null ]'
# A third spell with the base worker's push not approved: the grant stops a new worker, not the note.
jq '.repair_key = "base-red-main-20261123060000" | .since = "2026-11-23T06:00:00Z"' "$T/state-fb/base-red.json" > "$T/state-fb/base-red.tmp" && mv "$T/state-fb/base-red.tmp" "$T/state-fb/base-red.json"
out=$(DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "#1281: with the push grant not given, a later red is still noted on the open repair" \
  '[ "$(field base-red-main-20261123060000 state)" = null ] && [ "$(field base-red-main-20261123000000 red_again | jq -r .key)" = base-red-main-20261123060000 ] && [ "$(grep -c "went red again" "$T/state-fb/tickets/base-red-main-20261123000000.md")" = 2 ]'
q set base-red-main-20261123000000 state=done session_id=null; q drop base-red-main-20261123000000
rm -f "$T/state-fb/base-red.json"; q set base-red-main state=done; q drop base-red-main
# #1326: a repair parked while someone else fixed main. Main read green since it was admitted, the red
# record gone: before any spawn its row is closed out as done by the PR that fixed main, no worker runs.
q add base-red-main-20261123070000 Bug A; q set base-red-main-20261123070000 state=parked added_at="$(isoago 7200)" 'park={"question":"the base still fails Lint"}'
printf '{"branch":"main","at":"%s"}\n' "$(isoago 60)" > "$T/state-fb/base-green.json"
out=$(AUTOPILOT_BASE_PUSH_APPROVED=1 DESK_CONFIG="$T/config-frr.md" node "$B/pass.mjs" 2>&1)
check "#1326 a repair whose base went green since it was admitted is recorded done before any spawn, and no worker starts" \
  '[ "$(field base-red-main-20261123070000 state)" = "\"done\"" ] && [ "$(field base-red-main-20261123070000 park)" = null ] && ! echo "$out" | grep -q "base-red-main-20261123070000 port=" && echo "$out" | grep -qF "base-red-main-20261123070000: main has gone green since it began"'
q drop base-red-main-20261123070000; rm -f "$T/state-fb/base-green.json"
out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-850 AC6 once the driver reads main green, the pass drops the line" '! echo "$out" | grep -q "^RED BASE:" && echo "$out" | grep -q "FB-4: BASE RED"'
runs "$MB5" Lint '{"status":"completed","conclusion":"success"}'
awk '{ print } /^\| `pr-conflict-unreviewed`/ { print "| `pr-update-branch` | Update branch | `yes` | `yes` |" }' "$T/config-f.md" > "$T/config-fu.md"
# #1327: where §3 pr-update-branch is yes, a PR red only on a check that was red at its merge base, never
# held, the base green since, has its branch updated from the base instead: no re-run, no fix try. Once
# per head: the next pass, at the same head, goes on as before.
held4=$(field FB-4 base_red)
q set FB-4 base_red=null stuck=null; runs "$MB4" Lint '{"status":"completed","conclusion":"failure"}'
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fu.md" node "$B/pass.mjs" 2>&1)
check "#1327 once a check red at its merge base passes on the base, the PR's branch is updated from it, with no re-run and no fix try" \
  '[ "$(grep -c "^pr update-branch 813 --repo acme/widgets$" "$T/gh-calls")" = 1 ] && ! grep -q "^run rerun" "$T/gh-calls" && [ "$(field FB-4 state)" = "\"done\"" ] && [ "$(field FB-4 fix)" = null ] && [ "$(field FB-4 fix_tries)" = null ] && [ "$(field FB-4 base_refresh | jq -c "[.head, .ok, .checks]")" = "[\"$H4\",true,[\"Lint\"]]" ]'
check "#1327 and the pass says why" 'echo "$out" | grep -qF "fix tries: PR #813 (FB-4) had its branch updated from main (gh pr update-branch): Lint was red on main too and has passed on main since"'
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fu.md" node "$B/pass.mjs" 2>&1)
check "#1330 a pass at the same head, its update made, waits for the new head: no second update and no fix try" \
  '! grep -q "^pr update-branch" "$T/gh-calls" && [ "$(field FB-4 fix)" = null ] && [ "$(field FB-4 fix_tries)" = null ] && echo "$out" | grep -qF "fix tries: PR #813 (FB-4) is out of draft: its branch was updated from main at" && echo "$out" | grep -qF "it waits for the run at its new head, with no re-run and no fix try"'
# DS-1206: once a held check passes on the base, the pass releases the hold. DS-1514 AC2: where §3
# pr-update-branch is yes, the PR is then updated from the repaired base, with no fix try; where it is
# not, the fix try at the same head goes as before, its worker told to merge the repaired base first.
q set FB-4 base_refresh=null "base_red=$held4"; runs "$MB4" Lint '{"status":"completed","conclusion":"success"}'
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fu.md" node "$B/pass.mjs" 2>&1)
check "DS-1514 AC2 once a held job passes on the base, the hold is released and the PR's branch is updated from the base, with no fix try" \
  '[ "$(grep -c "^pr update-branch 813 --repo acme/widgets$" "$T/gh-calls")" = 1 ] && [ "$(field FB-4 fix)" = null ] && [ "$(field FB-4 fix_tries)" = null ] && [ "$(field FB-4 base_red | jq -c "[.checks, .cleared, .held]")" = "[[],[\"Lint\"],false]" ]'
check "DS-1206 AC1 and the pass says it released the hold" 'echo "$out" | grep -qF "base red: released PR #813 (FB-4) from its hold on \"Lint\", which has passed on its base since"'
q set FB-4 base_refresh=null "base_red=$held4"
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "DS-614 AC2 with no branch update allowed, the hold clears and a fix try proceeds at the same head" \
  '[ "$(field FB-4 state)" = "\"triaged\"" ] && [ "$(field FB-4 fix.what)" = "\"red: Lint\"" ] && [ "$(field FB-4 fix.class)" = "\"application defect\"" ] && [ "$(field FB-4 fix.head)" = "\"$H4\"" ] && ! grep -q "^pr update-branch 813 " "$T/gh-calls" && [ "$(field FB-4 base_red | jq -c "[.checks, .cleared]")" = "[[],[\"Lint\"]]" ]'
check "DS-1514 AC2 and its worker is told to merge the repaired base first" '[ "$(field FB-4 fix.base_repaired | jq -c .)" = "[\"Lint\"]" ]'
H9=8888888888888888888888888888888888888888; TIP9=9999999999999999999999999999999999999999
stands "$H9" "$TIP9" "$MB"
q add FB-9; q set FB-9 state=done lane=A branch=fix/FB-9 result.pr=819; fx 819 "$H9" CONFLICTING tests:SUCCESS
out=$(DESK_CONFIG="$T/config-f.md" node "$B/pass.mjs" 2>&1)
check "a conflict try records the base tip and merge base its head stood at" '[ "$(field FB-9 fix_tries | jq -r ".[0].base_sha")" = "$TIP9" ] && [ "$(field FB-9 fix_tries | jq -r ".[0].merge_base")" = "$MB" ]'
q set FB-9 state=done session_id=null fix=null stuck=null; fx 819 "$H9" MERGEABLE tests:SUCCESS
q park FB-4 "which reviewer handle goes in the PR body?"
check "DS-633 AC1 with the lever off, a park records its class and the rule that gave it" \
  '[ "$(field FB-4 park | jq -c "[.class, (.class_rule | length > 0), .question]")" = "[\"missing decision\",true,\"which reviewer handle goes in the PR body?\"]" ]'
q add FB-12; q park FB-12 "waiting on the weather"
check "DS-633 AC5 with the lever off, a park no rule matches is unclassified and otherwise recorded as today" \
  '[ "$(field FB-12 park | jq -c "[.class, .evidence, .question, (.since | length > 0)]")" = "[\"unclassified\",\"waiting on the weather\",\"waiting on the weather\",true]" ]'
# FB-1 is red on Lint, and Lint is red at its merge base. FB-2 is red on Lint, with no run of Lint at its
# merge base. FB-3 is FB-2's case, held behind a blocker.
for k in 1 2 3; do q add "FB-$k"; q set "FB-$k" state=done lane=A "branch=fix/FB-$k"; done
q set FB-1 result.pr=810; fx 810 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:911; fbran 810 "$H1" Lint
q set FB-2 result.pr=811; fx 811 "$H2" MERGEABLE tests:SUCCESS Lint:FAILURE:912; fbran 811 "$H2" Lint
q set FB-3 result.pr=812 held_by=X-9; fx 812 "$H3" MERGEABLE tests:SUCCESS Lint:FAILURE:913; fbran 812 "$H3" Lint
# The pass reads the lever from each ticket's pin. FB-1 to FB-3 are pinned with it; FB-10 is
# FB-3's case, pinned without it, in the same pass.
for k in 1 2 3; do q set "FB-$k" 'levers={"set":["failure-class"],"at":"2026-11-14T00:00:00Z"}'; done
q add FB-10; q set FB-10 state=done lane=A branch=fix/FB-10 result.pr=820 held_by=X-9 'levers={"set":[],"at":"2026-11-14T00:00:00Z"}'
fx 820 "$H3" MERGEABLE tests:SUCCESS Lint:FAILURE:920; fbran 820 "$H3" Lint
# The base has gained twelve commits since FB-1's merge base, listed oldest first as the compare pages
# them. Lint ran red on the oldest, MO, then on MT, and on none of the newest ten: MT's run is read only
# by reading past the newest ten, and before MO's.
MO=3333333333333333333333333333333333333333
# Each row is a commit and its parents, as the compare's --jq gives them.
api "repos/acme/widgets/compare/$MB...main?per_page=100" "$MO"$'\t'"$MB"$'\n'"$MT"$'\t'"$MO"$'\n'"$(p=$MT; for i in 0 1 2 3 4 5 6 7 8 9; do c=$(printf 'f%039d' "$i"); printf '%s\t%s\n' "$c" "$p"; p=$c; done)"
runs "$MO" Lint '{"status":"completed","conclusion":"failure"}'
runs "$MT" Lint '{"status":"in_progress","conclusion":null}'
for i in 0 1 2 3 4 5 6 7 8 9; do runs "$(printf 'f%039d' "$i")" Lint ''; done
export DESK_CONFIG="$T/config-fl.md"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-446 AC3 red on the base at its merge base too: base red, and no fix worker" \
  '[ "$(field FB-1 state)" = "\"done\"" ] && [ "$(field FB-1 fix)" = null ] && [ "$(field FB-1 base_red | jq -c "[.class, .head, .merge_base, .checks]")" = "[\"base red\",\"$H1\",\"$MB\",[\"Lint\"]]" ]'
check "DS-446 AC3 and the item says so" 'echo "$out" | grep -qF "FB-1: BASE RED — PR #810: base red: Lint is red on main at the merge base 444444444444 too, so no fix try is spent on it"'
since1=$(field FB-1 base_red.since)
check "the hold records the pass it began at, and that the call holds the PR" '[[ "$since1" =~ ^\"20[0-9]{2}-[0-9]{2}-[0-9]{2}T ]] && [ "$(field FB-1 base_red.held)" = true ]'
check "DS-446 AC6 no run at the merge base: not base red, the fix try proceeds, and it says the base state is unknown" \
  '[ "$(field FB-2 state)" = "\"triaged\"" ] && [ "$(field FB-2 base_red)" = null ] && [ "$(field FB-2 fix.what)" = "\"red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)\"" ]'
check "DS-446 AC2 the try records its class before its worker spawns" \
  '[ "$(field FB-2 fix.class)" = "\"application defect\"" ] && [ "$(field FB-2 fix_tries | jq -r ".[0].class")" = "application defect" ] && ! grep -q "^FB-2" "$T/spawns"'
check "DS-446 AC4 a try classed dependency wait does not spawn, and the item says what it waits for" \
  '[ "$(field FB-3 state)" = "\"done\"" ] && [ "$(field FB-3 fix)" = null ] && [ "$(field FB-3 fix_tries)" = null ] && echo "$out" | grep -qF "FB-3: WAITING — PR #812: no fix try for red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since), classed dependency wait: waiting for X-9 to merge"'
check "DS-639 AC2 in the same pass, the ticket pinned without the lever gets its fix try, though it waits on a dependency" \
  '[ "$(field FB-10 state)" = "\"triaged\"" ] && [ "$(field FB-10 fix | jq -c "[.what, .class]")" = "[\"red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)\",\"dependency wait\"]" ] && ! echo "$out" | grep -q "FB-10: WAITING"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-446 AC8 while the job has no newer completed run on the base, the hold stays" '[ "$(field FB-1 state)" = "\"done\"" ] && [ "$(field FB-1 fix)" = null ] && echo "$out" | grep -q "FB-1: BASE RED"'
check "and the next pass keeps when it began" '[ "$(field FB-1 base_red.since)" = "$since1" ]'
runs "$MT" Lint '{"status":"completed","conclusion":"success"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-446 AC8 once the job passes on the base, even ten commits back, the hold clears and a fix try proceeds as today" \
  '[ "$(field FB-1 state)" = "\"triaged\"" ] && [ "$(field FB-1 fix.what)" = "\"red: Lint\"" ] && [ "$(field FB-1 fix.class)" = "\"application defect\"" ] && [ "$(field FB-1 base_red | jq -c "[.checks, .cleared]")" = "[[],[\"Lint\"]]" ]'
check "and the record no longer reads as a hold" '[ "$(field FB-1 base_red.held)" = false ]'
q add FB-5; q add FB-6; q add FB-7; q set FB-7 state=triaged
q park FB-5 "which reviewer handle goes in the PR body?"; q park FB-6 "waiting on the weather"; q hold FB-7 FB-1
check "DS-446 AC1 with the lever on, a park records its class and the rule that gave it" \
  '[ "$(field FB-5 park | jq -c "[.class, (.class_rule | length > 0)]")" = "[\"missing decision\",true]" ] && [ "$(field FB-7 park.class)" = "\"dependency wait\"" ]'
check "DS-446 AC5 a park no rule matches is unclassified, with its evidence kept" \
  '[ "$(field FB-6 park | jq -c "[.class, .evidence]")" = "[\"unclassified\",\"waiting on the weather\"]" ]'
export DESK_CONFIG="$T/config-f.md" DESK_QUEUE="$T/queue-f.json" DESK_AUTOPILOT_STATE="$T/state-f"
# Ahead of pace: new tickets hold, and a fix try still starts within the worker count.
export DESK_QUEUE="$T/queue-p.json" DESK_AUTOPILOT_STATE="$T/state-p"
mkdir -p "$T/state-p/logs"
node -e 'console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1, rateLimitType: "five_hour", unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1 }, seven_day: { utilization: 0.99, resetsAt: Math.round(Date.now() / 1000) + 6 * 86400 } } } }))' > "$T/state-p/logs/OLD-1.log"
q init p; q set-batch concurrency=2
# Their PRs are open at the tries' head, read again before each spawns.
for n in 800 801; do printf '{"state":"OPEN","headRefOid":"x"}\n' > "$T/fx/$n.json"; done
q add P-1; q set P-1 state=triaged lane=A branch=fix/P-1 'fix={"try":1,"of":2,"pr":800,"head":"x","kind":"checks","what":"red: Lint","checks":[{"name":"Lint","url":null}]}'
q add P-2; q set P-2 state=triaged lane=A branch=fix/P-2
q add P-3; q set P-3 state=triaged lane=A branch=fix/P-3 'fix={"try":1,"of":2,"pr":801,"head":"x","kind":"conflict","what":"conflicts with main","base":"main"}'
: > "$T/spawns"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 ahead of pace, a fix try still starts" '[ "$(field P-1 state)" = "\"running\"" ] && grep -q "^P-1 .*fix try 1 of 2 on PR #800" "$T/spawns" && echo "$out" | grep -q "holding spawns (0 running carry on; fix tries still start)"'
check "DS-278 ahead of pace, a new ticket still holds" '[ "$(field P-2 state)" = "\"triaged\"" ] && ! grep -q "^P-2" "$T/spawns"'
check "DS-278 ahead of pace, fix tries keep to the worker count" '[ "$(grep -c "" "$T/spawns")" = 2 ]'
q set-batch concurrency=1; q set P-3 state=triaged; q set P-1 state=running session_id=live-1
: > "$T/spawns"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-278 ahead of pace, a fix try waits for a free worker slot" '[ ! -s "$T/spawns" ] && [ "$(field P-3 state)" = "\"triaged\"" ]'
sed 's/| `yes` | `yes` |$/| `yes` | `ask` |/' "$T/config-f.md" > "$T/config-pa.md"
q set-batch concurrency=2; q set P-1 state=triaged session_id=null
: > "$T/spawns"; out=$(DESK_CONFIG="$T/config-pa.md" env -u AUTOPILOT_USER_APPROVED node "$B/pass.mjs" 2>&1)
check "DS-278 ahead of pace, a fix try still waits for workers to be allowed" '[ ! -s "$T/spawns" ] && [ "$(field P-1 state)" = "\"triaged\"" ] && echo "$out" | grep -q "autopilot-workers is \"ask\""'
export DESK_QUEUE="$T/queue-f.json" DESK_AUTOPILOT_STATE="$T/state-f"
check "DS-278 AC8 the ticket keeps its last try and what it fixed, with the try finished" '[ "$(field F-1 fix | jq -c "[.try, .of, .what, (.finished != null)]")" = "[2,2,\"red: Lint; base state unknown for Lint (no run of it read on main at the merge base or since)\",true]" ]'

# ---- a pass held on pacing whose reading is older than the probe interval takes a new one.
# pace_case <name> <7-day utilisation> <age of the reading in seconds>: a batch of its own, one triaged
# N-1, nothing running, and its only reading a worker log that old. Pace is a day into the week, ~14%.
seven_day_event(){ node -e 'const s = Math.round(Date.now() / 1000); console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: s + 3600, rateLimitType: "five_hour", unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: s + 3600 }, seven_day: { utilization: Number(process.argv[1]), resetsAt: s + 6 * 86400 } } } }))' "$1"; }
pace_case(){ export DESK_QUEUE="$T/queue-$1.json" DESK_AUTOPILOT_STATE="$T/state-$1" DESK_USAGE_DIR="$T/usage-$1"
  mkdir -p "$T/state-$1/logs"; seven_day_event "$2" > "$T/state-$1/logs/OLD-1.log"
  node -e 'const t = Date.now() / 1000 - Number(process.argv[2]); require("fs").utimesSync(process.argv[1], t, t)' "$T/state-$1/logs/OLD-1.log" "$3"
  q init "$1"; q set-batch concurrency=1; q add N-1; q set N-1 state=triaged lane=A branch=fix/N-1; : > "$T/probes"; }
probes(){ wc -l < "$T/probes" | tr -d " "; }
stub_claude '[{"sessionId": "live-1"}]'
pace_case pa 0.99 600; { seven_day_event 0.10; echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'; } > "$T/probe.out"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-438 AC1 held on a reading older than the probe interval, the pass makes one probe call and judges on its reading" '[ "$(probes)" = 1 ] && grep -qF "\"seven_day\":{\"utilization\":0.1," "$T/usage-pa/probe.log" && ! echo "$out" | grep -q "7-day 99%"'
check "DS-438 AC2 a probe reading back within pace spawns the eligible ticket in the same pass" '[ "$(field N-1 state)" = "\"running\"" ]'
pace_case pb 0.99 30
out=$(node "$B/pass.mjs" 2>&1)
check "DS-438 AC3 held on a reading newer than the probe interval, the pass makes no probe call" '[ "$(probes)" = 0 ] && [ "$(field N-1 state)" = "\"triaged\"" ] && echo "$out" | grep -q "usage: 7-day 99%, pace 14% + 5: holding spawns"'
pace_case pc 0.05 600
out=$(node "$B/pass.mjs" 2>&1)
check "DS-438 AC4 not held on pacing, the pass makes no probe call" '[ "$(probes)" = 0 ] && [ "$(field N-1 state)" = "\"running\"" ]'
pace_case pd 0.99 600; : > "$T/probe.out"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-438 AC5 a probe that fails keeps the hold, and the report names why" '[ "$(probes)" = 1 ] && [ "$(field N-1 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "usage: 7-day 99%, pace 14% + 5: holding spawns (0 running carry on; fix tries still start; the probe call for a new reading failed (claude exited 0 with no answer), so the last reading stands)"'
pace_case pe 0.99 600; probe_says limited $(( $(date +%s) + 3600 )) seven_day
out=$(node "$B/pass.mjs" 2>&1)
check "DS-438 AC5 a probe rejected at a usage limit keeps the hold, and the report names why" '[ "$(probes)" = 1 ] && [ "$(field N-1 state)" = "\"triaged\"" ] && echo "$out" | grep -qF "the probe call for a new reading failed (rejected at the usage limit), so the last reading stands"'
unset DESK_USAGE_DIR; export DESK_QUEUE="$T/queue-f.json" DESK_AUTOPILOT_STATE="$T/state-f"
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}]'" > "$T/stub/claude"

# ---- a draft whose review at its head found a P0 or P1 goes back to a fix worker twice
# PRs are fr_gh's, each made by frx (tests/pass_setup.sh).
fr_gh; config_r
mkdir -p "$T/state-r/logs"
export DESK_CONFIG="$T/config-r.md" DESK_QUEUE="$T/queue-r.json" DESK_AUTOPILOT_STATE="$T/state-r"
q init r; q set-batch concurrency=5
for k in 1 2 3 4 5 6; do q add "R-$k"; q set "R-$k" state=done lane=A "branch=fix/R-$k" "result.pr=72$k"; done
frx 721 "$H1" "$H1" 'p0=0 p1=1 p2=1'
frx 722 "$H1" "$H1" 'p0=0 p1=0 p2=1'
q set R-3 'fix_tries=[{"try":1,"head":"'"$H0"'","kind":"checks","what":"red: Lint"}]'; frx 723 "$H1" "$H1" 'p0=0 p1=1 p2=1'
# R-4's review fix tries are spent and its diagnosis try ran (DS-1133 AC5), so it is stuck; R-7's tries are
# spent with no diagnosis try yet, so that try goes before the person.
q set R-4 'fix_tries=[{"try":1,"head":"'"$H0"'","kind":"review"},{"try":2,"head":"'"$H1"'","kind":"review"},{"try":1,"head":"'"$H2"'","kind":"diagnosis"}]'; frx 724 "$H2" "$H2" 'p0=0 p1=1 p2=1'
q add R-7; q set R-7 state=done lane=A branch=fix/R-7 result.pr=727
q set R-7 'fix_tries=[{"try":1,"head":"'"$H0"'","kind":"review"},{"try":2,"head":"'"$H1"'","kind":"review"}]'; frx 727 "$H2" "$H2" 'p0=0 p1=1 p2=1'
q set R-5 'fix_tries=[{"try":1,"head":"'"$H1"'","kind":"review"}]'; frx 725 "$H1" "$H1" 'p0=0 p1=1 p2=1'
frx 726 "$H1" "$H1" 'p0=1 p1=0 p2=0'
: > "$T/spawns"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-281 AC1 a draft whose review at its head has 1 P1 is requeued once for a fix worker" \
  '[ "$(field R-1 state)" = "\"triaged\"" ] && [ "$(field R-1 fix.kind)" = "\"review\"" ] && [ "$(field R-1 fix.try)" = 1 ] && [ "$(field R-1 fix_tries | jq length)" = 1 ] && echo "$out" | grep -q "fix try 1 of 2: R-1 requeued for PR #721 — review not clean: 1 P1"'
check "DS-414 the review try keeps the findings it quoted, so a later review can tell one that survived it" \
  '[ "$(field R-1 fix_tries | jq -r ".[0].findings[0].text" | cut -c1-15)" = "src/money.ts:12" ]'
check "DS-281 AC1 and it is not undrafted" '! grep -q "^pr ready 721" "$T/gh-calls"'
check "DS-2016 AC1 a review counting a P2 it lists nowhere goes to one review worker, which posts it again" \
  '[ "$(field R-2 state)" = "\"triaged\"" ] && [ "$(field R-2 fix.kind)" = "\"rereview\"" ] && [ "$(field R-2 fix_tries | jq -c "[.[].relist]")" = "[true]" ] && echo "$out" | grep -q "review try 1 of 1: R-2 requeued for PR #722 — review its head: its verdict there counts 1 P2 that the review lists nowhere desk can read"'
# R-2's review worker is done, which leaves a worker slot for R-1's fix worker below.
q set R-2 state=done session_id=null result.pr=722; q set R-2 "fix.finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
check "DS-384 AC1 a checks try leaves a review fix its own tries: the review try is try 1 of 2" '[ "$(field R-3 fix.try)" = 1 ] && [ "$(field R-3 fix_tries | jq -r ".[1].kind")" = review ]'
check "DS-281 AC5 after 2 review fix tries and the diagnosis try it is not requeued again, and is recorded stuck, naming the finding (DS-335 AC2)" \
  '[ "$(field R-4 state)" = "\"done\"" ] && [ "$(field R-4 fix_tries | jq length)" = 3 ] && [ "$(field R-4 stuck.why | jq -r .)" = "review not clean after 2 fix tries (2 review): 1 P1 — P1: src/money.ts:12         second currency formatter (after the diagnosis try at 222222222222)" ]'
check "DS-1133 AC5 after 2 review fix tries with no diagnosis try yet, the diagnosis try is requeued before the person gets it" \
  '[ "$(field R-7 state)" = "\"triaged\"" ] && [ "$(field R-7 fix.kind)" = "\"diagnosis\"" ] && [ "$(field R-7 stuck)" = null ] && echo "$out" | grep -qF "diagnosis try: R-7 requeued for PR #727 — diagnose why the review fix tries did not converge: review not clean after 2 fix tries (2 review): 1 P1" && ! echo "$out" | grep -q "R-7: STUCK"'
check "DS-281 AC5 and it is put to the person" 'echo "$out" | grep -qF "R-4: STUCK — PR #724: review not clean after 2 fix tries (2 review): 1 P1 — P1: src/money.ts:12"'
check "DS-281 AC4 a try already made for this head is not made again" \
  '[ "$(field R-5 state)" = "\"done\"" ] && [ "$(field R-5 fix_tries | jq length)" = 1 ] && [ "$(field R-5 stuck.why | jq -r .)" = "review not clean after 1 fix try (1 review): 1 P1 — P1: src/money.ts:12         second currency formatter" ]'
check "DS-2016 AC1 so does a P0 its review lists nowhere" '[ "$(field R-6 state)" = "\"triaged\"" ] && [ "$(field R-6 fix.relist)" = true ]'
q set R-6 state=done session_id=null result.pr=726; q set R-6 "fix.finished=$(date -u +%Y-%m-%dT%H:%M:%SZ)"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-2016 AC3 still listing it nowhere after that try, it stays draft for the person" \
  '[ "$(field R-6 state)" = "\"done\"" ] && [ "$(field R-6 fix_tries | jq length)" = 1 ] && echo "$out" | grep -q "R-6: DRAFT — PR #726 stays draft: its review verdict at 111111111 is not clean (p0=1)"'

# The next pass spawns the fix worker, its briefing quoting the P1 and not the P2.
out=$(node "$B/pass.mjs" 2>&1)
check "DS-281 AC1 the fix worker's task is the review fix, its new head reviewed once CI is green (DS-1133 AC4)" \
  'grep -q "^R-1 .*Your task is fix try 1 of 2 on PR #721.*Skip Stage 4b and post no review of the new head yourself: the pass waits for CI on it" "$T/spawns"'
check "DS-281 AC1 its briefing quotes the P1 with its file and line" \
  'grep -q "^- P1: src/money.ts:12         second currency formatter$" "$T/state-r/briefings/R-1.md" && ! grep -q "pager.ts" "$T/state-r/briefings/R-1.md"'
check "DS-281 AC4 a PR whose fix worker is running is not requeued again" '[ "$(field R-1 fix_tries | jq length)" = 1 ] && [ "$(grep -c "^R-1 " "$T/spawns")" = 1 ]'

# R-1's worker pushed H2 and finished without reviewing it: no undraft, and no second fix try, but
# (DS-316) a review worker for the new head.
q set R-1 state=done session_id=null result.pr=721; frx 721 "$H2" "$H1" 'p0=0 p1=1 p2=1'
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-281 AC2 a new head with no review of its own is not undrafted, and goes to a review worker, not a fix" \
  '! grep -q "^pr ready 721" "$T/gh-calls" && [ "$(field R-1 fix_tries | jq -c "[.[].kind]")" = "[\"review\",\"rereview\"]" ] && [ "$(field R-1 state)" = "\"triaged\"" ] && field R-1 undraft.why | grep -q "not the head 222222222"'
# Its review of H2 is clean: out of draft, with one comment quoting the verdict.
q set R-1 state=done session_id=null result.pr=721; frx 721 "$H2" "$H2" 'p0=0 p1=0 p2=0'
rm -f "$DESK_AUTOPILOT_STATE/merge-driver/wake"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-281 AC3 a clean re-review on the new head undrafts it" '[ "$(grep -c "^pr ready 721 --repo acme/widgets" "$T/gh-calls")" = 1 ]'
check "DS-971 AC2 the undraft leaves the merge driver its wake file" '[ -f "$DESK_AUTOPILOT_STATE/merge-driver/wake" ]'
check "DS-281 AC3 with one comment saying its review on that head was clean, quoting the verdict" \
  '[ "$(grep -c "^pr comment 721 --repo acme/widgets --body Out of draft: the desk-review verdict posted on this head (.222222222222.) is clean" "$T/gh-calls")" = 1 ] && grep -q "^> .sha=$H2 p0=0 p1=0 p2=0 deferred=0" "$T/gh-calls"'
# R-4, stuck on its P1 at H2, was fixed by hand at H3, whose review has only a P2; R-5 is still at H1.
frx 724 "$H3" "$H3" 'p0=0 p1=0 p2=1'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-386 AC1 a review-stuck draft fixed by hand at a new head is no longer stuck, and says what holds it there: a P2 listed nowhere, so its review is posted again (DS-2016)" \
  '[ "$(field R-4 stuck)" = null ] && [ "$(field R-4 fix.relist)" = true ] && [ "$(field R-4 fix.head)" = "\"$H3\"" ] && ! echo "$out" | grep -q "R-4: STUCK" && field R-4 undraft.why | grep -q "its review verdict at 333333333 is not clean (p2=1)"'
check "DS-386 AC2 a review-stuck draft still at the head of its findings stays stuck" \
  '[ "$(field R-5 stuck.head)" = "\"$H1\"" ] && echo "$out" | grep -qF "R-5: STUCK — PR #725: review not clean after 1 fix try"'

# ---- DS-493: a base that renumbers a migration sends the child naming it to a worker, before any other
# fix try, and leaves a child naming none of it. A real clone, since the pass asks git.
git init -q --bare -b main "$T/mig-origin.git"
git init -q -b main "$T/mig"; git -C "$T/mig" remote add origin "$T/mig-origin.git"
mcmt(){ mkdir -p "$(dirname "$T/mig/$1")"; echo "$2" > "$T/mig/$1"; git -C "$T/mig" add -A; git -C "$T/mig" commit -q -m "$1"; git -C "$T/mig" rev-parse HEAD; }
mcmt db/migrations/128_add_model.py 'revision = 128' >/dev/null
git -C "$T/mig" checkout -q -b fix/M-1; M1=$(mcmt tests/test_m.py 'open("128_add_model.py")')
git -C "$T/mig" checkout -q -b fix/M-2 main; M2=$(mcmt tests/test_n.py 'nothing')
git -C "$T/mig" checkout -q main; git -C "$T/mig" mv db/migrations/128_add_model.py db/migrations/129_add_model.py
git -C "$T/mig" commit -q -m renumber; git -C "$T/mig" push -q origin main fix/M-1 fix/M-2
sed "s#$T/repo#$T/mig#" "$T/config-r.md" > "$T/config-mig.md"
export DESK_CONFIG="$T/config-mig.md" DESK_QUEUE="$T/queue-mig.json" DESK_AUTOPILOT_STATE="$T/state-mig"
mkdir -p "$T/state-mig/logs"
q init mig; q set-batch concurrency=6
for k in 1 2; do q add "M-$k"; q set "M-$k" state=done lane=A "branch=fix/M-$k" "result.pr=76$k"; done
frx 761 "$M1" "$M1" 'p0=0 p1=0 p2=0'; frx 762 "$M2" "$M2" 'p0=0 p1=0 p2=0'
: > "$T/spawns"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-493 AC1 a child naming the old filename goes to a worker with the old and new names" \
  '[ "$(field M-1 state)" = "\"triaged\"" ] && [ "$(field M-1 fix | jq -c "[.kind, .extra, .draft, .renames[0].old, .renames[0].new, .renames[0].files]")" = "[\"renames\",true,true,\"128_add_model.py\",\"129_add_model.py\",[\"tests/test_m.py\"]]" ]'
check "DS-493 AC1 it is kept with the renames it was sent for, and before any undraft" \
  '[ "$(field M-1 fix_tries | jq -c ".[0] | [.kind, .extra, .renames[0].from]")" = "[\"renames\",true,\"db/migrations/128_add_model.py\"]" ] && ! grep -q "^pr ready 761" "$T/gh-calls"'
check "DS-493 AC2 a child naming none of them is left alone" \
  '[ "$(field M-2 fix)" = null ] && [ "$(field M-2 fix_tries)" = null ] && grep -q "^pr ready 762 --repo acme/widgets" "$T/gh-calls"'

# ---- DS-1515: a ticket's own open PR in conflict or red gets its fix try whatever its queue state or pr
# field. S-1 sits triaged with no PR recorded, its handoff resuming at Stage 7 (DS-1429), S-2 done with
# none (DS-1580), S-3 triaged for its first worker; S-4 was requeued --fresh after its worker reached
# Stage 8, so the person sent it to start over and its PR is only kept for needs-you. The memory gate holds every
# spawn, as something held DS-1429's for hours, so each ticket stays where the pass left it. The fake gh
# lists the open PRs from $T/fx/list.json.
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync('$T/gh-calls', a.join(' ') + '\n');
const read = (f, none) => { try { process.stdout.write(fs.readFileSync('$T/fx/' + f, 'utf8')); } catch { if (none) console.log(none); else process.exit(1); } };
if (a[0] === 'pr' && a[1] === 'view') read(a[2] + '.json');
else if (a[0] === 'pr' && a[1] === 'list' && a.includes('open')) read('list.json', '[]');
else if (a[0] === 'pr' && a[1] === 'list') console.log('[]');
else process.exit(1);
EOF
export DESK_CONFIG="$T/config-f.md" DESK_QUEUE="$T/queue-s.json" DESK_AUTOPILOT_STATE="$T/state-s"
mkdir -p "$T/state-s/logs"
q init s; q set-batch concurrency=5
q add S-1; q set S-1 state=triaged lane=A branch=fix/S-1 stage=8/9 handoff=pending handoff_stage=7
q add S-2; q set S-2 state=done lane=A branch=fix/S-2 stage=9/9
q add S-3; q set S-3 state=triaged lane=A branch=fix/S-3
q add S-4; q set S-4 state=triaged lane=A branch=fix/S-4 stage=8/9 requeued_fresh=true
fx 781 "$H1" CONFLICTING tests:SUCCESS; fx 782 "$H1" MERGEABLE tests:SUCCESS Lint:FAILURE:981; fx 783 "$H1" CONFLICTING tests:SUCCESS; fx 784 "$H1" CONFLICTING tests:SUCCESS
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify([781, 782, 783, 784].map((n, i) => ({ number: n, title: `fix: S-${i + 1}`, headRefName: `fix/S-${i + 1}`, baseRefName: "main", isCrossRepository: false }))))' "$T/fx/list.json"
: > "$T/spawns"; out=$(AUTOPILOT_MIN_AVAIL_GB=100000 node "$B/pass.mjs" 2>&1)
check "DS-1515 AC1 a triaged ticket with no PR recorded has its DIRTY PR recorded and a conflict fix try" \
  '[ "$(field S-1 result.pr)" = 781 ] && [ "$(field S-1 state)" = "\"triaged\"" ] && [ "$(field S-1 fix.kind)" = "\"conflict\"" ] && echo "$out" | grep -qF "S-1'"'"'s own PR #781 is in conflict with its base, and the ticket was triaged to resume at Stage 7: recorded it done on #781"'
check "DS-1515 AC1 a done ticket with no PR recorded has its red PR recorded and a fix try, within one pass" \
  '[ "$(field S-2 result.pr)" = 782 ] && [ "$(field S-2 state)" = "\"triaged\"" ] && [ "$(field S-2 fix.what | jq -r . | grep -c Lint)" = 1 ]'
check "DS-1515 AC1 a triaged ticket waiting for its first worker has its DIRTY PR recorded and a conflict fix try" '[ "$(field S-3 result.pr)" = 783 ] && [ "$(field S-3 fix.kind)" = "\"conflict\"" ]'
check "DS-1515 a ticket requeued --fresh to start over is left to start over, its PR kept for needs-you" '[ "$(field S-4 result)" = null ] && [ "$(field S-4 state)" = "\"triaged\"" ] && [ "$(field S-4 fix)" = null ] && [ "$(field S-4 stuck_pr.pr)" = 784 ] && [ "$(field S-4 stuck_pr.red_since)" != null ]'
check "DS-1515 AC2 each PR read keeps when it went red" '[ "$(field S-1 pr_status.red_since)" != null ] && [ "$(field S-2 pr_status.red_since)" != null ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
