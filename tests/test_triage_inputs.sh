#!/usr/bin/env bash
# suite: triage (what it reads: canvases, settled calls, earlier records, inputs, logins, semantic checker)
# layer: L2
# budget: 560 DS-1864 (466 CPU s in a local run, plus 20%: each Codex call is checked and probed first)
# What triage.sh reads and carries, with the stub claude triage_setup.sh puts on PATH: linked canvases and
# their snapshots (DS-393), calls taken and answers recorded (DS-394), existing coverage (issue-1771),
# an earlier record's open unknowns and person steps (DS-823), the inputs hash that keeps a record
# (DS-1137), the login each pass runs on (DS-621, issue-1961), the prompt cache (DS-649) and the semantic
# checker (DS-1175). tests/test_triage.sh holds the flags, records, lanes and rules. Scratch HOME and repo only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=triage_setup.sh
. "$S/triage_setup.sh"

# These cases ran after test_triage.sh's when the two were one suite. The state those left that these
# read is rebuilt here, with no check of its own: config.md with its §5 branch convention, the jira
# config (§4 Priority proposal labels added) the web links case hashes against, the lint-thing record
# paths, and STUB_LANE, exported as C.
cat >> "$T/config.md" <<'EOF'

## 5. Conventions
| Field | Value |
|---|---|
| Branch names | `<type>/<slug>` |
EOF
sed -e 's/| Tracker | `none` |/| Tracker | `jira` |/' -e 's/| Ticket key pattern | `none` |/| Ticket key pattern | `FIX-[0-9]+` |/' "$T/config.md" > "$T/config-jira.md"
awk '{ print } /^\| Ticket key pattern \|/ { print "| Priority proposal labels | `lp-proposed-(p[0-9])` |" }' "$T/config-jira.md" > "$T/config-jira.tmp" && mv "$T/config-jira.tmp" "$T/config-jira.md"
LX="$T/state/triage/lint-thing.json"; LXR="$T/state/triage/lint-thing.rules.json"
export LC_STUB_LANE=C

# The prompt names each linked canvas's snapshot, found by URL, so an epic's child in its
# feature batch reads the epic's snapshot under the repo state.
EPIC_URL=https://claude.ai/design/p/epic-boards; OWN_URL=https://claude.ai/design/p/own-boards; NONE_URL=https://claude.ai/design/p/no-snap
mkdir -p "$T/state/designs/EPIC-1/project" "$T/state/designs/fix-thing/project" "$T/state/batches/EPIC-1/tickets"
printf '{"url": "%s#board", "version": "3"}\n' "$EPIC_URL" > "$T/state/designs/EPIC-1/source.json"
printf '{"url": "%s", "version": "1"}\n' "$OWN_URL" > "$T/state/designs/fix-thing/source.json"
design_ticket(){ printf '# fix-thing\n\nSource: the user\n\n## Outcome\nFix the thing.\n\n## Design\nBuild it from %s\n' "$2" > "$1/tickets/fix-thing.md"; }
SNAP_UNKNOWNS=',"unknowns":["Ben: export or snapshot boards 4 and 5","Design board 2 is not snapshotted","which empty-state copy?","Should users be able to export boards as PDF?"]'
BS="$T/state/batches/EPIC-1"
design_ticket "$BS" "$EPIC_URL"
rm -f "$STUB_LOG".*
out=$(DESK_AUTOPILOT_STATE="$BS" DESK_STATE="$BS" LC_STUB_LANE=A LC_STUB_EXTRA="$SNAP_UNKNOWNS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC1: an epic child's prompt names the epic's snapshot under the repo state" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $EPIC_URL: snapshotted, its boards under $T/state/designs/EPIC-1/project/." && ! P0 | grep -qF "$BS/designs/fix-thing"'
check "DS-393 AC2: the record keeps no unknown asking for the boards to be snapshotted, and keeps one about exporting boards as a feature" \
  '[ "$(jq -c .unknowns "$BS/triage/fix-thing.json")" = "[\"which empty-state copy?\",\"Should users be able to export boards as PDF?\"]" ] && [[ "$out" == *"dropped 2 unknown(s) asking for a snapshot"* ]]'
check "DS-393 AC2: the prompt says a snapshotted canvas raises no such unknown" \
  'P0 | grep -qF "raise no" && P0 | grep -qF "unknown, park or lane reason saying its boards are not snapshotted or need exporting."'
SNAP_REASON=',"lane_reason":"a new screen the canvas specifies, parked until boards 3 and 5 are snapshotted; Design board 2 is not snapshotted; size M"'
rm -f "$STUB_LOG".* "$BS/triage/fix-thing.json"
out=$(DESK_AUTOPILOT_STATE="$BS" DESK_STATE="$BS" LC_STUB_LANE=D LC_STUB_EXTRA="$SNAP_REASON" LC_STUB_CHAL='{"verdict":"CONFIRM","lane":"D","reason":"stub"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC2: a lane D record's park reason loses its ask for a snapshot, and keeps its lane and other signals" \
  '[ $rc -eq 0 ] && [ "$(jq -r .lane "$BS/triage/fix-thing.json")" = D ] && [ "$(jq -r .lane_reason "$BS/triage/fix-thing.json")" = "a new screen the canvas specifies; size M; every linked canvas is snapshotted or saved on the base" ] && [[ "$out" == *"dropped the lane D reason'"'"'s ask for a snapshot"* ]]'
