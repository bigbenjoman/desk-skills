#!/usr/bin/env bash
# Take a named box-wide lock, then run the command under it. Exists because workers are denied
# `flock <file> -c '<cmd>'`: the permission matcher will not auto-approve a wrapper that executes an
# inner command it cannot statically verify, even with Bash(flock:*) allowed. The denial is
# silent-ish and workers then run suites UNLOCKED, which is the whole OOM path this guards.
#   with-lock.sh test  <config §4 Unit tests command> <specs>   # at config §3b's test worker cap: 4, 2 while the spawn gate says hold
#   with-lock.sh tsc   <config §4 Typecheck command>
#   with-lock.sh browser <screenshot or image script>
#   with-lock.sh light <a suite §4 Suite weight calls light>  # what `test` becomes in such a repo
#   with-lock.sh browser -- node shot.mjs                     # a leading -- is dropped with or without --cwd
#   with-lock.sh test --cwd apps/api -- uv run pytest tests/x.py
#   with-lock.sh nolock --cwd portal -- pnpm dev              # a directory, no lock
#   with-lock.sh install -- sh -c 'bun install'               # a dependency install, one at a time
#   with-lock.sh tsc --timeout 60 --cwd . -- pnpm typecheck   # give up waiting after 60 s: exit 75
#   with-lock.sh test --tz America/New_York -- pnpm jest       # a §4 Timezone tests item: TZ set to the zone
# --cwd runs the command in that directory, relative to the root of the git worktree the caller is in:
# the form a §4 command item with a directory (`apps/api: uv run pytest`) takes, because `cd dir && …`
# is a compound command that neither the lock nor the worker allow-list can see into. The directory
# must be inside the worktree: a relative path, or an absolute one under the worktree root, never
# with `..`. The `--` after it is optional.
# An absolute directory may also be in another worktree of the same repository (the same git common
# directory), so a session whose shell sits in the main checkout can run a ticket worktree's command.
# The locks are box-wide on purpose, shared by every repo desk runs in: memory is per machine, not per repo.
#
# Uses flock(1) where it exists (Linux). Where it does not (stock macOS) it falls back to an atomic
# `mkdir` lock recording the wrapper's and the command's pids, so a crashed holder is detected and
# taken over instead of wedging the box. Both block with no timeout: waiting is the feature.
# --timeout <seconds> is only for a caller that must not wait (the committed pre-push hook): it bounds
# the wait for the lock, never the command, and exits 75 without running anything when it passes.
#
# The test lock has SLOTS: up to N commands hold it at once, each in a slot of its own. N is the
# machine profile's `test-lock-slots` row (DESK_TEST_LOCK_SLOTS wins over it), 1 without either, so
# a machine nobody sized keeps the old one-at-a-time lock. Slot 1 is the original lock path, so a
# command waiting under an older copy of this script still queues for it correctly. The browser lock
# is always one slot. The light lock's slots are desk-env lightLockSlots (admission.mjs pool light):
# §3b "Light lock slots" of the repo whose run asks, else the profile's light-lock-slots, else 1, and 1
# while available memory is under the spawn gate's start. Slots raise throughput; the profile keeps
# the memory bound.
#
# Each run also takes its slot as a lease from the machine's lease broker (slot-lease.mjs), so every
# holder on the machine is in `desk-env lease list` with where it runs and what. test and tsc share the
# heavy pool (a lint, which runs under `tsc`, is told apart and holds a `lint` slot); browser and light
# are a slot each. The slot kind's lever (desk-env lease mode slot) says how:
#   off     the lock files above, as before, and no lease.
#   shadow  the lock files above, waited on as before, and then a lease beside them that never holds
#           the command up: shadow logs a would-refuse where the pool was full.
#   on      the lease alone, waited for in place of the lock files, in the broker's queue for its pool:
#           oldest first, the run told its place as it starts to wait and as it gives up, and a run
#           that gave up taking its place back when it asks again soon after with the same command.
#           A slot whose lock file a live run holds with no lease (an older wrapper) counts as held.
#           Once granted, the run also holds the first free lock file, without waiting, so an older
#           wrapper waiting on the lock files alone queues behind it.
#           An unreadable store or a failing broker falls back to the lock files, saying so once and
#           naming why on its lines in the lease log (`fallback`). It takes a lock file only while the
#           live leases leave its pool a slot (leases_full); where they cannot be counted, on the lock
#           files alone, counting again at each retry.
# In every mode the grant line names the commit of the release that took the slot (`release`).
# The lease is owned by this script's pid, which execs into the command (for test, tsc and light into
# locked-run.mjs, which runs it as a child to keep its run record), or by the command's pid where the
# mkdir fallback runs it as a child, so it is held exactly as long as the command runs.
#
# Each test, tsc or light run has a run record with a deadline (test-runs.mjs), which the pass reads
# (pass/deadlines.mjs): queued as it starts to wait, running once its command starts, and closed with
# its exit status and duration when the command exits.
#
# Every wait is logged in the lease log (leases.mjs), in every mode: a queued line as a run starts to
# wait, then a grant line (the lease's own where a lease is taken) or a gave-up line, each with the
# class, the worktree, the seconds waited, how many other runs wait for the lock, and the load and
# memory then. A reading that fails is left empty rather than holding the command up. The command is
# told its lock and wait in DESK_LOCK_CLASS and DESK_LOCK_WAITED (tests/run.sh records them).
#
# A test, tsc or light run that waits is also judged by headroom admission (admission.mjs), under the
# machine profile's lock-admission row: shadow logs a would-admit or would-deny in the lease log for it
# as it starts to wait and whenever that changes; off, unset or a row that does not read logs nothing.
# Neither changes what is granted.
#
# With the row on, the pool's floor (test-lock-slots, light-lock-slots) is granted as above with no
# look at headroom, and a run that finds it full is let into a slot above it, up to the pool's ceiling
# (test-lock-max, light-lock-max), when admission.mjs grant admits it: the floor is tried every 2 s,
# headroom every DESK_ADMIT_RECHECK_S seconds (10). Slots above the floor are more of the same slot
# files, which an older copy of this script, counting only the floor, never takes. The run says once
# what it waits for and why, and again only when the reason changes, at most once a minute. Anything
# that cannot be read, the rows included, grants the floor alone. With the slot lease kind on, the
# broker's pool grows the same way (slot-lease.mjs).
#
# The light lock has an express lane where the machine profile's light-express-lane row is on: one
# slot of its own (desk-light.lock.express), outside light-lock-max, that only a run called with
# DESK_LIGHT_SMALL=1 may take, once it finds every pool slot it may take held. Its grant line names the
# lane, and headroom admission counts it as a recent admit at light-run-gb.
#
# The test lock has a repair lane where the machine profile's lock-repair-lane row is on: one slot of
# its own (desk-test.lock.repair), outside test-lock-slots, that only a base sync's or red-main repair's
# test or tsc run (lock-priority.mjs) may take, once it finds every pool slot it may take held. Its grant
# line names the lane (`lane: repair`). With the row shadow it takes none, and a repair's run that starts
# to wait logs a would-lane line.
#
# With the machine profile's job-tokens row on, the light lock takes no slot at all: a run is bounded
# by the job tokens (job-token.mjs) it takes, one per suite for tests/run.sh, one for any other command.
#
# With the machine profile's lock-exit-resume row on (and lease-kinds slot=on, lock-durable-requests on),
# an autopilot worker's test, tsc or light run that finds its pool full, with no headroom to admit it, does
# not wait: its request stays in the queue for the ticket's resume, and it exits 76, telling the worker to end parked on `lock <class>
# free`. In shadow it waits as before and logs a would-queue line where it would have exited.
#
# A run never outlives its caller: lock-caller-watch.mjs, started as the run starts to wait, ends the
# run's process group (or, where the group holds anything else, the run and its descendants) once the
# caller that started it exits, so the lock is freed with it. A run still queued then leaves the queue
# without running and exits 143, saying its caller has gone; a grant that finds the caller gone exits 75. A holder that escapes that (an older
# copy of this script) is named, and reclaimed under config §3 autopilot-reclaim, by the pass
# (lock-orphans.mjs).
set -uo pipefail
# This script's own directory, taken before --cwd moves us: desk-env-cli.mjs is installed beside it.
here="$(cd "$(dirname "$0")" && pwd -P)"
name="${1:?usage: with-lock.sh <test|tsc|browser|light|install|nolock> [--timeout <seconds>] [--tz <zone>] [--cwd <dir> -- | --] <command...>}"; shift
# Every lock it takes: any other word is refused here, and --subcommands prints them, a line each
# (tests/test_desk_q_reach.mjs holds tests/desk_commands.mjs equal to them).
SUBCOMMANDS="test tsc browser light install nolock"
[ "$name" != --subcommands ] || { printf '%s\n' $SUBCOMMANDS; exit 0; }
case " $SUBCOMMANDS " in *" $name "*) ;; *) echo "with-lock.sh: unknown lock '$name'" >&2; exit 2 ;; esac
# A repo whose §4 Suite weight is `light` runs its suites under the light lock instead: slots of its
# own, box-wide, so a long light suite neither holds nor queues behind the heavy suites and typechecks
# that share the test lock. It runs again under that name, so the pass, which counts only `test` and
# `tsc` wrappers and the test lock's files (suite-wait.mjs), counts none of it. Typechecks stay heavy.
if [ "$name" = test ] && [ "$(node "$here/desk-env-cli.mjs" get suite-weight 2>/dev/null)" = light ]; then
  exec bash "$here/with-lock.sh" light "$@"
