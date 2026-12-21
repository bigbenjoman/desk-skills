#!/usr/bin/env bash
# suite: desk-jira against a local stub
# layer: L2
# budget: 295 DS-1418 (about 200 desk-jira runs, each bash, node and curl against a stub server; 245 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# Tests for bin/desk-jira against a local stub. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$S/.." && pwd)"
J="$SRC/bin/desk-jira"
# Under $TMPDIR by name: a Mac's mktemp -d with no template takes the system temp dir, not
# $TMPDIR, and run.sh gives each suite a TMPDIR of its own, which desk-jira counts as a temp dir a
# body may be sent from (the lint checks run in one repo on a draft kept in another).
T="$(mktemp -d "${TMPDIR:-/tmp}/test-jira.XXXXXX")"; mkdir -p "$T/home" "$T/repos" "$T/state"
export HOME="$T/home" DESK_CONFIG_ROOT="$T/home/.config/desk" DESK_ENV_MJS="$SRC/desk/bin/desk-env.mjs"
ENV_CLI="$SRC/desk/bin/desk-env-cli.mjs"  # the command line desk-jira derives from DESK_ENV_MJS
unset DESK_ENV_CLI DESK_CONFIG DESK_REPO_OVERRIDE DESK_SLUG JIRA_SITE JIRA_TOKEN JIRA_EMAIL DESK_STATE DESK_REPO_DIR DESK_AUTOPILOT_WORKER \
  DESK_DEFAULT_BRANCH DESK_BATCH DESK_QUEUE DESK_AUTOPILOT_STATE
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf 'ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf 'FAIL %s\n' "$1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# KAN-5 holds every element `get` prints. The parent is shaped as Jira Cloud returns it (recorded
# from DS-30's own issue); KAN-6 has none of them; KAN-7's web links cannot be read.
DESIGN_URL="https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Desk-ticket-standard?node-id=1234-5678&t=0123456789abcdef-1&mode=design&ref=a-long-tail"
cat > "$T/fixture.json" <<EOF
{"issues": {
  "KAN-5": {"summary": "full ticket", "issuetype": {"name": "Story"},
    "parent": {"key": "KAN-2", "fields": {"summary": "the epic", "status": {"name": "To Do"}, "issuetype": {"name": "Epic"}}},
    "customfield_10100": "$DESIGN_URL",
    "_names": {"customfield_10100": "Design"},
    "issuelinks": [
      {"id": "1", "type": {"name": "Blocks", "inward": "is blocked by", "outward": "blocks"},
       "inwardIssue": {"key": "KAN-3", "fields": {"summary": "first", "status": {"name": "Done"}, "issuetype": {"name": "Task"}}}},
      {"id": "2", "type": {"name": "Blocks", "inward": "is blocked by", "outward": "blocks"},
       "outwardIssue": {"key": "KAN-4", "fields": {"summary": "later", "status": {"name": "To Do"}, "issuetype": {"name": "Task"}}}},
      {"id": "3", "type": {"name": "Relates", "inward": "relates to", "outward": "relates to"},
       "outwardIssue": {"key": "KAN-8", "fields": {"summary": "nearby", "status": {"name": "To Do"}, "issuetype": {"name": "Bug"}}}}],
    "subtasks": [{"key": "KAN-9", "fields": {"summary": "a piece", "status": {"name": "To Do"}, "issuetype": {"name": "Subtask"}}}],
    "attachment": [{"id": "10", "filename": "flow.png", "mimeType": "image/png", "size": 2048,
      "content": "https://example.atlassian.net/rest/api/2/attachment/content/10"}],
    "description": "Run {{desk\\\\-jira get KAN\\\\-5}} and *read\\\\_it*.\\n{code}grep -c '\\\\[x\\\\]' f{code}"},
  "KAN-6": {"summary": "bare"},
  "KAN-7": {"summary": "links down"},
  "KAN-20": {"summary": "a story", "issuetype": {"name": "Story"}, "customfield_10208": {"value": "M"}},
  "KAN-30": {}, "KAN-31": {}, "KAN-32": {}, "KAN-33": {}, "KAN-34": {}, "KAN-35": {},
  "KAN-40": {"summary": "a parent", "customfield_10211": {"self": "https://x/option/5", "value": "alpha", "id": "5"}},
  "KAN-41": {"summary": "a parent with no repository"},
  "KAN-42": {"summary": "a parent with an empty repository", "customfield_10211": {"value": ""}},
  "KAN-43": {"summary": "a task filed bare", "issuetype": {"name": "Task"}, "parent": {"key": "KAN-40"}},
  "KAN-44": {"summary": "a bare task with no parent", "issuetype": {"name": "Task"}},
  "KAN-45": {"summary": "a task with a stored false", "issuetype": {"name": "Task"}, "parent": {"key": "KAN-40"}, "customfield_10209": false}},
 "fields": [{"id": "customfield_10207", "name": "Launch Priority", "custom": true, "schema": {"type": "option"}},
            {"id": "customfield_10208", "name": "Size", "custom": true, "schema": {"type": "option"}},
            {"id": "customfield_10209", "name": "Source", "custom": true, "schema": {"type": "option"}},
            {"id": "customfield_10211", "name": "Repository", "custom": true, "schema": {"type": "option"}}],
 "remotelinks": {"KAN-5": [{"id": 1, "relationship": "mentioned in",
   "object": {"url": "https://github.com/acme/alpha/pull/7", "title": "PR 7"}}]},
 "remotelink_fail": ["KAN-7"],
 "create_drop": {"dropped": ["customfield_10207"], "dropped-labels": ["labels"]},
 "assign_drop": ["KAN-35"]}
EOF
# shellcheck source=stub_jira.sh
. "$S/stub_jira.sh"
PORT=$((20000 + RANDOM % 20000)); LOG="$T/requests.log"; : > "$LOG"
stub_jira "$PORT" "$LOG" "" "$T/fixture.json"; STUB=$STUB_PID; PORT=$STUB_PORT
trap 'kill $STUB 2>/dev/null; rm -rf "$T"' EXIT
stub_jira $((PORT + 1)) "$T/slow.log" 1.5; SLOW=$STUB_PID; SLOWPORT=$STUB_PORT
trap 'kill $STUB $SLOW 2>/dev/null; rm -rf "$T"' EXIT
# A site where a deleted link is still there on the read-back.
cat > "$T/keep.json" <<'EOF'
{"unlink_readback": "keep", "issues": {
  "KAN-30": {"issuelinks": [{"id": "77", "type": {"name": "Relates", "inward": "relates to", "outward": "relates to"},
                             "outwardIssue": {"key": "KAN-31"}}]},
  "KAN-31": {"issuelinks": [{"id": "77", "type": {"name": "Relates", "inward": "relates to", "outward": "relates to"},
                             "inwardIssue": {"key": "KAN-30"}}]}}}
EOF
stub_jira $((PORT + 2)) "$T/keep.log" "" "$T/keep.json"; KEEP=$STUB_PID; KEEPPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP 2>/dev/null; rm -rf "$T"' EXIT

mkrepo() {  # name remote tracker site
  local d="$T/repos/$1"; git init -q "$d"; [ -n "$2" ] && git -C "$d" remote add origin "$2"
  local slug; slug=$(cd "$d" && node "$ENV_CLI" where | sed -n "s/^SLUG='\(.*\)'$/\1/p")
  mkdir -p "$DESK_CONFIG_ROOT/repos/$slug"
  printf '## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | `%s` |\n| Jira site | `%s` |\n| Jira project | `KAN` "x" |\n' "$3" "$4" > "$DESK_CONFIG_ROOT/repos/$slug/config.md"
  printf 'me@example.com' > "$DESK_CONFIG_ROOT/repos/$slug/jira-email"
  echo "$slug"
}
SLUG_A=$(mkrepo a "git@github.com:Acme/Alpha.git/" jira "http://127.0.0.1:$PORT")
SLUG_N=$(mkrepo n "https://github.com/acme/none" none none)
A="$T/repos/a"
check "slug lower-case, trailing slash dropped" '[ "$SLUG_A" = acme__alpha ]'
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_A/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_A/atlassian-token"

# H6: where via desk-env; DESK_SLUG no longer an override
out=$(cd "$A" && DESK_SLUG=evil__repo "$J" where)
check "where uses desk-env slug, ignores DESK_SLUG" 'printf "%s" "$out" | grep -q "^repo    : acme__alpha$"'
out=$(cd "$A" && DESK_REPO_OVERRIDE=Acme/None "$J" where)
check "DESK_REPO_OVERRIDE switches repo" 'printf "%s" "$out" | grep -q "^repo    : acme__none$"'
out=$(cd "$T/repos/n" && "$J" where)
check "where: Tracker none message" 'printf "%s" "$out" | grep -q "site    : (Tracker is none for acme__none)"'
err=$(cd "$T/repos/n" && "$J" search 'project=KAN' 2>&1); rc=$?
check "search with Tracker none dies with message" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "Tracker is none for acme__none"'

# H6 fallback: desk-env missing, same slugs for a URL table
for url in "git@github.com:Acme/Widget.git" "https://github.com/acme/widget/" "https://github.com/acme/widget.git/" \
           "ssh://git@github.com:443/Acme/Widget.git" "git@github-work:acme/widget.git" \
           "https://gitlab.example.com/group/sub/Widget.git" "github.com:acme/widget" "/srv/git/widget.git" \
           "https://github.com/widget" "git@github.com:/abs/acme/widget.git" ""; do
  URLN=$((${URLN:-0} + 1)); d="$T/repos/url-$URLN"; git init -q "$d"; [ -n "$url" ] && git -C "$d" remote add origin "$url"
  want=$(cd "$d" && node "$ENV_CLI" where | sed -n "s/^SLUG='\(.*\)'$/\1/p")
  got=$(cd "$d" && DESK_ENV_MJS=/nonexistent "$J" where | sed -n 's/^repo    : //p')
  check "fallback slug agrees for '$url' ($want)" '[ "$got" = "$want" ]'
done

# H3: token never on argv, never in xtrace
trace=$(cd "$A" && bash -x "$J" whoami 2>&1)
check "whoami works through curl -K -" 'printf "%s" "$trace" | grep -q "Me <me@example.com>"'
check "bash -x trace does not contain the token" '! printf "%s" "$trace" | grep -q good-token'
check "curl is never given -u" '! printf "%s" "$trace" | grep -qE "curl .* -u "'
( cd "$A" && JIRA_SITE="http://127.0.0.1:$SLOWPORT" JIRA_TOKEN=good-token "$J" whoami >/dev/null ) & BG=$!
seen=""
for _ in $(seq 1 100); do seen="$seen$(ps -axww -o args= | grep '[c]url' || true)"; done
wait $BG
check "ps actually saw the curl call (control)" 'printf "%s" "$seen" | grep -q "127.0.0.1:$SLOWPORT"' 
printf '%s\n' "$seen" | grep good-token | sort -u | cut -c1-240 | sed 's/^/  ps: /'
check "token not visible in ps during a call" '! printf "%s" "$seen" | grep -q good-token'

# H5: bad token -> auth failure, never "no issues"
printf bad-token > "$T/bad"; 
err=$(cd "$A" && JIRA_TOKEN_FILE="$T/bad" "$J" search 'project=KAN' 2>&1); rc=$?
check "search with bad token exits non-zero" '[ $rc -ne 0 ]'
check "search with bad token says auth failed" 'printf "%s" "$err" | grep -q "authentication failed for 127.0.0.1:$PORT\|authentication failed for http://127.0.0.1:$PORT as me@example.com"'
check "search with bad token never prints no issues" '! printf "%s" "$err" | grep -q "no issues"'
err=$(cd "$A" && JIRA_TOKEN_FILE="$T/bad" "$J" get KAN-1 2>&1); rc=$?
check "get with bad token says auth failed" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "authentication failed"'

# get prints the whole ticket, each element in its own labelled section
out=$(cd "$A" && "$J" get KAN-5 2>&1); rc=$?
check "get exits 0" '[ $rc -eq 0 ]'
check "get prints the parent with its type, after type" 'printf "%s\n" "$out" | grep -A1 "^type     : Story$" | grep -qx "parent   : KAN-2 (Epic) the epic"'
check "get prints a custom field longer than 120 characters in full" '[ ${#DESIGN_URL} -gt 120 ] && printf "%s\n" "$out" | grep -qxF "Design : $DESIGN_URL"'
check "get prints Blocks and Relates links under links:" 'printf "%s\n" "$out" | grep -A3 "^links:$" | grep -qx "  is blocked by KAN-3 (Task, Done) first" &&
  printf "%s\n" "$out" | grep -A3 "^links:$" | grep -qx "  blocks KAN-4 (Task, To Do) later" &&
  printf "%s\n" "$out" | grep -A3 "^links:$" | grep -qx "  relates to KAN-8 (Bug, To Do) nearby"'
check "get prints subtasks under subtasks:" 'printf "%s\n" "$out" | grep -A1 "^subtasks:$" | grep -qx "  KAN-9 (Subtask, To Do) a piece"'
check "get prints attachments under attachments:" 'printf "%s\n" "$out" | grep -A1 "^attachments:$" | grep -qxF "  flow.png (image/png, 2048 bytes) https://example.atlassian.net/rest/api/2/attachment/content/10"'
check "get prints remote web links under web links:" 'printf "%s\n" "$out" | grep -A1 "^web links:$" | grep -qxF "  PR 7 https://github.com/acme/alpha/pull/7 (mentioned in)"'
check "get prints the description with wiki escapes removed" 'printf "%s\n" "$out" | grep -qxF "Run {{desk-jira get KAN-5}} and *read_it*."'
check "get leaves a {code} block as written" 'printf "%s\n" "$out" | grep -qxF "{code}grep -c '"'\\\\[x\\\\]'"' f{code}"'
viewed=$(cd "$A" && "$J" view KAN-5 2>&1); rc=$?
check "view prints the same as get" '[ $rc -eq 0 ] && [ "$viewed" = "$out" ]'
helped=$(cd "$A" && "$J" help 2>&1); rc=$?
check "help and --help print the usage" '[ $rc -eq 0 ] && [[ "$helped" == *"desk-jira <command>"* ]] && [ "$(cd "$A" && "$J" --help 2>&1)" = "$helped" ]'
raw=$(cd "$A" && "$J" get KAN-5 --json | jq -r .fields.description | head -n1)
check "get --json keeps the raw description" '[ "$raw" = "Run {{desk\\-jira get KAN\\-5}} and *read\\_it*." ]'
out=$(cd "$A" && "$J" get KAN-6 2>&1); rc=$?
check "get with none of them says so in each section" '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -qx "parent   : -" &&
  printf "%s\n" "$out" | grep -qx "links: none" && printf "%s\n" "$out" | grep -qx "subtasks: none" &&
  printf "%s\n" "$out" | grep -qx "attachments: none" && printf "%s\n" "$out" | grep -qx "web links: none"'
out=$(cd "$A" && "$J" get KAN-7 2>/dev/null); rc=$?
check "get with unreadable web links says so, never none" '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -qx "web links: (could not read them)"'

