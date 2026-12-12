#!/usr/bin/env bash
# suite: desk-jira and its callers across two repos on two Jira sites
# layer: L2
# covers: bin/desk-jira skills/desk-checkout/scripts/jira_activity.py skills/desk-checkout/scripts/desk_repos.py desk/bin/digest.mjs desk/bin/budget-replay.mjs desk/bin/desk-env.mjs
# The real desk-jira against two local stubs, one a site. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cd "$S/.." && pwd)"
J="$SRC/bin/desk-jira"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-jira-sites.XXXXXX")"; mkdir -p "$T/home" "$T/repos"
for v in $(compgen -e); do case "$v" in DESK_*|JIRA_*) unset "$v" ;; esac; done
export HOME="$T/home" DESK_CONFIG_ROOT="$T/home/.config/desk" DESK_ENV_MJS="$SRC/desk/bin/desk-env.mjs" TZ=UTC PATH="$SRC/bin:$PATH"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf 'ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf 'FAIL %s\n' "$1"; }
check(){ if eval "$2"; then ok "$1"; else bad "$1"; fi; }

ticket() {  # key status category
  printf '"%s": {"summary": "ticket %s", "created": "2026-10-26T09:00:00.000+0000", "creator": {"accountId": "abc"}, "labels": [], "status": {"name": "%s", "statusCategory": {"key": "%s"}}}' "$1" "$1" "$2" "$3"
}
printf '{"changelogs": {}, "search": [], "issues": {}}' > "$T/one.json"
printf '{"changelogs": {}, "search": ["TWO-1", "TWO-2"], "issues": {%s, %s}}' "$(ticket TWO-1 Done 'done')" "$(ticket TWO-2 "To Do" new)" > "$T/two.json"
# shellcheck source=stub_jira.sh
. "$S/stub_jira.sh"
PORT=$((20000 + RANDOM % 20000)); : > "$T/one.log"; : > "$T/two.log"
stub_jira "$PORT" "$T/one.log" "" "$T/one.json"; STUB1=$STUB_PID; SITE1="127.0.0.1:$STUB_PORT"
trap 'kill $STUB1 2>/dev/null; rm -rf "$T"' EXIT
stub_jira $((PORT + 1)) "$T/two.log" "" "$T/two.json"; STUB2=$STUB_PID; SITE2="127.0.0.1:$STUB_PORT"
trap 'kill $STUB1 $STUB2 2>/dev/null; rm -rf "$T"' EXIT