fi
timeout=""
if [ "${1:-}" = "--timeout" ]; then
  case "${2:-}" in ''|*[!0-9]*) echo "with-lock.sh: --timeout needs a whole number of seconds" >&2; exit 2 ;; esac
  timeout="$2"; shift 2
fi
# --tz <IANA zone> runs the command with TZ set to it: a §4 Timezone tests item, which a worker may not
# write as a `TZ=<zone>` prefix. config-schema's tzZone, the check the allow-list was built with, decides
# the zone, so one node's Intl does not know is refused, never silently UTC.
if [ "${1:-}" = "--tz" ]; then
  node -e 'import(require("url").pathToFileURL(process.argv[1]).href).then((m) => process.exit(m.tzZone(process.argv[2]) ? 0 : 1), () => process.exit(1))' \
    "$here/config-schema.mjs" "${2:-}" 2>/dev/null \
    || { echo "with-lock.sh: --tz needs an IANA time zone, e.g. America/New_York, not '${2:-}'" >&2; exit 2; }
  export TZ="$2"; shift 2
fi
if [ "${1:-}" = "--cwd" ]; then
  [ "$#" -ge 3 ] || { echo "with-lock.sh: usage: with-lock.sh <lock> --cwd <dir> [--] <command...>" >&2; exit 2; }
  rel="$2"; shift 2
  [ "$1" = "--" ] && shift   # the separator is optional here too
  case "/$rel/" in
    */../*) echo "with-lock.sh: --cwd '$rel' must be a path inside the worktree, without .." >&2; exit 2 ;;
  esac
  [ -n "$rel" ] || { echo "with-lock.sh: --cwd needs a directory" >&2; exit 2; }
  top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "with-lock.sh: --cwd needs to run inside a git worktree" >&2; exit 2; }
  # An absolute --cwd is accepted inside this worktree or another worktree of its repository (below).
  case "$rel" in /*) from="$rel" ;; *) from="$top/$rel" ;; esac
  target="$(cd "$from" 2>/dev/null && pwd -P)" || { echo "with-lock.sh: --cwd $rel does not exist under $top" >&2; exit 2; }
  real_top="$(cd "$top" && pwd -P)"
  case "$target/" in
    "$real_top"/*) ;;
    *)
      common() { (cd "$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P); }
      mine="$(common "$real_top")"; theirs=""
      case "$rel" in /*) git -C "$target" rev-parse --show-toplevel >/dev/null 2>&1 && theirs="$(common "$target")" ;; esac
      [ -n "$theirs" ] && [ "$theirs" = "$mine" ] || {
        echo "with-lock.sh: --cwd $target resolves outside this worktree ($real_top) and every other worktree of its repository" >&2; exit 2; } ;;
  esac
  cd "$target" || exit 2
elif [ "${1:-}" = "--" ]; then
  shift   # `with-lock.sh browser -- node x.mjs`: the separator is optional without --cwd
fi
[ "$#" -gt 0 ] || { echo "with-lock.sh: no command given" >&2; exit 2; }

dir="${DESK_LOCK_DIR:-/tmp}"
# `tsc` deliberately maps to the TEST lock, not a lock of its own. Separate locks let a suite (~3GB)
# and a typecheck (~3.5GB) run at the same time from two different workers, each correctly believing
# it was serialised, and OOM-kill a full suite. Typechecks queue behind suites.
case "$name" in
  test|tsc) lock="$dir/desk-test.lock" ;;
  browser)  lock="$dir/desk-browser.lock" ;;
  light)    lock="$dir/desk-light.lock" ;;
  # nolock: no lock at all, only --cwd. A §4 command item with a directory that is not heavy (a dev
  # server, a codegen) runs this way, because the worker allow-list has no `cd`.
  nolock)   lock="" ;;
  # install: one slot, never a lease or headroom admission, so dependency installs (worktree setup,
  # the base gate, the baseline) run one at a time machine-wide without queueing behind a suite.
  install)  lock="$dir/desk-install.lock" ;;
  *) echo "with-lock.sh: unknown lock '$name'" >&2; exit 2 ;;
esac
# An autopilot worker's command, and every format, codegen, build or test command desk starts itself
# (DESK_NO_KEYS=1: baseline.mjs runItem, setup-worktree.sh for a worker), runs with no key in its
# environment (env-secrets.mjs names them): a test builds its environment from this one, and only fixed
# privileged handlers hold keys. An install keeps the registry tokens it needs (--keep-runtime). A
# listing that fails refuses the run.
if [ "${DESK_AUTOPILOT_WORKER:-}" = 1 ] || [ "${DESK_NO_KEYS:-}" = 1 ]; then
  keep=; [ "$name" != install ] || keep=--keep-runtime
  keys="$(node "$here/env-secrets.mjs" names $keep </dev/null)" \
    || { echo "with-lock.sh: could not list the key variables to clear, so not running the command" >&2; exit 2; }
  while IFS= read -r v; do [ -n "$v" ] && unset "$v"; done <<< "$keys"
  # A cloud SDK with no profile or credentials path set reads the user's default files (~/.aws,
  # gcloud's, Azure's, kubectl's) or the instance metadata, so its lookup is pointed at nothing instead.
  # This only stops the SDK finding them: code that opens one by its path can still read it, until the
  # command runs in a filesystem sandbox (deferred).
  export AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_CONFIG_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true \
    CLOUDSDK_CONFIG=/dev/null AZURE_CONFIG_DIR=/dev/null KUBECONFIG=/dev/null
fi
# A command equal to an item of config §4 "Local gate attestation" (none in most repos) runs under
# local-gate.mjs, which records it passed on the worktree's tree when it exits 0 with the tree
# unchanged, so the push can attest it. Matched on the words as given, before any bound is added; a run
# that gives up on the lock below exits before it starts, so it is never recorded.
gate=""
case "$name" in test|tsc|light|nolock) gate="$(node "$here/local-gate.mjs" match -- "$@" 2>/dev/null </dev/null)" || gate="" ;; esac
[ -n "$lock" ] || { [ -n "$gate" ] && exec node "$here/local-gate.mjs" run --key "$gate" -- "$@"; exec "$@"; }
# A Jest or `turbo run` the command starts gets the test cap or turbo-concurrency added
# (locked-run.mjs bound), unless it sets its own. A node that fails leaves the command as given.
case "$name" in test|tsc|light)
  bounded=(); nb=0
  while IFS= read -r -d '' x; do bounded+=("$x"); nb=$((nb + 1)); done < <(node "$here/locked-run.mjs" bound "$name" -- "$@" </dev/null)
  [ "$nb" -gt 0 ] && set -- "${bounded[@]}" ;;
esac
# The command as the run's record names it (test-runs.mjs).
run_words="$*"
# A gated run (above) runs under local-gate.mjs. Its record (test-runs.mjs) names the command itself
# when the run queued on the lock files: the queued note (slot-lease.mjs note, below) carries run_words,
# and running() keeps a queued record's command. Otherwise (the lease path, or a run that never
# queued) the record names the local-gate.mjs wrapper, as do its release event and its slot lease's label.
[ -z "$gate" ] || set -- node "$here/local-gate.mjs" run --key "$gate" -- "$@"
# A test, tsc or light run's command runs as locked-run.mjs's child, which keeps the run's record
# (test-runs.mjs) as running and then closed with its exit status. On WSL a test or tsc run is also
# measured: locked-run.mjs logs the guest's memory peak once it exits (DESK_RUN_PEAK=on or off
# overrides the kernel check).
measure=()
case "$name" in test|tsc|light)
  peak=""
  if [ "$name" != light ]; then
    peak="${DESK_RUN_PEAK:-}"
    [ -n "$peak" ] || { grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null && peak=on; }
  fi
  measure=(node "$here/locked-run.mjs" run "$name")
  [ "$peak" = on ] && measure+=(--peak)
  measure+=(--) ;;
esac
# The record is this wrapper's, named by its pid, whichever process ends up running the command.
export DESK_RUN_RECORD="$$"
# A measured run's locked-run.mjs, and a gated run's local-gate.mjs, hand fd 9 on to the command only
# when this shell holds it (flock), so the command keeps the lock if its wrapper is killed.
# A run outside its class's slots (the express lane, or a job token) says so for its record.
unset DESK_RUN_POOL
run_cmd() {
  fd9=; { : >&9; } 2>/dev/null && fd9=1
  if [ -n "${measure[*]+x}" ] && [ -n "$fd9" ]; then export DESK_RUN_FD9=1; else unset DESK_RUN_FD9; fi
  if [ -n "$gate" ] && [ -n "$fd9" ]; then export DESK_GATE_FD9=1; else unset DESK_GATE_FD9; fi
  [ -z "${lane:-}" ] || export DESK_RUN_POOL="$lane"
  exec ${measure[@]+"${measure[@]}"} "$@"
}
# An autopilot worker's test run keeps its temporary files on disk, never in a tmpfs /tmp: its TMPDIR is
# a folder of its own in the repo's cache folder (spawn-worker.sh), named by this pid, which the command
# keeps, so a later run removes it once that pid is gone. In it, Jest's default cache (jest_<uid in base
# 36>) links to the cache folder's jest, so it outlives the run; CDK synth output and every other
# temporary folder is the run's own. TMPDIR is the short link /tmp/desk-<pid> to that folder, so a Unix
# socket made in it stays inside sun_path's 104 to 108 bytes. locked-run.mjs removes the link when the
# run ends, and a later run removes one left behind with the folder.
if [ "${DESK_AUTOPILOT_WORKER:-}" = 1 ] && { [ "$name" = test ] || [ "$name" = light ]; } && [ -d "${DESK_CACHE_DIR:-}/runs" ]; then
  runs="$DESK_CACHE_DIR/runs"
  for d in "$runs"/*; do
    p="${d##*/}"
    case "$p" in ''|*[!0-9]*) continue ;; esac
    [ -d "$d" ] && ! kill -0 "$p" 2>/dev/null && rm -rf "$d" 2>/dev/null
  done
  for l in /tmp/desk-*; do
    p="${l#/tmp/desk-}"
    case "$p" in ''|*[!0-9]*) continue ;; esac
    [ -L "$l" ] && [ "$(readlink "$l")" = "$runs/$p" ] && ! kill -0 "$p" 2>/dev/null && rm -f "$l" 2>/dev/null
  done
  uid=$(id -u 2>/dev/null); b36=""; digits=0123456789abcdefghijklmnopqrstuvwxyz
  case "$uid" in ''|*[!0-9]*) ;; *)
    while :; do b36="${digits:$((uid % 36)):1}$b36"; uid=$((uid / 36)); [ "$uid" -gt 0 ] || break; done ;;
  esac
  if mkdir -p "$runs/$$" 2>/dev/null; then
    [ -z "$b36" ] || ln -sfn "$DESK_CACHE_DIR/jest" "$runs/$$/jest_$b36" 2>/dev/null
    export TMPDIR="$runs/$$"
    short="/tmp/desk-$$"
    [ -L "$short" ] && rm -f "$short" 2>/dev/null
    [ ! -e "$short" ] && ln -s "$runs/$$" "$short" 2>/dev/null && export TMPDIR="$short"
  fi