out=$(cd "$A" && "$J" search 'project=KAN' 2>&1); rc=$?
check "search with good token lists issues" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "^KAN-1"'
err=$(cd "$A" && JIRA_SITE=nonexistent.invalid "$J" search x 2>&1); rc=$?
check "unreachable site fails loudly" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "could not reach"'
err=$(cd "$A" && JIRA_SITE=http://example.com "$J" search x 2>&1); rc=$?
check "plain http to a remote host refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing plain http"'
for site in "http://localhost@127.0.0.1:$PORT" "http://127.0.0.1:$PORT@127.0.0.1:$PORT" "http://127.0.0.1.example.com" \
            "http://localhostevil.com" "http://[::1].example.com" "http://127.0.0.1:x@example.com" "http://127.0.0.1:"; do
  n0=$(wc -l < "$LOG")
  err=$(cd "$A" && JIRA_SITE="$site" "$J" whoami 2>&1); rc=$?
  check "plain http to look-alike $site refused, nothing sent" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing plain http" && [ "$(wc -l < "$LOG")" -eq "$n0" ]'
done
out=$(cd "$A" && JIRA_SITE="http://localhost:$PORT/" "$J" whoami 2>&1); rc=$?
check "plain http to localhost:<port> accepted" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "Me <me@example.com>"'
out=$(cd "$A" && http_proxy=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9 all_proxy=http://127.0.0.1:9 \
  NO_PROXY='' no_proxy='' "$J" whoami 2>&1); rc=$?
check "a local http site bypasses the proxy" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "Me <me@example.com>"'

# H4: body files
printf 'hello from the repo' > "$A/body.md"
out=$(cd "$A" && "$J" comment KAN-1 body.md 2>&1); rc=$?
check "comment with a repo file is sent" '[ $rc -eq 0 ] && tail -n1 "$LOG" | grep -q "hello from the repo"'
printf 'tmp body' > "${TMPDIR:-/tmp}/desk-jira-test-body.md"
out=$(cd "$A" && "$J" comment KAN-1 "${TMPDIR:-/tmp}/desk-jira-test-body.md" 2>&1); rc=$?
check "comment with a TMPDIR file is sent" '[ $rc -eq 0 ]'
printf 'state body' > "$T/state/b.md"
out=$(cd "$A" && DESK_STATE="$T/state" "$J" comment KAN-1 "$T/state/b.md" 2>&1); rc=$?
check "comment with a DESK_STATE file is sent" '[ $rc -eq 0 ]'
n_before=$(wc -l < "$LOG")
for f in "$DESK_CONFIG_ROOT/repos/$SLUG_N/jira-email" "@$DESK_CONFIG_ROOT/repos/$SLUG_A/atlassian-token" /etc/hosts "$A/.git/config" ; do
  err=$(cd "$A" && "$J" comment KAN-1 "$f" 2>&1); rc=$?
  check "comment refuses $f" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
done
ln -sf "$DESK_CONFIG_ROOT/repos/$SLUG_A/atlassian-token" "${TMPDIR:-/tmp}/desk-jira-test-link"
err=$(cd "$A" && "$J" comment KAN-1 "${TMPDIR:-/tmp}/desk-jira-test-link" 2>&1); rc=$?
check "a /tmp symlink to a token is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
err=$(cd "$A" && "$J" edit KAN-1 "description=@/etc/hosts" 2>&1); rc=$?
check "edit field=@file outside roots refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
err=$(cd "$A" && "$J" create Task s /etc/hosts 2>&1); rc=$?
check "create desc-file outside roots refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
err=$(cd "$A" && "$J" attach KAN-1 /etc/hosts 2>&1); rc=$?
check "attach outside roots refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
check "nothing refused reached the stub" '[ "$(wc -l < "$LOG")" -eq "$n_before" ]'

# rest: the REST recipes' writes, with desk-jira's own credentials and the same body-file rule.
printf '{"fields":{"summary":"from rest"}}' > "$A/put.json"
out=$(cd "$A" && "$J" rest put api/3/issue/KAN-1 put.json 2>&1); rc=$?
check "rest PUT sends the body file as JSON, authenticated" '[ $rc -eq 0 ] && tail -n1 "$LOG" | jq -e ".method == \"PUT\" and .path == \"/rest/api/3/issue/KAN-1\" and .authed and (.body | fromjson | .fields.summary) == \"from rest\"" >/dev/null'
out=$(cd "$A" && "$J" rest DELETE api/2/issueLink/999 2>&1); rc=$?
check "rest DELETE with no body; a 404 is an error naming the call" '[ $rc -ne 0 ] && tail -n1 "$LOG" | jq -e ".method == \"DELETE\" and .body == \"\"" >/dev/null && printf "%s" "$out" | grep -q "HTTP 404 from DELETE api/2/issueLink/999"'
n_before=$(wc -l < "$LOG")
err=$(cd "$A" && "$J" rest PUT api/3/issue/KAN-1 /etc/hosts 2>&1); rc=$?
check "rest refuses a body file outside the roots" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to send"'
err=$(cd "$A" && "$J" rest GET api/3/myself 2>&1); rc=$?
check "rest refuses GET and points at api" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "a read is desk-jira api"'
err=$(cd "$A" && "$J" rest PATCH api/3/issue/KAN-1 2>&1); rc=$?
check "rest refuses any other method" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "PUT, POST or DELETE"'
check "nothing rest refused reached the stub" '[ "$(wc -l < "$LOG")" -eq "$n_before" ]'
check "no request anywhere carried a token in its body" '! grep -q "good-token" "$LOG"'

# create assigns the user under §3 jira-assign-self yes, reads the assignee back, and needs
# --route for anyone else
printf '\n## 3. Permissions\n\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `jira-assign-self` | x | `yes` | `yes` |\n' \
  >> "$DESK_CONFIG_ROOT/repos/$SLUG_A/config.md"
SLUG_B=$(mkrepo b "https://github.com/acme/beta" jira "http://127.0.0.1:$PORT"); B="$T/repos/b"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_B/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_B/atlassian-token"
printf 'a body' > "$B/body.md"
sent_assignee() { jq -sc '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | last | .body | fromjson | .fields | if has("assignee") then .assignee else "absent" end' "$LOG"; }
creates() { jq -s '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | length' "$LOG"; }
out=$(cd "$A" && "$J" create Task s body.md --no-lint 2>&1); rc=$?
check "create with assign-self yes sends your accountId" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "{\"accountId\":\"abc\"}" ]'
check "create reads the assignee back" 'printf "%s" "$out" | grep -q "^  assignee: Me$"'
out=$(cd "$A" && "$J" create Task s body.md assignee=me --no-lint 2>&1); rc=$?
check "create assignee=me goes through without --route" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "{\"accountId\":\"abc\"}" ]'
out=$(cd "$A" && "$J" create Task s body.md assignee=null --no-lint 2>&1); rc=$?
check "create assignee=null stays unassigned" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "null" ] && printf "%s" "$out" | grep -q "^  assignee: -$"'
out=$(cd "$A" && "$J" create Task s body.md assignee=none --no-lint 2>&1); rc=$?
check "create assignee=none sends a null assignee, so the ticket is born unassigned" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "null" ] && printf "%s" "$out" | grep -q "^  assignee: -$"'
n1=$(creates)
err=$(cd "$A" && "$J" create Task s body.md assignee=pat@example.com --route --no-lint 2>&1); rc=$?
check "an assignee that cannot be an accountId is refused before any call, naming the forms" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -qF "assignee=pat@example.com is not a form desk-jira sends: assignee=me for you, assignee=none (or null) for no one, or assignee=<accountId>" && [ "$(creates)" -eq "$n1" ]'
err=$(cd "$A" && "$J" create Task s body.md "assignee=Pat Doe" --route --no-lint 2>&1); rc=$?
check "and so is a display name" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -qF "is not a form desk-jira sends" && [ "$(creates)" -eq "$n1" ]'
n0=$(creates)
err=$(cd "$A" && "$J" create Task s body.md assignee=xyz --no-lint 2>&1); rc=$?
check "create for someone else refused without --route" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q -- "--route" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$A" && "$J" create Task s body.md 'assignee={"name":"xyz"}' --no-lint 2>&1); rc=$?
check "create with a non-accountId assignee refused without --route" '[ $rc -ne 0 ] && [ "$(creates)" -eq "$n0" ]'
out=$(cd "$A" && "$J" create Task s body.md assignee=xyz --route --no-lint 2>&1); rc=$?
check "create for someone else with --route sends them" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "{\"accountId\":\"xyz\"}" ] && printf "%s" "$out" | grep -q "^  assignee: xyz$"'
out=$(cd "$B" && "$J" create Task s body.md --no-lint 2>&1); rc=$?
check "create without assign-self sends no assignee" '[ $rc -eq 0 ] && [ "$(sent_assignee)" = "\"absent\"" ] && printf "%s" "$out" | grep -q "^  assignee: -$"'

# Field rules from config §4: required fields per type, no XL outside an Epic, and the top
# priorities only the user sets (never a headless autopilot worker), recorded on the ticket.
SLUG_C=$(mkrepo c "https://github.com/acme/gamma" jira "http://127.0.0.1:$PORT"); C="$T/repos/c"
printf '| Priority | `customfield_10207` `P0=1` `P1=2` `P2=3` `P3=4` |\n| Required fields | `Epic, Story, Task, Bug: customfield_10208, customfield_10207` |\n| Size field | `customfield_10208` |\n| Priorities only you set | `P0` `P1` |\n' \
  >> "$DESK_CONFIG_ROOT/repos/$SLUG_C/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_C/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_C/atlassian-token"
printf 'a body' > "$C/body.md"
sent_fields() { jq -sc '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | last | .body | fromjson | .fields | {s: .customfield_10208, p: .customfield_10207}' "$LOG"; }
puts() { jq -s '[.[] | select(.method == "PUT")] | length' "$LOG"; }
comments_sent() { jq -s '[.[] | select(.method == "POST" and (.path | test("/comment$")))] | length' "$LOG"; }
last_comment() { jq -sr '[.[] | select(.method == "POST" and (.path | test("/comment$")))] | last | .body | fromjson | .body' "$LOG"; }

# The repo and every config row come from one desk-env-cli.mjs run. A `node` ahead on PATH logs
# each run; a desk-env-cli.mjs that refuses --where sends desk-jira down the separate where/get/list/perm
# reads, so the two paths can be compared value for value.
mkdir -p "$T/countbin" "$T/oldenv"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s/node.calls"\nexec "%s" "$@"\n' "$T" "$(command -v node)" > "$T/countbin/node"
chmod +x "$T/countbin/node"
cat > "$T/oldenv/desk-env-cli.mjs" <<EOF
import { spawnSync } from 'node:child_process';
const a = process.argv.slice(2);
if (a.includes('--where')) process.exit(2);
process.exit(spawnSync(process.execPath, ['$ENV_CLI', ...a], { stdio: 'inherit' }).status ?? 1);
EOF
envruns() { : > "$T/node.calls"; ( cd "$1" && shift && PATH="$T/countbin:$PATH" "$J" "$@" ) >/dev/null 2>&1; grep -c 'desk-env-cli\.mjs' "$T/node.calls"; }
check "DS-933 AC1 where starts one desk-env process" '[ "$(envruns "$C" where)" -eq 1 ]'
check "DS-933 AC1 a create its field rules refuse starts one desk-env process" '[ "$(envruns "$C" create Story s body.md --no-lint)" -eq 1 ]'
check "DS-933 AC1 where outside any repo starts one desk-env process" '[ "$(envruns "$T/state" where)" -eq 1 ]'
SLUG_P=$(mkrepo p "https://github.com/acme/parity" jira "http://127.0.0.1:$PORT"); P="$T/repos/p"
printf '| Priority | `customfield_10207` |\n| Required fields | `Story, bug : customfield_1, customfield_2` `task:customfield_3 customfield_1,customfield_3` `Évolution: customfield_4` `no rule here` |\n| Size field | `customfield_10208` |\n| Priorities only you set | `P0` |\n' \
  >> "$DESK_CONFIG_ROOT/repos/$SLUG_P/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_P/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_P/atlassian-token"
printf 'a body' > "$P/body.md"
mkdir -p "$T/repos/unset"; git init -q "$T/repos/unset"; git -C "$T/repos/unset" remote add origin https://github.com/acme/unset
both() { local d="$1" one two; shift
  one=$(cd "$d" && "$J" "$@" 2>&1; echo "rc=$?"); two=$(cd "$d" && DESK_ENV_CLI="$T/oldenv/desk-env-cli.mjs" "$J" "$@" 2>&1; echo "rc=$?")
  [ "$one" = "$two" ] || { printf '  one call:\n%s\n  separate reads:\n%s\n' "$one" "$two"; return 1; }; }
for d in "$A" "$C" "$P" "$T/repos/n" "$T/repos/unset" "$T/state"; do
  check "DS-933 AC2 where in ${d##*/} reads as the separate reads do" 'both "$d" where && both "$d" where --dir'
done
# A rollback can make current a release from before desk-env-cli.mjs, without rewriting the
# desk-jira copied to ~/.local/bin; it then reads through desk-env.mjs, the command line there.
mkdir -p "$T/oldrel"; ln -s "$SRC/desk/bin/desk-env.mjs" "$T/oldrel/desk-env.mjs"
oldrel() { local d="$1" one two; shift
  one=$(cd "$d" && "$J" "$@" 2>&1; echo "rc=$?"); two=$(cd "$d" && DESK_ENV_MJS="$T/oldrel/desk-env.mjs" "$J" "$@" 2>&1; echo "rc=$?")
  [ "$one" = "$two" ] || { printf '  this release:\n%s\n  only desk-env.mjs:\n%s\n' "$one" "$two"; return 1; }; }
check "DS-1305: with only desk-env.mjs in the release, where reads the repo's config as before" 'oldrel "$P" where && oldrel "$C" where'
n0=$(creates)
check "DS-1305:  … and a create its field rules refuse is refused the same way" 'oldrel "$P" create bug s body.md customfield_10207=P0 --no-lint && [ "$(creates)" -eq "$n0" ]'
for ty in Story BUG task Epic ÉVOLUTION; do
  n0=$(creates)
  check "DS-933 AC2 create $ty in a repo of mixed rules is refused as the separate reads refuse it" 'both "$P" create "$ty" s body.md customfield_10207=P0 --no-lint && [ "$(creates)" -eq "$n0" ]'
done
err=$(cd "$P" && "$J" create bug s body.md customfield_10207=P0 --no-lint 2>&1)
check "DS-933 AC2 the one call's rules are the row's rules" 'printf "%s" "$err" | grep -q "a bug needs customfield_1 " && printf "%s" "$err" | grep -q "a bug needs customfield_2 " &&
  ! printf "%s" "$err" | grep -q customfield_3 && printf "%s" "$err" | grep -q "item \"no rule here\" is not" && printf "%s" "$err" | grep -q P0'

n0=$(creates)
err=$(cd "$C" && "$J" create Story s body.md customfield_10207=P2 2>&1); rc=$?
check "create without a required field is refused and names it" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "a Story needs customfield_10208 (config §4 Required fields)" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" create bug s body.md 2>&1); rc=$?
check "create names every missing field, type matched in any case" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "needs customfield_10207" && printf "%s" "$err" | grep -q "needs customfield_10208" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" create Task s body.md customfield_10208= customfield_10207=P2 2>&1); rc=$?
check "create with a required field empty is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "needs customfield_10208" && [ "$(creates)" -eq "$n0" ]'
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P2 --no-lint 2>&1); rc=$?
check "create with every required field goes, options wrapped by name" '[ $rc -eq 0 ] && [ "$(sent_fields)" = "{\"s\":{\"value\":\"M\"},\"p\":{\"value\":\"P2\"}}" ]'
check "create reads back every field it sent" 'printf "%s" "$out" | grep -q "^  customfield_10208: M$" && printf "%s" "$out" | grep -q "^  customfield_10207: P2$"'
check "DS-1232 create prints the new ticket's URL with the site's own scheme, once" 'printf "%s" "$out" | grep -qE "^created KAN-[0-9]+  http://127\.0\.0\.1:$PORT/browse/KAN-[0-9]+$"'
out=$(cd "$C" && "$J" create Story dropped body.md customfield_10208=M customfield_10207=P2 --no-lint 2>&1); rc=$?
check "create names a field that came back empty" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "^  customfield_10207: (empty - the write did not stick)$" && printf "%s" "$out" | grep -q "^  customfield_10208: M$"'

# §4 Field defaults fill a required field the create leaves out: a value, or the parent's own.
SLUG_FD=$(mkrepo fd "https://github.com/acme/defaults" jira "http://127.0.0.1:$PORT"); FD="$T/repos/fd"
printf '| Required fields | `Task: customfield_10209, customfield_10211` `Bug: customfield_10212` |\n| Field defaults | `customfield_10209 = Tech Debt` `customfield_10211 = from parent` |\n' \
  >> "$DESK_CONFIG_ROOT/repos/$SLUG_FD/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_FD/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_FD/atlassian-token"
