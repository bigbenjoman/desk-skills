# shellcheck shell=bash
# Sourced by merge-driver.sh, before it reads its arguments, so a batch's driver and the repo's one
# driver (merge-driver-repo.sh) share their lock, their waits, their reading of a signed-out gh and
# their author filter. The caller defines log, stop_if_asked and pause (which ends in pause_for), and
# keeps SLEEP_PID.

# by_author <login> [<limit>] < PR list JSON (with author) -> the PRs that login opened, case aside, or
# all with no login. Fails on input that is not a list, and on a list at least <limit> long (when given
# and above 0), which may have left the author's out. A driver lists by base and state and filters the
# author here, never with gh's --author: that is a GitHub search, which fails while searches are refused
# though ordinary reads still work.
by_author(){
  jq -ce --arg a "$1" --argjson lim "${2:-0}" '
    if type != "array" then error("not a PR list")
    elif $lim > 0 and length >= $lim then error("the PR list reached its limit of \($lim), so it may have left PRs out")
    else [.[] | select($a == "" or ((.author.login // "") | ascii_downcase) == ($a | ascii_downcase))] end'
}

# lock_take <dir> [point]: makes the lock <dir> holding this shell's pid. A dead holder's lock is taken
# over; a lock with no pid yet is a driver starting up, waited on for up to a minute, or with point
# left to it at once. Fails, with LOCK_HOLDER set, while a live holder other than this shell has it
# (LOCK_HOLDER empty: one is starting).
LOCK_HOLDER=""
lock_take(){
  local d="$1" holder
  LOCK_HOLDER=""
  while ! mkdir "$d" 2>/dev/null; do
    holder="$(cat "$d/pid" 2>/dev/null || true)"
    [ "$holder" = "$$" ] && return 0
    # shellcheck disable=SC2034  # read by the scripts that source this file, in their lock-held message
    if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then LOCK_HOLDER="$holder"; return 1; fi
    if [ -z "$holder" ] && [ -z "$(find "$d" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      [ "${2:-}" = point ] && return 1
      sleep 1; continue
    fi
    mv "$d" "$d.stale.$$" 2>/dev/null && rm -rf "$d.stale.$$"   # atomic takeover of a dead holder's lock
  done
  echo "$$" > "$d/pid"
}

# signed_out <rc> <gh's stderr file>: whether a gh call failed because gh is signed out (gh's own exit
# code for it, or a 401).
signed_out(){ [ "$1" -eq 4 ] || grep -qiE 'gh auth login|not logged in|HTTP 401|bad credentials' "$2" 2>/dev/null; }

# pause_for <secs>: the wait itself. The sleep runs in the background, since `wait` returns as soon as
# TERM arrives where a foreground sleep would not.
pause_for(){
  stop_if_asked
  sleep "$1" & SLEEP_PID=$!
  wait "$SLEEP_PID"; kill "$SLEEP_PID" 2>/dev/null; SLEEP_PID=""
  stop_if_asked
}

# hold_left <epoch>: the seconds from now until a confirmation hold ends at <epoch>, at least 1 and at
# most the 120s a loop with ready PRs waits anyway.
hold_left(){ local left=$(( $1 - $(date +%s) )); [ "$left" -ge 1 ] || left=1; [ "$left" -le 120 ] || left=120; echo "$left"; }

# The pause after a loop with no ready PR: MERGE_DRIVER_IDLE_SECS, doubled on each such loop in a row
# (IDLE_RUN) up to MERGE_DRIVER_IDLE_MAX_SECS, in slices of MERGE_DRIVER_WAKE_SECS. Where the caller sets
# WAKE_GAP_SECS, a wake cuts a pause short at most once in that many seconds (LAST_WAKE), so workers
# exiting often cannot keep it at a slice; at 0 every wake cuts it short.
IDLE_SECS="${MERGE_DRIVER_IDLE_SECS:-60}"; IDLE_MAX_SECS="${MERGE_DRIVER_IDLE_MAX_SECS:-600}"; WAKE_SECS="${MERGE_DRIVER_WAKE_SECS:-60}"
WAKE_GAP_SECS=0
IDLE_RUN=0; LAST_WAKE=0
# IDLE_FILE, where the caller sets it, keeps IDLE_RUN as `<run> <epoch>` across a restart of the driver.
IDLE_FILE=""
idle_settings(){
  local v
  for v in IDLE_SECS IDLE_MAX_SECS WAKE_SECS; do
    case "${!v}" in ''|0*|*[!0-9]*) echo "FAIL: MERGE_DRIVER_$v is '${!v}' — want a whole number of seconds above 0" >&2; exit 2 ;; esac
  done
}
now_s(){ date +%s; }
idle_save(){ [ -z "$IDLE_FILE" ] || printf '%s %s\n' "$IDLE_RUN" "$(now_s)" > "$IDLE_FILE" 2>/dev/null || true; }
idle_reset(){ IDLE_RUN=0; idle_save; }
# idle_restore: takes up the saved run when it was saved within two of the longest pauses, so a driver
# restarted mid-backoff carries on and one that was down a long while starts again at the first pause.
idle_restore(){
  local run="" at=""
  [ -n "$IDLE_FILE" ] && [ -f "$IDLE_FILE" ] || return 0
  read -r run at < "$IDLE_FILE" || true
  case "$run$at" in ''|*[!0-9]*) return 0 ;; esac
  [ $(( $(now_s) - at )) -gt $(( IDLE_MAX_SECS * 2 )) ] || IDLE_RUN="$run"
}
# idle_pause <mark> <loop|sweep> <path>...: ends early once any <path> (the repo's exits folder, where a
# worker's exit lands, or a batch's merge-driver/wake, which the pass touches as a PR leaves draft) has
# changed since <mark> was touched, as the loop began; within WAKE_GAP_SECS of the last such end, it ends
# as that gap does instead.
idle_pause(){
  local mark="$1" what="$2" secs="$IDLE_SECS" i=0 left slice woke="" gap cut=""
  shift 2
  while [ "$i" -lt "$IDLE_RUN" ] && [ "$secs" -lt "$IDLE_MAX_SECS" ]; do secs=$((secs * 2)); i=$((i + 1)); done
  [ "$secs" -le "$IDLE_MAX_SECS" ] || secs="$IDLE_MAX_SECS"
  IDLE_RUN=$((IDLE_RUN + 1)); idle_save
  [ "$IDLE_RUN" -eq 1 ] || log "idle $what $IDLE_RUN in a row: next look in ${secs}s, sooner once a worker exits or a PR leaves draft"
  left="$secs"
  while [ "$left" -gt 0 ]; do
    slice="$WAKE_SECS"; [ "$slice" -le "$left" ] || slice="$left"
    pause "$slice"
    left=$((left - slice))
    [ "$left" -gt 0 ] || break
    [ -n "$woke" ] || woke=$(find "$@" -maxdepth 0 -newer "$mark" 2>/dev/null | head -1)
    [ -n "$woke" ] || continue
    gap=$(( LAST_WAKE + WAKE_GAP_SECS - $(now_s) ))
    if [ "$gap" -le 0 ]; then cut=1; break; fi
    if [ "$gap" -lt "$left" ]; then left="$gap"; cut=1; fi
  done
  [ -n "$cut" ] || return 0
  LAST_WAKE=$(now_s)
  case "$woke" in */wake) log "woken: a PR left draft — looking again now" ;; *) log "woken: a worker exited — looking again now" ;; esac
}
