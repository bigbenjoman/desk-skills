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
    else [.[] | select($a == "" or ((.author.login // "") | ascii_downcase | ltrimstr("app/")) == ($a | ascii_downcase | ltrimstr("app/")))] end'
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
# code for it, or a 401). Never a read the gh wrapper held for an empty budget (exit 75, gh-budget.mjs
# BUDGET_EXIT), which is unread: whatever its message says, it is not a sign-in problem.
signed_out(){ [ "$1" -ne 75 ] && { [ "$1" -eq 4 ] || grep -qiE 'gh auth login|not logged in|HTTP 401|bad credentials' "$2" 2>/dev/null; }; }
# gh_err_line <gh's stderr file> -> its last line that says anything, cut to 300 characters, or "no error
# text" where it holds none: what a failed read is logged with.
gh_err_line(){ local l; l=$(grep -v '^[[:space:]]*$' "$1" 2>/dev/null | tail -1 | cut -c1-300); printf '%s' "${l:-no error text}"; }

# mirror_look <repo>: how this loop reads PRs (mirror/reads.mjs look, MIRROR_READS its path), into
# MIRROR_MODE: `on` from the GitHub mirror's copy, `degraded` live with the mirror down, `off` live as
# before. Read once per loop, with MIRROR_WHY (why it is not on) and MIRROR_SEQ, the repo's sequence number
# in the mirror (reads.mjs lookSeq), which a wait after this loop waits from, so a change the mirror records
# while the loop runs ends that wait at once. The wait and the write notice are mirror/mirror.mjs's own
# (MIRROR_CLI its path).
MIRROR_SEQ=""; MIRROR_WHY=""; MIRROR_REPO=""
mirror_look(){
  local l
  MIRROR_REPO="$1"
  l=$(node "$MIRROR_READS" look "$1" 2>/dev/null </dev/null)
  MIRROR_MODE=${l%%$'\t'*}; l=${l#*$'\t'}; MIRROR_SEQ=${l%%$'\t'*}; MIRROR_WHY=${l#*$'\t'}
  case "$MIRROR_MODE" in on|off|degraded) ;; *) MIRROR_MODE=off; MIRROR_SEQ=""; MIRROR_WHY="" ;; esac
  case "$MIRROR_SEQ" in ''|*[!0-9]*) MIRROR_SEQ="" ;; esac
}
# mirror_waits: whether a pause waits on the mirror rather than a timer: mirror reads on, and a sequence
# number to wait from.
mirror_waits(){ [ "${MIRROR_MODE:-off}" = on ] && [ -n "$MIRROR_SEQ" ] && [ -n "$MIRROR_REPO" ]; }
# mirror_slice <secs> -> 0 once the mirror records a change to the repo's PRs (its sequence number passes
# MIRROR_SEQ), 1 when <secs> pass first, 2 when the wait itself failed. The wait runs in the background,
# as pause_for's sleep does, so TERM ends it; it reads files only, never GitHub.
mirror_slice(){
  local rc
  [ -z "${MERGE_DRIVER_ONE_LOOP:-}" ] || pause "$1"
  stop_if_asked
  node "$MIRROR_CLI" wait "$MIRROR_REPO" --since "$MIRROR_SEQ" --timeout "$1" >/dev/null 2>&1 </dev/null & SLEEP_PID=$!
  wait "$SLEEP_PID"; rc=$?; kill "$SLEEP_PID" 2>/dev/null; SLEEP_PID=""
  stop_if_asked
  case "$rc" in 0|1) return "$rc" ;; *) return 2 ;; esac
}
# mirror_recheck -> 0 when the mirror's sequence number has passed MIRROR_SEQ after all; else MIRROR_MODE and
# MIRROR_WHY are read again (mirror_look), MIRROR_SEQ kept, and 1: a mirror no longer on (its heartbeat
# over 10 minutes old, or the row turned off) leaves the rest of the pause to a timer.
mirror_recheck(){
  local was="$MIRROR_SEQ"
  mirror_look "$MIRROR_REPO"
  if [ "$MIRROR_MODE" = on ] && [ -n "$MIRROR_SEQ" ] && [ "$MIRROR_SEQ" -gt "$was" ]; then return 0; fi
  MIRROR_SEQ="$was"; return 1
}
# degraded_note <what>: with mirror reads on but no mirror to wait on, logs that <what> is timed instead.
degraded_note(){ [ "${MIRROR_MODE:-off}" = off ] || mirror_waits || log "mirror-degraded: ${MIRROR_WHY:-the GitHub mirror cannot be waited on} — $1 on a timer"; }

