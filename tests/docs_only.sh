#!/usr/bin/env bash
# Says whether a change touches only docs: every path on stdin, one per line, is under docs/ or ends
# in .md. It prints each path, then exits 0 when only docs changed and 1 when anything else did.
# macos-pr.yml feeds it `git diff --name-only --no-renames`, which lists both sides of a rename, so a
# file moved out of docs/ counts as a change outside it.
#   git diff --name-only --no-renames HEAD^1 HEAD | bash tests/docs_only.sh
set -u
rc=0
while IFS= read -r p || [ -n "$p" ]; do
  [ -n "$p" ] || continue
  echo "$p"
  case "$p" in docs/*|*.md) ;; *) rc=1 ;; esac
done
exit "$rc"
