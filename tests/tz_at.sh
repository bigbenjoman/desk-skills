# shellcheck shell=bash
# Sourced by suites that need the local clock at a set hour whatever the real time is. tz_at <hour>
# prints the Etc/GMT zone whose local time is <hour>:MM now: export TZ="$(tz_at 12)" keeps a block
# that reads the local day away from midnight. Etc/GMT's sign is inverted (Etc/GMT-12 is UTC+12), and
# the offset is wrapped into -11..12, the range of zones that exist.
tz_at(){ local o=$(( $1 - 10#$(date -u +%H) )); [ "$o" -gt 12 ] && o=$((o - 24)); [ "$o" -lt -11 ] && o=$((o + 24)); if [ "$o" -ge 0 ]; then echo "Etc/GMT-$o"; else echo "Etc/GMT+$(( -o ))"; fi; }