printf 'a body' > "$FD/body.md"
filled() { jq -sc '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | last | .body | fromjson | .fields | {src: .customfield_10209, repo: .customfield_10211}' "$LOG"; }
calls() { wc -l < "$LOG"; }
# Since request <n>, nothing but the createmeta read that names a missing field's allowed values.
only_meta_since() { tail -n +$(($1 + 1)) "$LOG" | jq -se 'all(.method == "GET" and (.path | startswith("/rest/api/2/issue/createmeta?")))' >/dev/null; }
out=$(cd "$FD" && "$J" create Task "a follow-up" body.md parent=KAN-40 --no-lint 2>&1); rc=$?
check "a follow-up gets the configured source and the parent's repository" '[ $rc -eq 0 ] && [ "$(filled)" = "{\"src\":{\"value\":\"Tech Debt\"},\"repo\":{\"value\":\"alpha\"}}" ]'
out=$(cd "$FD" && "$J" create Task "its own source" body.md parent=KAN-40 customfield_10209=Operations --no-lint 2>&1); rc=$?
check "a field the create gives is not replaced by its default" '[ $rc -eq 0 ] && [ "$(filled)" = "{\"src\":{\"value\":\"Operations\"},\"repo\":{\"value\":\"alpha\"}}" ]'
n0=$(calls)
err=$(cd "$FD" && "$J" create Bug s body.md --no-lint 2>&1); rc=$?
check "a required field with no default is refused before any call but createmeta, naming it" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "a Bug needs customfield_10212 (config §4 Required fields)" && printf "%s" "$err" | grep -q "customfield_10212: §4 Field defaults gives it none" && only_meta_since "$n0"'
n0=$(calls)
err=$(cd "$FD" && "$J" create Bug s body.md customfield_10209=Operations assignee=me --no-lint 2>&1); rc=$?
check "and so is one that names a user and an option, which would otherwise be looked up first" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "a Bug needs customfield_10212" && only_meta_since "$n0"'
n0=$(calls)
err=$(cd "$FD" && "$J" create Task s body.md --no-lint 2>&1); rc=$?
check "a field taken from the parent, on a create with none, is refused before any call but createmeta" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "a Task needs customfield_10211" && printf "%s" "$err" | grep -q "customfield_10211: §4 Field defaults takes it from the parent, and this create names none" && only_meta_since "$n0"'
n0=$(creates)
err=$(cd "$FD" && "$J" create Task s body.md parent=KAN-41 --no-lint 2>&1); rc=$?
check "a parent with the field empty is refused, and nothing is created" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "KAN-41 has no customfield_10211 to give the new ticket" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$FD" && "$J" create Task s body.md parent=KAN-42 --no-lint 2>&1); rc=$?
check "and so is one whose field is an option with an empty value" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "KAN-42 has no customfield_10211 to give the new ticket" && [ "$(creates)" -eq "$n0" ]'
# DS-1136 AC3: fill-defaults fills an existing ticket's blank required fields from §4 Field defaults.
p0=$(puts)
out=$(cd "$FD" && "$J" fill-defaults KAN-43 --dry-run 2>&1); rc=$?
check "DS-1136 AC3 fill-defaults --dry-run names each blank field it would fill, and sends nothing" \
  '[ $rc -eq 0 ] && printf "%s" "$out" | grep -qx "would fill KAN-43 (dry run, nothing sent):" && printf "%s" "$out" | grep -qx "  customfield_10209: Tech Debt" && printf "%s" "$out" | grep -q "^  customfield_10211: .*(from KAN-40)$" && [ "$(puts)" -eq "$p0" ]'
out=$(cd "$FD" && "$J" fill-defaults KAN-43 2>&1); rc=$?
check "DS-1136 AC3 fill-defaults writes the default and the parent's value, and reads them back" \
  '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ] && printf "%s" "$out" | grep -qx "filled KAN-43 from §4 Field defaults - read back:" && printf "%s" "$out" | grep -qx "  customfield_10209: Tech Debt" && [ "$(jq -sc "[.[] | select(.method == \"PUT\" and .path == \"/rest/api/2/issue/KAN-43\")] | last | .body | fromjson | .fields.customfield_10209" "$LOG")" = "{\"value\":\"Tech Debt\"}" ]'
out=$(cd "$FD" && "$J" fill-defaults KAN-43 2>&1); rc=$?
check "DS-1136 AC3 a ticket with nothing blank is left alone" '[ $rc -eq 0 ] && [ "$out" = "nothing to fill on KAN-43" ] && [ "$(puts)" -eq $((p0 + 1)) ]'
out=$(cd "$FD" && "$J" fill-defaults KAN-44 --dry-run 2>&1); rc=$?
check "DS-1136 AC3 a field taken from a parent the ticket lacks is named, the rest still filled" \
  '[ $rc -eq 0 ] && printf "%s" "$out" | grep -qx "  customfield_10209: Tech Debt" && printf "%s" "$out" | grep -qx "  customfield_10211: §4 Field defaults takes it from the parent, and KAN-44 has none"'
out=$(cd "$FD" && "$J" fill-defaults KAN-45 --dry-run 2>&1); rc=$?
check "DS-1136 AC3 a field stored as false is set, not blank, and is not filled over" \
  '[ $rc -eq 0 ] && ! printf "%s" "$out" | grep -q "customfield_10209" && printf "%s" "$out" | grep -q "^  customfield_10211: .*(from KAN-40)$"'
err=$(cd "$FD" && "$J" fill-defaults KAN-44 --force 2>&1); rc=$?
check "DS-1136 fill-defaults takes only --dry-run" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "fill-defaults takes only --dry-run, got: --force"'
out=$(cd "$C" && "$J" create Story dropped-labels body.md customfield_10208=M customfield_10207=P2 'labels=["a"]' --no-lint 2>&1); rc=$?
check "create names a list field that came back as []" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "^  labels: (empty - the write did not stick)$"'
sent_labels() { jq -sc '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | last | .body | fromjson | .fields.labels' "$LOG"; }
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P2 'labels=ux, needs-copy,' --no-lint 2>&1); rc=$?
check "create sends labels=a,b as an array, as Jira takes it" '[ $rc -eq 0 ] && [ "$(sent_labels)" = "[\"ux\",\"needs-copy\"]" ] && printf "%s" "$out" | grep -q "^  labels: "'
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P2 labels=solo --no-lint 2>&1); rc=$?
check "and one label as an array of one" '[ $rc -eq 0 ] && [ "$(sent_labels)" = "[\"solo\"]" ]'
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P2 'labels=["j"]' --no-lint 2>&1); rc=$?
check "a JSON array of labels passes as it is" '[ $rc -eq 0 ] && [ "$(sent_labels)" = "[\"j\"]" ]'
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P2 'labels= ["k"]' --no-lint 2>&1); rc=$?
check "even with a space before it" '[ $rc -eq 0 ] && [ "$(sent_labels)" = "[\"k\"]" ]'
out=$(cd "$C" && "$J" create Subtask s body.md --no-lint 2>&1); rc=$?
check "a type with no rule needs no fields" '[ $rc -eq 0 ]'

n0=$(creates)
err=$(cd "$C" && "$J" create Task s body.md customfield_10208=XL customfield_10207=P2 2>&1); rc=$?
check "create with Size XL on a Task is refused and says to split it" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "split it into tickets of L or smaller" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" create Story s body.md 'customfield_10208={"value":"xl"}' customfield_10207=P2 2>&1); rc=$?
check "create with Size xl as JSON on a Story is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "split it" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" create Story s body.md 'customfield_10208={"id":"10301"}' customfield_10207=P2 2>&1); rc=$?
check "create with Size as an option id is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "by its option name" && [ "$(creates)" -eq "$n0" ]'
out=$(cd "$C" && "$J" create Epic s body.md customfield_10208=XL customfield_10207=P2 --no-lint 2>&1); rc=$?
check "an Epic may be XL" '[ $rc -eq 0 ] && [ "$(sent_fields)" = "{\"s\":{\"value\":\"XL\"},\"p\":{\"value\":\"P2\"}}" ]'
n0=$(creates)
err=$(cd "$C" && "$J" create Epic s body.md issuetype=Task customfield_10208=XL customfield_10207=P2 2>&1); rc=$?
check "an issuetype field overrides the type the rules read" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "XL on a Task" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" create Epic s body.md 'issuetype={"id":"10001","name":"Epic"}' customfield_10208=XL customfield_10207=P2 2>&1); rc=$?
check "create refuses an issuetype carrying an id beside its name" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "pass issuetype by its name" && [ "$(creates)" -eq "$n0" ]'

p0=$(puts)
err=$(cd "$C" && "$J" edit KAN-20 customfield_10208=null 2>&1); rc=$?
check "edit clearing a required field is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to clear customfield_10208: a Story needs it" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && "$J" edit KAN-20 customfield_10207= 2>&1); rc=$?
check "edit setting a required field empty is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing to clear customfield_10207" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && "$J" edit KAN-20 customfield_10208=XL 2>&1); rc=$?
check "edit setting XL on a Story is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "XL on a Story" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && "$J" edit KAN-20 'issuetype={"id":"10000","name":"Epic"}' customfield_10208=XL 2>&1); rc=$?
check "edit refuses an issuetype carrying an id beside its name" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "pass issuetype by its name" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && "$J" edit 'KAN-20?x=1' customfield_10208=XL 2>&1); rc=$?
check "edit refuses a key that is not a key" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "not an issue key" && [ "$(puts)" -eq "$p0" ]'
out=$(cd "$C" && "$J" edit KAN-20 customfield_10208=L 2>&1); rc=$?
check "edit to another size goes" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ] && printf "%s" "$out" | grep -q "customfield_10208: L"'
out=$(cd "$C" && "$J" edit KAN-6 'labels=["x"]' 2>&1); rc=$?
check "edit leaving the required fields alone goes" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 2)) ]'
sent_put() { jq -sc '[.[] | select(.method == "PUT")] | last | .body | fromjson | .fields' "$LOG"; }
out=$(cd "$C" && "$J" edit KAN-20 size=S 2>&1); rc=$?
check "DS-1232 AC2 edit size=S writes the §4 Size field as an option and reads it back" '[ $rc -eq 0 ] && [ "$(sent_put)" = "{\"customfield_10208\":{\"value\":\"S\"}}" ] && printf "%s" "$out" | grep -q "^  customfield_10208: S$"'
p1=$(puts)
err=$(cd "$C" && "$J" edit KAN-20 size=XL 2>&1); rc=$?
check "DS-1232 AC2 size= is held to the Size field rules" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "XL on a Story" && [ "$(puts)" -eq "$p1" ]'

n0=$(creates); p0=$(puts); c0=$(comments_sent)
err=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P1 2>&1); rc=$?
check "create at a top priority without --approved is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q -- "--approved" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && "$J" edit KAN-20 customfield_10207=p0 2>&1); rc=$?
check "edit to a top priority without --approved is refused, any case" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q -- "--approved" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && DESK_AUTOPILOT_WORKER=1 "$J" create Story s body.md customfield_10208=M customfield_10207=P1 --approved "the user said so" 2>&1); rc=$?
check "a headless worker cannot create at a top priority, even with --approved" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "headless autopilot worker" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$C" && DESK_AUTOPILOT_WORKER=1 "$J" edit KAN-20 customfield_10207=P0 2>&1); rc=$?
check "a headless worker cannot edit to a top priority" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "headless autopilot worker" && [ "$(puts)" -eq "$p0" ]'
err=$(cd "$C" && DESK_AUTOPILOT_WORKER=1 "$J" edit KAN-20 'customfield_10207={"id":"10400"}' 2>&1); rc=$?
check "a priority passed as an option id is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "by its name" && [ "$(puts)" -eq "$p0" ]'
out=$(cd "$C" && DESK_AUTOPILOT_WORKER=1 "$J" edit KAN-20 customfield_10207=P2 2>&1); rc=$?
check "a headless worker may set a lower priority" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ]'
check "nothing refused posted a comment" '[ "$(comments_sent)" -eq "$c0" ]'
err=$(cd "$C" && "$J" edit KAN-20 customfield_10207=P2 --approved "not needed" 2>&1); rc=$?
check "--approved on a lower priority is refused" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q -- "--approved is only for" && [ "$(puts)" -eq $((p0 + 1)) ]'
out=$(cd "$C" && "$J" create Story s body.md customfield_10208=M customfield_10207=P1 --approved "Launch blocks on it, per the user" --no-lint 2>&1); rc=$?
check "create at a top priority with --approved goes" '[ $rc -eq 0 ] && [ "$(creates)" -eq $((n0 + 1)) ] && [ "$(sent_fields)" = "{\"s\":{\"value\":\"M\"},\"p\":{\"value\":\"P1\"}}" ]'
check "the decision is recorded on the new ticket" '[ "$(comments_sent)" -eq $((c0 + 1)) ] && last_comment | grep -qxF "customfield_10207 set to P1 by Me: Launch blocks on it, per the user" &&
  last_comment | grep -qxF "(KAN-99/desk-jira priority)" && printf "%s" "$out" | grep -q "recorded on KAN-99"'
out=$(cd "$C" && "$J" edit KAN-20 customfield_10207=P0 --approved="the user: live harm" 2>&1); rc=$?
check "edit to a top priority with --approved= goes and is recorded" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 2)) ] && [ "$(comments_sent)" -eq $((c0 + 2)) ] &&
  last_comment | grep -qxF "customfield_10207 set to P0 by Me: the user: live harm"'

# The hold count a raise prints (raise-holds.mjs has its own suite), from a stubbed helper: its line is
# printed before the write, a failing one is said and the write goes on, and edit --check sends nothing.
cat > "$T/raise-ok.mjs" <<'EOF'
process.stdout.write(`hold count: ${process.argv[2]} at ${process.argv[3]} would hold 2 ready tickets\n`);
EOF
cat > "$T/raise-bad.mjs" <<'EOF'
process.stderr.write('no queue to read\n'); process.exit(1);
EOF
p0=$(puts); c0=$(comments_sent)
out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/raise-ok.mjs" "$J" edit KAN-20 customfield_10207=P1 --approved "the user: launch" 2>&1); rc=$?
check "a raise prints the helper's hold count before the write" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ] &&
  [ "$(printf "%s\n" "$out" | head -n1)" = "hold count: KAN-20 at P1 would hold 2 ready tickets" ]'
out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/raise-ok.mjs" "$J" edit KAN-20 customfield_10207=P0 --approved "the user: launch" --check 2>&1); rc=$?
check "edit --check prints the hold count and sends nothing" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ] && [ "$(comments_sent)" -eq $((c0 + 1)) ] &&
  printf "%s" "$out" | grep -qxF "hold count: KAN-20 at P0 would hold 2 ready tickets" && printf "%s" "$out" | grep -qxF "ok: the edit of KAN-20 passes every check (nothing sent)"'
err=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/raise-ok.mjs" "$J" edit KAN-20 customfield_10207=P0 --check 2>&1); rc=$?
check "a raise the rules refuse still shows what it would hold" '[ $rc -ne 0 ] && [ "$(puts)" -eq $((p0 + 1)) ] &&
  printf "%s" "$err" | grep -qxF "hold count: KAN-20 at P0 would hold 2 ready tickets" && printf "%s" "$err" | grep -q -- "--approved"'
out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/raise-bad.mjs" "$J" edit KAN-20 customfield_10207=P1 --approved "the user: launch" 2>&1); rc=$?
check "a count that cannot be read is said, and the write goes on" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 2)) ] &&
  printf "%s" "$out" | grep -qxF "hold count: could not be read (no queue to read), so which ready tickets KAN-20 at P1 would hold is not known; the raise goes on"'
out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/no-such.mjs" "$J" edit KAN-20 customfield_10207=P0 --approved "the user: launch" --check 2>&1); rc=$?
check "and so is a helper that is not installed" '[ $rc -eq 0 ] && printf "%s" "$out" | grep -q "^hold count: could not be read (it needs node and $T/no-such.mjs: re-run install.sh)"'
for h in raise-bad.mjs no-such.mjs; do
  out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/$h" "$J" edit KAN-20 customfield_10207=P2 --check 2>&1); rc=$?
  check "a value below the two highest is no raise, so $h says nothing" '[ $rc -eq 0 ] && ! printf "%s" "$out" | grep -q "hold count"'
