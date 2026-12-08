# shellcheck shell=sh
# Sourced before each of a desk worker's Bash commands (CLAUDE_ENV_FILE, set by spawn-worker.sh): puts
# the gh call log's wrapper folder, DESK_GH_SHIM, back at the front of PATH, wherever the shell's own
# profile moved it.
if [ -n "${DESK_GH_SHIM:-}" ]; then
  case "$PATH" in
    "$DESK_GH_SHIM":*) ;;
    *) PATH="$DESK_GH_SHIM:$PATH"; export PATH ;;
  esac
fi
