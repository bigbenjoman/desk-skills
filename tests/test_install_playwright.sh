#!/usr/bin/env bash
# suite: install-playwright (the system libraries' retries)
# layer: L2
# install-playwright.sh --with-deps against a stub npm, sudo and apt-get, and a stub Playwright whose
# install-deps runs apt-get as the real one does; no network, and nothing is installed.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; T="$(mktemp -d "${TMPDIR:-/tmp}/test-install-playwright.XXXXXX")"
trap 'rm -rf "$T"' EXIT
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     rc=${rc:-} out: ${out:-}"; fi; }

mkdir -p "$T/stub"
# npm install lays down a Playwright CLI: install-deps runs apt-get install, install the download.
cat > "$T/stub/npm" <<'EOF'
#!/bin/sh
mkdir -p node_modules/playwright
cat > node_modules/playwright/cli.js <<'JS'
const { spawnSync } = require('child_process');
const { appendFileSync } = require('fs');
const args = process.argv.slice(2).join(' ');
appendFileSync(process.env.CALLS, `playwright ${args}\n`);
if (args === 'install-deps chromium') process.exit(spawnSync('apt-get', ['install', '-y', 'libnss3'], { stdio: 'inherit' }).status === 0 ? 0 : 1);
process.exit(args === 'install chromium' && process.env.DOWNLOAD_FAILS ? 1 : 0);
JS
EOF
# The install fails, as apt does, for its first $APT_FAILS calls; an update only with $UPDATE_FAILS.
cat > "$T/stub/apt-get" <<'EOF'
#!/bin/sh
echo "apt-get $1" >> "$CALLS"
[ "$1" = update ] && exit "${UPDATE_FAILS:-0}"
[ "$(grep -c '^apt-get install' "$CALLS")" -gt "$APT_FAILS" ] || exit 100
EOF
printf '#!/bin/sh\nexec "$@"\n' > "$T/stub/sudo"
printf '#!/bin/sh\necho "sleep $1" >> "$CALLS"\n' > "$T/stub/sleep"
chmod +x "$T/stub/"*
export PATH="$T/stub:$PATH" CALLS="$T/calls"
unset DESK_DEPS_BACKOFF
# run <apt failures> [args]: the script's output and exit, and what it called, in order.
run(){ : > "$CALLS"; rm -rf "$T/pw"; APT_FAILS=$1; export APT_FAILS; shift
  out=$(bash "$S/../desk/bin/install-playwright.sh" "$@" "$T/pw" 1.2.3 2>&1); rc=$?; calls=$(tr '\n' ',' < "$CALLS"); }
TRY='playwright install-deps chromium,apt-get install,'

run 0 --with-deps
check "apt works first time: one try, then the download"        '[ $rc -eq 0 ] && [ "$calls" = "${TRY}playwright install chromium," ]'

run 2 --with-deps
check "AC3 apt fails twice then works: it completes"            '[ $rc -eq 0 ]'
check "AC1 each retry waits longer and follows an apt-get update" \
  '[ "$calls" = "${TRY}sleep 10,apt-get update,${TRY}sleep 20,apt-get update,${TRY}playwright install chromium," ]'
check "AC1 each try is logged" \
  '[[ "$out" == *"try 1 of 3"*"try 1 failed (exit 1), trying again in 10s"*"try 2 of 3"*"try 2 failed (exit 1), trying again in 20s"*"try 3 of 3"* ]]'

run 99 --with-deps
check "AC3 apt fails every time: exit 5"                        '[ $rc -eq 5 ]'
check "AC3 after 3 tries, with no download"                     '[ "$calls" = "${TRY}sleep 10,apt-get update,${TRY}sleep 20,apt-get update,${TRY}" ]'
check "AC3 and says so"                                         '[[ "$out" == *"failed on all 3 tries (exit 1)"* ]]'

export UPDATE_FAILS=100; run 1 --with-deps; unset UPDATE_FAILS
check "a failing apt-get update does not stop the retry"        '[ $rc -eq 0 ] && [[ "$out" == *"apt-get update failed (exit 100)"* ]]'

export DOWNLOAD_FAILS=1; run 0 --with-deps; unset DOWNLOAD_FAILS
check "a failed Chromium download still exits 4"                '[ $rc -eq 4 ]'

run 99
check "without --with-deps no system library is installed"      '[ $rc -eq 0 ] && [ "$calls" = "playwright install chromium," ]'

echo; echo "$PASS/$((PASS+FAIL)) checks passed"; [ "$FAIL" = 0 ]