done
out=$(cd "$C" && DESK_RAISE_HOLDS_MJS="$T/raise-ok.mjs" "$J" edit KAN-20 customfield_10208=M 2>&1); rc=$?
check "an edit that sets no priority prints no hold count" '[ $rc -eq 0 ] && ! printf "%s" "$out" | grep -q "hold count"'

# With the built-in priority, Jira reads an option's name, so a decoy value beside it must not pass.
SLUG_D=$(mkrepo d "https://github.com/acme/delta" jira "http://127.0.0.1:$PORT"); D="$T/repos/d"
printf '| Priorities only you set | `Highest` `High` |\n' >> "$DESK_CONFIG_ROOT/repos/$SLUG_D/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_D/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_D/atlassian-token"
p0=$(puts)
for v in 'priority=Highest' 'priority={"value":"","name":"Highest"}' 'priority={"value":"Low","name":"Highest"}' 'priority={"name":"high"}'; do
  err=$(cd "$D" && DESK_AUTOPILOT_WORKER=1 "$J" edit KAN-20 "$v" 2>&1); rc=$?
  check "a headless worker cannot set the built-in priority with $v" '[ $rc -ne 0 ] && [ "$(puts)" -eq "$p0" ]'
done
out=$(cd "$D" && DESK_AUTOPILOT_WORKER=1 "$J" edit KAN-20 priority=Low 2>&1); rc=$?
check "a headless worker may set the built-in priority lower" '[ $rc -eq 0 ] && [ "$(puts)" -eq $((p0 + 1)) ]'
# DS-31: a .md body is converted from markdown to wiki markup on create, comment and edit
# description=@file.md; a body already in wiki markup, and every other body, goes unchanged.
M="$A/md"; mkdir -p "$M"
has(){ grep -qxF -- "$2" "$1"; }
conv(){ (cd "$A" && "$J" md2wiki "$M/$1.md" > "$M/$1.out" 2>"$M/$1.err"); }
same(){ cmp -s "$M/$1.md" "$M/$1.out"; }
# The shape of VPL-288 (not on this site, so rebuilt): ## headings, numbered and dash lists, bold.
cat > "$M/vpl288.md" <<'EOF'
## Summary
Calls are not forwarded to the PA while the user is on another call.

## Steps to reproduce
1. Turn on **Forward when busy** in the app
2. Ring the user from a second phone
   - while they are on a call
3. The call drops

