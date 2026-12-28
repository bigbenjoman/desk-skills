#!/usr/bin/env bash
# suite: sentry-watch (the supervisor polls Sentry and starts one investigator per new issue)
# layer: L2
# sentry-watch.mjs with a fake curl standing in for Sentry's API behind the real `desk-env sentry api`,
# and a fake investigator.mjs that runs while $T/hold exists: what the register records, what starts,
# what goes to the digest, and what a supervisor tick logs. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; B="$S/../desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/sentry-watch.XXXXXX")"; T="$(cd "$T" && pwd -P)"
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
# Removing $T removes $T/hold, so a fake investigator still running ends with the suite.
trap 'stop_drivers "$T"; rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/bin" "$T/fakes" "$T/repo" "$T/state" "$T/sentry" "$T/no-skills"
git -C "$T/repo" init -q
export HOME="$T/home"
unset DESK_CONFIG DESK_REPO_DIR DESK_REPO_ROOT DESK_SLUG DESK_STATE DESK_DEFAULT_BRANCH DESK_GH_REPO \
  AUTOPILOT_DRY_RUN AUTOPILOT_BASE_PUSH_APPROVED AUTOPILOT_USER_APPROVED DESK_DIGEST_DIR DESK_BATCH CLAUDE_CODE_SESSION_ID DESK_AUTOPILOT_WORKER
export DESK_CONFIG_ROOT="$T/cfg" DESK_REPO_OVERRIDE=acme/widgets DESK_HOME="$T/desk" \
  DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json" DESK_SKILLS_DIR="$T/no-skills"
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: $out"; fi; }

