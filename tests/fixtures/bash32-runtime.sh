#!/usr/bin/env bash
# A script that parses under bash 3.2 and fails there when run: an associative array is bash 4+.
set -eu
declare -A seen  # bash32: ok (the fixture's bash 4 feature, on purpose)
seen[a]=1
echo "ran: ${#seen[@]}"
