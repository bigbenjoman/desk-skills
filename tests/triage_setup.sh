# shellcheck shell=bash
# Sourced by tests/test_triage.sh and tests/test_triage_inputs.sh: the setup they share. A scratch HOME
# and repo, a config.md with no tracker, the fix-thing ticket, a stub codex on PATH that records each
# call's argv and writes the record its prompt asks for, and the helpers that read those calls and
# records. Each suite that sources this gets its own scratch folder, removed when it exits.
# shellcheck disable=SC2034  # the variables and helpers here are read by the suite that sources this
set -u
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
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
  DESK_SKILLS_DIR="$T/skills" STUB_LOG="$T/argv" LC_STUB_LANE=A

# The coding route and its signed-in catalog are synthetic. A second login must never receive a call.
mkdir -p "$T/home/.codex"
printf '{"models":[{"slug":"gpt-6.1-sol","visibility":"list"}]}\n' > "$T/home/.codex/models_cache.json"
printf '{"auth_mode":"chatgpt","tokens":{"id_token":"x.eyJlbWFpbCI6ImNvZGV4QGV4YW1wbGUuY29tIn0.x"}}\n' > "$T/home/.codex/auth.json"
printf 'model = "gpt-6.1-sol"\n' > "$T/home/.codex/config.toml"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `codex` | `default` | `~/.codex` | `default` |\n\n## Coding\n\n| Coding default |\n|---|\n| `codex default` |\n' > "$T/subscriptions.md"
export DESK_SUBSCRIPTIONS="$T/subscriptions.md"

# Fake native adapter: the model returns its JSON in --output-last-message. Fixture controls use
# LC_ variables, which the worker's environment allow-list retains.
cat > "$T/stub/codex" <<'EOF'
#!/usr/bin/env bash
[ "$1" != login ] || { [ -f "${CODEX_HOME:-$HOME/.codex}/auth.json" ] && exit 0; exit 1; }
T="$(cd "$(dirname "$0")/.." && pwd)"
STUB_LOG="$T/argv"
DESK_STATE="$T/state"
DESK_QUEUE="$T/queue.json"
for var in ${!LC_STUB_@}; do export "${var#LC_}=${!var}"; done
[ "$1" != mcp ] || { echo '[]'; exit 0; }
# The probe of the read limits: its argv kept, then the probe itself run. This stub has no sandbox, so the
# denied files are left out of it, as if refused, unless STUB_SANDBOX is `leak`; `none` cannot run one.
if [ "$1" = sandbox ]; then
  printf '%s\0' "$@" > "$T/probe-argv"
  [ "${STUB_SANDBOX:-}" != none ] || { echo "error: profile not enforceable" >&2; exit 1; }
  while [ "$1" != -- ]; do shift; done; shift
  if [ "${STUB_SANDBOX:-}" = leak ]; then exec "$@"; else exec "${@:1:5}"; fi
fi
# What codex says it started on, which codex-exec.mjs checks before it lets the call run on.
printf 'model: %s\nprovider: openai\n' "${STUB_START_MODEL:-gpt-6.1-sol}" >&2
prompt="${@: -1}"
args=("$@")
last=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = --output-last-message ]; then last="$2"; break; fi
  shift
done
set -- "${args[@]}"
# Codex's native session evidence names the exact prompt, checkout, model and effort.
if [ -z "${STUB_NO_IDENTITY:-}" ]; then
  mkdir -p "$CODEX_HOME/sessions"
  node -e '
    const [file, prompt, model] = process.argv.slice(1);
    const events = [{type: "session_meta", payload: {id: require("path").basename(file, ".jsonl").slice(8), cwd: process.cwd()}},
      {type: "turn_context", payload: {model, effort: "medium"}},
      {type: "event_msg", payload: {type: "token_count", info: {total_token_usage: {input_tokens: 1200, cached_input_tokens: 200, output_tokens: 50}}}},
      {type: "response_item", payload: {type: "message", role: "user", content: [{text: prompt}]}}];
    require("fs").writeFileSync(file, events.map(e => JSON.stringify(e)).join("\n") + "\n");
  ' "$CODEX_HOME/sessions/rollout-$$.jsonl" "$prompt" "${STUB_RAN_MODEL:-gpt-6.1-sol}"
fi
# Semantic calls have separate argv files, so the two lane passes retain their original numbering.
if [[ "$prompt" == "Read-only semantic check."* ]]; then
  req="${prompt##*$'\n'}"
  kind=$(printf '%s' "$req" | jq -r .kind)
  printf '%s\0' "$@" > "$T/semantic-argv.$kind"
  printf '%s\n' "$CODEX_HOME" > "$T/semantic-login.$kind"
  printf '%s' "$req" | CHECKER_LOG="$T/checker" STUB_CHECKER="${STUB_CHECKER:-good}" "$T/stub/semantic-checker" > "$last"
  exit $?