TOKEN="sntrys_fake$((RANDOM))"
printf '%s\n' "$TOKEN" > "$T/sentry-token"; chmod 600 "$T/sentry-token"
# config: SENTRY_READ, INV_RUN, PER_DAY and EXPEDITE set the rows; NO_SENTRY leaves the §4 Sentry rows out.
config(){ mkdir -p "$T/cfg/repos/acme__widgets"; cat > "$T/cfg/repos/acme__widgets/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
| \`sentry-read\` | Sentry issues | \`ask\` | \`${SENTRY_READ:-yes}\` |
| \`investigator-run\` | Start an investigator | \`ask\` | \`${INV_RUN:-yes}\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Sentry anomaly rule | \`none\` | \`is:unresolved level:error; events >= 10; users >= 2\` |
| Investigations per day | \`3\` | \`${PER_DAY:-2}\` |
| Expedite label | \`none\` | \`${EXPEDITE:-expedite}\` |
| Batches run by | \`supervisor\` | \`supervisor\` |

## 4. Tracker, tools and team
${NO_SENTRY:-| Field | Value |
|---|---|
| Sentry org | \`acme\` |
| Sentry projects | \`web\` \`api\` |
| Sentry environment | \`production\` |
| Sentry token file | \`$T/sentry-token\` |}
EOF
}

# Sentry: the issue list from $T/sentry/issues.json, and an HTTP failure while $T/sentry.fails exists
# (its text is the body). Each URL is logged in $T/curl.calls, and the config curl reads on stdin in
# $T/curl.stdin.
cat > "$T/fakes/curl" <<EOF
#!/bin/sh
cat > "$T/curl.stdin"
for a; do url="\$a"; done
echo "\$*" >> "$T/curl.argv"
echo "\$url" >> "$T/curl.calls"
if [ -f "$T/sentry.fails" ]; then cat "$T/sentry.fails"; echo "curl: (22) The requested URL returned error: 429" >&2; exit 22; fi
case "\$url" in
  https://sentry.io/api/0/organizations/acme/issues/*) cat "$T/sentry/issues.json" ;;
  *) echo '{"detail":"not found"}'; exit 22 ;;
esac
EOF
cp "$B/sentry-watch.mjs" "$B/supervisor.mjs" "$T/bin/"
# The investigator: logs the issue id it was given, runs while $T/hold exists, then writes a result
# the digest does not list.
cat > "$T/bin/investigator.mjs" <<EOF
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
appendFileSync('$T/investigated', process.argv[2] + '\\n');
const t = setInterval(() => {
  if (existsSync('$T/hold')) return;
  clearInterval(t);
  mkdirSync('$T/state/investigators', { recursive: true });
  writeFileSync('$T/state/investigators/' + process.argv[2] + '.result.json', JSON.stringify({ done: true, result: 'existing', ticket: 'DS-1', summary: 'already raised as DS-1' }));
}, 100);
EOF
# The supervisor's other steps, faked as test_intake.sh fakes them.
printf "import { appendFileSync } from 'node:fs';\nappendFileSync('%s/pass.calls', 'pass\\\\n');\nconsole.log(JSON.stringify({ status: 'nothing_yet', code: 10, message: 'no change', waiting: [], parked: [], notify: false, push: [] }));\nprocess.exitCode = 10;\n" "$T" > "$T/bin/pass.mjs"
printf "console.log(JSON.stringify({ status: 'not_due', push: null }));\n" > "$T/bin/digest.mjs"
echo "console.log(JSON.stringify({ hold: false, lines: [] }));" > "$T/bin/maintenance.mjs"
# shellcheck source=link_bin.sh
. "$S/link_bin.sh"
link_bin "$B" "$T/bin"
printf '#!/bin/sh\necho "$@" >> "%s/driver.calls"\n' "$T" > "$T/bin/merge-driver.sh"
printf '#!/bin/sh\necho "[]"\n' > "$T/fakes/gh"
printf '#!/bin/sh\nexit 1\n' > "$T/fakes/launchctl"
printf '#!/bin/sh\nexit 0\n' > "$T/fakes/osascript"
printf '#!/bin/sh\nexit 1\n' | tee "$T/fakes/notify-send" > "$T/fakes/powershell.exe"
chmod +x "$T/fakes/"* "$T/bin/merge-driver.sh"
export PATH="$T/fakes:$PATH"

watch(){ (cd "$T/repo" && node "$T/bin/sentry-watch.mjs" run "$@" 2>&1); }
# issues <id>:<events>:<users> ...: the page Sentry answers with.
issues(){ local o="" i id c u; for i in "$@"; do IFS=: read -r id c u <<<"$i"
  o="$o{\"id\":\"$id\",\"shortId\":\"WEB-$id\",\"title\":\"Boom $id\",\"permalink\":\"https://acme.sentry.io/issues/$id/\",\"count\":\"$c\",\"userCount\":$u,\"firstSeen\":\"2026-12-01T00:00:00Z\"},"
  done; printf '[%s]\n' "${o%,}" > "$T/sentry/issues.json"; }
outcome(){ jq -r --arg i "$1" '.issues[$i].outcome // "none"' "$T/state/sentry.json" 2>/dev/null; }
count(){ if [ -f "$1" ]; then wc -l < "$1" | tr -d ' '; else echo 0; fi; }
waitfor(){ local n=0; while [ $n -lt 100 ]; do eval "$1" && return 0; sleep 0.1; n=$((n+1)); done; return 1; }
investigated(){ waitfor "[ \"\$(count \"$T/investigated\")\" -ge $1 ]"; }
reset(){ rm -f "$T/state/sentry.json" "$T/curl.calls" "$T/investigated" "$T/hold"; }

# ---- AC9: no Sentry call without the rows, or without sentry-read yes ----------------------------
NO_SENTRY=' ' config; issues 1:50:5
out=$(watch --force)
check 'AC9 rows unset: no Sentry call' '[ "$(count "$T/curl.calls")" = 0 ]'
check 'AC9 rows unset: the report says which row' '[[ "$out" == *"not polled, though §3 sentry-read is yes"*"Sentry org"* ]]'
reset; SENTRY_READ=ask config
out=$(watch --force)
check 'sentry-read ask: no Sentry call and nothing said' '[ "$(count "$T/curl.calls")" = 0 ] && [ "$out" = "sentry: not polled (§3 sentry-read is not yes, or not due)" ]'

# ---- AC1, AC3: a poll lists the rule's issues; one over the rule starts an investigator ------------
reset; config; issues 1:50:5
out=$(watch --json)
check 'AC1 one call: no project lookup, which an event:read token could not make' '[ "$(count "$T/curl.calls")" = 1 ] && ! grep -q "projects/" "$T/curl.calls"'
check 'AC1 the issue list asks for the projects by slug, environment, rule and newest first' \
  'grep "organizations/acme/issues/" "$T/curl.calls" | grep "project=web&project=api&environment=production" | grep "query=is%3Aunresolved%20level%3Aerror" | grep -q "statsPeriod=24h&sort=new"'
check 'the token reaches curl on stdin, never its argv' 'grep -q "Bearer $TOKEN" "$T/curl.stdin" && ! grep -q "$TOKEN" "$T/curl.argv"'
check 'AC1 the new issue is recorded by its Sentry id' '[ "$(outcome 1)" = investigated ]'
investigated 1
# Its result is written before the next poll, which records it rather than reporting it as news.
waitfor '[ -f "$T/state/investigators/1.result.json" ]'
check 'AC3 one investigator started, given the issue id' '[ "$(cat "$T/investigated")" = 1 ]'
check 'AC3 the report says it started' '[[ "$out" == *"WEB-1 crossed the rule (50 events, 5 users): investigator started"* ]]'
check 'AC3 its log is in the state folder' '[ "$(jq -r ".issues[\"1\"].log" "$T/state/sentry.json")" = "$T/state/investigators/1.log" ]'

# ---- the 5-minute interval, and AC4 ---------------------------------------------------------------
: > "$T/curl.calls"
out=$(watch)
check 'a poll within 5 minutes of the last makes no call' '[ "$(count "$T/curl.calls")" = 0 ]'
out=$(watch --force)
sleep 0.3
check 'AC4 an issue already investigated: nothing new' '[ "$(count "$T/investigated")" = 1 ] && [ "$out" = "sentry: nothing new" ]'

# ---- AC2: under the rule, checked again until it crosses or 24 hours pass --------------------------
issues 1:50:5 2:3:1
out=$(watch --force)
check 'AC2 an issue under the rule is recorded below' '[ "$(outcome 2)" = below ] && [[ "$out" == *"WEB-2 recorded below the rule (3 events, 1 users; it asks 10 and 2)"* ]]'
sleep 0.3
check 'AC2 no investigator starts for it' '[ "$(count "$T/investigated")" = 1 ]'
out=$(watch --force)
check 'AC2 still below on the next poll: said once' '[ "$(outcome 2)" = below ] && [ "$out" = "sentry: nothing new" ]'
issues 1:50:5 2:30:4
out=$(watch --force)
investigated 2
check 'AC2 once it crosses, its investigator starts' '[ "$(outcome 2)" = investigated ] && [ "$(tail -1 "$T/investigated")" = 2 ]'
issues 3:1:1
watch --force > /dev/null
jq --arg at "$(node -e 'console.log(new Date(Date.now() - 25 * 3600e3).toISOString())')" '.issues["3"].at = $at' "$T/state/sentry.json" > "$T/s.json" && mv "$T/s.json" "$T/state/sentry.json"
out=$(watch --force)
check 'AC2 below for 24 hours: no longer checked' '[ "$(outcome 3)" = expired ] && [[ "$out" == *"WEB-3 stayed below the rule for 24 hours"* ]]'
issues 3:90:9
watch --force > /dev/null
sleep 0.3
check 'AC2 an expired issue that crosses later starts nothing' '[ "$(outcome 3)" = expired ] && [ "$(count "$T/investigated")" = 2 ]'

# ---- AC6: one investigator at a time ------------------------------------------------------------
reset; PER_DAY=5 config; touch "$T/hold"; issues 4:50:5
watch --force > /dev/null
investigated 1
issues 4:50:5 5:50:5
out=$(watch --force)
check 'AC6 another issue crossing while one runs waits' '[ "$(outcome 5)" = waiting ] && [[ "$out" == *"WEB-5 crossed the rule and waits for the next tick: the investigator for WEB-4 is still running"* ]]'
sleep 0.3
check 'AC6 nothing else starts' '[ "$(count "$T/investigated")" = 1 ]'
pid=$(jq -r '.issues["4"].pid' "$T/state/sentry.json")
rm -f "$T/hold"; waitfor "! kill -0 $pid 2>/dev/null"
issues 6:1:1
out=$(watch --force)
investigated 2
check 'AC6 the next tick starts it, though the page no longer lists it' '[ "$(outcome 5)" = investigated ] && [ "$(tail -1 "$T/investigated")" = 5 ]'
check 'the ended investigator is marked so' '[ "$(jq -r ".issues[\"4\"].ended_at != null" "$T/state/sentry.json")" = true ]'

# ---- AC5: the day's cap ---------------------------------------------------------------------------
reset; PER_DAY=2 config; issues 7:50:5 8:50:5
watch --force > /dev/null; investigated 1
# 8 waits while 7's investigator runs, and starts on the first poll after it ends.
waitfor 'watch --force > /dev/null; [ "$(outcome 8)" = investigated ]'
issues 7:50:5 8:50:5 9:50:5
out=$(watch --force)
check 'AC5 past the cap: capped, with the Sentry link' '[ "$(outcome 9)" = capped ] && [[ "$out" == *"WEB-9 handed to the digest: today'"'"'s investigations are at §3b \"Investigations per day\" (2) (https://acme.sentry.io/issues/9/)"* ]]'
sleep 0.3
check 'AC5 no investigator starts for it' '[ "$(count "$T/investigated")" = 2 ]'
handed(){ (cd "$T/repo" && node --input-type=module -e "import { handedBySentry } from '$T/bin/sentry-watch.mjs'; console.log(JSON.stringify(handedBySentry('$T/state')))"); }
dig=$(handed)
check 'AC5 the digest lists it with its link' '[ "$(jq -r ".[0].ticket" <<<"$dig")" = WEB-9 ] && [[ "$(jq -r ".[0].text" <<<"$dig")" == *"https://acme.sentry.io/issues/9/"* ]]'
mkdir -p "$T/sroot/acme__other"; echo '{}' > "$T/sroot/acme__other/sentry.json"
R=$(node --input-type=module -e "import { repos } from '$B/digest.mjs'; console.log(repos({ home: '$T/nohome', root: '$T/sroot' }).map((r) => r.slug).join(','));")
check 'AC5 the shared digest finds a repo whose only news is the watcher'"'"'s' '[ "$R" = acme__other ]'
# A poll holding the lock (a live pid in it): clear waits for it rather than writing under it.
sleep 30 & holder=$!
printf '{"pid":%s}' "$holder" > "$T/state/sentry-watch.lock"
(cd "$T/repo" && node "$T/bin/sentry-watch.mjs" clear WEB-9 > "$T/clear.out" 2>&1) & clearing=$!
sleep 1
check 'clear does not write while a poll holds the lock' '[ "$(outcome 9)" = capped ]'
kill "$holder" 2>/dev/null; rm -f "$T/state/sentry-watch.lock"; wait "$clearing"
dig=$(handed)
check 'clear takes it off the digest once the poll is done, and it stays recorded' '[ "$(outcome 9)" = cleared ] && [ "$dig" = "[]" ] && grep -q "WEB-9 taken off the digest" "$T/clear.out"'

# ---- AC7: investigator-run short of yes --------------------------------------------------------------
reset; INV_RUN=ask config; issues 10:50:5
out=$(watch --force)
sleep 0.3
check 'AC7 handed to the digest, naming the row, with the link' '[ "$(outcome 10)" = handed ] && [[ "$out" == *"WEB-10 handed to the digest: §3 investigator-run is ask, so no investigator starts (https://acme.sentry.io/issues/10/)"* ]]'
check 'AC7 no investigator starts' '[ "$(count "$T/investigated")" = 0 ]'

# ---- the investigator not installed -----------------------------------------------------------------
reset; config; issues 11:50:5
mv "$T/bin/investigator.mjs" "$T/investigator.mjs"
out=$(watch --force)
check 'no investigator installed: handed to the digest, saying so' '[ "$(outcome 11)" = handed ] && [[ "$out" == *"WEB-11 handed to the digest: no investigator is installed"* ]]'
mv "$T/investigator.mjs" "$T/bin/investigator.mjs"

# ---- AC8: a failed call records nothing, and the next tick tries again -------------------------------
reset; config; issues 12:50:5
echo '{"detail":"Rate limit exceeded"}' > "$T/sentry.fails"
out=$(watch --json)
check 'AC8 nothing recorded' '[ ! -f "$T/state/sentry.json" ]'
check 'AC8 the report names the error' '[[ "$(jq -r ".lines[0]" <<<"$out")" == *"poll failed, nothing recorded, the next tick tries again"*"429"*"Rate limit exceeded"* ]]'
rm -f "$T/sentry.fails"
out=$(watch)
check 'AC8 the next tick polls again, not waiting out the interval' '[ "$(outcome 12)" = investigated ]'
investigated 1

# ---- DS-2007 AC6: no expedite label, said by each poll while the investigator is on -----------------------
NOEXP='will not be expedited'
reset; EXPEDITE=none config; issues 14:1:1
out=$(watch --force)
check 'DS-2007 AC6 no expedite label: the poll says filed Bugs will not be expedited' '[[ "$out" == *"Expedite label"*"$NOEXP"* ]]'
out=$(watch)
check 'DS-2007 AC6 a tick with no poll due says nothing' '[[ "$out" != *"$NOEXP"* ]]'
INV_RUN=ask EXPEDITE=none config; out=$(watch --force)
check 'DS-2007 AC6 nor does a poll with the investigator off' '[[ "$out" != *"$NOEXP"* ]]'
config; out=$(watch --force)
check 'DS-2007 AC6 nor one with the label set' '[[ "$out" != *"$NOEXP"* ]]'

# ---- a supervisor tick runs the watcher, and its log names what happened -------------------------------
reset; INV_RUN=no config; issues 13:50:5
echo '{"detail":"Invalid token"}' > "$T/sentry.fails"
(cd "$T/repo" && node "$T/bin/supervisor.mjs" tick --foreground > /dev/null 2>&1)
check 'AC8 a tick whose poll fails: the supervisor log names the error' 'grep -q "sentry: poll failed, nothing recorded.*Invalid token" "$T/state/supervisor.log"'
rm -f "$T/sentry.fails"
(cd "$T/repo" && node "$T/bin/supervisor.mjs" tick --foreground > /dev/null 2>&1)
check 'AC1 a tick polls and logs the issue it handed on' 'grep -q "sentry: WEB-13 handed to the digest: §3 investigator-run is no" "$T/state/supervisor.log"'
# A poll is due again, so only the sentry-read gate keeps this tick off Sentry.
jq --arg at "$(node -e 'console.log(new Date(Date.now() - 10 * 60e3).toISOString())')" '.last_poll = $at' "$T/state/sentry.json" > "$T/s.json" && mv "$T/s.json" "$T/state/sentry.json"
: > "$T/curl.calls"
SENTRY_READ=no INV_RUN=no config
(cd "$T/repo" && node "$T/bin/supervisor.mjs" tick --foreground > /dev/null 2>&1)
check 'sentry-read no: a tick makes no Sentry call' '[ "$(count "$T/curl.calls")" = 0 ]'

echo "sentry-watch: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