fi
# From the moment it starts to wait, the run ends when its caller does (lock-caller-watch.mjs, in the
# background with the lock's descriptor and its output closed), so a run whose worker died neither
# waits on in the queue nor keeps the lock. A run inside another locked run (DESK_LOCK_HELD already
# set) ends with that one, and starts no watch.
outer="${DESK_LOCK_HELD:-}"; watching=""; gone="$dir/desk-caller-gone.$$"
watch_caller() {
  [ -z "$outer" ] && [ -z "$watching" ] || return 0
  watching=1
  # Started from /, never from the run's directory: the watch outlives the run by up to a poll, and a
  # process working in a worktree holds it from a spawn (pass/spawn-handlers.mjs busyWorktree). $PPID is the parent
  # this script started under, fixed before the command runs, so a caller that dies before the watch
  # has looked is still seen as gone. The watch names the caller that went in $gone while it ends the run.
  (cd / && exec node "$here/lock-caller-watch.mjs" "$$" "$PPID" "$gone") 9>&- </dev/null >/dev/null 2>&1 &
}
# The command knows it already runs inside a slot of this lock, so a script that takes a slot itself
# (tests/related.sh) does not wait for a second one behind its own.
export DESK_LOCK_HELD="$name"
# Whether the caller says this run is small (the express lane, below). The command is not told: a run
# it starts is sized by whoever starts it.
small="${DESK_LIGHT_SMALL:-}"
unset DESK_LIGHT_SMALL

