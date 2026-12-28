#!/usr/bin/env bash
# CI reruns, one implementation for both callers: merge-driver.sh sources it for a ready PR, and
# pass.mjs runs it for a draft whose red checks were all cancelled, timed out or ended by the runner (undraft.mjs):
#   RERUN_PERM=<§3 ci-rerun> rerun.sh <driver state dir> <owner/repo> <n> <sha>   with the gate JSON on stdin,
#   { "gate": { "pending": [...], "failedRuns": [...], "full": <rerun every job of failedRuns, not only failed ones>, "failedJobs": [{ runId, jobId, name, why? }],
#               "failing": [{ name, runId }], "reasons": [...], "stateFailing": [{ name, kind, why, rerunWith? }] } }
# RERUN_PERM unset reruns nothing, as `no` does. A preview check's rerun first takes §4 Vercel's
# preview-build lease (preview_lease). A check in stateFailing (§4 State checks) is logged and
# never rerun here: only the rest of `failing` counts. (merge-driver.sh stale_approval reruns an approval
# or verdict one whose run predates the head's approval or clean verdict, once per head, before this is called.)
#
# Reruns per check per head: at most RERUNS_MAX tried, RERUN_COOLDOWN seconds apart. reruns-<n>-<sha>
# lists every check a rerun was tried for, reruns-ok-<n>-<sha> only those GitHub accepted.
# fix-tries.mjs holds the same two numbers for the pass. second-rerun.mjs records what each attempt came to
# and weighs the second rerun; rerun-skips-<n>-<sha> lists the checks whose second one it skipped.
RERUNS_MAX=2; RERUN_COOLDOWN=720
reruns_at(){ grep -cxF "$3" "$SD/reruns${4:+-$4}-$1-$2" 2>/dev/null || true; }   # reruns_at <n> <sha> <check> [ok]
RERUN_BIN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# A rerun of a preview check starts a preview build (`names`: the checks with a run, which a rerun
# reruns; a deploy service's own status has none), and so may a `full` rerun, which restarts every job
# of its runs, passed ones included. Either first takes a unit of §4 Vercel's preview-build lease,
# labelled with the PR, or waits for a later loop while every unit is held. -> 0 to rerun, 1 to wait.
preview_lease(){ # preview_lease <n> <names> <full>
  # gate.mjs PREVIEW_CHECK tells a preview check by its name; unread, every name counts as one.
  [ "$3" = true ] || grep -qiE "$(node -e 'import(process.argv[1] + "/gate.mjs").then((m) => console.log(m.PREVIEW_CHECK))' "$RERUN_BIN" 2>/dev/null)" <<< "$2" || return 0
  preview_unit "$1" "red + completed" "rerunning"
}
# The lease step itself, for anything the driver does to PR <n> that starts a preview build (a preview
# check's rerun, merge-driver.sh behind's update-branch), through desk-env preview-slot: no §4 Vercel
# team, or the kind off, takes nothing. A lease the broker cannot give (an unreadable store) is logged
# and the step goes ahead without one. -> 0 to go ahead, 1 to wait for a later loop.
preview_unit(){ # preview_unit <n> <state> <what it does>
  local said rc
  said=$(node "$RERUN_BIN/desk-env-cli.mjs" preview-slot --wait 0 "$REPO#$1" 2>&1 >/dev/null); rc=$?
  case "$rc" in
    0) case "$said" in shadow:*) log "#$1 preview build: $said";; esac; return 0 ;;
    3) log "#$1 $2, but waits on the preview build before $3: ${said#refused: }"; return 1 ;;
    *) log "#$1 could not take a preview-build lease (exit $rc: $(printf '%s' "$said" | head -1)) — $3 without it"; return 0 ;;
  esac
}

# Records the attempts of PR <n>'s accepted reruns that have finished, while one is still watched.
record_reruns(){ # record_reruns <n>
  local f
  for f in "$SD/rerun-watch-$1-"*; do
    [ -e "$f" ] || return 0
    node "$RERUN_BIN/second-rerun.mjs" record "$SD" "$REPO" "$1" >/dev/null 2>&1 || true
    return 0
  done
}
# Whether the second rerun of the red checks is skipped (config §3b "Skip a second rerun that would
# repeat"): 0 where each failed the same way in every attempt and the row is on. Anything unread reruns.
second_skipped(){ # second_skipped <n> <sha> <red checks, a line each: name, tab, run id>
  local said rc=0
  said=$(printf '%s\n' "$3" | node "$RERUN_BIN/second-rerun.mjs" weigh "$SD" "$REPO" "$1" "$2" 2>/dev/null) || rc=$?
  case "$rc" in
    0) log "#$1 red at ${2:0:9} on what its first rerun repeated: $said — no rerun; the pass sends it to a fix worker, or reports it stuck"; return 0 ;;
    3) log "#$1 at ${2:0:9}: its second rerun would be skipped with the config row on: $said — rerunning as before" ;;
    *) [ -z "$said" ] || log "#$1 at ${2:0:9}: its second rerun goes ahead: $said" ;;
  esac
  return 1
}