# mirror_note <n>: after the driver's own write to PR <n> (a merge, a branch update, a rerun, an auto-merge
# turned off), with mirror reads not off, asks the mirror to fetch it again (mirror.mjs touch): until it
# has, the mirror's reads of the PR are unread, so the driver's next read shows the write.
mirror_note(){
  [ "${MIRROR_MODE:-off}" != off ] || return 0
  node "$MIRROR_CLI" touch "$REPO" "$1" >/dev/null 2>&1 </dev/null \
    || log "#$1 the GitHub mirror could not be asked to fetch it again after this write — its copy may predate the write until its next cycle"
}
# write_confirm <n> <update|rerun|disarm> <sha> [<check>...] -> 0 to make the write; 1 skipped as the PR
# changed, 2 skipped as the read failed, each logged.
# With mirror reads on, the driver decided the write on the mirror's copy, so one live read of the PR comes
# first (gh-confirm.mjs write): a PR no longer as that decision assumed (merged or closed; for an update or
# rerun at another head than <sha>; for a rerun, a <check> no longer failed; for a disarm, no auto-merge
# armed) is not written to, nor one the read could not reach. Off or degraded, the decision rests on a
# live read already, so nothing more is read.
MDL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
write_confirm(){
  local n="$1" kind="$2" sha="$3" out rc c what args=()
  shift 3
  [ "${MIRROR_MODE:-off}" = on ] || return 0
  for c in "$@"; do args+=(--check "$c"); done
  case "$kind" in update) what="branch update" ;; rerun) what="rerun" ;; *) what="auto-merge turn-off" ;; esac
  out=$(node "$MDL_DIR/gh-confirm.mjs" write "$kind" "$n" ${sha:+--sha "$sha"} ${args[@]+"${args[@]}"} --repo "$REPO" 2>/dev/null </dev/null); rc=$?
  [ -n "$out" ] || out=$'unread\tgh-confirm.mjs gave no answer'
  case "$rc" in
    0) return 0 ;;
    3) log "#$n $what skipped: GitHub's live read says ${out#*$'\t'}, unlike the mirror's copy it was decided on — looked at again next loop"; return 1 ;;
    *) log "#$n $what not made: the live read before it failed (${out#*$'\t'}), and it was decided on the GitHub mirror's copy — tried again next loop"; return 2 ;;
  esac
}
# gh_pr_view <n> <fields>: PR <n> of $REPO as open_prs (below) reads a list: with MIRROR_MODE on, the
# mirror's copy with its `fingerprint`, or exit 3 (unread this loop, a refresh asked) or 1 (a field its
# copy lacks); read live and marked where the mirror says to, or degraded; off, as gh gives it.
gh_pr_view(){
  local out rc
  case "${MIRROR_MODE:-off}" in
    on) out=$(node "$MIRROR_READS" view "$REPO" "$1" --json "$2"); rc=$?
        if [ "$rc" -eq 2 ]; then DESK_GH_MIRROR=degraded gh pr view "$1" --repo "$REPO" --json "$2"; return; fi
        [ "$rc" -ne 0 ] || printf '%s\n' "$out"
        return "$rc" ;;
    degraded) DESK_GH_MIRROR=degraded gh pr view "$1" --repo "$REPO" --json "$2" ;;
    *) gh pr view "$1" --repo "$REPO" --json "$2" ;;
  esac
}

# budget_wait: where GitHub reads are held for the budget (gh-budget.mjs hold-left: the hold the first
# refusal wrote, or an empty bucket), logs it and pauses until the hold ends, then succeeds; fails at once
# where nothing holds them. A list that exits 75 (BUDGET_EXIT), or fails on a refusal that has just
# written the hold, waits for this rather than retrying in 120 seconds into a refusal.
MDL_BUDGET="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/gh-budget.mjs"
budget_wait(){
  local left
  left="$(node "$MDL_BUDGET" hold-left 2>/dev/null)" || return 1
  case "$left" in ''|0|*[!0-9]*) return 1 ;; esac
  log "GitHub reads are held for the budget (a refusal, or an empty bucket): listing again in ${left}s, when the hold ends; writes are still sent"
  pause "$left" 1
}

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

# list_wait <failures in a row>: the wait before an open-PR list that failed (other than for the rate
# limit) is tried again: MERGE_DRIVER_LIST_RETRY_SECS (120), doubled for each failure in a row after the
# first, up to MERGE_DRIVER_LIST_RETRY_MAX_SECS (600). The first list that answers starts it over.
list_wait(){ backoff_secs "${MERGE_DRIVER_LIST_RETRY_SECS:-120}" "${MERGE_DRIVER_LIST_RETRY_MAX_SECS:-600}" $(( $1 > 1 ? $1 - 1 : 0 )); }

