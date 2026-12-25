#!/usr/bin/env bash
# Seed git-ignored env files into a worktree.
#
# Worktrees are git *linked worktrees*, so we can locate the developer's primary
# checkout portably (no hardcoded user paths) via the shared git common dir.
# Env files are git-ignored and therefore absent in a fresh worktree, and an
# install step (config §4 Install) can hard-fail without them, so this must run
# before the install. Run it from inside the worktree.
#
# A bench checkout is a repository of its own, so setup-worktree.sh names the primary checkout in
# DESK_ENV_FROM.
#
# Each file is copied without its key variables (env-secrets.mjs says which): only fixed privileged
# handlers hold keys, never a worktree. A variable set to a placeholder (config §4 "Env placeholder
# prefixes") is kept. Every name left out is printed, never its value.
#
# Which files: config §4 "Env files", one backtick span per repo-relative path (never split on
# commas or spaces), or `none`. Unset is refused rather than guessed.
#
# --base, for a batch base's worktree (base-sync.mjs): a file already there that git does not track
# keeps its settings and only has its key variables taken out, since a copy made before keys were left
# out still holds them. A missing one git ignores is copied; one git does not ignore is never copied,
# since the base sync refuses a worktree with changes. Every other untracked file named as an env file
# has its keys taken out too, as --existing does.
#
# --existing, for a worker's worktree on every start (spawn-worker.sh) and a kept one's setup
# (setup-worktree.sh): only takes the key variables out of the untracked files already there, and
# never creates one: a fresh copy is setup's, which applies the database rule to it. Whatever §4 Env
# files says, it also strips every untracked file whose name is an env file's (env-secrets.mjs
# ENV_FILE_NAMES), since a copy made under an earlier row may still be there.
#
# Exit 0 done, 1 a file missing or refused, 3 a file that may still hold a key: it could neither be
# stripped nor removed. Exit 3 is at once, so no later step can turn it into another status.
set -euo pipefail
MODE=
case "${1:-}" in --base) MODE=base ;; --existing) MODE=existing ;; esac

# shellcheck source=desk-env.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/desk-env.sh"

# Absolute path to the primary repo's shared .git, then its parent = repo root.
main_git_dir="$(git rev-parse --path-format=absolute --git-common-dir)"
main_root="${DESK_ENV_FROM:-$(dirname "$main_git_dir")}"
# Run from the primary checkout itself, its files are the person's own and are never touched. Anywhere
# else, a file that is the primary's (a link to it) is still stripped: strip replaces the link with a
# stripped copy and leaves the original as it is.
here_root="$(cd "$(git rev-parse --show-toplevel)" && pwd -P)"
from_root="$(cd "$main_root" 2>/dev/null && pwd -P)" || from_root="$main_root"
own(){ [ "$here_root" = "$from_root" ] && [ "$main_root/$1" -ef "$1" ]; }

missing=0
# Unset is env-secrets.mjs's own default; a row that cannot be read keeps no placeholder.
KEEP=(); keep_rc=0
keep="$(node "$DESK_ENV_CLI" list env-placeholders 2>/dev/null </dev/null)" || keep_rc=$?
case "$keep_rc" in 0|3) ;; *) keep=none ;; esac
while IFS= read -r p; do if [ -n "$p" ]; then KEEP+=("$p"); fi; done <<< "$keep"
[ "${#KEEP[@]}" -eq 0 ] || KEEP=(--placeholders "${KEEP[@]}")
strip(){ node "$DESK_ENV_DIR/env-secrets.mjs" strip "$1" "$2" ${KEEP[@]+"${KEEP[@]}"}; }
# A file whose keys could not be taken out is removed; one that cannot be removed either is exit 3, now.
drop(){ rm -f "$1" 2>/dev/null || true; if [ -e "$1" ]; then echo "[copy-env] FAIL: $1 may still hold a key and could not be removed" >&2; exit 3; fi; }
# Take the keys out of an untracked file already in the worktree, keeping its settings.
# Exit 4 from strip is a path whose directory resolves outside the worktree: nothing there is removed,
# since that would remove the primary checkout's file, so it is exit 3.
outside(){ echo "[copy-env] FAIL: $1 resolves outside the worktree, so it may hold a key and is left alone" >&2; exit 3; }
# Each file once: one the row lists is also found by its name (strip_named).
STRIPPED='|'
strip_here(){
  local rel="$1" left st=0
  case "$STRIPPED" in *"|$rel|"*) return 0 ;; esac
  STRIPPED="$STRIPPED$rel|"
  left="$(strip "$rel" "$rel")" || st=$?
  [ "$st" -ne 4 ] || outside "$rel"
  if [ "$st" -ne 0 ]; then
    echo "[copy-env] FAIL: could not take the keys out of $rel, so removing it" >&2; missing=1; drop "$rel"
  elif [ -n "$left" ]; then echo "[copy-env] $rel already there (left out, as keys: $(printf '%s' "$left" | tr '\n' ' '))"; fi
}
untracked(){ [ -f "$1" ] && ! git ls-files --error-unmatch -- "$1" >/dev/null 2>&1; }
# Every untracked file named as an env file, outside node_modules, has its keys taken out: a copy made
# under an earlier row may still be there. A listing that fails leaves any such file unchecked, so it
# is exit 3, as a key left in place is.
strip_named(){
  local specs=() p found rel
  while IFS= read -r p; do if [ -n "$p" ]; then specs+=("$p"); fi; done < <(node "$DESK_ENV_DIR/env-secrets.mjs" pathspecs </dev/null || true)
  [ "${#specs[@]}" -gt 0 ] || { echo "[copy-env] FAIL: could not list the env file names, so an env file may still hold a key" >&2; exit 3; }
  found="$(git ls-files -z -o -- "${specs[@]}" ':(exclude,glob)**/node_modules/**' | tr '\0' '\n')" \
    || { echo "[copy-env] FAIL: could not list the untracked env files, so one may still hold a key" >&2; exit 3; }
  while IFS= read -r rel; do
    if [ -n "$rel" ] && untracked "$rel" && ! own "$rel"; then strip_here "$rel"; fi
  done <<EOF_FOUND
$found
EOF_FOUND
}