# The gate's red checks but its §4 State checks, one a line: the name, a tab and its run id.
red_runs(){ # red_runs <gate json>
  printf '%s' "$1" | jq -r '[.gate.stateFailing[]?.name] as $s | .gate.failing[] | select(.name as $n | $s | index($n) | not) | [.name, (.runId // "" | tostring)] | join("\t")'
}

rerun(){ # rerun <n> <sha> <gate json>
  local g="$3" full pend ids jobs jid names rid name cnt cd_file now last all_ok=1 ok="" st states reds skipped="" first="" watch
  # A §4 State check reads the PR's reviews, approvals or title, so a rerun fails the same way: each is
  # logged with why, and never rerun, counted or cooled down for.
  states=$(printf '%s' "$g" | jq -r '.gate.stateFailing[]? | "\"\(.name)\" failed (\(if .kind then "\(.kind) " else "" end)state)\(if .why then ": \(.why)" else "" end) — a state check: a rerun reads the same PR state, so \(if .rerunWith then "it is not rerun for itself, though rerunning run \(.rerunWith) for the check beside it reruns it too" else "it is not rerun" end)"')
  while IFS= read -r st; do
    [ -n "$st" ] && log "#$1 $st"
  done <<EOF_STATE
$states
EOF_STATE
  g=$(printf '%s' "$g" | jq -c '[.gate.stateFailing[]?.name] as $s | .gate.failing |= map(select(.name as $n | $s | index($n) | not))')
  names=$(printf '%s' "$g" | jq -r '.gate.failing[].name')
  [ -n "$names" ] || [ -z "$states" ] || return 0
  [ "$RERUN_PERM" = yes ] || { log "#$1 red at ${2:0:9} — config §3 ci-rerun is $RERUN_PERM, so not rerunning; report it"; return; }
  pend=$(printf '%s' "$g" | jq -r '.gate.pending | length')
  [ "$pend" = 0 ] || { log "#$1 red, but $pend check(s) still running — waiting for them before any rerun"; return; }
  record_reruns "$1"
  ids=$(printf '%s' "$g" | jq -r '.gate.failedRuns[]?')
  jobs=$(printf '%s' "$g" | jq -r '.gate.failedJobs[]? | "\(.runId)\t\(.jobId)\t\(.name)\t\(.why // "not the run, which holds a red state check")"')
  [ -n "$ids" ] || [ -n "$jobs" ] || { log "#$1 red with nothing a rerun could fix ($(printf '%s' "$g" | jq -r '.gate.reasons[:2] | join("; ")')) — report it"; return; }
  # At most twice per check per head: a check red after two reruns is red, not flaky.
  [ -s "$SD/rerun-skips-$1-$2" ] && skipped=1
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    cnt=$(reruns_at "$1" "$2" "$name")
    if [ "${cnt:-0}" -ge "$RERUNS_MAX" ]; then log "#$1 \"$name\" still red after $RERUNS_MAX reruns at ${2:0:9} — not rerunning again; the pass sends it to a fix worker, or reports it stuck"; return; fi
    [ "${cnt:-0}" -gt 0 ] || first=1
    grep -qxF "$name" "$SD/rerun-skips-$1-$2" 2>/dev/null || skipped=""
  done <<EOF_NAMES
$names
EOF_NAMES
  [ -z "$skipped" ] || { log "#$1 red at ${2:0:9} on what its first rerun repeated — no rerun; the pass sends it to a fix worker, or reports it stuck"; return; }
  cd_file="$SD/cooldown-$1"; now=$(date +%s); last=$(cat "$cd_file" 2>/dev/null || echo 0)
  if [ $((now - last)) -lt "$RERUN_COOLDOWN" ]; then log "#$1 red, cooling down ($(( (RERUN_COOLDOWN - (now - last)) / 60 ))m left)"; return; fi
  reds=$(red_runs "$g")
  if [ -z "$first" ] && second_skipped "$1" "$2" "$reds"; then return; fi
  # The merge driver, deciding on the GitHub mirror's copy, reads the PR live once first (merge-driver-lib.sh
  # write_confirm): the reruns wait while it is at another head or a check to rerun no longer failed. The
  # pass, which runs this file, has no such read here.
  if declare -F write_confirm >/dev/null; then
    local -a red=()
    while IFS= read -r name; do [ -z "$name" ] || red+=("$name"); done <<EOF_RED
$names
EOF_RED
    write_confirm "$1" rerun "$2" ${red[@]+"${red[@]}"} || return
  fi
  # gate.full reruns every job of each run, so a job that reads other jobs' results reads the new ones.
  full=$(printf '%s' "$g" | jq -r '.gate.full // false')
  preview_lease "$1" "$(printf '%s' "$g" | jq -r '.gate.failing[] | select(.runId != null) | .name')" "$full" || return
  for rid in $ids; do
    # An accepted rerun credits only the checks of that run; one with no run id, only if every rerun was accepted.
    if [ "$full" = true ]; then
      log "#$1 red + completed -> rerun every job of run $rid"
      gh run rerun "$rid" --repo "$REPO" >/dev/null 2>&1
    else
      log "#$1 red + completed -> rerun --failed on run $rid"
      gh run rerun "$rid" --repo "$REPO" --failed >/dev/null 2>&1
    fi
    if [ $? = 0 ]; then
      echo "$now" > "$cd_file"
      ok="$ok$(printf '%s' "$g" | jq -r --arg r "$rid" '.gate.failing[] | select(.runId == $r) | .name')
"
    else log "#$1 rerun of $rid refused"; all_ok=""; fi
  done
  # A run that also holds a red state check: each other red job on its own, so the state check is not rerun.
  while IFS=$'\t' read -r rid jid name why; do
    [ -n "$jid" ] || continue
    log "#$1 red + completed -> rerun job $jid of run $rid (\"$name\"), $why"
    if gh run rerun --job "$jid" --repo "$REPO" >/dev/null 2>&1; then echo "$now" > "$cd_file"; ok="$ok$name
"
    else log "#$1 rerun of job $jid refused"; all_ok=""; fi
  done <<EOF_JOBS
$jobs
EOF_JOBS
  [ -n "$all_ok" ] && ok="$ok$(printf '%s' "$g" | jq -r '.gate.failing[] | select(.runId == null) | .name')"
  printf '%s\n' "$names" >> "$SD/reruns-$1-$2"
  ok=$(printf '%s\n' "$ok" | awk 'NF && !seen[$0]++')
  if [ -n "$ok" ]; then
    # The merge driver tells the GitHub mirror of the reruns, so its next read shows them running.
    if declare -F mirror_note >/dev/null; then mirror_note "$1"; fi
    printf '%s\n' "$ok" >> "$SD/reruns-ok-$1-$2"
    # The accepted checks, each with its run, for second-rerun.mjs to record the attempt begun since $now.
    watch="$SD/rerun-watch-$1-$2-$now"
    while IFS=$'\t' read -r name rid; do
      [ -n "$rid" ] && printf '%s\n' "$ok" | grep -qxF "$name" || continue
      printf '%s\t%s\n' "$rid" "$name"
    done > "$watch.new" <<EOF_WATCH
$reds
EOF_WATCH
    if [ -s "$watch.new" ]; then mv "$watch.new" "$watch"; else rm -f "$watch.new"; fi
    # Under config §3 standing-ci-rerun yes, listed under Taken for you (standing.mjs); never stops the rerun.
    node "$RERUN_BIN/standing.mjs" taken ci-rerun "reran $(printf '%s' "$ok" | paste -sd ',' - | sed 's/,/, /g') on #$1 at ${2:0:9}" --pr "$1" >/dev/null 2>&1 || true
  fi
}

# Run rather than sourced: the pass's call for one draft.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -uo pipefail
  [ "$#" = 4 ] || { echo "usage: rerun.sh <driver state dir> <owner/repo> <n> <sha>  (gate JSON on stdin)" >&2; exit 2; }
  command -v jq >/dev/null 2>&1 || { echo "rerun.sh: jq is required" >&2; exit 1; }
  SD="$1"; REPO="$2"; RERUN_PERM="${RERUN_PERM:-no}"
  mkdir -p "$SD" || exit 1
  log(){ echo "$*"; }
  rerun "$3" "$4" "$(cat)"
fi
