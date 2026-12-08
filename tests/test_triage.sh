#!/usr/bin/env bash
# suite: triage (claude -p receives every flag)
# layer: L2
# budget: 660 DS-1418 (549 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# triage.sh's headless claude -p calls must receive every flag they are written with: a stub claude on
# PATH records its argv, and the first pass and the lane challenge are each checked for the flags,
# the redirects and the `|| true` (the stub exits non-zero). Scratch HOME and repo only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-triage.XXXXXX")"; mkdir -p "$T/home" "$T/state/tickets" "$T/skills/desk-ticket/references" "$T/stub"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_CONFIG DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_DEFAULT_BRANCH AUTOPILOT_SKIP_CHALLENGE \
  CLAUDE_CONFIG_DIR CODEX_HOME DESK_AUTOPILOT_WORKER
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

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |

## 4. Tracker
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Ticket key pattern | \`none\` |
| Other work id patterns | \`none\` |
EOF
: > "$T/skills/desk-ticket/references/desk-ticket-routing.md"
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$T/state/tickets/fix-thing.md"
export DESK_CONFIG="$T/config.md" DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_STATE="$T/state" DESK_QUEUE="$T/queue.json" \
  DESK_SKILLS_DIR="$T/skills" STUB_LOG="$T/argv" STUB_LANE=A

# The stub writes each call's argv (NUL-separated) to its own file, writes the record the prompt asks
# for, then talks on stdout and stderr and fails, as a claude that hit its budget would.
cat > "$T/stub/claude" <<'EOF'
#!/usr/bin/env bash
# A sign-in check answers signed in, its account the folder's name, and is not a call.
if [ "$1" = auth ]; then printf '{"loggedIn":true,"email":"%s@example.com"}\n' "$(basename "${CLAUDE_CONFIG_DIR:-$HOME/.claude}")"; exit 0; fi
n=$(ls "$STUB_LOG".* 2>/dev/null | wc -l | tr -d ' ')
printf '%s\0' "$@" > "$STUB_LOG.$n"
[ -z "${STUB_LOGINS:-}" ] || printf '%s\n' "${CLAUDE_CONFIG_DIR-unset}" >> "$STUB_LOGINS"
[ -z "${STUB_CACHE:-}" ] || printf '%s\n' "${FORCE_PROMPT_CACHING_5M-unset}" >> "$STUB_CACHE"
# Call STUB_LIMIT is refused at the weekly limit (its reset left out with STUB_NO_RESET); call STUB_NOREC
# writes nothing and talks, as any other failure would.
if [ "${STUB_LIMIT:-}" = "$n" ]; then
  [ -n "${STUB_NO_RESET:-}" ] || echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"seven_day","resetsAt":1800000000}}'
  echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"Claude AI usage limit reached"}'
  exit 1
fi
[ "${STUB_NOREC:-}" = "$n" ] && { echo "STUB-STDOUT"; exit 1; }
# Call STUB_TIMEOUT writes nothing and ends as desk_timeout ends a call it cut off.
[ "${STUB_TIMEOUT:-}" = "$n" ] && exit 124
# Call STUB_REFUSED answers with the file it names, a recorded run the API refused.
[ "${STUB_REFUSED_AT:-}" = "$n" ] && { cat "$STUB_REFUSED"; exit 1; }
if [ "$n" = 0 ]; then
  # STUB_ANSWER is an answer the person saves while the pass runs.
  [ -z "${STUB_ANSWER:-}" ] || { mkdir -p "$DESK_STATE/briefings"; printf '%s' "$STUB_ANSWER" >> "$DESK_STATE/briefings/${STUB_TICKET:-fix-thing}.md"; }
  printf '{"ticket":"%s","lane":"%s","branch":"%s","change_kind":"%s"%s}' "${STUB_TICKET:-fix-thing}" "$STUB_LANE" "${STUB_BRANCH:-fix/fix-thing}" "${STUB_KIND-surface}" "${STUB_EXTRA:-}" > "$DESK_STATE/triage/${STUB_TICKET:-fix-thing}.json"
else
  [ -n "${STUB_CHAL:-}" ] || STUB_CHAL=$(printf '{"verdict":"CONFIRM","lane":"%s","reason":"stub"}' "$STUB_LANE")
  printf '%s' "$STUB_CHAL" > "$DESK_STATE/triage/fix-thing.challenge.json"
fi
echo "STUB-STDOUT"; echo "STUB-STDERR" >&2
exit 1
EOF
chmod +x "$T/stub/claude"
export PATH="$T/stub:$PATH"

# has <call n> <flag> [<value>]: the flag is in that call's argv, followed by the value when one is given.
has(){ [ -f "$STUB_LOG.$1" ] && node -e '
  const a = require("fs").readFileSync(process.argv[1], "utf8").split("\0").slice(0, -1);
  const [flag, val] = process.argv.slice(2);
  process.exit(a.some((x, i) => x === flag && (val === undefined || a[i + 1] === val)) ? 0 : 1);' "$STUB_LOG.$1" "${@:2}"; }

flags_ok(){ local n="$1" budget="$2"
  has "$n" -p && has "$n" --setting-sources "" && has "$n" --strict-mcp-config \
    && has "$n" --tools "Bash,Read,Write" \
    && has "$n" --settings "$T/state/workers/fix-thing.triage.settings.json" \
    && has "$n" --permission-mode dontAsk \
    && has "$n" --add-dir "$T/state" && has "$n" --add-dir "$T/skills" \
    && has "$n" --max-budget-usd "$budget" && has "$n" --output-format stream-json && has "$n" --verbose; }
TLOG="$T/state/triage/fix-thing.log"

# The rendered triage settings decide every git call a prompt names. permits <settings> <command>:
# each `|` stage matches an allow rule and no deny rule, read the way the harness reads them (a
# trailing `:*` is a prefix, any other `*` a glob, neither an exact string). `match.js prompt <argv>`
# prints each backticked `git …` span of that call's -p prompt, one per line, placeholders as `x`.
cat > "$T/match.js" <<'EOF'
const fs = require('fs');
const [mode, a, b] = process.argv.slice(2);
if (mode === 'prompt') {
  const argv = fs.readFileSync(a, 'utf8').split('\0');
  const prompt = argv[argv.indexOf('-p') + 1] || '';
  for (const m of prompt.matchAll(/`(git [^`]*)`/g)) console.log(m[1].replace(/<[^<>]*>/g, 'x'));
  process.exit(0);
}
const perms = JSON.parse(fs.readFileSync(a, 'utf8')).permissions;
const body = (r) => (/^Bash\((.*)\)$/s.exec(r) || [])[1];
const hit = (r, cmd) => {
  const p = body(r);
  if (p === undefined) return false;
  if (p.endsWith(':*')) { const pre = p.slice(0, -2); return cmd === pre || cmd.startsWith(`${pre} `); }
  if (p.includes('*')) return new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(cmd);
  return cmd === p;
};
const ok = b.split(' | ').every((c) => perms.allow.some((r) => hit(r, c.trim())) && !perms.deny.some((r) => hit(r, c.trim())));
process.exit(ok ? 0 : 1);
EOF
TS="$T/state/workers/fix-thing.triage.settings.json"
permits(){ node "$T/match.js" allow "$TS" "$1"; }
# Every git command call n names is permitted (`git <subcommand>` is the generic form, not one).
prompt_git_ok(){ local n="$1" cmd bad=0 seen=0
  while IFS= read -r cmd; do
    [ "$cmd" = "git x" ] && continue
    seen=$((seen+1))
    if ! permits "$cmd"; then echo "     refused: $cmd"; bad=1; fi
  done < <(node "$T/match.js" prompt "$STUB_LOG.$n")
  [ "$seen" -ge 2 ] && [ "$bad" -eq 0 ]; }

