#!/usr/bin/env bash
# Create an isolated worktree for one ticket.
#
#   setup-worktree.sh [--for-worker] [--lfs] [--frozen <commit> <dir>] <TICKET> <branch>
#
# --for-worker   the worktree is for a detached autopilot worker (pass.mjs sets it). The primary
#                checkout's .claude/settings.local.json (the human's own harness allow rules) is then
#                NOT copied in, and an existing copy is disabled: a worker's permissions come only
#                from the settings file spawn-worker.sh generates.
# --lfs          pull the Git LFS files whatever the ticket's triage record says (below).
# --frozen       a bench task's checkout (bench.mjs), in <dir> at the full SHA <commit>. It is a
#                repository of its own rather than a linked worktree: a linked one shares every ref
#                and the origin remote, so a run could read the merged fix and push. This holds only
#                the history <commit> reaches, has no remote, and never gets a per-ticket database
#                or the subagents. <TICKET> only labels it.
#
# Everything repo-specific comes from this repo's desk config (desk-env), never from this file:
#   §0 Default branch          the base a new branch is cut from (origin/<default>)
#   §4 Env files               copied from the primary checkout by copy-env.sh
#   §4 Command prefix          put in front of every toolchain command (`none` = nothing)
#   §4 Install                 run in the new worktree, each item in its directory (`none` = skip; unset = refuse)
#   §4 Project subagents sync  run so .claude/agents is populated before a worker starts (`none` = skip)
#   §4 Local database          `postgres container <name>`: a per-ticket database, gated on §3 db-per-ticket
#   §4 Database URL variable   every variable repointed at that database, or blanked when there is none
#   §4 Database migrate        run against the per-ticket database only
#   §4 Seed                    run only with apps (below), after that app's migrate
#
# Apps: a §4 Database URL variable item may name its app's directory (`apps/portal: DATABASE_URL`).
# Then each app (an unscoped item is the root app, `.`) gets its own per-ticket database, named
# `<repo>_<ticket>` for the root and `<repo>_<ticket>_<dir>` for the others. An env file, migrate
# item or seed item belongs to the app with the deepest directory holding it, and each app's migrate
# then seed run against its database only. With no directory on any item there is one database, migrated as ever.
#
# DESK_BRANCH_FROM_ORIGIN=1: a branch only origin has is checked out from origin/<branch> rather than cut
# from the base (a review try on a cloud worker's branch).
# DESK_GIT_FETCH_TIMEOUT_S (seconds, default 120) limits the fetch from origin, so a hung remote fails setup.
# DESK_PSQL_TIMEOUT (seconds, default 30) limits each psql call, so a wedged container fails setup.
# DESK_PSQL_RETRY_S (seconds, default 120) is how long the first psql call is retried, with backoff,
# before setup fails; a container docker reports missing fails at once. A failed §4 Install runs a
# second time DESK_INSTALL_RETRY_DELAY_S (default 10) seconds later, and setup fails only if both do.
#
# Databases, the rule: in a worktree's copied env files, every §4 Database URL variable either points
# at this ticket's own local database or is blank. A URL whose host is not local (a hosted, staging or
# production database) is never rewritten into a local one: it is blanked. So is every variable when
# no per-ticket database was provisioned. No worktree can reach a shared database through its env files.
#
# The port is the container's, asked of docker when the URLs are rewritten: the primary checkout's env
# files may name another server on their own port (a Homebrew Postgres on localhost:5432, on purpose),
# and a ticket's URL keeps the credentials and query but takes the container's port. A container that
# publishes no port, or a docker that cannot say, leaves the copied port in place, and a warning says so.
#
# Git LFS: a repo whose .gitattributes declares `filter=lfs` is checked out with pointer files, and the
# real files are pulled (`git lfs pull`, DESK_LFS_PULL_TIMEOUT_S, default 600) only when the ticket's
# triage record says it renders, needs a database or needs local services (lfs.mjs), or --lfs is
# passed: each pull spends the repo's LFS download quota. The output says `LFS: pulled (<why>)` or
# `LFS: skipped (pointers only)`, and a failed pull fails setup.
#
# A failed migrate does not fail setup: the output is kept in `.desk-migrate.log` in the worktree (URL
# passwords masked), its tail is printed, `migrate=failed` is printed, and pass.mjs tells the worker.
# A kept worktree whose database is empty, or whose last migrate failed, is migrated again.
#
# Atomic: a failure after `git worktree add` removes the worktree (and the branch and every database,
# when this run created them), so a half-built worktree is never mistaken for a ready one. A run killed
# outright leaves `.desk-setup-incomplete` in the worktree, and the next run finishes the setup rather
# than reporting the worktree as ready.
#
# Ordering is load-bearing: env files must land before the install, because an install step can run
# code generation that hard-fails without them.
#
# The last lines printed are machine-read by pass.mjs: `steps=` (each step this run took, as
# `<step>:<seconds>` joined by commas, in the order run), `worktree=`, `branch=`, `database=`
# (`database=<name>` only when that per-ticket database exists, with apps every app's joined by commas,
# the root app's first; otherwise `database=none`), and `migrate=failed` only when migrations (or, with
# apps, a seed) did not complete on this run, then with apps `migrate-failed=` naming those databases,
# and `design-park=<question>` only when the ticket's design could not be readied (prepare_design).
set -euo pipefail
STEPS=""; STEP_T0=$SECONDS
step_done() { STEPS="${STEPS:+$STEPS,}$1:$((SECONDS - STEP_T0))"; STEP_T0=$SECONDS; }

PG_CONTAINER_ENV="${DESK_PG_CONTAINER:-}"   # an explicit env override beats the config text below
# shellcheck source=desk-env.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/desk-env.sh"
desk_take_batch "$@" || exit 2
set -- ${DESK_ARGS[@]+"${DESK_ARGS[@]}"}
FOR_WORKER=""
if [ "${1:-}" = "--for-worker" ]; then FOR_WORKER=1; shift; fi
# A worker's setup runs repo code (an install, a migrate, a seed) with no key in its environment but
# the credentials an install runs on (env-secrets.mjs names --keep-runtime): never the AWS ones a
# worker on Bedrock signs in with, which may be any account's.
if [ -n "$FOR_WORKER" ]; then
  KEYS="$(node "$DESK_ENV_DIR/env-secrets.mjs" names --keep-runtime </dev/null)" || { echo "FAIL: could not list the key variables to clear" >&2; exit 1; }
  while IFS= read -r v; do [ -n "$v" ] && unset "$v"; done <<< "$KEYS"
  # Every command it runs goes through with-lock.sh, which clears the rest but for an install.
  export DESK_NO_KEYS=1