# With the machine profile's job-tokens row on (job-token.mjs lever), a light run holds no light slot:
# the job tokens it takes bound it instead, so a long run holds back only the tokens its suites use. A
# command inside a suite (TEST_JOB_TOKENS=held) runs at once on that suite's token. Any other command
# first takes one token, owned by this pid, which execs into it, waiting in the job pool's queue (up to
# --timeout, exiting 75 having run nothing). A tests/run.sh with job-token.mjs in the desk/bin beside it
# takes one for each suite itself, so it gives that first token back as it starts: the take is only its
# admission, which keeps --timeout's bound and proves the broker answers. Any other command keeps its
# token while it runs, and is told TEST_JOB_TOKENS=held so a run.sh it starts takes none. Neither waits
# on the lock files nor logs a light grant. A token the broker cannot give (an unreadable lease store, a
# failing broker) falls back to the light slot below, so a run is never left with neither.
# The script a command runs: its first word past an `env`, VAR=value words and a shell's options.
script_of() {
  # A gated run's local-gate.mjs wrapper (above) is seen through to the command it runs.
  if [ "${1##*/}" = node ] && [ "${2##*/}" = local-gate.mjs ]; then
    while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
    [ "$#" -gt 0 ] && shift
  fi
  [ "${1##*/}" = env ] && shift
  while [ "$#" -gt 0 ]; do case "$1" in [A-Za-z_]*=*) shift ;; *) break ;; esac; done
  case "${1##*/}" in
    bash|sh|zsh|dash)
      shift
      while [ "$#" -gt 0 ]; do case "$1" in -c) return 0 ;; -*) shift ;; *) break ;; esac; done ;;
  esac
  printf '%s\n' "${1:-}"
}
if [ "$name" = light ] && [ "$(node "$here/job-token.mjs" lever 2>/dev/null)" = on ]; then
  if [ "${TEST_JOB_TOKENS:-}" = held ]; then export DESK_LOCK_CLASS="$name" DESK_LOCK_WAITED=0; exec "$@"; fi
  script="$(script_of "$@")"
  per_suite=""
  [ "${script##*/}" = run.sh ] && [ -f "$(dirname "$script")/../desk/bin/job-token.mjs" ] && per_suite=1
  t0=$SECONDS
  # The whole command is the token's label and its place's identity in the queue, so two commands in
  # one worktree never take each other's place back.
  token="$(node "$here/job-token.mjs" take --pid "$$" --worktree "$(pwd -P)" --as with-lock.sh ${timeout:+--timeout "$timeout"} -- "$*" </dev/null)"
  case $? in
    0) if [ -n "$token" ]; then
         export DESK_LOCK_CLASS="$name" DESK_LOCK_WAITED="$((SECONDS - t0))"
         # Given back before run.sh's suites ask for theirs. A release that fails leaves it held by this
         # pid, run.sh once it execs, where a suite could wait on it until run.sh ends: so run.sh then
         # takes none, and runs in the light slot below, as with the row off. Its record is in the job
         # pool only on the paths that run on job tokens.
         watch_caller
         [ -n "$per_suite" ] && node "$here/job-token.mjs" release "$token" --pid "$$" >/dev/null </dev/null && { export DESK_RUN_POOL=job; run_cmd "$@"; }
         export TEST_JOB_TOKENS=held
         [ -n "$per_suite" ] || { export DESK_RUN_POOL=job; run_cmd "$@"; }
       fi ;;
    # The line every lock's give-up prints, which the pre-push hook reads as the box being busy.
    75) echo "with-lock.sh: gave up waiting for the $name lock after ${timeout}s (no job token came free)" >&2; exit 75 ;;
  esac