## Expected
- The call reaches the PA
- See [the spec](https://example.com/spec_(v2)) and `forward_when_busy`
EOF
conv vpl288
out=$(cd "$T" && "$J" md2wiki "$M/vpl288.md" 2>&1); rc=$?
check "md2wiki runs outside any repo, with no Jira site or credentials" '[ $rc -eq 0 ] && printf "%s\n" "$out" | cmp -s - "$M/vpl288.out"'
check "every ## heading becomes h2., the same count" '[ "$(grep -c "^h2\. " "$M/vpl288.out")" -eq "$(grep -c "^## " "$M/vpl288.md")" ] && has "$M/vpl288.out" "h2. Steps to reproduce"'
check "no markdown heading is left to render as a numbered list" '! grep -q "^##" "$M/vpl288.out"'
check "numbered items -> #, a nested dash -> #*, bold -> *x*" 'has "$M/vpl288.out" "# Turn on *Forward when busy* in the app" && has "$M/vpl288.out" "#* while they are on a call" && has "$M/vpl288.out" "# The call drops"'
check "dash list -> *, link -> [t|u], backticks -> {{}} with _ escaped" 'has "$M/vpl288.out" "* The call reaches the PA" && has "$M/vpl288.out" "* See [the spec|https://example.com/spec_(v2)] and {{forward\_when\_busy}}"'
# The shape of VPL-83's forwarding codes: asterisks and hashes that must not become effects or lists.
cat > "$M/vpl83.md" <<'EOF'
## Forwarding codes
Dial `**21*07700900123#` to forward every call, and `##21#` to cancel.

```
**61*07700900123*11*20#
#61#
```
EOF
conv vpl83
check "a forwarding code in backticks keeps every * and # as text" 'has "$M/vpl83.out" "Dial {{\*\*21\*07700900123\#}} to forward every call, and {{\#\#21\#}} to cancel."'
check "a forwarding code in a fence goes verbatim in {noformat}" '[ "$(grep -cxF "{noformat}" "$M/vpl83.out")" -eq 2 ] && has "$M/vpl83.out" "**61*07700900123*11*20#" && has "$M/vpl83.out" "#61#"'
# A body already in wiki markup goes byte for byte, even from a .md file (as the skills wrote it).
printf 'h2. Summary\nUse {{desk\\-jira}} and *bold*.\n# one\n# two\n' > "$M/wiki1.md"; conv wiki1
check "a .md file holding wiki markup (h2.) is sent unchanged" 'same wiki1'
printf 'Fixed. To check:\n# Open the page\n# Click save\n\n* as a tutor, with {{x}}\n' > "$M/wiki2.md"; conv wiki2
check "a wiki numbered list after text is not made headings" 'same wiki2'
printf 'See [the PR|https://github.com/acme/alpha/pull/7] and `x`.\n' > "$M/wiki3.md"; conv wiki3
check "a [text|url] link marks the body as wiki, a backtick beside it stays" 'same wiki3'
printf '%s' 'hello, no markup at all' > "$M/plain.md"; conv plain
check "a plain body is sent byte for byte, no newline added" 'same plain'
printf '## Kept\n`as is`\n' > "$M/k.wiki"; (cd "$A" && "$J" md2wiki "$M/k.wiki") > "$M/k.out"
check "a .wiki file is never converted" 'cmp -s "$M/k.wiki" "$M/k.out"'
printf 'h2. Kept\n```\nmd example: ## x\n```\n' > "$M/wiki4.md"; conv wiki4
check "a wiki heading anywhere keeps the body unchanged, a fence beside it included" 'same wiki4'
printf 'This is *important*.\n- one\n- two\n' > "$M/wiki5.md"; conv wiki5
check "a wiki - list beside *bold* is sent unchanged, bold kept bold" 'same wiki5'
printf -- '- one\n- two with \\-escaped\n' > "$M/md6.md"; conv md6
check "a - list with nothing wiki-like beside it converts" 'has "$M/md6.out" "* one"'
printf '```\nh2. inside a fence\n```\n## Real\n' > "$M/md5.md"; conv md5
check "wiki inside a fence does not stop a markdown body converting" 'has "$M/md5.out" "h2. Real" && has "$M/md5.out" "h2. inside a fence"'
err=$(cd "$A" && "$J" md2wiki "$M/missing.md" 2>&1); rc=$?
check "md2wiki of a missing file is an error" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "file not found"'
# The converter runs isolated: a module planted in the working directory is not imported.
mkdir -p "$T/cwd"; for m in re sys os encodings; do printf 'print("PLANTED-%s")\n' "$m" > "$T/cwd/$m.py"; done
printf '## Hi\n' > "$T/cwd/b.md"
out=$(cd "$T/cwd" && PYTHONPATH="$T/cwd" "$J" md2wiki b.md 2>&1)
check "a re.py in the working directory or on PYTHONPATH is not run" '[ "$out" = "h2. Hi" ]'

# What create, comment and edit send.
last_desc() { jq -sj '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | last | .body | fromjson | .fields.description' "$LOG"; }
last_put_desc() { jq -sj '[.[] | select(.method == "PUT")] | last | .body | fromjson | .fields.description' "$LOG"; }
last_body() { jq -sj '[.[] | select(.method == "POST" and (.path | test("/comment$")))] | last | .body | fromjson | .body' "$LOG"; }
out=$(cd "$A" && "$J" create Story s md/vpl288.md --no-lint 2>&1); rc=$?
check "create converts a .md description" '[ $rc -eq 0 ] && last_desc | cmp -s - "$M/vpl288.out"'
out=$(cd "$A" && "$J" create Story s md/wiki1.md --no-lint 2>&1); rc=$?
check "create sends a wiki .md description unchanged" '[ $rc -eq 0 ] && last_desc | cmp -s - "$M/wiki1.md"'
printf '## Not converted\n' > "$M/lit.txt"
out=$(cd "$A" && "$J" create Story s md/lit.txt --no-lint 2>&1); rc=$?
check "create sends a .txt description unchanged" '[ $rc -eq 0 ] && [ "$(last_desc)" = "## Not converted" ]'
out=$(cd "$A" && "$J" comment KAN-1 md/vpl83.md 2>&1); rc=$?
check "comment converts a .md body" '[ $rc -eq 0 ] && last_body | cmp -s - "$M/vpl83.out"'
out=$(cd "$A" && "$J" comment KAN-1 md/k.wiki 2>&1); rc=$?
check "comment sends a .wiki body unchanged" '[ $rc -eq 0 ] && last_body | cmp -s - "$M/k.wiki"'
out=$(cd "$A" && "$J" edit KAN-20 description=@md/vpl288.md 2>&1); rc=$?
check "edit description=@file.md converts" '[ $rc -eq 0 ] && last_put_desc | cmp -s - "$M/vpl288.out"'
out=$(cd "$A" && "$J" edit KAN-20 description=@md/wiki2.md 2>&1); rc=$?
check "edit description=@file.md of wiki markup goes unchanged" '[ $rc -eq 0 ] && last_put_desc | cmp -s - "$M/wiki2.md"'

# No Status, Priority, P0-P4 or Size line in a description; a first-line Size passes only where
# config names no §4 Size field (repo A has none, repo C has customfield_10208).
n0=$(creates); p0=$(puts)
for body in 'Priority: P2' '**Status:** In Progress' 'Launch Priority: P1' '* P1' 'h2. Context\nPriority = High' 'Intro\n\nSize: M'; do
  printf "$body\n" > "$M/fact.md"
  err=$(cd "$A" && "$J" create Story s md/fact.md --no-lint 2>&1); rc=$?
  check "create refuses a description line: $body" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "live in their fields" && [ "$(creates)" -eq "$n0" ]'
done
printf 'a body\n' > "$M/lit2.txt"
err=$(cd "$A" && "$J" create Story s md/lit2.txt 'description=Status: Done' --no-lint 2>&1); rc=$?
check "create refuses a Status line passed as a description= field" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "live in their fields" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$A" && "$J" create Story s md/lit2.txt description=@md/fact.md --no-lint 2>&1); rc=$?
check "create refuses a description=@file.md carrying a Size line" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "live in their fields" && [ "$(creates)" -eq "$n0" ]'
err=$(cd "$A" && "$J" edit KAN-20 'description=Status: Not Started' 2>&1); rc=$?
check "edit refuses a Status line in the description" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing line 1" && [ "$(puts)" -eq "$p0" ]'
printf 'Size: M\n\nh2. Context\nVPL-82 says Status: Not Started while it is In Progress, and P1 is the field.\n' > "$M/ok.md"
out=$(cd "$A" && "$J" create Story s md/ok.md --no-lint 2>&1); rc=$?
check "a first-line Size with no §4 Size field, and status quoted mid-sentence, pass" '[ $rc -eq 0 ] && [ "$(creates)" -eq $((n0 + 1)) ]'
printf '## Bug\nThe handler reads it:\n\n```python\nstatus = resp.status_code\np1 = Point(0, 0)\n```\n\n```\npriority: high\nsize: 3\n```\n' > "$M/codeok.md"
out=$(cd "$A" && "$J" create Story s md/codeok.md --no-lint 2>&1); rc=$?
check "status, priority and size lines inside code blocks are code, not fields" '[ $rc -eq 0 ] && [ "$(creates)" -eq $((n0 + 2)) ]'
n0=$((n0 + 1))
cp "$M/ok.md" "$C/ok.md"
err=$(cd "$C" && "$J" create Story s ok.md customfield_10208=M customfield_10207=P2 2>&1); rc=$?
check "a first-line Size is refused where §4 names a Size field" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "refusing line 1" && [ "$(creates)" -eq $((n0 + 1)) ]'
# facts prints the lines those checks refuse, for a writer that removes them first.
printf 'Size: M\n\nh2. Context\nStatus: Done\n{code}\nsize: 3\n{code}\n' > "$M/facts.wiki"
out=$(cd "$A" && "$J" facts md/facts.wiki 2>&1); rc=$?
check "facts names each refused line, not a first-line Size with no §4 Size field, nor code" '[ $rc -eq 0 ] && [ "$out" = "4:Status: Done" ]'
cp "$M/facts.wiki" "$C/facts.wiki"
out=$(cd "$C" && "$J" facts facts.wiki 2>&1); rc=$?
check "facts names a first-line Size where §4 names a Size field" '[ $rc -eq 0 ] && [ "$out" = "$(printf "1:Size: M\n4:Status: Done")" ]'

# link takes any type the site has, by name or by its wording from KEY's side; unlink removes one.
# The stub keeps posted links on both issues and drops a deleted one from both.
L(){ : > "$LOG"; out=$(cd "$A" && "$J" "$@" 2>&1); rc=$?; }
posted(){ grep '"method": "POST"' "$LOG" | grep issueLink | jq -r .body | jq -r '"\(.type.name) \(.inwardIssue.key) \(.outwardIssue.key)"'; }
deletes(){ grep -c '"method": "DELETE"' "$LOG"; }
L link KAN-30 relates KAN-31
check "link relates: a Relates link, KEY inward, read back" '[ $rc -eq 0 ] && [ "$(posted)" = "Relates KAN-30 KAN-31" ] && [ "$out" = "linked: KAN-30 relates to KAN-31 (read back)" ]'
L link KAN-31 relates-to KAN-30
check "a symmetric link already there from the other side is skipped" '[ $rc -eq 0 ] && [ -z "$(posted)" ] && printf "%s" "$out" | grep -q "^already linked"'
L link KAN-30 duplicates KAN-32
check "link duplicates: outward wording puts KEY inward" '[ $rc -eq 0 ] && [ "$(posted)" = "Duplicate KAN-30 KAN-32" ] && printf "%s" "$out" | grep -qx "linked: KAN-30 duplicates KAN-32 (read back)"'
L link KAN-30 is-duplicated-by KAN-33
check "link is-duplicated-by: inward wording puts OTHER inward" '[ $rc -eq 0 ] && [ "$(posted)" = "Duplicate KAN-33 KAN-30" ] && printf "%s" "$out" | grep -qx "linked: KAN-30 is duplicated by KAN-33 (read back)"'
L link KAN-32 duplicates KAN-30
check "the reverse of an existing Duplicate link is refused" '[ $rc -ne 0 ] && [ -z "$(posted)" ] && printf "%s" "$out" | grep -q "reverse"'
L link KAN-34 Cloners KAN-30
check "link by type name (Cloners) reads as the outward verb" '[ $rc -eq 0 ] && [ "$(posted)" = "Cloners KAN-34 KAN-30" ] && printf "%s" "$out" | grep -qx "linked: KAN-34 clones KAN-30 (read back)"'
L link KAN-34 "is cloned by" KAN-31
check "link with spaced inward wording" '[ $rc -eq 0 ] && [ "$(posted)" = "Cloners KAN-31 KAN-34" ]'
L link KAN-30 BLOCKED-BY KAN-34
check "link blocked-by in any case is a Blocks link with OTHER inward" '[ $rc -eq 0 ] && [ "$(posted)" = "Blocks KAN-34 KAN-30" ] && printf "%s" "$out" | grep -qx "linked: KAN-30 is blocked by KAN-34 (read back)"'
L link KAN-30 frobs KAN-31
check "an unknown type is refused and the site's types are named" '[ $rc -ne 0 ] && [ -z "$(posted)" ] && printf "%s" "$out" | grep -q "Duplicate (duplicates / is duplicated by)"'

L unlink KAN-30 KAN-32
check "unlink sends one DELETE and says what it removed" '[ $rc -eq 0 ] && [ "$(deletes)" = 1 ] && printf "%s\n" "$out" | grep -qx "unlinked: KAN-30 duplicates KAN-32 (read back)"'
check "unlink prints the links left, without the removed one" 'printf "%s\n" "$out" | grep -qx "links:" && printf "%s\n" "$out" | grep -q "^  relates to KAN-31 " && ! printf "%s\n" "$out" | grep -q "^  duplicates KAN-32"'
L get KAN-32
check "the link is gone from the other issue too" 'printf "%s\n" "$out" | grep -qx "links: none"'
L unlink KAN-30 KAN-32
check "unlink with no link between them deletes nothing and says so" '[ $rc -eq 0 ] && [ "$(deletes)" = 0 ] && printf "%s\n" "$out" | grep -qx "not linked: KAN-30 has no link to KAN-32"'
L link KAN-30 blocks KAN-31
L unlink KAN-30 KAN-31
check "unlink refuses when two types link them, and names both" '[ $rc -ne 0 ] && [ "$(deletes)" = 0 ] && printf "%s" "$out" | grep -q "Blocks: blocks" && printf "%s" "$out" | grep -q "Relates: relates to"'
L unlink KAN-30 KAN-31 relates
check "unlink with a type removes only that type" '[ $rc -eq 0 ] && [ "$(deletes)" = 1 ] && printf "%s\n" "$out" | grep -qx "unlinked: KAN-30 relates to KAN-31 (read back)" && printf "%s\n" "$out" | grep -q "^  blocks KAN-31 "'
out=$(cd "$A" && JIRA_SITE="http://127.0.0.1:$KEEPPORT" "$J" unlink KAN-30 KAN-31 2>&1); rc=$?
check "a delete the read-back still shows fails" '[ $rc -ne 0 ] && printf "%s" "$out" | grep -q "still shows: relates to KAN-31"'
L link KAN-30 blocks KAN-30
check "a self link is refused" '[ $rc -ne 0 ] && [ -z "$(posted)" ]'

# lint checks a ticket or a draft against the ticket template; create refuses a blocking finding.
LD="$A/lint"; mkdir -p "$LD"
# A draft with every section the template asks for (repo A's Size field is the site's "Size").
clean(){ cat <<'EOF'
_Context: none._

## Outcome
Reviewers see what a ticket lacks before it reaches a batch.

## Acceptance criteria
1. AC1: Given a draft, when lint runs, then it lists each finding with its severity.

## Verification
* Unit: tests/test_jira.sh.

## Design
No UI.

## Out of scope
* None.

## Decisions
* 2026-10-17 Ben: lint before create.

## Build on
* `bin/desk-jira`
EOF
}
clean > "$LD/clean.md"
lint(){ out=$(cd "$A" && "$J" lint "$@" 2>&1); rc=$?; }
lint "$LD/clean.md" customfield_10208=M
check "lint: a clean draft has no findings and exits 0" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
# Each blocking finding: the clean draft with one thing changed.
clean | grep -v -e '^## Acceptance criteria' -e '^1\. AC1' > "$LD/nocrit.md"
lint "$LD/nocrit.md" customfield_10208=M
check "lint: no acceptance criteria is blocking, exit 1" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no acceptance criteria"'
for open in 'TBD' 'TODO' 'needs a decision' 'proposal for' 'decide'; do
  clean | awk -v o="$open" '{ print } /^\* None\.$/ { print "* Whether to " o " the rest." }' > "$LD/open.md"
  lint "$LD/open.md" customfield_10208=M
  check "lint: an open decision ($open) is blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* leaves a decision open"'
done
clean | awk '{ print } /^Reviewers see/ { print "Should it also fix them?" }' > "$LD/q.md"
lint "$LD/q.md" customfield_10208=M
check "lint: a question mark in scope is blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* asks a question in Outcome"'
clean | awk '{ print } /^Reviewers see/ { print "See `a?` and https://example.com/a?b=1." } /^\* Unit/ { print "* Manual: does it list them?" }' > "$LD/q2.md"
lint "$LD/q2.md" customfield_10208=M
check "lint: a question mark outside scope, in code or in a URL is not" '[ $rc -eq 0 ]'
clean | grep -v -e '^## Design' -e '^No UI' > "$LD/nodesign.md"
lint "$LD/nodesign.md" customfield_10208=M
check "lint: no design link and no No UI line is blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link"'
clean | awk '{ if ($0 == "No UI.") print "https://www.figma.com/design/Ab/x?node-id=1-2"; else print }' > "$LD/figma.md"
lint "$LD/figma.md" customfield_10208=M
check "lint: a design URL in the Design section passes" '[ $rc -eq 0 ]'
for term in 'Terminal output only.' 'Terminal output only: desk-q prints one more column.' 'CLI output only.'; do
  clean | awk -v t="$term" '{ if ($0 == "No UI.") print t; else print }' > "$LD/terminal.md"
  lint "$LD/terminal.md" customfield_10208=M
  check "#1447 AC4 lint: a Design section saying \"$term\" passes" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "no design link"'
done
clean | awk '{ if ($0 == "No UI.") print "Terminal output changes: a new panel."; else print }' > "$LD/terminal2.md"
lint "$LD/terminal2.md" customfield_10208=M
check "#1447 AC4 lint: a Design line that does not say terminal output only is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link"'
clean | grep -v -e '^## Design' -e '^No UI' | awk '{ print } /^Reviewers see/ { print "Terminal output only." }' > "$LD/terminal3.md"
lint "$LD/terminal3.md" customfield_10208=M
check "#1447 AC4 lint: \"Terminal output only\" outside a Design section is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link"'
gwtblock(){ clean | awk -v o="$1" -v c="$2" -v b="$3" '/^1\. AC1/ { print o; n = split(b, l, "|"); for (i = 1; i <= n; i++) print l[i]; print c; next } { print }' > "$LD/gwt.md"; lint "$LD/gwt.md" customfield_10208=M; }
gwtblock '```' '```' 'Given a draft|When lint runs|Then it lists each finding'
check "DS-824 AC1 lint: Given/When/Then lines only inside a fence are criteria" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "no acceptance criteria"'
gwtblock '{noformat}' '{noformat}' '# AC1: Given a draft, when lint runs, then it lists each finding.'
check "DS-824 AC1 lint: Given/When/Then lines only inside a {noformat} block are criteria" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "no acceptance criteria"'
gwtblock '{noformat}' '{noformat}' '1. AC1: Given a draft|When lint runs|Then it lists each finding'
check "DS-824 AC1 lint: numbered Given/When/Then lines inside a {noformat} block are criteria" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "no acceptance criteria"'
gwtblock '```' '```' 'npm test|echo done'
check "DS-824 AC3 lint: a preformatted block with no Given/When/Then line is still no acceptance criteria" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no acceptance criteria"'
gwtblock '```' '```' 'if [ -f x ]|then|  echo ok|fi'
check "DS-824 AC3 lint: a shell block with then on its own line is still no acceptance criteria" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no acceptance criteria"'
gwtblock '```' '```' 'Given a draft|When lint runs|Then it shows TBD'
check "DS-824 lint: an open decision in preformatted criteria is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* leaves a decision open"'
clean | grep -v -e '^## Design' -e '^No UI' | awk '/^1\. AC1/ { print "```"; print "Given a draft"; print "Then it lists each finding"; print "```"; print "```"; print "No UI."; print "echo TODO"; print "```"; next } { print }' > "$LD/gwt2.md"
lint "$LD/gwt2.md" customfield_10208=M
check "DS-824 lint: another block under the criteria heading stays code" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link" && ! printf "%s\n" "$out" | grep -q -e "no acceptance criteria" -e "leaves a decision open"'
gwtblock '{noformat}' '{noformat}' 'Given the job|When it runs|Then p95 in production is under 300 ms'
check "DS-824 lint: a production run in preformatted criteria is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, a live production run"'
clean | grep -v -e '^## Acceptance criteria' -e '^1\. AC1' | awk '{ print } /^Reviewers see/ { print "{noformat}"; print "Given a draft"; print "When lint runs"; print "Then it lists each finding"; print ""; print "Given a clean draft"; print "Then it says ok"; print "{noformat}" }' > "$LD/gwtout.md"
lint "$LD/gwtout.md" customfield_10208=M
check "#1488 AC1 lint: unlabelled Given/When/Then criteria outside a criteria heading are listed numbered, for admit to move" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no acceptance criteria section, but 2 Given/When/Then criteria with no AC labels (line [0-9]*, [0-9]*): move them under an \"Acceptance criteria\" heading as AC1: … items$"'
clean | grep -v -e '^## Design' -e '^No UI' | awk '{ print } /^\* `bin\/desk-jira`/ { print ""; print "## References"; print "* https://www.figma.com/design/Ab/x?node-id=1-2" }' > "$LD/figmaref.md"
lint "$LD/figmaref.md" customfield_10208=M
check "DS-824 AC2 lint: a Figma URL under a References heading is a design link" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "no design link"'
clean | grep -v -e '^## Design' -e '^No UI' | awk '{ print } /^\* `bin\/desk-jira`/ { print ""; print "## References"; print "* https://example.com/spec" }' > "$LD/otherref.md"
lint "$LD/otherref.md" customfield_10208=M
check "DS-824 AC4 lint: no design-tool URL anywhere and no No UI line is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link"'
clean | grep -v -e '^## Design' -e '^No UI' | awk '{ print } /^\* `bin\/desk-jira`/ { print ""; print "## References"; print "* https://claude.ai/design/p/1a2b" }' > "$LD/cdref.md"
lint "$LD/cdref.md" customfield_10208=M
check "DS-824 lint: a Claude Design link outside the Design section is not a design link" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: no design link"'
for w in code noformat; do
  clean | awk -v w="$w" '{ print } /^Reviewers see/ { print "The word `" w "` is text here." }' > "$LD/span.md"
  lint "$LD/span.md" customfield_10208=M
  check "DS-667 AC1/AC2 lint: the word $w in a code span opens no block, and every later section is read" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
done
clean | awk '{ print } /^Reviewers see/ { print "{code}"; print "Whether to decide the rest: TBD"; print "{code}" }' > "$LD/codeblock.md"
lint "$LD/codeblock.md" customfield_10208=M
check "DS-667 AC3 lint: a real {code} block stays code, and the sections after it are still read" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q -e "leaves a decision open" -e "no acceptance criteria" -e "no design link" -e "no \"Out of scope\"" -e "no \"Verification\""'
clean | awk '{ print } /^Reviewers see/ { print "{code}}"; print "Whether to decide the rest: TBD"; print "{code}"; print "{code}"; print "x"; print "{{code}" }' > "$LD/bracecode.md"
lint "$LD/bracecode.md" customfield_10208=M
# A line starting {code makes desk-jira read the draft as wiki, so its ## headings draw a rendering
# advisory: assert on what the tags hide, as AC3 does, not on an empty output.
check "DS-667 lint: a {code} tag touching a lone brace of code still opens and closes its block" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q -e "leaves a decision open" -e "no acceptance criteria" -e "no design link" -e "no \"Out of scope\"" -e "no \"Verification\""'
lint "$LD/clean.md"
check "lint: Size unset is blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: Size is unset"'
{ printf 'Size: S\n\n'; clean; } > "$LD/sized.md"
lint "$LD/sized.md"
check "lint: a first-line Size counts as set" '[ $rc -eq 0 ]'
lint "$LD/clean.md" Subtask
check "lint: a subtask needs no Size (its parent is sized)" '[ $rc -eq 0 ]'
for ac in 'then KAN-3 is linked to KAN-4' 'then link KAN-2289 to this ticket' "then set KAN-2289's status to Done" 'then KAN-3 moves to Done' 'then KAN-3 closes' 'then add a comment to KAN-3' 'then a link to KAN-4 is added' 'then this blocks KAN-4' 'then the KAN-3 link is added' 'then the link from KAN-3 to KAN-4 is added' 'then remove the link from KAN-3' 'then the labels of KAN-3 are updated' 'then KAN-3 and KAN-4 move to Done' 'then KAN-3 can close' 'then KAN-3 gets a comment' 'then KAN-3 has the needs-review label' "then KAN-3's block is removed" "then KAN-3's status is set to Done" 'then the field is set in Jira' "then KAN-3's label becomes needs-review" 'then a comment in KAN-3 is posted' "then KAN-3's comment is modified" "then KAN-3's block on KAN-4 is lifted" "then KAN-3's link should go" 'then KAN-3 is given a label' "then KAN-3's block on the parent is lifted" "then KAN-3's comment appears" 'then post a comment in KAN-3' "then post KAN-3's comment" "then KAN-3's block ceases to exist" "then lift KAN-3's block on KAN-4" 'then post it as a comment in KAN-3' "then post the result as KAN-3's comment" "then KAN-3's comment says the build passed" "then KAN-3's comment shows up" "then KAN-3's block does not exist" 'then the old dependency is replaced by a link from KAN-3 to KAN-4' 'then confirm by a comment in KAN-3' 'then notify the team by a comment in KAN-3' 'then the zero-row case is covered by a comment in KAN-3 posted at merge' "then the zero-row case is covered by KAN-3's block, lifted at release" 'then the p95 is measured in production' 'then an operator restarts the service'; do
  clean | awk -v a="$ac" '{ print } /^1\. AC1/ { print "2. AC2: Given a filed ticket, when it is picked up, " a "." }' > "$LD/ac.md"
  lint "$LD/ac.md" customfield_10208=M
  check "lint: a criterion the worker cannot do ($ac) is blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do"'
done
clean | awk '{ print } /^1\. AC1/ { print "2. AC2: Given a live session, when the link is created, then it is read back." }' > "$LD/acok.md"
lint "$LD/acok.md" customfield_10208=M
check "lint: a criterion about link code, or a live session, is one the worker can do" '[ $rc -eq 0 ]'
for ac in "The zero-row case is already covered by the KAN-2289 'empty reads' block; don't duplicate it." "The zero-row case is already covered by KAN-2289's block; don't duplicate it." 'The block in KAN-2289 already handles the zero-row case.' "Given the zero-row case, when the suite runs, then KAN-2289's block covers it." 'Given the zero-row case, when the suite runs, then the block in KAN-2289 covers it.'; do
  clean | awk -v a="$ac" '{ print } /^1\. AC1/ { print "2. AC2: " a }' > "$LD/acref.md"
  lint "$LD/acref.md" customfield_10208=M
  check "#1891 AC1 lint: a ticket key named only as a reference ($ac) is not a Jira write" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "a Jira write"'
done
acline(){ clean | awk -v a="$1" '{ print } /^1\. AC1/ { print "2. AC2: " a }' > "$LD/acq.md"; lint "$LD/acq.md" customfield_10208=M; }
acline 'Given one shared server check, "is billing live?", when the account page loads, then it reads that one answer.'
check "lint: a question mark only inside a quoted phrase is not an open question" '[ $rc -eq 0 ]'
acline 'Given one shared server check, "is billing live", when the account page loads, then should it read that answer?'
check "lint: a criterion ending in an unquoted question mark is still an open question" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* asks a question in Acceptance criteria"'
acline 'Given an invite link ending ?reschedule=1, when the invitee opens it, then the reschedule form shows.'
check "DS-1434 AC1 lint: a question mark that only starts a URL query is not an open question" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "asks a question"'
acline 'Given an invite link https://example.com/invite?reschedule=1, when the invitee opens it, should the reschedule form show?'
check "DS-1434 AC2 lint: a clause ending in a question mark beside a URL query is still an open question" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* asks a question in Acceptance criteria"'
acline 'Given a lapsed subscriber, when the billing page renders, then it shows the upgrade banner. On production before B07 this is what every subscriber sees.'
check "lint: a sentence saying what production shows is not a production run" '[ $rc -eq 0 ]'
acline 'Given the release, when it ships, then p95 latency in production is under 300 ms.'
check "lint: a then-clause only production can meet is still a production run" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, a live production run"'
acline 'Given the billing tables, when a read-only query is run against the live database, then it returns no orphaned subscriptions.'
check "lint: a read-only query run against the live database is still a production run" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, a live production run"'
# DS-1159: a criterion typed ops or person is one only an operator or a person meets, after the merge.
typedac(){ clean | awk -v a="$1" '{ print } /^1\. AC1/ { print "2. " a }' > "$LD/typed.md"; lint "$LD/typed.md" customfield_10208=M; }
for a in 'AC2 (ops): Given the old Slack DM, when the operator deletes it by hand, then it is gone.' \
  'AC2 (person): Given the release, when it ships, then p95 latency in production is under 300 ms.' \
  'AC2 (Ops): Given the billing tables, when a read-only query is run against the live database, then it returns no orphaned subscriptions.'; do
  typedac "$a"
  check "DS-1159 AC1 lint: a criterion typed ops or person is accepted ($a)" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "^blocking"'
done
typedac 'AC2: Given the old Slack DM, when the operator deletes it by hand, then it is gone.'
check "DS-1159 AC1 lint: the same criterion untyped still blocks" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, an operator or human step"'
typedac 'AC2 (dev): Given the old Slack DM, when the operator deletes it by hand, then it is gone.'
check "DS-1159 AC1 lint: a type other than ops or person is no type" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "an operator or human step"'
typedac 'AC2 (ops): Given the old Slack DM, when it is deleted, then it is gone.\n- Given a park, when desk-q renders, then the operator signs it off by hand.'
check "DS-1159 AC1 lint: the type ends with its criterion, so an unlabelled one after it still blocks" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "an operator or human step.*the operator signs it off by hand"'
# Words that sit only in quoted copy, an example list or a note naming where a value comes from
# leave nothing open and ask nobody to act; the same words in the ticket's own prose still block.
# desk-jira reads a body only from inside the repo's worktree, so each fixture is copied into it first.
for n in 1436 1423 1447; do
  cp "$S/fixtures/ticket-lint/gh-$n-v1.md" "$LD/gh-$n-v1.md"
  lint "$LD/gh-$n-v1.md" customfield_10208=M
  check "DS-1014 lint: the first version of GitHub #$n has no blocking finding" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "^blocking"'
done
# DS-1647's first draft, its AC1 rebuilt from the filed one with the override clause as the outcome
# records it: "set by hand" in a Given clause carried on by ", and" is setup a worker can build.
cp "$S/fixtures/ticket-lint/ds-1647-v1.md" "$LD/ds-1647-v1.md"
lint "$LD/ds-1647-v1.md" Task customfield_10208=S
check "DS-1648 AC7 lint: DS-1647's first-draft AC1 is a criterion a worker can do" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "^blocking" && grep -q "and the cap row.s override note says it was set by hand with desk-env machine set, when" "$LD/ds-1647-v1.md"'
acline "Given the worker cap, and the cap row's note, when the check runs, then the operator sets it by hand."
check "DS-1648 AC7 lint: a person step after a Given carried on by , and still blocks" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "an operator or human step"'
openline(){ clean | awk -v o="$1" '{ print } /^Reviewers see/ { print o }' > "$LD/open2.md"; lint "$LD/open2.md" customfield_10208=M; }
for o in 'A "Decide whether…" Task is left out.' 'A “TBD” label is left out.' 'A `decide` task is left out.' 'It skips work (rotate a key, promote rules, decide a policy).' 'It skips work (for example tickets marked TBD).' 'It reports one ("decide") per line.' 'Neither leaves anything for anyone to decide.' \
  'It reports "leaves a decision open ("decide")" per line.' "The label is 'TBD'." "The label is ‘TBD’." 'Skip unfinished labels (e.g. the TBD label).' 'Nothing is left to decide.' 'The filter omits placeholder statuses (draft, TBD, and archived).'; do
  openline "$o"
  check "DS-1014 AC1 lint: an open-decision word only in quotes, backticks or an example list is not an open decision ($o)" '[ $rc -eq 0 ]'
done
for o in 'Decide whether to ship it.' 'The fee is TBD (rotate a key, promote rules, set a policy).' 'Ship it (decide by Friday).' 'The fee (to confirm) is 5.' \
  'The currency is unresolved (decide the currency, confirm the tax treatment, and ask Finance to approve).' 'Ship it (decide by Friday, then notify X, and publish).' \
  'Ship it (decide the price, with the PO, at the review).' 'Do not ship until we decide whether there is anything left to decide.' \
  'Do not ship anything until the owner gets to decide.' 'Nothing else remains but to decide the fee.' "Don't skip it: it's TBD." \
  "For '90s invoices, decide how long to retain customers' records." 'Use a supported tier (e.g. Standard; decide which tier to use before shipping).'; do
  openline "$o"
  check "DS-1014 AC3 lint: an open-decision word in plain prose still blocks ($o)" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* leaves a decision open"'
done
for a in 'Given a fee (entered by hand in /desk-setup costs, never guessed), when Costs renders, then it shows the fee.' 'Given a fee (set by hand in subscriptions.md), when Costs renders, then it shows the fee.' 'Given a fee, when Costs renders, then it says "set it by hand".' \
  'Given a fee (entered by hand in the operator console), when Costs loads, then it shows the fee.'; do
  acline "$a"
  check "DS-1014 AC2 lint: a person-step word only in a value-source note or a quote is not a person step ($a)" '[ $rc -eq 0 ]'
done
for a in 'Given a fee, when Costs renders, then an operator enters it by hand (recorded in /desk-setup costs).' 'Given a fee, when Costs renders, then it is checked (manually, by the reviewer).' \
  'Given the form, when it opens, then the fee is saved (entered by the operator after the reviewer signs off).' \
  'Given a fee, when it is applied, then it is kept (read the logs, then run it manually).' \
  'Given an account, when it opens, then it is ready (set up the account manually by phone).' \
  'Given a fee, when it is saved, then it is kept (from then on the operator signs off).'; do
  acline "$a"
  check "DS-1014 AC3 lint: a person step in the criterion's own action still blocks ($a)" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, an operator or human step"'
done
# GitHub #1835: a Given clause sets up the fixture, so a person step named only there is not the
# criterion's action. The first fixture is #1540's AC1 as first written, from its edit history.
for a in 'Given a ticket with a live park file whose question names a person step (a script sign-off) and an open PR whose CI is red on that person-gated check plus other checks, when `needs-you list` runs for its repo, then the ticket is listed as an item needing the person' \
  'Given a park whose question asks the operator to sign off the script, when desk-q renders, then it shows under Needs you.' \
  'Given the then-current operator sign-off state, when desk-q renders, then it lists the ticket.'; do
  acline "$a"
  check "GH-1835 AC1 lint: a person step only in the Given clause is not a person step ($a)" '[ $rc -eq 0 ]'
done
# A markdown item's When/Then lines are joined onto its Given line when it is converted; a wiki
# body (a .txt, sent unchanged, as a fetched issue reads) keeps them as lines of their own.
clean | awk '{ print } /^1\. AC1/ { print "2. AC2: Given a park whose question asks the operator to sign off the script"; print "   When desk-q renders"; print "   Then it shows under Needs you." }' > "$LD/acgiven.md"
lint "$LD/acgiven.md" customfield_10208=M
check "GH-1835 AC1 lint: a markdown Given line with its When/Then on the lines under it is not a person step" '[ $rc -eq 0 ]'
# wikiac <line>...: the clean draft as a wiki body with these criterion lines under its AC1, linted.
wikiac(){ printf '%s\n' "$@" > "$LD/acw.lines"; "$J" md2wiki "$LD/clean.md" | awk -v f="$LD/acw.lines" '{ print } /^# AC1/ { while ((getline l < f) > 0) print l }' > "$LD/acgiven.txt"; lint "$LD/acgiven.txt" customfield_10208=M; }
wikiac '# AC2: Given a park whose question asks the operator to sign off the script' 'When desk-q renders' 'Then it shows under Needs you.'
check "GH-1835 AC1 lint: a wiki Given line with its When/Then on the lines under it is not a person step" '[ $rc -eq 0 ] && grep -qx "When desk-q renders" "$LD/acgiven.txt"'
wikiac '# AC2: Given a park whose question names a script sign-off' 'And the operator has not signed it off by hand' 'When desk-q renders' 'Then it shows under Needs you.'
check "GH-1835 AC1 lint: an And line continuing a wiki Given is not a person step" '[ $rc -eq 0 ] && grep -qx "And the operator has not signed it off by hand" "$LD/acgiven.txt"'
humanstep='[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: line [0-9]* is a criterion the worker cannot do in its branch, an operator or human step"'
wikiac '# AC2: Given a park' 'When desk-q renders' 'Then it shows under Needs you' 'And the operator signs it off by hand.'
check "GH-1835 AC2 lint: an And line after a wiki Then still blocks" "$humanstep"
wikiac '# AC2: Given a draft when Avi signs off the script' 'Then the ticket is filed.'
check "GH-1835 AC2 lint: a person step after a bare when on a wiki Given line still blocks" "$humanstep"
wikiac '# AC2: Given a ticket, the worker drafts the script' 'And the operator signs it off by hand' 'Then it is filed.'
check "GH-1835 AC2 lint: an And line after a wiki Given that ended at a stop still blocks" "$humanstep"
wikiac '# AC2: Given a park whose question asks the operator to sign off the script.' 'When desk-q renders' 'Then it shows under Needs you.'
check "GH-1835 AC1 lint: a wiki Given line ending in a stop with its When/Then under it is not a person step" '[ $rc -eq 0 ]'
wikiac '# AC2 (ops): Given the old Slack DM' 'When the operator deletes it by hand' 'Then it is gone.' '# AC3: Given a park' 'When desk-q renders' 'Then the operator signs it off by hand.'
check "DS-1159 AC1 lint: a typed wiki criterion's lines are accepted, and the untyped one after it still blocks" '[ $rc -eq 1 ] && [ "$(printf "%s\n" "$out" | grep -c "an operator or human step")" -eq 1 ] && printf "%s\n" "$out" | grep -q "Then the operator signs it off by hand"'
clean | awk '{ print } /^1\. AC1/ { print "2. AC2: Given the v37 call script"; print "   When it is drafted"; print "   Then the operator signs it off." }' > "$LD/acgiven.md"
lint "$LD/acgiven.md" customfield_10208=M
check "GH-1835 AC2 lint: a person step on a markdown Then line under its Given still blocks" "$humanstep"
for a in 'Given the v37 call script, when it is drafted, then Avi signs off the script.' 'Avi signs off the script before it ships.' \
  'Given a script awaiting sign-off, when it is drafted, then the operator approves it by hand.' \
  'Given the drafted v37 script, the operator signs it off before release.' \
  'Given a new fee, the operator enters it by hand.' \
  'Given a draft when Avi signs off the script, then it is filed.' \
  'Given a draft, the operator signs it off by hand, then it is filed.' \
  'Given Avi signs off the script.'; do
  acline "$a"
  check "GH-1835 AC2 lint: a person step in the When/Then or an imperative still blocks ($a)" "$humanstep"
done
# Advisory findings do not fail the lint.
clean | grep -v -e '^## Out of scope' -e '^\* None' -e '^## Verification' -e '^\* Unit' > "$LD/adv0.md"
{ cat "$LD/adv0.md"; printf '\nPriority: P2\n'; } > "$LD/adv.md"
lint "$LD/adv.md" customfield_10208=M
check "lint: no Out of scope and no Verification are advisory, exit 0" '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -q "^advisory: no \"Out of scope\" section" && printf "%s\n" "$out" | grep -q "^advisory: no \"Verification\" section"'
check "lint: a priority line in the body is advisory" 'printf "%s\n" "$out" | grep -q "^advisory: line [0-9]*, \"Priority: P2\": status, priority and size live in their fields"'
lint "$LD/nocrit.md" customfield_10208=M --json
check "lint --json: an array of findings with severity" '[ $rc -eq 1 ] && printf "%s" "$out" | jq -e "map(select(.severity == \"blocking\" and .rule == \"criteria\")) | length == 1" >/dev/null'

# With no §4 Size field row, the Size field is the one that fits the project (KAN, id 10101 here):
# global, or scoped to it. Repo A has no row; repo C names customfield_10208.
jq -n '{projects: {KAN: "10101"}, issues: {
    "KAN-50": {issuetype: {name: "Story"}, customfield_10174: {value: "M"}, customfield_10208: {value: "M"},
               _names: {customfield_10174: "Size", customfield_10208: "Size"}}},
  fields: [
    {id: "customfield_10174", name: "Size", custom: true, schema: {type: "option"}, scope: {type: "PROJECT", project: {id: "10034"}}},
    {id: "customfield_10208", name: "Size", custom: true, schema: {type: "option"}, scope: {type: "PROJECT", project: {id: "10101"}}}]}' > "$T/scoped.json"
