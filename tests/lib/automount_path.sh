# shellcheck shell=bash
# Sourced by tests/run.sh, tests/compare_pass.sh and the suites that fake WSL (DS-1497, DS-1520): PATH on
# WSL holds the real automount root's directories (/mnt/c/Windows/System32), which wsl-tools.mjs
# windowsPath prefers to a suite's fake root, so a suite run there would run the host's real Windows
# tools. Written for bash 3.2.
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
#   isolate_windows <scratch dir> <wsl-tools.mjs>
#       DS-1497: no suite starts a real Windows program on WSL (Docker Desktop's window kept coming
#       forward as the health suite's fake failing docker made desk start the real one). Every suite runs
#       as off WSL (DESK_WSL=0), with DESK_WSL_CONF naming an automount root in <scratch dir>, and with no
#       PATH entry under the real automount root (/etc/wsl.conf's, or TEST_REAL_WSL_CONF's in tests). Run
#       it after suite_env.sh, which clears DESK_*, and give each suite a DESK_WINDOWS_GUARD file of its own.
isolate_windows() {
  drop_automount_path "$2" "${TEST_REAL_WSL_CONF:-}"
  unset TEST_REAL_WSL_CONF
  mkdir -p "$1/automount" || return 1
  printf '[automount]\nroot = %s/automount/\n' "$1" >"$1/wsl.conf" || return 1
  export DESK_WSL=0 DESK_WSL_CONF="$1/wsl.conf" DESK_WINDOWS_GUARD_ROOT="$real_root"; }
#   windows_reached <guard file> <suite>
#       prints one FAIL line for each Windows tool desk found under the real automount root (wsl-tools.mjs
#       windowsPath named it in the suite's DESK_WINDOWS_GUARD file and did not start it), and returns 1
#       if there was one.
windows_reached() { local f
  [ -s "$1" ] || return 0
  sort -u "$1" | while IFS= read -r f; do
    echo "FAIL $2 reached a real Windows program under the automount root $real_root: $f (desk did not start it). Point DESK_WSL_CONF at an automount root of the suite's own (DS-1497)"
  done
  return 1; }