fi
# The run's wait on the lock files: queued once it starts to wait, when its marker (named by this pid)
# sits in the lock's waiting directory, which slot-lease.mjs counts as the queue. A run granted at its
# first try waited 0 seconds.
case "$name" in test|tsc) wdir="$dir/desk-test.waiting" ;; *) wdir="$dir/desk-$name.waiting" ;; esac
queued=""; w=""
waited_s() { if [ -n "$w" ]; then echo "$w"; elif [ -n "$queued" ]; then echo $((SECONDS - t0)); else echo 0; fi; }
# Logs this run's queued, grant or gave-up line ($1), saying nothing whatever happens. A queued one
# names the command, for the run's record. A run that fell back to the lock files says why (`fallback`,
# empty for any other), and why it could not count the held leases there (`unread`).
fallback=""; unread=""; why="$dir/desk-fallback.$$"
note() {
  if [ "$1" = queued ]; then
    node "$here/slot-lease.mjs" note "$1" "$name" --pid "$$" --waited "$(waited_s)" ${fallback:+--fallback "$fallback"} ${unread:+--leases-unread "$unread"} -- "$run_words" </dev/null >/dev/null 2>&1 || true
  else
    node "$here/slot-lease.mjs" note "$1" "$name" --pid "$$" --waited "$(waited_s)" ${lane:+--lane "$lane"} ${fallback:+--fallback "$fallback"} ${unread:+--leases-unread "$unread"} </dev/null >/dev/null 2>&1 || true
  fi
}
# For a run that fell back: 0 while the live leases and lock files leave its pool no slot (slot-lease.mjs
# room). 1 for any other run, and where the leases cannot be counted, said as that starts.
leases_full() {
  [ -n "$fallback" ] || return 1
  local out rc
  out="$(node "$here/slot-lease.mjs" room "$name" --pid "$$" </dev/null 2>/dev/null)"; rc=$?
  case $rc in 0) unread=""; return 1 ;; 3) unread=""; return 0 ;; esac
  out="${out:-the count exited $rc}"
  [ -n "$unread" ] || echo "with-lock.sh: the held leases could not be counted ($out), so this run waits on the $name lock files alone" >&2
  unread="$out"
  return 1
}
# This wrapper's process start time as leases.mjs startTimes reads it and admit-ledger.mjs startStamp
# writes it (/proc's starttime, else ps's lstart in UTC), which the marker holds so a reader tells a
# later process given its pid from it; empty where it does not read.
start_stamp() {
  local s
  if [ -r "/proc/$$/stat" ]; then
    s="$(cat "/proc/$$/stat" 2>/dev/null)"; s="${s##*) }"
    # shellcheck disable=SC2086
    set -- $s; printf '%s' "${20:-}"
  else
    s="$(LC_ALL=C TZ=UTC0 ps -o lstart= -p "$$" 2>/dev/null)"
    # shellcheck disable=SC2086
    set -- $s; local IFS=_; printf '%s' "$*"
  fi
}
# Beside the marker, `<pid>.lease` says this wrapper reads a slot kind the lease-kinds row does not name
# as on, so a reader tells it from an older release's wrapper, which waits on the lock files alone
# (leases.mjs olderWaiters). The tag goes first and comes off last, so no reader finds the marker alone.
queue() {
  queued=1; mkdir -p "$wdir" 2>/dev/null && : > "$wdir/$$.lease" 2>/dev/null && start_stamp > "$wdir/$$" 2>/dev/null; note queued
  # lock-exit-resume in shadow (below): where `on` would have left its request and exited.
  [ "${exit_mode:-off}" != shadow ] || node "$here/slot-lease.mjs" note would-queue "$name" --pid "$$" --waited 0 --resumable "$exit_for" </dev/null >/dev/null 2>&1 || true
  # lock-repair-lane in shadow: where `on` would have tried the repair lane. The repair tag goes beside
  # the marker first, so the note logs only for the oldest live repair waiting (slot-lease.mjs oldestRepair).
  [ -z "$would_lane" ] || : > "$wdir/$$.repair" 2>/dev/null || true
  lane_check
}
# The would-lane note, asked for as the repair starts to wait and again on each retry while it still
# waits with every shared slot held (the wait loops below), as the broker checks on every poll: a repair
# that becomes the oldest waiting only once an older one leaves logs then. It logs at most once a run:
# slot-lease.mjs note exits 1 only where the run is not yet the oldest repair, which is asked again.
lane_noted=""
lane_check() {
  [ -n "$would_lane" ] && [ -n "$queued" ] && [ -z "$lane_noted" ] || return 0
  node "$here/slot-lease.mjs" note would-lane "$name" --pid "$$" --waited "$(waited_s)" </dev/null >/dev/null 2>&1
  [ $? -eq 1 ] || lane_noted=1
}
unqueue() { [ -z "$queued" ] || rm -f "$wdir/$$" "$wdir/$$.lease" "$wdir/$$.repair" 2>/dev/null; }
gave_up() { unwatch; unqueue; note gave-up; echo "with-lock.sh: gave up waiting for the $name lock after ${timeout}s" >&2; exit 75; }
# Whether the caller this wrapper started under has gone: its parent ($PPID) exited, or it was
# re-parented away from it. Never for a run inside another locked run, which ends with that one.
caller_gone() {
  local pp
  [ -z "$outer" ] && [ "$PPID" -gt 1 ] || return 1
  pp="$(ps -o ppid= -p "$$" 2>/dev/null)"; pp="${pp//[!0-9]/}"
  { [ -n "$pp" ] && [ "$pp" != "$PPID" ]; } || ! kill -0 "$PPID" 2>/dev/null
}
# Ends child $1, with SIGKILL after about 2 s. Never bash's `wait`: where the child died as the TERM
# arrived, bash can miss its exit, and `wait` then blocks for as long as another child lives, as the
# caller watch does, which ignores TERM. It polls instead, until the child is gone or a zombie (`kill -0`
# still finds one bash has yet to reap), then disowns it, so bash never says "Terminated" for it.
end_child() {
  local n=0 st
  {
    kill "$1"
    while kill -0 "$1"; do
      st="$(ps -o stat= -p "$1")"
      case "$st" in *Z*) break ;; esac
      [ "$n" -lt 40 ] || { kill -KILL "$1"; break; }
      sleep 0.05; n=$((n + 1))
    done
    disown "$1"
  } 2>/dev/null
}
# Leaves the wait without running the command, exiting $1: out of the queue (its marker, which the
# lease client writes too, and the lease's want, dropped once this pid exits), a slot directory just
# taken given back, the run's record closed. The caller watch ending the run's tree sends TERM here.
left_wait() {
  trap - TERM INT
  [ -z "$waiter" ] || end_child "$waiter"
  unwatch; rm -f "$wdir/$$" "$wdir/$$.lease" "$wdir/$$.repair" "$why" 2>/dev/null; [ -z "${ldir:-}" ] || rm -rf "$ldir" 2>/dev/null
  note gave-up
  local by=""
  by="$(cat "$gone" 2>/dev/null)"; by="${by//[!0-9]/}"
  [ -n "$by" ] || ! caller_gone || by="$PPID"
  if [ -n "$by" ]; then echo "with-lock.sh: the caller of this $name run (pid $by) has gone, so it leaves the queue without running" >&2
  else echo "with-lock.sh: stopped while waiting for the $name lock, so it leaves the queue without running" >&2; fi
  exit "$1"
}
# Headroom admission's look at this run while it waits (admission.mjs watch): in the background, so the
# wait itself is unchanged. It judges the run once its marker is in the waiting directory, which it is
# from the moment it waits on the lock files or on a lease, and again while it waits, logging a line
# only when the outcome or reason changes. It is node, never a forked shell: a subshell keeps this
# wrapper's command line, and suite-wait.mjs would count it as a second run waiting. It closes the lock's
# descriptor, so it never holds the lock, and it is stopped before the command runs.
admit_pid=""
watch_admission() {
  case "$name" in test|tsc|light) ;; *) return 0 ;; esac
  node "$here/admission.mjs" watch "$name" --pid "$$" --marker "$wdir/$$" 9>&- </dev/null >/dev/null 2>&1 &
  admit_pid=$!
}
# The watch is ended here, its status unsaid (end_child): left in bash's job table while the script runs
# on (a run granted its lease goes on to take a lock file), it says "Terminated" on the command's stderr.
unwatch() { [ -z "$admit_pid" ] || end_child "$admit_pid"; admit_pid=""; }
# The run holds its lock: it waits no longer, and its command is told which lock and how long it waited.
# A caller that has gone by the grant gets no command run in the slot.
held() { unwatch; unqueue; ! caller_gone || left_wait 75; trap - TERM INT; w="$(waited_s)"; export DESK_LOCK_CLASS="$name" DESK_LOCK_WAITED="$w"; }
# Says once that this run waits, with the lock's state ($1) and, for the test and light locks, who holds
# it as suite-wait.mjs names them (slot-lease.mjs holders): where each holder runs, what, and for how long.
waiting() {
  queue
  watch_admission
  say_waiting "$1"
}
say_waiting() {
  local by=""
  case "$name" in
    test|tsc) by="$(node "$here/slot-lease.mjs" holders 2>/dev/null)" ;;
    light) by="$(node "$here/slot-lease.mjs" holders --light 2>/dev/null)" ;;
  esac
  echo "with-lock.sh: waiting for $name lock ($1)${by:+: $by}" >&2
}