files=""; rc=0
files="$(node "$DESK_ENV_CLI" list env-files 2>/dev/null)" || rc=$?
none=; [ "$rc" -ne 0 ] || case "$(printf '%s' "$files" | head -1 | tr 'A-Z' 'a-z')" in none|none\ *) none=1 ;; esac
if [ "$rc" -ne 0 ] || [ -n "$none" ]; then
  if [ "$MODE" = base ] && [ -n "$none" ]; then strip_named; exit "$missing"; fi
  if [ "$MODE" != existing ]; then
    if [ -n "$none" ]; then echo "[copy-env] config §4 Env files is none — nothing to copy"; exit 0; fi
    echo "[copy-env] FAIL: config §4 \"Env files\" is not set — run /desk-setup (write \`none\` if the repo needs none). Refusing to guess." >&2
    exit 1
  fi
  strip_named
  exit "$missing"
fi

while IFS= read -r rel; do
  [ -n "$rel" ] || continue
  case "/$rel/" in
    //*|*/../*) echo "[copy-env] refusing '$rel': env files must be repo-relative, without .." >&2; missing=1; continue ;;
  esac
  src="$main_root/$rel"
  if [ -n "$MODE" ] && untracked "$rel" && ! own "$rel"; then strip_here "$rel"; continue; fi
  if [ -n "$MODE" ] && [ -e "$rel" ]; then continue; fi
  # --existing never creates a file: a missing one is setup's to copy, with the database rule.
  [ "$MODE" != existing ] || continue
  if [ "$MODE" = base ] && ! git check-ignore -q --no-index "$rel"; then
    echo "[copy-env] not copying '$rel': git does not ignore it" >&2; missing=1; continue
  fi
  if [ -f "$src" ]; then
    if own "$rel"; then
      echo "[copy-env] $rel already in place (running from the primary checkout)"
      continue
    fi
    mkdir -p "$(dirname "$rel")"
    # Copied without its key variables (env-secrets.mjs): a worktree holds no key, so neither the
    # worker nor a test it runs can read one. Its other settings come through as they are.
    cp_rc=0; left="$(strip "$src" "$rel")" || cp_rc=$?
    [ "$cp_rc" -ne 4 ] || outside "$rel"
    if [ "$cp_rc" -ne 0 ]; then
      echo "[copy-env] FAIL: could not copy $rel without its keys" >&2; missing=1; drop "$rel"; continue
    fi
    if [ -n "$left" ]; then echo "[copy-env] $rel (left out, as keys: $(printf '%s' "$left" | tr '\n' ' '))"
    else echo "[copy-env] $rel"; fi
  else
    echo "[copy-env] MISSING: $src — create it in your primary checkout" >&2
    missing=1
  fi
done <<EOF_FILES
$files
EOF_FILES

# A path the row no longer lists may still hold a copy made under an earlier one, in a worker's
# worktree or a batch base's.
if [ -n "$MODE" ]; then strip_named; fi
exit "$missing"