cd "$T/repo" || exit 1
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "lane A: triage succeeds though claude exits non-zero (|| true)" '[ $rc -eq 0 ]'
check "lane A: one claude call, no challenge"                           '[ -f "$STUB_LOG.0" ] && [ ! -f "$STUB_LOG.1" ]'
check "first pass receives every flag"                                  'flags_ok 0 3'
check "DS-505 AC1: first pass output is kept in the triage log, not printed" '[ -f "$STUB_LOG.0" ] && [[ "$out" != *STUB-* ]] && grep -q STUB-STDOUT "$TLOG" && grep -q STUB-STDERR "$TLOG"'
check "DS-505 AC1: a triage that succeeds keeps its record as written"   '[ "$(jq -r .lane "$T/state/triage/fix-thing.json")" = A ] && [ "$(jq -r .branch "$T/state/triage/fix-thing.json")" = fix/fix-thing ]'
check "first pass: every git command it names runs under triage settings" 'prompt_git_ok 0'
check "first pass: names no git -C or fetch"                            '! node "$T/match.js" prompt "$STUB_LOG.0" | grep -qE "^git (-C|fetch)"'
check "AC1: the prompt asks for one of the four change kinds"           'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "\"change_kind\": \"relocate|schema|shared|surface\""'
for k in '' 'move'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(STUB_KIND="$k" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "AC1: a record whose change kind is '$k' is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
# DS-346: a branch with the convention's placeholder left in (DS-345's own triage output) is refused
# and not recorded; one git accepts is kept as written. The prompt names every placeholder.
for br in 'fix/DS-345-<slug>' 'feat/DS-177-<kebab-slug>' 'fix/DS-345 two words' 'fix/DS-345..x'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(STUB_BRANCH="$br" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-346 AC1: a record whose branch is '$br' is refused and not kept" \
    '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]] && [ ! -f "$T/state/triage/fix-thing.json" ]'
done
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_BRANCH='fix/DS-345-triage-branch-placeholder' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-346 AC2: a branch git accepts is kept as written" \
  '[ $rc -eq 0 ] && [ "$(jq -r .branch "$T/state/triage/fix-thing.json")" = fix/DS-345-triage-branch-placeholder ]'
check "DS-346: the prompt asks for every <...> placeholder to be filled" \
  'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "every other <...> placeholder filled in"'
cat >> "$T/config.md" <<'EOF'

## 5. Conventions
| Field | Value |
|---|---|
| Branch names | `<type>/<slug>` |
EOF
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-346: §5 Branch names reaches the prompt with its <slug> kept, not the repo slug" \
  'tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "this repo'"'"'s branch convention, <type>/<slug>, with"'
check "triage settings: git ls-tree on any ref"                       'permits "git ls-tree -r --name-only origin/main -- desk" && permits "git ls-tree HEAD"'
check "triage settings: branch listing allowed"                         'permits "git branch -a" && permits "git branch -r" && permits "git branch --list -r"'
check "triage settings: branch -r/-a cannot delete"                     '! permits "git branch -r -d origin/x" && ! permits "git branch -a -D x" && ! permits "git branch -rd origin/x"'
check "triage settings: fetch and -C refused"                           '! permits "git fetch" && ! permits "git fetch origin" && ! permits "git -C /x log"'

rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
export STUB_LANE=C
out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "lane C: triage succeeds and challenges"                          '[ $rc -eq 0 ] && [ -f "$STUB_LOG.1" ]'
check "challenge receives every flag"                                   'flags_ok 1 2'
check "DS-505 AC1: challenge output is appended to the same log, not printed" '[ -f "$STUB_LOG.1" ] && [[ "$out" != *STUB-* ]] && [ "$(grep -c STUB-STDOUT "$TLOG")" = 2 ]'
check "challenge: every git command it names runs under triage settings"  'prompt_git_ok 1'
check "challenge: names no git -C or fetch"                             '! node "$T/match.js" prompt "$STUB_LOG.1" | grep -qE "^git (-C|fetch)"'
check "challenge: a CONFIRM with no failed reads stays CONFIRM"           '[ "$(jq -r .lane_challenge.verdict "$T/state/triage/fix-thing.json")" = CONFIRM ]'

# A challenge whose code reads failed is INCONCLUSIVE, with the reads; a CONFIRM that lists failed
# reads is too, and neither changes the lane.
lc(){ jq -r "$@" "$T/state/triage/fix-thing.json"; }
for chal in '{"verdict":"INCONCLUSIVE","lane":"C","reason":"could not read","failed_reads":["git show main:a.ts: denied"]}' \
            '{"verdict":"CONFIRM","lane":"C","reason":"rests on the first pass","failed_reads":["git show main:a.ts: denied"]}'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(STUB_CHAL="$chal" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "challenge $(printf '%s' "$chal" | jq -r .verdict) with failed reads: INCONCLUSIVE, reads kept, lane kept" \
    '[ $rc -eq 0 ] && [ "$(lc .lane_challenge.verdict)" = INCONCLUSIVE ] && [ "$(lc ".lane_challenge.failed_reads[0]")" = "git show main:a.ts: denied" ] && [ "$(lc .lane)" = C ] && [ "$(lc .lane_original)" = null ]'
done
check "challenge prompt asks for INCONCLUSIVE and failed_reads" \
  'node -e "const a=require(\"fs\").readFileSync(process.argv[1],\"utf8\").split(\"\\0\"); const p=a[a.indexOf(\"-p\")+1]; process.exit(/INCONCLUSIVE/.test(p) && /failed_reads/.test(p) ? 0 : 1)" "$STUB_LOG.1"'

# A pass Claude refuses at a usage limit exits 3, naming the limit and its reset; any other failure is
# as before. A first pass that writes nothing starts with an earlier triage's record on disk, which must
# not read as this pass's.
stale(){ printf '{"ticket":"fix-thing","lane":"A","branch":"fix/fix-thing","change_kind":"surface"}' > "$T/state/triage/fix-thing.json"; }
rm -f "$STUB_LOG".* "$TLOG"; stale
out=$(STUB_LANE=A STUB_LIMIT=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC2: a first pass refused at the weekly limit exits 3, naming it and its reset, though an earlier record was on disk" \
  '[ $rc -eq 3 ] && grep -qxF "USAGE LIMIT: fix-thing triage stopped at the weekly usage limit on login default, which resets at 2027-01-15 08:00 UTC (log: $TLOG)" <<< "$out" && [[ "$out" != *"produced no triage record"* ]] && [ ! -f "$T/state/triage/fix-thing.json" ]'
check "DS-505 AC1: the refused pass's output is kept in the log" 'grep -q "\"api_error_status\":429" "$TLOG"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(STUB_LANE=A STUB_LIMIT=0 STUB_NO_RESET=1 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC2: a limit that gives no reset time exits 3 naming the limit alone" \
  '[ $rc -eq 3 ] && grep -qxF "USAGE LIMIT: fix-thing triage stopped at the usage limit on login default (log: $TLOG)" <<< "$out"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(STUB_LANE=C STUB_LIMIT=1 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC2: a challenge refused at the limit exits 3, and its record goes so the ticket is triaged again" \
  '[ $rc -eq 3 ] && grep -qF "USAGE LIMIT: fix-thing triage stopped at the weekly usage limit on login default, which resets at 2027-01-15 08:00 UTC" <<< "$out" && [ ! -f "$T/state/triage/fix-thing.json" ] && [ "$(grep -c STUB-STDOUT "$TLOG")" = 1 ]'
rm -f "$STUB_LOG".* "$TLOG"; stale
out=$(STUB_LANE=A STUB_NOREC=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC3: any other run that writes no record fails as before, though an earlier record was on disk" \
  '[ $rc -eq 1 ] && [ ! -f "$T/state/triage/fix-thing.json" ] && grep -qF "FAIL: fix-thing produced no triage record at $T/state/triage/fix-thing.json" <<< "$out" && [[ "$out" != *"USAGE LIMIT"* ]]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(STUB_LANE=A STUB_TIMEOUT=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-814 AC2: a first pass cut off at its timeout says it timed out" \
  '[ $rc -eq 1 ] && grep -qxF "FAIL: fix-thing produced no triage record: claude timed out after 600s (log: $TLOG)" <<< "$out"'
# DS-812: a run the API refused with 403 (tests/fixtures/api-refused-403.jsonl, recorded from a real
# triage behind a Cloudflare block) is named as that, not as the session limit.
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(STUB_LANE=A STUB_REFUSED_AT=0 STUB_REFUSED="$S/fixtures/api-refused-403.jsonl" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-812 AC4: an empty run whose log holds a 403 names the 403, not the session limit" \
  '[ $rc -eq 1 ] && grep -qF "FAIL: fix-thing produced no triage record: the Claude API refused the call with HTTP 403 (Failed to authenticate. API Error: 403 Attention Required! | Cloudflare). That is the login, not the session limit" <<< "$out" && [[ "$out" != *"can also be the account session limit"* ]] && [[ "$out" != *"USAGE LIMIT"* ]]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$TLOG"
out=$(STUB_LANE=C STUB_NOREC=1 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-505 AC3: a challenge that writes nothing for another reason keeps the first-pass lane, as before" \
  '[ $rc -eq 0 ] && [ "$(lc .lane_challenge.verdict)" = UNAVAILABLE ] && [ "$(lc .lane)" = C ]'

# DS-242: lane C only when a person must agree first. The lanes are the model's call, so the prompts
# carry the rules, and the record and the merge are checked against fixture outputs.
P0(){ tr "\0" "\n" < "$STUB_LOG.0"; }
P1(){ tr "\0" "\n" < "$STUB_LOG.1"; }
lc_ok(){ [ "$(lc .lane)" = "$1" ]; }
STEPS='"ben_steps":[{"step":"a cdk deploy","blocker":"deploy the stack, unblocking fix-thing"}]'
pkgs='"lane_reason":"two packages: apps/web, packages/ui"'

rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=",$pkgs,$STEPS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC1: the first pass is told multi-package work at M or smaller is A or B, packages named" \
  'P0 | grep -qF "Spanning more than one app or package is not lane C at size M or smaller" && P0 | grep -qF "name the packages in \`lane_reason\`"'
check "DS-242 AC2: the first pass is told unmerged blockers hold the ticket and never change its lane" \
  'P0 | grep -qF "Unmerged blockers do not make a ticket L or XL" && P0 | grep -qF "never change its lane" && ! P0 | grep -qF "and \`unknowns\` (which base to use)"'
check "DS-430 AC3: with no Size, the first pass sizes the remaining work against the L and XL meanings" \
  'P0 | grep -qF "size the remaining work" && P0 | grep -qF "L: spans layers, or needs a decision first." && P0 | grep -qF "XL: not one thing - split it." && ! P0 | grep -qF "more than one sitting"'
check "DS-430: with no Size, the first pass does not read spanning packages as spanning layers" \
  'P0 | grep -qF "spanning packages alone is not spanning layers" && P0 | grep -qF "The L to expect is UI, API and schema." && P0 | grep -qF "A slice through UI and API with its decision clear is M." && ! P0 | grep -qF "crosses layers"'
check "DS-242 AC4: the first pass asks for ben_steps from the routing file list, the lane unchanged" \
  'P0 | grep -qF "\"ben_steps\": [{\"step\"" && P0 | grep -qF "Steps only the user can take" && P0 | grep -qF "rest of the ticket keeps the lane it would otherwise get"'
check "DS-242 AC1/AC4: a lane A record naming its packages and a person-only step is kept as written, no challenge" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.1" ] && lc_ok A && [ "$(lc .lane_reason)" = "two packages: apps/web, packages/ui" ] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'
for bad in '"ben_steps":"a cdk deploy"' '"ben_steps":[{"step":"a cdk deploy"}]' '"ben_steps":[{"step":"","blocker":"x"}]'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(STUB_LANE=A STUB_EXTRA=",$bad" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-242 AC4: ben_steps $bad is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
check "DS-598: the first pass asks for blocker_needs on each open blocker" \
  'P0 | grep -qF "\"blocker_needs\": {\"<KEY of an open blocker>\": {\"needs\"" && P0 | grep -qF "Judge each open \"is blocked by\" link in \`blocker_needs\`"'
check "DS-687: the first pass asks for one of three calls on every open blocker" \
  'P0 | grep -qF "{\"needs\": \"build|merge|none\", \"why\"" && P0 | grep -qF "open blocker needs a call, and a record missing one is refused"'
for bad in '"blocker_needs":[]' '"blocker_needs":{"X-1":true}' '"blocker_needs":{"X-1":{"needs":"yes","why":"w"}}' '"blocker_needs":{"X-1":{"why":"w"}}' \
  '"blocker_needs":{"X-1":{"needs":true,"why":"w"}}' '"blocker_needs":{"X-1":{"needs":false,"why":"w"}}' '"blocker_needs":{"X-1":{"needs":"later","why":"w"}}'; do
  rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
  out=$(STUB_LANE=A STUB_EXTRA=",$bad" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
  check "DS-687 AC8: blocker_needs $bad, not one of the three calls, is refused as malformed" '[ $rc -ne 0 ] && [[ "$out" == *"triage record is malformed"* ]]'
done
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=',"blocker_needs":{"X-1":{"needs":"none","why":"touches none of its files"},"X-2":{"needs":"build","why":"builds the runner it calls"},"X-3":{"needs":"merge","why":"lands the flag it ships behind"}}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-687 AC8: a blocker_needs of the three calls is kept" \
  '[ $rc -eq 0 ] && [ "$(lc -c "[.blocker_needs[].needs]")" = "[\"none\",\"build\",\"merge\"]" ]'

# AC1: on a tracker key, once ticket-facts.mjs has listed the open blockers, each needs a call. FIX-1 is
# blocked by X-1 and X-2, both open, and by X-3, Done.
sed -e 's/| Tracker | `none` |/| Tracker | `jira` |/' -e 's/| Ticket key pattern | `none` |/| Ticket key pattern | `FIX-[0-9]+` |/' "$T/config.md" > "$T/config-jira.md"
mkdir -p "$T/jirastub"
link(){ printf '{"type":{"inward":"is blocked by"},"inwardIssue":{"key":"%s","fields":{"summary":"s","issuetype":{"name":"Story"},"status":{"statusCategory":{"key":"%s"}}}}}' "$1" "$2"; }
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[],"issuelinks":[%s,%s,%s]}}\n' "$(link X-1 new)" "$(link X-2 indeterminate)" "$(link X-3 'done')" > "$T/fix-1.json"
cat > "$T/jirastub/desk-jira" <<EOF
#!/bin/sh
case "\$1" in
  get) [ "\$2" = FIX-1 ] && cat "$T/fix-1.json" || printf '{"key":"%s","fields":{"labels":[]}}\n' "\$2" ;;
  lint) echo '[]' ;;
  fill-defaults) echo "\$* model-ran=\$([ -f "\$STUB_LOG.0" ] && echo yes || echo no)" >> "$T/fill.calls"; echo "filled \$2 from §4 Field defaults - read back:" ;;
  *) echo '[]' ;;
esac
EOF
chmod +x "$T/jirastub/desk-jira"
jtriage(){ rm -f "$STUB_LOG".* "$T/state/triage/FIX-1.json"; out=$(DESK_CONFIG="$T/config-jira.md" PATH="$T/jirastub:$PATH" STUB_TICKET=FIX-1 STUB_LANE=A STUB_BRANCH=fix/FIX-1-it STUB_EXTRA="$1" bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
jtriage ',"blocker_needs":{"X-1":{"needs":"build","why":"builds what it calls"}}'
check "DS-687 AC1: a record with a call for only one of two open blockers is refused, naming the one with none" \
  '[ $rc -ne 0 ] && [[ "$out" == *"FIX-1 triage record is malformed: blocker_needs has no call for open blocker X-2."* ]] && [ ! -f "$T/state/triage/FIX-1.json" ]'
jtriage ''
check "DS-687 AC1: a record with no blocker_needs at all names every open blocker, never a Done one" \
  '[ $rc -ne 0 ] && [[ "$out" == *"no call for open blockers X-1, X-2."* ]]'
jtriage ',"blocker_needs":{"X-1":{"needs":"build","why":"builds what it calls"},"X-2":{"needs":"merge","why":"lands first"}}'
check "DS-687 AC1: a call for every open blocker is kept, with its blockers listed" \
  '[ $rc -eq 0 ] && [ "$(jq -c "[.blockers[].key]" "$T/state/triage/FIX-1.json")" = "[\"X-1\",\"X-2\",\"X-3\"]" ]'

# A ticket carrying a pending priority proposal: its label, by §4 Priority proposal labels, is on the record.
awk '{ print } /^\| Ticket key pattern \|/ { print "| Priority proposal labels | `lp-proposed-(p[0-9])` |" }' "$T/config-jira.md" > "$T/config-jira.tmp" && mv "$T/config-jira.tmp" "$T/config-jira.md"
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":["lp-proposed-p1"],"description":"Promote to P1, or reject within one working day.","issuelinks":[]}}\n' > "$T/fix-1.json"
jtriage ''
check "issue-1222: triage records a pending priority proposal the ticket's label carries" \
  '[ $rc -eq 0 ] && [ "$(jq -c .priority_proposal "$T/state/triage/FIX-1.json")" = "{\"label\":\"lp-proposed-p1\",\"to\":\"P1\",\"line\":\"Promote to P1, or reject within one working day.\"}" ]'

# DS-1136: the rules run before the model (triage-rules.mjs), by config §3b "Triage rules first".
rules_row(){ printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Triage rules first | `shadow` | `%s` |\n' "$1"; }
{ cat "$T/config-jira.md"; rules_row on; } > "$T/config-jira-on.md"
{ cat "$T/config-jira.md"; rules_row shadow; } > "$T/config-jira-shadow.md"
FX="$T/state/triage/FIX-1.json"; FXR="$T/state/triage/FIX-1.rules.json"
jrules(){ rm -f "$STUB_LOG".* "$FX" "$FXR"; out=$(DESK_CONFIG="$T/config-jira-$1.md" PATH="$T/jirastub:$PATH" STUB_TICKET=FIX-1 STUB_LANE="${2:-A}" STUB_BRANCH=fix/FIX-1-it STUB_EXTRA="${3:-}" bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
# AC6: FIX-1 still carries its pending priority proposal, a hard lane rule.
jrules on A
check "DS-1136 AC6: at on, a pending priority proposal sets lane C in code and the lane challenge does not run" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ ! -f "$STUB_LOG.1" ] && [ "$(jq -r .lane "$FX")" = C ] && [ "$(jq -r .lane_before_rule "$FX")" = A ] && [ "$(jq -r .lane_challenge.verdict "$FX")" = CONFIRM ] && [[ "$(jq -r .lane_reason "$FX")" == "rule: a pending priority proposal (to P1)"* ]]'
check "DS-1136 AC7: the record and the log say it made one model call" \
  '[ "$(jq -r .model_calls "$FX")" = 1 ] && [[ "$out" == *"[triage] FIX-1  model calls: 1"* ]] && [ "$(jq -r .rules.hard_lane.lane "$FX")" = C ]'
# Kept (inputs unchanged), the rule's lane stands while the rule still sets it; with the row at shadow the
# model's own lane is triaged again.
krules(){ rm -f "$STUB_LOG".*; out=$(DESK_CONFIG="$T/config-jira-$1.md" PATH="$T/jirastub:$PATH" STUB_TICKET=FIX-1 STUB_LANE=A STUB_BRANCH=fix/FIX-1-it bash "$B/triage.sh" FIX-1 2>&1); rc=$?; }
krules on
check "DS-1136 AC6: a kept record keeps the rule's lane while the rule sets it, with no model call" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged since its triage"* ]] && [ "$(jq -r .lane "$FX")" = C ] && [ "$(jq -r .model_calls "$FX")" = 0 ]'
krules shadow
check "DS-1136 AC6: a rule's lane is not kept once the row is at shadow: the model triages it again" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged, but its lane was set by a rule that no longer sets it: triaging again"* ]] && [ "$(jq -r .lane "$FX")" = A ] && [ "$(jq -r .lane_before_rule "$FX")" = null ]'
jrules shadow C
check "DS-1136 AC6: at shadow the hard lane is recorded beside the model's, which is challenged as before" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.1" ] && [ "$(jq -r .rules.mode "$FX")" = shadow ] && [ "$(jq -r .rules.hard_lane.lane "$FX")" = C ] && [ "$(jq -r .lane_before_rule "$FX")" = null ] && [ "$(jq -r .model_calls "$FX")" = 2 ]'
# AC5: FIX-1 blocked by X-1, open and in no batch.
printf '{"key":"FIX-1","fields":{"summary":"Fix it","labels":[],"issuelinks":[%s]}}\n' "$(link X-1 new)" > "$T/fix-1.json"
rm -f "$STUB_LOG".* "$FX" "$FXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-jira-on.md" PATH="$T/jirastub:$PATH" bash "$B/triage.sh" FIX-1 2>&1); rc=$?
check "DS-1136 AC5: at on, an admission blocked by a ticket not landed is held on it with no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$FX" ] && [ "$(jq -r .verdict "$FXR")" = hold ] && [ "$(jq -c .until "$FXR")" = "[\"X-1\"]" ] && [ "$(jq -r .model_calls "$FXR")" = 0 ] && [[ "$out" == *"SETTLED BY RULE: FIX-1 (hold): blocked by X-1"* ]]'
# Joining a named batch's base (admit --into: DESK_TRIAGE_BASE without DESK_TRIAGE_FREE_ON_BASE), the
# open blocker still holds, on that base, with no model call.
rm -f "$STUB_LOG".* "$FX" "$FXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_BASE=feat/x DESK_CONFIG="$T/config-jira-on.md" PATH="$T/jirastub:$PATH" bash "$B/triage.sh" FIX-1 2>&1); rc=$?
check "DS-1136 AC5: at on, an admission into a named batch's base is held on an open blocker there, with no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(jq -r .verdict "$FXR")" = hold ] && [ "$(jq -r .base "$FXR")" = feat/x ] && [ "$(jq -r .model_calls "$FXR")" = 0 ]'
# Onto a base admit --base names (ontoBase), an open blocker is freed only where its code is already on
# that base with no PR of it left open (holdsFor's freeOnBase): one not there is held with no model call,
# one whose reading fails settles nothing, and an epic is never read so.
rv(){ node -e '
import(process.argv[2]).then(({ rulesVerdict }) => {
  const [type, on] = process.argv.slice(3); const asked = [];
  const v = rulesVerdict({ blockers: [{ key: "X-1", category: "new", type }] }, { ontoBase: true, onBase: (k) => { asked.push(k); return JSON.parse(on); } });
  console.log(`${v?.verdict ?? "none"} ${(v?.until ?? []).join(",")} asked=${asked.join(",")}`);
});' rv "$B/triage-rules.mjs" "$1" "$2"; }
check "DS-1136 AC5: onto a named base, an open blocker not on it is held by the rule, no model needed" '[ "$(rv Task false)" = "hold X-1 asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open blocker whose code is already on it holds nothing" '[ "$(rv Task true)" = "none  asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open blocker whose landing cannot be read settles nothing" '[ "$(rv Task null)" = "none  asked=X-1" ]'
check "DS-1136 AC5: onto a named base, an open epic blocker is held without reading its code, as holdsFor does" '[ "$(rv Epic true)" = "hold X-1 asked=" ]'
# AC3: §4 Field defaults are filled before the model reads the ticket: written at on where §3 jira-edit
# is yes, a dry run otherwise.
defaults_cfg(){ awk -v edit="$2" '{print} /^\| `autopilot-workers` \|/ && edit {print "| `jira-edit` | Edit tickets | `yes` | `yes` |"} /^\| Other work id patterns \|/{print "| Field defaults | `customfield_10209 = Tech Debt` |"}' "$T/config-jira-$1.md"; }
defaults_cfg on 1 > "$T/config-jira-defaults.md"; defaults_cfg on '' > "$T/config-jira-defaults-noedit.md"
rm -f "$T/fill.calls"
# FIX-1 is still blocked by X-1 (AC5 above), so the model's record carries its call.
X1_CALL=',"blocker_needs":{"X-1":{"needs":"build","why":"builds on it"}}'
jrules defaults A "$X1_CALL"
check "DS-1136 AC3: at on with jira-edit yes, a blank required field is filled from §4 Field defaults before the model is called" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(cat "$T/fill.calls")" = "fill-defaults FIX-1 model-ran=no" ] && [[ "$out" == *"[rules] FIX-1 filled FIX-1 from §4 Field defaults"* ]]'
rm -f "$T/fill.calls"
jrules defaults-noedit A "$X1_CALL"
check "DS-1136 AC3: without jira-edit it is a dry run, said, and nothing is written" \
  '[ $rc -eq 0 ] && [ "$(cat "$T/fill.calls")" = "fill-defaults FIX-1 --dry-run model-ran=no" ]'
rm -f "$T/fill.calls" "$T/config-jira-defaults.md" "$T/config-jira-defaults-noedit.md"
jrules on A "$X1_CALL"
check "DS-1136: at on, outside an admission, the model triages it and the rule's verdict is recorded" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r .rules.verdict "$FX")" = hold ] && [ "$(jq -r .model_calls "$FX")" = 1 ]'
# AC4 on a ticket file: a line leaving a decision open is a blocking finding /desk-admit does not fill.
printf '# lint-thing\n\nSource: the user\n\n## Outcome\n\nWhich store it reads is TBD.\n' > "$T/state/tickets/lint-thing.md"
{ cat "$T/config.md"; rules_row on; } > "$T/config-on.md"
{ cat "$T/config.md"; rules_row shadow; } > "$T/config-shadow.md"
LX="$T/state/triage/lint-thing.json"; LXR="$T/state/triage/lint-thing.rules.json"
rm -f "$STUB_LOG".* "$LX" "$LXR"
# A by-hand admission (DESK_TRIAGE_FILLS), which fills the missing criteria and design, so only the open
# decision refuses it.
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-on.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC4: at on, an admission with a blocking lint finding is refused with its line and no model call" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$LX" ] && [ "$(jq -r .verdict "$LXR")" = refuse ] && [[ "$(jq -r .why "$LXR")" == "lint (blocking): line "*"TBD"* ]] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse): lint (blocking): line "* ]]'
rm -f "$STUB_LOG".* "$LX" "$LXR"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-shadow.md" STUB_TICKET=lint-thing STUB_LANE=A STUB_BRANCH=fix/lint-thing bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136: at shadow the model triages it, its record carrying the rules' refuse and one model call" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r .rules.verdict "$LX")" = refuse ] && [ "$(jq -r .model_calls "$LX")" = 1 ] && [[ "$out" == *"[rules] lint-thing shadow: rule refuse"* ]]'
rm -f "$STUB_LOG".* "$LX" "$LXR"
{ cat "$T/config.md"; rules_row off; } > "$T/config-off.md"
out=$(DESK_TRIAGE_ADMISSION=1 DESK_CONFIG="$T/config-off.md" STUB_TICKET=lint-thing STUB_LANE=A STUB_BRANCH=fix/lint-thing bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136: at off no rules record is written, and the model calls are still counted" \
  '[ $rc -eq 0 ] && [ ! -f "$LXR" ] && [ "$(jq -r .rules "$LX")" = null ] && [ "$(jq -r .model_calls "$LX")" = 1 ]'
# A kept record (inputs unchanged, DS-1137) runs the rules too: its run made no model call, and at on an
# admission they settle is settled though the record would have been kept.
rm -f "$STUB_LOG".*
out=$(DESK_CONFIG="$T/config-shadow.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC7: a kept record's run records no model call, and the rules' verdict beside it" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged since its triage"* ]] && [ "$(jq -r .model_calls "$LX")" = 0 ] && [ "$(jq -r .rules.verdict "$LX")" = refuse ]'
rm -f "$STUB_LOG".*
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-on.md" bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1136 AC4: at on, an admission a rule settles is settled before a kept record is reused" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" != *"inputs unchanged"* ]] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse): lint (blocking): line "* ]] && [ -f "$LX" ]'
rm -f "$STUB_LOG".* "$LX" "$LXR" "$T/state/tickets/lint-thing.md"

# The challenge (AC5) on a lane C fixture: its prompt carries AC1 to AC3, a DOWNGRADE moves the ticket
# to A or B and keeps its ben_steps, and a CONFIRM on an L-sized ticket keeps C (AC3).
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=",$STEPS" STUB_CHAL='{"verdict":"DOWNGRADE","lane":"A","reason":"size M, only signal is two packages: apps/web, packages/ui"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC5: the challenge prompt applies AC1 to AC3" \
  'P1 | grep -qF "Spanning more than one app or package read as lane C" && P1 | grep -qF "Unmerged blockers read as L or XL" && P1 | grep -qF "A ticket sized L or" && P1 | grep -qF "downgrade it to A or B"'
check "DS-430 AC4: with no Size, the challenge sizes the remaining work against the same L and XL meanings" \
  'P1 | tr "\n" " " | grep -qF "size the remaining work, judged from the code" && P1 | grep -qF "L: spans layers, or needs a decision first." && P1 | grep -qF "XL: not one thing - split it." && ! P1 | grep -qF "more than one sitting" && P1 | grep -qF "The L to expect is UI, API and schema." && P1 | grep -qF "A slice through UI and API with its decision clear is M." && ! P1 | grep -qF "crosses layers"'
check "DS-242 AC5: a lane C ticket failing AC1 is downgraded to A, ben_steps kept" \
  '[ $rc -eq 0 ] && lc_ok A && [ "$(lc .lane_original)" = C ] && [[ "$(lc .lane_reason)" == "downgraded from C at challenge: size M, only signal is two packages"* ]] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=",$STEPS" STUB_CHAL='{"verdict":"DOWNGRADE","lane":"B","reason":"only signal is a deploy","ben_steps":[{"step":"a cdk deploy","blocker":"again"},{"step":"create the IAM role","blocker":"create the role, unblocking fix-thing"},{"step":"x"}]}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC4/AC5: a step the challenge finds joins ben_steps on a downgrade, a repeat or malformed one does not" \
  '[ $rc -eq 0 ] && P1 | grep -qF "\"ben_steps\": [{\"step\"" && lc_ok B && [ "$(lc ".ben_steps | length")" = 2 ] && [ "$(lc ".ben_steps[0].blocker")" = "deploy the stack, unblocking fix-thing" ] && [ "$(lc ".ben_steps[1].step")" = "create the IAM role" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=',"lane_reason":"size L feature: split into three stages"' STUB_CHAL='{"verdict":"CONFIRM","lane":"C","reason":"size L"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242 AC3: a confirmed L-sized lane C ticket stays C with the split it proposes" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_reason)" = "size L feature: split into three stages" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(AUTOPILOT_SKIP_CHALLENGE=1 STUB_LANE=C STUB_EXTRA=",$STEPS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-242: with AUTOPILOT_SKIP_CHALLENGE set, no challenge runs and the record is kept as written" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.1" ] && lc_ok C && [ "$(lc .lane_challenge)" = null ] && [ "$(lc ".ben_steps[0].step")" = "a cdk deploy" ]'

# AC6: the routing table's lane C row, its Lane C section and Stage 2 carry the same signals.
RT="$SRC/skills/desk-ticket/references/desk-ticket-routing.md"; S2="$SRC/skills/desk-ticket/references/stage-2-understand.md"
check "DS-242 AC6: lane C's row names L or XL, intermittent and wrong behaviour, and no package signal" \
  'row=$(grep "^| \*\*C\*\* |" "$RT") && [[ "$row" == *"sized L or XL"* ]] && [[ "$row" == *intermittent* ]] && [[ "$row" == *"looks wrong"* ]] && [[ "$row" != *package* ]]'
check "DS-430 AC5: with no size, lane C's row uses the same L and XL meanings, not sittings" \
  'row=$(grep "^| \*\*C\*\* |" "$RT") && [[ "$row" == *"remaining work"* ]] && [[ "$row" == *"spans layers, or needs a decision first"* ]] && [[ "$row" == *"not one thing - split it"* ]] && ! grep -q "one sitting" "$RT"'
check "DS-242 AC6: the routing file lists the person-only steps and what is not lane C" \
  'grep -qF "### Steps only the user can take" "$RT" && grep -qF "a \`cdk deploy\`" "$RT" && grep -qF "**Blockers that have not merged.**" "$RT" && ! grep -qF "one spanning more than one app or package" "$RT"'
check "DS-242 AC6: Stage 2 commits lane C on the same signals" \
  'grep -qF "Commit lane C only on its own signals" "$S2" && grep -qF "M or smaller that spans several packages is lane A or B" "$S2"'

# DS-374: a change writing under .claude/ is lane C, whatever either pass said, since no grant lets a
# worker write there.
WP='the harness write-protects .claude/ for workers'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["CLAUDE.md",".claude/rules/api.md",".claude/rules/web.md"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: the first pass is told a change under .claude/ is lane C, and why" \
  'P0 | grep -qF "A change that adds or edits any file under \`.claude/\` is lane C" && P0 | grep -qF "start \`lane_reason\` with \"$WP\""'
check "DS-374 AC1: a lane A record writing .claude/rules/ becomes lane C, its reason naming the write-protect" \
  '[ $rc -eq 0 ] && lc_ok C && [[ "$(lc .lane_reason)" == "$WP, so only an interactive desk-ticket session can write .claude/rules/api.md, .claude/rules/web.md; lane A before this rule" ]] && [ "$(lc .lane_original)" = null ]'
check "DS-374 AC1: a lane C lifted by the rule reads as confirmed, not as an unreviewed park" \
  '[ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_challenge.reason)" = "$WP: lane C set by rule, not by the challenge" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=',"lane_reason":"size L","files_in_scope":["apps/web/.claude/settings.json"]' STUB_CHAL='{"verdict":"DOWNGRADE","lane":"A","reason":"size M"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: the challenge is told a change under .claude/ stays C" \
  'P1 | grep -qF "A change that adds or edits any file under \`.claude/\` stays C whatever its size"'
check "DS-374 AC1: a challenge downgrade of a .claude/ change is undone, with no lane_original left" \
  '[ $rc -eq 0 ] && lc_ok C && [[ "$(lc .lane_reason)" == "$WP, so only an interactive desk-ticket session can write apps/web/.claude/settings.json; lane A before this rule" ]] && [ "$(lc .lane_original)" = null ]'
check "DS-374 AC1: the undone downgrade leaves no DOWNGRADE challenge for plan-batch to read as unreviewed" \
  '[ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc .lane_challenge.reason)" = "$WP: lane C set by rule, not by the challenge" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=",\"lane_reason\":\"$WP: .claude/rules/a.md\",\"files_in_scope\":[\".claude/rules/a.md\"]" STUB_CHAL='{"verdict":"INCONCLUSIVE","lane":"C","reason":"could not read","failed_reads":["x"]}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: an inconclusive challenge on a .claude/ change leaves the lane confirmed by the rule, not unchecked" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_reason)" = "$WP: .claude/rules/a.md" ] && [ "$(lc .lane_challenge.verdict)" = CONFIRM ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=C STUB_EXTRA=",\"lane_reason\":\"$WP: .claude/rules/a.md\",\"files_in_scope\":[\".claude/rules/a.md\"]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: a lane C record already giving the reason is kept as written" \
  '[ $rc -eq 0 ] && lc_ok C && [ "$(lc .lane_reason)" = "$WP: .claude/rules/a.md" ] && [ "$(lc .lane_challenge.reason)" = stub ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=B STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["docs/claude/rules.md","skills/x/.claude-plugin/plugin.json"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-374 AC1: a path that only looks like .claude/ keeps its lane" \
  '[ $rc -eq 0 ] && lc_ok B && [ "$(lc .lane_reason)" = "size S" ]'

# issue-1530: a planned file under a §4 Merge holds path puts merge_holds on the record, read from the
# config rather than judged by the model, so the plan says the PR needs the person's merge.
sed 's/^| Other work id patterns | `none` |$/&\n| Merge holds | `.github\/**: workflow change` |/' "$T/config.md" > "$T/config-holds.md"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" STUB_LANE=B STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["src/a.js",".github/workflows/ci.yml"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC1: a planned file under a merge hold puts merge_holds on the record, naming the path and why" \
  '[ $rc -eq 0 ] && [ "$(lc -c .merge_holds)" = "[{\"glob\":\".github/**\",\"why\":\"workflow change\",\"files\":[\".github/workflows/ci.yml\"]}]" ]'
check "issue-1530 AC1: triage says the PR will need the person's merge" \
  '[[ "$out" == *"[triage] fix-thing  needs your merge: .github/workflows/ci.yml"* ]]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" STUB_LANE=B STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["widgets: .github/workflows/ci.yml","otherrepo: .github/workflows/x.yml"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC1: an entry prefixed with this repo's name is matched without it, and another repo's is not matched" \
  '[ $rc -eq 0 ] && [ "$(lc -c ".merge_holds[].files")" = "[\".github/workflows/ci.yml\"]" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(DESK_CONFIG="$T/config-holds.md" STUB_LANE=B STUB_EXTRA=',"lane_reason":"size S","files_in_scope":["src/a.js"],"merge_holds":[{"glob":"x","why":"y","files":["x"]}]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1530 AC4: a plan touching no held path has no merge_holds, even one the model wrote" \
  '[ $rc -eq 0 ] && [ "$(lc .merge_holds)" = null ] && [[ "$out" != *"needs your merge"* ]]'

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
out=$(DESK_AUTOPILOT_STATE="$BS" DESK_STATE="$BS" STUB_LANE=A STUB_EXTRA="$SNAP_UNKNOWNS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC1: an epic child's prompt names the epic's snapshot under the repo state" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $EPIC_URL: snapshotted, its boards under $T/state/designs/EPIC-1/project/." && ! P0 | grep -qF "$BS/designs/fix-thing"'
check "DS-393 AC2: the record keeps no unknown asking for the boards to be snapshotted, and keeps one about exporting boards as a feature" \
  '[ "$(jq -c .unknowns "$BS/triage/fix-thing.json")" = "[\"which empty-state copy?\",\"Should users be able to export boards as PDF?\"]" ] && [[ "$out" == *"dropped 2 unknown(s) asking for a snapshot"* ]]'
check "DS-393 AC2: the prompt says a snapshotted canvas raises no such unknown" \
  'P0 | grep -qF "raise no" && P0 | grep -qF "unknown, park or lane reason saying its boards are not snapshotted or need exporting."'
SNAP_REASON=',"lane_reason":"a new screen the canvas specifies, parked until boards 3 and 5 are snapshotted; Design board 2 is not snapshotted; size M"'
rm -f "$STUB_LOG".* "$BS/triage/fix-thing.json"
out=$(DESK_AUTOPILOT_STATE="$BS" DESK_STATE="$BS" STUB_LANE=D STUB_EXTRA="$SNAP_REASON" STUB_CHAL='{"verdict":"CONFIRM","lane":"D","reason":"stub"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC2: a lane D record's park reason loses its ask for a snapshot, and keeps its lane and other signals" \
  '[ $rc -eq 0 ] && [ "$(jq -r .lane "$BS/triage/fix-thing.json")" = D ] && [ "$(jq -r .lane_reason "$BS/triage/fix-thing.json")" = "a new screen the canvas specifies; size M; every linked canvas is snapshotted or saved on the base" ] && [[ "$out" == *"dropped the lane D reason'"'"'s ask for a snapshot"* ]]'
design_ticket "$T/state" "$OWN_URL"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC3: a single ticket's prompt names the snapshot under its own key" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $OWN_URL: snapshotted, its boards under $T/state/designs/fix-thing/project/."'
design_ticket "$T/state" "$NONE_URL"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA="$SNAP_UNKNOWNS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC4: with no snapshot the prompt says the design is unread" \
  '[ $rc -eq 0 ] && P0 | grep -qF "  - $NONE_URL: no snapshot." && P0 | grep -qF "otherwise it is unread, so say so in \`unknowns\`." && ! P0 | grep -qF "snapshotted, its boards"'
check "DS-393 AC4: and its unknowns about the snapshot are kept" '[ "$(jq ".unknowns | length" "$T/state/triage/fix-thing.json")" = 4 ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=D STUB_EXTRA="$SNAP_REASON" STUB_CHAL='{"verdict":"CONFIRM","lane":"D","reason":"stub"}' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393 AC4: and a lane D reason waiting on the snapshot is kept" \
  '[ $rc -eq 0 ] && [ "$(jq -r .lane_reason "$T/state/triage/fix-thing.json")" = "a new screen the canvas specifies, parked until boards 3 and 5 are snapshotted; Design board 2 is not snapshotted; size M" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$T/state/tickets/fix-thing.md"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-393: a ticket linking no canvas keeps the general rule" \
  '[ $rc -eq 0 ] && P0 | grep -qF "saved under $T/state/designs/fix-thing/project/ when the orchestrator could read"'

# DS-394: only a reserved topic or a call with no recommendation stays a question; already met is
# verify-only; what is already settled for the ticket rides in the prompt.
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
CALLS=',"unknowns":["a plain question",{"question":"what does the pro tier cost?","category":"money","options":["10 GBP","20 GBP"],"recommended":"10 GBP"},{"question":"which retry backoff?","category":"engineering","options":["fixed","exponential"],"recommended":"exponential"},{"question":"keep the old export?","category":"scope","options":["keep","drop"],"recommended":null}]'
out=$(STUB_LANE=A STUB_EXTRA="$CALLS" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC2: the prompt asks for each unknown's category and recommendation, and takes a take-category call" \
  'P0 | grep -qF "\"recommended\": \"<one of options, or null>\"" && P0 | grep -qF "A take-category call with a recommendation" && P0 | grep -qF "\`user-fact\` for a fact only the user holds"'
check "DS-613 AC3: the prompt says a call a criterion reserves for the person's record is asked, not taken" \
  'P0 | grep -qF "A call an acceptance criterion reserves for the person'"'"'s record is asked, not taken" && P0 | grep -qF "\"reserved\": <true only for a call a criterion reserves for the user'"'"'s record>"'
check "DS-394 AC2/AC3: the record keeps only the questions for the user in unknowns, as strings" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[\"a plain question\",\"what does the pro tier cost?\",\"keep the old export?\"]" ]'
check "DS-394 AC2: the call taken on its recommendation goes to decided" \
  '[ "$(lc -c .decided)" = "[{\"question\":\"which retry backoff?\",\"options\":[\"fixed\",\"exponential\"],\"chose\":\"exponential\",\"category\":\"engineering\"}]" ] && [[ "$out" == *"took 1 call(s) on their recommendation"* ]]'
check "DS-394 AC4: the prompt says already met is verify-only, proved with tests, and never an unknown" \
  'P0 | grep -qF "\"Already fixed\" is not a lane, and not a question." && P0 | grep -qF "proves each" && P0 | grep -qF "none of this goes in \`unknowns\`" && P0 | grep -qF "\"verify_only\": <true only when every acceptance criterion is in already_met>"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=',"verify_only":true,"already_met":["AC1: src/a.js:12"]' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC4: a record with every criterion met stays verify-only" '[ $rc -eq 0 ] && [ "$(lc .verify_only)" = true ] && [ "$(lc -c .already_met)" = "[\"AC1: src/a.js:12\"]" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=',"verify_only":true' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC4: verify-only naming no met criterion is not verify-only" '[ $rc -eq 0 ] && [ "$(lc .verify_only)" = false ] && [ "$(lc -c .already_met)" = "[]" ]'
check "DS-394 AC5: with nothing recorded, the prompt has no settled section" '! P0 | grep -qF "Already settled for fix-thing"'

# issue-1771: existing coverage. The fixture repo's base holds a journey suite; triage keeps a finding
# only with whole counts and a path on the base, and says each with its share.
mkdir -p "$T/repo/e2e/journeys"; printf "export const routes = ['/home', '/billing'];\n" > "$T/repo/e2e/journeys/a11y.journey.ts"
git -C "$T/repo" add -A; git -C "$T/repo" commit -q -m journeys; git -C "$T/repo" update-ref refs/remotes/origin/main HEAD
COV=',"existing_coverage":[{"path":"e2e/journeys","target":"routes already scanned by its journeys","covered":14,"total":20},{"path":"e2e/missing","target":"routes","covered":3,"total":20},{"path":"e2e/journeys/a11y.journey.ts","target":"pages","covered":"some","total":20},{"path":"e2e/journeys/a11y.journey.ts","target":"pages","covered":0,"total":20}]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA="$COV" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1771 AC1: the prompt asks for an existing coverage check over tests, e2e suites, journeys and workflows, counted" \
  'P0 | grep -qF "Check for existing coverage" && P0 | grep -qF "journey or harness definitions, CI workflows" && P0 | grep -qF "\"existing_coverage\": [{\"path\""'
check "issue-1771 AC1: the record keeps only a counted finding on the base, with its share" \
  '[ $rc -eq 0 ] && [ "$(lc -c .existing_coverage)" = "[{\"path\":\"e2e/journeys\",\"target\":\"routes already scanned by its journeys\",\"covered\":14,\"total\":20,\"share\":\"14 of 20 routes already scanned by its journeys\"}]" ]'
check "issue-1771 AC1: triage says each finding as <path>: <share>" \
  'grep -qxF "[triage] fix-thing  existing coverage: e2e/journeys: 14 of 20 routes already scanned by its journeys" <<< "$out"'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1771 AC1: a record with no finding has an empty existing_coverage" '[ $rc -eq 0 ] && [ "$(lc -c .existing_coverage)" = "[]" ] && ! grep -q "existing coverage" <<< "$out"'
# issue-1771 AC4: the whole chain on this one fixture repo and its journey suite. Triage records what the
# suite covers of each of three tickets, admit takes the record (queue.mjs admit, as an epic's children
# and a feature batch's join are admitted), and the briefing is what pass.mjs writes from it.
cvtriage(){ printf '# %s\n\nSource: the user\n\nScan the signed-in pages.\n' "$1" > "$T/state/tickets/$1.md"; rm -f "$STUB_LOG".*
  STUB_TICKET="$1" STUB_BRANCH="fix/$1" STUB_LANE=A STUB_EXTRA="${2:-}" bash "$B/triage.sh" "$1" > /dev/null 2>&1; }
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
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-394 AC5: a re-triage prompt carries the recorded answer and calls, and binds them" \
  '[ $rc -eq 0 ] && P0 | grep -qF "**Already settled for fix-thing.** These bind: raise no unknown they answer, on the same acceptance" && P0 | grep -qxF "AC2 holds already: build AC1 only." && P0 | grep -qxF -- "- which retry backoff?: took \"exponential\" (engineering)"'
check "DS-394 AC5: another ticket's calls are left out" '! P0 | grep -qF "not this ticket"'
printf '%s\n' '{"id":"o","override_of":"a","ticket":"fix-thing","question":"which retry backoff?","was":"exponential","chose":"fixed","by":"ben"}' >> "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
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
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: the prompt lists the earlier record's open unknown and person step" \
  'P0 | grep -qF "**Still open from fix-thing'"'"'s earlier triage.**" && P0 | grep -qxF -- "- unknown: $EQ" && P0 | grep -qxF -- "- person step: $ES"'
check "DS-823 AC1: a pass that returns neither keeps the same unknown and person step, and says so" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ "$(lc ".ben_steps | length")" = 1 ] && [[ "$out" == *"carried 1 earlier unknown(s) and 1 earlier person step(s) this pass left out"* ]] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-823 AC1: triaging again carries them again, never twice" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc ".ben_steps | length")" = 1 ]'
rm -f "$STUB_LOG".*; earlier
out=$(STUB_LANE=A STUB_NOREC=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823 AC1: a triage that fails keeps the earlier record aside, and the next one still carries it" \
  '[ $rc -ne 0 ] && [ $rc2 -eq 0 ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*; earlier
DROP="\"dropped_earlier\":[{\"item\":\"$EQ\",\"why\":\"the ticket now says: ship the current consent text\"},{\"item\":\"$ES\",\"why\":\"the ticket no longer adds a migration\"}]"
out=$(STUB_LANE=A STUB_EXTRA=",$DROP" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC2: an earlier unknown the ticket now answers is dropped, naming it and the text that answered it" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" == *"dropped earlier unknown \"$EQ\": the ticket now says: ship the current consent text"* ]]'
check "DS-823 AC3: an earlier person step the ticket now removes is dropped, naming it and why" \
  '[ "$(lc -c .ben_steps)" = "[]" ] && [[ "$out" == *"dropped earlier person step \"$ES\": the ticket no longer adds a migration"* ]] && [ "$(lc ".dropped_earlier | length")" = 2 ]'
rm -f "$STUB_LOG".*; earlier
out=$(STUB_LANE=A STUB_EXTRA=",\"dropped_earlier\":[{\"item\":\"$ES\",\"why\":\"\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC3: a drop that gives no reason does not drop the step" \
  '[ $rc -eq 0 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ "$(lc .dropped_earlier)" = null ]'
rm -f "$STUB_LOG".*; earlier
out=$(STUB_LANE=A STUB_KIND=bogus bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A STUB_KIND=bogus bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823 AC1: a pass whose record is rejected never replaces the earlier record kept aside" \
  '[ $rc -ne 0 ] && [ $rc2 -ne 0 ] && P0 | grep -qxF -- "- unknown: $EQ" && [ "$(jq -r ".ben_steps[0].step" "$EARLY")" = "$ES" ]'
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: the retry after it carries the earlier unknown and person step, and stamps when it triaged" \
  '[ $rc -eq 0 ] && [ "$(lc ".unknowns | length")" = 1 ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [ ! -f "$EARLY" ] && [ "$(lc -r ".triaged_at | type")" = string ]'
rm -f "$STUB_LOG".*; earlier
TAKEN='"decided":[{"question":"Which legal wording ships on the consent page?","options":["the current text","new text"],"chose":"the current text","category":"wording"}]'
out=$(STUB_LANE=A STUB_EXTRA=",$TAKEN" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC1: an earlier reserved unknown this pass takes as a call is asked again, never also taken" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$EQ" "[\$q]")" ] && [ "$(lc -c .decided)" = "[]" ]'
rm -f "$STUB_LOG".*; printf 'null\n' > "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823: an earlier record that is not an object is not carried and does not stop the triage" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_KIND=bogus STUB_EXTRA=",\"unknowns\":[\"$EQ\"],\"ben_steps\":[{\"step\":\"$ES\",\"blocker\":\"Ben applies it\"}]" bash "$B/triage.sh" fix-thing 2>&1); rc=$?
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc2=$?
check "DS-823: a first triage's refused record is never carried into its retry as the earlier one" \
  '[ $rc -ne 0 ] && [ $rc2 -eq 0 ] && ! P0 | grep -qF "Still open from fix-thing" && [ "$(lc -c .unknowns)" = "[]" ] && [ "$(lc -c .ben_steps)" = "[]" ] && [ ! -f "$EARLY" ]'
rm -f "$STUB_LOG".*; earlier
out=$(STUB_LANE=A STUB_ANSWER=$'\n## Answer from the user (2099-01-01T00:00:00Z)\n\nShip the current consent text.\n' bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer saved while the pass runs settles the earlier unknown, and the record is stamped before it" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]] && [[ "$(lc -r .triaged_at)" < "2099" ]]'
rm -rf "$T/state/briefings"
mkdir -p "$T/state/briefings"
printf '# Briefing for fix-thing\n\n## Answer from the user (2026-11-01T06:28:00Z)\n\nShip the current consent text.\n' > "$T/state/briefings/fix-thing.md"
rm -f "$STUB_LOG".*; earlier
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an earlier unknown the person has answered since is not carried, and the step still is" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && ! P0 | grep -qF -- "- unknown: $EQ" && [ "$(lc -r ".ben_steps[0].step")" = "$ES" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]]'
rm -f "$STUB_LOG".*; earlier; touch -t 202611100000 "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer older than the earlier record does not settle its unknowns" \
  '[ $rc -eq 0 ] && P0 | grep -qxF -- "- unknown: $EQ" && [ "$(lc ".unknowns | length")" = 1 ]'
rm -f "$STUB_LOG".*; earlier ',"triaged_at":"2026-10-01T00:00:00Z"'; touch -t 202611100000 "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-823 AC4: an answer after the earlier triage settles its unknowns though the record was rewritten since" \
  '[ $rc -eq 0 ] && [ "$(lc -c .unknowns)" = "[]" ] && [[ "$out" == *"1 earlier unknown(s) not carried: answered since"* ]]'
rm -rf "$T/state/briefings" "$EARLY"; rm -f "$T/state/triage/fix-thing.json"

# DS-1137: a ticket triaged before whose inputs are unchanged runs no model pass at admission; a changed
# ticket, a call newly logged for it, or --force triages it again.
TFILE="$T/state/tickets/fix-thing.md"
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
H1=$(lc -r .inputs_hash)
check "DS-1137: a triage stamps its record with the hash of the inputs it read" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$H1" =~ ^[0-9a-f]{16}$ ]]'
rm -f "$STUB_LOG".*
out=$(STUB_LANE=B bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137 AC1: an unchanged ticket triaged before runs no triage pass, and its record is kept" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(lc -r .lane)" = A ] && [ "$(lc -r .inputs_hash)" = "$H1" ] && [[ "$out" == *"[triage] fix-thing  inputs unchanged since its triage at "*": record kept, no triage run (lane A)"* ]]'
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?
check "DS-1137: --force triages an unchanged ticket anyway" '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc -r .inputs_hash)" = "$H1" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing, and the other thing.\n' > "$TFILE"
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
H2=$(lc -r .inputs_hash)
check "DS-1137 AC2: a ticket whose description changed is triaged again, and its new hash recorded" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$H2" =~ ^[0-9a-f]{16}$ ]] && [ "$H2" != "$H1" ] && [[ "$out" != *"inputs unchanged"* ]]'
printf '%s\n' '{"id":"a","ticket":"fix-thing","question":"which retry backoff?","options":["fixed","exponential"],"chose":"fixed","category":"engineering"}' > "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137: a call logged for the ticket since is an input, so it is triaged again" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(lc -r .inputs_hash)" != "$H2" ]'
printf '%s\n' '{"id":"b","ticket":"fix-thing","question":"which lane?","options":["A","B"],"chose":"A","category":"engineering","source":"triage","run":"triage"}' >> "$T/state/decisions.jsonl"
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137 AC1: a call admission logged from the triage record is not an input, so no triage runs" '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ]'
rm -f "$T/state/decisions.jsonl" "$STUB_LOG".*
printf '{"ticket":"fix-thing","lane":"A","branch":"fix/fix-thing","change_kind":"surface"}' > "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1137: a record from before inputs were hashed is triaged again" '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$(lc -r .inputs_hash)" =~ ^[0-9a-f]{16}$ ]]'

# DS-1137 AC3: before plan-batch asks about a ticket, it reads the live ticket again; one changed since
# its triage is triaged again and planned on the new record, an unchanged one is asked about as it is.
{ cat "$T/config.md"; printf '\n## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | `me` |\n'; } > "$T/config-plan.md"
ASKQ='Which copy ships on the thing?'
# The pass plan-batch runs again reads the changed ticket as settling the question (dropped_earlier).
DROPQ=",\"dropped_earlier\":[{\"item\":\"$ASKQ\",\"why\":\"the ticket now says the current copy ships\"}]"
plan(){ rm -f "$DESK_QUEUE"; DESK_CONFIG="$T/config-plan.md" node "$B/queue.mjs" init "t$RANDOM" >/dev/null; out=$(DESK_CONFIG="$T/config-plan.md" AUTOPILOT_WRITE_QUEUE=1 STUB_LANE=A STUB_EXTRA="$DROPQ" node "$B/plan-batch.mjs" fix-thing 2>&1); rc=$?; }
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json"
out=$(STUB_LANE=A STUB_EXTRA=",\"unknowns\":[\"$ASKQ\"]" bash "$B/triage.sh" fix-thing 2>&1)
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
# A changed ticket whose triage fails again is planned on the record it had: one ticket never stops the plan.
jq --arg q "$ASKQ" 'del(.inputs_hash) | .unknowns = [$q]' "$T/state/triage/fix-thing.json" > "$T/hashless.json" && mv "$T/hashless.json" "$T/state/triage/fix-thing.json"
rm -f "$STUB_LOG".*; STUB_NOREC=0 plan
check "DS-1137 AC3: a ticket whose triage fails again is planned on the record it had, and the plan goes on" \
  '[ -f "$STUB_LOG.0" ] && [[ "$out" == *"[plan-batch] fix-thing  triaging it again failed"* ]] && [ "$(printf "%s\n" "$out" | grep -c "BATCH PLAN")" = 1 ] && [[ "$out" == *"$ASKQ"* ]] && [ "$(lc -c .unknowns)" = "$(jq -cn --arg q "$ASKQ" "[\$q]")" ]'
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n' > "$TFILE"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/state/triage/fix-thing.earlier.json" "$DESK_QUEUE" "$T/config-plan.md"

# DS-1137: a canvas snapshotted since the triage is not an input, so a kept record still drops its ask for one.
SNAPURL=https://claude.ai/design/p/snap-9
mkdir -p "$T/state/designs/fix-thing"; printf '{"url": "%s"}\n' "$SNAPURL" > "$T/state/designs/fix-thing/source.json"
printf '# fix-thing\n\nSource: the user\n\nFix the thing.\n\n## Design\nBuild it from %s\n' "$SNAPURL" > "$TFILE"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1)
jq '.unknowns = ["its boards are not snapshotted"]' "$T/state/triage/fix-thing.json" > "$T/asks.json" && mv "$T/asks.json" "$T/state/triage/fix-thing.json"
rm -f "$STUB_LOG".*
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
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

# DS-621: both passes run on the repo's subscription, at its limit too; with no subscriptions file, as the
# shell does. Login a is the default (~/.claude); b, signed in to b@example.com, has room.
mkdir -p "$T/home/.claude" "$T/home/.claude-logins/b"
printf '{"oauthAccount":{"emailAddress":"b@example.com"}}\n' > "$T/home/.claude-logins/b/.claude.json"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `a` | `~/.claude` | `default` |\n| `claude` | `b` | `~/.claude-logins/b` | `unused` |\n' > "$T/subs.md"
hold(){ printf '{"version":1,"tickets":{},"usage_hold":{"type":"five_hour","resets_at":null,"preflight":"X-1","paused":[]}}\n' > "$T/queue.json"; }
logins(){ tr '\n' ' ' < "$T/logins" | sed 's/ $//'; }
hold; rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/logins"
out=$(DESK_SUBSCRIPTIONS="$T/subs.md" DESK_SUBSCRIPTION=b@example.com STUB_LOGINS="$T/logins" STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-621 AC1 AC6: with the repo's subscription b, triage and its challenge both run on login b" \
  '[ $rc -eq 0 ] && [ "$(logins)" = "$T/home/.claude-logins/b $T/home/.claude-logins/b" ]'
hold; rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/logins"
out=$(DESK_SUBSCRIPTIONS="$T/subs.md" STUB_LOGINS="$T/logins" STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-621 AC5: following the default a at its limit, both run on a, the shell's own, not on b" '[ $rc -eq 0 ] && [ "$(logins)" = "unset unset" ]'
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/logins" "$T/queue.json"
out=$(STUB_LOGINS="$T/logins" STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-621 AC7: with no subscriptions file, both run as the shell does" '[ $rc -eq 0 ] && [ "$(logins)" = "unset unset" ]'
rm -f "$T/queue.json" "$T/logins" "$T/subs.md"; rm -rf "$T/home/.claude-logins"

# issue-1961: triage runs where new workers start. Login a is the default (~/.claude), b its fallback.
# AC3: a's newest reading is past the 95% switch share, so both passes run with b's config folder.
mkdir -p "$T/home/.claude-logins/b" "$T/usage"
printf '{"oauthAccount":{"emailAddress":"a@example.com"}}\n' > "$T/home/.claude.json"
printf '{"oauthAccount":{"emailAddress":"b@example.com"},"projects":{"%s":{"hasTrustDialogAccepted":true}}}\n' "$T/repo" > "$T/home/.claude-logins/b/.claude.json"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `a` | `~/.claude` | `default` |\n| `claude` | `b` | `~/.claude-logins/b` | `fallback` |\n' > "$T/subs.md"
sed 's/^## 4. Tracker$/## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Switch to the fallback login at % | `100` | `95` |\n\n## 4. Tracker/' "$T/config.md" > "$T/config-fb.md"
now=$(date +%s)
printf '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.2,"resetsAt":%s},"seven_day":{"utilization":0.99,"resetsAt":%s}}}}\n' $((now + 3600)) $((now + 86400)) > "$T/usage/probe.log"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/logins"
out=$(DESK_CONFIG="$T/config-fb.md" DESK_USAGE_DIR="$T/usage" DESK_SUBSCRIPTIONS="$T/subs.md" STUB_LOGINS="$T/logins" STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1961 AC3: with the default over its fallback share, triage and its challenge run with the fallback's config folder" \
  '[ $rc -eq 0 ] && [ "$(logins)" = "$T/home/.claude-logins/b $T/home/.claude-logins/b" ]'
# AC2: a triage on the default refused at the limit names a, and b, the login the fallback rule picks.
printf '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.2,"resetsAt":%s},"seven_day":{"utilization":0.5,"resetsAt":%s}}}}\n' $((now + 3600)) $((now + 86400)) > "$T/usage/probe.log"
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/logins"
out=$(DESK_CONFIG="$T/config-fb.md" DESK_USAGE_DIR="$T/usage" DESK_SUBSCRIPTIONS="$T/subs.md" STUB_LOGINS="$T/logins" STUB_LANE=A STUB_LIMIT=0 bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "issue-1961 AC2: a triage stopped at the limit names the login it ran on and the one the fallback rule picks" \
  '[ $rc -eq 3 ] && [ "$(logins)" = "unset" ] && grep -qF "USAGE LIMIT: fix-thing triage stopped at the weekly usage limit on login a; the fallback rule now picks fallback login b, as default login a is at the weekly usage limit until" <<< "$out"'
rm -f "$T/logins" "$T/subs.md" "$T/config-fb.md" "$T/home/.claude.json"; rm -rf "$T/home/.claude-logins" "$T/usage"

# DS-649 AC1: both passes ask for the 5-minute prompt cache.
rm -f "$STUB_LOG".* "$T/state/triage/fix-thing.json" "$T/cache"
out=$(FORCE_PROMPT_CACHING_5M='' STUB_CACHE="$T/cache" STUB_LANE=C bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-649 AC1: the first pass and the challenge each run with FORCE_PROMPT_CACHING_5M=1" \
  '[ $rc -eq 0 ] && [ "$(tr "\n" " " < "$T/cache")" = "1 1 " ]'
rm -f "$T/cache"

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
  hold) perl -e 'setpgrp(0, 0); sleep 90' & sleep 90 ;;
  big) printf '{"verdict":"pass","evidence":[],"confidence":1}'; head -c 1100000 /dev/zero | tr '\0' ' '; printf 'junk\n' ;;
  long) perl -e 'print "{\"verdict\":\"pass\",\"evidence\":[", join(",", map { "\"" . ("x" x 50000) . "\"" } 1..12), "],\"confidence\":0.5}\n"' ;;
  err) echo "checker broke" >&2; exit 3 ;;
  errflood) head -c 3000000 /dev/zero | tr '\0' 'e' >&2; exit 3 ;;
esac
EOF
chmod +x "$T/stub/semantic-checker"
# A §4 table of its own: a second "## 4." heading adds to §4, where desk-env reads the row.
sem_row(){ printf '\n## 4. Triage\n| Field | Value |\n|---|---|\n| Triage semantic checker | `%s` |\n' "${1:-semantic-checker}"; }
{ cat "$T/config.md"; sem_row; } > "$T/config-sem.md"
FT="$T/state/triage/fix-thing.json"
sem(){ rm -f "$STUB_LOG".* "$FT" "$T/checker".*; out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" STUB_CHECKER="$1" DESK_TRIAGE_CHECKER_TIMEOUT_S=2 STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?; }
req(){ jq -r "$2" "$T/checker.$1"; }

rm -f "$STUB_LOG".* "$FT"
out=$(STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175 AC1: with the checker row unset, triage completes on the code rules and logs that the semantic checks were skipped" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$out" == *"[semantic] fix-thing  checks skipped: config §4 Triage semantic checker is off"* ]] && [ "$(jq -r .semantic.checker "$FT")" = off ] && [ "$(jq -r .lane "$FT")" = A ]'
{ cat "$T/config.md"; sem_row off; } > "$T/config-semoff.md"
rm -f "$STUB_LOG".* "$FT" "$T/checker".*
out=$(DESK_CONFIG="$T/config-semoff.md" CHECKER_LOG="$T/checker" STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175 AC1: the row at off asks nothing and says so" \
  '[ $rc -eq 0 ] && [ ! -f "$T/checker.scope" ] && [[ "$out" == *"checks skipped"* ]] && [ "$(jq -r .semantic.checker "$FT")" = off ]'
# The same inputs once the row is on: the record is kept, but it was made with the checker off, so it is asked now.
rm -f "$STUB_LOG".* "$T/checker".*
out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" STUB_CHECKER=good STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175: a kept record made with the checker off is checked once the row is on" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [[ "$out" == *"inputs unchanged"* ]] && [ -f "$T/checker.scope" ] && [ "$(jq -r .semantic.checker "$FT")" = on ] && [ "$(jq -r .semantic.results[0].verdict "$FT")" = pass ]'

sem good
check "DS-1175 AC2: a configured checker gets one typed request per question kind: ticket, its text, the repo and the kind" \
  '[ $rc -eq 0 ] && [ "$(req scope .kind) $(req prior-art .kind)" = "scope prior-art" ] && [ "$(req scope .version)" = 1 ] && [ "$(req scope .ticket)" = fix-thing ] && [[ "$(req scope .text)" == *"Fix the thing."* ]] && [ "$(req scope .repo.base)" = origin/main ] && [ "$(req scope .repo.name)" = acme/widgets ] && [ "$(req scope .repo.root)" = "$(cd "$T/repo" && pwd -P)" ] && [[ "$(req prior-art .question)" == "Does the ticket repeat earlier work?"* ]]'
check "DS-1175 AC2: its typed reply is read into the record and handed to the model as advice" \
  '[ "$(jq -r "[.semantic.results[] | \"\(.kind)=\(.verdict)@\(.confidence)\"] | join(\" \")" "$FT")" = "scope=pass@0.9 prior-art=pass@0.9" ] && [ "$(jq -r ".semantic.results[0].evidence[0]" "$FT")" = "desk/bin/thing.sh:1 does the thing" ] && [[ "$out" == *"[semantic] fix-thing  scope: pass (confidence 0.9)"* ]] && tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "A semantic checker'"'"'s answers"'
# fix-thing's lint refusal is only recorded at shadow (the default), so the model triages it.
check "DS-1175 AC5: a disagreement with a rule that did not settle the ticket is logged as such, not as the rule winning" \
  '[ "$(jq -r ".semantic.disagreements | map(\"\(.kind):\(.rule):\(.settles)\") | join(\" \")" "$FT")" = "scope:refuse:false prior-art:refuse:false" ] && [[ "$out" == *"[semantic] fix-thing  scope: the checker says pass, which disagrees with rule refuse ("*"): the rule did not settle it, so the model triages it"* ]] && [[ "$out" != *"the code rule wins"* ]]'
# A kept record (inputs unchanged) asks nothing again and keeps the answers from its triage.
rm -f "$STUB_LOG".* "$T/checker".*
out=$(DESK_CONFIG="$T/config-sem.md" CHECKER_LOG="$T/checker" STUB_CHECKER=good STUB_LANE=A bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "DS-1175: a kept record asks the checker nothing and keeps its answers" \
  '[ $rc -eq 0 ] && [ ! -f "$STUB_LOG.0" ] && [ ! -f "$T/checker.scope" ] && [[ "$out" == *"the checker'"'"'s answers from its triage are kept"* ]] && [ "$(jq -r .semantic.results[0].verdict "$FT")" = pass ]'

sem bad
check "DS-1175 AC3: a reply off the reply schema is no verdict, and triage completes" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r "[.semantic.results[].verdict] | map(tostring) | join(\" \")" "$FT")" = "null null" ] && [[ "$out" == *"[semantic] fix-thing  scope: no verdict: the reply does not match the reply schema (verdict \"maybe\" is not one of pass, fail, unsure)"* ]] && ! tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "A semantic checker"'
sem big
check "DS-1175 AC3: a reply over 1 MiB is no verdict, though it starts with a valid reply" \
  '[ $rc -eq 0 ] && [ "$(jq -r "[.semantic.results[].verdict] | map(tostring) | join(\" \")" "$FT")" = "null null" ] && [[ "$out" == *"[semantic] fix-thing  scope: no verdict: the reply does not match the reply schema (it is over 1048576 bytes)"* ]]'
sem long
check "DS-1175: two valid replies of 600 KB each are kept whole in the record, and the prompt carries a bounded part of them" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r "[.semantic.results[].evidence | length] | join(\" \")" "$FT")" = "12 12" ] && [ "$(wc -c < "$STUB_LOG.0")" -lt 100000 ] && tr "\0" "\n" < "$STUB_LOG.0" | grep -qF "(4 more in the semantic record)"'

SECONDS=0
sem slow
check "DS-1175 AC4: a checker past its timeout is stopped, logged, and triage proceeds on the code rules" \
  '[ $rc -eq 0 ] && [ "$SECONDS" -lt 60 ] && [ -f "$STUB_LOG.0" ] && [ "$(jq -r .lane "$FT")" = A ] && [[ "$out" == *"[semantic] fix-thing  scope: the checker failed: it passed its timeout of 2s; triage proceeds on the code rules"* ]] && [ "$(jq -r ".semantic.failures | length" "$FT")" = 2 ]'
SECONDS=0
sem hold
check "DS-1175 AC4: a timed-out checker whose helper holds its pipes in a group of its own is still given up on" \
  '[ $rc -eq 0 ] && [ "$SECONDS" -lt 60 ] && [ "$(jq -r .lane "$FT")" = A ] && [[ "$out" == *"[semantic] fix-thing  scope: the checker failed: it passed its timeout of 2s; triage proceeds on the code rules"* ]]'
sem err
check "DS-1175 AC4: a checker that errors is logged with its error, and triage proceeds" \
  '[ $rc -eq 0 ] && [ -f "$STUB_LOG.0" ] && [[ "$out" == *"[semantic] fix-thing  prior-art: the checker failed: it exited 3: checker broke; triage proceeds on the code rules"* ]] && [ "$(jq -r .semantic.results[1].verdict "$FT")" = null ]'
sem errflood
check "DS-1175 AC4: a checker flooding stderr on one line has only that line's head quoted, and triage proceeds" \
  '[ $rc -eq 0 ] && [ "$(jq -r .lane "$FT")" = A ] && [[ "$out" == *"[semantic] fix-thing  scope: the checker failed: it exited 3: eeee"*"…; triage proceeds on the code rules"* ]] && [ "${#out}" -lt 100000 ] && [ "$(jq -r ".semantic.failures[0].why | length" "$FT")" -lt 1000 ]'

# AC5: lint-thing's lint finding is refused by rule at on, at an admission; a checker saying pass disagrees.
{ cat "$T/config.md"; sem_row; rules_row on; } > "$T/config-semon.md"
printf '# lint-thing\n\nSource: the user\n\n## Outcome\n\nWhich store it reads is TBD.\n' > "$T/state/tickets/lint-thing.md"
rm -f "$STUB_LOG".* "$LX" "$LXR" "$T/checker".*
out=$(DESK_TRIAGE_ADMISSION=1 DESK_TRIAGE_FILLS=1 DESK_CONFIG="$T/config-semon.md" CHECKER_LOG="$T/checker" STUB_CHECKER=good bash "$B/triage.sh" lint-thing 2>&1); rc=$?
check "DS-1175 AC5: a checker verdict disagreeing with a code rule is logged, and the rule settles the ticket" \
  '[ $rc -eq 4 ] && [ ! -f "$STUB_LOG.0" ] && [ "$(jq -r .verdict "$LXR")" = refuse ] && [ "$(jq -r ".semantic.disagreements | map(\"\(.kind):\(.checker)/\(.rule):\(.settles)\") | join(\" \")" "$LXR")" = "scope:pass/refuse:true prior-art:pass/refuse:true" ] && [[ "$out" == *"[semantic] lint-thing  scope: the checker says pass, which disagrees with rule refuse (lint (blocking): "*"): the code rule wins"* ]] && [[ "$out" == *"SETTLED BY RULE: lint-thing (refuse)"* ]]'
rm -f "$LX" "$LXR" "$T/checker".* "$T/state/tickets/lint-thing.md"

check "shellcheck: no flag parsed as a command (SC2215) in desk/bin" \
  '! command -v shellcheck >/dev/null || ! shellcheck -S warning -f gcc "$B"/*.sh 2>/dev/null | grep -q SC2215'

echo "triage: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