jq '.fields[0] |= del(.scope)' "$T/scoped.json" > "$T/both.json"
stub_jira $((PORT + 5)) "$T/scoped.log" "" "$T/scoped.json"; SSTUB=$STUB_PID; SPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $SSTUB 2>/dev/null; rm -rf "$T"' EXIT
stub_jira $((PORT + 6)) "$T/both.log" "" "$T/both.json"; BSTUB=$STUB_PID; BPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $SSTUB $BSTUB 2>/dev/null; rm -rf "$T"' EXIT
slint(){ out=$(cd "$1" && JIRA_SITE="http://127.0.0.1:$2" "$J" lint "${@:3}" 2>&1); rc=$?; }
slint "$A" "$SPORT" "$LD/clean.md" customfield_10208=M
check "lint: with no Size field row, Size is read from the field scoped to the project, not another's" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
slint "$A" "$SPORT" "$LD/clean.md" customfield_10174=M
check "lint: another project's Size field does not count as Size" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: Size is unset"'
slint "$A" "$BPORT" "$LD/clean.md" customfield_10208=M
check "lint: two Size fields that fit the project are named with the config row, and neither is picked" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -qx "desk-jira: more than one field named Size fits project KAN (customfield_10174, customfield_10208): add the \"Size field\" row to config §4 to name one" && printf "%s\n" "$out" | grep -q "^blocking: Size is unset"'
slint "$A" "$BPORT" KAN-50
check "lint KEY: two Size fields on the issue are named, and neither is picked" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "more than one field named Size fits project KAN (customfield_10174, customfield_10208)"'
slint "$C" "$BPORT" "$LD/clean.md" customfield_10208=M
check "lint: a Size field row is used as it is, whatever the site holds" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
kill $SSTUB $BSTUB 2>/dev/null

# Tickets read from Jira: KAN-45 is clean; KAN-46 has every advisory; KAN-47 links an unsaved
# Claude Design canvas.
cat > "$LD/45.wiki" <<'EOF'
_Context: Part of the KAN-2 epic._

h2. Outcome
Reviewers see what a ticket lacks before it reaches a batch.
h2. Acceptance criteria
# AC1: Given a ticket, when lint runs, then it lists each finding.
h2. Verification
* Unit: tests/test\_jira.sh.
h2. Design
No UI.
h2. Out of scope
* None.
EOF
cat > "$LD/46.wiki" <<'EOF'
h2. Outcome
Builds on KAN-3 and KAN-4, and on Lint every ticket before create.

