# shellcheck shell=bash
# Sourced by tests/test_pass_fixes.sh and tests/test_pass_fixes_drafts.sh: the setup they share. It
# sources tests/pass_setup.sh's pass fixtures, picks up as a suite after the first, and puts in a
# spawn-worker that records each spawn's ticket and task in $T/spawns, where the fix-worker checks of
# both parts read them.
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; else echo "\$1 \${AUTOPILOT_TASK:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"; fi
EOF
