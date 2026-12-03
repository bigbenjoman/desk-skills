# shellcheck shell=bash
# Shared resolver for the desk/bin shell scripts. Source it:
#   . "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/desk-env.sh"
#
# Config parsing and the id -> config row map live in desk-env.mjs (one parser, one map); this
# file wraps it and adds the portable shell helpers, so Linux, WSL and macOS differ in these two
# files and nowhere else. Resolution order everywhere: environment variable -> config -> default,
# where DESK_CONFIG_FILE's rows (desk-env.mjs configFileRows) are read before the repo's config.
# Identity-shaped values (GitHub handle, Jira name, repo root) have no default and fail loudly.

DESK_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESK_ENV_MJS="$DESK_ENV_DIR/desk-env.mjs"
# The command line every `node … <command>` below runs; desk-env.mjs is the module it imports.
DESK_ENV_CLI="$DESK_ENV_DIR/desk-env-cli.mjs"

command -v node >/dev/null 2>&1 || { echo "desk: node is required and is not on PATH" >&2; return 1 2>/dev/null || exit 1; }

desk_cfg()  { _desk_read G get "$1"; }      # desk_cfg <config id>      (exit 3 if unset)
desk_list() { _desk_read L list "$1"; }     # desk_list <config id>: every item, one per line (exit 3 if unset)
desk_perm() { _desk_read P perm "$1"; }     # desk_perm <permission id> -> yes|ask|no|never|stop
desk_perm_or_unset() { _desk_read U perm-or-unset "$1"; } # as desk_perm, but exit 3 when the row is unset
desk_budget() { _desk_read B budget "$1"; } # desk_budget worker|batch -> <usd>|none (exit 4 if malformed)
desk_perm_fresh() { node "$DESK_ENV_CLI" perm "$1"; } # desk_perm, read from the file now

# Config is read once per script: desk_load_config (desk_load_paths runs it) takes every value the
# readers above give in one node run, and they answer from it for the rest of the script. So a long
# script sees the config as it was at that point, and an edit made while it runs is not seen. A value
# that must follow such an edit is read with desk_perm_fresh, or straight from desk-env.mjs as the
# merge driver's merge-grant is. The snapshot holds only while the inputs it was read under are
# unchanged (the directory, HOME, and the variables in _desk_inputs); otherwise, and for an id it
# lacks or a read that failed when it was taken, each read runs node as before. It is not exported: a child script takes its own.
_desk_inputs() {
  _DESK_INPUTS="${HOME:-}|${PWD:-}|${DESK_REPO_DIR:-}|${DESK_REPO_OVERRIDE:-}|${DESK_CONFIG:-}|${DESK_CONFIG_ROOT:-}|${DESK_CONFIG_FILE:-}|${DESK_MACHINE:-}|${DESK_BATCH:-}|${AUTOPILOT_BUDGET_USD:-}|${AUTOPILOT_BATCH_BUDGET_USD:-}"
}
# desk_load_config: takes the snapshot, unless one under the same inputs is held. Never fails: without
# one, every read runs node.
desk_load_config() {
  local out
  _desk_inputs
  [ -n "${_DESK_SNAPSHOT:-}" ] && [ "$_DESK_SNAPSHOT" = "$_DESK_INPUTS" ] && return 0
  _DESK_SNAPSHOT=""
  out="$(node "$DESK_ENV_CLI" config 2>/dev/null)" || return 0
  eval "$out"
  _DESK_SNAPSHOT="$_DESK_INPUTS"
}
# _desk_read <kind> <command> <id>: what desk-env.mjs <command> <id> prints, from the snapshot.
_desk_read() {
  local n v
  _desk_inputs
  if [ -n "${_DESK_SNAPSHOT:-}" ] && [ "$_DESK_SNAPSHOT" = "$_DESK_INPUTS" ]; then
    case "$3" in
      ''|*[!a-z0-9-]*) ;;
      *) n="_DESK_$1_${3//-/_}"; v="${!n:-}"
         case "$v" in
           =*) printf '%s' "${v#=}"; return 0 ;;
           '!') return 3 ;;
         esac ;;
    esac
  fi
  node "$DESK_ENV_CLI" "$2" "$3"
}

