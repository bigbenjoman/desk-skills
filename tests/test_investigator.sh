#!/usr/bin/env bash
# suite: investigator (a headless investigator diagnoses a Sentry issue and files an expedited Bug, or records why not)
# layer: L2
# investigator.mjs with a fake curl standing in for Sentry's API behind the real `desk-env sentry api`,
# a fake claude that answers with $T/claude.result (and runs while $T/hold exists), a fake desk-jira
# and a fake intake.mjs push; then sentry-watch.mjs settling what it wrote. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/investigator.XXXXXX")"; T="$(cd "$T" && pwd -P)"
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
trap 'stop_drivers "$T"; rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/bin" "$T/fakes" "$T/state" "$T/sentry" "$T/no-skills"
export HOME="$T/home"
unset DESK_CONFIG DESK_REPO_DIR DESK_REPO_ROOT DESK_SLUG DESK_STATE DESK_DEFAULT_BRANCH DESK_GH_REPO \
  AUTOPILOT_DRY_RUN AUTOPILOT_BASE_PUSH_APPROVED AUTOPILOT_USER_APPROVED DESK_DIGEST_DIR DESK_BATCH CLAUDE_CODE_SESSION_ID DESK_AUTOPILOT_WORKER
export DESK_CONFIG_ROOT="$T/cfg" DESK_REPO_OVERRIDE=acme/widgets DESK_HOME="$T/desk" \
  DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json" DESK_SKILLS_DIR="$T/no-skills"
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

# origin has a commit the local checkout has not fetched, so the code read is origin's, not the checkout's.
g(){ git -c user.name=t -c user.email=t@example.invalid -c init.defaultBranch=main "$@"; }
g init -q --bare "$T/origin.git"
g clone -q "$T/origin.git" "$T/seed" 2>/dev/null
mkdir -p "$T/seed/src"; printf 'export const total = (xs) => xs.reduce((a, x) => a + x.price, 0);\n' > "$T/seed/src/cart.js"
g -C "$T/seed" add -A; g -C "$T/seed" commit -qm one; g -C "$T/seed" push -q origin HEAD:main
g clone -q "$T/origin.git" "$T/repo" 2>/dev/null
printf 'export const total = (xs) => xs.reduce((a, x) => a + (x?.price ?? 0), 0); // origin\n' > "$T/seed/src/cart.js"
g -C "$T/seed" commit -qam two; g -C "$T/seed" push -q origin HEAD:main
SHA=$(git -C "$T/seed" rev-parse HEAD)