# The slot lease. Anything but shadow or on is off. Its stderr names a lease-kinds row the machine
# profile check cannot read. The mode read here holds for the whole run. A mode that does not read, a
# failing node included, is a fallback to the lock files: the kind may be on.
lease_mode="$(node "$here/slot-lease.mjs" mode)" || { lease_mode=off; fallback="broker failed: the slot kind's mode could not be read"; }
[ "$name" = install ] && { lease_mode=off; fallback=""; }
# The machine profile's lock-exit-resume lever (slot-lease.mjs exit-mode), for an autopilot worker's own
# test, tsc or light run: never one inside another locked run, nor one bounded by --timeout (the
# pre-push hook), whose caller already must not wait. `on` tries for the lease for one second, long
# enough to ask headroom admission once, leaving its request in the queue, kept for the ticket's resume
# (lock-durable-requests), where the pool is full and admission has no room: the run then exits 76 having run nothing, telling the worker to end parked on `lock <class> free`,
# and the pass starts its resume once the slot is offered to that request. `shadow` waits as before,
# and logs a would-queue line where `on` would have exited. Anything else is off.
exit_mode=off; exit_for=""
if [ -z "$timeout" ] && [ -z "$outer" ]; then
  case "$name" in test|tsc|light)
    read -r exit_mode exit_for <<<"$(node "$here/slot-lease.mjs" exit-mode "$name" 2>/dev/null)"
    case "${exit_mode:-}" in on|shadow) [ -n "$exit_for" ] || exit_mode=off ;; *) exit_mode=off; exit_for="" ;; esac ;;
  esac
fi
# Without the lease queue there is no request to keep: the run waits, as in shadow.
[ "$exit_mode" != on ] || [ "$lease_mode" = on ] || exit_mode=shadow
# Says how to end parked on the lock, then exits 76 (on, above). The lines to print are indented here,
# so this output is never read as the worker's own markers.
exit_parked() {
  local ticket="${exit_for#*:}"
  {
    echo "with-lock.sh: the $name lock is busy and lock-exit-resume is on, so this run did not wait: its request keeps its place in the queue for your resume."
    echo "with-lock.sh: end your session parked now, without waiting or retrying: write {\"question\": \"waiting for a $name lock slot\"} to \$DESK_STATE/parks/$ticket.json, then print these two lines at the start of a line in your reply, naming every step you did not reach:"
    echo "    AUTOPILOT_PARK: waiting for a $name lock slot. Not reached: <the steps left>"
    echo "    AUTOPILOT_PARK_CLEARS_WHEN: lock $name free"
    echo "with-lock.sh: the pass starts your resume when the slot is free; this park counts as no repeat park or handoff."
  } >&2
  exit 76
}
# The light lock's express lane: one slot of its own, a lock file outside light-lock-max and never
# gated on headroom, for a run its caller says is small (DESK_LIGHT_SMALL=1, as tests/related.sh does)
# where the machine profile's light-express-lane row is on. Such a run takes a pool slot it may have
# first, and the lane only when there is none; a run not called small never takes it. Its lock is named
# as a light slot, so the lock's holder readers (suite-wait.mjs) count its holder. With the slot lease
# kind on, the broker takes the lane's lock directory once the pool refuses the run (exit 10).
express=""; lane=""; elock="$dir/desk-light.lock.express"
if [ "$name" = light ] && [ "$small" = 1 ] \
  && [ "$(node "$here/desk-env-cli.mjs" machine get light-express-lane 2>/dev/null)" = on ]; then
  express=1
fi
# The test lock's repair lane takes the same paths, with its own lock (slot-lease.mjs repair-lane: off for
# any run but a repair's). In shadow a repair's run takes no lane and logs a would-lane line as it waits.
lane_name=express; would_lane=""
case "$name:${DESK_EXIT_KEY:-}" in test:base-*|tsc:base-*)
  case "$(node "$here/slot-lease.mjs" repair-lane "$name" 2>/dev/null)" in
    on) express=1; lane_name=repair; elock="$dir/desk-test.lock.repair" ;;
    shadow) would_lane=1 ;;
  esac ;;
esac
# Says, once, that the run found the pool's slots held and takes its lane instead.
took_express() {
  lane="$lane_name"
  if [ "$lane" = repair ]; then echo "with-lock.sh: all $name slots it may take are held, so this repair takes the repair lane" >&2
  else echo "with-lock.sh: all $name slots it may take are held, so this small run takes the express lane" >&2; fi
}
# granted <owner pid> <command...>: logs the grant of the lock just taken. In shadow that is the lease
# taken beside it, whose grant line carries the wait; one that fails is logged as with the kind off. How
# the lease ends changes nothing here: the lock files are what this run waited on.
granted() {
  local owner="$1"; shift
  # A lane grant takes no lease, which would draw on the pool it sits outside: its grant line names the
  # lane, and admission's ledger counts an express grant as a recent admit.
  if [ -n "$lane" ]; then
    [ "$lane" != express ] || node "$here/admission.mjs" express "$name" --pid "$owner" </dev/null >/dev/null 2>&1 || true
    note grant; return 0
  fi
  if [ "$lease_mode" = shadow ] && node "$here/slot-lease.mjs" take "$name" --pid "$owner" --mode shadow --waited "$w" -- "$@" </dev/null >/dev/null 2>&1; then return 0; fi
  note grant
}
# How many commands may hold this lock at once: sets slots, ceiling and admit_on. Read before any lease
# is taken, so a run granted one starts its command at once; the pool may grow while it waits, so a
# granted run reads it again where every lock file up to the ceiling read here is held (below).
read_pool() {
  slots=1
  if [ "$name" = test ] || [ "$name" = tsc ]; then
    want="${DESK_TEST_LOCK_SLOTS:-}"
    # desk-env reads the profile as every other caller does; with no profile, row or node it prints
    # nothing and the lock keeps one slot.
    [ -n "$want" ] || want="$(node "$here/desk-env-cli.mjs" machine get test-lock-slots 2>/dev/null)"
    # Read as base 10: bash arithmetic on slots or ceiling (take_free's retry) reads 08 as octal and fails.
    case "$want" in ''|*[!0-9]*) ;; *) want=$((10#$want)); [ "$want" -ge 1 ] && slots="$want" ;; esac
  fi
  # Headroom admission on (admission.mjs pool prints `on <floor> <ceiling>`): `slots` is the floor, and
  # the slots from there to `ceiling` are taken only on an admit. A ceiling at the floor has no slot to
  # admit to, so the lock is today's. Anything else leaves it off.
  admit_on=""; ceiling="$slots"
  case "$name" in
    test|tsc|light)
      read -r amode afloor aceil <<<"$(node "$here/admission.mjs" pool "$name" 2>/dev/null)"
      case "${afloor:-}${aceil:-}" in ''|*[!0-9]*) ;; *)
        if [ "$afloor" -ge 1 ] && [ "$aceil" -ge "$afloor" ]; then
          if [ "${amode:-}" = on ]; then
            slots="$afloor"; ceiling="$aceil"
            [ "$aceil" -gt "$afloor" ] && admit_on=1
          elif [ "$name" = light ]; then
            # The light floor is desk-env lightLockSlots whatever the admission mode.
            slots="$afloor"; ceiling="$afloor"
          fi
        fi ;;
      esac ;;
  esac
}
read_pool
# The caller watch starts as the run starts to wait, not at its grant, and a TERM or INT while it waits
# leaves the queue (left_wait). A wait that can block runs as a child the trap ends (waits_on), so the
# trap runs at once, never after a wait that may not end.
ldir=""; waiter=""
waits_on() { "$@" & waiter=$!; wait "$waiter"; local rc=$?; waiter=""; return "$rc"; }
[ -n "$outer" ] || { trap 'left_wait 143' TERM; trap 'left_wait 130' INT; }
watch_caller
t0=$SECONDS
if [ "$lease_mode" = on ]; then
  # The lease's own queued, grant and gave-up lines carry this run's wait. A wait for the lease holds
  # the same marker as one on the lock files, so admission looks at it the same way.
  watch_admission
  if [ "$exit_mode" = on ]; then waits_on node "$here/slot-lease.mjs" take "$name" --pid "$$" --mode on --why "$why" --timeout 1 --resumable "$exit_for" ${express:+--express "$elock.d"} ${would_lane:+--would-lane} -- "$@" </dev/null
  elif [ -n "$timeout" ]; then waits_on node "$here/slot-lease.mjs" take "$name" --pid "$$" --mode on --why "$why" --timeout "$timeout" ${express:+--express "$elock.d"} ${would_lane:+--would-lane} -- "$@" </dev/null
  else waits_on node "$here/slot-lease.mjs" take "$name" --pid "$$" --mode on --why "$why" ${express:+--express "$elock.d"} ${would_lane:+--would-lane} ${exit_for:+--would-queue "$exit_for"} -- "$@" </dev/null; fi
  rc=$?
  unwatch
  case $rc in
    0) ! caller_gone || left_wait 75; on_granted=$((SECONDS - t0)) ;;   # runs below, once it also holds a free lock file
    10) ! caller_gone || left_wait 75; w=$((SECONDS - t0)); took_express; granted "$$" "$@"; export DESK_LOCK_CLASS="$name" DESK_LOCK_WAITED="$w"; run_cmd "$@" ;;
    75) [ "$exit_mode" = on ] && exit_parked; exit 75 ;;
    # It said why: the lock files below, as with the kind off, sized afresh (the pool read before the
    # wait may have shrunk since), where a run waits (shadow, for lock-exit-resume).
    *) lease_mode=off; read_pool; t0=$SECONDS; [ "$exit_mode" = on ] && exit_mode=shadow
       fallback="$(cat "$why" 2>/dev/null)"; rm -f "$why" 2>/dev/null
       [ -n "$fallback" ] || fallback="broker failed: the lease client exited $rc"
       # take has said the store is unreadable: leases_full says it again only once it has read.
       [ "$rc" -ne 4 ] || unread="$fallback" ;;
  esac