# The pause after a loop with no ready PR: MERGE_DRIVER_IDLE_SECS, doubled on each such loop in a row
# (IDLE_RUN) up to MERGE_DRIVER_IDLE_MAX_SECS, in slices of MERGE_DRIVER_WAKE_SECS. Where the caller sets
# WAKE_GAP_SECS, a wake cuts a pause short at most once in that many seconds (LAST_WAKE), so workers
# exiting often cannot keep it at a slice; at 0 every wake cuts it short.
IDLE_SECS="${MERGE_DRIVER_IDLE_SECS:-60}"; IDLE_MAX_SECS="${MERGE_DRIVER_IDLE_MAX_SECS:-600}"; WAKE_SECS="${MERGE_DRIVER_WAKE_SECS:-60}"
WAKE_GAP_SECS=0
IDLE_RUN=0; LAST_WAKE=0
# IDLE_FILE, where the caller sets it, keeps IDLE_RUN as `<run> <epoch>` across a restart of the driver.
IDLE_FILE=""
# secs_settings <var>...: each MERGE_DRIVER_<var> must be a whole number of seconds above 0.
secs_settings(){
  local v
  for v in "$@"; do
    case "${!v}" in ''|0*|*[!0-9]*) echo "FAIL: MERGE_DRIVER_$v is '${!v}' — want a whole number of seconds above 0" >&2; exit 2 ;; esac
  done
}
idle_settings(){ secs_settings IDLE_SECS IDLE_MAX_SECS WAKE_SECS; }
# backoff_secs <first> <max> <run>: <first> doubled <run> times, at most <max>.
backoff_secs(){
  local secs="$1" i=0
  while [ "$i" -lt "$3" ] && [ "$secs" -lt "$2" ]; do secs=$((secs * 2)); i=$((i + 1)); done
  [ "$secs" -le "$2" ] || secs="$2"
  echo "$secs"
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
# base_held <dir>...: whether any <dir> holds a record of its base that base-red.mjs keeps while the base
# reads red (base-red.json) or its tip has no CI (base-no-ci.json). The driver rewrites one each loop, and
# the pass and needs-you read one older than 30 minutes as left by a stopped driver (base-red.mjs
# STALE_MS); the mirror records PRs, not the base's runs, so no wait on it would end in time.
# BASE_DIRS: the folders the driver's loops keep their base records in.
BASE_DIRS=()
base_held(){
  local d
  for d in "$@"; do { [ -e "$d/base-red.json" ] || [ -e "$d/base-no-ci.json" ]; } && return 0; done
  return 1
}
# idle_pause <mark> <loop|sweep> <path>...: ends early once any <path> (the repo's exits folder, where a
# worker's exit lands, or a batch's merge-driver/wake, which the pass touches as a PR leaves draft) has
# changed since <mark> was touched, as the loop began; within WAKE_GAP_SECS of the last such end, it ends
# as that gap does instead.
# With mirror reads on (mirror_waits), there is no timer: the pause waits on the GitHub mirror until it
# records a change to the repo's PRs, sending GitHub nothing meanwhile, and ends on a wake as above; the
# backoff is the timed pause of a mirror that is down or degraded, logged as mirror-degraded. It is also
# the pause while a folder in BASE_DIRS holds a base record (base_held), which the mirror cannot end.
idle_pause(){
  local mark="$1" what="$2" secs
  shift 2
  if mirror_waits; then
    if base_held ${BASE_DIRS[@]+"${BASE_DIRS[@]}"}; then
      log "idle $what: the base reads red or has no CI, which the GitHub mirror does not record, so this pause stays timed and the base is read again after it"
    else
      log "idle $what: waiting for the GitHub mirror to record a change, or a worker to exit or a PR to leave draft"
      wait_woken 0 "$mark" "$@" && return 0
    fi
  fi
  secs=$(backoff_secs "$IDLE_SECS" "$IDLE_MAX_SECS" "$IDLE_RUN")
  IDLE_RUN=$((IDLE_RUN + 1)); idle_save
  degraded_note "the idle $what pause, ${secs}s,"
  [ "$IDLE_RUN" -eq 1 ] || log "idle $what $IDLE_RUN in a row: next look in ${secs}s, sooner once a worker exits or a PR leaves draft"
  wait_woken "$secs" "$mark" "$@"
}
# wait_woken <secs> <mark> <path>...: waits <secs> in slices of MERGE_DRIVER_WAKE_SECS, ending early once
# any <path> has changed since <mark> was touched; within WAKE_GAP_SECS of the last such end, it ends as
# that gap does instead. With mirror reads on (mirror_waits), each slice waits on the GitHub mirror rather
# than sleeping, and the pause ends as soon as the mirror records a change, whatever the gap, so a PR whose
# checks completed is looked at within one mirror cycle; <secs> 0 waits for that or a wake alone. A mirror
# that goes down meanwhile (mirror_recheck) leaves the rest of a timed pause to the timer, logged, and
# ends an untimed one with 1, for its caller's timed pause.
wait_woken(){
  local left="$1" mark="$2" slice woke="" gap cut="" untimed="" mrc
  shift 2
  [ "$left" -gt 0 ] || untimed=1
  while [ -n "$untimed" ] || [ "$left" -gt 0 ]; do
    slice="$WAKE_SECS"; [ -n "$untimed" ] || [ "$slice" -le "$left" ] || slice="$left"
    if mirror_waits; then
      mirror_slice "$slice"; mrc=$?
      if [ "$mrc" -eq 1 ] && mirror_recheck; then mrc=0; fi
      if [ "$mrc" -eq 0 ]; then log "woken: the GitHub mirror recorded a change to the repo's PRs — looking again now"; return 0; fi
      if [ "$mrc" -eq 2 ]; then MIRROR_SEQ=""; MIRROR_WHY="its wait failed"; fi
      if ! mirror_waits; then
        [ -z "$untimed" ] || return 1
        degraded_note "the rest of this pause, $(( left - slice > 0 ? left - slice : 0 ))s,"
      fi
    else pause "$slice"; fi
    [ -n "$untimed" ] || left=$((left - slice))
    [ -n "$untimed" ] || [ "$left" -gt 0 ] || break
    [ -n "$woke" ] || woke=$(find "$@" -maxdepth 0 -newer "$mark" 2>/dev/null | head -1)
    [ -n "$woke" ] || continue
    gap=$(( LAST_WAKE + WAKE_GAP_SECS - $(now_s) ))
    if [ "$gap" -le 0 ]; then cut=1; break; fi
    if [ -n "$untimed" ] || [ "$gap" -lt "$left" ]; then left="$gap"; untimed=""; cut=1; fi
  done
  [ -n "$cut" ] || return 0
  LAST_WAKE=$(now_s)
  case "$woke" in */wake) log "woken: a PR left draft — looking again now" ;; *) log "woken: a worker exited — looking again now" ;; esac
}