TOKEN="sntrys_fake$((RANDOM))"
printf '%s\n' "$TOKEN" > "$T/sentry-token"; chmod 600 "$T/sentry-token"
UO_DEFAULT='`P0` `P1`'
config(){ mkdir -p "$T/cfg/repos/acme__widgets"; cat > "$T/cfg/repos/acme__widgets/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
| \`sentry-read\` | Sentry issues | \`ask\` | \`yes\` |
| \`investigator-run\` | Start an investigator | \`ask\` | \`yes\` |
| \`jira-create\` | Create a ticket | \`yes\` | \`${JIRA_CREATE:-yes}\` |
| \`jira-comment\` | Comment | \`yes\` | \`yes\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Sentry anomaly rule | \`none\` | \`is:unresolved level:error; events >= 10; users >= 2\` |
| Investigations per day | \`3\` | \`5\` |
| Investigator labels | \`sentry\` | \`sentry\` \`autopilot\` |
| Expedite label | \`none\` | \`expedite\` |
| Batches run by | \`supervisor\` | \`supervisor\` |

## 4. Tracker, tools and team
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Jira project | \`DS\` |
| Priority | \`customfield_10207\` \`P0\` \`P1\` \`P2\` \`P3\` |
| Priorities only you set | ${USER_ONLY:-$UO_DEFAULT} |
| Size field | \`customfield_10208\` |
| Sentry org | \`acme\` |
| Sentry projects | \`web\` |
| Sentry environment | \`production\` |
| Sentry token file | \`$T/sentry-token\` |
EOF
}

# Sentry: the issue and its latest event. The event carries personal data in its exception, request,
# user and breadcrumbs, none of which may reach the session's prompt or Jira.
cat > "$T/fakes/curl" <<EOF
#!/bin/sh
cat > /dev/null
for a; do url="\$a"; done
echo "\$url" >> "$T/curl.calls"
case "\$url" in
  https://sentry.io/api/0/organizations/acme/issues/*/events/latest/) cat "$T/sentry/event.json" ;;
  https://sentry.io/api/0/organizations/acme/issues/\?*) cat "$T/sentry/issues.json" ;;
  https://sentry.io/api/0/organizations/acme/issues/*/) cat "$T/sentry/issue.json" ;;
  *) echo '{"detail":"not found"}'; exit 22 ;;
esac
EOF
echo '[]' > "$T/sentry/issues.json"
issue(){ printf '{"id":"%s","shortId":"WEB-%s","title":"TypeError: Cannot read properties of undefined (reading '"'"'price'"'"')","culprit":"src/cart.js in total","level":"error","permalink":"https://acme.sentry.io/issues/%s/","count":"%s","userCount":%s,"firstSeen":"2026-12-07T10:00:00Z","lastSeen":"2026-12-08T09:30:00Z"}\n' "$1" "$1" "$1" "${2:-50}" "${3:-5}" > "$T/sentry/issue.json"; }
cat > "$T/sentry/event.json" <<'EOF'
{"platform":"javascript","tags":[{"key":"environment","value":"production"},{"key":"browser","value":"Chrome 131"},{"key":"user","value":"email:carol@example.com"},{"key":"url","value":"https://shop.example/cart?session=abc123"}],
 "user":{"email":"carol@example.com","ip_address":"198.51.100.23"},
 "entries":[
  {"type":"exception","data":{"values":[{"type":"TypeError","value":"Cannot read properties of undefined (reading 'price') at @src/cart.js for bob@example.com from 203.0.113.9 with Authorization: Bearer sekrit-token-123456",
    "stacktrace":{"frames":[{"function":"total","filename":"src/cart.js","lineNo":1,"colNo":40,"inApp":true,"context":[[1,"export const total = (xs) => xs.reduce((a, x) => a + x.price, 0);"]],"vars":{"email":"dave@example.com"}}]}}]}},
  {"type":"request","data":{"url":"https://shop.example/cart","data":{"password":"hunter2-request-body"},"headers":[["Authorization","Basic cmVxdWVzdC1oZWFkZXI="],["Cookie","sid=cookie-value-999"]]}},
  {"type":"breadcrumbs","data":{"values":[{"message":"login erin@example.com"}]}}
 ]}
EOF

# claude: records where it ran, its arguments and its settings, then answers with $T/claude.result
# (the JSON payload) as a result line costing $0.42, after $T/hold is gone.
cat > "$T/fakes/claude" <<EOF
#!/bin/sh
echo started >> "$T/claude.calls"
pwd > "$T/claude.cwd"
cat src/cart.js > "$T/claude.saw" 2>/dev/null
for a; do printf '%s\n' "\$a"; done > "$T/claude.args"
echo "\${CLAUDE_CODE_DISABLE_FILE_MENTIONS:-unset}" > "$T/claude.plain"
while [ -f "$T/hold" ]; do sleep 0.1; done
node -e 'const p = require("fs").readFileSync(process.argv[1], "utf8").trim(); console.log(JSON.stringify({ type: "result", total_cost_usd: 0.42, result: "Read the code.\\nINVESTIGATOR_RESULT: " + p }))' "$T/claude.result"
EOF
# desk-jira: logs each call; search answers $T/jira.search; lint fails while $T/lint.fails exists;
# create keeps the body it was given and makes DS-77, then fails after printing it while
# $T/create.fails exists (its read-back cut off); comment keeps its body.
cat > "$T/fakes/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira.calls"
echo "worker=\${DESK_AUTOPILOT_WORKER:-}" >> "$T/jira.env"
case "\$1" in
  search) cat "$T/jira.search" ;;
  lint) cp "\$2" "$T/linted.md"; if [ -f "$T/lint.fails" ]; then echo "BLOCKING: Acceptance criteria missing"; exit 1; fi; echo "lint: clean" ;;
  create) cp "\$4" "$T/created.md"; echo "created DS-77 https://acme.atlassian.net/browse/DS-77"; if [ -f "$T/create.fails" ]; then echo "read-back timed out" >&2; exit 1; fi ;;
  comment) cp "\$3" "$T/comment.md"; echo "commented on \$2" ;;
  *) exit 2 ;;
esac
EOF
echo '{"issues":[]}' > "$T/jira.search"
chmod +x "$T/fakes/"*
export PATH="$T/fakes:$PATH"

cp "$B/investigator.mjs" "$B/sentry-watch.mjs" "$T/bin/"
# intake push: admits the ticket, or answers what $T/push.says holds, exiting with its code.
cat > "$T/bin/intake.mjs" <<EOF
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
appendFileSync('$T/push.calls', process.argv.slice(2).join(' ') + '\\n');
const r = existsSync('$T/push.says') ? JSON.parse(readFileSync('$T/push.says', 'utf8')) : { code: 0, lines: ['intake: ' + process.argv[3] + ' admitted, expedited'] };
console.log(JSON.stringify(r));
process.exitCode = r.code;
EOF
# shellcheck source=link_bin.sh
. "$S/link_bin.sh"
link_bin "$B" "$T/bin"

count(){ if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
waitfor(){ local n=0; while [ $n -lt 150 ]; do eval "$1" && return 0; sleep 0.1; n=$((n+1)); done; return 1; }
# The register as the watcher left it: issue <id> started by the watcher, with a pid long gone.
seed(){ local i; printf '{"last_poll":null,"issues":{' > "$T/state/sentry.json"; for i in "$@"; do
  printf '"%s":{"at":"2026-12-08T10:00:00.000Z","outcome":"investigated","started_at":"%s","pid":999999,"log":"%s/state/investigators/%s.log","issue":{"short_id":"WEB-%s","title":"TypeError","permalink":"https://acme.sentry.io/issues/%s/","count":50,"users":5}},' \
    "$i" "$(node -e 'console.log(new Date().toISOString())')" "$T" "$i" "$i" "$i" >> "$T/state/sentry.json"; done
  node -e 'const f=process.argv[1]; const s=require("fs").readFileSync(f,"utf8").replace(/,$/,"")+"}}\n"; require("fs").writeFileSync(f,s)' "$T/state/sentry.json"; }
reg(){ jq -r --arg i "$1" ".issues[\$i]$2" "$T/state/sentry.json"; }
investigate(){ (cd "$T/repo" && node "$T/bin/investigator.mjs" "$1" 2>&1); }
watch(){ (cd "$T/repo" && node "$T/bin/sentry-watch.mjs" run "$@" 2>&1); }
handed(){ (cd "$T/repo" && node --input-type=module -e "import { handedBySentry } from '$T/bin/sentry-watch.mjs'; console.log(JSON.stringify(handedBySentry('$T/state')))"); }
reset(){ rm -rf "$T/state" "$T/curl.calls" "$T/claude.calls" "$T/claude.args" "$T/claude.cwd" "$T/claude.saw" "$T/jira.calls" "$T/jira.env" \
  "$T/created.md" "$T/linted.md" "$T/comment.md" "$T/push.calls" "$T/hold" "$T/lint.fails" "$T/create.fails" "$T/push.says"; mkdir -p "$T/state"; echo '{"issues":[]}' > "$T/jira.search"; echo '[]' > "$T/sentry/issues.json"; }
# investigate() in-process, with extra options (e.g. now:, sessionTimeoutMs:), and its result file.
investigate_with(){ (cd "$T/repo" && node --input-type=module -e "import { investigate } from '$T/bin/investigator.mjs'; await investigate('$1', { state: '$T/state', $2 })" 2>&1); }
result(){ jq -r "$2" "$T/state/investigators/$1.result.json"; }
BUG='{"verdict":"bug","title":"Cart total throws on a line with no price","problem":"The cart total throws when a line has no price, seen by bob@example.com at 203.0.113.9, so checkout fails.","steps":["Add a gift card with no price to the cart","Open the cart"],"expected":"The total skips the line","actual":"TypeError: Cannot read properties of undefined","diagnosis":"src/cart.js:1 reads x.price on an undefined line","fix":"Skip lines with no price in total.","criterion":"Given a cart with a line that has no price, when the cart opens, then the total shows without an error.","unit":"tests/cart.test.js","build_on":"src/cart.js:1 total","priority":"P2","size":"S"}'

# ---- AC1, AC2, AC3, AC6, AC9: a cause in the code is filed, expedited, and pushed ----------------
config; reset; issue 101; printf '%s\n' "$BUG" > "$T/claude.result"; seed 101
out=$(investigate 101)
check 'AC1 it reads the issue and its latest event from Sentry' 'grep -qx "https://sentry.io/api/0/organizations/acme/issues/101/" "$T/curl.calls" && grep -qx "https://sentry.io/api/0/organizations/acme/issues/101/events/latest/" "$T/curl.calls"'
check 'AC1 the session reads origin'"'"'s default branch, not the checkout' 'grep -q "// origin" "$T/claude.saw" && grep -q "$SHA" "$T/claude.args"'
settings=$(grep -A1 -x -- '--settings' "$T/claude.args" | tail -1)
tree=$(cat "$T/claude.cwd")
allow=$(jq -r '.permissions.allow | join(" ")' "$settings")
deny=" $(jq -r '.permissions.deny | join(" ")' "$settings") "
check 'AC1 the session may only read: Read, Grep and Glob on the exported tree' '[ "$allow" = "Read(/$tree/**) Grep(/$tree/**) Glob(/$tree/**)" ] && [[ "$tree" == "$T/state/investigators/"* ]]'
check 'AC1 it has no tool that writes, runs commands or reaches the web' \
  '[[ "$deny" == *" Bash "* && "$deny" == *" Edit "* && "$deny" == *" Write "* && "$deny" == *" WebFetch "* && "$deny" == *" WebSearch "* && "$deny" == *" Agent "* ]] && grep -qx -- "--setting-sources" "$T/claude.args" && grep -qx dontAsk "$T/claude.args"'
check 'AC1 the exported tree is gone once it ends' '[ ! -e "$tree" ]'
check 'AC2 one Bug: searched, linted, then created' '[ "$(cut -d" " -f1,2 "$T/jira.calls" | tr "\n" "|")" = "search project|lint $T/state/investigators/101.bug.md|create Bug|" ]'
check 'AC2 in the Bug layout: every section in order' '[ "$(grep "^## " "$T/created.md" | tr "\n" "|")" = "## Problem|## Where seen|## Steps to reproduce|## Diagnosis|## Acceptance criteria|## Verification|## Design|## Out of scope|## Decisions|## Build on|" ]'
check 'AC2 the Sentry permalink under Where seen' 'grep -A1 "^## Where seen" "$T/created.md" | grep -q "^https://acme.sentry.io/issues/101/ · production · seen 2026-12-08"'
check 'AC2 the Diagnosis names the commit read' 'grep -A1 "^## Diagnosis" "$T/created.md" | grep -q "^Read at ${SHA:0:9} on origin/main\.$"'
created=$(grep "^create Bug" "$T/jira.calls")
check 'AC2 labels, expedite label, a priority below P1 and a size' '[[ "$created" == *"labels=sentry,autopilot,expedite"* && "$created" == *"customfield_10207=P2"* && "$created" == *"customfield_10208=S"* ]]'
check 'AC2 the summary names the Sentry short id' '[[ "$created" == *"Cart total throws on a line with no price (Sentry WEB-101)"* ]]'
check 'AC2 desk-jira runs as a headless session, which refuses P0 and P1' '! grep -qv "^worker=1$" "$T/jira.env"'
check 'AC3 it pushes the Bug' '[ "$(cat "$T/push.calls")" = "push DS-77 --json" ]'
out=$(watch --json)
check 'AC3 the watcher'"'"'s register records the ticket against the issue' '[ "$(reg 101 .result)" = filed ] && [ "$(reg 101 .ticket)" = DS-77 ] && [ "$(reg 101 .ended_at)" != null ]'
check 'an @path in the Sentry text stays text: the session has a space after it, and the setting' \
  'grep -q "at @ src/cart.js" "$T/claude.args" && ! grep -q "@src" "$T/claude.args" && [ "$(cat "$T/claude.plain")" = 1 ]'
check 'AC3 the tick says so' '[[ "$out" == *"WEB-101 investigated: filed DS-77 at P2 and pushed it: intake: DS-77 admitted, expedited"* ]]'
check 'AC3 a filed Bug at its own priority is not on the digest' '[ "$(handed)" = "[]" ]'
check 'AC6 no personal data in the ticket' '! grep -qiE "example\.com|203\.0\.113\.9|198\.51\.100|sekrit|hunter2|cookie-value|cmVxdWVzdC" "$T/created.md" "$T/jira.calls"'
prompt="$T/state/investigators/101.prompt.md"
check 'AC6 none in the session'"'"'s prompt either, nor the request, user, breadcrumbs or frame variables' \
  '[ -s "$prompt" ] && ! grep -qiE "example\.com|203\.0\.113\.9|198\.51\.100|sekrit|hunter2|cookie-value|cmVxdWVzdC|shop\.example" "$prompt" && grep -q "src/cart.js:1:40" "$prompt"'
check 'AC9 the session'"'"'s cost is recorded as the decider'"'"'s is' '[ "$(jq -r "select(.id == \"101\") | .cost" "$T/state/investigator.jsonl")" = 0.42 ] && grep -q "\[investigator\] .* WEB-101: a session ran: \$0.42; filed DS-77" "$T/state/batch-notes.md"'
watch > /dev/null
check 'AC9 recorded once' '[ "$(count "$T/state/investigator.jsonl")" = 1 ]'

# ---- AC4: an open ticket already carrying the short id -----------------------------------------
reset; issue 102 80 7; seed 102
# Newest first, as the search orders them: the near miss (WEB-1020) comes before the real one.
printf '{"issues":[{"key":"DS-6","fields":{"summary":"Other","description":"WEB-1020"}},{"key":"DS-5","fields":{"summary":"Cart crash","description":"Seen in Sentry WEB-102, see the link"}}]}\n' > "$T/jira.search"
out=$(investigate 102)
check 'AC4 it searches the project'"'"'s open tickets for the short id' 'grep -q "^search project = DS AND statusCategory != Done AND text ~ \"\\\\\"WEB-102\\\\\"\"" "$T/jira.calls"'
check 'AC4 nothing new filed and no session' '! grep -q "^create" "$T/jira.calls" && [ "$(count "$T/claude.calls")" = 0 ]'
check 'AC4 the latest event count goes on that ticket as a comment' 'grep -q "^comment DS-5 " "$T/jira.calls" && grep -q "WEB-102 has now seen 80 events from 7 users" "$T/comment.md"'
watch > /dev/null
check 'AC4 the register records the existing key' '[ "$(reg 102 .result)" = existing ] && [ "$(reg 102 .ticket)" = DS-5 ] && [ "$(handed)" = "[]" ]'
check 'AC4 no session ran, so none is costed' 'grep -q "WEB-102: no session ran; existing DS-5" "$T/state/batch-notes.md"'

# ---- AC5: no actionable cause --------------------------------------------------------------------
reset; issue 103; seed 103
echo '{"verdict":"none","reason":"Every event comes from one crawler hitting a removed URL; nothing in this code runs for it, so there is nothing to fix."}' > "$T/claude.result"
out=$(investigate 103)
check 'AC5 nothing filed' '! grep -q "^create" "$T/jira.calls" && [ ! -f "$T/push.calls" ]'
watch > /dev/null
check 'AC5 the register records its reason' '[ "$(reg 103 .result)" = "no cause" ] && [[ "$(reg 103 .reason)" == "Every event comes from one crawler"* ]]'
dig=$(handed)
check 'AC5 the digest records the reason with the Sentry link' '[ "$(jq -r ".[0].ticket" <<<"$dig")" = WEB-103 ] && [[ "$(jq -r ".[0].text" <<<"$dig")" == *"no actionable cause, nothing filed: Every event comes from one crawler"*"(https://acme.sentry.io/issues/103/)" ]]'
(cd "$T/repo" && node "$T/bin/sentry-watch.mjs" clear WEB-103 > /dev/null)
check 'AC5 clearing it takes it off the digest and keeps its result' '[ "$(handed)" = "[]" ] && [ "$(reg 103 .result)" = "no cause" ] && [ "$(reg 103 .outcome)" = investigated ]'

# ---- AC7: a case for P0 or P1 -------------------------------------------------------------------
reset; issue 104; seed 104
jq -c '.priority = "P1" | .case = "Checkout is down for every cart with a gift card."' <<<"$BUG" > "$T/claude.result"
out=$(investigate 104)
check 'AC7 filed at P2, not P1' '[[ "$(grep "^create Bug" "$T/jira.calls")" == *"customfield_10207=P2"* ]] && ! grep -q "customfield_10207=P[01]" "$T/jira.calls"'
check 'AC7 the Bug says so in its Decisions' 'grep -q "at P2; it judged P1, which only the person sets" "$T/created.md"'
watch > /dev/null
dig=$(handed)
check 'AC7 the digest carries its case for P1' '[[ "$(jq -r ".[0].text" <<<"$dig")" == *"filed DS-77 at P2; the investigator'"'"'s case for P1: Checkout is down for every cart with a gift card."* ]]'

# ---- a draft lint refuses files nothing -----------------------------------------------------------
reset; issue 105; seed 105; printf '%s\n' "$BUG" > "$T/claude.result"; touch "$T/lint.fails"
out=$(investigate 105)
watch > /dev/null
check 'a draft desk-jira lint refuses: nothing created, and the digest says why' '! grep -q "^create" "$T/jira.calls" && [ "$(reg 105 .result)" = failed ] && [[ "$(handed)" == *"failed desk-jira lint"* ]]'

# ---- AC8: still running at its time limit ----------------------------------------------------------
reset; issue 106; printf '%s\n' "$BUG" > "$T/claude.result"; touch "$T/hold"
echo '[{"id":"106","shortId":"WEB-106","title":"Boom","permalink":"https://acme.sentry.io/issues/106/","count":"50","userCount":5}]' > "$T/sentry/issues.json"
watch --force > /dev/null
waitfor '[ "$(count "$T/claude.calls")" = 1 ]'
pid=$(reg 106 .pid)
check 'AC8 the watcher started the investigator, which is in its session' '[ "$(reg 106 .outcome)" = investigated ] && kill -0 "$pid" 2>/dev/null'
watch > /dev/null
check 'AC8 within its time it is left running' '[ "$(reg 106 .result)" = null ] && kill -0 "$pid" 2>/dev/null'
jq --arg at "$(node -e 'console.log(new Date(Date.now() - 21 * 60e3).toISOString())')" '.issues["106"].started_at = $at' "$T/state/sentry.json" > "$T/s.json" && mv "$T/s.json" "$T/state/sentry.json"
out=$(watch)
check 'AC8 at its limit the next tick stops it' 'waitfor "! kill -0 $pid 2>/dev/null" && ! pgrep -f "$T/fakes/claude" > /dev/null'
check 'AC8 the register records it as timed out' '[ "$(reg 106 .result)" = "timed out" ] && [[ "$out" == *"WEB-106 investigated: timed out after 20 minutes and was stopped; it was investigating"* ]]'
rm -f "$T/hold"; sleep 0.5
check 'AC8 once stopped, it files and pushes nothing' '! grep -q "^create" "$T/jira.calls" 2>/dev/null && [ ! -f "$T/push.calls" ]'
check 'AC8 the digest names it' '[[ "$(handed)" == *"ran past 20 minutes and was stopped, nothing pushed"* ]]'
check 'AC9 a stopped session'"'"'s cost is unknown, never zero' 'grep -q "WEB-106: a session ran: cost unknown; timed out" "$T/state/batch-notes.md"'
check 'AC8 the stop is remembered' '[ "$(reg 106 .stopped_at)" != null ] && [ "$(reg 106 .pid)" = "$pid" ]'
watch > /dev/null
check 'AC8 the next tick forgets its pid, so a reused one is never signalled' '[ "$(reg 106 .pid)" = null ] && [ "$(reg 106 .result)" = "timed out" ]'

# ---- AC8: the session itself runs past its limit ------------------------------------------------------
reset; issue 107; printf '%s\n' "$BUG" > "$T/claude.result"; seed 107; touch "$T/hold"
out=$(investigate_with 107 'sessionTimeoutMs: 1500')
rm -f "$T/hold"
check 'AC8 a session past its own limit is stopped and recorded timed out, nothing filed' \
  '[ "$(result 107 .result)" = "timed out" ] && [[ "$(result 107 .summary)" == "the session ran past"* ]] && ! grep -q "^create" "$T/jira.calls" && [ ! -f "$T/push.calls" ]'
watch > /dev/null
check 'AC8 the register records it as timed out' '[ "$(reg 107 .result)" = "timed out" ] && [[ "$(handed)" == *"session ran past"*"nothing was filed"* ]]'

# ---- AC8: out of time before the first Jira write -------------------------------------------------------
reset; issue 108; printf '%s\n' "$BUG" > "$T/claude.result"; seed 108
out=$(investigate_with 108 'now: new Date(Date.now() - 13 * 60e3)'; cat "$T/state/investigators/108.result.json" "$T/jira.calls" 2>&1)
check 'AC8 past the last write it lints but creates and pushes nothing' \
  'grep -q "^lint " "$T/jira.calls" && ! grep -q "^create" "$T/jira.calls" && [ ! -f "$T/push.calls" ] && [ "$(result 108 .result)" = "timed out" ]'

# ---- a create that printed its key but did not finish ---------------------------------------------------
reset; issue 109; printf '%s\n' "$BUG" > "$T/claude.result"; seed 109; touch "$T/create.fails"
out=$(investigate 109)
check 'a key create printed is kept and pushed, though create then failed' \
  '[ "$(result 109 .result)" = filed ] && [ "$(result 109 .ticket)" = DS-77 ] && [ "$(cat "$T/push.calls")" = "push DS-77 --json" ] && [[ "$(result 109 .digest)" == *"created DS-77 but did not finish"* ]]'

# ---- an existing-ticket search with more behind its page files nothing ------------------------------
reset; issue 110; printf '%s\n' "$BUG" > "$T/claude.result"; seed 110
echo '{"issues":[],"nextPageToken":"abc"}' > "$T/jira.search"
out=$(investigate 110)
check 'a partial search files nothing and runs no session' '[ "$(result 110 .result)" = failed ] && ! grep -q "^create" "$T/jira.calls" && [ "$(count "$T/claude.calls")" = 0 ]'

# ---- AC7 with §4 Priorities only you set unset: the top two are still the person's -------------------
USER_ONLY='`none`' config; reset; issue 111; seed 111
jq -c '.priority = "P1" | .case = "Checkout is down."' <<<"$BUG" > "$T/claude.result"
out=$(investigate 111)
check 'AC7 with the row unset, P1 is still filed at P2 with its case' \
  '[[ "$(grep "^create Bug" "$T/jira.calls")" == *"customfield_10207=P2"* ]] && [[ "$(result 111 .digest)" == *"case for P1: Checkout is down."* ]]'
config

# ---- DS-2007: a result that started no work says why, for the supervisor to notify ----------------------
# unstarted: what the supervisor notifies from the register, one `<short>|<ticket>|<text>` a line.
unstarted(){ (cd "$T/repo" && node --input-type=module -e "import { unstartedInvestigations } from '$T/bin/sentry-watch.mjs'; for (const i of unstartedInvestigations('$T/state')) console.log([i.short, i.ticket, i.text].join('|'))"); }
reset; issue 112; seed 112; printf '%s\n' "$BUG" > "$T/claude.result"
investigate 112 > /dev/null; watch > /dev/null; out=$(unstarted)
check 'DS-2007 AC5 a Bug that was admitted starts work: nothing to notify' '[ "$(result 112 .admitted)" = true ] && [ -z "$out" ]'
reset; issue 113; seed 113
printf '{"issues":[{"key":"DS-5","fields":{"summary":"Cart crash","description":"Seen in Sentry WEB-113"}}]}\n' > "$T/jira.search"
investigate 113 > /dev/null; watch > /dev/null; out=$(unstarted)
check 'DS-2007 AC5 an issue already ticketed: nothing to notify' '[ "$(reg 113 .result)" = existing ] && [ -z "$out" ]'
reset; issue 114; seed 114; echo '{"verdict":"none","reason":"One crawler hits a removed URL."}' > "$T/claude.result"
investigate 114 > /dev/null; watch > /dev/null; out=$(unstarted)
check 'DS-2007 AC1 no cause: it names the Sentry issue and why, and the digest still lists it' '[[ "$out" == "WEB-114||Sentry WEB-114 \"TypeError\" was investigated and no work started: no actionable cause, nothing filed: One crawler hits a removed URL." ]] && [[ "$(handed)" == *"One crawler"* ]]'
reset; seed 115; watch > /dev/null; out=$(unstarted)
check 'DS-2007 AC1 an investigator that died: a failure, named' '[[ "$out" == "WEB-115||"*"no work started: ended without a result" ]] && [[ "$(handed)" == *"ended without a result"* ]]'
printf '%s\n' "$BUG" > "$T/claude.result"
for says in '{"code":11,"lines":["intake: handed DS-77 to the digest: size XL"]}' '{"code":0,"unadmitted":true,"lines":["intake: DS-77 is already in the intake register (handed: size XL): nothing changed"]}'; do
  reset; issue 116; seed 116; printf '%s\n' "$says" > "$T/push.says"
  investigate 116 > /dev/null; watch > /dev/null; out=$(unstarted)
  check "DS-2007 AC2 a Bug not admitted names the issue, the ticket and why (push exit $(jq .code <<<"$says"))" \
    '[ "$(reg 116 .result)" = filed ] && [[ "$out" == "WEB-116|DS-77|Sentry WEB-116 "*"no work started: filed DS-77, but the push did not admit it: "*"size XL"* ]] && [[ "$(handed)" == *"did not admit it"* ]]'
done

echo "investigator: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