fi

recheck="${DESK_ADMIT_RECHECK_S:-10}"
# A leading zero is refused too: bash reads 08 as octal, and the arithmetic error would end the wait.
case "$recheck" in ''|*[!0-9]*|0*) recheck=10 ;; esac
# One look at headroom (admission.mjs grant), as the run starts to wait and every `recheck` seconds
# after: 0 when it is let in above the floor (admitted). It prints the waiting line grant gives it as
# grant says (the first, then a new reason at most once a minute), or the plain one where grant says
# nothing.
admitted=""; akey=""; said=""; said_at=""
admit_check() {
  local line k say at text
  line="$(node "$here/admission.mjs" grant "$name" --pid "$$" ${akey:+--last "$akey"} ${said:+--said "$said" --said-at "$said_at"} </dev/null 2>/dev/null)"
  IFS=$'\t' read -r k say at text <<<"$line"
  if [ -z "$k" ]; then
    [ -n "$said" ] || { said=plain; say_waiting "all $slots slots held"; }
    return 1
  fi
  akey="$k"
  case "$k" in admit:*) admitted=1; return 0 ;; esac
  [ "$say" = 1 ] && { echo "with-lock.sh: $text" >&2; said="$k"; said_at="$at"; }
  return 1
}
# Where the run waits on the lock files with admission on: its first look marks it queued.
admit_round() {
  [ -n "$admit_on" ] && [ -z "$admitted" ] && [ "$waited" -ge "$next_check" ] || return 1
  [ "$waited" -eq 0 ] && queue
  next_check=$((waited + recheck))
  admit_check
}
next_check=0
# Slot i's lock path: slot 1 is the original path.
slot_path() { if [ "$1" -eq 1 ]; then echo "$lock"; else echo "$lock.$1"; fi; }
# The slots a round tries, in order: the floor's; a run let in above the floor tries the slots above it
# first, so it holds the one its admit counts, and the floor's after.
slot_order() {
  local i
  if [ -n "$admitted" ]; then i=$((slots + 1)); while [ "$i" -le "$ceiling" ]; do echo "$i"; i=$((i + 1)); done; fi
  i=1; while [ "$i" -le "$slots" ]; do echo "$i"; i=$((i + 1)); done
}
# Where flock's lock is taken and then exec'd into the command, record the command's pid (exec keeps
# it) beside slot $1, so a reader can tell the holder: the autopilot pass, telling a worker running its
# suite from a wedged one. The file outlives the holder; a reader checks the pid is still there.
holder() { echo "$$" > "$(slot_path "$1").pid" 2>/dev/null || true; }
held_text() { if [ -n "$express" ]; then echo "all $slots slots and the $lane_name lane held"; else echo "all $slots slots held"; fi; }

# A run granted its lease with the slot kind on also takes the first free lock file of its lock, without
# waiting, and holds it while the command runs, so a wrapper of an older release, which waits on the lock
# files alone, queues behind it rather than taking the same slot. None free: the lease alone.
# take_free <from> <to>: takes the first free lock file of slots from..to; 1 when none is free.
take_free() {
  local i="$1" d p x live
  if command -v flock >/dev/null 2>&1; then
    while [ "$i" -le "$2" ]; do
      if exec 9>>"$(slot_path "$i")"; then
        flock -n 9 && { holder "$i"; return 0; }
        exec 9>&-
      fi
      i=$((i + 1))
    done
  elif [ -d "$dir" ] && [ -w "$dir" ]; then
    while [ "$i" -le "$2" ]; do
      d="$(slot_path "$i").d"
      # A directory whose holders have all exited is taken over, as the mkdir path below does.
      if [ -d "$d" ] && p="$(cat "$d/pid" 2>/dev/null)" && [ -n "$p" ]; then
        live=""; for x in $p; do kill -0 "$x" 2>/dev/null && live=1; done
        [ -n "$live" ] || { mv "$d" "$d.stale.$$" 2>/dev/null && rm -rf "$d.stale.$$" 2>/dev/null; }
      fi
      mkdir "$d" 2>/dev/null && { echo "$$" > "$d/pid"; return 0; }
      i=$((i + 1))
    done
  fi
  return 1
}
if [ -n "${on_granted:-}" ]; then
  # The pool can have grown while the run waited for its lease (the light floor follows free memory):
  # with every file up to the ceiling read before the wait held, it is read again and the new slots tried.
  if ! take_free 1 "$ceiling"; then
    was="$ceiling"; read_pool
    [ "$ceiling" -le "$was" ] || take_free "$((was + 1))" "$ceiling" || true
  fi
  export DESK_LOCK_CLASS="$name" DESK_LOCK_WAITED="$on_granted"; run_cmd "$@"