# The pause after a loop whose ready PRs all wait (on CI, a review or a person): MERGE_DRIVER_BUSY_SECS,
# doubled on each loop in a row whose PRs' states (<seen>: a line `<n>\t<state>` per PR read) are the
# last loop's, up to MERGE_DRIVER_BUSY_MAX_SECS (defaults 120 and 600). A changed state, a new PR or
# one gone starts it again from the first.
BUSY_SECS="${MERGE_DRIVER_BUSY_SECS:-120}"; BUSY_MAX_SECS="${MERGE_DRIVER_BUSY_MAX_SECS:-600}"
BUSY_RUN=0
busy_settings(){ secs_settings BUSY_SECS BUSY_MAX_SECS; }
# busy_reset <seen>: a merge, a confirmation hold or an idle loop is a change, so the next busy pause
# starts again from the first.
busy_reset(){ BUSY_RUN=0; rm -f "$1.last"; }
# The fields of a PR's state an unchanged PR's verdict is reused on (merge-driver.sh pr_state), read in
# the sweep's one PR list and in each loop's own. updatedAt is not part of that state: it keys the PR's
# kept review threads (merge-driver.sh pr_fingerprint).
# shellcheck disable=SC2034  # read by the scripts that source this file, in their gh --json lists
PR_STATE_FIELDS=headRefOid,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup,updatedAt
# That state, as a jq definition over one PR in gh's --json shape: merge-driver.sh pr_state adds the gate's
# config to it, and a review round's fingerprint records it (review-fingerprint.mjs).
# shellcheck disable=SC2016,SC2034  # a jq program, read by the scripts that source this file
PR_STATE_JQ='def pr_state: { sha: .headRefOid, merge: (.mergeStateStatus // ""), review: (.reviewDecision // ""), auto: (.autoMergeRequest != null), title: (.title // ""), base: .baseRefName,
  queued: any(.statusCheckRollup[]; (.status // "") | ascii_upcase | test("^(QUEUED|PENDING|WAITING|REQUESTED)$")),
  checks: ([.statusCheckRollup[] | [.__typename, (.name // .context), .workflowName, .status, (.conclusion // .state), (.detailsUrl // .targetUrl), .startedAt, .completedAt] | tojson] | sort) };'
# open_prs <repo> <base> <author> <limit> <fields> [states] -> the open PRs into <base> (every base where
# empty) that <author> opened (every author's where empty), as a JSON list of <fields>. Never asked with
# PR_STATE_FIELDS in one `gh pr list`: GitHub's GraphQL times that out (HTTP 502/504) on a repo with many
# open PRs. The list is read without them, which is cheap however many are open, filtered here (by_author,
# which refuses a list at <limit>), and with `states` only those PRs' PR_STATE_FIELDS are read,
# pr-states.mjs's few to a query. gh's error goes to $GH_ERR. Returns gh's exit status (4 signed out), or
# 1 for a list by_author refuses. A states read that fails still returns 0, the PRs it could not read
# without their state (so no verdict of theirs is reused), and leaves its error in $GH_ERR.states.
# With MIRROR_MODE on (mirror_look), the list is the GitHub mirror's copy (mirror/reads.mjs list), each
# PR with exactly the <fields> asked for (PR_STATE_FIELDS too, with `states`) and its `fingerprint`,
# filtered the same way: exit 3, with why in $GH_ERR, where the mirror's copy is too old (the list is
# unread this loop), and 1 on a field its copy lacks. One the mirror says to read live (exit 2: it went
# down since the loop read its mode) is read live under DESK_GH_MIRROR=degraded, which the call log
# records, as is every list while degraded.
open_prs(){
  local out rc
  case "${MIRROR_MODE:-off}" in
    on) rm -f "$GH_ERR.states"
        out=$(node "$MIRROR_READS" list "$1" ${2:+--base "$2"} --json "$5${6:+,$PR_STATE_FIELDS}" 2>"$GH_ERR"); rc=$?
        case "$rc" in
          0) printf '%s' "$out" | by_author "$3" "$4" 2>"$GH_ERR" ;;
          2) DESK_GH_MIRROR=degraded live_open_prs "$@" ;;
          *) return "$rc" ;;
        esac ;;
    degraded) DESK_GH_MIRROR=degraded live_open_prs "$@" ;;
    *) live_open_prs "$@" ;;
  esac
}
# live_open_prs: open_prs's list as gh gives it.
live_open_prs(){
  local repo="$1" base="$2" author="$3" lim="$4" fields="$5" raw full rc
  rm -f "$GH_ERR.states"
  raw="$(gh pr list --repo "$repo" --state open ${base:+--base "$base"} --limit "$lim" --json "$fields" 2>"$GH_ERR")"; rc=$?
  [ "$rc" -eq 0 ] || return "$rc"
  raw="$(printf '%s' "$raw" | by_author "$author" "$lim" 2>"$GH_ERR")" || return 1
  if [ "${6:-}" = states ]; then
    full="$(printf '%s' "$raw" | node "$DESK_ENV_DIR/pr-states.mjs" --repo "$repo" 2>"$GH_ERR.states")"
    [ -z "$full" ] || raw="$full"
    [ -s "$GH_ERR.states" ] || rm -f "$GH_ERR.states"
  fi
  printf '%s' "$raw"
}
# busy_unchanged <seen>: whether this loop's states match the last loop's (kept in <seen>.last), which
# becomes this loop's. An empty <seen> read no PR, so it never counts as unchanged.
busy_unchanged(){
  local seen="$1" same=1
  sort "$seen" > "$seen.now" 2>/dev/null || : > "$seen.now"
  [ -s "$seen.now" ] && cmp -s "$seen.now" "$seen.last" && same=0
  mv -f "$seen.now" "$seen.last"
  return "$same"
}
# busy_pause <seen> <mark> <path>...: the pause, ending early as idle_pause's does once a worker exits or
# a PR leaves draft.
busy_pause(){
  local seen="$1" mark="$2" secs
  shift 2
  if busy_unchanged "$seen"; then BUSY_RUN=$((BUSY_RUN + 1)); else BUSY_RUN=0; fi
  secs=$(backoff_secs "$BUSY_SECS" "$BUSY_MAX_SECS" "$BUSY_RUN")
  degraded_note "the busy pause, ${secs}s,"
  # The first pause ends on no wake, but with mirror reads on it still ends on a change the mirror records
  # (wait_woken, with a path that never exists), so a check completing is acted on within a mirror cycle.
  if [ "$BUSY_RUN" -eq 0 ]; then
    if mirror_waits; then wait_woken "$secs" "$mark" "$mark.never"; else pause "$secs"; fi
    return 0
  fi
  log "no ready PR changed for $BUSY_RUN loop(s) in a row: next look in ${secs}s, sooner once a worker exits or a PR leaves draft"
  wait_woken "$secs" "$mark" "$@"
}
