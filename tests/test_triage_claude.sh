#!/usr/bin/env bash
# suite: triage on a Claude coding login (DS-1941)
# layer: L2
# budget: 250 DS-2062 (106 and 112 CPU s on two CI runs, 2026-12-27, before the admission-model lever's eight triage runs; 209 locally with them, x 1.2)
# covers: desk/bin/admission-model.mjs desk/bin/triage-checker.mjs desk/bin/triage-claude.mjs desk/bin/triage-hold.mjs desk/bin/triage-tool-check.mjs desk/bin/triage-route.mjs desk/bin/triage.sh desk/bin/intake.mjs desk/bin/needs-you-logins.mjs desk/bin/worker-settings.mjs
# The real triage.sh, route and admission with a stub claude on PATH: which login, model and read limits
# each call gets, a usage limit, and a route that cannot run triage as one needs-you item for the repo.
# Scratch HOME, repo and logins only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034,SC2016
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=triage_setup.sh
. "$S/triage_setup.sh"
export DESK_REPO_OVERRIDE=acme/widgets

# Codex must not be called: a run of it leaves a marker. The setup's own stub is kept for the lever that asks it.
mv "$T/stub/codex" "$T/stub/codex-base"
printf '#!/usr/bin/env bash\ntouch "%s/codex-called"\nexit 1\n' "$T" > "$T/stub/codex"
# The stub claude signs in as its folder's name, keeps each call's argv, settings and login, and answers in
# stream-json with the JSON its prompt asks for, in a code fence.
cat > "$T/stub/claude" <<'STUB'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
me="$(basename "${CLAUDE_CONFIG_DIR:-default}")"
if [ "$1" = auth ]; then
  [ ! -f "$T/signed-out" ] || { echo '{"loggedIn":false}'; exit 1; }
  printf '{"loggedIn":true,"email":"%s@example.com"}\n' "$me"; exit 0
fi
n=$(ls "$T/argv".* 2>/dev/null | wc -l | tr -d ' ')
printf '%s\0' "$@" > "$T/argv.$n"
prev=''; prompt=''
for a in "$@"; do
  [ "$prev" != --settings ] || cp "$a" "$T/settings.$n.json"
  [ "$prev" != -p ] || prompt="$a"
  prev="$a"
done
printf '%s\n' "${CLAUDE_CODE_DISABLE_ATTACHMENTS:-unset} $(jq -r '.env.CLAUDE_CODE_DISABLE_ATTACHMENTS // "unset"' "$T/settings.$n.json")" > "$T/attach.$n"
printf '%s %s %s\n' "$GIT_CONFIG_GLOBAL" "$GIT_CONFIG_NOSYSTEM" "$GIT_CONFIG_VALUE_0" > "$T/gitenv"
printf '%s %s %s\n' "$me" "${FORCE_PROMPT_CACHING_5M:-unset}" "${ANTHROPIC_API_KEY:-nokey}" >> "$T/logins"
printf '{"type":"system","subtype":"init","session_id":"s-%s","model":"%s"}\n' "$n" "${STUB_MODEL:-claude-opus-5-6}"
case "${STUB_CLAUDE:-}" in
  limit)
    printf '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"seven_day","resetsAt":%s}}\n' "$STUB_RESET"
    echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"usage limit reached","session_id":"s"}'; exit 1 ;;
  refused) echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":401,"result":"Invalid API key","session_id":"s"}'; exit 1 ;;
  hang) sleep 60 ;;
esac
case "$prompt" in
  'Read-only semantic check.'*) answer='{"verdict":"pass","evidence":["a.js:1"],"confidence":0.9}' ;;
  'A first triage pass'*) answer='{"verdict":"CONFIRM","lane":"C","reason":"stub"}' ;;
  *) key="$(sed -n 's/^  "ticket": "\(.*\)",$/\1/p' <<< "$prompt" | head -1)"
     answer="$(printf '{"ticket":"%s","lane":"%s","branch":"fix/%s","change_kind":"surface"}' "$key" "${LC_STUB_LANE:-A}" "$key")" ;;