fi

if command -v flock >/dev/null 2>&1; then
  # A repair with lock-repair-lane in shadow waits in the retry loop below instead, so its would-lane
  # note is asked for again on each retry (lane_check). So does a run that fell back, which counts the
  # held leases on each retry (leases_full).
  if [ "$slots" -eq 1 ] && [ -z "$fallback" ] && [ -z "$admit_on" ] && [ -z "$express" ] && [ -z "$would_lane" ]; then
    # The descriptor form, so a wait is said before it blocks, a timeout is told apart from the
    # command's own exit status, and a shadow lease is taken once the lock is held. The command
    # inherits fd 9, so the lock is held until it exits.
    exec 9>>"$lock" || exit 2
    if ! flock -n 9; then
      # A timeout of 0 is that one try: some flock builds (Homebrew's) refuse `-w 0`.
      [ "${timeout:-}" = 0 ] && gave_up
      waiting "held by pid $(cat "$lock.pid" 2>/dev/null || echo '?')"
      # flock's lock is on the descriptor this shell shares with it, so it stays held once flock exits.
      if [ -z "$timeout" ]; then waits_on flock 9 || exit 2; else waits_on flock -w "$timeout" 9 || gave_up; fi
    fi
    holder 1
    held; granted "$$" "$@"
    run_cmd "$@"
  fi
  # Several slots, or admission on: try each without blocking, and wait 2 s between rounds. A run let
  # in above the floor tries every slot up to the ceiling (slot_order), at once and then each round. A
  # run that fell back tries them only while the leases leave room, and gives one back where a lease
  # took the room first: its holder file goes before the lock does, as this pid lives on.
  waited=0
  while :; do
    leases_full || for i in $(slot_order); do
      exec 9>>"$(slot_path "$i")" || exit 2
      if flock -n 9; then
        holder "$i"
        leases_full || { held; granted "$$" "$@"; run_cmd "$@"; }
        rm -f "$(slot_path "$i").pid" 2>/dev/null; exec 9>&-
        break
      fi
      exec 9>&-
    done
    admit_round && continue
    if [ -n "$express" ]; then
      exec 9>>"$elock" || exit 2
      flock -n 9 && { echo "$$" > "$elock.pid" 2>/dev/null; took_express; held; granted "$$" "$@"; run_cmd "$@"; }
      exec 9>&-
    fi
    [ -n "$timeout" ] && [ "$waited" -ge "$timeout" ] && gave_up
    [ "$waited" -eq 0 ] && [ -z "$admit_on" ] && waiting "$(held_text)"
    lane_check
    sleep 2
    # By the clock where each round also counts the leases, so --timeout still bounds the wait.
    if [ -n "$fallback" ]; then waited=$((SECONDS - t0)); else waited=$((waited + 2)); fi
  done
fi

# ---- mkdir fallback ---------------------------------------------------------------------------
# An unwritable lock dir would make every mkdir fail and the loop below wait forever for a holder
# that does not exist. Refuse instead.
if [ ! -d "$dir" ] || [ ! -w "$dir" ]; then
  echo "with-lock.sh: lock directory $dir is missing or not writable (set DESK_LOCK_DIR) — not running unlocked" >&2
  exit 2
fi

alive() { local p; for p in "$@"; do kill -0 "$p" 2>/dev/null && return 0; done; return 1; }

# Take slot directory $1, clearing it first if its holder is dead. 0 = taken, 1 = held by a live one.
take() {
  local d="$1" holders stale grave
  while ! mkdir "$d" 2>/dev/null; do
    [ -d "$d" ] || { echo "with-lock.sh: cannot create $d" >&2; exit 2; }
    holders="$(cat "$d/pid" 2>/dev/null || true)"
    stale=""
    if [ -n "$holders" ]; then
      # shellcheck disable=SC2086
      alive $holders || stale=1
    elif [ -n "$(find "$d" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      stale=1   # created but no pid written for over a minute: the taker died between the two steps
    fi
    [ -n "$stale" ] || { last_holders="$holders"; return 1; }
    # Rename first: mv of a directory is atomic, so exactly one taker wins and nobody deletes a
    # lock a faster taker has just re-created.
    grave="$d.stale.$$"
    if mv "$d" "$grave" 2>/dev/null; then rm -rf "$grave" 2>/dev/null || true; fi
  done
  return 0
}

waited=0
last_holders=""
ldir=""
while [ -z "$ldir" ]; do
  # A run that fell back takes one only while the leases leave room, and gives it back where a lease
  # took the room first. The pid goes in as it is taken, so the broker counts the slot from then.
  leases_full || for i in $(slot_order); do
    d="$(slot_path "$i").d"   # distinct from flock's file so the two can never be confused
    take "$d" || continue
    ldir="$d"; echo "$$" > "$ldir/pid"
    ! leases_full || { rm -rf "$ldir" 2>/dev/null; ldir=""; }
    break
  done
  [ -n "$ldir" ] && break
  admit_round && continue
  if [ -n "$express" ] && take "$elock.d"; then ldir="$elock.d"; echo "$$" > "$ldir/pid"; took_express; break; fi
  [ -n "$timeout" ] && [ "$waited" -ge "$timeout" ] && gave_up
  if [ "$waited" -eq 0 ] && [ -z "$admit_on" ]; then
    if [ "$slots" -eq 1 ] && [ -z "$express" ] && [ -z "$fallback" ]; then waiting "held by pid ${last_holders:-?}"
    else waiting "$(held_text)"; fi
  fi
  lane_check
  sleep 2
  # By the clock where each round also counts the leases, as on the flock path.
  if [ -n "$fallback" ]; then waited=$((SECONDS - t0)); else waited=$((waited + 2)); fi
done

release() { rm -rf "$ldir" 2>/dev/null || true; }
held

# Run the command as a child (explicit <&0: a background job would otherwise get /dev/null) and
# record its pid beside ours, so the lock counts as held while either is alive — a SIGKILLed wrapper
# must not free the lock under a suite that is still running.
[ -z "$lane" ] || export DESK_RUN_POOL="$lane"
${measure[@]+"${measure[@]}"} "$@" <&0 &
child=$!
echo "$$ $child" > "$ldir/pid"
# On INT/TERM, pass it on and keep holding the lock until the command has actually exited. Set before
# the shadow lease below, so a signal while it is taken still reaches the command.
on_signal() { kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; release; exit "$1"; }
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
# The shadow lease is the command's own, not this wrapper's: a SIGKILLed wrapper leaves it held.
granted "$child" "$@"
wait "$child"; rc=$?
release
exit "$rc"
