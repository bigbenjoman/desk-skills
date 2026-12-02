# shellcheck shell=bash
# Sourced by tests/run.sh and by every suite that starts merge-driver.sh, the real one or a fake, itself
# or through something that starts one (a supervisor tick, installed.mjs restart): no driver may outlive
# the test that started it. A driver started detached, `( … & )`, is no child of its suite, so its
# suite's exit does not stop it. ps and sleep run as the system's (`command -p`), never a suite's stub on
# PATH. Written for bash 3.2.
#   stray_drivers <dir>...  the pids of the live merge-driver.sh processes tied to a <dir>: its path in
#                           their command line (a fake driver's script), their HOME under it, or their
#                           stdout or stderr a file under it (--log). One a line. Each <dir> counts as
#                           given and as resolved.
#   stop_drivers <dir>...   stops each of those: its whole process group where it leads one (a detached
#                           spawn), and it and every process under it, TERM and then, after 3 seconds,
#                           KILL. A suite's EXIT trap runs it on its temp dir, pass or fail.

# The <dir>s as given and resolved, one a line, with no trailing slash.
_sd_dirs() {
  local d r
  for d in "$@"; do
    [ -n "$d" ] || continue
    d=${d%/}; echo "$d"
    r=$(cd "$d" 2>/dev/null && pwd -P) && [ "$r" != "$d" ] && echo "$r"
  done
}
# Whether path $1 is one of the dirs in $2 (a line each) or under one. A deleted file's link reads
# `<path> (deleted)`, still under its dir.
_sd_under() {
  local d
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    case "$1" in "$d" | "$d"/* | "$d (deleted)") return 0 ;; esac
  done <<EOF
$2
EOF
  return 1
}
# Process $1's HOME, or nothing where it cannot be read (another user's process).
_sd_home() {
  local e
  if [ -d /proc/$$ ]; then
    [ -r "/proc/$1/environ" ] || return 0
    while IFS= read -r -d '' e; do
      case "$e" in HOME=*) echo "${e#HOME=}"; return 0 ;; esac
    done <"/proc/$1/environ"
  else
    # macOS: `ps -E` appends the environment to the command, a space before each variable.
    e=$(command -p ps -E -ww -o command= -p "$1" 2>/dev/null) || return 0
    case "$e" in *" HOME="*) e=${e##* HOME=}; echo "${e%% *}" ;; esac
  fi
}
# The files process $1's stdout and stderr write to, one a line.
_sd_outs() {
  local f
  if [ -d /proc/$$ ]; then
    for f in 1 2; do readlink "/proc/$1/fd/$f" 2>/dev/null; done
  elif command -v lsof >/dev/null 2>&1; then
    lsof -a -p "$1" -d 1,2 -Fn 2>/dev/null | while IFS= read -r f; do case "$f" in n*) echo "${f#n}" ;; esac; done
  fi
}
stray_drivers() {
  local dirs pid args d hit o
  dirs=$(_sd_dirs "$@"); [ -n "$dirs" ] || return 0
  command -p ps -eo pid=,args= 2>/dev/null | while read -r pid args; do
    case " $args " in *"/merge-driver.sh "* | *" merge-driver.sh "*) ;; *) continue ;; esac
    [ "$pid" != "$$" ] || continue
    hit=
    while IFS= read -r d; do
      [ -n "$d" ] || continue
      case "$args" in *"$d/"*) hit=1; break ;; esac
    done <<EOF
$dirs
EOF
    [ -n "$hit" ] || { _sd_under "$(_sd_home "$pid")" "$dirs" && hit=1; }
    if [ -z "$hit" ]; then
      while IFS= read -r o; do
        [ -n "$o" ] && _sd_under "$o" "$dirs" && { hit=1; break; }
      done <<EOF
$(_sd_outs "$pid")
EOF
    fi
    [ -z "$hit" ] || echo "$pid"
  done
}
# Process $1 and every process under it, space separated.
_sd_tree() {
  local rows out=$1 more=$1 next pid ppid
  rows=$(command -p ps -eo pid=,ppid= 2>/dev/null)
  while [ -n "$more" ]; do
    next=
    while read -r pid ppid; do
      case " $more " in *" $ppid "*) case " $out " in *" $pid "*) ;; *) next="$next $pid" ;; esac ;; esac
    done <<EOF
$rows
EOF
    out="$out$next"; more=${next# }
  done
  echo "$out"
}
stop_drivers() {
  local pids p g all="" lead="" left i
  pids=$(stray_drivers "$@"); [ -n "$pids" ] || return 0
  for p in $pids; do
    all="$all $(_sd_tree "$p")"
    g=$(command -p ps -o pgid= -p "$p" 2>/dev/null); g=${g// /}
    [ "$g" != "$p" ] || { lead="$lead $p"; kill -TERM -- "-$p" 2>/dev/null; }
  done
  # shellcheck disable=SC2086  # one pid a word
  kill -TERM $all 2>/dev/null
  i=0
  while [ $i -lt 30 ]; do
    left=
    for p in $all; do kill -0 "$p" 2>/dev/null && left="$left $p"; done
    [ -n "$left" ] || return 0
    command -p sleep 0.1; i=$((i + 1))
  done
  for p in $lead; do kill -KILL -- "-$p" 2>/dev/null; done
  # shellcheck disable=SC2086
  kill -KILL $left 2>/dev/null
  return 0
}