fi
LFS_FLAG=""
if [ "${1:-}" = "--lfs" ]; then LFS_FLAG=1; shift; fi
FROZEN=""; FROZEN_DIR=""
if [ "${1:-}" = "--frozen" ]; then FROZEN="${2:?--frozen needs a commit and a directory}"; FROZEN_DIR="${3:?--frozen needs a commit and a directory}"; shift 3; fi
TICKET="${1:?usage: setup-worktree.sh [--for-worker] [--lfs] [--frozen <commit> <dir>] [--batch <name>] <TICKET> <branch>}"
BRANCH="${2:?usage: setup-worktree.sh [--for-worker] [--lfs] [--frozen <commit> <dir>] [--batch <name>] <TICKET> <branch>}"
# Every checkout below leaves LFS files as pointers; lfs_files pulls them when the ticket needs them.
export GIT_LFS_SKIP_SMUDGE=1

# The ticket names a directory and a database: its shape is checked first (no /, no ..).
[ -n "$FROZEN" ] || node "$DESK_ENV_CLI" ticket-kind "$TICKET" >/dev/null || exit 2
desk_load_paths || exit 1

MAIN="$DESK_REPO_ROOT"
WT="${FROZEN_DIR:-$DESK_WORKTREES_DIR/$TICKET}"
BASE="origin/$DESK_DEFAULT_BRANCH"
MARKER="$WT/.desk-setup-incomplete"

say() { printf '[setup-worktree] %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
lc() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }
is_none() { case "$(lc "$1")" in none|none\ *|none\(*) return 0 ;; esac; return 1; }
# A config row desk-env.mjs does not know yet (it exits non-zero on an unknown id) reads as the fallback.
cfg_opt() { local v; if v="$(desk_cfg "$1" 2>/dev/null)" && [ -n "$v" ]; then printf '%s' "$v"; else printf '%s' "${2:-}"; fi; }
# cfg_items list|cmds <id>: the row's items in ROW, returning non-zero when it is unset. A row desk-env
# refuses (exit 4: `none` beside other items) fails setup with desk-env's own message, so `none` is
# never run as a command and a note in backticks is never read as a value.
cfg_items() {
  local rc=0
  ROW="$(node "$DESK_ENV_CLI" "$1" "$2" 2>/dev/null)" || rc=$?
  [ "$rc" != 4 ] || fail "$(node "$DESK_ENV_CLI" "$1" "$2" 2>&1 >/dev/null || true)"
  [ "$rc" = 0 ]
}

[ "$BRANCH" != "$DESK_DEFAULT_BRANCH" ] || fail "refusing to set up a ticket worktree on the default branch ($BRANCH)"
# A new worktree is cut only on a name a worker can push. A finished one is handed back on the branch
# it is already on (checked against it below), so a kept round still resumes.
if [ ! -d "$WT" ] || [ -f "$MARKER" ]; then
  WHY=$(node "$DESK_ENV_CLI" branch-check "$BRANCH" 2>&1) || fail "${WHY#desk: }"
fi

# ---- toolchain ---------------------------------------------------------------------------------
# A detached worker's shell does not get an interactive shell's PATH injection (mise, asdf, nvm), which
# is what §4 Command prefix is for. Unset reads as no prefix, said out loud.
if PREFIX="$(desk_cfg command-prefix 2>/dev/null)"; then
  is_none "$PREFIX" && PREFIX=""
else
  PREFIX=""; say "note: config §4 Command prefix is unset — running toolchain commands bare"
fi
# Command rows as `DIR<TAB>CMD` lines (desk-env cmds): an item may name the directory it runs in.
cfg_items cmds install-cmd || \
  fail "config §4 Install is not set — run /desk-setup (write \`none\` if there is no install step). Refusing to guess."
INSTALL_CMDS="$ROW"
AGENTS_UNSET=""
if cfg_items cmds agents-sync; then AGENTS_CMDS="$ROW"; else AGENTS_UNSET=1; AGENTS_CMDS=""; fi
cfg_items cmds db-migrate-cmd || true
MIGRATE_CMDS="$ROW"
cfg_items cmds seed-cmd || true
SEED_CMDS="$ROW"

# Fail before creating anything if the toolchain cannot even be found.
if [ -n "$INSTALL_CMDS" ]; then
  first="$(printf '%s' "${PREFIX:-$(printf '%s\n' "$INSTALL_CMDS" | head -1 | cut -f2)}" | awk '{print $1}')"
  command -v "$first" >/dev/null 2>&1 \
    || fail "'$first' not found on PATH (config §4 Command prefix / Install). A detached shell has no interactive PATH setup."
fi

run_tool() { # run_tool <dir relative to the worktree> <configured command> [<with-lock.sh lock>]
  ( unset GIT_LFS_SKIP_SMUDGE; cd "$WT/$1" && bash "$DESK_ENV_DIR/with-lock.sh" "${3:-nolock}" -- sh -c "${PREFIX:+$PREFIX }$2" )
}
run_cmds() { # run_cmds <DIR<TAB>CMD lines> [<lock>] — every item, each in its directory; stops at the first failure
  local d c
  while IFS="$(printf '\t')" read -r d c; do
    [ -n "$c" ] || continue
    say "  $d: $c"
    run_tool "$d" "$c" "${2:-}" || return 1
  done <<EOF_CMDS
$1
EOF_CMDS
}
# §4 Install gets a second run when its first fails: a registry that drops one request (mise's
# "Failed to install npm:…") clears in seconds. Both runs stream as before and are kept outside the
# worktree, so setup fails only when both did, quoting the last line of each.
INSTALL_RETRY_DELAY="${DESK_INSTALL_RETRY_DELAY_S:-10}"
case "$INSTALL_RETRY_DELAY" in ''|*[!0-9]*) fail "DESK_INSTALL_RETRY_DELAY_S='$INSTALL_RETRY_DELAY' is not a whole number of seconds" ;; esac
install_last() { grep -v '^[[:space:]]*$' "$1" | tail -n 1 | cut -c1-200; }
install_twice() {
  local log1 log2 why1 why2
  log1="$(mktemp "${TMPDIR:-/tmp}/desk-install.XXXXXX")"; log2="$(mktemp "${TMPDIR:-/tmp}/desk-install.XXXXXX")"
  if run_cmds "$INSTALL_CMDS" install 2>&1 | tee "$log1"; then rm -f "$log1" "$log2"; return 0; fi
  why1="$(install_last "$log1")"
  say "  §4 Install failed on its first run ($why1); running it again in ${INSTALL_RETRY_DELAY}s"
  sleep "$INSTALL_RETRY_DELAY"
  if run_cmds "$INSTALL_CMDS" install 2>&1 | tee "$log2"; then
    rm -f "$log1" "$log2"; say "  §4 Install passed on its second run"; return 0
  fi
  why2="$(install_last "$log2")"
  rm -f "$log1" "$log2"
  fail "config §4 Install failed twice in $WT, ${INSTALL_RETRY_DELAY}s apart — first run: ${why1:-no output}; second run: ${why2:-no output}"
}

