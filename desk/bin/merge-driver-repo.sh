# shellcheck shell=bash
# Sourced by merge-driver.sh for --all-batches: one merge driver for every batch of the repo, so GitHub
# is asked for the open PRs once per sweep however many batches there are. Each sweep:
#   - lists the repo's batches (batches.mjs runBatches: every batch, or only the one an explicit
#     DESK_BATCH, DESK_QUEUE or DESK_AUTOPILOT_STATE names) and covers each that is handed over, has
#     tickets (the standing batch is covered with none) and a merge grant, and has no driver of its own
#     running; a batch the archive told its driver to stop for (batch.mjs archiveCheck) is left to be
#     archived; a named batch it leaves out is logged, with why, once until that changes. The list is
#     read afresh each sweep, so a batch made before the driver started and one made while it runs are
#     covered alike;
#   - reads the open PRs on every base in one `gh pr list`, without their checks, keeps the author's, and
#     reads only those PRs' checks (pr-states.mjs), into <state>/merge-driver/open-prs.json (the GitHub
#     mirror's copy, each PR's checks with it, with mirror reads on: merge-driver-lib.sh open_prs). A list
#     that fails is logged with gh's error and its run of failures (list_failed), and the sweep's batches
#     then list their own PRs, unless GitHub's rate limit is spent. It is not asked for again until a wait
#     of 120s, doubled for each failure in a row up to 600s, has passed (list_wait), the batches listing
#     their own meanwhile; the first list that answers starts the wait over;
#   - runs one loop of each covered batch's own driver in turn (merge-driver.sh --tickets <its tickets>,
#     with --batch for a named batch), which reads that list instead of asking GitHub again, and merges
#     onto that batch's base as a driver of its own would. A red base holds only its own batch's loop;
#   - then, where no one batch is named and §3's own grant stands, runs a light loop
#     (merge-driver.sh --base <base>) for each base of those PRs that no live batch owns, §0 Default
#     branch and a production branch aside: under the standing batch's state, whose lock it points for
#     it, it merges the author's PRs no ticket owns into that base when green and clean-reviewed (DS-1460).
#     With no batch to cover, the PRs are still read for these, and the bases are kept in
#     <state>/merge-driver/light-bases, from which the supervisor starts this driver after a reboot.
# Then it waits 30s after any merge, 120s while any batch has ready PRs waiting, backing off to 600s
# while no sweep finds any of them changed (or only until the soonest confirmation hold a batch's loop
# reported ends), and otherwise backs off
# as an idle driver does, ending the wait once a worker exits or any covered batch's PR leaves draft, at
# most once every 2 minutes. Its run of idle sweeps is kept in <state>/merge-driver/idle-run. With mirror
# reads on, an idle sweep has no timer while no base its loops ran reads red: it waits until the GitHub
# mirror records a change to the repo's PRs (or a wake), and a busy pause ends on such a change too; a
# mirror down for 10 minutes brings the timed pauses back, logged mirror-degraded.
# It holds the repo's lock, <state>/merge-driver/repo.lock.d of the standing batch (or of the one batch
# named), and writes its pid into the lock of each batch it covers, and only while it covers it, so
# whatever reads a batch's lock sees the driver that merges it. Every lock it holds or points goes when
# it exits. TERM stops the batch loop running, as it stops a driver mid-loop, then this one.

# A batch loop's exit, in a sweep: what the sweep did for that batch.
SWEEP_MERGED=10; SWEEP_BUSY=11
# A list as long as its limit may have left PRs out: each batch then lists its own, as before.
LIST_LIMIT="${MERGE_DRIVER_LIST_LIMIT:-1000}"

if ! R="$(desk_load_paths >/dev/null && desk_load_identity >/dev/null \
  && printf '%s\t%s\t%s\t%s\t%s' "$DESK_STATE" "$DESK_GH_REPO" "$DESK_GITHUB_HANDLE" "$DESK_RUN_BIN" "$DESK_EXITS_DIR")"; then
  echo "FAIL: --all-batches: could not resolve the repo's paths" >&2; exit 1