design_ticket "$T/state" "$OWN_URL"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC3: a single ticket's prompt names the snapshot under its own key" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $OWN_URL: snapshotted, its boards under $T/state/designs/fix-thing/project/."'
design_ticket "$T/state" "$NONE_URL"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA="$SNAP_UNKNOWNS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC4: with no snapshot the prompt says the design is unread" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $NONE_URL: no snapshot." && P0 | grep -qF "otherwise it is unread, so say so in \`unknowns\`." && ! P0 | grep -qF "snapshotted, its boards"'
check "DS-393 AC4: and its unknowns about the snapshot are kept" '[ "$(jq ".unknowns | length" "$T/state/triage/fix-thing.json")" = 4 ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=D LC_STUB_EXTRA="$SNAP_REASON" LC_STUB_CHAL='{"verdict":"CONFIRM","lane":"D","reason":"stub"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC4: and a lane D reason waiting on the snapshot is kept" \
  '[ $rc -eq 0 ] && [ "$(jq -r .lane_reason "$T/state/triage/fix-thing.json")" = "a new screen the canvas specifies, parked until boards 3 and 5 are snapshotted; Design board 2 is not snapshotted; size M" ]'
# DS-1291 AC2: a design with no snapshot but a saved copy (on the base, or a design ref) names that
# folder and says it is saved, so triage reports no missing copy.
SAVED_URL=https://claude.ai/design/p/saved-only
awk '{ print } /^\| Primary repo root \|/ { print "| Design canvases directory | `docs/design/` |" }' "$T/config.md" > "$T/config-design.md"
mkdir -p "$T/repo/docs/design/fix-thing"
printf '{"url": "%s", "version": "1", "kind": "canvas"}\n' "$SAVED_URL" > "$T/repo/docs/design/fix-thing/source.json"
git -C "$T/repo" add docs; git -C "$T/repo" commit -q -m design
design_ticket "$T/state" "$SAVED_URL"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-design.md" LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1291 AC2: a saved design names its folder and says it is saved, not missing" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $SAVED_URL: saved as docs/design/fix-thing/, the folder a worker" && P0 | grep -qF "raise no unknown, park or" && ! P0 | grep -qF "$SAVED_URL: no snapshot."'
git -C "$T/repo" rm -rq docs; git -C "$T/repo" commit -q -m undesign
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$T/state/tickets/fix-thing.md"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393: a ticket linking no canvas keeps the general rule" \
  '[ $rc -eq 0 ] && P0 | grep -qF "saved under $T/state/designs/fix-thing/project/ when the orchestrator could read"'

# DS-394: only a reserved topic or a call with no recommendation stays a question; already met is
# verify-only; what is already settled for the ticket rides in the prompt.
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
CALLS=',"unknowns":["a plain question",{"question":"what does the pro tier cost?","category":"money","options":["10 GBP","20 GBP"],"recommended":"10 GBP"},{"question":"which retry backoff?","category":"engineering","options":["fixed","exponential"],"recommended":"exponential"},{"question":"keep the old export?","category":"scope","options":["keep","drop"],"recommended":null}]'
out=$(LC_STUB_LANE=A LC_STUB_EXTRA="$CALLS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC2: the prompt asks for each unknown's category and recommendation, and takes a take-category call" \
  'P0 | grep -qF "\"recommended\": \"<one of options, or null>\"" && P0 | grep -qF "A take-category call with a recommendation" && P0 | grep -qF "\`user-fact\` for a fact only the user holds"'
check "DS-613 AC3: the prompt says a call a criterion reserves for the person's record is asked, not taken" \
  'P0 | grep -qF "A call an acceptance criterion reserves for the person'"'"'s record is asked, not taken" && P0 | grep -qF "\"reserved\": <true only for a call a criterion reserves for the user'"'"'s record>"'
check "DS-394 AC2/AC3: the record keeps only the questions for the user in unknowns, as strings" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[\"a plain question\",\"what does the pro tier cost?\",\"keep the old export?\"]" ]'
check "DS-1815 AC1: and says which of them is on no reserved topic, left open only for want of a recommendation" \
  '[ "$(lc -c .unreserved)" = "[\"keep the old export?\"]" ]'
check "DS-394 AC2: the call taken on its recommendation goes to decided" \
  '[ "$(lc -c .decided)" = "[{\"question\":\"which retry backoff?\",\"options\":[\"fixed\",\"exponential\"],\"chose\":\"exponential\",\"category\":\"engineering\"}]" ] && [[ "$out" == *"took 1 call(s) on their recommendation"* ]]'
check "DS-394 AC4: the prompt says already met is verify-only, proved with tests, and never an unknown" \
  'P0 | grep -qF "\"Already fixed\" is not a lane, and not a question." && P0 | grep -qF "proves each" && P0 | grep -qF "none of this goes in \`unknowns\`" && P0 | grep -qF "\"verify_only\": <true only when every acceptance criterion is in already_met>"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=',"verify_only":true,"already_met":["AC1: src/a.js:12"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC4: a record with every criterion met stays verify-only" '[ $rc -eq 0 ] && [ "$(lc .verify_only)" = true ] && [ "$(lc -c .already_met)" = "[\"AC1: src/a.js:12\"]" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=',"verify_only":true' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC4: verify-only naming no met criterion is not verify-only" '[ $rc -eq 0 ] && [ "$(lc .verify_only)" = false ] && [ "$(lc -c .already_met)" = "[]" ]'
check "DS-394 AC5: with nothing recorded, the prompt has no settled section" '! P0 | grep -qF "Already settled for fix-thing"'

# issue-1771: existing coverage. The fixture repo's base holds a journey suite; triage keeps a finding
# only with whole counts and a path on the base, and says each with its share.
mkdir -p "$T/repo/e2e/journeys"; printf "export const routes = ['/home', '/billing'];\n" > "$T/repo/e2e/journeys/a11y.journey.ts"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m journeys; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
COV=',"existing_coverage":[{"path":"e2e/journeys","target":"routes already scanned by its journeys","covered":14,"total":20},{"path":"e2e/missing","target":"routes","covered":3,"total":20},{"path":"e2e/journeys/a11y.journey.ts","target":"pages","covered":"some","total":20},{"path":"e2e/journeys/a11y.journey.ts","target":"pages","covered":0,"total":20}]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA="$COV" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1771 AC1: the prompt asks for an existing coverage check over tests, e2e suites, journeys and workflows, counted" \
  'P0 | grep -qF "Check for existing coverage" && P0 | grep -qF "journey or harness definitions, CI workflows" && P0 | grep -qF "\"existing_coverage\": [{\"path\""'
check "issue-1771 AC1: the record keeps only a counted finding on the base, with its share" \
  '[ $rc -eq 0 ] && [ "$(lc -c .existing_coverage)" = "[{\"path\":\"e2e/journeys\",\"target\":\"routes already scanned by its journeys\",\"covered\":14,\"total\":20,\"share\":\"14 of 20 routes already scanned by its journeys\"}]" ]'
check "issue-1771 AC1: triage says each finding as <path>: <share>" \
  'grep -qxF "[triage] fix-thing  existing coverage: e2e/journeys: 14 of 20 routes already scanned by its journeys" <<< "$out"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1771 AC1: a record with no finding has an empty existing_coverage" '[ $rc -eq 0 ] && [ "$(lc -c .existing_coverage)" = "[]" ] && ! grep -q "existing coverage" <<< "$out"'
# issue-1771 AC4: the whole chain on this one fixture repo and its journey suite. Triage records what the
# suite covers of each of three tickets, admit takes the record (queue.mjs admit, as an epic's children
# and a feature batch's join are admitted), and the briefing is what pass.mjs writes from it.
cvtriage(){ printf '# %s\n\nSource: the user\n\nScan the signed-in pages.\n' "$1" > "$T/state/tickets/$1.md"; rm -f "$STUB_LOG".*
  LC_STUB_TICKET="$1" LC_STUB_BRANCH="fix/$1" LC_STUB_LANE=A LC_STUB_EXTRA="${2:-}" bash "$B/triage.sh" "$1" > /dev/null 2>&1; }
cvbrief(){ node -e 'import(process.argv[1]).then((m) => console.log(m.coverageBrief(JSON.parse(require("fs").readFileSync(process.argv[2], "utf8"))).join("\n")))' "$B/batch-state.mjs" "$T/state/triage/$1.json"; }
cvq(){ jq -r ".tickets[\"$1\"]$2" "$DESK_QUEUE"; }
cvj(){ printf ',"existing_coverage":[{"path":"e2e/journeys","target":"routes already scanned by its journeys","covered":%s,"total":20}]' "$1"; }
cvtriage cv-most "$(cvj 14)"; cvtriage cv-few "$(cvj 3)"; cvtriage cv-none
node "$B/queue.mjs" init cov > /dev/null
out=$(for k in cv-most cv-few cv-none; do node "$B/queue.mjs" admit "$k" --by ben 2>&1; done)
check "issue-1771 AC4 chain: a ticket the fixture's journey suite mostly covers is parked at admit, naming the share" \
  '[ "$(cvq cv-most .state)" = parked ] && [[ "$(cvq cv-most .park.question)" == "already covered by e2e/journeys: 14 of 20 routes already scanned by its journeys. Build it anyway"* ]]'
check "issue-1771 AC4 chain: one it covers a few of is admitted, with the list in its briefing" \
  '[ "$(cvq cv-few .state)" = triaged ] && cvbrief cv-few | grep -qxF "## Existing coverage" && cvbrief cv-few | grep -qxF -- "- e2e/journeys: 3 of 20 routes already scanned by its journeys"'
check "issue-1771 AC4 chain: one it covers none of is admitted, with no list" \
  '[ "$(cvq cv-none .state)" = triaged ] && [ -z "$(cvbrief cv-none)" ]'
# A delivered ticket through triage.sh and admit: a merged PR put sessionFromBearer on the base, its suite
# tests 4 of the ticket's 7 criteria, and the model claims each criterion's file, PR and test.
mkdir -p "$T/repo/src"; echo 'export const sessionFromBearer = 1;' > "$T/repo/src/session.ts"; echo 'sessionFromBearer;' > "$T/repo/src/session.spec.ts"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m 'feat(auth): bearer sessions (#2797)'; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
dlj(){ jq -cn --arg file "$1" '{existing_coverage: [{path: "src/session.spec.ts", target: "acceptance criteria", covered: 4, total: 7}],
  delivery: [range(1; 8) | {criterion: "AC\(.)", file: $file, pr: 2797, test: (if . <= 4 then "src/session.spec.ts" else null end)}]}' | sed 's/^{/,/; s/}$//'; }
cvtriage cv-done "$(dlj src/session.ts)"; done0="$(P0)"; cvtriage cv-tests "$(dlj src/session.spec.ts)"
out=$(for k in cv-done cv-tests; do node "$B/queue.mjs" admit "$k" --by ben 2>&1; done)
check "DS-2116: the prompt asks for the implementing code and the merged PR behind a covered ticket's tests" \
  'grep -qF "\"delivery\": [{\"criterion\"" <<< "$done0" && grep -qF "follow what the tests call to the code that" <<< "$done0"'
check "DS-2116 AC4: a ticket whose code is on the base is parked as delivered, naming the PR, the file and the untested criteria, and recommending drop" \
  '[[ "$(cvq cv-done .park.question)" == "already delivered by #2797: src/session.ts. Test gap: no test covers \`AC5\`; \`AC6\`; \`AC7\`. Desk recommends drop"* ]]'
check "DS-2116 AC3: one whose tests alone are there is parked as covered, and not called delivered" \
  '[[ "$(cvq cv-tests .park.question)" == "already covered by src/session.spec.ts: 4 of 7 acceptance criteria. Build it anyway"* ]] && [ "$(jq -c "[.delivered, has(\"delivery\")]" "$T/state/triage/cv-tests.json")" = "[null,false]" ]'
# Answered build in the repo's asks, the ticket joins a named batch, whose own state folder holds no asks:
# admit there reads the repo's answer and does not park it again.
mkdir -p "$T/state/batches/fb/triage"; cp "$T/state/triage/cv-most.json" "$T/state/batches/fb/triage/"
node -e 'import(process.argv[1]).then((m) => { const { id } = m.addAsk(process.argv[2], "cv-most is already covered by e2e/journeys: 14 of 20", Date.now(), { until: ["cv-most"], choice: { options: ["build", "narrow", "drop"] } }); m.answerAsk(process.argv[2], id, { chose: "build" }); })' "$B/asks.mjs" "$T/state"
out=$(DESK_AUTOPILOT_STATE="$T/state/batches/fb" DESK_STATE="$T/state/batches/fb" DESK_QUEUE="$T/fbq.json" sh -c 'node "$1/queue.mjs" init fb > /dev/null && node "$1/queue.mjs" admit cv-most --by ben' _ "$B" 2>&1)
check "issue-1771 AC2: a covered ticket the person answered build on is admitted into a named batch, not parked again" \
  '[ "$(jq -r ".tickets[\"cv-most\"].state" "$T/fbq.json")" = triaged ]'
rm -rf "$T/state/batches" "$T/fbq.json" "$T/state/asks.json"
rm -f "$DESK_QUEUE" "$T/state/triage/cv-"* "$T/state/tickets/cv-"*
git -C "$T/repo" update-ref -d refs/remotes/origin/main
mkdir -p "$T/state/briefings"
printf '# Briefing for fix-thing\n\n## Answer from the user (2026-11-01T06:28:00Z)\n\nAC2 holds already: build AC1 only.\n' > "$T/state/briefings/fix-thing.md"
printf '%s\n' '{"id":"a","ticket":"fix-thing","question":"which retry backoff?","options":["fixed","exponential"],"chose":"exponential","category":"engineering"}' \
  '{"id":"b","ticket":"other","question":"not this ticket","options":["x","y"],"chose":"x","category":"scope"}' > "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC5: a re-triage prompt carries the recorded answer and calls, and binds them" \
  '[ $rc -eq 0 ] && P0 | grep -qF "**Already settled for fix-thing.** These bind: raise no unknown they answer, on the same acceptance" && P0 | grep -qxF "AC2 holds already: build AC1 only." && P0 | grep -qxF -- "- which retry backoff?: took \"exponential\" (engineering)"'
check "DS-394 AC5: another ticket's calls are left out" '! P0 | grep -qF "not this ticket"'
printf '%s\n' '{"id":"o","override_of":"a","ticket":"fix-thing","question":"which retry backoff?","was":"exponential","chose":"fixed","by":"ben"}' >> "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC5: a call the person overrode binds as overridden, and the overridden choice is not listed" \
  '[ $rc -eq 0 ] && P0 | grep -qxF -- "- which retry backoff?: took \"fixed\", overriding \"exponential\" (ben) (engineering)" && ! P0 | grep -qF "took \"exponential\""'
rm -rf "$T/state/briefings" "$T/state/decisions.jsonl"

# DS-823: a re-triage carries the earlier record's open unknowns and person steps, unless the ticket now
# settles them (named in dropped_earlier) or the person has answered since. The stub's pass returns none.
EQ='Which legal wording ships on the consent page? (recommended: the current text)'
ES='apply the migration to production'
EARLY="$T/state/triage/fix-thing.earlier.json"
earlier(){ printf '{"ticket":"fix-thing","lane":"A","branch":"fix/fix-thing","change_kind":"surface","unknowns":["%s"],"decided":[],"ben_steps":[{"step":"%s","blocker":"Ben applies it, unblocking fix-thing"}]%s}' "$EQ" "$ES" "${1:-}" >"$T/state/triage/fix-thing.json"; touch -t 202601010000 "$T/state/triage/fix-thing.json"; }
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: the prompt lists the earlier record's open unknown and person step" \
  'P0 | grep -qF "**Still open from fix-thing'"'"'s earlier triage.**" && P0 | grep -qxF -- "- unknown: $EQ" && P0 | grep -qxF -- "- person step: $ES"'
check "DS-823 AC1: a pass that returns neither keeps the same unknown and person step, and says so" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ "$(lc ".ben_steps | length")" = 1 ] && [[ "$out" == *"carried 1 earlier unknown(s) and 1 earlier person step(s) this pass left out"* ]] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-823 AC1: triaging again carries them again, never twice" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc ".ben_steps | length")" = 1 ]'
check "DS-1815 AC2: one the earlier record had on a reserved topic stays reserved" '[ "$(lc -c .unreserved)" = "[]" ]'
rm -f "$STUB_LOG".*; earlier ",\"unreserved\":[\"$EQ\"]"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1815 AC1: one it had on no reserved topic is carried as that" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [ "$(lc -c .unreserved)" = "$(lc -c .unknowns)" ]'
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A LC_STUB_NOREC=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823 AC1: a triage that fails keeps the earlier record aside, and the next one still carries it" \
  '[ $rc -ne 0 ] && [ $rc2 -eq 0 ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*; earlier
DROP="\"dropped_earlier\":[{\"item\":\"$EQ\",\"why\":\"the ticket now says: ship the current consent text\"},{\"item\":\"$ES\",\"why\":\"the ticket no longer adds a migration\"}]"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",$DROP" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC2: an earlier unknown the ticket now answers is dropped, naming it and the text that answered it" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" == *"dropped earlier unknown \"$EQ\": the ticket now says: ship the current consent text"* ]]'
check "DS-823 AC3: an earlier person step the ticket now removes is dropped, naming it and why" \
  '[ "$(lc -c .ben_steps)" = "[]" ] && [[ "$out" == *"dropped earlier person step \"$ES\": the ticket no longer adds a migration"* ]] && [ "$(lc ".dropped_earlier | length")" = 2 ]'
rm -f "$STUB_LOG".*; earlier
EQB="${EQ% (recommended: *}"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",\"dropped_earlier\":[{\"item\":\"$EQB\",\"why\":\"Decisions: ship the current consent text\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1677 AC1: an earlier unknown asked with a recommendation is dropped when the drop names the bare question" \
  '[ $rc -eq 0 ] && [ "$EQB" != "$EQ" ] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" == *"dropped earlier unknown \"$EQ\": Decisions: ship the current consent text"* ]] && [[ "$out" != *"carried 1 earlier unknown"* ]]'
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",\"dropped_earlier\":[{\"item\":\"Which banner wording ships?\",\"why\":\"Decisions: the current banner\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1677 AC2: an earlier unknown with a recommendation is still carried when the drop names another question" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [[ "$out" == *"carried 1 earlier unknown(s)"* ]] && [[ "$out" != *"dropped earlier unknown"* ]]'
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",\"dropped_earlier\":[{\"item\":\"$ES\",\"why\":\"\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC3: a drop that gives no reason does not drop the step" \
  '[ $rc -eq 0 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ "$(lc .dropped_earlier)" = null ]'
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A LC_STUB_KIND=bogus bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A LC_STUB_KIND=bogus bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823 AC1: a pass whose record is rejected never replaces the earlier record kept aside" \
  '[ $rc -ne 0 ] && [ $rc2 -ne 0 ] && P0 | grep -qxF -- "- unknown: $EQ" && [ "$(jq -r ".ben_steps[0].step" "$EARLY")" = "$ES" ]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: the retry after it carries the earlier unknown and person step, and stamps when it triaged" \
  '[ $rc -eq 0 ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ ! -f "$EARLY" ] && [ "$(lc -r ".triaged_at | type")" = string ]'
rm -f "$STUB_LOG".*; earlier
TAKEN='"decided":[{"question":"Which legal wording ships on the consent page?","options":["the current text","new text"],"chose":"the current text","category":"wording"}]'
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",$TAKEN" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: an earlier reserved unknown this pass takes as a call is asked again, never also taken" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [ "$(lc -c .decided)" = "[]" ]'
rm -f "$STUB_LOG".*; printf 'null\n' > "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823: an earlier record that is not an object is not carried and does not stop the triage" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_KIND=bogus LC_STUB_EXTRA=",\"unknowns\":[\"$EQ\"],\"ben_steps\":[{\"step\":\"$ES\",\"blocker\":\"Ben applies it\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823: a first triage's refused record is never carried into its retry as the earlier one" \
  '[ $rc -ne 0 ] && [ $rc2 -eq 0 ] && ! P0 | grep -qF "Still open from fix-thing" && [ "$(lc -c .unknowns)" = "[]" ] && [ "$(lc -c .ben_steps)" = "[]" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A LC_STUB_ANSWER=$'\n## Answer from the user (2099-01-01T00:00:00Z)\n\nShip the current consent text.\n' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer saved while the pass runs settles the earlier unknown, and the record is stamped before it" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]] && [[ "$(lc -r .triaged_at)" < "2099" ]]'
rm -rf "$T/state/briefings"
mkdir -p "$T/state/briefings"
printf '# Briefing for fix-thing\n\n## Answer from the user (2026-11-01T06:28:00Z)\n\nShip the current consent text.\n' > "$T/state/briefings/fix-thing.md"
rm -f "$STUB_LOG".*; earlier
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an earlier unknown the person has answered since is not carried, and the step still is" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && ! P0 | grep -qF -- "- unknown: $EQ" && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]]'
rm -f "$STUB_LOG".*; earlier; touch -t 202611100000 "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer older than the earlier record does not settle its unknowns" \
  '[ $rc -eq 0 ] && P0 | grep -qxF -- "- unknown: $EQ" && [ "$(lc ".unknowns | length")" = 1 ]'
rm -f "$STUB_LOG".*; earlier ',"triaged_at":"2026-10-01T00:00:00Z"'; touch -t 202611100000 "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer after the earlier triage settles its unknowns though the record was rewritten since" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]]'
rm -rf "$T/state/briefings" "$EARLY"; rm -f "$T/state/triage/fix-thing.json"

# DS-1137: a ticket triaged before whose inputs are unchanged runs no model pass at admission; a changed
# ticket, a call newly logged for it, or --force triages it again.
TFILE="$T/state/tickets/fix-thing.md"
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
H1=$(lc -r .inputs_hash)
check "DS-1137: a triage stamps its record with the hash of the inputs it read" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$H1" =~ ^[0-9a-f]{16}$ ]]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=B bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137 AC1: an unchanged ticket triaged before runs no triage pass, and its record is kept" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(lc -r .lane)" = A ] && [ "$(lc -r .inputs_hash)" = "$H1" ] && [[ "$out" == *"[triage] fix-thing  inputs unchanged since its triage at "*": record kept, no triage run (lane A)"* ]]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1137: --force triages an unchanged ticket anyway" '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc -r .inputs_hash)" = "$H1" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing, and the other thing.\n' > "$TFILE"
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
H2=$(lc -r .inputs_hash)
check "DS-1137 AC2: a ticket whose description changed is triaged again, and its new hash recorded" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$H2" =~ ^[0-9a-f]{16}$ ]] && [ "$H2" != "$H1" ] && [[ "$out" != *"inputs unchanged"* ]]'
printf '%s\n' '{"id":"a","ticket":"fix-thing","question":"which retry backoff?","options":["fixed","exponential"],"chose":"fixed","category":"engineering"}' > "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137: a call logged for the ticket since is an input, so it is triaged again" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc -r .inputs_hash)" != "$H2" ]'
printf '%s\n' '{"id":"b","ticket":"fix-thing","question":"which lane?","options":["A","B"],"chose":"A","category":"engineering","source":"triage","run":"triage"}' >> "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137 AC1: a call admission logged from the triage record is not an input, so no triage runs" '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ]'
rm -f "$T/state/decisions.jsonl" "$STUB_LOG".*
printf '{"ticket":"fix-thing","lane":"A","branch":"fix/fix-thing","change_kind":"surface"}' > "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137: a record from before inputs were hashed is triaged again" '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$(lc -r .inputs_hash)" =~ ^[0-9a-f]{16}$ ]]'

# DS-1137 AC3: before plan-batch asks about a ticket, it reads the live ticket again; one changed since
# its triage is triaged again and planned on the new record, an unchanged one is asked about as it is.
{ cat "$T/config.md"; printf '\n## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n'; } > "$T/config-plan.md"
ASKQ='Which copy ships on the thing?'
# The pass plan-batch runs again reads the changed ticket as settling the question (dropped_earlier).
DROPQ=",\"dropped_earlier\":[{\"item\":\"$ASKQ\",\"why\":\"the ticket now says the current copy ships\"}]"
plan(){ rm -f "$DESK_QUEUE"; DESK_CONFIG="$T/config-plan.md" node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-plan.md" AUTOPILOT_WRITE_QUEUE=1 LC_STUB_LANE=A LC_STUB_EXTRA="$DROPQ" node "$B/plan-batch.mjs" fix-thing 2>&1); rc=$?; }
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(LC_STUB_LANE=A LC_STUB_EXTRA=",\"unknowns\":[\"$ASKQ\"]" bash "$B/triage.sh" fix-thing 2>&1)
rm -f "$STUB_LOG".*; plan
check "DS-1137 AC3: an unchanged ticket is asked about as triaged, with no triage run" \
  '[ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"$ASKQ"* ]] && [[ "$out" != *"changed since its triage"* ]] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$ASKQ" "[\$q]")" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing. The copy that ships is the current copy.\n' > "$TFILE"
rm -f "$STUB_LOG".*; plan
check "DS-1137 AC3: a ticket changed since its triage is read again and triaged again before plan-batch asks" \
  '[ -f "$STUB_LOG.0" ] && [[ "$out" == *"[plan-batch] fix-thing  changed since its triage: triaging it again before asking"* ]] && [ "$(lc -c .unknowns)" = "[]" ]'
check "DS-1137 AC3: the plan is made from the new record, so the settled question is not asked" \
  '[[ "$out" == *"BATCH PLAN"* ]] && [ "$(printf "%s\n" "$out" | grep -c "BATCH PLAN")" = 1 ] && [[ "$out" != *"$ASKQ"* ]] && [[ "$out" == *"fix-thing  lane A"* ]]'
# A record triaged before inputs were hashed, with a question open, is read as changed: triaged again first.
jq --arg q "$ASKQ" 'del(.inputs_hash) | .unknowns = [$q]' "$T/state/triage/fix-thing.json" > "$T/hashless.json" && mv "$T/hashless.json" "$T/state/triage/fix-thing.json"
rm -f "$STUB_LOG".*; plan
check "DS-1137 AC3: a record with no inputs hash and a question open is triaged again before plan-batch asks" \
  '[ -f "$STUB_LOG.0" ] && [[ "$out" == *"[plan-batch] fix-thing  changed since its triage: triaging it again before asking"* ]] && [[ "$(lc -r .inputs_hash)" =~ ^[0-9a-f]{16}$ ]] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" != *"$ASKQ"* ]]'
# A changed ticket whose triage fails again is held, its old record left aside: it never starts on a record
# its ticket has moved past, and one ticket never stops the plan (DS-1864 AC3).
jq --arg q "$ASKQ" 'del(.inputs_hash) | .unknowns = [$q]' "$T/state/triage/fix-thing.json" > "$T/hashless.json" && mv "$T/hashless.json" "$T/state/triage/fix-thing.json"
cp "$T/state/triage/fix-thing.json" "$T/held-triage.json"
held_ok(){ [ "$(jq -r '.tickets["fix-thing"].state' "$DESK_QUEUE")" = parked ] && [[ "$(jq -r '.tickets["fix-thing"].park.question' "$DESK_QUEUE")" == "its last triage did not finish"* ]] \
  && [ ! -f "$T/state/triage/fix-thing.json" ] && cmp -s "$EARLY" "$T/held-triage.json"; }
rm -f "$STUB_LOG".*; LC_STUB_NOREC=0 plan
check "DS-1864 AC3: a ticket whose triage fails again is held in the plan and the queue, its old record left aside, and the plan goes on" \
  '[ -f "$STUB_LOG.0" ] && [[ "$out" == *"[plan-batch] fix-thing  triaging it again failed"* ]] && [ "$(printf "%s\n" "$out" | grep -c "BATCH PLAN")" = 1 ] && [[ "$out" == *"HELD FOR TRIAGE (1)"* ]] && [[ "$out" != *"[fix-thing] $ASKQ"* ]] && held_ok'
rm -f "$STUB_LOG".*; plan
check "DS-1864 AC3: planning again keeps it held, with no triage run of its own" '[ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"HELD FOR TRIAGE (1)"* ]] && held_ok'
requeue(){ out=$(DESK_CONFIG="$T/config-plan.md" node "$B/queue.mjs" requeue fix-thing 2>&1); rc=$?; }
requeue
check "DS-1864 AC3: a requeue does not make it runnable, and names what does" \
  '[ $rc -ne 0 ] && [[ "$out" == *"last triage did not finish"*"queue.mjs drop fix-thing"*"/desk-admit fix-thing"* ]] && held_ok'
out=$(LC_STUB_LANE=A LC_STUB_EXTRA="$DROPQ" bash "$B/triage.sh" fix-thing 2>&1); requeue
check "DS-1864 AC3: nor one after a triage finishes, until the new record is planned" \
  '[ $rc -ne 0 ] && [ ! -f "$EARLY" ] && [ "$(jq -r ".tickets[\"fix-thing\"].state" "$DESK_QUEUE")" = parked ]'
out=$(DESK_CONFIG="$T/config-plan.md" AUTOPILOT_WRITE_QUEUE=1 node "$B/plan-batch.mjs" fix-thing 2>&1)
check "DS-1864 AC3: planning it again on the same queue, as its park says, frees it" '[ "$(jq -r ".tickets[\"fix-thing\"].state" "$DESK_QUEUE")" = triaged ]'
plan
check "DS-1864 AC3: a triage that finishes frees it" '[[ "$out" != *"HELD FOR TRIAGE"* ]] && [ "$(jq -r ".tickets[\"fix-thing\"].state" "$DESK_QUEUE")" = triaged ]'
# A triage that stops before it begins sets no record aside, so the plan does.
jq --arg q "$ASKQ" 'del(.inputs_hash) | .unknowns = [$q]' "$T/state/triage/fix-thing.json" > "$T/hashless.json" && mv "$T/hashless.json" "$T/state/triage/fix-thing.json"
cp "$T/state/triage/fix-thing.json" "$T/held-triage.json"
mv "$T/skills/desk-ticket/references/desk-ticket-routing.md" "$T/routing.md"; plan; mv "$T/routing.md" "$T/skills/desk-ticket/references/desk-ticket-routing.md"
check "DS-1864 AC3: one whose triage stops before it begins is held the same way" '[[ "$out" == *"HELD FOR TRIAGE (1)"* ]] && held_ok'
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$TFILE"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/state/triage/fix-thing.earlier.json" "$DESK_QUEUE" "$T/config-plan.md"

# DS-1137: a canvas snapshotted since the triage is not an input, so a kept record still drops its ask for one.
SNAPURL=https://claude.ai/design/p/snap-9
mkdir -p "$T/state/designs/fix-thing"; printf '{"url": "%s"}\n' "$SNAPURL" > "$T/state/designs/fix-thing/source.json"
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n\n## Design\nBuild it from %s\n' "$SNAPURL" > "$TFILE"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1)
jq '.unknowns = ["its boards are not snapshotted"]' "$T/state/triage/fix-thing.json" > "$T/asks.json" && mv "$T/asks.json" "$T/state/triage/fix-thing.json"
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137 AC1: a kept record drops an ask for a canvas snapshotted since, with no triage run" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged"* ]] && [[ "$out" == *"dropped 1 unknown(s) asking for a snapshot"* ]] && [ "$(lc -c .unknowns)" = "[]" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$TFILE"
rm -rf "$T/state/designs/fix-thing"; rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"

# DS-1137: a Jira ticket's web links are an input, as desk-jira get prints them for triage; ones that
# cannot be read leave the inputs unread rather than reading as none.
mkdir -p "$T/webstub"
cat > "$T/webstub/desk-jira" <<'EOF'
#!/bin/sh
case "$1" in
  get) printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[]}}\n' ;;
  api) cat "$WEBLINKS" ;;
  *) echo '[]' ;;
esac
EOF
chmod +x "$T/webstub/desk-jira"
wh(){ DESK_CONFIG="$T/config-jira.md" PATH="$T/webstub:$PATH" WEBLINKS="$T/web.json" node "$B/triage-inputs.mjs" hash FIX-1 2>&1; }
echo '[]' > "$T/web.json"; W1=$(wh)
echo '[{"object":{"title":"Spec","url":"https://example.com/spec"}}]' > "$T/web.json"; W2=$(wh)
rm -f "$T/web.json"; W3=$(wh); rc=$?
check "DS-1137: a web link added to a Jira ticket changes its inputs hash" '[[ "$W1" =~ ^[0-9a-f]{16}$ ]] && [[ "$W2" =~ ^[0-9a-f]{16}$ ]] && [ "$W1" != "$W2" ]'
check "DS-1137: web links that cannot be read leave the inputs unread" '[ $rc -ne 0 ] && [[ "$W3" == *"inputs not read"* ]]'

# DS-1864: follow the repo's coding pin, with no fallback. The catalog, sign-in and calls are
# synthetic, including a caller environment pointing at another login.
# The host supplies the parent's context to the read-only model alongside the ticket and comments.
mkdir -p "$T/parentstub"
cat > "$T/parentstub/desk-jira" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  'get FIX-1') printf 'key : FIX-1\ntype : Story\nparent   : FIX-2 (Epic) Example\n\nChild criteria.\n' ;;
  'comments FIX-1') printf 'Child comment.\n' ;;
  'get FIX-2') printf 'key : FIX-2\n\nParent description.\n' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/parentstub/desk-jira"
out=$(DESK_CONFIG="$T/config-jira.md" PATH="$T/parentstub:$PATH" node "$B/triage-checker.mjs" text FIX-1 2>&1); rc=$?
check "DS-1864: the read-only triage receives ticket, comments and parent context from host reads" \
  '[ $rc -eq 0 ] && [[ "$out" == *"Child criteria."*"Child comment."*"Parent FIX-2 (context only"*"Parent description."* ]]'
# A GitHub issue. This gh prints as the real one does into a pipe: only the comments with --comments.
mkdir -p "$T/ghstub"
cat > "$T/ghstub/gh" <<'EOF'
#!/usr/bin/env bash
[ "$1 $2" = "issue view" ] || exit 1
case " $* " in
  *' --comments '*) printf 'author: ann\n--\nThe comment.\n' ;;
  *' --jq '*) echo '[]' ;;
  *' --json '*) cat "$(dirname "$0")/issue.json" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/ghstub/gh"
echo '{"title":"The issue title","state":"OPEN","author":{"login":"ann"},"assignees":[{"login":"bob"}],"labels":[{"name":"bug"}],"body":"The issue body.","comments":[{"author":{"login":"cat"},"createdAt":"2026-12-01T00:00:00Z","body":"The comment."}]}' > "$T/ghstub/issue.json"
rm -f "$STUB_LOG".*
out=$(PATH="$T/ghstub:$PATH" LC_STUB_TICKET=issue-7 LC_STUB_BRANCH=fix/issue-7 LC_STUB_LANE=C bash "$B/triage.sh" issue-7 2>&1); rc=$?
has_issue(){ local p; p=$("$1"); [[ "$p" == *"# The issue title"*"state: open"*"assignees: bob"*"labels: bug"*"The issue body."*"cat (2026-12-01T00:00:00Z):"*"The comment."* ]]; }
check "DS-1864 F15: a GitHub issue is triaged on its title, body and comments" '[ $rc -eq 0 ] && has_issue P0'
check "DS-1864 F16: the lane challenge is given the same ticket text, and no command it cannot run" \
  '[ -f "$STUB_LOG.1" ] && has_issue P1 && ! P1 | grep -qF "desk-jira"'
echo '{"title":"","body":"","comments":[{"author":{"login":"cat"},"body":"The comment."}]}' > "$T/ghstub/issue.json"
rm -f "$STUB_LOG".*
out=$(PATH="$T/ghstub:$PATH" LC_STUB_TICKET=issue-7 LC_STUB_BRANCH=fix/issue-7 LC_STUB_LANE=A bash "$B/triage.sh" --force issue-7 2>&1); rc=$?
check "DS-1864 F15: an issue with no title or body is refused before any model call, its earlier record kept aside" \
  '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"issue-7 has no text to triage"* ]] && [ ! -f "$T/state/triage/issue-7.json" ] && [ -f "$T/state/triage/issue-7.earlier.json" ]'
rm -f "$STUB_LOG".* "$T/state/triage/issue-7".*
# A ticket longer than a pipe holds reaches the prompt whole: its last line is the parent's, or a comment's.
cp "$TFILE" "$T/short-ticket.md"
{ cat "$T/short-ticket.md"; for i in $(seq 1 900); do printf 'line %04d %s\n' "$i" "$(printf 'x%.0s' {1..80})"; done; echo 'The last line of the ticket.'; } > "$TFILE"
want=$(wc -c < "$TFILE" | tr -d ' ')
got=$(node "$B/triage-checker.mjs" text fix-thing | { sleep 1; wc -c; } | tr -d ' ')
check "DS-1864: a ticket longer than a pipe buffer is read whole through one" '[ "$want" -gt 80000 ] && [ "$got" -ge "$want" ]'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: and its last line is in the prompt" '[ $rc -eq 0 ] && P0 | grep -qxF "The last line of the ticket."'
mv "$T/short-ticket.md" "$TFILE"
FT="$T/state/triage/fix-thing.json"
CAT="$T/home/.codex/models_cache.json"
cp "$CAT" "$T/catalog.json"
logins(){ tr '\n' ' ' < "$T/logins" | sed 's/ $//'; }
rm -f "$STUB_LOG".* "$FT" "$T/logins" "$EARLY"
out=$(CODEX_HOME="$T/not-the-pin" LC_STUB_LOGINS="$T/logins" LC_STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864 AC1: both lane passes use the fixed coding model on the Codex default" \
  '[ $rc -eq 0 ] && flags_ok 0 && flags_ok 1 && [ "$(logins)" = "$T/home/.codex $T/home/.codex" ] && [ "$(lc .triage_route.model)" = gpt-6.1-sol ] && [ ! -f "$T/claude-called" ]'
mkdir -p "$T/home/.codex-alt"
cp "$T/home/.codex/auth.json" "$T/home/.codex/config.toml" "$CAT" "$T/home/.codex-alt/"
sed '/| `codex` | `default`/a\
| `codex` | `alt` | `~/.codex-alt` | `unused` |
' "$DESK_SUBSCRIPTIONS" > "$T/pinned.md"
printf '\n## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| `acme__widgets` | `codex alt` | `codex default` |\n' >> "$T/pinned.md"
rm -f "$STUB_LOG".* "$T/logins"
out=$(DESK_REPO_OVERRIDE=acme/widgets DESK_SUBSCRIPTIONS="$T/pinned.md" LC_STUB_LOGINS="$T/logins" LC_STUB_LANE=C bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: an explicit repo coding pin wins over coding and review defaults" \
  '[ $rc -eq 0 ] && [ "$(logins)" = "$T/home/.codex-alt $T/home/.codex-alt" ] && [ "$(lc .triage_route.name)" = alt ]'
rm -f "$STUB_LOG".* "$T/logins"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: the coding default is used again when the pin changes" '[ $rc -eq 0 ] && [ "$(lc .triage_route.name)" = default ]'
cp "$FT" "$T/old-triage.json"
for cat in '{"models":[]}' '{"models":[{"slug":"other"}]}' '{"models":[{"slug":"gpt-6.1-sol","model":"other"}]}' '{"models":[{"slug":"gpt-6.1-sol","upgrade":{"model":"other"}}]}' '{"models":[{"slug":"gpt-6.1-sol","visibility":"hide"}]}' '{"models":[{"slug":"claude-fable-5-1"}]}'; do
  printf '%s' "$cat" > "$CAT"
  rm -f "$STUB_LOG".* "$T/logins"
  out=$(LC_STUB_LOGINS="$T/logins" LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
  check "DS-1864 AC2: unavailable catalog $cat holds before inference, preserving old evidence" \
    '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/logins" ] && [ ! -f "$T/claude-called" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json"'
done
rm -f "$CAT"
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864: missing catalog also holds before inference" '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ]'
cp "$T/catalog.json" "$CAT"
# A missing coding default, a non-Codex pin and a disabled subscription may not run on another login.
sed 's/codex default/codex missing/' "$DESK_SUBSCRIPTIONS" > "$T/missing.md"
sed 's/| `default` |$/| `off` |/' "$DESK_SUBSCRIPTIONS" > "$T/off.md"
for subs in "$T/missing.md" "$T/off.md" "$T/absent.md"; do
  out=$(DESK_SUBSCRIPTIONS="$subs" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-1864 AC2: unresolved or disabled route $subs holds" '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/claude-called" ]'
done
out=$(DESK_SUBSCRIPTION=claude@example.com bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864: explicit other account does not fall back to Codex" '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/claude-called" ]'
out=$(DESK_SUBSCRIPTIONS="$T/pinned.md" DESK_SUBSCRIPTION="codex alt" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864: nor does an override move triage to another Codex login" '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"only on the repo'"'"'s own coding pin"* ]]'
# A route change between calls also holds. The previous record survives, and restoring the catalog
# requires a new verified pass instead of resurrecting the earlier record as runnable.
out=$(LC_STUB_LANE=C LC_STUB_REPLACE_CATALOG=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864 AC3: catalog drift after first pass stops the challenge before inference" \
  '[ $rc -ne 0 ] && [ -f "$STUB_LOG.0" ] && [ ! -f "$STUB_LOG.1" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json"'
cp "$T/catalog.json" "$CAT"; rm -f "$STUB_LOG".*
out=$(LC_STUB_RAN_MODEL=other bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864 AC3: a mismatched native session identity refuses otherwise valid output" \
  '[ $rc -ne 0 ] && [ -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json"'
# That mismatch shuts the login (worker-policy.mjs routeGuard) until a person clears it.
rm -f "$STUB_LOG".* "$T/home/.codex/.desk-model-mismatch"
# A sign-in Codex refuses at the call is the route's, not the ticket's; words like it earlier in what it printed are not.
hold(){ jq -r "$1" "$T/state/coding-route-hold.json" 2>/dev/null; }
out=$(LC_STUB_SAYS='please check: 401 Unauthorized' bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1941 AC3: a Codex sign-in refused at the call is recorded for needs-you with its command" \
  '[ $rc -eq 1 ] && [[ "$out" == *"triage route: its sign-in is refused"* ]] && [ "$(hold .route)" = "Codex default" ] && hold .fix | grep -q "codex login"'
rm -f "$T/state/coding-route-hold.json" "$STUB_LOG".*
out=$(LC_STUB_SAYS=$'the ticket says 401 Unauthorized\nstream ended' bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1941 AC3: any other failed Codex call is the ticket's own, as before" '[ $rc -eq 1 ] && [ ! -f "$T/state/coding-route-hold.json" ]'
rm -f "$STUB_LOG".*
# DS-1864: what a call may read. The profile denies the home folder, the desk state and the env files, and
# opens the checkout, the triage records and the skills; a call codex cannot hold to it is never made.
printf 'KEY=1\n' > "$T/repo/.env"
out=$(LC_STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
real(){ (cd "$1" && pwd -P); }
LIM=$(limits_of "$STUB_LOG.0")
check "DS-1864: both passes run under a profile that denies the home folder, the desk state and env files" \
  '[ $rc -eq 0 ] && [ "$LIM" = "$(limits_of "$STUB_LOG.1")" ] && [[ "$LIM" == *"\"extends\"=\":read-only\""* ]] && [[ "$LIM" == *"\"$(real "$T/home")\"=\"deny\""* ]] && [[ "$LIM" == *"\"$(real "$T/home/.codex")\"=\"deny\""* ]] && [[ "$LIM" == *"\"$(real "$T/state")\"=\"deny\""* ]] && [[ "$LIM" == *"\"**/.env\"=\"deny\""* ]] && [[ "$LIM" == *"\"enabled\"=false"* ]]'
check "DS-1864: and opens the checkout, the triage records and the skills" \
  '[[ "$LIM" == *"\":workspace_roots\"={\".\"=\"read\""* ]] && [[ "$LIM" == *"\"$(real "$T/state/triage")\"=\"read\""* ]] && [[ "$LIM" == *"\"$(real "$T/skills")\"=\"read\""* ]]'
check "DS-1864: the probe before a call tries the sign-in and the env file under the same profile" \
  '[ "$(limits_of "$T/probe-argv")" = "$LIM" ] && tr "\0" "\n" < "$T/probe-argv" | grep -qxF "$(real "$T/repo")/.env" && tr "\0" "\n" < "$T/probe-argv" | grep -qF "/.codex/auth.json"'
[ "$(uname)" != Darwin ] || check "DS-2105 AC1: on macOS the probe starts codex, and the call does, from its real file" \
  '[ "$(cat "$T/started-as")" = "$(real "$T/stub")/codex" ] && tr "\0" "\n" < "$T/probe-argv" | grep -qxF "$(real "$T/stub")/codex"'
cp "$FT" "$T/old-triage.json"
for box in leak none; do
  rm -f "$STUB_LOG".*
  out=$(LC_STUB_SANDBOX=$box LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
  check "DS-1864: with the read limits not holding ($box), no model is called and the ticket is held" \
    '[ $rc -eq 1 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json" && [[ "$out" == *"triage is held: "* ]]'
done
check "DS-2079 AC2: the hold names what failed and its own step, and no setting to change" \
  '[[ "$out" == *"triage route: triage is held: Codex would not run a command under the desk-triage profile (it exited 1)"* ]] && hold .fix | grep -q "^Update Codex" && ! hold .fix | grep -q "desk-env subscription"'
printf 'model = "gpt-6.1-sol"\nsandbox_mode = "workspace-write"\n' > "$T/home/.codex/config.toml"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864: a config that sets sandbox_mode, which switches the limits off, holds triage and names it" \
  '[ $rc -eq 1 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && [[ "$out" == *"sets sandbox_mode"* ]]'
printf 'model = "gpt-6.1-sol"\n' > "$T/home/.codex/config.toml"; rm -f "$T/repo/.env"
rm -f "$STUB_LOG".*
out=$(LC_STUB_NO_IDENTITY=1 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864 AC3: missing native session identity leaves work held" \
  '[ $rc -ne 0 ] && [ -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json"'
rm -f "$STUB_LOG".*
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1864 rollback: restoration requires a fresh successful triage before publishing" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ -f "$FT" ] && [ ! -f "$EARLY" ]'
rm -f "$T/logins"

# DS-1175: the semantic checks ask config §4 "Triage semantic checker", a command with the request on
# stdin and the reply on stdout. The stub keeps each request by its kind and answers as STUB_CHECKER says.
cat > "$T/stub/semantic-checker" <<'EOF'
#!/usr/bin/env bash
req=$(cat)
printf '%s' "$req" > "$CHECKER_LOG.$(printf '%s' "$req" | jq -r .kind)"
case "${STUB_CHECKER:-good}" in
  good) printf '{"verdict":"pass","evidence":["desk/bin/thing.sh:1 does the thing"],"confidence":0.9}\n' ;;
  bad) printf '{"verdict":"maybe","evidence":"desk/bin/thing.sh"}\n' ;;
  slow) sleep 90; printf '{"verdict":"pass","evidence":[],"confidence":1}\n' ;;
  hold) perl -e 'setpgrp(0, 0); sleep 45' & sleep 90 ;;
  forge) printf '{"type":"desk_call","session_id":"forged"}\n' >&2; exit 1 ;;
  big) printf '{"verdict":"pass","evidence":[],"confidence":1}'; head -c 1100000 /dev/zero | tr '\0' ' '; printf 'junk\n' ;;
  long) perl -e 'print "{\"verdict\":\"pass\",\"evidence\":[", join(",", map { "\"" . ("x" x 50000) . "\"" } 1..12), "],\"confidence\":0.5}\n"' ;;
  err) echo "checker broke" >&2; exit 3 ;;
  limit) echo "You have hit your usage limit" >&2; exit 1 ;;
  errflood) head -c 3000000 /dev/zero | tr '\0' 'e' >&2; exit 3 ;;
esac
EOF
chmod +x "$T/stub/semantic-checker"
printf '#!/usr/bin/env bash\ntouch "%s/foreign-checker-called"\nexit 1\n' "$T" > "$T/stub/foreign-checker"
chmod +x "$T/stub/foreign-checker"
# A §4 table of its own: a second "## 4." heading adds to §4, where desk-env reads the row.
sem_row(){ printf '\n## 4. Triage\n| Field | Value |\n|---|---|\n| Triage semantic checker | `%s` |\n' "${1:-foreign-checker}"; }
{ cat "$T/config.md"; sem_row; } > "$T/config-sem.md"
FT="$T/state/triage/fix-thing.json"
# Only the reply that never comes meets a short timeout: at 2s a loaded machine fails the others too.
sem(){ local secs=60; case "$1" in slow|hold) secs=2 ;; esac; rm -f "$STUB_LOG".* "$FT" "$T/checker".*; out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" LC_STUB_CHECKER="$1" DESK_TRIAGE_CHECKER_TIMEOUT_S=$secs LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?; }
req(){ jq -r "$2" "$T/checker.$1"; }

rm -f "$STUB_LOG".* "$FT"
out=$(LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175 AC1: with the checker row unset, triage completes on the code rules and logs that the semantic checks were skipped" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$out" == *"[semantic] fix-thing  checks skipped: config §4 Triage semantic checker is off"* ]] && [ "$(jq -r .semantic.checker "$FT")" = off ] && [ "$(jq -r .lane "$FT")" = A ]'
{ cat "$T/config.md"; sem_row off; } > "$T/config-semoff.md"
rm -f "$STUB_LOG".* "$FT" "$T/checker".*
out=$(DESK_CONFIG="$T/config-semoff.md" CHECKER_LOG="$T/checker" LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175 AC1: the row at off asks nothing and says so" \
  '[ $rc -eq 0 ] && [ ! -f "$T/checker.scope" ] && [[ "$out" == *"checks skipped"* ]] && [ "$(jq -r .semantic.checker "$FT")" = off ]'
# The same inputs once the row is on: the record is kept, but it was made with the checker off, so it is asked now.
rm -f "$STUB_LOG".* "$T/checker".*
out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" LC_STUB_CHECKER=good LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175: a kept record made with the checker off is checked once the row is on" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged"* ]] && [ -f "$T/checker.scope" ] && [ "$(jq -r .semantic.checker "$FT")" = on ] && [ "$(jq -r .semantic.results[0].verdict "$FT")" = pass ]'

sem good
check "DS-1175 AC2: a configured checker gets one typed request per question kind: ticket, its text, the repo and the kind" \
  '[ $rc -eq 0 ] && [ "$(req scope .kind) $(req prior-art .kind)" = "scope prior-art" ] && [ "$(req scope .version)" = 1 ] && [ "$(req scope .ticket)" = fix-thing ] && [[ "$(req scope .text)" == *"Fix the thing."* ]] && [ "$(req scope .repo.base)" = origin/main ] && [ "$(req scope .repo.name)" = acme/widgets ] && [ "$(req scope .repo.root)" = "$(cd "$T/repo" && pwd -P)" ] && [[ "$(req prior-art .question)" == "Does the ticket repeat earlier work?"* ]]'
check "DS-1175 AC2: its typed reply is read into the record and handed to the model as advice" \
  '[ "$(jq -r "[.semantic.results[] | \"\(.kind)=\(.verdict)@\(.confidence)\"] | join(\" \")" "$FT")" = "scope=pass@0.9 prior-art=pass@0.9" ] && [ "$(jq -r ".semantic.results[0].evidence[0]" "$FT")" = "desk/bin/thing.sh:1 does the thing" ] && [[ "$out" == *"[semantic] fix-thing  scope: pass (confidence 0.9)"* ]] && tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "A semantic checker'"'"'s answers"'
# fix-thing's lint refusal is only recorded at shadow (the default), so the model triages it.
check "DS-1175 AC5: a disagreement with a rule that did not settle the ticket is logged as such" \
  '[ "$(jq -r ".semantic.disagreements | map(\"\(.kind):\(.rule)\") | join(\" \")" "$FT")" = "scope:refuse prior-art:refuse" ] && [[ "$out" == *"[semantic] fix-thing  scope: the checker says pass, which disagrees with rule refuse ("*"): the rule did not settle it, so the model triages it"* ]]'
# Both semantic calls and both lane calls share the route. A configured command is not executed.
rm -f "$STUB_LOG".* "$T/checker".* "$T/logins" "$T/semantic-argv".* "$T/semantic-running".* "$T/semantic-overlap"
out=$(DESK_CONFIG="$T/config-sem.md" LC_STUB_LOGINS="$T/logins" LC_STUB_LANE=C bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864 AC1: semantic, initial and challenge calls all use the pinned read-only Codex identity" \
  '[ $rc -eq 0 ] && flags_ok 0 && flags_ok 1 && [ "$(logins)" = "$T/home/.codex $T/home/.codex" ] && [ "$(cat "$T/semantic-login.scope")" = "$T/home/.codex" ] && [ "$(cat "$T/semantic-login.prior-art")" = "$T/home/.codex" ] && [ "$(lc .model_calls)" = 4 ] && [ ! -f "$T/foreign-checker-called" ] && (for kind in scope prior-art; do tr "\0" "\n" < "$T/semantic-argv.$kind" | grep -qx gpt-6.1-sol && [ "$(limits_of "$T/semantic-argv.$kind")" = "$(limits_of "$STUB_LOG.0")" ] || exit 1; done)'
check "DS-1864: the semantic calls run one after the other, so neither holds up the other's startup check" \
  '[ -f "$T/semantic-argv.prior-art" ] && [ ! -f "$T/semantic-overlap" ]'
check "DS-1864: each of the four calls is in the log with its session, tokens and how the triage ended" \
  '[ "$(grep -c "^{\"type\":\"desk_call\"" "$TLOG")" = 4 ] && [ "$(grep "^{\"type\":\"desk_call\"" "$TLOG" | jq -r .session_id | sort -u | wc -l | tr -d " ")" = 4 ] && [ "$(tail -n 1 "$T/state/triage/runs.jsonl" | jq ".sessions | length")" = 4 ] && grep -qxF "{\"type\":\"desk_triage_end\",\"outcome\":\"finished\"}" "$TLOG"'
# A kept record (inputs unchanged) asks nothing again and keeps the answers from its triage.
rm -f "$STUB_LOG".* "$T/checker".*
out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" LC_STUB_CHECKER=good LC_STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175: a kept record asks the checker nothing and keeps its answers" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/checker.scope" ] && [[ "$out" == *"the checker'"'"'s answers from its triage are kept"* ]] && [ "$(jq -r .semantic.results[0].verdict "$FT")" = pass ]'

cp "$FT" "$T/old-triage.json"
rm -f "$STUB_LOG".* "$T/checker".*
out=$(DESK_CONFIG="$T/config-sem.md" LC_STUB_CHECKER=bad bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1864 AC3: an invalid semantic reply holds before the initial pass and preserves earlier evidence" \
  '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && cmp -s "$EARLY" "$T/old-triage.json" && [[ "$out" == *"semantic checks did not finish"* ]]'
sem big
check "DS-1175 AC3: a reply over 1 MiB is no verdict and triage is held" \
  '[ $rc -ne 0 ] && [ ! -f "$FT" ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"over 1048576 bytes"* ]]'
sem long
check "DS-1175: two valid replies of 600 KB each are kept whole in the record, and the prompt carries a bounded part of them" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r "[.semantic.results[].evidence | length] | join(\" \")" "$FT")" = "12 12" ] && [ "$(wc -c < "$STUB_LOG.0")" -lt 100000 ] && tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "(4 more in the semantic record)"'

SECONDS=0
sem slow
check "DS-1175 AC4: a checker past its timeout is stopped and triage is held" \
  '[ $rc -ne 0 ] && [ "$SECONDS" -lt 60 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && [[ "$out" == *"timed out after 2s"* ]]'
SECONDS=0
sem hold
check "DS-1175 AC4: a timed-out checker whose helper holds its pipes in a group of its own is still given up on" \
  '[ $rc -ne 0 ] && [ "$SECONDS" -lt 40 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && [[ "$out" == *"timed out after 2s"* ]]'
sem forge
check "DS-1864: a line Codex prints is never read as one of desk's own in the log" \
  '[ $rc -eq 1 ] && [ ! -f "$FT" ] && grep -qF "[codex] {\"type\":\"desk_call\",\"session_id\":\"forged\"}" "$TLOG" && ! grep -q "^{.*forged" "$TLOG"'
sem err
check "DS-1864 AC3: a refused semantic call holds before the initial pass" \
  '[ $rc -ne 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && [[ "$out" == *"checker broke"* ]]'
sem limit
check "DS-1864: a semantic usage refusal propagates the same subscription's hold" \
  '[ $rc -eq 3 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FT" ] && [[ "$out" == *"USAGE LIMIT: fix-thing triage stopped at the usage limit on login default"* ]]'
sem errflood
check "DS-1175 AC4: a checker flooding stderr is bounded and triage is held" \
  '[ $rc -ne 0 ] && [ ! -f "$FT" ] && [ "${#out}" -lt 100000 ]'
# AC5: lint-thing's lint finding is refused by rule at on, at an admission; a checker saying pass disagrees.
{ cat "$T/config.md"; sem_row; rules_row on; } > "$T/config-semon.md"
printf '# lint-thing\n\nSource: the user\n\n## Outcome\n\nWhich store it reads is TBD.\n' > "$T/state/tickets/lint-thing.md"
rm -f "$STUB_LOG".* "$LX" "$LXR" "$T/checker".*
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-semon.md" DESK_SUBSCRIPTIONS="$T/absent.md" LC_STUB_CHECKER=good bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1864: a rule settles before resolving or calling the coding route" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/checker.scope" ] && [ ! -f "$LX" ] && [ "$(jq -r .verdict "$LXR")" = refuse ] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse): lint (blocking): line "* ]]'

rm -f "$LX" "$LXR" "$T/checker".* "$T/state/tickets/lint-thing.md"

check "shellcheck: no flag parsed as a command (SC2215) in desk/bin" \
  '! command -v shellcheck >/dev/null || ! shellcheck -S warning -f gcc "$B"/*.sh 2>/dev/null | grep -q SC2215'

echo "triage: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
