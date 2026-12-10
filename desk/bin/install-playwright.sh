#!/usr/bin/env bash
# Installs desk's pinned Playwright, and its Chromium in <dir>/browsers, into <dir>: the layout
# find-playwright.mjs reads. install.sh runs it for ~/.claude/desk/playwright with @playwright/mcp
# beside it; CI's tests workflow runs it with --with-deps (Chromium's system libraries) for the suites
# that render in a browser.
#
#   install-playwright.sh [--with-deps] <dir> <playwright version> [<@playwright/mcp version>]
#
# With --with-deps the system libraries are tried 3 times, as a package mirror fails now and then: before
# each retry it waits $DESK_DEPS_BACKOFF seconds (10) times the tries made and runs apt-get update.
#
# Exits 2 on bad arguments, 3 when npm install fails, 4 when the Chromium download fails and 5 when the
# system libraries still fail on the third try; the failing command's output is on stdout and stderr as
# it ran.
set -u
deps=
if [ "${1:-}" = --with-deps ]; then deps=1; shift; fi
if [ $# -lt 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  echo "usage: install-playwright.sh [--with-deps] <dir> <playwright version> [<@playwright/mcp version>]" >&2
  exit 2
fi
dir=$1 pw=$2 mcp=${3:-}
mkdir -p "$dir" || exit 2
mcp_dep=
[ -n "$mcp" ] && mcp_dep=", \"@playwright/mcp\": \"$mcp\""
printf '{\n  "private": true,\n  "dependencies": { "playwright": "%s"%s }\n}\n' "$pw" "$mcp_dep" > "$dir/package.json" || exit 2
cd "$dir" || exit 2
dir=$(pwd)
npm install --no-audit --no-fund --no-package-lock || exit 3
if [ -n "$deps" ]; then
  tries=3 n=1 backoff=${DESK_DEPS_BACKOFF:-10}
  sudo=sudo; [ "$(id -u)" = 0 ] && sudo=
  while :; do
    echo "install-playwright: Chromium's system libraries, try $n of $tries"
    node node_modules/playwright/cli.js install-deps chromium && break
    rc=$?
    if [ "$n" -ge "$tries" ]; then
      echo "install-playwright: Chromium's system libraries failed on all $tries tries (exit $rc)" >&2
      exit 5
    fi
    echo "install-playwright: try $n failed (exit $rc), trying again in $((backoff * n))s" >&2
    sleep $((backoff * n))
    if command -v apt-get >/dev/null 2>&1; then
      $sudo apt-get update || echo "install-playwright: apt-get update failed (exit $?)" >&2
    fi
    n=$((n + 1))
  done
fi
# Playwright's install prunes builds no copy in this browsers/ uses any more, unless told to skip that.
env -u PLAYWRIGHT_SKIP_BROWSER_GC PLAYWRIGHT_BROWSERS_PATH="$dir/browsers" \
  node node_modules/playwright/cli.js install chromium || exit 4