fi
IFS="$(printf '\t')" read -r R_STATE R_REPO R_AUTHOR R_BIN R_EXITS <<EOF_R
$R
EOF_R
mkdir -p "$R_STATE/merge-driver" || exit 1
# shellcheck disable=SC2034  # read by mirror_look and open_prs in merge-driver-lib.sh
MIRROR_READS="$R_BIN/mirror/reads.mjs"
# shellcheck disable=SC2034  # read by the mirror waits in merge-driver-lib.sh
MIRROR_CLI="$R_BIN/mirror/mirror.mjs"
if [ -n "$LOG" ]; then exec >>"$R_STATE/merge-driver.log" 2>&1; fi
log(){ echo "$(date -u +%H:%M:%SZ) $*"; }

TAB="$(printf '\t')"; NL=$'\n'
R_LOCK="$R_STATE/merge-driver/repo.lock.d"; R_HELD=""; POINTED=""; CHILD=""; SLEEP_PID=""; STOP=""; COVER=""
r_exit(){
  local rc=$? d
  [ -n "$CHILD" ] && kill -TERM "$CHILD" 2>/dev/null && wait "$CHILD" 2>/dev/null
  [ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null
  while IFS= read -r d; do [ -n "$d" ] && unpoint "$d"; done <<EOF_P
$POINTED
EOF_P
  while IFS="$TAB" read -r _ d _; do [ -n "$d" ] && rm -rf "$d/merge-driver/said.$$"; done <<EOF_C
$COVER
EOF_C
  rm -rf "$R_STATE"/merge-driver/bases/*/"said.$$"
  # Only while the lock is still this driver's: one moved or taken over is another driver's now.
  [ -n "$R_HELD" ] && [ "$(cat "$R_LOCK/pid" 2>/dev/null)" = "$$" ] && rm -rf "$R_LOCK"
  log "merge driver exited $rc"
}
trap r_exit EXIT
# While this driver waits with nothing to merge, <lock>/idle holds its pid, so the supervisor's keep-awake
# does not count it as work. Not while a batch's own merge driver runs that batch, which may be merging.
# The mark goes with the lock, or as soon as a sweep begins.
mark_idle(){ if [ -z "$OTHERS" ]; then echo "$$" > "$R_LOCK/idle" 2>/dev/null; else rm -f "$R_LOCK/idle"; fi; }
command -v jq >/dev/null 2>&1 || { echo "FAIL: jq is required" >&2; exit 1; }
command -v gh >/dev/null 2>&1 || { echo "FAIL: gh is required" >&2; exit 1; }
idle_settings
busy_settings

lock_take "$R_LOCK" || { echo "FAIL: another merge driver for the repo is running (pid $LOCK_HOLDER, lock $R_LOCK). Stop it first; if it is dead, remove the lock." >&2; exit 1; }
R_HELD=1
node "$R_BIN/installed.mjs" running > "$R_LOCK/version" 2>/dev/null || true
trap 'exit 130' INT
trap 'STOP=143; [ -n "$CHILD" ] && kill -TERM "$CHILD" 2>/dev/null' TERM
stop_if_asked(){ if [ -n "$STOP" ]; then exit "$STOP"; fi; }
pause(){ pause_for "$1"; }

# point <state>: this driver's pid in a batch's lock. Fails, with LOCK_HOLDER set, while a driver of
# that batch's own holds it (empty: one is starting).
point(){
  mkdir -p "$1" && lock_take "$1/merge-driver.lock.d" point || return 1
  cp "$R_LOCK/version" "$1/merge-driver.lock.d/version" 2>/dev/null || true
}
unpoint(){ if [ "$(cat "$1/merge-driver.lock.d/pid" 2>/dev/null)" = "$$" ]; then rm -rf "$1/merge-driver.lock.d"; fi; }

# The batches to cover, as lines `<name, or : for the standing batch>\t<state>\t<tickets>`, and each
# named batch it leaves out as `!\t<name>\t<why>`, so a batch is never left out unsaid. A named batch
# with no tickets has nothing to merge; the standing batch is covered with none, as its loop still
# merges the PRs it takes in beside its tickets (the desk PRs no ticket owns). Then, where
# no one batch is named and §3's own grant stands (a PR no ticket owns never merges by a Stage 3
# approval), one line `@light\t-\t<bases>\t<production>`: every base a live batch (with tickets, not
# archived, handed over or run by a session's own driver) owns, and §0 Default branch, then the pattern
# of a production branch, which a batch never merges into. An open PR into any other base gets the light loop.
batches(){
  node --input-type=module - "$R_BIN" <<'NODE'
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [bin] = process.argv.slice(2);
const at = (f) => import(pathToFileURL(join(bin, f)).href);
const E = await at('desk-env.mjs');
const { runBatches, batchPinned, liveBase, sweepSkip } = await at('batches.mjs');
const { readQueue } = await at('batch-state.mjs');
const home = E.defaultBranch();
const live = new Set([home]);
let standing = null;
// The standing batch is always listed, so only a named one left out is said.
const out = (b, why) => { if (b.name) console.log(['!', b.name, why].join('\t')); };
for (const b of runBatches()) {
  let q;
  try { q = readQueue(b.queue); } catch (e) { out(b, `its queue could not be read (${String(e?.message ?? e).split('\n')[0]})`); continue; }
  if (b.name == null) standing = q;
  const keys = Object.keys(q.tickets ?? {});
  live.add(liveBase(b, q, home) ?? home);
  const skip = sweepSkip(b, q, E.mergeGrant(q));
  if (skip) out(b, skip);
  else console.log([b.name ?? ':', b.state, keys.join(' ')].join('\t'));
}
if (!batchPinned() && E.mergeGrant(standing).by === 'config') console.log(['@light', '-', [...live].join(' '), E.PRODUCTION_BRANCH.source].join('\t'));
NODE
}

# run_loop <label> <merge-driver.sh arguments>: one loop of a batch's driver, or of a base's light loop,
# reading the sweep's PR list; its exit sets `merged` or `busy` for the sweep's wait. STANDING_LOOP says
# whether this sweep runs the standing batch's own loop, whose offline-runner runs a light loop then keeps.
run_loop(){
  local label="$1" rc; shift
  MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_SWEEP=$$ MERGE_DRIVER_LOOP=$SWEEP MERGE_DRIVER_OPEN_PRS="$shared" MERGE_DRIVER_DUE="$DUE" \
    MERGE_DRIVER_STANDING_LOOP="$STANDING_LOOP" MERGE_DRIVER_SEEN="$SEEN" \
    "$DESK_ENV_DIR/merge-driver.sh" "$@" ${LOG:+--log} </dev/null &
  CHILD=$!
  wait "$CHILD"; rc=$?
  while kill -0 "$CHILD" 2>/dev/null; do wait "$CHILD"; rc=$?; done
  CHILD=""
  case "$rc" in
    0) ;;
    "$SWEEP_MERGED") merged=1 ;;
    "$SWEEP_BUSY") busy=1 ;;
    *) [ -n "$STOP" ] || say "$label: its loop stopped with exit $rc; its merge-driver.log says why" ;;
  esac
  stop_if_asked
}

# A line is logged only when the sweep before did not log it, so a repo at rest stays quiet.
SAID_LAST=""; SAID_NOW=""
say(){
  SAID_NOW="$SAID_NOW$*$NL"
  case "$NL$SAID_LAST" in *"$NL$*$NL"*) return 0 ;; esac
  log "$*"
}

# The sweep's PR list failing: each failure is logged with gh's error and how many in a row since when,
# never folded away by say(), and kept in the repo's <state>/merge-list-failing.json ({ repo, since,
# failures, error, at }), which health.mjs (mergeListItem) tells the person once it has failed for
# 30 minutes in a row. The first list that answers clears it.
# A driver restarted mid-run (each new install restarts it) carries the run on from the record, while
# it was written in the last 15 minutes (health.mjs MERGE_LIST_STALE_MS); an older one is a run that
# ended with a stopped driver, so it is dropped rather than counted on.
LIST_RECORD="${R_STATE%/batches/*}/merge-list-failing.json"
LIST_FAILS=$(jq -r 'select(now - (.at | fromdateiso8601) < 900) | .failures // 0 | floor' "$LIST_RECORD" 2>/dev/null) || LIST_FAILS=0
case "$LIST_FAILS" in ''|*[!0-9]*) LIST_FAILS=0 ;; esac
[ "$LIST_FAILS" -gt 0 ] || rm -f "$LIST_RECORD"
LIST_SINCE=""; [ "$LIST_FAILS" -eq 0 ] || LIST_SINCE=$(jq -r '.since // empty' "$LIST_RECORD" 2>/dev/null)
# The list is not asked for again until LIST_NEXT (epoch seconds, `next` in the record, so a restart keeps
# it): list_wait's 120s, doubled for each failure in a row up to 600s. Until then each batch lists its own
# PRs, so the backoff holds back only the one list that fails, never a batch's merges. A list refused for
# the rate limit sets none: that sweep pauses its 120s and tries again, as before.
LIST_NEXT=0; [ "$LIST_FAILS" -eq 0 ] || LIST_NEXT=$(jq -r '.next // 0 | floor' "$LIST_RECORD" 2>/dev/null)
case "$LIST_NEXT" in ''|*[!0-9]*) LIST_NEXT=0 ;; esac
# list_failed <gh's error> [rate]: one more failure in a row, logged and recorded; with `rate`, no backoff.
list_failed(){
  local now wait_s=0 more=""; now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  LIST_FAILS=$((LIST_FAILS + 1)); [ -n "$LIST_SINCE" ] || LIST_SINCE="$now"
  if [ "${2:-}" = rate ]; then LIST_NEXT=0
  else wait_s=$(list_wait "$LIST_FAILS"); LIST_NEXT=$(( $(date +%s) + wait_s )); fi
  [ "$wait_s" -eq 0 ] || more="; tried again in ${wait_s}s, each batch listing its own until then"
  log "could not list the open PRs ($LIST_FAILS in a row since $LIST_SINCE; gh: $1)$more"
  if jq -cn --arg repo "$R_REPO" --arg since "$LIST_SINCE" --argjson n "$LIST_FAILS" --arg error "$1" --arg at "$now" --argjson next "$LIST_NEXT" \
    '{repo: $repo, since: $since, failures: $n, error: $error, at: $at, next: $next}' > "$LIST_RECORD.tmp" 2>/dev/null; then
    mv -f "$LIST_RECORD.tmp" "$LIST_RECORD"
  else rm -f "$LIST_RECORD.tmp"; fi
}
list_ok(){
  [ "$LIST_FAILS" -eq 0 ] || log "the open PR list answered again, after $LIST_FAILS failure(s) in a row since $LIST_SINCE"
  LIST_FAILS=0; LIST_SINCE=""; LIST_NEXT=0; rm -f "$LIST_RECORD"
}

log "merge driver up for every batch: repo=$R_REPO author=$R_AUTHOR"
# An explicit DESK_BATCH, DESK_QUEUE or DESK_AUTOPILOT_STATE pins it to one batch (batches.mjs runBatches):
# said, so a batch it never lists does not go unsaid.
for v in DESK_BATCH DESK_QUEUE DESK_AUTOPILOT_STATE; do
  [ -n "${!v:-}" ] && log "pinned by $v=${!v}: only that batch is watched; every other batch of the repo is left out"
done
OPEN_PRS="$R_STATE/merge-driver/open-prs.json"; LIGHT_BASES="$R_STATE/merge-driver/light-bases"; GH_ERR="$R_STATE/merge-driver/gh-pr-list.err"; R_MARK="$R_STATE/merge-driver/sweep-began"
# Each batch loop that leaves a PR confirming appends the epoch its hold ends (MERGE_DRIVER_DUE).
DUE="$R_STATE/merge-driver/confirm-due"
# Each PR a batch's or a light loop read this sweep, with its state (MERGE_DRIVER_SEEN), for the busy pause.
SEEN="$R_STATE/merge-driver/sweep-seen"; rm -f "$SEEN.last"
# The idle run outlives this process, as the supervisor restarts the driver on each new install.
# shellcheck disable=SC2034  # IDLE_FILE is read by idle_save and idle_restore in merge-driver-lib.sh
IDLE_FILE="$R_STATE/merge-driver/idle-run"; idle_restore
# Workers exit often, so a wake cuts an idle sweep's pause short at most once every 2 minutes.
# shellcheck disable=SC2034  # WAKE_GAP_SECS is read by idle_pause in merge-driver-lib.sh
WAKE_GAP_SECS=120
SWEEP=0; STANDING_LOOP=""
while true; do
  stop_if_asked
  SWEEP=$((SWEEP + 1)); touch "$R_MARK"; rm -f "$R_LOCK/idle"
  # How this sweep reads PRs, and the mirror's sequence number its pause waits from (merge-driver-lib.sh
  # mirror_look): with mirror reads on, an idle sweep waits on the mirror rather than a timer. BASE_DIRS
  # names the base records this sweep's loops keep (base_held), none until they run.
  mirror_look "$R_REPO"; BASE_DIRS=()
  SAID_LAST="$SAID_NOW"; SAID_NOW=""
  if [ -n "$LOG" ] && ! [ /dev/fd/1 -ef "$R_STATE/merge-driver.log" ]; then exec >>"$R_STATE/merge-driver.log" 2>&1; fi
  list=$(batches </dev/null) || { say "could not list the repo's batches"; list=""; }
  COVER=""; kept=""; OTHERS=""; LIVE=""; PROD=""; wakes=("${R_EXITS:-$R_STATE/no-exits}")
  while IFS="$TAB" read -r name state keys prod; do
    [ -n "$state" ] || continue
    if [ "$name" = @light ]; then LIVE=" $keys "; PROD="$prod"; continue; fi
    if [ "$name" = '!' ]; then say "batch $state: not covered, $keys"; continue; fi
    if ! point "$state"; then
      if [ -n "$LOCK_HOLDER" ]; then say "batch ${name/#:/standing}: its own merge driver (pid $LOCK_HOLDER) runs it, so this one leaves it"
      else say "batch ${name/#:/standing}: a merge driver of its own is starting, so this one leaves it"; fi
      OTHERS=1; continue
    fi
    kept="$kept$state$NL"
    COVER="$COVER$name$TAB$state$TAB$keys$NL"; wakes+=("$state/merge-driver/wake")
  done <<EOF_L
$list
EOF_L
  # A batch no longer covered (archived, out of tickets, its grant gone) loses its pointer.
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    case "$NL$kept" in *"$NL$d$NL"*) ;; *) unpoint "$d" ;; esac
  done <<EOF_P
$POINTED
EOF_P
  POINTED="$kept"
  # With light loops allowed, the PRs are read even with no batch to cover: one may be into a base no live
  # batch owns.
  if [ -z "$COVER$LIVE" ]; then say "no batch has tickets to merge"; busy_reset "$SEEN"; mark_idle; idle_pause "$R_MARK" sweep "${wakes[@]}"; continue; fi
  [ -z "$COVER" ] || say "batches: $(printf '%s' "$COVER" | cut -f1 | sed 's/^:$/standing/' | paste -sd ' ' -)"

  # Every author's open PRs, the author's kept here: gh's --author is a GitHub search, refused while
  # searches are though ordinary reads still work. Listed without their checks, which is cheap however
  # many PRs are open: asked with them, GitHub's GraphQL times the list out (HTTP 502/504) once many PRs
  # are open. Then only the author's are read for their checks and
  # review decision (pr-states.mjs, a few to a query), so a loop reuses an unchanged PR's verdict.
  # With mirror reads on, the GitHub mirror's list, each PR's state and fingerprint with it (open_prs);
  # with the mirror down, read live and marked so in the call log (DESK_GH_MIRROR=degraded).
  shared="$OPEN_PRS"; kept_bases=""; now_s=$(date +%s); mirrored=""; list_unread=""
  degraded=""; [ "$MIRROR_MODE" != degraded ] || degraded=degraded
  if [ "$LIST_FAILS" -gt 0 ] && [ "$now_s" -lt "$LIST_NEXT" ]; then
    # Backing off after a failed list (list_failed): not asked for this sweep.
    log "the open PR list is not tried again for $((LIST_NEXT - now_s))s more, after $LIST_FAILS failure(s) in a row; each batch lists its own"
    rc=-1
  elif [ "$MIRROR_MODE" = on ]; then
    raw=$(open_prs "$R_REPO" "" "$R_AUTHOR" "$LIST_LIMIT" number,title,headRefName,baseRefName,isDraft,author states); rc=$?
    # Unread: no batch merges, but each one's loop runs, as it turns off an auto-merge armed on an epic PR
    # it holds (merge-driver.sh epic_pr). -1: no failed list, so it starts no backoff.
    if [ "$rc" -eq 3 ]; then say "the open PRs are unread this sweep: $(gh_err_line "$GH_ERR") — a fresh copy comes with the mirror's next cycle"; list_unread=1; rc=-1; fi
    [ "$rc" -ne 0 ] || { printf '%s' "$raw" > "$OPEN_PRS"; mirrored=1; }
  else
    raw=$(DESK_GH_MIRROR="$degraded" gh pr list --repo "$R_REPO" --state open --limit "$LIST_LIMIT" \
        --json "number,title,headRefName,baseRefName,isDraft,author" 2>"$GH_ERR"); rc=$?
    if [ "$rc" -eq 0 ] && ! printf '%s' "$raw" | by_author "$R_AUTHOR" > "$OPEN_PRS" 2>"$GH_ERR"; then
      rc=1; printf 'its answer was not a PR list\n' >> "$GH_ERR"
    fi
  fi
  if [ "$rc" -ne 0 ]; then
    if [ "$rc" -gt 0 ]; then
      if signed_out "$rc" "$GH_ERR"; then
        log "FAIL: gh is signed out ($(gh_err_line "$GH_ERR")) — nothing can merge until \`gh auth login\`; stopping"; exit 1
      fi
      # Held or refused for the GitHub budget: wait until the hold ends (budget_wait), not 120s.
      budget_wait && continue
      # The GraphQL budget spent: every narrower list fails too until it resets, so none is tried.
      if grep -qiE 'rate limit' "$GH_ERR" 2>/dev/null; then list_failed "$(gh_err_line "$GH_ERR")" rate; pause 120; continue; fi
      list_failed "$(gh_err_line "$GH_ERR")"
    fi
    # Otherwise each batch lists its own PRs, on its base alone, so one failing list never holds them all.
    shared=""; printf '[]' > "$OPEN_PRS"; kept_bases=$(cat "$LIGHT_BASES" 2>/dev/null)
  else
    list_ok
    # The mirror's list is the author's already, each with its state: none is left to read.
    if [ -n "$mirrored" ]; then :
    elif [ "$(printf '%s' "$raw" | jq length 2>/dev/null || echo 0)" -ge "$LIST_LIMIT" ]; then
      say "the open PR list reached its limit of $LIST_LIMIT, so each batch lists its own this sweep, and the light loops' bases last recorded are kept"
      shared=""
      # Every author's PRs fill the list, so the author's older ones may be past its end: a base recorded
      # last sweep stays rather than dropping with them.
      kept_bases=$(cat "$LIGHT_BASES" 2>/dev/null)
    elif full=$(DESK_GH_MIRROR="$degraded" node "$DESK_ENV_DIR/pr-states.mjs" --repo "$R_REPO" < "$OPEN_PRS" 2>"$GH_ERR.states"); [ -n "$full" ]; then
      # A PR whose checks could not be read is listed without them, and its loop gates it afresh.
      printf '%s' "$full" > "$OPEN_PRS"
      [ ! -s "$GH_ERR.states" ] || say "could not read the checks of every one of the author's open PRs (gh: $(gh_err_line "$GH_ERR.states")); each one unread is gated afresh"
    fi
  fi

  # The bases of the author's open PRs that no live batch owns, each run by a light loop under the standing
  # batch's state, whose lock this driver points for it. Never a production branch.
  LIGHT=""
  [ -z "$LIVE" ] || LIGHT=$(jq -r --arg live "$LIVE" --arg prod "$PROD" --arg kept "$kept_bases" '[.[].baseRefName | select(type == "string" and . != "")]
      + ($kept | split("\n")) | map(select(. != "")) | unique | .[]
      | select(. as $b | $live | contains(" " + $b + " ") | not) | select($prod == "" or (test($prod; "i") | not))' "$OPEN_PRS" 2>/dev/null)
  # Kept for the supervisor, which starts this driver after a reboot while any base here still waits.
  printf '%s' "$LIGHT" > "$LIGHT_BASES"
  if [ -n "$LIGHT" ]; then
    case "$NL$kept" in
      *"$NL$R_STATE$NL"*) ;;
      *)
        if point "$R_STATE"; then kept="$kept$R_STATE$NL"; POINTED="$kept"; wakes+=("$R_STATE/merge-driver/wake")
        else say "bases no live batch owns ($(printf '%s' "$LIGHT" | paste -sd ' ' -)): the standing batch's own merge driver holds its lock, so no light loop runs them"; LIGHT=""; OTHERS=1; fi ;;
    esac
  fi
  [ -z "$LIGHT" ] || say "bases no live batch owns, each run by a light loop: $(printf '%s' "$LIGHT" | paste -sd ' ' -)"
  if [ -z "$COVER$LIGHT" ]; then say "no batch has tickets to merge"; busy_reset "$SEEN"; mark_idle; idle_pause "$R_MARK" sweep "${wakes[@]}"; continue; fi

  merged=""; busy=""; : > "$DUE"; : > "$SEEN"
  STANDING_LOOP=""; case "$NL$COVER" in *"$NL:$TAB"*) STANDING_LOOP=1 ;; esac
  while IFS="$TAB" read -r name state keys; do
    [ -n "$state" ] || continue
    set -- --tickets "$keys"
    [ "$name" = : ] || set -- --batch "$name" "$@"
    run_loop "batch ${name/#:/standing}" "$@"
  done <<EOF_C
$COVER
EOF_C
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    run_loop "base $b" --base "$b"
  done <<EOF_B
$LIGHT
EOF_B
  # Each batch loop keeps its base record in the batch's state, and a light loop in its base's own folder
  # (merge-driver.sh RED_STATE): while one reads red, the idle pause below keeps its timer.
  while IFS="$TAB" read -r _ state _; do [ -z "$state" ] || BASE_DIRS+=("$state"); done <<EOF_D
$COVER
EOF_D
  while IFS= read -r b; do [ -z "$b" ] || BASE_DIRS+=("$R_STATE/merge-driver/bases/$(printf '%s' "$b" | tr '/' '~')"); done <<EOF_D
$LIGHT
EOF_D
  # The busy pause backs off only while every sweep finds the same PRs waiting in the same states.
  # An unread list is asked for again in 60s, whatever the loops found, with the idle run as it stands.
  if [ -n "$merged" ]; then idle_reset; busy_reset "$SEEN"; pause 30
  elif [ -n "$list_unread" ]; then pause 60
  elif [ -n "$busy" ]; then
    idle_reset; due=$(awk 'NR == 1 || $1 < m { m = $1 } END { print m }' "$DUE" 2>/dev/null)
    if [ -n "$due" ]; then busy_reset "$SEEN"; pause "$(hold_left "$due")"
    else busy_pause "$SEEN" "$R_MARK" "${wakes[@]}"; fi
  else busy_reset "$SEEN"; mark_idle; idle_pause "$R_MARK" sweep "${wakes[@]}"; fi
done