esac
jq -cn --arg r "Here it is:
\`\`\`json
$answer
\`\`\`" --arg s "s-$n" '{type:"result",subtype:"success",is_error:false,result:$r,session_id:$s,total_cost_usd:0.12,
  modelUsage:{"claude-opus-5-6":{inputTokens:10,outputTokens:5,cacheReadInputTokens:0,cacheCreationInputTokens:0}}}'
STUB
chmod +x "$T/stub/codex" "$T/stub/claude"

mkdir -p "$T/home/.claude-logins/work" "$T/home/.claude-logins/other"
for l in work other; do printf '{"oauthAccount":{"emailAddress":"%s@example.com"}}\n' "$l" > "$T/home/.claude-logins/$l/.claude.json"; done
cat > "$T/claude.md" <<'SUBS'
| Tool | Name | Folder | Rule |
|---|---|---|---|
| `claude` | `work` | `~/.claude-logins/work` | `default` |
| `claude` | `other` | `~/.claude-logins/other` | `standby` |
| `codex` | `default` | `~/.codex` | `default` |
SUBS
export DESK_SUBSCRIPTIONS="$T/claude.md"
FT="$T/state/triage/fix-thing.json"; HOLD="$T/state/coding-route-hold.json"
fresh(){ rm -f "$STUB_LOG".* "$T/attach".* "$T/logins" "$T/settings".* "$T/codex-called"; }
run(){ fresh; out=$(bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?; }
calls(){ ls "$STUB_LOG".* 2>/dev/null | wc -l | tr -d ' '; }

# AC1: the subscription's own login and model, both passes.
export LC_STUB_LANE=C
fresh; out=$(CLAUDE_CONFIG_DIR="$T/home/.claude-logins/other" ANTHROPIC_API_KEY=k bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "AC1: the coding default's Claude login triages, both passes on that login alone, with no key and no Codex call" \
  '[ $rc -eq 0 ] && [ "$(cat "$T/logins")" = "$(printf "work 1 nokey\nwork 1 nokey")" ] && [ ! -f "$T/codex-called" ]'
check "AC1: the record holds the answer, the lane check and the route it ran on" \
  '[ "$(lc .lane)" = C ] && [ "$(lc .lane_challenge.verdict)" = CONFIRM ] && [ "$(lc -c "[.triage_route.runner, .triage_route.name, .triage_route.model]")" = "[\"claude\",\"work\",\"opus\"]" ]'
claude_flags(){ has "$1" --setting-sources "" && has "$1" --strict-mcp-config && has "$1" --tools Bash,Read && has "$1" --model opus \
  && has "$1" --permission-mode dontAsk && has "$1" --max-budget-usd "$2" && has "$1" --output-format stream-json && ! has "$1" --allowedTools; }
check "AC1: each pass has the read-only flags, its budget and the model family, never a version" 'claude_flags 0 3 && claude_flags 1 2'
check "AC1: no tool is allowed by rule, one hook decides each call, and the refusals behind it stay" \
  'jq -e "(.permissions.allow == []) and (.hooks.PreToolUse | length == 1) and (.permissions.deny | index(\"Bash(git commit:*)\")) and (.permissions.deny | any(test(\"^Read.*[.]env\")))" "$T/settings.0.json" > /dev/null && jq -e ".model == \"opus\"" "$T/settings.1.json" > /dev/null'
check "AC1: git reads no config but the checkout's in the call" '[ "$(cat "$T/gitenv")" = "/dev/null 1 false" ]'
check "AC1: the run is counted with its two sessions" '[ "$(tail -n1 "$T/state/triage/runs.jsonl" | jq -c "[.calls, .sessions]")" = "[2,[\"s-0\",\"s-1\"]]" ]'
fresh; out=$(bash "$B/triage.sh" fix-thing 2>&1); rc=$?
check "AC1: unchanged inputs on the same login keep the record with no call" '[ $rc -eq 0 ] && [ "$(calls)" = 0 ] && [[ "$out" == *"record kept"* ]]'

{ cat "$T/claude.md"; printf '\n## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| `acme__widgets` | `claude other` | `codex default` |\n'; } > "$T/pinned.md"
DESK_SUBSCRIPTIONS="$T/pinned.md" run
check "AC1: a repo pinned to another Claude login triages on that one" '[ $rc -eq 0 ] && [ "$(sort -u "$T/logins" | cut -d" " -f1)" = other ] && [ "$(lc .triage_route.name)" = other ]'

export LC_STUB_LANE=A
{ cat "$T/config.md"; printf '\n## 4. Triage\n| Field | Value |\n|---|---|\n| Triage semantic checker | `on` |\n'; } > "$T/config-sem.md"
DESK_CONFIG="$T/config-sem.md" run
check "AC1: the semantic checks run on the same login, under their own budget" \
  '[ $rc -eq 0 ] && [ "$(calls)" = 3 ] && claude_flags 0 1 && [ "$(lc -c "[.semantic.results[].verdict]")" = "[\"pass\",\"pass\"]" ] && [ "$(lc .model_calls)" = 3 ]'

# Ticket text names no file to the CLI: its own attachments are off, and no @ in the prompt has a name after it.
cp "$T/state/tickets/fix-thing.md" "$T/fix-thing.kept"; printf '\nSee @src/a.js, (@"src/a.js") and @~/x.\n' >> "$T/state/tickets/fix-thing.md"
DESK_CONFIG="$T/config-sem.md" run
check "every call, the semantic checks' too, has the CLI's file attachments off" '[ "$(calls)" = 3 ] && [ "$(cat "$T/attach".* | sort -u)" = "1 1" ]'
prompts(){ node -e 'const fs = require("fs"); for (const f of process.argv.slice(1)) { const a = fs.readFileSync(f, "utf8").split("\0"); console.log(JSON.stringify(a[a.indexOf("-p") + 1])); }' "$STUB_LOG".*; }
check "no @ in a prompt has a name after it, and the text is otherwise whole" 'prompts | grep -q "@ src/a.js" && ! prompts | grep -qE "@[^ ]"'
mv "$T/fix-thing.kept" "$T/state/tickets/fix-thing.md"

# A usage limit on that login is exit 3, never a failed triage, and never another login.
RESET=$(( $(date +%s) + 7200 )); cp "$FT" "$T/kept.json"
STUB_CLAUDE=limit STUB_RESET=$RESET run
check "AC1: a usage limit exits 3 naming the login and its reset, keeps the earlier record aside and tries no other login" \
  '[ $rc -eq 3 ] && [[ "$out" == *"USAGE LIMIT: fix-thing triage stopped at the weekly usage limit on login work, which resets at "* ]] && [ "$(cut -d" " -f1 "$T/logins")" = work ] && [ ! -f "$FT" ] && cmp -s "$T/state/triage/fix-thing.earlier.json" "$T/kept.json"'
check "AC1: and the log ends in the limit, for desk-q" 'grep -q "\"desk_triage_limit\",\"resets_at\":$RESET" "$TLOG" && tail -n1 "$TLOG" | grep -q "\"outcome\":\"limit\""'
STUB_CLAUDE=refused run
check "a login the API refuses fails naming the sign-in, not a limit" '[ $rc -eq 1 ] && [[ "$out" == *"That is the login, not a usage limit"* ]]'
out=$(cd "$T/repo" && STUB_CLAUDE=hang node "$B/triage-route.mjs" call "$(node "$B/triage-route.mjs" resolve)" 1 'Triage ticket x' 2>&1); rc=$?
check "a call past its timeout is ended and said as one" '[ $rc -eq 1 ] && [[ "$out" == *"claude timed out after 1s"* ]]'

# No worker runs on Fable: the row is refused before a call, and a call that reports it is ended.
models(){ { cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Worker models | `default` | `%s` |\n' "$1"; } > "$T/config-models.md"; }
models 'standard=opus high=fable'
DESK_CONFIG="$T/config-models.md" run
check "a Fable worker model is never taken for triage: no call, and the row is named" '[ $rc -eq 1 ] && [ "$(calls)" = 0 ] && grep -q "Worker models" "$HOLD"'
models 'standard=sonnet high=claude-opus-4-1'
DESK_CONFIG="$T/config-models.md" run
check "a pinned old version runs as its family's newest" '[ $rc -eq 0 ] && has 0 --model opus && [ "$(lc .triage_route.model)" = opus ] && [ ! -f "$HOLD" ]'
STUB_MODEL=claude-fable-5-1 run
check "a call that reports Fable is refused, whatever it answers" '[ $rc -eq 1 ] && [ ! -f "$FT" ] && [[ "$out" == *"unapproved model"* ]]'

# AC3: a route that cannot run triage is one needs-you item, however many tickets are refused.
items(){ node --input-type=module -e '
  const { triageRouteItems } = await import(process.argv[1]);
  const [state] = process.argv.slice(2);
  const b = (slug, batch, stateDir) => ({ slug, batch, stateDir, q: {} });
  console.log(JSON.stringify(triageRouteItems([b("acme__widgets", "b1", `${state}/batches/b1`), b("acme__widgets", null, state), b("acme__other", null, `${state}-other`)]).map((i) => ({ key: i.t.key, slug: i.r.slug, need: i.item.need, since: i.item.since }))));
' "$B/needs-you-logins.mjs" "$T/state"; }
for k in one-thing two-thing; do printf '# %s\n\nSource: the user\n\nFix it.\n' "$k" > "$T/state/tickets/$k.md"; done
admit(){ fresh; out=$(cd "$T/repo" && node "$B/intake.mjs" admit one-thing two-thing --by ben --json 2>&1); rc=$?; res=$(grep '^{' <<< "$out" | tail -1); }
touch "$T/signed-out"; admit
check "AC3: two tickets on a signed-out login are refused in one line that names the route, with no model call" \
  '[ "$(calls)" = 0 ] && [ "$(jq -r ".lines[]" <<< "$res" | grep -c "triage cannot run")" = 1 ] && jq -r ".lines[]" <<< "$res" | grep -q "^not admitted one-thing two-thing: triage cannot run on this repo.s coding subscription, Claude work: it is signed out: needs-you names the setting"'
check "AC3: neither ticket is blamed: both are to try again" '[ "$(jq -c "[(.failed | sort), .untriaged]" <<< "$res")" = "[[\"one-thing\",\"two-thing\"],[]]" ]'
i=$(items); out="$i"
check "AC3: needs-you lists one item for the repo, naming the route, the sign-in and the setting" \
  '[ "$(jq -c "[.[] | [.key, .slug]]" <<< "$i")" = "[[\"triage-route:repo\",\"acme__widgets\"]]" ] && jq -r ".[0].need" <<< "$i" | grep -q "Claude work: it is signed out.*Sign it in, in a terminal: .*desk-env subscription default coding"'
admit; again=$(items); out="$again"
check "AC3: refused again, it is the same item" '[ "$i" = "$again" ]'
rm "$T/signed-out"; admit; i=$(items)
check "AC1 AC3: signed in again, both tickets are triaged on that login and the item is gone" \
  '[ "$(calls)" = 2 ] && [ -f "$T/state/triage/one-thing.json" ] && [ -f "$T/state/triage/two-thing.json" ] && [ "$i" = "[]" ] && [ ! -f "$T/codex-called" ]'
DESK_SUBSCRIPTION=other@example.com run
check "an override in the caller's environment is refused and is no item of the repo's" '[ $rc -eq 1 ] && [ "$(calls)" = 0 ] && [ ! -f "$HOLD" ]'
sed 's/| `standby` |$/| `off` |/' "$T/pinned.md" > "$T/off.md"
DESK_SUBSCRIPTIONS="$T/off.md" run
check "AC3: a pin to a login set off runs on no other login, and names the repo's pin as the setting" \
  '[ $rc -eq 1 ] && [ "$(calls)" = 0 ] && jq -r .route "$HOLD" | grep -qx "Claude other" && jq -r .fix "$HOLD" | grep -q "coding pin in .*desk-env subscription set <repo> coding"'

# A route that resolves but cannot run the call is the same: one line, one item, and no ticket blamed.
for k in three-thing four-thing; do printf '# %s\n\nSource: the user\n\nFix it.\n\n## Acceptance criteria\n- AC1: Given x, when y, then z\n\n## Design\nNo UI.\n\n## Out of scope\nNothing.\n\n## Verification\nThe suite.\n' "$k" > "$T/state/tickets/$k.md"; done
admit2(){ fresh; out=$(cd "$T/repo" && node "$B/intake.mjs" admit three-thing four-thing --by ben --json 2>&1); rc=$?; res=$(grep '^{' <<< "$out" | tail -1); }
one_hold(){ [ "$(jq -r ".lines[]" <<< "$res" | grep -c "triage cannot run")" = 1 ] && [ "$(jq -c "[(.failed | sort), .untriaged]" <<< "$res")" = '[["four-thing","three-thing"],[]]' ] && ! grep -q '"handed"' "$T/state/intake.json" 2>/dev/null \
  && [ "$(items | jq -c "[.[].key]")" = '["triage-route:repo"]' ] && items | jq -r ".[0].need" | grep -q "$1"; }
rm -f "$HOLD"
for i in 1 2 3; do STUB_CLAUDE=refused admit2; done
check "AC3: a login refused at the call is one line and one item for two tickets, naming the sign-in, neither handed on after three tries" 'one_hold "HTTP 401.*Sign it in, in a terminal"'
i=$(items); (cd "$T/repo" && node "$B/triage-route.mjs" resolve > /dev/null)
check "AC3: the route resolving again does not drop it, as no call has worked" '[ "$(items)" = "$i" ]'
STUB_CLAUDE=limit STUB_RESET=$RESET run
check "AC3: nor does a usage limit" '[ $rc -eq 3 ] && [ "$(items)" = "$i" ]'
admit2
check "AC3: the next good call admits both and the item is gone" '[ "$(jq -c ".admitted | sort" <<< "$res")" = "[\"four-thing\",\"three-thing\"]" ] && [ "$(items)" = "[]" ]'
STUB_CLAUDE=refused DESK_CONFIG="$T/config-sem.md" run
check "AC3: a login refused at a semantic check is the same item, its reason in the failure" '[ $rc -eq 1 ] && [[ "$out" == *"semantic checks did not finish"*"triage route: the Claude API refused the login with HTTP 401"* ]] && [ "$(items | jq length)" = 1 ]'
DESK_SUBSCRIPTIONS="$T/pinned.md" bash -c "cd '$T/repo' && node '$B/triage-route.mjs' resolve" > /dev/null
check "AC3: a route that now names another login drops it" '[ "$(items)" = "[]" ]'
out=$(cd "$T/repo" && STUB_CLAUDE=hang node "$B/triage-route.mjs" call "$(node "$B/triage-route.mjs" resolve)" 1 'Triage ticket x' 2>&1)
check "AC3: a call that timed out is no fault of the route's" '[[ "$out" == *"timed out"* ]] && [ ! -f "$HOLD" ]'
R="$(cd "$T/repo" && node "$B/triage-route.mjs" resolve)"; NODE="$(command -v node)"
out=$(cd "$T/repo" && PATH=/usr/bin:/bin "$NODE" "$B/triage-route.mjs" call "$R" 20 'Triage ticket x' 2>&1)
check "AC3: a claude that is not there is the route's" '[[ "$out" == *"could not run claude"* ]] && [ "$(items | jq length)" = 1 ]'
# Without its tool check triage asks the model nothing.
rm -f "$HOLD"; mkdir -p "$T/broken/desk"; cp -R "$SRC/desk/bin" "$T/broken/desk/bin"; ln -s "$SRC/desk/templates" "$T/broken/desk/templates"; ln -s "$SRC/skills" "$T/broken/skills"; BB="$T/broken/desk/bin"
for how in missing broken open; do
  case "$how" in missing) rm "$BB/triage-tool-check.mjs" ;; broken) echo 'throw new Error("x");' > "$BB/triage-tool-check.mjs" ;; open) echo 'process.exit(0);' > "$BB/triage-tool-check.mjs" ;; esac
  fresh
  out=$(cd "$T/repo" && node "$BB/triage-route.mjs" call "$R" 20 'Triage ticket x' 2>&1); rc=$?
  check "a tool check that is $how holds triage before any call, and the item says so" '[ $rc -eq 1 ] && [ "$(calls)" = 0 ] && [[ "$out" == *"triage is held: the check on what it may read does not hold"* ]] && items | jq -r ".[0].need" | grep -q "triage-tool-check.mjs"'
done
rm -f "$HOLD"

# The admission-model lever asks Codex the two semantic checks, on the reviews login and the Codex
# review row's finder model, beside Claude (paired) or in its place (codex).
SEMLOG="$HOME/.desk-autopilot/acme__widgets"; PAIRS="$SEMLOG/admission-pairs.jsonl"; mkdir -p "$SEMLOG" "$HOME/.codex-rev"
cp "$HOME/.codex/auth.json" "$HOME/.codex/config.toml" "$HOME/.codex-rev/"
printf '{"models":[{"slug":"gpt-6.1-sol","visibility":"list"},{"slug":"gpt-6.2-astra","visibility":"list"}]}\n' > "$HOME/.codex-rev/models_cache.json"
{ cat "$T/claude.md"; printf '| `codex` | `rev` | `~/.codex-rev` | `standby` |\n\n## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| `acme__widgets` | `claude work` | `codex rev` |\n'; } > "$T/lever-subs.md"
lever_config(){ { grep -v '^| `autopilot-workers`' "$T/config.md"; printf '| Triage semantic checker | `on` |\n\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `autopilot-workers` | x | `yes` | `yes` |\n| `codex-review` | x | `yes` | `%s` |\n\n## 3b. Cost\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n| Codex review | `none` | `finder=gpt-6.2-astra:medium` |\n' "$1"; } > "$T/config-lever.md"; }
set_lever(){ printf '{"v":1,"id":"o1","repo":"acme__widgets","at":"2026-12-01T00:00:00.000Z","kind":"override","lever":"admission-model","actor":"ben","reason_code":"ben_override","reason":"x","from":"off","to":"overridden","value":"%s"}\n' "$1" > "$SEMLOG/levers.jsonl"; rm -f "$PAIRS"; [ "$1" != codex ] || cp "$T/proven.jsonl" "$PAIRS"; }
# The 40 agreeing pairs of each check that codex needs.
node --input-type=module -e '
  const { KINDS, promptId } = await import(process.argv[1]);
  for (const kind of KINDS) for (let i = 0; i < 40; i++) console.log(JSON.stringify({ type: "pair", id: `${kind}-${i}`, at: "2026-12-01T00:00:00.000Z", ticket: `W-${i}`, kind,
    prompt: promptId(kind), configured: { model: "claude-opus-5-6", verdict: "pass" }, codex: { model: "gpt-6.2-astra", effort: "medium", verdict: "pass" } }));' "$B/semantic-question.mjs" > "$T/proven.jsonl"
cat > "$T/stub/semantic-checker" <<'CHECKER'
#!/usr/bin/env bash
cat > /dev/null
case "$STUB_CHECKER" in
  good) printf '{"verdict":"unsure","evidence":["b.js:2"],"confidence":0.7}' ;;
  bad) printf 'not json' ;;
  limit) echo 'You have hit your usage limit' >&2; exit 1 ;;
  hang) sleep 60 ;;
esac
CHECKER
cat > "$T/stub/codex" <<'CODEX'
#!/usr/bin/env bash
case "${*: -1}" in --help|--version) exit 0 ;; esac
exec "$(dirname "$0")/codex-base" "$@"
CODEX
chmod +x "$T/stub/semantic-checker" "$T/stub/codex"
lrun(){ fresh; rm -f "$T/semantic-argv".* "$T/semantic-login".* "$T/probe-argv"; out=$(DESK_SUBSCRIPTIONS="$T/lever-subs.md" DESK_CONFIG="$T/config-lever.md" LC_STUB_CHECKER="$1" \
  LC_STUB_START_MODEL=gpt-6.2-astra LC_STUB_RAN_MODEL=gpt-6.2-astra DESK_TRIAGE_CHECKER_TIMEOUT_S="${2:-60}" bash "$B/triage.sh" --force fix-thing 2>&1); rc=$?; }
claude_asked(){ prompts | grep -c "Read-only semantic check"; }
codex_asked(){ ls "$T/semantic-argv".* 2>/dev/null | wc -l | tr -d ' '; }
pairs(){ jq -sc "$1" "$PAIRS"; }

lever_config yes; rm -f "$SEMLOG/levers.jsonl"; lrun good
check "DS-2062 AC7: at its default the lever adds no Codex call" '[ $rc -eq 0 ] && [ "$(codex_asked)" = 0 ] && [ "$(claude_asked)" = 2 ] && [ ! -f "$PAIRS" ]'
set_lever paired; lrun good
check "DS-2062 AC1: at paired both models answer and Claude's answer is used" \
  '[ $rc -eq 0 ] && [ "$(codex_asked)" = 2 ] && [ "$(claude_asked)" = 2 ] && [ "$(lc -c "[.semantic.results[] | [.verdict, .codex.verdict]]")" = "[[\"pass\",\"unsure\"],[\"pass\",\"unsure\"]]" ] && [ "$(lc .model_calls)" = 5 ]'
check "DS-2062 AC1: each pair is recorded with both models, logins and costs" \
  '[ "$(pairs "[.[] | [.kind, .configured.model, .configured.login, .configured.usd, .codex.model, .codex.login, .codex.usd]]")" = "[[\"scope\",\"claude-opus-5-6\",\"work\",0.12,\"gpt-6.2-astra\",\"rev\",0.01008],[\"prior-art\",\"claude-opus-5-6\",\"work\",0.12,\"gpt-6.2-astra\",\"rev\",0.01008]]" ]'
check "DS-2062 AC2: the added check runs on the reviews login and the named model, under triage's read limits" \
  '[ "$(cat "$T/semantic-login".* | sort -u | sed "s|.*/||")" = .codex-rev ] && tr "\0" "\n" < "$T/semantic-argv.scope" | grep -qx "gpt-6.2-astra" && limits_of "$T/semantic-argv.scope" | grep -q "codex-rev\"=\"deny\"" && [ -f "$T/probe-argv" ]'
for how in bad limit hang; do
  set_lever codex; lrun "$how" "$([ "$how" = hang ] && echo 8 || echo 60)"
  case "$how" in bad) why='it is not JSON' ;; limit) why='usage limit' ;; hang) why='timed out after 8s' ;; esac
  check "DS-2062 AC6: at codex a Codex reply that is $how falls to Claude, the record says why, and the route is not held" \
    '[ $rc -eq 0 ] && [ "$(codex_asked)" = 2 ] && [ "$(claude_asked)" = 2 ] && [ "$(lc ".semantic.results[0].by.model")" = claude-opus-5-6 ] && lc ".semantic.results[0].fallback" | grep -q "$why" && [ ! -f "$HOLD" ]'
done
LC_STUB_SANDBOX=leak lrun good
check "DS-2062 AC6: a read limit that does not hold asks Codex nothing and falls to Claude" \
  '[ $rc -eq 0 ] && [ "$(codex_asked)" = 0 ] && [ "$(claude_asked)" = 2 ] && lc ".semantic.results[0].fallback" | grep -q "did not stop a read"'
lrun good
check "DS-2062 AC5: at codex a valid Codex answer is used and Claude is not asked the checks" \
  '[ $rc -eq 0 ] && [ "$(codex_asked)" = 2 ] && [ "$(claude_asked)" = 0 ] && [ "$(lc -c "[.semantic.results[] | [.verdict, .by.login]]")" = "[[\"unsure\",\"rev\"],[\"unsure\",\"rev\"]]" ]'
check "DS-2062 AC4: each answer Codex gave alone is recorded, so a blocker it missed can be ruled on" \
  '[ "$(pairs "[.[80:][] | [.ticket, .kind, .configured.verdict, .codex.verdict, .codex.model]]")" = "[[\"fix-thing\",\"scope\",null,\"unsure\",\"gpt-6.2-astra\"],[\"fix-thing\",\"prior-art\",null,\"unsure\",\"gpt-6.2-astra\"]]" ]'
lever_config no; lrun good
check "DS-2062 AC7: with codex-review not at yes no Codex call is made, and the log says why" '[ $rc -eq 0 ] && [ "$(codex_asked)" = 0 ] && [ "$(claude_asked)" = 2 ] && [[ "$out" == *"no added Codex check: "*"codex-review is no"* ]]'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
