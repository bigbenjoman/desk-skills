# shellcheck shell=bash
# Sourced by suites that run the real pass.mjs several times a second apart. A pass judges on a probe
# of its login started under a minute ago rather than making its own (usage-probe.mjs probeShared), so
# age_probes moves each login's probe start stamp back a minute: the next pass stands for one a minute
# or more after the last, as real passes are.
age_probes(){ local f; for f in "${DESK_USAGE_DIR:-$HOME/.desk-autopilot/usage}"/probe*.at; do [ -f "$f" ] && echo "$(( $(cat "$f") - 61000 ))" > "$f"; done; }
# resets_passed stands for a pass after every reset the last probes named: a login whose reset is known
# is not probed before it (usage-probe.mjs), so a case that wants a probe after an earlier case's limit
# drops each login's last probe output and the limit a pass noted for it.
resets_passed(){ local d="${DESK_USAGE_DIR:-$HOME/.desk-autopilot/usage}"; rm -f "$d"/probe*.log "$d"/probe*.until; }