# desk_tool_args worker|triage|none: sets DESK_TOOL_ARGS to the --tools flag a headless claude -p call
# is launched with (worker-tools.mjs), or to nothing when AUTOPILOT_DEFAULT_TOOLS is set, so the
# call gets Claude Code's default tool list. Expand it as ${DESK_TOOL_ARGS[@]+"${DESK_TOOL_ARGS[@]}"}.
desk_tool_args() {
  local list
  DESK_TOOL_ARGS=()
  [ -n "${AUTOPILOT_DEFAULT_TOOLS:-}" ] && return 0
  list="$(node "$DESK_ENV_DIR/worker-tools.mjs" "$1")" || return 1
  # An empty list launches a session with no tools at all; only none means that.
  [ -n "$list" ] || [ "$1" = none ] || { echo "desk: worker-tools.mjs $1 printed an empty tool list" >&2; return 1; }
  # shellcheck disable=SC2034  # read by the scripts that source this file
  DESK_TOOL_ARGS=(--tools "$list")
}

# desk_where: exports DESK_SLUG_WHERE, DESK_CONFIG_PATH, DESK_CREDS for the cwd's repo; fails outside one.
desk_where() {
  local out
  out="$(node "$DESK_ENV_CLI" where)" || { echo "desk: not inside a git repo; no repo config to use" >&2; return 1; }
  eval "$out"
  DESK_SLUG_WHERE="$SLUG" DESK_CONFIG_PATH="$CONFIG" DESK_CREDS="$CREDS"
  export DESK_SLUG_WHERE DESK_CONFIG_PATH DESK_CREDS
  [ "$EXISTS" = yes ] || { echo "desk: no config for $SLUG at $CONFIG. Run /desk-setup in this repo." >&2; return 1; }
}

# desk_take_batch "$@": takes `--batch <name>` (or `--batch=<name>`) out of the arguments, up to a bare
# `--`, through desk-env.mjs's takeBatchArg, and exports it as DESK_BATCH so this script and every child
# act on that batch. The other arguments are left in DESK_ARGS, in order; follow with
#   set -- ${DESK_ARGS[@]+"${DESK_ARGS[@]}"}
# A missing name, or two different names from either source, fails with exit 4 and nothing exported.
desk_take_batch() {
  local out
  out="$(node "$DESK_ENV_CLI" take-batch "$@")" || return 4
  eval "$out"
}

# Autopilot entry points only (triage.sh, merge-driver.sh; pass.mjs does the same in node): export
# the queue's batch base as DESK_DEFAULT_BRANCH before desk_load_paths, so this process and every
# child targets it. No base set is a no-op. An unreadable base, or one contradicting an
# already-exported DESK_DEFAULT_BRANCH, fails: falling back to the config's default would send the
# batch's work to the wrong branch silently. See batchBase() in desk-env.mjs.
desk_apply_batch_base() {
  local b rc
  b="$(node "$DESK_ENV_CLI" batch-base)"; rc=$?
  [ "$rc" = 3 ] && return 0
  [ "$rc" = 0 ] && [ -n "$b" ] || { echo "desk: could not read the batch base from the queue (exit $rc)" >&2; return 1; }
  if [ -n "${DESK_DEFAULT_BRANCH:-}" ] && [ "$DESK_DEFAULT_BRANCH" != "$b" ]; then
    echo "desk: DESK_DEFAULT_BRANCH=$DESK_DEFAULT_BRANCH contradicts the batch base $b. Unset one; refusing to guess." >&2
    return 1
  fi
  export DESK_DEFAULT_BRANCH="$b"
}

# Sets and exports each `KEY='value'` line of desk-env.mjs output, so the keys are named only there.
desk_export_assigned() {
  local k
  eval "$1"
  while IFS= read -r k; do
    if [ -n "$k" ]; then export "${k?}"; fi
  done <<EOF
$(printf '%s\n' "$1" | sed -n 's/^\([A-Z_][A-Z0-9_]*\)=.*/\1/p')
EOF
}

# Exports every value `desk-env.mjs paths` prints (DESK_REPO_ROOT, DESK_DEFAULT_BRANCH, DESK_STATE,
# DESK_QUEUE and the rest), then takes the config snapshot. Fails (non-zero) with the resolver's
# message if the repo root is unset.
desk_load_paths() {
  local out
  out="$(node "$DESK_ENV_CLI" paths)" || return 1
  desk_export_assigned "$out"
  desk_load_config
}

# Exports DESK_GITHUB_HANDLE and DESK_JIRA_NAME, or fails loudly.
desk_load_identity() {
  local out
  out="$(node "$DESK_ENV_CLI" identity)" || return 1
  desk_export_assigned "$out"
}