fi
exec 1>&2
n=$(ls "$STUB_LOG".* 2>/dev/null | wc -l | tr -d ' ')
printf '%s\0' "$@" > "$STUB_LOG.$n"
[ -z "${STUB_LOGINS:-}" ] || printf '%s\n' "$CODEX_HOME" >> "$STUB_LOGINS"
# STUB_QUEUE is the queue another writer leaves while the call runs.
[ -z "${STUB_QUEUE:-}" ] || printf '%s\n' "$STUB_QUEUE" > "$DESK_QUEUE"
# Call STUB_LIMIT is refused at the weekly limit (its reset left out with STUB_NO_RESET); call STUB_NOREC
# writes nothing and talks, as any other failure would.
if [ "${STUB_LIMIT:-}" = "$n" ]; then
  [ -n "${STUB_NO_RESET:-}" ] || echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"seven_day","resetsAt":1800000000}}'
  echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"Claude AI usage limit reached"}'
  exit 1
fi
[ "${STUB_NATIVE_LIMIT:-}" != "$n" ] || { echo "You have hit your usage limit"; exit 1; }
[ "${STUB_NOREC:-}" = "$n" ] && { echo "STUB-STDOUT"; exit 1; }
# Call STUB_TIMEOUT writes nothing and ends as desk_timeout ends a call it cut off.
[ "${STUB_TIMEOUT:-}" = "$n" ] && exit 124
# Call STUB_REFUSED answers with the file it names, a recorded run the API refused.
[ "${STUB_REFUSED_AT:-}" = "$n" ] && { cat "$STUB_REFUSED"; exit 1; }
if [[ "$prompt" != "A first triage pass"* ]]; then
  # STUB_ANSWER is an answer the person saves while the pass runs.
  [ -z "${STUB_ANSWER:-}" ] || { mkdir -p "$DESK_STATE/briefings"; printf '%s' "$STUB_ANSWER" >> "$DESK_STATE/briefings/${STUB_TICKET:-fix-thing}.md"; }
  printf '{"ticket":"%s","lane":"%s","branch":"%s","change_kind":"%s"%s}' "${STUB_TICKET:-fix-thing}" "$STUB_LANE" "${STUB_BRANCH:-fix/fix-thing}" "${STUB_KIND-surface}" "${STUB_EXTRA:-}" > "$last"
else
  [ -n "${STUB_CHAL:-}" ] || STUB_CHAL=$(printf '{"verdict":"CONFIRM","lane":"%s","reason":"stub"}' "$STUB_LANE")
  printf '%s' "$STUB_CHAL" > "$last"
fi
echo "STUB-STDOUT"; echo "STUB-STDERR" >&2
[ "${STUB_FAIL_AFTER:-}" != "$n" ] || exit 1
if [ "${STUB_REPLACE_CATALOG:-}" = "$n" ]; then printf '{"models":[{"slug":"other"}]}' > "$CODEX_HOME/models_cache.json"; fi
exit 0
EOF
chmod +x "$T/stub/codex"
# A forbidden provider would leave a marker even if the caller ignores its failure.
printf '#!/usr/bin/env bash\ntouch "%s/claude-called"\nexit 1\n' "$T" > "$T/stub/claude"
chmod +x "$T/stub/claude"
export PATH="$T/stub:$PATH"
# has <call n> <flag> [<value>]: the flag is in that call's argv, followed by the value when one is given.
has(){ [ -f "$STUB_LOG.$1" ] && node -e '
  const a = require("fs").readFileSync(process.argv[1], "utf8").split("\0").slice(0, -1);
  const [flag, val] = process.argv.slice(2);
  process.exit(a.some((x, i) => x === flag && (val === undefined || a[i + 1] === val)) ? 0 : 1);' "$STUB_LOG.$1" "${@:2}"; }

flags_ok(){ local n="$1"
  has "$n" exec && ! has "$n" --sandbox && has "$n" -c 'default_permissions="desk-triage"' && has "$n" -m gpt-6.1-sol \
    && has "$n" -c 'model_reasoning_effort="medium"' && has "$n" -c 'approval_policy="never"' \
    && has "$n" -c 'model_provider="openai"' && has "$n" -c 'web_search="disabled"' && has "$n" --no-subagents \
    && has "$n" --disable multi_agent_v2 && has "$n" --disable multi_agent && has "$n" --disable plugins \
    && has "$n" --output-last-message; }
# limits_of <argv file>: the permission profile in that codex call's arguments, as TOML.
limits_of(){ tr '\0' '\n' < "$1" | grep '^permissions\.desk-triage='; }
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
  const prompt = argv[argv.length - 2] || '';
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

# lc <jq args>: reads fix-thing's triage record. P0 and P1 print the first pass's and the challenge's argv,
# one per line, so a check can grep their prompts.
lc(){ jq -r "$@" "$T/state/triage/fix-thing.json"; }
P0(){ tr "\0" "\n" < "$STUB_LOG.0"; }
P1(){ tr "\0" "\n" < "$STUB_LOG.1"; }
# rules_row <mode>: a config §3b with "Triage rules first" (DS-1136) set to that mode, to add to a config.
rules_row(){ printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Triage rules first | `shadow` | `%s` |\n' "$1"; }

cd "$T/repo" || exit 1
