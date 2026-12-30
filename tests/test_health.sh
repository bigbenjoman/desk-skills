#!/usr/bin/env bash
# suite: health (the watchdog holds spawns while a sign-in or free disk fails)
# layer: L3
# budget: 450 DS-1858 (371 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs runs health.mjs's checks before it spawns (cases that read only what the checks say run
# health() alone, hj below): fake gh, desk-jira, claude and codex on PATH, a
# fake saved GitHub login for the browser profile and a fake free-disk figure. All passing spawns as
# usual; a failing required check holds new spawns, leaves running workers alone, names the check and
# its fix, and pushes it; the real supervisor notifies once per newly failing check; a recovery says
# so; codex and the browser profile are not required where §3 says no; results are reused for 15
# minutes; a check that does not answer in time fails "timed out" and is retried; a remote check is
# told only once it fails two runs in a row; every remote check unreachable together is the network,
# with no sign-in fix. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-health.XXXXXX")" && pwd -P)"
trap 'rm -rf "$T"' EXIT
# Run directly on WSL, PATH still holds the real automount root's directories: drop them (DS-1520).
# shellcheck source=lib/automount_path.sh
. "$S/lib/automount_path.sh"; drop_automount_path "$SRC/desk/bin/wsl-tools.mjs"
mkdir -p "$T/home" "$T/state/logs" "$T/desk/bin" "$T/stub" "$T/wt"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  CLAUDE_CODE_SESSION_ID AUTOPILOT_DRY_RUN AUTOPILOT_RERUN AUTOPILOT_PORT_FLOOR DESK_UPLOAD_APPROVED AUTOPILOT_BATCH_BUDGET_USD \
  AUTOPILOT_HEALTH_CHECKS DESK_HEALTH_TIMEOUT_MS AUTOPILOT_USER_APPROVED AUTOPILOT_BASE_PUSH_APPROVED DESK_PG_CONTAINER DESK_AUTOPILOT_WORKER \
  CLAUDE_CONFIG_DIR ANTHROPIC_API_KEY OPENAI_API_KEY CODEX_HOME
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
# config <codex-review> <pr-images>; $DBROW, when set, is §4 Local database, with a per-ticket database made in it;
# $SUBROW, when set, is §3b Subscription
config(){
  local perm="" rows=""
  if [ -n "${DBROW:-}" ]; then
    perm="| \`db-per-ticket\` | A database per ticket | \`yes\` | \`yes\` |"
    rows="| Local database | \`$DBROW\` |
| Database URL variable | \`DATABASE_URL\` |"
  fi
  # $EXTRA, when set, is more §4 rows.
  [ -n "${EXTRA:-}" ] && rows="${rows:+$rows
}$EXTRA"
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
| Worktrees directory | \`$T/wt\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
| \`codex-review\` | Send diffs to codex | \`yes\` | \`$1\` |
| \`pr-images\` | Upload PR screenshots | \`yes\` | \`$2\` |
$perm

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Free disk floor (GB) | \`20\` | \`20\` |
${SUBROW:+| Subscription | \`default\` | \`$SUBROW\` |}

## 4. Tracker
| Field | Value |
|---|---|
| Tracker | \`jira\` |
$rows
EOF
}
config yes yes

# shellcheck source=link_bin.sh
. "$S/link_bin.sh"; link_bin "$B" "$T/desk/bin"
# Setup answers per $T/mode.setup: ok, pgdown (Postgres not answering), other (any other failure), lock
# (git cannot lock a moved remote-tracking ref, every time) or lockonce (that once per ticket, then ok).
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
echo "\$2" >> "$T/calls.setup"
case "\$(cat "$T/mode.setup" 2>/dev/null || echo ok)" in
  pgdown) echo "FAIL: cannot reach Postgres in container acme-pg as postgres: psql in container acme-pg did not answer within 30s, after 4 tries over 120s (is it running?)" >&2; exit 1 ;;
  other) echo "FAIL: §4 Install failed twice" >&2; exit 1 ;;
  lock) echo "error: cannot lock ref 'refs/remotes/origin/feat/moved': is at cdad369 but expected e7fc5c9" >&2; exit 1 ;;
  lockonce) [ -f "$T/locked.\$2" ] || { : > "$T/locked.\$2"; echo "error: cannot lock ref 'refs/remotes/origin/feat/moved': is at cdad369 but expected e7fc5c9" >&2; exit 1; } ;;
esac
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<'EOF'
if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1"; fi
EOF
# Each sign-in command answers per its mode file ($T/mode.<name>: ok, out, net, unreach, hang or once)
# and logs each check.
for c in gh claude codex desk-jira; do
  cat > "$T/stub/$c" <<EOF
#!/bin/sh
case "\$1" in
  agents) echo '[{"sessionId": "live-1"}]'; exit 0 ;;
  auth|login|whoami) echo "\$@" >> "$T/calls.$c" ;;
  # The rate_limit endpoint answers while the limit is used up: the core reset, as epoch seconds.
  api) case "\$*" in *rate_limit*) echo 1795000000 ;; esac; exit 0 ;;
  # A real call: refused with the HTTP status in \$T/mode.api (the default login) or in the login
  # folder's \`refused\` file, else answered.
  -p) echo "\${CLAUDE_CONFIG_DIR:-default}" >> "$T/calls.$c-p"
      st=""
      if [ -n "\${CLAUDE_CONFIG_DIR:-}" ]; then [ -f "\$CLAUDE_CONFIG_DIR/refused" ] && st=\$(cat "\$CLAUDE_CONFIG_DIR/refused")
      else [ -f "$T/mode.api" ] && st=\$(cat "$T/mode.api"); fi
      if [ -n "\$st" ]; then printf '{"is_error":true,"api_error_status":%s,"result":"Failed to authenticate. API Error: %s Attention Required! | Cloudflare","type":"result"}\n' "\$st" "\$st"; exit 1; fi
      echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'; exit 0 ;;
  *) exit 0 ;;
esac
# Another Claude login's folder holding signed-out is signed out, whatever the default's mode.
[ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -f "\$CLAUDE_CONFIG_DIR/signed-out" ] && { echo "Not logged in" >&2; exit 1; }
# Holding server-error, Claude answers its sign-in check with a 504.
[ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -f "\$CLAUDE_CONFIG_DIR/server-error" ] && { echo "API Error: 504 Gateway Timeout" >&2; exit 1; }
case "\$(cat "$T/mode.$c" 2>/dev/null || echo ok)" in
  out) echo "You are not logged in to $c" >&2; exit 1 ;;
  # The last line gh auth status printed on 2026-11-22 with the token's API limit used up, as health.json kept it.
  limit) echo "- Error: HTTP 403: API rate limit exceeded for user ID 111733264. If you reach out to GitHub Support for help, please include the request ID FACA:317F01:1FC663D" >&2; exit 1 ;;
  net) printf '%s\n' "error connecting to api.example.com: dial tcp: lookup api.example.com: no such host" "- Active account: true" >&2; exit 1 ;;
  # GitHub answering with a server error, which names a timeout but is the host's answer.
  server) echo "- Error: HTTP 504: 504 Gateway Timeout (https://api.github.com/)" >&2; exit 1 ;;
  # Unreachable on the first try, then the API limit on the retry.
  netlimit) [ -f "$T/netl.$c" ] || { : > "$T/netl.$c"; echo "error connecting to api.example.com: dial tcp: lookup api.example.com: no such host" >&2; exit 1; }
            echo "- Error: HTTP 403: API rate limit exceeded for user ID 111733264." >&2; exit 1 ;;
  # Two gh accounts: the active one's line, then (without --active) the other account's.
  twolimited) echo "- HTTP 403: API rate limit exceeded for user ID 1." >&2
              case " \$* " in *" --active "*) ;; *) echo "- HTTP 401: Bad credentials (https://api.github.com/)" >&2 ;; esac; exit 1 ;;
  tworevoked) echo "- HTTP 401: Bad credentials (https://api.github.com/)" >&2
              case " \$* " in *" --active "*) ;; *) echo "- HTTP 403: API rate limit exceeded for user ID 1." >&2 ;; esac; exit 1 ;;
  # A gh older than --active refuses the flag; without it, signed in (oldgh) or limited (oldlimit).
  oldgh|oldlimit) case " \$* " in *" --active "*) printf 'unknown flag: --active\n\nUsage:  gh auth status [flags]\n' >&2; exit 1 ;; esac
                  [ "\$(cat "$T/mode.$c")" = oldlimit ] && { echo "- HTTP 403: API rate limit exceeded for user ID 1." >&2; exit 1; } ;;
  unreach) echo "desk-jira: could not reach https://acme.atlassian.net (see the curl error above)" >&2; exit 1 ;;
  hang) sleep 5 ;;
  once) [ -f "$T/hung.$c" ] || { : > "$T/hung.$c"; sleep 5; } ;;
esac
exit 0
EOF
  chmod +x "$T/stub/$c"
done
mode(){ echo "$2" > "$T/mode.$1"; }
printf '#!/bin/sh\n[ -f "%s/notify.fails" ] && exit 1\nprintf "%%s|" "$@" >> "%s/notify.calls"; echo >> "%s/notify.calls"\n' "$T" "$T" "$T" > "$T/stub/osascript"
chmod +x "$T/stub/osascript"
# The process table and working directories the pass's test lock gate reads: with $T/ps.out, what it
# and $T/lsof.out say (and no ages), else the real ps and lsof.
printf '#!/bin/sh\n[ -f "%s/ps.out" ] && [ "$*" = "-ww -axo pid=,ppid=,args=" ] && exec cat "%s/ps.out"\n[ -f "%s/ps.out" ] && [ "$*" = "-ww -axo pid=,etime=" ] && exit 0\nexec "%s" "$@"\n' "$T" "$T" "$T" "$(command -v ps)" > "$T/stub/ps"
printf '#!/bin/sh\n[ -f "%s/ps.out" ] && exec cat "%s/lsof.out"\nexec "%s" "$@"\n' "$T" "$T" "$(command -v lsof || echo false)" > "$T/stub/lsof"
chmod +x "$T/stub/ps" "$T/stub/lsof"
# A signed-in browser profile: a saved GitHub login cookie expiring next year.
signin(){ printf '{"user":"t","cookies":[{"name":"user_session","domain":"github.com","expires":%s}],"origins":[]}\n' "$1" > "$T/profile.github-session.json"; }
signin "$(( $(date +%s) + 31536000 ))"

export PATH="$T/stub:$PATH" DESK_CONFIG="$T/config.md" DESK_HOME="$T/desk" DESK_AUTOPILOT_STATE="$T/state" \
  DESK_QUEUE="$T/queue.json" AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_ORCHESTRATOR=test \
  DESK_BROWSER_PROFILE="$T/profile" DESK_FREE_DISK_GB=100 DESK_HEALTH_RETRY_MS=0
# A display for the sign-in window, whatever machine this runs on.
export DESK_WSL=0 DISPLAY=:0
# As tests/run.sh does, so this suite run on its own reads no real test lock queue; DS-994's check
# turns it on against its own listing.
export AUTOPILOT_LOCK_QUEUE=off
cd "$T/repo" || exit 1
# q <queue.mjs command>. A node start per scratch ticket added or finished cost the suite about 40 CPU
# seconds, so once queue.mjs has added the first one ($new, its record), jq adds the rest as copies of it
# and sets their top-level fields. Every other command, a dotted path (result.pr) included, is queue.mjs's.
new=""
q(){
  local cmd=$1 k=${2:-}
  case "$*" in *.*=*) cmd=other ;; esac
  [ -n "$new" ] || cmd=other
  case "$cmd" in
    add) qwrite --arg k "$k" --argjson t "$new" '.tickets[$k] = ($t | .key = $k | .added_at = (now | todate))' ;;
    set) shift 2; qwrite --arg k "$k" 'if .tickets | has($k) then .tickets[$k] |= (.updated_at = (now | todate) | reduce $ARGS.positional[] as $p (.; ($p | index("=")) as $i | .[$p[:$i]] = $p[$i + 1:])) else . end' --args "$@" ;;
    *) node "$B/queue.mjs" "$@" >/dev/null 2>&1; [ "$1" != add ] || new=$(jq -c --arg k "$k" '.tickets[$k]' "$DESK_QUEUE") ;;
  esac
}
qwrite(){ jq "$@" < "$DESK_QUEUE" > "$DESK_QUEUE.new" && mv "$DESK_QUEUE.new" "$DESK_QUEUE"; }
field(){ jq -r --arg k "$1" --arg f "$2" '.tickets[$k][$f]' "$DESK_QUEUE"; }
pushes(){ jq -r '[.push[].key | select(startswith("health:"))] | join(" ")' <<< "$json"; }
# Make the last results 16 minutes old, so the next pass runs the checks again but still knows what
# failed last time (the 15-minute reuse is AC9's own case).
# It also ages the GitHub login check past its hour and drops the day of the reviewer login read, so
# every check runs again.
stale(){ [ -f "$T/state/health.json" ] && jq -c '.at = (now - 16 * 60 | todate) | if .gh_at then .gh_at = (now - 61 * 60 | todate) else . end | if .reviewer then del(.reviewer.read_day) else . end' "$T/state/health.json" > "$T/health.stale" && mv "$T/health.stale" "$T/state/health.json"; }
# One pass: $json is its verdict, $out its report.
pj(){ stale; json=$(node "$B/pass.mjs" --json 2>/dev/null); out=$(jq -r .message <<< "$json"); }
# The same checks without the pass around them, at about a fifth of its CPU: health() as pass.mjs calls it,
# $out its line and stalls. For a run that only moves the checks' state on, or whose checks read only that
# line, those stalls and the pushes. A case that reads a ticket, a dry run or a worktree setup takes pj.
# checks prints them as JSON, with the reviewer item's key (or null).
checks(){ node --input-type=module -e 'const { health } = await import(process.argv[1]); const h = await health(); console.log(JSON.stringify({ message: [h.line, ...h.stalls].join("\n"), push: h.push, reviewer: h.reviewer?.key ?? null }))' "$B/health.mjs"; }
hj(){ stale; json=$(checks 2>/dev/null); out=$(jq -r .message <<< "$json"); }
calls(){ if [ -f "$T/calls.$1" ]; then wc -l < "$T/calls.$1" | tr -d ' '; else echo 0; fi; }

q init h
# ---- AC1: everything signed in, disk above the floor ------------------------------------------
q add H-1; q set H-1 state=triaged branch=fix/H-1
pj
check "AC1 all passing: the ticket spawns"                  '[ "$(field H-1 state)" = running ]'
check "AC1 one health line saying all checks pass"          '[ "$(grep -c "health: all checks pass" <<< "$out")" = 1 ]'
check "AC1 nothing is pushed"                               '[ -z "$(pushes)" ]'
check "AC1 every required check ran"                        '[ "$(calls gh)" = 1 ] && [ "$(calls claude)" = 1 ] && [ "$(calls codex)" = 1 ] && [ "$(calls desk-jira)" = 1 ]'

# ---- AC2: gh signed out ------------------------------------------------------------------------
q set H-1 session_id=live-1
q add H-2; q set H-2 state=triaged branch=fix/H-2
mode gh out
pj
check "AC2 no new worker starts"                            '[ "$(field H-2 state)" = triaged ]'
check "AC2 the running worker is left alone"                '[ "$(field H-1 state)" = running ]'
check "AC2 a first failing run is rechecked, not told"      'grep -q "health: 1 check(s) failing — gh — holding new spawns (checked now; rechecking before telling you: gh)" <<< "$out" && [ -z "$(pushes)" ]'
check "AC2 an auth failure is not retried"                  '[ "$(calls gh)" = 2 ]'
pj
check "DS-333 AC3 failing two runs in a row is told"        '[ "$(field H-2 state)" = triaged ] && ! grep -q "rechecking" <<< "$out"'
check "AC2 the report names the failed check"               'grep -q "health: GitHub CLI (gh auth status --active) failed: You are not logged in to gh" <<< "$out"'
check "AC2 the report names the fix"                        'grep -q "fix: gh auth login" <<< "$out"'
check "AC2 the health line says spawns are held"            'grep -q "health: 1 check(s) failing — gh — holding new spawns" <<< "$out"'
check "AC2 the pass pushes the gh check"                    '[[ "$(pushes)" =~ ^health:.+:gh$ ]]'

# ---- AC5: gh recovers --------------------------------------------------------------------------
mode gh ok
pj
check "AC5 spawns resume"                                   '[ "$(field H-2 state)" = running ]'
check "AC5 the report says gh recovered"                    'grep -q "health: all checks pass (checked now; recovered: gh)" <<< "$out"'
check "AC5 nothing is pushed once it recovers"              '[ -z "$(pushes)" ]'

# ---- AC6: free disk under the floor ------------------------------------------------------------
# Finished tickets free their slots, so only the health checks can hold the next one.
q set H-1 state=done; q set H-2 state=done

# ---- DS-994: the test lock gate reads this suite's listing, never the machine's queue --------------
# Two wrappers in this repo's checkout wait on the test lock (1 slot x 2 with no profile), in a lock
# dir of the suite's own: the queue is deep and all of it this repo's (whatever slug the pass gives
# the scratch checkout, which has no remote), so a ready ticket is held.
mkdir -p "$T/locks-lq"
printf ' 9201     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh\n 9202     1 /bin/bash /home/u/.claude/desk/bin/with-lock.sh tsc --cwd . -- pnpm typecheck\n' > "$T/ps.out"
printf 'p9201\ncbash\nfcwd\nn%s/repo\np9202\ncbash\nfcwd\nn%s/repo\n' "$T" "$T" > "$T/lsof.out"
q add H-Q; q set H-Q state=triaged branch=fix/H-Q
out=$(AUTOPILOT_LOCK_QUEUE=on DESK_LOCK_DIR="$T/locks-lq" node "$B/pass.mjs" 2>&1)
check "DS-994 AC2 the suite's own deep queue still holds the ticket and names the stall" \
  '[ "$(field H-Q state)" = triaged ] && grep -qE "test lock queue: 2 worker\(s\) waiting on its 1 slot\(s\), at or over the hold at 1 x 2 = 2; workers by repo: [^ ,;]+ 2; this repo.s share ceil\(2 / 1\) = 2, 2 its own: holding new workers and resumes into Stage 4 \(H-Q\)" <<< "$out"'
rm -f "$T/ps.out" "$T/lsof.out"
q set H-Q state=done

# ---- DS-969: gh's API limit used up is not a sign-out --------------------------------------------
q add H-L; q set H-L state=triaged branch=fix/H-L
mode gh limit; : > "$T/calls.gh"
pj
check "DS-969 AC3 a used-up API limit holds no spawn"        '[ "$(field H-L state)" = running ] && grep -q "health: 1 check(s) failing — gh — not holding spawns" <<< "$out"'
check "DS-969 AC3 DS-1094 AC4 it names the API rate limit and its reset" 'grep -qF "GitHub CLI: the GitHub API rate limit is used up, not a sign-in; it resets at 2026-11-18T11:06:40.000Z; not holding spawns" <<< "$out"'
check "DS-969 AC3 no sign-in stall or push, so nothing is asked" '! grep -q "fix: gh auth login" <<< "$out" && ! grep -q "GitHub CLI (gh auth status --active) failed" <<< "$out" && [ -z "$(pushes)" ] && [ "$(calls gh)" = 1 ]'
hj
check "DS-969 AC3 a second run is still not told as a sign-out" '! grep -q "fix: gh auth login" <<< "$out" && [ -z "$(pushes)" ]'
mode gh netlimit; : > "$T/calls.gh"; rm -f "$T/netl.gh"
hj
check "DS-969 AC3 a limit met on the network retry is still the limit" '[ "$(calls gh)" = 2 ] && grep -qF "the GitHub API rate limit is used up, not a sign-in" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out" && [ -z "$(pushes)" ]'
mode gh ok
hj
check "DS-969 AC4 once the limit resets, gh passes again"     'grep -q "recovered: gh" <<< "$out"'
q set H-L state=done

# ---- DS-995: with two gh accounts, only the active one's state counts --------------------------
q add H-A; q set H-A state=triaged branch=fix/H-A
mode gh twolimited; : > "$T/calls.gh"
pj
check "DS-995 AC2 active limited, other revoked: the limit with its reset, no spawn held" \
  '[ "$(field H-A state)" = running ] && grep -qF "GitHub CLI: the GitHub API rate limit is used up, not a sign-in; it resets at 2026-11-18T11:06:40.000Z; not holding spawns" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out"'
check "DS-995 it reads the active account only"              'grep -q -- "--active" "$T/calls.gh"'
q set H-A state=done
q add H-B; q set H-B state=triaged branch=fix/H-B
mode gh tworevoked
pj
check "DS-995 AC3 active revoked, other limited: spawns are held" '[ "$(field H-B state)" = triaged ] && grep -q "health: 1 check(s) failing — gh — holding new spawns" <<< "$out"'
hj
check "DS-995 AC3 it is told as not signed in"               'grep -qF "health: GitHub CLI (gh auth status --active) failed: - HTTP 401: Bad credentials" <<< "$out" && grep -q "fix: gh auth login" <<< "$out" && ! grep -q "rate limit is used up" <<< "$out"'
mode gh ok
hj
q set H-B state=done
# A gh older than --active (Ubuntu 24.04's 2.45) refuses the flag: that is no sign-out.
q add H-O; q set H-O state=triaged branch=fix/H-O
mode gh oldgh; : > "$T/calls.gh"
pj
check "DS-995 a gh without --active, signed in: it passes and holds no spawn" \
  '[ "$(field H-O state)" = running ] && ! grep -q "failing — gh" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out"'
check "DS-995 it reads every account once the flag is refused" 'grep -qx -- "auth status --active" "$T/calls.gh" && grep -qx "auth status" "$T/calls.gh"'
q set H-O state=done
mode gh oldlimit
hj
check "DS-995 a gh without --active, limited: the limit with its reset, no spawn held" \
  'grep -qF "GitHub CLI: the GitHub API rate limit is used up, not a sign-in; it resets at 2026-11-18T11:06:40.000Z; not holding spawns" <<< "$out"'
mode gh ok
hj

# ---- DS-1094: a server error is retried after 5, 15 and 45 minutes, then one repo item ------------
# due: make gh's retry due now, as if its backoff had passed. gap: minutes from now to its next retry.
due(){ node -e 'const f = process.argv[1]; const h = JSON.parse(require("fs").readFileSync(f, "utf8")); h.backoff.gh.next = new Date(Date.now() - 1000).toISOString(); require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/health.json"; }
gap(){ node -e 'const h = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(Math.round((Date.parse(h.backoff.gh.next) - Date.now()) / 60000))' "$T/state/health.json"; }
q add H-S; q set H-S state=triaged branch=fix/H-S
mode gh server; : > "$T/calls.gh"
pj
check "DS-1094 AC2 a server error holds no spawn and is no sign-in" \
  '[ "$(field H-S state)" = running ] && grep -q "health: 1 check(s) failing — gh — not holding spawns" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out" && [ -z "$(pushes)" ]'
check "DS-1094 AC2 its first try is retried after 5 minutes" 'grep -qF "GitHub CLI: a server error, not a sign-in (try 1); tried again at" <<< "$out" && [ "$(gap)" = 5 ] && [ "$(calls gh)" = 1 ]'
hj
check "DS-1094 AC2 a pass before the retry is due does not run it again" '[ "$(calls gh)" = 1 ] && grep -qF "(try 1, not due again yet)" <<< "$out" && [ -z "$(pushes)" ]'
# runs: gh's failing_runs count, which the Health screen shows as "failing N passes".
runs(){ node -e 'const h = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(h.failing_runs?.gh?.n)' "$T/state/health.json"; }
check "DS-732 a pass that skips the retry keeps its failing-runs count" '[ "$(runs)" = 1 ]'
due; hj
check "DS-1094 AC2 the second try is retried after 15 minutes, still untold" '[ "$(calls gh)" = 2 ] && [ "$(gap)" = 15 ] && [ -z "$(pushes)" ]'
check "DS-732 a pass that runs the retry counts it" '[ "$(runs)" = 2 ]'
due; hj
check "DS-1094 AC2 the third after 45 minutes, still untold" '[ "$(calls gh)" = 3 ] && [ "$(gap)" = 45 ] && [ -z "$(pushes)" ]'
due; hj
check "DS-1094 AC2 the third retry failing raises one health item for the repo and class" \
  '[ "$(calls gh)" = 4 ] && [[ "$(pushes)" =~ ^health:[^\ ]+:server-error$ ]] && grep -q "health: GitHub CLI answered with a server error since .* — not a sign-in; tried again at" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out"'
check "DS-1094 the backoff then grows threefold" '[ "$(gap)" = 135 ]'
r=$(node --input-type=module -e "import { serverDelay } from '$B/health.mjs'; console.log([1, 2, 3, 4, 5, 6, 7, 20].map((n) => serverDelay(n) / 60000).join(' '))")
check "DS-1094 the backoff caps at 24 hours" '[ "$r" = "5 15 45 135 405 1215 1440 1440" ]'
mode gh ok; due; hj
check "DS-1094 a server error that clears is recovered and its backoff dropped" \
  'grep -q "recovered: gh" <<< "$out" && [ -z "$(pushes)" ] && ! grep -q "\"backoff\"" "$T/state/health.json"'
q set H-S state=done
q add H-3; q set H-3 state=triaged branch=fix/H-3
DESK_FREE_DISK_GB=12 pj
check "AC6 low disk holds spawns"                           '[ "$(field H-3 state)" = triaged ]'
check "AC6 the report names the free space and the floor"   'grep -q "12 GB free on $T/wt, under the 20 GB floor" <<< "$out"'

# ---- AC7 / AC8: codex and the browser profile not required where §3 says no ---------------------
config no no
mode codex out
signin 1
: > "$T/calls.codex"
pj
check "AC7/8 the pass still spawns"                         '[ "$(field H-3 state)" = running ]'
check "AC7 Codex is listed as not required"                 'grep -q "Codex (config §3 codex-review is \"no\")" <<< "$out"'
check "AC7 codex is not even asked"                         '[ "$(calls codex)" = 0 ]'
check "AC8 the browser profile is listed as not required"   'grep -q "browser profile (config §3 pr-images is \"no\")" <<< "$out"'
config yes yes
q set H-3 state=done
q add H-4; q set H-4 state=triaged branch=fix/H-4
mode codex ok
pj
check "DS-675 AC3 an expired login holds no spawn"            '[ "$(field H-4 state)" = running ] && grep -q "the GitHub login in $T/profile.github-session.json expired" <<< "$out" && ! grep -q "a failing health check (.*browser" <<< "$out"'
check "DS-675 AC3 the health line says it holds no spawn"     'grep -q "health: 1 check(s) failing — browser — not holding spawns (.*browser failing, not holding spawns: every repo.s screenshot uploads with that login wait in the machine.s upload queue)" <<< "$out"'
check "DS-675 AC1 told at once as one machine item, naming the sign-in command" '[[ "$(pushes)" =~ ^health:browser-signin:[0-9a-f]{12}$ ]] && grep -qF "health: browser profile failed: the GitHub login in $T/profile.github-session.json expired" <<< "$out" && grep -qF "fix: node ~/.claude/desk/bin/github-signin.mjs" <<< "$out"'
# Another slot on the machine (another repo's batch) finds the same login expired.
json=$(DESK_AUTOPILOT_STATE="$T/state2" checks); out=$(jq -r .message <<< "$json")
check "DS-675 AC1 a second slot raises no second item"        '[ -z "$(pushes)" ] && ! grep -q "browser profile failed" <<< "$out" && grep -q "told once for the machine by" <<< "$out"'
rm -rf "$T/state2"
# A WSL with no WSLg: the sign-in could open no window, so its display comes first.
printf '[automount]\nroot = %s/win\n' "$T" > "$T/nox.conf"
DESK_PLATFORM=linux DESK_WSL=1 DESK_WSL_CONF="$T/nox.conf" DESK_PROC_MOUNTS=/dev/null DESK_X11_DIR="$T/nox" hj
check "DS-1541 AC3 with no X display the item names the display fix, not the sign-in" 'grep -qF "fix: the sign-in window has no X display (WSLg is not running (no X0 socket in $T/win/wslg/.X11-unix)), so first run wsl --shutdown" <<< "$out" && grep -q "so first run wsl --shutdown" <<< "$json" && ! grep -q github-signin <<< "$json"'
mode codex out
hj
check "a local check is told on its first failing run"     '[[ "$(pushes)" =~ ^health:browser-signin:[0-9a-f]{12}$ ]] && grep -q "rechecking before telling you: codex" <<< "$out"'
hj
check "AC7 where §3 codex-review is yes, codex signed out holds" 'grep -q "health: Codex (codex login status) failed" <<< "$out"'
mode codex ok
signin "$(( $(date +%s) + 31536000 ))"
hj
check "DS-675 AC2 signed in again: the machine's sign-in item is gone" '[ -d "$HOME/.desk-autopilot/health-browser-signin" ] && [ -z "$(ls -A "$HOME/.desk-autopilot/health-browser-signin")" ] && [ -z "$(pushes)" ] && grep -q "recovered: .*browser" <<< "$out"'
# A session file that does not parse is still its login's item, which signing it in clears.
sid=$(node --input-type=module -e 'const { signinId } = await import(process.argv[1]); console.log(signinId(process.argv[2]))' "$B/health.mjs" "$T/profile.github-session.json")
printf 'not json\n' > "$T/profile.github-session.json"
hj
check "DS-675 a session file that does not parse is its login's item, naming the file" '[ -f "$HOME/.desk-autopilot/health-browser-signin/$sid.json" ] && grep -qF "the GitHub login in $T/profile.github-session.json could not be read" <<< "$out"'
signin "$(( $(date +%s) + 31536000 ))"
hj
check "DS-675 and signing it in clears it"                    '[ -z "$(ls -A "$HOME/.desk-autopilot/health-browser-signin")" ]'

# ---- AC9: results under 15 minutes old are reused ----------------------------------------------
hj
n=$(calls gh)
mode gh out
# Another slot has found the login failing since: a reused passing result does not clear its item.
mkdir -p "$HOME/.desk-autopilot/health-browser-signin"
printf '{"at":"2026-11-16T08:00:00.000Z","why":"x","state":"%s","slug":"other","file":"%s"}\n' "$T" "$T/profile.github-session.json" > "$HOME/.desk-autopilot/health-browser-signin/$sid.json"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-675 a reused passing result keeps another slot's sign-in item" '[ -f "$HOME/.desk-autopilot/health-browser-signin/$sid.json" ]'
rm -rf "$HOME/.desk-autopilot/health-browser-signin"
check "AC9 the checks do not run again"                     '[ "$(calls gh)" = "$n" ]'
check "AC9 the last results are reused"                     'grep -q "health: all checks pass (checked 0 min ago, reused)" <<< "$out"'
hj
check "AC9 results 16 minutes old are run again"            '[ "$(calls gh)" = $((n + 1)) ] && grep -q "health: 1 check(s) failing — gh" <<< "$out"'
mode gh ok

# ---- AC10: a check that does not answer in time ------------------------------------------------
mode claude hang
: > "$T/calls.claude"
DESK_HEALTH_TIMEOUT_MS=500 hj
check "DS-333 AC1 a timed-out check is retried"             '[ "$(calls claude)" = 2 ] && grep -q "rechecking before telling you: claude" <<< "$out" && [ -z "$(pushes)" ]'
DESK_HEALTH_TIMEOUT_MS=500 hj
check "AC10 the check fails as timed out"                   'grep -q "health: Claude (claude auth status) failed: timed out" <<< "$out"'
check "DS-333 a timeout names the connection, not a sign-in" 'grep -q "fix: check this machine.s connection to Claude" <<< "$out" && ! grep -q "claude auth login" <<< "$out"'
mode claude ok
hj
check "a timeout that clears: recovered, nothing pushed"   'grep -q "health: all checks pass (checked now; recovered: claude)" <<< "$out" && [ -z "$(pushes)" ]'
mode gh once; : > "$T/calls.gh"
DESK_HEALTH_TIMEOUT_MS=500 hj
check "DS-333 AC1 a timeout that passes on its retry passes" '[ "$(calls gh)" = 2 ] && grep -q "health: all checks pass (checked now)" <<< "$out"'
mode gh ok


# ---- one check that cannot reach its host -------------------------------------------------------
# The connection error is above a closing hint, as gh prints it, so it is read from the whole output.
mode gh net; : > "$T/calls.gh"
hj
check "DS-333 AC1 an unreachable host is retried"           '[ "$(calls gh)" = 2 ] && grep -q "rechecking before telling you: gh" <<< "$out"'
hj
check "DS-333 one unreachable check names the connection"   'grep -q "fix: check this machine.s connection to GitHub CLI" <<< "$out" && ! grep -q "fix: gh auth login" <<< "$out"'
mode gh ok
mode desk-jira unreach; : > "$T/calls.desk-jira"
hj
check "DS-333 AC1 desk-jira not reaching Jira is retried"   '[ "$(calls desk-jira)" = 2 ]'
mode desk-jira ok
hj

# ---- every remote check unreachable together is the network ------------------------------------
for c in gh claude codex desk-jira; do mode "$c" net; : > "$T/calls.$c"; done
hj
check "DS-333 AC2 all remote failing: named the network"    'grep -q "health: 4 check(s) failing — gh, jira, claude, codex, every remote check: the network — holding new spawns" <<< "$out"'
check "DS-333 AC2 a network failure is retried"             '[ "$(calls gh)" = 2 ] && [ "$(calls desk-jira)" = 2 ]'
check "DS-333 AC2 not told on its first run"                '[ -z "$(pushes)" ]'
pj
check "DS-333 AC2 then one network push"                    '[[ "$(pushes)" =~ ^health:.+:network$ ]]'
check "DS-333 AC2 it says the network"                      'grep -q "this machine looks offline, not signed out: check its network connection" <<< "$out"'
check "DS-333 AC2 no credential remedy"                     '! grep -qE "gh auth login|renew the Jira|claude auth login|codex login" <<< "$out"'
for c in gh claude codex desk-jira; do mode "$c" ok; done
hj

# ---- every remote check failing together, one worded in a way the pattern misses ---------------
for c in gh claude codex; do mode "$c" net; done; mode desk-jira out
hj; hj
check "DS-333 AC2 all failing, one unmatched: the network"   'grep -q "every remote check: the network" <<< "$out" && [[ "$(pushes)" =~ ^health:.+:network$ ]]'
check "DS-333 AC2 all failing, one unmatched: no sign-in fix" '! grep -qE "gh auth login|renew the Jira|claude auth login|codex login" <<< "$out"'
for c in gh claude codex desk-jira; do mode "$c" ok; done
hj

# ---- every remote check signed out together is still the sign-ins ------------------------------
for c in gh claude codex desk-jira; do mode "$c" out; done
hj; hj
check "DS-333 AC3 all signed out: not called the network"   '! grep -q "the network" <<< "$out" && ! [[ "$(pushes)" =~ :network ]]'
check "DS-333 AC3 all signed out: each sign-in fix pushed"  '[ "$(pushes | wc -w | tr -d " ")" = 4 ] && grep -q "fix: gh auth login" <<< "$out" && grep -q "fix: renew the Jira API token" <<< "$out"'
for c in gh claude codex desk-jira; do mode "$c" ok; done
hj

check "a test pass can turn the checks off"                 'out=$(AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" 2>&1); grep -q "health: checks off" <<< "$out"'

# ---- AC3 / AC4: the supervisor notifies once per newly failing check ---------------------------
# The real supervisor and its notifier, running the real pass, as on macOS: its notifier is the stub osascript.
q set-batch supervised=true
q add H-5; q set H-5 state=triaged branch=fix/H-5
# The rate-limit cases above had GitHub refuse gh through desk's wrapper, which holds the identity's
# background reads until the hour turns (gh-budget.mjs holdFromRefusal, DS-1394), and the supervisor's
# gh is a background read: under that hold its sign-in check reads as the limit, not a sign-out.
check "DS-1394 the rate-limit cases above left a refusal hold" '[ -f "$T/desk/state/github/budget-hold.json" ]'
rm -f "$T/desk/state/github/budget-hold.json"
rm -f "$T/state/health.json" "$T/notify.calls"
mode gh out
sup(){ DESK_PLATFORM=darwin node "$B/supervisor.mjs" tick --foreground >/dev/null 2>&1; }
notes(){ if [ -f "$T/notify.calls" ]; then wc -l < "$T/notify.calls" | tr -d ' '; else echo 0; fi; }
sup
check "DS-333 gh failing once: no notification yet"        '[ "$(notes)" = 0 ]'
sup
check "AC3 gh failing two runs in a row: one notification" '[ "$(notes)" = 1 ]'
check "AC3 the notification names the check and its fix"    'grep -q "GitHub CLI check is failing.*Fix: gh auth login" "$T/notify.calls"'
sup
check "AC4 still failing on the next pass: no second one"   '[ "$(notes)" = 1 ]'
mode gh ok; sup
mode gh out; rm -f "$T/state/health.json"; sup; sup
check "failing again after a recovery notifies again"       '[ "$(notes)" = 2 ]'

# ---- DS-463 AC7: a second Claude login signed out ----------------------------------------------
q set-batch supervised=false
mode gh ok; rm -f "$T/state/health.json"
mkdir -p "$HOME/.claude-logins/b"; : > "$HOME/.claude-logins/b/signed-out"
export DESK_SUBSCRIPTIONS="$T/subscriptions.md"
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n| `claude` | `b` | `~/.claude-logins/b` | `unused` |\n' > "$DESK_SUBSCRIPTIONS"
printf '{"oauthAccount":{"emailAddress":"b@example.com"}}\n' > "$HOME/.claude-logins/b/.claude.json"
# ---- DS-629 AC3: an unused subscription signed out is not checked, and not named
before=$(calls claude)
hj
check "DS-629 AC3 an unused login signed out is not checked" '[ "$(calls claude)" = $((before + 1)) ]'
check "DS-629 AC3 nor named under STALLED, nor pushed"       '! grep -q "Claude login b" <<< "$out" && [ -z "$(pushes)" ] && grep -q "health: all checks pass" <<< "$out"'
# ---- DS-629 AC4: this repo pinned to login b
SUBROW=b@example.com config yes yes; rm -f "$T/state/health.json"
before=$(calls claude)
hj
check "DS-463 AC7 login b is checked in its own folder"     '[ "$(calls claude)" = $((before + 2)) ]'
check "DS-463 AC7 the default login's result is unchanged"  'grep -q "health: all checks pass" <<< "$out"'
check "DS-463 AC7 DS-629 AC4 the pinned login b is named signed out, with its sign-in command" 'grep -qF "health: Claude login b (~/.claude-logins/b) is signed out" <<< "$out" && grep -qF "sign it in, in another terminal: CLAUDE_CONFIG_DIR=~/.claude-logins/b claude, then /login" <<< "$out"'
check "DS-463 AC7 and pushed under its own key"             '[[ "$(pushes)" =~ health:.+:claude:b ]]'
rm -f "$HOME/.claude-logins/b/signed-out"; rm -f "$T/state/health.json"
hj
check "DS-463 AC7 signed back in, nothing is said of it"    '! grep -q "Claude login b" <<< "$out" && [ -z "$(pushes)" ]'
# ---- DS-1094: login b answering a server error is no sign-out, and waits a second run ----------
: > "$HOME/.claude-logins/b/server-error"; rm -f "$T/state/health.json"
hj
check "DS-1094 a login's 504 is not told on its first run"   '! grep -qE "^ *health: Claude login b" <<< "$out" && [ -z "$(pushes)" ]'
hj
check "DS-1094 on the second it is told as a server error, with no sign-in command" \
  'grep -qF "health: Claude login b (~/.claude-logins/b) got a server error from Claude, not a sign-in (" <<< "$out" && grep -qF "none needed: a later pass checks it again" <<< "$out" && ! grep -q "sign it in" <<< "$out" && ! grep -q "signed out" <<< "$out" && [[ "$(pushes)" =~ health:.+:claude:b ]]'
rm -f "$HOME/.claude-logins/b/server-error" "$T/state/health.json"
hj

# ---- DS-602: a listed login whose folder does not exist ----------------------------------------
# Login c is unused, at a folder never made. Another slot is the same health checks run with its
# own state folder, on the same machine.
slot(){ json=$(DESK_AUTOPILOT_STATE="$T/state2" checks); out=$(jq -r .message <<< "$json"); }
printf '| `claude` | `c` | `~/.claude-logins/c` | `unused` |\n' >> "$DESK_SUBSCRIPTIONS"
note_c="claude login c listed at ~/.claude-logins/c, which does not exist: remove its row (desk-env logins remove claude c) or sign it in (CLAUDE_CONFIG_DIR=~/.claude-logins/c claude, then /login)"
rm -f "$T/state/health.json"
before=$(calls claude)
pj
check "DS-602 AC1 a login with no folder is not checked"           '[ "$(calls claude)" = $((before + 2)) ]'
check "DS-602 AC1 no stall line for it, and spawns are not held"   '! grep -qE "^ *health: Claude login c" <<< "$out" && grep -q "health: all checks pass" <<< "$out"'
check "DS-602 AC1 the health line's notes name the row and folder" 'grep "^health: all checks pass" <<< "$out" | grep -qF "$note_c"'
check "DS-602 AC2 the first pass on the machine pushes it"         '[ "$(pushes)" = "health:claude-missing:c" ] && [[ "$json" == *"Claude login c is listed at ~/.claude-logins/c, which does not exist"* ]]'
hj
check "DS-602 AC2 the next pass in this slot lists the same key, which the supervisor sends once" '[ "$(pushes)" = "health:claude-missing:c" ] && grep -qF "$note_c" <<< "$out"'
slot
check "DS-602 AC2 a pass in another slot names it, does not push"  '[ -z "$(pushes)" ] && grep -qF "$note_c" <<< "$out" && ! grep -qE "^ *health: Claude login c" <<< "$out"'
: > "$HOME/.claude-logins/b/signed-out"; rm -f "$T/state/health.json"
hj
check "DS-602 AC3 a login whose folder exists is still told signed out" 'grep -qF "health: Claude login b (~/.claude-logins/b) is signed out" <<< "$out" && grep -qF "CLAUDE_CONFIG_DIR=~/.claude-logins/b claude, then /login" <<< "$out" && [[ "$(pushes)" =~ health:.+:claude:b ]]'
rm -f "$HOME/.claude-logins/b/signed-out"
mkdir -p "$HOME/.claude-logins/c"
hj
check "DS-602 AC4 once the folder is made and signed in, the note goes" '! grep -q "login c" <<< "$out" && [ -z "$(pushes)" ] && grep -q "health: all checks pass" <<< "$out"'
slot
check "DS-602 AC4 in the other slot too"                            '! grep -q "login c" <<< "$out" && [ -z "$(pushes)" ]'
rm -rf "$HOME/.claude-logins/c"
hj
check "DS-602 a folder that goes missing again is pushed again"    '[ "$(pushes)" = "health:claude-missing:c" ]'
printf '%s\n' "$T/a-slot-since-removed" > "$HOME/.desk-autopilot/health-missing-logins/c"
slot
check "DS-602 a slot whose owner's state folder is gone takes the push over" '[ "$(pushes)" = "health:claude-missing:c" ]'
hj
check "DS-602 and the slot it took it from no longer lists it"     '[ -z "$(pushes)" ] && grep -qF "$note_c" <<< "$out"'

# ---- DS-616: the subscriptions file in its default/unused vocabulary ---------------------------
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n| `claude` | `b` | `~/.claude-logins/b` | `unused` |\n' > "$DESK_SUBSCRIPTIONS"
: > "$HOME/.claude-logins/b/signed-out"; rm -f "$T/state/health.json"
hj
check "a file saying default and unused: the pinned login b is named signed out, with its sign-in command" 'grep -qF "health: Claude login b (~/.claude-logins/b) is signed out" <<< "$out" && grep -qF "sign it in, in another terminal: CLAUDE_CONFIG_DIR=~/.claude-logins/b claude, then /login" <<< "$out"'
rm -f "$HOME/.claude-logins/b/signed-out" "$T/state/health.json"

# ---- DS-812: a login the API refuses, though `claude auth status` passes -----------------------
# Still pinned to login b. Each login whose sign-in passes makes one real call (the stub's -p).
q add H-30; q set H-30 state=triaged branch=fix/H-30
mode api 403
pj
check "DS-812 AC1 the default login refused with 403 is marked failing, holding spawns" 'grep -q "health: 1 check(s) failing — claude — holding new spawns" <<< "$out" && [ "$(field H-30 state)" = triaged ]'
check "DS-812 AC1 with the error text"                        'grep -qF "health: Claude (claude auth status) failed: a real call was refused: the Claude API refused the call with HTTP 403 (Failed to authenticate. API Error: 403 Attention Required! | Cloudflare)" <<< "$out"'
check "DS-812 AC1 told at once, under the claude key"         '[[ "$(pushes)" =~ ^health:.+:claude$ ]]'
# DS-1800: a §4 Health fixes command for Claude is checked again through a real call too, so a sign-in
# the API still refuses is not read as fixed.
rm -f "$T/state/health.json"; : > "$T/calls.fix"
EXTRA="| Health fixes | \`claude: echo ran >> $T/calls.fix\` |" SUBROW=b@example.com config yes yes
pj
check "DS-1800 a Claude fix whose real call is still refused keeps holding" '[ "$(calls fix)" = 1 ] && [ "$(field H-30 state)" = triaged ] && grep -qF "desk ran its §4 Health fixes command (echo ran >> $T/calls.fix), and the check still failed (a real call was refused" <<< "$out"'
SUBROW=b@example.com config yes yes
rm -f "$T/mode.api" "$T/state/health.json"; echo 401 > "$HOME/.claude-logins/b/refused"
pj
check "DS-812 AC1 the pinned login refused with 401 is named with the error" 'grep -qF "health: Claude login b (~/.claude-logins/b) is refused by the Claude API (a real call was refused: the Claude API refused the call with HTTP 401" <<< "$out"'
check "DS-812 AC3 no worker starts on it"                     '[ "$(field H-30 state)" = triaged ] && grep -qF "(login b, ~/.claude-logins/b) failed its health check, a real call was refused" <<< "$out"'
check "DS-812 AC3 one notification names it"                  '[[ "$(pushes)" =~ ^health:[^\ ]+:claude:b$ ]] && [[ "$json" == *"Claude login b is refused by the Claude API"* ]]'
dec=$(node --input-type=module -e 'const { startDecider } = await import(process.argv[1]); const r = startDecider({ state: process.argv[2], slug: "acme__widgets", bin: process.argv[3], report: "", items: [], rules: "", cwd: process.argv[2] }); console.log(JSON.stringify(r))' "$B/decider.mjs" "$T/state" "$B")
check "DS-812 AC3 nor a decider: it waits, naming the login"  '[[ "$dec" == *"\"wait\":\"its login b failed its health check, a real call was refused: the Claude API refused the call with HTTP 401"* ]] && [ ! -d "$T/state/decider" ]'
# DS-2024: Claude Code finds a login past its time limit itself, and makes no call: no HTTP status.
rm -f "$T/state/health.json"; echo null > "$HOME/.claude-logins/b/refused"
pj
check "DS-2024 AC3 a login refused with no HTTP status fails its health check, and no worker starts on it" '[ "$(field H-30 state)" = triaged ] && grep -qF "health: Claude login b (~/.claude-logins/b) is refused by the Claude API (a real call was refused: Claude Code refused the login before any call (Failed to authenticate" <<< "$out"'
rm -f "$HOME/.claude-logins/b/refused" "$T/state/health.json"
before=$(calls claude-p)
pj
check "DS-812 both logins answer: the ticket spawns"          '[ "$(field H-30 state)" = running ] && [ "$(calls claude-p)" = $((before + 2)) ] && grep -q "health: all checks pass" <<< "$out"'
# DS-2024 AC3: a session on login b refused after that passing call holds the login until a later call answers.
held(){ node --input-type=module -e 'const [dec, h, state, dir, at] = process.argv.slice(1); const { headlessCall } = await import(dec); const { noteRefused } = await import(h); if (at) noteRefused(state, dir, { at, why: "Failed to authenticate" }); console.log(headlessCall({ state, kind: "follow", id: "x", settings: {}, prompt: "p", addDirs: [], effort: "low" }).wait ?? "starts")' "$B/decider.mjs" "$B/health.mjs" "$T/state" "${2:-$HOME/.claude-logins/b}" "${1:-}"; }
check "DS-2024 AC3 a login refused since its health check passed takes no new session" '[[ "$(held 2099-01-01T00:00:00.000Z)" == "its login b was refused at 2099-01-01T00:00:00.000Z and has passed no health check since: Failed to authenticate" ]]'
check "DS-2024 AC3 and takes one once a check passed after the refusal" '[ "$(held 2020-01-01T00:00:00.000Z)" = starts ]'
before=$(calls claude-p)
hj
check "DS-812 AC2 checks run again under 15 minutes after a passing call: no new call" '[ "$(calls claude-p)" = "$before" ] && [ "$(calls claude)" -gt 0 ] && grep -q "health: all checks pass (checked now" <<< "$out"'
node -e 'const f = process.argv[1]; const h = JSON.parse(require("fs").readFileSync(f, "utf8")); for (const c of Object.values(h.calls)) c.at = new Date(Date.now() - 16 * 60000).toISOString(); require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/health.json"
hj
check "DS-812 AC2 a call older than 15 minutes is made again" '[ "$(calls claude-p)" = $((before + 2)) ]'
# DS-2024 AC3: a pass running on login b while the repo works on the default login checks the default too.
rm -f "$T/state/health.json"; mkdir -p "$HOME/.claude"; config yes yes; mode api null
CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b" pj
check "DS-2024 AC3 the default login refused under a pass on login b is named, and no session starts on it" \
  'grep -qF "health: Claude login default (~/.claude) is refused by the Claude API" <<< "$out" && [[ "$(CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b" held)" == "its login default failed its health check, a real call was refused"* ]]'
rm -f "$T/mode.api" "$T/state/health.json"
CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b" pj
check "DS-2024 AC3 a refusal of it since its check passed holds it, and one before does not" \
  '[[ "$(CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b" held 2099-01-01T00:00:00.000Z "$HOME/.claude")" == "its login default was refused at 2099-"* ]] && [ "$(CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b" held 2020-01-01T00:00:00.000Z "$HOME/.claude")" = starts ]'
# DS-2024 AC3: so is the login sessions start on where the file does not list its folder, or DESK_SUBSCRIPTION
# has the pass work on another.
cp "$DESK_SUBSCRIPTIONS" "$T/subs.both"; SUBROW=b@example.com config yes yes; echo 401 > "$HOME/.claude-logins/b/refused"
rm -f "$T/state/health.json"; DESK_SUBSCRIPTION=default pj
check "DS-2024 AC3 the repo's login is checked under a DESK_SUBSCRIPTION naming another, and held while refused" \
  'grep -qF "health: Claude login b (~/.claude-logins/b) is refused by the Claude API" <<< "$out" && [[ "$(DESK_SUBSCRIPTION=default held)" == "its login b failed its health check, a real call was refused"* ]]'
printf '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n' > "$DESK_SUBSCRIPTIONS"
rm -f "$T/state/health.json"; pj
check "DS-2024 AC3 and where the subscriptions file does not list its folder" \
  'grep -qF "(~/.claude-logins/b) is refused by the Claude API" <<< "$out" && [[ "$(held)" == *"failed its health check, a real call was refused"* ]]'
rm -f "$HOME/.claude-logins/b/refused"; mv "$T/subs.both" "$DESK_SUBSCRIPTIONS"; config yes yes
rm -f "$T/state/health.json"
unset DESK_SUBSCRIPTIONS

# ---- DS-589: the local Postgres container ------------------------------------------------------
# docker answers pg_isready per $T/mode.docker (ok, down, stuck: down and `docker start` does not bring
# it up, slow: down, then refusing two calls after `docker start`, or hang: the engine does not answer)
# and logs each call. `docker ps` answers unless hung; `docker start` brings a down container up; `docker context show` always answers, $T/ctx.docker or orbstack.
cat > "$T/stub/docker" <<EOF
#!/bin/sh
echo "\$@" >> "$T/calls.docker"
[ "\$1 \$2" = "context show" ] && { cat "$T/ctx.docker" 2>/dev/null || echo orbstack; exit 0; }
m=\$(cat "$T/mode.docker" 2>/dev/null || echo ok)
[ "\$m" = hang ] && { sleep 30; exit 0; }
[ "\$m" = nodaemon ] && { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1; }
[ "\$1" = compose ] && { echo ok > "$T/mode.docker"; exit 0; }
[ "\$1" = ps ] && exit 0
[ "\$1" = start ] && { [ "\$m" = down ] && echo ok > "$T/mode.docker"; [ "\$m" = slow ] && echo starting2 > "$T/mode.docker"; echo "\$2"; exit 0; }
[ "\$m" = starting2 ] && { echo starting1 > "$T/mode.docker"; echo "/var/run/postgresql:5432 - rejecting connections"; exit 1; }
[ "\$m" = starting1 ] && { echo ok > "$T/mode.docker"; echo "/var/run/postgresql:5432 - rejecting connections"; exit 1; }
case "\$m" in down|stuck|slow) echo "/var/run/postgresql:5432 - no response"; exit 2 ;; esac
echo "/var/run/postgresql:5432 - accepting connections"
EOF
chmod +x "$T/stub/docker"
q set H-5 state=done; q set H-4 state=done
q add H-6; q set H-6 state=triaged branch=fix/H-6
: > "$T/calls.docker"
pj
check "DS-589 AC5 no local database: no check runs, nothing held" '[ "$(calls docker)" = 0 ] && [ "$(field H-6 state)" = running ] && grep -q "health: all checks pass (checked now)" <<< "$out" && ! grep -q "local database" <<< "$out"'
q set H-6 state=done
DBROW="postgres container acme-pg" config yes yes
q add H-7; q set H-7 state=triaged branch=fix/H-7
mode docker down
pj
check "DS-589 AC1 the container not answering holds the spawn" '[ "$(field H-7 state)" = triaged ] && [ "$(calls docker)" = 2 ] && grep -q "health: 1 check(s) failing — database — holding new spawns" <<< "$out"'
check "DS-589 AC1 one item naming the container, told at once" 'grep -qF "health: local database (docker exec acme-pg pg_isready) failed:" <<< "$out" && grep -qF "start Docker and the container acme-pg" <<< "$out" && [[ "$(pushes)" =~ ^health:.+:database$ ]]'
check "DS-1028 AC2 docker answering with no container: no Docker-not-responding hint" 'grep -q "^ps -q$" "$T/calls.docker" && ! grep -q "Docker not responding" <<< "$json"'
# DS-1028: the engine itself hangs, pg_isready and docker ps both, past a 500 ms timeout. A hang lasts
# 30 s and the pass must end within 20, so one probe left running fails it while a loaded runner's slow
# pass does not.
mode docker hang
t0=$(date +%s)
DESK_HEALTH_TIMEOUT_MS=500 pj
t1=$(date +%s)
check "DS-1028 AC3 the hung probe is ended at its timeout and the pass carries on" '[ $((t1 - t0)) -lt 20 ] && [ "$(field H-7 state)" = triaged ] && grep -q "health: 1 check(s) failing — database — holding new spawns" <<< "$out"'
check "DS-1028 AC1 the health line names the engine"  'grep -q "health: 1 check(s) failing — database — .*Docker not responding: restart OrbStack" <<< "$out"'
check "DS-1028 AC1 the stall and the alert name it"    'grep -qF "fix: Docker not responding: restart OrbStack (docker ps timed out)" <<< "$out" && [[ "$(pushes)" =~ ^health:.+:database$ ]] && [[ "$json" == *"Fix: Docker not responding: restart OrbStack"* ]] && ! grep -qF "start Docker and the container" <<< "$json"'
echo colima > "$T/ctx.docker"
DESK_HEALTH_TIMEOUT_MS=500 hj
check "DS-1028 AC1 another engine is named by its context" 'grep -qF "Docker not responding: restart colima" <<< "$out" && ! grep -q OrbStack <<< "$out"'
echo default > "$T/ctx.docker"
DESK_HEALTH_TIMEOUT_MS=500 hj
check "DS-1028 AC1 the default context, which names no engine, says Docker" 'grep -qF "Docker not responding: restart Docker" <<< "$out" && ! grep -qF "restart default" <<< "$out"'
rm -f "$T/ctx.docker"
mode docker ok
pj
check "DS-589 AC2 once it answers the ticket spawns, no answer needed" '[ "$(field H-7 state)" = running ] && grep -q "health: all checks pass (checked now; recovered: database)" <<< "$out" && [ -z "$(pushes)" ]'
q set H-7 state=done
mv "$T/stub/docker" "$T/docker.off"
rm -f "$T/state/health.json"
# The system folders' tools, but not a docker either of them holds (a Linux runner has /usr/bin/docker).
mkdir -p "$T/sysbin"
for f in /usr/bin/* /bin/*; do n="${f##*/}"; [ "$n" = docker ] || [ -e "$T/sysbin/$n" ] || ln -s "$f" "$T/sysbin/$n"; done
json=$(PATH="$T/stub:$T/sysbin" "$(command -v node)" --input-type=module -e 'const { health } = await import(process.argv[1]); const h = await health(); console.log(JSON.stringify({ message: [h.line, ...h.stalls].join("\n"), push: h.push }))' "$B/health.mjs" 2>&1)
out=$(node -e 'console.log(JSON.parse(process.argv[1]).message)' "$json")
check "DS-589 AC6 no docker on PATH: the check fails saying so" 'grep -qF "health: local database (docker exec acme-pg pg_isready) failed: docker not found" <<< "$out"'
mv "$T/docker.off" "$T/stub/docker"
rm -f "$T/state/health.json"

# ---- DS-1128: a stopped container is started again, at most twice a local day ---------------------
starts(){ grep -c "^start acme-pg$" "$T/calls.docker"; }
: > "$T/calls.docker"
q add H-40; q set H-40 state=triaged branch=fix/H-40
mode docker down
pj
check "DS-1128 AC1 the first failure starts nothing"            '[ "$(starts)" = 0 ] && [ "$(field H-40 state)" = triaged ]'
pj
check "DS-1128 AC1 the second failure in a row runs docker start" '[ "$(starts)" = 1 ]'
check "DS-1128 AC1 spawns resume once it answers, that pass"     '[ "$(field H-40 state)" = running ] && grep -qF "health: all checks pass (checked now; started the container acme-pg, restart 1 of 2 today; recovered: database)" <<< "$out"'
q set H-40 state=done
mode docker down; hj; hj
check "DS-1128 a second stop the same day: the second restart"    '[ "$(starts)" = 2 ] && grep -qF "restart 2 of 2 today" <<< "$out"'
q add H-41; q set H-41 state=triaged branch=fix/H-41
mode docker down; pj
check "DS-1128 AC2 past the limit, a new stop's first failing run says so" '[ "$(starts)" = 2 ] && [ "$(field H-41 state)" = triaged ] && [[ "$(pushes)" =~ ^health:[^[:space:]]+:database$ ]] && grep -qF "restarts it again no sooner than tomorrow" <<< "$out"'
pj
check "DS-1128 AC2 two restarts already today: no third, held"   '[ "$(starts)" = 2 ] && [ "$(field H-41 state)" = triaged ] && grep -q "health: 1 check(s) failing — database — holding new spawns (.*restarted 2 times today, its limit" <<< "$out"'
check "DS-1128 AC2 one health item is raised"                    '[[ "$(pushes)" =~ ^health:[^[:space:]]+:database$ ]] && grep -qF "restarts it again no sooner than tomorrow" <<< "$out"'
check "DS-1128 the day's restarts are kept in the repo's state, for every batch" '[ -f "$T/state/db-restarts.json" ] && ! grep -q db_restarts "$T/state/health.json"'
node -e 'const f = process.argv[1]; const h = JSON.parse(require("fs").readFileSync(f, "utf8")); h.day = "2000-01-01"; require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/db-restarts.json"
pj
check "DS-1128 the next local day starts it again"               '[ "$(starts)" = 3 ] && [ "$(field H-41 state)" = running ]'
q set H-41 state=done
rm -f "$T/state/health.json" "$T/state/db-restarts.json"
q add H-42; q set H-42 state=triaged branch=fix/H-42
mode docker down; hj; AUTOPILOT_DRY_RUN=1 pj
check "DS-1128 a dry-run pass starts nothing"                     '[ "$(starts)" = 3 ] && [ ! -f "$T/state/db-restarts.json" ]'
rm -f "$T/state/health.json"
mode docker stuck; hj; pj
check "DS-1128 started but not answering: still held"            '[ "$(starts)" = 4 ] && [ "$(field H-42 state)" = triaged ] && grep -qF "started the container acme-pg, restart 1 of 2 today; it is not answering yet" <<< "$out"'
check "DS-1462 AC2 the restart is named in what desk tried"     'grep -qF "Desk tried: desk started the container acme-pg (docker start), and pg_isready still failed." <<< "$out"'
mode docker ok; hj
q set H-42 state=done
rm -f "$T/state/health.json" "$T/state/db-restarts.json"

# ---- DS-1462 AC1: a remedy first. On WSL, docker not answering (no daemon) starts Docker Desktop through
# interop, found under the automount root wsl.conf moved, not on PATH; with the engine up and the
# database still down, the §4 Local services are started. What it tried is named and recorded.
: > "$T/calls.docker"
mkdir -p "$T/win/c/Program Files/Docker/Docker"
printf '[boot]\nsystemd=true\n[automount]\nroot = %s/win\n' "$T" > "$T/wsl.conf"
DD="$T/win/c/Program Files/Docker/Docker/Docker Desktop.exe"
printf '#!/bin/sh\necho "started $*" >> "%s/calls.desktop"\necho down > "%s/mode.docker"\n' "$T" "$T" > "$DD"; chmod +x "$DD"
# Windows' process list (tasklist.exe, under the same root) without Docker Desktop in it.
mkdir -p "$T/win/c/Windows/System32"; TL="$T/win/c/Windows/System32/tasklist.exe"
printf '#!/bin/sh\necho "INFO: No tasks are running which match the specified criteria."\n' > "$TL"; chmod +x "$TL"
printf 'services: {}\n' > "$T/repo/compose.yaml"
EXTRA='| Local services | `search :8108` |' DBROW="postgres container acme-pg" config yes yes
# DS-1520 AC1: only the installed release's pass starts a Windows program. This checkout's pass is not
# it: Docker Desktop is not started, the pass says why, and the machine log records the refusal.
q add H-47; q set H-47 state=triaged branch=fix/H-47
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pj
check "DS-1520 AC1 a pass not run from the installed release does not start Docker Desktop, and says why" '[ "$(calls desktop)" = 0 ] && [ "$(field H-47 state)" = triaged ] && grep -qF "desk did not start Docker Desktop ($DD): desk'"'"'s code here ($B) is not an installed release" <<< "$out"'
check "DS-1520 AC3 the refusal is in the machine log" 'grep -qF "\"caller\":\"health.mjs startEngine\"" "$T/desk/windows-launches.jsonl" && grep -qF "\"started\":false" "$T/desk/windows-launches.jsonl"'
q set H-47 state=done
rm -f "$T/state/health.json" "$T/state/engine-starts.json"
# The installed release desk's own pass runs from: <DESK_HOME>/releases/r1, which `current` names.
# A copy of this suite's desk bin (this checkout's scripts and its stub worktree setup and spawn).
mkdir -p "$T/desk/releases/r1"; cp -R "$SRC/desk/bin" "$SRC/desk/templates" "$T/desk/releases/r1/"; cp -RL "$T/desk/bin/." "$T/desk/releases/r1/bin/"; ln -sfn releases/r1 "$T/desk/current"
RB="$T/desk/releases/r1/bin"
pjr(){ stale; json=$(node "$RB/pass.mjs" --json 2>/dev/null); out=$(node -e 'console.log(JSON.parse(process.argv[1]).message)' "$json"); }
q add H-43; q set H-43 state=triaged branch=fix/H-43
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pjr
check "DS-1462 AC1/AC4 Docker Desktop is started through interop, under the moved automount root" '[ "$(calls desktop)" = 1 ]'
check "DS-1462 AC1 then the §4 Local services, from the main checkout compose file" 'grep -qxF "compose -f $T/repo/compose.yaml up -d --no-recreate --no-deps search" "$T/calls.docker"'
check "DS-1462 AC1 the remedy works: the ticket spawns that pass" '[ "$(field H-43 state)" = running ] && grep -q "health: all checks pass" <<< "$out"'
check "DS-1462 AC1 the health line records what desk tried and how it went" 'grep -qF "Desk tried: docker did not answer (Cannot connect to the Docker daemon" <<< "$out" && grep -qF "so desk started Docker Desktop ($DD) in the tray (-Autostart) through Windows interop, and docker answered after " <<< "$out" && grep -qF " check(s); desk started the §4 Local services (search)" <<< "$out"'
check "DS-1497 AC3 Docker Desktop is started in the tray (-Autostart), no dashboard brought forward" '[ "$(cat "$T/calls.desktop")" = "started -Autostart" ]'
check "DS-1462 AC1 and health.json keeps it" 'grep -qF "desk started the §4 Local services (search)" "$T/state/health.json"'
check "DS-1520 AC3 the start is in the machine log: the program, the caller, the reason" 'node -e "const l = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\").trim().split(\"\n\").pop()); process.exit(l.started && l.program === process.argv[2] && l.caller === \"health.mjs startEngine\" && /docker did not answer/.test(l.reason) && l.script === process.argv[3] ? 0 : 1)" "$T/desk/windows-launches.jsonl" "$DD" "$RB/pass.mjs"'
q set H-43 state=done
# DS-1497 AC2: Windows' process list (tasklist.exe, under the same root) shows Docker Desktop running:
# desk does not start it again, waits for its daemon, and says so in what it tried.
rm -f "$T/state/health.json" "$T/state/engine-starts.json"
cat > "$TL" <<EOF
#!/bin/sh
echo "\$*" >> "$T/calls.tasklist"
printf '\r\n"Docker Desktop.exe","4242","Console","1","312,000 K"\r\n'
echo down > "$T/mode.docker"
EOF
chmod +x "$TL"
q add H-45; q set H-45 state=triaged branch=fix/H-45
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pjr
check "DS-1497 AC2 tasklist.exe is asked for Docker Desktop.exe" 'grep -qxF "/FI IMAGENAME eq Docker Desktop.exe /FO CSV /NH" "$T/calls.tasklist"'
check "DS-1497 AC2 already running: Docker Desktop is not started again, and the ticket spawns once docker answers" '[ "$(calls desktop)" = 1 ] && [ "$(field H-45 state)" = running ]'
check "DS-1497 AC2 what desk tried says it waited for the daemon instead" 'grep -qF "so Docker Desktop ($DD) was already running (tasklist.exe shows it), so desk did not start it again and waited for its daemon, and docker answered after " <<< "$out"'
q set H-45 state=done
# Not in the list (tasklist's no-match message, in any wording): it is started, in the tray.
printf '#!/bin/sh\necho "INFO: No tasks are running which match the specified criteria."\n' > "$TL"
rm -f "$T/state/health.json"
q add H-46; q set H-46 state=triaged branch=fix/H-46
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pjr
check "DS-1497 AC2 not running: Docker Desktop is started, in the tray" '[ "$(calls desktop)" = 2 ] && [ "$(tail -n 1 "$T/calls.desktop")" = "started -Autostart" ] && [ "$(field H-46 state)" = running ]'
q set H-46 state=done
# DS-1520 AC2: where tasklist.exe cannot tell (not found), Docker Desktop is not started either: desk
# says so and waits for its daemon.
rm -f "$TL" "$T/state/health.json" "$T/state/engine-starts.json"
q add H-48; q set H-48 state=triaged branch=fix/H-48
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pjr
check "DS-1520 AC2 Windows' process list unreadable: Docker Desktop is not started, desk waits and says so" '[ "$(calls desktop)" = 2 ] && [ "$(field H-48 state)" = triaged ] && grep -qF "desk could not tell from Windows'"'"' process list (tasklist.exe not found or failing) whether Docker Desktop ($DD) runs, so it did not start it and waited for its daemon" <<< "$out"'
mode docker ok; hj
q set H-48 state=done
rm -f "$T/state/engine-starts.json"
rm -f "$DD" "$T/state/health.json"
q add H-44; q set H-44 state=triaged branch=fix/H-44
mode docker nodaemon
DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" pj
check "DS-1462 AC1 no Docker Desktop to start: held, the item says what desk tried" '[ "$(field H-44 state)" = triaged ] && [[ "$(pushes)" =~ ^health:.+:database$ ]] && [[ "$json" == *"Desk tried: docker did not answer"*"Docker Desktop.exe was not found under $T/win/c/ to start it"* ]]'
check "DS-1462 AC2 the record holds since when it holds spawns, and its fix" 'node -e "const h = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")); process.exit(h.holding.includes(\"database\") && h.since.database && /start Docker/.test(h.fixes.database) ? 0 : 1)" "$T/state/health.json"'
first=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).since.database)' "$T/state/health.json")
tried=$(node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).results.database.tried))' "$T/state/health.json")
starts_desktop=$(calls desktop)
DESK_WSL=0 hj
check "DS-1462 AC2 a later failing pass keeps the time of the first failure" '[ "$(node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).since.database)" "$T/state/health.json")" = "$first" ]'
check "DS-1462 AC1 off WSL, Docker Desktop is never tried: what desk tried stays the first pass's" '[ "$(calls desktop)" = "$starts_desktop" ] && [ "$(node -e "console.log(JSON.stringify(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).results.database.tried))" "$T/state/health.json")" = "$tried" ]'
check "DS-1462 AC2 a later pass that tries nothing still names what desk tried" 'grep -qF "Docker Desktop.exe was not found under $T/win/c/ to start it" <<< "$out"'
mode docker ok; hj
q set H-44 state=done
: > "$T/calls.docker"; rm -f "$T/state/health.json"
mode docker down; AUTOPILOT_DRY_RUN=1 pj
check "DS-1462 AC1 a dry-run pass starts no §4 Local services" '[ -s "$T/calls.docker" ] && ! grep -q "^compose" "$T/calls.docker"'
mode docker ok; hj
rm -f "$T/repo/compose.yaml" "$T/state/health.json" "$T/state/db-restarts.json" "$T/state/engine-starts.json"

# ---- DS-1800: a §4 Health fixes command runs once per failure streak, then the check again ---------
check "DS-1800 the row takes exactly health's check ids that can hold a spawn" 'node --input-type=module -e "const h = await import(process.argv[1]); const s = await import(process.argv[2]); process.exit(h.CHECKS.map((c) => c.id).filter((id) => !h.HOLDS_NO_SPAWN.has(id)).join() === s.HEALTH_FIX_CHECKS.join() ? 0 : 1)" "$B/health.mjs" "$B/config-schema.mjs"'
: > "$T/calls.docker"
EXTRA='| Health fixes | `database: docker start acme-pg` |' DBROW="postgres container acme-pg" config yes yes
q add H-60; q set H-60 state=triaged branch=fix/H-60
mode docker down; pj
check "DS-1800 AC1 the first failing run runs the configured fix once, then the check again" '[ "$(starts)" = 1 ] && [ "$(grep -c "^exec acme-pg pg_isready$" "$T/calls.docker")" = 2 ]'
check "DS-1800 AC2 it passes: the ticket spawns that pass, nothing is pushed, and the line logs the fix" '[ "$(field H-60 state)" = running ] && [ -z "$(pushes)" ] && grep -qF "health: all checks pass (checked now; fixed: local database, by its §4 Health fixes command (docker start acme-pg), so it holds no spawn)" <<< "$out"'
q set H-60 state=done
# Postgres still starting when docker start returns: it refuses the first two calls, then accepts.
rm -f "$T/state/health.json" "$T/state/db-restarts.json"; : > "$T/calls.docker"
q add H-64; q set H-64 state=triaged branch=fix/H-64
mode docker slow; pj
check "DS-1800 AC1 a database still starting after its fix is asked again until it answers" '[ "$(starts)" = 1 ] && [ "$(grep -c "^exec acme-pg pg_isready$" "$T/calls.docker")" = 4 ]'
check "DS-1800 AC2 so the fix is told as working: the ticket spawns, nothing is pushed" '[ "$(field H-64 state)" = running ] && [ -z "$(pushes)" ] && grep -qF "health: all checks pass (checked now; fixed: local database, by its §4 Health fixes command (docker start acme-pg), so it holds no spawn)" <<< "$out"'
q set H-64 state=done
rm -f "$T/state/health.json" "$T/state/db-restarts.json"; : > "$T/calls.fix"
EXTRA="| Health fixes | \`database: echo ran >> $T/calls.fix\` |" DBROW="postgres container acme-pg" config yes yes
q add H-61; q set H-61 state=triaged branch=fix/H-61
mode docker stuck; pj
check "DS-1800 AC3 a fix that does not clear it: still held, and the stall and push name what desk ran" '[ "$(calls fix)" = 1 ] && [ "$(field H-61 state)" = triaged ] && grep -qF "Desk tried: desk ran its §4 Health fixes command (echo ran >> $T/calls.fix), and the check still failed (" <<< "$out" && [[ "$(pushes)" =~ ^health:.+:database$ ]] && [[ "$json" == *"Desk tried: desk ran its §4 Health fixes command"* ]]'
check "DS-1800 AC1 the run is kept against the streak in health.json" 'node -e "const h = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")); const f = h.fix_runs?.database; process.exit(f && f.since === h.since.database && f.ok === true && f.passed === false ? 0 : 1)" "$T/state/health.json"'
pj
check "DS-1800 AC1 a later run of the same failure runs it no more, and still names it" '[ "$(calls fix)" = 1 ] && [ "$(field H-61 state)" = triaged ] && grep -qF "desk ran its §4 Health fixes command (echo ran >> $T/calls.fix), and the check still failed" <<< "$out"'
mode docker ok; pj
check "DS-1800 the check passing ends the streak: the ticket spawns, and the run is dropped" '[ "$(field H-61 state)" = running ] && ! grep -q fix_runs "$T/state/health.json"'
q set H-61 state=done
q add H-62; q set H-62 state=triaged branch=fix/H-62
mode docker stuck; AUTOPILOT_DRY_RUN=1 pj
check "DS-1800 a dry-run pass runs no fix" '[ "$(calls fix)" = 1 ]'
hj
check "DS-1800 AC1 a new failure runs it again" '[ "$(calls fix)" = 2 ]'
AUTOPILOT_DRY_RUN=1 pj
check "DS-1800 AC1 a dry run after the fix keeps its run in health.json" '[ "$(calls fix)" = 2 ] && grep -q fix_runs "$T/state/health.json"'
pj
check "DS-1800 AC1 so the next real pass of that failure does not run it again" '[ "$(calls fix)" = 2 ] && [ "$(field H-62 state)" = triaged ]'
mode docker ok; hj
q set H-62 state=done
rm -f "$T/state/health.json" "$T/state/db-restarts.json"
# A failure worktree setup found (markFailed) is the streak's first, with no fix run: the next pass both
# restarts the container and runs the fix, and the line still says the container started.
q add H-63; q set H-63 state=triaged branch=fix/H-63
: > "$T/calls.fix"; : > "$T/calls.docker"
mode docker stuck
node --input-type=module -e 'const m = await import(process.argv[1]); m.markFailed("database", "cannot reach Postgres");' "$B/health.mjs"
pj
check "DS-1800 a run that restarts the container and runs the fix says it started the container" '[ "$(starts)" = 1 ] && [ "$(calls fix)" = 1 ] && [ "$(field H-63 state)" = triaged ] && grep -qF "started the container acme-pg, restart 1 of 2 today; it is not answering yet" <<< "$out" && ! grep -qF "could not start the container" <<< "$out"'
mode docker ok; hj
q set H-63 state=done
rm -f "$T/state/health.json" "$T/state/db-restarts.json"
# A server error between two failures of a check is no pass of it: the fix still runs once.
: > "$T/calls.fix"
EXTRA="| Health fixes | \`gh: echo ran >> $T/calls.fix\` |" config yes yes
mode gh out; hj
check "DS-1800 a sign-in's fix runs on its first failing run" '[ "$(calls fix)" = 1 ]'
mode gh server; hj
node -e 'const f = process.argv[1]; const h = JSON.parse(require("fs").readFileSync(f, "utf8")); delete h.backoff; require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/health.json"
# Two passes: a sign-in is told once it has failed two runs in a row, which the server error restarted.
mode gh out; hj; hj
check "DS-1800 AC1 a server error in the middle of a failure does not run it again" '[ "$(calls fix)" = 1 ] && grep -qF "Desk tried: desk ran its §4 Health fixes command" <<< "$out"'
mode gh ok; hj
rm -f "$T/state/health.json"
DBROW="postgres container acme-pg" config yes yes

# AC3/AC4: health passes, then setup itself fails.
q add H-8; q set H-8 state=triaged branch=fix/H-8
q add H-9; q set H-9 state=triaged branch=fix/H-9
echo pgdown > "$T/mode.setup"; : > "$T/calls.setup"
pj
check "DS-589 AC3 setup not reaching Postgres: queued, not parked" '[ "$(field H-8 state)" = triaged ] && [ "$(field H-9 state)" = triaged ] && grep -q "worktree setup could not reach the local database, so it stays queued" <<< "$out" && ! grep -q "worktree setup failed, not spawned" <<< "$out"'
check "DS-589 AC3 the hold starts that pass: one setup, one item"   '[ "$(calls setup)" = 1 ] && grep -q "held, the local database is not answering" <<< "$out" && grep -qF "health: local database (docker exec acme-pg pg_isready) failed: cannot reach Postgres in container acme-pg" <<< "$out" && [[ "$(pushes)" =~ ^health:.+:database$ ]]'
check "DS-589 AC3 the health line says the database holds spawns"    'grep -q "health: 1 check(s) failing — database — holding new spawns" <<< "$out"'
echo ok > "$T/mode.setup"
json=$(node "$B/pass.mjs" --json 2>/dev/null); out=$(node -e 'console.log(JSON.parse(process.argv[1]).message)' "$json")
check "DS-589 AC2 the next pass checks afresh and spawns both"      '[ "$(field H-8 state)" = running ] && [ "$(field H-9 state)" = running ] && grep -q "recovered: database" <<< "$out"'
q set H-8 state=done; q set H-9 state=done
q add H-10; q set H-10 state=triaged branch=fix/H-10
echo other > "$T/mode.setup"
pj
check "DS-589 AC4 any other setup failure parks as today"            '[ "$(field H-10 state)" = parked ] && grep -q "H-10: worktree setup failed, not spawned — FAIL: §4 Install failed twice" <<< "$out" && ! grep -q "local database" <<< "$out"'
check "DS-895 a failed setup parks as a failure, not a question"     '[ "$(node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).tickets[\"H-10\"].park.kind)" "$DESK_QUEUE")" = failure ]'
check "DS-589 a ticket that waited and spawned keeps no wait mark"   '[ "$(field H-8 db_wait)" = null ]'
q set H-10 state=done
q add H-11; q set H-11 state=triaged branch=fix/H-11
echo pgdown > "$T/mode.setup"
pj
check "DS-589 setup not reaching Postgres once: queued"             '[ "$(field H-11 state)" = triaged ]'
pj
check "DS-589 again while the database check answers: parks"        '[ "$(field H-11 state)" = parked ] && grep -q "H-11: worktree setup failed, not spawned — FAIL: cannot reach Postgres in container acme-pg.*the local database check passes" <<< "$out"'
q set H-11 state=done

# ---- DS-572: setup's fetch cannot lock a remote-tracking ref that moved under it -----------------
git init -q --bare "$T/origin.git"; git -C "$T/repo" push -q "$T/origin.git" main:feat/moved
git -C "$T/repo" remote add origin "$T/origin.git"
q add H-12; q set H-12 state=triaged branch=fix/H-12
echo lockonce > "$T/mode.setup"; : > "$T/calls.setup"
pj
check "DS-572 AC1 a stale ref lock: re-fetched, retried once, spawned" '[ "$(field H-12 state)" = running ] && [ "$(calls setup)" = 2 ] && git -C "$T/repo" rev-parse -q --verify refs/remotes/origin/feat/moved >/dev/null && grep -q "H-12: worktree setup could not lock the stale ref refs/remotes/origin/feat/moved; re-fetched origin and the retry set it up" <<< "$out"'
q set H-12 state=done
q add H-13; q set H-13 state=triaged branch=fix/H-13
echo lock > "$T/mode.setup"; : > "$T/calls.setup"
pj
check "DS-572 AC2 the retry fails too: parks with both errors"        '[ "$(field H-13 state)" = parked ] && [ "$(calls setup)" = 2 ] && grep -q "H-13: worktree setup failed, not spawned — first try: error: cannot lock ref .*; re-fetched origin and retried once: error: cannot lock ref" <<< "$out"'
q set H-13 state=done
q add H-14; q set H-14 state=triaged branch=fix/H-14
echo other > "$T/mode.setup"; : > "$T/calls.setup"
pj
check "DS-572 AC3 any other failure: one try, parks as today"          '[ "$(field H-14 state)" = parked ] && [ "$(calls setup)" = 1 ] && grep -q "H-14: worktree setup failed, not spawned — FAIL: §4 Install failed twice" <<< "$out" && ! grep -q "re-fetched" <<< "$out"'
rm -f "$T/mode.setup"
q set H-14 state=done

# ---- DS-577: the reviewer check, against §4 Gate reviewers --------------------------------------
# gh answers `api user` with the login in $T/ghuser, or signed out per $T/mode.ghuser, logging the gh
# config directory it ran with; and `pr view <n>` with $T/fx/<n>.json.
mkdir -p "$T/fx"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$1 \$2" in
  "api user") echo "\${GH_CONFIG_DIR:-default}" >> "$T/calls.ghuser"; echo "\${GH_TOKEN-unset}" >> "$T/calls.ghtoken"
    [ "\$(cat "$T/mode.ghuser" 2>/dev/null || echo ok)" = out ] && { echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4; }
    [ "\$(cat "$T/mode.ghuser" 2>/dev/null || echo ok)" = limit ] && { echo "gh: API rate limit exceeded for user ID 111733264. (HTTP 403)" >&2; exit 1; }
    # Desk's gh wrapper holding the read for an empty bucket (DS-1246): exit 75, no GitHub words.
    [ "\$(cat "$T/mode.ghuser" 2>/dev/null || echo ok)" = held ] && { echo "desk gh wrapper: this background read was not sent" >&2; exit 75; }
    cat "$T/ghuser"; exit 0 ;;
  # Each account's own core reset: the Review account's differs from gh as it stands.
  "api rate_limit") [ "\${GH_CONFIG_DIR:-}" = "$T/gh-pullbot" ] && echo 1795000000 || echo 1700000000; exit 0 ;;
  "pr view") [ -f "$T/fx/\$3.json" ] || exit 1; cat "$T/fx/\$3.json"; exit 0 ;;
  "pr list") echo '[]'; exit 0 ;;
esac
[ "\$1" = auth ] && echo "\$@" >> "$T/calls.gh"
exit 0
EOF
chmod +x "$T/stub/gh"
echo bigbenjoman > "$T/ghuser"
GATE_ROWS='| Gate reviewers | `agent-pullbot` |
| State checks | `Review gate: verdict` |'
# One fresh run of the health checks alone: $json, $out and $rv (the reviewer item's key, or null).
hl(){ rm -f "$T/state/health.json"; hlkeep; }
# The same, over the last run's record.
hlkeep(){ json=$(checks); out=$(node -e 'const v = JSON.parse(process.argv[1]); console.log([v.message, ...v.push.map((p) => p.text)].join("\n"))' "$json"); rv=$(node -e 'console.log(JSON.parse(process.argv[1]).reviewer)' "$json"); }
lastdir(){ tail -n 1 "$T/calls.ghuser"; }

config yes yes; : > "$T/calls.ghuser"
hl
check "DS-577 AC5 Gate reviewers unset: no reviewer check, nothing said" '[ "$(calls ghuser)" = 0 ] && [ "$rv" = null ] && ! grep -qi reviewer <<< "$out" && [ -z "$(pushes)" ]'
EXTRA='| Gate reviewers | `any` |' config yes yes
hl
check "DS-577 AC5 Gate reviewers any: no reviewer check, nothing said"   '[ "$(calls ghuser)" = 0 ] && [ "$rv" = null ] && ! grep -qi reviewer <<< "$out"'

EXTRA="$GATE_ROWS" config yes yes
hl
check "DS-577 AC1 a mismatch is one repo item, health:<slug>:reviewer"  '[[ "$(pushes)" =~ ^health:.+:reviewer$ ]] && [[ "$rv" =~ :reviewer$ ]]'
check "DS-577 AC1 it names both logins"                                  'grep -qF "the review gate counts agent-pullbot; desk posts verdicts as bigbenjoman" <<< "$out"'
check "DS-577 AC1 read from the default gh login with no Review account" '[ "$(lastdir)" = default ]'
check "DS-577 AC3 it holds no spawn"                                     'grep -q "^health: all checks pass" <<< "$out" && grep -q "reviewer failing, holding review and fix tries on PRs red only on a verdict state check, not spawns" <<< "$out"'
check "#881 a mismatch says the review the merge driver needs still goes" 'grep -qF "except the review a head with no clean verdict needs, which the merge driver counts though the gate does not" <<< "$out"'
rvruns(){ node -e 'const h = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const r = h.failing_runs?.reviewer; console.log(r ? `${r.n} ${!!r.since}` : "none")' "$T/state/health.json"; }
check "DS-732 the failing reviewer's runs are kept in failing_runs, with since, for the Health screen" '[ "$(rvruns)" = "1 true" ]'

echo agent-pullbot > "$T/ghuser"
hl
check "DS-577 AC4 the posting login listed: passes, nothing held or said" '[ "$rv" = null ] && [ -z "$(pushes)" ] && ! grep -qi reviewer <<< "$out"'
check "DS-732 a passing reviewer leaves failing_runs" '[ "$(rvruns)" = none ]'

EXTRA="$GATE_ROWS
| Review account | \`agent-pullbot: $T/gh-pullbot\` |" config yes yes
hl
check "DS-577 decision: read as §4 Review account where it is set"      '[ "$(lastdir)" = "$T/gh-pullbot" ] && [ "$rv" = null ]'
GH_TOKEN=person-token hl
check "DS-577 read as §4 Review account with no token in the way, as review-post posts" '[ "$(tail -n 1 "$T/calls.ghtoken")" = unset ] && [ "$(lastdir)" = "$T/gh-pullbot" ] && [ "$rv" = null ]'

mode ghuser out
hl
check "DS-577 AC6 a sign-in failure is a sign-in item, not a mismatch"   '[[ "$(pushes)" =~ ^health:.+:reviewer-signin$ ]] && ! grep -q "desk posts verdicts as" <<< "$out"'
check "DS-577 AC6 it names the sign-in error and its sign-in command"    'grep -qF "To get started with GitHub CLI" <<< "$out" && grep -qF "GH_CONFIG_DIR=$T/gh-pullbot gh auth login" <<< "$out"'
mode ghuser limit
hl
check "DS-969 AC3 the reviewer's API limit used up is noted with its own reset, not told as a sign-in" '[ "$rv" = null ] && [ -z "$(pushes)" ] && ! grep -q "gh auth login" <<< "$out" && grep -qF "reviewer: the GitHub API rate limit is used up, not a sign-in; it resets at 2026-11-18T11:06:40.000Z; not holding review or fix tries" <<< "$out"'
mode ghuser held
hl
check "DS-1246 F1 a reviewer read desk's gh wrapper held (exit 75) is the limit, never a sign-in" '[ "$rv" = null ] && [ -z "$(pushes)" ] && ! grep -q "gh auth login" <<< "$out" && grep -qF "reviewer: the GitHub API rate limit is used up, not a sign-in" <<< "$out"'
mode ghuser ok
EXTRA='| Gate reviewers | `agent pullbot` |' config yes yes
hl
check "DS-577 a row that is not one login per span is told, not guessed" '[[ "$(pushes)" =~ :reviewer$ ]] && grep -q "Refusing to guess" <<< "$out"'
EXTRA='| Gate reviewers | `anya-bot` |' config yes yes
hl
check "DS-577 a login that begins with any is a login, not any"          'grep -qF "the review gate counts anya-bot; desk posts verdicts as agent-pullbot" <<< "$out"'
EXTRA='| Gate reviewers | `any` |' config yes yes
hlkeep
check "DS-577 a reviewer failure no longer configured is not kept by a reused run" '[ "$rv" = null ] && [ "$(node -e "console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\")).reviewer ?? null)" "$T/state/health.json")" = null ]'

# AC2 / AC3 through the pass: H-20's PR is out of draft and red only on its verdict state check.
echo bigbenjoman > "$T/ghuser"
EXTRA="$GATE_ROWS" config yes yes
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ state: "OPEN", url: "https://github.com/acme/widgets/pull/950", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", headRefOid: "a950", headRefName: "fix/H-20", baseRefName: "main", reviews: [], statusCheckRollup: [{ __typename: "CheckRun", name: "tests", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "" }, { __typename: "CheckRun", name: "Review gate", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "" }], commits: [{ oid: "a950", committedDate: "2026-11-10T09:00:00Z" }] }))' "$T/fx/950.json"
jf(){ node -e 'const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).tickets[process.argv[2]]; console.log(JSON.stringify(t?.[process.argv[3]] ?? null))' "$DESK_QUEUE" "$1" "$2"; }
q add H-20; q set H-20 state=done lane=A branch=fix/H-20 result.pr=950
q add H-21; q set H-21 state=triaged branch=fix/H-21
rm -f "$T/state/health.json"; pj
# The stub answers no review-thread read, so an unheld PR's try path says so: its absence proves the
# hold stopped the pass before any review or fix try was weighed.
check "DS-577 AC2 no review or fix try goes to the PR"                  '[ "$(field H-20 state)" = done ] && [ "$(jf H-20 fix)" = null ] && [ "$(jf H-20 stuck)" = null ] && ! grep -qF "PR #950 (H-20): its review threads could not be read" <<< "$out"'
check "DS-577 AC2 it is recorded held by the repo item"                  '[[ "$(jf H-20 gate_hold)" =~ \"item\":\"health:[^\"]+:reviewer\" ]] && grep -qF "H-20: GATE — PR #950 is red only on its review gate, held by health:" <<< "$out"'
check "DS-577 AC3 build workers still spawn"                             '[ "$(field H-21 state)" = running ]'
echo agent-pullbot > "$T/ghuser"
rm -f "$T/state/health.json"; pj
check "DS-577 AC4 once the check passes the hold is lifted"               '[ "$(jf H-20 gate_hold)" = null ] && ! grep -q "H-20: GATE" <<< "$out"'

# ---- DS-1129: the repo's self-hosted runners and deploy workflows, from a runners fixture --------
# Every pass here reads the Actions API afresh, as the shared read (DS-1349, below) is off, and runs
# the checks again while the runner check fails (DS-1399 AC7, below, tests its 10 minutes).
export DESK_RUNNER_READ_TTL_MS=0 DESK_HEALTH_RUNNER_RERUN_MS=0
# gh api answers the Actions reads from $T/actions.<queued|jobs|runners|deploys>.json, logging each
# path, or refuses them all while $T/mode.actions holds out. Runs other than 77 read their jobs from
# $T/actions.jobs.other.json while it exists.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
[ "\$1" = api ] || exit 0
case "\$2" in
  */actions/runners*) f=runners ;;
  */actions/runs/*/jobs*) id=\${2#*/actions/runs/}; id=\${id%%/*}; f=jobs; [ "\$id" != 77 ] && [ -f "$T/actions.jobs.other.json" ] && f=jobs.other ;;
  *actions/runs?status=queued*) f=queued ;;
  *actions/runs?status=in_progress*) f=inprogress ;;
  *actions/runs?branch=*) f=deploys ;;
  *) exit 0 ;;
esac
echo "\$2" >> "$T/calls.actions"
[ -f "$T/actions.delay" ] && sleep "\$(cat "$T/actions.delay")"
# Every jobs read failing while $T/jobs.out exists (DS-1383).
[ "\$f" = jobs ] && [ -f "$T/jobs.out" ] && { echo "gh: HTTP 502" >&2; exit 1; }
# The runner list refused with $T/runners.refused's text while it exists (DS-2117).
[ "\$f" = runners ] && [ -f "$T/runners.refused" ] && { cat "$T/runners.refused" >&2; exit 1; }
# Another batch's health check writing the repo-wide record while this one's read runs.
[ "\$f" = runners ] && [ -f "$T/runner.during" ] && mv "$T/runner.during" "$T/state/runner.json"
[ "\$(cat "$T/mode.actions" 2>/dev/null || echo ok)" = out ] && { echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1; }
cat "$T/actions.\$f.json" 2>/dev/null
exit 0
EOF
chmod +x "$T/stub/gh"
ago(){ node -e 'console.log(new Date(Date.now() - process.argv[1] * 60000).toISOString())' "$1"; }
# queued <minutes> <labels as JSON>: one run queued that long, whose one job asks for those labels.
queued(){
  printf '{"workflow_runs":[{"id":77,"name":"CI","created_at":"%s"}]}\n' "$(ago "$1")" > "$T/actions.queued.json"
  printf '{"jobs":[{"name":"test","status":"queued","labels":%s,"created_at":"%s","html_url":"https://github.com/acme/widgets/actions/runs/77/job/1"}]}\n' "$2" "$(ago "$1")" > "$T/actions.jobs.json"
}
# runners <status|none>: ci-1, labelled self-hosted, linux, arm64, in that status, or no runner at all.
runners(){
  if [ "$1" = none ]; then echo '{"total_count":0,"runners":[]}' > "$T/actions.runners.json"
  else printf '{"runners":[{"name":"ci-1","status":"%s","labels":[{"name":"self-hosted"},{"name":"Linux"},{"name":"ARM64"}]}]}\n' "$1" > "$T/actions.runners.json"; fi
}
# One health run: $out its line, stalls and push texts, $keys its push keys, $hj the health.json record.
ha(){ json=$(checks); out=$(node -e 'const v = JSON.parse(process.argv[1]); console.log([v.message, ...v.push.map((p) => p.text)].join("\n"))' "$json"); keys=$(pushes); }
runner_ok(){ jq -r '.runner.ok' "$T/state/health.json"; }
# The repo-wide record every batch's merge driver reads.
runner_rec(){ jq -r '.ok' "$T/state/runner.json"; }
EXTRA='| Priority | `customfield_10207` `P0=10089` `P1=10090` `P2=10091` `P3=10092` |
| Priorities only you set | `P0` `P1` |' config yes yes
rm -f "$T/state/health.json"

queued 40 '["self-hosted","linux","arm64"]'; runners offline
ha
check "DS-1129 AC1 a job queued 40 min with its runner offline is one repo item naming the runner" '[ "$(tr " " "\n" <<< "$keys" | grep -c "^health:.*:runner$")" = 1 ] && grep -qF "job \"test\" of CI has waited 40 min for a self-hosted runner labelled self-hosted, linux, arm64, and none is online: ci-1 (offline)" <<< "$out" && grep -qF "bring ci-1 back online" <<< "$out"'
check "DS-1129 AC1 it is recorded for the merge driver, and holds no spawn"  '[ "$(runner_ok)" = false ] && [ "$(runner_rec)" = false ] && grep -q "^health: all checks pass" <<< "$out" && grep -qF "merges in this repo paused, not holding spawns" <<< "$out"'
: > "$T/calls.actions"; ha
check "DS-1129 a missing runner is read again on the next pass, not reused" '[ -s "$T/calls.actions" ] && [[ "$keys" =~ :runner ]]'
# health_ago <minutes> [deploy minutes]: the last run's time, and its deploy read's, that long ago.
health_ago(){ node -e 'const f = process.argv[1], m = (n) => new Date(Date.now() - n * 60000).toISOString(); const h = JSON.parse(require("fs").readFileSync(f, "utf8")); h.at = m(process.argv[2]); if (process.argv[3]) h.deploy.checked = m(process.argv[3]); require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/health.json" "$@"; }
unset DESK_HEALTH_RUNNER_RERUN_MS
health_ago 9; : > "$T/calls.actions"; ha
check "DS-1399 AC7 with the runner check failing, a pass 9 minutes after the last run does not run the checks again" '[ ! -s "$T/calls.actions" ] && [[ "$keys" =~ :runner ]] && [ "$(runner_ok)" = false ]'
health_ago 11; ha
check "DS-1399 AC7 once the last run is over 10 minutes old the checks run again" '[ -s "$T/calls.actions" ] && [[ "$keys" =~ :runner ]]'
export DESK_HEALTH_RUNNER_RERUN_MS=0
mode actions out; ha
check "DS-1129 a read that fails keeps the last result, saying so" '[ "$(runner_ok)" = false ] && [[ "$keys" =~ :runner ]] && grep -qF "runner check could not read the repo'\''s Actions (gh api repos/acme/widgets/actions/runs failed: gh: Resource not accessible by integration (HTTP 403); exited 1); keeping its last result" <<< "$out"'
mode actions ok
runners online; ha
check "DS-1129 AC2 the runner back online clears the item"                   '[ "$(runner_ok)" = true ] && [ "$(runner_rec)" = true ] && ! [[ "$keys" =~ :runner ]] && ! grep -q "paused" <<< "$out"'
rm -f "$T/state/health.json"; runners offline; ha; mode actions out
node -e 'const f = process.argv[1]; const h = JSON.parse(require("fs").readFileSync(f, "utf8")); h.runner.checked = new Date(Date.now() - 31 * 60000).toISOString(); require("fs").writeFileSync(f, JSON.stringify(h))' "$T/state/health.json"
rec_before=$(cat "$T/state/runner.json")
ha
check "DS-1129 a missing runner last read 31 minutes ago lapses while reads still fail" '[ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
check "DS-1129 a failed read leaves the repo-wide record as the last good read wrote it" '[ "$(cat "$T/state/runner.json")" = "$rec_before" ]'
mode actions ok
rm -f "$T/state/health.json"; mv "$T/actions.queued.json" "$T/actions.inprogress.json"; ha
check "DS-1129 a job still queued in a run already in progress counts" '[[ "$keys" =~ :runner ]] && [ "$(runner_ok)" = false ]'
mv "$T/actions.inprogress.json" "$T/actions.queued.json"; runners online

# More runs waiting 15 minutes or more than the check reads jobs for: 31 older in-progress runs whose
# jobs all started, and run 77, queued, holding the stuck job.
node -e 'const at = new Date(Date.now() - 60 * 60000).toISOString(); console.log(JSON.stringify({ workflow_runs: Array.from({ length: 31 }, (_, i) => ({ id: i + 1, name: "Long", created_at: at })) }))' > "$T/actions.inprogress.json"
printf '{"jobs":[{"name":"build","status":"in_progress","labels":["self-hosted","linux","arm64"],"created_at":"%s"}]}\n' "$(ago 60)" > "$T/actions.jobs.other.json"
rm -f "$T/state/health.json"; runners offline; ha
check "DS-1129 a queued run is read before older in-progress runs past the cut" '[[ "$keys" =~ :runner ]] && [ "$(runner_ok)" = false ] && [ "$(runner_rec)" = false ]'
rec_before=$(cat "$T/state/runner.json")
rm -f "$T/actions.queued.json"; ha
check "DS-1129 a read cut short that finds no stuck job is unread, never ok, so the pause holds" '[ "$(runner_ok)" = false ] && [[ "$keys" =~ :runner ]] && [ "$(cat "$T/state/runner.json")" = "$rec_before" ] && grep -qF "runner check could not read the repo'\''s Actions (read the jobs of only the oldest 5 of 31 runs waiting 15 minutes or more); keeping its last result" <<< "$out"'
runners online; ha
check "DS-1129 AC2 a read cut short clears the pause once the missing runner is back online" '[ "$(runner_ok)" = true ] && [ "$(runner_rec)" = true ] && ! [[ "$keys" =~ :runner ]]'
# Two missing runners: run 77 holds an arm64 job (older) and an x64 job, each with its runner offline.
# runners2 <arm64 status> <x64 status>: ci-1 labelled arm64 and ci-2 labelled x64.
runners2(){ printf '{"runners":[{"name":"ci-1","status":"%s","labels":["self-hosted","linux","arm64"]},{"name":"ci-2","status":"%s","labels":["self-hosted","linux","x64"]}]}\n' "$1" "$2" > "$T/actions.runners.json"; }
printf '{"workflow_runs":[{"id":77,"name":"CI","created_at":"%s"}]}\n' "$(ago 50)" > "$T/actions.queued.json"
printf '{"jobs":[{"name":"arm","status":"queued","labels":["self-hosted","linux","arm64"],"created_at":"%s"},{"name":"x86","status":"queued","labels":["self-hosted","linux","x64"],"created_at":"%s"}]}\n' "$(ago 50)" "$(ago 40)" > "$T/actions.jobs.json"
rm -f "$T/state/health.json"; runners2 offline offline; ha
check "DS-1129 two missing runners record both label sets" '[ "$(runner_rec)" = false ] && [ "$(jq -c .blocked "$T/state/runner.json")" = "[[\"self-hosted\",\"linux\",\"arm64\"],[\"self-hosted\",\"linux\",\"x64\"]]" ]'
# A read cut short that finds only the arm64 job (the x64 one now past the cut) keeps both sets, even
# while the x64 runner is online for that read.
printf '{"jobs":[{"name":"arm","status":"queued","labels":["self-hosted","linux","arm64"],"created_at":"%s"}]}\n' "$(ago 50)" > "$T/actions.jobs.json"
runners2 offline online; ha
check "DS-1129 a read cut short that finds one stuck set keeps the other held set" '[ "$(runner_rec)" = false ] && [ "$(jq -c .blocked "$T/state/runner.json")" = "[[\"self-hosted\",\"linux\",\"arm64\"],[\"self-hosted\",\"linux\",\"x64\"]]" ]'
rm -f "$T/actions.queued.json"; runners2 online offline; ha
check "DS-1129 a read cut short keeps the pause while a second held runner is still offline" '[ "$(runner_ok)" = false ] && [ "$(runner_rec)" = false ] && [[ "$keys" =~ :runner ]]'
runners2 online online; ha
check "DS-1129 a read cut short clears the pause once every held runner is back online" '[ "$(runner_ok)" = true ] && [ "$(runner_rec)" = true ] && ! [[ "$keys" =~ :runner ]]'
# This batch holds only arm64, while the repo-wide record another batch wrote holds x64 too: a cut read
# that finds no stuck job keeps the pause until the x64 runner is back as well.
printf '{"workflow_runs":[{"id":77,"name":"CI","created_at":"%s"}]}\n' "$(ago 50)" > "$T/actions.queued.json"
rm -f "$T/state/health.json"; runners2 offline offline; ha
jq -c --arg t "$(ago 1)" '.blocked = [["self-hosted","linux","arm64"],["self-hosted","linux","x64"]] | .checked = $t' "$T/state/runner.json" > "$T/runner.other" && mv "$T/runner.other" "$T/state/runner.json"
rec_before=$(cat "$T/state/runner.json")
rm -f "$T/actions.queued.json"; runners2 online offline; ha
check "DS-1129 a read cut short keeps a set only another batch holds, so the repo-wide pause stays" '[ "$(runner_ok)" = false ] && [[ "$keys" =~ :runner ]] && [ "$(cat "$T/state/runner.json")" = "$rec_before" ]'
runners2 online online; ha
check "DS-1129 a read cut short lifts another batch'\''s pause once its held runner is back online" '[ "$(runner_ok)" = true ] && [ "$(runner_rec)" = true ] && ! [[ "$keys" =~ :runner ]]'
# Another batch writes an x64 pause while this batch's read runs: an ok read never weighed it, so it
# leaves it in place, and the next read, which does, lifts it once both runners are online.
printf '{"workflow_runs":[{"id":77,"name":"CI","created_at":"%s"}]}\n' "$(ago 50)" > "$T/actions.queued.json"
rm -f "$T/state/health.json"; runners2 offline online; ha
jq -c --arg t "$(ago 1)" '.blocked = [["self-hosted","linux","arm64"],["self-hosted","linux","x64"]] | .checked = $t' "$T/state/runner.json" > "$T/runner.during"
rec_before=$(cat "$T/runner.during")
rm -f "$T/actions.queued.json"; runners2 online offline; ha
check "DS-1129 an ok read leaves a pause another batch wrote while it ran" '[ ! -f "$T/runner.during" ] && [ "$(runner_ok)" = true ] && [ "$(cat "$T/state/runner.json")" = "$rec_before" ]'
rm -f "$T/state/health.json"; runners2 online online; ha
check "DS-1129 the next read weighs that pause and lifts it once its runner is online" '[ "$(runner_rec)" = true ]'
# A missing runner found while another batch writes its own pause keeps that pause'\''s label set too.
printf '{"workflow_runs":[{"id":77,"name":"CI","created_at":"%s"}]}\n' "$(ago 50)" > "$T/actions.queued.json"
jq -c --arg t "$(ago 1)" '.ok = false | .blocked = [["self-hosted","linux","x64"]] | .checked = $t' "$T/state/runner.json" > "$T/runner.during"
rm -f "$T/state/health.json"; runners2 offline online; ha
check "DS-1129 a missing runner written over another batch'\''s new pause keeps both label sets" '[ "$(runner_rec)" = false ] && [ "$(jq -c .blocked "$T/state/runner.json")" = "[[\"self-hosted\",\"linux\",\"arm64\"],[\"self-hosted\",\"linux\",\"x64\"]]" ]'
rm -f "$T/actions.inprogress.json" "$T/actions.jobs.other.json"; queued 40 '["self-hosted","linux","arm64"]'; runners online

rm -f "$T/state/health.json"; runners none; ha
check "DS-1129 no runner registered with the job'\''s labels is named as such" '[[ "$keys" =~ :runner ]] && grep -qF "none is online: no runner registered on acme/widgets with those labels" <<< "$out" && grep -qF "register a runner labelled self-hosted, linux, arm64 on acme/widgets" <<< "$out"'
rm -f "$T/state/health.json"; queued 10 '["self-hosted","linux","arm64"]'; ha
check "DS-1129 a job queued under 15 minutes is no item"                     '! [[ "$keys" =~ :runner ]] && [ "$(runner_ok)" = true ]'
rm -f "$T/state/health.json"; queued 40 '["ubuntu-latest"]'; ha
check "DS-1129 a job waiting on a GitHub-hosted runner is no item"           '! [[ "$keys" =~ :runner ]]'
rm -f "$T/state/health.json"; queued 40 '["self-hosted","linux","arm64"]'; runners online; ha
check "DS-1129 an online runner with the job'\''s labels, busy, is no item"  '! [[ "$keys" =~ :runner ]]'
rm -f "$T/actions.queued.json"

# ---- DS-2012: only a runner a §4 Required check needs pauses the repo ------------------------------
# The stub also answers the run's workflow file at its commit from $T/wf.yml, and none once that is gone.
WF_SHA=0123456789abcdef0123456789abcdef01234567; WF_BLOB=89abcdef0123456789abcdef0123456789abcdef
cp "$T/stub/gh" "$T/stub/gh.actions"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$*" in
  *contents/.github/workflows/ci.yml*) cat "$T/wf.yml"; exit ;;
  *contents/.github/workflows*) [ -f "$T/wf.yml" ] && echo "\$(cat "$T/wf.blob") .github/workflows/ci.yml"; exit 0 ;;
esac
exec "$T/stub/gh.actions" "\$@"
EOF
wf_blob(){ echo "$1" > "$T/wf.blob"; }
wf_blob "$WF_BLOB"
# waits_for <job> <sha> [minutes]: PR 4933's run of ci.yml at that commit, queued that long (40), whose <job> waits on vera.
waits_for(){
  printf '{"workflow_runs":[{"id":77,"name":"CI","path":".github/workflows/ci.yml","head_sha":"%s","pull_requests":[{"number":4933}],"created_at":"%s"}]}\n' "$2" "$(ago "${3:-40}")" > "$T/actions.queued.json"
  printf '{"jobs":[{"name":"%s","status":"queued","labels":["self-hosted","vera"],"created_at":"%s"}]}\n' "$1" "$(ago "${3:-40}")" > "$T/actions.jobs.json"
}
EXTRA='| Required checks | `tests` |' config yes yes
cat > "$T/wf.yml" <<'EOF'
on: pull_request
jobs:
  build:
    runs-on: [self-hosted, vera]
  tests:
    needs: [build]
    runs-on: ubuntu-latest
  walk:
    name: VERA walks the preview
    runs-on: [self-hosted, vera]
EOF
rm -f "$T/state/health.json" "$T/state/runner.json"; runners offline
waits_for 'VERA walks the preview' "$WF_SHA"; ha
check "DS-2012 AC1 a missing runner no required check needs pauses nothing and pushes nothing" '[ "$(runner_ok)" = true ] && [ "$(runner_rec)" = true ] && ! [[ "$keys" =~ :runner ]] && ! grep -q "paused" <<< "$out" && grep -qF "no online self-hosted runner labelled self-hosted, vera (no runner registered on acme/widgets with those labels), which no §4 Required check needs: only the PRs waiting on it hold" <<< "$out"'
check "DS-2012 AC4 it is recorded with its labels, since when, and the PR waiting on it" 'jq -e --arg s "$(jq -r .jobs[0].created_at "$T/actions.jobs.json")" ".offline == [{labels: \"self-hosted, vera\", required: false, runner: \"no runner registered on acme/widgets with those labels\", names: [], since: \$s, jobs: [{job: \"VERA walks the preview\", workflow: \"CI\", run: 77, prs: [4933], since: \$s}]}] and .offline_at == .checked" "$T/state/runner.json" >/dev/null'
first=$(jq -r '.offline[0].since' "$T/state/runner.json"); waits_for 'VERA walks the preview' "$WF_SHA"
jq --arg a "$(ago 20)" '.jobs[0].created_at = $a' "$T/actions.jobs.json" > "$T/jobs.later" && mv "$T/jobs.later" "$T/actions.jobs.json"; rm -f "$T/state/health.json"; ha
check "DS-2012 AC4 a newer job on the same missing runner keeps the earlier time" '[ "$(jq -r .offline[0].since "$T/state/runner.json")" = "$first" ]'
waits_for build "$WF_SHA"; rm -f "$T/state/health.json"; ha
check "DS-2012 AC3 a stuck job a required check needs through needs: pauses the repo" '[ "$(runner_ok)" = false ] && [ "$(runner_rec)" = false ] && [[ "$keys" =~ :runner ]] && grep -qF "merges in this repo paused" <<< "$out" && [ "$(jq -r .offline[0].required "$T/state/runner.json")" = true ]'
waits_for tests "$WF_SHA"; rm -f "$T/state/health.json"; ha
check "DS-2012 AC3 so does the required check'\''s own job" '[ "$(runner_rec)" = false ]'
mv "$T/wf.yml" "$T/wf.away"; waits_for 'VERA walks the preview' "fedcba9876543210fedcba9876543210fedcba98"; rm -f "$T/state/health.json" "$T/state/runner.json"; ha
check "DS-2012 AC3 a job whose workflow cannot be read pauses the repo, as before" '[ "$(runner_rec)" = false ] && [[ "$keys" =~ :runner ]]'
mv "$T/wf.away" "$T/wf.yml"
# More runs waiting than the check reads jobs for: the read is cut short, yet the runner it found is listed.
waits_for 'VERA walks the preview' "$WF_SHA"
jq -c '.workflow_runs = [range(70; 78) as $i | .workflow_runs[0] + {id: $i}]' "$T/actions.queued.json" > "$T/queued.many" && mv "$T/queued.many" "$T/actions.queued.json"
cp "$T/actions.jobs.json" "$T/actions.jobs.other.json"; rm -f "$T/state/health.json" "$T/state/runner.json"; ha
check "DS-2012 AC4 a read cut short still lists the runner, and pauses nothing" '[ "$(runner_ok)" = null ] && [ "$(jq -r "(.ok | tostring), .offline[0].labels, (.offline[0].jobs | length)" "$T/state/runner.json" | tr "\n" "|")" = "null|self-hosted, vera|5|" ]'
check "DS-2012 AC4 it says how many waiting runs it left unread, and the PRs they are for" '[ "$(jq -c ".offline[0].unread" "$T/state/runner.json")" = "{\"runs\":3,\"prs\":[4933]}" ]'
rm -f "$T/actions.jobs.other.json" "$T/actions.queued.json" "$T/state/health.json"; ha
check "DS-2012 AC4 a whole read with no job waiting drops it" '[ "$(runner_rec)" = true ] && [ "$(jq -r ".offline // \"gone\"" "$T/state/runner.json")" = gone ]'
# ---- DS-2117: GitHub refuses the runner list, so the queued jobs say whether a runner is offline ----
fresh(){ rm -f "$T/state/health.json" "$T/state/runner.json"; ha; }
why(){ jq -r '.runner.why' "$T/state/health.json"; }
echo 'gh: Not Found (HTTP 404)' > "$T/runners.refused"
waits_for 'VERA walks the preview' "$WF_SHA" 180; fresh
oldest=$(jq -r '.jobs[0].created_at[0:16] | sub("T"; " ")' "$T/actions.jobs.json")Z
check "DS-2117 AC1 AC4 a 404 runner list and a job queued 3 hours fail the check, naming the label, the count and the oldest time" '[ "$(runner_ok)" = false ] && grep -qF "has waited 180 min for a self-hosted runner labelled self-hosted, vera, and none has taken it: 1 job(s) queued for that runner, the oldest since $oldest" <<< "$(why)" && grep -qF "HTTP 404" <<< "$(why)"'
check "DS-2117 AC1 it is the repo'\''s runner item, and pauses no merge where no required check needs that runner" '[[ "$keys" =~ :runner-waiting ]] && ! grep -q "paused" <<< "$out" && grep -qF "bring the runner labelled self-hosted, vera back online" <<< "$out" && [ "$(jq -c "[.ok, .pauses, .offline[0].labels, .offline[0].required]" "$T/state/runner.json")" = "[false,false,\"self-hosted, vera\",false]" ]'
waits_for 'VERA walks the preview' "$WF_SHA" 20; ha
check "DS-2117 AC3 with no job queued past the threshold the check is unknown again and raises nothing" '[ "$(runner_ok)" = null ] && [ "$(runner_rec)" = null ] && ! [[ "$keys" =~ :runner ]] && [ "$(jq -r ".offline // \"gone\"" "$T/state/runner.json")" = gone ]'
export DESK_RUNNER_UNLISTED_WAIT_MS=$((10 * 60000)); fresh; unset DESK_RUNNER_UNLISTED_WAIT_MS
check "DS-2117 AC1 the threshold can be set" '[ "$(runner_ok)" = false ]'
# A job a required check needs joins an older one on the same runner that none does.
waits_for 'VERA walks the preview' "$WF_SHA" 180; fresh
oldest=$(jq -r '.jobs[0].created_at[0:16] | sub("T"; " ")' "$T/actions.jobs.json")Z
jq -c --arg t "$(ago 40)" '.jobs += [.jobs[0] + {name: "build", created_at: $t}]' "$T/actions.jobs.json" > "$T/jobs.both" && mv "$T/jobs.both" "$T/actions.jobs.json"; ha
check "DS-2117 AC1 the count and the oldest time take in the jobs no required check needs" '[ "$(runner_ok)" = false ] && grep -qF "2 job(s) queued for that runner, the oldest since $oldest" <<< "$(why)"'
check "DS-2117 a pause that starts after the runner was told offline is a push of its own" '[[ "$keys" =~ :runner ]] && ! [[ "$keys" =~ :runner-waiting ]] && grep -qF "merges in this repo are paused" <<< "$out"'
waits_for build "$WF_SHA" 180; fresh
check "DS-2117 a runner a required check needs pauses the repo'\''s merges" '[ "$(runner_ok)" = false ] && [ "$(jq -c "[.ok, .pauses]" "$T/state/runner.json")" = "[false,null]" ] && grep -qF "merges in this repo are paused" <<< "$out"'
waits_for build "$WF_SHA" 20; ha
check "DS-2117 AC3 that pause lifts too once no job is queued past the threshold" '[ "$(runner_rec)" = null ] && [ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
# A runner on another run's job of that workflow is up: the job queued behind it waits its turn.
waits_for 'VERA walks the preview' "$WF_SHA" 180
jq -c '.workflow_runs[0].id = 78' "$T/actions.queued.json" > "$T/actions.inprogress.json"
printf '{"jobs":[{"name":"VERA walks the preview","status":"in_progress","runner_name":"vera-1","labels":["self-hosted","vera"],"created_at":"%s"}]}\n' "$(ago 190)" > "$T/actions.jobs.other.json"
fresh
check "DS-2117 a job queued behind one its runner is on is not an offline runner" '[ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
# The same with eight queued runs, which are read first and take every job read, and the run in progress
# another workflow's: it is read as well.
jq -c '.workflow_runs[0].path = ".github/workflows/nightly.yml"' "$T/actions.inprogress.json" > "$T/nightly" && mv "$T/nightly" "$T/actions.inprogress.json"
jq -c '.workflow_runs = [range(70; 78) as $i | .workflow_runs[0] + {id: $i}]' "$T/actions.queued.json" > "$T/queued.many" && mv "$T/queued.many" "$T/actions.queued.json"
cp "$T/actions.jobs.json" "$T/jobs.waiting"; mv "$T/actions.jobs.other.json" "$T/jobs.on"
cat > "$T/stub/gh.per-run" <<EOF
#!/bin/sh
case "\$*" in *actions/runs/78/jobs*) cat "$T/jobs.on"; exit ;; esac
exec "$T/stub/gh.contents" "\$@"
EOF
chmod +x "$T/stub/gh.per-run"; mv "$T/stub/gh" "$T/stub/gh.contents"; mv "$T/stub/gh.per-run" "$T/stub/gh"
fresh
check "DS-2117 another workflow'\''s run in progress past the cut still shows its runner is up" '[ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
mv "$T/actions.inprogress.json" "$T/nightly"; jq -c '.jobs[0].name = "build"' "$T/jobs.waiting" > "$T/actions.jobs.json"; fresh
paused=$(runner_rec); mv "$T/nightly" "$T/actions.inprogress.json"; ha
check "DS-2117 a read cut short lifts the pause once the held runner is seen at work" '[ "$paused" = false ] && [ "$(runner_rec)" = null ] && [ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
cp "$T/jobs.waiting" "$T/actions.jobs.json"; rm -f "$T/actions.inprogress.json"; fresh
check "DS-2117 AC1 a read cut short still fails, saying how many runs it left unread" '[ "$(runner_ok)" = false ] && grep -qF "5 job(s) queued for that runner" <<< "$(why)" && grep -qF "3 more waiting run(s) had their jobs left unread" <<< "$(why)"'
mv "$T/stub/gh.contents" "$T/stub/gh"
waits_for 'VERA walks the preview' "$WF_SHA" 180
echo 'gh: Resource not accessible by integration (HTTP 403)' > "$T/runners.refused"; fresh
check "DS-2117 AC1 a 403 is judged by the jobs too" '[ "$(runner_ok)" = false ]'
for e in 'gh: API rate limit exceeded for user ID 1 (HTTP 403)' 'gh: You have exceeded a secondary rate limit (HTTP 403)' 'gh: HTTP 502'; do
  echo "$e" > "$T/runners.refused"; fresh
  check "DS-2117 a runner list that failed another way is unread, as before: $e" '[ "$(runner_ok)" = null ] && ! [[ "$keys" =~ :runner ]]'
done
rm -f "$T/runners.refused" "$T/actions.queued.json" "$T/jobs.waiting" "$T/jobs.on"
mv "$T/stub/gh.actions" "$T/stub/gh"
EXTRA='| Priority | `customfield_10207` `P0=10089` `P1=10090` `P2=10091` `P3=10092` |
| Priorities only you set | `P0` `P1` |' config yes yes
rm -f "$T/state/health.json" "$T/state/runner.json"

# AC3: the latest run of a deploy workflow on the default branch failed.
deploys(){ printf '{"workflow_runs":[%s]}\n' "$1" > "$T/actions.deploys.json"; }
DEP_FAIL='{"workflow_id":5,"name":"Deploy production","path":".github/workflows/deploy.yml","event":"push","head_sha":"abc1234567890","conclusion":"failure","created_at":"2026-11-30T10:00:00Z","html_url":"https://github.com/acme/widgets/actions/runs/900"}'
DEP_OLD='{"workflow_id":5,"name":"Deploy production","path":".github/workflows/deploy.yml","event":"push","head_sha":"0001112223334","conclusion":"success","created_at":"2026-11-29T10:00:00Z","html_url":"https://github.com/acme/widgets/actions/runs/800"}'
CI_FAIL='{"workflow_id":6,"name":"CI","path":".github/workflows/ci.yml","event":"push","head_sha":"abc1234567890","conclusion":"failure","created_at":"2026-11-30T10:00:00Z","html_url":"https://github.com/acme/widgets/actions/runs/901"}'
rm -f "$T/state/health.json"; deploys "$DEP_FAIL,$DEP_OLD,$CI_FAIL"; ha
draft=$(node -e 'const v = JSON.parse(process.argv[1]); console.log(JSON.stringify(v.push.filter((p) => /:deploy:/.test(p.key)).map((p) => p.draft)))' "$json")
check "DS-1129 AC3 a failed deploy on the default branch queues one follow-up draft, keyed by workflow and head" '[ "$(tr " " "\n" <<< "$keys" | grep -c ":deploy:")" = 1 ] && tr " " "\n" <<< "$keys" | grep -q "^health:.*:deploy:5:abc1234567890$"'
check "DS-1129 AC3 the draft carries its summary, the second priority, the workflow and the run" '[ "$(jq -r ".[0] | [.summary, .priority, .workflow, .run] | join(\"|\")" <<< "$draft")" = "Deploy failing on main: Deploy production at abc123456|P2|Deploy production|https://github.com/acme/widgets/actions/runs/900" ] && grep -qF "at P2, naming the workflow and run" <<< "$out"'
DEP_FIXED='{"workflow_id":5,"name":"Deploy production","path":".github/workflows/deploy.yml","event":"push","head_sha":"fff1234567890","conclusion":"success","created_at":"2026-11-30T11:00:00Z","html_url":"https://github.com/acme/widgets/actions/runs/950"}'
rm -f "$T/state/health.json"; deploys "$DEP_FIXED,$DEP_FAIL,$CI_FAIL"; ha
check "DS-1129 a later deploy run that passed leaves no item"                '! [[ "$keys" =~ :deploy: ]]'
# DS-1399 AC6: when the checks run again, a deploy read under 10 minutes old is used rather than read.
rm -f "$T/state/health.json"; deploys "$DEP_FAIL,$DEP_OLD,$CI_FAIL"; ha
health_ago 16 9; : > "$T/calls.actions"; ha
check "DS-1399 AC6 a deploy read 9 minutes old is used again while the rest of the checks run" '[ "$(grep -c "runs?branch=" "$T/calls.actions")" = 0 ] && grep -q "runs?status=queued" "$T/calls.actions" && [[ "$keys" =~ :deploy:5:abc1234567890 ]]'
health_ago 16 11; : > "$T/calls.actions"; ha
check "DS-1399 AC6 one over 10 minutes old is read again" '[ "$(grep -c "runs?branch=" "$T/calls.actions")" = 1 ]'
rm -f "$T/state/health.json" "$T/actions.deploys.json" "$T/actions.runners.json" "$T/actions.jobs.json"

# ---- DS-1349: one Actions read per repo per 10 minutes, shared by every batch ---------------------
unset DESK_RUNNER_READ_TTL_MS
# hb <batch> [minutes]: one health run as that batch of the repo, its clock that many minutes ahead.
hb(){ DESK_AUTOPILOT_STATE="$T/state/batches/$1" node --input-type=module -e 'const { health } = await import(process.argv[1]); await health({ now: Date.now() + Number(process.argv[2]) * 60000 })' "$B/health.mjs" "${2:-0}" > /dev/null; }
hb_ok(){ jq -r '.runner.ok' "$T/state/batches/$1/health.json"; }
reads(){ grep -c "$1" "$T/calls.actions"; }
# DS-1714: ghost runs older than 7 days cannot consume the five job reads or leave the check unread.
queued 20 '["self-hosted","linux","arm64"]'; runners offline
jq --arg at "$(ago 11520)" '.workflow_runs += [range(1; 7) | {id: ., name: "Ghost", created_at: $at}]' "$T/actions.queued.json" > "$T/actions.ghosts"
mv "$T/actions.ghosts" "$T/actions.queued.json"
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1714 AC1 eight-day runs spend no job reads while a 20-minute runner wait is found" '[ "$(reads "/jobs")" = 1 ] && grep -q "/runs/77/jobs" "$T/calls.actions" && [ "$(hb_ok b1)" = false ] && [ "$(jq -r .runner.why "$T/state/batches/b1/health.json")" = "job \"test\" of CI has waited 20 min for a self-hosted runner labelled self-hosted, linux, arm64, and none is online: ci-1 (offline)" ]'
jq '.workflow_runs |= map(select(.id != 77))' "$T/actions.queued.json" > "$T/actions.ghosts"
mv "$T/actions.ghosts" "$T/actions.queued.json"
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1714 AC2 only eight-day runs is fine, naming every skipped id without reading jobs" '[ "$(hb_ok b1)" = true ] && [ "$(reads "/jobs")" = 0 ] && [ "$(jq -r .runner.why "$T/state/batches/b1/health.json")" = "skipped runs queued over 7 days: 1, 2, 3, 4, 5, 6" ]'
rm -f "$T/state/batches/b2/health.json"; hb b2 2
check "DS-1714 a stored read also skips ghost runs without topping up their jobs" '[ "$(hb_ok b2)" = true ] && [ "$(reads "/jobs")" = 0 ] && [ "$(reads "runs?status=queued")" = 1 ] && [ "$(jq -r .runner.why "$T/state/batches/b2/health.json")" = "skipped runs queued over 7 days: 1, 2, 3, 4, 5, 6" ]'
node -e 'console.log(JSON.stringify({ workflow_runs: [15, 20, 30, 60, 8640, 10079].map((minutes, i) => ({ id: i + 1, name: "CI", created_at: new Date(Date.now() - minutes * 60000).toISOString() })) }))' > "$T/actions.queued.json"
echo '{"jobs":[]}' > "$T/actions.jobs.other.json"
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1714 AC3 runs from 15 minutes to just under 7 days still take the oldest five reads" '[ "$(reads "/jobs")" = 5 ] && [ "$(jq -c .read.jobsOf "$T/state/runner.json")" = "[6,5,4,3,2]" ] && [ "$(hb_ok b1)" = null ]'
rm -f "$T/actions.jobs.other.json" "$T/state/batches/b1/health.json" "$T/state/batches/b2/health.json"
rm -f "$T/state/runner.json"; queued 40 '["self-hosted","linux","arm64"]'; runners offline; : > "$T/calls.actions"
hb b1; hb b2 2; hb b3 5; hb b4 9
check "DS-1349 AC1 four batches within 10 minutes read the repo's runs once" '[ "$(reads "runs?status=queued")" = 1 ] && [ "$(reads "runs?status=in_progress")" = 1 ] && [ "$(reads "/jobs")" = 1 ] && [ "$(reads "/runners")" = 1 ]'
check "DS-1349 AC4 a stored missing runner keeps every batch's merges paused" '[ "$(hb_ok b1)" = false ] && [ "$(hb_ok b2)" = false ] && [ "$(hb_ok b4)" = false ] && [ "$(runner_rec)" = false ]'
check "DS-1349 the stored read sits beside the finding in runner.json" '[ "$(jq -r "(.read.runs | length), (.read.jobsOf | length), (.read.jobs | length), (.read.runners | length)" "$T/state/runner.json" | tr "\n" " ")" = "1 1 1 1 " ]'
check "DS-1349 a finding from a stored read is dated by that read, which the merge driver counts its 30 minutes from" '[ "$(jq -r .runner.checked "$T/state/batches/b4/health.json")" = "$(jq -r .read.at "$T/state/runner.json")" ] && [ "$(jq -r .checked "$T/state/runner.json")" = "$(jq -r .read.at "$T/state/runner.json")" ]'
read_at=$(jq -r .read.at "$T/state/runner.json")
rm -f "$T/state/batches/b1/health.json"; hb b1 11
check "DS-1349 AC2 a read older than 10 minutes is read again and stored with its time" '[ "$(reads "runs?status=queued")" = 2 ] && [ "$(jq -r .read.at "$T/state/runner.json")" != "$read_at" ] && [ "$(hb_ok b1)" = false ]'
runners online; : > "$T/calls.actions"
rm -f "$T/state/batches/b2/health.json"; hb b2 12
check "DS-1349 a pass within 10 minutes of the last read uses it, the runner state it found included" '[ "$(reads "runs?status=")" = 0 ] && [ "$(reads "/runners")" = 0 ] && [ "$(hb_ok b2)" = false ]'
# AC3: 31 runs waiting: 30 in progress for an hour, whose jobs all started, and run 77 queued.
node -e 'const at = new Date(Date.now() - 60 * 60000).toISOString(); console.log(JSON.stringify({ workflow_runs: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: "Long", created_at: at })) }))' > "$T/actions.inprogress.json"
printf '{"jobs":[{"name":"build","status":"in_progress","labels":["self-hosted","linux","arm64"],"created_at":"%s"}]}\n' "$(ago 60)" > "$T/actions.jobs.other.json"
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1349 AC3 jobs are read for at most the oldest 5 runs, the rest unread" '[ "$(reads "/jobs")" = 5 ] && [ "$(jq -r "(.read.jobsOf | length), (.read.runs | length)" "$T/state/runner.json" | tr "\n" " ")" = "5 31 " ] && grep -q "/runs/77/jobs" "$T/calls.actions" && [ "$(hb_ok b1)" = null ]'
# A queued run 6 minutes old, which will wait 15 within the read's 10, takes no job read from the
# oldest runs that have waited already.
queued 6 '["self-hosted","linux","arm64"]'
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1349 AC3 runs that have waited 15 minutes take the 5 job reads before younger ones" '[ "$(reads "/jobs")" = 5 ] && ! grep -q "/runs/77/jobs" "$T/calls.actions" && [ "$(jq -r "(.read.jobsOf | length), (.read.runs | length)" "$T/state/runner.json" | tr "\n" " ")" = "5 31 " ]'
# Five in-progress runs an hour old take the job reads while a queued run is 14 minutes old. Once it
# has waited 15, a live read would read its jobs first, so a pass reads that run's jobs onto the stored
# read rather than leave it unread, and later passes use it.
node -e 'const at = new Date(Date.now() - 60 * 60000).toISOString(); console.log(JSON.stringify({ workflow_runs: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: "Long", created_at: at })) }))' > "$T/actions.inprogress.json"
queued 14 '["self-hosted","linux","arm64"]'; runners offline
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json" "$T/state/batches/b2/health.json" "$T/state/batches/b3/health.json"; : > "$T/calls.actions"
hb b1; hb b2 2; hb b3 3
check "DS-1349 a queued run reaching 15 minutes past the job reads has its jobs read, as a live read would" '[ "$(hb_ok b1)" = true ] && [ "$(hb_ok b2)" = false ] && [ "$(hb_ok b3)" = false ] && [ "$(runner_rec)" = false ]'
check "DS-1349 only that run's jobs are read, onto the stored read" '[ "$(reads "runs?status=queued")" = 1 ] && [ "$(reads "/jobs")" = 6 ] && [ "$(reads "/runs/77/jobs")" = 1 ] && [ "$(jq -r ".read.jobsOf | length" "$T/state/runner.json")" = 6 ]'
queued 40 '["self-hosted","linux","arm64"]'; runners online
rm -f "$T/actions.inprogress.json" "$T/actions.jobs.other.json"
# A job 12 minutes queued when the read is stored has waited 15 by a pass 3 minutes later, which
# finds it stuck from the stored read, as a live read then would.
queued 12 '["self-hosted","linux","arm64"]'; runners offline
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json" "$T/state/batches/b2/health.json"; : > "$T/calls.actions"; hb b1
hb b2 3
check "DS-1349 a stored read holds a job not yet 15 minutes queued, which a later pass counts once it is" '[ "$(hb_ok b1)" = true ] && [ "$(hb_ok b2)" = false ] && [ "$(reads "runs?status=queued")" = 1 ] && [ "$(runner_rec)" = false ]'
queued 40 '["self-hosted","linux","arm64"]'; runners online
# AC5: a store that does not parse, or holds no read, is read live.
echo '{"ok": tr' > "$T/state/runner.json"; rm -f "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1349 AC5 a runner.json that does not parse is read from GitHub" '[ "$(reads "runs?status=queued")" = 1 ] && [ "$(jq -r ".read.runs | length" "$T/state/runner.json")" = 1 ]'
jq 'del(.read, .lists)' "$T/state/runner.json" > "$T/runner.noread" && mv "$T/runner.noread" "$T/state/runner.json"
rm -f "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1349 AC5 a runner.json with no stored read is read from GitHub" '[ "$(reads "runs?status=queued")" = 1 ]'
# AC6: two passes that start together, each finding no fresh read, while GitHub answers slowly.
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json" "$T/state/batches/b2/health.json"; : > "$T/calls.actions"; echo 1 > "$T/actions.delay"
hb b1 & hb b2 & wait
rm -f "$T/actions.delay"
check "DS-1349 AC6 two passes at once make one read, the second using the first's" '[ "$(reads "runs?status=queued")" = 1 ] && [ "$(hb_ok b1)" = true ] && [ "$(hb_ok b2)" = true ] && [ ! -e "$T/state/runner.json.reading" ]'

# ---- DS-1383: each status's run list is read at most 6 times an hour, whatever fails after it -------
# A job queued 40 minutes whose jobs read fails every time: no whole read is ever stored, so every pass
# reads again, but the run lists it read stay stored for 10 minutes.
queued 40 '["self-hosted","linux","arm64"]'; runners offline; : > "$T/jobs.out"
rm -f "$T/state/runner.json" "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1
check "DS-1383 a failed jobs read stores no whole read, but keeps each run list it read" '[ "$(jq -r ".read // empty" "$T/state/runner.json")" = "" ] && [ "$(jq -r "(.lists.queued.runs | length), (.lists.in_progress.runs | length)" "$T/state/runner.json" | tr "\n" " ")" = "1 0 " ]'
rm -f "$T/state/batches/b2/health.json"; : > "$T/calls.actions"; hb b2 3
check "DS-1383 AC2 a run list stored under 10 minutes ago is not read again for that status" '[ "$(reads "runs?status=")" = 0 ] && [ "$(reads "/jobs")" = 1 ]'
# AC1: four batches over an hour, each pass every 5 minutes, their clocks a minute apart, each running
# its runner check afresh (as a missing runner makes every pass do).
rm -f "$T/state/runner.json"; : > "$T/calls.actions"
for m in 0 5 10 15 20 25 30 35 40 45 50 55; do
  for b in 1 2 3 4; do rm -f "$T/state/batches/b$b/health.json"; hb "b$b" "$((m + b - 1))"; done
done
check "DS-1383 AC1 an hour of passes in four batches reads each status's run list at most 6 times" '[ "$(reads "runs?status=queued")" -le 6 ] && [ "$(reads "runs?status=in_progress")" -le 6 ] && [ "$(reads "/jobs")" = 48 ]'
rm -f "$T/jobs.out"
# The whole read, once it answers, is dated by the run lists it used (stored at minute 50), so it is
# read again when they are.
rm -f "$T/state/batches/b1/health.json"; : > "$T/calls.actions"; hb b1 59
check "DS-1383 a whole read made from stored run lists is dated by the oldest" '[ "$(reads "runs?status=")" = 0 ] && [ "$(jq -r .read.at "$T/state/runner.json")" = "$(jq -r .lists.queued.at "$T/state/runner.json")" ]'
# desk-ci's latest completed run (readChecks) is the stored completed list while under 10 minutes old.
# Its paths go in the environment: desk-ci.mjs as argv[1] would run as its own command line.
ci_reads=$(CI_BIN="$B/desk-ci.mjs" LIST_FILE="$T/state/runner.json" node --input-type=module -e '
  const { readChecks } = await import(process.env.CI_BIN);
  let n = 0;
  const api = (p) => { if (/actions\/runs\?status=completed/.test(p)) { n++; return { workflow_runs: [{ id: 9, head_sha: "c0ffee" }] }; } return { check_runs: [] }; };
  const file = process.env.LIST_FILE, now = Date.now();
  readChecks(api, "acme/widgets", "main", { listFile: file, now });
  readChecks(api, "acme/widgets", "main", { listFile: file, now: now + 9 * 60000 });
  const after = n;
  readChecks(api, "acme/widgets", "main", { listFile: file, now: now + 11 * 60000 });
  console.log(after, n);')
check "DS-1383 AC2 desk-ci reads the completed run list once in 10 minutes, then again" '[ "$ci_reads" = "1 2" ] && [ "$(jq -r .lists.completed.runs[0].head_sha "$T/state/runner.json")" = c0ffee ]'
rm -f "$T/actions.queued.json" "$T/actions.jobs.json" "$T/actions.runners.json"

# ---- DS-1268: the GitHub budget and the mirror's heartbeat come from the mirror -------------------
# gh logs every call to $T/calls.g1268: `auth status` answers per $T/mode.gh (ok or limit), `api user`
# with agent-pullbot and `api rate_limit` with a core reset of 1795000000. The machine profile and the
# mirror's store are scratch files; the clock is today's local noon plus the minutes given to hm.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/calls.g1268"
case "\$1 \$2" in
  "auth status") case "\$(cat "$T/mode.gh" 2>/dev/null || echo ok)" in
      limit) echo "- Error: HTTP 403: API rate limit exceeded for user ID 1." >&2; exit 1 ;;
      out) echo "You are not logged into any GitHub hosts." >&2; exit 1 ;;
      net) echo "error connecting to api.github.com" >&2; exit 1 ;;
      missing) exit 127 ;;
    esac; exit 0 ;;
  "api user") echo agent-pullbot; exit 0 ;;
  "api rate_limit") echo 1795000000; exit 0 ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh"
for c in claude codex desk-jira gh; do mode "$c" ok; done
NOON=$(node -e 'const d = new Date(); d.setHours(12, 0, 0, 0); console.log(d.getTime())')
# mirror <on|off>: the machine profile row github-mirror.
mirror(){ printf '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `github-mirror` | `%s` | test |\n' "$1" > "$T/machine.md"; }
# beat <minutes before noon>: the mirror's last heartbeat; `none` removes it.
beat(){ mkdir -p "$T/mirror"; if [ "$1" = none ]; then rm -f "$T/mirror/mirror.json"; else node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ pid: 999999, started_at: new Date(0).toISOString(), cycle_at: new Date(Number(process.argv[2]) - Number(process.argv[3]) * 60000).toISOString(), on: true }))' "$T/mirror/mirror.json" "$NOON" "$1"; fi; }
# figure <remaining>: the machine's core figure for the gh login, read at noon and resetting an hour on;
# `none` leaves no figure.
figure(){ mkdir -p "$T/mirror"; if [ "$1" = none ]; then rm -f "$T/mirror/budget.json"; else node -e 'const at = Number(process.argv[2]); require("fs").writeFileSync(process.argv[1], JSON.stringify({ "login t": { core: { readings: [{ limit: 5000, remaining: Number(process.argv[3]), used: 5000 - Number(process.argv[3]), reset: at / 1000 + 3600, at: new Date(at).toISOString(), source: "mirror" }] } } }))' "$T/mirror/budget.json" "$NOON" "$1"; fi; }
FIGURE_RESET=$(node -e 'console.log(new Date(Number(process.argv[1]) + 3600000).toISOString())' "$NOON")
# hm <minutes past noon>: one health run over the last run's record; $out its line, stalls and pushes.
hm(){ json=$(DESK_MACHINE="$T/machine.md" DESK_MIRROR_DIR="$T/mirror" DESK_GH_IDENTITY="${GH_ID:-login t}" node --input-type=module -e 'const { health } = await import(process.argv[1]); const h = await health({ now: Number(process.argv[2]) + Number(process.argv[3]) * 60000 }); console.log(JSON.stringify({ message: [h.line, ...h.stalls].join("\n"), push: h.push }))' "$B/health.mjs" "$NOON" "$1"); out=$(node -e 'const v = JSON.parse(process.argv[1]); console.log([v.message, ...v.push.map((p) => p.text)].join("\n"))' "$json"); }
gcalls(){ grep -c "^$1" "$T/calls.g1268" 2>/dev/null || true; }
fresh(){ rm -f "$T/state/health.json"; : > "$T/calls.g1268"; }
config yes yes

# AC6 / AC5: the mirror row off. No mirror check, and the limit's reset is read from GitHub as before.
mirror off; beat 30; figure 0; mode gh limit; fresh; hm 0
check "DS-1268 AC6 the mirror row off: no mirror check shown"   '! grep -q "GitHub mirror" <<< "$out" && ! [[ "$(pushes)" =~ :mirror ]]'
check "DS-1268 AC5 the mirror row off: the rate limit is read as before" '[ "$(gcalls "api rate_limit")" = 1 ] && grep -qF "it resets at 2026-11-18T11:06:40.000Z" <<< "$out" && ! grep -q "GitHub budget" <<< "$out"'

# AC1: the mirror on with a budget figure: remaining and reset from it, and no rate-limit read.
mirror on; beat 1; fresh; hm 0
check "DS-1268 AC1 the limit's reset comes from the mirror's figure, with no rate-limit read" '[ "$(gcalls "api rate_limit")" = 0 ] && grep -qF "GitHub CLI: the GitHub API rate limit is used up, not a sign-in; it resets at $FIGURE_RESET" <<< "$out"'
check "DS-1268 AC1 the health line reports the figure's remaining and reset" 'grep -qF "GitHub budget: core 0 of 5000 left, resets at $FIGURE_RESET (from the mirror, 0s old)" <<< "$out"'
check "DS-1268 AC4 a heartbeat a minute old is not red"          '! grep -q "GitHub mirror red" <<< "$out" && ! [[ "$(pushes)" =~ :mirror ]]'
check "DS-1252 AC1 the budget hold row unset: the line names no hold" 'grep -qF "GitHub budget: core 0 of 5000 left" <<< "$out" && ! grep -q "GitHub budget holds" <<< "$out"'
# With github-budget-hold on and core used up an hour from its reset, the line says it holds.
printf '| `github-budget-hold` | `on` | test |\n' >> "$T/machine.md"; fresh; hm 0
check "DS-1252 AC2 the hold on: the health line says it holds new spawns until the reset" 'grep -qF "the GitHub budget holds new spawns until its reset at $FIGURE_RESET: core has 0 of 5000 left, used up" <<< "$out"'
hm 50
check "DS-1252 AC2 10 minutes from the reset, it holds no longer"  'grep -qF "GitHub budget: core 0 of 5000 left" <<< "$out" && ! grep -q "GitHub budget holds" <<< "$out"'
mirror on
# AC5: the mirror on but no figure read: the rate limit is read as before.
figure none; fresh; hm 0
check "DS-1268 AC5 no figure from the mirror: the rate limit is read as before" '[ "$(gcalls "api rate_limit")" = 1 ] && grep -qF "it resets at 2026-11-18T11:06:40.000Z" <<< "$out" && ! grep -q "GitHub budget" <<< "$out"'

# AC4: the mirror on, its heartbeat 11 minutes old, or none ever.
mode gh ok; figure 4200; beat 11; fresh; hm 0
check "DS-1268 AC4 a heartbeat over 10 minutes old is red, with its age" 'grep -q "^health: .*GitHub mirror red: the GitHub mirror.s last heartbeat was 11 min ago" <<< "$out" && [[ "$(pushes)" =~ health:[^\ ]+:mirror ]]'
check "DS-1268 AC4 it holds nothing"                             'grep -qF "reads from the mirror stay stale until it beats again; nothing is held" <<< "$out"'
beat none; fresh; hm 0
check "DS-1268 AC4 a mirror that has never beaten is red"        'grep -qF "GitHub mirror red: the GitHub mirror has never beaten on this computer" <<< "$out"'
beat 1

# AC2: a login check under an hour old is not run again; one an hour old is.
fresh; hm 0
check "DS-1268 AC2 the first run checks the login"               '[ "$(gcalls "auth status")" = 1 ] && grep -qF "GitHub budget: core 4200 of 5000 left" <<< "$out"'
hm 20
check "DS-1268 AC2 20 minutes on, the login is not checked again" '[ "$(gcalls "auth status")" = 1 ] && grep -qF "GitHub login checked 20 min ago, kept for up to an hour" <<< "$out"'
hm 60
check "DS-1268 AC2 an hour on, it is checked again"              '[ "$(gcalls "auth status")" = 2 ]'
# A used-up limit is kept for the hour too; a sign-out, which holds spawns, never is.
mode gh limit; fresh; hm 0; hm 20
check "DS-1268 AC2 a used-up limit is not checked again within the hour" '[ "$(gcalls "auth status")" = 1 ] && grep -qF "the GitHub API rate limit is used up" <<< "$out"'
mode gh ok; figure none; hm 70
check "DS-1268 AC2 past the hour it is checked again, and passes" '[ "$(gcalls "auth status")" = 2 ] && grep -q "recovered: gh" <<< "$out"'
mode gh out; fresh; hm 0; hm 20
check "DS-1268 AC2 a first sign-out is checked again before it is told" '[ "$(gcalls "auth status")" = 2 ]'
hm 30
check "DS-1268 AC2 a confirmed sign-out is checked again on every run" '[ "$(gcalls "auth status")" = 3 ] && ! grep -q "GitHub login checked" <<< "$out"'
mode gh ok; hm 40
check "DS-1268 AC2 signing gh in again as the same login shows on the next run" '[ "$(gcalls "auth status")" = 4 ] && grep -q "recovered: gh" <<< "$out"'
# 16 minutes on, past the 15-minute reuse of a passing run, still inside the login check's hour.
GH_ID="login u" hm 56
check "DS-1268 AC2 signing gh in as another login checks it again at once" '[ "$(gcalls "auth status")" = 5 ]'
# A run that never reached GitHub checked nothing, so the next run checks again: no connection, no gh.
mode gh net; fresh; hm 0; mode gh ok; hm 20
check "DS-1268 AC2 a check that did not reach GitHub is run again"  '[ "$(gcalls "auth status")" = 3 ]'
mode gh missing; fresh; hm 0; hm 20; hm 30
check "DS-1268 AC2 a missing gh is never kept"                     '[ "$(gcalls "auth status")" = 3 ]'
mode gh ok
figure 4200

# AC3: a reviewer login read today is not read again that day.
EXTRA='| Gate reviewers | `agent-pullbot` |' config yes yes
fresh; hm 0
check "DS-1268 AC3 the first run reads the reviewer login"       '[ "$(gcalls "api user")" = 1 ]'
hm 20
check "DS-1268 AC3 later that day it is not read again"           '[ "$(gcalls "api user")" = 1 ] && grep -qF "reviewer login agent-pullbot read today, kept until tomorrow" <<< "$out" && ! [[ "$(pushes)" =~ :reviewer ]]'
EXTRA='| Gate reviewers | `anya-bot` |' config yes yes
hm 40
check "DS-1268 AC3 a kept login is judged against the gate as it reads now" '[ "$(gcalls "api user")" = 1 ] && grep -qF "the review gate counts anya-bot; desk posts verdicts as agent-pullbot" <<< "$out"'
# A mismatch holds review and fix tries, so it is never kept: the next run reads the login again.
hm 56
check "DS-1268 AC3 a login the gate does not count is read again on the next run" '[ "$(gcalls "api user")" = 2 ] && grep -qF "the review gate counts anya-bot" <<< "$out"'
EXTRA='| Gate reviewers | `agent-pullbot` |' config yes yes
hm 1440
check "DS-1268 AC3 the next day it is read again"                '[ "$(gcalls "api user")" = 3 ]'
# gh switched to another account: the kept login is not its, so it is read again at once.
GH_ID="login u" hm 1460
check "DS-1268 AC3 switching gh to another account reads the login again" '[ "$(gcalls "api user")" = 4 ]'
config yes yes; rm -f "$T/machine.md"

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
