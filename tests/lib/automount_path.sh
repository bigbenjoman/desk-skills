# shellcheck shell=bash
# Sourced by tests/run.sh and by the suites that fake WSL (DS-1497, DS-1520): PATH on WSL holds the real
# automount root's directories (/mnt/c/Windows/System32), which wsl-tools.mjs windowsPath prefers to a
# suite's fake root, so a suite run there would run the host's real Windows tools. Written for bash 3.2.
#   drop_automount_path <wsl-tools.mjs> [<wsl.conf>]
#       sets real_root to the real automount root (automountRoot, reading <wsl.conf> in place of
#       /etc/wsl.conf where given; /mnt/ when it cannot be read) and removes from PATH every entry under it.
drop_automount_path() { local d kept='' old_ifs=$IFS
  real_root=$(DESK_WSL_CONF="${2:-}" node -e 'import(process.argv[1]).then((m) => console.log(m.automountRoot()))' "$1" 2>/dev/null)
  [ -n "$real_root" ] || real_root=/mnt/
  IFS=:; set -f
  for d in $PATH; do case "${d%/}/" in "$real_root"[A-Za-z]/*) ;; *) kept="$kept${kept:+:}$d" ;; esac; done
  set +f; IFS=$old_ifs
  export PATH="$kept"; }