# Claude Code harness allow rules written by /desk-setup for this repo live in the primary checkout's
# .claude/settings.local.json (gitignored). A worktree a PERSON works in needs the same rules, and a
# revocation must reach it too, so this is refreshed every time, keeping the previous copy. A worker's
# worktree must never carry them: they are the human's grants (the merge driver among them), and the
# worker's own generated settings are its whole permission surface.
sync_local_settings() {
  local src="$MAIN/.claude/settings.local.json" dst="$WT/.claude/settings.local.json"
  if [ -n "$FOR_WORKER" ]; then
    if [ -f "$dst" ]; then
      mv "$dst" "$dst.desk-disabled"
      say "disabled .claude/settings.local.json in this worker's worktree (kept as settings.local.json.desk-disabled)"
    fi
    return 0
  fi
  [ -f "$src" ] || { say "no $src — no per-repo harness rules to copy"; return 0; }
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then return 0; fi
  mkdir -p "$WT/.claude"
  [ -f "$dst" ] && cp "$dst" "$dst.bak"
  cp "$src" "$dst"
  say "copied .claude/settings.local.json from the primary checkout"
}

# .claude/agents is typically gitignored, so a fresh worktree has no agent links and every named
# subagent silently resolves to general-purpose — including a review's refuter, which turns an
# adversarial pass into one model checking its own work. A `claude -p` worker loads its agent
# registry once at startup, so this must happen before the spawn.
sync_agents() { # sync_agents strict|lenient
  if [ -z "$AGENTS_CMDS" ]; then
    if [ -n "$AGENTS_UNSET" ]; then say "  WARNING: config §4 Project subagents sync is unset — named subagents may be general-purpose"
    else say "  config §4 Project subagents sync is none — skipped"; fi
    return 0
  fi
  if ! run_cmds "$AGENTS_CMDS" >/dev/null 2>&1; then
    [ "$1" = strict ] && fail "subagents sync errored in $WT"
    say "  subagents sync failed in $WT"; return 0
  fi
  local n
  n=$(find "$WT/.claude/agents" -maxdepth 1 -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
  if [ "$n" -gt 0 ]; then say "  $n agent(s) linked"
  elif [ "$1" = strict ]; then fail ".claude/agents still empty after the subagents sync"
  else say "  WARNING: .claude/agents still empty after the subagents sync"; fi
}

# ---- per-ticket database plan ------------------------------------------------------------------
LOCAL_DB="$(cfg_opt local-db '')"
DB_VARS_UNSET=""
# `DIR<TAB>VAR` per item: a variable may name its app's directory, and each such app gets a database.
if cfg_items cmds db-url-var; then DB_ITEMS="$ROW"; else DB_ITEMS=""; DB_VARS_UNSET=1; fi
DB_ITEMS="$(printf '%s\n' "$DB_ITEMS" | grep -E "$(printf '\t')[A-Za-z_][A-Za-z0-9_]*\$" || true)"
DB_VARS="$(printf '%s\n' "$DB_ITEMS" | cut -f2 | awk 'NF && !seen[$0]++')"
# The apps, the root (`.`) first: more than the root alone means a database per app (APPS mode).
APP_DIRS="$(printf '%s\n' "$DB_ITEMS" | cut -f1 | awk 'NF && !seen[$0]++' | awk '$0 == "." { print; next } { rest = rest $0 "\n" } END { printf "%s", rest }')"
MULTI=""
[ -z "$(printf '%s\n' "$APP_DIRS" | grep -vxF . || true)" ] || MULTI=1
if [ -n "$DB_VARS_UNSET" ]; then
  if [ -n "$FOR_WORKER" ]; then
    fail "config §4 Database URL variable is not set — run /desk-setup (write \`none\` if the repo has no database). A worker's worktree must not inherit a database URL nobody has named."
  fi
  say "WARNING: config §4 Database URL variable is unset — env files are copied unchanged, so this worktree uses whatever database they name"
fi
# The toolchain commands below (install, migrate) must not pick a database URL up from this shell.
while IFS= read -r v; do [ -n "$v" ] && unset "$v"; done <<EOF_VARS
$DB_VARS
EOF_VARS

PG_CONTAINER="$(printf '%s' "$LOCAL_DB" | sed -nE 's/^[Pp]ostgres[[:space:]]+container[[:space:]]+([A-Za-z0-9_.-]+)[[:space:]]*$/\1/p')"
[ -n "$PG_CONTAINER_ENV" ] && [ -n "$PG_CONTAINER" ] && PG_CONTAINER="$PG_CONTAINER_ENV"
REPO_PART="$(lc "${DESK_GH_REPO#*/}" | tr -c 'a-z0-9\n' '_' | tr -d '\n')"
TICKET_PART="$(lc "$TICKET" | tr -c 'a-z0-9\n' '_' | tr -d '\n')"
DB="$(printf '%s_%s' "$REPO_PART" "$TICKET_PART" | cut -c1-63)"   # Postgres identifiers cap at 63
# APPS: `DIR<TAB>DB` per app. The root app keeps the one-database name; another app's adds its directory.
APPS=""
while IFS= read -r d; do
  [ -n "$d" ] || continue
  if [ "$d" = . ]; then n="$DB"; else n="$(printf '%s_%s_%s' "$REPO_PART" "$TICKET_PART" "$(lc "$d" | tr -c 'a-z0-9\n' '_' | tr -d '\n')" | cut -c1-63)"; fi
  grep -qxF "$n" < <(printf '%s\n' "$APPS" | cut -f2) \
    && fail "config §4 Database URL variable: apps $(printf '%s\n' "$APPS" | awk -F '\t' -v n="$n" '$2 == n { print $1 }') and $d would share database $n (Postgres names cap at 63 characters) — give one a shorter directory"
  APPS="${APPS:+$APPS
}$d	$n"
done <<EOF_APPS
$APP_DIRS
EOF_APPS
DB_MODE=none
if [ -z "$LOCAL_DB" ]; then
  say "note: config §4 Local database is unset — no per-ticket database (run /desk-setup to set it, or \`none\`)"
elif is_none "$LOCAL_DB"; then
  say "config §4 Local database is none — no per-ticket database"
elif [ -z "$PG_CONTAINER" ]; then
  say "note: §4 Local database is '$LOCAL_DB', not \`postgres container <name>\` — per-ticket databases are not automated for it"
elif [ "$(desk_perm db-per-ticket)" != yes ]; then
  say "note: config §3 db-per-ticket is $(desk_perm db-per-ticket) — no per-ticket database"
elif [ -z "$DB_VARS" ]; then
  say "note: config §4 Database URL variable names nothing — no variable to point at a per-ticket database, so none is made"
else
  DB_MODE=ticket
fi
if [ -n "$FROZEN" ]; then DB_MODE=none; fi
[ "$DB_MODE" = ticket ] || [ -z "$DB_VARS" ] || say "every §4 Database URL variable ($(printf '%s' "$DB_VARS" | paste -sd ' ' -)) will be blanked in the copied env files"

cfg_items list env-files || true
ENV_FILES="$ROW"
is_none "$(printf '%s' "$ENV_FILES" | head -1)" && ENV_FILES=""

# Repoint (ticket) or blank (none) every listed variable in every copied env file, then verify.
# A non-local URL is blanked, never rewritten. Prints one line per change; exits 1 if the result is
# not what the rule says.
rewrite_env() { # rewrite_env ticket|blank — with apps, each file's variables follow the app that holds it
  if [ -n "$MULTI" ]; then
    node "$DESK_ENV_DIR/env-rewrite.mjs" "$1" "$WT" "$APPS" "$PG_CONTAINER" "$DB_ITEMS" "$ENV_FILES" "${PG_PORT:-}"
  else
    node "$DESK_ENV_DIR/env-rewrite.mjs" "$1" "$WT" "$DB" "$PG_CONTAINER" "$DB_VARS" "$ENV_FILES" "${PG_PORT:-}"
  fi
}

pg_user() { # the user in the first local database URL the primary checkout's env files name, else postgres
  local rel u
  while IFS= read -r rel; do
    [ -n "$rel" ] && [ -f "$MAIN/$rel" ] || continue
    u="$(sed -nE 's#^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=["'"'"']?[a-z0-9+.-]+://([^:@/]+)(:[^@/]*)?@(localhost|127\.0\.0\.1|'"$PG_CONTAINER"')[:/].*#\2#p' "$MAIN/$rel" | head -1)"
    [ -n "$u" ] && { printf '%s' "$u"; return; }
  done <<EOF_FILES
$ENV_FILES
EOF_FILES
  printf 'postgres'
}
# Every psql call runs under this limit: a stopped or wedged container must fail setup, not hang it.
FETCH_LIMIT="${DESK_GIT_FETCH_TIMEOUT_S:-120}"
case "$FETCH_LIMIT" in ''|*[!0-9]*|0) fail "DESK_GIT_FETCH_TIMEOUT_S='$FETCH_LIMIT' is not a positive number of seconds" ;; esac
LFS_LIMIT="${DESK_LFS_PULL_TIMEOUT_S:-600}"
case "$LFS_LIMIT" in ''|*[!0-9]*|0) fail "DESK_LFS_PULL_TIMEOUT_S='$LFS_LIMIT' is not a positive number of seconds" ;; esac
PSQL_LIMIT="${DESK_PSQL_TIMEOUT:-30}"
case "$PSQL_LIMIT" in ''|*[!0-9]*|0) fail "DESK_PSQL_TIMEOUT='$PSQL_LIMIT' is not a positive number of seconds" ;; esac
# How long the first psql call keeps being retried (backoff 5, 10, 20, 40s) before setup fails: a
# container slow for a minute is a transient fault, not the person's. 0 tries once.
PSQL_RETRY="${DESK_PSQL_RETRY_S:-120}"
case "$PSQL_RETRY" in ''|*[!0-9]*) fail "DESK_PSQL_RETRY_S='$PSQL_RETRY' is not a whole number of seconds" ;; esac
pg() { # pg <user> <psql args...>: psql against the postgres database in the container, time-limited
  local u="$1"; shift
  desk_timeout "$PSQL_LIMIT" docker exec "$PG_CONTAINER" psql -U "$u" -d postgres "$@"
}
pg_why() { # pg_why <exit status>: what a failed pg call means, for the FAIL line (137: timeout(1) had to KILL)
  case "$1" in
    124|137) printf 'psql in container %s did not answer within %ss' "$PG_CONTAINER" "$PSQL_LIMIT" ;;
    *)       printf 'psql in container %s exited %s' "$PG_CONTAINER" "$1" ;;
  esac
}
# The host port the container publishes its 5432 on, or nothing when it publishes none or docker cannot say.
pg_host_port() {
  local line
  line="$(desk_timeout "$PSQL_LIMIT" docker port "$PG_CONTAINER" 5432/tcp 2>/dev/null | head -1)" || true
  case "$line" in *:*) line="${line##*:}" ;; *) return 0 ;; esac
  case "$line" in ''|*[!0-9]*) ;; *) printf '%s' "$line" ;; esac
}
pg_missing() { # docker says the container does not exist: waiting cannot make it, so no retry
  local err
  err="$(desk_timeout "$PSQL_LIMIT" docker container inspect --format '{{.State.Status}}' "$PG_CONTAINER" 2>&1 >/dev/null)" || true
  case "$err" in *"No such"*|*"no such"*) return 0 ;; esac
  return 1
}
CREATED_DBS=""   # `USER<TAB>DB` per database this run created, for the failure cleanup
ensure_db() { # ensure_db [<db>]: that per-ticket database exists, or setup fails
  local DB="${1:-$DB}"
  command -v docker >/dev/null 2>&1 || fail "docker is not on PATH — cannot create $DB in $PG_CONTAINER"
  local user; user="$(pg_user)"
  local have rc t0=$SECONDS tries=0 delay=5 left
  while :; do
    rc=0; tries=$((tries + 1))
    have="$(pg "$user" -Atc "SELECT 1 FROM pg_database WHERE datname = '$DB'" 2>/dev/null)" || rc=$?
    [ "$rc" = 0 ] && break
    # A timeout is a container that exists and is slow; any other failure may be one that is not there.
    case "$rc" in 124|137) ;; *) pg_missing \
      && fail "container $PG_CONTAINER does not exist (docker reports no such container), so Postgres was not retried — §4 Local database names it as \`postgres container <name>\`" ;; esac
    left=$((PSQL_RETRY - (SECONDS - t0)))
    [ "$left" -gt 0 ] \
      || fail "cannot reach Postgres in container $PG_CONTAINER as $user: $(pg_why "$rc"), after $tries $([ "$tries" = 1 ] && echo try || echo tries) over $((SECONDS - t0))s (is it running? §4 Local database names it as \`postgres container <name>\`)"
    [ "$delay" -le "$left" ] || delay=$left
    say "  Postgres in $PG_CONTAINER did not answer ($(pg_why "$rc")); trying again in ${delay}s"
    sleep "$delay"; delay=$((delay * 2))
  done
  [ "$tries" = 1 ] || say "  Postgres in $PG_CONTAINER answered after a retry (try $tries, $((SECONDS - t0))s after the first)"
  if [ "$have" = 1 ]; then say "  database $DB already exists"; return 0; fi
  pg "$user" -c "CREATE DATABASE \"$DB\"" >/dev/null || { rc=$?; fail "could not create database $DB: $(pg_why "$rc")"; }
  CREATED_DBS="${CREATED_DBS:+$CREATED_DBS
}$user	$DB"
  say "  created database $DB in $PG_CONTAINER"
}

