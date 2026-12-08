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

# How this loop reads PRs (mirror/reads.mjs, MIRROR_READS its path): `on` from the GitHub mirror's copy,
# `degraded` live with the mirror down, `off` live as before. Read once per loop into MIRROR_MODE.
mirror_mode(){ node "$MIRROR_READS" mode 2>/dev/null | cut -f1 | grep -E '^(on|off|degraded)$' || echo off; }
# gh_pr_list <gh pr list arguments>: with MIRROR_MODE on, a list of open PRs is the mirror's (of --base,
# where given), each PR with every field desk reads from gh's --json and its `fingerprint`, or exit 3 with
# why on stderr where the mirror's copy is too old: the list is unread this loop. Degraded, gh is read
# under DESK_GH_MIRROR=degraded, which the call log records; off, or a list not of open PRs, as gh gives it.
# The mirror's list holds exactly the --json fields asked for, and fails (exit 1) on one its copy lacks.
# One the mirror says to read live (it went down since the loop read its mode) is read live, marked.
gh_pr_list(){
  local a prev="" base="" repo="" st="" fields="" out rc
  for a in "$@"; do
    case "$prev" in --base) base="$a" ;; --repo|-R) repo="$a" ;; --state) st="$a" ;; --json) fields="$a" ;; esac
    prev="$a"
  done
  case "${MIRROR_MODE:-off}" in
    on) if [ "$st" = open ] && [ -n "$repo" ]; then
          out=$(node "$MIRROR_READS" list "$repo" ${base:+--base "$base"} ${fields:+--json "$fields"}); rc=$?
          if [ "$rc" -eq 2 ]; then DESK_GH_MIRROR=degraded gh pr list "$@"; return; fi
          [ "$rc" -ne 0 ] || printf '%s\n' "$out"
          return "$rc"
        else gh pr list "$@"; fi ;;
    degraded) DESK_GH_MIRROR=degraded gh pr list "$@" ;;
    *) gh pr list "$@" ;;
  esac
}
# gh_pr_view <n> --repo <owner/name> --json <fields>: one PR as gh_pr_list reads a list: with MIRROR_MODE
# on, the mirror's copy with its `fingerprint`, or exit 3 (unread this loop, a refresh asked) or 1 (a
# field its copy lacks); read live and marked where the mirror says to, or degraded; off, as gh gives it.
gh_pr_view(){
  local a prev="" repo="" fields="" out rc
  for a in "$@"; do
    case "$prev" in --repo|-R) repo="$a" ;; --json) fields="$a" ;; esac
    prev="$a"
  done
  case "${MIRROR_MODE:-off}" in
    on) if [ -n "$repo" ] && [ -n "$fields" ]; then
          out=$(node "$MIRROR_READS" view "$repo" "$1" --json "$fields"); rc=$?
          if [ "$rc" -eq 2 ]; then DESK_GH_MIRROR=degraded gh pr view "$@"; return; fi
          [ "$rc" -ne 0 ] || printf '%s\n' "$out"
          return "$rc"
        else gh pr view "$@"; fi ;;
    degraded) DESK_GH_MIRROR=degraded gh pr view "$@" ;;
    *) gh pr view "$@" ;;
  esac
}
# mirror_pr_list <repo> <state> <base> <limit> <fields>: pr_list as gh_pr_list reads a list: with
# MIRROR_MODE on, an open list is the mirror's (exit 3 unread this loop, 1 a field its copy lacks); read
# live with pr_list, and marked, where the mirror says to, or degraded; off, or not open, pr_list itself.
mirror_pr_list(){
  local out rc
  case "${MIRROR_MODE:-off}" in
    on) if [ "$2" = open ] && [ -n "$1" ]; then
          out=$(node "$MIRROR_READS" list "$1" ${3:+--base "$3"} --json "$5"); rc=$?
          if [ "$rc" -eq 2 ]; then DESK_GH_MIRROR=degraded pr_list "$@"; return; fi
          [ "$rc" -ne 0 ] || printf '%s\n' "$out"
          return "$rc"
        else pr_list "$@"; fi ;;
    degraded) DESK_GH_MIRROR=degraded pr_list "$@" ;;
    *) pr_list "$@" ;;
  esac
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
# idle_pause <mark> <loop|sweep> <path>...: ends early once any <path> (the repo's exits folder, where a
# worker's exit lands, or a batch's merge-driver/wake, which the pass touches as a PR leaves draft) has
# changed since <mark> was touched, as the loop began; within WAKE_GAP_SECS of the last such end, it ends
# as that gap does instead.
idle_pause(){
  local mark="$1" what="$2" secs
  shift 2
  secs=$(backoff_secs "$IDLE_SECS" "$IDLE_MAX_SECS" "$IDLE_RUN")
  IDLE_RUN=$((IDLE_RUN + 1)); idle_save
  [ "$IDLE_RUN" -eq 1 ] || log "idle $what $IDLE_RUN in a row: next look in ${secs}s, sooner once a worker exits or a PR leaves draft"
  wait_woken "$secs" "$mark" "$@"
}
# wait_woken <secs> <mark> <path>...: waits <secs> in slices of MERGE_DRIVER_WAKE_SECS, ending early once
# any <path> has changed since <mark> was touched; within WAKE_GAP_SECS of the last such end, it ends as
# that gap does instead.
wait_woken(){
  local left="$1" mark="$2" slice woke="" gap cut=""
  shift 2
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

# pr_list <repo> <state> <base> <limit> <fields> -> the PRs gh's `pr list --repo <repo> --state <state>
# [--base <base>] --limit <limit> --json <fields>` gives, newest first, in the shape it prints them. A
# list without statusCheckRollup is that one gh call, cheap at any size. One with it pages through
# GraphQL MERGE_DRIVER_PAGE_SIZE PRs at a time (default 25): gh asks 100 PRs a page, each with up to 100
# checks, and on a repo with 109 open PRs GitHub ran that 11 seconds and answered 502 Bad Gateway, so no
# sweep listed its PRs. A page GitHub answers with a 502, 503 or 504 or a query timeout is asked again
# from the same cursor with half the PRs (not below 5), after MERGE_DRIVER_PAGE_RETRY_SECS seconds times
# the try (default 10), up to 3 times; each retry is said on stderr. Any other failure, or the last
# retry's, returns gh's exit code with gh's error on stderr, so a signed-out gh still reads as signed out.
PR_PAGE_SIZE="${MERGE_DRIVER_PAGE_SIZE:-25}"; PR_PAGE_MIN=5; PR_PAGE_RETRIES=3
PR_PAGE_RETRY_SECS="${MERGE_DRIVER_PAGE_RETRY_SECS:-10}"
# What gh asks for each field, so the shape matches its own list's (gh's api/query_builder.go).
pr_page_field(){
  case "$1" in
    number|title|headRefName|baseRefName|isDraft|body|createdAt|updatedAt|headRefOid|mergeStateStatus|reviewDecision) printf '%s' "$1" ;;
    author) printf 'author{login,...on User{id,name}}' ;;
    autoMergeRequest) printf 'autoMergeRequest{authorEmail,commitBody,commitHeadline,mergeMethod,enabledAt,enabledBy{login,...on User{id,name}}}' ;;
    statusCheckRollup) printf 'statusCheckRollup:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename,...on StatusContext{context,state,targetUrl,createdAt},...on CheckRun{name,checkSuite{workflowRun{workflow{name}}},status,conclusion,startedAt,completedAt,detailsUrl}}}}}}}' ;;
    *) return 1 ;;
  esac
}
# A page's nodes as gh prints them: a null enum or time as Go's zero value, a bot author as app/<login>,
# the head commit's checks flattened (gh's api/export_pr.go).
PR_PAGE_JQ='def t0: if . == null then "0001-01-01T00:00:00Z" else . end;
  def who: (. // {}) as $a | if ($a.id // "") == "" then {is_bot: true, login: ("app/" + ($a.login // ""))}
    else {id: $a.id, is_bot: false, login: $a.login, name: ($a.name // "")} end;
  def conv($k):
    if $k == "author" then .author | who
    elif $k == "autoMergeRequest" then .autoMergeRequest | if . == null then null else .enabledBy |= who end
    elif $k == "reviewDecision" or $k == "mergeStateStatus" then (.[$k] // "")
    elif $k == "statusCheckRollup" then (.statusCheckRollup.nodes // []) as $c
      | if ($c | length) == 0 then null else [($c[0].commit.statusCheckRollup.contexts.nodes // [])[]
          | if .__typename == "CheckRun" then {__typename, name, workflowName: (.checkSuite.workflowRun.workflow.name // ""),
              status: (.status // ""), conclusion: (.conclusion // ""), startedAt: (.startedAt | t0), completedAt: (.completedAt | t0), detailsUrl: (.detailsUrl // "")}
            else {__typename, context: (.context // ""), state: (.state // ""), targetUrl: (.targetUrl // ""), startedAt: (.createdAt | t0)} end] end
    else .[$k] end;
  .data.repository.pullRequests as $l | if ($l | type) != "object" then error("no pullRequests in the answer") else . end
  | {prs: [$l.nodes[] | . as $p | reduce $f[] as $k ({}; . + {($k): ($p | conv($k))})],
     next: (if $l.pageInfo.hasNextPage then $l.pageInfo.endCursor else "" end)}'
pr_list(){
  local repo="$1" st="$2" base="$3" limit="$4" fields="$5"
  case ",$fields," in
    *,statusCheckRollup,*) ;;
    *) gh pr list --repo "$repo" --state "$st" ${base:+--base "$base"} --limit "$limit" --json "$fields"; return ;;
  esac
  local states sel="" f q tmp size="$PR_PAGE_SIZE" first after="" got=0 tries=0 rc page next secs
  case "$st" in open) states=OPEN ;; merged) states=MERGED ;; closed) states=CLOSED ;; all) states=OPEN,CLOSED,MERGED ;;
    *) echo "pr_list: no state $st" >&2; return 1 ;; esac
  for f in $(printf '%s' "$fields" | tr ',' ' '); do
    f=$(pr_page_field "$f") || { echo "pr_list: no field $f" >&2; return 1; }
    sel="$sel${sel:+,}$f"
  done
  # On one line, as a call's arguments are logged on one.
  q="query DeskPrPage(\$owner:String!,\$name:String!,\$first:Int!,\$after:String,\$base:String){repository(owner:\$owner,name:\$name){pullRequests(states:[$states],baseRefName:\$base,first:\$first,after:\$after,orderBy:{field:CREATED_AT,direction:DESC}){nodes{$sel},pageInfo{hasNextPage,endCursor}}}}"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/pr-list.XXXXXX") || return 1
  : > "$tmp/prs"
  while [ "$got" -lt "$limit" ]; do
    first=$((limit - got)); [ "$first" -le "$size" ] || first="$size"
    page=$(gh api graphql -H 'Accept: application/vnd.github.merge-info-preview+json' -f query="$q" \
        -f owner="${repo%%/*}" -f name="${repo#*/}" -F first="$first" ${base:+-f base="$base"} ${after:+-f after="$after"} 2>"$tmp/err"); rc=$?
    if [ "$rc" -ne 0 ]; then
      if [ "$tries" -lt "$PR_PAGE_RETRIES" ] && grep -qiE 'HTTP 50[234]|bad gateway|gateway time-?out|service unavailable|timed? ?out|something went wrong while executing your query' "$tmp/err" 2>/dev/null; then
        tries=$((tries + 1)); size=$((first / 2)); [ "$size" -ge "$PR_PAGE_MIN" ] || size="$PR_PAGE_MIN"
        secs=$((PR_PAGE_RETRY_SECS * tries))
        echo "pr_list: a page of $first PRs failed ($(tail -1 "$tmp/err")): retry $tries of $PR_PAGE_RETRIES in ${secs}s, $size PRs a page" >&2
        [ "$secs" -le 0 ] || sleep "$secs"
        continue
      fi
      cat "$tmp/err" >&2; rm -rf "$tmp"; return "$rc"
    fi
    page=$(printf '%s' "$page" | jq -c --argjson f "$(printf '%s' "$fields" | jq -Rc 'split(",")')" "$PR_PAGE_JQ" 2>"$tmp/err") \
      || { echo "pr_list: an answer that is not a page of PRs: $(tail -1 "$tmp/err")" >&2; rm -rf "$tmp"; return 1; }
    printf '%s' "$page" | jq -c '.prs' >> "$tmp/prs"
    got=$((got + $(printf '%s' "$page" | jq '.prs | length')))
    next=$(printf '%s' "$page" | jq -r '.next')
    [ -n "$next" ] && [ "$next" != "$after" ] || break
    after="$next"
  done
  jq -cs --argjson lim "$limit" 'add // [] | .[0:$lim]' "$tmp/prs"; rc=$?
  rm -rf "$tmp"; return "$rc"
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
  if [ "$BUSY_RUN" -eq 0 ]; then pause "$secs"; return 0; fi
  log "no ready PR changed for $BUSY_RUN loop(s) in a row: next look in ${secs}s, sooner once a worker exits or a PR leaves draft"
  wait_woken "$secs" "$mark" "$@"
}