ONE="$T/repos/one"; TWO="$T/repos/two"
config() {  # name site project root: acme/<name>'s config
  local d="$DESK_CONFIG_ROOT/repos/acme__$1"; mkdir -p "$d"
  cat > "$d/config.md" <<EOF
## 0. Repo

| Field | Value |
|---|---|
| GitHub repo | \`acme/$1\` |

## 2. Paths

| Field | Value |
|---|---|
| Primary repo root | \`$4\` |

## 3. Permissions

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`read-own-work\` | x | \`yes\` | \`yes\` |

## 4. Project

| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Jira site | \`http://$2\` |
| Jira project | \`$3\` |
| Check-out destination | \`#team\` |
EOF
  printf 'me@example.com' > "$d/jira-email"
  printf good-token > "$d/atlassian-token"; chmod 600 "$d/atlassian-token"
}
for n in one two; do git init -q "$T/repos/$n"; git -C "$T/repos/$n" remote add origin "https://github.com/acme/$n.git"; done
config one "$SITE1" ONE "$ONE"
config two "$SITE2" TWO "$TWO"
hits() { grep -c . "$1"; }

# DS-1556 AC1: the check-out, run from one, asks two's site, as a search in two's checkout does.
checkout() { (cd "$ONE" && "$@" python3 -B "$SRC/skills/desk-checkout/scripts/jira_activity.py" --day 2026-10-26 2>&1); }
direct=$(cd "$TWO" && "$J" search 'project = TWO AND creator = currentUser()' --json | jq '.issues | length')
out=$(checkout env)
check "DS-1556 AC1 the other repo's raised count is its own site's" '[ "$direct" = 2 ] && printf "%s\n" "$out" | grep -A2 "in TWO (acme__two)" | grep -q "^Raised in the window: 2 (1 already Done)$"'
check "DS-1556 AC1 and its activity is listed" 'printf "%s\n" "$out" | grep -q "^- TWO-2 \[To Do"'
check "DS-1556 AC1 the repo it runs from still reads its own site" 'printf "%s\n" "$out" | grep -A2 "in ONE (acme__one)" | grep -q "^Raised in the window: 0 "'
check "DS-1556 AC1 no query for the other repo reached this repo's site" '! grep -q TWO "$T/one.log"'
out=$(checkout env DESK_REPO_DIR="$ONE" DESK_SLUG=acme__one JIRA_SITE="http://$SITE1" JIRA_PROJECT=ELSE)
check "DS-1556 AC1 an override that differs from config still reads this repo" 'printf "%s\n" "$out" | grep -A2 "in ONE (acme__one)" | grep -q "^Raised in the window: 0 "'
check "DS-1556 AC1 this repo's overrides do not follow the query to the other" 'printf "%s\n" "$out" | grep -q "^Raised in the window: 2 " && ! grep -q TWO "$T/one.log"'

# A checkout that is missing, or is another repo's, is a note and never a count.
config two "$SITE2" TWO "$T/gone"
out=$(checkout env)
check "DS-1556 AC1 a missing checkout is named, with no count for that repo" 'printf "%s\n" "$out" | grep -q "^- acme__two: Jira not read: .*/gone$" && ! printf "%s\n" "$out" | grep -q "in TWO"'
config two "$SITE2" TWO "$ONE"
out=$(checkout env)
check "DS-1556 AC3 a checkout that is another repo's is refused, with no count" 'printf "%s\n" "$out" | grep -q "^- acme__two: .*$SITE2.*$SITE1" && ! printf "%s\n" "$out" | grep -q "in TWO"'
config two "$SITE2" TWO "$TWO"

# DS-1556 AC2: desk/bin's readers of another repo, with this repo's pins in their environment.
out=$(cd "$ONE" && DESK_SLUG=acme__one DESK_REPO_DIR="$ONE" JIRA_SITE="http://$SITE1" JIRA_PROJECT=ONE node --input-type=module -e "
import { jiraTarget } from '$SRC/desk/bin/digest.mjs';
import { jiraSearch } from '$SRC/desk/bin/jira-search.mjs';
import { ticketText } from '$SRC/desk/bin/budget-replay.mjs';
import { spawnSync } from 'node:child_process';
const r = jiraSearch(jiraTarget({ slug: 'acme__two' }), 'project = TWO', 50);
console.log('digest', r.ok ? r.issues.map((i) => i.key).join(' ') : r.why);
console.log('replay', /ticket TWO-1/.test(await ticketText('TWO-1', { slug: 'acme__two', root: '$TWO' }, null, spawnSync) ?? ''));
" 2>&1)
check "DS-1556 AC2 the digest's search reaches the other repo's site" 'printf "%s\n" "$out" | grep -qx "digest TWO-1 TWO-2"'
check "DS-1556 AC2 the replay's ticket read does" 'printf "%s\n" "$out" | grep -qx "replay true"'

# DS-1556 AC3: the same readers, and desk-findings', where two's checkout is really one's.
config two "$SITE2" TWO "$ONE"
out=$(cd "$TWO" && node --input-type=module -e "
import { jiraTarget } from '$SRC/desk/bin/digest.mjs';
import { jiraSearch } from '$SRC/desk/bin/jira-search.mjs';
import { ticketText } from '$SRC/desk/bin/budget-replay.mjs';
import { checkoutOf } from '$SRC/desk/bin/desk-q-model.mjs';
import { jiraFor } from '$SRC/desk/bin/desk-findings.mjs';
import * as E from '$SRC/desk/bin/desk-env.mjs';
import { spawnSync } from 'node:child_process';
const two = { slug: 'acme__two', name: 'two', root: '$ONE' };
const show = (who, err) => console.log(who, String(err).trim().split('\n').pop());
show('digest', jiraSearch(jiraTarget(two), 'key in (TWO-1)', 1).why);
let replay; await ticketText('TWO-1', two, null, (...a) => (replay = spawnSync(...a))); show('replay', replay.stderr);
const at = checkoutOf(two, 'read it'); show('desk-q', spawnSync('desk-jira', ['get', 'TWO-1'], { cwd: at.cwd, env: at.env, encoding: 'utf8' }).stderr);
show('findings', jiraFor({ ...E, ghRepo: () => 'acme/one' }, 'acme/two', { dir: '$ONE' }).search('x').err);
" 2>&1)
for who in digest replay desk-q findings; do
  check "DS-1556 AC3 $who refuses a checkout on another site, naming both" 'printf "%s\n" "$out" | grep -q "^$who .*for acme__two (site http://$SITE2.*acme__one (site http://$SITE1"'
done
config two "$SITE2" TWO "$TWO"

# DS-1556 AC3: a call for one repo that resolves to another's site or project fails, asking nothing.
n0=$(hits "$T/one.log")
err=$(cd "$ONE" && DESK_SLUG=acme__two "$J" api 'api/3/search/jql?jql=project%3DTWO' 2>&1); rc=$?
check "DS-1556 AC3 a slug and directory on two sites fail, naming both" '[ $rc -eq 1 ] && printf "%s" "$err" | grep -q "for acme__two (site http://$SITE2, project TWO) but resolved to acme__one (site http://$SITE1, project ONE)"'
check "DS-1556 AC3 and nothing is sent" '[ "$(hits "$T/one.log")" = "$n0" ]'
config three "$SITE1" THREE "$T/repos/three"
err=$(cd "$ONE" && DESK_SLUG=acme__three "$J" search 'project = THREE' 2>&1); rc=$?
check "DS-1556 AC3 one site but two projects fail too" '[ $rc -eq 1 ] && printf "%s" "$err" | grep -q "project THREE.*project ONE"'
err=$(cd "$ONE" && DESK_SLUG=acme__nobody "$J" whoami 2>&1); rc=$?
check "DS-1556 AC3 a slug with no config fails" '[ $rc -eq 1 ] && printf "%s" "$err" | grep -q "for acme__nobody (site none"'
err=$(cd "$TWO" && DESK_SLUG=acme__two JIRA_SITE="http://$SITE1" "$J" whoami 2>&1); rc=$?
check "DS-1556 AC3 a site override that leaves the named repo's site fails" '[ $rc -eq 1 ] && printf "%s" "$err" | grep -q "$SITE2.*$SITE1"'
config same "$SITE1/" ONE "$T/repos/same"
check "DS-1556 AC3 the same site and project under another slug is let through" '(cd "$ONE" && DESK_SLUG=acme__same "$J" whoami) | grep -q "^Me "'
check "DS-1556 AC3 a slug naming the directory's own repo is let through" '(cd "$ONE" && DESK_SLUG=ACME__One "$J" whoami) | grep -q "^Me "'
check "DS-1556 AC3 DESK_REPO_DIR and the slug agreeing read that repo" '[ "$(cd "$ONE" && DESK_SLUG=acme__two DESK_REPO_DIR="$TWO" "$J" search "project = TWO" --json | jq ".issues | length")" = 2 ]'

echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