# Headless `claude -p` needs the grant before it launches, because it cannot ask.
#   desk_require_headless          a detached worker: `yes`, or `ask` with AUTOPILOT_USER_APPROVED=1
#   desk_require_headless triage   a read-only, foreground triage pass: `yes` or `ask`. The batch is
#                                    confirmed once, at Stage 3, before any worker spawns; triage runs
#                                    first so that one question round has something to ask about.
desk_require_headless() {
  local p mode="${1:-worker}" key
  key="$(node "$DESK_ENV_CLI" key autopilot-workers)"
  p="$(desk_perm autopilot-workers)"
  case "$p" in
    yes) return 0 ;;
    ask) [ "$mode" = triage ] && return 0
         [ -n "${AUTOPILOT_USER_APPROVED:-}" ] && return 0
         echo "FAIL: config §3 $key is ask — confirm this batch with the user, then export AUTOPILOT_USER_APPROVED=1" >&2 ;;
    *)   echo "FAIL: config §3 $key is $p — refusing to launch a headless claude -p. Run /desk-setup to change it." >&2 ;;
  esac
  return 1
}

# timeout(1) is GNU coreutils: absent on stock macOS. gtimeout (brew coreutils), then a perl alarm.
# On timeout every one kills the command's whole process group, TERM then KILL 2s later, so a child
# the command started (docker exec under a wrapper, a shell's pipeline) does not outlive it. 124 on
# timeout (137 from timeout(1) when the command outlived the TERM), otherwise the command's own
# status (128+n when a signal ended it).
# Only GNU's timeout(1) is used: Ubuntu 26.04 ships uutils' as `timeout`, whose KILL reaches the
# command but not the group, so a child of a command deaf to TERM outlived it. Read once per shell.
desk_timeout() {
  local secs="$1"; shift
  if [ -z "${_desk_timeout_bin:-}" ]; then
    _desk_timeout_bin=perl
    local t; for t in timeout gtimeout; do
      command -v "$t" >/dev/null 2>&1 || continue
      case "$("$t" --version 2>/dev/null)" in *"GNU coreutils"*) _desk_timeout_bin=$t; break ;; esac
    done
  fi
  if [ "$_desk_timeout_bin" = perl ]; then desk_timeout_perl "$secs" "$@"
  else "$_desk_timeout_bin" -k 2 "$secs" "$@"
  fi
}

# The fallback, separate so a test can run it where timeout(1) exists. The command leads its own
# process group (set on both sides of the fork, so an early kill still finds it), and INT, TERM and
# HUP sent to this wrapper are passed on to that group, as timeout(1) does. A command those end
# exits 128+n, not 0, so a forwarded Ctrl-C never reads as success.
desk_timeout_perl() {
  perl -MPOSIX -e '
    my $s = shift @ARGV; my $pid = fork();
    if (!defined $pid) { exit 125 }
    if ($pid == 0) { setpgrp(0, 0); exec @ARGV or exit 127 }
    setpgrp($pid, $pid);
    my $grp = sub { kill($_[0], -$pid) or kill($_[0], $pid) };
    $SIG{$_} = sub { $grp->($_[0]) } for qw(INT TERM HUP);
    $SIG{ALRM} = sub {
      $grp->("TERM");
      for (1 .. 20) { waitpid($pid, WNOHANG); last unless kill(0, -$pid); select(undef, undef, undef, 0.1) }
      $grp->("KILL"); exit 124 };
    alarm $s;
    1 until waitpid($pid, 0) == $pid || !$!{EINTR};
    exit($? & 127 ? 128 + ($? & 127) : $? >> 8);' "$@"
}

# Run a command in a new session so it outlives the caller. setsid(1) is util-linux: absent on macOS,
# where perl's POSIX::setsid does the same. Call it backgrounded: `desk_detach cmd ... >>log 2>&1 &`.
desk_detach() {
  if command -v setsid >/dev/null 2>&1; then exec setsid nohup "$@"
  elif command -v perl >/dev/null 2>&1; then exec nohup perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' "$@"
  else exec nohup "$@"
  fi
}

# GNU and BSD sed disagree on -i. Rewrite through a temp file and copy back to keep the file's mode.
desk_sed_inplace() { # desk_sed_inplace <sed -E expression> <file>
  local tmp="$2.desk-sed.$$"
  sed -E "$1" "$2" > "$tmp" && cat "$tmp" > "$2"; local rc=$?
  rm -f "$tmp"; return $rc
}

desk_port_in_use() { node "$DESK_ENV_CLI" port-in-use "$1"; }
desk_uuid()        { node "$DESK_ENV_CLI" uuid; }
desk_mem()         { node "$DESK_ENV_CLI" mem "${1:-status}"; }
desk_realdir()     { (cd "$1" 2>/dev/null && pwd -P); }