## Notes
Run **this**, `that` and {{desk-jira --json}}.
Priority: P2
h2. Acceptance criteria
# AC1: Given a ticket, when lint runs, then it lists each finding.
h2. Verification
* Unit: tests/test\_jira.sh.
h2. Design
No UI.
h2. Out of scope
* None.
EOF
printf 'h2. Acceptance criteria\n# AC1: Given a ticket, when lint runs, then it lists each finding.\nh2. Design\nhttps://claude.ai/design/p/abc123\nh2. Verification\n* none\nh2. Out of scope\n* None.\n' > "$LD/47.wiki"
printf 'h2. Outcome\nThe word {{code}} is text here.\n{code}\nWhether to decide the rest: TBD\n{code}\nSo is {{noformat}}.\nh2. Acceptance criteria\n# AC1: Given a ticket, when lint runs, then it lists each finding.\nh2. Verification\n* Unit: tests/test\\_jira.sh.\nh2. Design\nNo UI.\nh2. Out of scope\n* None.\n' > "$LD/49.wiki"
jq -n --rawfile d45 "$LD/45.wiki" --rawfile d46 "$LD/46.wiki" --rawfile d47 "$LD/47.wiki" --rawfile d49 "$LD/49.wiki" '
  {"issues": {
    "KAN-2": {"summary": "the epic", "issuetype": {"name": "Epic", "hierarchyLevel": 1}},
    "KAN-45": {"summary": "Lint every ticket before create", "issuetype": {"name": "Story"}, "description": $d45,
      "parent": {"key": "KAN-2", "fields": {"summary": "the epic", "issuetype": {"name": "Epic", "hierarchyLevel": 1}}},
      "customfield_10208": {"value": "M"}, "_names": {"customfield_10208": "Size"}},
    "KAN-46": {"summary": "Record the lint for plan-batch", "issuetype": {"name": "Story"}, "description": $d46,
      "parent": {"key": "KAN-2", "fields": {"summary": "the epic", "issuetype": {"name": "Epic", "hierarchyLevel": 1}}},
      "customfield_10208": {"value": "S"}, "_names": {"customfield_10208": "Size"},
      "issuelinks": [{"id": "5", "type": {"name": "Blocks", "inward": "is blocked by", "outward": "blocks"}, "inwardIssue": {"key": "KAN-3"}}]},
    "KAN-47": {"summary": "a canvas", "issuetype": {"name": "Story"}, "description": $d47,
      "customfield_10208": {"value": "S"}, "_names": {"customfield_10208": "Size"}},
    "KAN-49": {"summary": "code in monospace", "issuetype": {"name": "Story"}, "description": $d49,
      "customfield_10208": {"value": "S"}, "_names": {"customfield_10208": "Size"}},
    "KAN-48": {"summary": "blocked by its own epic", "issuetype": {"name": "Story"}, "description": $d45,
      "parent": {"key": "KAN-2", "fields": {"summary": "the epic", "issuetype": {"name": "Epic", "hierarchyLevel": 1}}},
      "customfield_10208": {"value": "S"}, "_names": {"customfield_10208": "Size"},
      "issuelinks": [{"id": "6", "type": {"name": "Blocks", "inward": "is blocked by", "outward": "blocks"}, "inwardIssue": {"key": "KAN-2"}}]}},
   "children": {"KAN-2": ["KAN-45", "KAN-46"]},
   "fields": [{"id": "customfield_10208", "name": "Size", "custom": true, "schema": {"type": "option"}}]}' > "$T/lint.json"
stub_jira $((PORT + 3)) "$T/lint.log" "" "$T/lint.json"; LSTUB=$STUB_PID; LPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $LSTUB 2>/dev/null; rm -rf "$T"' EXIT
klint(){ out=$(cd "$A" && JIRA_SITE="http://127.0.0.1:$LPORT" "$J" lint "$@" 2>&1); rc=$?; }
klint KAN-45
check "lint KEY: a clean ticket (parent and sibling excluded) has no findings" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
klint KAN-46
check "lint KEY: only advisory findings, exit 0" '[ $rc -eq 0 ] && ! printf "%s\n" "$out" | grep -q "^blocking"'
check "lint KEY: a key named with no Blocks link is advisory, a linked one is not" 'printf "%s\n" "$out" | grep -q "^advisory: names KAN-4 with no Blocks link"'
check "lint KEY: a sibling title named with no Blocks link is advisory" 'printf "%s\n" "$out" | grep -q "^advisory: names its sibling KAN-45 (\"Lint every ticket before create\")"'
check "DS-541 AC4 lint KEY: a ticket blocked by another ticket, not its epic, has no own-epic finding" '! printf "%s\n" "$out" | grep -q "its own epic"'
check "lint KEY: a status or priority line is advisory" 'printf "%s\n" "$out" | grep -q "^advisory: line [0-9]*, \"Priority: P2\""'
check "lint KEY: markdown that will not render is advisory, each kind named" 'printf "%s\n" "$out" | grep "^advisory: markdown that will not render" | grep "markdown heading" | grep "\*\*bold\*\*" | grep "backtick span" | grep -q "unescaped -- inside"'
klint KAN-48
check "DS-541 AC4 lint KEY: a ticket linked as blocked by its own parent epic is an advisory finding naming the epic and the link" \
  '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -q "^advisory: linked as blocked by its own epic KAN-2, .*autopilot ignores it; remove it (desk-jira unlink)"'
klint KAN-47
check "lint KEY: an unsaved Claude Design canvas is desk-design's blocking finding" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: design: KAN-47.s Design section links the Claude Design artifact https://claude.ai/design/p/abc123, but no copy is saved"'
mkdir -p "$T/state/designs/KAN-47"; printf '{"url":"https://claude.ai/design/p/abc123#board"}' > "$T/state/designs/KAN-47/source.json"
out=$(cd "$A" && DESK_AUTOPILOT_STATE="$T/state" JIRA_SITE="http://127.0.0.1:$LPORT" "$J" lint KAN-47 2>&1); rc=$?
check "lint KEY: a snapshotted canvas is advisory, the worker saves it from the snapshot" '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -q "^advisory: design: .*no copy is saved.*it is snapshotted at .*/state/designs/KAN-47, so the worker saves it from there"'
mkdir -p "$A/docs/design/KAN-47"; printf '{"url":"https://claude.ai/design/p/abc123","version":"1","tickets":[{"key":"KAN-47","boards":[]}]}' > "$A/docs/design/KAN-47/source.json"
klint KAN-47
check "lint KEY: a canvas in the working tree only, not on the base, is still blocking" '[ $rc -eq 1 ] && printf "%s\n" "$out" | grep -q "^blocking: design: .*no copy is saved under docs/design/ on main"'
git -C "$A" add docs/design && git -C "$A" -c user.name=t -c user.email=t@example.com commit -q -m canvas && git -C "$A" branch -M main
klint KAN-47
check "lint KEY: a saved canvas not named beside the link is desk-design's advisory" '[ $rc -eq 0 ] && printf "%s\n" "$out" | grep -q "^advisory: design: .*not its saved copy docs/design/KAN-47/"'
klint KAN-49
check "DS-667 AC4 lint KEY: {{code}} and {{noformat}} in a stored description are text, a real {code} block stays code, and the sections after them are read" '[ $rc -eq 0 ] && [ "$out" = "ok: no findings" ]'
klint KAN-46 Story
check "lint KEY takes no type or fields" '[ $rc -ne 0 ] && printf "%s" "$out" | grep -q "pass no type or fields"'

# DS-2 to DS-25 as rewritten on 2026-10-16 (descriptions recorded from desk-jira get --json on
# 2026-10-18): none has a blocking finding, under the DS project's own key pattern.
jq -s '{issues: (map({key: .key, value: {summary: .key, issuetype: {name: .type}, description: .d,
  customfield_10208: {value: .size}, _names: {customfield_10208: "Size"}}}) | from_entries)}' "$S/lint_corpus.jsonl" > "$T/corpus.json"
stub_jira $((PORT + 4)) "$T/corpus.log" "" "$T/corpus.json"; CSTUB=$STUB_PID; CPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $LSTUB $CSTUB 2>/dev/null; rm -rf "$T"' EXIT
SLUG_DS=$(mkrepo ds "https://github.com/acme/ds" jira "http://127.0.0.1:$CPORT")
printf '| Ticket key pattern | `DS-[0-9]+` |\n' >> "$DESK_CONFIG_ROOT/repos/$SLUG_DS/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_DS/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_DS/atlassian-token"
blocked=''; n=0
for k in $(jq -r .key "$S/lint_corpus.jsonl"); do
  out=$(cd "$T/repos/ds" && "$J" lint "$k" 2>&1); rc=$?; n=$((n + 1))
  [ $rc -eq 0 ] || blocked="$blocked $k(rc $rc: $(printf '%s' "$out" | grep -m1 -v '^advisory'))"
done
check "lint: DS-2 to DS-25 ($n tickets) have no blocking finding" '[ "$n" -eq 24 ] && [ -z "$blocked" ]'
[ -z "$blocked" ] || printf '  blocked:%s\n' "$blocked"

# create lints first: a blocking finding stops it, before anything is posted.
n0=$(creates)
err=$(cd "$A" && "$J" create Story s lint/nocrit.md customfield_10208=M 2>&1); rc=$?
check "create with a blocking finding is refused and prints it" '[ $rc -ne 0 ] && printf "%s\n" "$err" | grep -q "not created: the ticket has blocking findings" && printf "%s\n" "$err" | grep -q "^blocking: no acceptance criteria" && [ "$(creates)" -eq "$n0" ]'
out=$(cd "$A" && "$J" create Story s lint/nocrit.md customfield_10208=M --no-lint 2>&1); rc=$?
check "create --no-lint skips the lint" '[ $rc -eq 0 ] && [ "$(creates)" -eq $((n0 + 1)) ]'
out=$(cd "$A" && "$J" create Story s lint/adv0.md customfield_10208=M 2>&1); rc=$?
check "create with only advisory findings goes, and prints them" '[ $rc -eq 0 ] && [ "$(creates)" -eq $((n0 + 2)) ] && printf "%s\n" "$out" | grep -q "^advisory: no \"Verification\" section"'
n0=$(creates)
out=$(cd "$A" && "$J" create Story s lint/clean.md customfield_10208=M --check 2>&1); rc=$?
check "create --check runs the checks and sends nothing" '[ $rc -eq 0 ] && [ "$(creates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -qx "ok: Story \"s\" passes every check (nothing sent)"'
err=$(cd "$A" && "$J" create Story s lint/nocrit.md customfield_10208=M --check 2>&1); rc=$?
check "create --check refuses what create refuses" '[ $rc -ne 0 ] && printf "%s\n" "$err" | grep -q "^blocking: no acceptance criteria"'
err=$(cd "$A" && DESK_JIRA_PENDING_PARENT='{"key":"@1"}' "$J" create Story s lint/clean.md customfield_10208=M parent=@1 --no-lint 2>&1); rc=$?
check "create refuses parent=@<row> outside a batch check" '[ $rc -ne 0 ] && printf "%s" "$err" | grep -q "parent=@<row> is for create-batch" && [ "$(creates)" -eq "$n0" ]'