databases() { # provision (or confirm) the database and make every env file follow the rule
  if [ "$DB_MODE" = ticket ] && [ -n "$MULTI" ]; then
    local d n
    while IFS="$(printf '\t')" read -r d n; do
      say "per-ticket database $n for app $d"
      ensure_db "$n" </dev/null
    done <<EOF_DBS
$APPS
EOF_DBS
  elif [ "$DB_MODE" = ticket ]; then
    say "per-ticket database $DB"
    ensure_db
  fi
  if [ "$DB_MODE" = ticket ]; then
    PG_PORT="$(pg_host_port)"
    if [ -n "$PG_PORT" ]; then say "  $PG_CONTAINER publishes Postgres on host port $PG_PORT"
    else say "  WARNING: $PG_CONTAINER publishes no port for 5432 — database URLs keep the port the copied env files name"; fi
    rewrite_env ticket || fail "database variables could not be repointed at $([ -n "$MULTI" ] && echo "each app's database" || echo "$DB")"
  elif [ -n "$DB_VARS" ]; then
    say "blanking database variables (no per-ticket database)"
    rewrite_env blank || fail "database variables could not be blanked"
  fi
}

# ---- migrations -----------------------------------------------------------------------------------
MIGRATE_LOG="$WT/.desk-migrate.log"
MIGRATE_FAILED=""
exclude_from_git() { # exclude_from_git <pattern>: out of `git status` without touching the repo's .gitignore
  local excl
  excl="$(git -C "$WT" rev-parse --git-path info/exclude)"
  case "$excl" in /*) ;; *) excl="$WT/$excl" ;; esac
  mkdir -p "$(dirname "$excl")"
  grep -qxF "$1" "$excl" 2>/dev/null && return 0
  # A file whose last line has no newline would join the pattern onto that line's rule.
  if [ -s "$excl" ] && [ -n "$(tail -c 1 "$excl")" ]; then echo >> "$excl"; fi
  echo "$1" >> "$excl"
}
next_app_dirs() { # each tracked Next.js app directory below the root (a next.config.*, or a package.json naming next), escaped for an exclude pattern
  # NUL-separated, so a path git would quote (a non-ASCII directory name) arrives as it is on disk.
  { git -C "$WT" ls-files -z -- ':(glob)**/next.config.*' || true
    git -C "$WT" grep -lzE '"next"[[:space:]]*:' -- ':(glob)**/package.json' || true
  } 2>/dev/null | while IFS= read -r -d '' f; do
    case "$f" in */*) printf '%s\n' "${f%/*}" ;; esac
  done | sort -u | sed 's/[][*?\\]/\\&/g'
}
mask_urls() { sed -E 's#(://[^:@/[:space:]]*):[^@/[:space:]]*@#\1:***@#g'; }
migrate_db() { # a failure is kept, printed and reported on the machine-read lines, and setup carries on
  if [ -n "$MULTI" ]; then migrate_apps "$APPS"; return 0; fi
  if [ -z "$MIGRATE_CMDS" ]; then
    say "note: no database migrate command configured — $DB is empty; a data-dependent ticket will need to migrate it"
    return 0
  fi
  say "applying migrations to $DB"
  exclude_from_git '/.desk-migrate.log'
  if run_cmds "$MIGRATE_CMDS" 2>&1 | mask_urls > "$MIGRATE_LOG"; then
    rm -f "$MIGRATE_LOG"; say "  migrated"
  else
    MIGRATE_FAILED=1
    say "  WARNING: migrations did not complete — a data-dependent ticket will need to fix this. Full output: $MIGRATE_LOG"
    tail -n 15 "$MIGRATE_LOG" | sed 's/^/[setup-worktree]   | /'
  fi
}
cmds_of() { # cmds_of <DIR<TAB>CMD lines> <app dir, or '' for none>: the items the app owns (the deepest app holding each)
  [ -n "$1" ] || return 0
  node "$DESK_ENV_DIR/env-rewrite.mjs" owned "$APPS" "$1" "$2"
}
log_line() { # log_line <format> <args...>: a line of its own in the log, even after output with no final newline
  if [ -s "$MIGRATE_LOG" ] && [ -n "$(tail -c 1 "$MIGRATE_LOG")" ]; then echo >> "$MIGRATE_LOG"; fi
  # shellcheck disable=SC2059
  printf "$@" >> "$MIGRATE_LOG"
}
FAILED_DBS=""   # the databases whose migrate or seed failed on this run, for the `migrate-failed=` line
app_failed() { # app_failed <app dir> <db>: recorded in the log, so a kept worktree's next run retries only this app
  MIGRATE_FAILED=1
  log_line '== failed app %s\n' "$1"
  FAILED_DBS="${FAILED_DBS:+$FAILED_DBS,}$2"
}
# With apps, each app's migrate then seed run against its own database, their output appended to the
# one log under a heading naming the app and database; an app whose migrate failed is not seeded.
migrate_app() { # migrate_app <app dir> <db>
  local m s
  m="$(cmds_of "$MIGRATE_CMDS" "$1")"; s="$(cmds_of "$SEED_CMDS" "$1")"
  if [ -n "$m" ]; then
    say "applying migrations to $2 (app $1)"
    log_line '== app %s: migrate against %s\n' "$1" "$2"
    if run_cmds "$m" 2>&1 | mask_urls >> "$MIGRATE_LOG"; then say "  migrated $2"
    else
      app_failed "$1" "$2"
      say "  WARNING: app $1: migrations did not complete against $2 — a data-dependent ticket will need to fix this. Full output: $MIGRATE_LOG"
      return 0
    fi
  else
    say "note: app $1 has no §4 Database migrate command in its directory — $2 is not migrated"
  fi
  [ -n "$s" ] || return 0
  say "seeding $2 (app $1)"
  log_line '== app %s: seed against %s\n' "$1" "$2"
  if run_cmds "$s" 2>&1 | mask_urls >> "$MIGRATE_LOG"; then say "  seeded $2"
  else
    app_failed "$1" "$2"
    say "  WARNING: app $1: the seed did not complete against $2 — a data-dependent ticket will need to fix this. Full output: $MIGRATE_LOG"
  fi
}
migrate_apps() { # migrate_apps <DIR<TAB>DB lines>: those apps; a command no app holds is a failure, said
  local d n stray
  exclude_from_git '/.desk-migrate.log'
  : > "$MIGRATE_LOG"
  stray="$(cmds_of "$(printf '%s\n%s\n' "$MIGRATE_CMDS" "$SEED_CMDS")" '' | sed "s/$(printf '\t')/: /" | mask_urls)"
  if [ -n "$stray" ]; then
    MIGRATE_FAILED=1
    say "  WARNING: these §4 Database migrate or Seed items sit in no app's directory (§4 Database URL variable), so they ran against no database:"
    printf '%s\n' "$stray" | sed 's/^/[setup-worktree]   | /'
    printf '== in no app'"'"'s directory, not run:\n%s\n' "$stray" >> "$MIGRATE_LOG"
  fi
  while IFS="$(printf '\t')" read -r d n; do
    [ -n "$d" ] && migrate_app "$d" "$n" </dev/null
  done <<EOF_APPS
$1
EOF_APPS
  if [ -z "$MIGRATE_FAILED" ]; then rm -f "$MIGRATE_LOG"
  else tail -n 15 "$MIGRATE_LOG" | sed 's/^/[setup-worktree]   | /'; fi
}
db_table_count() { # db_table_count [<db>]: the tables in that database, or nothing when psql cannot say
  desk_timeout "$PSQL_LIMIT" docker exec "$PG_CONTAINER" psql -U "$(pg_user)" -d "${1:-$DB}" -Atc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'" 2>/dev/null || true
}
# A kept worktree: only where the last migrate failed, or never ran. Worktrees made while the URLs
# named the wrong server have an empty database and no log, so the empty database is what counts.
# With apps, only the apps the last run's log names as failed run again, plus any whose database is
# empty: an app that migrated and seeded cleanly is never seeded twice.
remigrate_if_needed() {
  [ "$DB_MODE" = ticket ] || return 0
  if [ -z "$MULTI" ]; then
    if [ -f "$MIGRATE_LOG" ] || [ "$(db_table_count)" = 0 ]; then migrate_db; fi
    return 0
  fi
  local d n again="" failed=""
  [ -f "$MIGRATE_LOG" ] && failed="$(sed -n 's/^== failed app //p' "$MIGRATE_LOG")"
  while IFS="$(printf '\t')" read -r d n; do
    [ -n "$d" ] || continue
    if grep -qxF -e "$d" <<< "$failed" || [ "$(db_table_count "$n" </dev/null)" = 0 ]; then
      again="${again:+$again
}$d	$n"
    fi
  done <<EOF_APPS
$APPS
EOF_APPS
  # A leftover log runs migrate_apps even with no app to retry, so a stray item is reported again
  # and a log that no longer holds a failure is removed.
  if [ -n "$again" ] || [ -f "$MIGRATE_LOG" ]; then migrate_apps "$again"; fi
}

# ---- failure cleanup -----------------------------------------------------------------------------
CREATED_WT=""; CREATED_BRANCH=""
cleanup() {
  local rc=$?
  [ "$rc" -ne 0 ] && [ -n "$CREATED_WT" ] || return 0
  say "setup failed (exit $rc) — removing the half-built worktree so it is never mistaken for a ready one"
  git -C "$MAIN" worktree remove --force "$WT" >/dev/null 2>&1 || rm -rf "$WT"
  git -C "$MAIN" worktree prune >/dev/null 2>&1 || true
  if [ -n "$CREATED_BRANCH" ]; then git -C "$MAIN" branch -D "$BRANCH" >/dev/null 2>&1 && say "  removed branch $BRANCH (this run created it)"; fi
  local u n
  while IFS="$(printf '\t')" read -r u n; do
    [ -n "$n" ] || continue
    if pg "$u" -c "DROP DATABASE IF EXISTS \"$n\"" >/dev/null 2>&1 </dev/null; then say "  dropped database $n (this run created it)"
    else say "  WARNING: could not drop database $n (this run created it) — drop it by hand"; fi
  done <<EOF_DROP
$CREATED_DBS
EOF_DROP
  return 0
}
trap cleanup EXIT

# The worktree's LFS files, as the header says: nothing at all in a repo that declares none.
lfs_files() {
  node "$DESK_ENV_DIR/lfs.mjs" in-use "$WT" HEAD >/dev/null 2>&1 || return 0
  local why=""
  if [ -n "$LFS_FLAG" ]; then why="--lfs"
  elif [ -z "$FROZEN" ]; then why="$(node "$DESK_ENV_DIR/lfs.mjs" need "${DESK_STATE:-}/triage/$TICKET.json" 2>/dev/null)" || why=""
  fi
  if [ -z "$why" ]; then say "LFS: skipped (pointers only)"; return 0; fi
  git lfs version >/dev/null 2>&1 \
    || fail "the ticket needs its Git LFS files ($why), and git-lfs is not installed: install it (brew install git-lfs, or apt install git-lfs) and run git lfs install"
  local rc=0
  desk_timeout "$LFS_LIMIT" env -u GIT_LFS_SKIP_SMUDGE git -C "$WT" lfs pull || rc=$?
  [ "$rc" -eq 0 ] || fail "git lfs pull exited $rc in $WT"
  say "LFS: pulled ($why)"
}

# A worker's design, before it starts (desk-design prepare): each published design its ticket links
# unpacked into the Design canvases directory (over a copy the branch tracks that differs from the ref,
# in this worktree alone, logged once as a shadowing copy), and each board rendered once at its drawn width. A design
# found nowhere, or one that does not render (no browser among the reasons), is printed as
# `design-park=<question>`, and pass.mjs parks the ticket rather than start a worker that would build
# from a guess. prepare itself failing is a warning: the worker reads its design with desk-design
# copies, as before.
prepare_design() {
  [ -n "$FOR_WORKER" ] && [ -z "$FROZEN" ] || return 0
  local out rc=0 line
  out="$(cd "$WT" && node "$DESK_ENV_DIR/desk-design.mjs" prepare "$TICKET" 2>&1)" || rc=$?
  while IFS= read -r line; do
    case "$line" in
      park:\ *) [ "$rc" -eq 5 ] && DESIGN_PARK="${line#park: }" ;;
      fetched:\ *|rendered:\ *|shadowed:\ *|warning:\ *) say "design $line" ;;
    esac
  done <<< "$out"
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 5 ]; then
    say "WARNING: the design was not prepared (desk-design prepare exited $rc: $(printf '%s\n' "$out" | tail -n 1)); the worker reads it itself"
  fi
  return 0
}

finish() {
  # A desk-review round's results file stays at the worktree root for the pass to keep (harvest.mjs
  # keepReviewResults), so it must not dirty the tree a worker proves clean before it pushes.
  # Not worth failing setup over: a worker would then git clean it, as before.
  exclude_from_git '/desk-review-results-*.json' || say "WARNING: could not add desk-review results files to the git exclude"
  # next dev writes untracked AGENTS.md and CLAUDE.md into its app's directory, which a worker's commit
  # would sweep up. Excluded only in the Next.js app directories below the root: the exclude is shared by
  # every checkout of the repo, where a ticket may add a root or nested CLAUDE.md, or a vendored skill its
  # AGENTS.md. A tracked one is never excluded, so edits to it still commit. The apps are read from what
  # is tracked each time a worker is spawned here, so an app a ticket adds is covered from its next session.
  next_app_dirs | while IFS= read -r d; do
    { exclude_from_git "/$d/AGENTS.md" && exclude_from_git "/$d/CLAUDE.md"; } || exit 1
  done || say "WARNING: could not add generated AGENTS.md and CLAUDE.md files to the git exclude"
  rm -f "$MARKER"
  say "done"
  say "steps=$STEPS"
  say "worktree=$WT"
  say "branch=$BRANCH"
  case "$DB_MODE" in ticket) say "database=$([ -n "$MULTI" ] && printf '%s\n' "$APPS" | cut -f2 | paste -sd , - || echo "$DB")" ;; *) say "database=none" ;; esac
  if [ -n "$MIGRATE_FAILED" ]; then say "migrate=failed"; fi
  if [ -n "$FAILED_DBS" ]; then say "migrate-failed=$FAILED_DBS"; fi
  if [ -n "${DESIGN_PARK:-}" ]; then say "design-park=$DESIGN_PARK"; fi
}

# A branch can be checked out in only one worktree. Another worktree holding it is detached at the same
# commit, which keeps its folder and files, only when nothing there can be lost or disturbed: no
# changes, no untracked files, no stash on the branch, HEAD equal to origin's, and no process working
# in it. Anything else fails, naming the folder and what it holds.
free_branch() {
  local line path="" holder="" why st tracked untracked stashed head up ahead users
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) path="${line#worktree }" ;;
      "branch refs/heads/$BRANCH") holder="$path" ;;
    esac
  done < <(git -C "$MAIN" worktree list --porcelain)
  [ -n "$holder" ] || return 0
  why="branch $BRANCH is checked out in another worktree, $holder,"
  [ -d "$holder" ] || fail "$why which no longer exists — run git worktree prune"
  st="$(git -C "$holder" status --porcelain --untracked-files=normal 2>&1)" || fail "$why and git cannot read it: $st"
  tracked="$(printf '%s\n' "$st" | grep -v '^??' || true)"
  untracked="$(printf '%s\n' "$st" | grep '^??' || true)"
  [ -z "$tracked" ] || fail "$why which has uncommitted changes:
$tracked"
  [ -z "$untracked" ] || fail "$why which has untracked files:
$untracked"
  stashed="$(git -C "$MAIN" stash list --format=%gs | grep -F -e "WIP on $BRANCH: " -e "On $BRANCH: " || true)"
  [ -z "$stashed" ] || fail "$why and the branch has stashed work:
$stashed"
  git -C "$MAIN" show-ref --verify --quiet "refs/remotes/origin/$BRANCH" \
    || fail "$why and $BRANCH is not on origin, so its commits are not pushed"
  head="$(git -C "$holder" rev-parse HEAD)"; up="$(git -C "$MAIN" rev-parse "refs/remotes/origin/$BRANCH")"
  if [ "$head" != "$up" ]; then
    ahead="$(git -C "$MAIN" rev-list --count "$up..$head")"
    [ "$ahead" = 0 ] || fail "$why which has $ahead commit(s) not pushed to origin/$BRANCH"
    fail "$why which is behind origin/$BRANCH"
  fi
  users="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const { dirUsers, usersText } = await import(pathToFileURL(process.argv[1]).href);
    const users = dirUsers(process.argv[2], [process.pid, process.ppid, Number(process.argv[3])]);
    console.log(users ? usersText(users) : "?");
  ' "$DESK_ENV_DIR/suite-wait.mjs" "$holder" "$$")" || fail "$why and its processes could not be read"
  [ "$users" != "?" ] || fail "$why and no process working directories could be read to tell whether it is in use"
  [ -z "$users" ] || fail "$why which is the working directory of $users"
  git -C "$holder" checkout --quiet --detach || fail "$why and detaching it failed"
  say "branch $BRANCH was checked out in $holder, clean and level with origin — detached that worktree at ${head:0:12} to free the branch"
}

# A branch another session owns (DESK_BRANCH_FROM_ORIGIN) is brought to origin's tip in a worktree
# that already has it, as a reader wants the head the PR is at. Fast-forward only: work there that
# origin does not have fails setup, naming the branch, rather than be moved or lost.
to_origin_tip(){ # to_origin_tip <worktree>
  [ -n "${DESK_BRANCH_FROM_ORIGIN:-}" ] || return 0
  local rc=0 out held=""
  desk_timeout "$FETCH_LIMIT" git -C "$MAIN" fetch origin --quiet || rc=$?
  [ "$rc" -eq 0 ] || fail "git fetch origin failed ($rc), so $BRANCH could not be brought to origin's tip"
  git -C "$MAIN" show-ref --verify --quiet "refs/remotes/origin/$BRANCH" || return 0
  # A design an earlier prepare shadowed here would make git refuse the move; prepare shadows it again.
  # One holding a save is left as it is (exit 3, `held:` naming it), so the move may still be refused.
  if ! out="$(cd "$1" && node "$DESK_ENV_DIR/desk-design.mjs" unshadow 2>&1)"; then
    say "WARNING: desk-design unshadow in $1: $out"
    held=", or a design left shadowed there is in the way: $out"
  fi
  git -C "$1" merge --ff-only --quiet "origin/$BRANCH" 2>/dev/null \
    || fail "$BRANCH in $1 cannot fast-forward to origin/$BRANCH (it has commits origin does not$held) — refusing to hand out a copy behind the PR"
  say "brought $BRANCH to origin's tip $(git -C "$1" rev-parse --short=12 HEAD)"
}

# A kept worktree on another branch (or detached) is switched to the ticket's branch only when nothing
# can be lost: no changes, no untracked files, and HEAD at the very commit the ticket's branch is at (the
# local branch, else origin's). An adopted PR's -takeover branch, cut at the original's head, is so.
# Anything else fails as before, naming the branch the worktree is on and what holds it there.
switch_kept() {
  local have="$1" on="branch '${1:-?}'" ref target head st why
  [ -n "$have" ] || on="a detached HEAD"
  why="$WT is on $on, not $BRANCH — refusing to hand it out for this ticket"
  if git -C "$MAIN" show-ref --verify --quiet "refs/heads/$BRANCH"; then ref="refs/heads/$BRANCH"
  elif git -C "$MAIN" show-ref --verify --quiet "refs/remotes/origin/$BRANCH"; then ref="refs/remotes/origin/$BRANCH"
  else fail "$why: $BRANCH is neither a local branch nor on origin"; fi
  target="$(git -C "$MAIN" rev-parse "$ref^{commit}")"; head="$(git -C "$WT" rev-parse HEAD 2>/dev/null || true)"
  [ "$head" = "$target" ] || fail "$why: it is at ${head:0:12}, and $BRANCH at ${target:0:12}"
  st="$(git -C "$WT" status --porcelain --untracked-files=normal 2>&1)" || fail "$why: git cannot read it: $st"
  [ -z "$st" ] || fail "$why: it has changes:
$st"
  local check; check=$(node "$DESK_ENV_CLI" branch-check "$BRANCH" 2>&1) || fail "${check#desk: }"
  if [ "$ref" = "refs/heads/$BRANCH" ]; then free_branch; git -C "$WT" checkout --quiet "$BRANCH" || fail "$why: git checkout $BRANCH failed"
  else git -C "$WT" checkout --quiet -b "$BRANCH" --track "origin/$BRANCH" || fail "$why: git checkout -b $BRANCH origin/$BRANCH failed"; fi
  say "$WT was on $on, clean and at ${target:0:12}, the commit $BRANCH is at — switched it to $BRANCH"
}

mkdir -p "$DESK_WORKTREES_DIR"
step_done config

if [ -d "$WT" ] && [ ! -f "$MARKER" ]; then
  say "worktree already exists at $WT — leaving its code alone"
  have_branch="$(git -C "$WT" branch --show-current 2>/dev/null || true)"
  [ "$have_branch" = "$BRANCH" ] || switch_kept "$have_branch"
  to_origin_tip "$WT"; step_done checkout
  lfs_files; step_done lfs
  # ...but ALWAYS re-sync the harness rules and the agent links (a worktree created before either
  # existed has none), and re-apply the database rule, so the `database=` line below is true now.
  sync_local_settings; step_done settings
  sync_agents lenient; step_done agents
  # An env copy made before keys were left out still holds them, and the migrate or seed below runs
  # repo code that reads it: take them out of the files already there first (copy-env.sh --existing).
  env_rc=0; ( cd "$WT" && bash "$DESK_ENV_DIR/copy-env.sh" --existing ) || env_rc=$?
  [ "$env_rc" -ne 3 ] || fail "an env file in $WT may still hold a key — refusing to set it up"
  step_done env
  databases; step_done databases
  remigrate_if_needed; step_done migrate
  prepare_design; step_done design
  finish
  exit 0
fi

if [ -d "$WT" ]; then
  # A previous run was killed between creating the worktree and finishing. Finish it now, and treat
  # it as ours to remove if this attempt fails too.
  say "found $MARKER — a previous setup did not finish; completing it"
  grep -q '^created_branch=1' "$MARKER" 2>/dev/null && CREATED_BRANCH=1
  CREATED_WT=1
  [ "$(git -C "$WT" branch --show-current 2>/dev/null)" = "$BRANCH" ] && to_origin_tip "$WT"
elif [ -n "$FROZEN" ]; then
  say "fetching $FROZEN from $MAIN, and only the history it reaches"
  CREATED_WT=1
  git init -q "$WT"
  git -C "$WT" fetch -q --no-tags --upload-pack 'git -c uploadpack.allowAnySHA1InWant=true upload-pack' "$MAIN" "$FROZEN"
  git -C "$WT" checkout -q -B "$BRANCH" FETCH_HEAD
  rm -f "$WT/.git/FETCH_HEAD"
else
  rc=0; desk_timeout "$FETCH_LIMIT" git -C "$MAIN" fetch origin --quiet || rc=$?
  case "$rc" in
    0) ;;
    124|137) fail "git fetch origin did not answer within ${FETCH_LIMIT}s" ;;
    *) fail "git fetch origin exited $rc" ;;
  esac
  if git -C "$MAIN" show-ref --verify --quiet "refs/heads/$BRANCH"; then
    say "branch $BRANCH already exists — checking it out into the worktree"
    free_branch
    git -C "$MAIN" worktree add "$WT" "$BRANCH" --quiet
    to_origin_tip "$WT"
  elif [ -n "${DESK_BRANCH_FROM_ORIGIN:-}" ] && git -C "$MAIN" show-ref --verify --quiet "refs/remotes/origin/$BRANCH"; then
    # A branch another session owns (a cloud worker's), checked out as origin has it for a worker that
    # only reads it (a review try): never cut afresh from the base.
    say "branch $BRANCH is on origin only — checking it out from origin/$BRANCH"
    git -C "$MAIN" worktree add -b "$BRANCH" "$WT" "origin/$BRANCH" --quiet
    CREATED_BRANCH=1
  else
    say "creating $BRANCH off $BASE"
    git -C "$MAIN" worktree add -b "$BRANCH" "$WT" "$BASE" --quiet
    CREATED_BRANCH=1
  fi
  CREATED_WT=1
  printf 'ticket=%s\nbranch=%s\ncreated_branch=%s\nstarted=%s\n' "$TICKET" "$BRANCH" "${CREATED_BRANCH:-0}" "$(date -u +%FT%TZ)" > "$MARKER"
  exclude_from_git '/.desk-setup-incomplete'
fi
step_done checkout
lfs_files; step_done lfs

# copy-env.sh finds the primary checkout via the shared git common dir, so it is
# portable and must run from inside the new worktree.
say "seeding env files"
( cd "$WT" && DESK_ENV_FROM="${FROZEN:+$MAIN}" bash "$DESK_ENV_DIR/copy-env.sh" ); step_done env

sync_local_settings; step_done settings
databases; step_done databases

if [ -n "$INSTALL_CMDS" ]; then
  say "installing dependencies (this is the slow part)"
  install_twice; step_done install
else
  say "config §4 Install is none — no install step"
fi

if [ -z "$FROZEN" ]; then
  say "linking subagents"
  sync_agents strict; step_done agents
fi

if [ "$DB_MODE" = ticket ]; then migrate_db; step_done migrate; fi
prepare_design; step_done design

finish