# create-batch: every row checked as create checks it, then each sent in order. Its own stub
# numbers the tickets it creates (KAN-101 up) and rejects a summary of "third".
printf '{"issues": {}, "children": {}, "create_seq": 101, "create_fail": ["third"], "fields": [{"id": "customfield_10208", "name": "Size", "custom": true, "schema": {"type": "option"}}]}\n' > "$T/batch.json"
stub_jira $((PORT + 7)) "$T/batch.log" "" "$T/batch.json"; BTSTUB=$STUB_PID; BTPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $LSTUB $CSTUB $BTSTUB 2>/dev/null; rm -rf "$T"' EXIT
BL="$T/batch.log"
bcreates() { jq -s '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | length' "$BL"; }
bsent() { jq -sc '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue") | .body | fromjson | .fields | {summary, parent: .parent.key}]' "$BL"; }
batch() { out=$(cd "$1" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch "${@:2}" 2>&1); rc=$?; }
CB="$LD/clean.md"
printf '# the epic first\nEpic\tthe epic\t%s\tcustomfield_10208=M\n\nStory\tfirst child\t%s\tcustomfield_10208=S\tparent=@1\nTask\tsecond child\t%s\tcustomfield_10208=XS\tparent=@1\n' "$CB" "$CB" "$CB" > "$LD/ok.tsv"
batch "$A" lint/ok.tsv
check "create-batch AC1: each row is created in order, one created line per row" '[ $rc -eq 0 ] && [ "$(bcreates)" -eq 3 ] &&
  [ "$(printf "%s\n" "$out" | grep -c "^created KAN-")" -eq 3 ] && printf "%s\n" "$out" | grep "^created KAN-" | sed "s/ .*//" | tr "\n" " " | grep -qx "created created created " &&
  [ "$(bsent | jq -r "map(.summary) | join(\",\")")" = "the epic,first child,second child" ] && printf "%s\n" "$out" | grep -qx "filed 3 tickets: KAN-101 KAN-102 KAN-103"'
check "create-batch AC2: parent=@1 is the key row 1 got" '[ "$(bsent | jq -r "map(.parent // \"-\") | join(\",\")")" = "-,KAN-101,KAN-101" ]'
check "create-batch: each ticket is assigned to you, as create assigns it" '[ "$(jq -s "[.[] | select(.method == \"POST\" and .path == \"/rest/api/2/issue\") | .body | fromjson | .fields.assignee.accountId] | unique" "$BL" -c)" = "[\"abc\"]" ]'

n0=$(bcreates)
printf 'Story\tone\t%s\tcustomfield_10208=S\nStory\ttwo\t%s\tcustomfield_10208=S\nStory\tthree\t%s\tcustomfield_10208=S\n' "$CB" "$LD/nocrit.md" "$CB" > "$LD/lint.tsv"
batch "$A" lint/lint.tsv
check "create-batch AC3: a blocking lint finding creates nothing and names the row and its findings" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -q "^row 2 (line 2): Story \"two\"$" && printf "%s\n" "$out" | grep -q "^  blocking: no acceptance criteria" &&
  printf "%s\n" "$out" | grep -q "nothing created: 1 of 3 rows refused" && ! printf "%s\n" "$out" | grep -q "^row [13] "'

cp "$CB" "$C/clean.md"
printf 'Story\tsmall\tclean.md\tcustomfield_10208=M\tcustomfield_10207=P2\nStory\ttoo big\tclean.md\tcustomfield_10208=XL\tcustomfield_10207=P2\n' > "$C/rules.tsv"
out=$(cd "$C" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch rules.tsv 2>&1); rc=$?
check "create-batch AC4: a field the create rules refuse creates nothing and names the row and the reason" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -q "^row 2 (line 2): Story \"too big\"$" && printf "%s\n" "$out" | grep -q "^  desk-jira: refusing customfield_10208=XL on a Story: split it"'

printf 'Story\tone\t%s\tcustomfield_10208=S\nStory\ttwo\t%s\tcustomfield_10208=S\nStory\tthird\t%s\tcustomfield_10208=S\nStory\tfourth\t%s\tcustomfield_10208=S\nStory\tfifth\t%s\tcustomfield_10208=S\n' "$CB" "$CB" "$CB" "$CB" "$CB" > "$LD/fail.tsv"
batch "$A" lint/fail.tsv
check "create-batch AC5: a Jira error on row 3 of 5 keeps rows 1 and 2, sends nothing after, and names them" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq $((n0 + 3)) ] &&
  [ "$(bsent | jq -r "map(.summary) | .[-3:] | join(\",\")")" = "one,two,third" ] &&
  printf "%s\n" "$out" | grep -q "HTTP 400" && printf "%s\n" "$out" | grep -q "row 3 (line 3) failed (above): it was not created" &&
  printf "%s\n" "$out" | grep -qx "  created: KAN-104 (row 1), KAN-105 (row 2)" && printf "%s\n" "$out" | grep -qx "  not sent: rows 4-5"'

n0=$(bcreates)
printf 'Story\tmine\t%s\tcustomfield_10208=S\nStory\ttheirs\t%s\tcustomfield_10208=S\tassignee=xyz\n' "$CB" "$CB" > "$LD/route.tsv"
batch "$A" lint/route.tsv
check "create-batch AC6: another assignee with no --route is refused, as create refuses it" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -q "^row 2 (line 2)" && printf "%s\n" "$out" | grep -q "assignee xyz is not you.*add --route"'
printf 'Story\ttheirs\t%s\tcustomfield_10208=S\tassignee=xyz\t--route\n' "$CB" > "$LD/route1.tsv"
batch "$A" lint/route1.tsv
check "create-batch: a row with --route needs --route on the command, so the harness asks" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "create-batch needs --route too"'
printf 'Story\ttheirs\t%s\tcustomfield_10208=S\treporter=xyz\n' "$CB" > "$LD/rep.tsv"
batch "$A" lint/rep.tsv
check "create-batch: a row setting the reporter needs --route on the command" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "sets the reporter, so create-batch needs --route"'
batch "$A" lint/route1.tsv --route
check "create-batch --route with a routing row sends their accountId" '[ $rc -eq 0 ] && [ "$(bcreates)" -eq $((n0 + 1)) ] &&
  [ "$(jq -sc "[.[] | select(.method == \"POST\" and .path == \"/rest/api/2/issue\")] | last | .body | fromjson | .fields.assignee" "$BL")" = "{\"accountId\":\"xyz\"}" ]'

n0=$(bcreates)
printf 'Story\tdangling\t%s\tcustomfield_10208=S\t--approved\n' "$CB" > "$LD/appr.tsv"
batch "$A" lint/appr.tsv
check "create-batch: a row ending in a bare --approved is refused, and its check sends nothing" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "^  desk-jira: --approved needs the user.s decision"'
printf 'Story\tchild\t%s\tcustomfield_10208=S\tparent=@2\nEpic\tthe epic\t%s\tcustomfield_10208=M\n' "$CB" "$CB" > "$LD/fwd.tsv"
batch "$A" lint/fwd.tsv
check "create-batch: parent=@<n> must name an earlier row" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "parent=@2 names no earlier row"'
printf 'Story\tno body\n' > "$LD/short.tsv"
batch "$A" lint/short.tsv
check "create-batch: a row with no body file is refused" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "needs a type, a summary and a body file"'
printf 'Story\tmissing body\tlint/nope.md\tcustomfield_10208=S\n' > "$LD/nobody.tsv"
batch "$A" lint/nobody.tsv
check "create-batch: a body file that does not exist is refused" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "body file not found: lint/nope.md"'
# A create-batch row whose parent is an earlier row: its check passes, and the field is read off that row's ticket when it is sent.
cp "$CB" "$FD/clean.md"
printf 'Epic\tthe epic\tclean.md\tcustomfield_10208=M\tcustomfield_10211=alpha\nTask\ta follow-up\tclean.md\tcustomfield_10208=S\tparent=@1\n' > "$FD/defaults.tsv"
n0=$(bcreates)
out=$(cd "$FD" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch defaults.tsv 2>&1); rc=$?
check "a create-batch row takes a field from its parent row's ticket" '[ $rc -eq 0 ] && [ "$(bcreates)" -eq $((n0 + 2)) ] &&
  [ "$(jq -sc "[.[] | select(.method == \"POST\" and .path == \"/rest/api/2/issue\")] | last | .body | fromjson | .fields | [.parent.key, .customfield_10211, .customfield_10209]" "$BL")" = "[\"$(printf "%s\n" "$out" | grep -o "^created KAN-[0-9]*" | head -1 | cut -d" " -f2)\",\"alpha\",\"Tech Debt\"]" ]'
printf 'Epic\tthe epic\tclean.md\tcustomfield_10208=M\nTask\ta follow-up\tclean.md\tcustomfield_10208=S\tparent=@1\n' > "$FD/short.tsv"
n0=$(bcreates)
out=$(cd "$FD" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch short.tsv 2>&1); rc=$?
check "a create-batch row taking a field its parent row will not carry is refused before any row is sent" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -q "its parent row 1 will have no customfield_10211 to give it"'
printf 'Epic\tthe epic\tclean.md\tcustomfield_10208=M\tcustomfield_10211=null\nTask\ta follow-up\tclean.md\tcustomfield_10208=S\tparent=@1\n' > "$FD/blank.tsv"
out=$(cd "$FD" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch blank.tsv 2>&1); rc=$?
check "and so is one whose parent row sends the field empty" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "its parent row 1 will have no customfield_10211"'
printf 'Epic\tthe epic\tclean.md\tcustomfield_10208=M\tcustomfield_10211={"value":""}\nTask\ta follow-up\tclean.md\tcustomfield_10208=S\tparent=@1\n' > "$FD/blankopt.tsv"
out=$(cd "$FD" && JIRA_SITE="http://127.0.0.1:$BTPORT" "$J" create-batch blankopt.tsv 2>&1); rc=$?
check "and so is one whose parent row sends it as an option with an empty value" '[ $rc -ne 0 ] && [ "$(bcreates)" -eq "$n0" ] && printf "%s\n" "$out" | grep -q "its parent row 1 will have no customfield_10211"'


# AC7: the skill tells Claude to file an epic's children with create-batch, and shows no helper.
EPIC=$(awk '/^\*\*Writing an epic\*\*/{p=1} p&&/^## /{exit} p' "$SRC/skills/desk-jira/SKILL.md")
check "create-batch AC7: Writing an epic files the children with create-batch, no shell helper" '[ -n "$EPIC" ] && printf "%s" "$EPIC" | grep -q "desk-jira create-batch" && ! printf "%s" "$EPIC" | grep -qE "mk\(\)|\(\) *\{"'

# DS-1648: create refuses a missing or disallowed select value naming the values createmeta allows, and
# a summary the project got in the last 15 minutes; its last line always says what happened; new
# scaffolds a body and the field pairs. Its own stub answers createmeta for a Task and dates creates.
OPT() { printf '%s\n' "${@:3}" | jq -Rsc --arg n "$1" --arg t "$2" '{name: $n, schema: {type: $t}, allowedValues: (split("\n") | map(select(. != "") | {value: .}))}'; }
FIVE=$(jq -n 'now - 300 + 3600 | floor | gmtime | strftime("%Y-%m-%dT%H:%M:%S.000+0100")')
jq -n --argjson size "$(OPT Size option XS S M L XL)" --argjson impact "$(OPT Impact option Security Performance)" \
  --argjson areas "$(OPT Areas array api web | jq -c '.schema.items = "option"')" --argjson five "$FIVE" '{
  issues: {"KAN-60": {summary: "filed long ago", created: "2020-01-01T00:00:00.000+0000"}, "KAN-61": {summary: "filed five minutes ago", created: $five},
    "KAN-62": {summary: "write the tests", created: $five, parent: {key: "KAN-60"}}},
  children: {}, create_seq: 600, create_fail: ["jira says no"], stamp_created: true,
  fields: [{id: "customfield_10208", name: "Size", custom: true, schema: {type: "option"}}, {id: "customfield_10300", name: "Impact", custom: true, schema: {type: "option"}}],
  createmeta: {Task: {customfield_10208: $size, customfield_10300: $impact, customfield_10301: $areas,
    priority: {name: "Priority", schema: {type: "priority"}, allowedValues: [{name: "High"}, {name: "Low"}]},
    fixVersions: {name: "Fix versions", schema: {type: "array", items: "version"}, allowedValues: []}}}}' > "$T/meta.json"
: > "$T/meta.log"; stub_jira $((PORT + 9)) "$T/meta.log" "" "$T/meta.json"; MSTUB=$STUB_PID; MPORT=$STUB_PORT
trap 'kill $STUB $SLOW $KEEP $LSTUB $CSTUB $BTSTUB $MSTUB 2>/dev/null; rm -rf "$T"' EXIT
SLUG_M=$(mkrepo m "https://github.com/acme/meta" jira "http://127.0.0.1:$MPORT"); M="$T/repos/m"
printf '| Required fields | `Task: customfield_10300` |\n| Size field | `customfield_10208` |\n' >> "$DESK_CONFIG_ROOT/repos/$SLUG_M/config.md"
printf good-token > "$DESK_CONFIG_ROOT/repos/$SLUG_M/atlassian-token"; chmod 600 "$DESK_CONFIG_ROOT/repos/$SLUG_M/atlassian-token"
cp "$CB" "$M/clean.md"
mcreates() { jq -s '[.[] | select(.method == "POST" and .path == "/rest/api/2/issue")] | length' "$T/meta.log"; }
mk() { out=$(cd "$M" && "$J" "$@" 2>&1); rc=$?; last=$(printf '%s\n' "$out" | tail -n1); }
n0=$(mcreates)
mk create Task s clean.md customfield_10208=M --check
check "DS-1648 AC1 create --check without a required select field names it and its allowed values, and creates nothing" '[ $rc -ne 0 ] && [ "$(mcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -qxF "desk-jira: a Task needs customfield_10300 (config §4 Required fields): add customfield_10300=<value>, one of Security, Performance"'
mk create Task s clean.md customfield_10300=Privacy customfield_10208=M
check "DS-1648 AC2 a select value Jira does not allow is refused before the create, listing the allowed ones" '[ $rc -ne 0 ] && [ "$(mcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -qxF "desk-jira: customfield_10300 (Impact) does not allow \"Privacy\" on a Task: use one of Security, Performance"'
mk create Task s clean.md customfield_10300=Security customfield_10208=M priority=Urgent 'customfield_10301=["api","mobile"]' --check
check "DS-1648 AC2 so is a priority or one value of a list of options, each named" '[ $rc -ne 0 ] && [ "$(mcreates)" -eq "$n0" ] &&
  printf "%s\n" "$out" | grep -qxF "desk-jira: priority (Priority) does not allow \"Urgent\" on a Task: use one of High, Low" &&
  printf "%s\n" "$out" | grep -qxF "desk-jira: customfield_10301 (Areas) does not allow \"mobile\" on a Task: use one of api, web"'
mk create Task s clean.md customfield_10300=Security customfield_10208=M priority=Low 'customfield_10301=["web"]' fixVersions=null --check
check "DS-1648 AC2 values Jira allows pass, and a field with no select values is not checked" '[ $rc -eq 0 ] && [ "$last" = "ok: Task \"s\" passes every check (nothing sent)" ]'
mk create Task s clean.md customfield_10300=Security --check
check "DS-1648 AC3 a create with no Size names the Size field id and its values on the refusal line" '[ $rc -ne 0 ] &&
  printf "%s\n" "$out" | grep -qxF "blocking: Size is unset: add customfield_10208=<value>, one of XS, S, M, L, XL"'
mk create Task "a fresh one" clean.md customfield_10300=Security customfield_10208=M
check "DS-1648 AC4 a create that goes ends on its created line, after the read-back" '[ $rc -eq 0 ] && [ "$last" = "created KAN-600  http://127.0.0.1:$MPORT/browse/KAN-600" ] &&
  printf "%s\n" "$out" | grep -qx "  customfield_10300: Security"'
mk create Task s clean.md customfield_10208=M --check
check "DS-1648 AC4 a refused create ends on not created and why" '[ "$last" = "not created: a Task needs customfield_10300 (config §4 Required fields): add customfield_10300=<value>, one of Security, Performance" ]'
mk create Task s lint/nope.md
check "DS-1648 AC4 so does one stopped by a missing body, with the cause above it" '[ $rc -ne 0 ] && [ "$last" = "not created: it stopped on the error above" ] && printf "%s\n" "$out" | grep -q "file not found: lint/nope.md"'
mk create Task "jira says no" clean.md customfield_10300=Security customfield_10208=M
check "DS-1648 AC4 and one Jira refuses" '[ $rc -ne 0 ] && [ "$last" = "not created: Jira refused it or could not be reached (above)" ] && printf "%s\n" "$out" | grep -q "HTTP 400"'
mk create Task
check "DS-1648 AC4 and a create with too few arguments" '[ $rc -ne 0 ] && [[ "$last" == "not created: usage: desk-jira create <type> <summary>"* ]]'
mk create Task "a fresh one" clean.md customfield_10300=Security customfield_10208=M
check "DS-1648 AC5 the same summary again within 15 minutes is refused, naming the ticket it made" '[ $rc -ne 0 ] && [ "$(mcreates)" -eq $((n0 + 2)) ] &&
  printf "%s\n" "$out" | grep -q "^desk-jira: KAN-600 has this summary and was created 0 minutes ago" && [[ "$last" == "not created: KAN-600 has this summary"* ]]'
mk create Task "filed five minutes ago" clean.md customfield_10300=Security customfield_10208=M --check
check "DS-1648 AC5 a creation time in another zone is read as the moment it is" '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "KAN-61 has this summary and was created [45] minutes ago"'
mk create Task "filed long ago" clean.md customfield_10300=Security customfield_10208=M --check
check "DS-1648 AC5 a summary last used more than 15 minutes ago passes" '[ $rc -eq 0 ]'
mk create Task "write the tests" clean.md customfield_10300=Security customfield_10208=M --check
check "DS-1648 AC5 the same summary is refused whatever the parent, naming the ticket" '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "^desk-jira: KAN-62 has this summary and was created [45] minutes ago"'
printf 'Task\tone summary\tclean.md\tcustomfield_10300=Security\tcustomfield_10208=M\nTask\t one summary \tclean.md\tcustomfield_10300=Security\tcustomfield_10208=M\n' > "$M/twins.tsv"
n1=$(mcreates); mk create-batch twins.tsv
check "DS-1648 AC5 create-batch refuses two rows with one summary before it sends any" '[ $rc -ne 0 ] && [ "$(mcreates)" -eq "$n1" ] &&
  printf "%s\n" "$out" | grep -qF "row 1 has this summary too"'
mk new Task
f=$(printf '%s\n' "$out" | sed -n 's/^wrote \(.*\): the Task sections of ticket-template.md$/\1/p')
heads() { awk -v s="$1" '$0 == s { f = 1; next } f && /^```markdown/ { b = 1; next } b && /^```$/ { exit } b && /^## / { print }' "$SRC/skills/desk-jira/references/ticket-template.md"; }
check "DS-1648 AC6 new Task writes every section the template gives a Task, in order" '[ $rc -eq 0 ] && [ -f "$f" ] && [ "$(grep "^## " "$f")" = "$(heads "## Story and Task")" ]'
check "DS-1648 AC6 with No UI. and None. where they are answers" '[ "$(awk "/^## Design\$/ { getline; print }" "$f")" = "No UI." ] &&
  [ "$(awk "/^## (Out of scope|Decisions|Build on)\$/ { getline; print }" "$f" | grep -cx "None.")" -eq 3 ]'
check "DS-1648 AC6 and prints each required field, and the Size field, with the values Jira allows" 'printf "%s\n" "$out" | grep -qxF "  customfield_10300=<one of Security, Performance>" && printf "%s\n" "$out" | grep -qxF "  customfield_10208=<one of XS, S, M, L, XL>"'
for ty in Bug Epic; do
  mk new "$ty" "$M/new-$ty.md"
  check "DS-1648 AC6 new $ty writes the template's $ty sections" '[ $rc -eq 0 ] && [ "$(grep "^## " "$M/new-$ty.md")" = "$(heads "## $ty")" ]'
done
mk new Bug "$M/new-Bug.md"
check "DS-1648 AC6 new refuses to write over a file" '[ $rc -ne 0 ] && printf "%s\n" "$out" | grep -q "new-Bug.md exists"'
out=$(cd "$FD" && "$J" new Task "$FD/new.md" 2>&1); rc=$?
check "DS-1648 AC6 a field §4 Field defaults gives is filled from it, and one it takes from the parent asks for the parent" '[ $rc -eq 0 ] &&
  printf "%s\n" "$out" | grep -qxF "  '"'"'customfield_10209=Tech Debt'"'"'" && printf "%s\n" "$out" | grep -q "^  parent=<KEY>  (customfield_10211 is taken from the parent"'

# #1591: assign sets the assignee and reads it back; anyone but you is routing and needs --route; an
# assignment that does not stick fails.
out=$(cd "$A" && "$J" assign KAN-30 abc 2>&1); rc=$?
check "#1591 assign sets your accountId and prints it read back" '[ $rc -eq 0 ] && grep -qx "assigned KAN-30 - read back:" <<< "$out" && grep -qx "  assignee: Me accountId=abc" <<< "$out" && grep -q "/rest/api/2/issue/KAN-30/assignee\", \"method\": \"PUT\"" "$LOG" && grep "KAN-30/assignee" "$LOG" | grep -q "accountId[^a-z]*abc"'
out=$(cd "$A" && "$J" assign KAN-31 me 2>&1); rc=$?
check "#1591 assign me resolves to your accountId" '[ $rc -eq 0 ] && grep -qx "  assignee: Me accountId=abc" <<< "$out"'
n=$(grep -c "/assignee" "$LOG")
out=$(cd "$A" && "$J" assign KAN-32 someone-else 2>&1); rc=$?
check "#1591 assign to anyone else is refused without --route, and sends nothing" '[ $rc -ne 0 ] && grep -q "is not you, which routes the ticket to someone else: add --route" <<< "$out" && [ "$(grep -c "/assignee" "$LOG")" = "$n" ]'
out=$(cd "$A" && "$J" assign KAN-35 abc 2>&1); rc=$?
check "#1591 an assignment that does not stick fails, naming the read-back" '[ $rc -ne 0 ] && grep -q "the assignee of KAN-35 reads back as no one, not abc: the assignment did not stick" <<< "$out"'

rm -f "${TMPDIR:-/tmp}/desk-jira-test-body.md" "${TMPDIR:-/tmp}/desk-jira-test-link"
printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
